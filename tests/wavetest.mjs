// One wave source: the CPU swell (waveAt) must only change on purpose and must match the shader's wave().
// Run: node tests/wavetest.mjs (or npm test)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const root = process.argv[2] || pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')).href;
const Waves = await import(root + '/src/world/waves.js');
const Water = await import(root + '/src/world/Water.js');
const { heightAt, WATER_LEVEL } = await import(root + '/src/world/terrain.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };

// 1. Exact values recorded from the six-wave table in waves.js (x, z, t, waveAt, swellScale).
//    If these change, the sea everything floats on has changed: only on purpose.
const GOLDEN = [
  [3, 4, 5, -0.06511554335440381, 0.5],
  [0, 0, 0, 0, 0.5],
  [20, -15, 12.34, 0.05522974629274006, 0.5],
  [-60, 30, 100.5, 0.04206208430783162, 2.378662109375],
  [92, 18, 7.7, 0.03926160730604903, 0.5444942467515771],
  [-39, -10, 3.3, 0.020526526696157732, 1.2037453214376055],
  [90, -80, 55.5, 0.25041546984531265, 2.378662109375],
  [10.5, 2.25, 0.1, -0.07807630040454011, 0.5],
];
for (const [x, z, t, h, k] of GOLDEN) {
  ok(Water.waveAt(x, z, t) === h, `Water.waveAt(${x}, ${z}, ${t}) === ${h} (got ${Water.waveAt(x, z, t)})`);
  ok(Water.swellScale(x, z) === k, `Water.swellScale(${x}, ${z}) === ${k}`);
  ok(Waves.waveAt(x, z, t) === h, `waves.waveAt(${x}, ${z}, ${t}) is the same function`);
}
ok(Waves.waveAt(400, -500, 9) === 0, 'far out, where the sea grid is coarse, the swell has faded away (no false stripes)');

// 2. waveSample: h equals waveAt exactly; slope and dh/dt match finite differences
//    (in deep water where swellScale is constant, and where each wave is either whole or faded out,
//    so the shader's "k and fade locally constant" slope is exact)
let worstH = 0;
for (let i = 0; i < 400; i++) {
  const x = (i * 37.13) % 560 - 280, z = (i * 91.7) % 560 - 280, t = i * 0.731;
  worstH = Math.max(worstH, Math.abs(Waves.waveSample(x, z, t).h - Waves.waveAt(x, z, t)));
}
ok(worstH < 1e-15, `waveSample().h matches waveAt (worst ${worstH})`);
{
  const x = 90, z = -80, t = 55.5, e = 1e-5;
  const s = Waves.waveSample(x, z, t);
  const fx = (Waves.waveAt(x + e, z, t) - Waves.waveAt(x - e, z, t)) / (2 * e);
  const fz = (Waves.waveAt(x, z + e, t) - Waves.waveAt(x, z - e, t)) / (2 * e);
  const ft = (Waves.waveAt(x, z, t + e) - Waves.waveAt(x, z, t - e)) / (2 * e);
  ok(Math.abs(s.gx - fx) < 1e-7 && Math.abs(s.gz - fz) < 1e-7, `waveSample slope matches finite difference (${s.gx.toFixed(6)}, ${s.gz.toFixed(6)})`);
  ok(Math.abs(s.dhdt - ft) < 1e-7, `waveSample dh/dt matches finite difference (${s.dhdt.toFixed(6)})`);
  const out = {};
  ok(Waves.waveSample(x, z, t, out) === out && out.k === Waves.swellScale(x, z), 'waveSample fills the out object and reports k');
}

// 3. Evaluate the GENERATED GLSL wave() in JS with a tiny GLSL interpreter and compare to waveAt
const src = Waves.waveGLSL();
ok(/vec3 wave\(vec2 p\)/.test(src) && !/three/i.test(src), 'waveGLSL() produces vec3 wave(vec2 p)');
ok(Water.waveAt.length === 3 && typeof Water.createWater === 'function', 'Water.js still exports createWater and waveAt');

// ---- minimal GLSL subset: float / vec2 / vec3, + - * /, calls, .r/.x/.y/.z swizzles ----
function tokenize(s) {
  const re = /\s*(?:(\d+\.\d*(?:e[-+]?\d+)?|\d*\.\d+(?:e[-+]?\d+)?|\d+(?:e[-+]?\d+)?)|([A-Za-z_]\w*)|(\S))/gy;
  const out = []; let m;
  while (re.lastIndex < s.length && (m = re.exec(s))) {
    if (m[1] !== undefined) out.push({ k: 'num', v: parseFloat(m[1]) });
    else if (m[2] !== undefined) out.push({ k: 'id', v: m[2] });
    else if (m[3] !== undefined) out.push({ k: 'op', v: m[3] });
  }
  return out;
}
const V = (a) => (typeof a === 'number' ? null : a);
const map2 = (a, b, f) => {
  if (typeof a === 'number' && typeof b === 'number') return f(a, b);
  const n = (V(a) || V(b)).length;
  return Array.from({ length: n }, (_, i) => f(typeof a === 'number' ? a : a[i], typeof b === 'number' ? b : b[i]));
};
const map1 = (a, f) => (typeof a === 'number' ? f(a) : a.map(f));
function runGLSL(source, fnName, args, env) {
  const tk = tokenize(source);
  let i = 0;
  const peek = () => tk[i], next = () => tk[i++];
  const expect = (v) => { const t = next(); if (!t || t.v !== v) throw new Error(`expected ${v}, got ${t && t.v}`); };
  // find the function
  while (i < tk.length && !(tk[i].v === fnName && tk[i + 1] && tk[i + 1].v === '(')) i++;
  if (i >= tk.length) throw new Error('function not found');
  i += 2;
  const params = [];
  while (peek().v !== ')') { next(); params.push(next().v); if (peek().v === ',') next(); }
  expect(')'); expect('{');
  const vars = Object.create(env.uniforms);
  params.forEach((p, j) => { vars[p] = args[j]; });
  const fns = env.functions;
  const TYPES = new Set(['float', 'vec2', 'vec3']);
  function primary() {
    const t = next();
    let v;
    if (t.k === 'num') v = t.v;
    else if (t.v === '(') { v = expr(); expect(')'); }
    else if (t.v === '-') v = map1(unary(), (x) => -x);
    else if (t.k === 'id' && peek() && peek().v === '(') {
      next(); const a = [];
      while (peek().v !== ')') { a.push(expr()); if (peek().v === ',') next(); }
      expect(')');
      if (!fns[t.v]) throw new Error('unknown function ' + t.v);
      v = fns[t.v](...a);
    } else if (t.k === 'id') {
      if (!(t.v in vars)) throw new Error('unknown variable ' + t.v);
      v = vars[t.v];
    } else throw new Error('unexpected ' + t.v);
    while (peek() && peek().v === '.') {
      next(); const sw = next().v;
      const idx = { x: 0, y: 1, z: 2, r: 0, g: 1, b: 2 };
      const comps = [...sw].map((c) => v[idx[c]]);
      v = comps.length === 1 ? comps[0] : comps;
    }
    return v;
  }
  function unary() { return primary(); }
  function term() {
    let v = unary();
    while (peek() && (peek().v === '*' || peek().v === '/')) {
      const op = next().v, r = unary();
      v = map2(v, r, op === '*' ? (a, b) => a * b : (a, b) => a / b);
    }
    return v;
  }
  function expr() {
    let v = term();
    while (peek() && (peek().v === '+' || peek().v === '-')) {
      const op = next().v, r = term();
      v = map2(v, r, op === '+' ? (a, b) => a + b : (a, b) => a - b);
    }
    return v;
  }
  for (;;) {
    const t = next();
    if (t.v === '}') throw new Error('no return');
    if (t.v === 'return') { const v = expr(); return v; }
    if (TYPES.has(t.v)) {
      for (;;) {
        const name = next().v; expect('=');
        vars[name] = expr();
        if (peek().v === ',') { next(); continue; }
        expect(';'); break;
      }
    } else throw new Error('unsupported statement at ' + t.v);
  }
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const HALF = 140;
const glslEnv = (time) => ({
  uniforms: { uTime: time, uHalf: HALF, uDepth: 'depthTex' },
  functions: {
    vec2: (a, b) => [a, b],
    vec3: (a, b, c) => (Array.isArray(b) ? [a, ...b] : [a, b, c]),
    normalize: (v) => { const l = Math.hypot(...v); return v.map((c) => c / l); },
    dot: (a, b) => a.reduce((s, c, j) => s + c * b[j], 0),
    sin: (x) => map1(x, Math.sin),
    cos: (x) => map1(x, Math.cos),
    smoothstep: (e0, e1, x) => { const u = clamp((x - e0) / (e1 - e0), 0, 1); return u * u * (3 - 2 * u); },
    // the depth texture holds clamp(WATER_LEVEL - height, 0, MAX_DEPTH) / MAX_DEPTH; sample it exactly
    texture2D: (_tex, uv) => {
      const x = uv[0] * 2 * HALF - HALF, z = uv[1] * 2 * HALF - HALF;
      return [Math.min(Waves.MAX_DEPTH, Math.max(0, WATER_LEVEL - heightAt(x, z))) / Waves.MAX_DEPTH, 0, 0, 1];
    },
  },
});

let worstG = 0, worstSlope = 0, n = 0;
const pts = GOLDEN.map(([x, z, t]) => [x, z, t]);
for (let i = 0; i < 300; i++) pts.push([(i * 13.37) % 270 - 135, (i * 29.11) % 270 - 135, i * 0.917]);
for (const [x, z, t] of pts) {
  const r = runGLSL(src, 'wave', [[x, z]], glslEnv(t));
  worstG = Math.max(worstG, Math.abs(r[0] - Water.waveAt(x, z, t)));
  const s = Waves.waveSample(x, z, t);
  worstSlope = Math.max(worstSlope, Math.abs(r[1] - s.gx), Math.abs(r[2] - s.gz));
  n++;
}
ok(worstG < 1e-12, `generated GLSL wave() height equals waveAt at ${n} points (worst diff ${worstG})`);
ok(worstSlope < 1e-12, `generated GLSL wave() slope equals waveSample at ${n} points (worst diff ${worstSlope})`);

// 4. the shader in Water.js really uses the generated source (no hand-written copy left behind)
{
  const { readFileSync } = await import('node:fs');
  const waterSrc = readFileSync(new URL(root + '/src/world/Water.js'), 'utf8');
  ok(/waveGLSL\(/.test(waterSrc) && !/vec3 wave\(vec2 p\)\s*\{/.test(waterSrc), 'Water.js builds its wave() from waveGLSL()');
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
