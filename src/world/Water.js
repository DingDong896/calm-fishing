import * as THREE from 'three';
import { homeHeightAt, WATER_LEVEL, HOME_HALF } from './terrain.js';
import { PINE_ISLE, pineHeightAt } from './pineIsle.js';
import { MAX_DEPTH, waveGLSL } from './waves.js';
import { SceneCopy, WaterReflection } from './WaterReflection.js';
import { LOOK_REGIONS, WATER_LOOKS, DEFAULT_LOOK } from '../data/waterLooks.js';
import { Quality } from '../render/Quality.js';

// The swell lives in waves.js (one table for the shader and for everything that floats).
// Re-exported here so existing imports (BoatMode, Ferry, Wildlife...) keep working.
export { waveAt, swellScale, waveSample } from './waves.js';

const DEPTH_HALF = HOME_HALF; // the depth map covers the whole home ground mesh
const DEPTH_RES = 512;
const ISLAND_R = 75; // everything tall enough to mirror from afar stands within this far of the centre
/** A second, smaller depth map around Pine Isle: centre, half size (m), texels along a side. */
const BED2 = { x: PINE_ISLE.x, z: PINE_ISLE.z, half: PINE_ISLE.reach + 2, res: 256 };
const ISLE2_R = 62;  // ... and the same for Pine Isle, around its own centre

/**
 * What each `water` setting switches on.
 *   tier     0 = see-through blending, sky reflection only (also used whenever post-processing is off)
 *            1 = looks through a copy of the picture (bent view of the bottom, real water depth around
 *                everything) and finds nearby shores for the reflection in that same copy
 *            2 = a real mirror image of the whole scene
 *   seg      grid cells along one side of the sea
 *   layers   how many ripple layers are summed
 *   mirror   size, samples and redraw rate of the mirror image; taps = blur samples when reading it
 */
const LEVELS = {
  simple:   { tier: 0, seg: 280, layers: 2, aniso: 2 },
  standard: { tier: 1, seg: 280, layers: 3, aniso: 4 },
  high:     { tier: 2, seg: 400, layers: 4, aniso: 12, mirror: { scale: 0.5, samples: 0, every: 2 }, taps: 3 },
  ultra:    { tier: 2, seg: 400, layers: 4, aniso: 16, mirror: { scale: 0.75, samples: 4, every: 1 }, taps: 5 },
};

/**
 * How the water is being drawn right now. `seeThrough` means solid things under water are part of the
 * picture the water looks at, so they must be drawn solid, before it (see fishing/SwimmingFish.js).
 * `under` means the camera itself is below the surface (set by render/Underwater.js).
 */
export const waterState = { seeThrough: false, under: false };

/**
 * The sea.
 *
 * Geometry: one grid, dense near the island and coarse far out, moved by the swell in waves.js.
 * Surface: layers of a tiling ripple map at different sizes, angles and speeds, strengthened and calmed
 * by slow wind patches so no repeat shows. Detail too small for a pixel isn't lost: it turns into
 * roughness, which is what stretches the sun into a broad glitter path far away.
 * Light: mirror reflection by angle, the sea bed dimmed and tinted by the water in between, and the
 * water's own colour growing with depth. All colours come from data/waterLooks.js: the default look
 * everywhere, blended per pixel toward the look of the first entry in LOOK_REGIONS around its circle
 * (the green lake water of Pine Isle), so the colour changes gradually as you sail over.
 * Depth: a map of the home island, and a second one around Pine Isle (see seaBed() in the shader).
 * Foam: bands that follow the depth contours and reach the beach in time with audio/Ambience.js.
 *
 * Hooks for other modules, on mesh.userData:
 *   uniforms        every uniform below, shared by all quality levels
 *   level           'simple' | 'standard' | 'high' | 'ultra', as currently drawn
 *   setLook(name)   use one look everywhere (null = by position, see LOOK_REGIONS)
 *   lookAt(x, z, out)  the look as it is drawn at a place (used for the view from under water)
 *   setWake(texture, x, z, size, strength)
 *                   a top-down field centred on x, z and `size` metres wide:
 *                   R = foam 0..1, G = churned-up water 0..1, BA = surface slope (dh/dx, dh/dz).
 *                   A float or half-float texture; world +x = +u, world +z = +v.
 *
 * This surface is front-sided, so it is invisible from below: render/Underwater.js draws the underside
 * from the same `geometry`, waveGLSL() and `uniforms`, and finds the exact drawn height with seaWarp().
 *   mirrorHide      objects the mirror image must leave out (the underside adds itself)
 *   resetCopy()     look again at how the picture's depth is stored before copying it
 */
export function createWater(renderer) {
  const aniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
  const tex = loadTextures(aniso);
  const v3 = () => ({ value: new THREE.Vector3() });
  const uniforms = {
    uTime: { value: 0 },
    uDepth: { value: bakeDepth(0, 0, DEPTH_HALF, DEPTH_RES, homeHeightAt) }, uHalf: { value: DEPTH_HALF },
    uDepth2: { value: bakeDepth(BED2.x, BED2.z, BED2.half, BED2.res, pineHeightAt) },
    uBed2: { value: new THREE.Vector3(BED2.x, BED2.z, BED2.half) },
    uRipple: tex.ripples, uFoamTex: tex.foam,
    // the look (and a second one for the region in LOOK_REGIONS[0], names ending in B)
    uAbsorb: v3(), uDeep: v3(), uDensity: v3(), uGlow: v3(), uReflectTint: v3(), uFoamColor: v3(),
    uOffshore: v3(),                          // strength, from, to
    uSurface: { value: new THREE.Vector4() }, // ripple, patches, micro, refract
    uFoamAmount: { value: 1 }, uGlitter: { value: 0 },
    uAbsorbB: v3(), uDeepB: v3(), uDensityB: v3(), uGlowB: v3(), uReflectTintB: v3(), uFoamColorB: v3(),
    uOffshoreB: v3(), uSurfaceB: { value: new THREE.Vector4() }, uFoamAmountB: { value: 1 }, uGlitterB: { value: 0 },
    uLookArea: { value: new THREE.Vector4(0, 0, 0, 0) }, // x, z, r, 1 / fade (0 = no region)
    // the picture so far
    uScene: { value: null }, uSceneDepth: { value: null },
    uProj: { value: new THREE.Matrix4() }, uNearFar: { value: new THREE.Vector2(0.1, 1000) },
    // the mirror image
    uMirror: { value: null }, uMirrorMatrix: { value: new THREE.Matrix4() }, uMirrorOn: { value: 0 },
    // boat wake field (see setWake)
    uWake: { value: blankTexture() }, uWakeArea: { value: new THREE.Vector4(0, 0, 1, 0) }, // x, z, 1 / size, strength
  };

  const materials = {}, geometries = {};
  const mesh = new THREE.Mesh();
  mesh.name = 'water';
  mesh.position.y = WATER_LEVEL;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = -1; // before smoke, glass and other see-through things above it

  const copy = new SceneCopy(), hide = [mesh];
  let mirror = null, fixedLook = null;
  let want = 'standard', level = '', canCopy = null, changed = false;

  const apply = () => {
    // looking through the picture needs post-processing's render target. Until a frame has shown
    // what we really get, trust the setting
    const sees = LEVELS[want].tier > 0 && !copy.broken && (canCopy ?? Quality.get('postfx') !== 'off');
    const next = sees ? want : 'simple';
    if (next === level) return;
    level = next;
    const L = LEVELS[level];
    waterState.seeThrough = L.tier > 0;
    mesh.material = materials[level] ||= makeMaterial(L, uniforms);
    mesh.geometry = geometries[L.seg] ||= seaGrid(L.seg);
    tex.setAnisotropy(Math.min(aniso, L.aniso));
    if (L.mirror) {
      mirror?.dispose();
      mirror = new WaterReflection({ ...L.mirror, level: WATER_LEVEL });
    } else {
      mirror?.dispose();
      mirror = null;
      uniforms.uMirror.value = null;
    }
    uniforms.uMirrorOn.value = 0;
    if (L.tier < 1) { copy.dispose(); uniforms.uScene.value = uniforms.uSceneDepth.value = null; }
  };

  mesh.onBeforeRender = (r, scene, camera) => {
    const usable = !!r.getRenderTarget();
    if (usable !== canCopy) { canCopy = usable; changed = true; } // switched at the start of the next frame
    writeLooks();
    if (LEVELS[level].tier < 1 || !usable) return;
    uniforms.uProj.value.copy(camera.projectionMatrix);
    uniforms.uNearFar.value.set(camera.near, camera.far);
    if (mirror) {
      mirror.render(r, scene, camera, hide);
      uniforms.uMirror.value = mirror.texture;
      uniforms.uMirrorMatrix.value.copy(mirror.matrix);
      uniforms.uMirrorOn.value = mirror.ready ? 1 : 0;
    }
    if (!copy.update(r)) changed = true;
    uniforms.uScene.value = copy.color;
    uniforms.uSceneDepth.value = copy.depth;
  };

  mesh.userData = {
    uniforms,
    get level() { return level; },
    mirrorHide: hide,
    /** The picture's depth buffer changed kind (post-processing added or dropped its depth texture). */
    resetCopy() { copy._rt = null; },
    setLook(name) { fixedLook = name ? WATER_LOOKS[name] ?? null : null; writeLooks(); },
    lookAt(x, z, out) {
      if (fixedLook) return blendLooks(fixedLook, fixedLook, 0, out);
      return blendLooks(WATER_LOOKS[DEFAULT_LOOK], regionLook() ?? WATER_LOOKS[DEFAULT_LOOK], regionWeight(x, z), out);
    },
    setWake(texture, x = 0, z = 0, size = 1, strength = 1) {
      uniforms.uWake.value = texture ?? blankTexture();
      uniforms.uWakeArea.value.set(x, z, 1 / size, texture ? strength : 0);
    },
    update(_dt, t) {
      uniforms.uTime.value = t;
      if (changed) { changed = false; apply(); }
    },
  };

  const regionLook = () => (fixedLook ? null : WATER_LOOKS[LOOK_REGIONS[0]?.look] ?? null);
  /** 0..1, how much of the region's look shows at a point: the same smoothstep as the shader. */
  const regionWeight = (x, z) => {
    const r = LOOK_REGIONS[0];
    if (!regionLook()) return 0;
    const u = Math.min(1, Math.max(0, 1 - (Math.hypot(x - r.x, z - r.z) - r.r) / Math.max(1e-3, r.fade)));
    return u * u * (3 - 2 * u);
  };
  function writeLooks() {
    writeLook(uniforms, fixedLook ?? WATER_LOOKS[DEFAULT_LOOK], '');
    const b = regionLook(), r = LOOK_REGIONS[0];
    if (b) { writeLook(uniforms, b, 'B'); uniforms.uLookArea.value.set(r.x, r.z, r.r, 1 / Math.max(1e-3, r.fade)); }
    else uniforms.uLookArea.value.set(0, 0, 0, 0);
  }
  writeLooks();
  Quality.on('water', (v) => { want = LEVELS[v] ? v : 'standard'; apply(); });
  Quality.on('postfx', () => { canCopy = null; apply(); }, { immediate: false });
  return mesh;
}

/** Put a look into the uniforms; s = '' for the main look, 'B' for the region's. */
function writeLook(u, L, s) {
  u['uAbsorb' + s].value.fromArray(L.absorb);
  u['uDeep' + s].value.fromArray(L.deep);
  u['uDensity' + s].value.fromArray(L.density);
  u['uGlow' + s].value.fromArray(L.glow);
  u['uReflectTint' + s].value.fromArray(L.reflectTint).multiplyScalar(L.reflect);
  u['uFoamColor' + s].value.fromArray(L.foamColor);
  u['uOffshore' + s].value.set(L.offshore, L.offshoreFrom, L.offshoreTo);
  u['uSurface' + s].value.set(L.ripple, L.patches, L.micro, L.refract);
  u['uFoamAmount' + s].value = L.foam;
  u['uGlitter' + s].value = L.glitter;
}

/** Like waterLooks.js blendLooks, but `reflect` is folded in the way writeLook() does it. */
function blendLooks(a, b, k, out) {
  for (const key in a) {
    const va = a[key], vb = b[key];
    if (typeof va === 'number') out[key] = va + (vb - va) * k;
    else { out[key] ||= [0, 0, 0]; for (let i = 0; i < va.length; i++) out[key][i] = va[i] + (vb[i] - va[i]) * k; }
  }
  return out;
}

/**
 * GLSL: the sea floor under a point from the two depth maps (home, then Pine Isle where its map
 * reaches): x = depth / MAX_DEPTH (0..1), y = signed depth in metres. Outside both, the edge of the
 * home map: the flat open sea floor, the same depth both maps have at their borders.
 */
const SEA_BED = /* glsl */`
vec2 seaBed(vec2 p) {
  vec2 a = textureLod(uDepth, (p + uHalf) / (2.0 * uHalf), 0.0).rg;
  vec2 q = (p - uBed2.xy) / (2.0 * uBed2.z) + 0.5;
  vec2 b = textureLod(uDepth2, q, 0.0).rg;
  return mix(a, b, step(abs(q.x - 0.5), 0.5) * step(abs(q.y - 0.5), 0.5));
}`;

/** Where grid line u (-1..1) of the sea lies, in metres from the centre (the same along x and z). */
export const seaWarp = (u) => 200 * u + 600 * u * u * u + 1600 * u ** 9;

/**
 * A square grid, about 1 m between points near the island and coarse far out, so the swell you see is
 * the same swell boats ride on (waveAt). It reaches 2.4 km out, well into the haze.
 */
export function seaGrid(seg) {
  const geo = new THREE.PlaneGeometry(2, 2, seg, seg);
  geo.rotateX(-Math.PI / 2); // position.xz is now the world plane
  geo.deleteAttribute('uv');
  const pa = geo.attributes.position;
  for (let i = 0; i < pa.count; i++) { pa.setX(i, seaWarp(pa.getX(i))); pa.setZ(i, seaWarp(pa.getZ(i))); }
  geo.computeBoundingSphere();
  return geo;
}

// ------------------------------------------------------------------------------------- the shader

const glf = (v) => (Number.isInteger(v) ? `${v}.0` : String(v));

/**
 * The ripple layers. size = metres per repeat of the map (which holds about five of its strongest
 * waves), angle = direction they run, slope = typical steepness, speed = m/s (short waves are slower).
 */
const RIPPLES = [
  { size: 13.0, angle: 0.50,  slope: 0.050, speed: 1.55, amp: 'amp.x' },
  { size: 3.7,  angle: -0.35, slope: 0.056, speed: 0.95, amp: 'amp.y' },
  { size: 1.37, angle: 1.05,  slope: 0.046, speed: 0.55, amp: 'amp.z' },
  { size: 7.9,  angle: 1.75,  slope: 0.036, speed: 1.20, amp: 'amp.y' },
];

function rippleGLSL(n) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const r = RIPPLES[i], c = glf(+Math.cos(r.angle).toFixed(5)), s = glf(+Math.sin(r.angle).toFixed(5));
    // the map's waves run along its +x: turn the position into that frame, and the slope back out of it
    out += `
  q = vec2(${c} * p.x + ${s} * p.y, ${c} * p.y - ${s} * p.x);
  tx = texture2D(uRipple, vec2(q.x - uTime * ${glf(r.speed)}, q.y) / ${glf(r.size)} + ${glf(0.37 * i)}).rgb;
  sl = (tx.rg * 2.0 - 1.0) * 4.0;
  a = ${glf(r.slope)} * ${r.amp};
  slope += a * vec2(${c} * sl.x - ${s} * sl.y, ${s} * sl.x + ${c} * sl.y);
  rough += a * a * max(tx.b * 9.0 - dot(sl, sl), 0.0);`;
  }
  // the layers left out still belong in the roughness
  let rest = 0;
  for (let i = n; i < RIPPLES.length; i++) rest += RIPPLES[i].slope ** 2;
  if (rest) out += `\n  rough += ${rest.toFixed(6)} * amp.y * amp.y;`;
  return out;
}

const VERT_PARS = /* glsl */`
uniform float uTime;
uniform sampler2D uDepth, uDepth2;
uniform float uHalf;
uniform vec3 uBed2;
varying vec3 vWaterPos;
varying vec3 vSwell; // height, slope x, slope z
uniform sampler2D uFoamTex;
varying vec3 vPlace;  // wind patches (big, small), depth of still water in metres
${waveGLSL({ time: 'uTime', depth: 'uDepth', half: 'uHalf' })}
${SEA_BED}
// things that only change over many metres are looked up here instead of for every pixel
vec3 placeAt(vec2 p) {
  float gap = 1.4 * (1.0 + dot(p, p) * 2e-4); // metres between grid points: anything finer would flicker
  float big = textureLod(uFoamTex, p / 173.0 + vec2(uTime * 0.0022, uTime * 0.0012), max(log2(gap * 2.96), 0.0)).b;
  float small = textureLod(uFoamTex, p.yx / 41.0 + vec2(-uTime * 0.006, uTime * 0.009), log2(gap * 12.5)).b;
  return vec3(big, small, seaBed(p).x * ${glf(MAX_DEPTH)});
}`;

const FRAG_PARS = /* glsl */`
uniform float uTime, uHalf, uFoamAmount, uGlitter;
uniform sampler2D uDepth, uDepth2, uRipple, uFoamTex, uWake;
uniform vec3 uBed2;
uniform vec3 uAbsorb, uDeep, uDensity, uGlow, uReflectTint, uFoamColor, uOffshore;
uniform vec4 uSurface, uWakeArea;
uniform float uFoamAmountB, uGlitterB;
uniform vec3 uAbsorbB, uDeepB, uDensityB, uGlowB, uReflectTintB, uFoamColorB, uOffshoreB;
uniform vec4 uSurfaceB, uLookArea;
// the look at this pixel: the main one blended toward the region's (see lookHere)
float wFoamAmount, wGlitter;
vec3 wAbsorb, wDeep, wDensity, wGlow, wReflectTint, wFoamColor, wOffshore;
vec4 wSurface;
void lookHere(vec2 p) {
  float u = clamp(1.0 - (distance(p, uLookArea.xy) - uLookArea.z) * uLookArea.w, 0.0, 1.0);
  float k = uLookArea.w > 0.0 ? u * u * (3.0 - 2.0 * u) : 0.0;
  wAbsorb = mix(uAbsorb, uAbsorbB, k); wDeep = mix(uDeep, uDeepB, k); wDensity = mix(uDensity, uDensityB, k);
  wGlow = mix(uGlow, uGlowB, k); wReflectTint = mix(uReflectTint, uReflectTintB, k); wFoamColor = mix(uFoamColor, uFoamColorB, k);
  wOffshore = mix(uOffshore, uOffshoreB, k); wSurface = mix(uSurface, uSurfaceB, k);
  wFoamAmount = mix(uFoamAmount, uFoamAmountB, k); wGlitter = mix(uGlitter, uGlitterB, k);
}
${SEA_BED}
varying vec3 vWaterPos;
varying vec3 vSwell;
varying vec3 vPlace;
#if WATER_TIER > 0
  uniform sampler2D uScene;
  uniform highp sampler2D uSceneDepth;
  uniform mat4 uProj;
  uniform vec2 uNearFar;
#endif
#if WATER_TIER > 1
  uniform sampler2D uMirror;
  uniform mat4 uMirrorMatrix;
  uniform float uMirrorOn;
#endif

// worked out before the lights run, read by the lighting functions
vec3 wN;                  // surface normal, world space
float wAlpha2;            // squared roughness of the detail below one pixel
vec3 wGlintN;             // the same two for the sun's glitter, which keeps its sparkle at any distance
float wGlintA2;
// filled in by the lighting functions
vec3 wE = vec3(0.0);      // light arriving on the surface
vec3 wSun = vec3(0.0);    // light shining through wave crests toward the viewer
vec3 wSpec = vec3(0.0);   // sun and lamp glitter
vec3 wSky = vec3(0.0);    // sky reflection

float wFresnel(float nv, float slopeVar) {
  float s = sqrt(slopeVar * 0.5); // a rough sea never turns into a full mirror at the horizon
  return 0.02 + 0.98 * pow(1.0 - nv, 5.0 * exp(-2.69 * s)) / (1.0 + 22.7 * pow(s, 1.5));
}
#if WATER_TIER > 0
  // distance in front of the camera of whatever was drawn at this spot of the picture
  float sceneZ(vec2 uv) {
    float d = textureLod(uSceneDepth, uv, 0.0).r;
    return uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
  }
#endif`;

/** Replaces the standard lighting model: gathers the light instead of shading a surface with it. */
const LIGHTING = /* glsl */`
void RE_Direct_Water(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  vec3 N = (viewMatrix * vec4(wGlintN, 0.0)).xyz;
  vec3 up = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  vec3 L = directLight.direction, V = geometryViewDir;
  float nl = saturate(dot(N, L)), nv = max(dot(N, V), 0.02);
  wE += directLight.color * max(dot(up, L), 0.0);
  float through = saturate(dot(-L, V));
  wSun += directLight.color * (through * through * through * 0.8 + 0.06);
  if (nl <= 0.0) return;
  vec3 H = normalize(L + V);
  float nh = saturate(dot(N, H)), vh = saturate(dot(V, H));
  float c2 = nh * nh, t2 = (1.0 - c2) / max(c2, 1e-4);
  float D = exp(-t2 / wGlintA2) / (PI * wGlintA2 * c2 * c2); // Beckmann: wave slopes are close to a normal distribution
  float F = 0.02 + 0.98 * pow(1.0 - vh, 5.0);
  float G = V_GGX_SmithCorrelated(sqrt(wGlintA2), nl, nv);
  wSpec += directLight.color * min(F * D * G * nl, 28.0);
}
void RE_IndirectDiffuse_Water(const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  wE += irradiance;
}
void RE_IndirectSpecular_Water(const in vec3 radiance, const in vec3 irradiance, const in vec3 clearcoatRadiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  wE += irradiance;
  wSky = radiance;
}
#undef RE_Direct
#undef RE_IndirectDiffuse
#undef RE_IndirectSpecular
#define RE_Direct RE_Direct_Water
#define RE_IndirectDiffuse RE_IndirectDiffuse_Water
#define RE_IndirectSpecular RE_IndirectSpecular_Water`;

/** Works out the surface normal, its roughness and the reflected direction. */
const surfaceGLSL = (L) => /* glsl */`
  vec2 p = vWaterPos.xz;
  lookHere(p);
  vec3 toEye = cameraPosition - vWaterPos;
  float eyeDist = length(toEye);
  vec3 Vw = toEye / eyeDist;
  float depthB = vPlace.z; // metres of still water here (at most ${MAX_DEPTH})
  // out by Pine Isle the sea grid is coarse: read the depth for every pixel instead
  vec2 bed2 = (p - uBed2.xy) / (2.0 * uBed2.z);
  if (max(abs(bed2.x), abs(bed2.y)) < 0.5) depthB = textureLod(uDepth2, bed2 + 0.5, 0.0).r * ${glf(MAX_DEPTH)};

  // wind patches: slow drifting areas of livelier and calmer water
  float gust = vPlace.x, gust2 = vPlace.y;
  float wind = mix(1.0, 0.35 + 1.15 * smoothstep(0.22, 0.78, gust * 0.6 + gust2 * 0.4), uSurface.y);
  float open = smoothstep(0.0, 2.6, depthB); // sheltered right at the beach
  // big ripples vary less than small ones, which the wind switches on and off
  vec3 amp = uSurface.x * vec3(mix(0.35, 1.0, open) * mix(1.0, wind, 0.5), mix(0.5, 1.0, open) * wind, mix(0.7, 1.0, open) * wind * wind);

  vec4 wake = vec4(0.0);
  if (uWakeArea.w > 0.0) {
    vec2 wuv = (p - uWakeArea.xy) * uWakeArea.z + 0.5;
    vec2 edge = smoothstep(vec2(0.0), vec2(0.06), min(wuv, 1.0 - wuv));
    wake = texture2D(uWake, wuv) * edge.x * edge.y * uWakeArea.w;
    amp += wake.g * vec3(0.4, 0.9, 1.0);
  }

  vec2 q, sl, slope = vec2(0.0);
  vec3 tx;
  float a, rough = 0.0;
  ${rippleGLSL(L.layers)}

  // the swell's own slope; far away the grid is too coarse for it, so it fades into roughness
  // (and the gusts break up its long rows; out there only the longest trains are left, and two waves
  // alone would line up into even stripes)
  float swellFar = smoothstep(45.0, 200.0, eyeDist);
  slope += vSwell.yz * (1.0 - swellFar) * mix(1.0, 0.35 + 1.3 * gust2, smoothstep(30.0, 110.0, eyeDist)) + wake.ba;
  rough += 0.008 * swellFar;

  float slopeVar = rough + uSurface.z;
  wN = normalize(vec3(-slope.x, 1.0, -slope.y));
  float nv = dot(wN, Vw);
  if (nv < 0.03) { wN = normalize(wN + Vw * (0.03 - nv)); nv = 0.03; } // facets facing away can't be seen
  wAlpha2 = clamp(slopeVar, 1e-4, 0.25);
  float mirrorF = wFresnel(nv, slopeVar);

  wGlintN = wN;
  wGlintA2 = wAlpha2;
  #if WATER_TIER > 0 && NUM_DIR_LIGHTS > 0
    // Sun glitter: ripples too small for a pixel still flash one by one. Near the sun's path, part of the
    // roughness is turned back into facets about a pixel wide, read from the ripple map at whatever size fits.
    vec3 toSun = inverseTransformDirection(directionalLights[0].direction, viewMatrix);
    vec3 half0 = normalize(toSun + Vw);
    vec2 off = half0.xz / max(half0.y, 0.05) + slope; // how far this facet is from mirroring the sun
    vec2 fx = dFdx(p), fy = dFdy(p);
    if (dot(off, off) < (slopeVar + uGlitter) * 6.0) {
      float tile = exp2(ceil(log2(max(min(length(fx), length(fy)), 0.0005) * 420.0)));
      vec2 facet = (textureLod(uRipple, (p + uTime * vec2(0.45, 0.3)) / tile, 0.0).rg * 2.0 - 1.0) * 4.0;
      vec2 gs = slope + facet * sqrt(rough * 0.8 + uGlitter);
      wGlintN = normalize(vec3(-gs.x, 1.0, -gs.y));
      wGlintA2 = clamp(slopeVar - rough * 0.8 + uGlitter * 0.08, 4e-4, 0.25);
    }
  #endif

  // reflected direction: never below the horizon (there it would hit another wave and bounce up)
  vec3 Rw = reflect(-Vw, wN);
  Rw = normalize(vec3(Rw.x, abs(Rw.y) * 0.85 + 0.015, Rw.z));
  normal = normalize((viewMatrix * vec4(Rw + Vw, 0.0)).xyz);
  roughnessFactor = sqrt(sqrt(wAlpha2)) * 0.8;`;

/** Puts the gathered light together with what's under the water, the reflection and the foam. */
const SHADE = /* glsl */`
  vec3 E = wE * RECIPROCAL_PI;
  vec3 reflected = wSky;

  #if WATER_TIER > 0
    vec2 uv0 = gl_FragCoord.xy / vec2(textureSize(uSceneDepth, 0));
    float surfZ = vViewPosition.z;
    float z0 = sceneZ(uv0);
    float contact = max((z0 / surfZ - 1.0) * eyeDist * max(Vw.y, 0.0), 0.0); // metres under the surface of what we look at
    // ripples bend the view: move the point we look at by the surface slope and its depth
    float bend = min(contact, 3.5) * 0.36 * uSurface.w;
    vec4 shift = uProj * vec4((viewMatrix * vec4(slope.x * bend, 0.0, slope.y * bend, 0.0)).xyz, 0.0);
    vec2 uv = clamp(uv0 - shift.xy / max(z0, 0.1) * 0.5, vec2(0.001), vec2(0.999));
    float z1 = sceneZ(uv);
    if (z1 < surfZ) { uv = uv0; z1 = z0; } // that is something in front of the water: keep the straight view
    float below = clamp((z1 / surfZ - 1.0) * eyeDist * max(Vw.y, 0.0), 0.0, 30.0);
    vec3 bed = texture2D(uScene, uv).rgb;
    contact = min(below, contact);
  #else
    float below = max(seaBed(p).y + vSwell.x, 0.0);
    float contact = below;
  #endif

  // light in the water
  float cosT = sqrt(1.0 - (1.0 - Vw.y * Vw.y) / 1.777);
  float offshore = mix(1.0, uOffshore.x, smoothstep(uOffshore.y, uOffshore.z, depthB));
  // the modelled sea floor is a square that ends here: fade it out completely, in a circle so its
  // corners never show from the air, and gently, so no ring shows either
  // (around Pine Isle its own map holds the floor)
  float rim = min(smoothstep(0.55, 1.0, length(p) / uHalf), smoothstep(0.62, 1.0, length(p - uBed2.xy) / uBed2.z));
  offshore += rim * rim * 14.0;
  float path = below * offshore * (1.0 / cosT + 0.85); // down with the sun, back up to the eye
  vec3 through = exp(-uAbsorb * path);
  // light also comes in from the sides: shadows on deep water are softer than on the ground
  vec3 Ewater = E;
  #if NUM_DIR_LIGHTS > 0
    vec3 sunE = directionalLights[0].color * max(dot((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, directionalLights[0].direction), 0.0) * RECIPROCAL_PI;
    Ewater = mix(E, max(E, sunE), 0.55);
  #endif
  vec3 body = uDeep * Ewater * (1.0 - exp(-uDensity * path));
  float crest = saturate(vSwell.x * 1.6 + 0.35);
  body += uGlow * wSun * RECIPROCAL_PI * crest * smoothstep(0.2, 1.6, below) * (0.35 + 1.3 * saturate(length(slope) * 3.0));

  #if WATER_TIER == 1
  float traced = smoothstep(0.034, 0.06, mirrorF); // looking steeply down there is nothing to see
  if (traced > 0.0) {
    // shores, trees and boats: follow the reflected ray through the picture itself, in growing steps
    // the ray runs over a calmer surface and the ripples are put back when the picture is read;
    // following every ripple would break the reflection up into crumbs
    vec2 calm = slope * (0.35 / (1.0 + eyeDist * 0.04));
    vec3 Rs = reflect(-Vw, normalize(vec3(-calm.x, 1.0, -calm.y)));
    Rs = normalize(vec3(Rs.x, abs(Rs.y) + 0.01, Rs.z));
    vec2 ahead = normalize(Vw.xz + vec2(1e-5)), rest = slope - calm;
    vec2 wobble = vec2(dot(rest, vec2(-ahead.y, ahead.x)) * Vw.y * uProj[0][0], -dot(rest, ahead) * uProj[1][1]);
    wobble = clamp(wobble, vec2(-0.09), vec2(0.09));
    vec3 dir = (viewMatrix * vec4(Rs, 0.0)).xyz;
    vec4 c0 = uProj * vec4(-vViewPosition, 1.0), cd = uProj * vec4(dir, 0.0); // the ray in clip space: c0 + cd * t
    float t = 0.7 + eyeDist * 0.025, prev = 0.0, hit = 0.0;
    float last = min(30.0 / Rs.y, 260.0); // nothing but the far background is higher or further than this
    // rays that miss the island can only meet something close by: a boat, a buoy
    float toward = dot(p, Rs.xz), reach2 = dot(Rs.xz, Rs.xz);
    if (dot(p, p) > ISLAND_R2 && (toward > 0.0 || dot(p, p) - toward * toward / reach2 > ISLAND_R2)) {
      vec2 p2 = p - ISLE2_C; // ... nor Pine Isle
      float toward2 = dot(p2, Rs.xz);
      if (dot(p2, p2) > ISLE2_R2 && (toward2 > 0.0 || dot(p2, p2) - toward2 * toward2 / reach2 > ISLE2_R2)) last = min(last, 9.0);
    }
    vec2 huv = vec2(0.0);
    for (int i = 0; i < 7; i++) {
      vec4 c = c0 + cd * t;
      if (c.w < 0.2 || prev > last || abs(c.x) > c.w || abs(c.y) > c.w) break;
      float d = c.w - sceneZ(c.xy / c.w * 0.5 + 0.5);
      if (d > 0.0 && d < (t - prev) * 1.4 + 0.4) { hit = 1.0; break; }
      prev = t;
      t = t * 2.1 + 0.2;
    }
    if (hit > 0.5) {
      // halve the last step a few times to land on the surface
      for (int k = 0; k < 3; k++) {
        float m = (prev + t) * 0.5;
        vec4 c = c0 + cd * m;
        if (c.w > sceneZ(c.xy / c.w * 0.5 + 0.5)) t = m; else prev = m;
      }
      vec4 c = c0 + cd * t;
      huv = c.xy / c.w * 0.5 + 0.5;
    }
    float near = 1.0;
    if (hit > 0.5) near = t / (t + eyeDist); // close things shift less than far ones
    else if (dir.z < -0.05) {
      // nothing in the way: the far background in that direction, if it is in the picture
      huv = cd.xy / cd.w * 0.5 + 0.5;
      if (clamp(huv, 0.0, 1.0) == huv) hit = smoothstep(150.0, 400.0, sceneZ(huv));
    }
    if (hit > 0.0) {
      vec2 huv2 = huv + wobble * near;
      if (sceneZ(clamp(huv2, 0.002, 0.998)) > surfZ * 1.05) huv = huv2;
      vec2 e = smoothstep(vec2(0.0), vec2(0.10, 0.16), min(huv, vec2(1.0 - huv.x, 1.0 - huv.y)));
      vec3 seen = min(textureLod(uScene, huv, 0.0).rgb, vec3(6.0));
      if (near < 1.0) { // detail too fine to see smears the picture up and down (the hazy background needs no help)
        vec2 soft = vec2(0.0, 0.0025 + min(sqrt(rough * 0.5) * 0.35, 0.02) * near);
        seen = seen * 0.5 + (min(textureLod(uScene, huv + soft, 0.0).rgb, vec3(6.0)) + min(textureLod(uScene, huv - soft, 0.0).rgb, vec3(6.0))) * 0.25;
      }
      reflected = mix(reflected, seen, hit * e.x * e.y * traced);
    }
  }
  #endif
  #if WATER_TIER > 1
  if (uMirrorOn > 0.0) {
    // a point some way along the reflected ray, looked up in the mirror image
    float reach = 14.0 + eyeDist * 0.6;
    vec4 m0 = uMirrorMatrix * vec4(vec3(p.x, 0.0, p.y) + Rw * reach, 1.0);
    // detail too fine to see smears the image, mostly up and down
    vec4 dm = uMirrorMatrix * vec4(0.0, sqrt(slopeVar * 0.5) * reach * 1.5, 0.0, 0.0);
    float rows = float(textureSize(uMirror, 0).y) / float(MIRROR_TAPS);
    vec3 sum = vec3(0.0);
    for (int i = 0; i < MIRROR_TAPS; i++) {
      vec4 m = m0 + dm * ((float(i) + 0.5) / float(MIRROR_TAPS) * 2.0 - 1.0);
      float lod = log2(max(length(dm.xy) / m.w * rows, 1.0));
      sum += min(textureLod(uMirror, clamp(m.xy / m.w, vec2(0.002), vec2(0.998)), lod).rgb, vec3(6.0));
    }
    reflected = sum / float(MIRROR_TAPS);
  }
  #endif
  reflected *= uReflectTint;

  // ---- foam: only worked out near the shore, around things in the water and in a wake
  float foam = 0.0;
  vec2 px = dFdx(p), py = dFdy(p);
  #if WATER_TIER > 0
    float lapping = smoothstep(0.35, 0.8, depthB - contact) * smoothstep(0.09, 0.0, contact);
  #else
    float lapping = 0.0;
  #endif
  if (depthB < 1.1 || lapping > 0.0 || wake.r > 0.0) {
    #define FOAM_TEX(uv, size) textureGrad(uFoamTex, uv, px / size, py / size)
    vec3 fa = FOAM_TEX(p / 3.3 + slope * 0.12 + vec2(uTime * 0.008, uTime * 0.005), 3.3).rgb;
    vec3 fb = FOAM_TEX(p.yx / 1.23 - slope * 0.1 - vec2(uTime * 0.011, -uTime * 0.007), 1.23).rgb;
    float lace = fa.r * 0.62 + fb.r * 0.28 + fb.g * 0.22;
    if (depthB < 1.1) {
      float along = FOAM_TEX(p / 47.0 + 0.31, 47.0).b;
      float patchy = FOAM_TEX(p / 19.0 + vec2(0.6, uTime * 0.004), 19.0).b;
      // signed height of the water over the sand
      float shoreD = seaBed(p).y + vSwell.x;
      // the edge never runs in a clean line: frayed over a few metres, and patchy along the beach
      shoreD += (FOAM_TEX(p / 11.0 - 0.17, 11.0).b - 0.5) * 0.16 * smoothstep(-0.05, 0.12, shoreD);
      // a band starts in knee-deep water and runs up the beach. It arrives at the waterline when uTime * 1.5
      // passes SHORE_PHASE, which is when audio/Ambience.js lets the wave break
      float ph = (uTime * 1.5 - SHORE_PHASE + shoreD * 8.5 + (along - 0.5) * 2.2 * smoothstep(0.0, 0.5, shoreD)) / 6.2831853;
      float age = fract(ph); // 0 = the front has just gone by
      float strength = 0.62 + 0.55 * sin(floor(ph) * 2.399 + along * 9.0);
      float zone = smoothstep(0.66, 0.10, shoreD) * smoothstep(-0.25, 0.0, shoreD);
      float fade = mix(0.14, 0.95, pow(age, 0.5)) + (0.5 - patchy) * 0.5 + (1.0 - zone) * 0.75 - strength * 0.22 * zone;
      foam = smoothstep(fade, fade + 0.30, lace) * smoothstep(0.0, 0.035, age) * zone;
      // the line of bubbles that sits at the water's edge. From afar its lace blurs into an even value
      // and the line would turn into a hard white stroke along the beach, so it thins out with distance
      float edgeLine = 0.7 * mix(1.0, 0.3, smoothstep(10.0, 40.0, eyeDist));
      foam = max(foam, smoothstep(0.05, 0.0, shoreD) * smoothstep(0.75, 1.05, lace + patchy * 0.95) * edgeLine);
    }
    // a little froth where the water laps at posts, rocks and hulls
    foam = max(foam, lapping * smoothstep(0.25, 0.6, lace + 0.12 * sin(uTime * 1.5 + p.x * 2.0)) * 0.6);
    foam = saturate(max(foam * uFoamAmount, smoothstep(1.2 - wake.r * 1.1, 1.5 - wake.r * 1.1, lace)));
  }

  // ---- put together
  float film = smoothstep(0.0, 0.035, contact); // the last millimetres at the edge hardly mirror
  float F = mirrorF * mix(0.35, 1.0, film);
  vec3 foamLit = uFoamColor * E;
  #if WATER_TIER > 0
    vec3 col = mix(bed * through + body, reflected, F) + wSpec * film;
    outgoingLight = mix(col, foamLit, foam * 0.94);
    diffuseColor.a = 1.0;
  #else
    // blending has one opacity for all colours: it lets through as much of the bottom as the colour that
    // fades first (red), and what the other colours keep beyond that is added on top, as lit sand.
    // (An average opacity lets too much red through, and the shallows turn grey.)
    float clear = min(through.r, min(through.g, through.b));
    vec3 sand = vec3(0.42, 0.36, 0.27) * E;
    vec3 light = (body + sand * max(through - clear, 0.0)) * (1.0 - F) + reflected * F + wSpec * film;
    float alpha = saturate(max(1.0 - clear * (1.0 - F), dot(wSpec, vec3(0.2))));
    float cover = foam + alpha * (1.0 - foam);
    outgoingLight = mix(light / max(alpha, 0.02), foamLit, foam / max(cover, 0.02));
    diffuseColor.a = cover;
  #endif`;

/** The shading reads the look at this pixel (wAbsorb...), not the main look's uniforms (uAbsorb...). */
const byPlace = (src) => src.replace(/\bu(Absorb|Deep|Density|Glow|ReflectTint|FoamColor|Offshore|Surface|FoamAmount|Glitter)\b/g, 'w$1');

function makeMaterial(L, uniforms) {
  const solid = L.tier > 0;
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff', roughness: 0.1, metalness: 0,
    transparent: true, // drawn after everything solid, whichever way it is blended
    blending: solid ? THREE.NoBlending : THREE.NormalBlending,
    // the simple water writes no depth: the fish you're watching is drawn just after it
    depthWrite: solid,
  });
  mat.name = 'water';
  mat.defines = {
    STANDARD: '', ISLAND_R2: glf(ISLAND_R * ISLAND_R), WATER_TIER: L.tier, MIRROR_TAPS: L.taps || 1,
    ISLE2_R2: glf(ISLE2_R * ISLE2_R), ISLE2_C: `vec2(${glf(PINE_ISLE.x)}, ${glf(PINE_ISLE.z)})`,
    SHORE_PHASE: `(${(0.8 - Math.PI / 2).toFixed(6)})`,
  };
  mat.customProgramCacheKey = () => `water-${L.tier}-${L.layers}`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        vSwell = wave(position.xz);
        objectNormal = normalize(vec3(-vSwell.y, 1.0, -vSwell.z));`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.y += vSwell.x;
        vWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vPlace = placeAt(position.xz);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${LIGHTING}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${byPlace(surfaceGLSL(L))}`)
      .replace('#include <opaque_fragment>', `${byPlace(SHADE)}\n#include <opaque_fragment>`);
  };
  return mat;
}

// ------------------------------------------------------------------------------------- textures

/**
 * The two baked maps (tools/bake-water-textures.mjs). Until they arrive, or if they never do, a small
 * generated ripple map and an even foam map stand in.
 */
function loadTextures(maxAniso) {
  const ripples = { value: spareRipples() }, foam = { value: spareFoam() };
  let aniso = Math.min(maxAniso, 4);
  if (typeof document !== 'undefined') {
    const base = `${import.meta.env?.BASE_URL ?? '/'}textures/water/`;
    const loader = new THREE.TextureLoader();
    const load = (file, slot) => loader.load(base + file, (t) => {
      slot.value.dispose();
      t.anisotropy = aniso;
      slot.value = tiling(t);
    }, undefined, () => console.warn(`Water texture ${file} could not be loaded; using a simpler one.`));
    load('ripples.webp', ripples);
    load('foam.webp', foam);
  }
  return {
    ripples, foam,
    setAnisotropy(v) {
      aniso = v;
      for (const s of [ripples, foam]) if (s.value.anisotropy !== v) { s.value.anisotropy = v; s.value.needsUpdate = true; }
    },
  };
}

function tiling(t) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** A sum of sine waves with whole-number frequencies, so it wraps; packed like ripples.webp. */
function spareRipples() {
  const S = 64, data = new Uint8Array(S * S * 4), TAU = Math.PI * 2;
  const W = [[5, 1, 0.3], [4, -3, 1.9], [7, 3, 4.0], [3, 5, 2.2], [9, -2, 5.1], [11, 6, 0.9]];
  const k = Math.sqrt(2 / W.length);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let sx = 0, sy = 0;
    for (const [kx, ky, ph] of W) {
      const c = Math.cos(TAU * (kx * x + ky * y) / S + ph) * k / Math.hypot(kx, ky);
      sx += c * kx; sy += c * ky;
    }
    const o = (y * S + x) * 4;
    data[o] = (sx / 4 * 0.5 + 0.5) * 255; data[o + 1] = (sy / 4 * 0.5 + 0.5) * 255;
    data[o + 2] = Math.min(1, (sx * sx + sy * sy) / 9) * 255; data[o + 3] = 255;
  }
  return tiling(new THREE.DataTexture(data, S, S));
}

function spareFoam() {
  return tiling(new THREE.DataTexture(new Uint8Array([110, 110, 128, 255]), 1, 1));
}

let blank = null;
function blankTexture() {
  if (!blank) { blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true; }
  return blank;
}

/**
 * Water depth over a square (centre cx, cz, half size in metres, res texels a side) from a height
 * function: R = depth / MAX_DEPTH (0..1, what the swell uses), G = depth in metres, signed, so it
 * carries on up the beach (for the foam).
 */
function bakeDepth(cx, cz, size, res, heightFn) {
  const half = THREE.DataUtils.toHalfFloat;
  const data = new Uint16Array(res * res * 4);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = cx - size + ((i + 0.5) / res) * size * 2;
      const z = cz - size + ((j + 0.5) / res) * size * 2;
      const d = WATER_LEVEL - heightFn(x, z), o = (j * res + i) * 4;
      data[o] = half(THREE.MathUtils.clamp(d / MAX_DEPTH, 0, 1));
      data[o + 1] = half(d);
    }
  }
  const tex = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
