// Compresses a Blender/Poly Haven .glb for shipping, with SAFE glTF-Transform steps only.
//
//   node tools/compress-assets.mjs <in.glb> <out.glb> [--textures none|uastc|etc1s|mixed]
//                                  [--level medium|high] [--resize 1024] [--dry-run]
//
// Steps, each run as its own gltf-transform command (never bare `optimize`, see
// its defaults flatten/join/instance/palette/simplify/prune and would
// merge body_head/body_main/body_arms and delete empty nodes like tiller_grip):
//   1. textures (optional, needs KTX-Software 4.4.x `ktx`/`toktx` on PATH):
//        uastc  - every texture UASTC (best quality; use for normal maps)
//        etc1s  - every texture ETC1S (smallest)
//        mixed  - normal maps UASTC, everything else ETC1S (the usual choice)
//   2. meshopt geometry/animation compression (decoded in the game by MeshoptDecoder).
// Never simplifies meshes (leaf and grass cards must stay as authored).
// Sources live in assets_src/ (git-ignored); write outputs to public/models/ or public/env/.
// Not run by `npm run build` or CI: run it by hand when an asset changes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, copyFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'node_modules/@gltf-transform/cli/bin/cli.js');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const flag = (name) => args.includes(`--${name}`);
const valued = new Set(['--textures', '--level', '--resize']);
const positional = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
const [input, output] = positional;
const textures = opt('textures', 'none');
const level = opt('level', 'medium');
const resize = opt('resize', '');
const dry = flag('dry-run');

function usage(msg) {
  if (msg) console.error(`compress-assets: ${msg}`);
  console.error('usage: node tools/compress-assets.mjs <in.glb> <out.glb> [--textures none|uastc|etc1s|mixed] [--level medium|high] [--resize 1024] [--dry-run]');
  process.exit(2);
}
if (!input || !output) usage();
if (!existsSync(input)) usage(`${input} not found`);
if (!['none', 'uastc', 'etc1s', 'mixed'].includes(textures)) usage(`bad --textures ${textures}`);
if (!['medium', 'high'].includes(level)) usage(`bad --level ${level}`);
if (resize && !(Number(resize) > 0)) usage(`bad --resize ${resize}`);
if (!existsSync(CLI)) usage('@gltf-transform/cli is not installed (npm install)');

const work = mkdtempSync(path.join(tmpdir(), 'compress-assets-'));
let cur = input, n = 0;
function step(cmd, extra = []) {
  const next = path.join(work, `step${++n}.glb`);
  const argv = [CLI, cmd, cur, next, ...extra];
  console.log(`> gltf-transform ${argv.slice(1).map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
  if (!dry) {
    const r = spawnSync(process.execPath, argv, { stdio: 'inherit' });
    if (r.status !== 0) { rmSync(work, { recursive: true, force: true }); console.error(`compress-assets: ${cmd} failed`); process.exit(1); }
  }
  cur = next;
}

try {
  const size = resize ? ['--resize', String(resize)] : [];
  if (textures === 'uastc') step('uastc', [...size, '--level', '2', '--zstd', '18']);
  if (textures === 'etc1s') step('etc1s', [...size, '--quality', '128']);
  if (textures === 'mixed') {
    step('uastc', [...size, '--slots', 'normalTexture', '--level', '2', '--zstd', '18']);
    step('etc1s', [...size, '--slots', '!normalTexture', '--quality', '128']);
  }
  step('meshopt', ['--level', level]);
  if (!dry) {
    mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    copyFileSync(cur, output);
    console.log(`wrote ${output}`);
  } else console.log('(dry run: nothing written)');
} finally {
  rmSync(work, { recursive: true, force: true });
}
