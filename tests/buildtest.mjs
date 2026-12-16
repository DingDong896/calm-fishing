// node buildtest.mjs "file:///C:/Users/brand/Desktop/Fishing Three.js"
const root = process.argv[2];
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { SaveGame, SAVE_VERSION } = await import(root + '/src/save/SaveGame.js');
const { Catalog } = await import(root + '/src/catalog/Catalog.js');
const { Progression } = await import(root + '/src/progression/Progression.js');
const { Economy } = await import(root + '/src/economy/Economy.js');
const { Home } = await import(root + '/src/home/Home.js');
const { Structure } = await import(root + '/src/home/Structure.js');
const { PLOT, pieceCost, PIECES, STYLES } = await import(root + '/src/data/buildPieces.js');
const { supplyById } = await import(root + '/src/data/supplies.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const boot = (owner = 'me') => {
  const save = SaveGame.load(); const c = new Catalog(save); const p = new Progression(save, c); const e = new Economy(save, c, p);
  const home = new Home(save, e, p);
  const inv = e.inventory;
  const bag = { count: (id) => inv.count(id), add: (id, n) => inv.add(id, n), remove: (id, n) => inv.remove(id, n) };
  let blocked = () => false;
  const s = new Structure(save, bag, home, { owner, isBlocked: (x, z) => blocked(x, z) });
  return { save, e, home, s, inv, setBlocked: (f) => { blocked = f; } };
};
store.clear();
let { save, e, home, s, inv, setBlocked } = boot();
ok(save.data.saveVersion === SAVE_VERSION && SAVE_VERSION === 7, 'save is v7');
ok(JSON.stringify(save.data.build) === '{"pieces":{},"seq":0}', 'fresh save has an empty build');
ok(['planks', 'stone', 'roof_tile', 'glass'].every((m) => supplyById(m)?.bulk), 'all materials can be ordered in bulk');

let r = s.build({ type: 'floor', style: 'plank', x: 1, z: 1 });
ok(!r.ok && /materials/.test(r.why) && r.missing.planks === 2, 'no materials: refused, says what is missing');
inv.add('planks', 100); inv.add('stone', 60); inv.add('roof_tile', 40); inv.add('glass', 10);
r = s.build({ type: 'floor', style: 'plank', x: 1, z: 1 });
ok(r.ok && inv.count('planks') === 98 && r.id === 'me-1', 'floor built, 2 planks used, id from owner + counter');
ok(!s.build({ type: 'floor', style: 'stone', x: 1, z: 1 }).ok, 'one floor per cell');
ok(!s.build({ type: 'floor', x: -1, z: 0 }).ok && !s.build({ type: 'floor', x: PLOT.w, z: 0 }).ok, 'outside the plot refused');
// a 3x3 room with walls, a door, a window and a roof
s.batch(() => { for (let x = 3; x < 6; x++) for (let z = 3; z < 6; z++) s.build({ type: 'floor', style: 'plank', x, z }); });
let walls = 0;
for (let x = 3; x < 6; x++) { walls += s.build({ type: x === 4 ? 'door' : 'wall', style: 'wood', x, z: 6, d: 'h' }).ok; walls += s.build({ type: x === 4 ? 'window' : 'wall', style: 'wood', x, z: 3, d: 'h' }).ok; }
for (let z = 3; z < 6; z++) { walls += s.build({ type: 'wall', style: 'stone', x: 3, z, d: 'v' }).ok; walls += s.build({ type: 'wall', style: 'stone', x: 6, z, d: 'v' }).ok; }
ok(walls === 12, '12 wall pieces (incl. door and window) around the room');
ok(!s.build({ type: 'wall', style: 'wood', x: 3, z: 3, d: 'v' }).ok, 'one wall per edge');
let roofs = 0;
for (let x = 3; x < 6; x++) for (let z = 3; z < 6; z++) roofs += s.build({ type: 'roof_flat', style: 'red', x, z }).ok;
ok(roofs === 9 && s.roofed(4, 4), 'roofed');
const room = s.roomAt(4, 4);
ok(room.cells.size === 9 && room.roofed === 1 && room.minX === 3 && room.maxX === 5, 'room detected: 9 cells, all roofed');
ok(!s.roomAt(1, 1).cells.has('4,4'), 'separate floor is a different room');
// materials
const before = inv.count('stone');
const w = s.edge(3, 3, 'v');
ok(s.takeDown(w.id) && inv.count('stone') === before + pieceCost('wall', 'stone').stone && !s.edge(3, 3, 'v'), 'taking a wall down refunds its materials');
ok(pieceCost('window', 'wood').glass === 1 && pieceCost('door', 'wood').planks === 2, 'window needs glass, doorway costs a bit less');
// cottage and scenery
const hc = Structure.worldToCell(-17, 11);
ok(hc && /cottage/.test(s.build({ type: 'floor', style: 'plank', x: hc.x, z: hc.z }).why), 'cannot build over the cottage');
setBlocked(() => true);
ok(/tree or rock/.test(s.build({ type: 'floor', style: 'plank', x: 10, z: 0 }).why), 'trees/rocks block until chopped');
setBlocked(() => false);
// furniture in a built room
home.data.storage.speaker = (home.data.storage.speaker || 0) + 1;
const st0 = home.stored('speaker');
r = s.build({ type: 'furn', furn: 'speaker', x: 8, z: 8, rot: 0 });
ok(r.ok && home.stored('speaker') === st0 - 1, 'furniture placed on a built floor, taken from storage');
ok(!s.build({ type: 'furn', furn: 'speaker', x: 30, z: 30, rot: 0 }).ok, 'furniture needs a floor');
const fl = s.at(4, 4).floor;
ok(s.takeDown(fl.id) && home.stored('speaker') === st0, 'removing the floor puts its furniture back in storage');
ok(!s.build({ type: 'furn', furn: 'trophy_plaque', x: 6, z: 6 }).ok, 'wall-hung items stay in the cottage');
// ops: a friend builds too, ops in any order, duplicates ignored
const n0 = s.count;
ok(s.apply({ op: 'add', piece: { id: 'friend-1', type: 'fence', style: 'picket', x: 0, z: 10, d: 'h', by: 'friend' } }), 'a friend\'s op applies');
ok(!s.apply({ op: 'add', piece: { id: 'friend-1', type: 'fence', style: 'picket', x: 0, z: 10, d: 'h' } }), 'the same op twice is ignored');
ok(!s.apply({ op: 'add', piece: { id: 'friend-2', type: 'fence', style: 'rail', x: 0, z: 10, d: 'h' } }), 'a clashing op (spot taken) is refused');
ok(s.apply({ op: 'remove', id: 'friend-1' }) && !s.apply({ op: 'remove', id: 'friend-1' }) && s.count === n0, 'remove op, then again is harmless');
// roof levels and saw
ok(s.build({ type: 'roof_slope', style: 'slate', x: 12, z: 12, rot: 0, lvl: 2 }).ok && s.at(12, 12).roof.lvl === 2, 'roof level kept');
inv.add('wood', 4);
const p0 = inv.count('planks');
ok(s.saw(4) === 12 && inv.count('wood') === 0 && inv.count('planks') === p0 + 12, 'saw: 4 logs -> 12 planks');
// reload keeps everything
const count = s.count;
({ save, s } = boot());
ok(s.count === count && s.roofed(4, 4) && s.edge(3, 6, 'h'), 'reload keeps the build');
// bad data is dropped, never crashes
save.data.build.pieces.junk = { id: 'junk', type: 'rocket', x: 1, z: 1 };
save.data.build.pieces.bad2 = { id: 'bad2', type: 'wall', x: 1.5, z: 1, d: 'h' };
save.data.build.pieces.bad3 = { id: 'x', type: 'floor', x: 2, z: 2 };
save.save();
({ save, s } = boot());
ok(!save.data.build.pieces.junk && !save.data.build.pieces.bad2 && !save.data.build.pieces.bad3 && s.count === count, 'broken pieces dropped on load');
// v6 save migrates
store.clear();
const v6 = SaveGame.load().data; v6.saveVersion = 6; delete v6.build; delete v6.boombox; delete v6.gear.gadget;
store.set('island-fishing-save', JSON.stringify(v6));
({ save, s } = boot());
ok(save.data.saveVersion === 7 && save.data.build && save.data.boombox === null && Array.isArray(save.data.gear.gadget), 'v6 -> v7 migration');
// batch is one change
let events = 0; s.subscribe(() => events++);
save.data.inventory.items.planks = 500;
s.batch(() => { for (let x = 0; x < 10; x++) s.build({ type: 'floor', style: 'plank', x, z: 15 }); });
ok(events === 1 && s.count >= 10, 'a 10-tile drag is one change');
ok(PIECES.every((p) => !p.styleOf || STYLES[p.styleOf].length >= 3), 'every styled piece has 3+ styles');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
