import * as THREE from 'three';
import { FISH, RARITY } from '../data/fish.js';
import { createFishModel, animateFish } from '../fishing/fishModel.js';

const GALLERY_BASE = new THREE.Vector3(-3, 1.6, 34);

/**
 * Fish gallery: every species floating in a row above the island, shown at the
 * same size so you can compare them. A/D (or arrows) to browse, drag to turn,
 * scroll to zoom. The catalog will reuse this for its 3D previews.
 */
export class GalleryMode {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.models = [];
    this.index = 0;
    this.yaw = 0.35; this.pitch = 0.12; this.dist = 1.25;
    this._target = new THREE.Vector3();
    this._smooth = new THREE.Vector3();

    this.label = document.createElement('div');
    this.label.style.cssText = `position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:none;
      min-width:300px;max-width:80vw;padding:10px 20px;border-radius:16px;background:rgba(20,40,55,.75);color:#fff;
      font-family:system-ui,sans-serif;text-align:center;backdrop-filter:blur(6px);pointer-events:none`;
    document.body.appendChild(this.label);
  }

  _build() {
    // float the display out over the sea, just off the beach, with open sky behind
    const base = GALLERY_BASE;
    FISH.forEach((fish, i) => {
      const m = createFishModel(fish);
      m.position.set(base.x + i * 1.8, base.y, base.z);
      m.rotation.y = Math.PI / 2;
      this.group.add(m);
      this.models.push(m);
    });
  }

  enter() {
    if (!this.models.length) this._build();
    this.game.scene.add(this.group);
    this.game.hud.say('');
    this.label.style.display = 'block';
    this._smooth.copy(this.models[this.index].position);
    this._showLabel();
  }

  exit() {
    this.game.scene.remove(this.group);
    this.label.style.display = 'none';
  }

  _showLabel() {
    const f = FISH[this.index], r = RARITY[f.rarity];
    this.label.innerHTML = `
      <div style="font-size:12px;opacity:.7">${this.index + 1} / ${FISH.length}</div>
      <div style="font-size:24px;font-weight:600">${f.name}</div>
      <div style="color:${r.color};font-size:13px;margin:2px 0 6px">${r.label} · ${f.size[0]}–${f.size[1]} cm</div>
      <div style="font-size:13px;opacity:.8;font-style:italic">${f.blurb}</div>
      <div style="font-size:12px;opacity:.6;margin-top:8px">◀ A · D ▶ browse · drag to turn · scroll to zoom · G to go back</div>`;
  }

  update(dt, t) {
    const { input, camera } = this.game;
    const n = this.models.length;
    if (input.wasPressed('KeyD') || input.wasPressed('ArrowRight')) { this.index = (this.index + 1) % n; this._showLabel(); }
    if (input.wasPressed('KeyA') || input.wasPressed('ArrowLeft')) { this.index = (this.index - 1 + n) % n; this._showLabel(); }
    if (input.dragging) {
      this.yaw -= input.mouseDX * 0.006;
      this.pitch = THREE.MathUtils.clamp(this.pitch + input.mouseDY * 0.006, -1.2, 1.3);
    } else this.yaw += dt * 0.25; // slow turntable
    this.dist = THREE.MathUtils.clamp(this.dist + input.wheel * 0.002, 0.7, 4);

    this.models.forEach((m, i) => {
      animateFish(m, t + i, i === this.index ? 0.6 : 0.3, 7);
      m.position.y = GALLERY_BASE.y + Math.sin(t * 1.2 + i) * 0.03;
    });

    this._target.copy(this.models[this.index].position);
    this._smooth.lerp(this._target, 1 - Math.exp(-dt * 6));
    const cp = Math.cos(this.pitch);
    camera.position.set(
      this._smooth.x + Math.sin(this.yaw) * cp * this.dist,
      this._smooth.y + Math.sin(this.pitch) * this.dist,
      this._smooth.z + Math.cos(this.yaw) * cp * this.dist);
    camera.lookAt(this._smooth);
  }
}
