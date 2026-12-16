import * as THREE from 'three';
import { HOUSE } from './houseSpot.js';
import { mergeStatic } from '../render/staticBatch.js';

/**
 * The player's cottage. Interior floor = 6 m x 5 m (the 12 x 10 build grid).
 * Full walls, a roof and a beamed ceiling. Walking in keeps the house whole: the camera
 * stays inside the room (cameraBounds). Only decorate mode uses a cutaway (setCutaway):
 * the roof lifts away and the walls drop low so you can place furniture from above.
 *
 * Coordinates: house-local x runs east, z south; the door is centred on the south wall.
 * cellToWorld / worldToCell convert between build-grid cells and world space.
 */
export const GRID = { w: 12, h: 10, cell: 0.5 };
const IW = GRID.w * GRID.cell, ID = GRID.h * GRID.cell;   // interior 6 x 5
const T = HOUSE.wall, WALL_H = 2.6, CUT_H = 0.75;
const DOOR_W = 1.0;

function canvasTex(w, h, draw, repeat = [1, 1]) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); t.anisotropy = 8;
  return t;
}

// warm honey floorboards with staggered joints and grain
const floorTex = () => canvasTex(512, 512, (g, w, h) => {
  const rows = 8, rh = h / rows;
  for (let r = 0; r < rows; r++) {
    let x = -((r * 97) % 180);
    while (x < w) {
      const len = 140 + ((r * 31 + x) % 90);
      const l = 52 + ((r * 13 + x * 7) % 10);
      g.fillStyle = `hsl(32, 45%, ${l}%)`; g.fillRect(x, r * rh, len, rh);
      g.strokeStyle = 'rgba(80,50,20,0.15)'; g.lineWidth = 1;
      for (let k = 0; k < 4; k++) { g.beginPath(); g.moveTo(x, r * rh + 8 + k * 14); g.bezierCurveTo(x + len * 0.3, r * rh + 4 + k * 14, x + len * 0.6, r * rh + 14 + k * 14, x + len, r * rh + 9 + k * 14); g.stroke(); }
      g.fillStyle = 'rgba(60,35,15,0.5)'; g.fillRect(x, r * rh, 2, rh);
      x += len;
    }
    g.fillStyle = 'rgba(60,35,15,0.45)'; g.fillRect(0, r * rh, w, 2);
  }
}, [3, 2.5]);

// whitewashed clapboard siding for the outside
const sidingTex = () => canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#f4efe4'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 32) {
    g.fillStyle = 'rgba(120,100,80,0.18)'; g.fillRect(0, y + 28, w, 4);
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, y, w, 2);
  }
}, [3, 2]);

// soft wallpaper with a tiny shell motif for the inside
const wallpaperTex = () => canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#f3e6cf'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(205,150,110,0.35)';
  for (let y = 16; y < h; y += 48) for (let x = (y / 48) % 2 ? 40 : 16; x < w; x += 48) {
    g.beginPath(); g.arc(x, y, 7, Math.PI, 0); g.fill();
    g.fillRect(x - 1, y, 2, 6);
  }
  g.fillStyle = 'rgba(150,110,80,0.12)';
  for (let x = 0; x < w; x += 64) g.fillRect(x, 0, 2, h);
}, [4, 2]);

// rounded terracotta shingles
const shingleTex = () => canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#b5563f'; g.fillRect(0, 0, w, h);
  const rh = 32;
  for (let r = 0; r < h / rh; r++) {
    for (let x = (r % 2) * 16 - 16; x < w; x += 32) {
      const l = 40 + ((r * 7 + x) % 12);
      g.fillStyle = `hsl(12, 52%, ${l}%)`;
      g.beginPath(); g.moveTo(x, r * rh); g.lineTo(x + 32, r * rh); g.lineTo(x + 32, r * rh + rh - 6);
      g.quadraticCurveTo(x + 16, r * rh + rh + 6, x, r * rh + rh - 6); g.fill();
      g.strokeStyle = 'rgba(60,20,10,0.35)'; g.lineWidth = 2; g.stroke();
    }
  }
}, [4, 3]);

export function createHouse() {
  const root = new THREE.Group();
  root.position.set(HOUSE.x, HOUSE.floorY, HOUSE.z);

  const M = {
    floor: new THREE.MeshStandardMaterial({ map: floorTex(), roughness: 0.75 }),
    siding: new THREE.MeshStandardMaterial({ map: sidingTex(), roughness: 0.85 }),
    paper: new THREE.MeshStandardMaterial({ map: wallpaperTex(), roughness: 0.9, side: THREE.DoubleSide }),
    trim: new THREE.MeshStandardMaterial({ color: '#2f6d8c', roughness: 0.6 }),
    wood: new THREE.MeshStandardMaterial({ color: '#8a5f3a', roughness: 0.75 }),
    stone: new THREE.MeshStandardMaterial({ color: '#a39d92', roughness: 1, flatShading: true }),
    roof: new THREE.MeshStandardMaterial({ map: shingleTex(), roughness: 0.85, side: THREE.DoubleSide, transparent: true }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#cfe9f2', roughness: 0.05, transparent: true, opacity: 0.45 }), // no transmission: it redraws the whole scene once more
    white: new THREE.MeshStandardMaterial({ color: '#fbf6ec', roughness: 0.6 }),
  };

  // ---- plinth, floor, porch
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(HOUSE.w + 0.3, 0.5, HOUSE.d + 0.3), M.stone);
  plinth.position.y = -0.26; root.add(plinth);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(IW, ID).rotateX(-Math.PI / 2), M.floor);
  floor.position.y = 0.012; floor.receiveShadow = true; root.add(floor);
  const porch = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.14, 1.3), M.wood);
  porch.position.set(0, -0.07, HOUSE.d / 2 + 0.65); root.add(porch);
  const step = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.45), M.stone);
  step.position.set(0, -0.2, HOUSE.d / 2 + 1.5); root.add(step);
  const mat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.02, 0.5), new THREE.MeshStandardMaterial({ color: '#c9a46a', roughness: 1 }));
  mat.position.set(0, 0.01, HOUSE.d / 2 + 0.5); root.add(mat);

  // ---- walls: a full set (outside view) and a low cutaway set (when you're inside)
  const full = new THREE.Group(), cut = new THREE.Group();
  root.add(full, cut);
  cut.visible = false;
  const hw = HOUSE.w / 2, hd = HOUSE.d / 2;

  /** One straight wall with rectangular holes; outer face siding, inner face wallpaper. */
  const wall = (len, height, holes, outerMat) => {
    const shape = new THREE.Shape();
    shape.moveTo(-len / 2, 0); shape.lineTo(len / 2, 0); shape.lineTo(len / 2, height); shape.lineTo(-len / 2, height); shape.lineTo(-len / 2, 0);
    for (const [cx, y0, w, h] of holes) {
      if (y0 >= height) continue;
      const top = Math.min(y0 + h, height - 0.001);
      const p = new THREE.Path();
      p.moveTo(cx - w / 2, y0); p.lineTo(cx - w / 2, top); p.lineTo(cx + w / 2, top); p.lineTo(cx + w / 2, y0); p.lineTo(cx - w / 2, y0);
      shape.holes.push(p);
    }
    const geo = new THREE.ExtrudeGeometry(shape, { depth: T, bevelEnabled: false });
    geo.translate(0, 0, -T / 2);
    // groups: 0 = front/back caps, 1 = sides. Use the caps for siding (outer, +z) and wallpaper (inner, -z).
    const mesh = new THREE.Mesh(geo, [outerMat, M.white]);
    const inner = new THREE.Mesh(new THREE.ShapeGeometry(shape), M.paper);
    inner.position.z = -T / 2 - 0.002; inner.rotation.y = Math.PI; inner.scale.x = -1;
    const g = new THREE.Group(); g.add(mesh, inner);
    return g;
  };

  const doorHole = [0, 0, DOOR_W, 2.05];
  const winS = (cx) => [cx, 0.95, 0.9, 1.0];
  const walls = [
    // [x, z, rotY, length, holes]  - each wall's outside faces away from the room
    [0, hd - T / 2, 0, HOUSE.w, [doorHole, winS(-2.0), winS(2.0)]],
    [0, -hd + T / 2, Math.PI, HOUSE.w, []],
    [hw - T / 2, 0, Math.PI / 2, HOUSE.d - 2 * T, [[0, 1.0, 0.9, 0.95]]],
    [-hw + T / 2, 0, -Math.PI / 2, HOUSE.d - 2 * T, [[0, 1.0, 0.9, 0.95]]],
  ];
  for (const [x, z, ry, len, holes] of walls) {
    for (const [set, h] of [[full, WALL_H], [cut, CUT_H]]) {
      const w = wall(len, h, holes, M.siding);
      w.position.set(x, 0, z); w.rotation.y = ry;
      set.add(w);
    }
  }
  // corner posts and a top band of trim
  for (const [x, z] of [[hw, hd], [-hw, hd], [hw, -hd], [-hw, -hd]]) {
    for (const [set, h] of [[full, WALL_H + 0.05], [cut, CUT_H + 0.05]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, h, 0.2), M.trim); post.position.set(x, h / 2, z); set.add(post);
    }
  }

  // windows: frames, glass, shutters and flower boxes (full set only)
  const windowAt = (x, z, ry, y = 0.95, w = 0.9, h = 1.0) => {
    const g = new THREE.Group();
    const frame = (fw, fh, fx, fy) => { const b = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, 0.08), M.white); b.position.set(fx, fy, 0); g.add(b); };
    frame(w + 0.12, 0.07, 0, y); frame(w + 0.12, 0.07, 0, y + h); frame(0.07, h, -w / 2, y + h / 2); frame(0.07, h, w / 2, y + h / 2);
    frame(0.04, h, 0, y + h / 2); frame(w, 0.04, 0, y + h / 2);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(w, h), M.glass); glass.position.set(0, y + h / 2, 0); g.add(glass);
    for (const s of [-1, 1]) {
      const sh = new THREE.Mesh(new THREE.BoxGeometry(0.42, h + 0.05, 0.04), M.trim);
      sh.position.set(s * (w / 2 + 0.25), y + h / 2, 0.06); g.add(sh);
      for (let k = 0; k < 5; k++) { const slat = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.02, 0.05), M.white); slat.position.set(s * (w / 2 + 0.25), y + 0.15 + k * (h - 0.3) / 4, 0.085); g.add(slat); }
    }
    const box = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, 0.18, 0.22), M.wood); box.position.set(0, y - 0.12, 0.16); g.add(box);
    const blooms = ['#ff8fb0', '#ffd34a', '#ffffff', '#ff7a5c'];
    for (let k = 0; k < 7; k++) {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshStandardMaterial({ color: blooms[k % 4], roughness: 0.7 }));
      f.position.set(-w / 2 + 0.1 + k * (w - 0.2) / 6, y + 0.03 + (k % 2) * 0.04, 0.17); g.add(f);
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 5), new THREE.MeshStandardMaterial({ color: '#4f9a3e', roughness: 0.8 }));
      leaf.scale.y = 0.6; leaf.position.set(-w / 2 + 0.15 + k * (w - 0.25) / 6, y - 0.02, 0.2); g.add(leaf);
    }
    g.position.set(x, 0, z); g.rotation.y = ry;
    full.add(g);
  };
  windowAt(-2.0, hd + 0.01, 0); windowAt(2.0, hd + 0.01, 0);
  windowAt(hw + 0.01, 0, Math.PI / 2, 1.0, 0.9, 0.95); windowAt(-hw - 0.01, 0, -Math.PI / 2, 1.0, 0.9, 0.95);

  // the front door, swung open into the room, with a little round window
  const door = new THREE.Group();
  const panel = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W - 0.04, 2.0, 0.06), M.trim);
  panel.position.set((DOOR_W - 0.04) / 2, 1.0, 0); door.add(panel);
  const porthole = new THREE.Mesh(new THREE.CircleGeometry(0.14, 16), M.glass); porthole.position.set((DOOR_W - 0.04) / 2, 1.5, 0.035); door.add(porthole);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), new THREE.MeshStandardMaterial({ color: '#c9a35a', metalness: 0.9, roughness: 0.25 }));
  knob.position.set(DOOR_W - 0.15, 1.0, 0.05); door.add(knob);
  door.position.set(-DOOR_W / 2, 0, hd - T / 2); door.rotation.y = -1.9; // swung inward against the wall
  full.add(door);
  const frameTop = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W + 0.2, 0.1, T + 0.04), M.white); frameTop.position.set(0, 2.1, hd - T / 2); full.add(frameTop);

  // porch lantern and potted plants
  const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.16),
    new THREE.MeshStandardMaterial({ color: '#ffd98a', emissive: '#ffb84a', emissiveIntensity: 0.7, roughness: 0.4 }));
  lantern.position.set(0.85, 2.0, hd + 0.12); full.add(lantern);
  for (const sx of [-1.05, 1.05]) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.14, 0.3, 12), new THREE.MeshStandardMaterial({ color: '#c46a4a', roughness: 0.8 }));
    pot.position.set(sx, 0.15, hd + 0.85); root.add(pot);
    const bush = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), new THREE.MeshStandardMaterial({ color: '#4f9a3e', roughness: 0.8 }));
    bush.position.set(sx, 0.45, hd + 0.85); root.add(bush);
  }

  // ---- roof: two shingled slopes, gable ends, chimney (lifts away when you're inside)
  const roof = new THREE.Group();
  const over = 0.45, ridgeH = 1.7, rw = HOUSE.w + over * 2, rd = HOUSE.d / 2 + over;
  const slopeLen = Math.hypot(rd, ridgeH);
  const ang = Math.atan2(ridgeH, rd);
  for (const s of [-1, 1]) {
    const slope = new THREE.Mesh(new THREE.BoxGeometry(rw, 0.1, slopeLen), M.roof);
    slope.position.set(0, WALL_H + ridgeH / 2, s * rd / 2);
    slope.rotation.x = s * ang;
    roof.add(slope);
  }
  const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, rw, 8).rotateZ(Math.PI / 2), M.trim);
  ridge.position.y = WALL_H + ridgeH + 0.03; roof.add(ridge);
  const gable = new THREE.Shape();
  gable.moveTo(-HOUSE.d / 2, 0); gable.lineTo(HOUSE.d / 2, 0); gable.lineTo(0, ridgeH); gable.lineTo(-HOUSE.d / 2, 0);
  for (const s of [-1, 1]) {
    const g = new THREE.Mesh(new THREE.ShapeGeometry(gable), new THREE.MeshStandardMaterial({ map: M.siding.map, roughness: 0.85, side: THREE.DoubleSide, transparent: true }));
    g.rotation.y = Math.PI / 2; g.position.set(s * (hw - 0.01), WALL_H, 0); roof.add(g);
    const vent = new THREE.Mesh(new THREE.CircleGeometry(0.22, 16), M.trim); vent.rotation.y = s * Math.PI / 2; vent.position.set(s * (hw + 0.005), WALL_H + 0.6, 0); roof.add(vent);
  }
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.4, 0.55), M.stone); chimney.position.set(-1.8, WALL_H + 1.4, -0.9); roof.add(chimney);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.1, 0.68), M.stone); cap.position.set(-1.8, WALL_H + 2.15, -0.9); roof.add(cap);
  root.add(roof);
  const roofMats = [M.roof]; roof.traverse((o) => { if (o.isMesh && o.material.transparent && !roofMats.includes(o.material)) roofMats.push(o.material); });

  // a planked ceiling with two beams, seen from inside (faces down, so it's invisible from above)
  const ceilMat = new THREE.MeshStandardMaterial({ map: M.floor.map, color: '#f3e6cf', roughness: 0.85 });
  const ceiling = new THREE.Group();
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(IW, ID).rotateX(Math.PI / 2), ceilMat);
  ceil.position.y = WALL_H - 0.01; ceiling.add(ceil);
  for (const bx of [-IW / 4, IW / 4]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, ID), M.wood); beam.position.set(bx, WALL_H - 0.09, 0); ceiling.add(beam);
  }
  full.add(ceiling);

  // warm light inside so the room glows, plus a soft fill
  const lamp = new THREE.PointLight('#ffd9a8', 0, 9, 1.6); lamp.position.set(0, 2.2, 0); root.add(lamp);

  // everything placed by the player goes in here (house-local space, floor at y = 0)
  const furniture = new THREE.Group(); root.add(furniture);
  mergeStatic(root, { skip: [furniture] }); // the shell is many small parts that never move on their own

  let inside = false, cutaway = false, roofFade = 1;
  const camBox = {
    x0: HOUSE.x - IW / 2, x1: HOUSE.x + IW / 2, z0: HOUSE.z - ID / 2, z1: HOUSE.z + ID / 2,
    y0: HOUSE.floorY, y1: HOUSE.floorY + WALL_H - 0.2,
  };
  return {
    root, furniture,
    get inside() { return inside; },
    /** The player is in the room: lights on. The house stays whole (roof and walls). */
    setInside(v) { inside = v; },
    /** Decorate mode: lift the roof and drop the walls so you can see in from above. */
    setCutaway(v) {
      if (v === cutaway) return;
      cutaway = v;
      full.visible = !v; cut.visible = v;
    },
    /** World box the third-person camera must stay inside while you're indoors. */
    cameraBounds() { return camBox; },
    update(dt) {
      roofFade += ((cutaway ? 0 : 1) - roofFade) * Math.min(1, dt * 6);
      for (const m of roofMats) m.opacity = roofFade;
      roof.visible = roofFade > 0.02;
      roof.position.y = (1 - roofFade) * 1.5; // lifts up as it fades
      lamp.intensity = inside || cutaway ? 6 : 0;
    },
    /** World position of a build-grid cell's corner (x, y in cells). */
    cellToLocal(x, y) { return new THREE.Vector3(-IW / 2 + x * GRID.cell, 0, -ID / 2 + y * GRID.cell); },
    /** Cell under a world point, or null if outside the room. */
    worldToCell(wx, wz) {
      const lx = wx - HOUSE.x + IW / 2, lz = wz - HOUSE.z + ID / 2;
      if (lx < 0 || lz < 0 || lx >= IW || lz >= ID) return null;
      return { x: Math.floor(lx / GRID.cell), y: Math.floor(lz / GRID.cell) };
    },
    /** Is a world point inside the room (not the walls)? */
    contains(wx, wz) { return Math.abs(wx - HOUSE.x) < IW / 2 && Math.abs(wz - HOUSE.z) < ID / 2; },
  };
}

export const INTERIOR = { w: IW, d: ID, doorW: DOOR_W };
