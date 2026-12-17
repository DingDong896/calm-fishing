import * as THREE from 'three';
import { createBoatModel } from '../world/Boat.js';
import { onDock, dockRects, mooringFor } from '../world/Dock.js';
import { heightAt, WORLD_HALF } from '../world/terrain.js';
import { isWalkable, hitsScenery } from '../world/walk.js';
import { waveAt, swellScale } from '../world/Water.js';
import { zoneAt, ZONE_NAMES } from '../world/zones.js';
import { Splash } from '../fishing/Splash.js';
import { BUOYS } from '../world/Island.js';
import { setFishingFromBoat } from '../data/fish.js';
import { HullFloat, trimAt, steer } from '../physics/BoatPhysics.js';
import { Wake } from '../fx/Wake.js';
import { Spray } from '../fx/Spray.js';
import { inJettyFootprint } from '../world/pineIsle.js';
import { BoatAudio } from '../audio/BoatAudio.js';

const DEFAULT_STATS = { speed: 6.5, turn: 1, reverse: 2.2 }; // the starter skiff
const BOARD_RANGE = 3.2;   // how close you must stand to climb in
const ASHORE_RANGE = 5;    // how far you can step off to the dock / a beach
const HULL_CLEARANCE = 0.6; // water this shallow under the bow stops the boat
const SEAT_HEIGHT = 0.78;   // seat contact above the angler's feet when sitting (both anglers' sit poses)

const _v = new THREE.Vector3(), _seat = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
const _vel = [0, 0], _jet = new THREE.Vector3(), _at = new THREE.Vector3();

/**
 * Boat mode: sail the skiff around the island and fish from it.
 * W/S throttle, A/D steer, E to step ashore near the dock or a beach.
 * Uses the shore mode's angler, camera rig and fishing (ShoreMode.updateFishing),
 * so casting, bites and fights work exactly as on land. Nothing can go wrong:
 * nudging the shore slowly bumps the boat to a stop; driving onto a beach at speed slides
 * it up onto the sand (beached). Hop off with E, then E beside it pushes it back out.
 * The hull floats on the real swell (physics/BoatPhysics.js): heave, pitch and roll from buoyancy points
 * under the hull, bow lift and squat under throttle, a bank into turns, a sideways slide that the keel
 * soon catches, and bumps from the beach. It leaves a wake (fx/Wake.js) and throws spray at the bow.
 */
export class BoatMode {
  constructor(game, shore) {
    this.game = game;
    this.shore = shore;
    this.splash = new Splash(game.scene, 120);
    this.lean = 0;
    this.float = new HullFloat();
    this._spring = this.float.state; // { h, p, r, ... init }: init = false snaps the hull onto the water
    this.side = 0;      // sideways slide (m/s, toward the boat's +x)
    this.yawRate = 0;   // rad/s
    this.accel = 0;     // smoothed forward acceleration (m/s^2), for the bow kick
    this._lastSpeed = 0;
    this._slapT = 0;
    this._m = { speed: 0, side: 0, yawRate: 0, heading: 0 };
    const water = game.world?.water;
    this.wake = water?.userData?.setWake ? new Wake(water, game.renderer) : null;
    // bow spray: droplets streaking off the bow, and thin torn sheets of water among them
    this.spray = new Spray(game.scene, { max: 480, size: 0.024, drag: 0.8, life: 1.1, opacity: 0.85, stretch: 0.04, maxLength: 0.35, soft: 0.4 });
    this.mist = new Spray(game.scene, { max: 120, size: 0.3, drag: 2.5, life: 0.8, opacity: 0.32, stretch: 0.1, maxLength: 0.8, sheet: 1, soft: 0.7 });
    this._sprayAcc = 0;
    // motor, water along the hull, laps and slaps (audio/BoatAudio.js)
    this.audio = new BoatAudio(game.sfx);
    this._heave = 0; this._swell = 0.5; this._slapSnd = 0; this._engineIdle = 0; this._throttle = 0;
    this.beached = false; this.sliding = false; this.pushing = 0;
    this.boat = null;
    this.setBoat(game.boats?.equippedBoat || null);
    this.moor();
    this.speed = 0;
    this.lean = 0;
    this.zone = null;
    // beached: sitting on the sand · sliding: skidding up a beach · pushing: metres pushed back out
    this._pose(0, 0);
  }

  /** Swap to another boat (data/boats.js entry, or null for the skiff); keeps position and heading. */
  setBoat(data) {
    if (this.boat) this.game.scene.remove(this.boat);
    this.boat = createBoatModel(data || { id: 'skiff' });
    this.boat.traverse((o) => { if (o.isMesh && !o.material.transparent) { o.castShadow = true; o.receiveShadow = true; } });
    this.stats = { ...DEFAULT_STATS, ...(data?.stats || {}) };
    this.game.scene.add(this.boat);
    if (this.pos) this._pose(0, 0);
  }

  /** Tie up at the mooring for the current dock stage. */
  moor() {
    const m = mooringFor();
    this.pos = new THREE.Vector3(m.x, 0, m.z);
    this.heading = m.heading;
    this.speed = 0; this.side = 0; this.yawRate = 0;
    this.beached = this.sliding = false; this.pushing = 0;
    this._spring.init = false;
    this.wake?.clear();
    this._pose(0, 0);
  }

  /** Can someone standing at `p` step into the boat? */
  canBoardFrom(p) {
    if (this.beached || this.pushing) return false;
    const reach = BOARD_RANGE + 0.8 + (this.boat.userData.length - 4) * 0.35;
    return Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < reach && Math.abs(this.speed) < 0.5;
  }

  enter() {
    const s = this.shore;
    this.game.scene.add(s.player.object);
    s.player.setSeated(true);
    this.onFoot = false;
    setFishingFromBoat(true); // the biggest ocean giants only bite out on the boat
    s.rig.yaw = this.heading;
    s.rig.distance = Math.max(s.rig.distance, 7);
    this.zone = null;
    this._engineIdle = 0; // the motor starts when you sit down
  }

  exit() {
    this.game.scene.remove(this.shore.player.object);
    this.shore.player.setSeated(false);
    this.shore.player.setSteering(false);
    setFishingFromBoat(false);
    this.shore.prompt.hide();
    this._muteCastHint(false);
  }

  _muteCastHint(on) {
    if (on === !!this._castHintMuted) return;
    this._castHintMuted = on;
    this.game.hud?.muteStatus?.(on);
  }

  /** Nearest spot within reach where the angler can stand: the dock first, then any beach. */
  ashoreSpot() {
    let best = null, bestD = Infinity;
    for (let r = 1.5; r <= ASHORE_RANGE; r += 0.5) {
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        const x = this.pos.x + Math.sin(a) * r, z = this.pos.z + Math.cos(a) * r;
        if (!isWalkable(x, z)) continue;
        const d = r - (onDock(x, z) ? 2 : 0); // prefer the dock
        if (d < bestD) { bestD = d; best = new THREE.Vector3(x, 0, z); }
      }
      if (best) break;
    }
    return best;
  }

  update(dt, t) {
    const { input } = this.game;
    const s = this.shore, fishing = s.fishing, p = s.player;
    if (input.wasPressed('KeyV')) s.rig.toggleFirstPerson();

    // F: stand up and walk the deck (only when stopped), or sit back down at the seat
    if (input.wasPressed('KeyF') && !fishing.fighting) {
      if (this.onFoot) { if (this._nearSeat()) this._sit(); else s.prompt.flash('Walk back to the seat to sit down', 1.8); }
      else if (Math.abs(this.speed) < 0.6 && !fishing.busy) this._standUp();
      else if (!fishing.busy) s.prompt.flash('Slow down to stand up', 1.5);
    }

    let throttle = ((input.isDown('KeyW') || input.isDown('ArrowUp')) ? 1 : 0) - ((input.isDown('KeyS') || input.isDown('ArrowDown')) ? 1 : 0);
    let turn = ((input.isDown('KeyA') || input.isDown('ArrowLeft')) ? 1 : 0) - ((input.isDown('KeyD') || input.isDown('ArrowRight')) ? 1 : 0);
    let steer = 0;
    if (this.onFoot) return this._updateOnFoot(dt, t, throttle, turn);
    if (this.beached || this.sliding) { throttle = 0; turn = 0; }
    if (fishing.fighting) {
      // during a fight A/D lean the rod for side pressure; the boat drifts
      steer = turn; throttle = 0; turn = 0;
    } else if (fishing.busy) {
      turn = 0; // keep the line steady; throttle reels in (moving) like walking away does
    }
    const moving = throttle !== 0 && fishing.busy && !fishing.fighting;

    this._sail(dt, throttle, turn);
    this._pose(dt, t);
    this._spray(dt, t);
    this._sound(dt, throttle, true);
    const u = this.boat.userData;
    u.drive?.(dt, throttle, turn); // the photoreal skiff spins its prop and swings the tiller

    // angler sits on the rear thwart; faces forward while under way, and leans with the hull
    p.idle(dt);
    if (!fishing.busy && Math.abs(this.speed) > 0.3) p.heading = this.heading;
    s._faceCast(dt);
    // a free hand on the tiller while not fishing and facing forward (the skiff with a tiller only)
    const steering = !!u.tillerGrip && !fishing.busy && !fishing.charging &&
      Math.abs(Math.atan2(Math.sin(p.heading - this.heading), Math.cos(p.heading - this.heading))) < 0.35;
    if (steering) p.heading = this.heading;
    p.setSteering(steering);
    // seated, the angler moves with the hull: its pitch, roll and sway, turned to where they face
    _q.setFromAxisAngle(_up, p.heading - this.heading);
    p.object.quaternion.copy(this.boat.quaternion).multiply(_q);
    this.boat.updateMatrixWorld(true);
    _seat.copy(u.seat);
    this.boat.localToWorld(_seat);
    _v.set(0, SEAT_HEIGHT, 0).applyQuaternion(p.object.quaternion);
    p.object.position.copy(_seat).sub(_v); // hips on the thwart
    if (steering) {
      p.tiller = u.tillerGrip.getWorldPosition(p.tiller || new THREE.Vector3());
      p.tillerDir = (p.tillerDir || new THREE.Vector3()).set(0, 0, 1).transformDirection(u.tillerGrip.matrixWorld); // along the twist grip
    }
    p.setFirstPerson(s.rig.firstPerson);
    s.rig.update(dt, input, p.object.position, p.eyeHeight);

    this._zoneCheck();

    // step ashore
    const spot = !fishing.busy && Math.abs(this.speed) < 1 && !this.sliding ? this.ashoreSpot() : null;
    if (spot) {
      s.prompt.show(this.beached ? 'Beached on the sand! [E] Jump off, then push it back out'
        : (onDock(spot.x, spot.z) ? '[E] Step onto the dock' : '[E] Step ashore') + ' · [F] Stand up');
      if (input.wasPressed('KeyE')) {
        this.speed = 0;
        this.game.setMode('shore');
        s.placeAt(spot, Math.atan2(spot.x - this.pos.x, spot.z - this.pos.z));
        return;
      }
    } else if (!fishing.busy && Math.abs(this.speed) < 0.3) s.prompt.show('[Space] Cast · [F] Stand up and walk around');
    else s.prompt.hide();
    // under way faster than a slow drift with no line out: "Hold Space to cast" would only be wrong
    this._muteCastHint(!fishing.busy && !fishing.charging && Math.abs(this.speed) > 0.6);

    // fishing only while (nearly) stopped; casting while under way would tangle
    if (!fishing.busy && Math.abs(this.speed) > 0.6 && input.wasPressed('Space')) {
      s.prompt.flash('Slow down to cast', 1.5);
    } else {
      s.updateFishing(dt, moving, steer);
    }
  }

  // ------------------------------------------------------------------ walking around on deck
  _standUp() {
    const u = this.boat.userData;
    this.onFoot = true;
    // start just forward of the seat, wherever the deck allows
    this.local = new THREE.Vector3(u.seat.x, 0, u.seat.z + 0.55);
    if (u.walk(this.local.x, this.local.z) == null) this.local.set(0, 0, 0);
    this.shore.player.setSeated(false);
    this.shore.player.setSteering(false);
    this.speed = 0;
  }

  _sit() {
    this.onFoot = false;
    this.shore.player.setSeated(true);
    this.boat.userData.setInside?.(false);
  }

  _nearSeat() {
    const u = this.boat.userData;
    return this.onFoot && Math.hypot(this.local.x - u.seat.x, this.local.z - (u.seat.z + 0.3)) < 1.0;
  }

  /** On foot aboard: the boat drifts to a stop and gently rocks; WASD walks the deck in boat space. */
  _updateOnFoot(dt, t, mx, mz) {
    const { input } = this.game;
    const s = this.shore, fishing = s.fishing, p = s.player, u = this.boat.userData;
    let steer = 0;
    const fwd = s.rig.forward(new THREE.Vector3()), right = s.rig.right(new THREE.Vector3());
    const m = new THREE.Vector3();
    if (input.isDown('KeyW') || input.isDown('ArrowUp')) m.add(fwd);
    if (input.isDown('KeyS') || input.isDown('ArrowDown')) m.sub(fwd);
    if (input.isDown('KeyD') || input.isDown('ArrowRight')) m.add(right);
    if (input.isDown('KeyA') || input.isDown('ArrowLeft')) m.sub(right);
    if (fishing.fighting) {
      steer = ((input.isDown('KeyA') || input.isDown('ArrowLeft')) ? 1 : 0) - ((input.isDown('KeyD') || input.isDown('ArrowRight')) ? 1 : 0);
      m.set(0, 0, 0);
    }
    let walked = 0;
    if (m.lengthSq() > 0) {
      m.normalize();
      // world direction -> boat space
      const h = this.heading, c = Math.cos(h), sn = Math.sin(h);
      const lx = m.x * c - m.z * sn, lz = m.x * sn + m.z * c;
      const step = 2.0 * dt;
      const nx = this.local.x + lx * step, nz = this.local.z + lz * step;
      const before = this.local.clone();
      if (u.walk(nx, nz) != null) this.local.set(nx, 0, nz);
      else if (u.walk(nx, this.local.z) != null) this.local.x = nx;
      else if (u.walk(this.local.x, nz) != null) this.local.z = nz;
      walked = before.distanceTo(this.local) / Math.max(dt, 1e-4);
      if (walked > 0.05 && !p._fpTurns()) p.heading = Math.atan2(m.x, m.z);   // first person: faces the view (fpEye)
    }

    this._sail(dt, 0, 0); // glide to a stop
    this._pose(dt, t);
    this._spray(dt, t);
    this._sound(dt, 0, false); // standing up: the motor is switched off
    u.drive?.(dt, 0, 0);

    // stand on the deck, carried by the boat as it bobs
    const floor = u.walk(this.local.x, this.local.z) ?? 0.1;
    this.boat.updateMatrixWorld(true);
    const wp = this.boat.localToWorld(new THREE.Vector3(this.local.x, floor, this.local.z));
    p.object.position.copy(wp);
    p.speed = walked;
    p.character.animate(dt, walked);
    s._faceCast(dt);
    p.object.rotation.set(0, p.heading, 0);
    p.setFirstPerson(s.rig.firstPerson);

    // into the cruiser's cabin: the roof lifts away and the camera comes in close
    const inside = !!u.inCabin?.(this.local.x, this.local.z);
    u.setInside?.(inside);
    if (inside && s.rig.distance > 4) s.rig.distance += (4 - s.rig.distance) * Math.min(1, dt * 5);
    s.rig.update(dt, input, p.object.position, p.eyeHeight);

    this._zoneCheck();
    if (fishing.busy) s.prompt.hide();
    else if (this._nearSeat()) s.prompt.show('[F] Sit down at the helm');
    else s.prompt.show(inside ? 'Cabin · [F] back at the seat to sail' : '[Space] Cast from the deck · [F] sit at the seat to sail');

    s.updateFishing(dt, walked > 0.05, steer);
  }

  _sail(dt, throttle, turn) {
    const { speed: MAX_SPEED, reverse: MAX_REVERSE, turn: TURN } = this.stats;
    const target = throttle > 0 ? MAX_SPEED : throttle < 0 ? -MAX_REVERSE : 0;
    const rate = throttle !== 0 ? 0.7 : 0.45; // eases up to speed, glides to a stop
    this.speed += (target - this.speed) * Math.min(1, dt * rate);
    if (Math.abs(this.speed) < 0.02 && throttle === 0) this.speed = 0;
    if (this.beached) { this.speed = this.side = this.yawRate = 0; return; }

    // steering bites harder with speed (a little even when stopped, to line up a cast); the hull
    // takes a moment to start and stop turning, and slides out a little in a turn (BoatPhysics.steer)
    const steerPower = 0.35 + Math.min(Math.abs(this.speed), 4) * 0.22;
    const dir = this.speed < -0.1 ? -1 : 1;
    const m = this._m;
    m.speed = this.speed; m.side = this.sliding ? 0 : this.side; m.yawRate = this.yawRate; m.heading = this.heading;
    steer(m, dt, this.sliding ? 0 : turn * steerPower * dir * TURN, _vel);
    this.heading = m.heading; this.side = m.side; this.yawRate = m.yawRate;
    // banks into the turn, more the faster it goes
    const spk = Math.min(Math.abs(this.speed) / MAX_SPEED, 1);
    this.lean += (-(this.yawRate / 1.25) * spk * 0.07 - this.lean) * Math.min(1, dt * 3);

    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const nx = this.pos.x + _vel[0] * dt, nz = this.pos.z + _vel[1] * dt;
    // check the bow (or stern when reversing) for shallow water and the dock
    const half = this.boat.userData.length / 2;
    const ahead = this.speed >= 0 ? half + 0.1 : -(half + 0.2);
    const bx = nx + fx * ahead, bz = nz + fz * ahead;
    const blocked = heightAt(bx, bz) > -HULL_CLEARANCE || heightAt(nx, nz) > -HULL_CLEARANCE ||
      inDockFootprint(bx, bz) || inDockFootprint(nx, nz) || nearBuoy(bx, bz) || nearBuoy(nx, nz) ||
      inJettyFootprint(bx, bz) || inJettyFootprint(nx, nz) ||
      Math.abs(nx) > WORLD_HALF - 8 || Math.abs(nz) > WORLD_HALF - 8;
    const hardStop = inDockFootprint(bx, bz) || inDockFootprint(nx, nz) || nearBuoy(bx, bz) || nearBuoy(nx, nz) ||
      inJettyFootprint(bx, bz) || inJettyFootprint(nx, nz) ||
      Math.abs(nx) > WORLD_HALF - 8 || Math.abs(nz) > WORLD_HALF - 8;
    // running onto a beach at speed: skid up the sand instead of bouncing off
    if (!hardStop && (this.sliding || (blocked && this.speed > 2.2 && heightAt(bx, bz) < 1.2))) {
      if (!this.sliding) {
        this.sliding = true; this.side = 0; this.yawRate = 0;
        this.splash.burst(_v.set(bx, 0, bz), 16, 0.9); this.audio.beach(this.speed);
        this.float.kick(0.35, 0.45, (Math.random() - 0.5) * 0.2); // the keel hits the sand: bow jolts up
      }
      this.speed = Math.max(0, this.speed - dt * (3 + Math.max(0, heightAt(nx, nz) + 0.6) * 9)); // sand drags it to a stop
      // grinding over the sand: small shakes, fewer as it slows
      if (Math.random() < dt * 14) this.float.kick(0, (Math.random() - 0.4) * 0.08 * this.speed, (Math.random() - 0.5) * 0.06 * this.speed);
      const steep = heightAt(bx, bz) > 1.4 || hitsScenery(bx, bz); // never up a cliff, a dune or into a rock
      if (!steep) { this.pos.x += fx * this.speed * dt; this.pos.z += fz * this.speed * dt; }
      if (this.speed < 0.25 || steep || heightAt(nx, nz) > 0.4) {
        this.sliding = false; this.beached = true; this.speed = 0;
        this.float.kick(-0.1, -0.15, 0.12); // settles over onto its side
        this.shore.prompt.flash('Beached! Jump off (E) and push the boat back out', 3);
      }
      return;
    }
    if (blocked) {
      const hit = Math.abs(this.speed);
      if (hit > 1.5) this.splash.burst(_v.set(bx, 0, bz), 10, 0.7);
      if (hit > 0.6) this.audio.bump(hit);
      // soft bump back: the hull rocks from the knock
      if (hit > 0.3) this.float.kick(0.06 * hit, (this.speed > 0 ? 0.09 : -0.09) * hit, (Math.random() - 0.5) * 0.05 * hit);
      this.speed *= -0.15;
      this.side *= -0.3;
      this.yawRate *= 0.5;
    } else {
      this.pos.x = nx; this.pos.z = nz;
    }
  }

  /**
   * Float on the swell (physics/BoatPhysics.js). Buoyancy points under the hull give the height, pitch
   * and roll the hull is pulled toward, and how fast the water under it rises; the hull follows on
   * springs sized to the boat, so the skiff bobs and the cruiser wallows. Under throttle the bow lifts
   * and the stern squats; opening or closing the throttle kicks the bow up or lets it drop; at speed it
   * slaps through the chop. On the sand it settles onto the beach. Stopped, it sways a little on its
   * mooring (only the model: the boat itself stays put).
   */
  _pose(dt, t) {
    const u = this.boat.userData, F = this.float;
    const L = u.length * 0.9, W = u.width * 0.88;
    const MAX_SPEED = this.stats.speed;
    const x = this.pos.x, z = this.pos.z;
    const sp = Math.min(Math.max(this.speed, 0), MAX_SPEED) / MAX_SPEED;
    if (dt > 0) {
      const acc = (this.speed - this._lastSpeed) / dt;
      this.accel += (THREE.MathUtils.clamp(acc, -6, 6) - this.accel) * Math.min(1, dt * 5);
    }
    this._lastSpeed = this.speed;
    let th, tp, tr, dth = 0, dtp = 0, dtr = 0;
    if (this.beached || this.sliding) {
      // resting on the sand: follow the beach slope, keel down, leaning over a touch
      const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
      const g = (px, pz) => Math.max(heightAt(px, pz), waveAt(px, pz, t) - 0.25);
      const front = g(x + fx * L / 2, z + fz * L / 2), back = g(x - fx * L / 2, z - fz * L / 2);
      th = Math.max((front + back) / 2 + 0.2, waveAt(x, z, t) + (u.float ?? 0) - 0.1);
      tp = Math.atan2(front - back, L);
      tr = this.beached ? 0.08 : 0;
    } else {
      const T = F.sample(x, z, this.heading, L, W, t);
      this._heave = T.dh; // the swell rising or falling under the hull (hull laps)
      const trim = trimAt(sp);
      // opening the throttle lifts the bow, closing it lets the bow drop
      const kickP = THREE.MathUtils.clamp(this.accel / MAX_SPEED, -0.6, 0.6) * 0.09;
      th = T.h + (u.float ?? 0) + trim.lift;
      tp = T.p + trim.pitch + kickP;
      tr = T.r + this.lean;
      dth = T.dh; dtp = T.dp; dtr = T.dr;
      // slapping through the chop at speed: now and then the bow meets a wavelet
      if (sp > 0.35 && dt > 0) {
        this._slapT -= dt;
        if (this._slapT <= 0) {
          this._slapT = 0.22 + Math.random() * 0.55;
          this._swell = swellScale(x, z);
          const k = this._swell * (sp - 0.25);
          F.kick(k * 0.1, -k * (0.12 + Math.random() * 0.18), (Math.random() - 0.5) * k * 0.14);
          this._slap = k; this._slapSnd = k;
        }
      }
    }
    const lively = THREE.MathUtils.clamp(5 / u.length, 0.6, 1.3);   // the skiff bobs, the cruiser wallows
    const S = F.step(dt, th, tp, tr, dth, dtp, dtr, { wh: 5.2 * lively, wp: 4.9 * lively, wr: 3.9 * lively, zh: 0.36, zp: 0.38, zr: 0.2 });
    // the moored boat swings a little on its rope and drifts a hand's width back and forth
    const still = this.beached || this.sliding ? 0 : 1 - Math.min(1, Math.abs(this.speed) / 0.8);
    const yaw = (Math.sin(t * 0.19) * 0.022 + Math.sin(t * 0.47 + 1.3) * 0.009) * still;
    const dx = Math.sin(t * 0.23 + 0.4) * 0.07 * still, dz = Math.sin(t * 0.17 + 2.1) * 0.07 * still;
    this.boat.position.set(x + dx, S.h, z + dz);
    const motor = u.motor;
    if (motor) motor.rotation.x = (this.beached ? 0.9 : sp * 0.12); // the outboard tilts up (right up on the beach)
    this.boat.rotation.set(-S.p, this.heading + yaw, S.r, 'YXZ');
  }

  /** Every frame while you're not aboard: the boat still floats, and can be pushed off the beach. */
  idle(dt, t) {
    if (this.pushing) {
      const step = Math.min(1.6 * dt, 0.2);
      const nx = this.pos.x - Math.sin(this.heading) * step, nz = this.pos.z - Math.cos(this.heading) * step;
      if (!inDockFootprint(nx, nz) && !nearBuoy(nx, nz)) { this.pos.x = nx; this.pos.z = nz; }
      this.pushing += step;
      if ((this.pushing * 4 | 0) !== ((this.pushing - step) * 4 | 0)) this.splash.burst(_v.set(this.pos.x, 0, this.pos.z), 3, 0.4);
      const half = this.boat.userData.length / 2;
      const bowX = this.pos.x + Math.sin(this.heading) * half, bowZ = this.pos.z + Math.cos(this.heading) * half;
      if ((heightAt(this.pos.x, this.pos.z) < -HULL_CLEARANCE - 0.1 && heightAt(bowX, bowZ) < -0.25) || this.pushing > 10) {
        this.pushing = 0;
        this.shore.prompt.flash('Afloat again · [E] Board the boat', 2.5);
      }
    }
    this._pose(dt, t);
    this._spray(dt, t);
    this._sound(dt, 0, false);
    this.boat.userData.drive?.(dt, 0, 0);
  }

  /** Start pushing a beached boat back into the water (from the shore). */
  pushOff() {
    if (!this.beached) return false;
    this.beached = false; this.sliding = false; this.pushing = 0.0001;
    this.game.sfx.splash(0.5);
    return true;
  }

  /** Close enough to the beached boat to push it? */
  canPushFrom(p) {
    return this.beached && Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < this.boat.userData.length / 2 + 2.2;
  }

  /**
   * Bow spray, splashes and the wake. Droplets peel off both bow shoulders in proportion to the speed
   * squared, with a fine mist; each slap through the chop throws a bigger burst. The wake trail and
   * bow wave are drawn into the water by fx/Wake.js. Runs every frame, aboard or not.
   */
  _spray(dt, t) {
    const u = this.boat.userData;
    this.splash.update(dt, t);
    this.spray.update(dt, t);
    this.mist.update(dt, t);
    this.wake?.update(dt, {
      x: this.pos.x, z: this.pos.z, heading: this.heading, speed: this.sliding ? 0 : this.speed, side: this.side,
      length: u.length, width: u.width, stern: u.wake ?? -u.length / 2,
    });
    const sp = Math.abs(this.speed), k = Math.min(1.2, sp / 6);
    if (sp < 1.6 || this.sliding || this.beached) { this._slap = 0; return; }
    const b = this.boat;
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const rx = Math.cos(this.heading), rz = -Math.sin(this.heading);
    const vx = fx * this.speed + rx * this.side, vz = fz * this.speed + rz * this.side;
    this._sprayAcc += dt * 90 * k * k + (this._slap || 0) * 50;
    const slap = this._slap || 0;
    this._slap = 0;
    let n = Math.floor(this._sprayAcc);
    this._sprayAcc -= n;
    n = Math.min(n, 30);
    for (let i = 0; i < n; i++) {
      const side = i % 2 ? 1 : -1;
      const along = 0.18 + Math.random() * 0.14;       // just aft of the stem, where the hull meets the water
      _at.set(side * (u.width * (0.46 - along * 0.4) + 0.12), 0.05 - (u.float ?? 0.1), u.length * along); // just off the hull, at the waterline
      b.localToWorld(_at);
      const out = (1.3 + Math.random() * 1.9) * k + slap * 1.5, up = (1.2 + Math.random() * 2.0) * k + slap * 1.4;
      _jet.set(rx * side * out + vx * 0.55, up, rz * side * out + vz * 0.55);
      this.spray.emit(_at, _jet, 1, 0.35, 0.15);
      if (Math.random() < 0.3) { _jet.multiplyScalar(0.6); this.mist.emit(_at, _jet, 1, 0.5, 0.3); }
    }
  }

  /**
   * The boat's sounds (audio/BoatAudio.js). seated: someone at the helm, so the motor runs; it cuts out
   * by itself after a while stopped with no throttle (quiet for fishing) and starts again on the throttle.
   */
  _sound(dt, throttle, seated) {
    if (throttle !== 0 || Math.abs(this.speed) > 0.15) this._engineIdle = 0; else this._engineIdle += dt;
    const cam = this.game.camera, e = cam.matrixWorld.elements;
    if (!this.beached && !this.sliding && Math.abs(this.speed) < 0.6) this._swell = swellScale(this.pos.x, this.pos.z);
    this.audio.update(dt, {
      running: seated && !this.beached && !this.sliding && this._engineIdle < 10,
      throttle, speed: this.speed, maxSpeed: this.stats.speed,
      slap: this._slapSnd, heave: this._heave, swell: this._swell, inWater: !this.beached && !this.sliding,
      x: this.pos.x, z: this.pos.z, camX: e[12], camY: e[13], camZ: e[14], rightX: e[0], rightZ: e[2],
      firstPerson: !!this.shore.rig?.firstPerson,
    });
    this._slapSnd = 0;
  }

  /** Announce the zone when sailing into it (and whether it's open yet). */
  _zoneCheck() {
    const z = zoneAt(this.pos.x, this.pos.z);
    if (z === this.zone) return;
    const first = this.zone === null;
    this.zone = z;
    if (first) return;
    const prog = this.game.progression;
    const info = prog?.zoneInfo?.(z);
    const name = info?.name || ZONE_NAMES[z];
    if (info && !info.unlocked) this.shore.prompt.flash(`${name} · not open yet · ${info.hint}`, 4);
    else this.shore.prompt.flash(name, 2.5);
  }

}

/** Buoys are solid: keep the hull about a metre away. */
function nearBuoy(x, z) {
  return BUOYS.some((b) => Math.hypot(x - b.x, z - b.z) < 1.2);
}

/** Any built part of the dock, plus a margin (so the hull doesn't clip the posts). */
function inDockFootprint(x, z) {
  for (const [a, b, c, d] of dockRects()) if (x > a - 0.7 && x < b + 0.7 && z > c - 0.7 && z < d + 0.7) return true;
  return false;
}
