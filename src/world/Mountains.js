import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../core/heightFog.js';

/**
 * The far shore: wooded islands, headlands and mountain ridges in four layers around the sea.
 *
 * They are pictures (rendered from real 3D terrain by tools/blender/mountains.py) on big open
 * cylinders centred on the island, at the distance each layer was rendered for, so near layers slide
 * past far ones as you sail. Haze is added here, live: more for each layer, more toward the water
 * line, warm toward the sun, with slow drifting mist. Nothing here can be bumped into: sail more than
 * ROAM metres out and the far shore keeps its distance.
 *
 * Drawn after everything solid, at the very back of the depth buffer, so any hill, tree or boat
 * hides them and the camera's view distance never cuts them off.
 */
const EYE = 5;                        // height the pictures were rendered from
const ROAM = 360;                     // up to here the near layers really get closer
const MAX = 1.6, GAMMA = 2.2;         // colour encoding, see tools/build-mountains.mjs
const ROWS = [182, 228, 273, 319];    // strip heights in the 8k image
const SEG = 256;                      // columns around; matches ridges_top.json
const RINGS = 5;
const TOTAL = ROWS.reduce((a, b) => a + b, 0);

// nearest first. dist: cylinder radius; lat: lowest and highest angle in the picture (degrees);
// haze: optical thickness of the air in front at sea level; top: height where it has thinned out
const LAYERS = [
  { dist: 950,  lat: [-0.6, 7.4],  haze: 0.30, top: 34 },
  { dist: 1700, lat: [-0.5, 9.5],  haze: 0.58, top: 80 },
  { dist: 2850, lat: [-0.4, 11.6], haze: 1.02, top: 170 },
  { dist: 5000, lat: [-0.3, 13.7], haze: 1.65, top: 360 },
];

const VERTEX = /* glsl */`
  attribute vec2 angle; // u around, elevation in the picture 0..1
  varying vec2 vAngle;
  varying vec3 vRay;
  varying float vHeight;
  varying float vBanks;
  uniform float haze;
  uniform float top;
  uniform float time;
  void main() {
    vAngle = angle;
    vec3 p = position;
    vHeight = p.y;
    float away = length( cameraPosition.xz );
    p.xz += cameraPosition.xz * max( 0.0, 1.0 - ${ROAM.toFixed(1)} / max( away, 1.0 ) );
    vRay = p - cameraPosition;
    // banks of mist lying on the water, sliding along slowly: thick in places, nearly gone in others
    float a = angle.x * 6.2831853;
    float h = max( position.y, 0.0 );
    float wave = sin( a * 7.0 + time * 0.011 + haze * 9.0 ) + 0.8 * sin( a * 13.0 - time * 0.008 + haze * 4.0 )
      + 0.5 * sin( a * 29.0 + time * 0.015 + h * 9.0 / top ) + 0.3 * sin( a * 47.0 - time * 0.021 - h * 14.0 / top );
    vBanks = smoothstep( -1.5, 2.0, wave );
    gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
    gl_Position.z = gl_Position.w; // behind everything
  }`;

const FRAGMENT = /* glsl */`
  uniform sampler2D tColor;
  uniform sampler2D tCover;
  uniform vec2 rows;       // bottom and top of this strip in the image
  uniform float haze;
  uniform float top;
  uniform vec3 hazeColor;
  uniform vec3 sunHaze;
  uniform vec3 sunDir;
  uniform vec4 flood;      // plain fog colour and amount (under water)
  varying vec2 vAngle;
  varying vec3 vRay;
  varying float vHeight;
  varying float vBanks;
  ${ATMOSPHERE_GLSL}
  void main() {
    vec2 uv = vec2( vAngle.x, mix( rows.x, rows.y, vAngle.y ) );
    float cover = texture2D( tCover, uv ).r;
    cover *= smoothstep( 0.0, 0.03, 1.0 - vAngle.y ); // the strip above must not bleed in
    if ( cover < 0.004 ) discard;
    vec3 c = pow( texture2D( tColor, uv ).rgb, vec3( ${GAMMA.toFixed(2)} ) ) * ${MAX.toFixed(2)};
    float h = max( vHeight, 0.0 );
    float low = exp( - h / top );
    float tau = haze * ( 0.5 + 0.5 * low ) + vBanks * ( 0.35 + haze ) * exp( - h * ( 4.2 - 2.4 * vBanks ) / top )
      + ( 0.6 + 0.7 * vBanks ) * exp( - h * 11.0 / top ); // the sea at the horizon is all haze: meet it softly
    vec3 T = exp( - tau * vec3( 0.86, 1.0, 1.2 ) );
    vec3 air = atmosphere( normalize( vRay ), hazeColor, sunHaze, sunDir );
    c = mix( air, c, T );
    gl_FragColor = vec4( mix( c, flood.rgb, flood.a ), cover );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb *= cover;
  }`;

/** One layer's cylinder. `used` (0..100 per column) leaves out the empty sky above the hills. */
function stripGeometry(L, used) {
  const pos = [], angle = [], index = [];
  const d = L.dist / Math.cos(Math.PI / SEG / 2); // so the flat sides average out at the right distance
  for (let s = 0; s < SEG; s++) {
    if (used && !used[s]) continue;
    const first = pos.length / 3;
    for (let r = 0; r <= RINGS; r++) {
      for (let side = 0; side < 2; side++) {
        // neighbours share the height of the edge between them, so there are no cracks
        const full = used ? Math.max(used[(s + side) % SEG], used[(s + side + SEG - 1) % SEG]) / 100 : 1;
        const v = (r / RINGS) * full, el = THREE.MathUtils.degToRad(L.lat[0] + (L.lat[1] - L.lat[0]) * v);
        const u = (s + side) / SEG, az = (0.5 - u) * Math.PI * 2;
        pos.push(Math.sin(az) * d, EYE + Math.tan(el) * L.dist, Math.cos(az) * d);
        angle.push(u, v);
      }
      if (r < RINGS) { const k = first + r * 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('angle', new THREE.Float32BufferAttribute(angle, 2));
  geo.setIndex(index);
  return geo;
}

/**
 * @param {object} air  shared uniforms from Sky.js: time, hazeColor, sunHaze, sunDir, flood
 * @returns {THREE.Group & { userData: { setTextures(color, cover, tops?): void } }}
 */
export function createMountains(air) {
  const group = new THREE.Group();
  group.name = 'mountains';
  group.visible = false; // until the pictures are there
  const tColor = { value: null }, tCover = { value: null };
  let row = 0;
  LAYERS.forEach((L, i) => {
    const top = 1 - (row + 1) / TOTAL, bottom = 1 - (row + ROWS[i] - 1) / TOTAL;
    row += ROWS[i];
    const geo = stripGeometry(L, null);
    const mat = new THREE.ShaderMaterial({
      name: 'Mountains',
      vertexShader: VERTEX, fragmentShader: FRAGMENT,
      uniforms: {
        ...air, tColor, tCover,
        rows: { value: new THREE.Vector2(bottom, top) }, haze: { value: L.haze }, top: { value: L.top },
      },
      side: THREE.DoubleSide, depthWrite: false, fog: false,
      // premultiplied "over", but kept in the solid-object list so water and glass draw on top
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      transparent: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `ridge-${i}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 904 - i; // after the sky dome (900), farthest layer first
    mesh.userData.noShadow = true;
    mesh.raycast = () => {};
    group.add(mesh);
  });
  group.userData.setTextures = (color, cover, tops) => {
    LAYERS.forEach((L, i) => {
      if (tops?.[i]?.length !== SEG) return; // no outline: keep the full band
      group.children[i].geometry.dispose();
      group.children[i].geometry = stripGeometry(L, tops[i]);
    });
    const old = [tColor.value, tCover.value];
    tColor.value = color; tCover.value = cover;
    group.visible = !!(color && cover);
    for (const t of old) t?.dispose();
  };
  return group;
}
