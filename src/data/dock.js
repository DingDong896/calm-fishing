/**
 * Dock upgrade stages. Pure data. Stage 1 is the dock you start with.
 *  cost         coins to upgrade TO this stage
 *  requires     unlock rule (data/unlocks.js format + extras in home/homeRules.js)
 *  adds         what the stage builds, shown in the dock screen (the world builds the 3D)
 */
export const DOCK_STAGES = [
  {
    level: 1, name: 'Little Dock', cost: 0, requires: null,
    blurb: 'A few weathered planks and a mooring post. Humble, but it floats your boat.',
    adds: ['A short plank walkway', 'One mooring post'],
  },
  {
    level: 2, name: 'Fishing Pier', cost: 900,
    requires: { all: [{ type: 'totalCatches', n: 40 }, { type: 'fishSold', n: 25 }] },
    blurb: 'A longer pier with a wide T-platform at the end: room to sit and watch the water.',
    adds: ['Longer pier reaching deeper water', 'T-shaped platform at the end', 'Benches to rest on', 'Lanterns that glow at dusk'],
  },
  {
    level: 3, name: 'Harbour', cost: 2600,
    requires: { all: [{ type: 'totalCatches', n: 120 }, { type: 'distinctSpecies', n: 7 }, { type: 'rodLevel', rod: 'reef', n: 4 }] },
    blurb: 'A proper little harbour: an L-shaped quay with a boat slip and everything a fisher needs.',
    adds: ['L-shaped harbour quay', 'Boat slip for your boat', 'Fish-cleaning table', 'Bunting flags', 'Extra harbour lights'],
  },
];

export const dockStage = (level) => DOCK_STAGES.find((s) => s.level === level) || null;
