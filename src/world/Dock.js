import * as THREE from 'three';
import { heightAt } from './terrain.js';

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
const M = {
  wood: new THREE.MeshStandardMaterial({ color: '#a77b4f', roughness: 0.85 }),
  woodDark: new THREE.MeshStandardMaterial({ color: '#7a5634', roughness: 0.9 }),
  rope: new THREE.MeshStandardMaterial({ color: '#d8c49a', roughness: 1 }),
  metal: new THREE.MeshStandardMaterial({ color: '#4a4f57', roughness: 0.4, metalness: 0.7 }),
  lamp: new THREE.MeshStandardMaterial({ color: '#ffd98a', emissive: '#ffb84a', emissiveIntensity: 0.8, roughness: 0.4 }),
  white: new THREE.MeshStandardMaterial({ color: '#f4efe4', roughness: 0.6 }),
};

/** A plank deck over a rectangle; planks run across the long axis. Returns a group. */
function deck(x0, x1, za, zb) {
  const g = new THREE.Group();
  const alongZ = (zb - za) >= (x1 - x0);
  const len = alongZ ? zb - za : x1 - x0, span = alongZ ? x1 - x0 : zb - za;
  const pw = 0.28, n = Math.floor(len / (pw + 0.03));
  const planks = new THREE.InstancedMesh(new THREE.BoxGeometry(alongZ ? span : pw, 0.07, alongZ ? pw : span), M.wood, n);
  const m = new THREE.Matrix4(), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const t = 0.2 + i * (pw + 0.03);
    if (alongZ) m.makeTranslation((x0 + x1) / 2, DECK_Y - 0.035, za + t);
    else m.makeTranslation(x0 + t, DECK_Y - 0.035, (za + zb) / 2);
    planks.setMatrixAt(i, m);
    planks.setColorAt(i, c.set('#a77b4f').offsetHSL(0, 0, Math.sin(i * 12.9898 + x0) * 0.04));
  }
  planks.instanceColor.needsUpdate = true;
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
  // posts down to the sea floor every 3 m along both long edges
  const postGeo = new THREE.CylinderGeometry(0.12, 0.14, 1, 8);
  for (let t = 1; t <= len; t += 3) {
    for (const s of [-1, 1]) {
      const x = alongZ ? (x0 + x1) / 2 + s * (span / 2 - 0.05) : x0 + t;
      const z = alongZ ? za + t : (za + zb) / 2 + s * (span / 2 - 0.05);
      const floor = Math.min(heightAt(x, z), 0) - 0.3, top = DECK_Y + 0.05;
      const post = new THREE.Mesh(postGeo, M.woodDark);
      post.scale.y = top - floor; post.position.set(x, (top + floor) / 2, z);
      g.add(post);
    }
  }
  return g;
}

function lanternPost(x, z, h = 1.7) {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, h, 8), M.woodDark); post.position.y = h / 2;
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.04, 0.04), M.woodDark); arm.position.set(0.12, h - 0.05, 0);
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.26, 0.2), M.lamp); lamp.position.set(0.25, h - 0.25, 0);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.12, 4), M.metal); cap.position.set(0.25, h - 0.07, 0); cap.rotation.y = Math.PI / 4;
  g.add(post, arm, lamp, cap);
  g.position.set(x, DECK_Y, z);
  return g;
}

function bench(x, z, rotY) {
  const g = new THREE.Group();
  const seat = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.07, 0.45), M.wood); seat.position.y = 0.45;
  const back = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.4, 0.06), M.wood); back.position.set(0, 0.72, -0.2); back.rotation.x = -0.15;
  g.add(seat, back);
  for (const s of [-0.7, 0.7]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.45, 0.4), M.woodDark); leg.position.set(s, 0.22, 0); g.add(leg); }
  g.position.set(x, DECK_Y, z); g.rotation.y = rotY;
  return g;
}

function ropeRail(xa, za, xb, zb) {
  const len = Math.hypot(xb - xa, zb - za);
  const r = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, len, 6), M.rope);
  r.rotation.set(Math.PI / 2, 0, 0);
  r.position.set((xa + xb) / 2, DECK_Y + 0.5, (za + zb) / 2);
  r.lookAt(xb, DECK_Y + 0.5, zb); r.rotateX(Math.PI / 2);
  return r;
}

function bunting(xa, za, xb, zb, h = 2.3) {
  const g = new THREE.Group();
  const cols = ['#e5483d', '#ffd24a', '#3f8fa0', '#f6efdf', '#6fbf8f'];
  const n = Math.max(4, Math.floor(Math.hypot(xb - xa, zb - za) / 0.6));
  const line = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, Math.hypot(xb - xa, zb - za), 4), M.rope);
  line.position.set((xa + xb) / 2, DECK_Y + h - 0.15, (za + zb) / 2); line.lookAt(xb, DECK_Y + h - 0.15, zb); line.rotateX(Math.PI / 2);
  g.add(line);
  const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.Float32BufferAttribute([-0.15, 0, 0, 0.15, 0, 0, 0, -0.32, 0], 3)); tri.computeVertexNormals();
  for (let i = 1; i < n; i++) {
    const t = i / n, sag = Math.sin(t * Math.PI) * 0.3;
    const f = new THREE.Mesh(tri, new THREE.MeshStandardMaterial({ color: cols[i % cols.length], side: THREE.DoubleSide, roughness: 0.8 }));
    f.position.set(xa + (xb - xa) * t, DECK_Y + h - 0.15 - sag, za + (zb - za) * t);
    f.rotation.y = Math.atan2(xb - xa, zb - za) + Math.PI / 2;
    g.add(f);
  }
  return g;
}

export function createDock() {
  const root = new THREE.Group();
  const stage = { 1: new THREE.Group(), 2: new THREE.Group(), 3: new THREE.Group() };
  root.add(stage[1], stage[2], stage[3]);

  // ---- stage 1: the little dock
  stage[1].add(deck(DOCK_X - HW, DOCK_X + HW, z0, z1));
  stage[1].add(ropeRail(DOCK_X - HW + 0.05, z0 + 11, DOCK_X - HW + 0.05, z1));
  stage[1].add(ropeRail(DOCK_X + HW - 0.05, z0 + 11, DOCK_X + HW - 0.05, z1));
  const endPost = lanternPost(DOCK_X - HW + 0.2, z1 - 0.4); stage[1].userData.end = endPost; stage[1].add(endPost);
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.6), M.wood); crate.position.set(DOCK_X - 0.6, DECK_Y + 0.25, z1 - 1.2); crate.rotation.y = 0.3;
  stage[1].add(crate);
  for (const s of [-1, 1]) { // mooring bollards
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.45, 10), M.woodDark); b.position.set(DOCK_X + s * (HW - 0.2), DECK_Y + 0.22, z1 - 3); stage[1].add(b);
  }

  // harbourmaster's board at the foot of the dock (upgrades and boats)
  {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 160;
    const g2 = cv.getContext('2d');
    g2.fillStyle = '#1f4e79'; g2.fillRect(0, 0, 512, 160);
    g2.strokeStyle = '#e9d9a6'; g2.lineWidth = 10; g2.strokeRect(8, 8, 496, 144);
    g2.fillStyle = '#fff7e6'; g2.font = '700 70px system-ui, sans-serif'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
    g2.fillText('HARBOUR', 256, 84);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.42), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, side: THREE.DoubleSide }));
    const bx = DOCK_X - 2.6, bz = z0 + 1.6, gy = heightAt(bx, bz);
    board.position.set(bx, gy + 1.75, bz); board.rotation.y = 0.5;
    const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.95, 8), M.woodDark); p1.position.set(bx, gy + 0.97, bz);
    const anchor = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.035, 8, 16, Math.PI), M.metal); anchor.position.set(bx, gy + 1.35, bz + 0.04); anchor.rotation.set(0, 0.5, Math.PI);
    stage[1].add(board, p1, anchor);
  }

  // ---- stage 2: longer pier + T platform with benches and lanterns
  stage[2].add(deck(DOCK_X - HW, DOCK_X + HW, z1, z1 + 5));
  stage[2].add(deck(DOCK_X - 5, DOCK_X + 5, z1 + 5, z1 + 8));
  stage[2].add(bench(DOCK_X - 3, z1 + 7.4, Math.PI), bench(DOCK_X + 3, z1 + 7.4, Math.PI));
  for (const [x, z] of [[DOCK_X - 4.7, z1 + 5.2], [DOCK_X + 4.7, z1 + 5.2], [DOCK_X - 4.7, z1 + 7.8], [DOCK_X + 4.7, z1 + 7.8], [DOCK_X - HW + 0.15, z1 + 2.5]]) stage[2].add(lanternPost(x, z));
  stage[2].add(ropeRail(DOCK_X - 5, z1 + 7.95, DOCK_X + 5, z1 + 7.95));
  const flowerTub = (x, z) => {
    const g = new THREE.Group();
    const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.26, 0.35, 12), M.woodDark); tub.position.y = 0.17;
    const bush = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), new THREE.MeshStandardMaterial({ color: '#4f9a3e', roughness: 0.8 })); bush.position.y = 0.5;
    g.add(tub, bush);
    for (let k = 0; k < 6; k++) { const f = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), new THREE.MeshStandardMaterial({ color: ['#ff8fb0', '#ffd34a', '#ffffff'][k % 3] })); f.position.set(Math.cos(k) * 0.25, 0.62 + (k % 2) * 0.08, Math.sin(k) * 0.25); g.add(f); }
    g.position.set(x, DECK_Y, z); return g;
  };
  stage[2].add(flowerTub(DOCK_X - 4.4, z1 + 6.5), flowerTub(DOCK_X + 4.4, z1 + 6.5));

  // ---- stage 3: harbour quay, boat slip, cleaning table, bunting, more lights
  stage[3].add(deck(DOCK_X + 5, DOCK_X + 18, z1 + 5, z1 + 8));
  stage[3].add(deck(DOCK_X + 16.6, DOCK_X + 18, z1 - 3, z1 + 5));
  for (const x of [DOCK_X + 8, DOCK_X + 12, DOCK_X + 16]) stage[3].add(lanternPost(x, z1 + 7.8, 2.0));
  stage[3].add(lanternPost(DOCK_X + 17.8, z1 - 2.6, 1.8));
  stage[3].add(bunting(DOCK_X - 4.7, z1 + 5.2, DOCK_X + 4.7, z1 + 5.2), bunting(DOCK_X + 5, z1 + 7.8, DOCK_X + 17.8, z1 + 7.8));
  // fish-cleaning table with a basin and a hanging scale
  const table = new THREE.Group();
  const top = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 0.7), M.wood); top.position.y = 0.9;
  const basin = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.12, 0.45), M.metal); basin.position.set(0.35, 0.98, 0);
  const board = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.35), new THREE.MeshStandardMaterial({ color: '#e0c49a', roughness: 0.8 })); board.position.set(-0.35, 0.955, 0);
  table.add(top, basin, board);
  for (const [lx, lz] of [[-0.72, -0.3], [0.72, -0.3], [-0.72, 0.3], [0.72, 0.3]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.9, 0.07), M.woodDark); l.position.set(lx, 0.45, lz); table.add(l); }
  const hook = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.012, 6, 12), M.metal); hook.position.set(-0.6, 1.5, -0.3); table.add(hook);
  table.position.set(DOCK_X + 10, DECK_Y, z1 + 6.8);
  stage[3].add(table);
  // tyre fenders along the slip and a stack of lobster pots
  for (const z of [z1 - 2, z1, z1 + 2]) {
    const tyre = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.1, 8, 16), new THREE.MeshStandardMaterial({ color: '#2a2a2a', roughness: 0.9 }));
    tyre.position.set(DOCK_X + 16.5, DECK_Y - 0.25, z); tyre.rotation.y = Math.PI / 2; stage[3].add(tyre);
  }
  for (let k = 0; k < 3; k++) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.4, 10, 1, true), new THREE.MeshStandardMaterial({ color: '#c9a46a', roughness: 1, side: THREE.DoubleSide, wireframe: k === 1 }));
    pot.rotation.z = Math.PI / 2; pot.position.set(DOCK_X + 13 + (k % 2) * 0.1, DECK_Y + 0.3 + (k === 2 ? 0.55 : 0), z1 + 6.4 + (k === 1 ? 0.6 : 0));
    stage[3].add(pot);
  }
  // a little harbour sign
  const sign = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.4, 0.06), M.white); sign.position.set(DOCK_X + 6, DECK_Y + 1.7, z1 + 5.15);
  const sPost = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.6, 6), M.woodDark); sPost.position.set(DOCK_X + 6, DECK_Y + 0.8, z1 + 5.15);
  stage[3].add(sign, sPost);

  const apply = (l) => {
    stage[2].visible = l >= 2;
    stage[3].visible = l >= 3;
  };
  _onLevel = apply;
  apply(level);
  return root;
}
