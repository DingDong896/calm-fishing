import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SimplexNoise } from 'three/examples/jsm/math/SimplexNoise.js';
import { heightAt } from './terrain.js';
import { loadGLTF } from '../core/loadModel.js';
import LAYOUT from '../data/sceneryLayout.json' with { type: 'json' };

// public/models/palm_parts.glb (tools/blender/palmlab.py): three coconut palms with vertex colours
let PALMS = null;
export async function loadPalmParts(url = `${import.meta.env?.BASE_URL ?? '/'}models/palm_parts.glb`) {
  try {
    const gltf = await loadGLTF(url);
    const byName = {};
    gltf.scene.traverse((o) => { if (o.isMesh) byName[o.name] = o.geometry; });
    PALMS = ['palm_a', 'palm_b', 'palm_c'].map((n) => byName[n]).filter(Boolean);
    if (PALMS.length < 3) PALMS = null;
  } catch (e) {
    console.warn('Palm models not loaded, using built-in palms', e);
  }
  return !!PALMS;
}

/**
 * Island scenery: broadleaf trees, layered pines, blossom trees,
 * bushes, palms, noise boulders (coastal clusters, shallows, cove cliffs),
 * driftwood, shells, starfish and a lighthouse on the east headland.
 * Shapes are procedural; every position comes from src/data/sceneryLayout.json.
 * Every tree/rock kind is one InstancedMesh per variant (merged, vertex-coloured).
 * createScenery(scene) -> { group, update(dt, t) }
 */

function rng(seed) { return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646; }
// rng(777) with a settable state: it only shapes the meshes now (colour jitter, blob noise offsets,
// branch angles); positions come from the frozen layout
let randState = 777;
const rand = () => ((randState = (randState * 16807) % 2147483647) - 1) / 2147483646;
const reseed = (state) => { randState = state; };
const RNG = LAYOUT.rngStates;
const simplex = new SimplexNoise({ random: rng(1234) });

/** Every placed item, for checks: { kind, x, z, r, water } */
export const PLACED = [];
/** Solid things a walker could bump into: { x, z, r } */
export const OBSTACLES = [];
export const LIGHTHOUSE = { x: LAYOUT.lighthouse.x, z: LAYOUT.lighthouse.z };
/**
 * Choppable trees (see world/Forestry.js): { id, kind, x, y, z, s, ry, rz?, color, mesh, index }.
 * ids are stable: they are stored in src/data/sceneryLayout.json with every position.
 */
export const TREES = [];

/** Footprints used when the layout was generated: { x, z, r } (kept for future placement checks). */
const occupied = [];
/** Layout entry -> placement item; colours are [r, g, b] (linear) or CSS strings in the JSON. */
const thaw = (it) => ({ ...it, color: Array.isArray(it.color) ? new THREE.Color(it.color[0], it.color[1], it.color[2]) : it.color });

const windU = { uTime: { value: 0 } };
function addSway(mat, k) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windU.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
        vec3 ipW = vec3(instanceMatrix[3]);
        #else
        vec3 ipW = vec3(0.0);
        #endif
        float hW = max(position.y - 0.8, 0.0);
        float sW = hW * hW * ${k.toFixed(4)};
        transformed.x += sin(uTime * 1.1 + ipW.x * 0.3 + ipW.z * 0.2) * sW + sin(uTime * 2.9 + position.y * 1.7 + ipW.z) * sW * 0.25;
        transformed.z += cos(uTime * 0.9 + ipW.z * 0.3 + ipW.x * 0.1) * sW * 0.7;`);
  };
  return mat;
}

/** Prepare a primitive for merging: non-indexed, no uv, transformed, coloured per face. */
function part(geo, color, { m = null, jitter = 0.05, shade = null } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (g.attributes.uv1) g.deleteAttribute('uv1');
  if (m) g.applyMatrix4(m);
  if (!g.attributes.normal) g.computeVertexNormals();
  const p = g.attributes.position, n = p.count, col = new Float32Array(n * 3), c = new THREE.Color(), base = new THREE.Color(color);
  for (let i = 0; i < n; i += 3) {
    const j = 1 + (rand() - 0.5) * 2 * jitter;
    for (let k = 0; k < 3 && i + k < n; k++) {
      c.copy(base);
      if (shade) shade(c, p.getX(i + k), p.getY(i + k), p.getZ(i + k));
      col.set([c.r * j, c.g * j, c.b * j], (i + k) * 3);
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const M4 = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

/** Lumpy low-poly blob for canopies and bushes. */
function blob(r, detail = 1, squash = 0.85) {
  const g = new THREE.IcosahedronGeometry(r, detail);
  const p = g.attributes.position, off = rand() * 50;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + simplex.noise3d(x / r * 1.2 + off, y / r * 1.2, z / r * 1.2) * 0.17;
    x *= k; y *= k * squash; z *= k;
    if (y < -0.35 * r) y = -0.35 * r + (y + 0.35 * r) * 0.4;
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}
const gradient = (y0, y1, lo = 0.72, hi = 1.15) => (c, x, y) => c.multiplyScalar(lo + (hi - lo) * THREE.MathUtils.smoothstep(y, y0, y1));

// ------------------------------------------------------------------ tree variants
function broadleaf(greens) {
  const H = 2.2 + rand() * 0.8, R = 1.4 + rand() * 0.5, parts = [];
  const trunk = new THREE.CylinderGeometry(0.13, 0.24, H + 0.6, 7, 3).translate(0, (H + 0.6) / 2, 0);
  parts.push(part(trunk, '#7a5a3e', { jitter: 0.08 }));
  for (let b = 0; b < 3; b++) {
    const a = (b / 3) * Math.PI * 2 + rand();
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.09, 1.1, 5).translate(0, 0.55, 0), '#7a5a3e', { m: M4(0, H * 0.75, 0, 0.75, a, 0) }));
  }
  const cy = H + R * 0.7;
  const blobs = [[0, cy, 0, R]];
  const nb = 5 + Math.floor(rand() * 3);
  for (let i = 0; i < nb; i++) {
    const a = (i / nb) * Math.PI * 2 + rand() * 0.5, d = R * (0.55 + rand() * 0.25);
    blobs.push([Math.cos(a) * d, cy + (rand() - 0.4) * R * 0.5, Math.sin(a) * d, R * (0.55 + rand() * 0.2)]);
  }
  blobs.push([0, cy + R * 0.6, 0, R * 0.62]);
  for (const [x, y, z, r] of blobs) {
    const col = greens[Math.floor(rand() * greens.length)];
    parts.push(part(blob(r).translate(x, y, z), col, { jitter: 0.07, shade: gradient(cy - R, cy + R * 1.1) }));
  }
  return mergeGeometries(parts);
}

function pine(greens) {
  const T = 5.5 + rand() * 2, tiers = 5 + Math.floor(rand() * 2), Rb = 1.6 + rand() * 0.4, parts = [];
  parts.push(part(new THREE.CylinderGeometry(0.08, 0.2, T * 0.6, 6).translate(0, T * 0.3, 0), '#6e4f36'));
  const col = greens[Math.floor(rand() * greens.length)];
  for (let i = 0; i < tiers; i++) {
    const f = i / tiers, r = Rb * (1 - f * 0.8) + 0.25, h = r * 1.3 + 0.5, yb = 1.0 + f * (T - 1.8);
    const g = new THREE.ConeGeometry(r, h, 10, 2);
    const p = g.attributes.position;
    for (let v = 0; v < p.count; v++) {
      let x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const rad = Math.hypot(x, z), ang = Math.atan2(z, x);
      if (y < -h / 2 + 1e-4) {
        if (rad < 1e-3) y += h * 0.35;              // hollow underside
        else y -= 0.25 * r * (0.6 + 0.4 * Math.sin(ang * 5 + i)); // drooping, serrated rim
      } else if (y < 0.01 && rad > 1e-3) y -= 0.08 * r;
      p.setXYZ(v, x, y, z);
    }
    g.computeVertexNormals();
    g.translate(0, yb + h / 2, 0);
    const tint = new THREE.Color(col).offsetHSL((rand() - 0.5) * 0.02, 0, (rand() - 0.5) * 0.05);
    parts.push(part(g, tint, { jitter: 0.06, shade: gradient(yb - 0.3, yb + h * 0.8, 0.6, 1.1) }));
  }
  return mergeGeometries(parts);
}

function blossom(colours) {
  const H = 1.6 + rand() * 0.5, R = 1.1 + rand() * 0.3, parts = [];
  parts.push(part(new THREE.CylinderGeometry(0.09, 0.17, H + 0.5, 6).translate(0, (H + 0.5) / 2, 0), '#6b4a35', { m: M4(0, 0, 0, 0, 0, 0.08) }));
  const cy = H + R * 0.6;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rand(), d = i === 0 ? 0 : R * 0.6;
    parts.push(part(blob(R * (0.55 + rand() * 0.25)).translate(Math.cos(a) * d, cy + (rand() - 0.3) * R * 0.5, Math.sin(a) * d),
      colours[Math.floor(rand() * colours.length)], { jitter: 0.08, shade: gradient(cy - R, cy + R, 0.82, 1.08) }));
  }
  return mergeGeometries(parts);
}

function bush(greens, flowers) {
  const parts = [], n = 3 + Math.floor(rand() * 3);
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2, d = i ? 0.35 + rand() * 0.25 : 0, r = 0.45 + rand() * 0.3;
    parts.push(part(blob(r).translate(Math.cos(a) * d, r * 0.6, Math.sin(a) * d), greens[i % greens.length], { jitter: 0.08, shade: gradient(0, 1.1) }));
  }
  if (flowers) for (let i = 0; i < 16; i++) {
    const a = rand() * Math.PI * 2, e = rand() * 1.1;
    const r = 0.75;
    parts.push(part(new THREE.IcosahedronGeometry(0.07, 0), flowers[i % flowers.length],
      { m: M4(Math.cos(a) * Math.cos(e) * r, 0.45 + Math.sin(e) * r * 0.75, Math.sin(a) * Math.cos(e) * r) }));
  }
  return mergeGeometries(parts);
}

function frondGeo(len, e0, colour, tipColour) {
  // arching rachis in the local +x/+y plane with paired leaflets
  const pos = [], cols = [], c0 = new THREE.Color(colour), c1 = new THREE.Color(tipColour);
  const N = 12, pts = [];
  let x = 0, y = 0;
  for (let i = 0; i <= N; i++) {
    const s = i / N, th = e0 - (e0 + 1.0) * s ** 1.4;
    pts.push([x, y, th, s]);
    x += Math.cos(th) * len / N; y += Math.sin(th) * len / N;
  }
  for (let i = 1; i < N; i++) {
    const [px, py, th, s] = pts[i];
    const tx = Math.cos(th), ty = Math.sin(th), ll = 0.15 + 0.5 * Math.sin(Math.PI * s) ** 0.7;
    const c = c0.clone().lerp(c1, s);
    for (const side of [-1, 1]) {
      const dx = tx * 0.4, dy = ty * 0.4 - 0.55, dz = side * 0.8;
      const L = Math.hypot(dx, dy, dz);
      const tip = [px + dx / L * ll, py + dy / L * ll, dz / L * ll];
      pos.push(px - tx * 0.05, py - ty * 0.05, 0, px + tx * 0.05, py + ty * 0.05, 0, ...tip);
      for (let k = 0; k < 3; k++) cols.push(c.r, c.g, c.b);
    }
    // rachis segment
    const [qx, qy] = pts[i + 1];
    pos.push(px, py, -0.025, px, py, 0.025, qx, qy, 0);
    for (let k = 0; k < 3; k++) cols.push(c0.r * 0.8, c0.g * 0.8, c0.b * 0.6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.computeVertexNormals();
  return g;
}

function palm() {
  const L = 0.6 + rand() * 1.0, Ht = 4 + rand() * 1.4, N = 9, parts = [];
  const P = (t) => new THREE.Vector3(L * t * t, Ht * t, 0);
  const up = new THREE.Vector3(0, 1, 0);
  for (let k = 0; k < N; k++) {
    const t0 = k / N, t1 = (k + 1) / N, a = P(t0), b = P(t1), d = b.clone().sub(a);
    const len = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(up, d.normalize());
    const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
    parts.push(part(new THREE.CylinderGeometry(0.16 - t1 * 0.06, (0.17 - t0 * 0.06) * 1.12, len * 1.03, 7), k % 2 ? '#9b7a52' : '#8c6c47', { m }));
  }
  const top = P(1);
  parts.push(part(new THREE.SphereGeometry(0.2, 7, 5), '#6f6a35', { m: M4(top.x, top.y, top.z) }));
  const fronds = 10;
  for (let i = 0; i < fronds; i++) {
    const upper = i % 2 === 0, dead = i === 3;
    const g = frondGeo(dead ? 1.6 : 2.2 + rand() * 0.6, dead ? -0.9 : upper ? 0.6 : 0.15,
      dead ? '#8f7448' : '#4e8f36', dead ? '#b79a62' : '#8cc152');
    parts.push(part(g, '#ffffff', { jitter: 0.04, m: M4(top.x, top.y - 0.05, top.z, 0, (i / fronds) * Math.PI * 2 + rand() * 0.3, 0) }));
  }
  for (let i = 0; i < 3; i++) {
    const a = i * 2.1 + rand();
    parts.push(part(new THREE.SphereGeometry(0.11, 7, 5), i ? '#5b3d22' : '#7c8a3a', { m: M4(top.x + Math.cos(a) * 0.17, top.y - 0.2, top.z + Math.sin(a) * 0.17) }));
  }
  return mergeGeometries(parts);
}

// ------------------------------------------------------------------ rocks
function rockGeo(detail, moss) {
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.attributes.position, off = rand() * 100;
  const sx = 0.9 + rand() * 0.4, sy = 0.6 + rand() * 0.3, sz = 0.8 + rand() * 0.4;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + simplex.noise3d(x * 0.9 + off, y * 0.9, z * 0.9) * 0.28 + simplex.noise3d(x * 2.5, y * 2.5 + off, z * 2.5) * 0.08;
    x *= k; y *= k; z *= k;
    if (y < -0.35) y = -0.35 + (y + 0.35) * 0.3;
    p.setXYZ(i, x * sx, y * sy, z * sz);
  }
  g.computeVertexNormals();
  const nrm = g.attributes.normal, col = new Float32Array(p.count * 3), c = new THREE.Color(), mossC = new THREE.Color('#6f8f45');
  for (let i = 0; i < p.count; i++) {
    const n = simplex.noise3d(p.getX(i) * 1.7, p.getY(i) * 1.7 + off, p.getZ(i) * 1.7);
    c.set('#8f8a82').offsetHSL(0, 0, n * 0.06);
    if (moss) c.lerp(mossC, THREE.MathUtils.smoothstep(nrm.getY(i), 0.5, 0.85) * (0.55 + 0.45 * n));
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// ------------------------------------------------------------------ instancing helper
function instanced(group, geo, mat, list, { shadow = true } = {}) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
  list.forEach((it, i) => {
    q.setFromEuler(new THREE.Euler(it.rx || 0, it.ry || 0, it.rz || 0));
    m.compose(new THREE.Vector3(it.x, it.y, it.z), q, new THREE.Vector3(it.sx ?? it.s ?? 1, it.sy ?? it.s ?? 1, it.sz ?? it.s ?? 1));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.set(it.color || '#ffffff'));
  });
  mesh.count = list.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = shadow; mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
  return mesh;
}

// ------------------------------------------------------------------ main
export function createScenery(scene) {
  const group = new THREE.Group();
  group.name = 'scenery';
  const leafMat = addSway(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 }), 0.004);
  const palmMat = addSway(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, side: THREE.DoubleSide }), 0.005);
  const rockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  const propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });

  reseed(RNG.lighthouse);
  const beam = buildLighthouse(group, propMat);

  // --- everything is placed from the frozen layout (src/data/sceneryLayout.json, written by
  // tools/dumpLayout.mjs from the old seeded generator). The shapes are still built from rng(777):
  // each block of shape building restarts the generator at the state it used to have, so the
  // meshes stay exactly as they were.
  for (const o of LAYOUT.occupied) occupied.push({ ...o });
  for (const p of LAYOUT.placed) PLACED.push({ ...p });
  for (const o of LAYOUT.obstacles) OBSTACLES.push({ ...o });
  const rockSmall = LAYOUT.rocks.small.map(thaw), rockMoss = LAYOUT.rocks.moss.map(thaw), rockBig = LAYOUT.rocks.big.map(thaw);

  // --- trees: groves inland (pines north, broadleaf elsewhere), blossom near the village, bushes at edges
  const greens = [['#4f8f3f', '#5d9a45', '#6aa84f'], ['#3f7d3a', '#4a8a40', '#57964a'], ['#6aa84f', '#7bb356', '#5d9a45']];
  const pineGreens = [['#2f6a43'], ['#3a7a4c'], ['#2c5f40']];
  reseed(RNG.trees);
  const broadVariants = greens.map((g) => broadleaf(g)), pineVariants = pineGreens.map((g) => pine(g));
  reseed(RNG.blossom);
  const blossomVariants = [blossom(['#f7b7cc', '#f4a6c0', '#fbd3e0']), blossom(['#fbf1f2', '#f6e3ea', '#fde9ef'])];
  reseed(RNG.bush);
  const bushVariants = [bush(['#4f8f3f', '#5d9a45']), bush(['#3f7d3a', '#4a7f3c']), bush(['#5d9a45', '#6aa84f'], ['#ffffff', '#fff1a8', '#f7b7cc'])];
  // the Blender palms are used when they've loaded, otherwise the built-in ones
  reseed(RNG.palm);
  const palmVariants = PALMS ? PALMS.slice(0, 3) : [palm(), palm(), palm()];
  const treeLists = { broadleaf: broadVariants.map(() => []), pine: pineVariants.map(() => []), blossom: blossomVariants.map(() => []), palm: palmVariants.map(() => []) };
  for (const t of LAYOUT.trees) treeLists[t.kind][t.variant].push(thaw(t));
  const broadLists = treeLists.broadleaf, pineLists = treeLists.pine, blossomLists = treeLists.blossom, palmLists = treeLists.palm;
  const bushLists = LAYOUT.bushes.map((l) => l.map(thaw));
  const petals = LAYOUT.petals.map(thaw);

  // --- beach details: driftwood, shells, starfish
  const drift = LAYOUT.driftwood.map(thaw), shells = LAYOUT.shells.map(thaw), stars = LAYOUT.starfish.map(thaw);

  // --- build the instanced meshes
  const registerTrees = (mesh, list) => list.forEach((it, index) => {
    TREES.push({ id: it.id, kind: it.kind, x: it.x, y: it.y, z: it.z, s: it.s, ry: it.ry, color: it.color, mesh, index });
  });
  broadVariants.forEach((g, i) => registerTrees(instanced(group, g, leafMat, broadLists[i]), broadLists[i]));
  pineVariants.forEach((g, i) => registerTrees(instanced(group, g, leafMat, pineLists[i]), pineLists[i]));
  blossomVariants.forEach((g, i) => registerTrees(instanced(group, g, leafMat, blossomLists[i]), blossomLists[i]));
  bushVariants.forEach((g, i) => instanced(group, g, leafMat, bushLists[i]));
  palmVariants.forEach((g, i) => registerTrees(instanced(group, g, palmMat, palmLists[i]), palmLists[i]));
  reseed(RNG.props);
  // stumps for chopped trees (one instance per tree, hidden until it's chopped)
  const stumpGeo = mergeGeometries([
    part(new THREE.CylinderGeometry(0.2, 0.27, 0.32, 8).translate(0, 0.16, 0), '#7a5a3e', { jitter: 0.08 }),
    part(new THREE.CylinderGeometry(0.19, 0.19, 0.02, 8).translate(0, 0.33, 0), '#d9b98a', { jitter: 0.04 }),
    part(new THREE.CylinderGeometry(0.035, 0.06, 0.3, 4).rotateZ(1.2).translate(0.22, 0.05, 0.05), '#6f4d2e'),
  ]);
  const stumps = instanced(group, stumpGeo, propMat, TREES.map((t) => ({ x: t.x, y: t.y + 0.05, z: t.z, s: 0, ry: t.ry, color: '#ffffff' })));
  stumps.frustumCulled = false;
  instanced(group, rockGeo(2, false), rockMat, rockSmall);
  instanced(group, rockGeo(2, true), rockMat, rockMoss);
  instanced(group, rockGeo(3, true), rockMat, rockBig);
  instanced(group, new THREE.CircleGeometry(0.045, 5).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ roughness: 0.8 }), petals, { shadow: false });
  const driftGeo = mergeGeometries([
    part(new THREE.CylinderGeometry(0.11, 0.15, 2.2, 7).rotateZ(Math.PI / 2), '#b8a58a', { jitter: 0.1 }),
    part(new THREE.CylinderGeometry(0.04, 0.07, 0.7, 5).translate(0, 0.35, 0), '#a8957a', { m: M4(0.5, 0, 0, 0, 0, -0.9) }),
  ]);
  instanced(group, driftGeo, propMat, drift);
  const shellGeo = new THREE.ConeGeometry(0.06, 0.09, 7, 1).rotateX(-Math.PI / 2.4).translate(0, 0.03, 0);
  instanced(group, shellGeo, new THREE.MeshStandardMaterial({ roughness: 0.5 }), shells, { shadow: false });
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2, r = i % 2 ? 0.04 : 0.11;
    i ? star.lineTo(Math.cos(a) * r, Math.sin(a) * r) : star.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const starGeo = new THREE.ExtrudeGeometry(star, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 1 }).rotateX(-Math.PI / 2);
  instanced(group, starGeo, new THREE.MeshStandardMaterial({ roughness: 0.7 }), stars, { shadow: false });

  scene.add(group);
  return {
    group,
    trees: TREES,
    stumps,
    update(dt, t) {
      windU.uTime.value = t;
      if (beam) beam.rotation.y = t * 0.45;
    },
  };
}

// ------------------------------------------------------------------ lighthouse
function buildLighthouse(group, propMat) {
  const { x, z } = LIGHTHOUSE, h = heightAt(x, z), parts = [];  // its footprint is in the layout's PLACED/OBSTACLES
  const base = h + 0.3;
  parts.push(part(new THREE.CylinderGeometry(2.1, 2.4, 0.9, 8), '#9a958c', { m: M4(0, base, 0), jitter: 0.08 }));
  const towerH = 9, bands = 6, r0 = 1.55, r1 = 1.05;
  for (let i = 0; i < bands; i++) {
    const a = i / bands, b = (i + 1) / bands;
    parts.push(part(new THREE.CylinderGeometry(r0 + (r1 - r0) * b, r0 + (r1 - r0) * a, towerH / bands, 18, 1, true),
      i % 2 ? '#d8453b' : '#f6f2ea', { m: M4(0, base + 0.45 + towerH * (a + b) / 2, 0), jitter: 0 }));
  }
  const topY = base + 0.45 + towerH;
  parts.push(part(new THREE.BoxGeometry(0.7, 1.3, 0.2), '#6b4a35', { m: M4(0, base + 1.1, r0 - 0.02), jitter: 0 }));       // door
  for (const [yy, ang] of [[3.5, 0.6], [6.2, 2.4]]) {
    const rr = r0 + (r1 - r0) * (yy / towerH) - 0.02;
    parts.push(part(new THREE.BoxGeometry(0.35, 0.55, 0.12), '#3b4a55', { m: M4(Math.sin(ang) * rr, base + yy, Math.cos(ang) * rr, 0, ang, 0), jitter: 0 }));
  }
  parts.push(part(new THREE.CylinderGeometry(1.75, 1.6, 0.22, 20), '#3b3f44', { m: M4(0, topY + 0.1, 0) }));   // gallery deck
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    parts.push(part(new THREE.CylinderGeometry(0.025, 0.025, 0.7, 4), '#3b3f44', { m: M4(Math.cos(a) * 1.65, topY + 0.55, Math.sin(a) * 1.65) }));
  }
  parts.push(part(new THREE.TorusGeometry(1.65, 0.035, 4, 32).rotateX(Math.PI / 2), '#3b3f44', { m: M4(0, topY + 0.9, 0) }));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    parts.push(part(new THREE.BoxGeometry(0.06, 1.3, 0.06), '#3b3f44', { m: M4(Math.cos(a) * 0.86, topY + 0.85, Math.sin(a) * 0.86) }));
  }
  parts.push(part(new THREE.ConeGeometry(1.15, 1.0, 18), '#c43d34', { m: M4(0, topY + 2.0, 0), jitter: 0 }));
  parts.push(part(new THREE.SphereGeometry(0.14, 8, 6), '#3b3f44', { m: M4(0, topY + 2.6, 0) }));
  // keeper's hut
  const hx = -4.5, hz = -3.5, hy = heightAt(x + hx, z + hz);
  parts.push(part(new THREE.BoxGeometry(3.2, 2.0, 2.6), '#f1e6d0', { m: M4(hx, hy + 0.9, hz), jitter: 0 }));
  const roof = new THREE.CylinderGeometry(1.75, 1.75, 3.6, 3, 1).rotateZ(Math.PI / 2).rotateX(Math.PI / 2).rotateY(Math.PI / 2);
  parts.push(part(roof.scale(1, 0.55, 1), '#b5523f', { m: M4(hx, hy + 2.35, hz), jitter: 0.03 }));
  parts.push(part(new THREE.BoxGeometry(0.75, 1.3, 0.1), '#6b4a35', { m: M4(hx + 0.6, hy + 0.65, hz + 1.31), jitter: 0 }));
  parts.push(part(new THREE.BoxGeometry(0.6, 0.5, 0.1), '#9fd3e6', { m: M4(hx - 0.8, hy + 1.2, hz + 1.31), jitter: 0 }));
  parts.push(part(new THREE.BoxGeometry(0.4, 1.0, 0.4), '#9a958c', { m: M4(hx - 1.0, hy + 2.6, hz - 0.5) }));
  const mesh = new THREE.Mesh(mergeGeometries(parts), propMat);
  mesh.position.set(x, 0, z);
  mesh.castShadow = true; mesh.receiveShadow = true;
  group.add(mesh);

  // glass lamp room, glowing lamp and a soft rotating beam
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 1.3, 16, 1, true),
    new THREE.MeshStandardMaterial({ color: '#fff6d8', emissive: '#ffd98a', emissiveIntensity: 0.25, transparent: true, opacity: 0.35, roughness: 0.05, side: THREE.DoubleSide, depthWrite: false }));
  glass.position.set(x, topY + 0.85, z);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), new THREE.MeshStandardMaterial({ color: '#fff4c8', emissive: '#ffd56a', emissiveIntensity: 2.2 }));
  lamp.position.copy(glass.position);
  const beamGeo = new THREE.ConeGeometry(2.6, 22, 20, 1, true).translate(0, -11, 0).rotateZ(Math.PI / 2);
  const cols = new Float32Array(beamGeo.attributes.position.count * 4);
  for (let i = 0; i < beamGeo.attributes.position.count; i++) {
    const a = 1 - THREE.MathUtils.clamp(beamGeo.attributes.position.getX(i) / 22, 0, 1);
    cols.set([1, 0.92, 0.7, a * a], i * 4);
  }
  beamGeo.setAttribute('color', new THREE.BufferAttribute(cols, 4));
  const beamMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: true });
  const beam = new THREE.Group();
  const b1 = new THREE.Mesh(beamGeo, beamMat), b2 = new THREE.Mesh(beamGeo, beamMat);
  b2.rotation.y = Math.PI;
  beam.add(b1, b2);
  beam.position.copy(glass.position);
  for (const o of [glass, lamp, b1, b2]) o.userData.noShadow = true;
  group.add(glass, lamp, beam);
  return beam;
}
