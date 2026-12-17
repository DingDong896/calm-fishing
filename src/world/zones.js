import { heightAt, COVE, REEF, WATER_LEVEL } from './terrain.js';
import { PINE_ISLE } from './pineIsle.js';

/**
 * Fishing zones, decided by where the float lands (or where the boat is):
 *   'pine'     the green lake water round Pine Isle (its jetty, shores and the water a boat ride out)
 *   'cove'     inside Sunset Cove's bay
 *   'reef'     over the coral reef
 *   'sea'      deep open water (2.5 m or more)
 *   'shallows' everything else near shore
 * Names, unlock rules and which fish live where are data (data/unlocks.js, data/fish.js);
 * this file only knows geography.
 */
export const SEA_DEPTH = 2.5;

/** Pine Isle's fishing water: everything within its reach (where its own ground and the lake colour are). */
export const PINE_LAKE = { x: PINE_ISLE.x, z: PINE_ISLE.z, r: PINE_ISLE.reach };

export function zoneAt(x, z) {
  if (Math.hypot(x - PINE_LAKE.x, z - PINE_LAKE.z) < PINE_LAKE.r) return 'pine';
  if (Math.hypot(x - COVE.x, z - COVE.z) < COVE.r) return 'cove';
  if (Math.hypot(x - REEF.x, z - REEF.z) < REEF.r + 1) return 'reef';
  return depthAt(x, z) >= SEA_DEPTH ? 'sea' : 'shallows';
}

/** Water depth in metres (0 on land). */
export function depthAt(x, z) {
  return Math.max(0, WATER_LEVEL - heightAt(x, z));
}

/** Fallback names if progression data isn't loaded. */
export const ZONE_NAMES = { shallows: 'Shallows', sea: 'Open Sea', cove: 'Sunset Cove', reef: 'Coral Reef', pine: 'Pine Isle Lake' };
