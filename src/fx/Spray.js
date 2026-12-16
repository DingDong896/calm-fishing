import * as THREE from 'three';
import { Quality } from '../render/Quality.js';
import { waveAt } from '../world/waves.js';

/**
 * Water droplets and spray sheets: a pool of particles thrown by burst() or emit(), pulled down by
 * gravity, slowed by the air, fading out as they fall back into the sea (the real swell, waves.js).
 * How many are thrown follows the `effects` setting, so Low stays cheap.
 *
 * Each particle is drawn as a small quad stretched along its motion on screen, the way a camera sees
 * a flying drop in a short exposure: a bright head and a fading tail. Drops are crisp little streaks;
 * `sheet` particles are wide, faint and threaded lengthwise, so a few of them read as a torn sheet of
 * water. Particles close to the camera fade out, so nothing ever sits on the lens.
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

const VERT = /* glsl */ `
attribute vec2 corner;  // x across (-1..1), y along the motion (-1 tail .. 1 head)
attribute vec3 iPos, iVel;
attribute vec3 iData;   // alpha, seed, size factor
uniform float uWidth, uStretch, uMaxLen, uNear;
uniform vec3 uEyeVel;   // the camera's own motion (world, m/s): streaks show motion relative to the eye
varying vec2 vLocal;
varying float vAlpha, vSeed, vHalfL, vHalfW;
void main() {
  if (iData.x <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // a free slot: off screen
  vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
  float depth = -mv.z;
  float w = uWidth * 0.5 * iData.z;
  // where the drop was a moment ago, as seen across the line of sight
  vec3 trail = (modelViewMatrix * vec4(iVel - uEyeVel, 0.0)).xyz * uStretch;
  vec3 eye = normalize(mv.xyz);
  vec3 across = trail - eye * dot(trail, eye);
  float len = min(length(across), uMaxLen * iData.z);
  vec3 dir = len > 1e-5 ? across / length(across) : vec3(0.0, 1.0, 0.0);
  vec3 side = normalize(cross(eye, dir)); // right of the motion on screen (front-facing winding)
  float halfL = 0.5 * len + w;
  vec3 p = mv.xyz - dir * (0.5 * len) + side * (corner.x * w) + dir * (corner.y * halfL);
  vLocal = vec2(corner.x * w, corner.y * halfL);
  vHalfL = halfL;
  vHalfW = w;
  vSeed = iData.y;
  // fade out close to the eye: drops never land on the lens
  vAlpha = iData.x * smoothstep(uNear, uNear * 2.6, depth);
  gl_Position = projectionMatrix * vec4(p, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity, uEdge, uTail, uSheet;
varying vec2 vLocal;
varying float vAlpha, vSeed, vHalfL, vHalfW;
void main() {
  // a capsule: round ends, straight sides
  float head = 0.5 + 0.5 * vLocal.y / vHalfL;          // 1 at the head, 0 at the tail
  float taper = mix(mix(0.3, 1.0, head), 1.0, uSheet); // a drop's streak thins toward its tail
  float core = max(abs(vLocal.y) - (vHalfL - vHalfW), 0.0);
  float d = length(vec2(vLocal.x / taper, core)) / vHalfW;
  float a = 1.0 - smoothstep(uEdge, 1.0, d);
  a *= mix(uTail, 1.0, head * head);
  if (uSheet > 0.0) {
    // a sheet tears into threads running along the motion
    float x = vLocal.x / vHalfW;
    float threads = 0.5 + 0.5 * sin(x * 9.0 + vSeed * 40.0) * sin(x * 4.0 - vSeed * 17.0 + vLocal.y / vHalfL * 1.5);
    a *= mix(1.0, smoothstep(0.15, 0.85, threads), uSheet);
  }
  a *= vAlpha * uOpacity;
  if (a < 0.004) discard;
  // a little brighter along the middle, where a drop catches the sky
  gl_FragColor = vec4(uColor * (0.82 + 0.3 * (1.0 - d)), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// how fast each camera moves, from its last positions (shared by every spray; reflections have their own)
const tracks = new WeakMap();
const _p = new THREE.Vector3(), _v = new THREE.Vector3();
function cameraVelocity(camera) {
  let k = tracks.get(camera);
  const now = performance.now() / 1000;
  camera.getWorldPosition(_p);
  if (!k) { k = { p: _p.clone(), t: now, v: new THREE.Vector3() }; tracks.set(camera, k); return k.v; }
  const dt = now - k.t;
  if (dt < 0.004) return k.v; // the same frame
  const v = _v.copy(_p).sub(k.p).divideScalar(dt);
  if (dt > 0.25 || v.lengthSq() > 900) v.set(0, 0, 0); // a pause or a cut, not motion
  k.v.lerp(v, 0.5);
  k.p.copy(_p); k.t = now;
  return k.v;
}

export class Spray {
  /**
   * max: pool size. size: particle width in metres. color: droplet tint. drag: air drag (1/s).
   * life: seconds a particle lives at most. opacity: overall.
   * stretch: seconds of motion each streak shows (0 = round). sheet: 0 drops .. 1 threaded sheets.
   * soft: 0 a crisp edge .. 1 a soft puff. near: metres from the camera inside which particles vanish.
   */
  constructor(scene, {
    max = 200, size = 0.07, color = '#eef7fa', drag = 0.6, life = 1.6, opacity = 0.85,
    stretch = 0.04, maxLength = 0.5, sheet = 0, soft = 0.4, near = 0.9,
  } = {}) {
    this.max = max;
    this.drag = drag;
    this.lifeMax = life;
    this.pos = new Float32Array(max * 3).fill(-999);
    this.vel = new Float32Array(max * 3);
    this.dat = new Float32Array(max * 3); // alpha, seed, size factor
    this.life = new Float32Array(max);
    this.span = new Float32Array(max).fill(1);

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('corner', new THREE.Float32BufferAttribute([-1, -1, 1, -1, 1, 1, -1, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const inst = (arr, n) => new THREE.InstancedBufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', inst(this.pos, 3));
    geo.setAttribute('iVel', inst(this.vel, 3));
    geo.setAttribute('iData', inst(this.dat, 3));
    geo.instanceCount = max;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(color) },
        uOpacity: { value: opacity },
        uWidth: { value: size },
        uStretch: { value: stretch },
        uMaxLen: { value: maxLength },
        uNear: { value: near },
        uEyeVel: { value: new THREE.Vector3() },
        uEdge: { value: 1 - Math.min(0.95, Math.max(0.05, soft)) },
        uTail: { value: sheet > 0 ? 0.5 : 0.15 },
        uSheet: { value: sheet },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
    });
    this.tint = mat.uniforms.uColor.value;
    this.points = new THREE.Mesh(geo, mat); // (kept the old name: it is what the scene holds)
    this.points.frustumCulled = false;
    this.points.renderOrder = 2; // after the water
    this.points.userData.noShadow = true;
    this.points.userData.noCameraHit = true;
    const eyeVel = mat.uniforms.uEyeVel.value;
    this.points.onBeforeRender = (renderer, s, camera) => eyeVel.copy(cameraVelocity(camera));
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
    this.dat[j + 1] = Math.random();
    this.dat[j + 2] = 0.55 + Math.random() * 0.8;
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
    if (!this._live) { this.points.visible = false; return; } // (visible until then, so it compiles at load)
    const { pos, vel, dat, life, span } = this;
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
        life[i] = 0; pos[j + 1] = -999; dat[j] = 0;
        continue;
      }
      live++;
      const k = life[i] / span[i];
      dat[j] = Math.min(1, k * 3) * (0.55 + 0.45 * k);
    }
    const geo = this.points.geometry;
    if (live || this._live) {
      geo.attributes.iPos.needsUpdate = true;
      geo.attributes.iVel.needsUpdate = true;
      geo.attributes.iData.needsUpdate = true;
    }
    this.points.visible = live > 0;
    this._live = live;
  }

  dispose() {
    this.points.parent?.remove(this.points);
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
