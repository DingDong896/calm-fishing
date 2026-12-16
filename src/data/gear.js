/**
 * Fishing gear. Pure data: the rod/reel models are built from these specs, so
 * adding new gear means adding an entry here.
 *
 * `stats` are for later tuning; gameplay will read them as upgrades land.
 * Rods can be earned through unlock rules (data/unlocks.js) or bought at the tackle shop
 * (prices and rod upgrades live in data/shop.js).
 */

/**
 * Rods
 *  length            metres
 *  baseRadius/tipRadius  blank thickness at the butt / tip (exaggerated a bit so it reads on screen)
 *  action            taper curve: <1 thick for longer ("slow", bends deep), >1 thin quickly ("fast", tip bends)
 *  flex              how far a full load bends the tip (radians, small-angle)
 *  blank/blankTip    colours along the blank; wraps = thread colour under guides; tip = painted tip
 *  grip              'cork' | 'eva' | 'wood'
 *  guides            number of line guides (plus the tip-top)
 *  startLevel/maxLevel  rod level range: a rod gains XP from catches made with it and
 *                    levels up from startLevel to maxLevel (see ROD_XP). Some fish need
 *                    a minimum rod level (fish.minRodLevel) before they'll bite.
 */
export const RODS = [
  {
    id: 'willow', name: 'Willow Starter Rod', tier: 1,
    blurb: 'A forgiving fibreglass rod. Bends deep and soaks up mistakes.',
    length: 2.3, baseRadius: 0.026, tipRadius: 0.0065, action: 0.8, flex: 1.35,
    blank: '#a8743c', blankTip: '#7b5228', wraps: '#2f5d4a', accent: '#2f5d4a', tip: '#f4efe2',
    gloss: 0.25, grip: 'cork', guides: 6, startLevel: 1, maxLevel: 3,
    stats: { power: 1.0, castDistance: 1.0, sensitivity: 1.0 },
  },
  {
    id: 'reef', name: 'Reef Runner', tier: 2,
    blurb: 'Medium-fast graphite. More backbone for stubborn fish.',
    length: 2.45, baseRadius: 0.025, tipRadius: 0.0055, action: 1.0, flex: 1.2,
    blank: '#1d5a4a', blankTip: '#123a30', wraps: '#d9b45a', accent: '#d9b45a', tip: '#f1e9d4',
    gloss: 0.15, grip: 'eva', guides: 7, startLevel: 3, maxLevel: 5,
    stats: { power: 1.2, castDistance: 1.1, sensitivity: 1.15 },
  },
  {
    id: 'midnight', name: 'Midnight Carbon', tier: 3,
    blurb: 'Feather-light carbon with a lightning-fast tip.',
    length: 2.6, baseRadius: 0.024, tipRadius: 0.0045, action: 1.3, flex: 1.05,
    blank: '#1b2030', blankTip: '#10131c', wraps: '#9fd8e6', accent: '#9fd8e6', tip: '#ffffff',
    gloss: 0.08, grip: 'eva', guides: 8, startLevel: 5, maxLevel: 8,
    stats: { power: 1.45, castDistance: 1.25, sensitivity: 1.35 },
  },
  {
    id: 'tidecaller', name: 'Tidecaller Pro', tier: 4,
    blurb: 'Woven carbon with a sea-glass finish. Built for the big blue.',
    length: 2.75, baseRadius: 0.025, tipRadius: 0.0045, action: 1.15, flex: 1.0,
    blank: '#1f6f8b', blankTip: '#134a5c', wraps: '#f2f7f9', accent: '#7fe3d6', tip: '#ffffff',
    gloss: 0.06, grip: 'eva', guides: 8, startLevel: 6, maxLevel: 9,
    stats: { power: 1.7, castDistance: 1.35, sensitivity: 1.45 },
  },
  {
    id: 'aurora', name: 'Aurora Legend', tier: 5,
    blurb: 'A shimmering one-of-a-kind blank. Legends can feel it in the water.',
    length: 2.85, baseRadius: 0.025, tipRadius: 0.004, action: 1.25, flex: 0.95,
    blank: '#5b3fa0', blankTip: '#2c1f57', wraps: '#ffd86b', accent: '#ffd86b', tip: '#fff6d8',
    gloss: 0.04, grip: 'wood', guides: 9, startLevel: 7, maxLevel: 10,
    stats: { power: 2.0, castDistance: 1.45, sensitivity: 1.6 },
  },
];

/**
 * Rod XP.
 *  toNext[level]  XP needed to go from `level` to `level + 1` (same curve for every rod;
 *                 a rod stops at its own maxLevel)
 *  catchXp        base XP per catch by rarity
 *  sizeBonus      extra XP for a fish at the top of its size range (1 = up to double)
 */
export const ROD_XP = {
  toNext: { 1: 40, 2: 55, 3: 75, 4: 100, 5: 130, 6: 165, 7: 205, 8: 250, 9: 300 },
  catchXp: { common: 6, uncommon: 14, rare: 30, legendary: 60 },
  sizeBonus: 1.0,
};

/** XP a catch is worth: rarer and bigger (for its species) gives more. */
export function catchXp(fish, cm) {
  const base = ROD_XP.catchXp[fish.rarity] ?? ROD_XP.catchXp.common;
  const [a, b] = fish.size;
  const frac = b > a ? Math.min(1, Math.max(0, (cm - a) / (b - a))) : 0;
  return Math.max(1, Math.round(base * (1 + ROD_XP.sizeBonus * frac)));
}

/** XP needed to leave `level`, or 0 if that's the rod's cap. */
export function xpToNext(rod, level) {
  return level >= rod.maxLevel ? 0 : (ROD_XP.toNext[level] ?? 0);
}

export const rodById = (id) => RODS.find((r) => r.id === id);

/**
 * Reels (spinning reels)
 *  size: overall scale; body/spool/accent: colours; knob: 'round' | 't-bar'
 */
export const REELS = [
  {
    id: 'brass', name: 'Brass Spinner', tier: 1, blurb: 'Old, honest and smooth enough.',
    size: 1.0, body: '#4a4f57', spool: '#c9a35a', accent: '#e9d9a6', knob: 'round', knobColor: '#c39a66',
    stats: { drag: 1.0, retrieve: 1.0 },
  },
  {
    id: 'tidewater', name: 'Tidewater 3000', tier: 2, blurb: 'Sealed bearings and a silky drag.',
    size: 1.05, body: '#2f3d4f', spool: '#d8dde3', accent: '#4fb3cf', knob: 't-bar', knobColor: '#1c1c1c',
    stats: { drag: 1.25, retrieve: 1.15 },
  },
  {
    id: 'storm', name: 'Stormking 5000', tier: 3, blurb: 'Carbon drag washers. Stops runs dead.',
    size: 1.12, body: '#1e2228', spool: '#e5483d', accent: '#f2c94c', knob: 't-bar', knobColor: '#e5483d',
    stats: { drag: 1.55, retrieve: 1.3 },
  },
];

/** Fishing line. color tints both the line on the spool and the line in the air. */
export const LINES = [
  { id: 'mono', name: 'Clear Mono', tier: 1, color: '#f4f4f0', opacity: 0.7, stats: { strength: 1.0, visibility: 1.0 } },
  { id: 'braid', name: 'Moss Braid', tier: 2, color: '#7fbf5a', opacity: 0.9, stats: { strength: 1.4, visibility: 1.2 } },
  { id: 'fluoro', name: 'Ghost Fluoro', tier: 3, color: '#dff4ff', opacity: 0.45, stats: { strength: 1.2, visibility: 0.6 } },
];

/** Bait. attract multiplies the bite chance per rarity; speed shortens the wait. */
export const BAITS = [
  { id: 'worm', name: 'Garden Worm', tier: 1, color: '#c46a5a', attract: { common: 1.2, uncommon: 1.0, rare: 0.8, legendary: 0.6 }, speed: 1.0 },
  { id: 'shrimp', name: 'Sweet Shrimp', tier: 2, color: '#f0a68a', attract: { common: 1.0, uncommon: 1.3, rare: 1.0, legendary: 0.9 }, speed: 1.1 },
  { id: 'spinner', name: 'Silver Spinner', tier: 3, color: '#d9dde2', attract: { common: 0.8, uncommon: 1.2, rare: 1.5, legendary: 1.6 }, speed: 0.9 },
  { id: 'squid', name: 'Glow Squid', tier: 4, color: '#9ff0e0', attract: { common: 0.6, uncommon: 1.0, rare: 1.8, legendary: 2.3 }, speed: 1.0 },
];

export const DEFAULT_LOADOUT = { rod: 'willow', reel: 'brass', line: 'mono', bait: 'worm' };

const byId = (list, id) => list.find((x) => x.id === id) || list[0];

/** Turn a loadout of ids into the full specs. */
export function resolveLoadout(l = DEFAULT_LOADOUT) {
  return { rod: byId(RODS, l.rod), reel: byId(REELS, l.reel), line: byId(LINES, l.line), bait: byId(BAITS, l.bait) };
}
