/**
 * Bakes the two tiling textures the sea uses (pure maths, no source images):
 *
 *   public/textures/water/ripples.webp   lossless; RG = surface slope, B = squared slope length
 *   public/textures/water/foam.webp      R = lacy foam web, G = fine bubbles, B = soft large-scale noise
 *
 * Ripples: a random wave spectrum (inverse FFT, so it tiles) with sideways displacement, which
 * sharpens the crests and flattens the troughs like real wind ripples. B lets the shader work out,
 * from any mip level, how much roughness the mipmaps have averaged away.
 *
 * Run: node tools/bake-water-textures.mjs        (needs sharp, which @gltf-transform/cli brings)
 */
import { mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/textures/water');
mkdirSync(OUT, { recursive: true });
const N = 512, TAU = Math.PI * 2;
/** Packing range, shared with Water.js: slope +-PACK times the RMS slope; B holds |slope|^2 / (9 RMS^2). */
const PACK = 4;

let seed = 20011;
const rand = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(TAU * rand());

// ------------------------------------------------------------------ FFT
function fft(re, im, off, step) { // in-place radix-2 inverse transform (unnormalised) of N values
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const a = off + i * step, b = off + j * step;
      [re[a], re[b]] = [re[b], re[a]]; [im[a], im[b]] = [im[b], im[a]];
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const ang = TAU / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = off + (i + k) * step, b = off + (i + k + len / 2) * step;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
/** Real field from a spectrum callback (kx, ky) -> [re, im] (the real part of the sum is kept). */
function field(spec) {
  const re = new Float64Array(N * N), im = new Float64Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = spec(y * N + x); re[y * N + x] = v[0]; im[y * N + x] = v[1];
  }
  for (let y = 0; y < N; y++) fft(re, im, y * N, 1);
  for (let x = 0; x < N; x++) fft(re, im, x, N);
  return re;
}
const wrap = (i) => ((i % N) + N) % N;
function sample(f, x, y) { // bilinear, tiling
  const x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0;
  const a = f[wrap(y0) * N + wrap(x0)], b = f[wrap(y0) * N + wrap(x0 + 1)];
  const c = f[wrap(y0 + 1) * N + wrap(x0)], d = f[wrap(y0 + 1) * N + wrap(x0 + 1)];
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

// ------------------------------------------------------------------ ripples
{
  const KP = 5;          // strongest wave: this many crests per tile
  const hr = new Float64Array(N * N), hi = new Float64Array(N * N), KX = new Float64Array(N * N), KY = new Float64Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, kx = x < N / 2 ? x : x - N, ky = y < N / 2 ? y : y - N, k = Math.hypot(kx, ky);
    KX[i] = kx; KY[i] = ky;
    const gr = gauss(), gi = gauss();
    if (k < 2 || k > 110) continue;
    const c = kx / k; // wind along +x; a wide spread so it looks like ripples, not corduroy
    const spread = 0.25 + 0.75 * c * c * (c > 0 ? 1 : 0.35);
    // slope energy roughly even per octave above the peak, fading out at the fine end
    const slope = Math.exp(-0.6 * Math.pow(KP / k, 4)) * Math.pow(k, -1.12) * Math.exp(-Math.pow(k / 75, 2));
    const a = slope * Math.sqrt(spread) / k;
    hr[i] = gr * a; hi[i] = gi * a;
  }
  const h = field((i) => [hr[i], hi[i]]);
  // horizontal displacement: the same waves a quarter period behind
  const kl = (i) => Math.hypot(KX[i], KY[i]) || 1;
  const dx = field((i) => [-hi[i] * KX[i] / kl(i), hr[i] * KX[i] / kl(i)]);
  const dy = field((i) => [-hi[i] * KY[i] / kl(i), hr[i] * KY[i] / kl(i)]);
  // choppiness: as strong as possible without the surface folding over itself
  let worst = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    worst = Math.max(worst, Math.abs(dx[y * N + wrap(x + 1)] - dx[i]), Math.abs(dy[wrap(y + 1) * N + x] - dy[i]));
  }
  const measure = (sgn) => {
    const lam = sgn * 1.1 / worst, H = new Float64Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let px = x, py = y;
      for (let it = 0; it < 8; it++) { const qx = x - lam * sample(dx, px, py), qy = y - lam * sample(dy, px, py); px = qx; py = qy; }
      H[y * N + x] = sample(h, px, py);
    }
    let m2 = 0, m3 = 0, mean = 0;
    for (const v of H) mean += v; mean /= N * N;
    for (const v of H) { const d = v - mean; m2 += d * d; m3 += d * d * d; }
    return { H, skew: (m3 / (N * N)) / Math.pow(m2 / (N * N), 1.5) };
  };
  const A = measure(1), B = measure(-1);
  const best = A.skew > B.skew ? A : B; // sharp crests = positive skew
  const H = best.H, sx = new Float64Array(N * N), sy = new Float64Array(N * N);
  let sum = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    sx[i] = (H[y * N + wrap(x + 1)] - H[y * N + wrap(x - 1)]) / 2;
    sy[i] = (H[wrap(y + 1) * N + x] - H[wrap(y - 1) * N + x]) / 2;
    sum += sx[i] * sx[i] + sy[i] * sy[i];
  }
  const rms = Math.sqrt(sum / (N * N));
  const px = Buffer.alloc(N * N * 3);
  const b = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let i = 0; i < N * N; i++) {
    const x = sx[i] / rms, y = sy[i] / rms;
    px[i * 3] = b(x / PACK * 0.5 + 0.5); px[i * 3 + 1] = b(y / PACK * 0.5 + 0.5); px[i * 3 + 2] = b((x * x + y * y) / 9);
  }
  const f = path.join(OUT, 'ripples.webp');
  await sharp(px, { raw: { width: N, height: N, channels: 3 } }).webp({ lossless: true, effort: 6 }).toFile(f);
  console.log(`ripples.webp ${(statSync(f).size / 1024).toFixed(0)} KB, crest skew ${best.skew.toFixed(2)}`);
}

// ------------------------------------------------------------------ foam
{
  /** Tiling cellular noise: distances to the nearest and second-nearest cell centre. */
  const cells = (n, s) => {
    let sd = s; const r = () => ((sd = (sd * 48271) % 2147483647) - 1) / 2147483646;
    const pts = []; for (let i = 0; i < n * n; i++) pts.push([r(), r(), 0.6 + r() * 0.8]);
    return (u, v) => {
      u = (u - Math.floor(u)) * n; v = (v - Math.floor(v)) * n;
      const cx = Math.floor(u), cy = Math.floor(v);
      let a = 9, b = 9;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
        const p = pts[(((cy + j) % n + n) % n) * n + ((cx + i) % n + n) % n];
        const d = Math.hypot(cx + i + p[0] - u, cy + j + p[1] - v) / p[2];
        if (d < a) { b = a; a = d; } else if (d < b) b = d;
      }
      return [a, b];
    };
  };
  const noise = (kmin, kmax, pow) => { // smooth tiling noise, normalised to about 0..1 around 0.5
    const f = field((i) => {
      const x = i % N, y = (i / N) | 0, kx = x < N / 2 ? x : x - N, ky = y < N / 2 ? y : y - N, k = Math.hypot(kx, ky);
      const gr = gauss(), gi = gauss();
      return k < kmin || k > kmax ? [0, 0] : [gr * Math.pow(k, -pow), gi * Math.pow(k, -pow)];
    });
    let s = 0; for (const v of f) s += v * v; s = Math.sqrt(s / f.length);
    return f.map((v) => Math.max(0, Math.min(1, 0.5 + v / s / 5)));
  };
  const wx = noise(2, 9, 1.5), wy = noise(2, 9, 1.5), soft = noise(1, 24, 1.9), clump = noise(2, 30, 1.6);
  const big = cells(9, 918273), mid = cells(21, 654321), small = cells(52, 55871), tiny = cells(110, 771177);
  const px = Buffer.alloc(N * N * 3);
  const web = (c, w) => Math.max(0, 1 - (c[1] - c[0]) / w); // bright along the borders between cells
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const u = x / N + (wx[i] - 0.5) * 0.11, v = y / N + (wy[i] - 0.5) * 0.11;
    const a = web(big(u, v), 0.3), b = web(mid(u + 0.3, v), 0.42), c = web(small(u + 0.07, v + 0.45), 0.55), d = web(tiny(u, v), 0.8);
    let f = Math.max(a * 0.95, b * 0.75, c * 0.4) * 0.7 + c * 0.15 + d * 0.15;
    f *= 0.45 + 1.0 * clump[i];
    px[i * 3] = Math.min(255, Math.max(0, f * 255));
    px[i * 3 + 1] = Math.min(255, Math.max(0, (d * 0.6 + c * 0.4) * 255));
    px[i * 3 + 2] = soft[i] * 255;
  }
  const f = path.join(OUT, 'foam.webp');
  await sharp(px, { raw: { width: N, height: N, channels: 3 } }).webp({ lossless: true, nearLossless: true, quality: 60, effort: 6 }).toFile(f);
  console.log(`foam.webp ${(statSync(f).size / 1024).toFixed(0)} KB`);
  const S = process.env.PREVIEW;
  if (S) {
    await sharp(path.join(OUT, 'foam.webp')).toFile(path.join(S, 'foam.png'));
    await sharp(path.join(OUT, 'ripples.webp')).extractChannel(0).toFile(path.join(S, 'ripples_r.png'));
  }
}
