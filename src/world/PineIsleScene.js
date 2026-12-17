import * as THREE from 'three';
import { PINE_ISLE, JETTY, PINE_PATH, pineHeightAt, pineLayout, rng } from './pineIsle.js';
import { createTerrainMaterial } from './terrainMaterial.js';
import { VegetationLOD } from './vegetationLOD.js';
import { surface, fitSurfaceUVs } from './surfaces.js';
import { mergeStatic } from '../render/staticBatch.js';
import { simplePlant } from './Scenery.js';

/**
 * What you see of Pine Isle (the ground itself and where things stand come from pineIsle.js):
 *   - the ground, in two levels of detail (a coarse one for the view from home)
 *   - pines and a few leafy trees through the same levels of detail as the home island's trees
 *     (vegetationLOD.js): from home they are the flat far pictures, a handful of draw calls.
 *     They can be chopped like the home trees (`trees`, with a hidden stump each; world/Forestry.js)
 *   - boulders, shore stones and fallen trunks, using the home island's rock models and material
 *   - the jetty on its stone footing
 *   - banks of mist lying on the water around the island, and a little thicker air near it
 * Grass and ferns are planted by Nature.js, the fish by Wildlife.js, the green water by Water.js.
 *
 * Cost at home: the coarse ground, the far tree pictures and the mist; everything small is hidden
 * further than DETAIL_RANGE away.
 * createPineIsle(scene, scenery, fog) -> { group, update(dt, t, cameraPos) }
 */
const C = PINE_ISLE;
const DETAIL_RANGE = 260;  // metres from the island's centre: closer than this, rocks, logs and the jetty are drawn
const MIST_NEAR = 34;      // a mist bank fades out as the camera comes this close, so you never see its edge
const FOG_MORE = 0.6;      // the air around the island is this much hazier (share of the view-distance fog)

const ss = THREE.MathUtils.smoothstep;

// ------------------------------------------------------------------------------------- the ground
/** Grid lines along one axis around `c`: about `fine` metres apart within `core`, `wide` apart out to `half`. */
function gridLines(c, core, half, fine, wide) {
  const out = [], seg = (a, b, step) => Math.max(1, Math.ceil((b - a) / step));
  const n0 = seg(-half, -core, wide), n1 = seg(-core, core, fine), n2 = seg(core, half, wide);
  for (let i = 0; i < n0; i++) out.push(c - half + (half - core) * (i / n0));
  for (let i = 0; i < n1; i++) out.push(c - core + 2 * core * (i / n1));
  for (let i = 0; i <= n2; i++) out.push(c + core + (half - core) * (i / n2));
  return out;
}

function groundGeometry(fine, wide, half) {
  const xs = gridLines(C.x, 64, half, fine, wide), zs = gridLines(C.z, 64, half, fine, wide);
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3), nrm = new Float32Array(nx * nz * 3);
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  const E = 0.35;
  let o = 0, t = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++, o += 3) {
      const x = xs[i], z = zs[j];
      const dx = (pineHeightAt(x - E, z) - pineHeightAt(x + E, z)) / (2 * E), dz = (pineHeightAt(x, z - E) - pineHeightAt(x, z + E)) / (2 * E);
      const l = 1 / Math.hypot(dx, 1, dz);
      pos[o] = x; pos[o + 1] = pineHeightAt(x, z); pos[o + 2] = z;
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
  geo.computeBoundingSphere();
  return geo;
}

const MASK_HALF = 64, MASK_RES = 256;
/** R = tree cover, G = around rocks, A = the path; over C +- MASK_HALF. */
function bakeMask(layout) {
  const S = MASK_RES, data = new Uint8Array(S * S * 4), cell = (MASK_HALF * 2) / S;
  const toPx = (v, c) => (v - c + MASK_HALF) / cell - 0.5;
  const dab = (ch, x, z, inner, outer, k = 1, add = true) => {
    const cx = toPx(x, C.x), cz = toPx(z, C.z), R = outer / cell;
    for (let j = Math.max(0, Math.ceil(cz - R)); j <= Math.min(S - 1, cz + R); j++) {
      for (let i = Math.max(0, Math.ceil(cx - R)); i <= Math.min(S - 1, cx + R); i++) {
        const v = ss(-Math.hypot(i - cx, j - cz) * cell, -outer, -inner) * k * 255, o = (j * S + i) * 4 + ch;
        data[o] = add ? data[o] + (255 - data[o]) * (v / 255) : Math.max(data[o], v);
      }
    }
  };
  for (const c of layout.canopy) dab(0, c.x, c.z, c.r * 0.25, c.r * 1.2, 0.8);
  for (const r of layout.rocks) { const s = Math.max(r.sx, r.sz); dab(1, r.x, r.z, s * 0.6, s * 1.5 + 0.35, 1, false); }
  // the path: dabs along each leg
  for (let i = 0; i + 1 < PINE_PATH.length; i++) {
    const [ax, az] = PINE_PATH[i], [bx, bz] = PINE_PATH[i + 1], n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.4);
    for (let k = 0; k <= n; k++) dab(3, ax + (bx - ax) * (k / n), az + (bz - az) * (k / n), 0.5, 1.5, 1, false);
  }
  const last = PINE_PATH[PINE_PATH.length - 1];
  dab(3, last[0], last[1], 1.5, 3.5, 0.8, false);
  const tex = new THREE.DataTexture(data, S, S);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ------------------------------------------------------------------------------------- the jetty
/** Weathered planks on two stringers, posts down to the stones, a bollard at each corner of the end. */
function buildJetty() {
  const root = new THREE.Group();
  root.name = 'pine jetty';
  const rand = rng(515);
  const plank = surface('wood', '#9a8f80', { name: 'pine jetty planks' });
  const timber = surface('wood', '#5f5547', { name: 'pine jetty posts' });
  const iron = new THREE.MeshStandardMaterial({ color: '#3b3a37', roughness: 0.6, metalness: 0.7 });
  const L = JETTY.length, W = JETTY.width, Y = JETTY.deckY;
  const box = (w, h, d, mat, x, y, z, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.rotation.set(0, ry, rz);
    root.add(m);
    return m;
  };
  // deck planks across the jetty, each a little different
  for (let z = 0.1; z < L - 0.05; z += 0.2) {
    const w = W + (rand() - 0.5) * 0.12;
    box(w, 0.045, 0.185, plank, (rand() - 0.5) * 0.06, Y - 0.022 + (rand() - 0.5) * 0.012, z + 0.09, (rand() - 0.5) * 0.02, (rand() - 0.5) * 0.012);
  }
  // stringers and posts
  for (const side of [-1, 1]) box(0.12, 0.2, L, timber, side * (W / 2 - 0.25), Y - 0.145, L / 2);
  const ground = (lx, lz) => { // ground under a local point
    const x = JETTY.x0 + JETTY.dir.x * lz + JETTY.dir.z * lx, z = JETTY.z0 + JETTY.dir.z * lz - JETTY.dir.x * lx;
    return pineHeightAt(x, z);
  };
  for (let z = 1.2; z <= L; z += 2.5) {
    for (const side of [-1, 1]) {
      const x = side * (W / 2 - 0.12), g = Math.min(ground(x, z), Y - 0.3) - 0.4, top = Y + (z > L - 2 ? 0.35 : 0.02);
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, top - g, 8), timber);
      p.position.set(x, (top + g) / 2, Math.min(z, L - 0.15));
      p.rotation.z = (rand() - 0.5) * 0.03;
      root.add(p);
    }
    box(W - 0.1, 0.12, 0.1, timber, 0, Y - 0.32, Math.min(z, L - 0.15)); // cross beam under the deck
  }
  // iron cleats to tie up to, on both sides near the end
  for (const side of [-1, 1]) {
    box(0.08, 0.06, 0.34, iron, side * (W / 2 - 0.12), Y + 0.03, L - 3);
    box(0.06, 0.05, 0.08, iron, side * (W / 2 - 0.12), Y + 0.06, L - 3.12);
    box(0.06, 0.05, 0.08, iron, side * (W / 2 - 0.12), Y + 0.06, L - 2.88);
  }
  for (const o of root.children) { o.castShadow = true; o.receiveShadow = true; }
  fitSurfaceUVs(root);
  mergeStatic(root);
  root.position.set(JETTY.x0, 0, JETTY.z0);
  root.rotation.y = JETTY.heading;
  return root;
}

// ------------------------------------------------------------------------------------- mist
/** A soft, ragged band of mist: bright in the middle, gone at every edge, thinnest at the bottom. */
function mistTexture() {
  const W = 256, H = 64, data = new Uint8Array(W * H * 4), rand = rng(77);
  const waves = Array.from({ length: 7 }, (_, i) => [1 + i * 1.7 + rand() * 2, rand() * 6.3, 0.5 / (1 + i)]);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const u = i / (W - 1), v = j / (H - 1);
    let n = 0;
    for (const [f, p, a] of waves) n += Math.sin(u * f * 6.283 + p + v * f * 1.3) * a;
    const side = ss(u, 0, 0.3) * ss(1 - u, 0, 0.3);
    const top = 0.55 + 0.25 * n;            // a ragged upper edge
    const k = side * ss(v, 0, 0.35) * ss(top - v, -0.05, 0.3);
    const o = (j * W + i) * 4;
    data[o] = data[o + 1] = data[o + 2] = 255;
    data[o + 3] = Math.round(255 * Math.max(0, Math.min(1, k)));
  }
  const t = new THREE.DataTexture(data, W, H);
  t.flipY = false;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

function buildMist(group) {
  const tex = mistTexture(), rand = rng(4242), banks = [];
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rand() * 0.5, r = 52 + rand() * 26;
    const mat = new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(0.86, 0.9, 0.92), transparent: true, depthWrite: false, opacity: 0, fog: true });
    const s = new THREE.Sprite(mat);
    const w = 46 + rand() * 40, h = w * (0.16 + rand() * 0.08);
    s.center.set(0.5, 0.0);
    s.scale.set(w, h, 1);
    s.position.set(C.x + Math.cos(a) * r, -0.3, C.z + Math.sin(a) * r);
    s.renderOrder = 5;
    s.userData.noReflect = true; s.userData.noShadow = true;
    s.raycast = () => {};
    banks.push({ s, base: 0.30 + rand() * 0.22, drift: rand() * 6.3, x: s.position.x, z: s.position.z });
    group.add(s);
  }
  return banks;
}

// ------------------------------------------------------------------------------------- everything
export function createPineIsle(scene, scenery, fog) {
  const group = new THREE.Group();
  group.name = 'pine isle';
  const layout = pineLayout();

  // ---- the ground
  const mat = createTerrainMaterial(bakeMask(layout), { style: 'pine', maskArea: { x: C.x, z: C.z, half: MASK_HALF } });
  const near = new THREE.Mesh(groundGeometry(0.8, 4, C.reach + 2), mat);
  const far = new THREE.Mesh(groundGeometry(3, 8, 84), mat);
  const ground = new THREE.LOD();
  ground.name = 'pine isle ground';
  for (const [m, d] of [[near, 0], [far, 190]]) { m.name = 'ground'; m.receiveShadow = true; m.renderOrder = 1; ground.addLevel(m, d); }
  // levels are picked by distance to the object's origin: put it at the island's centre
  ground.position.set(C.x, 0, C.z);
  for (const m of [near, far]) { m.position.set(-C.x, 0, -C.z); }
  group.add(ground);

  // ---- trees, rocks and logs
  const detail = new THREE.Group();
  detail.name = 'pine isle detail';
  const lod = new VegetationLOD(group);
  const tint = (c, k) => new THREE.Color(c[0] * k[0], c[1] * k[1], c[2] * k[2]);
  // every tree can be chopped like the home island's (world/Forestry.js): { id, kind, x, y, z, s, ry, mesh, index, stump }
  const lists = new Map(), trees = [];
  for (const t of layout.trees) {
    const name = `${t.kind}_${'abc'[t.variant]}`;
    if (!lists.has(name)) lists.set(name, []);
    const list = lists.get(name);
    trees.push({ id: t.id, kind: t.kind, x: t.x, y: t.y, z: t.z, s: t.s, ry: t.ry, mesh: name, index: list.length, stump: null });
    list.push({ x: t.x, y: t.y, z: t.z, s: t.s, ry: t.ry, color: tint(t.color, t.kind === 'pine' ? [0.86, 0.93, 0.9] : [0.95, 1, 0.92]) });
  }
  // without the tree models (failed download, tests) the home island's simple stand-ins, so every tree still has a mesh
  const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), shapes = {};
  const plant = (name, kind, items) => lod.addPlant('tree', name, items)
    ?? lod.add({ name: `pine isle ${name}`, items, near: shapes[kind] ||= simplePlant(kind), mid: shapes[kind], range: lod.ranges.rock, materials: { near: plain, mid: plain }, radius: 8 });
  const sets = new Map([...lists].map(([name, items]) => [name, plant(name, name.split('_')[0], items)]));
  for (const t of trees) t.mesh = sets.get(t.mesh);
  // a hidden stump under every tree (shown once it is felled), one more set: hidden ones cost nothing to draw
  const stumps = plant('stump', 'stump', trees.map((t) => ({ x: t.x, y: t.y + 0.05, z: t.z, s: 0, ry: t.ry })));
  trees.forEach((t, i) => { t.stump = { mesh: stumps, index: i }; });

  // rocks and logs reuse the home island's models and material (already built by Scenery.js)
  const rockLOD = new VegetationLOD(detail);
  const setOf = (n) => scenery?.lod?.sets?.find((s) => s.name === n);
  const rockSets = ['rock_a', 'rock_b', 'rock_c'].map(setOf).filter(Boolean);
  if (rockSets.length) {
    const rocks = layout.rocks.map((r) => ({ ...r, color: new THREE.Color(r.color[0], r.color[1], r.color[2]) }));
    rockSets.forEach((src, k) => {
      const items = rocks.filter((_, i) => i % rockSets.length === k);
      if (items.length) rockLOD.add({ name: `pine ${src.name}`, items, near: src.near.geometry, mid: src.mid.geometry, caster: src.near.geometry, range: rockLOD.ranges.rock, materials: { near: src.near.material, mid: src.mid.material }, radius: 3 });
    });
  }
  const wood = setOf('driftwood');
  if (wood && layout.logs.length) {
    const logs = layout.logs.map((l) => ({ ...l, s: l.s * 1.6, color: new THREE.Color(l.color[0] * 0.8, l.color[1] * 0.78, l.color[2] * 0.72) }));
    rockLOD.add({ name: 'pine logs', items: logs, near: wood.near.geometry, mid: wood.mid.geometry, caster: wood.near.geometry, range: rockLOD.ranges.rock, materials: { near: wood.near.material, mid: wood.mid.material }, radius: 3 });
  }
  lod.finish(); rockLOD.finish();

  detail.add(buildJetty());
  group.add(detail);

  // ---- mist
  const banks = buildMist(group);
  scene.add(group);

  const cam = new THREE.Vector3();
  let fogBase = fog?.density ?? 0, fogSet = fogBase, showDetail = null;
  return {
    group,
    trees,                  // choppable trees, joined to the home island's by world/Forestry.js
    rockSets: rockLOD.sets, // the boulders, shore stones and logs (world/submerged.js)
    update(dt, t, cameraPos) {
      const camera = scenery?.lod?.camera ?? null;
      lod.camera = rockLOD.camera = camera;
      if (camera) cam.setFromMatrixPosition(camera.matrixWorld); else if (cameraPos) cam.copy(cameraPos);
      const d = Math.hypot(cam.x - C.x, cam.z - C.z);
      // small things only near the island (a little hysteresis so it never flickers at the border)
      const show = showDetail ? d < DETAIL_RANGE + 15 : d < DETAIL_RANGE;
      if (show !== showDetail) { showDetail = show; detail.visible = show; if (show) rockLOD.refresh(); }
      lod.update(dt, t);
      if (show) rockLOD.update(dt, t);
      // mist banks: drift slowly, fade out when you sail into them
      for (const b of banks) {
        const bx = b.x + Math.sin(t * 0.013 + b.drift) * 6, bz = b.z + Math.cos(t * 0.011 + b.drift) * 6;
        b.s.position.x = bx; b.s.position.z = bz;
        const near = ss(Math.hypot(cam.x - bx, cam.z - bz), MIST_NEAR * 0.5, MIST_NEAR * 1.6);
        b.s.material.opacity = b.base * near * (0.8 + 0.2 * Math.sin(t * 0.05 + b.drift * 3));
        b.s.visible = b.s.material.opacity > 0.01;
      }
      // the air: hazier close to the island (the view-distance setting stays the base)
      if (fog) {
        if (fog.density !== fogSet) fogBase = fog.density;  // changed by the settings since we last set it
        const k = 1 - ss(d, C.reach, C.reach + 160);
        fogSet = fog.density = fogBase * (1 + FOG_MORE * k);
      }
    },
  };
}
