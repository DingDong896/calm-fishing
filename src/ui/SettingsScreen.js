import './settings.css';
import { JournalScreen } from './JournalScreen.js';
import { PRESETS } from '../core/Settings.js';
import { Quality, requiresReload } from '../render/Quality.js';

const PRESET_NAMES = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };
const SHADOWS = [['off', 'Off'], ['static', 'Basic'], ['low', 'Soft'], ['high', 'Sharp'], ['ultra', 'Crisp']];
const RESOLUTION = [['auto', 'Auto (keeps it smooth)'], [0.5, '50%'], [0.6, '60%'], [0.75, '75%'], [1, '100%'], ['native', 'Full screen detail']];
const VIEW = [[300, 'Near'], [550, 'Medium'], [950, 'Far'], [1400, 'Very far']];
// photoreal keys: a row appears only once a module listens to that key through Quality.on()
const NEW_ROWS = [
  ['water',     'Water',            [['simple', 'Simple'], ['standard', 'Standard'], ['high', 'Reflections'], ['ultra', 'Ultra']]],
  ['postfx',    'Film look',        [['off', 'Basic'], ['low', 'Low'], ['high', 'High'], ['ultra', 'Ultra']]],
  ['ao',        'Contact shadows',  [['off', 'Off'], ['low', 'Half resolution'], ['high', 'Full resolution']]],
  ['foliage',   'Trees and grass',  [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']]],
  ['character', 'Angler',           [['simple', 'Simple'], ['realistic', 'Realistic'], ['realistic2k', 'Realistic (sharp)']]],
  ['effects',   'Spray and ripples',[['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']]],
];

/**
 * Settings (Esc or the cog chip): graphics presets and options, an FPS counter, sound levels
 * and mouse controls. Everything applies straight away and is remembered on this device.
 */
export class SettingsScreen extends JournalScreen {
  constructor(game) {
    super(game, 'settings', { title: 'Settings', key: 'KeyO' });
    this.refreshOnChange = false;
    this._bootValues = { ...game.settings.values }; // what the game started with (for the reload hint)
    this.body.addEventListener('input', (e) => this._onInput(e.target));
    this.body.addEventListener('change', (e) => this._onInput(e.target, true));

    // the cog chip, next to the Controls chip
    this.chip = document.createElement('div');
    this.chip.className = 'st-chip';
    this.chip.title = 'Settings (Esc or O)';
    this.chip.innerHTML = '<span class="st-cog">&#9881;</span><span>Settings</span>';
    this.chip.addEventListener('click', () => game.screens.toggle('settings'));
    document.body.appendChild(this.chip);

    // Esc opens settings when nothing else is open and the mouse isn't captured (on the shore or in a boat)
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' || e.repeat || e.defaultPrevented || game.screens.isOpen || document.pointerLockElement) return; // (a screen just closed on this Esc: leave it closed)
      const m = game.mode?.constructor?.name;
      if (m === 'BuildMode' || m === 'ConstructMode') return; // Esc leaves those modes
      e.preventDefault();
      setTimeout(() => { if (!game.screens.isOpen) game.screens.open('settings'); }, 0);
    });
  }

  get s() { return this.game.settings; }

  subtitle() { return 'Saved on this device. Changes apply straight away.'; }

  html() {
    const v = this.s.values;
    const sel = (key, opts) => `<select data-set="${key}">${opts.map(([val, label]) =>
      `<option value="${val}"${String(v[key]) === String(val) ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
    const slider = (key, label) => `<label class="st-row"><span>${label}</span>
      <span class="st-ctl"><input type="range" min="0" max="100" value="${Math.round(v[key] * 100)}" data-set="${key}" data-pct>
      <b class="st-num" data-num="${key}">${Math.round(v[key] * 100)}%</b></span></label>`;
    const toggle = (key, label) => `<label class="st-row"><span>${label}</span>
      <span class="st-ctl"><input type="checkbox" data-set="${key}"${v[key] ? ' checked' : ''}></span></label>`;
    const musicVol = Math.round((this.game.music?.volume ?? 0.6) * 100);
    return `
      <section><h3>Graphics</h3>
        <div class="st-presets">${Object.keys(PRESETS).map((p) =>
          `<button class="st-preset${v.preset === p ? ' on' : ''}" data-act="preset" data-p="${p}">${PRESET_NAMES[p]}</button>`).join('')}
          <span class="st-custom">${v.preset === 'custom' ? 'Custom' : ''}</span></div>
        <label class="st-row"><span>Shadows</span><span class="st-ctl">${sel('shadows', SHADOWS)}</span></label>
        <label class="st-row"><span>Resolution</span><span class="st-ctl">${sel('resolution', RESOLUTION)}</span></label>
        <label class="st-row"><span>Grass and flowers</span><span class="st-ctl"><input type="range" min="10" max="100" value="${Math.round(v.plants * 100)}" data-set="plants" data-pct>
          <b class="st-num" data-num="plants">${Math.round(v.plants * 100)}%</b></span></label>
        <label class="st-row"><span>View distance</span><span class="st-ctl">${sel('viewDistance', VIEW)}</span></label>
        ${NEW_ROWS.filter(([key]) => Quality.has(key)).map(([key, label, opts]) =>
          `<label class="st-row"><span>${label}</span><span class="st-ctl">${sel(key, opts)}</span></label>`).join('')}
        <p class="st-reload"${this._reloadNote() ? '' : ' hidden'}>Some changes take effect after you reload the game.</p>
        ${toggle('showFps', 'Show FPS counter')}
      </section>
      <section><h3>Sound</h3>
        <label class="st-row"><span>Music</span><span class="st-ctl"><input type="range" min="0" max="100" value="${musicVol}" data-music>
          <b class="st-num" data-num="music">${musicVol}%</b></span></label>
        ${slider('sfxVolume', 'Sound effects')}
        ${slider('ambienceVolume', 'Waves and birds')}
      </section>
      <section><h3>Controls</h3>
        <label class="st-row"><span>Mouse sensitivity</span><span class="st-ctl"><input type="range" min="30" max="250" value="${Math.round(v.sensitivity * 100)}" data-set="sensitivity" data-pct>
          <b class="st-num" data-num="sensitivity">${Math.round(v.sensitivity * 100)}%</b></span></label>
        ${toggle('invertY', 'Invert mouse up/down')}
        <div class="st-foot"><button class="tk-btn alt" data-act="reset">Reset to defaults</button></div>
      </section>`;
  }

  _onInput(el, committed = false) {
    if (el.matches('[data-music]')) {
      this.game.music?.setVolume(Number(el.value) / 100);
      this._num('music', `${el.value}%`);
      return;
    }
    const key = el.dataset.set;
    if (!key) return;
    let val;
    if (el.type === 'checkbox') val = el.checked;
    else if (el.dataset.pct != null) { val = Number(el.value) / 100; this._num(key, `${el.value}%`); }
    else val = isNaN(Number(el.value)) ? el.value : Number(el.value);
    // sliders apply live; dropdowns and toggles once picked
    if (el.type === 'range' && key === 'plants' && !committed) return; // rebuilding grass is heavier: on release
    this.s.set(key, val);
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || key === 'plants') this._syncPresetButtons();
  }

  _num(key, text) { const b = this.body.querySelector(`[data-num="${key}"]`); if (b) b.textContent = text; }

  _reloadNote() {
    // only keys something actually uses (Quality.has) can need a reload
    return ['postfx', 'character'].some((k) => Quality.has(k) && requiresReload(k, this._bootValues[k], this.s.get(k)));
  }

  _syncPresetButtons() {
    const p = this.s.get('preset');
    this.body.querySelectorAll('.st-preset').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
    const c = this.body.querySelector('.st-custom'); if (c) c.textContent = p === 'custom' ? 'Custom' : '';
    const r = this.body.querySelector('.st-reload'); if (r) r.hidden = !this._reloadNote();
  }

  onAction(act, data) {
    if (act === 'preset') { this.s.applyPreset(data.p); this.render(); }
    if (act === 'reset') { this.s.reset(); this.render(); }
  }
}
