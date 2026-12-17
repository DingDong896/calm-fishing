/**
 * RenderPipeline: the single owner of the renderer's size, pixel ratio and final draw.
 *
 * Every pixel-ratio or size change (adaptive quality, the Resolution setting, window resize)
 * must go through setPixelRatio()/setSize() here, so that later full-screen passes (composer,
 * AO, reflection and wake targets) resize together with the canvas. Those passes register
 * through addResizeTarget(); the post-processing chain is set by core/PostFX.js with setComposer().
 *
 * Without a composer (only when post-processing can't run), render(dt) = renderer.render(scene, camera).
 * While `hold` is set nothing is drawn, so the canvas keeps showing the last picture (see PostFX._settle).
 * Size and pixel-ratio changes made meanwhile wait for the next drawn frame: resizing the canvas wipes it,
 * which would show the page background instead of the held picture (e.g. switching to Low lowers the resolution).
 * Safe to import in Node (no DOM access at module top level).
 */
import { BackSide, DoubleSide, FrontSide, Group, MeshDepthMaterial, Vector2, WebGLRenderTarget } from 'three';
import { runWarmups, nextFrame } from './warmup.js';

export class RenderPipeline {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   */
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.composer = null;            // the post-processing chain (render/passes/PostStack.js) or null
    this._hold = false;              // true while new shaders compile: keep the last picture
    this._pendingPr = null;          // a pixel ratio / size asked for while holding
    this._pendingSize = null;
    this._targets = new Set();       // objects with setSize(w, h) in drawing-buffer pixels
    this._pr = renderer.getPixelRatio();
    this._updateStyle = true;
    this._warmJob = 0;               // the latest compileAsync; an older background warm-up stops
    const s = renderer.getSize(new Vector2());
    this._w = s.x || 1;
    this._h = s.y || 1;
  }

  /** Integrated or mobile graphics (by the name the browser gives), where compiling while drawing shows. */
  get slowGpu() {
    if (this._slowGpu === undefined) {
      let name = '';
      try {
        const gl = this.renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
        name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
      } catch { /* unknown: treated as fast */ }
      this._slowGpu = /Intel(?!.*\bArc\b)|UHD|Iris|HD Graphics|Mali|Adreno|PowerVR|Radeon\(TM\)|Vega \d|SwiftShader|llvmpipe|Basic Render/i.test(name);
    }
    return this._slowGpu;
  }

  /** While true nothing is drawn and the canvas is not resized, so the last picture stays on screen. */
  get hold() { return this._hold; }
  set hold(v) { this._hold = !!v; }

  get pixelRatio() { return this._pr; }
  get width() { return this._w; }    // CSS pixels
  get height() { return this._h; }   // CSS pixels

  /** Drawing-buffer size in real pixels (CSS size x pixel ratio, rounded like three does). */
  get bufferWidth() { return Math.floor(this._w * this._pr); }
  get bufferHeight() { return Math.floor(this._h * this._pr); }

  /** Change the pixel ratio; no-op if unchanged. */
  setPixelRatio(pr) {
    if (this._hold) { this._pendingPr = pr; return; }
    if (Math.abs(pr - this._pr) < 1e-6 && Math.abs(pr - this.renderer.getPixelRatio()) < 1e-6) return;
    this._pr = pr;
    this.renderer.setPixelRatio(pr);
    this._resizeTargets();
  }

  /**
   * Change the canvas size in CSS pixels.
   * @param {boolean} [updateStyle=true] passed to renderer.setSize (false keeps the canvas CSS size)
   */
  setSize(w, h, updateStyle = true) {
    if (this._hold) { this._pendingSize = [w, h, updateStyle]; return; }
    this._w = w; this._h = h; this._updateStyle = updateStyle;
    this.renderer.setSize(w, h, updateStyle);
    this._resizeTargets();
  }

  /** Register a pass/target that must follow the drawing-buffer size. Returns an unregister fn. */
  addResizeTarget(t) {
    this._targets.add(t);
    t.setSize?.(this.bufferWidth, this.bufferHeight);
    return () => this._targets.delete(t);
  }

  /** Use a composer for the final draw (null = plain renderer.render). */
  setComposer(composer) {
    this.composer = composer;
    if (composer) {
      composer.setPixelRatio?.(this._pr);
      composer.setSize?.(this._w, this._h, this._updateStyle);
    }
  }

  _resizeTargets() {
    const c = this.composer;
    if (c) { c.setPixelRatio?.(this._pr); c.setSize?.(this._w, this._h, this._updateStyle); }
    const bw = this.bufferWidth, bh = this.bufferHeight;
    for (const t of this._targets) t.setSize?.(bw, bh);
  }

  /** Draw one frame. dt (seconds) is passed on to the composer. */
  render(dt = 0) {
    if (this._hold) return;
    // changes that waited for the hold: applied right before drawing, so the canvas is never seen empty
    if (this._pendingSize) { const [w, h, u] = this._pendingSize; this._pendingSize = null; this.setSize(w, h, u); }
    if (this._pendingPr !== null) { const pr = this._pendingPr; this._pendingPr = null; this.setPixelRatio(pr); }
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  /**
   * Compile the scene's shaders ahead of time for the way they will really be drawn: drawing into
   * the composer's buffer needs different programs than drawing to the canvas.
   * Works through the materials a few at a time, so the page never stalls for long in one go.
   */
  async compileAsync(sliceMs = 12) {
    const r = this.renderer, scene = this.scene, camera = this.camera, ctx = { renderer: r, scene, camera };
    const job = ++this._warmJob;
    await runWarmups(ctx, { now: true });
    // things that only show up later in play (render/warmup.js): compiled in the background once the game
    // runs, where the driver can compile in parallel; otherwise right here with the scene
    // (on integrated graphics the driver's work on them still held up drawing now and then, a few hundred
    // milliseconds at a time: there they are compiled with the scene too, behind the loading screen)
    const parallel = r.extensions.has('KHR_parallel_shader_compile') && !this.slowGpu;
    const extra = parallel ? [] : await runWarmups(ctx, { now: false });
    const visiting = new Group();
    visiting.name = 'warm-up';
    for (const o of extra) visiting.add(o);
    if (extra.length) scene.add(visiting);
    try {
      await this._compileScene(sliceMs);
      await this.compileShadows();
    } finally { if (extra.length) scene.remove(visiting); }
    await this.finishPrograms(sliceMs);
    if (parallel) this._warmLater(job, ctx);
  }

  /**
   * Draw the scene once where it isn't seen (the post-processing chain's scene buffer). On Direct3D the browser
   * builds each shader's final form for the buffer it draws into on its first real draw, a wait the program
   * compile ahead doesn't cover (up to a second in all on integrated graphics after a graphics change): this
   * way it falls in the loading screen or the held picture, not on the first frame shown.
   */
  async warmDraw() {
    const r = this.renderer, target = this.composer?.sceneTarget;
    if (!target) return;
    const previous = r.getRenderTarget();
    r.setRenderTarget(target);
    try { r.render(this.scene, this.camera); } catch (e) { console.warn('Warm-up draw skipped', e); } finally { r.setRenderTarget(previous); }
    await nextFrame();
    await nextFrame();
  }

  /**
   * Finish the programs compiled ahead. The first time three draws with a program it reads back its info log and
   * its list of uniforms and attributes, each a wait on the graphics process (on integrated graphics often longer
   * than the compile itself): after a graphics change that came to a second on the first drawn frame. Done here
   * a few programs at a time instead. Programs still compiling are left for a later call (or their first draw).
   */
  async finishPrograms(sliceMs = 8) {
    const r = this.renderer;
    let start = performance.now();
    for (const p of [...(r.info.programs || [])]) {
      if (p.__finished) continue;
      try {
        if (!p.isReady()) continue;
        p.getUniforms(); p.getAttributes();
        p.__finished = true;
      } catch { /* left for its first draw */ }
      if (performance.now() - start > sliceMs) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        start = performance.now();
      }
    }
  }

  /**
   * Compile the warm-up objects one at a time without drawing them, a moment after the game is running and
   * not while the picture is held. A newer compileAsync (a graphics change) takes over from an older run.
   */
  async _warmLater(job, ctx) {
    try {
      for (let i = 0; i < 30; i++) await nextFrame(); // the first frames after loading or a change come first
      while (this._hold) { if (job !== this._warmJob) return; await nextFrame(); }
      if (job !== this._warmJob) return;
      const objects = await runWarmups(ctx, { now: false });
      // one mesh at a time, so the driver never has more than a shader or two on its hands at once
      const meshes = [];
      for (const o of objects) o.traverse((m) => { if (m.isMesh) meshes.push(m); });
      const r = this.renderer;
      for (const m of meshes) {
        if (job !== this._warmJob) return;
        while (this._hold) await nextFrame();
        const previous = r.getRenderTarget();
        r.setRenderTarget(this.composer?.sceneTarget ?? null);
        let done;
        try { done = r.compileAsync(m, this.camera, this.scene); } finally { r.setRenderTarget(previous); }
        await done;
        await this.finishPrograms(4);
        await nextFrame();
      }
    } catch (e) {
      console.warn('Warm-up skipped', e);
    }
  }

  /**
   * The shadow pass's own shaders: the renderer makes a depth material per caster on the first frame that draws
   * shadows and compiles it right there (half a second or more on integrated graphics after a graphics change).
   * Here the same depth materials are compiled ahead, in parallel: three keeps one program per shader key, so
   * the shadow pass then finds them ready. The stand-ins stay: a caster outside the shadow box today may come
   * into it later, and its program has to be there then too (they are freed with the pipeline).
   */
  async compileShadows() {
    const r = this.renderer, scene = this.scene;
    if (!r.shadowMap.enabled) return;
    let light = null;
    scene.traverseVisible((o) => { if (!light && o.isLight && !o.isPointLight && o.castShadow && o.shadow) light = o; });
    if (!light) return;
    const cam = light.shadow.camera;
    // the shadow pass draws without the scene's fog and environment, into a render target
    const shadowScene = Object.create(scene);
    shadowScene.fog = null; shadowScene.environment = null; shadowScene.overrideMaterial = null;
    this._shadowRT ||= new WebGLRenderTarget(1, 1);
    const warm = this._shadowWarm ||= { base: null, made: new Map(), list: [] };
    warm.base ||= new MeshDepthMaterial();
    const SIDE = { [FrontSide]: BackSide, [BackSide]: FrontSide, [DoubleSide]: DoubleSide };
    // as WebGLShadowMap.getDepthMaterial does it
    const depthFor = (object, m) => {
      let d = object.customDepthMaterial;
      if (!d) {
        d = warm.made.get(m);
        if (!d) { d = warm.base.clone(); warm.made.set(m, d); warm.list.push(d); }
      }
      d.visible = m.visible; d.wireframe = m.wireframe;
      d.side = m.shadowSide !== null ? m.shadowSide : SIDE[m.side];
      d.alphaMap = m.alphaMap; d.alphaTest = m.alphaToCoverage === true ? 0.5 : m.alphaTest; d.map = m.map;
      d.clipShadows = m.clipShadows; d.clippingPlanes = m.clippingPlanes; d.clipIntersection = m.clipIntersection;
      d.displacementMap = m.displacementMap; d.displacementScale = m.displacementScale; d.displacementBias = m.displacementBias;
      d.wireframeLinewidth = m.wireframeLinewidth; d.linewidth = m.linewidth;
      return d;
    };
    const casters = [];
    const visit = (o) => {
      if (!o.visible) return;
      if ((o.isMesh || o.isLine || o.isPoints) && o.castShadow && o.material) casters.push(o);
      for (const c of o.children) visit(c);
    };
    visit(scene);
    const seen = new Set(), pending = [];
    let start = performance.now();
    for (const o of casters) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const depth = mats.filter((m) => m && m.visible).map((m) => depthFor(o, m));
      if (!depth.length) continue;
      // one stand-in per kind of caster: the object itself (its instancing, skinning, morphs) with the depth material
      const key = depth.map((d) => d.uuid).join() + (o.isInstancedMesh ? 'i' : '') + (o.isSkinnedMesh ? 's' : '') + (o.isBatchedMesh ? 'b' : '')
        + (o.geometry?.morphAttributes?.position ? 'm' : '') + (o.receiveShadow ? 'r' : '') + (o.instanceColor ? 'c' : '');
      if (seen.has(key)) continue;
      seen.add(key);
      const proxy = Object.create(o);
      proxy.children = [];
      proxy.material = Array.isArray(o.material) ? o.material.map((m) => (m && m.visible ? depthFor(o, m) : m)) : depth[0];
      const previous = r.getRenderTarget();
      r.setRenderTarget(this._shadowRT);
      try { pending.push(r.compileAsync(proxy, cam, shadowScene)); } catch { /* compiled on first use instead */ } finally { r.setRenderTarget(previous); }
      if (performance.now() - start > 8) { await new Promise((resolve) => setTimeout(resolve, 0)); start = performance.now(); }
    }
    await Promise.all(pending);
  }

  /** Free the shadow pass's stand-in materials (and so their programs, unless the shadow pass uses them). */
  releaseShadowWarm() {
    const warm = this._shadowWarm;
    if (!warm) return;
    this._shadowWarm = null;
    for (const d of warm.list) d.dispose();
    warm.base?.dispose();
  }

  async _compileScene(sliceMs) {
    const r = this.renderer, scene = this.scene, camera = this.camera;
    const seen = new Set(), owners = [];
    scene.traverse((o) => {
      if (!o.material) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      if (list.every((m) => seen.has(m))) return;
      for (const m of list) seen.add(m);
      owners.push(o);
    });
    const pending = [];
    let start = performance.now();
    for (const o of owners) {
      const previous = r.getRenderTarget();
      r.setRenderTarget(this.composer?.sceneTarget ?? null);
      try { pending.push(r.compileAsync(o, camera, scene)); } finally { r.setRenderTarget(previous); }
      if (performance.now() - start > sliceMs) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        start = performance.now();
      }
    }
    await Promise.all(pending);
    await this.uploadTextures(sliceMs);
  }

  /**
   * Send the scene's textures to the graphics card ahead of time as well. three.js does it the first time
   * a texture is drawn, which on integrated graphics stalls that frame by 10 to 60 ms per texture: the
   * first look around after loading, or after a graphics change, would stutter.
   */
  async uploadTextures(sliceMs = 12) {
    const r = this.renderer, found = new Set();
    const visit = (v) => {
      if (Array.isArray(v)) { for (const x of v) visit(x); return; }
      if (v?.isTexture && !v.isRenderTargetTexture && v.version > 0 && v.image) found.add(v);
    };
    this.scene.traverse((o) => {
      if (!o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        for (const k in m) if (m[k]?.isTexture) visit(m[k]);
        if (m.uniforms) for (const k in m.uniforms) visit(m.uniforms[k]?.value);
        if (typeof m.userData?.textures === 'function') visit(m.userData.textures()); // added in onBeforeCompile
      }
    });
    let start = performance.now();
    for (const t of found) {
      const p = r.properties.get(t);
      if (p.__webglInit && p.__version === t.version) continue; // already there
      try { r.initTexture(t); } catch { /* uploads on first use instead */ }
      if (performance.now() - start > sliceMs) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        start = performance.now();
      }
    }
  }

  dispose() {
    this.releaseShadowWarm();
    this._shadowRT?.dispose();
    this._targets.clear();
    this.composer?.dispose?.();
    this.composer = null;
  }
}
