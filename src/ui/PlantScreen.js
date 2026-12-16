import { JournalScreen, swatch, fmtTime } from './JournalScreen.js';
import { CROPS, cropById } from '../data/crops.js';

const STAGE_NAMES = ['Just planted', 'Sprouting', 'Growing strong', 'Ready to harvest'];

/** One garden plot (opened with { plot: i }): choose a seed to plant, watch it grow, or harvest it. */
export class PlantScreen extends JournalScreen {
  constructor(game) { super(game, 'plant', { title: 'Garden Plot' }); }

  get plot() { return Math.max(0, Math.floor(this.opts.plot ?? 0)); }

  subtitle() { return `Plot ${this.plot + 1} of ${this.economy.farm.plots} · crops never wilt, take your time`; }

  html() {
    const { farm, inventory } = this.economy;
    const st = farm.plotState(this.plot);
    const crop = cropById(st.cropId);
    if (crop && st.ready) {
      return `<div class="eco-plot ready">${swatch(crop.colors.root)}
        <div><b>${crop.name}</b><div class="eco-meta">${STAGE_NAMES[3]} · ${crop.yield} ${crop.plural}</div></div>
        <button class="tk-btn" data-act="harvest">Harvest</button></div>`;
    }
    if (crop) {
      const p = this.game.save.data.farm.plots[this.plot];
      const until = p.plantedAt + crop.growMs;
      return `<div class="eco-plot">${swatch(crop.colors.leaf)}
        <div style="flex:1"><b>${crop.name}</b> <span class="eco-meta">${STAGE_NAMES[st.stage]}</span>
          <div class="eco-prog"><div data-from="${p.plantedAt}" data-until="${until}"></div></div>
          <div class="eco-meta">Ready in <span data-until="${until}">${fmtTime(st.msLeft)}</span>. It keeps growing while you're away.</div></div></div>`;
    }
    const seeds = CROPS.map((c) => {
      const n = inventory.count(c.seed);
      return `<div class="eco-row">${swatch(c.colors.root)}
        <div class="eco-main"><b>${c.name}</b><span class="eco-meta">${c.blurb} Ready in ${fmtTime(c.growMs)} · gives ${c.yield}</span></div>
        <div class="eco-price"><small>${n} seed${n === 1 ? '' : 's'}</small></div>
        <button class="tk-btn small" data-act="plant" data-id="${c.id}" ${n ? '' : 'disabled'}>Plant</button></div>`;
    }).join('');
    const none = CROPS.every((c) => !inventory.count(c.seed))
      ? '<div class="eco-empty">No seeds in your bag. Order some at the supply board.</div>' : '';
    return `<section><h3>This plot is empty. Plant something?</h3><div class="eco-list">${seeds}</div>${none}</section>`;
  }

  onAction(act, d) {
    const farm = this.economy.farm;
    if (act === 'plant' && farm.plant(this.plot, d.id)) { this.game.screens.close(); return; }
    if (act === 'harvest') {
      const r = farm.harvest(this.plot);
      this.message = r ? `Harvested ${r.qty} ${cropById(r.cropId).plural}. The plot is free again.` : '';
    }
    this.render();
  }
}
