/**
 * The post-processing chain, used by every preset:
 *
 *   scene (half-float, MSAA) -> ambient occlusion -> under water -> sun shafts + bloom -> film grade -> SMAA
 *
 * Low (`postfx` 'off') keeps only what makes the picture look the same: the scene without MSAA, the
 * film grade, and FXAA for the edges. Every preset draws the scene into the same kind of buffer, so
 * switching presets never has to rebuild every shader for a different output.
 *
 * It looks like a composer to RenderPipeline: render(dt), setSize, setPixelRatio, dispose.
 * Loaded with import() by PostFX.js; N8AO is loaded only when ambient occlusion is on.
 */
import { BufferGeometry, Float32BufferAttribute, HalfFloatType, Mesh, OrthographicCamera, Vector3 } from 'three';
import { EdgeDetectionMode, EffectComposer, EffectPass, FXAAEffect, RenderPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { BloomStage } from './BloomStage.js';
import { SunShaftsPass } from './SunShaftsPass.js';
import { FilmPass } from './FilmPass.js';

/**
 * What each `postfx` value switches on. Off and Low use FXAA instead of MSAA: on integrated graphics
 * even two samples cost more than everything else in the chain together.
 */
const LEVELS = {
  off:   { samples: 0, smaa: null, fxaa: true,  bloom: null,                    shafts: 0, sharpen: 0.3 },
  low:   { samples: 0, smaa: null, fxaa: true,  bloom: { levels: 5, divide: 4 }, shafts: 0 },
  high:  { samples: 4, smaa: null,               bloom: { levels: 6, divide: 2 }, shafts: 12 },
  ultra: { samples: 4, smaa: SMAAPreset.HIGH,    bloom: { levels: 7, divide: 2 }, shafts: 18 },
};

/** Camera heights (m above the sea) at which the under-water pass joins and leaves a chain without depth. */
const UW_JOIN = 1.7, UW_LEAVE = 2.7;
const _eye = new Vector3();

/** What each `ao` value means. aoRadius is in metres. */
const AO = {
  low:  { halfRes: true,  aoSamples: 12, denoiseSamples: 6, denoiseRadius: 10 },
  high: { halfRes: false, aoSamples: 20, denoiseSamples: 8, denoiseRadius: 10 },
};

export class PostStack {
  /** Build the chain. Rejects if something can't load; the caller then keeps plain rendering. */
  static async create(renderer, scene, camera, { level = 'low', ao = 'off', getSunDir, underwater = null } = {}) {
    if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) {
      throw new Error('no half-float render targets on this device');
    }
    let N8AO = null;
    if (AO[ao]) {
      try { N8AO = (await import('n8ao')).N8AOPostPass; } catch (e) { console.warn('Ambient occlusion unavailable', e); }
    }
    return new PostStack(renderer, scene, camera, LEVELS[level] || LEVELS.low, AO[ao], N8AO, getSunDir, underwater);
  }

  constructor(renderer, scene, camera, level, aoSettings, N8AO, getSunDir, underwater) {
    this.renderer = renderer;
    this.camera = camera;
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
    if (underwater) {
      // the sea in front of everything while the camera is under it (render/Underwater.js). It needs the
      // depth buffer as a texture, which costs a little every frame: where nothing else needs it, the
      // pass only joins the chain while the camera is down near the water (see _followWater)
      this.underwater = underwater.createPass(level.shafts ? Math.round(level.shafts * 0.9) : 0);
      this._uwIndex = composer.passes.length;
      this._uwFixed = !!level.shafts || !!this.ao;
      this._uwOwner = underwater;
      this._uwOn = this._uwFixed;
      if (this._uwOn) composer.addPass(this.underwater);
    }
    if (level.shafts && getSunDir) {
      this.shafts = new SunShaftsPass(camera, getSunDir, { taps: level.shafts });
      composer.addPass(this.shafts);
    }
    if (level.bloom) {
      this.bloom = new BloomStage(level.bloom);
      composer.addPass(this.bloom);
    }
    // Low draws at 60 % resolution: a light, halo-free sharpen keeps leaves and edges crisp after upscaling
    this.film = new FilmPass({ bloom: this.bloom || null, shafts: this.shafts || null, sharpen: level.sharpen || 0 });
    composer.addPass(this.film);
    if (level.fxaa) {
      // after the grade, like SMAA below: one cheap pass instead of multisampling
      const fxaa = new EffectPass(camera, new FXAAEffect());
      fxaa.encodeOutput = false;
      composer.addPass(fxaa);
    }
    if (level.smaa !== null) {
      // after the grade, on sRGB values, where edges look the way the eye sees them
      const smaa = new EffectPass(camera, new SMAAEffect({ preset: level.smaa, edgeDetectionMode: EdgeDetectionMode.COLOR }));
      smaa.encodeOutput = false; // FilmPass has written sRGB already
      composer.addPass(smaa);
    }
  }

  /** Compile the full-screen passes' own shaders ahead of time, in parallel where the browser can. */
  async compilePasses() {
    const r = this.renderer, previous = r.getRenderTarget();
    const jobs = this.composer.passes.map((pass) => [pass, pass.fullscreenMaterial]);
    if (this.underwater && !this._uwOn) jobs.push([this.underwater, this.underwater.fullscreenMaterial]);
    // the bloom's blur swaps two materials in and out of its own full-screen pass
    const blur = this.bloom?.blur;
    if (blur) jobs.push([blur, blur.downsamplingMaterial], [blur, blur.upsamplingMaterial]);
    for (const [pass, material] of jobs) {
      if (!pass.scene || !pass.camera || !material) continue;
      const own = pass.fullscreenMaterial;
      pass.fullscreenMaterial = material;
      r.setRenderTarget(pass.renderToScreen ? null : this.composer.inputBuffer); // the last pass draws to the canvas
      try { await r.compileAsync(pass.scene, pass.camera); } catch { /* compiles on first use instead */ }
      finally { pass.fullscreenMaterial = own; r.setRenderTarget(previous); }
    }
    await this._compileInner(jobs.map((j) => j[1]));
  }

  /**
   * The materials passes keep for themselves (ambient occlusion's blur and composite, the edge and weight
   * steps of SMAA, the sun shafts' mask...): they draw into the passes' own buffers, and used to compile on
   * the first frame after a graphics change. Their textures (SMAA's lookup images, noise) are sent ahead too.
   */
  async _compileInner(done) {
    const r = this.renderer, skip = new Set(done), found = new Set(), seen = new Set();
    const SKIP = /^(renderer|scene|camera|mainScene|mainCamera|composer|inputBuffer|outputBuffer)$/;
    const walk = (v, depth) => {
      if (!v || typeof v !== 'object' || seen.has(v) || depth > 6) return; // (SMAA's steps sit 6 deep: pass, effects, effect, step, screen, material)
      seen.add(v);
      if (v.isMaterial) { if (!skip.has(v) && (v.isShaderMaterial || v.isRawShaderMaterial)) found.add(v); return; }
      if (v.isTexture || v.isWebGLRenderTarget || v.isBufferGeometry || v.isCamera || v.isScene) return;
      if (v.isObject3D) { if (v.material) walk(v.material, depth + 1); return; }
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
      if (v instanceof Map || v instanceof Set) { for (const x of v.values()) walk(x, depth + 1); return; }
      if (ArrayBuffer.isView(v)) return;
      for (const k of Object.keys(v)) if (!SKIP.test(k)) walk(v[k], depth + 1);
    };
    for (const pass of this.composer.passes) walk(pass, 0);
    if (this.underwater) walk(this.underwater, 0);
    if (!found.size) return;
    const quad = this._warmQuad ||= new Mesh(new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
      .setAttribute('uv', new Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2)));
    const cam = this._warmCam ||= new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const previous = r.getRenderTarget(), jobs = [];
    r.setRenderTarget(this.composer.outputBuffer);
    try {
      for (const m of found) {
        quad.material = m;
        try { jobs.push(r.compileAsync(quad, cam)); } catch { /* compiles on first use instead */ }
        for (const u of Object.values(m.uniforms || {})) {
          const t = u?.value;
          if (t?.isTexture && !t.isRenderTargetTexture && t.version > 0 && t.image) { try { r.initTexture(t); } catch { /* sent on first use */ } }
        }
      }
    } finally { r.setRenderTarget(previous); quad.material = null; }
    await Promise.all(jobs);
  }

  /** The target the scene itself is drawn into (for compiling shaders ahead of time). */
  get sceneTarget() { return this.composer.inputBuffer; }

  /** Bring the under-water pass in when the camera comes within reach of the swell, out when well above. */
  _followWater() {
    const y = this.camera.getWorldPosition(_eye).y;
    const want = this._uwOn ? y < UW_LEAVE : y < UW_JOIN;
    if (want === this._uwOn) return;
    this._uwOn = want;
    if (want) this.composer.addPass(this.underwater, this._uwIndex);
    else this.composer.removePass(this.underwater);
    this._uwOwner.depthChanged?.(); // the scene's depth is now stored differently
  }

  render(dt) {
    if (this.underwater && !this._uwFixed) this._followWater();
    const r = this.renderer, autoClear = r.autoClear;
    r.autoClear = false;
    try { this.composer.render(dt); } finally {
      r.autoClear = autoClear;
      r.setRenderTarget(null);
    }
  }

  setSize(w, h, updateStyle) { this.composer.setSize(w, h, updateStyle); }

  dispose() {
    this._warmQuad?.geometry.dispose();
    if (this.underwater && !this._uwOn) this.underwater.dispose();
    // N8AO's pass has no dispose of its own: the composer's generic one frees only its render targets,
    // materials and textures, not the helpers that hold them (the depth mip atlas with its float
    // target, the full-screen quads). Without this every chain with ambient occlusion left a texture behind.
    const ao = this.ao;
    if (ao) {
      // only its own helpers: the pass also keeps the renderer, scene and camera, which must live on
      for (const key of Object.keys(ao)) {
        if (key !== 'depthMipAtlas' && !/Quad$|depthCopyPass$/.test(key)) continue;
        ao[key]?.dispose?.();
      }
    }
    this.composer.dispose();
  }
}
