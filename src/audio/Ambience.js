import { heightAt } from '../world/terrain.js';

/**
 * Calm background soundscape, all synthesised (no recordings):
 *  - shore waves: each wave washes in, breaks softly and fizzes back out, timed to the
 *    foam bands that roll up the beach in the water shader (world/Water.js: band phase 1.5 * t),
 *    louder the closer you are to the water
 *  - out at sea: gentle little laps instead of surf
 *  - a very quiet low sea bed so it's never dead silent near the water
 *  - the odd distant gull call
 * No wind hiss. Starts once the audio context exists (first key press or click).
 */
const WAVE_PERIOD = (Math.PI * 2) / 1.5;   // matches the foam band speed in Water.js
const WAVE_OFFSET = 0.8 - Math.PI / 2;     // the band reaches the waterline at this phase

export class Ambience {
  constructor(sfx) {
    this.sfx = sfx;
    this.started = false;
    this._gullT = 10;
    this._lastWave = -1;
    this._lapT = 1;
    this.volume = 1;
  }

  _start() {
    const ctx = this.sfx.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.sfx._noiseBuffer(); src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 220; f.Q.value = 0.3;
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(f).connect(g).connect(this.sfx.master); src.start();
    this.bed = g;
    this.started = true;
  }

  /** camPos: where we're listening from. */
  update(dt, t, camPos) {
    if (!this.sfx.ctx) return;
    if (!this.started) this._start();
    const now = this.sfx.ctx.currentTime;
    const ground = heightAt(camPos.x, camPos.z);
    const nearShore = Math.max(0, Math.min(1, 1 - Math.abs(ground - 0.3) / 3.2)); // beach/shallows loudest
    const atSea = ground < -2.5;
    this.bed.gain.setTargetAtTime(0.03 * Math.max(nearShore, atSea ? 0.6 : 0) * this.volume, now, 1.5);

    // a wave breaks each time a foam band reaches the waterline
    const n = Math.floor((t * 1.5 - WAVE_OFFSET) / (Math.PI * 2));
    if (n !== this._lastWave) {
      const first = this._lastWave < 0;
      this._lastWave = n;
      if (!first && !atSea && nearShore > 0.05) {
        // every wave is a little different: some big, some small
        const size = 0.55 + 0.45 * Math.abs(Math.sin(n * 2.399)) ;
        this._wave(nearShore * size * this.volume);
      }
    }
    if (atSea) {
      this._lapT -= dt;
      if (this._lapT <= 0) { this._lapT = 1.2 + Math.random() * 2.2; this._lap((0.5 + Math.random() * 0.5) * this.volume); }
    }

    this._gullT -= dt;
    if (this._gullT <= 0) {
      this._gullT = 14 + Math.random() * 22;
      this._gull((0.025 + Math.random() * 0.025) * this.volume);
    }
  }

  _noise(t0, type, f0, f1, dur, q = 0.7) {
    const ctx = this.sfx.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.sfx._noiseBuffer(); src.loop = true;
    src.playbackRate.value = 0.7 + Math.random() * 0.3;
    const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t0); f.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, t0);
    src.connect(f).connect(g).connect(this.sfx.master);
    src.start(t0, Math.random() * 0.8); src.stop(t0 + dur + 0.1);
    return g.gain;
  }

  /** One wave on the beach: rolls in (low and swelling), breaks, then hisses back down the sand. */
  _wave(v) {
    if (v < 0.02) return;
    const t0 = this.sfx.ctx.currentTime;
    // roll in
    const a = this._noise(t0, 'lowpass', 250, 900, 1.6, 0.5);
    a.linearRampToValueAtTime(0.09 * v, t0 + 1.2); a.linearRampToValueAtTime(0, t0 + 1.6);
    // soft break
    const b = this._noise(t0 + 1.05, 'bandpass', 900, 500, 1.1, 0.6);
    b.setValueAtTime(0, t0 + 1.05); b.linearRampToValueAtTime(0.11 * v, t0 + 1.2); b.setTargetAtTime(0, t0 + 1.25, 0.25);
    // wash back out: a fizz that fades as the water drains
    const c = this._noise(t0 + 1.3, 'highpass', 2500, 4500, 2.4, 0.4);
    c.setValueAtTime(0, t0 + 1.3); c.linearRampToValueAtTime(0.035 * v, t0 + 1.6); c.linearRampToValueAtTime(0, t0 + 3.6);
  }

  /** A little lap of water (out at sea, against the boat). */
  _lap(v) {
    const t0 = this.sfx.ctx.currentTime;
    const a = this._noise(t0, 'bandpass', 500, 300, 0.5, 1.2);
    a.linearRampToValueAtTime(0.05 * v, t0 + 0.08); a.setTargetAtTime(0, t0 + 0.12, 0.12);
  }

  /** A short gull cry: two or three gliding notes. */
  _gull(vol) {
    const ctx = this.sfx.ctx;
    for (let k = 0; k < 2 + Math.floor(Math.random() * 2); k++) {
      const t0 = ctx.currentTime + k * 0.32;
      const o = ctx.createOscillator(), g = ctx.createGain(); g.gain.value = 0;
      o.type = 'triangle';
      o.frequency.setValueAtTime(1500, t0);
      o.frequency.exponentialRampToValueAtTime(2300, t0 + 0.08);
      o.frequency.exponentialRampToValueAtTime(1100, t0 + 0.26);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28);
      o.connect(g).connect(this.sfx.master);
      o.start(t0); o.stop(t0 + 0.3);
    }
  }
}
