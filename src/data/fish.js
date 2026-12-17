/**
 * Fish species. Pure data, so new fish (and later bait/rod modifiers,
 * sea-only species, etc.) are added here without touching gameplay code.
 *  weight: base chance of being the one that bites (in shallow water)
 *  size:   [min, max] in cm
 *
 * look: how the fish is drawn; see fishModel.js for every option.
 * habitat: shown in the catalog as a hint for where to find it.
 * zones: where it swims, from 'shallows' | 'sea' | 'cove' | 'reef' | 'pine' (see data/unlocks.js).
 * minRodLevel: the equipped rod must be at least this level or the fish never bites.
 * weightK (optional): body bulk for the weight formula; defaults by look.shape.
 *
 * Rarity also sets the bite window: rarer fish give you less time to react.
 * deepBonus: how much more likely the fish gets as casts land in deeper water.
 * fight: strength = pull during a run (reeling adds 0.55; over 1 the drag slips),
 *        stamina = seconds of running before it tires, jumpy = leaps per second while running,
 *        shakeRate/shakeAmp = head shakes per second while running / size of the tension spike.
 *        A species may give its own `fight: { ... }` with any of these keys; they replace its rarity's
 *        numbers (e.g. a pike that shakes its head more, a burbot that never jumps).
 */
export const RARITY = {
  common:   { label: 'Common',   color: '#8fb8c9', window: 1.6,  deepBonus: 0,
              fight: { strength: 0.36, stamina: 3,   jumpy: 0.08, shakeRate: 0.5, shakeAmp: 0.12 } },
  uncommon: { label: 'Uncommon', color: '#7fcf8a', window: 1.25, deepBonus: 1.5,
              fight: { strength: 0.50, stamina: 5.5, jumpy: 0.3,  shakeRate: 0.9, shakeAmp: 0.2 } },
  rare:     { label: 'Rare',     color: '#e6b84f', window: 0.95, deepBonus: 3,
              fight: { strength: 0.70, stamina: 8,   jumpy: 0.45, shakeRate: 1.3, shakeAmp: 0.28 } },
  legendary: { label: 'Legendary', color: '#f39cff', window: 0.8, deepBonus: 4,
              fight: { strength: 0.85, stamina: 11,  jumpy: 0.6,  shakeRate: 1.6, shakeAmp: 0.34 } },
};

/** Compact helpers for the newer species below. */
const L = (back, side, belly, pattern, fins, extra = {}) =>
  ({ colors: { back, side, belly }, pattern, fins, eye: '#e3c46a', iridescence: 0.4, ...extra });
const sp = (id, name, rarity, weight, size, zones, minRodLevel, color, habitat, blurb, look, more = {}) =>
  ({ id, name, rarity, weight, size, zones, minRodLevel, color, habitat, blurb, look, ...more });

export const FISH = [
  // ---------------------------------------------------------- shallows & open sea
  { id: 'minnow', name: 'Silver Minnow', rarity: 'common',   weight: 50, size: [6, 11],
    zones: ['shallows'], minRodLevel: 1,
    color: '#c9d6df', habitat: 'Shallows and sheltered coves', blurb: 'Flickers like a dropped coin.',
    look: { shape: 'slim', colors: { back: '#55707f', side: '#c9d6df', belly: '#f7f9fa' },
      pattern: { type: 'band', color: '#eef6ff' },
      fins: { color: '#c3d1da', tail: 'forked', dorsal: 'small' }, eye: '#e6dcb8', iridescence: 0.8 } },
  { id: 'perch',  name: 'Sunny Perch',   rarity: 'common',   weight: 30, size: [14, 28],
    zones: ['shallows', 'cove'], minRodLevel: 1,
    color: '#e0a23c', habitat: 'Shallows and sheltered coves', blurb: 'Warm-coloured and easily pleased.',
    look: { shape: 'deep', colors: { back: '#4f5a22', side: '#e3a63e', belly: '#fff0c4' },
      pattern: { type: 'bars', color: '#2f3312', count: 6 },
      fins: { color: '#ec6a2a', tail: 'square', dorsal: 'spiky' }, eye: '#f2c23c', iridescence: 0.15 } },
  { id: 'bass',   name: 'Striped Bass',  rarity: 'uncommon', weight: 15, size: [30, 60],
    zones: ['shallows', 'sea'], minRodLevel: 1,
    color: '#5d8aa8', habitat: 'Open water, near shore and out at sea', blurb: 'Strong, steady, and a little proud.',
    look: { shape: 'torpedo', colors: { back: '#2b4760', side: '#a9c2d4', belly: '#f4f6f4' },
      pattern: { type: 'stripes', color: '#1b2a3a', count: 4 },
      fins: { color: '#7f98ae', tail: 'forked', dorsal: 'spiky' }, eye: '#d9b25c', iridescence: 0.35 } },
  { id: 'moonfin', name: 'Moonfin',      rarity: 'rare',     weight: 5,  size: [40, 80],
    zones: ['sea'], minRodLevel: 3,
    color: '#b9a7f0', habitat: 'Deep open sea', blurb: 'Said to only surface for patient anglers.',
    look: { shape: 'tall', colors: { back: '#4d3f8f', side: '#b9a7f0', belly: '#f2eeff' },
      pattern: { type: 'glow', color: '#f0eaff' },
      fins: { color: '#cbbcff', tail: 'lunate', dorsal: 'sail' }, eye: '#9fe8ff', iridescence: 1.0, glow: true } },

  // ---------------------------------------------------------- Sunset Cove
  { id: 'cove_trout', name: 'Speckled Cove Trout', rarity: 'common', weight: 40, size: [20, 42],
    zones: ['cove'], minRodLevel: 1,
    color: '#b9a77a', habitat: 'Sunset Cove', blurb: 'Freckled with gold and in no hurry at all.',
    look: { shape: 'slim', colors: { back: '#3f5236', side: '#c2b384', belly: '#f6e9d2' },
      pattern: { type: 'spots', color: '#2b2a18', count: 7 },
      fins: { color: '#c98f63', tail: 'square', dorsal: 'small' }, eye: '#e3c26a', iridescence: 0.5 } },
  { id: 'sunset_snapper', name: 'Sunset Snapper', rarity: 'uncommon', weight: 18, size: [25, 55],
    zones: ['cove'], minRodLevel: 2,
    color: '#f07a45', habitat: 'Sunset Cove', blurb: 'Wears the evening sky all day long.',
    look: { shape: 'deep', colors: { back: '#b8322a', side: '#f27b46', belly: '#ffd7a3' },
      pattern: { type: 'stripes', color: '#ffc46e', count: 3 },
      fins: { color: '#f0573a', tail: 'forked', dorsal: 'spiky' }, eye: '#ff3d2e', iridescence: 0.3 } },
  { id: 'dusk_eel', name: 'Dusk Ribbon Eel', rarity: 'rare', weight: 6, size: [50, 110],
    zones: ['cove'], minRodLevel: 4,
    color: '#6a4f8f', habitat: 'Sunset Cove, among the rocks', blurb: 'A ribbon of twilight that slips out at dusk.',
    look: { shape: 'eel', colors: { back: '#271f3d', side: '#6b4f92', belly: '#ecc9a0' },
      pattern: { type: 'mottled', color: '#dba64c' },
      fins: { color: '#9273bd', tail: 'round', dorsal: 'long' }, eye: '#ffe08a', iridescence: 0.6 } },

  // ---------------------------------------------------------- Coral Reef (the most colourful place)
  { id: 'clownfish', name: 'Ember Clownfish', rarity: 'common', weight: 40, size: [7, 14],
    zones: ['reef'], minRodLevel: 3,
    color: '#ff7a2a', habitat: 'Coral Reef', blurb: 'Small, bright, and very sure of itself.',
    look: { shape: 'deep', colors: { back: '#e2501a', side: '#ff7d2c', belly: '#ffb26e' },
      pattern: { type: 'bars', color: '#ffffff', count: 3 },
      fins: { color: '#ff8a34', tail: 'round', dorsal: 'long' }, eye: '#c4702e', iridescence: 0.2 } },
  { id: 'azure_tang', name: 'Azure Tang', rarity: 'common', weight: 30, size: [12, 26],
    zones: ['reef'], minRodLevel: 3,
    color: '#2f7ff0', habitat: 'Coral Reef', blurb: 'A splash of deep blue with a lemon-yellow wave.',
    look: { shape: 'tall', colors: { back: '#1a39b0', side: '#2f80f2', belly: '#86c8ff' },
      pattern: { type: 'stripes', color: '#0b1848', count: 2 },
      fins: { color: '#ffd43a', tail: 'lunate', dorsal: 'long' }, eye: '#16162a', iridescence: 0.5 } },
  { id: 'parrotfish', name: 'Rainbow Parrotfish', rarity: 'uncommon', weight: 16, size: [30, 70],
    zones: ['reef'], minRodLevel: 4,
    color: '#4fd6b0', habitat: 'Coral Reef', blurb: 'Nibbles coral all day and turns it into sand.',
    look: { shape: 'torpedo', colors: { back: '#16907e', side: '#4fd8b2', belly: '#f8a8cb' },
      pattern: { type: 'mottled', color: '#ff7dbd' },
      fins: { color: '#7b5cff', tail: 'lunate', dorsal: 'long' }, eye: '#ffd23a', iridescence: 0.9 } },
  { id: 'lionfish', name: 'Crimson Lionfish', rarity: 'rare', weight: 6, size: [20, 38],
    zones: ['reef'], minRodLevel: 6,
    color: '#e8644a', habitat: 'Coral Reef, deep ledges', blurb: 'Drifts like a paper lantern. Admire, do not touch.',
    look: { shape: 'deep', colors: { back: '#7e1b1b', side: '#f3d6c2', belly: '#fff5ec' },
      pattern: { type: 'bars', color: '#b3241c', count: 9 },
      fins: { color: '#e8634a', tail: 'round', dorsal: 'sail', opacity: 0.7 }, eye: '#ff4a2a', iridescence: 0.25,
      spines: { count: 18, length: 0.09, color: '#f6e0d0' } } },
  // ---------------------------------------------------------- more shallows
  sp('sand_goby', 'Sandy Goby', 'common', 34, [5, 10], ['shallows'], 1, '#cbb68a', 'Sandy shallows',
    'Sits on the sand and pretends to be a pebble.',
    { shape: 'slim', ...L('#8a7652', '#cbb68a', '#f4ead2', { type: 'speckles', color: '#5a4630', count: 5 },
      { color: '#d8c49a', tail: 'round', dorsal: 'small', opacity: 0.7 }), eyeSize: 1.3 }),
  sp('pumpkinseed', 'Pumpkinseed Sunfish', 'common', 30, [8, 20], ['shallows'], 1, '#e8a14a', 'Weedy shallows',
    'Freckled orange and blue, like a tiny sunset.',
    { shape: 'deep', ...L('#5d6a3a', '#e3a24c', '#ffd27a', [{ type: 'speckles', color: '#3a7fc0', count: 4 }, { type: 'ocellus', color: '#1a1a1a', ring: '#ff5a2a', at: 0.8 }],
      { color: '#d99a4a', tail: 'square', dorsal: 'spiky' }) }),
  sp('stickleback', 'Three-spined Stickleback', 'common', 22, [4, 8], ['shallows'], 1, '#9fb07a', 'Reedy shallows',
    'Tiny, brave and wearing a red waistcoat.',
    { shape: 'slim', ...L('#4f6038', '#9fb07a', '#ff7a5a', { type: 'bars', color: '#3c4a28', count: 5 },
      { color: '#b8c49a', tail: 'square', dorsal: 'spiky', opacity: 0.7 }) }),
  sp('grey_mullet', 'Grey Mullet', 'common', 26, [25, 55], ['shallows'], 2, '#9aa8b0', 'Harbour shallows',
    'Grazes the mud and gleams like pewter.',
    { shape: 'torpedo', ...L('#4a5a66', '#a9b6bf', '#eef2f4', { type: 'stripes', color: '#56646e', count: 5 },
      { color: '#8a9aa4', tail: 'forked', dorsal: 'small' }, { iridescence: 0.6 }) }),
  sp('whisker_catfish', 'Whiskered Catfish', 'uncommon', 12, [30, 80], ['shallows'], 2, '#6b6250', 'Muddy shallows',
    'Feels its way along the bottom with long, kind whiskers.',
    { shape: 'long', ...L('#3a3428', '#6b6250', '#e8dcc0', { type: 'mottled', color: '#2a251c' },
      { color: '#5a5242', tail: 'round', dorsal: 'small' }, { iridescence: 0.1 }),
      barbels: { count: 6, length: 0.28, color: '#4a4236' } }, { weightK: 0.8 }),
  sp('silver_eel', 'Silver Eel', 'uncommon', 10, [40, 90], ['shallows'], 2, '#8a9a8a', 'Shallows at dusk',
    'Has travelled further than you ever will, and never brags.',
    { shape: 'eel', ...L('#2e3a30', '#8a9a8a', '#e6eee6', { type: 'none' },
      { color: '#6a7a6a', tail: 'round', dorsal: 'long' }, { iridescence: 0.8 }) }),
  sp('flounder', 'Speckled Flounder', 'uncommon', 12, [20, 45], ['shallows'], 2, '#a08a6a', 'Sandy shallows',
    'Lies flat, looks up, and waits for the world to pass.',
    { shape: 'flat', ...L('#6a5840', '#a08a6a', '#f6f0e6', [{ type: 'mottled', color: '#4a3c2a' }, { type: 'speckles', color: '#f0a050', count: 2 }],
      { color: '#9a8466', tail: 'round', dorsal: 'long' }) }, { weightK: 1.3 }),
  sp('bronze_carp', 'Bronze Carp', 'uncommon', 10, [35, 80], ['shallows'], 3, '#b8873a', 'Warm, weedy shallows',
    'Big golden scales and an air of great patience.',
    { shape: 'deep', ...L('#5a4220', '#c08a3a', '#f0d6a0', { type: 'none' },
      { color: '#a8743a', tail: 'forked', dorsal: 'long' }, { iridescence: 0.5 }),
      barbels: { count: 4, length: 0.08, color: '#c8a06a' } }, { weightK: 1.5 }),
  sp('garfish', 'Green Garfish', 'uncommon', 9, [40, 80], ['shallows', 'sea'], 3, '#5fae8a', 'Near shore and open sea',
    'A silver arrow with a beak full of tiny teeth.',
    { shape: 'needle', ...L('#1f6a5a', '#8ac0b0', '#f2f8f4', { type: 'band', color: '#c8f0e0' },
      { color: '#4a8a7a', tail: 'forked', dorsal: 'small' }, { iridescence: 0.9 }), snout: { type: 'needle', color: '#2a7a64' } }, { weightK: 0.3 }),
  sp('ruby_gurnard', 'Ruby Gurnard', 'uncommon', 8, [20, 45], ['shallows'], 4, '#d8503a', 'Sandy shallows, further out',
    'Walks on its fins and grumbles softly when caught.',
    { shape: 'torpedo', ...L('#8a2a20', '#e05a40', '#ffd8c8', { type: 'speckles', color: '#ffb08a', count: 3 },
      { color: '#3aa0c8', tail: 'square', dorsal: 'spiky' }), eyeSize: 1.2 }),
  sp('reed_pike', 'Reed Pike', 'rare', 5, [50, 110], ['shallows'], 5, '#6a8a3a', 'Reedbeds in the shallows',
    'A green shadow among the reeds, all patience and teeth.',
    { shape: 'long', ...L('#2e4a1e', '#7a9a4a', '#f0f0d0', { type: 'spots', color: '#e8e8a0', count: 9 },
      { color: '#8a7a3a', tail: 'forked', dorsal: 'small' }), snout: { type: 'bill', length: 0.08, color: '#3e5a26' } }, { weightK: 0.75 }),
  sp('old_whiskerbeard', 'Old Whiskerbeard', 'legendary', 0.6, [150, 280], ['shallows'], 7, '#8a7a6a', 'The deepest shallows, rarely',
    'An ancient armoured fish. Some say it remembers the island being born.',
    { shape: 'shark', ...L('#4a4036', '#8a7a6a', '#e8e0d0', [{ type: 'saddles', color: '#f0e6d0', count: 5 }, { type: 'speckles', color: '#2a241e', count: 3 }],
      { color: '#6a5c4e', tail: 'lunate', dorsal: 'small' }, { iridescence: 0.2 }),
      barbels: { count: 4, length: 0.06, color: '#d8c8b0' }, snout: { type: 'bill', length: 0.1, color: '#5a5046' } }, { weightK: 0.55, value: 1.5 }),

  // ---------------------------------------------------------- more open sea
  sp('mackerel', 'Tiger Mackerel', 'common', 40, [20, 45], ['sea'], 1, '#3a8aa0', 'Open sea',
    'Arrives in glittering crowds, always in a hurry.',
    { shape: 'torpedo', ...L('#1a5a70', '#9ad0d8', '#f6fafa', { type: 'reticulated', color: '#0c2a36', count: 6 },
      { color: '#5a8a9a', tail: 'forked', dorsal: 'spiky' }, { iridescence: 0.9 }) }),
  sp('sardine', 'Silver Sardine', 'common', 45, [10, 22], ['sea'], 1, '#b8c8d8', 'Open sea',
    'One of thousands, and quietly proud of it.',
    { shape: 'slim', ...L('#2a5a8a', '#c8d6e2', '#fafcff', [{ type: 'band', color: '#e8f4ff' }, { type: 'spots', color: '#1a3050', count: 1 }],
      { color: '#a8b8c8', tail: 'forked', dorsal: 'small' }, { iridescence: 1 }) }),
  sp('gilt_bream', 'Gilt Bream', 'common', 30, [20, 50], ['sea'], 1, '#c8c8b8', 'Open sea, near the dock',
    'Wears a little gold bar across its brow.',
    { shape: 'deep', ...L('#4a5a6a', '#c8ccc8', '#f8f8f0', [{ type: 'stripes', color: '#7a8a9a', count: 6 }, { type: 'patch', color: '#ffd04a', v: [0.86, 0.9], width: 0.12 }],
      { color: '#8a9aa8', tail: 'forked', dorsal: 'spiky' }, { iridescence: 0.7 }) }),
  sp('freckled_cod', 'Freckled Cod', 'common', 24, [35, 90], ['sea'], 2, '#a8946a', 'Cool open sea',
    'Thoughtful, freckled and fond of a chin whisker.',
    { shape: 'torpedo', ...L('#6a5a3a', '#b8a67a', '#f6f0e0', { type: 'speckles', color: '#4a3c24', count: 5 },
      { color: '#a08a60', tail: 'square', dorsal: 'long' }), barbels: { count: 1, length: 0.07, color: '#c8b48a' } }),
  sp('amberjack', 'Amberjack', 'uncommon', 14, [50, 120], ['sea'], 3, '#b8a060', 'Open sea',
    'A golden stripe and a stubborn streak to match.',
    { shape: 'torpedo', ...L('#4a5a6a', '#c0c4b8', '#f4f2ea', { type: 'neon', color: '#e8c04a', width: 12 },
      { color: '#d8b04a', tail: 'forked', dorsal: 'small' }, { iridescence: 0.6 }) }, { value: 0.6 }),
  sp('flyingfish', 'Glider Flyingfish', 'uncommon', 13, [20, 40], ['sea'], 3, '#4a8ad8', 'Open sea, skimming the waves',
    'Spreads its fins and sails over the waves just for fun.',
    { shape: 'slim', ...L('#1a3a8a', '#7ab0e8', '#f4f8ff', { type: 'band', color: '#c8e4ff' },
      { color: '#8ac0ff', tail: 'forked', dorsal: 'small', opacity: 0.6 }, { iridescence: 1 }) }),
  sp('barracuda', 'Great Barracuda', 'uncommon', 10, [60, 150], ['sea'], 4, '#8aa0a8', 'Open sea',
    'Looks fierce. Is mostly just curious.',
    { shape: 'long', ...L('#3a4a52', '#a8b8be', '#f2f6f6', [{ type: 'bars', color: '#2a363c', count: 18 }, { type: 'spots', color: '#1a2226', count: 2 }],
      { color: '#6a7a82', tail: 'forked', dorsal: 'small' }), snout: { type: 'bill', length: 0.06, color: '#4a5a62' } }, { weightK: 0.55 }),
  sp('dorado', 'Sunburst Dorado', 'uncommon', 9, [60, 140], ['sea'], 4, '#5ac04a', 'Open sea, under floating weed',
    'Green, gold and blue all at once, like a summer flag.',
    { shape: 'long', ...L('#1a8a5a', '#a8d84a', '#ffe86a', { type: 'spots', color: '#2a6ad8', count: 6 },
      { color: '#3a9ad8', tail: 'forked', dorsal: 'long' }, { iridescence: 0.9 }) }, { weightK: 0.7 }),
  sp('blue_shark', 'Blue Shark', 'uncommon', 7, [150, 300], ['sea'], 5, '#3a6ad0', 'Far out at sea',
    'Long, graceful and a deep, ink-blue.',
    { shape: 'shark', ...L('#1a3a9a', '#4a7ad8', '#f4f8ff', { type: 'none' },
      { color: '#2a4ab0', tail: 'forked', dorsal: 'sail' }, { iridescence: 0.1 }) }, { weightK: 0.5, value: 0.35 }),
  sp('halibut', 'Pacific Halibut', 'rare', 5, [60, 180], ['sea'], 5, '#7a6a52', 'Sandy sea floor',
    'A great flat fish, wise in the way of the seabed.',
    { shape: 'flat', ...L('#4a3e2e', '#7a6a52', '#f8f6f0', { type: 'mottled', color: '#2e261c' },
      { color: '#6a5a44', tail: 'lunate', dorsal: 'long' }) }, { weightK: 1.1, value: 0.4 }),
  sp('bluefin_tuna', 'Bluefin Tuna', 'rare', 5, [100, 250], ['sea'], 6, '#2a4a8a', 'Far out at sea',
    'A torpedo of muscle that never, ever stops swimming.',
    { shape: 'torpedo', ...L('#0e1e4a', '#8aa0c0', '#f4f6fa', { type: 'band', color: '#a8c0e0' },
      { color: '#e8c83a', tail: 'lunate', dorsal: 'spiky' }, { iridescence: 0.9 }) }, { weightK: 1.6, value: 0.25 }),
  sp('ocean_sunfish', 'Ocean Sunfish', 'rare', 4, [120, 250], ['sea'], 6, '#b8bcc0', 'Sunbathing at the surface',
    'Looks like a fish that forgot to grow a back half. Very content.',
    { shape: 'disc', ...L('#6a7278', '#bcc2c6', '#eef0f2', { type: 'speckles', color: '#f8f8f8', count: 3 },
      { color: '#8a9298', tail: 'round', dorsal: 'sail' }, { iridescence: 0.1 }) }, { weightK: 1.2, value: 0.2 }),
  sp('hammerhead', 'Hammerhead Shark', 'rare', 4, [200, 400], ['sea'], 7, '#7a8a8a', 'Far out at sea',
    'Its wide head sees the whole sea at once.',
    { shape: 'shark', ...L('#4a5656', '#8a9a9a', '#f0f2f0', { type: 'none' },
      { color: '#5a6a6a', tail: 'forked', dorsal: 'sail' }, { iridescence: 0.1 }) }, { weightK: 0.55, value: 0.12 }),
  sp('sailfish', 'Sailfish', 'rare', 3, [180, 320], ['sea'], 7, '#3a5ab0', 'Open sea',
    'Raises a blue sail and races the wind.',
    { shape: 'long', ...L('#1a2a6a', '#5a7ac0', '#f2f4fa', { type: 'bars', color: '#8ac0ff', count: 14 },
      { color: '#2a4ac8', tail: 'lunate', dorsal: 'sail' }, { iridescence: 0.8 }), snout: { type: 'bill', length: 0.3, color: '#1a2a5a' } }, { weightK: 0.25, value: 0.25 }),
  sp('swordfish', 'Broadbill Swordfish', 'rare', 3, [200, 400], ['sea'], 8, '#5a5a7a', 'Deep open sea',
    'Its long flat sword cuts the water like a whisper.',
    { shape: 'torpedo', ...L('#2a2a3e', '#6a6a8a', '#e8e6ee', { type: 'none' },
      { color: '#4a4a6a', tail: 'lunate', dorsal: 'sail' }, { iridescence: 0.5 }), snout: { type: 'bill', length: 0.35, color: '#2a2a3a' } }, { weightK: 0.5, value: 0.12 }),
  sp('lantern_angler', 'Lantern Anglerfish', 'rare', 3, [20, 60], ['sea'], 7, '#4a3a3a', 'The darkest deep water',
    'Carries its own little lamp, and is very proud of it.',
    { shape: 'round', ...L('#1e1616', '#4a3a3a', '#6a5a58', { type: 'speckles', color: '#8a7a70', count: 3 },
      { color: '#3a2e2e', tail: 'round', dorsal: 'small' }, { eye: '#d8f0ff', iridescence: 0.1 }), lure: { color: '#b8fff0' } }, { weightK: 2 }),
  sp('starlance_marlin', 'Starlance Marlin', 'legendary', 0.7, [250, 450], ['sea'], 8, '#2a4ad8', 'Deep open sea, by boat only',
    'Sailors tell of a marlin whose spear catches starlight. Here it is.',
    { shape: 'torpedo', ...L('#0a1a6a', '#3a6ae0', '#f0f4ff', { type: 'bars', color: '#9ad8ff', count: 12 },
      { color: '#1a3ab8', tail: 'lunate', dorsal: 'sail' }, { iridescence: 1, glow: true }), snout: { type: 'bill', length: 0.32, color: '#0a1a4a' } },
    { weightK: 0.6, value: 0.15, boatOnly: true }),
  sp('starback_whaleshark', 'Starback Whale Shark', 'legendary', 0.5, [400, 900], ['sea'], 8, '#3a5a7a', 'Deep open sea, by boat only',
    'A gentle giant covered in stars, drifting along with its mouth open.',
    { shape: 'shark', ...L('#1e3248', '#3a5a7a', '#eef2f4', [{ type: 'spots', color: '#f0f6ff', count: 10 }, { type: 'saddles', color: '#e8f0f8', count: 8 }],
      { color: '#2a4258', tail: 'lunate', dorsal: 'small' }, { iridescence: 0.1 }) }, { weightK: 0.4, value: 0.02, boatOnly: true }),

  // ---------------------------------------------------------- more Sunset Cove
  sp('rock_blenny', 'Rockpool Blenny', 'common', 34, [6, 14], ['cove'], 1, '#a8885a', 'Sunset Cove, in rock pools',
    'Peeks out of cracks with a frilly little eyebrow.',
    { shape: 'slim', ...L('#5a4228', '#a8885a', '#f0e0c0', { type: 'mottled', color: '#3a2a18' },
      { color: '#b89a6a', tail: 'round', dorsal: 'long' }), eyeSize: 1.3 }),
  sp('rosy_goatfish', 'Rosy Goatfish', 'common', 28, [15, 35], ['cove'], 1, '#e8806a', 'Sunset Cove, sandy patches',
    'Tickles the sand with its chin whiskers, looking for snacks.',
    { shape: 'slim', ...L('#c04a3a', '#f0907a', '#fff0e8', { type: 'neon', color: '#ffd86a', width: 8 },
      { color: '#f0a080', tail: 'forked', dorsal: 'small' }), barbels: { count: 2, length: 0.1, color: '#ffe0c0' } }),
  sp('ballan_wrasse', 'Ballan Wrasse', 'common', 24, [20, 50], ['cove'], 2, '#5a9a6a', 'Sunset Cove, kelp beds',
    'Big lips, gentle manners and a coat of green lace.',
    { shape: 'torpedo', ...L('#2a5a3a', '#6aaa7a', '#f0e8c0', { type: 'reticulated', color: '#e8d08a', count: 5 },
      { color: '#4a8a5a', tail: 'round', dorsal: 'long' }) }),
  sp('thornback_ray', 'Thornback Ray', 'uncommon', 12, [40, 85], ['cove'], 3, '#a89068', 'Sunset Cove, sandy floor',
    'Glides like a kite under the water.',
    { shape: 'flat', ...L('#6a5a3e', '#a89068', '#faf6ee', [{ type: 'spots', color: '#f0e0b8', count: 4 }, { type: 'speckles', color: '#3a2e20', count: 3 }],
      { color: '#8a7656', tail: 'round', dorsal: 'none' }) }, { weightK: 0.9 }),
  sp('kelp_seahorse', 'Kelp Seahorse', 'uncommon', 10, [10, 22], ['cove'], 3, '#e8b04a', 'Sunset Cove, holding on to kelp',
    'Swims upright, very slowly, and holds hands with the weed.',
    { shape: 'needle', ...L('#a86a2a', '#e8b04a', '#ffe8b0', { type: 'rings', color: '#8a5020', count: 18 },
      { color: '#f0c070', tail: 'round', dorsal: 'small', opacity: 0.6 }), snout: { type: 'needle', length: 0.12, color: '#c08a3a' } }, { weightK: 0.4 }),
  sp('dusky_grouper', 'Dusky Grouper', 'uncommon', 10, [40, 100], ['cove'], 4, '#6a5a4a', 'Sunset Cove, deep crevices',
    'Big-mouthed, slow and wise. Likes a quiet cave.',
    { shape: 'deep', ...L('#3a2e24', '#6a5a4a', '#d8c8b0', [{ type: 'mottled', color: '#e8d8b8' }, { type: 'saddles', color: '#2a2018', count: 4 }],
      { color: '#5a4a3a', tail: 'round', dorsal: 'spiky' }) }, { weightK: 1.3, value: 0.6 }),
  sp('coin_dory', 'Coin Dory', 'uncommon', 9, [25, 55], ['cove'], 4, '#c8b88a', 'Sunset Cove, still water',
    'Carries a dark thumbprint on each side, a lucky coin.',
    { shape: 'disc', ...L('#7a6a4a', '#c8b88a', '#f0e8d0', { type: 'ocellus', color: '#2a2018', ring: '#f0e0b0', at: 0.55 },
      { color: '#a8986a', tail: 'round', dorsal: 'spiky' }) }, { weightK: 1.4 }),
  sp('glimmer_lanternfish', 'Glimmer Lanternfish', 'uncommon', 8, [6, 14], ['cove'], 5, '#3a4a7a', 'Sunset Cove, after dark',
    'Dotted with tiny lights, like a pocketful of stars.',
    { shape: 'slim', ...L('#141a3a', '#3a4a7a', '#8aa0c8', { type: 'glow', color: '#8af0ff' },
      { color: '#4a5a8a', tail: 'forked', dorsal: 'small', opacity: 0.6 }, { eye: '#a8f0ff', iridescence: 1, glow: true }), eyeSize: 1.4 }),
  sp('starlit_hatchetfish', 'Starlit Hatchetfish', 'rare', 5, [5, 12], ['cove'], 6, '#c8d0e8', 'Sunset Cove, on moonlit nights',
    'A sliver of silver with a lantern belly.',
    { shape: 'tall', ...L('#4a5a8a', '#d0d8f0', '#f8fbff', { type: 'glow', color: '#c8f8ff' },
      { color: '#b8c8e8', tail: 'forked', dorsal: 'small', opacity: 0.5 }, { eye: '#d8f8ff', iridescence: 1, glow: true }), eyeSize: 1.5 }),
  sp('moonveil_ray', 'Moonveil Ray', 'legendary', 0.8, [120, 260], ['cove'], 8, '#d8e0ff', 'Sunset Cove, under a full moon',
    'Pale as moonlight and soft as a sigh. Few have ever seen it.',
    { shape: 'flat', ...L('#8a90c8', '#d8e0ff', '#ffffff', [{ type: 'glow', color: '#f0f4ff' }, { type: 'speckles', color: '#ffffff', count: 3 }],
      { color: '#c8d0ff', tail: 'round', dorsal: 'none', opacity: 0.5 }, { eye: '#c8f0ff', iridescence: 1, glow: true }) }, { weightK: 0.7, value: 1.2 }),

  // ---------------------------------------------------------- more Coral Reef
  sp('sapphire_damsel', 'Sapphire Damselfish', 'common', 32, [5, 10], ['reef'], 3, '#2a6aff', 'Coral Reef',
    'An electric-blue spark that guards its patch of coral.',
    { shape: 'deep', ...L('#0a2ac8', '#2a7aff', '#8ad8ff', { type: 'neon', color: '#a8f0ff', width: 5 },
      { color: '#3a8aff', tail: 'forked', dorsal: 'long' }, { eye: '#1a1a2a', iridescence: 1 }) }),
  sp('rosy_anthias', 'Rosy Anthias', 'common', 30, [7, 13], ['reef'], 3, '#ff7aa0', 'Coral Reef',
    'Pink and orange, always dancing above the coral.',
    { shape: 'slim', ...L('#e04a7a', '#ff8aa8', '#ffd0a0', { type: 'neon', color: '#ffd04a', width: 4 },
      { color: '#ff6a9a', tail: 'lunate', dorsal: 'long' }, { iridescence: 0.8 }) }),
  sp('lemon_butterflyfish', 'Lemon Butterflyfish', 'common', 26, [10, 20], ['reef'], 3, '#ffd83a', 'Coral Reef',
    'Wears a false eye on its tail to fool anyone following.',
    { shape: 'tall', ...L('#e8b81a', '#ffe04a', '#fff4b0', [{ type: 'bars', color: '#3a2a1a', count: 2 }, { type: 'ocellus', color: '#1a1a1a', ring: '#ffffff', at: 0.25 }],
      { color: '#ffd02a', tail: 'square', dorsal: 'long' }), snout: { type: 'needle', length: 0.06, color: '#e8b81a' } }),
  sp('neon_cardinal', 'Neon Cardinalfish', 'common', 22, [5, 10], ['reef'], 4, '#ff5a4a', 'Coral Reef, among branching coral',
    'A tiny red fish with a glowing blue racing stripe.',
    { shape: 'slim', ...L('#c82a2a', '#ff5a4a', '#ffb0a0', { type: 'neon', color: '#4ae8ff', width: 9 },
      { color: '#ff7a6a', tail: 'forked', dorsal: 'small', opacity: 0.7 }), eyeSize: 1.4 }),
  sp('spotted_puffer', 'Spotted Pufferfish', 'uncommon', 13, [15, 35], ['reef'], 4, '#e8d8a8', 'Coral Reef',
    'Puffs up into a spiky ball when surprised, then sheepishly deflates.',
    { shape: 'round', ...L('#7a6a48', '#e8d8a8', '#ffffff', { type: 'spots', color: '#2a2418', count: 8 },
      { color: '#d8c898', tail: 'round', dorsal: 'small' }), spines: { count: 46, length: 0.05, color: '#f0e8d0' }, eyeSize: 1.3 }, { weightK: 2.2 }),
  sp('yellow_boxfish', 'Yellow Boxfish', 'uncommon', 11, [10, 30], ['reef'], 4, '#ffd82a', 'Coral Reef',
    'A little yellow box with polka dots and a busy tail.',
    { shape: { depth: 0.36, width: 0.3, girthAt: 0.5, nose: 0.3, ped: 0.12 }, ...L('#e8b80a', '#ffd82a', '#fff0a0', { type: 'spots', color: '#1a1a3a', count: 6 },
      { color: '#ffe05a', tail: 'round', dorsal: 'small' }) }, { weightK: 1.6 }),
  sp('pennant_bannerfish', 'Pennant Bannerfish', 'uncommon', 10, [12, 25], ['reef'], 5, '#f0f0e8', 'Coral Reef',
    'Trails a long white streamer like a festival flag.',
    { shape: 'tall', ...L('#2a2a2a', '#f4f4ec', '#ffffff', { type: 'bars', color: '#1a1a1a', count: 2 },
      { color: '#ffe04a', tail: 'square', dorsal: 'sail' }), snout: { type: 'needle', length: 0.05, color: '#2a2a2a' } }),
  sp('leopard_moray', 'Leopard Moray', 'uncommon', 8, [60, 150], ['reef'], 5, '#e8d070', 'Coral Reef, in the cracks',
    'Lives in a coral cave and opens its mouth to breathe, not to argue.',
    { shape: 'eel', ...L('#8a6a2a', '#e8d070', '#fff0b8', { type: 'rosettes', color: '#2a1a0a', count: 8 },
      { color: '#d8b850', tail: 'round', dorsal: 'long' }, { iridescence: 0.2 }) }),
  sp('blacktip_reefshark', 'Blacktip Reef Shark', 'uncommon', 7, [100, 180], ['reef'], 5, '#9aa8a0', 'Coral Reef, along the drop-off',
    'Shy and sleek, with fins dipped in ink.',
    { shape: 'shark', ...L('#6a7870', '#a8b4ac', '#f6f8f4', { type: 'none' },
      { color: '#2a2a2a', tail: 'forked', dorsal: 'sail' }, { iridescence: 0.1 }) }, { weightK: 0.6, value: 0.35 }),
  sp('mandarin_dragonet', 'Mandarin Dragonet', 'rare', 5, [5, 8], ['reef'], 5, '#3a8aff', 'Coral Reef, at dusk',
    'Painted in swirls of orange and blue, as if by a very happy child.',
    { shape: 'slim', ...L('#1a4ad8', '#2a8aff', '#5ad8a8', { type: 'reticulated', color: '#ff8a2a', count: 9 },
      { color: '#ff7a3a', tail: 'round', dorsal: 'sail' }, { iridescence: 0.8 }), eyeSize: 1.3 }),
  sp('regal_angelfish', 'Regal Angelfish', 'rare', 5, [15, 35], ['reef'], 6, '#ffb03a', 'Coral Reef',
    'Striped in gold and royal blue. It knows it is beautiful.',
    { shape: 'tall', ...L('#1a3ab0', '#ffb03a', '#ffd86a', { type: 'bars', color: '#2a4ad8', count: 8 },
      { color: '#ffc84a', tail: 'round', dorsal: 'long' }, { iridescence: 0.6 }) }),
  sp('polka_triggerfish', 'Polka Triggerfish', 'rare', 4, [25, 50], ['reef'], 7, '#2a2a3a', 'Coral Reef, outer slopes',
    'White polka dots below, a yellow saddle above. Very dapper.',
    { shape: 'deep', ...L('#1a1a24', '#2a2a3a', '#2a2a3a', [{ type: 'spots', color: '#ffffff', count: 6 }, { type: 'patch', color: '#ffd03a', v: [0.4, 0.75], width: 0.12 }],
      { color: '#2a2a3a', tail: 'square', dorsal: 'small' }, { eye: '#ffd03a' }) }),
  sp('humphead_wrasse', 'Humphead Wrasse', 'rare', 3, [80, 200], ['reef'], 7, '#3aa89a', 'Coral Reef, the deep edge',
    'A gentle giant with a big forehead and painted cheeks.',
    { shape: 'deep', ...L('#1a6a6a', '#3aa89a', '#8ad8c8', { type: 'reticulated', color: '#0e4a4a', count: 8 },
      { color: '#2a8a8a', tail: 'round', dorsal: 'long' }, { iridescence: 0.5 }) }, { weightK: 1.1, value: 0.3 }),
  sp('eagle_ray', 'Spotted Eagle Ray', 'rare', 3, [100, 250], ['reef'], 8, '#2a3a5a', 'Coral Reef, open sand',
    'Flies over the sand in a coat of white stars.',
    { shape: 'flat', ...L('#141e34', '#2a3a5a', '#ffffff', { type: 'spots', color: '#ffffff', count: 9 },
      { color: '#1e2a44', tail: 'round', dorsal: 'none' }) }, { weightK: 0.5, value: 0.3 }),
  sp('gilded_reef_spirit', 'Gilded Reef Spirit', 'legendary', 0.6, [60, 110], ['reef'], 8, '#ffcf4a', 'Coral Reef, where the light falls',
    'A golden koi-like spirit said to bless the reef with every flick of its tail.',
    { shape: 'torpedo', ...L('#e8a01a', '#ffd84a', '#fff4d0', { type: 'blobs', color: '#ff4a2a', count: 5 },
      { color: '#ffe8a0', tail: 'round', dorsal: 'long', opacity: 0.55 }, { eye: '#2a1a0a', iridescence: 1, glow: true }),
      barbels: { count: 2, length: 0.08, color: '#ffe8a0' } }, { value: 2 }),

  // ---------------------------------------------------------- Pine Isle lake (cool, bottle-green water round the second island)
  sp('ringed_perch', 'Ringed Lake Perch', 'common', 40, [12, 32], ['pine'], 1, '#b8a648', 'Pine Isle lake, round the jetty posts',
    'Wears dark rings like a woolly jumper and bites at almost anything.',
    { shape: 'deep', ...L('#3e4a26', '#b6a84e', '#f2ecc8', { type: 'bars', color: '#26301a', count: 6 },
      { color: '#d8743a', tail: 'square', dorsal: 'spiky' }, { eye: '#e8b040', iridescence: 0.15 }) },
    { fight: { shakeRate: 0.8 } }),
  sp('lake_whitefish', 'Silver Whitefish', 'common', 34, [25, 55], ['pine'], 1, '#c8d0cc', 'Pine Isle lake, open water',
    'A quiet silver fish with a small, polite mouth.',
    { shape: 'slim', ...L('#5a6a66', '#c8d0cc', '#f6f8f6', { type: 'band', color: '#e6eeea' },
      { color: '#aab6b2', tail: 'forked', dorsal: 'small' }, { eye: '#d8d4b8', iridescence: 0.7 }), eyeSize: 1.15 }),
  sp('pebble_dace', 'Pebble Dace', 'common', 26, [6, 15], ['pine'], 1, '#a8a888', 'Pine Isle lake, over the pebble beach',
    'Darts about in little crowds over the stones.',
    { shape: 'slim', ...L('#4a5240', '#a8a888', '#eeeee0', [{ type: 'band', color: '#d8dcc8' }, { type: 'speckles', color: '#3a4030', count: 3 }],
      { color: '#c09868', tail: 'forked', dorsal: 'small', opacity: 0.75 }, { iridescence: 0.6 }) }),
  sp('lake_trout', 'Grey Lake Trout', 'uncommon', 14, [35, 80], ['pine'], 2, '#7a8a7a', 'Pine Isle lake, cold deep water',
    'Grey-green and freckled with pale stars, it likes the cold bottom best.',
    { shape: 'torpedo', ...L('#34403a', '#7c8c7e', '#eeeee4', { type: 'spots', color: '#e6ead6', count: 10 },
      { color: '#6a7466', tail: 'forked', dorsal: 'small' }, { eye: '#d8c27a', iridescence: 0.35 }) },
    { weightK: 1.0, fight: { stamina: 7, jumpy: 0.12 } }),
  sp('lake_burbot', 'Lake Burbot', 'uncommon', 10, [35, 80], ['pine'], 3, '#7a6a44', 'Pine Isle lake, under the rocks',
    'A shy, whiskered night fish that wriggles rather than runs.',
    { shape: 'long', ...L('#3a3220', '#7a6a44', '#e8dcb8', { type: 'mottled', color: '#2a2416' },
      { color: '#5e5236', tail: 'round', dorsal: 'long' }, { iridescence: 0.1 }),
      barbels: { count: 1, length: 0.08, color: '#c8b080' } },
    { weightK: 0.55, fight: { jumpy: 0, shakeRate: 1.6, shakeAmp: 0.16 } }),
  sp('sailfin_grayling', 'Sailfin Grayling', 'uncommon', 11, [25, 50], ['pine'], 3, '#8a8aa0', 'Pine Isle lake, where the stream runs in',
    'Raises a great violet dorsal fin like a little flag.',
    { shape: 'slim', ...L('#3a4250', '#8e90a6', '#f0eef4', { type: 'speckles', color: '#1e2230', count: 4 },
      { color: '#8a5a9a', tail: 'forked', dorsal: 'sail', opacity: 0.8 }, { eye: '#e0c070', iridescence: 0.9 }) },
    { fight: { jumpy: 0.7 } }),
  sp('arctic_char', 'Arctic Char', 'rare', 5, [35, 75], ['pine'], 4, '#d8603a', 'Pine Isle lake, deep and cold',
    'Olive above and ember-red below, with fins edged in white.',
    { shape: 'torpedo', ...L('#3a4a32', '#9a7a52', '#e85a32', { type: 'spots', color: '#f4c8a0', count: 8 },
      { color: '#e05a36', tail: 'forked', dorsal: 'small' }, { eye: '#e8c060', iridescence: 0.4 }) },
    { weightK: 1.0 }),
  sp('northern_pike', 'Northern Pike', 'rare', 4, [60, 130], ['pine'], 5, '#5a7040', 'Pine Isle lake, along the weedy shelf',
    'A long green ambusher with a grin full of needles.',
    { shape: 'long', ...L('#263620', '#5e7444', '#eeeed0', { type: 'spots', color: '#dce0a0', count: 12 },
      { color: '#8a6a3a', tail: 'forked', dorsal: 'small' }, { eye: '#e8d060', iridescence: 0.2 }),
      snout: { type: 'bill', length: 0.09, color: '#30402a' } },
    { weightK: 0.65, fight: { shakeRate: 1.8, shakeAmp: 0.32, jumpy: 0.25 } }),
  sp('old_mossback', 'Old Mossback', 'legendary', 0.6, [140, 220], ['pine'], 7, '#4a6a3a', 'Pine Isle lake, the deepest water, rarely',
    'An enormous old pike with moss growing on its back. It has outlived every pine on the island.',
    { shape: 'long', ...L('#1e2e16', '#4e6a38', '#d8dcb0', [{ type: 'mottled', color: '#7a9a3a' }, { type: 'spots', color: '#c8d090', count: 10 }],
      { color: '#5a5a2e', tail: 'forked', dorsal: 'small' }, { eye: '#f0c040', iridescence: 0.25 }),
      snout: { type: 'bill', length: 0.1, color: '#24341c' } },
    { weightK: 0.6, value: 1.2, fight: { stamina: 13, shakeRate: 1.9 } }),
];


export const fishById = (id) => FISH.find((f) => f.id === id);

/**
 * Weighted pick from a list of fish: rarity weight plus a bonus for deeper casts.
 * depth01: 0 (shallows) .. 1 (deep water). Returns null for an empty list.
 */
let fromBoat = false;
/** Call with true while fishing from the boat (false on shore): `boatOnly` giants only bite then. */
export function setFishingFromBoat(v) { fromBoat = !!v; }

export function pickFish(list, depth01 = 0, rand = Math.random, opts = {}) {
  const boat = opts.fromBoat ?? fromBoat;
  list = list.filter((f) => boat || !f.boatOnly);
  if (!list.length) return null;
  const attract = opts.attract || null; // bait: multiplies the chance per rarity (data/gear.js BAITS)
  const w = list.map((f) => f.weight * (1 + (RARITY[f.rarity]?.deepBonus ?? 0) * depth01) * (attract?.[f.rarity] ?? 1));
  let r = rand() * w.reduce((s, x) => s + x, 0);
  for (let i = 0; i < list.length; i++) { if ((r -= w[i]) < 0) return list[i]; }
  return list[list.length - 1];
}

/**
 * Old zone-less roll (kept so existing code works): only the starting waters
 * (shallows / open sea). Zone- and rod-aware rolls live in progression/Progression.js.
 * depth: 0 (shallows) .. 1 (deep water). Deeper casts favour rarer fish.
 */
export function rollFish(depth = 0, rand = Math.random) {
  const pool = FISH.filter((f) => f.zones.includes('shallows') || f.zones.includes('sea'));
  return pickFish(pool, depth, rand) || FISH[0];
}

export function rollSize(fish, rand = Math.random) {
  const [a, b] = fish.size;
  return Math.round(a + (b - a) * rand() * rand() * 0.5 + (b - a) * rand() * 0.5);
}

// ---------------------------------------------------------------- weight

/** Body bulk by shape: weight(kg) = k * length(cm)^3 / 100000. */
const SHAPE_BULK = { slim: 0.9, deep: 1.4, torpedo: 1.2, tall: 1.9, long: 0.6, eel: 0.2, shark: 0.6, round: 2, disc: 1.4, needle: 0.3, flat: 1 };

/** Typical weight for a fish of this length, in kg. */
export function expectedWeight(fish, cm) {
  const k = fish.weightK ?? SHAPE_BULK[fish.look?.shape] ?? 1.1;
  return (k * cm * cm * cm) / 100000;
}

/** Weight of an actual catch: typical for its length, give or take 12%. */
export function rollWeight(fish, cm, rand = Math.random) {
  return expectedWeight(fish, cm) * (0.88 + rand() * 0.24);
}

/** 0.0062 -> "6 g", 0.42 -> "420 g", 2.351 -> "2.35 kg" */
export function formatWeight(kg) {
  return kg < 1 ? `${Math.max(1, Math.round(kg * 1000))} g` : `${kg.toFixed(2)} kg`;
}
