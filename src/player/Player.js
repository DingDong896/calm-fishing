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

    // hands (see setRodPose): each moves between its grips on short arcs (HandBlend), all in angler space
    this.rig = null;                        // the FishRig given to setRodPose, or null (the older call)
    this._handR = new HandBlend();          // rod hand: 'rod' | 'free'
    this._handL = new HandBlend();          // other hand: 'knob' | 'rear' | 'fore' | 'tiller' | 'fish' | 'free'
    this._lowHand = 'rear';
    this._clock = 0;
    const v = () => new THREE.Vector3();
    this._seat = v(); this._seatV = v(); this._seatO = v(); this._seatOV = v(); this._seatSeen = this._seatOSeen = false;
    this._swivelTurn = SWIVEL_TURN.free;   // the rod elbow's most turn (rad/s, _rodHandReal)
    this._seatS = v(); this._seatOS = v();  // the holds on their springs (in reach and clear of the body: _solveHold)
    this._handOff = v();                    // the fist's hold minus the wanted one (eases out as the rod is slung)
    this._clipR = v(); this._clipRd = v(); this._clipL = v(); this._clipLd = v();
    this._clipRf = v(); this._clipLf = v();  // the clip's fists: where their thumb sides face
    this._clipRm = v(); this._clipRmSeen = false;   // the clip's rod hand, eased (the carried rod's sway is about it)
    this._sway = v();                       // the carry's sway (angler space, m)
    this._activeV = 0;                      // _active's rate (a spring: the rod comes up and goes down smoothly)
    this._seatK = 0;                        // 0 standing .. 1 seated (eased): the carry hold
    this._shR = v(); this._shL = v(); this._gripR = v(); this._gripL = v();
    this._tillerL = v(); this._tillerLd = new THREE.Vector3(0, 0, 1);
    this._rf = { top: v(), axis: v(), fore: null };   // the rod fist's frame this frame (_rodFrame)
    this._knobSt = {}; this._knobArm = null;           // the knob hand's arm (RealAngler.knobReach), kept between frames
    this._letGo = {};                                  // per hand: the arm's last posed turn, easing into the clip's (letGo)
    this._armClip = []; this._armEye = []; this._outerOn = false;
    /**
     * The fish-in-hand anchor, on the off hand's palm (see _placeFishHand): the landed fish goes here while it is
     * held up ('present'). +z the fish's head way, +y its back, the hold point at the origin.
     */
    this.fishHand = new THREE.Object3D();
    this.fishHand.name = 'fishHand';
    if (this.real) this.character.socket('left').add(this.fishHand);
    else { this.fishHand.position.fromArray(FISH_TP.at); this.object.add(this.fishHand); }
  }

  /** Rod in hand (true) or slung across the back (false). */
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

  /**
   * Pose the rod and the hands for this frame. Either setRodPose(rig, dt) with the FishRig snapshot
   * (src/fishing/FishRig.js; the rod's pitch / swing come from rig.pitch / rig.swing, or rodPitch / rodSwing,
   * when the rig carries them), or the older setRodPose(pitch, load, dt, swing, target).
   * pitch: <0 raises the rod. swing: turns it sideways (+ = angler's left). load: how hard the line pulls
   * (0 slack .. ~1.3 straining). target: world point the line runs to (bobber/fish), or null.
   * Order: the body's own fishing layers (RealAngler.fishing) first, then the rod hand reaches for its hold and
   * the rod is put in that fist (the rod follows the hand), then the rod bends, then the other hand takes its grip.
   */
  setRodPose(a, b, c, d, e) {
    let rig = null, pitch, load, dt, swing, target;
    if (a !== null && typeof a === 'object') {
      rig = a;
      dt = typeof b === 'number' ? b : rig.dt;
      pitch = rig.pitch ?? rig.rodPitch ?? -0.6;
      swing = rig.swing ?? rig.rodSwing ?? 0;
      load = rig.load ?? 0;
      target = rig.target !== undefined ? rig.target : rig.rodTarget !== undefined ? rig.rodTarget
        : NO_LINE.has(rig.state) ? null : rig.fishPos || rig.bobberPos || null;
    } else { pitch = a; load = b; dt = c; swing = d ?? 0; target = e ?? null; }
    if (!(dt > 0)) return;
    this.rig = rig;
    this._clock += dt;
    // the body's layers (cast and reel clips, lean, breathing) go first: the arms are solved on top of them
    // (every frame: with no rig they ease out)
    this.character.fishing?.(rig && rig.state !== 'idle' ? rig : null, dt);
    // blend between: relaxed carry (one hand), held out in front (fishing), and slung on the back
    this._stow += ((this.rodOut && this._axeT < 0 ? 0 : 1) - this._stow) * Math.min(1, dt * 6);
    this._updateAxe(dt);
    const busy = this.fishingActive || (!!rig && ROD_UP.has(rig.state));
    // (a critically damped spring: the rod eases up into the fishing hold and back down to the carry, no sudden start)
    this._active = spring(this._active, this._activeV, busy ? 1 : 0, ACTIVE_W, dt); this._activeV = _sp.v;
    if (this._active < 0 || this._active > 1) { this._active = THREE.MathUtils.clamp(this._active, 0, 1); this._activeV = 0; }
    this._seatK += ((this.character.seated ? 1 : 0) - this._seatK) * Math.min(1, dt * 6);
    const st = this._stow * this._stow * (3 - 2 * this._stow), ac = this._active;
    // first person: the rod comes up and out in front of the chest, where the eyes see the hands and the reel
    this._fpK += ((this._fp ? 1 : 0) - this._fpK) * Math.min(1, dt * 6);
    const fk = this._fpK * this._fpK * (3 - 2 * this._fpK);
    // the crank turns with the line actually coming in (Rod turns the handle at reelSpin * 16 rad/s)
    const reelSpeed = rig ? Math.max(0, rig.reelSpeed || 0) : (this.rod.reelSpin || 0) * REEL_SPEED;
    if (rig) this.rod.reelSpin = (rig.crankRate ?? reelSpeed * (2 * Math.PI / LINE_PER_TURN)) / 16;
    // the hold: one key pose per state (KEY: the rod fist's place in front of the chest and the rod's tilt on top of the
    // rig's), eased on one spring as the state changes; the one-hand carry (CARRY) by how far the rod is down (1 - ac).
    // Walking or running, the carried fist follows a little of the clip's own arm swing (eased about its mean)
    const nc = 1 - ac, sk = this._seatK;
    const K = this._keyPose(rig, dt, ac);
    const cx = lerp(CARRY[0], CARRY_SEAT[0], sk), cy = lerp(CARRY[1], CARRY_SEAT[1], sk), cz = lerp(CARRY[2], CARRY_SEAT[2], sk);
    if (this.real && this._clipRmSeen) this._sway.copy(this._clipR).sub(this._clipRm).multiplyScalar(SWAY * (1 - sk)).clampLength(0, SWAY_MAX);
    const sw = this._sway;
    // seated, fishing: the fist higher and further out over the rod hand's thigh, where the butt lies clear of the lap
    const sf = sk * ac;
    // third person: the wind-up brings the rod hand up toward the rod shoulder, so the rod goes back over it (seen
    // from behind it leans out over the shoulder instead of standing straight up), and the whip brings it down again
    const cu = this._castUp() * (1 - fk), cp = this._castPush() * (1 - fk);
    // steering (A/D in the fight): the rod sweeps low and out to that side (STEER), the fist a little lower
    const sa = this._steerSweep(rig, dt) * ac, sw2 = smooth01(Math.abs(sa)), sDir = Math.sign(sa);
    _holdT.set(lerp(cx, K.x + SEAT_SHIFT[0] * sf, ac) + CAST_UP[0] * cu + CAST_PUSH[0] * cp + nc * sw.x + STEER.hold[sDir > 0 ? 0 : 1][0] * sw2,
      lerp(cy, K.y + SEAT_SHIFT[1] * sf, ac) + CAST_UP[1] * cu + CAST_PUSH[1] * cp + nc * sw.y + STEER.hold[sDir > 0 ? 0 : 1][1] * sw2,
      lerp(cz, K.z + SEAT_SHIFT[2] * sf, ac) + CAST_UP[2] * cu + CAST_PUSH[2] * cp + nc * sw.z + STEER.hold[sDir > 0 ? 0 : 1][2] * sw2);
    // the hold goes with the chest: its twist (the steering turn included) about the spine, and its lean back raising the
    // hands a little, so the arms keep their shape as the body moves
    const P = this.real ? this.character.pose : null;
    if (P && this._spineAt) {
      turnAbout(_holdT, this._spineAt, P.yaw * ac);
      _holdT.y += CHEST_LEAN[0] * P.pitch * ac; _holdT.z -= CHEST_LEAN[1] * P.pitch * ac;
    }
    // the rod's tilt: the key pose's on top of the rig's while fishing; the carry's while carrying (third person, standing)
    const ck = nc * (1 - fk) * (1 - sk);
    const seatK = sk * THREE.MathUtils.clamp(K.s / KEY.ready.s, 0, 1);
    pitch += (K.p + SEAT_PITCH * seatK) * ac * (1 - fk) + CARRY_PITCH * ck; swing += (K.s + SEAT_SWING * seatK) * ac * (1 - fk) + CARRY_SWING * ck;
    // the overhead cast: the rod right back over the rod shoulder in the wind-up, stopped out over the water (CAST_ROD)
    if (rig) { const cr = this._castRod(rig, pitch, swing, dt); pitch = cr[0]; swing = cr[1]; } else this._castLift = this._castHeld = 0;
    // first person: the eye's own hold, from the eye (FP_HOLD): low and to the rod hand's side, the rod rising from there
    // up and away toward the middle of the view; the shadow and the water's mirror keep the third-person hold
    if (fk > 0.001) {
      this._fpHold(_holdF, ac);
      _holdF.addScaledVector(_cfp.fromArray(CAST_FP_HOLD), this._castLift || 0);   // (the wind-up lifts the hands too)
      // (looking down at the water the rod comes down with the view, its tip out toward the water, so it never stands
      // up the middle of the view like a pole; the carried rod as well as the fishing hold, unless slung)
      const rl = smooth01(((this._fpPitch ?? 0.2) - FP_PITCH.lookFrom) / FP_PITCH.lookSpan), dn = FP_PITCH.down * rl;
      pitch += fk * (THREE.MathUtils.clamp(pitch, FP_PITCH.most + dn - CAST_ROD.fpUp * (this._castLift || 0), FP_PITCH.least + dn) - pitch);
      swing += fk * (FP_PITCH.swing + FP_PITCH.across * rl);
      const fh = STEER.fpHold[sDir > 0 ? 0 : 1];
      _holdF.x += fh[0] * sw2; _holdF.y += fh[1] * sw2; _holdF.z += fh[2] * sw2;
      _holdE.lerpVectors(_holdT, _holdF, fk);
    } else _holdE.copy(_holdT);
    // steering: the rod turned toward its sweep (STEER: so far up and out to that side, angler space), a little of the
    // rig's pump and wind kept on top
    const lw = smooth01(this._steerLow ?? 0) * ac;
    if (lw > 0.001) {
      const A = STEER.azim[sDir > 0 ? 0 : 1] * sDir * (1 - fk) + STEER.fpAzim[sDir > 0 ? 0 : 1] * sDir * fk;
      const E = lerp(STEER.elev, STEER.fpElev, fk) - STEER.pump * ((rig?.pitch ?? STEER.mean) - STEER.mean);
      pitch = lerp(pitch, -E, lw); swing = lerp(swing, A, sw2);   // (the rod's rotation order is YXZ: rise, then round)
    }
    _holdT.lerp(SLUNG, st); _holdE.lerp(SLUNG, st);
    this._outerRod.subVectors(_holdE, _holdT);  // the first-person lift (the photoreal fists measure it below)
    // the rod in front lies along the rod forearm: its tip turned in toward the other hand's side as far as it takes for
    // the butt to pass out beside the rod hand's hip instead of into the belly (third person, held up, not while
    // casting nor in a sweep, which keep their own way)
    const bk = this.real ? ac * (1 - fk) * (1 - sw2) * (1 - st) * (1 - (this._castHeld || 0)) : 0;
    if (bk > 0.001) swing += bk * this._buttSwing(pitch, swing, _holdT);
    // (and never through the head: turned round just far enough for the blank to pass the hood, any state)
    if (this.real && st < 0.5) swing += this._hoodSwing(pitch, swing, _holdE);
    pitch = pitch + (-1.92 - pitch) * st;   // past vertical: leaning back over the shoulder
    swing = swing + (0.62 - swing) * st;    // diagonal across the back
    if (st > 0.02) { load *= 1 - st; target = st > 0.5 ? null : target; }
    // the hands turn the butt on critically damped springs (a smooth start and stop); their angular
    // acceleration feeds the tip's inertia
    const prevPV = this._pitchVel, prevSV = this._swingVel;
    // (the rig's pose is already smoothed: only a light spring over it, so the cast's whip keeps its snap)
    this._pitch = spring(this._pitch, this._pitchVel, pitch, rig ? RIG_W : PITCH_W, dt); this._pitchVel = _sp.v;
    this._swing = spring(this._swing, this._swingVel, swing, rig ? RIG_W : SWING_W, dt); this._swingVel = _sp.v;
    const pitchAcc = (this._pitchVel - prevPV) / dt, swingAcc = (this._swingVel - prevSV) / dt;
    const rp = this.rodPivot;
    rp.rotation.set(this._pitch, this._swing, 0);
    if (this.real) this._rodHandReal(dt, st, fk);   // the fist reaches for the hold; the rod goes where the fist is
    else rp.position.copy(_holdE);
    rp.updateMatrixWorld(true);

    // world force on the tip: line pull toward the target + the blank's own weight (with a rig the rod adds
    // both itself: only the hands' inertia goes in)
    _force.set(0, rig ? 0 : -0.05, 0);
    if (!rig && target && load > 0) {
      this.rodTip.getWorldPosition(_tipW);
      _dir.copy(target).sub(_tipW);
      if (_dir.lengthSq() > 1e-6) _force.addScaledVector(_dir.normalize(), load);
    }
    // into rod-local space
    rp.getWorldQuaternion(_q).invert();
    _force.applyQuaternion(_q);
    // inertia: the tip lags behind fast hand movement, which makes the cast whip
    const clamp = (v) => Math.max(-1.2, Math.min(1.2, v));
    _force.y += clamp(pitchAcc * 0.0045);
    _force.x -= clamp(swingAcc * 0.0045);
    if (rig) {
      this.rod.update(dt, _force, rig);
      // the knob's angle is the line wound in (the rig's crankAngle); the rotor keeps turning with reelSpin
      if (rig.crankAngle !== undefined && this.rod.handle) this.rod.handle.rotation.x = -rig.crankAngle;
    } else this.rod.update(dt, _force);
    if (this.real) this._otherHandReal(dt, rig);
    else this._holdRod();
  }

  /**
   * The key pose for this frame (KEY, by the rig's state), eased on one spring: { x, y, z } the rod fist's hold (angler
   * space, standing, third person) and { p, s } the rod's extra pitch and swing (rad) on top of the rig's.
   */
  _keyPose(rig, dt, ac) {
    const s = rig?.state;
    const k = s === 'fight' ? KEY.fight : s === 'retrieve' ? KEY.retrieve : s === 'lift' ? KEY.lift
      : s === 'charge' || s === 'cast' || s === 'present' ? KEY.cast : KEY.ready;
    const S = this._key || (this._key = { x: k.at[0], y: k.at[1], z: k.at[2], p: k.p, s: k.s, v: [0, 0, 0, 0, 0] });
    // (the cast's own strokes are the rig's: no key spring in the way of the whip, only a quick one; the hook set's
    // lift goes straight into the fight's lower, wider hold, so the rod never stands up over the head on the way)
    const w = s === 'cast' || s === 'charge' || s === 'fight' ? KEY_W.cast : KEY_W.ease;
    const to = [k.at[0], k.at[1], k.at[2], k.p, k.s], f = ['x', 'y', 'z', 'p', 's'];
    for (let i = 0; i < 5; i++) { S[f[i]] = spring(S[f[i]], S.v[i], to[i], w, dt); S.v[i] = _sp.v; }
    return S;
  }

  /**
   * The turn (rad, <= 0: the tip toward the other hand's side) the rod needs on top of swing for its butt, from the fist
   * at hold (angler space) back to the end cap, to pass clear of the torso (BUTT_TORSO), up to BUTT_TORSO.most.
   */
  _buttSwing(pitch, swing, hold) {
    const T = BUTT_TORSO, e = _be, sp = this._spineAt;
    if (!sp) return 0;
    const inBody = (s) => {
      _bd.set(0, 0, 1).applyEuler(e.set(pitch, s, 0, this.rodPivot.rotation.order));
      for (const f of T.at) {
        _bq.copy(hold).addScaledVector(_bd, -f).sub(sp);
        if (_bq.y < T.bottom || _bq.y > T.top) continue;
        const nx = (_bq.x - T.x) / T.half, nz = (_bq.z - T.z) / (_bq.z > T.z ? T.front : T.back);
        if (nx * nx + nz * nz < 1) return true;
      }
      return false;
    };
    for (let k = 0; k <= T.most + 1e-6; k += 0.05) if (!inBody(swing - k)) return -k;
    return -T.most;
  }

  /**
   * The turn (rad) the rod needs on top of swing for the blank, from the fist at hold (angler space) out to HOOD.reach,
   * to pass clear of the hood (a ball HOOD.r round the head); 0 when it already does. The way round is the one it
   * took last time while it still clears within HOOD.most, else the nearer one, so it never flips from side to side.
   */
  _hoodSwing(pitch, swing, hold) {
    const H = HOOD, h = this._headAt;
    if (!h) return 0;
    const hits = (s) => {
      _bd.set(0, 0, 1).applyEuler(_be.set(pitch, s, 0, this.rodPivot.rotation.order));
      const t = Math.max(0, Math.min(H.reach, _bq.subVectors(h, hold).dot(_bd)));
      return _bq.copy(hold).addScaledVector(_bd, t).distanceToSquared(h) < H.r * H.r;
    };
    if (!hits(swing)) { this._hoodWay = 0; return 0; }
    const ways = this._hoodWay ? [this._hoodWay, -this._hoodWay] : [1, -1];
    let best = 0, way = 0;
    for (const w of ways) {
      for (let k = H.step; k <= H.most + 1e-6; k += H.step) {
        if (!hits(swing + w * k)) { if (!way || k < best - H.step * 2) { best = k; way = w; } break; }
      }
      if (way && way === this._hoodWay) break;
    }
    this._hoodWay = way;
    return way * best;
  }

  /**
   * How far the rod is swept out to the side by steering (A/D in the fight): -1 (right) .. 1 (left), from the rig's own
   * smoothed steer, eased on a spring (STEER.w) so the sweep starts and stops softly; 0 out of the fight. Also keeps
   * _steerLow, how far down the rod is held (0..1).
   */
  _steerSweep(rig, dt) {
    const s = rig?.state, want = s === 'fight' ? THREE.MathUtils.clamp(rig.steer || 0, -1, 1) : 0;
    this._steerK = spring(this._steerK ?? 0, this._steerV ?? 0, want, STEER.w, dt); this._steerV = _sp.v;
    // (how low the rod is kept: up as fast as the sweep, but let go of slowly, so sweeping from one side across to the
    // other the rod stays low as it passes the front instead of rising there for a moment)
    const a = Math.min(1, Math.abs(this._steerK)), l = this._steerLow ?? 0;
    this._steerLow = a > l ? a : l + (a - l) * Math.min(1, dt * STEER.letGo * (s === 'fight' ? 1 : 3));
    return THREE.MathUtils.clamp(this._steerK, -1, 1);
  }

  /**
   * First person: the eye's hold (angler space) into out, from the eye: to the rod hand's side, below and ahead (FP_HOLD),
   * so the fists and the reel sit at the bottom of the view and the rod rises from there; looking down, the hands come
   * down toward the waist (a person looking down at the water lowers the rod a little). Carrying (ac 0) a little lower.
   */
  _fpHold(out, ac) {
    const eye = this._eyeL ? _fe3.copy(this._eyeL).setY(this._eyeL.y + FP_EYE.up) : _fe3.set(0.03, 1.59, 0.16);
    const look = smooth01(((this._fpPitch ?? 0.2) - FP_HOLD.lookFrom) / FP_HOLD.lookSpan);
    const a = FP_HOLD.at, d = FP_HOLD.down;
    const cr = FP_HOLD.carry, nc = 1 - ac;
    out.set(eye.x + a[0] + d[0] * look + cr[0] * nc, eye.y + a[1] + d[1] * look + cr[1] * nc, eye.z + a[2] + d[2] * look + cr[2] * nc);
    return out;
  }

  /** 0..1: how far the cast's wind-up has the rod hand up by the shoulder (from the body's cast layer). */
  _castUp() {
    const P = this.character.pose;
    if (!P || !(P.castW > 1e-3)) return 0;
    const t = P.castT || 0;
    return P.castW * (t < CAST_WIND ? smooth01(t / CAST_WIND) : 1 - smooth01((t - CAST_WIND) / (CAST_DOWN - CAST_WIND)));
  }

  /**
   * The rod's [pitch, swing] for the overhead cast (CAST_ROD) from the rig's: in the charge, as the hands come up
   * (_castUp), the rod goes at least CAST_ROD.back over the rod shoulder, its tip out to that side; the release keeps
   * that much back through the rig's flick, and its forward stroke ends at CAST_ROD.stop instead of near level, from
   * where it eases down to the wait's pitch and is handed back to the rig's. A charge called off eases back too. Every change is carried on smoothly: nothing jumps between frames.
   */
  _castRod(rig, pitch, swing, dt) {
    const C = CAST_ROD, out = this._castOut || (this._castOut = [0, 0]), s = rig.state, cu = this._castUp();
    const casting = s === 'charge' || s === 'cast';
    this._castLift = casting ? cu : 0;
    // (how far the cast keeps the rod's usual butt turn away: off at once for the cast, back slowly after it)
    this._castHeld = (this._castHeld || 0) + ((casting ? 1 : 0) - (this._castHeld || 0)) * Math.min(1, dt * (casting ? 12 : C.backIn));
    const T = this._castTail || (this._castTail = { t: -1, p: 0, s: 0, d: [0, 0], stroke: false, stop: false });
    if (s === 'charge') {
      // (the extra back is eased in by the hands' rise, so it never steps)
      T.d[0] = cu * Math.min(0, C.back - pitch); T.d[1] = cu * Math.min(0, C.swing - swing);
      T.t = -1; T.stroke = true;
      out[0] = pitch + T.d[0]; out[1] = swing + T.d[1];
      return out;
    }
    if (s === 'cast' && T.stroke && (rig.t ?? 0) < C.strokeEnd) {
      // the flick back (stroke 0) and the forward stroke: the extra back given up and the stop raised as it goes
      const k = THREE.MathUtils.clamp(rig.stroke || 0, 0, 1);
      out[0] = pitch + T.d[0] * (1 - k) + (C.stop - C.rigFwd) * k; out[1] = swing + T.d[1] * (1 - k);
      return out;
    }
    if (T.stroke) {
      // the stroke is over (from the stop, down to the rest) or the charge was called off (what is left eases out)
      T.stop = s === 'cast'; T.p = T.d[0]; T.s = T.d[1];
      T.t = 0; T.stroke = false; T.d[0] = T.d[1] = 0;
    }
    if (T.t >= 0) {
      T.t += dt;
      if (T.stop) {
        // the follow-through: held out at the stop a moment, down to the rest pitch, then handed back to the rig's own
        // (by then settled there too, waiting)
        const want = lerp(C.stop, C.rest, smooth01((T.t - C.hold) / C.settle)), w = smooth01((T.t - C.hold - C.settle) / C.blend);
        out[0] = lerp(want, pitch, w); out[1] = swing;
        if (w >= 1) T.t = -1;
      } else {
        const f = 1 - smooth01(T.t / C.settle);
        out[0] = pitch + T.p * f; out[1] = swing + T.s * f;
        if (f <= 0) T.t = -1;
      }
      return out;
    }
    out[0] = pitch; out[1] = swing;
    return out;
  }

  /** 0..1: how far the cast's follow-through has the rod hand pushed out toward the water (from the body's cast layer). */
  _castPush() {
    const P = this.character.pose;
    if (!P || !(P.castW > 1e-3)) return 0;
    const t = P.castT || 0;
    return P.castW * smooth01((t - CAST_WIND) / (CAST_PUSH_AT - CAST_WIND)) * (1 - smooth01((t - CAST_DOWN) / CAST_PUSH_OFF));
  }

  /** The fish-in-hand anchor is holding (the off hand has the fish up, 'present'). */
  get fishInHand() { return this._handL.mode === 'fish' && this._handL.done; }

  /**
   * The photoreal angler's rod hand. The fist reaches for the hold (kept within the arm's reach, and close enough
   * that the other hand reaches its grip too), and the rod is then placed in the fist itself, so the fist always
   * closes on the reel seat. Taking the rod up from the sling or putting it away, the hand moves on a short arc.
   */
  _rodHandReal(dt, st, fk) {
    const c = this.character, o = this.object, rp = this.rodPivot, R = this._handR;
    o.updateMatrixWorld(true);
    _inv.copy(o.matrixWorld).invert();
    if (!this._arms) this._arms = ['Left', 'Right'].flatMap((s) => ['Arm', 'ForeArm', 'Hand'].map((n) => c.bones[s + n]));
    this._outerOn = OUTER_HOLD && fk > 0.001 && this._axeT < 0 && this._stow <= 0.98;
    if (this._outerOn) saveArms(this._arms, this._armClip);
    // the clip's own hands and shoulders (no reach yet this frame): where a free hand goes back to
    const fR = c.gripFrame('right'), fL = c.gripFrame('left');
    gripLocal(c.socket('right'), _inv, this._clipR, this._clipRd);
    gripLocal(c.socket('left'), _inv, this._clipL, this._clipLd);
    gripFace(c.socket('right'), fR.top, _inv, this._clipRf);
    gripFace(c.socket('left'), fL.top, _inv, this._clipLf);
    // the clip's own rod hand, eased: its swing about that (walking, running) sways the carried rod a little
    if (!this._clipRmSeen) { this._clipRm.copy(this._clipR); this._clipRmSeen = true; }
    this._clipRm.lerp(this._clipR, 1 - Math.exp(-dt / SWAY_LAG));
    this._shR.setFromMatrixPosition(c.bones[c._side.right + 'Arm'].matrixWorld).applyMatrix4(_inv);
    this._shL.setFromMatrixPosition(c.bones[c._side.left + 'Arm'].matrixWorld).applyMatrix4(_inv);
    (this._spineAt ||= new THREE.Vector3()).setFromMatrixPosition(c.bones.Spine.matrixWorld).applyMatrix4(_inv);   // (for the next frame's steerYaw)
    (this._headAt ||= new THREE.Vector3()).setFromMatrixPosition(c.bones.Head.matrixWorld).applyMatrix4(_inv);       // (next frame's hood guard)
    this._headAt.y += HOOD.up;
    this._bodyCaps();
    const onRod = this._axeT < 0 && this._stow <= 0.5;
    const changed = R.request(onRod ? 'rod' : 'free', dt, 0);
    // on the rod the fist's roll is the rod's own: the blank runs diagonally across the fist (rodFrame), out on the
    // index side toward the tip and back under the forearm, the thumb on top; the fist's frame eases between its own
    // (free) and the rod's as the hand moves on or off
    // (the diagonal grip when the rod is up in front, fishing or in first person; square across the fist for the low carry,
    // while the cast's wind-up has the rod back over the shoulder, and as the rod stands up toward the vertical in the
    // fight: a forearm can't run up a near-vertical rod held in front of the chest, the wrist cocks up instead)
    const rodDir = _rd.set(0, 0, 1).applyQuaternion(rp.quaternion);
    const steep = smooth01((Math.asin(THREE.MathUtils.clamp(rodDir.y, -1, 1)) - STEEP.from) / (STEEP.to - STEEP.from));
    const obl = (1 - (1 - this._active) * (1 - fk)) * (1 - CAST_SQUARE * this._castUp()) * (1 - STEEP.square * steep);
    // (eased with a limited rate and a gentle start and stop: the rod turns in the fist evenly, never a snap)
    if (this._oblique === undefined) { this._oblique = obl; this._oblV = 0; }
    else {
      // (the rate is kept to what turns the fist on the rod by at most OBLIQUE.turn a second, however fast it turns there)
      const most = Math.min(OBLIQUE.rate, OBLIQUE.turn / (this.character.rodTurn?.('right', this._oblique) || 0.8));
      const vw = THREE.MathUtils.clamp((obl - this._oblique) * OBLIQUE.gain, -most, most);
      this._oblV += THREE.MathUtils.clamp(vw - this._oblV, -OBLIQUE.accel * dt, OBLIQUE.accel * dt);
      this._oblV = THREE.MathUtils.clamp(this._oblV, -most, most);
      this._oblique = THREE.MathUtils.clamp(this._oblique + this._oblV * dt, 0, 1);
    }
    const rf = this._rodFrame(fR, blendOn(R, ON_ROD), this._oblique);
    const rodUp = _ru.set(0, 1, 0).applyQuaternion(rp.quaternion);
    if (R.mode === 'rod') {
      const lo = this._leftOnRod();
      const fresh = changed || !this._seatSeen;
      // the hold: the key pose brought into both arms' reach and clear of the body (_solveHold), on a light spring (what
      // the solve moves at once, as the other hand takes the knob, eases over a few frames), and then kept clear of the
      // body once more (the butt never passes through it while the spring catches up). First person: the eye's hold is
      // out in front of the body, only the world's (the shadow's) is cleared
      springV(this._seatS, this._seatV, this._solveHold(_sw, _holdE, rp.quaternion, lo, 1 - fk), SEAT_W, dt, fresh);
      this._clearButt(this._seatS, rp.quaternion, 1 - fk);
      this._seat.copy(this._seatS);
      if (this._outerOn) {
        const freshO = fresh || !this._seatOSeen;
        springV(this._seatOS, this._seatOV, this._solveHold(_sw, _holdT, rp.quaternion, lo, 1), SEAT_W, dt, freshO);
        this._clearButt(this._seatOS, rp.quaternion, 1);
        this._seatO.copy(this._seatOS);
      }
      this._seatSeen = true; this._seatOSeen = this._outerOn;
    }
    const onR = R.mode === 'rod';
    R.step(dt, onR ? this._seat : this._clipR, onR ? rodDir : this._clipRd, true, FAR_SPEED, onR ? rodUp : this._clipRf);
    c.grip('right', R.mode === 'rod' && R.s > 0.5 ? this.rod.seatRadius ?? 0.018 : 0, false, true, this._oblique);   // thumb along the top
    // (first person: the elbow goes all the way to where the forearm runs on straight, the wrist nearly straight)
    const elbow = lerp(ROD_ELBOW_R, 1, fk) * blendOn(R, ON_ROD);
    // (the elbow's way round goes no faster than SWIVEL_TURN.hold, so it never sweeps round as the rod swings from one
    // side to the other; but free in the cast's wind-up and whip, eased between)
    const whip = this.rig && (this.rig.state === 'charge' || this.rig.state === 'cast');
    this._swivelTurn += ((whip ? SWIVEL_TURN.free : SWIVEL_TURN.hold) - this._swivelTurn) * Math.min(1, dt * SWIVEL_TURN.ease);
    // (going free, the arm's turn out of the body eases off over the move, so the clip's own arm takes over without a jump)
    if (!(R.mode === 'free' && R.done)) c.reach({ right: R.outAt, rightDir: R.outDir, rightFace: { local: rf.top, dir: R.outFace, elbow, twist: ROD_TWIST_R * blendOn(R, ON_ROD), axis: rf.axis, fore: rf.fore, swivel: this._swivelTurn, pole: ROD_POLE, clear: R.mode === 'free' ? 1 - ease(R.s) : 1 } });
    else clearDone(c, 'right');
    letGo(c, 'right', this._letGo, dt, !(R.mode === 'free' && R.done));
    gripLocal(c.socket('right'), _inv, this._gripR, _gd, rf.axis);
    R.record(this._gripR, _gd, dt, gripFace(c.socket('right'), rf.top, _inv, _gf));
    // the rod: in the fist, or on its way to or from the sling
    _sp3.copy(_holdE).addScaledVector(this._handOff, 1 - smooth01((st - 0.5) * 2));
    if (R.mode === 'rod') {
      const k = R.done ? 1 : ease(R.s);
      rp.position.lerpVectors(_sp3, this._gripR, k);
      // (the fist sits SEAT_BACK behind the reel seat's middle: the reel's stem between the middle and ring fingers)
      rp.position.addScaledVector(_rd.set(0, 0, 1).applyQuaternion(rp.quaternion), SEAT_BACK * k);
      if (k >= 1) this._handOff.copy(this._gripR).sub(_holdE);
    } else rp.position.copy(_sp3);
  }

  /**
   * The rod fist's frame for reach(): its thumb side (top) and the held thing's way (axis), both in the grip bone's
   * space, and the forearm's way (fore, hand space): the fist's own straight grip (fR, gripFrame) at k = 0, the
   * rod grip (RealAngler.rodFrame, w of the diagonal grip) at k = 1, eased between.
   */
  _rodFrame(fR, k, w) {
    const r = this.character.rodFrame?.('right', w), o = this._rf;
    if (!r) { o.top.copy(fR.top); o.axis.set(0, 1, 0); o.fore = null; return o; }
    o.top.copy(fR.top).lerp(r.top, k).normalize();
    o.axis.set(0, 1, 0).lerp(r.axis, k).normalize();
    o.fore = k > 0.001 ? r.fore : null;
    return o;
  }

  /**
   * Where the rod hand should hold the rod (angler space) into out: `want`, brought within the rod arm's reach,
   * and moved (rod and all) so the other hand's grip `lo` (rod space, or null) is within its arm's reach too.
   */
  _solveHold(out, want, rodQ, lo, clear = 1) {
    out.copy(want);
    const most = this._handL.mode === 'knob' ? REACH_KNOB : REACH_L;
    for (let i = 0; i < 3; i++) {
      if (lo) {
        _lw.copy(lo).applyQuaternion(rodQ).add(out);
        const d = _lw.distanceTo(this._shL);
        if (d > most) out.addScaledVector(_lw.sub(this._shL), -(d - most) / d);
      }
      clampReach(out, this._shR, REACH_R, REACH_R_MIN);
      this._clearButt(out, rodQ, clear);   // last: the butt is never left in the body (the arm reaches a little further instead)
    }
    return out;
  }

  /** The body capsules (BODY_CAPS) on this frame's pose, in angler space (_inv must hold the angler's inverse). */
  _bodyCaps() {
    const b = this.character.bones;
    if (!this._caps) this._caps = BODY_CAPS.filter((k) => b[k.a] && b[k.b]).map((k) => ({ ...k, pa: new THREE.Vector3(), pb: new THREE.Vector3() }));
    for (const k of this._caps) {
      k.pa.setFromMatrixPosition(b[k.a].matrixWorld).applyMatrix4(_inv);
      k.pb.setFromMatrixPosition(b[k.b].matrixWorld).applyMatrix4(_inv);
      k.pa.y -= k.down || 0;   // carried on below the near bone (the jacket's hem over the hips)
    }
  }

  /**
   * Keeps the rod's butt out of the body (the photoreal angler): the butt, from behind the fist to the end cap (rod
   * space, BUTT), against capsules round the angler's own bones (_bodyCaps: the hips and belly, the chest, the thighs;
   * the torso a little wider than deep). The hold (in place) moves the shortest way out of each overlap, so the
   * butt lies against the hip or the belly, or beside them, instead of through them. share: how much of that move.
   */
  _clearButt(hold, rodQ, share = 1) {
    if (!this._caps || share <= 0.001) return;
    // (a few rounds: out of one thigh can be into the other, the butt down in the lap. Each round moves by all the parts'
    // moves together, each weighted by its own size: the bigger one leads, and the move never switches from one part's
    // to another's all at once as the deepest part changes)
    for (let it = 0; it < 5; it++) {
      _b0.set(0, 0, -BUTT.from).applyQuaternion(rodQ).add(hold);
      _b1.set(0, 0, -BUTT.to).applyQuaternion(rodQ).add(hold);
      let sum = 0;
      _bp.set(0, 0, 0);
      for (let j = 0; j < this._caps.length; j++) {
        const k = this._caps[j], s = k.sx ?? 1;   // the torso's width: x squeezed by s, the capsule round in that space
        _c0.copy(k.pa); _c0.x *= s; _c1.copy(k.pb); _c1.x *= s; _c2.copy(_b0); _c2.x *= s; _c3.copy(_b1); _c3.x *= s;
        segSeg(_c2, _c3, _c0, _c1, _cb, _cc);
        _cn.copy(_cb).sub(_cc);
        const d = _cn.length(), R = k.r + BUTT.r;
        if (d >= R) continue;
        if (d > 1e-5) _cn.divideScalar(d); else _cn.set(0, 0, 1);
        // (the torso: a butt not plainly in front of it goes out past the rod hand's hip, as a butt runs back under the
        // rod forearm, never across the belly to the other side, where the other arm then has to reach round it)
        if (k.sx && _cn.z < BUTT.front) _cn.set(RS * Math.max(Math.abs(_cn.x), 0.6), 0.5 * _cn.y, Math.max(_cn.z, 0)).normalize();
        const move = R - d;
        _cn.x /= s;
        _bp.addScaledVector(_cn, move * move);
        sum += move;
      }
      if (sum <= 1e-5) return;
      hold.addScaledVector(_bp, share / sum);
    }
  }

  /** The other hand's grip on the rod (rod space) for the hold above, or null when it is off the rod. */
  _leftOnRod() {
    const m = this._handL.mode;
    if (m === 'rear') return _lo.set(0, 0, GRIP_Z.rear);
    if (m === 'fore') return _lo.set(0, 0, GRIP_Z.fore);
    // (the knob: the handle's hub, which does not go round with the crank, so the hold keeps still while it turns)
    if (m === 'knob' && this.rod.handle) return this.rodPivot.worldToLocal(this.rod.handle.getWorldPosition(_lo));
    return null;
  }

  _knob() { const h = this.rod.handle.children; return h[h.length - 1]; }

  /**
   * Hands of the simple angler (Character.js): with the rod slung, both arms are free. Carrying it, the right hand
   * holds the reel seat and the left arm hangs. Fishing, the left hand holds the rear grip, or turns the handle.
   */
  _holdRod() {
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
      _hl.set(0, 0, GRIP_Z.rear);            // rear grip
      rp.localToWorld(_hl); this.object.worldToLocal(_hl);
    } else {
      this.character.reach({ right: _hr, left: null });
      return;
    }
    this.character.reach({ right: _hr, left: _hl });
  }

  /**
   * The photoreal angler's other hand: the rear grip, the fore grip, the reel knob, the tiller, the fish in
   * 'present', or free (the clip's own arm). Each change of grip is a short arc from where the hand is, at the
   * speed it has (HandBlend); a new grip must be wanted for a moment first, so a quick Space tap doesn't flick it.
   * While chopping the clip moves both arms and the hatchet sits in the fist.
   */
  _otherHandReal(dt, rig) {
    const c = this.character, L = this._handL;
    let want = this._leftWant(rig);
    if (want === 'grip') want = this._pickGrip();
    L.request(want, dt, want === 'knob' || want === 'fish' || want === 'bag' ? 0 : L.mode === 'knob' ? KNOB_LEAVE : SWITCH_HOLD);
    const m = L.mode;
    // the fish in hand: taken beside the rod at the end of the lift (0), then raised to where it is shown (1)
    const fk = m === 'fish' && rig?.state === 'present' ? 1 : 0;
    this._fishK = m === 'fish' ? THREE.MathUtils.clamp((this._fishK ?? 0) + (fk ? dt : -dt) / FISH_RAISE, 0, 1) : 0;
    this._leftLive(m, _lt, _ltd, _ltf);
    L.step(dt, _lt, _ltd, FAR.has(m) || FAR.has(L.from), m === 'bag' ? BAG_SPEED : FAR_SPEED, _ltf);
    const late = L.s >= 0.45;                // the fingers change grip halfway along the move
    const gm = late ? m : L.from;
    c.grip('left', this._gripR0(gm), gm === 'knob');   // the reel knob: thumb, index and middle round it
    const fL = c.gripFrame('left');
    // free: the clip's own arm; in first person it is drawn back to hang by the side, out of the view (_leftLive)
    if (!(m === 'free' && L.done && !this._sideRest)) c.reach({ left: L.outAt, leftDir: L.outDir, leftFace: this._armL(L, { local: fL.top, dir: L.outFace, clear: m === 'free' && !this._sideRest ? 1 - ease(L.s) : 1 }) });
    else clearDone(c, 'left');
    letGo(c, 'left', this._letGo, dt, !(m === 'free' && L.done && !this._sideRest));
    gripLocal(c.socket('left'), _inv, this._gripL, _gd);
    L.record(this._gripL, _gd, dt, gripFace(c.socket('left'), fL.top, _inv, _gf));
    if (this.axeHeld?.visible) {
      c.grip('Right', AXE_R);                            // the hatchet is in the person's own right fist
      // the wrist cocks and snaps (the hand turns, the hatchet stays square in the fist)
      c.turnWrist('Right', this._axeAxis, this._axeWrist);
      const fp = this._fpK > 0.001 ? this._fpChopPose(this._fpK) : null;
      if (fp) {   // first person: the hatchet hand on its own path, in view (the clip's hand is its 'right' or 'left')
        const k = c._side.right === 'Right' ? 'right' : 'left';
        c.reach({ [k]: fp.at, [`${k}Dir`]: fp.dir, [`${k}Face`]: fp.face });
      }
    }
    if (this._outerOn) this._outerHold();
    this._placeFishHand();
  }

  /**
   * The other hand's arm for reach() (into face): on the rod's grips the elbow is drawn toward where the forearm runs on
   * straight and the forearm takes part of the fist's roll (ROD_ELBOW, ROD_TWIST); on the reel knob all the way, with the
   * forearm's way from knobReach (KNOB_ELBOW, KNOB_TWIST); eased between as the hand moves from one grip to another.
   */
  _armL(L, face) {
    const r = blendOn(L, ON_ROD), k = this._knobArm ? blendOn(L, ON_KNOB) : 0;
    face.elbow = ROD_ELBOW * r + KNOB_ELBOW * k;
    face.twist = ROD_TWIST * r + KNOB_TWIST * k;
    face.fore = k > 0.001 ? _kf.copy(this._knobArm.along).lerp(this._knobArm.fore, k).normalize() : null;
    // (near the body, on the rod or on the way to or from the side, the elbow hangs down by the side as the clip's does,
    // never round behind the back; out at the fish, the tiller or the bag, the reach's own pole)
    const n = blendOn(L, NEAR_POLE);
    face.pole = n > 0.001 ? _pole.fromArray(OFF_POLE).lerp(_pole2.fromArray(FAR_POLE), 1 - n).toArray(this._poleA || (this._poleA = [0, 0, 0])) : null;
    // (the cast: the hand on the butt up in front of the chest, its elbow down and ahead, never across the chest or the chin;
    // the forearm held across the butt instead of along it, which would run it back into the chest as the rod comes over)
    const cw = this._castHeld || 0;
    if (cw > 0.001 && face.pole) _pole.fromArray(face.pole).lerp(_pole2.fromArray(CAST_POLE), cw).toArray(face.pole);
    face.elbow *= 1 - CAST_ELBOW * cw;
    return face;
  }

  /** What the other hand wants to hold now: 'knob' | 'grip' (rear or fore) | 'fish' | 'tiller' | 'free'. */
  _leftWant(rig) {
    const free = this.tiller ? 'tiller' : 'free';
    if (this._axeT >= 0 || this._stow > 0.5 || this._handR.mode !== 'rod') return free;
    if (rig) {
      const s = rig.state;
      // the rig's own hand cues (rig.hold: the fish in hand, rig.reelHand: on the reel), else by state; late in the
      // lift the hand lets go of the reel and reaches out beside the rod for the fish swinging in
      if (s === 'present' || (s === 'lift' && (rig.phase ?? 0) >= LIFT_REACH)) return 'fish';
      // put away: the hand carries the fish down into the bag at the hip, closing, before it goes back to the rod
      if (s === 'landed' && (rig.t ?? 9) < BAG_HAND && (this._handL.mode === 'fish' || this._handL.mode === 'bag')) return 'bag';
      if (rig.hold !== undefined && rig.hold > 0.5 && s !== 'landed') return 'fish';
      // the arm swings out to balance on the cast: the body layer poses it (offArm), else after CAST_FREE s
      const off = this.character.offArm ?? (s === 'cast' && rig.t > CAST_FREE ? 1 : 0);
      if (off > 0.5 && (s === 'charge' || s === 'cast')) return 'free';
      // both hands on the rod for the cast; once the line is out the other hand rests on the reel knob, waiting or
      // winding, so it never has to reach across the body for the rear grip beside the hip
      // (on the rear grip by the butt from the start: the hand that pushes the butt, never sliding along the rod mid-cast)
      if (s === 'charge' || (s === 'cast' && (rig.t ?? 0) < CAST_FREE)) return 'rear';
      if (s !== 'idle') return 'knob';
      // (carried, standing: the other hand rests on the knob beside the rod fist, the rod across the front; first
      // person keeps the one-hand carry, its rod following the view)
      return this.fishingActive ? 'grip' : this.tiller || this._fp ? free : 'knob';
    }
    if ((this.rod.reelSpin || 0) > 0.05 && this.rod.handle) return 'knob';
    if (this._active > 0.5) return 'grip';
    return this.tiller || this._fp || !this.rod.handle ? free : 'knob';
  }

  /** The rear grip, or the fore grip above the reel when the rear is out of reach (rod swung back to cast). */
  _pickGrip() {
    const m = this.rodPivot.matrix;
    const dr = _a3.set(0, 0, GRIP_Z.rear).applyMatrix4(m).distanceTo(this._shL);
    const df = _a3.set(0, 0, GRIP_Z.fore).applyMatrix4(m).distanceTo(this._shL);
    if (this._lowHand === 'fore' ? dr < df - 0.05 : df < dr - 0.05) this._lowHand = this._lowHand === 'fore' ? 'rear' : 'fore';
    return this._lowHand === 'fore' ? 'fore' : 'rear';
  }

  /** Handle radius the other hand closes round for a grip (m); 0 = an empty, relaxed hand. */
  _gripR0(m) {
    const seat = this.rod.seatRadius ?? 0.018;
    return m === 'knob' ? KNOB_R : m === 'rear' ? this.rod.rearRadius ?? 0.024 : m === 'fore' ? seat + 0.001
      : m === 'tiller' ? TILLER_R : m === 'fish' ? FISH_R : m === 'bag' ? BAG_R : 0;
  }

  /**
   * The live point (angler space), the way the held thing runs and where the fist's thumb side faces (face) for the
   * other hand's grip m. On the rod's rear or fore grip the thumb is on the rod's top side; elsewhere (the reel
   * knob's pinch too) the clip's own fist, turned the shortest way onto the held thing.
   */
  _leftLive(m, out, dir, face) {
    const rp = this.rodPivot, tip = this.character.gripFrame?.('left').tip ?? 1;
    this._sideRest = false;
    if (m !== 'knob') this._knobSt.theta = undefined;   // (the elbow's place is found afresh next time)
    if (m === 'knob' && this.rod.handle) {
      const knob = this._knob();
      knob.getWorldPosition(out).applyMatrix4(_inv);
      dir.set(1, 0, 0).transformDirection(knob.matrixWorld).transformDirection(_inv);   // toward the reel
      // (first person: the palm turned down over the knob as well as in toward the reel, so the back of the hand and the
      // knuckles face the eye, the fingers round the knob, instead of an open palm held up under it)
      const fk = this._fpK * this._fpK * (3 - 2 * this._fpK);
      if (fk > 0.001) { dir.y -= FP_KNOB_DOWN * fk; dir.normalize(); }
      // the pinch: the palm toward the reel, the forearm in from below and behind, the wrist straight (RealAngler.knobReach)
      const k = this.character.knobReach?.('left', out, dir, KNOB_R, this._knobSt);
      if (k) { dir.copy(k.dir); face.copy(k.face); this._knobArm = k; }
      else turnedFace(this._clipLd, this._clipLf, dir, face);
      return;
    }
    if (m === 'rear' || m === 'fore' || m === 'knob') {
      out.set(0, 0, m === 'fore' ? GRIP_Z.fore : GRIP_Z.rear).applyMatrix4(rp.matrix);
      dir.set(0, 0, tip).applyQuaternion(rp.quaternion);
      face.set(0, 1, 0).applyQuaternion(rp.quaternion);
      return;
    }
    if (m === 'tiller') {
      if (this.tiller) {
        this._tillerL.copy(this.tiller).applyMatrix4(_inv);
        if (this.tillerDir) this._tillerLd.copy(this.tillerDir).transformDirection(_inv);
        else this._tillerLd.copy(this._clipLd);
      }
      out.copy(this._tillerL); dir.copy(this._tillerLd);
    } else if (m === 'fish') this._fishHold(this._fp, out, dir);
    else if (m === 'bag') {
      // (the thumb side forward, set rather than turned from the clip's own hand, which flips when that hangs the
      // other way to this one)
      out.fromArray(BAG_AT); dir.set(0.2, -1, 0.3).normalize();
      face.set(0, 0, 1).addScaledVector(dir, -dir.z).normalize();
      return;
    }
    else {
      out.copy(this._clipL); dir.copy(this._clipLd);
      // first person on foot: the empty hand hangs by the side; its forward swing (walking) is mostly held back, so
      // it never hovers alone in front of the body when looking down
      // (not while fishing: the cast's balance swing of the free arm is left as the body layer poses it)
      const k = this.character.seated ? 0 : this._fpK * (1 - this._active) * (1 - (this.character.offArm ?? 0));
      if (k > 0.001) {
        this._sideRest = true;
        if (out.z > SIDE_Z) out.z = SIDE_Z + (out.z - SIDE_Z) * (1 - SIDE_HOLD * k);
      }
    }
    turnedFace(this._clipLd, this._clipLf, dir, face);
  }

  /**
   * Fish in hand (angler space): held up head first, at chest height out to the off-hand side in third person; in
   * first person at arm's length below the eye line, so the whole fish shows. dir: the way the fish's head points.
   */
  _fishHold(fp, out, dir) {
    const k = ease(this._fishK ?? 0);   // 0 taking it beside the rod .. 1 holding it up to show
    if (fp && this._eyeL) {
      const p = THREE.MathUtils.clamp(this._fpPitch || 0, -0.4, 0.8), y = this._fpRel || 0;
      _fw.set(Math.sin(y) * Math.cos(p), -Math.sin(p), Math.cos(y) * Math.cos(p));   // the view
      _rt.set(-Math.cos(y), 0, Math.sin(y));                                          // the person's right, across it
      const C = FISH_FP.catch, H = FISH_FP.hold;
      out.copy(this._eyeL); out.y += FP_EYE.up;
      out.addScaledVector(_fw, lerp(C.ahead, H.ahead, k)).addScaledVector(_rt, lerp(C.side, H.side, k));
      out.y -= lerp(C.down, H.down, k);
      // head up beside the rod; held out, it leans in toward the middle and away, its side to the eyes
      dir.set(0, 1, 0).multiplyScalar(lerp(C.dir[0], H.dir[0], k))
        .addScaledVector(_fw, lerp(C.dir[1], H.dir[1], k)).addScaledVector(_rt, -lerp(C.dir[2], H.dir[2], k));
    } else {
      out.fromArray(FISH_TP.catch).lerp(_a3.fromArray(FISH_TP.at), k);
      dir.fromArray(FISH_TP.catchDir).lerp(_a3.fromArray(FISH_TP.dir), k);
    }
    dir.normalize();
    // held up, it lives a little: a slow sway and lift
    out.y += k * 0.012 * Math.sin(this._clock * 5.1); out.x += k * 0.008 * Math.sin(this._clock * 3.3);
    return clampReach(out, this._shL, FISH_REACH);
  }

  /**
   * First person: the hold the shadow and the water's reflection show. The eye's own view holds the rod higher
   * and further out (FP_HOLD) so the hands and reel are in view; seen from outside that looks odd, so the world
   * sees the ordinary third-person hold: from the clip's arms the rod fist is posed on the third-person hold and
   * the other hand on its grip moved with it, the angler keeps that pose for its shadow and mirror image
   * (captureOuterPose), and the eye's pose is put back. The rod's own meshes take the fists' difference while drawn
   * into the shadow and the mirror (_rodOuter). This is the one seam for a later rework of the hold: leave it out
   * and one pose shows everywhere.
   */
  _outerHold() {
    const c = this.character, R = this._handR, L = this._handL, rp = this.rodPivot;
    if (R.mode !== 'rod') return;
    if (!this._rodOuter) this._rodOuter = rodOuterHooks(this);
    rp.traverse((o) => { if ((o.isMesh || o.isLine) && o.onBeforeShadow !== this._rodOuter.onBeforeShadow) Object.assign(o, this._rodOuter); });
    saveArms(this._arms, this._armEye);
    loadArms(this._arms, this._armClip);
    const rf = this._rf;   // this frame's rod fist (_rodHandReal)
    c.reach({ right: this._seatO, rightDir: _rd.set(0, 0, 1).applyQuaternion(rp.quaternion),
      rightFace: { local: rf.top, dir: _ru.set(0, 1, 0).applyQuaternion(rp.quaternion), elbow: ROD_ELBOW_R, twist: ROD_TWIST_R, pose: 'outer', axis: rf.axis, fore: rf.fore, swivel: this._swivelTurn, pole: ROD_POLE } });
    gripLocal(c.socket('right'), _inv, _go, _gd);
    const shift = _gs.copy(this._gripR).sub(_go);   // eye's fist - the shadow's fist: the rod moves with it
    if (!(L.mode === 'free' && L.done)) {   // (free: the clip's own arm, as third person shows it)
      const k = L.done ? 1 : ease(L.s);
      this._outerOff(L.from, shift, _oa); this._outerOff(L.mode, shift, _ob);
      c.reach({ left: _lt.copy(L.outAt).add(_oa.lerp(_ob, k)), leftDir: L.outDir, leftFace: this._armL(L, { local: c.gripFrame('left').top, dir: L.outFace, pose: 'outer', clear: L.mode === 'free' ? 1 - ease(L.s) : 1 }) });
    } else clearDone(c, 'left', 'outer');
    c.captureOuterPose();
    loadArms(this._arms, this._armEye);
    this._outerRod.copy(shift);
  }

  /** The other hand's shadow-pose offset from its eye pose for grip m. */
  _outerOff(m, shift, out) {
    if (m === 'knob' || m === 'rear' || m === 'fore') return out.copy(shift).negate();
    if (m === 'fish') { this._fishHold(false, out, _ltd2); return out.sub(this._fishHold(true, _lt2, _ltd2)); }
    return out.set(0, 0, 0);
  }

  /**
   * The fish-in-hand anchor (player.fishHand, on the off hand's palm): its +z runs along the closed fist (the
   * fish's head way while 'present'), its +y as near up as that allows, unit scale. A fish mesh put on it with
   * its head along +z and its back along +y, the point where it is held at the origin, sits in the fist.
   */
  _placeFishHand() {
    const grip = this.character.socket('left'), fh = this.fishHand;
    grip.updateWorldMatrix(true, false);
    _fz.set(0, 1, 0).transformDirection(grip.matrixWorld);
    _fy.set(0, 1, 0).addScaledVector(_fz, -_fz.y);
    if (_fy.lengthSq() < 1e-6) _fy.set(0, 0, 1).addScaledVector(_fz, -_fz.z);
    _fy.normalize();
    _fx.crossVectors(_fy, _fz);
    _q.setFromRotationMatrix(_m4.makeBasis(_fx, _fy, _fz));
    grip.getWorldQuaternion(_q2);
    fh.quaternion.copy(_q2.invert().multiply(_q));
    fh.scale.setScalar(1 / grip.getWorldScale(_a3).x);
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
    // how far the body follows the view: eased back in over FP_TURN_IN s when it starts to (a catch ends, the
    // line comes in), so the body, and the eye with it, swing round smoothly instead of in one frame
    const turns = this._fpTurns();
    this._turnK = turns && dt > 0 ? Math.min(1, (this._turnK ?? 1) + dt / FP_TURN_IN) : turns ? (this._turnK ?? 1) : 0;
    if (turns) {
      const tk = ease(this._turnK);
      let d = yaw - this.heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      // eased, but never more than FP_LAG behind, so a fast mouse turn doesn't leave the body (and its
      // shadow, arms and feet) facing the old way
      d -= d * (Math.abs(d) > 2.5 && tk >= 1 ? 1 : Math.min(1, dt * (2 + 22 * tk)));
      const lag = FP_LAG + (1 - tk) * Math.PI;
      d = THREE.MathUtils.clamp(d, -lag, lag);
      this.heading = yaw - d;
      o.rotation.y = this.heading;
    }
    // the head follows the view (seen in the shadow); seated or with a line out, within the neck's reach
    _e.setFromQuaternion(o.quaternion, 'YXZ');
    const rel = Math.atan2(Math.sin(yaw - _e.y), Math.cos(yaw - _e.y));
    this._fpRel = rel;   // the view's yaw relative to the body (the fish held up in front of it)
    if (c.look) c.look(rel, pitch);
    _qi.copy(o.quaternion).invert();
    // the head bone in the angler's frame (the simple angler: a fixed eye height)
    if (c.headWorld) {
      c.headWorld(_hw);   // brings the matrices up to date, the turn above included
      _hl2.copy(_hw).sub(o.position).applyQuaternion(_qi);
      c.fpClip(_hw.addScaledVector(_up, FP_EYE.clipUp), FP_EYE.clipR);   // the head as drawn: what the view leaves out
    } else _hl2.set(0, this.eyeHeight - FP_EYE.up, 0);
    if (!this._eyeL) { this._eyeL = _hl2.clone(); this._eyeV = new THREE.Vector3(); }
    else if (dt > 0) { // eased on springs (no sudden start): the sideways sway a little, the up-and-down bob more
      const e = this._eyeL, v = this._eyeV;
      e.x = spring(e.x, v.x, _hl2.x, EYE_W.side, dt); v.x = _sp.v;
      e.z = spring(e.z, v.z, _hl2.z, EYE_W.side, dt); v.z = _sp.v;
      e.y = spring(e.y, v.y, _hl2.y, EYE_W.up, dt); v.y = _sp.v;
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
/** First-person eye springs (rad/s): following the head sideways, and up and down (the bob, eased more). */
const EYE_W = { side: 20, up: 11 };
/**
 * First person, the eye's hold (Player._fpHold), from the eye (the head bone raised by FP_EYE.up; angler space, m):
 * at, looking ahead: to the rod hand's side, below and ahead, so the fists and the reel sit at the bottom of the view
 * and the knob is within the other arm's reach; down, added as the view looks down from lookFrom over lookSpan (rad):
 * the hands come down toward the waist; carry, where a carried rod's fist is from there (lower, further out to its side and
 * a little nearer: the arm hangs easy instead of being raised across the view).
 */
const FP_HOLD = { at: [0.12, -0.13, 0.45], down: [0.0, -0.17, -0.07], lookFrom: 0.2, lookSpan: 0.6, carry: [0.07, -0.18, -0.04] };
/**
 * First person, fishing: the rod's pitch is kept between `most` and `least` (rad, < 0 raises: never bolt upright in the
 * middle of the view, never down out of it) and its tip turned `swing` (rad) toward the middle of the view. Looking down
 * (the view's pitch from lookFrom over lookSpan, rad) both limits come down by up to `down` (rad) and the tip turns
 * `across` (rad) more toward the middle, so the rod lies out over the water across the view instead of standing up it.
 */
const FP_PITCH = { most: -0.7, least: -0.35, swing: -0.3, down: 0.7, across: -0.3, lookFrom: 0.3, lookSpan: 1.0 };
/** First person: how far the knob's way is turned down for the pinch (per unit; 1 = 45 degrees), the palm over it. */
const FP_KNOB_DOWN = 0.8;
/** First person: the shadow and the water's reflection show the third-person hold, not the raised one (Player._outerHold). */
const OUTER_HOLD = true;
/**
 * Third-person cast: how far the rod hand rises toward the rod shoulder when fully wound up (angler space, m), and
 * the cast clip's times (s) at the top of the wind-up and when the whip has brought the hand back down.
 */
const CAST_UP = [0.17, 0.62, 0.12], CAST_WIND = 0.45, CAST_DOWN = 0.8;
/**
 * The overhead cast's rod (Player._castRod; rad, pitch < 0 raises, -PI/2 upright): back, the least it goes back over the
 * shoulder at the top of the wind-up (past upright, about 1 o'clock), with its tip turned swing out to the rod hand's
 * side, clear of the head; stop, where the forward stroke ends (about 10 o'clock, out over the water) instead of the
 * rig's rigFwd near level (FishingController CAST_FWD_PITCH), the stroke over at strokeEnd s into the cast
 * (CAST_BACK + CAST_FWD); held there hold s, then down to rest (the wait's pitch) over settle s, and handed back to
 * the rig's own pitch over blend s. backIn: how fast (per s) the rod's usual butt turn (Player._buttSwing), kept off
 * through the cast, comes back after it. fpUp: first person, how much further up (rad) than the usual fishing limit
 * the wind-up may take the rod, so it rises up the view and comes over.
 */
/** First person: the eye's hold moves this far (angler space, m) at the top of the wind-up: out to the rod side, so
 * the reel goes aside as the rod stands up the view instead of filling its middle. */
const CAST_FP_HOLD = [0.14, 0.02, 0.02], _cfp = new THREE.Vector3();
const CAST_ROD = { back: -2.05, swing: -0.6, stop: -0.68, rigFwd: -0.1, strokeEnd: 0.3, hold: 0.12, settle: 0.45, rest: -0.45, blend: 0.4, backIn: 2.5, fpUp: 0.8 };
/**
 * The cast's forward stroke and follow-through: the rod hand pushed out toward the water (angler space, m), all the way
 * by CAST_PUSH_AT (clip time: the whip's end), held to CAST_DOWN and gone CAST_PUSH_OFF s of clip time later (as it
 * settles), so the butt and the hand on it stay forward of the chest as the rod comes over.
 */
const CAST_PUSH = [0, 0.04, 0.18], CAST_PUSH_AT = 0.62, CAST_PUSH_OFF = 0.5;
/** How much of the diagonal rod grip gives way to the square one at the top of the cast's wind-up (the wrist cocks back). */
const CAST_SQUARE = 0.8;
/** The rod's rise (rad above level) over which the diagonal grip gives way (by `square`) to the square one. */
const STEEP = { from: 0.66, to: 0.85, square: 0.8 };
/**
 * How the rod fist goes between its square and diagonal grips: at most `rate` of the whole change a second, and never so
 * fast the rod turns in the fist more than `turn` (rad/s: under 1 degree a frame at 30 fps), getting up to speed at
 * `accel` a second per second, and slowing in to the end at `gain` (per second, of what is left).
 */
const OBLIQUE = { rate: 0.55, turn: 0.45, accel: 2.5, gain: 4 };
/**
 * The carry, both hands on the rod (angler space, m): standing, the rod fist round the seat in front of its hip, the
 * other hand on the reel's knob beside it, both elbows bent and in at the sides; seated (and the first-person eye's
 * base) the fist over the lap. The rod's carry angle (rad, third person standing): pitch < 0 raises it, swing + turns
 * the tip out from the body (the rod hand is on the +x side): here across the front, about 40 degrees up toward the
 * other shoulder and out past it, the butt out beside the rod hand's hip, so the rod never stands up by the head.
 */
const CARRY = [0.13, 0.98, 0.26], CARRY_SEAT = [0.28, 1.0, 0.2], CARRY_PITCH = -0.06, CARRY_SWING = -1.2;
/**
 * The key poses while fishing (third person, standing, and the shadow's; Player._keyPose): at, the rod fist's hold
 * (angler space, m) out in front of the belly, near the middle, at the waist, clear of the jacket; p and s, the rod's
 * pitch and swing (rad) on top of the rig's (s < 0 turns the tip in across the front). As an angler holds it: the reel
 * under the rod in front of the belly, the rod pointing forward and out with its butt back along the inside of the rod
 * forearm and past the hip (Player._buttSwing turns it further if the butt would still meet the body), both elbows down
 * by the sides, so the other hand comes to the knob from its own side, low, and its forearm stays outside the body.
 * ready (waiting, the bite, landed): the fist at the elbow's height, the forearm level and the rod along it about 15
 * degrees up, its tip out over the water; retrieve: the same, winding; fight: the rod lowered from the rig's (its pump
 * and the hook set top out about 45 degrees up instead of standing up over the head); lift: higher still, the fist to the rod hand's side; cast (charge, cast, present): the
 * fist low in front, the rig's strokes as they are.
 */
const KEY = {
  ready: { at: [0.06, 1.125, 0.34], p: 0.44, s: -0.44 },
  retrieve: { at: [0.06, 1.125, 0.34], p: 0.42, s: -0.42 },
  fight: { at: [0.07, 1.1, 0.33], p: 0.4, s: -0.36 },
  lift: { at: [0.14, 1.13, 0.3], p: 0, s: -0.04 },
  cast: { at: [0.12, 1.0, 0.3], p: 0, s: 0 },
};
/**
 * Steering (A/D in the fight; Player._steerSweep): the rod sweeps low and out to that side, the butt back by the hip.
 * elev: the rod's rise (rad above level) at full sweep, and pump: how much of the rig's pump and wind stays on it (per rad
 * of the rig's pitch off mean); azim: how far round it points (rad from straight ahead) to the left [0] and the right [1];
 * hold: the fist's move (angler space, m, before the chest's turn) to the left and the right: out that way and up, so
 * the forearm runs along the butt instead of the wrist bending round it. First person (fp...): the
 * same for the eye's own hold, so the rod lies off to the side of the view, lower. w: the sweep's spring (rad/s);
 * letGo: how fast (per s) the rod rises again once the sweep eases off.
 */
const STEER = {
  elev: 0.38, pump: 0.4, mean: -0.75, azim: [0.95, 1.05], hold: [[0.3, 0.0, 0.12], [-0.12, 0.06, 0.04]],
  fpElev: 0.35, fpAzim: [0.85, 0.8], fpHold: [[0.05, -0.06, -0.01], [-0.03, -0.04, 0.0]], w: 7, letGo: 2.5,
};
/** The key pose's spring (rad/s): changing state (ease, settles in about 0.6 s), and into the charge, cast and fight (quicker). */
const KEY_W = { ease: 7, cast: 14 };
/** Seated (the boat): the fishing hold moved this far, higher and out over the rod hand's thigh, clear of the lap (m). */
const SEAT_SHIFT = [0.08, 0.05, -0.04];
/**
 * Seated, fishing: the rod's tip turned this much further in across the front and raised (rad), so seen from behind
 * (the boat's camera) it shows out past the head instead of straight over the bow behind the body (as much of it as the key pose
 * turns its own way: none for the cast's straight strokes).
 */
const SEAT_SWING = -0.35, SEAT_PITCH = -0.16;
/** The hold rises (m per rad) and comes back (m per rad) as the chest leans back (FishingPose.pitch). */
const CHEST_LEAN = [0.25, 0.08];
/**
 * The carry's sway: this share of the clip's own arm swing about its mean (eased over SWAY_LAG s), at most SWAY_MAX m.
 */
const SWAY = 0.3, SWAY_MAX = 0.05, SWAY_LAG = 0.6;
/** The rod coming up to fish and going back to the carry: the spring's rate (rad/s; settles in about 0.6 s). */
const ACTIVE_W = 8;
/** First person, the empty other hand: held back by the side, its swing forward past SIDE_Z (m) cut by SIDE_HOLD. */
const SIDE_Z = 0.03, SIDE_HOLD = 0.8;
/**
 * Grips on the rod; there the elbow goes this far (0..1) toward where the forearm runs on straight from the fist,
 * and the forearm takes this share of the fist's roll about it (the rest stays in the wrist).
 */
const ON_ROD = new Set(['rod', 'rear', 'fore']), ROD_ELBOW = 0.6, ROD_TWIST = 0.65;
/** The reel knob's pinch (RealAngler.knobReach): the elbow all the way to the straight wrist, most of the roll in the forearm. */
const ON_KNOB = new Set(['knob']), KNOB_ELBOW = 1, KNOB_TWIST = 0.85;
/**
 * The other arm's elbow pole (reach's face.pole: out, up, ahead) on and near the rod (NEAR_POLE: down by the side, as the
 * clip's arm hangs), and RealAngler reach's own one (FAR_POLE: out, down and well back) it eases to elsewhere.
 */
const NEAR_POLE = new Set(['knob', 'rear', 'fore', 'free']), OFF_POLE = [0.35, -1, -0.15], FAR_POLE = [0.8, -0.6, -1.2];
/**
 * The rod fist's elbow and roll (as ROD_ELBOW, ROD_TWIST): the forearm runs on nearly in line with the wrist, the butt
 * along it (rodFrame), and it takes most of the fist's roll, so the wrist itself hardly twists.
 */
const ROD_ELBOW_R = 0.6, ROD_TWIST_R = 0.85;
/** The other arm's elbow pole through the cast (Player._armL): down and well ahead, a little out. */
const CAST_POLE = [0.15, -0.5, 1.0];
/** ... and how much of its elbow's way along the forearm on the rod (ROD_ELBOW) gives way to that pole through the cast. */
const CAST_ELBOW = 0.85;
/** The rod arm's elbow pole (RealAngler reach's face.pole: out, up, ahead): down by the side, a little out and back. */
const ROD_POLE = [0.25, -1, -0.25];
/**
 * The rod's butt as Player._clearButt keeps it out of the body (rod space, m): from `from` behind the reel seat (the
 * back of the fist) to the end cap at `to`, and its radius with a little room; front: how plainly in front of the torso
 * (the push's forward share) a butt must be to be pushed straight out, else it goes out past the rod hand's hip.
 */
const BUTT = { from: 0.07, to: 0.37, r: 0.03, front: 0.35 };
/** How far the rod fist's middle sits behind the reel seat's (m, along the rod): two fingers in front of the reel's stem, two behind. */
const SEAT_BACK = 0.032;
/** The rod hand's side of the body (angler space x sign): the rod is in the person's left hand, Character.js's +x "right". */
const RS = 1;
/**
 * The torso the rod's butt is turned clear of (Player._buttSwing), from the Spine bone (angler space, m): its middle x
 * and z, half width, depth in front and behind, bottom and top (each a butt's thickness wider than the jacket); at, the
 * points tested along the butt (m behind the reel seat); most, the most turn (rad).
 */
/**
 * The hood the rod keeps clear of (Player._hoodSwing): a ball r (m) round the head bone raised up (m), tested along
 * the blank out to reach (m) from the fist; the turn searched in steps up to most (rad).
 */
const HOOD = { r: 0.19, up: 0.06, reach: 2.0, step: 0.03, most: 1.2 };
const BUTT_TORSO = { x: 0.0, z: 0.04, half: 0.225, front: 0.19, back: 0.19, bottom: -0.25, top: 0.3, at: [0.2, 0.28, 0.37], most: 0.8 };
const _be = new THREE.Euler(), _bd = new THREE.Vector3(), _bq = new THREE.Vector3();
/**
 * Capsules round the angler's body for the butt (Player._bodyCaps): from bone a (lowered by down, m) to bone b, radius
 * r (m); sx squeezes x (the body's width) so a round capsule fits a torso wider than deep.
 */
const BODY_CAPS = [
  { a: 'Hips', b: 'Spine1', r: 0.16, sx: 0.8, down: 0.08 },
  { a: 'Spine1', b: 'Neck', r: 0.15, sx: 0.9 },
  { a: 'LeftUpLeg', b: 'LeftLeg', r: 0.105 },
  { a: 'RightUpLeg', b: 'RightLeg', r: 0.105 },
];
/** The rod slung across the back (angler space). */
const SLUNG = new THREE.Vector3(0.16, 0.98, -0.21);
/**
 * Shoulder (upper-arm bone) to grip, the most each arm is asked to reach (m): a little short of straight; and the least
 * for the rod hand (the arm never folded up with the fist at the shoulder, where the elbow has no steady place).
 */
const REACH_R = 0.47, REACH_L = 0.44, REACH_R_MIN = 0.16;
/** The other arm's most reach to the reel handle's hub (m): the knob goes round it, a crank's length further at most. */
const REACH_KNOB = 0.52;
/**
 * The rod arm's elbow (RealAngler SWIVEL): the most its way round the shoulder-wrist line turns (rad/s), holding the
 * rod (hold) and in the cast's wind-up and whip (free); eased between at `ease` a second.
 */
const SWIVEL_TURN = { hold: 3.6, free: 40, ease: 6 };
/** The other hand's grips along the rod from the reel seat (m, rod space). */
const GRIP_Z = { rear: -0.21, fore: 0.17 };
/** Springs (rad/s): the rod's pitch, its swing, and the solved hold the rod fist reaches for (a light one). */
const PITCH_W = 24, SWING_W = 10, SEAT_W = 20;
/** The same over the rig's own smoothed pitch and swing. */
const RIG_W = 45;
/** Line wound in per turn of the crank (m), and the fight's reel-in speed for the older call (FishFight REEL_SPEED). */
const LINE_PER_TURN = 0.75, REEL_SPEED = 2.6;
/**
 * The other hand: how long a new grip must be wanted before it moves (s), longer for leaving the reel knob (a
 * Space tap in the fight); seconds into the cast when it leaves the butt for the reel knob (the follow-through nearly over).
 */
const SWITCH_HOLD = 0.08, KNOB_LEAVE = 0.3, CAST_FREE = 0.4;
/** Grips that are far from the rod (a longer, slower move to or from them). */
const FAR = new Set(['free', 'fish', 'tiller', 'bag']);
/** Rig states with no line to pull on the rod, and states that keep the rod up in front (both hands). */
const NO_LINE = new Set(['idle', 'charge', 'present']);
const ROD_UP = new Set(['charge', 'cast', 'wait', 'bite', 'fight', 'lift', 'present', 'landed', 'retrieve']);
/**
 * Fish in hand (angler space; the off hand is on the -x side), held up head first. Third person: the hand's point
 * and the fish's head way (up, leaning a little out and forward). First person: ahead of the eyes, to the off-hand
 * side, below the eye line (m); the arm's reach keeps it from going further.
 */
const FISH_TP = { at: [-0.44, 1.3, 0.16], dir: [-0.42, 0.9, -0.08], catch: [-0.13, 1.2, 0.44], catchDir: [-0.1, 0.95, 0.3] };
/**
 * First person, from the eye along the view (ahead, to the off-hand side, below the view's line; m) and the fish's
 * head way as [up, ahead, toward the middle]: catch = taken beside the rod at the lift's end, hold = shown low and
 * to the off-hand side at arm's length (the forearm in view), leaning in toward the middle with its side to the eyes.
 */
const FISH_FP = {
  catch: { ahead: 0.42, side: 0.12, down: 0.2, dir: [0.75, 0.6, 0.0] },
  hold: { ahead: 0.46, side: 0.25, down: 0.2, dir: [0.5, 0.72, 0.42] },
};
/** The fish's body the fist closes round (m); the furthest the hand reaches out with it (shoulder to grip, m). */
const FISH_R = 0.03, FISH_REACH = 0.46;
/** Seconds to raise the fish from the catch beside the rod to where it is shown. */
const FISH_RAISE = 0.5;
/** Lift progress (0..1) at which the off hand leaves the reel to take the fish. */
const LIFT_REACH = 0.4;
/** Put away: the hand carries the fish down to the bag at the off-hand hip (angler space), nearly closed, at this speed. */
const BAG_AT = [-0.21, 1.0, 0.1], BAG_R = 0.012, BAG_SPEED = 1.5;
/** Seconds into 'landed' the hand stays on its way to the bag before going back to the rod. */
const BAG_HAND = 0.45;
/** First person: the most the body's facing trails a mouse turn (rad). */
const FP_LAG = 0.3;
/** First person: seconds for the body to start following the view again (after fishing). */
const FP_TURN_IN = 0.5;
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
const _rs = new THREE.Vector3(), _m3 = new THREE.Matrix3(), _holdF = new THREE.Vector3(), _fe3 = new THREE.Vector3();

const _holdT = new THREE.Vector3(), _holdE = new THREE.Vector3(), _sw = new THREE.Vector3(), _sp3 = new THREE.Vector3();
const _ru = new THREE.Vector3(), _gf = new THREE.Vector3(), _ltf = new THREE.Vector3();
const _rd = new THREE.Vector3(), _gd = new THREE.Vector3(), _lw = new THREE.Vector3(), _lo = new THREE.Vector3(), _a3 = new THREE.Vector3();
const _lt = new THREE.Vector3(), _ltd = new THREE.Vector3(), _lt2 = new THREE.Vector3(), _ltd2 = new THREE.Vector3();
const _fw = new THREE.Vector3(), _rt = new THREE.Vector3(), _go = new THREE.Vector3(), _gs = new THREE.Vector3();
const _oa = new THREE.Vector3(), _ob = new THREE.Vector3(), _fx = new THREE.Vector3(), _fy = new THREE.Vector3(), _fz = new THREE.Vector3();
const _q2 = new THREE.Quaternion(), _kf = new THREE.Vector3(), _pole = new THREE.Vector3(), _pole2 = new THREE.Vector3();

const ease = (s) => s * s * (3 - 2 * s);
const lerp = (a, b, k) => a + (b - a) * k;
const smooth01 = (x) => ease(Math.min(1, Math.max(0, x)));

/** One step of a critically damped spring toward `to` (implicit, stable at any dt). Returns the value; _sp.v the velocity. */
function spring(x, v, to, w, dt) {
  const f = 1 + 2 * dt * w, hww = dt * w * w, hhww = dt * hww, det = 1 / (f + hhww);
  _sp.v = (v + hww * (to - x)) * det;
  return (f * x + dt * v + hhww * to) * det;
}
const _sp = { v: 0 };

/**
 * The spring above on a vector, in place; snap: jump straight to `to`. most: the fastest it moves (m/s; the step is
 * x + dt * v, so the speed is cut and the step taken again from where it was).
 */
function springV(x, v, to, w, dt, snap = false, most = Infinity) {
  if (snap) { x.copy(to); v.set(0, 0, 0); return x; }
  for (const k of ['x', 'y', 'z']) { spring(x[k], v[k], to[k], w, dt); v[k] = _sp.v; }
  const s = v.length();
  if (s > most) v.multiplyScalar(most / s);
  return x.addScaledVector(v, dt);
}

/** The closest points c1 on segment p1-q1 and c2 on segment p2-q2 (Ericson, Real-Time Collision Detection 5.1.9). */
function segSeg(p1, q1, p2, q2, c1, c2) {
  const d1 = _sd1.copy(q1).sub(p1), d2 = _sd2.copy(q2).sub(p2), r = _sr.copy(p1).sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a < 1e-10 && e < 1e-10) { c1.copy(p1); c2.copy(p2); return; }
  if (a < 1e-10) { s = 0; t = THREE.MathUtils.clamp(f / e, 0, 1); }
  else {
    const c = d1.dot(r);
    if (e < 1e-10) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); }
    else {
      const b = d1.dot(d2), den = a * e - b * b;
      s = den > 1e-10 ? THREE.MathUtils.clamp((b * f - c * e) / den, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((b - c) / a, 0, 1); }
    }
  }
  c1.copy(p1).addScaledVector(d1, s); c2.copy(p2).addScaledVector(d2, t);
}
const _sd1 = new THREE.Vector3(), _sd2 = new THREE.Vector3(), _sr = new THREE.Vector3();
const _b0 = new THREE.Vector3(), _b1 = new THREE.Vector3(), _c0 = new THREE.Vector3(), _c1 = new THREE.Vector3();
const _c2 = new THREE.Vector3(), _c3 = new THREE.Vector3(), _cb = new THREE.Vector3(), _cc = new THREE.Vector3();
const _cn = new THREE.Vector3(), _bp = new THREE.Vector3();

/** Turn p (angler space) about the vertical line through `about` by a (rad; + turns +z toward +x). */
function turnAbout(p, about, a) {
  const x = p.x - about.x, z = p.z - about.z, c = Math.cos(a), s = Math.sin(a);
  p.x = about.x + x * c + z * s; p.z = about.z - x * s + z * c;
}

/** p brought within r of `from` (in place), and no nearer than least. */
function clampReach(p, from, r, least = 0) {
  const d = p.distanceTo(from);
  if (d > r) p.sub(from).multiplyScalar(r / d).add(from);
  else if (d < least && d > 1e-6) p.sub(from).multiplyScalar(least / d).add(from);
  return p;
}

/** A grip bone's point and the way its handle runs (axis in the bone's space, default +y), in the space `inv` maps world into. */
function gripLocal(grip, inv, at, dir, axis = null) {
  grip.updateWorldMatrix(true, false);
  at.setFromMatrixPosition(grip.matrixWorld).applyMatrix4(inv);
  if (axis) dir.copy(axis); else dir.set(0, 1, 0);
  dir.transformDirection(grip.matrixWorld).transformDirection(inv);
}

/** 0..1: how far a HandBlend is on a grip in the set `on` (eased along its move between grips). */
function blendOn(B, on) {
  const a = on.has(B.from) ? 1 : 0, b = on.has(B.mode) ? 1 : 0;
  return a === b ? b : a + (b - a) * ease(B.s);
}

/** A grip bone's thumb side (top: its own space, RealAngler.gripFrame) in the space `inv` maps world into. */
function gripFace(grip, top, inv, out) {
  return out.copy(top).transformDirection(grip.matrixWorld).transformDirection(inv);
}

/** The fist's thumb side (face) turned the shortest way from a handle running along `from` to one along `to`. */
function turnedFace(from, face, to, out) {
  _qf.setFromUnitVectors(_fa2.copy(from).normalize(), _fb2.copy(to).normalize());
  return out.copy(face).applyQuaternion(_qf);
}
const _qf = new THREE.Quaternion(), _fa2 = new THREE.Vector3(), _fb2 = new THREE.Vector3();

function saveArms(bones, into) { bones.forEach((b, i) => (into[i] ||= new THREE.Quaternion()).copy(b.quaternion)); }
function loadArms(bones, from) {
  bones.forEach((b, i) => b.quaternion.copy(from[i]));
  bones[0].updateMatrixWorld(true); bones[3].updateMatrixWorld(true);   // each side's upper arm carries the rest
}

/**
 * One hand moving between grips. request() names the grip wanted; it is taken once it has been wanted for `hold`
 * seconds. step() gives the point to reach (outAt) and the way the handle runs (outDir): a short arc from where the
 * hand was, leaving at the speed it had (a cubic Hermite, so even a move cut short by another never jerks), lifted
 * a little on the way, and landing on the grip's live point (a turning knob, a rocking tiller). record() takes
 * where the hand really ended up after the IK. All in angler space.
 */
class HandBlend {
  constructor() {
    this.mode = null; this.from = null; this.want = null; this.wait = 0;
    this.t = 0; this.dur = 0; this.seen = false;
    this.p0 = new THREE.Vector3(); this.v0 = new THREE.Vector3(); this.d0 = new THREE.Vector3(0, 1, 0);
    this.at = new THREE.Vector3(); this.vel = new THREE.Vector3(); this.dir = new THREE.Vector3(0, 1, 0);
    this.outAt = new THREE.Vector3(); this.outDir = new THREE.Vector3(0, 1, 0);
    // the fist's roll about what it holds: where its thumb side faces (RealAngler.gripFrame's top)
    this.f0 = new THREE.Vector3(1, 0, 0); this.face = new THREE.Vector3(1, 0, 0); this.outFace = new THREE.Vector3(1, 0, 0);
  }

  /** 0..1 along the current move (1 = on the grip). */
  get s() { return this.dur > 0 ? Math.min(1, this.t / this.dur) : 1; }
  get done() { return this.s >= 1; }

  /** Returns true when the grip changed this frame. */
  request(mode, dt, hold) {
    if (mode === this.mode) { this.want = mode; this.wait = 0; return false; }
    if (mode !== this.want) { this.want = mode; this.wait = 0; }
    this.wait += dt;
    if (this.seen && this.mode !== null && this.wait < hold) return false;
    this.from = this.mode ?? mode; this.mode = mode; this.wait = 0;
    this.t = 0; this.dur = this.seen ? -1 : 0;   // -1: timed from the distance at the first step
    return true;
  }

  /**
   * far: a move to or from a grip away from the rod (slower), at about `speed` m/s at its fastest. liveFace: where
   * the fist's thumb side faces on the grip (eased over like the direction).
   */
  step(dt, live, liveDir, far, speed = FAR_SPEED, liveFace = null) {
    if (this.dur < 0) {
      this.p0.copy(this.at); this.v0.copy(this.vel).clampLength(0, 1.5); this.d0.copy(this.dir); this.f0.copy(this.face);
      const d = this.at.distanceTo(live);
      // between grips on the rod: quick (the reel in about 0.15 s); to or from a grip off the rod: paced so the
      // hand's top speed stays near FAR_SPEED
      this.dur = far ? THREE.MathUtils.clamp(1.5 * d / speed, 0.2, 0.6) : THREE.MathUtils.clamp(0.1 + d * 0.35, 0.12, 0.2);
      this.t = 0;
    } else this.t += dt;
    const s = this.s;
    if (s >= 1) { this.outAt.copy(live); this.outDir.copy(liveDir); if (liveFace) this.outFace.copy(liveFace).normalize(); return; }
    // (the fist turns from its old way to the new one as one even rotation: the held thing's way and the thumb side
    // together, so it never flips over partway as two separately eased directions can when they pass opposite ways)
    const e = ease(s);
    if (liveFace) {
      gripTurn(this.d0, this.f0, _hq0); gripTurn(liveDir, liveFace, _hq1);
      _hq0.slerp(_hq1, e);
      this.outFace.set(1, 0, 0).applyQuaternion(_hq0);
      this.outDir.set(0, 1, 0).applyQuaternion(_hq0);
    } else {
      _hq0.setFromUnitVectors(_hv0.copy(this.d0).normalize(), _hv1.copy(liveDir).normalize());
      this.outDir.copy(_hv0).applyQuaternion(_hq1.identity().slerp(_hq0, e));
    }
    const s2 = s * s, s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = 3 * s2 - 2 * s3;
    this.outAt.copy(this.p0).multiplyScalar(h00).addScaledVector(this.v0, h10 * this.dur).addScaledVector(live, h01);
    this.outAt.y += Math.sin(Math.PI * s) * Math.min(ARC_UP, this.p0.distanceTo(live) * 0.2);
  }

  record(at, dir, dt, face = null) {
    if (this.seen && dt > 0) this.vel.copy(at).sub(this.at).divideScalar(dt); else this.vel.set(0, 0, 0);
    this.at.copy(at); this.dir.copy(dir); this.seen = true;
    if (face) this.face.copy(face);
  }
}
const _hq0 = new THREE.Quaternion(), _hq1 = new THREE.Quaternion(), _hv0 = new THREE.Vector3(), _hv1 = new THREE.Vector3(), _hv2 = new THREE.Vector3(), _hm = new THREE.Matrix4();
/** The fist's turn (into out) with the held thing along +y (dir) and the thumb side along +x (face, taken across dir). */
function gripTurn(dir, face, out) {
  const y = _hv0.copy(dir).normalize(), x = _hv1.copy(face).addScaledVector(y, -face.dot(y));
  if (x.lengthSq() < 1e-8) x.set(Math.abs(y.x) < 0.9 ? 1 : 0, Math.abs(y.x) < 0.9 ? 0 : 1, 0).addScaledVector(y, -(Math.abs(y.x) < 0.9 ? y.x : y.y));
  x.normalize();
  return out.setFromRotationMatrix(_hm.makeBasis(x, y, _hv2.crossVectors(x, y)));
}
/**
 * An arm handed back to the clip's own pose (a hand let go to hang free) eases into it over LET_GO s from where it was
 * last posed, instead of jumping to the clip's arm in a frame. posed: the arm was posed (reach) this frame.
 */
function letGo(c, hand, all, dt, posed) {
  const side = c._side?.[hand], B = c.bones;
  if (!side || !B[side + 'Arm']) return;
  const bones = [B[side + 'Arm'], B[side + 'ForeArm'], B[side + 'Hand']];
  const st = all[hand] || (all[hand] = { q: bones.map(() => new THREE.Quaternion()), k: 1 });
  if (posed) { bones.forEach((b, i) => st.q[i].copy(b.quaternion)); st.k = 0; return; }
  if (st.k >= 1) return;
  st.k = Math.min(1, st.k + dt / LET_GO);
  const e = ease(st.k);
  bones.forEach((b, i) => { _lgq.copy(b.quaternion); b.quaternion.copy(st.q[i]).slerp(_lgq, e); });
  bones[0].updateMatrixWorld(true);
}
/** How long an arm let go eases into the clip's own (s). */
const LET_GO = 0.25, _lgq = new THREE.Quaternion();
/** An arm left to the clip's own pose: its turn out of the body (RealAngler._clearArm) starts again from none. */
function clearDone(c, hand, pose = '') { const k = c._side?.[hand] + pose; if (c._clear && c._clear[k]) c._clear[k] = 0; }
/** The most a hand's path lifts between grips (m). */
const ARC_UP = 0.04;
/** Top speed of a hand moving to or from a grip off the rod (m/s). */
const FAR_SPEED = 1.15;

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
