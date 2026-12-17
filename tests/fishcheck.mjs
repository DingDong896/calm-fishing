// node fishcheck.mjs "file:///<path to the project>"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { FISH, RARITY } = await import(root + '/src/data/fish.js');
const { createFishModel, setFishOpacity, animateFish } = await import(root + '/src/fishing/fishModel.js');
const { SaveGame } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ZONES = ['shallows', 'sea', 'cove', 'reef', 'pine'];
ok(new Set(FISH.map((f) => f.id)).size === FISH.length, `unique ids (${FISH.length} species)`);
const orig = ['minnow', 'perch', 'bass', 'moonfin', 'cove_trout', 'sunset_snapper', 'dusk_eel', 'clownfish', 'azure_tang', 'parrotfish', 'lionfish'];
ok(orig.every((id) => FISH.some((f) => f.id === id)), 'original 11 ids kept');
const bad = FISH.filter((f) => !(f.zones.length && f.zones.every((z) => ZONES.includes(z)) && RARITY[f.rarity] && f.size[0] > 0 && f.size[1] > f.size[0]
  && f.minRodLevel >= 1 && f.minRodLevel <= 8 && f.look && f.habitat && f.blurb && f.weight > 0));
ok(bad.length === 0, 'valid zones/rarity/sizes/rod level/look/habitat/blurb ' + bad.map((f) => f.id));
ok(FISH.filter((f) => f.zones.includes('reef')).every((f) => f.minRodLevel >= 3), 'reef fish need rod level 3+');
// Pine Isle lake: its own species, a starter-rod mix and one prize fish
const pine = FISH.filter((f) => f.zones.includes('pine'));
ok(pine.length >= 6 && pine.every((f) => f.zones.length === 1), `${pine.length} Pine Isle lake species, found nowhere else`);
ok(pine.filter((f) => f.rarity === 'common' && f.minRodLevel === 1).length >= 3 && pine.filter((f) => f.rarity === 'legendary').length === 1,
  'the lake has 3+ starter-rod commons and exactly one legendary');
ok(pine.every((f) => /Pine Isle/.test(f.habitat)), 'every lake fish says Pine Isle in its catalog hint');
ok(FISH.filter((f) => f.fight).every((f) => Object.keys(f.fight).every((k) => k in RARITY.common.fight)), 'species fight tweaks only use known keys');
{
  const { FishFight } = await import(root + '/src/fishing/FishFight.js');
  const pike = FISH.find((f) => f.id === 'northern_pike'), burbot = FISH.find((f) => f.id === 'lake_burbot');
  const fp = new FishFight(pike, pike.size[0], 10), fb = new FishFight(burbot, burbot.size[0], 10), fr = new FishFight({ rarity: 'rare', size: [10, 20] }, 10, 10);
  ok(fp.shakeRate === 1.8 && fp.stamina === RARITY.rare.fight.stamina && fb.jumpy === 0 && fr.shakeRate === RARITY.rare.fight.shakeRate,
    `fight feel: the pike shakes harder (${fp.shakeRate}/s), the burbot never jumps, others keep their rarity's fight`);
}
let built = 0;
for (const f of FISH) {
  try { const m = createFishModel(f); const t = createFishModel(f, { transparent: true }); animateFish(m, 1, 1); setFishOpacity(t, 0.5);
    if (m.userData.tail && m.userData.body && m.userData.mats.length >= 4) built++; else console.log('bad userData', f.id);
  } catch (e) { console.log('THROW', f.id, e.message); }
}
ok(built === FISH.length, `every model builds (${built}/${FISH.length})`);
console.log('by rarity:', Object.keys(RARITY).map((r) => r + ' ' + FISH.filter((f) => f.rarity === r).length).join(', '));

// balance: % mix per zone at rod levels 1,3,5,8 (all zones open)
const depthFor = { shallows: [0.3, 2.4], sea: [2.6, 3.8], cove: [0.5, 3.5], reef: [0.5, 3.5], pine: [0.8, 6] };
const rodFor = (lv) => (lv <= 3 ? 'willow' : lv <= 5 ? 'reef' : 'midnight');
let rng = 7; const rand = () => (rng = (rng * 16807) % 2147483647) / 2147483647;
const { setFishingFromBoat } = await import(root + '/src/data/fish.js');
for (const boat of [false, true]) {
  setFishingFromBoat(boat);
  for (const zone of boat ? ['sea'] : ZONES) for (const lv of [1, 3, 5, 8]) {
    store.clear(); const s = SaveGame.load(); s.data.progression.unlockedZones.push('cove', 'reef', 'pine');
    const id = rodFor(lv); if (!s.data.progression.unlockedRods.includes(id)) s.data.progression.unlockedRods.push(id);
    s.data.progression.rods[id] = { level: lv, xp: 0, catches: 0 }; s.data.loadout.rod = id;
    const p = new Progression(s, new Catalog(s));
    const N = 20000, cnt = {}; let leg = 0;
    for (let i = 0; i < N; i++) { const [a, b] = depthFor[zone]; const f = p.rollFish({ zone, depth: a + (b - a) * rand() }, rand); cnt[f.id] = (cnt[f.id] || 0) + 1; if (f.rarity === 'legendary') leg++; }
    const list = Object.entries(cnt).sort((x, y) => y[1] - x[1]);
    const top = list[0][1] / N * 100;
    console.log(`${zone}${boat ? ' (boat)' : ''} lv${lv}: ${list.length} species, top ${top.toFixed(1)}%, legendary ${(leg / N * 100).toFixed(2)}% | ` + list.map(([k, v]) => `${k} ${(v / N * 100).toFixed(1)}`).join(', '));
    if (top > 45) { console.log('  ^ FAIL top > 45%'); fails++; }
  }
}
setFishingFromBoat(false);

// a fish reeled in is always caught, even with movement keys held as it lands (the modes report
// them as `moving` once the fight ends; walking away must not reel the lifted fish back out)
{
  const { FishingController } = await import(root + '/src/fishing/FishingController.js');
  const THREE = await import('three');
  const noop = () => {}, stub = new Proxy({}, { get: (o, k) => k === 'group' ? { visible: true } : noop });
  const fc = Object.create(FishingController.prototype);
  Object.assign(fc, { hud: stub, sfx: stub, bobber: stub, swimmer: stub, splash: stub, catalog: { record: () => ({ isNew: false }) },
    gear: () => null, economy: null, progression: null, origin: new THREE.Vector3(), tip: new THREE.Vector3(0, 2, 0),
    pos: new THREE.Vector3(), start: new THREE.Vector3(), target: new THREE.Vector3(), _hang: new THREE.Vector3(),
    timer: 0, dip: 0, tension: 0, state: 'fight', pending: FISH[0], size: FISH[0].size[0], fightYaw: 0, jumpT: 0, _lastThrash: 0, _msg: '' });
  fc.fight = { update() { this.landed = true; }, landed: false, escaped: false, angle: 0, targetAngle: 0, distance: 1, tension: 0.3, runDir: 1 };
  let caught = 0; const fin = fc.finishCatch; fc.finishCatch = function () { caught++; fin.call(this); };
  const ctx = { tip: fc.tip, origin: new THREE.Vector3(), yaw: 0, pressed: false, held: true, moving: false, steer: 1 };
  fc.update(1 / 60, 0, ctx);                                  // the fish reaches the rod: it is lifted out
  ok(fc.state === 'lift' && fc.fighting, 'landed fish is lifted, and the angler stays planted (fighting) meanwhile');
  for (let i = 0; i < 60; i++) fc.update(1 / 60, i / 60, { ...ctx, moving: true }); // A/D/W/S/boat throttle held
  ok(caught === 1 && fc.state === 'landed', `holding movement keys as the fish lands still catches it (${caught} caught, ${fc.state})`);
}
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
