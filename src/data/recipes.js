/**
 * Cooking recipes. Pure data. Every recipe combines fish with crops (and
 * sometimes a pantry item from the supply board). Meals sell for more than
 * their ingredients, or can be eaten for a flavour message.
 *
 * Ingredients:
 *   { fish: { any: true }, qty }        any fish from the bag
 *   { fish: { rarity: 'uncommon' }, qty } a fish of that rarity (or rarer: set orBetter: true)
 *   { fish: { zone: 'cove' }, qty }     a fish that lives in that zone
 *   { fish: { id: 'perch' }, qty }      a specific species
 *   { item: 'potato', qty }             a stacked item (crops, pantry)
 * When cooking, the least valuable matching fish is used, so prize catches are kept.
 *
 *  price  coins the meal sells for at the market
 *  eat    what the player reads when they eat it
 */
export const RECIPES = [
  {
    id: 'fish_chips', name: 'Fish & Chips', price: 32, color: '#e0b25a',
    blurb: 'Crispy, golden and best eaten on the dock.',
    ingredients: [{ fish: { any: true }, qty: 1 }, { item: 'potato', qty: 2 }],
    eat: 'Salty, crunchy, perfect. You lick your fingers and watch the gulls.',
  },
  {
    id: 'buttered_perch', name: 'Herb-Buttered Perch', price: 38, color: '#e8c86a',
    blurb: 'A sunny fillet glazed with herb butter and sweet carrots.',
    ingredients: [{ fish: { id: 'perch' }, qty: 1 }, { item: 'carrot', qty: 2 }, { item: 'butter', qty: 1 }],
    eat: 'The butter melts into the carrots. Warm, simple, lovely.',
  },
  {
    id: 'cove_chowder', name: 'Sunset Cove Chowder', price: 55, color: '#f1d9a8',
    blurb: 'A creamy bowl of cove fish, potato and carrot.',
    ingredients: [{ fish: { zone: 'cove' }, qty: 1 }, { item: 'potato', qty: 2 }, { item: 'carrot', qty: 1 }, { item: 'butter', qty: 1 }],
    eat: 'Thick and creamy. It tastes like a slow evening by the water.',
  },
  {
    id: 'beet_fillet', name: 'Beet-Cured Fillet', price: 75, color: '#b8325a',
    blurb: 'Silky slices of fish, cured jewel-pink with beet and herbs.',
    ingredients: [{ fish: { rarity: 'uncommon', orBetter: true }, qty: 1 }, { item: 'beet', qty: 2 }, { item: 'herbs', qty: 1 }],
    eat: 'Bright, earthy and fresh. Fancy enough for a celebration.',
  },
  {
    id: 'reef_skewers', name: 'Reef Skewers', price: 70, color: '#ff8a4a',
    blurb: 'Colourful reef fish grilled with carrot and beet.',
    ingredients: [{ fish: { zone: 'reef' }, qty: 2 }, { item: 'carrot', qty: 1 }, { item: 'beet', qty: 1 }],
    eat: 'Smoky and sweet, with a squeeze of sunshine.',
  },
  {
    id: 'harvest_bake', name: 'Harvest Fish Bake', price: 90, color: '#c97a3a',
    blurb: 'Any fish baked on a bed of every root in the garden.',
    ingredients: [{ fish: { any: true }, qty: 2 }, { item: 'potato', qty: 2 }, { item: 'carrot', qty: 2 }, { item: 'beet', qty: 1 }, { item: 'herbs', qty: 1 }],
    eat: 'A whole garden in one dish. You feel very at home here.',
  },
  {
    id: 'moonlit_supper', name: 'Moonlit Supper', price: 190, color: '#b9a7f0',
    blurb: 'A rare catch, roasted roots and herb butter. A feast for a quiet night.',
    ingredients: [{ fish: { rarity: 'rare', orBetter: true }, qty: 1 }, { item: 'potato', qty: 1 }, { item: 'carrot', qty: 1 },
      { item: 'beet', qty: 1 }, { item: 'butter', qty: 1 }, { item: 'herbs', qty: 1 }],
    eat: 'Every bite is a little bit magic. The stars seem closer tonight.',
  },
];

export const recipeById = (id) => RECIPES.find((r) => r.id === id);
