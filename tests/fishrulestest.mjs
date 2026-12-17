// node fishrulestest.mjs "file:///<path to the project>"            check
// node fishrulestest.mjs "file:///<path to the project>" --write    re-record tests/fishrules.golden.json
//
// The fishing RULES must not change when the animation changes: with the same random seed and the same
// player behaviour, FishingController must give the same casts, bites, misses, fights, escapes and catches
// (fish, size, weight, the frame it is recorded on). The golden file was recorded from the controller
// before the animation rework. The 3D parts (float, swimming fish, splashes) are stand-ins here, so only
// the rules draw random numbers. The player is a policy that reacts to the state, so the short
// fish-in-hand step after a catch (presentation only) does not shift what happens next.
import { readFileSync, writeFileSync } from 'node:fs';

const root = process.argv[2];
const WRITE = process.argv.includes('--write');
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const THREE = await import('three');
const { FishingController } = await import(root + '/src/fishing/FishingController.js');
const { SaveGame } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { DOCK } = await import(root + '/src/world/Dock.js');
const { heightAt } = await import(root + '/src/world/terrain.js');

let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
function mulberry(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

const noop = () => {};
const stubAll = (extra = {}) => new Proxy(extra, { get: (o, k) => (k in o ? o[k] : noop) });
const DT = 1 / 30;

/** One run: `cycles` casts from `origin`, the player behaving by `seed`. Returns the outcome lines and the rig samples. */
function run(seed, cycles, origin, baseYaw) {
  store.clear();
  const save = SaveGame.load();
  const catalog = new Catalog(save);
  const progression = new Progression(save, catalog);
  const log = [];
  const hud = stubAll({ showCatch: (f, cm) => log.push(`card ${f.id} ${cm}`) });
  const rec = { record: (id, cm, kg) => { log.push(`catch ${id} ${cm} ${kg.toFixed(9)}`); return catalog.record(id, cm, kg); } };
  const economy = { inventory: { addFish: (f) => log.push(`bag ${f.id}`) } };
  const bobber = stubAll({ group: { visible: true, position: new THREE.Vector3() }, show(v) { this.group.visible = v; } });
  const fc = new FishingController({
    scene: null, hud, catalog: rec, sfx: stubAll(), progression, economy, gear: () => null,
    bobber, swimmer: stubAll(), splash: stubAll(),
  });
  const pol = mulberry(seed * 7 + 1);      // the player's own choices (never Math.random)
  Math.random = mulberry(seed);            // the rules' dice
  const o = origin.clone();
  const tip = new THREE.Vector3();
  let keys = new Set(), prev = new Set();
  let frame = 0, cycle = 0, cycleStart = 0, last = fc.state, landedAt = 0;
  let plan = null, holding = true, runSeen = 0, stateF = 0;
  const samples = [];
  const newPlan = () => ({
    yaw: baseYaw + (pol() - 0.5) * 1.2,
    charge: 4 + Math.floor(pol() * 60),           // frames of holding Space (power ping-pongs)
    early: pol() < 0.15,                          // strike at a nibble (spooks it)
    walkOff: pol() < 0.06,                        // walk away while waiting (reels in)
    react: Math.floor(pol() * 40),                // frames to react to the bite (some are too late)
    reckless: pol() < 0.3,                        // hold Space through everything (the hook pulls free)
    lean: pol() < 0.8,                            // lean against runs
  });
  plan = newPlan();
  const MAX_FRAMES = cycles * 2400;
  while (cycle < cycles && frame < MAX_FRAMES) {
    // the player's policy for this frame
    keys = new Set(); let moving = false, steer = 0;
    const s = fc.state;
    if (s !== last) { stateF = 0; }
    if (s === 'idle') { if (stateF > 3) keys.add('Space'); }
    else if (s === 'charging') { if (stateF < plan.charge) keys.add('Space'); }
    else if (s === 'waiting') {
      if (plan.early && fc.timer - fc.lastNibble < 0.3 && fc.lastNibble > 0) { keys.add('Space'); plan.early = false; }
      if (plan.walkOff && fc.timer > 2) { moving = true; plan.walkOff = false; }
    } else if (s === 'bite') { if (stateF === plan.react) keys.add('Space'); }
    else if (s === 'fight' && fc.fight) {
      const fi = fc.fight;
      if (plan.reckless) holding = true;
      else holding = holding ? fi.tension < 0.95 : fi.tension < 0.7;
      runSeen = fi.running ? runSeen + 1 : 0;
      if (holding) keys.add('Space');
      if (plan.lean && runSeen > 6) steer = fi.runDir > 0 ? -1 : 1;
    }
    const pressed = keys.has('Space') && !prev.has('Space');
    const anyKey = [...keys].some((k) => !prev.has(k)) || (moving && s !== 'present');
    tip.set(o.x + Math.sin(plan.yaw) * 0.6, o.y + 1.9, o.z + Math.cos(plan.yaw) * 0.6);
    fc.update(DT, frame * DT, { tip, origin: o, yaw: plan.yaw, pressed, held: keys.has('Space'), moving, steer, anyKey });
    fc.updateLine?.(tip);
    if (pressed && s === 'waiting') log.push(`${cycle}:${frame - cycleStart} strike while waiting > ${fc.state} biteAt=${fc.biteAt?.toFixed(6)}`);
    if (fc.rig) samples.push({ ...fc.rig, events: [...fc.rig.events], fishDir: fc.rig.fishDir.clone() });
    prev = keys;
    const n = fc.state;
    if (n !== s) {
      // every rule-level state change, timed from the start of the cycle; the fish-in-hand step is
      // presentation only, so it is left out and 'landed' is logged when the catch is recorded instead
      // (the landed pause is timed from its own start, because the fish-in-hand step comes before it)
      if (s === 'landed') log.push(`${cycle}:landed+${frame - landedAt} landed>${n}`);
      else if (s !== 'lift' && n !== 'present' && !(s === 'present' && n === 'landed')) log.push(`${cycle}:${frame - cycleStart} ${s}>${n}`);
      if (s === 'lift') log.push(`${cycle}:${frame - cycleStart} lift>landed`);
      if (n === 'landed') landedAt = frame;
      if (n === 'idle' || (s === 'landed' && n === 'charging')) {
        cycle++; cycleStart = frame + 1; plan = newPlan(); holding = true; runSeen = 0;
      }
    }
    last = s; stateF++; frame++;
  }
  log.push(`end cycles=${cycle} rod=${JSON.stringify(progression.rod)}`);
  return { log, samples, fc };
}

const beach = new THREE.Vector3(DOCK.x - 5.5, 0, DOCK.z0 + 1.2);
beach.y = Math.max(0, heightAt(beach.x, beach.z));
const RUNS = [[11, 30, beach, 0], [2024, 30, beach, 0.3], [99, 20, new THREE.Vector3(DOCK.x, 1.2, DOCK.z1 - 1), 0]];
const results = RUNS.map(([seed, n, o, y]) => run(seed, n, o, y));
// the catch card's timing is presentation (it now follows the fish-in-hand step), so cards are counted, not timed
const lines = results.flatMap((r, i) => [`# run ${i}`, ...r.log.filter((l) => !l.startsWith('card'))]);
const goldenUrl = new URL('./fishrules.golden.json', import.meta.url);

if (WRITE) {
  writeFileSync(goldenUrl, '[\n' + lines.map((l) => JSON.stringify(l)).join(',\n') + '\n]\n');
  console.log(`wrote ${lines.length} lines`);
}
const golden = JSON.parse(readFileSync(goldenUrl, 'utf8'));
const catches = lines.filter((l) => l.startsWith('catch')).length;
const escapes = lines.filter((l) => l.includes('fight>retrieve')).length;
const misses = lines.filter((l) => l.includes('bite>waiting')).length;
let firstDiff = -1;
for (let i = 0; i < Math.max(lines.length, golden.length); i++) if (lines[i] !== golden[i]) { firstDiff = i; break; }
ok(firstDiff < 0, `same seeds, same inputs: identical rules outcome (${lines.length} lines: ${catches} catches, ${escapes} escapes, ${misses} missed bites)` +
  (firstDiff >= 0 ? `\n  first difference at line ${firstDiff}: got "${lines[firstDiff]}" want "${golden[firstDiff]}"` : ''));
ok(catches >= 20 && escapes >= 1 && misses >= 1, 'the runs cover catches, escapes and missed bites');

// ---- the presentation snapshot (FishRig), when the controller provides one
const fc0 = results[0].fc;
if (fc0.rig) {
  const S = results[0].samples;
  const finite = S.every((r) => [r.t, r.phase, r.charge, r.tension, r.load, r.reelSpeed, r.lineOut, r.steer, r.pitch, r.swing].every(Number.isFinite));
  ok(finite, 'every rig number is finite every frame');
  // the hook set loads the rod instead of dropping it: compare the bite's last frames with the first fight frames
  let hookOk = 0, hookN = 0, worstDrop = 0;
  for (let i = 1; i < S.length; i++) if (S[i].events.includes('hook')) {
    hookN++;
    const before = S[i - 1].load, after = Math.max(...S.slice(i, i + 8).map((r) => r.load)), minAfter = Math.min(...S.slice(i, i + 12).map((r) => r.load));
    worstDrop = Math.max(worstDrop, before - minAfter);
    if (after > before && minAfter > before * 0.6) hookOk++;
  }
  ok(hookN > 0 && hookOk === hookN, `hook set: the load rises and never collapses (${hookOk}/${hookN}; worst dip ${worstDrop.toFixed(2)})`);
  // the lift: the load peaks while the fish comes out of the water
  let liftOk = 0, liftN = 0;
  for (let i = 1; i < S.length; i++) if (S[i].events.includes('liftStart')) {
    liftN++; let j = i; while (j < S.length && S[j].state === 'lift') j++;
    const liftMax = Math.max(...S.slice(i, j).map((r) => r.load));
    const fightMax = Math.max(...S.slice(Math.max(0, i - 15), i).map((r) => r.load));
    if (liftMax >= 0.85 && liftMax >= fightMax * 0.95 && S[j]?.state === 'present') liftOk++;
  }
  ok(liftN > 0 && liftOk === liftN, `lift: the rod is loaded most while the fish comes out (${liftOk}/${liftN}), then the fish-in-hand step`);
  // the fish-in-hand step: about 1.5 s with no key, then landed; the catch is already recorded at its start
  const pres = []; let k = -1;
  S.forEach((r, i) => { if (r.state === 'present' && (i === 0 || S[i - 1].state !== 'present')) k = i; if (k >= 0 && r.state !== 'present') { pres.push(i - k); k = -1; } });
  ok(pres.length > 0 && pres.every((n) => n >= 40 && n <= 50), `present lasts about 1.5 s (${[...new Set(pres)].join(', ')} frames)`);
  // pose commands move smoothly: no one-frame steps outside the deliberate whip and yank
  let worstPitch = 0, worstSwing = 0;
  for (let i = 2; i < S.length; i++) {
    const a = S[i - 2], b = S[i - 1], c = S[i];
    if (c.state === 'cast' || c.state === 'charge' || b.state === 'charge') continue;   // the whip is meant to be fast
    if (c.state === 'fight' && c.t < 0.5) continue;                                         // the hook-set yank
    worstPitch = Math.max(worstPitch, Math.abs((c.pitch - b.pitch) - (b.pitch - a.pitch)) / DT);
    worstSwing = Math.max(worstSwing, Math.abs((c.swing - b.swing) - (b.swing - a.swing)) / DT);
  }
  ok(worstPitch < 1.5 && worstSwing < 1.5, `pitch and swing change speed smoothly (worst step ${worstPitch.toFixed(2)} / ${worstSwing.toFixed(2)} rad/s per frame)`);
  ok(S.every((r) => r.reelSpeed >= 0) && S.some((r) => r.state === 'fight' && r.reelSpeed > 0.5), 'reelSpeed is the line reeled in per second (>= 0)');

  // any key skips the fish-in-hand step; the catch is still recorded once, at the lift's end
  {
    const r = results[0].log; const nCatch = r.filter((l) => l.startsWith('catch')).length, nCard = r.filter((l) => l.startsWith('card')).length;
    ok(nCatch === nCard, `one catch card per recorded catch (${nCard}/${nCatch})`);
  }
}

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASSED');
