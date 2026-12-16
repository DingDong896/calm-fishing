import * as THREE from 'three';

/**
 * Rendering polish: soft sun shadows that follow the player.
 *
 * (Bloom was tried and removed: the physically based sky is far brighter in raw
 * terms than lanterns or embers, so any brightness threshold that made the lights
 * glow also hazed the whole sky. Emissive materials already read as glowing.)
 */
export class PostFX {
  constructor(game) {
    this.game = game;
    const r = game.renderer;
    r.shadowMap.enabled = true;
    // PCFShadowMap: r0.187 removed PCFSoftShadowMap (WebGLShadowMap swaps it for PCF with a warning),
    // so this is the same look without the console warning. Softness comes from shadow.radius.
    r.shadowMap.type = THREE.PCFShadowMap;
    this._setupSunShadow();
  }

  _setupSunShadow() {
    const sun = this.game.world.sun;
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const c = sun.shadow.camera;
    c.left = -32; c.right = 32; c.top = 32; c.bottom = -32; c.near = 1; c.far = 220;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 3;
    this.game.scene.add(sun.target);
    this.sunDir = this.game.world.sunDir.clone().normalize();
  }

  /** Keep the shadow box centred on the player, snapped to texels so edges don't shimmer. */
  followShadow(focus) {
    const sun = this.game.world.sun;
    const texel = 64 / 2048;
    const fx = Math.round(focus.x / texel) * texel, fz = Math.round(focus.z / texel) * texel;
    sun.target.position.set(fx, 0, fz);
    sun.position.set(fx + this.sunDir.x * 100, this.sunDir.y * 100, fz + this.sunDir.z * 100);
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
