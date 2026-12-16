/**
 * Catalog of every species caught: times caught, heaviest and longest, and when.
 * The data lives in the save file (save.data.catalog), so it is saved with
 * everything else.
 */
export class Catalog {
  constructor(save) { this.save = save; }

  get entries() { return this.save.data.catalog; }

  /**
   * Record a catch.
   * @returns {{isNew:boolean, isRecord:boolean, isLongest:boolean}}
   *   isRecord = new personal best weight (the headline record); isLongest = new best length
   */
  record(fishId, cm, kg) {
    const now = Date.now();
    let e = this.entries[fishId];
    const isNew = !e;
    let isRecord = false, isLongest = false;
    if (isNew) {
      e = this.entries[fishId] = { count: 0, bestKg: kg, bestCm: cm, first: now, last: now };
    } else {
      if (kg > e.bestKg) { e.bestKg = kg; isRecord = true; }
      if (cm > e.bestCm) { e.bestCm = cm; isLongest = true; }
    }
    e.count++;
    e.last = now;
    this.save.data.stats.totalCatches++;
    this.save.save();
    return { isNew, isRecord, isLongest };
  }

  get(fishId) { return this.entries[fishId] || null; }
  has(fishId) { return !!this.entries[fishId]; }
  get speciesCaught() { return Object.keys(this.entries).length; }
  get totalCaught() { return this.save.data.stats.totalCatches; }
}
