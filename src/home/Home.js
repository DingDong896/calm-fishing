import { FURNITURE, HOME_GRID, DOORWAY, furnitureById } from '../data/furniture.js';
import { FISH, fishById } from '../data/fish.js';
import { ruleState, evaluateRule, describeRule } from './homeRules.js';

/**
 * The cottage: furniture bought, kept in storage and placed on a floor grid.
 * State lives in save.data.home = { placed: [{ uid, id, x, y, rot }], storage: { id: qty }, nextUid }.
 *
 * Grid: 12 x 10 cells of 0.5 m. Cell (0,0) is the north-west corner; x runs east, y runs south.
 * The door is in the middle of the south wall; doorway cells (x 5-6, y 8-9) take rugs only.
 *
 * rot = quarter turns clockwise seen from above. The model's front faces:
 *   rot 0 -> south (+z), rot 1 -> west (-x), rot 2 -> north (-z), rot 3 -> east (+x)
 *   (three.js: object.rotation.y = -rot * Math.PI / 2, see Home.rotationY)
 * x, y of a placed item = the min corner of its footprint after rotation.
 *
 * Layers: 'rug' can't overlap rugs; 'object' can't overlap objects (may stand on rugs);
 * 'wall' hangs with its back against the north (rot 0), east (rot 1) or west (rot 3) wall,
 * and can't overlap other wall items. The south wall has the door and windows: no wall items.
 */
export class Home {
  constructor(save, economy, progression) {
    this.save = save;
    this.economy = economy;
    this.progression = progression;
    this.listeners = [];
    const h = this.data;
    h.placed = Array.isArray(h.placed) ? h.placed.filter((p) => furnitureById(p.id)) : [];
    h.storage = h.storage && typeof h.storage === 'object' ? h.storage : {};
    const maxUid = h.placed.reduce((m, p) => Math.max(m, p.uid || 0), 0);
    if (!(h.nextUid > maxUid)) h.nextUid = maxUid + 1;
  }

  get data() { return this.save.data.home; }
  get grid() { return { ...HOME_GRID }; }
  get furniture() { return FURNITURE; }

  /** three.js rotation.y for a rot value. */
  static rotationY(rot) { return -((rot | 0) & 3) * Math.PI / 2; }

  // ------------------------------------------------------------------ queries

  placed() { return this.data.placed.map((p) => ({ ...p })); }

  storage() {
    return Object.entries(this.data.storage).filter(([id, q]) => q > 0 && furnitureById(id)).map(([id, qty]) => ({ id, qty }));
  }

  /** How many of an item you own (placed + in storage). */
  owned(id) { return (this.data.storage[id] || 0) + this.data.placed.filter((p) => p.id === id).length; }

  stored(id) { return this.data.storage[id] || 0; }

  /** [w, h] in cells after rotation. */
  footprint(id, rot = 0) {
    const f = furnitureById(id);
    if (!f) return [1, 1];
    const [w, h] = f.footprint;
    return (rot & 1) ? [h, w] : [w, h];
  }

  /** Cells covered by an item at x, y, rot. */
  cells(id, x, y, rot = 0) {
    const [w, h] = this.footprint(id, rot);
    const out = [];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) out.push([x + i, y + j]);
    return out;
  }

  /** Centre of a placement in metres from the grid's north-west corner: { x, z }. */
  centre(id, x, y, rot = 0) {
    const [w, h] = this.footprint(id, rot);
    const c = HOME_GRID.cell;
    return { x: (x + w / 2) * c, z: (y + h / 2) * c };
  }

  /** Can this item go here? ignoreUid = the item being moved (so it doesn't collide with itself). */
  canPlace(id, x, y, rot = 0, ignoreUid = null) {
    const f = furnitureById(id);
    if (!f || !Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(rot) || rot < 0 || rot > 3) return false;
    const [w, h] = this.footprint(id, rot);
    const G = HOME_GRID;
    if (x < 0 || y < 0 || x + w > G.w || y + h > G.h) return false;

    if (f.layer === 'wall') {
      // back against a wall: rot 0 north, rot 1 east (faces west), rot 3 west (faces east)
      if (rot === 0 && y !== 0) return false;
      if (rot === 1 && x + w !== G.w) return false;
      if (rot === 3 && x !== 0) return false;
      if (rot === 2) return false;
    }
    const mine = new Set(this.cells(id, x, y, rot).map(([i, j]) => `${i},${j}`));
    if (f.layer !== 'rug') {
      for (const k of mine) {
        const [i, j] = k.split(',').map(Number);
        if (i >= DOORWAY.x0 && i <= DOORWAY.x1 && j >= DOORWAY.y0 && j <= DOORWAY.y1) return false;
      }
    }
    for (const p of this.data.placed) {
      if (p.uid === ignoreUid) continue;
      const other = furnitureById(p.id);
      if (!other || other.layer !== f.layer) continue;
      if (this.cells(p.id, p.x, p.y, p.rot).some(([i, j]) => mine.has(`${i},${j}`))) return false;
    }
    return true;
  }

  /**
   * Helper for placement UIs: the nearest valid wall position for a wall item near cell (x, y),
   * as { x, y, rot } or null. Tries the closest wall first.
   */
  snapWall(id, x, y, ignoreUid = null) {
    const G = HOME_GRID;
    const opts = [];
    for (const rot of [0, 1, 3]) {
      const [w, h] = this.footprint(id, rot);
      if (rot === 0) for (let i = 0; i + w <= G.w; i++) opts.push({ x: i, y: 0, rot });
      if (rot === 1) for (let j = 0; j + h <= G.h; j++) opts.push({ x: G.w - w, y: j, rot });
      if (rot === 3) for (let j = 0; j + h <= G.h; j++) opts.push({ x: 0, y: j, rot });
    }
    opts.sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
    return opts.find((o) => this.canPlace(id, o.x, o.y, o.rot, ignoreUid)) || null;
  }

  // ------------------------------------------------------------------ changes

  /** Place one from storage. Returns the new uid, or null. */
  place(id, x, y, rot = 0) {
    if (this.stored(id) < 1 || !this.canPlace(id, x, y, rot)) return null;
    this._take(id);
    const uid = this.data.nextUid++;
    this.data.placed.push({ uid, id, x, y, rot });
    this._changed({ type: 'placed', uid, id });
    return uid;
  }

  move(uid, x, y, rot) {
    const p = this.data.placed.find((q) => q.uid === uid);
    if (!p) return false;
    rot = rot ?? p.rot;
    if (!this.canPlace(p.id, x, y, rot, uid)) return false;
    Object.assign(p, { x, y, rot });
    this._changed({ type: 'moved', uid, id: p.id });
    return true;
  }

  /** Put a placed item back into storage. */
  pickUp(uid) {
    const i = this.data.placed.findIndex((q) => q.uid === uid);
    if (i < 0) return false;
    const [p] = this.data.placed.splice(i, 1);
    this.data.storage[p.id] = (this.data.storage[p.id] || 0) + 1;
    this._changed({ type: 'pickedUp', uid, id: p.id });
    return true;
  }

  // ------------------------------------------------------------------ shop

  isUnlocked(id) {
    const f = furnitureById(id);
    return !!f && evaluateRule(f.unlock, this._state());
  }

  unlockHint(id) {
    const f = furnitureById(id);
    return f && !this.isUnlocked(id) ? describeRule(f.unlock, this._state()) : '';
  }

  /** { ok, reason } for the shop button. */
  canBuy(id) {
    const f = furnitureById(id);
    if (!f) return { ok: false, reason: 'Unknown item' };
    if (!this.isUnlocked(id)) return { ok: false, reason: this.unlockHint(id) };
    if (this.economy.wallet.coins < f.price) return { ok: false, reason: `You need ${f.price - this.economy.wallet.coins} more coins` };
    return { ok: true, reason: '' };
  }

  /** Buy one into storage. */
  buy(id) {
    const f = furnitureById(id);
    if (!this.canBuy(id).ok) return false;
    if (!this.economy.wallet.spend(f.price)) return false;
    this.save.data.stats.coinsSpent = (this.save.data.stats.coinsSpent || 0) + f.price;
    this.data.storage[id] = (this.data.storage[id] || 0) + 1;
    this._changed({ type: 'bought', id, name: f.name, price: f.price });
    return true;
  }

  /** Context for furnitureModels: { caughtFish: [fish data], heaviest: { fish, kg } | null }. */
  modelContext() {
    const cat = this.save.data.catalog || {};
    const caughtFish = FISH.filter((f) => cat[f.id]);
    let heaviest = null;
    for (const [id, e] of Object.entries(cat)) {
      const fish = fishById(id);
      if (fish && (!heaviest || e.bestKg > heaviest.kg)) heaviest = { fish, kg: e.bestKg };
    }
    return { caughtFish, heaviest };
  }

  /** Placed items that play music (speakers, record players). */
  musicSources() { return this.placed().filter((p) => furnitureById(p.id)?.music); }

  subscribe(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((f) => f !== fn); };
  }

  // ------------------------------------------------------------------ internals

  _state() { return ruleState(this.save, null, this.progression); }

  _take(id) {
    const left = (this.data.storage[id] || 0) - 1;
    if (left > 0) this.data.storage[id] = left; else delete this.data.storage[id];
  }

  _changed(ev) {
    this.save.save();
    for (const fn of this.listeners) { try { fn(ev, this); } catch (e) { console.error(e); } }
  }
}
