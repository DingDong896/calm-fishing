import * as THREE from 'three';
import { heightAt, VILLAGE, COVE, REEF } from './terrain.js';
import { pathDist } from './Island.js';
import { PLOTS } from './Village.js';
import { HOUSE } from './houseSpot.js';

/**
 * The island's living details, all procedural:
 *  - grass tufts that sway in the wind (instanced, ~18k)
 *  - wildflowers in the meadows
 *  - soft clouds drifting across the sky
 *  - seagulls circling the coast, butterflies around the village
 * createNature(scene) -> { update(dt, t) }
 */
let seed = 4242;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const windUniforms = { uTime: { value: 0 } };

function okForPlants(x, z, h) {
  if (h < 1.75 || h > 7) return false;                       // grass only above the sand
  if (pathDist(x, z) < 1.5) return false;                     // keep the path clear
  for (const p of PLOTS) if (Math.abs(x - p.x) < 1.5 && Math.abs(z - p.z) < 1.5) return false;
  if (Math.hypot(x - (VILLAGE.x + 4.2), z - (VILLAGE.z + 4.2)) < 2.6) return false; // market
  if (Math.hypot(x - (VILLAGE.x - 4.6), z - (VILLAGE.z + 3.6)) < 2.4) return false; // kitchen
  if (Math.abs(x - HOUSE.x) < HOUSE.w / 2 + 0.6 && Math.abs(z - HOUSE.z) < HOUSE.d / 2 + 0.6) return false; // cottage
  return true;
}

function makeGrass() {
  // one tuft = 5 tapered blades; colour runs from dark at the root to light at the tip
  const blades = 5, pos = [], col = [], dark = new THREE.Color('#4f8a3a'), light = new THREE.Color('#a9d36a');
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + rand(), h = 0.2 + rand() * 0.16, w = 0.03;
    const lean = 0.08 + rand() * 0.1, ca = Math.cos(a), sa = Math.sin(a);
    const ox = Math.cos(a + 1.3) * 0.05, oz = Math.sin(a + 1.3) * 0.05;
    const p0 = [ox - sa * w, 0, oz + ca * w], p1 = [ox + sa * w, 0, oz - ca * w], p2 = [ox + ca * lean, h, oz + sa * lean];
    pos.push(...p0, ...p1, ...p2);
    col.push(dark.r, dark.g, dark.b, dark.r, dark.g, dark.b, light.r, light.g, light.b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  // point normals up so blades are lit like the ground rather than like thin cards
  const n = geo.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float bend = position.y * 3.0;
        vec3 ip = vec3(instanceMatrix[3]);
        float gust = sin(uTime * 0.6 + ip.x * 0.05) * 0.5 + 0.5;
        transformed.x += sin(uTime * 1.7 + ip.x * 0.35 + ip.z * 0.27) * 0.06 * bend * bend * (0.6 + gust);
        transformed.z += cos(uTime * 1.3 + ip.x * 0.21 - ip.z * 0.3) * 0.04 * bend * bend * (0.6 + gust);`);
  };

  const COUNT = 18000;
  const mesh = new THREE.InstancedMesh(geo, mat, COUNT);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
  let n2 = 0;
  for (let tries = 0; n2 < COUNT && tries < COUNT * 8; tries++) {
    const x = (rand() - 0.5) * 130, z = (rand() - 0.5) * 130, h = heightAt(x, z);
    if (!okForPlants(x, z, h)) continue;
    p.set(x, h - 0.02, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * Math.PI * 2);
    // a mown lawn around the village and cottage, longer meadow grass elsewhere
    const lawn = Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < VILLAGE.r || (Math.abs(x - HOUSE.x) < HOUSE.w / 2 + 4 && Math.abs(z - HOUSE.z) < HOUSE.d / 2 + 4);
    const k = (lawn ? 0.65 : 0.85) + rand() * 0.45; s.set(k, k * (lawn ? 0.6 : 0.8 + rand() * 0.5), k);
    m.compose(p, q, s); mesh.setMatrixAt(n2, m);
    mesh.setColorAt(n2, c.setHSL(0.25 + (rand() - 0.5) * 0.05, 0.45 + rand() * 0.15, 0.85 + rand() * 0.15));
    n2++;
  }
  mesh.count = n2;
  mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false;
  return mesh;
}

function makeFlowers() {
  const group = new THREE.Group();
  const palette = ['#fff4f0', '#ffd34a', '#ff8fb0', '#b48cff', '#ff7a5c', '#8fd3ff'].map((h) => new THREE.Color(h));
  const COUNT = 1600;
  const headGeo = new THREE.CircleGeometry(0.07, 6).rotateX(-Math.PI / 2);
  const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ roughness: 0.7, side: THREE.DoubleSide }), COUNT);
  const centres = new THREE.InstancedMesh(new THREE.SphereGeometry(0.025, 6, 4), new THREE.MeshStandardMaterial({ color: '#f2b53a', roughness: 0.6 }), COUNT);
  const stems = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.006, 0.008, 1, 4).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: '#4f8a3a' }), COUNT);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  let n = 0;
  // flowers grow in drifts: pick a drift centre, scatter a handful around it
  while (n < COUNT) {
    const cx = (rand() - 0.5) * 110, cz = (rand() - 0.5) * 110;
    const colour = palette[Math.floor(rand() * palette.length)];
    for (let k = 0; k < 24 && n < COUNT; k++) {
      const x = cx + (rand() - 0.5) * 5, z = cz + (rand() - 0.5) * 5, h = heightAt(x, z);
      if (!okForPlants(x, z, h)) continue;
      const stemH = 0.18 + rand() * 0.2;
      e.set((rand() - 0.5) * 0.3, rand() * 6.3, (rand() - 0.5) * 0.3); q.setFromEuler(e);
      m.compose(new THREE.Vector3(x, h + stemH, z), q, new THREE.Vector3(1, 1, 1)); heads.setMatrixAt(n, m);
      heads.setColorAt(n, colour);
      m.compose(new THREE.Vector3(x, h + stemH + 0.01, z), q, new THREE.Vector3(1, 1, 1)); centres.setMatrixAt(n, m);
      m.compose(new THREE.Vector3(x, h - 0.02, z), new THREE.Quaternion(), new THREE.Vector3(1, stemH, 1)); stems.setMatrixAt(n, m);
      n++;
    }
  }
  for (const im of [heads, centres, stems]) { im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; }
  heads.instanceColor.needsUpdate = true;
  group.add(heads, centres, stems);
  return group;
}

function cloudTexture() {
  const S = 256, cv = document.createElement('canvas'); cv.width = S; cv.height = S / 2;
  const g = cv.getContext('2d');
  for (let k = 0; k < 14; k++) {
    const x = 40 + rand() * (S - 80), y = 40 + rand() * 40, r = 22 + rand() * 30;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)'); grad.addColorStop(0.6, 'rgba(255,255,255,0.6)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, S, S / 2);
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeClouds() {
  const group = new THREE.Group();
  const textures = [cloudTexture(), cloudTexture(), cloudTexture()];
  const clouds = [];
  for (let i = 0; i < 22; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: textures[i % 3], transparent: true, opacity: 0.9, fog: false, depthWrite: false }));
    s.material.color.setRGB(2.3, 2.25, 2.15); // unlit sprites: lift above 1 so they read white after exposure
    const w = 120 + rand() * 160;
    s.scale.set(w, w * 0.42, 1);
    const a = rand() * Math.PI * 2, r = 380 + rand() * 500;
    s.position.set(Math.cos(a) * r, 130 + rand() * 110, Math.sin(a) * r);
    s.userData.speed = 2 + rand() * 3;
    group.add(s); clouds.push(s);
  }
  group.userData.update = (dt) => {
    for (const c of clouds) {
      c.position.x += c.userData.speed * dt;
      if (c.position.x > 900) c.position.x = -900;
    }
  };
  return group;
}

function makeGull() {
  const g = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: '#f4f4f2', roughness: 0.7 });
  const grey = new THREE.MeshStandardMaterial({ color: '#9aa3a8', roughness: 0.7, side: THREE.DoubleSide });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), white); body.scale.set(0.7, 0.7, 1.8);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), white); head.position.set(0, 0.06, 0.28);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.1, 5), new THREE.MeshStandardMaterial({ color: '#f2b53a' }));
  beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.05, 0.4);
  const wingGeo = new THREE.BufferGeometry();
  wingGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.12, 0, 0, -0.12, 0.7, 0, -0.05, 0, 0, 0.12, 0.7, 0, -0.05, 0.9, 0, -0.18], 3));
  wingGeo.computeVertexNormals();
  const wl = new THREE.Group(), wr = new THREE.Group();
  const meshL = new THREE.Mesh(wingGeo, grey); meshL.scale.x = -1; wl.add(meshL);
  wr.add(new THREE.Mesh(wingGeo, grey));
  g.add(body, head, beak, wl, wr);
  g.userData = { wl, wr };
  return g;
}

function makeButterfly(colour) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: colour, roughness: 0.6, side: THREE.DoubleSide });
  const wingGeo = new THREE.CircleGeometry(0.07, 8, 0, Math.PI).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2);
  const wl = new THREE.Mesh(wingGeo, mat), wr = new THREE.Mesh(wingGeo, mat);
  wr.scale.x = -1;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 4).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#2a2a2a' }));
  g.add(wl, wr, body);
  g.userData = { wl, wr };
  return g;
}

export function createNature(scene) {
  const grass = makeGrass();
  const flowers = makeFlowers();
  const clouds = makeClouds();
  scene.add(grass, flowers, clouds);

  // seagulls wheel around a few spots along the coast and over the reef
  const gullSpots = [[10, 50, 14], [-45, 0, 16], [REEF.x, REEF.z, 15], [30, -40, 18], [COVE.x - 10, COVE.z, 13], [-10, 45, 17]];
  const gulls = gullSpots.map(([x, z, y], i) => {
    const g = makeGull(); scene.add(g);
    return { g, x, z, y, r: 10 + rand() * 12, a: rand() * 6.3, speed: (0.25 + rand() * 0.15) * (i % 2 ? 1 : -1), flap: rand() * 6 };
  });

  // butterflies drift around the village and meadows
  const bfColours = ['#ffb347', '#ffffff', '#8fd3ff', '#ff8fb0', '#ffd34a'];
  const butterflies = Array.from({ length: 14 }, (_, i) => {
    const b = makeButterfly(bfColours[i % bfColours.length]); scene.add(b);
    const home = new THREE.Vector3(VILLAGE.x + (rand() - 0.5) * 22, 0, VILLAGE.z + (rand() - 0.5) * 22);
    return { b, home, t: rand() * 100, s: 0.6 + rand() * 0.5 };
  });

  // grass and flowers under things you build are tucked away (and come back if you take it down)
  const plantMeshes = [grass, ...flowers.children];
  const full = new Map(plantMeshes.map((im) => [im, im.count])); // every planted instance
  const originals = new Map();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0), tmp = new THREE.Matrix4();
  function hideUnder(covered) {
    for (const im of plantMeshes) {
      let orig = originals.get(im);
      if (!orig) { orig = im.instanceMatrix.array.slice(); originals.set(im, orig); }
      for (let i = 0; i < full.get(im); i++) {
        const x = orig[i * 16 + 12], z = orig[i * 16 + 14];
        im.setMatrixAt(i, covered(x, z) ? zero : tmp.fromArray(orig, i * 16));
      }
      im.instanceMatrix.needsUpdate = true;
    }
  }

  /** Grass and flowers setting: show this fraction of them (they're scattered at random, so any share looks even). */
  function setDensity(f) {
    for (const im of plantMeshes) im.count = Math.max(1, Math.round(full.get(im) * Math.min(1, Math.max(0.05, f))));
  }

  return {
    hideUnder,
    setDensity,
    update(dt, t) {
      windUniforms.uTime.value = t;
      clouds.userData.update(dt);
      for (const G of gulls) {
        G.a += G.speed * dt;
        const x = G.x + Math.cos(G.a) * G.r, z = G.z + Math.sin(G.a) * G.r;
        G.g.position.set(x, G.y + Math.sin(t * 0.7 + G.a) * 1.2, z);
        G.g.rotation.set(0, -G.a + (G.speed > 0 ? 0 : Math.PI), Math.sign(G.speed) * 0.25);
        // flap a few beats, then glide
        const flapping = Math.sin(t * 0.5 + G.flap) > 0.2;
        const f = flapping ? Math.sin(t * 9 + G.flap) * 0.55 : 0.12;
        G.g.userData.wl.rotation.z = -f; G.g.userData.wr.rotation.z = f;
      }
      for (const B of butterflies) {
        B.t += dt * B.s;
        const x = B.home.x + Math.sin(B.t * 0.7) * 3 + Math.sin(B.t * 1.9) * 0.8;
        const z = B.home.z + Math.cos(B.t * 0.55) * 3 + Math.cos(B.t * 2.3) * 0.8;
        const y = heightAt(x, z) + 0.5 + Math.abs(Math.sin(B.t * 2.1)) * 0.6;
        const prev = B.b.position.clone();
        B.b.position.set(x, y, z);
        B.b.rotation.y = Math.atan2(x - prev.x, z - prev.z);
        const f = Math.sin(t * 22 + B.t) * 1.1;
        B.b.userData.wl.rotation.z = f; B.b.userData.wr.rotation.z = -f;
      }
    },
  };
}
