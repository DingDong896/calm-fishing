import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { WATER_LEVEL } from '../world/terrain.js';
import { MAX_DEPTH, rawWave, waveGLSL, SWELL_NEAR, SWELL_FAR, SWELL_DEPTH0, SWELL_DEPTH1 } from '../world/waves.js';
import { seaWarp, waterState } from '../world/Water.js';
import { addCaustics } from '../world/terrainMaterial.js';
import { SKY } from '../world/Sky.js';
import { Quality } from './Quality.js';
import { WATER_LOOKS, DEFAULT_LOOK } from '../data/waterLooks.js';
import { screenMaterial } from './passes/fullscreen.js';
import { drawnPatch, patchHeight } from './seaSurface.js';

/**
 * Tuning of the view from under the sea. Colours are linear.
 *   shallow / deep  what the water itself looks like per unit of light: turquoise near the surface,
 *                   blue lower down and far away
 *   haze, extinction  how far you see: absorb + density * haze + extinction is lost per metre
 *   sand            the sea floor as seen in the mirror of the surface from below
 *   lake            the same three colours in the green lake water around Pine Isle; the view blends
 *                   to them as the water look does (Water.js lookAt / LOOK_REGIONS)
 *   rays            strength of the light shafts (High and Ultra)
 *   motes           size of the floating specks in metres; count per `effects` setting
 */
export const UNDERWATER = {
  shallow: [0.022, 0.19, 0.20],
  deep: [0.004, 0.045, 0.12],
  haze: 0.35,             // share of the water look's density that hides things (the rest is colour only)
  extinction: [0.0, 0.02, 0.02],
  sand: [0.40, 0.37, 0.30],
  lake: { shallow: [0.030, 0.085, 0.034], deep: [0.005, 0.022, 0.013], sand: [0.24, 0.24, 0.18] },
  rays: 0.085,
  motes: 0.006,
  moteCount: { low: 0, medium: 900, high: 1600, ultra: 2200 },
  box: 13, // metres of water around the camera that hold the specks
};

const glf = (v) => (Number.isInteger(v) ? `${v}.0` : String(v));
const vec3 = (a) => `vec3(${a.map(glf).join(', ')})`;

/**
 * Light in the water, shared by the full-screen pass and the underside of the surface.
 *   lightAt(z)        light left at depth z (red goes first)
 *   waterView(c, d, z0, z1)  what a ray of length d from depth z0 to depth z1 does to colour c
 */
const WATER_LIGHT = /* glsl */`
uniform vec3 uAbsorb, uExt, uLight;
uniform vec3 uShallow, uDeepW; // UNDERWATER.shallow / deep, blended toward the lake's
vec3 lightAt(float z) { return uLight * exp(-uAbsorb * max(z, 0.0) * 1.15); }
vec3 bodyAt(float z, float d) { return mix(uShallow, uDeepW, smoothstep(0.3, 7.0, z * 0.8 + min(d, 40.0) * 0.08)); }
vec3 waterView(vec3 c, float d, float z0, float z1) {
  vec3 T = exp(-uExt * d);
  float zm = 0.5 * (z0 + z1);
  return c * T + bodyAt(zm, d) * lightAt(zm) * (1.0 - T);
}`;

/**
 * The drawn sea around the near plane: 4 x 4 grid points around the camera, relative to it (see
 * Underwater._patch). Same cells and the same diagonal as the sea mesh, so the answer is exactly the
 * surface that was drawn, not the smooth swell it samples.
 */
const PATCH = /* glsl */`
uniform vec4 uPX, uPZ;
uniform vec4 uPH[4];
// (no indexing by a computed number: some drivers get that wrong for uniform arrays)
float pick(vec4 v, int i) { return i == 0 ? v.x : (i == 1 ? v.y : (i == 2 ? v.z : v.w)); }
float patchHeight(vec2 r) {
  int i = r.x < uPX.y ? 0 : (r.x < uPX.z ? 1 : 2);
  int j = r.y < uPZ.y ? 0 : (r.y < uPZ.z ? 1 : 2);
  vec4 lo = j == 0 ? uPH[0] : (j == 1 ? uPH[1] : uPH[2]);
  vec4 hi = j == 0 ? uPH[1] : (j == 1 ? uPH[2] : uPH[3]);
  float x0 = pick(uPX, i), x1 = pick(uPX, i + 1), z0 = pick(uPZ, j), z1 = pick(uPZ, j + 1);
  float fx = clamp((r.x - x0) / (x1 - x0), 0.0, 1.0);
  float fz = clamp((r.y - z0) / (z1 - z0), 0.0, 1.0);
  float ha = pick(lo, i), hd = pick(lo, i + 1), hb = pick(hi, i), hc = pick(hi, i + 1);
  if (fx + fz <= 1.0) return ha + (hd - ha) * fx + (hb - ha) * fz;
  return hc + (hb - hc) * (1.0 - fx) + (hd - hc) * (1.0 - fz);
}`;

// ------------------------------------------------------------------------------------- the pass

const PASS_FRAG = /* glsl */`
uniform sampler2D tScene;
uniform highp sampler2D tDepth;
uniform mat3 uCamRot;
uniform vec3 uCamPos;
uniform vec2 uProjScale;
uniform float uNear, uFar, uTime;
varying vec2 vUv;
${WATER_LIGHT}
${PATCH}
#ifdef RAYS
  uniform sampler2D tPattern;
  uniform vec3 uSunRefr, uSunLight;
  float shaftAt(vec3 q) {
    vec2 e = q.xz - uSunRefr.xz * (q.y / uSunRefr.y); // where this light came in through the surface
    // the map averages 0.43: only its brighter cells, blurred so that a few steps along the ray are enough
    float a = textureLod(tPattern, e * 0.075 + uTime * vec2(0.011, 0.007), 4.0).r;
    float b = textureLod(tPattern, e.yx * 0.052 - uTime * vec2(0.008, 0.010), 4.0).r;
    return smoothstep(0.42, 0.58, a) * smoothstep(0.40, 0.57, b);
  }
#endif
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec3 col = texture2D(tScene, vUv).rgb;
  vec2 ndc = vUv * 2.0 - 1.0;
  // this pixel's spot on the near plane, from the camera, in world axes
  vec3 nearW = uCamRot * vec3(ndc * uProjScale * uNear, -uNear);
  float s = nearW.y - patchHeight(nearW.xz); // above (+) or below (-) the drawn surface, metres
  float px = s / max(fwidth(s), 1e-9);       // ... in pixels
  if (s < 0.0) {
    float d = texture2D(tDepth, vUv).r;
    float viewZ = uNear * uFar / ((uFar - uNear) * d - uFar);
    vec3 vp = vec3(ndc * uProjScale * -viewZ, viewZ);
    float dist = d >= 0.999999 ? 90.0 : length(vp);
    vec3 dir = uCamRot * (vp / length(vp));
    float z0 = ${glf(WATER_LEVEL)} - uCamPos.y, z1 = ${glf(WATER_LEVEL)} - (uCamPos.y + dir.y * dist);
    col = waterView(col, dist, z0, z1);
    #ifdef RAYS
      float reach = min(dist, 16.0), stepLen = reach / float(RAYS);
      float t = stepLen * (0.3 + 0.4 * ign(gl_FragCoord.xy + fract(uTime * 7.13) * 41.0)); // a little dither, changing every frame
      vec3 sum = vec3(0.0);
      for (int i = 0; i < RAYS; i++) {
        vec3 q = uCamPos + dir * t;
        float zq = ${glf(WATER_LEVEL)} - q.y;
        if (zq > 0.05) sum += shaftAt(q) * exp(-uExt * (t + zq * 1.2)) * smoothstep(0.05, 0.6, zq);
        t += stepLen;
      }
      col += sum * stepLen * uSunLight;
    #endif
  }
  // the waterline across the lens: a dark band where the surface clings to it, a bright edge above
  float a = abs(px);
  col = mix(col, col * 0.3 + uLight * vec3(0.004, 0.018, 0.022), (1.0 - smoothstep(0.7, 2.6, a)) * 0.9);
  col += uLight * 0.09 * smoothstep(1.6, 2.6, px) * (1.0 - smoothstep(2.6, 5.0, px));
  gl_FragColor = vec4(col, 1.0);
}`;

/** Water in front of everything seen from under the surface, the waterline, and light shafts. */
class UnderwaterPass extends Pass {
  constructor(owner, rays) {
    super('UnderwaterPass');
    this.owner = owner;
    this.needsDepthTexture = true;
    this.enabled = false;
    const o = owner.shared;
    const defines = {};
    if (rays) defines.RAYS = rays;
    this.fullscreenMaterial = screenMaterial('Underwater', {
      tScene: { value: null }, tDepth: { value: null },
      uCamRot: { value: new THREE.Matrix3() }, uCamPos: { value: new THREE.Vector3() },
      uProjScale: { value: new THREE.Vector2(1, 1) }, uNear: { value: 0.1 }, uFar: { value: 1000 },
      uTime: o.uTime, uAbsorb: o.uAbsorb, uExt: o.uExt, uLight: o.uLight, uShallow: o.uShallow, uDeepW: o.uDeepW,
      uPX: o.uPX, uPZ: o.uPZ, uPH: o.uPH,
      tPattern: owner.pattern, uSunRefr: o.uSunRefr, uSunLight: o.uSunLight,
    }, PASS_FRAG, defines);
  }

  setDepthTexture(t) { this.fullscreenMaterial.uniforms.tDepth.value = t; }

  render(renderer, inputBuffer, outputBuffer) {
    const u = this.fullscreenMaterial.uniforms, cam = this.owner.camera;
    u.tScene.value = inputBuffer.texture;
    u.uCamRot.value.setFromMatrix4(cam.matrixWorld);
    u.uCamPos.value.setFromMatrixPosition(cam.matrixWorld);
    u.uProjScale.value.set(1 / cam.projectionMatrix.elements[0], 1 / cam.projectionMatrix.elements[5]);
    u.uNear.value = cam.near; u.uFar.value = cam.far;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }
}

// ------------------------------------------------------------------------------------- the underside

const UNDER_VERT = /* glsl */`
uniform float uTime;
uniform sampler2D uDepth, uDepth2;
uniform float uHalf;
uniform vec3 uBed2;
varying vec3 vW;
varying vec3 vSwell;
varying float vBed;
${waveGLSL({ time: 'uTime', depth: 'uDepth', half: 'uHalf' })}
void main() {
  vSwell = wave(position.xz);
  vec3 transformed = position;
  transformed.y += vSwell.x; // exactly as the sea itself (Water.js), so both sides meet
  vW = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vec2 q = (position.xz - uBed2.xy) / (2.0 * uBed2.z) + 0.5; // Pine Isle has its own depth map
  vBed = mix(textureLod(uDepth, (position.xz + uHalf) / (2.0 * uHalf), 0.0).g, textureLod(uDepth2, q, 0.0).g,
    step(abs(q.x - 0.5), 0.5) * step(abs(q.y - 0.5), 0.5));
  vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}`;

/** Ripple layers seen from below: map size (m), direction, steepness, speed (m/s); as in Water.js. */
const RIPPLES = [
  { size: 13.0, angle: 0.50, slope: 0.050, speed: 1.55 },
  { size: 3.7, angle: -0.35, slope: 0.056, speed: 0.95 },
  { size: 1.37, angle: 1.05, slope: 0.046, speed: 0.55 },
];

function ripples(n) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const r = RIPPLES[i], c = glf(+Math.cos(r.angle).toFixed(5)), s = glf(+Math.sin(r.angle).toFixed(5));
    out += `
    q = vec2(${c} * p.x + ${s} * p.y, ${c} * p.y - ${s} * p.x);
    sl = (texture2D(uRipple, vec2(q.x - uTime * ${glf(r.speed)}, q.y) / ${glf(r.size)} + ${glf(0.37 * i)}).rg * 2.0 - 1.0) * 4.0 * ${glf(r.slope)};
    slope += vec2(${c} * sl.x - ${s} * sl.y, ${s} * sl.x + ${c} * sl.y);`;
  }
  return out;
}

const underFrag = (layers) => /* glsl */`
uniform float uTime;
uniform sampler2D uRipple;
uniform sampler2D tSky;
uniform float ready;
uniform vec3 sunDir, sunColor, hazeColor, uSand;
varying vec3 vW;
varying vec3 vSwell;
varying float vBed;
${WATER_LIGHT}
vec3 skyAt(vec3 dir) {
  float up = max(dir.y, 0.0);
  vec3 c;
  if (ready > 0.5) {
    vec2 uv = vec2(0.5 - atan(dir.x, dir.z) * 0.15915494, asin(up) * 0.63661977);
    c = pow(max(texture2D(tSky, uv).rgb, 0.0), vec3(${SKY.gamma.toFixed(2)})) * ${SKY.max.toFixed(2)};
  } else {
    c = mix(vec3(0.62, 0.74, 0.90), vec3(0.16, 0.27, 0.48), pow(up, 0.55));
  }
  c = mix(hazeColor, c, exp(-${SKY.mist.toFixed(3)} / (up + 0.010)));
  float s = dot(dir, sunDir);
  return c + sunColor * (exp((s - 1.0) * 1800.0) * 9.0 + exp((s - 1.0) * 90.0) * 0.5);
}
void main() {
  vec2 p = vW.xz;
  vec2 q, sl, slope = vSwell.yz;
  ${ripples(layers)}
  vec3 Nup = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 I = normalize(vW - cameraPosition);
  // light from the air above, bent into the window overhead; past its edge nothing gets through
  vec3 T = refract(I, -Nup, 1.333);
  float F = 1.0;
  vec3 sky = vec3(0.0);
  if (dot(T, T) > 0.0) {
    float c = max(dot(T, Nup), 0.0);
    F = 0.02 + 0.98 * pow(1.0 - c, 5.0);
    sky = skyAt(T);
  }
  // total internal reflection: a mirror of the water and sea floor below
  vec3 R = reflect(I, -Nup);
  float down = max(-R.y, 0.12);
  float bed = clamp(vBed, 0.3, 30.0);
  // (what is seen is mostly the first few metres of that ray, which stay shallow when it runs flat)
  vec3 mirror = waterView(uSand * lightAt(bed) * 0.6, bed / down, 0.0, min(bed, 7.0 * down));
  vec3 col = sky * (1.0 - F) + mirror * F;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// ------------------------------------------------------------------------------------- specks

const MOTE_VERT = /* glsl */`
attribute vec4 seed;
uniform float uTime, uBox, uScale, uTop;
varying float vGlow;
void main() {
  vec3 drift = vec3(sin(uTime * 0.21 + seed.w * 40.0), cos(uTime * 0.17 + seed.w * 23.0) * 0.6, cos(uTime * 0.19 + seed.w * 31.0)) * 0.22
    + vec3(0.06, -0.015, 0.035) * uTime;
  vec3 p = cameraPosition + mod(seed.xyz * uBox + drift - cameraPosition + uBox * 0.5, uBox) - uBox * 0.5;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = uScale * (0.5 + seed.w) / max(-mv.z, 0.05);
  gl_PointSize = clamp(size, 1.0, 6.0);
  vGlow = min(size, 1.0) * (0.5 + seed.w) * (1.0 - smoothstep(uBox * 0.3, uBox * 0.5, length(p - cameraPosition)));
  if (p.y > uTop || vGlow < 0.03) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // nothing above the water
}`;

const MOTE_FRAG = /* glsl */`
uniform vec3 uColor;
varying float vGlow;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  if (dot(c, c) > 0.25) discard;
  gl_FragColor = vec4(uColor * vGlow, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// ------------------------------------------------------------------------------------- the module

const _m = new THREE.Matrix3(), _v = new THREE.Vector3(), _c = new THREE.Vector3();
/** 0..1: how far a blended water look has gone from the default toward the lake look (by its absorption). */
function lakeShare(look) {
  const a = WATER_LOOKS[DEFAULT_LOOK].absorb, b = WATER_LOOKS.lake.absorb;
  return THREE.MathUtils.clamp((look.absorb[1] - a[1]) / (b[1] - a[1]), 0, 1);
}
const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];

/**
 * The view from under the sea, for any camera that dips below the surface (the boat and shore cameras
 * when a wave washes over the lens, and close-up views).
 *
 * Every frame, just before the scene is drawn, it works out where the camera's near plane is against
 * the surface as it is really drawn (the same grid cells and heights as the sea mesh):
 *   above   nothing to do, everything here is switched off
 *   across  the waterline crosses the lens: each pixel is decided on its own, with a meniscus line
 *   below   the sea's top side is not drawn at all (nor its mirror image)
 * Under water: the underside of the surface (Snell's window with the sky, total reflection beyond it,
 * moving ripples), a full-screen pass that puts the water in front of everything by distance and depth
 * (turquoise near the top, blue further down and away) with light shafts on High and Ultra, and
 * floating specks from Medium up. The sea floor's caustics live in world/terrainMaterial.js; the dock
 * posts get them here.
 *
 * Low stays cheap: the pass (fog and tint, one depth read) and a one-layer underside.
 * PostFX hands createPass() to the post-processing chain; without that chain the scene fog is swapped.
 */
export class Underwater {
  constructor(game) {
    this.game = game;
    this.camera = game.camera;
    const { scene, world } = game;
    const water = world.water, wu = water.userData.uniforms;
    this.water = water;
    this.state = 'above';

    this.shared = {
      uTime: wu.uTime,
      uAbsorb: { value: new THREE.Vector3() }, uExt: { value: new THREE.Vector3() }, uLight: { value: new THREE.Vector3() },
      uShallow: { value: new THREE.Vector3().fromArray(UNDERWATER.shallow) }, uDeepW: { value: new THREE.Vector3().fromArray(UNDERWATER.deep) },
      uSand: { value: new THREE.Vector3().fromArray(UNDERWATER.sand) },
      uPX: { value: new THREE.Vector4() }, uPZ: { value: new THREE.Vector4() },
      uPH: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
      uSunRefr: { value: new THREE.Vector3(0, -1, 0) }, uSunLight: { value: new THREE.Vector3() },
    };
    // the light shafts are cut from the sea floor's caustic tile, blurred (an even grey until it arrives)
    this.pattern = { value: new THREE.DataTexture(new Uint8Array([110, 110, 110, 255]), 1, 1) };
    this.pattern.value.needsUpdate = true;
    if (typeof document !== 'undefined') {
      new THREE.TextureLoader().load(`${import.meta.env?.BASE_URL ?? '/'}textures/terrain/caustics.webp`, (t) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.colorSpace = THREE.NoColorSpace;
        this.pattern.value.dispose();
        this.pattern.value = t;
      });
    }

    // ---- the underside of the surface
    const sky = world.sky.material.uniforms;
    const uniforms = {
      uTime: wu.uTime, uDepth: wu.uDepth, uHalf: wu.uHalf, uRipple: wu.uRipple, uDepth2: wu.uDepth2, uBed2: wu.uBed2,
      tSky: sky.tSky, ready: sky.ready, sunDir: { value: world.sunDir }, hazeColor: sky.hazeColor,
      sunColor: { value: new THREE.Color().setRGB(...SKY.sunColor) },
      uAbsorb: this.shared.uAbsorb, uExt: this.shared.uExt, uLight: this.shared.uLight,
      uShallow: this.shared.uShallow, uDeepW: this.shared.uDeepW, uSand: this.shared.uSand,
    };
    this._look = {};
    this._underMats = {};
    this._underMat = (layers) => (this._underMats[layers] ||= new THREE.ShaderMaterial({
      name: 'SeaUnderside', uniforms, vertexShader: UNDER_VERT, fragmentShader: underFrag(layers),
      side: THREE.BackSide, fog: false,
    }));
    this.under = new THREE.Mesh(water.geometry, this._underMat(2));
    this.under.name = 'sea-underside';
    this.under.position.y = WATER_LEVEL;
    this.under.frustumCulled = false;
    this.under.userData.noShadow = this.under.userData.noReflect = true;
    this.under.raycast = () => {};
    scene.add(this.under);
    water.userData.mirrorHide?.push(this.under);

    // ---- floating specks
    const box = UNDERWATER.box, max = Math.max(...Object.values(UNDERWATER.moteCount));
    const seeds = new Float32Array(max * 4);
    let r = 7;
    const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 4));
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    this.moteUniforms = {
      uTime: wu.uTime, uBox: { value: box }, uScale: { value: 1 }, uTop: { value: 0 },
      uColor: { value: new THREE.Color() },
    };
    this.motes = new THREE.Points(geo, new THREE.ShaderMaterial({
      name: 'SeaMotes', uniforms: this.moteUniforms, vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, fog: false,
    }));
    this.motes.name = 'sea-motes';
    this.motes.frustumCulled = false;
    this.motes.userData.noShadow = this.motes.userData.noReflect = true;
    this.motes.raycast = () => {};
    this.moteCount = 0;
    scene.add(this.motes);
    water.userData.mirrorHide?.push(this.motes);

    // the dock posts catch the moving light too
    const done = new WeakSet();
    world.dock?.traverse((o) => {
      if (!o.isMesh || !o.material?.isMeshStandardMaterial || done.has(o.material) || o.material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return;
      done.add(o.material);
      addCaustics(o.material);
    });

    // no composer (very old devices): plain even fog while the camera is under
    this.fog = new THREE.FogExp2(0x0d5560, 0.11);
    this.airFog = null;

    Quality.on('water', (v) => { this.under.material = this._underMat(v === 'simple' ? 1 : v === 'standard' ? 2 : 3); });
    Quality.on('effects', (v) => {
      this.moteCount = UNDERWATER.moteCount[v] ?? UNDERWATER.moteCount.medium;
      geo.setDrawRange(0, this.moteCount);
    });

    // decided just before the main view is drawn, after every camera move of the frame
    this._compiling = true; // seen once by the shader compile at start-up
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (renderer, s, camera, target) => {
      before.call(scene, renderer, s, camera, target);
      if (camera === this.camera) this._frame(renderer);
    };
    this._depthData = null;
    this._p = drawnPatch(0, 0, 280, seaWarp, () => -1);
    this._at = new THREE.Vector3();
    this._sizeV = new THREE.Vector2();
  }

  /** The pass for the post-processing chain; rays = light shaft steps (0 = none). */
  createPass(rays = 0) {
    this.pass = new UnderwaterPass(this, rays);
    this.pass.enabled = this.state !== 'above';
    return this.pass;
  }

  /** Called by the chain when its depth buffer was turned into a texture or back. */
  depthChanged() { this.water.userData.resetCopy?.(); }

  /** Show everything once so a shader compile ahead of time includes it (the next frame hides it again). */
  prepareCompile() {
    this._compiling = true;
    this.under.visible = this.motes.visible = this.water.visible = true;
  }

  // ----------------------------------------------------------------------------------- per frame

  _frame(renderer) {
    const cam = this.camera, water = this.water;
    cam.getWorldPosition(_c);
    let state = 'above';
    const t = this.shared.uTime.value;
    // the swell is never this high: skip the work whenever the near plane is well clear of it
    if (_c.y - cam.near * 2 < WATER_LEVEL + 1.2) {
      this._patch(_c.x, _c.z, _c.y, t);
      _m.setFromMatrix4(cam.matrixWorld);
      const e = cam.projectionMatrix.elements;
      let lo = Infinity, hi = -Infinity;
      for (const [sx, sy] of CORNERS) {
        _v.set(sx * cam.near / e[0], sy * cam.near / e[5], -cam.near).applyMatrix3(_m);
        const s = _v.y - this._patchHeight(_v.x, _v.z);
        lo = Math.min(lo, s); hi = Math.max(hi, s);
      }
      state = lo > 0 ? 'above' : hi < 0 ? 'below' : 'across';
    }
    if (this._compiling) { this._compiling = false; this.state = ''; }
    const changed = state !== this.state;
    this.state = state;
    const on = state !== 'above';
    waterState.under = on && (state === 'below' || this._patchHeight(0, 0) > 0);

    if (changed) {
      this.under.visible = on;
      water.visible = state !== 'below';
    }
    this.motes.visible = on && this.moteCount > 0;
    if (this.pass) this.pass.enabled = on;
    if (!on) { this._swapFog(false); return; }

    this.under.geometry = water.geometry;
    this._light();
    if (this.motes.visible) {
      renderer.getDrawingBufferSize(this._sizeV);
      const fov = THREE.MathUtils.degToRad(cam.fov) / (cam.zoom || 1);
      this.moteUniforms.uScale.value = UNDERWATER.motes * this._sizeV.y / (2 * Math.tan(fov / 2));
      this.moteUniforms.uTop.value = _c.y + this._patchHeight(0, 0) - 0.12;
    }
    this._swapFog(!this.game.pipeline.composer && waterState.under);
  }

  _swapFog(on) {
    const scene = this.game.scene;
    if (on && scene.fog !== this.fog) { this.airFog = scene.fog; scene.fog = this.fog; }
    else if (!on && this.airFog && scene.fog === this.fog) { scene.fog = this.airFog; this.airFog = null; }
  }

  /** Light colours for this frame, from the water look where the camera is and the sun. */
  _light() {
    const sh = this.shared, world = this.game.world;
    const look = this.water.userData.lookAt(_c.x, _c.z, this._look), lake = lakeShare(look);
    sh.uAbsorb.value.fromArray(look.absorb);
    sh.uExt.value.fromArray(look.density).multiplyScalar(UNDERWATER.haze).add(sh.uAbsorb.value).add(_v.fromArray(UNDERWATER.extinction));
    const L = UNDERWATER.lake;
    sh.uShallow.value.fromArray(UNDERWATER.shallow).lerp(_v.fromArray(L.shallow), lake);
    sh.uDeepW.value.fromArray(UNDERWATER.deep).lerp(_v.fromArray(L.deep), lake);
    sh.uSand.value.fromArray(UNDERWATER.sand).lerp(_v.fromArray(L.sand), lake);
    const sun = world.sun, dir = world.sunDir;
    const k = sun.intensity * Math.max(dir.y, 0) / Math.max(dir.length(), 1e-6);
    // sun on flat water plus the sky's share, as light per unit area (divided by pi)
    sh.uLight.value.set(sun.color.r * k + 0.75, sun.color.g * k + 0.88, sun.color.b * k + 1.0).multiplyScalar(1 / Math.PI);
    // the sun's direction once bent down into the water
    _v.copy(dir).normalize().negate();
    const cosI = -_v.y, eta = 1 / 1.333, k2 = 1 - eta * eta * (1 - cosI * cosI);
    sh.uSunRefr.value.copy(_v).multiplyScalar(eta);
    sh.uSunRefr.value.y -= Math.sqrt(Math.max(k2, 0)) - eta * cosI;
    sh.uSunRefr.value.normalize();
    sh.uSunLight.value.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity * UNDERWATER.rays / Math.PI);
    this.moteUniforms.uColor.value.setRGB(0.75, 0.92, 0.85).multiplyScalar(0.9 * sh.uLight.value.y);
    this.fog.color.setRGB(sh.uShallow.value.x, sh.uShallow.value.y, sh.uShallow.value.z).multiplyScalar(sh.uLight.value.y);
  }

  // ----------------------------------------------------------------------------------- the drawn surface

  /** How strongly the swell is scaled at a point, read from the same depth texture as the shader. */
  _swellK(x, z) {
    const tex = this.water.userData.uniforms.uDepth.value, half = this.water.userData.uniforms.uHalf.value;
    const W = tex.image.width, H = tex.image.height;
    if (!this._depthData) {
      const src = tex.image.data, out = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) out[i] = THREE.DataUtils.fromHalfFloat(src[i * 4]);
      this._depthData = out;
    }
    const D = this._depthData;
    const fx = ((x + half) / (2 * half)) * W - 0.5, fz = ((z + half) / (2 * half)) * H - 0.5;
    const ix = Math.floor(fx), iz = Math.floor(fz), ax = fx - ix, az = fz - iz;
    const at = (i, j) => D[Math.min(H - 1, Math.max(0, j)) * W + Math.min(W - 1, Math.max(0, i))];
    const r = (at(ix, iz) * (1 - ax) + at(ix + 1, iz) * ax) * (1 - az) + (at(ix, iz + 1) * (1 - ax) + at(ix + 1, iz + 1) * ax) * az;
    const u = Math.min(1, Math.max(0, (r * MAX_DEPTH - SWELL_DEPTH0) / (SWELL_DEPTH1 - SWELL_DEPTH0)));
    return SWELL_NEAR + (SWELL_FAR - SWELL_NEAR) * u * u * (3 - 2 * u);
  }

  /**
   * The 4 x 4 grid points of the sea mesh around the camera, as uniforms relative to it: exactly what
   * was drawn (positions as stored in the mesh, heights as its vertex shader works them out).
   */
  _patch(cx, cz, cy, t) {
    const seg = this.water.geometry?.parameters?.widthSegments ?? 280, sh = this.shared;
    const p = drawnPatch(cx, cz, seg, seaWarp, (x, z) => WATER_LEVEL + this._swellK(x, z) * rawWave(x, z, t), this._p);
    const xs = p.xs, zs = p.zs;
    sh.uPX.value.set(xs[0] - cx, xs[1] - cx, xs[2] - cx, xs[3] - cx);
    sh.uPZ.value.set(zs[0] - cz, zs[1] - cz, zs[2] - cz, zs[3] - cz);
    for (let j = 0; j < 4; j++) sh.uPH.value[j].set(p.h[j * 4] - cy, p.h[j * 4 + 1] - cy, p.h[j * 4 + 2] - cy, p.h[j * 4 + 3] - cy);
    this._at.set(cx, cy, cz);
  }

  /** Height of the drawn surface over the camera-relative point (x, z), relative to the camera. */
  _patchHeight(x, z) {
    const a = this._at;
    return patchHeight(this._p, a.x + x, a.z + z) - a.y;
  }
}
