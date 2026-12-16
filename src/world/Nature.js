import * as THREE from 'three';
import LAYOUT from '../data/sceneryLayout.json' with { type: 'json' };
import { heightAt, VILLAGE, COVE, REEF } from './terrain.js';
import { pathDist } from './Island.js';
import { PLOTS } from './Village.js';
import { HOUSE } from './houseSpot.js';
import { LAYERS, noiseTexture } from './terrainMaterial.js';
import { addWind, updateWind } from './wind.js';
import { Quality } from '../render/Quality.js';
import { loadGLTF } from '../core/loadModel.js';
import { PINE_ISLE, PINE_CLEARING, pineHeightAt, pineLayout, pinePathDist, onJetty, rng as pineRng } from './pineIsle.js';

/**
 * The island's living details:
 *  - the meadow: curved grass blades in small clumps, sorted into tiles that thin out with distance;
 *    longer beach grass along the sand and reeds in the cove use the same blades
 *  - wild flowers, ferns, clover and seeding grass (public/models/ground_cover.glb)
 *  - seagulls circling the coast, butterflies around the village
 *  - on Pine Isle: tufts in the clearings, sedges among the shore pebbles, ferns under the pines
 *
 * createNature(scene) -> { update(dt, t, cameraPos?, playerPos?), hideUnder(covered), setDensity(0..1), ready }
 *
 * The `plants` setting (setDensity) picks the share of plants that is drawn; the `foliage` setting
 * picks how far they reach and how finely the blades are cut.
 */
let seed = 4242;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const { clamp, smoothstep, lerp } = THREE.MathUtils;

/**
 * Per foliage setting. fade: metres where the grass ends, full: metres with every blade, share: part
 * of the planted clumps used at full density, lod: metres where blades get simpler, flora: reach of
 * the flowers and ferns.
 */
const LEVELS = {
  low:    { fade: 26, full: 3,   share: 0.60, lod: [0, 7],   flora: 20 },
  medium: { fade: 32, full: 4,    share: 0.70, lod: [3, 9],   flora: 24 },
  high:   { fade: 58, full: 7,   share: 0.75, lod: [7, 20],  flora: 45 },
  ultra:  { fade: 80, full: 11,  share: 1.00, lod: [12, 32], flora: 65 },
};
const THIN = 1.3;  // how quickly the grass thins out past `full` (JavaScript and shader share it)

// ------------------------------------------------------------------------------------- where plants grow
const CLEAR = LAYOUT.placed.filter((p) => ['cliff', 'boulder', 'rock', 'lighthouse', 'hut', 'palm', 'tree', 'pine', 'blossom'].includes(p.kind))
  .map((p) => ({ x: p.x, z: p.z, r: /tree|pine|blossom|palm/.test(p.kind) ? 0.28 : p.r * 0.82 }));
const CANOPY = LAYOUT.trees.filter((t) => t.kind !== 'palm').map((t) => ({ x: t.x, z: t.z, r: 3.4 * t.s }));

/**
 * Places plants never grow, at any height: garden plots, stalls, the cottage, rocks and trunks.
 * worn (0.6..1) shrinks the trodden circles around the stalls; varying it gives them a ragged edge.
 */
function isFree(x, z, clear = CLEAR, worn = 1) {
  for (const p of PLOTS) if (Math.abs(x - p.x) < 1.5 && Math.abs(z - p.z) < 1.5) return false;
  if (Math.hypot(x - (VILLAGE.x + 4.2), z - (VILLAGE.z + 4.2)) < 2.6 * worn) return false; // market
  if (Math.hypot(x - (VILLAGE.x - 4.6), z - (VILLAGE.z + 3.6)) < 2.4 * worn) return false; // kitchen
  if (Math.abs(x - HOUSE.x) < HOUSE.w / 2 + 0.35 && Math.abs(z - HOUSE.z) < HOUSE.d / 2 + 0.35) return false; // cottage
  for (const c of clear) { const dx = x - c.x, dz = z - c.z; if (dx * dx + dz * dz < c.r * c.r) return false; }
  return true;
}

/** 0 in the open, 1 right under a tree (palms give no real shade). */
function shadeAt(x, z, trees = CANOPY) {
  let s = 0;
  for (const c of trees) s += Math.max(0, 1 - Math.hypot(x - c.x, z - c.z) / c.r);
  return Math.min(1, s * 1.3);
}

/** 1 on the mown grass of the village and the cottage garden, 0 in the meadows. */
function lawnAt(x, z) {
  const v = Math.hypot(x - VILLAGE.x, z - VILLAGE.z) - VILLAGE.r;
  const h = Math.max(Math.abs(x - HOUSE.x) - HOUSE.w / 2, Math.abs(z - HOUSE.z) - HOUSE.d / 2) - 3.5;
  return 1 - smoothstep(Math.min(v, h), -1.2, 1.2);
}

/** Bilinear lookup in the tiling noise the ground is painted with, so grass and ground agree. */
let noisePx = null, noiseSize = 0;
function noise(u, v, c) {
  if (!noisePx) { const im = noiseTexture().image; noisePx = im.data; noiseSize = im.width; }
  const S = noiseSize, fx = u * S - 0.5, fy = v * S - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  const at = (x, y) => noisePx[((((y % S) + S) % S) * S + (((x % S) + S) % S)) * 4 + c];
  return lerp(lerp(at(x0, y0), at(x0 + 1, y0), tx), lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), tx), ty) / 255;
}

const layerColor = (name, fallback) => LAYERS.find((l) => l.name === name)?.color ?? fallback;
const LUSH = layerColor('grass', [0.085, 0.112, 0.036]), TURF = layerColor('turf', [0.115, 0.118, 0.042]);
const SOIL = layerColor('forest', [0.095, 0.068, 0.043]), SAND = layerColor('sand', [0.5, 0.415, 0.3]);

/** What the ground looks like here (same recipe as the ground material, without the fine detail). */
const _g = { r: 0, g: 0, b: 0, dry: 0, edge: 0, big: 0, mid: 0 };
const DRY_TINT = [0.28, 0.08, -0.2], RGB = ['r', 'g', 'b'];
function groundAt(x, z, shade) {
  const bu = x * 0.0061, bv = z * 0.0061, mu = x * 0.043 + 0.37, mv = z * 0.043 + 0.37;
  const midR = noise(mu, mv, 0), bigR = noise(bu, bv, 0);
  const lush = smoothstep(noise(bu, bv, 1) * 0.6 + noise(mu, mv, 1) * 0.4, 0.35, 0.65);
  const dry = smoothstep(noise(bu, bv, 2) * 0.6 + noise(mu, mv, 2) * 0.4, 0.5, 0.85);
  const macro = 1 + ((bigR - 0.5) * 0.5 + (midR - 0.5) * 0.35 + (noise(bu, bv, 3) - 0.5) * 0.2) * 0.75;
  const soil = smoothstep(shade, 0.35, 0.8), dim = macro * (1 - 0.3 * shade);
  for (let i = 0; i < 3; i++) {
    const green = lerp(TURF[i], LUSH[i], lush) * (1 + dry * DRY_TINT[i]);
    _g[RGB[i]] = lerp(green, SOIL[i], soil) * dim;
  }
  _g.dry = dry * 0.7 + (1 - lush) * 0.3; _g.big = bigR; _g.mid = midR;
  _g.edge = (midR - 0.5) * 0.9 + (noise(x * 0.23 + 0.71, z * 0.23 + 0.71, 1) - 0.5) * 0.5;
  return _g;
}

// ------------------------------------------------------------------------------------- grass
const TILE = 6, HALF = 66, PER_M2 = 48, BLADES = 18;

/**
 * One clump: BLADES curved blades cut into `segs` pieces. The shader builds the blades;
 * position = (side -1..1, height 0..1, 0), aBlade = (foot x, foot z, heading, height),
 * aBlade2 = (lean, width, random).
 */
function clumpGeometry(segs) {
  const r = seeded(99), pos = [], a = [], b = [], idx = [];
  for (let i = 0; i < BLADES; i++) {
    const ang = i * 2.39996, rad = Math.pow((i + 0.5) / BLADES, 0.8); // sunflower spread, thicker in the middle of the tuft
    const blade = [Math.cos(ang) * rad, Math.sin(ang) * rad, ang + (r() - 0.5) * 2.4, (1.1 - 0.3 * rad) * (0.5 + 0.6 * r())];
    const blade2 = [0.2 + 0.55 * rad + r() * r() * 0.6, 0.75 + r() * 0.5, r()];
    const base = pos.length / 3;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      for (const side of s === segs ? [0] : [-1, 1]) { pos.push(side, t, 0); a.push(...blade); b.push(...blade2); }
      if (s < segs - 1) { const k = base + s * 2; idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); }
    }
    const k = base + (segs - 1) * 2;
    idx.push(k, k + 1, k + 2);
  }
  return {
    position: new THREE.Float32BufferAttribute(pos, 3),
    aBlade: new THREE.Float32BufferAttribute(a, 4),
    aBlade2: new THREE.Float32BufferAttribute(b, 3),
    index: new THREE.Uint16BufferAttribute(idx, 1),
  };
}
function seeded(s) { return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

const grassUniforms = {
  uShare: { value: 0.5 },                         // part of the clumps in use
  uFull: { value: 6 }, uFade: { value: 35 },
  uPlayer: { value: new THREE.Vector4(0, -1000, 0, 0.75) }, // feet (x, y, z) and the radius they push aside
};

const GRASS_VERTEX = /* glsl */`
attribute vec4 aBlade;   // foot x, foot z, heading, height
attribute vec3 aBlade2;  // lean, width, random
attribute vec4 aRoot;    // clump position inside its tile, heading
attribute vec4 aLook;    // height (m), radius (m), blade half width (m), rank 0..1
attribute vec4 aTint;    // ground colour under the clump (square root), dryness
uniform float uShare; uniform float uFull; uniform float uFade;
uniform vec4 uPlayer;
varying vec3 vBladeN; varying vec3 vBladeS; varying vec3 vUpN;
varying vec3 vTint; varying vec4 vBlade; // side, height along the blade, distance blend, thin growth on bare soil
`;

const GRASS_BUILD = /* glsl */`
  float cs = cos(aRoot.w), sn = sin(aRoot.w);
  vec3 foot = (modelMatrix * vec4(aRoot.xyz, 1.0)).xyz;
  foot.xz += mat2(cs, sn, -sn, cs) * aBlade.xy * aLook.y;
  float dist = distance(cameraPosition, foot);
  float keep = uShare * min(1.0, pow(uFull / max(dist, 0.01), ${THIN.toFixed(2)}));
  // clumps near the cut-off shrink away instead of popping, and so does the far border
  float shown = smoothstep(0.0, 0.22, 1.0 - aLook.w / max(keep, 1e-4));
  shown *= 1.0 - smoothstep(0.72, 1.0, dist / uFade + (aBlade2.z - 0.5) * 0.2);
  float rnd = fract(aBlade2.z + aLook.w * 37.0);
  float H = aLook.x * aBlade.w * (0.8 + 0.4 * rnd) * shown;
  float far = smoothstep(uFade * 0.18, uFade * 0.75, dist);
  // fewer blades further out: widen them to keep the ground covered, and never thinner than a hair on screen
  float W = max(aLook.z * aBlade2.y * (0.45 + 0.6 * aBlade.w) * (1.0 + 0.9 * far) / sqrt(max(uShare, 0.2) + 0.15), dist * 0.00042);
  W *= step(0.004, H);

  float heading = aBlade.z + aRoot.w;
  vec3 D = vec3(cos(heading), 0.0, sin(heading)), S = vec3(-D.z, 0.0, D.x);
  vec3 L = D * aBlade2.x * H;
  vec3 wind = windSway(foot, H * 0.62 + 1e-4, rnd);
  L.xz += wind.xz;
  // feet press the grass down and outwards
  vec2 away = foot.xz - uPlayer.xz; float ad = length(away);
  float press = (1.0 - smoothstep(0.25, 1.0, ad / uPlayer.w)) * (1.0 - smoothstep(0.6, 1.4, abs(foot.y - uPlayer.y)));
  L.xz += away / max(ad, 0.05) * press * H * 0.9;
  float lean = length(L), maxLean = H * 0.92;
  L *= min(1.0, maxLean / max(lean, 1e-4)); lean = min(lean, maxLean);
  H *= 1.0 - 0.45 * press;

  float t = position.y, drop = lean * lean / max(H, 1e-3) * 0.55;
  vec3 P = foot + L * t * t + vec3(0.0, H * t - drop * t * t - 0.025, 0.0);
  vec3 T = normalize(2.0 * t * L + vec3(0.0, H - 2.0 * drop * t + 1e-4, 0.0));
  float taper = (1.0 - t * sqrt(t) * 0.8) * (0.5 + 0.5 * smoothstep(0.0, 0.3, t));
  P += S * position.x * W * taper;
  // blades seen exactly edge-on would vanish: turn them a little towards the eye
  vec3 toEye = cross(normalize(cameraPosition - P), T);
  P += toEye * position.x * W * taper * 0.35 * (dot(toEye, S) < 0.0 ? -1.0 : 1.0);

  vBladeN = (viewMatrix * vec4(normalize(cross(S, T)), 0.0)).xyz;
  vBladeS = (viewMatrix * vec4(S, 0.0)).xyz;
  vUpN = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;

  vec3 groundCol = aTint.rgb * aTint.rgb;
  float dry = aTint.a, gust = windGust(foot.xz);
  vec3 fresh = mix(vec3(0.105, 0.165, 0.030), vec3(0.160, 0.195, 0.048), rnd);
  vec3 straw = mix(vec3(0.270, 0.225, 0.095), vec3(0.340, 0.290, 0.150), rnd);
  float strawness = smoothstep(0.62, 1.0, fract(aBlade2.z * 7.3 + aLook.w * 91.0) * 0.72 + dry * 0.42);
  vec3 col = mix(fresh, straw, strawness * 0.85);
  // follow the light and dark patches of the ground below, then melt into it with distance
  float patchLum = dot(groundCol, vec3(0.3, 0.6, 0.1)) / 0.1;
  col *= mix(1.0, clamp(patchLum, 0.4, 1.7), 0.6);
  col = mix(mix(col, groundCol, 0.45) * 0.85, col * 1.18, smoothstep(0.0, 0.7, t)); // roots fade into the ground
  col = mix(col, groundCol * 1.25, far * 0.7);
  vTint = col * (1.0 + gust * 0.22 * t);
  vBlade = vec4(position.x, t, far, smoothstep(0.0, 0.012, groundCol.r - groundCol.g));

  vec3 objectNormal = vec3(0.0, 1.0, 0.0);
`;

/**
 * Lambert light plus sunshine glowing through thin leaves and a faint waxy shine. It wraps the
 * material's own light function, so it works with any number of lights and their shadows.
 * main() fills in leafNormal (view space), leafThrough (colour of the glow) and leafShine.
 */
const LEAF_LIGHT = /* glsl */`
#include <lights_lambert_pars_fragment>
vec3 leafNormal, leafThrough; float leafShine;
void RE_Direct_Leaf(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight) {
  RE_Direct_Lambert(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  float shine = pow(saturate(dot(leafNormal, normalize(directLight.direction + geometryViewDir))), 22.0) * leafShine;
  reflectedLight.directDiffuse += directLight.color * (leafThrough * (RECIPROCAL_PI * saturate(-dot(leafNormal, directLight.direction))) + shine);
}
#undef RE_Direct
#define RE_Direct RE_Direct_Leaf
`;

function grassMaterial() {
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.name = 'grass';
  mat.onBeforeCompile = (shader) => {
    addWind(shader);
    Object.assign(shader.uniforms, grassUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', `${GRASS_VERTEX}\nvoid main() {`)
      .replace('#include <beginnormal_vertex>', GRASS_BUILD)
      .replace('#include <begin_vertex>', 'vec3 transformed = P - modelMatrix[3].xyz;'); // tiles are only moved, never turned
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vBladeN; varying vec3 vBladeS; varying vec3 vUpN; varying vec3 vTint; varying vec4 vBlade;`)
      .replace('#include <color_fragment>', `
        float rib = 1.0 - 0.16 * smoothstep(0.35, 0.0, abs(vBlade.x)) * (1.0 - vBlade.z); // darker middle vein
        diffuseColor.rgb = vTint * rib;`)
      .replace('#include <normal_fragment_begin>', `
        float faceDirection = 1.0;
        vec3 leafN = normalize(normalize(vBladeN) + vBladeS * vBlade.x * 0.45);
        if (dot(leafN, vViewPosition) < 0.0) leafN = -leafN;
        // a meadow is lit like the ground it covers; single blades only show their own shape close by
        vec3 normal = normalize(mix(leafN, normalize(vUpN), 0.42 + 0.5 * vBlade.z));
        vec3 nonPerturbedNormal = normal;`)
      .replace('#include <lights_lambert_pars_fragment>', LEAF_LIGHT)
      .replace('#include <lights_fragment_begin>', `
        leafNormal = leafN;
        leafThrough = vTint * vec3(1.55, 1.45, 0.55) * (0.25 + 0.75 * vBlade.y);
        leafShine = 0.035 * vBlade.y * (1.0 - vBlade.z * 0.8);
        #include <lights_fragment_begin>`)
      .replace('#include <aomap_fragment>', `
        float deep = smoothstep(0.0, 0.7, vBlade.y);               // little light reaches the roots
        float occl = mix(mix(mix(0.5, 0.7, vBlade.z), 0.9, vBlade.w), 1.0, deep);
        reflectedLight.directDiffuse *= mix(occl, 1.0, 0.25);
        reflectedLight.indirectDiffuse *= occl;`);
  };
  return mat;
}

/** The slow-changing part of planting, sampled every half metre: [shade, path distance, lawn, r, g, b, dry, edge, big, mid, height]. */
const GRID = 12, FIELDS = 11, grid = new Float32Array((GRID + 1) * (GRID + 1) * FIELDS), at = new Float32Array(FIELDS);
function fillGrid(tx, tz, trees) {
  for (let j = 0, o = 0; j <= GRID; j++) for (let i = 0; i <= GRID; i++, o += FIELDS) {
    const x = tx + (i / GRID) * TILE, z = tz + (j / GRID) * TILE, shade = shadeAt(x, z, trees), g = groundAt(x, z, shade);
    grid[o] = shade; grid[o + 1] = pathDist(x, z); grid[o + 2] = lawnAt(x, z);
    grid[o + 3] = g.r; grid[o + 4] = g.g; grid[o + 5] = g.b; grid[o + 6] = g.dry; grid[o + 7] = g.edge; grid[o + 8] = g.big; grid[o + 9] = g.mid; grid[o + 10] = heightAt(x, z);
  }
}
function readGrid(u, v) { // u, v: 0..1 inside the tile
  const i = Math.min(GRID - 1, Math.floor(u * GRID)), j = Math.min(GRID - 1, Math.floor(v * GRID)), a = u * GRID - i, b = v * GRID - j;
  const p = (j * (GRID + 1) + i) * FIELDS, q = p + (GRID + 1) * FIELDS;
  for (let k = 0; k < FIELDS; k++) at[k] = (grid[p + k] * (1 - a) + grid[p + FIELDS + k] * a) * (1 - b) + (grid[q + k] * (1 - a) + grid[q + FIELDS + k] * a) * b;
}

/** Plant every clump, tile by tile. Clumps of a tile are in random order, so any first part looks even. */
function plantGrass() {
  const tiles = [], tries = TILE * TILE * PER_M2, v = new Float32Array(tries * 12);
  for (let tz = -HALF; tz < HALF; tz += TILE) for (let tx = -HALF; tx < HALF; tx += TILE) {
    const cx = tx + TILE / 2, cz = tz + TILE / 2;
    const near = (c, pad) => Math.abs(c.x - cx) < TILE / 2 + pad && Math.abs(c.z - cz) < TILE / 2 + pad;
    const clear = CLEAR.filter((c) => near(c, c.r)), trees = CANOPY.filter((c) => near(c, c.r));
    let top = -Infinity;
    for (const ox of [0, 0.5, 1]) for (const oz of [0, 0.5, 1]) top = Math.max(top, heightAt(tx + ox * TILE, tz + oz * TILE));
    if (top < -0.6) continue; // open sea
    fillGrid(tx, tz, trees);
    let lo = Infinity, hi = -Infinity, n = 0;
    for (let i = 0; i < tries; i++) {
      const u = rand(), w = rand(), x = tx + u * TILE, z = tz + w * TILE, pick = rand(), size = rand();
      readGrid(u, w);
      const h = at[10], coveD = Math.hypot(x - COVE.x, z - COVE.z);
      if (h < -0.35 || h > 7 || (h < 0.95 && coveD > COVE.r + 6)) continue;
      if (!isFree(x, z, clear, 1 - 0.4 * size * size)) continue;
      const shade = at[0], pd = at[1], lawn = at[2], meadow = smoothstep(h + at[7] * 0.75, 1.5, 2.1);
      let tall, spread = 0.26, wide = 0.0042, dry = at[6], r = at[3], gr = at[4], b = at[5];
      if (pick < meadow * smoothstep(pd, 0.7, 1.2) * lerp(1, 0.62, smoothstep(shade, 0.4, 1))) {
        // knee-high drifts next to short, grazed patches
        const lush = smoothstep(at[9] * 0.65 + at[8] * 0.35, 0.3, 0.72);
        tall = lerp(0.32, 0.62, lush) * (0.65 + 0.7 * size) * lerp(1, 0.85, shade);
        tall = lerp(tall, 0.13 + 0.09 * size, lawn) * lerp(0.5, 1, smoothstep(pd, 0.9, 1.9)) * lerp(0.5, 1, meadow);
        wide = lerp(0.0032, 0.0056, tall / 0.6) * lerp(1, 1.35, lawn) * lerp(1, 0.72, shade);
      } else if (h < 0.32 && coveD < COVE.r + 5 && x < COVE.x + 9 && noise(x * 0.05, z * 0.05, 0) > 0.52 && pick < 0.55 * smoothstep(h, -0.35, -0.1)) {
        tall = 0.8 + size * 0.75; spread = 0.2; wide = 0.0065; dry *= 0.5;                       // reeds
        r = 0.07; gr = 0.085; b = 0.035;
      } else if (h > 0.95 && h < 1.95 && pd > 1.6 && pick < 0.34 * smoothstep(noise(x * 0.12, z * 0.12, 2) + size * 0.12, 0.56, 0.74)) {
        tall = 0.28 + size * 0.34; spread = 0.17; wide = 0.0036; dry = 0.75 + 0.25 * size;       // beach grass
        r = SAND[0] * 0.4; gr = SAND[1] * 0.4; b = SAND[2] * 0.3;
      } else continue;
      if (h < lo) lo = h; if (h > hi) hi = h;
      const o = n++ * 12;
      v[o] = x - cx; v[o + 1] = h; v[o + 2] = z - cz; v[o + 3] = rand() * 6.2832;
      v[o + 4] = tall; v[o + 5] = spread; v[o + 6] = wide;
      v[o + 8] = r; v[o + 9] = gr; v[o + 10] = b; v[o + 11] = dry;
    }
    if (n) tiles.push(packTile(cx, cz, v, n, lo, hi));
  }
  return tiles;
}

/** A tile's clumps, from rows of 12 numbers in v: x, h, z (x and z from the tile centre), heading, tall, spread, wide, -, r, g, b, dry. */
function packTile(cx, cz, v, n, lo, hi) {
  const root = new Float32Array(n * 4), look = new Float32Array(n * 4), tint = new Uint8Array(n * 4), heights = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 12, j = i * 4;
    for (let k = 0; k < 4; k++) root[j + k] = v[o + k];
    for (let k = 0; k < 3; k++) look[j + k] = v[o + 4 + k];
    look[j + 3] = (i + 0.5) / n;
    for (let k = 0; k < 3; k++) tint[j + k] = 255 * Math.sqrt(clamp(v[o + 8 + k], 0, 1));
    tint[j + 3] = 255 * clamp(v[o + 11], 0, 1);
    heights[i] = look[j];
  }
  return {
    x: cx, z: cz, n, lo, hi, heights,
    root: new THREE.InstancedBufferAttribute(root, 4),
    look: new THREE.InstancedBufferAttribute(look, 4),
    tint: new THREE.InstancedBufferAttribute(tint, 4, true),
    sphere: new THREE.Sphere(new THREE.Vector3(0, (lo + hi) / 2 + 0.3, 0), Math.hypot(TILE * 0.72, (hi - lo) / 2 + 0.9)),
  };
}

// ------------------------------------------------------------------------------------- Pine Isle
const MOSS = layerColor('moss', [0.06, 0.078, 0.032]);
/** 0 in the open, 1 under the pines of Pine Isle. */
function pineShade(x, z, canopy) {
  let s = 0;
  for (const c of canopy) s += Math.max(0, 1 - Math.hypot(x - c.x, z - c.z) / c.r);
  return Math.min(1, s * 1.2);
}
/** Rocks and trunks of Pine Isle near a tile, as circles nothing grows in. */
function pineClear(cx, cz, pad) {
  const L = pineLayout(), near = (c) => Math.abs(c.x - cx) < pad && Math.abs(c.z - cz) < pad;
  return [...L.obstacles.filter(near).map((o) => ({ x: o.x, z: o.z, r: o.r + 0.1 })),
    ...L.rocks.filter(near).map((r) => ({ x: r.x, z: r.z, r: Math.max(r.sx, r.sz) * 0.75 }))];
}

/** [height, shade, path distance] every half metre over a tile of Pine Isle. */
const pineGrid = new Float32Array((GRID + 1) * (GRID + 1) * 3);
function readPine(u, v, out) {
  const i = Math.min(GRID - 1, Math.floor(u * GRID)), j = Math.min(GRID - 1, Math.floor(v * GRID)), a = u * GRID - i, b = v * GRID - j;
  const p = (j * (GRID + 1) + i) * 3, q = p + (GRID + 1) * 3;
  for (let k = 0; k < 3; k++) out[k] = (pineGrid[p + k] * (1 - a) + pineGrid[p + 3 + k] * a) * (1 - b) + (pineGrid[q + k] * (1 - a) + pineGrid[q + 3 + k] * a) * b;
  // slope across the cell
  const h00 = pineGrid[p], h10 = pineGrid[p + 3], h01 = pineGrid[q], h11 = pineGrid[q + 3];
  out[3] = Math.hypot((h10 - h00 + h11 - h01) * 0.5, (h01 - h00 + h11 - h10) * 0.5) / (TILE / GRID);
}

/** Grass on Pine Isle: its own random numbers, so the home island's meadow stays exactly as it was. */
function plantPineGrass() {
  const r = pineRng(8086), tiles = [], tries = TILE * TILE * 26, v = new Float32Array(tries * 12), at4 = new Float32Array(4);
  const canopy = pineLayout().canopy, H = 54;
  for (let tz = PINE_ISLE.z - H; tz < PINE_ISLE.z + H; tz += TILE) for (let tx = PINE_ISLE.x - H; tx < PINE_ISLE.x + H; tx += TILE) {
    const cx = tx + TILE / 2, cz = tz + TILE / 2;
    let top = -Infinity;
    for (const ox of [0, 0.5, 1]) for (const oz of [0, 0.5, 1]) top = Math.max(top, pineHeightAt(tx + ox * TILE, tz + oz * TILE));
    if (top < 0.1) continue;
    const trees = canopy.filter((c) => Math.abs(c.x - cx) < TILE / 2 + c.r && Math.abs(c.z - cz) < TILE / 2 + c.r);
    const clear = pineClear(cx, cz, TILE / 2 + 3);
    for (let j = 0, o = 0; j <= GRID; j++) for (let i = 0; i <= GRID; i++, o += 3) {
      const x = tx + (i / GRID) * TILE, z = tz + (j / GRID) * TILE;
      pineGrid[o] = pineHeightAt(x, z); pineGrid[o + 1] = pineShade(x, z, trees); pineGrid[o + 2] = pinePathDist(x, z);
    }
    let lo = Infinity, hi = -Infinity, n = 0;
    for (let i = 0; i < tries; i++) {
      const u = r(), w = r(), x = tx + u * TILE, z = tz + w * TILE, pick = r(), size = r();
      readPine(u, w, at4);
      const h = at4[0], shade = at4[1], pd = at4[2], slope = at4[3];
      if (h < 0.12 || slope > 0.8 || pd < 0.6 || onJetty(x, z)) continue;
      if (!isFree(x, z, clear, 1 - 0.3 * size)) continue;
      if (Math.hypot(x - PINE_CLEARING.x, z - PINE_CLEARING.z) < PINE_CLEARING.r * 0.6 && pick < 0.6) continue;
      const patchy = noise(x * 0.031 + 0.2, z * 0.031 + 0.6, 1) * 0.7 + noise(x * 0.11, z * 0.11, 2) * 0.3;
      let tall, spread = 0.24, wide = 0.0040, dry = 0.25 + 0.3 * noise(x * 0.05, z * 0.05, 2);
      const base = shade > 0.3 ? SOIL : MOSS, dim = 0.85 + 0.3 * size;
      let rr = base[0] * dim, gg = base[1] * dim, bb = base[2] * dim;
      if (h < 1.3 && pick < 0.22 * smoothstep(patchy, 0.35, 0.6)) {
        tall = 0.35 + size * 0.4; spread = 0.17; wide = 0.0045; dry = 0.55 + 0.3 * size;          // sedges between the pebbles
        rr = 0.12; gg = 0.12; bb = 0.08;
      } else if (h >= 0.9 && pick < (1 - shade) * 0.8 * smoothstep(patchy, 0.3, 0.62) * smoothstep(pd, 0.6, 1.6) * (1 - smoothstep(slope, 0.45, 0.8))) {
        tall = lerp(0.22, 0.52, smoothstep(patchy, 0.4, 0.8)) * (0.7 + 0.6 * size);              // clearings
      } else if (h >= 0.9 && pick < 0.10 * (1 - smoothstep(slope, 0.4, 0.8))) {
        tall = 0.14 + size * 0.16; wide = 0.0034; dry = 0.45;                                      // a few thin tufts under the trees
      } else continue;
      if (h < lo) lo = h; if (h > hi) hi = h;
      const o = n++ * 12;
      v[o] = x - cx; v[o + 1] = h; v[o + 2] = z - cz; v[o + 3] = r() * 6.2832;
      v[o + 4] = tall; v[o + 5] = spread; v[o + 6] = wide;
      v[o + 8] = rr; v[o + 9] = gg; v[o + 10] = bb; v[o + 11] = dry;
    }
    if (n) tiles.push(packTile(cx, cz, v, n, lo, hi));
  }
  return tiles;
}

function makeGrass() {
  const group = new THREE.Group(); group.name = 'grass';
  const mat = grassMaterial();
  const clumps = [5, 2, 1].map(clumpGeometry);
  const tiles = [...plantGrass(), ...plantPineGrass()];
  for (const T of tiles) {
    T.geos = clumps.map((c) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setIndex(c.index);
      for (const k of ['position', 'aBlade', 'aBlade2']) g.setAttribute(k, c[k]);
      g.setAttribute('aRoot', T.root); g.setAttribute('aLook', T.look); g.setAttribute('aTint', T.tint);
      g.instanceCount = T.n; g.boundingSphere = T.sphere;
      return g;
    });
    const m = T.mesh = new THREE.Mesh(T.geos[0], mat);
    m.name = 'grass tile';
    m.position.set(T.x, 0, T.z);
    m.receiveShadow = true;
    group.add(m);
  }

  let level = LEVELS.medium;
  return {
    group,
    setLevel(l) { level = l; grassUniforms.uFull.value = l.full; grassUniforms.uFade.value = l.fade; },
    /** Show, thin out and simplify the tiles for this eye position. */
    update(eye) {
      const share = grassUniforms.uShare.value;
      for (const T of tiles) {
        const dx = Math.max(0, Math.abs(eye.x - T.x) - TILE / 2 - 0.4), dz = Math.max(0, Math.abs(eye.z - T.z) - TILE / 2 - 0.4);
        const dy = Math.max(0, eye.y - T.hi - 0.8, T.lo - eye.y);
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        T.mesh.visible = d < level.fade * 1.1;
        if (!T.mesh.visible) continue;
        const g = T.geos[d < level.lod[0] ? 0 : d < level.lod[1] ? 1 : 2];
        g.instanceCount = Math.ceil(T.n * share * Math.min(1, Math.pow(level.full / Math.max(d, 0.01), THIN)));
        T.mesh.geometry = g;
      }
    },
    hideUnder(covered) {
      for (const T of tiles) {
        const a = T.look.array, p = T.root.array;
        let changed = false;
        for (let i = 0; i < T.n; i++) {
          const h = covered(T.x + p[i * 4], T.z + p[i * 4 + 2]) ? 0 : T.heights[i];
          if (a[i * 4] !== h) { a[i * 4] = h; changed = true; }
        }
        if (changed) T.look.needsUpdate = true;
      }
    },
  };
}

// ------------------------------------------------------------------------------------- flowers and ferns
/** meshes: names in ground_cover.glb; sway = lean at 1 m height in a full gust; reach = part of the view distance;
 *  tint = brightens dark leaves. */
const FLORA = {
  fern:      { meshes: ['fern_a', 'fern_b', 'fern_c'], sway: 0.10, reach: 1.15, tint: [1.45, 1.12, 1.7] },
  yellow:    { meshes: ['yellow_a', 'yellow_b'], sway: 0.35, reach: 0.8 },
  orange:    { meshes: ['orange_a', 'orange_b'], sway: 0.3, reach: 0.8 },
  dandelion: { meshes: ['dandelion_a', 'dandelion_b'], sway: 0.35, reach: 0.8 },
  pink:      { meshes: ['pink_a', 'pink_b'], sway: 0.35, reach: 0.9 },
  clover:    { meshes: ['clover_a', 'clover_b', 'clover_c'], sway: 0.2, reach: 0.5 },
  weed:      { meshes: ['weed_a', 'weed_b'], sway: 0.15, reach: 0.6 },
  herb:      { meshes: ['herb_a', 'herb_b'], sway: 0.35, reach: 1 },
  broad:     { meshes: ['broad_a'], sway: 0.15, reach: 1.1, tint: [2.3, 1.9, 2.2] },
  seed:      { meshes: ['seed_a', 'seed_b', 'seed_c'], sway: 0.5, reach: 0.9 },
};

/** Decide where everything grows: { meshName: [{ x, y, z, ry, s, tone, hidden }] }. */
function plantFlora() {
  const out = {};
  const put = (kind, x, z, s) => {
    const names = FLORA[kind].meshes, name = names[Math.floor(rand() * names.length) % names.length];
    (out[name] ??= []).push({ x, y: heightAt(x, z) - 0.02, z, ry: rand() * 6.2832, s: s * (0.8 + rand() * 0.45), tone: 0.8 + rand() * 0.35, hidden: false });
  };
  const ok = (x, z) => { const h = heightAt(x, z); return h > 1.8 && h < 7 && pathDist(x, z) > 1.5 && isFree(x, z); };
  const spot = () => (rand() - 0.5) * 116;
  const drifts = (kind, patches, per, radius, want, s = 1) => {
    for (let i = 0, guard = 0; i < patches && guard < patches * 60; guard++) {
      const cx = spot(), cz = spot();
      if (!ok(cx, cz) || !want(shadeAt(cx, cz), lawnAt(cx, cz))) continue;
      i++;
      for (let k = 0; k < per; k++) {
        const a = rand() * 6.2832, r = Math.sqrt(rand()) * radius * (0.6 + rand() * 0.7), x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        if (ok(x, z)) put(kind, x, z, s);
      }
    }
  };
  const open = (shade, lawn) => shade < 0.4 && lawn < 0.5, anyOpen = (shade) => shade < 0.4;
  const wooded = (shade, lawn) => shade > 0.18 && lawn < 0.2;
  drifts('yellow', 26, 22, 2.4, open, 1.45);
  drifts('dandelion', 26, 11, 2.2, anyOpen, 1.15);
  drifts('orange', 14, 13, 1.7, open, 1.6);
  drifts('pink', 24, 14, 1.6, open, 1.55);
  drifts('clover', 44, 14, 0.9, anyOpen, 1.1);
  drifts('weed', 60, 4, 1.2, () => true);
  drifts('herb', 26, 7, 1.5, (shade, lawn) => shade < 0.6 && lawn < 0.2, 1.4);
  drifts('seed', 70, 16, 2.2, open, 1.4);
  drifts('fern', 80, 4, 1.7, wooded, 1.15);
  drifts('broad', 12, 3, 1.0, wooded, 0.9);
  for (const list of Object.values(out)) for (let i = list.length - 1; i > 0; i--) { // any share looks even
    const j = Math.floor(rand() * (i + 1)) % (i + 1); [list[i], list[j]] = [list[j], list[i]];
  }
  return out;
}

/** Ferns and a few herbs on Pine Isle, with their own random numbers (the home island's stay as they were). */
function plantPineFlora() {
  const r = pineRng(6060), out = {}, L = pineLayout(), C = PINE_ISLE;
  const put = (kind, x, z, s) => {
    const names = FLORA[kind].meshes, name = names[Math.floor(r() * names.length) % names.length];
    (out[name] ??= []).push({ x, y: pineHeightAt(x, z) - 0.02, z, ry: r() * 6.2832, s: s * (0.8 + r() * 0.45), tone: 0.75 + r() * 0.3, hidden: false });
  };
  const blocked = (x, z) => {
    for (const o of L.obstacles) if ((o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + 0.3) ** 2) return true;
    for (const k of L.rocks) { const rr = Math.max(k.sx, k.sz) * 0.8; if ((k.x - x) ** 2 + (k.z - z) ** 2 < rr * rr) return true; }
    return false;
  };
  const ok = (x, z) => {
    const h = pineHeightAt(x, z);
    if (h < 0.9 || h > 20 || pinePathDist(x, z) < 1.2 || onJetty(x, z)) return false;
    const sl = Math.hypot(pineHeightAt(x + 0.5, z) - h, pineHeightAt(x, z + 0.5) - h) / 0.5;
    return sl < 0.9 && !blocked(x, z);
  };
  const drifts = (kind, patches, per, radius, want, s = 1) => {
    for (let i = 0, guard = 0; i < patches && guard < patches * 60; guard++) {
      const a = r() * 6.2832, d = Math.sqrt(r()) * 50, cx = C.x + Math.cos(a) * d, cz = C.z + Math.sin(a) * d;
      if (!ok(cx, cz) || !want(pineShade(cx, cz, L.canopy))) continue;
      i++;
      for (let k = 0; k < per; k++) {
        const b = r() * 6.2832, rr = Math.sqrt(r()) * radius * (0.6 + r() * 0.7), x = cx + Math.cos(b) * rr, z = cz + Math.sin(b) * rr;
        if (ok(x, z)) put(kind, x, z, s);
      }
    }
  };
  drifts('fern', 120, 6, 2.2, (sh) => sh > 0.15, 1.2);
  drifts('broad', 16, 3, 1.2, (sh) => sh > 0.3, 0.9);
  drifts('herb', 18, 5, 1.6, (sh) => sh < 0.6, 1.2);
  drifts('weed', 50, 4, 1.4, () => true);
  drifts('clover', 18, 10, 1.0, (sh) => sh < 0.4, 1.0);
  drifts('yellow', 5, 9, 1.8, (sh) => sh < 0.3, 1.3);
  for (const list of Object.values(out)) for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1)) % (i + 1); [list[i], list[j]] = [list[j], list[i]];
  }
  return out;
}

function floraMaterial(map) {
  const mat = new THREE.MeshLambertMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide });
  mat.name = 'ground cover';
  mat.onBeforeCompile = (shader) => {
    addWind(shader);
    shader.uniforms.uPlayer = grassUniforms.uPlayer;
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute vec2 aFlora; // sway, size (shrinks with distance)\nuniform vec4 uPlayer;\nvarying float vHigh;\nvoid main() {')
      .replace('#include <begin_vertex>', `
        vec3 transformed = position * aFlora.y;
        vec3 foot = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float rnd = fract(foot.x * 7.13 + foot.z * 3.71), tallness = max(0.0, position.y * aFlora.y);
        vec3 push = windSway(foot, aFlora.x * tallness * (0.4 + tallness) + 1e-4, rnd);
        push += windFlutter(foot + position, 0.006 * smoothstep(0.02, 0.25, position.y), rnd);
        vec2 away = foot.xz - uPlayer.xz; float ad = length(away);
        float press = (1.0 - smoothstep(0.2, 1.1, ad / uPlayer.w)) * (1.0 - smoothstep(0.6, 1.4, abs(foot.y - uPlayer.y)));
        push.xz += away / max(ad, 0.05) * press * tallness * 0.8; push.y -= press * tallness * 0.45;
        transformed += windToLocal(push, instanceMatrix);
        vHigh = position.y;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHigh;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        { // far away the mipmaps thin out small leaves: let them grow back
          vec2 px = fwidth(vMapUv) * vec2(2048.0, 1536.0);
          diffuseColor.a *= 1.0 + 0.3 * max(0.0, log2(max(px.x, px.y)));
        }`)
      .replace('#include <lights_lambert_pars_fragment>', LEAF_LIGHT)
      .replace('#include <lights_fragment_begin>', `
        leafNormal = normal;
        // thin leaves pass on the light of the sky above, so their undersides never turn black
        normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), 0.62));
        leafThrough = diffuseColor.rgb * vec3(0.85, 0.9, 0.5);
        leafShine = 0.012;
        #include <lights_fragment_begin>`)
      .replace('#include <aomap_fragment>', `
        float occl = mix(0.45, 1.0, smoothstep(0.0, 0.22, vHigh));
        reflectedLight.indirectDiffuse *= occl; reflectedLight.directDiffuse *= mix(occl, 1.0, 0.4);`);
  };
  return mat;
}

function makeFlora() {
  const group = new THREE.Group(); group.name = 'ground cover';
  const plants = plantFlora();          // placed at once, so hideUnder works before the models arrive
  const pinePlants = plantPineFlora();  // Pine Isle's, kept apart so the home island's shares stay the same
  const kinds = [];                     // { mesh, list, mats, aFlora, reach, sway, tint, area }
  let reach = LEVELS.medium.flora, share = 1, dirty = true, loading = null;
  const last = new THREE.Vector3(1e9, 0, 0);

  async function load() {
    const gltf = await loadGLTF(`${import.meta.env?.BASE_URL ?? '/'}models/ground_cover.glb`);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    gltf.scene.updateMatrixWorld(true);
    let mat = null;
    const meshes = [];
    gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
    const add = (o, list, area) => {
      if (!list) return;
      if (!mat) { const map = o.material.map; if (map) map.anisotropy = 4; mat = floraMaterial(map); }
      const def = Object.values(FLORA).find((d) => d.meshes.includes(o.name));
      const mesh = new THREE.InstancedMesh(bakedGeometry(o), mat, list.length);
      mesh.name = o.name; mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.count = 0; mesh.visible = false;
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
      const aFlora = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 2), 2);
      for (const a of [mesh.instanceMatrix, mesh.instanceColor, aFlora]) a.setUsage(THREE.DynamicDrawUsage);
      mesh.geometry.setAttribute('aFlora', aFlora);
      const mats = new Float32Array(list.length * 16);
      list.forEach((it, i) => m4.compose(p.set(it.x, it.y, it.z), q.setFromAxisAngle(up, it.ry), s.setScalar(it.s)).toArray(mats, i * 16));
      group.add(mesh);
      kinds.push({ mesh, list, mats, aFlora, sway: def.sway, reach: def.reach, tint: def.tint ?? [1, 1, 0.96], area });
    };
    for (const o of meshes) add(o, plants[o.name], null);
    for (const o of meshes) add(o, pinePlants[o.name], { x: PINE_ISLE.x, z: PINE_ISLE.z, r: 60 });
    dirty = true;
  }

  return {
    group,
    setLevel(l) { reach = l.flora; dirty = true; },
    setShare(f) { share = f; dirty = true; },
    /** Never rejects: without the models the meadow simply shows grass only. */
    load() {
      loading ??= load().catch((e) => console.warn('Flowers and ferns could not be loaded; the meadow shows grass only.', e));
      return loading;
    },
    hideUnder(covered) {
      for (const list of [...Object.values(plants), ...Object.values(pinePlants)]) for (const it of list) it.hidden = !!covered(it.x, it.z);
      dirty = true;
    },
    /** Keep only plants within reach in the instance buffers; refreshed after every half metre of movement. */
    update(eye) {
      if (!kinds.length || (!dirty && last.distanceToSquared(eye) < 0.25)) return;
      dirty = false; last.copy(eye);
      for (const K of kinds) {
        const R = reach * K.reach, n = Math.round(K.list.length * share), im = K.mesh.instanceMatrix.array, c = K.mesh.instanceColor.array, f = K.aFlora.array;
        let k = 0;
        if (K.area && Math.hypot(eye.x - K.area.x, eye.z - K.area.z) > K.area.r + R) { // nowhere near: skip the whole list
          if (K.mesh.count) { K.mesh.count = 0; K.mesh.visible = false; }
          continue;
        }
        for (let i = 0; i < n; i++) {
          const it = K.list[i];
          if (it.hidden) continue;
          const d = Math.hypot(it.x - eye.x, it.y - eye.y, it.z - eye.z);
          if (d > R) continue;
          for (let j = 0; j < 16; j++) im[k * 16 + j] = K.mats[i * 16 + j];
          for (let j = 0; j < 3; j++) c[k * 3 + j] = it.tone * K.tint[j];
          f[k * 2] = K.sway; f[k * 2 + 1] = 1 - smoothstep(d, R * 0.8, R);
          k++;
        }
        K.mesh.count = k; K.mesh.visible = k > 0;
        if (k) { K.mesh.instanceMatrix.needsUpdate = true; K.mesh.instanceColor.needsUpdate = true; K.aFlora.needsUpdate = true; }
      }
    },
  };
}

/** Geometry of a loaded mesh in plain floats with its node transform applied. */
function bakedGeometry(o) {
  const src = o.geometry, g = new THREE.BufferGeometry(), v = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]]) {
    const a = src.attributes[name]; if (!a) continue;
    const out = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      if (size === 2) { out[i * 2] = a.getX(i); out[i * 2 + 1] = a.getY(i); continue; }
      v.fromBufferAttribute(a, i);
      if (name === 'position') v.applyMatrix4(o.matrixWorld); else v.applyMatrix3(nm).normalize();
      v.toArray(out, i * 3);
    }
    g.setAttribute(name, new THREE.BufferAttribute(out, size));
  }
  g.setIndex(src.index);
  return g;
}

// ------------------------------------------------------------------------------------- birds and butterflies
/** Small helper: collects triangles with a colour and a wing weight per vertex. */
class Shape {
  constructor() { this.p = []; this.c = []; this.w = []; this.i = []; }
  vert(x, y, z, rgb, wing = 0) { this.p.push(x, y, z); this.c.push(...rgb); this.w.push(wing); return this.p.length / 3 - 1; }
  /** Joins two rows of vertices (index lists of the same length). */
  strip(a, b) { for (let k = 0; k + 1 < a.length; k++) this.i.push(a[k], b[k], a[k + 1], a[k + 1], b[k], b[k + 1]); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aWing', new THREE.Float32BufferAttribute(this.w, 1));
    g.setIndex(this.i); g.computeVertexNormals();
    return g;
  }
}

/** A herring gull, 1.35 m across the wings, flying towards +z. aWing = distance from the shoulder, signed by side. */
function gullGeometry() {
  const S = new Shape(), white = [0.72, 0.72, 0.70], grey = [0.27, 0.30, 0.33], black = [0.02, 0.02, 0.022], bill = [0.65, 0.38, 0.03];
  // body: rings from the tail to the tip of the bill [z, half width, half height, centre height]
  const rings = [[-0.33, 0.055, 0.004, 0.012], [-0.24, 0.04, 0.014, 0.008], [-0.15, 0.05, 0.042, 0], [-0.02, 0.076, 0.07, -0.006], [0.09, 0.07, 0.068, -0.004],
    [0.17, 0.047, 0.05, 0.012], [0.225, 0.04, 0.044, 0.02], [0.265, 0.026, 0.029, 0.018], [0.28, 0.011, 0.014, 0.012], [0.325, 0.003, 0.005, 0.004]];
  let prev = null;
  for (const [z, rx, ry, cy] of rings) {
    const row = [];
    for (let k = 0; k <= 10; k++) {
      const a = (k / 10) * Math.PI * 2, y = Math.cos(a);
      row.push(S.vert(Math.sin(a) * rx, cy + y * ry, z, z > 0.27 ? bill : y > 0.45 && z > -0.2 && z < 0.12 ? grey : white));
    }
    if (prev) S.strip(prev, row);
    prev = row;
  }
  // wings: grey above, white below, black tips and a pale trailing edge; the hand sweeps back
  for (const side of [1, -1]) for (const under of [false, true]) {
    let last = null;
    for (let u = 0; u <= 12; u++) {
      const t = u / 12, x = 0.05 + t * 0.63;
      const chord = 0.175 * Math.sqrt(Math.max(0.02, 1 - Math.pow(t, 2.6))) * (1 - 0.2 * t);
      const lead = t < 0.42 ? 0.08 + t * 0.14 : 0.139 - Math.pow((t - 0.42) / 0.58, 1.5) * 0.2;
      const row = [];
      for (let k = 0; k <= 4; k++) {
        const v = k / 4, camber = Math.sin(Math.PI * Math.min(1, v * 1.3)) * 0.018 * (1 - t);
        const c = t > 0.83 ? black : under || v === 1 ? white : grey;
        row.push(S.vert(side * x, 0.025 + camber - (under ? 0.004 : 0), lead - v * chord, c, side * (x - 0.05 + 1e-4)));
      }
      if (last) { if ((side > 0) !== under) S.strip(row, last); else S.strip(last, row); }
      last = row;
    }
  }
  return S.build();
}

/** A butterfly, 6.5 cm across, flying towards +z: patterned fore and hind wings, thin body. */
function butterflyGeometry() {
  const S = new Shape(), dark = [0.018, 0.013, 0.01], body = [0.03, 0.024, 0.02];
  const fore = [[0.000, 0.004], [0.012, 0.017], [0.024, 0.025], [0.033, 0.027], [0.034, 0.020], [0.028, 0.009], [0.024, 0.001], [0.004, -0.003]];
  const hind = [[0.003, 0.000], [0.022, 0.001], [0.027, -0.006], [0.025, -0.016], [0.018, -0.023], [0.010, -0.022], [0.004, -0.012], [0.002, -0.004]];
  for (const side of [1, -1]) for (const [edge, y] of [[fore, 0.0006], [hind, 0]]) {
    const out = [...edge, edge[0]];
    const hub = [edge.reduce((s, e) => s + e[0], 0) / edge.length, edge.reduce((s, e) => s + e[1], 0) / edge.length];
    let last = null;
    // colour fills most of the wing (white vertices take the instance colour), then a dark border
    for (const [r, c] of [[0.01, [1, 1, 1]], [0.5, [0.95, 0.92, 0.9]], [0.76, [0.8, 0.74, 0.7]], [0.82, dark], [1, dark]]) {
      const row = out.map(([x, z]) => { const px = hub[0] + (x - hub[0]) * r; return S.vert(side * px, y, hub[1] + (z - hub[1]) * r, c, side * (px + 1e-5)); });
      if (last) S.strip(last, row);
      last = row;
    }
  }
  let prev = null;
  for (const [z, r] of [[-0.016, 0.0004], [-0.009, 0.0014], [0, 0.0012], [0.004, 0.002], [0.009, 0.0016], [0.0115, 0.0015], [0.013, 0.0003]]) {
    const row = [];
    for (let k = 0; k <= 6; k++) { const a = (k / 6) * Math.PI * 2; row.push(S.vert(Math.sin(a) * r, Math.cos(a) * r, z, body)); }
    if (prev) S.strip(prev, row);
    prev = row;
  }
  return S.build();
}

/** Instanced flyers whose wings beat in the shader. aFlap = (angle at the shoulder, extra angle of the hand). */
function makeFlyers(geo, count, elbow, colors) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide });
  const E = elbow.toFixed(4);
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aWing; attribute vec2 aFlap;
        vec2 wingTurn(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(v.x * c - v.y * s, v.x * s + v.y * c); }
        void beat(inout vec3 p, inout vec3 n) {
          if (aWing == 0.0) return;
          float side = sign(aWing), root = abs(p.x) - abs(aWing);
          p.x *= side; n.x *= side;
          float hand = smoothstep(${E} * 0.7, ${E} * 1.3, abs(aWing)) * aFlap.y;
          p.xy = wingTurn(p.xy - vec2(root + ${E}, 0.0), hand) + vec2(${E}, 0.0);
          p.xy = wingTurn(p.xy, aFlap.x) + vec2(root, 0.0);
          n.xy = wingTurn(n.xy, aFlap.x + hand);
          p.x *= side; n.x *= side;
        }`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normal; vec3 flyP = position; beat(flyP, objectNormal);')
      .replace('#include <begin_vertex>', 'vec3 transformed = flyP;');
  };
  mat.customProgramCacheKey = () => `flyer${E}`;
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  const flap = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aFlap', flap);
  if (colors) colors.forEach((c, i) => mesh.setColorAt(i, c));
  return { mesh, flap };
}

// ------------------------------------------------------------------------------------- everything together
export function createNature(scene) {
  const grass = makeGrass(), flora = makeFlora();
  const ground = new THREE.Group(); ground.name = 'nature';
  ground.userData.noReflect = true; // too small to matter in the mirror image on the water
  ground.add(grass.group, flora.group);

  // remembers where the main camera is when update() is not told
  const eye = new THREE.Vector3(0, 1e6, 0);
  const probe = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3)),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
  probe.frustumCulled = false;
  probe.onBeforeRender = (r, s, camera) => { if (camera.isPerspectiveCamera) eye.setFromMatrixPosition(camera.matrixWorld); };
  ground.add(probe);
  scene.add(ground);

  let density = 1, level = LEVELS.medium;
  const applyShare = () => { grassUniforms.uShare.value = density * level.share; flora.setShare(density); };
  /** Grass and flowers setting: show this fraction of them (they're scattered at random, so any share looks even). */
  function setDensity(f) { density = clamp(f, 0.05, 1); applyShare(); }
  Quality.on('foliage', (v) => { level = LEVELS[v] ?? LEVELS.medium; grass.setLevel(level); flora.setLevel(level); applyShare(); });
  const ready = typeof document === 'undefined' ? Promise.resolve() : flora.load();

  /** Grass and flowers under things you build are tucked away (and come back if you take it down). */
  function hideUnder(covered) { grass.hideUnder(covered); flora.hideUnder(covered); }

  // seagulls wheel around a few spots along the coast and over the reef
  const gullSpots = [[10, 50, 14], [-45, 0, 16], [REEF.x, REEF.z, 15], [30, -40, 18], [COVE.x - 10, COVE.z, 13], [-10, 45, 17], [14, 56, 19], [52, 2, 12]];
  const gulls = gullSpots.map(([x, z, y], i) => (
    { x, z, y, r: 10 + rand() * 12, a: rand() * 6.3, speed: (0.3 + rand() * 0.15) * (i % 2 ? 1 : -1), flap: rand() * 6, beat: 0 }));
  const gullFly = makeFlyers(gullGeometry(), gulls.length, 0.25);
  gullFly.mesh.name = 'seagulls';

  // butterflies drift around the village and meadows
  const bfColours = [[0.85, 0.25, 0.02], [0.85, 0.83, 0.74], [0.16, 0.3, 0.78], [0.9, 0.72, 0.1], [0.5, 0.16, 0.03]].map((c) => new THREE.Color(...c));
  const butterflies = Array.from({ length: 16 }, () => ({
    x: VILLAGE.x + (rand() - 0.5) * 30, z: VILLAGE.z + (rand() - 0.5) * 30, t: rand() * 100, s: 0.6 + rand() * 0.5, px: 0, pz: 0, ry: 0,
  }));
  const bfFly = makeFlyers(butterflyGeometry(), butterflies.length, 0.02, butterflies.map((_, i) => bfColours[i % bfColours.length]));
  bfFly.mesh.name = 'butterflies'; bfFly.mesh.userData.noReflect = true;
  scene.add(gullFly.mesh, bfFly.mesh);

  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ'), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);

  return {
    hideUnder,
    setDensity,
    /** Resolves when the flowers and ferns are in (or were given up on). */
    ready,
    update(dt, t, cameraPos, playerPos) {
      updateWind(t);
      if (cameraPos) eye.copy(cameraPos);
      if (playerPos) { const u = grassUniforms.uPlayer.value; u.x = playerPos.x; u.y = playerPos.y; u.z = playerPos.z; }
      grass.update(eye);
      flora.update(eye);

      for (let i = 0; i < gulls.length; i++) {
        const G = gulls[i];
        G.a += G.speed * dt;
        // beat the wings a few times, then glide with them held in a shallow M
        const want = smoothstep(Math.sin(t * 0.45 + G.flap), 0.25, 0.5);
        G.beat += (want - G.beat) * Math.min(1, dt * 3);
        const ph = t * 15 + G.flap, f = G.beat * 0.5;
        gullFly.flap.setXY(i, 0.13 + Math.sin(ph) * f, -0.2 + Math.sin(ph - 0.9) * f * 0.75);
        p.set(G.x + Math.cos(G.a) * G.r, G.y + Math.sin(t * 0.35 + G.a * 2) * 1.2, G.z + Math.sin(G.a) * G.r);
        e.set(-0.04 + Math.cos(t * 0.35 + G.a * 2) * 0.05, -G.a + (G.speed > 0 ? 0 : Math.PI), Math.sign(G.speed) * (0.34 + 0.08 * Math.sin(t * 0.6 + G.flap)));
        gullFly.mesh.setMatrixAt(i, m.compose(p, q.setFromEuler(e), one));
      }
      for (let i = 0; i < butterflies.length; i++) {
        const B = butterflies[i];
        B.t += dt * B.s;
        const x = B.x + Math.sin(B.t * 0.7) * 3 + Math.sin(B.t * 1.9) * 0.8 + Math.sin(B.t * 5.3) * 0.12;
        const z = B.z + Math.cos(B.t * 0.55) * 3 + Math.cos(B.t * 2.3) * 0.8 + Math.cos(B.t * 4.7) * 0.12;
        if (Math.abs(x - B.px) + Math.abs(z - B.pz) > 1e-5) B.ry = Math.atan2(x - B.px, z - B.pz);
        B.px = x; B.pz = z;
        const beat = Math.sin(t * 34 + i * 2.1);
        p.set(x, Math.max(0, heightAt(x, z)) + 0.55 + Math.abs(Math.sin(B.t * 2.1)) * 0.6 - beat * 0.012, z);
        bfFly.flap.setXY(i, 0.45 + beat * 0.95, 0);
        bfFly.mesh.setMatrixAt(i, m.compose(p, q.setFromEuler(e.set(-0.25, B.ry, 0)), one));
      }
      gullFly.mesh.instanceMatrix.needsUpdate = true; gullFly.flap.needsUpdate = true;
      bfFly.mesh.instanceMatrix.needsUpdate = true; bfFly.flap.needsUpdate = true;
    },
  };
}
