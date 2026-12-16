import * as THREE from 'three';
import { loadGLTF } from '../core/loadModel.js';

/**
 * The photoreal starter boat: a small riveted aluminium skiff with a tiller outboard
 * (public/models/skiff_real.glb, built by tools/blender/skifflab.py; baked PBR textures).
 *
 *   await loadRealSkiff();            // once, during the start-up preload
 *   const boat = createRealSkiff();   // a Group, or null when the model did not load
 *
 * Same boat space and userData as createBoatModel() in Boat.js, so BoatMode can use it unchanged:
 * waterline y = 0, bow toward +z, origin midway between bow and transom.
 *   userData.seat      where the angler's seat contact is (stern bench, starboard of the tiller)
 *   userData.length / width / wake / float / walk(x, z) / boatId
 *   userData.motor     tilt pivot (rotation.x > 0 tilts the leg up), as Boat.js
 * Extra on this model:
 *   userData.steer       the outboard's swivel (rotation.y turns it; the tiller swings the other way)
 *   userData.prop        the propeller (spins about its local z)
 *   userData.tillerGrip  an Object3D at the middle of the twist grip: the hand target for steering
 *   userData.drive(dt, throttle, turn)  spins the prop and swings the tiller; call once per frame
 */

let SRC = null;

export async function loadRealSkiff(url = `${import.meta.env?.BASE_URL ?? '/'}models/skiff_real.glb`) {
  try {
    const gltf = await loadGLTF(url);
    SRC = gltf.scene;
  } catch (e) {
    console.warn('Real skiff not loaded', e);
  }
  return !!SRC;
}

export const realSkiffLoaded = () => !!SRC;

const L = 3.8, W = 1.62;
const FLOOR = 0.06;      // deck (floor plate) height in boat space
// floor half-width at stations along z (inside the hull, a little clear of the ribs)
const FLOOR_W = [
  [-1.85, 0.527], [-1.723, 0.548], [-1.596, 0.569], [-1.469, 0.588], [-1.342, 0.604], [-1.215, 0.616],
  [-1.087, 0.626], [-0.96, 0.635], [-0.833, 0.641], [-0.706, 0.646], [-0.579, 0.649], [-0.452, 0.649],
  [-0.325, 0.649], [-0.198, 0.647], [-0.071, 0.643], [0.056, 0.637], [0.183, 0.628], [0.31, 0.614],
  [0.437, 0.595], [0.565, 0.571], [0.692, 0.542], [0.819, 0.508], [0.946, 0.467], [1.073, 0.417], [1.2, 0.358],
];
// [x0, x1, z0, z1, deck height or null = blocked]
const AREAS = [
  [-1, 1, -1.78, -1.34, null],          // stern bench (the angler sits here)
  [-1, 1, -0.06, 0.2, 0.385],           // middle bench: step up onto it
  [-1, 1, 0.94, 1.18, 0.395],           // bow bench
  [-0.44, -0.16, -1.19, -0.81, null],   // fuel tank
  [0.26, 0.5, -0.56, -0.14, null],      // tackle box
  [-0.47, -0.13, 0.38, 0.86, null],     // cooler
];

function floorHalfWidth(z) {
  if (z <= FLOOR_W[0][0] || z >= FLOOR_W[FLOOR_W.length - 1][0]) return -1;
  for (let i = 1; i < FLOOR_W.length; i++) {
    const [z1, w1] = FLOOR_W[i];
    if (z <= z1) {
      const [z0, w0] = FLOOR_W[i - 1];
      return w0 + (w1 - w0) * ((z - z0) / (z1 - z0));
    }
  }
  return -1;
}

/** Where you can stand: deck height at (x, z) in boat space, or null. */
export function realSkiffWalk(x, z) {
  if (Math.abs(x) > floorHalfWidth(z)) return null;
  for (const [x0, x1, z0, z1, h] of AREAS) if (x > x0 && x < x1 && z > z0 && z < z1) return h;
  return FLOOR;
}

export function createRealSkiff() {
  if (!SRC) return null;
  const g = SRC.clone(true); // geometry, materials and textures are shared between copies
  g.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });
  const node = (n) => g.getObjectByName(n);
  const motor = node('motor'), steer = node('motor_steer'), prop = node('prop');
  const tillerGrip = node('tiller_grip');
  const seat = node('seat').getWorldPosition(new THREE.Vector3());   // g is at the origin here
  const wake = node('wake').getWorldPosition(new THREE.Vector3()).z;
  let spin = 0, swing = 0;
  g.userData = {
    boatId: 'skiff',
    real: true,
    seat, length: L, width: W, motor, wake,
    float: 0.13,                 // lift so the floor clears the swell (no water inside the hull)
    walk: realSkiffWalk,
    steer, prop, tillerGrip,
    drive(dt, throttle = 0, turn = 0) {
      spin += ((throttle > 0 ? 38 : throttle < 0 ? -20 : 0) - spin) * Math.min(1, dt * 3);
      if (prop) prop.rotation.z += spin * dt;
      // A turns the boat left: the tiller is pushed to starboard (-x), the leg pushes the stern the other way.
      // Toward port it stops short of the angler's hip (they sit on the port side of the tiller).
      const want = Math.min(0.08, -turn * 0.45);
      swing += (want - swing) * Math.min(1, dt * 4);
      if (steer) steer.rotation.y = swing;
    },
  };
  return g;
}
