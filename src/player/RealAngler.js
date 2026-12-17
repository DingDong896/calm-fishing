import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadGLTF } from '../core/loadModel.js';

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
 *   angler.captureOuterPose()      the arms as posed now are what the shadow and the water's reflection show
 *                                  this frame; reach() again for the eye's own view (first person)
 *   angler.turnWrist(hand, axis, a) cock the wrist: turn the hand by a (rad) about an axis in its own space
 *   angler.socket('right'|'left')  the hand's grip bone: add a rod, axe or tiller grip to it (its +y runs
 *                                  along the held object, the origin is the middle of the fist)
 *   angler.grip(hand, radius, pinch)  close that hand round a handle of this radius (m); 0 / null = a relaxed,
 *                                  empty hand (a loose fist while running). pinch: a small knob held in thumb,
 *                                  index and middle finger, ring and little finger curled loosely. The fingers wrap the handle and the socket moves to its axis,
 *                                  so a thick rod grip sits on the palm instead of inside it. Call it before
 *                                  reach() whenever what the hand holds changes (it eases over ~0.1 s).
 *                                  hand: 'right' / 'left', or the bone side 'Right' / 'Left'.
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

export function createRealAngler(opts) {
  return SRC ? new RealAngler(opts) : null;
}

const _S = new THREE.Vector3(), _E = new THREE.Vector3(), _W = new THREE.Vector3(), _G = new THREE.Vector3();
const _T = new THREE.Vector3(), _Tw = new THREE.Vector3(), _P = new THREE.Vector3(), _d = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _qp = new THREE.Quaternion();
const _qw = new THREE.Quaternion(), _y = new THREE.Vector3(), _c = new THREE.Vector3(), _dir = new THREE.Vector3(), _F = new THREE.Vector3();
const _V = new THREE.Vector3(), _M = new THREE.Matrix4(), _M2 = new THREE.Matrix4();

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
    for (const s of ['Left', 'Right']) {
      const hr = handRig(this.bones, s);
      this._hands[s] = { rig: hr, want: 0, q: hr.list.map((b) => b.quaternion.clone()), at: hr.grip0.clone(), fresh: true };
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
  grip(hand, r = 0, pinch = false) {
    const s = hand === 'Left' || hand === 'Right' ? hand : this._side[hand];
    if (this._hands[s]) { this._hands[s].want = r > 0 ? r : 0; this._hands[s].pinch = r > 0 && pinch; }
  }

  _poseHands(k) {
    for (const s in this._hands) {
      const h = this._hands[s], pose = gripPose(h.rig, h.want, h.pinch, this._running);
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
    this._outer.on = false;                                                                // ... and its outer pose
    this.mixer.update(dt);
    this._poseHands(1 - Math.exp(-dt * 16));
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
   * Call after animate() each frame; the next animate() restores the clip pose.
   */
  reach(targets = {}) {
    this.root.updateWorldMatrix(true, true);
    for (const hand of ['right', 'left']) {
      const t = targets[hand];
      if (!t) continue;
      const side = this._side[hand];
      const sx = side === 'Left' ? 1 : -1;
      _P.set(0.8 * sx, -0.6, -1.2).transformDirection(this.root.matrixWorld);
      const dir = targets[`${hand}Dir`], face = targets[`${hand}Face`];
      if (face) _F.copy(face.dir).transformDirection(this.root.matrixWorld);
      this._solveArm(side, _T.copy(t).applyMatrix4(this.root.matrixWorld), _P,
        dir ? _dir.copy(dir).transformDirection(this.root.matrixWorld) : null,   // own vector: _d is scratch below
        face ? face.local : null);
    }
  }

  _solveArm(side, T, pole, dir, faceLocal = null) {
    const up = this.bones[`${side}Arm`], lo = this.bones[`${side}ForeArm`];
    const hand = this.bones[`${side}Hand`], grip = this.bones[`${side}HandGrip`];
    // with a direction, the hand's final world rotation is fixed up front (the clip's hand, turned so the grip
    // runs along dir); the wrist target follows from it, so the grip lands on T and lies along dir exactly
    let Qh = null;
    if (dir) {
      grip.getWorldQuaternion(_q);
      _y.set(0, 1, 0).applyQuaternion(_q);
      _qp.setFromUnitVectors(_y.normalize(), _c.copy(dir).normalize());
      Qh = hand.getWorldQuaternion(new THREE.Quaternion()).premultiply(_qp);
      if (faceLocal) { // then twist about dir until the grip's faceLocal axis points along _F (both seen across dir)
        _c.copy(dir).normalize();
        _a.copy(faceLocal).applyQuaternion(_q).applyQuaternion(_qp);
        _a.addScaledVector(_c, -_a.dot(_c));
        _b.copy(_F).addScaledVector(_c, -_F.dot(_c));
        if (_a.lengthSq() > 1e-8 && _b.lengthSq() > 1e-8) {
          const ang = Math.atan2(_c.dot(_S.crossVectors(_a, _b)), _a.dot(_b));
          Qh.premultiply(_qp.setFromAxisAngle(_c, ang));
        }
      }
    }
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
      _b.copy(pole).addScaledVector(_d, -pole.dot(_d)).normalize();
      const A = Math.acos(THREE.MathUtils.clamp((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1));
      _a.copy(_S).addScaledVector(_d, Math.cos(A) * a).addScaledVector(_b, Math.sin(A) * a);   // new elbow
      aim(up, _E.sub(_S), _c.copy(_a).sub(_S));
      lo.getWorldPosition(_E); hand.getWorldPosition(_W);
      _Tw.copy(_S).addScaledVector(_d, dist);
      aim(lo, _W.sub(_E), _Tw.sub(_E));
      if (Qh) {
        hand.parent.getWorldQuaternion(_qp);
        hand.quaternion.copy(_qp.invert().multiply(Qh));
        hand.updateMatrixWorld(true);
      }
    }
  }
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
const PINCH_SHIFT = 0.018; // a pinched knob sits this far toward the index finger from the palm's middle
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

/** Local quaternions of every finger bone (hand.list order) and the socket position for a handle radius r. */
function gripPose(rig, r, pinch = false, running = false) {
  const key = `${rig.key}:${Math.round(r * 1000)}:${pinch ? 'p' : r > 0 ? 'g' : running ? 'run' : 'rest'}`;
  let p = POSES.get(key);
  if (p) return p;
  if (!(r > 0)) {
    const fist = solveGrip(rig, RELAX_R);
    const k = running ? RUN_FIST : RELAX;
    p = { q: rig.rest.map((q, i) => q.clone().slerp(fist.q[i], k)), at: rig.grip0.clone() };
  } else if (pinch) {
    // the knob sits between the thumb and the first two fingers, toward the index side of the palm
    p = solveGrip(rig, r, PINCH_SHIFT);
    const loose = solveGrip(rig, RELAX_R);
    for (let i = 9; i < 15; i++) p.q[i] = rig.rest[i].clone().slerp(loose.q[i], 0.8);   // ring and little finger
  } else p = solveGrip(rig, r);
  POSES.set(key, p);
  return p;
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
