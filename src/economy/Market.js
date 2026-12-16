import { fishById } from '../data/fish.js';
import { itemById, FISH_PRICES } from '../data/items.js';

/** The market stall: buys fish (priced by rarity and weight), crops and meals. */
export class Market {
  constructor(economy) { this.economy = economy; }

  /** Coins for one fish item ({ id, kg }). Data: FISH_PRICES in data/items.js. */
  priceOf(fishItem) {
    const species = fishById(fishItem?.id);
    if (!species) return FISH_PRICES.min;
    const p = FISH_PRICES.rarity[species.rarity] || FISH_PRICES.rarity.common;
    const raw = (p.base + p.perKg * (fishItem.kg || 0)) * (species.value ?? 1);
    return Math.max(FISH_PRICES.min, Math.round(raw));
  }

  /** Market price of a stackable item, or null if the stall doesn't buy it. */
  itemPrice(itemId) { return itemById(itemId)?.sellPrice ?? null; }

  /** Sell fish by uid. Returns the coins earned. */
  sellFish(uids) {
    const eco = this.economy;
    const removed = eco.inventory.removeFish(uids);
    if (!removed.length) return 0;
    const coins = removed.reduce((s, f) => s + this.priceOf(f), 0);
    eco.wallet.add(coins);
    const st = eco.save.data.stats;
    st.fishSold += removed.length;
    st.coinsEarned += coins;
    eco._changed({ type: 'sold', what: 'fish', count: removed.length, coins });
    return coins;
  }

  /** Sell every fish in the bag. */
  sellAllFish() { return this.sellFish(this.economy.inventory.fish().map((f) => f.uid)); }

  /** Sell qty of a crop or meal (capped at what you have). Returns the coins earned (0 if not sellable). */
  sellItem(itemId, qty = 1) {
    const eco = this.economy;
    const price = this.itemPrice(itemId);
    qty = Math.min(Math.floor(qty), eco.inventory.count(itemId));
    if (price == null || !(qty > 0)) return 0;
    if (!eco.inventory.remove(itemId, qty)) return 0;
    const coins = price * qty;
    eco.wallet.add(coins);
    eco.save.data.stats.coinsEarned += coins;
    eco._changed({ type: 'sold', what: itemId, count: qty, coins });
    return coins;
  }
}
