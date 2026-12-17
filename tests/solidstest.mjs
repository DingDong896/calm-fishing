// node solidstest.mjs "file:///<path to the project>"
// The village market, tackle shop, kitchen, boards, dock fittings and jetty posts are solid: walking
// into them stops or slides the angler (the same step rule as Player.js), never through, while every
// shop's E spot, the cottage door and the jetty stay reachable.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = process.argv[2];
const walk = await import(root + '/src/world/walk.js');
const { SOLIDS, SPOTS, solidAt, PAD } = await import(root + '/src/world/solids.js');
const { DOCK, setDockLevel } = await import(root + '/src/world/Dock.js');
const { HOUSE } = await import(root + '/src/world/houseSpot.js');
const { JETTY } = await import(root + '/src/world/pineIsle.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const src = (f) => readFileSync(fileURLToPath(root + '/src/world/' + f), 'utf8');

// --- the positions in solids.js are the ones the village and dock are built at
const village = src('Village.js');
ok(/const MARKET = \{ x: V\.x \+ 4\.2, z: V\.z \+ 4\.2, rot: 0 \}/.test(village), 'market stands where solids.js expects (V + 4.2, V + 4.2, unturned)');
ok(/const KITCHEN = \{ x: V\.x - 4\.6, z: V\.z \+ 3\.6 \}/.test(village), 'kitchen stands where solids.js expects');
ok(/const BOARD = \{ x: DOCK\.x \+ 2\.8, z: DOCK\.z0 \+ 0\.4 \}/.test(village) && /g\.position\.set\(BOARD\.x[^\n]*\n\s*g\.rotation\.y = -0\.4;/.test(village), 'supply board stands where solids.js expects (turned -0.4)');
ok(/export const TACKLE = \{ x: V\.x \+ 6\.2, z: V\.z - 3\.2 \}/.test(village), 'tackle shop stands where solids.js expects');
ok(/const x = MARKET\.x \+ 2\.4, z = MARKET\.z \+ 0\.2;[^\n]*\n[^\n]*\n\s*g\.rotation\.y = -0\.3;/.test(village), 'furniture lectern stands where solids.js expects');
ok(/for \(const s of \[-1, 1\]\) put\(1, bollard\(DOCK_X \+ s \* \(HW - 0\.2\), z1 - 3\)\)/.test(src('Dock.js')), 'dock bollards stand where solids.js expects');
ok(/x: V\.x \+ 4\.2/.test(village) && SPOTS.market.x === -4 + 4.2, 'SPOTS follow VILLAGE');

// --- the same step rule as Player.update: try the full step, then each axis alone
function walkTo(x, z, tx, tz, { step = 0.13, max = 400, hit } = {}) {
  let through = false;
  for (let i = 0; i < max; i++) {
    const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
    if (d < 0.05) break;
    const k = Math.min(1, step / d), nx = x + dx * k, nz = z + dz * k;
    if (walk.isWalkable(nx, nz)) { x = nx; z = nz; } else if (walk.isWalkable(nx, z)) x = nx; else if (walk.isWalkable(x, nz)) z = nz;
    if (hit && hit(x, z)) through = true;
  }
  return { x, z, through };
}
/** The object's own outline (its footprint without the room for the body). */
const core = (o) => (x, z) => {
  const dx = x - o.x, dz = z - o.z;
  if (o.kind === 'disc') return Math.hypot(dx, dz) < o.r - 0.12;
  const lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c;
  return Math.abs(lx) < o.hw - 0.12 && Math.abs(lz) < o.hd - 0.12;
};
const named = (n) => SOLIDS.filter((o) => o.name === n);

setDockLevel(3); // every dock fitting in place
// walk at every solid from 8 directions, 3 m out, aiming through its middle and out the far side
let walkedThrough = [], tried = 0;
for (const o of SOLIDS) {
  for (let a = 0; a < 8; a++) {
    const ang = a * Math.PI / 4, ext = (o.kind === 'disc' ? o.r : Math.hypot(o.hw, o.hd)) + 2.5;
    const sx = o.x + Math.sin(ang) * ext, sz = o.z + Math.cos(ang) * ext;
    if (!walk.isWalkable(sx, sz)) continue; // starts in the sea, a wall or another solid
    tried++;
    const r = walkTo(sx, sz, o.x - Math.sin(ang) * ext, o.z - Math.cos(ang) * ext, { hit: core(o) });
    if (r.through) walkedThrough.push(`${o.name} from ${a * 45} deg`);
  }
}
ok(tried > 150 && walkedThrough.length === 0, `walking into ${SOLIDS.length} solids from ${tried} directions never enters one (${walkedThrough.slice(0, 4).join(', ') || 'none'})`);

// the key blockers the owner walked through: straight at their middles, the angler stops in front
for (const [n, from] of [['market', [0, 4]], ['market', [0, -4]], ['market', [4, 0]], ['tackle shop', [0, 4]], ['tackle shop', [0, -4]],
  ['furniture lectern', [2.5, 0]], ['supply board', [0, 3]], ['fire ring', [0, -3]], ['kitchen table', [-3, 0]]]) {
  const o = named(n)[0], r = walkTo(o.x + from[0], o.z + from[1], o.x, o.z, { hit: core(o) });
  ok(!r.through && Math.hypot(r.x - o.x, r.z - o.z) > 0.3, `${n}: walking at it from (${from}) stops outside (${r.x.toFixed(2)}, ${r.z.toFixed(2)})`);
}
// and sliding: walking diagonally into the market's front slides along it instead of sticking
{
  const m = named('market')[0];
  const r = walkTo(m.x - 2.5, m.z + 1.5, m.x + 2.5, m.z - 0.5, { max: 60 });
  ok(r.x > m.x + 1.0 && !core(m)(r.x, r.z), `diagonal into the market front slides along it (ends at x ${(r.x - m.x).toFixed(2)} from its middle)`);
}

// --- every E spot is still reachable by walking up to it
const stations = [
  ['market', SPOTS.market.x, SPOTS.market.z + 1.4, 2.6],
  ['kitchen', SPOTS.kitchen.x, SPOTS.kitchen.z, 2.6],
  ['tackle', SPOTS.tackle.x, SPOTS.tackle.z + 1.5, 2.6],
  ['supplies', SPOTS.board.x, SPOTS.board.z, 2.2],
];
for (const [n, x, z, r] of stations) {
  // from 5 m south (the front), walking straight at the spot
  const w = walkTo(x, z + 5, x, z);
  const d = Math.hypot(w.x - x, w.z - z);
  ok(d < r - 0.5, `${n}: walking up from the front reaches ${d.toFixed(2)} m from its E spot (prompt within ${r})`);
}
// the market counter: you get right up to it (about an arm's length)
{
  const m = named('market')[0], w = walkTo(m.x, m.z + 4, m.x, m.z);
  ok(w.z - (SPOTS.market.z + 0.55) < 0.5, `the market counter front is ${(w.z - (SPOTS.market.z + 0.55)).toFixed(2)} m away when you stop`);
}

// --- the cottage: in through the front door between the porch shrubs, and the shrubs block
{
  const hd = HOUSE.d / 2;
  const w = walkTo(HOUSE.x, HOUSE.z + hd + 3, HOUSE.x, HOUSE.z);
  ok(Math.hypot(w.x - HOUSE.x, w.z - HOUSE.z) < 0.1, `walk from the yard up the porch, through the door, into the cottage (${(w.z - HOUSE.z).toFixed(2)})`);
  const s = named('porch shrub');
  ok(s.length === 2 && s.every((o) => Math.abs(o.x - HOUSE.x) - o.r > 0.45), 'the porch shrubs leave the doorway clear');
  ok(s.every((o) => !walk.isWalkable(o.x, o.z)), 'the porch shrubs are solid');
}

// --- the dock: the deck's middle line stays open all the way out at every stage, the fittings block
for (const lvl of [1, 2, 3]) {
  setDockLevel(lvl);
  let open = true;
  for (let z = DOCK.z0 + 0.2; z < DOCK.z1 + (lvl > 1 ? 7.9 : -0.1); z += 0.25) if (!walk.isWalkable(DOCK.x, z)) open = false;
  ok(open, `dock level ${lvl}: the middle of the deck is clear end to end`);
}
setDockLevel(1);
ok(!walk.isWalkable(DOCK.x + DOCK.width / 2 - 0.2, DOCK.z1 - 3) && !walk.isWalkable(DOCK.x - 0.6, DOCK.z1 - 1.2), 'level 1: bollards and the crate are solid');
ok(walk.isWalkable(DOCK.x + 3, DOCK.z1 + 7.4) === false && solidAt(DOCK.x + 3, DOCK.z1 + 7.4) === null, 'level 1: the stage 2 benches are not there yet');
setDockLevel(2);
ok(solidAt(DOCK.x + 3, DOCK.z1 + 7.4)?.name === 'dock bench' && !walk.isWalkable(DOCK.x + 3, DOCK.z1 + 7.4), 'level 2: the benches on the T are solid');
setDockLevel(1);
// stepping onto the dock from the beach and boarding range at the mooring
{
  const mo = DOCK.mooring, w = walkTo(DOCK.x, DOCK.z0 + 1, DOCK.x + DOCK.width / 2 - 0.05, mo.z);
  ok(Math.hypot(w.x - mo.x, w.z - mo.z) < 3.2 + 0.8, `from the dock foot to the mooring: ${Math.hypot(w.x - mo.x, w.z - mo.z).toFixed(2)} m from the boat (board within 4)`);
}

// --- Pine Isle jetty: the end posts are solid, the deck between them stays open to the end
{
  const posts = named('jetty end post');
  ok(posts.length === 2 && posts.every((o) => !walk.isWalkable(o.x, o.z)), 'the two tall posts at the end of the Pine Isle jetty are solid');
  let open = true;
  for (let k = 0; k <= JETTY.length - 0.3; k += 0.25) if (!walk.isWalkable(JETTY.x0 + JETTY.dir.x * k, JETTY.z0 + JETTY.dir.z * k)) open = false;
  ok(open, 'the Pine Isle jetty middle is clear to the end');
}
ok(PAD >= 0.2 && PAD <= 0.35, `room for the body around footprints is ${PAD} m`);

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
