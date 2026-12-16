import * as THREE from 'three';
import { loadGLTF } from '../core/loadModel.js';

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
 * The skin is painted onto a canvas (back-to-belly shading, markings, lateral line,
 * gill cover, mouth, scale texture) and wrapped round a lathe body. A shared scale
 * normal map and clearcoat/iridescence make it shimmer.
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
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      // glTF stores V flipped; our painted skins (canvas textures) use the original orientation
      const uv = g.attributes.uv;
      if (uv) { for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); uv.needsUpdate = true; }
      g.computeBoundingBox();
      parts[o.name] = { geo: g, prof: o.name.startsWith('body_') ? measureProfile(g) : null };
    });
    PARTS = parts;
  } catch (e) {
    console.warn('Fish parts not loaded, using built-in shapes', e);
  }
  return !!PARTS;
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
let scaleNormals = null, finTex = null;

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
export function createFishModel(fish, { transparent = false, hashed = false } = {}) {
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
  const skin = getSkin(fish);
  const bodyMat = new THREE.MeshPhysicalMaterial({
    map: skin, color: skin ? '#ffffff' : (look.colors?.side || fish.color || '#8899aa'), roughness: 0.32, metalness: 0.18,
    clearcoat: 0.8, clearcoatRoughness: 0.18,
    iridescence: look.iridescence ?? 0.3, iridescenceIOR: 1.35,
    normalMap: getScaleNormals(), normalScale: new THREE.Vector2(0.35, 0.35),
    emissive: glow ? new THREE.Color(look.colors?.side || '#ffffff') : new THREE.Color(0),
    emissiveMap: glow && skin ? skin : null, emissiveIntensity: glow ? 0.35 : 0,
    transparent,
  });

  const finColor = new THREE.Color(fins.color || look.colors?.side || '#aaaaaa');
  const finMat = new THREE.MeshPhysicalMaterial({
    color: finColor, map: PARTS ? null : getFinTexture(), roughness: 0.45, metalness: 0.05, // Blender fins carry real ray ridges
    transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: !transparent,
    emissive: glow ? finColor : new THREE.Color(0), emissiveIntensity: glow ? 0.3 : 0,
  });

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
    const tm = new THREE.Mesh(PARTS['tail_' + tailType].geo, finMat);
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
  else if (blenderDorsal) body.add(new THREE.Mesh(blenderDorsal, finMat));
  else {
    const dorsal = new THREE.Mesh(finGeo(dorsalShape(dorsalType, H, dorsalBase)), finMat);
    dorsal.position.set(0, dorsalY, dorsalZ);
    body.add(dorsal);
  }

  const analY = -topAt(0.3) * 0.9, analZ = -0.17;
  const analBase = (x) => -topAt(sAt(x, analZ)) - analY + H * 0.1;
  const analShape = new THREE.Shape();
  analShape.moveTo(0.05, 0);
  analShape.quadraticCurveTo(-0.02, -H * 0.55, -0.13, -H * 0.42);
  traceBase(analShape, -0.13, 0.05, analBase);
  const blenderAnal = PARTS && bentFin('fin_anal', -0.08, -0.27, H * 0.55,
    (z) => -bellyAt(THREE.MathUtils.clamp(z + 0.5, 0.01, 0.99)) + H * 0.05, true);
  if (isRay) { /* no anal fin */ }
  else if (blenderAnal) body.add(new THREE.Mesh(blenderAnal, finMat));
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
      // side fin swept back and angled out-and-down from just behind the gill cover
      const pec = new THREE.Mesh(PARTS.fin_pectoral.geo, finMat);
      pec.scale.set(0.7, Math.max(H * 0.65, 0.05), Math.max(H * 0.65, 0.05) * 1.1);
      pec.rotation.set(0, 0, -sx * (Math.PI / 2 + 0.45));
      pec.position.set(sx * sideAt * 0.92, -H * 0.18, 0.2);
      body.add(pec);
      const pel = new THREE.Mesh(PARTS.fin_pectoral.geo, finMat);
      pel.scale.set(0.7, Math.max(H * 0.42, 0.035), Math.max(H * 0.42, 0.035));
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

  // ---- eyes: glossy iris + pupil, set into the head
  const eyeR = THREE.MathUtils.clamp(H * 0.2, 0.022, 0.05) * (look.eyeSize || 1);
  const irisMat = new THREE.MeshPhysicalMaterial({ color: look.eye || '#d8c070', roughness: 0.25, clearcoat: 1, transparent,
    emissive: glow ? new THREE.Color(look.eye || '#ffffff') : new THREE.Color(0), emissiveIntensity: glow ? 0.6 : 0 });
  const pupilMat = new THREE.MeshPhysicalMaterial({ color: '#050505', roughness: 0.05, clearcoat: 1, transparent });
  const eyeZ = 0.36, eyeSide = sideW(0.86);
  for (const sx of [1, -1]) {
    const iris = new THREE.Mesh(new THREE.SphereGeometry(eyeR, 14, 10), irisMat);
    iris.position.set(sx * eyeSide * 0.78, H * 0.18, eyeZ);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(eyeR * 0.6, 12, 8), pupilMat);
    pupil.position.set(sx * (eyeSide * 0.78 + eyeR * 0.5), H * 0.18, eyeZ + eyeR * 0.1);
    body.add(iris, pupil);
  }

  // fins.opacity < 0.9 = more see-through fins
  const finOpacity = fins.opacity ?? 0.9;
  finMat.opacity = finOpacity;
  if (fins.color && !getFinTexture()) finMat.color.set(fins.color);
  group.userData = { tail, body, mats: [bodyMat, finMat, irisMat, pupilMat, ...extraMats, ...extraWhip], finOpacity };
  if (hashed) {
    group.userData.hashed = true;
    for (const m of group.userData.mats) { m.transparent = false; m.depthWrite = true; m.opacity = 1; }
  }
  return group;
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

/**
 * Paint the skin. Canvas x = around the body (u: 0 belly, 0.25 one side, 0.5 back,
 * 0.75 other side, 1 belly); canvas y = along the body (top row = nose).
 */
function getSkin(fish) {
  if (skinCache.has(fish.id)) return skinCache.get(fish.id);
  if (!HAS_DOM) return null; // Node/tests: no canvas, the material falls back to plain colour
  const look = fish.look || {};
  const col = look.colors || { back: '#445566', side: fish.color || '#8899aa', belly: '#f2f2ee' };
  const pat = look.pattern || { type: 'none' };
  const W = 1024, Hh = 512;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = Hh;
  const g = cv.getContext('2d');
  const Y = (v) => (1 - v) * Hh; // v: 0 tail .. 1 nose
  let seed = [...fish.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 2147483647;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

  // back-to-belly shading (mirrored around the back at u = 0.5)
  const grad = g.createLinearGradient(0, 0, W, 0);
  [[0, col.belly], [0.16, col.belly], [0.3, col.side], [0.42, col.back], [0.5, col.back],
   [0.58, col.back], [0.7, col.side], [0.84, col.belly], [1, col.belly]].forEach(([o, c]) => grad.addColorStop(o, c));
  g.fillStyle = grad; g.fillRect(0, 0, W, Hh);

  // head slightly darker on top, tail stalk a little darker
  const headG = g.createLinearGradient(0, 0, 0, Hh);
  headG.addColorStop(0, 'rgba(0,0,0,0.18)'); headG.addColorStop(0.18, 'rgba(0,0,0,0)');
  headG.addColorStop(0.85, 'rgba(0,0,0,0)'); headG.addColorStop(1, 'rgba(0,0,0,0.15)');
  g.fillStyle = headG; g.fillRect(W * 0.3, 0, W * 0.4, Hh);

  for (const p of Array.isArray(pat) ? pat : [pat]) paintPattern(g, p, W, Hh, Y, rnd);
  g.globalAlpha = 1;
  paintDetails(g, W, Hh, Y);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  skinCache.set(fish.id, tex);
  return tex;
}

function paintPattern(g, pat, W, Hh, Y, rnd) {
  g.globalAlpha = 1;
  g.fillStyle = pat.color || '#000';
  g.strokeStyle = pat.color || '#000';
  const count = pat.count || 6;
  const upper = (fn) => { for (const side of [0, 1]) fn(side); }; // paint both flanks
  const dot = (u, v, r) => { g.beginPath(); g.arc(u * W, Y(v), r, 0, Math.PI * 2); g.fill(); };

  switch (pat.type) {
    case 'speckles': // fine freckles all over the upper body
      for (let k = 0; k < count * 60; k++) { g.globalAlpha = 0.4 + rnd() * 0.4; dot(0.22 + rnd() * 0.56, 0.05 + rnd() * 0.9, 1 + rnd() * 2); }
      break;
    case 'rosettes': // broken rings with a paler centre (leopard-like)
      for (let k = 0; k < count * 8; k++) {
        const u = 0.26 + rnd() * 0.48, v = 0.1 + rnd() * 0.78, r = 7 + rnd() * 7;
        g.globalAlpha = 0.75; g.lineWidth = 3 + rnd() * 2;
        for (let a = 0; a < 4; a++) { g.beginPath(); g.arc(u * W, Y(v), r, a * 1.57 + rnd() * 0.4, a * 1.57 + 1.1); g.stroke(); }
      }
      break;
    case 'saddles': // dark blotches over the back
      g.globalAlpha = 0.6;
      for (let k = 0; k < count; k++) {
        const v = 0.15 + (k / Math.max(1, count - 1)) * 0.65;
        g.beginPath(); g.ellipse(W / 2, Y(v), W * 0.17, Hh * 0.035, 0, 0, Math.PI * 2); g.fill();
      }
      break;
    case 'ocellus': { // eye-spot(s) near the tail: dark disc with a bright ring
      const v = pat.at ?? 0.22;
      upper((side) => {
        const u = side ? 0.66 : 0.34;
        g.globalAlpha = 1; g.fillStyle = pat.ring || '#ffffff'; dot(u, v, 22);
        g.fillStyle = pat.color || '#111'; dot(u, v, 16);
      });
      break;
    }
    case 'neon': // one glowing line along each flank
      g.globalAlpha = 0.95; g.lineWidth = pat.width || 10;
      g.shadowColor = pat.color; g.shadowBlur = 14;
      upper((side) => { const u = side ? 0.62 : 0.38; g.beginPath(); g.moveTo(u * W, Y(0.9)); g.lineTo(u * W, Y(0.12)); g.stroke(); });
      g.shadowBlur = 0;
      break;
    case 'reticulated': // a net of fine lines
      g.globalAlpha = 0.7; g.lineWidth = 3;
      for (let k = 0; k < count * 10; k++) {
        const u = 0.2 + rnd() * 0.6, v = rnd();
        g.beginPath(); g.moveTo(u * W, Y(v)); g.quadraticCurveTo((u + (rnd() - 0.5) * 0.06) * W, Y(v + 0.04), (u + (rnd() - 0.5) * 0.08) * W, Y(v + (rnd() - 0.5) * 0.12)); g.stroke();
      }
      break;
    case 'patch': { // a soft-edged colour patch: v = [from, to] along the body
      const [v0, v1] = pat.v || [0.3, 0.7];
      g.globalAlpha = pat.alpha ?? 0.85;
      g.beginPath(); g.ellipse(W / 2, Y((v0 + v1) / 2), W * (pat.width || 0.25), Hh * (v1 - v0) / 2, 0, 0, Math.PI * 2); g.fill();
      break;
    }
    case 'blobs': // big irregular patches (koi-like)
      for (let k = 0; k < count; k++) {
        g.globalAlpha = 0.9;
        g.beginPath(); g.ellipse((0.3 + rnd() * 0.4) * W, Y(0.15 + rnd() * 0.7), 30 + rnd() * 60, 20 + rnd() * 40, rnd() * 3, 0, Math.PI * 2); g.fill();
      }
      break;
    case 'rings': // thin rings all the way round (seahorses, sea snakes)
      g.globalAlpha = 0.5;
      for (let k = 0; k < count; k++) g.fillRect(0, Y(0.05 + (k / count) * 0.9), W, 3);
      break;
    case 'bars': // vertical bars across the back and flanks
      for (let k = 0; k < count; k++) {
        const v = 0.18 + (k / (count - 1)) * 0.56;
        const bw = Hh * 0.045;
        const bar = g.createLinearGradient(0, 0, W, 0);
        bar.addColorStop(0.2, 'rgba(0,0,0,0)'); bar.addColorStop(0.36, pat.color); bar.addColorStop(0.64, pat.color); bar.addColorStop(0.8, 'rgba(0,0,0,0)');
        g.globalAlpha = 0.55; g.fillStyle = bar;
        g.beginPath(); g.ellipse(W / 2, Y(v), W * 0.32, bw, 0, 0, Math.PI * 2); g.fill();
      }
      break;
    case 'stripes': // dark lines running nose to tail
      g.globalAlpha = 0.6;
      for (let k = 1; k <= count; k++) {
        for (const sgn of [-1, 1]) {
          const u = 0.5 + sgn * (0.06 + k * 0.032);
          g.fillRect(u * W - 3, Y(0.9), 6, Hh * 0.78);
        }
      }
      break;
    case 'band': // one bright lateral band (minnows, sardines)
      g.globalAlpha = 0.85;
      upper((side) => {
        const u = side ? 0.71 : 0.29;
        const b = g.createLinearGradient((u - 0.05) * W, 0, (u + 0.05) * W, 0);
        b.addColorStop(0, 'rgba(255,255,255,0)'); b.addColorStop(0.5, pat.color); b.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = b; g.fillRect((u - 0.05) * W, Y(0.92), W * 0.1, Hh * 0.86);
      });
      break;
    case 'spots':
      g.globalAlpha = 0.7;
      for (let k = 0; k < count * 12; k++) {
        const u = 0.3 + rnd() * 0.4, v = 0.12 + rnd() * 0.75, r = 3 + rnd() * 6;
        g.beginPath(); g.arc(u * W, Y(v), r, 0, Math.PI * 2); g.fill();
      }
      break;
    case 'mottled':
      for (let k = 0; k < 90; k++) {
        g.globalAlpha = 0.15 + rnd() * 0.25;
        const u = 0.22 + rnd() * 0.56, v = rnd();
        g.beginPath(); g.ellipse(u * W, Y(v), 10 + rnd() * 30, 6 + rnd() * 16, rnd() * 3, 0, Math.PI * 2); g.fill();
      }
      break;
    case 'glow': // soft luminous patches and sparkles
      for (let k = 0; k < 14; k++) {
        const u = 0.25 + rnd() * 0.5, v = 0.1 + rnd() * 0.8;
        const rg = g.createRadialGradient(u * W, Y(v), 0, u * W, Y(v), 40 + rnd() * 50);
        rg.addColorStop(0, pat.color); rg.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalAlpha = 0.5; g.fillStyle = rg; g.fillRect(0, 0, W, Hh);
      }
      g.fillStyle = '#ffffff';
      for (let k = 0; k < 160; k++) {
        g.globalAlpha = 0.4 + rnd() * 0.6;
        g.beginPath(); g.arc(rnd() * W, rnd() * Hh, 0.8 + rnd() * 1.6, 0, Math.PI * 2); g.fill();
      }
      break;
  }
}

function paintDetails(g, W, Hh, Y) {
  g.globalAlpha = 1;
  // lateral line
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 2;
  for (const u of [0.31, 0.69]) {
    g.beginPath(); g.moveTo(u * W, Y(0.8));
    g.quadraticCurveTo((u + (u < 0.5 ? 0.03 : -0.03)) * W, Y(0.5), u * W, Y(0.08)); g.stroke();
  }
  // gill covers
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 3;
  for (const u0 of [0.06, 0.56]) {
    g.beginPath(); g.moveTo(u0 * W, Y(0.76));
    g.quadraticCurveTo((u0 + 0.19) * W, Y(0.8), (u0 + 0.38) * W, Y(0.78)); g.stroke();
  }
  // mouth
  g.strokeStyle = 'rgba(30,15,10,0.75)'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(W * 0.0, Y(0.975)); g.lineTo(W * 0.1, Y(0.985)); g.stroke();
  g.beginPath(); g.moveTo(W * 0.9, Y(0.985)); g.lineTo(W * 1.0, Y(0.975)); g.stroke();

  // scales: rows of small overlapping arcs
  g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 1.2;
  const cs = 14;
  for (let row = 0; row * cs * 0.7 < Hh * 0.8; row++) {
    for (let x = (row % 2) * cs / 2; x < W; x += cs) {
      g.beginPath(); g.arc(x, Hh * 0.18 + row * cs * 0.7, cs * 0.55, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    }
  }
}

/** Shared normal map of overlapping scales, for shimmer. */
function getScaleNormals() {
  if (scaleNormals) return scaleNormals;
  const S = 256, cells = 16;
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let fy = (y / S) * cells, fx = (x / S) * cells + (Math.floor(fy) % 2) * 0.5;
      fx -= Math.floor(fx); fy -= Math.floor(fy);
      const d = Math.hypot(fx - 0.5, fy * 0.9);
      h[y * S + x] = Math.max(0, 1 - d) * (1 - fy * 0.4);
    }
  }
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const dx = h[y * S + ((x + 1) % S)] - h[y * S + ((x - 1 + S) % S)];
      const dy = h[((y + 1) % S) * S + x] - h[((y - 1 + S) % S) * S + x];
      const n = new THREE.Vector3(-dx * 6, -dy * 6, 1).normalize();
      data.set([(n.x * 0.5 + 0.5) * 255, (n.y * 0.5 + 0.5) * 255, (n.z * 0.5 + 0.5) * 255, 255], i * 4);
    }
  }
  scaleNormals = new THREE.DataTexture(data, S, S);
  scaleNormals.wrapS = scaleNormals.wrapT = THREE.RepeatWrapping;
  scaleNormals.repeat.set(3, 2);
  scaleNormals.magFilter = THREE.LinearFilter;
  scaleNormals.minFilter = THREE.LinearMipmapLinearFilter;
  scaleNormals.generateMipmaps = true;
  scaleNormals.needsUpdate = true;
  return scaleNormals;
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
  finMat.opacity = model.userData.finOpacity * a;
  model.visible = a > 0.01;
}

/** Display length in world units: exaggerated so small fish are still easy to see. */
export const fishDisplayLength = (sizeCm) => THREE.MathUtils.clamp(0.18 + sizeCm / 75, 0.28, 1.3);
