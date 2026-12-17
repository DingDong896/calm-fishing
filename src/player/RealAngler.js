import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadGLTF } from '../core/loadModel.js';
import { FishingPose } from './fishingPose.js';

/**
 * The photoreal angler: a rigged, animated person in a navy hooded rain jacket, canvas trousers and
 * lace-up boots (public/models/angler_real.glb, built by tools/blender/angler_base.py and then
 * tools/blender/angler_build.py from the CC0 MakeHuman base mesh and skin).
 *
 *   await loadRealAngler();               // once, during the start-up preload
 *   const angler = createRealAngler();    // or null when the model did not load
 *
 * It offers the same small interface as Character.js, so Player.js can swap it in:
 *   angler.root                    Group to add to the player object (feet at y = 0, facing +z)
 *   angler.seated                  true: the sitting clip (the seat contact is SEAT_CONTACT above the origin,
 *                                  so BoatMode puts the hips at seat.y - SEAT_CONTACT)
 *   angler.animate(dt, speed)      idle / walk / run picked and speed-matched from the ground speed (m/s)
 *   angler.reach({ right, left })  put the hands on points given in root space (null = the clip's own arm pose)
 *   angler.setBodyVisible(v)       false for first person: the head and hood are left out of the eye's view
 *                                  (fpClip each frame), arms and body stay; shadows keep the whole person
 * Extras:
 *   angler.steering = true         while seated: the right hand rests on a tiller (clip sit_tiller)
 *   angler.play('chop' | 'cast')   a one-shot clip on top of the base pose; returns its duration (s)
 *   angler.fishing(rig, dt)        the body while fishing, from the FishRig snapshot: the cast and reel clips on
 *                                  the upper body, breathing, the hook-set yank, the lean in the fight, the lift
 *                                  and showing the fish (fishingPose.js). Call it every frame after animate()
 *                                  and before reach() (rig null when not fishing: it eases out); see fishing()
 *   angler.captureOuterPose()      the arms as posed now are what the shadow and the water's reflection show
 *                                  this frame; reach() again for the eye's own view (first person)
 *   angler.turnWrist(hand, axis, a) cock the wrist: turn the hand by a (rad) about an axis in its own space
 *   angler.socket('right'|'left')  the hand's grip bone: add a rod, axe or tiller grip to it (its +y runs
 *                                  along the held object, the origin is the middle of the fist)
 *   angler.grip(hand, radius, pinch, thumb)
 *                                  close that hand round a handle of this radius (m); 0 / null = a relaxed,
 *                                  empty hand (a loose fist while running). pinch: a small knob held in thumb,
 *                                  index and middle finger, ring and little finger curled loosely. The fingers wrap the handle and the socket moves to its axis,
 *                                  so a thick rod grip sits on the palm instead of inside it. Call it before
 *                                  reach() whenever what the hand holds changes (it eases over ~0.1 s).
 *                                  hand: 'right' / 'left', or the bone side 'Right' / 'Left'. thumb: a rod hand,
 *                                  the thumb along the top of the handle toward the rod's tip and the index finger
 *                                  forward along its side, curling under ahead of the other three (layAlong).
 *   angler.gripFrame(hand)         how the closed fist sits on a handle (thumb side, index side): see gripFrame()
 *
 * Hands: 'right' / 'left' are the person's own hands. Facing +z, the right hand is on the -x side.
 * (Character.js calls its +x hand "right"; createRealAngler({ hands: 'game' }) keeps that mapping.)
 * Skeleton: standard humanoid names (Hips, Spine, Spine1, Spine2, Neck, Head, LeftShoulder, LeftArm,
 * LeftForeArm, LeftHand, LeftHandGrip, LeftUpLeg, LeftLeg, LeftFoot, LeftToeBase, and Right...).
 * Clips: idle, walk, run, sit, sit_tiller, cast, reel, chop.
 */

let SRC = null;

export async function loadRealAngler(url = `${import.meta.env?.BASE_URL ?? '/'}models/angler_real.glb`) {
  try {
    const gltf = await loadGLTF(url);
    SRC = { scene: gltf.scene, clips: gltf.animations };
  } catch (e) {
    console.warn('Real angler not loaded', e);
  }
  return !!SRC;
}

export const realAnglerLoaded = () => !!SRC;

/** Seat contact height above the model origin in the sit clips. */
export const SEAT_CONTACT = 0.78;
/** Ground speed (m/s) each locomotion clip was made for. */
export const CLIP_SPEED = { walk: 1.35, run: 4.0 };
/** Above this ground speed (m/s) the angler runs: the game's 4 m/s pace is a jog, its 8 m/s a sprint. */
const RUN_FROM = 2.6;
/** Seconds into 'chop' when the blade lands (matches Player._updateAxe). */
export const CHOP_HIT = 0.42;

const ONCE = new Set(['cast', 'chop']);
/** How far look() turns the head (rad): either side, up, down. */
const LOOK = { yaw: 1.2, up: 0.6, down: 0.7 };
/** A grip's face (reach) rolls the hand fully once it is this far off the held thing's way (the sine), none below the first. */
const FACE_DEF = [0.1, 0.3];
/** How far past half a turn (rad from straight) a hand's roll on the forearm is followed the way it went before it flips. */
const TWIST_WRAP = 1.2 * Math.PI;
/** The most the forearm's roll along its length changes (rad/s), see RealAngler._steadyFore. */
const FORE_ROLL = 7;
/**
 * A hand on a reel's knob (knobReach): pole, where the elbow would rather be (root space for the person's left arm: down
 * and out; mirrored for the right); keep, how much that weighs, and tiltW, how much each radian of the hand's tilt left
 * over weighs; step, the most the elbow's place goes round in a frame (rad); tilt, how far the knob may lean in the pinch
 * before the wrist bends (rad); rollFrom .. rollTo, how far (the sine of the angle) the knob's axis and the hand's must be
 * off the forearm's line for the hand to be rolled about it to line them up (eased in between), along, what a forearm
 * nearer the knob's axis than rollTo costs (at most, lying along it), roll, how fast that roll may go (rad/s), and most,
 * the most it goes either way from the clip hand's own (rad); body, the torso as an upright elliptic column (root space, m: its middle x and z, half
 * width, depth in front and behind, from bottom to top) that the upper arm's lower part, the elbow and the forearm, each
 * limb thick, are kept out of, at cost (per unit of depth, as a share of the column's size, summed over BODY_PTS).
 */
const KNOB_ARM = { pole: [0.55, -1, -0.2], keep: 2, tiltW: 0.2, step: 0.06, tilt: 0.35, rollFrom: 0.15, rollTo: 0.45, along: 3, roll: 5, most: 1.75,
  body: { x: 0.015, half: 0.195, z: 0.05, front: 0.16, back: 0.16, limb: 0.045, bottom: 0.84, top: 1.3, cost: 60 } };
/**
 * The torso the arms are kept out of (RealAngler._clearArm), measured on the jacket: an upright elliptic column, its
 * middle x across and z forward of the Spine1 bone in the chest's own frame (m), its half width, its depth in front and
 * behind, from bottom to top (m from Spine1's height); limb, an arm's thickness about its bones; from, how deep the arm
 * may be (summed over its test points, as a share of the column) before it is turned out; cost, what depth weighs against
 * keep (per radian of turn) when the way out is chosen; rate, the most the turn changes (rad/s); most, the most turn
 * either way (rad), tried in steps steps each way; stay, what each radian away from the last frame's turn weighs.
 */
const TORSO = { x: 0, z: 0.035, half: 0.195, front: 0.16, back: 0.16, limb: 0.04, bottom: -0.28, top: 0.17, from: 0.03, cost: 30, keep: 0.3, rate: 6,
  most: 0.55 * Math.PI, steps: 11, stay: 0.4 };
/** A rotation q's turn about the unit axis v (rad, -pi..pi): its twist part. */
function twistAbout(q, v) { const a = 2 * Math.atan2(q.x * v.x + q.y * v.y + q.z * v.z, q.w); return Math.atan2(Math.sin(a), Math.cos(a)); }
const _cM = new THREE.Matrix4(), _cC = new THREE.Vector3(), _cA = new THREE.Vector3(), _cP = new THREE.Vector3(), _cF = new THREE.Vector3();
const _cR = new THREE.Vector3(), _cS = new THREE.Vector3(), _cE = new THREE.Vector3(), _cW = new THREE.Vector3(), _cX = new THREE.Vector3();
const _cQ = new THREE.Vector3(), _cQ2 = new THREE.Vector3(), _cK = new THREE.Quaternion(), _cU = new THREE.Quaternion(), _cT = new THREE.Quaternion();
/** Where the knob arm is tested against the body (KNOB_ARM.body): 0..1 down the upper arm's lower part, 1..2 the forearm. */
const BODY_PTS = [0, 0.5, 1, 1.25, 1.5, 1.75];
/**
 * A rod arm's elbow (reach's face.swivel, see _solveArm): drawn toward where the forearm runs on straight back from the
 * fist only as far as that place is off the shoulder-wrist line (from .. to: its distance off it over the forearm's
 * length, eased in between), and turned round that line from the pole's way (down, out and back) up to free (rad); past
 * that more and more slowly up to most, so the elbow never goes up and in across the chest (held that far round, the wrist
 * bends instead), nor drops back as the way wanted passes the far side (it is followed on from last frame's, wound round
 * up to wind either way, not across the far side). A number for swivel is the most the elbow's turn changes (rad/s).
 */
const SWIVEL = { from: 0.15, to: 0.4, free: 1.8, most: 2.4, wind: 1.5 * Math.PI };
/**
 * The way a swivel arm's elbow hinges (aimArm) follows the arm's own bend once that is bent past from (its sine), by
 * up to ease a step (all of it from to on): the clips' small and changing bends never swing the upper arm's roll round.
 */
const ARM_PLANE = { from: 0.1, to: 0.4, ease: 0.15 };

export function createRealAngler(opts) {
  return SRC ? new RealAngler(opts) : null;
}

const _S = new THREE.Vector3(), _E = new THREE.Vector3(), _W = new THREE.Vector3(), _G = new THREE.Vector3();
const _T = new THREE.Vector3(), _Tw = new THREE.Vector3(), _P = new THREE.Vector3(), _d = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _qp = new THREE.Quaternion();
const _qw = new THREE.Quaternion(), _y = new THREE.Vector3(), _c = new THREE.Vector3(), _dir = new THREE.Vector3(), _F = new THREE.Vector3();
const _S2 = new THREE.Vector3();
const _V = new THREE.Vector3(), _M = new THREE.Matrix4(), _M2 = new THREE.Matrix4();
const _kK = new THREE.Vector3(), _kT = new THREE.Vector3(), _kO = new THREE.Vector3(), _kP = new THREE.Vector3(), _kW = new THREE.Vector3();
const _kv = new THREE.Vector3(), _kd = new THREE.Vector3(), _kc = new THREE.Vector3(), _kr = new THREE.Vector3(), _ku = new THREE.Vector3();
const _kn = new THREE.Vector3(), _kE = new THREE.Vector3(), _kf = new THREE.Vector3(), _kx = new THREE.Vector3();
const _kQ = new THREE.Quaternion(), _kq = new THREE.Quaternion(), _kQ0 = new THREE.Quaternion(), _kM = new THREE.Matrix4();

export class RealAngler {
  constructor({ hands = 'anatomical' } = {}) {
    this.root = new THREE.Group();
    this.model = cloneSkinned(SRC.scene);
    this.root.add(this.model);
    this.bones = {};
    // first person: a sphere round the head that the view does not draw (see fpClip), shared by every material
    // uFpBones: skeleton indices of the neck and head; what they carry (head, hood, collar) is left out too
    this._clip = { uFpCenter: { value: new THREE.Vector3() }, uFpR: { value: 0 }, uFpBones: { value: new THREE.Vector2(-9, -9) } };
    const skins = [];
    this.model.traverse((o) => {
      if (o.isBone) this.bones[o.name] = o;
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false; // skinned: the bind-pose bounds do not follow the poses
        o.material = Array.isArray(o.material) ? o.material.map((m) => fpClipMaterial(m, this._clip)) : fpClipMaterial(o.material, this._clip);
        if (o.isSkinnedMesh) {
          const list = o.skeleton.bones.map((b) => b.name);
          this._clip.uFpBones.value.set(list.indexOf('Neck'), list.indexOf('Head'));
          skins.push(o);
        }
      }
    });
    this._outer = { on: false, skins: [] };   // the outer pose (captureOuterPose), per skeleton
    for (const o of skins) this._outerSkin(o);
    // the person's right hand is on the -x side; 'game' maps Character.js's +x "right" hand instead
    const swap = hands === 'game';
    this._side = { right: swap ? 'Left' : 'Right', left: swap ? 'Right' : 'Left' };
    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = {};
    // fishing (fishing()): the upper body's layers, worked out by FishingPose; the clips are made for a rod in
    // the person's right hand, so they are mirrored when the rod is in the left ('game')
    this.pose = new FishingPose();
    this.pose.rodSide = this._side.right === 'Left' ? 1 : -1;
    this._layer = upperLayer(this.bones, SRC.clips, swap);
    this._layered = false;     // the bones carry this frame's fishing layers (animate() puts the clip's back first)
    this._fishCalled = false;  // fishing() was called since the last animate()
    this.balanceHand = new THREE.Vector3();   // root space: where the free hand swings out to while casting
    for (const clip of SRC.clips) {
      const a = this.mixer.clipAction(clip);
      if (ONCE.has(clip.name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      this.actions[clip.name] = a;
    }
    this.seated = false;
    this.steering = false;
    this._base = null;
    this._shot = null;
    this._fp = false;
    this.mixer.addEventListener('finished', (e) => {
      if (e.action !== this._shot) return;
      this._shot = null;
      const base = this.actions[this._base];
      if (base) { base.enabled = true; base.setEffectiveTimeScale(1); base.setEffectiveWeight(1); e.action.crossFadeTo(base, 0.2, false); }
      else e.action.fadeOut(0.2);
    });
    // fingers: the clips carry one closed fist; the hands are posed here instead (see grip())
    this._hands = {};
    this._restHand = {};       // the hand bones' rest turn on the forearm (the wrist straight): see _solveArm's twist
    this._fore = {};
    this._twistWas = {};           // per side and pose: the forearm's last turn (root space) and its frame (_steadyFore)
    this._frame = 0;           // animate() calls so far
    this._swivelAt = {};       // per side and pose: the swivel elbow's last wanted way round from the pole (rad, _solveArm)
    this._swivelPhi = {};      // ... and the last turn it was given (rad)
    this._dt = 1 / 60;         // the last animate()'s step (s)
    this._hinge = {};          // per side: the way the elbow bends, in the upper arm's own space (aimArm)
    for (const s of ['Left', 'Right']) {
      const hr = handRig(this.bones, s);
      this._hands[s] = { rig: hr, want: 0, q: hr.list.map((b) => b.quaternion.clone()), at: hr.grip0.clone(), fresh: true, frame: gripFrame(hr), rods: [], oblique: 1 };
      this._restHand[s] = this.bones[`${s}Hand`].quaternion.clone();
    }
    this._setBase('idle', 0);
    this.mixer.update(0);
    this._poseHands(1);
  }

  /**
   * Turn the wrist (hand bone) by angle (rad) about an axis in the hand's own space, on top of the clip, until
   * the next animate(). hand: as for grip().
   */
  turnWrist(hand, axis, angle) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand];
    const bone = this.bones[`${s}Hand`];
    if (this._wrist) bone.quaternion.multiply(this._wrist.q.invert());
    this._wrist = { bone, q: new THREE.Quaternion().setFromAxisAngle(axis, angle) };
    bone.quaternion.multiply(this._wrist.q);
    bone.updateMatrixWorld(true);
  }

  /** Close the hand round a handle of radius r (m), or relax it (0 / null). See the header. */
  grip(hand, r = 0, pinch = false, thumb = false, oblique = 1) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand];
    if (this._hands[s]) { const h = this._hands[s]; h.want = r > 0 ? r : 0; h.pinch = r > 0 && pinch; h.thumb = r > 0 && !pinch && thumb; h.oblique = oblique; }
  }

  /**
   * How a closed fist sits on a handle, in the grip bone's own space: top, the thumb's side across the handle (unit,
   * at right angles to the grip's +y), and tip, +1 when the grip's +y runs out of the fist on the index finger's
   * side (-1 on the little finger's). Holding a rod: +y * tip along the blank toward its tip, top toward the rod's
   * top, so the reel hangs below the fist with its stem between the middle and ring fingers.
   */
  gripFrame(hand) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand];
    return this._hands[s].frame;
  }

  /**
   * How a rod hand (grip(..., thumb)) holds the rod: the handle runs diagonally across the fist, from the index finger's
   * base out toward the rod's tip to the heel of the hand toward the wrist, so the butt lies back under the forearm.
   * In the grip bone's own space: axis, the rod's way toward its tip (unit); top, the thumb's side across it (unit,
   * at right angles to axis). In the hand bone's space: fore, the way the forearm runs (elbow to wrist) for a rod
   * hand's wrist, a little bent toward the little finger (reach's face.fore). tip is always +1 (axis is the tip's way).
   * w (0..1): how much of the diagonal grip (0: square across the fist, as a carried rod hangs from a lowered arm);
   * give grip() the same as its oblique. The frame eases on smoothly between the fist poses' steps (ROD_STEPS), so a
   * changing w turns the rod in the fist evenly (the fingers take each step's pose as it comes).
   */
  rodFrame(hand, w = 1) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand];
    const h = this._hands[s], x = THREE.MathUtils.clamp(w, 0, 1) * ROD_STEPS, i = Math.floor(x), t = x - i;
    const a = this._rodStep(h, i);
    if (t < 1e-4 || i >= ROD_STEPS) return a;
    const b = this._rodStep(h, i + 1), o = h.rodMix || (h.rodMix = { top: new THREE.Vector3(), axis: new THREE.Vector3(), fore: new THREE.Vector3(), tip: 1 });
    o.top.lerpVectors(a.top, b.top, t).normalize();
    o.axis.lerpVectors(a.axis, b.axis, t).normalize();
    o.fore.lerpVectors(a.fore, b.fore, t).normalize();
    o.top.addScaledVector(o.axis, -o.top.dot(o.axis)).normalize();
    return o;
  }

  /**
   * The rod grip's frame (and fist pose) at step i of ROD_STEPS. All the steps are worked out together the first time, and
   * the thumb's side (top) is evened out over the neighbouring steps: it is measured off the closed fingers, whose fit round
   * the handle goes in small jumps, and the rod would otherwise turn in the fist unevenly as the grip changes.
   */
  _rodStep(h, i) {
    if (!h.rods.length) {
      const raw = [];
      for (let j = 0; j <= ROD_STEPS; j++) raw.push(rodFrame(h.rig, j / ROD_STEPS));
      h.rods = raw.map((r, j) => {
        const top = new THREE.Vector3();
        for (let k = Math.max(0, j - 2); k <= Math.min(ROD_STEPS, j + 2); k++) top.add(raw[k].top);
        top.addScaledVector(r.axis, -top.dot(r.axis)).normalize();
        return { ...r, top };
      });
      // how fast the fist turns on the rod as w changes (rad per unit of w), from each step to the next
      const qOf = (r) => new THREE.Quaternion().setFromRotationMatrix(_M.makeBasis(r.axis, r.top, _V.crossVectors(r.axis, r.top)));
      h.rodTurn = h.rods.slice(0, -1).map((r, j) => qOf(r).angleTo(qOf(h.rods[j + 1])) * ROD_STEPS);
    }
    return h.rods[i];
  }

  /** How fast the rod hand's fist turns on the rod (rad per unit of rodFrame's w) about a share w of the diagonal grip. */
  rodTurn(hand, w) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand], h = this._hands[s];
    this._rodStep(h, 0);
    const i = THREE.MathUtils.clamp(Math.floor(THREE.MathUtils.clamp(w, 0, 1) * ROD_STEPS), 0, ROD_STEPS - 1);
    return Math.max(h.rodTurn[i], h.rodTurn[Math.max(0, i - 1)], h.rodTurn[Math.min(ROD_STEPS - 1, i + 1)]);
  }

  /**
   * A hand on a reel's knob (grip(hand, r, true): the pinch) with its wrist straight. at: the knob's middle, axis: its way
   * from the knob toward the reel (both root space); the palm faces that way. The elbow goes round the shoulder-to-wrist
   * line to where the forearm lets the straight hand line up best with the knob, low and back by the side (KNOB_ARM);
   * the hand is then the forearm's own way on (no bend), rolled about it until the knob's axis is as near its own as it
   * gets, and what is left over beyond KNOB_ARM.tilt the wrist bends. st: kept per hand from frame to frame (the elbow's
   * place eases round). Returns, for reach(): dir and face (root space; the grip bone's +y and gripFrame top, as for any
   * grip) and fore (hand space: the forearm's way, for face.fore; along: the hand's own line, reach's default for it).
   */
  knobReach(hand, at, axis, r, st) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand];
    const b = this.bones, up = b[`${s}Arm`], lo = b[`${s}ForeArm`], hd = b[`${s}Hand`], grip = b[`${s}HandGrip`];
    const h = this._hands[s], kn = gripPose(h.rig, r, true).knob;
    if (!h.knob) {   // the frame in hand space: the forearm's way on a straight wrist, the grip's +y and its thumb side
      const ax = hd.position.clone().normalize();
      h.knob = { fore: ax.applyQuaternion(this._restHand[s].clone().invert()).normalize(),
        g: new THREE.Vector3(0, 1, 0).applyQuaternion(grip.quaternion), top: h.frame.top.clone().applyQuaternion(grip.quaternion) };
    }
    this.root.updateWorldMatrix(true, true);
    const F = h.knob, K = _kK.copy(axis).transformDirection(this.root.matrixWorld);
    const T = _kT.copy(at).applyMatrix4(this.root.matrixWorld);
    up.getWorldPosition(_S); lo.getWorldPosition(_E); hd.getWorldPosition(_W); grip.getWorldPosition(_G);
    const a = _S.distanceTo(_E), bl = _E.distanceTo(_W);
    const Q = hd.getWorldQuaternion(_kQ);
    const off = _kO.copy(_G).sub(_W).applyQuaternion(_kq.copy(Q).invert());   // the knob's middle from the wrist, hand frame
    const Q0 = _kQ0.copy(Q);   // the clip's own hand: its roll on the forearm is the natural one
    if (st.theta === undefined) st.roll = undefined;
    let roll = 0;
    const sx = s === 'Left' ? 1 : -1;
    const want = _kP.set(KNOB_ARM.pole[0] * sx, KNOB_ARM.pole[1], KNOB_ARM.pole[2]).transformDirection(this.root.matrixWorld);
    const cone = Math.acos(THREE.MathUtils.clamp(F.fore.dot(kn.axis), -1, 1));   // forearm to knob axis on a straight wrist
    const W = _kW.copy(T).sub(_kv.copy(off).applyQuaternion(Q));
    let th = st.theta ?? 0;
    for (let it = 0; it < 3; it++) {
      const d = _kd.copy(W).sub(_S), dist = THREE.MathUtils.clamp(d.length(), Math.abs(a - bl) + 1e-4, a + bl - 1e-4);
      d.normalize();
      const cA = THREE.MathUtils.clamp((a * a + dist * dist - bl * bl) / (2 * a * dist), -1, 1), sA = Math.sqrt(1 - cA * cA);
      const C0 = _kc.copy(_S).addScaledVector(d, cA * a), Wr = _kr.copy(_S).addScaledVector(d, dist);
      const u = _ku.copy(want).addScaledVector(d, -want.dot(d)).normalize(), v = _kn.crossVectors(d, u);
      const elbowAt = (t, out) => out.copy(C0).addScaledVector(u, a * sA * Math.cos(t)).addScaledVector(v, a * sA * Math.sin(t));
      const tiltAt = (t) => { elbowAt(t, _kE); _kf.copy(Wr).sub(_kE).normalize(); return Math.abs(Math.acos(THREE.MathUtils.clamp(_kf.dot(K), -1, 1)) - cone); };
      // (a forearm along the knob's axis leaves the hand's roll on it undefined: passing through there it would have to
      // roll round; costs the more the nearer it is, from rollTo on, after tiltAt, which leaves _kf as the forearm's way)
      const alongAt = () => { const c = _kf.dot(K), sn = Math.sqrt(Math.max(0, 1 - c * c)); return Math.max(0, 1 - sn / KNOB_ARM.rollTo); };
      // (an elbow inside the torso, a box round the chest and belly in root space, costs by how deep it is: the arm
      // never goes through the body or round behind the back to line the hand up)
      // (the upper arm's lower part, the elbow and the forearm, each a limb's thickness round, against the torso: an
      // upright elliptic column in root space; how deep each point is, summed)
      const inBody = () => {
        const B = KNOB_ARM.body;
        let s = 0;
        for (let i = 0; i < BODY_PTS.length; i++) {
          const f = BODY_PTS[i];
          if (f < 1) _kx.copy(_S).lerp(_kE, 0.4 + 0.6 * f); else _kx.copy(_kE).lerp(Wr, f - 1);
          _kx.applyMatrix4(_kM);
          if (_kx.y > B.top || _kx.y < B.bottom) continue;
          const dx = (_kx.x - B.x) / (B.half + B.limb), dz = (_kx.z - B.z) / ((_kx.z > B.z ? B.front : B.back) + B.limb);
          const e = 1 - Math.sqrt(dx * dx + dz * dz);
          if (e > 0) s += e;
        }
        return B.cost * s;
      };
      if (it === 0) {   // the elbow's place round the line: least left-over tilt, not far from low and out, out of the body
        _kM.copy(this.root.matrixWorld).invert();
        let best = th, bc = Infinity;
        for (let i = 0; i < 36; i++) {
          const t = -Math.PI + (i / 36) * 2 * Math.PI;
          const cost = KNOB_ARM.tiltW * tiltAt(t) + KNOB_ARM.along * alongAt() + KNOB_ARM.keep * (1 - Math.cos(t)) + inBody();
          if (cost < bc) { bc = cost; best = t; }
        }
        let dt = Math.atan2(Math.sin(best - th), Math.cos(best - th));
        if (st.theta === undefined) dt = best - th;
        else dt = THREE.MathUtils.clamp(dt, -KNOB_ARM.step, KNOB_ARM.step);
        th += dt;
      }
      const f = _kf.copy(Wr).sub(elbowAt(th, _kE)).normalize();
      // the hand straight on from the forearm (the clip's hand turned the shortest way onto it: its natural roll), then
      // rolled about it so the knob's axis comes nearest its own
      Q.copy(Q0).premultiply(_kq.setFromUnitVectors(_kv.copy(F.fore).applyQuaternion(Q0), f));
      const ka = _kv.copy(kn.axis).applyQuaternion(Q);
      ka.addScaledVector(f, -ka.dot(f)); _ku.copy(K).addScaledVector(f, -K.dot(f));
      // (the roll is followed on from last frame's, never across half a turn, and kept within what a forearm turns
      // (KNOB_ARM.most) and eased (KNOB_ARM.roll); and only as far as it is well defined: with the knob's axis or the
      // hand's own nearly along the forearm the roll that lines them up swings round in a frame, there the hand stays
      // near its natural roll and the wrist takes the rest. The hand never spins round on the forearm)
      const wr = THREE.MathUtils.smoothstep(Math.min(ka.length(), _ku.length()), KNOB_ARM.rollFrom, KNOB_ARM.rollTo);
      const raw = wr > 0 ? Math.atan2(f.dot(_kx.crossVectors(ka, _ku)), ka.dot(_ku)) : 0;
      let r = raw;
      if (st.roll !== undefined) {
        r += 2 * Math.PI * Math.round((st.roll - r) / (2 * Math.PI));
        if (Math.abs(r) > KNOB_ARM.most && Math.abs(raw) <= KNOB_ARM.most) r = raw;
      }
      r = THREE.MathUtils.clamp(r, -KNOB_ARM.most, KNOB_ARM.most) * wr;
      if (st.roll !== undefined) r = st.roll + THREE.MathUtils.clamp(r - st.roll, -KNOB_ARM.roll * this._dt, KNOB_ARM.roll * this._dt);
      Q.premultiply(_kq.setFromAxisAngle(f, r));
      roll = r;
      // what is still off beyond the knob's give in the fingers, the wrist takes
      const kw = _kv.copy(kn.axis).applyQuaternion(Q), left = Math.acos(THREE.MathUtils.clamp(kw.dot(K), -1, 1));
      if (left > KNOB_ARM.tilt) {
        _ku.crossVectors(kw, K);
        if (_ku.lengthSq() > 1e-10) Q.premultiply(_kq.setFromAxisAngle(_ku.normalize(), left - KNOB_ARM.tilt));
      }
      W.copy(T).sub(_kv.copy(off).applyQuaternion(Q));
    }
    st.theta = th; st.roll = roll;
    this.root.getWorldQuaternion(_kq).invert();
    const R = st.out || (st.out = { dir: new THREE.Vector3(), face: new THREE.Vector3(), fore: F.fore, along: h.rig.along });
    R.dir.copy(F.g).applyQuaternion(Q).applyQuaternion(_kq);
    R.face.copy(F.top).applyQuaternion(Q).applyQuaternion(_kq);
    return R;
  }

  _poseHands(k) {
    for (const s in this._hands) {
      const h = this._hands[s], step = h.thumb ? this._rodStep(h, Math.round(THREE.MathUtils.clamp(h.oblique, 0, 1) * ROD_STEPS)) : null;
      const pose = gripPose(h.rig, h.want, h.pinch, this._running, step);
      const t = h.fresh ? 1 : k;
      h.fresh = false;
      h.rig.list.forEach((b, i) => { h.q[i].slerp(pose.q[i], t); b.quaternion.copy(h.q[i]); });
      h.at.lerp(pose.at, t);
      h.rig.socket.position.copy(h.at);
    }
  }

  get head() { return this.bones.Head; }

  _setBase(name, fade = 0.25) {
    if (name === this._base || !this.actions[name]) return;
    const next = this.actions[name];
    const prev = this.actions[this._base];
    next.reset().play();
    if (this._shot) { next.setEffectiveWeight(0); if (prev) prev.stop(); }
    else if (prev && fade > 0) prev.crossFadeTo(next, fade, false);
    else if (prev) prev.stop();
    this._base = name;
  }

  /** speed: ground speed in m/s (0 = standing). */
  animate(dt, speed = 0) {
    if (dt > 0) this._dt = Math.min(dt, 0.1);
    this._frame++;
    let want;
    if (this.seated) want = this.steering ? 'sit_tiller' : 'sit';
    else want = speed > RUN_FROM ? 'run' : speed > 0.2 ? 'walk' : 'idle';
    this._setBase(want);
    this._running = want === 'run';
    // the feet keep pace with the ground: each clip plays at speed / the speed it was made for
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    if (this.actions.walk) this.actions.walk.timeScale = clamp(speed / CLIP_SPEED.walk, 0.5, 2.0);
    if (this.actions.run) this.actions.run.timeScale = clamp(speed / CLIP_SPEED.run, 0.6, 2.1);
    // undo last frame's wrist turn first: the mixer only rewrites a bone when its clip value changes
    if (this._wrist) { this._wrist.bone.quaternion.multiply(this._wrist.q.invert()); this._wrist = null; }
    if (this._headQ) { this.bones.Head.quaternion.copy(this._headQ); this._headQ = null; }   // ... and last frame's look()
    // ... and the upper body as the clip left it (its fishing layers, the arms' IK): the mixer only writes a bone
    // whose clip value changed, so a held key would otherwise keep last frame's reach (and read back as the clip)
    const L = this._layer;
    for (let i = 0; i < L.bones.length; i++) L.bones[i].quaternion.copy(L.clip[i]);
    this._layered = false;
    this._outer.on = false;                                                                // ... and its outer pose
    this.mixer.update(dt);
    for (let i = 0; i < L.bones.length; i++) L.clip[i].copy(L.bones[i].quaternion);       // the clip's pose, kept
    this._poseHands(1 - Math.exp(-dt * 16));
    // fishing() was not called last frame: the layers still ease out by themselves
    if (!this._fishCalled && this.pose.active) this._fishing(null, dt);
    this._fishCalled = false;
  }

  /**
   * The body while fishing (fishingPose.js), from rig, the FishRig snapshot (src/fishing/FishRig.js), or null
   * when not fishing (the layers ease out). Call it once a frame after animate() (and after look(), which it
   * keeps) and before reach(): the hands' IK then holds the rod from the body as it leans. It plays:
   *   - the 'cast' clip on the spine, arms and head: the charge scrubs the wind-up, the release whips back,
   *     forward and settles; the free arm swings out to balance (offArm, balanceHand: see below);
   *   - the 'reel' clip, looped at the rate line comes in (rig.reelSpeed);
   *   - breathing, small weight shifts and the odd adjustment while waiting, the hook-set yank, the lean back
   *     with tension and toward the fish in the fight, A/D leaning the torso, the lift and showing the fish.
   * Seated, it is the same on the upper body only (the legs keep the sit clip). Over the chop it does nothing.
   * Exposed for the hands: offArm (0..1) and balanceHand (root space): while casting the free hand may leave
   * the rod for balanceHand by offArm; with no left target given to reach() the arm is already posed there.
   */
  fishing(rig, dt) {
    this._fishCalled = true;
    this._fishing(rig, dt);
  }

  /** How far the free arm is out to balance (0..1), see fishing(). */
  get offArm() { return this.pose.offArm; }

  _fishing(rig, dt) {
    const P = this.pose, L = this._layer, b = this.bones;
    P.fp = this._fp;
    P.update(rig ?? null, dt);
    if (!P.active || this._shot) return;
    // from this frame's clip pose: what look() and turnWrist() did is put back on top below
    for (let i = 0; i < L.bones.length; i++) L.bones[i].quaternion.copy(L.clip[i]);
    this._wrist = null;
    this._layered = true;
    const torso = this._fp ? 0.6 : 1;   // first person: the eye rides on the head, so the body's turn is gentler
    if (P.castW > 1e-3) sampleLayer(L.cast, P.castT, P.castW, torso);
    if (P.reelW > 1e-3) sampleLayer(L.reel, P.reelT, P.reelW, torso);
    // the torso: lean, twist and side lean in the body's own frame, shared down the spine; the head keeps most of
    // its gaze and adds its own
    b.Hips.parent.updateWorldMatrix(true, false);
    this.root.getWorldQuaternion(_qw).invert();
    const par = b.Hips.parent.getWorldQuaternion(_q2).premultiply(_qw).multiply(b.Hips.quaternion);
    for (const [name, f] of SPINE) {
      turnInRoot(b[name], par, P.yaw * f, -P.pitch * f, -P.roll * f);
      par.multiply(b[name].quaternion);
    }
    par.multiply(b.Neck.quaternion);
    turnInRoot(b.Head, par, P.headYaw - 0.3 * P.yaw, P.headPitch + 0.6 * P.pitch, 0.4 * P.roll);
    // the free arm out to balance
    const off = this._side.left, sx = off === 'Left' ? 1 : -1;
    const arm = b[`${off}Arm`];
    arm.updateWorldMatrix(true, true);
    _Bt.setFromMatrixPosition(arm.matrixWorld).applyMatrix4(_M.copy(this.root.matrixWorld).invert());
    this.balanceHand.copy(_Bt).add(_V.set(0.17 * sx, -0.1, 0.43));
    if (P.offArm > 1e-3) {
      const chain = [arm, b[`${off}ForeArm`], b[`${off}Hand`]];
      chain.forEach((c, i) => _keep[i].copy(c.quaternion));
      _Bt.copy(this.balanceHand).applyMatrix4(this.root.matrixWorld);
      _Bp.set(0.8 * sx, -0.6, -1.2).transformDirection(this.root.matrixWorld);
      this._solveArm(off, _Bt, _Bp, null, null, 0, 0, off + 'balance');   // (its own pose name: its roll followed on its own)
      chain.forEach((c, i) => { _q2.copy(c.quaternion); c.quaternion.copy(_keep[i]).slerp(_q2, P.offArm); });
    }
    this.root.updateMatrixWorld(true);
    if (this._headQ) { this._headQ.copy(b.Head.quaternion); if (this._look) this.look(this._look[0], this._look[1]); }
  }

  /** A one-shot clip ('chop', 'cast') over the current base pose. Returns its length in seconds. */
  play(name, fade = 0.08) {
    const a = this.actions[name];
    if (!a) return 0;
    const base = this.actions[this._base];
    a.reset().setEffectiveWeight(1).play();
    if (base) base.crossFadeTo(a, fade, false);
    this._shot = a;
    return a.getClip().duration;
  }

  /** The grip bone of the person's 'right' or 'left' hand. */
  socket(hand = 'right') { return this.bones[`${this._side[hand]}HandGrip`]; }

  /**
   * false for first person: the head, hood and collar are not drawn in the eye's own view (a sphere round
   * the head, see fpClip), nor the inside of the clothes. Shadows and the water's reflection keep the whole
   * person. The clip follows the head once fpClip() is called each frame.
   */
  setBodyVisible(v) {
    this._fp = !v;
    if (v) this._clip.uFpR.value = 0;
  }

  /** Where the head bone is now, in world space (matrices brought up to date first). */
  headWorld(out = new THREE.Vector3()) {
    this.bones.Head.updateWorldMatrix(true, false);
    return this.bones.Head.getWorldPosition(out);
  }

  /**
   * Turn the head toward a look direction, on top of the clip, until the next animate(): yaw (rad, + = toward
   * the person's left) and pitch (rad, + = down), both relative to the body and clamped to what a neck does.
   * First person uses it, so the head in the shadow follows the view.
   */
  look(yaw, pitch) {
    const head = this.bones.Head;
    if (this._look) { this._look[0] = yaw; this._look[1] = pitch; } else this._look = [yaw, pitch];
    if (!this._headQ) this._headQ = head.quaternion.clone();
    else head.quaternion.copy(this._headQ);
    const c = THREE.MathUtils.clamp;
    _qp.setFromAxisAngle(_y.set(0, 1, 0), c(yaw, -LOOK.yaw, LOOK.yaw));
    _q.setFromAxisAngle(_c.set(1, 0, 0), c(pitch, -LOOK.up, LOOK.down));
    _qp.multiply(_q);                                                   // the turn in the body's frame
    this.root.getWorldQuaternion(_qw);
    _qp.premultiply(_qw).multiply(_q.copy(_qw).invert());               // ... in world space
    head.updateWorldMatrix(true, false);
    head.getWorldQuaternion(_qw).premultiply(_qp);
    head.parent.getWorldQuaternion(_q);
    head.quaternion.copy(_q.invert().multiply(_qw));
    head.updateMatrixWorld(true);
  }

  /** First person: hide what lies within radius r (m) of this world point (the head), for views from within. */
  fpClip(center, r) {
    if (!this._fp) return;
    this._clip.uFpCenter.value.copy(center);
    this._clip.uFpR.value = r;
  }

  /** True for the eye's own view in first person (the camera at the head); false for the water's mirror and the rest. */
  isEyeView(camera) {
    const r = this._clip.uFpR.value;
    if (!this._fp || !(r > 0)) return false;
    return _V.setFromMatrixPosition(camera.matrixWorld).distanceTo(this._clip.uFpCenter.value) < r + 0.4;
  }

  /**
   * The outer pose: the arms as the shadow and the water's reflection show them, while the eye's own view shows
   * another pose (first person holds the rod up into view). Pose the arms for the world (reach()), call this,
   * then pose them for the eye (reach() again): until the next animate() the shadow map and every view but the
   * eye's draw the captured arms. Only the arms are kept (upper arm down, fingers included), relative to the
   * root, so the body may still turn or move before the frame is drawn. Not captured: no cost, one pose.
   */
  captureOuterPose() {
    _M.copy(this.root.matrixWorld).invert();
    for (const s of this._outer.skins) {
      const bones = s.skeleton.bones, inv = s.skeleton.boneInverses;
      for (let k = 0; k < s.idx.length; k++) {
        const i = s.idx[k];
        _M2.multiplyMatrices(_M, bones[i].matrixWorld).multiply(inv[i]).toArray(s.local, k * 16);
      }
    }
    this._outer.on = true;
  }

  /** True from captureOuterPose() until the next animate(). */
  get outerPose() { return this._outer.on; }

  /** Per skeleton: which bones are the arms, and the swap round the shadow and mirror draws (see captureOuterPose). */
  _outerSkin(mesh) {
    const sk = mesh.skeleton;
    let s = this._outer.skins.find((x) => x.skeleton === sk);
    if (!s) {
      const arms = new Set();
      for (const side of ['Left', 'Right']) this.bones[`${side}Arm`]?.traverse((b) => arms.add(b));
      const idx = [];
      sk.bones.forEach((b, i) => { if (arms.has(b)) idx.push(i); });
      s = { skeleton: sk, idx, local: new Float32Array(idx.length * 16), view: new Float32Array(idx.length * 16), outer: false };
      this._outer.skins.push(s);
      const update = sk.update;
      sk.update = function () { update.call(this); s.outer = false; };   // three re-read the bones: the eye's pose again
    }
    mesh.onBeforeShadow = () => this._useOuter(s, true);
    mesh.onBeforeRender = (r, scene, camera) => this._useOuter(s, !this.isEyeView(camera));
  }

  /** Put the outer arms (true) or the eye's (false) into the skeleton's bone texture; only uploads on a change. */
  _useOuter(s, outer) {
    outer = outer && this._outer.on;
    if (outer === s.outer) return;
    const M = s.skeleton.boneMatrices, idx = s.idx;
    if (outer) {
      _M.copy(this.root.matrixWorld);
      for (let k = 0; k < idx.length; k++) {
        const o = idx[k] * 16;
        s.view.set(M.subarray(o, o + 16), k * 16);
        _M2.fromArray(s.local, k * 16).premultiply(_M).toArray(M, o);
      }
    } else for (let k = 0; k < idx.length; k++) M.set(s.view.subarray(k * 16, k * 16 + 16), idx[k] * 16);
    s.outer = outer;
    if (s.skeleton.boneTexture) s.skeleton.boneTexture.needsUpdate = true;
  }

  /**
   * targets: { right, left } points in root space where each hand should grip (Vector3, or null to keep
   * the clip's arm). Optional rightDir / leftDir (root space): the direction the held object runs.
   * Optional rightFace / leftFace (with a Dir): { local, dir }, an axis of the grip bone (its own space) and
   * the root-space direction it should face: the hand then also turns about the held object (a blade's edge).
   * The face may carry elbow (0..1): the elbow goes that far toward where the forearm runs on straight back from
   * the fist, so the wrist stays nearly straight (a rod hand), and twist (0..1): the forearm's share of the hand's
   * roll about it (the rest stays in the wrist), and pose: a name for this arm pose when one arm is posed more than
   * once a frame (the roll is followed from the last frame's pose of the same name). A rod hand's face also carries
   * axis, the held thing's way in the grip bone's space (default its +y; rodFrame's axis for the diagonal rod grip),
   * and fore, the hand-space way the forearm runs from the elbow for that elbow pull (default straight on), and swivel
   * (true, or the most its turn changes in rad/s, for the rod arm): that pull kept to a steady elbow, down and out (SWIVEL);
 * pole, the elbow's own way ([out, up, ahead] in root space for the person's left arm, mirrored for the right; default
 * out, down and well back).
   * Call after animate() each frame; the next animate() restores the clip pose.
   */
  reach(targets = {}) {
    this.root.updateWorldMatrix(true, true);
    for (const hand of ['right', 'left']) {
      const t = targets[hand];
      if (!t) continue;
      const side = this._side[hand];
      const sx = side === 'Left' ? 1 : -1;
      const dir = targets[`${hand}Dir`], face = targets[`${hand}Face`];
      if (face?.pole) _P.set(face.pole[0] * sx, face.pole[1], face.pole[2]).transformDirection(this.root.matrixWorld);
      else _P.set(0.8 * sx, -0.6, -1.2).transformDirection(this.root.matrixWorld);
      if (face) _F.copy(face.dir).transformDirection(this.root.matrixWorld);
      this._solveArm(side, _T.copy(t).applyMatrix4(this.root.matrixWorld), _P,
        dir ? _dir.copy(dir).transformDirection(this.root.matrixWorld) : null,   // own vector: _d is scratch below
        face ? face.local : null, face?.elbow ?? 0, face?.twist ?? 0, side + (face?.pose ?? ''), face?.axis, face?.fore, face?.swivel ?? false, face?.clear ?? 1);
    }
  }

  _solveArm(side, T, pole, dir, faceLocal = null, elbow = 0, twist = 0, track = side, axis = null, fore = null, swivel = false, clear = 1) {
    const up = this.bones[`${side}Arm`], lo = this.bones[`${side}ForeArm`];
    const hand = this.bones[`${side}Hand`], grip = this.bones[`${side}HandGrip`];
    // with a direction, the hand's final world rotation is fixed up front (the clip's hand, turned so the grip
    // (its axis, default +y) runs along dir); the wrist target follows from it, so the grip lands on T and lies along dir
    let Qh = null;
    if (dir) {
      grip.getWorldQuaternion(_q);
      if (axis) _y.copy(axis); else _y.set(0, 1, 0);
      _y.applyQuaternion(_q);
      _qp.setFromUnitVectors(_y.normalize(), _c.copy(dir).normalize());
      Qh = hand.getWorldQuaternion(new THREE.Quaternion()).premultiply(_qp);
      if (faceLocal) { // then twist about dir until the grip's faceLocal axis points along _F (both seen across dir)
        _c.copy(dir).normalize();
        _a.copy(faceLocal).applyQuaternion(_q).applyQuaternion(_qp);
        _a.addScaledVector(_c, -_a.dot(_c));
        _b.copy(_F).addScaledVector(_c, -_F.dot(_c));
        // (only as far as both are well clear of dir: a thumb side nearly along the held thing's way leaves the roll
        // undefined, and it would swing round in a frame; there the hand keeps the clip's roll)
        const wf = THREE.MathUtils.smoothstep(Math.sqrt(Math.min(_a.lengthSq(), _b.lengthSq())), FACE_DEF[0], FACE_DEF[1]);
        if (wf > 0) {
          const ang = Math.atan2(_c.dot(_S.crossVectors(_a, _b)), _a.dot(_b));
          Qh.premultiply(_qp.setFromAxisAngle(_c, ang * wf));
        }
      }
    }
    let phiOut;   // (swivel: the elbow's turn from the pole this frame, kept for the next)
    for (let it = 0; it < (dir ? 2 : 3); it++) {
      up.getWorldPosition(_S); lo.getWorldPosition(_E); hand.getWorldPosition(_W); grip.getWorldPosition(_G);
      const a = _S.distanceTo(_E), b = _E.distanceTo(_W);
      _G.sub(_W);                                                // wrist -> grip, now
      if (Qh) { hand.getWorldQuaternion(_qw); _G.applyQuaternion(_qw.invert()).applyQuaternion(Qh); }   // ... once turned
      _Tw.copy(T).sub(_G);                                       // where the wrist must go for the grip to land on T
      // two-bone solve: elbow on the pole side
      _d.copy(_Tw).sub(_S);
      const dist = THREE.MathUtils.clamp(_d.length(), Math.abs(a - b) + 1e-4, a + b - 1e-4);
      _d.normalize();
      _b.copy(pole);
      if (Qh && elbow > 0) {
        // elbow: toward where the forearm runs on straight back from the knuckles, so the wrist stays near straight
        _a.copy(fore || this._hands[side].rig.along).applyQuaternion(Qh).multiplyScalar(-b).add(_Tw).sub(_S);
        _a.addScaledVector(_d, -_a.dot(_d));
        // (only as far as that place is clear of the shoulder-wrist line: near it, its way round the line, the elbow's,
        // would swing round in a frame and the arm's roll with it; there the pole's way holds)
        if (!swivel) { const la = _a.length(); if (la > 1e-6) _b.lerp(_a.divideScalar(la), elbow * THREE.MathUtils.smoothstep(la / b, SWIVEL.from, SWIVEL.to)); }
        else {
          // (swivel, the rod arm: the elbow is turned round the shoulder-wrist line from the pole's way by the turn the
          // pull above gives, worked out as a turn: that way followed only as far as it is clear of the line (its
          // distance off it over the forearm, SWIVEL.from .. to), and its own turn from the pole's followed up to
          // SWIVEL.free, past that more and more slowly up to SWIVEL.most, and no faster than swivel (rad/s) if a number: the
          // elbow never swings up and over, nor round in a frame as that way passes the line or the far side)
          const pl = _c.copy(pole).addScaledVector(_d, -pole.dot(_d)).length(), la = _a.length();
          const w = elbow * THREE.MathUtils.smoothstep(la / b, SWIVEL.from, SWIVEL.to);
          if (pl > 1e-6) {
            _c.divideScalar(pl);
            let phi = 0;
            if (w > 0) {
              _a.divideScalar(la);
              let g = Math.atan2(_d.dot(_S2.crossVectors(_c, _a)), _c.dot(_a));
              // (taken on from last frame's way round, not across the far side; followed up to free, past that more and
              // more slowly up to most: held round there, the wrist takes what is left instead of the elbow dropping back)
              const last = this._swivelAt[track];
              if (last !== undefined) g += 2 * Math.PI * Math.round((last - g) / (2 * Math.PI));
              g = THREE.MathUtils.clamp(g, -SWIVEL.wind, SWIVEL.wind);
              this._swivelAt[track] = g;
              const ag = Math.abs(g);
              if (ag > SWIVEL.free) g = Math.sign(g) * (SWIVEL.free + (SWIVEL.most - SWIVEL.free) * Math.tanh((ag - SWIVEL.free) / (SWIVEL.most - SWIVEL.free)));
              phi = Math.atan2(w * Math.sin(g), (1 - w) * pl + w * Math.cos(g));   // (as the pole and that way mixed by w)
            } else this._swivelAt[track] = undefined;
            const was = this._swivelPhi[track];
            if (was !== undefined) {
              const step = (swivel === true ? Infinity : swivel) * this._dt, dp = Math.atan2(Math.sin(phi - was), Math.cos(phi - was));
              if (Math.abs(dp) > step) phi = was + Math.sign(dp) * step;
            }
            phiOut = phi;
            _b.copy(_c).applyAxisAngle(_d, phi);
          }
        }
      }
      _b.addScaledVector(_d, -_b.dot(_d)).normalize();
      const A = Math.acos(THREE.MathUtils.clamp((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1));
      _a.copy(_S).addScaledVector(_d, Math.cos(A) * a).addScaledVector(_b, Math.sin(A) * a);   // new elbow
      // (swivel: the upper arm turned so the arm's bend, shoulder-elbow-wrist, lies where it is solved to lie, and its
      // roll goes with the elbow; turned the shortest way from the clip's arm instead, that roll swings round in a frame
      // where the arm is solved to point nearly opposite the clip's: up and forward)
      // (the same for an arm whose elbow is drawn toward the forearm's line, a hand on the rod or the reel knob)
      if (!(swivel || (Qh && elbow > 0)) || !aimArm(up, _E.sub(_S), _W.sub(lo.getWorldPosition(_V)), _c.copy(_a).sub(_S), _V.crossVectors(_b, _d),
        this._hinge[side] ||= new THREE.Vector3())) aim(up, _E.copy(lo.getWorldPosition(_E)).sub(_S), _c.copy(_a).sub(_S));
      lo.getWorldPosition(_E); hand.getWorldPosition(_W);
      _Tw.copy(_S).addScaledVector(_d, dist);
      aim(lo, _W.sub(_E), _Tw.sub(_E));
      if (Qh) {
        hand.parent.getWorldQuaternion(_qp);
        hand.quaternion.copy(_qp.invert().multiply(Qh));
        hand.updateMatrixWorld(true);
      }
    }
    if (swivel) this._swivelPhi[track] = phiOut;
    // the hand's roll about the forearm is shared with the forearm itself (it turns along its length, as the two
    // forearm bones do), so the wrist never twists further than a wrist can (twist: the forearm's share)
    if (Qh && twist > 1e-3) {
      const ax = _tA.copy(hand.position).normalize();            // the forearm's own axis, toward the wrist
      lo.getWorldQuaternion(_tq).invert().multiply(Qh);          // the hand's wanted turn on the forearm
      _tq.multiply(_tr.copy(this._restHand[side]).invert());     // ... away from a straight wrist, in the forearm's frame
      // (the roll kept on the way round it was last frame while that is within TWIST_WRAP, so a roll passing half a
      // turn does not flip the forearm's share from one side to the other)
      let a = twistAbout(_tq, ax);
      const was = this._twistWas[track];
      if (was !== undefined && Math.abs(a + 2 * Math.PI * Math.round((was - a) / (2 * Math.PI))) <= TWIST_WRAP) a += 2 * Math.PI * Math.round((was - a) / (2 * Math.PI));
      this._twistWas[track] = a;
      lo.quaternion.multiply(_tr.setFromAxisAngle(ax, a * twist));
      lo.updateMatrixWorld(true);
      hand.parent.getWorldQuaternion(_qp);
      hand.quaternion.copy(_qp.invert().multiply(Qh));
      hand.updateMatrixWorld(true);
    }
    this._clearArm(side, track, Qh, clear);
    this._steadyFore(side, track, Qh);
  }

  /**
   * The forearm's roll along its length changes no faster than FORE_ROLL (rad/s) from the last frame's (that one carried
   * onto this frame's forearm the shortest way): whatever asks for a sudden turn (the wanted roll passing half a turn, the
   * elbow's plane swinging round as the arm straightens, the turn out of the body), the forearm turns round steadily the
   * shortest way instead of in a frame; the hand keeps its turn (Qh) and the wrist takes the difference meanwhile.
   */
  _steadyFore(side, track, Qh) {
    const lo = this.bones[`${side}ForeArm`], hand = this.bones[`${side}Hand`];
    const ax = _tA.copy(hand.position).normalize();
    const rq = this.root.getWorldQuaternion(_sq0), cur = lo.getWorldQuaternion(_sq1);
    const st = this._fore[track] || (this._fore[track] = { q: new THREE.Quaternion(), n: -9, pq: new THREE.Quaternion(), pn: -9 });
    if (st.n !== this._frame) { st.pq.copy(st.q); st.pn = st.n; }   // (posed again this frame: still from last frame's)
    if (st.pn === this._frame - 1) {
      const prev = _sq2.copy(rq).multiply(st.pq);                 // last frame's forearm, with the body as it is now
      const a0 = _sv0.copy(ax).applyQuaternion(prev), a1 = _sv1.copy(ax).applyQuaternion(cur);
      prev.premultiply(_sq3.setFromUnitVectors(a0, a1));          // carried onto this frame's forearm
      const d = twistAbout(_sq3.copy(prev).invert().multiply(cur), ax), most = FORE_ROLL * this._dt;
      if (Math.abs(d) > most) {
        cur.copy(prev).multiply(_sq3.setFromAxisAngle(ax, Math.sign(d) * most));
        lo.parent.getWorldQuaternion(_sq3);
        lo.quaternion.copy(_sq3.invert().multiply(cur));
        lo.updateMatrixWorld(true);
        const Qk = Qh ? _sq3.copy(Qh) : null;
        if (Qk) { hand.parent.getWorldQuaternion(_qp); hand.quaternion.copy(_qp.invert().multiply(Qk)); hand.updateMatrixWorld(true); }
        lo.getWorldQuaternion(cur);
      }
    }
    st.q.copy(rq).invert().multiply(cur); st.n = this._frame;
  }

  /**
   * Keeps a solved arm out of the torso: the upper arm's lower part, the elbow and the forearm (each a limb thick) are
   * tested against the torso, an upright elliptic column round the chest and belly that turns and leans with the chest
   * (TORSO). If they are in it, the whole arm is turned about the shoulder-to-wrist line (the wrist stays where it is, the
   * hand keeps its turn, the forearm turning along its length with it so the wrist never twists) the least way round that
   * brings it out, not round behind the back nor up over the shoulder; the
   * turn eases (TORSO.rate), so the elbow never jumps. track: the arm pose's name (as _solveArm's), Qh: the hand's world
   * turn to keep (null: as it is), clear: how much of the turn out is wanted (0: it eases back to none).
   */
  _clearArm(side, track, Qh, clear = 1) {
    const B = this.bones, up = B[`${side}Arm`], lo = B[`${side}ForeArm`], hand = B[`${side}Hand`];
    if (!B.Spine1 || !B.LeftArm || !B.RightArm) return;
    const T = TORSO, st = this._clear || (this._clear = {});
    _cM.copy(this.root.matrixWorld).invert();
    // the torso's frame (root space): its middle under the chest, across toward the person's left, forward
    const C = _cC.setFromMatrixPosition(B.Spine1.matrixWorld).applyMatrix4(_cM);
    const A = _cA.setFromMatrixPosition(B.LeftArm.matrixWorld).applyMatrix4(_cM).sub(_cP.setFromMatrixPosition(B.RightArm.matrixWorld).applyMatrix4(_cM));
    A.y = 0; A.normalize();
    const Fw = _cF.set(-A.z, 0, A.x);
    const depth = (P) => {   // P root space: how deep in the torso (0 outside, 1 on its axis)
      const dy = P.y - C.y;
      if (dy < T.bottom || dy > T.top) return 0;
      _cR.copy(P).sub(C);
      const u = _cR.dot(A) - T.x, v = _cR.dot(Fw) - T.z;
      const nx = u / (T.half + T.limb), nz = v / ((v > 0 ? T.front : T.back) + T.limb);
      return Math.max(0, 1 - Math.sqrt(nx * nx + nz * nz));
    };
    const S = _cS.setFromMatrixPosition(up.matrixWorld).applyMatrix4(_cM);
    const E0 = _cE.setFromMatrixPosition(lo.matrixWorld).applyMatrix4(_cM);
    const W = _cW.setFromMatrixPosition(hand.matrixWorld).applyMatrix4(_cM);
    const ax = _cX.copy(W).sub(S);
    if (ax.lengthSq() < 1e-8) return;
    ax.normalize();
    const cost = (phi, E) => {
      E.copy(E0).sub(S).applyAxisAngle(ax, phi).add(S);
      let d = 0;
      for (const f of [0.5, 0.75]) d += depth(_cQ.copy(S).lerp(E, f));
      d += depth(E);
      for (const f of [0.25, 0.5, 0.75]) d += depth(_cQ.copy(E).lerp(W, f));
      _cR.copy(E).sub(C);
      const back = Math.max(0, -(_cR.dot(Fw) - T.z) - T.back), high = Math.max(0, E.y - S.y + 0.05);
      return { d, c: T.cost * d + T.keep * Math.abs(phi) + 20 * back + 20 * high };
    };
    // (only within T.most either way: the elbow is never swung right over, which turns the forearm round with it; and
    // the last frame's turn is kept unless another is plainly better, so the way out never flips from one side to the other)
    const was = st[track] ?? 0;
    let want = 0;
    if (clear > 0 && cost(0, _cQ2).d > T.from) {
      let bc = Infinity;
      for (let i = -T.steps; i <= T.steps; i++) {
        const phi = (i / T.steps) * T.most, k = cost(phi, _cQ2).c + T.stay * Math.abs(phi - was);
        if (k < bc) { bc = k; want = phi; }
      }
      want *= clear;
    }
    // (eased from the last frame's turn of this arm pose)
    const most = T.rate * this._dt;
    const phi = was + THREE.MathUtils.clamp(want - was, -most, most);
    st[track] = Math.abs(phi) < 1e-4 ? 0 : phi;
    if (Math.abs(phi) < 1e-4) return;
    const Qkeep = Qh ? _cK.copy(Qh) : hand.getWorldQuaternion(_cK);
    // the hand's roll on the forearm before the turn: the forearm turns along its length to keep it (the wrist never twists)
    const fax = _cQ.copy(hand.position).normalize();
    const roll0 = twistAbout(lo.getWorldQuaternion(_cT).invert().multiply(Qkeep), fax);
    _cX.transformDirection(this.root.matrixWorld);   // the shoulder-wrist line, world space
    up.getWorldQuaternion(_cU).premultiply(_cT.setFromAxisAngle(_cX, phi));
    up.parent.getWorldQuaternion(_cT);
    up.quaternion.copy(_cT.invert().multiply(_cU));
    up.updateMatrixWorld(true);
    const roll1 = twistAbout(lo.getWorldQuaternion(_cT).invert().multiply(Qkeep), fax);
    lo.quaternion.multiply(_cU.setFromAxisAngle(fax, Math.atan2(Math.sin(roll1 - roll0), Math.cos(roll1 - roll0))));
    lo.updateMatrixWorld(true);
    hand.parent.getWorldQuaternion(_cT);
    hand.quaternion.copy(_cT.invert().multiply(Qkeep));
    hand.updateMatrixWorld(true);
  }
}

// ----------------------------------------------------------------------------------------- fishing layers
/** The upper body the 'cast' and 'reel' clips play on (fingers are posed by grip()). */
const UPPER = ['Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
  'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand'];
/** These add the clip's turn to the base pose (a seated lean stays); the arms take the clip's pose outright. */
const ADDITIVE = new Set(['Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'RightShoulder']);
/** The torso's lean, shared down the spine (fractions of FishingPose pitch / yaw / roll). */
const SPINE = [['Spine', 0.3], ['Spine1', 0.35], ['Spine2', 0.35]];
const _ql = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _eu = new THREE.Euler(0, 0, 0, 'YXZ'), _Bt = new THREE.Vector3(), _Bp = new THREE.Vector3();
const _keep = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
const _tA = new THREE.Vector3(), _tq = new THREE.Quaternion(), _tr = new THREE.Quaternion();
const _sq0 = new THREE.Quaternion(), _sq1 = new THREE.Quaternion(), _sq2 = new THREE.Quaternion(), _sq3 = new THREE.Quaternion();
const _sv0 = new THREE.Vector3(), _sv1 = new THREE.Vector3();

/**
 * The bones the fishing layers move, their rest pose and this frame's clip pose, and a sampler per bone for the
 * 'cast' and 'reel' clips. mirror: the clips are made for a rod in the right hand; for the left each bone reads
 * its opposite's track, mirrored across the body (as a turn away from the rest pose, so the two sides' small
 * differences in rest pose do not matter).
 */
function upperLayer(bones, clips, mirror) {
  const list = UPPER.filter((n) => bones[n]);
  const L = { bones: list.map((n) => bones[n]), clip: list.map((n) => bones[n].quaternion.clone()), cast: [], reel: [] };
  const rest = Object.fromEntries(list.map((n, i) => [n, L.clip[i].clone()]));
  const other = (n) => (n.startsWith('Left') ? 'Right' + n.slice(4) : n.startsWith('Right') ? 'Left' + n.slice(5) : n);
  for (const key of ['cast', 'reel']) {
    const clip = clips.find((c) => c.name === key);
    if (!clip) continue;
    for (const n of list) {
      const src = mirror ? other(n) : n;
      const track = clip.tracks.find((t) => t.name === `${src}.quaternion`);
      if (!track || !rest[src]) continue;
      L[key].push({ bone: bones[n], interp: track.createInterpolant(), mirror, add: ADDITIVE.has(n),
        restDst: rest[n], restSrcInv: rest[src].clone().invert() });
    }
  }
  return L;
}

/** Put a clip layer on the bones at time t (s) with weight w (the additive bones: w * addK). */
function sampleLayer(set, t, w, addK = 1) {
  for (const e of set) {
    const v = e.interp.evaluate(t);
    _ql.set(v[0], v[1], v[2], v[3]);
    if (e.mirror) { // the turn from the source side's rest, mirrored across the body, on the other side's rest
      _ql.premultiply(e.restSrcInv);
      _ql.y = -_ql.y; _ql.z = -_ql.z;
      _ql.premultiply(e.restDst);
    }
    if (e.add) {
      _qa.copy(e.restDst).invert().multiply(_ql);                  // the clip's turn away from the rest pose
      e.bone.quaternion.multiply(_qi.identity().slerp(_qa, w * addK));
    } else e.bone.quaternion.slerp(_ql, w);
  }
}

/**
 * Turn a bone by yaw (about up), pitch (about the body's sideways axis, + tips forward) and roll (about its
 * forward axis), all in the angler's root frame, about the bone's own joint. par: the bone's parent in root space.
 */
function turnInRoot(bone, par, yaw, pitch, roll) {
  if (Math.abs(yaw) + Math.abs(pitch) + Math.abs(roll) < 1e-6) return;
  _qa.setFromEuler(_eu.set(pitch, yaw, roll));
  // local' = par^-1 * turn * par * local
  _qi.copy(par).invert().multiply(_qa).multiply(par);
  bone.quaternion.premultiply(_qi);
}

// ------------------------------------------------------------------------------------------- hands
// All in the hand bone's own space, so a pose is worked out once per hand and handle size and then only
// copied onto the bones. The handle is a cylinder along the socket's +y; the palm rests on it and each
// finger is swung, joint by joint, so the next joint lands on a circle round the handle (a finger's
// thickness out from its surface), the fingers around the far side, the thumb around the near side.
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const PALM = 0.021;        // palm skin in front of the hand bone's axis, at the knuckles (measured on the mesh)
const FINGER_HALF = 0.009; // half a finger's thickness
const RELAX = 0.42;        // an empty hand: this far from straight toward a loose fist
const RELAX_R = 0.016;     // ... the fist it leans toward
const RUN_FIST = 0.7;      // running: a looser fist, further closed
/**
 * A pinched reel knob (solvePinch): each finger's joints all curl this far (degrees, index to little finger), loosely
 * closed with the index finger in front; the knob is held between the index finger's pad (this far from its last joint
 * toward the tip, 0..1) and the thumb's, its axis out of the palm, leaning this far (degrees) toward the fingertips;
 * knuckle, more at the knuckle itself (degrees), so the middle, ring and little fingers fold in toward the palm in a
 * stepped arc, the little finger tightest, instead of hanging straight from the knuckles as an open claw.
 */
const PINCH = { curl: [0, 50, 74, 82, 88], knuckle: [0, 8, 30, 40, 50], at: 0.6, lean: 10 };
/**
 * A rod hand (layAlong): where the thumb's next joints and tip go, as [angle round the handle (degrees, from the
 * palm's side toward the top), the bone's axis this far out from the surface (m)], each as far toward the rod's tip as
 * the bone reaches: the thumb lies along the top pointing up the rod (the four fingers wrap round it, wrapFinger).
 */
const THUMB_LAY = [[28, 0.011], [74, 0.0095], [94, 0.008]];
/**
 * The rod hand's grip (degrees): the handle turned this far off square across the fist toward the fingers (oblique),
 * and the wrist this far toward the little finger (ulnar); the rod then runs 90 - oblique - ulnar off the forearm. back:
 * how far (m) behind the knuckles the handle crosses the palm's middle.
 */
const ROD_GRIP = { oblique: 45, ulnar: 15, back: 0.025 };
/** The diagonal grip's share is taken in this many steps (each a fist pose of its own, eased between as poses are). */
const ROD_STEPS = 40;
const POSES = new Map();
const _m = new THREE.Matrix4(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

/** The hand's finger chains, rest pose and the frame of its grip (hand space). */
function handRig(bones, s) {
  const hand = bones[`${s}Hand`], socket = bones[`${s}HandGrip`];
  const chains = FINGERS.map((f) => [1, 2, 3].map((i) => bones[`${s}Hand${f}${i}`]));
  const list = chains.flat();
  const rest = list.map((b) => b.quaternion.clone());
  const pos = (b) => b.position;
  const along = pos(bones[`${s}HandMiddle1`]).clone().normalize();
  const k = pos(bones[`${s}HandIndex1`]).clone().add(pos(bones[`${s}HandPinky1`])).multiplyScalar(0.5).addScaledVector(along, -0.012);
  const palm = socket.position.clone().sub(k).normalize();
  const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(socket.quaternion).normalize();
  const near = new THREE.Vector3().crossVectors(axis, palm).normalize();
  // tip of each last bone: as long as the bone before it, a little shorter
  const tip = chains.map((c) => new THREE.Vector3(0, c[2].position.length() * (c[0].name.includes('Thumb') ? 0.75 : 1.0), 0));
  // along the handle toward the index finger's side
  const toIndex = axis.clone().multiplyScalar(Math.sign(pos(bones[`${s}HandIndex1`]).clone().sub(pos(bones[`${s}HandPinky1`])).dot(axis)) || 1);
  return { key: `${s}`, toIndex, hand, socket, chains, list, rest, along, k, palm, axis, near, tip, grip0: socket.position.clone() };
}

/** Handle radius (m) the fist's frame is measured on (a rod's reel seat); see RealAngler.gripFrame. */
const FRAME_R = 0.018;

/**
 * The fist's frame on a handle (socket space): top, across the handle away from where the middle and ring fingers
 * wrap round it (their middle joints), so a reel's stem below the handle comes out between those two fingers and the
 * thumb lies over the top; tip, the sign of the index finger's way along the socket's +y.
 */
function gripFrame(rig) {
  const p = solveGrip(rig, FRAME_R), m = new THREE.Matrix4();
  const joint = (ci) => {   // the finger's middle joint in hand space, closed round the handle
    const ch = rig.chains[ci];
    return ch[1].position.clone().applyMatrix4(m.compose(ch[0].position, p.q[ci * 3], ch[0].scale));
  };
  const top = joint(2).add(joint(3)).multiplyScalar(0.5).sub(p.at).applyQuaternion(rig.socket.quaternion.clone().invert()).negate();
  top.y = 0;
  if (top.lengthSq() < 1e-10) top.set(1, 0, 0);
  return { top: top.normalize(), tip: rig.toIndex.dot(rig.axis) >= 0 ? 1 : -1 };
}

/** Local quaternions of every finger bone (hand.list order) and the socket position for a handle radius r. */
function gripPose(rig, r, pinch = false, running = false, along = null) {
  const key = `${rig.key}:${Math.round(r * 1000)}:${pinch ? 'p' : r > 0 ? (along ? 't' + along.key : 'g') : running ? 'run' : 'rest'}`;
  let p = POSES.get(key);
  if (p) return p;
  if (!(r > 0)) {
    const fist = solveGrip(rig, RELAX_R);
    const k = running ? RUN_FIST : RELAX;
    p = { q: rig.rest.map((q, i) => q.clone().slerp(fist.q[i], k)), at: rig.grip0.clone() };
  } else if (pinch) {
    p = solvePinch(rig, r);   // the knob between the thumb's pad and the index finger's side, the palm facing it
  } else if (along) {   // a rod hand (rodFrame): the diagonal grip, every finger wrapped round, the thumb along the top
    p = solveRod(rig, r, along.T, along.back);
    layAlong(rig, p, along, r, 0, THUMB_LAY);
  } else {   // a plain fist round a handle: the thumb round the near side, the fingers wrapped close round the far side
    p = solveGrip(rig, r);
    for (let ci = 1; ci < 5; ci++) p.q.splice(ci * 3, 3, ...wrapFinger(rig, ci, p.at, rig.axis, r + FINGER_HALF, ROD_WRAP));
  }
  POSES.set(key, p);
  return p;
}

/**
 * The rod hand's fist on the diagonal handle (rodFrame): the handle's axis runs along T (hand space, toward the rod's tip)
 * through the palm's middle, back (m) behind the knuckles: over the index finger's base and the heel of the hand. The
 * fingers curl about the knuckle line, as fingers do, each joint until the next one
 * touches the handle (a finger's thickness out from its surface), so the handle lies obliquely across them. The
 * thumb starts from the straight grip (layAlong then lays it along the top). Same shape as solveGrip's result.
 */
function solveRod(rig, r, T, back) {
  const { palm, k } = rig;
  const c = k.clone().addScaledVector(palm, PALM + r).addScaledVector(rig.along, -back);
  const straight = solveGrip(rig, r);
  const q = [];
  for (let i = 0; i < 3; i++) q.push(straight.q[i].clone());   // the thumb: layAlong lays it along the top
  for (let ci = 1; ci < 5; ci++) q.push(...wrapFinger(rig, ci, c, T, r + FINGER_HALF, ROD_WRAP));
  return { q, at: c };
}

/**
 * How a finger closes round a handle (wrapFinger): each joint's range (degrees, knuckle, middle, last joint), and
 * how much more the skin toward the tip stands off the bone (m per joint); least (optional), each joint's smallest bend.
 */
const ROD_WRAP = { most: [95, 110, 85], bulge: 0.0015 };
/**
 * The knob hand's middle, ring and little fingers, tucked into the palm round a thin roll (m): a loose fist, each joint
 * bent at least least (degrees) so none stands out straight.
 */
const TUCK = { r: 0.011, back: 0.028, least: [60, 85, 55], most: [100, 110, 90] };

/**
 * One finger (chain ci, 1..4) closed round a cylinder: its axis through c along T (hand space), each bone's axis R from
 * it (the surface plus half a finger). The finger bends as a finger does, every joint about one hinge across it (the
 * way that brings it toward the palm), from the rest pose: first joint by joint from the knuckle out, each bone swung
 * until it lies along the surface (its middle and its end at R, never inside), then a few rounds of small changes to
 * all three together, so the whole finger hugs the handle with no gap and no joint through it. Returns the three bones'
 * local quaternions.
 */
function wrapFinger(rig, ci, c, T, R, opt) {
  const chain = rig.chains[ci], tip = rig.tip[ci];
  const rest = [0, 1, 2].map((i) => rig.rest[ci * 3 + i]);
  const M = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()], m = new THREE.Matrix4();
  const P = new THREE.Vector3(), N = new THREE.Vector3(), w = new THREE.Vector3(), X = new THREE.Vector3();
  const qa = new THREE.Quaternion(), loc = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
  // the hinge (hand space): across the finger's first bone and the palm's normal, signed so + closes toward the palm
  m.compose(chain[0].position, rest[0], chain[0].scale);
  const d0 = w.copy(chain[1].position).applyMatrix4(m).sub(P.setFromMatrixPosition(m)).normalize();
  const H = new THREE.Vector3().crossVectors(d0, rig.palm);
  if (H.lengthSq() < 1e-8) H.copy(rig.axis);
  H.normalize();
  if (X.copy(d0).applyAxisAngle(H, 0.1).sub(d0).dot(rig.palm) < 0) H.negate();
  const ang = [0, 0, 0];
  // the chain for these angles: each bone's rest turn, then its bend about H (hand space) at its own joint
  const pose = (a) => {
    for (let i = 0; i < 3; i++) {
      qa.setFromAxisAngle(H, THREE.MathUtils.degToRad(a[i]));
      // (a turn about the hand-space H, put into the bone's parent frame: parent^-1 * turn * parent * rest)
      if (i === 0) loc[0].copy(qa).multiply(rest[0]);
      else { M[i - 1].decompose(N, _qp2, X.set(1, 1, 1)); loc[i].copy(_qp2).invert().multiply(qa).multiply(_qp2).multiply(rest[i]); }
      m.compose(chain[i].position, loc[i], chain[i].scale);
      if (i === 0) M[0].copy(m); else M[i].multiplyMatrices(M[i - 1], m);
    }
  };
  const off = (V) => { w.copy(V).sub(c); return w.addScaledVector(T, -w.dot(T)).length(); };
  // how far bone j is from lying on the surface: its middle and end (the end counts most), well inside costs much more
  const boneCost = (j) => {
    P.setFromMatrixPosition(M[j]);
    N.copy(j < 2 ? chain[j + 1].position : tip).applyMatrix4(M[j]);
    const Rj = R + opt.bulge * j;
    let s = 0;
    for (const [t, wt] of [[0.5, 0.6], [1, 1]]) {
      const o = off(X.copy(P).lerp(N, t)), e = o - Rj;
      s += wt * (e >= 0 ? e * e : 30 * e * e);
    }
    return s;
  };
  // joint by joint from the knuckle
  for (let j = 0; j < 3; j++) {
    let best = 0, bc = Infinity;
    for (let d = opt.least?.[j] ?? 0; d <= opt.most[j]; d += 1) {
      ang[j] = d; pose(ang);
      const e = boneCost(j);
      if (e < bc) { bc = e; best = d; }
    }
    ang[j] = best;
  }
  // then all together, a degree at a time
  const total = () => { pose(ang); return boneCost(0) + boneCost(1) + boneCost(2); };
  let cur = total();
  for (let round = 0; round < 40; round++) {
    let moved = false;
    for (let j = 0; j < 3; j++) for (const s of [1, -1]) {
      const was = ang[j];
      ang[j] = THREE.MathUtils.clamp(was + s, opt.least?.[j] ?? 0, opt.most[j]);
      if (ang[j] === was) continue;
      const e = total();
      if (e < cur - 1e-12) { cur = e; moved = true; } else ang[j] = was;
    }
    if (!moved) break;
  }
  pose(ang);
  return loc.map((l) => l.clone());
}
const _qp2 = new THREE.Quaternion();

/**
 * A reel knob held in a pinch (grip(..., pinch)): the thumb and index finger curled (PINCH.curl), the knob between the
 * index finger's pad and the thumb's, the middle, ring and little fingers tucked into the palm (TUCK); the knob's axis runs out of the palm (leaning
 * PINCH.lean toward the fingertips), so the palm faces the reel. Same shape as solveGrip's result (at: the knob's middle),
 * plus knob: its axis and across (from the index finger's pad toward the thumb's), hand space.
 */
function solvePinch(rig, r) {
  const { chains, tip } = rig, H = rig.axis;
  const A = rig.along.clone().normalize();
  const X = rig.toIndex.clone().addScaledVector(A, -rig.toIndex.dot(A)).normalize();
  const N = rig.palm.clone().addScaledVector(A, -rig.palm.dot(A)).addScaledVector(X, -rig.palm.dot(X)).normalize();
  const start = solveGrip(rig, r);   // the thumb starts from the straight grip's (round the handle's near side)
  const q = [], rot = new THREE.Quaternion(), v = new THREE.Vector3(), w = new THREE.Vector3(), pq = new THREE.Quaternion();
  const chainPose = (ci, from) => {
    const chain = chains[ci], loc = from.map((x) => x.clone());
    const M = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
    const build = () => { for (let i = 0; i < 3; i++) { _m.compose(chain[i].position, loc[i], chain[i].scale); if (i === 0) M[0].copy(_m); else M[i].multiplyMatrices(M[i - 1], _m); } };
    const turn = (j, sw) => {   // turn bone j by sw (hand space) about its own joint
      if (j > 0) M[j - 1].decompose(_v2, pq, _v3.set(1, 1, 1)); else pq.identity();
      loc[j] = pq.clone().invert().multiply(sw).multiply(pq).multiply(loc[j]);
      build();
    };
    build();
    return { loc, M, turn, end: (j) => (j < 3 ? new THREE.Vector3().setFromMatrixPosition(M[j]) : tip[ci].clone().applyMatrix4(M[2])) };
  };
  // the fingers: each joint curled the same, about the knuckle line toward the palm's side
  const fingers = [];
  for (let ci = 1; ci < 5; ci++) {
    const f = chainPose(ci, rig.rest.slice(ci * 3, ci * 3 + 3));
    for (let j = 0; j < 3; j++) {
      const P = f.end(j);
      v.copy(f.end(j + 1)).sub(P);
      rot.setFromAxisAngle(H, 0.05);
      const sg = w.copy(v).applyQuaternion(rot).sub(v).dot(rig.palm) >= 0 ? 1 : -1;
      f.turn(j, rot.setFromAxisAngle(H, sg * THREE.MathUtils.degToRad(PINCH.curl[ci] + (j === 0 ? PINCH.knuckle[ci] : 0))));
    }
    fingers.push(f);
  }
  // the knob's middle: off the index finger's tip pad toward where the thumb's tip would close, across the knob's axis
  const lean = THREE.MathUtils.degToRad(PINCH.lean);
  const kAxis = N.clone().multiplyScalar(Math.cos(lean)).addScaledVector(A, Math.sin(lean)).normalize();
  const ix = fingers[0], th = chainPose(0, start.q.slice(0, 3));
  const pad = ix.end(2).lerp(ix.end(3), PINCH.at);
  const u = th.end(3).sub(pad); u.addScaledVector(kAxis, -u.dot(kAxis)).normalize();
  const C = pad.addScaledVector(u, FINGER_HALF + r);
  // the thumb: its tip brought onto the knob's far side (a few rounds of turning each bone toward it, tip first)
  const Pt = C.clone().addScaledVector(u, r + 0.6 * FINGER_HALF);
  for (let it = 0; it < 10; it++) {
    for (let j = 2; j >= 0; j--) {
      const P = th.end(j);
      const sw = rot.setFromUnitVectors(v.copy(th.end(3)).sub(P).normalize(), w.copy(Pt).sub(P).normalize());
      const a = 2 * Math.acos(Math.min(1, Math.abs(sw.w))), most = j === 0 ? 0.15 : 0.4;
      if (a > most) sw.slerp(pq.identity(), 1 - most / a);
      th.turn(j, sw.clone());
    }
  }
  th.loc.forEach((l) => q.push(l.clone()));
  fingers[0].loc.forEach((l) => q.push(l.clone()));
  // the middle, ring and little fingers tucked in, closed round a thin roll across the palm (a loose fist): none stands out
  const roll = rig.k.clone().addScaledVector(rig.palm, PALM + TUCK.r).addScaledVector(rig.along, -TUCK.back);
  const across = X.clone();
  for (let ci = 2; ci < 5; ci++) q.push(...wrapFinger(rig, ci, roll, across, TUCK.r + FINGER_HALF, { least: TUCK.least, most: TUCK.most, bulge: ROD_WRAP.bulge }));
  return { q, at: C, knob: { axis: kAxis, across: u } };
}

/**
 * The rod hand's frame (RealAngler.rodFrame) for a share w (0..1) of the diagonal grip: T, the rod's way toward its tip in
 * hand space, turned w * ROD_GRIP.oblique from the knuckle line toward the fingers; fore, the forearm's way, turned
 * w * ROD_GRIP.ulnar from the hand's own line toward the index side (the wrist bent a little toward the little finger), so
 * the rod runs that much off square with the forearm; top, away from where the middle and ring fingers wrap (as gripFrame).
 */
function rodFrame(rig, w = 1) {
  const A = rig.along.clone().normalize();
  const K = rig.toIndex.clone().addScaledVector(A, -rig.toIndex.dot(A)).normalize();
  const th = THREE.MathUtils.degToRad(w * ROD_GRIP.oblique), de = THREE.MathUtils.degToRad(w * ROD_GRIP.ulnar), back = w * ROD_GRIP.back;
  const T = K.clone().multiplyScalar(Math.cos(th)).addScaledVector(A, Math.sin(th)).normalize();
  const fore = A.clone().multiplyScalar(Math.cos(de)).addScaledVector(K, Math.sin(de)).normalize();
  const p = solveRod(rig, FRAME_R, T, back), m = new THREE.Matrix4();
  const joint = (ci) => { const ch = rig.chains[ci]; return ch[1].position.clone().applyMatrix4(m.compose(ch[0].position, p.q[ci * 3], ch[0].scale)); };
  const topH = joint(2).add(joint(3)).multiplyScalar(0.5).sub(p.at).negate();
  topH.addScaledVector(T, -topH.dot(T));
  if (topH.lengthSq() < 1e-10) topH.copy(rig.palm).negate();
  topH.normalize();
  const sInv = rig.socket.quaternion.clone().invert();
  return { T, back, top: topH.clone().applyQuaternion(sInv), axis: T.clone().applyQuaternion(sInv), fore, tip: 1, key: Math.round(w * ROD_STEPS) };
}

/**
 * A rod hand's thumb or index finger (chain ci) laid along the handle instead of wrapped straight round it: joint by
 * joint, each bone swings so the next joint (or the tip) lands on the line along the handle given by plan
 * (THUMB_LAY: the angle round it from the palm's side toward the top, frame.top, and the bone's axis
 * height over the surface), as far toward the rod's tip (frame.T, hand space) as the bone reaches. In place on p.
 */
function layAlong(rig, p, frame, r, ci, plan) {
  const ch = rig.chains[ci], ax = frame.T || rig.toIndex, c = p.at;
  const up = frame.top.clone().applyQuaternion(rig.socket.quaternion);
  up.addScaledVector(ax, -up.dot(ax)).normalize();
  const side = new THREE.Vector3().crossVectors(up, ax).normalize();
  if (side.dot(rig.palm) > 0) side.negate();          // rig.palm points from the palm into the handle
  const loc = ch.map((b, i) => p.q[ci * 3 + i].clone());
  const M = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()], m = new THREE.Matrix4();
  const build = (from) => {
    for (let i = from; i < 3; i++) {
      m.compose(ch[i].position, loc[i], ch[i].scale);
      if (i === 0) M[0].copy(m); else M[i].multiplyMatrices(M[i - 1], m);
    }
  };
  build(0);
  const P = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), rel = new THREE.Vector3();
  const pq = new THREE.Quaternion(), sw = new THREE.Quaternion(), tmp = new THREE.Vector3();
  for (let j = 0; j < 3; j++) {
    P.setFromMatrixPosition(M[j]);
    N.copy(j < 2 ? ch[j + 1].position : rig.tip[ci]).applyMatrix4(M[j]);
    const L = N.distanceTo(P), a = THREE.MathUtils.degToRad(plan[j][0]), R = r + plan[j][1];
    B.copy(c).addScaledVector(side, Math.cos(a) * R).addScaledVector(up, Math.sin(a) * R);   // the line's foot
    rel.copy(P).sub(B);
    const t0 = rel.dot(ax), d = rel.addScaledVector(ax, -t0).length();
    B.addScaledVector(ax, t0 + (d < L ? Math.sqrt(L * L - d * d) : 0));                    // the joint's spot on it
    sw.setFromUnitVectors(N.sub(P).normalize(), B.sub(P).normalize());
    if (j > 0) M[j - 1].decompose(tmp, pq, N.set(1, 1, 1)); else pq.identity();
    loc[j] = pq.clone().invert().multiply(sw).multiply(pq).multiply(loc[j]);
    build(j);
  }
  loc.forEach((q, i) => { p.q[ci * 3 + i] = q; });
}

function solveGrip(rig, r, shift = 0) {
  const { chains, axis, palm, k, tip } = rig;
  const c = k.clone().addScaledVector(palm, PALM + r).addScaledVector(rig.toIndex, shift);   // the handle's axis passes through here
  const R = r + FINGER_HALF;
  // in a slice across the handle: e1 = toward the fingertips (along the palm), e2 = palm normal (away from the palm)
  const e1 = rig.along.clone().addScaledVector(axis, -rig.along.dot(axis)).normalize();
  const e2 = palm.clone().addScaledVector(axis, -palm.dot(axis)).normalize();
  const q = [];
  chains.forEach((chain, ci) => {
    const thumb = ci === 0;
    const loc = chain.map((b, i) => b.quaternion.copy(rig.rest[ci * 3 + i]));
    // hand-space matrix of each bone, rebuilt as the chain bends
    const M = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
    const build = (from) => {
      for (let i = from; i < 3; i++) {
        _m.compose(chain[i].position, loc[i], chain[i].scale);
        if (i === 0) M[0].copy(_m); else M[i].multiplyMatrices(M[i - 1], _m);
      }
    };
    build(0);
    for (let j = 0; j < 3; j++) {
      const P = _v1.setFromMatrixPosition(M[j]);
      const nextLocal = j < 2 ? chain[j + 1].position : tip[ci];
      const N = _v2.copy(nextLocal).applyMatrix4(M[j]);
      const L = N.distanceTo(P);
      // where the joint is round the handle: angle in the slice (0 = toward the fingertips, + = away from the palm)
      const rel = P.clone().sub(c), z = rel.dot(axis);
      const ang = Math.atan2(rel.dot(e2), rel.dot(e1));
      // fingers go round over the fingertip side (angle rising from about -90 through 0 toward +90),
      // the thumb from the wrist side over the far side (angle falling from about 180 toward 90)
      const dir = thumb ? -1 : 1;
      let best = null, bestErr = Infinity;
      for (let d = 0; d <= 240; d += 1) {
        const a = ang + dir * THREE.MathUtils.degToRad(d);
        const Rj = R + 0.0025 * j;     // a little wider toward the tips: the skin there bulges past the bone
        const T = _v3.copy(c).addScaledVector(axis, z).addScaledVector(e1, Math.cos(a) * Rj).addScaledVector(e2, Math.sin(a) * Rj);
        const err = Math.abs(T.distanceTo(P) - L);
        if (err < bestErr - 1e-6) { bestErr = err; best = T.clone(); }
        if (err < 0.0015) break;      // the first point round the handle at the bone's length
      }
      // swing the bone (in hand space) so its next joint points at that spot, then back to its local rotation
      const from = N.clone().sub(P).normalize(), to = best.sub(P).normalize();
      const sw = new THREE.Quaternion().setFromUnitVectors(from, to);
      const limit = thumb && j === 0 ? 0.9 : 1.9;                   // the thumb's base turns less
      const ang2 = 2 * Math.acos(Math.min(1, Math.abs(sw.w)));
      if (ang2 > limit) sw.slerp(new THREE.Quaternion(), 1 - limit / ang2);
      const parentQ = new THREE.Quaternion();
      if (j > 0) M[j - 1].decompose(_v3, parentQ, _v2.set(1, 1, 1));
      const worldQ = parentQ.clone().multiply(loc[j]);
      loc[j] = parentQ.clone().invert().multiply(sw.multiply(worldQ));
      build(j);
    }
    loc.forEach((l) => q.push(l.clone()));
  });
  chains.flat().forEach((b, i) => b.quaternion.copy(rig.rest[i]));
  return { q, at: c };
}

/**
 * A copy of the material that, while the camera is at the head (first person), leaves out what the neck and head
 * bones carry (the head, the hood, the collar), every fragment within uFpR of uFpCenter and the inside faces of
 * the clothes, so looking down shows the chest, arms, legs and feet. Other views (the water's mirror camera) and
 * the shadow map, which draws with its own depth material, still see the whole person. uFpR = 0: as the original.
 */
function fpClipMaterial(src, clip) {
  const m = src.clone();
  const prev = src.onBeforeCompile, prevKey = src.customProgramCacheKey?.bind(src);
  m.onBeforeCompile = function (shader, renderer) {
    prev?.call(this, shader, renderer);
    Object.assign(shader.uniforms, clip);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFpWorld;\nvarying float vFpHead;\nuniform vec2 uFpBones;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vFpWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vFpHead = 0.0;
        #ifdef USE_SKINNING
          for (int i = 0; i < 4; i++) {
            float j = skinIndex[i];
            if (abs(j - uFpBones.x) < 0.5 || abs(j - uFpBones.y) < 0.5) vFpHead += skinWeight[i];
          }
        #endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFpWorld;\nvarying float vFpHead;\nuniform vec3 uFpCenter;\nuniform float uFpR;')
      .replace('void main() {', `void main() {
        if (uFpR > 0.0 && distance(cameraPosition, uFpCenter) < uFpR + 0.4) {
          if (!gl_FrontFacing || vFpHead > 0.5) discard;
          vec3 fpD = vFpWorld - uFpCenter;
          if (dot(fpD, fpD) < uFpR * uFpR) discard;
        }`);
  };
  m.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|fpclip`;
  return m;
}

/**
 * Turn an upper arm (in world space) from its arm now, u0 then f0 (the upper arm, then the forearm), so that u0 lies
 * along u1 and the arm's bend faces n1 (the normal of the plane it is to bend in, as u0 x f0 is now): the roll goes
 * with the bend. hinge: that bend's normal in the upper arm's own space, eased toward the arm's own as it is bent
 * (ARM_PLANE) and kept while it is near straight (where its own bend has no steady way). False (nothing done) when
 * there is none yet.
 */
function aimArm(bone, u0, f0, u1, n1, hinge) {
  bone.getWorldQuaternion(_qw);
  _ay.crossVectors(u0, f0);
  const bent = _ay.length() / (u0.length() * f0.length() + 1e-9);
  if (bent > ARM_PLANE.from) {   // (eased toward the arm's own bend, the more so the more it is bent)
    _ay.normalize().applyQuaternion(_qArm.copy(_qw).invert());
    if (hinge.lengthSq() < 0.5) hinge.copy(_ay);
    else hinge.lerp(_ay, ARM_PLANE.ease * THREE.MathUtils.smoothstep(bent, ARM_PLANE.from, ARM_PLANE.to)).normalize();
  }
  if (hinge.lengthSq() < 0.5) return false;
  _ay.copy(hinge).applyQuaternion(_qw);
  _ax.copy(u0).normalize();
  _ay.addScaledVector(_ax, -_ay.dot(_ax)).normalize();
  _M.makeBasis(_ax, _ay, _az.crossVectors(_ax, _ay));
  _ax.copy(u1).normalize();
  _ay.copy(n1).addScaledVector(_ax, -n1.dot(_ax));
  if (_ay.lengthSq() < 1e-12) return false;
  _ay.normalize();
  _M2.makeBasis(_ax, _ay, _az.crossVectors(_ax, _ay));
  _q.setFromRotationMatrix(_M2.multiply(_M.transpose()));
  _qw.premultiply(_q);
  bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.copy(_qp.invert().multiply(_qw));
  bone.updateMatrixWorld(true);
  return true;
}
const _ax = new THREE.Vector3(), _ay = new THREE.Vector3(), _az = new THREE.Vector3();
const _qArm = new THREE.Quaternion();

/** Turn a bone (in world space) so that the world vector `from` points along `to`. */
function aim(bone, from, to) {
  if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) return;
  _q.setFromUnitVectors(from.normalize(), to.normalize());
  bone.getWorldQuaternion(_qw);
  _qw.premultiply(_q);
  bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.copy(_qp.invert().multiply(_qw));
  bone.updateMatrixWorld(true);
}
