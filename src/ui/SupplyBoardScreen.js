import { JournalScreen, swatch, coinHtml, fmtTime, itemName } from './JournalScreen.js';
import { DELIVERY } from '../data/supplies.js';

/** Supply board: pick supplies into a cart, order them, and watch the ferry's countdown. */
export class SupplyBoardScreen extends JournalScreen {
  constructor(game) {
    super(game, 'supplies', { title: 'Supply Board' });
    this.cart = {}; // id -> qty, kept while the game runs
  }

  subtitle() { return 'The ferry brings orders from the mainland. Nothing you order ever goes off.'; }

  html() {
    const sup = this.economy.supplies;
    const coins = this.economy.wallet.coins;
    const d = sup.delivery();
    let status;
    if (d.status === 'enRoute') {
      const o = this.game.save.data.supplies.order;
      status = `<div class="eco-status ferry"><b>Ferry on its way</b> · arrives in <span data-until="${o.arriveAt}">${fmtTime(d.etaMs)}</span>
        <div class="eco-prog"><div data-from="${o.orderedAt}" data-until="${o.arriveAt}"></div></div>
        <div class="eco-meta">${d.items.map((l) => `${l.qty} × ${itemName(l.id)}`).join(', ')}</div></div>`;
    } else if (d.status === 'arrived') {
      status = `<div class="eco-status arrived"><b>Your supplies are waiting at the dock.</b> Walk over to the ferry to pick them up.
        <div class="eco-meta">${d.items.map((l) => `${l.qty} × ${itemName(l.id)}`).join(', ')}</div></div>`;
    } else {
      status = `<div class="eco-status">No order out. A delivery takes about ${Math.round(sup.travelMs(this.cart) / 1000)} seconds.</div>`;
    }

    const total = sup.costOf(this.cart);
    const lines = sup.normalize(this.cart);
    const row = (s) => {
      const q = this.cart[s.id] || 0;
      return `<div class="eco-row">${swatch(s.color)}
        <div class="eco-main"><b>${s.name}</b><span class="eco-meta">${s.blurb} · you have ${this.economy.inventory.count(s.id)}</span></div>
        <div class="eco-price">${coinHtml(s.price)}</div>
        <div class="eco-stepper">
          ${s.bulk ? `<button data-act="dec10" data-id="${s.id}" ${q ? '' : 'disabled'}>−10</button>` : ''}
          <button data-act="dec" data-id="${s.id}" ${q ? '' : 'disabled'}>−</button><span>${q}</span>
          <button data-act="inc" data-id="${s.id}">+</button>
          ${s.bulk ? `<button data-act="inc10" data-id="${s.id}">+10</button>` : ''}</div>
      </div>`;
    };
    const cat = sup.catalog;
    const rows = cat.filter((s) => !s.bulk).map(row).join('');
    const build = cat.filter((s) => s.bulk).map(row).join('');
    const why = !sup.canOrder ? 'One order at a time: wait for the ferry'
      : !lines.length ? 'Your cart is empty'
        : total > coins ? `You need ${total - coins} more coins` : '';
    return `${status}
      <section><h3>Building materials</h3><div class="eco-meta">For free building: press B by your cottage to build walls, floors and roofs.</div><div class="eco-list">${build}</div></section>
      <section><h3>Garden and kitchen</h3><div class="eco-list">${rows}</div></section>
      <div class="eco-bar cart"><span>Cart: ${lines.length ? lines.map((l) => `${l.qty} × ${itemName(l.id)}`).join(', ') : 'empty'}
        · total ${coinHtml(total)}</span>
        <span>${why ? `<span class="eco-why">${why}</span>` : ''}
          <button class="tk-btn" data-act="order" ${why ? 'disabled' : ''}>Order</button></span></div>`;
  }

  onAction(act, d) {
    const max = this.economy.supplies.catalog.find((s) => s.id === d.id)?.bulk ? DELIVERY.maxBulk : DELIVERY.maxPerItem;
    const step = { inc: 1, inc10: 10, dec: -1, dec10: -10 }[act];
    if (step) {
      this.cart[d.id] = Math.max(0, Math.min(max, (this.cart[d.id] || 0) + step));
      if (!this.cart[d.id]) delete this.cart[d.id];
    }
    else if (act === 'order') {
      if (this.economy.supplies.order(this.cart)) { this.cart = {}; this.message = 'Order sent. Listen for the ferry horn.'; }
    }
    this.render();
  }
}
