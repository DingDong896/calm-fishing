/**
 * Water looks: every colour and surface number the sea shader (world/Water.js) uses, as data.
 * Pure JS (no three.js), so Node tests and tools can load it.
 *
 * All colours are linear RGB.
 *   absorb      light lost per metre of water, per channel. Red goes first in the tropics.
 *   deep        what endless water sends back, as a reflectance (0..1). This is "the colour".
 *   density     how fast `deep` takes over per metre, per channel (murkier water = higher).
 *   offshore    the sea floor stops a few metres down, so past `offshoreFrom`..`offshoreTo` metres the
 *               water counts as this many times deeper: open sea turns rich and dark.
 *   glow        light shining through thin wave crests toward you when you look into the sun.
 *   ripple      size of the wind ripples (1 = light breeze).
 *   patches     0..1, how much calm slicks and wind patches differ.
 *   micro       tiny roughness that never goes away; spreads the sun glitter.
 *   glitter     extra steepness (variance) of the tiniest facets, for the sun only: higher = a wider
 *               field of sparks around the sun's path.
 *   reflect     strength of the mirror image (1 = physical).
 *   reflectTint colour of that mirror image; keep near white.
 *   foam        amount of shore foam.   foamColor = its reflectance.
 *   refract     how much ripples bend the view of the bottom.
 */
export const WATER_LOOKS = {
  // clear turquoise over pale sand, teal then rich blue offshore
  tropical: {
    absorb: [0.46, 0.055, 0.047],
    deep: [0.002, 0.050, 0.070],
    density: [0.16, 0.15, 0.15],
    offshore: 3.2, offshoreFrom: 1.6, offshoreTo: 3.7,
    glow: [0.02, 0.30, 0.28],
    ripple: 1.0,
    patches: 0.65,
    micro: 0.00035,
    glitter: 0.020,
    reflect: 1.0,
    reflectTint: [1, 1, 1],
    foam: 1.0,
    foamColor: [0.72, 0.75, 0.75],
    refract: 1.0,
  },
  // sheltered inland lake: dark bottle green, glassy, hardly any foam
  lake: {
    absorb: [0.85, 0.36, 0.95],
    deep: [0.010, 0.026, 0.009],
    density: [0.42, 0.40, 0.42],
    offshore: 1.6, offshoreFrom: 1.5, offshoreTo: 3.5,
    glow: [0.05, 0.14, 0.02],
    ripple: 0.8,
    patches: 0.95,
    micro: 0.0003,
    glitter: 0.022,
    reflect: 1.0,
    reflectTint: [0.97, 1, 0.97],
    foam: 0.18,
    foamColor: [0.55, 0.58, 0.52],
    refract: 0.9,
  },
};

export const DEFAULT_LOOK = 'tropical';

/**
 * Where each look applies. Anywhere not listed is DEFAULT_LOOK. A region is a circle:
 * full look inside `r` metres, blending out to the default over the next `fade` metres.
 * The sea shader (Water.js) blends per pixel toward the first region only.
 * The green lake water around Pine Isle (world/pineIsle.js, centre -150, 300): it starts to show about
 * 110 m out from home and is full 110 m from the island.
 */
export const LOOK_REGIONS = [{ x: -150, z: 300, r: 110, fade: 115, look: 'lake' }];

/** A fresh copy of a look that blendLooks() can write into. */
export function cloneLook(look) {
  const out = {};
  for (const k in look) out[k] = Array.isArray(look[k]) ? [...look[k]] : look[k];
  return out;
}

/** out = a blended toward b by k (0..1). Writes into `out`; allocates nothing. */
export function blendLooks(a, b, k, out) {
  for (const key in a) {
    const va = a[key], vb = b[key];
    if (typeof va === 'number') out[key] = va + (vb - va) * k;
    else for (let i = 0; i < va.length; i++) out[key][i] = va[i] + (vb[i] - va[i]) * k;
  }
  return out;
}

/** The look at a place: the default, blended with every region that covers it. Writes into `out`. */
export function lookAt(x, z, out, regions = LOOK_REGIONS) {
  const base = WATER_LOOKS[DEFAULT_LOOK];
  blendLooks(base, base, 0, out);
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const u = Math.min(1, Math.max(0, 1 - (Math.hypot(x - r.x, z - r.z) - r.r) / Math.max(1e-3, r.fade)));
    if (u > 0) blendLooks(out, WATER_LOOKS[r.look] || base, u * u * (3 - 2 * u), out);
  }
  return out;
}
