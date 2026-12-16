/**
 * Pure height function for the island. No Three.js here, so gameplay code
 * (walking, "is this water?", zones, the boat) can query it cheaply.
 * Water level is y = 0.
 *
 * Layout (top view, +z = south toward the spawn beach):
 *   - a main island about 80 m across, with a beach on the south side (dock + spawn)
 *   - COVE: a sheltered round inlet bitten into the west coast
 *   - REEF: a shallow coral reef out in the open sea to the east, best reached by boat
 * Far out to the south-west lies a second island, Pine Isle (pineIsle.js). Its ground only exists
 * inside its own reach; everywhere else heightAt() is exactly the home island's homeHeightAt().
 */
import { HOUSE } from './houseSpot.js';
import { inPineReach, pineHeightAt } from './pineIsle.js';

export const WATER_LEVEL = 0;

/** The home island's ground mesh and the sea's main depth map cover x,z in [-HOME_HALF, HOME_HALF]. */
export const HOME_HALF = 140;
/** Boats can sail anywhere in x,z [-WORLD_HALF, WORLD_HALF] (far enough to reach Pine Isle and beyond). */
export const WORLD_HALF = 560;

export const COVE = { x: -39, z: -10, r: 14 };
export const REEF = { x: 92, z: 18, r: 18 };
/** A levelled terrace above the spawn beach for the village (market, kitchen, garden). */
export const VILLAGE = { x: -4, z: 15, r: 12, h: 2.7 };
/** The six raised garden beds on the terrace (centres; each bed is GARDEN_BED metres square, unrotated). */
export const GARDEN_PLOTS = [];
for (const z of [VILLAGE.z - 5.5, VILLAGE.z - 2.5]) for (const x of [VILLAGE.x - 3, VILLAGE.x, VILLAGE.x + 3]) GARDEN_PLOTS.push({ x, z });
export const GARDEN_BED = 2.3;

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
const lerp = (a, b, t) => a + (b - a) * t;

/** Ground height anywhere: the home island, or Pine Isle inside its reach. */
export function heightAt(x, z) {
  return inPineReach(x, z) ? pineHeightAt(x, z) : homeHeightAt(x, z);
}

/** The home island's ground on its own (out at sea it is a flat floor at -3.8 m). */
export function homeHeightAt(x, z) {
  // low-frequency wobble so the coastline isn't a perfect circle
  const wobble =
    Math.sin(x * 0.055 + 1.3) * 5.5 +
    Math.sin(z * 0.045 - 0.7) * 6 +
    Math.sin((x + z) * 0.11) * 2.4 +
    Math.sin((x - z) * 0.16 + 2.0) * 1.3;
  const d = Math.hypot(x, z) + wobble;
  const land = 1 - smoothstep(14, 62, d); // 1 inland -> 0 offshore
  const hills = Math.sin(x * 0.07 + z * 0.05) * 0.7 * land * land + Math.sin(x * 0.19) * Math.sin(z * 0.16) * 0.3 * land;
  let h = -3.8 + land * 7.2 + hills;

  // cove: scoop a round, sheltered bay out of the west coast
  const dc = Math.hypot(x - COVE.x, z - COVE.z);
  const cove = 1 - smoothstep(COVE.r * 0.45, COVE.r, dc);
  if (cove > 0) h = Math.min(h, lerp(h, -2.1 + Math.sin(x * 0.4) * Math.sin(z * 0.5) * 0.2, cove));

  // village terrace: blend the hillside flat near the centre
  const dv = Math.hypot(x - VILLAGE.x, z - VILLAGE.z);
  const pad = 1 - smoothstep(VILLAGE.r * 0.6, VILLAGE.r, dv);
  if (pad > 0) h = lerp(h, VILLAGE.h, pad);

  // cottage pad: a flat yard around the house
  const dh = Math.max(Math.abs(x - HOUSE.x) - HOUSE.w / 2, Math.abs(z - HOUSE.z) - HOUSE.d / 2, 0);
  const yard = 1 - smoothstep(1.5, 5, dh);
  if (yard > 0) h = lerp(h, HOUSE.floorY - 0.2, yard);

  // reef: raise the sea floor into a shallow, lumpy coral shelf
  const dr = Math.hypot(x - REEF.x, z - REEF.z);
  const reef = 1 - smoothstep(REEF.r * 0.5, REEF.r, dr);
  if (reef > 0) {
    const lumps = Math.sin(x * 0.6) * Math.sin(z * 0.55) * 0.25 + Math.sin(x * 1.7 + z * 1.3) * 0.08;
    h = lerp(h, -1.15 + lumps, reef);
  }
  return h;
}

/** Terrain-only walkability (the dock is handled in walk.js). */
export const isWalkable = (x, z) => heightAt(x, z) > -0.45;
