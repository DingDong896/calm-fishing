import { CROPS, FARM, cropById } from '../data/crops.js';

/**
 * Garden plots. save.data.farm.plots[i] = { cropId: null | id, plantedAt: ms }.
 * Growth is worked out from timestamps, so it continues while the game is closed.
 * Crops never wilt: once ready they stay ready until harvested.
 */
export class Farm {
  constructor(economy) {
    this.economy = economy;
    const plots = this.data.plots;
    while (plots.length < FARM.plots) plots.push({ cropId: null, plantedAt: 0 });
  }

  get data() { return this.economy.save.data.farm; }

  get plots() { return Math.max(FARM.plots, this.data.plots.length); }

  get crops() { return CROPS; }

  /** { cropId, stage: 0..3, progress: 0..1, ready, msLeft } */
  plotState(i, now = Date.now()) {
    const p = this.data.plots[i];
    const crop = p && cropById(p.cropId);
    if (!crop) return { cropId: null, stage: 0, progress: 0, ready: false, msLeft: 0 };
    const progress = Math.min(1, Math.max(0, (now - p.plantedAt) / crop.growMs));
    const ready = progress >= 1;
    const stage = ready ? FARM.stages : Math.min(FARM.stages - 1, Math.floor(progress * FARM.stages));
    return { cropId: crop.id, stage, progress, ready, msLeft: ready ? 0 : Math.ceil(crop.growMs - (now - p.plantedAt)) };
  }

  /** Plant a crop in an empty plot, using one of its seeds. */
  plant(i, cropId, now = Date.now()) {
    const crop = cropById(cropId);
    const p = this.data.plots[i];
    if (!crop || !p || p.cropId) return false;
    if (!this.economy.inventory.remove(crop.seed, 1)) return false;
    p.cropId = crop.id;
    p.plantedAt = now;
    this.economy._changed({ type: 'planted', plot: i, cropId: crop.id });
    return true;
  }

  /** Harvest a ready plot: crops go into the bag and the plot is free again. */
  harvest(i, now = Date.now()) {
    const st = this.plotState(i, now);
    if (!st.ready) return null;
    const crop = cropById(st.cropId);
    const p = this.data.plots[i];
    p.cropId = null;
    p.plantedAt = 0;
    this.economy.inventory.add(crop.id, crop.yield);
    this.economy.save.data.stats.cropsHarvested += crop.yield;
    if (this.economy._readyKnown) this.economy._readyKnown[i] = false;
    const result = { cropId: crop.id, qty: crop.yield };
    this.economy._changed({ type: 'harvested', plot: i, ...result });
    return result;
  }
}
