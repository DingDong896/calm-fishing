import { NoBlending, ShaderMaterial } from 'three';

/** Vertex shader for pmndrs passes: one big triangle, vUv over the screen. */
const VERT = 'varying vec2 vUv;\nvoid main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 1.0, 1.0 ); }';

/** A material for a full-screen pass: no depth, no blending, no tone mapping or encoding of its own. */
export function screenMaterial(name, uniforms, fragmentShader, defines = {}) {
  return new ShaderMaterial({
    name, uniforms, defines, vertexShader: VERT, fragmentShader,
    blending: NoBlending, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
  });
}
