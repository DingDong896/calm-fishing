import * as THREE from 'three';
import { Home } from '../home/Home.js';
import { furnitureById } from '../data/furniture.js';
import { createFurnitureModel } from '../home/furnitureModels.js';
import { setFurnitureBlocker } from './walk.js';
import { INTERIOR } from './House.js';
import { PostFX } from '../core/PostFX.js';

/**
 * Shows the furniture the player has placed (game.home) inside the cottage and
 * keeps it in sync: a model per placed item, rebuilt only when that item moves.
 * Also: furniture you can bump into (for walking), where the speakers are
 * (for music volume), and per-frame animation (fish tank, speaker pulse).
 */
export class HomeView {
  constructor(game) {
    this.game = game;
    this.home = game.home;
    this.house = game.world.house;
    this.models = new Map();   // uid -> { model, key }
    this.blocked = new Set();  // "i,j" cells with solid furniture
    this._v = new THREE.Vector3();
    setFurnitureBlocker((x, z) => {
      const c = this.house.worldToCell(x, z);
      return !!c && this.blocked.has(`${c.x},${c.y}`);
    });
    this.home?.subscribe(() => this.sync());
    this.sync();
  }

  /** House-local position (floor) of a placement's centre. */
  localCentre(id, x, y, rot) {
    const c = this.home.centre(id, x, y, rot);
    return new THREE.Vector3(-INTERIOR.w / 2 + c.x, 0, -INTERIOR.d / 2 + c.z);
  }

  sync() {
    if (!this.home) return;
    const placed = this.home.placed();
    const live = new Set(placed.map((p) => p.uid));
    for (const [uid, m] of this.models) {
      if (!live.has(uid)) { this.house.furniture.remove(m.model); this.models.delete(uid); }
    }
    const ctx = this.home.modelContext();
    const ctxKey = `${ctx.caughtFish.length}:${ctx.heaviest?.fish.id}:${ctx.heaviest?.kg?.toFixed(2)}`;
    this.blocked.clear();
    for (const p of placed) {
      const f = furnitureById(p.id);
      const key = `${p.id}:${p.x}:${p.y}:${p.rot}:${p.id === 'fish_tank' || p.id === 'trophy_plaque' ? ctxKey : ''}`;
      let m = this.models.get(p.uid);
      if (!m || m.key !== key) {
        if (m) this.house.furniture.remove(m.model);
        const model = createFurnitureModel(p.id, ctx);
        model.position.copy(this.localCentre(p.id, p.x, p.y, p.rot));
        model.rotation.y = Home.rotationY(p.rot);
        model.userData.uid = p.uid;
        PostFX.shadows(model);
        this.house.furniture.add(model);
        m = { model, key };
        this.models.set(p.uid, m);
      }
      if (f?.layer === 'object') for (const [i, j] of this.home.cells(p.id, p.x, p.y, p.rot)) this.blocked.add(`${i},${j}`);
    }
  }

  /** World positions of placed speakers / record players. */
  musicPositions() {
    const out = [];
    for (const p of this.home?.musicSources() || []) {
      const m = this.models.get(p.uid);
      if (m) out.push(m.model.getWorldPosition(new THREE.Vector3()));
    }
    return out;
  }

  update(dt, t) {
    const music = this.game.music;
    const level = music?.level?.() ?? 0;
    const on = level > 0.005 ? 1 : 0; // only thump while you can actually hear it
    const kick = (music?.kick?.() ?? 0) * on, bass = (music?.bass?.() ?? 0) * on;
    for (const { model } of this.models.values()) {
      model.userData.update?.(t, dt);
      if (model.userData.musicSource) model.userData.pulse?.(level, kick, bass);
    }
  }

  modelFor(uid) { return this.models.get(uid)?.model || null; }
}
