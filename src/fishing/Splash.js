import * as THREE from 'three';

/** Pool of water droplets. burst() throws some up; gravity brings them back. */
export class Splash {
  constructor(scene, max = 160) {
    this.max = max;
    this.pos = new Float32Array(max * 3).fill(-999);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({
      color: '#eaf6fb', size: 0.09, transparent: true, opacity: 0.9, depthWrite: false,
    }));
    this.points.frustumCulled = false;
    scene.add(this.points);
    this._next = 0;
  }

  burst(at, count = 14, strength = 1) {
    for (let n = 0; n < count; n++) {
      const i = this._next; this._next = (this._next + 1) % this.max;
      const a = Math.random() * Math.PI * 2, r = (0.6 + Math.random()) * strength;
      this.pos.set([at.x + Math.cos(a) * 0.08, at.y + 0.02, at.z + Math.sin(a) * 0.08], i * 3);
      this.vel.set([Math.cos(a) * r, (1.8 + Math.random() * 2.2) * strength, Math.sin(a) * r], i * 3);
      this.life[i] = 1.5;
    }
  }

  update(dt) {
    let any = false;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      any = true;
      const j = i * 3;
      this.vel[j + 1] -= 9.8 * dt;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      this.life[i] -= dt;
      if (this.life[i] <= 0 || (this.vel[j + 1] < 0 && this.pos[j + 1] < -0.05)) {
        this.life[i] = 0; this.pos[j + 1] = -999;
      }
    }
    if (any || this._wasAny) this.points.geometry.attributes.position.needsUpdate = true;
    this._wasAny = any;
  }
}
