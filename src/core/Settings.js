/**
 * Player settings: graphics, sound and controls. These belong to the device, not the island,
 * so they live in their own small localStorage entry (not the save file) and survive a new game.
 *
 *   settings.get('shadows'); settings.set('shadows', 'off'); settings.applyPreset('low');
 *   settings.onChange((key, value, all) => ...)
 */
const KEY = 'island-fishing-settings';

// a preset sets every graphics option at once; touching any one of them makes it 'custom'
export const PRESETS = {
  low:    { shadows: 'off',  resolution: 0.75,   plants: 0.35, viewDistance: 300 },
  medium: { shadows: 'low',  resolution: 'auto', plants: 0.65, viewDistance: 550 },
  high:   { shadows: 'high', resolution: 'auto', plants: 1,    viewDistance: 950 },
  ultra:  { shadows: 'ultra', resolution: 'native', plants: 1, viewDistance: 1400 },
};
export const GRAPHICS_KEYS = ['shadows', 'resolution', 'plants', 'viewDistance'];

export const DEFAULTS = {
  preset: 'high',
  ...PRESETS.high,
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
      const saved = JSON.parse(storage?.getItem(KEY) || 'null');
      if (saved && typeof saved === 'object') {
        for (const k of Object.keys(DEFAULTS)) if (k in saved) this.values[k] = saved[k];
      }
    } catch { /* blocked storage or bad JSON: defaults */ }
    this._subs = [];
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
