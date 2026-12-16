/**
 * The one source of truth for the sea swell.
 *
 * Both the GPU (the water's vertex shader) and the CPU (boats, the ferry, ducks, bobbers...)
 * read the same wave table below, so what you see and what floats can never drift apart.
 * The GLSL wave() function is generated from this table by waveGLSL().
 *
 * Pure JS: no three.js import, so Node tests can load it.
 */
import { homeHeightAt, WATER_LEVEL } from './terrain.js';

/** Depth (m) at which the depth map saturates. The water's depth texture stores depth / MAX_DEPTH. */
export const MAX_DEPTH = 4;
/** Swell size multiplier in the shallows / out at sea. */
export const SWELL_NEAR = 0.5, SWELL_FAR = 2.4;
/** Depth range (m) over which the swell grows from SWELL_NEAR to SWELL_FAR (smoothstep). */
export const SWELL_DEPTH0 = 0.8, SWELL_DEPTH1 = 4.0;

/**
 * Summed sine waves. dir is normalised at load (and by normalize() in the shader);
 * f = spatial frequency (rad/m), a = amplitude (m, before swellScale), s = speed (rad/s).
 * h = sum a * sin(dot(dir, p) * f + t * s) * fade(p)
 *
 * Six trains with wavelengths and directions that share no common repeat (17.3, 13.7, 11.9, 8.7, 6.4
 * and 5.3 m, spread around a breeze from the west-southwest), so no regular rows line up across the sea.
 * Speeds follow deep-water dispersion, slowed for a calm day.
 */
export const WAVES = [
  { dir: [0.927, 0.375], f: 0.363, a: 0.074, s: 0.72 },
  { dir: [0.956, -0.292], f: 0.459, a: 0.047, s: 0.81 },
  { dir: [-0.242, 0.970], f: 0.528, a: 0.043, s: 0.86 },
  { dir: [0.485, 0.875], f: 0.722, a: 0.031, s: 1.01 },
  { dir: [0.656, -0.755], f: 0.982, a: 0.023, s: 1.18 },
  { dir: [-0.839, 0.545], f: 1.186, a: 0.015, s: 1.30 },
];

/**
 * The sea mesh (Water.js seaGrid) is fixed in the world and its points spread out away from the centre.
 * A wave shorter than about two grid steps can't be drawn there: its peaks fall between the points and
 * show up as long false stripes. So each wave fades out where the grid gets too coarse for it, the same
 * on the GPU and here, and floating things ride exactly the surface that is drawn.
 * GAP2_* fit the square of the grid step (m) on the coarser grid: gap^2 = A + B r^2 + C r^4.
 */
export const GAP2_A = 2.04, GAP2_B = 7.8e-4, GAP2_C = 2e-9;
/** A wave is whole up to a grid step of wavelength / FADE_FROM and gone at wavelength / FADE_TO. */
export const FADE_FROM = 3.0, FADE_TO = 2.4;

const _n = (a, b) => { const l = Math.hypot(a, b); return [a / l, b / l]; };
// flat, pre-normalised copy for the hot path: [dx, dz, f, a, s, fade from, fade to] per wave (fade in gap^2)
const _W = WAVES.map((w) => {
  const [dx, dz] = _n(w.dir[0], w.dir[1]), len = (2 * Math.PI) / w.f;
  return [dx, dz, w.f, w.a, w.s, (len / FADE_FROM) ** 2, (len / FADE_TO) ** 2];
});

const _smooth = (e0, e1, x) => { const u = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return u * u * (3 - 2 * u); };
/** Square of the sea grid's step (m) at a point. */
function gap2(x, z) { const r2 = x * x + z * z; return GAP2_A + GAP2_B * r2 + GAP2_C * r2 * r2; }
/** How much of wave w is drawn at grid step^2 g (0..1). */
const _keep = (w, g) => 1 - _smooth(w[5], w[6], g);

/**
 * How big the swell is by water depth (shallows .. open sea). Like the shader's depth map, this only
 * knows the home island's sea floor: Pine Isle lies so far out that the swell has faded away there
 * (see GAP2_*), and its water is flat calm whatever the depth.
 */
export function swellScale(x, z) {
  const d = Math.min(MAX_DEPTH, Math.max(0, WATER_LEVEL - homeHeightAt(x, z)));
  const u = Math.min(1, Math.max(0, (d - SWELL_DEPTH0) / (SWELL_DEPTH1 - SWELL_DEPTH0)));
  return SWELL_NEAR + (SWELL_FAR - SWELL_NEAR) * u * u * (3 - 2 * u);
}

/** Unscaled swell height (before swellScale). */
export function rawWave(x, z, t) {
  const g = gap2(x, z);
  let h = 0;
  for (let i = 0; i < _W.length; i++) {
    const w = _W[i];
    h += w[3] * _keep(w, g) * Math.sin((w[0] * x + w[1] * z) * w[2] + t * w[4]);
  }
  return h;
}

/** Swell height at a point, matching the vertex shader's wave() (for floating things). */
export function waveAt(x, z, t) {
  return swellScale(x, z) * rawWave(x, z, t);
}

/**
 * Full swell sample at a point: height, slope and vertical speed.
 * Like the shader, the slope treats swellScale and the far fade (see GAP2_A) as locally constant.
 * Pass `out` to avoid allocating.
 * @returns {{h:number, gx:number, gz:number, dhdt:number, k:number}}
 *   h = height (m), gx/gz = dh/dx, dh/dz, dhdt = dh/dt (m/s), k = swellScale
 */
export function waveSample(x, z, t, out = {}) {
  const k = swellScale(x, z), g = gap2(x, z);
  let h = 0, gx = 0, gz = 0, v = 0;
  for (let i = 0; i < _W.length; i++) {
    const w = _W[i];
    const ph = (w[0] * x + w[1] * z) * w[2] + t * w[4];
    const s = Math.sin(ph), c = Math.cos(ph), a = w[3] * _keep(w, g);
    h += a * s;
    const af = a * w[2] * c;
    gx += w[0] * af; gz += w[1] * af;
    v += a * w[4] * c;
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
  lines.push('  float r2 = dot(p, p);');
  lines.push(`  float g2 = ${glf(GAP2_A)} + ${glf(GAP2_B)} * r2 + ${glf(GAP2_C)} * r2 * r2;`);
  WAVES.forEach((w, i) => {
    const j = i + 1, W = _W[i];
    lines.push(`  vec2 d${j} = normalize(vec2(${glf(w.dir[0])}, ${glf(w.dir[1])})); float f${j} = ${glf(w.f)}, a${j} = ${glf(w.a)} * (1.0 - smoothstep(${glf(W[5])}, ${glf(W[6])}, g2)), s${j} = ${glf(w.s)};`);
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
