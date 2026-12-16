/**
 * Crops. Pure data. Growing uses real timestamps, so crops keep growing while
 * the game is closed. Crops never wilt: a ready crop waits in the ground forever.
 *
 *  growMs   time from planting to ready (stages 0..3 are evenly spaced; 3 = ready)
 *  seed     the item planted (bought from the supply board, see data/supplies.js)
 *  yield    how many crops one harvest gives
 *  colors   for the 3D plants / UI: leaf and root colours
 */
export const CROPS = [
  { id: 'potato', name: 'Potato', plural: 'potatoes', seed: 'seed_potato', growMs: 3 * 60_000, yield: 3,
    blurb: 'Humble, buttery and always welcome.', colors: { leaf: '#5f8f3e', root: '#c9a66b' } },
  { id: 'carrot', name: 'Carrot', plural: 'carrots', seed: 'seed_carrot', growMs: 5 * 60_000, yield: 3,
    blurb: 'Sweet and crunchy, pulled with a satisfying pop.', colors: { leaf: '#6fae4a', root: '#f08a2c' } },
  { id: 'beet', name: 'Beet', plural: 'beets', seed: 'seed_beet', growMs: 8 * 60_000, yield: 3,
    blurb: 'Earthy, jewel-red and stains everything it touches.', colors: { leaf: '#4f8a46', root: '#9c2347' } },
];

/** Garden settings. */
export const FARM = {
  plots: 6,          // number of garden plots
  stages: 3,         // growth stages after planting (0 = just planted .. 3 = ready)
};

export const cropById = (id) => CROPS.find((c) => c.id === id);
export const cropBySeed = (seedId) => CROPS.find((c) => c.seed === seedId);
