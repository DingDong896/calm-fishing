import { heightAt, GARDEN_PLOTS, GARDEN_BED } from './terrain.js';
import { onDock, DOCK } from './Dock.js';
import { HOUSE } from './houseSpot.js';
import { OBSTACLES } from './Scenery.js';
import { onJetty, pineObstacleAt, JETTY } from './pineIsle.js';
import { solidAt } from './solids.js';

/**
 * Where people can stand: the island terrain (including the shallows you can
 * wade in), the dock deck, the jetty on Pine Isle, and the cottage (its floor and porch; walls block,
 * except the doorway; placed furniture blocks too). Anything that walks uses these.
 */
const HW = HOUSE.w / 2, HD = HOUSE.d / 2, T = HOUSE.wall, DOOR_HALF = 0.45;

let furnitureBlocks = () => false;
/** BuildMode/house code registers a test for furniture standing on a world point. */
export function setFurnitureBlocker(fn) { furnitureBlocks = fn; }

/** Things you've built (home/Structure.js via StructureView): their floors and walls. */
let built = { ground: () => null, blocks: () => false };
export function setBuiltHooks(hooks) { built = { ...built, ...hooks }; }

function houseLocal(x, z) { return { dx: x - HOUSE.x, dz: z - HOUSE.z }; }

function inHouse(x, z) { const { dx, dz } = houseLocal(x, z); return Math.abs(dx) <= HW && Math.abs(dz) <= HD; }
function onPorch(x, z) { const { dx, dz } = houseLocal(x, z); return Math.abs(dx) <= 1.3 && dz > HD && dz <= HD + 1.35; }

function wallBlocks(x, z) {
  const { dx, dz } = houseLocal(x, z);
  if (Math.abs(dx) > HW || Math.abs(dz) > HD) return false;          // outside the house entirely
  if (Math.abs(dx) < HW - T && Math.abs(dz) < HD - T) return false;  // inside the room
  return !(Math.abs(dx) < DOOR_HALF && dz > 0);                      // the doorway is open
}

export function groundAt(x, z) {
  if (onDock(x, z)) return DOCK.deckY;
  if (onJetty(x, z)) return Math.max(JETTY.deckY, heightAt(x, z));
  if (inHouse(x, z) || onPorch(x, z)) return HOUSE.floorY;
  const b = built.ground(x, z);
  if (b != null) return Math.max(b, heightAt(x, z));
  return Math.max(heightAt(x, z), -0.35);
}

/**
 * Tree trunks, boulders, cove cliffs and the lighthouse are solid (circles from Scenery.js), and so are
 * the village stalls and shops, the kitchen, the boards and the dock fittings (solids.js).
 */
export function hitsScenery(x, z) {
  for (const o of OBSTACLES) { const dx = x - o.x, dz = z - o.z; if (dx * dx + dz * dz < o.r * o.r) return true; }
  return pineObstacleAt(x, z) || solidAt(x, z) !== null;
}

/** The village garden beds are solid: you tend them from the edge (a little room for the body). */
const BED_HALF = GARDEN_BED / 2 + 0.2;
export function inGardenBed(x, z) {
  for (const p of GARDEN_PLOTS) if (Math.abs(x - p.x) < BED_HALF && Math.abs(z - p.z) < BED_HALF) return true;
  return false;
}

export function isWalkable(x, z) {
  if (wallBlocks(x, z)) return false;
  if (hitsScenery(x, z)) return false;
  if (built.blocks(x, z)) return false;
  if (inGardenBed(x, z)) return false;
  if (inHouse(x, z)) return !furnitureBlocks(x, z);
  return onDock(x, z) || onJetty(x, z) || heightAt(x, z) > -0.45;
}
