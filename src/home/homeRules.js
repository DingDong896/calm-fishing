import { evaluate as baseEvaluate, describe as baseDescribe } from '../progression/unlockRules.js';

/**
 * Unlock rules for furniture and dock stages. Same format as data/unlocks.js
 * (single rule, { all: [...] } or { any: [...] }), with a few extra rule types
 * that read the save's stats:
 *   { type: 'mealsCooked', n }  { type: 'fishSold', n }  { type: 'coinsEarned', n }
 *   { type: 'cropsHarvested', n }  { type: 'dockLevel', n }
 * Everything else is handed to progression/unlockRules.js.
 */
const STAT_RULES = {
  mealsCooked: (n) => `Cook ${n} meal${n === 1 ? '' : 's'}`,
  fishSold: (n) => `Sell ${n} fish`,
  coinsEarned: (n) => `Earn ${n} coins at the market`,
  cropsHarvested: (n) => `Harvest ${n} crops`,
};

/** Progress view used by the rules. */
export function ruleState(save, catalog, progression) {
  const data = save.data;
  const cat = data.catalog || {};
  return {
    totalCatches: data.stats?.totalCatches || 0,
    distinctSpecies: Object.keys(cat).length,
    caught: (id) => !!cat[id],
    rodLevel: (id) => (progression?.isRodUnlocked?.(id) ? progression.rodInfo(id)?.level || 0 : (id === 'willow' ? 1 : 0)),
    stat: (k) => data.stats?.[k] || 0,
    dockLevel: data.dock?.level || 1,
  };
}

export function evaluateRule(cond, state) {
  if (!cond) return true;
  if (cond.all) return cond.all.every((c) => evaluateRule(c, state));
  if (cond.any) return cond.any.some((c) => evaluateRule(c, state));
  if (STAT_RULES[cond.type]) return state.stat(cond.type) >= cond.n;
  if (cond.type === 'dockLevel') return state.dockLevel >= cond.n;
  return baseEvaluate(cond, state);
}

/** Friendly hint with progress, e.g. "Cook 3 meals (1/3)". For `all`, only what's missing is listed. */
export function describeRule(cond, state) {
  if (!cond) return '';
  if (cond.all) {
    const left = cond.all.filter((c) => !evaluateRule(c, state));
    return (left.length ? left : cond.all).map((c) => describeRule(c, state)).join(' · ');
  }
  if (cond.any) return cond.any.map((c) => describeRule(c, state)).join(', or ');
  if (STAT_RULES[cond.type]) return `${STAT_RULES[cond.type](cond.n)} (${Math.min(state.stat(cond.type), cond.n)}/${cond.n})`;
  if (cond.type === 'dockLevel') return `Upgrade the dock to stage ${cond.n}`;
  return baseDescribe(cond, state);
}

/** 0..1 progress for a progress bar (average over the parts of an `all`). */
export function ruleProgress(cond, state) {
  if (!cond) return 1;
  if (cond.all) return cond.all.reduce((s, c) => s + ruleProgress(c, state), 0) / cond.all.length;
  if (cond.any) return Math.max(...cond.any.map((c) => ruleProgress(c, state)));
  const frac = (have, n) => Math.min(1, have / Math.max(1, n));
  switch (cond.type) {
    case 'totalCatches': return frac(state.totalCatches, cond.n);
    case 'distinctSpecies': return frac(state.distinctSpecies, cond.n);
    case 'rodLevel': return frac(state.rodLevel(cond.rod), cond.n);
    case 'speciesCaught': return frac(cond.ids.filter((id) => state.caught(id)).length, cond.ids.length);
    case 'speciesCaughtAny': return frac(cond.ids.filter((id) => state.caught(id)).length, cond.n ?? 1);
    case 'dockLevel': return frac(state.dockLevel, cond.n);
    default: return STAT_RULES[cond.type] ? frac(state.stat(cond.type), cond.n) : (evaluateRule(cond, state) ? 1 : 0);
  }
}
