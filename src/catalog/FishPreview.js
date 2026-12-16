import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createFishModel, animateFish } from '../fishing/fishModel.js';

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

  /** Put one fish in the studio, angled three-quarters, and frame the camera to fit it. */
  _stage(fish, w, h) {
    if (this.current) this.scene.remove(this.current);
    const m = this._model(fish);
    m.rotation.set(0, Math.PI / 2 - 0.35, 0);
    m.position.set(0, 0, 0);
    this.scene.add(m);
    this.current = m;
    this.renderer.setSize(w, h, false);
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
    this.stopLive();
    const m = this._stage(fish, w, h);
    animateFish(m, 0.4, 0.4);
    this.scene.overrideMaterial = silhouette ? this.silhouetteMat : null;
    this.renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = null;
    const url = this.renderer.domElement.toDataURL('image/png');
    this.shots.set(key, url);
    return url;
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
export function getFishPreview() {
  if (!shared) shared = new FishPreview();
  return shared;
}
