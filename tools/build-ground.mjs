// Packs the CC0 ground scans into public/textures/terrain: albedo WebP + normal/height JPG, and bakes the caustics tile.
import sharp from 'sharp';
import { statSync } from 'node:fs';
const OUT = 'public/textures/terrain/', SRC = 'assets_src/ground/acg/';
const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toS = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const L = [ // name, asset, mean linear albedo, low-frequency flattening, contrast, AO strength
  ['sand', 'Ground080', [0.50, 0.415, 0.30], 0.9, 1.15, 0.5],
  ['seabed', 'Ground055S', [0.50, 0.44, 0.34], 0.9, 1.0, 0.8],
  ['grass', 'Grass004', [0.085, 0.112, 0.036], 0.8, 0.95, 0.5],
  ['forest', 'Ground023', [0.095, 0.068, 0.043], 0.7, 0.95, 0.6],
  ['path', 'Ground103', [0.25, 0.185, 0.118], 0.8, 1.0, 0.6],
  ['rock', 'Ground081', [0.21, 0.185, 0.15], 0.6, 1.0, 0.7],
  ['turf', 'Ground037', [0.115, 0.118, 0.042], 0.5, 0.9, 0.6],
];
async function raw(f, w, ch) { return sharp(f).resize(w, w, { kernel: 'lanczos3' }).toColourspace(ch === 1 ? 'b-w' : 'srgb').removeAlpha().raw().toBuffer(); }
// wrap-around blur: tile 3x3, blur, crop
async function blurTile(buf, n, r) {
  const s = 64, small = await sharp(buf, { raw: { width: n, height: n, channels: 1 } }).resize(s, s).toColourspace('b-w').raw().toBuffer();
  const R = Math.round(r * s), out = new Float32Array(s * s), tmp = new Float32Array(s * s);
  const k = []; for (let i = -R * 2; i <= R * 2; i++) k.push(Math.exp(-(i * i) / (2 * R * R / 2)));
  const ks = k.reduce((a, b) => a + b);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) { let v = 0; k.forEach((w, i) => { v += w * small[y * s + ((x + i - R * 2) % s + s) % s]; }); tmp[y * s + x] = v / ks; }
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) { let v = 0; k.forEach((w, i) => { v += w * tmp[(((y + i - R * 2) % s + s) % s) * s + x]; }); out[y * s + x] = v / ks; }
  return (px, py) => { // bilinear, wrapped
    const fx = (px / n) * s - 0.5, fy = (py / n) * s - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, m = (v) => ((v % s) + s) % s;
    const a = out[m(y0) * s + m(x0)], b = out[m(y0) * s + m(x0 + 1)], c = out[m(y0 + 1) * s + m(x0)], d = out[m(y0 + 1) * s + m(x0 + 1)];
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  };
}
let total = 0;
for (const [name, id, mean, flat, con, aoK] of L) {
  const p = `${SRC}${id}/${id}_1K-JPG_`, N = 1024, M = 512;
  const c = await raw(p + 'Color.jpg', N, 3), ao = await raw(p + 'AmbientOcclusion.jpg', N, 1);
  const lum = Buffer.alloc(N * N); let ml = 0;
  for (let i = 0; i < N * N; i++) { lum[i] = Math.round(0.3 * c[i * 3] + 0.59 * c[i * 3 + 1] + 0.11 * c[i * 3 + 2]); ml += lum[i]; }
  ml /= N * N;
  const low = await blurTile(lum, N, 0.12);
  const f = new Float32Array(N * N * 3), avg = [0, 0, 0];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, g = (ml / low(x, y)) ** (flat * 2.2), a = (ao[i] / 255) ** aoK;
    for (let k = 0; k < 3; k++) { const v = toLin(c[i * 3 + k] / 255) * g * a; f[i * 3 + k] = v; avg[k] += v; }
  }
  const out = Buffer.alloc(N * N * 3);
  for (let k = 0; k < 3; k++) { avg[k] /= N * N; let m2 = 0; for (let i = k; i < f.length; i += 3) { f[i] = (f[i] / avg[k]) ** con; m2 += f[i]; } m2 /= N * N; for (let i = k; i < f.length; i += 3) out[i] = Math.round(255 * Math.min(1, toS((f[i] / m2) * mean[k]))); }
  await sharp(out, { raw: { width: N, height: N, channels: 3 } }).webp({ quality: 76, smartSubsample: true, effort: 6 }).toFile(`${OUT}${name}_c.webp`);
  const n = await raw(p + 'NormalGL.jpg', M, 3), h = await raw(p + 'Displacement.jpg', M, 1), lowH = await blurTile(h, M, 0.2);
  const hv = new Float32Array(M * M); for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) hv[y * M + x] = h[y * M + x] - 0.6 * lowH(x, y);
  const sorted = Float32Array.from(hv).sort(), lo = sorted[Math.floor(M * M * 0.01)], hi = sorted[Math.floor(M * M * 0.99)];
  const o2 = Buffer.alloc(M * M * 3);
  for (let i = 0; i < M * M; i++) { o2[i * 3] = n[i * 3]; o2[i * 3 + 1] = n[i * 3 + 1]; o2[i * 3 + 2] = Math.round(255 * Math.min(1, Math.max(0, (hv[i] - lo) / (hi - lo)))); }
  await sharp(o2, { raw: { width: M, height: M, channels: 3 } }).jpeg({ quality: 90, chromaSubsampling: '4:4:4', mozjpeg: true }).toFile(`${OUT}${name}_n.jpg`);
  const a = statSync(`${OUT}${name}_c.webp`).size, b = statSync(`${OUT}${name}_n.jpg`).size; total += a + b;
  let hm = 0; for (let i = 2; i < o2.length; i += 3) hm += o2[i]; console.log(name, a, b, 'height mean', (hm / M / M / 255).toFixed(2));
}
// ---- caustics: refract a fine grid of sun rays through a tiling sum of ripples and count where they land.
// One channel per colour, each with a slightly different bend, so bright lines get a natural colour fringe.
{
  const S = 512, G = 2560; let s = 99; const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  const waves = []; for (let i = 0; i < 46; i++) { const fx = Math.round((rnd() - 0.5) * 19), fy = Math.round((rnd() - 0.5) * 19), m = Math.hypot(fx, fy); if (m < 2.2 || m > 10) { i--; continue; } waves.push([fx * 2 * Math.PI, fy * 2 * Math.PI, 1 / m ** 1.9, rnd() * 6.283]); }
  const bins = [0, 1, 2].map(() => new Float32Array(S * S)); const bend = [0.0023, 0.00245, 0.0026];
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const x = i / G, y = j / G; let gx = 0, gy = 0;
    for (const [a, b, A, p] of waves) { const q = A * Math.cos(a * x + b * y + p); gx += a * q; gy += b * q; }
    for (let k = 0; k < 3; k++) {
      let u = (x - gx * bend[k] * 1.0) * S, v = (y - gy * bend[k] * 1.0) * S; const u0 = Math.floor(u), v0 = Math.floor(v), tu = u - u0, tv = v - v0, m = (q) => ((q % S) + S) % S, B = bins[k];
      B[m(v0) * S + m(u0)] += (1 - tu) * (1 - tv); B[m(v0) * S + m(u0 + 1)] += tu * (1 - tv); B[m(v0 + 1) * S + m(u0)] += (1 - tu) * tv; B[m(v0 + 1) * S + m(u0 + 1)] += tu * tv;
    }
  }
  const e = (S * S) / (G * G), o = Buffer.alloc(S * S * 3); let mx = 0, mm = 0;
  for (let k = 0; k < 3; k++) for (let i = 0; i < S * S; i++) { const v = bins[k][i] * e; mx = Math.max(mx, v); o[i * 3 + k] = Math.round(255 * Math.sqrt(Math.min(1, v / 5))); }
  for (let t = 0; t < 40000; t++) mm += Math.min((o[Math.floor(rnd() * S * S) * 3 + 1] / 255) ** 2 * 5, (o[Math.floor(rnd() * S * S) * 3 + 1] / 255) ** 2 * 5);
  await sharp(o, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 82, smartSubsample: true }).toFile(`${OUT}caustics.webp`);
  console.log('caustics', statSync(`${OUT}caustics.webp`).size, 'max', mx.toFixed(1), 'mean of min', (mm / 40000).toFixed(3)); total += statSync(`${OUT}caustics.webp`).size;
}
console.log('total', (total / 1e6).toFixed(2), 'MB');
