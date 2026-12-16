/**
 * Packs the panorama strips rendered by tools/blender/mountains.py into the two images that
 * src/world/Mountains.js uses, each in two sizes:
 *   public/env/ridges_<size>.webp      colour: (radiance / MAX) ^ (1 / GAMMA), bled out past the silhouettes
 *   public/env/ridges_<size>_a.webp    coverage
 *   public/env/ridges_top.json         per strip and per column of the mesh: how much of its height is used (%)
 * The strips are stacked nearest at the top, farthest at the bottom.
 *
 *   node tools/build-mountains.mjs
 *
 * MAX, GAMMA and the strip order must match src/world/Mountains.js.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const sharp = createRequire(import.meta.url)('sharp');
const MAX = 1.6, GAMMA = 2.2;
const AIR = [0.72, 0.80, 0.90];           // haze between the front and the back of one strip
const DEPTH_HAZE = [0.30, 0.42, 0.50, 0.60];  // how thick it is, per strip

const work = 'assets_src/sky/work/';
const meta = JSON.parse(readFileSync(work + 'strips.json', 'utf8'));
const floats = (f) => { const b = readFileSync(work + f); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };

/** Fill transparent pixels with the colour of their surroundings (pull-push). c is premultiplied. */
function bleed(c, a, w, h) {
  if (w < 2 || h < 2) {
    const s = [0, 0, 0, 0];
    for (let i = 0; i < w * h; i++) { for (let k = 0; k < 3; k++) s[k] += c[i * 3 + k]; s[3] += a[i]; }
    const o = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) o[i * 3 + k] = s[k] / Math.max(1e-6, s[3]);
    return o;
  }
  const W = w >> 1, H = Math.max(1, h >> 1), C = new Float32Array(W * H * 3), A = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0; const o = y * W + x;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const p = Math.min(h - 1, y * 2 + j) * w + x * 2 + i;
      s += a[p]; for (let k = 0; k < 3; k++) C[o * 3 + k] += c[p * 3 + k];
    }
    // once a little of the block is covered it counts as fully covered for the next level
    const n = s > 0 ? Math.min(1, s * 2) / s : 0;
    A[o] = s * n; for (let k = 0; k < 3; k++) C[o * 3 + k] *= n;
  }
  const up = bleed(C, A, W, H), out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const fx = Math.max(0, Math.min(W - 1, x / 2 - 0.25)), fy = Math.max(0, Math.min(H - 1, y / 2 - 0.25));
    const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), tx = fx - x0, ty = fy - y0, p = y * w + x;
    for (let k = 0; k < 3; k++) {
      const u = (up[(y0 * W + x0) * 3 + k] * (1 - tx) + up[(y0 * W + x1) * 3 + k] * tx) * (1 - ty)
        + (up[(y1 * W + x0) * 3 + k] * (1 - tx) + up[(y1 * W + x1) * 3 + k] * tx) * ty;
      out[p * 3 + k] = c[p * 3 + k] + (1 - a[p]) * u;
    }
  }
  return out;
}

const W = meta[0].width, total = [0, 1, 2, 3].reduce((s, i) => s + meta[i].height, 0);
const rgb = Buffer.alloc(W * total * 3), alpha = Buffer.alloc(W * total);
const COLUMNS = 256, tops = [];            // COLUMNS must match SEG in Mountains.js
let row = 0;
for (let i = 0; i < 4; i++) {
  const { height: h, width: w, dist: [near, far] } = meta[i];
  const px = floats(`strip${i}.rgba.f32`), dist = floats(`strip${i}.dist.f32`);
  const c = new Float32Array(w * h * 3), a = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) {
    a[p] = Math.min(1, Math.max(0, px[p * 4 + 3]));
    const d = dist[p] > 0 ? Math.min(1, Math.max(0, (dist[p] - near) / (far - near))) : 0.5;
    const t = DEPTH_HAZE[i] * d;
    for (let k = 0; k < 3; k++) {
      const T = Math.exp(-t * [0.86, 1, 1.2][k]);
      c[p * 3 + k] = px[p * 4 + k] * T + AIR[k] * (1 - T) * a[p];
    }
  }
  // highest covered pixel around each column, with room for the softer small mips
  tops.push(Array.from({ length: COLUMNS }, (_, s) => {
    let top = 0;
    for (let x = Math.floor((s / COLUMNS) * w) - 6; x < ((s + 1) / COLUMNS) * w + 6; x++) {
      for (let y = 0; y < h - top; y++) if (a[y * w + ((x + w) % w)] > 0.01) { top = h - y; break; }
    }
    return top ? Math.min(100, Math.ceil(((top + 6) / h) * 100)) : 0;
  }));
  const full = bleed(c, a, w, h);
  for (let p = 0; p < w * h; p++) {
    for (let k = 0; k < 3; k++) rgb[(row * w + p) * 3 + k] = Math.min(255, 255 * Math.min(1, full[p * 3 + k] / MAX) ** (1 / GAMMA) + Math.random());
    alpha[row * w + p] = Math.round(a[p] * 255);
  }
  row += h;
}
writeFileSync('public/env/ridges_top.json', JSON.stringify(tops));
console.log('rows', [0, 1, 2, 3].map((i) => meta[i].height), 'of', total, 'width', W);

for (const size of [8192, 4096]) {
  if (size > W) continue;
  const H = Math.round(total * size / W), tag = `${size / 1024}k`;
  const fit = (img) => (size === W ? img : img.resize(size, H, { kernel: 'lanczos3', fit: 'fill' }));
  const c = await fit(sharp(rgb, { raw: { width: W, height: total, channels: 3 } }))
    .webp({ quality: 92, effort: 6, smartSubsample: true }).toFile(`public/env/ridges_${tag}.webp`);
  const a = await fit(sharp(alpha, { raw: { width: W, height: total, channels: 1 } }))
    .webp({ quality: 94, effort: 6 }).toFile(`public/env/ridges_${tag}_a.webp`);
  console.log(tag, H, 'colour', c.size, 'coverage', a.size);
}
