import './catalog.css';
import { FISH, RARITY, formatWeight } from '../data/fish.js';
import { getFishPreview } from '../catalog/FishPreview.js';
import { zoneById } from '../data/unlocks.js';

/**
 * Fish catalog screen (press C, Esc to close).
 * A grid of every species in the game: caught ones show their portrait, best
 * weight and count; ones not caught yet show a dark silhouette and "???".
 * Click a card for the detail page: a turning 3D view plus personal bests.
 * Opened through game.screens (ScreenManager), which blocks game input while it's open.
 */
export class CatalogScreen {
  constructor(game) {
    this.game = game;
    this.preview = null; // created the first time the catalog opens
    this.selected = null;

    this.root = document.createElement('div');
    this.root.className = 'cat-overlay';
    this.root.innerHTML = `
      <div class="cat-book">
        <div class="cat-head">
          <h1>Fish Catalog</h1>
          <div class="cat-progress"><div class="txt"></div><div class="bar"><div></div></div></div>
          <button class="cat-close">Close (C)</button>
        </div>
        <div class="cat-body">
          <div class="cat-grid"></div>
          <div class="cat-detail"></div>
        </div>
      </div>`;
    document.body.appendChild(this.root);
    this.grid = this.root.querySelector('.cat-grid');
    this.detail = this.root.querySelector('.cat-detail');
    this.root.querySelector('.cat-close').addEventListener('click', () => this.close());
    // click the dimmed background to close
    this.root.addEventListener('mousedown', (e) => { if (e.target === this.root) this.close(); });

    // C toggles it; the screen manager keeps only one screen open and handles Esc
    game.screens.register('catalog', this, { key: 'KeyC' });
  }

  get isOpen() { return this.root.classList.contains('open'); }

  open() { this.game.screens.open('catalog'); }
  close() { if (this.isOpen) this.game.screens.close(); }

  /** Called by the screen manager. */
  show() {
    if (!this.preview) this.preview = getFishPreview();
    this.root.classList.add('open');
    this.render();
  }

  hide() {
    this.root.classList.remove('open');
    this.preview?.stopLive();
  }

  render() {
    const cat = this.game.catalog;
    const caught = cat.speciesCaught, total = FISH.length;
    this.root.querySelector('.cat-progress .txt').textContent =
      `${caught} of ${total} species discovered · ${cat.totalCaught} fish caught`;
    this.root.querySelector('.cat-progress .bar div').style.width = `${(caught / total) * 100}%`;

    this.grid.innerHTML = '';
    FISH.forEach((fish, i) => {
      const e = cat.get(fish.id);
      const r = RARITY[fish.rarity];
      const card = document.createElement('div');
      card.className = `cat-card r-${fish.rarity}${e ? '' : ' unknown'}${this.selected === fish.id ? ' sel' : ''}`;
      card.style.setProperty('--rc', r.color);
      card.innerHTML = `
        <div class="num">No. ${String(i + 1).padStart(3, '0')}${e && e.count ? '<span class="tick">✓</span>' : ''}</div>
        <div class="pic"><img alt="" src="${this.preview.snapshot(fish, { silhouette: !e, w: 360, h: 225 })}"></div>
        <div class="name">${e ? fish.name : '???'}</div>
        <div class="meta"><span class="rar" style="background:${r.color}"></span>${
          e ? `${formatWeight(e.bestKg)} · ×${e.count}` : r.label}</div>`;
      card.addEventListener('click', () => this.select(fish.id));
      this.grid.appendChild(card);
    });

    if (!this.selected) {
      const firstCaught = FISH.find((f) => cat.has(f.id));
      this.selected = (firstCaught || FISH[0]).id;
    }
    this.select(this.selected);
  }

  select(id) {
    this.selected = id;
    this.grid.querySelectorAll('.cat-card').forEach((c, i) => c.classList.toggle('sel', FISH[i].id === id));
    const fish = FISH.find((f) => f.id === id);
    const e = this.game.catalog.get(id);
    const r = RARITY[fish.rarity];
    const zones = (fish.zones || []).map((z) => {
      const info = this.game.progression?.zoneInfo(z);
      const name = info?.name || zoneById(z)?.name || z;
      return info && !info.unlocked ? `${name} (not open yet)` : name;
    }).join(', ');
    const rodLevel = this.game.progression?.rod.level ?? 1;
    const needs = fish.minRodLevel > 1
      ? `<div class="cat-hint${rodLevel >= fish.minRodLevel ? '' : ' warn'}">Needs rod level ${fish.minRodLevel}${
        rodLevel >= fish.minRodLevel ? '' : ` (your rod is level ${rodLevel})`}</div>` : '';
    const date = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

    this.preview.stopLive();
    this.detail.style.setProperty('--rc', r.color);
    if (e) {
      this.detail.innerHTML = `
        <div class="view"></div>
        <h2>${fish.name}</h2>
        <div class="rarity"><span class="pill">${r.label}</span> ${fish.habitat || 'Unknown waters'}</div>
        <div class="blurb">${fish.blurb}</div>
        <div class="cat-stats">
          <div><span>Heaviest</span><b>${formatWeight(e.bestKg)}</b></div>
          <div><span>Longest</span><b>${e.bestCm} cm</b></div>
          <div><span>Times caught</span><b>${e.count}</b></div>
          <div><span>Size range</span><b>${fish.size[0]}–${fish.size[1]} cm</b></div>
          <div><span>First caught</span><b>${date(e.first)}</b></div>
          <div><span>Last caught</span><b>${date(e.last)}</b></div>
        </div>
        <div class="cat-hint">Found in: ${zones}</div>`;
      this.preview.live(fish, this.detail.querySelector('.view'));
    } else {
      this.detail.innerHTML = `
        <div class="view"><img alt="" src="${this.preview.snapshot(fish, { silhouette: true, w: 420, h: 260 })}"></div>
        <h2>???</h2>
        <div class="rarity"><span class="pill">${r.label}</span> ${fish.habitat || 'Unknown waters'}</div>
        <div class="cat-hint">Not caught yet. Its habitat is a clue to where it swims.</div>
        <div class="cat-hint">Found in: ${zones}</div>
        ${needs}`;
    }
  }
}
