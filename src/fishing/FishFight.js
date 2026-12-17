import { RARITY } from '../data/fish.js';

/**
 * The fight after hooking a fish. Pure logic, no Three.js, so it is easy to
 * tune (see the balance notes in fish.js) and a boat mode can reuse it.
 *
 * The fish alternates between RUNS and RESTS, with unpredictable timing:
 *  - A run starts with a SURGE: a hard burst for half a second.
 *  - During runs it HEAD-SHAKES: short tension spikes, so a line already near the
 *    limit gets pushed over.
 *  - Once it's close it usually makes one FINAL RUN for freedom.
 *  - It swims off to one side. Leaning the rod the opposite way (SIDE PRESSURE,
 *    steer = -runDir) turns it, eases the pull and tires it much faster.
 *    Leaning the same way just helps it.
 *
 * Holding reel adds tension. Over 1 the drag slips and line pays out. Stay
 * over too long and the hook pulls free (nothing is lost; just cast again).
 */
const REEL_SPEED = 2.6;     // metres per second with no load
const REEL_TENSION = 0.55;  // tension added by winding at full effort
const REEL_RAMP_UP = 1.1;   // seconds of holding Space to reach full cranking effort
const REEL_RAMP_DOWN = 0.35;
const MAX_DIST = 32;
const LAND_DIST = 1.6;
const ESCAPE_AFTER = 1.3;   // seconds of accumulated over-tension
const SURGE_TIME = 0.5;
const FINAL_RUN_DIST = 4.5;

const rand = (a, b) => a + Math.random() * (b - a);

export class FishFight {
  constructor(fish, sizeCm, distance, gear = null) {
    // the rarity sets the fight; a species may tweak single numbers of it (fish.fight, data/fish.js)
    const f = fish.fight ? { ...RARITY[fish.rarity].fight, ...fish.fight } : RARITY[fish.rarity].fight;
    // gear: a stronger rod tames the fish; a better reel winds faster and adds less strain;
    // a stronger line takes more pull before it reaches its limit (all 1.0 on the starter kit)
    this.rodK = 0.65 + 0.35 * (gear?.rod?.stats?.power ?? 1);
    this.reelSpeedK = gear?.reel?.stats?.retrieve ?? 1;
    this.dragK = gear?.reel?.stats?.drag ?? 1;
    this.lineK = 0.7 + 0.3 * (gear?.line?.stats?.strength ?? 1);
    const [a, b] = fish.size;
    const sizeFrac = (sizeCm - a) / Math.max(1, b - a);
    this.strength = (f.strength + sizeFrac * 0.12) / this.rodK;
    this.stamina = f.stamina + sizeFrac * 2;
    this.maxStamina = this.stamina;
    this.jumpy = f.jumpy;
    this.shakeRate = f.shakeRate;
    this.shakeAmp = f.shakeAmp + sizeFrac * 0.05;

    this.distance = distance;
    this.tension = 0;
    this.effort = 0;         // 0..1 how hard you're cranking; builds up while Space is held
    this.overload = 0;
    this.angle = 0;          // radians off the cast line; + = angler's left
    this.targetAngle = rand(-0.7, 0.7);
    this.phase = 'run';      // a hooked fish bolts first
    this.phaseTime = rand(0.8, 1.6);
    this.surgeT = SURGE_TIME;
    this.shakeT = 0;
    this.finalRun = false;
    this.opposing = false;
    this.slipping = false;
    this.escaped = false;
    this.landed = false;
    this.jumped = false;     // true for one frame when the fish leaps
  }

  get running() { return this.phase === 'run'; }
  get shaking() { return this.shakeT > 0; }
  /** Which way the fish is heading: +1 left, -1 right. */
  get runDir() {
    const d = this.targetAngle - this.angle;
    return Math.abs(d) > 0.05 ? Math.sign(d) : Math.sign(this.angle) || 1;
  }
  get tiredness() { return 1 - Math.max(0, this.stamina) / this.maxStamina; }

  startRun(surge = 1) {
    this.phase = 'run';
    this.phaseTime = rand(0.9, 2.4) * (this.stamina > 0 ? 1 : 0.5);
    this.targetAngle = rand(-0.95, 0.95);
    this.surgeT = SURGE_TIME * surge;
  }

  /** reeling: Space held. steer: -1..1 rod lean (+ = left). */
  update(dt, reeling, steer = 0) {
    this.jumped = false;
    const fresh = this.stamina > 0;

    // one last dash when it sees the shore
    if (!this.finalRun && this.distance < FINAL_RUN_DIST && this.stamina > -3) {
      this.finalRun = true;
      if (Math.random() < 0.8) this.startRun(1.3);
    }

    this.phaseTime -= dt;
    if (this.phaseTime <= 0) {
      if (this.running) {
        this.phase = 'rest';
        this.phaseTime = rand(0.7, 2.4) * (fresh ? 1 : 1.6); // irregular, so you can't just count
      } else this.startRun();
    }

    const run = this.running;
    const dir = this.runDir;
    this.opposing = run && steer !== 0 && Math.sign(steer) === -dir;
    const helping = run && steer !== 0 && Math.sign(steer) === dir;

    let pull = run ? this.strength * (fresh ? 1 : 0.45) : this.strength * 0.12;
    if (this.surgeT > 0) { pull *= 1 + 0.5 * (this.surgeT / SURGE_TIME); this.surgeT -= dt; }
    if (this.opposing) pull *= 0.7;
    if (helping) pull *= 1.2;

    // head shakes during runs: sharp spikes on top of the steady pull
    if (run && this.shakeT <= 0 && Math.random() < this.shakeRate * dt) this.shakeT = rand(0.3, 0.5);
    let shake = 0;
    if (this.shakeT > 0) { this.shakeT -= dt; shake = this.shakeAmp * Math.abs(Math.sin(this.shakeT * 38)); }

    // side pressure turns the fish and makes runs end sooner
    if (this.opposing) {
      // check its sideways run without flipping its direction mid-pull
      this.targetAngle -= dir * dt * 0.9;
      if ((this.targetAngle - this.angle) * dir < 0.06) this.targetAngle = this.angle + dir * 0.06;
      this.phaseTime -= dt * 0.6;
    }
    // cranking starts gently and builds, so tapping Space gives fine control
    this.effort = Math.min(1, Math.max(0, this.effort + (reeling ? dt / REEL_RAMP_UP : -dt / REEL_RAMP_DOWN)));
    const crank = this.effort * this.effort * (3 - 2 * this.effort);

    this.stamina -= dt * (run ? 1 : 0.25) * (1 + 0.4 * crank) * (this.opposing ? 2 : 1);

    const target = (pull + shake) / this.lineK + REEL_TENSION * crank / this.dragK;
    // line stretch: tension rises fast but not instantly, and eases off a bit slower
    const rate = target > this.tension ? 3.5 : 4;
    this.tension += (target - this.tension) * Math.min(1, dt * rate);
    this.slipping = reeling && this.tension > 1;

    if (this.slipping) {
      this.distance += pull * 2.5 * dt;   // drag gives line
      this.overload += dt;
    } else {
      this.overload = Math.max(0, this.overload - dt * 0.8);
      if (reeling) this.distance -= REEL_SPEED * this.reelSpeedK * (0.3 + 0.7 * crank) * (1 - pull * 0.6) * dt;
      else if (run) this.distance += pull * 2 * dt; // it takes line while you wait
    }

    if (run) {
      this.angle += (this.targetAngle - this.angle) * Math.min(1, dt * 0.9);
      if (this.distance > 3 && Math.random() < this.jumpy * dt) this.jumped = true;
    }

    this.distance = Math.min(this.distance, MAX_DIST);
    if (this.overload > ESCAPE_AFTER) this.escaped = true;
    if (this.distance < LAND_DIST) this.landed = true;
  }
}
