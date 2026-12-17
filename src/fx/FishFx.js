/**
 * Water effects made by a hooked fish: breaking the surface, slapping it, flapping on the line and
 * dripping while it hangs. Each function takes the fishing Splash (fishing/Splash.js: `burst` plus its
 * `drops` and `mist` sprays), so the droplets share one pool and follow the `effects` setting.
 *
 *   fishSurface(splash, at, len)        the fish breaks the surface at the end of the fight
 *   fishSlap(splash, at, len)           a thrash at the surface (smaller)
 *   fishFlap(splash, at, side, len)     a flap on the line or in the hand: a few drops flicked sideways
 *   fishDrip(splash, at)                one drop falling off a fish hanging in the air
 *
 * `at` is a world point (THREE.Vector3 or {x,y,z}); `len` the fish's display length in metres;
 * `side` a horizontal direction ({x,z}, any length) the tail flicks towards.
 */

const _v = { x: 0, y: 0, z: 0 };

/** The fish breaks the surface: a crown of drops, a soft mist and a second, lower slap. */
export function fishSurface(splash, at, len = 0.5) {
  if (!splash) return;
  const big = Math.min(1.6, Math.max(0.6, len / 0.45));
  splash.burst(at, Math.round(14 + 12 * big), 0.75 + 0.35 * big);
  splash.drops?.burst?.(at, Math.round(6 * big), 0.45 * big);
}

/** A thrash at the surface: smaller and flatter than the breach. */
export function fishSlap(splash, at, len = 0.5) {
  if (!splash) return;
  const big = Math.min(1.5, Math.max(0.5, len / 0.45));
  splash.burst(at, Math.round(5 + 5 * big), 0.45 + 0.2 * big);
}

/** A flap in the air: a few drops flicked off the tail towards `side`. */
export function fishFlap(splash, at, side, len = 0.5) {
  const drops = splash?.drops;
  if (!drops?.emit) return;
  const l = Math.hypot(side.x, side.z) || 1;
  const s = 0.9 + len;
  _v.x = (side.x / l) * s; _v.y = 0.6; _v.z = (side.z / l) * s;
  drops.emit(at, _v, 3, 0.35, 0.06);
}

/** One drop falling off a fish hanging in the air. */
export function fishDrip(splash, at) {
  const drops = splash?.drops;
  if (!drops?.emit) return;
  _v.x = 0; _v.y = -0.2; _v.z = 0;
  drops.emit(at, _v, 1, 0.08, 0.03);
}
