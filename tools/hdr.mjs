/** Small Radiance .hdr (RGBE) reader and writer used by the sky build script. */
import { readFileSync, writeFileSync } from 'node:fs';

/** Returns { w, h, data: Float32Array(w * h * 3) } in linear light, top row first. */
export function readHdr(path) {
  const buf = readFileSync(path);
  let p = 0;
  const line = () => { const e = buf.indexOf(10, p); const s = buf.toString('latin1', p, e); p = e + 1; return s; };
  while (line() !== ''); // header lines end with an empty one
  const [, h, , w] = line().split(' ').map((v, i) => (i % 2 ? +v : v));
  const data = new Float32Array(w * h * 3);
  const row = new Uint8Array(w * 4);
  for (let y = 0; y < h; y++) {
    if (buf[p] === 2 && buf[p + 1] === 2 && ((buf[p + 2] << 8) | buf[p + 3]) === w) {
      p += 4;
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < w) {
          let n = buf[p++];
          if (n > 128) { n -= 128; row.fill(buf[p++], c * w + x, c * w + x + n); } else { row.set(buf.subarray(p, p + n), c * w + x); p += n; }
          x += n;
        }
      }
    } else {
      for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) row[c * w + x] = buf[p++];
    }
    for (let x = 0; x < w; x++) {
      const e = row[3 * w + x];
      const f = e ? 2 ** (e - 136) : 0;
      const o = (y * w + x) * 3;
      data[o] = row[x] * f; data[o + 1] = row[w + x] * f; data[o + 2] = row[2 * w + x] * f;
    }
  }
  return { w, h, data };
}

/** Writes an uncompressed RGBE file (readable by Blender). */
export function writeHdr(path, { w, h, data }) {
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    const m = Math.max(r, g, b);
    if (m < 1e-32) continue;
    const e = Math.ceil(Math.log2(m) + 1e-9), f = 256 / 2 ** e;
    out[i * 4] = Math.min(255, r * f); out[i * 4 + 1] = Math.min(255, g * f); out[i * 4 + 2] = Math.min(255, b * f);
    out[i * 4 + 3] = e + 128;
  }
  writeFileSync(path, Buffer.concat([Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`, 'latin1'), out]));
}
