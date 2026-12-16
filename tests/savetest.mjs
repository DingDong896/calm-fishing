const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { SaveGame, SAVE_VERSION } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { rollWeight, formatWeight, fishById, expectedWeight } = await import(root + '/src/data/fish.js');
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };

// 1. brand new player
store.clear();
let s = SaveGame.load();
ok(s.data.saveVersion === SAVE_VERSION && Object.keys(s.data.catalog).length === 0 && s.data.stats.totalCatches === 0, 'fresh save has version, empty catalog, zero catches');
ok(store.has('island-fishing-save'), 'fresh save is written immediately');

// 2. legacy step-3 catalog is imported, old key untouched
store.clear();
store.set('calm-fishing-catalog-v1', JSON.stringify({ perch: { count: 2, best: 20, first: 1000 } }));
s = SaveGame.load();
ok(s.data.catalog.perch.count === 2 && s.data.catalog.perch.bestCm === 20 && s.data.stats.totalCatches === 2, 'legacy catalog imported');
ok(Math.abs(s.data.catalog.perch.bestKg - expectedWeight(fishById('perch'), 20)) < 1e-9, 'legacy weight estimated from length');
ok(store.has('calm-fishing-catalog-v1'), 'legacy data kept, not deleted');
// legacy import happens only once (second load reads the new save, no double counting)
s = SaveGame.load();
ok(s.data.stats.totalCatches === 2, 'legacy not imported twice');

// 3. corrupt save -> fresh start, no crash
store.clear(); store.set('island-fishing-save', '{not json');
s = SaveGame.load();
ok(s.data.saveVersion === SAVE_VERSION, 'corrupt save handled');

// 4. older/partial save gets missing fields filled, existing kept
store.clear();
store.set('island-fishing-save', JSON.stringify({ saveVersion: 1, catalog: { bass: { count: 1, bestKg: 1, bestCm: 40, first: 1, last: 1 } } }));
s = SaveGame.load();
ok(s.data.catalog.bass.bestCm === 40 && s.data.loadout.rod === 'willow' && s.data.stats.totalCatches === 0, 'missing fields filled, catalog kept');
ok(s.data.saveVersion === SAVE_VERSION && s.data.coins >= 0 && Array.isArray(s.data.inventory.fish) && s.data.progression.unlockedRods.includes('willow') && s.data.progression.rods.willow.level === 1, 'v1 partial save migrated to v3 with progression + economy');

// 5. catalog records: new, personal best by weight, longest, counts
store.clear(); s = SaveGame.load(); const c = new Catalog(s);
let r = c.record('bass', 40, 1.0);
ok(r.isNew && !r.isRecord, 'first catch is new');
r = c.record('bass', 38, 1.2);
ok(!r.isNew && r.isRecord && !r.isLongest, 'heavier but shorter = weight record only');
r = c.record('bass', 45, 0.9);
ok(r.isLongest && !r.isRecord, 'longer but lighter = longest only');
const e = c.get('bass');
ok(e.count === 3 && e.bestKg === 1.2 && e.bestCm === 45 && c.totalCaught === 3 && c.speciesCaught === 1, 'entry totals correct');
ok(JSON.parse(store.get('island-fishing-save')).catalog.bass.count === 3, 'every catch is saved to storage');

// 6. weights are sensible for every species across its size range
const { FISH } = await import(root + '/src/data/fish.js');
for (const f of FISH) {
  const lo = rollWeight(f, f.size[0], () => 0.5), hi = rollWeight(f, f.size[1], () => 0.5);
  console.log(`     ${f.id.padEnd(15)} ${f.size[0]}cm ${formatWeight(lo).padStart(8)}  ->  ${f.size[1]}cm ${formatWeight(hi).padStart(8)}`);
}
ok(formatWeight(0.0062) === '6 g' && formatWeight(0.42) === '420 g' && formatWeight(2.351) === '2.35 kg', 'weight formatting');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
