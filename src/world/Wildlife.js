import * as THREE from 'three';
import { heightAt, COVE, REEF } from './terrain.js';
import { PINE_ISLE, rng as pineRng } from './pineIsle.js';
import { keepClear } from './Island.js';
import { waveAt } from './Water.js';
import { FISH } from '../data/fish.js';

/**
 * Ambient wildlife (not catchable): fish schools in the shallows, bright reef
 * fish and a sea turtle over the reef, dolphins arcing far offshore, crabs on
 * the beach and ducks paddling in the cove, and lake fish around Pine Isle (coloured like its catchable species). Instanced and cheap.
 * createWildlife(scene) -> { update(dt, t, cameraPos) }
 */
function rng(seed) { return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646; }
const rand = rng(31337);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);

function colourGeo(geo, fn) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { fn(c, p.getX(i), p.getY(i), p.getZ(i)); col.set([c.r, c.g, c.b], i * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (g.attributes.uv) g.deleteAttribute('uv');
  return g;
}
function merge(list) {
  let n = 0; for (const g of list) n += g.attributes.position.count;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3);
  let o = 0;
  for (const g of list) {
    P.set(g.attributes.position.array, o * 3); N.set(g.attributes.normal.array, o * 3); C.set(g.attributes.color.array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  out.setAttribute('color', new THREE.BufferAttribute(C, 3));
  return out;
}

/** Small fish facing +z: belly light, back dark (instance colour tints it). */
function fishGeo(tall) {
  const body = new THREE.SphereGeometry(0.1, 8, 6).scale(0.45, tall, 1.6);
  const tail = new THREE.ConeGeometry(0.07 * tall * 1.4, 0.1, 4).rotateX(-Math.PI / 2).scale(0.3, 1.2, 1).translate(0, 0, -0.19);
  const shade = (c, x, y) => c.setScalar(y > 0 ? 0.75 : 1.15);
  return merge([colourGeo(body, shade), colourGeo(tail, (c) => c.setScalar(0.85))]);
}
const fishMat = () => {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.15 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = timeU.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float ph = float(gl_InstanceID) * 1.7;
        transformed.x += sin(uTime * 11.0 + ph + position.z * 12.0) * 0.06 * smoothstep(0.05, -0.25, position.z);`);
  };
  return m;
};
const timeU = { uTime: { value: 0 } };

class School {
  constructor(mesh, start, count, home, radius, colours, depthMin, rnd = rand) {
    Object.assign(this, { mesh, start, count, home, radius, depthMin, rnd });
    this.c = home.clone(); this.target = home.clone(); this.speed = 1; this.timer = 0;
    this.fish = Array.from({ length: count }, () => ({
      p: home.clone().add(new THREE.Vector3((this.rnd() - 0.5) * 2, 0, (this.rnd() - 0.5) * 2)),
      v: new THREE.Vector3(), off: new THREE.Vector3((this.rnd() - 0.5) * 2.2, (this.rnd() - 0.5) * 0.3, (this.rnd() - 0.5) * 2.2), ph: this.rnd() * 6.3,
    }));
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) mesh.setColorAt(start + i, c.set(colours[i % colours.length]).offsetHSL(0, 0, (this.rnd() - 0.5) * 0.08));
    // start each fish at its school instead of the world origin, until its first update
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) mesh.setMatrixAt(start + i, m.makeTranslation(this.fish[i].p.x, -1, this.fish[i].p.z));
    mesh.instanceMatrix.needsUpdate = true;
    this.pickTarget();
  }
  okWater(x, z) { return heightAt(x, z) < -this.depthMin; }
  pickTarget() {
    for (let k = 0; k < 20; k++) {
      const a = this.rnd() * 6.3, r = this.rnd() * this.radius, x = this.home.x + Math.cos(a) * r, z = this.home.z + Math.sin(a) * r;
      if (this.okWater(x, z)) { this.target.set(x, 0, z); return; }
    }
    this.target.copy(this.home);
  }
  update(dt, t) {
    this.timer -= dt;
    if (this.timer <= 0 || this.c.distanceTo(this.target) < 0.5) {
      this.pickTarget(); this.timer = 3 + this.rnd() * 6;
      this.speed = this.rnd() < 0.25 ? 3.2 : 0.9; // now and then the school darts away
    }
    this.speed = Math.max(0.9, this.speed - dt * 0.8);
    const d = _p.copy(this.target).sub(this.c); d.y = 0;
    const L = d.length();
    if (L > 0.01) this.c.addScaledVector(d, Math.min(1, (this.speed * dt) / L));
    for (let i = 0; i < this.count; i++) {
      const f = this.fish[i];
      const ox = f.off.x + Math.sin(t * 0.7 + f.ph) * 0.4, oz = f.off.z + Math.cos(t * 0.6 + f.ph) * 0.4;
      const dx = this.c.x + ox - f.p.x, dz = this.c.z + oz - f.p.z;
      f.v.x += (dx * 2.5 - f.v.x * 1.6) * dt; f.v.z += (dz * 2.5 - f.v.z * 1.6) * dt;
      const sp = Math.hypot(f.v.x, f.v.z), max = this.speed * 1.6 + 0.4;
      if (sp > max) { f.v.x *= max / sp; f.v.z *= max / sp; }
      const nx = f.p.x + f.v.x * dt, nz = f.p.z + f.v.z * dt;
      if (heightAt(nx, nz) < -0.4) { f.p.x = nx; f.p.z = nz; } else { f.v.multiplyScalar(-0.5); }
      const floor = heightAt(f.p.x, f.p.z);
      f.p.y = THREE.MathUtils.clamp(floor * 0.45 + f.off.y, floor + 0.12, -0.15);
      _e.set(0, Math.atan2(f.v.x, f.v.z), 0); _q.setFromEuler(_e);
      this.mesh.setMatrixAt(this.start + i, _m.compose(f.p, _q, _s));
    }
  }
}

function findWater(cx, cz, spread, hMin, hMax) {
  for (let k = 0; k < 400; k++) {
    const x = cx + (rand() - 0.5) * spread, z = cz + (rand() - 0.5) * spread, h = heightAt(x, z);
    if (h > hMin && h < hMax) return new THREE.Vector3(x, 0, z);
  }
  return null;
}

function makeTurtle() {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 });
  const shell = colourGeo(new THREE.SphereGeometry(0.42, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.45, 1.25), (c, x, y, z) =>
    c.set(Math.sin(x * 14) * Math.sin(z * 12) > 0.2 ? '#5f6b3a' : '#7d7a45'));
  const belly = colourGeo(new THREE.SphereGeometry(0.4, 10, 4, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(1, 0.15, 1.2), (c) => c.set('#d8cf9a'));
  const head = colourGeo(new THREE.SphereGeometry(0.12, 8, 6).scale(0.9, 0.8, 1.3).translate(0, 0.02, 0.6), (c) => c.set('#8a9a62'));
  const g = new THREE.Group();
  g.add(new THREE.Mesh(merge([shell, belly, head]), mat));
  const flip = colourGeo(new THREE.SphereGeometry(0.2, 6, 4).scale(1.6, 0.15, 0.6).translate(0.3, 0, 0), (c) => c.set('#8a9a62'));
  const fl = merge([flip]);
  const fL = new THREE.Mesh(fl, mat), fR = new THREE.Mesh(fl, mat);
  fL.position.set(0.3, 0, 0.3); fR.position.set(-0.3, 0, 0.3); fR.scale.x = -1;
  g.add(fL, fR);
  g.userData = { fL, fR };
  return g;
}

function makeDolphin() {
  const body = colourGeo(new THREE.SphereGeometry(0.35, 12, 8).scale(0.8, 0.8, 3.2), (c, x, y) => c.set(y > -0.05 ? '#6f8796' : '#dfe6ea'));
  const snout = colourGeo(new THREE.ConeGeometry(0.1, 0.4, 8).rotateX(Math.PI / 2).translate(0, -0.05, 1.2), (c) => c.set('#7c93a1'));
  const fin = colourGeo(new THREE.ConeGeometry(0.16, 0.45, 4).scale(0.25, 1, 1).rotateX(-0.5).translate(0, 0.38, -0.1), (c) => c.set('#5f7786'));
  const fluke = colourGeo(new THREE.ConeGeometry(0.35, 0.3, 3).scale(1, 0.12, 1).rotateX(Math.PI / 2).translate(0, 0, -1.2), (c) => c.set('#5f7786'));
  const m = new THREE.Mesh(merge([body, snout, fin, fluke]), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35 }));
  m.visible = false;
  return m;
}

function crabGeo() {
  const col = (c) => c.set('#e0603a');
  const parts = [colourGeo(new THREE.SphereGeometry(0.09, 8, 5).scale(1.3, 0.5, 1), col)];
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 3; k++) parts.push(colourGeo(new THREE.BoxGeometry(0.12, 0.015, 0.015).translate(sx * 0.14, -0.01, (k - 1) * 0.05).rotateZ(sx * -0.3), col));
    parts.push(colourGeo(new THREE.SphereGeometry(0.035, 6, 4).scale(1.3, 0.8, 1).translate(sx * 0.1, 0.01, 0.12), (c) => c.set('#c94a2a')));
    parts.push(colourGeo(new THREE.SphereGeometry(0.012, 4, 3).translate(sx * 0.03, 0.06, 0.07), (c) => c.set('#222222')));
  }
  return merge(parts);
}

function duckGeo() {
  const body = colourGeo(new THREE.SphereGeometry(0.16, 10, 7).scale(0.9, 0.7, 1.4), (c, x, y) => c.set(y > 0.03 ? '#a68a6a' : '#f2efe6'));
  const head = colourGeo(new THREE.SphereGeometry(0.08, 8, 6).translate(0, 0.17, 0.17), (c) => c.set('#2f6b4a'));
  const beak = colourGeo(new THREE.BoxGeometry(0.05, 0.02, 0.08).translate(0, 0.16, 0.27), (c) => c.set('#f2b53a'));
  const tail = colourGeo(new THREE.ConeGeometry(0.05, 0.12, 4).rotateX(-2.2).translate(0, 0.07, -0.24), (c) => c.set('#3a3a3a'));
  return merge([body, head, beak, tail]);
}

const _hd = new THREE.Vector2();

export function createWildlife(scene) {
  const group = new THREE.Group();
  group.name = 'wildlife';

  // ---- fish schools: shallows (silver/blue) and reef (bright)
  const shoreHomes = [], reefHomes = [];
  for (let k = 0; k < 40 && shoreHomes.length < 7; k++) {
    const a = rand() * 6.3, r = 34 + rand() * 18;
    const p = findWater(Math.cos(a) * r, Math.sin(a) * r, 6, -1.8, -0.8);
    if (p && shoreHomes.every((h) => h.distanceTo(p) > 15)) shoreHomes.push(p);
  }
  for (let k = 0; k < 5; k++) { const p = findWater(REEF.x, REEF.z, REEF.r * 1.4, -2.2, -0.8); if (p) reefHomes.push(p); }
  const SHORE_N = 14, REEF_N = 12;
  const shoreMesh = new THREE.InstancedMesh(fishGeo(0.55), fishMat(), Math.max(1, shoreHomes.length * SHORE_N));
  const reefMesh = new THREE.InstancedMesh(fishGeo(1.2), fishMat(), Math.max(1, reefHomes.length * REEF_N));
  const schools = [];
  shoreHomes.forEach((h, i) => schools.push(new School(shoreMesh, i * SHORE_N, SHORE_N, h, 7, ['#c9d6dc', '#a9bcc8', '#d8dccf'], 0.5)));
  const reefCols = [['#ffd23f', '#ffe066'], ['#3fa7ff', '#5fc1ff'], ['#ff8a3d', '#ffffff'], ['#b56cf0', '#ff7fb6'], ['#4fd1c5', '#ffd23f']];
  reefHomes.forEach((h, i) => schools.push(new School(reefMesh, i * REEF_N, REEF_N, h, 8, reefCols[i % 5], 0.6)));
  // lake fish around Pine Isle: their own random numbers, so everything at home stays as it was
  const pineRand = pineRng(5150), pineHomes = [];
  for (let k = 0; k < 400 && pineHomes.length < 6; k++) {
    const a = pineRand() * 6.3, r = 28 + pineRand() * 30, x = PINE_ISLE.x + Math.cos(a) * r, z = PINE_ISLE.z + Math.sin(a) * r, h = heightAt(x, z);
    const p = new THREE.Vector3(x, 0, z);
    if (h > -2.8 && h < -0.9 && pineHomes.every((q) => q.distanceTo(p) > 12)) pineHomes.push(p);
  }
  const PINE_N = 11;
  const pineMesh = new THREE.InstancedMesh(fishGeo(0.8), fishMat(), Math.max(1, pineHomes.length * PINE_N));
  // each school is one of the lake's shoaling species (data/fish.js), in that fish's own back and flank colours
  const pineCols = FISH.filter((f) => f.zones.includes('pine') && (f.rarity === 'common' || f.rarity === 'uncommon') && f.look?.colors)
    .map((f) => [f.look.colors.back, f.look.colors.side, f.look.colors.side]);
  if (!pineCols.length) pineCols.push(['#7d7c55', '#8f8a60', '#646b48']);
  pineHomes.forEach((h, i) => schools.push(new School(pineMesh, i * PINE_N, PINE_N, h, 9, pineCols[i % pineCols.length], 0.6, pineRand)));
  for (const m of [shoreMesh, reefMesh, pineMesh]) { m.frustumCulled = false; group.add(m); if (m.instanceColor) m.instanceColor.needsUpdate = true; }

  // ---- sea turtle gliding around the reef, surfacing now and then
  const turtle = makeTurtle(); group.add(turtle);

  // ---- dolphins far offshore (south-east sea, in view from the spawn beach)
  // Each dolphin leaps on its own random timing while the pod travels; between playful spells the
  // whole pod stays under for a long while, so a leap is a nice surprise rather than a loop.
  const dolphins = Array.from({ length: 3 }, (_, i) => ({
    m: makeDolphin(), lane: (i - 1) * 2.2,
    wait: 1 + rand() * 6,           // seconds until this dolphin's next leap (while the pod is playful)
    leap: null,                     // { t, dur, len, h, x0, z0, hx, hz } during a leap
  }));
  for (const d of dolphins) group.add(d.m);
  let podA = rand() * 6.3;
  let podActive = 0, podRest = 25 + rand() * 20; // the first show comes a little while after you arrive

  // ---- crabs on the sand
  const crabs = [];
  for (let k = 0; k < 600 && crabs.length < 12; k++) {
    const x = (rand() - 0.5) * 110, z = (rand() - 0.5) * 110, h = heightAt(x, z);
    if (h > 0.15 && h < 1.0 && !keepClear(x, z)) crabs.push({ x, z, dir: rand() * 6.3, walk: 0, wait: rand() * 3 });
  }
  const crabMesh = new THREE.InstancedMesh(crabGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }), Math.max(1, crabs.length));
  crabMesh.count = crabs.length; crabMesh.frustumCulled = false; group.add(crabMesh);

  // ---- ducks paddling in the cove
  const ducks = Array.from({ length: 5 }, (_, i) => ({ x: COVE.x - 2 + (rand() - 0.5) * 6, z: COVE.z + (rand() - 0.5) * 6, dir: rand() * 6.3, tip: 0, ph: i * 1.3 }));
  const duckMesh = new THREE.InstancedMesh(duckGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), ducks.length);
  duckMesh.frustumCulled = false; group.add(duckMesh);

  const near = (cam, x, z, r) => !cam || (cam.x - x) ** 2 + (cam.z - z) ** 2 < r * r;
  scene.add(group);

  const api = {
    group,
    /** onSplash(kind 'leap' | 'splash', x, z, size): Game sets this to play a sound. */
    onSplash: null,
    update(dt, t, cameraPos) {
      dt = Math.min(dt, 0.1);
      timeU.uTime.value = t;
      for (const s of schools) {
        if (!near(cameraPos, s.c.x, s.c.z, 70)) continue;
        s.update(dt, t);
        s.mesh.instanceMatrix.needsUpdate = true;
      }

      if (near(cameraPos, REEF.x, REEF.z, 90)) {
        const a = t * 0.06, r = REEF.r * 0.75 + Math.sin(t * 0.13) * 3;
        const x = REEF.x + Math.cos(a) * r, z = REEF.z + Math.sin(a) * r * 0.8;
        const floor = heightAt(x, z), surf = Math.max(0, Math.sin(t * 0.05)) ** 20; // rare trips up for air
        turtle.position.set(x, THREE.MathUtils.lerp(Math.min(floor + 0.55, -0.45), -0.12, surf), z);
        turtle.rotation.y = Math.atan2(-Math.sin(a), Math.cos(a) * 0.8) ;
        const f = Math.sin(t * 1.6) * 0.5;
        turtle.userData.fL.rotation.z = f; turtle.userData.fR.rotation.z = -f;
      }

      // dolphins: the pod cruises offshore; now and then it gets playful and each dolphin leaps on its
      // own random timing (varied height and length), then the pod goes quiet for a long spell
      podA += dt * 0.035;
      const pcx = 25 + Math.cos(podA) * 70, pcz = 95 + Math.sin(podA) * 25;
      const hd = _hd.set(-Math.sin(podA) * 70, Math.cos(podA) * 25).normalize();
      if (podRest > 0) {
        podRest -= dt;
        if (podRest <= 0) { podActive = 12 + rand() * 14; for (const d of dolphins) d.wait = 0.5 + rand() * 5; }
      } else {
        podActive -= dt;
        if (podActive <= 0) podRest = 45 + rand() * 60;
      }
      for (const d of dolphins) {
        if (!d.leap) {
          d.m.visible = false;
          if (podActive > 0 && podRest <= 0) {
            d.wait -= dt;
            if (d.wait <= 0) {
              const lane = d.lane + (rand() - 0.5) * 1.5;
              d.leap = {
                t: 0, dur: 1.1 + rand() * 0.45, len: 3.5 + rand() * 2.2, h: 1.1 + rand() * 0.8,
                x0: pcx - hd.y * lane, z0: pcz + hd.x * lane, hx: hd.x, hz: hd.y,
              };
              d.wait = 3 + rand() * 7;   // time under water before this one leaps again
            }
          }
          continue;
        }
        const L = d.leap;
        L.t += dt;
        const u = L.t / L.dur;
        if (u >= 1) { d.leap = null; d.m.visible = false; continue; }
        const along = (u - 0.5) * L.len;
        // sounds where it breaks the surface on the way out, and where it crashes back in
        const above = -0.7 + Math.sin(Math.PI * u) * L.h > 0;
        if (above !== !!L.above) {
          L.above = above;
          api.onSplash?.(above ? 'leap' : 'splash', L.x0 + L.hx * along, L.z0 + L.hz * along, 1.6);
        }
        d.m.visible = true;
        d.m.position.set(L.x0 + L.hx * along, -0.7 + Math.sin(Math.PI * u) * L.h, L.z0 + L.hz * along);
        d.m.rotation.set(0, 0, 0);
        d.m.rotation.y = Math.atan2(L.hx, L.hz);
        d.m.rotateX(-Math.atan(Math.cos(Math.PI * u) * Math.PI * L.h / L.len)); // nose follows the arc
      }

      for (let i = 0; i < crabs.length; i++) {
        const c = crabs[i];
        if (!near(cameraPos, c.x, c.z, 50)) continue;
        if (c.wait > 0) { c.wait -= dt; if (c.wait <= 0) c.walk = 0.5 + rand() * 1.5; }
        else {
          c.walk -= dt;
          const sx = Math.cos(c.dir) * 0.7 * dt, sz = -Math.sin(c.dir) * 0.7 * dt; // sideways along local x
          const h = heightAt(c.x + sx, c.z + sz);
          if (h > 0.12 && h < 1.1 && !keepClear(c.x + sx, c.z + sz)) { c.x += sx; c.z += sz; } else c.dir += Math.PI;
          if (c.walk <= 0) { c.wait = 1 + rand() * 4; if (rand() < 0.4) c.dir += (rand() - 0.5) * 2; }
        }
        _e.set(0, c.dir, c.wait > 0 ? 0 : Math.sin(t * 30 + i) * 0.08); _q.setFromEuler(_e);
        _p.set(c.x, heightAt(c.x, c.z) + 0.04, c.z);
        crabMesh.setMatrixAt(i, _m.compose(_p, _q, _s));
      }
      crabMesh.instanceMatrix.needsUpdate = true;

      if (near(cameraPos, COVE.x, COVE.z, 80)) {
        for (let i = 0; i < ducks.length; i++) {
          const d = ducks[i];
          d.dir += Math.sin(t * 0.3 + d.ph) * 0.25 * dt;
          const nx = d.x + Math.sin(d.dir) * 0.25 * dt, nz = d.z + Math.cos(d.dir) * 0.25 * dt;
          if (heightAt(nx, nz) < -0.6 && Math.hypot(nx - COVE.x, nz - COVE.z) < COVE.r * 0.8) { d.x = nx; d.z = nz; } else d.dir += 1.5 * dt * 3;
          if (d.tip <= 0 && rand() < dt * 0.05) d.tip = 2;
          d.tip = Math.max(0, d.tip - dt);
          const tipA = d.tip > 0 ? Math.sin((d.tip / 2) * Math.PI) * 1.2 : 0; // dabbling: tail up
          _e.set(tipA + Math.sin(t * 1.3 + d.ph) * 0.04, d.dir, Math.sin(t + d.ph) * 0.05); _q.setFromEuler(_e);
          _p.set(d.x, waveAt(d.x, d.z, t) + 0.02, d.z);
          duckMesh.setMatrixAt(i, _m.compose(_p, _q, _s));
        }
        duckMesh.instanceMatrix.needsUpdate = true;
      }
    },
  };
  return api;
}
