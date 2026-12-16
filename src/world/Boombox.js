import * as THREE from 'three';
import { createFurnitureModel } from '../home/furnitureModels.js';
import { groundAt, isWalkable } from './walk.js';
import { PostFX } from '../core/PostFX.js';

/**
 * The portable boombox (bought in the tackle shop's Gadgets tab).
 * P puts it down just in front of you, anywhere you can walk; P again within reach picks it up.
 * While it's down it plays the radio like a speaker (main.js asks position()) and pulses to the beat.
 * State: save.data.boombox = null | { x, z, ry }   (where it stands; null = in your bag)
 */
const REACH = 2.4;

export class Boombox {
  constructor(game, shore) {
    this.game = game;
    this.shore = shore;
    this.model = createFurnitureModel('boombox');
    this.model.scale.setScalar(1.5);
    PostFX.shadows(this.model);
    this.model.visible = false;
    game.scene.add(this.model);
    this._apply();
  }

  get owned() { return this.game.save.data.gear?.gadget?.includes('boombox'); }
  get spot() { return this.game.save.data.boombox || null; }

  /** World position of the boombox when it's down (null when it's in the bag). */
  position() { return this.spot && this.owned ? this.model.position : null; }

  /** Close enough to pick it up? */
  near(pos) { const s = this.spot; return !!s && Math.hypot(pos.x - s.x, pos.z - s.z) < REACH; }

  toggle() {
    const p = this.shore.player.object.position, hud = this.game.hud;
    if (!this.owned) return false;
    if (this.spot) {
      if (!this.near(p)) { hud.toast('', 'Your boombox is playing somewhere else', 'Walk over to it and press P to pick it up', 'home', 3000); return false; }
      this.game.save.data.boombox = null;
      this.game.sfx?.click?.();
      hud.toast('', 'Boombox picked up', 'Press P to put it down again', 'home', 2500);
    } else {
      const h = this.shore.player.heading;
      const x = p.x + Math.sin(h) * 0.9, z = p.z + Math.cos(h) * 0.9;
      if (!isWalkable(x, z) || groundAt(x, z) < -0.2) { hud.toast('', 'No room for the boombox there', 'Try a patch of dry ground', 'home', 2500); return false; }
      this.game.save.data.boombox = { x: +x.toFixed(2), z: +z.toFixed(2), ry: +(h + Math.PI).toFixed(3) };
      this.game.sfx?.plop?.();
      hud.toast('', 'Boombox down · party time', 'P beside it picks it up', 'home', 2500);
    }
    this.game.save.save();
    this._apply();
    return true;
  }

  _apply() {
    const s = this.spot;
    this.model.visible = !!s && this.owned;
    if (!this.model.visible) return;
    this.model.position.set(s.x, groundAt(s.x, s.z), s.z);
    this.model.rotation.y = s.ry;
  }

  update(dt, t, level, kick) {
    const g = this.game;
    if (g.mode === this.shore && !g.screens?.isOpen && g.input.wasPressed('KeyP')) this.toggle();
    if (!this.model.visible) return;
    this.model.userData.pulse?.(level, kick);
  }
}
