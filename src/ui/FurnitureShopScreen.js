import './home.css';
import { JournalScreen, coinHtml } from './JournalScreen.js';
import { FURNITURE, FURNITURE_CATEGORIES, furnitureById } from '../data/furniture.js';
import { createFurnitureModel } from '../home/furnitureModels.js';
import { getPreview } from './ModelPreview.js';

const LAYER_TEXT = { rug: 'Rug · goes under furniture', object: 'Furniture · stands on the floor', wall: 'Hangs on a wall' };

/** Furniture shop: categories, 3D thumbnails, price, owned count and Buy. Bought items go to storage. */
export class FurnitureShopScreen extends JournalScreen {
  constructor(game) {
    super(game, 'furniture', { title: 'Furniture Shop', wide: true });
    this.cat = 'all';
    this.selected = FURNITURE[0].id;
  }

  get home() { return this.game.home; }

  subtitle() {
    const owned = FURNITURE.filter((f) => this.home.owned(f.id) > 0).length;
    return `${owned} of ${FURNITURE.length} pieces owned · bought furniture waits in your storage until you place it`;
  }

  /** The aquarium and trophy show your catches: rebuild their previews each time. */
  _ctxKey(id) {
    const ctx = this.home.modelContext();
    if (id === 'fish_tank') return `${id}:${ctx.caughtFish.map((f) => f.id).join(',')}`;
    if (id === 'trophy_plaque') return `${id}:${ctx.heaviest?.fish.id || ''}:${ctx.heaviest?.kg?.toFixed(2) || ''}`;
    return id;
  }

  _build(id) { return () => createFurnitureModel(id, this.home.modelContext()); }

  html() {
    const prev = getPreview();
    const tabs = [{ id: 'all', name: 'All' }, ...FURNITURE_CATEGORIES].map((c) =>
      `<button class="hm-tab${this.cat === c.id ? ' on' : ''}" data-act="cat" data-id="${c.id}">${c.name}</button>`).join('');
    const list = FURNITURE.filter((f) => this.cat === 'all' || f.category === this.cat);
    if (!list.some((f) => f.id === this.selected) && list.length) this.selected = list[0].id;
    const cards = list.map((f) => {
      const unlocked = this.home.isUnlocked(f.id);
      const own = this.home.owned(f.id);
      const img = prev.snapshot(this._ctxKey(f.id), this._build(f.id), { w: 240, h: 170 });
      return `<div class="cat-card hm-card${this.selected === f.id ? ' sel' : ''}${unlocked ? '' : ' locked'}" data-act="sel" data-id="${f.id}">
        <img alt="" src="${img}">
        <div class="name">${f.name}</div>
        <div class="meta">${coinHtml(f.price)}${own ? ` · <span class="hm-own">owned ${own}</span>` : ''}${unlocked ? '' : ' · locked'}</div>
      </div>`;
    }).join('');
    const f = furnitureById(this.selected);
    const can = this.home.canBuy(f.id);
    const own = this.home.owned(f.id), stored = this.home.stored(f.id);
    const detail = `
      <div class="view hm-view"></div>
      <h2>${f.name}</h2>
      <div class="rarity" style="color:#8a6d3b">${FURNITURE_CATEGORIES.find((c) => c.id === f.category)?.name || ''} · ${f.footprint[0] * 0.5} × ${f.footprint[1] * 0.5} m</div>
      <div class="blurb">${f.blurb}</div>
      <div class="cat-hint">${LAYER_TEXT[f.layer]}${f.music ? ' · plays Island Radio' : ''}</div>
      <div class="cat-stats">
        <div><span>Price</span><b>${coinHtml(f.price)}</b></div>
        <div><span>Owned</span><b>${own}${own ? ` (${stored} in storage)` : ''}</b></div>
      </div>
      ${can.ok ? `<button class="tk-btn" data-act="buy" data-id="${f.id}">Buy for ${f.price} coins</button>`
        : `<div class="tk-lock"><span class="tk-locktag">${this.home.isUnlocked(f.id) ? 'Not yet' : 'Locked'}</span>${can.reason}</div>`}`;
    return `<div class="hm-tabs">${tabs}</div>
      <div class="hm-split"><div class="cat-grid hm-grid">${cards}</div><div class="cat-detail hm-detail">${detail}</div></div>`;
  }

  render() {
    const gs = this.body.querySelector('.hm-grid')?.scrollTop || 0;
    super.render();
    const grid = this.body.querySelector('.hm-grid');
    if (grid) grid.scrollTop = gs;
    const view = this.body.querySelector('.hm-view');
    if (view && this.isOpen) getPreview().live(this._ctxKey(this.selected), this._build(this.selected), view);
  }

  hide() { super.hide(); getPreview().stopLive(); }

  onAction(act, d) {
    if (act === 'cat') this.cat = d.id;
    else if (act === 'sel') this.selected = d.id;
    else if (act === 'buy') {
      const f = furnitureById(d.id);
      this.message = this.home.buy(d.id) ? `${f.name} is in your storage. Place it at home whenever you like.` : '';
    }
    this.render();
  }
}
