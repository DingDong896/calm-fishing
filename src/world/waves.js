/**
 * The one source of truth for the sea swell.
 *
 * Both the GPU (the water's vertex shader) and the CPU (boats, the ferry, ducks, bobbers...)
 * read the same wave table below, so what you see and what floats can never drift apart.
 * The GLSL wave() function is generated from this table by waveGLSL().
 *
 * Pure JS: no three.js import, so Node tests can load it.
 */
import { heightAt, WATER_LEVEL } from './terrain.js';

/** Depth (m) at which the depth map saturates. The water's depth texture stores depth / MAX_DEPTH. */
export const MAX_DEPTH = 4;
/** Swell size multiplier in the shallows / out at sea. */
export const SWELL_NEAR = 0.5, SWELL_FAR = 2.4;
/** Depth range (m) over which the swell grows from SWELL_NEAR to SWELL_FAR (smoothstep). */
export const SWELL_DEPTH0 = 0.8, SWELL_DEPTH1 = 4.0;

/**
 * Summed sine waves. dir is normalised at load (and by normalize() in the shader);
 * f = spatial frequency (rad/m), a = amplitude (m, before swellScale), s = speed (rad/s).
 * h = sum a * sin(dot(dir, p) * f + t * s)
 */
export const WAVES = [
  { dir: [1.0, 0.4], f: 0.40, a: 0.09, s: 0.7 },
  { dir: [-0.3, 1.0], f: 0.65, a: 0.05, s: 1.0 },
  { dir: [0.7, -0.8], f: 1.20, a: 0.025, s: 1.4 },
];

const _n = (a, b) => { const l = Math.hypot(a, b); return [a / l, b / l]; };
// flat, pre-normalised copy for the hot path: [dx, dz, f, a, s] per wave
const _W = WAVES.map((w) => { const [dx, dz] = _n(w.dir[0], w.dir[1]); return [dx, dz, w.f, w.a, w.s]; });

/** How big the swell is by water depth (shallows .. open sea). */
export function swellScale(x, z) {
  const d = Math.min(MAX_DEPTH, Math.max(0, WATER_LEVEL - heightAt(x, z)));
  const u = Math.min(1, Math.max(0, (d - SWELL_DEPTH0) / (SWELL_DEPTH1 - SWELL_DEPTH0)));
  return SWELL_NEAR + (SWELL_FAR - SWELL_NEAR) * u * u * (3 - 2 * u);
}

/** Unscaled swell height (before swellScale). */
export function rawWave(x, z, t) {
  let h = 0;
  for (let i = 0; i < _W.length; i++) {
    const w = _W[i];
    h += w[3] * Math.sin((w[0] * x + w[1] * z) * w[2] + t * w[4]);
  }
  return h;
}

/** Swell height at a point, matching the vertex shader's wave() (for floating things). */
export function waveAt(x, z, t) {
  return swellScale(x, z) * rawWave(x, z, t);
}

/**
 * Full swell sample at a point: height, slope and vertical speed.
 * Like the shader, the slope treats swellScale as locally constant.
 * Pass `out` to avoid allocating.
 * @returns {{h:number, gx:number, gz:number, dhdt:number, k:number}}
 *   h = height (m), gx/gz = dh/dx, dh/dz, dhdt = dh/dt (m/s), k = swellScale
 */
export function waveSample(x, z, t, out = {}) {
  const k = swellScale(x, z);
  let h = 0, gx = 0, gz = 0, v = 0;
  for (let i = 0; i < _W.length; i++) {
    const w = _W[i];
    const ph = (w[0] * x + w[1] * z) * w[2] + t * w[4];
    const s = Math.sin(ph), c = Math.cos(ph);
    h += w[3] * s;
    const af = w[3] * w[2] * c;
    gx += w[0] * af; gz += w[1] * af;
    v += w[3] * w[4] * c;
  }
  out.h = k * h; out.gx = k * gx; out.gz = k * gz; out.dhdt = k * v; out.k = k;
  return out;
}

/** A JS number as a GLSL float literal (always has a decimal point). */
const glf = (v) => { const s = String(v); return /[.e]/.test(s) ? s : s + '.0'; };

/**
 * GLSL source of `vec3 wave(vec2 p)`: returns (height, dh/dx, dh/dz), already scaled by depth.
 * Needs these uniforms declared before it (names configurable):
 *   float time, sampler2D depth (R = depth / MAX_DEPTH), float half (depth map half size).
 */
export function waveGLSL({ time = 'uTime', depth = 'uDepth', half = 'uHalf' } = {}) {
  const n = WAVES.length;
  const lines = [];
  lines.push('vec3 wave(vec2 p) {');
  lines.push(`  float dep = texture2D(${depth}, (p + ${half}) / (2.0 * ${half})).r * ${glf(MAX_DEPTH)};`);
  lines.push(`  float k = ${glf(SWELL_NEAR)} + ${glf(SWELL_FAR - SWELL_NEAR)} * smoothstep(${glf(SWELL_DEPTH0)}, ${glf(SWELL_DEPTH1)}, dep);`);
  WAVES.forEach((w, i) => {
    const j = i + 1;
    lines.push(`  vec2 d${j} = normalize(vec2(${glf(w.dir[0])}, ${glf(w.dir[1])})); float f${j} = ${glf(w.f)}, a${j} = ${glf(w.a)}, s${j} = ${glf(w.s)};`);
  });
  for (let j = 1; j <= n; j++) lines.push(`  float p${j} = dot(d${j}, p) * f${j} + ${time} * s${j};`);
  const hs = [], gs = [];
  for (let j = 1; j <= n; j++) { hs.push(`a${j} * sin(p${j})`); gs.push(`d${j} * a${j} * f${j} * cos(p${j})`); }
  lines.push(`  float h = ${hs.join(' + ')};`);
  lines.push(`  vec2 g = ${gs.join(' + ')};`);
  lines.push('  return vec3(h, g) * k;');
  lines.push('}');
  return lines.join('\n');
}
