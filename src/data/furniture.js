/**
 * Furniture for the cottage. Pure data: prices and unlocks are tuned here; the 3D
 * models are built in home/furnitureModels.js and the grid rules live in home/Home.js.
 *
 *  category   'seating' | 'tables' | 'beds' | 'storage' | 'lights' | 'decor' | 'rugs' | 'wall' | 'music' | 'kitchen'
 *  price      coins (balanced against the Phase 2 economy: a relaxed session earns a few hundred)
 *  footprint  [w, h] in grid cells (0.5 m) for rot 0; w runs east-west, h north-south
 *  layer      'rug'    floor covering: can't overlap other rugs; objects may stand on it
 *             'object' furniture: can't overlap other objects
 *             'wall'   hangs on the north/east/west wall with its back to it; can't overlap other wall items
 *  height     metres (top of the model)
 *  music      true = a speaker / record player that plays Island Radio
 *  unlock     optional rule (same format as data/unlocks.js, plus the extra types in home/homeRules.js)
 */
export const FURNITURE_CATEGORIES = [
  { id: 'seating', name: 'Seating' },
  { id: 'tables', name: 'Tables' },
  { id: 'beds', name: 'Beds' },
  { id: 'storage', name: 'Storage' },
  { id: 'lights', name: 'Lights' },
  { id: 'decor', name: 'Decor' },
  { id: 'rugs', name: 'Rugs' },
  { id: 'wall', name: 'Wall' },
  { id: 'music', name: 'Music' },
  { id: 'kitchen', name: 'Kitchen' },
];

export const FURNITURE = [
  // ------------------------------------------------------------ beds
  { id: 'bed_single', name: 'Driftwood Bed', category: 'beds', price: 180, footprint: [3, 4], layer: 'object', height: 0.85,
    blurb: 'A snug single bed with a patchwork quilt the colour of the sea.' },
  { id: 'bed_double', name: 'Seaside Double Bed', category: 'beds', price: 520, footprint: [4, 4], layer: 'object', height: 1.0,
    blurb: 'Roomy, with a tall slatted headboard and two plump pillows.', unlock: { type: 'totalCatches', n: 40 } },
  { id: 'hammock', name: 'Rope Hammock', category: 'seating', price: 300, footprint: [6, 2], layer: 'object', height: 1.3,
    blurb: 'Two timber stands and a striped cotton hammock. Afternoon naps guaranteed.' },

  // ------------------------------------------------------------ seating
  { id: 'sofa', name: 'Harbour Sofa', category: 'seating', price: 360, footprint: [4, 2], layer: 'object', height: 0.85,
    blurb: 'Deep linen cushions and rolled arms, made for long evenings.' },
  { id: 'armchair', name: 'Reading Armchair', category: 'seating', price: 170, footprint: [2, 2], layer: 'object', height: 0.95,
    blurb: 'A wingback chair with a knitted throw. Bring a book.' },
  { id: 'chair', name: 'Ladderback Chair', category: 'seating', price: 45, footprint: [1, 1], layer: 'object', height: 0.95,
    blurb: 'A simple wooden chair with a woven seat.' },
  { id: 'beanbag', name: 'Sailcloth Beanbag', category: 'seating', price: 90, footprint: [2, 2], layer: 'object', height: 0.6,
    blurb: 'Squashy, sun-faded and impossible to leave.' },

  // ------------------------------------------------------------ tables
  { id: 'coffee_table', name: 'Driftwood Coffee Table', category: 'tables', price: 110, footprint: [3, 2], layer: 'object', height: 0.42,
    blurb: 'Low and sturdy, with a shelf for magazines and shells.' },
  { id: 'dining_table', name: 'Farmhouse Dining Table', category: 'tables', price: 230, footprint: [4, 3], layer: 'object', height: 0.76,
    blurb: 'Seats four friends and one very large chowder pot.' },
  { id: 'side_table', name: 'Round Side Table', category: 'tables', price: 55, footprint: [1, 1], layer: 'object', height: 0.55,
    blurb: 'Just big enough for a mug of tea.' },
  { id: 'desk', name: 'Writing Desk', category: 'tables', price: 190, footprint: [3, 2], layer: 'object', height: 0.78,
    blurb: 'Two drawers, a green blotter and room to plan tomorrow\'s fishing.' },

  // ------------------------------------------------------------ storage
  { id: 'bookshelf', name: 'Tall Bookshelf', category: 'storage', price: 210, footprint: [3, 1], layer: 'object', height: 1.9,
    blurb: 'Five shelves of well-loved books, tide tables and a jar of buttons.' },
  { id: 'wardrobe', name: 'Painted Wardrobe', category: 'storage', price: 250, footprint: [3, 2], layer: 'object', height: 2.0,
    blurb: 'Sea-green doors with brass knobs.' },
  { id: 'chest', name: 'Sea Chest', category: 'storage', price: 95, footprint: [2, 1], layer: 'object', height: 0.55,
    blurb: 'Iron-banded and full of spare blankets.' },

  // ------------------------------------------------------------ lights
  { id: 'floor_lamp', name: 'Brass Floor Lamp', category: 'lights', price: 85, footprint: [1, 1], layer: 'object', height: 1.65,
    blurb: 'A warm pool of light for the reading corner.' },
  { id: 'table_lamp', name: 'Bedside Lamp', category: 'lights', price: 40, footprint: [1, 1], layer: 'object', height: 0.95,
    blurb: 'A glazed ceramic lamp on a little bedside stand.' },
  { id: 'wall_sconce', name: 'Lantern Sconce', category: 'lights', price: 70, footprint: [1, 1], layer: 'wall', height: 2.0,
    blurb: 'A ship\'s lantern on a wrought bracket.' },

  // ------------------------------------------------------------ decor
  { id: 'plant_monstera', name: 'Monstera Pot', category: 'decor', price: 75, footprint: [2, 2], layer: 'object', height: 1.1,
    blurb: 'Big split leaves in a terracotta pot.' },
  { id: 'plant_palm', name: 'Little Palm', category: 'decor', price: 60, footprint: [2, 2], layer: 'object', height: 1.3,
    blurb: 'A cheerful parlour palm in a woven basket.' },
  { id: 'plant_succulents', name: 'Succulent Trio', category: 'decor', price: 35, footprint: [1, 1], layer: 'object', height: 0.45,
    blurb: 'Three tiny succulents on a wooden crate.' },
  { id: 'fish_tank', name: 'Home Aquarium', category: 'decor', price: 380, footprint: [3, 1], layer: 'object', height: 1.25,
    blurb: 'Little versions of every species you\'ve caught swim here.', unlock: { type: 'distinctSpecies', n: 3 } },
  { id: 'clock', name: 'Ship\'s Wheel Clock', category: 'wall', price: 80, footprint: [2, 1], layer: 'wall', height: 2.05,
    blurb: 'Keeps island time, which is to say: roughly.' },

  // ------------------------------------------------------------ rugs
  { id: 'rug_stripe', name: 'Striped Cotton Rug', category: 'rugs', price: 70, footprint: [4, 3], layer: 'rug', height: 0.02,
    blurb: 'Sand, teal and coral stripes with knotted fringes.' },
  { id: 'rug_round', name: 'Round Braided Rug', category: 'rugs', price: 110, footprint: [4, 4], layer: 'rug', height: 0.02,
    blurb: 'Coiled rope-braid in soft seaside colours.' },
  { id: 'rug_wave', name: 'Wave Pattern Rug', category: 'rugs', price: 160, footprint: [6, 4], layer: 'rug', height: 0.02,
    blurb: 'Rolling cream waves on deep indigo.' },

  // ------------------------------------------------------------ wall
  { id: 'painting_sunset', name: 'Painting: Cove at Sunset', category: 'wall', price: 130, footprint: [2, 1], layer: 'wall', height: 1.85,
    blurb: 'An original oil of the cove glowing orange at dusk.' },
  { id: 'painting_lighthouse', name: 'Painting: Lighthouse at Dawn', category: 'wall', price: 130, footprint: [2, 1], layer: 'wall', height: 1.85,
    blurb: 'A striped lighthouse on the rocks, morning mist on the water.' },
  { id: 'painting_fish', name: 'Painting: Three Little Fish', category: 'wall', price: 90, footprint: [1, 1], layer: 'wall', height: 1.8,
    blurb: 'A playful print of three fish swimming in a row.' },
  { id: 'trophy_plaque', name: 'Trophy Plaque', category: 'wall', price: 160, footprint: [2, 1], layer: 'wall', height: 1.9,
    blurb: 'Shows off your heaviest catch, with a brass name plate.', unlock: { type: 'totalCatches', n: 10 } },
  { id: 'shell_shelf', name: 'Shell Collection Shelf', category: 'wall', price: 150, footprint: [2, 1], layer: 'wall', height: 1.7,
    blurb: 'Two little shelves of shells, sea glass and a starfish.' },

  // ------------------------------------------------------------ music
  { id: 'speaker', name: 'Wooden Speaker', category: 'music', price: 120, footprint: [1, 1], layer: 'object', height: 0.9, music: true,
    blurb: 'Walnut cabinet, three drivers and a light strip that flashes on the beat.' },
  { id: 'subwoofer', name: 'Subwoofer', category: 'music', price: 240, footprint: [1, 1], layer: 'object', height: 0.5, music: true,
    blurb: 'A big cone that thumps out on every kick drum. Feel the bass.' },
  { id: 'record_player', name: 'Record Player', category: 'music', price: 280, footprint: [2, 1], layer: 'object', height: 0.85, music: true,
    blurb: 'A turntable on a teak cabinet. Plays Island Radio with a warm crackle.', unlock: { type: 'mealsCooked', n: 3 } },

  // ------------------------------------------------------------ kitchen
  { id: 'stove', name: 'Cast-Iron Stove', category: 'kitchen', price: 260, footprint: [2, 2], layer: 'object', height: 2.3,
    blurb: 'A pot-bellied stove with a tall flue. Cosy on rainy days.' },
  { id: 'counter', name: 'Kitchen Counter', category: 'kitchen', price: 180, footprint: [3, 1], layer: 'object', height: 0.95,
    blurb: 'Butcher-block top, cupboards below, jars of this and that.' },
];

/** Put in storage for fresh and migrated players so the house (and music) works from day one. */
export const STARTER_FURNITURE = { bed_single: 1, rug_stripe: 1, table_lamp: 1, speaker: 1 };

/** The cottage floor grid. Cell (0,0) is the north-west corner; x runs east, y runs south. */
export const HOME_GRID = { w: 12, h: 10, cell: 0.5 };

/** Cells by the door (middle of the south wall): rugs only. */
export const DOORWAY = { x0: 5, x1: 6, y0: 8, y1: 9 };

export const furnitureById = (id) => FURNITURE.find((f) => f.id === id);
