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
 * Safe to import in Node (no DOM access at module top level).
 */
import { Vector2 } from 'three';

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
    this.hold = false;               // true while new shaders compile: keep the last picture
    this._targets = new Set();       // objects with setSize(w, h) in drawing-buffer pixels
    this._pr = renderer.getPixelRatio();
    this._updateStyle = true;
    const s = renderer.getSize(new Vector2());
    this._w = s.x || 1;
    this._h = s.y || 1;
  }

  get pixelRatio() { return this._pr; }
  get width() { return this._w; }    // CSS pixels
  get height() { return this._h; }   // CSS pixels

  /** Drawing-buffer size in real pixels (CSS size x pixel ratio, rounded like three does). */
  get bufferWidth() { return Math.floor(this._w * this._pr); }
  get bufferHeight() { return Math.floor(this._h * this._pr); }

  /** Change the pixel ratio; no-op if unchanged. */
  setPixelRatio(pr) {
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
    if (this.hold) return;
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  /**
   * Compile the scene's shaders ahead of time for the way they will really be drawn: drawing into
   * the composer's buffer needs different programs than drawing to the canvas.
   * Works through the materials a few at a time, so the page never stalls for long in one go.
   */
  async compileAsync(sliceMs = 12) {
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
  }

  dispose() {
    this._targets.clear();
    this.composer?.dispose?.();
    this.composer = null;
  }
}
