import { RECIPES, recipeById } from '../data/recipes.js';
import { fishById, RARITY } from '../data/fish.js';
import { itemById } from '../data/items.js';
import { zoneById } from '../data/unlocks.js';

const RANK = Object.keys(RARITY); // common < uncommon < rare

/** Does a fish item satisfy a recipe's fish requirement? */
export function fishMatches(fishItem, req) {
  const s = fishById(fishItem.id);
  if (!s) return false;
  if (req.id) return s.id === req.id;
  if (req.zone) return s.zones.includes(req.zone);
  if (req.rarity) return req.orBetter ? RANK.indexOf(s.rarity) >= RANK.indexOf(req.rarity) : s.rarity === req.rarity;
  return !!req.any;
}

/** "Any fish", "Sunny Perch", "Any Sunset Cove fish", "An Uncommon fish (or rarer)". */
export function fishLabel(req) {
  if (req.id) return fishById(req.id)?.name || req.id;
  if (req.zone) return `Any ${zoneById(req.zone)?.name || req.zone} fish`;
  if (req.rarity) {
    const l = RARITY[req.rarity]?.label || req.rarity;
    return `${/^[aeiou]/i.test(l) ? 'An' : 'A'} ${l} fish${req.orBetter ? ' (or rarer)' : ''}`;
  }
  return 'Any fish';
}

// most specific requirements claim their fish first, so "any fish" doesn't eat the perch you need
const specificity = (req) => (req.id ? 0 : req.zone ? 1 : req.rarity ? 2 : 3);

/** The kitchen fire: cook meals from fish and crops, and eat them. */
export class Kitchen {
  constructor(economy) { this.economy = economy; }

  get recipes() { return RECIPES; }

  /**
   * What a recipe needs and what you have:
   * { ok, fishUids, lines: [{ label, have, need, ok, kind: 'fish'|'item', itemId? }] }
   * fishUids = the fish that would be used (always the least valuable that fit).
   */
  check(recipeId) {
    const r = recipeById(recipeId);
    if (!r) return { ok: false, fishUids: [], lines: [] };
    const inv = this.economy.inventory, market = this.economy.market;
    const pool = inv.fish().sort((a, b) => market.priceOf(a) - market.priceOf(b));
    const used = new Set();
    const lineOf = new Map();
    const fishReqs = r.ingredients.filter((g) => g.fish).sort((a, b) => specificity(a.fish) - specificity(b.fish));
    for (const g of fishReqs) {
      const picked = pool.filter((f) => !used.has(f.uid) && fishMatches(f, g.fish)).slice(0, g.qty);
      picked.forEach((f) => used.add(f.uid));
      lineOf.set(g, { kind: 'fish', label: fishLabel(g.fish), have: picked.length, need: g.qty, ok: picked.length >= g.qty });
    }
    for (const g of r.ingredients.filter((x) => x.item)) {
      const have = inv.count(g.item);
      lineOf.set(g, { kind: 'item', itemId: g.item, label: itemById(g.item)?.name || g.item, have: Math.min(have, g.qty), need: g.qty, ok: have >= g.qty });
    }
    const lines = r.ingredients.map((g) => lineOf.get(g)); // keep the recipe's own order
    return { ok: lines.every((l) => l.ok), fishUids: [...used], lines };
  }

  canCook(recipeId) { return this.check(recipeId).ok; }

  /**
   * Cook a meal: uses the ingredients and puts the meal in the bag. Returns { id, qty, name } or null.
   * stoke: feed the fire a wood log first, and it cooks two portions instead of one.
   */
  cook(recipeId, { stoke = false } = {}) {
    const r = recipeById(recipeId);
    const plan = this.check(recipeId);
    if (!r || !plan.ok) return null;
    const eco = this.economy;
    const stoked = stoke && eco.inventory.count('wood') >= 1;
    eco.inventory.removeFish(plan.fishUids);
    for (const g of r.ingredients) if (g.item) eco.inventory.remove(g.item, g.qty);
    if (stoked) eco.inventory.remove('wood', 1);
    const qty = stoked ? 2 : 1;
    eco.inventory.add(r.id, qty);
    eco.save.data.stats.mealsCooked += qty;
    const result = { id: r.id, qty, name: r.name, stoked };
    eco._changed({ type: 'cooked', recipeId: r.id, name: r.name, qty });
    return result;
  }

  /** Eat a meal from the bag. Returns { id, name, message } or null if you don't have one. */
  eat(mealId) {
    const item = itemById(mealId);
    const eco = this.economy;
    if (!item || item.kind !== 'meal' || !eco.inventory.remove(mealId, 1)) return null;
    eco.save.data.stats.mealsEaten++;
    const result = { id: mealId, name: item.name, message: item.eat };
    eco._changed({ type: 'eaten', ...result });
    return result;
  }
}
