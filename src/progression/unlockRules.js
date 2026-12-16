import { fishById } from '../data/fish.js';
import { rodById } from '../data/gear.js';

/**
 * Evaluates the unlock conditions written in data/unlocks.js.
 *
 * `state` is a small read-only view of the player's progress:
 *   { totalCatches, distinctSpecies, caught(id) -> bool, rodLevel(id) -> number (0 if not owned) }
 */

/** Is the condition met? `null`/`undefined` means "always". */
export function evaluate(cond, state) {
  if (!cond) return true;
  if (cond.all) return cond.all.every((c) => evaluate(c, state));
  if (cond.any) return cond.any.some((c) => evaluate(c, state));
  switch (cond.type) {
    case 'totalCatches': return state.totalCatches >= cond.n;
    case 'speciesCaught': return cond.ids.every((id) => state.caught(id));
    case 'speciesCaughtAny': return cond.ids.filter((id) => state.caught(id)).length >= (cond.n ?? 1);
    case 'distinctSpecies': return state.distinctSpecies >= cond.n;
    case 'rodLevel': return state.rodLevel(cond.rod) >= cond.n;
    default:
      console.warn('Unknown unlock rule', cond);
      return false;
  }
}

const nameOf = (id) => fishById(id)?.name || id;
const listAnd = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** A friendly hint with progress, e.g. "Catch 20 fish (13/20)". For `all`, only what's still missing is listed. */
export function describe(cond, state) {
  if (!cond) return 'Available from the start';
  if (cond.all) {
    const left = cond.all.filter((c) => !evaluate(c, state));
    return (left.length ? left : cond.all).map((c) => describe(c, state)).join(' · ');
  }
  if (cond.any) return cond.any.map((c) => describe(c, state)).join(', or ');
  switch (cond.type) {
    case 'totalCatches':
      return `Catch ${cond.n} fish (${Math.min(state.totalCatches, cond.n)}/${cond.n})`;
    case 'speciesCaught': {
      const have = cond.ids.filter((id) => state.caught(id)).length;
      return `Catch a ${listAnd(cond.ids.map(nameOf))} (${have}/${cond.ids.length})`;
    }
    case 'speciesCaughtAny': {
      const n = cond.n ?? 1;
      const label = cond.label || cond.ids.map(nameOf).join(' or ');
      if (n === 1) return `Catch any ${label}`;
      const have = cond.ids.filter((id) => state.caught(id)).length;
      return `Catch ${n} different ${label} (${Math.min(have, n)}/${n})`;
    }
    case 'distinctSpecies':
      return `Catch ${cond.n} different species (${Math.min(state.distinctSpecies, cond.n)}/${cond.n})`;
    case 'rodLevel': {
      const lvl = state.rodLevel(cond.rod);
      const name = rodById(cond.rod)?.name || cond.rod;
      return `Raise the ${name} to level ${cond.n}${lvl ? ` (now ${lvl})` : ''}`;
    }
    default: return 'Keep fishing';
  }
}
