import { RODS, REELS, LINES, BAITS, rodById, DEFAULT_LOADOUT } from '../data/gear.js';
import { GEAR_PRICES, UPGRADES, GADGETS, upgradeById, upgradeCost } from '../data/shop.js';

const LISTS = { reel: REELS, line: LINES, bait: BAITS };

/**
 * The tackle shop: buy rods, reels, lines and bait, equip them, and buy rod upgrades.
 * State:
 *   save.data.gear = { reel: [ids], line: [ids], bait: [ids] }   (owned; added in save v5)
 *   save.data.progression.unlockedRods / rods[id].upg = { luck, strength, size, cast, hookset }
 * Coins go through economy.wallet. game.gear applies the equipped rod's upgrades.
 */
export class TackleShop {
  constructor(game) {
    this.game = game;
    this.save = game.save;
    this.listeners = [];
    const g = (this.save.data.gear ||= {});
    for (const kind of Object.keys(LISTS)) {
      const ids = Array.isArray(g[kind]) ? g[kind].filter((id) => LISTS[kind].some((x) => x.id === id)) : [];
      if (!ids.includes(DEFAULT_LOADOUT[kind])) ids.unshift(DEFAULT_LOADOUT[kind]);
      const eq = this.save.data.loadout[kind];
      if (eq && LISTS[kind].some((x) => x.id === eq) && !ids.includes(eq)) ids.push(eq); // never lose equipped gear
      g[kind] = ids;
    }
    g.gadget = Array.isArray(g.gadget) ? g.gadget.filter((id) => GADGETS.some((x) => x.id === id)) : [];
  }

  get coins() { return this.game.economy.wallet.coins; }
  get progression() { return this.game.progression; }

  // ------------------------------------------------------------------ rods
  rodPrice(id) { return GEAR_PRICES.rod[id] ?? 0; }

  /** Every rod with its shop state. */
  get rods() {
    return RODS.map((spec) => {
      const info = this.progression.rodInfo(spec.id);
      const price = this.rodPrice(spec.id);
      return { spec, info, price, owned: info.unlocked, canBuy: !info.unlocked && this.coins >= price };
    });
  }

  buyRod(id) {
    const spec = rodById(id);
    if (!spec || this.progression.isRodUnlocked(id)) return false;
    const price = this.rodPrice(id);
    if (!this._spend(price)) return false;
    const p = this.progression.data;
    p.unlockedRods.push(id);
    p.rods[id] ||= { level: spec.startLevel, xp: 0, catches: 0 };
    this._changed({ type: 'bought', kind: 'rod', id, name: spec.name, price });
    return true;
  }

  // ------------------------------------------------------------------ reels, lines, bait
  owns(kind, id) { return this.save.data.gear[kind]?.includes(id); }
  price(kind, id) { return GEAR_PRICES[kind]?.[id] ?? 0; }

  /** Shop list for 'reel' | 'line' | 'bait'. */
  items(kind) {
    return LISTS[kind].map((spec) => {
      const owned = this.owns(kind, spec.id), price = this.price(kind, spec.id);
      return { spec, price, owned, equipped: this.save.data.loadout[kind] === spec.id, canBuy: !owned && this.coins >= price };
    });
  }

  buy(kind, id) {
    const spec = LISTS[kind]?.find((x) => x.id === id);
    if (!spec || this.owns(kind, id)) return false;
    const price = this.price(kind, id);
    if (!this._spend(price)) return false;
    this.save.data.gear[kind].push(id);
    this._changed({ type: 'bought', kind, id, name: spec.name, price });
    return true;
  }

  equip(kind, id) {
    if (kind === 'rod') { const ok = this.progression.equipRod(id); if (ok) this._changed({ type: 'equipped', kind, id }); return ok; }
    if (!this.owns(kind, id)) return false;
    this.save.data.loadout[kind] = id; // mutate in place: game.loadout points at this object
    this._changed({ type: 'equipped', kind, id });
    return true;
  }

  /** Gadgets (the boombox): [{ spec, price, owned, canBuy }]. */
  get gadgets() {
    return GADGETS.map((spec) => {
      const owned = this.save.data.gear.gadget.includes(spec.id);
      return { spec, price: spec.price, owned, canBuy: !owned && this.coins >= spec.price };
    });
  }

  buyGadget(id) {
    const spec = GADGETS.find((x) => x.id === id);
    if (!spec || this.save.data.gear.gadget.includes(id)) return false;
    if (!this._spend(spec.price)) return false;
    this.save.data.gear.gadget.push(id);
    this._changed({ type: 'bought', kind: 'gadget', id, name: spec.name, price: spec.price });
    return true;
  }

  // ------------------------------------------------------------------ rod upgrades
  upgradeLevels(rodId) {
    const r = this.progression.data.rods[rodId];
    const upg = (r && r.upg) || {};
    return Object.fromEntries(UPGRADES.map((u) => [u.id, Math.max(0, Math.min(u.max, Math.floor(Number(upg[u.id]) || 0)))]));
  }

  /** [{ up, level, max, next: cost | null, canBuy }] for a rod. */
  upgrades(rodId) {
    const spec = rodById(rodId), lv = this.upgradeLevels(rodId), owned = this.progression.isRodUnlocked(rodId);
    return UPGRADES.map((up) => {
      const level = lv[up.id], next = level < up.max ? upgradeCost(up, spec, level + 1) : null;
      return { up, level, max: up.max, next, canBuy: owned && next != null && this.coins >= next };
    });
  }

  buyUpgrade(rodId, upId) {
    const spec = rodById(rodId), up = upgradeById(upId);
    if (!spec || !up || !this.progression.isRodUnlocked(rodId)) return false;
    const r = this.progression.data.rods[rodId];
    if (!r) return false;
    r.upg ||= {};
    const level = this.upgradeLevels(rodId)[upId];
    if (level >= up.max) return false;
    const cost = upgradeCost(up, spec, level + 1);
    if (!this._spend(cost)) return false;
    r.upg[upId] = level + 1;
    this._changed({ type: 'upgraded', rod: rodId, upgrade: upId, level: level + 1, price: cost });
    return true;
  }

  // ------------------------------------------------------------------ internals
  _spend(n) {
    if (!this.game.economy.wallet.spend(n)) return false;
    this.save.data.stats.coinsSpent = (this.save.data.stats.coinsSpent || 0) + n;
    return true;
  }

  subscribe(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((f) => f !== fn); }; }

  _changed(ev) {
    this.save.save();
    this.game.modes?.get?.('shore')?.applyGear?.();
    for (const fn of this.listeners) fn(ev);
  }
}
