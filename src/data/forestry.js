/**
 * Trees, wood and driftwood. Pure data (used by world/Forestry.js).
 *   hits     hatchet swings to fell a tree, by kind
 *   wood     logs from a felled tree (scaled a little by the tree's size)
 *   growMs   how long a planted sapling takes to become a full tree
 *   selfSeedMs  a stump nobody replants sprouts by itself after this long
 *   drift    floating driftwood: first spawn (s), time between spawns (s), most at once,
 *            drift speed toward shore (m/s), and how long one stays before washing away (s)
 */
export const FORESTRY = {
  hits: { broadleaf: 4, pine: 4, blossom: 3, palm: 3 },
  wood: { broadleaf: 5, pine: 5, blossom: 3, palm: 3 },
  names: { broadleaf: 'tree', pine: 'pine', blossom: 'blossom tree', palm: 'palm' },
  growMs: 6 * 60_000,
  selfSeedMs: 30 * 60_000,
  drift: { first: 40, every: [70, 140], max: 3, speed: 0.35, lifetime: 420 },
};
