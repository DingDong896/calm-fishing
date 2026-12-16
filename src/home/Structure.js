import { PLOT, PIECES, STYLES, MATERIALS, SAW, pieceById, pieceCost } from '../data/buildPieces.js';
import { furnitureById } from '../data/furniture.js';
import { HOUSE } from '../world/houseSpot.js';

/**
 * Free building on the plot by the cottage: floors, walls, windows, doors, roofs, fences,
 * garden decor, and your furniture inside whatever you build.
 *
 * State: save.data.build = { pieces: { [id]: piece }, seq }
 *   piece = { id, type, style?, x, z, d?, rot?, by }
 *     type   a PIECES id ('floor', 'wall', 'roof_slope', 'lamp_post' ...) or 'furn' for furniture
 *     x, z   plot cell (walls/fences: the edge's start point; d 'h' runs +x, 'v' runs +z)
 *     furn   { furn: furnitureId, x, z } on the 0.5 m half-grid (hx, hz) with rot 0..3
 *
 * Every change is an op, applied through apply(op):
 *   { op: 'add', piece }   { op: 'remove', id }
 * Ops carry their own piece ids made of the builder's id and a counter ('me-12'), so when
 * online play arrives, everyone's ops can be sent around and applied in any order on
 * every island without clashing: two people can build the same house at the same time.
 * Checks (room, materials) happen in the build*() helpers before an op is made; apply()
 * itself only refuses an op that no longer fits (someone else got there first).
 */
const FURN_OBJ = (id) => furnitureById(id)?.layer === 'object';

export class Structure {
  /**
   * @param save   SaveGame
   * @param bag    { count(id), add(id, n), remove(id, n) }  (economy.inventory)
   * @param home   game.home (furniture storage), optional
   * @param opts   { owner: builder id for new pieces, isBlocked(x, z): scenery in the way }
   */
  constructor(save, bag, home = null, opts = {}) {
    this.save = save;
    this.bag = bag;
    this.home = home;
    this.owner = opts.owner || 'me';
    this.isBlocked = opts.isBlocked || (() => false);
    this.listeners = [];
    const b = (save.data.build ||= { pieces: {}, seq: 0 });
    if (!b.pieces || typeof b.pieces !== 'object') b.pieces = {};
    b.seq = Math.max(0, Math.floor(Number(b.seq) || 0));
    // drop anything broken or unknown (old or hand-edited saves never crash the game)
    for (const [id, p] of Object.entries(b.pieces)) if (!this._valid(p) || p.id !== id) delete b.pieces[id];
    this._index();
  }

  get data() { return this.save.data.build; }
  pieces() { return Object.values(this.data.pieces); }
  get count() { return Object.keys(this.data.pieces).length; }

  // ------------------------------------------------------------------ grid helpers
  static cellCentre(x, z) { return { x: PLOT.x0 + x + 0.5, z: PLOT.z0 + z + 0.5 }; }
  static worldToCell(wx, wz) {
    const x = Math.floor(wx - PLOT.x0), z = Math.floor(wz - PLOT.z0);
    return x >= 0 && z >= 0 && x < PLOT.w && z < PLOT.d ? { x, z } : null;
  }
  /** Nearest cell edge to a world point: { x, z, d }. */
  static worldToEdge(wx, wz) {
    const lx = wx - PLOT.x0, lz = wz - PLOT.z0;
    const fx = lx - Math.floor(lx), fz = lz - Math.floor(lz);
    const dx = Math.min(fx, 1 - fx), dz = Math.min(fz, 1 - fz);
    const e = dz < dx
      ? { x: Math.floor(lx), z: Math.round(lz), d: 'h' }
      : { x: Math.round(lx), z: Math.floor(lz), d: 'v' };
    return Structure.edgeInPlot(e) ? e : null;
  }
  static edgeInPlot(e) {
    return e.d === 'h' ? e.x >= 0 && e.x < PLOT.w && e.z >= 0 && e.z <= PLOT.d
      : e.z >= 0 && e.z < PLOT.d && e.x >= 0 && e.x <= PLOT.w;
  }
  /** World endpoints of an edge. */
  static edgeEnds(e) {
    const ax = PLOT.x0 + e.x, az = PLOT.z0 + e.z;
    return e.d === 'h' ? [ax, az, ax + 1, az] : [ax, az, ax, az + 1];
  }

  /** The cottage stands on part of the plot: nothing can be built over it (or its porch). */
  static onCottage(wx, wz, pad = 0.2) {
    return Math.abs(wx - HOUSE.x) < HOUSE.w / 2 + pad && Math.abs(wz - HOUSE.z) < HOUSE.d / 2 + 1.2 + pad;
  }
  /**
   * The way to the front door: a 2 m strip from the porch step straight out to the plot's south edge
   * (plot cells x 11-12, z 12-15). Nothing that blocks walking may go there, nor a wall across it
   * (walls along its sides are fine). Pieces already saved there still load: only new ones are refused.
   */
  static onDoorPath(wx, wz) {
    return Math.abs(wx - HOUSE.x) < 0.95 && wz > HOUSE.z + HOUSE.d / 2 + 1.1;
  }

  // ------------------------------------------------------------------ lookups
  _index() {
    this.cellMap = new Map();   // "x,z" -> { floor, roof, decor }
    this.edgeMap = new Map();   // "x,z,d" -> wall/fence piece
    this.halfMap = new Map();   // "hx,hz" -> furn piece (solid furniture)
    this.rugMap = new Map();
    for (const p of this.pieces()) this._indexAdd(p);
  }
  _slot(p) { const k = pieceById(p.type)?.kind; return k === 'floor' ? 'floor' : k === 'roof' ? 'roof' : 'decor'; }
  _indexAdd(p) {
    if (p.type === 'furn') { for (const k of this.furnCells(p)) (FURN_OBJ(p.furn) ? this.halfMap : this.rugMap).set(k, p); return; }
    const kind = pieceById(p.type).kind;
    if (kind === 'wall' || kind === 'fence') { this.edgeMap.set(`${p.x},${p.z},${p.d}`, p); return; }
    const k = `${p.x},${p.z}`, c = this.cellMap.get(k) || {};
    c[this._slot(p)] = p; this.cellMap.set(k, c);
  }
  _indexRemove(p) {
    if (p.type === 'furn') { for (const k of this.furnCells(p)) { this.halfMap.get(k) === p && this.halfMap.delete(k); this.rugMap.get(k) === p && this.rugMap.delete(k); } return; }
    const kind = pieceById(p.type).kind;
    if (kind === 'wall' || kind === 'fence') { this.edgeMap.delete(`${p.x},${p.z},${p.d}`); return; }
    const c = this.cellMap.get(`${p.x},${p.z}`);
    if (c) delete c[this._slot(p)];
  }

  at(x, z) { return this.cellMap.get(`${x},${z}`) || {}; }

  /** Is anything built on the cell at this world point (floor, decor)? */
  coversPoint(wx, wz) {
    const c = Structure.worldToCell(wx, wz);
    if (!c) return false;
    const here = this.at(c.x, c.z);
    return !!(here.floor || here.decor);
  }
  edge(x, z, d) { return this.edgeMap.get(`${x},${z},${d}`) || null; }
  hasFloor(x, z) { return !!this.at(x, z).floor; }

  /** Half-grid cells a furniture piece covers. */
  furnCells(p) {
    const f = furnitureById(p.furn);
    if (!f) return [];
    let [w, h] = f.footprint; if (p.rot % 2) [w, h] = [h, w];
    const out = [];
    for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) out.push(`${p.x + i},${p.z + j}`);
    return out;
  }

  // ------------------------------------------------------------------ materials
  /** { planks: 3 } -> can the bag pay it? */
  canAfford(cost) { return Object.entries(cost).every(([k, v]) => this.bag.count(k) >= v); }
  /** What's missing for a cost: { glass: 2 } (empty when affordable). */
  missing(cost) {
    const out = {};
    for (const [k, v] of Object.entries(cost)) { const need = v - this.bag.count(k); if (need > 0) out[k] = need; }
    return out;
  }
  materials() { return Object.fromEntries(MATERIALS.map((m) => [m, this.bag.count(m)])); }

  /** Saw wood logs into planks at the build bench. Returns planks made. */
  saw(logs = 1) {
    const n = Math.min(Math.floor(logs), this.bag.count('wood'));
    if (n < SAW.logs) return 0;
    const batches = Math.floor(n / SAW.logs);
    this.bag.remove('wood', batches * SAW.logs);
    this.bag.add('planks', batches * SAW.planks);
    this._changed({ type: 'sawn', planks: batches * SAW.planks });
    return batches * SAW.planks;
  }

  // ------------------------------------------------------------------ can it go here?
  /** Why a piece can't go somewhere ('' = it fits). Doesn't check materials. */
  whyNot(p) {
    const def = p.type === 'furn' ? null : pieceById(p.type);
    if (p.type === 'furn') {
      const f = furnitureById(p.furn);
      if (!f || f.layer === 'wall') return 'That can only hang inside the cottage';
      for (const k of this.furnCells(p)) {
        const [hx, hz] = k.split(',').map(Number);
        const cx = Math.floor(hx / 2), cz = Math.floor(hz / 2);
        if (hx < 0 || hz < 0 || cx >= PLOT.w || cz >= PLOT.d || !this.hasFloor(cx, cz)) return 'Furniture needs a floor under it';
        if (FURN_OBJ(p.furn) && Structure.onDoorPath(PLOT.x0 + (hx + 0.5) / 2, PLOT.z0 + (hz + 0.5) / 2)) return 'Keep the way to the front door clear';
        if ((FURN_OBJ(p.furn) ? this.halfMap : this.rugMap).has(k)) return 'Something is already there';
        if (FURN_OBJ(p.furn) && this.at(cx, cz).decor) return 'Something is already there';
      }
      if (FURN_OBJ(p.furn) && this._furnCrossesWall(p)) return 'It would go through a wall';
      return '';
    }
    if (!def) return 'Unknown piece';
    if (def.kind === 'wall' || def.kind === 'fence') {
      if (!Structure.edgeInPlot(p)) return 'Outside your building plot';
      const [ax, az, bx, bz] = Structure.edgeEnds(p);
      if (Structure.onCottage((ax + bx) / 2, (az + bz) / 2, 0)) return 'The cottage is in the way';
      if (Structure.onDoorPath((ax + bx) / 2, (az + bz) / 2)) return 'Keep the way to the front door clear';
      if (this.edge(p.x, p.z, p.d)) return 'There is already a wall there';
      if (this.isBlocked((ax + bx) / 2, (az + bz) / 2)) return 'A tree or rock is in the way: chop it first';
      return '';
    }
    if (p.x < 0 || p.z < 0 || p.x >= PLOT.w || p.z >= PLOT.d) return 'Outside your building plot';
    const c = Structure.cellCentre(p.x, p.z);
    if (Structure.onCottage(c.x, c.z, def.kind === 'roof' ? -0.6 : 0)) return 'The cottage is in the way';
    if (def.kind !== 'roof' && Structure.onDoorPath(c.x, c.z)) return 'Keep the way to the front door clear'; // a roof overhead is fine
    const here = this.at(p.x, p.z);
    if (here[this._slot(p)]) return def.kind === 'floor' ? 'There is already a floor there' : def.kind === 'roof' ? 'There is already a roof there' : 'Something is already there';
    if (this.isBlocked(c.x, c.z)) return 'A tree or rock is in the way: chop it first';
    if (def.kind === 'decor' && def.solid && this._furnOnCell(p.x, p.z)) return 'Furniture is in the way';
    return '';
  }

  _furnOnCell(cx, cz) {
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) if (this.halfMap.has(`${cx * 2 + i},${cz * 2 + j}`)) return true;
    return false;
  }

  /** Does solid furniture straddle a wall line inside its footprint? */
  _furnCrossesWall(p) {
    const cells = this.furnCells(p).map((k) => k.split(',').map(Number));
    const set = new Set(cells.map(([a, b]) => `${a},${b}`));
    for (const [hx, hz] of cells) {
      // neighbour to the east / south in another 1 m cell, with a wall between
      if (set.has(`${hx + 1},${hz}`) && (hx + 1) % 2 === 0 && this._blocksEdge({ x: (hx + 1) / 2, z: Math.floor(hz / 2), d: 'v' })) return true;
      if (set.has(`${hx},${hz + 1}`) && (hz + 1) % 2 === 0 && this._blocksEdge({ x: Math.floor(hx / 2), z: (hz + 1) / 2, d: 'h' })) return true;
    }
    return false;
  }
  _blocksEdge(e) { const w = this.edge(e.x, e.z, e.d); return !!w && pieceById(w.type)?.shape !== 'door'; }

  // ------------------------------------------------------------------ building (checks, pays, makes the op)
  /**
   * Build one piece: { type, style, x, z, d?, rot? } or { type: 'furn', furn, x, z, rot }.
   * Returns { ok, why, id }. Pays materials (or takes the furniture out of storage).
   */
  build(spec) {
    const p = { ...spec, rot: (spec.rot | 0) & 3, by: this.owner };
    if (!this._valid({ ...p, id: 'x' })) return { ok: false, why: 'Unknown piece' };
    const why = this.whyNot(p);
    if (why) return { ok: false, why };
    if (p.type === 'furn') {
      if (!this.home || this.home.stored(p.furn) < 1) return { ok: false, why: 'None in storage: buy more at the furniture shop' };
      this.home._take(p.furn);
    } else {
      const cost = pieceCost(p.type, p.style);
      if (!this.canAfford(cost)) return { ok: false, why: 'Not enough materials: order more from the supply board', missing: this.missing(cost) };
      for (const [k, v] of Object.entries(cost)) this.bag.remove(k, v);
    }
    p.id = `${this.owner}-${++this.data.seq}`;
    this.apply({ op: 'add', piece: p });
    if (p.type === 'furn') this.home?._changed({ type: 'placedOutside', id: p.furn });
    return { ok: true, id: p.id };
  }

  /** Take a piece down: materials back in the bag (furniture back to storage). Furniture on a floor comes off first. */
  takeDown(id) {
    const p = this.data.pieces[id];
    if (!p) return false;
    if (p.type === 'floor' || pieceById(p.type)?.kind === 'floor') {
      // anything standing on this floor goes back to storage too
      for (const f of this.pieces().filter((q) => q.type === 'furn' && this.furnCells(q).some((k) => {
        const [hx, hz] = k.split(',').map(Number); return Math.floor(hx / 2) === p.x && Math.floor(hz / 2) === p.z;
      }))) this.takeDown(f.id);
    }
    if (p.type === 'furn') {
      if (this.home) { this.home.data.storage[p.furn] = (this.home.data.storage[p.furn] || 0) + 1; }
    } else {
      for (const [k, v] of Object.entries(pieceCost(p.type, p.style))) this.bag.add(k, v);
    }
    this.apply({ op: 'remove', id });
    if (p.type === 'furn') this.home?._changed({ type: 'pickedUpOutside', id: p.furn });
    return true;
  }

  /** The piece under a world point for a given layer preference (for hover / take down). */
  pieceAt(wx, wz, prefer = ['furn', 'decor', 'wall', 'roof', 'floor']) {
    const cell = Structure.worldToCell(wx, wz);
    const edge = Structure.worldToEdge(wx, wz);
    const near = edge && (() => { const [ax, az, bx, bz] = Structure.edgeEnds(edge); return Math.hypot(wx - (ax + bx) / 2, wz - (az + bz) / 2) < 0.6 && distToSeg(wx, wz, ax, az, bx, bz) < 0.22; })();
    for (const layer of prefer) {
      if (layer === 'wall' && near) { const w = this.edge(edge.x, edge.z, edge.d); if (w) return w; }
      if (!cell) continue;
      if (layer === 'furn') {
        const hx = Math.floor((wx - PLOT.x0) * 2), hz = Math.floor((wz - PLOT.z0) * 2);
        const f = this.halfMap.get(`${hx},${hz}`) || this.rugMap.get(`${hx},${hz}`);
        if (f) return f;
      }
      const c = this.at(cell.x, cell.z);
      if (layer === 'decor' && c.decor) return c.decor;
      if (layer === 'roof' && c.roof) return c.roof;
      if (layer === 'floor' && c.floor) return c.floor;
    }
    return null;
  }

  // ------------------------------------------------------------------ ops
  /** Apply an op (local or, later, from another player). Returns true if it changed anything. */
  apply(op) {
    if (op?.op === 'add') {
      const p = op.piece;
      if (!this._valid(p) || this.data.pieces[p.id] || this.whyNot(p)) return false;
      this.data.pieces[p.id] = p;
      this._indexAdd(p);
    } else if (op?.op === 'remove') {
      const p = this.data.pieces[op.id];
      if (!p) return false;
      this._indexRemove(p);
      delete this.data.pieces[op.id];
    } else return false;
    this._changed({ type: 'op', op });
    return true;
  }

  _valid(p) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string') return false;
    if (!Number.isInteger(p.x) || !Number.isInteger(p.z)) return false;
    if (p.type === 'furn') return !!furnitureById(p.furn);
    const def = pieceById(p.type);
    if (!def) return false;
    if ((def.kind === 'wall' || def.kind === 'fence') && p.d !== 'h' && p.d !== 'v') return false;
    if (def.styleOf && !STYLES[def.styleOf].some((s) => s.id === p.style)) p.style = STYLES[def.styleOf][0].id;
    return true;
  }

  // ------------------------------------------------------------------ rooms (for walking, the camera and lights)
  /** Is a 1 m cell under a roof? */
  roofed(x, z) { return !!this.at(x, z).roof; }

  /**
   * The room around a cell: flood fill over floor cells without crossing walls (doorways are
   * openings, so a doorway joins rooms: what counts is the roofed area you're standing in).
   * Returns { cells, minX, maxX, minZ, maxZ, roofed } in plot cells, or null.
   */
  roomAt(x, z) {
    if (!this.hasFloor(x, z)) return null;
    const seen = new Set([`${x},${z}`]), q = [[x, z]];
    let minX = x, maxX = x, minZ = z, maxZ = z, roofed = 0;
    while (q.length && seen.size < 600) {
      const [cx, cz] = q.pop();
      if (this.roofed(cx, cz)) roofed++;
      minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minZ = Math.min(minZ, cz); maxZ = Math.max(maxZ, cz);
      for (const [nx, nz, e] of [[cx + 1, cz, { x: cx + 1, z: cz, d: 'v' }], [cx - 1, cz, { x: cx, z: cz, d: 'v' }],
        [cx, cz + 1, { x: cx, z: cz + 1, d: 'h' }], [cx, cz - 1, { x: cx, z: cz, d: 'h' }]]) {
        const k = `${nx},${nz}`;
        if (seen.has(k) || !this.hasFloor(nx, nz)) continue;
        const w = this.edge(e.x, e.z, e.d);
        if (w && pieceById(w.type)?.kind === 'wall') continue; // walls (even doorways) bound the room
        seen.add(k); q.push([nx, nz]);
      }
    }
    return { cells: seen, minX, maxX, minZ, maxZ, roofed: roofed / seen.size };
  }

  // ------------------------------------------------------------------ events
  subscribe(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((f) => f !== fn); }; }

  /** Run many builds/take-downs as one change (one save, one redraw). */
  batch(fn) {
    this._batch = (this._batch || 0) + 1;
    try { return fn(); } finally {
      if (--this._batch === 0 && this._pending) { const ev = this._pending; this._pending = null; this._changed(ev); }
    }
  }

  _changed(ev) {
    if (this._batch) { this._pending = { type: 'batch', last: ev }; return; }
    this.bag.flush?.();
    this.save.save();
    for (const fn of this.listeners) { try { fn(ev, this); } catch (e) { console.error(e); } }
  }
}

export function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

export { PIECES, STYLES };
