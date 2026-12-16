import { DOCK_STAGES, dockStage } from '../data/dock.js';
import { ruleState, evaluateRule, describeRule, ruleProgress } from './homeRules.js';

/**
 * Dock upgrades: Little Dock (1) -> Fishing Pier (2) -> Harbour (3).
 * State: save.data.dock = { level }. Costs and requirements live in data/dock.js.
 */
export class DockUpgrades {
  constructor(save, economy, progression) {
    this.save = save;
    this.economy = economy;
    this.progression = progression;
    this.listeners = [];
    const max = DOCK_STAGES[DOCK_STAGES.length - 1].level;
    const lv = Math.floor(this.save.data.dock?.level) || 1;
    this.save.data.dock = { ...this.save.data.dock, level: Math.min(max, Math.max(1, lv)) };
  }

  get level() { return this.save.data.dock.level; }
  get stages() { return DOCK_STAGES; }
  get maxLevel() { return DOCK_STAGES[DOCK_STAGES.length - 1].level; }

  stage(level) { return dockStage(level); }
  get current() { return dockStage(this.level); }

  /** { level, name, cost, requirementHint, canUpgrade, requirementsMet, progress } or null at max. */
  get next() {
    const s = dockStage(this.level + 1);
    if (!s) return null;
    const state = ruleState(this.save, null, this.progression);
    const requirementsMet = evaluateRule(s.requires, state);
    const coins = this.economy.wallet.coins;
    return {
      level: s.level, name: s.name, cost: s.cost,
      requirementHint: requirementsMet ? (coins >= s.cost ? 'Ready to build!' : `Save up ${s.cost - coins} more coins`) : describeRule(s.requires, state),
      requirementsMet,
      progress: ruleProgress(s.requires, state),
      canUpgrade: requirementsMet && coins >= s.cost,
    };
  }

  /** Requirement lines for a stage: [{ text, ok }] (for the dock screen). */
  requirementLines(level) {
    const s = dockStage(level);
    if (!s?.requires) return [];
    const state = ruleState(this.save, null, this.progression);
    const parts = s.requires.all || [s.requires];
    return parts.map((r) => ({ text: describeRule(r, state), ok: evaluateRule(r, state) }));
  }

  upgrade() {
    const n = this.next;
    if (!n?.canUpgrade) return false;
    if (!this.economy.wallet.spend(n.cost)) return false;
    this.save.data.stats.coinsSpent = (this.save.data.stats.coinsSpent || 0) + n.cost;
    this.save.data.dock.level = n.level;
    this.save.save();
    const ev = { type: 'dockUpgraded', level: n.level, name: n.name };
    for (const fn of this.listeners) { try { fn(ev, this); } catch (e) { console.error(e); } }
    return true;
  }

  subscribe(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((f) => f !== fn); };
  }
}
