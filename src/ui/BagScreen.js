import { JournalScreen, fishRowHtml, swatch, coinHtml } from './JournalScreen.js';
import { itemById } from '../data/items.js';

const KIND_TITLES = { meal: 'Meals', crop: 'Produce', seed: 'Seeds', pantry: 'Pantry', material: 'Materials' };

/** The bag (I key): caught fish with weight and value, stacked items, and eating meals. */
export class BagScreen extends JournalScreen {
  constructor(game) { super(game, 'bag', { title: 'Your Bag', key: 'KeyI' }); }

  subtitle() {
    const inv = this.economy.inventory;
    const n = inv.items().reduce((s, x) => s + x.qty, 0);
    return `${inv.fish().length} fish · ${n} other items · nothing in here ever spoils`;
  }

  html() {
    const { inventory: inv, market } = this.economy;
    const fish = inv.fish().sort((a, b) => market.priceOf(b) - market.priceOf(a));
    const total = fish.reduce((s, f) => s + market.priceOf(f), 0);
    let out = `<section><h3>Fish <span class="eco-h-note">worth ${coinHtml(total)} at the market</span></h3>`;
    out += fish.length ? `<div class="eco-list">${fish.map((f) => fishRowHtml(f, market.priceOf(f))).join('')}</div>`
      : '<div class="eco-empty">No fish yet. Catches go straight into your bag.</div>';
    out += '</section>';

    const groups = {};
    for (const s of inv.items()) {
      const it = itemById(s.id);
      if (!it) continue;
      (groups[it.kind] ||= []).push({ ...s, it });
    }
    for (const kind of ['meal', 'crop', 'seed', 'pantry', 'material']) {
      const list = groups[kind];
      if (!list?.length) continue;
      out += `<section><h3>${KIND_TITLES[kind]}</h3><div class="eco-list">${list.map(({ id, qty, it }) => `
        <div class="eco-row">${swatch(it.color)}
          <div class="eco-main"><b>${it.name} <span class="eco-qty">× ${qty}</span></b><span class="eco-meta">${it.blurb || ''}</span></div>
          ${it.sellPrice != null ? `<div class="eco-price">${coinHtml(it.sellPrice)}<small>each</small></div>` : '<div class="eco-price"></div>'}
          ${kind === 'meal' ? `<button class="tk-btn" data-act="eat" data-id="${id}">Eat</button>` : ''}
        </div>`).join('')}</div></section>`;
    }
    if (!Object.keys(groups).length) out += '<section><div class="eco-empty">No produce, seeds or meals yet.</div></section>';
    return out;
  }

  onAction(act, d) {
    if (act === 'eat') {
      const r = this.economy.eat(d.id);
      this.message = r ? `<b>${r.name}.</b> ${r.message}` : '';
      this.render();
    }
  }
}
