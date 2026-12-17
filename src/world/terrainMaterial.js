/**
 * The ground material: photo-scanned sand, grass, forest floor, packed earth, stones and moss, blended
 * per pixel from height, slope and a small mask (tree cover, rocks, sea grass, paths).
 * The home island uses splat(); Pine Isle (style 'pine') uses splatPine(): pebbles and gravel at the
 * water, needles and moss under the pines, bare rock where the hill is steep, dark silt under water.
 *
 * Textures live in public/textures/terrain, two per layer:
 *   <name>_c.webp  colour (sRGB, tuned so its average is a plausible real-world albedo)
 *   <name>_n.jpg   R, G = tangent normal (OpenGL style), B = height (drives blending and occlusion)
 * They are packed into two texture arrays, so the whole island is a single draw call. Until they have
 * loaded (or if they fail to) every layer shows its average colour, so the ground always looks sane.
 *
 * Detail follows the `foliage` graphics setting:
 *   low           half-size colour only, one sample per layer
 *   medium        full-size colour, normals, height blending, hidden tiling
 *   high, ultra   the same, sharper at a distance (more anisotropic filtering)
 *
 * Safe to import in Node: nothing touches the DOM until loadTerrainTextures() runs in a browser.
 */
import * as THREE from 'three';
import { Quality } from '../render/Quality.js';
import { beginLoadTask } from '../core/loadModel.js';

/** Shared clock for the caustics and everything that sways under water; World advances it. */
export const causticUniforms = { uTime: { value: 0 } };

/** tile = metres per repeat, color = average linear albedo, rough = base roughness. Order = array layer. */
export const LAYERS = [
  { name: 'sand',   tile: 2.3, color: [0.50, 0.415, 0.30],   rough: 0.93 },
  { name: 'seabed', tile: 2.1, color: [0.50, 0.44, 0.34],    rough: 0.90 },
  { name: 'grass',  tile: 1.7, color: [0.085, 0.112, 0.036], rough: 0.90 },
  { name: 'forest', tile: 2.2, color: [0.095, 0.068, 0.043], rough: 0.92 },
  { name: 'path',   tile: 2.4, color: [0.25, 0.185, 0.118],  rough: 0.95 },
  { name: 'rock',   tile: 2.8, color: [0.21, 0.185, 0.15],   rough: 0.85 },
  { name: 'turf',   tile: 2.7, color: [0.115, 0.118, 0.042], rough: 0.93 },
  { name: 'moss',   tile: 2.0, color: [0.060, 0.078, 0.032], rough: 0.96 },
];
const N = LAYERS.length;

/** The mask texture covers x,z in [-MASK_HALF, MASK_HALF]. */
export const MASK_HALF = 72;

const BASE = () => `${import.meta.env?.BASE_URL ?? '/'}textures/terrain/`;
const NORMAL_SIZE = 512;
const colorSize = () => (isLow() ? 512 : 1024);

// ------------------------------------------------------------------------------------- textures
const tex = {
  color: { value: null },
  normal: { value: null },
  caustic: { value: null },
  noise: { value: null },
  coral: { value: null },
};
let colorPromise = null, colorLoaded = 0, normalPromise = null, tilePromise = null;

async function fetchBitmap(file) {
  const r = await fetch(BASE() + file);
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
  return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

async function loadTile(file) {
  const t = new THREE.Texture(await fetchBitmap(file));
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Load one image per layer and stack them into a texture array. */
async function loadArray(suffix, size, srgb) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = new Uint8Array(size * size * 4 * N);
  const jobs = LAYERS.map((l) => fetchBitmap(l.name + suffix));
  for (const j of jobs) j.catch(() => {}); // reported once, by the await below
  for (let i = 0; i < N; i++) {
    const bmp = await jobs[i];
    ctx.drawImage(bmp, 0, 0, size, size);
    bmp.close();
    data.set(ctx.getImageData(0, 0, size, size).data, size * size * 4 * i);
  }
  const t = new THREE.DataArrayTexture(data, size, size, N);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy();
  t.onUpdate = () => { t.image.data = null; t.onUpdate = null; }; // on the GPU now: free the copy in memory
  t.needsUpdate = true;
  return t;
}

const isLow = () => Quality.get('foliage') === 'low';
const anisotropy = () => ({ low: 2, medium: 4, high: 8, ultra: 16 })[Quality.get('foliage')] ?? 4;
const materials = new Set();
const refresh = () => { for (const m of materials) m.userData.sync(); };

const track = (label, promise) => {
  const task = beginLoadTask(label);
  return promise.then(() => { task.end(); refresh(); }, (e) => {
    task.end();
    console.warn(`Ground textures (${label}) could not be loaded; using plain colours instead.`, e);
  });
};

/**
 * Download what the current graphics setting needs. Safe to call many times; never rejects.
 * Call it with the other preloads so the ground is complete when the game fades in.
 */
export function loadTerrainTextures() {
  if (typeof document === 'undefined') return Promise.resolve();
  if (colorLoaded < colorSize()) {
    const size = colorLoaded = colorSize();
    colorPromise = track('ground', loadArray('_c.webp', size, true).then((t) => {
      if (size < colorLoaded) { t.dispose(); return; } // a sharper set was asked for meanwhile
      tex.color.value?.dispose();
      tex.color.value = t;
    }));
  }
  tilePromise ??= Promise.all([
    track('caustics', loadTile('caustics.webp').then((t) => { tex.caustic.value = t; })),
    track('coral', loadTile('coral.webp').then((t) => { tex.coral.value = t; })),
  ]);
  if (!isLow()) normalPromise ??= track('ground detail', loadArray('_n.jpg', NORMAL_SIZE, false).then((t) => { tex.normal.value = t; }));
  return terrainTexturesLoading();
}

/**
 * The downloads asked for so far (none started here), for a graphics change to wait for: a sharper set
 * arriving later would otherwise be sent to the graphics card on the first frame that draws it.
 */
export function terrainTexturesLoading() {
  return Promise.all([colorPromise, tilePromise, normalPromise]);
}

/** Tiling smooth noise, four different channels; made once at start-up. */
export function noiseTexture() {
  if (tex.noise.value) return tex.noise.value;
  const S = 256, data = new Uint8Array(S * S * 4);
  let seed = 4711;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const base = [8, 8, 16, 32]; // cells per tile of the first octave, per channel
  for (let c = 0; c < 4; c++) {
    const acc = new Float32Array(S * S);
    let amp = 1, cells = base[c];
    for (let o = 0; o < 4 && cells <= 128; o++, amp *= 0.5, cells *= 2) {
      const g = new Float32Array(cells * cells);
      for (let i = 0; i < g.length; i++) g[i] = rnd();
      const step = cells / S;
      for (let y = 0; y < S; y++) {
        const fy = y * step, y0 = Math.floor(fy), y1 = (y0 + 1) % cells; let ty = fy - y0; ty = ty * ty * (3 - 2 * ty);
        for (let x = 0; x < S; x++) {
          const fx = x * step, x0 = Math.floor(fx), x1 = (x0 + 1) % cells; let tx = fx - x0; tx = tx * tx * (3 - 2 * tx);
          const a = g[y0 * cells + x0], b = g[y0 * cells + x1], d = g[y1 * cells + x0], e = g[y1 * cells + x1];
          acc[y * S + x] += amp * ((a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty);
        }
      }
    }
    let lo = Infinity, hi = -Infinity;
    for (const v of acc) { if (v < lo) lo = v; if (v > hi) hi = v; }
    for (let i = 0; i < acc.length; i++) data[i * 4 + c] = Math.round(((acc[i] - lo) / (hi - lo)) * 255);
  }
  const t = new THREE.DataTexture(data, S, S);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  tex.noise.value = t;
  return t;
}

// ------------------------------------------------------------------------------------- caustics
/**
 * Light focused by the ripples above. Needs uCaustic, uTime and the world position; returns a
 * per-colour multiplier (average 1) for direct sunlight. Two drifting copies of a baked tile are
 * combined with min(), which makes the bright lines merge and split like real ones.
 */
const CAUSTIC_GLSL = /* glsl */`
uniform sampler2D uCaustic;
uniform float uTime;
vec3 causticLight(vec3 wp, vec3 sunW) {
  float depth = -wp.y;
  float k = smoothstep(0.02, 0.45, depth) * (1.0 - 0.75 * smoothstep(2.0, 6.0, depth));
  if (k < 0.01) return vec3(1.0);
  vec2 p = wp.xz + sunW.xz / max(sunW.y, 0.25) * depth * 0.7; // slide along the light, so it wraps over shapes
  p += 0.10 * sin(p.yx * 1.3 + uTime * vec2(0.5, 0.4));
  vec2 q = vec2(p.x * 0.8 - p.y * 0.6, p.x * 0.6 + p.y * 0.8);
  vec3 a = texture2D(uCaustic, p * 0.31 + uTime * vec2(0.020, 0.013)).rgb;
  vec3 b = texture2D(uCaustic, q * 0.25 - uTime * vec2(0.012, 0.021)).rgb;
  vec3 c = min(a, b); c = c * c * (5.0 / 0.70);
  return mix(vec3(1.0), min(c, vec3(4.0)), k);
}
vec3 causticSun() {
  #if NUM_DIR_LIGHTS > 0
    return normalize((vec4(directionalLights[0].direction, 0.0) * viewMatrix).xyz);
  #else
    return vec3(0.0, 1.0, 0.0);
  #endif
}`;

/** Extra shader text goes right after the light definitions, where directionalLights is known. */
const AFTER_LIGHTS = '#include <lights_pars_begin>';

/**
 * Make any lit material catch the moving light patterns while it is under water (rocks, posts,
 * coral, fish...). Keeps an existing onBeforeCompile. Call before the first render.
 */
export function addCaustics(mat) {
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = function (shader, renderer) {
    prev?.call(this, shader, renderer);
    shader.uniforms.uCaustic = tex.caustic;
    if (shader.vertexShader.includes('vCausticPos')) return;
    // the swaying plants already declare uTime in their vertex shader; the uniform object is the same one
    shader.uniforms.uTime = causticUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCausticPos;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 causticP = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          causticP = instanceMatrix * causticP;
        #endif
        vCausticPos = (modelMatrix * causticP).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCausticPos;')
      .replace(AFTER_LIGHTS, `${AFTER_LIGHTS}\n${CAUSTIC_GLSL}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.directDiffuse *= causticLight(vCausticPos, causticSun());
        float causticUw = smoothstep(0.0, -0.1, vCausticPos.y); // no dry-looking shine under water
        reflectedLight.directSpecular *= 1.0 - 0.9 * causticUw;
        reflectedLight.indirectSpecular *= 1.0 - 0.9 * causticUw;`);
  };
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|caustics`;
  fallbackTiles();
  return mat;
}

/** 1x1 stand-ins of average brightness until the real tiles arrive. */
function fallbackTiles() {
  const flat = (v) => {
    const t = new THREE.DataTexture(new Uint8Array([v, v, v, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
  };
  tex.caustic.value ??= flat(Math.round(255 * Math.sqrt(0.7 / 5)));
  tex.coral.value ??= flat(128);
}

// ------------------------------------------------------------------------------------- coral skin
/**
 * Living skin for coral and sponges, projected from three sides so no mesh needs UVs: brain ridges,
 * polyp cups or soft lumps in colour and relief, paler growing tips (vertex attribute aTip, 0..1),
 * darker towards the base. Instance colours are the pigment.
 * @param {object} o  ridges, polyps, lumps: strength of each pattern. scale: repeats per metre
 */
export function coralMaterial({ ridges = 0, polyps = 0, lumps = 0.5, scale = 3, bump = 0.012, tip = 0.5, side = THREE.FrontSide } = {}) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, side });
  fallbackTiles();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCoral = tex.coral;
    shader.uniforms.uCoralMix = { value: new THREE.Vector3(ridges, polyps, lumps) };
    shader.uniforms.uCoralShape = { value: new THREE.Vector3(scale, bump, tip) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTip;\nvarying vec3 vSkinP;\nvarying vec3 vSkinN;\nvarying float vTip;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 skinS = vec3(1.0);
        #ifdef USE_INSTANCING
          skinS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        #endif
        vSkinP = position * skinS; vSkinN = normal; vTip = aTip;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uCoral; uniform vec3 uCoralMix; uniform vec3 uCoralShape;
        varying vec3 vSkinP; varying vec3 vSkinN; varying float vTip;
        float gSkin;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 w = pow(abs(normalize(vSkinN)), vec3(4.0)); w /= w.x + w.y + w.z;
          vec3 p = vSkinP * uCoralShape.x;
          vec3 k = texture2D(uCoral, p.zy).rgb * w.x + texture2D(uCoral, p.xz).rgb * w.y + texture2D(uCoral, p.xy).rgb * w.z;
          gSkin = dot(k, uCoralMix) / max(0.001, dot(uCoralMix, vec3(1.0)));
          diffuseColor.rgb *= mix(0.45, 1.35, gSkin);
          diffuseColor.rgb *= 0.85 + 0.3 * k.b;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.60, 0.55, 0.44), smoothstep(0.35, 1.0, vTip) * uCoralShape.z);
          diffuseColor.rgb *= 0.35 + 0.65 * smoothstep(-0.1, 0.45, vTip); // shaded and overgrown near the base
        }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
          float hx = dFdx(gSkin) * uCoralShape.y, hy = dFdy(gSkin) * uCoralShape.y;
          vec3 r1 = cross(py, normal), r2 = cross(normal, px);
          float det = dot(px, r1) * faceDirection;
          vec3 grad = sign(det) * (hx * r1 + hy * r2);
          normal = normalize(max(abs(det), 1e-7) * normal - grad);
        }`);
  };
  mat.customProgramCacheKey = () => 'coral';
  return addCaustics(mat);
}

// ------------------------------------------------------------------------------------- the ground
const f = (v) => { const s = String(v); return /[.e]/.test(s) ? s : `${s}.0`; };

const PARS = /* glsl */`
varying vec3 vWPos;
varying vec3 vWNrm;
uniform vec2 uLayer[${N}];
uniform sampler2D uNoise;
uniform sampler2D uMask;
#ifdef GROUND_TEX
  uniform mediump sampler2DArray uGroundColor;
#else
  uniform vec3 uLayerColor[${N}];
#endif
#ifdef GROUND_DETAIL
  uniform mediump sampler2DArray uGroundNormal;
#endif
// results handed from the splat step to the later lighting steps
vec3 gNormalTs;
float gRough, gWet, gUnder, gAo;

float gSat(float v) { return clamp(v, 0.0, 1.0); }

#ifdef GROUND_DETAIL
// Hides tiling: the texture is shifted by a different amount in each smooth noise band, and only the
// narrow borders between bands need a second sample.
vec4 tap(mediump sampler2DArray t, vec2 uv, float layer, vec2 dx, vec2 dy, vec4 offs, float m) {
  vec4 c = textureGrad(t, vec3(uv + (m < 1.0 ? offs.xy : offs.zw), layer), dx, dy);
  if (m > 0.0 && m < 1.0) c = mix(c, textureGrad(t, vec3(uv + offs.zw, layer), dx, dy), m);
  return c;
}
#endif
`;

const splat = (places) => /* glsl */`
{
  vec2 gp = vWPos.xz;
  float y = vWPos.y;
  vec4 nBig = texture2D(uNoise, gp * 0.0061);
  vec4 nMid = texture2D(uNoise, gp * 0.043 + 0.37);
  vec4 nFine = texture2D(uNoise, gp * 0.23 + 0.71);
  vec2 mUv = gp / ${f(MASK_HALF * 2)} + 0.5;
  vec4 mask = texture2D(uMask, mUv);
  mask *= step(abs(mUv.x - 0.5), 0.5) * step(abs(mUv.y - 0.5), 0.5);
  float slope = 1.0 - normalize(vWNrm).y;
  float edge = (nMid.r - 0.5) * 0.9 + (nFine.g - 0.5) * 0.5; // breaks up every border
  #ifdef GROUND_DETAIL
    float crumb = texture2D(uNoise, gp * 1.3 + 0.19).b - 0.5;  // hand-sized patches along the borders
  #else
    float crumb = 0.0;
  #endif

  // ---- how much of each layer; later ones cover earlier ones
  float bed = smoothstep(-0.10, -0.55, y + edge * 0.25);
  float grass = smoothstep(1.30, 2.25, y + edge * 0.75 + crumb * 1.1);
  float lush = smoothstep(0.35, 0.65, nBig.g * 0.6 + nMid.g * 0.4 + (nFine.r - 0.5) * 0.25);
  // kept lawn around the village and the cottage, so plots and stalls stay easy to read
  float lawn = ${places.lawns.map((l) => `smoothstep(${f(l.r + 2.5)}, ${f(l.r - 2.5)}, distance(gp, vec2(${f(l.x)}, ${f(l.z)})) + edge * 3.0)`).reduce((a, b) => `max(${a}, ${b})`, '0.0')};
  lush = max(lush, lawn);
  lush *= smoothstep(1.75, 2.45, y + edge * 0.6);         // thin, dry turf where the grass meets the beach
  float canopy = gSat(mask.r * 1.5 + (nMid.b - 0.5) * 0.8 + (nFine.r - 0.5) * 0.4) * step(0.05, mask.r);
  float forest = smoothstep(0.35, 0.75, canopy) * smoothstep(1.2, 2.2, y + edge);
  float path = smoothstep(0.32, 0.86, mask.a + (edge * 0.75 + crumb * 0.8) * smoothstep(0.0, 0.4, mask.a)) * smoothstep(0.5, 1.9, y + edge * 1.6);
  float rock = smoothstep(0.35, 0.8, mask.g + edge * 0.5);
  rock = max(rock, smoothstep(0.14, 0.21, slope + edge * 0.10) * smoothstep(0.3, 0.8, y));
  // broken coral and stones between the corals of the reef
  float reef = ${places.reefs.map((l) => `smoothstep(${f(l.r)}, ${f(l.r * 0.55)}, distance(gp, vec2(${f(l.x)}, ${f(l.z)})))`).reduce((a, b) => `max(${a}, ${b})`, '0.0')};
  rock = max(rock, reef * smoothstep(0.50, 0.68, nMid.r * 0.7 + nFine.g * 0.4));
  float dry = 1.0 - bed, keep = 1.0 - path;
  float w4 = path, w5 = rock * 0.9 * keep;
  keep *= 1.0 - rock * 0.9;
  float w3 = forest * keep;
  keep *= 1.0 - forest;
  float w2 = grass * lush * keep, w6 = grass * (1.0 - lush) * keep;
  keep *= 1.0 - grass;
  float w0 = dry * keep, w1 = bed * keep;

  // Only the two strongest layers are drawn. Taking the third one's weight off both lets a layer
  // fade to nothing before another takes its place, so the swap never shows.
  vec2 A = vec2(w0, 0.0), B = vec2(0.0);
  float third = 0.0;
  #define PICK(v, id) if (v > A.x) { third = B.x; B = A; A = vec2(v, id); } else if (v > B.x) { third = B.x; B = vec2(v, id); } else { third = max(third, v); }
  PICK(w1, 1.0) PICK(w2, 2.0) PICK(w3, 3.0) PICK(w4, 4.0) PICK(w5, 5.0) PICK(w6, 6.0)
  float wb = (B.x - third) / (A.x + B.x - 2.0 * third + 1e-4), wa = 1.0 - wb;
  bool two = wb > 0.015;
  vec2 la = uLayer[int(A.y)], lb = uLayer[int(B.y)]; // repeats per metre, roughness

  vec3 col;
  gNormalTs = vec3(0.0, 0.0, 1.0); gAo = 1.0;
  vec2 pdx = dFdx(gp), pdy = dFdy(gp);

  #ifdef GROUND_DETAIL
    float band = nMid.a * 5.0 + nBig.b * 3.0;
    float bi = floor(band), bf = smoothstep(0.40, 0.60, fract(band));
    vec4 offs = vec4(sin(vec2(3.1, 7.7) * bi), sin(vec2(3.1, 7.7) * (bi + 1.0))) * 3.0;
    vec3 na = tap(uGroundNormal, gp * la.x, A.y, pdx * la.x, pdy * la.x, offs, bf).rgb, nb = vec3(0.5, 0.5, 0.0);
    if (two) {
      // height blending: stones and leaves poke through, sand fills the gaps
      nb = tap(uGroundNormal, gp * lb.x, B.y, pdx * lb.x, pdy * lb.x, offs, bf).rgb;
      float ha = wa + na.b * 0.45 * min(1.0, wa * 6.0), hb = wb + nb.b * 0.45 * min(1.0, wb * 6.0), top = max(ha, hb) - 0.32;
      ha = max(ha - top, 0.0); hb = max(hb - top, 0.0);
      wb = hb / (ha + hb); wa = 1.0 - wb;
    }
    col = tap(uGroundColor, gp * la.x, A.y, pdx * la.x, pdy * la.x, offs, bf).rgb * wa;
    if (two) col += tap(uGroundColor, gp * lb.x, B.y, pdx * lb.x, pdy * lb.x, offs, bf).rgb * wb;
    vec3 nh = na * wa + nb * wb;
    gNormalTs = vec3(nh.xy * 2.0 - 1.0, 1.0);
    gAo = mix(0.62, 1.0, smoothstep(0.0, 0.55, nh.b));
  #elif defined(GROUND_TEX)
    col = textureGrad(uGroundColor, vec3(gp * la.x, A.y), pdx * la.x, pdy * la.x).rgb * wa;
    if (two) col += textureGrad(uGroundColor, vec3(gp * lb.x, B.y), pdx * lb.x, pdy * lb.x).rgb * wb;
  #else
    col = uLayerColor[int(A.y)] * wa + uLayerColor[int(B.y)] * wb;
  #endif
  gRough = mix(la.y, lb.y, wb);

  // ---- large-scale variety, so no two places match
  float macro = (nBig.r - 0.5) * 0.5 + (nMid.r - 0.5) * 0.35 + (nBig.a - 0.5) * 0.2;
  col *= 1.0 + macro * 0.75;
  float green = w2 + w6;
  col = mix(col, col * vec3(1.28, 1.08, 0.80), green * smoothstep(0.50, 0.85, nBig.b * 0.6 + nMid.b * 0.4)); // sun-dried patches
  col *= 1.0 - 0.16 * mask.r * (1.0 - bed);            // soil and leaves are darker under the trees
  col *= 1.0 - 0.35 * smoothstep(0.15, 0.7, mask.g);   // damp ring around rocks
  // sea bed: brown-green film and dead leaves under the sea grass, faint film elsewhere
  float film = bed * gSat(mask.b * 1.15 + (nFine.r - 0.5) * 0.9 * step(0.04, mask.b));
  col = mix(col, col * vec3(0.30, 0.34, 0.24), film * 0.85);
  col = mix(col, col * vec3(0.80, 0.86, 0.78), bed * smoothstep(0.45, 0.8, nMid.g) * 0.8);

  col = mix(col, col * vec3(1.10, 1.0, 0.82), green);  // keeps bare lawn from turning blue under the open sky

  // ---- the waterline: a wet, glossy strip washed by the swell, then damp sand drying upwards
  float swash = 0.035 * sin(uTime * 0.55 + nBig.r * 9.0 + gp.x * 0.05) + 0.02 * sin(uTime * 0.9 + gp.y * 0.11);
  float wetTop = 0.25 + (nMid.g - 0.5) * 0.14 + (nFine.b - 0.5) * 0.05 + swash;
  gWet = smoothstep(wetTop + 0.08, wetTop - 0.06, y);
  float damp = smoothstep(0.85, 0.30, y + (nMid.r - 0.5) * 0.35 + (nFine.b - 0.5) * 0.15);
  gUnder = smoothstep(0.02, -0.12, y);
  col *= mix(vec3(1.0), vec3(0.62, 0.56, 0.49), damp);
  col *= mix(vec3(1.0), vec3(0.70, 0.69, 0.68), gWet * (1.0 - gUnder * 0.55));
  col *= mix(vec3(1.0), vec3(1.22, 1.28, 1.34), gUnder); // pale, clean sand below the waterline
  gRough = mix(gRough, 0.72, damp * 0.6);
  gRough = mix(gRough, 0.12 + 0.14 * nFine.r, gWet);
  gRough = mix(gRough, 0.95, gUnder);
  gNormalTs.xy *= 1.0 - 0.80 * gWet * (1.0 - gUnder);
  gAo = mix(gAo, 1.0, gWet * 0.6);

  diffuseColor.rgb = col;
}
`;

/**
 * Pine Isle's ground. The mask covers uMaskArea (centre x, z; 1 / size): R tree cover, G rocks, A path.
 * Layers: 1 silt, 3 needles and litter, 4 path, 5 gravel and stone, 6 turf, 7 moss.
 */
const splatPine = /* glsl */`
{
  vec2 gp = vWPos.xz;
  float y = vWPos.y;
  vec4 nBig = texture2D(uNoise, gp * 0.0061);
  vec4 nMid = texture2D(uNoise, gp * 0.043 + 0.37);
  vec4 nFine = texture2D(uNoise, gp * 0.23 + 0.71);
  vec2 mUv = (gp - uMaskArea.xy) * uMaskArea.z + 0.5;
  vec4 mask = texture2D(uMask, mUv) * step(abs(mUv.x - 0.5), 0.5) * step(abs(mUv.y - 0.5), 0.5);
  float slope = 1.0 - normalize(vWNrm).y;
  float edge = (nMid.r - 0.5) * 0.9 + (nFine.g - 0.5) * 0.5;
  #ifdef GROUND_DETAIL
    float crumb = texture2D(uNoise, gp * 1.3 + 0.19).b - 0.5;
  #else
    float crumb = 0.0;
  #endif

  // ---- how much of each layer; later ones cover earlier ones
  float bed = smoothstep(-0.7, -2.0, y + edge * 0.6);                                   // silt in deeper water
  float shore = 1.0 - smoothstep(0.7, 1.9, y + edge * 0.9 + crumb * 0.8);               // pebbles along the water
  float canopy = gSat(mask.r * 1.4 + (nMid.b - 0.5) * 0.7 + (nFine.r - 0.5) * 0.4) * step(0.04, mask.r);
  float moss = smoothstep(0.38, 0.68, nBig.g * 0.55 + nMid.g * 0.45 + (nFine.r - 0.5) * 0.3 + crumb * 0.2);
  moss = max(moss * (1.0 - 0.55 * canopy), smoothstep(0.55, 0.9, nMid.a + crumb * 0.3) * 0.8);
  float turf = smoothstep(0.55, 0.8, nBig.b * 0.6 + nMid.b * 0.4) * (1.0 - canopy) * smoothstep(1.6, 2.6, y + edge);
  float path = smoothstep(0.32, 0.86, mask.a + (edge * 0.75 + crumb * 0.8) * smoothstep(0.0, 0.4, mask.a));
  float rock = smoothstep(0.35, 0.8, mask.g + edge * 0.5);
  rock = max(rock, smoothstep(0.40, 0.58, slope + edge * 0.12) * smoothstep(-0.5, 0.8, y));  // bare rock on steep ground
  float stone = max(shore, rock);
  float keep = 1.0 - bed;
  float w1 = bed;
  float w5 = stone * keep;
  keep *= 1.0 - stone;
  float w4 = path * keep;
  keep *= 1.0 - path;
  float w6 = turf * keep;
  keep *= 1.0 - turf;
  float w7 = moss * keep;
  keep *= 1.0 - moss;
  float w3 = keep;

  vec2 A = vec2(w3, 3.0), B = vec2(0.0);
  float third = 0.0;
  #define PICK(v, id) if (v > A.x) { third = B.x; B = A; A = vec2(v, id); } else if (v > B.x) { third = B.x; B = vec2(v, id); } else { third = max(third, v); }
  PICK(w1, 1.0) PICK(w4, 4.0) PICK(w5, 5.0) PICK(w6, 6.0) PICK(w7, 7.0)
  float wb = (B.x - third) / (A.x + B.x - 2.0 * third + 1e-4), wa = 1.0 - wb;
  bool two = wb > 0.015;
  vec2 la = uLayer[int(A.y)], lb = uLayer[int(B.y)];

  vec3 col;
  gNormalTs = vec3(0.0, 0.0, 1.0); gAo = 1.0;
  vec2 pdx = dFdx(gp), pdy = dFdy(gp);
  #ifdef GROUND_DETAIL
    float band = nMid.a * 5.0 + nBig.b * 3.0;
    float bi = floor(band), bf = smoothstep(0.40, 0.60, fract(band));
    vec4 offs = vec4(sin(vec2(3.1, 7.7) * bi), sin(vec2(3.1, 7.7) * (bi + 1.0))) * 3.0;
    vec3 na = tap(uGroundNormal, gp * la.x, A.y, pdx * la.x, pdy * la.x, offs, bf).rgb, nb = vec3(0.5, 0.5, 0.0);
    if (two) {
      nb = tap(uGroundNormal, gp * lb.x, B.y, pdx * lb.x, pdy * lb.x, offs, bf).rgb;
      float ha = wa + na.b * 0.45 * min(1.0, wa * 6.0), hb = wb + nb.b * 0.45 * min(1.0, wb * 6.0), top = max(ha, hb) - 0.32;
      ha = max(ha - top, 0.0); hb = max(hb - top, 0.0);
      wb = hb / (ha + hb); wa = 1.0 - wb;
    }
    col = tap(uGroundColor, gp * la.x, A.y, pdx * la.x, pdy * la.x, offs, bf).rgb * wa;
    if (two) col += tap(uGroundColor, gp * lb.x, B.y, pdx * lb.x, pdy * lb.x, offs, bf).rgb * wb;
    vec3 nh = na * wa + nb * wb;
    gNormalTs = vec3(nh.xy * 2.0 - 1.0, 1.0);
    gAo = mix(0.62, 1.0, smoothstep(0.0, 0.55, nh.b));
  #elif defined(GROUND_TEX)
    col = textureGrad(uGroundColor, vec3(gp * la.x, A.y), pdx * la.x, pdy * la.x).rgb * wa;
    if (two) col += textureGrad(uGroundColor, vec3(gp * lb.x, B.y), pdx * lb.x, pdy * lb.x).rgb * wb;
  #else
    col = uLayerColor[int(A.y)] * wa + uLayerColor[int(B.y)] * wb;
  #endif
  gRough = mix(la.y, lb.y, wb);

  float macro = (nBig.r - 0.5) * 0.5 + (nMid.r - 0.5) * 0.35 + (nBig.a - 0.5) * 0.2;
  col *= 1.0 + macro * 0.7;
  col *= mix(vec3(1.0), vec3(0.62, 0.62, 0.56), w5);                                  // dark, lichen-stained stones
  col = mix(col, col * vec3(0.92, 0.86, 0.78), w5 * smoothstep(0.4, 0.8, nMid.g));     // some browner than others
  col *= 1.0 - 0.22 * mask.r * (1.0 - bed);                                            // darker under the pines
  col *= 1.0 - 0.35 * smoothstep(0.15, 0.7, mask.g);                                   // damp ring around rocks
  col = mix(col, col * vec3(0.55, 0.62, 0.42), bed * 0.8);                             // green-brown film on the silt
  col = mix(col, col * vec3(0.78, 0.84, 0.66), smoothstep(0.1, -0.6, y) * (1.0 - bed) * 0.7); // algae on the pebbles
  col *= 1.0 - 0.35 * smoothstep(-0.2, -1.5, y);                                       // the lake floor is dark

  // the waterline: no surf on the lake, just a dark wet band and a little gloss
  float wetTop = 0.12 + (nMid.g - 0.5) * 0.1 + (nFine.b - 0.5) * 0.04;
  gWet = smoothstep(wetTop + 0.08, wetTop - 0.06, y);
  float damp = smoothstep(0.55, 0.15, y + (nMid.r - 0.5) * 0.3);
  gUnder = smoothstep(0.02, -0.12, y);
  col *= mix(vec3(1.0), vec3(0.66, 0.62, 0.56), damp);
  col *= mix(vec3(1.0), vec3(0.66, 0.66, 0.64), gWet * (1.0 - gUnder * 0.55));
  gRough = mix(gRough, 0.72, damp * 0.6);
  gRough = mix(gRough, 0.15 + 0.14 * nFine.r, gWet);
  gRough = mix(gRough, 0.95, gUnder);
  gNormalTs.xy *= 1.0 - 0.6 * gWet * (1.0 - gUnder);
  gAo = mix(gAo, 1.0, gWet * 0.6);

  diffuseColor.rgb = col;
}
`;

/**
 * @param {THREE.Texture} mask RGBA over [-MASK_HALF, MASK_HALF]: tree cover, rocks, sea grass, path
 *                        (style 'pine': over the square of maskArea instead, see splatPine)
 * @param {object} [places]  lawns and reefs, each a list of circles { x, z, r };
 *                           style: 'home' (default) or 'pine'; maskArea: { x, z, half } for 'pine'
 */
export function createTerrainMaterial(mask, places = {}) {
  places = { lawns: [], reefs: [], style: 'home', ...places };
  const pine = places.style === 'pine', area = places.maskArea ?? { x: 0, z: 0, half: MASK_HALF };
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0 });
  mat.name = 'ground';
  noiseTexture();
  fallbackTiles();
  const uMask = { value: mask };

  mat.defines = { ...mat.defines };
  mat.userData.sync = () => {
    const color = !!tex.color.value, detail = color && !!tex.normal.value && !isLow();
    if (!!mat.defines.GROUND_TEX === color && !!mat.defines.GROUND_DETAIL === detail) return;
    if (color) mat.defines.GROUND_TEX = 1; else delete mat.defines.GROUND_TEX;
    if (detail) mat.defines.GROUND_DETAIL = 1; else delete mat.defines.GROUND_DETAIL;
    mat.needsUpdate = true;
  };

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uTime: causticUniforms.uTime, uCaustic: tex.caustic, uNoise: tex.noise, uMask,
      uMaskArea: { value: new THREE.Vector3(area.x, area.z, 1 / (2 * area.half)) },
      uGroundColor: tex.color, uGroundNormal: tex.normal,
      uLayer: { value: LAYERS.map((l) => new THREE.Vector2(1 / l.tile, l.rough)) },
      uLayerColor: { value: LAYERS.map((l) => new THREE.Color(...l.color)) },
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNrm;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vWPos = (modelMatrix * vec4(position, 1.0)).xyz;
        vWNrm = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}\nuniform vec3 uMaskArea;`)
      .replace(AFTER_LIGHTS, `${AFTER_LIGHTS}\n${CAUSTIC_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${pine ? splatPine : splat(places)}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', `
        vec3 gN = normalize(vWNrm);
        gN = normalize(vec3(gN.x + gNormalTs.x * gN.y, gN.y, gN.z - gNormalTs.y * gN.y)); // texture "up" is -z
        normal = normalize((viewMatrix * vec4(gN, 0.0)).xyz);`)
      .replace('#include <aomap_fragment>', `
        reflectedLight.indirectDiffuse *= gAo;
        reflectedLight.indirectSpecular *= gAo * (1.0 - gUnder);
        reflectedLight.directSpecular *= 1.0 - gUnder;
        reflectedLight.directDiffuse *= causticLight(vWPos, causticSun());`);
  };
  mat.customProgramCacheKey = () => `ground${pine ? '-pine' : ''}${mat.defines.GROUND_TEX ? 1 : 0}${mat.defines.GROUND_DETAIL ? 1 : 0}`;

  materials.add(mat);
  // the textures its shader reads, for sending to the graphics card ahead of time (RenderPipeline.uploadTextures)
  mat.userData.textures = () => [tex.color.value, tex.normal.value, tex.caustic.value, tex.coral.value, tex.noise.value];
  mat.userData.sync();
  Quality.on('foliage', () => {
    loadTerrainTextures();
    for (const t of [tex.color.value, tex.normal.value]) {
      // the pixel data is gone after the first upload, so sharpness only changes before it
      if (t && t.image.data && t.anisotropy !== anisotropy()) t.anisotropy = anisotropy();
    }
    mat.userData.sync();
  });
  mat.addEventListener('dispose', () => materials.delete(mat));
  return mat;
}
