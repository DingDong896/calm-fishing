/**
 * Tiny synthesized sound effects (Web Audio, no asset files).
 * Browsers only allow audio after a user gesture, so the context starts on
 * the first key press or click. Every method is a no-op until then.
 */
export class Sfx {
  constructor(volume = 0.35) {
    this.ctx = null;
    this._vol = volume;
    const unlock = () => {
      if (!this.ctx) {
        this.ctx = new AudioContext();
        this.master = this.ctx.createGain();
        this.master.gain.value = this._vol;
        this.master.connect(this.ctx.destination);
      } else if (this.ctx.state === 'suspended') this.ctx.resume();
    };
    window.addEventListener('keydown', unlock);
    window.addEventListener('pointerdown', unlock);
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

  _env(gain, peak, attack, decay) {
    const g = gain.gain, t = this._t;
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(peak, t + attack);
    g.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  _tone(type, f0, f1, dur, peak) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, this._t);
    o.frequency.exponentialRampToValueAtTime(f1, this._t + dur);
    this._env(g, peak, 0.005, dur);
    o.connect(g).connect(this.master);
    o.start(); o.stop(this._t + dur + 0.05);
  }

  _noiseBurst(filterType, f0, f1, dur, peak, q = 0.7) {
    if (!this.ctx) return;
    const s = this.ctx.createBufferSource(); s.buffer = this._noiseBuffer();
    const f = this.ctx.createBiquadFilter(); f.type = filterType; f.Q.value = q;
    f.frequency.setValueAtTime(f0, this._t);
    f.frequency.exponentialRampToValueAtTime(f1, this._t + dur);
    const g = this.ctx.createGain();
    this._env(g, peak, 0.01, dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(); s.stop(this._t + dur + 0.05);
  }

  whoosh() { this._noiseBurst('bandpass', 500, 1800, 0.3, 0.25, 1.2); }
  plop() { this._tone('sine', 620, 160, 0.14, 0.35); this._noiseBurst('lowpass', 1400, 300, 0.25, 0.15); }
  nibble() { this._tone('sine', 380, 260, 0.07, 0.12); }
  bite() { this._tone('sine', 300, 90, 0.22, 0.45); this.splash(0.6); }
  /** Loud, bright alert for a real bite: a strike thump, a splash and a two-tone ding. */
  biteAlert() {
    if (!this.ctx) return;
    this._tone('sine', 260, 70, 0.3, 0.6);
    this.splash(1.1);
    this._tone('triangle', 988, 980, 0.18, 0.3);
    setTimeout(() => this._tone('triangle', 1319, 1310, 0.3, 0.3), 110);
  }
  splash(s = 1) { this._noiseBurst('lowpass', 900 + s * 1500, 250, 0.35 + s * 0.15, 0.4 * s); }
  drag() { this._noiseBurst('highpass', 3200, 2600, 0.05, 0.09); }
  hookset() { this._tone('sawtooth', 180, 520, 0.09, 0.07); this.splash(0.5); }
  click() { this._tone('square', 1900, 1500, 0.015, 0.03); }

  // ---------------------------------------------------------------- fish in the water
  // s: size/loudness (about 0.4 for a small fish .. 2 for a big one, already scaled by distance)

  /** A noise burst at a chosen time offset (seconds from now). */
  _noiseAt(delay, filterType, f0, f1, dur, peak, q = 0.7) {
    if (!this.ctx || peak <= 0.002) return;
    const t = this._t + delay;
    const src = this.ctx.createBufferSource(); src.buffer = this._noiseBuffer();
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = this.ctx.createBiquadFilter(); f.type = filterType; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = this.ctx.createGain(); const gg = g.gain;
    gg.setValueAtTime(0.0001, t); gg.exponentialRampToValueAtTime(peak, t + Math.min(0.02, dur * 0.2)); gg.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
  }

  /** A tone at a time offset (for droplets and thumps). */
  _toneAt(delay, type, f0, f1, dur, peak) {
    if (!this.ctx || peak <= 0.002) return;
    const t = this._t + delay;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur + 0.05);
  }

  /** Falling droplets: quick bright "plinks" scattered over a moment. */
  droplets(n = 5, s = 1, after = 0.08, spread = 0.45) {
    for (let i = 0; i < n; i++) {
      const d = after + Math.random() * spread, f = 900 + Math.random() * 1700;
      this._toneAt(d, 'sine', f, f * (1.6 + Math.random() * 0.6), 0.05 + Math.random() * 0.04, 0.05 * s * (0.5 + Math.random()));
    }
  }

  /** A hooked fish bursting out of the water: a rising rush of spray. */
  fishLeap(s = 1) {
    this._noiseAt(0, 'bandpass', 500, 2400 + s * 600, 0.28 + s * 0.06, 0.32 * s, 1.1);
    this._noiseAt(0.02, 'highpass', 2500, 5000, 0.22, 0.12 * s);
    this.droplets(Math.round(3 + s * 3), s * 0.8, 0.12, 0.35);
  }

  /** The fish crashing back in: a deep plunk, a wide splash and drips settling after. */
  fishSplash(s = 1) {
    this._toneAt(0, 'sine', 170 - s * 30, 48, 0.22 + s * 0.06, 0.45 * Math.min(s, 1.5));
    this._noiseAt(0, 'lowpass', 1800 + s * 900, 220, 0.42 + s * 0.12, 0.45 * s);
    this._noiseAt(0.03, 'bandpass', 1400, 600, 0.3, 0.18 * s, 0.9);
    this.droplets(Math.round(5 + s * 5), s, 0.18, 0.7);
  }

  /** Thrashing at the surface during a run: short wet slaps. */
  thrash(s = 1) {
    this._noiseAt(0, 'bandpass', 1300 + Math.random() * 500, 500, 0.12, 0.16 * s, 1.4);
    if (Math.random() < 0.5) this.droplets(2, s * 0.6, 0.05, 0.15);
  }

  /** Lifting a fish clear of the water: a lift splash, then water running off it. */
  fishLift(s = 1) {
    this._noiseAt(0, 'lowpass', 1600, 400, 0.35, 0.3 * s);
    this.droplets(Math.round(6 + s * 4), s * 0.9, 0.15, 1.1);
  }

  // ---------------------------------------------------------------- trees
  /** A hatchet biting into wood: a dull knock and a few chips. */
  chop() {
    this._toneAt(0, 'triangle', 210, 120, 0.09, 0.4);
    this._noiseAt(0, 'bandpass', 1100, 700, 0.08, 0.35, 2.2);
    this._noiseAt(0.005, 'highpass', 3000, 2500, 0.04, 0.1);
  }
  /** The trunk giving way: a long creak as it starts to tip. */
  treeFall() {
    if (!this.ctx) return;
    const t = this._t, o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(150, t); o.frequency.linearRampToValueAtTime(95, t + 0.9);
    f.type = 'bandpass'; f.frequency.value = 600; f.Q.value = 6;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
    o.connect(f).connect(g).connect(this.master); o.start(t); o.stop(t + 1.05);
    this._noiseAt(0.6, 'highpass', 2500, 4000, 0.6, 0.08); // leaves rushing
  }
  /** The tree hitting the ground. */
  thud() {
    this._toneAt(0, 'sine', 90, 38, 0.4, 0.6);
    this._noiseAt(0, 'lowpass', 900, 150, 0.45, 0.35);
    this._noiseAt(0.02, 'highpass', 2000, 3000, 0.5, 0.08);
  }

  chime(special = false, isNew = false) {
    if (!this.ctx) return;
    const notes = special ? [523, 659, 784, 1047] : isNew ? [587, 784, 988] : [659, 880];
    notes.forEach((f, i) => setTimeout(() => this._tone('sine', f, f * 0.995, 0.5, 0.18), i * 110));
  }
}
