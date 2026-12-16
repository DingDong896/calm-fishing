import * as THREE from 'three';
import { Quality } from '../render/Quality.js';
import { beginLoadTask } from '../core/loadModel.js';
import { ATMOSPHERE, ATMOSPHERE_GLSL, createHeightFog, installHeightFog, syncHeightFog } from '../core/heightFog.js';
import { createMountains } from './Mountains.js';

/**
 * Light and air of the island. Everything is linear radiance with exposure 1:
 *   sun   DirectionalLight, about one and a half times the whole sky on flat ground
 *   sky   a photographed sky (public/env/sky_day_*.webp, made by tools/build-sky.mjs) on a dome that
 *         follows the camera, with the sun disc and the haze near the horizon added live
 *   light scene.environment is made from that same dome, without the sun disc and with its glare
 *         capped, so the sun's light is not counted twice
 */
export const SKY = {
  sunAzimuth: 78,          // degrees from +z toward +x: off to the side of the spawn view
  sunElevation: 34,        // degrees above the horizon; must match tools/build-sky.mjs
  sunColor: [1, 0.865, 0.69],
  sunIntensity: 4.8,
  envIntensity: 0.78,
  bounce: 0.5,
  envCap: 1.5,             // brightest the sky may be in the lighting copy
  mist: 0.06,              // haze in front of the sky: more lifts the pale band at the horizon
  max: 4, gamma: 2.4,      // how the picture is encoded; must match tools/build-sky.mjs
};

const DOME_VERTEX = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = position;
    // centred on the camera, at the very back of the depth buffer
    gl_Position = projectionMatrix * vec4( mat3( viewMatrix ) * position, 1.0 );
    gl_Position.z = gl_Position.w;
  }`;

const DOME_FRAGMENT = /* glsl */`
  uniform sampler2D tSky;
  uniform float ready;     // 0 = no picture yet (or it failed to load): plain gradient
  uniform float time;
  uniform float mist;
  uniform vec3 hazeColor;
  uniform vec3 sunHaze;
  uniform vec3 sunDir;
  uniform vec3 sunColor;
  uniform vec4 flood;      // plain fog colour and amount (under water)
  varying vec3 vDir;
  ${ATMOSPHERE_GLSL}
  float grain( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
  vec3 decode( vec3 c ) { return pow( max( c, 0.0 ), vec3( ${SKY.gamma.toFixed(2)} ) ) * ${SKY.max.toFixed(2)}; }

  void main() {
    vec3 dir = normalize( vDir );
    float up = max( dir.y, 0.0 );
    vec3 air = atmosphere( dir, hazeColor, sunHaze, sunDir );
    vec3 c;
    if ( ready > 0.5 ) {
      vec2 uv = vec2( 0.5 - atan( dir.x, dir.z ) * 0.15915494, asin( up ) * 0.63661977 );
      // clouds drift with the wind: two copies slide along and take turns, so it never jumps back.
      // Close to the sun the picture stays put, or its glare would leave the sun behind
      float calm = 1.0 - smoothstep( 0.80, 0.97, dot( dir, sunDir ) );
      float p1 = fract( time * 0.0125 ), p2 = fract( time * 0.0125 + 0.5 );
      float slide = 0.0062 * calm;
      vec3 a = texture2D( tSky, uv + vec2( slide * ( p1 - 0.5 ), 0.0 ) ).rgb;
      vec3 b = texture2D( tSky, uv + vec2( slide * ( p2 - 0.5 ), 0.0 ) ).rgb;
      vec3 e = mix( a, b, abs( p1 * 2.0 - 1.0 ) );
      c = decode( e + ( grain( gl_FragCoord.xy ) - 0.5 ) / 255.0 );
    } else {
      c = mix( vec3( 0.62, 0.74, 0.90 ), vec3( 0.16, 0.27, 0.48 ), pow( up, 0.55 ) );
    }
    // haze: the same air that fogs the island, thicker the flatter you look through it
    float T = exp( - mist / ( up + 0.010 ) );
    c = mix( air, c, T );
    #ifdef FOR_LIGHTING
      // no glare, and dark sea below the horizon
      c *= min( 1.0, ${SKY.envCap.toFixed(2)} / max( c.r, max( c.g, c.b ) ) );
      c = mix( c, vec3( 0.045, 0.105, 0.125 ), smoothstep( 0.0, -0.22, dir.y ) );
    #else
      // the sun itself and its glow. Not in the mirror image: the water makes its own glitter
      float s = dot( dir, sunDir );
      float disc = smoothstep( 0.99994, 0.99998, s ) * 60.0 + exp( ( s - 1.0 ) * 2600.0 ) * 5.0 + exp( ( s - 1.0 ) * 160.0 ) * 0.55;
      c += sunColor * disc * step( 0.0, cameraPosition.y );
      c = mix( c, flood.rgb, flood.a );
    #endif
    gl_FragColor = vec4( c, 1.0 );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const asset = (f) => `${import.meta.env?.BASE_URL ?? './'}env/${f}`;

/** Fetch and decode a picture off the main thread. Data, not colour: the shaders decode it. */
async function loadPicture(file, { mips = false, single = false } = {}) {
  const r = await fetch(asset(file));
  if (!r.ok || (r.headers.get('content-type') || '').includes('html')) throw new Error(`${file}: ${r.status}`);
  const image = await createImageBitmap(await r.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const t = new THREE.Texture(image);
  t.name = file;
  t.flipY = false; // already flipped while decoding
  t.wrapS = THREE.RepeatWrapping;
  t.generateMipmaps = mips;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  if (single) { t.format = THREE.RedFormat; t.unpackAlignment = 1; }
  t.onUpdate = () => { image.close?.(); t.onUpdate = null; }; // the GPU has its own copy now
  t.needsUpdate = true;
  return t;
}

/** Sky, sun, image-based light, height fog and the far shore. See SKY above for the numbers. */
export function createSky(scene, renderer) {
  installHeightFog(); // before anything compiles
  const sunDir = new THREE.Vector3().setFromSphericalCoords(
    1, THREE.MathUtils.degToRad(90 - SKY.sunElevation), THREE.MathUtils.degToRad(SKY.sunAzimuth));
  if (renderer) renderer.toneMappingExposure = 1;

  const fog = createHeightFog(sunDir);
  scene.fog = fog;

  // shared by the dome and the mountains
  const air = {
    time: { value: 0 },
    hazeColor: { value: fog.color },
    sunHaze: { value: new THREE.Color().setRGB(...ATMOSPHERE.sunHaze) },
    sunDir: { value: sunDir },
    flood: { value: new THREE.Vector4(0, 0, 0, 0) },
  };
  const uniforms = {
    ...air,
    tSky: { value: null }, ready: { value: 0 }, mist: { value: SKY.mist },
    sunColor: { value: new THREE.Color().setRGB(...SKY.sunColor) },
  };
  const domeMaterial = (defines) => new THREE.ShaderMaterial({
    name: 'SkyDome', defines, uniforms, vertexShader: DOME_VERTEX, fragmentShader: DOME_FRAGMENT,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const domeGeo = new THREE.SphereGeometry(10, 48, 32);
  const sky = new THREE.Mesh(domeGeo, domeMaterial({}));
  sky.name = 'sky';
  sky.frustumCulled = false;
  sky.matrixAutoUpdate = false;
  sky.renderOrder = 900; // last of the solid things: hidden pixels cost nothing
  sky.userData.noShadow = true;
  sky.raycast = () => {};
  scene.add(sky);

  const mountains = createMountains(air);
  scene.add(mountains);

  const sun = new THREE.DirectionalLight(0xffffff, SKY.sunIntensity);
  sun.color.setRGB(...SKY.sunColor);
  sun.position.copy(sunDir).multiplyScalar(100);
  scene.add(sun);
  // light bounced off the ground and water, so shade never goes black
  scene.add(new THREE.HemisphereLight(0xc4d4dc, 0x6b6745, SKY.bounce));

  // ---- light from the sky, made once from the gradient and again when the picture has arrived
  scene.environmentIntensity = SKY.envIntensity;
  let envTarget = null;
  const bakeLight = () => {
    if (!renderer) return;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    const mat = domeMaterial({ FOR_LIGHTING: 1 });
    const dome = new THREE.Mesh(domeGeo, mat);
    dome.frustumCulled = false;
    envScene.add(dome);
    const next = pmrem.fromScene(envScene, 0, 0.1, 100);
    scene.environment = next.texture;
    envTarget?.dispose();
    envTarget = next;
    mat.dispose(); pmrem.dispose();
  };
  bakeLight();

  // ---- pictures: small ones on Low, a sharper sky from High up
  let have = null, job = 0;
  const load = async (level) => {
    const roomy = renderer?.capabilities.maxTextureSize >= 8192;
    const sizes = !roomy || level === 'low' ? ['4k', '4k'] : level === 'medium' ? ['4k', '8k'] : ['6k', '8k'];
    if (have === sizes.join() || !renderer || typeof createImageBitmap !== 'function') return;
    have = sizes.join();
    const mine = ++job, task = beginLoadTask('sky');
    const [picture, color, cover, tops] = await Promise.allSettled([
      loadPicture(`sky_day_${sizes[0]}.webp`),
      loadPicture(`ridges_${sizes[1]}.webp`, { mips: true }),
      loadPicture(`ridges_${sizes[1]}_a.webp`, { mips: true, single: true }),
      fetch(asset('ridges_top.json')).then((r) => r.json()), // outline of the hills; only saves drawing empty sky
    ]);
    task.end();
    const got = [picture, color, cover];
    for (const g of got) if (g.status === 'rejected') console.warn('Sky picture missing, using a plainer sky', g.reason);
    if (mine !== job) { for (const g of got) g.value?.dispose(); return; } // the setting changed meanwhile
    if (picture.value) {
      const first = !uniforms.ready.value;
      uniforms.tSky.value?.dispose();
      uniforms.tSky.value = picture.value;
      uniforms.ready.value = 1;
      if (first) bakeLight();
    }
    if (color.value && cover.value) mountains.userData.setTextures(color.value, cover.value, tops.value);
    else { color.value?.dispose(); cover.value?.dispose(); }
  };
  // Resolves once the first pictures are in place (or failed): worth waiting for behind the loading
  // screen. Loading starts when the settings are known; the timer covers scenes without settings.
  let settled;
  const skyReady = new Promise((r) => { settled = r; });
  if (renderer) {
    const start = () => load(Quality.get('effects')).finally(settled);
    Quality.on('effects', start, { immediate: false });
    setTimeout(() => { if (have === null) start(); }, 4000);
    // the decoded pictures are freed after upload, so fetch them again if the GPU is reset
    renderer.domElement.addEventListener('webglcontextrestored', () => { have = null; start(); });
  } else settled();

  // ---- before each render: time, and whether the fog is ours or someone else's (under water)
  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (...a) {
    before.apply(this, a);
    air.time.value = performance.now() / 1000;
    if (syncHeightFog(scene)) air.flood.value.w = 0;
    else if (scene.fog) { const c = scene.fog.color; air.flood.value.set(c.r, c.g, c.b, 1); }
  };

  return { sky, sun, sunDir, mountains, fog, skyReady };
}
