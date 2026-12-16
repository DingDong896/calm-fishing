/**
 * The post-processing chain (Medium and up; Low never loads this file):
 *
 *   scene (half-float, MSAA) -> ambient occlusion -> sun shafts + bloom -> film grade -> SMAA
 *
 * It looks like a composer to RenderPipeline: render(dt), setSize, setPixelRatio, dispose.
 * Loaded with import() by PostFX.js; N8AO is loaded only when ambient occlusion is on.
 */
import { HalfFloatType } from 'three';
import { EdgeDetectionMode, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { BloomStage } from './BloomStage.js';
import { SunShaftsPass } from './SunShaftsPass.js';
import { FilmPass } from './FilmPass.js';

/** What each `postfx` value switches on. Two MSAA samples on Medium: integrated graphics feel every extra one. */
const LEVELS = {
  low:   { samples: 2, smaa: null,               bloom: { levels: 5, divide: 4 }, shafts: 0 },
  high:  { samples: 4, smaa: null,               bloom: { levels: 6, divide: 2 }, shafts: 12 },
  ultra: { samples: 4, smaa: SMAAPreset.HIGH,    bloom: { levels: 7, divide: 2 }, shafts: 18 },
};

/** What each `ao` value means. aoRadius is in metres. */
const AO = {
  low:  { halfRes: true,  aoSamples: 12, denoiseSamples: 6, denoiseRadius: 10 },
  high: { halfRes: false, aoSamples: 20, denoiseSamples: 8, denoiseRadius: 10 },
};

export class PostStack {
  /** Build the chain. Rejects if something can't load; the caller then keeps plain rendering. */
  static async create(renderer, scene, camera, { level = 'low', ao = 'off', getSunDir } = {}) {
    if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) {
      throw new Error('no half-float render targets on this device');
    }
    let N8AO = null;
    if (AO[ao]) {
      try { N8AO = (await import('n8ao')).N8AOPostPass; } catch (e) { console.warn('Ambient occlusion unavailable', e); }
    }
    return new PostStack(renderer, scene, camera, LEVELS[level] || LEVELS.low, AO[ao], N8AO, getSunDir);
  }

  constructor(renderer, scene, camera, level, aoSettings, N8AO, getSunDir) {
    this.renderer = renderer;
    const autoClear = renderer.autoClear;
    const composer = new EffectComposer(renderer, { frameBufferType: HalfFloatType, multisampling: level.samples });
    renderer.autoClear = autoClear; // the composer turns it off for good; render() below does it per frame
    composer.outputBuffer.samples = 0; // only full-screen passes draw there: no need for MSAA
    this.composer = composer;

    composer.addPass(new RenderPass(scene, camera));

    if (N8AO && aoSettings) {
      const s = composer.inputBuffer;
      const pass = new N8AO(scene, camera, s.width, s.height);
      const c = pass.configuration;
      c.transparencyAware = false; // otherwise it would draw every transparent object twice more
      c.gammaCorrection = false;
      c.aoRadius = 1.5;
      c.distanceFalloff = 0.8;
      c.intensity = 1.8;
      Object.assign(c, aoSettings);
      this.ao = pass;
      composer.addPass(pass);
    }
    if (level.shafts && getSunDir) {
      this.shafts = new SunShaftsPass(camera, getSunDir, { taps: level.shafts });
      composer.addPass(this.shafts);
    }
    this.bloom = new BloomStage(level.bloom);
    composer.addPass(this.bloom);
    this.film = new FilmPass({ bloom: this.bloom, shafts: this.shafts || null });
    composer.addPass(this.film);
    if (level.smaa !== null) {
      // after the grade, on sRGB values, where edges look the way the eye sees them
      const smaa = new EffectPass(camera, new SMAAEffect({ preset: level.smaa, edgeDetectionMode: EdgeDetectionMode.COLOR }));
      smaa.encodeOutput = false; // FilmPass has written sRGB already
      composer.addPass(smaa);
    }
  }

  /** The target the scene itself is drawn into (for compiling shaders ahead of time). */
  get sceneTarget() { return this.composer.inputBuffer; }

  render(dt) {
    const r = this.renderer, autoClear = r.autoClear;
    r.autoClear = false;
    try { this.composer.render(dt); } finally {
      r.autoClear = autoClear;
      r.setRenderTarget(null);
    }
  }

  setSize(w, h, updateStyle) { this.composer.setSize(w, h, updateStyle); }

  dispose() { this.composer.dispose(); }
}
