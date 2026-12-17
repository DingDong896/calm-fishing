import * as THREE from 'three';
import { createFishModel, animateFish, fishDisplayLength } from './fishModel.js';
import { Rope } from '../physics/Rope.js';
import { waveAt, waveSample } from '../world/waves.js';
import { WATER_LEVEL, heightAt } from '../world/terrain.js';
import { springUnder, smooth } from '../core/motion.js';

const LINE_POINTS = 26;
const _ws = {};
const GRAVITY = 9.8;
const DANGLE = 0.45;           // line hanging from the tip before a cast (m)
const FLOAT_UP = 0.45;         // with the fish out of the water (hookTo) the float sits this far up the line (m)
const HOOK_ON_T = 0.3;         // time (s) the line's end takes to move onto the fish's mouth
const HOOK_OFF_T = 0.45;       // and back onto the float (the fish flies into the bag: more speed to take out)
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _c = new THREE.Vector3(), _sd = new THREE.Vector3();
const _j = new THREE.Vector3(), _jd = new THREE.Vector3(), _UPY = new THREE.Vector3(0, 1, 0);
const LEAP_UP = 1.2;           // a leap in the fight: how high the mouth arcs over the line between where it left and where it went back in (m)
const STATE = { charging: 'charge', casting: 'cast', waiting: 'wait' };
const has = (rig, e) => !!rig.events && rig.events.includes(e);
const surf = (x, z, t) => WATER_LEVEL + waveAt(x, z, t);
// the breeze over the sea (from the west-southwest, like the swell in waves.js), m/s^2 on the line
const WIND = { x: 0.55, z: 0.22 };
const _wind = { x: 0, z: 0 };

/**
 * A point that follows a target which can change (the float, then the fish's mouth) without a jump in position
 * or speed: on a change it coasts on for one frame with its own velocity (that gives the new target's velocity),
 * then the gap and the difference in velocity ease out together over time T (quintic, no kick at either end).
 */
export function handover() {
  return {
    pos: new THREE.Vector3(), vel: new THREE.Vector3(), prev: new THREE.Vector3(),   // as drawn; the target last frame
    o: new THREE.Vector3(), ov: new THREE.Vector3(), age: 0, T: 1, phase: 'none', ready: false,
  };
}
function handoverReset(h) { h.ready = false; h.phase = 'none'; h.vel.set(0, 0, 0); }
/** handoverStep(h, target, dt, changed, T): writes where the point is drawn this frame into target. */
export function handoverStep(h, target, dt, changed, T) {
  if (!h.ready || dt <= 0) {
    if (!h.ready) { h.pos.copy(target); h.prev.copy(target); h.vel.set(0, 0, 0); h.ready = true; }
    return target;
  }
  if (changed) { h.phase = 'coast'; h.T = T; }
  if (h.phase === 'coast') {
    // this frame: on with its own velocity; from the next one the target's velocity is known and the blend runs
    h.prev.copy(target);
    target.copy(h.pos).addScaledVector(h.vel, dt);
    h.o.subVectors(target, h.prev);
    h.phase = 'start';
  } else {
    if (h.phase === 'start') {
      // the gap at the coast frame, and the coasting velocity minus the target's own
      h.ov.subVectors(target, h.prev).divideScalar(-dt).add(h.vel);
      h.age = 0; h.phase = 'blend';
    }
    h.prev.copy(target);
    if (h.phase === 'blend') {
      h.age += dt;
      const s = h.age / h.T;
      if (s >= 1) h.phase = 'none';
      else {
        const s3 = s * s * s;
        const a = 1 - s3 * (10 - 15 * s + 6 * s * s);       // position: 1 -> 0
        const b = (s - s3 * (6 - 8 * s + 3 * s * s)) * h.T;    // velocity: slope 1 -> 0
        target.addScaledVector(h.o, a).addScaledVector(h.ov, b);
      }
    }
  }
  h.vel.subVectors(target, h.pos).divideScalar(dt);
  h.pos.copy(target);
  return target;
}

/**
 * Float + ripple ring + the line. Purely visual; FishingController drives it.
 * The float rides the real swell (waves.js) and leans with it; the line is a verlet rope
 * (physics/Rope.js) from the rod tip: it trails behind the float in a cast, sags and bows in the
 * breeze, lies slack on the water while waiting, and pulls straight when a fish takes it.
 *
 * Two ways to drive it:
 *  - update(t, dt, pos, dip, tip, tension)       the float sits at `pos` (the old, scripted way).
 *  - update(t, dt, pos, dip, tip, tension, rig)  with a FishRig the float moves itself: `pos` is only where the
 *    rules say it is. launch(target, time) at the release starts a real flight from the tip (gravity and line
 *    drag, landing on `target` exactly `time` later, no dead stop); it rides the tip through the stroke, leaves it
 *    with the tip's own velocity and eases into the arc (no jolt at the hand-over); it lands with a plunge and bobs to rest;
 *    nibbles and bites dunk it (rig events + `dip`); in the fight it is dragged after rig.fishPos and leans
 *    over toward the rod with the tension; the retrieve glides it over the water toward the angler and
 *    then swings it up to the tip. Lift / present / landed follow `pos` (blended in, no pop).
 * The line: updateLine(t, dt, tip) steps it from THIS frame's rod tip. Call it after the rod is posed; once it
 * has been called, update() leaves the line alone. linkRod(rod) hands the line's real direction at the tip
 * to the rod each frame (Rod.setLineDir), so the bend follows the line. `splash` (a Splash) gets landing,
 * dunk and cut events. lineEntry / lineEntryActive: where a taut line enters the water.
 */
export class Bobber {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();

    const top = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#e5483d', roughness: 0.5 }));
    const bottom = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#f5f2ea', roughness: 0.5 }));
    this.float = new THREE.Group();
    this.float.add(top, bottom);
    this.group.add(this.float);

    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.34, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthWrite: false }));
    this.group.add(this.ring);

    this.rope = new Rope(LINE_POINTS);
    this._slack = 0;     // eased 0 (taut) .. 1 (slack)
    this.linePositions = new Float32Array(LINE_POINTS * 3);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(this.linePositions, 3));
    this.line = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: '#f2f2f2', transparent: true, opacity: 0.8 }));
    this.line.frustumCulled = false;
    // the last bit of line, from where the main line ends (the float in the fight) to the hook in the fish's mouth
    this.leaderPositions = new Float32Array(6);
    const ldg = new THREE.BufferGeometry();
    ldg.setAttribute('position', new THREE.BufferAttribute(this.leaderPositions, 3));
    this.leader = new THREE.Line(ldg, this.line.material);
    this.leader.frustumCulled = false;
    this.leader.visible = false;

    // the hooked fish hangs under the float, head up
    // pivot sits at the hook; the model hangs below it, nose up
    this.fish = new THREE.Group();
    this.fishModels = new Map();
    this.fishModel = null;
    this.fish.position.y = -0.12;
    this.fish.visible = false;
    this.group.add(this.fish);
    this.wiggle = 0;

    // "!" that pops up over the float on a bite
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 128;
    const g = cv.getContext('2d');
    g.font = '900 110px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 12; g.strokeStyle = '#5a3200'; g.strokeText('!', 32, 68);
    g.fillStyle = '#ffd84a'; g.fillText('!', 32, 68);
    this.alert = new THREE.Sprite(new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(cv), depthTest: false, transparent: true,
      sizeAttenuation: false, // same size on screen however far the cast went
    }));
    this.alert.renderOrder = 10;
    this.alert.visible = false;
    this.group.add(this.alert);
    this._alertT = 0;

    this.group.visible = this.line.visible = false;
    scene.add(this.group, this.line, this.leader);

    this._ripple = 0;

    // rig-driven motion (see the class comment)
    this.splash = null;
    this.rod = null;
    this.fp = new THREE.Vector3();      // the float's own position (its xz; y is worked out from the water)
    this.fv = new THREE.Vector3();      // its velocity
    this._mode = 'off';
    this._state = '';
    this._stT = 0;
    this._heave = { x: 0, v: 0 };       // height off the water surface (spring: plunge, bob, dunk)
    this._tiltX = { x: 0, v: 0 }; this._tiltZ = { x: 0, v: 0 };
    this._fly = {
      from: new THREE.Vector3(), to: new THREE.Vector3(), T: 1, tau: 0, vy: 0, g: GRAVITY, c: 1, pending: false, delay: 0, wait: 0,
      total: 1, age: 0,                                   // launch to landing (s), and the time since the launch
      lag: new THREE.Vector3(), dv: new THREE.Vector3(),  // where it hung off the tip at the launch; its velocity off the plain arc at the release
    };
    this._ret = { start: new THREE.Vector3(), T: 1 };
    this._off = new THREE.Vector3();    // blends out a jump when the float changes who drives it
    this._offT = 0;
    this._lineExternal = false;
    this._extra = 0;                    // slack line out beyond the straight distance (eased, m)
    this._lineT = 0; this._tension = 0; this._ride = 0; this._rigState = '';
    this.lineEntry = new THREE.Vector3();
    this.lineEntryActive = false;
    this._hook = new THREE.Vector3();   // hookTo(): where the line ends this frame (the caught fish's mouth)
    this._hookOn = false;
    this._wasOn = false;
    this._endH = handover();            // the line's end as drawn (float or hook point), handed over smoothly
    this._floatH = handover();          // the float as drawn while the line ends at the hook point, and back
    this._end = new THREE.Vector3();
    this._up = FLOAT_UP; this._upWant = FLOAT_UP;
    this._lead = new THREE.Vector3();   // leadTo(): the hooked fish's mouth in the water (fight), below the float
    this._leadOn = false;
    this._leadFwd = new THREE.Vector3(0, 0, 1);
    this._leap = { on: false, from: new THREE.Vector3(), fwd: new THREE.Vector3(), v: new THREE.Vector3(), age: 0 };
    // where the line ended at the hook last frame (the fish's mouth) and how fast it moved: the caught fish takes
    // over from there (SwimmingFish.present)
    this.mouthPos = new THREE.Vector3(); this.mouthVel = new THREE.Vector3(); this.mouthValid = false;
  }

  /**
   * leadTo(point | null, fwd), each frame before updateLine(): in the fight, the hooked fish's mouth under the water
   * (fwd: the way its body points, unit). The line then runs on past the float down to it, and a leap (fishJump)
   * arcs out of the water from there and back in to it. Lasts one frame.
   */
  leadTo(p, fwd = null) {
    if (p) { this._lead.copy(p); this._leadOn = true; if (fwd) this._leadFwd.copy(fwd); } else this._leadOn = false;
  }

  /**
   * hookTo(point | null), each frame before updateLine(): the caught fish's mouth while it is out of the water
   * (on the line or in hand). The line then ends there and the float rides up the line above it; both ease
   * over and back, so nothing pops. up: how far up the line the float sits (m; eased). Lasts one frame: not calling it again lets the line go back to the float.
   */
  hookTo(p, up = FLOAT_UP) {
    if (p) { this._hook.copy(p); this._hookOn = true; this._upWant = up; } else this._hookOn = false;
  }

  /** linkRod(rod): the rod gets the line's direction at its tip each frame (Rod.setLineDir). */
  linkRod(rod) { this.rod = rod; }

  /**
   * Start the cast flight (rig mode): from the rod tip at the next update, landing on `target` (x, z; y is the
   * water) `time` seconds later. power 0..1 makes the arc higher.
   */
  launch(target, time, power = 0.5, delay = 0) {
    const f = this._fly;
    f.to.copy(target); f.power = power; f.pending = true;
    f.delay = Math.max(0, Math.min(delay, time - 0.2));   // it rides the tip through the stroke, then lets go
    f.T = Math.max(0.2, time - f.delay);
    f.total = f.delay + f.T;
  }

  setFish(fish, sizeCm) {
    if (this.fishModel) this.fishModel.visible = false;
    let m = this.fishModels.get(fish.id);
    if (!m) {
      m = createFishModel(fish);
      m.rotation.x = -Math.PI / 2; // nose (+z) points up
      m.position.y = -0.5;         // nose at the hook
      this.fishModels.set(fish.id, m);
      this.fish.add(m);
    }
    m.visible = true;
    this.fishModel = m;
    this.fish.scale.setScalar(fishDisplayLength(sizeCm));
  }

  showFish(v) { this.fish.visible = v; }


  setLine(line) {
    this.line.material.color.set(line.color);
    this.line.material.opacity = line.opacity;
  }

  showAlert(v) { this.alert.visible = v; this._alertT = 0; }

  /** k: 0..1 through a leap (arcs up and flips), or null to put the fish back on the hook. */
  fishJump(k) {
    this.jumping = k != null;
    this._jumpK = k ?? 0;
    if (k == null) { this.fish.position.set(0, -0.12, 0); this.fish.rotation.set(0, 0, 0); return; }
    if (!this._leadLast && !this._leap.on) {
      // no hooked fish given (leadTo): the old leap beside the float
      this.fish.position.set((k - 0.5) * 1.4, -0.12 + 0.2 + Math.sin(k * Math.PI) * 1.3, 0);
      this.fish.rotation.set(0, 0, (0.5 - k) * 2.6);
    }
  }

  /**
   * In a leap (with leadTo): the mouth arcs up from where the hook was when it left the water and comes down onto the
   * fish under the water as it is now (lead), so it leaves and rejoins the swimming fish without a jump; the body
   * follows the arc nose first (level as it leaves and goes back in). The fish's pivot is its mouth (the hook).
   */
  _placeLeap(k) {
    const L = this._leap, s = k * k * (3 - 2 * k), ds = 6 * k * (1 - k);
    // it leaves at the speed the fish was swimming (that speed dies out over about 0.2 s), easing onto the fish as it is now
    const drift = 0.2 * (1 - Math.exp(-L.age / 0.2));
    _j.copy(L.from).addScaledVector(L.v, drift).lerp(this._lead, s);
    // (sin^1.5: it bursts up out of the water within a few frames rather than in one)
    const sk = Math.sin(k * Math.PI);
    _j.y += Math.pow(sk, 1.5) * LEAP_UP;
    // the way it is going: up (or down) the arc, along the swim when it leaves and goes back in
    const ramp = Math.min(1, k / 0.15, (1 - k) / 0.15), r = ramp * ramp * (3 - 2 * ramp);
    _jd.copy(L.from).addScaledVector(L.v, drift).sub(this._lead).multiplyScalar(-ds).addScaledVector(L.v, 0.6 * (1 - s));
    _jd.y += 1.5 * Math.sqrt(Math.max(0, sk)) * Math.cos(k * Math.PI) * Math.PI * LEAP_UP * r;
    _jd.addScaledVector(L.fwd, 1.2);
    if (_jd.lengthSq() < 1e-8) _jd.copy(L.fwd);
    this.fish.position.subVectors(_j, this.group.position);
    this.fish.quaternion.setFromUnitVectors(_UPY, _jd.normalize());
  }

  show(v) {
    if (v && !this.group.visible) { this.rope.ready = false; this._extra = 0; } // a new cast: the line starts at the tip
    if (!v) { this._mode = 'off'; this._fly.pending = false; this.lineEntryActive = false; this.leader.visible = false; this.mouthValid = false; }
    this.group.visible = this.line.visible = v;
  }

  /** Place on the water at (x,z); `dip` pulls it under (0..1); `ripple` restarts the ring. */
  update(t, dt, pos, dip, tip, tension = 0, rig = null) {
    if (rig) { this._rigUpdate(t, dt, pos, dip, tip, rig); return; }
    // on the water the float rides the swell; in the air (cast, lift) it just follows pos
    const ride = 1 - Math.min(1, Math.max(0, (pos.y - WATER_LEVEL - 0.03) / 0.35));
    waveSample(pos.x, pos.z, t, _ws);
    const bob = (Math.sin(t * 2.3) * 0.012 + Math.sin(t * 3.7 + 1) * 0.006) * ride;
    this.group.position.set(pos.x, pos.y + (_ws.h * ride) + bob - dip * 0.14, pos.z);
    // tilt with the wave under it, and toward the rod when the line pulls
    const pull = Math.min(1, tension) * 0.5 * ride;
    const toX = tip.x - pos.x, toZ = tip.z - pos.z, toL = Math.hypot(toX, toZ) || 1;
    this.float.rotation.set(
      (-Math.atan(_ws.gz) * 0.9 + Math.sin(t * 1.7) * 0.04) * ride + (toZ / toL) * pull,
      0,
      (Math.atan(_ws.gx) * 0.9 + Math.sin(t * 1.3) * 0.05) * ride - (toX / toL) * pull);
    this.ring.position.y = WATER_LEVEL + _ws.h - this.group.position.y + 0.01; // the ripple stays on the water
    this._animate(t, dt, dip);
    this._tension = tension; this._ride = ride; this._rigState = '';
    if (!this._lineExternal) this._updateLine(t, dt, tip, this.group.position, tension, ride);
  }

  /** Alert sprite, the hooked fish and the ripple ring: the same whoever drives the float. */
  _animate(t, dt, dip) {
    if (this.alert.visible) {
      // pops in big, then bounces; stays above the waterline even while the float is pulled under
      this._alertT += dt;
      const pop = Math.min(1, this._alertT / 0.15);
      const s = (0.55 + 0.25 * (1 - pop)) * (1 + Math.sin(t * 18) * 0.08);
      this.alert.scale.set(s * 0.06, s * 0.12, 1);
      this.alert.position.y = 0.95 + dip * 0.14 + Math.abs(Math.sin(t * 9)) * 0.15;
    }
    if (this.fish.visible && this.fishModel) {
      animateFish(this.fishModel, t, this.jumping ? 1.6 : 0.4 + this.wiggle * 1.4, 15);
      if (!this.jumping) {
        this.fish.rotation.z = Math.sin(t * 9) * 0.25 * this.wiggle;
        this.fish.rotation.y += dt * 1.2;
      }
    }
    if (this._ripple > 0) {
      this._ripple = Math.max(0, this._ripple - dt * 1.2);
      const k = 1 - this._ripple;
      this.ring.scale.setScalar(1 + k * 3);
      this.ring.material.opacity = this._ripple * 0.7;
    } else this.ring.material.opacity = 0;
  }

  /**
   * Step the line from THIS frame's rod tip (world). Call it after the rod has been posed and bent; from then
   * on update() no longer steps the line itself, so it is never drawn from last frame's tip.
   */
  updateLine(t, dt, tip) {
    this._lineExternal = true;
    const on = this._hookOn, lead = this._leadOn;
    this._hookOn = false; this._leadOn = false; this._leadLast = lead;
    if (!this.line.visible) {
      this._wasOn = false; handoverReset(this._endH); handoverReset(this._floatH);
      this.leader.visible = false; this.mouthValid = false; this._leap.on = false;
      this.rope.ready = false;   // shown again: laid out afresh from the tip to the float (see _updateLine)
      return;
    }
    const gp = this.group.position;
    const changed = on !== this._wasOn;
    this._wasOn = on;
    // the main line ends at the fish's mouth, or at the float; a change moves it over from where it is drawn, at its
    // own speed (see handover). Until it is there the rest of the line (the leader) runs on from it to the mouth, so
    // the line always ends at the hook
    const T = on ? HOOK_ON_T : HOOK_OFF_T;
    const end = handoverStep(this._endH, this._end.copy(on ? this._hook : gp), dt, changed, T);
    // the float sits up the line from the mouth, toward the tip (or where it is driven); handed over the same way
    _c.copy(gp);
    if (on) {
      this._up += (this._upWant - this._up) * Math.min(1, dt * 6);
      _v.subVectors(tip, this._hook);
      const d = _v.length();
      if (d > 1e-4) _c.copy(this._hook).addScaledVector(_v, Math.min(this._up, d * 0.5) / d);
    }
    const moved = on || changed || this._floatH.phase !== 'none';
    gp.copy(handoverStep(this._floatH, _c, dt, changed, T));
    if (moved) this.ring.position.y = surf(gp.x, gp.z, t) - gp.y + 0.01;
    // the hook: the caught fish's mouth out of the water, or in the fight the fish's mouth under it (or leaping)
    let hook = null;
    if (on) hook = this._hook;
    else if (lead) {
      const L = this._leap;
      if (this.jumping && this.fish.visible) {
        if (!L.on) {
          // leaves the water where the hook was last frame, heading the way the fish swam
          L.on = true;
          L.from.copy(this.mouthValid ? this.mouthPos : this._lead);
          if (this.mouthValid) L.v.copy(this.mouthVel); else L.v.set(0, 0, 0);
          L.age = dt;
          L.fwd.copy(this._leadFwd); L.fwd.y = 0;
          if (L.fwd.lengthSq() < 1e-6) L.fwd.set(0, 0, 1);
          L.fwd.normalize();
        } else L.age += dt;
        this._placeLeap(this._jumpK);
        hook = this.fish.getWorldPosition(_w);
      } else {
        L.on = false;
        hook = this._lead;
      }
    } else this._leap.on = false;
    this._updateLine(t, dt, tip, end, this._tension, this._ride);
    const ld = this.leader;
    if (hook && end.distanceToSquared(hook) > 1e-6) {
      const P = this.leaderPositions;
      P[0] = end.x; P[1] = end.y; P[2] = end.z; P[3] = hook.x; P[4] = hook.y; P[5] = hook.z;
      ld.geometry.attributes.position.needsUpdate = true;
      ld.visible = true;
    } else ld.visible = false;
    if (hook) {
      if (this.mouthValid && dt > 0) this.mouthVel.subVectors(hook, this.mouthPos).divideScalar(dt);
      else this.mouthVel.set(0, 0, 0);
      this.mouthPos.copy(hook); this.mouthValid = true;
    } else this.mouthValid = false;
  }

  // ------------------------------------------------------------------------------ rig-driven float

  _rigUpdate(t, dt, pos, dip, tip, rig) {
    const st = STATE[rig.state] || rig.state;
    if (st !== this._state) { this._enter(st, tip, pos); this._state = st; this._stT = 0; }
    this._stT += dt;
    const tension = rig.tension ?? 0;
    const f = this._fly, started = f.pending;
    if (started) {
      // it is launched this frame and its clock runs from the next (in step with the rules' timer); a dangling
      // float swings on this frame as before, so it doesn't stop dead
      if (this._mode === 'dangle' && this.group.visible) this._dangle(dt, tip);
      this._startFlight(t, tip);
    }

    let ride = 1;   // 1 on the water, 0 in the air
    const fp = this.fp, fv = this.fv, gp = this.group.position;
    if (this._mode === 'fly' && f.wait > 0) {
      // still on the tip through the forward stroke; lets go when the stroke does. The bit it hung below the tip
      // is taken up on the way (eased at both ends), so it neither snaps onto the tip nor jolts as it leaves
      ride = 0;
      const step = started ? 0 : dt;
      f.age += step;
      f.wait = f.delay - f.age;
      _v.copy(tip).addScaledVector(f.lag, 1 - smooth(Math.min(1, f.age / f.delay)));
      if (step > 0) fv.subVectors(_v, fp).divideScalar(step);
      fp.copy(_v);
      if (f.wait <= 1e-6) this._release(t);
      gp.copy(fp);
    } else if (this._mode === 'fly') {
      ride = 0;
      this._flyStep(t, started ? 0 : dt);
      gp.copy(fp);
    } else if (st === 'idle' || st === 'charge') {
      ride = 0;
      this._dangle(dt, tip);
      gp.copy(fp);
    } else if (st === 'cast') {
      // no launch() from the owner: follow the scripted path as before
      ride = 1 - Math.min(1, Math.max(0, (pos.y - WATER_LEVEL - 0.03) / 0.35));
      fv.subVectors(pos, fp).divideScalar(Math.max(dt, 1e-4)); fp.copy(pos);
      waveSample(pos.x, pos.z, t, _ws);
      gp.set(pos.x, pos.y + _ws.h * ride, pos.z);
    } else if (st === 'wait' || st === 'bite' || st === 'fight') {
      this._onWater(t, dt, pos, dip, tip, rig, st);
    } else if (st === 'retrieve') {
      this._retrieve(t, dt, tip, ride);
      ride = Math.max(0, 1 - Math.max(0, gp.y - surf(gp.x, gp.z, t)) / 0.3);
    } else {
      // lift, present, landed: the rules place it (the fish hangs from it); blend in from where it was
      ride = 1 - Math.min(1, Math.max(0, (pos.y - WATER_LEVEL - 0.03) / 0.35));
      fv.subVectors(pos, fp).divideScalar(Math.max(dt, 1e-4)); fp.copy(pos);
      waveSample(pos.x, pos.z, t, _ws);
      gp.set(pos.x, pos.y + _ws.h * ride, pos.z);
    }
    // a change of driver never pops: the old position fades into the new over a moment
    if (this._offT > 0) {
      this._offT = Math.max(0, this._offT - dt / 0.3);
      gp.addScaledVector(this._off, smooth(this._offT));
    }
    this._tilt(t, dt, tip, tension, ride, st);
    this.ring.position.y = surf(gp.x, gp.z, t) - gp.y + 0.01;
    this._animate(t, dt, dip);
    this._tension = tension; this._ride = ride; this._rigState = st;
    if (!this._lineExternal) this._updateLine(t, dt, tip, gp, tension, ride);
  }

  /** A new state: keep the float where it is drawn and set up what drives it next. */
  _enter(st, tip, pos) {
    const gp = this.group.position;
    const drawn = this._mode !== 'off' && this.group.visible;
    const follows = st === 'lift' || st === 'present' || st === 'landed' || st === 'cast';
    if (drawn && follows && this._mode !== 'fly') {
      this._off.subVectors(gp, pos); this._offT = this._off.lengthSq() > 1e-6 ? 1 : 0;
    }
    if (st === 'retrieve') {
      this._ret.start.copy(drawn ? gp : pos);
      this._ret.T = Math.min(1.6, 0.4 + this._ret.start.distanceTo(tip) * 0.06); // the rules' retrieve time
      this._mode = 'retrieve';
    } else if (st === 'idle' || st === 'charge') {
      if (this._mode !== 'dangle') { this.fp.copy(tip); this.fp.y -= DANGLE; this.fv.set(0, 0, 0); }
      this._mode = 'dangle';
    } else if (this._mode !== 'fly') {
      if (!drawn) { this.fp.copy(pos); this.fv.set(0, 0, 0); this._heave.x = this._heave.v = 0; }
      else this.fp.copy(gp);
      this._mode = follows ? 'follow' : 'water';
    }
  }

  _startFlight(t, tip) {
    const f = this._fly;
    f.pending = false;
    f.from.copy(this._mode === 'dangle' && this.group.visible ? this.fp : tip);
    this.fp.copy(f.from);
    f.lag.subVectors(f.from, tip);
    this._offT = 0;
    this._mode = 'fly';
    f.wait = f.delay || 0;
    f.tau = 0; f.age = 0;
    if (f.wait <= 0) this._aim(t);
  }

  /**
   * It lets go of the tip (this frame's position, this.fv the tip's velocity): the flight takes what is left of the
   * cast time, so it still lands when the rules say. It leaves at the tip's own velocity; how far that is off the
   * plain arc's dies out over the flight (see _flyStep), so the hand-over has no jolt.
   */
  _release(t) {
    const f = this._fly;
    f.from.copy(this.fp);
    f.T = Math.max(0.1, f.total - f.age);
    this._aim(t);
    const ds = f.c / (1 - Math.exp(-f.c * f.T));
    f.dv.set(this.fv.x - (f.to.x - f.from.x) * ds, this.fv.y - f.vy, this.fv.z - (f.to.z - f.from.z) * ds);
  }

  /** Work out the flight from f.from to f.to in f.T seconds. */
  _aim(t) {
    const f = this._fly;
    f.wait = 0;
    f.dv.set(0, 0, 0);
    // land on the swell as it will be when the float gets there
    f.to.y = surf(f.to.x, f.to.z, t + f.T);
    // gravity steep enough for a cast's arc in the rules' flight time (heavier than 1 g for short, hard casts)
    const apex = 1.2 + (f.power ?? 0.5) * 2.6;
    f.g = Math.min(30, Math.max(GRAVITY, (8 * apex) / (f.T * f.T)));
    f.vy = (f.to.y - f.from.y + 0.5 * f.g * f.T * f.T) / f.T;
    f.c = 1.0 / f.T;        // line drag: it leaves fast and slows as line peels off the spool
    f.tau = 0;
    this.fp.copy(f.from);
  }

  _flyStep(t, dt) {
    const f = this._fly, fp = this.fp, fv = this.fv;
    f.tau = Math.min(f.T, f.tau + dt);
    if (f.T - f.tau < 1e-6) f.tau = f.T;   // (not a frame late over a rounding error)
    const tau = f.tau, den = 1 - Math.exp(-f.c * f.T);
    const s = (1 - Math.exp(-f.c * tau)) / den, ds = (f.c * Math.exp(-f.c * tau)) / den;
    fp.x = f.from.x + (f.to.x - f.from.x) * s;
    fp.z = f.from.z + (f.to.z - f.from.z) * s;
    fp.y = f.from.y + f.vy * tau - 0.5 * f.g * tau * tau;
    fv.set((f.to.x - f.from.x) * ds, f.vy - f.g * tau, (f.to.z - f.from.z) * ds);
    // the release's velocity off the arc, eased out well before the landing: tau (1 - u)^3 starts at that velocity
    // and is nothing, moving at nothing and no longer turning, at the landing (so it lands on the spot, on time,
    // on the plain arc)
    const u = tau / f.T, du = 1 - u;
    fp.addScaledVector(f.dv, tau * du * du * du);
    fv.addScaledVector(f.dv, du * du * (1 - 4 * u));
    if (tau >= f.T) {
      // splashdown: the float plunges, then bobs back up; it slides on a little and the line draws it back
      const speed = fv.length();
      this._heave.x = fp.y - surf(fp.x, fp.z, t);
      this._heave.v = Math.max(-2.2, fv.y * 0.12);
      fv.y = 0; fv.x *= 0.12; fv.z *= 0.12;
      this._mode = 'water';
      this.pulseRipple();
      this.splash?.landing(fp, speed);
    }
  }

  /** Before the cast: the float swings on a short line under the tip (a pendulum). */
  _dangle(dt, tip) {
    const fp = this.fp, fv = this.fv;
    fv.y -= GRAVITY * dt;
    fv.multiplyScalar(Math.exp(-dt * 0.8));
    fp.addScaledVector(fv, dt);
    _v.subVectors(fp, tip);
    const d = _v.length();
    if (d > DANGLE) {
      _v.divideScalar(d);
      fp.copy(tip).addScaledVector(_v, DANGLE);
      const out = fv.dot(_v);
      if (out > 0) fv.addScaledVector(_v, -out);
    }
  }

  /** Waiting, bite and fight: on the water, bobbing, dunked, dragged after the fish. */
  _onWater(t, dt, pos, dip, tip, rig, st) {
    const fp = this.fp, fv = this.fv, h = this._heave;
    // where it wants to be: the rules' spot, or in the fight just behind the fish on the line
    _w.copy(rig.fishPos && st === 'fight' ? rig.fishPos : pos);
    let w = 2.4;
    if (st === 'fight') {
      _v.set(tip.x - _w.x, 0, tip.z - _w.z);
      const l = _v.length();
      if (l > 1e-3) _w.addScaledVector(_v, Math.min(0.35, l * 0.5) / l);
      w = 4.5;
    }
    // critically damped pull toward it (the slide after landing runs out against it)
    fv.x += ((_w.x - fp.x) * w * w - 2 * w * fv.x) * dt;
    fv.z += ((_w.z - fp.z) * w * w - 2 * w * fv.z) * dt;
    fp.x += fv.x * dt; fp.z += fv.z * dt;
    // up and down: a soft spring round the surface, pulled under by dip and by a taut line
    const tension = rig.tension ?? 0;
    if (has(rig, 'nibble')) { h.v -= 0.9; this.splash?.dunk(fp, 0.3); }
    if (has(rig, 'bite')) { h.v -= 1.8; this.splash?.dunk(fp, 1); }
    if (has(rig, 'hook')) { h.v += 0.8; _v.set(tip.x - fp.x, 0, tip.z - fp.z).normalize(); fv.addScaledVector(_v, 1.6); }
    if (has(rig, 'headShake')) { this._shakeSign = -(this._shakeSign || 1); this._tiltZ.v += this._shakeSign * 5; h.v -= 0.4; }
    const want = -dip * 0.14 - (st === 'fight' ? tension * 0.05 : 0);
    springUnder(h, want, st === 'fight' ? 3 : 2.1, st === 'fight' ? 0.6 : 0.32, dt);
    const bob = Math.sin(t * 2.3) * 0.012 + Math.sin(t * 3.7 + 1) * 0.006;
    this.group.position.set(fp.x, surf(fp.x, fp.z, t) + h.x + bob, fp.z);
    // a float dragged through the water throws a fine spray
    const sp = Math.hypot(fv.x, fv.z);
    if (this.splash && st === 'fight') { _v.set(fv.x / (sp || 1), 0, fv.z / (sp || 1)); this.splash.cut(this.group.position, _v, sp, dt); }
  }

  /**
   * Winding in: the float glides over the water toward the angler, then swings up to the tip on a curve
   * (never straight up), arriving as the rules end the retrieve.
   */
  _retrieve(t, dt, tip) {
    const r = this._ret, S0 = r.start, fp = this.fp, gp = this.group.position;
    const k = Math.min(1, this._stT / r.T);
    // where it leaves the water: short of the tip, on the line toward the start
    _v.set(S0.x - tip.x, 0, S0.z - tip.z);
    const hd = _v.length() || 1;
    const back = Math.min(1.6, hd * 0.45);
    _w.set(tip.x + (_v.x / hd) * back, 0, tip.z + (_v.z / hd) * back);
    _w.y = Math.max(surf(_w.x, _w.z, t), heightAt(_w.x, _w.z) + 0.05);
    // the swing up: a curve from there to the tip, rising late (control point low, near under the tip)
    _c.set(tip.x + (_w.x - tip.x) * 0.35, _w.y + 0.08, tip.z + (_w.z - tip.z) * 0.35);
    const Lg = Math.hypot(_w.x - S0.x, _w.z - S0.z);
    const Lb = _w.distanceTo(_c) + _c.distanceTo(tip);
    const d = (Lg + Lb) * smooth(k);
    const px = fp.x, pz = fp.z;
    if (d < Lg) {
      const u = d / (Lg || 1);
      fp.set(S0.x + (_w.x - S0.x) * u, 0, S0.z + (_w.z - S0.z) * u);
      const y = Math.max(surf(fp.x, fp.z, t), heightAt(fp.x, fp.z) + 0.05);
      fp.y = y + Math.abs(Math.sin(d * 2.4)) * 0.07 * (1 - k);   // little skips over the swell
    } else {
      const u = Math.min(1, (d - Lg) / (Lb || 1)), a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u;
      fp.set(a * _w.x + b * _c.x + c * tip.x, a * _w.y + b * _c.y + c * tip.y, a * _w.z + b * _c.z + c * tip.z);
    }
    this.fv.set((fp.x - px) / Math.max(dt, 1e-4), 0, (fp.z - pz) / Math.max(dt, 1e-4));
    gp.copy(fp);
    if (this.splash && d < Lg) {
      const sp = Math.hypot(this.fv.x, this.fv.z);
      _v.set(this.fv.x / (sp || 1), 0, this.fv.z / (sp || 1));
      this.splash.cut(gp, _v, sp, dt);
    }
  }

  /** Lean: with the swell on the water, toward the rod as the line pulls, along the flight in the air. */
  _tilt(t, dt, tip, tension, ride, st) {
    const gp = this.group.position;
    waveSample(gp.x, gp.z, t, _ws);
    let tx = (-Math.atan(_ws.gz) * 0.9 + Math.sin(t * 1.7) * 0.04) * ride;
    let tz = (Math.atan(_ws.gx) * 0.9 + Math.sin(t * 1.3) * 0.05) * ride;
    const toX = tip.x - gp.x, toZ = tip.z - gp.z, toL = Math.hypot(toX, toZ) || 1;
    let pull = 0;
    if (st === 'fight') pull = Math.min(1.25, 0.2 + tension * 1.05);
    else if (st === 'bite') pull = 0.35;
    else if (st === 'retrieve') pull = 0.9 * ride + 0.5 * (1 - ride);
    else if (st === 'wait' || st === 'cast') pull = 0.15 * Math.min(1, tension * 2);
    if (st === 'lift' || st === 'present' || st === 'landed' || st === 'retrieve') pull = Math.max(pull, 0.5 * (1 - ride));
    tx += (toZ / toL) * pull; tz -= (toX / toL) * pull;
    if (this._mode === 'fly') {
      // nose first along the flight
      const v = this.fv, hv = Math.hypot(v.x, v.z) || 1;
      const a = Math.atan2(hv, -v.y) * 0.5;
      tx = (v.z / hv) * a; tz = -(v.x / hv) * a;
    }
    springUnder(this._tiltX, tx, 2.2, 0.55, dt);
    springUnder(this._tiltZ, tz, 2.2, 0.55, dt);
    this.float.rotation.set(this._tiltX.x, 0, this._tiltZ.x);
  }

  /** The line from the rod tip to the float: a rope that goes slack or pulls straight with the tension. */
  _updateLine(t, dt, a, b, tension, onWater) {
    const rope = this.rope;
    // a line that has just come into view starts straight from the tip to the float, not from wherever it was
    // left (or bunched up at the tip): nothing to unravel on its first frames
    if (!rope.ready) rope.reset(a, b);
    if (dt <= 0) return;
    this._lineT = t;
    const dist = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    // slack: extra line out, more the longer the cast; a pull takes it all up
    const taut = Math.min(1, Math.max(0, tension) / 0.7);
    this._slack += ((1 - taut) - this._slack) * Math.min(1, dt * (taut > this._slack ? 2 : 6));
    const wantExtra = onWater > 0.5 ? (0.25 + dist * 0.07) * this._slack : 0.02 + dist * 0.015;
    // the slack is fed out and taken up over a moment (no metres of line appearing in one frame)
    const de = wantExtra - this._extra;
    this._extra += Math.max(-dt * 4, Math.min(dt * 2.5, de));
    const want = dist + this._extra;
    // paying out (the float flying away) is instant; winding in is smooth
    rope.length = want > rope.length ? want : rope.length + (want - rope.length) * Math.min(1, dt * 5);
    const gust = 0.75 + 0.25 * Math.sin(t * 0.7) + 0.15 * Math.sin(t * 2.3);
    _wind.x = WIND.x * gust; _wind.z = WIND.z * gust;
    // a taut line in the fight cuts down into the water toward the fish instead of floating on it
    const fight = this._rigState === 'fight';
    rope.sink = fight ? taut : 0;
    rope.waterDrag = fight ? 0.5 : 0.35;
    rope.step(dt, a, b, _wind, (x, z) => WATER_LEVEL + waveAt(x, z, t) + 0.01, 10);
    // a loaded line runs straight: blend toward the chord with only a whisker of sag
    const P = rope.p, L = this.linePositions, n = LINE_POINTS;
    const straight = taut * taut * 0.95;
    const sag = (0.004 + 0.012 * (1 - taut)) * dist;
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1), o = i * 3;
      const cx = a.x + (b.x - a.x) * k, cy = a.y + (b.y - a.y) * k - Math.sin(k * Math.PI) * sag, cz = a.z + (b.z - a.z) * k;
      L[o] = P[o] + (cx - P[o]) * straight;
      L[o + 1] = P[o + 1] + (cy - P[o + 1]) * straight;
      L[o + 2] = P[o + 2] + (cz - P[o + 2]) * straight;
    }
    // the start always sits exactly on the tip it was given
    L[0] = a.x; L[1] = a.y; L[2] = a.z;
    this.line.geometry.attributes.position.needsUpdate = true;
    // where a taut line goes into the water (for wakes and spray)
    this.lineEntryActive = false;
    if (fight && taut > 0.25) {
      for (let i = 1; i < n; i++) {
        const o = i * 3, s = WATER_LEVEL + waveAt(L[o], L[o + 2], t);
        if (L[o + 1] <= s + 0.01) {
          const o0 = o - 3, y0 = L[o0 + 1] - s, y1 = L[o + 1] - s, u = y0 > y1 ? y0 / (y0 - y1) : 0;
          this.lineEntry.set(L[o0] + (L[o] - L[o0]) * u, s, L[o0 + 2] + (L[o + 2] - L[o0 + 2]) * u);
          this.lineEntryActive = true;
          break;
        }
      }
    }
    if (this.rod?.setLineDir) this.rod.setLineDir(rope.startDir(_sd, 3));
  }

  pulseRipple() { this._ripple = 1; }
}
