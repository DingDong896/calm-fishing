// Settings and the Quality registry: defaults, migration of old saved settings, preset switching,
// listeners and view distance for both fog kinds. Checks that need the new Settings keys
// print SKIP if Settings.js does not have them.
const root = process.argv[2] || new URL('..', import.meta.url).href.replace(/\/$/, '');
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const KEY = 'island-fishing-settings';

const SettingsMod = await import(root + '/src/core/Settings.js');
const { Settings, PRESETS, DEFAULTS, GRAPHICS_KEYS } = SettingsMod;
const { Quality, TIERS, NEW_GRAPHICS_DEFAULTS, NEW_GRAPHICS_KEYS, GRAPHICS_OPTIONS, requiresReload, applyViewDistance, presetValue, EXP2_K } = await import(root + '/src/render/Quality.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const fresh = (saved) => { store.clear(); if (saved !== undefined) store.set(KEY, typeof saved === 'string' ? saved : JSON.stringify(saved)); return new Settings(); };
const OLD_KEYS = ['shadows', 'resolution', 'plants', 'viewDistance'];

// ---------- always: Quality registry and its tables ----------
ok(NEW_GRAPHICS_KEYS.join() === 'water,postfx,ao,foliage,character,effects', 'new graphics keys are the A.3 set (no "look": photoreal replaces cozy)');
ok(TIERS.every((t) => NEW_GRAPHICS_KEYS.every((k) => GRAPHICS_OPTIONS[k].includes(NEW_GRAPHICS_DEFAULTS[t][k]))), 'every preset value is an allowed option');
ok(NEW_GRAPHICS_DEFAULTS.low.ao === 'off' && NEW_GRAPHICS_DEFAULTS.medium.ao === 'off' && NEW_GRAPHICS_DEFAULTS.high.ao === 'low' && NEW_GRAPHICS_DEFAULTS.ultra.ao === 'high', 'ao: off/off/low/high');
ok(NEW_GRAPHICS_DEFAULTS.ultra.character === 'realistic2k' && NEW_GRAPHICS_DEFAULTS.low.character === 'realistic', 'character: realistic .. realistic2k (Low gets the realistic angler too)');
ok(GRAPHICS_OPTIONS.character[0] === 'simple' && TIERS.every((t) => NEW_GRAPHICS_DEFAULTS[t].character !== 'simple'), 'Simple angler stays a menu choice although no preset uses it');
ok(!requiresReload('postfx', 'off', 'low') && !requiresReload('postfx', 'high', 'off') && !requiresReload('postfx', 'low', 'ultra'), 'postfx never needs a reload (every preset draws through the same chain)');
ok(requiresReload('character', 'simple', 'realistic') && !requiresReload('character', 'simple', 'simple') && !requiresReload('water', 'simple', 'ultra'), 'character needs a reload, water does not');

// view distance: linear Fog keeps today's formula, FogExp2 gets a density, camera far
{
  const cam = { far: 0, n: 0, updateProjectionMatrix() { this.n++; } };
  const fog = { isFog: true, near: 140, far: 950 };
  applyViewDistance(fog, cam, 300);
  ok(fog.far === 300 && fog.near === 75 && cam.far === 1400 && cam.n === 1, 'Fog: far=v, near=min(140, v/4), camera far');
  applyViewDistance(fog, cam, 1400);
  ok(fog.far === 1400 && fog.near === 140 && cam.far === 2940, 'Fog: near capped at 140');
  const ex = { isFogExp2: true, density: 0.00025 };
  applyViewDistance(ex, cam, 550);
  ok(Math.abs(ex.density - EXP2_K / 550) < 1e-15 && !('far' in ex), 'FogExp2: density set, no near/far added');
  ok(Math.abs((1 - Math.exp(-((550 * ex.density) ** 2))) - 0.98) < 1e-9, 'FogExp2: ~98% fog at the view distance');
  applyViewDistance(null, cam, 300);
  ok(cam.far === 1400, 'no fog: camera still updated, no crash');
}

// registry with whatever Settings.js is in place (patched or not)
{
  Quality._reset();
  ok(Quality.preset === 'medium' && Quality.tier === 'medium' && Quality.get('water') === 'standard', 'before attach: Medium defaults');
  const seen = [];
  Quality.on('shadows', (v) => seen.push(['early', v]));
  ok(seen.length === 1 && seen[0][1] === presetValue('medium', 'shadows'), 'listener runs immediately with the default');
  const s = fresh();
  Quality.attach(s);
  ok(seen.length === 2 && seen[1][1] === s.get('shadows'), 'attach replays current values to existing listeners');
  const all = [];
  Quality.on('*', (k, v) => all.push(k));
  let noImm = 0;
  const offFog = Quality.on('viewDistance', () => noImm++, { immediate: false });
  ok(noImm === 0, 'immediate:false does not run on subscribe');
  s.set('shadows', 'off');
  ok(seen.at(-1)[1] === 'off' && all.includes('shadows'), 'set() reaches key and "*" listeners');
  ok(Quality.get('shadows') === 'off' && Quality.preset === 'custom', 'get() reads the live value, preset turned custom');
  s.set('viewDistance', 300); offFog(); s.set('viewDistance', 950);
  ok(noImm === 1, 'unsubscribe stops calls');
  ok(Quality.has('shadows') && !Quality.has('foliage'), 'has() tells which keys are live');
  s.applyPreset('ultra');
  ok(Quality.tier === 'ultra' && Quality.atLeast('high') && seen.at(-1)[1] === 'ultra', 'applyPreset reaches listeners, tier follows');
  s.set('resolution', 0.5);
  ok(Quality.preset === 'custom' && Quality.tier === 'ultra', 'custom: tier = closest preset');
  let boom = 0;
  Quality.on('plants', () => { boom++; throw new Error('listener bug'); }, { immediate: false });
  const ce = console.error; console.error = () => {};
  s.set('plants', 0.5);
  console.error = ce;
  ok(boom === 1 && Quality.get('plants') === 0.5, 'a throwing listener does not break Settings');
  Quality.detach();
  ok(!Quality.attached && Quality.preset === 'medium', 'detach');
  Quality._reset();
}

// ---------- needs the patched Settings.js ----------
const patched = NEW_GRAPHICS_KEYS.every((k) => k in (PRESETS.low || {}));
if (!patched) {
  console.log('SKIP Settings.js not patched yet: defaults, migration and preset checks skipped');
  // the current Settings must still behave as before
  const s = fresh();
  ok(OLD_KEYS.every((k) => k in DEFAULTS) && typeof s.get('shadows') === 'string', 'unpatched Settings still loads');
} else {
  ok(TIERS.every((t) => NEW_GRAPHICS_KEYS.every((k) => PRESETS[t][k] === NEW_GRAPHICS_DEFAULTS[t][k])), 'PRESETS match the A.3 table');
  ok([...OLD_KEYS, ...NEW_GRAPHICS_KEYS].every((k) => GRAPHICS_KEYS.includes(k)), 'GRAPHICS_KEYS has old and new keys');
  ok(PRESETS.high.shadows === 'high' && PRESETS.low.viewDistance === 300 && PRESETS.ultra.resolution === 'native', 'old preset values unchanged');
  ok(!('look' in DEFAULTS), 'no "look" key');

  // new player: Medium
  let s = fresh();
  ok(s.get('preset') === 'medium' && GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.medium[k]), 'new player starts on Medium');
  ok(DEFAULTS.preset === 'medium' && SettingsMod.NEW_PLAYER_PRESET === 'medium', 'DEFAULTS preset is medium');
  ok(JSON.parse(store.get(KEY)).preset === 'medium', 'first load records the new player\'s Medium once');
  store.set('island-fishing-save', '{"saveVersion":7}'); s = new Settings();
  ok(s.get('preset') === 'medium', 'new player stays Medium after their game save appears');

  // returning player from before presets were always saved: no settings entry, but a game save -> High
  store.clear(); store.set('island-fishing-save', '{"saveVersion":7}');
  s = new Settings();
  ok(s.get('preset') === 'high' && GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.high[k]), 'no settings entry + existing save: legacy High');
  ok(JSON.parse(store.get(KEY)).preset === 'high', 'legacy High is recorded so it is decided once');
  store.clear(); s = new Settings();
  ok(s.get('preset') === 'medium', 'neither settings nor save: Medium');

  // corrupt JSON -> defaults
  s = fresh('{nope');
  ok(s.get('preset') === 'medium', 'bad JSON: defaults');

  // old High player (older entry: only the old keys) keeps High and gets High's new values, not Medium's
  const oldHigh = { preset: 'high', shadows: 'high', resolution: 'auto', plants: 1, viewDistance: 950, showFps: true, sfxVolume: 0.3, ambienceVolume: 0.8, sensitivity: 1.4, invertY: true };
  s = fresh(oldHigh);
  ok(s.get('preset') === 'high' && OLD_KEYS.every((k) => s.get(k) === oldHigh[k]), 'old High save keeps its values and preset');
  ok(NEW_GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.high[k]), 'missing new keys filled from PRESETS.high');
  ok(s.get('showFps') === true && s.get('sfxVolume') === 0.3 && s.get('sensitivity') === 1.4 && s.get('invertY') === true, 'non-graphics values kept');

  // old Low and Ultra players
  s = fresh({ ...oldHigh, preset: 'low', shadows: 'off', resolution: 0.75, plants: 0.35, viewDistance: 300 });
  ok(s.get('preset') === 'low' && NEW_GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.low[k]) && s.get('character') === 'realistic', 'old Low save: new keys from Low (realistic angler)');
  s = fresh({ ...oldHigh, preset: 'low', shadows: 'static', resolution: 0.75, plants: 0.35, viewDistance: 300, water: 'simple', postfx: 'off', ao: 'off', foliage: 'low', character: 'simple', effects: 'low' });
  ok(s.get('preset') === 'low' && GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.low[k]), 'saved Low with the old Simple angler loads as today\'s Low');
  s = fresh({ ...oldHigh, preset: 'custom', character: 'simple' });
  ok(s.get('preset') === 'custom' && s.get('character') === 'simple', 'custom Simple angler is kept (still a valid choice)');
  s.applyPreset('medium'); s.set('character', 'simple');
  ok(s.get('preset') === 'custom' && new Settings().get('character') === 'simple', 'picking Simple by hand: custom, and it survives a reload');
  s = fresh({ ...oldHigh, preset: 'ultra', shadows: 'ultra', resolution: 'native', viewDistance: 1400 });
  ok(NEW_GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.ultra[k]), 'old Ultra save: new keys from Ultra');

  // custom player keeps their hand-picked values; new keys from Low
  s = fresh({ ...oldHigh, preset: 'custom', shadows: 'ultra', resolution: 0.5, plants: 0.2, viewDistance: 1400 });
  ok(s.get('preset') === 'custom' && s.get('shadows') === 'ultra' && s.get('resolution') === 0.5 && s.get('plants') === 0.2 && s.get('viewDistance') === 1400, 'custom save keeps its values');
  ok(NEW_GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.low[k]), 'custom: missing new keys from PRESETS.low');

  // unknown preset -> custom, keys from Low; no preset at all -> legacy High
  s = fresh({ ...oldHigh, preset: 'potato' });
  ok(s.get('preset') === 'custom' && s.get('shadows') === 'high' && NEW_GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.low[k]), 'unknown preset: custom, new keys from Low');
  s = fresh({ sfxVolume: 0.5 });
  ok(s.get('preset') === 'high' && GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.high[k]) && s.get('sfxVolume') === 0.5, 'save without a preset: treated as the old default High');

  // a saved new key is kept; a bad value is repaired from the preset
  s = fresh({ ...oldHigh, preset: 'custom', water: 'ultra', ao: 'bogus' });
  ok(s.get('water') === 'ultra' && s.get('ao') === PRESETS.low.ao, 'saved new key kept, invalid one repaired');

  // round trip: values written are read back identically
  s = fresh(oldHigh); s.set('water', 'simple');
  const again = new Settings();
  ok(again.get('preset') === 'custom' && again.get('water') === 'simple' && again.get('shadows') === 'high', 'round trip through storage');

  // preset switching sets and emits every graphics key
  s = fresh();
  const emitted = [];
  s.onChange((k) => emitted.push(k));
  s.applyPreset('low');
  ok(GRAPHICS_KEYS.every((k) => s.get(k) === PRESETS.low[k]) && GRAPHICS_KEYS.every((k) => emitted.includes(k)) && emitted.at(-1) === 'preset', 'applyPreset sets and emits every graphics key');
  s.set('foliage', 'ultra');
  ok(s.get('preset') === 'custom', 'changing a new key by hand makes it custom');
  s.applyPreset('high');
  ok(s.get('preset') === 'high' && s.get('foliage') === 'high', 'preset after custom');
  s.set('effects', 'high');
  ok(s.get('preset') === 'high', 'setting a key to its preset value stays on the preset');
  s.applyPreset('nonsense');
  ok(s.get('preset') === 'high', 'unknown preset ignored');
  s.reset();
  ok(s.get('preset') === 'medium' && s.get('water') === 'standard', 'reset goes to Medium');

  // Quality with the patched Settings: get() reads saved values
  Quality._reset();
  s = fresh(oldHigh);
  Quality.attach(s);
  ok(Quality.get('water') === 'high' && Quality.tier === 'high', 'Quality reads migrated values');
  Quality._reset();
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
