import { itemById } from '../data/items.js';

/**
 * The bag. Fish are kept one by one (each has its own size and weight);
 * everything else stacks by id. Lives in save.data.inventory:
 *   { nextUid, fish: [{ uid, type:'fish', id, cm, kg, caughtAt }], items: { [itemId]: qty } }
 * Nothing in the bag ever spoils or expires.
 */
export class Inventory {
  constructor(economy) {
    this.economy = economy;
    const d = this.data;
    d.fish = Array.isArray(d.fish) ? d.fish : [];
    d.items = d.items && typeof d.items === 'object' ? d.items : {};
    const maxUid = d.fish.reduce((m, f) => Math.max(m, f.uid || 0), 0);
    if (!(d.nextUid > maxUid)) d.nextUid = maxUid + 1;
  }

  get data() { return this.economy.save.data.inventory; }

  /** Put a caught fish in the bag. Returns the stored item. */
  addFish({ id, cm, kg }) {
    const item = { uid: this.data.nextUid++, type: 'fish', id, cm, kg, caughtAt: Date.now() };
    this.data.fish.push(item);
    this.economy._changed({ type: 'inventory', added: item });
    return item;
  }

  /** Remove fish by uid. Returns the removed items. */
  removeFish(uids) {
    const set = new Set(uids);
    const removed = this.data.fish.filter((f) => set.has(f.uid));
    if (!removed.length) return removed;
    this.data.fish = this.data.fish.filter((f) => !set.has(f.uid));
    this.economy._changed({ type: 'inventory', removed });
    return removed;
  }

  getFish(uid) { return this.data.fish.find((f) => f.uid === uid) || null; }

  /** Add qty of a stackable item. Unknown ids are refused (returns false). */
  add(itemId, qty = 1) {
    qty = Math.floor(qty);
    if (!itemById(itemId) || !(qty > 0)) return false;
    this.data.items[itemId] = (this.data.items[itemId] || 0) + qty;
    this.economy._changed({ type: 'inventory', itemId, qty });
    return true;
  }

  /** Remove qty of a stackable item; false (and nothing removed) if there isn't enough. */
  remove(itemId, qty = 1) {
    qty = Math.floor(qty);
    if (!(qty > 0) || this.count(itemId) < qty) return false;
    const left = this.data.items[itemId] - qty;
    if (left > 0) this.data.items[itemId] = left; else delete this.data.items[itemId];
    this.economy._changed({ type: 'inventory', itemId, qty: -qty });
    return true;
  }

  count(itemId) { return this.data.items[itemId] || 0; }

  /** Fish items in the bag (newest last). */
  fish() { return this.data.fish.slice(); }

  /** Stacked non-fish items: [{ id, qty }]. */
  items() { return Object.entries(this.data.items).filter(([, q]) => q > 0).map(([id, qty]) => ({ id, qty })); }
}
