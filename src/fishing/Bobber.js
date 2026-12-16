import * as THREE from 'three';
import { createFishModel, animateFish, fishDisplayLength } from './fishModel.js';

const LINE_POINTS = 14;

/** Float + ripple ring + sagging line. Purely visual; FishingController drives it. */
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

  show(v) { this.group.visible = this.line.visible = v; }

  /** Place on the water at (x,z); `dip` pulls it under (0..1); `ripple` restarts the ring. */
  update(t, dt, pos, dip, tip, tension = 0) {
    const bob = Math.sin(t * 1.8) * 0.03 + Math.sin(t * 3.1) * 0.015;
    this.group.position.set(pos.x, pos.y + bob - dip * 0.14, pos.z);
    this.float.rotation.z = Math.sin(t * 1.3) * 0.12;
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

    // line sags between rod tip and bobber
    const a = tip, b = this.group.position;
    // a loaded line pulls nearly straight
    const slack = Math.max(0.02, (0.35 + a.distanceTo(b) * 0.04) * (1 - Math.min(tension, 1) * 0.92));
    for (let i = 0; i < LINE_POINTS; i++) {
      const k = i / (LINE_POINTS - 1);
      this.linePositions[i * 3] = a.x + (b.x - a.x) * k;
      this.linePositions[i * 3 + 1] = a.y + (b.y - a.y) * k - Math.sin(k * Math.PI) * slack;
      this.linePositions[i * 3 + 2] = a.z + (b.z - a.z) * k;
    }
    this.line.geometry.attributes.position.needsUpdate = true;
  }

  pulseRipple() { this._ripple = 1; }
}
