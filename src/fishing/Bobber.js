import * as THREE from 'three';
import { createFishModel, animateFish, fishDisplayLength } from './fishModel.js';
import { Rope } from '../physics/Rope.js';
import { waveAt, waveSample } from '../world/waves.js';
import { WATER_LEVEL } from '../world/terrain.js';

const LINE_POINTS = 26;
const _ws = {};
// the breeze over the sea (from the west-southwest, like the swell in waves.js), m/s^2 on the line
const WIND = { x: 0.55, z: 0.22 };
const _wind = { x: 0, z: 0 };

/**
 * Float + ripple ring + the line. Purely visual; FishingController drives it.
 * The float rides the real swell (waves.js) and leans with it; the line is a verlet rope
 * (physics/Rope.js) from the rod tip: it trails behind the float in a cast, sags and bows in the
 * breeze, lies slack on the water while waiting, and pulls straight when a fish takes it.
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
    scene.add(this.group, this.line);

    this._ripple = 0;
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
    if (k == null) { this.fish.position.set(0, -0.12, 0); this.fish.rotation.set(0, 0, 0); return; }
    this.fish.position.set((k - 0.5) * 1.4, -0.12 + 0.2 + Math.sin(k * Math.PI) * 1.3, 0);
    this.fish.rotation.set(0, 0, (0.5 - k) * 2.6);
  }

  show(v) {
    if (v && !this.group.visible) this.rope.ready = false; // a new cast: the line starts at the tip
    this.group.visible = this.line.visible = v;
  }

  /** Place on the water at (x,z); `dip` pulls it under (0..1); `ripple` restarts the ring. */
  update(t, dt, pos, dip, tip, tension = 0) {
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

    this._updateLine(t, dt, tip, this.group.position, tension, ride);
  }

  /** The line from the rod tip to the float: a rope that goes slack or pulls straight with the tension. */
  _updateLine(t, dt, a, b, tension, onWater) {
    const rope = this.rope;
    if (!rope.ready) rope.reset(a, a);
    const dist = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    // slack: extra line out, more the longer the cast; a pull takes it all up
    const taut = Math.min(1, Math.max(0, tension) / 0.7);
    this._slack += ((1 - taut) - this._slack) * Math.min(1, dt * (taut > this._slack ? 2 : 6));
    const extra = onWater > 0.5 ? (0.25 + dist * 0.07) * this._slack : 0.02 + dist * 0.015;
    const want = dist + extra;
    // paying out during the cast is instant; winding in is smooth
    rope.length = want > rope.length ? want : rope.length + (want - rope.length) * Math.min(1, dt * 5);
    const gust = 0.75 + 0.25 * Math.sin(t * 0.7) + 0.15 * Math.sin(t * 2.3);
    _wind.x = WIND.x * gust; _wind.z = WIND.z * gust;
    rope.step(dt, a, b, _wind, (x, z) => WATER_LEVEL + waveAt(x, z, t) + 0.01, 10);
    // a loaded line hangs nearly straight: blend toward the chord with only a whisker of sag
    const P = rope.p, L = this.linePositions, n = LINE_POINTS;
    const straight = taut * taut * 0.85;
    const sag = 0.015 * dist;
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1), o = i * 3;
      const cx = a.x + (b.x - a.x) * k, cy = a.y + (b.y - a.y) * k - Math.sin(k * Math.PI) * sag, cz = a.z + (b.z - a.z) * k;
      L[o] = P[o] + (cx - P[o]) * straight;
      L[o + 1] = P[o + 1] + (cy - P[o + 1]) * straight;
      L[o + 2] = P[o + 2] + (cz - P[o + 2]) * straight;
    }
    this.line.geometry.attributes.position.needsUpdate = true;
  }

  pulseRipple() { this._ripple = 1; }
}
