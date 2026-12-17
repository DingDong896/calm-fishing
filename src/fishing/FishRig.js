/**
 * FishRig: the one snapshot of "what the fishing is doing" that every moving part reads each frame.
 *
 * The fishing rules (FishingController, FishFight) write it; the rod and line, the angler's body layers,
 * the hands, the fish/catch presentation and the camera only READ it. Nothing reads the controller's
 * internals directly, so each part can change on its own as long as this shape holds.
 *
 * Frame order (ShoreMode.updateFishing / BoatMode drive it):
 *   1. controller.update(dt, ctx)      rules unchanged; fills `rig` (below), events included
 *   2. player.setRodPose(rig)          hands/arms place the rod (rod follows the hands)
 *   3. rod.update(dt, rig)             bend from rig.tension and the line
 *   4. line/bobber update              from this frame's rod tip (never last frame's)
 *   5. angler body layers (rig)        cast/reel clips, lean, breathing
 *   6. fish & catch presentation (rig)
 *   7. camera (rig)
 *
 * Fields
 *   state      'idle' | 'charge' | 'cast' | 'wait' | 'bite' | 'fight' | 'lift' | 'present' | 'landed' | 'retrieve'
 *   t          seconds spent in this state
 *   phase      0..1 progress through timed states (charge = charge amount, cast = flight, lift, present), else 0
 *   charge     0..1 cast power while charging (held after release for the cast)
 *   tension    0..1 smoothed line tension (carried through hook set and lift; never drops to 0 on hook set)
 *   load       0..1 how hard the rod should be loaded (tension plus a lift/weight term; peak while lifting)
 *   reelSpeed  metres of line reeled in per second this frame (>= 0); drives the crank
 *   lineOut    metres of line out
 *   fishDir    unit vector (x, z) from angler to the fish/bobber, world space
 *   fishSide   -1..1 how far left/right of the rod's facing the fish is pulling
 *   running    true while the fish runs; runDir -1 | 0 | 1
 *   steer      -1..1 the player's A/D side pressure (smoothed)
 *   held       Space held this frame
 *   fishPos    THREE.Vector3 | null  where the hooked fish is (in water, on the line, or in hand)
 *   bobberPos  THREE.Vector3 | null
 *   fish       the fish definition being fought / landed, or null
 *   events     array of one-frame events, cleared each frame:
 *              'castStart' | 'release' | 'splashdown' | 'nibble' | 'bite' | 'hook' | 'headShake' |
 *              'jump' | 'run' | 'surface' | 'liftStart' | 'grab' | 'presentEnd' | 'landed' | 'retrieveEnd' | 'missed'
 *              added: 'spooked' (struck at a nibble), 'escaped' (hook pulled free; 'missed' fires with it),
 *                     'retrieveStart'. 'castStart' = Space starts the charge; 'release' = the cast leaves.
 *
 * Added fields (FishingController fills them; all smoothed, so they never step):
 *   pitch, swing  rad: the rod pose to hold (pitch < 0 raises the rod, swing + = angler's left). Scripted
 *                 strokes for the cast (last flick back, whip forward, soft settle) and the hook-set yank;
 *                 springs elsewhere, with the pump-and-wind lift while reeling and A/D steer smoothed.
 *   target       THREE.Vector3 | null  where the line runs to (the old rodTarget)
 *   reelHand     0..1 the off hand on the reel knob (reaches it in ~0.15 s; stays on through Space taps)
 *   hold         0..1 the off hand holding the fish up ('present'); eases back out in ~0.3 s
 *   crankRate    rad/s of the reel handle = reelSpeed / 0.7 m per turn * 2 PI, capped at 2.5 turns/s;
 *                crankAngle  rad, accumulated (the body's reel clip follows it, so the arm and the knob agree)
 *   pump         0..1 pump-and-wind lift (1 = rod lifted; wind while it drops)
 *   yank         0..1 hook-set envelope (fast rise over 0.45 s, eases out over 0.5 s)
 *   stroke       0..1 the cast's forward whip progress (0 outside the stroke)
 *   shake        0..1 head-shake envelope;  jumping, slipping  booleans from the fight
 *   dip          the float's dunk (0 .. ~1.6);  distance  m to the fish in the fight;  tiredness 0..1
 *   sizeCm       the hooked / landed fish's size (cm), or null
 *   zone         fishing zone id where the float is ('pine', 'cove'...) or null;  big  fish size factor (~0.4..2)
 *   dt           the frame's dt (set by the mode)
 * Timings: 'present' lasts 1.5 s (any key skips it); the catch is recorded on 'grab', its card shows on 'presentEnd'.
 * fishPos / bobberPos / target are the controller's own vectors: read them, never change them.
 */
import * as THREE from 'three';

export function createFishRig() {
  return {
    state: 'idle', t: 0, phase: 0, charge: 0,
    tension: 0, load: 0, reelSpeed: 0, lineOut: 0,
    fishDir: new THREE.Vector2(0, 1), fishSide: 0, running: false, runDir: 0,
    steer: 0, held: false,
    fishPos: null, bobberPos: null, fish: null,
    events: [],
    pitch: -0.6, swing: 0, target: null, reelHand: 0, hold: 0, crankRate: 0, crankAngle: 0,
    pump: 0, yank: 0, stroke: 0, shake: 0, jumping: false, slipping: false, dip: 0,
    distance: 0, tiredness: 0, zone: null, big: 1, sizeCm: null, dt: 0,
  };
}

/** True if `name` happened this frame. */
export const fired = (rig, name) => rig.events.includes(name);
