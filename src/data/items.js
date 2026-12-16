import { CROPS } from './crops.js';
import { RECIPES } from './recipes.js';

/**
 * Every stackable item (everything in the bag that isn't a fish). Pure data.
 *  kind       'crop' | 'seed' | 'pantry' | 'meal' | 'material'
 *  sellPrice  coins at the market, or null if the market doesn't buy it
 *  color      swatch colour for the UI
 * Crop and meal entries are generated from data/crops.js and data/recipes.js,
 * so their numbers are tuned there; crop sell prices are here.
 */
const CROP_SELL = { potato: 3, carrot: 5, beet: 8 };

export const ITEMS = [
  ...CROPS.map((c) => ({
    id: c.id, kind: 'crop', name: c.name, sellPrice: CROP_SELL[c.id] ?? 2, color: c.colors.root, blurb: c.blurb,
  })),
  ...CROPS.map((c) => ({
    id: c.seed, kind: 'seed', name: `${c.name} Seeds`, sellPrice: null, color: c.colors.leaf, crop: c.id,
    blurb: `Plant in a garden plot. Ready in about ${Math.round(c.growMs / 60_000)} minutes.`,
  })),
  { id: 'butter', kind: 'pantry', name: 'Butter', sellPrice: null, color: '#f3dc8a', blurb: 'Fresh from the mainland dairy.' },
  { id: 'herbs', kind: 'pantry', name: 'Wild Herbs', sellPrice: null, color: '#7fae5a', blurb: 'Dill, thyme and a little parsley.' },
  { id: 'wood', kind: 'material', name: 'Wood Logs', sellPrice: 3, color: '#9b6b3f', blurb: 'From chopped trees and driftwood. Stoke the kitchen fire with it, or build with it.' },
  { id: 'planks', kind: 'material', name: 'Planks', sellPrice: 1, color: '#d2a86e', blurb: 'Sawn timber for floors, walls and fences.' },
  { id: 'stone', kind: 'material', name: 'Stone Blocks', sellPrice: 2, color: '#a9a59c', blurb: 'Cut stone for walls, paths and flagstone floors.' },
  { id: 'roof_tile', kind: 'material', name: 'Roof Tiles', sellPrice: 1, color: '#b8513f', blurb: 'A stack of roof tiles. Keeps the rain out.' },
  { id: 'glass', kind: 'material', name: 'Glass Panes', sellPrice: 2, color: '#bfe3ea', blurb: 'For windows and sea-glass tiles.' },
  ...RECIPES.map((r) => ({
    id: r.id, kind: 'meal', name: r.name, sellPrice: r.price, color: r.color, blurb: r.blurb, eat: r.eat,
  })),
];

export const itemById = (id) => ITEMS.find((i) => i.id === id);

/**
 * Fish prices: base + perKg * weight, by rarity, times an optional per-species `value`
 * on the fish (data/fish.js; defaults to 1). Always at least `min` coins.
 */
export const FISH_PRICES = {
  min: 2,
  rarity: {
    common:   { base: 4,  perKg: 10 },
    uncommon: { base: 12, perKg: 8 },
    rare:     { base: 35, perKg: 10 },
    legendary: { base: 120, perKg: 4 },
  },
};

/** What a brand-new (or freshly migrated) player starts with, so the loop starts at once. */
export const STARTING = {
  coins: 25,
  items: { seed_potato: 4 },
};
