import { FISH, pickFish } from '../data/fish.js';
import { RODS, rodById, catchXp, xpToNext } from '../data/gear.js';
import { ZONES, ROD_UNLOCKS, STARTING_ZONES, zoneById } from '../data/unlocks.js';
import { evaluate, describe } from './unlockRules.js';

/** Water deeper than this (metres) counts as open sea when a locked zone falls back. */
const SEA_DEPTH = 2.5;
/** Depth (metres) at which the rare-fish bonus is at full strength (matches the shore cast scale). */
const FULL_DEPTH = 3.5;

/**
 * Rod levels, zone/rod unlocks and the zone-aware fish roll.
 * All state lives in save.data.progression (see SaveGame.js); all numbers live in
 * data/gear.js (rod levels, XP), data/fish.js (zones, minRodLevel) and data/unlocks.js.
 *
 *   const p = new Progression(save, catalog);
 *   const fish = p.rollFish({ zone: 'cove', depth: 1.8 });
 *   ... catalog.record(...); const events = p.onCatch(fish, cm, kg); hud.showProgress(events);
 */
export class Progression {
  constructor(save, catalog) {
    this.save = save;
    this.catalog = catalog;
    this.listeners = [];
    this._sanitize();
    // an existing save may already qualify for something (e.g. 20+ catches from before v2)
    this.loadEvents = { xpGained: 0, levelUp: null, unlocked: this._evaluateUnlocks() };
    this.save.save();
  }

  get data() { return this.save.data.progression; }

  // ------------------------------------------------------------------ zones

  isZoneUnlocked(zoneId) {
    return STARTING_ZONES.includes(zoneId) || this.data.unlockedZones.includes(zoneId);
  }

  /** { id, name, unlocked, hint } — hint says how to open it, e.g. "Catch 20 fish (13/20)". */
  zoneInfo(zoneId) {
    const z = zoneById(zoneId);
    if (!z) return { id: zoneId, name: zoneId, unlocked: false, hint: 'Unknown waters' };
    const unlocked = this.isZoneUnlocked(zoneId);
    return { id: z.id, name: z.name, unlocked, hint: unlocked ? 'Open' : describe(z.unlock, this._state()) };
  }

  get zones() { return ZONES.map((z) => this.zoneInfo(z.id)); }

  // ------------------------------------------------------------------ rods

  isRodUnlocked(rodId) { return this.data.unlockedRods.includes(rodId); }

  /** Progress for any rod: { id, name, level, xp, xpToNext, maxLevel, unlocked, hint }. */
  rodInfo(rodId) {
    const spec = rodById(rodId);
    if (!spec) return null;
    const unlocked = this.isRodUnlocked(rodId);
    const r = this.data.rods[rodId] || { level: spec.startLevel, xp: 0, catches: 0 };
    return {
      id: spec.id, name: spec.name, level: r.level, xp: r.xp, xpToNext: xpToNext(spec, r.level),
      maxLevel: spec.maxLevel, startLevel: spec.startLevel, catches: r.catches || 0, unlocked,
      equipped: this.save.data.loadout.rod === spec.id,
      hint: unlocked ? '' : describe(ROD_UNLOCKS[rodId], this._state()),
    };
  }

  /** The equipped rod: { id, name, level, xp, xpToNext, maxLevel } (+ a few extras). xpToNext is 0 at max level. */
  get rod() { return this.rodInfo(this.save.data.loadout.rod) || this.rodInfo('willow'); }

  get rods() { return RODS.map((r) => this.rodInfo(r.id)); }

  /** Equip an unlocked rod. Returns true if it was equipped. */
  equipRod(id) {
    if (!rodById(id) || !this.isRodUnlocked(id)) return false;
    this.save.data.loadout.rod = id; // mutate in place: game.loadout points at this object
    this.save.save();
    this.game?.modes?.get?.('shore')?.applyGear?.();
    this._emit();
    return true;
  }

  // ------------------------------------------------------------------ fishing

  /**
   * Pick the fish that bites. zone: 'shallows' | 'sea' | 'cove' | 'reef'.
   * depth: water depth in metres (0 at the shoreline); deeper favours rarer fish.
   * Only fish that live in the zone and that the equipped rod's level allows can bite.
   * A locked zone falls back to 'sea' (depth >= 2.5 m) or 'shallows'. Never returns undefined.
   */
  rollFish({ zone = 'shallows', depth = 0, attract = null } = {}, rand = Math.random) {
    const d = Math.max(0, Number(depth) || 0);
    if (!zoneById(zone) || !this.isZoneUnlocked(zone)) zone = d >= SEA_DEPTH ? 'sea' : 'shallows';
    const level = this.rod.level;
    const allowed = (z) => FISH.filter((f) => f.zones.includes(z) && (f.minRodLevel ?? 1) <= level);
    const depth01 = Math.min(1, d / FULL_DEPTH);
    const opts = attract ? { attract } : undefined;
    return pickFish(allowed(zone), depth01, rand, opts)
      || pickFish(allowed('shallows'), depth01, rand, opts)
      || commonestShallowsFish();
  }

  /**
   * Call AFTER catalog.record(). Gives the equipped rod XP, checks unlocks and saves.
   * @returns {{ xpGained:number, levelUp: null | { rodName, level }, unlocked: Array<{type:'zone'|'rod', id, name}> }}
   */
  onCatch(fish, cm /* , kg */) {
    const spec = rodById(this.save.data.loadout.rod) || rodById('willow');
    const r = this._rodRecord(spec);
    r.catches = (r.catches || 0) + 1;
    let xpGained = 0, levelUp = null;
    if (r.level < spec.maxLevel) {
      xpGained = catchXp(fish, cm);
      r.xp += xpGained;
      let need = xpToNext(spec, r.level);
      while (need > 0 && r.xp >= need) {
        r.xp -= need;
        r.level++;
        levelUp = { rodName: spec.name, level: r.level, maxed: r.level >= spec.maxLevel };
        need = xpToNext(spec, r.level);
      }
      if (r.level >= spec.maxLevel) r.xp = 0;
    }
    const unlocked = this._evaluateUnlocks();
    this.save.save();
    this._emit();
    return { xpGained, levelUp, unlocked };
  }

  /** fn(progression) is called after catches and equips (e.g. to refresh the HUD rod badge). */
  subscribe(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((f) => f !== fn); }; }

  // ------------------------------------------------------------------ internals

  _emit() { for (const fn of this.listeners) fn(this); }

  _state() {
    return {
      totalCatches: this.catalog.totalCaught,
      distinctSpecies: this.catalog.speciesCaught,
      caught: (id) => this.catalog.has(id),
      rodLevel: (id) => (this.isRodUnlocked(id) ? this.data.rods[id]?.level || 0 : 0),
    };
  }

  /** Grant every zone/rod whose rule is now met. Returns what was newly unlocked. */
  _evaluateUnlocks() {
    const out = [];
    // rods can unlock rods (rodLevel rules), so loop until nothing changes
    for (let changed = true; changed;) {
      changed = false;
      const state = this._state();
      for (const z of ZONES) {
        if (this.isZoneUnlocked(z.id) || !evaluate(z.unlock, state)) continue;
        this.data.unlockedZones.push(z.id);
        out.push({ type: 'zone', id: z.id, name: z.name });
        changed = true;
      }
      for (const spec of RODS) {
        if (this.isRodUnlocked(spec.id) || !evaluate(ROD_UNLOCKS[spec.id], state)) continue;
        this.data.unlockedRods.push(spec.id);
        this._rodRecord(spec);
        out.push({ type: 'rod', id: spec.id, name: spec.name });
        changed = true;
      }
    }
    return out;
  }

  _rodRecord(spec) {
    let r = this.data.rods[spec.id];
    if (!r) r = this.data.rods[spec.id] = { level: spec.startLevel, xp: 0, catches: 0 };
    return r;
  }

  /** Repair anything odd in the stored progression (never removes earned unlocks). */
  _sanitize() {
    const p = this.save.data.progression;
    p.rods = p.rods || {};
    p.unlockedRods = Array.isArray(p.unlockedRods) ? p.unlockedRods : [];
    p.unlockedZones = Array.isArray(p.unlockedZones) ? p.unlockedZones : [];
    for (const id of STARTING_ZONES) if (!p.unlockedZones.includes(id)) p.unlockedZones.push(id);
    for (const spec of RODS) if (!ROD_UNLOCKS[spec.id] && !p.unlockedRods.includes(spec.id)) p.unlockedRods.push(spec.id);
    for (const id of p.unlockedRods) {
      const spec = rodById(id);
      if (!spec) continue;
      const r = this._rodRecord(spec);
      r.level = Math.min(spec.maxLevel, Math.max(spec.startLevel, Math.floor(r.level) || spec.startLevel));
      r.xp = r.level >= spec.maxLevel ? 0 : Math.max(0, Number(r.xp) || 0);
    }
    const lo = this.save.data.loadout;
    if (!this.isRodUnlocked(lo.rod)) lo.rod = p.unlockedRods.find((id) => rodById(id)) || 'willow';
  }
}

function commonestShallowsFish() {
  const pool = FISH.filter((f) => f.zones.includes('shallows'));
  return pool.reduce((a, b) => (b.weight > a.weight ? b : a), pool[0] || FISH[0]);
}
