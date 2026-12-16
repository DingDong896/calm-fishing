import { Spray } from '../fx/Spray.js';

/**
 * Splashes on the water: the lure landing, strikes, leaps, the fish lifted out, a boat bumping.
 * burst(at, count, strength) throws droplets up and out; a few big drops with a soft mist among them.
 * The droplets are fx/Spray.js streaks (fading, falling back into the real swell); how many
 * follows the `effects` setting.
 */
export class Splash {
  constructor(scene, max = 160) {
    this.drops = new Spray(scene, { max, size: 0.04, drag: 0.5, life: 1.5, stretch: 0.045 });
    this.mist = new Spray(scene, { max: Math.ceil(max / 3), size: 0.26, drag: 2.2, life: 0.9, opacity: 0.3, stretch: 0.08, sheet: 1, soft: 0.75 });
  }

  burst(at, count = 14, strength = 1) {
    this.drops.burst(at, count, strength);
    this.mist.burst(at, Math.max(1, count / 4), strength * 0.55);
  }

  update(dt, t) {
    this.drops.update(dt, t);
    this.mist.update(dt, t);
  }
}
