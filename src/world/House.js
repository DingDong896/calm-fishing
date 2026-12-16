import * as THREE from 'three';
import { HOUSE } from './houseSpot.js';
import { mergeStatic } from '../render/staticBatch.js';
import { surface, fitSurfaceUVs } from './surfaces.js';

/**
 * The player's cottage. Interior floor = 6 m x 5 m (the 12 x 10 build grid).
 * Full walls, a roof and a beamed ceiling. Walking in keeps the house whole: the camera
 * stays inside the room (cameraBounds). Only decorate mode uses a cutaway (setCutaway):
 * the roof lifts away and the walls drop low so you can place furniture from above.
 *
 * Painted weatherboard outside, plaster inside, a clay tile roof (the same tiles as the lighthouse
 * keeper's hut), painted window frames and shutters, a plank porch and a laid stone foundation
 * (shared surfaces from surfaces.js).
 *
 * Coordinates: house-local x runs east, z south; the door is centred on the south wall.
 * cellToWorld / worldToCell convert between build-grid cells and world space.
 */
export const GRID = { w: 12, h: 10, cell: 0.5 };
const IW = GRID.w * GRID.cell, ID = GRID.h * GRID.cell;   // interior 6 x 5
const T = HOUSE.wall, WALL_H = 2.6, CUT_H = 0.75;
const DOOR_W = 1.0;

/**
 * Light bounced around the room. Indoors the only sky light comes through the windows and door and
 * has bounced off the warm plaster and floorboards before it reaches anything, so it is softer and
 * warmer than outside. Materials marked with glowsIndoors() get that inside the room's box (and only
 * there, so the outside of the cottage and furniture placed elsewhere are untouched): the sky's light
 * turned warmer and a little warm fill. Patched into three's shader text once, before anything
 * compiles; only marked materials pay for it (a few operations per pixel).
 */
const ROOM_GLOW = (() => {
  const f = (v) => v.toFixed(3);
  const c = [HOUSE.x, HOUSE.floorY + WALL_H / 2, HOUSE.z], h = [IW / 2, WALL_H / 2, ID / 2];
  return /* glsl */`
#ifdef ROOM_GLOW
{
	// world position from the view-space one (the view matrix is a rotation and a move)
	vec3 roomP = cameraPosition - vViewPosition * mat3( viewMatrix );
	vec3 roomQ = abs( roomP - vec3( ${c.map(f).join(', ')} ) ) - vec3( ${h.map(f).join(', ')} );
	float inRoom = 1.0 - smoothstep( 0.02, 0.12, max( max( roomQ.x, roomQ.y ), roomQ.z ) );
	iblIrradiance *= mix( vec3( 1.0 ), vec3( 1.04, 0.9, 0.74 ), inRoom );
	irradiance += inRoom * vec3( 0.42, 0.3, 0.19 );
}
#endif
`;
})();
if (!THREE.ShaderChunk.lights_fragment_end.includes('roomGlow')) {
  THREE.ShaderChunk.lights_fragment_end = `// roomGlow${ROOM_GLOW}${THREE.ShaderChunk.lights_fragment_end}`;
}
/** Let a material pick up the room's warm bounce light while it is inside the cottage. Returns it. */
export function glowsIndoors(material) {
  if (material && !material.defines?.ROOM_GLOW) {
    material.defines = { ...material.defines, ROOM_GLOW: '' };
    material.needsUpdate = true;
  }
  return material;
}

export function createHouse() {
  const root = new THREE.Group();
  root.position.set(HOUSE.x, HOUSE.floorY, HOUSE.z);

  const M = {
    floor: surface('floor', '#e2cfb4', { env: 0.45 }),
    siding: surface('siding', '#ece9e1'),
    paper: surface('plaster', '#f4e6d2', { side: THREE.DoubleSide, env: 0.45 }),
    trim: surface('wood', '#4d7489', { rough: 0.6, normal: 0.5 }),        // shutters and door: old blue paint
    white: surface('wood', '#f2efe7', { rough: 0.55, normal: 0.4 }),      // painted frames, corner boards, fascia
    wood: surface('wood', '#8a6f55'),
    deck: surface('wood', '#9a8167'),
    beam: surface('wood', '#6f5640', { env: 0.5 }),
    stone: surface('stone', '#cfc8ba'),
    ceiling: surface('siding', '#d2b590', { rough: 0.75, env: 0.4 }),
    pot: surface('plaster', '#b0623f', { rough: 0.9 }),
    coir: surface('canvas', '#8f7550', { rough: 1 }),
    brass: new THREE.MeshStandardMaterial({ color: '#b89452', metalness: 0.9, roughness: 0.35 }),
    iron: surface('metal', '#3a3d40', { rough: 0.5, metal: 0.6 }),
    leaf: new THREE.MeshStandardMaterial({ color: '#3f6b2e', roughness: 0.8, flatShading: true }),
    leafDark: new THREE.MeshStandardMaterial({ color: '#2f5424', roughness: 0.85, flatShading: true }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#b9d3da', roughness: 0.04, metalness: 0.1, transparent: true, opacity: 0.32 }), // no transmission: it redraws the whole scene once more
  };
  for (const m of [M.floor, M.paper, M.ceiling, M.beam]) glowsIndoors(m); // what the room is made of
  // the roof fades while it lifts away for decorating: its own copies, see-through only while fading
  const roofMat = (m) => { const c = m.clone(); c.side = THREE.DoubleSide; return c; };
  const R = { tiles: roofMat(surface('roof', '#f2e0d2')), white: roofMat(M.white), soffit: roofMat(surface('siding', '#efe4d2', { env: 0.6 })), stone: roofMat(M.stone), gable: roofMat(M.siding) };

  // ---- plinth, floor, porch
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(HOUSE.w + 0.3, 0.5, HOUSE.d + 0.3), M.stone);
  plinth.position.y = -0.26; root.add(plinth);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(IW, ID).rotateX(-Math.PI / 2), M.floor);
  floor.position.y = 0.012; floor.receiveShadow = true; root.add(floor);
  // porch: a frame with loose boards on top, small gaps between them
  const porchFrame = new THREE.Mesh(new THREE.BoxGeometry(2.56, 0.1, 1.26), M.wood);
  porchFrame.position.set(0, -0.09, HOUSE.d / 2 + 0.65); root.add(porchFrame);
  for (let k = 0; k < 9; k++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.04, 0.135), M.deck);
    b.position.set(0, -0.02 + (k % 3 === 1 ? -0.004 : 0), HOUSE.d / 2 + 0.065 + k * 0.145); root.add(b);
  }
  const step = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.45), M.stone);
  step.position.set(0, -0.2, HOUSE.d / 2 + 1.5); root.add(step);
  const mat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.02, 0.5), M.coir);
  mat.position.set(0, 0.01, HOUSE.d / 2 + 0.5); root.add(mat);

  // ---- walls: a full set (outside view) and a low cutaway set (when you're inside)
  const full = new THREE.Group(), cut = new THREE.Group();
  root.add(full, cut);
  cut.visible = false;
  const hw = HOUSE.w / 2, hd = HOUSE.d / 2;

  /** One straight wall with rectangular holes; outer face weatherboard, inner face plaster. */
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
    // groups: 0 = front/back caps, 1 = sides. Caps carry the weatherboard; the reveals are painted.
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
  // painted corner boards
  for (const [x, z] of [[hw, hd], [-hw, hd], [hw, -hd], [-hw, -hd]]) {
    for (const [set, h] of [[full, WALL_H + 0.02], [cut, CUT_H + 0.05]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, h, 0.18), M.white); post.position.set(x, h / 2, z); set.add(post);
    }
  }
  // skirting boards round the room (inside faces of the walls; the doorway left open)
  for (const [set] of [[full], [cut]]) {
    const skirt = (len, x, z, ry) => { const s = new THREE.Mesh(new THREE.BoxGeometry(len, 0.1, 0.02), M.white); s.position.set(x, 0.05, z); s.rotation.y = ry; set.add(s); };
    skirt(IW, 0, -ID / 2 + 0.01, 0);
    skirt(ID, -IW / 2 + 0.01, 0, Math.PI / 2); skirt(ID, IW / 2 - 0.01, 0, Math.PI / 2);
    const side = (IW - DOOR_W) / 2;
    skirt(side, -IW / 2 + side / 2, ID / 2 - 0.01, 0); skirt(side, IW / 2 - side / 2, ID / 2 - 0.01, 0);
  }

  // windows: frames, glass, shutters and flower boxes (full set only)
  const windowAt = (x, z, ry, y = 0.95, w = 0.9, h = 1.0) => {
    const g = new THREE.Group();
    const frame = (fw, fh, fx, fy, d = 0.08, fz = 0) => { const b = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, d), M.white); b.position.set(fx, fy, fz); g.add(b); };
    frame(w + 0.16, 0.09, 0, y + h + 0.02); frame(0.08, h, -w / 2 - 0.02, y + h / 2); frame(0.08, h, w / 2 + 0.02, y + h / 2);
    frame(w + 0.24, 0.05, 0, y - 0.02, 0.16, 0.04); // sill
    frame(0.035, h, 0, y + h / 2, 0.05); frame(w, 0.035, 0, y + h / 2, 0.05);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(w, h), M.glass); glass.position.set(0, y + h / 2, -0.02); g.add(glass);
    for (const s of [-1, 1]) {
      const sx = s * (w / 2 + 0.27);
      for (const [fy, fh] of [[y + h / 2, h + 0.05]]) {
        for (const ex of [-0.19, 0.19]) { const st = new THREE.Mesh(new THREE.BoxGeometry(0.05, fh, 0.04), M.trim); st.position.set(sx + ex, fy, 0.06); g.add(st); }
        for (const ey of [-fh / 2 + 0.03, fh / 2 - 0.03]) { const rl = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.06, 0.04), M.trim); rl.position.set(sx, fy + ey, 0.06); g.add(rl); }
      }
      for (let k = 0; k < 11; k++) { // louvres, tilted
        const slat = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.075, 0.012), M.trim);
        slat.position.set(sx, y + 0.08 + k * (h - 0.16) / 10, 0.06); slat.rotation.x = -0.6; g.add(slat);
      }
    }
    const box = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, 0.18, 0.22), M.wood); box.position.set(0, y - 0.14, 0.16); g.add(box);
    // geraniums: a mound of leaves with small clusters of flowers
    for (let k = 0; k < 9; k++) {
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.07 + (k % 3) * 0.012, 0), k % 2 ? M.leaf : M.leafDark);
      leaf.scale.y = 0.7; leaf.position.set(-w / 2 + 0.08 + k * (w - 0.16) / 8, y - 0.01 + (k % 2) * 0.02, 0.15 + (k % 3 - 1) * 0.04); leaf.rotation.y = k; g.add(leaf);
    }
    for (let k = 0; k < 6; k++) {
      const f = new THREE.Mesh(new THREE.IcosahedronGeometry(0.03, 0), FLOWERS[(k + Math.round(x)) % FLOWERS.length]);
      f.position.set(-w / 2 + 0.14 + k * (w - 0.28) / 5, y + 0.07 + (k % 2) * 0.025, 0.14 + ((k * 7) % 3 - 1) * 0.03); g.add(f);
    }
    g.position.set(x, 0, z); g.rotation.y = ry;
    full.add(g);
  };
  windowAt(-2.0, hd + 0.01, 0); windowAt(2.0, hd + 0.01, 0);
  windowAt(hw + 0.01, 0, Math.PI / 2, 1.0, 0.9, 0.95); windowAt(-hw - 0.01, 0, -Math.PI / 2, 1.0, 0.9, 0.95);

  // the front door, swung open into the room: ledged boards with a little round window
  const door = new THREE.Group();
  const DW = DOOR_W - 0.04;
  for (let k = 0; k < 6; k++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(DW / 6 - 0.006, 2.0, 0.045), M.trim);
    b.position.set(DW / 12 + k * DW / 6, 1.0, 0); door.add(b);
  }
  for (const ly of [0.25, 1.0, 1.78]) { const l = new THREE.Mesh(new THREE.BoxGeometry(DW - 0.08, 0.12, 0.03), M.trim); l.position.set(DW / 2, ly, -0.035); door.add(l); }
  const porthole = new THREE.Mesh(new THREE.CircleGeometry(0.14, 20), M.glass); porthole.position.set(DW / 2, 1.5, 0.025); door.add(porthole);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.018, 8, 24), M.brass); ring.position.set(DW / 2, 1.5, 0.03); door.add(ring);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), M.brass);
  knob.position.set(DOOR_W - 0.15, 1.0, 0.05); door.add(knob);
  door.position.set(-DOOR_W / 2, 0, hd - T / 2); door.rotation.y = -1.9; // swung inward against the wall
  full.add(door);
  const frameTop = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W + 0.24, 0.12, T + 0.06), M.white); frameTop.position.set(0, 2.11, hd - T / 2); full.add(frameTop);
  for (const s of [-1, 1]) { const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.05, T + 0.06), M.white); jamb.position.set(s * (DOOR_W / 2 + 0.04), 1.025, hd - T / 2); full.add(jamb); }

  // porch lantern on a bracket, and potted shrubs
  const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.2, 0.13),
    new THREE.MeshStandardMaterial({ color: '#fff0c8', emissive: '#ffb84a', emissiveIntensity: 0.7, roughness: 0.3 }));
  lantern.position.set(0.85, 1.98, hd + 0.16); full.add(lantern);
  const lampCap = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.1, 4).rotateY(Math.PI / 4), M.iron); lampCap.position.set(0.85, 2.13, hd + 0.16); full.add(lampCap);
  const lampBase = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.03, 0.15), M.iron); lampBase.position.set(0.85, 1.865, hd + 0.16); full.add(lampBase);
  const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.17), M.iron); bracket.position.set(0.85, 2.16, hd + 0.07); full.add(bracket);
  for (const sx of [-1.05, 1.05]) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.13, 0.3, 16), M.pot);
    pot.position.set(sx, 0.15, hd + 0.85); root.add(pot);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.02, 6, 16).rotateX(Math.PI / 2), M.pot); rim.position.set(sx, 0.3, hd + 0.85); root.add(rim);
    for (let k = 0; k < 7; k++) {
      const a = k * 2.4, r = k ? 0.13 : 0;
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(k ? 0.13 : 0.17, 1), k % 2 ? M.leaf : M.leafDark);
      b.position.set(sx + Math.cos(a) * r, 0.42 + (k ? 0.02 * (k % 3) : 0.12), hd + 0.85 + Math.sin(a) * r); b.rotation.set(k, k * 2, 0); root.add(b);
    }
  }

  // ---- roof: two tiled slopes on the wall tops, painted fascia and soffits, gable ends, chimney
  // (lifts away when you're decorating). The underside of each slope passes exactly over the outer
  // top edge of the long walls, so the slopes, walls and gables meet with no gap.
  const roof = new THREE.Group();
  const over = 0.45, ridgeH = 1.7, rw = HOUSE.w + over * 2, TH = 0.12;
  const ang = Math.atan2(ridgeH, hd), cos = Math.cos(ang), sin = Math.sin(ang);
  const run = hd + over, len = run / cos + 0.08;        // ridge to eave along the slope, a little past the ridge
  for (const s of [-1, 1]) {
    // underside line: (z 0, y WALL_H + ridgeH) -> (z s*run, y WALL_H + ridgeH - run*tan)
    const mz = s * run / 2, my = WALL_H + ridgeH - (run / 2) * Math.tan(ang);
    const slope = new THREE.Group();
    slope.position.set(0, my + cos * TH / 2, mz + s * sin * TH / 2);
    slope.rotation.x = s * ang;
    const g = new THREE.BoxGeometry(rw, TH, len);
    g.translate(0, 0, -s * 0.04); // the extra length goes over the ridge
    const tiles = new THREE.Mesh(g, [R.white, R.white, R.tiles, R.soffit, R.white, R.white]);
    tiles.userData.surfaceUV = 'roof';
    slope.add(tiles);
    // fascia board along the eave
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(rw + 0.04, 0.2, 0.04), R.white);
    fascia.position.set(0, -0.02, s * (len / 2 - 0.02) - s * 0.04); slope.add(fascia);
    // barge boards along the gable edges
    for (const e of [-1, 1]) {
      const barge = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.22, len), R.white);
      barge.position.set(e * (rw / 2 + 0.02), -0.03, -s * 0.04); slope.add(barge);
    }
    roof.add(slope);
  }
  // half-round ridge tiles
  const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, rw + 0.04, 12, 1, false, 0, Math.PI).rotateZ(Math.PI / 2), R.tiles);
  ridge.position.y = WALL_H + ridgeH + TH / cos - 0.02; roof.add(ridge);
  // gable ends: weatherboard triangles exactly under the slopes
  const gable = new THREE.Shape();
  gable.moveTo(-hd, 0); gable.lineTo(hd, 0); gable.lineTo(0, ridgeH); gable.lineTo(-hd, 0);
  for (const s of [-1, 1]) {
    const g = new THREE.Mesh(new THREE.ShapeGeometry(gable), R.gable);
    g.rotation.y = s * Math.PI / 2; g.position.set(s * (hw - 0.01), WALL_H, 0); roof.add(g);
    const vent = new THREE.Mesh(new THREE.CircleGeometry(0.2, 20), R.white); vent.rotation.y = s * Math.PI / 2; vent.position.set(s * (hw + 0.003), WALL_H + 0.62, 0); roof.add(vent);
  }
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.6, 0.55), R.stone); chimney.position.set(-1.8, WALL_H + 1.4, -0.9); roof.add(chimney);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.1, 0.68), R.stone); cap.position.set(-1.8, WALL_H + 2.22, -0.9); roof.add(cap);
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.28, 12), M.pot); pot.position.set(-1.8, WALL_H + 2.4, -0.9); roof.add(pot);
  root.add(roof);
  const roofMats = Object.values(R);

  // a boarded ceiling with two beams, seen from inside (faces down, so it's invisible from above)
  const ceiling = new THREE.Group();
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(IW, ID).rotateX(Math.PI / 2), M.ceiling);
  ceil.position.y = WALL_H - 0.01; ceiling.add(ceil);
  for (const bx of [-IW / 4, IW / 4]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.18, ID), M.beam); beam.position.set(bx, WALL_H - 0.1, 0); ceiling.add(beam);
  }
  full.add(ceiling);

  // warm light inside so the room glows, plus a soft fill
  const lamp = new THREE.PointLight('#ffd9a8', 0, 9, 1.6); lamp.position.set(0, 2.2, 0); root.add(lamp);

  // everything placed by the player goes in here (house-local space, floor at y = 0)
  const furniture = new THREE.Group(); root.add(furniture);
  fitSurfaceUVs(root, { skip: [furniture] });
  mergeStatic(root, { skip: [furniture] }); // the shell is many small parts that never move on their own

  let inside = false, cutaway = false, roofFade = 1, fading = false;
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
      if (!cutaway && roofFade > 0.995) roofFade = 1;
      const f = roofFade < 1; // see-through only while it fades (an opaque roof sorts and shades normally)
      if (f || fading) for (const m of roofMats) {
        m.opacity = roofFade;
        if (m.transparent !== f) { m.transparent = f; m.depthWrite = !f; m.needsUpdate = true; }
      }
      fading = f;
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

const FLOWERS = ['#c8323a', '#e8657a', '#f2efe6', '#d9473f'].map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, flatShading: true }));

export const INTERIOR = { w: IW, d: ID, doorW: DOOR_W };
