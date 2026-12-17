// node hometest.mjs "file:///<path to the project>"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const THREE = await import(root + '/node_modules/three/build/three.module.js');
const { SaveGame, SAVE_VERSION } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { Economy } = await import(root + '/src/economy/Economy.js');
const { Home } = await import(root + '/src/home/Home.js');
const { DockUpgrades } = await import(root + '/src/home/DockUpgrades.js');
const { Boats } = await import(root + '/src/home/Boats.js');
const { FURNITURE, STARTER_FURNITURE, furnitureById } = await import(root + '/src/data/furniture.js');
const { DOCK_STAGES } = await import(root + '/src/data/dock.js');
const { BOATS } = await import(root + '/src/data/boats.js');
const { TRACKS } = await import(root + '/src/data/music.js');
const { composeTrack, MusicPlayer, VOICE_NAMES } = await import(root + '/src/audio/Music.js');
const { createFurnitureModel, furnitureIds } = await import(root + '/src/home/furnitureModels.js');
const { FISH } = await import(root + '/src/data/fish.js');
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const KEY = 'island-fishing-save';
const boot = () => {
  const s = SaveGame.load(); const c = new Catalog(s); const p = new Progression(s, c); const e = new Economy(s, c, p);
  return { s, c, p, e, h: new Home(s, e, p), d: new DockUpgrades(s, e, p), b: new Boats(s, e, p) };
};
const fresh = () => { store.clear(); return boot(); };

// ---------------------------------------------------------------- save
let { s, c, p, e, h, d, b } = fresh();
ok(SAVE_VERSION >= 5 && s.data.saveVersion === SAVE_VERSION, 'fresh save is current version');
ok(JSON.stringify(h.storage().sort((x, y) => x.id.localeCompare(y.id))) === JSON.stringify(Object.entries(STARTER_FURNITURE).map(([id, qty]) => ({ id, qty })).sort((x, y) => x.id.localeCompare(y.id))),
  'fresh: starter furniture in storage (' + Object.keys(STARTER_FURNITURE).join(', ') + ')');
ok(STARTER_FURNITURE.speaker === 1 && furnitureById('speaker').music, 'starter set includes one speaker');
ok(d.level === 1 && s.data.music.on === true && s.data.music.volume === 0.7 && b.equippedBoat.id === 'skiff' && b.ownedBoats.length === 1, 'fresh: dock 1, music on 0.7, skiff owned + equipped');

const v3 = {
  saveVersion: 3, createdAt: 5, updatedAt: 6,
  catalog: { perch: { count: 30, bestKg: 0.3, bestCm: 25, first: 1, last: 2 } },
  loadout: { rod: 'willow', reel: 'brass', line: 'mono', bait: 'worm' },
  stats: { totalCatches: 30, fishSold: 12, coinsEarned: 300, coinsSpent: 40, mealsCooked: 2, mealsEaten: 1, cropsHarvested: 9 },
  progression: { rods: { willow: { level: 3, xp: 0, catches: 30 }, reef: { level: 3, xp: 10, catches: 0 } }, unlockedRods: ['willow', 'reef'], unlockedZones: ['shallows', 'sea', 'cove'] },
  coins: 777,
  inventory: { nextUid: 4, fish: [{ uid: 3, type: 'fish', id: 'perch', cm: 20, kg: 0.2, caughtAt: 1 }], items: { potato: 5, fish_chips: 1 } },
  farm: { plots: [{ cropId: 'carrot', plantedAt: 123 }, { cropId: null, plantedAt: 0 }, { cropId: null, plantedAt: 0 }, { cropId: null, plantedAt: 0 }, { cropId: null, plantedAt: 0 }, { cropId: null, plantedAt: 0 }] },
  supplies: { order: { items: [{ id: 'seed_beet', qty: 2 }], cost: 22, orderedAt: 1, arriveAt: 2 } },
};
store.clear(); store.set(KEY, JSON.stringify(v3));
({ s, c, p, e, h, d, b } = boot());
const keep = ['catalog', 'loadout', 'stats', 'progression', 'coins', 'inventory', 'farm', 'supplies', 'createdAt'];
// zones added since (open from the start, like Pine Isle lake) join the unlocked list; nothing else changes
const { STARTING_ZONES } = await import(root + '/src/data/unlocks.js');
const v3Prog = { ...v3.progression, unlockedZones: [...v3.progression.unlockedZones, ...STARTING_ZONES.filter((z) => !v3.progression.unlockedZones.includes(z))] };
ok(s.data.saveVersion === SAVE_VERSION && keep.every((k) => k === 'stats' ? Object.entries(v3.stats).every(([sk, sv]) => s.data.stats[sk] === sv) : JSON.stringify(s.data[k]) === JSON.stringify(k === 'progression' ? v3Prog : v3[k])), 'v3 -> latest keeps catalog, stats, progression, coins, bag, farm, order');
ok(h.stored('speaker') === 1 && h.stored('bed_single') === 1 && h.placed().length === 0, 'migrated: starter furniture added');
ok(d.level === 1 && s.data.music.on && b.equippedBoat.id === 'skiff' && s.data.boats.owned.join() === 'skiff', 'migrated: dock 1, music settings, skiff');
store.clear(); store.set(KEY, JSON.stringify({ saveVersion: 1, catalog: v3.catalog, stats: { totalCatches: 30 } }));
({ s, c, p, e, h, d, b } = boot());
ok(s.data.saveVersion === SAVE_VERSION && s.data.catalog.perch.count === 30 && s.data.progression && s.data.coins >= 0 && s.data.home && s.data.boats, 'v1 -> ... -> v5 chain works');

// ---------------------------------------------------------------- grid rules
({ s, c, p, e, h, d, b } = fresh());
ok(JSON.stringify(h.grid) === JSON.stringify({ w: 12, h: 10, cell: 0.5 }), 'grid is 12 x 10 cells of 0.5 m');
ok(h.footprint('sofa', 0).join() === '4,2' && h.footprint('sofa', 1).join() === '2,4' && h.footprint('sofa', 2).join() === '4,2' && h.footprint('sofa', 3).join() === '2,4', 'footprint swaps on odd rotations');
ok(h.canPlace('bed_single', 0, 0, 0) && h.canPlace('bed_single', 9, 6, 0) && !h.canPlace('bed_single', 10, 6, 0) && !h.canPlace('bed_single', 9, 7, 0) && !h.canPlace('bed_single', -1, 0, 0), 'bounds checked');
ok(h.canPlace('bed_single', 8, 0, 1) && !h.canPlace('bed_single', 9, 0, 1), 'rotated footprint respects bounds (4x3 at rot 1)');
ok(!h.canPlace('bed_single', 0, 0, 4) && !h.canPlace('bed_single', 0.5, 0, 0) && !h.canPlace('nope', 0, 0, 0), 'invalid rot / fractional cell / unknown id refused');
// doorway
ok(!h.canPlace('chair', 5, 8, 0) && !h.canPlace('chair', 6, 9, 0) && h.canPlace('chair', 4, 9, 0) && h.canPlace('chair', 7, 8, 0), 'doorway (x5-6, y8-9) blocks objects');
ok(h.canPlace('rug_stripe', 4, 7, 0), 'rugs may cover the doorway');
ok(!h.canPlace('painting_fish', 5, 9, 0), 'wall items not in doorway / south');
// layers
const bed = h.place('bed_single', 0, 0, 0);
ok(bed != null && h.stored('bed_single') === 0, 'place takes one from storage');
ok(!h.canPlace('chair', 1, 1, 0), 'objects cannot overlap objects');
const rug = h.place('rug_stripe', 1, 1, 0);
ok(rug != null, 'a rug can go under an object');
ok(!h.canPlace('rug_round', 2, 2, 0), 'rugs cannot overlap rugs');
// wall rules
e.wallet.add(10000);
for (const id of ['painting_sunset', 'painting_lighthouse', 'clock', 'shell_shelf']) h.buy(id);
ok(h.canPlace('painting_sunset', 1, 0, 0), 'wall item on the north wall (rot 0), even above the bed');
ok(!h.canPlace('painting_sunset', 1, 1, 0), 'wall item must touch its wall');
ok(h.canPlace('painting_sunset', 0, 3, 3) && !h.canPlace('painting_sunset', 1, 3, 3), 'west wall needs rot 3 at x = 0');
ok(h.canPlace('painting_sunset', 11, 3, 1) && !h.canPlace('painting_sunset', 10, 3, 1), 'east wall needs rot 1 at the east edge');
ok(!h.canPlace('painting_sunset', 0, 0, 2) && !h.canPlace('painting_sunset', 0, 3, 0), 'no wall items facing the north wall / floating mid-room');
const p1 = h.place('painting_sunset', 1, 0, 0);
ok(p1 != null && !h.canPlace('painting_lighthouse', 2, 0, 0) && h.canPlace('painting_lighthouse', 3, 0, 0), 'wall items cannot overlap other wall items');
const snap = h.snapWall('clock', 6, 1);
ok(snap && h.canPlace('clock', snap.x, snap.y, snap.rot) && snap.y === 0, `snapWall finds a valid spot near the north wall (${JSON.stringify(snap)})`);
// move with ignoreUid
ok(h.move(bed, 0, 1, 0), 'move by one cell overlaps only itself (ignoreUid)');
ok(!h.move(bed, 11, 0, 0) && h.placed().find((x) => x.uid === bed).y === 1, 'failed move leaves item where it was');
const ch = (h.buy('chair'), h.place('chair', 5, 1, 0));
ok(!h.move(ch, 1, 2, 0), 'move refuses overlapping another object');
ok(h.move(ch, 4, 1, 1) && h.placed().find((x) => x.uid === ch).rot === 1, 'move can rotate');
// conservation
const before = h.owned('chair');
ok(h.pickUp(ch) && h.stored('chair') === 1 && h.owned('chair') === before && !h.placed().some((x) => x.uid === ch), 'pickUp returns to storage, owned count conserved');
ok(!h.pickUp(ch) && !h.move(9999, 0, 0, 0), 'pickUp / move unknown uid refused');
ok(h.place('chair', 5, 8, 0) === null && h.stored('chair') === 1, 'failed place keeps storage');
ok(h.place('chair', 4, 4, 0) != null && h.place('chair', 6, 4, 0) === null, 'cannot place more than you own');

// ---------------------------------------------------------------- buying
({ s, c, p, e, h, d, b } = fresh());
const coins0 = e.wallet.coins;
ok(!h.buy('sofa') && e.wallet.coins === coins0, 'cannot buy what you cannot afford');
e.wallet.add(1000);
ok(h.buy('sofa') && e.wallet.coins === coins0 + 1000 - furnitureById('sofa').price && h.stored('sofa') === 1, 'buy spends coins, item into storage');
ok(!h.isUnlocked('fish_tank') && !h.buy('fish_tank') && h.unlockHint('fish_tank').includes('3 different species'), `locked item refused (hint: "${h.unlockHint('fish_tank')}")`);
['minnow', 'perch', 'bass'].forEach((id) => c.record(id, 10, 1));
ok(h.isUnlocked('fish_tank') && h.buy('fish_tank'), 'unlocks after catching 3 species');
ok(!h.isUnlocked('record_player') && h.unlockHint('record_player').startsWith('Cook 3 meals'), 'extra rule types (mealsCooked) work with hints');
ok(FURNITURE.length >= 30 && FURNITURE.every((f) => f.price > 0 && f.footprint.length === 2 && ['rug', 'object', 'wall'].includes(f.layer) && f.height > 0 && f.blurb), `furniture data valid (${FURNITURE.length} items)`);
const need = ['bed_single', 'sofa', 'armchair', 'coffee_table', 'dining_table', 'chair', 'bookshelf', 'wardrobe', 'desk', 'floor_lamp', 'table_lamp',
  'plant_monstera', 'plant_palm', 'plant_succulents', 'rug_stripe', 'rug_round', 'rug_wave', 'fish_tank', 'trophy_plaque', 'painting_sunset',
  'painting_lighthouse', 'painting_fish', 'shell_shelf', 'stove', 'counter', 'record_player', 'speaker', 'hammock', 'beanbag'];
ok(need.every((id) => furnitureById(id)), 'every required piece exists');
const mctx = h.modelContext();
ok(mctx.caughtFish.length === 3 && mctx.heaviest && mctx.heaviest.kg === 1, 'modelContext lists caught fish and heaviest');

// ---------------------------------------------------------------- dock
({ s, c, p, e, h, d, b } = fresh());
ok(d.current.name === 'Little Dock' && d.next.level === 2 && !d.next.canUpgrade && !d.upgrade(), 'dock starts at 1; upgrade refused without requirements');
e.wallet.add(5000);
ok(!d.next.requirementsMet && !d.upgrade() && d.level === 1, 'coins alone are not enough');
for (let i = 0; i < 40; i++) c.record('minnow', 8, 0.01);
s.data.stats.fishSold = 25;
ok(d.next.requirementsMet && d.next.canUpgrade, 'requirements met: 40 catches + 25 sold');
const cBefore = e.wallet.coins;
ok(d.upgrade() && d.level === 2 && e.wallet.coins === cBefore - DOCK_STAGES[1].cost, `upgrade to Fishing Pier costs ${DOCK_STAGES[1].cost}`);
ok(!d.next.requirementsMet && d.requirementLines(3).some((r) => !r.ok), 'harbour needs more');
s.data.stats.totalCatches = 120; ['perch', 'bass', 'moonfin', 'cove_trout', 'sunset_snapper', 'clownfish'].forEach((id) => c.record(id, 10, 1));
s.data.progression.unlockedRods.push('reef'); s.data.progression.rods.reef = { level: 4, xp: 0, catches: 0 };
const s2 = new Progression(s, c); const d2 = new DockUpgrades(s, e, s2);
ok(d2.next.requirementsMet && d2.upgrade() && d2.level === 3 && d2.next === null, 'harbour built when requirements met; no stage after 3');
({ s, c, p, e, h, d, b } = boot());
ok(d.level === 3, 'dock level persists');

// ---------------------------------------------------------------- boats
({ s, c, p, e, h, d, b } = fresh());
ok(BOATS.length === 3 && BOATS.every((x) => x.stats.speed > 0 && x.colors.hull && x.blurb), 'boat data valid');
ok(!b.buyBoat('runner') && !b.equipBoat('runner'), 'runner: cannot buy while locked, cannot equip unowned');
e.wallet.add(10000);
ok(!b.buyBoat('runner'), 'coins alone do not unlock the runner');
s.data.dock.level = 2; for (let i = 0; i < 60; i++) c.record('minnow', 8, 0.01);
const cb = e.wallet.coins;
ok(b.boats.find((x) => x.id === 'runner').canBuy && b.buyBoat('runner') && e.wallet.coins === cb - 1800, 'runner bought once dock 2 + 60 catches');
ok(!b.buyBoat('runner'), 'cannot buy a boat twice');
ok(b.equipBoat('runner') && b.equippedBoat.id === 'runner', 'equip an owned boat');
ok(!b.equipBoat('cruiser'), 'cannot equip the cruiser before owning it');
({ s, c, p, e, h, d, b } = boot());
ok(b.equippedBoat.id === 'runner' && b.ownedBoats.map((x) => x.id).join() === 'skiff,runner', 'owned + equipped boats persist');
s.data.coins = 0;
s.data.dock.level = 3; s.data.stats.totalCatches = 200; FISH.slice(0, 9).forEach((f) => c.record(f.id, 10, 1));
ok(!b.buyBoat('cruiser') && b.boats.find((x) => x.id === 'cruiser').reason.includes('more coins'), 'cruiser unlocked but needs coins');

// ---------------------------------------------------------------- music: composition
ok(TRACKS.length >= 6 && new Set(TRACKS.map((t) => t.title)).size === TRACKS.length, `${TRACKS.length} tracks with unique titles`);
const sigs = new Set();
for (const t of TRACKS) {
  let comp, err = null;
  try { comp = composeTrack(t); } catch (x) { err = x; }
  const evs = comp?.events || [];
  const bad = evs.filter((v) => !(v.t >= 0 && v.t <= comp.totalBeats && v.dur > 0 && v.vel > 0 && v.vel <= 1 && Number.isFinite(v.midi) && VOICE_NAMES.includes(v.voice)
    && (v.midi === 0 || (v.midi >= 28 && v.midi <= 96))));
  const parts = new Set(evs.map((v) => v.part));
  ok(!err && comp.seconds >= 90 && comp.seconds <= 150 && bad.length === 0 && parts.has('lead') && parts.has('keys') && parts.has('bass'),
    `"${t.title}": ${comp ? comp.seconds.toFixed(0) : '?'} s, ${evs.length} notes, parts ${[...parts].join('/')}${err ? ' ERROR ' + err.message : ''}${bad.length ? ' bad ' + bad.length : ''}`);
  sigs.add(evs.filter((v) => v.part === 'lead').slice(0, 12).map((v) => v.midi).join(','));
  ok(JSON.stringify(composeTrack(t).events.slice(0, 50)) === JSON.stringify(evs.slice(0, 50)), `"${t.title}" is deterministic`);
}
ok(sigs.size === TRACKS.length && new Set(TRACKS.map((t) => `${t.key}/${t.bpm}/${t.instruments.lead}`)).size === TRACKS.length, 'tracks are distinct (melody, key, tempo, lead voice)');

// ---------------------------------------------------------------- music: player on a mock AudioContext
function mockCtx() {
  const issues = [];
  const ctx = { currentTime: 0, sampleRate: 8000, state: 'running', nodes: 0, voices: 0 };
  const param = (v = 0) => ({
    value: v,
    setValueAtTime(x, t) { if (!Number.isFinite(x) || !Number.isFinite(t)) issues.push('setValueAtTime ' + x + ' ' + t); },
    linearRampToValueAtTime(x, t) { if (!Number.isFinite(x) || !Number.isFinite(t)) issues.push('linear ' + x); },
    exponentialRampToValueAtTime(x, t) { if (!(x > 0) || !Number.isFinite(t)) issues.push('exp ramp to ' + x); },
    setTargetAtTime(x, t, c) { if (!Number.isFinite(x) || !Number.isFinite(t) || !(c > 0)) issues.push('target ' + x + ' ' + c); },
    cancelScheduledValues() {},
  });
  const node = (extra = {}) => { ctx.nodes++; return { connect: (n) => n, disconnect() {}, ...extra }; };
  ctx.destination = node();
  ctx.createGain = () => node({ gain: param(1) });
  ctx.createOscillator = () => { ctx.voices++; let st = null; return node({ type: 'sine', frequency: param(440), detune: param(0),
    start(t) { st = t; if (!Number.isFinite(t)) issues.push('start'); }, stop(t) { if (!(t >= st)) issues.push('stop before start'); } }); };
  ctx.createBiquadFilter = () => node({ type: 'lowpass', frequency: param(1000), Q: param(1) });
  ctx.createBufferSource = () => { let st = null; return node({ buffer: null, loop: false, start(t) { st = t; }, stop(t) { if (!(t >= st)) issues.push('noise stop'); } }); };
  ctx.createBuffer = (ch, len) => { const data = Array.from({ length: ch }, () => new Float32Array(len)); return { getChannelData: (i) => data[i] }; };
  ctx.createConvolver = () => node({ buffer: null });
  ctx.createDynamicsCompressor = () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  ctx.createAnalyser = () => node({ fftSize: 1024, getFloatTimeDomainData(b) { b.fill(0.05); } });
  ctx.createStereoPanner = () => node({ pan: param() });
  ctx.resume = () => {};
  return { ctx, issues };
}
store.clear();
const gs = SaveGame.load();
const game = { save: gs, sfx: {} };
const player = new MusicPlayer(game);
const { ctx, issues } = mockCtx();
player.attach(ctx);
ok(player.isPlaying && player.playing, 'player starts when attached (saved on = true)');
const events = [];
player.subscribe((ev) => events.push(ev));
const first = player.index;
let t = 0;
const len0 = player.composition(first).seconds;
while (t < len0 + 4) { t += 0.06; ctx.currentTime = t; player._tick(); }
ok(issues.length === 0, `every voice scheduled cleanly over a whole track (${ctx.voices} oscillators)${issues.length ? ' ' + issues.slice(0, 3).join('; ') : ''}`);
ok(player.index === (first + 1) % TRACKS.length && events.some((x) => x.type === 'track' && x.auto), 'track rotates to the next at the end');
ok(gs.data.music.track === player.index, 'current track saved');
// proximity: timeline keeps going, voices stop after the fade
player.setProximity(0);
const posA = player.position.seconds, vA = ctx.voices;
for (let i = 0; i < 100; i++) { t += 0.06; ctx.currentTime = t; player._tick(); }
const posB = player.position.seconds, vB = ctx.voices;
for (let i = 0; i < 100; i++) { t += 0.06; ctx.currentTime = t; player._tick(); }
ok(player.position.seconds > posB && posB > posA, 'proximity 0: timeline keeps going');
ok(ctx.voices - vB === 0 && vB > vA, 'proximity 0: no new voices once faded (saves CPU)');
player.setProximity(1);
ok(player.audible, 'audible again near a speaker');
// pause / resume keeps position
player.pause();
const posP = player.position.seconds;
t += 5; ctx.currentTime = t;
ok(!player.isPlaying && Math.abs(player.position.seconds - posP) < 1e-6, 'pause freezes the position');
player.play();
ok(player.isPlaying && Math.abs(player.position.seconds - posP) < 0.2, 'play resumes where it paused');
player.setVolume(0.3);
ok(gs.data.music.volume === 0.3, 'volume saved');
player.setOn(false);
ok(gs.data.music.on === false && !player.isPlaying, 'power off saved');
player.next(); player.prev();
ok(player.level() === 0, 'level() is 0 when stopped');
player.setOn(true);
ok(player.level() > 0 && player.level() <= 1, 'level() in 0..1 while playing');
player.pause();
clearInterval(player._timer);

// ---------------------------------------------------------------- furniture models
const ids = furnitureIds();
ok(FURNITURE.every((f) => ids.includes(f.id)), 'a model exists for every furniture id');
let built = 0; const errs = [];
const bb = createFurnitureModel('boombox'); bb.userData.pulse(0.6, 1, 0.5);
ok(bb.userData.musicSource, 'boombox model builds and pulses');
for (const id of ids.filter((i) => FURNITURE.some((f) => f.id === i))) {
  try {
    const m = createFurnitureModel(id, { caughtFish: FISH.slice(0, 5), heaviest: { fish: FISH[3], kg: 4.2 } });
    m.userData.update?.(0.5); m.userData.pulse?.(0.7); m.userData.update?.(0.6);
    const box = new THREE.Box3().setFromObject(m), f = furnitureById(id);
    const sz = box.getSize(new THREE.Vector3());
    const fw = f.footprint[0] * 0.5, fd = f.footprint[1] * 0.5;
    if (box.min.y < -0.02 || sz.x > fw + 0.12 || sz.z > fd + 0.12) errs.push(`${id} out of footprint ${sz.x.toFixed(2)}x${sz.z.toFixed(2)} vs ${fw}x${fd}`);
    else built++;
    if (f.music && !(m.userData.musicSource && typeof m.userData.pulse === 'function')) errs.push(id + ' missing music hooks');
  } catch (x) { errs.push(id + ': ' + x.message); }
}
ok(errs.length === 0, `createFurnitureModel builds all ${ids.length} ids in Node, within footprints${errs.length ? ': ' + errs.join('; ') : ''}`);
const tank = createFurnitureModel('fish_tank', { caughtFish: FISH.slice(0, 3) });
ok(typeof tank.userData.update === 'function', 'fish tank animates (userData.update)');
const empty = createFurnitureModel('trophy_plaque', {});
ok(empty.isObject3D, 'trophy plaque builds with no catches yet');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
