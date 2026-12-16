/**
 * Island Radio: original club tracks, written as data and synthesised live by audio/Music.js.
 * Nothing here is sampled or copied: every chord loop, groove, bassline and hook is our own,
 * and the melodies are grown from the motifs by seeded rules, so a track sounds the same
 * every time it plays.
 *
 * Track fields
 *  key          root pitch class (0 = C ... 11 = B)
 *  scale        'major' | 'minor' | 'dorian' | 'mixolydian' | 'lydian' | 'majorPent' | 'minorPent'
 *  bpm, beatsPerBar, swing (0.5 = straight), humanize (timing looseness, 1 = loose, 0.2 = tight)
 *  instruments  voice per part. Club voices:
 *                 keys/pad: organ | housepiano | saws | pluck      bass: sub | acid | pluckbass
 *                 lead: vox | sawlead | pluck | bell | chip | brass
 *  kit          drum piece -> voice: { kick: 'ckick', hat: 'chat', snare: 'csnare' } (clap/ohat/perc are club already)
 *  fill         drum piece used for the little fill at the end of a section
 *  pump         sidechain depth 0..1: pads, keys and leads duck on every kick
 *  mix          level per part (0..1); a drum piece can have its own level (e.g. kick)
 *  progressions name -> chords, one per bar. "9:m7" = root 9 semitones above the key, minor seventh.
 *               "*2" holds a chord for two bars. Qualities: maj7 m7 7 9 maj9 m9 6 69 add9 sus2 sus4 m6 m maj m11 madd9
 *  keys         { style: 'comp' | 'arp' | 'pad', pattern: [[beat, beats], ...] per bar }
 *  bass         [[beat, tone, beats], ...] per bar. tone: r 3 5 7 o(octave) app(approach to next root)
 *  drums        per piece a string of 16th-note steps ('.' rest, 1-9 velocity), one bar long
 *               pieces: kick snare clap hat ohat shaker rim perc
 *  melody       { motifs: [[[beat, beats, step], ...], ...], phraseBars, restBars, register: [lo, hi] }
 *  sections     [{ name, bars, prog, layers, energy, kit?, build?, drop?, filter?: [fromHz, toHz] }]
 *               layers from: keys lead bass strum pad drums. kit = which drum pieces play.
 *               build: snare roll + riser over its last bars, the kick drops out at the very end.
 *               drop: an impact hit on its first beat. filter: low-pass sweep across the section.
 */
export const STATION_NAME = 'Island Club FM';

const KIT = { kick: 'ckick', hat: 'chat', snare: 'csnare' };

export const TRACKS = [
  {
    id: 'neon_tide', title: 'Neon Tide', mood: 'Deep house · warm organ, late-night groove',
    key: 9, scale: 'dorian', bpm: 122, beatsPerBar: 4, swing: 0.54, humanize: 0.25, seed: 4401,
    instruments: { keys: 'organ', lead: 'vox', bass: 'sub', strum: 'pluck', pad: 'saws' },
    kit: KIT, fill: 'clap', pump: 0.55,
    mix: { keys: 0.55, lead: 0.55, bass: 0.8, strum: 0.3, pad: 0.4, drums: 0.75, kick: 0.95 },
    progressions: {
      A: ['0:m9', '5:9', '10:maj7', '7:m7'],
      B: ['3:maj7', '5:9', '0:m9', '0:m11'],
    },
    keys: { style: 'comp', pattern: [[0.5, 0.25], [1.75, 0.25], [2.5, 0.25], [3.5, 0.5]] },
    bass: [[0, 'r', 0.25], [0.5, 'r', 0.4], [1.5, 'o', 0.25], [1.75, 'r', 0.25], [2.5, 'r', 0.4], [3.25, '5', 0.25], [3.5, 'app', 0.4]],
    strum: [[0.75, 'd'], [2.75, 'd']],
    drums: {
      kick:  '8...8...8...8...',
      clap:  '....7.......7...',
      hat:   '3.5.3.5.3.5.3.5.',
      ohat:  '..6...6...6...6.',
      perc:  '.......4..3....4',
      shaker: '',
    },
    melody: {
      phraseBars: 2, restBars: 2, register: [64, 81],
      motifs: [
        [[0, 0.5, 0], [0.75, 0.25, 0], [1, 0.5, 2], [1.75, 0.75, 1], [3, 1, 0]],
        [[0.5, 0.5, 4], [1, 0.25, 3], [1.25, 0.25, 2], [1.5, 1, 0], [3.5, 0.5, -1], [4, 1.5, 0]],
        [[0, 0.75, 2], [0.75, 0.75, 2], [1.5, 0.5, 4], [2, 1, 2], [3.5, 1, 0]],
      ],
    },
    sections: [
      { name: 'intro', bars: 8, prog: 'A', layers: ['drums', 'keys'], kit: ['kick', 'hat', 'perc'], filter: [400, 6000], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'strum'], energy: 0.95 },
      { name: 'break', bars: 8, prog: 'B', layers: ['pad', 'keys', 'lead'], energy: 0.8 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'keys', 'drums', 'lead'], kit: ['kick', 'hat'], build: true, filter: [700, 14000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'lead', 'pad', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'bass', 'keys'], filter: [14000, 700], energy: 0.85 },
    ],
  },

  {
    id: 'harbour_lights', title: 'Harbour Lights', mood: 'Piano house · hands-up sunshine',
    key: 5, scale: 'major', bpm: 124, beatsPerBar: 4, swing: 0.5, humanize: 0.2, seed: 5512,
    instruments: { keys: 'housepiano', lead: 'sawlead', bass: 'sub', strum: 'saws', pad: 'saws' },
    kit: KIT, fill: 'snare', pump: 0.6,
    mix: { keys: 0.7, lead: 0.5, bass: 0.78, strum: 0.35, pad: 0.38, drums: 0.75, kick: 0.95 },
    progressions: {
      A: ['0:add9', '9:m7', '5:maj7', '7:sus4'],
      B: ['5:maj7', '7:6', '4:m7', '9:m7'],
    },
    keys: { style: 'comp', pattern: [[0, 0.4], [0.75, 0.25], [1.5, 0.4], [2.25, 0.25], [3, 0.4], [3.5, 0.4]] },
    bass: [[0.5, 'r', 0.35], [1, 'o', 0.2], [1.5, 'r', 0.35], [2.5, 'r', 0.35], [3, 'o', 0.2], [3.5, '5', 0.35]],
    strum: [[0.5, 'd'], [1.5, 'd'], [2.5, 'd'], [3.5, 'd']],
    drums: {
      kick:  '9...9...9...9...',
      clap:  '....8.......8...',
      hat:   '..5...5...5...5.',
      ohat:  '..6...6...6...6.',
      shaker: '3333333333333333',
    },
    melody: {
      phraseBars: 2, restBars: 1, register: [65, 84],
      motifs: [
        [[0, 0.5, 0], [0.5, 0.5, 2], [1, 0.5, 4], [1.5, 1, 5], [3, 0.5, 4], [3.5, 0.5, 2], [4, 2, 0]],
        [[0, 1, 4], [1, 0.5, 5], [1.5, 0.5, 4], [2, 1, 2], [3, 0.5, 1], [3.5, 2, 0]],
        [[0.5, 0.25, 0], [0.75, 0.25, 2], [1, 0.75, 4], [2, 0.5, 4], [2.5, 0.5, 5], [3, 1.5, 7]],
      ],
    },
    sections: [
      { name: 'intro', bars: 8, prog: 'A', layers: ['drums', 'keys'], kit: ['kick', 'hat', 'shaker'], filter: [500, 9000], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass'], energy: 0.95 },
      { name: 'break', bars: 8, prog: 'B', layers: ['keys', 'pad', 'lead'], energy: 0.8 },
      { name: 'build', bars: 8, prog: 'B', layers: ['keys', 'pad', 'drums', 'lead'], kit: ['kick', 'clap'], build: true, filter: [900, 16000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'lead', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'keys', 'bass'], filter: [16000, 800], energy: 0.85 },
    ],
  },

  {
    id: 'sunset_pier', title: 'Sunset Pier', mood: 'Tropical house · plucks and palm trees',
    key: 2, scale: 'major', bpm: 112, beatsPerBar: 4, swing: 0.55, humanize: 0.35, seed: 6623,
    instruments: { keys: 'saws', lead: 'pluck', bass: 'sub', strum: 'organ', pad: 'saws' },
    kit: KIT, fill: 'perc', pump: 0.65,
    mix: { keys: 0.42, lead: 0.62, bass: 0.78, strum: 0.3, pad: 0.4, drums: 0.7, kick: 0.9 },
    progressions: {
      A: ['0:maj7', '4:m7', '9:m7', '7:6'],
      B: ['7:maj7', '9:m7', '4:m7', '5:maj'],
    },
    keys: { style: 'comp', pattern: [[0.5, 0.3], [1.5, 0.3], [2.5, 0.3], [3.25, 0.3]] },
    bass: [[0, 'r', 0.75], [1, '5', 0.4], [1.5, 'r', 0.4], [2.5, 'r', 0.5], [3, '3', 0.4], [3.5, 'app', 0.4]],
    strum: [[0.75, 'd'], [2.75, 'u']],
    drums: {
      kick:  '8.......8.......',
      clap:  '....7.......7...',
      hat:   '..4...4...4...4.',
      perc:  '...5..4....5..4.',
      shaker: '2.3.2.3.2.3.2.3.',
      rim:   '..........5.....',
    },
    melody: {
      phraseBars: 2, restBars: 2, register: [67, 86],
      motifs: [
        [[0, 0.5, 0], [0.75, 0.25, 2], [1, 0.5, 4], [1.75, 0.5, 2], [2.5, 0.5, 4], [3, 0.5, 5], [3.5, 1, 4]],
        [[0.5, 0.5, 7], [1, 0.25, 5], [1.25, 0.25, 4], [1.5, 0.5, 2], [2, 0.5, 4], [2.75, 1, 0]],
        [[0, 0.25, 4], [0.25, 0.25, 4], [0.75, 0.5, 5], [1.5, 0.5, 4], [2, 0.75, 2], [3, 1, 0]],
      ],
    },
    sections: [
      { name: 'intro', bars: 8, prog: 'A', layers: ['drums', 'keys', 'pad'], kit: ['shaker', 'perc', 'rim'], filter: [600, 8000], energy: 0.8 },
      { name: 'verse', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'pad'], energy: 0.9 },
      { name: 'break', bars: 8, prog: 'B', layers: ['pad', 'lead'], energy: 0.8 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'drums', 'lead', 'keys'], kit: ['kick', 'shaker'], build: true, filter: [800, 15000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'lead', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'pad', 'lead'], kit: ['shaker', 'perc', 'rim', 'hat'], filter: [12000, 900], energy: 0.8 },
    ],
  },

  {
    id: 'lighthouse_rave', title: 'Lighthouse Rave', mood: 'Acid house · squelchy and hypnotic',
    key: 4, scale: 'minor', bpm: 128, beatsPerBar: 4, swing: 0.5, humanize: 0.15, seed: 7734,
    instruments: { keys: 'saws', lead: 'chip', bass: 'acid', strum: 'organ', pad: 'saws' },
    kit: KIT, fill: 'snare', pump: 0.5,
    mix: { keys: 0.34, lead: 0.5, bass: 0.85, strum: 0.3, pad: 0.36, drums: 0.8, kick: 1 },
    progressions: {
      A: ['0:m7*2', '8:maj7', '10:6'],
      B: ['5:m7', '8:maj7', '0:m7', '10:sus4'],
    },
    keys: { style: 'comp', pattern: [[0, 0.25], [0.75, 0.25], [2.5, 0.25]] },
    bass: [[0, 'r', 0.2], [0.25, 'o', 0.2], [0.5, 'r', 0.2], [0.75, 'r', 0.2], [1, '5', 0.2], [1.5, 'o', 0.2], [1.75, 'r', 0.2],
      [2, 'r', 0.2], [2.25, '7', 0.2], [2.5, 'o', 0.2], [3, 'r', 0.2], [3.25, '3', 0.2], [3.5, 'o', 0.2], [3.75, 'app', 0.2]],
    strum: [[1.5, 'd'], [3.5, 'd']],
    drums: {
      kick:  '9...9...9...9...',
      clap:  '....8.......8...',
      hat:   '5353535353535353',
      ohat:  '..7...7...7...7.',
      rim:   '...4.....4....4.',
    },
    melody: {
      phraseBars: 2, restBars: 2, register: [64, 83],
      motifs: [
        [[0, 0.25, 0], [0.5, 0.25, 0], [0.75, 0.25, 3], [1.5, 0.25, 0], [2, 0.5, 2], [3, 0.5, 0]],
        [[0, 0.5, 4], [0.75, 0.25, 3], [1.5, 0.5, 2], [2.5, 0.25, 0], [3, 1, -1]],
        [[0.5, 0.25, 7], [0.75, 0.25, 4], [1, 0.25, 3], [1.5, 0.5, 0], [2.5, 0.5, 2], [3.5, 0.5, 0]],
      ],
    },
    sections: [
      { name: 'intro', bars: 8, prog: 'A', layers: ['drums', 'bass'], kit: ['kick', 'hat', 'rim'], filter: [300, 4000], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'bass', 'keys'], energy: 0.95 },
      { name: 'break', bars: 8, prog: 'B', layers: ['pad', 'lead', 'bass'], energy: 0.75 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'drums', 'bass', 'lead'], kit: ['kick', 'hat'], build: true, filter: [500, 16000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'bass', 'keys', 'lead', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'bass'], filter: [16000, 500], energy: 0.85 },
    ],
  },

  {
    id: 'afterglow_disco', title: 'Afterglow Disco', mood: 'Filter disco · funky bass and horns',
    key: 0, scale: 'dorian', bpm: 118, beatsPerBar: 4, swing: 0.53, humanize: 0.3, seed: 8845,
    instruments: { keys: 'organ', lead: 'brass', bass: 'pluckbass', strum: 'housepiano', pad: 'saws' },
    kit: KIT, fill: 'clap', pump: 0.6,
    mix: { keys: 0.5, lead: 0.55, bass: 0.72, strum: 0.4, pad: 0.36, drums: 0.72, kick: 0.92 },
    progressions: {
      A: ['0:m9', '5:9', '3:maj7', '10:add9'],
      B: ['8:maj7', '10:6', '0:m9', '7:m7'],
    },
    keys: { style: 'comp', pattern: [[0.5, 0.25], [1, 0.25], [1.5, 0.25], [2.5, 0.25], [3, 0.25], [3.5, 0.25]] },
    bass: [[0, 'r', 0.25], [0.5, 'o', 0.25], [1, 'r', 0.25], [1.5, 'o', 0.25], [2, 'r', 0.25], [2.5, 'o', 0.25], [3, '5', 0.25], [3.5, 'app', 0.25]],
    strum: [[0.75, 'd'], [2.25, 'd'], [3.75, 'd']],
    drums: {
      kick:  '8...8...8...8...',
      clap:  '....8.......8...',
      hat:   '4.4.4.4.4.4.4.4.',
      ohat:  '..6...6...6...6.',
      shaker: '.3.3.3.3.3.3.3.3',
      perc:  '..........4.4...',
    },
    melody: {
      phraseBars: 2, restBars: 2, register: [62, 79],
      motifs: [
        [[0, 0.25, 0], [0.25, 0.75, 2], [1.5, 0.25, 0], [1.75, 0.75, 2], [3, 1, 4]],
        [[0.5, 0.5, 4], [1, 0.5, 4], [1.5, 0.5, 2], [2, 1.5, 0]],
        [[0, 0.75, 2], [1, 0.25, 4], [1.25, 0.25, 5], [1.5, 1, 4], [3, 0.5, 2], [3.5, 1.5, 0]],
      ],
    },
    sections: [
      { name: 'intro', bars: 8, prog: 'A', layers: ['drums', 'keys', 'bass'], filter: [350, 2500], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'strum'], filter: [2500, 16000], energy: 0.95 },
      { name: 'break', bars: 8, prog: 'B', layers: ['pad', 'keys', 'lead'], energy: 0.8 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'drums', 'keys', 'lead'], kit: ['kick', 'shaker'], build: true, filter: [600, 16000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'lead', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'keys', 'bass'], filter: [16000, 400], energy: 0.85 },
    ],
  },

  {
    id: 'starlight_afterparty', title: 'Starlight Afterparty', mood: 'Melodic house · shimmering arps',
    key: 1, scale: 'minor', bpm: 126, beatsPerBar: 4, swing: 0.5, humanize: 0.2, seed: 9956,
    instruments: { keys: 'pluck', lead: 'bell', bass: 'sub', strum: 'saws', pad: 'saws' },
    kit: KIT, fill: 'snare', pump: 0.62,
    mix: { keys: 0.5, lead: 0.55, bass: 0.8, strum: 0.3, pad: 0.42, drums: 0.75, kick: 0.95 },
    progressions: {
      A: ['0:m7', '8:maj7', '3:add9', '10:6'],
      B: ['8:maj7', '10:6', '5:m7', '7:sus4'],
    },
    keys: { style: 'arp', pattern: [[0, 0.5], [0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 0.5], [2.5, 0.5], [3, 0.5], [3.5, 0.5]] },
    bass: [[0, 'r', 0.4], [0.5, 'r', 0.25], [1.5, 'r', 0.4], [2.5, 'r', 0.4], [3, 'o', 0.25], [3.5, 'r', 0.4]],
    strum: [[0, 'd'], [2.5, 'd']],
    drums: {
      kick:  '9...9...9...9...',
      clap:  '....7.......7...',
      hat:   '..5...5...5...5.',
      ohat:  '..5...5...5...5.',
      shaker: '3.2.3.2.3.2.3.2.',
      perc:  '.....3.....3..4.',
    },
    melody: {
      phraseBars: 4, restBars: 0, register: [68, 88],
      motifs: [
        [[0, 1, 0], [1, 0.5, 2], [1.5, 1.5, 4], [4, 1, 3], [5, 0.5, 2], [5.5, 2, 0], [8, 1.5, 4], [9.5, 0.5, 5], [10, 2, 4], [12, 3, 2]],
        [[0, 0.5, 7], [0.5, 1, 4], [2, 1, 5], [3, 1, 4], [4, 2, 2], [8, 0.5, 4], [8.5, 1, 2], [10, 2, 0], [12, 3, -1]],
      ],
    },
    sections: [
      { name: 'intro', bars: 8, prog: 'A', layers: ['drums', 'keys'], kit: ['kick', 'shaker', 'perc'], filter: [450, 7000], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'pad'], energy: 0.95 },
      { name: 'break', bars: 8, prog: 'B', layers: ['pad', 'keys', 'lead'], energy: 0.8 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'keys', 'drums', 'lead'], kit: ['kick', 'hat'], build: true, filter: [700, 16000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'lead', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'keys', 'pad'], filter: [16000, 600], energy: 0.85 },
    ],
  },
  // ------------------------------------------------------------------ trance
  {
    id: 'tidal_ascent', title: 'Tidal Ascent', mood: 'Uplifting trance · rolling bass, soaring supersaws',
    key: 9, scale: 'minor', bpm: 138, beatsPerBar: 4, swing: 0.5, humanize: 0.12, seed: 13801,
    instruments: { keys: 'pluck', lead: 'sawlead', bass: 'sub', strum: 'saws', pad: 'saws' },
    kit: KIT, fill: 'snare', pump: 0.7,
    mix: { keys: 0.5, lead: 0.6, bass: 0.82, strum: 0.36, pad: 0.45, drums: 0.72, kick: 0.95 },
    progressions: {
      A: ['0:m', '8:maj', '3:maj', '10:maj'],
      B: ['5:m', '3:maj', '8:maj', '10:sus4'],
    },
    // 16th-note arp: the classic trance gate
    keys: { style: 'arp', pattern: Array.from({ length: 16 }, (_, i) => [i * 0.25, 0.22]) },
    // rolling off-beat bass: three 16ths after every kick
    bass: [0, 1, 2, 3].flatMap((b) => [[b + 0.25, 'r', 0.2], [b + 0.5, 'r', 0.2], [b + 0.75, 'r', 0.2]]),
    strum: [[0, 'd'], [2, 'd']],
    drums: {
      kick:  '9...9...9...9...',
      clap:  '....8.......8...',
      hat:   '..6...6...6...6.',
      ohat:  '..5...5...5...5.',
      shaker: '3232323232323232',
      perc:  '...............4',
    },
    melody: {
      phraseBars: 4, restBars: 0, register: [69, 91],
      motifs: [
        [[0, 0.75, 0], [0.75, 0.75, 2], [1.5, 0.5, 4], [2, 2, 7], [4, 0.75, 5], [4.75, 0.75, 4], [5.5, 0.5, 2], [6, 2, 4],
         [8, 0.75, 0], [8.75, 0.75, 2], [9.5, 0.5, 4], [10, 2, 9], [12, 1, 7], [13, 1, 5], [14, 2, 4]],
        [[0, 1.5, 7], [1.5, 0.5, 9], [2, 2, 7], [4, 1.5, 5], [5.5, 0.5, 4], [6, 2, 2], [8, 1.5, 4], [9.5, 0.5, 5], [10, 2, 4], [12, 4, 0]],
      ],
    },
    sections: [
      { name: 'intro', bars: 16, prog: 'A', layers: ['drums', 'bass'], kit: ['kick', 'hat', 'shaker'], filter: [350, 5000], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'bass', 'keys'], energy: 0.95 },
      { name: 'break', bars: 16, prog: 'B', layers: ['pad', 'keys', 'lead'], energy: 0.75 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'keys', 'lead', 'drums'], kit: ['kick', 'snare'], build: true, filter: [600, 17000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'bass', 'keys', 'lead', 'pad', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'bass', 'keys'], filter: [16000, 500], energy: 0.85 },
    ],
  },

  {
    id: 'aurora_bay', title: 'Aurora over the Bay', mood: 'Melodic trance · shimmering bells, wide pads',
    key: 6, scale: 'minor', bpm: 136, beatsPerBar: 4, swing: 0.5, humanize: 0.12, seed: 13602,
    instruments: { keys: 'pluck', lead: 'bell', bass: 'pluckbass', strum: 'saws', pad: 'saws' },
    kit: KIT, fill: 'clap', pump: 0.66,
    mix: { keys: 0.46, lead: 0.58, bass: 0.8, strum: 0.34, pad: 0.48, drums: 0.72, kick: 0.95 },
    progressions: {
      A: ['0:madd9', '10:maj', '8:maj7', '7:sus4'],
      B: ['8:maj7', '10:6', '3:m7', '5:sus4'],
    },
    keys: { style: 'arp', pattern: [0, 1, 2, 3].flatMap((b) => [[b, 0.2], [b + 0.25, 0.2], [b + 0.75, 0.2]]) },
    bass: [0, 1, 2, 3].flatMap((b) => [[b + 0.5, 'r', 0.22], [b + 0.75, b % 2 ? 'o' : 'r', 0.2]]),
    strum: [[0, 'd'], [2.5, 'd']],
    drums: {
      kick:  '9...9...9...9...',
      clap:  '....7.......7...',
      hat:   '..5...5...5...5.',
      ohat:  '..6...6...6...6.',
      shaker: '2.3.2.3.2.3.2.3.',
      perc:  '.......4.......3',
    },
    melody: {
      phraseBars: 4, restBars: 0, register: [70, 92],
      motifs: [
        [[0, 0.5, 4], [0.5, 0.5, 2], [1, 1, 0], [2, 0.5, 2], [2.5, 1.5, 4], [4, 0.5, 5], [4.5, 0.5, 4], [5, 1, 2], [6, 2, 4],
         [8, 0.5, 7], [8.5, 0.5, 5], [9, 1, 4], [10, 2, 2], [12, 4, 0]],
        [[0, 2, 0], [2, 1, 2], [3, 1, 4], [4, 2, 5], [6, 2, 4], [8, 1, 2], [9, 1, 4], [10, 2, 7], [12, 4, 4]],
      ],
    },
    sections: [
      { name: 'intro', bars: 16, prog: 'A', layers: ['drums', 'keys'], kit: ['kick', 'shaker', 'perc'], filter: [400, 6000], energy: 0.85 },
      { name: 'groove', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'pad'], energy: 0.95 },
      { name: 'break', bars: 16, prog: 'B', layers: ['pad', 'lead'], energy: 0.7 },
      { name: 'build', bars: 8, prog: 'B', layers: ['pad', 'keys', 'lead', 'drums'], kit: ['kick', 'clap'], build: true, filter: [600, 17000], energy: 0.9 },
      { name: 'drop', bars: 16, prog: 'A', layers: ['drums', 'keys', 'bass', 'lead', 'pad', 'strum'], drop: true, energy: 1 },
      { name: 'outro', bars: 8, prog: 'A', layers: ['drums', 'keys', 'bass'], filter: [16000, 500], energy: 0.85 },
    ],
  },
];
