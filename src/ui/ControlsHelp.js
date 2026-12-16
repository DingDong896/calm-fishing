/**
 * Controls help: a small "H  Controls" chip in the bottom-left corner. Press H (or
 * click it) to open a tidy panel of key caps, grouped and specific to what you're
 * doing (on foot, in the boat, decorating). Replaces the old long hint line.
 */
const SETS = {
  shore: [
    ['Moving', [['W A S D', 'Walk'], ['Shift', 'Run'], ['Space', 'Jump (rod away)'], ['Drag', 'Look around'], ['Scroll', 'Zoom'], ['V', 'First person']]],
    ['Fishing', [['Hold Space', 'Charge a cast'], ['Space', 'Hook a bite / reel'], ['A / D', 'Side pressure in a fight'], ['Q', 'Put the rod away / take it out']]],
    ['Places & menus', [['E', 'Use / talk / board / chop'], ['B', 'Decorate or build'], ['P', 'Put down / pick up boombox'], ['I', 'Bag'], ['C', 'Catalog'], ['T', 'Tackle box'], ['G', 'Fish gallery'], ['Esc / O', 'Settings']]],
  ],
  boat: [
    ['Sailing', [['W / S', 'Throttle'], ['A / D', 'Steer'], ['F', 'Stand up / sit down'], ['E', 'Step ashore'], ['Drag', 'Look around']]],
    ['Fishing', [['Hold Space', 'Cast (when stopped)'], ['Space', 'Hook a bite / reel'], ['A / D', 'Side pressure in a fight'], ['Q', 'Put the rod away / take it out']]],
    ['Menus', [['I', 'Bag'], ['C', 'Catalog'], ['T', 'Tackle box'], ['Esc / O', 'Settings']]],
  ],
  build: [
    ['Decorating', [['Click', 'Place / pick up'], ['R', 'Rotate'], ['X', 'Put away'], ['Right-click', 'Cancel'], ['Drag', 'Orbit'], ['B / Esc', 'Finish']]],
  ],
};

export class ControlsHelp {
  constructor(game) {
    this.game = game;
    const old = document.getElementById('hint');
    if (old) old.style.cssText = 'display:none !important';

    const style = document.createElement('style');
    style.textContent = `
      .ch-chip { position:fixed; left:14px; bottom:14px; z-index:12; display:flex; align-items:center; gap:8px;
        padding:6px 12px 6px 6px; border-radius:999px; background:rgba(20,40,55,.55); color:#fff; cursor:pointer;
        font:13px system-ui,sans-serif; backdrop-filter:blur(6px); user-select:none; transition:background .2s }
      .ch-chip:hover { background:rgba(20,40,55,.75) }
      .ch-key { display:inline-block; min-width:20px; padding:2px 7px; border-radius:6px; background:#fff; color:#234;
        font:600 12px system-ui,sans-serif; text-align:center; box-shadow:0 2px 0 #b9c4cc; white-space:nowrap }
      .ch-panel { position:fixed; left:14px; bottom:54px; z-index:12; width:300px; max-height:70vh; overflow:auto;
        padding:14px 16px; border-radius:16px; background:rgba(251,243,226,.96); color:#3b2f22;
        box-shadow:0 12px 30px rgba(0,0,0,.3), inset 0 0 0 2px #e6d2a8; font:13px system-ui,sans-serif;
        opacity:0; transform:translateY(8px); pointer-events:none; transition:opacity .18s, transform .18s }
      .ch-panel.open { opacity:1; transform:none; pointer-events:auto }
      .ch-panel h4 { margin:10px 0 6px; font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:#9a8462 }
      .ch-panel h4:first-child { margin-top:0 }
      .ch-row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:3px 0 }
      .ch-row span:last-child { color:#5b4a35; text-align:right }`;
    document.head.appendChild(style);

    this.chip = document.createElement('div');
    this.chip.className = 'ch-chip';
    this.chip.innerHTML = '<span class="ch-key">H</span><span>Controls</span>';
    this.panel = document.createElement('div');
    this.panel.className = 'ch-panel';
    document.body.append(this.chip, this.panel);
    this.chip.addEventListener('click', () => this.toggle());
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyH' && !e.repeat && !game.screens?.isOpen) this.toggle();
    });
    this.setKey = null;
  }

  toggle() { this.panel.classList.toggle('open'); }

  /** Called every frame; redraws only when the context changes. */
  update() {
    const m = this.game.mode;
    const key = m?.constructor?.name === 'BoatMode' ? 'boat' : m?.constructor?.name === 'BuildMode' ? 'build' : m?.constructor?.name === 'GalleryMode' ? null : 'shore';
    const hidden = !key || this.game.screens?.isOpen;
    this.chip.style.display = hidden ? 'none' : 'flex';
    if (hidden) this.panel.classList.remove('open');
    if (key && key !== this.setKey) {
      this.setKey = key;
      this.panel.innerHTML = SETS[key].map(([title, rows]) =>
        `<h4>${title}</h4>${rows.map(([k, d]) => `<div class="ch-row"><span>${k.split(' / ').map((p) => `<span class="ch-key">${p}</span>`).join(' / ')}</span><span>${d}</span></div>`).join('')}`).join('');
    }
  }
}
