import * as THREE from 'three';
import { DOCK } from './Dock.js';
import { waveAt } from './Water.js';
import { loadGLTF } from '../core/loadModel.js';

/**
 * The supply ferry: a small steel work boat with a wheelhouse aft and cargo on the foredeck
 * (public/models/ferry_real.glb, built by tools/blender/ferrylab.py; baked PBR textures).
 * It follows economy.supplies.delivery():
 *   enRoute  -> sails in from the open sea; its distance matches the time left
 *   arrived  -> tied up at the west side of the dock, with a crate on the dock
 *   collected -> steams back out to sea and disappears
 * `crate` is where the player collects the delivery (ShoreMode shows the E prompt).
 */
const BERTH = new THREE.Vector3(DOCK.x - DOCK.width / 2 - 2.6, 0, DOCK.z1 - 6); // alongside the dock, west side
const SEA_DIR = new THREE.Vector3(-0.35, 0, 1).normalize();                        // it comes from the south-west
const SPEED = 4;          // m/s on approach
const MAX_SHOW = 150;     // beyond this it's over the horizon (hidden)

export const CRATE_SPOT = new THREE.Vector3(DOCK.x - 0.5, DOCK.deckY, DOCK.z1 - 5.5);

let SRC = null, CRATE = null;

/** Load the ferry model once, during the start-up preload. Without it the plain ferry below is used. */
export async function loadRealFerry(url = `${import.meta.env?.BASE_URL ?? '/'}models/ferry_real.glb`) {
  try {
    const gltf = await loadGLTF(url);
    SRC = gltf.scene.getObjectByName('ferry_real');
    CRATE = gltf.scene.getObjectByName('delivery_crate');
  } catch (e) {
    console.warn('Ferry model not loaded', e);
  }
  return !!SRC;
}

/** The model's copies, placed like the plain ferry: waterline y = 0, bow toward +z, hull from z = -4 to 5. */
function realFerry() {
  const g = new THREE.Group();
  const boat = SRC.clone(true);
  boat.position.set(0, 0, 0);
  g.add(boat);
  const crate = new THREE.Group();
  if (CRATE) { const c = CRATE.clone(true); c.position.set(0, 0, 0); crate.add(c); }
  return { g, crate };
}

/** The old hand-built ferry, kept for when the model could not be loaded. */
function plainFerry() {
  const g = new THREE.Group();
  const white = new THREE.MeshPhysicalMaterial({ color: '#f5f1e8', roughness: 0.4, clearcoat: 0.5 });
  const blue = new THREE.MeshStandardMaterial({ color: '#2f6d8c', roughness: 0.5 });
  const red = new THREE.MeshStandardMaterial({ color: '#c8463a', roughness: 0.5 });
  const glass = new THREE.MeshStandardMaterial({ color: '#9fd3e6', roughness: 0.1, metalness: 0.3 });
  const wood = new THREE.MeshStandardMaterial({ color: '#a77b4f', roughness: 0.8 });

  // hull: a long rounded box with a pointed bow
  const shape = new THREE.Shape();
  shape.moveTo(-1.6, -4); shape.lineTo(1.6, -4); shape.lineTo(1.6, 2.2);
  shape.quadraticCurveTo(1.4, 4.2, 0, 5); shape.quadraticCurveTo(-1.4, 4.2, -1.6, 2.2); shape.lineTo(-1.6, -4);
  const hullGeo = new THREE.ExtrudeGeometry(shape, { depth: 1.3, bevelEnabled: true, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 2 });
  hullGeo.rotateX(Math.PI / 2);
  const hull = new THREE.Mesh(hullGeo, blue); hull.position.y = 0.9; g.add(hull);
  const deckGeo = new THREE.ShapeGeometry(shape); deckGeo.rotateX(Math.PI / 2);
  const deck = new THREE.Mesh(deckGeo, new THREE.MeshStandardMaterial({ color: '#c49a68', roughness: 0.8, side: THREE.DoubleSide }));
  deck.position.y = 0.92; g.add(deck);
  const band = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.15, 9.2), white); band.position.set(0, 0.85, 0.4); g.add(band);
  // cabin with windows, a funnel and a little flag
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.5, 2.6), white); cabin.position.set(0, 1.7, -1.8); g.add(cabin);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.15, 2.9), red); roof.position.set(0, 2.52, -1.8); g.add(roof);
  for (const sx of [-1.21, 1.21]) for (const z of [-2.6, -1.8, -1.0]) {
    const w = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.45, 0.5), glass); w.position.set(sx, 1.95, z); g.add(w);
  }
  const front = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.5, 0.02), glass); front.position.set(0, 1.95, -0.49); g.add(front);
  const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 1.0, 14), red); funnel.position.set(0, 3.0, -2.4); g.add(funnel);
  const funnelTop = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.15, 14), new THREE.MeshStandardMaterial({ color: '#222', roughness: 0.6 }));
  funnelTop.position.set(0, 3.55, -2.4); g.add(funnelTop);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.6, 6), wood); mast.position.set(0, 3.3, -0.8); g.add(mast);
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.35), new THREE.MeshStandardMaterial({ color: '#ffd24a', side: THREE.DoubleSide }));
  flag.position.set(0.3, 3.9, -0.8); g.add(flag);
  // cargo crates on the foredeck
  for (const [x, z, s] of [[-0.6, 1.6, 0.7], [0.5, 1.8, 0.6], [0, 2.8, 0.55]]) {
    const c = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), wood); c.position.set(x, 0.95 + s / 2, z); c.rotation.y = x; g.add(c);
  }

  // the delivery crate left on the dock
  const crate = new THREE.Group();
  const cb = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.7), wood); cb.position.y = 0.275; crate.add(cb);
  const strap = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.08, 0.72), new THREE.MeshStandardMaterial({ color: '#6f4d2e' })); strap.position.y = 0.4; crate.add(strap);
  const tag = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 0.16), new THREE.MeshStandardMaterial({ color: '#fff3d6', side: THREE.DoubleSide }));
  tag.position.set(0, 0.3, 0.36); crate.add(tag);
  return { g, crate };
}

export function createFerry() {
  const { g, crate } = SRC ? realFerry() : plainFerry();
  g.visible = false;
  crate.position.copy(CRATE_SPOT);
  crate.visible = false;

  const state = { leaving: false, leaveDist: 0, last: 'none' };
  const _p = new THREE.Vector3();

  return {
    group: g,
    crate,
    /** Is the delivery waiting on the dock? */
    get crateVisible() { return crate.visible; },
    update(economy, dt, t) {
      const d = economy?.supplies?.delivery?.() || { status: 'none', etaMs: 0 };
      if (state.last === 'arrived' && d.status === 'none') { state.leaving = true; state.leaveDist = 0; } // collected: head off
      if (d.status !== 'none') state.leaving = false;
      state.last = d.status;

      let dist = null; // distance from the berth along SEA_DIR
      if (d.status === 'enRoute') dist = Math.min((d.etaMs / 1000) * SPEED, MAX_SHOW + 1);
      else if (d.status === 'arrived') dist = 0;
      else if (state.leaving) { state.leaveDist += dt * SPEED * 1.4; dist = state.leaveDist; if (dist > MAX_SHOW) state.leaving = false; }

      crate.visible = d.status === 'arrived';
      if (crate.visible) crate.rotation.y = 0.3;
      if (dist == null || dist > MAX_SHOW) { g.visible = false; return; }
      g.visible = true;
      _p.copy(BERTH).addScaledVector(SEA_DIR, dist);
      // bow points the way it's travelling: in toward the dock, or back out to sea
      const heading = Math.atan2(-SEA_DIR.x, -SEA_DIR.z) + (state.leaving ? Math.PI : 0);
      g.position.set(_p.x, waveAt(_p.x, _p.z, t) * 0.6 - 0.05, _p.z);
      g.rotation.set(Math.sin(t * 0.9) * 0.015, heading, Math.sin(t * 0.7) * 0.02, 'YXZ');
    },
  };
}
