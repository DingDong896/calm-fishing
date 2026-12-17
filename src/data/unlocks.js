/**
 * Unlock rules for zones and rods. Pure data: tune the numbers here; the
 * evaluator lives in progression/unlockRules.js.
 *
 * A condition is either a single rule, { all: [conditions] } or { any: [conditions] }.
 * Rule types:
 *   { type: 'totalCatches',     n }            total fish caught >= n
 *   { type: 'speciesCaught',    ids: [...] }   every listed species caught at least once
 *   { type: 'speciesCaughtAny', ids: [...], n = 1, label }  at least n of the listed species
 *                                              (label names the group in the hint)
 *   { type: 'distinctSpecies',  n }            n different species caught
 *   { type: 'rodLevel',         rod, n }       that rod has reached level n
 * `unlock: null` means always open / owned from the start.
 * Unlocks are permanent: once earned they're stored in the save and never taken back.
 */

/** Fishing zones. Ids are used by the world (water areas) and by fish.zones. */
export const ZONES = [
  { id: 'shallows', name: 'The Shallows', blurb: 'Warm, clear water near the shore.', unlock: null },
  { id: 'sea', name: 'Open Sea', blurb: 'Deep water off the dock end, or out by boat.', unlock: null },
  {
    id: 'cove', name: 'Sunset Cove', blurb: 'A sheltered inlet that glows at dusk.',
    unlock: { type: 'totalCatches', n: 20 },
  },
  {
    id: 'reef', name: 'Coral Reef', blurb: 'A bright offshore reef, the most colourful water around.',
    unlock: {
      all: [
        { type: 'speciesCaught', ids: ['minnow', 'perch', 'bass'] },
        { type: 'speciesCaughtAny', ids: ['cove_trout', 'sunset_snapper', 'dusk_eel'], n: 1, label: 'Sunset Cove fish' },
      ],
    },
  },
  // open from the start: the boat (or ferry) trip out there is the only way in
  { id: 'pine', name: 'Pine Isle Lake', blurb: 'Cool, bottle-green water round Pine Isle, home to northern lake fish.', unlock: null },
];

/** Rod unlocks (rod ids from data/gear.js RODS). Rods are earned, never bought. */
export const ROD_UNLOCKS = {
  willow: null,
  reef: { any: [{ type: 'rodLevel', rod: 'willow', n: 3 }, { type: 'totalCatches', n: 30 }] },
  midnight: { type: 'distinctSpecies', n: 8 },
  // the top rods are mostly bought at the tackle shop, but a true collector earns them too
  tidecaller: { all: [{ type: 'distinctSpecies', n: 25 }, { type: 'rodLevel', rod: 'midnight', n: 8 }] },
  aurora: { type: 'distinctSpecies', n: 45 },
};

/** Zones open from the very start. */
export const STARTING_ZONES = ZONES.filter((z) => !z.unlock).map((z) => z.id);
export const zoneById = (id) => ZONES.find((z) => z.id === id);
