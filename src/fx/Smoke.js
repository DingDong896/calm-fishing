import * as THREE from 'three';
import { Quality } from '../render/Quality.js';
import { heightFogUniforms } from '../core/heightFog.js';
import { WIND_DIR, windUniforms } from '../world/wind.js';

/**
 * Wood smoke rising from a fire: soft, see-through puffs that start small and warm just above the
 * flames, swell, turn slowly, lean downwind and thin out into grey wisps before they vanish.
 *
 * One draw call. Every puff is a camera-facing card cut from a smoke texture made here at start-up
 * (four different puffs in a 2 x 2 sheet: a billowy version and a torn, wispy version of each).
 * Young puffs show the billowy one, old ones the wisps, and they wear away from their thin parts as
 * they age, so there is never a hard circle. The puffs are moved on the CPU (a few dozen at most)
 * and handed to the shader as a uniform list, sorted far to near for the camera that is drawing, so
 * they blend correctly against each other and the sky.
 *
 * Light: the sun from the side it really is on (wrapped, as smoke scatters light all round), a
 * bluish sky fill, a bright rim when the sun is behind the smoke, and the fire's glow on the
 * undersides near the flames. Fogged like everything else.
 *
 * How many puffs follows the `effects` setting, so Low stays cheap.
 *
 *   const smoke = new Smoke({ rate: 1 });   // smoke.mesh goes in the scene, at the top of the flames
 *   smoke.update(dt);                       // every frame, seconds
 *   smoke.dispose();                        // when its fire or chimney is taken away
 *
 * The card list is in world axes: a turned parent moves the smoke but does not turn it.
 */

const MAX = 32; // size of the uniform lists (the most any setting uses)
const TIERS = {
  // fewer puffs are made bigger, so the column stays whole
  low: { count: 14, life: 6.5, grow: 1.22 },
  medium: { count: 18, life: 7, grow: 1.12 },
  high: { count: 24, life: 7.5, grow: 1 },
  ultra: { count: 32, life: 8, grow: 0.95 },
};

// ------------------------------------------------------------------ texture
// Value noise with smooth steps, enough for a 128 px puff. Deterministic.
function makeNoise(seed) {
  const N = 64, perm = new Uint8Array(N * N);
  let s = seed * 9301 + 49297;
  for (let i = 0; i < perm.length; i++) { s = (s * 9301 + 49297) % 233280; perm[i] = (s / 233280) * 255; }
  const at = (x, y) => perm[((y & (N - 1)) * N) + (x & (N - 1))] / 255;
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

/** A 256 px sheet of four puffs. Red: billowy smoke. Green: the same puff torn into wisps. */
function makeSmokeTexture() {
  const S = 128, W = S * 2, data = new Uint8Array(W * W * 4);
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let cell = 0; cell < 4; cell++) {
    const noise = makeNoise(cell * 17 + 3);
    const fbm = (x, y, oct) => {
      let sum = 0, amp = 0.5, f = 1;
      for (let o = 0; o < oct; o++) { sum += amp * noise(x * f, y * f); f *= 2.03; amp *= 0.5; }
      return sum / (1 - Math.pow(0.5, oct));
    };
    const ox = (cell & 1) * S, oy = (cell >> 1) * S;
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const px = (i + 0.5) / S * 2 - 1, py = (j + 0.5) / S * 2 - 1;
        // a lumpy outline: the radius is pushed in and out by slow noise
        const wx = fbm(px * 1.6 + 7, py * 1.6, 3) - 0.5, wy = fbm(px * 1.6, py * 1.6 + 11, 3) - 0.5;
        const qx = px + wx * 0.55, qy = py + wy * 0.55;
        const r = Math.hypot(qx, qy);
        const body = smooth(0.95, 0.12, r) * smooth(1.0, 0.86, Math.hypot(px, py)); // always zero at the rim
        const cloud = fbm(qx * 2.4 + 3.1, qy * 2.4 - 1.7, 5);
        const billow = body * (0.35 + 0.65 * smooth(0.25, 0.8, cloud));
        // wisps: thin bright threads where the turbulence folds, stretched a little upward
        const t = fbm(qx * 3.0 - 5.3, qy * 1.9 + 2.2, 5);
        const thread = 1 - Math.abs(t * 2 - 1);
        const wisp = body * smooth(0.45, 0.95, thread) * (0.5 + 0.5 * cloud);
        const k = ((oy + j) * W + ox + i) * 4;
        data[k] = Math.round(Math.min(1, billow * 1.15) * 255);
        data[k + 1] = Math.round(Math.min(1, wisp * body * 1.1) * 255);
        data[k + 2] = 0;
        data[k + 3] = 255;
      }
    }
  }
  const tex = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

let sharedTexture = null;
const _wp = new THREE.Vector3();

// ------------------------------------------------------------------ shaders
const VERT = /* glsl */ `
#define MAX ${MAX}
attribute vec2 corner;            // -1..1
uniform vec4 uP[MAX];             // xyz position (local), w radius
uniform vec4 uQ[MAX];             // x alpha, y rotation, z age 0..1, w puff 0..3
uniform vec3 uSunDir;
varying vec2 vUv, vCell, vQuad;
varying float vAlpha, vAge, vY;
varying vec3 vSunV, vEye;
#include <fog_pars_vertex>
void main() {
  vec4 P = uP[gl_InstanceID], Q = uQ[gl_InstanceID];
  if (Q.x <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 mvPosition = modelViewMatrix * vec4(P.xyz, 1.0);
  vec3 off = vec3(corner * P.w, 0.0);
  mvPosition.xyz += off;
  float c = cos(Q.y), s = sin(Q.y);
  vUv = mat2(c, s, -s, c) * corner;          // the texture turns, the card does not
  float cell = Q.w;
  vCell = vec2(mod(cell, 2.0), floor(cell / 2.0)) * 0.5;
  vQuad = corner;
  vAge = Q.z;
  // fade out close to the eye, so a puff never fills the screen
  float depth = -mvPosition.z;
  vAlpha = Q.x * smoothstep(0.35, 1.5, depth);
  vY = P.y + (vec4(off, 0.0) * viewMatrix).y;  // height of this corner above the emitter
  vSunV = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
  vEye = normalize(mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
uniform sampler2D uTex;
uniform vec3 uSun, uSky, uFire, uWarmGrey, uCoolGrey;
uniform float uOpacity;
varying vec2 vUv, vCell, vQuad;
varying float vAlpha, vAge, vY;
varying vec3 vSunV, vEye;
#include <fog_pars_fragment>
void main() {
  if (max(abs(vUv.x), abs(vUv.y)) > 0.98) discard;  // turned corners outside the puff
  vec2 st = vCell + (vUv * 0.49 + 0.5) * 0.5;
  vec2 tex = texture2D(uTex, st).rg;
  // billowy when young, torn wisps when old; it wears away from the thin parts
  float d = mix(tex.r, tex.g, smoothstep(0.15, 0.85, vAge));
  float erode = 0.04 + vAge * 0.3;
  float a = smoothstep(erode, erode + 0.5, d);
  a *= vAlpha * uOpacity;
  a *= smoothstep(-0.25, 0.25, vY);                   // no hard edge where it meets the grate and pot
  if (a < 0.003) discard;

  // a round-ish puff for lighting: a sphere-like normal, flattened where the smoke is thin
  vec3 n = normalize(vec3(vQuad * 0.85, sqrt(max(0.0, 1.0 - dot(vQuad, vQuad))) + 0.3));
  float wrap = clamp(dot(n, vSunV) * 0.5 + 0.5, 0.0, 1.0);
  float self = mix(1.0, 0.55, d);                    // thick parts shade their own far side
  float back = pow(max(dot(vEye, vSunV), 0.0), 6.0) * (1.0 - d) * 1.6; // lit from behind: bright edges
  vec3 albedo = mix(uWarmGrey, uCoolGrey, smoothstep(0.0, 0.6, vAge));
  vec3 col = albedo * (uSky + uSun * (wrap * self + back));
  // the fire's glow on the undersides of young smoke
  float glow = pow(1.0 - vAge, 4.0) * smoothstep(0.9, -0.8, vQuad.y) * smoothstep(1.6, 0.0, vY);
  col += uFire * glow * (0.6 + 0.4 * d);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

// ------------------------------------------------------------------ the effect
export class Smoke {
  /**
   * rate: 1 a cooking fire. size: radius in metres a puff swells to. rise: start speed upward (m/s).
   * opacity: overall. glow: how much the fire lights young smoke (0 for a chimney).
   */
  constructor({ rate = 1, size = 0.8, rise = 1.15, opacity = 0.85, glow = 1 } = {}) {
    this.rate = rate;
    this.size = size;
    this.rise = rise;
    this.n = MAX;
    this.pos = new Float32Array(MAX * 3);
    this.vel = new Float32Array(MAX * 3);
    this.age = new Float32Array(MAX).fill(2); // > 1: free
    this.life = new Float32Array(MAX).fill(1);
    this.seed = new Float32Array(MAX);
    this.rot = new Float32Array(MAX);
    this.spin = new Float32Array(MAX);
    this.puff = new Float32Array(MAX);
    this.grow = new Float32Array(MAX);
    this._order = Array.from({ length: MAX }, (_, i) => i);
    this._depth = new Float32Array(MAX);
    this._t = 0;
    this._emit = 0;
    this._tier = TIERS.medium;

    const P = Array.from({ length: MAX }, () => new THREE.Vector4());
    const Q = Array.from({ length: MAX }, () => new THREE.Vector4());
    this._P = P; this._Q = Q;

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('corner', new THREE.Float32BufferAttribute([-1, -1, 1, -1, 1, 1, -1, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.instanceCount = 0;
    sharedTexture ||= makeSmokeTexture();
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
        ...heightFogUniforms(),
        uP: { value: P },
        uQ: { value: Q },
        uTex: { value: sharedTexture },
        uSunDir: { value: heightFogUniforms().heightFog.value.sunDir }, // the real sun, shared with the haze
        uSun: { value: new THREE.Color(1.45, 1.26, 1.0) },  // sun on a grey card (linear)
        uSky: { value: new THREE.Color(0.40, 0.46, 0.56) }, // the blue sky all round
        uFire: { value: new THREE.Color(1.5, 0.62, 0.22).multiplyScalar(glow) },
        uWarmGrey: { value: new THREE.Color(0.6, 0.57, 0.54) },
        uCoolGrey: { value: new THREE.Color(0.53, 0.55, 0.58) },
        uOpacity: { value: opacity },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1; // after the water and other glass-like things below it
    this.mesh.userData.noShadow = true;
    this.mesh.userData.noCameraHit = true;
    this.mesh.userData.keepUV = true;
    this.mesh.onBeforeRender = (renderer, scene, camera) => this._sort(camera);
    // the smoke lives in world axes: only the parent's position counts, so a built piece turned to
    // face another way does not turn the wind with it
    const mesh = this.mesh;
    mesh.updateMatrixWorld = function () {
      _wp.copy(this.position);
      if (this.parent) _wp.applyMatrix4(this.parent.matrixWorld);
      this.matrixWorld.makeTranslation(_wp.x, _wp.y, _wp.z);
      this.matrixWorldNeedsUpdate = false;
    };
    mesh.updateWorldMatrix = function (updateParents) {
      if (updateParents && this.parent) this.parent.updateWorldMatrix(true, false);
      this.updateMatrixWorld();
    };

    this._off = Quality.on('effects', (v) => this._setTier(TIERS[v] || TIERS.medium));
    this._prewarm();
  }

  _setTier(tier) {
    this._tier = tier;
    // puffs past the new count are let go
    for (let i = tier.count; i < MAX; i++) this.age[i] = 2;
  }

  /** Run the smoke for a whole lifetime, so the column is already standing when the game opens. */
  _prewarm() {
    const steps = Math.ceil(this._tier.life * 12);
    for (let k = 0; k < steps; k++) this.update(1 / 12);
  }

  _spawn() {
    const { count, life } = this._tier;
    let i = -1;
    for (let k = 0; k < count; k++) if (this.age[k] >= 1) { i = k; break; }
    if (i < 0) return;
    const j = i * 3, r = Math.random;
    this.pos[j] = (r() - 0.5) * 0.25; this.pos[j + 1] = 0; this.pos[j + 2] = (r() - 0.5) * 0.25;
    this.vel[j] = (r() - 0.5) * 0.12; this.vel[j + 1] = this.rise * (0.8 + r() * 0.4); this.vel[j + 2] = (r() - 0.5) * 0.12;
    this.age[i] = 0;
    this.life[i] = life * (0.8 + r() * 0.4);
    this.seed[i] = r() * 100;
    this.rot[i] = r() * Math.PI * 2;
    this.spin[i] = (r() - 0.5) * 0.7;
    this.puff[i] = Math.floor(r() * 4);
    this.grow[i] = 0.8 + r() * 0.45;
  }

  update(dt) {
    dt = Math.min(dt, 0.1);
    if (dt <= 0) return;
    const t = (this._t += dt);
    const { count, life } = this._tier;
    // a steady stream: one puff every life / count seconds
    this._emit += dt * this.rate * count / life;
    while (this._emit >= 1) { this._emit -= 1; this._spawn(); }

    const wind = windUniforms.uWindStrength.value;
    const gust = 0.75 + 0.25 * Math.sin(t * 0.37) + 0.15 * Math.sin(t * 1.13 + 2);
    const wx = WIND_DIR.x * wind * gust, wz = WIND_DIR.y * wind * gust;
    let live = 0;
    for (let i = 0; i < count; i++) {
      if (this.age[i] >= 1) continue;
      const j = i * 3, s = this.seed[i];
      this.age[i] += dt / this.life[i];
      if (this.age[i] >= 1) continue;
      const h = this.pos[j + 1];
      // the breeze is weak by the ground and stronger higher up; small eddies stir every puff
      const push = 0.22 + 0.45 * Math.min(1, h / 3);
      const stir = 0.35 + 0.65 * Math.min(1, h / 2); // the column holds together low down
      const ex = (Math.sin(t * 0.9 + s) * 0.22 + Math.sin(t * 2.1 + s * 1.7) * 0.08) * stir;
      const ez = (Math.cos(t * 0.8 + s * 1.3) * 0.22 + Math.cos(t * 1.9 + s * 0.6) * 0.08) * stir;
      const k = 1 - Math.exp(-dt * 0.9);
      this.vel[j] += (wx * push + ex - this.vel[j]) * k;
      this.vel[j + 2] += (wz * push + ez - this.vel[j + 2]) * k;
      // hot smoke rises fast and slows as it cools
      this.vel[j + 1] += ((0.22 + 0.1 * Math.sin(t * 1.3 + s)) - this.vel[j + 1]) * (1 - Math.exp(-dt * 0.35));
      this.pos[j] += this.vel[j] * dt; this.pos[j + 1] += this.vel[j + 1] * dt; this.pos[j + 2] += this.vel[j + 2] * dt;
      this.spin[i] *= Math.exp(-dt * 0.15);
      this.rot[i] += this.spin[i] * dt;
      live++;
    }
    this._live = live;
    this.mesh.visible = live > 0;
  }

  /** Fill the uniform lists far to near for the camera about to draw (reflections included). */
  _sort(camera) {
    const e = this.mesh.matrixWorld.elements;
    const ce = camera.matrixWorld.elements;
    const cx = ce[12] - e[12], cy = ce[13] - e[13], cz = ce[14] - e[14];
    const fx = -ce[8], fy = -ce[9], fz = -ce[10]; // the way the camera looks
    const { count } = this._tier, order = this._order, depth = this._depth;
    let n = 0;
    for (let i = 0; i < count; i++) {
      if (this.age[i] >= 1) continue;
      const j = i * 3;
      depth[i] = (this.pos[j] - cx) * fx + (this.pos[j + 1] - cy) * fy + (this.pos[j + 2] - cz) * fz;
      order[n++] = i;
    }
    const list = order.slice(0, n).sort((a, b) => depth[b] - depth[a]);
    for (let k = 0; k < n; k++) {
      const i = list[k], j = i * 3, a = this.age[i];
      const radius = this.size * this._tier.grow * this.grow[i] * (0.28 + 0.72 * Math.sqrt(a));
      // quick to appear, slow to go; bigger puffs are thinner
      const alpha = Math.min(1, a / 0.06) * Math.pow(1 - a, 1.1);
      this._P[k].set(this.pos[j], this.pos[j + 1], this.pos[j + 2], radius);
      this._Q[k].set(alpha, this.rot[i], a, this.puff[i]);
    }
    this.mesh.geometry.instanceCount = n;
  }

  /** Take it out of the scene and free its GPU buffers (the shared smoke texture stays). Safe to call twice. */
  dispose() {
    this._off?.();
    this._off = null;
    this.mesh.parent?.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
