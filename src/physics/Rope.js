/**
 * A fishing line as a verlet rope: a chain of points joined by fixed-length links, pinned at the
 * rod tip and at the float. Gravity makes it sag, the breeze bows it sideways, the air slows it,
 * and where it touches the sea it floats on the real swell and drags. Shorten the rest length and
 * it pulls straight; lengthen it and it goes slack and lies on the water.
 * Pure JS (no three.js); `surface(x, z)` gives the water height under a point.
 *
 * The first point is always the rod tip passed to step(). If the rod moves after the step (a caller that
 * cannot reorder its frame), pinStart(tip) moves the start onto this frame's tip and drags the first few
 * points along with it, so the line meets the tip exactly without a kink.
 * `sink` (0..1): how freely points may go under the water instead of floating on it, for a line pulled taut
 * down to a fish; points under the surface get the water's drag either way.
 */
export class Rope {
  constructor(n = 24) {
    this.n = n;
    this.p = new Float32Array(n * 3);   // positions
    this.q = new Float32Array(n * 3);   // previous positions (verlet)
    this.length = 1;                    // rest length of the whole line (m)
    this.ready = false;
    this.sink = 0;                      // 0: floats on the sea .. 1: may be pulled under freely
    this.waterDrag = 0.35;              // share of a wet point's sideways speed the water takes each step
  }

  /** Move the first point onto `a` (this frame's tip), dragging the next few points with a fading share. */
  pinStart(a) {
    if (!this.ready) return;
    const { p, q, n } = this;
    const dx = a.x - p[0], dy = a.y - p[1], dz = a.z - p[2];
    if (dx * dx + dy * dy + dz * dz < 1e-12) return;
    const m = Math.min(n - 1, 6);
    for (let i = 0; i < m; i++) {
      const w = 1 - i / m, o = i * 3;
      p[o] += dx * w; p[o + 1] += dy * w; p[o + 2] += dz * w;
      q[o] += dx * w; q[o + 1] += dy * w; q[o + 2] += dz * w; // moved, not thrown
    }
  }

  /** Direction the line leaves the start in (from point 0 toward point k), into out {x,y,z}; returns out. */
  startDir(out, k = 3) {
    const { p } = this, o = Math.min(k, this.n - 1) * 3;
    out.x = p[o] - p[0]; out.y = p[o + 1] - p[1]; out.z = p[o + 2] - p[2];
    return out;
  }

  /** Lay the line straight from a to b (both {x,y,z}). */
  reset(a, b) {
    const { n, p, q } = this;
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1), o = i * 3;
      p[o] = q[o] = a.x + (b.x - a.x) * k;
      p[o + 1] = q[o + 1] = a.y + (b.y - a.y) * k;
      p[o + 2] = q[o + 2] = a.z + (b.z - a.z) * k;
    }
    this.length = Math.max(0.05, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
    this.ready = true;
  }

  /**
   * One step. a = rod tip, b = float (pinned ends). wind = {x, z} in m/s^2. surface(x, z) -> sea height.
   * iterations: how many times the links are pulled back to length (more = stiffer, straighter).
   */
  step(dt, a, b, wind, surface, iterations = 12) {
    if (!this.ready) this.reset(a, b);
    const { n, p, q } = this;
    dt = Math.min(dt, 1 / 30);
    const g = -9.8 * dt * dt, drag = 0.985;
    const wx = wind.x * dt * dt, wz = wind.z * dt * dt;
    // move: inertia (slowed by the air), gravity and the breeze
    for (let i = 1; i < n - 1; i++) {
      const o = i * 3;
      const vx = (p[o] - q[o]) * drag, vy = (p[o + 1] - q[o + 1]) * drag, vz = (p[o + 2] - q[o + 2]) * drag;
      q[o] = p[o]; q[o + 1] = p[o + 1]; q[o + 2] = p[o + 2];
      p[o] += vx + wx; p[o + 1] += vy + g; p[o + 2] += vz + wz;
    }
    this._pin(a, b);
    // links back to length, ends fixed: sweeps from alternate ends, each pulling a point back toward
    // the one before it (follow the leader), so a pull travels the whole line in a few passes
    const seg = this.length / (n - 1);
    for (let it = 0; it < iterations; it++) {
      const back = it & 1;
      for (let s = 0; s < n - 1; s++) {
        const i = back ? n - 1 - s : s, j = back ? i - 1 : i + 1; // i leads, j follows
        const oi = i * 3, oj = j * 3;
        const dx = p[oj] - p[oi], dy = p[oj + 1] - p[oi + 1], dz = p[oj + 2] - p[oi + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        if (d <= seg) continue; // a line can go slack but not stretch: only pull, never push
        const k = (d - seg) / d;
        const lead = s === n - 2 ? 1 : 0.1; // pinned ends do not move; the leader gives a little
        p[oi] += dx * k * lead; p[oi + 1] += dy * k * lead; p[oi + 2] += dz * k * lead;
        p[oj] -= dx * k * (1 - lead); p[oj + 1] -= dy * k * (1 - lead); p[oj + 2] -= dz * k * (1 - lead);
      }
      this._pin(a, b);
    }
    // floats on the sea (unless sunk by `sink`), and the water holds it back where it is wet
    const wd = this.waterDrag, keep = 1 - this.sink;
    for (let i = 1; i < n - 1; i++) {
      const o = i * 3;
      const s = surface(p[o], p[o + 2]);
      if (p[o + 1] < s + 0.02) {
        if (p[o + 1] < s) {
          const y = p[o + 1] + (s - p[o + 1]) * keep;
          const vy = (p[o + 1] - q[o + 1]) * (1 - wd) * (1 - keep); // floating: stops; sunk: slowed
          p[o + 1] = y; q[o + 1] = y - vy;
        }
        q[o] += (p[o] - q[o]) * wd; q[o + 2] += (p[o + 2] - q[o + 2]) * wd;
      }
    }
  }

  _pin(a, b) {
    const { p } = this, e = (this.n - 1) * 3;
    p[0] = a.x; p[1] = a.y; p[2] = a.z;
    p[e] = b.x; p[e + 1] = b.y; p[e + 2] = b.z;
  }
}
