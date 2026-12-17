import * as THREE from 'three';
import { heightAt } from '../world/terrain.js';

const _dir = new THREE.Vector3(), _look = new THREE.Vector3();
const _ray = new THREE.Raycaster();
/** First person's vertical field of view (degrees): a touch wider, so the hands and the reel are in view. */
const FP_FOV = 68;
/** First person looks this far up or down (rad, about 85 degrees). */
const FP_PITCH = 1.48;

/** Is this object actually drawn (it and every parent visible)? Hidden roofs mustn't stop the camera. */
function shown(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }

/** Drag-to-orbit third person camera; press V for first person. */
export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.yaw = Math.PI;      // looking toward -z initially (water side set in ShoreMode)
    this.pitch = 0.35;
    this.distance = 6;
    this.firstPerson = false;
    this._target = new THREE.Vector3();
    this._smooth = new THREE.Vector3();
    this._shake = 0;
    this.shoulder = 0.8; // over-the-shoulder offset so the angler never hides the float
    this.bounds = null;  // { x0, x1, y0, y1, z0, z1 } world box to stay inside (e.g. indoors), or null
    this._boom = 6;      // current (possibly shortened) camera distance
    this._closeFP = false;
    this.colliders = [];
    this.sensitivity = 1; // mouse look speed (settings)
    this.invertY = false; // outdoors: solid things (houses, stalls, built walls) the camera won't pass through
    this.eyeSource = null; // first person: an object with fpEye(out, yaw, pitch, dt) placing the eye (Player)
    this._fovK = 0;        // 0 third person .. 1 first person field of view
    this._baseFov = camera.fov;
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

  /** Brief camera shake (e.g. a fish strike); decays on its own. */
  shake(amount) { this._shake = Math.max(this._shake, amount); }

  _applyShake(dt) {
    if (this._shake <= 0.001) return;
    const s = this._shake;
    this.camera.position.x += (Math.random() - 0.5) * s;
    this.camera.position.y += (Math.random() - 0.5) * s;
    this.camera.rotation.z += (Math.random() - 0.5) * s * 0.15;
    this._shake *= Math.exp(-dt * 7);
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

    // third person: orbit around a look point beside the angler's right shoulder
    const sh = this.bounds ? this.shoulder * 0.4 : this.shoulder; // tighter over the shoulder indoors
    this._target.set(focus.x - Math.cos(this.yaw) * sh, focus.y + 1.3, focus.z + Math.sin(this.yaw) * sh);
    if (this.bounds) { // keep the look point itself inside the room
      const b = this.bounds, m = 0.3;
      this._target.x = THREE.MathUtils.clamp(this._target.x, b.x0 + m, b.x1 - m);
      this._target.z = THREE.MathUtils.clamp(this._target.z, b.z0 + m, b.z1 - m);
      this._target.y = Math.min(this._target.y, b.y1 - 0.15);
    }
    this._smooth.lerp(this._target, 1 - Math.exp(-dt * 10));
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const dir = _dir.set(-Math.sin(this.yaw) * cp, sp, -Math.cos(this.yaw) * cp);
    // indoors the boom shortens so the camera never goes through a wall or the ceiling
    // outdoors it stops in front of walls and roofs instead of passing into a house
    const want = this.bounds ? this._fitBoom(this._smooth, dir, this.distance) : this._clearBoom(this._smooth, dir, this.distance);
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
      this._applyShake(dt);
      return;
    }

    // pulls in quickly and eases back out
    this._boom = want < this._boom ? want : this._boom + (want - this._boom) * Math.min(1, dt * 5);
    this.camera.position.copy(this._smooth).addScaledVector(dir, this._boom);
    // keep the camera above the ground (it can't sink into a hillside or the sea floor); over water
    // dragging the view low takes it under the surface, where the underwater view takes over
    const cp2 = this.camera.position;
    const floor = heightAt(cp2.x, cp2.z) + 0.45;
    if (cp2.y < floor) cp2.y = floor;
    this.camera.lookAt(this._smooth);
    this._applyShake(dt);
  }

  /** Flat forward vector on the ground plane (for WASD). */
  forward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  right(out = new THREE.Vector3()) { return out.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)); }
}
