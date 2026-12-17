/**
 * The boat's sounds, all synthesised (no recordings), through the effects bus (core/Sfx.js):
 *  - a small outboard: a soft, slightly uneven putter (a pulse train at the firing rate, plus
 *    exhaust noise pulsed at the same rate) that spins up and down smoothly with the throttle and the
 *    speed; it idles when stopped and fades in and out when you sit down or step off
 *  - the water along the hull: a low wash that never quite stops, and a hiss of spray that grows with
 *    speed
 *  - laps against the hull as the swell lifts it (stronger in a bigger swell), little chop laps under
 *    way, and a wet slap with a puff of spray each time the bow meets a wave
 *  - a bump against the shore and the hull grinding up a beach
 * Panned and quieter with distance from the camera. Never louder than right beside the boat.
 *
 *   const audio = new BoatAudio(sfx)
 *   audio.update(dt, state)   every frame (state: see update)
 *   audio.bump(hit) / audio.beach(speed)
 */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class BoatAudio {
  constructor(sfx) {
    this.sfx = sfx;
    this.ctx = null;
    this._r = 0;            // smoothed engine load 0 (idle) .. 1 (flat out)
    this._run = 0;          // 0 off .. 1 running (eased)
    this._jit = 0; this._jitTo = 0; this._jitT = 0;
    this._lastHeave = 0; this._lapT = 0.5; this._chopT = 0.3;
    this._pos = { x: 0, z: 0 }; this._near = 1; this._pan = 0;
  }

  _build() {
    const ctx = this.ctx = this.sfx.ctx;
    const out = this.sfx.master;
    // ---- motor
    const f = 16;
    this.oscA = ctx.createOscillator(); this.oscA.setPeriodicWave(pulseWave(ctx, 0.14, 28)); this.oscA.frequency.value = f;
    this.oscB = ctx.createOscillator(); this.oscB.setPeriodicWave(pulseWave(ctx, 0.3, 14)); this.oscB.frequency.value = f / 2;   // cycle-to-cycle unevenness
    this.gA = ctx.createGain(); this.gA.gain.value = 0.55;
    this.gB = ctx.createGain(); this.gB.gain.value = 0.2;
    this.toneLP = ctx.createBiquadFilter(); this.toneLP.type = 'lowpass'; this.toneLP.frequency.value = 320; this.toneLP.Q.value = 0.8;
    // two high-passes: the putter is felt in the mids, not as a rumble or a throb
    this.toneHP = ctx.createBiquadFilter(); this.toneHP.type = 'highpass'; this.toneHP.frequency.value = 85; this.toneHP.Q.value = 0.6;
    const hp2 = ctx.createBiquadFilter(); hp2.type = 'highpass'; hp2.frequency.value = 85; hp2.Q.value = 0.6;
    this.oscA.connect(this.gA).connect(this.toneLP);
    this.oscB.connect(this.gB).connect(this.toneLP);
    this.toneLP.connect(hp2).connect(this.toneHP);
    // exhaust: soft noise, pulsed at the firing rate
    this.exSrc = loopNoise(ctx, pinkBuffer(ctx, 4, 7));
    this.exBP = ctx.createBiquadFilter(); this.exBP.type = 'bandpass'; this.exBP.frequency.value = 380; this.exBP.Q.value = 0.9;
    this.exAM = ctx.createGain(); this.exAM.gain.value = 0.5;
    this.amOsc = ctx.createOscillator(); this.amOsc.frequency.value = f;
    this.amDepth = ctx.createGain(); this.amDepth.gain.value = 0.45;
    this.amOsc.connect(this.amDepth).connect(this.exAM.gain);
    this.exLev = ctx.createGain(); this.exLev.gain.value = 0.9;
    this.exSrc.connect(this.exBP).connect(this.exAM).connect(this.exLev);
    // prop and gear whine, only really there at speed
    this.whine = ctx.createOscillator(); this.whine.type = 'triangle'; this.whine.frequency.value = f * 9;
    this.whineG = ctx.createGain(); this.whineG.gain.value = 0;
    this.whine.connect(this.whineG);
    this.motorMix = ctx.createGain(); this.motorMix.gain.value = 0;
    this.toneHP.connect(this.motorMix); this.exLev.connect(this.motorMix); this.whineG.connect(this.motorMix);
    this.motorView = ctx.createBiquadFilter(); this.motorView.type = 'lowpass'; this.motorView.frequency.value = 9000; this.motorView.Q.value = 0.5;
    this.motorPan = ctx.createStereoPanner();
    this.motorMix.connect(this.motorView).connect(this.motorPan).connect(out);
    for (const o of [this.oscA, this.oscB, this.amOsc, this.whine]) o.start();

    // ---- water along the hull
    this.water = ctx.createGain(); this.water.gain.value = 0;
    this.waterPan = ctx.createStereoPanner();
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 140; hp.Q.value = 0.6;
    this.water.connect(hp).connect(this.waterPan).connect(out);
    this.washSrc = loopNoise(ctx, pinkBuffer(ctx, 5, 11));
    this.washBP = ctx.createBiquadFilter(); this.washBP.type = 'bandpass'; this.washBP.frequency.value = 420; this.washBP.Q.value = 0.55;
    this.washG = ctx.createGain(); this.washG.gain.value = 0;
    this.washSrc.connect(this.washBP).connect(this.washG).connect(this.water);
    this.hissSrc = loopNoise(ctx, whiteBuffer(ctx, 4, 23));
    this.hissHP = ctx.createBiquadFilter(); this.hissHP.type = 'highpass'; this.hissHP.frequency.value = 1800; this.hissHP.Q.value = 0.5;
    this.hissLP = ctx.createBiquadFilter(); this.hissLP.type = 'lowpass'; this.hissLP.frequency.value = 7000; this.hissLP.Q.value = 0.5;
    this.hissG = ctx.createGain(); this.hissG.gain.value = 0;
    this.hissSrc.connect(this.hissHP).connect(this.hissLP).connect(this.hissG).connect(this.water);
    // events (laps, slaps, bumps) go here: same pan, own level
    this.events = ctx.createGain(); this.events.gain.value = 1;
    this.events.connect(hp);
  }

  /**
   * s: { running (engine on: someone aboard), throttle (-1..1), speed (m/s), maxSpeed, slap (bow met a wave
   *      this frame: its strength, else 0), heave (vertical speed of the water under the hull, m/s),
   *      swell (wave height scale there), inWater (false on the sand), x, z (boat), camX, camY, camZ,
   *      rightX, rightZ (camera's right vector), firstPerson }
   */
  update(dt, s) {
    if (!this.sfx.ctx) return;
    if (!this.ctx) this._build();
    const now = this.ctx.currentTime, maxS = s.maxSpeed || 6.5;
    const sp = clamp(Math.abs(s.speed) / maxS, 0, 1);
    this._pos.x = s.x; this._pos.z = s.z;

    // ---- where we hear it from
    const dx = s.x - s.camX, dz = s.z - s.camZ, dy = 0.3 - s.camY;
    const d = Math.hypot(dx, dy, dz);
    // up to ~4 m it is as loud as it gets (first person and the chase camera sound alike), then falls away
    const near = 1 / (1 + Math.max(0, d - 4) ** 2 / 140);
    const hd = Math.hypot(dx, dz) || 1;
    const pan = clamp(((dx * s.rightX + dz * s.rightZ) / hd) * Math.min(1, hd / 3) * 0.7, -0.7, 0.7);
    this._near = near; this._pan = pan;
    this.motorPan.pan.setTargetAtTime(pan, now, 0.1);
    this.waterPan.pan.setTargetAtTime(pan, now, 0.1);
    // far away, the hiss and the putter's edge go first
    const far = clamp((d - 8) / 60, 0, 1);

    // ---- engine: eased on/off, load eased up and down (no steps, no clicks)
    const on = s.running && s.inWater !== false;
    if (on && this._run === 0) this._r = Math.max(this._r, 0.35);   // a little rev as it starts
    this._run = clamp(this._run + (on ? dt / 1.2 : -dt / 1.6), 0, 1);
    const want = on ? clamp(Math.max(Math.abs(s.throttle || 0) * 0.85, sp), 0, 1) : 0;
    this._r += (want - this._r) * Math.min(1, dt * (want > this._r ? 1.5 : 1.0));
    const r = this._r;
    // a slow wander in the firing rate, more at idle (an idling outboard is lumpy)
    this._jitT -= dt;
    if (this._jitT <= 0) { this._jitT = 0.12 + Math.random() * 0.2; this._jitTo = (Math.random() * 2 - 1); }
    this._jit += (this._jitTo - this._jit) * Math.min(1, dt * 6);
    const F = (15 + r * 44) * (1 + this._jit * (0.04 - r * 0.025));
    const T = 0.06;
    this.oscA.frequency.setTargetAtTime(F, now, T);
    this.oscB.frequency.setTargetAtTime(F / 2, now, T);
    this.amOsc.frequency.setTargetAtTime(F, now, T);
    this.whine.frequency.setTargetAtTime(F * 9.2, now, T);
    this.gB.gain.setTargetAtTime(0.22 - r * 0.15, now, 0.2);
    this.toneLP.frequency.setTargetAtTime((380 + r * 900) * (1 - far * 0.5) * (s.firstPerson ? 0.85 : 1), now, 0.1);
    this.exBP.frequency.setTargetAtTime(320 + r * 650, now, 0.1);
    this.amDepth.gain.setTargetAtTime(0.45 - r * 0.15, now, 0.2);
    this.whineG.gain.setTargetAtTime(0.025 * r * r * (1 - far), now, 0.2);
    this.motorView.frequency.setTargetAtTime(s.firstPerson ? 3200 : 9000, now, 0.3);   // behind you in first person: a touch duller
    const ease = this._run * this._run * (3 - 2 * this._run);
    const motor = ease * (0.12 + 0.07 * r) * near * (s.firstPerson ? 0.85 : 1);
    this.motorMix.gain.setTargetAtTime(motor, now, 0.08);

    // ---- water along the hull
    const wet = s.inWater === false ? 0 : 1;
    const heaveK = clamp(Math.abs(s.heave || 0) * 2.2, 0, 1);
    const swell = clamp(s.swell ?? 0.5, 0, 1.5);
    const wash = wet * (0.05 + 0.05 * swell * heaveK + 0.12 * sp) * near;
    this.washG.gain.setTargetAtTime(wash, now, 0.25);
    this.washBP.frequency.setTargetAtTime(380 + sp * 700, now, 0.3);
    const hiss = wet * 0.11 * Math.pow(sp, 1.6) * near * (1 - far * 0.8);
    this.hissG.gain.setTargetAtTime(hiss, now, 0.2);
    this.water.gain.setTargetAtTime(1, now, 0.1);

    // ---- laps: the swell rising against the hull
    if (wet) {
      const heave = s.heave || 0;
      this._lapT -= dt;
      if (this._lastHeave <= 0 && heave > 0 && this._lapT <= 0 && sp < 0.6) {
        this._lapT = 0.6;
        this.lap(clamp(0.35 + swell * 0.7, 0, 1.2) * (0.6 + Math.random() * 0.4) * (1 - sp));
      }
      this._lastHeave = heave;
      // little ones in between, and the chop under way
      this._chopT -= dt;
      if (this._chopT <= 0) {
        this._chopT = sp > 0.15 ? 0.12 + Math.random() * 0.35 : 0.9 + Math.random() * 2.2;
        this.lap((sp > 0.15 ? 0.25 + 0.4 * sp : 0.2 + 0.25 * swell) * (0.5 + Math.random() * 0.5), sp);
      }
      if (s.slap > 0) this.slap(s.slap);
    }
  }

  _ok() { if (!this.sfx.ctx) return false; if (!this.ctx) this._build(); return true; }

  /** Water lapping against the hull: a soft "chlup", a hollow ring under the hull, a bubble or two. */
  lap(k = 1, sp = 0) {
    if (!this._ok() || k < 0.03) return;
    const S = this.sfx, v = () => 0.85 + Math.random() * 0.3, n = this._near, dest = this.events;
    const f = (480 + 300 * sp) * v();
    S._wash(0, { type: 'bandpass', f0: f * 1.3, f1: f * 0.75, q: 2.2, a: 0.025 * v(), d: 0.18 * v(), peak: 0.12 * k * n, dest });
    S._wash(0.03 * v(), { type: 'bandpass', f0: f * 2.2, f1: f * 1.6, q: 3.5, a: 0.015, d: 0.1, peak: 0.045 * k * n, dest });
    if (Math.random() < 0.6) S._bubble(0.04 + Math.random() * 0.1, 700 + Math.random() * 900, 0.03 + Math.random() * 0.03, 0.02 * k * n, 1.3, dest);
  }

  /** The bow meeting a wave under way: a wet slap (no thump) and a puff of spray. */
  slap(k) {
    if (!this._ok()) return;
    const S = this.sfx, n = this._near, kk = clamp(k * 1.6, 0.1, 1.2), dest = this.events;
    S._wash(0, { type: 'bandpass', f0: 1100 + Math.random() * 400, f1: 650, q: 1.1, a: 0.006, d: 0.1, peak: 0.16 * kk * n, dest });
    S._wash(0.01, { type: 'lowpass', f0: 2400, f1: 900, q: 0.6, a: 0.015, d: 0.2, peak: 0.1 * kk * n, dest });
    S._wash(0.03, { type: 'highpass', f0: 3200, f1: 2600, q: 0.5, a: 0.03, d: 0.35, peak: 0.05 * kk * n, dest });
    for (let i = 0; i < 3; i++) S._bubble(0.25 + Math.random() * 0.35, 1800 + Math.random() * 2400, 0.015, 0.012 * kk * n, 1.2, dest);
  }

  /** Nudging the shore or the dock: a splash against the hull and a hollow knock, no bang. */
  bump(hit = 1) {
    if (!this._ok()) return;
    const S = this.sfx, k = clamp(hit / 3, 0.15, 1) * 2, n = this._near, dest = this.events;
    S._wash(0, { type: 'bandpass', f0: 900, f1: 500, q: 1.2, a: 0.008, d: 0.16, peak: 0.13 * k * n, dest });
    S._wash(0.005, { type: 'bandpass', f0: 330, f1: 260, q: 5, a: 0.01, d: 0.14, peak: 0.08 * k * n, dest });   // the hull rings, above the thump range
    this.lap(0.8 * k, 0);
    S.droplets(4, 0.8 * k * n, 0.15, 0.35);
  }

  /** Running up a beach: the bow splash and the keel hissing and grinding over sand as it slows. */
  beach(speed = 4) {
    if (!this._ok()) return;
    const S = this.sfx, k = clamp(speed / 6, 0.3, 1) * 2, n = this._near, dest = this.events;
    S._wash(0, { type: 'lowpass', f0: 3000, f1: 900, q: 0.6, a: 0.012, d: 0.35, peak: 0.14 * k * n, dest });
    S._wash(0.02, { type: 'bandpass', f0: 700, f1: 420, q: 1, a: 0.04, d: 0.25, peak: 0.07 * k * n, dest });
    // sand under the keel: a rough band of noise that slows down with the boat
    S._wash(0.05, { type: 'bandpass', f0: 2200, f1: 700, q: 0.7, a: 0.08, d: 0.9 * k + 0.3, sweep: 1.2, peak: 0.06 * k * n, dest });
    S._wash(0.08, { type: 'highpass', f0: 4200, f1: 2500, q: 0.5, a: 0.1, d: 0.7, peak: 0.03 * k * n, dest });
    S.droplets(6, k * n, 0.2, 0.5);
  }
}

/** A pulse train (duty d) as a band-limited wave: the "putt" of each firing. */
function pulseWave(ctx, d, harmonics) {
  const re = new Float32Array(harmonics + 1), im = new Float32Array(harmonics + 1);
  for (let k = 1; k <= harmonics; k++) {
    const a = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * d) * Math.exp(-k / (harmonics * 0.6));
    re[k] = a;
  }
  return ctx.createPeriodicWave(re, im, { disableNormalization: false });
}

function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function whiteBuffer(ctx, sec, seed) {
  const n = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0), r = rng(seed);
  for (let i = 0; i < n; i++) d[i] = r() * 2 - 1;
  fadeLoop(d, ctx.sampleRate);
  return buf;
}

/** Pink noise (softer, more like moving water than white noise). */
function pinkBuffer(ctx, sec, seed) {
  const n = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0), r = rng(seed);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
  }
  fadeLoop(d, ctx.sampleRate);
  return buf;
}

/** Crossfade the end into the start so the loop point has no click. */
function fadeLoop(d, sr) {
  const m = Math.floor(sr * 0.05), n = d.length;
  for (let i = 0; i < m; i++) { const k = i / m; d[i] = d[i] * k + d[n - m + i] * (1 - k); }
  return d.subarray(0, n - m);
}

function loopNoise(ctx, buf) {
  const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
  s.loopStart = 0; s.loopEnd = buf.duration - 0.05;
  s.start(0, Math.random() * buf.duration * 0.5);
  return s;
}
