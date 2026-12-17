import * as THREE from 'three';
import { loadGLTF } from '../core/loadModel.js';
import { Quality } from '../render/Quality.js';
import { addWarmup } from '../render/warmup.js';
import { FISH } from '../data/fish.js';

/**
 * Procedural fish built from a species' `look` (see data/fish.js):
 *
 *   look: {
 *     shape: 'slim' | 'deep' | 'torpedo' | 'tall' | 'long' | 'eel'   (or an object of SHAPES params)
 *     colors: { back, side, belly },
 *     pattern: { type: 'bars'|'stripes'|'band'|'spots'|'mottled'|'glow'|'none', color, count },
 *     fins: { color, tail: 'forked'|'square'|'round'|'lunate', dorsal: 'small'|'spiky'|'long'|'sail' },
 *     eye: iris colour, iridescence: 0..1, glow: bool
 *   }
 *
 * The skin colour is painted onto a canvas per species (countershading, mottling, soft
 * organic markings, lateral line, gill cover, lips, scale pockets; on the head darker crown,
 * mottling and pigment dots). Detail is laid out in body UV space, so it never tiles: a normal
 * map of overlapping scales (smaller toward head and tail, fading in behind the soft gill
 * cover, small ones on the cheek, none elsewhere on the head) and a map of iridescence /
 * roughness / silver per scale, satin and much less silver on the head. There is one such set
 * per scale size (fine, average, large; see scaleClass), shared by every species of that size.
 * A thin wet clearcoat sits on top. Fins share a ray texture (rays tinted per species, alpha
 * fading at the edge and at the root), and eyes share an iris texture.
 * Low quality uses half-size skins and detail maps and no iridescence.
 *
 * Model space: length 1, nose at +z 0.5, tail at -0.5, back toward +y.
 * userData.tail and userData.body are animated by animateFish().
 */

export const SHAPES = {
  //        depth = height / length, width = thickness / length,
  //        girthAt = where along the body (0 tail .. 1 nose) it is fattest,
  //        nose < 1 = blunter head, ped = how thick the tail stalk stays
  slim:    { depth: 0.21, width: 0.11, girthAt: 0.6,  nose: 0.75, ped: 0.22 },
  deep:    { depth: 0.42, width: 0.13, girthAt: 0.58, nose: 0.55, ped: 0.2 },
  torpedo: { depth: 0.28, width: 0.17, girthAt: 0.6,  nose: 0.7,  ped: 0.16 },
  tall:    { depth: 0.62, width: 0.09, girthAt: 0.55, nose: 0.5,  ped: 0.14 },
  long:    { depth: 0.17, width: 0.12, girthAt: 0.48, nose: 1.0,  ped: 0.3 },
  eel:     { depth: 0.1,  width: 0.09, girthAt: 0.7,  nose: 0.85, ped: 0.65 },
  shark:   { depth: 0.2,  width: 0.17, girthAt: 0.62, nose: 0.95, ped: 0.13 },
  round:   { depth: 0.5,  width: 0.42, girthAt: 0.55, nose: 0.4,  ped: 0.15 },  // puffers, boxfish
  disc:    { depth: 0.78, width: 0.12, girthAt: 0.5,  nose: 0.45, ped: 0.1 },   // sunfish, dory
  needle:  { depth: 0.09, width: 0.08, girthAt: 0.45, nose: 1.3,  ped: 0.35 },  // garfish
  flat:    { depth: 0.1,  width: 0.46, girthAt: 0.55, nose: 0.55, ped: 0.18 },  // flatfish and rays (wide, thin)
};

const HAS_DOM = typeof document !== 'undefined';

// ---------------------------------------------------------------- Blender-made parts
// public/models/fish_parts.glb (built by tools/blender/fishlab_lib.py): smooth bodies per shape
// and fins with real rays. Loaded once at start-up; without it we fall back to the lathe build.
let PARTS = null;

/** Load the Blender fish parts. Safe to call once before the game starts; resolves even on failure. */
export async function loadFishParts(url = `${import.meta.env?.BASE_URL ?? '/'}models/fish_parts.glb`) {
  try {
    const gltf = await loadGLTF(url);
    const parts = {};
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      // a compressed (meshopt, quantized) file stores small integers plus a scale and offset on the node:
      // back to plain floats, with the node's placement baked in, so every part is in model space
      for (const k of Object.keys(g.attributes)) {
        const a = g.attributes[k];
        if (a.isInterleavedBufferAttribute || !(a.array instanceof Float32Array) || a.normalized) {
          const f = new Float32Array(a.count * a.itemSize);
          for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) f[i * a.itemSize + c] = a.getComponent(i, c);
          g.setAttribute(k, new THREE.BufferAttribute(f, a.itemSize));
        }
      }
      o.updateMatrixWorld();
      g.applyMatrix4(o.matrixWorld);
      // glTF stores V flipped; our painted skins (canvas textures) use the original orientation
      const uv = g.attributes.uv;
      if (uv) { for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); uv.needsUpdate = true; }
      g.computeBoundingBox();
      parts[o.name] = { geo: g, prof: o.name.startsWith('body_') ? measureProfile(g) : null, rays: o.name.startsWith('body_') ? 0 : countRays(g) };
    });
    PARTS = parts;
  } catch (e) {
    console.warn('Fish parts not loaded, using built-in shapes', e);
  }
  // the shared skin detail (one set per scale size) is a few hundred ms of work each: do it while the game
  // loads, in slices that let the other downloads and the loading screen carry on, not at the first bite
  try {
    for (const c of Object.keys(SCALE_SIZE)) await buildDetailMapsSliced(lowTier(), c);
    getFinRayTexture(); getEyeTexture();
  } catch (e) { console.warn('Fish skin detail failed', e); }
  return !!PARTS;
}

/** Fins are sheets of 2 x rays - 1 columns (a ray, membrane, a ray...): the ray count from the distinct u values. */
function countRays(g) {
  const uv = g.attributes.uv; if (!uv) return 0;
  const us = new Set();
  for (let i = 0; i < uv.count; i++) us.add(Math.round(uv.getX(i) * 2000));
  return Math.max(2, Math.round((us.size + 1) / 2));
}

/** Measure a body's real outline along its length: back height, belly depth and half-width per slice. */
function measureProfile(g) {
  const N = 60, top = new Float32Array(N), bot = new Float32Array(N), w = new Float32Array(N);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = Math.min(N - 1, Math.max(0, Math.floor((p.getZ(i) + 0.5) * N)));
    top[k] = Math.max(top[k], p.getY(i)); bot[k] = Math.max(bot[k], -p.getY(i)); w[k] = Math.max(w[k], Math.abs(p.getX(i)));
  }
  const fill = (a) => { for (let k = 1; k < N; k++) if (!a[k]) a[k] = a[k - 1]; return a; };
  fill(top); fill(bot); fill(w);
  const at = (a) => (s) => { const f = THREE.MathUtils.clamp(s, 0, 0.9999) * (N - 1); const k = Math.floor(f), u = f - k; return a[k] + (a[Math.min(k + 1, N - 1)] - a[k]) * u; };
  return { top: at(top), bot: at(bot), w: at(w), maxTop: Math.max(...top), maxBot: Math.max(...bot), maxW: Math.max(...w) };
}

/** A Blender fin bent to sit on the body: base runs from zFront to zBack along baseFn(z), height scales outward. */
function bentFin(name, zFront, zBack, height, baseFn, down = false) {
  const src = PARTS[name]; if (!src) return null;
  const g = src.geo.clone(), bb = src.geo.boundingBox, p = g.attributes.position;
  const zmax = bb.max.z, zmin = bb.min.z;
  for (let i = 0; i < p.count; i++) {
    const t = (zmax - p.getZ(i)) / Math.max(zmax - zmin, 1e-6);
    const z = zFront + (zBack - zFront) * t;
    p.setXYZ(i, p.getX(i) * 0.7, baseFn(z) + (down ? -p.getY(i) : p.getY(i)) * height, z);
  }
  g.computeVertexNormals();
  return g;
}

const skinCache = new Map();
const detailMaps = new Map(); // per scale size
let finTex = null, finRayTex = null, eyeTex = null;
const finRayByCount = new Map();

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Low preset: smaller skins and detail maps, no iridescence (Intel UHD class GPUs). */
const lowTier = () => { try { return Quality.tier === 'low'; } catch { return false; } };

// Shared body layout in UV space, matching the anatomy modelled on the Blender bodies (tools/blender/fishlab_lib.py).
// u' = distance round from the belly (0) to the back (0.5); v: 0 tail .. 1 nose.
// Body sections are superellipses: u' is the section angle / 2pi, yn the height (-1 belly .. 1 back).
const SECTION_E = 2.15;
const ynOfUp = (up, e = SECTION_E) => { const c = -Math.cos(up * Math.PI * 2); return Math.sign(c) * Math.pow(Math.abs(c), 2 / e); };
const upOfYn = (yn, e = SECTION_E) => Math.acos(-Math.sign(yn) * Math.pow(Math.min(Math.abs(yn), 1), e / 2)) / (Math.PI * 2);
/** Lateral line: u' along the body (the bodies' groove: a gentle arch from v 0.08 to 0.8 at u' 0.31..0.325). */
const LATERAL = (v) => {
  const t = (0.84 - Math.sqrt(Math.max(0, 0.7056 - 0.48 * (THREE.MathUtils.clamp(v, 0.08, 0.8) - 0.08)))) / 0.24;
  return 0.31 + 0.06 * t * (1 - t);
};
/** Gill-cover rear edge: v for a given u', furthest back at mid-height and curving forward above and below. */
const gillEdge = (up, s0, c = 0.045) => {
  const yn = ynOfUp(up);
  return s0 + c * yn * yn + 0.03 * Math.max(-yn - 0.55, 0) ** 2 + 0.12 * Math.max(yn - 0.35, 0) ** 2;
};
const GILL = (up) => gillEdge(up, 0.752); // the shared scale map: an average body
/**
 * Per body shape, as modelled: gill-cover edge (s at mid-height, its forward curve c, the height range it
 * runs over) and mouth line [gape end s, height at the tip, drop to the gape].
 */
const ANATOMY = {
  slim: { op: 0.755, c: 0.045, yn: [-0.9, 0.72], mouth: [0.866, -0.12, 0.22] },
  deep: { op: 0.745, c: 0.05, yn: [-0.9, 0.72], mouth: [0.905, -0.05, 0.25] },
  torpedo: { op: 0.752, c: 0.045, yn: [-0.9, 0.72], mouth: [0.872, -0.1, 0.22] },
  tall: { op: 0.75, c: 0.05, yn: [-0.85, 0.7], mouth: [0.95, 0, 0.1] },
  long: { op: 0.765, c: 0.04, yn: [-0.9, 0.72], mouth: [0.858, -0.05, 0.18] },
  eel: { op: 0.84, c: 0.02, yn: [-0.6, 0.05], mouth: [0.925, -0.08, 0.15] },
  shark: { op: null, mouth: null },
  round: { op: 0.775, c: 0.03, yn: [-0.35, 0.3], mouth: [0.968, -0.05, 0.05] },
  disc: { op: 0.765, c: 0.05, yn: [-0.85, 0.7], mouth: [0.935, -0.05, 0.3] },
  needle: { op: 0.785, c: 0.035, yn: [-0.85, 0.7], mouth: [0.905, -0.05, 0.1] },
  flat: { op: null, mouth: [0.95, 0, 0.05] },
};
/** Where the eye sits on the skin (the model's eye is at v 0.86). */
const EYE_V = 0.86;

/** How a species' skin reads: scale relief, silver, slime. Derived from its look unless given there. */
function skinLook(fish, shapeKey) {
  const look = fish.look || {};
  const scaleless = shapeKey === 'eel' || shapeKey === 'shark' || (shapeKey === 'flat' && /ray/.test(fish.id));
  // catfish, burbot, cod and friends: tiny buried scales (a carp has barbels too, but big scales)
  const smoothSkin = scaleless || (!!look.barbels && scaleClass(fish) !== 'coarse');
  const side = new THREE.Color(look.colors?.side || fish.color || '#8899aa'), hsl = {};
  side.getHSL(hsl);
  const irid = look.iridescence ?? 0.3;
  // silvery fish (pale, low saturation, high iridescence) get mirror-like flanks; bright reef colours stay paint-like
  const metal = look.metal ?? THREE.MathUtils.clamp(irid * 0.95 * (1 - 0.75 * hsl.s) * (0.4 + 0.6 * hsl.l), 0, 0.8);
  return {
    relief: scaleless ? 0.14 : smoothSkin ? 0.28 : shapeKey === 'flat' ? 0.4 : 0.75,
    pockets: scaleless ? 0 : smoothSkin ? 0.12 : 0.32,
    metal, irid,
    scales: scaleClass(fish),
  };
}

/**
 * Scale size: look.scaleSize (1 = average, < 1 finer, > 1 larger), else salmon-like fish, mackerel and tuna
 * have fine scales and carp and perch large ones. Every species shares one of three scale layouts.
 */
const SCALE_SIZE = { fine: 0.62, mid: 1, coarse: 1.4 };
function scaleClass(fish) {
  const f = fish.look?.scaleSize ?? (/trout|char|salmon|mackerel|tuna/.test(fish.id) ? 0.62 : /carp|perch/.test(fish.id) ? 1.4 : 1);
  return f < 0.85 ? 'fine' : f > 1.18 ? 'coarse' : 'mid';
}

function bodyRadius(s, sh) {
  const p = Math.log(0.5) / Math.log(sh.girthAt);
  let r = Math.sin(Math.PI * Math.pow(s, p));
  if (s > sh.girthAt) r = Math.pow(r, sh.nose);
  r *= sh.ped + (1 - sh.ped) * THREE.MathUtils.smoothstep(s, 0.0, 0.45);
  return Math.max(r, 0.002);
}

/**
 * transparent: the body can be faded with setFishOpacity(), blended over what's behind it.
 * hashed: it can be faded too, but every part stays a solid object (it thins out into fine grain instead).
 *   The sea looks through the picture of the solid things below it, so a fish under it has to be one of them.
 */
export function createFishModel(fish, { transparent = false, hashed = false, warm = false } = {}) {
  const look = fish.look || {};
  const sh = typeof look.shape === 'object' ? look.shape : SHAPES[look.shape] || SHAPES.torpedo;
  const fins = look.fins || {};

  // ---- body
  const S = 32, pts = [];
  for (let i = 0; i <= S; i++) {
    const s = i / S;
    pts.push(new THREE.Vector2(i === 0 || i === S ? 0.0005 : bodyRadius(s, sh), s - 0.5));
  }
  const shapeKey = typeof look.shape === 'string' && PARTS?.['body_' + look.shape] ? look.shape : 'torpedo';
  const part = PARTS?.['body_' + shapeKey] || null;
  let geo = null, kx = 1, ky = 1;
  if (part) {
    // Blender body scaled to this species' proportions (its outline is measured for fin placement)
    geo = part.geo;
    ky = sh.depth / (part.prof.maxTop + part.prof.maxBot);
    kx = sh.width / (2 * part.prof.maxW);
  } else {
    geo = new THREE.LatheGeometry(pts, 28);
    geo.rotateX(Math.PI / 2);                     // lathe axis +y -> +z: nose faces +z
    geo.scale(sh.width / 2, sh.depth / 2, 1);     // radius 1 -> real proportions
    geo.computeVertexNormals();
  }
  // body outline helpers: normalised back height (rad), real half-width (sideW) and belly depth (bellyAt)
  const H0 = sh.depth / 2;
  const rad = (s) => (part ? (part.prof.top(s) * ky) / H0 : bodyRadius(s, sh));
  const sideW = (s) => (part ? part.prof.w(s) * kx : bodyRadius(s, sh) * sh.width / 2);
  const bellyAt = (s) => (part ? part.prof.bot(s) * ky : bodyRadius(s, sh) * H0);

  const glow = !!look.glow;
  const low = lowTier();
  const sk = skinLook(fish, shapeKey);
  // where the eye meets the skin (u' round from the belly), so the painted socket sits under the real eye
  const eyeTop = Math.max(rad(EYE_V) * H0, 1e-3);
  const eyeU = upOfYn(Math.min(0.18 * H0 / eyeTop, 0.95));
  // (warm: a stand-in skin with the same shader, for compiling ahead of time without painting; see warmFish below)
  // (the same arguments as skinArgs(), which paints ahead of time)
  const skin = warm ? warmSkin() : getSkin(fish, { eyeU, pockets: sk.pockets, low, anatomy: ANATOMY[shapeKey] || ANATOMY.torpedo, scales: sk.scales });
  const maps = getDetailMaps(low, sk.scales);
  const bodyMat = new THREE.MeshPhysicalMaterial({
    map: skin, color: skin ? '#ffffff' : (look.colors?.side || fish.color || '#8899aa'),
    // roughness and silver come per scale from the shared map (G = roughness, B = silver mask); the head
    // is satin skin there (rougher, far less silver), so it reads as wet skin rather than chrome
    roughness: maps ? 1 : 0.45, roughnessMap: maps?.orm || null,
    metalness: maps ? sk.metal : sk.metal * 0.4, metalnessMap: maps?.orm || null,
    // the slime: a thin wet sheen, its roughness following the map's (G): crisp on the scales, soft on the head
    clearcoat: 0.55, clearcoatRoughness: maps ? 0.42 : 0.16, clearcoatRoughnessMap: maps?.orm || null,
    iridescence: low ? 0 : sk.irid * 0.8, iridescenceIOR: 1.33, iridescenceMap: maps?.orm || null,
    // thickness follows each scale's roughness (G), so neighbouring scales shimmer in slightly different colours
    iridescenceThicknessMap: maps?.orm || null, iridescenceThicknessMinimum: 150, iridescenceThicknessMaximum: maps ? 650 : 380,
    normalMap: maps?.normal || null, normalScale: new THREE.Vector2(sk.relief, sk.relief),
    emissive: glow ? new THREE.Color(look.colors?.side || '#ffffff') : new THREE.Color(0),
    emissiveMap: glow && skin ? skin : null, emissiveIntensity: glow ? 0.35 : 0,
    transparent,
  });

  const finColor = new THREE.Color(fins.color || look.colors?.side || '#aaaaaa');
  const rayTex = PARTS ? getFinRayTexture() : null; // Blender fins: shared rays, membrane and soft edge (alpha)
  const finMat = new THREE.MeshPhysicalMaterial({
    color: finColor, map: rayTex || getFinTexture(), roughness: 0.45, metalness: 0,
    clearcoat: rayTex ? 0.35 : 0, clearcoatRoughness: 0.18,
    transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: !transparent,
    alphaTest: rayTex ? 0.03 : 0,
    emissive: glow ? finColor : new THREE.Color(0), emissiveIntensity: glow ? 0.3 : 0,
  });
  // the rays: their own colour per species (look.fins.rays, else a deeper, darker shade of the fin colour)
  const rayColor = fins.rays ? new THREE.Color(fins.rays) : rayShade(finColor);
  if (rayTex) tintFinRays(finMat, rayColor);
  // one fin material per ray count, so the texture's rays lie on the modelled ones
  const finMats = new Map();
  const finFor = (name) => {
    const r = PARTS?.[name]?.rays;
    if (!rayTex || !r) return finMat;
    if (!finMats.size) { finMat.map = getFinRayTexture(r); finMats.set(r, finMat); }
    if (!finMats.has(r)) { const m = finMat.clone(); m.map = getFinRayTexture(r); tintFinRays(m, rayColor); finMats.set(r, m); }
    return finMats.get(r);
  };

  const group = new THREE.Group();
  const body = new THREE.Group();
  const bodyMesh = new THREE.Mesh(geo, bodyMat);
  if (part) bodyMesh.scale.set(kx, ky, 1);
  body.add(bodyMesh);
  group.add(body);

  const H = sh.depth / 2; // half body height
  const finGeo = (shape) => new THREE.ShapeGeometry(shape, 8).rotateY(-Math.PI / 2); // XY (x = forward) -> ZY

  // ---- tail
  const tail = new THREE.Group();
  tail.position.z = -0.47;
  const isShark = shapeKey === 'shark';
  const isRay = shapeKey === 'flat' && /ray/.test(fish.id);
  const extraWhip = []; // the ray's whip-tail material (faded with the others)
  const tailType = isShark && (!fins.tail || fins.tail === 'forked') ? 'shark' : (fins.tail || 'forked');
  const tailH = Math.max(H * 1.5, 0.12);
  if (isRay) {
    const whipMat = new THREE.MeshPhysicalMaterial({ color: look.colors?.back || '#334', roughness: 0.4, clearcoat: 0.5, transparent });
    const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.016, 0.75, 8).rotateX(Math.PI / 2).translate(0, 0, -0.37), whipMat);
    tail.add(whip);
    extraWhip.push(whipMat);
  } else if (PARTS?.['tail_' + tailType]) {
    const tm = new THREE.Mesh(PARTS['tail_' + tailType].geo, finFor('tail_' + tailType));
    tm.scale.set(0.7, tailH, 0.27);
    tail.add(tm);
  } else tail.add(new THREE.Mesh(finGeo(tailShape(tailType, tailH)), finMat));
  body.add(tail);

  // ---- dorsal, anal, pectoral, pelvic fins
  const topAt = (s) => rad(s, sh) * H; // body top height at s
  // fin bases follow the body's curve (slightly sunk in) so they always sit flush
  const sAt = (x, z0) => THREE.MathUtils.clamp(x + z0 + 0.5, 0.01, 0.99);
  const dorsalY = topAt(0.52) * 0.92, dorsalZ = -0.02;
  const dorsalBase = (x) => topAt(sAt(x, dorsalZ)) - dorsalY - H * 0.1;
  const dorsalType = isShark ? 'shark' : (fins.dorsal || 'small');
  const blenderDorsal = PARTS && bentFin('dorsal_' + dorsalType,
    dorsalType === 'long' ? 0.32 : 0.16, dorsalType === 'long' ? -0.36 : -0.2,
    H * (dorsalType === 'long' ? 0.9 : 0.85),
    (z) => rad(THREE.MathUtils.clamp(z + 0.5, 0.01, 0.99)) * H - H * 0.06);
  if (isRay) { /* rays: the wings are the body, no dorsal fin */ }
  else if (blenderDorsal) body.add(new THREE.Mesh(blenderDorsal, finFor('dorsal_' + dorsalType)));
  else {
    const dorsal = new THREE.Mesh(finGeo(dorsalShape(dorsalType, H, dorsalBase)), finMat);
    dorsal.position.set(0, dorsalY, dorsalZ);
    body.add(dorsal);
  }

  // adipose fin: the small fleshy fin between the dorsal and the tail (trout, char, salmon, whitefish, grayling, catfish)
  const hasAdipose = look.adipose ?? /trout|char|salmon|whitefish|grayling|catfish/.test(fish.id);
  const adipose = hasAdipose && !isRay && PARTS && bentFin('fin_adipose', -0.26, -0.34, H * 0.32,
    (z) => rad(THREE.MathUtils.clamp(z + 0.5, 0.01, 0.99)) * H - H * 0.05);
  if (adipose) body.add(new THREE.Mesh(adipose, finFor('fin_adipose')));

  const analY = -topAt(0.3) * 0.9, analZ = -0.17;
  const analBase = (x) => -topAt(sAt(x, analZ)) - analY + H * 0.1;
  const analShape = new THREE.Shape();
  analShape.moveTo(0.05, 0);
  analShape.quadraticCurveTo(-0.02, -H * 0.55, -0.13, -H * 0.42);
  traceBase(analShape, -0.13, 0.05, analBase);
  const blenderAnal = PARTS && bentFin('fin_anal', -0.08, -0.27, H * 0.55,
    (z) => -bellyAt(THREE.MathUtils.clamp(z + 0.5, 0.01, 0.99)) + H * 0.05, true);
  if (isRay) { /* no anal fin */ }
  else if (blenderAnal) body.add(new THREE.Mesh(blenderAnal, finFor('fin_anal')));
  else {
    const anal = new THREE.Mesh(finGeo(analShape), finMat);
    anal.position.set(0, analY, analZ);
    body.add(anal);
  }

  const pecShape = new THREE.Shape();
  pecShape.moveTo(0, 0);
  pecShape.quadraticCurveTo(-0.05, H * 0.35, -0.13, H * 0.05);
  pecShape.quadraticCurveTo(-0.06, -H * 0.12, 0, 0);
  const pecGeo = new THREE.ShapeGeometry(pecShape, 6);
  const sideAt = sideW(0.72);
  for (const sx of [1, -1]) {
    if (isRay) continue; // no separate side fins on a ray
    if (PARTS?.fin_pectoral) {
      // side fin swept back and down from just behind the gill cover, held out a little from the flank
      const pec = new THREE.Mesh(PARTS.fin_pectoral.geo, finFor('fin_pectoral'));
      pec.scale.set(0.7, Math.max(H * 0.74, 0.055), Math.max(H * 0.74, 0.055) * 1.1);
      pec.rotation.set(0, 0, -sx * (Math.PI - 0.62));
      pec.position.set(sx * sideAt * 0.92, -H * 0.18, 0.2);
      body.add(pec);
      const pelName = PARTS.fin_pelvic ? 'fin_pelvic' : 'fin_pectoral';
      const pel = new THREE.Mesh(PARTS[pelName].geo, finFor(pelName));
      pel.scale.set(0.7, Math.max(H * 0.48, 0.04), Math.max(H * 0.48, 0.04));
      pel.rotation.set(0, 0, -sx * (Math.PI - 0.55));
      pel.position.set(sx * sideW(0.6) * 0.5, -bellyAt(0.62) * 0.85, 0.08);
      body.add(pel);
      continue;
    }
    const pec = new THREE.Mesh(pecGeo, finMat);
    pec.rotation.set(0, sx > 0 ? Math.PI / 2 + 0.45 : -Math.PI / 2 - 0.45, 0);
    pec.position.set(sx * sideAt * 0.95, -H * 0.15, 0.2);
    body.add(pec);
    const pel = new THREE.Mesh(pecGeo, finMat);
    pel.scale.setScalar(0.7);
    pel.rotation.set(0.9, sx > 0 ? Math.PI / 2 + 0.25 : -Math.PI / 2 - 0.25, 0);
    pel.position.set(sx * sideAt * 0.5, -topAt(0.62) * 0.85, 0.08);
    body.add(pel);
  }

  // ---- optional extras: bill / needle snout, barbels, spines, angler lure
  const accent = (c, emissive = 0) => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.4, clearcoat: 0.6, transparent,
    emissive: emissive ? new THREE.Color(c) : new THREE.Color(0), emissiveIntensity: emissive });
  const extraMats = [];
  const noseR = rad(0.95, sh) * Math.min(sh.width, sh.depth) / 2;
  if (look.snout) {
    const sn = look.snout, L = sn.length ?? (sn.type === 'needle' ? 0.22 : 0.3);
    const m = accent(sn.color || look.colors?.back || '#556'); extraMats.push(m);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(Math.max(noseR * 0.9, 0.008), L, 10).rotateX(Math.PI / 2), m);
    cone.position.set(0, sn.type === 'needle' ? -H * 0.05 : H * 0.05, 0.47 + L / 2);
    body.add(cone);
    if (sn.type === 'needle') { const lo = cone.clone(); lo.scale.set(0.8, 0.8, 1.15); lo.position.y -= noseR * 0.6; lo.position.z += L * 0.07; body.add(lo); }
  }
  if (look.barbels) {
    const b = look.barbels, n = b.count || 2, L = b.length || 0.12;
    const m = accent(b.color || look.colors?.belly || '#ddd'); extraMats.push(m);
    for (let k = 0; k < n; k++) {
      const sx = k % 2 ? -1 : 1, row = Math.floor(k / 2);
      // rooted at the corners of the mouth (just behind the nose tip), sweeping back and down
      const rootR = sideW(0.92);
      const p0 = new THREE.Vector3(sx * rootR * 0.85, -H * (0.12 + row * 0.12), 0.44 - row * 0.03);
      const len = L * (row ? 0.55 : 1);
      const curve = new THREE.CubicBezierCurve3(p0,
        p0.clone().add(new THREE.Vector3(sx * len * 0.22, -len * 0.18, -len * 0.08)),
        p0.clone().add(new THREE.Vector3(sx * len * 0.42, -len * 0.48, -len * 0.42)),
        p0.clone().add(new THREE.Vector3(sx * len * 0.5, -len * 0.62, -len * 0.85)));
      body.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 10, b.width || 0.004, 5), m));
    }
  }
  if (look.spines) {
    const sp = look.spines, m = accent(sp.color || fins.color || '#eee'); extraMats.push(m);
    const n = sp.count || 40, cone = new THREE.ConeGeometry(0.007, sp.length || 0.05, 4);
    for (let k = 0; k < n; k++) {
      const s = 0.2 + 0.65 * ((k * 0.618) % 1), a = (k / n) * Math.PI * 2 * 7;
      const r = rad(s, sh);
      const dir = new THREE.Vector3(Math.cos(a) * sh.width / 2 * r, Math.sin(a) * H * r, 0);
      const spike = new THREE.Mesh(cone, m);
      spike.position.set(dir.x, dir.y, s - 0.5);
      spike.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize().add(new THREE.Vector3(0, 0, -0.4)).normalize());
      body.add(spike);
    }
  }
  if (look.lure) {
    const lc = look.lure.color || '#c8ffef', ms = accent(look.colors?.back || '#333'), mb = accent(lc, 1.6); extraMats.push(ms, mb);
    const top = rad(0.88, sh) * H;
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, top * 0.95, 0.38), new THREE.Vector3(0, top + 0.18, 0.45), new THREE.Vector3(0, top + 0.08, 0.62));
    body.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 10, 0.004, 5), ms));
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 8), mb);
    bulb.position.copy(curve.getPoint(1)); body.add(bulb);
  }

  // ---- eyes: a shallow glossy dome set into the head. The shared iris texture is tinted by look.eye
  // (gold, silver, red...); the pupil is black in it, and the clearcoat is the wet cornea with its highlight.
  // the same radius as the eye sockets modelled on the Blender bodies (tools/blender/fishlab_lib.py, setup_eye)
  const eyeR = THREE.MathUtils.clamp(H * 0.16, 0.019, 0.042) * (look.eyeSize || 1);
  const eyeCol = new THREE.Color(look.eye || '#d8c070');
  const irisMat = new THREE.MeshPhysicalMaterial({ color: eyeCol, map: getEyeTexture(), roughness: 0.3, metalness: 0.35,
    clearcoat: 1, clearcoatRoughness: 0.02, transparent,
    emissive: glow ? eyeCol.clone() : new THREE.Color(0), emissiveMap: glow ? getEyeTexture() : null, emissiveIntensity: glow ? 0.6 : 0 });
  // the built-in (lathe) bodies have no eye socket: a soft fold of skin-coloured flesh rings the dome instead.
  // The Blender bodies have a socket modelled round x = 0.78 x half-width (groove at 1.04 R, soft rim at 1.45 R).
  const rimCol = new THREE.Color(look.colors?.back || '#555').lerp(new THREE.Color(look.colors?.side || '#888'), 0.6).multiplyScalar(0.8);
  const pupilMat = new THREE.MeshPhysicalMaterial({ color: rimCol, roughness: 0.38, metalness: sk.metal * 0.5,
    clearcoat: 1, clearcoatRoughness: 0.1, transparent });
  const eyeZ = 0.36, eyeY = H * 0.18;
  // body surface at the eye's height (bodies are superellipses)
  const eyeSurf = sideW(EYE_V) * Math.pow(Math.max(0, 1 - Math.pow(Math.min(eyeY / eyeTop, 0.95), SECTION_E)), 1 / SECTION_E);
  const eyeX = part ? eyeSurf - eyeR * 0.24 : eyeSurf - eyeR * 0.08; // the dome stands just proud of the skin, in its socket
  const eyeGeo = eyeGeometry(eyeR), rimGeo = part ? null : new THREE.TorusGeometry(eyeR, eyeR * 0.12, 6, 24).rotateY(Math.PI / 2);
  for (const sx of [1, -1]) {
    const eye = new THREE.Mesh(eyeGeo, irisMat);
    eye.scale.set(sx * 0.45, 1, 1);
    eye.rotation.y = -sx * 0.2; // looks a little forward
    eye.position.set(sx * eyeX, eyeY, eyeZ);
    body.add(eye);
    if (!rimGeo) continue;
    const rim = new THREE.Mesh(rimGeo, pupilMat);
    rim.scale.set(0.5, 1, 1);
    rim.rotation.y = -sx * 0.2;
    rim.position.set(sx * (eyeX - eyeR * 0.02), eyeY, eyeZ);
    body.add(rim);
  }

  // fins.opacity < 0.9 = more see-through fins
  const finOpacity = fins.opacity ?? 0.9;
  const allFins = [finMat, ...[...finMats.values()].filter((m) => m !== finMat)];
  for (const m of allFins) m.opacity = finOpacity;
  if (fins.color && !finMat.map) finMat.color.set(fins.color);
  group.userData = { tail, body, mats: [bodyMat, finMat, irisMat, pupilMat, ...allFins.slice(1), ...extraMats, ...extraWhip], finOpacity, finMats: allFins };
  if (hashed) {
    group.userData.hashed = true;
    for (const m of group.userData.mats) { m.transparent = false; m.depthWrite = true; m.opacity = 1; }
    if (rayTex) for (const m of allFins) m.alphaTest = 0.3; // solid fins: the soft edge becomes a cut-out
  }
  return group;
}

/** A fin's rays: the fin colour, more saturated and darker. */
function rayShade(c) {
  const hsl = {}; c.getHSL(hsl);
  return new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 1.2 + 0.08), hsl.l * 0.5);
}

/**
 * The shared fin texture is grey (R) with a ray mask (G) and alpha (A): the membrane takes the material
 * colour, the rays their own tint. One small shader change, the same for every fin (one program).
 */
function tintFinRays(m, rayColor) {
  const u = { value: rayColor.clone() };
  m.userData.rayTint = u.value;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.rayTint = u;
    shader.fragmentShader = 'uniform vec3 rayTint;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
#ifdef USE_MAP
  vec4 finTexel = texture2D( map, vMapUv );
  diffuseColor.rgb = mix( diffuseColor.rgb, rayTint, finTexel.g ) * pow( finTexel.r, 2.2 );
  diffuseColor.a *= finTexel.a;
#endif`);
  };
  m.customProgramCacheKey = () => 'fin-rays-1';
}

// ---------------------------------------------------------------- fin shapes
// Drawn in XY with +x toward the head; (0,0) is where the fin meets the body.

function tailShape(type, h) {
  const s = new THREE.Shape();
  switch (type) {
    case 'square':
      s.moveTo(0.03, h * 0.12);
      s.quadraticCurveTo(-0.08, h * 0.5, -0.2, h * 0.85);
      s.quadraticCurveTo(-0.22, 0, -0.2, -h * 0.85);
      s.quadraticCurveTo(-0.08, -h * 0.5, 0.03, -h * 0.12);
      break;
    case 'round':
      s.moveTo(0.03, h * 0.12);
      s.bezierCurveTo(-0.1, h * 0.9, -0.28, h * 0.55, -0.27, 0);
      s.bezierCurveTo(-0.28, -h * 0.55, -0.1, -h * 0.9, 0.03, -h * 0.12);
      break;
    case 'lunate': // deep crescent, like a tuna
      s.moveTo(0.03, h * 0.08);
      s.quadraticCurveTo(-0.08, h * 0.6, -0.24, h * 1.1);
      s.quadraticCurveTo(-0.13, h * 0.3, -0.1, 0);
      s.quadraticCurveTo(-0.13, -h * 0.3, -0.24, -h * 1.1);
      s.quadraticCurveTo(-0.08, -h * 0.6, 0.03, -h * 0.08);
      break;
    default: // forked
      s.moveTo(0.03, h * 0.1);
      s.quadraticCurveTo(-0.09, h * 0.45, -0.25, h * 0.95);
      s.quadraticCurveTo(-0.17, h * 0.3, -0.16, 0);
      s.quadraticCurveTo(-0.17, -h * 0.3, -0.25, -h * 0.95);
      s.quadraticCurveTo(-0.09, -h * 0.45, 0.03, -h * 0.1);
  }
  return s;
}

function dorsalShape(type, H, base) {
  const s = new THREE.Shape();
  switch (type) {
    case 'spiky': { // spiny front half, soft rear half (perch, bass)
      s.moveTo(0.17, 0);
      const spines = 7;
      for (let k = 0; k < spines; k++) {
        const x = 0.17 - k * 0.032;
        s.lineTo(x - 0.008, H * (0.55 + 0.25 * Math.sin((k / spines) * Math.PI)));
        s.lineTo(x - 0.024, H * 0.3);
      }
      s.quadraticCurveTo(-0.12, H * 0.62, -0.2, H * 0.2);
      s.lineTo(-0.22, 0);
      break;
    }
    case 'long':
      s.moveTo(0.28, 0);
      s.quadraticCurveTo(0.2, H * 0.4, 0.0, H * 0.35);
      s.quadraticCurveTo(-0.25, H * 0.3, -0.38, 0);
      break;
    case 'sail':
      s.moveTo(0.18, 0);
      s.quadraticCurveTo(0.12, H * 1.4, -0.1, H * 1.55);
      s.quadraticCurveTo(-0.18, H * 0.8, -0.26, 0);
      break;
    default: // small
      s.moveTo(0.12, 0);
      s.quadraticCurveTo(0.04, H * 0.75, -0.08, H * 0.6);
      s.lineTo(-0.12, 0);
  }
  traceBase(s, s.currentPoint.x, s.getPoints()[0].x, base);
  return s;
}

/** Close a fin outline along the body surface, from x0 back to x1. */
function traceBase(shape, x0, x1, base) {
  const steps = 10;
  for (let k = 0; k <= steps; k++) {
    const x = x0 + (x1 - x0) * (k / steps);
    shape.lineTo(x, base(x));
  }
}

// ---------------------------------------------------------------- textures

/** Seeded random numbers (Park-Miller), so a species always gets the same skin. */
function seeded(str) {
  let seed = [...str].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2147483647, 7) || 1;
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

/**
 * Fractal value noise in 0..1, w x h, wrapping round in x (the belly seam stays invisible).
 * cell: lattice size of the first octave in pixels; sx > 1 stretches the blobs round the body.
 */
function fbm(w, h, rnd, cell, octaves = 4, sx = 1) {
  const out = new Float32Array(w * h);
  let amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) {
    const gx = Math.max(2, Math.round(w / (cell * sx))), gy = Math.max(1, Math.round(h / cell));
    const L = new Float32Array(gx * (gy + 1));
    for (let i = 0; i < L.length; i++) L[i] = rnd();
    for (let y = 0; y < h; y++) {
      const fy = ((y + 0.5) / h) * gy, iy = Math.min(gy - 1, Math.floor(fy)), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < w; x++) {
        const fx = ((x + 0.5) / w) * gx, fl = Math.floor(fx), tx = fx - fl, s = tx * tx * (3 - 2 * tx);
        const ix = fl % gx, ix1 = (ix + 1) % gx;
        const a = L[iy * gx + ix], b = L[iy * gx + ix1], c = L[(iy + 1) * gx + ix], d = L[(iy + 1) * gx + ix1];
        out[y * w + x] += amp * ((a + (b - a) * s) * (1 - sy) + (c + (d - c) * s) * sy);
      }
    }
    total += amp; amp *= 0.5; cell /= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function makeCanvas(w, h) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  return cv;
}

/** A small canvas from per-pixel values: fn(i, x, y) -> [r, g, b, a] in 0..255. Drawn scaled up, it stays smooth. */
function pixelCanvas(w, h, fn) {
  const cv = makeCanvas(w, h), g = cv.getContext('2d'), im = g.createImageData(w, h), d = im.data;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) { const p = fn(i, x, y); d[i * 4] = p[0]; d[i * 4 + 1] = p[1]; d[i * 4 + 2] = p[2]; d[i * 4 + 3] = p[3]; }
  g.putImageData(im, 0, 0);
  return cv;
}

const hexRgb = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b].map((x) => Math.round(THREE.MathUtils.clamp(x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055, 0, 1) * 255)); };
const rgba = (hex, a) => { const [r, g, b] = hexRgb(hex); return `rgba(${r},${g},${b},${a})`; };
const upOfU = (u) => (u < 0.5 ? u : 1 - u);

/**
 * Paint the skin colour. Canvas x = around the body (u: 0 belly, 0.25 one side, 0.5 back,
 * 0.75 other side, 1 belly); canvas y = along the body (top row = nose).
 * The relief (scales) comes from the shared detail maps; here only colour.
 */
function getSkin(fish, opts) {
  if (skinCache.has(fish.id)) return skinCache.get(fish.id);
  if (!HAS_DOM) return null; // Node/tests: no canvas, the material falls back to plain colour
  // painted ahead of time and not quite finished (see prepareSkins): finish that one
  const steps = skinJobs.get(fish.id) || paintSkin(fish, opts);
  skinJobs.delete(fish.id);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** getSkin()'s arguments for a species, worked out from its body exactly as createFishModel() does. */
function skinArgs(fish) {
  const look = fish.look || {};
  const sh = typeof look.shape === 'object' ? look.shape : SHAPES[look.shape] || SHAPES.torpedo;
  const shapeKey = typeof look.shape === 'string' && PARTS?.['body_' + look.shape] ? look.shape : 'torpedo';
  const part = PARTS?.['body_' + shapeKey] || null;
  const H0 = sh.depth / 2, ky = part ? sh.depth / (part.prof.maxTop + part.prof.maxBot) : 1;
  const rad = (s) => (part ? (part.prof.top(s) * ky) / H0 : bodyRadius(s, sh));
  const sk = skinLook(fish, shapeKey);
  const eyeTop = Math.max(rad(EYE_V) * H0, 1e-3);
  const eyeU = upOfYn(Math.min(0.18 * H0 / eyeTop, 0.95));
  return { eyeU, pockets: sk.pockets, low: lowTier(), anatomy: ANATOMY[shapeKey] || ANATOMY.torpedo, scales: sk.scales };
}

/**
 * Painting a species' skin takes 20-30 ms (much more on integrated graphics) and used to happen on the frame
 * that species first swam up to the float. prepareSkins(list) queues the species that may bite next (most
 * likely first); pumpSkins(ms, renderer) then paints them a step at a time, a few milliseconds per frame, and
 * sends each finished skin to the graphics card. A skin still half painted when its fish turns up is simply
 * finished on the spot.
 */
const skinJobs = new Map();   // fish id -> painting in progress
let skinQueue = [], skinUpload = [];
export function prepareSkins(list) {
  if (!HAS_DOM) return;
  skinQueue = list.filter((f) => !skinCache.has(f.id));
}
export function pumpSkins(budgetMs = 3, renderer = null) {
  if (!HAS_DOM || (!skinQueue.length && !skinUpload.length)) return;
  const t0 = performance.now();
  if (skinUpload.length) { // one upload per frame, in a frame of its own
    const tex = skinUpload.shift();
    try { renderer?.initTexture(tex); } catch { /* sent on first use instead */ }
    return;
  }
  while (skinQueue.length && performance.now() - t0 < budgetMs) {
    const fish = skinQueue[0];
    if (skinCache.has(fish.id)) { skinQueue.shift(); continue; }
    let job = skinJobs.get(fish.id);
    if (!job) { job = paintSkin(fish, skinArgs(fish)); skinJobs.set(fish.id, job); }
    const r = job.next();
    if (r.done) { skinJobs.delete(fish.id); skinQueue.shift(); if (r.value && renderer) skinUpload.push(r.value); return; }
  }
}

/**
 * One step (a few milliseconds) of painting a species' skin ahead of time, for callers that keep their own
 * queue (the catalog's portraits). True once the skin is ready, so createFishModel() won't paint on the spot.
 */
export function skinStep(fish) {
  if (!HAS_DOM || skinCache.has(fish.id)) return true;
  let job = skinJobs.get(fish.id);
  if (!job) { job = paintSkin(fish, skinArgs(fish)); skinJobs.set(fish.id, job); }
  const r = job.next();
  if (r.done) { skinJobs.delete(fish.id); return true; }
  return false;
}

/** The skin painting, in steps of a few milliseconds each (it yields between them); returns the texture. */
function* paintSkin(fish, { eyeU = 0.29, pockets = 0.3, low = false, anatomy = ANATOMY.torpedo, scales = 'mid' } = {}) {
  const look = fish.look || {};
  const col = look.colors || { back: '#445566', side: fish.color || '#8899aa', belly: '#f2f2ee' };
  const pat = look.pattern || { type: 'none' };
  const W = low ? 512 : 1024, Hh = W / 2, k = W / 1024; // k: patterns are sized for the 1024 skin
  const cv = makeCanvas(W, Hh);
  const g = cv.getContext('2d');
  g.imageSmoothingQuality = 'high';
  const Y = (v) => (1 - v) * Hh;
  const rnd = seeded(fish.id);

  // 1) countershading: dark back with a darker ridge, bright (silvery) flanks, pale belly; mirrored round the back
  const back = new THREE.Color(col.back), side = new THREE.Color(col.side), belly = new THREE.Color(col.belly);
  const tone = (up) => {
    const c = belly.clone().lerp(side, smooth(0.06, 0.2, up)).lerp(back, smooth(0.27, 0.44, up));
    return c.multiplyScalar((1 - 0.25 * smooth(0.43, 0.5, up)) * (1 + 0.06 * Math.exp(-(((up - 0.22) / 0.05) ** 2))));
  };
  const grad = g.createLinearGradient(0, 0, W, 0);
  for (let i = 0; i <= 50; i++) { const up = i / 100, s = '#' + tone(up).getHexString(); grad.addColorStop(up, s); grad.addColorStop(1 - up, s); }
  g.fillStyle = grad; g.fillRect(0, 0, W, Hh);

  // 2) along the body: darker crown and snout, darker tail stalk on top
  const crown = g.createLinearGradient(0, Y(1), 0, Y(0.7));
  crown.addColorStop(0, 'rgba(0,0,0,0.24)'); crown.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = crown; g.fillRect(W * 0.32, 0, W * 0.36, Y(0.7));
  const stalk = g.createLinearGradient(0, Y(0.25), 0, Y(0));
  stalk.addColorStop(0, 'rgba(0,0,0,0)'); stalk.addColorStop(1, 'rgba(0,0,0,0.16)');
  g.fillStyle = stalk; g.fillRect(W * 0.18, Y(0.25), W * 0.64, Hh * 0.25);
  yield;

  // 3) natural irregularity: broad mottling and a fine grain over everything
  const big = fbm(128, 64, rnd, 18, 4);
  g.globalCompositeOperation = 'soft-light'; g.globalAlpha = 0.55;
  g.drawImage(pixelCanvas(128, 64, (i) => { const v = THREE.MathUtils.clamp(128 + (big[i] - 0.5) * 420, 0, 255); return [v, v, v, 255]; }), 0, 0, W, Hh);
  yield;
  const fine = fbm(256, 128, rnd, 6, 2);
  g.globalCompositeOperation = 'overlay'; g.globalAlpha = 0.16;
  g.drawImage(pixelCanvas(256, 128, (i) => { const v = THREE.MathUtils.clamp(128 + (fine[i] - 0.5) * 500, 0, 255); return [v, v, v, 255]; }), 0, 0, W, Hh);
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  // keep the belly clean and pale
  const bel = g.createLinearGradient(0, 0, W, 0), bc = '#' + belly.getHexString();
  bel.addColorStop(0, rgba(bc, 0.55)); bel.addColorStop(0.1, rgba(bc, 0)); bel.addColorStop(0.9, rgba(bc, 0)); bel.addColorStop(1, rgba(bc, 0.55));
  g.fillStyle = bel; g.fillRect(0, 0, W, Hh);
  yield;

  // 4) markings, on their own layer: irregular shapes, broken up by noise, then softened onto the skin
  const layer = makeCanvas(W, Hh), lg = layer.getContext('2d');
  lg.imageSmoothingQuality = 'high';
  for (const p of Array.isArray(pat) ? pat : [pat]) paintPattern(lg, p, W, Hh, Y, rnd, k);
  lg.globalAlpha = 1;
  yield;
  if (!(Array.isArray(pat) ? pat : [pat]).every((p) => !p.type || p.type === 'none')) {
    const br = fbm(256, 128, rnd, 5, 3);
    lg.globalCompositeOperation = 'destination-out';
    lg.drawImage(pixelCanvas(256, 128, (i) => [0, 0, 0, smooth(0.5, 0.74, br[i]) * 150]), 0, 0, W, Hh);
    lg.globalCompositeOperation = 'source-over';
    yield;
    if ('filter' in g) g.filter = `blur(${(1.4 * k).toFixed(2)}px)`;
    g.drawImage(layer, 0, 0);
    if ('filter' in g) g.filter = 'none';
  }
  yield;

  // 5) the head: the skin carried on forward (darker on top, uneven tone, mottling, pigment speckles), then
  // anatomy: lateral line, gill cover, eye socket, nostril, lips
  paintHead(g, W, Hh, Y, k, rnd, col, pat, anatomy);
  yield;
  paintDetails(g, W, Hh, Y, k, eyeU, col, anatomy);
  yield;

  // 6) scale pockets: each scale is a little darker where it emerges from under the one in front
  const pk = getScalePockets(scales);
  if (pk && pockets > 0) {
    g.globalCompositeOperation = 'multiply'; g.globalAlpha = pockets;
    g.drawImage(pk, 0, 0, W, Hh);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  skinCache.set(fish.id, tex);
  return tex;
}

function paintPattern(g, pat, W, Hh, Y, rnd, k) {
  g.globalAlpha = 1;
  const color = pat.color || '#000';
  g.fillStyle = color;
  g.strokeStyle = color;
  const count = pat.count || 6;
  const X = (u) => u * W;
  const sides = (fn) => { for (const side of [0, 1]) fn(side); }; // paint both flanks
  // an upper-body position round the body: u' biased toward the back, either flank
  const flankU = (lo = 0.22, bias = 0.8) => { const up = 0.5 - (0.5 - lo) * Math.pow(rnd(), bias); return rnd() < 0.5 ? up : 1 - up; };
  // an irregular blob (wobbly outline) of radii rx, ry pixels
  const blob = (u, v, rx, ry, rot = 0, rough = 0.3) => {
    const n = 22, p1 = rnd() * 6.3, p2 = rnd() * 6.3, p3 = rnd() * 6.3;
    const a1 = rough * (0.5 + rnd() * 0.5), a2 = rough * 0.5 * rnd(), a3 = rough * 0.3 * rnd();
    const cx = X(u), cy = Y(v), cr = Math.cos(rot), sr = Math.sin(rot);
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, r = 1 + a1 * Math.sin(2 * a + p1) + a2 * Math.sin(3 * a + p2) + a3 * Math.sin(5 * a + p3);
      const px = Math.cos(a) * rx * r, py = Math.sin(a) * ry * r;
      const x = cx + px * cr - py * sr, y = cy + px * sr + py * cr;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.closePath(); g.fill();
  };
  // fill a noise field as a soft mask in the pattern colour: alphaFn(noise, u', v) -> 0..1
  const noiseMask = (w, h, cell, oct, sx, alphaFn) => {
    const n = fbm(w, h, rnd, cell, oct, sx), [r, gg, b] = hexRgb(color);
    g.drawImage(pixelCanvas(w, h, (i, x, y) => [r, gg, b, 255 * clamp01(alphaFn(n[i], upOfU((x + 0.5) / w), 1 - (y + 0.5) / h))]), 0, 0, W, Hh);
  };
  // fades across the body from the back (opaque) toward the belly
  const backFade = (ext, a = 1) => {
    const gr = g.createLinearGradient(X(0.5 - ext), 0, X(0.5 + ext), 0);
    gr.addColorStop(0, rgba(color, 0)); gr.addColorStop(0.3, rgba(color, a)); gr.addColorStop(0.7, rgba(color, a)); gr.addColorStop(1, rgba(color, 0));
    return gr;
  };

  switch (pat.type) {
    case 'speckles': // fine freckles all over the upper body
      for (let i = 0; i < count * 70; i++) {
        g.globalAlpha = 0.3 + rnd() * 0.5;
        const r = (0.7 + rnd() * rnd() * 2.4) * k;
        blob(flankU(0.2, 0.9), 0.05 + rnd() * 0.9, r, r * (0.8 + rnd() * 0.4), rnd() * 3, 0.25);
      }
      break;
    case 'rosettes': // broken rings with a paler centre (leopard-like)
      for (let i = 0; i < count * 8; i++) {
        const u = 0.26 + rnd() * 0.48, v = 0.1 + rnd() * 0.78, r = (6 + rnd() * 8) * k;
        g.globalAlpha = 0.6 + rnd() * 0.25; g.lineWidth = (2.5 + rnd() * 2.5) * k;
        for (let a = 0; a < 4; a++) {
          if (rnd() < 0.2) continue;
          const a0 = a * 1.57 + rnd() * 0.5;
          g.beginPath(); g.ellipse(X(u), Y(v), r * (0.9 + rnd() * 0.25), r * (0.8 + rnd() * 0.3), rnd(), a0, a0 + 0.8 + rnd() * 0.5); g.stroke();
        }
      }
      break;
    case 'saddles': // dark blotches over the back, fading down the flanks
      for (let i = 0; i < count; i++) {
        const v = 0.15 + (i / Math.max(1, count - 1)) * 0.65 + (rnd() - 0.5) * 0.03;
        g.globalAlpha = 0.5 + rnd() * 0.2; g.fillStyle = backFade(0.2);
        blob(0.5, v, W * (0.15 + rnd() * 0.05), Hh * (0.03 + rnd() * 0.015), (rnd() - 0.5) * 0.2, 0.35);
      }
      break;
    case 'ocellus': { // eye-spot(s) near the tail: dark disc with a bright ring
      const v = pat.at ?? 0.22;
      sides((side) => {
        const u = side ? 0.66 : 0.34;
        g.globalAlpha = 0.95; g.fillStyle = pat.ring || '#ffffff'; blob(u, v, 22 * k, 21 * k, 0, 0.08);
        g.fillStyle = color; blob(u, v, 15.5 * k, 15 * k, 0, 0.1);
      });
      break;
    }
    case 'neon': // one glowing line along each flank, gently wavering
      g.globalAlpha = 0.95; g.lineWidth = (pat.width || 10) * k; g.lineCap = 'round';
      g.shadowColor = color; g.shadowBlur = 14 * k;
      sides((side) => {
        const u = side ? 0.62 : 0.38, ph = rnd() * 6;
        g.beginPath();
        for (let v = 0.9; v >= 0.12; v -= 0.02) { const x = X(u + Math.sin(v * 9 + ph) * 0.004); if (v > 0.89) g.moveTo(x, Y(v)); else g.lineTo(x, Y(v)); }
        g.stroke();
      });
      g.shadowBlur = 0;
      break;
    case 'reticulated': { // wavy lines over the back that now and then join up (mackerel bars, wrasse nets)
      const n = count * 5, ys = [];
      g.lineCap = 'round'; g.lineJoin = 'round';
      for (let i = 0; i < n; i++) {
        const vc = 0.08 + ((i + 0.3 + rnd() * 0.4) / n) * 0.72, ext = 0.13 + rnd() * 0.07, f1 = 25 + rnd() * 20, ph = rnd() * 6, amp = 0.006 + rnd() * 0.008;
        const vAt = (u) => vc + Math.sin(u * f1 + ph) * amp + Math.sin(u * 61 + ph * 3) * amp * 0.3 + (u - 0.5) * (rnd() - 0.5) * 0.02;
        g.globalAlpha = 0.55 + rnd() * 0.3; g.lineWidth = (2 + rnd() * 2.5) * k;
        g.beginPath();
        for (let u = 0.5 - ext; u <= 0.5 + ext; u += 0.006) { const y = Y(vAt(u)); if (u === 0.5 - ext) g.moveTo(X(u), y); else g.lineTo(X(u), y); }
        g.stroke();
        ys.push(vc);
      }
      for (let i = 0; i < n * 2; i++) { // short links between neighbouring lines
        const j = Math.floor(rnd() * (ys.length - 1)), u = 0.5 + (rnd() - 0.5) * 0.3;
        g.globalAlpha = 0.5; g.lineWidth = (1.5 + rnd() * 1.5) * k;
        g.beginPath(); g.moveTo(X(u), Y(ys[j])); g.quadraticCurveTo(X(u + (rnd() - 0.5) * 0.03), Y((ys[j] + ys[j + 1]) / 2), X(u + (rnd() - 0.5) * 0.04), Y(ys[j + 1])); g.stroke();
      }
      break;
    }
    case 'patch': { // a soft-edged colour patch: v = [from, to] along the body
      const [v0, v1] = pat.v || [0.3, 0.7];
      g.globalAlpha = pat.alpha ?? 0.85;
      blob(0.5, (v0 + v1) / 2, W * (pat.width || 0.25), Hh * (v1 - v0) / 2, 0, 0.12);
      break;
    }
    case 'blobs': // big irregular patches (koi-like)
      for (let i = 0; i < count; i++) {
        g.globalAlpha = 0.9;
        blob(0.3 + rnd() * 0.4, 0.15 + rnd() * 0.7, (30 + rnd() * 60) * k, (20 + rnd() * 40) * k, rnd() * 3, 0.35);
      }
      break;
    case 'rings': // thin wavering rings all the way round (seahorses, sea snakes)
      g.globalAlpha = 0.5; g.lineWidth = 3 * k;
      for (let i = 0; i < count; i++) {
        const v = 0.05 + (i / count) * 0.9, ph = rnd() * 6;
        g.beginPath();
        for (let x = 0; x <= W; x += 8 * k) { const y = Y(v) + Math.sin((x / W) * 12 + ph) * 1.5 * k; if (x) g.lineTo(x, y); else g.moveTo(x, y); }
        g.stroke();
      }
      break;
    case 'bars': // vertical bars over the back, tapering and fading down the flanks, with ragged edges
      for (let i = 0; i < count; i++) {
        const vc = 0.18 + (i / Math.max(1, count - 1)) * 0.56 + (rnd() - 0.5) * 0.02;
        const ext = 0.3 + rnd() * 0.05, bw = Hh * (0.036 + rnd() * 0.014), lean = (rnd() - 0.5) * 0.02, ph = rnd() * 6;
        g.globalAlpha = 0.6 + rnd() * 0.15; g.fillStyle = backFade(ext);
        const pts = [];
        for (let s = -1; s <= 1.0001; s += 0.05) {
          const up = Math.abs(s) * ext, taper = 1 - 0.45 * Math.abs(s);
          pts.push([0.5 + s * ext, vc + lean * Math.abs(s), bw * taper, Math.sin(s * 7 + ph) * 0.25 + Math.sin(s * 17 + ph * 2) * 0.12, up]);
        }
        g.beginPath();
        pts.forEach(([u, v, w, wob], j) => { const x = X(u), y = Y(v) - w * (1 + wob); if (j) g.lineTo(x, y); else g.moveTo(x, y); });
        for (let j = pts.length - 1; j >= 0; j--) { const [u, v, w, wob] = pts[j]; g.lineTo(X(u), Y(v) + w * (1 - wob * 0.8)); }
        g.closePath(); g.fill();
      }
      break;
    case 'stripes': // dark lines running nose to tail, made of dashes along the scale rows
      for (let i = 1; i <= count; i++) {
        for (const sgn of [-1, 1]) {
          const u0 = 0.5 + sgn * (0.06 + i * 0.032), ph = rnd() * 6;
          for (let v = 0.8; v > 0.1; v -= 0.012) {
            if (rnd() < 0.1) continue;
            g.globalAlpha = 0.5 + rnd() * 0.25;
            const u = u0 + sgn * (LATERAL(v) - 0.33) * 0.15 + Math.sin(v * 14 + ph) * 0.003;
            const taper = smooth(0.08, 0.2, v) * (1 - smooth(0.72, 0.82, v)) * 0.6 + 0.4;
            blob(u, v, 3.2 * k * taper, Hh * 0.0085, 0, 0.2);
          }
        }
      }
      break;
    case 'band': // one bright lateral band (minnows, sardines), its edges wavering a little
      sides((side) => {
        const u = side ? 0.71 : 0.29, ph = rnd() * 6;
        const b = g.createLinearGradient(X(u - 0.055), 0, X(u + 0.055), 0);
        b.addColorStop(0, rgba(color, 0)); b.addColorStop(0.5, rgba(color, 1)); b.addColorStop(1, rgba(color, 0));
        g.fillStyle = b; g.globalAlpha = 0.8;
        g.beginPath();
        for (let v = 0.92; v >= 0.06; v -= 0.02) { const w = 0.05 + Math.sin(v * 11 + ph) * 0.006; if (v > 0.91) g.moveTo(X(u - w), Y(v)); else g.lineTo(X(u - w), Y(v)); }
        for (let v = 0.06; v <= 0.92; v += 0.02) g.lineTo(X(u + 0.05 + Math.sin(v * 13 + ph) * 0.006), Y(v));
        g.closePath(); g.fill();
      });
      break;
    case 'spots': // irregular spots of mixed size, densest over the back
      for (let i = 0; i < count * 12; i++) {
        g.globalAlpha = 0.55 + rnd() * 0.3;
        const r = (2.2 + rnd() * rnd() * 7) * k;
        blob(flankU(0.24, 0.7), 0.12 + rnd() * 0.75, r, r * (0.75 + rnd() * 0.4), rnd() * 3, 0.28);
      }
      break;
    case 'mottled': // organic blotches from noise, strongest over the back
      noiseMask(128, 64, 13, 4, 1.3, (n, up) => smooth(0.5, 0.66, n) * 0.75 * (0.3 + 0.7 * smooth(0.1, 0.3, up)));
      break;
    case 'glow': // soft luminous patches and sparkles
      for (let i = 0; i < 14; i++) {
        const u = 0.25 + rnd() * 0.5, v = 0.1 + rnd() * 0.8;
        const rg = g.createRadialGradient(X(u), Y(v), 0, X(u), Y(v), (40 + rnd() * 50) * k);
        rg.addColorStop(0, color); rg.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalAlpha = 0.5; g.fillStyle = rg; g.fillRect(0, 0, W, Hh);
      }
      g.fillStyle = '#ffffff';
      for (let i = 0; i < 160; i++) {
        g.globalAlpha = 0.4 + rnd() * 0.6;
        g.beginPath(); g.arc(rnd() * W, rnd() * Hh, (0.8 + rnd() * 1.6) * k, 0, Math.PI * 2); g.fill();
      }
      break;
  }
  g.globalAlpha = 1;
}

/**
 * Real heads are skin, not lacquer: a darker crown, a tone that wanders, mottling and fine dark pigment
 * dots (thickest on top), all fading out over the gill cover into the scaled body's own markings.
 */
function paintHead(g, W, Hh, Y, k, rnd, col, pat, anatomy) {
  const op = anatomy.op ?? 0.76, v0 = op - 0.07, rowsH = Y(v0);
  const back = new THREE.Color(col.back), dark = back.clone().multiplyScalar(0.45), side = new THREE.Color(col.side);
  const warm = side.clone().lerp(back, 0.35).offsetHSL(0.015, 0.06, 0);
  const PWh = 256, PHh = 64, n1 = fbm(PWh, PHh, rnd, 9, 4, 1.4), n2 = fbm(PWh, PHh, rnd, 20, 3);
  const vOf = (y) => 1 - ((y + 0.5) / PHh) * (1 - v0);
  const [dr, dg, db] = hexRgb('#' + dark.getHexString()), [wr, wg, wb] = hexRgb('#' + warm.getHexString());
  // darker crown and blotches
  g.drawImage(pixelCanvas(PWh, PHh, (i, x, y) => {
    const up = upOfU((x + 0.5) / PWh), v = vOf(y), hw = smooth(op - 0.05, op + 0.015, v);
    const top = smooth(0.28, 0.5, up), mott = smooth(0.5, 0.74, n1[i]) * (0.35 + 0.65 * smooth(0.12, 0.34, up));
    return [dr, dg, db, 255 * hw * clamp01(0.3 * top + 0.26 * mott)];
  }), 0, 0, W, rowsH);
  // the tone wanders: warmer and cooler patches on the cheeks and gill cover
  g.drawImage(pixelCanvas(PWh, PHh, (i, x, y) => {
    const up = upOfU((x + 0.5) / PWh), v = vOf(y), hw = smooth(op - 0.05, op + 0.015, v);
    return [wr, wg, wb, 255 * hw * 0.3 * smooth(0.45, 0.7, n2[i]) * smooth(0.05, 0.15, up)];
  }), 0, 0, W, rowsH);
  // pigment speckles, in the species' own marking colour when it has spots or speckles
  const pats = Array.isArray(pat) ? pat : [pat];
  const spotCol = pats.find((p) => /spots|speckles/.test(p.type))?.color || '#' + dark.getHexString();
  g.fillStyle = spotCol;
  for (let i = 0; i < 420; i++) {
    const up = 0.16 + 0.34 * Math.sqrt(rnd()), v = op - 0.02 + rnd() * (0.985 - op);
    if (rnd() > 0.35 + 0.65 * smooth(0.22, 0.45, up)) continue; // most of them on top
    const u = rnd() < 0.5 ? up : 1 - up, r = (0.6 + rnd() * rnd() * 1.6) * k;
    g.globalAlpha = (0.18 + rnd() * 0.32) * smooth(op - 0.02, op + 0.02, v);
    g.beginPath(); g.ellipse(u * W, Y(v), r, r * (0.8 + rnd() * 0.4), rnd() * 3, 0, Math.PI * 2); g.fill();
  }
  g.globalAlpha = 1;
}

function paintDetails(g, W, Hh, Y, k, eyeU, col, anatomy) {
  const X = (u) => u * W;
  g.globalAlpha = 1; g.lineCap = 'round';
  const op = anatomy.op, opC = anatomy.c ?? 0.045, [ynLo, ynHi] = anatomy.yn || [-0.9, 0.72], mouth = anatomy.mouth;
  // lateral line: a fine pale line of pores along the body's groove, from the gill cover to the tail
  const vEnd = Math.min(0.8, (op ?? 0.72) - 0.015);
  for (const side of [0, 1]) {
    const U = (v) => X(side ? 1 - LATERAL(v) : LATERAL(v));
    g.strokeStyle = 'rgba(255,255,255,0.2)'; g.lineWidth = 1.5 * k;
    g.beginPath(); g.moveTo(U(vEnd), Y(vEnd));
    for (let v = vEnd; v > 0.05; v -= 0.01) g.lineTo(U(v), Y(v));
    g.stroke();
    g.fillStyle = 'rgba(20,20,20,0.26)';
    for (let v = vEnd; v > 0.06; v -= 0.011) { g.beginPath(); g.ellipse(U(v), Y(v), 1.1 * k, 1.6 * k, 0, 0, Math.PI * 2); g.fill(); }
  }
  // soft shading (the shadow under the gill flap and the lips) goes on its own layer, blurred once at the end
  const soft = makeCanvas(W, Hh), sg = soft.getContext('2d');
  sg.lineCap = 'round';
  for (const side of [0, 1]) {
    g.save(); sg.save();
    if (side) { g.translate(W, 0); g.scale(-1, 1); sg.translate(W, 0); sg.scale(-1, 1); } // the other flank, mirrored
    if (op) {
      // gill cover: a shadowed rear edge with a bright rim just ahead of it (the modelled lip catches light
      // too), a sheen on the cheek and the faint preopercle line
      const u0 = upOfYn(ynLo), u1 = upOfYn(ynHi);
      const cheek = g.createRadialGradient(X(0.24), Y(op + 0.06), 0, X(0.24), Y(op + 0.06), Hh * 0.07);
      cheek.addColorStop(0, 'rgba(255,255,255,0.13)'); cheek.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = cheek; g.fillRect(X(0.08), Y(op + 0.16), X(0.32), Hh * 0.2);
      const edge = (c, dv, style, width, until = 1) => {
        c.strokeStyle = style; c.lineWidth = width;
        for (let up = u0; up < u1; up += 0.008) {
          const yn = ynOfUp(up); if (yn > until) break;
          c.globalAlpha = smooth(ynLo - 0.05, ynLo + 0.15, yn) * (1 - smooth(ynHi - 0.17, ynHi, yn));
          c.beginPath(); c.moveTo(X(up), Y(gillEdge(up, op, opC) + dv)); c.lineTo(X(up + 0.008), Y(gillEdge(up + 0.008, op, opC) + dv)); c.stroke();
        }
        c.globalAlpha = 1;
      };
      // only a soft shadow just under the flap's edge, a faint catch-light on the flap and the preopercle
      edge(sg, -0.005, 'rgba(0,0,0,0.12)', 6 * k);
      edge(sg, -0.0015, 'rgba(0,0,0,0.1)', 2.5 * k);
      edge(sg, 0.004, 'rgba(255,255,255,0.12)', 2.5 * k);
      edge(sg, 0.05, 'rgba(0,0,0,0.08)', 2 * k, 0.45);
    }
    // eye socket: a soft darker ring under the eye, and the nostrils just ahead of it
    g.save(); g.translate(X(eyeU), Y(EYE_V)); g.scale(1, 0.42);
    const sock = g.createRadialGradient(0, 0, Hh * 0.03, 0, 0, Hh * 0.085);
    sock.addColorStop(0, 'rgba(0,0,0,0.28)'); sock.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = sock; g.beginPath(); g.arc(0, 0, Hh * 0.085, 0, Math.PI * 2); g.fill();
    g.restore();
    const nv = EYE_V + (1 - EYE_V) * 0.42, nu = Math.min(0.45, eyeU + 0.04);
    g.fillStyle = 'rgba(10,8,6,0.5)';
    g.beginPath(); g.ellipse(X(nu), Y(nv), 2 * k, 1.5 * k, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(X(nu - 0.005), Y(nv + 0.013), 1.6 * k, 1.2 * k, 0, 0, Math.PI * 2); g.fill();
    if (mouth) {
      // mouth: along the body's mouth line
      const [gape, tip, drop] = mouth;
      const pts = [];
      for (let s = 1; s >= gape - 0.001; s -= (1 - gape) / 12) pts.push([upOfYn(Math.max(-0.95, Math.min(0.95, tip - drop * Math.min((1 - s) / (1 - gape), 1.2)))), s]);
      const strip = (d0, d1, fill, c = g) => {
        c.fillStyle = fill; c.beginPath();
        pts.forEach(([u, s], j) => (j ? c.lineTo(X(u + d0), Y(s)) : c.moveTo(X(u + d0), Y(s))));
        for (let j = pts.length - 1; j >= 0; j--) c.lineTo(X(pts[j][0] + d1), Y(pts[j][1]));
        c.closePath(); c.fill();
      };
      // a lip line: a fine dark line, a slight shadow under the upper lip, the lip's own edge a touch
      // darker and catching light along its rim, and a pale chin
      const line = (du, style, width) => {
        g.strokeStyle = style; g.lineWidth = width;
        g.beginPath(); pts.forEach(([u, s], j) => (j ? g.lineTo(X(u + du), Y(s)) : g.moveTo(X(u + du), Y(s)))); g.stroke();
      };
      strip(-0.05, -0.004, rgba(col.belly, 0.25), sg);
      strip(-0.012, 0, 'rgba(0,0,0,0.2)', sg);
      strip(0.002, 0.016, 'rgba(0,0,0,0.1)', sg);
      line(0, 'rgba(30,18,12,0.6)', 1.8 * k);
      line(0.01, 'rgba(255,255,255,0.13)', 1.2 * k);
    }
    g.restore(); sg.restore();
  }
  if ('filter' in g) g.filter = `blur(${(1.6 * k).toFixed(2)}px)`;
  g.drawImage(soft, 0, 0);
  if ('filter' in g) g.filter = 'none';
  // snout tip a little darker all round
  const tip = g.createLinearGradient(0, Y(1), 0, Y(0.965));
  tip.addColorStop(0, 'rgba(0,0,0,0.2)'); tip.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = tip; g.fillRect(0, 0, W, Y(0.965));
}

// ---------------------------------------------------------------- shared detail maps

/**
 * Lay the scales out once in body UV space (u round the body, v tail to nose), as every species'
 * body shares that layout. Overlapping rows, each scale lifting toward its free rear edge; rows are
 * finer near the head and on the tail stalk. Behind the gill cover the scales fade in over a few rows
 * (the cover is a soft flap, not a seam), the cheek carries a patch of small faint scales, the head is
 * otherwise smooth, and the lateral line runs as a groove of pores. size: 1 = average scales, < 1 finer.
 * Returns height, the top scale's id per texel and how far along that scale the texel is (0 under the
 * scale in front, 1 at its edge), plus the head's noise for its skin.
 */
const SCALE_FADE = 0.038; // how far behind the gill cover edge (in v) the scales reach full relief
const scaleFadeIn = (v, gill) => smooth(0.002, SCALE_FADE, gill - v);
function* buildScaleField(N, size = 1) {
  const rnd = seeded('fish-scales');
  const Hf = new Float32Array(N * N), T = new Float32Array(N * N).fill(1), id = new Uint16Array(N * N);
  const upOf = new Float32Array(N), gillOf = new Float32Array(N);
  for (let x = 0; x < N; x++) { upOf[x] = upOfU((x + 0.5) / N); gillOf[x] = GILL(upOf[x]); }
  const B0 = 0.6; // the scales' average height: the head sits level with it, so there is no step at the edge
  // head: smooth skin, faintly pitted, the gill cover a soft flap over its rear edge, small scales on the cheek
  const HN = 256, hn = fbm(HN, HN, rnd, 6, 3);
  const cu = 1 / Math.round(220 / size), cv = 0.0062 * size; // cheek scale cell
  let gMin = 1; for (let x = 0; x < N; x++) gMin = Math.min(gMin, gillOf[x]);
  const vNear = gMin - SCALE_FADE - 0.01; // behind this every texel is plain scaled body (no gill cover, no fade)
  for (let y = 0; y < N; y++) {
    if ((y & 63) === 63) yield;
    const v = (y + 0.5) / N, hrow = ((y * HN / N) | 0) * HN;
    if (v < vNear) { for (let x = 0; x < N; x++) Hf[y * N + x] = B0 + 0.1 * hn[hrow + ((x * HN / N) | 0)]; continue; }
    for (let x = 0; x < N; x++) {
      const up = upOf[x], e = v - gillOf[x];
      const band = smooth(0.04, 0.09, up) * (1 - smooth(0.42, 0.47, up));
      const plate = smooth(-0.001, 0.007, e) * (1 - smooth(0.02, 0.1, e)) * band;
      let h = B0 + 0.22 * plate + 0.1 * hn[((y * HN / N) | 0) * HN + ((x * HN / N) | 0)];
      const hv = hn[((y * HN / N) | 0) * HN + ((x * HN / N) | 0)];
      const cheek = smooth(0.004, 0.016, e) * (1 - smooth(0.02 + 0.03 * hv, 0.075, e)) * smooth(0.06, 0.13, up) * (1 - smooth(0.2, 0.28, up)) * (0.5 + 0.5 * hv);
      if (cheek > 0) {
        const u = (x + 0.5) / N, row = Math.floor(v / cv), lx = (u / cu + (row & 1) * 0.5) % 1;
        const t = (v / cv + 0.4 * (2 * lx - 1) ** 2) % 1; // scalloped rows, each scale rising to its rear edge
        h += 0.24 * cheek * (0.5 - t);
      }
      Hf[y * N + x] = h;
    }
  }
  const NU = Math.round(100 / size), rows = [];
  for (let v = 0.006; v < 0.8;) {
    const dv = size * (0.64 + 0.52 * Math.pow(Math.sin(Math.PI * clamp01((v - 0.02) / 0.74)), 0.7)) / 90;
    rows.push([v, dv]); v += dv;
  }
  const rough = [0.3], metal = [0.8]; // per scale; index 0 = the head
  for (let r = 0; r < rows.length; r++) {
    const [vr, dv] = rows[r];
    if ((r & 3) === 3) yield;
    for (let kk = 0; kk < NU; kk++) {
      const sid = rough.length;
      rough.push(0.3 + rnd() * 0.18); metal.push(0.45 + rnd() * 0.55);
      const uc = (kk + (r % 2) * 0.5 + (rnd() - 0.5) * 0.22) / NU, vc = vr + (rnd() - 0.5) * dv * 0.2;
      const ru = (0.66 + rnd() * 0.1) / NU, rv = dv * (1.4 + rnd() * 0.15), amp = 0.8 + rnd() * 0.4, tilt = (rnd() - 0.5) * 0.3;
      const x0 = Math.floor((uc - ru) * N), x1 = Math.ceil((uc + ru) * N);
      const y0 = Math.max(0, Math.floor((vc - rv) * N)), y1 = Math.min(N - 1, Math.ceil((vc + rv) * N));
      for (let y = y0; y <= y1; y++) {
        const v = (y + 0.5) / N, dy = (v - vc) / rv, dy2 = dy * dy;
        if (dy2 >= 1) continue;
        const t = (1 - dy) * 0.5, near = v >= vNear;
        for (let xi = x0; xi <= x1; xi++) {
          const dx = ((xi + 0.5) / N - uc) / ru, d2 = dx * dx + dy2;
          if (d2 >= 1) continue;
          const x = xi < 0 ? xi + N : xi >= N ? xi - N : xi, i = y * N + x;
          let a = d2 < 0.79 ? 1 : clamp01((1 - Math.sqrt(d2)) * 9), h = amp * (0.2 + 0.8 * t) * (1 - 0.3 * dx * dx) + tilt * dx;
          if (near) {
            a *= 1 - smooth(-0.004, 0.003, v - gillOf[x]);
            if (a <= 0) continue;
            h = B0 + (h - B0) * scaleFadeIn(v, gillOf[x]);
          }
          Hf[i] += (h - Hf[i]) * a; T[i] += (t - T[i]) * a;
          if (a > 0.5) id[i] = sid;
        }
      }
    }
  }
  // lateral line: a shallow groove with a pore on each scale row
  for (let y = 0; y < N; y++) {
    const v = (y + 0.5) / N, ll = LATERAL(v);
    if (v < 0.03 || v > GILL(ll)) continue;
    const pore = 0.6 + 0.4 * Math.cos((v * 76 / size) * Math.PI * 2), w = 0.0028 * N;
    for (const su of [ll, 1 - ll]) {
      const xc = su * N;
      for (let x = Math.floor(xc - 3 * w); x <= Math.ceil(xc + 3 * w); x++) {
        const d = (x + 0.5 - xc) / w;
        Hf[y * N + ((x + N) % N)] -= 0.22 * Math.exp(-d * d) * pore;
      }
    }
  }
  return { Hf, T, id, rough, metal, upOf, gillOf, hn, HN };
}

/**
 * The shared body detail for one scale size: normal map of scales, and a map of iridescence (R),
 * roughness (G) and silver (B). Built once per scale size ('fine', 'mid', 'coarse'), at start-up.
 */
function getDetailMaps(low, cls = 'mid') {
  if (detailMaps.has(cls)) return detailMaps.get(cls);
  if (!HAS_DOM) return null; // Node/tests: plain materials
  const steps = buildDetailMaps(low, cls);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** The same, a slice of about 12 ms at a time, so the loading screen and downloads carry on meanwhile. */
async function buildDetailMapsSliced(low, cls) {
  if (detailMaps.has(cls) || !HAS_DOM) return;
  const steps = buildDetailMaps(low, cls);
  for (let t = performance.now(); !steps.next().done;) {
    if (performance.now() - t > 12) { await new Promise((ok) => setTimeout(ok, 0)); t = performance.now(); }
  }
}

function* buildDetailMaps(low, cls) {
  const N = low ? 1024 : 2048;
  const { Hf, T, id, rough, metal, upOf, gillOf, hn, HN } = yield* buildScaleField(N, SCALE_SIZE[cls] || 1);
  const nrm = new Uint8Array(N * N * 4), orm = new Uint8Array(N * N * 4);
  const S = (3.6 * N) / 2048;
  // per column: the silver mask (flanks and gill covers, much less along the back, none on the belly) and the
  // head skin's extra roughness on top; per row: where the scales start fading toward the gill cover
  const maskOf = new Float32Array(N), topOf = new Float32Array(N), hx = new Int32Array(N);
  let gMin = 1;
  for (let x = 0; x < N; x++) {
    const up = upOf[x]; maskOf[x] = smooth(0.015, 0.1, up) * (1 - 0.62 * smooth(0.33, 0.49, up));
    topOf[x] = 0.06 * smooth(0.3, 0.48, up); hx[x] = (x * HN / N) | 0; gMin = Math.min(gMin, gillOf[x]);
  }
  for (let y = 0; y < N; y++) {
    const yd = y ? y - 1 : 0, yu = y < N - 1 ? y + 1 : N - 1, v = (y + 0.5) / N, hrow = ((y * HN / N) | 0) * HN;
    const near = v > gMin - SCALE_FADE - 0.01;
    if ((y & 63) === 63) yield;
    for (let x = 0; x < N; x++) {
      const i = y * N + x, o = i * 4, xl = x ? x - 1 : N - 1, xr = x < N - 1 ? x + 1 : 0;
      const dx = (Hf[y * N + xr] - Hf[y * N + xl]) * S, dy = (Hf[yu * N + x] - Hf[yd * N + x]) * S;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      nrm[o] = (0.5 - dx * inv * 0.5) * 255; nrm[o + 1] = (0.5 - dy * inv * 0.5) * 255; nrm[o + 2] = (0.5 + inv * 0.5) * 255; nrm[o + 3] = 255;
      // silver where fish are silver; the head is satin skin, rougher and much less silver than the
      // scales and a little uneven, and the scales blend into it over the rows behind the gill cover
      const mask = maskOf[x], n = hn[hrow + hx[x]];
      const hr = 0.5 + 0.16 * n + topOf[x], hm = 0.22 + 0.16 * n;
      const f = near ? scaleFadeIn(v, gillOf[x]) : 1, s = id[i];
      const m = hm + (metal[s] - hm) * f, r = hr + (rough[s] + (1 - T[i]) * 0.1 - hr) * f;
      orm[o] = 255 * mask * (0.55 + 0.45 * m) * (0.6 + 0.4 * f);
      orm[o + 1] = 255 * clamp01(r);
      orm[o + 2] = 255 * mask * m;
      orm[o + 3] = 255;
    }
  }
  yield;
  const tex = (data) => {
    const t = new THREE.DataTexture(data, N, N);
    t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping; // round the body it wraps, along it it doesn't
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
    return t;
  };
  // the scale pockets, in the skin canvas layout (top row = nose), for every species' colour
  const PW = 1024, PH = 512;
  const pockets = pixelCanvas(PW, PH, (i, x, y) => {
    let s = 0;
    for (let a = 0; a < 4; a++) {
      const u = (x + 0.25 + (a & 1) * 0.5) / PW, v = 1 - (y + 0.25 + (a >> 1) * 0.5) / PH;
      const xi = Math.min(N - 1, Math.floor(u * N)), j = Math.min(N - 1, Math.floor(v * N)) * N + xi;
      const sc = id[j] ? 0.5 + 0.5 * smooth(0.55, 0.95, T[j]) : 0.84; // the head: the average shade of the scaled skin
      s += 0.84 + (sc - 0.84) * scaleFadeIn(v, gillOf[xi]);
    }
    const val = 255 * (s / 4);
    return [val, val, val, 255];
  });
  if (detailMaps.has(cls)) return detailMaps.get(cls); // built meanwhile by a direct call
  const maps = { normal: tex(nrm), orm: tex(orm), pockets };
  detailMaps.set(cls, maps);
  return maps;
}

function getScalePockets(cls = 'mid') {
  if (!HAS_DOM) return null;
  return getDetailMaps(lowTier(), cls).pockets;
}

/**
 * Shared fin texture for the Blender fins (u along the base, front 0 .. back 1; v from the base 0 to the
 * edge 1). One ray spacing wide, repeated once per ray: a jointed ray that forks toward the edge, thin
 * membrane either side, a fleshy base and a ragged edge whose alpha fades out. Grey, so each species
 * tints it with its fin colour. getFinRayTexture(rays) is a copy repeated to lie on a fin's modelled rays.
 */
function getFinRayTexture(rays = 0) {
  if (!HAS_DOM) return null;
  if (!finRayTex) {
    const W = 64, Hf = 256, data = new Uint8Array(W * Hf * 4), rnd = seeded('fin-rays');
    const edge = fbm(W, 1, rnd, 16, 2), grain = fbm(W, Hf, rnd, 4, 2);
    for (let y = 0; y < Hf; y++) {
      const v = (y + 0.5) / Hf;
      const split = smooth(0.45, 0.95, v) * 0.13;     // the soft ray forks toward the edge
      const seg = 0.05 + 0.05 * v, jt = (v / seg) % 1; // joints, further apart outward
      const joint = jt < 0.12 ? 0.55 : 1;
      const base = 1 - smooth(0, 0.12, v);
      for (let x = 0; x < W; x++) {
        const i = y * W + x, f = (x + 0.5) / W;
        const d = Math.min(Math.abs(f - 0.5 - split), Math.abs(f - 0.5 + split));
        const w = (0.11 - 0.04 * v) * (1 - split * 2); // wide enough to survive mipmapping at normal distance
        const ray = smooth(w, w * 0.3, d) * joint;
        let a = 0.78 - 0.24 * v;                  // the membrane: clearly there, still see-through
        a += (0.97 - a) * ray;
        a *= smooth(1.0, 0.82, v + (edge[x] - 0.5) * 0.1); // ragged, fading edge
        a *= smooth(0.0, 0.1, v);                 // and fading into the body at the root: no overlap line
        const lum = (0.98 - 0.12 * ray) * (1 - 0.12 * base) * (0.95 + 0.08 * grain[i]);
        // R: brightness, G: ray mask (the shader tints it), B: brightness, A: alpha
        data[i * 4] = data[i * 4 + 2] = 255 * clamp01(lum);
        data[i * 4 + 1] = 255 * clamp01(ray * 0.85);
        data[i * 4 + 3] = 255 * clamp01(a);
      }
    }
    finRayTex = new THREE.DataTexture(data, W, Hf);
    finRayTex.colorSpace = THREE.NoColorSpace; // decoded in the fin shader (tintFinRays)
    finRayTex.wrapS = THREE.RepeatWrapping;
    finRayTex.magFilter = THREE.LinearFilter; finRayTex.minFilter = THREE.LinearMipmapLinearFilter;
    finRayTex.generateMipmaps = true; finRayTex.anisotropy = 4; finRayTex.needsUpdate = true;
  }
  if (rays < 2) return finRayTex;
  const by = finRayByCount;
  if (!by.has(rays)) {
    const t = finRayTex.clone(); // shares the image; only the repeat differs
    t.repeat.set(rays - 1, 1); t.offset.set(0.5, 0); // rays sit at u = k / (rays - 1)
    by.set(rays, t);
  }
  return by.get(rays);
}

/**
 * Shared eye texture (grey, tinted by the species' iris colour): a black pupil with a slight
 * forward notch, a bright metallic ring round it, a fibred iris darkening to the rim.
 */
function getEyeTexture() {
  if (eyeTex) return eyeTex;
  const S = 128, data = new Uint8Array(S * S * 4), rnd = seeded('fish-eye');
  const fib = Array.from({ length: 120 }, () => rnd());
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const px = ((x + 0.5) / S) * 2 - 1, py = ((y + 0.5) / S) * 2 - 1, r = Math.hypot(px, py), a = Math.atan2(py, px);
      const rp = 0.36 * (1 + 0.14 * Math.pow(Math.max(0, Math.cos(a)), 3)); // u = forward: the notch faces the snout
      const fa = (a / (Math.PI * 2) + 1) % 1, fi = fib[Math.floor(fa * 120) % 120] * 0.6 + fib[Math.floor(fa * 120 + 1) % 120] * 0.4;
      const pupil = smooth(rp + 0.03, rp - 0.005, r);
      const t = clamp01((r - rp) / (0.86 - rp));
      const ring = Math.exp(-(((r - rp - 0.05) / 0.035) ** 2));
      const iris = (0.92 - 0.5 * t) * (0.78 + 0.22 * fi) + 0.25 * ring;
      const lum = iris * (1 - 0.85 * smooth(0.74, 0.95, r)) * (1 - pupil) + 0.012;
      const o = (y * S + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 255 * clamp01(lum); data[o + 3] = 255;
    }
  }
  eyeTex = new THREE.DataTexture(data, S, S);
  eyeTex.colorSpace = THREE.SRGBColorSpace;
  eyeTex.magFilter = THREE.LinearFilter; eyeTex.minFilter = THREE.LinearMipmapLinearFilter;
  eyeTex.generateMipmaps = true; eyeTex.needsUpdate = true;
  return eyeTex;
}

/** Eye ball with the iris mapped flat on its outward (+x) side: u forward (+z), v up. */
function eyeGeometry(r) {
  const g = new THREE.SphereGeometry(r, 22, 14);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, 0.5 + p.getZ(i) / (2 * r), 0.5 + p.getY(i) / (2 * r));
  return g;
}

/** Shared fin texture: fine rays radiating along the fin, tinted by the material colour. */
function getFinTexture() {
  if (finTex) return finTex;
  if (!HAS_DOM) return null;
  const S = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, S, S);
  g.strokeStyle = 'rgba(0,0,0,0.28)'; g.lineWidth = 2;
  for (let x = 0; x < S; x += 10) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, S); g.stroke(); }
  finTex = new THREE.CanvasTexture(cv);
  finTex.wrapS = finTex.wrapT = THREE.RepeatWrapping;
  finTex.repeat.set(5, 5); // rays run across the fin, perpendicular to the body
  finTex.colorSpace = THREE.SRGBColorSpace;
  return finTex;
}

// ---------------------------------------------------------------- animation helpers

/** amount 0..~2: how hard it swims. freq: tail beat speed. */
export function animateFish(model, t, amount, freq = 9) {
  const { tail, body } = model.userData;
  tail.rotation.y = Math.sin(t * freq) * 0.6 * amount;
  body.rotation.y = Math.sin(t * freq - 1.2) * 0.09 * amount;
}

export function setFishOpacity(model, a) {
  if (model.userData.hashed) {
    const fading = a < 0.99; // the grain is only needed while it fades
    for (const m of model.userData.mats) {
      if (m.alphaHash !== fading) { m.alphaHash = fading; m.needsUpdate = true; }
      m.opacity = fading ? a : 1;
    }
    model.visible = a > 0.01;
    return;
  }
  const [bodyMat, finMat, iris, pupil, ...extra] = model.userData.mats;
  bodyMat.opacity = iris.opacity = pupil.opacity = a;
  for (const m of extra) m.opacity = a;
  for (const m of model.userData.finMats || [finMat]) m.opacity = model.userData.finOpacity * a;
  model.visible = a > 0.01;
}

// ---------------------------------------------------------------- ready before the first bite

/** A one-pixel stand-in for a painted skin: the same kind of texture, so the same shader. */
let warmSkinTex = null;
function warmSkin() {
  if (!HAS_DOM) return null;
  if (!warmSkinTex) {
    warmSkinTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    warmSkinTex.colorSpace = THREE.SRGBColorSpace;
    warmSkinTex.needsUpdate = true;
  }
  return warmSkinTex;
}

/** What decides a fish's shaders (not its colours): one stand-in per kind is enough to have them all ready. */
function shaderKind(fish) {
  const look = fish.look || {};
  const shapeKey = typeof look.shape === 'string' && PARTS?.['body_' + look.shape] ? look.shape : 'torpedo';
  return [!!look.glow, (look.iridescence ?? 0.3) > 0, !!look.snout, !!look.barbels, !!look.spines, !!look.lure,
    shapeKey === 'flat' && /ray/.test(fish.id)].join();
}

/** What in a model's materials and meshes picks its shaders (texture slots in use, features on, blending). */
function shaderSignature(model) {
  const parts = new Set();
  model.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry, attrs = Object.keys(g.attributes).sort().join('+');
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      const maps = Object.keys(m).filter((k) => m[k]?.isTexture).sort().join('+');
      parts.add([m.type, maps, attrs, !!g.morphAttributes?.position, o.isSkinnedMesh, o.isInstancedMesh, m.transparent, m.alphaHash,
        m.alphaTest > 0, m.side, m.vertexColors, m.flatShading, m.iridescence > 0, m.clearcoat > 0, m.sheen > 0,
        m.transmission > 0, m.anisotropy > 0, m.dispersion > 0, m.depthWrite, m.fog, m.toneMapped,
        m.customProgramCacheKey?.() ?? '', m.onBeforeCompile ? String(m.onBeforeCompile).length : 0].join('|'));
    }
  });
  return [...parts].sort().join('\n');
}

/**
 * The fish only appear once a line is out: the first one used to compile its shaders (the skin's are
 * among the heaviest in the game) and send the shared scale maps to the graphics card right then, a
 * freeze of up to a second or more. Every way a fish is drawn (on the line and in the hand, see-through
 * under the simple sea, fading, hanging from the float) is built once here with a stand-in skin and
 * compiled in the background soon after loading (render/warmup.js), and again after a graphics change.
 */
export function warmFishModels(species, { plainOnly = false } = {}) {
  if (!HAS_DOM) return [];
  const kinds = new Map();
  for (const f of species) { const k = shaderKind(f); if (!kinds.has(k)) kinds.set(k, f); }
  // many kinds still end up with the same shaders: keep one fish per set of shaders
  const plain = new Map();
  for (const f of kinds.values()) {
    const m = createFishModel(f, { warm: true }), sig = shaderSignature(m);
    if (!plain.has(sig)) plain.set(sig, [f, m]);
  }
  if (plainOnly) return [...plain.values()].map(([, m]) => m); // (portraits: the plain model only)
  // solid (seen through a clear sea, and the one in the hand), fading, then the see-through kind over the simple
  // sea; the ones the current water setting uses come first, as they compile one after another
  const solid = [], overlay = [];
  for (const [f, m] of plain.values()) {
    solid.push(createFishModel(f, { warm: true, hashed: true }));
    const fading = createFishModel(f, { warm: true, hashed: true });
    setFishOpacity(fading, 0.5); // the grain used while a solid fish fades in and out
    solid.push(fading);
    overlay.push(m, createFishModel(f, { warm: true, transparent: true }));
  }
  // the see-through sea's green wash over a fish (SwimmingFish): a plain blended colour
  const wash = createFishModel(species[0], { warm: true });
  const washMat = new THREE.MeshBasicMaterial({ color: '#1f7a86', transparent: true, opacity: 0.3, depthWrite: false });
  wash.traverse((o) => { if (o.isMesh) o.material = washMat; });
  overlay.push(wash);
  const out = lowTier() ? [...overlay, ...solid] : [...solid, ...overlay];
  for (const m of out) { m.visible = true; m.traverse((o) => { o.frustumCulled = false; }); }
  return out;
}
addWarmup(() => warmFishModels(FISH));

/** Display length in world units: exaggerated so small fish are still easy to see. */
export const fishDisplayLength = (sizeCm) => THREE.MathUtils.clamp(0.18 + sizeCm / 75, 0.28, 1.3);
