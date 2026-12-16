/**
 * Free building: the pieces you can build with, and what they cost in materials.
 * Pure data; rules live in home/Structure.js and the 3D in world/StructureView.js.
 *
 * Materials are bag items (data/items.js) ordered from the supply board and brought by the ferry:
 *   planks, stone, roof_tile, glass    (wood logs from chopped trees can be sawn into planks)
 *
 * Every piece sits on the building plot's 1 m grid:
 *   floor / roof / decor  on a cell (x, z)
 *   wall / fence          on a cell edge: d 'h' runs along x at the line z, d 'v' runs along z at the line x
 * Taking a piece down gives all its materials back (it's a calm game: build, rebuild, change your mind).
 */

/** The building plot: a big flat-ish meadow by the cottage, 1 m cells. Floors sit at y = PLOT.y. */
export const PLOT = { x0: -29, z0: 3, w: 17, d: 16, cell: 1, y: 2.95 };

export const WALL_H = 2.6;

/** Materials, cheapest first. */
export const MATERIALS = ['planks', 'stone', 'roof_tile', 'glass'];

/** One logs -> planks rate at the saw. */
export const SAW = { logs: 1, planks: 3 };

export const STYLES = {
  floor: [
    { id: 'plank', name: 'Pine planks', color: '#c9a06a', cost: { planks: 2 } },
    { id: 'dark', name: 'Walnut planks', color: '#7a5233', cost: { planks: 2 } },
    { id: 'stone', name: 'Flagstones', color: '#b5b1a8', cost: { stone: 2 } },
    { id: 'tile', name: 'Sea tiles', color: '#7fb8c4', cost: { stone: 1, glass: 1 } },
    { id: 'terracotta', name: 'Terracotta', color: '#c97b56', cost: { stone: 2 } },
  ],
  wall: [
    { id: 'wood', name: 'Painted boards', color: '#f1e7d2', trim: '#5d8f7f', cost: { planks: 3 } },
    { id: 'log', name: 'Log cabin', color: '#9a6b42', trim: '#5e3d22', cost: { planks: 4 } },
    { id: 'stone', name: 'Stone', color: '#a9a59c', trim: '#7d786f', cost: { stone: 3 } },
    { id: 'plaster', name: 'White plaster', color: '#f6f1e6', trim: '#c9a06a', cost: { stone: 2, planks: 1 } },
    { id: 'blue', name: 'Seaside blue', color: '#8fc1d6', trim: '#f6f1e6', cost: { planks: 3 } },
    { id: 'coral', name: 'Coral pink', color: '#f2b5a0', trim: '#f6f1e6', cost: { planks: 3 } },
  ],
  roof: [
    { id: 'red', name: 'Red tiles', color: '#b8513f', cost: { roof_tile: 2 } },
    { id: 'slate', name: 'Slate', color: '#56606b', cost: { roof_tile: 2 } },
    { id: 'thatch', name: 'Thatch', color: '#c9a95e', cost: { roof_tile: 1, planks: 1 } },
    { id: 'teal', name: 'Teal tin', color: '#3f8f8a', cost: { roof_tile: 2 } },
  ],
  fence: [
    { id: 'picket', name: 'White picket', color: '#f4efe2', cost: { planks: 1 } },
    { id: 'rail', name: 'Rustic rail', color: '#8a6038', cost: { planks: 1 } },
    { id: 'hedge', name: 'Hedge', color: '#4f8a3a', cost: { planks: 1 } },
  ],
};

/**
 * What you're building. Each type picks a style from STYLES[styleOf].
 *  extra   materials on top of the style's cost
 *  shape   wall: 'solid' | 'window' | 'door' | 'half' · roof: 'flat' | 'slope' | 'peak' | 'corner'
 */
export const PIECES = [
  { id: 'floor', kind: 'floor', styleOf: 'floor', name: 'Floor', blurb: 'One square metre of floor. Drag to lay lots.' },

  { id: 'wall', kind: 'wall', styleOf: 'wall', shape: 'solid', name: 'Wall', blurb: 'A full wall panel. Drag along the grid lines.' },
  { id: 'window', kind: 'wall', styleOf: 'wall', shape: 'window', name: 'Window wall', blurb: 'A wall with a glazed window.', extra: { glass: 1 } },
  { id: 'door', kind: 'wall', styleOf: 'wall', shape: 'door', name: 'Doorway', blurb: 'A wall with an open doorway you can walk through.' },
  { id: 'halfwall', kind: 'wall', styleOf: 'wall', shape: 'half', name: 'Half wall', blurb: 'Waist-high: porches, counters, balconies.' },

  { id: 'roof_flat', kind: 'roof', styleOf: 'roof', shape: 'flat', name: 'Flat roof', blurb: 'A level roof panel.' },
  { id: 'roof_slope', kind: 'roof', styleOf: 'roof', shape: 'slope', name: 'Sloped roof', blurb: 'Leans one way: R turns it. Two facing slopes make a gable.' },
  { id: 'roof_peak', kind: 'roof', styleOf: 'roof', shape: 'peak', name: 'Roof ridge', blurb: 'The top of a gable, sloping down both sides. R turns it.' },
  { id: 'roof_corner', kind: 'roof', styleOf: 'roof', shape: 'corner', name: 'Roof cap', blurb: 'A pointed four-sided cap: towers, gazebos and hip ends.' },

  { id: 'fence', kind: 'fence', styleOf: 'fence', name: 'Fence', blurb: 'Garden fence along the grid lines.' },

  { id: 'lamp_post', kind: 'decor', name: 'Lamp post', blurb: 'A warm lantern on a post.', cost: { stone: 1, glass: 1 }, solid: true },
  { id: 'planter', kind: 'decor', name: 'Flower planter', blurb: 'A box of bright flowers.', cost: { planks: 2 }, solid: true },
  { id: 'steps', kind: 'decor', name: 'Wooden steps', blurb: 'Steps up to your floor.', cost: { planks: 2 } },
  { id: 'chimney', kind: 'decor', name: 'Chimney', blurb: 'A stone chimney with a curl of smoke.', cost: { stone: 4 }, solid: true },
  { id: 'path', kind: 'decor', name: 'Stepping stones', blurb: 'A garden path, one stone at a time.', cost: { stone: 1 } },
  { id: 'bench', kind: 'decor', name: 'Garden bench', blurb: 'Sit and watch the sea.', cost: { planks: 3 }, solid: true },
];

export const pieceById = (id) => PIECES.find((p) => p.id === id);
export const styleById = (styleOf, id) => STYLES[styleOf]?.find((s) => s.id === id) || STYLES[styleOf]?.[0];

/** Materials one piece of this type and style costs: { planks: 3, glass: 1 }. */
export function pieceCost(pieceId, styleId) {
  const p = pieceById(pieceId);
  if (!p) return {};
  const out = { ...(p.cost || {}) };
  if (p.styleOf) for (const [k, v] of Object.entries(styleById(p.styleOf, styleId)?.cost || {})) out[k] = (out[k] || 0) + v;
  for (const [k, v] of Object.entries(p.extra || {})) out[k] = (out[k] || 0) + v;
  if (p.shape === 'door' || p.shape === 'half') for (const k of Object.keys(out)) out[k] = Math.max(1, out[k] - 1);
  return out;
}
