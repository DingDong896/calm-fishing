/**
 * Boats. Pure data; the 3D models and handling are built from these in world/Boat.js.
 *  price     coins (0 = owned from the start)
 *  requires  unlock rule (data/unlocks.js format + extras in home/homeRules.js, e.g. dockLevel)
 *  stats     speed: top speed m/s, turn: steering multiplier, reverse: reverse speed m/s,
 *            comfort: flavour 1..5 (shown as stars)
 *  colors    hull / trim / deck colours for the model
 */
export const BOATS = [
  {
    id: 'skiff', name: 'Driftwood Skiff', tier: 1, price: 0, requires: null,
    blurb: 'A little wooden rowing skiff with an old outboard that coughs but never quits.',
    stats: { speed: 6.5, turn: 1.0, reverse: 2.0, comfort: 1 },
    colors: { hull: '#e9e2d0', trim: '#3f8f8a', deck: '#b08a5a' },
  },
  {
    id: 'runner', name: 'Island Runner', tier: 2, price: 1800,
    requires: { all: [{ type: 'dockLevel', n: 2 }, { type: 'totalCatches', n: 60 }] },
    blurb: 'A sleek little motor launch with a varnished deck. Gets you to the reef in no time.',
    stats: { speed: 9, turn: 1.15, reverse: 2.6, comfort: 3 },
    colors: { hull: '#2f5d7a', trim: '#f1ece0', deck: '#c99a5e' },
  },
  {
    id: 'cruiser', name: 'Harbour Cruiser', tier: 3, price: 4800,
    requires: { all: [{ type: 'dockLevel', n: 3 }, { type: 'totalCatches', n: 150 }, { type: 'distinctSpecies', n: 9 }] },
    blurb: 'A small cabin cruiser with a cosy wheelhouse. Your own floating cottage.',
    stats: { speed: 11, turn: 0.9, reverse: 3.0, comfort: 5 },
    colors: { hull: '#f6f3ea', trim: '#c8443a', deck: '#a8743c' },
  },
];

export const STARTER_BOAT = 'skiff';
export const boatById = (id) => BOATS.find((b) => b.id === id);
