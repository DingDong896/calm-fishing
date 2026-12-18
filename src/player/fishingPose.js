/**
 * The angler's body while fishing: what the upper body does, worked out from the FishRig snapshot each frame.
 * Pure numbers, no bones: RealAngler.fishing() turns them into the pose (clip layers, spine, head, off arm).
 *
 *   const fp = new FishingPose();
 *   fp.update(rig, dt);      // rig: FishRig (src/fishing/FishRig.js), or null when not fishing (everything eases out)
 *
 * Outputs (all smoothed, nothing jumps between frames except the deliberate whip of the cast):
 *   castW, castT     weight (0..1) and time (s) in the 'cast' clip: the charge scrubs its wind-up, the release
 *                    plays the whip back, the forward whip and a soft settle (timing from the reference cast)
 *   reelW, reelT     weight and time in the 'reel' clip, looped at the rate line comes in (rig.reelSpeed)
 *   crank            reel handle turns so far (1 = one turn; LINE_PER_TURN metres of line each)
 *   pitch            torso lean, rad: + leans back
 *   yaw              torso twist, rad: + turns the chest toward the angler's own left
 *   steerYaw         the part of yaw that is the chest turned with the rod swung out in the fight (the rod hold
 *                    turns round with the whole yaw: Player)
 *   roll             torso side lean, rad: + leans toward the angler's own left
 *   headPitch        rad, + looks down;   headYaw  rad, + toward the angler's own left
 *   offArm           0..1: the free arm swings out to balance (kept 0: the cast is two-handed); the hands IK may follow it
 *   active           false once everything has eased back to the plain clip (no work to do)
 *
 * Signs: rig.fishSide and rig.steer + is the angler's own left (A steers left). rodSide (set by RealAngler):
 * +1 when the rod hand is on the angler's left, -1 on the right; turning toward it brings the free hand, with
 * the fish, round to the front.
 */
import { springTo } from '../core/motion.js';

/** Metres of line wound in per turn of the reel handle (2.6 m/s at full reel speed is about 16 rad/s). */
export const LINE_PER_TURN = 1.0;
/** Length of the 'reel' clip (s): one turn of the handle. */
export const REEL_CLIP = 0.8;

// cast clip keys (s): 0 the rest hold, 0.45 wound up behind the shoulder, 0.6 the forward whip, 0.8 the
// follow-through, 1.3 back at the rest hold (tools/blender/angler_build.py cast())
const WIND = 0.45, WHIP = 0.62, FOLLOW = 0.8, REST = 1.3;
/**
 * Charging winds up this far into the clip (nearly the top), whatever the power: both hands take the rod up and back
 * over the rod shoulder at once, as a caster does, the power only setting how far the rod goes back (the rig's pitch);
 * LIFT_W: its spring (rad/s; up in about 0.6 s). The release snaps the rest of the way back.
 */
const LIFT = 0.42, LIFT_W = 6.5;
/** The cast after the release (s): whip back, forward whip, follow-through, settle. */
const T_BACK = 0.1, T_FWD = 0.22, T_FOLLOW = 0.35, T_END = 1.15;

/**
 * The torso on top of the cast clip, by clip time: [time, lean back (rad), twist toward the rod hand (rad)].
 * Wound up: the rod shoulder draws back and the body leans away; the whip throws the chest forward and round.
 */
const CAST_BODY = [[0, 0, 0], [WIND, 0.1, 0.24], [WHIP, -0.06, -0.06], [FOLLOW, -0.1, -0.1], [REST, 0, 0]];

function castBody(t, out) {
  let i = 1;
  while (i < CAST_BODY.length - 1 && t > CAST_BODY[i][0]) i++;
  const a = CAST_BODY[i - 1], b = CAST_BODY[i], u = smooth(clamp01((t - a[0]) / (b[0] - a[0])));
  out[0] = lerp(a[1], b[1], u); out[1] = lerp(a[2], b[2], u);
  return out;
}

/**
 * The fight: the chest turns with the rod by this share of its swing out to either side, at most `most`
 * (rad), on a spring of w (rad/s); first person less (fp: its share and most), so the rod stays in view.
 */
const STEER_TURN = { share: 0.6, most: 0.45, fp: [0.35, 0.2], w: 12 };

const FISHING = new Set(['charge', 'cast', 'wait', 'bite', 'fight', 'lift', 'present', 'landed', 'retrieve']);

/**
 * A critically damped spring (no overshoot): s = { x, v }, eased toward target at omega (rad/s; settles in
 * about 4 / omega s). Exact for a target held over the step, so it is steady at any frame rate.
 */
export function spring(s, target, omega, dt) {
  return springTo(s, target, (2 * Math.LN2) / omega, dt);   // the shared spring (core/motion.js), same curve
}

const S = () => ({ x: 0, v: 0 });
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;

/** A small seeded random (never Math.random: the fishing rules share that one). */
function rng(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}

export class FishingPose {
  constructor(seed = 7) {
    this.castW = 0; this.castT = 0; this.reelW = 0; this.reelT = 0; this.crank = 0;
    this.pitch = 0; this.yaw = 0; this.roll = 0; this.headPitch = 0; this.headYaw = 0; this.offArm = 0;
    this.active = false;
    this.rodSide = 1;          // +1: the rod hand is on the angler's left (+x), -1 on the right
    this.fp = false;           // first person: the lean is softened (the eye rides on the head)
    this.steerYaw = 0;         // the share of yaw that is the chest turned with the rod swung out (the fight)
    this._s = { castW: S(), castT: S(), reelW: S(), pitch: S(), yaw: S(), roll: S(), hp: S(), hy: S(), off: S(), kick: S(), turn: S() };
    this._state = 'idle';
    this._clock = 0;           // seconds of fishing, for breathing and sway
    this._cast = -1;           // seconds since the release; -1 = no cast under way
    this._cast0 = 0;           // clip time at the release
    this._hook = -1;           // seconds since the hook set; -1 = none
    this._last = {};           // when each event was last taken (s of _clock), so one frame's event counts once
    this._rand = rng(seed);
    this._adj = { next: 4 + 4 * this._rand(), t: -1, kind: 0, sign: 1 };   // the odd small adjustment while waiting
  }

  _event(rig, name) {
    if (!rig?.events?.includes(name)) return false;
    const t = this._last[name];
    if (t !== undefined && this._clock - t < 0.25) return false;
    this._last[name] = this._clock;
    return true;
  }

  update(rig, dt) {
    if (!(dt > 0)) return this;
    dt = Math.min(dt, 0.1);
    const s = this._s;
    const state = rig && FISHING.has(rig.state) ? rig.state : 'idle';
    const prev = this._state;
    this._state = state;
    this._clock += dt;
    const tension = rig ? clamp01(rig.tension || 0) : 0;
    const fighting = state === 'fight' || state === 'lift';

    // ---------------------------------------------------------------- events and phase changes
    if (state === 'cast' && (prev !== 'cast' || this._event(rig, 'release')) && (this._cast < 0 || this._cast > T_BACK)) {
      if (prev !== 'cast' || this._cast < 0) { this._cast = 0; this._cast0 = this.castT; }
    }
    if (state === 'charge' || state === 'idle') this._cast = -1;      // a new charge, or the cast called off
    if (this._event(rig, 'hook') || (state === 'fight' && prev === 'bite')) {
      if (this._hook < 0 || this._hook > 0.3) this._hook = 0;
    }
    // a head shake or a run tugs the body forward; a jump jerks it back
    if (this._event(rig, 'headShake')) s.kick.v -= 0.5 + 0.6 * tension;
    if (this._event(rig, 'run')) s.kick.v -= 0.9;
    if (this._event(rig, 'jump')) s.kick.v += 0.6;
    if (this._event(rig, 'missed')) this._hook = -1;

    // ---------------------------------------------------------------- the cast clip
    let castW = 0;
    if (state === 'charge') {
      // the wind-up: up and back over the shoulder in about 0.6 s, held there while the power swings
      spring(s.castT, LIFT, LIFT_W, dt);
      castW = 1;
    } else if (this._cast >= 0) {
      const t = (this._cast += dt);
      let tc;
      if (t < T_BACK) tc = lerp(this._cast0, WIND, smooth(t / T_BACK));                       // whip back
      else if (t < T_FWD) { const u = (t - T_BACK) / (T_FWD - T_BACK); tc = lerp(WIND, WHIP, u * u); }   // forward whip
      else if (t < T_FOLLOW) { const u = (t - T_FWD) / (T_FOLLOW - T_FWD); tc = lerp(WHIP, FOLLOW, 1 - (1 - u) * (1 - u)); }
      else if (t < T_END) { const u = (t - T_FOLLOW) / (T_END - T_FOLLOW); tc = lerp(FOLLOW, REST, smooth(smooth(u))); }   // soft settle
      else { tc = REST; this._cast = -1; }
      s.castT.x = tc; s.castT.v = 0;
      castW = this._cast >= 0 ? 1 : 0;
    }
    this.castT = s.castT.x;
    this.castW = clamp01(spring(s.castW, castW, castW > s.castW.x ? 14 : 6, dt));
    if (this.castW < 1e-3 && castW === 0) { s.castT.x = 0; s.castT.v = 0; this.castT = 0; }

    // ---------------------------------------------------------------- the reel clip
    const speed = rig && (fighting || state === 'retrieve') ? Math.max(0, rig.reelSpeed || 0) : 0;
    const reeling = clamp01(speed / 1.2);
    // in step with the drawn reel handle when the rig turns it (rig.crankAngle), so the arm and the knob agree
    if (rig && rig.crankAngle !== undefined) this.crank = rig.crankAngle / (2 * Math.PI);
    else this.crank += speed * dt / LINE_PER_TURN;
    if (this.crank > 1e6) this.crank -= 1e6;
    this.reelT = (this.crank % 1) * REEL_CLIP;
    const reelW = fighting ? 0.55 + 0.45 * reeling : state === 'retrieve' ? reeling : 0;
    this.reelW = clamp01(spring(s.reelW, reelW, 8, dt));

    // ---------------------------------------------------------------- procedural lean
    let pitch = 0, yaw = 0, roll = 0, hp = 0, hy = 0, wP = 9, wY = 6;
    const k = this._clock;
    const calm = state === 'wait' || state === 'bite' || state === 'cast' || state === 'landed';
    if (state !== 'idle') {
      // breathing (faster and deeper in the fight) and a slow weight shift
      const br = fighting ? Math.sin(k * 2 * Math.PI / 2.4) * 0.018 : Math.sin(k * 2 * Math.PI / 4.2) * 0.012;
      pitch += br;
      if (calm) { yaw += 0.022 * Math.sin(k * 0.67 + 0.4) + 0.01 * Math.sin(k * 1.63); roll += 0.014 * Math.sin(k * 0.89 + 1.3); }
    }
    // the odd small adjustment while waiting: a glance aside, a shrug of the shoulders, a settle of the stance
    const a = this._adj;
    if (state === 'wait') {
      if (a.t < 0 && (a.next -= dt) <= 0) { a.t = 0; a.kind = Math.floor(this._rand() * 3); a.sign = this._rand() < 0.5 ? -1 : 1; }
      if (a.t >= 0) {
        a.t += dt;
        const env = a.t < 1.6 ? Math.sin(Math.PI * a.t / 1.6) : 0;
        if (a.kind === 0) { hy += 0.32 * a.sign * env; hp -= 0.05 * env; }
        else if (a.kind === 1) { pitch -= 0.05 * env; roll += 0.03 * a.sign * env; }
        else { yaw += 0.06 * a.sign * env; roll -= 0.025 * a.sign * env; }
        if (a.t >= 1.6) { a.t = -1; a.next = 4 + 5 * this._rand(); }
      }
    } else if (a.t >= 0) { a.t = -1; a.next = 3 + 3 * this._rand(); }

    if (state === 'bite') { pitch -= 0.03; hp += 0.08; }                                      // leans in, watching the float
    if (state === 'wait') hp += 0.06;
    if (fighting) {
      // lean back against the fish (more with tension), less while winding (pump and wind), twist and lean
      // toward where it pulls, and lean with the A/D side pressure
      const side = Math.max(-1, Math.min(1, rig.fishSide || 0)), steer = Math.max(-1, Math.min(1, rig.steer || 0));
      pitch += 0.05 + 0.17 * tension - 0.05 * reeling;
      yaw += side * (0.12 + 0.16 * tension) + steer * 0.05;
      roll += steer * 0.1 + side * 0.03 * tension;
      hy += side * 0.22; hp += 0.06;
      wP = 7;
    }
    if (state === 'lift') { pitch += 0.12; hp -= 0.18; }                                     // lean back and rise
    // showing the fish: first person turns the chest so the off hand comes round into view; third person turns less,
    // so the fish held out to the off-hand side stays clear of the body seen from behind
    if (state === 'present') { pitch += 0.03; yaw += (this.fp ? 0.3 : 0.08) * this.rodSide; hp += 0.22; hy -= 0.28 * this.rodSide; wY = 4; }
    if (state === 'landed') { yaw += 0.12 * this.rodSide; hp += 0.1; }
    if (state === 'retrieve') { pitch += 0.04 + 0.04 * reeling; hp += 0.05; }
    if (state === 'charge') { const c = clamp01(rig.charge || 0); pitch += 0.04 * c; yaw += 0.06 * c * this.rodSide; }   // the rod shoulder draws back

    // the hook set: a sharp yank back that eases out into the fight lean (rises in about 0.1 s, gone by 0.8 s)
    if (this._hook >= 0) {
      const t = (this._hook += dt);
      pitch += 0.2 * (1 - Math.exp(-t / 0.045)) * Math.exp(-Math.max(0, t - 0.18) / 0.3);
      hp -= 0.06 * Math.exp(-t / 0.4);
      if (t > 1.5) this._hook = -1;
      wP = 22;
    }

    // the fight: the rod swung out to either side (rig.swing) turns the chest with it, so the arms swing round with the
    // rod (the hold turns with the chest: Player) instead of the wrists bending or the fist sliding across the body
    let turn = 0;
    if (fighting) {
      const [share, most] = this.fp ? STEER_TURN.fp : [STEER_TURN.share, STEER_TURN.most];
      turn = Math.max(-most, Math.min(most, share * (rig.swing ?? rig.rodSwing ?? 0)));
    }
    this.steerYaw = spring(s.turn, turn, STEER_TURN.w, dt);

    const soft = this.fp ? 0.55 : 1;   // first person: the eye rides on the head, so the lean is gentler
    spring(s.kick, 0, 9, dt);
    const cb = castBody(this.castT, this._cb || (this._cb = [0, 0]));   // follows the clip's own (smooth) time
    this.pitch = soft * (spring(s.pitch, pitch, wP, dt) + s.kick.x + this.castW * cb[0]);
    this.yaw = soft * (spring(s.yaw, yaw, wY, dt) + this.castW * cb[1] * this.rodSide) + this.steerYaw;
    this.roll = soft * spring(s.roll, roll, 7, dt);
    this.headPitch = spring(s.hp, hp, 6, dt);
    this.headYaw = spring(s.hy, hy, 5, dt);

    // ---------------------------------------------------------------- the free arm swings out to balance
    // (not in the charge or the cast: an overhead cast with a spinning rod is two-handed, the other hand on the butt)
    const off = 0;
    this.offArm = clamp01(spring(s.off, off, off > s.off.x ? 12 : 7, dt));

    const sum = Math.abs(this.castW) + this.reelW + Math.abs(this.pitch) + Math.abs(this.yaw) + Math.abs(this.roll) + Math.abs(s.turn.v)
      + Math.abs(this.headPitch) + Math.abs(this.headYaw) + this.offArm + Math.abs(s.pitch.v) + Math.abs(s.kick.v);
    this.active = state !== 'idle' || sum > 2e-4;
    return this;
  }
}
