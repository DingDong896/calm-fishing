/**
 * motion.js: small, frame-rate independent motion helpers shared by the fishing animation
 * (rod pose, body layers, hands, camera). Plain functions, no allocation per call.
 *
 * SPRINGS (critically damped: a smooth start, a smooth stop, no overshoot)
 *   A spring state is a plain object { x, v } (value, velocity per second). Vector springs use
 *   { x: Vector3, v: Vector3 }. Every step is the exact solution of the spring for `dt`, so 30 fps and
 *   144 fps give the same curve, and a target that jumps still gives a value with continuous velocity.
 *
 *   halfLife: seconds for the remaining distance to halve once moving. About 3.4 half-lives to settle
 *   within 5 %. settleHalfLife(s) converts "settled in s seconds" to a half-life; frequencyHalfLife(hz)
 *   converts a natural frequency.
 *
 *     const s = spring(0);              // { x: 0, v: 0 }
 *     springTo(s, target, 0.08, dt);    // returns s.x
 *     springAngleTo(s, yaw, 0.05, dt);  // the same along the shortest way round (radians)
 *     springVecTo(sv, targetVec3, 0.06, dt);
 *     springUnder(s, target, 2.5, 0.6, dt); // under-damped: a little overshoot, for a "ring" when wanted
 *
 * CURVES (t 0..1 -> 0..1)
 *   whip(t, peak = 0.35, inPow = 3, outPow = 4): a slow start that speeds up, the fastest moment at `peak`,
 *     then a soft settle into the end with no overshoot. Casts: whip(t). A yank that is fast at once and
 *     eases into its end (the hook set): whip(t, 0.08, 2, 4). whipSlope gives d/dt, for handing the
 *     velocity on to a spring when the scripted part ends.
 *   smooth(t)  smoothstep; smoother(t) smootherstep.
 *
 * PATHS
 *   arcBlend(a, b, t, lift, out): moves a point from a to b with an eased t and an arc on the way, so a
 *     hand changing grip lifts off and comes down instead of sliding through things. lift: metres up
 *     (a number), or a Vector3 offset at the middle of the move. Returns out (a Vector3).
 *
 * NOISE
 *   noise1(t, seed): smooth value noise in -1..1 (continuous slope), for sway, breathing and shake.
 *   Deterministic: it never uses Math.random, so presentation never changes the game's dice.
 */
import * as THREE from 'three';

const LN2 = Math.LN2;

export const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
export const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
export const smoother = (t) => { t = clamp01(t); return t * t * t * (t * (t * 6 - 15) + 10); };
/** Shortest signed difference b - a between two angles (radians), in -PI..PI. */
export const angleDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** Half-life that leaves a critically damped spring within 5 % of a step after `seconds`. */
export const settleHalfLife = (seconds) => seconds * 0.2925;
/** Half-life of a critically damped spring with natural frequency `hz`. */
export const frequencyHalfLife = (hz) => (2 * LN2) / (2 * Math.PI * hz);

/** A new scalar spring state. */
export const spring = (x = 0, v = 0) => ({ x, v });
/** A new vector spring state (copies `at`). */
export const springVec = (at) => ({ x: at ? at.clone() : new THREE.Vector3(), v: new THREE.Vector3() });

/**
 * Critically damped spring toward `target`, exact for any dt. Mutates s = { x, v } and returns s.x.
 * halfLife <= 0 snaps (v becomes the snap's speed, so a later spring step continues smoothly).
 */
export function springTo(s, target, halfLife, dt) {
  if (dt <= 0) return s.x;
  if (!(halfLife > 0)) { s.v = (target - s.x) / dt; s.x = target; return s.x; }
  const y = (2 * LN2) / halfLife;
  const j0 = s.x - target, j1 = s.v + j0 * y, e = Math.exp(-y * dt);
  s.x = e * (j0 + j1 * dt) + target;
  s.v = e * (s.v - j1 * y * dt);
  return s.x;
}

/** springTo along the shortest way round (radians). s.x stays continuous (it is not wrapped). */
export function springAngleTo(s, target, halfLife, dt) {
  return springTo(s, s.x + angleDiff(s.x, target), halfLife, dt);
}

/** Critically damped spring for a Vector3: sv = { x: Vector3, v: Vector3 }. Returns sv.x. */
export function springVecTo(sv, target, halfLife, dt) {
  if (dt <= 0) return sv.x;
  if (!(halfLife > 0)) { sv.v.subVectors(target, sv.x).divideScalar(dt); sv.x.copy(target); return sv.x; }
  const y = (2 * LN2) / halfLife, e = Math.exp(-y * dt);
  for (const k of ['x', 'y', 'z']) {
    const j0 = sv.x[k] - target[k], j1 = sv.v[k] + j0 * y;
    sv.x[k] = e * (j0 + j1 * dt) + target[k];
    sv.v[k] = e * (sv.v[k] - j1 * y * dt);
  }
  return sv.x;
}

/**
 * Under-damped spring (frequency hz, damping ratio zeta < 1 overshoots a little and rings out), exact for
 * any dt. zeta >= 1 behaves as the critically damped spring at that frequency. Returns s.x.
 */
export function springUnder(s, target, hz, zeta, dt) {
  if (dt <= 0) return s.x;
  const w0 = 2 * Math.PI * hz;
  if (zeta >= 1) return springTo(s, target, (2 * LN2) / w0, dt);
  const a = zeta * w0, wd = w0 * Math.sqrt(1 - zeta * zeta);
  const j0 = s.x - target, j1 = (s.v + a * j0) / wd;
  const e = Math.exp(-a * dt), c = Math.cos(wd * dt), sn = Math.sin(wd * dt);
  const p = j0 * c + j1 * sn;
  s.x = e * p + target;
  s.v = e * (-a * p + wd * (j1 * c - j0 * sn));
  return s.x;
}

// ---------------------------------------------------------------- whip curve

function whipParts(peak, inPow, outPow) {
  const p = Math.min(0.95, Math.max(0.02, peak));
  const r = outPow / (1 - p);
  const m = r / (inPow / p + r);   // the value at the peak, chosen so the speed is continuous there
  return { p, m };
}

/**
 * Slow start -> fast -> soft settle. t 0..1 -> 0..1, C1 (no velocity steps), no overshoot.
 * peak: where in t the motion is fastest. inPow: how slowly it starts. outPow: how softly it settles.
 */
export function whip(t, peak = 0.35, inPow = 3, outPow = 4) {
  t = clamp01(t);
  const { p, m } = whipParts(peak, inPow, outPow);
  if (t < p) return m * Math.pow(t / p, inPow);
  const w = (t - p) / (1 - p);
  return m + (1 - m) * (1 - Math.pow(1 - w, outPow));
}

/** d whip / dt (per unit t). Divide by the move's duration for a per-second speed. */
export function whipSlope(t, peak = 0.35, inPow = 3, outPow = 4) {
  if (t <= 0 || t >= 1) return 0;
  const { p, m } = whipParts(peak, inPow, outPow);
  if (t < p) return (m * inPow / p) * Math.pow(t / p, inPow - 1);
  const w = (t - p) / (1 - p);
  return ((1 - m) * outPow / (1 - p)) * Math.pow(1 - w, outPow - 1);
}

// ---------------------------------------------------------------- arc blend

const _up = new THREE.Vector3(0, 1, 0);

/**
 * Point between a and b at eased t, lifted along an arc (most at the middle). lift: metres along +Y, or a
 * Vector3 offset at the middle. out defaults to a new Vector3 (pass one to avoid allocating per frame).
 */
export function arcBlend(a, b, t, lift = 0, out = new THREE.Vector3()) {
  const e = smooth(t);
  out.lerpVectors(a, b, e);
  const bump = Math.sin(Math.PI * e);
  if (typeof lift === 'number') { if (lift) out.addScaledVector(_up, lift * bump); }
  else if (lift) out.addScaledVector(lift, bump);
  return out;
}

// ---------------------------------------------------------------- noise

function hash(i, seed) {
  let h = (i * 374761393 + seed * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1;
}

/** Smooth 1D value noise, -1..1, about one wiggle per unit of t. Deterministic. */
export function noise1(t, seed = 0) {
  const i = Math.floor(t), f = t - i;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  return hash(i, seed) * (1 - u) + hash(i + 1, seed) * u;
}
