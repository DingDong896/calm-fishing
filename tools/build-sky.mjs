/**
 * Turns a full-sphere .hdr into the files the game uses:
 *   public/env/<name>_4k.webp, <name>_6k.webp   upper half of the sky, gamma-encoded radiance / MAX
 *   assets_src/sky/work/<name>.hdr              the same sky for lighting offline renders in Blender
 *
 *   node --max-old-space-size=6000 tools/build-sky.mjs assets_src/sky/hdr/sunflowers_puresky_8k.hdr sky_day
 *
 * Layout: u = 0.5 - azimuth / 360 (azimuth from +z toward +x), v = 0 at the horizon, 1 at the zenith.
 * MAX, GAMMA and the sun angles must match SKY in src/world/Sky.js.
 */
import { createRequire } from 'node:module';
import { readHdr, writeHdr } from './hdr.mjs';

const sharp = createRequire(import.meta.url)('sharp');
const MAX = 4, GAMMA = 2.4;
const SUN = { azimuth: 78, elevation: 34 };  // where the sun ends up
const GAIN = [2.02, 1.88, 2.2];              // exposure and white balance: pale neutral horizon near 1
const KNEE = 1.8;                            // radiance above this is rolled off towards MAX

const [src, name] = process.argv.slice(2);
const { w, h, data } = readHdr(src);

// find the sun
let best = 0, bi = 0;
for (let i = 0; i < w * h; i++) { const l = data[i * 3] + data[i * 3 + 1] + data[i * 3 + 2]; if (l > best) { best = l; bi = i; } }
const srcU = ((bi % w) + 0.5) / w, srcEl = 90 - 180 * (Math.floor(bi / w) + 0.5) / h;
const shiftU = srcU - (0.5 - SUN.azimuth / 360);
// elevation remap f(e) = a e + b e^2 / 90: keeps 0 and 90 in place and lowers the sun to SUN.elevation
const ex = SUN.elevation / 90, a = (srcEl / 90 - ex * ex) / (ex - ex * ex), b = 1 - a;
console.log({ srcU, srcEl, a, b });

const soft = (v) => (v <= KNEE ? v : KNEE + (MAX - KNEE) * (1 - Math.exp(-(v - KNEE) / (MAX - KNEE))));

/** Average of a source rectangle (centre u, elevation; size in source pixels), graded. */
function sample(u, el, sx, sy, out) {
  const t = el / 90, se = 90 * (a * t + b * t * t);
  const cx = (((u + shiftU) % 1 + 1) % 1) * w, cy = (90 - se) / 180 * h;
  let r = 0, g = 0, bl = 0, n = 0;
  const x0 = Math.floor(cx - sx / 2), x1 = Math.max(x0 + 1, Math.round(cx + sx / 2));
  const y0 = Math.floor(cy - sy / 2), y1 = Math.max(y0 + 1, Math.round(cy + sy / 2));
  for (let y = y0; y < y1; y++) {
    const yy = Math.min(h - 1, Math.max(0, y));
    for (let x = x0; x < x1; x++) {
      const o = (yy * w + ((x % w) + w) % w) * 3;
      r += soft(data[o] * GAIN[0]); g += soft(data[o + 1] * GAIN[1]); bl += soft(data[o + 2] * GAIN[2]); n++;
    }
  }
  out[0] = r / n; out[1] = g / n; out[2] = bl / n;
}

const px = [0, 0, 0];
for (const [tag, W] of [['4k', 4096], ['6k', 6144]]) {
  const H = W / 4, out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    sample((x + 0.5) / W, 90 * (1 - (y + 0.5) / H), w / W, (h / 2 / H) * 1.1, px);
    for (let c = 0; c < 3; c++) out[(y * W + x) * 3 + c] = Math.min(255, 255 * (px[c] / MAX) ** (1 / GAMMA) + Math.random());
  }
  const info = await sharp(out, { raw: { width: W, height: H, channels: 3 } })
    .webp({ quality: 94, smartSubsample: true, effort: 6 }).toFile(`public/env/${name}_${tag}.webp`);
  console.log(tag, info.size);
}

// lighting copy: whole sphere, the sea below the horizon
const W = 2048, H = 1024, env = new Float32Array(W * H * 3), E = [0, 0, 0], hz = [0, 0, 0];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const el = 90 - 180 * (y + 0.5) / H;
  sample((x + 0.5) / W, Math.max(0.5, el), 4, 4, px);
  const k = el >= 0 ? 0 : Math.min(1, -el / 12), o = (y * W + x) * 3;
  const dw = (2 * Math.PI / W) * (Math.PI / H) * Math.cos(el * Math.PI / 180);
  for (let c = 0; c < 3; c++) {
    env[o + c] = px[c] * (1 - k) + [0.05, 0.11, 0.13][c] * k;
    if (el > 0) E[c] += px[c] * dw * Math.sin(el * Math.PI / 180);
    if (el > 0 && el < 4) hz[c] += px[c];
  }
}
writeHdr(`assets_src/sky/work/${name}.hdr`, { w: W, h: H, data: env });
const rows = Math.round(4 / (180 / H));
console.log('irradiance on flat ground', E.map((v) => v.toFixed(2)), 'horizon radiance', hz.map((v) => (v / W / rows).toFixed(2)));
