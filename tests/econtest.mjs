// node econtest.mjs "file:///<path to the project>"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { SaveGame, SAVE_VERSION } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { Economy } = await import(root + '/src/economy/Economy.js');
const { FISH, fishById, rollSize, rollWeight } = await import(root + '/src/data/fish.js');
const { STARTING, ITEMS } = await import(root + '/src/data/items.js');
const { CROPS } = await import(root + '/src/data/crops.js');
const { RECIPES } = await import(root + '/src/data/recipes.js');
const { DELIVERY } = await import(root + '/src/data/supplies.js');
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const KEY = 'island-fishing-save';
const boot = () => { const s = SaveGame.load(); const c = new Catalog(s); const p = new Progression(s, c); return { s, c, p, e: new Economy(s, c, p) }; };
const fresh = () => { store.clear(); return boot(); };
const fishOf = (id, frac = 0.5) => { const f = fishById(id); const cm = Math.round(f.size[0] + (f.size[1] - f.size[0]) * frac); return { id, cm, kg: rollWeight(f, cm, () => 0.5) }; };

// ---------------------------------------------------------------- save
let { s, c, p, e } = fresh();
ok(SAVE_VERSION >= 3 && s.data.saveVersion === SAVE_VERSION, 'fresh save is current version');
ok(e.wallet.coins === STARTING.coins && e.inventory.count('seed_potato') === STARTING.items.seed_potato, `fresh: ${STARTING.coins} coins + ${STARTING.items.seed_potato} potato seeds`);
ok(s.data.farm.plots.length === 6 && e.farm.plots === 6 && s.data.supplies.order === null, 'fresh: 6 empty plots, no order');

const v2 = {
  saveVersion: 2, createdAt: 111, updatedAt: 222,
  catalog: { minnow: { count: 9, bestKg: 0.01, bestCm: 10, first: 1, last: 2 }, bass: { count: 4, bestKg: 2, bestCm: 55, first: 1, last: 2 } },
  loadout: { rod: 'willow', reel: 'brass', line: 'mono', bait: 'worm' },
  stats: { totalCatches: 13 },
  progression: { rods: { willow: { level: 2, xp: 17, catches: 13 } }, unlockedRods: ['willow'], unlockedZones: ['shallows', 'sea'] },
};
store.clear(); store.set(KEY, JSON.stringify(v2));
({ s, c, p, e } = boot());
ok(s.data.saveVersion === SAVE_VERSION, 'v2 save migrated to current version');
ok(JSON.stringify(s.data.catalog) === JSON.stringify(v2.catalog) && JSON.stringify(s.data.progression.rods) === JSON.stringify(v2.progression.rods)
  && s.data.stats.totalCatches === 13 && s.data.createdAt === 111 && JSON.stringify(s.data.loadout) === JSON.stringify(v2.loadout), 'v2 catalog, progression, stats, loadout kept');
ok(e.inventory.fish().length === 0 && e.wallet.coins === STARTING.coins && e.inventory.count('seed_potato') === 4, 'migrated: past catches not turned into items; starter coins + seeds');
ok(['fishSold', 'coinsEarned', 'mealsCooked', 'mealsEaten'].every((k) => s.data.stats[k] === 0), 'migrated: new stats at 0');
// v1 -> v3 chain
store.clear(); store.set(KEY, JSON.stringify({ saveVersion: 1, catalog: v2.catalog, stats: { totalCatches: 13 } }));
({ s, c, p, e } = boot());
ok(s.data.saveVersion === SAVE_VERSION && s.data.progression.rods.willow.level === 1 && s.data.catalog.bass.count === 4 && e.wallet.coins === STARTING.coins, 'v1 save migrates all the way to current version');
// reload keeps economy state and doesn't re-grant starter coins
e.wallet.spend(10); e.inventory.addFish(fishOf('perch'));
({ s, c, p, e } = boot());
ok(e.wallet.coins === STARTING.coins - 10 && e.inventory.fish().length === 1, 'economy state persists across reload (no double starter grant)');

// Pine Isle lake fish: no save format change. A save from before the lake (no 'pine' zone, no lake fish)
// loads as it was, the lake opens, and a lake catch is kept in the catalog and the bag across a reload.
({ s, c, p, e } = fresh());
const before = JSON.parse(store.get(KEY));
before.progression.unlockedZones = ['shallows', 'sea', 'cove'];
before.catalog = { minnow: { count: 3, bestKg: 0.01, bestCm: 9, first: 1, last: 2 } };
store.set(KEY, JSON.stringify(before));
({ s, c, p, e } = boot());
ok(s.data.saveVersion === SAVE_VERSION && SAVE_VERSION === 7 && p.isZoneUnlocked('pine') && s.data.catalog.minnow.count === 3, 'pre-lake save: same version, catalog kept, Pine Isle lake open');
let lake = 0;
for (let i = 0; i < 400; i++) if (p.rollFish({ zone: 'pine', depth: 3 }).zones.includes('pine')) lake++;
ok(lake === 400, `starter rod at Pine Isle: every bite is a lake fish (${lake}/400)`);
const lf = fishOf('lake_trout', 0.7);
c.record(lf.id, lf.cm, lf.kg); e.inventory.addFish(lf);
({ s, c, p, e } = boot());
ok(c.get('lake_trout')?.count === 1 && e.inventory.fish().some((f) => f.id === 'lake_trout') && JSON.parse(store.get(KEY)).catalog.lake_trout.bestCm === lf.cm,
  'a lake trout stays in the catalog and the bag after a reload');

// ---------------------------------------------------------------- inventory
({ s, c, p, e } = fresh());
const a = e.inventory.addFish(fishOf('minnow')), b = e.inventory.addFish(fishOf('bass'));
ok(a.type === 'fish' && a.uid !== b.uid && a.caughtAt > 0 && e.inventory.fish().length === 2, 'addFish stores fish items with unique uids');
ok(e.inventory.add('potato', 5) && e.inventory.count('potato') === 5, 'add stacks');
ok(!e.inventory.remove('potato', 6) && e.inventory.count('potato') === 5, 'remove refuses more than you have');
ok(e.inventory.remove('potato', 5) && e.inventory.count('potato') === 0 && !e.inventory.items().some((x) => x.id === 'potato'), 'remove empties the stack');
ok(!e.inventory.add('nonsense', 1), 'unknown item refused');
ok(e.inventory.items().every((x) => x.qty > 0), 'items() is stacked [{id, qty}]');

// ---------------------------------------------------------------- prices
const m = e.market;
ok(FISH.every((f) => m.priceOf(fishOf(f.id, 0)) > 0), 'every fish has a positive price');
ok(m.priceOf(fishOf('bass', 1)) > m.priceOf(fishOf('bass', 0)), `heavier bass sells for more (${m.priceOf(fishOf('bass', 0))} -> ${m.priceOf(fishOf('bass', 1))})`);
const sameKg = 1;
ok(m.priceOf({ id: 'moonfin', kg: sameKg }) > m.priceOf({ id: 'bass', kg: sameKg }) && m.priceOf({ id: 'bass', kg: sameKg }) > m.priceOf({ id: 'perch', kg: sameKg }),
  'at equal weight: rare > uncommon > common');
const pineFish = FISH.filter((f) => f.zones.includes('pine'));
const top = (rar) => Math.max(...FISH.filter((f) => f.rarity === rar && !f.zones.includes('pine')).map((f) => m.priceOf(fishOf(f.id, 1))));
ok(pineFish.every((f) => m.priceOf(fishOf(f.id, 1)) <= top(f.rarity)), 'no lake fish outprices the best fish of its rarity elsewhere: '
  + pineFish.map((f) => `${f.id} ${m.priceOf(fishOf(f.id, 0))}-${m.priceOf(fishOf(f.id, 1))} (best ${f.rarity} ${top(f.rarity)})`).join(', '));
console.log('     prices (min..max size): ' + FISH.map((f) => `${f.id} ${m.priceOf(fishOf(f.id, 0))}-${m.priceOf(fishOf(f.id, 1))}`).join(', '));
ok(RECIPES.every((r) => r.price > 0) && ITEMS.filter((i) => i.kind === 'crop').every((i) => i.sellPrice > 0), 'meals and crops have prices');

// ---------------------------------------------------------------- selling
let coins0 = e.wallet.coins;
const expect = m.priceOf(a);
ok(m.sellFish([a.uid]) === expect && e.wallet.coins === coins0 + expect && !e.inventory.getFish(a.uid), 'sellFish adds coins and removes the fish');
ok(m.sellFish([a.uid]) === 0, 'selling a fish twice gives nothing');
e.inventory.add('carrot', 3);
coins0 = e.wallet.coins;
ok(m.sellItem('carrot', 10) === 15 && e.inventory.count('carrot') === 0 && e.wallet.coins === coins0 + 15, 'sellItem sells what you have (capped)');
ok(m.sellItem('seed_potato', 1) === 0 && e.inventory.count('seed_potato') === 4, 'seeds are not bought by the market');
ok(s.data.stats.fishSold === 1 && s.data.stats.coinsEarned === expect + 15, 'sale stats tracked');

// ---------------------------------------------------------------- farming
({ s, c, p, e } = fresh());
const T = 1_000_000_000_000;
const potato = CROPS.find((x) => x.id === 'potato');
ok(!e.farm.plant(0, 'carrot', T), 'cannot plant without seeds');
ok(e.farm.plant(0, 'potato', T) && e.inventory.count('seed_potato') === 3, 'plant uses one seed');
ok(!e.farm.plant(0, 'potato', T), 'cannot plant an occupied plot');
const stages = [0, 0.34, 0.67, 0.99, 1, 50].map((f) => e.farm.plotState(0, T + potato.growMs * f));
ok(stages.map((x) => x.stage).join() === '0,1,2,2,3,3' && !stages[3].ready && stages[4].ready && stages[5].ready, `stages advance with time: ${stages.map((x) => x.stage).join(',')}`);
ok(stages[5].progress === 1 && stages[5].cropId === 'potato', 'no wilting: still ready 50x later');
ok(e.farm.harvest(0, T + potato.growMs * 0.5) === null, 'cannot harvest before ready');
const h = e.farm.harvest(0, T + potato.growMs * 50);
ok(h && h.cropId === 'potato' && h.qty === potato.yield && e.inventory.count('potato') === potato.yield && e.farm.plotState(0).cropId === null, 'harvest gives crops and frees the plot');
// update() events
({ s, c, p, e } = fresh());
const evs = []; e.subscribe((ev) => evs.push(ev.type));
const now0 = Date.now();
e.farm.plant(1, 'potato', now0);
e.update(now0); e.update(now0 + 1000);
ok(!evs.includes('cropReady'), 'no cropReady while growing');
e.update(now0 + potato.growMs + 1);
e.update(now0 + potato.growMs + 2000);
ok(evs.filter((x) => x === 'cropReady').length === 1, 'cropReady fires exactly once');

// ---------------------------------------------------------------- cooking
({ s, c, p, e } = fresh());
const k = e.kitchen;
ok(!k.canCook('fish_chips') && k.cook('fish_chips') === null, 'cannot cook without ingredients');
e.inventory.add('potato', 2);
ok(!k.canCook('fish_chips'), 'still refused without a fish');
const small = e.inventory.addFish(fishOf('minnow', 0)), big = e.inventory.addFish(fishOf('bass', 1));
const meal = k.cook('fish_chips');
ok(meal && meal.id === 'fish_chips' && e.inventory.count('fish_chips') === 1 && e.inventory.count('potato') === 0, 'cook consumes ingredients and gives the meal');
ok(!e.inventory.getFish(small.uid) && e.inventory.getFish(big.uid), 'cook uses the least valuable fish, keeps the prize');
// specific requirements claim fish first
({ s, c, p, e } = fresh());
e.inventory.add('carrot', 2); e.inventory.add('butter', 1);
e.inventory.addFish(fishOf('perch'));
ok(e.kitchen.canCook('buttered_perch'), 'specific species recipe works with that fish');
e.inventory.addFish(fishOf('bass'));
ok(!e.kitchen.canCook('beet_fillet') && e.kitchen.check('beet_fillet').lines[0].ok, 'beet fillet: fish ok (uncommon) but beets/herbs missing');
ok(e.kitchen.check('cove_chowder').lines[0].ok === true, 'cove chowder accepts perch (perch lives in the cove too)');
({ s, c, p, e } = fresh()); e.inventory.addFish(fishOf('bass'));
ok(e.kitchen.check('cove_chowder').lines[0].ok === false, 'cove chowder refuses a non-cove fish (bass)');
ok(RECIPES.every((r) => r.ingredients.some((g) => g.fish) && r.ingredients.some((g) => g.item && CROPS.some((cr) => cr.id === g.item))), 'every recipe combines fish and crops');
// meals worth more than ingredients (fish at a typical price for the requirement)
const typical = { any: 6, common: 6, uncommon: 22, rare: 70, cove: 8, reef: 8, perch: 7 };
const ingValue = (r) => r.ingredients.reduce((sum, g) => {
  if (g.item) return sum + (ITEMS.find((i) => i.id === g.item).sellPrice ?? { butter: 6, herbs: 5 }[g.item]) * g.qty;
  const f = g.fish; return sum + (typical[f.id || f.zone || f.rarity || 'any'] || 6) * g.qty;
}, 0);
ok(RECIPES.every((r) => r.price > ingValue(r)), 'every meal sells for more than its ingredients: ' + RECIPES.map((r) => `${r.id} ${ingValue(r)}->${r.price}`).join(', '));
// eating
({ s, c, p, e } = fresh());
e.inventory.add('fish_chips', 1);
const eaten = e.eat('fish_chips');
ok(eaten && eaten.message && e.inventory.count('fish_chips') === 0 && s.data.stats.mealsEaten === 1, 'eating a meal: message + stat');
ok(e.eat('fish_chips') === null && e.eat('potato') === null, 'cannot eat what you lack or non-meals');

// ---------------------------------------------------------------- supplies
({ s, c, p, e } = fresh());
const sup = e.supplies;
ok(sup.catalog.length >= 3 && ['seed_potato', 'seed_carrot', 'seed_beet'].every((id) => sup.catalog.some((x) => x.id === id && x.price > 0)), 'supply catalog has seeds for all 3 crops');
ok(!sup.order({ seed_beet: 30 }, T), 'order refused when you cannot afford it');
ok(e.wallet.coins === STARTING.coins && sup.delivery(T).status === 'none', 'nothing spent on a refused order');
ok(!sup.order({}, T) && !sup.order([{ id: 'nope', qty: 2 }], T), 'empty / invalid cart refused');
const cost = sup.costOf([{ id: 'seed_carrot', qty: 2 }, { id: 'seed_potato', qty: 1 }]);
ok(sup.order([{ id: 'seed_carrot', qty: 2 }, { id: 'seed_potato', qty: 1 }], T) && e.wallet.coins === STARTING.coins - cost, `order spends coins (${cost})`);
ok(!sup.order({ seed_potato: 1 }, T), 'only one order at a time');
const d0 = sup.delivery(T);
ok(d0.status === 'enRoute' && d0.etaMs >= 45_000 && d0.etaMs <= 90_000, `delivery enRoute, eta ${d0.etaMs / 1000}s (45-90)`);
ok(sup.collect(T + 1000).length === 0 && e.inventory.count('seed_carrot') === 0, 'cannot collect while en route');
const evs2 = []; e.subscribe((ev) => evs2.push(ev.type));
e.update(T + 1000);
e.update(T + d0.etaMs);
e.update(T + d0.etaMs + 5000);
ok(sup.delivery(T + d0.etaMs).status === 'arrived' && evs2.filter((x) => x === 'deliveryArrived').length === 1, 'enRoute -> arrived after the wait; deliveryArrived fires once');
ok(sup.delivery(T + 365 * 86400_000).status === 'arrived', 'an arrived delivery never expires');
const got = sup.collect(T + d0.etaMs);
ok(got.length === 2 && e.inventory.count('seed_carrot') === 2 && e.inventory.count('seed_potato') === 5 && sup.delivery().status === 'none', 'collect adds items, status back to none');
ok(sup.travelMs({ seed_potato: 1, seed_carrot: 1, seed_beet: 1, butter: 1, herbs: 1 }) <= DELIVERY.maxMs, 'delivery time capped');

// ---------------------------------------------------------------- loop simulation
({ s, c, p, e } = fresh());
let t = T, rng = 12345;
const rand = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648);
const coinsStart = e.wallet.coins;
for (let i = 0; i < 20; i++) {
  const f = p.rollFish({ zone: i % 3 ? 'shallows' : 'sea', depth: (i % 5) * 0.8 }, rand);
  const cm = rollSize(f, rand), kg = rollWeight(f, cm, rand);
  c.record(f.id, cm, kg); p.onCatch(f, cm, kg); e.inventory.addFish({ id: f.id, cm, kg });
  t += 40_000; // ~40 s per catch
}
// keep 4 cheapest fish for cooking, sell the rest
const keep = e.inventory.fish().sort((x, y) => e.market.priceOf(x) - e.market.priceOf(y)).slice(0, 4).map((f) => f.uid);
const fishCoins = e.market.sellFish(e.inventory.fish().filter((f) => !keep.includes(f.uid)).map((f) => f.uid));
console.log(`     20 catches in ~${Math.round((t - T) / 60000)} min; sold 16 fish for ${fishCoins} coins (wallet ${e.wallet.coins})`);
ok(e.sup = e.supplies.order({ seed_potato: 6, seed_carrot: 4 }, t), 'can afford seeds after selling fish');
t += e.supplies.delivery(t).etaMs; e.supplies.collect(t);
for (let i = 0; i < 6; i++) e.farm.plant(i, i < 4 ? 'potato' : 'carrot', t); // plant 4 potato + 2 carrot (+ starter seeds left)
t += 5 * 60_000;
for (let i = 0; i < 6; i++) e.farm.harvest(i, t);
for (let i = 0; i < 6; i++) e.farm.plant(i, i < 4 ? 'potato' : 'carrot', t);
t += 5 * 60_000;
for (let i = 0; i < 6; i++) e.farm.harvest(i, t);
let cooked = 0;
while (e.kitchen.canCook('fish_chips')) { e.kitchen.cook('fish_chips'); cooked++; }
const mealCoins = e.market.sellItem('fish_chips', 99);
const veg = e.market.sellItem('potato', 99) + e.market.sellItem('carrot', 99);
const minutes = Math.round((t - T) / 60000);
console.log(`     cooked ${cooked} Fish & Chips -> ${mealCoins} coins; leftover veg ${veg}; wallet ${coinsStart} -> ${e.wallet.coins} after ~${minutes} min`);
ok(e.wallet.coins > coinsStart + 100, 'loop is profitable (gained over 100 coins)');
ok(minutes >= 20 && e.wallet.coins < 2000, 'but not instant (takes 20+ minutes, no runaway coins)');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
