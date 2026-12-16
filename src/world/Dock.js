import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { heightAt } from './terrain.js';
import { addCaustics } from './terrainMaterial.js';
import { surface, metricUVs, fitSurfaceUVs, bakeInto, crateParts, signBoard } from './surfaces.js';
import { mergeStatic } from '../render/staticBatch.js';

/**
 * The dock on the south beach, built in three upgrade stages (data/dock.js):
 *   1 Little Dock   - a 22 m plank walkway with a lantern at the end
 *   2 Fishing Pier  - 8 m longer, with a wide T-platform, benches and lanterns
 *   3 Harbour       - an L-shaped quay to the east, a boat slip, a fish-cleaning
 *                     table, bunting and more lights
 * DOCK has the original walkway; dockRects() lists the walkable deck for the
 * current stage (walk.js and the boat use it). setDockLevel() switches stages.
 */
const DOCK_X = 6;
const LENGTH = 22;
const WIDTH = 2.6;
const DECK_Y = 0.75;

function findShore() {
  let z = 0;
  while (heightAt(DOCK_X, z) > DECK_Y - 0.1 && z < 120) z += 0.25;
  return z;
}

const z0 = findShore() - 1.5;
const z1 = z0 + LENGTH;
export const DOCK = {
  x: DOCK_X, z0, z1, width: WIDTH, deckY: DECK_Y,
  /** where the boat ties up: alongside the far end, on the east side */
  mooring: { x: DOCK_X + WIDTH / 2 + 1.3, z: z1 - 3, heading: 0 }, // bow out to sea
};

const HW = WIDTH / 2;
// walkable rectangles per stage: [x0, x1, za, zb]
const STAGE_RECTS = {
  1: [[DOCK_X - HW, DOCK_X + HW, z0, z1]],
  2: [[DOCK_X - HW, DOCK_X + HW, z0, z1 + 8], [DOCK_X - 5, DOCK_X + 5, z1 + 5, z1 + 8]],
  3: [[DOCK_X - HW, DOCK_X + HW, z0, z1 + 8], [DOCK_X - 5, DOCK_X + 5, z1 + 5, z1 + 8],
    [DOCK_X + 5, DOCK_X + 18, z1 + 5, z1 + 8],            // quay arm east
    [DOCK_X + 16.6, DOCK_X + 18, z1 - 3, z1 + 5]],        // finger pier making the boat slip
};
/** Where the boat moors at each stage (the harbour has its own slip). */
const MOORINGS = {
  1: DOCK.mooring,
  2: DOCK.mooring,
  3: { x: DOCK_X + 14.6, z: z1 + 1, heading: Math.PI / 2 },
};

let level = 1;
export function setDockLevel(l) { level = Math.max(1, Math.min(3, l | 0)); _onLevel(level); }
export function dockLevel() { return level; }
export function dockRects() { return STAGE_RECTS[level]; }
export function mooringFor(l = level) { return MOORINGS[l]; }

export function onDock(x, z) {
  for (const [a, b, c, d] of STAGE_RECTS[level]) if (x >= a && x <= b && z >= c && z <= d) return true;
  return false;
}

let _onLevel = () => {};

// ------------------------------------------------------------------ building
// Weathered timber, wet and weedy where the tide reaches, rope, galvanised and rusty iron.
// Materials are made when the dock is built (after the surface textures have loaded) and belong to the
// dock alone: the underwater view adds moving light to them.
const M = {};
function makeMaterials() {
  const own = { name: 'dock' }; // its own copies, not the village's
  Object.assign(M, {
    deck: surface('wood', '#b3a18c', { ...own, vertexColors: true }),
    wood: surface('wood', '#a08b74', own),
    woodDark: surface('wood', '#75624f', own),
    pile: pileMaterial(),
    rope: surface('rope', '#cdb994', own),
    metal: surface('metal', '#4f5357', { ...own, rough: 0.45, metal: 0.65 }),
    galv: new THREE.MeshStandardMaterial({ color: '#8d9396', roughness: 0.45, metalness: 0.85 }),
    lamp: new THREE.MeshStandardMaterial({ color: '#fff0c8', emissive: '#ffb84a', emissiveIntensity: 0.8, roughness: 0.3 }),
    white: surface('wood', '#ebe7dc', { ...own, rough: 0.6, normal: 0.4 }),
    rubber: new THREE.MeshStandardMaterial({ color: '#232323', roughness: 0.9 }),
    leaf: new THREE.MeshStandardMaterial({ color: '#3f6b2e', roughness: 0.8, flatShading: true }),
  });
}

/**
 * Pilings: dark weathered wood that turns wet and slick above the waterline (the splash zone), green
 * with weed and pale with barnacles round the tide line, and darker further down. Catches the moving
 * underwater light like the sea floor (addCaustics keeps this patch).
 */
function pileMaterial() {
  const m = surface('wood', '#6e5c4a', { name: 'dock pile' }).clone();
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPileW;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 pileP = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          pileP = instanceMatrix * pileP;
        #endif
        vPileW = (modelMatrix * pileP).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPileW;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float pileH = vPileW.y;
        #ifdef USE_MAP
          float pileN = texture2D(map, vMapUv * vec2(0.37, 2.3) + 0.13).g;
        #else
          float pileN = 0.5;
        #endif
        float wave = 0.06 * sin(vPileW.x * 3.1 + vPileW.z * 2.3);
        float pileWet = 1.0 - smoothstep(0.1, 0.55, pileH + wave);
        float pileWeed = smoothstep(0.32, -0.02, pileH + wave + (pileN - 0.5) * 0.25);
        float pileBarn = smoothstep(0.62, 0.75, pileN) * smoothstep(0.35, 0.1, abs(pileH - 0.05));
        float pileDeep = smoothstep(-0.4, -2.0, pileH);
        pileWeed *= 1.0 - 0.55 * pileDeep * smoothstep(0.35, 0.65, pileN); // further down: patchy growth on dark wood
        diffuseColor.rgb *= mix(1.0, 0.5, pileWet);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.085, 0.11, 0.05) * (0.6 + pileN), pileWeed * 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.40, 0.35), pileBarn * 0.7);
        diffuseColor.rgb *= mix(1.0, 0.75, pileDeep);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.32, pileWet * (1.0 - pileWeed * 0.5));`);
  };
  m.customProgramCacheKey = () => 'dock-pile';
  return addCaustics(m);
}

/** Texture coordinates for one plank with its own patch of grain; returns the plank's geometry. */
function plankGeo(sx, sy, sz, seed) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  metricUVs(g, { tile: 1.3, mode: 'grain', offset: [(seed * 0.618) % 1, (seed * 0.371) % 1] });
  return g;
}

/**
 * A plank deck over a rectangle; planks run across the long axis, each a little different in tone,
 * height and set, with a finger gap between them. Joined into one mesh. Returns a group.
 */
function deck(x0, x1, za, zb) {
  const g = new THREE.Group();
  const alongZ = (zb - za) >= (x1 - x0);
  const len = alongZ ? zb - za : x1 - x0, span = alongZ ? x1 - x0 : zb - za;
  const pw = 0.28, n = Math.floor(len / (pw + 0.03));
  const parts = [], c = new THREE.Color(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < n; i++) {
    const t = 0.2 + i * (pw + 0.03), r = Math.sin(i * 12.9898 + x0 * 3.7 + za) * 43758.5453, f = r - Math.floor(r);
    const w = pw - 0.012 * f;
    const geo = plankGeo(alongZ ? span - 0.04 * f : w, 0.07, alongZ ? w : span - 0.04 * f, i + x0 * 7 + za);
    e.set(alongZ ? 0 : (f - 0.5) * 0.012, (f - 0.5) * 0.01, alongZ ? (f - 0.5) * 0.012 : 0);
    const y = DECK_Y - 0.035 - f * 0.006;
    m.compose(alongZ ? new THREE.Vector3((x0 + x1) / 2, y, za + t) : new THREE.Vector3(x0 + t, y, (za + zb) / 2), q.setFromEuler(e), new THREE.Vector3(1, 1, 1));
    geo.applyMatrix4(m);
    c.setRGB(1, 1, 1).offsetHSL(0, (f - 0.5) * 0.05, (f - 0.5) * 0.16 + (i % 7 === 3 ? -0.08 : 0));
    const cols = new Float32Array(geo.attributes.position.count * 3);
    for (let k = 0; k < cols.length; k += 3) cols.set([c.r, c.g, c.b], k);
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    parts.push(geo);
  }
  const planks = new THREE.Mesh(mergeGeometries(parts), M.deck);
  planks.receiveShadow = planks.castShadow = true;
  planks.userData.keepUV = true; // every plank already has its own patch of grain
  g.add(planks);
  // stringers underneath
  for (const s of [-1, 1]) {
    const beam = alongZ
      ? new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.2, len), M.woodDark)
      : new THREE.Mesh(new THREE.BoxGeometry(len, 0.2, 0.16), M.woodDark);
    if (alongZ) beam.position.set((x0 + x1) / 2 + s * (span / 2 - 0.2), DECK_Y - 0.17, (za + zb) / 2);
    else beam.position.set((x0 + x1) / 2, DECK_Y - 0.17, (za + zb) / 2 + s * (span / 2 - 0.2));
    g.add(beam);
  }
  // piles down to the sea floor every 3 m along both long edges, with a cross beam on top
  const postGeo = new THREE.CylinderGeometry(0.12, 0.14, 1, 12);
  for (let t = 1; t <= len; t += 3) {
    for (const s of [-1, 1]) {
      const x = alongZ ? (x0 + x1) / 2 + s * (span / 2 - 0.05) : x0 + t;
      const z = alongZ ? za + t : (za + zb) / 2 + s * (span / 2 - 0.05);
      const floor = Math.min(heightAt(x, z), 0) - 0.3, top = DECK_Y + 0.05;
      const post = new THREE.Mesh(postGeo, M.pile);
      post.scale.y = top - floor; post.position.set(x, (top + floor) / 2, z); post.rotation.y = t * 1.7 + s;
      g.add(post);
    }
    const cross = alongZ ? new THREE.Mesh(new THREE.BoxGeometry(span + 0.1, 0.16, 0.12), M.woodDark) : new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, span + 0.1), M.woodDark);
    if (alongZ) cross.position.set((x0 + x1) / 2, DECK_Y - 0.33, za + t); else cross.position.set(x0 + t, DECK_Y - 0.33, (za + zb) / 2);
    g.add(cross);
  }
  return g;
}

function lanternPost(x, z, h = 1.7) {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, h, 0.1), M.woodDark); post.position.y = h / 2;
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.05, 0.05), M.woodDark); arm.position.set(0.13, h - 0.05, 0);
  const brace = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.04, 0.04), M.woodDark); brace.position.set(0.08, h - 0.15, 0); brace.rotation.z = Math.PI / 4;
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.2, 0.15), M.lamp); lamp.position.set(0.25, h - 0.25, 0);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.1, 4), M.metal); cap.position.set(0.25, h - 0.1, 0); cap.rotation.y = Math.PI / 4;
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.03, 0.17), M.metal); base.position.set(0.25, h - 0.365, 0);
  const hook = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 6, 12), M.metal); hook.position.set(0.25, h - 0.035, 0);
  g.add(post, arm, brace, lamp, cap, base, hook);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.21, 0.014), M.metal); bar.position.set(0.25 + sx * 0.08, h - 0.25, sz * 0.08); g.add(bar);
  }
  g.position.set(x, DECK_Y, z);
  return g;
}

function bench(x, z, rotY) {
  const g = new THREE.Group();
  for (let k = 0; k < 3; k++) { const s = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.045, 0.14), M.wood); s.position.set(0, 0.45, -0.15 + k * 0.15); g.add(s); }
  for (let k = 0; k < 2; k++) { const b = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.035), M.wood); b.position.set(0, 0.64 + k * 0.16, -0.2 - k * 0.025); b.rotation.x = -0.15; g.add(b); }
  for (const s of [-0.7, 0.7]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.45, 0.4), M.woodDark); leg.position.set(s, 0.22, 0); g.add(leg);
    const up = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.45, 0.05), M.woodDark); up.position.set(s, 0.7, -0.22); up.rotation.x = -0.15; g.add(up);
  }
  g.position.set(x, DECK_Y, z); g.rotation.y = rotY;
  return g;
}

/** A rope handrail between two points, sagging a little, on short posts. */
function ropeRail(xa, za, xb, zb) {
  const g = new THREE.Group();
  const len = Math.hypot(xb - xa, zb - za), n = Math.max(2, Math.round(len / 2.75));
  const pts = [];
  for (let i = 0; i <= n * 6; i++) {
    const t = i / (n * 6), k = (t * n) % 1;
    pts.push(new THREE.Vector3(xa + (xb - xa) * t, DECK_Y + 0.55 - Math.sin(k * Math.PI) * 0.07, za + (zb - za) * t));
  }
  const r = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n * 12, 0.022, 6, false), M.rope);
  g.add(r);
  for (let i = 0; i <= n; i++) {
    const t = i / n, p = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.62, 0.08), M.woodDark);
    p.position.set(xa + (xb - xa) * t, DECK_Y + 0.31, za + (zb - za) * t); g.add(p);
    const knot = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.02, 6, 12), M.rope);
    knot.position.set(p.position.x, DECK_Y + 0.55, p.position.z); knot.rotation.y = Math.atan2(xb - xa, zb - za); g.add(knot);
  }
  return g;
}

function bunting(xa, za, xb, zb, h = 2.3) {
  const g = new THREE.Group();
  const cols = ['#b8453a', '#d9b24a', '#3d7480', '#e8e1cf', '#5f9070'];
  const n = Math.max(4, Math.floor(Math.hypot(xb - xa, zb - za) / 0.6));
  const line = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, Math.hypot(xb - xa, zb - za), 4), M.rope);
  line.position.set((xa + xb) / 2, DECK_Y + h - 0.15, (za + zb) / 2); line.lookAt(xb, DECK_Y + h - 0.15, zb); line.rotateX(Math.PI / 2);
  g.add(line);
  const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.Float32BufferAttribute([-0.15, 0, 0, 0.15, 0, 0, 0, -0.32, 0], 3)); tri.computeVertexNormals();
  for (let i = 1; i < n; i++) {
    const t = i / n, sag = Math.sin(t * Math.PI) * 0.3;
    const f = new THREE.Mesh(tri, surface('canvas', cols[i % cols.length], { name: 'dock flag', side: THREE.DoubleSide }));
    f.position.set(xa + (xb - xa) * t, DECK_Y + h - 0.15 - sag, za + (zb - za) * t);
    f.rotation.y = Math.atan2(xb - xa, zb - za) + Math.PI / 2;
    g.add(f);
  }
  return g;
}

/** A mooring bollard: a squat iron post with a cap, on the deck. */
function bollard(x, z) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.32, 14), M.metal); body.position.y = 0.16;
  const capB = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.13, 0.07, 14), M.metal); capB.position.y = 0.355;
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.02, 0.34), M.metal); plate.position.y = 0.01;
  const loop = new THREE.Mesh(new THREE.TorusGeometry(0.135, 0.022, 6, 16), M.rope); loop.position.y = 0.22; loop.rotation.x = Math.PI / 2;
  g.add(body, capB, plate, loop);
  g.position.set(x, DECK_Y, z);
  return g;
}

export function createDock() {
  makeMaterials();
  const root = new THREE.Group();
  const stage = { 1: new THREE.Group(), 2: new THREE.Group(), 3: new THREE.Group() };
  root.add(stage[1], stage[2], stage[3]);
  const put = (l, ...gs) => { for (const g of gs) bakeInto(stage[l], g); }; // loose parts, so they can be joined

  // ---- stage 1: the little dock
  put(1, deck(DOCK_X - HW, DOCK_X + HW, z0, z1));
  put(1, ropeRail(DOCK_X - HW + 0.05, z0 + 11, DOCK_X - HW + 0.05, z1));
  put(1, ropeRail(DOCK_X + HW - 0.05, z0 + 11, DOCK_X + HW - 0.05, z1));
  put(1, lanternPost(DOCK_X - HW + 0.2, z1 - 0.4));
  const crate = crateParts(0.6, 0.5, 0.6, M.wood, M.woodDark); crate.position.set(DOCK_X - 0.6, DECK_Y, z1 - 1.2); crate.rotation.y = 0.3;
  put(1, crate);
  for (const s of [-1, 1]) put(1, bollard(DOCK_X + s * (HW - 0.2), z1 - 3)); // mooring bollards
  // a coil of rope by the end
  const coil = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.035, 8, 20), M.rope); coil.rotation.x = Math.PI / 2; coil.position.set(DOCK_X + 0.55, DECK_Y + 0.035, z1 - 1.6); stage[1].add(coil);
  const coil2 = coil.clone(); coil2.scale.setScalar(0.75); coil2.position.y += 0.06; stage[1].add(coil2);

  // harbourmaster's board at the foot of the dock (upgrades and boats)
  {
    const board = signBoard('HARBOUR', 1.3, 0.42, '#1f4e79', { edge: M.woodDark });
    const bx = DOCK_X - 2.6, bz = z0 + 1.6, gy = heightAt(bx, bz);
    board.position.set(bx, gy + 1.75, bz); board.rotation.y = 0.5;
    // two posts at the board's ends (nothing in front of the letters from either side), the anchor hangs below
    const along = (d) => [bx + d * Math.cos(0.5), bz - d * Math.sin(0.5)];
    const posts = [-0.7, 0.7].map((d) => {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 2.0, 0.09), M.woodDark);
      p.position.set(along(d)[0], gy + 1.0, along(d)[1]); p.rotation.y = 0.5; return p;
    });
    const anchor = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.035, 8, 16, Math.PI), M.metal); anchor.position.set(bx, gy + 1.52, bz); anchor.rotation.set(0, 0.5, Math.PI);
    stage[1].add(board, ...posts, anchor);
  }

  // ---- stage 2: longer pier + T platform with benches and lanterns
  put(2, deck(DOCK_X - HW, DOCK_X + HW, z1, z1 + 5));
  put(2, deck(DOCK_X - 5, DOCK_X + 5, z1 + 5, z1 + 8));
  put(2, bench(DOCK_X - 3, z1 + 7.4, Math.PI), bench(DOCK_X + 3, z1 + 7.4, Math.PI));
  for (const [x, z] of [[DOCK_X - 4.7, z1 + 5.2], [DOCK_X + 4.7, z1 + 5.2], [DOCK_X - 4.7, z1 + 7.8], [DOCK_X + 4.7, z1 + 7.8], [DOCK_X - HW + 0.15, z1 + 2.5]]) put(2, lanternPost(x, z));
  put(2, ropeRail(DOCK_X - 5, z1 + 7.95, DOCK_X + 5, z1 + 7.95));
  const flowerTub = (x, z) => {
    const g = new THREE.Group();
    const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.26, 0.35, 16), M.woodDark); tub.position.y = 0.17;
    for (const y of [0.06, 0.29]) { const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.29 - y * 0.1, 0.012, 6, 24).rotateX(Math.PI / 2), M.metal); hoop.position.y = y; g.add(hoop); }
    g.add(tub);
    for (let k = 0; k < 6; k++) {
      const a = k * 2.4, r = k ? 0.16 : 0;
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(k ? 0.17 : 0.22, 1), M.leaf); b.position.set(Math.cos(a) * r, 0.42 + (k ? 0 : 0.1), Math.sin(a) * r); b.rotation.set(k, k * 2, 0); g.add(b);
    }
    for (let k = 0; k < 6; k++) { const f = new THREE.Mesh(new THREE.IcosahedronGeometry(0.04, 0), FLOWER[k % 3]); f.position.set(Math.cos(k) * 0.22, 0.56 + (k % 2) * 0.07, Math.sin(k) * 0.22); g.add(f); }
    g.position.set(x, DECK_Y, z); return g;
  };
  put(2, flowerTub(DOCK_X - 4.4, z1 + 6.5), flowerTub(DOCK_X + 4.4, z1 + 6.5));

  // ---- stage 3: harbour quay, boat slip, cleaning table, bunting, more lights
  put(3, deck(DOCK_X + 5, DOCK_X + 18, z1 + 5, z1 + 8));
  put(3, deck(DOCK_X + 16.6, DOCK_X + 18, z1 - 3, z1 + 5));
  for (const x of [DOCK_X + 8, DOCK_X + 12, DOCK_X + 16]) put(3, lanternPost(x, z1 + 7.8, 2.0));
  put(3, lanternPost(DOCK_X + 17.8, z1 - 2.6, 1.8));
  put(3, bunting(DOCK_X - 4.7, z1 + 5.2, DOCK_X + 4.7, z1 + 5.2), bunting(DOCK_X + 5, z1 + 7.8, DOCK_X + 17.8, z1 + 7.8));
  // fish-cleaning table with a steel basin and a hanging hook
  const table = new THREE.Group();
  for (let k = 0; k < 4; k++) { const t = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.17), M.wood); t.position.set(0, 0.9, -0.26 + k * 0.175); table.add(t); }
  const basin = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.12, 0.45), M.galv); basin.position.set(0.35, 0.98, 0);
  const board = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.35), surface('wood', '#d2bd9c', { name: 'dock' })); board.position.set(-0.35, 0.945, 0);
  table.add(basin, board);
  for (const [lx, lz] of [[-0.72, -0.3], [0.72, -0.3], [-0.72, 0.3], [0.72, 0.3]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.9, 0.07), M.woodDark); l.position.set(lx, 0.45, lz); table.add(l); }
  const hook = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.012, 6, 12), M.galv); hook.position.set(-0.6, 1.5, -0.3); table.add(hook);
  table.position.set(DOCK_X + 10, DECK_Y, z1 + 6.8);
  put(3, table);
  // tyre fenders on ropes along the slip, and a stack of lobster pots
  for (const z of [z1 - 2, z1, z1 + 2]) {
    const tyre = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.1, 10, 20), M.rubber);
    tyre.position.set(DOCK_X + 16.5, DECK_Y - 0.25, z); tyre.rotation.y = Math.PI / 2; stage[3].add(tyre);
    const hang = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 5), M.rope); hang.position.set(DOCK_X + 16.55, DECK_Y + 0.02, z); stage[3].add(hang);
  }
  const net = surface('rope', '#9c8a66', { name: 'dock net', side: THREE.DoubleSide });
  for (let k = 0; k < 3; k++) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.4, 10, 1, true), k === 1 ? new THREE.MeshStandardMaterial({ color: '#8a7a5a', roughness: 1, wireframe: true }) : net);
    pot.rotation.z = Math.PI / 2; pot.position.set(DOCK_X + 13 + (k % 2) * 0.1, DECK_Y + 0.3 + (k === 2 ? 0.55 : 0), z1 + 6.4 + (k === 1 ? 0.6 : 0));
    stage[3].add(pot);
  }
  // a little harbour sign: a blank painted board
  const sign = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.4, 0.06), M.white); sign.position.set(DOCK_X + 6, DECK_Y + 1.7, z1 + 5.15);
  const sPost = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.6, 0.08), M.woodDark); sPost.position.set(DOCK_X + 6, DECK_Y + 0.8, z1 + 5.07);
  stage[3].add(sign, sPost);

  // real grain at its true size, then the hundreds of planks, posts and fittings joined per material
  fitSurfaceUVs(root);
  for (const l of [1, 2, 3]) mergeStatic(stage[l]);

  const apply = (l) => {
    stage[2].visible = l >= 2;
    stage[3].visible = l >= 3;
  };
  _onLevel = apply;
  apply(level);
  return root;
}

const FLOWER = ['#c8323a', '#e8a33a', '#f2efe6'].map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, flatShading: true }));
