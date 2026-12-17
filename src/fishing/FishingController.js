import * as THREE from 'three';
import { fishDisplayLength } from './fishModel.js';
import { Bobber } from './Bobber.js';
import { Splash } from './Splash.js';
import { FishFight } from './FishFight.js';
import { SwimmingFish } from './SwimmingFish.js';
import { heightAt, WATER_LEVEL } from '../world/terrain.js';
import { FISH, RARITY, rollFish, rollSize, rollWeight } from '../data/fish.js';
import { zoneAt, depthAt, ZONE_NAMES } from '../world/zones.js';

const S = {
  IDLE: 'idle', CHARGING: 'charging', CASTING: 'casting', WAITING: 'waiting',
  BITE: 'bite', FIGHT: 'fight', LIFT: 'lift', LANDED: 'landed', RETRIEVE: 'retrieve',
};

const CHARGE_PERIOD = 1.1;   // seconds for the power meter to fill once (it then swings back)
const MIN_CAST = 4, MAX_CAST = 21;
const WAIT_RANGE = [4, 11];  // seconds until the real bite
const SPOOK_WINDOW = 0.7;    // pressing this soon after a nibble spooks the fish
const LIFT_TIME = 0.7;
const JUMP_TIME = 0.8;
const LANDED_TIME = 1.8;

const rand = (a, b) => a + Math.random() * (b - a);

/**
 * Hold Space to charge -> release to cast -> wait (nibbles are fake-outs) ->
 * bite (react within the rarity's window) -> reel -> land.
 * Nothing is ever lost: mistakes only cost a little time.
 *
 * Mode-agnostic: each frame it gets the rod tip, the angler's position/facing
 * and the Space key state, so a boat mode can reuse it unchanged.
 */
/** Bait attraction x rod luck, per rarity. */
function mixAttract(a, b) {
  if (!a && !b) return null;
  const out = {};
  for (const r of ['common', 'uncommon', 'rare', 'legendary']) out[r] = (a?.[r] ?? 1) * (b?.[r] ?? 1);
  return out;
}

export class FishingController {
  constructor({ scene, hud, catalog, sfx, progression, economy, gear = null }) {
    this.gear = gear || (() => null); // () => equipped gear specs (data/gear.js resolveLoadout)
    this.economy = economy || null;         // inventory, coins (economy/Economy.js)
    this.progression = progression || null; // rod levels, zones, unlocks (progression/Progression.js)
    this.hud = hud;
    this.catalog = catalog;
    this.sfx = sfx;
    this.bobber = new Bobber(scene);
    this.swimmer = new SwimmingFish(scene); // the fish you watch come to the bait
    this.origin = new THREE.Vector3();
    this.splash = new Splash(scene);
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
    this.dip = 0;
    this.tension = 0; // line tension 0..~1.2, straightens the line
    this.rodPitch = -0.6; // read by the mode to pose the rod
    this.rodLoad = 0;
    this.rodSwing = 0;
    this.hud.say('Hold Space to cast');
  }

  get busy() { return this.state !== S.IDLE && this.state !== S.LANDED && this.state !== S.RETRIEVE; }
  get charging() { return this.state === S.CHARGING; }
  /** Fighting or swinging the landed fish in: the angler keeps their feet planted until it is caught. */
  get fighting() { return this.state === S.FIGHT || this.state === S.LIFT; }
  /** How fast the reel handle turns (0..1), for the rod model. */
  get reelSpin() {
    if (this.state === S.FIGHT) return this.fight.slipping ? 0.1 : this.fight.effort;
    return this.state === S.LIFT || this.state === S.RETRIEVE ? 1 : 0;
  }
  /** Where the line runs to (for rod physics), or null when no line is out. */
  get rodTarget() { return this.state === S.IDLE || this.state === S.CHARGING ? null : this.pos; }

  cancel(msg = 'Hold Space to cast') { if (this.busy) this.reset(msg); }

  reset(msg) {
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
   * ctx: { tip, origin, yaw, pressed, held, moving }
   */
  update(dt, t, ctx) {
    this.tip.copy(ctx.tip);
    this.origin.copy(ctx.origin);
    this.splash.update(dt, t);
    // walking away reels the line in, but never once the fish is reeled in and being lifted out
    if (ctx.moving && this.busy && this.state !== S.LIFT) this.retrieve('Line reeled in. Hold Space to cast');
    this.timer += dt;

    switch (this.state) {
      case S.IDLE:
        this.pose(-0.6, 0);
        if (ctx.pressed) {
          this.state = S.CHARGING; this.timer = 0;
          this.hud.say('Release to cast · farther reaches deeper water');
        }
        break;

      case S.CHARGING: {
        const ph = (this.timer / CHARGE_PERIOD) % 2;
        this.power = 1 - Math.abs(1 - ph); // 0 -> 1 -> 0 ...
        this.hud.setPower(this.power);
        this.pose(-0.6 - this.power * 1.0, 0);
        if (!ctx.held) this.tryCast(ctx.origin, ctx.yaw);
        break;
      }

      case S.CASTING: {
        const k = Math.min(1, this.timer / this.castTime);
        this.pos.lerpVectors(this.start, this.target, k);
        this.pos.y += Math.sin(k * Math.PI) * (1.5 + this.power * 3);
        // the hands snap forward; the rod's inertia makes the tip whip
        this.pose(k < 0.3 ? -0.15 : -0.45, 0.06);
        if (k >= 1) {
          this.pos.copy(this.target);
          this.splash.burst(this.pos, 14, 0.8);
          this.bobber.pulseRipple();
          this.sfx.plop();
          this.enterWaiting();
          this.hud.say(this.spotHint());
        }
        break;
      }

      case S.WAITING:
        this.dip = Math.max(0, this.dip - dt * 2.5);
        this.pose(-0.45, 0.05 + this.dip * 0.3);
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
        }
        if (ctx.pressed) {
          if (this.timer - this.lastNibble < SPOOK_WINDOW) {
            this.enterWaiting(2);
            this.hud.say('Too early, it got spooked. Wait for the big pull…');
          } else this.retrieve('Reeled in. Hold Space to cast');
          break;
        }
        if (this.timer >= this.biteAt) {
          this.window = RARITY[this.pending.rarity].window * (this.gear()?.rod?.hookWindow ?? 1);
          this.state = S.BITE; this.timer = 0;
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

      case S.BITE:
        // float dragged right under, rod tip yanked down
        this.dip = 1.4 + Math.sin(t * 25) * 0.2;
        this.pose(-0.4, 0.85 + Math.sin(t * 30) * 0.15);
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
          this.jumpT = 0; this._lastThrash = 0; this._msg = '';
          this.swimmer.fight();
          this.splash.burst(this.pos, 16, 0.9);
          this.sfx.hookset();
          this.state = S.FIGHT; this.timer = 0;
        } else if (this.timer > this.window) {
          this.pending = null;
          this.enterWaiting(1.5);
          this.hud.say('It got away. Still waiting…');
        }
        break;

      case S.FIGHT:
        this.updateFight(dt, t, ctx);
        break;

      case S.LIFT: {
        // swing the tired fish out of the water and up to the rod
        const k = Math.min(1, this.timer / LIFT_TIME);
        const e = k * k * (3 - 2 * k);
        this._hang.set(this.tip.x, this.tip.y - 1.1, this.tip.z);
        this.pos.lerpVectors(this.start, this._hang, e);
        this.pos.y += Math.sin(k * Math.PI) * 0.5;
        this.dip = 0;
        this.tension = 0.4 * (1 - k);
        this.bobber.wiggle = 1;
        this.pose(-0.7 - e * 0.15, 0.55 * (1 - k) + 0.25, e * 0.8);
        if (k >= 1) this.finishCatch();
        break;
      }

      case S.RETRIEVE: {
        // wind the float back in to the rod tip, skipping over the water
        const k = Math.min(1, this.timer / this.retrieveTime);
        const e = k * k * (3 - 2 * k);
        this.pos.lerpVectors(this.start, this.tip, e);
        this.pos.y = Math.max(this.pos.y, WATER_LEVEL) + Math.abs(Math.sin(k * Math.PI * 3)) * 0.12 * (1 - k);
        this.dip = 0; this.tension = 0.25 * (1 - k);
        this.pose(-0.75, 0.18 * (1 - k));
        if (Math.floor(this.timer / 0.06) !== this._lastClick) { this._lastClick = Math.floor(this.timer / 0.06); this.sfx.click(); }
        if (k >= 1) this.reset(this._retrieveMsg);
        break;
      }

      case S.LANDED:
        this._hang.set(this.tip.x, this.tip.y - 1.1, this.tip.z);
        this.pos.lerp(this._hang, 1 - Math.exp(-dt * 8));
        this.dip = 0;
        this.bobber.wiggle = Math.max(0.15, 1 - this.timer / LANDED_TIME);
        this.pose(-0.85, 0.25 + Math.sin(t * 6) * 0.03, 0.8); // swing the catch out to show it off
        if (ctx.pressed) { this.reset(''); this.state = S.CHARGING; this.timer = 0; break; }
        if (this.timer > LANDED_TIME) this.reset('Hold Space to cast again');
        break;
    }

    if (this.state !== S.IDLE && this.state !== S.CHARGING)
      this.bobber.update(t, dt, this.pos, this.dip, this.tip, this.tension);
    this.swimmer.update(dt, t, this.pos, this.origin);
  }

  /** swing: rotates the rod sideways (used to show off a catch). */
  updateFight(dt, t, ctx) {
    const fight = this.fight;
    fight.update(dt, ctx.held, ctx.steer || 0);

    if (fight.escaped) {
      this.splash.burst(this.pos, 20, 1);
      this.sfx.splash(0.8);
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

    this.tension = fight.tension;
    // rod high while winding; A/D lean it sideways for side pressure
    this.pose(ctx.held ? -0.8 : -0.6, fight.tension, (ctx.steer || 0) * 0.65 + fight.angle * 0.25);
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
    this.hud.say('Reeling in…');
  }

  /** load: how hard the line pulls on the rod tip (drives the rod physics). */
  pose(pitch, load, swing = 0) { this.rodPitch = pitch; this.rodLoad = load; this.rodSwing = swing; }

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
    this.bobber.show(true);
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

  finishCatch() {
    const fish = this.pending;
    const kg = rollWeight(fish, this.size);
    const result = this.catalog.record(fish.id, this.size, kg);
    this.economy?.inventory?.addFish?.({ id: fish.id, cm: this.size, kg }); // into the bag, to sell or cook
    this.hud.showCatch(fish, this.size, kg, result);
    this.sfx.chime(fish.rarity !== 'common', result.isNew);
    if (fish.rarity === 'legendary') { this.onShake?.(0.25); setTimeout(() => this.sfx.chime(true, true), 450); } // a second fanfare for a legend
    if (this.progression) this.hud.showProgress?.(this.progression.onCatch(fish, this.size, kg));
    this.pending = null;
    this.state = S.LANDED; this.timer = 0;
    this.hud.say('');
  }

  _lastPulse = -1;
  _lastClick = -1;
}
