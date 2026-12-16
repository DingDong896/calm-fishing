"""Turns CC0 rock and driftwood scans into the island's boulders.

  blender --background --python tools/blender/rocklab.py

Each scan is thinned out twice (<name>_0 close up, <name>_1 further away and for shadows) and fitted
into the box the island layout was made for. Scans come with their texture cut into hundreds of
scraps, which a thin mesh cannot follow, so the boulders are unwrapped anew onto the six sides of a
box around them and the scan is baked onto that. Every piece fills one quarter of a shared sheet:

  lower left rock_a   lower right rock_b   upper left rock_c   upper right driftwood

Output: assets_src/trees/out/rocks.glb, rocks_col.png, rocks_nrm.png (then: node tools/foliage-pack.mjs rocks).
The blue channel of rocks_nrm.png is the contact shade.
"""
import bpy, os, sys, math
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
SRC = os.path.join(ROOT, 'assets_src', 'trees')
OUT = os.path.join(SRC, 'out')
sys.argv = sys.argv[:1]
g = {'__file__': os.path.join(HERE, 'treelab.py'), '__name__': 'treelab'}
exec(compile(open(g['__file__']).read(), 'treelab.py', 'exec'), g)
unit = g['unit']

# name, scan, texture suffix, quarter, turn about y, box (x0, x1, y0, y1, z0, z1), near / far triangles, brightness, saturation
ROCK = (-1.2, 1.2, -.62, .80, -1.1, 1.1)
PIECES = [
    ('rock_a', 'namaqualand_boulder_03', '2k', (0, 0), 0, ROCK, 3600, 420, 1.0, .35),
    ('rock_b', 'namaqualand_boulder_04', '2k', (1, 0), 0, ROCK, 3600, 420, 1.1, .35),
    ('rock_c', 'namaqualand_boulder_05', '2k', (0, 1), 0, ROCK, 3200, 380, 1.0, .45),
    ('driftwood', 'dead_tree_trunk_02', '1k', (1, 1), 0, None, 1500, 260, 1.15, .35),
]
S = 1024


def pixels(path):
    im = bpy.data.images.load(path); im.colorspace_settings.name = 'Non-Color'
    if tuple(im.size) != (S, S): im.scale(S, S)
    a = np.empty(S * S * 4, np.float32); im.pixels.foreach_get(a)
    return a.reshape(S, S, 4)[..., :3]


def load_scan(name):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, name, name + '.gltf'))
    obs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    obs.sort(key=lambda o: -len(o.data.polygons))
    o = obs[0]                              # the first level of detail
    for x in obs[1:]: bpy.data.objects.remove(x)
    bpy.context.view_layer.objects.active = o; o.select_set(True)
    o.matrix_world = o.matrix_world.copy()
    if o.parent: mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    import bmesh                            # scans arrive cut up along their texture seams: weld them
    bm = bmesh.new(); bm.from_mesh(o.data); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=max(o.dimensions) * 1e-5)
    bm.to_mesh(o.data); bm.free(); o.data.polygons.foreach_set('use_smooth', [True] * len(o.data.polygons))
    if o.data.has_custom_normals: bpy.ops.mesh.customdata_custom_splitnormals_clear()
    return o


def thinned(o, tris, frame=None):
    c = o.copy(); c.data = o.data.copy(); bpy.context.scene.collection.objects.link(c)
    c.data.calc_loop_triangles(); n = len(c.data.loop_triangles)
    m = c.modifiers.new('d', 'DECIMATE'); m.ratio = min(1, tris / n); m.use_collapse_triangulate = True
    dep = bpy.context.evaluated_depsgraph_get(); me = bpy.data.meshes.new_from_object(c.evaluated_get(dep))
    bpy.data.objects.remove(c); me.calc_loop_triangles()
    if frame: box_unwrap(me, frame)
    n = len(me.vertices); co = np.empty(n * 3, np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    L = np.empty(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', L)
    nr = np.empty(n * 3, np.float32); me.vertices.foreach_get('normal', nr); nr = nr.reshape(-1, 3)
    uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers.active.data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    T = np.empty(len(me.loop_triangles) * 3, np.int32); me.loop_triangles.foreach_get('loops', T)
    # one vertex per (position, uv)
    key = np.concatenate([L[:, None].astype(np.float64), np.round(uv * 8192)], 1)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True); inv = inv.ravel()
    v = L[first]; yup = lambda a: np.stack([a[:, 0], a[:, 2], -a[:, 1]], 1)
    return yup(co[v]), yup(nr[v]), uv[first], inv[T].reshape(-1, 3)


def box_frame(me):
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    return (co.min(0) + co.max(0)) / 2, (co.max(0) - co.min(0)) / 2


def box_unwrap(me, frame):
    """Seen from the middle, every face goes to the side of the box it looks at. The result only depends
    on the positions, so the thin and the thinner mesh share one picture."""
    n = len(me.vertices); co = np.empty(n * 3, np.float32); me.vertices.foreach_get('co', co)
    q = (co.reshape(-1, 3) - frame[0]) / frame[1]; q[:, 2] += .15
    while me.uv_layers: me.uv_layers.remove(me.uv_layers[0])
    uvs = me.uv_layers.new(name='UV').data; turn = lambda x: float(np.clip(math.atan(x) * 4 / math.pi, -1.17, 1.17)) * .42
    for f in me.polygons:
        mid = np.mean([unit(q[v]) for v in f.vertices], 0); ax = int(np.argmax(np.abs(mid))); up = int(mid[ax] > 0)
        i, j = [(1, 2), (0, 2), (0, 1)][ax]
        for li in f.loop_indices:
            v = q[me.loops[li].vertex_index]; d = max(.05, abs(v[ax]))
            uvs[li].uv = ((ax + .5 + turn(v[i] / d)) / 3, (up + .5 + turn(v[j] / d)) / 2)


def rebaked(o, tris, tex):
    """A thinned copy with its own unwrapping; returns (object, its box, colour, normal, shade)."""
    c = o.copy(); c.data = o.data.copy(); sc = bpy.context.scene; sc.collection.objects.link(c)
    bpy.ops.object.select_all(action='DESELECT'); bpy.context.view_layer.objects.active = c; c.select_set(True)
    c.data.calc_loop_triangles(); m = c.modifiers.new('d', 'DECIMATE')
    m.ratio = min(1, tris / len(c.data.loop_triangles)); m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='d')
    frame = box_frame(c.data); box_unwrap(c.data, frame)

    mat = bpy.data.materials.new('scan'); mat.use_nodes = True; nt = mat.node_tree; N, L = nt.nodes, nt.links; N.clear()
    out, pr, em = N.new('ShaderNodeOutputMaterial'), N.new('ShaderNodeBsdfPrincipled'), N.new('ShaderNodeEmission')

    def img(k):
        t = N.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(tex(k)); t.image.colorspace_settings.name = 'Non-Color'; return t

    diff, nor, arm, nm, sp = img('diff'), img('nor_gl'), img('arm'), N.new('ShaderNodeNormalMap'), N.new('ShaderNodeSeparateColor')
    L.new(nor.outputs[0], nm.inputs['Color']); L.new(nm.outputs[0], pr.inputs['Normal']); L.new(arm.outputs[0], sp.inputs[0])
    o.data.materials.clear(); o.data.materials.append(mat)
    tm = bpy.data.materials.new('target'); tm.use_nodes = True; tn = tm.node_tree.nodes.new('ShaderNodeTexImage')
    im = bpy.data.images.new('bake', S, S, float_buffer=True); im.colorspace_settings.name = 'Non-Color'
    tn.image = im; tm.node_tree.nodes.active = tn
    c.data.materials.clear(); c.data.materials.append(tm)
    sc.render.engine = 'CYCLES'; sc.cycles.samples = 4; sc.cycles.use_denoising = False
    o.select_set(True); size = max(o.dimensions)

    def bake(kind, source):
        for l in list(nt.links):
            if l.to_node == out: L.remove(l)
        if source is not None: L.new(source, em.inputs[0])
        L.new((em if source is not None else pr).outputs[0], out.inputs[0])
        bpy.ops.object.bake(type=kind, use_selected_to_active=True, cage_extrusion=size * .03, max_ray_distance=size * .08, margin=48, margin_type='EXTEND', normal_space='TANGENT')
        a = np.empty(S * S * 4, np.float32); im.pixels.foreach_get(a); return a.reshape(S, S, 4)[..., :3].copy()

    pics = bake('EMIT', diff.outputs[0]), bake('NORMAL', None), bake('EMIT', sp.outputs[0])
    return c, frame, *pics


def srgb_tone(c, bright, sat):
    grey = c.mean(-1, keepdims=True)
    return np.clip((grey + (c - grey) * sat) * bright, 0, 1)


nodes = []
col = np.zeros((2 * S, 2 * S, 3), np.float32); nrm = np.full_like(col, .5)
for name, scan, res, (qx, qy), turn, box, hi, lo, bright, sat in PIECES:
    o = load_scan(scan); t = lambda k: os.path.join(SRC, scan, 'textures', f'{scan}_{k}_{res}.jpg')
    frame = None
    if box: o, frame, c, nn, ao = rebaked(o, hi, t)
    else: c, nn, ao = pixels(t('diff')), pixels(t('nor_gl')), pixels(t('arm'))
    for lod, tris in enumerate((hi, lo)):
        p, n, uv, f = thinned(o, tris, frame)
        a0, a1 = p.min(0), p.max(0)
        if lod == 0: lo_box, hi_box = a0, a1
        if box:
            b0 = np.array(box[0::2]); b1 = np.array(box[1::2]); k = (b1 - b0) / (hi_box - lo_box)
            p = (p - lo_box) * k + b0; n = n / k; n /= np.linalg.norm(n, axis=1, keepdims=True)
        else:                               # driftwood: 2.3 m long, turned onto its flattest side
            if lod == 0: flat = np.linalg.svd(p - p.mean(0), full_matrices=False)[2]; flat[2] = np.cross(flat[0], flat[1])
            R = np.array([flat[0], flat[2], -flat[1]]); p, n = p @ R.T, n @ R.T
            if lod == 0: lo_box, hi_box = p.min(0), p.max(0)
            L = hi_box - lo_box; k = 2.3 / L[0]; p = (p - (lo_box + hi_box) / 2) * k; p[:, 1] += L[1] * k * .5 - .17
            if lod == 0: print('driftwood size', L * k)
        uv = np.stack([(uv[:, 0] % 1.0001 * .996 + .002 + qx) / 2, (uv[:, 1] % 1.0001 * .996 + .002 + qy) / 2], 1)
        m = dict(p=p.astype(np.float32), n=n.astype(np.float32), uv=uv.astype(np.float32), f=f.astype(np.uint32),
                 veg=np.zeros((len(p), 4), np.float32), sway=np.zeros((len(p), 2), np.float32))
        nodes.append((f'{name}_{lod}', m, {})); print(name, lod, len(f), 'tris', len(p), 'verts')
    y, x = qy * S, qx * S
    col[y:y + S, x:x + S] = srgb_tone(c, bright, sat)
    nrm[y:y + S, x:x + S, :2] = nn[..., :2]; nrm[y:y + S, x:x + S, 2] = ao[..., 0]


def save(path, a):
    h, w = a.shape[:2]; im = bpy.data.images.new('t', w, h); im.colorspace_settings.name = 'Non-Color'
    full = np.ones((h, w, 4), np.float32); full[..., :3] = a
    im.pixels.foreach_set(full.ravel()); im.filepath_raw = path; im.file_format = 'PNG'; im.save()


save(os.path.join(OUT, 'rocks_col.png'), col); save(os.path.join(OUT, 'rocks_nrm.png'), nrm)
g['write_glb'](os.path.join(OUT, 'rocks.glb'), nodes)
