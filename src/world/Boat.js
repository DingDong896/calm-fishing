import * as THREE from 'three';
import { loadGLTF } from '../core/loadModel.js';
import { createRealSkiff } from './RealSkiff.js';

/**
 * Boats, all procedural and original designs:
 *   skiff   - Driftwood Skiff: a small wooden fishing skiff with an outboard (starter)
 *   runner  - Island Runner: a sleek deep-V launch with a windscreen and console
 *   cruiser - Harbour Cruiser: a little cabin cruiser with a rear fishing deck
 * createBoatModel(boatData) -> Group (waterline at y = 0, bow toward +z) with userData:
 *   seat (where the angler sits), length, width, motor, wake (stern z)
 * Colours come from boatData.colors when given (data/boats.js).
 */

// ---------------------------------------------------------------- Blender-made hulls
// public/models/boat_parts.glb (tools/blender/boats_build.py): for each boat a faired hull shell,
// transom, painted bands, rub rail and a deck that fits inside. Without it the procedural hulls are used.
let HULLS = null;
export async function loadBoatParts(url = `${import.meta.env?.BASE_URL ?? '/'}models/boat_parts.glb`) {
  try {
    const gltf = await loadGLTF(url);
    HULLS = {};
    gltf.scene.traverse((o) => { if (o.isMesh) HULLS[o.name] = o.geometry; });
  } catch (e) {
    console.warn('Boat hulls not loaded, using built-in shapes', e);
  }
  return !!HULLS;
}

/** Teak-style deck planks (original pattern); UVs on the Blender decks are 2 units per metre. */
let plankTex = null;
function deckPlanks() {
  if (plankTex || typeof document === 'undefined') return plankTex;
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, S, S);
  const planks = 4, w = S / planks;
  for (let i = 0; i < planks; i++) {
    for (let k = 0; k < 40; k++) { // soft grain
      g.fillStyle = `rgba(90,60,30,${0.03 + Math.random() * 0.05})`;
      g.fillRect(i * w + Math.random() * w, 0, 1 + Math.random() * 2, S);
    }
    g.fillStyle = 'rgba(40,28,18,0.55)'; g.fillRect(i * w, 0, 3, S);              // caulking seam
    const butt = (i * 97) % S; g.fillRect(i * w, butt, w, 2);                       // plank ends
  }
  plankTex = new THREE.CanvasTexture(cv);
  plankTex.colorSpace = THREE.SRGBColorSpace; plankTex.wrapS = plankTex.wrapT = THREE.RepeatWrapping; plankTex.anisotropy = 8;
  return plankTex;
}

/** Adds the Blender hull for this boat; returns false when the parts are not available. */
function blenderHull(g, id, c, { band1 = '#ffffff', rail = null } = {}) {
  if (!HULLS || !HULLS[`${id}_hull`]) return false;
  const add = (key, m) => { const geo = HULLS[`${id}_${key}`]; if (!geo) return null; const mesh = new THREE.Mesh(geo, m); mesh.castShadow = true; mesh.receiveShadow = true; g.add(mesh); return mesh; };
  const hullMat = phys(c.hull, { side: THREE.DoubleSide });
  add('hull', hullMat); add('transom', hullMat);
  add('band0', std(c.trim, 0.4, { side: THREE.DoubleSide })); add('band1', std(band1, 0.4, { side: THREE.DoubleSide }));
  add('rail', rail || std('#b98a58', 0.5));
  add('deck', new THREE.MeshStandardMaterial({ color: c.deck, map: deckPlanks(), roughness: 0.8 }));
  return true;
}

const std = (color, rough = 0.6, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });
const phys = (color, extra = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2, ...extra });

/** Top-view hull outline: square transom at -L/2, curved sides, pointed bow at +L/2. s scales inward. */
function outline(L, W, s = 1, bowFull = 0.32) {
  const sh = new THREE.Shape();
  sh.moveTo(-W / 2 * s, -L / 2 * s * 0.98);
  sh.lineTo(W / 2 * s, -L / 2 * s * 0.98);
  sh.bezierCurveTo(W / 2 * s, L * 0.12, W * bowFull * s, L * 0.38, 0, L / 2 * s);
  sh.bezierCurveTo(-W * bowFull * s, L * 0.38, -W / 2 * s, L * 0.12, -W / 2 * s, -L / 2 * s * 0.98);
  return sh;
}

/** An open hull: walls only (so the deck shows), V-shaped toward the keel, raked bow, rising sheer. */
function hullShell(L, W, depth, mat, { inner = 0.92, taper = 0.45, rake = 0.25 } = {}) {
  const ring = outline(L, W, 1);
  ring.holes.push(new THREE.Path(outline(L, W, inner).getPoints(48)));
  const geo = new THREE.ExtrudeGeometry(ring, { depth, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 3, curveSegments: 20 });
  geo.rotateX(Math.PI / 2); // extrude goes down; shape y -> z (bow at +z)
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i);
    const k = THREE.MathUtils.clamp(-y / depth, 0, 1);            // 0 at the gunwale .. 1 at the keel
    p.setX(i, p.getX(i) * (1 - k * taper));
    const bow = THREE.MathUtils.clamp((z / (L / 2) - 0.3) / 0.7, 0, 1);
    p.setZ(i, z - k * bow * rake * L * 0.25);
    p.setY(i, y + bow * bow * 0.12 * (1 - k));
  }
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat);
}

function deckPlate(L, W, s, mat, y) {
  const g = new THREE.ShapeGeometry(outline(L, W, s), 20);
  g.rotateX(Math.PI / 2);
  mat.side = THREE.DoubleSide;
  const m = new THREE.Mesh(g, mat); m.position.y = y;
  return m;
}

/** A flat cover over the part of the hull in front of zCut (a foredeck). */
function foredeck(L, W, s, zCut, mat, y) {
  const pts = outline(L, W, s).getPoints(80).filter((v) => v.y >= zCut);
  const shape = new THREE.Shape(pts);
  const g = new THREE.ShapeGeometry(shape); g.rotateX(Math.PI / 2);
  mat.side = THREE.DoubleSide;
  const m = new THREE.Mesh(g, mat); m.position.y = y;
  return m;
}

function stripe(L, W, mat, y, s0 = 1.015, s1 = 0.97, h = 0.08) {
  const ring = outline(L, W, s0); ring.holes.push(new THREE.Path(outline(L, W, s1).getPoints(48)));
  const g = new THREE.ExtrudeGeometry(ring, { depth: h, bevelEnabled: false, curveSegments: 20 }); g.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(g, mat); m.position.y = y; return m;
}

function outboard(mat, scale = 1) {
  const g = new THREE.Group();
  const cowl = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.2, 4, 10), mat); cowl.position.y = 0.55; cowl.scale.set(1, 1, 1.25);
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.75, 0.12), mat); shaft.position.y = 0.05;
  const skeg = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.25), mat); skeg.position.set(0, -0.35, -0.02);
  const prop = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 12).rotateX(Math.PI / 2), std('#8a8f96', 0.3, { metalness: 0.8 }));
  prop.position.set(0, -0.28, -0.12);
  const tiller = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.55, 6).rotateX(Math.PI / 2), std('#2a2a2a'));
  tiller.position.set(0, 0.55, 0.42); tiller.rotation.x = -0.2;
  const band = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.05, 0.3), std('#e5483d')); band.position.y = 0.67;
  g.add(cowl, shaft, skeg, prop, tiller, band);
  g.scale.setScalar(scale);
  return g;
}

function navLights(g, L, W, y) {
  const red = std('#ff4a3a', 0.4, { emissive: '#ff2a1a', emissiveIntensity: 0.8 });
  const green = std('#3aff6a', 0.4, { emissive: '#1ad04a', emissiveIntensity: 0.8 });
  const l = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), red); l.position.set(-W * 0.3, y, L * 0.3);
  const r = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), green); r.position.set(W * 0.3, y, L * 0.3);
  g.add(l, r);
}

/** A chrome bow rail following the gunwale over the front of the boat. */
function bowRail(g, L, W, y, mat, from = 0.05, to = 0.47) {
  const half = (z) => {
    const t = (z / L + 0.5);                         // 0 stern .. 1 bow
    const pts = outline(L, W, 0.93).getPoints(80);
    let best = pts[0]; for (const p of pts) if (Math.abs(p.y - z) < Math.abs(best.y - z) && p.x >= 0) best = p;
    return Math.max(0.02, best.x) * (t > 0 ? 1 : 1);
  };
  const side = [];
  for (let i = 0; i <= 16; i++) { const z = (from + (to - from) * (i / 16)) * L; side.push(new THREE.Vector3(-half(z), y, z)); }
  const other = side.slice(0, -1).reverse().map((v) => new THREE.Vector3(-v.x, v.y, v.z));
  const curve = new THREE.CatmullRomCurve3([...side, ...other]);
  g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 80, 0.018, 6, false), mat));
  for (let i = 0; i < 16; i += 4) for (const v of [side[i], new THREE.Vector3(-side[i].x, side[i].y, side[i].z)]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.25, 6), mat); post.position.set(v.x, y - 0.12, v.z); g.add(post);
  }
}

/** Is (x, z) inside the hull outline scaled by s? (boat space, top view) */
function inHull(L, W, s, x, z) {
  const key = `${L}:${W}:${s}`;
  let poly = inHull.cache[key];
  if (!poly) poly = inHull.cache[key] = outline(L, W, s).getPoints(60);
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > z) !== (b.y > z) && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
inHull.cache = {};

// ------------------------------------------------------------------ the three boats

function skiff(c) {
  const g = new THREE.Group();
  const L = 4.0, W = 1.6;
  const faired = blenderHull(g, 'skiff', c);
  if (!faired) {
    const hull = hullShell(L, W, 0.75, phys(c.hull)); hull.position.y = 0.35; g.add(hull);
    g.add(stripe(L, W, std(c.trim, 0.5), 0.3));
    g.add(deckPlate(L, W, 0.9, std(c.deck, 0.8), 0.05));
    g.add(deckPlate(L, W, 0.6, std('#e8e2d4', 0.6), -0.4));
  }
  const wood = std('#8a5f36', 0.7);
  for (const z of [-0.7, 0.6]) { const seat = new THREE.Mesh(new THREE.BoxGeometry(W * 0.86, 0.06, 0.32), wood); seat.position.set(0, 0.3, z); g.add(seat); }
  // varnished gunwale cap
  const capRing = outline(L, W, 1.0); capRing.holes.push(new THREE.Path(outline(L, W, 0.93).getPoints(48)));
  const capGeo = new THREE.ExtrudeGeometry(capRing, { depth: 0.04, bevelEnabled: false, curveSegments: 20 }); capGeo.rotateX(Math.PI / 2);
  const cap = new THREE.Mesh(capGeo, std('#b98a58', 0.5)); cap.position.y = 0.4; if (!faired) g.add(cap); // the Blender hull has a rounded wooden rail
  // oars along the sides, a coil of rope and a bucket
  for (const s of [-1, 1]) {
    const oar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.2, 6).rotateX(Math.PI / 2), wood); oar.position.set(s * 0.5, 0.3, -0.05); g.add(oar);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, 0.45), wood); blade.position.set(s * 0.5, 0.3, 0.95); blade.rotation.y = -s * 0.08; g.add(blade);
  }
  const rope = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.04, 6, 16).rotateX(Math.PI / 2), std('#d8c49a', 1)); rope.position.set(0.3, 0.1, 1.2); g.add(rope);
  const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.24, 12), std('#3f8fa0', 0.5)); bucket.position.set(-0.4, 0.17, -1.3); g.add(bucket);
  const motor = outboard(std('#2b2f36', 0.35, { metalness: 0.4 })); motor.position.set(0, 0.1, -L / 2 - 0.1); g.add(motor);
  g.userData = {
    seat: new THREE.Vector3(0, 0.33, -0.7), length: L, width: W, motor, wake: -L / 2 - 0.3,
    float: 0.13,        // lift so the deck clears the swell (no water inside the hull)
    // where you can stand: deck height at (x, z) in boat space, or null
    walk: (x, z) => (inHull(L, W, 0.82, x, z) && z > -L / 2 + 0.35 ? 0.05 : null),
  };
  return g;
}

function runner(c) {
  const g = new THREE.Group();
  const L = 5.2, W = 1.95;
  const faired = blenderHull(g, 'runner', c, { band1: '#ffffff', rail: std('#d9dde2', 0.25, { metalness: 0.7 }) });
  if (!faired) {
    const hull = hullShell(L, W, 0.85, phys(c.hull), { taper: 0.6, rake: 0.35 }); hull.position.y = 0.45; g.add(hull);
    g.add(stripe(L, W, std(c.trim, 0.4), 0.38, 1.02, 0.97, 0.06));
    g.add(stripe(L, W, std('#ffffff', 0.4), 0.29, 1.02, 0.97, 0.03));
    g.add(deckPlate(L, W, 0.91, std(c.deck, 0.7), 0.1));
    g.add(deckPlate(L, W, 0.5, std('#e8e2d4'), -0.4));
  }
  g.add(foredeck(L, W, 0.93, L * 0.12, phys(c.hull), 0.47));
  // centre console with a curved windscreen and a wheel
  const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.75, 0.6), phys(c.hull)); consoleBox.position.set(0, 0.48, 0.35); g.add(consoleBox);
  const dash = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.05, 0.4), std('#2a2a2a')); dash.position.set(0, 0.88, 0.3); dash.rotation.x = 0.3; g.add(dash);
  const screen = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.42, 24, 1, true, -0.65, 1.3),
    new THREE.MeshPhysicalMaterial({ color: '#bfe6f2', roughness: 0.05, transparent: true, opacity: 0.4, side: THREE.DoubleSide }));
  screen.position.set(0, 1.05, -0.05); screen.rotation.x = -0.2; g.add(screen);
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.018, 6, 18), std('#1c1c1c', 0.5)); wheel.position.set(0.15, 0.98, 0.08); wheel.rotation.x = -0.9; g.add(wheel);
  // padded seats aft
  const pad = std(c.trim, 0.85);
  const bench = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, 0.22, 0.55), pad); bench.position.set(0, 0.32, -1.6); g.add(bench);
  const back = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, 0.35, 0.12), pad); back.position.set(0, 0.55, -1.9); g.add(back);
  const helm = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.45), pad); helm.position.set(0.2, 0.42, -0.25); g.add(helm);
  bowRail(g, L, W, 0.75, std('#dfe3e8', 0.15, { metalness: 1 }));
  navLights(g, L, W, 0.55);
  const motor = outboard(std('#f4f4f2', 0.35), 1.25); motor.position.set(0, 0.15, -L / 2 - 0.15); g.add(motor);
  for (const s of [-1, 1]) { const h = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.25, 8), std('#dfe3e8', 0.2, { metalness: 1 })); h.position.set(s * 0.75, 0.55, -2.25); h.rotation.x = -0.4; g.add(h); }
  g.userData = {
    seat: new THREE.Vector3(0, 0.43, -1.6), length: L, width: W, motor, wake: -L / 2 - 0.4,
    float: 0.12,
    walk: (x, z) => {
      if (!inHull(L, W, faired ? 0.8 : 0.84, x, z)) return null;
      if (Math.abs(x) < 0.52 && z > 0.02 && z < 0.7) return null;   // console
      if (z < -1.3) return null;                                     // stern bench
      if (Math.abs(x - 0.2) < 0.3 && Math.abs(z + 0.25) < 0.27) return null; // helm seat
      return z > L * 0.12 ? 0.47 : 0.1;                              // up on the foredeck, or the cockpit floor
    },
  };
  return g;
}

function cruiser(c) {
  const g = new THREE.Group();
  const L = 6.8, W = 2.5, DECK = 0.15;
  const faired = blenderHull(g, 'cruiser', c, { band1: '#f2c94c', rail: std('#d9dde2', 0.25, { metalness: 0.7 }) });
  if (!faired) {
    const hull = hullShell(L, W, 1.05, phys(c.hull), { taper: 0.55, rake: 0.3 }); hull.position.y = 0.6; g.add(hull);
    g.add(stripe(L, W, std(c.trim, 0.4), 0.5, 1.02, 0.97, 0.12));
    g.add(stripe(L, W, std('#f2c94c', 0.4), 0.33, 1.02, 0.97, 0.03));
    g.add(deckPlate(L, W, 0.92, std(c.deck, 0.75), DECK));
    g.add(deckPlate(L, W, 0.5, std('#e8e2d4'), -0.45));
  }
  g.add(foredeck(L, W, 0.93, L * 0.3, phys('#fbf8f2'), 0.62));

  // ---- cabin: walls with windows and a doorway, a roof that lifts away when you step inside
  const CX = 0.95, CZ0 = -0.45, CZ1 = 1.95, CH = 1.85;   // half-width, back, front, height above the deck
  const white = phys('#fbf8f2');
  const tint = new THREE.MeshPhysicalMaterial({ color: '#2f4f60', roughness: 0.05, metalness: 0.3, clearcoat: 1, transparent: true, opacity: 0.55 });
  const chrome = std('#dfe3e8', 0.15, { metalness: 1 });
  const cabin = new THREE.Group(); g.add(cabin);
  const upper = new THREE.Group(); g.add(upper); // everything above head height: hidden while inside
  const wallT = 0.08, len = CZ1 - CZ0;
  const box = (w, h, d, m, x, y, z, parent = cabin) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); parent.add(b); return b; };
  for (const s2 of [-1, 1]) {
    // side walls: solid below the windows, posts between them, a band above (the band hides with the roof)
    box(wallT, 1.0, len, white, s2 * CX, DECK + 0.5, (CZ0 + CZ1) / 2);
    for (const z of [CZ0 + 0.04, 0.7, CZ1 - 0.04]) box(wallT, 0.55, 0.12, white, s2 * CX, DECK + 1.28, z, upper);
    box(wallT, 0.3, len, white, s2 * CX, DECK + CH - 0.15, (CZ0 + CZ1) / 2, upper);
    for (const z of [0.3, 1.32]) box(0.02, 0.5, 0.9, tint, s2 * CX, DECK + 1.28, z, upper);
  }
  // back wall with a doorway on the right, the door swung open
  box(CX - 0.05, CH, wallT, white, -CX / 2 - 0.02, DECK + CH / 2, CZ0);
  box(0.25, CH, wallT, white, CX - 0.12, DECK + CH / 2, CZ0);
  box(0.75, 0.3, wallT, white, 0.4, DECK + CH - 0.15, CZ0, upper);
  const door = box(0.72, 1.5, 0.04, std(c.trim, 0.5), 0, 0, 0);
  door.geometry.translate(0.36, 0, 0); door.position.set(0.02, DECK + 0.77, CZ0 - 0.04); door.rotation.y = 1.9;
  // front: low wall + raked windscreen
  box(CX * 2, 0.95, wallT, white, 0, DECK + 0.475, CZ1);
  const screen = box(CX * 2 - 0.1, 0.75, 0.03, tint, 0, DECK + 1.3, CZ1 - 0.12, upper); screen.rotation.x = -0.35;
  // roof with a chrome rail, mast, radar bar and pennant
  box(CX * 2 + 0.2, 0.08, len + 0.3, std(c.trim, 0.5), 0, DECK + CH + 0.04, (CZ0 + CZ1) / 2 - 0.05, upper);
  const rail = (x0, z0, x1, z1) => { const l = Math.hypot(x1 - x0, z1 - z0); const r = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, l, 6), chrome); r.position.set((x0 + x1) / 2, DECK + CH + 0.3, (z0 + z1) / 2); r.rotation.set(Math.PI / 2, 0, -Math.atan2(x1 - x0, z1 - z0)); upper.add(r); };
  rail(-CX + 0.05, CZ0, -CX + 0.05, CZ1); rail(CX - 0.05, CZ0, CX - 0.05, CZ1); rail(-CX + 0.05, CZ1, CX - 0.05, CZ1);
  for (const [x, z] of [[-1, CZ0], [1, CZ0], [-1, CZ1], [1, CZ1]]) box(0.03, 0.28, 0.03, chrome, x * (CX - 0.05), DECK + CH + 0.17, z, upper);
  box(0.06, 0.9, 0.06, chrome, 0, DECK + CH + 0.5, 1.2, upper);
  box(0.6, 0.06, 0.12, std('#f4f4f2'), 0, DECK + CH + 0.85, 1.2, upper);
  const pennant = new THREE.Mesh(new THREE.PlaneGeometry(0.45, 0.22), std('#e5483d', 0.7, { side: THREE.DoubleSide }));
  pennant.position.set(0.26, DECK + CH + 0.82, 1.21); upper.add(pennant);

  // ---- inside the cabin
  const wood = std('#b07a4a', 0.6), cushion = std(c.trim, 0.85), linen = std('#f3ead8', 0.9);
  // V-berth bunk in the bow with a blanket and pillows
  box(CX * 2 - 0.12, 0.42, 0.6, wood, 0, DECK + 0.21, CZ1 - 0.36);
  box(CX * 2 - 0.16, 0.12, 0.56, cushion, 0, DECK + 0.48, CZ1 - 0.36);
  box(CX * 2 - 0.5, 0.05, 0.5, std('#e9c46a', 0.9), 0.15, DECK + 0.57, CZ1 - 0.36);
  for (const x of [-0.5, -0.1]) { const pil = box(0.34, 0.1, 0.22, linen, x, DECK + 0.6, CZ1 - 0.2); pil.rotation.x = -0.2; }
  // galley on the right: counter, sink, little stove with a kettle, a shelf with jars
  box(0.4, 0.9, 0.8, wood, CX - 0.26, DECK + 0.45, 0.55);
  box(0.42, 0.04, 0.82, std('#e6e1d6', 0.3), CX - 0.26, DECK + 0.92, 0.55);
  box(0.26, 0.05, 0.28, chrome, CX - 0.26, DECK + 0.93, 0.35);
  box(0.28, 0.03, 0.26, std('#2a2a2a', 0.5), CX - 0.26, DECK + 0.95, 0.75);
  const kettle = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), std('#e5483d', 0.4)); kettle.position.set(CX - 0.26, DECK + 1.03, 0.75); cabin.add(kettle);
  box(0.25, 0.03, 0.8, wood, CX - 0.16, DECK + 1.45, 0.55);
  for (let k = 0; k < 4; k++) { const jar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.11, 8), std(['#f2c94c', '#6fbf8f', '#e07a5f', '#8fd3ff'][k], 0.3)); jar.position.set(CX - 0.16, DECK + 1.52, 0.25 + k * 0.2); cabin.add(jar); }
  // dinette on the left: a table and a cushioned bench
  box(0.5, 0.05, 0.6, wood, -CX + 0.4, DECK + 0.72, 0.55);
  box(0.06, 0.7, 0.06, chrome, -CX + 0.4, DECK + 0.36, 0.55);
  box(0.36, 0.35, 0.8, wood, -CX + 0.22, DECK + 0.18, 0.55);
  box(0.36, 0.1, 0.8, cushion, -CX + 0.22, DECK + 0.4, 0.55);
  const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.035, 0.09, 10), std('#ffffff', 0.4)); mug.position.set(-CX + 0.45, DECK + 0.79, 0.45); cabin.add(mug);
  const chart = new THREE.Mesh(new THREE.PlaneGeometry(0.35, 0.25), std('#efe2c0', 0.9)); chart.rotation.x = -Math.PI / 2; chart.position.set(-CX + 0.38, DECK + 0.751, 0.68); cabin.add(chart);
  // helm at the front right: dash, wheel and a compass
  box(0.7, 0.85, 0.3, wood, 0.45, DECK + 0.42, CZ1 - 0.86);
  const dash = box(0.7, 0.04, 0.32, std('#2a2a2a', 0.5), 0.45, DECK + 0.86, CZ1 - 0.86); dash.rotation.x = 0.4;
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.02, 6, 20), std('#6b4a2e', 0.5)); wheel.position.set(0.45, DECK + 1.0, CZ1 - 1.05); wheel.rotation.x = -0.5; cabin.add(wheel);
  for (let k = 0; k < 4; k++) { const spoke = box(0.36, 0.015, 0.015, std('#6b4a2e', 0.5), 0.45, DECK + 1.0, CZ1 - 1.05); spoke.rotation.set(-0.5, 0, (k / 4) * Math.PI); }
  const compass = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), tint); compass.position.set(0.3, DECK + 0.9, CZ1 - 0.82); cabin.add(compass);
  // a warm cabin lamp
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), std('#ffe2a8', 0.4, { emissive: '#ffb84a', emissiveIntensity: 0.9 }));
  lamp.position.set(0, DECK + CH - 0.1, 0.7); upper.add(lamp);
  const cabinLight = new THREE.PointLight('#ffd9a8', 0, 4, 1.5); cabinLight.position.set(0, DECK + 1.5, 0.7); g.add(cabinLight);

  // ---- rear fishing deck
  const pad = std(c.trim, 0.85);
  box(W * 0.78, 0.25, 0.5, pad, 0, 0.4, -2.45, g);
  for (const s2 of [-1, 1]) for (const z of [-1.2, -2.0]) { const h = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.28, 8), chrome); h.position.set(s2 * 1.08, 0.72, z); h.rotation.z = s2 * 0.3; g.add(h); }
  box(0.6, 0.4, 0.4, std('#f4f4f2', 0.5), -0.6, 0.35, -1.3, g);
  box(0.62, 0.06, 0.42, std('#3f8fa0', 0.5), -0.6, 0.58, -1.3, g);
  for (let k = 0; k < 3; k++) { const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.35, 6).rotateZ(Math.PI / 2), chrome); rung.position.set(0.7, 0.2 - k * 0.22, -L / 2 - 0.08); g.add(rung); }
  bowRail(g, L, W, 0.95, chrome, 0.3, 0.47);
  navLights(g, L, W, 0.68);
  box(W * 0.8, 0.08, 0.5, std(c.deck, 0.75), 0, 0.05, -L / 2 - 0.2, g);
  const motor = new THREE.Group(); g.add(motor); // inboard engine: nothing hangs off the back

  const inCabin = (x, z) => Math.abs(x) < CX - wallT && z > CZ0 + 0.04 && z < CZ1 - 0.04;
  g.userData = {
    seat: new THREE.Vector3(0, 0.53, -2.45), length: L, width: W, motor, wake: -L / 2 - 0.5,
    float: 0.08,
    inCabin,
    setInside(v) { upper.visible = !v; cabinLight.intensity = v ? 3 : 0; },
    walk: (x, z) => {
      if (!inHull(L, W, faired ? 0.82 : 0.86, x, z)) return null;
      if (z < -2.18) return null;                                         // stern bench
      if (x > -0.92 && x < -0.28 && z > -1.52 && z < -1.08) return null;  // cooler
      const nearSide = Math.abs(Math.abs(x) - CX) < 0.1, inZ = z > CZ0 - 0.05 && z < CZ1 + 0.05;
      if (nearSide && inZ) return null;                                    // cabin side walls
      if (Math.abs(z - CZ0) < 0.09 && Math.abs(x) < CX && !(x > 0.05 && x < 0.75)) return null; // back wall except the door
      if (Math.abs(z - CZ1) < 0.09 && Math.abs(x) < CX) return null;      // front wall
      if (inCabin(x, z)) {
        if (z > CZ1 - 0.7) return null;                                    // bunk
        if (x > CX - 0.5 && z > 0.1 && z < 1.0) return null;               // galley
        if (x < -CX + 0.7 && z > 0.2 && z < 0.9) return null;              // dinette
        if (x > 0.05 && z > CZ1 - 1.05) return null;                       // helm
        return DECK;
      }
      if (z > CZ1 && Math.abs(x) < CX + 0.1) return 0.62;                  // up on the foredeck
      return DECK;                                                         // side decks and the cockpit
    },
  };
  return g;
}

const DEFAULT_COLORS = {
  skiff: { hull: '#f4efe4', trim: '#2f6d8c', deck: '#b98a58' },
  runner: { hull: '#fbfbf8', trim: '#2a9d8f', deck: '#d8c49a' },
  cruiser: { hull: '#f7f4ec', trim: '#1f4e79', deck: '#c49a68' },
};

export function createBoatModel(boat = { id: 'skiff' }) {
  const id = boat?.id && DEFAULT_COLORS[boat.id] ? boat.id : 'skiff';
  if (id === 'skiff') { // the photoreal aluminium skiff (RealSkiff.js) when it loaded; the procedural one otherwise
    const real = createRealSkiff();
    if (real) return real;
  }
  const c = { ...DEFAULT_COLORS[id], ...(boat?.colors || {}) };
  const g = id === 'runner' ? runner(c) : id === 'cruiser' ? cruiser(c) : skiff(c);
  g.userData.boatId = id;
  return g;
}

/** Back-compat: the starter skiff. */
export function createBoat() { return createBoatModel({ id: 'skiff' }); }
