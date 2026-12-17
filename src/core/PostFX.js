import * as THREE from 'three';
import { Quality } from '../render/Quality.js';
import { GRAPHICS_KEYS } from './Settings.js';
import { installFilmToneMapping } from '../render/passes/filmLook.js';
import { installShadowCascade } from '../render/passes/shadowCascade.js';
import { Underwater } from '../render/Underwater.js';
import { terrainTexturesLoading } from '../world/terrainMaterial.js';

// both patch three's shared shader text, so they have to run before any material compiles
const FILM_TONE_MAPPING = installFilmToneMapping();
const WIDE_SHADOWS = installShadowCascade();

/** Half-size in metres of the sharp shadow box, by shadow map size (about 3 cm per texel or finer). */
const NEAR_HALF = { 1024: 22, 2048: 32, 4096: 46 };
const PENUMBRA = 0.075;    // soft edge of the sharp shadows, in metres
const WIDE_HALF = 80;      // the wide map covers this far from the island's centre
const WIDE_SIZE = 2048;
const SUN_DIST = 130;      // how far back the shadow cameras stand from what they look at

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _c = new THREE.Vector3(), _fwd = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Rendering polish: sun shadows, the film look and the post-processing chain.
 *
 * Shadows: a sharp box around the player that moves with them, plus a wide map of the whole island
 * that is redrawn only when something changed (trees, buildings) or the view moved a long way.
 *
 * Post-processing follows the `postfx` and `ao` settings, through render/passes/PostStack.js. Even
 * 'off' (Low) draws the scene into the same kind of buffer and grades it there; only without
 * half-float buffers does the game draw straight to the canvas, graded by the renderer's tone mapping.
 * Bloom only picks up real highlights (see BloomStage.js), so the bright sky stays clean.
 *
 * Changing a graphics setting changes many shaders at once. Instead of compiling them all on the next
 * frame (a freeze of several seconds on integrated graphics), the picture holds still while they are
 * compiled in the background, then drawing carries on with the new settings.
 */
export class PostFX {
  constructor(game) {
    this.game = game;
    const r = game.renderer;
    r.toneMapping = FILM_TONE_MAPPING; // AgX with the game's grade
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = true;
    // PCFShadowMap: r0.187 removed PCFSoftShadowMap (WebGLShadowMap swaps it for PCF with a warning),
    // so this is the same look without the console warning. Softness comes from shadow.radius.
    r.shadowMap.type = THREE.PCFShadowMap;
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this._setupSunShadow();

    this.underwater = new Underwater(game); // the view from under the sea; its pass joins the chain below
    this.stack = null;
    this._queued = false;
    this._job = 0;
    this.ready = Promise.resolve(); // settles when the chain for the current settings is in place
    // these run when the settings attach, and again on every change
    Quality.on('postfx', () => this._queueStack(), { immediate: false });
    Quality.on('ao', () => this._queueStack(), { immediate: false });
    this._settling = 0;
    Quality.on('*', (key) => { if (GRAPHICS_KEYS.includes(key)) this._settle(); });
  }

  /**
   * After graphics settings change: hold the picture, let every listener finish (a preset changes many
   * keys), then compile what the next frame will need without blocking the page.
   */
  _settle() {
    const job = ++this._settling, pipeline = this.game.pipeline;
    pipeline.hold = true;
    const release = () => { if (job === this._settling) pipeline.hold = false; };
    const timeout = new Promise((resolve) => setTimeout(resolve, 12000)); // never hold forever
    const work = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await this.ready;
      // a sharper ground texture set for the new setting: in place before its upload below (not on a drawn frame)
      await Promise.race([terrainTexturesLoading(), new Promise((resolve) => setTimeout(resolve, 5000))]);
      if (job !== this._settling) return;
      await this.stack?.compilePasses?.();
      this.underwater.prepareCompile();
      await pipeline.compileAsync();
      if (job === this._settling) await pipeline.warmDraw();
    })();
    this.settled = Promise.race([work, timeout]).catch((e) => console.warn('Shader pre-compile skipped', e)).finally(release);
  }

  // ------------------------------------------------------------------------- post-processing

  /** Rebuild the chain once after a burst of setting changes (a preset changes both keys). */
  _queueStack() {
    if (this._queued) return;
    this._queued = true;
    this.ready = Promise.resolve().then(() => { this._queued = false; return this._buildStack(); });
  }

  async _buildStack() {
    const job = ++this._job, { renderer, scene, camera, pipeline } = this.game;
    const level = Quality.get('postfx'), ao = Quality.get('ao');
    const key = `${level}/${ao}`;
    if (key === this._stackKey) return;
    let stack = null;
    {
      try {
        const { PostStack } = await import('../render/passes/PostStack.js');
        if (job !== this._job) return this.ready; // settings changed again while loading
        stack = await PostStack.create(renderer, scene, camera, { level, ao, getSunDir: (out) => this.readSunDir(out), underwater: this.underwater });
      } catch (e) {
        console.warn('Post-processing unavailable, drawing without it', e);
      }
      if (job !== this._job) { stack?.dispose(); return this.ready; }
    }
    const old = this.stack;
    this.stack = stack;
    this._stackKey = key;
    pipeline.setComposer(stack);
    old?.dispose();
  }

  // ------------------------------------------------------------------------- sun shadows

  /** Direction from the ground to the sun, as the sky currently has it. */
  readSunDir(out) { return out.copy(this.game.world.sunDir).normalize(); }

  _setupSunShadow() {
    const { world, scene } = this.game;
    const sun = world.sun;
    this.readSunDir(this.sunDir);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = SUN_DIST * 2;
    sun.shadow.bias = -0.00018;
    sun.shadow.normalBias = 0.035;
    scene.add(sun.target);
    this.staticSun = false;
    this._wideAt = new THREE.Vector3(1e9, 0, 0); // camera position at the last redraw
    this._wideDue = 0;                           // seconds until a requested redraw (0 = none waiting)
    this._wideAge = 0;
    this._muted = [];
    this._lastT = 0;
    // things that change what casts a shadow: redraw once their animation has finished
    const later = () => this.refreshWideShadow(4.5);
    const { forestry, structure, home, dockUpgrades } = this.game;
    for (const s of [forestry, structure, home, dockUpgrades]) s?.subscribe?.(later);

    if (!WIDE_SHADOWS) return;
    // a black light that only carries the wide shadow map; it must come after the sun in the scene
    const wide = new THREE.DirectionalLight(0x000000, 0);
    wide.name = 'wide-shadow';
    wide.castShadow = true;
    wide.shadow.autoUpdate = false;
    wide.shadow.mapSize.set(WIDE_SIZE, WIDE_SIZE);
    wide.shadow.bias = -0.0006;
    wide.shadow.normalBias = 0.12;
    wide.shadow.radius = 1.6;
    scene.add(wide, wide.target);
    this.wide = wide;
    this.refreshWideShadow(1);
  }

  /**
   * The Basic shadow setting: the sun itself carries the island-wide map, redrawn only when something
   * changed. Trees, houses and rocks stay grounded at almost no cost per frame; things that move
   * (the angler, boats) cast none.
   */
  setStaticShadows(on) {
    if (on === this.staticSun) return;
    this.staticSun = on;
    const sh = this.game.world.sun.shadow;
    if (on) {
      if (this.wide) this.wide.castShadow = this.wide.visible = false;
    } else {
      this._unmute();
      sh.autoUpdate = true;
      sh.bias = -0.00018; sh.normalBias = 0.035;
      sh.camera.near = 1; sh.camera.far = SUN_DIST * 2;
      sh.camera.right = -1; // followShadow() sets the sharp box up again
      if (this.wide) this.wide.castShadow = this.wide.visible = this.game.world.sun.castShadow;
    }
    this.refreshWideShadow();
  }

  /** Ask for the island-wide shadow map to be redrawn, after `delay` seconds. */
  refreshWideShadow(delay = 0.01) {
    this._wideDue = this._wideDue > 0 ? Math.min(this._wideDue, delay) : delay;
  }

  /** Keep the sharp shadow box on the action, snapped to whole texels so edges don't shimmer. */
  followShadow(focus) {
    if (this.staticSun) { this._stepStatic(); return; }
    const { world, camera } = this.game;
    const sun = world.sun, sh = sun.shadow, cam = sh.camera;
    this.readSunDir(this.sunDir);
    const half = NEAR_HALF[sh.mapSize.x] || 32;
    if (cam.right !== half) {
      cam.left = cam.bottom = -half; cam.right = cam.top = half;
      cam.updateProjectionMatrix();
    }
    const texel = (2 * half) / sh.mapSize.x;
    sh.radius = PENUMBRA / texel;
    // lean the box toward what the camera sees: less of it is wasted behind the player
    camera.getWorldDirection(_fwd);
    _fwd.y = 0;
    _c.set(focus.x, 0, focus.z).addScaledVector(_fwd, half * 0.4);
    this._place(sun, _c, SUN_DIST, texel);
    if (this.wide) this._stepWide();
  }

  /** Aim a shadow light at `c`, moved to the nearest texel as seen from the sun. */
  _place(light, c, dist, texel) {
    const d = this.sunDir;
    _x.crossVectors(UP, d).normalize();
    _y.crossVectors(d, _x);
    const px = Math.round(c.dot(_x) / texel) * texel - c.dot(_x);
    const py = Math.round(c.dot(_y) / texel) * texel - c.dot(_y);
    c.addScaledVector(_x, px).addScaledVector(_y, py);
    light.target.position.copy(c);
    light.position.copy(c).addScaledVector(d, dist);
    light.target.updateMatrixWorld();
    light.updateMatrixWorld();
  }

  /** The box that holds the whole island, as seen from the sun. */
  _wideBox(cam) {
    // seen from the sun the flat island is squashed vertically, so the box can be too
    const tall = Math.min(WIDE_HALF, WIDE_HALF * Math.max(0.2, this.sunDir.y) + 14);
    cam.left = -WIDE_HALF; cam.right = WIDE_HALF; cam.top = tall; cam.bottom = -tall;
    cam.near = 1; cam.far = 400;
    cam.updateProjectionMatrix();
  }

  _unmute() {
    for (const o of this._muted) o.castShadow = true;
    this._muted.length = 0;
  }

  _muteMovers() {
    for (const root of this._movers()) {
      root?.traverse?.((o) => { if (o.castShadow && !o.isLight) { o.castShadow = false; this._muted.push(o); } });
    }
  }

  /** Basic shadows: the sun's map covers the island and is redrawn only when asked to. */
  _stepStatic() {
    const { renderer, world, camera } = this.game;
    const sun = world.sun, sh = sun.shadow;
    sh.autoUpdate = false;
    if (this._drewWide) { this._drewWide = false; this._unmute(); }
    const now = performance.now() / 1000, dt = Math.min(0.1, now - this._lastT);
    this._lastT = now;
    if (!sun.castShadow) return;
    this._wideAge += dt;
    // redraw after the sun has moved a little. (Not after a long walk: the plants draw the same shadow
    // shapes from any distance, see vegetationLOD.js, and redrawing the whole island at once was a stall.)
    if (this._wideDue <= 0 && this._wideAge > 10 && this.readSunDir(_c).dot(this.sunDir) < 0.9995) this.refreshWideShadow();
    if (this._wideDue <= 0) return;
    this._wideDue -= dt;
    if (this._wideDue > 0) return;
    this._wideDue = 0;
    this._wideAge = 0;
    this._wideAt.copy(camera.position);
    this.readSunDir(this.sunDir);
    this._wideBox(sh.camera);
    sh.bias = -0.0006; sh.normalBias = 0.12; sh.radius = 1.6;
    this._place(sun, _c.set(0, 0, 0), 200, 0.1);
    this._muteMovers();
    sh.needsUpdate = true;
    renderer.shadowMap.needsUpdate = true;
    this._drewWide = true;
  }

  /** Runs every frame: redraws the wide map when it's due, on a frame of its own. */
  _stepWide() {
    const { renderer, world, camera } = this.game;
    const sun = world.sun, wide = this.wide, sh = wide.shadow;
    if (this._drewWide) { // the frame after a redraw: back to normal
      this._drewWide = false;
      sun.shadow.autoUpdate = true;
      this._unmute();
      renderer.shadowMap.needsUpdate = true;
    }
    if (wide.castShadow !== sun.castShadow) { // the Shadows setting was switched
      wide.castShadow = wide.visible = sun.castShadow;
      if (sun.castShadow) this.refreshWideShadow();
    }
    const now = performance.now() / 1000, dt = Math.min(0.1, now - this._lastT);
    this._lastT = now;
    if (!wide.castShadow) return;
    this._wideAge += dt;
    // (redrawn only when something that casts changed: the plants' shadow casters are the same from any
    // distance, see vegetationLOD.js, so a long walk or sail no longer redraws the whole island at once)
    if (this._wideDue <= 0) return;
    this._wideDue -= dt;
    if (this._wideDue > 0) return;

    this._wideDue = 0;
    this._wideAge = 0;
    this._wideAt.copy(camera.position);
    this._wideBox(sh.camera);
    this._place(wide, _c.set(0, 0, 0), 200, 0.1);
    // this frame draws only the wide map, without the things that wander about
    this._muteMovers();
    sun.shadow.autoUpdate = false;
    sh.needsUpdate = true;
    renderer.shadowMap.needsUpdate = true;
    this._drewWide = true;
  }

  /** Objects that move around, so they must not leave a shadow behind in the wide map. */
  _movers() {
    const g = this.game;
    return [g.modes?.get('shore')?.player?.object, g.modes?.get('boat')?.boat, g.world.ferry?.group, g.world.ferry?.crate];
  }

  /** Mark meshes to cast/receive shadows (call after building things). */
  static shadows(root, { cast = true, receive = true } = {}) {
    root.traverse((o) => {
      if (!o.isMesh || o.userData.noShadow) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (m && (m.transparent || m.isMeshBasicMaterial || m.isPointsMaterial)) return; // glass, glows, particles
      o.castShadow = cast;
      o.receiveShadow = receive;
    });
  }
}
