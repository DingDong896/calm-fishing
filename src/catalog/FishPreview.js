import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createFishModel, animateFish, skinStep } from '../fishing/fishModel.js';

/** Milliseconds per frame for making stills ahead of time (prepare). */
const PREPARE_MS = 4;
const _size = new THREE.Vector2();
// stills are made from the game loop (pumpPreviews) once it calls in, so their share shows up in the game's own
// frame budget; until then (and without a game) they run on their own animation frames
let driven = false;

/**
 * Small studio renderer for fish portraits in the catalog: soft lighting, a
 * studio environment for reflections, and each model framed to fit.
 *  - snapshot(fish, { silhouette }) -> image URL (cached), for grid cards
 *  - live(fish, container) puts a slowly turning 3D view in the detail panel
 */
export class FishPreview {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping; // keeps colours true, unlike the muted film look of the world
    this.renderer.toneMappingExposure = 0.88;
    this.renderer.setClearColor(0x000000, 0);
    // big enough for every picture (stills draw into a corner of it), so it is never resized while the game runs
    this.renderer.setSize(420, 260, false);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.6;
    pmrem.dispose();
    const key = new THREE.DirectionalLight('#fff1dc', 2.2);
    key.position.set(1.5, 2.5, 3);
    const rim = new THREE.DirectionalLight('#bfe6ff', 1.2);
    rim.position.set(-2, 1, -2);
    this.scene.add(key, rim, new THREE.HemisphereLight('#ffffff', '#8aa0a8', 0.6));

    this.camera = new THREE.PerspectiveCamera(28, 1.6, 0.05, 20);
    this.models = new Map();
    this.shots = new Map();
    this.silhouetteMat = new THREE.MeshBasicMaterial({ color: '#14232d', toneMapped: false });
    this.current = null;
    this._raf = 0;
  }

  _model(fish) {
    let m = this.models.get(fish.id);
    if (!m) { m = createFishModel(fish); this.models.set(fish.id, m); }
    return m;
  }

  /**
   * Put one fish in the studio, angled three-quarters, and frame the camera to fit it.
   * exact: the canvas is made w x h (the live view and snapshot); otherwise the picture is drawn into the
   * lower left w x h of the canvas, which only grows (a canvas resize waits on the graphics process, a
   * tenth of a second on integrated graphics, and stills of different sizes take turns).
   */
  _stage(fish, w, h, exact = true) {
    if (this.current) this.scene.remove(this.current);
    const m = this._model(fish);
    m.rotation.set(0, Math.PI / 2 - 0.35, 0);
    m.position.set(0, 0, 0);
    this.scene.add(m);
    this.current = m;
    const r = this.renderer, now = r.getSize(_size);
    const cw = exact ? w : Math.max(w, now.x), ch = exact ? h : Math.max(h, now.y);
    if (now.x !== cw || now.y !== ch) r.setSize(cw, ch, false);
    r.setViewport(0, 0, w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    m.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(m, true); // precise: from the real vertices, so the fish fills the frame
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const fitH = size.y / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
    const fitW = size.x / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect);
    const dist = Math.max(fitH, fitW) * 1.08 + size.z / 2;
    this.camera.position.set(center.x, center.y + dist * 0.1, center.z + dist);
    this.camera.lookAt(center);
    return m;
  }

  /** Still image of a fish (or its dark silhouette, for species not caught yet). */
  snapshot(fish, { silhouette = false, w = 320, h = 200 } = {}) {
    const key = `${fish.id}:${silhouette}:${w}x${h}`;
    if (this.shots.has(key)) return this.shots.get(key);
    this._draw(fish, { silhouette, w, h });
    const url = this.renderer.domElement.toDataURL('image/png');
    this.shots.set(key, url);
    return url;
  }

  /**
   * Make a still ahead of time, a few milliseconds per frame: the skin painted a step at a time, the model, its
   * textures sent to the studio's graphics card one per frame, then the picture (encoded off the main thread).
   * onReady(url) once it is there; snapshot() of the same fish and options then returns it at once.
   * A still asked for again while queued just gets the extra onReady; urgent puts it at the front.
   */
  prepare(fish, opts = {}, onReady = null, urgent = false) {
    const { silhouette = false, w = 320, h = 200 } = opts;
    const key = `${fish.id}:${silhouette}:${w}x${h}`;
    const done = this.shots.get(key);
    if (done) { onReady?.(done); return; }
    this._queue ||= [];
    let job = this._queue.find((j) => j.key === key);
    if (!job) {
      job = { key, tag: opts.tag, fish, opts: { silhouette, w, h }, ready: [], steps: null };
      job.steps = this._prepareSteps(job);
      if (urgent) this._queue.unshift(job); else this._queue.push(job);
    } else if (urgent && this._queue[0] !== job) {
      this._queue.splice(this._queue.indexOf(job), 1);
      this._queue.unshift(job);
    }
    if (onReady) job.ready.push(onReady);
    if (!this._pumping) { this._pumping = true; if (!driven) requestAnimationFrame(() => this._pump()); }
  }

  /** Drop every still not started yet (a closed catalog). */
  cancelPrepare(filter = () => true) {
    if (this._queue) this._queue = this._queue.filter((j) => j.started || !filter(j));
  }

  _pump() {
    const q = this._queue, t0 = performance.now();
    // a small budget: the game is drawing meanwhile. One step at least, so it always gets on
    while (q.length && performance.now() - t0 < PREPARE_MS) {
      const job = q[0];
      job.started = true;
      let r;
      try { r = job.steps.next(); } catch (e) { console.warn('fish portrait failed', e); r = { done: true }; }
      if (r.done) { q.shift(); continue; }
      // 'frame': a heavier step comes next (or just ran): it gets a frame of its own
      if (r.value === 'wait' || (r.value === 'frame' && performance.now() - t0 > 0.3)) break;
    }
    if (!q.length) this._pumping = false;
    else if (!driven) requestAnimationFrame(() => this._pump());
  }

  *_prepareSteps(job) {
    const { fish, opts, key } = job;
    // (each heavier step starts a frame of its own: 'frame' ends this frame's share)
    while (!skinStep(fish)) yield;
    if (!this.models.has(fish.id)) { yield 'frame'; this._model(fish); yield 'frame'; }
    if (this.shots.has(key)) { for (const fn of job.ready) fn(this.shots.get(key)); return; }
    const m = this._model(fish), r = this.renderer;
    // its shaders, compiled in the background (a first draw with a shader still compiling waits for it)
    if (!opts.silhouette && r.compileAsync) {
      let done = false;
      r.compileAsync(m, this.camera, this.scene).then(() => { done = true; }, () => { done = true; });
      while (!done) yield 'wait';
    }
    yield 'frame';
    // the detail panel's turning fish has the canvas: wait until it is let go
    while (this._raf) yield 'wait';
    // Then in one step: its textures (a silhouette needs none), the new shaders looked over, the picture drawn
    // and its read-back started. On integrated graphics the first call of a frame that needs an answer from the
    // graphics process waits for it to catch up with the game's own drawing (tens of ms); together, that wait
    // is paid once here and once more for the read-back, rather than for every texture and shader.
    if (!opts.silhouette) {
      const seen = new Set();
      m.traverse((o) => {
        for (const mat of o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : []) {
          for (const k in mat) {
            const v = mat[k];
            if (!v?.isTexture || seen.has(v)) continue;
            seen.add(v);
            const p = r.properties.get(v);
            if (!(p.__webglInit && p.__version === v.version)) { try { r.initTexture(v); } catch { /* sent on first use instead */ } }
          }
        }
      });
      for (const p of r.info.programs || []) {
        if (p.__ready || !p.isReady()) continue;
        p.__ready = true;
        p.getUniforms(); p.getAttributes();
      }
    }
    this._draw(fish, opts, false);
    // read back without waiting (a fence, checked once a frame), then encoded off the main thread
    const pixels = yield* this._readBack(opts.w, opts.h);
    const blob = pixels ? yield* this._encode(pixels) : null;
    let url = blob ? URL.createObjectURL(blob) : null;
    if (!url) { this._draw(fish, opts); url = r.domElement.toDataURL('image/png'); } // the plain way, if that failed
    if (!this.shots.has(key)) this.shots.set(key, url);
    for (const fn of job.ready) fn(this.shots.get(key));
  }

  /**
   * The lower left w x h (CSS pixels) of the canvas as straight RGBA rows, top row first; null if the browser
   * can't. Read into a buffer on the graphics side and collected once a fence says it's there, so nothing waits
   * (reading the canvas straight away, as toDataURL and toBlob do, waits for the graphics process to catch up).
   */
  *_readBack(w, h) {
    const r = this.renderer, gl = r.getContext();
    if (!gl.fenceSync) return null;
    const pr = r.getPixelRatio(), pw = Math.round(w * pr), ph = Math.round(h * pr);
    const buf = gl.createBuffer();
    let sync = null;
    try {
      r.setRenderTarget(null);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, pw * ph * 4, gl.STREAM_READ);
      gl.readPixels(0, 0, pw, ph, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      for (;;) {
        const s = gl.clientWaitSync(sync, 0, 0);
        if (s === gl.WAIT_FAILED) return null;
        if (s !== gl.TIMEOUT_EXPIRED) break;
        yield 'wait';
      }
      const px = new Uint8Array(pw * ph * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      // the canvas holds premultiplied colour, bottom row first: as a picture file it is straight, top row first
      const out = new ImageData(pw, ph), d = out.data, row = pw * 4;
      for (let y = 0; y < ph; y++) {
        const s0 = (ph - 1 - y) * row, d0 = y * row;
        for (let i = 0; i < row; i += 4) {
          const a = px[s0 + i + 3];
          if (a === 255) { d[d0 + i] = px[s0 + i]; d[d0 + i + 1] = px[s0 + i + 1]; d[d0 + i + 2] = px[s0 + i + 2]; d[d0 + i + 3] = 255; } else if (a) {
            const k = 255 / a;
            d[d0 + i] = Math.min(255, Math.round(px[s0 + i] * k)); d[d0 + i + 1] = Math.min(255, Math.round(px[s0 + i + 1] * k));
            d[d0 + i + 2] = Math.min(255, Math.round(px[s0 + i + 2] * k)); d[d0 + i + 3] = a;
          }
        }
      }
      return out;
    } catch {
      return null;
    } finally {
      if (sync) gl.deleteSync(sync);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(buf);
    }
  }

  /** ImageData -> PNG blob, encoded off the main thread (a plain 2D canvas: no graphics process involved). */
  *_encode(image) {
    const c = this._enc ||= document.createElement('canvas');
    c.width = image.width; c.height = image.height;
    (this._encCtx ||= c.getContext('2d', { willReadFrequently: true })).putImageData(image, 0, 0);
    let out = null, settled = false;
    try { c.toBlob((b) => { out = b; settled = true; }, 'image/png'); } catch { return null; }
    while (!settled) yield 'wait';
    return out;
  }

  _draw(fish, { silhouette = false, w = 320, h = 200 } = {}, exact = true) {
    this.stopLive();
    const m = this._stage(fish, w, h, exact);
    animateFish(m, 0.4, 0.4);
    this.scene.overrideMaterial = silhouette ? this.silhouetteMat : null;
    this.renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = null;
  }

  /**
   * Behind the loading screen: compile a fish's shaders and look them over (species share them), so the first
   * picture during play doesn't wait for the graphics process to do it.
   */
  async warm(fish) {
    const r = this.renderer, m = this._model(fish);
    await r.compileAsync(m, this.camera, this.scene);
    for (const p of r.info.programs || []) {
      if (p.__ready || !p.isReady()) continue;
      p.__ready = true;
      p.getUniforms(); p.getAttributes();
    }
  }

  /** Slowly turning live view inside `container` (the canvas is moved into it). */
  live(fish, container, w = 420, h = 260) {
    this.stopLive();
    const m = this._stage(fish, w, h);
    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = 'auto';
    container.appendChild(canvas);
    const t0 = performance.now();
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      m.rotation.y = Math.PI / 2 - 0.35 + Math.sin(t * 0.5) * 0.6;
      animateFish(m, t, 0.5, 6);
      this.renderer.render(this.scene, this.camera);
      this._raf = requestAnimationFrame(tick);
    };
    tick();
  }

  stopLive() {
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    const c = this.renderer.domElement;
    if (c.parentNode) c.parentNode.removeChild(c);
  }
}

/** One shared studio renderer for every fish picture (catalog, catch card), so there's a single WebGL context. */
let shared = null;

/** Called by the game once per frame, before it draws: a few milliseconds of still-making (FishPreview.prepare). */
export function pumpPreviews() {
  driven = true;
  if (shared?._pumping) shared._pump();
}
export function getFishPreview() {
  if (!shared) shared = new FishPreview();
  return shared;
}
