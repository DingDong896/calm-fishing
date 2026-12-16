// node shoptest.mjs "file:///C:/Users/brand/Desktop/Fishing Three.js"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { SaveGame } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { Economy } = await import(root + '/src/economy/Economy.js');
const { TackleShop } = await import(root + '/src/progression/TackleShop.js');
const { RODS, REELS, LINES, BAITS, resolveLoadout } = await import(root + '/src/data/gear.js');
const { GEAR_PRICES, UPGRADES, applyRodUpgrades, upgradeCost } = await import(root + '/src/data/shop.js');
const { FishFight } = await import(root + '/src/fishing/FishFight.js');
const { FISH, pickFish } = await import(root + '/src/data/fish.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const KEY = 'island-fishing-save';
const boot = () => {
  const save = SaveGame.load(); const c = new Catalog(save); const p = new Progression(save, c); const e = new Economy(save, c, p);
  const game = { save, progression: p, economy: e, modes: new Map() };
  game.shop = new TackleShop(game);
  return game;
};

// data sanity
for (const [kind, list] of Object.entries({ rod: RODS, reel: REELS, line: LINES, bait: BAITS }))
  ok(list.every((x) => typeof GEAR_PRICES[kind][x.id] === 'number'), `every ${kind} has a price`);
ok(UPGRADES.length === 5 && UPGRADES.every((u) => u.max === 5), '5 upgrade tracks of 5 levels (25 per rod)');
const total = RODS.reduce((s, r) => s + UPGRADES.reduce((t, u) => t + Array.from({ length: u.max }, (_, i) => upgradeCost(u, r, i + 1)).reduce((a, b) => a + b, 0), 0), 0);
console.log('     cost to max every upgrade on every rod:', total);

// fresh game
store.clear();
let g = boot();
ok(g.save.data.saveVersion >= 5 && JSON.stringify(g.save.data.gear) === JSON.stringify({ reel: ['brass'], line: ['mono'], bait: ['worm'], gadget: [] }), 'fresh v5 save owns the starter kit');
const c0 = g.economy.wallet.coins;
ok(!g.shop.buy('reel', 'tidewater') || c0 >= 320, 'cannot buy without coins');
g.save.data.coins = 20000;
ok(g.shop.buy('reel', 'tidewater') && g.shop.owns('reel', 'tidewater') && g.save.data.coins === 20000 - 320, 'buy a reel spends coins');
ok(!g.shop.buy('reel', 'tidewater'), 'cannot buy twice');
ok(g.shop.equip('reel', 'tidewater') && g.save.data.loadout.reel === 'tidewater', 'equip bought reel');
ok(!g.shop.equip('bait', 'squid'), 'cannot equip bait you do not own');
ok(g.shop.buyRod('reef') && g.progression.isRodUnlocked('reef') && g.save.data.progression.rods.reef.level === 3, 'buy a rod unlocks it at its start level');
ok(g.save.data.stats.coinsSpent === 320 + 450, 'coinsSpent tracked');
ok(g.shop.buyUpgrade('willow', 'luck') && g.shop.upgradeLevels('willow').luck === 1, 'buy a luck upgrade');
for (let i = 0; i < 6; i++) g.shop.buyUpgrade('willow', 'luck');
ok(g.shop.upgradeLevels('willow').luck === 5, 'upgrade caps at 5');
ok(!g.shop.buyUpgrade('aurora', 'luck'), 'cannot upgrade a rod you do not own');

// effects
const willow = RODS[0];
const up = applyRodUpgrades(willow, { luck: 5, strength: 5, size: 5, cast: 5, hookset: 5 });
ok(up.stats.power > willow.stats.power * 1.39 && up.luck.legendary === 2 && up.sizeBias === 0.6 && Math.abs(up.hookWindow - 1.5) < 1e-9, 'maxed upgrades: +40% power, x2 legendary, 60% trophy chance, +50% strike');
// luck shifts rarity
const pool = FISH.filter((f) => f.zones.includes('sea'));
const share = (attract) => { let r = 0; let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647); for (let i = 0; i < 20000; i++) if (pickFish(pool, 1, rnd, { fromBoat: true, attract })?.rarity.match(/rare|legendary/)) r++; return r / 20000; };
const base = share(null), lucky = share({ common: 1, uncommon: 1.4, rare: 1.75, legendary: 2 });
ok(lucky > base * 1.15, `luck makes rare+legendary fish more likely (${(base * 100).toFixed(1)}% -> ${(lucky * 100).toFixed(1)}%)`);
// fight: better gear lands a fish faster
const fish = FISH.find((f) => f.rarity === 'rare');
const land = (gear) => { let t = 0; const f = new FishFight(fish, fish.size[1], 14, gear); let rs = Math.random; let s = 7; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  while (!f.landed && !f.escaped && t < 300) { f.update(1 / 30, f.tension < 0.85, f.running ? -f.runDir : 0); t += 1 / 30; } Math.random = rs; return t; };
const starter = resolveLoadout(), pro = resolveLoadout({ rod: 'midnight', reel: 'storm', line: 'braid', bait: 'squid' });
pro.rod = applyRodUpgrades(pro.rod, { strength: 5 });
const t0 = land(starter), t1 = land(pro);
ok(t1 < t0, `pro gear lands a rare fish faster (${t0.toFixed(1)}s -> ${t1.toFixed(1)}s)`);
ok(land(null) > 0, 'fight still works with no gear (old callers)');

// migration v4 -> v5 keeps equipped gear
store.clear();
store.set(KEY, JSON.stringify({ saveVersion: 4, catalog: {}, loadout: { rod: 'willow', reel: 'tidewater', line: 'mono', bait: 'spinner' }, coins: 50 }));
g = boot();
ok(g.save.data.saveVersion >= 5 && g.shop.owns('reel', 'tidewater') && g.shop.owns('bait', 'spinner') && g.shop.owns('bait', 'worm') && g.save.data.coins === 50, 'v4 -> v5 keeps equipped reel/bait as owned');
// reload keeps purchases + upgrades
g.save.data.coins = 5000; g.shop.buy('line', 'fluoro'); g.shop.buyUpgrade('willow', 'size');
g = boot();
ok(g.shop.owns('line', 'fluoro') && g.shop.upgradeLevels('willow').size === 1, 'purchases and upgrades survive a reload');
// corrupt fields
store.set(KEY, JSON.stringify({ saveVersion: 5, gear: { reel: 'oops', bait: ['nope', 'shrimp'] }, progression: { rods: { willow: { level: 1, xp: 0, catches: 0, upg: { luck: 99, size: 'x' } } }, unlockedRods: ['willow'] } }));
g = boot();
ok(g.shop.owns('reel', 'brass') && !g.shop.owns('bait', 'nope') && g.shop.owns('bait', 'shrimp') && g.shop.upgradeLevels('willow').luck === 5 && g.shop.upgradeLevels('willow').size === 0, 'bad gear/upgrade data cleaned up safely');
g.save.data.coins = 20000;
ok(g.shop.buyGadget('boombox') && g.save.data.gear.gadget.includes('boombox') && !g.shop.buyGadget('boombox'), 'boombox can be bought once');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
