// Boat and line physics: the hull floats on the swell and settles, never tips far, the steering slide
// dies away, and the fishing line sags when slack and pulls straight when loaded.
// Run: node tests/boatphysicstest.mjs (or npm test)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const root = process.argv[2] || pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')).href;
const { HullFloat, trimAt, steer } = await import(root + '/src/physics/BoatPhysics.js');
const { Rope } = await import(root + '/src/physics/Rope.js');
const { waveAt } = await import(root + '/src/world/waves.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };

// 1. Floating out at sea for a minute at 60 fps: finite, rides the swell, small angles.
{
  const f = new HullFloat();
  let t = 0, maxP = 0, maxR = 0, err = 0, n = 0, finite = true;
  for (let i = 0; i < 3600; i++) {
    t += 1 / 60;
    const T = f.sample(40, 62, 0.7, 3.4, 1.4, t);
    const S = f.step(1 / 60, T.h + 0.13, T.p, T.r, T.dh, T.dp, T.dr);
    if (![S.h, S.p, S.r].every(Number.isFinite)) finite = false;
    if (i > 300) { maxP = Math.max(maxP, Math.abs(S.p)); maxR = Math.max(maxR, Math.abs(S.r)); err += Math.abs(S.h - (waveAt(40, 62, t) + 0.13)); n++; }
  }
  ok(finite, 'hull state stays finite');
  ok(maxP < 0.3 && maxR < 0.25, `pitch and roll stay calm (max ${maxP.toFixed(3)}, ${maxR.toFixed(3)} rad)`);
  ok(err / n < 0.12, `hull height follows the swell (mean error ${(err / n).toFixed(3)} m)`);
}

// 2. A hard knock settles again (damped, no runaway), and a long frame does not blow up.
{
  const f = new HullFloat();
  f.step(1 / 60, 0, 0, 0);
  f.kick(0.5, 0.8, 0.6);
  for (let i = 0; i < 300; i++) f.step(1 / 60, 0, 0, 0);
  const S = f.state;
  ok(Math.abs(S.h) < 0.01 && Math.abs(S.p) < 0.01 && Math.abs(S.r) < 0.02, 'a bump dies away within 5 s');
  f.kick(0, 2, 2);
  f.step(0.5, 0, 0, 0);
  ok(Math.abs(f.state.p) <= 0.3 && Math.abs(f.state.r) <= 0.25 && Number.isFinite(f.state.h), 'a half-second frame stays stable');
}

// 3. Trim: bow up most before planing, still up at full speed, level when stopped.
{
  const a = trimAt(0), b = trimAt(0.45), c = trimAt(1);
  ok(a.pitch === 0 && b.pitch > c.pitch && c.pitch > 0.03, `bow lift: hump ${b.pitch.toFixed(3)}, planing ${c.pitch.toFixed(3)} rad`);
}

// 4. Steering: a slide builds up in a turn and dies once straight; heading follows the helm with lag.
{
  const m = { speed: 6, side: 0, yawRate: 0, heading: 0 };
  steer(m, 1 / 60, 1.2);
  ok(m.yawRate > 0 && m.yawRate < 1.2, 'turn rate eases in');
  for (let i = 0; i < 120; i++) steer(m, 1 / 60, 1.2);
  const slide = m.side;
  ok(slide < -0.2 && slide > -2, `slides out of the turn (${slide.toFixed(2)} m/s)`);
  for (let i = 0; i < 180; i++) steer(m, 1 / 60, 0);
  ok(Math.abs(m.side) < 0.01 && Math.abs(m.yawRate) < 0.01, 'slide and turn die away once straight');
}

// 5. The line: slack sags onto the water, loaded hangs straight, it never stretches.
{
  const sea = () => 0;
  const a = { x: 0, y: 2, z: 0 }, b = { x: 10, y: 0, z: 0 };
  const r = new Rope(24);
  r.reset(a, b);
  r.length = 13;
  for (let i = 0; i < 240; i++) r.step(1 / 60, a, b, { x: 0, z: 0.5 }, sea);
  let low = Infinity, side = 0;
  for (let i = 1; i < 23; i++) { low = Math.min(low, r.p[i * 3 + 1]); side = Math.max(side, r.p[i * 3 + 2]); }
  ok(low >= 0 && low < 0.05, 'a slack line lies on the water, not below it');
  ok(side > 0.05, `the breeze bows it sideways (${side.toFixed(2)} m)`);
  r.length = Math.hypot(10, 2);
  for (let i = 0; i < 240; i++) r.step(1 / 60, a, b, { x: 0, z: 0 }, () => -5, 30);
  let dev = 0;
  for (let i = 0; i < 24; i++) { const k = i / 23; dev = Math.max(dev, Math.abs(r.p[i * 3 + 1] - (2 - 2 * k))); }
  ok(dev < 0.5, `a line at full length only sags a little under its own weight (${dev.toFixed(2)} m over 10 m)`);
  let total = 0;
  for (let i = 0; i < 23; i++) total += Math.hypot(r.p[i * 3 + 3] - r.p[i * 3], r.p[i * 3 + 4] - r.p[i * 3 + 1], r.p[i * 3 + 5] - r.p[i * 3 + 2]);
  ok(total < r.length * 1.08, `it does not stretch far (${total.toFixed(2)} of ${r.length.toFixed(2)} m)`);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
