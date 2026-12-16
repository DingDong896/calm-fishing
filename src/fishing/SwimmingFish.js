import * as THREE from 'three';
import { createFishModel, animateFish, setFishOpacity, fishDisplayLength } from './fishModel.js';
import { heightAt } from '../world/terrain.js';
import { waveAt } from '../world/waves.js';
import { waterState } from '../world/Water.js';

const DEPTH = -0.3;   // cruising depth under the surface
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The fish you can see under the water. It comes in from deeper water and
 * circles the bait. On a nibble it darts in, taps it and backs off; on the
 * real bite it lunges and holds on. Once hooked it thrashes beneath the float,
 * and if spooked or missed it bolts and fades away.
 *
 * FishingController calls approach / dart / lunge / fight / flee / hide;
 * update() does the steering every frame.
 */
export class SwimmingFish {
  constructor(scene) {
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);
    this.state = 'hidden';
    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.alpha = 0;
    this.stateT = 0;
    this.len = 0.5;
    this._tg = new THREE.Vector3();
    this.models = new Map();   // one model per species, reused
    this.model = null;
    this.next = null;
    this.delay = 0;
    this.submerged = true;
    // Two ways to show a fish under water, depending on how the sea is drawn (waterState.seeThrough):
    //  - the sea looks through the solid scene below it: the fish is simply a solid object down there
    //    and the water bends, dims and tints it
    //  - simple see-through sea: the fish is drawn just after the surface so its colours and markings
    //    show, and this matching overlay gives it a light sea-green wash so it still reads as under water
    this.shadowMat = new THREE.MeshBasicMaterial({
      color: '#1f7a86', transparent: true, opacity: 0.3, depthWrite: false,
    });
  }

  _useModel(fish, sizeCm) {
    this.fish = fish;
    this.solid = waterState.seeThrough || !!waterState.under; // seen from under the sea it is simply there
    const key = `${fish.id}/${this.solid ? 'solid' : 'overlay'}`;
    let m = this.models.get(key);
    if (!m) {
      if (this.solid) {
        m = createFishModel(fish, { hashed: true });
        this.root.add(m);
      } else {
        m = createFishModel(fish, { transparent: true });
        // draw after the (transparent) water so the detail isn't lost under it
        m.traverse((o) => { o.renderOrder = 1; });
        const sh = createFishModel(fish);
        sh.traverse((o) => { if (o.isMesh) { o.material = this.shadowMat; o.renderOrder = 2; } });
        m.userData.shadow = sh;
        this.root.add(m, sh);
      }
      this.models.set(key, m);
    }
    for (const other of this.models.values()) {
      other.visible = other === m;
      if (other.userData.shadow) other.userData.shadow.visible = other === m;
    }
    this.model = m;
    this.len = fishDisplayLength(sizeCm);
    this.root.scale.setScalar(this.len);
    this.sizeCm = sizeCm;
  }

  /** Queue a fish to swim in. If one is still around it leaves first (delay seconds). */
  approach(fish, sizeCm, delay = 0, travel = 2.5) {
    this.next = { fish, sizeCm, travel };
    this.delay = delay;
    if (this.state !== 'hidden' && this.state !== 'flee') this.flee();
  }

  _spawn(bait, origin) {
    const { fish, sizeCm, travel } = this.next;
    this.next = null;
    this._useModel(fish, sizeCm);
    // arrive from deeper water, roughly beyond the float
    const away = Math.atan2(bait.x - origin.x, bait.z - origin.z);
    const dist = Math.max(3.2, travel * 1.4);
    let x = bait.x, z = bait.z;
    for (let k = 0; k < 16; k++) {
      const a = away + (Math.random() - 0.5) * 2.6;
      x = bait.x + Math.sin(a) * dist; z = bait.z + Math.cos(a) * dist;
      if (heightAt(x, z) < -0.9) break;
    }
    this.pos.set(x, DEPTH, z);
    this.heading = Math.atan2(bait.x - x, bait.z - z);
    this.orbit = Math.atan2(x - bait.x, z - bait.z);
    this.orbitDir = Math.random() < 0.5 ? 1 : -1;
    this.cruise = dist / travel;
    this.alpha = 0;
    this.state = 'approach';
    this.stateT = 0;
    this.root.visible = true;
    this.model.visible = true;
  }

  dart() { if (this.state === 'circle' || this.state === 'approach' || this.state === 'back') this._set('dart'); }
  lunge() { if (this.state !== 'hidden' && this.state !== 'flee') this._set('lunge'); }
  fight() { this._set('fight'); this.alpha = 1; this.root.visible = true; }
  flee() { if (this.state !== 'hidden') this._set('flee'); }
  hide() { this.state = 'hidden'; this.root.visible = false; this.next = null; }
  /** During a leap the jumping fish is drawn by the bobber instead. */
  setSubmerged(v) { this.submerged = v; }

  _set(s) { this.state = s; this.stateT = 0; }

  update(dt, t, bait, origin) {
    if (this.next) {
      this.delay -= dt;
      if (this.delay <= 0 && this.state === 'hidden') this._spawn(bait, origin);
    }
    if (this.state === 'hidden') return;
    this.stateT += dt;
    if (this.solid !== (waterState.seeThrough || !!waterState.under)) this._useModel(this.fish, this.sizeCm); // the Water setting changed, or the camera went under

    const tg = this._tg;
    const mouthOff = this.len * 0.48;
    let speed = 0.8, turn = 3, swim = 1, freq = 9, y = DEPTH;

    switch (this.state) {
      case 'approach':
        this._ring(tg, bait, 1.3);
        speed = this.cruise; swim = 1.2;
        this.alpha = Math.min(1, this.alpha + dt / 1.2);
        if (this._d2(tg) < 0.4) this._set('circle');
        break;
      case 'circle': // lazy, curious circling
        this.orbit += dt * 0.5 * this.orbitDir;
        this._ring(tg, bait, 1.15 + Math.sin(t * 0.7) * 0.25);
        speed = 0.75; turn = 2.6;
        this.alpha = Math.min(1, this.alpha + dt / 1.2);
        break;
      case 'dart': // quick tap at the bait
        this._mouthTo(tg, bait, mouthOff);
        speed = 3.4; turn = 9; swim = 2; freq = 16; y = DEPTH + 0.15;
        if (this._d2(tg) < 0.12 || this.stateT > 0.6) this._set('back');
        break;
      case 'back': // backs off, then resumes circling
        speed = 0.25; swim = 0.6; y = DEPTH + 0.1;
        tg.copy(this.pos);
        if (this.stateT > 0.45) { this.orbit = Math.atan2(this.pos.x - bait.x, this.pos.z - bait.z); this._set('circle'); }
        break;
      case 'lunge': // the strike
        this._mouthTo(tg, bait, mouthOff);
        speed = 5; turn = 12; swim = 2.4; freq = 20; y = DEPTH + 0.2;
        if (this._d2(tg) < 0.1 || this.stateT > 0.5) this._set('biting');
        break;
      case 'biting': // clamped on, shaking its head
        this._mouthTo(tg, bait, mouthOff);
        this.pos.lerp(tg.setY(DEPTH + 0.2), Math.min(1, dt * 10));
        this.heading += Math.sin(t * 22) * dt * 3;
        speed = 0; swim = 2.2; freq = 22; y = DEPTH + 0.2;
        break;
      case 'fight': { // on the line: pulling away from the angler under the float
        const away = Math.atan2(bait.x - origin.x, bait.z - origin.z);
        this.heading += wrap(away + Math.sin(t * 2.3) * 0.5 - this.heading) * Math.min(1, dt * 6);
        tg.set(bait.x + Math.sin(this.heading) * mouthOff * 0.2, DEPTH, bait.z + Math.cos(this.heading) * mouthOff * 0.2);
        this.pos.lerp(tg, Math.min(1, dt * 8));
        speed = 0; swim = 2; freq = 18; y = DEPTH - 0.05;
        break;
      }
      case 'flee': {
        const away = Math.atan2(this.pos.x - bait.x, this.pos.z - bait.z);
        tg.set(this.pos.x + Math.sin(away) * 5, DEPTH, this.pos.z + Math.cos(away) * 5);
        speed = 4.5; turn = 8; swim = 2.2; freq = 18; y = DEPTH - 0.2;
        this.alpha -= dt * 1.4;
        if (this.alpha <= 0) { this.state = 'hidden'; this.root.visible = false; return; }
        break;
      }
    }

    if (speed > 0) {
      const want = Math.atan2(tg.x - this.pos.x, tg.z - this.pos.z);
      const diff = wrap(want - this.heading);
      this.heading += THREE.MathUtils.clamp(diff, -turn * dt, turn * dt);
      // close in directly on the last bit so it doesn't orbit its target
      if (this._d2(tg) < 0.35 && (this.state === 'dart' || this.state === 'lunge')) this.pos.lerp(tg, Math.min(1, dt * 10));
      else { this.pos.x += Math.sin(this.heading) * speed * dt; this.pos.z += Math.cos(this.heading) * speed * dt; }
    }
    // big fish cruise lower, so their back fin stays under water; they come up for the bait
    if (y <= DEPTH && this.state !== 'fight') {
      const low = Math.min(DEPTH, 0.08 - this.len * 0.55);
      y += Math.max(low, Math.min(DEPTH, heightAt(this.pos.x, this.pos.z) + this.len * 0.3)) - DEPTH;
    }
    this.pos.y += (y + Math.sin(t * 1.4) * 0.03 - this.pos.y) * Math.min(1, dt * 4);

    this.root.position.copy(this.pos);
    this.root.position.y += waveAt(this.pos.x, this.pos.z, t); // keep the same depth as the swell passes over
    this.root.rotation.set(0, this.heading, 0);
    this.root.visible = this.submerged;
    const a = Math.max(0, Math.min(1, this.alpha));
    animateFish(this.model, t, swim, freq);
    if (this.solid) { setFishOpacity(this.model, a); return; }
    animateFish(this.model.userData.shadow, t, swim, freq);
    setFishOpacity(this.model, a * 0.95);
    this.shadowMat.opacity = a * 0.3; // the underwater wash; the fish's own colours and markings still show
  }

  _ring(out, bait, r) { return out.set(bait.x + Math.sin(this.orbit) * r, DEPTH, bait.z + Math.cos(this.orbit) * r); }
  /** target for the body centre so that the mouth touches the bait */
  _mouthTo(out, bait, off) {
    const a = Math.atan2(bait.x - this.pos.x, bait.z - this.pos.z);
    return out.set(bait.x - Math.sin(a) * off, this.pos.y, bait.z - Math.cos(a) * off);
  }
  _d2(p) { return Math.hypot(p.x - this.pos.x, p.z - this.pos.z); }
}

