import * as THREE from 'three';
import { WATER_LEVEL } from './terrain.js';
import { waveGLSL, MAX_DEPTH } from './waves.js';
import { waterState } from './Water.js';
import { Quality } from '../render/Quality.js';

/**
 * Hulls, posts and rocks seen through the Low sea.
 *
 * The simple water (Water.js level 'simple') has no picture of the scene to look through: it lays one
 * blended colour over everything below it, as thick as the sea floor is deep. Three metres of water
 * hide whatever is there, so a hull or a post stops in a hard line at the surface, as if it stood on
 * the water. Higher levels read the real depth of every pixel, and there things just under the
 * surface show, tinted, and fade into the water's colour over the first metre or so.
 *
 * Low gets the same with a second draw of the chosen meshes (a "twin", a child of the mesh that shares
 * its geometry and instances): after the sea, only the part under the surface, blended over the water
 * with the light model of Water.js (absorb, density, offshore, by the look at that place): the thing
 * seen through `d` metres of water instead of the sea floor through all of it. The water's colour
 * already drawn there stands for the body of water, so only the share of it that lies between the
 * surface and the thing is kept; the surface keeps its mirror at grazing angles (Fresnel).
 * Twins exist only while the simple water is drawn and the camera is above it, so the other levels
 * draw exactly what they drew before.
 *
 * Usage: createSubmerged(scene, water, () => ({ meshes: [roots], sets: [rock sets] })), asked again now
 * and then (rebuilt docks, another boat): `meshes` are searched for plain meshes that reach under the
 * water, `sets` are vegetationLOD.js PlantSets that never move (rocks, driftwood).
 * Call it after render/Underwater.js is set up: it reads waterState.under just before each frame.
 */
export function createSubmerged(scene, water, roots) {
  const wu = water.userData.uniforms;
  const shared = {
    uSubTime: wu.uTime, uSubDepth: wu.uDepth, uSubHalf: wu.uHalf, uSubDepth2: wu.uDepth2, uSubBed2: wu.uBed2,
    uSubAbsorb: wu.uAbsorb, uSubAbsorbB: wu.uAbsorbB, uSubDensity: wu.uDensity, uSubDensityB: wu.uDensityB,
    uSubOffshore: wu.uOffshore, uSubOffshoreB: wu.uOffshoreB, uSubLookArea: wu.uLookArea,
  };
  const twinMats = new Map(); // source material -> twin material
  const setCache = new WeakMap(); // rock set -> its twins
  let twins = [], rockTwins = [], shown = false, frame = 0;

  const want = () => water.visible && water.userData.level === 'simple' && !waterState.under;

  function twinMaterial(src) {
    let m = twinMats.get(src);
    if (m) return m;
    m = src.clone();
    m.name = `${src.name || src.type} (under water)`;
    m.defines = { ...src.defines };
    m.transparent = true;
    m.depthWrite = false;
    m.userData.subSource = src;
    // the source's patches first (looked up when compiling, so ones added later are kept too)
    m.onBeforeCompile = function (shader, renderer) {
      src.onBeforeCompile.call(this, shader, renderer);
      Object.assign(shader.uniforms, shared);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
        .replace('void main() {', `void main() {\n${FRAG_CLIP}`)
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${FRAG_FADE}`);
    };
    m.customProgramCacheKey = () => `${src.customProgramCacheKey()}|submerged`;
    twinMats.set(src, m);
    return m;
  }

  /**
   * The triangles of a mesh that can be under the surface, as placed now (the swell and a bobbing
   * boat allowed for; deeper than BOTTOM nothing shows), sharing the mesh's vertex data. null = none.
   */
  function underPart(o) {
    const g = o.geometry, pos = g.attributes.position, idx = g.index, e = o.matrixWorld.elements;
    const y = (i) => e[1] * pos.getX(i) + e[5] * pos.getY(i) + e[9] * pos.getZ(i) + e[13];
    const keep = [], n = idx ? idx.count : pos.count;
    for (let k = 0; k + 2 < n; k += 3) {
      const a = idx ? idx.getX(k) : k, b = idx ? idx.getX(k + 1) : k + 1, c = idx ? idx.getX(k + 2) : k + 2;
      const ya = y(a), yb = y(b), yc = y(c);
      if (Math.min(ya, yb, yc) < MESH_TOP && Math.max(ya, yb, yc) > BOTTOM) keep.push(a, b, c);
    }
    if (!keep.length) return null;
    const part = new THREE.BufferGeometry();
    for (const name in g.attributes) part.setAttribute(name, g.attributes[name]);
    part.setIndex(keep);
    if (!g.boundingSphere) g.computeBoundingSphere();
    part.boundingSphere = g.boundingSphere;
    part.userData.subSource = g;
    return part;
  }

  function wanted(o) {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.userData.subTwin === true) return false;
    const m = o.material;
    return !!m && !Array.isArray(m) && m.isMeshStandardMaterial && !m.transparent && m.colorWrite !== false;
  }

  function dress(t, name, receiveShadow) {
    t.name = `${name} (under water)`;
    t.userData.subTwin = true;
    t.userData.noShadow = t.userData.noReflect = true;
    t.castShadow = false;
    t.receiveShadow = receiveShadow;
    t.renderOrder = 0; // the sea is -1
    t.raycast = () => {};
    return t;
  }

  /** A mesh's twin: a child with an identity matrix, so it sits exactly on its mesh. */
  function meshTwin(o) {
    const u = o.userData;
    if (u.subTwinMesh?.parent === o && u.subTwinMesh.geometry.userData.subSource === o.geometry) return u.subTwinMesh;
    if (u.subTwinMesh?.parent === o) o.remove(u.subTwinMesh);
    u.subTwinMesh = null;
    if (u.subChecked === o.geometry) return null; // nothing of it reaches the water
    u.subChecked = o.geometry;
    o.updateWorldMatrix(true, false);
    const part = underPart(o);
    if (!part) return null;
    const t = dress(new THREE.Mesh(part, twinMaterial(o.material)), o.name, o.receiveShadow);
    t.frustumCulled = o.frustumCulled;
    t.matrixAutoUpdate = false;
    t.matrixWorldNeedsUpdate = true; // its mesh may never move again (merged, static)
    o.add(t);
    u.subTwinMesh = t;
    return t;
  }

  /**
   * A set of rocks (world/vegetationLOD.js PlantSet): they never move, so the twins hold just the ones
   * that reach the water, in the middle level's shape (close enough under the surface; see VERT_MAIN),
   * in patches of CELL metres so the ones out of view are skipped whole.
   */
  function setTwins(set) {
    if (setCache.has(set)) return setCache.get(set);
    const geo = set.mid.geometry, M = set.matrices, cells = new Map();
    if (!geo.boundingBox) geo.computeBoundingBox();
    const b = geo.boundingBox;
    for (let i = 0; i < set.count; i++) {
      _m.fromArray(M, i * 16);
      let lo = Infinity;
      for (let k = 0; k < 8; k++) lo = Math.min(lo, _v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).applyMatrix4(_m).y);
      if (!(lo < TOP) || Math.hypot(M[i * 16 + 4], M[i * 16 + 5], M[i * 16 + 6]) < 0.01) continue;
      const key = `${Math.floor(M[i * 16 + 12] / CELL)},${Math.floor(M[i * 16 + 14] / CELL)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(i);
    }
    const list = [], c = new THREE.Color();
    for (const pick of cells.values()) {
      const t = dress(new THREE.InstancedMesh(geo, twinMaterial(set.mid.material), pick.length), set.name, set.mid.receiveShadow);
      pick.forEach((i, k) => {
        t.instanceMatrix.array.set(M.subarray(i * 16, i * 16 + 16), k * 16);
        t.setColorAt(k, c.fromArray(set.colors, i * 3));
      });
      t.computeBoundingSphere();
      set.mid.parent.add(t);
      list.push(t);
    }
    setCache.set(set, list);
    return list;
  }

  /** Find the meshes, give new ones a twin and keep the twins in step with their meshes. */
  function rescan() {
    const list = [];
    const { meshes = [], sets = [] } = roots();
    for (const root of meshes) {
      root?.traverse((o) => {
        if (!wanted(o)) return;
        const t = meshTwin(o);
        if (!t) return;
        if (t.material.userData.subSource !== o.material) t.material = twinMaterial(o.material);
        list.push(t);
      });
    }
    const rocks = [];
    for (const set of sets) if (set) rocks.push(...setTwins(set));
    for (const t of list) t.visible = shown;
    twins = list.concat(rocks);
    rockTwins = rocks;
  }

  function sync(camera) {
    const on = want();
    if (on && (!shown || ++frame % 60 === 0)) rescan(); // rebuilt docks, a new boat...
    if (on !== shown) {
      shown = on;
      for (const t of twins) t.visible = on;
    }
    // what little shows of a far rock under the water is not worth drawing it again
    if (!on || !camera) return;
    camera.getWorldPosition(_v);
    for (const t of rockTwins) t.visible = _v.distanceTo(t.boundingSphere.center) - t.boundingSphere.radius < ROCK_RANGE;
  }

  // the twins for Low are made as soon as it is chosen, before the shaders are compiled ahead of time
  Quality.on('water', () => { if (water.userData.level === 'simple') { shown = want(); rescan(); } else sync(); });
  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (renderer, s, camera, target) {
    before.call(this, renderer, s, camera, target);
    sync(camera);
  };

  return { rescan, get twins() { return twins; } };
}

// metres: what a twin may hold. Rocks stand still while the swell runs up them; boats ride the swell
// (the ferry 0.6 of it), so the water climbs less than 0.35 m up a hull
const TOP = WATER_LEVEL + 0.6, MESH_TOP = WATER_LEVEL + 0.35, BOTTOM = WATER_LEVEL - 4;
const CELL = 30, ROCK_RANGE = 70; // metres
const _m = new THREE.Matrix4(), _v = new THREE.Vector3();

const glf = (v) => (Number.isInteger(v) ? `${v}.0` : String(v));

const VERT_PARS = /* glsl */`
uniform float uSubTime, uSubHalf;
uniform sampler2D uSubDepth, uSubDepth2;
uniform vec3 uSubBed2, uSubOffshore, uSubOffshoreB;
uniform vec4 uSubLookArea;
varying vec3 vSubW;
varying vec4 vSubX; // swell height, still-water depth of the sea floor, offshore factor, share of the region's look
${waveGLSL({ time: 'uSubTime', depth: 'uSubDepth', half: 'uSubHalf' }).replace('vec3 wave(', 'vec3 subWave(')}
// the sea floor as Water.js seaBed() reads it: x = depth / MAX_DEPTH, y = depth in metres
vec2 subBed(vec2 p) {
  vec2 a = textureLod(uSubDepth, (p + uSubHalf) / (2.0 * uSubHalf), 0.0).rg;
  vec2 q = (p - uSubBed2.xy) / (2.0 * uSubBed2.z) + 0.5;
  vec2 b = textureLod(uSubDepth2, q, 0.0).rg;
  return mix(a, b, step(abs(q.x - 0.5), 0.5) * step(abs(q.y - 0.5), 0.5));
}`;

// world position, the swell and what the water is like there (the same numbers as the sea's shader)
const VERT_MAIN = /* glsl */`
  {
    vec4 subP = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      subP = instanceMatrix * subP;
    #endif
    subP = modelMatrix * subP;
    vec2 p = subP.xz, bed = subBed(p);
    float u = clamp(1.0 - (distance(p, uSubLookArea.xy) - uSubLookArea.z) * uSubLookArea.w, 0.0, 1.0);
    float k = uSubLookArea.w > 0.0 ? u * u * (3.0 - 2.0 * u) : 0.0;
    vec3 off = mix(uSubOffshore, uSubOffshoreB, k);
    float offshore = mix(1.0, off.x, smoothstep(off.y, off.z, bed.x * ${glf(MAX_DEPTH)}));
    float rim = min(smoothstep(0.55, 1.0, length(p) / uSubHalf), smoothstep(0.62, 1.0, length(p - uSubBed2.xy) / uSubBed2.z));
    vSubW = subP.xyz;
    vSubX = vec4(subWave(p).x, bed.y, offshore + rim * rim * 14.0, k);
    // a few centimetres toward the eye: the first draw of the same surface (or of a rock's close-up
    // shape) must not hide it, anything further in front still does
    gl_Position = projectionMatrix * vec4(mvPosition.xyz * (1.0 - 0.04 / max(length(mvPosition.xyz), 0.2)), 1.0);
  }`;

const FRAG_PARS = /* glsl */`
uniform vec3 uSubAbsorb, uSubAbsorbB, uSubDensity, uSubDensityB;
varying vec3 vSubW;
varying vec4 vSubX;`;

// only what is under the surface
const FRAG_CLIP = /* glsl */`
  float subD = ${glf(WATER_LEVEL)} + vSubX.x - vSubW.y; // metres under the surface
  if (subD <= 0.0) discard;`;

/*
 * The simple sea drawn here is W = L + C * c: its own light L (body, mirror, glitter) over whatever
 * was drawn first (this very thing, C) at c = clear * (1 - F), where clear is what the colour that
 * fades first keeps on the way through the whole depth to the sea floor. Wanted, as on the higher
 * levels: C seen through d metres, C * through(d) * (1 - F), and of the water's body only the share
 * in front of it, 1 - A with A = 1 - body(d) / body(floor). Blending X at alpha a over W gives that:
 *   a = A * (1 - F),   X = C * (through(d) - clear * (1 - a)) / A
 * (through, body(z) = 1 - exp(-density * path) and the path as in Water.js, with the look's numbers).
 */
const FRAG_FADE = /* glsl */`
  {
    vec3 subAbsorb = mix(uSubAbsorb, uSubAbsorbB, vSubX.w);
    float subDensity = mix(uSubDensity.g, uSubDensityB.g, vSubX.w);
    float subNv = clamp(normalize(cameraPosition - vSubW).y, 0.0, 1.0);
    float subF = 0.02 + 0.98 * pow(1.0 - subNv, 5.0);
    float subCosT = sqrt(1.0 - (1.0 - subNv * subNv) / 1.777);
    float subLegs = (1.0 / subCosT + 0.85) * vSubX.z; // down with the sun, back up to the eye
    float subFloor = max(vSubX.y + vSubX.x, subD + 0.01) * subLegs;
    vec3 subFloorT = exp(-subAbsorb * subFloor);
    float subClear = min(subFloorT.r, min(subFloorT.g, subFloorT.b));
    float subShow = clamp(1.0 - (1.0 - exp(-subDensity * subD * subLegs)) / max(1.0 - exp(-subDensity * subFloor), 1e-4), 0.0, 1.0);
    float subA = subShow * (1.0 - subF);
    gl_FragColor.rgb *= max(exp(-subAbsorb * subD * subLegs) - subClear * (1.0 - subA), 0.0) / max(subShow, 1e-3);
    gl_FragColor.a = subA;
  }`;
