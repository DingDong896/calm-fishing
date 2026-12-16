import * as THREE from 'three';
import { heightAt, WORLD_HALF, REEF, COVE, VILLAGE } from './terrain.js';
import { HOUSE } from './houseSpot.js';

/** Keep trees and rocks off the village terrace and its path. */
const inVillage = (x, z) => Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < VILLAGE.r + 1.5 || pathDist(x, z) < 2 ||
  (Math.abs(x - HOUSE.x) < HOUSE.w / 2 + 4 && Math.abs(z - HOUSE.z) < HOUSE.d / 2 + 4);

/** Reserved for the dock and its future pier upgrades: no scenery here. */
export const DOCK_ZONE = { x0: -6, x1: 20, z0: 24, z1: 62 };
const inDockZone = (x, z, pad = 0) =>
  x > DOCK_ZONE.x0 - pad && x < DOCK_ZONE.x1 + pad && z > DOCK_ZONE.z0 - pad && z < DOCK_ZONE.z1 + pad;

/** True where scenery must not go: village terrace, paths, cottage yard, dock zone. */
export function keepClear(x, z, pad = 0) {
  if (Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < VILLAGE.r + 1.5 + pad) return true;
  if (pathDist(x, z) < 2 + pad) return true;
  if (Math.abs(x - HOUSE.x) < HOUSE.w / 2 + 4 + pad && Math.abs(z - HOUSE.z) < HOUSE.d / 2 + 4 + pad) return true;
  return inDockZone(x, z, pad);
}
/** Distance to the sandy paths: village to dock, and village to the cottage door. */
const PATHS = [[-1, 21, 6, 27.5], [-8, 16, HOUSE.x + 0.5, HOUSE.z + HOUSE.d / 2 + 0.6]];
export function pathDist(x, z) {
  let best = Infinity;
  for (const [ax, az, bx, bz] of PATHS) {
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
    best = Math.min(best, Math.hypot(x - (ax + (bx - ax) * t), z - (az + (bz - az) * t)));
  }
  return best;
}

const SIZE = WORLD_HALF * 2;
const SEGMENTS = 300;

const SAND_WET = new THREE.Color('#b9a77a');
const SAND = new THREE.Color('#f0dcaa');
const GRASS = new THREE.Color('#7fae5a');
const GRASS_DEEP = new THREE.Color('#5d9150');
const PATH = new THREE.Color('#e6d2a2');
const GRASS_SOFT = new THREE.Color('#9cc46e');
const SEABED = new THREE.Color('#d9c896');      // pale sand under the water
const SEABED_DEEP = new THREE.Color('#8fae94'); // greener with depth

/** Shared clock for the underwater light ripples; World updates it. */
export const causticUniforms = { uTime: { value: 0 } };

export function createIsland() {
  const group = new THREE.Group();

  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEGMENTS, SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  const ss = THREE.MathUtils.smoothstep;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = heightAt(x, z);
    pos.setY(i, h);
    // soft, low-frequency patches so the meadows and sand aren't one flat colour
    const patch = Math.sin(x * 0.21 + Math.sin(z * 0.17) * 1.7) * Math.sin(z * 0.19 - Math.sin(x * 0.13) * 1.3);
    const speck = Math.sin(x * 2.3 + z * 1.7) * Math.sin(x * 1.1 - z * 2.9);
    if (h < -0.3) c.copy(SEABED).lerp(SEABED_DEEP, ss(h, -0.8, -3.2)).offsetHSL(0, 0, speck * 0.015);
    else if (h < 0.15) c.copy(SAND_WET).lerp(SAND, ss(h, -0.05, 0.15) * 0.35);
    else if (h < 2.0) c.copy(SAND).offsetHSL(0, 0, speck * 0.02).lerp(GRASS, ss(h, 1.5, 2.0));
    else c.copy(GRASS).lerp(GRASS_DEEP, ss(h, 2.1, 2.9));
    if (h > 1.6) {
      const grassy = ss(h, 1.6, 2.1);
      if (patch > 0) c.lerp(GRASS_SOFT, patch * 0.35 * grassy);
      else c.lerp(GRASS_DEEP, -patch * 0.3 * grassy);
    }
    // sandy path from the village to the dock, and a trodden-earth terrace
    if (h > 0.2) {
      const pd = pathDist(x, z);
      if (pd < 1.3) c.lerp(PATH, THREE.MathUtils.smoothstep(pd, 1.3, 0.6));
      const dv = Math.hypot(x - VILLAGE.x, z - VILLAGE.z);
      if (dv < VILLAGE.r * 0.75) c.lerp(GRASS_SOFT, 0.5 * THREE.MathUtils.smoothstep(dv, VILLAGE.r * 0.75, VILLAGE.r * 0.4));
    }
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  // caustics: dancing light lines on the sand under the water
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = causticUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        varying vec3 vWPos;
        float caustic(vec2 p, float t) {
          float a = sin(p.x + t * 0.9 + sin(p.y * 1.3 + t * 0.7) * 1.4);
          float b = sin(p.y * 1.1 - t * 0.8 + sin(p.x * 0.9 + t * 0.5) * 1.4);
          return pow(1.0 - abs(a * b), 10.0);
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float uw = smoothstep(-0.05, -0.45, vWPos.y) * (1.0 - smoothstep(-2.2, -3.4, vWPos.y));
        float cs = caustic(vWPos.xz * 1.7, uTime) + caustic(vWPos.xz * 2.3 + 4.0, uTime * 1.2) * 0.6;
        totalEmissiveRadiance += vec3(1.0, 0.96, 0.82) * cs * 0.22 * uw;`);
  };
  const terrain = new THREE.Mesh(geo, mat);
  terrain.receiveShadow = true;
  group.add(terrain);

  // Trees, palms, rocks, beach details and the lighthouse live in Scenery.js.
  addSeagrass(group);
  addReef(group);
  addBuoys(group);
  return group;
}

// small deterministic RNG so the island looks the same every load
function rng(seed) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

/** Shared clock for the swaying seagrass (same clock as the caustics). */
const seaSway = (mat, strength) => {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = causticUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 ipS = vec3(instanceMatrix[3]);
        float bendS = position.y * position.y;
        transformed.x += sin(uTime * 0.9 + ipS.x * 0.4 + ipS.z * 0.25) * ${strength.toFixed(3)} * bendS;
        transformed.z += cos(uTime * 0.7 + ipS.x * 0.2 - ipS.z * 0.35) * ${(strength * 0.7).toFixed(3)} * bendS;`);
  };
};

/** Meadows of swaying seagrass in the clear shallows: one instanced draw. */
function addSeagrass(group) {
  const rand = rng(515);
  // a clump = 7 ribbon blades, dark at the root, sunlit olive at the tip
  const pos = [], col = [];
  const root = new THREE.Color('#2f5a37'), tip = new THREE.Color('#7fa65a');
  for (let b = 0; b < 7; b++) {
    const a = rand() * Math.PI * 2, r = rand() * 0.12, h = 0.55 + rand() * 0.45, w = 0.035;
    const ox = Math.cos(a) * r, oz = Math.sin(a) * r, ca = Math.cos(a + 1.57), sa = Math.sin(a + 1.57);
    const lean = (rand() - 0.5) * 0.25;
    const segs = 4;
    for (let s = 0; s < segs; s++) {
      const y0 = (s / segs) * h, y1 = ((s + 1) / segs) * h;
      const w0 = w * (1 - s / segs * 0.6), w1 = w * (1 - (s + 1) / segs * 0.6);
      const l0 = lean * (s / segs) ** 2, l1 = lean * ((s + 1) / segs) ** 2;
      const A = [ox - ca * w0 + l0, y0, oz - sa * w0], B = [ox + ca * w0 + l0, y0, oz + sa * w0];
      const C = [ox + ca * w1 + l1, y1, oz + sa * w1], D = [ox - ca * w1 + l1, y1, oz - sa * w1];
      pos.push(...A, ...B, ...C, ...A, ...C, ...D);
      const c0 = root.clone().lerp(tip, s / segs), c1 = root.clone().lerp(tip, (s + 1) / segs);
      for (const cc of [c0, c0, c1, c0, c1, c1]) col.push(cc.r, cc.g, cc.b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  seaSway(mat, 0.09);

  const COUNT = 1400;
  const mesh = new THREE.InstancedMesh(geo, mat, COUNT);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
  const Y = new THREE.Vector3(0, 1, 0);
  let n = 0;
  for (let patch = 0; patch < 400 && n < COUNT; patch++) {
    const a = rand() * Math.PI * 2, r = 30 + rand() * 32;
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r;
    const hc = heightAt(cx, cz);
    if (hc > -0.7 || hc < -2.2 || inDockZone(cx, cz, 3)) continue;
    if (Math.hypot(cx - REEF.x, cz - REEF.z) < REEF.r) continue;
    const size = 1.5 + rand() * 3;
    for (let k = 0; k < 14 && n < COUNT; k++) {
      const x = cx + (rand() - 0.5) * size * 2, z = cz + (rand() - 0.5) * size * 2, h = heightAt(x, z);
      if (h > -0.6 || h < -2.4 || inDockZone(x, z, 2)) continue;
      const maxS = (-h - 0.25) / 1.0; // tallest blade is 1 m: keep tips 25 cm under the surface
      const k2 = Math.min(0.7 + rand() * 0.6, maxS);
      if (k2 < 0.3) continue;
      p.set(x, h - 0.03, z);
      q.setFromAxisAngle(Y, rand() * Math.PI * 2);
      s.set(1, k2, 1);
      mesh.setMatrixAt(n, m4.compose(p, q, s));
      mesh.setColorAt(n, c.setHSL(0.24 + (rand() - 0.5) * 0.06, 0.5, 0.85 + rand() * 0.2));
      n++;
    }
  }
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.userData.noShadow = true; // thin blades under water: no shadow cost
  group.add(mesh);
}

/** A little staghorn coral: a trunk with forking, upturned branches (merged, unit height). */
function staghornGeo(rand) {
  const parts = [];
  const add = (from, dir, len, r, depth) => {
    const g = new THREE.CylinderGeometry(r * 0.7, r, len, 5).translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
    g.translate(from.x, from.y, from.z);
    parts.push(g.index ? g.toNonIndexed() : g);
    if (depth <= 0) {
      const tip = new THREE.SphereGeometry(r * 0.8, 5, 4).translate(from.x + dir.x * len, from.y + dir.y * len, from.z + dir.z * len);
      parts.push(tip.toNonIndexed());
      return;
    }
    const end = from.clone().addScaledVector(dir, len);
    for (let k = 0; k < 2; k++) {
      const d2 = dir.clone().add(new THREE.Vector3((rand() - 0.5) * 1.3, 0.25, (rand() - 0.5) * 1.3)).normalize();
      add(end, d2, len * 0.75, r * 0.75, depth - 1);
    }
  };
  add(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 0.35, 0.07, 2);
  for (const g of parts) { g.deleteAttribute('uv'); }
  // merge by hand (attributes match: position + normal)
  let total = 0; for (const g of parts) total += g.attributes.position.count;
  const P = new Float32Array(total * 3), N = new Float32Array(total * 3);
  let o = 0;
  for (const g of parts) { P.set(g.attributes.position.array, o * 3); N.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  out.computeBoundingBox();
  const top = out.boundingBox.max.y;
  out.scale(1 / top, 1 / top, 1 / top); // unit height, so `tall` = 1
  return out;
}

/** Anemone: a soft dome with a ring of stubby tentacles (unit-ish height). */
function anemoneGeo() {
  const parts = [new THREE.SphereGeometry(0.22, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed()];
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2, ring = k % 2 ? 0.17 : 0.1;
    const t = new THREE.CylinderGeometry(0.012, 0.03, 0.22, 4).translate(0, 0.11, 0);
    t.rotateZ(0.5 * (k % 2 ? 1 : 0.6)); t.rotateY(a);
    t.translate(Math.cos(a) * ring, 0.12, -Math.sin(a) * ring);
    parts.push(t.toNonIndexed());
  }
  let total = 0; for (const g of parts) total += g.attributes.position.count;
  const P = new Float32Array(total * 3), N = new Float32Array(total * 3);
  let o = 0;
  for (const g of parts) { P.set(g.attributes.position.array, o * 3); N.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  return out;
}

/** Coral garden on the reef shelf: instanced, so hundreds of pieces cost little. */
function addReef(group) {
  const rand = rng(2024);
  const palette = ['#ff7f6e', '#ffb14a', '#f45d9a', '#b56cf0', '#4fd1c5', '#ffd85a', '#ff9ec2', '#7fe08a'].map((c) => new THREE.Color(c));
  const kinds = [
    // tall = height of the shape at scale 1, used to keep every piece under the surface
    { geo: new THREE.SphereGeometry(0.5, 12, 8).scale(1, 0.55, 1), tall: 0.28, count: 70, size: [0.4, 1.1] },          // brain coral
    { geo: new THREE.CylinderGeometry(0.06, 0.1, 1, 6).translate(0, 0.5, 0), tall: 1, count: 220, size: [0.5, 1.4] }, // branching stalks
    { geo: new THREE.ConeGeometry(0.35, 0.9, 8, 1, true).translate(0, 0.45, 0), tall: 0.9, count: 60, size: [0.5, 1.2] }, // tube sponges
    { geo: new THREE.CircleGeometry(0.6, 12, 0, Math.PI), tall: 0.6, count: 50, size: [0.6, 1.3] },                   // sea fans
    { geo: staghornGeo(rand), tall: 1, count: 70, size: [0.5, 1.0] },                                                 // staghorn thickets
    { geo: anemoneGeo(), tall: 0.36, count: 60, size: [0.6, 1.2], pastel: true },                                     // anemones
  ];
  const pastel = ['#ffd1e8', '#c9f2e6', '#ffe6b0', '#e2d4ff'].map((c) => new THREE.Color(c));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  for (const k of kinds) {
    const doubleSided = k.geo.type === 'CircleGeometry' || k.geo.type === 'ConeGeometry';
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.7, side: doubleSided ? THREE.DoubleSide : THREE.FrontSide });
    const mesh = new THREE.InstancedMesh(k.geo, mat, k.count);
    for (let i = 0; i < k.count; i++) {
      let x, z, h;
      for (let tries = 0; tries < 30; tries++) {
        const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * REEF.r * 0.85;
        x = REEF.x + Math.cos(a) * r; z = REEF.z + Math.sin(a) * r; h = heightAt(x, z);
        if (h > -2.2 && h < -0.6) break;
      }
      const s = k.size[0] + rand() * (k.size[1] - k.size[0]);
      p.set(x, h - 0.05, z);
      e.set((rand() - 0.5) * 0.5, rand() * Math.PI * 2, (rand() - 0.5) * 0.5);
      q.setFromEuler(e);
      const maxY = Math.max(0.15, (-h - 0.3) / k.tall); // top stays 30 cm under the water
      sc.set(s, Math.min(s * (0.7 + rand() * 0.6), maxY), s);
      m4.compose(p, q, sc);
      mesh.setMatrixAt(i, m4);
      mesh.setColorAt(i, (k.pastel ? pastel[Math.floor(rand() * pastel.length)] : palette[Math.floor(rand() * palette.length)]));
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
  }
}

/** Buoy positions, for the boat to bump into. */
export const BUOYS = [];

/** Marker buoys around the cove mouth and the reef, so they're easy to find. */
function addBuoys(group) {
  const red = new THREE.MeshStandardMaterial({ color: '#e5483d', roughness: 0.5 });
  const white = new THREE.MeshStandardMaterial({ color: '#f5f2ea', roughness: 0.5 });
  const make = (x, z) => {
    const b = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 0.5, 12), red);
    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.14, 12), white);
    stripe.position.y = 0.1;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6), white);
    mast.position.y = 0.75;
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), red);
    top.position.y = 1.35;
    b.add(base, stripe, mast, top);
    b.position.set(x, 0.05, z);
    b.userData.buoy = true;
    group.add(b);
    BUOYS.push({ x, z });
  };
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    make(REEF.x + Math.cos(a) * (REEF.r + 2), REEF.z + Math.sin(a) * (REEF.r + 2));
  }
  // two buoys either side of the cove mouth (west side)
  make(COVE.x - COVE.r - 2, COVE.z - 7);
  make(COVE.x - COVE.r - 2, COVE.z + 7);
}
