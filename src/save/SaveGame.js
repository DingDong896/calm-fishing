import { DEFAULT_LOADOUT, RODS } from '../data/gear.js';
import { fishById, expectedWeight } from '../data/fish.js';
import { STARTING } from '../data/items.js';
import { FARM } from '../data/crops.js';
import { STARTER_FURNITURE } from '../data/furniture.js';
import { STARTER_BOAT } from '../data/boats.js';

/**
 * The single save file. Everything the player keeps lives in one plain JSON object:
 *
 *   {
 *     saveVersion: 4,
 *     createdAt, updatedAt,                 // ms timestamps
 *     catalog: { [fishId]: { count, bestKg, bestCm, first, last } },
 *     loadout: { rod, reel, line, bait },   // equipped gear ids (data/gear.js)
 *     stats:   { totalCatches,
 *                fishSold, coinsEarned, coinsSpent, mealsCooked, mealsEaten, cropsHarvested },  // v3
 *     progression: {                        // added in v2 (see progression/Progression.js)
 *       rods: { [rodId]: { level, xp, catches } },  // one entry per rod the player owns
 *       unlockedRods:  [rodId, ...],
 *       unlockedZones: [zoneId, ...],       // always includes 'shallows' and 'sea'
 *     },
 *     // added in v3 (see economy/Economy.js)
 *     coins: number,
 *     inventory: { nextUid, fish: [{ uid, type:'fish', id, cm, kg, caughtAt }], items: { [itemId]: qty } },
 *     farm: { plots: [{ cropId: null | cropId, plantedAt }] },
 *     supplies: { order: null | { items: [{ id, qty }], cost, orderedAt, arriveAt } },
 *     // added in v4 (see home/Home.js, home/DockUpgrades.js, audio/Music.js)
 *     home:  { placed: [{ uid, id, x, y, rot }], storage: { [furnitureId]: qty }, nextUid },
 *     dock:  { level },                      // 1 Little Dock, 2 Fishing Pier, 3 Harbour
 *     music: { on, volume, track },          // Island Radio power, user volume 0..1, track index
 *     boats: { owned: [boatId], equipped },  // see home/Boats.js
 *     // added in v5 (see progression/TackleShop.js)
 *     gear:  { reel: [id], line: [id], bait: [id] },   // owned tackle; rods stay in progression
 *     // progression.rods[id].upg = { luck, strength, size, cast, hookset }  (rod upgrade levels)
 *     // added in v6 (see world/Forestry.js)
 *     forest: { trees: { [treeId]: { choppedAt, plantedAt } } },   // chopped/replanted trees only
 *     build: { pieces: { [id]: piece }, seq },   // free building (home/Structure.js), added in v7
 *     boombox: null | { x, z, ry },              // where the portable boombox stands (v7)
 *     // stats.woodGathered; wood logs live in inventory.items.wood
 *   }
 *
 * Rules (from the project brief): keep it backward-compatible. When the format
 * changes, bump SAVE_VERSION and add a step to MIGRATIONS that upgrades the
 * previous version in place. Old saves are never thrown away.
 */
export const SAVE_VERSION = 7;
const KEY = 'island-fishing-save';
const LEGACY_CATALOG_KEY = 'calm-fishing-catalog-v1'; // pre-save-file catalog (step 3)

/** MIGRATIONS[n] upgrades a version-n save to version n+1. */
const MIGRATIONS = {
  // v1 -> v2: rod levels and unlocks. Catalog, loadout and stats are left exactly as they were;
  // unlocks the player already qualifies for (e.g. by total catches) are granted on load.
  1: (data) => {
    if (data.progression) return;
    data.progression = freshProgression();
    // keep whatever rod was equipped, so nobody loses gear they were using
    const rod = RODS.find((r) => r.id === data.loadout?.rod);
    if (rod && !data.progression.unlockedRods.includes(rod.id)) {
      data.progression.unlockedRods.push(rod.id);
      data.progression.rods[rod.id] = { level: rod.startLevel, xp: 0, catches: 0 };
    }
  },
  // v2 -> v3: economy (coins, bag, garden, supply orders) and its stats. Everything else is
  // untouched; past catches stay in the catalog only (they don't become bag items).
  // Players get the same starter coins and seeds as a new game.
  2: (data) => {
    const e = freshEconomy();
    if (typeof data.coins !== 'number') data.coins = e.coins;
    if (!data.inventory) data.inventory = e.inventory;
    if (!data.farm) data.farm = e.farm;
    if (!data.supplies) data.supplies = e.supplies;
    data.stats = { ...freshStats(), ...data.stats };
  },
  // v3 -> v4: the cottage (starter furniture in storage), dock level and radio settings.
  3: (data) => {
    const h = freshHome();
    if (!data.home) data.home = h.home;
    if (!data.dock) data.dock = h.dock;
    if (!data.music) data.music = h.music;
    if (!data.boats) data.boats = h.boats;
  },
  // v4 -> v5: the tackle shop. Owned reels/lines/baits start as the starter kit plus whatever
  // is already equipped, so nobody loses gear. Rod upgrades start at zero (no field needed).
  4: (data) => {
    if (data.gear) return;
    const g = freshGear();
    for (const k of Object.keys(g)) {
      const eq = data.loadout?.[k];
      if (eq && !g[k].includes(eq)) g[k].push(eq);
    }
    data.gear = g;
  },
  // v5 -> v6: trees you can chop and replant. Every tree starts standing.
  5: (data) => {
    if (!data.forest) data.forest = { trees: {} };
  },
  // v6 -> v7: free building (walls, floors, roofs on the plot by the cottage), gadgets (the boombox)
  6: (data) => {
    if (!data.build) data.build = { pieces: {}, seq: 0 };
    if (data.gear && !Array.isArray(data.gear.gadget)) data.gear.gadget = [];
    if (data.boombox === undefined) data.boombox = null;
  },
};

function freshGear() {
  return { reel: [DEFAULT_LOADOUT.reel], line: [DEFAULT_LOADOUT.line], bait: [DEFAULT_LOADOUT.bait], gadget: [] };
}

function freshHome() {
  return {
    home: { placed: [], storage: { ...STARTER_FURNITURE }, nextUid: 1 },
    dock: { level: 1 },
    music: { on: true, volume: 0.7, track: 0 },
    boats: { owned: [STARTER_BOAT], equipped: STARTER_BOAT },
  };
}

function freshStats() {
  return { totalCatches: 0, fishSold: 0, coinsEarned: 0, coinsSpent: 0, mealsCooked: 0, mealsEaten: 0, cropsHarvested: 0, woodGathered: 0 };
}

function freshEconomy() {
  return {
    coins: STARTING.coins,
    inventory: { nextUid: 1, fish: [], items: { ...STARTING.items } },
    farm: { plots: Array.from({ length: FARM.plots }, () => ({ cropId: null, plantedAt: 0 })) },
    supplies: { order: null },
  };
}

function freshProgression() {
  return {
    rods: { willow: { level: 1, xp: 0, catches: 0 } },
    unlockedRods: ['willow'],
    unlockedZones: ['shallows', 'sea'],
  };
}

function freshSave() {
  return {
    saveVersion: SAVE_VERSION,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    catalog: {},
    loadout: { ...DEFAULT_LOADOUT },
    stats: freshStats(),
    progression: freshProgression(),
    ...freshEconomy(),
    ...freshHome(),
    gear: freshGear(),
    forest: { trees: {} },
    build: { pieces: {}, seq: 0 },
    boombox: null,
  };
}

export class SaveGame {
  /** Load from localStorage (or start fresh), upgrade if needed, and fill any missing fields. */
  static load() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(KEY)); } catch { data = null; }
    if (!data || typeof data !== 'object') {
      data = freshSave();
      importLegacyCatalog(data);
    }
    data.saveVersion = data.saveVersion || 1;
    while (data.saveVersion < SAVE_VERSION && MIGRATIONS[data.saveVersion]) {
      MIGRATIONS[data.saveVersion](data);
      data.saveVersion++;
    }
    if (data.saveVersion > SAVE_VERSION) {
      console.warn(`Save is from a newer version (${data.saveVersion}); loading what we understand.`);
    }
    // fill fields added since the save was written, without touching what's there
    const base = freshSave();
    data = {
      ...base, ...data,
      catalog: data.catalog || {},
      loadout: { ...base.loadout, ...data.loadout },
      stats: { ...base.stats, ...data.stats },
      progression: {
        ...base.progression, ...data.progression,
        rods: { ...(data.progression?.rods || base.progression.rods) },
      },
      coins: typeof data.coins === 'number' ? data.coins : base.coins,
      inventory: {
        ...base.inventory, ...data.inventory,
        fish: data.inventory?.fish || [],
        items: data.inventory?.items || base.inventory.items,
      },
      farm: { ...base.farm, ...data.farm, plots: data.farm?.plots || base.farm.plots },
      supplies: { ...base.supplies, ...data.supplies },
      home: {
        ...base.home, ...data.home,
        placed: data.home?.placed || [],
        storage: data.home?.storage || base.home.storage,
      },
      dock: { ...base.dock, ...data.dock },
      music: { ...base.music, ...data.music },
      boats: { ...base.boats, ...data.boats, owned: data.boats?.owned || base.boats.owned },
      gear: { ...base.gear, ...data.gear },
      forest: { ...base.forest, ...data.forest },
      build: { ...base.build, ...data.build, pieces: data.build?.pieces || {} },
      boombox: data.boombox ?? null,
    };
    const save = new SaveGame(data);
    save.save();
    return save;
  }

  constructor(data) { this.data = data; }

  save() {
    this.data.updatedAt = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch { /* storage full or private mode */ }
  }

  /** The whole save as pretty JSON (for backups / debugging). */
  toJSON() { return JSON.stringify(this.data, null, 2); }
}

/** Bring over catches recorded by the old step-3 catalog (lengths only; weights are estimated). */
function importLegacyCatalog(data) {
  let old = null;
  try { old = JSON.parse(localStorage.getItem(LEGACY_CATALOG_KEY)); } catch { old = null; }
  if (!old) return;
  for (const [id, e] of Object.entries(old)) {
    const fish = fishById(id);
    if (!fish || !e) continue;
    data.catalog[id] = {
      count: e.count || 1,
      bestCm: e.best || fish.size[0],
      bestKg: expectedWeight(fish, e.best || fish.size[0]),
      first: e.first || Date.now(),
      last: e.first || Date.now(),
    };
    data.stats.totalCatches += e.count || 1;
  }
}
