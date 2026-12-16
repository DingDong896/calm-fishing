import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { createFishModel, animateFish } from '../fishing/fishModel.js';
import { FURNITURE, furnitureById } from '../data/furniture.js';
import { surface, surfacesReady, fitSurfaceUVs } from '../world/surfaces.js';
import { glowsIndoors } from '../world/House.js';

/**
 * Procedural furniture models (all original designs, no external assets).
 *
 *   createFurnitureModel(id, ctx) -> THREE.Group
 *
 * Units are metres. Built for rot 0: centred on the footprint (w x 0.5 by h x 0.5 m),
 * group origin on the floor (y = 0), front facing +z. Wall items are built at their
 * hanging height with their back against the back edge of the footprint (z = -depth/2),
 * so every item is placed the same way.
 *
 * userData on the returned group:
 *   furnitureId
 *   update(t)        optional per-frame animation (fish tank, record player, stove fire, clock)
 *   musicSource      true for speakers / record players, with pulse(level 0..1)
 *   lightAnchor      an Object3D where a warm light could go (lamps, sconce, stove)
 *
 * ctx: { caughtFish: [fish data], heaviest: { fish, kg } | null }  (see Home.modelContext())
 * Canvas textures are skipped when there's no DOM (Node tests), so models still build.
 * Wood, upholstery, iron and terracotta wear the shared photo surfaces (world/surfaces.js) once they
 * have loaded, with texture coordinates in metres; the colours stay the designs' own.
 */

const HAS_DOM = typeof document !== 'undefined';
const CELL = 0.5;

// ---------------------------------------------------------------------- tiny helpers

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const texCache = new Map();
/** A cached CanvasTexture, or null without a DOM. */
function canvasTex(key, w, h, draw, { repeat = null, srgb = true } = {}) {
  if (!HAS_DOM) return null;
  if (texCache.has(key)) return texCache.get(key);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(cv);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) { tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(repeat[0], repeat[1]); }
  texCache.set(key, tex);
  return tex;
}

const matCache = new Map();
function cached(key, make) {
  if (!matCache.has(key)) matCache.set(key, make());
  return matCache.get(key);
}

// ---- textures (all original, drawn in code)

function woodGrainTex() {
  return canvasTex('wood', 256, 256, (g, w, h) => {
    g.fillStyle = '#f4ece2'; g.fillRect(0, 0, w, h);
    const r = rng(7);
    for (let i = 0; i < 70; i++) {
      const y = r() * h, amp = 2 + r() * 5, a = 0.04 + r() * 0.1;
      g.strokeStyle = `rgba(110,75,40,${a})`; g.lineWidth = 0.6 + r() * 1.8;
      g.beginPath();
      for (let x = 0; x <= w; x += 8) g.lineTo(x, y + Math.sin(x * 0.02 + i) * amp);
      g.stroke();
    }
    for (let i = 0; i < 6; i++) { // a few knots
      const x = r() * w, y = r() * h;
      g.strokeStyle = 'rgba(100,65,35,.18)';
      for (let k = 1; k < 5; k++) { g.beginPath(); g.ellipse(x, y, k * 3, k * 1.4, 0, 0, Math.PI * 2); g.stroke(); }
    }
  }, { repeat: [1, 1] });
}

function weaveTex() {
  return canvasTex('weave', 128, 128, (g, w, h) => {
    g.fillStyle = '#f2efe9'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) {
      g.fillStyle = ((x + y) / 4) % 2 ? 'rgba(0,0,0,.05)' : 'rgba(255,255,255,.08)';
      g.fillRect(x, y, 4, 2); g.fillRect(x + 2, y + 2, 2, 2);
    }
  }, { repeat: [4, 4] });
}

function knitTex() {
  return canvasTex('knit', 128, 128, (g, w, h) => {
    g.fillStyle = '#f0e6d4'; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(0,0,0,.14)'; g.lineWidth = 2;
    for (let x = 0; x < w; x += 16) for (let y = 0; y < h; y += 12) {
      g.beginPath(); g.moveTo(x + 2, y); g.quadraticCurveTo(x + 8, y + 10, x + 8, y + 12); g.stroke();
      g.beginPath(); g.moveTo(x + 14, y); g.quadraticCurveTo(x + 8, y + 10, x + 8, y + 12); g.stroke();
    }
  }, { repeat: [3, 3] });
}

function quiltTex() {
  return canvasTex('quilt', 256, 256, (g, w, h) => {
    const cols = ['#3f8f8a', '#e8d6b0', '#6fa8c6', '#f1efe6', '#e58a6c', '#2f5d7a'];
    const r = rng(21), n = 6, s = w / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      g.fillStyle = cols[Math.floor(r() * cols.length)]; g.fillRect(x * s, y * s, s, s);
      if (r() < 0.4) { g.fillStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.moveTo(x * s, y * s); g.lineTo(x * s + s, y * s + s); g.lineTo(x * s, y * s + s); g.fill(); }
    }
    g.strokeStyle = 'rgba(255,255,255,.6)'; g.setLineDash([3, 3]); g.lineWidth = 1.5;
    for (let i = 0; i <= n; i++) { g.beginPath(); g.moveTo(i * s, 0); g.lineTo(i * s, h); g.stroke(); g.beginPath(); g.moveTo(0, i * s); g.lineTo(w, i * s); g.stroke(); }
  });
}

function stripeTex(key, cols, n = 9, vertical = false) {
  return canvasTex(key, 256, 256, (g, w, h) => {
    const s = (vertical ? w : h) / n;
    for (let i = 0; i < n; i++) {
      g.fillStyle = cols[i % cols.length];
      if (vertical) g.fillRect(i * s, 0, s + 1, h); else g.fillRect(0, i * s, w, s + 1);
    }
    g.fillStyle = 'rgba(0,0,0,.04)';
    for (let i = 0; i < 1500; i++) g.fillRect(Math.random() * w, Math.random() * h, 1, 1);
  });
}

function rugStripeTex() {
  return canvasTex('rugStripe', 512, 384, (g, w, h) => {
    g.fillStyle = '#ead9b8'; g.fillRect(0, 0, w, h);
    const bands = [['#3f8f8a', 28], ['#ead9b8', 18], ['#e8735a', 12], ['#ead9b8', 18], ['#2f5d7a', 20]];
    let x = 30;
    for (const side of [0, 1]) {
      let xx = side ? w - 30 : 30;
      for (const [c, bw] of bands) {
        g.fillStyle = c;
        if (side) { xx -= bw; g.fillRect(xx, 0, bw, h); } else { g.fillRect(xx, 0, bw, h); xx += bw; }
      }
    }
    g.fillStyle = '#e8735a'; g.fillRect(w / 2 - 6, 0, 12, h);
    g.fillStyle = 'rgba(255,255,255,.08)';
    for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
    void x;
  });
}

function rugRoundTex() {
  return canvasTex('rugRound', 512, 512, (g, w, h) => {
    const cols = ['#d9c6a1', '#7fb3a3', '#efe6d2', '#c98a6a', '#2f5d7a', '#efe6d2', '#e2b85c'];
    const cx = w / 2, cy = h / 2;
    for (let r = w / 2, i = 0; r > 4; r -= 11, i++) {
      g.fillStyle = cols[i % cols.length];
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(0,0,0,.12)'; g.lineWidth = 1;
      for (let a = 0; a < Math.PI * 2; a += 0.09) { // braid ticks
        g.beginPath(); g.moveTo(cx + Math.cos(a) * (r - 1), cy + Math.sin(a) * (r - 1));
        g.lineTo(cx + Math.cos(a + 0.05) * (r - 9), cy + Math.sin(a + 0.05) * (r - 9)); g.stroke();
      }
    }
  });
}

function rugWaveTex() {
  return canvasTex('rugWave', 512, 340, (g, w, h) => {
    g.fillStyle = '#26365c'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#efe4cc'; g.lineWidth = 5; g.lineCap = 'round';
    for (let row = 0; row < 7; row++) {
      const y0 = 30 + row * 46;
      for (let x = -20; x < w + 40; x += 60) {
        g.beginPath(); g.arc(x, y0, 22, Math.PI, Math.PI * 1.85); g.stroke();
        g.beginPath(); g.arc(x + 6, y0 + 2, 11, Math.PI, Math.PI * 1.8); g.stroke();
      }
    }
    g.strokeStyle = '#e2b85c'; g.lineWidth = 8; g.strokeRect(10, 10, w - 20, h - 20);
  });
}

function paintingTex(kind) {
  return canvasTex(`paint_${kind}`, 512, kind === 'fish' ? 512 : 370, (g, w, h) => {
    const r = rng(kind.length * 31);
    const strokes = (n, cols, y0, y1, len = 30) => {
      for (let i = 0; i < n; i++) {
        g.strokeStyle = cols[Math.floor(r() * cols.length)]; g.globalAlpha = 0.25 + r() * 0.3; g.lineWidth = 2 + r() * 4;
        const x = r() * w, y = y0 + r() * (y1 - y0);
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + len * (0.5 + r()), y + (r() - 0.5) * 3); g.stroke();
      }
      g.globalAlpha = 1;
    };
    if (kind === 'sunset') {
      const sky = g.createLinearGradient(0, 0, 0, h * 0.58);
      sky.addColorStop(0, '#3b2f6b'); sky.addColorStop(0.45, '#c4577a'); sky.addColorStop(0.8, '#f29a52'); sky.addColorStop(1, '#ffd98a');
      g.fillStyle = sky; g.fillRect(0, 0, w, h * 0.58);
      g.fillStyle = '#ffe3a0'; g.beginPath(); g.arc(w * 0.55, h * 0.58, 46, Math.PI, 0); g.fill();
      const sea = g.createLinearGradient(0, h * 0.58, 0, h);
      sea.addColorStop(0, '#e08a5a'); sea.addColorStop(0.4, '#7a4f78'); sea.addColorStop(1, '#2c2a55');
      g.fillStyle = sea; g.fillRect(0, h * 0.58, w, h);
      strokes(160, ['#ffd98a', '#f2a65f', '#ffffff'], h * 0.6, h * 0.8, 24);
      g.fillStyle = '#2a1f3d';
      g.beginPath(); g.moveTo(0, h * 0.42); g.quadraticCurveTo(w * 0.18, h * 0.38, w * 0.32, h * 0.62); g.lineTo(0, h); g.fill();
      g.beginPath(); g.moveTo(w, h * 0.46); g.quadraticCurveTo(w * 0.86, h * 0.44, w * 0.74, h * 0.66); g.lineTo(w, h); g.fill();
      g.fillStyle = '#1c1630'; g.beginPath(); g.moveTo(w * 0.5, h * 0.72); g.lineTo(w * 0.58, h * 0.72); g.lineTo(w * 0.56, h * 0.745); g.lineTo(w * 0.52, h * 0.745); g.fill();
      g.fillRect(w * 0.538, h * 0.66, 2, h * 0.06);
      strokes(80, ['#5a3f7a', '#d86f7a'], 0, h * 0.5, 40);
    } else if (kind === 'lighthouse') {
      const sky = g.createLinearGradient(0, 0, 0, h * 0.62);
      sky.addColorStop(0, '#9fc1d8'); sky.addColorStop(0.6, '#f3d3cf'); sky.addColorStop(1, '#fbe9cf');
      g.fillStyle = sky; g.fillRect(0, 0, w, h * 0.62);
      g.fillStyle = 'rgba(255,255,240,.25)'; g.beginPath(); g.moveTo(w * 0.7, h * 0.2); g.lineTo(0, h * 0.05); g.lineTo(0, h * 0.3); g.fill();
      const sea = g.createLinearGradient(0, h * 0.62, 0, h);
      sea.addColorStop(0, '#7fa7bf'); sea.addColorStop(1, '#3e6680');
      g.fillStyle = sea; g.fillRect(0, h * 0.62, w, h);
      strokes(140, ['#ffffff', '#cfe3ee'], h * 0.64, h * 0.95, 18);
      g.fillStyle = '#4a4440';
      g.beginPath(); g.moveTo(w * 0.52, h); g.lineTo(w * 0.58, h * 0.7); g.lineTo(w * 0.7, h * 0.64); g.lineTo(w * 0.86, h * 0.68); g.lineTo(w, h * 0.62); g.lineTo(w, h); g.fill();
      const lx = w * 0.72, top = h * 0.2, base = h * 0.66;
      for (let i = 0; i < 5; i++) {
        const y0 = top + ((base - top) / 5) * i, y1 = y0 + (base - top) / 5;
        const wt = 18 + (i / 5) * 12, wb = 18 + ((i + 1) / 5) * 12;
        g.fillStyle = i % 2 ? '#c8443a' : '#f6f1e6';
        g.beginPath(); g.moveTo(lx - wt, y0); g.lineTo(lx + wt, y0); g.lineTo(lx + wb, y1); g.lineTo(lx - wb, y1); g.fill();
      }
      g.fillStyle = '#2f3438'; g.fillRect(lx - 22, top - 8, 44, 8);
      g.fillStyle = '#ffe9a0'; g.fillRect(lx - 14, top - 30, 28, 22);
      g.fillStyle = '#2f3438'; g.beginPath(); g.moveTo(lx - 18, top - 30); g.lineTo(lx, top - 46); g.lineTo(lx + 18, top - 30); g.fill();
      g.strokeStyle = '#3a3a3a'; g.lineWidth = 2;
      for (const [x, y] of [[w * 0.2, h * 0.2], [w * 0.28, h * 0.26], [w * 0.4, h * 0.15]]) {
        g.beginPath(); g.moveTo(x - 8, y); g.quadraticCurveTo(x - 4, y - 5, x, y); g.quadraticCurveTo(x + 4, y - 5, x + 8, y); g.stroke();
      }
    } else { // three little fish
      g.fillStyle = '#f3ead8'; g.fillRect(0, 0, w, h);
      g.strokeStyle = 'rgba(63,143,138,.35)'; g.lineWidth = 4;
      for (let y = 60; y < h; y += 70) {
        g.beginPath(); for (let x = 0; x <= w; x += 10) g.lineTo(x, y + Math.sin(x * 0.04) * 6); g.stroke();
      }
      const fish = [['#3f8f8a', 0.25], ['#e8735a', 0.5], ['#e2b85c', 0.75]];
      for (const [c, f] of fish) {
        const x = w * f, y = h * (0.35 + f * 0.3);
        g.fillStyle = c;
        g.beginPath(); g.ellipse(x, y, 52, 30, 0, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.moveTo(x - 44, y); g.lineTo(x - 86, y - 28); g.lineTo(x - 80, y); g.lineTo(x - 86, y + 28); g.fill();
        g.fillStyle = 'rgba(255,255,255,.35)';
        for (let k = 0; k < 3; k++) { g.beginPath(); g.arc(x - 10 + k * 14, y + 4, 7, Math.PI * 0.1, Math.PI * 0.9); g.fill(); }
        g.fillStyle = '#fff'; g.beginPath(); g.arc(x + 28, y - 8, 7, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#222'; g.beginPath(); g.arc(x + 30, y - 8, 3.5, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(63,143,138,.6)'; g.lineWidth = 2;
        for (let b = 0; b < 3; b++) { g.beginPath(); g.arc(x + 70 + b * 10, y - 30 - b * 22, 5 + b * 2, 0, Math.PI * 2); g.stroke(); }
      }
    }
    g.globalAlpha = 0.06; g.fillStyle = '#000'; // canvas weave
    for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
    g.globalAlpha = 1;
  });
}

function labelTex(text, sub = '') {
  return canvasTex(`label_${text}_${sub}`, 512, 128, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, '#e9cf7f'); grd.addColorStop(1, '#b8902f');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#7a5a1a'; g.lineWidth = 6; g.strokeRect(6, 6, w - 12, h - 12);
    g.fillStyle = '#3a2a0a'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `bold ${sub ? 44 : 40}px Georgia, serif`; g.fillText(text, w / 2, sub ? h * 0.38 : h / 2);
    if (sub) { g.font = 'italic 32px Georgia, serif'; g.fillText(sub, w / 2, h * 0.74); }
  });
}

function clockFaceTex() {
  return canvasTex('clockface', 256, 256, (g, w, h) => {
    g.fillStyle = '#f6efdc'; g.beginPath(); g.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#2b2b2b'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = 'bold 28px Georgia, serif';
    for (let i = 1; i <= 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      g.fillText(String(i), w / 2 + Math.cos(a) * 96, h / 2 + Math.sin(a) * 96);
    }
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      g.fillRect(w / 2 + Math.cos(a) * 118 - 1, h / 2 + Math.sin(a) * 118 - 1, i % 5 ? 2 : 4, i % 5 ? 2 : 4);
    }
  });
}

function grilleTex() {
  return canvasTex('grille', 128, 128, (g, w, h) => {
    g.fillStyle = '#3a3430'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.07)';
    for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
    for (let x = 0; x < w; x += 3) g.fillRect(x, 0, 1, h);
  }, { repeat: [2, 3] });
}

function sandTex() {
  return canvasTex('sand', 128, 128, (g, w, h) => {
    g.fillStyle = '#e6d3a3'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 2500; i++) { g.fillStyle = Math.random() < 0.5 ? 'rgba(120,90,40,.15)' : 'rgba(255,255,255,.3)'; g.fillRect(Math.random() * w, Math.random() * h, 1, 1); }
  }, { repeat: [3, 1] });
}

// ---- materials

// the photo surfaces are darker on average than the old drawn ones: lift the tint so the colours stay the same
const lift = (color, k) => new THREE.Color(color).multiplyScalar(k);
// furniture wood is finished: stained and oiled, so warmer and a little richer than the colour as given,
// and smoother than bare boards
const finish = (color) => {
  const c = new THREE.Color(color), hsl = {};
  c.getHSL(hsl);
  // nudge toward amber, deepen the colour
  return c.setHSL(hsl.h + (0.075 - hsl.h) * 0.35, Math.min(1, hsl.s * 1.35 + 0.08), hsl.l * 0.96);
};
const M = {
  wood: (color, rough = 0.62) => (surfacesReady() ? surface('finish', lift(finish(color), 2.05), { rough: rough * 0.8, normal: 0.45, name: 'furniture wood' })
    : cached(`wood${color}${rough}`, () => new THREE.MeshStandardMaterial({ color, roughness: rough, map: woodGrainTex() }))),
  paint: (color, rough = 0.55) => cached(`paint${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: rough })),
  fabric: (color) => (surfacesReady() ? surface('canvas', lift(color, 1.2), { rough: 0.95, name: 'furniture fabric' })
    : cached(`fab${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.95, map: weaveTex() }))),
  knit: (color) => cached(`knit${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 1, map: knitTex() })),
  metal: (color, rough = 0.35) => cached(`met${color}${rough}`, () => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 1 })),
  iron: () => (surfacesReady() ? surface('metal', '#303033', { rough: 0.6, metal: 0.55, name: 'furniture iron' })
    : cached('iron', () => new THREE.MeshStandardMaterial({ color: '#2a2a2d', roughness: 0.7, metalness: 0.55 }))),
  ceramic: (color) => cached(`cer${color}`, () => new THREE.MeshPhysicalMaterial({ color, roughness: 0.28, clearcoat: 0.8, clearcoatRoughness: 0.2 })),
  terracotta: () => (surfacesReady() ? surface('plaster', '#c97048', { rough: 0.9, name: 'furniture terracotta' })
    : cached('terra', () => new THREE.MeshStandardMaterial({ color: '#c46a44', roughness: 0.85 }))),
  leaf: (color) => cached(`leaf${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide })),
  glow: (color, i = 1.4) => cached(`glow${color}${i}`, () => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: i, roughness: 0.6 })),
  shade: (color) => cached(`shade${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.9, side: THREE.DoubleSide, emissive: '#ffcf8a', emissiveIntensity: 0.35, map: weaveTex() })),
  glass: (color = '#dff2f5', opacity = 0.18) => cached(`glass${color}${opacity}`, () => new THREE.MeshPhysicalMaterial({
    color, roughness: 0.05, metalness: 0, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, clearcoat: 1 })),
  tex: (key, map, extra = {}) => cached(`tex${key}`, () => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, map, ...extra })),
};

// ---- geometry

function rbox(w, h, d, r, mat) {
  r = Math.max(0.001, Math.min(r, Math.min(w, h, d) / 2 - 0.001));
  return new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, r), mat);
}
const box = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
const cyl = (rt, rb, h, mat, seg = 20, open = false) => new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), mat);
const sphere = (r, mat, ws = 20, hs = 14) => new THREE.Mesh(new THREE.SphereGeometry(r, ws, hs), mat);
const lathe = (pts, mat, seg = 28) => new THREE.Mesh(new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg), mat);

function at(parent, mesh, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  parent.add(mesh);
  return mesh;
}

/** A cylinder from point a to point b. */
function rod(parent, a, b, r, mat, seg = 10) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const len = A.distanceTo(B);
  const m = cyl(r, r, len, mat, seg);
  m.position.copy(A).add(B).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  parent.add(m);
  return m;
}

/** Four legs at the corners of a w x d rectangle. */
function legs(parent, w, d, h, mat, { r = 0.025, taper = 0.75, inset = 0.05, y = 0 } = {}) {
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    at(parent, cyl(r * taper, r, h, mat, 12), sx * (w / 2 - inset), y + h / 2, sz * (d / 2 - inset));
  }
}

function pillow(w, h, d, mat) {
  const m = rbox(w, h, d, Math.min(h, d) * 0.45, mat);
  m.scale.set(1, 1, 1);
  return m;
}

function simpleFish(fish) {
  const g = new THREE.Group();
  const mat = M.paint(fish?.color || '#88aacc', 0.4);
  const body = sphere(0.5, mat); body.scale.set(0.12, 0.24, 0.5); g.add(body);
  const tail = cyl(0, 0.12, 0.18, mat, 3); tail.rotation.x = Math.PI / 2; tail.position.z = -0.52; tail.scale.set(0.3, 1, 1); g.add(tail);
  g.userData.tail = tail; g.userData.body = body;
  return g;
}

function fishModel(fish) {
  try { return createFishModel(fish); } catch { return simpleFish(fish); }
}

function bookRow(parent, x0, x1, y, depth, seed, { maxH = 0.28, lean = true } = {}) {
  const r = rng(seed);
  const cols = ['#7b2f2f', '#2f4a6b', '#3f6b4a', '#c9a24a', '#6b4a7b', '#d98a5a', '#e8dcc0', '#3a3a44', '#8fb3a6', '#b85a4a'];
  let x = x0;
  while (x < x1 - 0.03) {
    if (r() < 0.08) { x += 0.04 + r() * 0.06; continue; } // a small gap
    const bw = 0.022 + r() * 0.03, bh = maxH * (0.62 + r() * 0.38), bd = depth * (0.75 + r() * 0.2);
    if (x + bw > x1) break;
    const col = cols[Math.floor(r() * cols.length)];
    const b = box(bw, bh, bd, M.paint(col, 0.7));
    const tilt = lean && r() < 0.06 ? 0.18 : 0;
    at(parent, b, x + bw / 2, y + bh / 2, 0, 0, 0, tilt);
    if (r() < 0.4) at(parent, box(bw + 0.001, 0.008, bd * 0.3, M.metal('#d4b25a', 0.4)), x + bw / 2, y + bh * 0.8, bd * 0.36);
    x += bw + 0.002;
  }
}

function addFlowers(parent, x, y, z, n, colors, seed) {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r(), h = 0.12 + r() * 0.1;
    const tx = x + Math.cos(a) * 0.035, tz = z + Math.sin(a) * 0.035;
    rod(parent, [x, y, z], [tx, y + h, tz], 0.003, M.leaf('#4f7a3a'));
    const bloom = sphere(0.022, M.paint(colors[i % colors.length], 0.7), 10, 8);
    at(parent, bloom, tx, y + h, tz).scale.set(1, 0.6, 1);
  }
}

// ---------------------------------------------------------------------- builders

const B = {};

B.bed_single = () => {
  const g = new THREE.Group();
  const wood = M.wood('#c9ab86'), dark = M.wood('#9a7a58');
  const W = 1.3, L = 1.9;
  legs(g, W, L, 0.22, dark, { r: 0.035, taper: 0.9, inset: 0.05 });
  at(g, rbox(W, 0.12, L, 0.02, wood), 0, 0.27, 0);
  // headboard with posts and finials
  at(g, rbox(W - 0.06, 0.5, 0.05, 0.02, wood), 0, 0.6, -L / 2 + 0.02);
  for (const s of [-1, 1]) {
    at(g, cyl(0.035, 0.04, 0.85, dark, 14), s * (W / 2 - 0.02), 0.425, -L / 2 + 0.02);
    at(g, sphere(0.045, dark), s * (W / 2 - 0.02), 0.87, -L / 2 + 0.02);
    at(g, cyl(0.032, 0.036, 0.55, dark, 14), s * (W / 2 - 0.02), 0.275, L / 2 - 0.02);
    at(g, sphere(0.04, dark), s * (W / 2 - 0.02), 0.57, L / 2 - 0.02);
  }
  at(g, rbox(W - 0.06, 0.2, 0.04, 0.015, wood), 0, 0.42, L / 2 - 0.02);
  at(g, rbox(W - 0.1, 0.18, L - 0.1, 0.06, M.fabric('#f4f1ea')), 0, 0.42, 0);
  const quilt = rbox(W - 0.04, 0.07, L * 0.68, 0.03, quiltTex() ? M.tex('quilt', quiltTex(), { roughness: 0.95 }) : M.fabric('#4f9a94'));
  at(g, quilt, 0, 0.5, L * 0.14);
  at(g, rbox(W - 0.02, 0.08, 0.14, 0.035, M.fabric('#efe6d2')), 0, 0.52, L * 0.14 - L * 0.34);
  at(g, pillow(0.68, 0.13, 0.36, M.fabric('#ffffff')), 0, 0.56, -L / 2 + 0.28, -0.25, 0.04, 0);
  return g;
};

B.bed_double = () => {
  const g = new THREE.Group();
  const wood = M.wood('#d7c3a4'), dark = M.wood('#a88864');
  const W = 1.85, L = 1.95;
  legs(g, W, L, 0.24, dark, { r: 0.04, taper: 0.9, inset: 0.06 });
  at(g, rbox(W, 0.13, L, 0.025, wood), 0, 0.3, 0);
  // tall slatted headboard
  at(g, rbox(W, 0.08, 0.07, 0.025, dark), 0, 0.98, -L / 2 + 0.03);
  at(g, rbox(W, 0.06, 0.06, 0.02, dark), 0, 0.42, -L / 2 + 0.03);
  for (let i = 0; i < 9; i++) at(g, rbox(0.11, 0.52, 0.035, 0.012, wood), -W / 2 + 0.16 + i * ((W - 0.32) / 8), 0.7, -L / 2 + 0.03);
  for (const s of [-1, 1]) at(g, rbox(0.08, 1.0, 0.08, 0.02, dark), s * (W / 2 - 0.04), 0.5, -L / 2 + 0.03);
  at(g, rbox(W - 0.1, 0.2, L - 0.1, 0.07, M.fabric('#f7f4ee')), 0, 0.46, 0);
  const t = stripeTex('dbl', ['#2f5d7a', '#f1ece0', '#f1ece0', '#7fb3a3', '#f1ece0', '#f1ece0'], 12, true);
  at(g, rbox(W - 0.04, 0.07, L * 0.66, 0.03, t ? M.tex('dblq', t, { roughness: 0.95 }) : M.fabric('#6f9fb8')), 0, 0.55, L * 0.15);
  at(g, rbox(W - 0.02, 0.08, 0.16, 0.035, M.knit('#e8c86a')), 0, 0.58, L * 0.15 + L * 0.3);
  for (const s of [-1, 1]) at(g, pillow(0.7, 0.15, 0.4, M.fabric('#ffffff')), s * 0.42, 0.62, -L / 2 + 0.3, -0.3, s * -0.05, 0);
  at(g, pillow(0.38, 0.12, 0.3, M.fabric('#e8735a')), 0.1, 0.66, -L / 2 + 0.5, -0.5, 0.2, 0);
  return g;
};

B.hammock = () => {
  const g = new THREE.Group();
  const wood = M.wood('#9a6a42');
  const half = 1.38, top = 1.22;
  for (const s of [-1, 1]) { // A-frame stands
    at(g, rbox(0.09, 0.07, 0.95, 0.02, wood), s * half, 0.035, 0);
    rod(g, [s * half, 0.05, -0.42], [s * (half - 0.05), top, 0], 0.035, wood, 12);
    rod(g, [s * half, 0.05, 0.42], [s * (half - 0.05), top, 0], 0.035, wood, 12);
    at(g, sphere(0.05, wood), s * (half - 0.05), top + 0.02, 0);
  }
  at(g, rbox(2 * half, 0.07, 0.09, 0.02, wood), 0, 0.035, 0);
  // the sagging, cradling bed of the hammock: plane in (length, width) bent into a curve
  const geo = new THREE.PlaneGeometry(2.0, 0.85, 32, 8);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), w = p.getY(i);
    const u = x / 1.0, v = w / 0.425, mid = 1 - u * u;
    const y = 1.07 - 0.48 * mid + 0.12 * v * v * mid;   // sag in the middle, edges curl up
    p.setXYZ(i, x, y, w * (1 - 0.4 * u * u));            // gathered at the spreader bars
  }
  geo.computeVertexNormals();
  const t = stripeTex('hammock', ['#f1ece0', '#e8735a', '#f1ece0', '#3f8f8a', '#e2b85c'], 15, false);
  const cloth = new THREE.Mesh(geo, t ? new THREE.MeshStandardMaterial({ map: t, roughness: 0.95, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({ color: '#e8b49a', roughness: 0.95, side: THREE.DoubleSide }));
  g.add(cloth);
  const rope = M.paint('#e9dcc0', 0.9);
  for (const s of [-1, 1]) {
    at(g, cyl(0.018, 0.018, 0.9, wood, 10), s * 1.0, 0.95 + 0.12, 0, Math.PI / 2, 0, 0); // spreader bar
    for (const zz of [-0.4, -0.2, 0, 0.2, 0.4]) rod(g, [s * 1.0, 1.07, zz], [s * (half - 0.1), top - 0.02, 0], 0.005, rope, 5);
  }
  at(g, pillow(0.36, 0.1, 0.28, M.fabric('#7fb3a3')), -0.72, 0.84, 0, 0, 0, 0.45);
  return g;
};

function sofaFrame(g, W, D, fabric, leg) {
  legs(g, W - 0.08, D - 0.08, 0.1, leg, { r: 0.022, taper: 0.7, inset: 0.04 });
  at(g, rbox(W, 0.24, D, 0.05, fabric), 0, 0.22, 0);
}

B.sofa = () => {
  const g = new THREE.Group();
  const fab = M.fabric('#cfc2a8'), leg = M.wood('#6b4529');
  const W = 1.95, D = 0.88;
  sofaFrame(g, W, D, fab, leg);
  for (const s of [-0.5, 0.5]) {
    at(g, rbox(0.8, 0.15, D - 0.24, 0.06, fab), s * 0.82, 0.41, 0.07);
    at(g, rbox(0.8, 0.44, 0.2, 0.08, fab), s * 0.82, 0.58, -D / 2 + 0.16, -0.12, 0, 0);
  }
  at(g, rbox(W - 0.2, 0.5, 0.14, 0.05, fab), 0, 0.5, -D / 2 + 0.07);
  for (const s of [-1, 1]) {
    at(g, rbox(0.17, 0.32, D, 0.06, fab), s * (W / 2 - 0.085), 0.44, 0);
    at(g, cyl(0.1, 0.1, D - 0.02, fab, 20), s * (W / 2 - 0.085), 0.6, 0, Math.PI / 2, 0, 0);
  }
  at(g, pillow(0.38, 0.36, 0.12, M.fabric('#e8735a')), -0.6, 0.64, -0.12, -0.25, 0.25, 0.1);
  at(g, pillow(0.36, 0.34, 0.12, M.fabric('#3f8f8a')), 0.62, 0.63, -0.12, -0.22, -0.3, -0.08);
  return g;
};

B.armchair = () => {
  const g = new THREE.Group();
  const fab = M.fabric('#5f8f9a'), leg = M.wood('#6b4529');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) at(g, cyl(0.02, 0.028, 0.14, leg, 12), sx * 0.34, 0.07, sz * 0.33);
  at(g, rbox(0.84, 0.2, 0.8, 0.05, fab), 0, 0.24, 0.02);
  at(g, rbox(0.62, 0.13, 0.62, 0.05, M.fabric('#6c9ca6')), 0, 0.4, 0.08);
  at(g, rbox(0.72, 0.72, 0.16, 0.07, fab), 0, 0.66, -0.31, -0.1, 0, 0);
  for (const s of [-1, 1]) {
    at(g, rbox(0.13, 0.32, 0.7, 0.05, fab), s * 0.36, 0.45, 0.03);
    at(g, rbox(0.12, 0.42, 0.26, 0.05, fab), s * 0.36, 0.78, -0.26, -0.1, s * -0.25, 0); // wings
  }
  const throwM = M.knit('#e2b85c');
  at(g, rbox(0.16, 0.02, 0.5, 0.01, throwM), 0.36, 0.625, 0.05);
  at(g, rbox(0.02, 0.3, 0.5, 0.01, throwM), 0.435, 0.48, 0.05);
  return g;
};

B.chair = () => {
  const g = new THREE.Group();
  const wood = M.wood('#9a6a42');
  const w = 0.4, d = 0.38;
  for (const sx of [-1, 1]) {
    at(g, cyl(0.016, 0.018, 0.45, wood, 10), sx * (w / 2 - 0.02), 0.225, d / 2 - 0.02);
    at(g, cyl(0.016, 0.02, 0.93, wood, 10), sx * (w / 2 - 0.02), 0.465, -d / 2 + 0.02);
    at(g, sphere(0.02, wood, 10, 8), sx * (w / 2 - 0.02), 0.94, -d / 2 + 0.02);
  }
  at(g, rbox(w, 0.04, d, 0.012, M.tex('seatweave', weaveTex(), { color: '#d8b878', roughness: 1 })), 0, 0.46, 0);
  for (const y of [0.6, 0.72, 0.84]) at(g, rbox(w - 0.04, 0.05, 0.018, 0.008, wood), 0, y, -d / 2 + 0.02);
  for (const y of [0.15]) {
    at(g, cyl(0.009, 0.009, w - 0.04, wood, 8), 0, y, d / 2 - 0.02, 0, 0, Math.PI / 2);
    at(g, cyl(0.009, 0.009, w - 0.04, wood, 8), 0, y, -d / 2 + 0.02, 0, 0, Math.PI / 2);
  }
  return g;
};

B.beanbag = () => {
  const g = new THREE.Group();
  const geo = new THREE.SphereGeometry(0.45, 40, 28);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (y < 0) y *= 0.35;               // flat bottom
    y *= 0.75;
    const r = Math.hypot(x, z);
    y -= 0.12 * Math.exp(-((x + 0.05) ** 2 + (z - 0.06) ** 2) / 0.04) * (y > 0 ? 1 : 0); // a seat dent
    const bulge = 1 + 0.06 * Math.sin(Math.atan2(z, x) * 3) * (r / 0.45);
    p.setXYZ(i, x * bulge, y, z * bulge);
  }
  geo.computeVertexNormals();
  const t = stripeTex('bean', ['#e9dcc0', '#e9dcc0', '#e9dcc0', '#2f5d7a'], 8, true);
  const m = new THREE.Mesh(geo, t ? new THREE.MeshStandardMaterial({ map: t, roughness: 0.95 }) : M.fabric('#e2d3b2'));
  m.position.y = 0.16;
  g.add(m);
  return g;
};

B.coffee_table = () => {
  const g = new THREE.Group();
  const wood = M.wood('#bfa88a', 0.7), dark = M.wood('#8a7258');
  at(g, rbox(1.25, 0.06, 0.65, 0.02, wood), 0, 0.39, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) at(g, rbox(0.07, 0.36, 0.07, 0.015, dark), sx * 0.55, 0.18, sz * 0.25);
  for (let i = 0; i < 4; i++) at(g, rbox(1.1, 0.02, 0.11, 0.008, wood), 0, 0.1, -0.22 + i * 0.147);
  // a little still life
  at(g, box(0.22, 0.03, 0.16, M.paint('#2f4a6b', 0.7)), -0.35, 0.435, 0.05, 0, 0.2, 0);
  at(g, box(0.2, 0.025, 0.15, M.paint('#e8dcc0', 0.7)), -0.35, 0.462, 0.05, 0, 0.05, 0);
  const conch = lathe([[0, 0], [0.04, 0.02], [0.05, 0.06], [0.03, 0.1], [0.012, 0.13], [0, 0.14]], M.ceramic('#f3d6c4'), 16);
  at(g, conch, 0.32, 0.42, -0.05, 0, 0, Math.PI / 2 - 0.2);
  const mug = lathe([[0, 0], [0.035, 0], [0.038, 0.09], [0.034, 0.09], [0.031, 0.008], [0, 0.008]], M.ceramic('#3f8f8a'), 20);
  at(g, mug, 0.05, 0.42, 0.12);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.006, 8, 16), M.ceramic('#3f8f8a')), 0.09, 0.465, 0.12);
  return g;
};

B.dining_table = () => {
  const g = new THREE.Group();
  const wood = M.wood('#a8743c'), dark = M.wood('#7b5228');
  at(g, rbox(1.85, 0.06, 1.0, 0.02, wood), 0, 0.73, 0);
  at(g, rbox(1.7, 0.08, 0.85, 0.01, dark), 0, 0.66, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = lathe([[0.03, 0], [0.04, 0.05], [0.028, 0.15], [0.036, 0.3], [0.03, 0.45], [0.04, 0.55], [0.035, 0.64], [0, 0.64]], dark, 16);
    at(g, leg, sx * 0.8, 0, sz * 0.38);
  }
  const t = stripeTex('runner', ['#efe6d2', '#efe6d2', '#3f8f8a', '#efe6d2', '#e8735a'], 10, true);
  at(g, box(1.5, 0.004, 0.32, t ? M.tex('runner', t) : M.fabric('#efe6d2')), 0, 0.762, 0);
  const vase = lathe([[0, 0], [0.05, 0], [0.065, 0.06], [0.04, 0.16], [0.03, 0.2], [0.038, 0.22], [0, 0.22]], M.ceramic('#e8f0f0'), 24);
  at(g, vase, 0, 0.764, 0);
  addFlowers(g, 0, 0.97, 0, 5, ['#f2c94c', '#ffffff', '#e8735a'], 3);
  const bowl = lathe([[0, 0], [0.06, 0.005], [0.12, 0.06], [0.115, 0.065], [0.055, 0.012], [0, 0.012]], M.ceramic('#2f5d7a'), 24);
  at(g, bowl, 0.55, 0.764, 0.1);
  for (let i = 0; i < 4; i++) at(g, sphere(0.035, M.paint('#f2c94c', 0.5), 12, 10), 0.55 + Math.cos(i * 1.6) * 0.05, 0.81, 0.1 + Math.sin(i * 1.6) * 0.05).scale.set(1, 0.85, 1.2);
  return g;
};

B.side_table = () => {
  const g = new THREE.Group();
  const wood = M.wood('#8a5a35');
  at(g, cyl(0.22, 0.22, 0.035, wood, 32), 0, 0.53, 0);
  at(g, cyl(0.025, 0.035, 0.45, wood, 14), 0, 0.3, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    rod(g, [0, 0.12, 0], [Math.cos(a) * 0.18, 0.01, Math.sin(a) * 0.18], 0.016, wood, 8);
  }
  const mug = lathe([[0, 0], [0.034, 0], [0.037, 0.085], [0.033, 0.085], [0.03, 0.008], [0, 0.008]], M.ceramic('#e8735a'), 20);
  at(g, mug, 0.05, 0.548, 0.02);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.006, 8, 16), M.ceramic('#e8735a')), 0.088, 0.59, 0.02);
  return g;
};

B.desk = () => {
  const g = new THREE.Group();
  const wood = M.wood('#6b4529', 0.55), brass = M.metal('#c8a24a');
  at(g, rbox(1.3, 0.04, 0.62, 0.012, wood), 0, 0.76, 0);
  at(g, rbox(0.42, 0.7, 0.58, 0.012, wood), 0.42, 0.37, 0); // drawer pedestal
  for (let i = 0; i < 2; i++) {
    at(g, rbox(0.38, 0.3, 0.02, 0.008, M.wood('#7b5233', 0.55)), 0.42, 0.21 + i * 0.33, 0.29);
    at(g, cyl(0.012, 0.012, 0.03, brass, 12), 0.42, 0.24 + i * 0.33, 0.31, Math.PI / 2, 0, 0);
  }
  for (const sz of [-1, 1]) at(g, rbox(0.05, 0.74, 0.05, 0.01, wood), -0.6, 0.37, sz * 0.26);
  at(g, rbox(0.05, 0.05, 0.5, 0.01, wood), -0.6, 0.12, 0);
  at(g, box(0.55, 0.004, 0.36, M.paint('#3f6b4a', 0.9)), -0.1, 0.782, 0.05);
  at(g, box(0.2, 0.002, 0.27, M.paint('#f6efdc', 0.9)), -0.12, 0.786, 0.06, 0, 0.15, 0);
  const cup = cyl(0.032, 0.03, 0.1, M.ceramic('#c46a44'), 16);
  at(g, cup, 0.45, 0.83, -0.18);
  for (let i = 0; i < 3; i++) rod(g, [0.45, 0.8, -0.18], [0.44 + i * 0.012, 0.93, -0.19 + i * 0.01], 0.004, M.paint(['#e2b85c', '#2f5d7a', '#c8443a'][i], 0.6), 6);
  bookRow(g, 0.2, 0.36, 0.78, 0.18, 11, { maxH: 0.22, lean: false });
  return g;
};

B.bookshelf = () => {
  const g = new THREE.Group();
  const wood = M.wood('#8a5a35', 0.6);
  const W = 1.4, H = 1.9, D = 0.34;
  for (const s of [-1, 1]) at(g, rbox(0.04, H, D, 0.01, wood), s * (W / 2 - 0.02), H / 2, 0);
  at(g, rbox(W, 0.04, D + 0.02, 0.01, wood), 0, H - 0.02, 0);
  at(g, box(W - 0.06, H - 0.06, 0.015, M.wood('#7b4f2e', 0.7)), 0, H / 2, -D / 2 + 0.008);
  at(g, rbox(W - 0.04, 0.08, D, 0.01, wood), 0, 0.04, 0);
  const shelves = [0.08, 0.44, 0.8, 1.16, 1.52];
  shelves.forEach((y, i) => {
    at(g, box(W - 0.08, 0.025, D - 0.02, wood), 0, y + 0.012, 0);
    if (i === 2) { // a jar and a little plant share this shelf
      bookRow(g, -W / 2 + 0.06, 0.15, y + 0.025, D * 0.8, 100 + i);
      const jar = cyl(0.06, 0.06, 0.16, M.glass('#cfe8e0', 0.35), 18);
      at(g, jar, 0.32, y + 0.105, 0);
      for (let k = 0; k < 6; k++) at(g, sphere(0.018, M.paint(['#e8735a', '#3f8f8a', '#e2b85c'][k % 3], 0.4), 8, 6), 0.3 + (k % 3) * 0.02, y + 0.05 + Math.floor(k / 3) * 0.03, (k % 2) * 0.02);
      at(g, cyl(0.062, 0.062, 0.02, M.wood('#c9ab86'), 18), 0.32, y + 0.195, 0);
    } else if (i === 4) {
      bookRow(g, -W / 2 + 0.06, 0.25, y + 0.025, D * 0.8, 100 + i);
      const pot = lathe([[0, 0], [0.05, 0], [0.06, 0.09], [0.065, 0.1], [0, 0.1]], M.terracotta(), 18);
      at(g, pot, 0.45, y + 0.025, 0);
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * Math.PI * 2;
        const lf = sphere(0.05, M.leaf('#4f8a46'), 10, 6); lf.scale.set(0.35, 0.12, 1);
        at(g, lf, 0.45 + Math.cos(a) * 0.04, y + 0.14, Math.sin(a) * 0.04, 0.5, -a + Math.PI / 2, 0);
      }
    } else {
      bookRow(g, -W / 2 + 0.06, W / 2 - 0.06, y + 0.025, D * 0.8, 100 + i);
    }
  });
  return g;
};

B.wardrobe = () => {
  const g = new THREE.Group();
  const paint = M.paint('#7fb3a3', 0.5), trim = M.paint('#e9e2d0', 0.5), brass = M.metal('#c8a24a');
  const W = 1.3, H = 2.0, D = 0.6;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) at(g, sphere(0.04, M.wood('#6b4529'), 12, 8), sx * (W / 2 - 0.08), 0.03, sz * (D / 2 - 0.08)).scale.set(1, 0.8, 1);
  at(g, rbox(W, 0.1, D, 0.02, trim), 0, 0.1, 0);
  at(g, rbox(W - 0.04, H - 0.26, D - 0.04, 0.02, paint), 0, 0.15 + (H - 0.26) / 2, 0);
  at(g, rbox(W + 0.06, 0.07, D + 0.06, 0.02, trim), 0, H - 0.08, 0);
  at(g, rbox(W + 0.02, 0.04, D + 0.02, 0.015, trim), 0, H - 0.135, 0);
  for (const s of [-1, 1]) {
    const door = rbox(W / 2 - 0.05, H - 0.34, 0.03, 0.012, paint);
    at(g, door, s * (W / 4 - 0.005), 0.17 + (H - 0.34) / 2, D / 2 - 0.01);
    at(g, rbox(W / 2 - 0.2, 0.75, 0.015, 0.01, M.paint('#8fc0b0', 0.5)), s * (W / 4 - 0.005), 1.35, D / 2 + 0.008);
    at(g, rbox(W / 2 - 0.2, 0.5, 0.015, 0.01, M.paint('#8fc0b0', 0.5)), s * (W / 4 - 0.005), 0.6, D / 2 + 0.008);
    at(g, sphere(0.025, brass, 14, 10), s * 0.06, 1.0, D / 2 + 0.03);
  }
  return g;
};

B.chest = () => {
  const g = new THREE.Group();
  const wood = M.wood('#8a5a35', 0.65), iron = M.iron(), brass = M.metal('#c8a24a');
  at(g, rbox(0.85, 0.36, 0.42, 0.02, wood), 0, 0.2, 0);
  const lid = cyl(0.21, 0.21, 0.85, wood, 24, false);
  lid.scale.set(1, 1, 0.45);
  at(g, lid, 0, 0.38, 0, 0, 0, Math.PI / 2).scale.set(0.45, 1, 1);
  for (const x of [-0.3, 0.3]) {
    at(g, box(0.04, 0.37, 0.43, iron), x, 0.2, 0);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.012, 6, 24, Math.PI), iron);
    band.scale.set(1, 0.45, 1);
    at(g, band, x, 0.38, 0, 0, Math.PI / 2, 0);
  }
  at(g, rbox(0.07, 0.09, 0.02, 0.008, brass), 0, 0.36, 0.215);
  for (const s of [-1, 1]) at(g, new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.008, 8, 16, Math.PI), iron), s * 0.43, 0.27, 0, Math.PI, Math.PI / 2, 0);
  return g;
};

B.floor_lamp = () => {
  const g = new THREE.Group();
  const brass = M.metal('#c8a24a', 0.3);
  at(g, cyl(0.15, 0.17, 0.035, brass, 32), 0, 0.018, 0);
  at(g, cyl(0.012, 0.012, 1.35, brass, 12), 0, 0.7, 0);
  at(g, sphere(0.025, brass, 12, 10), 0, 0.6, 0);
  at(g, cyl(0.16, 0.24, 0.3, M.shade('#f1e6cf'), 32, true), 0, 1.48, 0);
  at(g, sphere(0.04, M.glow('#ffd79a', 2)), 0, 1.42, 0);
  const anchor = new THREE.Object3D(); anchor.position.set(0, 1.4, 0); g.add(anchor);
  g.userData.lightAnchor = anchor;
  return g;
};

B.table_lamp = () => {
  const g = new THREE.Group();
  const wood = M.wood('#c9ab86');
  at(g, rbox(0.42, 0.5, 0.38, 0.015, wood), 0, 0.27, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) at(g, cyl(0.015, 0.02, 0.04, M.wood('#8a6a48'), 8), sx * 0.17, 0.0, sz * 0.15).position.y = 0.02;
  at(g, rbox(0.36, 0.14, 0.015, 0.006, M.wood('#b89870')), 0, 0.42, 0.19);
  at(g, sphere(0.016, M.metal('#c8a24a'), 10, 8), 0, 0.42, 0.205);
  const base = lathe([[0, 0], [0.05, 0], [0.08, 0.06], [0.085, 0.12], [0.06, 0.18], [0.025, 0.21], [0.02, 0.24], [0, 0.24]], M.ceramic('#3f8f8a'), 28);
  at(g, base, 0, 0.52, 0);
  at(g, cyl(0.006, 0.006, 0.08, M.metal('#c8a24a'), 8), 0, 0.8, 0);
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 0.17, 14, 1, true), M.shade('#f4ead6'));
  shade.material.flatShading = true;
  at(g, shade, 0, 0.86, 0);
  at(g, sphere(0.03, M.glow('#ffd79a', 2)), 0, 0.82, 0);
  const anchor = new THREE.Object3D(); anchor.position.set(0, 0.82, 0); g.add(anchor);
  g.userData.lightAnchor = anchor;
  return g;
};

B.wall_sconce = () => {
  const g = new THREE.Group();
  const iron = M.iron(), brass = M.metal('#b89242', 0.4);
  const zb = -0.25 + 0.01;
  at(g, rbox(0.1, 0.2, 0.02, 0.008, iron), 0, 1.78, zb);
  rod(g, [0, 1.84, zb], [0, 1.84, zb + 0.18], 0.008, iron);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.006, 6, 16, Math.PI), iron), 0, 1.78, zb + 0.06, 0, Math.PI / 2, Math.PI / 2);
  const lz = zb + 0.18;
  at(g, cyl(0.004, 0.004, 0.05, iron, 6), 0, 1.81, lz);
  at(g, cyl(0.02, 0.07, 0.06, brass, 16), 0, 1.76, lz);
  at(g, cyl(0.06, 0.06, 0.15, M.glass('#fff4dc', 0.25), 16, true), 0, 1.655, lz);
  for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2 + Math.PI / 4; at(g, cyl(0.004, 0.004, 0.15, brass, 6), Math.cos(a) * 0.062, 1.655, lz + Math.sin(a) * 0.062); }
  at(g, cyl(0.07, 0.065, 0.025, brass, 16), 0, 1.57, lz);
  at(g, sphere(0.028, M.glow('#ffc26a', 2.4), 12, 10), 0, 1.65, lz).scale.set(1, 1.4, 1);
  const anchor = new THREE.Object3D(); anchor.position.set(0, 1.65, lz); g.add(anchor);
  g.userData.lightAnchor = anchor;
  return g;
};

function leafShape(len, wid, splits = 0) {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(wid * 0.6, len * 0.05, wid * 0.55, len * 0.7, 0, len);
  s.bezierCurveTo(-wid * 0.55, len * 0.7, -wid * 0.6, len * 0.05, 0, 0);
  if (splits) {
    for (let i = 0; i < splits; i++) { // monstera-style slits as holes
      const y = len * (0.25 + i * 0.5 / splits);
      for (const side of [-1, 1]) {
        const h = new THREE.Path();
        h.moveTo(side * wid * 0.1, y);
        h.lineTo(side * wid * 0.42, y + len * 0.06);
        h.lineTo(side * wid * 0.42, y + len * 0.085);
        h.lineTo(side * wid * 0.1, y + len * 0.03);
        h.lineTo(side * wid * 0.1, y);
        s.holes.push(h);
      }
    }
  }
  return s;
}

B.plant_monstera = () => {
  const g = new THREE.Group();
  const pot = lathe([[0, 0], [0.16, 0], [0.2, 0.3], [0.22, 0.32], [0.22, 0.35], [0, 0.35]], M.terracotta(), 32);
  g.add(pot);
  at(g, cyl(0.2, 0.2, 0.01, M.paint('#4a3426', 1), 24), 0, 0.33, 0);
  const r = rng(42);
  const leafGeo = new THREE.ShapeGeometry(leafShape(0.42, 0.34, 3), 6);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + r() * 0.4, tilt = 0.6 + r() * 0.5, h = 0.55 + r() * 0.4;
    const tip = [Math.cos(a) * 0.22, h, Math.sin(a) * 0.22];
    rod(g, [0, 0.34, 0], tip, 0.008, M.leaf('#3f6b34'), 6);
    const leaf = new THREE.Mesh(leafGeo, M.leaf(i % 2 ? '#2f6b3a' : '#3a7a44'));
    const holder = new THREE.Group();
    holder.position.set(...tip);
    holder.rotation.y = -a + Math.PI / 2;
    leaf.rotation.x = -tilt;
    holder.add(leaf);
    g.add(holder);
  }
  return g;
};

B.plant_palm = () => {
  const g = new THREE.Group();
  const t = weaveTex();
  const basket = cyl(0.15, 0.12, 0.26, t ? M.tex('basket', t, { color: '#c9a46a' }) : M.paint('#c9a46a', 0.9), 24);
  at(g, basket, 0, 0.13, 0);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.012, 8, 32), M.paint('#b08a52', 0.9)), 0, 0.26, 0, Math.PI / 2, 0, 0);
  const frond = new THREE.Shape();
  const L = 0.42, n = 12;
  frond.moveTo(0, 0);
  for (let i = 1; i <= n; i++) { const y = (i / n) * L, w = 0.12 * Math.sin((i / n) * Math.PI) + 0.01; frond.lineTo(w, y - L / n * 0.5); frond.lineTo(0.01, y); }
  for (let i = n; i >= 1; i--) { const y = (i / n) * L, w = 0.12 * Math.sin((i / n) * Math.PI) + 0.01; frond.lineTo(-0.01, y); frond.lineTo(-w, y - L / n * 0.5); }
  frond.lineTo(0, 0);
  const fg = new THREE.ShapeGeometry(frond);
  const r = rng(9);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + r() * 0.3, h = 0.6 + r() * 0.45;
    const top = [Math.cos(a) * 0.08, h, Math.sin(a) * 0.08];
    rod(g, [0, 0.25, 0], top, 0.007, M.leaf('#5a7a3a'), 6);
    const holder = new THREE.Group(); holder.position.set(...top); holder.rotation.y = -a + Math.PI / 2;
    const f = new THREE.Mesh(fg, M.leaf(i % 2 ? '#4f8a3a' : '#5f9a46'));
    f.rotation.x = -(0.9 + r() * 0.5);
    holder.add(f); g.add(holder);
  }
  return g;
};

B.plant_succulents = () => {
  const g = new THREE.Group();
  const wood = M.wood('#c9ab86', 0.8);
  for (let i = 0; i < 3; i++) at(g, rbox(0.42, 0.04, 0.3, 0.008, wood), 0, 0.02 + i * 0.06, 0).scale.set(1, 1, i === 1 ? 0.0001 + 1 : 1);
  for (const s of [-1, 1]) at(g, rbox(0.02, 0.16, 0.3, 0.006, wood), s * 0.2, 0.08, 0);
  const pots = [[-0.12, '#f4f1ea'], [0, '#c46a44'], [0.12, '#9ccfc0']];
  pots.forEach(([x, c], i) => {
    const pot = lathe([[0, 0], [0.04, 0], [0.05, 0.08], [0, 0.08]], i === 1 ? M.terracotta() : M.ceramic(c), 18);
    at(g, pot, x, 0.16, 0);
    if (i === 1) { // tiny cactus with a pink flower
      const cac = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.07, 6, 12), M.paint('#4f8a46', 0.6));
      at(g, cac, x, 0.3, 0);
      at(g, sphere(0.014, M.paint('#f28ab2', 0.6), 10, 8), x, 0.36, 0);
    } else { // echeveria rosette
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2, ring = k % 2;
        const lf = sphere(0.025, M.paint(c === '#f4f1ea' ? '#8fb8a0' : '#9fb87a', 0.5), 10, 6);
        lf.scale.set(0.5, 0.35, 1);
        at(g, lf, x + Math.cos(a) * (0.02 + ring * 0.012), 0.255 + ring * 0.01, Math.sin(a) * (0.02 + ring * 0.012), 0.5, -a + Math.PI / 2, 0);
      }
    }
  });
  return g;
};

B.fish_tank = (ctx) => {
  const g = new THREE.Group();
  const wood = M.wood('#5a3a22', 0.55), trim = M.paint('#1f2326', 0.5);
  const W = 1.36, D = 0.42;
  at(g, rbox(W, 0.72, D + 0.04, 0.015, wood), 0, 0.36, 0);
  for (const s of [-1, 1]) {
    at(g, rbox(W / 2 - 0.05, 0.6, 0.02, 0.008, M.wood('#6b4529', 0.55)), s * (W / 4), 0.37, D / 2 + 0.02);
    at(g, cyl(0.01, 0.01, 0.08, M.metal('#c8a24a'), 8), s * 0.06, 0.45, D / 2 + 0.04);
  }
  const ty = 0.72, TH = 0.46;
  at(g, box(W - 0.04, 0.03, D, trim), 0, ty + 0.015, 0);
  at(g, box(W - 0.04, 0.03, D, trim), 0, ty + TH, 0);
  at(g, box(W - 0.2, 0.012, 0.05, M.glow('#dff6ff', 1.2)), 0, ty + TH - 0.022, 0);
  const sand = box(W - 0.08, 0.05, D - 0.04, sandTex() ? M.tex('sand', sandTex()) : M.paint('#e6d3a3', 0.95));
  at(g, sand, 0, ty + 0.055, 0);
  const water = box(W - 0.08, TH - 0.1, D - 0.04, M.glass('#68c0d8', 0.16));
  water.renderOrder = 2;
  at(g, water, 0, ty + 0.03 + (TH - 0.1) / 2 + 0.03, 0);
  const glass = box(W - 0.04, TH - 0.03, D, M.glass('#e8fbff', 0.12));
  glass.renderOrder = 3; glass.castShadow = false;
  at(g, glass, 0, ty + 0.03 + (TH - 0.03) / 2, 0);
  const r = rng(5);
  for (let i = 0; i < 26; i++) {
    const p = sphere(0.012 + r() * 0.014, M.paint(['#d8d0c0', '#8a8f96', '#c46a44', '#e8dcc0', '#5f7a8a'][i % 5], 0.6), 8, 6);
    at(g, p, (r() - 0.5) * (W - 0.15), ty + 0.085, (r() - 0.5) * (D - 0.1)).scale.y = 0.6;
  }
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.08, 0), M.paint('#7a7f86', 0.9));
  at(g, rock, 0.42, ty + 0.12, -0.05).scale.set(1.3, 0.9, 0.8);
  const weeds = [];
  for (let i = 0; i < 7; i++) {
    const h = 0.18 + r() * 0.16;
    const geo = new THREE.PlaneGeometry(0.03, h, 1, 6); geo.translate(0, h / 2, 0);
    const wd = new THREE.Mesh(geo, M.leaf(i % 2 ? '#3f8f4a' : '#5aa65a'));
    at(g, wd, -0.55 + r() * 0.3 + (i > 3 ? 0.75 : 0), ty + 0.08, (r() - 0.5) * 0.2, 0, r() * Math.PI, 0);
    wd.userData.phase = r() * 6;
    weeds.push(wd);
  }
  const bubbles = [];
  for (let i = 0; i < 8; i++) {
    const b = sphere(0.007, M.glass('#ffffff', 0.5), 8, 6);
    at(g, b, 0.45, ty + 0.1 + i * 0.04, -0.06);
    b.userData.off = i * 0.04;
    bubbles.push(b);
  }
  const swimmers = [];
  const fish = (ctx.caughtFish || []).slice(0, 8);
  fish.forEach((f, i) => {
    const m = fishModel(f);
    const avg = (f.size[0] + f.size[1]) / 2;
    const len = 0.07 + 0.09 * Math.min(1, avg / 70);
    m.scale.setScalar(len);
    const holder = new THREE.Group();
    holder.add(m);
    g.add(holder);
    swimmers.push({ holder, model: m, rx: 0.42 - (i % 3) * 0.06, rz: 0.08 + (i % 2) * 0.04, y: ty + 0.15 + ((i * 0.37) % 1) * (TH - 0.25),
      speed: 0.35 + ((i * 0.61) % 1) * 0.35, phase: i * 1.7, dir: i % 2 ? 1 : -1 });
  });
  g.userData.update = (t) => {
    for (const s of swimmers) {
      const a = s.phase + t * s.speed * s.dir;
      const x = Math.cos(a) * s.rx, z = Math.sin(a) * s.rz;
      const dx = -Math.sin(a) * s.rx * s.dir, dz = Math.cos(a) * s.rz * s.dir;
      s.holder.position.set(x, s.y + Math.sin(t * 0.8 + s.phase) * 0.02, z);
      s.holder.rotation.y = Math.atan2(dx, dz);
      if (s.model.userData.tail) animateFish(s.model, t + s.phase, 0.7, 8);
    }
    for (const w of weeds) w.rotation.z = Math.sin(t * 1.2 + w.userData.phase) * 0.12;
    for (const b of bubbles) {
      const k = ((t * 0.12 + b.userData.off) % 0.34);
      b.position.y = ty + 0.1 + k;
      b.position.x = 0.45 + Math.sin(t * 3 + b.userData.off * 40) * 0.006;
    }
  };
  return g;
};

B.clock = () => {
  const g = new THREE.Group();
  const wood = M.wood('#8a5a35', 0.5), brass = M.metal('#c8a24a', 0.3);
  const y = 1.72, z = -0.25 + 0.04;
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.018, 10, 40), wood), 0, y, z);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const sp = cyl(0.009, 0.009, 0.25, wood, 8);
    at(g, sp, Math.cos(a) * 0.17, y + Math.sin(a) * 0.17, z, 0, 0, a + Math.PI / 2);
    const knob = lathe([[0, 0], [0.012, 0], [0.016, 0.03], [0.01, 0.05], [0, 0.055]], wood, 10);
    at(g, knob, Math.cos(a) * 0.29, y + Math.sin(a) * 0.29, z, 0, 0, a - Math.PI / 2);
  }
  const face = cyl(0.135, 0.135, 0.02, clockFaceTex() ? new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 }) : M.paint('#f6efdc', 0.6), 40);
  if (clockFaceTex()) face.material = [M.paint('#f6efdc', 0.6), M.tex('clockface', clockFaceTex(), { roughness: 0.6 }), M.paint('#f6efdc', 0.6)];
  at(g, face, 0, y, z + 0.01, Math.PI / 2, 0, 0);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.138, 0.01, 8, 40), brass), 0, y, z + 0.02);
  const hourG = new THREE.Group(), minG = new THREE.Group();
  hourG.position.set(0, y, z + 0.025); minG.position.set(0, y, z + 0.028);
  at(hourG, box(0.012, 0.07, 0.004, M.paint('#1f1f1f', 0.5)), 0, 0.03, 0);
  at(minG, box(0.008, 0.105, 0.004, M.paint('#1f1f1f', 0.5)), 0, 0.048, 0);
  g.add(hourG, minG);
  at(g, sphere(0.01, brass, 8, 6), 0, y, z + 0.032);
  g.userData.update = () => {
    const d = new Date();
    const m = d.getMinutes() + d.getSeconds() / 60, h = (d.getHours() % 12) + m / 60;
    minG.rotation.z = -(m / 60) * Math.PI * 2;
    hourG.rotation.z = -(h / 12) * Math.PI * 2;
  };
  g.userData.update(0);
  return g;
};

// the cottage floorboards sit at y = 0.012, so rugs lie on top of that (they used to share its height and flicker)
const RUG_Y = 0.014;
function rugBase(w, d, mat) {
  const m = box(w, 0.012, d, mat);
  m.position.y = RUG_Y + 0.006;
  return m;
}

B.rug_stripe = () => {
  const g = new THREE.Group();
  const W = 1.8, D = 1.3;
  const t = rugStripeTex();
  const top = t ? M.tex('rugStripe', t, { roughness: 1 }) : M.fabric('#ead9b8');
  const side = M.fabric('#ead9b8');
  const rug = rugBase(W, D, [side, side, top, side, side, side]);
  g.add(rug);
  for (const s of [-1, 1]) for (let i = 0; i < 18; i++) at(g, box(0.012, 0.006, 0.05, M.paint('#efe6d2', 1)), s * (W / 2 + 0.02), RUG_Y + 0.004, -D / 2 + 0.05 + i * ((D - 0.1) / 17), 0, Math.PI / 2, 0);
  return g;
};

B.rug_round = () => {
  const g = new THREE.Group();
  const t = rugRoundTex();
  const top = t ? M.tex('rugRound', t, { roughness: 1 }) : M.fabric('#c9b48a');
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.94, 0.94, 0.014, 64), [M.fabric('#c9b48a'), top, M.fabric('#c9b48a')]);
  m.position.y = RUG_Y + 0.007;
  g.add(m);
  return g;
};

B.rug_wave = () => {
  const g = new THREE.Group();
  const t = rugWaveTex();
  const top = t ? M.tex('rugWave', t, { roughness: 1 }) : M.fabric('#26365c');
  const side = M.fabric('#26365c');
  g.add(rugBase(2.8, 1.85, [side, side, top, side, side, side]));
  return g;
};

function painting(kind, w, h, frameColor, y) {
  const g = new THREE.Group();
  const z = -0.25 + 0.025;
  const fm = M.wood(frameColor, 0.45);
  const f = 0.045;
  at(g, rbox(w + 2 * f, f, 0.04, 0.01, fm), 0, y + h / 2 + f / 2, z);
  at(g, rbox(w + 2 * f, f, 0.04, 0.01, fm), 0, y - h / 2 - f / 2, z);
  at(g, rbox(f, h, 0.04, 0.01, fm), -w / 2 - f / 2, y, z);
  at(g, rbox(f, h, 0.04, 0.01, fm), w / 2 + f / 2, y, z);
  const t = paintingTex(kind);
  const canvasMat = t ? M.tex(`paint_${kind}`, t, { roughness: 0.75 }) : M.paint('#d9c8a8', 0.8);
  at(g, box(w, h, 0.012, [M.paint('#e8dcc0'), M.paint('#e8dcc0'), M.paint('#e8dcc0'), M.paint('#e8dcc0'), canvasMat, M.paint('#e8dcc0')]), 0, y, z - 0.006);
  return g;
}

B.painting_sunset = () => painting('sunset', 0.82, 0.59, '#c9a24a', 1.5);
B.painting_lighthouse = () => painting('lighthouse', 0.82, 0.59, '#e9e2d0', 1.5);
B.painting_fish = () => painting('fish', 0.36, 0.36, '#2f4a6b', 1.55);

B.trophy_plaque = (ctx) => {
  const g = new THREE.Group();
  const z = -0.25;
  const s = new THREE.Shape();
  const w = 0.42, h = 0.24;
  s.moveTo(-w, -h); s.lineTo(w, -h); s.lineTo(w, h * 0.5);
  s.quadraticCurveTo(w, h, w * 0.6, h); s.quadraticCurveTo(0, h * 1.5, -w * 0.6, h);
  s.quadraticCurveTo(-w, h, -w, h * 0.5); s.lineTo(-w, -h);
  const board = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 0.025, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.012, bevelSegments: 3 }), M.wood('#5a3a22', 0.4));
  at(g, board, 0, 1.55, z + 0.002);
  const hv = ctx.heaviest;
  if (hv?.fish) {
    const m = fishModel(hv.fish);
    m.scale.setScalar(0.6);
    if (m.userData.tail) animateFish(m, 0.3, 0.6);
    at(g, m, 0, 1.58, z + 0.1, 0, Math.PI / 2, 0);
  }
  const text = hv?.fish ? hv.fish.name : 'Your best catch';
  const sub = hv?.fish ? (hv.kg < 1 ? `${Math.max(1, Math.round(hv.kg * 1000))} g` : `${hv.kg.toFixed(2)} kg`) : 'goes here';
  const lt = labelTex(text, sub);
  const plate = rbox(0.3, 0.075, 0.008, 0.003, lt ? M.metal('#c8a24a', 0.35) : M.metal('#c8a24a', 0.35));
  at(g, plate, 0, 1.37, z + 0.045);
  if (lt) at(g, new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.068), new THREE.MeshStandardMaterial({ map: lt, roughness: 0.4, metalness: 0.6 })), 0, 1.37, z + 0.05);
  return g;
};

B.shell_shelf = () => {
  const g = new THREE.Group();
  const wood = M.wood('#d7c3a4', 0.6), zb = -0.25;
  for (const y of [1.25, 1.55]) {
    at(g, rbox(0.86, 0.025, 0.15, 0.008, wood), 0, y, zb + 0.075);
    for (const x of [-0.32, 0.32]) at(g, rbox(0.02, 0.08, 0.1, 0.005, M.iron()), x, y - 0.05, zb + 0.05);
  }
  // lower shelf: conch, scallop, sea glass
  const conch = lathe([[0, 0], [0.04, 0.02], [0.05, 0.06], [0.035, 0.1], [0.015, 0.13], [0, 0.14]], M.ceramic('#f3d6c4'), 16);
  at(g, conch, -0.28, 1.31, zb + 0.08, 0, 0, Math.PI / 2 - 0.3);
  const scallop = new THREE.Mesh(new THREE.CircleGeometry(0.06, 14, 0, Math.PI), M.ceramic('#f2b38a'));
  scallop.material = M.leaf('#f2b38a');
  at(g, scallop, 0, 1.265, zb + 0.08, -0.2, 0, 0);
  for (let i = 0; i < 4; i++) at(g, rbox(0.03, 0.018, 0.025, 0.008, M.glass(['#7fd1b9', '#9fc8e8', '#d4f0e0', '#6fb3a0'][i], 0.7)), 0.16 + i * 0.045, 1.272, zb + 0.08);
  // upper shelf: starfish, sand jar, sand dollar
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2, r = i % 2 ? 0.022 : 0.06;
    if (i === 0) star.moveTo(Math.cos(a) * r, Math.sin(a) * r); else star.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const sf = new THREE.Mesh(new THREE.ExtrudeGeometry(star, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2 }), M.paint('#e8834a', 0.8));
  at(g, sf, -0.25, 1.63, zb + 0.06, -0.15, 0, 0.2);
  const jar = cyl(0.045, 0.045, 0.12, M.glass('#e8f4f0', 0.35), 18);
  at(g, jar, 0.05, 1.325, zb + 0.08).position.y = 1.625;
  at(g, cyl(0.04, 0.04, 0.05, M.paint('#e6d3a3', 0.95), 18), 0.05, 1.59, zb + 0.08);
  at(g, cyl(0.047, 0.047, 0.018, M.wood('#c9ab86'), 18), 0.05, 1.694, zb + 0.08);
  const dollar = cyl(0.045, 0.045, 0.008, M.ceramic('#efe6d2'), 24);
  at(g, dollar, 0.27, 1.6, zb + 0.06, Math.PI / 2 - 0.25, 0, 0);
  return g;
};

/**
 * A speaker driver facing +z: chrome ring, rubber surround, a cone that moves in and out,
 * dust cap. Returns { group, cone } so pulse() can push the cone with the kick drum.
 */
function driver(r, coneColor = '#2b2826') {
  const group = new THREE.Group();
  at(group, new THREE.Mesh(new THREE.TorusGeometry(r * 1.06, r * 0.07, 10, 40), M.metal('#c9c9cc', 0.3)), 0, 0, 0.004);
  at(group, new THREE.Mesh(new THREE.TorusGeometry(r * 0.93, r * 0.09, 10, 40), M.paint('#151413', 0.95)), 0, 0, 0);
  const cone = new THREE.Group();
  const shell = lathe([[r * 0.86, 0], [r * 0.6, -r * 0.18], [r * 0.3, -r * 0.3], [0.001, -r * 0.33]], M.paint(coneColor, 0.8), 36);
  shell.rotation.x = -Math.PI / 2;
  cone.add(shell);
  at(cone, sphere(r * 0.28, M.paint('#1d1b1a', 0.45), 18, 10), 0, 0, -r * 0.2).scale.set(1, 1, 0.55);
  group.add(cone);
  return { group, cone };
}

/** A glowing strip whose colour and brightness follow the beat. */
function beatLight(w, h, d) {
  const mat = new THREE.MeshStandardMaterial({ color: '#ffb35a', emissive: '#ffb35a', emissiveIntensity: 0.4, roughness: 0.5 });
  return { mesh: box(w, h, d, mat), mat };
}
const BEAT_COLS = ['#ff5fa2', '#5fd0ff', '#ffd25f', '#8f7bff', '#5fffb0'];

B.speaker = () => {
  const g = new THREE.Group();
  const walnut = M.wood('#5e3b22', 0.45), baffle = M.paint('#1f1d1c', 0.8);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) at(g, cyl(0.018, 0.022, 0.04, M.metal('#b8b8bb', 0.3), 12), sx * 0.15, 0.02, sz * 0.12);
  at(g, rbox(0.4, 0.86, 0.34, 0.03, walnut), 0, 0.47, 0);
  at(g, rbox(0.34, 0.8, 0.02, 0.012, baffle), 0, 0.47, 0.163);
  const woof = driver(0.12);
  woof.group.position.set(0, 0.33, 0.174);
  g.add(woof.group);
  const mid = driver(0.06);
  mid.group.position.set(0, 0.6, 0.174);
  g.add(mid.group);
  const tw = new THREE.Group();
  tw.position.set(0, 0.76, 0.174);
  at(tw, new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.007, 8, 24), M.metal('#d8d2c4', 0.25)), 0, 0, 0);
  at(tw, sphere(0.024, M.metal('#e8e2d4', 0.2), 16, 10), 0, 0, -0.004).scale.set(1, 1, 0.45);
  g.add(tw);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.008, 8, 20), M.paint('#0d0d0d', 0.9)), 0.11, 0.13, 0.174);
  const strip = beatLight(0.34, 0.018, 0.02);
  at(g, strip.mesh, 0, 0.065, 0.165);
  g.userData.musicSource = true;
  let hue = 0, lastKick = 0;
  g.userData.pulse = (level = 0, kick = 0) => {
    const l = Math.max(0, Math.min(1, level)), k = Math.max(0, Math.min(1, kick));
    woof.cone.position.z = k * 0.026 + l * 0.004;
    woof.group.scale.setScalar(1 + k * 0.035);
    mid.cone.position.z = l * 0.008 + k * 0.006;
    tw.scale.setScalar(1 + l * 0.03);
    if (k > 0.9 && lastKick <= 0.9) { hue = (hue + 1) % BEAT_COLS.length; strip.mat.color.set(BEAT_COLS[hue]); strip.mat.emissive.set(BEAT_COLS[hue]); }
    lastKick = k;
    strip.mat.emissiveIntensity = l > 0.01 ? 0.5 + k * 3 : 0.15;
  };
  return g;
};

B.subwoofer = () => {
  const g = new THREE.Group();
  const black = M.paint('#1b1a1a', 0.7), trim = M.metal('#9fa2a6', 0.35);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) at(g, cyl(0.03, 0.035, 0.04, M.paint('#0f0f0f', 0.8), 14), sx * 0.17, 0.02, sz * 0.17);
  const cab = new THREE.Group();
  g.add(cab);
  at(cab, rbox(0.46, 0.46, 0.46, 0.035, black), 0, 0.27, 0);
  at(cab, rbox(0.42, 0.42, 0.01, 0.02, M.paint('#262423', 0.9)), 0, 0.27, 0.231);
  const sub = driver(0.17, '#1e1d1c');
  sub.group.position.set(0, 0.27, 0.238);
  cab.add(sub.group);
  for (const [x, y] of [[-0.18, 0.09], [0.18, 0.09], [-0.18, 0.45], [0.18, 0.45]]) at(cab, sphere(0.009, trim, 8, 6), x, y, 0.238);
  const ring = beatLight(0.44, 0.012, 0.44);
  at(cab, ring.mesh, 0, 0.044, 0);
  g.userData.musicSource = true;
  let hue = 0, lastKick = 0;
  g.userData.pulse = (level = 0, kick = 0, bass = 0) => {
    const k = Math.max(0, Math.min(1, kick)), b = Math.max(0, Math.min(1, bass)), l = Math.max(0, Math.min(1, level));
    // big slow excursion: the cone throws out on every kick, the cabinet shivers a little
    sub.cone.position.z = k * 0.05 + b * 0.012;
    sub.group.scale.setScalar(1 + k * 0.04);
    cab.position.y = k * 0.004;
    cab.scale.set(1 + k * 0.006, 1, 1 + k * 0.006);
    if (k > 0.9 && lastKick <= 0.9) { hue = (hue + 1) % BEAT_COLS.length; ring.mat.color.set(BEAT_COLS[hue]); ring.mat.emissive.set(BEAT_COLS[hue]); }
    lastKick = k;
    ring.mat.emissiveIntensity = l > 0.01 ? 0.3 + k * 2.6 + b : 0.1;
  };
  return g;
};

/** The portable boombox: carry it anywhere, put it down, party on the beach. */
B.boombox = () => {
  const g = new THREE.Group();
  const body = M.paint('#e8735a', 0.45), dark = M.paint('#1f1d1c', 0.8), chrome = M.metal('#d4d4d8', 0.25);
  const shell = new THREE.Group(); g.add(shell);
  at(shell, rbox(0.56, 0.3, 0.17, 0.05, body), 0, 0.17, 0);
  at(shell, rbox(0.5, 0.2, 0.01, 0.02, dark), 0, 0.165, 0.086);
  const drivers = [];
  for (const sx of [-1, 1]) {
    const d = driver(0.07);
    d.group.position.set(sx * 0.16, 0.165, 0.092);
    shell.add(d.group); drivers.push(d);
  }
  at(shell, rbox(0.12, 0.07, 0.01, 0.01, M.glow('#7fe0d0', 0.6)), 0, 0.2, 0.093);
  for (let i = 0; i < 4; i++) at(shell, box(0.018, 0.012, 0.012, chrome), -0.04 + i * 0.027, 0.14, 0.093);
  // carry handle
  rod(shell, [-0.2, 0.32, 0], [-0.2, 0.4, 0], 0.012, chrome);
  rod(shell, [0.2, 0.32, 0], [0.2, 0.4, 0], 0.012, chrome);
  rod(shell, [-0.2, 0.4, 0], [0.2, 0.4, 0], 0.014, chrome);
  rod(shell, [0.12, 0.32, -0.05], [0.12, 0.62, -0.05], 0.004, chrome); // aerial
  const light = beatLight(0.5, 0.012, 0.012);
  at(shell, light.mesh, 0, 0.04, 0.08);
  g.userData.musicSource = true;
  let hue = 0, lastKick = 0;
  g.userData.pulse = (level = 0, kick = 0) => {
    const k = Math.max(0, Math.min(1, kick)), l = Math.max(0, Math.min(1, level));
    for (const d of drivers) { d.cone.position.z = k * 0.018 + l * 0.003; d.group.scale.setScalar(1 + k * 0.05); }
    shell.position.y = k * 0.006;
    if (k > 0.9 && lastKick <= 0.9) { hue = (hue + 1) % BEAT_COLS.length; light.mat.color.set(BEAT_COLS[hue]); light.mat.emissive.set(BEAT_COLS[hue]); }
    lastKick = k;
    light.mat.emissiveIntensity = l > 0.01 ? 0.4 + k * 2.5 : 0.1;
  };
  return g;
};

B.record_player = () => {
  const g = new THREE.Group();
  const teak = M.wood('#9a6236', 0.5), walnut = M.wood('#5a3a22', 0.45), metal = M.metal('#c9c9cc', 0.3);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) rod(g, [sx * 0.38, 0.17, sz * 0.15], [sx * 0.42, 0, sz * 0.18], 0.014, M.wood('#5a3a22'));
  at(g, rbox(0.95, 0.46, 0.42, 0.015, teak), 0, 0.4, 0);
  for (let i = 0; i < 9; i++) at(g, rbox(0.035, 0.38, 0.012, 0.004, M.wood('#7b4f2e', 0.5)), 0.12 + i * 0.038, 0.4, 0.21);
  const sleeves = ['#e8735a', '#2f5d7a', '#e2b85c', '#3f8f8a', '#f1ece0', '#6b4a7b'];
  sleeves.forEach((c, i) => at(g, box(0.012, 0.31, 0.3, M.paint(c, 0.7)), -0.4 + i * 0.022, 0.355, 0.02, 0, 0, i === 5 ? 0.12 : 0));
  at(g, rbox(0.45, 0.07, 0.36, 0.012, walnut), -0.14, 0.665, 0);
  const platter = cyl(0.145, 0.145, 0.02, metal, 40);
  at(g, platter, -0.18, 0.71, 0);
  const record = new THREE.Group();
  record.position.set(-0.18, 0.722, 0);
  at(record, cyl(0.142, 0.142, 0.004, new THREE.MeshPhysicalMaterial({ color: '#141414', roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.3 }), 48), 0, 0, 0);
  at(record, cyl(0.045, 0.045, 0.005, M.paint('#e8735a', 0.6), 32), 0, 0.001, 0);
  at(record, box(0.03, 0.006, 0.008, M.paint('#f1ece0', 0.6)), 0.02, 0.002, 0);
  g.add(record);
  at(g, cyl(0.004, 0.004, 0.02, metal, 8), -0.18, 0.73, 0);
  const armBase = cyl(0.022, 0.025, 0.04, metal, 16);
  at(g, armBase, 0.03, 0.72, -0.1);
  const arm = new THREE.Group();
  arm.position.set(0.03, 0.745, -0.1);
  rod(arm, [0, 0, 0], [-0.1, 0, 0.18], 0.0045, metal, 8);
  at(arm, box(0.025, 0.008, 0.04, M.paint('#1a1a1a', 0.6)), -0.1, -0.004, 0.19, 0, 0.5, 0);
  at(arm, cyl(0.012, 0.012, 0.03, metal, 10), 0.02, 0, -0.03, Math.PI / 2, 0, 0);
  g.add(arm);
  at(g, cyl(0.012, 0.012, 0.012, M.metal('#c8a24a'), 12), 0.04, 0.705, 0.13);
  g.userData.musicSource = true;
  let spin = 0, level = 0, last = null;
  g.userData.pulse = (l) => { level = Math.max(0, Math.min(1, l || 0)); spin = level > 0.01 ? 1 : spin * 0.98; };
  g.userData.update = (t) => {
    const dt = last == null ? 0 : Math.min(0.1, t - last); last = t;
    record.rotation.y -= dt * 3.5 * spin; // 33 1/3 rpm
    arm.rotation.x = Math.sin(t * 40) * 0.004 * level;
  };
  return g;
};

B.stove = () => {
  const g = new THREE.Group();
  const iron = M.iron();
  at(g, rbox(0.95, 0.05, 0.95, 0.01, M.paint('#5a5f66', 0.9)), 0, 0.025, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 2;
    rod(g, [Math.cos(a) * 0.16, 0.25, Math.sin(a) * 0.16], [Math.cos(a) * 0.24, 0.05, Math.sin(a) * 0.24], 0.022, iron, 8);
  }
  const body = lathe([[0, 0.22], [0.2, 0.22], [0.27, 0.34], [0.3, 0.5], [0.28, 0.66], [0.22, 0.78], [0.22, 0.82], [0, 0.82]], iron, 36);
  g.add(body);
  at(g, cyl(0.25, 0.25, 0.04, iron, 32), 0, 0.84, 0);
  for (const y of [0.34, 0.66]) at(g, new THREE.Mesh(new THREE.TorusGeometry(y === 0.34 ? 0.27 : 0.28, 0.012, 8, 36), iron), 0, y, 0, Math.PI / 2, 0, 0);
  const fire = M.glow('#ff8a3a', 1.8).clone();
  at(g, rbox(0.17, 0.13, 0.02, 0.01, fire), 0, 0.48, 0.29);
  at(g, rbox(0.21, 0.17, 0.02, 0.01, M.metal('#3a3a3d', 0.5)), 0, 0.48, 0.282);
  for (let i = 0; i < 4; i++) at(g, box(0.006, 0.13, 0.008, iron), -0.06 + i * 0.04, 0.48, 0.302);
  at(g, cyl(0.07, 0.07, 1.42, iron, 20), 0, 0.86 + 0.71, -0.05);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.01, 8, 20), M.metal('#3a3a3d')), 0, 1.4, -0.05, Math.PI / 2, 0, 0);
  const copper = M.metal('#c97a4a', 0.35);
  const kettle = lathe([[0, 0], [0.08, 0], [0.095, 0.05], [0.08, 0.11], [0.03, 0.14], [0, 0.14]], copper, 24);
  at(g, kettle, 0.12, 0.86, 0.06);
  rod(g, [0.2, 0.9, 0.06], [0.27, 0.97, 0.06], 0.009, copper, 8);
  at(g, new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.007, 8, 20, Math.PI), M.paint('#2a2a2a', 0.6)), 0.12, 0.99, 0.06);
  const anchor = new THREE.Object3D(); anchor.position.set(0, 0.48, 0.4); g.add(anchor);
  g.userData.lightAnchor = anchor;
  g.userData.update = (t) => { fire.emissiveIntensity = 1.5 + Math.sin(t * 7) * 0.25 + Math.sin(t * 13.3) * 0.15; };
  return g;
};

B.counter = () => {
  const g = new THREE.Group();
  const paint = M.paint('#efe6d2', 0.5), top = M.wood('#c99a5e', 0.5), brass = M.metal('#c8a24a');
  const W = 1.45, D = 0.48;
  at(g, box(W - 0.06, 0.08, D - 0.06, M.paint('#3a3430', 0.8)), 0, 0.04, -0.02);
  at(g, rbox(W, 0.8, D, 0.012, paint), 0, 0.48, 0);
  at(g, rbox(W + 0.04, 0.05, D + 0.04, 0.01, top), 0, 0.905, 0);
  for (let i = 0; i < 3; i++) {
    const x = -W / 3 + i * (W / 3);
    at(g, rbox(W / 3 - 0.04, 0.13, 0.015, 0.006, M.paint('#f6f0e2', 0.5)), x, 0.79, D / 2 + 0.004);
    at(g, rbox(0.1, 0.012, 0.012, 0.005, brass), x, 0.79, D / 2 + 0.02);
    at(g, rbox(W / 3 - 0.04, 0.55, 0.015, 0.006, M.paint('#7fb3a3', 0.5)), x, 0.41, D / 2 + 0.004);
    at(g, rbox(0.012, 0.08, 0.012, 0.005, brass), x + (W / 3 - 0.12) / 2, 0.55, D / 2 + 0.02);
  }
  at(g, rbox(0.38, 0.025, 0.25, 0.008, M.wood('#d7b07a', 0.55)), -0.38, 0.943, 0.02, 0, 0.12, 0);
  const jars = [['#e2b85c', 0.18], ['#c46a44', 0.14], ['#f1ece0', 0.2]];
  jars.forEach(([c, h], i) => {
    const x = 0.2 + i * 0.13;
    at(g, cyl(0.045, 0.045, h, M.glass('#eef6f4', 0.35), 18), x, 0.93 + h / 2, -0.1);
    at(g, cyl(0.04, 0.04, h * 0.65, M.paint(c, 0.9), 18), x, 0.93 + h * 0.33, -0.1);
    at(g, cyl(0.047, 0.045, 0.025, M.wood('#b08a5a', 0.8), 18), x, 0.93 + h + 0.012, -0.1);
  });
  const pot = lathe([[0, 0], [0.045, 0], [0.055, 0.09], [0, 0.09]], M.terracotta(), 18);
  at(g, pot, 0.6, 0.93, 0.08);
  addFlowers(g, 0.6, 1.0, 0.08, 6, ['#5f9a46', '#4f8a3a'], 8);
  return g;
};

// ---------------------------------------------------------------------- public API

function placeholder(id) {
  const g = new THREE.Group();
  const f = furnitureById(id);
  const [w, h] = f?.footprint || [1, 1];
  at(g, rbox(w * CELL * 0.9, 0.4, h * CELL * 0.9, 0.03, M.wood('#b08a5a')), 0, 0.2, 0);
  return g;
}

/** Every furniture id this module can build. */
export function furnitureIds() { return Object.keys(B); }

/** Build a furniture model (see the module comment for conventions). */
export function createFurnitureModel(id, ctx = {}) {
  const make = B[id];
  const g = make ? make(ctx || {}) : placeholder(id);
  g.name = `furniture:${id}`;
  g.userData.furnitureId = id;
  fitSurfaceUVs(g);
  const isRug = furnitureById(id)?.layer === 'rug';
  g.traverse((o) => {
    if (!o.isMesh) return;
    const transparent = Array.isArray(o.material) ? false : o.material?.transparent;
    o.castShadow = !isRug && !transparent;
    o.receiveShadow = true;
    // inside the cottage it takes the room's warm bounce light (House.js); elsewhere nothing changes
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m?.isMeshStandardMaterial && !m.transparent) glowsIndoors(m);
  });
  return g;
}

// keep the data and the builders in step (helps catch typos while editing)
export const MISSING_MODELS = FURNITURE.filter((f) => !B[f.id]).map((f) => f.id);
