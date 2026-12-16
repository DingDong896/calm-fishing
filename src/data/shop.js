/**
 * The tackle shop: prices for gear and the rod upgrade tracks. Pure data.
 *
 * Rods are also still earned for free through their unlock rules (data/unlocks.js);
 * buying one just gets it sooner. Reels, lines and baits are bought once and kept.
 *
 * Rod upgrades are bought per rod (each rod keeps its own). Every track has levels
 * 1..max; level n costs round(base * TIER_COST[rod.tier] * growth^(n-1)).
 *   luck      rarer fish: multiplies the bite chance of uncommon/rare/legendary fish
 *   strength  rod power: the fish pulls less and tires sooner
 *   size      bigger fish: a chance per level to roll the size twice and keep the bigger
 *   cast      cast distance
 *   hookset   a longer window to strike when a fish bites
 */
export const GEAR_PRICES = {
  rod: { willow: 0, reef: 450, midnight: 1400, tidecaller: 3200, aurora: 7500 },
  reel: { brass: 0, tidewater: 320, storm: 1100 },
  line: { mono: 0, braid: 160, fluoro: 420 },
  bait: { worm: 0, shrimp: 90, spinner: 340, squid: 1200 },
};

/** Gadgets: handy things that aren't fishing gear. */
export const GADGETS = [
  { id: 'boombox', name: 'Island Boombox', tier: 1, price: 350,
    blurb: 'A portable speaker. Press P to put it down anywhere: the beach, the dock, a friend\'s house. P again beside it picks it up.' },
];

export const UPGRADES = [
  { id: 'luck', name: 'Lucky Charm', icon: '☘', blurb: 'Rarer fish bite more often.', max: 5, base: 80, growth: 1.7,
    effect: (n) => `Rare fish +${n * 15}% · legendary +${n * 20}%` },
  { id: 'strength', name: 'Power Wraps', icon: '✊', blurb: 'More backbone: fish pull less and tire sooner.', max: 5, base: 70, growth: 1.65,
    effect: (n) => `Rod power +${n * 8}%` },
  { id: 'size', name: 'Trophy Hook', icon: '★', blurb: 'Bigger fish of every kind.', max: 5, base: 90, growth: 1.7,
    effect: (n) => `${n * 12}% chance of an extra-big fish` },
  { id: 'cast', name: 'Slick Guides', icon: '➶', blurb: 'Cast farther, out into deeper water.', max: 5, base: 50, growth: 1.55,
    effect: (n) => `Cast distance +${n * 5}%` },
  { id: 'hookset', name: 'Sharp Hooks', icon: '⚓', blurb: 'More time to strike when a fish bites.', max: 5, base: 55, growth: 1.6,
    effect: (n) => `Strike window +${n * 10}%` },
];

/** Upgrades cost more on better rods. */
export const TIER_COST = { 1: 1, 2: 1.6, 3: 2.4, 4: 3.4, 5: 4.6 };

export const upgradeById = (id) => UPGRADES.find((u) => u.id === id);

/** Price of buying `level` (1..max) of an upgrade on a rod. */
export function upgradeCost(up, rod, level) {
  return Math.round(up.base * (TIER_COST[rod.tier] || 1) * up.growth ** (level - 1));
}

/** Rod spec with its upgrades applied (stats multiplied; luck / sizeBias / hookWindow added). */
export function applyRodUpgrades(rod, upg = {}) {
  const n = (id) => Math.max(0, Math.min(upgradeById(id).max, Math.floor(Number(upg?.[id]) || 0)));
  const L = n('luck');
  return {
    ...rod,
    stats: {
      ...rod.stats,
      power: rod.stats.power * (1 + 0.08 * n('strength')),
      castDistance: rod.stats.castDistance * (1 + 0.05 * n('cast')),
    },
    luck: { common: 1, uncommon: 1 + 0.08 * L, rare: 1 + 0.15 * L, legendary: 1 + 0.2 * L },
    sizeBias: 0.12 * n('size'),
    hookWindow: 1 + 0.1 * n('hookset'),
    upgrades: { luck: L, strength: n('strength'), size: n('size'), cast: n('cast'), hookset: n('hookset') },
  };
}
