import * as THREE from 'three';
import { groundAt, isWalkable } from '../world/walk.js';
import { Rod } from '../fishing/Rod.js';
import { resolveLoadout } from '../data/gear.js';
import { Character } from './Character.js';
import { createRealAngler, CHOP_HIT } from './RealAngler.js';
import { createAxe } from './Axe.js';

const _force = new THREE.Vector3(), _dir = new THREE.Vector3(), _tipW = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _hr = new THREE.Vector3(), _hl = new THREE.Vector3(), _hd = new THREE.Vector3(), _ht = new THREE.Vector3();

const WALK = 4, RUN = 8;
/** Longest single collision step (m): longer moves in one frame are split into sub-steps. */
const MAX_STEP = 0.12;

/** The on-foot character: a simple body, walks on the terrain, wades in shallows. */
export class Player {
  constructor(gear = resolveLoadout()) {
    this.object = new THREE.Group();
    // the photoreal angler (RealAngler.js) when it loaded, else the simple one; both offer
    // root / seated / animate / reach / setBodyVisible. 'game' keeps Character.js's +x "right" hand.
    const real = createRealAngler({ hands: 'game' });
    this.real = !!real;
    this.character = real || new Character();
    this.object.add(this.character.root);
    // Physics rod held at the hand (see Rod.js). rodTip is where the line starts.
    this.rod = new Rod(gear);
    this.rodPivot = this.rod.group;
    this.rodPivot.position.set(0.3, 1.05, 0.2);
    this.rodTip = this.rod.tip;
    this._pitch = -0.6; this._swing = 0;
    this._pitchVel = 0; this._swingVel = 0;
    this.rodPivot.rotation.set(this._pitch, 0, 0);

    this.object.add(this.rodPivot);
    this.speed = 0;
    this.rodOut = true;          // Q puts the rod away (slung across the back)
    this.fishingActive = false;  // set each frame: casting / waiting / fighting -> both hands on the rod
    this._stow = 0;              // 0 rod in hand .. 1 slung on the back (animated)
    this._active = 0;            // 0 relaxed carry .. 1 rod held out in front (animated)

    // the hatchet: swung from the right shoulder (an arm-length pivot), only seen while chopping
    this.axePivot = new THREE.Group(); this.axePivot.position.set(0.2, 1.36, 0.05);
    this.axe = createAxe(); this.axe.position.set(0, 0, 0.4); this.axe.rotation.x = Math.PI / 2; // handle along the arm, edge leading
    this.axePivot.add(this.axe); this.axePivot.visible = false;
    this.object.add(this.axePivot);
    if (this.real) { // the photoreal angler swings the hatchet itself (its 'chop' clip): it sits in the fist
      this.axeHeld = createAxe();
      this.character.bones.RightHandGrip.add(this.axeHeld);
      orientInFist(this.axeHeld, this.character.bones, 'Right');
      // the wrist's hinge in hand space: the hatchet's own x axis (across the swing)
      const grip = this.character.bones.RightHandGrip;
      this._axeAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(this.axeHeld.quaternion).applyQuaternion(grip.quaternion).normalize();
      this._axeWrist = 0;
      this.axeHeld.visible = false;
    }
    this.tiller = null;        // world point of the tiller grip while steering (BoatMode), or null
    this._axeT = -1;           // seconds into a swing, or -1
    this._onAxeHit = null;

    this.object.position.set(0, 0, 14); // start somewhere on the south side, resolved in ShoreMode
    this.heading = 0;
    this.eyeHeight = 1.58;
    this._fp = false;          // first person (setFirstPerson)
    this._fpK = 0;             // 0 third person .. 1 first person rod hold (animated)
    this._eyeL = null;         // first-person eye, eased, in the angler's frame
  }

  /**
   * pitch: <0 raises the rod. swing: turns it sideways (+ = angler's left).
   * load: how hard the line pulls (0 slack .. ~1.3 straining).
   * target: world point the line runs to (bobber/fish), or null when no line is out.
   */
  setRodOut(v) { this.rodOut = v; }

  /** Chop: sling the rod, swing the hatchet; onHit runs as the blade strikes. False if mid-swing. */
  swingAxe(onHit) {
    if (this._axeT >= 0) return false;
    this._axeT = 0; this._onAxeHit = onHit;
    if (this.real) { this.character.play('chop'); this.axeHeld.visible = true; }
    else this.axePivot.visible = true;
    return true;
  }

  get chopping() { return this._axeT >= 0; }

  /** Wind up over the shoulder, strike down and forward, then lower it. */
  _updateAxe(dt) {
    if (this._axeT < 0) return;
    const UP = 0.32, HIT = CHOP_HIT, END = 0.8;
    const t = (this._axeT += dt);
    const ease = (x) => x * x * (3 - 2 * x);
    let a;
    if (t < UP) a = -0.4 + (-2.35 + 0.4) * ease(t / UP);             // raise behind the shoulder
    else if (t < HIT) a = -2.35 + (0.45 + 2.35) * ((t - UP) / (HIT - UP)) ** 1.6; // fast strike
    else a = 0.45 + (-0.2 - 0.45) * ease(Math.min(1, (t - HIT) / (END - HIT))); // recover
    if (t >= HIT && this._onAxeHit) { const f = this._onAxeHit; this._onAxeHit = null; f(); }
    this.axePivot.rotation.set(a, -0.18, 0);
    if (this.axeHeld) {
      // the wrist: cocked back on the wind-up, snapping through so the blade leads into the strike
      const w = t < UP ? 0.15 : t < HIT ? 0.15 + 1.05 * ((t - UP) / (HIT - UP)) : 1.2 - 0.6 * ease(Math.min(1, (t - HIT) / (END - HIT)));
      this._axeWrist = w;
    }
    if (t >= END) { this._axeT = -1; this.axePivot.visible = false; if (this.axeHeld) this.axeHeld.visible = false; }
  }

  setRodPose(pitch, load, dt, swing = 0, target = null) {
    if (dt <= 0) return;
    // blend between: relaxed carry (one hand), held out in front (fishing), and slung on the back
    this._stow += ((this.rodOut && this._axeT < 0 ? 0 : 1) - this._stow) * Math.min(1, dt * 6);
    this._updateAxe(dt);
    this._active += ((this.fishingActive ? 1 : 0) - this._active) * Math.min(1, dt * 5);
    const st = this._stow * this._stow * (3 - 2 * this._stow), ac = this._active;
    // first person: the rod comes up and out in front of the chest, where the eyes see the hands and the reel
    this._fpK += ((this._fp ? 1 : 0) - this._fpK) * Math.min(1, dt * 6);
    const fk = this._fpK * this._fpK * (3 - 2 * this._fpK);
    // fishing: in front of the belly, low, so the other hand reaches the rear grip and the reel knob
    const rl = Math.min(1, (this.rod.reelSpin || 0) * 4) * ac;   // cranking: the reel comes over toward the other hand
    const px = 0.28 + (0.05 - 0.28) * ac - 0.05 * rl + fk * (FP_ROD.x - 0.02 * ac);
    const py = 1.0 + fk * (FP_ROD.y + FP_ROD.yFish * ac);
    const pz = 0.2 + (0.25 - 0.2) * ac - 0.03 * rl + fk * (FP_ROD.z + FP_ROD.zFish * ac);
    this.rodPivot.position.set(px + (0.16 - px) * st, py + (0.98 - py) * st, pz + (-0.21 - pz) * st);
    pitch = pitch + (-1.92 - pitch) * st;   // past vertical: leaning back over the shoulder
    swing = swing + (0.62 - swing) * st;    // diagonal across the back
    if (st > 0.02) { load *= 1 - st; target = st > 0.5 ? null : target; }
    // hands move the butt smoothly; track their angular acceleration for inertia
    const k = 1 - Math.exp(-dt * 14);
    const prevPV = this._pitchVel, prevSV = this._swingVel;
    const dp = (pitch - this._pitch) * k, dsw = (swing - this._swing) * (1 - Math.exp(-dt * 6));
    this._pitch += dp; this._swing += dsw;
    this._pitchVel = dp / dt; this._swingVel = dsw / dt;
    const pitchAcc = (this._pitchVel - prevPV) / dt, swingAcc = (this._swingVel - prevSV) / dt;
    this.rodPivot.rotation.set(this._pitch, this._swing, 0);
    this.rodPivot.updateMatrixWorld(true);

    // world force on the tip: line pull toward the target + the blank's own weight
    _force.set(0, -0.05, 0);
    if (target && load > 0) {
      this.rodTip.getWorldPosition(_tipW);
      _dir.copy(target).sub(_tipW);
      if (_dir.lengthSq() > 1e-6) _force.addScaledVector(_dir.normalize(), load);
    }
    // into rod-local space
    this.rodPivot.getWorldQuaternion(_q).invert();
    _force.applyQuaternion(_q);
    // inertia: the tip lags behind fast hand movement, which makes the cast whip
    const clamp = (v) => Math.max(-1.2, Math.min(1.2, v));
    _force.y += clamp(pitchAcc * 0.0045);
    _force.x -= clamp(swingAcc * 0.0045);
    this.rod.update(dt, _force);
    this._holdRod();
  }

  /**
   * Hands: with the rod slung, both arms are free. Carrying it, the right hand holds the reel seat
   * and the left arm hangs. Fishing, the left hand holds the rear grip, or turns the handle when reeling.
   */
  _holdRod() {
    if (this.real) { this._holdRodReal(); return; }
    const rp = this.rodPivot;
    if (this._axeT >= 0) { // right hand on the hatchet's grip
      this.axePivot.updateMatrixWorld(true);
      _hr.set(0, 0, 0.4); this.axePivot.localToWorld(_hr); this.object.worldToLocal(_hr);
      this.character.reach({ right: _hr, left: null });
      return;
    }
    if (this._stow > 0.5) { this.character.reach({ right: null, left: null }); return; }
    _hr.set(0, -0.03, 0.03);                 // reel seat (rod space)
    rp.localToWorld(_hr); this.object.worldToLocal(_hr);
    if (this.rod.reelSpin > 0.05 && this.rod.handle) {
      const knob = this.rod.handle.children[this.rod.handle.children.length - 1];
      knob.getWorldPosition(_hl); this.object.worldToLocal(_hl);
    } else if (this._active > 0.5) {
      _hl.set(0, 0, -0.3);                   // rear grip
      rp.localToWorld(_hl); this.object.worldToLocal(_hl);
    } else {
      this.character.reach({ right: _hr, left: null });
      return;
    }
    this.character.reach({ right: _hr, left: _hl });
  }

  /**
   * The photoreal angler: the fist closes round the rod (the grip runs along the blank), the other
   * hand takes the rear grip or the reel handle when fishing, or the tiller while steering.
   * While chopping the clip moves both arms and the hatchet sits in the fist.
   */
  _holdRodReal() {
    const rp = this.rodPivot, c = this.character;
    let right = null, left = null, rightDir = null, leftDir = null;
    // what each fist closes round (handle radius, m); 0 = an empty, relaxed hand
    let gr = 0, gl = 0, pinch = false;
    if (this._axeT < 0 && this._stow <= 0.5) {
      right = _hr.set(0, 0, 0); rp.localToWorld(right); this.object.worldToLocal(right);   // fist round the reel seat
      rightDir = _hd.set(0, 0, 1).transformDirection(rp.matrixWorld).transformDirection(_m4.copy(this.object.matrixWorld).invert());
      gr = this.rod.seatRadius ?? 0.018;
      if (this.rod.reelSpin > 0.05 && this.rod.handle) {
        const knob = this.rod.handle.children[this.rod.handle.children.length - 1];
        left = knob.getWorldPosition(_hl); this.object.worldToLocal(left);
        leftDir = _hd2.set(1, 0, 0).transformDirection(knob.matrixWorld).transformDirection(_m4.copy(this.object.matrixWorld).invert());
        gl = KNOB_R; pinch = true;
      } else if (this._active > 0.5) {
        // the rear grip, or the fore grip above the reel when the rear is out of reach (rod swung back to cast)
        const rear = _hl.set(0, 0, -0.26); rp.localToWorld(rear);
        const fore = _hf.set(0, 0, 0.17); rp.localToWorld(fore);
        c.bones[c._side.left + 'Arm'].getWorldPosition(_hs);
        const dr = rear.distanceTo(_hs), df = fore.distanceTo(_hs);
        if (this._lowHand === 'fore' ? dr < df - 0.05 : df < dr - 0.05) this._lowHand = this._lowHand === 'fore' ? 'rear' : 'fore';
        const onFore = this._lowHand === 'fore';
        left = (onFore ? _hl.copy(fore) : rear); this.object.worldToLocal(left);
        leftDir = rightDir;
        gl = onFore ? (this.rod.seatRadius ?? 0.018) + 0.001 : this.rod.rearRadius ?? 0.024;
      }
    }
    if (!left && this.tiller && this._axeT < 0) {
      left = this.object.worldToLocal(_ht.copy(this.tiller));
      if (this.tillerDir) leftDir = _hd2.copy(this.tillerDir).transformDirection(_m4.copy(this.object.matrixWorld).invert());
      gl = TILLER_R;
    }
    if (this._axeT >= 0) { gr = 0; gl = 0; }
    c.grip('right', gr);
    c.grip('left', gl, pinch);   // the reel knob: thumb, index and middle round it, the other two loose
    if (this.axeHeld?.visible) {
      c.grip('Right', AXE_R);                            // the hatchet is in the person's own right fist
      // the wrist cocks and snaps (the hand turns, the hatchet stays square in the fist)
      c.turnWrist('Right', this._axeAxis, this._axeWrist);
    }
    c.reach({ right, left, rightDir, leftDir });
  }

  /** Seated at the stern with a free hand on the tiller (the photoreal angler; ignored by the simple one). */
  setSteering(v) { this.character.steering = v; if (!v) this.tiller = null; }

  /** Sitting (in the boat): legs fold forward; the model is lowered by the caller. */
  setSeated(v) { this.character.seated = v; }

  /** In first person the head is left out of the view (RealAngler) and the rod is held up in view. */
  setFirstPerson(fp) {
    if (fp !== this._fp) this._eyeL = null;
    this._fp = fp;
    this.character.setBodyVisible(!fp);
  }

  /** First person on foot with no line out and no swing under way: the body turns with the view. */
  _fpTurns() { return this._fp && !this.character.seated && !this.fishingActive && !this.chopping; }

  /**
   * First person (CameraRig calls it each frame): the eye position, in world space, into out. It sits at the
   * eyes, just in front of the head, and follows the head's motion eased (no bob jitter); it is worked out in
   * the angler's own frame, so walking, the boat's rocking and turning carry it exactly. On foot, with no line
   * out and no swing under way, the body turns to face where the camera looks.
   * yaw / pitch: the camera's (pitch > 0 looks down).
   */
  fpEye(out, yaw, pitch, dt) {
    const o = this.object, c = this.character;
    if (this._fpTurns()) {
      let d = yaw - this.heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.heading += d * (Math.abs(d) > 2.5 ? 1 : Math.min(1, dt * 20));
      o.rotation.y = this.heading;
    }
    // the head follows the view (seen in the shadow); seated or with a line out, within the neck's reach
    if (c.look) {
      _e.setFromQuaternion(o.quaternion, 'YXZ');
      const rel = Math.atan2(Math.sin(yaw - _e.y), Math.cos(yaw - _e.y));
      c.look(rel, pitch);
    }
    _qi.copy(o.quaternion).invert();
    // the head bone in the angler's frame (the simple angler: a fixed eye height)
    if (c.headWorld) {
      c.headWorld(_hw);   // brings the matrices up to date, the turn above included
      _hl2.copy(_hw).sub(o.position).applyQuaternion(_qi);
      c.fpClip(_hw.addScaledVector(_up, FP_EYE.clipUp), FP_EYE.clipR);   // the head as drawn: what the view leaves out
    } else _hl2.set(0, this.eyeHeight - FP_EYE.up, 0);
    if (!this._eyeL || !(dt > 0)) this._eyeL = _hl2.clone();
    else { // eased: the sideways sway a little, the up-and-down bob more
      const kx = 1 - Math.exp(-dt * 14), ky = 1 - Math.exp(-dt * 7);
      this._eyeL.x += (_hl2.x - this._eyeL.x) * kx; this._eyeL.z += (_hl2.z - this._eyeL.z) * kx;
      this._eyeL.y += (_hl2.y - this._eyeL.y) * ky;
    }
    out.copy(this._eyeL);
    out.y += FP_EYE.up;
    out.applyQuaternion(o.quaternion).add(o.position);
    // in front of the head, toward where the camera looks; further when looking down (leaning over)
    const fwd = FP_EYE.fwd + FP_EYE.lean * Math.max(0, Math.sin(pitch));
    out.x += Math.sin(yaw) * fwd; out.z += Math.cos(yaw) * fwd;
    return out;
  }

  /** moveDir: world-space unit-ish vector (x,z). */
  update(dt, moveDir, running) {
    const speed = running ? RUN : WALK;
    const p = this.object.position;
    const px = p.x, pz = p.z;
    if (moveDir.lengthSq() > 0) {
      // a long frame's step is split so it can't pass through a thin wall (the cottage's is 0.25 m)
      const len = Math.hypot(moveDir.x, moveDir.z) * speed * dt;
      const n = Math.max(1, Math.ceil(len / MAX_STEP));
      const sx = moveDir.x * speed * dt / n, sz = moveDir.z * speed * dt / n;
      for (let i = 0; i < n; i++) {
        const nx = p.x + sx, nz = p.z + sz;
        // slide along the shoreline instead of stopping dead
        if (isWalkable(nx, nz)) { p.x = nx; p.z = nz; }
        else if (isWalkable(nx, p.z)) p.x = nx;
        else if (isWalkable(p.x, nz)) p.z = nz;
        else break;
      }

      if (!this._fpTurns()) { // first person: the body faces the view instead (fpEye)
        const target = Math.atan2(moveDir.x, moveDir.z);
        let diff = target - this.heading;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        this.heading += diff * Math.min(1, dt * 12);
        this.object.rotation.y = this.heading;
      }
    }
    // jumping: a simple hop under gravity, on top of whatever ground is below
    if (this._jumpY > 0 || this._vy > 0) {
      this._vy -= 13 * dt;
      this._jumpY = Math.max(0, this._jumpY + this._vy * dt);
      if (this._jumpY === 0) { this._vy = 0; this.onLand?.(); }
    }
    p.y = groundAt(p.x, p.z) + (this._jumpY || 0); // terrain (wading in the shallows) or the dock deck
    this.speed = dt > 0 ? Math.hypot(p.x - px, p.z - pz) / dt : 0;
    this.character.animate(dt, this.speed);
  }

  /** Hop! Only from the ground. Returns true if it jumped. */
  jump() {
    if (this._jumpY > 0 || this._vy > 0) return false;
    this._vy = 4.6; this._jumpY = 0.0001;
    return true;
  }

  get airborne() { return (this._jumpY || 0) > 0; }

  /** Animate without walking (e.g. seated in the boat). */
  idle(dt) { this.speed = 0; this.character.animate(dt, 0); }
}

const _m4 = new THREE.Matrix4(), _hd2 = new THREE.Vector3(), _hf = new THREE.Vector3(), _hs = new THREE.Vector3();
const _e = new THREE.Euler(), _qi = new THREE.Quaternion(), _hw = new THREE.Vector3(), _hl2 = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
/**
 * First-person eye (m): up from the head bone (it sits at the base of the skull) to the eyes, forward of it toward
 * the view, extra forward per unit of looking down; the left-out sphere round the head: its centre above the
 * head bone and its radius.
 */
const FP_EYE = { up: 0.11, fwd: 0.1, lean: 0.14, clipUp: 0.06, clipR: 0.14 };
/** First person: how far the rod's hold moves (angler space, m): carrying, plus extra while fishing. */
const FP_ROD = { x: 0.0, y: 0.14, yFish: 0.22, z: 0.12, zFish: 0.2 };
/** Handle radii the fists close round (m): reel knob, tiller twist grip, hatchet handle. */
const KNOB_R = 0.012, TILLER_R = 0.022, AXE_R = 0.016;
const AXE_BOW = 0.009;

/** Hatchet in the fist: handle along the grip (head on the thumb side), edge toward the knuckles. */
function orientInFist(axe, bones, side) {
  const grip = bones[`${side}HandGrip`], hand = bones[`${side}Hand`], mid = bones[`${side}HandMiddle1`];
  grip.updateWorldMatrix(true, false);
  const inv = new THREE.Matrix4().copy(grip.matrixWorld).invert();
  const a = hand.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
  const b = (mid || hand).getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
  const y = new THREE.Vector3(0, 1, 0);
  const z = b.sub(a); z.addScaledVector(y, -z.dot(y));
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1);
  z.normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  axe.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const gs = grip.getWorldScale(new THREE.Vector3()).x;
  axe.scale.setScalar(1 / gs);
  // the handle bows toward the edge: at the grip its middle is 9 mm forward of the model's origin, so shift
  // it back onto the fist's axis
  axe.position.set(0, 0, axe.isMesh ? -AXE_BOW : 0).applyQuaternion(axe.quaternion).divideScalar(gs);
}
