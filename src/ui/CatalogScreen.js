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
    // portraits not started yet wait for the next time it opens
    this.preview?.cancelPrepare((j) => j.tag === 'catalog');
    this._fillJob = (this._fillJob || 0) + 1;
    this._filling = false;
  }

  render() {
    const cat = this.game.catalog;
    const caught = cat.speciesCaught, total = FISH.length;
    this.root.querySelector('.cat-progress .txt').textContent =
      `${caught} of ${total} species discovered · ${cat.totalCaught} fish caught`;
    this.root.querySelector('.cat-progress .bar div').style.width = `${(caught / total) * 100}%`;

    this.grid.innerHTML = '';
    const todo = [];
    FISH.forEach((fish, i) => {
      const e = cat.get(fish.id);
      const r = RARITY[fish.rarity];
      const card = document.createElement('div');
      card.className = `cat-card r-${fish.rarity}${e ? '' : ' unknown'}${this.selected === fish.id ? ' sel' : ''}`;
      card.style.setProperty('--rc', r.color);
      card.innerHTML = `
        <div class="num">No. ${String(i + 1).padStart(3, '0')}${e && e.count ? '<span class="tick">✓</span>' : ''}</div>
        <div class="pic"><img alt=""></div>
        <div class="name">${e ? fish.name : '???'}</div>
        <div class="meta"><span class="rar" style="background:${r.color}"></span>${
          e ? `${formatWeight(e.bestKg)} · ×${e.count}` : r.label}</div>`;
      card.addEventListener('click', () => this.select(fish.id));
      this.grid.appendChild(card);
      const img = card.querySelector('img'), opts = { silhouette: !e, w: 360, h: 225 };
      const ready = this.preview.shots?.get?.(`${fish.id}:${opts.silhouette}:${opts.w}x${opts.h}`);
      if (ready) img.src = ready;
      else todo.push({ fish, opts, img });
    });
    this._fillPortraits(todo);

    if (!this.selected) {
      const firstCaught = FISH.find((f) => cat.has(f.id));
      this.selected = (firstCaught || FISH[0]).id;
    }
    this.select(this.selected);
  }

  /**
   * Portraits not made yet, a few per frame: making all of them at once (a model, its skin and a picture for
   * each of the 75 species) held the game still for a moment the first time the catalog opened.
   * Each portrait borrows the studio renderer, which also draws the detail panel's turning fish (switching
   * between the two costs a frame of its own), so meanwhile the detail panel shows a still of its fish and
   * starts turning once the portraits are done.
   */
  _fillPortraits(todo) {
    const job = this._fillJob = (this._fillJob || 0) + 1;
    this._filling = todo.length > 0;
    if (!todo.length) return;
    // made a step at a time by the studio (FishPreview.prepare: the skin painted in steps, one texture upload
    // per frame, the picture encoded off the main thread), a few milliseconds per frame, in grid order
    let left = todo.length;
    const done = () => {
      if (--left > 0 || job !== this._fillJob) return;
      this._filling = false;
      if (!this.isOpen) return;
      const liveIn = this._liveIn, f = this._liveId && FISH.find((x) => x.id === this._liveId);
      if (f && liveIn?.isConnected) { liveIn.innerHTML = ''; this.preview.live(f, liveIn); }
    };
    for (const { fish, opts, img } of todo) {
      this.preview.prepare(fish, { ...opts, tag: 'catalog' }, (url) => { if (job === this._fillJob) img.src = url; done(); });
    }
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
      this._liveIn = this.detail.querySelector('.view'); this._liveId = fish.id;
      if (this._filling) this._still(fish, this._liveIn, false); // a still until the grid's portraits are done (see _fillPortraits)
      else this.preview.live(fish, this._liveIn);
    } else {
      this._liveIn = this._liveId = null;
      this.detail.innerHTML = `
        <div class="view"></div>
        <h2>???</h2>
        <div class="rarity"><span class="pill">${r.label}</span> ${fish.habitat || 'Unknown waters'}</div>
        <div class="cat-hint">Not caught yet. Its habitat is a clue to where it swims.</div>
        <div class="cat-hint">Found in: ${zones}</div>
        ${needs}`;
      this._still(fish, this.detail.querySelector('.view'), true);
    }
  }

  /**
   * The detail panel's still, made ahead of the grid's portraits (FishPreview.prepare) rather than right away:
   * made on the spot it held the game still for a moment the first time a fish was shown.
   */
  _still(fish, view, silhouette) {
    const img = document.createElement('img');
    img.alt = '';
    view.appendChild(img);
    this.preview.prepare(fish, { silhouette, w: 420, h: 260, tag: 'catalog' }, (url) => { if (img.isConnected) img.src = url; }, true);
  }
}
