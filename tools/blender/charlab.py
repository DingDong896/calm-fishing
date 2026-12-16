"""
CharLab: the angler's body parts, modelled in Blender with Python (original work).

Parts are authored directly in three.js coordinates (x right, y up, z forward) and
converted to Blender's Z-up on the way in, so after glTF export they land exactly
where src/player/Character.js expects them: each part is built in its parent
joint's local space (head parts in head space, shirt in torso space, and so on).
"""
import bpy, bmesh, math
from mathutils import Vector

def B(x, y, z):
    """three.js (x, y, z) -> Blender (x, -z, y). The glTF exporter undoes this."""
    return (x, -z, y)

def lab():
    col = bpy.data.collections.get('CharLab') or bpy.data.collections.new('CharLab')
    if col.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(col)
    return col

def _replace(name):
    o = bpy.data.objects.get(name)
    if o: bpy.data.objects.remove(o, do_unlink=True)

def finish(obj, subdiv=1, solidify=0.0):
    if solidify:
        m = obj.modifiers.new('sol', 'SOLIDIFY'); m.thickness = solidify; m.offset = -1
    if subdiv:
        m = obj.modifiers.new('sub', 'SUBSURF'); m.levels = subdiv; m.render_levels = subdiv
    if obj.modifiers:
        dg = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(obj.evaluated_get(dg))
        obj.modifiers.clear(); old = obj.data; obj.data = me; bpy.data.meshes.remove(old)
    for p in obj.data.polygons: p.use_smooth = True
    return obj

def sweep(name, rings, seg, ring_fn, cap_start=True, cap_end=True, closed=True):
    """Generic loft: ring_fn(t, j, seg) -> three.js (x, y, z) for ring t in [0,1], point j.
    UVs: u = j/seg around, v = t along. Caps close the ends with a centre vertex."""
    _replace(name)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    grid = []
    n = seg if closed else seg + 1
    for i in range(rings + 1):
        t = i / rings
        grid.append([bm.verts.new(B(*ring_fn(t, j, seg))) for j in range(n)])
    for i in range(rings):
        for j in range(seg):
            j2 = (j + 1) % n if closed else j + 1
            f = bm.faces.new((grid[i][j], grid[i][j2], grid[i + 1][j2], grid[i + 1][j]))
            for loop, uu, vv in zip(f.loops, [j / seg, (j + 1) / seg, (j + 1) / seg, j / seg], [i / rings, i / rings, (i + 1) / rings, (i + 1) / rings]):
                loop[uv].uv = (uu, vv)
    for idx, do, rev in ((0, cap_start, True), (rings, cap_end, False)):
        if not do or not closed: continue
        ring = grid[idx]
        c = bm.verts.new(sum((v.co for v in ring), Vector()) / len(ring))
        for j in range(seg):
            vs = (ring[(j + 1) % seg], ring[j], c) if rev else (ring[j], ring[(j + 1) % seg], c)
            f = bm.faces.new(vs)
            for loop in f.loops: loop[uv].uv = (j / seg, idx / rings)
    bm.normal_update()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return obj

def superellipse(rx, rz_front, rz_back, th, e=2.2):
    """Point on a superellipse ring in the x/z plane; th=0 at the front (+z), going toward +x."""
    s, c = math.sin(th), math.cos(th)
    k = 2.0 / e
    x = rx * math.copysign(abs(s) ** k, s)
    z = (rz_front if c > 0 else rz_back) * math.copysign(abs(c) ** k, c)
    return x, z

def lerp_pts(pts, t):
    if t <= pts[0][0]: return pts[0][1]
    for (a, va), (b, vb) in zip(pts, pts[1:]):
        if t <= b:
            u = (t - a) / (b - a); u = u * u * (3 - 2 * u)
            return va + (vb - va) * u
    return pts[-1][1]


def hat_lining():
    """Inside of the straw hat's crown plus a sweatband ring that meets the hair, so the hat
    reads as solid from below. A lathe of (r, z) points, normals facing into the hat."""
    _replace('hat_lining')
    prof = [(0.128, 0.096), (0.150, 0.100), (0.171, 0.104), (0.172, 0.160), (0.164, 0.215),
            (0.150, 0.236), (0.122, 0.252), (0.080, 0.262), (0.035, 0.266), (0.0, 0.267)]
    SEG = 48
    bm = bmesh.new(); rings = []
    for (r, z) in prof:
        if r == 0: rings.append([bm.verts.new((0, 0, z))] * SEG); continue
        rings.append([bm.verts.new((r * math.cos(2 * math.pi * j / SEG), r * math.sin(2 * math.pi * j / SEG), z)) for j in range(SEG)])
    for A, Bv in zip(rings, rings[1:]):
        for j in range(SEG):
            k = (j + 1) % SEG; vs = []
            for v in (A[j], A[k], Bv[k], Bv[j]):
                if v not in vs: vs.append(v)
            bm.faces.new(vs)
    bm.normal_update()
    f = next(f for f in bm.faces if abs(f.calc_center_median().z - 0.13) < 0.03)
    c = f.calc_center_median()
    if f.normal.dot(Vector((c.x, c.y, 0)).normalized()) > 0:
        for f in bm.faces: f.normal_flip()
    me = bpy.data.meshes.new('hat_lining'); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new('hat_lining', me); lab().objects.link(o)
    for p in me.polygons: p.use_smooth = True
    return o
