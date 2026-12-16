import * as THREE from 'three';
import { heightAt, VILLAGE, GARDEN_PLOTS, GARDEN_BED } from './terrain.js';
import { DOCK } from './Dock.js';
import { createFishModel } from '../fishing/fishModel.js';
import { fishById } from '../data/fish.js';
import { mergeStatic } from '../render/staticBatch.js';
import { surface, fitSurfaceUVs, bakeInto, crateParts, signBoard } from './surfaces.js';
import { Quality } from '../render/Quality.js';

/**
 * The village on the terrace above the dock: a market stall, an open-air kitchen,
 * six garden plots and a supply board at the foot of the dock.
 *
 * `stations` lists everything you can walk up to and press E at; ShoreMode reads
 * it. Each has { id, x, z, r, label(economy), screen, opts }. Crops on the plots
 * are redrawn from economy.farm.plotState() whenever they change.
 */

const V = VILLAGE;
export const PLOTS = GARDEN_PLOTS; // laid out in terrain.js, so walk.js can keep people out of the beds
const MARKET = { x: V.x + 4.2, z: V.z + 4.2, rot: 0 };
const KITCHEN = { x: V.x - 4.6, z: V.z + 3.6 };
const BOARD = { x: DOCK.x + 2.8, z: DOCK.z0 + 0.4 };
export const TACKLE = { x: V.x + 6.2, z: V.z - 3.2 };

const ground = (x, z) => heightAt(x, z);

// ------------------------------------------------------------------ materials
// made when the village is built (after the surface textures have loaded)
const M = {};
function makeMaterials() {
  Object.assign(M, {
    wood: surface('wood', '#a48b72'),
    woodDark: surface('wood', '#6e5947'),
    plank: surface('wood', '#bba487'),
    stone: surface('stone', '#bdb5a8'),
    soil: new THREE.MeshStandardMaterial({ color: '#4a3526', roughness: 1 }),
    soilDark: new THREE.MeshStandardMaterial({ color: '#3a291c', roughness: 1 }),
    metal: surface('metal', '#55595d', { rough: 0.45, metal: 0.6 }),
    steel: new THREE.MeshStandardMaterial({ color: '#9da3a6', roughness: 0.3, metalness: 0.9 }),
    ice: new THREE.MeshStandardMaterial({ color: '#d4e6ec', roughness: 0.15, metalness: 0.05 }),
    paper: surface('canvas', '#eee5cf'),
    leaf: new THREE.MeshStandardMaterial({ color: '#4f8a3a', roughness: 0.8, side: THREE.DoubleSide }),
    leafDark: new THREE.MeshStandardMaterial({ color: '#36662b', roughness: 0.8, side: THREE.DoubleSide }),
    frond: new THREE.MeshStandardMaterial({ color: '#6aa64a', roughness: 0.8 }),
    stem: new THREE.MeshStandardMaterial({ color: '#a4304a', roughness: 0.7 }),
    carrot: new THREE.MeshStandardMaterial({ color: '#e07a26', roughness: 0.6 }),
    beet: new THREE.MeshStandardMaterial({ color: '#6a1c40', roughness: 0.5 }),
    potatoFlower: new THREE.MeshStandardMaterial({ color: '#f1e7ff', roughness: 0.6 }),
    readyGlow: new THREE.MeshBasicMaterial({ color: '#ffe27a', transparent: true, opacity: 0.5, depthWrite: false }),
    rope: surface('rope', '#d6c39c'),
  });
}

/** A painted board on its post: the shop's name, readable from both sides. */
function sign(text, w = 1.6, h = 0.5, bg = '#2f5d4a') {
  return signBoard(text, w, h, bg, { edge: M.woodDark });
}

const box = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
const cyl = (rt, rb, h, mat, seg = 10) => new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);

// ------------------------------------------------------------------ build
export function createVillage() {
  makeMaterials();
  const group = new THREE.Group();
  const kitchen = buildKitchen();
  group.add(buildMarket(), kitchen, buildBoard(), buildLectern(), buildTackleShop());
  const fire = kitchen.userData.fire;

  const plots = PLOTS.map((p) => {
    const bed = buildBed();
    bed.position.set(p.x, ground(p.x, p.z), p.z);
    group.add(bed);
    return { bed, plants: bed.userData.plants, glow: bed.userData.glow, key: '' };
  });

  const smoke = buildSmoke();
  smoke.position.set(KITCHEN.x, ground(KITCHEN.x, KITCHEN.z) + 0.4, KITCHEN.z);
  group.add(smoke);

  const stations = [
    { id: 'market', x: MARKET.x, z: MARKET.z + 1.4, r: 2.6, screen: 'market', label: () => '[E] Market · sell fish and food' },
    { id: 'kitchen', x: KITCHEN.x, z: KITCHEN.z, r: 2.6, screen: 'kitchen', label: () => '[E] Cook' },
    { id: 'tackle', x: TACKLE.x, z: TACKLE.z + 1.5, r: 2.6, screen: 'tackle', opts: { tab: 'rods' }, label: () => '[E] Tackle Shop · rods, upgrades, reels and bait' },
    {
      id: 'supplies', x: BOARD.x, z: BOARD.z, r: 2.2, screen: 'supplies',
      label: (eco) => {
        const d = eco?.supplies?.delivery?.();
        if (d?.status === 'enRoute') return `[E] Supply board · ferry due in ${Math.ceil(d.etaMs / 1000)}s`;
        if (d?.status === 'arrived') return '[E] Supply board · your delivery is at the end of the dock';
        return '[E] Supply board · order seeds';
      },
    },
    ...PLOTS.map((p, i) => ({
      id: `plot${i}`, x: p.x, z: p.z, r: 1.7, screen: 'plant', opts: { plot: i },
      label: (eco) => {
        const s = eco?.farm?.plotState?.(i);
        if (!s || !s.cropId) return '[E] Plant seeds';
        if (s.ready) return `[E] Harvest the ${plural(s.cropId)}`;
        return `[E] ${cap(plural(s.cropId))} growing · ${Math.round(s.progress * 100)}%`;
      },
    })),
  ];

  // real wood, stone, canvas and paint at their true size, then join the hundreds of small parts
  // that share a material (the crops keep changing)
  fitSurfaceUVs(group, { skip: plots.map((p) => p.plants) });
  mergeStatic(group, { skip: plots.map((p) => p.plants) });
  // the crop materials are only used once something grows: hidden copies let the start-up shader
  // compile prepare them, instead of a stall the first time a bed shows its plants
  const warm = new THREE.Group(), tiny = new THREE.BoxGeometry(0.01, 0.01, 0.01);
  warm.visible = false;
  for (const k of ['leaf', 'leafDark', 'frond', 'stem', 'carrot', 'beet', 'potatoFlower']) {
    const m = new THREE.Mesh(tiny, M[k]);
    m.userData.noShadow = true;
    warm.add(m);
  }
  group.add(warm);

  let lastT = 0;
  return {
    group,
    stations,
    /** Redraw crops from the farm state (cheap: only rebuilds a plot when its crop/stage changes). */
    update(economy, t) {
      const farm = economy?.farm;
      plots.forEach((p, i) => {
        const s = farm?.plotState?.(i) || { cropId: null, stage: 0, ready: false };
        const key = `${s.cropId}:${s.stage}`;
        if (key !== p.key) { p.key = key; growPlants(p.plants, s.cropId, s.stage, i); }
        p.glow.visible = !!s.ready;
        if (s.ready) {
          p.glow.material.opacity = 0.3 + Math.sin(t * 3 + i) * 0.15;
          p.plants.position.y = Math.sin(t * 2 + i) * 0.015;
        }
      });
      smoke.userData.update(t - lastT);
      fire.update(t);
      lastT = t;
    },
  };
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const PLURALS = { potato: 'potatoes', carrot: 'carrots', beet: 'beets' };
const plural = (id) => PLURALS[id] || `${id}s`;

function buildMarket() {
  const g = new THREE.Group();
  // counter: a frame boarded up the front, with a thick plank top
  const counter = box(2.8, 0.88, 0.86, M.wood); counter.position.set(0, 0.44, -0.02);
  const top = box(3.0, 0.07, 1.05, M.plank); top.position.set(0, 0.92, 0);
  const lip = box(3.0, 0.05, 0.05, M.woodDark); lip.position.set(0, 0.86, 0.5);
  g.add(counter, top, lip);
  for (let k = 0; k < 13; k++) {
    const b = box(0.2, 0.84, 0.025, k % 4 === 1 ? M.woodDark : M.plank);
    b.position.set(-1.38 + 0.215 * k + 0.1, 0.43, 0.42 + (k % 3) * 0.002); b.rotation.z = ((k * 7) % 5 - 2) * 0.004; g.add(b);
  }
  // fish on ice in a steel tray
  const tray = box(1.3, 0.08, 0.7, M.steel); tray.position.set(-0.55, 1.0, 0);
  const ice = box(1.2, 0.05, 0.6, M.ice); ice.position.set(-0.55, 1.05, 0);
  g.add(tray, ice);
  // today's catch: real island fish (the same Blender models you reel in), laid on their sides
  const catchOfDay = [['mackerel', 0.36], ['gilt_bream', 0.3], ['freckled_cod', 0.4], ['sardine', 0.24], ['grey_mullet', 0.36]];
  catchOfDay.forEach(([id, len], k) => {
    const fish = fishById(id);
    let f;
    try { f = createFishModel(fish); } catch { return; }
    const holder = new THREE.Group();
    f.rotation.z = k % 2 ? Math.PI / 2 : -Math.PI / 2; // lying on one side or the other
    holder.add(f);
    holder.scale.setScalar(len);
    // two rows across the ice, lengthways so their whole side shows
    const back = k < 3, col = back ? k : k - 3;
    holder.position.set(back ? -0.92 + col * 0.38 : -0.72 + col * 0.38, 1.105, back ? -0.14 : 0.15);
    holder.rotation.y = Math.PI / 2 + (k % 2 ? 0.22 : -0.18);
    holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    g.add(holder);
  });
  // a scatter of ice chunks between the fish
  for (let k = 0; k < 14; k++) {
    const chunk = new THREE.Mesh(new THREE.IcosahedronGeometry(0.025 + (k % 3) * 0.008, 0), M.ice);
    chunk.position.set(-1.1 + ((k * 0.37) % 1.1), 1.085, -0.26 + ((k * 0.53) % 0.52));
    chunk.rotation.set(0.2 * (k % 2), k * 0.9, 0.15);
    g.add(chunk);
  }
  // a hanging scale and stacked crates
  const scalePost = cyl(0.015, 0.015, 0.55, M.steel, 6); scalePost.position.set(0.9, 1.6, 0.1);
  const dial = cyl(0.11, 0.11, 0.05, M.metal, 18); dial.rotation.x = Math.PI / 2; dial.position.set(0.9, 1.3, 0.1);
  const pan = cyl(0.2, 0.17, 0.04, M.steel, 18); pan.position.set(0.9, 1.06, 0.1);
  for (const a of [0, 2.1, 4.2]) {
    const ch = cyl(0.004, 0.004, 0.2, M.steel, 3); ch.position.set(0.9 + Math.cos(a) * 0.09, 1.16, 0.1 + Math.sin(a) * 0.09); ch.rotation.set(Math.sin(a) * 0.4, 0, -Math.cos(a) * 0.4); g.add(ch);
  }
  g.add(scalePost, dial, pan);
  const c1 = crateParts(0.6, 0.45, 0.5, M.plank, M.woodDark); c1.position.set(1.8, 0, 0.3); c1.rotation.y = 0.2; bakeInto(g, c1);
  const c2 = crateParts(0.5, 0.4, 0.5, M.wood, M.woodDark); c2.position.set(1.75, 0.45, 0.25); c2.rotation.y = -0.15; bakeInto(g, c2);
  // square timber posts, rails, and a striped canvas awning with a short valance
  for (const sx of [-1.45, 1.45]) for (const sz of [-0.5, 0.6]) {
    const h = sz < 0 ? 2.62 : 2.32;
    const post = box(0.1, h, 0.1, M.woodDark); post.position.set(sx, h / 2, sz); g.add(post);
  }
  for (const [sz, y] of [[-0.5, 2.55], [0.6, 2.25]]) { const rail = box(3.05, 0.09, 0.07, M.woodDark); rail.position.set(0, y, sz); g.add(rail); }
  const stripes = 8, canvasA = surface('canvas', '#ece5d3'), canvasB = surface('canvas', '#3b6f7a');
  for (let k = 0; k < stripes; k++) {
    const x = -1.6 + (k + 0.5) * (3.2 / stripes), m = k % 2 ? canvasA : canvasB;
    const st = box(3.2 / stripes, 0.012, 1.5, m);
    st.position.set(x, 2.45, 0.05); st.rotation.x = 0.2;
    const flap = box(3.2 / stripes, 0.2, 0.012, m); flap.position.set(x, 2.22, 0.79); flap.rotation.x = 0.05;
    g.add(st, flap);
  }
  const s = sign('MARKET', 1.6, 0.42); s.position.set(0, 2.85, 0.15); s.rotation.x = -0.1;
  g.add(s);
  g.position.set(MARKET.x, ground(MARKET.x, MARKET.z), MARKET.z);
  return g;
}

function buildKitchen() {
  const g = new THREE.Group();
  // stone fire ring with logs and embers
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    const st = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16 + (k % 3) * 0.02, 0), M.stone);
    st.position.set(Math.cos(a) * 0.55, 0.08, Math.sin(a) * 0.55); st.scale.set(1, 0.65, 0.85); st.rotation.set(k * 0.7, a, k * 0.3);
    g.add(st);
  }
  for (let k = 0; k < 3; k++) {
    const log = cyl(0.06, 0.07, 0.7, M.woodDark, 9); log.rotation.set(Math.PI / 2, 0, (k / 3) * Math.PI); log.position.y = 0.1; g.add(log);
  }
  const embers = new THREE.Mesh(new THREE.CircleGeometry(0.35, 16).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: '#3a2a20', emissive: '#ff5a1c', emissiveIntensity: 1.0, roughness: 0.9 }));
  embers.position.y = 0.06; g.add(embers);
  // flames: three crossed cards of moving fire, glowing (added light, so they never look like solid shapes)
  const flame = new THREE.Group();
  const flameMat = flameMaterial();
  for (let k = 0; k < 3; k++) {
    const card = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.64).translate(0, 0.32, 0), flameMat);
    card.rotation.y = 0.4 + k * Math.PI / 3; card.position.y = 0.04; card.userData.noShadow = true;
    card.onBeforeRender = () => { flameMat.uniforms.uSeed.value = k * 3.7; flameMat.uniformsNeedUpdate = true; }; // each card its own flames
    flame.add(card);
  }
  g.add(flame);
  // the fire lights its surroundings on High and Ultra (a point light costs every lit pixel something)
  const light = new THREE.PointLight('#ff9a4c', 0, 6.5, 1.7);
  light.position.set(0, 0.55, 0);
  g.add(light);
  Quality.on('effects', (v) => { light.visible = v === 'high' || v === 'ultra'; });
  // iron grill grate on legs, with a pot
  const grate = box(0.9, 0.02, 0.6, M.metal); grate.position.y = 0.55; g.add(grate);
  for (let k = 0; k < 9; k++) { const bar = box(0.012, 0.015, 0.6, M.metal); bar.position.set(-0.4 + k * 0.1, 0.57, 0); g.add(bar); }
  for (const sx of [-0.4, 0.4]) for (const sz of [-0.25, 0.25]) { const leg = cyl(0.015, 0.015, 0.55, M.metal, 6); leg.position.set(sx, 0.27, sz); g.add(leg); }
  const pot = cyl(0.18, 0.15, 0.22, M.metal, 18); pot.position.set(0.2, 0.69, 0); g.add(pot);
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.008, 6, 20, Math.PI), M.metal); handle.position.set(0.2, 0.8, 0); g.add(handle);
  // prep table and log seats
  const table = box(1.2, 0.06, 0.6, M.plank); table.position.set(-1.4, 0.8, -0.2);
  const tLeg = (x, z) => { const l = box(0.06, 0.8, 0.06, M.woodDark); l.position.set(x, 0.4, z); return l; };
  g.add(table, tLeg(-1.9, -0.4), tLeg(-0.9, -0.4), tLeg(-1.9, 0), tLeg(-0.9, 0));
  const rail = box(1.0, 0.05, 0.04, M.woodDark); rail.position.set(-1.4, 0.2, -0.2); g.add(rail);
  const board = box(0.4, 0.03, 0.28, M.plank); board.position.set(-1.3, 0.845, -0.2); g.add(board);
  for (const [x, z] of [[1.3, 0.6], [0.2, 1.3], [-0.9, 1.0]]) { const seat = cyl(0.22, 0.24, 0.4, M.wood, 14); seat.position.set(x, 0.2, z); g.add(seat); }
  const s = sign('KITCHEN', 1.0, 0.3); s.position.set(-1.4, 1.35, -0.45); g.add(s);
  const sPost = box(0.05, 0.55, 0.05, M.woodDark); sPost.position.set(-1.4, 1.05, -0.5); g.add(sPost);
  g.position.set(KITCHEN.x, ground(KITCHEN.x, KITCHEN.z), KITCHEN.z);
  g.userData.flame = flame;
  g.userData.fire = {
    update(t) {
      flameMat.uniforms.uTime.value = t % 1000;
      if (!light.visible) return;
      // a fire's light never holds still: a slow breath, quicker flicker, now and then a gutter
      const f = 0.78 + 0.12 * Math.sin(t * 2.3) + 0.07 * Math.sin(t * 7.9 + 1.3) + 0.05 * Math.sin(t * 17.3 + 0.4) - 0.08 * Math.max(0, Math.sin(t * 0.9) - 0.8) * 5;
      light.intensity = 4.2 * f;
      light.position.set(Math.sin(t * 3.1) * 0.05, 0.55 + 0.04 * Math.sin(t * 5.3), Math.cos(t * 2.7) * 0.05);
    },
  };
  return g;
}

/**
 * Moving fire on a card: turbulence rising through a flame shape that sways and breaks into tongues,
 * white-yellow at the root, orange, then red at the tips. Drawn added on (no depth), all in the shader.
 */
function flameMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uSeed: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uSeed;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      void main() {
        float t = uTime + uSeed, y = vUv.y, x = vUv.x - 0.5;
        // turbulence carried upward, faster higher up
        float n = noise(vec2(x * 3.2 + uSeed, y * 2.4 - t * 2.1)) * 0.65 + noise(vec2(x * 7.0 - uSeed, y * 5.5 - t * 3.6)) * 0.35;
        // the whole flame sways, its top most
        x += (n - 0.5) * 0.32 * y + sin(t * 2.7 + uSeed) * 0.035 * y;
        // a fat base narrowing to a point, broken into tongues by the turbulence
        float width = mix(0.46, 0.06, pow(y, 0.55)) * (0.7 + 0.6 * n);
        float shape = smoothstep(width, width * 0.15, abs(x)) * smoothstep(0.0, 0.08, y);
        float heat = shape * (1.1 - y) - (1.0 - n) * 0.5 * y;
        heat = clamp(heat * 1.25, 0.0, 1.0);
        if (heat <= 0.003) discard;
        vec3 col = mix(vec3(0.5, 0.06, 0.01), vec3(1.0, 0.38, 0.05), smoothstep(0.05, 0.5, heat));
        col = mix(col, vec3(1.0, 0.8, 0.45), smoothstep(0.7, 1.0, heat));
        // (the thin outer flame still shows against daylight: brightness rises quickly, colour slowly)
        gl_FragColor = vec4(col * smoothstep(0.0, 0.55, heat) * 1.25, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** A lectern with an open furniture catalogue beside the market. */
/** The tackle shop: a little blue weatherboard shop with a rod rack, a bait fridge and a big hanging fish. */
function buildTackleShop() {
  const g = new THREE.Group();
  const blue = surface('siding', '#5f8aa4');
  const trim = surface('wood', '#e9e5da', { rough: 0.55, normal: 0.4 });
  const white = surface('metal', '#e9e7e1', { rough: 0.4 });
  const felt = surface('canvas', '#45484a', { rough: 0.95 });
  // back wall and side walls (open front)
  const back = box(3.2, 2.3, 0.12, blue); back.position.set(0, 1.15, -0.85);
  const sideL = box(0.12, 2.3, 1.7, blue); sideL.position.set(-1.6, 1.15, 0);
  const sideR = sideL.clone(); sideR.position.x = 1.6;
  const floor = box(3.3, 0.1, 1.9, M.plank); floor.position.y = 0.05;
  g.add(back, sideL, sideR, floor);
  for (const sx of [-1.62, 1.62]) { const cb = box(0.16, 2.32, 0.08, trim); cb.position.set(sx, 1.16, 0.84); g.add(cb); }
  // counter across the front
  const counter = box(2.6, 0.95, 0.5, M.wood); counter.position.set(0, 0.48, 0.55);
  const top = box(2.8, 0.07, 0.62, M.plank); top.position.set(0, 0.98, 0.55);
  g.add(counter, top);
  // rod rack on the back wall: rods of every tier in their colours
  const rodCols = ['#c9a36a', '#2f8fa8', '#2b2f4a', '#1f6f8b', '#5b3fa0', '#d08a3a', '#4f8f5a'];
  const cork = surface('wood', '#c8a47a', { rough: 0.9 });
  rodCols.forEach((c, i) => {
    const r = cyl(0.012, 0.022, 2.0, new THREE.MeshStandardMaterial({ color: c, roughness: 0.3 }), 6);
    r.position.set(-1.25 + i * 0.32, 1.25, -0.74); r.rotation.z = 0.04 * (i % 2 ? 1 : -1);
    const grip = cyl(0.028, 0.028, 0.3, cork, 8); grip.position.set(r.position.x, 0.4, -0.74);
    g.add(r, grip);
  });
  const rail = box(2.6, 0.05, 0.08, M.woodDark); rail.position.set(0, 1.6, -0.72); g.add(rail);
  // bait fridge and a tub of floats on the counter
  const fridge = box(0.7, 0.9, 0.55, white); fridge.position.set(1.1, 0.45, -0.35);
  const fridgeTop = box(0.72, 0.05, 0.57, M.metal); fridgeTop.position.set(1.1, 0.92, -0.35);
  g.add(fridge, fridgeTop);
  const tub = cyl(0.16, 0.13, 0.16, M.metal, 14); tub.position.set(-0.8, 1.09, 0.55); g.add(tub);
  for (let k = 0; k < 6; k++) {
    const f = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), new THREE.MeshStandardMaterial({ color: k % 2 ? '#d8402c' : '#f2eee6', roughness: 0.35 }));
    f.position.set(-0.8 + Math.cos(k) * 0.08, 1.2, 0.55 + Math.sin(k) * 0.08); g.add(f);
  }
  // reel display
  for (let k = 0; k < 3; k++) {
    const reel = cyl(0.08, 0.08, 0.06, new THREE.MeshStandardMaterial({ color: ['#b8924a', '#2f8a7f', '#c8443a'][k], metalness: 0.6, roughness: 0.3 }), 16);
    reel.rotation.x = Math.PI / 2; reel.position.set(0.2 + k * 0.24, 1.1, 0.5); g.add(reel);
  }
  // felted roof on rafters, a striped awning and a painted fascia
  const roof = box(3.5, 0.06, 2.1, felt); roof.position.set(0, 2.36, 0); roof.rotation.x = 0.08; g.add(roof);
  for (let k = 0; k < 5; k++) { const rf = box(0.06, 0.1, 2.0, M.woodDark); rf.position.set(-1.5 + k * 0.75, 2.28, 0); rf.rotation.x = 0.08; g.add(rf); }
  const fascia = box(3.5, 0.16, 0.04, trim); fascia.position.set(0, 2.28, 1.06); g.add(fascia);
  const cA = surface('canvas', '#ece5d3'), cB = surface('canvas', '#3f6680');
  for (let k = 0; k < 8; k++) {
    const st = box(3.4 / 8, 0.012, 0.8, k % 2 ? cA : cB); st.position.set(-1.7 + (k + 0.5) * (3.4 / 8), 2.15, 1.25); st.rotation.x = 0.35; g.add(st);
  }
  // the big carved fish sign hanging out front
  const fishMat = surface('wood', '#d39a46', { rough: 0.6 });
  const fish = new THREE.Mesh(new THREE.SphereGeometry(0.3, 18, 12), fishMat);
  fish.scale.set(1.7, 0.75, 0.25); fish.position.set(1.95, 2.0, 1.0);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.32, 4), fishMat); tail.rotation.z = Math.PI / 2; tail.scale.z = 0.25; tail.position.set(2.55, 2.0, 1.0);
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), M.metal); eye.position.set(1.62, 2.06, 1.07);
  const chain = cyl(0.008, 0.008, 0.3, M.steel, 4); chain.position.set(1.95, 2.35, 1.0);
  g.add(fish, tail, eye, chain);
  const s = sign('TACKLE SHOP', 2.0, 0.42, '#2a5878'); s.position.set(0, 2.75, 0.3); s.rotation.x = -0.1;
  g.add(s);
  g.position.set(TACKLE.x, ground(TACKLE.x, TACKLE.z), TACKLE.z);
  return g;
}

function buildLectern() {
  const g = new THREE.Group();
  const post = box(0.1, 1.0, 0.1, M.woodDark); post.position.y = 0.5;
  const foot = box(0.5, 0.06, 0.4, M.woodDark); foot.position.y = 0.03;
  const top = box(0.6, 0.04, 0.45, M.wood); top.position.y = 1.05; top.rotation.x = -0.35;
  const page = (x, rz) => { const p = box(0.26, 0.012, 0.36, M.paper); p.position.set(x, 1.09, 0.0); p.rotation.set(-0.35, 0, rz); return p; };
  const s = sign('FURNITURE', 0.9, 0.24, '#7a5533'); s.position.set(0, 1.45, -0.15);
  const sPost = box(0.04, 0.4, 0.04, M.woodDark); sPost.position.set(0, 1.25, -0.19);
  g.add(post, foot, top, page(-0.13, 0.05), page(0.13, -0.05), s, sPost);
  const x = MARKET.x + 2.4, z = MARKET.z + 0.2;
  g.position.set(x, ground(x, z), z);
  g.rotation.y = -0.3;
  return g;
}

function buildBoard() {
  const g = new THREE.Group();
  for (const sx of [-0.6, 0.6]) { const p = box(0.1, 2, 0.1, M.woodDark); p.position.set(sx, 1, 0); g.add(p); }
  for (let k = 0; k < 5; k++) { const b = box(1.4, 0.17, 0.035, M.plank); b.position.set(0, 0.99 + k * 0.18, 0); g.add(b); }
  const roof = box(1.6, 0.05, 0.4, M.woodDark); roof.position.set(0, 1.86, 0.05); roof.rotation.x = 0.25; g.add(roof);
  const notes = [[-0.4, 1.45, 0.3], [0.05, 1.5, -0.1], [0.42, 1.3, 0.2], [-0.2, 1.15, -0.2], [0.3, 1.6, 0.15]];
  for (const [x, y, r] of notes) { const n = box(0.28, 0.32, 0.004, M.paper); n.position.set(x, y, 0.022); n.rotation.z = r * 0.3; g.add(n); }
  const s = sign('SUPPLIES', 1.2, 0.3, '#3f6f8f'); s.position.set(0, 2.05, 0.1); g.add(s);
  g.position.set(BOARD.x, ground(BOARD.x, BOARD.z), BOARD.z);
  g.rotation.y = -0.4;
  return g;
}

function buildBed() {
  const g = new THREE.Group();
  const W = GARDEN_BED;
  const soil = box(W - 0.15, 0.22, W - 0.15, M.soil); soil.position.y = 0.11; g.add(soil);
  // furrows
  for (let k = 0; k < 3; k++) { const f = box(W - 0.3, 0.04, 0.18, M.soilDark); f.position.set(0, 0.23, -0.65 + k * 0.65); g.add(f); }
  // timber frame
  for (const [x, z, w, d] of [[0, W / 2, W, 0.12], [0, -W / 2, W, 0.12], [W / 2, 0, 0.12, W - 0.24], [-W / 2, 0, 0.12, W - 0.24]]) {
    for (const y of [0.075, 0.225]) { const b = box(w, 0.145, d, M.wood); b.position.set(x, y, z); g.add(b); }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const p = box(0.09, 0.34, 0.09, M.woodDark); p.position.set(sx * (W / 2 - 0.1), 0.17, sz * (W / 2 - 0.1)); g.add(p); }
  const glow = new THREE.Mesh(new THREE.RingGeometry(W * 0.62, W * 0.72, 32).rotateX(-Math.PI / 2), M.readyGlow.clone());
  glow.position.y = 0.32; glow.visible = false; g.add(glow);
  const plants = new THREE.Group(); plants.position.y = 0.24; g.add(plants);
  g.userData = { plants, glow };
  return g;
}

/** Six plants per bed, drawn by crop and growth stage (0 sprout .. 3 ready). */
function growPlants(group, cropId, stage, seed) {
  group.clear();
  if (!cropId) return;
  const grow = [0.3, 0.55, 0.8, 1][Math.max(0, Math.min(3, stage))];
  let r = seed * 97 + 13;
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 2; col++) {
      const p = new THREE.Group();
      p.position.set(-0.45 + col * 0.9 + (rand() - 0.5) * 0.1, 0, -0.65 + row * 0.65);
      p.rotation.y = rand() * Math.PI * 2;
      p.scale.setScalar(grow * (0.9 + rand() * 0.2));
      if (stage === 0) sprout(p);
      else if (cropId === 'potato') potato(p, stage, rand);
      else if (cropId === 'carrot') carrot(p, stage, rand);
      else if (cropId === 'beet') beet(p, stage, rand);
      else sprout(p);
      group.add(p);
    }
  }
}

function sprout(p) {
  for (const s of [-1, 1]) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), M.leaf);
    l.scale.set(1, 0.3, 1.6); l.position.set(s * 0.05, 0.1, 0); l.rotation.z = s * 0.5; p.add(l);
  }
  const st = cyl(0.008, 0.01, 0.12, M.leafDark, 5); st.position.y = 0.05; p.add(st);
}

function potato(p, stage, rand) {
  // a bushy mound of round leaves; white flowers when ready
  const n = 9;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2, rr = 0.12 + rand() * 0.1;
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), k % 3 ? M.leaf : M.leafDark);
    l.scale.set(1, 0.6, 1); l.position.set(Math.cos(a) * rr, 0.18 + rand() * 0.15, Math.sin(a) * rr); p.add(l);
  }
  const crown = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), M.leaf); crown.position.y = 0.32; p.add(crown);
  if (stage >= 3) for (let k = 0; k < 4; k++) {
    const f = new THREE.Mesh(new THREE.SphereGeometry(0.035, 6, 5), M.potatoFlower);
    f.position.set((rand() - 0.5) * 0.3, 0.42 + rand() * 0.05, (rand() - 0.5) * 0.3); p.add(f);
  }
}

function carrot(p, stage, rand) {
  // feathery fronds; orange shoulders show above the soil when ready
  const n = 7;
  for (let k = 0; k < n; k++) {
    const fr = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.5, 5), M.frond);
    fr.position.y = 0.25; fr.rotation.set((rand() - 0.5) * 0.7, 0, (rand() - 0.5) * 0.7);
    fr.position.x = Math.sin(fr.rotation.z) * -0.15; fr.position.z = Math.sin(fr.rotation.x) * 0.15;
    p.add(fr);
  }
  if (stage >= 3) { const top = cyl(0.06, 0.045, 0.08, M.carrot, 10); top.position.y = 0.02; p.add(top); }
}

function beet(p, stage, rand) {
  // broad dark leaves on red stems; a purple bulb shows when ready
  const n = 5;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + rand() * 0.3;
    const stem = cyl(0.012, 0.015, 0.3, M.stem, 5);
    stem.position.set(Math.cos(a) * 0.06, 0.15, Math.sin(a) * 0.06); stem.rotation.set(Math.sin(a) * 0.4, 0, -Math.cos(a) * 0.4); p.add(stem);
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), M.leafDark);
    leaf.scale.set(0.6, 0.15, 1.3); leaf.position.set(Math.cos(a) * 0.16, 0.32, Math.sin(a) * 0.16); leaf.rotation.y = -a + Math.PI / 2; p.add(leaf);
  }
  if (stage >= 3) { const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), M.beet); bulb.position.y = 0.02; bulb.scale.y = 0.8; p.add(bulb); }
}

/** Soft smoke puffs drifting up from the kitchen fire. */
function buildSmoke() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: '#e9e4dc', transparent: true, opacity: 0.35, depthWrite: false });
  const puffs = Array.from({ length: 10 }, (_, i) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), mat.clone());
    m.userData.t = i / 10;
    g.add(m);
    return m;
  });
  g.userData.update = (dt) => {
    for (const m of puffs) {
      m.userData.t = (m.userData.t + dt * 0.18) % 1;
      const k = m.userData.t;
      m.position.set(Math.sin(k * 6 + m.id) * 0.25 * k, 0.4 + k * 3.2, Math.cos(k * 5 + m.id) * 0.2 * k);
      m.scale.setScalar(0.5 + k * 2.2);
      m.material.opacity = 0.32 * Math.sin(k * Math.PI);
    }
  };
  return g;
}
