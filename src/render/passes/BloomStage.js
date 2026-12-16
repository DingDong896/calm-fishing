import { HalfFloatType, Vector2, WebGLRenderTarget } from 'three';
import { MipmapBlurPass, Pass } from 'postprocessing';
import { screenMaterial } from './fullscreen.js';

/**
 * Gentle bloom for real highlights only: sun glitter, the sun itself, wet glints, lamps.
 *
 * Measured in this scene: sky 1 to 1.7, clouds up to 2.5, only the glow right around the sun reaches
 * 4, and glitter is 5 to 70. The soft threshold starts at 2.8, so the sky never hazes over. A very
 * small share of the whole picture (`veil`) is spread too, like light scattering in a lens.
 * Single super-bright pixels are tamed before blurring, so glitter doesn't make the glow flicker.
 */
export class BloomStage extends Pass {
  constructor({ levels = 6, divide = 2, threshold = 4.2, knee = 1.4, veil = 0.012 } = {}) {
    super('BloomStage');
    this.needsSwap = false;
    this.divide = divide;
    this.target = new WebGLRenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType });
    this.target.texture.name = 'Bloom.Highlights';
    this.blur = new MipmapBlurPass();
    this.blur.levels = levels;
    this.blur.radius = 0.8;
    this.fullscreenMaterial = screenMaterial('BloomHighlights', {
      tScene: { value: null },
      texel: { value: new Vector2() },
      curve: { value: new Vector2(threshold, knee) },
      veil: { value: veil },
    }, /* glsl */`
      uniform sampler2D tScene;
      uniform vec2 texel;
      uniform vec2 curve;
      uniform float veil;
      varying vec2 vUv;
      vec4 tap( vec2 o ) {
        vec3 c = texture2D( tScene, vUv + o * texel ).rgb;
        // min() also turns infinities into the cap; the comparison is false for NaN
        c = ( c.r + c.g + c.b >= 0.0 ) ? min( c, vec3( 40.0 ) ) : vec3( 0.0 );
        float w = 1.0 / ( 1.0 + max( c.r, max( c.g, c.b ) ) );
        return vec4( c * w, w );
      }
      void main() {
        vec4 s = tap( vec2( - 1.0, - 1.0 ) ) + tap( vec2( 1.0, - 1.0 ) ) + tap( vec2( - 1.0, 1.0 ) ) + tap( vec2( 1.0, 1.0 ) );
        vec3 c = s.rgb / s.w;
        float b = max( c.r, max( c.g, c.b ) );
        float soft = clamp( b - curve.x + curve.y, 0.0, 2.0 * curve.y );
        soft = soft * soft / ( 4.0 * curve.y );
        gl_FragColor = vec4( c * ( veil + max( soft, b - curve.x ) / max( b, 1e-4 ) ), 1.0 );
      }`);
  }

  get texture() { return this.blur.texture; }

  render(renderer, inputBuffer) {
    const u = this.fullscreenMaterial.uniforms;
    u.tScene.value = inputBuffer.texture;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    this.blur.render(renderer, this.target, null);
  }

  setSize(w, h) {
    const bw = Math.max(1, Math.round(w / this.divide)), bh = Math.max(1, Math.round(h / this.divide));
    this.target.setSize(bw, bh);
    this.blur.setSize(bw, bh);
    this.fullscreenMaterial.uniforms.texel.value.set(this.divide / 2 / w, this.divide / 2 / h);
  }

  initialize(renderer, alpha, type) { this.blur.initialize(renderer, alpha, type); }

  dispose() { this.blur.dispose(); super.dispose(); }
}
