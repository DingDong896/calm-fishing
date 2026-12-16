/**
 * Quality registry: the one place render modules listen to graphics settings, so no stream ever
 * has to edit applySettings.js. applySettings calls Quality.attach(settings) once at boot; after
 * that any module can do:
 *
 *   const off = Quality.on('water', (value, all) => water.setLevel(value)); // runs now, then on change
 *   Quality.get('foliage');   // current value (or the preset default before attach)
 *   Quality.tier;             // 'low' | 'medium' | 'high' | 'ultra' (custom -> closest preset)
 *   Quality.on('*', (key, value, all) => ...); // every change
 *
 * Safe to import in Node: no DOM and no three.js at module level.
 */
import { PRESETS, EXTRA_OPTIONS } from '../core/Settings.js';

export const TIERS = ['low', 'medium', 'high', 'ultra'];

/**
 * The unified graphics keys with their value per preset. Settings.js owns the real
 * PRESETS table; this copy is the fallback, and the reference
 * the test checks the patched table against. ('look' is not included: the photoreal look replaces
 * the cozy one, so there is no Classic option.)
 */
export const NEW_GRAPHICS_DEFAULTS = {
  low:    { water: 'simple',   postfx: 'off',   ao: 'off',  foliage: 'low',    character: 'realistic',   effects: 'low' },
  medium: { water: 'standard', postfx: 'low',   ao: 'off',  foliage: 'medium', character: 'realistic',   effects: 'medium' },
  high:   { water: 'high',     postfx: 'high',  ao: 'low',  foliage: 'high',   character: 'realistic2k', effects: 'high' },
  ultra:  { water: 'ultra',    postfx: 'ultra', ao: 'high', foliage: 'ultra',  character: 'realistic2k', effects: 'ultra' },
};
export const NEW_GRAPHICS_KEYS = Object.keys(NEW_GRAPHICS_DEFAULTS.low);

/**
 * Every allowed value of each new key: the choices no preset uses (Settings.js EXTRA_OPTIONS, e.g. the
 * Simple angler, which sits below every preset), then the union over the presets, in tier order.
 */
export const GRAPHICS_OPTIONS = Object.fromEntries(NEW_GRAPHICS_KEYS.map((k) =>
  [k, [...new Set([...(EXTRA_OPTIONS?.[k] || []), ...TIERS.map((t) => NEW_GRAPHICS_DEFAULTS[t][k])])]]));

/**
 * Changing these between the given values cannot be done live:
 * character decides what is preloaded (Low skips the rig download).
 * (postfx used to need one across 'off'; every preset now draws through the same chain.)
 */
export function requiresReload(key, from, to) {
  if (from === to) return false;
  if (key === 'character') return true;
  return false;
}

/** Preset value of a key, from the live PRESETS table, falling back to the table above. */
export function presetValue(tier, key) {
  const p = PRESETS[tier] || PRESETS.low;
  if (p && key in p) return p[key];
  return (NEW_GRAPHICS_DEFAULTS[tier] || NEW_GRAPHICS_DEFAULTS.low)[key];
}

/**
 * View distance for both fog kinds. Linear Fog fades from a quarter of the distance;
 * FogExp2 gets a density that reaches ~98% fog at the same distance: 1 - exp(-(d*density)^2) = 0.98.
 */
export const EXP2_K = Math.sqrt(Math.log(50)); // ~1.978
export function applyViewDistance(fog, camera, v) {
  if (fog?.isFog) { fog.far = v; fog.near = Math.min(140, v * 0.25); }
  else if (fog?.isFogExp2) fog.density = EXP2_K / v;
  if (camera) {
    camera.far = Math.max(1400, v * 2.1);
    camera.updateProjectionMatrix?.();
  }
}

let settings = null;
let unhook = null;
const subs = new Map(); // key -> Set<fn>; '*' = every key

function call(key, fn, value) {
  try {
    if (key === '*') fn(value.key, value.value, value.all);
    else fn(value, settings?.values);
  } catch (e) { console.error(`Quality listener for "${key}" failed`, e); }
}

export const Quality = {
  /** Bind to the game's Settings. Existing listeners get the current values straight away. */
  attach(s) {
    unhook?.();
    settings = s;
    unhook = s.onChange((k, v) => Quality._dispatch(k, v));
    for (const [k, set] of subs) if (k !== '*') for (const fn of [...set]) call(k, fn, Quality.get(k));
    return () => Quality.detach();
  },

  detach() { unhook?.(); unhook = null; settings = null; },

  get attached() { return !!settings; },

  /** Current value; before attach (or for a key Settings doesn't know yet) the preset default. */
  get(k) {
    const v = settings?.get(k);
    if (v !== undefined) return v;
    return presetValue(Quality.preset === 'custom' ? 'low' : Quality.preset, k);
  },

  /** The saved preset name ('custom' included). Medium before attach (the new-player default). */
  get preset() { return settings?.get('preset') ?? 'medium'; },

  /** A real tier, even for 'custom': the preset that matches the most graphics keys (ties go lower). */
  get tier() {
    const p = Quality.preset;
    if (TIERS.includes(p)) return p;
    let best = 'low', bestScore = -1;
    for (const t of TIERS) {
      const keys = Object.keys(PRESETS[t] || {}).concat(NEW_GRAPHICS_KEYS);
      let score = 0;
      for (const k of new Set(keys)) {
        if (settings && settings.get(k) === undefined) continue; // only keys Settings really has
        if (Quality.get(k) === presetValue(t, k)) score++;
      }
      if (score > bestScore) { best = t; bestScore = score; }
    }
    return best;
  },

  /** tier >= the given one, e.g. Quality.atLeast('high'). */
  atLeast(t) { return TIERS.indexOf(Quality.tier) >= TIERS.indexOf(t); },

  /**
   * Listen to one key (fn(value, allValues)) or '*' (fn(key, value, allValues)).
   * Runs once immediately with the current value unless { immediate: false }. Returns unsubscribe.
   */
  on(key, fn, { immediate = true } = {}) {
    if (!subs.has(key)) subs.set(key, new Set());
    subs.get(key).add(fn);
    if (immediate && key !== '*') call(key, fn, Quality.get(key));
    return () => subs.get(key)?.delete(fn);
  },

  /** True when some module listens to this key (the Settings screen only shows live options). */
  has(key) { return (subs.get(key)?.size || 0) > 0; },

  _dispatch(k, v) {
    for (const fn of [...(subs.get(k) || [])]) call(k, fn, v);
    for (const fn of [...(subs.get('*') || [])]) call('*', fn, { key: k, value: v, all: settings?.values });
  },

  /** Tests only: forget every listener and the attached Settings. */
  _reset() { Quality.detach(); subs.clear(); },
};
