/**
 * Synthesised sound effects (Web Audio, no asset files).
 * Browsers only allow audio after a user gesture, so the context starts on
 * the first key press or click. Every method is a no-op until then.
 *
 * Everything goes through one effects bus: the effects volume, then a gentle compressor and a soft
 * limiter, so a pile of splashes can never clip. Water sounds (splashes, plops, laps) also pass a steep
 * high-pass at 150 Hz: they are made of filtered noise, tiny bubble resonances and droplets, with no
 * low "drum" thump. Every sound fades in over a few milliseconds and out on a smooth tail.
 */
export class Sfx {
  constructor(volume = 0.35) {
    this.ctx = null;
    this._vol = volume;
    const unlock = () => {
      if (!this.ctx) this.attach(new AudioContext());
      else if (this.ctx.state === 'suspended') this.ctx.resume();
    };
    window.addEventListener('keydown', unlock);
    window.addEventListener('pointerdown', unlock);
  }

  /** Build the output chain on a context (the first user gesture; an offline context for checks). */
  attach(ctx) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this._vol;
    // glue: tames stacked splashes and the motor together without pumping
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 5;
    comp.attack.value = 0.004; comp.release.value = 0.25;
    // safety: a soft clipper, untouched below -6 dBFS, rounding off above it and never past -1 dBFS
    const clip = ctx.createWaveShaper();
    const n = 4096, curve = new Float32Array(n), knee = 0.5, lim = 0.89;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1, ax = Math.abs(x);
      curve[i] = Math.sign(x) * (ax < knee ? ax : knee + (lim - knee) * Math.tanh((ax - knee) / (lim - knee)));
    }
    clip.curve = curve; clip.oversample = '2x';
    this.master.connect(comp).connect(clip).connect(ctx.destination);
    // water bus: 24 dB/octave high-pass at 150 Hz, so no splash can thump
    const h1 = ctx.createBiquadFilter(), h2 = ctx.createBiquadFilter();
    h1.type = h2.type = 'highpass'; h1.frequency.value = h2.frequency.value = 150; h1.Q.value = h2.Q.value = 0.6;
    h1.connect(h2).connect(this.master);
    this.water = h1;
    return this;
  }

  /** Overall effects volume (settings). */
  setVolume(v) {
    this._vol = v;
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  get _t() { return this.ctx.currentTime; }

  _noiseBuffer() {
    if (this._noise) return this._noise;
    const len = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return (this._noise = buf);
  }

  /** Three seconds of white noise, so bursts started at random points never repeat audibly. */
  _longNoise() {
    if (this._lnoise) return this._lnoise;
    const len = this.ctx.sampleRate * 3;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return (this._lnoise = buf);
  }

  /** A gain that is silent until its envelope starts (a one-shot scheduled ahead would otherwise leak a click). */
  _silent() { const g = this.ctx.createGain(); g.gain.value = 0; return g; }

  /** A random start point in the long noise that leaves room for `dur` seconds (a buffer running out mid-sound clicks). */
  _offset(dur, src) {
    const room = 3 - dur * src.playbackRate.value - 0.02;
    return room > 0 ? Math.random() * room : 0;
  }

  _env(gain, peak, attack, decay) {
    const g = gain.gain, t = this._t;
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(peak, t + attack);
    g.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  _tone(type, f0, f1, dur, peak, delay = 0) {
    if (!this.ctx) return;
    const t = this._t + delay;
    const o = this.ctx.createOscillator(), g = this._silent();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.005 + dur);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  }

  _noiseBurst(filterType, f0, f1, dur, peak, q = 0.7) { this._noiseAt(0, filterType, f0, f1, dur, peak, q); }

  /** A noise burst at a chosen time offset (seconds from now). */
  _noiseAt(delay, filterType, f0, f1, dur, peak, q = 0.7, dest = this.master) {
    if (!this.ctx || peak <= 0.002) return;
    const t = this._t + delay;
    const src = this.ctx.createBufferSource(); src.buffer = this._longNoise();
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = this.ctx.createBiquadFilter(); f.type = filterType; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = this._silent(); const gg = g.gain;
    gg.setValueAtTime(0.0001, t); gg.exponentialRampToValueAtTime(peak, t + Math.min(0.02, dur * 0.2)); gg.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t, this._offset(dur + 0.05, src)); src.stop(t + dur + 0.05);
  }

  /** A tone at a time offset. */
  _toneAt(delay, type, f0, f1, dur, peak) { this._tone(type, f0, f1, dur, peak, delay); }

  // ---------------------------------------------------------------- water building blocks

  /**
   * Filtered noise with a soft attack and a smooth exponential tail.
   * o: { type, f0, f1 (filter sweep over `sweep` s), q, a (attack s), d (tail s), peak, dest }
   */
  _wash(delay, o) {
    if (!this.ctx || o.peak <= 0.002) return;
    const ctx = this.ctx, t = this._t + delay;
    const src = ctx.createBufferSource(); src.buffer = this._longNoise();
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter(); f.type = o.type; f.Q.value = o.q ?? 0.7;
    f.frequency.setValueAtTime(o.f0, t);
    f.frequency.exponentialRampToValueAtTime(o.f1 ?? o.f0, t + (o.sweep ?? o.a + o.d));
    const g = this._silent(), gg = g.gain, a = Math.max(0.003, o.a);
    gg.setValueAtTime(0, t);
    gg.linearRampToValueAtTime(o.peak, t + a);
    gg.setTargetAtTime(0, t + a, o.d / 4);          // -35 dB after `d`
    src.connect(f).connect(g).connect(o.dest || this.water);
    src.start(t, this._offset(a + o.d * 1.7, src)); src.stop(t + a + o.d * 1.7);
  }

  /**
   * One bubble: a small resonance whose pitch rises as it shrinks (what makes water sound wet).
   * f in Hz, rise: how far the pitch climbs, dur: ring time.
   */
  _bubble(delay, f, dur, peak, rise = 1.4, dest = this.water) {
    if (!this.ctx || peak <= 0.001) return;
    const ctx = this.ctx, t = this._t + delay;
    const o = ctx.createOscillator(), g = this._silent();
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * rise, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.003);
    g.gain.setTargetAtTime(0, t + 0.003, dur / 4);
    o.connect(g).connect(dest);
    o.start(t); o.stop(t + dur * 1.7 + 0.01);
  }

  /** Drops falling back onto the water: tiny high plinks scattered after `after` s over `spread` s. */
  droplets(n = 5, s = 1, after = 0.08, spread = 0.45) {
    for (let i = 0; i < n; i++) {
      const d = after + Math.random() * spread, f = 1700 + Math.random() * 2600;
      this._bubble(d, f, 0.012 + Math.random() * 0.016, 0.016 * s * (0.4 + Math.random() * 0.6), 1.15 + Math.random() * 0.25);
    }
  }

  /** A burst of bubbles rising after something goes in: many early, thinning out. size 0..1 lowers them. */
  _bubbles(n, s, size, after = 0.03, spread = 0.25) {
    for (let i = 0; i < n; i++) {
      const d = after + Math.min(spread * 2.5, -Math.log(1 - Math.random() * 0.98) * spread);
      const f = (650 + Math.random() * 1900) * (1.15 - 0.45 * size);
      this._bubble(d, f, 0.02 + Math.random() * 0.045, 0.03 * s * Math.sqrt(Math.random()), 1.15 + Math.random() * 0.45);
    }
  }

  /**
   * A real water splash. s: loudness (about 0.3 small .. 2 big, distance already folded in).
   * A quick bright crack as the surface breaks, a falling "sploosh" of spray, the hollow tone of the
   * cavity closing (a resonant band, not a bass thump), a bubbly tail and drops raining back down.
   * Every one is a little different.
   */
  _splash(s, { body = 1, crack = 1, cavity = 1, bubbles = 1, drops = 1, fizz = 1 } = {}) {
    if (!this.ctx || s <= 0.01) return;
    const big = Math.min(1, Math.max(0.1, s / 2)), v = () => 0.85 + Math.random() * 0.3;
    s = Math.pow(s, 0.8);   // small fish stay audible, big ones don't tower over everything
    this._wash(0, { type: 'bandpass', f0: 2800 * v(), f1: 1600, q: 0.8, a: 0.003, d: 0.045 + 0.04 * big, peak: 0.16 * s * crack });
    this._wash(0.004, { type: 'lowpass', f0: (3400 + 1400 * big) * v(), f1: (1000 - 350 * big) * v(), q: 0.6,
      a: 0.01 + 0.012 * big, d: (0.22 + 0.4 * big) * v(), sweep: 0.3 + 0.35 * big, peak: 0.22 * s * body });
    this._wash(0.03 + 0.05 * big * v(), { type: 'bandpass', f0: (950 - 380 * big) * v(), f1: (700 - 280 * big) * v(), q: 3.5,
      a: 0.015, d: 0.1 + 0.14 * big, peak: 0.11 * s * cavity });
    this._wash(0.02, { type: 'highpass', f0: 3800, f1: 3000, q: 0.5, a: 0.03, d: (0.35 + 0.45 * big) * v(), peak: 0.045 * s * fizz });
    this._bubbles(Math.round((5 + 14 * big) * v() * bubbles), s, big, 0.04 + 0.04 * big, 0.12 + 0.18 * big);
    this.droplets(Math.round((3 + 9 * big) * v() * drops), s, 0.18 + 0.1 * big, 0.45 + 0.55 * big);
  }

  // ---------------------------------------------------------------- fishing

  whoosh() { this._noiseBurst('bandpass', 500, 1800, 0.3, 0.2, 1.2); }

  /** The float landing: a light "plip" (a rising bubble tone), a little spray and a drop or two. */
  plop(s = 1) {
    if (!this.ctx) return;
    const v = () => 0.88 + Math.random() * 0.24;
    this._wash(0, { type: 'bandpass', f0: 3200 * v(), f1: 2000, q: 0.9, a: 0.003, d: 0.035, peak: 0.07 * s });
    this._wash(0.003, { type: 'lowpass', f0: 2800 * v(), f1: 1300, q: 0.6, a: 0.008, d: 0.12, peak: 0.07 * s });
    this._bubble(0.012, 820 * v(), 0.055 * v(), 0.085 * s, 1.55 + Math.random() * 0.3);
    this._bubbles(3, s * 0.5, 0.1, 0.05, 0.08);
    this.droplets(2 + (Math.random() * 2 | 0), s * 0.8, 0.16, 0.25);
  }

  /** A nibble: the float twitches, a tiny wet tick. */
  nibble() {
    if (!this.ctx) return;
    this._bubble(0, 1050 + Math.random() * 400, 0.03, 0.045, 1.35);
    this._wash(0, { type: 'bandpass', f0: 2400, f1: 1800, q: 1, a: 0.004, d: 0.05, peak: 0.03 });
  }

  bite() { this.splash(0.6); this._bubbles(4, 0.6, 0.4); }

  /** Loud, clear alert for a real bite: the float yanked under (a splash and a gulp of water) and a two-tone ding. */
  biteAlert() {
    if (!this.ctx) return;
    this._splash(1.0, { drops: 0.6 });
    this._wash(0.02, { type: 'bandpass', f0: 700, f1: 480, q: 4, a: 0.02, d: 0.18, peak: 0.12 });   // the gulp as it goes under
    this._bell(988, 0, 0.17);
    this._bell(1319, 0.11, 0.17);
  }

  /** A soft bell note (sine with a touch of the octave), smooth attack, ringing tail. */
  _bell(f, delay, peak) {
    const ctx = this.ctx, t = this._t + delay;
    for (const [mul, k] of [[1, 1], [2, 0.18]]) {
      const o = ctx.createOscillator(), g = this._silent();
      o.frequency.value = f * mul;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak * k, t + 0.006);
      g.gain.setTargetAtTime(0, t + 0.006, 0.12 / mul);
      o.connect(g).connect(this.master);
      o.start(t); o.stop(t + 0.6);
    }
  }

  /** A generic splash on the water (boat bumps, a fish shaking loose, a log going in). */
  splash(s = 1) { this._splash(s * 0.85); }
  drag() { this._noiseBurst('highpass', 3200, 2600, 0.05, 0.08); }
  hookset() { this._tone('triangle', 200, 520, 0.08, 0.06); this.splash(0.5); }
  click() { this._tone('square', 1900, 1500, 0.015, 0.025); }

  // ---------------------------------------------------------------- fish in the water
  // s: size/loudness (about 0.4 for a small fish .. 2 for a big one, already scaled by distance)

  /** A hooked fish bursting out of the water: a rising rush of spray, water streaming off it. */
  fishLeap(s = 1) {
    if (!this.ctx) return;
    const big = Math.min(1, s / 2);
    this._wash(0, { type: 'bandpass', f0: 900, f1: 2600 + 600 * big, q: 0.9, a: 0.035, d: 0.2 + 0.1 * big, sweep: 0.25, peak: 0.2 * s });
    this._wash(0, { type: 'bandpass', f0: 2600, f1: 1700, q: 0.8, a: 0.004, d: 0.05, peak: 0.08 * s });
    this._wash(0.03, { type: 'highpass', f0: 3000, f1: 4500, q: 0.5, a: 0.05, d: 0.3, peak: 0.06 * s });
    this._bubbles(Math.round(4 + 6 * big), s * 0.7, big, 0.02, 0.1);
    this.droplets(Math.round(4 + 7 * big), s * 0.9, 0.12, 0.5);
  }

  /** The fish crashing back in: a full splash, sized by the fish. */
  fishSplash(s = 1) { this._splash(s); }

  /** Thrashing at the surface during a run: a short wet slap. */
  thrash(s = 1) {
    this._splash(s * 0.55, { body: 0.8, cavity: 0.4, bubbles: 0.5, drops: 0.4, fizz: 0.6 });
  }

  /** Lifting a fish clear of the water: the surface letting go, then water running off it. */
  fishLift(s = 1) {
    if (!this.ctx) return;
    const big = Math.min(1, s / 2);
    this._wash(0, { type: 'lowpass', f0: 900, f1: 2600, q: 0.7, a: 0.05, d: 0.28, sweep: 0.2, peak: 0.16 * s });
    this._wash(0.05, { type: 'highpass', f0: 3200, f1: 2600, q: 0.5, a: 0.12, d: 0.9, peak: 0.035 * s });
    this._bubbles(4, s * 0.6, big, 0.02, 0.08);
    this.droplets(Math.round(8 + 6 * big), s, 0.15, 1.2);
  }

  // ---------------------------------------------------------------- trees
  /** A hatchet biting into wood: a dull knock and a few chips. */
  chop() {
    this._toneAt(0, 'triangle', 210, 120, 0.09, 0.32);
    this._noiseAt(0, 'bandpass', 1100, 700, 0.08, 0.3, 2.2);
    this._noiseAt(0.005, 'highpass', 3000, 2500, 0.04, 0.1);
  }
  /** The trunk giving way: a long creak as it starts to tip. */
  treeFall() {
    if (!this.ctx) return;
    const t = this._t, o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this._silent();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(150, t); o.frequency.linearRampToValueAtTime(95, t + 0.9);
    f.type = 'bandpass'; f.frequency.value = 600; f.Q.value = 6;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
    o.connect(f).connect(g).connect(this.master); o.start(t); o.stop(t + 1.05);
    this._noiseAt(0.6, 'highpass', 2500, 4000, 0.6, 0.08); // leaves rushing
  }
  /** The tree hitting the ground: a soft whump (eased in, so it lands rather than bangs) and leaves. */
  thud(s = 1) {
    if (!this.ctx) return;
    const t = this._t, o = this.ctx.createOscillator(), g = this._silent();
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(52, t + 0.35);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.3 * s, t + 0.025); g.gain.setTargetAtTime(0, t + 0.025, 0.08);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.6);
    this._noiseAt(0, 'lowpass', 900, 200, 0.45, 0.25 * s);
    this._noiseAt(0.02, 'highpass', 2000, 3000, 0.5, 0.08 * s);
  }

  chime(special = false, isNew = false) {
    if (!this.ctx) return;
    const notes = special ? [523, 659, 784, 1047] : isNew ? [587, 784, 988] : [659, 880];
    notes.forEach((f, i) => this._bell(f, i * 0.11, 0.15));
  }
}
