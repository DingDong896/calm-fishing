import * as THREE from 'three';
import { addWind, updateWind, windUniforms } from './wind.js';
import { Quality } from '../render/Quality.js';
import { loadGLTF, beginLoadTask } from '../core/loadModel.js';

/**
 * Trees, bushes and rocks in three levels of detail.
 *
 *   near    the full model: every twig, curved leaf cards
 *   middle  the same plant with fewer, larger cards. It also casts the shadows at every distance
 *   far     one flat picture that turns to the viewer (8 views around each plant, all plants in one draw)
 *
 * Each plant variant is a PlantSet: a list of instances, sorted into the levels a few times per
 * second. Where two levels meet, both are drawn and one dissolves into the other in the shader, so
 * nothing pops. A PlantSet answers setMatrixAt(i, m) / getMatrixAt(i, m) / instanceMatrix.needsUpdate
 * like an InstancedMesh, which is what Forestry.js uses to shake, fell and regrow a tree: the set
 * remembers the matrix whatever level the tree is drawn with.
 *
 * All leaves and bark share one texture array (tools/foliage-pack.mjs), so a whole variant is one
 * draw call. Vertex attributes `_veg` and `_sway` are described in tools/blender/treelab.py.
 * Safe to import in Node: nothing here touches the DOM until loadFoliage() is called.
 */

/** Where the levels meet, in metres for a plant of scale 1: near|middle and middle|far. */
const RANGES = {
  low:    { tree: [7, 30],   bush: [5, 20],  rock: [9] },
  medium: { tree: [9, 44],   bush: [7, 30],  rock: [16] },
  high:   { tree: [28, 85],  bush: [20, 60], rock: [34] },
  ultra:  { tree: [48, 140], bush: [34, 95], rock: [60] },
};
const REFRESH = 0.2;       // seconds between two sortings
const FAR_VIEWS = 8;
const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();

// ------------------------------------------------------------------------------------ loading

const LAYERS = ['leaf0', 'leaf1', 'leaf2', 'leaf3', 'bark4', 'bark5', 'bark6', 'bark7'];
/** { models: Map(name -> { geometry, info }), col, nrm, farCol, farNrm } or null until loaded */
export const FOLIAGE = { ready: false, models: new Map(), col: null, nrm: null, farCol: null, farNrm: null };

async function bitmap(url) {
  const r = await fetch(url);
  if (!r.ok || (r.headers.get('content-type') || '').includes('html')) throw new Error(`Could not fetch ${url}`);
  return createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

/** Files -> one 2D array texture. */
async function textureArray(urls, size, srgb, task) {
  const data = new Uint8Array(size * size * 4 * urls.length);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  const images = await Promise.all(urls.map(bitmap));
  images.forEach((img, i) => {
    g.drawImage(img, 0, 0, size, size);
    data.set(g.getImageData(0, 0, size, size).data, size * size * 4 * i);
    img.close();
    task.update((i + 1) / urls.length);
  });
  const t = new THREE.DataArrayTexture(data, size, size, urls.length);
  t.format = THREE.RGBAFormat;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 2;
  t.needsUpdate = true;
  return t;
}

async function picture(url, srgb) {
  const t = new THREE.Texture(await bitmap(url));
  t.flipY = false;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 2;
  t.needsUpdate = true;
  return t;
}

/** Plain float positions/normals with the node transform applied (quantized files carry one). */
export function bakedGeometry(mesh) {
  const src = mesh.geometry, g = new THREE.BufferGeometry();
  mesh.updateMatrixWorld();
  for (const [name, a] of Object.entries(src.attributes)) {
    if (name.startsWith('_')) { g.setAttribute(name, a); continue; }
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
  }
  g.setIndex(src.index);
  g.applyMatrix4(mesh.matrixWorld);
  return g;
}

/**
 * Download the tree models and their textures. Resolves to false (with a warning) when something is
 * missing; the plants then use simple built-in shapes.
 */
export async function loadFoliage({ base = import.meta.env?.BASE_URL ?? '/', size = 1024 } = {}) {
  const task = beginLoadTask('foliage');
  try {
    const dir = `${base}textures/foliage/`;
    const [gltf, col, nrm, farCol, farNrm] = await Promise.all([
      loadGLTF(`${base}models/trees.glb`),
      textureArray(LAYERS.map((n) => `${dir}${n}_c.webp`), size, true, task),
      textureArray(LAYERS.map((n) => `${dir}${n}_n.jpg`), size, false, task),
      picture(`${dir}far_c.webp`, true),
      picture(`${dir}far_n.jpg`, false),
    ]);
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (o.isMesh) FOLIAGE.models.set(o.name, { geometry: bakedGeometry(o), info: { ...o.userData, ...(o.parent?.userData || {}) } });
    });
    Object.assign(FOLIAGE, { col, nrm, farCol, farNrm, ready: FOLIAGE.models.size > 0 });
  } catch (e) {
    console.warn('Tree models not loaded, using simple trees', e);
  }
  task.end();
  return FOLIAGE.ready;
}

// ------------------------------------------------------------------------------------ shaders

/** Shared by every plant material. */
const U = {
  uVegCol: { value: null }, uVegNrm: { value: null }, uFarCol: { value: null }, uFarNrm: { value: null },
  uViewPos: { value: new THREE.Vector3() },
  uVegGlow: { value: 1 },
  ...windUniforms,
};

const FADE_VERT = /* glsl */`
uniform vec3 uViewPos;
uniform vec4 uFade;      // fades in between x..y and out between z..w (metres from the viewer)
flat varying vec2 vFade;
flat varying vec3 vVegTint;
float vegHash(vec2 p) { return fract(sin(dot(p, vec2(41.31, 289.17))) * 45758.5453); }
void vegFade(vec3 root, float size) {
  float d = distance(uViewPos, root) / max(0.35, size);
  vFade = vec2(clamp((d - uFade.x) / (uFade.y - uFade.x), 0.0, 1.0), clamp((d - uFade.z) / (uFade.w - uFade.z), 0.0, 1.0));
  float h = vegHash(floor(root.xz * 7.0));
  vVegTint = mix(vec3(1.10, 1.0, 0.82), vec3(0.88, 0.98, 1.04), h) * (0.88 + 0.24 * fract(h * 7.3));
}
`;
const FADE_FRAG = /* glsl */`
flat varying vec2 vFade;
flat varying vec3 vVegTint;
`;
const PLANT_VERT = /* glsl */`
attribute vec4 _veg;
attribute vec4 _sway;
varying vec4 vVeg;
varying vec2 vVegUv;
`;
const PLANT_MOVE = /* glsl */`
  vVeg = vec4(floor(_veg.x * 255.0 / 16.0 + 0.5), _veg.yzw);
  vVegUv = uv;
  vec3 vegRoot = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  float vegScale = length(instanceMatrix[1].xyz);
  #ifdef VEG_WIND
  {
    vec3 at = mat3(instanceMatrix) * position + vegRoot;
    vec3 push = windSway(vegRoot + vec3(_sway.y * 1.7, 0.0, _sway.y * 2.9), _sway.x * 0.85, _sway.y);
    if (_veg.w > 0.0) push += windFlutter(at, _veg.w * 0.014, _sway.y);
    transformed += windToLocal(push * vegScale, instanceMatrix);
  }
  #endif
`;
const ALPHA_FRAG = /* glsl */`
uniform mediump sampler2DArray uVegCol;
uniform mediump sampler2DArray uVegNrm;
varying vec4 vVeg;
varying vec2 vVegUv;
`;
/** Sunlight that comes through the leaves, added to the normal lighting (so it is shadowed too). */
const GLOW_FRAG = /* glsl */`
uniform float uVegGlow;
vec3 vegGlow = vec3(0.0);
void RE_Direct_Veg( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  float away = clamp(0.5 - 0.7 * dot(geometryNormal, directLight.direction), 0.0, 1.0);
  float into = pow(clamp(dot(-geometryViewDir, directLight.direction), 0.0, 1.0), 4.0);
  reflectedLight.directDiffuse += directLight.color * vegGlow * (away * 0.45 + into * 0.35) * uVegGlow * RECIPROCAL_PI;
}
#undef RE_Direct
#define RE_Direct RE_Direct_Veg
`;

/** Reflections of the sky on leaves cost a lot and show little: only close up on the higher settings. */
const LIGHT_MAPS = /* glsl */`
#if defined( VEG_SPEC ) || !defined( USE_ENVMAP )
#include <lights_fragment_maps>
#else
iblIrradiance += getIBLIrradiance( geometryNormal );
#endif
`;

function patch(shader, vertexPars, move, fragPars, map, rough, normal) {
  const swap = (s, a, b) => { if (!s.includes(a)) console.warn('plant shader: missing', a); return s.replace(a, b); };
  let v = shader.vertexShader, f = shader.fragmentShader;
  v = swap(v, '#include <begin_vertex>', `#include <begin_vertex>\n${move}`);
  v = swap(v, 'void main() {', `${vertexPars}\nvoid main() {`);
  f = swap(f, '#include <map_fragment>', map);
  if (rough) f = swap(f, '#include <roughnessmap_fragment>', rough);
  if (normal) f = swap(f, '#include <normal_fragment_begin>', normal);
  if (normal) f = swap(f, '#include <lights_fragment_maps>', LIGHT_MAPS);
  f = swap(f, 'void main() {', `${fragPars}\nvoid main() {`);
  shader.vertexShader = v; shader.fragmentShader = f;
  addWind(shader);
}

/**
 * Leaves and bark of the near and middle level, drawn in two steps: first only the outline of every leaf
 * into the depth buffer (`outline`, very cheap), then the lit picture exactly where that left something
 * visible. A crown is twenty leaves deep, so lighting each pixel once instead of for every layer is most of
 * the cost. Both steps must run the same vertex code, hence one function for the two.
 */
function plantMaterial(fade, outline = false) {
  const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 1 });
  mat.defines.VEG_WIND = '';
  if (outline) { mat.defines.VEG_OUTLINE = ''; mat.alphaTest = 0.42; mat.alphaToCoverage = true; mat.colorWrite = false; }
  else { mat.depthFunc = THREE.EqualDepth; mat.depthWrite = false; }
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U, { uFade: fade });
    patch(shader, PLANT_VERT + FADE_VERT, `${PLANT_MOVE}
      vegFade(vegRoot, vegScale);
      // between two levels the leaf cards change over one by one: a card that belongs to the other
      // level shrinks to nothing (the phase is the same for all corners of a card)
      if (_sway.y >= vFade.x && vFade.x < 1.0 || _sway.y < vFade.y) transformed = vec3(0.0);`, ALPHA_FRAG + FADE_FRAG + GLOW_FRAG, /* glsl */`
      vec3 vegUvw = vec3(vVegUv, floor(vVeg.x + 0.5));
      bool vegLeaf = vVeg.w > 0.01; // bark, nuts and sawn wood do not flutter
      vec3 vegN = texture(uVegNrm, vegUvw).rgb;
      #ifdef VEG_OUTLINE
      if (vegLeaf) diffuseColor.a = vegN.b;
      #include <alphatest_fragment>
      gl_FragColor = vec4(0.0, 0.0, 0.0, diffuseColor.a);
      return;
      #endif
      vec3 vegC = texture(uVegCol, vegUvw).rgb;
      float vegShade = vVeg.y;
      if (vegLeaf) {
        // every spray of leaves has its own mix of young yellow-green and old blue-green
        vec3 vary = mix(vec3(1.14, 1.04, 0.78), vec3(0.84, 0.93, 0.98), vVeg.z) * vVegTint;
        vegC *= mix(vary, vec3(1.0), smoothstep(0.02, 0.30, vegC.b - vegC.g * 0.55)); // flowers keep their own colour
        vegC *= 0.60 + 0.40 * vegShade;
        vegGlow = vegC * vec3(1.45, 1.35, 0.55) * vegShade;
      } else vegC *= vegShade * (0.45 + 0.55 * vegN.b);
      diffuseColor.rgb *= vegC;`, /* glsl */`
      float roughnessFactor = vegLeaf ? (vegUvw.z < 0.5 || vegUvw.z > 2.5 ? 0.58 : 0.72) : 0.92;`, /* glsl */`
      float faceDirection = 1.0;
      vec3 normal = normalize(vNormal); // points out of the crown, whichever side of the leaf we see
      #ifdef VEG_DETAIL
      {
        vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
        vec2 st0 = dFdx(vVegUv), st1 = dFdy(vVegUv);
        vec3 q1p = cross(q1, normal), q0p = cross(normal, q0);
        vec3 T = q1p * st0.x + q0p * st1.x, B = q1p * st0.y + q0p * st1.y;
        float det = max(dot(T, T), dot(B, B)), s = det == 0.0 ? 0.0 : inversesqrt(det);
        vec2 tn = (vegN.rg * 2.0 - 1.0) * (vegLeaf ? 0.55 : 1.15);
        normal = normalize(normal + (T * tn.x - B * tn.y) * s);
      }
      #endif
      vec3 nonPerturbedNormal = normal;`);
    // the sky reaches the inside of the crown less than the outside
    shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `
      { float open = vegLeaf ? 0.34 + 0.66 * vegShade : 0.45 + 0.55 * vegShade;
        // leaves seen from below let the sky through: more light, and more yellow-green
        float under = vegLeaf ? max(0.0, -dot(normal, viewMatrix[1].xyz)) + 0.25 : 0.0;
        reflectedLight.indirectDiffuse *= open * (1.0 + vec3(1.25, 1.35, 0.45) * under); reflectedLight.indirectSpecular *= open * open * (vegLeaf ? 0.6 : 0.5); }`);
  };
  mat.customProgramCacheKey = () => 'plant';
  return mat;
}

/** Shadows with leaf-shaped gaps. */
function plantDepthMaterial(wind) {
  const mat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  mat.defines = wind ? { VEG_WIND: '' } : {};
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    patch(shader, PLANT_VERT, PLANT_MOVE, ALPHA_FRAG, /* glsl */`
      { vec3 uvw = vec3(vVegUv, floor(vVeg.x + 0.5));
        if (vVeg.w > 0.01 && texture(uVegNrm, uvw).b < 0.42) discard; }`);
  };
  mat.customProgramCacheKey = () => 'plant-depth';
  return mat;
}

/** The far pictures: one quad per plant that turns to the viewer around its trunk. */
function farMaterial(fade) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, alphaTest: 0.40, alphaToCoverage: true });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U, { uFade: fade });
    patch(shader, `attribute vec4 aFar;\nvarying vec4 vFarUv;\nvarying float vFarMix;\nvarying float vFarY;\nflat varying vec3 vFarSide;\nflat varying vec3 vFarFront;\n${FADE_VERT}`, /* glsl */`
      vec3 vegRoot = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
      float vegScale = length(instanceMatrix[1].xyz);
      vec2 to = normalize(uViewPos.xz - vegRoot.xz + vec2(1e-4));
      vFarFront = vec3(to.x, 0.0, to.y); vFarSide = vec3(to.y, 0.0, -to.x);
      // which of the pictures around the plant we are looking at
      float turn = atan(dot(normalize(instanceMatrix[0].xyz), vFarFront), dot(normalize(instanceMatrix[2].xyz), vFarFront)) / 6.2831853 * ${FAR_VIEWS.toFixed(1)};
      float k0 = floor(turn); vFarMix = smoothstep(0.42, 0.58, turn - k0);
      vec2 tile = vec2(position.x + 0.5, 1.0 - position.y);
      vFarY = position.y;
      vFarUv = vec4((mod(k0, ${FAR_VIEWS.toFixed(1)}) + tile.x) / ${FAR_VIEWS.toFixed(1)}, (aFar.x + tile.y) / aFar.w,
                    (mod(k0 + 1.0, ${FAR_VIEWS.toFixed(1)}) + tile.x) / ${FAR_VIEWS.toFixed(1)}, (aFar.x + tile.y) / aFar.w);
      vec2 push = windPush(vegRoot.xz) * position.y * position.y * 0.10;
      transformed = windToLocal(vFarSide * (position.x * aFar.y * vegScale) + vec3(push.x, (position.y * aFar.y + aFar.z) * vegScale, push.y), instanceMatrix);
      vegFade(vegRoot, vegScale);`,
    `uniform sampler2D uFarCol;\nuniform sampler2D uFarNrm;\nvarying vec4 vFarUv;\nvarying float vFarMix;\nvarying float vFarY;\nflat varying vec3 vFarSide;\nflat varying vec3 vFarFront;\n${FADE_FRAG}${GLOW_FRAG}`, /* glsl */`
      // comes in pixel by pixel while the leaf cards of the middle level go
      if (vFade.x < 1.0 && fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= vFade.x) discard;
      vec4 farN = mix(texture2D(uFarNrm, vFarUv.xy), texture2D(uFarNrm, vFarUv.zw), vFarMix);
      vec3 vegC = mix(texture2D(uFarCol, vFarUv.xy).rgb, texture2D(uFarCol, vFarUv.zw).rgb, vFarMix);
      vegC *= mix(vVegTint, vec3(1.0), smoothstep(0.02, 0.30, vegC.b - vegC.g * 0.55));
      float bark = smoothstep(0.0, 0.02, min(vegC.r - vegC.g, vegC.g - vegC.b)); // brown: no light comes through it
      diffuseColor.rgb *= vegC * mix(0.92, 0.62, bark); diffuseColor.a = farN.b * 1.10;
      vegGlow = vegC * vec3(1.3, 1.25, 0.6) * 0.30 * (1.0 - bark);`, '', /* glsl */`
      float faceDirection = 1.0;
      vec2 fn = farN.rg * 2.0 - 1.0;
      vec3 farW = vFarSide * fn.x + vec3(0.0, fn.y, 0.0) + vFarFront * sqrt(max(0.04, 1.0 - dot(fn, fn)));
      vec3 normal = normalize((viewMatrix * vec4(farW, 0.0)).xyz);
      vec3 nonPerturbedNormal = normal;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `
      reflectedLight.indirectDiffuse *= 0.62 + 0.25 * vFarY; reflectedLight.indirectSpecular *= 0.3;`)
      // no shadow map on the flat picture; the side away from the sun is dark enough through its normals
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness;');
  };
  mat.customProgramCacheKey = () => 'plant-far';
  return mat;
}

// ------------------------------------------------------------------------------------ levels

const NEVER = 1e6;

/** One variant (or one rock shape): its instances and the meshes that draw them. */
export class PlantSet {
  constructor(system, { name, items, near, mid, caster = mid, far = null, range, materials, depth = null, radius = 4, shadow = true }) {
    const n = items.length;
    this.system = system; this.name = name; this.count = n; this.range = range; this.far = far; this.radius = radius;
    this.matrices = new Float32Array(n * 16);
    this._dist = new Float32Array(n);                                // distance to the viewer / size; -1 = not standing
    this._order = Uint16Array.from({ length: n }, (_, i) => i);      // closest first
    this.colors = new Float32Array(n * 3).fill(1);
    this.dirty = true;
    const set = this;
    /** so `tree.mesh.instanceMatrix.needsUpdate = true` works as with an InstancedMesh */
    this.instanceMatrix = { set needsUpdate(v) { if (v) set.dirty = true; } };
    const c = new THREE.Color();
    items.forEach((it, i) => {
      composeItem(_m, it).toArray(this.matrices, i * 16);
      c.set(it.color || '#ffffff').toArray(this.colors, i * 3);
    });
    const box = this._bounds();
    const make = (geo, mat, level) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      m.name = `${name}-${level}`;
      m.setColorAt(0, c.set('#ffffff'));
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.count = 0; m.boundingSphere = box; m.castShadow = false; m.receiveShadow = true;
      m.userData.noShadow = true; // PostFX.shadows() must not switch casting on: the shadow mesh does it
      system.group.add(m);
      return m;
    };
    this.near = make(near, materials.near, 'near');
    this.mid = make(mid, materials.mid, 'mid');
    this.midOnly = 0;
    // the depth outlines use the very same instances
    const outline = (m, mat) => {
      if (!mat) return null;
      const o = make(m.geometry, mat, 'outline');
      o.instanceMatrix = m.instanceMatrix; o.instanceColor = m.instanceColor; o.receiveShadow = m.receiveShadow;
      return o;
    };
    this.nearOutline = outline(this.near, materials.nearOutline); this.midOutline = outline(this.mid, materials.midOutline);
    // mirror images in the water skip the near level; the middle one then also draws the close plants
    for (const m of [this.near, this.nearOutline]) if (m) m.onBeforeRender = (r, s, cam) => { m.count = system.isMain(cam) ? this.nearCount : 0; };
    for (const m of [this.mid, this.midOutline]) if (m) m.onBeforeRender = (r, s, cam) => { m.count = system.isMain(cam) ? this.midOnly : this.midAll; };
    this.nearCount = this.midAll = 0;
    if (shadow) {
      // a caster that only exists in the shadow maps: it has no instances while the picture is drawn
      const sh = this.shadow = make(caster, materials.mid, 'shadow');
      sh.castShadow = true; sh.receiveShadow = false;
      if (depth) sh.customDepthMaterial = depth;
      this.casters = this.castersClose = 0;
      sh.onBeforeShadow = (r, o, cam, shadowCam) => { sh.count = system.closeShadow(shadowCam) ? this.castersClose : this.casters; };
      sh.onBeforeRender = () => { sh.count = 0; };
    }
  }

  setMatrixAt(i, m) { m.toArray(this.matrices, i * 16); this.dirty = true; }
  getMatrixAt(i, m) { return m.fromArray(this.matrices, i * 16); }

  _bounds() {
    const b = new THREE.Box3(), M = this.matrices;
    for (let i = 0; i < this.count; i++) b.expandByPoint(_v.fromArray(M, i * 16 + 12));
    if (b.isEmpty()) b.expandByPoint(_v.set(0, 0, 0));
    b.expandByScalar(this.radius * 1.6);
    return b.getBoundingSphere(new THREE.Sphere());
  }

  _put(mesh, k, i) {
    const M = this.matrices, C = this.colors, a = mesh.instanceMatrix.array, c = mesh.instanceColor.array;
    for (let j = 0; j < 16; j++) a[k * 16 + j] = M[i * 16 + j];
    c[k * 3] = C[i * 3]; c[k * 3 + 1] = C[i * 3 + 1]; c[k * 3 + 2] = C[i * 3 + 2];
  }

  _flush(mesh) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }

  /** Sort the instances into the levels for the current viewer. */
  sort() {
    this.dirty = false;
    const M = this.matrices, view = this.system.view, R = this.range, sys = this.system, n = this.count;
    const D = this._dist, O = this._order;
    for (let i = 0; i < n; i++) {
      const o = i * 16, size = Math.hypot(M[o + 4], M[o + 5], M[o + 6]);
      D[i] = size < 0.01 ? -1 : Math.hypot(M[o + 12] - view.x, M[o + 13] - view.y, M[o + 14] - view.z) / Math.max(0.35, size); // -1: chopped down
    }
    // closest first, so the depth test throws away the leaves behind them (the order hardly changes: insertion sort)
    for (let a = 1; a < n; a++) { const i = O[a]; let b = a - 1; while (b >= 0 && D[O[b]] > D[i]) { O[b + 1] = O[b]; b--; } O[b + 1] = i; }
    let near = 0, mid = 0, first = 1e3;
    for (let k = 0; k < n; k++) {
      const i = O[k], d = D[i];
      if (d < 0) continue;
      first = Math.min(first, d);
      if (d < R.near[1] + 1) this._put(this.near, near++, i);
      if (d > R.near[0] - 1 && d < R.far[1] + 1) this._put(this.mid, mid++, i);
      if (this.far && d > R.far[0] - 1) sys.putFar(this, i);
    }
    this.nearCount = near; this.midOnly = mid;
    this.near.renderOrder = -2 + first * 1e-4; this.mid.renderOrder = -1 + first * 1e-4; // close plants before everything else
    if (this.nearOutline) { this.nearOutline.renderOrder = this.near.renderOrder - 2; this.midOutline.renderOrder = this.mid.renderOrder - 2; }
    // after the plants the middle level really draws: the closest ones, for mirror images only
    for (let k = 0; k < n; k++) {
      const i = O[k];
      if (D[i] >= 0 && D[i] <= R.near[0] - 1 && mid < n) this._put(this.mid, mid++, i);
    }
    this.midAll = mid;
    this._flush(this.near); this._flush(this.mid);
    if (!this.shadow) return;
    // shadow casters: the ones inside the sharp shadow box first
    let k = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const o = i * 16;
        if (D[i] < 0) continue;
        if (sys.inCloseShadow(M[o + 12], M[o + 13], M[o + 14], this.radius * 1.5) === (pass === 0)) this._put(this.shadow, k++, i);
      }
      if (pass === 0) this.castersClose = k;
    }
    this.casters = k;
    this._flush(this.shadow);
  }
}

export function composeItem(m, it) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(it.rx || 0, it.ry || 0, it.rz || 0));
  return m.compose(new THREE.Vector3(it.x, it.y, it.z), q, new THREE.Vector3(it.sx ?? it.s ?? 1, it.sy ?? it.s ?? 1, it.sz ?? it.s ?? 1));
}

/** All plants and rocks of the island. */
export class VegetationLOD {
  constructor(group) {
    this.group = group;
    this.sets = [];
    this.camera = null;
    this.view = U.uViewPos.value;
    this._last = new THREE.Vector3(1e9, 0, 0);
    this._t = 0;
    this._shadowCam = null;
    this._shadowView = new THREE.Matrix4();
    this.kinds = {}; // 'tree' | 'bush' -> { range, materials, depth }
    if (FOLIAGE.ready) {
      U.uVegCol.value = FOLIAGE.col; U.uVegNrm.value = FOLIAGE.nrm; U.uFarCol.value = FOLIAGE.farCol; U.uFarNrm.value = FOLIAGE.farNrm;
      this.depthMaterial = plantDepthMaterial(true);
    }
    this.ranges = { tree: { near: [0, 1], far: [0, 1] }, bush: { near: [0, 1], far: [0, 1] }, rock: { near: [0, 1], far: [NEVER, NEVER + 1] } };
    this.fades = { tree: null, bush: null };
    this.materials = {};
    for (const k of ['tree', 'bush']) {
      const fade = this.fades[k] = { near: { value: new THREE.Vector4() }, mid: { value: new THREE.Vector4() }, far: { value: new THREE.Vector4() } };
      if (FOLIAGE.ready) this.materials[k] = {
        near: plantMaterial(fade.near), mid: plantMaterial(fade.mid),
        nearOutline: plantMaterial(fade.near, true), midOutline: plantMaterial(fade.mid, true),
      };
    }
    this._off = Quality.on('foliage', (v) => this.setLevel(v));
    this._off2 = Quality.on('postfx', () => this._edges());
  }

  setLevel(level) {
    const R = RANGES[level] || RANGES.medium;
    for (const k of ['tree', 'bush', 'rock']) {
      const a = R[k][0], b = R[k][1] ?? NEVER, wa = 1 + a * 0.16, wb = 2 + (R[k][1] ?? 0) * 0.14, r = this.ranges[k];
      r.near[0] = a - wa; r.near[1] = a;
      r.far[0] = b - wb; r.far[1] = b;
      const f = this.fades[k];
      if (!f) continue;
      f.near.value.set(-2, -1, r.near[0], r.near[1]);
      f.mid.value.set(r.near[0], r.near[1], r.far[0], r.far[1]);
      f.far.value.set(r.far[0], r.far[1], NEVER, NEVER + 1);
    }
    const low = level === 'low', rich = level === 'high' || level === 'ultra';
    const define = (m, key, on) => { if (!m || (key in m.defines) === on) return; if (on) m.defines[key] = ''; else delete m.defines[key]; m.needsUpdate = true; };
    for (const m of Object.values(this.materials)) {
      define(m.near, 'VEG_DETAIL', !low); define(m.mid, 'VEG_DETAIL', rich); define(m.near, 'VEG_SPEC', rich);
    }
    define(this.depthMaterial, 'VEG_WIND', rich); // moving shadows
    this.refresh();
  }

  /** Soft leaf edges need a picture with several samples per pixel: only the High and Ultra film look has them. */
  _edges() {
    const soft = Quality.get('postfx') === 'high' || Quality.get('postfx') === 'ultra';
    for (const m of this._leafy()) if (m.alphaToCoverage !== soft) { m.alphaToCoverage = soft; m.needsUpdate = true; }
  }
  _leafy() {
    const far = this.farMeshes ? Object.values(this.farMeshes).map((m) => m.material) : [];
    return [...Object.values(this.materials).flatMap((m) => [m.nearOutline, m.midOutline]), ...far];
  }

  /** Re-sort everything on the next update. */
  refresh() { this._last.set(1e9, 0, 0); }

  add(options) { const s = new PlantSet(this, options); this.sets.push(s); return s; }

  /** A leafy plant: `name` is the model name in trees.glb without its _0 / _1. Returns null when not loaded. */
  addPlant(kind, name, items, shadow = true) {
    const a = FOLIAGE.models.get(`${name}_0`), b = FOLIAGE.models.get(`${name}_1`);
    if (!FOLIAGE.ready || !a || !b) return null;
    return this.add({ name, items, near: a.geometry, mid: b.geometry, far: a.info, range: this.ranges[kind], materials: this.materials[kind], depth: this.depthMaterial, radius: Math.max(a.info.height, a.info.radius), shadow, kind });
  }

  /** Call once after the last add(): makes the shared far meshes. */
  finish() {
    if (!FOLIAGE.ready) return;
    const quad = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    const rows = Math.round(FOLIAGE.farCol.image.height / (FOLIAGE.farCol.image.width / FAR_VIEWS));
    this.farMeshes = {};
    for (const k of ['tree', 'bush']) {
      const sets = this.sets.filter((s) => s.far && s.range === this.ranges[k]), n = sets.reduce((a, s) => a + s.count, 0);
      if (!n) continue;
      const geo = quad.clone(), m = new THREE.InstancedMesh(geo, farMaterial(this.fades[k].far), n);
      geo.setAttribute('aFar', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage));
      m.name = `${k}-far`; m.count = 0; m.frustumCulled = false; m.castShadow = false; m.receiveShadow = false;
      m.userData.noShadow = true;
      m.setColorAt(0, new THREE.Color(1, 1, 1));
      this.group.add(m);
      this.farMeshes[k] = m;
      for (const s of sets) { s.farMesh = m; s.farRow = [s.far.row, s.far.size, s.far.y0, rows]; }
    }
    this._edges();
  }

  putFar(set, i) {
    const m = set.farMesh;
    if (!m) return;
    const k = m.count++;
    set._put(m, k, i);
    m.geometry.attributes.aFar.array.set(set.farRow, k * 4);
  }

  isMain(cam) { return !this.camera || cam === this.camera; }
  closeShadow(cam) {
    if (cam.right > 60) return false;
    this._shadowCam = cam;
    return true;
  }

  inCloseShadow(x, y, z, r) {
    const c = this._shadowCam;
    if (!c) return true;
    _v2.set(x, y + r * 0.5, z).applyMatrix4(c.matrixWorldInverse);
    const m = r + 5; // some margin: the box moves between two sortings
    return _v2.x > c.left - m && _v2.x < c.right + m && _v2.y > c.bottom - m && _v2.y < c.top + m;
  }

  update(dt, t) {
    updateWind(t);
    if (this.camera) this.view.setFromMatrixPosition(this.camera.matrixWorld);
    this._t -= dt;
    let all = this._t <= 0 && this._last.distanceToSquared(this.view) > 0.25;
    if (this._last.distanceToSquared(this.view) > 9) all = true; // a jump: don't wait
    let some = false;
    for (const s of this.sets) if (s.dirty) some = true;
    if (!all && !some) return;
    if (all) { this._t = REFRESH; this._last.copy(this.view); }
    if (this.farMeshes) for (const k in this.farMeshes) this.farMeshes[k].count = 0;
    for (const s of this.sets) s.sort();
    if (this.farMeshes) for (const k in this.farMeshes) {
      const m = this.farMeshes[k];
      m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; m.geometry.attributes.aFar.needsUpdate = true;
    }
  }
}
