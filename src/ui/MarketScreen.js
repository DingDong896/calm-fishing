import { JournalScreen, fishRowHtml, swatch, coinHtml } from './JournalScreen.js';
import { itemById } from '../data/items.js';

/** Market stall: sell fish one by one or all at once, and sell produce and meals. */
export class MarketScreen extends JournalScreen {
  constructor(game) { super(game, 'market', { title: 'Market Stall' }); }

  subtitle() {
    const st = this.game.save.data.stats;
    return `${st.fishSold} fish sold · ${st.coinsEarned} coins earned so far`;
  }

  html() {
    const { inventory: inv, market } = this.economy;
    const fish = inv.fish().sort((a, b) => market.priceOf(b) - market.priceOf(a));
    const total = fish.reduce((s, f) => s + market.priceOf(f), 0);
    let out = `<section><h3>Fish</h3>`;
    if (fish.length) {
      out += `<div class="eco-bar"><span>${fish.length} fish in your bag</span>
        <button class="tk-btn" data-act="sellAllFish">Sell all for ${total} coins</button></div>
        <div class="eco-list">${fish.map((f) => fishRowHtml(f, market.priceOf(f),
          `<button class="tk-btn small" data-act="sellFish" data-uid="${f.uid}">Sell</button>`)).join('')}</div>`;
    } else out += '<div class="eco-empty">No fish to sell. Come back after a few casts.</div>';
    out += '</section>';

    const goods = inv.items().map((s) => ({ ...s, it: itemById(s.id) })).filter((x) => x.it && x.it.sellPrice != null)
      .sort((a, b) => (a.it.kind === b.it.kind ? 0 : a.it.kind === 'meal' ? -1 : 1));
    out += '<section><h3>Produce &amp; meals</h3>';
    out += goods.length ? `<div class="eco-list">${goods.map(({ id, qty, it }) => `
      <div class="eco-row">${swatch(it.color)}
        <div class="eco-main"><b>${it.name} <span class="eco-qty">× ${qty}</span></b><span class="eco-meta">${it.kind === 'meal' ? 'Meal' : it.kind === 'material' ? 'Material' : 'Produce'}</span></div>
        <div class="eco-price">${coinHtml(it.sellPrice)}<small>each</small></div>
        <button class="tk-btn small" data-act="sellItem" data-id="${id}" data-qty="1">Sell 1</button>
        ${qty > 1 ? `<button class="tk-btn small alt" data-act="sellItem" data-id="${id}" data-qty="${qty}">All (${qty * it.sellPrice})</button>` : ''}
      </div>`).join('')}</div>`
      : '<div class="eco-empty">Nothing to sell yet. Grow crops in the garden or cook meals at the fire.</div>';
    out += '</section>';
    return out;
  }

  onAction(act, d) {
    const m = this.economy.market;
    let coins = 0;
    if (act === 'sellFish') coins = m.sellFish([Number(d.uid)]);
    else if (act === 'sellAllFish') coins = m.sellAllFish();
    else if (act === 'sellItem') coins = m.sellItem(d.id, Number(d.qty));
    this.message = coins ? `Sold for <b>${coins}</b> coins. Thank you kindly!` : '';
    this.render();
  }
}
