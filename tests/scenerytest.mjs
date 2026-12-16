// node scenerytest.mjs "file:///C:/Users/brand/Desktop/Fishing Three.js"
// The island layout is frozen in src/data/sceneryLayout.json (stream 0A): Scenery.js must place
// exactly what is stored there, and the stored layout must stay the one saves were made against.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = process.argv[2];
const { createScenery, TREES, PLACED, OBSTACLES, LIGHTHOUSE } = await import(root + '/src/world/Scenery.js');
const L = JSON.parse(readFileSync(fileURLToPath(root + '/src/data/sceneryLayout.json'), 'utf8'));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const near = (a, b, e = 1e-9) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= e;
const sameCol = (c, j) => (Array.isArray(j) ? !!c?.isColor && near(c.r, j[0]) && near(c.g, j[1]) && near(c.b, j[2]) : c === j);

// --- the stored layout itself
const count = (k) => L.trees.filter((t) => t.kind === k).length;
ok(L.trees.length === 105, `layout has 105 trees (${L.trees.length})`);
ok(count('broadleaf') === 32 && count('pine') === 32 && count('blossom') === 11 && count('palm') === 30,
  `b32/p32/c11/m30 (b${count('broadleaf')}/p${count('pine')}/c${count('blossom')}/m${count('palm')})`);
ok(L.trees[0].id === 'b0' && near(L.trees[0].x, 16.466, 5e-4), `first tree is b0 at x=16.466 (${L.trees[0].id} x=${L.trees[0].x})`);
const prefix = { broadleaf: 'b', pine: 'p', blossom: 'c', palm: 'm' }, seen = {};
ok(L.trees.every((t) => t.id === prefix[t.kind] + (seen[t.kind] = (seen[t.kind] ?? -1) + 1)), 'tree ids run b0.., p0.., c0.., m0.. in order');
ok(new Set(L.trees.map((t) => t.id)).size === 105, 'tree ids are unique');
ok(L.obstacles.length === 228 && L.placed.length === 463, `228 OBSTACLES, 463 PLACED in the layout (${L.obstacles.length}, ${L.placed.length})`);
ok(L.rocks.small.length + L.rocks.moss.length + L.rocks.big.length === 130 && L.bushes.flat().length === 110,
  'layout has 130 rocks and 110 bushes');
ok(L.petals.length === 198 && L.driftwood.length === 14 && L.shells.length === 80 && L.starfish.length === 22,
  'layout has 198 petals, 14 driftwood, 80 shells, 22 starfish');
ok(L.lighthouse.occupy.length === 2 && L.lighthouse.occupy[0].kind === 'lighthouse' && L.lighthouse.x === 43 && L.lighthouse.z === -10,
  'lighthouse and hut footprints stored');
for (const k of ['lighthouse', 'trees', 'blossom', 'bush', 'palm', 'props']) ok(Number.isInteger(L.rngStates[k]) && L.rngStates[k] > 0, `rng state for ${k} shapes stored`);

// --- what Scenery.js builds from it
ok(TREES.length === 0 && PLACED.length === 0 && OBSTACLES.length === 0, 'nothing is placed before createScenery()');
const added = [];
const sc = createScenery({ add: (o) => added.push(o) });
ok(added[0] === sc.group && sc.trees === TREES, 'createScenery adds its group and returns TREES');
ok(LIGHTHOUSE.x === 43 && LIGHTHOUSE.z === -10, 'LIGHTHOUSE at (43, -10)');
ok(TREES.length === L.trees.length && TREES.every((t, i) => t.id === L.trees[i].id && t.kind === L.trees[i].kind), 'TREES ids and kinds match the layout, in order');
const treeOff = TREES.filter((t, i) => { const j = L.trees[i]; return !(near(t.x, j.x) && near(t.y, j.y) && near(t.z, j.z) && near(t.s, j.s) && near(t.ry, j.ry) && sameCol(t.color, j.color)); });
ok(treeOff.length === 0, `every tree's x/y/z/s/ry/colour matches within 1e-9 (${treeOff.length} off)`);
ok(TREES.every((t) => typeof t.mesh?.setMatrixAt === 'function' && t.index >= 0 && t.index < t.mesh.count), 'every tree has a slot in a plant set');
const setsOf = new Map(); // kind + variant -> plant sets (a few broadleaf trees by the sea are drawn as willows)
TREES.forEach((t, i) => { const k = `${t.kind}${L.trees[i].variant}`; if (!setsOf.has(k)) setsOf.set(k, new Set()); setsOf.get(k).add(t.mesh); });
const treeSets = new Set(TREES.map((t) => t.mesh));
ok(setsOf.size === 11 && [...setsOf].every(([k, v]) => v.size <= (k.startsWith('broadleaf') ? 2 : 1)) && treeSets.size === 12,
  `trees share one plant set per kind and variant, plus the willows (${treeSets.size} sets)`);
ok(new Set(TREES.map((t) => `${t.mesh.name}:${t.index}`)).size === TREES.length, 'no two trees share a slot');
const { Matrix4 } = await import('three');
const m = new Matrix4();
const instOff = TREES.filter((t) => { t.mesh.getMatrixAt(t.index, m); const e = m.elements; return !(near(e[12], t.x, 1e-4) && near(e[13], t.y, 1e-4) && near(e[14], t.z, 1e-4)); });
ok(instOff.length === 0, `tree instances sit at their positions (${instOff.length} off)`);
ok(OBSTACLES.length === 228 && PLACED.length === 463, `228 OBSTACLES and 463 PLACED (${OBSTACLES.length}, ${PLACED.length})`);
ok(OBSTACLES.every((o, i) => near(o.x, L.obstacles[i].x) && near(o.z, L.obstacles[i].z) && near(o.r, L.obstacles[i].r)), 'OBSTACLES match the layout in order within 1e-9');
ok(PLACED.every((p, i) => p.kind === L.placed[i].kind && near(p.x, L.placed[i].x) && near(p.z, L.placed[i].z) && near(p.r, L.placed[i].r) && p.water === L.placed[i].water),
  'PLACED matches the layout in order within 1e-9');
ok(TREES.every((t) => OBSTACLES.some((o) => Math.abs(o.x - t.x) < 0.01 && Math.abs(o.z - t.z) < 0.01)), 'every tree has its trunk obstacle (Forestry matches within 0.01 m)');
ok(L.lighthouse.occupy.every((e) => PLACED.some((p) => p.kind === e.kind && p.x === e.x && p.z === e.z && p.r === e.r) && OBSTACLES.some((o) => o.x === e.x && o.z === e.z && o.r === e.solid)),
  'lighthouse and hut footprints are in PLACED and OBSTACLES');
// every list is drawn completely: plants and stones as sets with levels of detail, small things as instanced meshes
const total = (a) => a.reduce((x, y) => x + y, 0);
const setCount = (re) => total(sc.lod.sets.filter((x) => re.test(x.name)).map((x) => x.count));
ok(setCount(/^rock_/) === L.rocks.small.length + L.rocks.moss.length + L.rocks.big.length, `every rock has a slot (${setCount(/^rock_/)})`);
ok(setCount(/^driftwood/) === L.driftwood.length, `every piece of driftwood has a slot (${setCount(/^driftwood/)})`);
ok(L.bushes.every((l, i) => setCount(new RegExp(`^bush_${'abc'[i]}`)) === l.length), 'every bush has a slot');
ok(total([...treeSets].map((x) => x.count)) === TREES.length, 'tree sets hold every tree once');
const levels = new Set(sc.lod.sets.flatMap((x) => [x.near, x.mid, x.shadow, x.nearOutline, x.midOutline]));
const counts = sc.group.children.filter((o) => o.isInstancedMesh && !levels.has(o) && !/-far$/.test(o.name)).map((o) => o.count).sort((a, b) => a - b);
const want = [L.petals.length, L.shells.length, L.starfish.length].sort((a, b) => a - b);
ok(JSON.stringify(counts) === JSON.stringify(want), `petal, shell and starfish counts match the layout (${counts.length} meshes)`);
ok(sc.stumps.count === TREES.length, 'one stump slot per tree');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
