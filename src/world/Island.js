import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SimplexNoise } from 'three/examples/jsm/math/SimplexNoise.js';
import { heightAt, WORLD_HALF, REEF, COVE, VILLAGE } from './terrain.js';
import { HOUSE } from './houseSpot.js';
import { waveSample } from './waves.js';
import { Quality } from '../render/Quality.js';
import { MASK_HALF, createTerrainMaterial, coralMaterial, addCaustics, causticUniforms } from './terrainMaterial.js';
import LAYOUT from '../data/sceneryLayout.json' with { type: 'json' };

/** Shared clock for everything that moves under water; World updates it. */
export { causticUniforms };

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

const ss = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;

// small deterministic RNG so the island looks the same every load
function rng(seed) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

/** Share of the small sea-floor details shown at each foliage setting. */
const DETAIL = { low: 0.3, medium: 0.7, high: 1, ultra: 1 };

export function createIsland() {
  const group = new THREE.Group();
  const meadows = planSeagrass();

  const mat = createTerrainMaterial(bakeMask(meadows), {
    lawns: [{ x: VILLAGE.x, z: VILLAGE.z, r: VILLAGE.r * 0.85 }, { x: HOUSE.x, z: HOUSE.z, r: 7.5 }],
    reefs: [REEF],
  });
  const terrain = new THREE.Mesh(groundGeometry(), mat);
  terrain.name = 'ground';
  terrain.receiveShadow = true;
  terrain.renderOrder = 1; // after the other solid things: ground hidden behind trees, grass and houses is never shaded
  group.add(terrain); // stays the first child: main.js switches its shadow casting off

  // Trees, palms, big rocks, beach details and the lighthouse live in Scenery.js.
  const scattered = [];
  addSeagrass(group, meadows, scattered);
  addPebbles(group, scattered);
  addReef(group, scattered);
  addBuoys(group);

  Quality.on('foliage', (v) => {
    const k = DETAIL[v] ?? 0.6;
    for (const m of scattered) m.count = Math.max(1, Math.round(m.userData.full * lerp(k, 1, m.userData.keep)));
  });
  return group;
}

// ------------------------------------------------------------------------------------- the ground
/** Grid lines along one axis: under a metre apart from `a` to `b`, wide out on the flat sea bed. */
function gridLines(a, b) {
  const out = [], fine = 280 / 300, wide = 4;
  const n0 = Math.ceil((a + WORLD_HALF) / wide), n1 = Math.ceil((b - a) / fine), n2 = Math.ceil((WORLD_HALF - b) / wide);
  for (let i = 0; i < n0; i++) out.push(lerp(-WORLD_HALF, a, i / n0));
  for (let i = 0; i < n1; i++) out.push(lerp(a, b, i / n1));
  for (let i = 0; i <= n2; i++) out.push(lerp(b, WORLD_HALF, i / n2));
  return out;
}

function groundGeometry() {
  const xs = gridLines(-76, REEF.x + REEF.r + 2), zs = gridLines(-76, 76);
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3), nrm = new Float32Array(nx * nz * 3);
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  const E = 0.35; // half the span the slope is measured over
  let o = 0, t = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++, o += 3) {
      const x = xs[i], z = zs[j];
      const dx = (heightAt(x - E, z) - heightAt(x + E, z)) / (2 * E), dz = (heightAt(x, z - E) - heightAt(x, z + E)) / (2 * E);
      const l = 1 / Math.hypot(dx, 1, dz);
      pos[o] = x; pos[o + 1] = heightAt(x, z); pos[o + 2] = z;
      nrm[o] = dx * l; nrm[o + 1] = l; nrm[o + 2] = dz * l;
      if (i < nx - 1 && j < nz - 1) {
        const a = j * nx + i, b = a + nx;
        idx[t++] = a; idx[t++] = b; idx[t++] = a + 1;
        idx[t++] = b; idx[t++] = b + 1; idx[t++] = a + 1;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/** Every rock in the layout: { x, z, r }. */
const ROCK_KINDS = new Set(['rock', 'boulder', 'cliff']);
const layoutRocks = () => LAYOUT.placed.filter((p) => ROCK_KINDS.has(p.kind));

/** Where each kind of ground cover is: R under trees, G around rocks, B sea grass, A paths. */
function bakeMask(meadows) {
  const S = 384, data = new Uint8Array(S * S * 4), cell = (MASK_HALF * 2) / S;
  const toPx = (v) => (v + MASK_HALF) / cell - 0.5;
  const dab = (ch, x, z, inner, outer, k = 1) => {
    const cx = toPx(x), cz = toPx(z), R = outer / cell;
    for (let j = Math.max(0, Math.ceil(cz - R)); j <= Math.min(S - 1, cz + R); j++) {
      for (let i = Math.max(0, Math.ceil(cx - R)); i <= Math.min(S - 1, cx + R); i++) {
        const v = ss(-Math.hypot(i - cx, j - cz) * cell, -outer, -inner) * k * 255, o = (j * S + i) * 4 + ch;
        data[o] = ch === 1 ? Math.max(data[o], v) : data[o] + (255 - data[o]) * (v / 255); // canopies add up
      }
    }
  };
  const canopy = { broadleaf: 3.4, pine: 3.0, blossom: 2.6, palm: 1.5 };
  for (const t of LAYOUT.trees) {
    const r = (canopy[t.kind] ?? 2.5) * t.s;
    dab(0, t.x, t.z, r * 0.25, r * 1.25, t.kind === 'palm' ? 0.45 : 0.85);
  }
  for (const r of layoutRocks()) dab(1, r.x, r.z, r.r * 0.6, r.r * 1.5 + 0.35);
  for (const m of meadows) for (const p of m.plants) dab(2, p.x, p.z, 0.1, 0.65, 0.5);
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      const d = pathDist((i + 0.5) * cell - MASK_HALF, (j + 0.5) * cell - MASK_HALF);
      if (d < 2) data[(j * S + i) * 4 + 3] = 255 * ss(-d, -1.7, -0.35);
    }
  }
  const t = new THREE.DataTexture(data, S, S);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// ------------------------------------------------------------------------------------- helpers
/** Merge parts that carry the same attributes; uv and any flat per-face vertices are dropped. */
function join(parts) {
  const g = mergeGeometries(parts.map((p) => {
    if (p.attributes.uv) p.deleteAttribute('uv');
    return p.index ? p : mergeVertices(p);
  }));
  for (const p of parts) p.dispose();
  return g;
}

/** Set one float per vertex from its position: fn(x, y, z) -> value. */
function paint(geo, name, fn) {
  const p = geo.attributes.position, a = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) a[i] = fn(p.getX(i), p.getY(i), p.getZ(i));
  geo.setAttribute(name, new THREE.BufferAttribute(a, 1));
  return geo;
}

/** A sphere with shared vertices, pushed in and out by noise. */
function lumpy(radius, detail, noise, freq, amount, squash = 1) {
  const g0 = new THREE.IcosahedronGeometry(radius, detail);
  g0.deleteAttribute('uv'); g0.deleteAttribute('normal');
  const g = mergeVertices(g0), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), f = freq / radius;
    const k = 1 + noise.noise3d(x * f, y * f, z * f) * amount + noise.noise3d(x * f * 2.3 + 9, y * f * 2.3, z * f * 2.3) * amount * 0.4;
    p.setXYZ(i, x * k, y * k * squash, z * k);
  }
  g.computeVertexNormals();
  return g;
}

/** A tube that follows points [x, y, z, radius]; aTip runs from t0 to t1 along it. */
function tube(points, sides, t0, t1, cap = true) {
  const n = points.length, pos = [], tip = [], idx = [];
  const a = new THREE.Vector3(), dir = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3(), ref = new THREE.Vector3(0.3, 0.1, 1).normalize();
  for (let i = 0; i < n; i++) {
    const p = points[i], q = points[Math.max(0, i - 1)], r = points[Math.min(n - 1, i + 1)];
    dir.set(r[0] - q[0], r[1] - q[1], r[2] - q[2]).normalize();
    u.crossVectors(dir, ref).normalize(); v.crossVectors(dir, u);
    for (let k = 0; k < sides; k++) {
      const w = (k / sides) * Math.PI * 2;
      a.set(p[0], p[1], p[2]).addScaledVector(u, Math.cos(w) * p[3]).addScaledVector(v, Math.sin(w) * p[3]);
      pos.push(a.x, a.y, a.z); tip.push(lerp(t0, t1, i / (n - 1)));
      if (i < n - 1) {
        const c = i * sides + k, d = i * sides + ((k + 1) % sides);
        idx.push(c, d, c + sides, d, d + sides, c + sides);
      }
    }
  }
  if (cap) { // a rounded end
    const p = points[n - 1], o = (n - 1) * sides;
    pos.push(p[0] + dir.x * p[3] * 0.9, p[1] + dir.y * p[3] * 0.9, p[2] + dir.z * p[3] * 0.9); tip.push(t1);
    for (let k = 0; k < sides; k++) idx.push(o + k, o + ((k + 1) % sides), n * sides);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

/**
 * Instanced scatter split by direction from the island's centre, so the part behind the camera is
 * skipped. items: { x, y, z, sx, sy, sz, rx, ry, rz, color }, already in random order, so a lower
 * detail setting simply draws fewer of them. geos are used in turn, one per slice.
 * keep: 0..1, how far the detail setting is ignored.
 */
function scatter(group, items, geos, mat, { slices = 6, keep = 0, shadow = false, name = '' } = {}) {
  const bins = Array.from({ length: slices }, () => []), out = [];
  for (const it of items) bins[Math.floor((Math.atan2(it.z, it.x) / (Math.PI * 2) + 0.5) * slices) % slices].push(it);
  bins.forEach((list, b) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geos[b % geos.length], mat, list.length);
    list.forEach((it, i) => {
      _q.setFromEuler(_e.set(it.rx || 0, it.ry || 0, it.rz || 0));
      mesh.setMatrixAt(i, _m.compose(_p.set(it.x, it.y, it.z), _q, _s.set(it.sx, it.sy, it.sz)));
      mesh.setColorAt(i, it.color);
    });
    mesh.computeBoundingSphere(); // with every instance, whatever the detail setting shows
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.userData.full = list.length;
    mesh.userData.keep = keep;
    mesh.userData.noReflect = true; // under water or tiny: never seen in the mirror image
    if (!shadow) mesh.userData.noShadow = true;
    group.add(mesh);
    out.push(mesh);
  });
  return out;
}

function shuffle(list, rand) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1)), t = list[i];
    list[i] = list[j]; list[j] = t;
  }
  return list;
}

// ------------------------------------------------------------------------------------- sea grass
/** Choose the sea grass meadows: thick in the middle, thinning out to single plants at the edge. */
function planSeagrass() {
  const rand = rng(515), meadows = [];
  let total = 0;
  for (let tries = 0; tries < 900 && total < 2300; tries++) {
    const a = rand() * Math.PI * 2, r = 28 + rand() * 34;
    const cx = Math.cos(a) * r, cz = Math.sin(a) * r, hc = heightAt(cx, cz);
    if (hc > -0.75 || hc < -2.4 || inDockZone(cx, cz, 3)) continue;
    const R = 1.4 + rand() * 2.6, want = Math.round(R * R * 5.5), stretch = 0.6 + rand() * 0.8, turn = rand() * Math.PI;
    const plants = [];
    for (let k = 0; k < want; k++) {
      const pa = rand() * Math.PI * 2, pr = R * Math.pow(rand(), 0.62) * (1 + Math.sin(pa * 3 + turn) * 0.2);
      const lx = Math.cos(pa) * pr * stretch, lz = Math.sin(pa) * pr;
      const x = cx + lx * Math.cos(turn) - lz * Math.sin(turn), z = cz + lx * Math.sin(turn) + lz * Math.cos(turn), h = heightAt(x, z);
      if (h > -0.6 || h < -2.7 || inDockZone(x, z, 2)) continue;
      // the tallest blade is 1 m at scale 1: keep the tips 25 cm under the surface
      const tall = Math.min((0.42 + rand() * 0.4) * (1 - 0.35 * pr / R), -h - 0.25);
      if (tall < 0.2) continue;
      plants.push({ x, y: h - 0.02, z, sx: 0.8 + rand() * 0.5, sy: tall, sz: 0.8 + rand() * 0.5, ry: rand() * Math.PI * 2 });
    }
    if (plants.length) { meadows.push({ x: cx, z: cz, plants }); total += plants.length; }
  }
  return meadows;
}

/** One plant: long flat ribbons that rise and bow over. Colour runs from shaded root to browned tip. */
function seagrassGeo(seed) {
  const rand = rng(seed), pos = [], nrm = [], col = [], idx = [];
  const root = new THREE.Color('#1d2a14'), mid = new THREE.Color('#4a6a26'), tip = new THREE.Color('#7d7a42');
  const c = new THREE.Color(), n = new THREE.Vector3(), segs = 4;
  for (let b = 0; b < 15; b++) {
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * 0.21, h = 0.5 + rand() * 0.5, w = 0.008 + rand() * 0.005;
    const ox = Math.cos(a) * r, oz = Math.sin(a) * r, la = a + (rand() - 0.5) * 2, lean = 0.12 + rand() * 0.3;
    const lx = Math.cos(la), lz = Math.sin(la), tw = la + 1.2 + rand() * 0.8;
    const shade = 0.75 + rand() * 0.5, brown = rand();
    for (let s = 0; s <= segs; s++) {
      const t = s / segs, bow = lean * t * t, y = h * t * (1 - lean * 0.4 * t);
      const hw = w * (s === segs ? 0.35 : 1 - t * 0.2), wa = tw + t * 0.7, i = pos.length / 3;
      if (t < 0.5) c.copy(root).lerp(mid, t * 2); else c.copy(mid).lerp(tip, (t - 0.5) * 2 * brown);
      n.set(-Math.sin(wa) * 0.5 + lx * 0.2, 0.8, Math.cos(wa) * 0.5 + lz * 0.2).normalize();
      for (const k of [-1, 1]) {
        pos.push(ox + lx * bow + Math.cos(wa) * hw * k, y, oz + lz * bow + Math.sin(wa) * hw * k);
        nrm.push(n.x, n.y, n.z);
        col.push(c.r * shade, c.g * shade, c.b * shade);
      }
      if (s < segs) idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

/** Slow surge of the swell: everything soft leans the same way, a little later further along. */
const seaSway = (mat, strength) => {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = causticUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 ip = instanceMatrix[3].xyz;
          vec3 sq = vec3(dot(instanceMatrix[0], instanceMatrix[0]), dot(instanceMatrix[1], instanceMatrix[1]), dot(instanceMatrix[2], instanceMatrix[2]));
          float ph = ip.x * 0.35 + ip.z * 0.22;
          vec2 surge = vec2(0.86, 0.51) * (sin(uTime * 0.8 - ph) + 0.35 * sin(uTime * 1.7 - ph * 1.6 + 1.0));
          surge += vec2(sin(uTime * 1.3 + ip.z * 2.1 + position.x * 9.0), cos(uTime * 1.1 + ip.x * 1.7)) * 0.22;
          surge *= ${strength.toFixed(3)} * position.y * position.y * sqrt(sq.y);
          transformed += transpose(mat3(instanceMatrix)) * vec3(surge.x, 0.0, surge.y) / sq; // world push, in the plant's own axes
        }`);
  };
  mat.customProgramCacheKey = () => `sway${strength}`;
  return mat;
};

function addSeagrass(group, meadows, scattered) {
  const rand = rng(99), items = [];
  for (const m of meadows) {
    for (const p of m.plants) {
      const v = 0.75 + rand() * 0.45;
      p.color = new THREE.Color(v * (0.92 + rand() * 0.25), v, v * (0.8 + rand() * 0.2));
      items.push(p);
    }
  }
  const mat = addCaustics(seaSway(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }), 0.22));
  scattered.push(...scatter(group, shuffle(items, rand), [seagrassGeo(11), seagrassGeo(29)], mat, { slices: 8, name: 'seagrass' }));
}

// ------------------------------------------------------------------------------------- pebbles
/** Water-worn stones: drifts along the tide line, gravel around the rocks, cobbles on the sea bed. */
function addPebbles(group, scattered) {
  const rand = rng(8181), noise = new SimplexNoise({ random: rng(31) }), items = [];
  const tones = ['#8d877c', '#a39a8b', '#6f6b66', '#b5a78f', '#7d7268', '#c6bfb1', '#5d5a58'].map((c) => new THREE.Color(c));
  const film = new THREE.Color().setRGB(0.85, 0.95, 0.75);
  const put = (x, z, size) => {
    const h = heightAt(x, z);
    if (h < -2.6 || h > 1.5 || pathDist(x, z) < 1.4 || (inDockZone(x, z) && h > 0.4)) return;
    const flat = 0.45 + rand() * 0.35, long = 0.8 + rand() * 0.6;
    const c = tones[Math.floor(rand() * tones.length)].clone().multiplyScalar(0.75 + rand() * 0.4);
    if (h < 0.12) c.multiplyScalar(0.62);  // wet stones are darker
    if (h < -0.3) c.multiply(film);        // a thin film of algae
    items.push({
      x, y: h + size * flat * (0.1 + rand() * 0.25), z, sx: size * long, sy: size * flat, sz: size,
      rx: (rand() - 0.5) * 0.5, ry: rand() * Math.PI * 2, rz: (rand() - 0.5) * 0.5, color: c,
    });
  };
  // gravel gathers around the rocks
  for (const r of layoutRocks()) {
    const n = 4 + Math.floor(rand() * 8);
    for (let k = 0; k < n; k++) {
      const a = rand() * Math.PI * 2, d = r.r * (0.8 + rand() * 0.9) + rand() * 0.5;
      put(r.x + Math.cos(a) * d, r.z + Math.sin(a) * d, 0.025 + Math.pow(rand(), 3) * 0.14);
    }
  }
  // drifts near the waterline: walk out from the middle until the beach drops to the chosen height
  for (let k = 0; k < 130; k++) {
    const a = rand() * Math.PI * 2, want = -0.25 + rand() * 0.75, dx = Math.cos(a), dz = Math.sin(a);
    if (noise.noise(dx * 2.2, dz * 2.2) < -0.25) continue; // some beaches stay clean sand
    let d = 20;
    while (d < 75 && heightAt(dx * d, dz * d) > want) d += 0.25;
    const n = 4 + Math.floor(rand() * 14);
    for (let i = 0; i < n; i++) {
      const along = (rand() + rand() - 1) * 2.2, out = (rand() + rand() - 1) * 0.45;
      put(dx * (d + out) - dz * along, dz * (d + out) + dx * along, 0.012 + Math.pow(rand(), 2.5) * 0.06);
    }
  }
  // cobbles on the sea bed
  for (let k = 0; k < 70; k++) {
    const a = rand() * Math.PI * 2, r = 30 + rand() * 30, cx = Math.cos(a) * r, cz = Math.sin(a) * r, hc = heightAt(cx, cz);
    if (hc > -0.5 || hc < -2.5) continue;
    const n = 3 + Math.floor(rand() * 10);
    for (let i = 0; i < n; i++) put(cx + (rand() + rand() - 1) * 1.6, cz + (rand() + rand() - 1) * 1.6, 0.03 + Math.pow(rand(), 2) * 0.16);
  }
  const geos = [0, 1, 2].map((v) => lumpy(1, 2, new SimplexNoise({ random: rng(60 + v) }), 0.8, 0.3));
  const mat = addCaustics(new THREE.MeshStandardMaterial({ roughness: 0.75 }));
  scattered.push(...scatter(group, shuffle(items, rand), geos, mat, { slices: 6, name: 'pebbles' }));
}

// ------------------------------------------------------------------------------------- the reef
/** Brain coral: a heavy rounded boulder; the ridges come from the skin shader. */
const brainGeo = (noise) => paint(lumpy(0.5, 5, noise, 1.1, 0.14, 0.78).translate(0, 0.16, 0), 'aTip', (x, y) => ss(y, -0.1, 0.45) * 0.5);

/** Lobed coral: a hill of melted-together knobs. */
function lobedGeo(noise, rand) {
  const parts = [];
  for (let k = 0; k < 8; k++) {
    const a = k * 2.4, r = 0.125 * Math.sqrt(k), s = 0.24 - k * 0.008 + rand() * 0.05;
    parts.push(lumpy(s, 2, noise, 1.2, 0.2, 1.1).translate(Math.cos(a) * r, 0.34 - k * 0.026, Math.sin(a) * r));
  }
  return paint(join(parts), 'aTip', (x, y) => ss(y, 0, 0.6) * 0.6);
}

/** Staghorn thicket: many curved branches leaning outwards, forking, with pale growing tips. */
function staghornGeo(rand) {
  const parts = [];
  const grow = (x, y, z, az, lean, len, rad, depth, t) => {
    const pts = [], segs = depth ? 3 : 2;
    for (let i = 0; i <= segs; i++) {
      pts.push([x, y, z, rad * (1 - (0.3 * i) / segs)]);
      if (i === segs) break;
      lean *= 0.86; az += (rand() - 0.5) * 0.5;
      x += Math.cos(az) * Math.sin(lean) * len / segs; y += Math.cos(lean) * len / segs; z += Math.sin(az) * Math.sin(lean) * len / segs;
    }
    const t1 = depth ? t + 0.3 : 1, forks = depth ? (rand() < 0.45 ? 3 : 2) : 0;
    parts.push(tube(pts, depth > 1 ? 5 : 4, t, t1, !depth));
    for (let k = 0; k < forks; k++) grow(x, y, z, az + (rand() - 0.5) * 2.6, 0.25 + rand() * 0.75, len * (0.6 + rand() * 0.25), rad * 0.72, depth - 1, t1);
  };
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2 + rand();
    grow(Math.cos(a) * 0.09, -0.04, Math.sin(a) * 0.09, a, 0.35 + rand() * 0.75, 0.34, 0.032, 2, 0.1);
  }
  return join(parts);
}

/** Table coral: a short stalk under a wide, slightly dished plate with a ragged rim. */
function tableGeo(noise) {
  const rings = [[0.07, -0.05], [0.08, 0.1], [0.14, 0.2], [0.42, 0.3], [0.56, 0.35], [0.57, 0.375], [0.5, 0.375], [0.36, 0.35], [0.2, 0.335], [0.001, 0.33]];
  const N = 30, pos = [], tip = [], idx = [];
  rings.forEach(([r, y], j) => {
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, cx = Math.cos(a), cz = Math.sin(a);
      const ragged = 1 + (r > 0.3 ? noise.noise(cx * 2 + 5, cz * 2) * 0.16 + noise.noise(cx * 7, cz * 7) * 0.06 : 0);
      const bump = j > 5 ? noise.noise(cx * r * 14, cz * r * 14) * 0.014 : 0;
      pos.push(cx * r * ragged, y + bump + noise.noise(cx * 1.3, cz * 1.3) * 0.05 * r, cz * r * ragged);
      tip.push(j < 3 ? 0.05 : j < 4 ? 0.15 : r > 0.48 ? 0.95 : 0.4);
      if (!j) continue;
      const a0 = (j - 1) * N + i, a1 = (j - 1) * N + ((i + 1) % N), b0 = j * N + i, b1 = j * N + ((i + 1) % N);
      idx.push(a0, a1, b0, a1, b1, b0);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Tube sponges: a family of open chimneys of different heights, dark inside. */
function spongeGeo(rand) {
  const parts = [];
  for (let k = 0; k < 6; k++) {
    const a = k * 2.4, d = 0.05 + 0.028 * k, h = 0.95 - k * 0.12 + rand() * 0.1, r = 0.062 + rand() * 0.02;
    const x = Math.cos(a) * d, z = Math.sin(a) * d, lx = Math.cos(a) * 0.1 * h, lz = Math.sin(a) * 0.1 * h;
    const at = (t, rr) => [x + lx * t * t, h * t, z + lz * t * t, rr];
    parts.push(tube([at(-0.05, r * 0.7), at(0.2, r * 0.95), at(0.5, r), at(0.8, r * 1.12), at(0.97, r * 1.2), at(1, r * 1.1)], 10, 0.15, 0.75, false));
    parts.push(tube([at(1, r * 1.1), at(0.97, r * 0.85), at(0.6, r * 0.7)], 10, 0.3, -0.1, false));
  }
  return join(parts);
}

/** Sea fan: one flat, finely forked lattice. */
function fanGeo(rand) {
  const parts = [];
  const grow = (x, y, ang, len, rad, depth) => {
    const x1 = x + Math.sin(ang) * len, y1 = y + Math.cos(ang) * len;
    parts.push(tube([[x, y, x * x * 0.25, rad], [x1, y1, x1 * x1 * 0.25, rad * 0.8]], 3, 0.25 + y * 0.4, 0.25 + y1 * 0.4, false));
    if (!depth) return;
    const n = depth > 4 ? 3 : 2, spread = depth > 4 ? 0.5 : 0.36;
    for (let k = 0; k < n; k++) grow(x1, y1, ang * 0.94 + (k - (n - 1) / 2) * spread + (rand() - 0.5) * 0.16, len * (0.8 + rand() * 0.14), rad * 0.76, depth - 1);
  };
  grow(0, -0.04, 0, 0.17, 0.017, 6);
  return join(parts);
}

/** Finger coral: a clump of stubby, blunt fingers. */
function fingerGeo(rand) {
  const parts = [];
  for (let k = 0; k < 19; k++) {
    const a = k * 2.4, d = 0.075 * Math.sqrt(k), h = 0.42 - d * 0.55 + rand() * 0.14, r = 0.042 + rand() * 0.014, out = d * (0.5 + rand() * 0.4);
    const x = Math.cos(a) * d, z = Math.sin(a) * d, ox = Math.cos(a) * out, oz = Math.sin(a) * out;
    parts.push(tube([[x, -0.05, z, r], [x + ox * 0.3, h * 0.45, z + oz * 0.3, r * 1.05], [x + ox * 0.8, h * 0.88, z + oz * 0.8, r], [x + ox, h, z + oz, r * 0.7]], 7, 0.05, 1));
  }
  return join(parts);
}

/** Coral garden on the reef shelf: heads grow in clusters with lanes of sand between them. */
function addReef(group, scattered) {
  const rand = rng(2024), noise = new SimplexNoise({ random: rng(5) }), TWO = THREE.DoubleSide;
  const kinds = [
    { geo: brainGeo(noise), n: 80, size: [0.35, 1.5], skin: { ridges: 1, lumps: 0.15, scale: 1.9, bump: 0.02, tip: 0.15 }, tones: ['#8a8046', '#7a7d48', '#94794a', '#68704a'] },
    { geo: lobedGeo(noise, rand), n: 70, size: [0.5, 1.4], skin: { polyps: 0.7, lumps: 0.7, scale: 3.2, bump: 0.007, tip: 0.2 }, tones: ['#8f7b4a', '#7b6a58', '#86804e', '#8d6a5c'] },
    { geo: staghornGeo(rand), n: 110, size: [0.7, 1.5], skin: { polyps: 0.6, lumps: 0.5, scale: 5, bump: 0.004, tip: 0.5 }, tones: ['#9a7238', '#8a6234', '#7a6a4a', '#75708a'] },
    { geo: tableGeo(noise), n: 46, size: [0.8, 2.0], skin: { polyps: 1, lumps: 0.4, scale: 3.6, bump: 0.012, tip: 0.45, side: TWO }, tones: ['#7c6a44', '#6d6a4c', '#84704e'] },
    { geo: spongeGeo(rand), n: 40, size: [0.45, 0.95], skin: { polyps: 0.3, lumps: 1, scale: 3, bump: 0.01, tip: 0.12, side: TWO }, tones: ['#a8792a', '#84506a', '#9a5a30'] },
    { geo: fanGeo(rand), n: 55, size: [0.6, 1.3], skin: { lumps: 1, scale: 3, bump: 0.002, tip: 0.1, side: TWO }, tones: ['#7b4263', '#8a5a2c', '#6a3a58'], fan: true },
    { geo: fingerGeo(rand), n: 95, size: [0.6, 1.3], skin: { polyps: 0.8, lumps: 0.4, scale: 4.5, bump: 0.005, tip: 0.5 }, tones: ['#9c8450', '#8f7466', '#a08a4e', '#a3655a'] },
  ];
  const heads = [];
  for (let tries = 0; heads.length < 30 && tries < 600; tries++) {
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * REEF.r * 0.86, x = REEF.x + Math.cos(a) * r, z = REEF.z + Math.sin(a) * r;
    if (heads.every((h) => Math.hypot(h.x - x, h.z - z) > 3.2)) heads.push({ x, z, r: 0.9 + rand() * 1.5 });
  }
  for (const k of kinds) {
    k.geo.computeBoundingBox();
    const top = k.geo.boundingBox.max.y, items = [], tones = k.tones.map((c) => new THREE.Color(c));
    for (let i = 0; i < k.n; i++) {
      let x = 0, z = 0, h = 0, near = 1, ok = false;
      for (let t = 0; t < 30 && !ok; t++) {
        const c = heads[Math.floor(rand() * heads.length)], a = rand() * Math.PI * 2;
        near = Math.sqrt(rand());
        x = c.x + Math.cos(a) * c.r * near * 1.25; z = c.z + Math.sin(a) * c.r * near * 1.25; h = heightAt(x, z);
        ok = h > -2.6 && h < -0.65 && Math.hypot(x - REEF.x, z - REEF.z) < REEF.r * 0.95;
      }
      if (!ok) continue;
      // big ones in the middle of a head, and never closer than 30 cm to the surface
      const s = lerp(k.size[0], k.size[1], Math.pow(rand(), 1.6) * (1.15 - near * 0.5));
      const sy = Math.min(s * (0.85 + rand() * 0.35), Math.max(0.15, (-h - 0.3) / top));
      items.push({
        x, y: h - 0.03, z, sx: s, sy, sz: s,
        color: tones[Math.floor(rand() * tones.length)].clone().multiplyScalar(0.8 + rand() * 0.45),
        rx: (rand() - 0.5) * (k.fan ? 0.15 : 0.35), rz: (rand() - 0.5) * 0.3,
        ry: k.fan ? 0.9 + (rand() - 0.5) * 0.9 : rand() * Math.PI * 2, // fans face the current
      });
    }
    // a reef is worth seeing on any setting: even the lowest keeps about two thirds
    scattered.push(...scatter(group, items, [k.geo], coralMaterial(k.skin), { slices: 1, keep: 0.5, shadow: !k.fan, name: 'coral' }));
  }
}

// ------------------------------------------------------------------------------------- buoys
/** Buoy positions, for the boat to bump into. */
export const BUOYS = [];

/** A steel marker buoy: weathered red paint, white band, weed at the waterline, a ring to tie up to. */
function buoyGeo() {
  const red = '#a8281c', white = '#cfcbbf', steel = '#6a6a66', weed = '#39402a';
  const profile = [ // radius, height, colour
    [0.02, -0.5, weed], [0.3, -0.42, weed], [0.43, -0.15, weed], [0.45, -0.02, weed], [0.45, 0.04, red], [0.45, 0.12, red],
    [0.465, 0.13, steel], [0.465, 0.16, steel], [0.45, 0.17, red], [0.38, 0.3, red], [0.3, 0.46, red], [0.298, 0.465, white],
    [0.22, 0.66, white], [0.217, 0.665, red], [0.14, 0.86, red], [0.12, 0.89, steel], [0.05, 0.91, steel], [0.032, 0.95, steel],
    [0.032, 1.22, steel], [0.02, 1.24, steel],
  ];
  const c = new THREE.Color(), noise = new SimplexNoise({ random: rng(12) });
  const colour = (g, pick) => {
    const p = g.attributes.position, a = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), wear = 0.85 + noise.noise3d(p.getX(i) * 5, y * 4, p.getZ(i) * 5) * 0.2;
      c.set(pick(i)).multiplyScalar(wear * (y < 0.1 ? 0.75 : 1)).toArray(a, i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  };
  return join([
    colour(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 28), (i) => profile[i % profile.length][2]),
    colour(new THREE.TorusGeometry(0.07, 0.016, 6, 14).translate(0, 1.29, 0), () => steel),
    colour(new THREE.SphereGeometry(0.085, 12, 8).translate(0, 1.06, 0), () => red),
  ]);
}

/** Marker buoys around the cove mouth and the reef, so they're easy to find. They ride the swell. */
function addBuoys(group) {
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    BUOYS.push({ x: REEF.x + Math.cos(a) * (REEF.r + 2), z: REEF.z + Math.sin(a) * (REEF.r + 2) });
  }
  // two buoys either side of the cove mouth (west side)
  BUOYS.push({ x: COVE.x - COVE.r - 2, z: COVE.z - 7 }, { x: COVE.x - COVE.r - 2, z: COVE.z + 7 });

  const mesh = new THREE.InstancedMesh(buoyGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }), BUOYS.length);
  mesh.name = 'buoys';
  mesh.receiveShadow = true;
  const wave = {};
  let last = -1;
  const float = () => {
    const t = causticUniforms.uTime.value;
    if (t === last) return; // already moved this frame (the reflection draws them too)
    last = t;
    for (let i = 0; i < BUOYS.length; i++) {
      const b = BUOYS[i];
      waveSample(b.x, b.z, t, wave);
      _e.set(wave.gz * 1.4 + Math.sin(t * 0.9 + i) * 0.04, i * 2.1, -wave.gx * 1.4 + Math.cos(t * 0.7 + i * 2) * 0.04);
      mesh.setMatrixAt(i, _m.compose(_p.set(b.x, wave.h + 0.02, b.z), _q.setFromEuler(_e), _s.set(1, 1, 1)));
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  float();
  mesh.computeBoundingSphere();
  mesh.boundingSphere.radius += 1;
  mesh.onBeforeRender = float;
  group.add(mesh);
}
