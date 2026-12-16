import { TRACKS, STATION_NAME } from '../data/music.js';

/**
 * Island Radio: original music, composed from data/music.js and synthesised live with Web Audio.
 *
 *  composeTrack(track)  -> { events, totalBeats, seconds }   pure, deterministic, runs in Node
 *  new MusicPlayer(game)                                     the radio (speakers in the house)
 *
 * Signal chain: voices -> part buses -> [sidechain pump for keys/pad/lead/strum/bass]
 *   -> club filter (section sweeps) -> transport (play/pause) -> proximity -> volume
 *   -> [dry + convolution reverb] -> tone lowpass -> compressor -> limiter -> analyser -> speakers.
 * The lead also feeds a dotted-8th echo. Risers and impacts (part 'fx') skip the filter.
 *
 * Club features (all optional per track/section, see data/music.js):
 *   track.kit      piece -> voice (e.g. { kick: 'ckick' }), track.fill = drum piece for section fills
 *   track.pump     sidechain depth 0..1 (music ducks on every kick)
 *   section.kit    which drum pieces play; section.build (snare roll + riser + kick drop-out);
 *   section.drop   impact on its first beat; section.filter [fromHz, toHz] sweep across the section
 */

// ====================================================================== composition (pure)

const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  majorPent: [0, 2, 4, 7, 9],
  minor: [0, 2, 3, 5, 7, 8, 10],
  minorPent: [0, 3, 5, 7, 10],
};

const QUALITIES = {
  maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], 7: [0, 4, 7, 10], 9: [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], 6: [0, 4, 7, 9], 69: [0, 4, 7, 9, 14],
  add9: [0, 4, 7, 14], sus2: [0, 2, 7], sus4: [0, 5, 7, 10], m6: [0, 3, 7, 9],
  m: [0, 3, 7], maj: [0, 4, 7], m11: [0, 3, 7, 10, 14, 17], madd9: [0, 3, 7, 14],
};

const DRUMS = ['kick', 'snare', 'clap', 'hat', 'ohat', 'shaker', 'rim', 'perc'];

export function parseChord(sym) {
  const m = /^(\d+):([a-z0-9]+)(?:\*(\d+))?$/.exec(String(sym).trim());
  if (!m || !QUALITIES[m[2]]) throw new Error(`Bad chord "${sym}"`);
  return { root: Number(m[1]) % 12, quality: m[2], intervals: QUALITIES[m[2]], bars: Number(m[3] || 1) };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lazy swing: off-beat 8ths move to `swing` of the beat; everything in between scales along. */
function swingBeat(b, swing) {
  const i = Math.floor(b), f = b - i;
  if (swing === 0.5) return b;
  return i + (f < 0.5 ? f * (swing / 0.5) : swing + (f - 0.5) * ((1 - swing) / 0.5));
}

/** Voice pitch classes near `center`, within [lo, hi]. */
function voiceChord(pcs, center, lo, hi) {
  const notes = new Set();
  for (const pc of pcs) {
    let best = null;
    for (let m = lo; m <= hi; m++) if (((m % 12) + 12) % 12 === pc && (best == null || Math.abs(m - center) < Math.abs(best - center))) best = m;
    if (best != null) notes.add(best);
  }
  return [...notes].sort((a, b) => a - b);
}

const nearestIn = (list, x) => list.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b), list[0]);

/**
 * Turn a track's data into a list of note events (times in beats, already swung).
 * event: { t, dur, part: 'keys'|'lead'|'bass'|'strum'|'pad'|drum, voice, midi, vel }
 */
export function composeTrack(track) {
  const rng = mulberry32(track.seed || 1);
  const bpb = track.beatsPerBar || 4;
  const key = track.key;
  const scale = SCALES[track.scale] || SCALES.major;
  const events = [];
  const sweeps = [];   // club filter automation: { t, dur, from, to } in beats / Hz
  const push = (e) => { if (e.dur > 0 && e.vel > 0) events.push(e); };
  const kitVoice = (piece) => track.kit?.[piece] || piece;

  // --- bar plan: which section and chord each bar has
  const bars = [];
  track.sections.forEach((sec, si) => {
    const prog = track.progressions[sec.prog].map(parseChord);
    let ci = 0, held = 0;
    for (let b = 0; b < sec.bars; b++) {
      const ch = prog[ci];
      bars.push({ sec, si, barInSec: b, chord: { ...ch, pc: (key + ch.root) % 12 } });
      if (++held >= ch.bars) { held = 0; ci = (ci + 1) % prog.length; }
    }
  });
  const nBars = bars.length;
  const lastSi = track.sections.length - 1;

  const pcsOf = (ch, maxTones = 5) => {
    let iv = ch.intervals;
    if (iv.length > maxTones || (maxTones === 4 && iv.length > 4)) iv = iv.filter((x) => x !== 7);
    return iv.map((x) => (ch.pc + x) % 12);
  };
  const bassRoot = (pc) => 34 + ((pc - 10 + 12) % 12); // Bb1 .. A2
  const has = (bar, layer) => bar.sec.layers.includes(layer);
  const energyOf = (bar) => {
    let e = bar.sec.energy ?? 1;
    if (bar.si === lastSi) e *= 1 - 0.55 * (bar.barInSec / bar.sec.bars); // gentle fade-out in the last section
    if (bar.si === 0) e *= 0.85 + 0.15 * (bar.barInSec / bar.sec.bars);
    return e;
  };

  let keysCenter = 63, padCenter = 57, strumCenter = 68;
  for (let bi = 0; bi < nBars; bi++) {
    const bar = bars[bi], ch = bar.chord, t0 = bi * bpb, E = energyOf(bar);
    const next = bars[bi + 1]?.chord || ch;
    if (bar.barInSec === 0) {
      const f = bar.sec.filter;
      sweeps.push(f ? { t: t0, dur: bar.sec.bars * bpb, from: f[0], to: f[1] } : { t: t0, dur: 0.05, from: 18000, to: 18000 });
      if (bar.sec.drop) push({ t: t0, dur: bpb * 2, part: 'fx', voice: 'impact', midi: 0, vel: 0.8 });
    }
    const sec = bar.sec, fromEnd = sec.bars - 1 - bar.barInSec;
    if (sec.build && fromEnd === 3) push({ t: t0, dur: bpb * 4, part: 'fx', voice: 'riser', midi: 0, vel: 0.7 });

    // ---- keys
    if (has(bar, 'keys')) {
      const v = voiceChord(pcsOf(ch, 4), keysCenter, 52, 74);
      keysCenter = 0.7 * (v.reduce((s, x) => s + x, 0) / v.length) + 0.3 * 63;
      const voice = track.instruments.keys;
      const style = track.keys.style;
      if (style === 'pad') {
        v.forEach((m) => push({ t: t0, dur: bpb, part: 'keys', voice, midi: m, vel: 0.45 * E }));
      } else if (style === 'arp') {
        const seq = [...v, ...v.slice(1, -1).reverse()];
        track.keys.pattern.forEach(([b, d], i) => push({ t: t0 + b, dur: d * 1.6, part: 'keys', voice, midi: seq[i % seq.length], vel: (0.42 + (i === 0 ? 0.1 : 0)) * E }));
      } else {
        track.keys.pattern.forEach(([b, d], i) => {
          const accent = i === 0 ? 0.08 : 0;
          v.forEach((m, k) => push({ t: t0 + b + k * 0.012, dur: d, part: 'keys', voice, midi: m, vel: (0.4 + accent + rng() * 0.06) * E }));
        });
      }
    }

    // ---- pad
    if (has(bar, 'pad')) {
      const v = voiceChord(pcsOf(ch, 4), padCenter, 48, 67);
      padCenter = 0.6 * (v.reduce((s, x) => s + x, 0) / v.length) + 0.4 * 57;
      v.forEach((m) => push({ t: t0, dur: bpb, part: 'pad', voice: track.instruments.pad, midi: m, vel: 0.5 * E }));
    }

    // ---- strum (ukulele-like)
    if (has(bar, 'strum')) {
      const v = voiceChord(pcsOf(ch, 4), strumCenter, 60, 77).slice(-4);
      strumCenter = 0.6 * (v.reduce((s, x) => s + x, 0) / v.length) + 0.4 * 68;
      const pat = track.strum;
      pat.forEach(([b, dir], i) => {
        const nextB = i + 1 < pat.length ? pat[i + 1][0] : bpb + pat[0][0];
        const dur = Math.min(1.5, nextB - b + 0.1);
        const notes = dir === 'd' ? v : v.slice(1).reverse();
        notes.forEach((m, k) => push({ t: t0 + b + k * 0.025, dur, part: 'strum', voice: track.instruments.strum, midi: m,
          vel: (dir === 'd' ? 0.55 : 0.38) * E * (0.9 + rng() * 0.2) }));
      });
    }

    // ---- bass
    if (has(bar, 'bass')) {
      const r = bassRoot(ch.pc);
      const third = ch.intervals.includes(4) ? 4 : ch.intervals.includes(3) ? 3 : 5;
      const seventh = ch.intervals.find((x) => x === 10 || x === 11) ?? 12;
      const nr = bassRoot(next.pc);
      track.bass.forEach(([b, tone, d]) => {
        let m = r;
        if (tone === '3') m = r + third;
        else if (tone === '5') m = r + 7;
        else if (tone === '7') m = r + seventh;
        else if (tone === 'o') m = r + 12;
        else if (tone === 'app') m = next.pc === ch.pc ? r + 7 : nr + (rng() < 0.5 ? -1 : 1);
        if (m > 52) m -= 12;
        push({ t: t0 + b, dur: d * 0.92, part: 'bass', voice: track.instruments.bass, midi: m, vel: (b === 0 ? 0.78 : 0.62) * E });
      });
    }

    // ---- drums
    if (has(bar, 'drums')) {
      const lastOfSec = bar.barInSec === bar.sec.bars - 1 && bi < nBars - 1;
      const kit = sec.kit || DRUMS;
      for (const piece of DRUMS) {
        if (!kit.includes(piece)) continue;
        const pat = track.drums[piece] || '';
        for (let s = 0; s < pat.length && s < bpb * 4; s++) {
          const c = pat[s];
          if (c === '.' || c === ' ') continue;
          if (piece === 'kick' && sec.build && fromEnd === 0 && s >= 8) continue; // kick drops out before the drop
          push({ t: t0 + s / 4, dur: 0.25, part: piece, voice: kitVoice(piece), midi: 0, vel: (Number(c) / 9) * 0.9 * E * (0.92 + rng() * 0.16) });
        }
      }
      if (sec.build && fromEnd <= 1) { // snare roll: 8ths, then 16ths, rising
        const step = fromEnd === 1 ? 0.5 : 0.25, n = bpb / step;
        for (let k = 0; k < n; k++) push({ t: t0 + k * step, dur: 0.2, part: 'snare', voice: kitVoice('snare'), midi: 0, vel: Math.min(1, (0.3 + 0.5 * ((1 - fromEnd) + k / n) / 2) * 1.1) });
      } else if (lastOfSec) { // a little fill into the next section
        const piece = track.fill || (track.drums.snare ? 'snare' : track.drums.rim ? 'rim' : 'shaker');
        [0.25, 0.5, 0.75].forEach((f, k) => push({ t: t0 + bpb - 1 + f, dur: 0.25, part: piece, voice: kitVoice(piece), midi: 0, vel: (0.3 + k * 0.12) * E }));
      }
    }
  }

  // ---- melody: motifs grown into call-and-answer phrases
  const [lo, hi] = track.melody.register;
  const S = [];
  for (let m = lo - 12; m <= hi + 12; m++) if (scale.includes(((m - key) % 12 + 12) % 12)) S.push(m);
  const motifs = track.melody.motifs;
  const pb = track.melody.phraseBars, rest = track.melody.restBars;
  let prev = Math.round((lo + hi) / 2), phraseNo = 0, motifIdx = Math.floor(rng() * motifs.length);
  let bi = 0;
  while (bi < nBars) {
    const bar = bars[bi];
    if (!has(bar, 'lead')) { bi++; continue; }
    // phrases must stay inside one section
    const secEnd = bi - bar.barInSec + bar.sec.bars;
    if (bi + pb > secEnd) { bi = secEnd; continue; }
    const isAnswer = phraseNo % 2 === 1;
    if (!isAnswer) motifIdx = (motifIdx + 1 + Math.floor(rng() * (motifs.length - 1 || 1))) % motifs.length;
    const motif = motifs[motifIdx];
    const chord0 = bar.chord;
    const tones0 = S.filter((m) => chord0.intervals.some((iv) => (chord0.pc + iv) % 12 === ((m % 12) + 12) % 12) && m >= lo && m <= hi);
    const anchor = nearestIn(tones0.length ? tones0 : S, isAnswer ? prev - 2 : prev);
    let aIdx = S.indexOf(nearestIn(S, anchor));
    const shift = isAnswer ? (rng() < 0.5 ? -1 : 1) : 0;
    const voice = bar.sec.lead || track.instruments.lead;
    const notes = [];
    motif.forEach(([b, d, step], k) => {
      if (k > 0 && k < motif.length - 1 && rng() < 0.12) return; // breathe: drop a note now and then
      let st = step + shift + (k > 0 && k < motif.length - 1 && rng() < 0.25 ? (rng() < 0.5 ? -1 : 1) : 0);
      let idx = aIdx + st;
      idx = Math.max(0, Math.min(S.length - 1, idx));
      let m = S[idx];
      const t = bi * bpb + b;
      const nb = bars[Math.min(nBars - 1, Math.floor(t / bpb))];
      const beatIn = t - Math.floor(t / bpb) * bpb;
      const strong = beatIn === 0 || (bpb === 4 && beatIn === 2);
      const chordPcs = nb.chord.intervals.map((iv) => (nb.chord.pc + iv) % 12);
      if ((strong && d >= 0.5) || k === motif.length - 1) {
        const want = k === motif.length - 1 && isAnswer ? [nb.chord.pc, (nb.chord.pc + (nb.chord.intervals[1] ?? 4)) % 12] : chordPcs;
        let best = m, bd = 99;
        for (let x = m - 4; x <= m + 4; x++) if (want.includes(((x % 12) + 12) % 12) && Math.abs(x - m) < bd) { bd = Math.abs(x - m); best = x; }
        m = best;
      }
      while (m > hi) m -= 12;
      while (m < lo) m += 12;
      const dd = k === motif.length - 1 && isAnswer ? Math.max(d, 1.5) : d;
      notes.push({ t, dur: dd, part: 'lead', voice, midi: m, vel: (0.6 + (strong ? 0.1 : 0) + rng() * 0.08) * energyOf(nb) });
    });
    for (let i = 0; i < notes.length; i++) { // keep the lead monophonic
      const nxt = notes[i + 1];
      if (nxt && notes[i].t + notes[i].dur > nxt.t - 0.02) notes[i].dur = Math.max(0.1, nxt.t - notes[i].t - 0.02);
      push(notes[i]);
    }
    if (notes.length) prev = notes[notes.length - 1].midi;
    phraseNo++;
    bi += pb + (isAnswer ? rest : 0);
  }

  // ---- final chord to close the song
  const endT = nBars * bpb;
  const home = parseChord(track.progressions[track.sections[lastSi].prog][0]);
  const homePc = (key + home.root) % 12;
  voiceChord(home.intervals.slice(0, 4).map((x) => (homePc + x) % 12), 62, 52, 74)
    .forEach((m) => push({ t: endT, dur: bpb * 1.5, part: 'keys', voice: track.instruments.keys, midi: m, vel: 0.32 }));
  push({ t: endT, dur: bpb * 1.2, part: 'bass', voice: track.instruments.bass, midi: bassRoot(homePc), vel: 0.45 });

  // ---- swing + a touch of human timing (club tracks keep it tight)
  const swing = track.swing ?? 0.5, human = track.humanize ?? 1;
  for (const e of events) {
    const isDrum = DRUMS.includes(e.part) || e.part === 'fx';
    e.t = Math.max(0, swingBeat(e.t, swing) + (rng() - 0.5) * (isDrum ? 0.012 : 0.02) * human);
    e.vel = Math.min(1, e.vel);
  }
  events.sort((a, b) => a.t - b.t);
  const totalBeats = endT + bpb * 1.5;
  return { events, sweeps, totalBeats, seconds: totalBeats * 60 / track.bpm, bpm: track.bpm };
}

// ====================================================================== synthesis

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const PART_PAN = { keys: -0.12, lead: 0.15, bass: 0, strum: -0.32, pad: 0, kick: 0, snare: 0.05, clap: 0, hat: 0.25, ohat: -0.2, shaker: 0.3, rim: -0.15, perc: -0.3, fx: 0 };
const PUMPED = ['keys', 'pad', 'lead', 'strum'];
/** Bus gain per part: balances the club mix (measured: kick ~-18 dB, bass ~-21, lead ~-24, keys/pad ~-26, hats ~-28). */
const PART_GAIN = { keys: 3, lead: 4.6, pad: 2.6, strum: 2.4, bass: 1.1, kick: 1, snare: 1.3, clap: 1.5, hat: 2.5, ohat: 2.4, shaker: 2.2, rim: 1.4, perc: 1.5, fx: 1.5 };

/** n detuned sawtooth oscillators into `dest` (a supersaw). Returns the oscillators. */
function sawStack(c, f, cents, dest) {
  return cents.map((d) => { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = d; o.connect(dest); return o; });
}

/**
 * Instrument voices. Each schedules one note: (synth, out, t, midi, dur, vel).
 * All envelopes use setTargetAtTime / linear ramps (never an exponential ramp to 0),
 * and every voice stays well below full scale; the limiter catches the rest.
 */
const VOICES = {
  // electric-piano-ish: soft FM tine over a sine body
  ep(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain(), lp = c.createBiquadFilter();
    car.frequency.value = f; mod.frequency.value = f;
    mg.gain.setValueAtTime(f * 1.1 * vel, t); mg.gain.setTargetAtTime(f * 0.08, t, 0.25);
    lp.type = 'lowpass'; lp.frequency.value = 2600;
    s.env(g.gain, t, 0.005, 0.22 * vel, dur, 1.6, 0.35);
    mod.connect(mg).connect(car.frequency);
    car.connect(lp).connect(g).connect(out);
    s.run([car, mod], t, dur + 1.4);
  },
  softpiano(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o1 = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), g = c.createGain(), lp = c.createBiquadFilter();
    o1.type = 'triangle'; o1.frequency.value = f; o2.frequency.value = f * 2; g2.gain.value = 0.25;
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(Math.min(5000, f * 6), t); lp.frequency.setTargetAtTime(Math.min(1800, f * 2.5), t, 0.3);
    s.env(g.gain, t, 0.004, 0.2 * vel, dur, 1.2, 0.3);
    o2.connect(g2).connect(lp); o1.connect(lp).connect(g).connect(out);
    s.run([o1, o2], t, dur + 1.1);
  },
  marimba(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o1 = c.createOscillator(), o2 = c.createOscillator(), g1 = c.createGain(), g2 = c.createGain();
    o1.frequency.value = f; o2.frequency.value = f * 3.93;
    const len = Math.min(0.9, 0.35 + dur * 0.3);
    g1.gain.setValueAtTime(0, t); g1.gain.linearRampToValueAtTime(0.3 * vel, t + 0.003); g1.gain.setTargetAtTime(0, t + 0.01, len / 3);
    g2.gain.setValueAtTime(0, t); g2.gain.linearRampToValueAtTime(0.08 * vel, t + 0.002); g2.gain.setTargetAtTime(0, t + 0.004, 0.03);
    o1.connect(g1).connect(out); o2.connect(g2).connect(out);
    s.run([o1, o2], t, len * 2 + 0.1);
  },
  kalimba(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o1 = c.createOscillator(), o2 = c.createOscillator(), g1 = c.createGain(), g2 = c.createGain();
    o1.frequency.value = f; o2.frequency.value = f * 5.4;
    g1.gain.setValueAtTime(0, t); g1.gain.linearRampToValueAtTime(0.26 * vel, t + 0.004); g1.gain.setTargetAtTime(0, t + 0.01, 0.4);
    g2.gain.setValueAtTime(0, t); g2.gain.linearRampToValueAtTime(0.05 * vel, t + 0.002); g2.gain.setTargetAtTime(0, t + 0.004, 0.05);
    o1.connect(g1).connect(out); o2.connect(g2).connect(out);
    s.run([o1, o2], t, 1.8);
  },
  // steel-pan-like: bright FM attack melting into a round tone
  steel(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), o2 = c.createOscillator(), g2 = c.createGain(), g = c.createGain();
    car.frequency.value = f; mod.frequency.value = f * 2; o2.frequency.value = f * 2.01;
    mg.gain.setValueAtTime(f * 1.4, t); mg.gain.setTargetAtTime(f * 0.05, t, 0.06);
    g2.gain.setValueAtTime(0.06 * vel, t); g2.gain.setTargetAtTime(0, t + 0.02, 0.2);
    s.env(g.gain, t, 0.004, 0.2 * vel, Math.min(dur, 0.4), 1.0, 0.35);
    mod.connect(mg).connect(car.frequency);
    car.connect(g).connect(out); o2.connect(g2).connect(out);
    s.run([car, mod, o2], t, Math.min(dur, 0.4) + 1.2);
  },
  vibes(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o1 = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), g = c.createGain(), trem = c.createGain(), lfo = c.createOscillator(), lg = c.createGain();
    o1.frequency.value = f; o2.frequency.value = f * 4; g2.gain.value = 0.06;
    lfo.frequency.value = 4.8; lg.gain.value = 0.22; trem.gain.value = 0.78;
    lfo.connect(lg).connect(trem.gain);
    s.env(g.gain, t, 0.006, 0.22 * vel, dur, 1.8, 0.5);
    o2.connect(g2).connect(trem); o1.connect(trem).connect(g).connect(out);
    s.run([o1, o2, lfo], t, dur + 1.9);
  },
  // soft breathy whistle / flute
  whistle(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), lfo = c.createOscillator(), lg = c.createGain(), g = c.createGain(), lp = c.createBiquadFilter();
    o.type = 'triangle'; o.frequency.value = f; o2.frequency.value = f; g2.gain.value = 0.6;
    lfo.frequency.value = 5.2; lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(f * 0.006, t + 0.35);
    lfo.connect(lg); lg.connect(o.frequency); lg.connect(o2.frequency);
    lp.type = 'lowpass'; lp.frequency.value = 2400;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.06);
    g.gain.setValueAtTime(0.13 * vel, t + Math.max(0.07, dur - 0.05)); g.gain.linearRampToValueAtTime(0, t + dur + 0.15);
    o2.connect(g2).connect(lp); o.connect(lp).connect(g).connect(out);
    s.run([o, o2, lfo], t, dur + 0.2);
  },
  // nylon/ukulele-ish pluck: filtered saw with a quick filter drop
  uke(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), lp = c.createBiquadFilter(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.value = f; o2.type = 'triangle'; o2.frequency.value = f; g2.gain.value = 0.8;
    lp.type = 'lowpass'; lp.Q.value = 0.8;
    lp.frequency.setValueAtTime(Math.min(7000, f * 7), t); lp.frequency.setTargetAtTime(f * 1.6, t, 0.07);
    const len = Math.min(dur, 1.2);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.1 * vel, t + 0.003);
    g.gain.setTargetAtTime(0.04 * vel, t + 0.01, 0.18); g.gain.setTargetAtTime(0, t + len, 0.06);
    o2.connect(g2).connect(lp); o.connect(lp).connect(g).connect(out);
    s.run([o, o2], t, len + 0.4);
  },
  round(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), lp = c.createBiquadFilter(), g = c.createGain();
    o.frequency.value = f; o2.type = 'triangle'; o2.frequency.value = f; g2.gain.value = 0.35;
    lp.type = 'lowpass'; lp.frequency.value = 520;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.42 * vel, t + 0.012);
    g.gain.setTargetAtTime(0.3 * vel, t + 0.02, 0.25); g.gain.setTargetAtTime(0, t + dur, 0.05);
    o2.connect(g2).connect(lp); o.connect(lp).connect(g).connect(out);
    s.run([o, o2], t, dur + 0.35);
  },
  upright(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), lp = c.createBiquadFilter(), g = c.createGain();
    o.type = 'triangle'; o.frequency.value = f; o2.frequency.value = f; g2.gain.value = 0.7;
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t); lp.frequency.setTargetAtTime(380, t, 0.08);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.45 * vel, t + 0.006);
    g.gain.setTargetAtTime(0.12 * vel, t + 0.01, 0.3); g.gain.setTargetAtTime(0, t + dur, 0.06);
    o2.connect(g2).connect(lp); o.connect(lp).connect(g).connect(out);
    s.run([o, o2], t, dur + 0.4);
  },
  warm(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const a = c.createOscillator(), b = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain();
    a.type = b.type = 'sawtooth'; a.frequency.value = f; b.frequency.value = f; a.detune.value = -7; b.detune.value = 7;
    lp.type = 'lowpass'; lp.frequency.value = 750; lp.Q.value = 0.3;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05 * vel, t + 0.9);
    g.gain.setValueAtTime(0.05 * vel, t + Math.max(0.95, dur)); g.gain.linearRampToValueAtTime(0, t + Math.max(0.95, dur) + 1.2);
    a.connect(lp); b.connect(lp); lp.connect(g).connect(out);
    s.run([a, b], t, Math.max(0.95, dur) + 1.3);
  },
  // ---- soft drum kit
  kick(s, out, t, midi, dur, vel) {
    const c = s.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(115, t); o.frequency.exponentialRampToValueAtTime(44, t + 0.12);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.55 * vel, t + 0.004); g.gain.setTargetAtTime(0, t + 0.02, 0.09);
    o.connect(g).connect(out);
    s.run([o], t, 0.5);
  },
  snare(s, out, t, midi, dur, vel) { // brushed snare
    const c = s.ctx, n = s.noise(), bp = c.createBiquadFilter(), g = c.createGain();
    bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 0.5;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.16 * vel, t + 0.012); g.gain.setTargetAtTime(0, t + 0.03, 0.07);
    n.connect(bp).connect(g).connect(out);
    s.run([n], t, 0.4);
  },
  hat(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), hp = c.createBiquadFilter(), g = c.createGain();
    hp.type = 'highpass'; hp.frequency.value = 7500;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.07 * vel, t + 0.002); g.gain.setTargetAtTime(0, t + 0.005, 0.02);
    n.connect(hp).connect(g).connect(out);
    s.run([n], t, 0.15);
  },
  shaker(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), bp = c.createBiquadFilter(), g = c.createGain();
    bp.type = 'bandpass'; bp.frequency.value = 5800; bp.Q.value = 1.2;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12 * vel, t + 0.015); g.gain.setTargetAtTime(0, t + 0.025, 0.025);
    n.connect(bp).connect(g).connect(out);
    s.run([n], t, 0.2);
  },
  rim(s, out, t, midi, dur, vel) {
    const c = s.ctx, o = c.createOscillator(), g = c.createGain(), bp = c.createBiquadFilter();
    o.type = 'triangle'; o.frequency.value = 1750; bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 2;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12 * vel, t + 0.001); g.gain.setTargetAtTime(0, t + 0.003, 0.012);
    o.connect(bp).connect(g).connect(out);
    s.run([o], t, 0.1);
  },

  // ================================================================ club kit
  // punchy kick: fast pitch drop, a click on top, and a short round tail
  ckick(s, out, t, midi, dur, vel) {
    const c = s.ctx, o = c.createOscillator(), g = c.createGain(), n = s.noise(), hp = c.createBiquadFilter(), ng = c.createGain();
    o.frequency.setValueAtTime(165, t); o.frequency.exponentialRampToValueAtTime(52, t + 0.075); o.frequency.exponentialRampToValueAtTime(44, t + 0.3);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.8 * vel, t + 0.002); g.gain.setTargetAtTime(0.5 * vel, t + 0.01, 0.06); g.gain.setTargetAtTime(0, t + 0.12, 0.07);
    hp.type = 'highpass'; hp.frequency.value = 2500;
    ng.gain.setValueAtTime(0, t); ng.gain.linearRampToValueAtTime(0.18 * vel, t + 0.001); ng.gain.setTargetAtTime(0, t + 0.002, 0.004);
    o.connect(g).connect(out); n.connect(hp).connect(ng).connect(out);
    s.run([o], t, 0.55); s.run([n], t, 0.05);
  },
  // hand clap: three quick bursts and a short room tail
  clap(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), bp = c.createBiquadFilter(), g = c.createGain();
    bp.type = 'bandpass'; bp.frequency.value = 1250; bp.Q.value = 1.1;
    const p = g.gain, a = 0.55 * vel;
    p.setValueAtTime(0, t);
    for (const k of [0, 0.011, 0.023]) { p.setValueAtTime(a, t + k); p.setTargetAtTime(0.05 * a, t + k + 0.001, 0.003); }
    p.setValueAtTime(a * 0.8, t + 0.034); p.setTargetAtTime(0, t + 0.036, 0.055);
    n.connect(bp).connect(g).connect(out);
    s.run([n], t, 0.4);
  },
  // tight snare for rolls and fills: noise crack + a short tuned body
  csnare(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), bp = c.createBiquadFilter(), g = c.createGain(), o = c.createOscillator(), og = c.createGain();
    bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 0.7;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.34 * vel, t + 0.002); g.gain.setTargetAtTime(0, t + 0.01, 0.045);
    o.type = 'triangle'; o.frequency.setValueAtTime(240, t); o.frequency.exponentialRampToValueAtTime(170, t + 0.06);
    og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.18 * vel, t + 0.002); og.gain.setTargetAtTime(0, t + 0.01, 0.03);
    n.connect(bp).connect(g).connect(out); o.connect(og).connect(out);
    s.run([n], t, 0.3); s.run([o], t, 0.2);
  },
  // crisp closed hat
  chat(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), hp = c.createBiquadFilter(), pk = c.createBiquadFilter(), g = c.createGain();
    hp.type = 'highpass'; hp.frequency.value = 8000; pk.type = 'peaking'; pk.frequency.value = 10500; pk.gain && (pk.gain.value = 6);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.26 * vel, t + 0.001); g.gain.setTargetAtTime(0, t + 0.003, 0.018);
    n.connect(hp).connect(pk).connect(g).connect(out);
    s.run([n], t, 0.12);
  },
  // open hat on the off-beat: the classic house "tss"
  ohat(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), hp = c.createBiquadFilter(), g = c.createGain();
    hp.type = 'highpass'; hp.frequency.value = 6500;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22 * vel, t + 0.004); g.gain.setTargetAtTime(0, t + 0.02, 0.07);
    n.connect(hp).connect(g).connect(out);
    s.run([n], t, 0.45);
  },
  // conga-ish percussion
  perc(s, out, t, midi, dur, vel) {
    const c = s.ctx, o = c.createOscillator(), g = c.createGain();
    const f = 330 + ((t * 7.3) % 1 > 0.5 ? 90 : 0);
    o.frequency.setValueAtTime(f * 1.25, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.2 * vel, t + 0.002); g.gain.setTargetAtTime(0, t + 0.01, 0.05);
    o.connect(g).connect(out);
    s.run([o], t, 0.3);
  },
  // white-noise riser for builds (dur = its whole length)
  riser(s, out, t, midi, dur, vel) {
    const c = s.ctx, n = s.noise(), bp = c.createBiquadFilter(), g = c.createGain();
    bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(350, t); bp.frequency.exponentialRampToValueAtTime(9000, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.14 * vel, t + dur * 0.95); g.gain.linearRampToValueAtTime(0, t + dur + 0.02);
    n.connect(bp).connect(g).connect(out);
    s.run([n], t, dur + 0.05);
  },
  // the hit at a drop: low boom and a long washy crash
  impact(s, out, t, midi, dur, vel) {
    const c = s.ctx, o = c.createOscillator(), og = c.createGain(), n = s.noise(), hp = c.createBiquadFilter(), g = c.createGain();
    o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(32, t + 0.8);
    og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.5 * vel, t + 0.005); og.gain.setTargetAtTime(0, t + 0.05, 0.35);
    hp.type = 'highpass'; hp.frequency.value = 3500;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.1 * vel, t + 0.004); g.gain.setTargetAtTime(0, t + 0.05, 0.55);
    o.connect(og).connect(out); n.connect(hp).connect(g).connect(out);
    s.run([o], t, 2); s.run([n], t, 2.6);
  },

  // ================================================================ club basses
  // deep sub: sine with a little second harmonic so it reads on small speakers
  sub(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), g2 = c.createGain(), g = c.createGain();
    o.frequency.value = f; o2.type = 'triangle'; o2.frequency.value = f * 2; g2.gain.value = 0.22;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.4 * vel, t + 0.006);
    g.gain.setTargetAtTime(0.32 * vel, t + 0.02, 0.2); g.gain.setTargetAtTime(0, t + dur, 0.03);
    o2.connect(g2).connect(g); o.connect(g).connect(out);
    s.run([o, o2], t, dur + 0.25);
  },
  // squelchy resonant acid line
  acid(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.value = f;
    lp.type = 'lowpass'; lp.Q.value = 11;
    const peak = Math.min(6000, f * (6 + vel * 10));
    lp.frequency.setValueAtTime(peak, t); lp.frequency.setTargetAtTime(f * 1.6, t + 0.005, 0.07);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.3 * vel, t + 0.004); g.gain.setTargetAtTime(0, t + Math.max(0.03, dur), 0.03);
    o.connect(lp).connect(g).connect(out);
    s.run([o], t, dur + 0.2);
  },
  // funky plucked bass for disco lines
  pluckbass(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain();
    o.type = 'square'; o.frequency.value = f; o2.frequency.value = f;
    lp.type = 'lowpass'; lp.Q.value = 3; lp.frequency.setValueAtTime(f * 9, t); lp.frequency.setTargetAtTime(f * 2, t, 0.05);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22 * vel, t + 0.003); g.gain.setTargetAtTime(0.08 * vel, t + 0.01, 0.1); g.gain.setTargetAtTime(0, t + dur, 0.03);
    o.connect(lp); o2.connect(lp); lp.connect(g).connect(out);
    s.run([o, o2], t, dur + 0.2);
  },

  // ================================================================ club keys and pads
  // house organ stab: stacked sine harmonics that snap off quickly
  organ(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, g = c.createGain();
    const oscs = [[1, 0.5], [2, 0.32], [3, 0.16], [4, 0.12], [6, 0.05]].map(([h, a]) => {
      const o = c.createOscillator(), og = c.createGain(); o.frequency.value = f * h; og.gain.value = a; o.connect(og).connect(g); return o;
    });
    const len = Math.min(dur, 0.35);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.17 * vel, t + 0.003); g.gain.setTargetAtTime(0.07 * vel, t + 0.01, 0.08); g.gain.setTargetAtTime(0, t + len, 0.04);
    g.connect(out);
    s.run(oscs, t, len + 0.3);
  },
  // bright piano-house stab: bell-like partials, chorused
  housepiano(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, g = c.createGain(), lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(Math.min(9000, f * 10), t); lp.frequency.setTargetAtTime(Math.min(3500, f * 4), t, 0.15);
    const oscs = [[1, 0.45, 'triangle', -4], [1, 0.45, 'triangle', 5], [2, 0.22, 'sine', 0], [3, 0.1, 'sine', 3], [4.02, 0.07, 'sine', 0]].map(([h, a, type, det]) => {
      const o = c.createOscillator(), og = c.createGain(); o.type = type; o.frequency.value = f * h; o.detune.value = det; og.gain.value = a; o.connect(og).connect(lp); return o;
    });
    s.env(g.gain, t, 0.003, 0.16 * vel, Math.max(dur, 0.25), 0.9, 0.25);
    lp.connect(g).connect(out);
    s.run(oscs, t, Math.max(dur, 0.25) + 0.9);
  },
  // supersaw: short notes are stabs, long notes swell in like a pad
  saws(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, lp = c.createBiquadFilter(), g = c.createGain();
    lp.type = 'lowpass'; lp.Q.value = 0.4;
    const oscs = sawStack(c, f, [-14, -5, 5, 14], lp);
    const stab = dur < 1;
    if (stab) {
      lp.frequency.setValueAtTime(Math.min(8000, f * 8), t); lp.frequency.setTargetAtTime(Math.min(2500, f * 3), t, 0.1);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.065 * vel, t + 0.004); g.gain.setTargetAtTime(0.03 * vel, t + 0.01, 0.12); g.gain.setTargetAtTime(0, t + dur, 0.05);
      s.run(oscs, t, dur + 0.35);
    } else {
      lp.frequency.setValueAtTime(900, t); lp.frequency.linearRampToValueAtTime(2600, t + dur * 0.6);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.04 * vel, t + Math.min(0.5, dur * 0.3));
      g.gain.setValueAtTime(0.04 * vel, t + dur); g.gain.linearRampToValueAtTime(0, t + dur + 0.6);
      s.run(oscs, t, dur + 0.7);
    }
    lp.connect(g).connect(out);
  },

  // ================================================================ club leads
  // plucky detuned saw (melodic house / tropical)
  pluck(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, lp = c.createBiquadFilter(), g = c.createGain();
    lp.type = 'lowpass'; lp.Q.value = 2;
    const oscs = sawStack(c, f, [-8, 8], lp);
    lp.frequency.setValueAtTime(Math.min(9000, f * 12), t); lp.frequency.setTargetAtTime(f * 1.4, t, 0.09);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.15 * vel, t + 0.003); g.gain.setTargetAtTime(0, t + 0.01, 0.22);
    lp.connect(g).connect(out);
    s.run(oscs, t, 1.1);
  },
  // vocal-chop-like lead: a buzzy source through two vowel formants (no samples, no words)
  vox(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const o = c.createOscillator(), o2 = c.createOscillator(), b1 = c.createBiquadFilter(), b2 = c.createBiquadFilter(), g1 = c.createGain(), g2 = c.createGain(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.value = f; o2.type = 'square'; o2.frequency.value = f * 1.003;
    const vowels = [[730, 1090], [570, 840], [400, 1700], [660, 1700]];
    const [fa, fb] = vowels[midi % vowels.length];
    b1.type = b2.type = 'bandpass'; b1.Q.value = 7; b2.Q.value = 9;
    b1.frequency.setValueAtTime(fa * 0.85, t); b1.frequency.linearRampToValueAtTime(fa, t + 0.06);
    b2.frequency.setValueAtTime(fb * 0.9, t); b2.frequency.linearRampToValueAtTime(fb, t + 0.06);
    g1.gain.value = 1; g2.gain.value = 0.6;
    o.frequency.setValueAtTime(f * 0.97, t); o.frequency.linearRampToValueAtTime(f, t + 0.04); // little scoop up into the note
    const len = Math.min(dur, 0.9);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.42 * vel, t + 0.012); g.gain.setTargetAtTime(0.26 * vel, t + 0.03, 0.15); g.gain.setTargetAtTime(0, t + len, 0.04);
    o.connect(b1); o2.connect(b1); o.connect(b2);
    b1.connect(g1).connect(g); b2.connect(g2).connect(g); g.connect(out);
    s.run([o, o2], t, len + 0.25);
  },
  // big supersaw lead (uplifting)
  sawlead(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, lp = c.createBiquadFilter(), g = c.createGain();
    lp.type = 'lowpass'; lp.frequency.value = Math.min(6000, f * 7); lp.Q.value = 0.6;
    const oscs = sawStack(c, f, [-11, 0, 11], lp);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.08 * vel, t + 0.01); g.gain.setValueAtTime(0.08 * vel, t + Math.max(0.02, dur - 0.03)); g.gain.linearRampToValueAtTime(0, t + dur + 0.12);
    lp.connect(g).connect(out);
    s.run(oscs, t, dur + 0.2);
  },
  // glassy FM bell for arps
  bell(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx;
    const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain();
    car.frequency.value = f; mod.frequency.value = f * 3.5;
    mg.gain.setValueAtTime(f * 2.2, t); mg.gain.setTargetAtTime(f * 0.2, t, 0.25);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.002); g.gain.setTargetAtTime(0, t + 0.01, 0.45);
    mod.connect(mg).connect(car.frequency); car.connect(g).connect(out);
    s.run([car, mod], t, 2);
  },
  // hollow square lead with a quick decay (playful, rave-y)
  chip(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, o = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain();
    o.type = 'square'; o.frequency.value = f;
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(Math.min(7000, f * 8), t); lp.frequency.setTargetAtTime(f * 2.5, t, 0.12);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.1 * vel, t + 0.002); g.gain.setTargetAtTime(0.04 * vel, t + 0.01, 0.12); g.gain.setTargetAtTime(0, t + dur, 0.03);
    o.connect(lp).connect(g).connect(out);
    s.run([o], t, dur + 0.2);
  },
  // filtered synth brass (disco/french-house horns)
  brass(s, out, t, midi, dur, vel) {
    const f = mtof(midi), c = s.ctx, lp = c.createBiquadFilter(), g = c.createGain();
    lp.type = 'lowpass'; lp.Q.value = 1.5;
    const oscs = sawStack(c, f, [-6, 6], lp);
    lp.frequency.setValueAtTime(f * 1.5, t); lp.frequency.linearRampToValueAtTime(Math.min(7000, f * 7), t + 0.06); lp.frequency.setTargetAtTime(Math.min(4000, f * 3.5), t + 0.07, 0.15);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09 * vel, t + 0.03); g.gain.setValueAtTime(0.09 * vel, t + Math.max(0.04, dur - 0.03)); g.gain.linearRampToValueAtTime(0, t + dur + 0.1);
    lp.connect(g).connect(out);
    s.run(oscs, t, dur + 0.2);
  },
};

export const VOICE_NAMES = Object.keys(VOICES);

/** Shared synth helpers bound to an AudioContext. */
class Synth {
  constructor(ctx) { this.ctx = ctx; this._noise = null; }
  /** attack to peak, decay toward sustain*peak (time constant decay/3), release after dur. */
  env(param, t, attack, peak, dur, decay, sustain) {
    param.setValueAtTime(0, t);
    param.linearRampToValueAtTime(peak, t + attack);
    param.setTargetAtTime(peak * sustain, t + attack, decay / 3);
    param.setTargetAtTime(0, t + Math.max(attack + 0.01, dur), 0.12);
  }
  run(oscs, t, len) { for (const o of oscs) { o.start(t); o.stop(t + len); } }
  noise() {
    if (!this._noise) {
      const len = this.ctx.sampleRate * 2;
      this._noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this._noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this._noise;
    src.loop = true;
    return src;
  }
}

/** Gentle generated room/plate impulse for the reverb. */
function makeImpulse(ctx, seconds = 2.4) {
  const rate = ctx.sampleRate, len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const x = i / len;
      lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4; // soften the highs
      d[i] = lp * Math.pow(1 - x, 2.6) * (i < rate * 0.01 ? i / (rate * 0.01) : 1);
    }
  }
  return buf;
}

// ====================================================================== player

const LOOKAHEAD = 0.35;   // seconds scheduled ahead
const TICK_MS = 60;
const TRACK_GAP = 1.5;    // seconds of quiet between tracks

/**
 * The radio. Music plays wherever there's a speaker: Game/world calls setProximity(0..1)
 * every frame from the distance to the nearest placed speaker. At 0 the sound fades out
 * but the song keeps its place. Saved in save.data.music = { on, volume, track }.
 */
export class MusicPlayer {
  constructor(game) {
    this.game = game;
    this.tracks = TRACKS;
    this.stationName = STATION_NAME;
    this.listeners = [];
    this.ctx = null;
    this.playing = false;          // transport running (power on and not paused)
    this.paused = false;           // paused for this session (power stays on)
    this.index = Math.min(TRACKS.length - 1, Math.max(0, this.settings.track | 0));
    this.posBeats = 0;
    this.proximity = 1;
    this._comp = new Map();
    this._timer = 0;
    this._quietSince = 0;
    if (typeof window !== 'undefined') {
      const unlock = () => this._unlock();
      window.addEventListener('keydown', unlock);
      window.addEventListener('pointerdown', unlock);
    }
  }

  get settings() {
    const d = this.game?.save?.data;
    if (d && !d.music) d.music = { on: true, volume: 0.7, track: 0 };
    return d?.music || (this._mem ||= { on: true, volume: 0.7, track: 0 });
  }

  get current() { return this.tracks[this.index]; }
  get on() { return !!this.settings.on; }
  get volume() { return this.settings.volume; }
  get isPlaying() { return this.on && !this.paused; }

  /** Seconds into the current track and its length. */
  get position() {
    const c = this.composition(this.index);
    return { seconds: Math.max(0, Math.min(c.seconds, this._nowBeat() * 60 / this.current.bpm)), length: c.seconds };
  }

  composition(i) {
    if (!this._comp.has(i)) this._comp.set(i, composeTrack(this.tracks[i]));
    return this._comp.get(i);
  }

  play() {
    this.paused = false;
    if (!this.on) { this.settings.on = true; this._save(); }
    this._startTransport();
    this._emit({ type: 'state' });
  }

  pause() {
    this.paused = true;
    this._stopTransport();
    this._emit({ type: 'state' });
  }

  toggle() { if (this.isPlaying) this.pause(); else this.play(); }

  /** Radio power (saved). Off = silent until switched back on. */
  setOn(on) {
    this.settings.on = !!on;
    this._save();
    if (on) this.play(); else { this._stopTransport(); this._emit({ type: 'state' }); }
  }

  next() { this.select((this.index + 1) % this.tracks.length); }

  /** Back to the start of this track, or the previous one if we're near the start. */
  prev() {
    if (this.position.seconds > 5) this.select(this.index);
    else this.select((this.index - 1 + this.tracks.length) % this.tracks.length);
  }

  select(i) {
    this.index = ((i % this.tracks.length) + this.tracks.length) % this.tracks.length;
    this.settings.track = this.index;
    this._save();
    this.posBeats = 0;
    if (this.playing) this._restartAt(0, 0.12);
    this._emit({ type: 'track', track: this.current, index: this.index });
  }

  setVolume(v) {
    this.settings.volume = Math.min(1, Math.max(0, Number(v) || 0));
    this._save();
    if (this.volGain) this.volGain.gain.setTargetAtTime(this._volCurve(), this.ctx.currentTime, 0.05);
    this._emit({ type: 'volume', volume: this.settings.volume });
  }

  /** 0..1 from how close the player is to a speaker. Smoothly faded; the song keeps playing. */
  setProximity(v) {
    v = Math.min(1, Math.max(0, Number(v) || 0));
    if (Math.abs(v - this.proximity) < 0.002) return;
    this.proximity = v;
    if (this.proxGain) this.proxGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.35);
  }

  /** Is anything audible right now? */
  get audible() { return this.isPlaying && this.proximity > 0.02 && this.settings.volume > 0; }

  /** Current loudness 0..1 (after volume and proximity), for speaker pulse visuals. */
  level() {
    if (!this.analyser || !this.playing) return 0;
    const buf = this._lvlBuf ||= new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    this._lvl = Math.max(rms * 4.5, (this._lvl || 0) * 0.85);
    return Math.min(1, this._lvl);
  }

  /**
   * Punch of the latest kick drum, 0..1: 1 right on the hit, gone ~0.25 s later.
   * Lets speaker cones and subwoofers thump exactly in time with the beat.
   */
  kick() {
    const k = this._kicks;
    if (!this.ctx || !k?.length || !this.playing) return 0;
    const now = this.ctx.currentTime;
    while (k.length > 1 && k[1] <= now) k.shift();
    if (k[0] > now) return 0;
    return Math.exp(-(now - k[0]) / 0.085);
  }

  /** Low-end energy (about 40 to 140 Hz), 0..1, smoothed: for the subwoofer. */
  bass() {
    if (!this.analyser || !this.playing) return 0;
    const buf = this._fBuf ||= new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(buf);
    const hz = this.ctx.sampleRate / this.analyser.fftSize;
    const a = Math.max(1, Math.floor(40 / hz)), b = Math.max(a + 1, Math.ceil(140 / hz));
    let sum = 0;
    for (let i = a; i < b; i++) sum += buf[i];
    const v = Math.max(0, (sum / (b - a) - 110) / 120);
    this._bass = Math.max(v, (this._bass || 0) * 0.8);
    return Math.min(1, this._bass);
  }

  subscribe(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((f) => f !== fn); };
  }

  // ------------------------------------------------------------------ internals

  _emit(ev) { for (const fn of this.listeners) { try { fn(ev, this); } catch (e) { console.error(e); } } }
  _save() { this.game?.save?.save?.(); }
  _volCurve() { const v = this.settings.volume; return v * v * 0.9; }

  _unlock() {
    if (!this.ctx) {
      const ctx = this.game?.sfx?.ctx || (typeof AudioContext !== 'undefined' ? new AudioContext() : null);
      if (!ctx) return;
      this.attach(ctx);
    } else if (this.ctx.state === 'suspended') this.ctx.resume?.();
  }

  /** Build the audio graph on a context (called on the first user gesture; tests pass a mock). */
  attach(ctx) {
    this.ctx = ctx;
    this.synth = new Synth(ctx);
    const c = ctx;
    this.transport = c.createGain(); this.transport.gain.value = 0;
    this.proxGain = c.createGain(); this.proxGain.gain.value = this.proximity;
    this.volGain = c.createGain(); this.volGain.gain.value = this._volCurve();
    const reverb = c.createConvolver(); reverb.buffer = makeImpulse(c, 1.8);
    const wet = c.createGain(); wet.gain.value = 0.13;
    const warm = c.createBiquadFilter(); warm.type = 'lowpass'; warm.frequency.value = 16000;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.008; comp.release.value = 0.18;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -4; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
    const out = c.createGain(); out.gain.value = 0.85;
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 1024;
    this.transport.connect(this.proxGain).connect(this.volGain);
    this.volGain.connect(warm);
    this.volGain.connect(reverb).connect(wet).connect(warm);
    warm.connect(comp).connect(limiter).connect(out);
    out.connect(this.analyser);
    out.connect(c.destination);
    // club filter for section sweeps, and the sidechain "pump" that ducks the music on each kick
    this.filter = c.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 18000; this.filter.Q.value = 0.9;
    this.filter.connect(this.transport);
    this.pump = c.createGain(); this.pump.connect(this.filter);
    this.pumpBass = c.createGain(); this.pumpBass.connect(this.filter);
    // dotted-8th echo on the lead
    if (c.createDelay) {
      this.delay = c.createDelay(2); this.delay.delayTime.value = 0.75 * this._spb();
      const fb = c.createGain(); fb.gain.value = 0.32;
      const dlp = c.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2800;
      this.delaySend = c.createGain(); this.delaySend.gain.value = 0.28;
      this.delaySend.connect(this.delay).connect(dlp).connect(fb).connect(this.delay);
      dlp.connect(this.pump);
    }
    // a bus per part, panned a little for space
    this.buses = {};
    for (const [part, pan] of Object.entries(PART_PAN)) {
      const g = c.createGain();
      g.gain.value = PART_GAIN[part] ?? 1;
      const dest = part === 'fx' ? this.transport : PUMPED.includes(part) ? this.pump : part === 'bass' ? this.pumpBass : this.filter;
      if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = pan; g.connect(p).connect(dest); }
      else g.connect(dest);
      this.buses[part] = g;
    }
    if (this.delaySend) this.buses.lead.connect(this.delaySend);
    if (this.on && !this.paused) this._startTransport();
  }

  _spb() { return 60 / this.current.bpm; }

  _nowBeat() {
    if (!this.ctx || !this.playing) return this.posBeats;
    return (this.ctx.currentTime - this._t0) / this._spb();
  }

  _startTransport() {
    if (!this.ctx || this.playing) return;
    this.ctx.resume?.();
    this._restartAt(this.posBeats, 0.08);
    this.playing = true;
    const now = this.ctx.currentTime;
    this.transport.gain.cancelScheduledValues(now);
    this.transport.gain.setValueAtTime(this.transport.gain.value, now);
    this.transport.gain.linearRampToValueAtTime(1, now + 0.25);
    clearInterval(this._timer);
    this._timer = setInterval(() => this._tick(), TICK_MS);
  }

  _stopTransport() {
    if (!this.ctx || !this.playing) return;
    this.posBeats = this._nowBeat();
    this.playing = false;
    clearInterval(this._timer);
    const now = this.ctx.currentTime;
    this.transport.gain.cancelScheduledValues(now);
    this.transport.gain.setValueAtTime(this.transport.gain.value, now);
    this.transport.gain.linearRampToValueAtTime(0, now + 0.2);
  }

  /** Re-anchor the clock so `beat` happens `delay` seconds from now, and find the next event. */
  _restartAt(beat, delay) {
    this._t0 = this.ctx.currentTime + delay - beat * this._spb();
    const comp = this.composition(this.index);
    const ev = comp.events;
    let i = 0;
    while (i < ev.length && ev[i].t < beat) i++;
    this._ptr = i;
    // club filter: jump to where the sweep would be at this beat, then carry on from the next one
    const sw = comp.sweeps || [];
    let k = 0;
    while (k < sw.length && sw[k].t + sw[k].dur <= beat) k++;
    this._swp = k;
    if (this.filter) {
      const now = this.ctx.currentTime, f = this.filter.frequency;
      f.cancelScheduledValues?.(now);
      let hz = 18000;
      if (k > 0) hz = sw[k - 1].to;
      if (sw[k] && sw[k].t < beat) {
        const u = (beat - sw[k].t) / sw[k].dur, s0 = sw[k];
        hz = s0.from * Math.pow(s0.to / s0.from, u);
        f.setValueAtTime(hz, now);
        f.exponentialRampToValueAtTime(s0.to, this._t0 + (s0.t + s0.dur) * this._spb());
        this._swp = k + 1;
      } else f.setValueAtTime(hz, now);
    }
    if (this.delay) this.delay.delayTime.setValueAtTime(0.75 * this._spb(), this.ctx.currentTime);
  }

  /** Schedule everything due in the next LOOKAHEAD seconds. Also called directly by tests. */
  _tick() {
    if (!this.playing || !this.ctx) return;
    const comp = this.composition(this.index);
    const spb = this._spb(), now = this.ctx.currentTime;
    const horizon = (now + LOOKAHEAD - this._t0) / spb;
    // skip making sound when nobody can hear it (after the fade has finished)
    if (this.proximity > 0.001 || this.settings.volume <= 0) this._quietSince = 0;
    else if (!this._quietSince) this._quietSince = now;
    const silent = this.settings.volume <= 0 || (this._quietSince && now - this._quietSince > 2);
    const ev = comp.events;
    const sw = comp.sweeps || [];
    while (this.filter && this._swp < sw.length && sw[this._swp].t < horizon) {
      const w = sw[this._swp++], at = Math.max(now, this._t0 + w.t * spb);
      this.filter.frequency.setValueAtTime(w.from, at);
      this.filter.frequency.exponentialRampToValueAtTime(w.to, at + Math.max(0.01, w.dur * spb));
    }
    const pumpDepth = this.current.pump ?? 0;
    while (this._ptr < ev.length && ev[this._ptr].t < horizon) {
      const e = ev[this._ptr++];
      const at = this._t0 + e.t * spb;
      if (silent || at < now - 0.05) continue;
      const voice = VOICES[e.voice];
      const mix = this.current.mix[e.part] ?? this.current.mix[DRUM_PART(e.part)] ?? 0.5;
      const when = Math.max(at, now);
      if (voice) voice(this.synth, this.buses[e.part] || this.transport, when, e.midi, e.dur * spb, e.vel * mix);
      if (e.part === 'kick') { (this._kicks ||= []).push(when); if (this._kicks.length > 32) this._kicks.shift(); }
      if (e.part === 'kick' && pumpDepth > 0 && this.pump) { // sidechain: duck, then breathe back in before the next beat
        for (const [g, d] of [[this.pump, pumpDepth], [this.pumpBass, pumpDepth * 0.55]]) {
          g.gain.setValueAtTime(1 - d, when);
          g.gain.setTargetAtTime(1, when + 0.015, spb * 0.17);
        }
      }
    }
    if ((now - this._t0) / spb > comp.totalBeats && this._ptr >= ev.length) {
      // song over: rotate to the next one after a short breath
      this.index = (this.index + 1) % this.tracks.length;
      this.settings.track = this.index;
      this._save();
      this._restartAt(0, TRACK_GAP);
      this._emit({ type: 'track', track: this.current, index: this.index, auto: true });
    }
  }
}

const DRUM_PART = (part) => (DRUMS.includes(part) ? 'drums' : part);
