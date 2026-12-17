import * as THREE from 'three';
import { heightAt } from '../world/terrain.js';

const _dir = new THREE.Vector3(), _look = new THREE.Vector3(), _aim = new THREE.Vector3();
const _ray = new THREE.Raycaster();
/** First person's vertical field of view (degrees): a touch wider, so the hands and the reel are in view. */
const FP_FOV = 68;
/** First person looks this far up or down (rad, about 85 degrees). */
const FP_PITCH = 1.48;
const DEG = Math.PI / 180;
/** Comfort: the view never rolls more than this (rad). */
const MAX_ROLL = 1 * DEG;

/** Third person fight framing (metres): how far the look point eases toward the fish, and the pull back. */
const FOLLOW = 0.45, FOLLOW_RUN = 0.15, FOLLOW_LIFT_Y = 0.2;
const PULL_RUN = 0.55, PULL_TENSION = 0.25;
/** Spring rates (rad/s): the fight framing settles in about 1.5-2 s, kicks die in about 0.3 s. */
const W_FOLLOW = 2.2, W_PULL = 1.8, W_SWAY = 4, W_FRAME = 3, W_KICK = 13, W_FAST = 20;
/** The hook-set kick's rate (1/s): it rises over about 4 frames at 30 fps (peak at 2 / W_HOOK s), then decays. */
const W_HOOK = 16;
/** Without a fishing() call for this long, the fight framing eases home on its own. */
const STALE = 0.25;
/**
 * Third person outdoors: the camera's least distance across the ground from the angler's middle (m), so a view
 * dragged low or a short boom never puts it inside the body (it goes out round the angler, or, with something solid
 * behind, up over the head: BODY_UP, m above the look point).
 */
const BODY_CLEAR = 1.15, BODY_UP = 0.6;

/**
 * A critically damped spring (no overshoot): x chases a target with velocity v; a kick adds velocity, so it
 * rises smoothly to a peak and decays. Stepped exactly, so it is steady at any frame rate.
 */
class Spring {
  constructor(w) { this.w = w; this.x = 0; this.v = 0; this.to = 0; }
  step(dt) {
    const w = this.w, x0 = this.x - this.to, k = (this.v + w * x0) * dt, e = Math.exp(-w * dt);
    this.x = this.to + (x0 + k) * e;
    this.v = (this.v - w * k) * e;
  }
  /** A kick that peaks at about `peak` (1/w seconds later) and then decays back. */
  kick(peak) { this.v += peak * this.w * Math.E; }
}

/**
 * A kick that rises over a few frames instead of landing at once: an impulse through three equal first-order lags,
 * so x(t) is proportional to (wt)^2 e^-wt (a soft start, a crisp peak at 2 / w s, then a smooth decay). Stepped exactly.
 */
class RiseKick {
  constructor(w) { this.w = w; this.a = 0; this.b = 0; this.x = 0; this.v = 0; }
  step(dt) {
    const u = this.w * dt, e = Math.exp(-u), a = this.a, b = this.b;
    this.x = (this.x + b * u + a * u * u / 2) * e;
    this.b = (b + a * u) * e;
    this.a = a * e;
  }
  /** Peaks at about `peak` 2 / w seconds later. */
  kick(peak) { this.a += peak * Math.E * Math.E / 2; }
}

/** Is this object actually drawn (it and every parent visible)? Hidden roofs mustn't stop the camera. */
function shown(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }

/**
 * Drag-to-orbit third person camera; press V for first person.
 *
 * Fishing: the modes call `fishing(fishRig)` once per frame with the FishRig snapshot (src/fishing/FishRig.js),
 * best before `update()` (then it reacts in the same frame; called after, it is one frame later, which is fine).
 * Not calling it is safe: the framing eases back home on its own. Nothing here changes yaw or pitch, so the
 * player's own camera moves always apply at once; everything fishing does is a small offset on top.
 */
export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.yaw = Math.PI;      // looking toward -z initially (water side set in ShoreMode)
    this.pitch = 0.35;
    this.distance = 6;
    this.firstPerson = false;
    this._target = new THREE.Vector3();
    this._smooth = new THREE.Vector3();   // the angler's position (look height), eased
    this._inRoom = new THREE.Vector3();   // indoors: the push that keeps the look point inside the room, eased
    this._shake = 0;    // how far the view is kicked right now (rad), for logs
    this.shoulder = 0.8; // over-the-shoulder offset so the angler never hides the float
    this._sh = this.shoulder; // the offset in use (eases to the tighter indoor one)
    this.bounds = null;  // { x0, x1, y0, y1, z0, z1 } world box to stay inside (e.g. indoors), or null
    this._boom = 6;      // current (possibly shortened) camera distance
    this._closeFP = false;
    this.colliders = [];
    this.sensitivity = 1; // mouse look speed (settings)
    this.invertY = false; // outdoors: solid things (houses, stalls, built walls) the camera won't pass through
    this.eyeSource = null; // first person: an object with fpEye(out, yaw, pitch, dt) placing the eye (Player)
    this._fovK = 0;        // 0 third person .. 1 first person field of view
    this._baseFov = camera.fov;

    // fishing: the last snapshot and how long ago it came
    this._fish = null; this._fishAge = Infinity; this._clock = 0;
    this._absorbUntil = -1; this._pendingShake = 0; this._shakeSign = 1; this._headSign = 1; this._pump = 0;
    // third person framing: look point offset (x, y, z) and the extra boom on runs
    this._fx = new Spring(W_FOLLOW); this._fy = new Spring(W_FOLLOW); this._fz = new Spring(W_FOLLOW);
    this._pull = new Spring(W_PULL);
    // first person posture under load (view up, yaw left, roll) and the lift to keep a held fish framed
    this._swUp = new Spring(W_SWAY); this._swYaw = new Spring(W_SWAY); this._swRoll = new Spring(W_SWAY);
    this._frame = new Spring(W_FRAME);
    // kicks: view up (rad), yaw left (rad), roll (rad), height (m); slow = hook/lift/cast, fast = tiny ticks
    this._kUp = new Spring(W_KICK); this._kUpF = new Spring(W_FAST);
    this._kYaw = new Spring(W_KICK); this._kYawF = new Spring(W_FAST);
    this._kRoll = new Spring(W_FAST); this._kH = new Spring(W_KICK);
    // the hook set's view kick and lift: spread over a few frames (most of a plain kick lands in the first)
    this._kHook = new RiseKick(W_HOOK); this._kHookH = new RiseKick(W_HOOK);
    this._springs = [this._fx, this._fy, this._fz, this._pull, this._swUp, this._swYaw, this._swRoll, this._frame,
      this._kUp, this._kUpF, this._kYaw, this._kYawF, this._kRoll, this._kH, this._kHook, this._kHookH];
  }

  /** Outdoors: shorten the boom so the camera stops just in front of the first solid thing behind the angler. */
  _clearBoom(from, dir, want) {
    if (!this.colliders.length) return want;
    _ray.set(from, dir); _ray.far = want + 0.3;
    for (const h of _ray.intersectObjects(this.colliders, true)) {
      if (h.object.userData.noCameraHit || h.object.isPoints || h.object.isLine || h.object.isSprite || !shown(h.object)) continue;
      return Math.max(0.35, h.distance - 0.3);
    }
    return want;
  }

  /** Longest boom (<= want) from the look point along dir that stays inside the bounds, with a margin. */
  _fitBoom(from, dir, want) {
    const b = this.bounds, m = 0.22;
    let t = want;
    const axis = (p, d, lo, hi) => {
      if (d > 1e-6) t = Math.min(t, (hi - m - p) / d);
      else if (d < -1e-6) t = Math.min(t, (lo + m - p) / d);
    };
    axis(from.x, dir.x, b.x0, b.x1); axis(from.y, dir.y, b.y0, b.y1); axis(from.z, dir.z, b.z0, b.z1);
    return Math.max(0.35, t);
  }

  /**
   * First person widens the view a little (FP_FOV), easing over about a quarter second; back in third person
   * the camera's own field of view returns and is then left alone.
   */
  _fovTo(fp, dt) {
    const k = this._fovK + ((fp ? 1 : 0) - this._fovK) * Math.min(1, dt * 10);
    const next = Math.abs(k - (fp ? 1 : 0)) < 0.002 ? (fp ? 1 : 0) : k;
    if (next === this._fovK) return;
    if (this._fovK === 0) this._baseFov = this.camera.fov;   // leaving third person: remember its view
    this._fovK = next;
    this.camera.fov = this._baseFov + (FP_FOV - this._baseFov) * next;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Brief camera kick (e.g. a fish strike): a smooth push that peaks and decays in about a third of a second,
   * no random jitter. `amount` keeps its old scale (0.12 hook, 0.18 bite, 0.25 a legend).
   */
  shake(amount) {
    if (this._clock < this._absorbUntil) return;   // fishing() already kicked for this moment
    this._pendingShake = Math.max(this._pendingShake, amount);
  }

  _kickShake(a) {
    this._kUp.kick(a * 3.5 * DEG);
    this._kYaw.kick(this._shakeSign * a * 1 * DEG); this._shakeSign = -this._shakeSign;
    this._kH.kick(a * 0.04);
  }

  /**
   * Fishing, once per frame: `fishRig` is the FishRig snapshot (or null when not fishing). Sets where the
   * framing eases to and turns this frame's events into kicks; the springs move in update().
   */
  fishing(fishRig) {
    this._fish = fishRig || null;
    this._fishAge = 0;
    const r = this._fish;
    if (!r) return;
    const ev = r.events || [];
    if (!ev.length) return;
    const fp = this.firstPerson || this._closeFP;
    const has = (n) => ev.includes(n);
    // the moments fishing kicks for itself: a shake() from the same moment is not added on top
    if (has('hook') || has('bite')) { this._pendingShake = 0; this._absorbUntil = this._clock + 0.12; }
    if (has('release') && fp) this._kUp.kick(-0.6 * DEG);                    // the cast's follow-through
    if (has('splashdown')) this._kUpF.kick(-(fp ? 0.15 : 0.1) * DEG);
    if (has('bite')) this._kUpF.kick((fp ? 0.25 : 0.12) * DEG);
    // (first person: the body's own hook-set lean already lifts the eye a little, so the view's kick is smaller)
    if (has('hook')) { this._kHook.kick((fp ? 1.0 : 0.55) * DEG); this._kHookH.kick(0.008); }
    if (has('headShake')) {
      const s = this._headSign; this._headSign = -s;
      this._kYawF.kick(s * (fp ? 0.18 : 0.1) * DEG);
      if (fp) this._kRoll.kick(s * 0.25 * DEG);
    }
    if (has('jump')) this._kUpF.kick(0.2 * DEG);
    if (has('liftStart')) { this._kUp.kick((fp ? 0.7 : 0.4) * DEG); this._kH.kick(0.01); }
  }

  /** Sets the springs' targets from the current snapshot and moves them one step. */
  _stepFishing(dt, fp) {
    this._clock += dt;
    this._fishAge += dt;
    if (this._pendingShake > 0) { this._kickShake(this._pendingShake); this._pendingShake = 0; }
    const r = this._fishAge < STALE ? this._fish : null;
    const st = r ? r.state : 'idle';
    const fight = st === 'fight', lift = st === 'lift';
    const tension = r ? THREE.MathUtils.clamp(r.tension || 0, 0, 1) : 0;
    const fd = r?.fishDir;
    const fdx = fd ? fd.x : 0, fdz = fd ? (fd.y ?? fd.z ?? 0) : 0;

    // third person: the look point eases a little toward the fish, a touch more and farther back on runs
    const w = this.bounds ? 0 : fight ? 1 : lift ? 0.6 : st === 'bite' ? 0.25 : 0;
    const reach = (FOLLOW + (r?.running ? FOLLOW_RUN : 0)) * w;
    this._fx.to = fdx * reach; this._fz.to = fdz * reach;
    this._fy.to = lift && !this.bounds ? FOLLOW_LIFT_Y : 0;
    this._pull.to = this.bounds ? 0 : fight ? (r.running ? PULL_RUN : 0) + PULL_TENSION * tension : 0;

    // first person: under load the view leans a hair toward the fish and bobs with the pumping
    if (fp && fight) {
      this._pump += dt * (Math.PI * 2 / 1.2) * (r.held ? 1 : 0.5);
      const lat = -Math.cos(this.yaw) * fdx + Math.sin(this.yaw) * fdz;   // + = fish to the right
      this._swUp.to = (-0.35 + 0.3 * Math.sin(this._pump) * (r.held ? 1 : 0.4)) * tension * DEG;
      this._swYaw.to = -lat * 0.8 * tension * DEG;
      this._swRoll.to = -lat * 0.6 * tension * DEG;
    } else {
      // charging: the view lifts a touch with the back swing, as the eyes follow the rod
      this._swUp.to = fp && st === 'charge' ? 0.8 * (r.phase || r.charge || 0) * DEG : 0;
      this._swYaw.to = 0; this._swRoll.to = 0;
    }
    // (only while it hangs on the line: once in hand it is held where the eyes look, and r.fishPos is then the
    // line's old hang point under the tip, not the fish)
    this._frame.to = fp && lift && r.fishPos ? this._frameLift(r.fishPos) : 0;

    for (const s of this._springs) s.step(dt);
  }

  /** First person: how far (rad, up +) the view must lift or drop so a fish at `p` stays inside the frame. */
  _frameLift(p) {
    const c = this.camera.position;
    const elev = Math.atan2(p.y - c.y, Math.hypot(p.x - c.x, p.z - c.z));
    const view = -(this.pitch + (this.eyeSource?.fpNod || 0));          // where the player looks (up +)
    const half = (this.camera.fov * 0.5 - 9) * DEG;                       // keep it this far inside the edge
    const off = elev - view;
    const need = off > half ? off - half : off < -half ? off + half : 0;
    return THREE.MathUtils.clamp(need, -10 * DEG, 10 * DEG);
  }

  /** The kicks summed and applied to the camera after it was placed: up (rad), yaw (rad), roll (rad), height. */
  _applyKicks(fp) {
    const up = this._kUp.x + this._kUpF.x + this._kHook.x + (fp ? this._swUp.x + this._frame.x : 0);
    const yaw = this._kYaw.x + this._kYawF.x + (fp ? this._swYaw.x : 0);
    const roll = THREE.MathUtils.clamp(this._kRoll.x + (fp ? this._swRoll.x : 0), -MAX_ROLL, MAX_ROLL);
    const cam = this.camera;
    cam.position.y += this._kH.x + this._kHookH.x;
    if (yaw) cam.rotateOnWorldAxis(THREE.Object3D.DEFAULT_UP, yaw);
    if (up) cam.rotateX(up);
    if (roll) cam.rotateZ(roll);
    this._shake = Math.abs(this._kUp.x + this._kUpF.x + this._kHook.x) + Math.abs(this._kYaw.x + this._kYawF.x);
  }

  toggleFirstPerson() { this.firstPerson = !this.firstPerson; this._wantLock = this.firstPerson; }

  /** Indoors with no room behind the angler (backed against a wall): the view goes first person. */
  get tooClose() { return this._closeFP; }

  update(dt, input, focus, eyeHeight) {
    // first person captures the mouse (pointer lock): straight after pressing V, or on a click;
    // leaving first person (or Esc, handled by the browser) lets it go
    // a screen (shop, bag...) closing in first person takes the mouse back (the key that closed it allows it;
    // after Esc, which does not, the next click does)
    if (this._wasBlocked && !input.blocked && this.firstPerson) this._wantLock = true;
    this._wasBlocked = input.blocked;
    if (this.firstPerson) {
      if (!input.locked && (this._wantLock || input.clicked)) input.lock();
      if (!input.blocked) this._wantLock = false;
    } else if (input.locked) input.unlock();
    const fp = this.firstPerson || this._closeFP;
    if (input.dragging || input.locked) {
      const k = 0.005 * this.sensitivity;
      this.yaw -= input.mouseDX * k;
      // first person: free look, up to about 85 degrees up or down
      this.pitch = THREE.MathUtils.clamp(this.pitch + input.mouseDY * k * (this.invertY ? -1 : 1), fp ? -FP_PITCH : -1.2, fp ? FP_PITCH : 1.3);
    }
    if (!fp && this._fpWas) this.pitch = THREE.MathUtils.clamp(this.pitch, -1.2, 1.3);   // back to the orbit's range
    this._fpWas = fp;
    this.distance = THREE.MathUtils.clamp(this.distance + input.wheel * 0.005, 2.5, 14);
    this._stepFishing(dt, fp);

    // third person: orbit around a look point beside the angler's right shoulder. Only the angler's own
    // movement is smoothed; the shoulder offset turns with the view at once, so a drag has no trailing slide
    const ke = 1 - Math.exp(-dt * 10);
    this._sh += ((this.bounds ? this.shoulder * 0.4 : this.shoulder) - this._sh) * ke; // tighter indoors
    this._smooth.lerp(_look.set(focus.x, focus.y + 1.3, focus.z), ke);
    const sh = this._sh, t = this._target;
    t.set(this._smooth.x - Math.cos(this.yaw) * sh, this._smooth.y, this._smooth.z + Math.sin(this.yaw) * sh);
    _look.set(0, 0, 0);
    if (this.bounds) { // keep the look point itself inside the room (the push eases in, as the room appears)
      const b = this.bounds, m = 0.3;
      _look.set(THREE.MathUtils.clamp(t.x, b.x0 + m, b.x1 - m) - t.x, Math.min(t.y, b.y1 - 0.15) - t.y,
        THREE.MathUtils.clamp(t.z, b.z0 + m, b.z1 - m) - t.z);
    }
    this._inRoom.lerp(_look, ke);
    // the fight framing: a small world-space shift of the look point toward the fish (it does not turn with
    // the view, so the player's own orbit stays exact)
    const aim = _aim.set(t.x + this._inRoom.x + this._fx.x, t.y + this._inRoom.y + this._fy.x, t.z + this._inRoom.z + this._fz.x);
    if (this.bounds) { // and never past a wall while the push catches up
      const b = this.bounds, m = 0.1;
      aim.set(THREE.MathUtils.clamp(aim.x, b.x0 + m, b.x1 - m), Math.min(aim.y, b.y1 - m), THREE.MathUtils.clamp(aim.z, b.z0 + m, b.z1 - m));
    }
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const dir = _dir.set(-Math.sin(this.yaw) * cp, sp, -Math.cos(this.yaw) * cp);
    // indoors the boom shortens so the camera never goes through a wall or the ceiling
    // outdoors it stops in front of walls and roofs instead of passing into a house
    const reach = this.distance + Math.max(0, this._pull.x);
    const want = this.bounds ? this._fitBoom(aim, dir, reach) : this._clearBoom(aim, dir, reach);
    // no room for a proper over-the-shoulder view: look through the angler's eyes instead (with a
    // little hysteresis so it doesn't flicker at the edge)
    this._closeFP = !!this.bounds && !this.firstPerson && want < (this._closeFP ? 1.0 : 0.75);

    this._fovTo(this.firstPerson || this._closeFP, dt);
    if (this.firstPerson || this._closeFP) {
      // at the angler's eyes (eyeSource.fpEye: just in front of the head, eased), else at a fixed height
      if (this.eyeSource?.fpEye) this.eyeSource.fpEye(this.camera.position, this.yaw, this.pitch, dt);
      else this.camera.position.set(focus.x, focus.y + eyeHeight, focus.z);
      // fpNod: the eyes following a swing (chopping), on top of the player's own pitch
      const pitch = THREE.MathUtils.clamp(this.pitch + (this.eyeSource?.fpNod || 0), -FP_PITCH, FP_PITCH);
      const look = _look.set(
        Math.sin(this.yaw) * Math.cos(-pitch),
        Math.sin(-pitch),
        Math.cos(this.yaw) * Math.cos(-pitch));
      this.camera.lookAt(look.add(this.camera.position));
      this._boom = want;
      this._applyKicks(true);
      return;
    }

    // pulls in quickly and eases back out
    this._boom = want < this._boom ? want : this._boom + (want - this._boom) * Math.min(1, dt * 5);
    this.camera.position.copy(aim).addScaledVector(dir, this._boom);
    // keep the camera above the ground (it can't sink into a hillside or the sea floor); over water
    // dragging the view low takes it under the surface, where the underwater view takes over
    // (lifted to the floor, it keeps the boom's length by going out across the ground, not in toward the body)
    const cp2 = this.camera.position;
    const floor = heightAt(cp2.x, cp2.z) + 0.45;
    if (cp2.y < floor) {
      const dy = floor - aim.y, h = Math.hypot(cp2.x - aim.x, cp2.z - aim.z);
      const out = Math.sqrt(Math.max(0, this._boom * this._boom - dy * dy));
      if (h > 1e-4 && out > h) { cp2.x = aim.x + (cp2.x - aim.x) * out / h; cp2.z = aim.z + (cp2.z - aim.z) * out / h; }
      cp2.y = Math.max(floor, heightAt(cp2.x, cp2.z) + 0.45);
    }
    if (!this.bounds) {   // never inside the angler: out round them, or with no room behind, up over the head
      const ox = cp2.x - focus.x, oz = cp2.z - focus.z, h = Math.hypot(ox, oz);
      if (h < BODY_CLEAR) {
        if (want < reach - 0.05) cp2.y = Math.max(cp2.y, aim.y + BODY_UP * (1 - h / BODY_CLEAR));
        else {
          const k = h > 1e-4 ? BODY_CLEAR / h : 0;
          if (k) { cp2.x = focus.x + ox * k; cp2.z = focus.z + oz * k; }
          else { cp2.x = focus.x - Math.sin(this.yaw) * BODY_CLEAR; cp2.z = focus.z - Math.cos(this.yaw) * BODY_CLEAR; }
          cp2.y = Math.max(cp2.y, heightAt(cp2.x, cp2.z) + 0.45);
        }
      }
    }
    this.camera.lookAt(aim);
    this._applyKicks(false);
  }

  /** Flat forward vector on the ground plane (for WASD). */
  forward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  right(out = new THREE.Vector3()) { return out.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)); }
}
