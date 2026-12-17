/**
 * Pine Isle: a second island out at sea, a boat trip south-west of home. Steep, rocky and wooded with
 * pines, ringed by deep, calm, bottle-green water, with a pebble beach and a small jetty on the side
 * that faces home.
 *
 * Pure JS (no three.js) so walking, the boat, zones, tests and tools can ask it cheaply.
 * terrain.js uses pineHeightAt() inside PINE_ISLE.reach and the home island's own heights everywhere
 * else; out here the home sea floor is flat at SEA_FLOOR, which is where this island's ground fades
 * back to at the edge of its reach, so the two meet without a seam.
 *
 * Everything placed on the island (trees, rocks, ferns, the jetty) comes from pineLayout(), which is
 * worked out from fixed seeds: the same island on every load, with nothing to save.
 */

/** Height of the open sea floor far from both islands (the home island's terrain.js gives exactly this there). */
export const SEA_FLOOR = -3.8;

/** Centre (x, z), metres; r = rough radius of dry land; reach = where its ground has faded back into the sea floor. */
export const PINE_ISLE = { x: -150, z: 300, r: 40, reach: 118 };

const C = PINE_ISLE;
/** Direction from the island toward home (unit vector, x and z). The beach and jetty face this way. */
const HOME_DIR = (() => { const l = Math.hypot(C.x, C.z); return { x: -C.x / l, z: -C.z / l }; })();

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
const lerp = (a, b, t) => a + (b - a) * t;

/** True inside the area whose ground belongs to Pine Isle. */
export function inPineReach(x, z) {
  const dx = x - C.x, dz = z - C.z;
  return dx * dx + dz * dz < C.reach * C.reach;
}

/** 0..1, how far this point lies toward the beach side (1 = facing home head on). */
function beachSide(lx, lz, d) {
  const c = (lx * HOME_DIR.x + lz * HOME_DIR.z) / Math.max(d, 1e-6);
  return smoothstep(0.55, 0.9, c);
}

/** The jetty: from the pebble beach straight out toward home. Deck heights in metres above the sea. */
export const JETTY = (() => {
  const length = 15, width = 2.2, deckY = 0.85;
  // walk out from the island's centre toward home until the ground drops below the deck
  let r = 10;
  while (r < 70 && rawHeight(C.x + HOME_DIR.x * r, C.z + HOME_DIR.z * r) > deckY - 0.1) r += 0.25;
  const r0 = r - 0.5;                     // the deck starts where the beach is level with it
  return {
    x0: C.x + HOME_DIR.x * r0, z0: C.z + HOME_DIR.z * r0,   // land end (centre line)
    x1: C.x + HOME_DIR.x * (r0 + length), z1: C.z + HOME_DIR.z * (r0 + length), // sea end
    dir: { ...HOME_DIR }, length, width, deckY,
    heading: Math.atan2(HOME_DIR.x, HOME_DIR.z),
  };
})();

/** A trodden path from the head of the jetty up to a small clearing on the shoulder of the hill: [x, z] points. */
export const PINE_PATH = [[27.5, 0], [24.5, 0.08], [22, 0.32], [19.5, 0.55], [17.5, 0.72]].map(([r, a]) => {
  const c = Math.cos(a), s = Math.sin(a), dx = HOME_DIR.x * c - HOME_DIR.z * s, dz = HOME_DIR.x * s + HOME_DIR.z * c;
  return [C.x + dx * r, C.z + dz * r];
});
/** The clearing at the top of the path. */
export const PINE_CLEARING = { x: PINE_PATH[PINE_PATH.length - 1][0], z: PINE_PATH[PINE_PATH.length - 1][1], r: 5.5 };

/** Distance to the path (metres). */
export function pinePathDist(x, z) {
  let best = Infinity;
  for (let i = 0; i + 1 < PINE_PATH.length; i++) {
    const [ax, az] = PINE_PATH[i], [bx, bz] = PINE_PATH[i + 1];
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
    best = Math.min(best, Math.hypot(x - (ax + (bx - ax) * t), z - (az + (bz - az) * t)));
  }
  return best;
}

/** Position along the jetty (0 at the land end) and across it, for a world point. */
function jettyLocal(x, z) {
  const dx = x - JETTY.x0, dz = z - JETTY.z0;
  return { along: dx * JETTY.dir.x + dz * JETTY.dir.z, across: -dx * JETTY.dir.z + dz * JETTY.dir.x };
}

/** Under or right beside the jetty (boats must not sail through its deck and posts). */
export function inJettyFootprint(x, z, pad = 0.7) {
  if (!inPineReach(x, z)) return false;
  const { along, across } = jettyLocal(x, z);
  return along > -2.5 && along < JETTY.length + pad && Math.abs(across) < JETTY.width / 2 + pad;
}

/** On the jetty's deck (walkable)? */
export function onJetty(x, z) {
  if (!inPineReach(x, z)) return false;
  const { along, across } = jettyLocal(x, z);
  return along >= -0.2 && along <= JETTY.length && Math.abs(across) <= JETTY.width / 2;
}

/** The island's ground without the stone footing of the jetty. */
function rawHeight(x, z) {
  const lx = x - C.x, lz = z - C.z;
  const d0 = Math.hypot(lx, lz);
  // an uneven, longish outline: two lobes and a ragged coast
  const px = lx * 0.80 + lz * 0.60, pz = -lx * 0.60 + lz * 0.80; // long axis runs north-west to south-east
  const wobble =
    Math.sin(px * 0.085 + 0.6) * 4.2 + Math.sin(pz * 0.11 - 1.1) * 3.4 +
    Math.sin((px + pz) * 0.19 + 2.2) * 1.6 + Math.sin((px - pz) * 0.31) * 0.8;
  const d = Math.hypot(px / 1.28, pz / 0.86) + wobble;
  const beach = beachSide(lx, lz, d0);

  // the hill: a rounded dome with a rocky top and a saddle between the two lobes
  const top = 1 - smoothstep(2, 40, d);
  let h = 1.0 + 14.5 * top ** 1.3;
  h += (Math.sin(px * 0.21 + 0.4) * Math.sin(pz * 0.17 - 0.3) * 1.6 + Math.sin(px * 0.47 + pz * 0.39) * 0.55) * smoothstep(0.08, 0.5, top);
  h -= 3.2 * smoothstep(0.25, 0.9, Math.cos(px * 0.075)) * smoothstep(0.2, 0.6, top) * (1 - beach);

  // the shore: rocky and steep all round, dropping straight into deep water ...
  const shore = 38 + (beach * 7);
  const below = lerp(-7.5, SEA_FLOOR, smoothstep(shore + 8, C.reach - 6, d));
  h = lerp(h, below, smoothstep(shore - 5, shore + 7, d));
  // ... except the beach facing home: a long, gentle slope of pebbles
  if (beach > 0) {
    const ramp = Math.max(-5.5, Math.min(1.6, (shore - 5 - d) * 0.21 + 0.3));
    const k = beach * smoothstep(shore - 14, shore - 6, d) * (1 - smoothstep(shore + 14, shore + 26, d));
    h = lerp(h, ramp, k);
  }

  // fade into the open sea floor at the edge of the reach, so the seam is invisible
  return lerp(h, SEA_FLOOR, smoothstep(C.reach - 22, C.reach - 1, d0));
}

/** Ground height on Pine Isle (and the sea floor around it). Valid anywhere; SEA_FLOOR outside the reach. */
export function pineHeightAt(x, z) {
  if (!inPineReach(x, z)) return SEA_FLOOR;
  let h = rawHeight(x, z);
  // a footing of piled stones under the jetty: too shallow for a hull, too deep to wade along
  const { along, across } = jettyLocal(x, z);
  if (along > -2 && along < JETTY.length + 1.5) {
    const k = (1 - smoothstep(JETTY.width * 0.35, JETTY.width * 0.85, Math.abs(across))) * (1 - smoothstep(JETTY.length - 0.5, JETTY.length + 1.5, along));
    if (k > 0) h = Math.max(h, lerp(h, -0.52 + 0.06 * Math.sin(along * 2.1), k));
  }
  return h;
}

// ------------------------------------------------------------------------------------- layout
/** mulberry32: consecutive numbers are independent (pairs from a plain LCG fall on lines, which shows as stripes). */
export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A Pine Isle tree's id in the save (world/Forestry.js keeps chopped trees by id): where it stands, to the
 * decimetre. Trees stand more than a metre apart, so ids never clash; if the layout ever changes, a saved
 * stump whose tree is gone is simply dropped instead of turning up on a different tree.
 */
export const pineTreeId = (x, z) => `pi:${x.toFixed(1)},${z.toFixed(1)}`;

let layout = null;
/**
 * Everything standing on the island, worked out once (deterministic):
 *   trees   { id, kind: 'pine' | 'broadleaf', variant 0..2, x, y, z, s, ry, color: [r, g, b] }   (id: pineTreeId)
 *   rocks   { x, y, z, sx, sy, sz, rx, ry, rz, color, big }   boulders, shore stones, outcrops
 *   logs    fallen trunks { x, y, z, s, ry, rz, color }
 *   obstacles { x, z, r } solid for walkers (trunks and big rocks)
 *   canopy  { x, z, r } tree cover, for the ground and the ferns
 */
export function pineLayout() {
  if (layout) return layout;
  const rand = rng(90210);
  const trees = [], rocks = [], logs = [], obstacles = [], canopy = [];
  const slope = (x, z) => Math.hypot(pineHeightAt(x + 0.7, z) - pineHeightAt(x - 0.7, z), pineHeightAt(x, z + 0.7) - pineHeightAt(x, z - 0.7)) / 1.4;
  const nearJetty = (x, z, pad) => {
    const { along, across } = jettyLocal(x, z);
    return along > -6 - pad && along < JETTY.length + pad && Math.abs(across) < JETTY.width / 2 + pad;
  };
  const free = (x, z, r) => {
    for (const o of obstacles) if ((o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + r) ** 2) return false;
    return true;
  };
  const tint = (k) => { const v = 0.9 + rand() * 0.2 * k; return [v * (0.96 + rand() * 0.06), v, v * (0.92 + rand() * 0.08)]; };

  // ---- trees: dense pines over the hill, thinning to the rocky rim; a clearing behind the beach
  for (let i = 0, guard = 0; trees.length < 300 && guard < 20000; guard++) {
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * 52, x = C.x + Math.cos(a) * r, z = C.z + Math.sin(a) * r;
    const h = pineHeightAt(x, z);
    if (h < 1.3 || slope(x, z) > 1.3 || nearJetty(x, z, 3)) continue;
    const lx = x - JETTY.x0, lz = z - JETTY.z0;
    if (Math.hypot(lx, lz) < 7.5) continue;                    // the clearing at the head of the jetty
    if (pinePathDist(x, z) < 2.2 || Math.hypot(x - PINE_CLEARING.x, z - PINE_CLEARING.z) < PINE_CLEARING.r) continue;
    const s = 0.8 + rand() * 0.55 * smoothstep(1.5, 9, h);
    if (!free(x, z, 1.3 * s)) continue;
    const broad = h < 4.5 && rand() < 0.12;                     // a few leafy trees low down by the water
    const t = { id: pineTreeId(x, z), kind: broad ? 'broadleaf' : 'pine', variant: (rand() * 3) | 0, x, y: h - 0.08, z, s, ry: rand() * Math.PI * 2, color: tint(1) };
    trees.push(t);
    obstacles.push({ x, z, r: 0.32 * s });
    canopy.push({ x, z, r: (broad ? 3.4 : 3.0) * s });
    i++;
  }

  // ---- rocks: a broken rim of boulders along the waterline, outcrops on the slopes, a few in the shallows
  const rockAt = (x, z, size, big) => {
    const y = pineHeightAt(x, z);
    const sx = size * (0.8 + rand() * 0.5), sy = size * (0.55 + rand() * 0.5), sz = size * (0.8 + rand() * 0.5);
    const sl = slope(x, z); // sunk deeper into a slope, so no side hangs in the air
    rocks.push({ x, y: y - sy * (0.25 + Math.min(0.35, sl * 0.4)), z, sx, sy, sz, rx: (rand() - 0.5) * 0.3, ry: rand() * Math.PI * 2, rz: (rand() - 0.5) * 0.3, color: tint(0.6), big });
    if (big && y > -0.6) obstacles.push({ x, z, r: Math.max(sx, sz) * 0.8 });
  };
  for (let k = 0, guard = 0; k < 120 && guard < 9000; guard++) {
    const a = rand() * Math.PI * 2;
    // find the waterline along this direction
    let r = 20;
    while (r < 80 && pineHeightAt(C.x + Math.cos(a) * r, C.z + Math.sin(a) * r) > 0.2) r += 0.5;
    r += (rand() - 0.6) * 5;
    const x = C.x + Math.cos(a) * r, z = C.z + Math.sin(a) * r;
    if (nearJetty(x, z, 2.5)) continue;
    const onBeach = beachSide(x - C.x, z - C.z, Math.hypot(x - C.x, z - C.z));
    if (onBeach > 0.3 && rand() < 0.85) continue;               // the pebble beach stays open for landing
    const size = 0.6 + rand() ** 2 * 2.6;
    if (!free(x, z, size * 0.6)) continue;
    rockAt(x, z, size, size > 1.1);
    k++;
  }
  for (let k = 0, guard = 0; k < 46 && guard < 6000; guard++) {
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * 44, x = C.x + Math.cos(a) * r, z = C.z + Math.sin(a) * r;
    const h = pineHeightAt(x, z);
    if (h < 1.5 || nearJetty(x, z, 4) || Math.hypot(x - JETTY.x0, z - JETTY.z0) < 9 || pinePathDist(x, z) < 2.5) continue;
    if (slope(x, z) < 0.35 && rand() < 0.6) continue;           // outcrops sit where the hill is steep
    const size = 1.0 + rand() * 2.4;
    if (!free(x, z, size * 0.7)) continue;
    rockAt(x, z, size, true);
    k++;
  }
  // the stone footing of the jetty, just breaking the surface along its sides
  for (let i = 0; i < 16; i++) {
    const along = -1 + (i / 15) * (JETTY.length + 0.5), side = (i % 2 ? 1 : -1) * (JETTY.width * 0.45 + rand() * 0.3);
    const x = JETTY.x0 + JETTY.dir.x * along - JETTY.dir.z * side, z = JETTY.z0 + JETTY.dir.z * along + JETTY.dir.x * side;
    rockAt(x, z, 0.55 + rand() * 0.35, false);
  }

  // ---- fallen trunks in the woods
  for (let k = 0, guard = 0; k < 9 && guard < 2000; guard++) {
    const a = rand() * Math.PI * 2, r = 8 + rand() * 26, x = C.x + Math.cos(a) * r, z = C.z + Math.sin(a) * r;
    const h = pineHeightAt(x, z);
    if (h < 2 || slope(x, z) > 0.6 || !free(x, z, 1.5) || pinePathDist(x, z) < 3) continue;
    logs.push({ x, y: h + 0.05, z, s: 0.9 + rand() * 0.5, ry: rand() * Math.PI * 2, rz: 0, color: tint(0.5) });
    k++;
  }
  layout = { trees, rocks, logs, obstacles, canopy };
  return layout;
}

/** Obstacles sorted into 8 m cells, so a check only looks at its neighbours. */
const CELL = 8;
let cells = null;
const cellKey = (i, j) => i * 4096 + j;
function obstacleCells() {
  if (cells) return cells;
  cells = new Map();
  for (const o of pineLayout().obstacles) {
    const i0 = Math.floor((o.x - o.r) / CELL), i1 = Math.floor((o.x + o.r) / CELL), j0 = Math.floor((o.z - o.r) / CELL), j1 = Math.floor((o.z + o.r) / CELL);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = cellKey(i, j);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(o);
    }
  }
  return cells;
}

/** Solid things on Pine Isle that walkers bump into (trunks, boulders). */
export function pineObstacleAt(x, z) {
  if (!inPineReach(x, z)) return false;
  const list = obstacleCells().get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (list) for (const o of list) { const dx = x - o.x, dz = z - o.z; if (dx * dx + dz * dz < o.r * o.r) return true; }
  return false;
}
