/**
 * Footprints of the solid things people build and set down: the village market, the tackle shop, the
 * furniture lectern, the kitchen (fire ring, prep table, log seats), the supply and harbour boards, the
 * dock's lanterns, bollards, crate, benches, tubs and quay fittings, the potted shrubs on the cottage
 * porch, and the tall posts at the end of the Pine Isle jetty.
 *
 * Pure numbers, no Three.js: walk.js asks solidAt(x, z) for every step. Each footprint is the object's
 * own outline plus a little room for the body (PAD), so the angler stops against it, not inside it,
 * and slides along it like along a shoreline. Shops keep their E spots in front of the counter clear.
 *
 * The village positions repeat the ones in Village.js (MARKET, KITCHEN, BOARD, TACKLE, the lectern):
 * tests/solidstest.mjs checks that the two stay the same.
 */
import { VILLAGE } from './terrain.js';
import { DOCK, dockLevel } from './Dock.js';
import { HOUSE } from './houseSpot.js';
import { JETTY } from './pineIsle.js';

/** Room for the body around a footprint (metres). Small things get a little less. */
export const PAD = 0.25;
const SMALL = 0.18;

const V = VILLAGE;
export const SPOTS = {
  market: { x: V.x + 4.2, z: V.z + 4.2 },
  kitchen: { x: V.x - 4.6, z: V.z + 3.6 },
  tackle: { x: V.x + 6.2, z: V.z - 3.2 },
  board: { x: DOCK.x + 2.8, z: DOCK.z0 + 0.4, rot: -0.4 },
  lectern: { x: V.x + 4.2 + 2.4, z: V.z + 4.2 + 0.2, rot: -0.3 },
};

/**
 * A rectangle centred on (x, z), half sizes hw (along its own x) and hd (along its own z), turned by
 * rot like an object's rotation.y. Sizes include the padding.
 */
const rect = (name, x, z, hw, hd, rot = 0, stage = 0) => ({ name, kind: 'rect', x, z, hw, hd, rot, c: Math.cos(rot), s: Math.sin(rot), stage });
const disc = (name, x, z, r, stage = 0) => ({ name, kind: 'disc', x, z, r, stage });

/** Everything solid, in world metres. stage > 0: only there once the dock has reached that upgrade. */
export const SOLIDS = [];
{
  const S = SPOTS, add = (...a) => SOLIDS.push(...a);

  // market stall: counter, its four posts and rails (x +-1.5, z -0.55..0.65), the crates at its east end,
  // and the furniture lectern beside them
  const m = S.market;
  add(rect('market', m.x, m.z + 0.05, 1.5 + PAD, 0.6 + PAD));
  add(disc('market crates', m.x + 1.8, m.z + 0.3, 0.4 + PAD));
  add(disc('furniture lectern', S.lectern.x, S.lectern.z, 0.37 + SMALL));

  // tackle shop: three walls, the floor and the counter across the open front (x +-1.66, z -0.91..0.86)
  const t = S.tackle;
  add(rect('tackle shop', t.x, t.z - 0.025, 1.66 + PAD, 0.885 + PAD));

  // open-air kitchen: the stone fire ring with its grate, the prep table with the sign, three log seats
  const k = S.kitchen;
  add(disc('fire ring', k.x, k.z, 0.75 + 0.2));
  add(rect('kitchen table', k.x - 1.4, k.z - 0.21, 0.63 + PAD, 0.31 + PAD));
  for (const [x, z] of [[1.3, 0.6], [0.2, 1.3], [-0.9, 1.0]]) add(disc('log seat', k.x + x, k.z + z, 0.24 + SMALL));

  // supply board at the foot of the dock: two posts 1.2 m apart under the boards
  add(rect('supply board', S.board.x, S.board.z, 0.72 + PAD, 0.06 + PAD, S.board.rot));

  // harbour board on its two posts, west of the dock foot (Dock.js)
  {
    const bx = DOCK.x - 2.6, bz = DOCK.z0 + 1.6;
    add(rect('harbour board', bx, bz, 0.75 + SMALL, 0.05 + SMALL, 0.5));
  }

  // the dock, stage by stage (Dock.js)
  const X = DOCK.x, HW = DOCK.width / 2, z1 = DOCK.z1;
  const lantern = (x, z, stage) => disc('lantern post', x, z, 0.06 + SMALL, stage);
  add(lantern(X - HW + 0.2, z1 - 0.4, 1));
  add(disc('dock crate', X - 0.6, z1 - 1.2, 0.42 + SMALL, 1));
  for (const s of [-1, 1]) add(disc('bollard', X + s * (HW - 0.2), z1 - 3, 0.15 + SMALL, 1));
  for (const s of [-1, 1]) add(rect('dock bench', X + s * 3, z1 + 7.4, 0.8 + SMALL, 0.25 + SMALL, Math.PI, 2));
  for (const [x, z] of [[X - 4.7, z1 + 5.2], [X + 4.7, z1 + 5.2], [X - 4.7, z1 + 7.8], [X + 4.7, z1 + 7.8], [X - HW + 0.15, z1 + 2.5]]) add(lantern(x, z, 2));
  for (const s of [-1, 1]) add(disc('flower tub', X + s * 4.4, z1 + 6.5, 0.3 + SMALL, 2));
  for (const x of [X + 8, X + 12, X + 16]) add(lantern(x, z1 + 7.8, 3));
  add(lantern(X + 17.8, z1 - 2.6, 3));
  add(rect('cleaning table', X + 10, z1 + 6.8, 0.8 + SMALL, 0.35 + SMALL, 0, 3));
  add(rect('lobster pots', X + 13.05, z1 + 6.7, 0.3 + SMALL, 0.62 + SMALL, 0, 3));
  add(lantern(X + 6, z1 + 5.07, 3)); // the harbour sign's post

  // potted shrubs either side of the cottage porch (House.js); the doorway between them stays open
  for (const sx of [-1.05, 1.05]) add(disc('porch shrub', HOUSE.x + sx, HOUSE.z + HOUSE.d / 2 + 0.85, 0.3));

  // Pine Isle jetty: the two tall posts at the sea end, standing up through the deck at its edges
  {
    const side = JETTY.width / 2 - 0.12, lz = 13.7; // PineIsleScene.js: the posts within 2 m of the end stand tall
    for (const s of [-1, 1]) {
      const lx = s * side;
      add(disc('jetty end post', JETTY.x0 + JETTY.dir.x * lz + JETTY.dir.z * lx, JETTY.z0 + JETTY.dir.z * lz - JETTY.dir.x * lx, 0.13 + SMALL));
    }
  }
}

function inside(o, x, z) {
  const dx = x - o.x, dz = z - o.z;
  if (o.kind === 'disc') return dx * dx + dz * dz < o.r * o.r;
  const lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c; // into the rectangle's own frame
  return Math.abs(lx) < o.hw && Math.abs(lz) < o.hd;
}

/** The solid thing standing at (x, z), or null. Dock fittings count once their upgrade is built. */
export function solidAt(x, z) {
  const lvl = dockLevel();
  for (const o of SOLIDS) if (o.stage <= lvl && inside(o, x, z)) return o;
  return null;
}
