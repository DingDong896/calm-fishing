/**
 * Packs the building surfaces of the village, cottage, dock and furniture (src/world/surfaces.js).
 *
 *   node tools/surfaces-pack.mjs              all of them
 *   node tools/surfaces-pack.mjs slate tin    only these
 *
 * Sources (all CC0) in assets_src/village_dl/<id>/ (ambientCG 1K-JPG downloads, https://ambientcg.com/a/<id>)
 * and Poly Haven (https://polyhaven.com/a/<name>): rough_linen in assets_src/dl_polyhaven, roof_09 in assets_src/trees/tex,
 * roof_slates_02, thatch_roof_angled and corrugated_iron (1k JPG) in assets_src/dl_roofs. Each colour file is evened out
 * to one brightness and most of its own colour is taken out, so the game can tint one texture into many paints and woods.
 * The furniture wood ('finish') is the weathered Wood062 turned into finished wood: its pale open pores are darkened
 * the way stain and oil darken them, keeping the figure of the grain.
 * Colour files are WebP, the surface-direction (normal) files are JPG without chroma subsampling.
 */
import { mkdirSync, statSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sharp = createRequire(import.meta.url)('sharp');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dl = path.join(root, 'assets_src/village_dl'), ph = path.join(root, 'assets_src/dl_polyhaven'), tr = path.join(root, 'assets_src/trees/tex');
const rf = path.join(root, 'assets_src/dl_roofs');
const out = path.join(root, 'public/textures/surfaces');
mkdirSync(out, { recursive: true });

// name: [colour file, normal file, ao file | null, colour size, normal size, saturation, mean brightness 0..255, ao strength, stain]
const acg = (id, ao = true) => [`${dl}/${id}/${id}_1K-JPG_Color.jpg`, `${dl}/${id}/${id}_1K-JPG_NormalGL.jpg`, ao ? `${dl}/${id}/${id}_1K-JPG_AmbientOcclusion.jpg` : null];
const SURFACES = {
  wood:    [...acg('Wood062'), 1024, 512, 0.55, 172, 0.3],
  siding:  [...acg('WoodSiding009'), 1024, 1024, 0.12, 222, 0.45],
  plaster: [...acg('Plaster002', false), 1024, 512, 0.15, 222, 0],
  floor:   [...acg('WoodFloor051'), 1024, 1024, 0.8, 150, 0.35],
  metal:   [...acg('PaintedMetal012'), 1024, 512, 0.9, 212, 0.3],
  stone:   [...acg('Bricks099'), 1024, 768, 0.4, 158, 0.5],
  rope:    [...acg('Rope001', false), 512, 512, 0.75, 172, 0],
  canvas:  [`${ph}/rough_linen_diff_2k.jpg`, `${ph}/rough_linen_nor_gl_2k.jpg`, null, 1024, 512, 0, 222, 0],
  // the lighthouse's roof tiles without their own colour, for roofs the player builds in any colour
  tiles:   [`${tr}/roof_09_Diffuse_1k.jpg`, `${tr}/roof_09_nor_gl_1k.png`, `${tr}/roof_09_AO_1k.jpg`, 768, 512, 0.15, 196, 0.5],
  // the other roof styles the player can build
  slate:   [`${rf}/roof_slates_02_diff_1k.jpg`, `${rf}/roof_slates_02_nor_gl_1k.jpg`, `${rf}/roof_slates_02_ao_1k.jpg`, 768, 512, 0.1, 190, 0.5],
  thatch:  [`${rf}/thatch_roof_angled_diff_1k.jpg`, `${rf}/thatch_roof_angled_nor_gl_1k.jpg`, `${rf}/thatch_roof_angled_ao_1k.jpg`, 768, 512, 0.35, 176, 0.55],
  tin:     [`${rf}/corrugated_iron_diff_1k.jpg`, `${rf}/corrugated_iron_nor_gl_1k.jpg`, `${rf}/corrugated_iron_ao_1k.jpg`, 512, 512, 0.05, 214, 0.4],
  // furniture: stained and oiled wood
  finish:  [...acg('Wood062'), 1024, 512, 0.9, 150, 0.2, 0.95],
};
const only = process.argv.slice(2);

const size = (f) => `${path.basename(f)} ${(statSync(f).size / 1024).toFixed(0)} KB`;

for (const [name, [col, nrm, ao, cs, ns, sat, mean, aoK, stain = 0]] of Object.entries(SURFACES)) {
  if (only.length && !only.includes(name)) continue;
  if (!existsSync(col)) { console.warn('missing', col); continue; }
  const rgb = await sharp(col).resize(cs, cs).modulate({ saturation: sat }).removeAlpha().raw().toBuffer();
  if (stain) {
    // fine detail brighter than its surroundings (open pores, raised fibres) becomes darker instead
    const soft = await sharp(rgb, { raw: { width: cs, height: cs, channels: 3 } }).blur(cs / 170).raw().toBuffer();
    for (let i = 0; i < rgb.length; i += 3) {
      const l = 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2] + 1;
      const b = 0.2126 * soft[i] + 0.7152 * soft[i + 1] + 0.0722 * soft[i + 2] + 1;
      const want = Math.max(4, b - stain * (l - b) * (l > b ? 1.6 : 0.6));
      for (let c = 0; c < 3; c++) rgb[i + c] = Math.min(255, Math.round(rgb[i + c] * want / l));
    }
  }
  const occ = ao && aoK ? await sharp(ao).resize(cs, cs).greyscale().raw().toBuffer() : null;
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) sum += 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
  const k = mean / (sum / (rgb.length / 3));
  for (let i = 0, p = 0; i < rgb.length; i += 3, p++) {
    const a = occ ? 1 - aoK + aoK * occ[p] / 255 : 1;
    for (let c = 0; c < 3; c++) rgb[i + c] = Math.min(255, Math.round(rgb[i + c] * k * a));
  }
  const fc = path.join(out, `${name}_c.webp`), fn = path.join(out, `${name}_n.jpg`);
  await sharp(rgb, { raw: { width: cs, height: cs, channels: 3 } }).webp({ quality: 80, effort: 6, smartSubsample: true }).toFile(fc);
  await sharp(nrm).resize(ns, ns).removeAlpha().jpeg({ quality: 86, chromaSubsampling: '4:4:4', mozjpeg: true }).toFile(fn);
  console.log(size(fc), '|', size(fn));
}
