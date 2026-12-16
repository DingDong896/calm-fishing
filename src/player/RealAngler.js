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
 *   angler.setBodyVisible(v)       false for first person: the head and hood fold away, arms and body stay
 * Extras:
 *   angler.steering = true         while seated: the right hand rests on a tiller (clip sit_tiller)
 *   angler.play('chop' | 'cast')   a one-shot clip on top of the base pose; returns its duration (s)
 *   angler.socket('right'|'left')  the hand's grip bone: add a rod, axe or tiller grip to it (its +y runs
 *                                  along the held object, the origin is the middle of the fist)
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

export function createRealAngler(opts) {
  return SRC ? new RealAngler(opts) : null;
}

const _S = new THREE.Vector3(), _E = new THREE.Vector3(), _W = new THREE.Vector3(), _G = new THREE.Vector3();
const _T = new THREE.Vector3(), _Tw = new THREE.Vector3(), _P = new THREE.Vector3(), _d = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _qp = new THREE.Quaternion();
const _qw = new THREE.Quaternion(), _y = new THREE.Vector3(), _c = new THREE.Vector3();

export class RealAngler {
  constructor({ hands = 'anatomical' } = {}) {
    this.root = new THREE.Group();
    this.model = cloneSkinned(SRC.scene);
    this.root.add(this.model);
    this.bones = {};
    this.model.traverse((o) => {
      if (o.isBone) this.bones[o.name] = o;
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false; // skinned: the bind-pose bounds do not follow the poses
      }
    });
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
    this._setBase('idle', 0);
    this.mixer.update(0);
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
    // the feet keep pace with the ground: each clip plays at speed / the speed it was made for
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    if (this.actions.walk) this.actions.walk.timeScale = clamp(speed / CLIP_SPEED.walk, 0.5, 2.0);
    if (this.actions.run) this.actions.run.timeScale = clamp(speed / CLIP_SPEED.run, 0.6, 2.1);
    this.mixer.update(dt);
    if (this._fp) this._foldHead();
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

  setBodyVisible(v) {
    this._fp = !v;
    if (v) { this.bones.Neck.scale.setScalar(1); this.bones.Head.scale.setScalar(1); }
    else this._foldHead();
  }

  _foldHead() { this.bones.Neck.scale.setScalar(0.001); }

  /**
   * targets: { right, left } points in root space where each hand should grip (Vector3, or null to keep
   * the clip's arm). Optional rightDir / leftDir (root space): the direction the held object runs.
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
      const dir = targets[`${hand}Dir`];
      this._solveArm(side, _T.copy(t).applyMatrix4(this.root.matrixWorld), _P,
        dir ? _d.copy(dir).transformDirection(this.root.matrixWorld) : null);
    }
  }

  _solveArm(side, T, pole, dir) {
    const up = this.bones[`${side}Arm`], lo = this.bones[`${side}ForeArm`];
    const hand = this.bones[`${side}Hand`], grip = this.bones[`${side}HandGrip`];
    for (let it = 0; it < 3; it++) {
      if (dir) {
        grip.getWorldQuaternion(_q);
        _y.set(0, 1, 0).applyQuaternion(_q);
        aim(hand, _y, dir);
      }
      up.getWorldPosition(_S); lo.getWorldPosition(_E); hand.getWorldPosition(_W); grip.getWorldPosition(_G);
      const a = _S.distanceTo(_E), b = _E.distanceTo(_W);
      _Tw.copy(T).sub(_G).add(_W);                              // where the wrist must go for the grip to land on T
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
    }
  }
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
