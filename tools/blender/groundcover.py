"""
GroundCover: wild flowers, ferns, weeds and seeding grass for the meadow.

Takes CC0 plant scans from Poly Haven (1k glTF + alpha maps, unpacked under assets_src/grass/<id>/),
thins them out for instancing, packs all their textures into one 4 x 3 atlas with padded edges and
writes one .glb with a mesh per plant (base at the origin, metres, +Y up after export).

  blender --background --python tools/blender/groundcover.py -- <project dir> <work dir>
  node tools/groundcover-pack.mjs <work dir> public/models/ground_cover.glb
"""
import bpy, sys, os, math
import numpy as np

args = sys.argv[sys.argv.index('--') + 1:]
ROOT, WORK = args[0], args[1]
SRC = os.path.join(ROOT, 'assets_src', 'grass')
os.makedirs(WORK, exist_ok=True)

COLS, ROWS, CELL, PAD = 4, 3, 512, 6
ATLAS = ['fern_02', 'dandelion_01', 'flower_empodium', 'flower_gazania',
         'periwinkle_plant', 'weed_plant_02', 'shrub_sorrel_01', 'calathea_orbifolia_01',
         'shrub_03', 'grass_bermuda_01']

# out name, asset, object, triangle target, scale
PLANTS = [
    ('fern_a', 'fern_02', 'fern_02_a', 784, 1.35),
    ('fern_b', 'fern_02', 'fern_02_d', 816, 1.35),
    ('fern_c', 'fern_02', 'fern_02_b', 1500, 1.1),
    ('yellow_a', 'flower_empodium', 'flower_empodium_c_LOD0', 933, 1.35),
    ('yellow_b', 'flower_empodium', 'flower_empodium_a_LOD0', 758, 1.35),
    ('orange_a', 'flower_gazania', 'flower_gazania_c_LOD0', 752, 1.35),
    ('orange_b', 'flower_gazania', 'flower_gazania_h_LOD0', 1500, 1.25),
    ('dandelion_a', 'dandelion_01', 'dandelion_01_a_LOD0', 1500, 1.25),
    ('dandelion_b', 'dandelion_01', 'dandelion_01_b_LOD0', 1400, 1.25),
    ('pink_a', 'periwinkle_plant', 'periwinkle_plant_06_LOD0', 800, 1.4),
    ('pink_b', 'periwinkle_plant', 'periwinkle_plant_04_LOD0', 1500, 1.2),
    ('clover_a', 'shrub_sorrel_01', 'shrub_sorrel_01_d', 700, 2.2),
    ('clover_b', 'shrub_sorrel_01', 'shrub_sorrel_01_b', 414, 2.2),
    ('clover_c', 'shrub_sorrel_01', 'shrub_sorrel_01_e', 503, 2.0),
    ('weed_a', 'weed_plant_02', 'weed_plant_02_a_LOD0', 650, 1.2),
    ('weed_b', 'weed_plant_02', 'weed_plant_02_c_LOD0', 450, 1.4),
    ('herb_a', 'shrub_03', 'shrub_03_a', 900, 1.2),
    ('herb_b', 'shrub_03', 'shrub_03_c', 700, 1.2),
    ('broad_a', 'calathea_orbifolia_01', 'calathea_orbifolia_01_b', 800, 1.1),
    ('seed_a', 'grass_bermuda_01', 'grass_bermuda_01_seedling_d', 268, 2.6),
    ('seed_b', 'grass_bermuda_01', 'grass_bermuda_01_seedling_a', 147, 2.8),
    ('seed_c', 'grass_bermuda_01', 'grass_bermuda_01_seedling_b', 140, 2.8),
]


def load_px(path, size):
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = 'Non-Color'
    img.scale(size, size)
    a = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    return a.reshape(size, size, 4)          # row 0 is the bottom (v = 0)


def bleed(rgb, alpha):
    """Fill the transparent parts with the nearest leaf colours, so mipmaps never go dark at the edges."""
    levels, c, w = [], rgb * alpha[..., None], alpha.copy()
    while True:
        levels.append((c, w))
        n = c.shape[0]
        if n <= 1 or n % 2:
            break
        c = c.reshape(n // 2, 2, n // 2, 2, 3).sum((1, 3)); w = w.reshape(n // 2, 2, n // 2, 2).sum((1, 3))
    c, w = levels[-1]
    out = c / np.maximum(w, 1e-4)[..., None]
    for c, w in reversed(levels[:-1]):
        up = out.repeat(2, 0).repeat(2, 1)
        k = np.clip(w, 0, 1)[..., None]
        out = (c / np.maximum(w, 1e-4)[..., None]) * k + up * (1 - k)
    return out


inner = CELL - 2 * PAD
atlas = np.zeros((ROWS * CELL, COLS * CELL, 4), dtype=np.float32)
for i, name in enumerate(ATLAS):
    d = os.path.join(SRC, name)
    rgb = load_px(os.path.join(d, 'textures', f'{name}_diff_1k.jpg'), inner)[..., :3]
    ap = os.path.join(d, 'alpha.png')
    if os.path.exists(ap):
        alpha = load_px(ap, inner)[..., 0]
    else:  # black background: cut it out by brightness
        alpha = np.clip((rgb.max(-1) - 0.06) / 0.10, 0, 1)
    cell = np.zeros((CELL, CELL, 4), dtype=np.float32)
    full = np.pad(rgb, ((PAD, PAD), (PAD, PAD), (0, 0)), mode='edge')
    fa = np.pad(alpha, PAD, mode='edge')
    cell[..., :3] = bleed(full, (fa > 0.6).astype(np.float32))
    cell[..., 3] = fa
    cx, cy = i % COLS, ROWS - 1 - i // COLS   # first cell top left
    atlas[cy * CELL:(cy + 1) * CELL, cx * CELL:(cx + 1) * CELL] = cell

img = bpy.data.images.new('atlas', COLS * CELL, ROWS * CELL, alpha=True)
img.alpha_mode = 'CHANNEL_PACKED'
img.pixels.foreach_set(atlas.ravel())
img.filepath_raw = os.path.join(WORK, 'atlas.png'); img.file_format = 'PNG'; img.save()

bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete()
out = []
for asset in ATLAS:
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, asset, f'{asset}.gltf'))
    cell = ATLAS.index(asset)
    cx, cy = cell % COLS, ROWS - 1 - cell // COLS
    for name, a, src, tris, scale in PLANTS:
        if a != asset:
            continue
        s = bpy.data.objects[src]
        ob = bpy.data.objects.new(name, s.data.copy())
        bpy.context.scene.collection.objects.link(ob)
        ob.scale = [v * scale for v in s.scale]
        ob.rotation_mode = 'QUATERNION'; ob.rotation_quaternion = s.matrix_world.to_quaternion()
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        have = sum(len(p.vertices) - 2 for p in ob.data.polygons)
        if have > tris * 1.05:
            m = ob.modifiers.new('d', 'DECIMATE'); m.ratio = tris / have
            bpy.ops.object.modifier_apply(modifier='d')
        me = ob.data
        uv = me.uv_layers.active.data
        for p in me.polygons:                 # bark strips repeat: bring every face into 0..1 first
            vs = [uv[l].uv for l in p.loop_indices]
            fu = math.floor(min(v[0] for v in vs) + 1e-3); fv = math.floor(min(v[1] for v in vs) + 1e-3)
            for l in p.loop_indices:
                u, v = uv[l].uv
                u = min(1, max(0, u - fu)); v = min(1, max(0, v - fv))
                uv[l].uv = ((cx * CELL + PAD + u * inner) / (COLS * CELL), (cy * CELL + PAD + v * inner) / (ROWS * CELL))
        while len(me.uv_layers) > 1:
            me.uv_layers.remove(me.uv_layers[-1])
        me.materials.clear()
        zmin = min(v.co.z for v in me.vertices)
        for v in me.vertices:
            v.co.z -= zmin if zmin > 0 else 0
        for p in me.polygons:
            p.use_smooth = True
        print('PLANT', name, 'tris', sum(len(p.vertices) - 2 for p in me.polygons),
              'size', [round(x, 2) for x in ob.dimensions], 'zmin', round(zmin, 3))
        out.append(ob)
    for o in list(bpy.data.objects):
        if o not in out:
            bpy.data.objects.remove(o)

mat = bpy.data.materials.new('ground_cover')
mat.use_nodes = True
for o in out:
    o.data.materials.append(mat)
bpy.ops.object.select_all(action='DESELECT')
for o in out:
    o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(WORK, 'raw.glb'), export_format='GLB', use_selection=True,
                          export_materials='EXPORT', export_normals=True, export_texcoords=True, export_yup=True)

# contact sheet for checking the result by eye
scn = bpy.context.scene
bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
tex = mat.node_tree.nodes.new('ShaderNodeTexImage'); tex.image = bpy.data.images.load(os.path.join(WORK, 'atlas.png'))
mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
mat.node_tree.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
bsdf.inputs['Roughness'].default_value = 0.7
for i, o in enumerate(out):
    o.location = ((i % 8) * 0.75, 0, -(i // 8) * 0.75)
cam = bpy.data.objects.new('c', bpy.data.cameras.new('c')); scn.collection.objects.link(cam)
cam.data.type = 'ORTHO'; cam.data.ortho_scale = 6.2
cam.location = (2.62, -10, 1.9); cam.rotation_euler = (math.radians(78), 0, 0)
sun = bpy.data.objects.new('s', bpy.data.lights.new('s', 'SUN')); sun.data.energy = 4; sun.rotation_euler = (0.7, 0.3, 0)
scn.collection.objects.link(sun)
w = bpy.data.worlds.new('w'); scn.world = w; w.use_nodes = True
next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND').inputs[0].default_value = (0.6, 0.65, 0.7, 1)
scn.camera = cam; scn.render.resolution_x = 1600; scn.render.resolution_y = 700
try:
    scn.render.engine = 'CYCLES'; scn.cycles.samples = 24; scn.cycles.use_denoising = False
except Exception as e:
    print(e)
scn.view_settings.view_transform = 'Standard'
scn.render.filepath = os.path.join(WORK, 'sheet.png')
bpy.ops.render.render(write_still=True)
