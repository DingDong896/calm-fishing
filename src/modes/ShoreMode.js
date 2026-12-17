import { PLOT } from '../data/buildPieces.js';
import * as THREE from 'three';
import { Player } from '../player/Player.js';
import { CameraRig } from '../player/CameraRig.js';
import { groundAt } from '../world/walk.js';
import { DOCK } from '../world/Dock.js';
import { FishingController } from '../fishing/FishingController.js';
import { Prompt } from '../ui/Prompt.js';
import { CRATE_SPOT } from '../world/Ferry.js';
import { spring, springTo, springAngleTo, angleDiff, settleHalfLife } from '../core/motion.js';

/** Starting a cast, the angler turns to where the camera looks: settled in about 0.2 s, never a snap. */
const CAST_TURN_HL = settleHalfLife(0.2);
/** The float's place up the line from the caught fish (m): on the line, and once the hand has it; it moves between them
 * on a spring settled in about 0.3 s, so the float doesn't jump off at the grab. */
const FLOAT_UP_LINE = 0.45, FLOAT_UP_HAND = 0.9, FLOAT_UP_HL = settleHalfLife(0.3);

/**
 * On-foot mode: walk the island and the dock, fish from the shore.
 * BoatMode borrows this mode's angler, camera rig and fishing (see updateFishing),
 * so fishing works the same on foot and afloat.
 */
/** Close enough to the building plot (beside the cottage) to start building? */
function nearPlot(p, pad = 8) {
  return p.x > PLOT.x0 - pad && p.x < PLOT.x0 + PLOT.w + pad && p.z > PLOT.z0 - pad && p.z < PLOT.z0 + PLOT.d + pad;
}

/** About how thick a tree's trunk is where a hatchet strikes it (m, measured on the tree models at scale 1). */
const TRUNK_R = { broadleaf: 0.17, blossom: 0.18, pine: 0.2, palm: 0.13 };
const trunkRadius = (tree) => (TRUNK_R[tree.kind] ?? 0.17) * (tree.s || 1);

export class ShoreMode {
  constructor(game) {
    this.game = game;
    this.player = new Player(game.gear);
    this.rig = new CameraRig(game.camera);
    this.rig.eyeSource = this.player; // first person looks out from the angler's eyes
    this._move = new THREE.Vector3();
    this._f = new THREE.Vector3();
    this._r = new THREE.Vector3();
    this._tip = new THREE.Vector3();
    this._freshTip = new THREE.Vector3();
    this._mouth = new THREE.Vector3();   // the caught fish's mouth: where the line ends while it is out of the water
    this._turn = spring(0); // the body's turn toward the camera when a cast starts
    this._turnTo = null;
    this._floatUp = spring(FLOAT_UP_LINE); // how far up the line the float rides above the caught fish (eased)
    this.fishing = new FishingController({
      scene: game.scene, hud: game.hud, catalog: game.catalog, sfx: game.sfx, progression: game.progression, economy: game.economy,
      gear: () => game.gear,
    });
    this.prompt = new Prompt();
    this.boatMode = null; // set in main.js
    this.fishing.onShake = (a) => this.rig.shake(a);
    this.fishing.bobber.setLine(game.gear.line);
    this.fishing.bobber.linkRod?.(this.player.rod); // the bend follows the line's real direction at the tip
    this._placeAtBeach();
  }

  /** Spawn on the south beach beside the foot of the dock, facing the sea. */
  _placeAtBeach() {
    // a little west of the dock foot, clear of the harbour sign, looking out to sea
    const x = DOCK.x - 5.5, z = DOCK.z0 + 1.2;
    this.player.object.position.set(x, groundAt(x, z), z);
    this.rig.yaw = 0; // camera looks toward +z (open sea)
    this.player.heading = 0;
  }

  enter() { this.game.scene.add(this.player.object); }

  /** Put the angler on foot at a world position (used when stepping off the boat). */
  placeAt(pos, heading) {
    this.player.object.position.set(pos.x, groundAt(pos.x, pos.z), pos.z);
    this.player.heading = heading;
    this.player.object.rotation.set(0, heading, 0);
    this.rig.yaw = heading;
  }

  /** Re-equip after the loadout changes (shop, unlocks). */
  applyGear() {
    const gear = this.game.gear;
    this.player.rod.setGear(gear);
    this.fishing.bobber.setLine(gear.line);
  }
  exit() { this.game.scene.remove(this.player.object); this.prompt.hide(); }

  update(dt) {
    const { input } = this.game;
    if (input.wasPressed('KeyV')) this.rig.toggleFirstPerson();

    const f = this.rig.forward(this._f), r = this.rig.right(this._r);
    const m = this._move.set(0, 0, 0);
    if (input.isDown('KeyW') || input.isDown('ArrowUp')) m.add(f);
    if (input.isDown('KeyS') || input.isDown('ArrowDown')) m.sub(f);
    if (input.isDown('KeyD') || input.isDown('ArrowRight')) m.add(r); // r is the camera's right
    if (input.isDown('KeyA') || input.isDown('ArrowLeft')) m.sub(r);
    if (m.lengthSq() > 0) m.normalize();

    // During a fight the angler plants their feet: A/D lean the rod for side pressure instead.
    // +1 = toward the angler's left, matching the fight's angle convention.
    let steer = 0;
    if (this.fishing.fighting) {
      steer = ((input.isDown('KeyA') || input.isDown('ArrowLeft')) ? 1 : 0)
            - ((input.isDown('KeyD') || input.isDown('ArrowRight')) ? 1 : 0);
      m.set(0, 0, 0);
    }

    const p = this.player;
    const moving = m.lengthSq() > 0;
    this._faceCast(dt);
    p.update(dt, m, input.isDown('ShiftLeft') || input.isDown('ShiftRight'));
    p.setFirstPerson(this.rig.firstPerson || this.rig.tooClose);
    // indoors the house stays whole; the camera is kept inside the room (it pulls in near walls and the ceiling)
    const house = this.game.world.house;
    const indoors = house.contains(p.object.position.x, p.object.position.z);
    house.setInside(indoors);
    // inside a room you built (floor + roof + walls): the camera stays in the room too
    const room = indoors ? null : this.game.builtView?.roomBounds(p.object.position.x, p.object.position.z);
    this.rig.bounds = indoors ? house.cameraBounds() : room;
    if (!this.rig.colliders.length) { // solid things the camera won't pass through outdoors
      const w = this.game.world;
      this.rig.colliders = [w.house.root, w.village.group, this.game.builtView?.group].filter(Boolean);
    }
    this.rig.update(dt, input, p.object.position, p.eyeHeight);

    // B inside the cottage: decorate
    if (input.wasPressed('KeyB') && !this.fishing.busy && !this.game.screens?.isOpen) {
      if (indoors) { this.game.setMode('build'); return; }
      if (nearPlot(p.object.position)) { this.game.setMode('construct'); return; }
      this.prompt.flash('Build by your cottage: walk to the meadow beside it and press B', 2.5);
    }
    if (this._interact(indoors)) return; // switched mode

    this.updateFishing(dt, moving, steer);
  }

  /**
   * Things to walk up to and press E at: the supply crate, the boat, and the village
   * stations (market, kitchen, supply board, garden plots). Shows the nearest one's
   * prompt. Returns true if it switched mode.
   */
  _interact(indoors = false) {
    const { input, world, economy, screens } = this.game;
    const pos = this.player.object.position;
    if (this.fishing.busy || screens?.isOpen) { this.prompt.hide(); return false; }

    let target = null;
    if (world.ferry?.crateVisible && Math.hypot(pos.x - CRATE_SPOT.x, pos.z - CRATE_SPOT.z) < 1.8) {
      target = { label: '[E] Collect your supplies', act: () => {
        const got = economy?.supplies?.collect?.();
        this.prompt.flash(got && got.length ? 'Supplies collected · check your bag (I)' : 'Supplies collected', 2.5);
        this.game.sfx.plop();
      } };
    } else if (this.boatMode?.canPushFrom(pos)) {
      target = { label: '[E] Push the boat back into the water', act: () => { this.boatMode.pushOff(); return false; } };
    } else if (this.boatMode?.canBoardFrom(pos)) {
      target = { label: '[E] Board the boat', act: () => { this.game.setMode('boat'); return true; } };
    } else {
      let bestD = Infinity;
      if (!indoors && !this.player.chopping) target = this.game.forestry?.target(pos) || null;
      if (this.game.forestry && !this.game.forestry.swing) { // chopping: face the tree and swing the hatchet
        this.game.forestry.swing = (tree, hit) => {
          const p = this.player;
          p.heading = Math.atan2(tree.x - p.object.position.x, tree.z - p.object.position.z);
          p.object.rotation.y = p.heading;
          p.swingAxe(hit, { x: tree.x, z: tree.z, r: trunkRadius(tree) });
        };
      }
      if (target) bestD = 0;
      for (const s of world.village?.stations || []) {
        const d = Math.hypot(pos.x - s.x, pos.z - s.z);
        if (d < s.r && d < bestD) {
          bestD = d;
          target = { label: s.label(economy), act: () => {
            if (screens?.open) screens.open(s.screen, s.opts);
            else this.prompt.flash('Coming soon', 1.5);
          } };
        }
      }
    }
    if (!target) {
      if (indoors) this.prompt.show('[B] Decorate your cottage');
      else this.prompt.hide();
      return false;
    }
    if (indoors) target.label += ' · [B] Decorate';
    this.prompt.show(target.label);
    return input.wasPressed('KeyE') ? !!target.act() : false;
  }

  /**
   * When starting a cast, and while charging, the angler faces where the camera looks (drag to aim).
   * The body turns there on a spring (about 0.2 s) instead of snapping; the cast itself always goes where the
   * camera looks (see castYaw), so aiming is exactly as before.
   */
  _faceCast(dt = 1 / 60) {
    const { input } = this.game, p = this.player;
    const start = input.wasPressed('Space') && !this.fishing.busy && p.rodOut;
    if (start || this.fishing.charging) {
      if (this._turnTo === null || Math.abs(angleDiff(this._turn.x, p.heading)) > 0.02) { this._turn.x = p.heading; this._turn.v = 0; }
      this._turnTo = this.rig.yaw;
    }
    if (this._turnTo === null) return;
    springAngleTo(this._turn, this._turnTo, CAST_TURN_HL, dt);
    if (!this.fishing.charging && !start && Math.abs(angleDiff(this._turn.x, this._turnTo)) < 0.002 && Math.abs(this._turn.v) < 0.05) {
      this._turn.x = this._turnTo; this._turnTo = null;   // arrived
    }
    p.heading = this._turn.x; p.object.rotation.y = p.heading;
  }

  /** Where a cast goes: where the camera looks while charging (the body may still be turning there). */
  get castYaw() { return this.fishing.charging ? this.rig.yaw : this.player.heading; }

  /** Fishing for one frame: shared by shore and boat. moving: the angler/boat is moving (reels in). */
  updateFishing(dt, moving, steer) {
    const { input } = this.game, p = this.player, fsh = this.fishing;
    // Q: put the rod away / take it out. Space with the rod away just takes it out.
    let pressed = input.wasPressed('Space'), held = input.isDown('Space');
    if (input.wasPressed('KeyQ') && !fsh.busy && !this.game.screens?.isOpen) {
      p.setRodOut(!p.rodOut);
      this.game.hud.say(p.rodOut ? 'Hold Space to cast' : '');
      this.prompt.flash(p.rodOut ? 'Rod out' : 'Rod put away · [Space] to jump · [Q] to take it out', 1.8);
    }
    if (!p.rodOut) {
      // rod away: Space jumps (on land; seated in the boat it does nothing)
      if (pressed && !fsh.busy && this.game.mode === this && p.jump()) this.game.sfx?.click?.();
      pressed = false; held = false;
    }
    p.fishingActive = fsh.busy || fsh.charging;
    // Frame order (see fishing/FishRig.js): the rules, then the rod posed from the rig, then the line from
    // this frame's tip. The rules still get the tip before the pose, as they always have.
    p.object.updateMatrixWorld(true);
    p.rodTip.getWorldPosition(this._tip);
    const anyKey = !input.blocked && input.pressed.size > 0;
    fsh.update(dt, this.game.elapsed, {
      tip: this._tip,
      origin: p.object.position,
      yaw: this.castYaw,
      pressed,
      held,
      moving, // walking away gently reels the line in
      steer,
      anyKey, // any key skips the fish-in-hand moment
      lineLater: true,
    });
    const rig = fsh.rig;
    rig.dt = dt;
    p.setRodPose(rig, dt);   // Player also still takes the older (pitch, load, dt, swing, target)
    p.rodTip.getWorldPosition(this._freshTip);
    fsh.updateLine(this._freshTip, dt, this.game.elapsed, () => {
      // the caught fish on the line, in hand and into the bag (the catch card waits for the fish-in-hand moment);
      // the line then ends at its mouth, with the float up the line above it
      fsh.swimmer.present?.(dt, this.game.elapsed, rig, {
        hand: p.fishHand, angler: p.object, view: this.game.camera?.position, tip: this._freshTip, splash: fsh.splash, bobber: fsh.bobber,
      });
      // (in hand the fish is close to the eyes in first person: the float then rides further up, toward the tip; it
      // eases there from the grab on, instead of starting off at once)
      const inHand = fsh.swimmer.catchPhase === 'grab' || fsh.swimmer.catchPhase === 'hand';
      const up = springTo(this._floatUp, inHand ? FLOAT_UP_HAND : FLOAT_UP_LINE, FLOAT_UP_HL, dt);
      fsh.bobber.hookTo?.(fsh.swimmer.catchMouth?.(this._mouth) ?? null, up);
      // in the fight the line runs on past the float down to the hooked fish's mouth (and follows it in a leap)
      fsh.bobber.leadTo?.(fsh.swimmer.fightMouth?.(this._lead ||= new THREE.Vector3()) ?? null, fsh.swimmer.fwdW);
    });
    this.game.hud.fishRig?.(rig);
    this.rig.fishing?.(fsh.state !== 'idle' ? rig : null);   // the camera's fight framing and kicks
  }
}
