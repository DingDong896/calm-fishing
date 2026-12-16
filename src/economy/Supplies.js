import { SUPPLIES, DELIVERY, supplyById } from '../data/supplies.js';
import { itemById } from '../data/items.js';

/**
 * Supply board + ferry. One order can be on its way at a time.
 * save.data.supplies.order = null | { items: [{ id, qty }], cost, orderedAt, arriveAt }
 * Timing uses real timestamps; an arrived order waits at the dock forever.
 */
export class Supplies {
  constructor(economy) { this.economy = economy; }

  get data() { return this.economy.save.data.supplies; }

  /** Orderable things: [{ id, name, kind, price, blurb, color }]. */
  get catalog() {
    return SUPPLIES.map((s) => {
      const it = itemById(s.id) || {};
      return { id: s.id, name: it.name || s.id, kind: it.kind, price: s.price, blurb: it.blurb || '', color: it.color, bulk: !!s.bulk };
    });
  }

  /** Normalise a cart: [{ id, qty }] or { id: qty } -> merged, valid lines. */
  normalize(cart) {
    const entries = Array.isArray(cart) ? cart.map((l) => [l?.id, l?.qty]) : Object.entries(cart || {});
    const merged = new Map();
    for (const [id, q] of entries) {
      const qty = Math.floor(Number(q));
      if (!supplyById(id) || !(qty > 0)) continue;
      merged.set(id, Math.min(supplyById(id).bulk ? DELIVERY.maxBulk : DELIVERY.maxPerItem, (merged.get(id) || 0) + qty));
    }
    return [...merged].map(([id, qty]) => ({ id, qty }));
  }

  costOf(cart) { return this.normalize(cart).reduce((s, l) => s + supplyById(l.id).price * l.qty, 0); }

  /** How long a cart takes to arrive. */
  travelMs(cart) {
    const lines = this.normalize(cart).length;
    return Math.min(DELIVERY.maxMs, DELIVERY.baseMs + DELIVERY.perItemMs * Math.max(0, lines - 1));
  }

  /** Can a new order be placed right now (nothing on its way or waiting at the dock)? */
  get canOrder() { return !this.data.order; }

  /** Pay for a cart and send the ferry. false if empty, unaffordable, or an order is already out. */
  order(cart, now = Date.now()) {
    const items = this.normalize(cart);
    if (!items.length || this.data.order) return false;
    const cost = this.costOf(items);
    if (!this.economy.wallet.spend(cost)) return false;
    this.data.order = { items, cost, orderedAt: now, arriveAt: now + this.travelMs(items) };
    this.economy.save.data.stats.coinsSpent += cost;
    this.economy._deliveryKnown = 'enRoute';
    this.economy._changed({ type: 'ordered', items, cost, arriveAt: this.data.order.arriveAt });
    return true;
  }

  /** { status: 'none'|'enRoute'|'arrived', etaMs, items } */
  delivery(now = Date.now()) {
    const o = this.data.order;
    if (!o) return { status: 'none', etaMs: 0, items: [] };
    const etaMs = Math.max(0, o.arriveAt - now);
    return { status: etaMs > 0 ? 'enRoute' : 'arrived', etaMs, items: o.items.map((l) => ({ ...l })) };
  }

  /** Pick up an arrived delivery: items go into the bag. Returns the items ([] if nothing is waiting). */
  collect(now = Date.now()) {
    if (this.delivery(now).status !== 'arrived') return [];
    const items = this.data.order.items;
    for (const l of items) this.economy.inventory.add(l.id, l.qty);
    this.data.order = null;
    this.economy._deliveryKnown = 'none';
    this.economy._changed({ type: 'collected', items });
    return items;
  }
}
