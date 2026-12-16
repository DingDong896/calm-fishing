import * as THREE from 'three';
import { loadGLTF } from '../core/loadModel.js';

/**
 * The angler: a small, friendly stylised figure (straw hat, island shirt, shorts)
 * with jointed legs and arms.
 *  - Legs swing in a walk cycle, or fold forward when seated (in the boat).
 *  - Arms use two-bone IK so the hands really hold the rod: the right hand grips
 *    the reel seat, the left hand holds the rear grip or turns the reel handle.
 * Model space: feet at y = 0, facing +z.
 */

const SKIN = '#f1c7a1', SHORTS = '#3c5a73', SHOE = '#6b4a34', HAIR = '#4a3324';

function shirtTexture() {
  // an original tropical-leaf print on a warm coral base
  const S = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#e46f55'; g.fillRect(0, 0, S, S);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 26; k++) {
    const x = rnd() * S, y = rnd() * S, r = 10 + rnd() * 16, a = rnd() * Math.PI;
    g.save(); g.translate(x, y); g.rotate(a);
    g.fillStyle = rnd() < 0.5 ? '#2f8f6a' : '#3aa37a';
    g.beginPath(); g.ellipse(0, 0, r, r * 0.38, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(-r, 0); g.lineTo(r, 0); g.stroke();
    g.restore();
  }
  for (let k = 0; k < 14; k++) { // little cream flowers
    const x = rnd() * S, y = rnd() * S;
    g.fillStyle = '#fff2d8';
    for (let p = 0; p < 5; p++) {
      const a = (p / 5) * Math.PI * 2;
      g.beginPath(); g.arc(x + Math.cos(a) * 5, y + Math.sin(a) * 5, 3.6, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = '#f6c544'; g.beginPath(); g.arc(x, y, 2.6, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2);
  return t;
}

// ---------------------------------------------------------------- Blender-made parts
// public/models/angler_parts.glb (built by tools/blender/charlab.py): head, hair, ears, straw hat,
// shirt, shorts and shoes, each authored in its joint's local space. Without it we use primitives.
let CHAR = null;
export async function loadCharacterParts(url = `${import.meta.env?.BASE_URL ?? '/'}models/angler_parts.glb`) {
  try {
    const gltf = await loadGLTF(url);
    CHAR = {};
    gltf.scene.traverse((o) => { if (o.isMesh) CHAR[o.name] = o.geometry; });
  } catch (e) {
    console.warn('Angler parts not loaded, using built-in shapes', e);
  }
  return !!CHAR;
}

/** The hat's lining: the same straw, a shade darker (it's in the hat's shadow). */
function liningMesh(geo, straw) {
  const m = straw.clone(); m.color = new THREE.Color('#b8975a');
  return new THREE.Mesh(geo, m);
}

/** Sit each eyebrow right on the face: find the skull's surface in front of it and lie flush. */
function fitBrows(head, skull) {
  const ray = new THREE.Raycaster(), from = new THREE.Vector3(), back = new THREE.Vector3(0, 0, -1);
  head.updateMatrixWorld(true);
  for (const brow of head.children.filter((c) => c.userData.brow)) {
    from.set(brow.position.x, brow.position.y, 0.5);
    ray.set(skull.localToWorld(from.clone()), back.clone().transformDirection(skull.matrixWorld));
    const hit = ray.intersectObject(skull, false)[0];
    if (!hit) continue;
    const local = head.worldToLocal(hit.point.clone());
    const n = hit.face.normal.clone(); // skull geometry sits at the head's origin, unrotated
    brow.position.set(local.x, local.y, local.z).addScaledVector(n, 0.004);
    brow.lookAt(head.localToWorld(brow.position.clone().add(n)));
    brow.rotateZ(-brow.userData.brow * 0.12);
  }
}

/** Woven straw for the hat: an original basket-weave pattern. */
function strawTexture() {
  if (typeof document === 'undefined') return null;
  const S = 128, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#e8d08e'; g.fillRect(0, 0, S, S);
  const cell = 16;
  for (let y = 0; y < S; y += cell) for (let x = 0; x < S; x += cell) {
    const across = ((x + y) / cell) % 2 === 0;
    const grad = across ? g.createLinearGradient(x, y, x, y + cell) : g.createLinearGradient(x, y, x + cell, y);
    grad.addColorStop(0, '#d8bd74'); grad.addColorStop(0.5, '#f3e0a6'); grad.addColorStop(1, '#cdb067');
    g.fillStyle = grad; g.fillRect(x + 1, y + 1, cell - 2, cell - 2);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(28, 10); t.anisotropy = 8;
  return t;
}

const mat = (color, rough = 0.8, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });

export class Character {
  constructor() {
    this.root = new THREE.Group();
    const skin = mat(SKIN, 0.7);
    const shirt = new THREE.MeshStandardMaterial({ map: shirtTexture(), roughness: 0.85 });
    const shorts = mat(SHORTS, 0.9), shoe = mat(SHOE, 0.8), hair = mat(HAIR, 0.9);
    const straw = new THREE.MeshStandardMaterial({ color: '#e9d494', map: strawTexture(), roughness: 0.95 }), band = mat('#2f6d8c', 0.7);
    this.mats = { skin, shirt };

    // ---- hips & legs (two joints each)
    this.hips = new THREE.Group(); this.hips.position.y = 0.86; this.root.add(this.hips);
    const pelvis = CHAR ? new THREE.Mesh(CHAR.shorts_pelvis, shorts) : new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.19, 0.2, 14), shorts);
    if (!CHAR) pelvis.position.y = 0.02;
    this.hips.add(pelvis);
    this.legs = [-1, 1].map((side) => {
      const hip = new THREE.Group(); hip.position.set(side * 0.1, -0.04, 0);
      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.092, 0.3, 14), shorts); thigh.position.y = -0.15;
      const hem = new THREE.Mesh(new THREE.TorusGeometry(0.093, 0.012, 6, 16).rotateX(Math.PI / 2), shorts); hem.position.y = -0.3;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.064, 0.14, 12), skin); leg.position.y = -0.36;
      const knee = new THREE.Group(); knee.position.y = -0.41;
      const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.066, 12, 10), skin);
      const calf = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.048, 0.36, 12), skin); calf.position.y = -0.18;
      const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 12), mat('#f4efe4', 0.9)); sock.position.y = -0.36;
      const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.12, 4, 10).rotateX(Math.PI / 2), shoe);
      foot.scale.set(1.05, 0.75, 1); foot.position.set(0, -0.405, 0.045);
      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.02, 0.23), mat('#3a2a1e', 0.9)); sole.position.set(0, -0.44, 0.045);
      if (CHAR) {
        const bShorts = new THREE.Mesh(CHAR.shorts_thigh, shorts);
        const bShoe = new THREE.Mesh(CHAR.shoe, shoe), bSole = new THREE.Mesh(CHAR.shoe_sole, mat('#f1ece0', 0.8));
        knee.add(kneeCap, calf, sock, bShoe, bSole); hip.add(bShorts, leg, knee);
      } else {
        knee.add(kneeCap, calf, sock, foot, sole); hip.add(thigh, hem, leg, knee);
      }
      this.hips.add(hip);
      return { hip, knee };
    });

    // ---- torso, neck, head
    this.torso = new THREE.Group(); this.torso.position.y = 0.92; this.root.add(this.torso);
    const chest = CHAR ? new THREE.Mesh(CHAR.shirt_torso, shirt) : new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.3, 6, 14), shirt);
    if (!CHAR) { chest.scale.set(1.12, 1, 0.82); chest.position.y = 0.26; }
    const collarL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.02, 0.1), shirt); collarL.position.set(-0.06, 0.55, 0.1); collarL.rotation.set(0.6, 0, 0.5);
    const collarR = collarL.clone(); collarR.position.x = 0.06; collarR.rotation.z = -0.5;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.1, 10), skin); neck.position.y = 0.6;
    const hemShirt = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.225, 0.08, 18), shirt); hemShirt.scale.z = 0.85; hemShirt.position.y = 0.06;
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.205, 0.04, 18), mat('#5a3a24', 0.6)); belt.scale.z = 0.85; belt.position.y = 0.005;
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.035, 0.012), mat('#d9b45a', 0.3, { metalness: 0.8 })); buckle.position.set(0, 0.005, 0.18);
    const btnMat = mat('#fff7e6', 0.4);
    for (let k = 0; k < 3; k++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.011, 6, 5), btnMat); b.position.set(0, 0.42 - k * 0.12, 0.165 + (k === 0 ? 0.004 : 0)); this.torso.add(b); }
    this.torso.add(chest, collarL, collarR, neck, belt, buckle);
    if (!CHAR) this.torso.add(hemShirt); // the Blender shirt has its own flared hem
    for (const sx of [-1, 1]) { // rounded sleeve caps hide where the arms join
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 10), shirt); cap.position.set(sx * 0.225, 0.465, 0); cap.scale.set(1, 0.9, 0.95);
      this.torso.add(cap);
    }

    this.head = new THREE.Group(); this.head.position.y = 0.76; this.torso.add(this.head);
    const skull = CHAR ? new THREE.Mesh(CHAR.head_skin, skin) : new THREE.Mesh(new THREE.SphereGeometry(0.165, 20, 16), skin);
    if (!CHAR) skull.scale.set(1, 1.05, 1);
    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.172, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair);
    hairCap.rotation.x = -0.35; hairCap.position.set(0, 0.012, -0.012);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), skin); nose.position.set(0, -0.01, 0.16);
    const eyeMat = mat('#2a1f18', 0.3);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), eyeMat); eye.position.set(s * 0.06, 0.03, 0.145);
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), skin); ear.position.set(s * 0.16, 0, 0); ear.scale.set(0.6, 1, 0.8);
      const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), mat('#f0a08a', 0.8)); cheek.position.set(s * 0.09, -0.035, 0.13); cheek.scale.z = 0.4;
      this.head.add(eye, cheek);
      if (!CHAR) this.head.add(ear);
    }
    const browMat = mat(HAIR, 0.9);
    for (const s2 of [-1, 1]) {
      const brow = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.01, 0.012), browMat); brow.userData.brow = s2; brow.position.set(s2 * 0.062, 0.07, CHAR ? 0.162 : 0.15); brow.rotation.z = -s2 * 0.12;
      const side = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), hair); side.scale.set(0.5, 1, 0.9); side.position.set(s2 * 0.15, 0.02, -0.03);
      this.head.add(brow);
      if (!CHAR) this.head.add(side);
    }
    if (!CHAR) { const back = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10), hair); back.scale.set(1.05, 0.8, 0.7); back.position.set(0, 0.0, -0.09); this.head.add(back); }
    const smile = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.007, 6, 12, Math.PI), mat('#8a4a3a', 0.6));
    smile.position.set(0, -0.065, 0.148); smile.rotation.z = Math.PI;
    // straw hat: wide brim, rounded crown, ribbon band
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.36, 0.025, 28), straw); brim.position.y = 0.11;
    const crown = new THREE.Mesh(new THREE.SphereGeometry(0.17, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), straw);
    crown.scale.set(1, 0.85, 1); crown.position.y = 0.11;
    const ribbon = new THREE.Mesh(new THREE.CylinderGeometry(0.172, 0.172, 0.04, 22), band); ribbon.position.y = 0.14;
    this.hat = new THREE.Group(); this.hat.rotation.x = -0.08;
    if (CHAR) {
      this.hat.add(new THREE.Mesh(CHAR.hat_straw, straw), new THREE.Mesh(CHAR.hat_band, band));
      // the inside of the crown and a sweatband, so the hat looks solid from below
      if (CHAR.hat_lining) this.hat.add(liningMesh(CHAR.hat_lining, straw));
      this.hat.position.y = -0.012; // sits snugly on the hair
      this.head.add(skull, new THREE.Mesh(CHAR.head_hair, hair), new THREE.Mesh(CHAR.head_ears, skin), smile, this.hat);
      fitBrows(this.head, skull);
    } else {
      this.hat.add(brim, crown, ribbon);
      this.head.add(skull, hairCap, nose, smile, this.hat);
    }

    // ---- arms (placed every frame by IK; meshes live in root space)
    const limb = (r0, r1, m) => { const g = new THREE.CylinderGeometry(r1, r0, 1, 10); g.translate(0, 0.5, 0); return new THREE.Mesh(g, m); };
    this.arms = [-1, 1].map((side) => {
      const upper = limb(0.06, 0.055, shirt);     // short sleeve over the upper arm
      const lower = limb(0.048, 0.042, skin);
      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), skin);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.047, 12, 10), skin); hand.scale.set(0.9, 1.05, 1.1);
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.03, 3, 6), skin); thumb.position.set(-side * 0.032, 0.01, 0.025); thumb.rotation.set(0.6, 0, side * 0.5);
      hand.add(thumb);
      this.root.add(upper, lower, elbow, hand);
      return { side, upper, lower, elbow, hand, a: 0.27, b: 0.27 };
    });

    this.headParts = [this.head, chest, collarL, collarR, neck];
    this.walkPhase = 0;
    this.walkAmt = 0;
    this.seated = false;
    this._v = new THREE.Vector3();
  }

  /** Visible in third person only (arms and rod stay for first person). */
  setBodyVisible(v) { for (const p of this.headParts) p.visible = v; this.hips.visible = v; }

  /** speed: ground speed in m/s (0 = standing). */
  animate(dt, speed) {
    const moving = speed > 0.2 && !this.seated;
    this.walkAmt += ((moving ? Math.min(speed / 4, 1.3) : 0) - this.walkAmt) * Math.min(1, dt * 8);
    if (moving) this.walkPhase += dt * (4.5 + speed * 0.9);
    const ph = this.walkPhase, amt = this.walkAmt;

    if (this.seated) {
      for (const L of this.legs) { L.hip.rotation.x = -1.45; L.knee.rotation.x = 1.5; }
      this.torso.position.y = 0.92; this.torso.rotation.x = 0.05;
    } else {
      this.legs.forEach((L, i) => {
        const p = ph + i * Math.PI;
        L.hip.rotation.x = Math.sin(p) * 0.6 * amt;
        L.knee.rotation.x = Math.max(0, Math.sin(p + 1.4)) * 0.9 * amt;
      });
      const breathe = Math.sin(performance.now() / 900) * 0.006;
      this.torso.position.y = 0.92 + Math.abs(Math.sin(ph)) * 0.035 * amt + breathe;
      this.torso.rotation.x = 0.06 * amt;
      this.hips.position.y = 0.86 + Math.abs(Math.sin(ph)) * 0.03 * amt;
    }
    this.head.rotation.z = Math.sin(ph * 0.5) * 0.03 * amt;
  }

  /**
   * Put the hands on world points (in root space). targets: { right, left } as Vector3 in root space.
   * Elbows bend outward and down, like a person holding a rod.
   */
  reach(targets) {
    for (const arm of this.arms) {
      let t = arm.side > 0 ? targets.right : targets.left;
      if (!t) t = this._restingHand(arm);   // no rod to hold: hang relaxed and swing with the walk
      const shoulder = this._v.set(arm.side * 0.24, this.torso.position.y + 0.46, 0.0);
      solveArm(arm, shoulder.clone(), t);
    }
  }

  /** Where a free hand rests: at the hip, slightly forward, swinging opposite the legs when walking. */
  _restingHand(arm) {
    const amt = this.walkAmt, ph = this.walkPhase + (arm.side > 0 ? Math.PI : 0);
    const swing = this.seated ? 0 : Math.sin(ph) * 0.2 * amt;
    const y = this.seated ? this.torso.position.y + 0.08 : this.torso.position.y + 0.02;
    const z = this.seated ? 0.28 : 0.05 + swing;
    return new THREE.Vector3(arm.side * (this.seated ? 0.2 : 0.29), y, z);
  }
}

const _d = new THREE.Vector3(), _pole = new THREE.Vector3(), _perp = new THREE.Vector3(), _e = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

/** Two-bone IK: place upper arm, elbow, forearm and hand so the hand reaches `target`. */
function solveArm(arm, shoulder, target) {
  const { a, b } = arm;
  _d.copy(target).sub(shoulder);
  let dist = _d.length();
  dist = Math.min(Math.max(dist, Math.abs(a - b) + 0.01), a + b - 0.001);
  _d.normalize();
  // elbow hint: out to the side, down and back (behind the hand, like a real elbow)
  _pole.set(arm.side * 0.8, -0.6, -1.2);
  _perp.copy(_pole).addScaledVector(_d, -_pole.dot(_d)).normalize();
  const cosA = (a * a + dist * dist - b * b) / (2 * a * dist);
  const angA = Math.acos(Math.min(1, Math.max(-1, cosA)));
  _e.copy(shoulder).addScaledVector(_d, Math.cos(angA) * a).addScaledVector(_perp, Math.sin(angA) * a);
  const hand = shoulder.clone().addScaledVector(_d, dist);
  setSegment(arm.upper, shoulder, _e);
  setSegment(arm.lower, _e, hand);
  arm.elbow.position.copy(_e);
  arm.hand.position.copy(hand);
}

function setSegment(mesh, from, to) {
  const dir = to.clone().sub(from);
  const len = dir.length();
  mesh.position.copy(from);
  mesh.quaternion.setFromUnitVectors(_up, dir.normalize());
  mesh.scale.set(1, len, 1);
}
