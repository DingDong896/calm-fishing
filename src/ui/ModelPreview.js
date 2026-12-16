import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Generic little studio renderer for UI previews (furniture, boats).
 *  snapshot(key, build, { w, h }) -> cached image URL of the model build() returns
 *  live(key, build, container)    -> slowly turning 3D view inside container
 * Models are framed automatically from their bounding box, seen three-quarters from the front.
 */
export class ModelPreview {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping; // keeps colours true, unlike the muted film look of the world
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoft was removed in r0.187 (it fell back to PCF anyway)
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    pmrem.dispose();
    const key = new THREE.DirectionalLight('#fff1dc', 2.2);
    key.position.set(2, 4, 3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005;
    this.key = key;
    const rim = new THREE.DirectionalLight('#bfe6ff', 0.9);
    rim.position.set(-3, 2, -2);
    this.scene.add(key, key.target, rim, new THREE.HemisphereLight('#ffffff', '#b8a68a', 0.5));
    this.ground = new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.ShadowMaterial({ opacity: 0.18 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
    this.camera = new THREE.PerspectiveCamera(30, 1.4, 0.01, 200);
    this.models = new Map();
    this.shots = new Map();
    this.current = null;
    this._raf = 0;
  }

  _model(key, build) {
    let m = this.models.get(key);
    if (!m) { m = build(); this.models.set(key, m); }
    return m;
  }

  _stage(key, build, w, h, yaw = -0.55) {
    if (this.current) this.scene.remove(this.current);
    const m = this._model(key, build);
    m.rotation.y = yaw;
    this.scene.add(m);
    this.current = m;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const box = new THREE.Box3().setFromObject(m);
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.15, size.length() / 2);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = (radius / Math.sin(Math.min(fov, fov * this.camera.aspect) / 2)) * 0.92;
    const dir = new THREE.Vector3(0, 0.42, 1).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 50; this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(center);
    this.ground.position.set(center.x, box.min.y + 0.001, center.z);
    this.ground.scale.setScalar(radius * 1.6);
    const s = this.key.shadow.camera;
    s.left = s.bottom = -radius * 1.5; s.right = s.top = radius * 1.5; s.near = 0.1; s.far = radius * 12;
    s.updateProjectionMatrix();
    this.key.position.copy(center).add(new THREE.Vector3(radius * 1.5, radius * 3, radius * 2));
    this.key.target.position.copy(center);
    return m;
  }

  snapshot(key, build, { w = 300, h = 210 } = {}) {
    const k = `${key}:${w}x${h}`;
    if (this.shots.has(k)) return this.shots.get(k);
    this.stopLive();
    const m = this._stage(key, build, w, h);
    m.userData.update?.(0.5);
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL('image/png');
    this.shots.set(k, url);
    return url;
  }

  /** Forget cached shots/models for a key (e.g. the aquarium after a new species). */
  invalidate(key) {
    this.models.delete(key);
    for (const k of [...this.shots.keys()]) if (k.startsWith(`${key}:`)) this.shots.delete(k);
  }

  live(key, build, container, w = 420, h = 290) {
    this.stopLive();
    const m = this._stage(key, build, w, h);
    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = 'auto';
    container.innerHTML = '';
    container.appendChild(canvas);
    const t0 = performance.now();
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      m.rotation.y = -0.55 + Math.sin(t * 0.4) * 0.7;
      m.userData.update?.(t);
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

let shared = null;
/** One preview renderer shared by every screen (WebGL contexts are precious). */
export const getPreview = () => (shared ||= new ModelPreview());
