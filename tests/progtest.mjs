// node progtest.mjs "<project root as file:/// URL>"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { SaveGame, SAVE_VERSION } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { FISH, fishById } = await import(root + '/src/data/fish.js');
const { RODS, rodById } = await import(root + '/src/data/gear.js');
const { ZONES } = await import(root + '/src/data/unlocks.js');
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const KEY = 'island-fishing-save';
const fresh = () => { store.clear(); const s = SaveGame.load(); const c = new Catalog(s); return { s, c, p: new Progression(s, c) }; };
const catchFish = (c, p, id, cm) => { const f = fishById(id); cm = cm ?? f.size[0]; c.record(id, cm, 1); return p.onCatch(f, cm, 1); };

// --- data sanity
ok(FISH.length >= 60, `60+ species (${FISH.length})`);
const zoneIds = ZONES.map((z) => z.id);
ok(FISH.every((f) => f.zones.length && f.zones.every((z) => zoneIds.includes(z)) && f.minRodLevel >= 1 && f.look && f.habitat && f.blurb),
  'every fish has valid zones, minRodLevel, look, habitat, blurb');
ok(FISH.filter((f) => f.zones.includes('cove') && !f.zones.includes('shallows')).length === 13, '13 cove-only species');
ok(FISH.filter((f) => f.zones.includes('reef')).length === 19, '19 reef species');
ok(rodById('willow').startLevel === 1 && rodById('willow').maxLevel === 3 && rodById('reef').startLevel === 3 && rodById('reef').maxLevel === 5
  && rodById('midnight').startLevel === 5 && rodById('midnight').maxLevel === 8, 'rod level ranges 1-3, 3-5, 5-8');

// --- fresh save
let { s, c, p } = fresh();
ok(s.data.saveVersion === SAVE_VERSION && SAVE_VERSION >= 2 && s.data.progression, 'fresh save is current version (v' + SAVE_VERSION + ') with progression');
ok(JSON.stringify(s.data.progression.unlockedRods) === '["willow"]' && s.data.progression.rods.willow.level === 1
  && s.data.progression.rods.willow.xp === 0, 'fresh: willow unlocked at level 1, 0 XP');
ok(p.isZoneUnlocked('shallows') && p.isZoneUnlocked('sea') && !p.isZoneUnlocked('cove') && !p.isZoneUnlocked('reef'), 'fresh: only shallows + sea open');
const r0 = p.rod;
ok(r0.id === 'willow' && r0.name && r0.level === 1 && r0.xp === 0 && r0.xpToNext > 0 && r0.maxLevel === 3, `rod getter shape ${JSON.stringify({ id: r0.id, level: r0.level, xp: r0.xp, xpToNext: r0.xpToNext, maxLevel: r0.maxLevel })}`);
ok(p.zoneInfo('cove').hint === 'Catch 20 fish (0/20)' && p.zoneInfo('cove').name === 'Sunset Cove', `cove hint: "${p.zoneInfo('cove').hint}"`);
console.log('     reef hint: ' + p.zoneInfo('reef').hint);
console.log('     reef rod hint: ' + p.rodInfo('reef').hint + ' | midnight hint: ' + p.rodInfo('midnight').hint);

// --- v1 migration (owner-like save: 13 catches of minnow/perch/bass)
store.clear();
const v1 = {
  saveVersion: 1, createdAt: 111, updatedAt: 222,
  catalog: {
    minnow: { count: 6, bestKg: 0.01, bestCm: 10, first: 1, last: 2 },
    perch: { count: 5, bestKg: 0.3, bestCm: 25, first: 1, last: 2 },
    bass: { count: 2, bestKg: 1.9, bestCm: 52, first: 1, last: 2 },
  },
  loadout: { rod: 'willow', reel: 'brass', line: 'mono', bait: 'worm' },
  stats: { totalCatches: 13 },
};
store.set(KEY, JSON.stringify(v1));
s = SaveGame.load(); c = new Catalog(s); p = new Progression(s, c);
ok(s.data.saveVersion === SAVE_VERSION, 'v1 save migrated to current version');
ok(JSON.stringify(s.data.catalog) === JSON.stringify(v1.catalog) && s.data.stats.totalCatches === 13 && s.data.createdAt === 111
  && JSON.stringify(s.data.loadout) === JSON.stringify(v1.loadout), 'v1 catalog, stats, loadout, createdAt intact');
ok(s.data.progression.rods.willow.level === 1 && s.data.progression.rods.willow.xp === 0, 'migrated: willow level 1, 0 XP');
ok(p.loadEvents.unlocked.length === 0 && !p.isZoneUnlocked('cove'), 'owner save (13 catches) unlocks nothing yet');
ok(p.zoneInfo('cove').hint === 'Catch 20 fish (13/20)', `owner cove hint: "${p.zoneInfo('cove').hint}"`);
ok(JSON.parse(store.get(KEY)).saveVersion === SAVE_VERSION, 'migrated save written back');
// v1 save that already qualifies for the cove
store.clear();
store.set(KEY, JSON.stringify({ ...v1, stats: { totalCatches: 25 } }));
s = SaveGame.load(); c = new Catalog(s); p = new Progression(s, c);
ok(p.isZoneUnlocked('cove') && p.loadEvents.unlocked.some((u) => u.id === 'cove'), 'v1 save with 25 catches gets the cove on load');
// v1 with a non-default equipped rod keeps it
store.clear();
store.set(KEY, JSON.stringify({ ...v1, loadout: { ...v1.loadout, rod: 'reef' } }));
s = SaveGame.load(); c = new Catalog(s); p = new Progression(s, c);
ok(s.data.loadout.rod === 'reef' && p.isRodUnlocked('reef') && p.rod.level === 3, 'v1 save with reef rod equipped keeps it (level 3)');

// --- cove unlocks at exactly 20 catches
({ s, c, p } = fresh());
let coveAt = -1;
for (let i = 1; i <= 25; i++) {
  const ev = catchFish(c, p, 'minnow');
  if (ev.unlocked.some((u) => u.type === 'zone' && u.id === 'cove')) coveAt = i;
  if (i === 19) ok(!p.isZoneUnlocked('cove'), 'cove still locked at 19 catches');
}
ok(coveAt === 20 && p.isZoneUnlocked('cove'), `cove unlocks on the 20th catch (got ${coveAt})`);
// reload keeps it
s = SaveGame.load(); c = new Catalog(s); p = new Progression(s, c);
ok(p.isZoneUnlocked('cove') && p.loadEvents.unlocked.length === 0, 'cove stays unlocked after reload, no duplicate event');

// --- reef needs the full species set
({ s, c, p } = fresh());
for (let i = 0; i < 40; i++) catchFish(c, p, 'minnow');
catchFish(c, p, 'perch');
ok(!p.isZoneUnlocked('reef'), 'reef locked with minnow+perch (and 40+ catches)');
catchFish(c, p, 'cove_trout');
ok(!p.isZoneUnlocked('reef'), 'reef locked with minnow+perch+cove trout (no bass)');
const evR = catchFish(c, p, 'bass');
ok(p.isZoneUnlocked('reef') && evR.unlocked.some((u) => u.id === 'reef' && u.name === 'Coral Reef'), 'reef unlocks once minnow, perch, bass and a cove fish are caught');
({ s, c, p } = fresh());
['minnow', 'perch', 'bass', 'moonfin'].forEach((id) => catchFish(c, p, id));
ok(!p.isZoneUnlocked('reef'), 'reef locked without any cove species');

// --- rod XP levels up and caps
({ s, c, p } = fresh());
let lastLevelUp = null, n = 0;
while (p.rod.level < 3 && n < 500) { const ev = catchFish(c, p, 'minnow'); if (ev.levelUp) lastLevelUp = ev.levelUp; n++; }
ok(p.rod.level === 3 && lastLevelUp?.level === 3 && lastLevelUp.rodName === 'Willow Starter Rod', `willow reaches level 3 after ${n} minnows`);
ok(p.isRodUnlocked('reef'), 'reef rod unlocked when willow hits max level');
const evMax = catchFish(c, p, 'bass', 60);
ok(p.rod.level === 3 && p.rod.xp === 0 && p.rod.xpToNext === 0 && evMax.xpGained === 0 && !evMax.levelUp, 'willow stops at max level 3 (no more XP)');
// rare big fish gives more XP than small common
({ s, c, p } = fresh());
const xSmall = catchFish(c, p, 'minnow', 6).xpGained;
const xBig = catchFish(c, p, 'minnow', 11).xpGained;
ok(xBig > xSmall, `bigger fish gives more XP (${xSmall} vs ${xBig})`);
// midnight: levels 5..8, cap 8
store.clear();
s = SaveGame.load(); s.data.progression.unlockedRods.push('midnight'); c = new Catalog(s); p = new Progression(s, c);
ok(p.equipRod('midnight') && p.rod.level === 5, 'midnight starts at level 5');
for (let i = 0; i < 400; i++) catchFish(c, p, 'moonfin', 80);
ok(p.rod.level === 8 && p.rod.xpToNext === 0, 'midnight caps at level 8');

// --- equipRod refuses locked rods
({ s, c, p } = fresh());
ok(p.equipRod('reef') === false && s.data.loadout.rod === 'willow', 'equipRod refuses a locked rod');
ok(p.equipRod('nope') === false, 'equipRod refuses an unknown rod');
let notified = 0; p.subscribe(() => notified++);
s.data.progression.unlockedRods.push('reef');
ok(p.equipRod('reef') === true && s.data.loadout.rod === 'reef' && JSON.parse(store.get(KEY)).loadout.rod === 'reef' && notified === 1, 'equipRod equips an unlocked rod, saves, notifies');

// --- midnight unlock: 8 distinct species
({ s, c, p } = fresh());
const order = ['minnow', 'perch', 'bass', 'moonfin', 'cove_trout', 'sunset_snapper', 'clownfish'];
order.forEach((id) => catchFish(c, p, id));
ok(!p.isRodUnlocked('midnight'), 'midnight locked at 7 species');
const evM = catchFish(c, p, 'azure_tang');
ok(p.isRodUnlocked('midnight') && evM.unlocked.some((u) => u.type === 'rod' && u.id === 'midnight'), 'midnight unlocks at 8 species');

// --- rollFish: thousands of rolls per zone x rod level x unlock state
function rollCheck(label, setup) {
  store.clear();
  const s = SaveGame.load(); const c = new Catalog(s);
  setup(s);
  const p = new Progression(s, c);
  const level = p.rod.level;
  let bad = 0, undef = 0; const seen = {};
  for (const zone of ['shallows', 'sea', 'cove', 'reef', 'bogus', undefined]) {
    for (let i = 0; i < 3000; i++) {
      const depth = (i % 50) / 10; // 0..4.9 m
      const f = p.rollFish({ zone, depth });
      if (!f) { undef++; continue; }
      seen[f.id] = (seen[f.id] || 0) + 1;
      const tooHigh = f.minRodLevel > level;
      const lockedZone = !f.zones.some((z) => p.isZoneUnlocked(z));
      const effectiveZone = p.isZoneUnlocked(zone) ? zone : (depth >= 2.5 ? 'sea' : 'shallows');
      const wrongZone = !f.zones.includes(effectiveZone) && !f.zones.includes('shallows');
      if (tooHigh || lockedZone || wrongZone) bad++;
    }
  }
  ok(bad === 0 && undef === 0, `rollFish ${label} (rod lv ${level}): ${bad} bad, ${undef} undefined · ${Object.entries(seen).map(([k, v]) => k + ':' + v).join(' ')}`);
}
const unlockAll = (s) => { s.data.progression.unlockedZones.push('cove', 'reef'); };
const withRod = (id, level) => (s) => {
  if (!s.data.progression.unlockedRods.includes(id)) s.data.progression.unlockedRods.push(id);
  s.data.progression.rods[id] = { level, xp: 0, catches: 0 };
  s.data.loadout.rod = id;
};
rollCheck('fresh, zones locked', () => {});
for (const [id, lv] of [['willow', 1], ['willow', 2], ['willow', 3], ['reef', 3], ['reef', 4], ['reef', 5], ['midnight', 5], ['midnight', 6], ['midnight', 8]]) {
  rollCheck(`all zones open, ${id}`, (s) => { unlockAll(s); withRod(id, lv)(s); });
}
rollCheck('cove only open, willow 1', (s) => { s.data.progression.unlockedZones.push('cove'); });
// specific: reef zone with lv1 rod should fall back (no reef fish allowed), never a reef fish
{
  store.clear(); const s = SaveGame.load(); unlockAll(s); const c = new Catalog(s); const p = new Progression(s, c);
  let reefFish = 0; for (let i = 0; i < 3000; i++) if (p.rollFish({ zone: 'reef', depth: 2 }).zones.includes('reef')) reefFish++;
  ok(reefFish === 0, 'reef with a level-1 rod never gives reef fish (falls back to shallows fish)');
  let moon = 0; for (let i = 0; i < 3000; i++) if (p.rollFish({ zone: 'sea', depth: 4 }).id === 'moonfin') moon++;
  ok(moon === 0, 'moonfin (needs rod 3) never bites a level-1 willow');
  withRod('willow', 3)(s); const p3 = new Progression(s, c);
  moon = 0; for (let i = 0; i < 3000; i++) if (p3.rollFish({ zone: 'sea', depth: 4 }).id === 'moonfin') moon++;
  ok(moon > 0, `moonfin bites a level-3 willow in deep sea (${moon}/3000)`);
  let lockedCove = 0;
  store.clear(); const s2 = SaveGame.load(); const p2 = new Progression(s2, new Catalog(s2));
  for (let i = 0; i < 3000; i++) { const f = p2.rollFish({ zone: 'cove', depth: 3 }); if (!f.zones.includes('sea')) lockedCove++; }
  ok(lockedCove === 0, 'locked cove + deep cast falls back to sea fish');
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
