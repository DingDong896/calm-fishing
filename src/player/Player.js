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
      this._axeEdge = new THREE.Vector3(0, 0, 1).applyQuaternion(this.axeHeld.quaternion);   // the blade's edge, in the fist's frame
      this.axeHeld.visible = false;
    }
    this.tiller = null;        // world point of the tiller grip while steering (BoatMode), or null
    this._axeT = -1;           // seconds into a swing, or -1
    this._onAxeHit = null;
    this.fpNod = 0;            // first person: extra look-down (rad) while chopping, the eyes following the blade

    this.object.position.set(0, 0, 14); // start somewhere on the south side, resolved in ShoreMode
    this.heading = 0;
    this.eyeHeight = 1.58;
    this._fp = false;          // first person (setFirstPerson)
    this._fpK = 0;             // 0 third person .. 1 first person rod hold (animated)
    this._eyeL = null;         // first-person eye, eased, in the angler's frame
    this._outerRod = new THREE.Vector3();   // first person: the rod's hold minus the one the shadow shows (angler space)
  }

  /**
   * pitch: <0 raises the rod. swing: turns it sideways (+ = angler's left).
   * load: how hard the line pulls (0 slack .. ~1.3 straining).
   * target: world point the line runs to (bobber/fish), or null when no line is out.
   */
  setRodOut(v) { this.rodOut = v; }

  /**
   * Chop: sling the rod, swing the hatchet; onHit runs as the blade strikes. False if mid-swing.
   * tree: { x, z, r } (world, m), the trunk being chopped: in first person the blade lands on its bark.
   */
  swingAxe(onHit, tree = null) {
    if (this._axeT >= 0) return false;
    this._axeT = 0; this._onAxeHit = onHit; this._axeTree = tree; this._fpHit = this._fp0 = null;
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
    // first person: the eyes follow the blade, a slight lift on the wind-up, a dip into the strike
    const nod = t < UP ? -FP_CHOP.lift * ease(t / UP) : t < HIT ? -FP_CHOP.lift + (FP_CHOP.nod + FP_CHOP.lift) * ((t - UP) / (HIT - UP))
      : FP_CHOP.nod * (1 - ease(Math.min(1, (t - HIT) / (END - HIT))));
    this.fpNod = this._fpK * nod;
    if (t >= END) { this._axeT = -1; this.fpNod = 0; this.axePivot.visible = false; if (this.axeHeld) this.axeHeld.visible = false; }
  }

  /**
   * First person chop (the photoreal angler): the clip swings the hatchet over and behind the head, out of the
   * eyes' view, so here the hand is led on a path of its own: from where it was, up beside the right of the face on the wind-up,
   * then across and down so the blade bites the trunk ahead at the hit, held there a moment and eased back
   * into the clip. Blended by how far first person is in (fk), so third person keeps the clip as it is.
   * Returns the reach target for the axe hand ({ at, dir, face } in the angler's frame), or null.
   */
  _fpChopPose(fk) {
    const t = this._axeT, UP = 0.32, HIT = CHOP_HIT, HOLD = HIT + FP_CHOP.hold, END = 0.8;
    const ease = (x) => x * x * (3 - 2 * x);
    const grip = this.character.bones.RightHandGrip, o = this.object;
    grip.updateWorldMatrix(true, false);
    _inv.copy(o.matrixWorld).invert();
    // the clip's own hand: where it is, the way the handle runs and the way the edge faces
    const clipAt = _ca.setFromMatrixPosition(grip.matrixWorld).applyMatrix4(_inv);
    const clipDir = _cd.set(0, 1, 0).transformDirection(grip.matrixWorld).transformDirection(_inv);
    const clipEdge = _ce.copy(this._axeEdge).transformDirection(grip.matrixWorld).transformDirection(_inv);
    if (!this._fpHit) { // where the blade lands: on the bark straight ahead, at the height the eyes look at
      let d = FP_CHOP.reach[1];
      if (this._axeTree) {
        _ht.set(this._axeTree.x, o.position.y, this._axeTree.z).applyMatrix4(_inv);
        d = Math.hypot(_ht.x, _ht.z) - (this._axeTree.r || 0);
      }
      d = THREE.MathUtils.clamp(d, FP_CHOP.reach[0], FP_CHOP.reach[1]);
      const look = THREE.MathUtils.clamp(this._fpPitch || 0, -0.3, 0.9) + FP_CHOP.below;
      const y = THREE.MathUtils.clamp(FP_CHOP.eye - d * Math.tan(look), FP_CHOP.low, FP_CHOP.high);
      this._fpHit = new THREE.Vector3(0, y, d);
    }
    const D2 = _d2.fromArray(FP_CHOP.hitDir).normalize();
    const H2 = _h2.copy(this._fpHit).addScaledVector(D2, -FP_CHOP.head);
    const H1 = _h1.fromArray(FP_CHOP.up.at), D1 = _d1.fromArray(FP_CHOP.up.dir).normalize();
    const E1 = _e1.fromArray(FP_CHOP.up.edge).normalize(), E2 = _e2.fromArray(FP_CHOP.hitEdge).normalize();
    // the hand as the swing began: the wind-up rises from there on its own path (the clip's goes behind the head)
    if (!this._fp0) this._fp0 = { at: clipAt.clone(), dir: clipDir.clone(), edge: clipEdge.clone() };
    let k;  // 0 = the clip's hand .. 1 = the path below
    if (t < UP) { // up beside the right of the face
      const e = ease(t / UP);
      k = 1;
      _fa.lerpVectors(this._fp0.at, H1, e); _fd.lerpVectors(this._fp0.dir, D1, e); _fe.lerpVectors(this._fp0.edge, E1, e);
    } else if (t < HIT) { // the strike: fast, swinging out and round
      const s = ((t - UP) / (HIT - UP)) ** 1.6;
      k = 1;
      _fa.lerpVectors(H1, H2, s);
      _fa.y += 4 * s * (1 - s) * FP_CHOP.arc[0]; _fa.z += 4 * s * (1 - s) * FP_CHOP.arc[1];
      _fd.lerpVectors(D1, D2, s); _fe.lerpVectors(E1, E2, s);
    } else { // in the bark a moment, a small recoil, then back into the clip
      const r = Math.min(1, (t - HIT) / 0.08);
      k = t < HOLD ? 1 : 1 - ease(Math.min(1, (t - HOLD) / (END - HOLD)));
      _fa.copy(H2); _fa.z -= FP_CHOP.recoil * Math.sin(Math.PI * r);
      _fd.copy(D2); _fe.copy(E2);
    }
    k *= fk;
    if (k <= 0.001) return null;
    return {
      at: _fa.lerp(clipAt, 1 - k),
      dir: _fd.normalize().lerp(clipDir, 1 - k).normalize(),
      face: { local: this._axeEdge, dir: _fe.normalize().lerp(clipEdge, 1 - k).normalize() },
    };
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
    const ox = fk * (FP_ROD.x - 0.02 * ac), oy = fk * (FP_ROD.y + FP_ROD.yFish * ac), oz = fk * (FP_ROD.z + FP_ROD.zFish * ac);
    const px = 0.28 + (0.05 - 0.28) * ac - 0.05 * rl + ox;
    const py = 1.0 + oy;
    const pz = 0.2 + (0.25 - 0.2) * ac - 0.03 * rl + oz;
    this.rodPivot.position.set(px + (0.16 - px) * st, py + (0.98 - py) * st, pz + (-0.21 - pz) * st);
    this._outerRod.set(ox, oy, oz).multiplyScalar(1 - st);   // the first-person lift, as much as the sling leaves of it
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
    this._outerHold();
    this._holdRod();
  }

  /**
   * First person: the hold the shadow and the water's reflection show. The eye's own view holds the rod higher
   * and further out (FP_ROD) so the hands and reel are in view; seen from outside that looks odd, so the world
   * sees the ordinary third-person hold: the arms are posed on the rod moved back by _outerRod, the angler keeps
   * that pose for its shadow and mirror image (captureOuterPose), and everything is put back for the eye's pose
   * that follows. The rod's own meshes take the same offset while drawn into the shadow and the mirror
   * (_rodOuter). This is the one seam for a later rework of the hold: leave it out and one pose shows everywhere.
   */
  _outerHold() {
    if (!OUTER_HOLD || !this.real || this._fpK < 0.001 || this._axeT >= 0 || this._stow > 0.98) return;
    const c = this.character, rp = this.rodPivot;
    if (!this._armSave) {
      this._armSave = ['Left', 'Right'].flatMap((s) => ['Arm', 'ForeArm', 'Hand'].map((n) => ({ b: c.bones[s + n], q: new THREE.Quaternion() })));
      this._rodOuter = rodOuterHooks(this);
    }
    for (const a of this._armSave) a.q.copy(a.b.quaternion);
    const low = this._lowHand;
    rp.traverse((o) => { if ((o.isMesh || o.isLine) && o.onBeforeShadow !== this._rodOuter.onBeforeShadow) Object.assign(o, this._rodOuter); });
    rp.position.sub(this._outerRod); rp.updateMatrixWorld(true);
    this._holdRodReal();
    c.captureOuterPose();
    rp.position.add(this._outerRod); rp.updateMatrixWorld(true);
    this._lowHand = low;
    for (const a of this._armSave) a.b.quaternion.copy(a.q);   // the eye's pose starts from the clip's arms again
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
      const fp = this._fpK > 0.001 ? this._fpChopPose(this._fpK) : null;
      if (fp) {   // first person: the hatchet hand on its own path, in view (the clip's hand is its 'right' or 'left')
        const k = c._side.right === 'Right' ? 'right' : 'left';
        c.reach({ [k]: fp.at, [`${k}Dir`]: fp.dir, [`${k}Face`]: fp.face });
        return;
      }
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
    this._fpPitch = pitch;
    if (this._fpTurns()) {
      let d = yaw - this.heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      // eased, but never more than FP_LAG behind, so a fast mouse turn doesn't leave the body (and its
      // shadow, arms and feet) facing the old way
      d -= d * (Math.abs(d) > 2.5 ? 1 : Math.min(1, dt * 24));
      d = THREE.MathUtils.clamp(d, -FP_LAG, FP_LAG);
      this.heading = yaw - d;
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

const _inv = new THREE.Matrix4(), _ca = new THREE.Vector3(), _cd = new THREE.Vector3(), _ce = new THREE.Vector3();
const _h1 = new THREE.Vector3(), _h2 = new THREE.Vector3(), _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3(), _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3();
const _fa = new THREE.Vector3(), _fd = new THREE.Vector3(), _fe = new THREE.Vector3();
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
/** First person: the shadow and the water's reflection show the third-person hold, not the raised one (Player._outerHold). */
const OUTER_HOLD = true;
/** First person: the most the body's facing trails a mouse turn (rad). */
const FP_LAG = 0.3;
/**
 * First-person chop (angler space: +z ahead, -x the right hand's side; m and rad). up: the hand at the top of the
 * wind-up, the way the handle runs from it and the way the edge faces. hitDir / hitEdge: the same as the blade
 * lands. head: grip to the blade along the handle. reach: nearest / furthest the blade lands ahead; eye, below,
 * low, high: it lands where the eyes look (eye height, this far below the view, kept between low and high).
 * arc: the strike's swing out (up, ahead) at its middle; hold: seconds in the bark; recoil: the bounce back.
 * lift / nod: the view's lift on the wind-up and dip at the hit (rad).
 */
const FP_CHOP = {
  up: { at: [-0.3, 1.36, 0.56], dir: [-0.25, 0.8, -0.35], edge: [0.15, 0.3, 1] },
  hitDir: [0.8, 0.12, 0.58], hitEdge: [-0.55, -0.2, 0.8], head: 0.36,
  reach: [0.55, 0.92], eye: 1.59, below: 0.2, low: 0.8, high: 1.4,
  arc: [0.06, 0.1], hold: 0.08, recoil: 0.03, lift: 0.03, nod: 0.14,
};
/** Handle radii the fists close round (m): reel knob, tiller twist grip, hatchet handle. */
const KNOB_R = 0.012, TILLER_R = 0.022, AXE_R = 0.016;
const AXE_BOW = 0.009;

/**
 * Draw hooks for the rod's meshes (Player._outerHold): drawn into the shadow map, or into any view but the eye's
 * own (the water's mirror), the mesh is moved back by the player's _outerRod for that one draw.
 */
function rodOuterHooks(player) {
  const shift = (o, s) => {
    _rs.copy(player._outerRod).applyMatrix3(_m3.setFromMatrix4(player.object.matrixWorld)).multiplyScalar(s);
    const e = o.matrixWorld.elements;
    e[12] += _rs.x; e[13] += _rs.y; e[14] += _rs.z;
  };
  const on = () => player.character.outerPose;
  return {
    onBeforeShadow(r, o, camera, shadowCamera) {
      if (!on()) return;
      shift(this, -1); this._outerShift = true;
      this.modelViewMatrix.multiplyMatrices(shadowCamera.matrixWorldInverse, this.matrixWorld);   // already worked out
    },
    onAfterShadow() { if (this._outerShift) { shift(this, 1); this._outerShift = false; } },
    onBeforeRender(r, scene, camera) {
      if (!on() || player.character.isEyeView(camera)) return;
      shift(this, -1); this._outerShift = true;
    },
    onAfterRender() { if (this._outerShift) { shift(this, 1); this._outerShift = false; } },
  };
}
const _rs = new THREE.Vector3(), _m3 = new THREE.Matrix3();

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
