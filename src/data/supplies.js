/**
 * Supply board: things the player can order. A ferry brings them to the dock
 * after a short wait (real time, so it keeps sailing while the game is closed).
 * Nothing expires: an arrived delivery waits at the dock until collected.
 *
 *  price   coins per unit
 */
export const SUPPLIES = [
  { id: 'seed_potato', price: 4 },
  { id: 'seed_carrot', price: 7 },
  { id: 'seed_beet', price: 11 },
  { id: 'butter', price: 6 },
  { id: 'herbs', price: 5 },
  // building materials (see data/buildPieces.js); they come in bulk
  { id: 'planks', price: 3, bulk: true },
  { id: 'stone', price: 5, bulk: true },
  { id: 'roof_tile', price: 4, bulk: true },
  { id: 'glass', price: 6, bulk: true },
];

/**
 * Delivery timing: baseMs plus perItemMs for each distinct thing ordered, capped at maxMs.
 * maxPerItem limits one order line (so a cart stays a sensible size).
 */
export const DELIVERY = {
  baseMs: 45_000,
  perItemMs: 9_000,
  maxMs: 90_000,
  maxPerItem: 30,
  maxBulk: 200,     // building materials: big houses need a lot
};

export const supplyById = (id) => SUPPLIES.find((s) => s.id === id);
