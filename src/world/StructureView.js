import * as THREE from 'three';
import { PLOT, WALL_H, pieceById, styleById } from '../data/buildPieces.js';
import { furnitureById } from '../data/furniture.js';
import { Structure, distToSeg } from '../home/Structure.js';
import { createFurnitureModel } from '../home/furnitureModels.js';
import { Home } from '../home/Home.js';
import { heightAt } from './terrain.js';
import { setBuiltHooks } from './walk.js';
import { PostFX } from '../core/PostFX.js';
import { surface, boxMapped, fitSurfaceUVs } from './surfaces.js';
import { Smoke } from '../fx/Smoke.js';

/**
 * Draws everything built with home/Structure.js and keeps it in sync.
 * Floors, walls, fences and roofs become a handful of InstancedMeshes (one per shape and surface:
 * painted boards, plaster, stone, timber, floorboards, roof tiles), coloured per instance, rebuilt
 * whenever the structure changes. Even a mansion is only a few draw calls. The textures are placed
 * in the shader from each instance's size (surfaces.js boxMapped), so a 1 m floor tile and a 2.6 m
 * wall show the same grain size and boards line up from piece to piece.
 * Decor and furniture are ordinary little models.
 * Also tells walk.js where the floors and walls are, gives the camera a box for the room
 * you're standing in, and lists speakers for the music.
 */
const T = 0.16;            // wall thickness
const FLOOR_T = 0.1;
const ROOF_Y = PLOT.y + WALL_H;
export const ROOF_STEP = 1; // one roof level = 1 m up
/** The surface each roof style is made of (surfaces.js); any other style gets clay tiles. */
const ROOFING = { red: 'tiles', slate: 'slate', thatch: 'thatch', teal: 'tin' };

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Color();
const _e = new THREE.Euler();

// ---------------------------------------------------------------- shapes
/**
 * A prism from a 2D cross-section in (z, y), x from -0.5 to 0.5. Sloped faces full colour, the rest a bit darker.
 * Two material groups: 0 the roofing (slopes and underside), 1 the upright faces (the gable triangles at
 * both ends and any vertical sides), which are boards rather than tiles.
 */
function prism(pts, bright) {
  const faces = [[], []]; // per group: positions, then colours
  const cols = [[], []];
  const tri = (grp, a, b, c, k) => { faces[grp].push(...a, ...b, ...c); for (let i = 0; i < 3; i++) cols[grp].push(k, k, k); };
  const P = (x, [z, y]) => [x, y, z];
  // ends (fan)
  for (let i = 1; i < pts.length - 1; i++) {
    tri(1, P(-0.5, pts[0]), P(-0.5, pts[i]), P(-0.5, pts[i + 1]), 0.75);
    tri(1, P(0.5, pts[0]), P(0.5, pts[i + 1]), P(0.5, pts[i]), 0.75);
  }
  // sides
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], k = bright(a, b) ? 1 : 0.75;
    const grp = a[0] === b[0] ? 1 : 0; // an upright side
    tri(grp, P(-0.5, a), P(0.5, a), P(0.5, b), k);
    tri(grp, P(-0.5, a), P(0.5, b), P(-0.5, b), k);
  }
  const pos = [...faces[0], ...faces[1]], col = [...cols[0], ...cols[1]];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2)); // worked out in the shader
  g.addGroup(0, faces[0].length / 3, 0);
  g.addGroup(faces[0].length / 3, faces[1].length / 3, 1);
  g.computeVertexNormals();
  return g;
}
const sloped = (a, b) => a[0] !== b[0] && a[1] !== b[1];
// rot 0: rises toward -z
const WEDGE = () => prism([[0.5, 0], [-0.5, 0], [-0.5, 1]], sloped);
const PEAK = () => prism([[0.5, 0], [-0.5, 0], [-0.5, 1], [0, 1.5], [0.5, 1]], sloped);
const PYRAMID = () => { const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1); g.rotateY(Math.PI / 4); g.translate(0, 0.5, 0); return g; };

export class StructureView {
  constructor(game, structure) {
    this.game = game;
    this.structure = structure;
    this.group = new THREE.Group();
    this.group.name = 'built';
    this.roofs = new THREE.Group();
    this.group.add(this.roofs);
    this.extras = new THREE.Group();   // decor + furniture models
    this.group.add(this.extras);
    game.scene.add(this.group);
    this.models = new Map();           // piece id -> { model, key }

    // one material per surface, never shared with the village (the shader places their textures)
    // the photos are darker on average than white: lift them so each style keeps its own colour
    const LIFT = { siding: 1.3, plaster: 1.3, stone: 2.1, wood: 1.9, floor: 1.7, tiles: 1.5, slate: 1.45, thatch: 1.55, tin: 1.15 };
    const mat = (kind, mode, opts = {}) => boxMapped(surface(kind, new THREE.Color(1, 1, 1).multiplyScalar(LIFT[kind]), { name: `built ${kind} ${mode}`, mode, ...opts }), mode);
    const plain = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 });
    const glass = new THREE.MeshPhysicalMaterial({ color: '#cfeef5', roughness: 0.05, transparent: true, opacity: 0.35, depthWrite: false, clearcoat: 1 });
    // the gable ends and upright sides of sloped roof pieces: weatherboards in a muted shade of the roof's colour
    const gable = boxMapped(surface('siding', new THREE.Color(0.95, 0.9, 0.84), { name: 'built gable boards', mode: 'level', vertexColors: true, side: THREE.DoubleSide }), 'level');
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const solid = (m) => ({ geo: unit, mat: m, group: this.group, shadow: true });
    const wedge = WEDGE(), peak = PEAK(), pyramid = PYRAMID();
    const plaster = mat('plaster', 'level');
    this.kinds = {
      siding: solid(mat('siding', 'level')),   // painted boards
      plaster: solid(plaster),
      // ceiling boards under roof pieces: same plaster, but they belong to the roofs (hidden with them in build mode)
      ceiling: { geo: unit, mat: plaster, group: this.roofs, shadow: true },
      stone: solid(mat('stone', 'level')),     // stone walls, flagstones, foundations
      logs: solid(mat('wood', 'level')),       // log cabin: the grain runs along the logs
      trim: solid(mat('wood', 'grain')),       // posts, frames, sills, fences
      floor: solid(mat('floor', 'level')),     // floorboards, continuous from tile to tile
      box: solid(plain),                       // hedges
      glass: { geo: unit, mat: glass, group: this.group, shadow: false },
    };
    // every roof shape in every roofing: clay tiles, slate, thatch, tin (only those in use are drawn)
    for (const roofing of new Set(Object.values(ROOFING))) {
      const flat = mat(roofing, 'level', roofing === 'tin' ? { metal: 0.35 } : {});
      const sloped = mat(roofing, 'level', { vertexColors: true, side: THREE.DoubleSide, ...(roofing === 'tin' ? { metal: 0.35 } : {}) });
      const roof = (geo, m) => ({ geo, mat: m, group: this.roofs, shadow: true });
      this.kinds[`roofbox:${roofing}`] = roof(unit, flat);
      this.kinds[`wedge:${roofing}`] = roof(wedge, [sloped, gable]);
      this.kinds[`peak:${roofing}`] = roof(peak, [sloped, gable]);
      this.kinds[`pyramid:${roofing}`] = roof(pyramid, flat);
    }
    this.meshes = {};
    this.hidden = new Set();     // piece ids drawn as a ghost elsewhere (not used yet)

    setBuiltHooks({ ground: (x, z) => this.groundAt(x, z), blocks: (x, z) => this.blocks(x, z) });
    structure.subscribe(() => this.rebuild());
    this.rebuild();
  }

  // ------------------------------------------------------------------ building the meshes
  rebuild() {
    const lists = Object.fromEntries(Object.keys(this.kinds).map((k) => [k, []]));
    const add = (kind, x, y, z, sx, sy, sz, color, ry = 0, rx = 0, rz = 0) => lists[kind].push({ x, y, z, sx, sy, sz, color, ry, rx, rz });
    const S = this.structure;
    const posts = new Map(); // wall corner posts, de-duplicated

    for (const p of S.pieces()) {
      if (p.type === 'furn') continue;
      const def = pieceById(p.type);
      if (def.kind === 'floor') this._floor(add, p);
      else if (def.kind === 'wall') this._wall(add, p, def, posts);
      else if (def.kind === 'fence') this._fence(add, p);
      else if (def.kind === 'roof') this._roof(add, p, def);
    }
    for (const [, v] of posts) add('trim', v.x, v.y0 + (v.y1 - v.y0) / 2, v.z, T + 0.04, v.y1 - v.y0, T + 0.04, v.color);

    for (const [kind, list] of Object.entries(lists)) {
      const old = this.meshes[kind];
      const k = this.kinds[kind];
      if (old && old.instanceMatrix.count >= list.length) {
        old.count = list.length;
        old.visible = list.length > 0;
        this._fill(old, list);
        continue;
      }
      if (old) { k.group.remove(old); old.dispose(); }
      const cap = Math.max(16, Math.ceil(list.length * 1.5));
      const mesh = new THREE.InstancedMesh(k.geo, k.mat, cap);
      mesh.count = list.length;
      mesh.castShadow = k.shadow; mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.visible = list.length > 0;
      this._fill(mesh, list);
      k.group.add(mesh);
      this.meshes[kind] = mesh;
    }
    this._syncModels();
    // tuck away grass and flowers under floors and garden pieces
    const S2 = this.structure;
    this.game.world?.nature?.hideUnder?.((x, z) => {
      const c = Structure.worldToCell(x, z);
      if (!c) return false;
      const h = S2.at(c.x, c.z);
      return !!(h.floor || (h.decor && h.decor.type !== 'path' && h.decor.type !== 'lamp_post'));
    });
  }

  _fill(mesh, list) {
    list.forEach((it, i) => {
      _p.set(it.x, it.y, it.z);
      _q.setFromEuler(_e.set(it.rx, it.ry, it.rz, 'YXZ'));
      _s.set(it.sx, it.sy, it.sz);
      mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
      mesh.setColorAt(i, _c.set(it.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  _floor(add, p) {
    const st = styleById('floor', p.style);
    const c = Structure.cellCentre(p.x, p.z);
    // a little colour variation per tile so big floors don't look flat
    const j = ((p.x * 73856093) ^ (p.z * 19349663)) >>> 0;
    const col = new THREE.Color(st.color).offsetHSL(0, 0, ((j % 7) - 3) * 0.012);
    // plank floors show real floorboards (seams and all); flagstones, tiles and terracotta are stone
    add(st.id === 'plank' || st.id === 'dark' ? 'floor' : 'stone', c.x, PLOT.y - FLOOR_T / 2, c.z, 1.001, FLOOR_T, 1.001, col.getHex());
    // foundation down to the ground
    const g = Math.min(heightAt(c.x - 0.5, c.z - 0.5), heightAt(c.x + 0.5, c.z + 0.5), heightAt(c.x - 0.5, c.z + 0.5), heightAt(c.x + 0.5, c.z - 0.5), heightAt(c.x, c.z));
    const top = PLOT.y - FLOOR_T, bot = g - 0.3;
    if (top > bot) add('stone', c.x, (top + bot) / 2, c.z, 0.98, top - bot, 0.98, 0x9a958c);
  }

  _wall(add, p, def, posts) {
    const st = styleById('wall', p.style);
    const [ax, az, bx, bz] = Structure.edgeEnds(p);
    const cx = (ax + bx) / 2, cz = (az + bz) / 2;
    const ry = p.d === 'h' ? 0 : Math.PI / 2;
    const face = { wood: 'siding', blue: 'siding', coral: 'siding', log: 'logs', stone: 'stone', plaster: 'plaster' }[st.id] || 'siding';
    const along = (u, y, h, len, col, thick = T, kind = col === st.trim ? 'trim' : face) => {
      // u: offset along the wall from its middle (-0.5..0.5)
      const x = cx + (p.d === 'h' ? u : 0), z = cz + (p.d === 'v' ? u : 0);
      add(kind, x, y + h / 2, z, len, h, thick, col, ry);
    };
    const y0 = PLOT.y, H = def.shape === 'half' ? 1.05 : WALL_H;
    const g = Math.min(heightAt(ax, az), heightAt(bx, bz), heightAt(cx, cz));
    if (g - 0.3 < y0) along(0, g - 0.3, y0 - (g - 0.3), 1, 0x9a958c, T + 0.02, 'stone'); // foundation
    const wall = st.color, trim = st.trim;
    if (def.shape === 'solid' || def.shape === 'half') {
      along(0, y0, H, 1, wall);
      if (st.id === 'log') for (let k = 0; k < H / 0.26 - 0.5; k++) along(0, y0 + 0.13 + k * 0.26, 0.04, 1, trim, T + 0.05);
      if (def.shape === 'half') along(0, y0 + H, 0.06, 1.02, trim, T + 0.08);
    } else if (def.shape === 'window') {
      along(0, y0, 0.9, 1, wall);
      along(0, y0 + 1.9, H - 1.9, 1, wall);
      along(-0.4, y0 + 0.9, 1.0, 0.2, wall);
      along(0.4, y0 + 0.9, 1.0, 0.2, wall);
      along(0, y0 + 0.86, 0.06, 0.7, trim, T + 0.08);                 // sill
      along(0, y0 + 1.88, 0.05, 0.64, trim, T + 0.03);
      along(-0.3, y0 + 0.9, 1.0, 0.04, trim, T + 0.03);
      along(0.3, y0 + 0.9, 1.0, 0.04, trim, T + 0.03);
      along(0, y0 + 1.38, 0.03, 0.6, trim, T * 0.5);                   // glazing bar
      along(0, y0 + 0.9, 1.0, 0.6, 0xffffff, 0.02, 'glass');
    } else if (def.shape === 'door') {
      along(-0.425, y0, H, 0.15, wall);
      along(0.425, y0, H, 0.15, wall);
      along(0, y0 + 2.1, H - 2.1, 0.7, wall);
      along(-0.34, y0, 2.1, 0.03, trim, T + 0.04);
      along(0.34, y0, 2.1, 0.03, trim, T + 0.04);
      along(0, y0 + 2.08, 0.05, 0.72, trim, T + 0.04);
    }
    if (st.id !== 'log' && def.shape !== 'half') along(0, y0, 0.1, 1, trim, T + 0.02); // skirting
    for (const [x, z] of [[ax, az], [bx, bz]]) {
      const k = `${x},${z}`, old = posts.get(k);
      const y1 = y0 + H + (def.shape === 'half' ? 0.06 : 0);
      if (!old || old.y1 < y1) posts.set(k, { x, z, y0: Math.min(g - 0.3, old?.y0 ?? Infinity), y1, color: trim });
    }
  }

  _fence(add, p) {
    const st = styleById('fence', p.style);
    const [ax, az, bx, bz] = Structure.edgeEnds(p);
    const cx = (ax + bx) / 2, cz = (az + bz) / 2, ry = p.d === 'h' ? 0 : Math.PI / 2;
    const gy = (x, z) => Math.max(heightAt(x, z), PLOT.y - 1.2);
    const base = Structure.worldToCell(cx, cz) && this.structure.hasFloor(...Object.values(Structure.worldToCell(cx, cz))) ? PLOT.y : gy(cx, cz);
    const at = (u, y, h, len, thick) => add(st.id === 'hedge' ? 'box' : 'trim', cx + (p.d === 'h' ? u : 0), y + h / 2, cz + (p.d === 'v' ? u : 0), len, h, thick, st.color, ry);
    if (st.id === 'hedge') { at(0, base - 0.2, 1.1, 1.02, 0.45); return; }
    at(-0.5, base - 0.3, 1.25, 0.08, 0.08); at(0.5, base - 0.3, 1.25, 0.08, 0.08);
    if (st.id === 'picket') {
      for (let k = 0; k < 5; k++) at(-0.4 + k * 0.2, base - 0.1, 0.95, 0.07, 0.025);
      at(0, base + 0.25, 0.05, 1, 0.03); at(0, base + 0.6, 0.05, 1, 0.03);
    } else {
      at(0, base + 0.35, 0.07, 1, 0.06); at(0, base + 0.75, 0.07, 1, 0.06);
    }
  }

  _roof(add, p, def) {
    const st = styleById('roof', p.style);
    const c = Structure.cellCentre(p.x, p.z);
    const y = ROOF_Y + (p.lvl || 0) * ROOF_STEP;
    const ry = (p.rot || 0) * Math.PI / 2;
    const r = ROOFING[st.id] || 'tiles';
    if (def.shape === 'flat') add(`roofbox:${r}`, c.x, y + 0.06, c.z, 1.04, 0.12, 1.04, st.color);
    else if (def.shape === 'slope') add(`wedge:${r}`, c.x, y, c.z, 1.02, 1, 1.02, st.color, ry);
    else if (def.shape === 'peak') add(`peak:${r}`, c.x, y, c.z, 1.02, 1, 1.02, st.color, ry);
    else add(`pyramid:${r}`, c.x, y, c.z, 1.04, 1.1, 1.04, st.color);
    // a ceiling board underneath (what you see from inside)
    add('ceiling', c.x, y - 0.02, c.z, 1, 0.04, 1, 0xf3ead8);
  }

  // ------------------------------------------------------------------ decor + furniture models
  _syncModels() {
    const S = this.structure, live = new Set();
    const ctx = this.game.home?.modelContext?.() || {};
    for (const p of S.pieces()) {
      const def = p.type === 'furn' ? null : pieceById(p.type);
      if (p.type !== 'furn' && def.kind !== 'decor') continue;
      live.add(p.id);
      const key = `${p.type}:${p.furn || ''}:${p.x}:${p.z}:${p.rot}`;
      const have = this.models.get(p.id);
      if (have && have.key === key) continue;
      if (have) this._drop(have);
      const model = p.type === 'furn' ? createFurnitureModel(p.furn, ctx) : decorModel(p.type);
      if (p.type === 'furn') {
        const f = furnitureById(p.furn);
        let [w, h] = f.footprint; if (p.rot % 2) [w, h] = [h, w];
        model.position.set(PLOT.x0 + (p.x + w / 2) * 0.5, PLOT.y, PLOT.z0 + (p.z + h / 2) * 0.5);
        model.rotation.y = Home.rotationY(p.rot);
      } else {
        const c = Structure.cellCentre(p.x, p.z);
        const onFloor = S.hasFloor(p.x, p.z);
        model.position.set(c.x, onFloor ? PLOT.y : (p.type === 'steps' ? heightAt(c.x, c.z) : Math.max(heightAt(c.x, c.z), -0.3)), c.z);
        model.rotation.y = (p.rot || 0) * Math.PI / 2;
        if (p.type === 'steps') model.userData.fitTo?.(PLOT.y - model.position.y);
      }
      if (p.type !== 'furn') fitSurfaceUVs(model); // real wood, stone and iron at their true size (furniture comes fitted)
      PostFX.shadows(model);
      this.extras.add(model);
      this.models.set(p.id, { model, key, piece: p });
    }
    for (const [id, m] of this.models) if (!live.has(id)) { this._drop(m); this.models.delete(id); }
  }

  /** Take a decor or furniture model away and free what it owns (a chimney's smoke, a decor piece's shapes). */
  _drop({ model, piece }) {
    this.extras.remove(model);
    model.userData.dispose?.();
    // decor models are made fresh for each piece; furniture may share its shapes, so it is left alone
    if (piece.type !== 'furn') model.traverse((o) => { if (o.isMesh && !o.userData.ownDispose) o.geometry?.dispose(); });
  }

  musicPositions() {
    const out = [];
    for (const { model, piece } of this.models.values()) if (piece.type === 'furn' && model.userData.musicSource) out.push(model.getWorldPosition(new THREE.Vector3()));
    return out;
  }

  update(dt, t, level = 0, kick = 0, bass = 0) {
    for (const { model } of this.models.values()) {
      model.userData.update?.(t, dt);
      if (model.userData.musicSource) model.userData.pulse?.(level, kick, bass);
    }
  }

  // ------------------------------------------------------------------ walking + camera
  groundAt(x, z) {
    const c = Structure.worldToCell(x, z);
    if (!c) return null;
    const here = this.structure.at(c.x, c.z);
    if (here.floor) return PLOT.y;
    if (here.decor?.type === 'steps') {
      // a ramp up to the floor it faces
      const g = heightAt(x, z), cc = Structure.cellCentre(c.x, c.z);
      const r = here.decor.rot || 0, dir = [[0, -1], [-1, 0], [0, 1], [1, 0]][r];
      const u = 0.5 + ((x - cc.x) * dir[0] + (z - cc.z) * dir[1]);
      return g + (PLOT.y - g) * THREE.MathUtils.clamp(u, 0, 1);
    }
    return null;
  }

  blocks(x, z) {
    const S = this.structure;
    const c = Structure.worldToCell(x, z);
    if (!c) {
      // just outside the plot: only walls on the plot's border matter
      if (x < PLOT.x0 - 0.5 || z < PLOT.z0 - 0.5 || x > PLOT.x0 + PLOT.w + 0.5 || z > PLOT.z0 + PLOT.d + 0.5) return false;
    }
    const lx = Math.floor(x - PLOT.x0), lz = Math.floor(z - PLOT.z0);
    const R = T / 2 + 0.14;
    for (let i = lx - 1; i <= lx + 1; i++) for (let j = lz - 1; j <= lz + 1; j++) for (const d of ['h', 'v']) {
      const w = S.edge(i, j, d);
      if (!w) continue;
      const [ax, az, bx, bz] = Structure.edgeEnds(w);
      if (distToSeg(x, z, ax, az, bx, bz) > R) continue;
      if (pieceById(w.type).shape === 'door') {
        const u = d === 'h' ? x - ax : z - az; // 0..1 along
        if (Math.abs(u - 0.5) < 0.3) continue;  // through the doorway
      }
      return true;
    }
    if (c) {
      const dec = S.at(c.x, c.z).decor;
      if (dec && pieceById(dec.type)?.solid) {
        const cc = Structure.cellCentre(c.x, c.z);
        if (Math.hypot(x - cc.x, z - cc.z) < 0.4) return true;
      }
      const f = S.halfMap.get(`${Math.floor((x - PLOT.x0) * 2)},${Math.floor((z - PLOT.z0) * 2)}`);
      if (f) return true;
    }
    return false;
  }

  /** Standing in a roofed room you built? Returns a camera box for it, else null. */
  roomBounds(x, z) {
    const c = Structure.worldToCell(x, z);
    if (!c || !this.structure.roofed(c.x, c.z)) return null;
    const room = this.structure.roomAt(c.x, c.z);
    if (!room || room.roofed < 0.6) return null;
    return {
      x0: PLOT.x0 + room.minX + 0.08, x1: PLOT.x0 + room.maxX + 1 - 0.08,
      z0: PLOT.z0 + room.minZ + 0.08, z1: PLOT.z0 + room.maxZ + 1 - 0.08,
      y0: PLOT.y + 0.2, y1: ROOF_Y - 0.1,
    };
  }

  setRoofsVisible(v) { this.roofs.visible = v; }
}

// ---------------------------------------------------------------- garden decor models
function decorModel(type) {
  const g = new THREE.Group();
  const M = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...extra });
  const box = (w, h, d, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); return o; };
  const cyl = (r1, r2, h, m, x = 0, y = 0, z = 0, seg = 12) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), m); o.position.set(x, y, z); g.add(o); return o; };
  if (type === 'lamp_post') {
    const iron = surface('metal', '#34393a', { rough: 0.5, metal: 0.6 });
    cyl(0.12, 0.16, 0.15, iron, 0, 0.075);
    cyl(0.045, 0.05, 2.2, iron, 0, 1.2);
    box(0.24, 0.3, 0.24, M('#fff1c4', { emissive: '#ffd27a', emissiveIntensity: 1.6 }), 0, 2.45);
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(0.02, 0.32, 0.02, iron, x * 0.125, 2.45, z * 0.125);
    box(0.3, 0.03, 0.3, iron, 0, 2.29);
    cyl(0.01, 0.22, 0.14, iron, 0, 2.68, 0, 4).rotation.y = Math.PI / 4;
    const l = new THREE.PointLight('#ffd9a0', 1.2, 7, 1.6); l.position.set(0, 2.4, 0); g.add(l);
  } else if (type === 'planter') {
    const wood = surface('wood', '#8a6a4e');
    for (const z of [-0.19, 0.19]) for (let k = 0; k < 3; k++) box(0.8, 0.125, 0.02, wood, 0, 0.07 + k * 0.13, z);
    for (const x of [-0.39, 0.39]) box(0.02, 0.4, 0.36, wood, x, 0.2, 0);
    for (const x of [-0.37, 0.37]) for (const z of [-0.17, 0.17]) box(0.05, 0.42, 0.05, surface('wood', '#6e5947'), x, 0.21, z);
    box(0.74, 0.06, 0.34, M('#3f2e20'), 0, 0.37);
    const cols = ['#ff7aa2', '#ffd25f', '#ffffff', '#b48cff', '#ff9a5f'];
    for (let i = 0; i < 9; i++) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), M(cols[i % 5]));
      s.position.set(-0.3 + (i % 5) * 0.15, 0.5 + (i % 2) * 0.05, i < 5 ? -0.06 : 0.07); g.add(s);
    }
    box(0.72, 0.12, 0.3, M('#4f8a3a'), 0, 0.45);
  } else if (type === 'steps') {
    const m = surface('wood', '#a48b72');
    const steps = [];
    for (let i = 0; i < 4; i++) steps.push(box(0.9, 0.1, 0.25, m, 0, 0, 0.375 - i * 0.25));
    g.userData.fitTo = (rise) => { const r = Math.max(0.1, rise); steps.forEach((s, i) => { s.scale.y = ((i + 1) / 4) * r / 0.1; s.position.y = ((i + 1) / 4) * r / 2; }); };
    g.userData.fitTo(0.6);
  } else if (type === 'chimney') {
    box(0.7, 4.6, 0.7, surface('stone', new THREE.Color('#c4bcae').multiplyScalar(1.6)), 0, 2.3);
    box(0.8, 0.15, 0.8, surface('stone', new THREE.Color('#9a948a').multiplyScalar(1.6)), 0, 4.6);
    cyl(0.12, 0.12, 0.3, surface('plaster', '#a8583a'), 0.1, 4.8);
    // a thin curl of wood smoke from the pot (fx/Smoke.js: one draw call per chimney)
    const smoke = new Smoke({ size: 0.7, rise: 0.85, opacity: 0.8, glow: 0 });
    smoke.mesh.position.set(0.1, 4.97, 0);
    smoke.mesh.userData.ownDispose = true;
    g.add(smoke.mesh);
    g.userData.update = (t, dt) => smoke.update(dt);
    g.userData.dispose = () => smoke.dispose();
  } else if (type === 'path') {
    const m = surface('stone', new THREE.Color('#c9c2b4').multiplyScalar(1.6));
    for (const [x, z, r] of [[-0.2, -0.22, 0.2], [0.18, 0.05, 0.22], [-0.12, 0.3, 0.17]]) cyl(r, r * 1.05, 0.06, m, x, 0.03, z, 9);
  } else if (type === 'bench') {
    const w = surface('wood', '#a48b72'), iron = surface('metal', '#2f3536', { rough: 0.5, metal: 0.6 });
    for (let i = 0; i < 3; i++) box(0.95, 0.04, 0.1, w, 0, 0.45, -0.12 + i * 0.12);
    for (let i = 0; i < 2; i++) box(0.95, 0.09, 0.03, w, 0, 0.62 + i * 0.12, -0.2);
    for (const x of [-0.42, 0.42]) { box(0.05, 0.45, 0.4, iron, x, 0.22, -0.02); box(0.05, 0.4, 0.04, iron, x, 0.65, -0.2); }
  }
  return g;
}
