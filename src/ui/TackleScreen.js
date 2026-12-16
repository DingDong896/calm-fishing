import './catalog.css';
import './tackle.css';
import { RODS } from '../data/gear.js';
import { applyRodUpgrades } from '../data/shop.js';
import { rodArt, reelArt, lineArt, baitArt, boomboxArt, shopBanner } from './gearArt.js';

const STAT_LABELS = { power: 'Power', castDistance: 'Cast', sensitivity: 'Feel' };
const TABS = [
  { id: 'rods', name: 'Rods' },
  { id: 'reel', name: 'Reels' },
  { id: 'line', name: 'Lines' },
  { id: 'bait', name: 'Bait' },
  { id: 'gadget', name: 'Gadgets' },
  { id: 'spots', name: 'Fishing spots' },
];
const RARITY_NAMES = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', legendary: 'Legendary' };

/**
 * Tackle box and tackle shop in one (press T anywhere, or [E] at the Tackle Shop by the market).
 * Tabs: rods (buy, equip, upgrades), reels, lines, bait, fishing spots.
 * Buying goes through game.shop (progression/TackleShop.js). Opened through game.screens.
 */
export class TackleScreen {
  constructor(game) {
    this.game = game;
    this.tab = 'rods';
    this.sel = null;      // rod whose upgrade panel is open
    this.root = document.createElement('div');
    this.root.className = 'cat-overlay tackle-overlay';
    this.root.innerHTML = `
      <div class="cat-book">
        <div class="tk-banner">${shopBanner()}<div class="tk-sign"><b>Tackle Shop</b><span>rods · reels · line · bait · upgrades</span></div></div>
        <div class="cat-head tk-head">
          <div class="cat-progress"><div class="txt"></div></div>
          <div class="tk-coins"></div>
          <button class="cat-close">Close (T)</button>
        </div>
        <div class="tk-tabs">${TABS.map((t) => `<button data-tab="${t.id}">${t.name}</button>`).join('')}</div>
        <div class="tk-body"></div>
        <div class="tk-toast"></div>
      </div>`;
    document.body.appendChild(this.root);
    this.body = this.root.querySelector('.tk-body');
    this.root.querySelector('.cat-close').addEventListener('click', () => this.close());
    this.root.addEventListener('mousedown', (e) => { if (e.target === this.root) this.close(); });
    this.root.querySelector('.tk-tabs').addEventListener('click', (e) => {
      const t = e.target.closest('[data-tab]')?.dataset.tab;
      if (t) { this.tab = t; this.body.scrollTop = 0; this.render(); }
    });
    this.body.addEventListener('click', (e) => this._click(e));

    // T toggles it; the screen manager keeps only one screen open and handles Esc
    game.screens.register('tackle', this, { key: 'KeyT' });
  }

  get isOpen() { return this.root.classList.contains('open'); }
  get shop() { return this.game.shop; }

  open() { this.game.screens.open('tackle'); }
  close() { if (this.isOpen) this.game.screens.close(); }

  /** Called by the screen manager. opts.tab picks a tab. */
  show(opts = {}) {
    if (opts.tab) this.tab = opts.tab;
    this.root.classList.add('open');
    this.render();
  }

  hide() { this.root.classList.remove('open'); }

  _click(e) {
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    const { act, kind, id, up } = b.dataset;
    const shop = this.shop;
    let ok = false, msg = '';
    if (act === 'buyRod') { ok = shop.buyRod(id); msg = ok ? `Bought the ${RODS.find((r) => r.id === id).name}!` : ''; if (ok) shop.equip('rod', id); }
    else if (act === 'equipRod') ok = shop.equip('rod', id);
    else if (act === 'upg') { this.sel = this.sel === id ? null : id; ok = true; }
    else if (act === 'buyUpg') { ok = shop.buyUpgrade(id, up); msg = ok ? 'Upgrade fitted!' : ''; }
    else if (act === 'buy') { ok = shop.buy(kind, id); if (ok) { shop.equip(kind, id); msg = 'Bought and equipped!'; } }
    else if (act === 'equip') ok = shop.equip(kind, id);
    else if (act === 'buyGadget') { ok = shop.buyGadget(id); msg = ok ? 'Bought! Press P outside to put it down' : ''; }
    if (ok) {
      if (msg) { this._toast(msg); this.game.sfx?.chime?.(false, true); }
      this.render();
    }
  }

  _toast(text) {
    const t = this.root.querySelector('.tk-toast');
    t.textContent = text; t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  }

  render() {
    if (!this.shop) return;
    const coins = this.shop.coins;
    this.root.querySelector('.tk-coins').innerHTML = `<span class="tk-coin"></span>${coins.toLocaleString()}`;
    for (const b of this.root.querySelectorAll('.tk-tabs button')) b.classList.toggle('on', b.dataset.tab === this.tab);
    const owned = this.shop.rods.filter((r) => r.owned).length;
    this.root.querySelector('.cat-progress .txt').textContent =
      `${owned} of ${RODS.length} rods · buy gear here or earn rods by fishing`;
    if (this.tab === 'rods') this.body.innerHTML = this._rods();
    else if (this.tab === 'spots') this.body.innerHTML = this._spots();
    else if (this.tab === 'gadget') this.body.innerHTML = this._gadgets();
    else this.body.innerHTML = this._items(this.tab);
  }

  // ------------------------------------------------------------------ rods
  _rods() {
    return `<div class="tk-rods">${this.shop.rods.map(({ spec, info: r, price, owned, canBuy }) => {
      const upg = this.shop.upgradeLevels(spec.id);
      const eff = applyRodUpgrades(spec, upg);
      const maxed = !r.xpToNext;
      const pct = maxed ? 100 : Math.min(100, (r.xp / r.xpToNext) * 100);
      const stats = Object.keys(STAT_LABELS).map((k) => {
        const base = spec.stats[k], v = eff.stats[k];
        return `<div class="tk-stat"><span>${STAT_LABELS[k]}</span>
          <div class="tk-statbar"><div style="width:${Math.min(100, (base / 2.4) * 100)}%"></div><em style="left:${Math.min(100, (base / 2.4) * 100)}%;width:${Math.max(0, Math.min(100, ((v - base) / 2.4) * 100))}%"></em></div></div>`;
      }).join('');
      const upgCount = Object.values(upg).reduce((s, n) => s + n, 0);
      let action;
      if (!owned) {
        action = `<button class="tk-btn buy" data-act="buyRod" data-id="${spec.id}" ${canBuy ? '' : 'disabled'}>Buy · ${price.toLocaleString()}</button>
          <div class="tk-lock"><span class="tk-locktag">or earn it free</span>${r.hint}</div>`;
      } else {
        action = (r.equipped ? '<button class="tk-btn on" disabled>Equipped</button>'
          : `<button class="tk-btn" data-act="equipRod" data-id="${spec.id}">Equip</button>`)
          + `<button class="tk-btn ghost" data-act="upg" data-id="${spec.id}">${this.sel === spec.id ? 'Hide upgrades' : `Upgrades · ${upgCount}/25`}</button>`;
      }
      return `
        <div class="tk-rod${owned ? '' : ' locked'}${r.equipped ? ' equipped' : ''}">
          <div class="tk-pic rod t${spec.tier}">${rodArt(spec)}<span class="tk-stars">${'★'.repeat(spec.tier)}</span></div>
          <div class="tk-main">
            <div class="tk-title"><b>${spec.name}</b><span class="tk-tier">Tier ${spec.tier}</span>${upgCount ? `<span class="tk-upgtag">+${upgCount}</span>` : ''}</div>
            <div class="tk-blurb">${spec.blurb}</div>
            <div class="tk-level">
              <span>Level <b>${owned ? r.level : spec.startLevel}</b> · levels ${spec.startLevel}–${spec.maxLevel}</span>
              <span>${!owned ? '' : maxed ? 'Max level' : `${r.xp} / ${r.xpToNext} XP`}</span>
            </div>
            <div class="tk-xp"><div style="width:${owned ? pct : 0}%"></div></div>
            <div class="tk-stats">${stats}</div>
            ${owned ? `<div class="tk-note">${r.catches} fish caught with this rod</div>` : ''}
          </div>
          <div class="tk-side">${action}</div>
        </div>
        ${owned && this.sel === spec.id ? this._upgrades(spec.id) : ''}`;
    }).join('')}</div>`;
  }

  _upgrades(rodId) {
    return `<div class="tk-upgs">${this.shop.upgrades(rodId).map(({ up, level, max, next, canBuy }) => `
      <div class="tk-upg${level >= max ? ' maxed' : ''}">
        <div class="tk-upgicon">${up.icon}</div>
        <div class="tk-upgmain">
          <b>${up.name}</b><span>${up.blurb}</span>
          <div class="tk-pips">${Array.from({ length: max }, (_, i) => `<i class="${i < level ? 'on' : ''}"></i>`).join('')}</div>
          <small>${level ? up.effect(level) : 'Not fitted yet'}${level < max ? ` → next: ${up.effect(level + 1)}` : ''}</small>
        </div>
        ${next == null ? '<button class="tk-btn on" disabled>Max</button>'
          : `<button class="tk-btn buy" data-act="buyUpg" data-id="${rodId}" data-up="${up.id}" ${canBuy ? '' : 'disabled'}>${next.toLocaleString()}</button>`}
      </div>`).join('')}</div>`;
  }

  // ------------------------------------------------------------------ reels / lines / bait
  _items(kind) {
    const describe = {
      reel: (s) => [['Drag', s.stats.drag, 'less strain on the line'], ['Retrieve', s.stats.retrieve, 'winds in faster']],
      line: (s) => [['Strength', s.stats.strength, 'holds bigger fish'], ['Stealth', 2 - s.stats.visibility, 'fish bite sooner']],
      bait: (s) => [['Speed', s.speed, 'how fast fish find it']],
    }[kind];
    const intro = {
      reel: 'A better reel winds fish in faster and puts less strain on your line.',
      line: 'Stronger line takes more pull before it slips. Clearer line spooks fewer fish.',
      bait: 'Bait decides what comes to look. Fancy bait draws rarer fish.',
    }[kind];
    return `<div class="tk-intro">${intro}</div><div class="tk-items">${this.shop.items(kind).map(({ spec, price, owned, equipped, canBuy }) => {
      const bars = describe(spec).map(([name, v, hint]) => `
        <div class="tk-stat"><span>${name} <em class="tk-hint">${hint}</em></span>
          <div class="tk-statbar"><div style="width:${Math.min(100, (v / 1.6) * 100)}%"></div></div></div>`).join('');
      const attract = kind === 'bait' ? `<div class="tk-attract">${Object.entries(spec.attract).map(([r, v]) =>
        `<span class="r-${r}${v > 1 ? ' up' : v < 1 ? ' down' : ''}">${RARITY_NAMES[r]} ${v === 1 ? 'normal' : `${v > 1 ? '+' : '−'}${Math.round(Math.abs(v - 1) * 100)}%`}</span>`).join('')}</div>` : '';
      const art = { reel: reelArt, line: lineArt, bait: baitArt }[kind](spec);
      const action = equipped ? '<button class="tk-btn on" disabled>Equipped</button>'
        : owned ? `<button class="tk-btn" data-act="equip" data-kind="${kind}" data-id="${spec.id}">Equip</button>`
          : `<button class="tk-btn buy" data-act="buy" data-kind="${kind}" data-id="${spec.id}" ${canBuy ? '' : 'disabled'}>Buy · ${price.toLocaleString()}</button>`;
      return `
        <div class="tk-item${equipped ? ' equipped' : ''}${owned ? '' : ' unowned'}">
          <div class="tk-pic t${spec.tier}">${art}<span class="tk-stars">${'★'.repeat(spec.tier)}</span>${price && !owned ? `<span class="tk-price"><i class="tk-coin"></i>${price.toLocaleString()}</span>` : ''}</div>
          <div class="tk-main">
            <div class="tk-title"><b>${spec.name}</b><span class="tk-tier">Tier ${spec.tier}</span></div>
            ${spec.blurb ? `<div class="tk-blurb">${spec.blurb}</div>` : ''}
            <div class="tk-stats two">${bars}</div>
            ${attract}
          </div>
          <div class="tk-side">${action}</div>
        </div>`;
    }).join('')}</div>`;
  }

  _gadgets() {
    return `<div class="tk-intro">Handy extras for island life.</div><div class="tk-items">${this.shop.gadgets.map(({ spec, price, owned, canBuy }) => `
      <div class="tk-item${owned ? ' equipped' : ' unowned'}">
        <div class="tk-pic t2">${boomboxArt()}${owned ? '' : `<span class="tk-price"><i class="tk-coin"></i>${price.toLocaleString()}</span>`}</div>
        <div class="tk-main">
          <div class="tk-title"><b>${spec.name}</b><span class="tk-tier">Gadget</span></div>
          <div class="tk-blurb">${spec.blurb}</div>
        </div>
        <div class="tk-side">${owned ? '<button class="tk-btn on" disabled>Owned · press P</button>'
          : `<button class="tk-btn buy" data-act="buyGadget" data-id="${spec.id}" ${canBuy ? '' : 'disabled'}>Buy · ${price.toLocaleString()}</button>`}</div>
      </div>`).join('')}</div>`;
  }

  _spots() {
    return `<div class="tk-zones">${this.game.progression.zones.map((z) => `
      <div class="tk-zone${z.unlocked ? '' : ' locked'}">
        <b>${z.name}</b>
        <span>${z.unlocked ? 'Open' : z.hint}</span>
      </div>`).join('')}</div>`;
  }
}
