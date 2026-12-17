import * as THREE from 'three';
import { createFishModel, animateFish, setFishOpacity, fishDisplayLength } from './fishModel.js';
import { heightAt, WATER_LEVEL } from '../world/terrain.js';
import { waveAt } from '../world/waves.js';
import { waterState } from '../world/Water.js';
import { fired } from './FishRig.js';
import { fishSurface, fishSlap, fishFlap, fishDrip } from '../fx/FishFx.js';
import { springTo, springAngleTo, springVec, springVecTo, spring } from '../core/motion.js';
import { handover, handoverStep } from './Bobber.js';

const DEPTH = -0.3;   // cruising depth under the surface
const NEAR_FAR = 9, NEAR_CLOSE = 2.5; // on the line: metres out where it starts to show / shows clearly
const WASH = new THREE.Color('#1f7a86'), DARK_WASH = new THREE.Color('#0b2a30');
// on the line: the mouth follows the line's end on a spring (settled in about 0.25 s), the body turns about the mouth
// (half-life 0.12 s) and is tilted nose up toward the float above it
const MOUTH_HL = 0.05, TURN_HL = 0.12, NOSE_UP = 0.3;
const LEAD_OUT = 0.3;  // on the line: the hook hangs this far out beyond the float (m), the fish below it
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The fish you can see under the water. It comes in from deeper water and
 * circles the bait. On a nibble it darts in, taps it and backs off; on the
 * real bite it lunges and holds on. Once hooked it thrashes beneath the float,
 * and if spooked or missed it bolts and fades away.
 *
 * FishingController calls approach / dart / lunge / fight / flee / hide;
 * update() does the steering every frame.
 */
export class SwimmingFish {
  constructor(scene) {
    this.root = new THREE.Group();
    this.root.visible = false;
    this.root.rotation.order = 'YXZ';   // turn, then the nose up or down
    scene.add(this.root);
    this.state = 'hidden';
    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.alpha = 0;
    this.stateT = 0;
    this.len = 0.5;
    this._tg = new THREE.Vector3();
    this.models = new Map();   // one model per species, reused
    this.model = null;
    this.next = null;
    this.delay = 0;
    this.submerged = true;
    this.near = 0;       // on the line: 0 far out .. 1 close in
    // on the line the fish is placed from its mouth (where the hook and the line's end are) and the body hangs back
    // from it, away from the pull
    this._mouth = springVec(new THREE.Vector3());
    this._turn = spring(0);
    this._pitch = spring(0);
    this._depth = spring(0);             // the depth it is dragged at, eased (it dives off when hooked)
    this.mouthW = new THREE.Vector3();   // the mouth as drawn this frame (world)
    this.fwdW = new THREE.Vector3(0, 0, 1);   // and the way the body points (world, unit)
    this._wasFight = false;
    this.catch = null;   // the fish out of the water (CatchFish), made on first use
    // Two ways to show a fish under water, depending on how the sea is drawn (waterState.seeThrough):
    //  - the sea looks through the solid scene below it: the fish is simply a solid object down there
    //    and the water bends, dims and tints it
    //  - simple see-through sea: the fish is drawn just after the surface so its colours and markings
    //    show, and this matching overlay gives it a light sea-green wash so it still reads as under water
    this.shadowMat = new THREE.MeshBasicMaterial({
      color: '#1f7a86', transparent: true, opacity: 0.3, depthWrite: false,
    });
  }

  _useModel(fish, sizeCm) {
    this.fish = fish;
    this.solid = waterState.seeThrough || !!waterState.under; // seen from under the sea it is simply there
    const key = `${fish.id}/${this.solid ? 'solid' : 'overlay'}`;
    let m = this.models.get(key);
    if (!m) {
      if (this.solid) {
        m = createFishModel(fish, { hashed: true });
        this.root.add(m);
      } else {
        m = createFishModel(fish, { transparent: true });
        // draw after the (transparent) water so the detail isn't lost under it
        m.traverse((o) => { o.renderOrder = 1; });
        const sh = createFishModel(fish);
        sh.traverse((o) => { if (o.isMesh) { o.material = this.shadowMat; o.renderOrder = 2; } });
        m.userData.shadow = sh;
        this.root.add(m, sh);
      }
      this.models.set(key, m);
    }
    for (const other of this.models.values()) {
      other.visible = other === m;
      if (other.userData.shadow) other.userData.shadow.visible = other === m;
    }
    this.model = m;
    this.len = fishDisplayLength(sizeCm);
    this.root.scale.setScalar(this.len);
    this.sizeCm = sizeCm;
  }

  /** Queue a fish to swim in. If one is still around it leaves first (delay seconds). */
  approach(fish, sizeCm, delay = 0, travel = 2.5) {
    this.next = { fish, sizeCm, travel };
    this.delay = delay;
    if (this.state !== 'hidden' && this.state !== 'flee') this.flee();
  }

  _spawn(bait, origin) {
    const { fish, sizeCm, travel } = this.next;
    this.next = null;
    this._useModel(fish, sizeCm);
    // arrive from deeper water, roughly beyond the float
    const away = Math.atan2(bait.x - origin.x, bait.z - origin.z);
    const dist = Math.max(3.2, travel * 1.4);
    let x = bait.x, z = bait.z;
    for (let k = 0; k < 16; k++) {
      const a = away + (Math.random() - 0.5) * 2.6;
      x = bait.x + Math.sin(a) * dist; z = bait.z + Math.cos(a) * dist;
      if (heightAt(x, z) < -0.9) break;
    }
    this.pos.set(x, DEPTH, z);
    this.heading = Math.atan2(bait.x - x, bait.z - z);
    this.orbit = Math.atan2(x - bait.x, z - bait.z);
    this.orbitDir = Math.random() < 0.5 ? 1 : -1;
    this.cruise = dist / travel;
    this.alpha = 0;
    this.state = 'approach';
    this.stateT = 0;
    this.root.visible = true;
    this.model.visible = true;
  }

  dart() { if (this.state === 'circle' || this.state === 'approach' || this.state === 'back') this._set('dart'); }
  lunge() { if (this.state !== 'hidden' && this.state !== 'flee') this._set('lunge'); }
  fight() { // dives off and fades, then shows again as it nears
    // the mouth carries on from where it is (on the bait), the body turning about it
    const m = this._mouth;
    m.x.set(this.pos.x + Math.sin(this.heading) * this.len * 0.5, this.pos.y, this.pos.z + Math.cos(this.heading) * this.len * 0.5);
    m.v.set(0, 0, 0);
    this._depth.x = m.x.y; this._depth.v = 0;
    this._turn.x = this.heading; this._turn.v = 0;
    this._pitch.x = this.root.rotation.x; this._pitch.v = 0;
    this._set('fight'); this.near = 0; this.root.visible = true;
  }
  flee() { if (this.state !== 'hidden') this._set('flee'); }
  hide() { this._wasFight = this.state === 'fight'; this.state = 'hidden'; this.root.visible = false; this.next = null; }
  /**
   * Hooked (clamped on the bait at the bite, then on the line in the fight): where the hook is, the fish's mouth as
   * drawn this frame (world, into out), else null.
   */
  fightMouth(out) { return this.state === 'fight' || this.state === 'biting' ? out.copy(this.mouthW) : null; }
  /** During a leap the jumping fish is drawn by the bobber instead. */
  setSubmerged(v) { this.submerged = v; }

  _set(s) { this.state = s; this.stateT = 0; }

  /** float (optional): where the float is drawn; on the line the fish hangs from the hook beyond it. */
  update(dt, t, bait, origin, float = null) {
    if (this.next) {
      this.delay -= dt;
      if (this.delay <= 0 && this.state === 'hidden') this._spawn(bait, origin);
    }
    if (this.state === 'hidden') return;
    this._wasFight = false;
    this.stateT += dt;
    if (this.solid !== (waterState.seeThrough || !!waterState.under)) this._useModel(this.fish, this.sizeCm); // the Water setting changed, or the camera went under

    const tg = this._tg;
    const mouthOff = this.len * 0.48;
    let speed = 0.8, turn = 3, swim = 1, freq = 9, y = DEPTH, placed = false, pitch = 0;

    switch (this.state) {
      case 'approach':
        this._ring(tg, bait, 1.3);
        speed = this.cruise; swim = 1.2;
        this.alpha = Math.min(1, this.alpha + dt / 1.2);
        if (this._d2(tg) < 0.4) this._set('circle');
        break;
      case 'circle': // lazy, curious circling
        this.orbit += dt * 0.5 * this.orbitDir;
        this._ring(tg, bait, 1.15 + Math.sin(t * 0.7) * 0.25);
        speed = 0.75; turn = 2.6;
        this.alpha = Math.min(1, this.alpha + dt / 1.2);
        break;
      case 'dart': // quick tap at the bait
        this._mouthTo(tg, bait, mouthOff);
        speed = 3.4; turn = 9; swim = 2; freq = 16; y = DEPTH + 0.15;
        if (this._d2(tg) < 0.12 || this.stateT > 0.6) this._set('back');
        break;
      case 'back': // backs off, then resumes circling
        speed = 0.25; swim = 0.6; y = DEPTH + 0.1;
        tg.copy(this.pos);
        if (this.stateT > 0.45) { this.orbit = Math.atan2(this.pos.x - bait.x, this.pos.z - bait.z); this._set('circle'); }
        break;
      case 'lunge': // the strike
        this._mouthTo(tg, bait, mouthOff);
        speed = 5; turn = 12; swim = 2.4; freq = 20; y = DEPTH + 0.2;
        if (this._d2(tg) < 0.1 || this.stateT > 0.5) this._set('biting');
        break;
      case 'biting': // clamped on, shaking its head
        this._mouthTo(tg, bait, mouthOff);
        this.pos.lerp(tg.setY(DEPTH + 0.2), Math.min(1, dt * 10));
        this.heading += Math.sin(t * 22) * dt * 3;
        speed = 0; swim = 2.2; freq = 22; y = DEPTH + 0.2;
        break;
      case 'fight': { // on the line: pulled by the hook in its mouth, deep and dim far out, a clearer shape as it nears
        const dist = Math.hypot(bait.x - origin.x, bait.z - origin.z);
        const n = THREE.MathUtils.smoothstep(NEAR_FAR - dist, 0, NEAR_FAR - NEAR_CLOSE);
        this.near += (n - this.near) * Math.min(1, dt * 3);
        // the mouth is on the line's end: below and just beyond the float (the line runs from the rod through the
        // float down to it), or below the rules' spot when there is no float
        const fx = float ? float.x : bait.x, fz = float ? float.z : bait.z;
        let ax = fx - origin.x, az = fz - origin.z;
        const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
        const hx = fx + ax * LEAD_OUT, hz = fz + az * LEAD_OUT;
        // deep far out; the line draws it up toward the surface as it comes in (clear of the bottom)
        let my = -1.0 + 0.85 * this.near;
        my = Math.min(-0.12, Math.max(my, heightAt(hx, hz) + this.len * 0.45)) + Math.sin(t * 1.4) * 0.03;
        my = springTo(this._depth, my, 0.12, dt);   // (two springs in a row: the dive starts gently, no kick on the hook)
        const M = springVecTo(this._mouth, _sv.set(hx, my, hz), MOUTH_HL, dt);
        // the line pulls it toward the float and the rod: its body trails back from the mouth, away from the pull,
        // swaying and twisting as it fights, a little tail down
        const toward = Math.atan2(origin.x - M.x, origin.z - M.z);
        const sway = Math.sin(t * 2.3) * (0.55 - 0.25 * this.near) + Math.sin(t * 5.3 + 1) * 0.12;
        this.heading = springAngleTo(this._turn, toward + sway, TURN_HL, dt);
        pitch = springTo(this._pitch, -NOSE_UP * (0.4 + 0.6 * this.near), 0.15, dt);
        // the body from the mouth back along the fish
        const cp = Math.cos(pitch), hl = this.len * 0.5;
        this.pos.set(M.x - Math.sin(this.heading) * cp * hl, M.y + Math.sin(pitch) * hl, M.z - Math.cos(this.heading) * cp * hl);
        placed = true;
        speed = 0; swim = 1.8 - 0.4 * this.near; freq = 18;
        this.alpha += (Math.pow(this.near, 1.3) - this.alpha) * Math.min(1, dt * 3);
        break;
      }
      case 'flee': {
        const away = Math.atan2(this.pos.x - bait.x, this.pos.z - bait.z);
        tg.set(this.pos.x + Math.sin(away) * 5, DEPTH, this.pos.z + Math.cos(away) * 5);
        speed = 4.5; turn = 8; swim = 2.2; freq = 18; y = DEPTH - 0.2;
        this.alpha -= dt * 1.4;
        if (this.alpha <= 0) { this.state = 'hidden'; this.root.visible = false; return; }
        break;
      }
    }

    if (speed > 0) {
      const want = Math.atan2(tg.x - this.pos.x, tg.z - this.pos.z);
      const diff = wrap(want - this.heading);
      this.heading += THREE.MathUtils.clamp(diff, -turn * dt, turn * dt);
      // close in directly on the last bit so it doesn't orbit its target
      if (this._d2(tg) < 0.35 && (this.state === 'dart' || this.state === 'lunge')) this.pos.lerp(tg, Math.min(1, dt * 10));
      else { this.pos.x += Math.sin(this.heading) * speed * dt; this.pos.z += Math.cos(this.heading) * speed * dt; }
    }
    // big fish cruise lower, so their back fin stays under water; they come up for the bait
    if (!placed) {
      if (y <= DEPTH) {
        const low = Math.min(DEPTH, 0.08 - this.len * 0.55);
        y += Math.max(low, Math.min(DEPTH, heightAt(this.pos.x, this.pos.z) + this.len * 0.3)) - DEPTH;
      }
      this.pos.y += (y + Math.sin(t * 1.4) * 0.03 - this.pos.y) * Math.min(1, dt * 4);
    }

    this.root.position.copy(this.pos);
    // keep the same depth as the swell passes over (on the line: the swell at the mouth, so the mouth stays on the line)
    const wx = placed ? this._mouth.x.x : this.pos.x, wz = placed ? this._mouth.x.z : this.pos.z;
    this.root.position.y += waveAt(wx, wz, t);
    this.root.rotation.set(pitch, this.heading, 0);
    // the mouth and the body's direction as drawn (the line ends at the mouth: see fightMouth)
    this.fwdW.set(Math.sin(this.heading) * Math.cos(pitch), -Math.sin(pitch), Math.cos(this.heading) * Math.cos(pitch));
    this.mouthW.copy(this.root.position).addScaledVector(this.fwdW, this.len * 0.5);
    this.root.visible = this.submerged;
    const a = Math.max(0, Math.min(1, this.alpha));
    animateFish(this.model, t, swim, freq);
    if (this.solid) { setFishOpacity(this.model, a); return; }
    animateFish(this.model.userData.shadow, t, swim, freq);
    // on the line it reads first as a dark shape, its colours coming through as it nears
    const dark = this.state === 'fight' ? 1 - this.near * this.near : 0;
    this.shadowMat.color.copy(WASH).lerp(DARK_WASH, dark);
    setFishOpacity(this.model, a * 0.95 * (1 - 0.75 * dark));
    this.shadowMat.opacity = a * (0.3 + 0.4 * dark); // the underwater wash; the fish's own colours and markings still show
  }

  /**
   * The caught fish out of the water, read from the FishRig each frame (call after the line/rod update):
   *   swimmer.present(dt, t, rig, { hand, angler, view, tip, splash, bobber })
   * hand   player.fishHand (THREE.Object3D or THREE.Vector3; optional): where the off hand holds the fish
   * angler the angler's Object3D (player.object): the fish goes into the bag at its hip
   * view   the camera position (optional): the held fish shows its side to it
   * tip    the rod tip (optional): fallback hang point when rig.fishPos is null
   * splash the fishing Splash (optional): drips, flaps and the surface break (fx/FishFx.js)
 * bobber the fishing Bobber (optional): its hanging fish is hidden while this one is shown
   * It takes over from the swimming fish on 'surface' (or 'liftStart' / the lift), hangs on the line end
   * (rig.fishPos) swinging and flapping, moves to the hand on 'grab', and shrinks into the bag on
   * 'presentEnd' / 'landed'. Draws nothing while no catch is on.
   */
  present(dt, t, rig, ctx = {}) {
    if (!this.catch) this.catch = new CatchFish(this.root.parent);
    const c = this.catch;
    if (c.phase === 'off' && rig && rig.fish && (fired(rig, 'surface') || fired(rig, 'liftStart')
        || rig.state === 'lift' || rig.state === 'present')) {
      const fish = rig.fish || this.fish;
      const size = rig.sizeCm ?? rig.size ?? (this.fish === fish ? this.sizeCm : null) ?? (fish.size ? (fish.size[0] + fish.size[1]) / 2 : 40);
      // carry on from where the hook was drawn last frame (the swimming or leaping fish's mouth: the line's end) at
      // its own speed, the body hanging back the way the swimming fish lay, so neither the fish nor the line jumps
      const fight = this.state === 'fight' || this._wasFight, b = ctx.bobber;
      const from = b?.mouthValid ? { mouth: b.mouthPos, vel: b.mouthVel, fwd: fight ? this.fwdW : null }
        : fight ? { mouth: this.mouthW, vel: null, fwd: this.fwdW } : null;
      c.begin(fish, size, rig, ctx, from);
      if (this.state !== 'hidden') { this.state = 'hidden'; this.root.visible = false; }
    }
    c.update(dt, t, rig, ctx);
    // one fish only: while this one is out of the water the float's own hanging fish stays hidden
    // (its leaps during the fight are left alone)
    if (c.phase !== 'off' && ctx.bobber?.fish) ctx.bobber.fish.visible = false;
  }

  /**
   * Where the caught fish's mouth is (world, into out) while it hangs on the line or is held in hand, else null:
   * the line ends there (Bobber.hookTo). Call after present().
   */
  /** The caught fish's phase: 'off' | 'line' | 'grab' | 'hand' | 'bag' | 'fade'. */
  get catchPhase() { return this.catch ? this.catch.phase : 'off'; }

  catchMouth(out) {
    const c = this.catch;
    if (!c || !(c.phase === 'line' || c.phase === 'grab' || c.phase === 'hand')) return null;
    return c.mouth(out);
  }

  _ring(out, bait, r) { return out.set(bait.x + Math.sin(this.orbit) * r, DEPTH, bait.z + Math.cos(this.orbit) * r); }
  /** target for the body centre so that the mouth touches the bait */
  _mouthTo(out, bait, off) {
    const a = Math.atan2(bait.x - this.pos.x, bait.z - this.pos.z);
    return out.set(bait.x - Math.sin(a) * off, this.pos.y, bait.z - Math.cos(a) * off);
  }
  _d2(p) { return Math.hypot(p.x - this.pos.x, p.z - this.pos.z); }
}


// ---------------------------------------------------------------- the fish out of the water

const SWING_W = (2 * Math.PI) / 0.72; // how fast it swings on the line (rad/s)
const SWING_DAMP = 2.1;               // 1/s: about two swings, then it hangs
const GRAB_T = 0.35, BAG_T = 0.45, FADE_T = 0.3;
const HOLD_AT = 0.22;                 // in the hand: held this far (model lengths) behind the middle, head up
const GRAB_FROM = 0.45;               // lift progress at which the fish starts to come into the off hand
const SURF_T = 0.35;                  // coming out of the water: the mouth eases from the hook's last place onto the lift's path
const FLANK = 0.8;                    // in hand: how far it is turned in the fist to show its side to the view
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _sv = new THREE.Vector3();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _u = new THREE.Vector3(), _w = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _z = new THREE.Vector3(0, 0, 1), _xAxis = new THREE.Vector3(1, 0, 0);
const _hPos = new THREE.Vector3(), _hQuat = new THREE.Quaternion();
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const flip = (q) => q.set(-q.x, -q.y, -q.z, -q.w);
const AWAY_STATES = new Set(['idle', 'charge', 'cast', 'wait', 'bite', 'retrieve']);

/**
 * The caught fish out of the water (SwimmingFish.present drives it). Phases:
 *   line  hangs from the line's end by the mouth: a damped pendulum driven by how the end moves,
 *         lying flat and thrashing while still at the surface, flapping and dripping in the air
 *   grab  eases from the line into the off hand (GRAB_T)
 *   hand  held up head first, side to the view, swaying with the odd flap
 *   bag   shrinks and fades into the angler's hip (BAG_T); 'fade' does the same in place when the
 *         catch is called off
 * Its own timing uses a private random sequence, not Math.random (the droplets it throws come from Spray).
 */
class CatchFish {
  constructor(scene) {
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);
    this.models = new Map();
    this.model = null;
    this.phase = 'off';
    this.k = 0;
    this.len = 0.5;
    this.P = new THREE.Vector3();   // the mouth, on the line's end
    this._ph = handover();          // ... handed over from the fish in the water (position and speed), see begin()
    this._phNew = false;
    this.T = new THREE.Vector3();   // the tail
    this.Tp = new THREE.Vector3();  // the tail last frame (verlet)
    this.pos = new THREE.Vector3(); // drawn pose: the hold point, the orientation, the model's offset along it
    this.quat = new THREE.Quaternion();
    this.offset = -0.5;
    this.from = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), offset: -0.5, scale: 1 };
    this.handScale = 1;
    this.bag = new THREE.Vector3();
    this.flapT = 0; this.flap = 0; this.dripT = 0; this.age = 0; this.seed = 1;
    this.w = 0;                     // late in the lift: 0 on the line .. 1 in the off hand
    this.flank = 0;                 // in hand: which side faces the view (+1 / -1; 0 not chosen yet)
    this.turn = { x: null, v: 0 };  // ... and the turn in the fist toward it (eased, rad)
    this.keep = { on: false, a: new THREE.Quaternion(), b: new THREE.Quaternion() };   // _blend's last frame
  }

  _rand() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }

  /**
   * from: { mouth, vel, fwd } the hook as last drawn (the fish in the water), its velocity (m/s, or null) and the way
   * the body pointed (or null: it hangs straight down), or null to start on the line's end as it is.
   */
  begin(fish, sizeCm, rig, ctx, from) {
    let m = this.models.get(fish.id);
    if (!m) { m = createFishModel(fish, { hashed: true }); this.models.set(fish.id, m); this.root.add(m); }
    for (const o of this.models.values()) o.visible = o === m;
    this.model = m;
    setFishOpacity(m, 1);
    this.len = fishDisplayLength(sizeCm);
    // in the hand it shows its true size (in the water and on the line small fish are drawn a bit bigger)
    this.handScale = Math.min(1, Math.max(0.2, sizeCm / 100) / this.len);
    this.seed = 1 + ((sizeCm * 7919 + fish.id.length * 104729) % 2147483646);
    const h = this._ph;
    if (from?.mouth) {
      h.ready = true; h.phase = 'none';
      h.pos.copy(from.mouth); h.prev.copy(from.mouth);
      if (from.vel) h.vel.copy(from.vel); else h.vel.set(0, 0, 0);
      this.P.copy(from.mouth);
      this._phNew = true;
    } else {
      h.ready = false; h.phase = 'none'; h.vel.set(0, 0, 0);
      this._pivot(rig, ctx, this.P);
      this._phNew = false;
    }
    const L = this.len * 0.95;
    if (from?.fwd) this.T.copy(this.P).addScaledVector(from.fwd, -L);
    else this.T.set(this.P.x, this.P.y - L, this.P.z);
    this.Tp.copy(this.T);
    this.phase = 'line'; this.k = 0; this.age = 0; this.w = 0; this.flank = 0; this.turn.x = null; this.keep.on = false;
    this.flapT = 0.25; this.flap = 1; this.dripT = 0;
    this.root.visible = true;
    // breaking the surface (unless the Splash does it itself on the 'surface' event)
    const sp = ctx.splash;
    if (sp && !sp.handlesSurface && this.P.y < WATER_LEVEL + 0.5) fishSurface(sp, this.P, this.len);
  }

  update(dt, t, rig, ctx) {
    if (this.phase === 'off') return;
    const st = rig?.state;
    const ended = !rig || fired(rig, 'presentEnd') || fired(rig, 'landed') || st === 'landed';
    const away = rig && (fired(rig, 'missed') || AWAY_STATES.has(st));
    this.age += dt;
    if (this.phase === 'line') {
      if (ended && this.age > 0.05) this._end('bag');
      else if (rig && (fired(rig, 'grab') || st === 'present')) { this.phase = 'grab'; this.k = this.w; }
      else if (away) this._end('fade');
    } else if ((this.phase === 'grab' || this.phase === 'hand') && (ended || away)) this._end('bag');

    // the mouth on the line's end this frame (handed over from the fish in the water at the start)
    if (this.phase === 'line' || this.phase === 'grab' || this.phase === 'fade') {
      handoverStep(this._ph, this._pivot(rig, ctx, this.P), dt, this._phNew, SURF_T);
      this._phNew = false;
    }
    let scale = 1, alpha = 1, tail = 0.4, freq = 15;
    switch (this.phase) {
      case 'line': {
        const low = this._swing(dt, t, rig, ctx);
        this.pos.copy(this.P); this.quat.copy(_q); this.offset = -0.5;
        tail = (low ? 0.9 : 0.45) + 1.5 * this.flap; freq = 16;
        // late in the lift it swings in and the off hand takes it beside the rod: eased into the hand's pose
        const w = rig?.state === 'lift' && ctx.hand?.isObject3D
          ? THREE.MathUtils.smoothstep(rig.phase ?? 0, GRAB_FROM, 1) : 0;
        this.w = Math.max(this.w * (w > 0 ? 1 : 0), w);
        if (!(this.w > 0)) this.keep.on = false;
        else {
          this._handPose(dt, t, rig, ctx);
          this._blend(this.w);
          this.offset = -0.5 + (0.5 + HOLD_AT) * this.w;
          scale = 1 + (this.handScale - 1) * this.w;
          this._hang(this.w, scale);
          tail = tail + (0.4 + 1.2 * this.flap - tail) * this.w;
        }
        break;
      }
      case 'grab': {
        // carries on from however far into the hand the lift already brought it
        this.k = Math.min(1, Math.max(this.k + dt / GRAB_T, this.w));
        const e = this.k * this.k * (3 - 2 * this.k);
        this._swing(dt, t, rig, ctx);
        this._handPose(dt, t, rig, ctx);
        this._blend(e);
        this.offset = -0.5 + (0.5 + HOLD_AT) * e;
        scale = 1 + (this.handScale - 1) * e;
        this._hang(e, scale);
        tail = 0.4 + 1.2 * this.flap;
        if (this.k >= 1) this.phase = 'hand';
        break;
      }
      case 'hand':
        this._handPose(dt, t, rig, ctx);
        this.pos.copy(_hPos); this.quat.copy(_hQuat); this.offset = HOLD_AT; scale = this.handScale;
        tail = 0.12 + 1.1 * this.flap; freq = 13;
        break;
      case 'bag':
      case 'fade': {
        const bag = this.phase === 'bag';
        this.k = Math.min(1, this.k + dt / (bag ? BAG_T : FADE_T));
        const e = this.k * this.k * (3 - 2 * this.k);
        if (bag) {
          this._bagPoint(ctx, this.bag);
          if (ctx.hand?.isObject3D) {
            // the hand carries it down into the bag (it shrinks into it on the way), so no empty hand is left up
            this._handPose(dt, t, rig, ctx);
            this.pos.copy(_hPos).lerp(this.bag, e * e);
            this.from.quat.slerp(_hQuat, Math.min(1, dt * 12));
          } else {
            this.pos.copy(this.from.pos).lerp(this.bag, e);
            this.pos.y += Math.sin(this.k * Math.PI) * 0.05;
          }
          scale = this.from.scale * (1 - 0.8 * e);
          alpha = 1 - THREE.MathUtils.smoothstep(this.k, 0.35, 1);
        } else {
          this._swing(dt, t, rig, ctx);
          this.pos.copy(this.P); this.from.quat.copy(_q);
          alpha = 1 - e;
        }
        this.quat.copy(this.from.quat); this.offset = this.from.offset;
        tail = 0.2;
        if (this.k >= 1) { this.phase = 'off'; this.root.visible = false; return; }
        break;
      }
    }
    this.flap = Math.max(0, this.flap - dt * 3);
    this.root.position.copy(this.pos);
    this.root.quaternion.copy(this.quat);
    this.root.scale.setScalar(this.len * scale);
    this.model.position.set(0, 0, this.offset);
    setFishOpacity(this.model, alpha);
    animateFish(this.model, t, tail, freq);
  }

  /** The mouth (world) as drawn this frame: the model's nose, half a length ahead of its middle. */
  mouth(out) {
    this.root.updateMatrixWorld();
    return out.set(0, 0, this.offset + 0.5).applyMatrix4(this.root.matrixWorld);
  }

  /**
   * The pose k of the way from the line's (_q) to the hand's (_hQuat), into this.quat. The two can be about half a
   * turn apart (the fish swung tail up on the line, head up in the hand), where a plain slerp flips from turning one
   * way round to the other from one frame to the next and the body snaps over. So it keeps turning the way it went
   * last frame: the quaternions' signs are followed from frame to frame instead of taking the shortest way anew
   * (the hand pose itself turns smoothly too; see the flank turn in _handPose). The mouth is placed by _hang.
   */
  _blend(k) {
    const kp = this.keep;
    _qa.copy(_q); _qb.copy(_hQuat);
    if (kp.on) { if (_qa.dot(kp.a) < 0) flip(_qa); if (_qb.dot(kp.b) < 0) flip(_qb); }
    else if (_qa.dot(_qb) < 0) flip(_qb);
    kp.a.copy(_qa); kp.b.copy(_qb); kp.on = true;
    const c = Math.min(1, Math.max(-1, _qa.dot(_qb))), th = Math.acos(c), s = Math.sin(th);
    if (s < 1e-4) this.quat.copy(_qa).slerp(_qb, k);
    else {
      const wa = Math.sin((1 - k) * th) / s, wb = Math.sin(k * th) / s;
      this.quat.set(wa * _qa.x + wb * _qb.x, wa * _qa.y + wb * _qb.y, wa * _qa.z + wb * _qb.z, wa * _qa.w + wb * _qb.w).normalize();
    }
  }

  /**
   * Between the line and the hand (k): the mouth, where the line ends, goes straight from the line's end to where
   * the hand holds it, and the body (this.quat, this.offset, scale) hangs from it, into this.pos. So however the
   * body turns on the way (the two poses can be half a turn apart), the line's end never swings about with it.
   */
  _hang(k, scale) {
    _c.set(0, 0, HOLD_AT + 0.5).applyQuaternion(_hQuat).multiplyScalar(this.len * this.handScale).add(_hPos);
    _a.copy(this.P).lerp(_c, k);
    this.pos.set(0, 0, this.offset + 0.5).applyQuaternion(this.quat).multiplyScalar(-this.len * scale).add(_a);
  }

  _end(phase) {
    this.from.pos.copy(this.pos); this.from.quat.copy(this.quat); this.from.offset = this.offset;
    this.from.scale = this.root.scale.x / this.len;
    this.phase = phase; this.k = 0;
  }

  /** Where the line's end is: rig.fishPos, else under the rod tip. */
  _pivot(rig, ctx, out) {
    if (rig?.fishPos) out.copy(rig.fishPos);
    else if (ctx.tip) out.set(ctx.tip.x, ctx.tip.y - 1.1, ctx.tip.z);
    return out;
  }

  /** The point the held fish shows its side to: the camera, else the angler's eyes. */
  _view(ctx, out) {
    const v = ctx.view;
    if (v?.isVector3) return out.copy(v);
    if (v?.isObject3D) return v.getWorldPosition(out);
    if (ctx.angler?.isObject3D) return ctx.angler.localToWorld(out.set(0, 1.6, 0));
    return out.copy(this.P).add(_c.set(0, 0, -2));
  }

  _bagPoint(ctx, out) {
    if (ctx.bag?.isVector3) return out.copy(ctx.bag);
    if (ctx.angler?.isObject3D) return ctx.angler.localToWorld(out.set(-0.2, 0.95, -0.08)); // the off-hand hip
    return out.copy(this.from.pos).add(_c.set(0, -0.4, 0));
  }

  /** Steps the pendulum (tail around the mouth) and leaves the line pose's orientation in _q. Returns true while at the surface. */
  _swing(dt, t, rig, ctx) {
    const P = this.P, T = this.T, Tp = this.Tp;
    const L = this.len * 0.95;
    const h = Math.min(dt, 1 / 20);
    const damp = Math.exp(-SWING_DAMP * h);
    _a.subVectors(T, Tp).multiplyScalar(damp);
    Tp.copy(T);
    T.add(_a);
    T.y -= L * SWING_W * SWING_W * h * h;
    // constrain to the line's end; the water holds it up while it is still at the surface
    let low = false;
    for (let i = 0; i < 2; i++) {
      _a.subVectors(T, P);
      const d = _a.length() || 1e-6;
      T.copy(P).addScaledVector(_a, L / d);
      const wy = WATER_LEVEL + waveAt(T.x, T.z, t) - 0.12 * L;
      if (T.y < wy) { T.y = wy; low = true; }
    }
    _u.subVectors(P, T).normalize(); // tail -> mouth
    // flaps: a kick of the tail sideways, more often when fresh, fewer as it tires
    this.flapT -= dt;
    if (this.flapT <= 0) {
      this.flapT = (0.4 + this._rand() * 0.5) * (1 + Math.min(1.5, this.age * 0.25));
      this.flap = 1;
      _x.crossVectors(_u, UP);
      if (_x.lengthSq() < 1e-4) _x.set(1, 0, 0);
      _x.normalize().multiplyScalar(this._rand() < 0.5 ? -1 : 1);
      Tp.addScaledVector(_x, -2.8 * L * h);
      if (ctx.splash) { if (low) fishSlap(ctx.splash, P, this.len); else fishFlap(ctx.splash, T, _x, this.len); }
    }
    if (!low && ctx.splash && T.y > WATER_LEVEL + 0.15) {
      this.dripT -= dt;
      if (this.dripT <= 0) { this.dripT = 0.09 + this._rand() * 0.12; fishDrip(ctx.splash, T); }
    }
    // side towards the view while it hangs, on its side (flank up) while it lies on the water
    this._view(ctx, _w).sub(P); _w.y = 0;
    _w.normalize().addScaledVector(UP, 0.6);
    _x.copy(_w).addScaledVector(_u, -_w.dot(_u));
    if (_x.lengthSq() < 1e-4) _x.crossVectors(UP, _u);
    _x.normalize();
    const roll = Math.sin(t * 1.1 + this.seed) * 0.3 + Math.sin(t * 19) * 0.35 * this.flap;
    _x.applyAxisAngle(_u, roll);
    _y.crossVectors(_u, _x);
    _m.makeBasis(_x, _y, _u);
    _q.setFromRotationMatrix(_m);
    return low;
  }

  /**
   * The held pose (into _hPos/_hQuat). With the player's fishHand anchor (an Object3D: +z the fish's head
   * way, +y its back, the hold point at its origin) the fish follows it exactly, plus a little rock and the
   * odd flap; without one it is held head up, side to the view, at rig.fishPos.
   */
  _handPose(dt, t, rig, ctx) {
    if (this.phase === 'hand') {
      this.flapT -= dt;
      if (this.flapT <= 0) { this.flapT = 0.7 + this._rand() * 0.7; this.flap = 0.8; }
    }
    const h = ctx.hand;
    const roll = Math.sin(t * 1.7) * 0.12 + Math.sin(t * 16) * 0.25 * this.flap;
    if (h?.isObject3D) {
      h.getWorldPosition(_hPos);
      h.getWorldQuaternion(_hQuat);
      // turned in the fist (about its length) so its side faces the view, its back kept up
      _u.copy(_z).applyQuaternion(_hQuat);
      _x.copy(_xAxis).applyQuaternion(_hQuat);
      this._view(ctx, _w).sub(_hPos);
      _w.addScaledVector(_u, -_w.dot(_u));
      if (_w.lengthSq() > 1e-6) {
        _w.normalize();
        _y.crossVectors(_u, _w);
        // back up. As the back passes level the side shown would flip from frame to frame (turning the fish over
        // in the fist, and swinging its mouth about while it comes off the line), so the side changes only once
        // the back is clearly the wrong way, and then it turns over smoothly
        if (!this.flank) this.flank = _y.y < 0 ? -1 : 1;
        else if (_y.y * this.flank < -0.15) this.flank = -this.flank;
        const a = Math.atan2(_c.crossVectors(_x, _w).dot(_u), _x.dot(_w));   // to show the +_w side
        const want = this.flank > 0 ? 0 : a > 0 ? -Math.PI : Math.PI;        // the other side: half a turn on, the short way
        const s = this.turn;
        if (s.x == null) { s.x = want; s.v = 0; } else if (Math.abs(want - s.x) > Math.PI) s.x += want > s.x ? 2 * Math.PI : -2 * Math.PI;
        springTo(s, want, 0.07, dt);
        _q2.setFromAxisAngle(_z, (a + s.x) * FLANK);
        _hQuat.multiply(_q2);
      }
      _q2.setFromAxisAngle(_z, roll);
      _hQuat.multiply(_q2);
      _q2.setFromAxisAngle(_xAxis, Math.sin(t * 1.3) * 0.06);
      _hQuat.multiply(_q2);
      return;
    }
    if (h?.isVector3) _hPos.copy(h);
    else if (rig?.fishPos) _hPos.copy(rig.fishPos);
    else _hPos.copy(this.P);
    this._view(ctx, _w).sub(_hPos); _w.y = 0;
    if (_w.lengthSq() < 1e-6) _w.set(0, 0, -1);
    _w.normalize();
    // head up, leaning a touch towards the view, rocking gently
    _b.crossVectors(UP, _w).normalize();
    _u.copy(UP).addScaledVector(_w, 0.15).addScaledVector(_b, Math.sin(t * 1.3) * 0.08).normalize();
    _x.copy(_w).addScaledVector(_u, -_w.dot(_u)).normalize();
    _x.applyAxisAngle(_u, roll);
    _y.crossVectors(_u, _x);
    _m.makeBasis(_x, _y, _u);
    _hQuat.setFromRotationMatrix(_m);
  }
}
