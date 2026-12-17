/**
 * Packs the island's foliage: turns the sheets rendered by tools/blender into the files the game ships.
 *
 *   node tools/foliage-pack.mjs layers    1) the 8 texture layers (leaf sheets + bark)
 *   node tools/foliage-pack.mjs final     2) after treelab.py: the far pictures and the tree models
 *   node tools/foliage-pack.mjs far          the far pictures only
 *
 *   node tools/foliage-pack.mjs rocks     after rocklab.py: rock sheet, moss and rock models
 *   node tools/foliage-pack.mjs walls     masonry and roof tiles of the lighthouse
 *
 * Whole chain:  foliage_cards.py -> layers -> treelab.py -> final
 *
 * Colour files are WebP. The second file of each pair is a JPG without chroma subsampling:
 * red/green = surface direction x/y, blue = opacity (leaves) or contact shade (bark).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sharp = createRequire(import.meta.url)('sharp');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'assets_src/trees'), work = path.join(src, 'out');
const out = path.join(root, 'public/textures/foliage'), models = path.join(root, 'public/models');
mkdirSync(out, { recursive: true });

const S = 1024;
const LEAVES = ['leaf0', 'leaf1', 'leaf2', 'leaf3'];
// bark: [source, crop height / width, brightness, saturation]
// all four land near sRGB 95-110 on average, like real bark (pine grey-brown, cherry reddish grey-brown)
const BARK = [
  ['japanese_camphor_bark', 1, 0.66, 0.5],
  ['pine_bark', 1, 1.0, 0.62],
  ['sakura_bark', 1, 0.9, 0.72],
  ['palm_tree_bark', 2, 0.72, 0.85],
];
const size = (f) => `${path.basename(f)} ${(statSync(f).size / 1024).toFixed(0)} KB`;
const raw = (p) => p.removeAlpha().raw().toBuffer();
const fromRaw = (buf, w = S, h = S) => sharp(buf, { raw: { width: w, height: h, channels: 3 } });

async function ship(col, nrm, name, q = 88, nrmSize = 0, nrmQ = 88) {
  const a = path.join(out, `${name}_c.webp`), b = path.join(out, `${name}_n.jpg`);
  await sharp(col).webp({ quality: q, effort: 6, smartSubsample: true }).toFile(a);
  const n = nrmSize ? sharp(nrm).resize(nrmSize, nrmSize) : sharp(nrm);
  await n.jpeg({ quality: nrmQ, chromaSubsampling: '4:4:4', mozjpeg: true }).toFile(b);
  console.log(size(a), '|', size(b));
}

async function layers() {
  let i = 0;
  for (const n of LEAVES) {
    const c = path.join(work, `layer${i}_col.png`), m = path.join(work, `layer${i}_nrm.png`);
    await sharp(path.join(work, `${n}_col.png`)).removeAlpha().toFile(c);
    await sharp(path.join(work, `${n}_nrm.png`)).removeAlpha().toFile(m);
    await ship(c, m, `leaf${i++}`);
  }
  for (const [n, , bright, sat] of BARK) {
    const f = (k, e) => path.join(src, 'tex', `${n}_${k}_1k.${e}`), fit = (p) => sharp(p).resize(S, S, { fit: 'fill' });
    const ao = await fit(f('AO', 'jpg')).greyscale().raw().toBuffer();
    const col = await raw(fit(f('Diffuse', 'jpg')).modulate({ brightness: bright, saturation: sat }));
    const nrm = await raw(fit(f('nor_gl', 'png')));
    const aoC = ao.length / (S * S);
    for (let p = 0; p < S * S; p++) nrm[p * 3 + 2] = ao[p * aoC];
    const c = path.join(work, `layer${i}_col.png`), m = path.join(work, `layer${i}_nrm.png`);
    await fromRaw(col).png().toFile(c); await fromRaw(nrm).png().toFile(m);
    await ship(c, m, `bark${i++}`, 76, 640);
  }
}

async function final() {
  await far();
  packModel('trees');
}

/** Only the far pictures (after a bark or leaf change: treelab.py rerenders them from the layer files). */
async function far() {
  const c = path.join(work, 'far_col.png'), m = path.join(work, 'far_nrm.png');
  await ship(await sharp(c).removeAlpha().sharpen({ sigma: 1.6, m1: 2.5, m2: 4 }).png().toBuffer(), await sharp(m).removeAlpha().png().toBuffer(), 'far', 80, 0, 76);
}

/** Quantize and compress one model file. */
function packModel(name) {
  const file = path.join(models, `${name}.glb`);
  execFileSync(process.execPath, [path.join(root, 'node_modules/@gltf-transform/cli/bin/cli.js'), 'meshopt', path.join(work, `${name}.glb`), file,
    '--level', 'medium', '--quantize-texcoord', '13', '--quantize-normal', '8'], { stdio: 'inherit' });
  console.log(size(file));
}

async function rocks() {
  await ship(path.join(work, 'rocks_col.png'), path.join(work, 'rocks_nrm.png'), 'rocks', 80, 1536, 80);
  const f = path.join(out, 'moss.webp');
  await sharp(path.join(src, 'moss/Moss002_1K-JPG_Color.jpg')).resize(512, 512).webp({ quality: 78, effort: 6 }).toFile(f);
  console.log(size(f));
  await stoneGrain();
  packModel('rocks');
}

/** A tiling patch of granite for close up, cut from a boulder scan: r, g = direction, b = light and dark grains. */
async function stoneGrain() {
  const n = 512, at = { left: 1390, top: 1050, width: n, height: n };
  const scan = (k) => sharp(path.join(src, `namaqualand_boulder_05/textures/namaqualand_boulder_05_${k}_2k.jpg`)).extract(at);
  const d = await raw(scan('nor_gl')), grey = await scan('diff').greyscale().raw().toBuffer(), k = grey.length / (n * n);
  const g1 = Buffer.alloc(n * n); for (let i = 0; i < n * n; i++) g1[i] = grey[i * k];
  const one = { raw: { width: n, height: n, channels: 1 } };
  const soft = await sharp(g1, one).blur(24).extractChannel(0).raw().toBuffer();
  const mean = [0, 1].map((c) => { let s = 0; for (let i = 0; i < n * n; i++) s += d[i * 3 + c]; return s / (n * n); });
  for (let i = 0; i < n * n; i++) { d[i * 3] += 128 - mean[0]; d[i * 3 + 1] += 128 - mean[1]; d[i * 3 + 2] = Math.max(0, Math.min(255, 128 * g1[i] / Math.max(20, soft[i]))); }
  const out3 = Buffer.alloc(n * n * 3);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { // towards the border, change over to a copy moved by half a tile
    const e = Math.max(Math.abs(x / n - 0.5), Math.abs(y / n - 0.5)) * 2, t = Math.min(1, Math.max(0, (e - 0.6) / 0.35)), w = t * t * (3 - 2 * t);
    const o = (((y + n / 2) % n) * n + ((x + n / 2) % n)) * 3, p = (y * n + x) * 3, q = Math.hypot(w, 1 - w);
    for (let c = 0; c < 3; c++) out3[p + c] = Math.max(0, Math.min(255, 128 + ((d[p + c] - 128) * (1 - w) + (d[o + c] - 128) * w) / q));
  }
  const f = path.join(out, 'stone.jpg');
  await fromRaw(out3, n, n).jpeg({ quality: 86, chromaSubsampling: '4:4:4', mozjpeg: true }).toFile(f);
  console.log(size(f));
}

/** Lighthouse and hut: painted brick without its own colour (the walls are tinted in the game) and roof tiles. */
async function walls() {
  const t = (n, k, e) => path.join(src, 'tex', `${n}_${k}_1k.${e}`);
  const ao = await sharp(t('painted_brick', 'AO', 'jpg')).resize(S, S).greyscale().raw().toBuffer();
  const c = await sharp(t('painted_brick', 'Diffuse', 'jpg')).resize(S, S).extractChannel('blue').raw().toBuffer();
  const mean = c.reduce((a, v) => a + v, 0) / c.length, rgb = Buffer.alloc(S * S * 3), k = ao.length / (S * S);
  for (let i = 0; i < S * S; i++) { // paint is near white, worn spots show warm brick dust
    const v = Math.min(1.12, c[i] / mean), worn = Math.max(0, 0.82 - v) * 1.6, a = 0.65 + 0.35 * ao[i * k] / 255;
    for (let q = 0; q < 3; q++) rgb[i * 3 + q] = Math.min(255, 226 * v * a * (1 - worn * [0.1, 0.35, 0.5][q]));
  }
  const save = async (p, f) => { await p.toFile(path.join(out, f)); console.log(size(path.join(out, f))); };
  await save(fromRaw(rgb).webp({ quality: 80, effort: 6 }), 'masonry_c.webp');
  await save(sharp(t('painted_brick', 'nor_gl', 'png')).removeAlpha().resize(768, 768).jpeg({ quality: 88, chromaSubsampling: '4:4:4', mozjpeg: true }), 'masonry_n.jpg');
  await save(sharp(t('roof_09', 'Diffuse', 'jpg')).resize(768, 768).modulate({ saturation: 0.85, brightness: 0.85 }).webp({ quality: 78, effort: 6 }), 'roof_c.webp');
  await save(sharp(t('roof_09', 'nor_gl', 'png')).removeAlpha().resize(512, 512).jpeg({ quality: 88, chromaSubsampling: '4:4:4', mozjpeg: true }), 'roof_n.jpg');
}

const steps = { layers, final, far, rocks, walls };
for (const a of process.argv.slice(2)) await steps[a]();
