// node foresttest.mjs "file:///<path to the project>"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { SaveGame, SAVE_VERSION } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { Economy } = await import(root + '/src/economy/Economy.js');
const { Forestry } = await import(root + '/src/world/Forestry.js');
const { FORESTRY } = await import(root + '/src/data/forestry.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const meshMock = () => ({ mats: {}, setMatrixAt(i, m) { this.mats[i] = m.elements.slice(); }, instanceMatrix: {} });
const treeMesh = meshMock(), stumps = meshMock();
const trees = [
  { id: 'b0', kind: 'broadleaf', x: 0, y: 2, z: 0, s: 1, ry: 0, mesh: treeMesh, index: 0 },
  { id: 'm0', kind: 'palm', x: 10, y: 1, z: 0, s: 1, ry: 0, mesh: treeMesh, index: 1 },
];
const scaleOf = (mesh, i) => Math.hypot(mesh.mats[i][0], mesh.mats[i][1], mesh.mats[i][2]);
// Pine Isle: real layout ids, each tree with its own stump set (as world/PineIsleScene.js builds them)
const { pineLayout, pineTreeId } = await import(root + '/src/world/pineIsle.js');
const pineMesh = meshMock(), pineStumps = meshMock();
const pineTrees = pineLayout().trees.slice(0, 2).map((t, i) => ({ id: t.id, kind: t.kind, x: t.x, y: t.y, z: t.z, s: t.s, ry: t.ry, mesh: pineMesh, index: i, stump: { mesh: pineStumps, index: i } }));
let now = 1_000_000;
const boot = (pine = true) => {
  const save = SaveGame.load(); const c = new Catalog(save); const p = new Progression(save, c); const e = new Economy(save, c, p);
  const scene = { add() {}, remove() {} };
  const game = { save, economy: e, scene, world: { scenery: { trees, stumps }, ...(pine ? { pineIsle: { trees: pineTrees } } : {}) }, modes: new Map(), sfx: {} };
  const f = new Forestry(game); f.now = () => now;
  return { game, f, e };
};
store.clear();
let { game, f, e } = boot();
ok(game.save.data.saveVersion === SAVE_VERSION && JSON.stringify(game.save.data.forest) === '{"trees":{}}', 'fresh save has an empty forest');
ok(f.target({ x: 0.9, z: 0 })?.label.includes('Chop'), 'standing next to a tree offers Chop');
const need = FORESTRY.hits.broadleaf;
let r; for (let i = 0; i < need - 1; i++) r = f.chop('b0');
ok(r && !r.felled && f.stageOf('b0').stage === 'tree', `still standing after ${need - 1} swings`);
r = f.chop('b0');
ok(r?.felled && r.wood >= 3 && e.inventory.count('wood') === r.wood, `felled on swing ${need}, +${r?.wood} wood into the bag`);
ok(f.stageOf('b0').stage === 'stump' && f.chop('b0') === null, 'becomes a stump; cannot chop a stump');
for (let k = 0; k < 40; k++) f.update(0.05, k * 0.05);
ok(scaleOf(treeMesh, 0) < 0.01 && scaleOf(stumps, 0) > 0.5, 'after the fall the tree is hidden and the stump shows');
ok(f.target({ x: 0.9, z: 0 })?.label.includes('Plant'), 'stump offers Plant a sapling');
ok(f.plant('b0') && f.stageOf('b0').stage === 'growing' && !f.plant('b0'), 'plant a sapling (only once)');
now += FORESTRY.growMs / 2; f._applyT = 0; f.update(0.016, 3);
const half = scaleOf(treeMesh, 0);
ok(half > 0.2 && half < 0.95, `half grown (scale ${half.toFixed(2)})`);
// save/reload mid-growth
({ game, f, e } = boot());
ok(f.stageOf('b0').stage === 'growing', 'growth survives a reload');
now += FORESTRY.growMs; f._applyT = 0; f.update(0.016, 4);
ok(f.stageOf('b0').stage === 'tree' && !game.save.data.forest.trees.b0 && Math.abs(scaleOf(treeMesh, 0) - 1) < 1e-6, 'fully regrown: back to a normal tree, removed from the save');
// self-seeding
for (let i = 0; i < FORESTRY.hits.palm; i++) f.chop('m0');
now += FORESTRY.selfSeedMs + 1; f._applyT = 0; f.update(0.016, 5);
ok(f.stageOf('m0').stage === 'growing', 'an unplanted stump sprouts by itself after a long while');
// Pine Isle trees: the same rules, kept in the same list of the save
const pt = pineTrees[0], pid = pt.id, wood1 = e.inventory.count('wood');
ok(pid === pineTreeId(pt.x, pt.z) && pid.startsWith('pi:') && f.byId.get(pid) === pt && f.trees.length === trees.length + pineTrees.length, `Pine Isle trees join the forest (${pid})`);
ok(f.target({ x: pt.x + 0.9, z: pt.z })?.label === `[E] Chop the ${FORESTRY.names[pt.kind]}`, `standing by a Pine Isle ${pt.kind} offers Chop`);
let swings = 0, swungAt = null;
f.swing = (tree, hit) => { swings++; swungAt = tree; hit(); };   // ShoreMode's hatchet swing, played at once
const needP = FORESTRY.hits[pt.kind];
for (let i = 0; i < needP - 1; i++) f.target({ x: pt.x + 0.9, z: pt.z }).act();
ok(swings === needP - 1 && swungAt === pt && f.stageOf(pid).stage === 'tree' && f.target({ x: pt.x + 0.9, z: pt.z }).label.includes('1 more'), `swings go through the shared hatchet (${swings}), "1 more" before it falls`);
f.target({ x: pt.x + 0.9, z: pt.z }).act();
const gotP = e.inventory.count('wood') - wood1;
ok(f.stageOf(pid).stage === 'stump' && gotP === Math.round(FORESTRY.wood[pt.kind] * (0.8 + pt.s * 0.3)), `felled on swing ${needP}: +${gotP} wood, a stump`);
delete f.swing;
for (let k = 0; k < 40; k++) f.update(0.05, 6 + k * 0.05);
ok(scaleOf(pineMesh, 0) < 0.01 && scaleOf(pineStumps, 0) > 0.5 && !pineMesh.mats[1] && !pineStumps.mats[1], 'its own instance hides and its own stump shows; the next tree is untouched');
ok(!stumps.mats[trees.length], 'the home stump set is not written for a Pine Isle tree');
const raw = JSON.parse(store.get('island-fishing-save'));
ok(raw.saveVersion === SAVE_VERSION && SAVE_VERSION === 7 && raw.forest.trees[pid]?.plantedAt === null, `saved in forest.trees under "${pid}", save version still ${SAVE_VERSION}`);
({ game, f, e } = boot());
ok(f.stageOf(pid).stage === 'stump' && scaleOf(pineStumps, 0) > 0.5, 'the Pine Isle stump survives a reload');
ok(f.plant(pid) && f.stageOf(pid).stage === 'growing', 'plant a sapling on it');
now += FORESTRY.growMs + 1; f._applyT = 0; f.update(0.016, 9);
ok(f.stageOf(pid).stage === 'tree' && !game.save.data.forest.trees[pid] && Math.abs(scaleOf(pineMesh, 0) - pt.s) < 1e-6 && scaleOf(pineStumps, 0) < 0.01, 'grows back to its full size and leaves the save');
// a stump that regrows by itself while the game is closed
for (let i = 0; i < FORESTRY.hits[pineTrees[1].kind]; i++) f.chop(pineTrees[1].id);
({ game, f, e } = boot());
now += FORESTRY.selfSeedMs + FORESTRY.growMs + 2000; f._applyT = 0; f.update(0.016, 10); f._applyT = 0; f.update(0.016, 11);
ok(f.stageOf(pineTrees[1].id).stage === 'growing', 'an untended Pine Isle stump sprouts after a long while away');
now += FORESTRY.growMs + 1; f._applyT = 0; f.update(0.016, 12);
ok(f.stageOf(pineTrees[1].id).stage === 'tree', '... and grows back');
// a save from before Pine Isle trees could be chopped loads unchanged
store.set('island-fishing-save', JSON.stringify({ ...raw, forest: { trees: { b0: { choppedAt: now, plantedAt: null } } } }));
({ game, f, e } = boot());
ok(f.stageOf('b0').stage === 'stump' && pineTrees.every((t) => f.stageOf(t.id).stage === 'tree') && game.save.data.saveVersion === 7, 'an older v7 save (home stumps only) loads as it was');
// stoke the fire
const wood0 = e.inventory.count('wood');
e.inventory.add('potato', 3); e.inventory.add('butter', 1);
const fishRecipe = e.kitchen.recipes.find((x) => x.ingredients.every((g) => !g.fish));
if (fishRecipe) {
  for (const g of fishRecipe.ingredients) e.inventory.add(g.item, g.qty * 2);
  const res = e.kitchen.cook(fishRecipe.id, { stoke: true });
  ok(res?.qty === 2 && e.inventory.count('wood') === wood0 - 1, `stoking the fire with a log cooks 2 × ${fishRecipe.name}`);
} else ok(true, 'no fish-free recipe to test stoking (skipped)');
// bad data in the save
store.set('island-fishing-save', JSON.stringify({ saveVersion: 6, forest: { trees: { nope: { choppedAt: 1 }, b0: { choppedAt: now, plantedAt: null } } } }));
({ game, f, e } = boot());
ok(!game.save.data.forest.trees.nope && f.stageOf('b0').stage === 'stump', 'unknown tree ids dropped, known ones kept');
// v5 -> v6
store.set('island-fishing-save', JSON.stringify({ saveVersion: 5, catalog: {}, coins: 40 }));
({ game } = boot());
ok(game.save.data.saveVersion === SAVE_VERSION && game.save.data.forest && game.save.data.coins === 40, 'v5 -> v6 adds the forest, keeps coins');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
