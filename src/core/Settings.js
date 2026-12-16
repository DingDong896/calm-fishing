/**
 * Player settings: graphics, sound and controls. These belong to the device, not the island,
 * so they live in their own small localStorage entry (not the save file) and survive a new game.
 *
 *   settings.get('shadows'); settings.set('shadows', 'off'); settings.applyPreset('low');
 *   settings.onChange((key, value, all) => ...)
 * Render modules should listen through src/render/Quality.js instead of onChange.
 */
const KEY = 'island-fishing-settings';
const GAME_SAVE_KEY = 'island-fishing-save'; // read only, to spot returning players (see constructor)

// a preset sets every graphics option at once; touching any one of them makes it 'custom'
export const PRESETS = {
  low:    { shadows: 'static', resolution: 0.6,      plants: 0.35, viewDistance: 300,
            water: 'simple',   postfx: 'off',   ao: 'off',  foliage: 'low',    character: 'realistic',   effects: 'low' },
  medium: { shadows: 'low',   resolution: 'auto',   plants: 0.65, viewDistance: 550,
            water: 'standard', postfx: 'low',   ao: 'off',  foliage: 'medium', character: 'realistic',   effects: 'medium' },
  high:   { shadows: 'high',  resolution: 'auto',   plants: 1,    viewDistance: 950,
            water: 'high',     postfx: 'high',  ao: 'low',  foliage: 'high',   character: 'realistic2k', effects: 'high' },
  ultra:  { shadows: 'ultra', resolution: 'native', plants: 1,    viewDistance: 1400,
            water: 'ultra',    postfx: 'ultra', ao: 'high', foliage: 'ultra',  character: 'realistic2k', effects: 'ultra' },
};
export const GRAPHICS_KEYS = Object.keys(PRESETS.low);
// keys added for the photoreal plan; their allowed values are the preset values plus the extra choices below
export const NEW_GRAPHICS_KEYS = ['water', 'postfx', 'ao', 'foliage', 'character', 'effects'];
// choices only the Settings menu offers (no preset uses them): the old figure for the slowest machines
export const EXTRA_OPTIONS = { character: ['simple'] };
const ALLOWED = Object.fromEntries(NEW_GRAPHICS_KEYS.map((k) => [k, new Set([...Object.values(PRESETS).map((p) => p[k]), ...(EXTRA_OPTIONS[k] || [])])]));

export const NEW_PLAYER_PRESET = 'medium';
const LEGACY_DEFAULT_PRESET = 'high'; // what players got before presets were always saved

export const DEFAULTS = {
  preset: NEW_PLAYER_PRESET,
  ...PRESETS[NEW_PLAYER_PRESET],
  showFps: false,
  sfxVolume: 0.8,
  ambienceVolume: 0.8,
  sensitivity: 1,
  invertY: false,
};

export class Settings {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.values = { ...DEFAULTS };
    try {
      const raw = storage?.getItem(KEY);
      const saved = JSON.parse(raw || 'null');
      if (saved && typeof saved === 'object') this._migrate(saved);
      else if (raw == null) {
        // No settings entry yet. Before presets were always saved, a player who never opened
        // Settings ran on High; a game save tells such a returning player from a new one.
        if (storage?.getItem(GAME_SAVE_KEY)) {
          this.values = { ...this.values, preset: LEGACY_DEFAULT_PRESET, ...PRESETS[LEGACY_DEFAULT_PRESET] };
        }
        this._save(); // decide once, so the new player's own save never turns them into "returning"
      }
    } catch { /* blocked storage or bad JSON: defaults */ }
    this._subs = [];
  }

  /** Saved values win; a graphics key the save lacks comes from the save's own preset, never from the new-player default. */
  _migrate(saved) {
    for (const k of Object.keys(DEFAULTS)) if (k in saved) this.values[k] = saved[k];
    let preset = 'preset' in saved ? saved.preset : LEGACY_DEFAULT_PRESET;
    if (preset !== 'custom' && !PRESETS[preset]) preset = 'custom';
    this.values.preset = preset;
    const base = PRESETS[preset] || PRESETS.low; // custom or unknown -> low
    for (const k of GRAPHICS_KEYS) {
      const bad = !(k in saved) || (ALLOWED[k] && !ALLOWED[k].has(saved[k]));
      if (bad) this.values[k] = base[k];
    }
    // a named preset always means exactly its values (any hand change makes it 'custom'),
    // so a preset that gained or changed an option takes effect for returning players too
    if (PRESETS[preset]) for (const k of GRAPHICS_KEYS) this.values[k] = PRESETS[preset][k];
  }

  get(k) { return this.values[k]; }

  /** Change one setting. Changing a graphics option by hand switches the preset to 'custom'. */
  set(k, v) {
    if (!(k in DEFAULTS) || this.values[k] === v) return;
    this.values[k] = v;
    if (GRAPHICS_KEYS.includes(k) && this.values.preset !== 'custom') {
      const p = PRESETS[this.values.preset];
      if (!p || p[k] !== v) this.values.preset = 'custom';
    }
    this._save();
    this._emit(k, v);
  }

  applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    this.values.preset = name;
    for (const k of GRAPHICS_KEYS) this.values[k] = p[k];
    this._save();
    for (const k of GRAPHICS_KEYS) this._emit(k, this.values[k]);
    this._emit('preset', name);
  }

  reset() {
    this.values = { ...DEFAULTS };
    this._save();
    for (const k of Object.keys(DEFAULTS)) this._emit(k, this.values[k]);
  }

  onChange(fn) { this._subs.push(fn); return () => { this._subs = this._subs.filter((f) => f !== fn); }; }

  _emit(k, v) { for (const fn of this._subs) fn(k, v, this.values); }

  _save() {
    try { this.storage?.setItem(KEY, JSON.stringify(this.values)); } catch { /* storage full or blocked */ }
  }
}
