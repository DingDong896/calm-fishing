// Joins the plants and the atlas made by tools/blender/groundcover.py into one small .glb:
//   node tools/groundcover-pack.mjs <work dir> public/models/ground_cover.glb [webp quality]
// The atlas is stored as WebP (colour under transparent pixels kept, it feeds the mipmaps), the
// geometry is quantized and meshopt-compressed. Meshes are never simplified here.
import { NodeIO } from '@gltf-transform/core';
import { EXTTextureWebP, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { weld, meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import path from 'node:path';

const [work, out, q = '82'] = process.argv.slice(2);
await MeshoptEncoder.ready; await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTTextureWebP, EXTMeshoptCompression, KHRMeshQuantization])
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(path.join(work, 'raw.glb'));
const webp = await sharp(path.join(work, 'atlas.png')).webp({ quality: +q, alphaQuality: 90, exact: true, effort: 6, smartSubsample: true }).toBuffer();
doc.createExtension(EXTTextureWebP).setRequired(true);
const tex = doc.createTexture('ground_cover').setImage(new Uint8Array(webp)).setMimeType('image/webp');
for (const m of doc.getRoot().listMaterials()) m.setBaseColorTexture(tex).setAlphaMode('MASK').setDoubleSided(true);
await doc.transform(weld(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(out, doc);
console.log('atlas', (webp.length / 1024).toFixed(0), 'KB');
