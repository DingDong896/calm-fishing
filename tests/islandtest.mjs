// node islandtest.mjs "file:///<path to the project>"
// Pine Isle, the second island: it must leave every height of the home island exactly as it was,
// meet the open sea floor without a seam, lie where the swell has died away, and be reachable,
// walkable and beachable.
const root = process.argv[2];
const T = await import(root + '/src/world/terrain.js');
const P = await import(root + '/src/world/pineIsle.js');
const W = await import(root + '/src/world/waves.js');
const walk = await import(root + '/src/world/walk.js');
const looks = await import(root + '/src/data/waterLooks.js');
const { zoneAt } = await import(root + '/src/world/zones.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const C = P.PINE_ISLE;

// 1. home heights recorded before Pine Isle existed: [x, z, height], compared exactly
const GOLDEN = [[-121.02,100.2,-3.8],[134.31,-139.24,-3.8],[-146.54,-134.65,-3.8],[79.74,25.48,-2.93306088521382],[124.24,85.14,-3.8],[-50.06,-91.47,-3.8],[-69.84,87.81,-3.8],[145.17,-105.33,-3.8],[-48.26,-139.77,-3.8],[-70.14,-99.77,-3.8],[109.31,-87.26,-3.8],[125,-78.44,-3.8],[129.08,130.73,-3.8],[-58.03,38.88,-3.8],[3.62,-90.63,-3.8],[123.2,-49.56,-3.8],[144.66,134.83,-3.8],[129.26,-134.54,-3.8],[126.94,116.23,-3.8],[-43.04,-118.23,-3.8],[58.51,24.98,-3.8],[-77.21,-96.67,-3.8],[149.04,-57.83,-3.8],[9.18,62.85,-3.8],[31.36,-0.36,2.2127326044635316],[-36.59,29.59,-1.6003047571355211],[-52.38,67.48,-3.8],[-112.15,9.42,-3.8],[-132.87,20.06,-3.8],[-97.8,49.99,-3.8],[132.73,-49.46,-3.8],[37.29,-11.5,1.1599694513044387],[-120.94,-107.35,-3.8],[16.18,-120.72,-3.8],[-105.1,-20.3,-3.8],[-81.27,-79.55,-3.8],[22.45,-127.1,-3.8],[69.47,25.11,-3.8],[-30.74,-63.97,-3.8],[118.07,-97.46,-3.8],[-28.63,40.67,-3.4444853551577905],[116.03,144.21,-3.8],[3.25,64.05,-3.8],[57.49,-86.66,-3.8],[-57.75,-22.81,-2.6723569086383083],[87.23,12.9,-0.911618419722696],[-65.03,-40.84,-3.8],[-60.85,42.71,-3.8],[-108.87,-15.35,-3.8],[66.52,-136.04,-3.8],[-144.73,-18.03,-3.8],[41.02,-13.35,0.7229816868573968],[51.94,-126.41,-3.8],[59.61,-135.42,-3.8],[84.99,71.12,-3.8],[128.57,51.83,-3.8],[-48.72,-103.74,-3.8],[79.35,143.7,-3.8],[-50.98,-24.76,-1.0136181652104308],[-121.63,-112.64,-3.8],[0,0,3.4000000000000004],[-4,15,2.7],[-17,11,2.75],[-39,-10,-2.120665518574709],[92,18,-1.0917293388668692],[6,30,0.13519001564654656],[6,60,-3.8],[-60,-60,-3.8],[140,140,-3.8],[-140,0,-3.8]];
let bad = 0;
for (const [x, z, h] of GOLDEN) if (T.heightAt(x, z) !== h || T.homeHeightAt(x, z) !== h) { bad++; console.log('  differs at', x, z, T.heightAt(x, z), h); }
ok(bad === 0, `${GOLDEN.length} recorded home-island heights are unchanged`);

// 2. every point of the home island's mesh area, every half metre: the same sums as before, to the last bit
let sum = 0, sumw = 0;
for (let j = 0; j <= 560; j++) for (let i = 0; i <= 560; i++) {
  const x = -140 + i * 0.5, z = -140 + j * 0.5, h = T.heightAt(x, z);
  sum += h; sumw += h * ((i * 7 + j * 13) % 101);
}
ok(sum === -1040978.2617636872 && sumw === -52048831.244610064, `the whole home area (561 x 561 points) sums exactly as before (${sum}, ${sumw})`);

// 3. outside Pine Isle's reach heightAt is the home island's function; inside, the home floor is flat
let rnd = 7, diff = 0, notFlat = 0;
const r = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
for (let k = 0; k < 40000; k++) {
  const x = (r() - 0.5) * 2 * T.WORLD_HALF, z = (r() - 0.5) * 2 * T.WORLD_HALF;
  if (P.inPineReach(x, z)) { if (T.homeHeightAt(x, z) !== P.SEA_FLOOR) notFlat++; }
  else if (T.heightAt(x, z) !== T.homeHeightAt(x, z)) diff++;
}
ok(diff === 0, 'outside Pine Isle, heightAt is exactly the home island everywhere (40000 random points)');
ok(notFlat === 0, `inside Pine Isle's reach the home island's own floor is flat at ${P.SEA_FLOOR} (so nothing of it is hidden)`);

// 4. no seam: Pine Isle's ground fades into the same floor at the edge of its reach
let seam = 0;
for (let a = 0; a < 360; a += 3) {
  const t = (a * Math.PI) / 180, x = C.x + Math.cos(t) * (C.reach - 0.01), z = C.z + Math.sin(t) * (C.reach - 0.01);
  seam = Math.max(seam, Math.abs(T.heightAt(x, z) - P.SEA_FLOOR));
}
ok(seam < 1e-6, `Pine Isle meets the open sea floor without a step (worst ${seam.toExponential(2)} m)`);

// 5. a trip away, but within the view distance
const dist = Math.hypot(C.x, C.z);
ok(dist >= 250 && dist <= 450, `Pine Isle is ${dist.toFixed(0)} m from home`);
ok(dist + C.reach < T.WORLD_HALF * 1.4 && Math.abs(C.x) + C.reach < T.WORLD_HALF - 8 && Math.abs(C.z) + C.reach < T.WORLD_HALF - 8, 'boats may sail all the way round it');
let top = -Infinity;
for (let x = C.x - 60; x <= C.x + 60; x += 1) for (let z = C.z - 60; z <= C.z + 60; z += 1) top = Math.max(top, P.pineHeightAt(x, z));
ok(top > 10 && top < 25, `a wooded hill ${top.toFixed(1)} m high, visible from home`);

// 6. calm water: all round the island (out to 30 m past its shore) the swell has faded completely.
//    Further out, over the sloping lake bed, the boat (waveAt) and the drawn sea agree because both
//    take the swell's strength from the home island's depths alone.
let swell = 0, n = 0;
for (let x = C.x - C.reach; x <= C.x + C.reach; x += 2) for (let z = C.z - C.reach; z <= C.z + C.reach; z += 2) {
  if (Math.hypot(x - C.x, z - C.z) > C.r + 30) continue;
  n++;
  for (const t of [0, 3.7, 41.2, 333.3]) swell = Math.max(swell, Math.abs(W.waveAt(x, z, t)), Math.abs(W.rawWave(x, z, t)));
}
ok(n > 1000 && swell === 0, `flat calm at all ${n} points of the island and its near water`);
ok(W.swellScale(C.x, C.z) === W.swellScale(C.x + C.reach + 5, C.z), 'the swell scale there is that of the open sea (as the shader sees it)');

// 7. walking and landing
const J = P.JETTY;
const along = (k, side = 0) => [J.x0 + J.dir.x * k - J.dir.z * side, J.z0 + J.dir.z * k + J.dir.x * side];
let deck = true;
for (let k = 0; k < J.length; k += 0.5) { const [x, z] = along(k); if (!walk.isWalkable(x, z) || Math.abs(walk.groundAt(x, z) - Math.max(J.deckY, T.heightAt(x, z))) > 1e-9) deck = false; }
ok(deck, 'the whole jetty deck is walkable, at deck height');
const [ex, ez] = along(J.length - 1, J.width / 2 + 1.6);
ok(T.heightAt(ex, ez) < -0.8, `boat-deep water alongside the end of the jetty (${T.heightAt(ex, ez).toFixed(2)} m)`);
let footing = true;
for (let k = 0.5; k < J.length; k += 0.5) { const [x, z] = along(k); if (T.heightAt(x, z) <= -0.6 + 1e-9 && T.heightAt(x, z) < 0) footing = false; }
ok(footing, 'under the jetty the stones stand too high for a hull to pass through it');
// the beach beside the jetty: a gentle pebble slope from dry land into boat-deep water
const prof = [];
for (let k = -4; k <= 10; k += 0.5) { const [x, z] = along(k, 6); prof.push(T.heightAt(x, z)); }
const steepest = Math.max(...prof.slice(1).map((h, i) => (prof[i] - h) / 0.5));
ok(prof[0] > 1 && prof[prof.length - 1] < -0.7 && steepest < 0.6, `a beach to run the boat up: ${prof[0].toFixed(1)} m to ${prof[prof.length - 1].toFixed(1)} m, steepest 1:${(1 / steepest).toFixed(1)}`);
let land = 0, walkable = 0;
for (let x = C.x - 40; x <= C.x + 40; x += 2) for (let z = C.z - 40; z <= C.z + 40; z += 2) {
  if (T.heightAt(x, z) > 0.5) { land++; if (walk.isWalkable(x, z)) walkable++; }
}
ok(land > 600 && walkable / land > 0.8, `${land} land points, ${(100 * walkable / land).toFixed(0)}% free to walk (the rest is trunks and boulders)`);
const L = P.pineLayout();
ok(L.trees.length > 150 && L.trees.every((t) => T.heightAt(t.x, t.z) > 1), `${L.trees.length} trees, all on dry land`);
ok(L.trees.filter((t) => t.kind === 'pine').length > L.trees.length * 0.8, 'mostly pines');
ok(L.obstacles.every((o) => !P.onJetty(o.x, o.z)), 'nothing blocks the jetty');
ok(walk.hitsScenery(L.trees[0].x, L.trees[0].z) && !walk.hitsScenery(J.x0, J.z0), 'trunks are solid, the head of the jetty is free');
// choppable like the home trees: a stable id each (where it stands), and room to stand within chopping reach
const ids = new Set(L.trees.map((t) => t.id));
ok(ids.size === L.trees.length && L.trees.every((t) => t.id === P.pineTreeId(t.x, t.z) && /^pi:-?\d+\.\d,-?\d+\.\d$/.test(t.id)), `every tree has its own id from its position (${L.trees[0].id} ...)`);
const reachable = (t) => { // Forestry.target offers the chop within 1.0 + 0.6 * s of the trunk
  for (let r = 0.5; r <= 1.0 + 0.6 * t.s; r += 0.1) for (let a = 0; a < 6.283; a += 0.2) if (walk.isWalkable(t.x + Math.cos(a) * r, t.z + Math.sin(a) * r)) return true;
  return false;
};
const stuck = L.trees.filter((t) => !reachable(t));
ok(stuck.length === 0, `every tree can be walked up to and chopped (${stuck.length} out of reach)`);

// 8. fishing there: the whole lake round the island is its own zone, from the jetty, the shore and a boat
let notPine = 0, homeZones = new Set();
for (let a = 0; a < 360; a += 4) for (const d of [C.r - 6, C.r + 5, C.r + 25, C.reach - 2]) {
  const t = (a * Math.PI) / 180, x = C.x + Math.cos(t) * d, z = C.z + Math.sin(t) * d;
  if (T.heightAt(x, z) < -0.5 && zoneAt(x, z) !== 'pine') notPine++;
}
for (let x = -140; x <= 140; x += 4) for (let z = -140; z <= 140; z += 4) homeZones.add(zoneAt(x, z));
const [jx, jz] = along(J.length + 1.5);
ok(zoneAt(ex, ez) === 'pine' && zoneAt(jx, jz) === 'pine' && notPine === 0, `Pine Isle lake zone by the jetty (${zoneAt(ex, ez)}), off its end, and all round the shore`);
ok(zoneAt(C.x + C.reach + 10, C.z) === 'sea' && !homeZones.has('pine'), `outside the lake it is open sea again (${zoneAt(C.x + C.reach + 10, C.z)}); none of it at home (${[...homeZones].join(', ')})`);

// 9. the green water: none of it at home, all of it around the island, a gradual blend between
const R = looks.LOOK_REGIONS[0];
ok(R && R.look === 'lake' && R.x === C.x && R.z === C.z, 'the lake look is centred on Pine Isle');
const weight = (x, z) => { const u = Math.min(1, Math.max(0, 1 - (Math.hypot(x - R.x, z - R.z) - R.r) / R.fade)); return u * u * (3 - 2 * u); };
let homeMax = 0;
for (let a = 0; a < 360; a += 5) for (let d = 0; d <= 105; d += 5) homeMax = Math.max(homeMax, weight(Math.cos(a) * d, Math.sin(a) * d));
ok(homeMax === 0, 'within 105 m of home the water keeps its own look exactly');
ok(weight(C.x, C.z) === 1 && weight(C.x + C.reach * 0.9, C.z) === 1, 'full lake look all around the island');
let jump = 0;
for (let k = 0; k <= 1; k += 0.005) { const a = weight(C.x * k, C.z * k), b = weight(C.x * (k + 0.005), C.z * (k + 0.005)); jump = Math.max(jump, Math.abs(b - a)); }
ok(jump < 0.03, `sailing over, the colour changes gradually (largest step ${jump.toFixed(3)} per ${(dist * 0.005).toFixed(1)} m)`);
const home = looks.lookAt(0, 30, looks.cloneLook(looks.WATER_LOOKS.tropical));
ok(JSON.stringify(home) === JSON.stringify(looks.WATER_LOOKS.tropical), 'lookAt at home is exactly the tropical look');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
