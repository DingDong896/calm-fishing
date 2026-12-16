import { Color, Vector2 } from 'three';
import { Pass } from 'postprocessing';
import { FILM_LOOK_GLSL } from './filmLook.js';
import { screenMaterial } from './fullscreen.js';

/**
 * The last full-screen step: adds bloom and sun shafts, darkens the corners a touch, tone maps and
 * grades (filmLook.js), adds very light grain, and writes sRGB. One pass, so it stays cheap.
 * `grain` also hides banding in smooth skies.
 */
export class FilmPass extends Pass {
  constructor({ bloom = null, shafts = null, bloomStrength = 1.1, vignette = 0.2, grain = 0.018, sharpen = 0 } = {}) {
    super('FilmPass');
    this.bloom = bloom;
    this.shafts = shafts;
    this.shaftStrength = 0.65;
    this.frame = 0;
    this.sunColor = new Color('#fff0da');
    const defines = {};
    if (bloom) defines.USE_BLOOM = '';
    if (shafts) defines.USE_SHAFTS = '';
    if (sharpen > 0) defines.USE_SHARPEN = '';
    this.fullscreenMaterial = screenMaterial('Film', {
      tScene: { value: null },
      tBloom: { value: null },
      tShafts: { value: null },
      bloomStrength: { value: bloomStrength },
      shaftColor: { value: new Color(0, 0, 0) },
      exposure: { value: 1 },
      vignette: { value: vignette },
      grain: { value: grain },
      sharpen: { value: sharpen },
      texel: { value: new Vector2() },
      aspect: { value: 1 },
      seed: { value: 0 },
    }, /* glsl */`
      uniform sampler2D tScene;
      uniform sampler2D tBloom;
      uniform sampler2D tShafts;
      uniform float bloomStrength;
      uniform vec3 shaftColor;
      uniform float exposure;
      uniform float vignette;
      uniform float grain;
      uniform float sharpen;
      uniform vec2 texel;
      uniform float aspect;
      uniform float seed;
      varying vec2 vUv;
      ${FILM_LOOK_GLSL}
      vec3 readScene( vec2 uv ) {
        vec3 c = texture2D( tScene, uv ).rgb;
        return ( c.r + c.g + c.b >= 0.0 ) ? min( c, vec3( 200.0 ) ) : vec3( 0.0 ); // a NaN pixel becomes black
      }
      float hash( vec2 p ) {
        vec3 q = fract( vec3( p.xyx ) * 0.1031 );
        q += dot( q, q.yzx + 33.33 );
        return fract( ( q.x + q.y ) * q.z );
      }
      void main() {
        vec3 c = readScene( vUv );
        #ifdef USE_SHARPEN
          vec3 n = readScene( vUv + vec2( texel.x, 0.0 ) ), s = readScene( vUv - vec2( texel.x, 0.0 ) );
          vec3 e = readScene( vUv + vec2( 0.0, texel.y ) ), w = readScene( vUv - vec2( 0.0, texel.y ) );
          vec3 lo = min( c, min( min( n, s ), min( e, w ) ) ), hi = max( c, max( max( n, s ), max( e, w ) ) );
          c = clamp( c + ( c * 4.0 - n - s - e - w ) * sharpen, lo, hi ); // never overshoots, so no halos
        #endif
        #ifdef USE_BLOOM
          c += texture2D( tBloom, vUv ).rgb * bloomStrength;
        #endif
        #ifdef USE_SHAFTS
          // shows on darker things in front of the sun; a sky that is bright already gains little
          c += shaftColor * texture2D( tShafts, vUv ).r / ( 1.0 + 1.5 * dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) );
        #endif
        vec2 d = ( vUv - 0.5 ) * vec2( mix( 1.0, aspect, 0.35 ), 1.0 );
        c *= 1.0 - vignette * smoothstep( 0.12, 0.62, dot( d, d ) * 1.45 );
        c = filmToneMap( c * exposure );
        c = mix( c * 12.92, 1.055 * pow( c, vec3( 0.41666 ) ) - 0.055, step( vec3( 0.0031308 ), c ) );
        float luma = dot( c, vec3( 0.3, 0.59, 0.11 ) );
        float g = hash( gl_FragCoord.xy + seed ) + hash( gl_FragCoord.yx + seed * 1.7 + 19.0 ) - 1.0;
        c += g * ( grain * ( 1.0 - 0.75 * luma ) + 0.003 );
        gl_FragColor = vec4( c, 1.0 );
      }`, defines);
  }

  render(renderer, inputBuffer, outputBuffer) {
    const u = this.fullscreenMaterial.uniforms;
    u.tScene.value = inputBuffer.texture;
    u.exposure.value = renderer.toneMappingExposure;
    if (this.bloom) u.tBloom.value = this.bloom.texture;
    if (this.shafts) {
      u.tShafts.value = this.shafts.texture;
      u.shaftColor.value.copy(this.sunColor).multiplyScalar(this.shafts.strength * this.shaftStrength);
    }
    this.frame = (this.frame + 1) % 64;
    u.seed.value = this.frame * 7.31;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  setSize(w, h) {
    const u = this.fullscreenMaterial.uniforms;
    u.texel.value.set(1 / w, 1 / h);
    u.aspect.value = w / h;
  }
}
