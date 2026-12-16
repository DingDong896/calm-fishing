import { JournalScreen, coinHtml } from './JournalScreen.js';
import { fishById, formatWeight } from '../data/fish.js';

/** Kitchen fire: every recipe with what it needs, what's missing, and a Cook button. */
export class KitchenScreen extends JournalScreen {
  constructor(game) { super(game, 'kitchen', { title: 'Kitchen Fire', wide: true }); }

  subtitle() {
    const k = this.economy.kitchen;
    const ready = k.recipes.filter((r) => k.canCook(r.id)).length;
    return `${ready} of ${k.recipes.length} recipes ready to cook · ${this.game.save.data.stats.mealsCooked} meals cooked`;
  }

  html() {
    const { kitchen, inventory } = this.economy;
    const wood = inventory.count('wood');
    return `<div class="eco-wood">🪵 ${wood} wood log${wood === 1 ? '' : 's'} · stoke the fire with a log to cook two portions at once</div><div class="eco-recipes">${kitchen.recipes.map((r) => {
      const c = kitchen.check(r.id);
      const uses = c.ok && c.fishUids.length
        ? `<div class="eco-uses">Uses: ${c.fishUids.map((uid) => {
          const f = inventory.getFish(uid); return `${fishById(f.id)?.name} (${formatWeight(f.kg)})`;
        }).join(', ')}</div>` : '';
      return `<div class="eco-recipe${c.ok ? ' ok' : ''}">
        <div class="eco-recipe-head"><span class="eco-dish" style="background:${r.color}"></span>
          <div><b>${r.name}</b><div class="eco-meta">${r.blurb}</div></div>
          <div class="eco-price">${coinHtml(r.price)}</div></div>
        <ul class="eco-ings">${c.lines.map((l) => `
          <li class="${l.ok ? 'have' : 'miss'}"><span>${l.ok ? '✓' : '·'}</span>${l.need > 1 ? `${l.need} × ` : ''}${l.label}
            <em>${l.have}/${l.need}</em></li>`).join('')}</ul>
        ${uses}
        <div class="eco-cookrow">
          <button class="tk-btn" data-act="cook" data-id="${r.id}" ${c.ok ? '' : 'disabled'}>${c.ok ? 'Cook' : 'Missing ingredients'}</button>
          ${c.ok ? `<button class="tk-btn alt" data-act="stoke" data-id="${r.id}" ${wood ? '' : 'disabled'} title="${wood ? 'Uses 1 wood log' : 'Chop a tree or grab driftwood for logs'}">Stoke the fire · ×2 <small>(1 log)</small></button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
  }

  onAction(act, d) {
    if (act !== 'cook' && act !== 'stoke') return;
    const res = this.economy.kitchen.cook(d.id, { stoke: act === 'stoke' });
    this.message = res ? `<b>${res.qty > 1 ? `${res.qty} × ` : ''}${res.name}</b> ${res.qty > 1 ? 'are' : 'is'} ready. In your bag: eat or sell at the market.` : '';
    this.render();
  }
}
