import * as THREE from 'three';
import { Quality } from '../render/Quality.js';
import { waveAt } from '../world/waves.js';

/**
 * Water droplets and mist: a pool of soft round points thrown by burst() or emit(), pulled down by
 * gravity, slowed by the air, fading out as they fall back into the sea (the real swell, waves.js).
 * How many are thrown follows the `effects` setting, so Low stays cheap.
 *
 *   const spray = new Spray(scene, { max: 300, size: 0.07 });
 *   spray.burst(at, count, strength)            // a splash: up and out in a ring
 *   spray.emit(at, velocity, count, spread)     // a jet in one direction (bow spray)
 *   spray.update(dt, t)                         // every frame
 */
const AMOUNT = { low: 0.35, medium: 0.7, high: 1, ultra: 1.25 };
let amount = 1;
Quality.on('effects', (v) => { amount = AMOUNT[v] ?? 1; });

/** How many particles to throw for a wanted count at the current setting (random rounding). */
export function effectsCount(n) {
  const k = n * amount;
  return Math.floor(k) + (Math.random() < k - Math.floor(k) ? 1 : 0);
}

let dot = null;
function softDot() {
  if (dot || typeof document === 'undefined') return dot;
  const S = 64, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.85)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  dot = new THREE.CanvasTexture(cv);
  dot.colorSpace = THREE.SRGBColorSpace;
  return dot;
}

export class Spray {
  /**
   * max: pool size. size: point size in metres. color: droplet tint. drag: air drag (1/s).
   * life: seconds a particle lives at most. opacity: overall.
   */
  constructor(scene, { max = 200, size = 0.07, color = '#eef7fa', drag = 0.6, life = 1.6, opacity = 0.85 } = {}) {
    this.max = max;
    this.drag = drag;
    this.lifeMax = life;
    this.pos = new Float32Array(max * 3).fill(-999);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.life = new Float32Array(max);
    this.span = new Float32Array(max).fill(1);
    this.tint = new THREE.Color(color);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({
      size, map: softDot(), vertexColors: true, transparent: true, opacity, depthWrite: false, alphaTest: 0.01,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 2; // after the water
    scene.add(this.points);
    this._next = 0;
    this._live = 0;
    this._t = 0;
  }

  _spawn(x, y, z, vx, vy, vz, life) {
    const i = this._next; this._next = (this._next + 1) % this.max;
    const j = i * 3;
    this.pos[j] = x; this.pos[j + 1] = y; this.pos[j + 2] = z;
    this.vel[j] = vx; this.vel[j + 1] = vy; this.vel[j + 2] = vz;
    this.life[i] = this.span[i] = life;
    this._live = this.max; // check every slot on the next update
  }

  /** A splash: droplets thrown up and out in a ring (count is scaled by the effects setting). */
  burst(at, count = 14, strength = 1) {
    const n = effectsCount(count);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2, r = (0.5 + Math.random()) * strength;
      const up = (1.6 + Math.random() * 2.4) * strength;
      this._spawn(at.x + Math.cos(a) * 0.08, at.y + 0.02, at.z + Math.sin(a) * 0.08,
        Math.cos(a) * r, up, Math.sin(a) * r, this.lifeMax * (0.6 + Math.random() * 0.4));
    }
  }

  /** A jet: count droplets leaving `at` with velocity v (THREE.Vector3 or {x,y,z}), scattered by spread (m/s). */
  emit(at, v, count = 1, spread = 0.5, jitter = 0.1) {
    const n = effectsCount(count);
    for (let k = 0; k < n; k++) {
      this._spawn(
        at.x + (Math.random() - 0.5) * jitter, at.y + (Math.random() - 0.5) * jitter * 0.5, at.z + (Math.random() - 0.5) * jitter,
        v.x + (Math.random() - 0.5) * spread * 2, v.y + (Math.random() - 0.3) * spread, v.z + (Math.random() - 0.5) * spread * 2,
        this.lifeMax * (0.5 + Math.random() * 0.5));
    }
  }

  update(dt, t = this._t + dt) {
    this._t = t;
    if (!this._live) return;
    const { pos, vel, col, life, span, tint } = this;
    const damp = Math.exp(-dt * this.drag);
    let live = 0;
    for (let i = 0; i < this.max; i++) {
      if (life[i] <= 0) continue;
      const j = i * 3;
      vel[j] *= damp; vel[j + 2] *= damp;
      vel[j + 1] = vel[j + 1] * damp - 9.8 * dt;
      pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
      life[i] -= dt;
      // back in the sea (or out of time): gone
      const sea = vel[j + 1] < 0 ? waveAt(pos[j], pos[j + 2], t) - 0.03 : -99;
      if (life[i] <= 0 || pos[j + 1] < sea) {
        life[i] = 0; pos[j + 1] = -999; col[i * 4 + 3] = 0;
        continue;
      }
      live++;
      const k = life[i] / span[i];
      const o = i * 4;
      col[o] = tint.r; col[o + 1] = tint.g; col[o + 2] = tint.b;
      col[o + 3] = Math.min(1, k * 3) * (0.55 + 0.45 * k);
    }
    const geo = this.points.geometry;
    if (live || this._live) { geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true; }
    this._live = live;
  }

  dispose() {
    this.points.parent?.remove(this.points);
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
