"""
BakeLab: shared helpers for the photoreal models (skifflab.py, anglerlab.py).

 - NB: a small builder for procedural shader node graphs (floats or sockets as inputs).
 - Procedural materials describe a surface with four outputs: albedo, roughness, metallic and a
   height (metres). bake_atlas() bakes them, plus ambient occlusion and a tangent-space normal
   map, into one texture atlas shared by several objects, then swaps in a plain glTF material
   (base colour, ORM = occlusion/roughness/metallic, normal map).
 - Geometry helpers in three.js space (x right, y up, z forward) converted to Blender (x, -z, y).

Run only inside Blender (headless: blender --background --factory-startup --python <script>).
"""
import bpy, bmesh, math, os
import numpy as np
from mathutils import Vector, Matrix


def B(x, y, z):
    """three.js (x, y up, z forward) -> Blender (x, y = -z, z up)."""
    return Vector((x, -z, y))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 4
    if not sc.world:
        sc.world = bpy.data.worlds.new('World')
    return sc


def link(obj, col=None):
    (col or bpy.context.scene.collection).objects.link(obj)
    return obj


def mesh_obj(name, verts, faces, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.validate(clean_customdata=False)
    me.update()
    ob = bpy.data.objects.new(name, me)
    link(ob)
    for p in me.polygons:
        p.use_smooth = smooth
    return ob


def apply_mods(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    ob.modifiers.clear()
    old = ob.data
    ob.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return ob


def set_active(ob, others=()):
    bpy.ops.object.select_all(action='DESELECT')
    for o in others:
        o.select_set(True)
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def join(objs, name):
    objs = [o for o in objs if o]
    set_active(objs[0], objs[1:])
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    return ob


def point_attr(ob, name, values):
    """Float attribute per vertex (values: list/array, one per vertex)."""
    me = ob.data
    a = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', 'POINT')
    a.data.foreach_set('value', np.asarray(values, dtype=np.float32))


def const_attr(ob, name, value):
    point_attr(ob, name, [value] * len(ob.data.vertices))


def ensure_attrs(objs, names):
    """Every object gets every attribute (0 where it has none), so a joined mesh keeps them all."""
    for o in objs:
        for n in names:
            if n not in o.data.attributes:
                const_attr(o, n, 0.0)


def shade_smooth(ob, angle=None):
    for p in ob.data.polygons:
        p.use_smooth = True
    if angle is not None:
        # sharp edges above `angle` (radians) via the edge-split modifier, applied
        m = ob.modifiers.new('es', 'EDGE_SPLIT')
        m.split_angle = angle
        m.use_edge_sharp = False
        apply_mods(ob)


# ------------------------------------------------------------------------- node builder
class NB:
    """Builds a node graph. Every method takes floats/tuples or sockets and returns a socket."""

    def __init__(self, mat):
        self.mat = mat
        self.nt = mat.node_tree
        self.N = self.nt.nodes
        self.L = self.nt.links
        self.x = 0

    def node(self, type_, **props):
        n = self.N.new(type_)
        n.location = (self.x, 0)
        self.x += 30
        for k, v in props.items():
            setattr(n, k, v)
        return n

    def feed(self, sock, v):
        if v is None:
            return
        if isinstance(v, bpy.types.NodeSocket):
            self.L.new(v, sock)
        elif isinstance(v, (tuple, list)):
            if len(v) == 3 and sock.type == 'RGBA':
                v = (*v, 1.0)
            sock.default_value = v
        else:
            sock.default_value = v

    def inp(self, n, name, idx=None):
        cands = [s for s in n.inputs if s.name == name and s.enabled]
        return cands[idx or 0]

    def val(self, v):
        n = self.node('ShaderNodeValue')
        n.outputs[0].default_value = v
        return n.outputs[0]

    def rgb(self, c):
        n = self.node('ShaderNodeRGB')
        n.outputs[0].default_value = (*c, 1.0)
        return n.outputs[0]

    def m(self, op, a, b=None, c=None, clamp=False):
        n = self.node('ShaderNodeMath', operation=op, use_clamp=clamp)
        self.feed(n.inputs[0], a)
        if b is not None:
            self.feed(n.inputs[1], b)
        if c is not None:
            self.feed(n.inputs[2], c)
        return n.outputs[0]

    # shorthand
    def add(self, a, b): return self.m('ADD', a, b)
    def sub(self, a, b): return self.m('SUBTRACT', a, b)
    def mul(self, a, b): return self.m('MULTIPLY', a, b)
    def mx(self, a, b): return self.m('MAXIMUM', a, b)
    def mn(self, a, b): return self.m('MINIMUM', a, b)
    def abs(self, a): return self.m('ABSOLUTE', a)
    def clamp01(self, a): return self.m('ADD', a, 0.0, clamp=True)

    def smooth(self, v, lo, hi, to_lo=0.0, to_hi=1.0):
        """smoothstep from lo..hi (lo may be > hi for a falling edge)."""
        n = self.node('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP', clamp=True)
        self.feed(n.inputs['Value'], v)
        self.feed(n.inputs['From Min'], lo)
        self.feed(n.inputs['From Max'], hi)
        self.feed(n.inputs['To Min'], to_lo)
        self.feed(n.inputs['To Max'], to_hi)
        return n.outputs['Result']

    def lin(self, v, lo, hi, to_lo=0.0, to_hi=1.0):
        n = self.node('ShaderNodeMapRange', interpolation_type='LINEAR', clamp=True)
        self.feed(n.inputs['Value'], v)
        self.feed(n.inputs['From Min'], lo)
        self.feed(n.inputs['From Max'], hi)
        self.feed(n.inputs['To Min'], to_lo)
        self.feed(n.inputs['To Max'], to_hi)
        return n.outputs['Result']

    def mixc(self, fac, a, b):
        n = self.node('ShaderNodeMixRGB', blend_type='MIX')
        self.feed(n.inputs['Fac'], fac)
        self.feed(n.inputs['Color1'], a)
        self.feed(n.inputs['Color2'], b)
        return n.outputs['Color']

    def mulc(self, a, b, fac=1.0):
        n = self.node('ShaderNodeMixRGB', blend_type='MULTIPLY')
        self.feed(n.inputs['Fac'], fac)
        self.feed(n.inputs['Color1'], a)
        self.feed(n.inputs['Color2'], b)
        return n.outputs['Color']

    def mixf(self, fac, a, b):
        n = self.node('ShaderNodeMix', data_type='FLOAT')
        self.feed(n.inputs['Factor'], fac)
        self.feed(self.inp(n, 'A'), a)
        self.feed(self.inp(n, 'B'), b)
        return n.outputs['Result']

    def gray(self, v):
        """float -> colour."""
        n = self.node('ShaderNodeCombineColor')
        for i in range(3):
            self.feed(n.inputs[i], v)
        return n.outputs[0]

    def coord(self, kind='Object'):
        return self.node('ShaderNodeTexCoord').outputs[kind]

    def pos(self):
        return self.node('ShaderNodeNewGeometry').outputs['Position']

    def normal(self):
        return self.node('ShaderNodeNewGeometry').outputs['Normal']

    def xyz(self, v):
        n = self.node('ShaderNodeSeparateXYZ')
        self.feed(n.inputs[0], v)
        return n.outputs['X'], n.outputs['Y'], n.outputs['Z']

    def vec(self, x, y, z):
        n = self.node('ShaderNodeCombineXYZ')
        self.feed(n.inputs[0], x)
        self.feed(n.inputs[1], y)
        self.feed(n.inputs[2], z)
        return n.outputs[0]

    def vm(self, op, a, b=None, scale=None):
        n = self.node('ShaderNodeVectorMath', operation=op)
        self.feed(n.inputs[0], a)
        if b is not None:
            self.feed(n.inputs[1], b)
        if scale is not None:
            self.feed(n.inputs['Scale'], scale)
        out = n.outputs['Value'] if op in ('DOT_PRODUCT', 'LENGTH', 'DISTANCE') else n.outputs['Vector']
        return out

    def mapping(self, v, scale=(1, 1, 1), loc=(0, 0, 0), rot=(0, 0, 0)):
        n = self.node('ShaderNodeMapping')
        self.feed(n.inputs['Vector'], v)
        n.inputs['Scale'].default_value = scale
        n.inputs['Location'].default_value = loc
        n.inputs['Rotation'].default_value = rot
        return n.outputs[0]

    def noise(self, v=None, scale=5.0, detail=2.0, rough=0.5, dist=0.0, col=False, lac=2.0):
        n = self.node('ShaderNodeTexNoise')
        self.feed(n.inputs['Vector'], v if v is not None else self.coord())
        self.feed(n.inputs['Scale'], scale)
        self.feed(n.inputs['Detail'], detail)
        self.feed(n.inputs['Roughness'], rough)
        self.feed(n.inputs['Distortion'], dist)
        self.feed(n.inputs['Lacunarity'], lac)
        return n.outputs['Color' if col else 'Factor']

    def voronoi(self, v=None, scale=5.0, feature='F1', rand=1.0, out='Distance', metric='EUCLIDEAN'):
        n = self.node('ShaderNodeTexVoronoi', feature=feature, distance=metric)
        self.feed(n.inputs['Vector'], v if v is not None else self.coord())
        self.feed(n.inputs['Scale'], scale)
        self.feed(n.inputs['Randomness'], rand)
        return n.outputs[out]

    def attr(self, name):
        n = self.node('ShaderNodeAttribute', attribute_name=name, attribute_type='GEOMETRY')
        return n.outputs['Factor']

    def ao(self, dist=0.2, only_local=True, samples=16):
        n = self.node('ShaderNodeAmbientOcclusion', only_local=only_local, samples=samples)
        self.feed(n.inputs['Distance'], dist)
        return n.outputs['AO']

    def bevel_edge(self, radius=0.004, samples=8):
        """0 on flat surfaces .. ~1 on sharp edges (Cycles bevel normal vs true normal)."""
        b = self.node('ShaderNodeBevel', samples=samples)
        self.feed(b.inputs['Radius'], radius)
        d = self.vm('DOT_PRODUCT', b.outputs['Normal'], self.normal())
        return self.lin(d, 0.995, 0.86)

    def fract(self, a): return self.m('FRACT', a)

    def uv(self, layer='UVMap', scale=None):
        n = self.node('ShaderNodeUVMap')
        n.uv_map = layer
        out = n.outputs['UV']
        return self.vm('MULTIPLY', out, scale) if scale is not None else out

    def tex(self, path, vec=None, data=False, alpha=False):
        """An image texture (loaded once). Returns its colour socket (or (colour, alpha) with alpha=True)."""
        img = bpy.data.images.load(path, check_existing=True)
        if data:
            img.colorspace_settings.name = 'Non-Color'
        n = self.node('ShaderNodeTexImage')
        n.image = img
        n.interpolation = 'Cubic'
        self.feed(n.inputs['Vector'], vec)
        return (n.outputs['Color'], n.outputs['Alpha']) if alpha else n.outputs['Color']

    def channel(self, col, i=0):
        n = self.node('ShaderNodeSeparateColor')
        self.feed(n.inputs[0], col)
        return n.outputs[i]


# ------------------------------------------------------------------------- materials
MATS = {}   # name -> (material, dict of output sockets)


def proc_material(name, build):
    """build(nb) -> dict(albedo=colour socket/tuple, rough=, metal=, height= (metres) or None)."""
    mat = bpy.data.materials.new(name)
    try:
        mat.use_nodes = True
    except Exception:
        pass
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    nb = NB(mat)
    outs = build(nb)
    out = nb.node('ShaderNodeOutputMaterial')
    out.target = 'CYCLES'
    em = nb.node('ShaderNodeEmission')
    bsdf = nb.node('ShaderNodeBsdfPrincipled')
    h = outs.get('height')
    nrm = None
    if outs.get('normal') is not None:      # tangent-space normal map colour (+ normal_uv, normal_strength)
        nm = nb.node('ShaderNodeNormalMap')
        nm.uv_map = outs.get('normal_uv', 'UVMap')
        nb.feed(nm.inputs['Color'], outs['normal'])
        nb.feed(nm.inputs['Strength'], outs.get('normal_strength', 1.0))
        nrm = nm.outputs['Normal']
    if h is not None:
        bump = nb.node('ShaderNodeBump')
        nb.feed(bump.inputs['Height'], h)
        bump.inputs['Distance'].default_value = outs.get('bump_dist', 1.0)
        bump.inputs['Strength'].default_value = outs.get('bump_strength', 1.0)
        if nrm is not None:
            nb.feed(bump.inputs['Normal'], nrm)
        nb.feed(bsdf.inputs['Normal'], bump.outputs['Normal'])
    elif nrm is not None:
        nb.feed(bsdf.inputs['Normal'], nrm)
    nb.feed(bsdf.inputs['Base Color'], outs['albedo'])
    nb.feed(bsdf.inputs['Roughness'], outs['rough'])
    nb.feed(bsdf.inputs['Metallic'], outs.get('metal', 0.0))
    MATS[name] = (mat, dict(outs, em=em, bsdf=bsdf, out=out, nb=nb))
    nb.L.new(bsdf.outputs[0], out.inputs['Surface'])
    return mat


def _route(mat, which):
    """Point the material output at one channel (albedo/rough/metal/occl as emission) or the BSDF."""
    m, d = MATS[mat.name]
    nb, em, out = d['nb'], d['em'], d['out']
    for l in list(out.inputs['Surface'].links):
        nb.L.remove(l)
    for l in list(em.inputs['Color'].links):
        nb.L.remove(l)
    if which == 'bsdf':
        nb.L.new(d['bsdf'].outputs[0], out.inputs['Surface'])
        return
    v = (1.0, 1.0, 1.0) if which == 'mask' else d.get(which, 0.0 if which != 'albedo' else (0.5, 0.5, 0.5))
    if isinstance(v, bpy.types.NodeSocket) and v.type == 'VALUE':
        v = nb.gray(v)
    elif not isinstance(v, bpy.types.NodeSocket):
        v = (v, v, v) if isinstance(v, (int, float)) else v
    nb.feed(em.inputs['Color'], v)
    em.inputs['Strength'].default_value = 1.0
    nb.L.new(em.outputs[0], out.inputs['Surface'])


def uv_atlas(objs, margin=0.004, angle=60.0):
    """One UV space shared by all objs (multi-object smart project + pack)."""
    for o in objs:
        if not o.data.uv_layers:
            o.data.uv_layers.new(name='UVMap')
    set_active(objs[0], objs[1:])
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=False)
    try:
        bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM', rotate=True, margin=margin, shape_method='CONCAVE')
    except TypeError:
        bpy.ops.uv.pack_islands(rotate=True, margin=margin)
    bpy.ops.object.mode_set(mode='OBJECT')


def scale_uv_islands(ob, weight_attr_fn):
    """(unused hook) kept for future per-part texel density tweaks."""
    pass


def _img(name, size, data=False):
    im = bpy.data.images.get(name)
    if im:
        bpy.data.images.remove(im)
    im = bpy.data.images.new(name, size, size, alpha=False, float_buffer=False)
    im.colorspace_settings.name = 'Non-Color' if data else 'sRGB'
    return im


def fill_empty(a, mask, grow=24, levels=12):
    """Fill every texel outside mask (h, w) so filtering and mip levels never mix the background, or a
    neighbouring island, into an island's edge. a: (h, w, c) float array, changed in place.
      1. grow: grow each island outward one texel ring at a time (each new texel copies the texel of a
         filled neighbour, i.e. its nearest island texel), so the texels next to an island always carry
         that island's own colour; two islands only meet half way across the gap between them.
      2. what is still empty after `grow` rings gets a pull-push fill (smooth averages of the islands)."""
    h, w = mask.shape
    src = np.where(mask, np.arange(h * w, dtype=np.int32).reshape(h, w), -1)
    for _ in range(grow):
        nxt = src.copy()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            s_ = np.roll(np.roll(src, dy, 0), dx, 1)
            take = (nxt < 0) & (s_ >= 0)
            nxt[take] = s_[take]
        if (nxt == src).all():
            break
        src = nxt
    m = src >= 0
    new = m & ~mask
    flat = a.reshape(h * w, -1)
    a[new] = flat[src[new]]
    if m.all():
        return a
    pyr = []
    c, mm = a.copy(), m.astype(np.float32)
    for _ in range(levels):                       # pull: masked averages down to coarse levels
        pyr.append((c, mm))
        hh, ww = mm.shape
        if hh < 2 or ww < 2:
            break
        cw = (c * mm[..., None]).reshape(hh // 2, 2, ww // 2, 2, -1).sum((1, 3))
        mw = mm.reshape(hh // 2, 2, ww // 2, 2).sum((1, 3))
        c = cw / np.maximum(mw, 1e-6)[..., None]
        mm = (mw > 0).astype(np.float32)
    up = c
    for c_, m_ in reversed(pyr):                  # push: holes take the next coarser level
        hh, ww = m_.shape
        if up.shape[0] != hh:
            up = np.repeat(np.repeat(up, 2, 0), 2, 1)[:hh, :ww]
        up = np.where(m_[..., None] > 0, c_, up)
    a[~m] = up[~m]
    return a


def bake_atlas(objs, tag, size, out_dir, ao_dist=0.25, ao_samples=48, final_name=None, ao_strength=1.0,
               flip_green=False, unwrap=True, fill=False):
    """
    Bake every procedural material on objs into one atlas: <tag>_albedo.png, <tag>_orm.png (R occlusion,
    G roughness, B metallic) and <tag>_normal.png in out_dir. Then gives every object one glTF-ready
    material using them. Returns that material.
    fill=True: the empty atlas space is filled outward from the islands (fill_empty), not left black.
    """
    os.makedirs(out_dir, exist_ok=True)
    if unwrap:
        uv_atlas(objs)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.render.bake.margin = max(4, size // 128)
    sc.render.bake.margin_type = 'EXTEND'
    mats = []
    for o in objs:
        for s in o.material_slots:
            if s.material and s.material not in mats:
                mats.append(s.material)
    targets = {}

    def target(img):
        for mat in mats:
            nt = mat.node_tree
            n = nt.nodes.get('__bake') or nt.nodes.new('ShaderNodeTexImage')
            n.name = '__bake'
            n.image = img
            nt.nodes.active = n
            n.select = True

    set_active(objs[0], objs[1:])
    res = {}
    passes = (('albedo', 'EMIT', False), ('rough', 'EMIT', True), ('metal', 'EMIT', True),
              ('normal', 'NORMAL', True), ('ao', 'AO', True))
    if fill:
        passes = (('mask', 'EMIT', True),) + passes
    for ch, kind, data in passes:
        img = _img(f'{tag}_{ch}', size, data)
        target(img)
        for mat in mats:
            _route(mat, 'bsdf' if kind != 'EMIT' else ch)
        sc.cycles.samples = ao_samples if kind == 'AO' else (1 if ch == 'mask' else 4)
        if kind == 'AO':
            sc.world.light_settings.distance = ao_dist
        print(f'[bake] {tag} {ch} {size}px ...', flush=True)
        set_active(objs[0], objs[1:])
        mg = 0 if fill else sc.render.bake.margin      # with fill the margin is grown afterwards, per island
        bpy.ops.object.bake(type=kind, normal_space='TANGENT', margin=mg,
                            margin_type='EXTEND', use_clear=True, use_selected_to_active=False)
        res[ch] = img
    for mat in mats:
        _route(mat, 'bsdf')

    # compose: albedo stays as is; ORM = (ao, rough, metal); normal as is
    def px(img):
        a = np.empty(size * size * 4, dtype=np.float32)
        img.pixels.foreach_get(a)
        return a.reshape(size, size, 4)

    if fill:
        mask = px(res.pop('mask'))[..., 0] > 0.5
        print(f'[bake] {tag} islands cover {mask.mean() * 100:.1f} % of the atlas; filling the rest', flush=True)
        keys = list(res)
        a = np.concatenate([px(res[k])[..., :3] for k in keys], -1)
        fill_empty(a, mask)
        for i, k in enumerate(keys):
            p_ = px(res[k])
            p_[..., :3] = a[..., 3 * i:3 * i + 3]
            res[k].pixels.foreach_set(p_.ravel())

    ao = px(res['ao'])[..., 0]
    if ao_strength != 1.0:
        ao = 1.0 - (1.0 - ao) * ao_strength
    orm = np.stack([ao, px(res['rough'])[..., 0], px(res['metal'])[..., 0], np.ones_like(ao)], -1)
    im_orm = _img(f'{tag}_orm', size, True)
    im_orm.pixels.foreach_set(orm.ravel())
    nrm = px(res['normal'])
    if flip_green:
        nrm[..., 1] = 1.0 - nrm[..., 1]
    res['normal'].pixels.foreach_set(nrm.ravel())
    for key, im in (('albedo', res['albedo']), ('orm', im_orm), ('normal', res['normal'])):
        im.filepath_raw = os.path.join(out_dir, f'{tag}_{key}.png')
        im.file_format = 'PNG'
        im.save()
    # final material
    fm = gltf_material(final_name or f'{tag}_mat', res['albedo'], im_orm, res['normal'])
    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(fm)
    return fm


def gltf_material(name, albedo, orm, normal):
    mat = bpy.data.materials.new(name)
    try:
        mat.use_nodes = True
    except Exception:
        pass
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    ta = nt.nodes.new('ShaderNodeTexImage'); ta.image = albedo
    nt.links.new(ta.outputs['Color'], bsdf.inputs['Base Color'])
    to = nt.nodes.new('ShaderNodeTexImage'); to.image = orm
    sep = nt.nodes.new('ShaderNodeSeparateColor')
    nt.links.new(to.outputs['Color'], sep.inputs[0])
    nt.links.new(sep.outputs['Green'], bsdf.inputs['Roughness'])
    nt.links.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])
    tn = nt.nodes.new('ShaderNodeTexImage'); tn.image = normal
    nm = nt.nodes.new('ShaderNodeNormalMap')
    nt.links.new(tn.outputs['Color'], nm.inputs['Color'])
    nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    # occlusion for the glTF exporter: a node group named "glTF Material Output" with an Occlusion input
    grp = bpy.data.node_groups.get('glTF Material Output')
    if not grp:
        grp = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        grp.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
        grp.interface.new_socket('Thickness', in_out='INPUT', socket_type='NodeSocketFloat')
    gn = nt.nodes.new('ShaderNodeGroup'); gn.node_tree = grp
    nt.links.new(sep.outputs['Red'], gn.inputs['Occlusion'])
    return mat


# ------------------------------------------------------------------------- export
def export_glb(path, objs=None, animations=False, extra=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if objs is not None:
        set_active(objs[0], objs[1:])
    kw = dict(filepath=path, export_format='GLB', use_selection=objs is not None, export_yup=True,
              export_apply=False, export_tangents=True, export_image_format='AUTO',
              export_animations=animations, export_extras=False, export_cameras=False, export_lights=False)
    if extra:
        kw.update(extra)
    bpy.ops.export_scene.gltf(**kw)
    print('[export]', path, os.path.getsize(path), flush=True)


# ------------------------------------------------------------------------- geometry helpers
def sweep(name, path, profile, frames, closed_profile=True, caps=True, smooth=True):
    """
    Extrude a 2D profile [(a, b), ...] along a path of points (Blender space). frames[i] = (A, Bv)
    unit vectors giving the profile's a and b axes at each path point.
    """
    verts, faces = [], []
    n = len(profile)
    for p, (ax, bx) in zip(path, frames):
        for a, b in profile:
            verts.append(p + ax * a + bx * b)
    rings = len(path)
    for i in range(rings - 1):
        for j in range(n if closed_profile else n - 1):
            j2 = (j + 1) % n
            faces.append((i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j))
    if caps and closed_profile:
        faces.append(tuple(range(n))[::-1])
        faces.append(tuple((rings - 1) * n + j for j in range(n)))
    ob = mesh_obj(name, verts, faces, smooth)
    if caps and closed_profile:       # closed solid: make every face point outward
        bm = bmesh.new(); bm.from_mesh(ob.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(ob.data); bm.free()
    return ob


def rounded_box(name, size, radius=0.01, segments=3, center=(0, 0, 0)):
    """A box (Blender space size) with bevelled edges."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = size
    bpy.ops.object.transform_apply(scale=True)
    if radius > 0:
        m = ob.modifiers.new('bv', 'BEVEL')
        m.width = radius
        m.segments = segments
        m.limit_method = 'NONE'
        apply_mods(ob)
    shade_smooth(ob)
    return ob


def cylinder(name, r, depth, verts=16, loc=(0, 0, 0), rot=(0, 0, 0), r2=None, caps=True):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=r if r2 is None else r2, depth=depth,
                                    location=loc, rotation=rot, end_fill_type='NGON' if caps else 'NOTHING')
    ob = bpy.context.active_object
    ob.name = name
    shade_smooth(ob)
    return ob


def tube_along(name, pts, r, sides=10):
    """A round tube through Blender-space points (rotation-minimising frames)."""
    path = [Vector(p) for p in pts]
    frames = []
    prev_a = None
    for i, p in enumerate(path):
        t = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
        if prev_a is None:
            up = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
            a = t.cross(up).normalized()
        else:
            a = (prev_a - t * prev_a.dot(t)).normalized()
        b = t.cross(a).normalized()
        frames.append((a, b))
        prev_a = a
    prof = [(r * math.cos(2 * math.pi * k / sides), r * math.sin(2 * math.pi * k / sides)) for k in range(sides)]
    return sweep(name, path, prof, frames)


def assign(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    return ob


def hermite(pts, t):
    """Monotone cubic through (t, value) control points (Fritsch-Carlson), clamped at the ends."""
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    n = len(pts)
    if t <= xs[0]:
        return ys[0]
    if t >= xs[-1]:
        return ys[-1]
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else 0.5 * (d[i - 1] + d[i]) for i in range(1, n - 1)] + [d[-1]]
    for i in range(n - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
        else:
            a, b = m[i] / d[i], m[i + 1] / d[i]
            s = a * a + b * b
            if s > 9:
                k = 3 / math.sqrt(s)
                m[i], m[i + 1] = k * a * d[i], k * b * d[i]
    i = max(j for j in range(n - 1) if xs[j] <= t)
    h = xs[i + 1] - xs[i]
    u = (t - xs[i]) / h
    return ((2 * u ** 3 - 3 * u ** 2 + 1) * ys[i] + (u ** 3 - 2 * u ** 2 + u) * h * m[i]
            + (-2 * u ** 3 + 3 * u ** 2) * ys[i + 1] + (u ** 3 - u ** 2) * h * m[i + 1])


def preview(path, objs_center=(0, 0, 0.3), cam_loc=(4, -4, 2), size=(960, 540), samples=48, sun=(35, 0, 120),
            lens=40, target=None):
    """A quick Cycles still of the current scene (for checking only)."""
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.view_settings.view_transform = 'AgX'
    if not sc.world:
        sc.world = bpy.data.worlds.new('World')
    w = sc.world
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (0.55, 0.62, 0.7, 1)
    bg.inputs['Strength'].default_value = 0.9
    cam = bpy.data.objects.get('__cam') or link(bpy.data.objects.new('__cam', bpy.data.cameras.new('__cam')))
    cam.data.lens = lens
    cam.location = cam_loc
    tgt = Vector(target or objs_center)
    d = (tgt - Vector(cam_loc))
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    sc.camera = cam
    sl = bpy.data.objects.get('__sun') or link(bpy.data.objects.new('__sun', bpy.data.lights.new('__sun', 'SUN')))
    sl.data.energy = 3.5
    sl.data.angle = math.radians(2)
    sl.rotation_euler = [math.radians(a) for a in sun]
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
