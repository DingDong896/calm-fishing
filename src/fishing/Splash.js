import { Spray } from '../fx/Spray.js';

/**
 * Splashes on the water: the lure landing, strikes, leaps, the fish lifted out, a boat bumping.
 * burst(at, count, strength) throws droplets up and out; a few big drops with a soft mist among them.
 * The droplets are fx/Spray.js streaks (fading, falling back into the real swell); how many
 * follows the `effects` setting.
 *
 * Motion events (called by the float and line, Bobber.js) and the hook for extra visuals:
 *   landing(at, speed)          the float hits the water at the end of a cast (speed m/s)
 *   dunk(at, strength)          the float is pulled under (nibble 0.3, bite 1)
 *   cut(at, dir, speed, dt)     the line or float slicing through the surface (fight drag, retrieve glide):
 *                               call every frame while it happens; dir {x, z} is the way it moves
 *   on(kind, fn)                register an extra visual for 'burst' | 'landing' | 'dunk' | 'cut' (rings, foam,
 *                               wakes...): fn gets the same arguments. Returns a function that removes it.
 * The built-in drops stay; registered effects are drawn on top.
 */
export class Splash {
  constructor(scene, max = 160) {
    this.drops = new Spray(scene, { max, size: 0.04, drag: 0.5, life: 1.5, stretch: 0.045 });
    this.mist = new Spray(scene, { max: Math.ceil(max / 3), size: 0.26, drag: 2.2, life: 0.9, opacity: 0.3, stretch: 0.08, sheet: 1, soft: 0.75 });
    this._fx = { burst: [], landing: [], dunk: [], cut: [] };
    this._cutAcc = 0;
    this._at = { x: 0, y: 0, z: 0 };
  }

  on(kind, fn) {
    const list = this._fx[kind];
    if (!list) throw new Error(`Splash.on: unknown kind ${kind}`);
    list.push(fn);
    return () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
  }

  _emit(kind, a, b, c, d) { const l = this._fx[kind]; for (let i = 0; i < l.length; i++) l[i](a, b, c, d); }

  burst(at, count = 14, strength = 1) {
    this.drops.burst(at, count, strength);
    this.mist.burst(at, Math.max(1, count / 4), strength * 0.55);
    this._emit('burst', at, count, strength);
  }

  /** The float landing. A soft cast plops; a long one slaps. No drops of its own when the caller bursts too. */
  landing(at, speed = 6, drops = false) {
    if (drops) this.burst(at, 8 + Math.min(10, speed), Math.min(1.2, 0.5 + speed * 0.05));
    this._emit('landing', at, speed);
  }

  dunk(at, strength = 0.5) {
    this.drops.burst(at, Math.round(2 + strength * 5), 0.35 + strength * 0.35);
    this._emit('dunk', at, strength);
  }

  /** A fine spray thrown off where the line or float cuts the surface, at a rate that follows the speed. */
  cut(at, dir, speed, dt) {
    if (speed <= 0.2) { this._cutAcc = 0; return; }
    this._cutAcc += dt * Math.min(14, speed * 4);
    if (this._cutAcc >= 1) {
      const n = Math.floor(this._cutAcc); this._cutAcc -= n;
      const a = this._at; a.x = at.x - (dir?.x || 0) * 0.05; a.y = at.y; a.z = at.z - (dir?.z || 0) * 0.05;
      this.drops.burst(a, n, Math.min(0.5, 0.15 + speed * 0.06));
    }
    this._emit('cut', at, dir, speed, dt);
  }

  update(dt, t) {
    this.drops.update(dt, t);
    this.mist.update(dt, t);
  }
}
