/**
 * The sea surface exactly as it is drawn, around one point.
 *
 * The sea mesh (world/Water.js seaGrid) is a grid of flat triangles whose corners ride the swell. Between
 * the corners the drawn surface is a straight-line blend, which can differ from the smooth swell by
 * several centimetres where the grid is coarse. Right in front of a camera that differs a lot: the near
 * plane is only about a decimetre across. So the waterline on the lens is worked out from the same grid
 * points, heights and diagonals as the mesh (render/Underwater.js does the same in its shader).
 *
 * Pure JS, no three.js: Node tests load it.
 */

/** Position of grid line i (0..seg) in metres, rounded as the mesh stores it (32-bit floats). */
export function gridLine(i, seg, warp) {
  const f = Math.fround;
  return f(warp(f(i * (2 / seg) - 1)));
}

/** The grid cell (0..seg-1) that holds v metres, found by halving (warp only ever grows). */
export function gridCell(v, seg, warp) {
  let a = -1, b = 1;
  for (let k = 0; k < 40; k++) { const m = (a + b) / 2; if (warp(m) <= v) a = m; else b = m; }
  return Math.min(seg - 1, Math.max(0, Math.floor(((a + 1) / 2) * seg)));
}

/**
 * The 4 x 4 grid points around (x, z): out.xs and out.zs hold the four grid lines along each axis,
 * out.h[j * 4 + i] the height drawn at (xs[i], zs[j]), from vertexHeight(x, z).
 */
export function drawnPatch(x, z, seg, warp, vertexHeight, out = { xs: [0, 0, 0, 0], zs: [0, 0, 0, 0], h: new Array(16).fill(0) }) {
  const i0 = Math.min(seg - 3, Math.max(0, gridCell(x, seg, warp) - 1));
  const j0 = Math.min(seg - 3, Math.max(0, gridCell(z, seg, warp) - 1));
  for (let k = 0; k < 4; k++) { out.xs[k] = gridLine(i0 + k, seg, warp); out.zs[k] = gridLine(j0 + k, seg, warp); }
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) out.h[j * 4 + i] = vertexHeight(out.xs[i], out.zs[j]);
  return out;
}

/**
 * Height of the drawn surface at (x, z), inside a patch from drawnPatch(). Each cell is split along the
 * diagonal from (x0, z1) to (x1, z0), as three's PlaneGeometry does.
 */
export function patchHeight(p, x, z) {
  const X = p.xs, Z = p.zs, H = p.h;
  const i = x < X[1] ? 0 : x < X[2] ? 1 : 2, j = z < Z[1] ? 0 : z < Z[2] ? 1 : 2;
  const fx = Math.min(1, Math.max(0, (x - X[i]) / (X[i + 1] - X[i])));
  const fz = Math.min(1, Math.max(0, (z - Z[j]) / (Z[j + 1] - Z[j])));
  const ha = H[j * 4 + i], hb = H[(j + 1) * 4 + i], hc = H[(j + 1) * 4 + i + 1], hd = H[j * 4 + i + 1];
  if (fx + fz <= 1) return ha + (hd - ha) * fx + (hb - ha) * fz;
  return hc + (hb - hc) * (1 - fx) + (hd - hc) * (1 - fz);
}
