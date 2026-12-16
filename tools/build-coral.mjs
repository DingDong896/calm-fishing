// Bakes the coral skin tile: R = brain-coral ridges (reaction-diffusion), G = polyp cups (cells), B = soft lumps.
import sharp from 'sharp';
const S = 256; let sd = 77; const rnd = () => ((sd = (sd * 16807) % 2147483647) - 1) / 2147483646;
const w = (v) => ((v % S) + S) % S;
let U = new Float32Array(S * S).fill(1), V = new Float32Array(S * S);
for (let k = 0; k < 260; k++) { const x = Math.floor(rnd() * S), y = Math.floor(rnd() * S); for (let j = -3; j < 3; j++) for (let i = -3; i < 3; i++) { V[w(y + j) * S + w(x + i)] = 0.5; U[w(y + j) * S + w(x + i)] = 0.4; } }
const F = 0.037, K = 0.0605; let U2 = new Float32Array(S * S), V2 = new Float32Array(S * S);
for (let t = 0; t < 9000; t++) {
  for (let y = 0; y < S; y++) { const a = w(y - 1) * S, b = y * S, c = w(y + 1) * S;
    for (let x = 0; x < S; x++) { const l = w(x - 1), r = w(x + 1), i = b + x;
      const lu = (U[b + l] + U[b + r] + U[a + x] + U[c + x]) * 0.2 + (U[a + l] + U[a + r] + U[c + l] + U[c + r]) * 0.05 - U[i];
      const lv = (V[b + l] + V[b + r] + V[a + x] + V[c + x]) * 0.2 + (V[a + l] + V[a + r] + V[c + l] + V[c + r]) * 0.05 - V[i];
      const q = U[i] * V[i] * V[i]; U2[i] = U[i] + 1.0 * lu - q + F * (1 - U[i]); V2[i] = V[i] + 0.5 * lv + q - (F + K) * V[i]; } }
  [U, U2] = [U2, U]; [V, V2] = [V2, V];
}
const pts = []; const C = 15; for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) pts.push([(i + 0.15 + rnd() * 0.7 + (j % 2) * 0.5) * S / C, (j + 0.15 + rnd() * 0.7) * S / C, 0.8 + rnd() * 0.4]);
const G = new Float32Array(S * S), B = new Float32Array(S * S), L = [];
for (let k = 0; k < 24; k++) { const fx = Math.round((rnd() - .5) * 9), fy = Math.round((rnd() - .5) * 9); L.push([fx, fy, 1 / (1 + Math.hypot(fx, fy)), rnd() * 7]); }
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  let d1 = 1e9; for (const [px, py, r] of pts) { let dx = Math.abs(x - w(px)), dy = Math.abs(y - w(py)); dx = Math.min(dx, S - dx); dy = Math.min(dy, S - dy); d1 = Math.min(d1, Math.hypot(dx, dy) / r); }
  const q = d1 / (S / C) * 2; G[y * S + x] = Math.exp(-((q - 0.62) ** 2) / 0.05) - 0.5 * Math.exp(-(q * q) / 0.08);
  for (const [fx, fy, a, p] of L) B[y * S + x] += a * Math.sin(2 * Math.PI * (fx * x + fy * y) / S + p);
}
const norm = (A) => { const s = Float32Array.from(A).sort(), lo = s[Math.floor(s.length * 0.01)], hi = s[Math.floor(s.length * 0.99)]; return A.map((v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)))); };
const r = norm(V), g = norm(G), b = norm(B), o = Buffer.alloc(S * S * 3);
for (let i = 0; i < S * S; i++) { o[i * 3] = r[i] * 255; o[i * 3 + 1] = g[i] * 255; o[i * 3 + 2] = b[i] * 255; }
console.log(await sharp(o, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 88, smartSubsample: true }).toFile('public/textures/terrain/coral.webp'));
await sharp(o, { raw: { width: S, height: S, channels: 3 } }).resize(768).png().toFile(process.argv[2]);
