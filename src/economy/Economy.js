import { Inventory } from './Inventory.js';
import { Wallet } from './Wallet.js';
import { Market } from './Market.js';
import { Farm } from './Farm.js';
import { Kitchen } from './Kitchen.js';
import { Supplies } from './Supplies.js';

/**
 * Phase 2 economy: bag, coins, market, garden, kitchen and the supply ferry.
 * All state lives in the save (see SaveGame.js); all numbers live in data/
 * (items.js, crops.js, recipes.js, supplies.js). Calm rules: nothing wilts,
 * spoils or expires, and every timer uses real timestamps.
 *
 *   game.economy = new Economy(save, catalog, progression)
 *   economy.subscribe((event) => ...)   // any change; event.type says what
 *   economy.update(now)                 // call every frame or second: fires
 *                                       // 'cropReady' and 'deliveryArrived'
 */
export class Economy {
  constructor(save, catalog, progression) {
    this.save = save;
    this.catalog = catalog;
    this.progression = progression;
    this.listeners = [];
    this._readyKnown = null;    // per plot: ready already announced? (set on first update)
    this._deliveryKnown = null; // last delivery status seen by update()

    this.inventory = new Inventory(this);
    this.wallet = new Wallet(this);
    this.market = new Market(this);
    this.farm = new Farm(this);
    this.kitchen = new Kitchen(this);
    this.supplies = new Supplies(this);
  }

  /** fn(event) on any change. Returns an unsubscribe function. */
  subscribe(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((f) => f !== fn); };
  }

  /** Eat a meal (same as kitchen.eat). */
  eat(mealId) { return this.kitchen.eat(mealId); }

  /**
   * Timed changes. Crops becoming ready fire { type: 'cropReady', plot, cropId };
   * the ferry reaching the dock fires { type: 'deliveryArrived', items }.
   * On the very first call, crops that ripened while the game was closed are noted
   * quietly (one 'cropsReadyOnLoad' event with the count), and a ferry that's
   * already waiting is announced.
   */
  update(now = Date.now()) {
    const first = this._readyKnown == null;
    if (first) this._readyKnown = [];
    let readyOnLoad = 0;
    for (let i = 0; i < this.farm.plots; i++) {
      const st = this.farm.plotState(i, now);
      if (st.ready && !this._readyKnown[i]) {
        this._readyKnown[i] = true;
        if (first) readyOnLoad++;
        else this._emit({ type: 'cropReady', plot: i, cropId: st.cropId });
      } else if (!st.ready) this._readyKnown[i] = false;
    }
    if (readyOnLoad) this._emit({ type: 'cropsReadyOnLoad', count: readyOnLoad });

    const d = this.supplies.delivery(now);
    if (d.status === 'arrived' && this._deliveryKnown !== 'arrived') {
      this._emit({ type: 'deliveryArrived', items: d.items });
    }
    this._deliveryKnown = d.status;
  }

  /** Internal: something changed. Saves and tells listeners. */
  _changed(event) {
    this.save.save();
    this._emit(event);
  }

  _emit(event) {
    for (const fn of this.listeners) {
      try { fn(event, this); } catch (e) { console.error(e); }
    }
  }
}
