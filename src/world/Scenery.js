import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { heightAt } from './terrain.js';
import { loadGLTF } from '../core/loadModel.js';
import { Settings } from '../core/Settings.js';
import { VegetationLOD, loadFoliage, bakedGeometry, composeItem } from './vegetationLOD.js';
import LAYOUT from '../data/sceneryLayout.json' with { type: 'json' };
import { loadSurfaces } from './surfaces.js';

/**
 * Island scenery: broadleaf trees (the ones nearest the sea are willows), firs, blossom trees,
 * bushes, palms, boulders (coastal clusters, shallows, cove cliffs), driftwood, shells, starfish
 * and a lighthouse on the east headland.
 * Models: public/models/trees.glb and rocks.glb (tools/blender/treelab.py, rocklab.py); every
 * position comes from src/data/sceneryLayout.json. Levels of detail and the leaf shaders live in
 * vegetationLOD.js. Without the models (tests, failed download) simple built-in shapes are used.
 * createScenery(scene) -> { group, trees, stumps, setCamera(camera), update(dt, t) }
 */

// ------------------------------------------------------------------ assets
const TEX = {};         // rockC, rockN, moss, stone, masonryC, masonryN, roofC, roofN
const ROCKS = new Map(); // model name -> geometry

/** Download everything this file draws with. Never rejects. */
export async function loadSceneryParts() {
  const base = import.meta.env?.BASE_URL ?? '/', dir = `${base}textures/foliage/`;
  const low = new Settings().get('foliage') === 'low'; // half-size leaf textures are plenty there
  const loader = new THREE.TextureLoader();
  const tex = async (key, file, srgb) => {
    const t = await loader.loadAsync(dir + file);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.flipY = !key.startsWith('rock'); // the models count v from the top, the projected textures do not care
    t.anisotropy = 4;
    TEX[key] = t;
  };
  const rocks = async () => {
    const gltf = await loadGLTF(`${base}models/rocks.glb`);
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => { if (o.isMesh) ROCKS.set(o.name, bakedGeometry(o)); });
  };
  const all = await Promise.allSettled([
    loadFoliage({ size: low ? 512 : 1024 }), rocks(), loadSurfaces(), // the village, cottage and dock are built after this
    tex('rockC', 'rocks_c.webp', true), tex('rockN', 'rocks_n.jpg'), tex('moss', 'moss.webp', true), tex('stone', 'stone.jpg'),
    tex('masonryC', 'masonry_c.webp', true), tex('masonryN', 'masonry_n.jpg'), tex('roofC', 'roof_c.webp', true), tex('roofN', 'roof_n.jpg'),
  ]);
  for (const r of all) if (r.status === 'rejected') console.warn('Scenery file not loaded, using a simple stand-in', r.reason);
  return all[0].status === 'fulfilled' && all[0].value;
}
/** Older name, still used by the start-up code. */
export const loadPalmParts = loadSceneryParts;

let randState = 777;
const rand = () => ((randState = (randState * 16807) % 2147483647) - 1) / 2147483646;

/** Every placed item, for checks: { kind, x, z, r, water } */
export const PLACED = [];
/** Solid things a walker could bump into: { x, z, r } */
export const OBSTACLES = [];
export const LIGHTHOUSE = { x: LAYOUT.lighthouse.x, z: LAYOUT.lighthouse.z };
/**
 * Choppable trees (see world/Forestry.js): { id, kind, x, y, z, s, ry, color, mesh, index }.
 * ids are stable: they are stored in src/data/sceneryLayout.json with every position.
 * `mesh` is the tree's PlantSet (vegetationLOD.js): setMatrixAt(index, matrix) moves the tree.
 */
export const TREES = [];

/** Layout entry -> placement item; colours are [r, g, b] (linear) or CSS strings in the JSON. */
const thaw = (it) => ({ ...it, color: Array.isArray(it.color) ? new THREE.Color(it.color[0], it.color[1], it.color[2]) : it.color });

// ------------------------------------------------------------------ simple shapes
const M4 = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

/** Prepare a shape for merging: non-indexed, transformed, one colour with a little variation per face. */
function part(geo, color, { m = null, jitter = 0.05 } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (m) g.applyMatrix4(m);
  const n = g.attributes.position.count, col = new Float32Array(n * 3), base = new THREE.Color(color);
  for (let i = 0; i < n; i += 3) {
    const j = 1 + (rand() - 0.5) * 2 * jitter;
    for (let k = 0; k < 3 && i + k < n; k++) col.set([base.r * j, base.g * j, base.b * j], (i + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Stand-ins for when the models are missing: right size and silhouette, nothing more. Pine Isle uses them too. */
export function simplePlant(kind) {
  const bark = '#5a4a3c', ball = (r, x, y, z, c) => part(new THREE.IcosahedronGeometry(r, 1).scale(1, 0.8, 1), c, { m: M4(x, y, z), jitter: 0.1 });
  const trunk = (h, r) => part(new THREE.CylinderGeometry(r * 0.6, r, h, 7).translate(0, h / 2, 0), bark);
  if (kind === 'pine') return mergeGeometries([trunk(3, 0.22), ...[0, 1, 2, 3].map((i) => part(new THREE.ConeGeometry(1.9 - i * 0.42, 3, 9), '#31472b', { m: M4(0, 2.4 + i * 1.6, 0) }))]);
  if (kind === 'palm') return mergeGeometries([trunk(5.6, 0.18), ...Array.from({ length: 9 }, (_, i) => part(new THREE.BoxGeometry(2.6, 0.03, 0.5).translate(1.3, 0, 0), '#55702c', { m: M4(0, 5.6, 0, 0, i * 0.7, i % 2 ? 0.15 : -0.35) }))]);
  if (kind === 'bush') return mergeGeometries([ball(0.8, 0, 0.5, 0, '#47602b'), ball(0.55, 0.6, 0.4, 0.2, '#4f6a30'), ball(0.5, -0.5, 0.4, -0.3, '#415a28')]);
  if (kind === 'stump') return mergeGeometries([part(new THREE.CylinderGeometry(0.25, 0.32, 0.7, 10), bark), part(new THREE.CylinderGeometry(0.24, 0.24, 0.02, 10), '#a98255', { m: M4(0, 0.35, 0) })]);
  const pink = kind === 'blossom', c = pink ? ['#d9a3b4', '#e3b6c3'] : ['#3f5a26', '#4b672c'], y = pink ? 2.9 : 4.6, r = pink ? 1.1 : 1.5;
  return mergeGeometries([trunk(y, 0.24), ball(r * 1.2, 0, y + 0.6, 0, c[0]), ...[0, 1, 2, 3, 4].map((i) => ball(r, Math.cos(i * 1.257) * r, y, Math.sin(i * 1.257) * r, c[i % 2]))]);
}
const simpleRock = () => part(new THREE.IcosahedronGeometry(1, 1).scale(1.15, 0.75, 1.05), '#6f6a62', { jitter: 0.12 });
const simpleLog = () => part(new THREE.CylinderGeometry(0.1, 0.15, 2.2, 7).rotateZ(Math.PI / 2), '#8d8172', { jitter: 0.1 });

/** A five-armed starfish, domed in the middle. */
function starfishGeo() {
  const rings = 4, seg = 40, pos = [0, 0.03, 0], idx = [];
  for (let i = 1; i <= rings; i++) for (let j = 0; j < seg; j++) {
    const a = (j / seg) * Math.PI * 2, arm = Math.abs(Math.cos(a * 2.5)) ** 1.6, q = i / rings, r = (0.034 + 0.082 * arm) * q;
    pos.push(Math.cos(a) * r, 0.03 * (1 - q ** 2.2) + (i < rings ? 0.004 * arm : -0.004), Math.sin(a) * r);
  }
  for (let j = 0; j < seg; j++) idx.push(0, 1 + ((j + 1) % seg), 1 + j);
  for (let i = 0; i < rings - 1; i++) for (let j = 0; j < seg; j++) {
    const a = 1 + i * seg + j, b = 1 + i * seg + ((j + 1) % seg);
    idx.push(a, b, a + seg, b, b + seg, a + seg);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** A ribbed scallop shell lying on the sand. */
function shellGeo() {
  const R = 6, S = 36, pos = [], idx = [];
  for (let i = 0; i <= R; i++) for (let j = 0; j <= S; j++) {
    const a = (j / S - 0.5) * 2.5, q = i / R, rib = 0.5 + 0.5 * Math.cos(j / S * Math.PI * 18), r = 0.075 * q * (1 + 0.03 * rib);
    pos.push(Math.sin(a) * r, 0.026 * Math.sin(Math.PI * Math.min(1, q * 0.9 + 0.08)) * Math.cos(a * 0.8) + rib * 0.003 * q, Math.cos(a) * r - 0.03);
  }
  for (let i = 0; i < R; i++) for (let j = 0; j < S; j++) { const a = i * (S + 1) + j; idx.push(a, a + S + 1, a + 1, a + 1, a + S + 1, a + S + 2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ rocks
/** Scanned stone with moss on top, finer grain up close, and a dark wet band at the waterline. */
function rockMaterial() {
  if (!TEX.rockC || !TEX.rockN || !TEX.moss || !TEX.stone) return new THREE.MeshStandardMaterial({ color: '#77716a', roughness: 0.9 });
  const mat = new THREE.MeshStandardMaterial({ map: TEX.rockC, normalMap: TEX.rockN, roughness: 0.9 });
  mat.onBeforeCompile = (s) => {
    s.uniforms.uMoss = { value: TEX.moss };
    s.uniforms.uStone = { value: TEX.stone };
    s.vertexShader = s.vertexShader
      .replace('void main() {', 'varying vec3 vRockP;\nvarying vec3 vRockN;\nvoid main() {')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRockP = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
        vRockN = mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal;`);
    s.fragmentShader = s.fragmentShader
      .replace('void main() {', `uniform sampler2D uMoss;\nuniform sampler2D uStone;\nvec3 stone = vec3(0.5);\nvarying vec3 vRockP;\nvarying vec3 vRockN;\nfloat rockMoss = 0.0;\nfloat rockWet = 0.0;\nvoid main() {`)
      .replace('#include <map_fragment>', /* glsl */`
        vec3 rockC = texture2D(map, vMapUv).rgb, rockT = texture2D(normalMap, vMapUv).rgb;
        vec3 rn = normalize(vRockN), an = abs(rn);
        vec2 side = an.x > an.z ? vRockP.zy : vRockP.xy;
        // one projection from above, one from the side: grain for the stone and the moss itself
        vec3 grainTop = texture2D(uMoss, vRockP.xz * 0.62).rgb, grainSide = texture2D(uMoss, side * 0.55 + 0.37).rgb;
        vec3 grain = mix(grainSide, grainTop, smoothstep(0.58, 0.74, an.y));
        stone = mix(texture2D(uStone, side * 1.7).rgb, texture2D(uStone, vRockP.xz * 1.7).rgb, smoothstep(0.62, 0.70, an.y));
        float g = dot(grain, vec3(0.333)), patchy = texture2D(uMoss, vRockP.xz * 0.11 + vRockP.y * 0.05).g;
        bool log = vMapUv.x > 0.5 && vMapUv.y < 0.5; // the driftwood quarter of the sheet (v counts down)
        if (!log) {
          rockC *= 1.25 * (0.45 + 1.1 * stone.b);
          // moss: on top, in the cracks, away from the surf
          rockMoss = smoothstep(0.30, 0.95, rn.y + (patchy - 0.10) * 5.0 * 0.45 + (0.55 - rockT.b) * 0.5) * smoothstep(0.9, 2.2, vRockP.y + (g - 0.08) * 3.0);
          rockC = mix(rockC, grain * vec3(0.95, 1.05, 0.75), rockMoss * 0.88);
          // algae and wet stone along the waterline
          float line = vRockP.y + (g - 0.08) * 1.6;
          rockWet = 1.0 - smoothstep(0.22, 0.48, line);
          rockC = mix(rockC, rockC * vec3(0.50, 0.58, 0.42), (1.0 - smoothstep(0.02, 0.32, line)) * 0.8);
          rockC *= mix(1.0, 0.55, rockWet);
        }
        rockC *= 0.45 + 0.55 * rockT.b;
        diffuseColor.rgb *= rockC;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(mix(0.88, 0.97, rockMoss), 0.28, rockWet);')
      .replace('#include <normal_fragment_maps>', /* glsl */`
        { vec3 mapN = vec3(rockT.rg * 2.0 - 1.0, 0.0);
          mapN.y = -mapN.y; // v runs down the picture
          mapN.xy = mapN.xy * mix(1.15, 0.45, rockMoss) + (stone.rg * 2.0 - 1.0) * (1.0 - rockMoss) * 0.9;
          mapN.z = sqrt(max(0.05, 1.0 - dot(mapN.xy, mapN.xy)));
          normal = normalize(tbn * mapN); }`)
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= 0.35 + 0.65 * rockT.b; reflectedLight.indirectSpecular *= rockT.b;');
  };
  mat.customProgramCacheKey = () => 'rock';
  return mat;
}

// ------------------------------------------------------------------ instancing helper
function instanced(group, geo, mat, list, { shadow = true } = {}) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  const m = new THREE.Matrix4(), c = new THREE.Color();
  list.forEach((it, i) => { mesh.setMatrixAt(i, composeItem(m, it)); mesh.setColorAt(i, c.set(it.color || '#ffffff')); });
  mesh.count = list.length;
  mesh.castShadow = shadow; mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
  return mesh;
}

// ------------------------------------------------------------------ main
const WILLOWS = 7; // how many of the broadleaf trees closest to the sea are willows

export function createScenery(scene) {
  const group = new THREE.Group();
  group.name = 'scenery';
  randState = 777;
  for (const p of LAYOUT.placed) PLACED.push({ ...p });
  for (const o of LAYOUT.obstacles) OBSTACLES.push({ ...o });

  const beam = buildLighthouse(group);
  const lod = new VegetationLOD(group);
  const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  /** A plant from trees.glb, or its stand-in. */
  const plant = (kind, name, list, shape) => lod.addPlant(kind, name, list)
    ?? lod.add({ name, items: list, near: shape, mid: shape, range: lod.ranges.rock, materials: { near: plain, mid: plain }, radius: 8 });

  // --- trees, in the order of the layout (the ids depend on it)
  const trees = LAYOUT.trees.map(thaw);
  const shore = new Set(trees.filter((t) => t.kind === 'broadleaf').sort((a, b) => a.y - b.y).slice(0, WILLOWS));
  const lists = new Map();
  for (const t of trees) {
    const name = shore.has(t) ? 'willow' : `${t.kind}_${'abc'[t.variant]}`;
    if (!lists.has(name)) lists.set(name, []);
    const list = lists.get(name);
    TREES.push({ id: t.id, kind: t.kind, x: t.x, y: t.y, z: t.z, s: t.s, ry: t.ry, color: t.color, mesh: name, index: list.length });
    list.push(t);
  }
  const shapes = {};
  const sets = new Map([...lists].map(([name, list]) => [name, plant('tree', name, list, shapes[list[0].kind] ||= simplePlant(list[0].kind))]));
  for (const t of TREES) t.mesh = sets.get(t.mesh);

  // --- bushes, and a hidden stump under every tree
  LAYOUT.bushes.forEach((l, i) => plant('bush', `bush_${'abc'[i]}`, l.map(thaw), shapes.bush ||= simplePlant('bush')));
  const stumps = plant('tree', 'stump', TREES.map((t) => ({ x: t.x, y: t.y + 0.05, z: t.z, s: 0, ry: t.ry })), simplePlant('stump'));

  // --- rocks: three scans, shared out over the small, mossy and cliff stones
  const rockMat = rockMaterial(), simple = simpleRock();
  const rocks = (name, list) => {
    const a = ROCKS.get(`${name}_0`) || simple, b = ROCKS.get(`${name}_1`) || a;
    if (list.length) lod.add({ name, items: list, near: a, mid: b, caster: a, range: lod.ranges.rock, materials: { near: rockMat, mid: rockMat }, radius: 3 });
  };
  const all = [...LAYOUT.rocks.small, ...LAYOUT.rocks.moss, ...LAYOUT.rocks.big].map(thaw);
  ['rock_a', 'rock_b', 'rock_c'].forEach((name, k) => rocks(name, all.filter((_, i) => i % 3 === k)));
  const wood = ROCKS.get('driftwood_0') || simpleLog();
  lod.add({ name: 'driftwood', items: LAYOUT.driftwood.map(thaw), near: wood, mid: ROCKS.get('driftwood_1') || wood, caster: wood, range: lod.ranges.rock, materials: { near: rockMat, mid: rockMat }, radius: 2 });
  lod.finish();

  // --- fallen petals, shells and starfish, in natural colours
  const soften = (list, to, k) => list.map(thaw).map((it) => ({ ...it, color: new THREE.Color(it.color).lerp(new THREE.Color(to), k) }));
  const matte = (roughness) => new THREE.MeshStandardMaterial({ roughness, side: THREE.DoubleSide });
  instanced(group, new THREE.CircleGeometry(0.03, 6).scale(1, 0.7, 1).rotateX(-Math.PI / 2), matte(0.8), soften(LAYOUT.petals, '#e9c3cf', 0.6), { shadow: false });
  instanced(group, shellGeo(), matte(0.45), soften(LAYOUT.shells, '#cbb49a', 0.6), { shadow: false });
  instanced(group, starfishGeo(), matte(0.75), soften(LAYOUT.starfish, '#b3562c', 0.75), { shadow: false });

  scene.add(group);
  return {
    group,
    trees: TREES,
    stumps,
    lod,
    /** The camera that decides how much detail each plant gets. */
    setCamera(camera) { lod.camera = camera; lod.refresh(); },
    update(dt, t) {
      lod.update(dt, t);
      if (beam) beam.rotation.y = t * 0.45;
    },
  };
}

// ------------------------------------------------------------------ lighthouse
/** Texture coordinates in metres: round = wrapped around the y axis, otherwise from the dominant side. */
function wallUV(g, scale, round = 0) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i += 3) {
    // per triangle, so the seam of a round wall and the corners of a box stay clean
    let a0 = 0;
    for (let k = 0; k < 3; k++) {
      const x = p.getX(i + k), y = p.getY(i + k), z = p.getZ(i + k), nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i)), nz = Math.abs(n.getZ(i));
      let u, v = y;
      if (round && ny < 0.8) {
        let a = Math.atan2(x, z);
        if (k === 0) a0 = a; else if (a - a0 > Math.PI) a -= Math.PI * 2; else if (a0 - a > Math.PI) a += Math.PI * 2;
        u = a * round;
      } else if (ny > nx && ny > nz) { u = x; v = z; } else u = nx > nz ? z : x;
      uv[(i + k) * 2] = u / scale; uv[(i + k) * 2 + 1] = v / scale;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

function buildLighthouse(group) {
  const { x, z } = LIGHTHOUSE, h = heightAt(x, z), base = h + 0.3;  // its footprint is in the layout's PLACED/OBSTACLES
  const brick = [], paint = [], tiles = [];
  const WHITE = '#d9d3c6', RED = '#8f2d24', IRON = '#26292c', STONE = '#8d877c';
  const wall = (geo, color, m, round = 0, scale = 1.6) => brick.push(wallUV(part(geo, color, { m, jitter: 0 }), scale, round));
  const painted = (geo, color, m) => paint.push(part(geo, color, { m, jitter: 0.02 }));

  // plinth: two rough courses
  wall(new THREE.CylinderGeometry(2.25, 2.42, 1.2, 40), STONE, M4(0, base - 0.35, 0), 2, 1.9);
  wall(new THREE.CylinderGeometry(1.95, 2.02, 0.5, 40), STONE, M4(0, base + 0.42, 0), 2, 1.9);
  // tapering tower with a slightly hollow outline, red and white bands
  const towerH = 9, y0 = base + 0.45, R = (y) => 1.05 + 0.5 * (1 - y / towerH) ** 1.35, bands = 6, steps = 3;
  for (let i = 0; i < bands * steps; i++) {
    const a = (i / (bands * steps)) * towerH, b = ((i + 1) / (bands * steps)) * towerH;
    wall(new THREE.CylinderGeometry(R(b), R(a), b - a, 48, 1, true), Math.floor(i / steps) % 2 ? RED : WHITE, M4(0, y0 + (a + b) / 2, 0), 1.3);
  }
  const topY = y0 + towerH;
  // cornice under the gallery
  wall(new THREE.CylinderGeometry(1.38, 1.06, 0.32, 48, 1), WHITE, M4(0, topY - 0.16, 0), 1.3);
  // door with a stone surround and a small canopy, windows with frames and sills
  wall(new THREE.BoxGeometry(1.12, 1.75, 0.5), STONE, M4(0, base + 1.2, R(0.8) - 0.10));
  painted(new THREE.BoxGeometry(0.76, 1.46, 0.12), '#3a2a1e', M4(0, base + 1.13, R(0.8) + 0.12));
  for (let i = -1; i <= 1; i++) painted(new THREE.BoxGeometry(0.015, 1.42, 0.02), '#1d140d', M4(i * 0.19, base + 1.13, R(0.8) + 0.185));
  painted(new THREE.SphereGeometry(0.035, 8, 6), '#8c7a4a', M4(0.28, base + 1.1, R(0.8) + 0.21));
  for (const [yy, ang] of [[3.4, 0.6], [6.1, 2.4], [5.0, -1.4], [7.5, 0.1]]) {
    const rr = R(yy), at = (d, dy = 0) => M4(Math.sin(ang) * (rr + d), y0 + yy + dy, Math.cos(ang) * (rr + d), 0, ang, 0);
    wall(new THREE.BoxGeometry(0.56, 0.86, 0.2), WHITE, at(-0.04));
    painted(new THREE.BoxGeometry(0.38, 0.66, 0.04), '#10161a', at(0.05));
    painted(new THREE.BoxGeometry(0.03, 0.66, 0.03), '#cfcabd', at(0.075)); painted(new THREE.BoxGeometry(0.38, 0.03, 0.03), '#cfcabd', at(0.075));
    wall(new THREE.BoxGeometry(0.68, 0.07, 0.28), STONE, at(0.02, -0.46));
  }
  // gallery: deck on brackets, two-bar railing
  painted(new THREE.CylinderGeometry(1.78, 1.74, 0.10, 48), IRON, M4(0, topY + 0.05, 0));
  for (let i = 0; i < 12; i++) painted(new THREE.BoxGeometry(0.06, 0.28, 0.5), IRON, M4(Math.sin(i * Math.PI / 6) * 1.45, topY - 0.12, Math.cos(i * Math.PI / 6) * 1.45, 0.35, i * Math.PI / 6, 0));
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    painted(new THREE.CylinderGeometry(0.016, 0.016, 0.95, 5), IRON, M4(Math.cos(a) * 1.68, topY + 0.55, Math.sin(a) * 1.68));
  }
  for (const [y, r] of [[1.02, 0.026], [0.72, 0.014], [0.42, 0.014]]) painted(new THREE.TorusGeometry(1.68, r, 6, 64).rotateX(Math.PI / 2), IRON, M4(0, topY + y, 0));
  // lantern room: low wall, mullions, domed roof with a vent ball
  wall(new THREE.CylinderGeometry(0.98, 0.98, 0.42, 40), WHITE, M4(0, topY + 0.28, 0), 1);
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; painted(new THREE.BoxGeometry(0.035, 1.15, 0.06), IRON, M4(Math.sin(a) * 0.9, topY + 1.02, Math.cos(a) * 0.9, 0, a, 0)); }
  for (const y of [0.5, 1.02, 1.56]) painted(new THREE.TorusGeometry(0.9, 0.025, 6, 48).rotateX(Math.PI / 2), IRON, M4(0, topY + y, 0));
  const dome = [[1.14, 0], [1.16, 0.06], [1.02, 0.20], [0.80, 0.42], [0.50, 0.62], [0.22, 0.74], [0.12, 0.80], [0.12, 0.90]].map(([r, y]) => new THREE.Vector2(r, y));
  painted(new THREE.LatheGeometry(dome, 40), RED, M4(0, topY + 1.58, 0));
  painted(new THREE.CylinderGeometry(1.12, 1.12, 0.02, 40), IRON, M4(0, topY + 1.585, 0));
  painted(new THREE.SphereGeometry(0.15, 16, 12), IRON, M4(0, topY + 2.56, 0));
  painted(new THREE.CylinderGeometry(0.012, 0.012, 0.7, 5), IRON, M4(0, topY + 2.95, 0));

  // keeper's hut: plastered brick, tiled gable roof
  const hx = -4.5, hz = -3.5, hy = heightAt(x + hx, z + hz);
  wall(new THREE.BoxGeometry(3.2, 2.4, 2.6), '#cfc6b2', M4(hx, hy + 0.7, hz));
  wall(new THREE.BoxGeometry(3.32, 0.5, 2.72), STONE, M4(hx, hy - 0.08, hz));
  const gable = new THREE.BufferGeometry();
  { const w = 1.6, d = 1.3, t = 0.95, v = [];
    for (const s of [-1, 1]) v.push(s * w, 0, -d * s, s * w, 0, d * s, s * w, t, 0);
    gable.setAttribute('position', new THREE.Float32BufferAttribute(v.map((q, i) => q), 3)); gable.computeVertexNormals();
    // make both ends face outwards
    const n = gable.attributes.normal, p = gable.attributes.position;
    for (let i = 0; i < 6; i += 3) if (n.getX(i) * p.getX(i) < 0) { const a = [p.getX(i), p.getY(i), p.getZ(i)], b = [p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)]; p.setXYZ(i, ...b); p.setXYZ(i + 1, ...a); }
    gable.computeVertexNormals(); }
  gable.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(12), 2));
  wall(gable, '#cfc6b2', M4(hx, hy + 1.9, hz));
  const slope = Math.atan2(0.95, 1.3), len = Math.hypot(0.95, 1.3) + 0.28;
  for (const s of [-1, 1]) {
    const g = new THREE.BoxGeometry(3.7, 0.09, len);
    const uv = g.attributes.uv, p = g.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / 1.5, (s * p.getZ(i)) / 1.5);
    const m = M4(hx, hy + 1.9 + 0.95 / 2 - 0.04, hz + s * (0.65 + 0.06), s * slope, 0, 0);
    tiles.push(part(g, '#ffffff', { m, jitter: 0 }));
  }
  painted(new THREE.CylinderGeometry(0.07, 0.07, 3.72, 8).rotateZ(Math.PI / 2), '#7a4a36', M4(hx, hy + 2.89, hz));
  painted(new THREE.BoxGeometry(0.95, 1.6, 0.06), '#b9b1a0', M4(hx + 0.6, hy + 0.72, hz + 1.31));
  painted(new THREE.BoxGeometry(0.75, 1.5, 0.1), '#33483f', M4(hx + 0.6, hy + 0.68, hz + 1.32));
  painted(new THREE.BoxGeometry(0.74, 0.64, 0.08), '#b9b1a0', M4(hx - 0.8, hy + 1.15, hz + 1.31));
  painted(new THREE.BoxGeometry(0.6, 0.5, 0.1), '#141b1f', M4(hx - 0.8, hy + 1.15, hz + 1.315));
  for (const d of [[0.03, 0.5], [0.6, 0.03]]) painted(new THREE.BoxGeometry(d[0], d[1], 0.04), '#b9b1a0', M4(hx - 0.8, hy + 1.15, hz + 1.375));
  wall(new THREE.BoxGeometry(0.45, 1.5, 0.45), '#9a7f6c', M4(hx - 1.0, hy + 2.6, hz - 0.5));

  const add = (parts, mat) => {
    const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
    mesh.position.set(x, 0, z);
    mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);
  };
  const textured = (c, n, extra) => new THREE.MeshStandardMaterial({ vertexColors: true, ...(TEX[c] ? { map: TEX[c] } : {}), ...(TEX[n] ? { normalMap: TEX[n] } : {}), ...extra });
  add(brick, textured('masonryC', 'masonryN', { roughness: 0.82, normalScale: new THREE.Vector2(0.9, 0.9) }));
  add(paint, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 }));
  add(tiles, textured('roofC', 'roofN', { roughness: 0.85, ...(TEX.roofC ? {} : { color: '#8a4a34' }) }));

  // glass lamp room, the lens and a faint turning beam (barely there in daylight)
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.88, 1.06, 24, 1, true),
    new THREE.MeshStandardMaterial({ color: '#cfdde0', transparent: true, opacity: 0.22, roughness: 0.03, side: THREE.DoubleSide, depthWrite: false }));
  glass.position.set(x, topY + 1.03, z);
  const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.30, 0.7, 20), new THREE.MeshStandardMaterial({ color: '#d8d2ba', emissive: '#ffcf7a', emissiveIntensity: 1.1, roughness: 0.15 }));
  lamp.position.copy(glass.position);
  const beamGeo = new THREE.ConeGeometry(2.6, 22, 20, 1, true).translate(0, -11, 0).rotateZ(Math.PI / 2);
  const cols = new Float32Array(beamGeo.attributes.position.count * 4);
  for (let i = 0; i < beamGeo.attributes.position.count; i++) {
    const a = 1 - THREE.MathUtils.clamp(beamGeo.attributes.position.getX(i) / 22, 0, 1);
    cols.set([1, 0.92, 0.7, a * a], i * 4);
  }
  beamGeo.setAttribute('color', new THREE.BufferAttribute(cols, 4));
  const beamMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.035, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: true });
  const beam = new THREE.Group();
  const b1 = new THREE.Mesh(beamGeo, beamMat), b2 = new THREE.Mesh(beamGeo, beamMat);
  b2.rotation.y = Math.PI;
  beam.add(b1, b2);
  beam.position.copy(glass.position);
  for (const o of [glass, lamp, b1, b2]) o.userData.noShadow = true;
  group.add(glass, lamp, beam);
  return beam;
}
