import { HalfFloatType, Vector2, Vector3, WebGLRenderTarget } from 'three';
import { Pass } from 'postprocessing';
import { screenMaterial } from './fullscreen.js';

const _v = new Vector3(), _dir = new Vector3();

/**
 * Light shafts around the sun in screen space, at quarter resolution.
 * Open sky near the sun glows, anything with depth (trees, boats, hills, water) blocks it, and two
 * blur steps toward the sun smear that into rays. Costs nothing when the sun is out of view.
 * FilmPass adds `texture` (one channel) times `strength`.
 */
export class SunShaftsPass extends Pass {
  /** @param {(out: Vector3) => Vector3} getSunDir writes the direction to the sun into `out` */
  constructor(camera, getSunDir, { taps = 12 } = {}) {
    super('SunShaftsPass');
    this.needsSwap = false;
    this.needsDepthTexture = true;
    this.view = camera;
    this.getSunDir = getSunDir;
    this.strength = 0; // 0..1, how much the sun is in view this frame
    const opts = { depthBuffer: false, type: HalfFloatType };
    this.a = new WebGLRenderTarget(1, 1, opts);
    this.b = new WebGLRenderTarget(1, 1, opts);
    this.a.texture.name = 'Shafts.A';
    this.b.texture.name = 'Shafts.B';
    this.sunUv = new Vector2();
    this.mask = screenMaterial('SunShaftsMask', {
      tDepth: { value: null },
      sunUv: { value: this.sunUv },
      aspect: { value: 1 },
      farDepth: { value: 0.9999 },
    }, /* glsl */`
      uniform highp sampler2D tDepth;
      uniform vec2 sunUv;
      uniform float aspect;
      uniform float farDepth;
      varying vec2 vUv;
      void main() {
        float sky = step( farDepth, texture2D( tDepth, vUv ).r );
        vec2 d = ( vUv - sunUv ) * vec2( aspect, 1.0 );
        float r2 = dot( d, d );
        gl_FragColor = vec4( sky * ( 0.75 * exp( - r2 * 26.0 ) + 0.25 * exp( - r2 * 4.0 ) ) );
      }`);
    this.smear = screenMaterial('SunShaftsSmear', {
      tMask: { value: null },
      sunUv: { value: this.sunUv },
      reach: { value: 1 },
    }, /* glsl */`
      uniform sampler2D tMask;
      uniform vec2 sunUv;
      uniform float reach;
      varying vec2 vUv;
      void main() {
        vec2 stepUv = ( sunUv - vUv ) * reach / float( TAPS );
        float sum = 0.0, total = 0.0;
        for ( int i = 0; i < TAPS; i ++ ) {
          vec2 p = vUv + stepUv * float( i );
          float w = 1.0 - 0.6 * float( i ) / float( TAPS );
          sum += texture2D( tMask, clamp( p, 0.001, 0.999 ) ).r * w;
          total += w;
        }
        gl_FragColor = vec4( sum / total );
      }`, { TAPS: taps });
    this.taps = taps;
  }

  get texture() { return this.a.texture; }

  setDepthTexture(t) { this.mask.uniforms.tDepth.value = t; }

  /** Where the sun is on screen, and how strongly it should count (fades out past the edges). */
  _aim() {
    const cam = this.view;
    const dir = this.getSunDir(_dir);
    cam.getWorldDirection(_v);
    const facing = _v.dot(dir);
    if (facing < 0.15 || dir.y < -0.05) return 0;
    _v.setFromMatrixPosition(cam.matrixWorld).addScaledVector(dir, cam.far * 0.5).project(cam);
    this.sunUv.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5);
    const off = Math.max(Math.abs(_v.x), Math.abs(_v.y));
    const k = Math.min(1, Math.max(0, (1.7 - off) / 0.9));
    return k * k * (3 - 2 * k);
  }

  render(renderer) {
    this.strength = this._aim();
    if (this.strength <= 0.002) return;
    const cam = this.view, m = this.mask.uniforms, s = this.smear.uniforms;
    m.aspect.value = cam.aspect;
    // window depth of something at 97% of the view distance: only the sky is beyond it
    const z = cam.far * 0.97;
    m.farDepth.value = (cam.far / (cam.far - cam.near)) * (1 - cam.near / z);
    this._draw(renderer, this.mask, this.a);
    s.tMask.value = this.a.texture; s.reach.value = 0.9;
    this._draw(renderer, this.smear, this.b);
    s.tMask.value = this.b.texture; s.reach.value = 0.9 / this.taps;
    this._draw(renderer, this.smear, this.a);
  }

  _draw(renderer, material, target) {
    this.fullscreenMaterial = material;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }

  setSize(w, h) {
    const qw = Math.max(1, w >> 2), qh = Math.max(1, h >> 2);
    this.a.setSize(qw, qh);
    this.b.setSize(qw, qh);
  }

  dispose() { this.mask.dispose(); this.smear.dispose(); super.dispose(); }
}
