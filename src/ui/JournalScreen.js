import './catalog.css';
import './economy.css';
import { fishById, RARITY, formatWeight } from '../data/fish.js';
import { itemById } from '../data/items.js';

/** "1:05", "0:09" */
export function fmtTime(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const coinHtml = (n) => `<span class="eco-coin"><i></i>${n}</span>`;
export const swatch = (color) => `<span class="eco-swatch" style="background:${color}"></span>`;

/** One fish-in-the-bag row (name, rarity, weight, length, value) plus optional action buttons html. */
export function fishRowHtml(f, price, actions = '') {
  const s = fishById(f.id);
  const r = RARITY[s?.rarity] || RARITY.common;
  return `<div class="eco-row">
    ${swatch(s?.color || '#999')}
    <div class="eco-main"><b>${s?.name || f.id}</b>
      <span class="eco-meta"><span class="rar" style="background:${r.color}"></span>${r.label} · ${formatWeight(f.kg)} · ${f.cm} cm</span></div>
    <div class="eco-price">${coinHtml(price)}</div>${actions}</div>`;
}

export function itemName(id) { return itemById(id)?.name || id; }

/**
 * Base for the economy screens: the catalog's warm journal frame (title, coin pill,
 * close button) around a body that subclasses fill via html(). Clicks on elements with
 * data-act="..." go to onAction(act, dataset). Registered with game.screens.
 * Countdowns: any element with data-until="<ms timestamp>" is updated every second
 * (text = time left); a progress bar with data-from + data-until gets its width set.
 * When one reaches zero the screen re-renders.
 */
export class JournalScreen {
  constructor(game, name, { title, key, wide = false } = {}) {
    this.game = game;
    this.name = name;
    this.opts = {};
    this.refreshOnChange = true;
    this.root = document.createElement('div');
    this.root.className = `cat-overlay eco-overlay eco-${name}`;
    this.root.innerHTML = `
      <div class="cat-book${wide ? '' : ' eco-narrow'}">
        <div class="cat-head">
          <h1>${title}</h1>
          <div class="cat-progress"><div class="txt eco-sub"></div></div>
          <div class="eco-wallet"></div>
          <button class="cat-close">Close (Esc)</button>
        </div>
        <div class="eco-body"></div>
      </div>`;
    document.body.appendChild(this.root);
    this.body = this.root.querySelector('.eco-body');
    this.sub = this.root.querySelector('.eco-sub');
    this.walletEl = this.root.querySelector('.eco-wallet');
    this.root.querySelector('.cat-close').addEventListener('click', () => game.screens.close());
    this.root.addEventListener('mousedown', (e) => { if (e.target === this.root) game.screens.close(); });
    this.body.addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]');
      if (!el || el.disabled) return;
      this.onAction(el.dataset.act, el.dataset);
    });
    game.screens.register(name, this, { key });
  }

  get economy() { return this.game.economy; }
  get isOpen() { return this.root.classList.contains('open'); }

  show(opts = {}) {
    this.opts = opts || {};
    this.message = '';
    this.root.classList.add('open');
    this.render();
  }

  hide() { this.root.classList.remove('open'); }

  render() {
    if (!this.isOpen) return;
    const scroll = this.body.scrollTop;
    this.walletEl.innerHTML = coinHtml(this.economy.wallet.coins);
    this.sub.textContent = this.subtitle();
    this.body.innerHTML = this.html() + (this.message ? `<div class="eco-msg">${this.message}</div>` : '');
    this.body.scrollTop = scroll;
    this.tick();
  }

  tick() {
    const now = Date.now();
    let expired = false;
    this.body.querySelectorAll('[data-until]').forEach((el) => {
      const until = Number(el.dataset.until);
      if (until - now <= 0) expired = true;
      if (el.dataset.from) {
        const from = Number(el.dataset.from);
        el.style.width = `${Math.min(100, Math.max(0, ((now - from) / (until - from)) * 100))}%`;
      } else el.textContent = fmtTime(until - now);
    });
    if (expired && !this._reRendering) { this._reRendering = true; this.render(); this._reRendering = false; }
  }

  // subclasses
  subtitle() { return ''; }
  html() { return ''; }
  onAction() {}
}
