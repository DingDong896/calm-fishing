// The waterline on the lens must sit exactly where the sea mesh is drawn (render/seaSurface.js).
// Run: node tests/underwatertest.mjs (or npm test)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const root = process.argv[2] || pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')).href;
const { seaGrid, seaWarp } = await import(root + '/src/world/Water.js');
const { drawnPatch, patchHeight, gridLine, gridCell } = await import(root + '/src/render/seaSurface.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };

// any bumpy height field will do: the point is where the triangles and their corners are
const bump = (x, z) => 0.3 * Math.sin(0.83 * x + 0.2) + 0.2 * Math.cos(0.61 * z - 0.4) + 0.05 * Math.sin(2.3 * x + 1.7 * z);

let seed = 12345;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

for (const seg of [280, 400]) {
  const geo = seaGrid(seg), pos = geo.attributes.position, index = geo.index.array, row = seg + 1;
  // the grid lines really are where gridLine() says
  let lines = 0;
  for (let i = 0; i <= seg; i++) if (pos.getX(i) === gridLine(i, seg, seaWarp) && pos.getZ(i * row) === gridLine(i, seg, seaWarp)) lines++;
  ok(lines === seg + 1, `seg ${seg}: all ${seg + 1} grid lines match the mesh exactly`);

  let worst = 0, n = 0, cells = 0;
  for (let k = 0; k < 4000; k++) {
    const r = k < 3000 ? 120 : 600;
    const x = (rand() * 2 - 1) * r, z = (rand() * 2 - 1) * r;
    const i = gridCell(x, seg, seaWarp), j = gridCell(z, seg, seaWarp);
    if (pos.getX(i) <= x && x <= pos.getX(i + 1) && pos.getZ(j * row) <= z && z <= pos.getZ((j + 1) * row)) cells++;
    // the mesh itself: its two triangles in that cell, straight from the index buffer
    const o = (j * seg + i) * 6;
    let h = NaN;
    for (const tri of [index.subarray(o, o + 3), index.subarray(o + 3, o + 6)]) {
      const [a, b, c] = [...tri].map((v) => [pos.getX(v), pos.getZ(v)]);
      const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (z - c[1])) / d;
      const l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (z - c[1])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) { h = l1 * bump(...a) + l2 * bump(...b) + l3 * bump(...c); break; }
    }
    const p = drawnPatch(x, z, seg, seaWarp, bump);
    worst = Math.max(worst, Math.abs(patchHeight(p, x, z) - h));
    n++;
  }
  ok(cells === n, `seg ${seg}: gridCell finds the right cell for ${cells} of ${n} points`);
  ok(worst < 1e-6, `seg ${seg}: drawn height matches the mesh triangles at ${n} points (worst diff ${worst.toExponential(2)} m)`);
  // a near plane is about 0.2 m across: points around the camera stay inside the patch
  let inside = 0;
  for (let k = 0; k < 500; k++) {
    const x = (rand() * 2 - 1) * 100, z = (rand() * 2 - 1) * 100, p = drawnPatch(x, z, seg, seaWarp, bump);
    if (p.xs[0] <= x - 0.3 && x + 0.3 <= p.xs[3] && p.zs[0] <= z - 0.3 && z + 0.3 <= p.zs[3]) inside++;
  }
  ok(inside === 500, `seg ${seg}: the patch reaches 0.3 m around the camera (${inside} of 500)`);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
