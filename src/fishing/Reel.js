import * as THREE from 'three';

const along = (g) => g.rotateX(Math.PI / 2); // cylinder/lathe axis -> +z (along the rod)

/**
 * Spinning reel built from a REELS spec (see data/gear.js). It hangs under the
 * reel seat with the spool facing up the rod (+z).
 * Returns { group, handle, rotor, spoolFront }; spin the handle and rotor while reeling.
 */
export function buildReel(spec, lineSpec) {
  const s = spec.size;
  const g = new THREE.Group();
  g.scale.setScalar(s);

  const body = new THREE.MeshPhysicalMaterial({ color: spec.body, roughness: 0.3, metalness: 0.85, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const spoolMat = new THREE.MeshStandardMaterial({ color: spec.spool, roughness: 0.2, metalness: 1 });
  const accent = new THREE.MeshStandardMaterial({ color: spec.accent, roughness: 0.25, metalness: 0.9 });
  const chrome = new THREE.MeshStandardMaterial({ color: '#dfe3e8', roughness: 0.1, metalness: 1 });
  const knobMat = new THREE.MeshStandardMaterial({ color: spec.knobColor, roughness: 0.6, metalness: 0.05 });
  const lineMat = new THREE.MeshStandardMaterial({ color: lineSpec.color, roughness: 0.55 });

  // foot clamps to the seat; the stem curves down into the body
  const foot = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.006, 0.06), body);
  foot.position.y = -0.022;
  const stem = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.06, 0.022), body);
  stem.position.set(0, -0.05, -0.006);
  stem.rotation.x = 0.18;

  // gearbox: rounded body with a side plate
  const box = new THREE.Mesh(new THREE.SphereGeometry(0.042, 20, 16), body);
  box.scale.set(0.82, 0.95, 1.2);
  box.position.set(0, -0.1, -0.012);
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.006, 22).rotateZ(Math.PI / 2), accent);
  plate.position.set(0.035, -0.1, -0.012);
  const plate2 = plate.clone(); plate2.position.x = -0.035;

  // rotor cup (lathe), spool with line wound on, chrome lip
  const rotorPts = [[0.012, -0.022], [0.04, -0.016], [0.046, 0.0], [0.044, 0.016]].map(([r, y]) => new THREE.Vector2(r, y));
  const rotor = new THREE.Mesh(along(new THREE.LatheGeometry(rotorPts, 24)), body);
  rotor.material = body.clone(); rotor.material.side = THREE.DoubleSide;
  rotor.position.set(0, -0.1, 0.045);
  const spool = new THREE.Mesh(along(new THREE.CylinderGeometry(0.036, 0.034, 0.042, 26)), spoolMat);
  spool.position.set(0, -0.1, 0.082);
  const wound = new THREE.Mesh(along(new THREE.CylinderGeometry(0.0335, 0.0335, 0.034, 26)), lineMat);
  wound.position.set(0, -0.1, 0.082);
  wound.scale.set(1.04, 1, 1.04);
  const lip = new THREE.Mesh(along(new THREE.CylinderGeometry(0.039, 0.039, 0.005, 26)), chrome);
  lip.position.set(0, -0.1, 0.104);
  const drag = new THREE.Mesh(along(new THREE.CylinderGeometry(0.016, 0.02, 0.016, 16)), accent);
  drag.position.set(0, -0.1, 0.114);

  // bail wire + line roller (part of the rotor so it spins with it)
  const bail = new THREE.Mesh(new THREE.TorusGeometry(0.046, 0.0028, 6, 26, Math.PI), chrome);
  bail.rotation.set(0, 0, Math.PI / 2);
  bail.position.z = 0.03;
  const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.012, 10), chrome);
  roller.position.set(0, 0.046, 0.03);
  rotor.add(bail, roller);

  // crank handle on the left side, turning around the x axis
  const handle = new THREE.Group();
  handle.position.set(-0.04, -0.1, -0.012);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.012, 14).rotateZ(Math.PI / 2), accent);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.07, 0.013), body);
  arm.position.set(-0.008, -0.034, 0);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.024, 8).rotateZ(Math.PI / 2), chrome);
  shaft.position.set(-0.02, -0.068, 0);
  let knob;
  if (spec.knob === 't-bar') {
    knob = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.012, 0.042), knobMat);
  } else {
    knob = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.028, 14).rotateZ(Math.PI / 2), knobMat);
  }
  knob.position.set(-0.04, -0.068, 0);
  handle.add(hub, arm, shaft, knob);

  g.add(foot, stem, box, plate, plate2, rotor, spool, wound, lip, drag, handle);
  return {
    group: g,
    handle,
    rotor,
    // where line leaves the spool, in rod space
    spoolFront: new THREE.Vector3(0, (-0.1 + 0.034) * s, 0.104 * s),
    lineMat,
  };
}
