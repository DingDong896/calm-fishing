import * as THREE from 'three';
import { heightAt, WATER_LEVEL, WORLD_HALF } from './terrain.js';

const DEPTH_HALF = WORLD_HALF; // the depth map covers the whole world mesh
const DEPTH_RES = 512;
const MAX_DEPTH = 4;
const SWELL_NEAR = 0.5, SWELL_FAR = 2.4; // swell size in the shallows / out at sea

/**
 * Warm tropical sea.
 *  - Colour follows real depth (baked from the terrain into a small texture):
 *    clear turquoise in the shallows, teal, then deep blue offshore.
 *  - It's see-through near shore (sand, caustics and fish show through) and
 *    more opaque in deep water.
 *  - Foam rolls in along the beach.
 *  - Small ripples in the normals catch the sun and reflect the sky (scene.environment).
 * Swell is done in the vertex shader; ripples, colour and foam in the fragment shader.
 */
export function createWater(renderer) {
  // dense near the island (about 1 m between vertices) and coarse far out, so the swell you
  // see is the same swell boats ride on (waveAt): x = 200u + 600u^3 for u in -1..1
  const SEG = 400;
  const geo = new THREE.PlaneGeometry(2, 2, SEG, SEG);
  geo.rotateX(-Math.PI / 2); // position.xz is now the world plane
  const warp = (u) => 200 * u + 600 * u * u * u;
  const pa = geo.attributes.position;
  for (let i = 0; i < pa.count; i++) { pa.setX(i, warp(pa.getX(i))); pa.setZ(i, warp(pa.getZ(i))); }
  geo.computeBoundingSphere();

  const depthTex = bakeDepth();
  const rippleTex = makeRippleNormals(renderer);

  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.1, // a touch of roughness spreads the sun glint so it doesn't dazzle
    metalness: 0.0,
    transparent: true,
    // no depth write: the fish you're watching is drawn just after the surface (see SwimmingFish), so its
    // colours stay visible; opaque things (seabed, dock, player) still hide it as normal
    depthWrite: false,
    envMapIntensity: 1.0,
  });

  const uniforms = { uTime: { value: 0 }, uDepth: { value: depthTex }, uHalf: { value: DEPTH_HALF }, uRipple: { value: rippleTex } };

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform sampler2D uDepth;
        uniform float uHalf;
        varying vec3 vWPos;
        // height + analytic slope of a few summed sine waves: a calm ripple in the shallows,
        // a proper rolling swell out at sea (scaled by depth, same as waveAt() below)
        vec3 wave(vec2 p) {
          float dep = texture2D(uDepth, (p + uHalf) / (2.0 * uHalf)).r * ${MAX_DEPTH.toFixed(1)};
          float k = ${SWELL_NEAR.toFixed(2)} + ${(SWELL_FAR - SWELL_NEAR).toFixed(2)} * smoothstep(0.8, 4.0, dep);
          vec2 d1 = normalize(vec2(1.0, 0.4));  float f1 = 0.40, a1 = 0.09, s1 = 0.7;
          vec2 d2 = normalize(vec2(-0.3, 1.0)); float f2 = 0.65, a2 = 0.05, s2 = 1.0;
          vec2 d3 = normalize(vec2(0.7, -0.8)); float f3 = 1.20, a3 = 0.025, s3 = 1.4;
          float p1 = dot(d1, p) * f1 + uTime * s1;
          float p2 = dot(d2, p) * f2 + uTime * s2;
          float p3 = dot(d3, p) * f3 + uTime * s3;
          float h = a1 * sin(p1) + a2 * sin(p2) + a3 * sin(p3);
          vec2 g = d1 * a1 * f1 * cos(p1) + d2 * a2 * f2 * cos(p2) + d3 * a3 * f3 * cos(p3);
          return vec3(h, g) * k;
        }`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        vec3 wv = wave(position.xz);
        objectNormal = normalize(vec3(-wv.y, 1.0, -wv.z));`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.y += wv.x;
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform sampler2D uDepth;
        uniform sampler2D uRipple;
        uniform float uHalf;
        varying vec3 vWPos;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 duv = (vWPos.xz + uHalf) / (2.0 * uHalf);
        float depth = texture2D(uDepth, duv).r * ${MAX_DEPTH.toFixed(1)};
        vec3 shallow = vec3(0.45, 0.90, 0.80);
        vec3 mid     = vec3(0.10, 0.66, 0.72);
        vec3 deep    = vec3(0.04, 0.33, 0.52);
        vec3 col = mix(shallow, mid, smoothstep(0.0, 1.3, depth));
        col = mix(col, deep, smoothstep(1.3, 3.6, depth));

        // foam: a solid edge at the waterline plus bands that roll toward the beach
        float n = vnoise(vWPos.xz * 2.2 + vec2(uTime * 0.12, uTime * 0.08)) * 0.7 + vnoise(vWPos.xz * 6.0 - uTime * 0.2) * 0.3;
        float band = sin(depth * 16.0 - uTime * 1.5 + n * 4.0) * 0.5 + 0.5;
        float foam = smoothstep(0.5, 0.05, depth) * smoothstep(0.78, 0.88, band + n * 0.3);
        foam += smoothstep(0.12, 0.03, depth) * smoothstep(0.25, 0.55, n + 0.3);
        foam = clamp(foam * 0.9, 0.0, 1.0);

        diffuseColor.rgb = mix(col, vec3(1.0, 0.99, 0.96), foam);
        diffuseColor.a = mix(0.42, 0.9, smoothstep(0.0, 3.2, depth));
        diffuseColor.a = max(diffuseColor.a, foam);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.85, foam);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        // wind ripples: two layers of a tiling normal map drifting in different directions.
        // Mipmaps + anisotropic filtering keep them crisp up close and calm (not noisy) far away.
        vec2 q = vWPos.xz;
        vec2 n1 = texture2D(uRipple, q * 0.09 + vec2(uTime * 0.018, uTime * 0.011)).xy * 2.0 - 1.0;
        vec2 n2 = texture2D(uRipple, q * 0.21 + vec2(-uTime * 0.014, uTime * 0.021)).xy * 2.0 - 1.0;
        vec2 n3 = texture2D(uRipple, q * 0.033 + vec2(uTime * 0.006, -uTime * 0.008)).xy * 2.0 - 1.0;
        vec2 rg = (n1 * 0.55 + n2 * 0.35 + n3 * 0.5) * 0.42 * (1.0 - foam);
        normal = normalize(normal + (viewMatrix * vec4(-rg.x, 0.0, -rg.y, 0.0)).xyz);`);
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = WATER_LEVEL;
  mesh.userData.update = (_dt, t) => { uniforms.uTime.value = t; };
  return mesh;
}

/**
 * Tiling ripple normal map: a sum of sine waves with whole-number frequencies
 * (so it wraps seamlessly), steeper and finer at higher frequencies.
 * RG = slope in x / z, packed 0..1.
 */
function makeRippleNormals(renderer) {
  const S = 512, WAVES = 30;
  const waves = [];
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let k = 0; k < WAVES; k++) {
    let kx = 0, ky = 0;
    while (kx === 0 && ky === 0) { kx = Math.round((rand() - 0.5) * 2 * (2 + k)); ky = Math.round((rand() - 0.5) * 2 * (2 + k)); }
    const f = Math.hypot(kx, ky);
    waves.push({ kx, ky, a: 1 / Math.pow(f, 1.35), ph: rand() * Math.PI * 2 });
  }
  const data = new Uint8Array(S * S * 4);
  const TAU = Math.PI * 2;
  let maxG = 0;
  const gx = new Float32Array(S * S), gy = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let dx = 0, dy = 0;
      const u = x / S, v = y / S;
      for (const w of waves) {
        const c = Math.cos(TAU * (w.kx * u + w.ky * v) + w.ph) * w.a * TAU;
        dx += c * w.kx; dy += c * w.ky;
      }
      const i = y * S + x;
      gx[i] = dx; gy[i] = dy;
      maxG = Math.max(maxG, Math.abs(dx), Math.abs(dy));
    }
  }
  for (let i = 0; i < S * S; i++) {
    data[i * 4] = Math.round((gx[i] / maxG * 0.5 + 0.5) * 255);
    data[i * 4 + 1] = Math.round((gy[i] / maxG * 0.5 + 0.5) * 255);
    data[i * 4 + 2] = 255; data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, S, S);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** How big the swell is by water depth (shallows .. open sea). */
export function swellScale(x, z) {
  const d = Math.min(MAX_DEPTH, Math.max(0, WATER_LEVEL - heightAt(x, z)));
  const u = Math.min(1, Math.max(0, (d - 0.8) / 3.2));
  return SWELL_NEAR + (SWELL_FAR - SWELL_NEAR) * u * u * (3 - 2 * u);
}

const _n = (a, b) => { const l = Math.hypot(a, b); return [a / l, b / l]; };
const [d1x, d1z] = _n(1.0, 0.4), [d2x, d2z] = _n(-0.3, 1.0), [d3x, d3z] = _n(0.7, -0.8);

/** Swell height at a point, matching the vertex shader's wave() (for floating things). */
export function waveAt(x, z, t) {
  return swellScale(x, z) * rawWave(x, z, t);
}

function rawWave(x, z, t) {
  return 0.09 * Math.sin((d1x * x + d1z * z) * 0.40 + t * 0.7)
       + 0.05 * Math.sin((d2x * x + d2z * z) * 0.65 + t * 1.0)
       + 0.025 * Math.sin((d3x * x + d3z * z) * 1.20 + t * 1.4);
}

/** Bake water depth around the island into a texture (R = depth / MAX_DEPTH). */
function bakeDepth() {
  const data = new Uint8Array(DEPTH_RES * DEPTH_RES * 4);
  for (let j = 0; j < DEPTH_RES; j++) {
    for (let i = 0; i < DEPTH_RES; i++) {
      const x = -DEPTH_HALF + ((i + 0.5) / DEPTH_RES) * DEPTH_HALF * 2;
      const z = -DEPTH_HALF + ((j + 0.5) / DEPTH_RES) * DEPTH_HALF * 2;
      const d = THREE.MathUtils.clamp(WATER_LEVEL - heightAt(x, z), 0, MAX_DEPTH) / MAX_DEPTH;
      const o = (j * DEPTH_RES + i) * 4;
      data[o] = Math.round(d * 255); data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, DEPTH_RES, DEPTH_RES);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
