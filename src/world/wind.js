import { Vector2 } from 'three';

/**
 * One wind for the whole island: grass, flowers, leaves and seagrass all read the same uniforms, so
 * a gust that rolls over the meadow also reaches the trees behind it.
 *
 * In a material:
 *
 *   mat.onBeforeCompile = (shader) => {
 *     addWind(shader);                                   // uniforms + GLSL functions below
 *     shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
 *       vec3 root = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
 *       vec3 push = windSway(root, flex, phase);         // world-space offset in metres
 *       ...`);
 *   };
 *
 * GLSL (world space, x/z on the ground; every function is cheap enough for a vertex shader):
 *   float windGust(vec2 xz)                              0 calm .. 1 in the middle of a gust
 *   vec2  windPush(vec2 xz)                              direction * strength, about 0..1.3 long
 *   vec3  windSway(vec3 root, float flex, float phase)   offset in metres. `flex` is how far this vertex
 *         leans in a full gust (0 at the root, e.g. 0.15 at a grass tip, 0.3 at a branch end); `phase`
 *         (0..1) keeps neighbours from moving in step
 *   vec3  windFlutter(vec3 pos, float amount, float phase)  small quick leaf shiver, offset in metres
 *
 * Offsets are in world space. Rotated instances must turn them back, see windToLocal().
 * Safe to import in Node.
 */
export const WIND_DIR = new Vector2(0.86, 0.51).normalize(); // where the wind blows to (x, z)

export const windUniforms = {
  uWindTime: { value: 0 },
  uWindDir: { value: WIND_DIR },
  uWindStrength: { value: 1 },   // 0 still air, 1 a fresh sea breeze, 2 a storm
};

/** Uniforms and functions; goes before main() in a vertex shader. */
export const WIND_GLSL = /* glsl */`
#ifndef WIND_GLSL
#define WIND_GLSL
uniform float uWindTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
float windGust(vec2 xz) {
  // long fronts that travel downwind, broken up sideways so they never look like ruled lines
  float along = dot(xz, uWindDir), across = dot(xz, vec2(-uWindDir.y, uWindDir.x));
  float warp = sin(across * 0.11 + uWindTime * 0.13) * 2.6 + sin(across * 0.043 - 1.7) * 5.0;
  float a = sin((along + warp) * 0.16 - uWindTime * 1.05);
  float b = sin((along - warp * 0.6) * 0.39 + across * 0.07 - uWindTime * 1.9);
  float c = sin(along * 0.045 + across * 0.03 - uWindTime * 0.31);   // calm spells and busy spells
  return smoothstep(-0.55, 1.5, a * 0.75 + b * 0.3 + c * 0.45);
}
vec2 windPush(vec2 xz) {
  float g = windGust(xz);
  float turn = sin(uWindTime * 0.23 + xz.x * 0.05) * 0.35;           // the direction wanders a little
  vec2 d = uWindDir + vec2(-uWindDir.y, uWindDir.x) * turn;
  return d * (0.18 + g) * uWindStrength;
}
vec3 windSway(vec3 root, float flex, float phase) {
  vec2 push = windPush(root.xz);
  float p = phase * 6.2832;
  float lively = 0.25 + length(push);
  // plants lean over in the gust and spring back around that lean
  vec2 o = push * (0.75 + 0.25 * sin(uWindTime * 2.3 + p + dot(root.xz, vec2(0.9, 0.7))));
  o += vec2(sin(uWindTime * 3.1 + p * 2.0 + root.x * 1.3), cos(uWindTime * 2.7 + p + root.z * 1.1)) * 0.16 * lively;
  o *= flex;
  return vec3(o.x, -dot(o, o) / max(0.02, flex * 4.0), o.y);         // tips dip as they bend
}
vec3 windFlutter(vec3 pos, float amount, float phase) {
  float t = uWindTime * 6.5 + phase * 6.2832, k = amount * (0.3 + windGust(pos.xz)) * uWindStrength;
  return vec3(sin(t + pos.y * 5.0), sin(t * 1.31 + pos.x * 4.0) * 0.6, cos(t * 0.87 + pos.z * 5.0)) * k;
}
/** World offset -> local offset of an instance (rotation + scale without shear). */
vec3 windToLocal(vec3 offset, mat4 m) {
  vec3 s = vec3(dot(m[0].xyz, m[0].xyz), dot(m[1].xyz, m[1].xyz), dot(m[2].xyz, m[2].xyz));
  return (transpose(mat3(m)) * offset) / max(s, vec3(1e-6));
}
#endif
`;

/** Add the wind uniforms and functions to a shader inside onBeforeCompile (also for depth materials). */
export function addWind(shader) {
  Object.assign(shader.uniforms, windUniforms);
  if (!shader.vertexShader.includes('#define WIND_GLSL')) {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${WIND_GLSL}`);
  }
  return shader;
}

/** Advance the wind; called once per frame with the game clock in seconds. */
export function updateWind(t) { windUniforms.uWindTime.value = t; }

/** 0 still, 1 normal breeze, up to 2 for a storm. */
export function setWindStrength(v) { windUniforms.uWindStrength.value = Math.max(0, v); }
