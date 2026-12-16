import * as THREE from 'three';
import { Quality } from '../render/Quality.js';

/**
 * The wake of the boat you sail: a V of waves spreading from the bow, white water churned up behind
 * the motor, and a bow wave, all fading over a few seconds.
 *
 * The boat drops a trail sample every half metre or so. Each sample remembers where the bow
 * shoulders and the stern were and how fast the boat went; as it ages its two arms spread sideways
 * at about a third of that speed (the classic V of about 19 degrees each side), widen and fade, and
 * its wash fades a little faster. Every frame (every other one on Low) the samples are splatted
 * into a small top-down field around the boat and handed to the water (Water.js setWake):
 *   R = foam, G = churned water (livelier ripples), BA = the wake's own surface slope.
 * The field follows the boat in whole texels, so nothing shimmers as it moves.
 */
const LEVELS = {
  //        texels  metres  seconds  frames per update
  low:    { res: 96,  size: 42, life: 6,  every: 2, low: true },
  medium: { res: 96,  size: 52, life: 8,  every: 1 },
  high:   { res: 128, size: 60, life: 10, every: 1 },
  ultra:  { res: 160, size: 64, life: 11, every: 1 },
};
// Low's water has no trough, slope detail or churned ripples to carry the V, only the foam: there the
// arms keep more foam at low speed, and no splat is smaller than this many texels (a smaller one
// lands on one or two texels and shows up as a square once the water's foam threshold bites)
const LOW_MIN_RADIUS = 1.25;
const MAX_SAMPLES = 220;
const SPREAD = 0.354;   // tan(19.5 degrees): how fast the arms open per metre run
const toHalf = THREE.DataUtils.toHalfFloat;

export class Wake {
  /** renderer: when its GPU can filter full floats, the field is stored as floats (no conversion). */
  constructor(water, renderer = null) {
    this.water = water;
    this.float = !!renderer?.extensions?.has?.('OES_texture_float_linear');
    this.samples = [];
    this._dist = 0;
    this._frame = 0;
    this._on = false;
    this.level = null;
    Quality.on('effects', (v) => this._setLevel(LEVELS[v] ? v : 'medium'));
  }

  _setLevel(name) {
    const L = LEVELS[name];
    if (this.level === L) return;
    this.level = L;
    const n = L.res * L.res;
    this.foam = new Float32Array(n); this.churn = new Float32Array(n); this.height = new Float32Array(n);
    this.data = this.float ? new Float32Array(n * 4) : new Uint16Array(n * 4);
    this.texture?.dispose();
    this._box = null;
    this.texture = new THREE.DataTexture(this.data, L.res, L.res, THREE.RGBAFormat, this.float ? THREE.FloatType : THREE.HalfFloatType);
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    this.texture.wrapS = this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.needsUpdate = true;
    this._on = false;
    this.water?.userData.setWake?.(null);
  }

  /** Forget the trail (after the boat is moved somewhere else). */
  clear() { this.samples.length = 0; }

  /**
   * b = { x, z, heading, speed, side, length, width, stern (z of the transom, boat space), y }
   * Call every frame, also while the boat sits still.
   */
  update(dt, b) {
    const L = this.level;
    const sp = Math.hypot(b.speed, b.side);
    const fx = Math.sin(b.heading), fz = Math.cos(b.heading);
    // age the trail, drop the faded samples
    for (const s of this.samples) s.age += dt;
    while (this.samples.length && (this.samples[0].age > L.life || this.samples.length > MAX_SAMPLES)) this.samples.shift();
    // a new sample every half metre run (and now and then while drifting slowly)
    this._dist += sp * dt;
    if (sp > 0.35 && this._dist > 0.5) {
      this._dist = 0;
      const bow = b.length * 0.3;
      this.samples.push({
        bx: b.x + fx * bow, bz: b.z + fz * bow,          // bow shoulders, centre
        sx: b.x + fx * b.stern, sz: b.z + fz * b.stern,   // transom
        rx: Math.cos(b.heading), rz: -Math.sin(b.heading), // across the hull
        w: b.width * 0.42, v: sp, thrust: Math.max(0, b.speed), age: 0, seed: Math.random() * 6.283,
      });
    }
    const active = this.samples.length > 0;
    if (!active) {
      if (this._on) { this._on = false; this.water.userData.setWake(null); }
      return;
    }
    if (++this._frame % L.every && this._on) return;

    // the field: centred a little behind the boat, snapped to whole texels
    const texel = L.size / L.res;
    const cx = Math.round((b.x - fx * L.size * 0.22) / texel) * texel;
    const cz = Math.round((b.z - fz * L.size * 0.22) / texel) * texel;
    const x0 = cx - L.size / 2, z0 = cz - L.size / 2;
    const { foam, churn, height } = this;
    foam.fill(0); churn.fill(0); height.fill(0);
    const N = L.res;
    // the part of the field anything was drawn into this time (only that part is converted)
    let bi0 = N, bi1 = -1, bj0 = N, bj1 = -1;

    const minR = L.low ? LOW_MIN_RADIUS : 0;
    const splat = (x, z, r, f, c, h) => {
      const gx = (x - x0) / texel - 0.5, gz = (z - z0) / texel - 0.5, rt = Math.max(r / texel, minR);
      const i0 = Math.max(0, Math.floor(gx - rt * 1.6)), i1 = Math.min(N - 1, Math.ceil(gx + rt * 1.6));
      const j0 = Math.max(0, Math.floor(gz - rt * 1.6)), j1 = Math.min(N - 1, Math.ceil(gz + rt * 1.6));
      if (i0 > i1 || j0 > j1) return;
      if (i0 < bi0) bi0 = i0; if (i1 > bi1) bi1 = i1; if (j0 < bj0) bj0 = j0; if (j1 > bj1) bj1 = j1;
      const inv = 0.39 / (rt * rt);
      for (let j = j0; j <= j1; j++) {
        const dz = j - gz, row = j * N;
        for (let i = i0; i <= i1; i++) {
          const dx = i - gx, w = 1 - (dx * dx + dz * dz) * inv;
          if (w <= 0) continue;
          const g = w * w * w; // a soft bump, close to exp(-1.5 (d/r)^2), gone at 1.6 r
          const k = row + i;
          if (f) foam[k] = Math.max(foam[k], f * g);
          if (c) churn[k] = Math.max(churn[k], c * g);
          if (h) height[k] += h * g;
        }
      }
    };

    const n = this.samples.length;
    for (let s = 0; s < n; s++) {
      const S = this.samples[s], a = S.age;
      const v = Math.min(S.v / 6, 1.3);
      // the V: both arms move out sideways as the boat runs on
      const out = S.w + SPREAD * S.v * a;
      const armR = 0.4 + 0.18 * a;
      // (on Low the foam alone draws the arms: it grows faster with speed and lasts a little longer)
      const armV = L.low ? Math.min(1.25, 0.45 + Math.sqrt(v) * 0.8) : v;
      const armFoam = armV * Math.exp(-a / (L.low ? 3.4 : 2.8)) * (L.low ? 0.85 + 0.15 * Math.sin(S.seed) : 0.7 + 0.3 * Math.sin(S.seed));
      const armH = 0.13 * armV * Math.exp(-a / 3.5) * Math.min(1, a * 3 + 0.4);
      if (armFoam > 0.02 || armH > 0.003) {
        for (const side of [-1, 1]) {
          const x = S.bx + S.rx * side * out, z = S.bz + S.rz * side * out;
          splat(x, z, Math.min(armR, 1.6), armFoam > 0.02 ? armFoam : 0, armFoam * 0.6, armH);
          // the trough just outside the crest, so each arm reads as a travelling wave
          const o2 = out + 0.9 + 0.3 * a;
          splat(S.bx + S.rx * side * o2, S.bz + S.rz * side * o2, Math.min(armR * 1.2, 1.8), 0, 0, -armH * 0.6);
        }
      }
      // white water churned up by the prop, in the middle of the track
      // narrow and solid right behind the prop, then spreading out and breaking up into lace
      const t = Math.min(S.thrust / 6, 1.2);
      const washR = 0.3 + 0.22 * a + S.w * 0.25;
      const washFoam = t * 1.1 * Math.exp(-a / 4.5) * (0.85 + 0.15 * Math.cos(S.seed));
      const washC = Math.min(1, (0.4 + t) * Math.exp(-a / 4.5));
      if (washFoam > 0.02 || washC > 0.03) splat(S.sx, S.sz, Math.min(washR, 1.8), washFoam, washC, -armH * 0.3);
    }
    // the bow wave: a white roll along both shoulders while under way
    const u = Math.min(sp / 6, 1.2);
    if (u > 0.15) {
      // white water peeling off the stem and running down both sides of the hull, wider aft
      const rx = Math.cos(b.heading), rz = -Math.sin(b.heading);
      for (const side of [-1, 1]) {
        for (const along of [0.42, 0.3, 0.17, 0.04, -0.1, -0.24, -0.38]) {
          const fwd = Math.max(0, along);
          const w = b.width * (0.5 - fwd * 0.55) + 0.3 + (0.3 - along) * 0.3 * u;
          const f = Math.min(0.85, u * (along > 0.1 ? 0.85 : 0.65));
          splat(b.x + fx * along * b.length + rx * side * w, b.z + fz * along * b.length + rz * side * w,
            0.5 + 0.15 * u, f, u * 0.7, 0.07 * u * (along > 0 ? 1 : 0.5));
        }
      }
    }

    // into the texture: slope from the height field
    const D = this.data, inv2 = 1 / (2 * texel), asFloat = this.float;
    // clear what was written last time, then write only the box drawn into now (plus a texel for the slope)
    const old = this._box;
    if (old) for (let j = old[2]; j <= old[3]; j++) D.fill(0, (j * N + old[0]) * 4, (j * N + old[1] + 1) * 4);
    bi0 = Math.max(0, bi0 - 1); bi1 = Math.min(N - 1, bi1 + 1); bj0 = Math.max(0, bj0 - 1); bj1 = Math.min(N - 1, bj1 + 1);
    this._box = bi1 >= bi0 && bj1 >= bj0 ? [bi0, bi1, bj0, bj1] : null;
    for (let j = bj0; j <= bj1; j++) {
      for (let i = bi0; i <= bi1; i++) {
        const k = j * N + i, o = k * 4;
        const f = foam[k], c = churn[k];
        const hx = i > 0 && i < N - 1 ? (height[k + 1] - height[k - 1]) * inv2 : 0;
        const hz = j > 0 && j < N - 1 ? (height[k + N] - height[k - N]) * inv2 : 0;
        if (f === 0 && c === 0 && hx === 0 && hz === 0) { D[o] = D[o + 1] = D[o + 2] = D[o + 3] = 0; continue; }
        const fr = Math.min(f, 1) * 0.92, cg = Math.min(c, 1); // never quite solid: the foam stays lacy
        if (asFloat) { D[o] = fr; D[o + 1] = cg; D[o + 2] = hx; D[o + 3] = hz; }
        else { D[o] = toHalf(fr); D[o + 1] = toHalf(cg); D[o + 2] = toHalf(hx); D[o + 3] = toHalf(hz); }
      }
    }
    this.texture.needsUpdate = true;
    this.water.userData.setWake(this.texture, cx, cz, L.size, 1);
    this._on = true;
  }
}
