// One-off freeze tool: runs the OLD procedural Scenery.js, which placed
// every tree, rock, bush and prop with its seeded random generator, and writes the result to
// src/data/sceneryLayout.json at full double precision. Scenery.js now reads that file.
//
//   node tools/dumpLayout.mjs [path/to/old/Scenery.js] [--out path/to/layout.json]
//
// The current Scenery.js no longer generates a layout, so to re-run this point it at a copy from
// before the freeze, e.g.  git show 504bf23:src/world/Scenery.js > old-scenery.js
//
// How it works: it copies the source into a temporary module next to this file, adds a few hooks
// (the random generator's state before each block of shape building, and the placement lists),
// runs createScenery() on a stub scene, then removes the temporary module.
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = path.resolve(outIdx >= 0 ? args.splice(outIdx, 2)[1] : path.join(root, 'src/data/sceneryLayout.json'));
const src = path.resolve(args[0] ?? path.join(root, 'src/world/Scenery.js'));
const worldDir = path.join(root, 'src/world');

let code = readFileSync(src, 'utf8');
const patch = (find, replace) => {
  if (!code.includes(find)) {
    console.error(`dumpLayout: "${find}" not found in ${src}.\nThis tool needs the procedural Scenery.js from before the freeze (see the header of this file).`);
    process.exit(1);
  }
  code = code.replace(find, replace);
};
// relative imports -> absolute, because the copy lives in tools/
code = code.replace(/from '(\.{1,2}\/[^']+)'/g, (_, p) => `from '${pathToFileURL(path.join(worldDir, p)).href}'`);
// the same generator as rng(777), with its state readable
patch('const rand = rng(777);', 'let __s = 777; const rand = () => ((__s = (__s * 16807) % 2147483647) - 1) / 2147483646; const __states = { lighthouse: 777 };');
patch('const beam = buildLighthouse(', 'if (__s !== 777) throw new Error("rng used before the lighthouse"); const beam = buildLighthouse(');
patch('const broadVariants =', '__states.trees = __s; const broadVariants =');
patch('const blossomVariants =', '__states.blossom = __s; const blossomVariants =');
patch('const bushVariants =', '__states.bush = __s; const bushVariants =');
patch('const palmVariants =', '__states.palm = __s; const palmVariants =');
patch('// --- build the instanced meshes', `__states.props = __s;
  globalThis.__sceneryDump = { states: __states, rockSmall, rockMoss, rockBig, broadLists, pineLists, blossomLists, petals, bushLists, palmLists, drift, shells, stars, occupied };`);

const tmp = path.join(here, `.scenery-dump-${process.pid}.mjs`);
writeFileSync(tmp, code);
let mod;
try {
  mod = await import(pathToFileURL(tmp).href);
  mod.createScenery({ add() {} });
} finally {
  unlinkSync(tmp);
}
const D = globalThis.__sceneryDump;
const { TREES, PLACED, OBSTACLES } = mod;

// --- serialise (THREE.Color -> [r, g, b] in linear working space; strings stay strings)
const col = (c) => (c && c.isColor ? [c.r, c.g, c.b] : c);
const item = (it) => {
  const o = {};
  for (const [k, v] of Object.entries(it)) o[k] = k === 'color' ? col(v) : v;
  return o;
};
const lists = [['b', 'broadleaf', D.broadLists], ['p', 'pine', D.pineLists], ['c', 'blossom', D.blossomLists], ['m', 'palm', D.palmLists]];
const trees = [];
for (const [prefix, kind, byVariant] of lists) {
  let n = 0;
  byVariant.forEach((list, variant) => list.forEach((it) => {
    trees.push({ id: `${prefix}${n++}`, kind, x: it.x, y: it.y, z: it.z, s: it.s, ry: it.ry, color: col(it.color), variant });
  }));
}
// cross-check against the exported TREES
if (trees.length !== TREES.length) throw new Error('tree count mismatch');
trees.forEach((t, i) => {
  const T = TREES[i];
  if (t.id !== T.id || t.kind !== T.kind || t.x !== T.x || t.y !== T.y || t.z !== T.z || t.s !== T.s || t.ry !== T.ry) throw new Error(`tree ${i} mismatch`);
});
const lighthouseOccupy = PLACED.filter((p) => p.kind === 'lighthouse' || p.kind === 'hut').map((p) => {
  const o = OBSTACLES.find((q) => q.x === p.x && q.z === p.z);
  return { kind: p.kind, x: p.x, z: p.z, r: p.r, water: p.water, solid: o ? o.r : 0 };
});

const layout = {
  about: 'Frozen island layout (stream 0A). Written by tools/dumpLayout.mjs from the old seeded generator; read by src/world/Scenery.js. Colours are [r, g, b] in linear space or CSS strings. rngStates are the rng(777) states at which each block of shape building starts, so the meshes stay identical.',
  rngStates: D.states,
  lighthouse: { x: mod.LIGHTHOUSE.x, z: mod.LIGHTHOUSE.z, occupy: lighthouseOccupy },
  trees,
  rocks: { small: D.rockSmall.map(item), moss: D.rockMoss.map(item), big: D.rockBig.map(item) },
  bushes: D.bushLists.map((l) => l.map(item)),
  petals: D.petals.map(item),
  driftwood: D.drift.map(item),
  shells: D.shells.map(item),
  starfish: D.stars.map(item),
  placed: PLACED.map((p) => ({ ...p })),
  obstacles: OBSTACLES.map((o) => ({ ...o })),
  occupied: D.occupied.map((o) => ({ ...o })),
};

// one entry per line keeps the file readable and diffable; JSON.stringify keeps doubles exact
const fmt = (v, ind) => {
  if (Array.isArray(v) && v.length && typeof v[0] === 'object' && !Array.isArray(v[0])) {
    return `[\n${v.map((e) => ind + '  ' + JSON.stringify(e)).join(',\n')}\n${ind}]`;
  }
  if (Array.isArray(v) && v.length && Array.isArray(v[0])) return `[\n${v.map((e) => ind + '  ' + fmt(e, ind + '  ')).join(',\n')}\n${ind}]`;
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).some((x) => x && typeof x === 'object')) {
    return `{\n${Object.entries(v).map(([k, x]) => `${ind}  ${JSON.stringify(k)}: ${fmt(x, ind + '  ')}`).join(',\n')}\n${ind}}`;
  }
  return JSON.stringify(v);
};
const text = fmt(layout, '') + '\n';
if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(layout)) throw new Error('formatting changed the data');
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, text);
const by = (k) => trees.filter((t) => t.kind === k).length;
console.log(`wrote ${path.relative(root, out)}: ${trees.length} trees (b${by('broadleaf')}/p${by('pine')}/c${by('blossom')}/m${by('palm')}), ` +
  `${layout.rocks.small.length + layout.rocks.moss.length + layout.rocks.big.length} rocks, ${layout.bushes.flat().length} bushes, ` +
  `${layout.petals.length} petals, ${layout.driftwood.length} driftwood, ${layout.shells.length} shells, ${layout.starfish.length} starfish, ` +
  `${layout.placed.length} PLACED, ${layout.obstacles.length} OBSTACLES, ${layout.occupied.length} occupied`);
