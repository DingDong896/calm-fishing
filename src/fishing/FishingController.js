import * as THREE from 'three';
import { fishDisplayLength } from './fishModel.js';
import { Bobber } from './Bobber.js';
import { Splash } from './Splash.js';
import { FishFight } from './FishFight.js';
import { SwimmingFish } from './SwimmingFish.js';
import { createFishRig } from './FishRig.js';
import { heightAt, WATER_LEVEL } from '../world/terrain.js';
import { FISH, RARITY, rollFish, rollSize, rollWeight } from '../data/fish.js';
import { zoneAt, depthAt, ZONE_NAMES } from '../world/zones.js';
import { spring, springTo, smooth, whip, noise1, settleHalfLife } from '../core/motion.js';

const S = {
  IDLE: 'idle', CHARGING: 'charging', CASTING: 'casting', WAITING: 'waiting',
  BITE: 'bite', FIGHT: 'fight', LIFT: 'lift', PRESENT: 'present', LANDED: 'landed', RETRIEVE: 'retrieve',
};
/** Controller state -> FishRig state name. */
const RIG_STATE = {
  idle: 'idle', charging: 'charge', casting: 'cast', waiting: 'wait', bite: 'bite', fight: 'fight',
  lift: 'lift', present: 'present', landed: 'landed', retrieve: 'retrieve',
};

const CHARGE_PERIOD = 1.1;   // seconds for the power meter to fill once (it then swings back)
const MIN_CAST = 4, MAX_CAST = 21;
const WAIT_RANGE = [4, 11];  // seconds until the real bite
const SPOOK_WINDOW = 0.7;    // pressing this soon after a nibble spooks the fish
const LIFT_TIME = 0.7;
const JUMP_TIME = 0.8;
const LANDED_TIME = 1.8;

// ---- presentation only (none of these change what is caught or when)
const PRESENT_TIME = 1.5;    // the fish held up in hand after the lift; any key skips it
const PRESENT_LOAD = 0.12;   // the rod's load while the fish is in hand (the line slack to it)
const LINE_PER_TURN = 0.7;   // metres of line wound in per turn of the reel handle (drives the crank)
const MAX_CRANK_TURNS = 2.5; // the drawn crank turns at most this many times a second (the knob hand stays near 4 cm a frame)
const CAST_BACK = 0.08, CAST_FWD = 0.22, CAST_FWD_PITCH = -0.1, CAST_BACK_EXTRA = 0.25; // the cast stroke
// the forward stroke's whip curve (peak, ease in, ease out; see core/motion.js whip): long enough and even enough that
// the bigger back cast doesn't snap the tip (about 25 cm/frame^2 at most at 30 fps)
const CAST_WHIP = [0.4, 2, 2.5];
const CAST_BACK_MAX = -2.5;   // the furthest the back cast takes the rod (rad; -PI/2 is upright, less is behind)
// charging: rod pitch back, and its swing at full charge (the rod turns about the vertical before it pitches, so with
// the rod tipped back past upright a negative swing carries the tip out over the rod shoulder)
const CHARGE_BACK = 2.1, CHARGE_SWING = -0.6, CHARGE_PITCH_MIN = -2.3;
const LIFT_HANG = 0.9;       // the lift: line below the tip while the fish comes up (m)
const LIFT_IN = 0.35;        // ... from this far through the lift the fish swings in to the off hand beside the rod
/** Where the off hand takes the fish (angler space: up, ahead of the feet; m), toward the off-hand side of the rod. */
const GRAB_UP = 1.3, GRAB_AHEAD = 0.5, GRAB_SIDE = 0.12;
const YANK_TIME = 0.45, YANK_PITCH = -1.05;   // the hook set: a sharp lift that eases into its end
const HOOK_CARRY = 0.8;      // seconds the bite's load is carried into the fight while the fight's tension builds
const PUMP_PERIOD = 1.2;     // pump and wind: lift the rod, then wind while lowering it

const rand = (a, b) => a + Math.random() * (b - a);

/** The pump-and-wind rod lift over one cycle (0..1 -> 0..1): a quick rise, a hold, a quick drop, a low wind. */
function pumpShape(ph) {
  if (ph < 0.12) return whip(ph / 0.12, 0.3, 2, 2);
  if (ph < 0.5) return 1;
  if (ph < 0.62) return 1 - smooth((ph - 0.5) / 0.12);
  return 0;
}

/**
 * Hold Space to charge -> release to cast -> wait (nibbles are fake-outs) ->
 * bite (react within the rarity's window) -> reel -> land.
 * Nothing is ever lost: mistakes only cost a little time.
 *
 * Mode-agnostic: each frame it gets the rod tip, the angler's position/facing
 * and the Space key state, so a boat mode can reuse it unchanged.
 *
 * Every frame it also fills `this.rig` (a FishRig, see FishRig.js): smooth pose targets, tension, load,
 * reel speed and one-frame events for the rod, line, body, hands, fish and camera. The rig is
 * presentation only: the rules above never read it.
 */
/** Bait attraction x rod luck, per rarity. */
function mixAttract(a, b) {
  if (!a && !b) return null;
  const out = {};
  for (const r of ['common', 'uncommon', 'rare', 'legendary']) out[r] = (a?.[r] ?? 1) * (b?.[r] ?? 1);
  return out;
}

export class FishingController {
  /** bobber, swimmer, splash: optional stand-ins (the rules test runs without any 3D). */
  constructor({ scene, hud, catalog, sfx, progression, economy, gear = null, bobber = null, swimmer = null, splash = null }) {
    this.gear = gear || (() => null); // () => equipped gear specs (data/gear.js resolveLoadout)
    this.economy = economy || null;         // inventory, coins (economy/Economy.js)
    this.progression = progression || null; // rod levels, zones, unlocks (progression/Progression.js)
    this.hud = hud;
    this.catalog = catalog;
    this.sfx = sfx;
    this.bobber = bobber || new Bobber(scene);
    this.swimmer = swimmer || new SwimmingFish(scene); // the fish you watch come to the bait
    this.origin = new THREE.Vector3();
    this.splash = splash || new Splash(scene);
    if (this.bobber.splash === null) this.bobber.splash = this.splash; // the float's landings and dunks splash
    this.state = S.IDLE;
    this.timer = 0;
    this.power = 0;
    this.depth = 0;
    this.pending = null;
    this.target = new THREE.Vector3();
    this.start = new THREE.Vector3();
    this.pos = new THREE.Vector3();
    this.tip = new THREE.Vector3();
    this._hang = new THREE.Vector3();
    this._grab = new THREE.Vector3(); this._grabK = 0;
    this._tipDelta = new THREE.Vector3();
    this.dip = 0;
    this.tension = 0; // line tension for the line and float (presentation: the rig's carried tension)
    // the pose the rules ask for this frame (targets; the rig smooths them)
    this._cmd = { pitch: -0.6, load: 0, swing: 0 };
    this._initRig();
    this.hud.say('Hold Space to cast');
  }

  /** The presentation snapshot (FishRig) and the springs behind it. */
  _initRig() {
    this.rig = createFishRig();
    this._cmd = this._cmd || { pitch: -0.6, load: 0, swing: 0 };
    this._tipDelta = this._tipDelta || new THREE.Vector3();
    this._ev = this.rig.events;
    this._pitchS = spring(-0.6); this._swingS = spring(0); this._pitchPre = spring(-0.6); this._swingPre = spring(0);
    this._loadS = spring(0); this._tensionS = spring(0);
    this._steerS = spring(0); this._heldS = spring(0); this._reelS = spring(0); this._handS = spring(0);
    this._holdS = spring(0); this._shakeS = spring(0); this._speedS = spring(0);
    this._pumpPh = 0; this._p0 = -0.6; this._hookLoad = 0; this._hookTension = 0; this._liftLoad = 0; this._liftTension = 0;
    this._retrieveTension = 0; this._lastDist = null; this._lastLine = null; this._wasShaking = false; this._wasRunning = false;
    this._card = this._card || null; this._landedFish = null; this._landedSize = 0;
  }

  /** The angler is busy with the line (the rod stays held). The fish-in-hand step counts: the rod is still in hand. */
  get busy() { return this.state !== S.IDLE && this.state !== S.LANDED && this.state !== S.RETRIEVE; }
  get charging() { return this.state === S.CHARGING; }
  /** Fighting or swinging the landed fish in: the angler keeps their feet planted until it is caught. */
  get fighting() { return this.state === S.FIGHT || this.state === S.LIFT; }
  /** Old reel-handle speed (0..1) by state. Kept for older readers; the rig's reelSpeed/crankRate are the real thing. */
  get reelSpin() {
    if (this.state === S.FIGHT) return this.fight.slipping ? 0.1 : this.fight.effort;
    return this.state === S.LIFT || this.state === S.RETRIEVE ? 1 : 0;
  }
  /** Where the line runs to (for rod physics), or null when no line is out. */
  get rodTarget() { return this.state === S.IDLE || this.state === S.CHARGING ? null : this.pos; }
  /** The smoothed rod pose (the rig's), for older readers. */
  get rodPitch() { return this.rig.pitch; }
  get rodLoad() { return this.rig.load; }
  get rodSwing() { return this.rig.swing; }

  cancel(msg = 'Hold Space to cast') { if (this.busy) this.reset(msg); }

  reset(msg) {
    this._showCard(); // a catch still being held up gets its card now
    this.state = S.IDLE;
    this.timer = 0;
    this.dip = 0;
    this.pending = null;
    this.fight = null;
    this.tension = 0;
    this.bobber.show(false);
    this.bobber.showFish(false);
    this.bobber.fishJump(null);
    this.hud.setPower(null);
    this.hud.setFight(null);
    this.hud.clearBite();
    this.bobber.showAlert(false);
    this.swimmer.setSubmerged(true);
    this.swimmer.flee(); // any fish nearby swims off
    this.hud.say(msg);
  }

  /**
   * ctx: { tip, origin, yaw, pressed, held, moving, steer, anyKey, lineLater }
   *   tip       the rod tip before this frame's rod pose (what the rules have always used)
   *   anyKey    any key went down this frame (skips the fish-in-hand step)
   *   lineLater true: the caller poses the rod from `rig` first, then calls updateLine(freshTip), so the
   *             line starts at this frame's tip. Otherwise the line is updated here from ctx.tip.
   */
  update(dt, t, ctx) {
    if (!this.rig) this._initRig();
    this._ev.length = 0;
    this.tip.copy(ctx.tip);
    this._ruleTip = this._ruleTip || new THREE.Vector3();
    this._ruleTip.copy(ctx.tip);
    this.origin.copy(ctx.origin);
    this.splash.update(dt, t);
    // walking away reels the line in, but never once the fish is reeled in and being lifted out
    if (ctx.moving && this.busy && this.state !== S.LIFT && this.state !== S.PRESENT) this.retrieve('Line reeled in. Hold Space to cast');
    this.timer += dt;

    switch (this.state) {
      case S.IDLE:
        this.pose(-0.6, 0);
        if (ctx.pressed) {
          this.state = S.CHARGING; this.timer = 0;
          this._ev.push('castStart');
          this.hud.say('Release to cast · farther reaches deeper water');
        }
        break;

      case S.CHARGING: {
        const ph = (this.timer / CHARGE_PERIOD) % 2;
        this.power = 1 - Math.abs(1 - ph); // 0 -> 1 -> 0 ...
        this.hud.setPower(this.power);
        // the rod goes up and back over the rod shoulder with the charge (past upright at a good charge)
        this.pose(Math.max(CHARGE_PITCH_MIN, -0.6 - this.power * CHARGE_BACK), 0, this.power * CHARGE_SWING);
        if (!ctx.held) this.tryCast(ctx.origin, ctx.yaw);
        break;
      }

      case S.CASTING: {
        const k = Math.min(1, this.timer / this.castTime);
        this.pos.lerpVectors(this.start, this.target, k);
        this.pos.y += Math.sin(k * Math.PI) * (1.5 + this.power * 3);
        // the rig plays the stroke (wind-up, whip, settle); this is where it settles to
        this.pose(-0.45, 0.06);
        if (k >= 1) {
          this.pos.copy(this.target);
          this.splash.burst(this.pos, 14, 0.8);
          this.bobber.pulseRipple();
          this.sfx.plop();
          this.enterWaiting();
          this._ev.push('splashdown');
          this.hud.say(this.spotHint());
        }
        break;
      }

      case S.WAITING:
        this.dip = Math.max(0, this.dip - dt * 2.5);
        // a faint drift of the rod while waiting (the hands are never quite still)
        this.pose(-0.45 + noise1(t * 0.35, 11) * 0.012, 0.05 + this.dip * 0.3, noise1(t * 0.27, 12) * 0.01);
        // the visible fish starts its dart/lunge just before the float reacts, so they line up
        if (this.nibbles.length && this.nibbles[0] - this.timer < 0.3 && this._dartFor !== this.nibbles[0]) {
          this._dartFor = this.nibbles[0];
          this.swimmer.dart();
        }
        if (!this._lunged && this.biteAt - this.timer < 0.35) { this._lunged = true; this.swimmer.lunge(); }
        while (this.nibbles.length && this.nibbles[0] <= this.timer) {
          this.nibbles.shift();
          this.dip = 0.45;
          this.lastNibble = this.timer;
          this.bobber.pulseRipple();
          this.sfx.nibble();
          this._ev.push('nibble');
        }
        if (ctx.pressed) {
          if (this.timer - this.lastNibble < SPOOK_WINDOW) {
            this.enterWaiting(2);
            this._ev.push('spooked');
            this.hud.say('Too early, it got spooked. Wait for the big pull…');
          } else this.retrieve('Reeled in. Hold Space to cast');
          break;
        }
        if (this.timer >= this.biteAt) {
          this.window = RARITY[this.pending.rarity].window * (this.gear()?.rod?.hookWindow ?? 1);
          this.state = S.BITE; this.timer = 0;
          this._ev.push('bite');
          // make the strike unmissable: big splash, "!", flash, shake, loud sound
          this.splash.burst(this.pos, 30, 1.4);
          this.bobber.pulseRipple();
          this.bobber.showAlert(true);
          this.sfx.biteAlert();
          this.hud.biteAlert(this.window);
          this.hud.say('');
          this.onShake?.(0.18);
        }
        break;

      case S.BITE: {
        // float dragged right under, rod tip tugged down in smooth, uneven pulls
        const tug = noise1(this.timer * 3.2, 5);
        this.dip = 1.4 + noise1(this.timer * 2.6, 3) * 0.2;
        this.pose(-0.4 + tug * 0.04, 0.85 + tug * 0.15);
        if (Math.floor(t * 5) !== this._lastBiteSplash) { this._lastBiteSplash = Math.floor(t * 5); this.splash.burst(this.pos, 6, 0.7); }
        if (Math.floor(t * 4) !== this._lastPulse) { this._lastPulse = Math.floor(t * 4); this.bobber.pulseRipple(); }
        if (ctx.pressed || this.timer > this.window) { this.hud.clearBite(); this.bobber.showAlert(false); }
        if (ctx.pressed) {
          // hook set: start the fight from wherever the bobber is
          this.onShake?.(0.12);
          this.fightYaw = Math.atan2(this.pos.x - ctx.origin.x, this.pos.z - ctx.origin.z);
          const dist = Math.hypot(this.pos.x - ctx.origin.x, this.pos.z - ctx.origin.z);
          this.fight = new FishFight(this.pending, this.size, dist, this.gear());
          this.bobber.setFish(this.pending, this.size);
          this.bobber.showFish(false);
          this.hud.prepareCatch?.(this.pending); // the catch card's portrait, made a little at a time during the fight
          this.jumpT = 0; this._lastThrash = 0; this._msg = '';
          this.swimmer.fight();
          this.splash.burst(this.pos, 16, 0.9);
          this.sfx.hookset();
          this.state = S.FIGHT; this.timer = 0;
          // the rod is loaded by the bite: carry that load into the fight while its tension builds
          this._hookLoad = this.rig.load; this._hookTension = this.rig.tension; this._p0 = this._pitchS.x;
          this._lastDist = dist; this._pumpPh = 0;
          this._ev.push('hook');
        } else if (this.timer > this.window) {
          this.pending = null;
          this.enterWaiting(1.5);
          this._ev.push('missed');
          this.hud.say('It got away. Still waiting…');
        }
        break;
      }

      case S.FIGHT:
        this.updateFight(dt, t, ctx);
        break;

      case S.LIFT: {
        // swing the tired fish out of the water and up to the rod
        const k = Math.min(1, this.timer / LIFT_TIME);
        const e = k * k * (3 - 2 * k);
        // out of the water and up under the tip (presentation only: the timing is the rule)
        const up = Math.min(1, k / 0.6), eu = up * up * (3 - 2 * up);
        this._hang.set(this.tip.x, this.tip.y - LIFT_HANG, this.tip.z);
        this.pos.lerpVectors(this.start, this._hang, eu);
        this.pos.y += Math.sin(up * Math.PI) * 0.4;
        // then the rod swings it in to the off hand beside the rod, on a short path (the hand takes it at the end)
        const g = Math.min(1, Math.max(0, (k - LIFT_IN) / (1 - LIFT_IN)));
        this._grabK = g * g * (3 - 2 * g);
        if (this._grabK > 0) this.pos.lerp(this._grabPoint(this._grab ||= new THREE.Vector3()), this._grabK);
        this.dip = 0;
        this.bobber.wiggle = 1;
        // the rod lifts high and takes the fish's whole weight (the most load of the catch, see _rigFrame), leaning
        // a little toward the off hand so the fish comes in beside the rod
        this.pose(-0.95 - e * 0.3, 1, -0.12 * e);
        if (k >= 1) this.finishCatch();
        break;
      }

      case S.PRESENT: {
        // the fish held up in hand (presentation only: the catch is already recorded); the line's end stays with the
        // hand that took it, so the rod's pull doesn't sweep round while it unloads
        this.pos.lerp(this._grabPoint(this._grab ||= new THREE.Vector3()), 1 - Math.exp(-dt * 8));
        this.dip = 0;
        this.bobber.wiggle = Math.max(0.3, 1 - this.timer / PRESENT_TIME);
        this.pose(-0.55, PRESENT_LOAD, 0.35);
        if (ctx.anyKey || ctx.pressed || ctx.moving || this.timer >= PRESENT_TIME) this._endPresent();
        break;
      }

      case S.RETRIEVE: {
        // wind the float back in to the rod tip, skipping over the water
        const k = Math.min(1, this.timer / this.retrieveTime);
        const e = k * k * (3 - 2 * k);
        this.pos.lerpVectors(this.start, this.tip, e);
        this.pos.y = Math.max(this.pos.y, WATER_LEVEL) + Math.abs(Math.sin(k * Math.PI * 3)) * 0.12 * (1 - k);
        this.dip = 0;
        this.pose(-0.75, 0.18 * (1 - k));
        if (Math.floor(this.timer / 0.06) !== this._lastClick) { this._lastClick = Math.floor(this.timer / 0.06); this.sfx.click(); }
        if (k >= 1) { this._ev.push('retrieveEnd'); this.reset(this._retrieveMsg); }
        break;
      }

      case S.LANDED:
        this._hang.set(this.tip.x, this.tip.y - 1.1, this.tip.z);
        this.pos.lerp(this._hang, 1 - Math.exp(-dt * 8));
        this.dip = 0;
        this.bobber.wiggle = Math.max(0.15, 1 - this.timer / LANDED_TIME);
        this.pose(-0.6, 0, 0); // the catch is put away; the rod goes back to a relaxed hold
        if (ctx.pressed) { this.reset(''); this.state = S.CHARGING; this.timer = 0; this._ev.push('castStart'); break; }
        if (this.timer > LANDED_TIME) this.reset('Hold Space to cast again');
        break;
    }

    this._rigFrame(dt, t, ctx);
    if (!ctx.lineLater) this.updateLine(ctx.tip, dt, t);
    else { this._lineDt = dt; this._lineT = t; }
  }

  /**
   * The line, float and swimming fish, from this frame's rod tip. Call after the rod is posed from `rig`
   * (when update() got lineLater: true). Points that hang from the tip follow the fresh tip too.
   * beforeLine (optional): called after the float and the swimming fish, just before the line is stepped.
   */
  updateLine(tip, dt = this._lineDt ?? 0, t = this._lineT ?? 0, beforeLine = null) {
    const d = this._tipDelta.subVectors(tip, this._ruleTip || tip);
    let w = 0;
    if (this.state === S.LIFT || this.state === S.RETRIEVE) {
      const k = Math.min(1, this.timer / (this.state === S.LIFT ? LIFT_TIME : this.retrieveTime));
      w = k * k * (3 - 2 * k);
      if (this.state === S.LIFT) w *= 1 - (this._grabK || 0);   // swung in to the hand, it no longer hangs from the tip
    } else if (this.state === S.PRESENT || this.state === S.LANDED) w = 1;
    if (w > 0 && d.lengthSq() > 0) this.pos.addScaledVector(d, w);
    this.tip.copy(tip);
    // with the rig the float moves itself (a real cast flight, drag, dunks); `pos` is where the rules put it
    this.bobber.update(t, dt, this.pos, this.dip, this.tip, this.tension, this.rig);
    this.swimmer.update(dt, t, this.pos, this.origin, this.bobber.group?.position);   // (on the line it hangs from the hook below the float)
    // beforeLine: the caller's last word before the line is drawn (the caught fish out of the water, so the
    // line can end at its mouth: see ShoreMode.updateFishing and Bobber.hookTo)
    beforeLine?.();
    this.bobber.updateLine?.(t, dt, this.tip);
  }

  /** swing: rotates the rod sideways (used to show off a catch). */
  updateFight(dt, t, ctx) {
    const fight = this.fight;
    fight.update(dt, ctx.held, ctx.steer || 0);

    if (fight.escaped) {
      this.splash.burst(this.pos, 20, 1);
      this.sfx.splash(0.8);
      this._ev.push('escaped', 'missed');
      this.retrieve('It shook the hook loose. Hold Space to cast');
      return;
    }

    // where the fish is: along the cast line, swung sideways by its runs
    const a = this.fightYaw + fight.angle;
    const x = ctx.origin.x + Math.sin(a) * fight.distance;
    const z = ctx.origin.z + Math.cos(a) * fight.distance;
    if (fight.distance > 2.5 && heightAt(x, z) > -0.3) { // don't let it swim onto the beach
      fight.angle *= 0.9; fight.targetAngle *= 0.5;
    }
    this._hang.set(x, WATER_LEVEL, z);
    this.pos.lerp(this._hang, 1 - Math.exp(-dt * 6));

    // leaps: the fish arcs out of the water beside the float
    if (fight.jumped && !this.jumpT) {
      this.jumpT = 1e-4;
      this.swimmer.setSubmerged(false);
      this.bobber.showFish(true);
      this.splash.burst(this.pos, 24, 1.2);
      this.sfx.fishLeap(this._splashLoud());
      this._ev.push('jump');
    }
    if (this.jumpT) {
      this.jumpT += dt;
      const k = this.jumpT / JUMP_TIME;
      this.bobber.fishJump(Math.min(k, 1));
      if (k >= 1) {
        this.jumpT = 0;
        this.swimmer.setSubmerged(true);
        this.bobber.fishJump(null);
        this.bobber.showFish(false);
        this.splash.burst(this.pos, 20, 1);
        this.sfx.fishSplash(this._splashLoud());
      }
    }

    // thrashing at the surface during runs
    this.dip = this.jumpT ? 0.3 : fight.running ? 1 : 0.55;
    if (fight.running && fight.distance > 2 && this.timer - this._lastThrash > 0.22) {
      this._lastThrash = this.timer;
      this.splash.burst(this.pos, 5, 0.5);
      this.bobber.pulseRipple();
      if (Math.random() < 0.35) this.sfx.thrash(this._splashLoud());
    }

    // reel clicks while winding, drag "zzz" when the line slips
    const tick = Math.floor(this.timer / (fight.slipping ? 0.045 : 0.065));
    if (ctx.held && tick !== this._lastClick) {
      this._lastClick = tick;
      if (fight.slipping) this.sfx.drag(); else this.sfx.click();
    }

    // rod high while winding; A/D lean it sideways for side pressure (the rig smooths and adds the pump)
    this.pose(ctx.held ? -0.8 : -0.6, fight.tension, (ctx.steer || 0) * 0.65 + fight.angle * 0.25);
    if (fight.shaking && !this._wasShaking) this._ev.push('headShake');
    if (fight.running && !this._wasRunning) this._ev.push('run');
    this._wasShaking = fight.shaking; this._wasRunning = fight.running;
    this.hud.setFight(fight.tension, fight.distance, fight.slipping, fight.running ? fight.runDir : 0, fight.opposing);
    const side = fight.runDir > 0 ? 'left' : 'right', counter = fight.runDir > 0 ? 'right (D)' : 'left (A)';
    this.sayOnce(fight.slipping ? 'Line straining! Ease off Space'
      : fight.shaking ? 'Head shake!'
      : fight.running ? (fight.opposing ? `Good, turning it! Keep pulling ${ctx.steer > 0 ? 'left' : 'right'}` : `Running ${side}, pull ${counter}`)
      : 'It’s resting, reel in! (hold Space)');

    if (fight.landed) {
      this.state = S.LIFT; this.timer = 0;
      this.start.copy(this.pos);
      this.jumpT = 0;
      this.swimmer.hide();
      this.bobber.fishJump(null);
      this.bobber.showFish(true);
      this.splash.burst(this.pos, 22, 1.1);
      this.sfx.fishLift(this._splashLoud());
      this.hud.setFight(null);
      this.hud.say('');
      this._liftLoad = this.rig.load; this._liftTension = this.rig.tension;
      this._ev.push('surface', 'liftStart');
    }
  }

  /** How loud the fish's splashes are: bigger fish splash harder, far-off ones are quieter. */
  _splashLoud() {
    const len = fishDisplayLength(this.size || 30);               // metres
    const big = Math.min(2, Math.max(0.4, len / 0.5));
    const dist = Math.hypot(this.pos.x - this.origin.x, this.pos.z - this.origin.z);
    return big * Math.max(0.35, 1 - dist / 40);
  }

  sayOnce(msg) { if (msg !== this._msg) { this._msg = msg; this.hud.say(msg); } }

  /** Reel the line in (float comes back to the tip) instead of it vanishing. */
  retrieve(msg) {
    if (!this.bobber.group.visible) { this.reset(msg); return; }
    this.hud.setFight(null); this.hud.clearBite(); this.bobber.showAlert(false); this.bobber.showFish(false);
    this.swimmer.setSubmerged(true); this.swimmer.flee();
    this.fight = null; this.pending = null;
    this.start.copy(this.pos);
    this.retrieveTime = Math.min(1.6, 0.4 + this.start.distanceTo(this.tip) * 0.06);
    this._retrieveMsg = msg;
    this.state = S.RETRIEVE; this.timer = 0;
    this._retrieveTension = this.rig.tension;
    this._ev.push('retrieveStart');
    this.hud.say('Reeling in…');
  }

  /** The pose the rules ask for (targets): pitch and swing in radians, load = line pull on the tip. */
  pose(pitch, load, swing = 0) { const c = this._cmd; c.pitch = pitch; c.load = load; c.swing = swing; }

  /** Cast distance comes from power; if that spot isn't water, look a bit farther out. */
  tryCast(origin, yaw) {
    this.hud.setPower(null);
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    const want = (MIN_CAST + this.power * (MAX_CAST - MIN_CAST)) * (this.gear()?.rod?.stats?.castDistance ?? 1);
    let spot = null;
    for (let d = want; d <= want + 12; d += 0.5) {
      const x = origin.x + dx * d, z = origin.z + dz * d;
      if (heightAt(x, z) < -0.5) { spot = this.target.set(x, WATER_LEVEL, z); break; }
    }
    if (!spot) { this.reset('Face the water to cast'); return; }

    this.depthM = depthAt(spot.x, spot.z);                       // metres of water under the float
    this.depth = THREE.MathUtils.clamp(this.depthM / 3.5, 0, 1); // 0..1 for hints
    this.zone = zoneAt(spot.x, spot.z);
    this.start.copy(this.tip);
    this.pos.copy(this.tip);
    this.castTime = 0.45 + this.power * 0.5;
    this.state = S.CASTING; this.timer = 0;
    this._p0 = this._pitchS.x;
    this._ev.push('release');
    this.bobber.show(true);
    // the float rides the tip through the forward stroke, then flies and lands exactly when the rules say
    this.bobber.launch?.(this.target, this.castTime, this.power, CAST_BACK + CAST_FWD * 0.35);
    this.bobber.showFish(false);
    this.sfx.whoosh();
    this.hud.say('');
  }

  /** What the player learns when the float lands: the spot's name, and anything holding fish back. */
  spotHint() {
    const prog = this.progression, zone = this.zone;
    const info = prog?.zoneInfo?.(zone);
    const name = info?.name || ZONE_NAMES[zone];
    if (info && !info.unlocked) return `${name} is still quiet · ${info.hint}`;
    if (zone === 'pine') return `${name}…`; // Pine Isle Lake: its own water, named like the cove and the reef
    if (prog && (zone === 'cove' || zone === 'reef')) {
      const level = prog.rod.level;
      const here = FISH.filter((f) => f.zones?.includes(zone));
      if (here.length && !here.some((f) => f.minRodLevel <= level)) {
        const need = Math.min(...here.map((f) => f.minRodLevel));
        return `${name} fish need rod level ${need} (yours is ${level})`;
      }
      return `${name}…`;
    }
    return this.depthHint();
  }

  depthHint() {
    if (this.depth > 0.75) return 'Deep water… rare fish swim here';
    if (this.depth > 0.4) return 'Waiting…';
    return 'Shallow water… mostly small fish';
  }

  /** extraDelay: added wait after spooking a fish. */
  enterWaiting(extraDelay = 0) {
    this.state = S.WAITING; this.timer = 0; this.dip = 0;
    // decide now which fish is coming, so the one you watch swim in is the one that bites
    // the zone, rod level and unlocks decide what can bite (see progression/Progression.js)
    const gear = this.gear();
    this.pending = this.progression
      ? this.progression.rollFish({ zone: this.zone, depth: this.depthM, attract: mixAttract(gear?.bait?.attract, gear?.rod?.luck) })
      : rollFish(this.depth);
    this.size = rollSize(this.pending);
    // Trophy Hook upgrade: sometimes roll again and keep the bigger fish
    if (Math.random() < (gear?.rod?.sizeBias || 0)) this.size = Math.max(this.size, rollSize(this.pending));
    const arriveAt = extraDelay + rand(1.6, 3.2);
    this.swimmer.approach(this.pending, this.size, extraDelay, arriveAt - extraDelay);
    // better bait bites sooner; a less visible line spooks fewer fish
    const waitK = 1 / (gear?.bait?.speed ?? 1) * Math.sqrt(gear?.line?.stats?.visibility ?? 1);
    this.biteAt = Math.max(rand(WAIT_RANGE[0], WAIT_RANGE[1]) * waitK + extraDelay, arriveAt + 2.5);
    this.lastNibble = -99;
    this._lunged = false;
    this._dartFor = null;
    // 0-3 nibbles once it has arrived, never right on top of the real bite
    const n = Math.floor(Math.random() * 4);
    this.nibbles = Array.from({ length: n }, () => rand(arriveAt + 0.6, this.biteAt - 0.9)).sort((a, b) => a - b);
  }

  /**
   * The catch: recorded here, the moment the fish is out of the water (as it always was). The fish is then
   * held up in hand for a moment (PRESENT) and its card comes after that.
   */
  finishCatch() {
    const fish = this.pending;
    const kg = rollWeight(fish, this.size);
    const result = this.catalog.record(fish.id, this.size, kg);
    this.economy?.inventory?.addFish?.({ id: fish.id, cm: this.size, kg }); // into the bag, to sell or cook
    this.sfx.chime(fish.rarity !== 'common', result.isNew);
    if (fish.rarity === 'legendary') { this.onShake?.(0.25); setTimeout(() => this.sfx.chime(true, true), 450); } // a second fanfare for a legend
    const progress = this.progression ? this.progression.onCatch(fish, this.size, kg) : undefined;
    this._card = { fish, size: this.size, kg, result, progress };
    this._landedFish = fish; this._landedSize = this.size;
    this.pending = null;
    this.state = S.PRESENT; this.timer = 0;
    this._ev.push('grab');
    this.hud.say('');
  }

  /**
   * Where the off hand takes the lifted fish (world, into out): ahead of the angler toward the rod tip, a little to
   * the off-hand side of the rod, at chest height. Presentation only (the swimming / caught fish meet the hand there).
   */
  _grabPoint(out) {
    const o = this.origin;
    let fx = this.tip.x - o.x, fz = this.tip.z - o.z;
    const len = Math.hypot(fx, fz);
    if (len > 1e-3) { fx /= len; fz /= len; } else { fx = 0; fz = 1; }
    // the off hand is on the angler's right: (-fz, fx) of the way they face
    return out.set(o.x + fx * GRAB_AHEAD - fz * GRAB_SIDE, o.y + GRAB_UP, o.z + fz * GRAB_AHEAD + fx * GRAB_SIDE);
  }

  /** The fish-in-hand moment is over (or skipped): the card, then the usual landed pause. */
  _endPresent() {
    this._showCard();
    this.state = S.LANDED; this.timer = 0;
    this._ev.push('presentEnd', 'landed');
  }

  _showCard() {
    const c = this._card;
    if (!c) return;
    this._card = null;
    this.hud.showCatch(c.fish, c.size, c.kg, c.result);
    if (this.progression) this.hud.showProgress?.(c.progress);
  }

  // ------------------------------------------------------------------ the rig (presentation only)

  /** Fill this.rig from the rules' state: smooth pose targets, tension and load, reel speed, events. */
  _rigFrame(dt, t, ctx) {
    const r = this.rig, st = this.state, f = this.state === S.FIGHT ? this.fight : null, c = this._cmd;
    r.state = RIG_STATE[st]; r.t = this.timer; r.held = !!ctx.held;
    r.charge = st === S.CHARGING || st === S.CASTING ? this.power : 0;
    r.phase = st === S.CHARGING ? this.power
      : st === S.CASTING ? Math.min(1, this.timer / this.castTime)
      : st === S.BITE ? Math.min(1, this.timer / (this.window || 1))
      : st === S.LIFT ? Math.min(1, this.timer / LIFT_TIME)
      : st === S.PRESENT ? Math.min(1, this.timer / PRESENT_TIME)
      : st === S.RETRIEVE ? Math.min(1, this.timer / (this.retrieveTime || 1))
      : st === S.LANDED ? Math.min(1, this.timer / LANDED_TIME) : 0;
    if (dt <= 0) return;

    // A/D side pressure, smoothed (the rules still get the raw keys)
    r.steer = springTo(this._steerS, this.fighting ? (ctx.steer || 0) : 0, 0.08, dt);
    const heldK = springTo(this._heldS, ctx.held && st === S.FIGHT ? 1 : 0, 0.08, dt);
    const reeling = !!(f && ctx.held && !f.slipping);
    const reelK = springTo(this._reelS, reeling ? 1 : 0, 0.12, dt);

    // ---- rod pitch: scripted strokes for the cast and the hook set, springs everywhere else
    const P = this._pitchS;
    r.stroke = 0; r.yank = 0; r.pump = 0;
    if (st === S.CASTING && this.timer < CAST_BACK + CAST_FWD) {
      // wind-up (a last flick back), the whip forward, then a soft settle below
      const back = Math.max(CAST_BACK_MAX, this._p0 - CAST_BACK_EXTRA);
      let x;
      if (this.timer < CAST_BACK) x = this._p0 + (back - this._p0) * smooth(this.timer / CAST_BACK);
      else { const u = (this.timer - CAST_BACK) / CAST_FWD; r.stroke = whip(u, ...CAST_WHIP); x = back + (CAST_FWD_PITCH - back) * r.stroke; }
      P.v = (x - P.x) / dt; P.x = x;
    } else if (f && this.timer < YANK_TIME) {
      // the hook set: fast at once, easing into the top
      r.yank = whip(this.timer / YANK_TIME, 0.08, 2, 4);
      const x = this._p0 + (YANK_PITCH - this._p0) * r.yank;
      P.v = (x - P.x) / dt; P.x = x;
    } else {
      let target = c.pitch, hl = 0.07;
      if (st === S.CHARGING) hl = 0.07;
      else if (st === S.CASTING) hl = 0.1;      // settling after the whip
      else if (f) {
        // pump and wind: lift the rod, hold, then lower it while winding; a running fish pulls the tip down
        if (reeling) this._pumpPh = (this._pumpPh + dt / PUMP_PERIOD) % 1;
        r.pump = pumpShape(this._pumpPh) * reelK;
        target = -0.6 - 0.2 * heldK - 0.2 * r.pump + Math.min(1, f.tension) * (f.running ? 0.1 : 0.04);
        hl = 0.06;
        r.yank = this.timer < YANK_TIME + 0.5 ? 1 - smooth((this.timer - YANK_TIME) / 0.5) : 0;
      } else if (st === S.LIFT) hl = 0.08;
      else if (st === S.PRESENT || st === S.LANDED) hl = 0.12;
      // two springs in a row: the rod eases into a move as well as out of it (no sudden pushes)
      springTo(P, springTo(this._pitchPre, target, hl * 0.6, dt), hl * 0.7, dt);
    }
    if (st === S.CASTING || (f && this.timer < YANK_TIME)) { this._pitchPre.x = P.x; this._pitchPre.v = P.v; } // scripted: keep the chain in step
    r.pitch = P.x;

    // ---- swing (sideways): the smoothed steer instead of the raw keys
    const swingT = f ? r.steer * 0.65 + f.angle * 0.25 : c.swing;
    const swingHL = st === S.LIFT || st === S.PRESENT || st === S.LANDED ? 0.12 : 0.09;
    r.swing = springTo(this._swingS, springTo(this._swingPre, swingT, swingHL * 0.6, dt), swingHL * 0.7, dt);

    // ---- tension (line) and load (rod): carried through the hook set, peaking on the lift
    let tension, load, loadHL = 0.04, tensionHL = 0.03;
    const big = this.size ? Math.min(2, Math.max(0.4, fishDisplayLength(this.size) / 0.5)) : 1;
    if (f) {
      const carry = 1 - smooth(this.timer / HOOK_CARRY);
      tension = Math.max(f.tension, this._hookTension * carry);
      load = Math.max(f.tension, this._hookLoad * carry) + 0.25 * r.yank;
      loadHL = 0.025; tensionHL = 0.02;
    } else if (st === S.BITE) {
      tension = 0.6 + 0.15 * noise1(this.timer * 3.2, 5);
      load = c.load;
    } else if (st === S.LIFT) {
      const k = Math.min(1, this.timer / LIFT_TIME);
      tension = this._liftTension + (0.95 - this._liftTension) * smooth(k / 0.3);
      const peak = Math.max(this._liftLoad, 0.85 + 0.12 * Math.min(1, big));
      load = this._liftLoad + (peak - this._liftLoad) * smooth(k / 0.3);
      // swung in, the off hand takes the fish's weight: the rod unloads as it comes to the hand
      const g = this._grabK || 0;
      load *= 1 - 0.65 * g; tension *= 1 - 0.6 * g; loadHL = 0.04 + 0.1 * g;   // (eased, so the blank doesn't spring straight)
    } else if (st === S.PRESENT) { tension = 0.1; load = PRESENT_LOAD; loadHL = 0.08; tensionHL = 0.08; }   // (the catch frame still has the lift's command)
    else if (st === S.RETRIEVE) {
      const k = Math.min(1, this.timer / (this.retrieveTime || 1));
      tension = Math.max(0.25 * (1 - k), this._retrieveTension * (1 - smooth(this.timer / 0.3)));
      load = c.load;
    } else if (st === S.WAITING) { tension = this.dip * 0.3; load = c.load; }
    else { tension = 0; load = c.load; }
    r.tension = Math.max(0, springTo(this._tensionS, tension, tensionHL, dt));
    r.load = Math.max(0, springTo(this._loadS, Math.min(1.3, load), loadHL, dt));
    this.tension = r.tension;

    // ---- reel: the line actually wound in per second, and the crank it turns
    const lineUp = st !== S.IDLE && st !== S.CHARGING;
    const lineOut = lineUp ? this.tip.distanceTo(this.pos) : 0;
    let raw = 0;
    if (f) { raw = this._lastDist != null ? Math.max(0, (this._lastDist - f.distance) / dt) : 0; this._lastDist = f.distance; }
    else if ((st === S.LIFT || st === S.RETRIEVE) && this._lastLine != null) raw = Math.max(0, (this._lastLine - lineOut) / dt);
    this._lastLine = lineUp ? lineOut : null;
    if (!f) this._lastDist = null;
    r.reelSpeed = Math.max(0, springTo(this._speedS, Math.min(raw, 8), 0.03, dt));
    r.lineOut = lineOut;
    // the handle follows the line, but never faster than a hand can turn it (a fast retrieve would spin it ~10/s)
    r.crankRate = Math.min(r.reelSpeed / LINE_PER_TURN, MAX_CRANK_TURNS) * Math.PI * 2;
    r.crankAngle = (r.crankAngle + r.crankRate * dt) % (Math.PI * 2000);
    // the off hand on the reel knob (reaches it in about 0.15 s), and holding the fish up
    r.reelHand = springTo(this._handS, f || st === S.LIFT || st === S.RETRIEVE ? 1 : 0, settleHalfLife(0.15), dt);
    r.hold = springTo(this._holdS, st === S.PRESENT ? 1 : 0, st === S.PRESENT ? settleHalfLife(0.15) : settleHalfLife(0.3), dt);

    // ---- the fish and the float
    r.shake = springTo(this._shakeS, f?.shaking ? 1 : 0, 0.05, dt);
    r.running = !!f?.running; r.runDir = f?.running ? f.runDir : 0;
    r.slipping = !!f?.slipping; r.jumping = !!(f && this.jumpT);
    r.distance = f ? f.distance : 0; r.tiredness = f ? f.tiredness : 0;
    r.dip = this.dip; r.big = big;
    r.zone = lineUp ? this.zone || null : null;
    r.bobberPos = lineUp ? this.pos : null;
    const hooked = f || st === S.LIFT || st === S.PRESENT || st === S.LANDED;
    r.fishPos = hooked ? this.pos : null;
    r.fish = f || st === S.LIFT || st === S.BITE ? this.pending : st === S.PRESENT || st === S.LANDED ? this._landedFish : null;
    r.sizeCm = f || st === S.LIFT || st === S.BITE ? this.size || null : st === S.PRESENT || st === S.LANDED ? this._landedSize || null : null;
    r.target = this.rodTarget;
    // swung in to the hand (and held), the line runs from the tip back down to the hand, nearly along the blank: the
    // rod is pulled straight down under its tip instead, so its bend eases out evenly rather than snapping
    const pullIn = st === S.LIFT ? this._grabK || 0 : st === S.PRESENT ? 1 : 0;
    if (pullIn > 0 && r.target) {
      this._pull = this._pull || new THREE.Vector3();
      r.target = this._pull.set(this.tip.x, this.tip.y - LIFT_HANG, this.tip.z).lerp(this.pos, 1 - pullIn);
    }
    if (lineUp) {
      const dx = this.pos.x - this.origin.x, dz = this.pos.z - this.origin.z, len = Math.hypot(dx, dz);
      if (len > 1e-3) r.fishDir.set(dx / len, dz / len);
      const yaw = ctx.yaw ?? 0;
      r.fishSide = Math.sin(Math.atan2(r.fishDir.x, r.fishDir.y) - yaw); // + = to the angler's left
    } else r.fishSide = 0;
  }

  _lastPulse = -1;
  _lastClick = -1;
}
