/**
 * How a small boat moves: on the water (heave, pitch, roll) and across it (surge, sway, yaw).
 * Pure JS (no three.js), so Node tests can run it.
 *
 * Floating: the hull rests on a grid of buoyancy points. Each point feels the swell under it
 * (waves.js, the same surface the water shader draws), and the hull is a mass on a spring for each
 * point. For a linear spring that is the same as following the best-fit plane through the points:
 * short waves under a long hull cancel out, long swells lift and tilt it. Damping acts against the
 * hull's speed relative to the water, so it moves with the swell rather than lagging behind it.
 * Natural periods come from the boat's size: a small skiff is lively, a cabin cruiser wallows.
 *
 * Under way: bow lift with a hump at half speed, squat at the stern, a pitch kick when the throttle
 * opens or closes, a bank into turns, slapping through the chop, and bumps from the beach.
 *
 * Moving: the forward speed eases toward the throttle's target exactly as before (so the boat feels
 * the same to drive), but the turn rate has inertia and part of the speed slides sideways in a turn,
 * then the keel bites and the slide dies away (drift).
 */
import { waveSample } from '../world/waves.js';

const _s = {};
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (e0, e1, x) => { const u = clamp((x - e0) / (e1 - e0), 0, 1); return u * u * (3 - 2 * u); };

/** Buoyancy points over the hull's footprint, as fractions of length (along) and width (across). */
const ALONG = [-0.42, -0.14, 0.14, 0.4];
const ACROSS = [-0.4, 0.4];

export const DRIVE = {
  YAW_LAG: 4.5,      // 1/s: how fast the turn rate follows the helm
  SLIP: 0.45,        // share of the speed that slides sideways when the heading swings
  SIDE_DRAG: 4.2,    // 1/s: how fast that slide dies away
};

/**
 * The floating part. state = { h, hv, p, pv, r, rv, init } is public: h = height (m),
 * p = pitch (bow up, rad), r = roll (+x side up, rad); hv/pv/rv their rates. Set init = false to
 * snap to the water on the next step (after a teleport).
 */
export class HullFloat {
  constructor() {
    this.state = { h: 0, hv: 0, p: 0, pv: 0, r: 0, rv: 0, init: false };
    this.target = { h: 0, p: 0, r: 0, dh: 0, dp: 0, dr: 0 };
    this._kick = { h: 0, p: 0, r: 0 };
  }

  /** A sudden push: heave (m/s), pitch and roll (rad/s). For bumps and slaps. */
  kick(h = 0, p = 0, r = 0) { this._kick.h += h; this._kick.p += p; this._kick.r += r; }

  /**
   * The best-fit plane of the swell under the hull at time t: height, pitch and roll, and how fast
   * each is changing (from the swell's own vertical speed). heading: 0 = bow toward +z.
   */
  sample(x, z, heading, L, W, t) {
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const rx = Math.cos(heading), rz = -Math.sin(heading); // the boat's +x side
    let sh = 0, sv = 0, sp = 0, spv = 0, sr = 0, srv = 0, sll = 0, scc = 0, n = 0;
    for (const a of ALONG) {
      const la = a * L;
      for (const c of ACROSS) {
        const lc = c * W;
        waveSample(x + fx * la + rx * lc, z + fz * la + rz * lc, t, _s);
        sh += _s.h; sv += _s.dhdt;
        sp += _s.h * la; spv += _s.dhdt * la; sll += la * la;
        sr += _s.h * lc; srv += _s.dhdt * lc; scc += lc * lc;
        n++;
      }
    }
    const T = this.target;
    T.h = sh / n; T.dh = sv / n;
    T.p = Math.atan(sp / sll); T.dp = spv / sll;
    T.r = Math.atan(sr / scc); T.dr = srv / scc;
    return T;
  }

  /**
   * Advance the hull by dt toward target height th, pitch tp, roll tr, moving at dth/dtp/dtr (rad/s),
   * with natural angular frequencies wh (heave), wp (pitch), wr (roll) and damping ratios.
   */
  step(dt, th, tp, tr, dth = 0, dtp = 0, dtr = 0, { wh = 5.5, wp = 5.5, wr = 4.2, zh = 0.34, zp = 0.36, zr = 0.2 } = {}) {
    const S = this.state;
    if (!S.init || !(dt > 0)) {
      Object.assign(S, { h: th, hv: dth, p: tp, pv: dtp, r: tr, rv: dtr, init: true });
      this._kick.h = this._kick.p = this._kick.r = 0;
      return S;
    }
    S.hv += this._kick.h; S.pv += this._kick.p; S.rv += this._kick.r;
    this._kick.h = this._kick.p = this._kick.r = 0;
    const steps = Math.min(12, Math.ceil(dt / (1 / 120))), h = Math.min(dt, 0.1) / steps;
    for (let i = 0; i < steps; i++) { // semi-implicit Euler: stable for these stiff little springs
      S.hv += (wh * wh * (th - S.h) - 2 * zh * wh * (S.hv - dth)) * h; S.h += S.hv * h;
      S.pv += (wp * wp * (tp - S.p) - 2 * zp * wp * (S.pv - dtp)) * h; S.p += S.pv * h;
      S.rv += (wr * wr * (tr - S.r) - 2 * zr * wr * (S.rv - dtr)) * h; S.r += S.rv * h;
    }
    // calm game: never a dangerous angle, whatever happens
    S.p = clamp(S.p, -0.3, 0.3); S.r = clamp(S.r, -0.25, 0.25);
    return S;
  }
}

/** Bow up (rad) and stern squat / lift (m) at a share of full speed u (0..1). */
export function trimAt(u) {
  const hump = smooth(0.05, 0.45, u) * (1 - 0.45 * smooth(0.5, 1, u)); // most bow-up just before planing
  return { pitch: 0.105 * hump, lift: -0.03 * hump + 0.06 * smooth(0.55, 1, u) };
}

/**
 * Surge, sway and yaw for one step. m = { speed, side, yawRate, heading } is updated in place.
 * targetYawRate is what the helm asks for; forward speed is eased by the caller as before.
 * Returns the world velocity [vx, vz].
 */
export function steer(m, dt, targetYawRate, out = [0, 0]) {
  m.yawRate += (targetYawRate - m.yawRate) * Math.min(1, dt * DRIVE.YAW_LAG);
  const d = m.yawRate * dt;
  // the hull keeps going the old way for a moment: part of the speed shows up as a sideways slide
  m.side += -m.speed * Math.sin(d) * DRIVE.SLIP;
  m.side *= Math.exp(-dt * DRIVE.SIDE_DRAG);
  if (Math.abs(m.side) < 1e-3) m.side = 0;
  m.heading += d;
  const fx = Math.sin(m.heading), fz = Math.cos(m.heading);
  const rx = Math.cos(m.heading), rz = -Math.sin(m.heading);
  out[0] = fx * m.speed + rx * m.side;
  out[1] = fz * m.speed + rz * m.side;
  return out;
}
