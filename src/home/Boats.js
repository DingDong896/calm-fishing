import { BOATS, STARTER_BOAT, boatById } from '../data/boats.js';
import { ruleState, evaluateRule, describeRule, ruleProgress } from './homeRules.js';

/**
 * Boat progression: Driftwood Skiff -> Island Runner -> Harbour Cruiser.
 * State: save.data.boats = { owned: [id], equipped: id }. Data in data/boats.js.
 *   game.boats = new Boats(save, economy, progression)
 */
export class Boats {
  constructor(save, economy, progression) {
    this.save = save;
    this.economy = economy;
    this.progression = progression;
    this.listeners = [];
    const b = (save.data.boats ||= { owned: [STARTER_BOAT], equipped: STARTER_BOAT });
    b.owned = Array.isArray(b.owned) ? b.owned.filter((id) => boatById(id)) : [];
    for (const x of BOATS) if (!x.price && !x.requires && !b.owned.includes(x.id)) b.owned.push(x.id);
    if (!b.owned.includes(b.equipped)) b.equipped = b.owned[0] || STARTER_BOAT;
  }

  get data() { return this.save.data.boats; }

  /** [{ ...boat data, owned, unlocked, equipped, hint, progress, canBuy, reason }] */
  get boats() {
    const state = ruleState(this.save, null, this.progression);
    const coins = this.economy.wallet.coins;
    return BOATS.map((b) => {
      const owned = this.isOwned(b.id);
      const unlocked = owned || evaluateRule(b.requires, state);
      const reason = owned ? '' : !unlocked ? describeRule(b.requires, state) : coins < b.price ? `You need ${b.price - coins} more coins` : '';
      return {
        ...b, owned, unlocked, equipped: this.data.equipped === b.id,
        hint: unlocked ? '' : describeRule(b.requires, state),
        progress: owned ? 1 : ruleProgress(b.requires, state),
        canBuy: !owned && unlocked && coins >= b.price,
        reason,
      };
    });
  }

  get ownedBoats() { return BOATS.filter((b) => this.isOwned(b.id)); }
  get equippedBoat() { return boatById(this.data.equipped) || boatById(STARTER_BOAT); }

  isOwned(id) { return this.data.owned.includes(id); }

  buyBoat(id) {
    const b = this.boats.find((x) => x.id === id);
    if (!b?.canBuy) return false;
    if (!this.economy.wallet.spend(b.price)) return false;
    this.save.data.stats.coinsSpent = (this.save.data.stats.coinsSpent || 0) + b.price;
    this.data.owned.push(id);
    this._changed({ type: 'boatBought', id, name: b.name, price: b.price });
    return true;
  }

  equipBoat(id) {
    if (!this.isOwned(id)) return false;
    if (this.data.equipped === id) return true;
    this.data.equipped = id;
    this._changed({ type: 'boatEquipped', id, name: boatById(id).name });
    return true;
  }

  subscribe(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((f) => f !== fn); };
  }

  _changed(ev) {
    this.save.save();
    for (const fn of this.listeners) { try { fn(ev, this); } catch (e) { console.error(e); } }
  }
}
