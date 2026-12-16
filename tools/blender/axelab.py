"""
AxeLab: the woodcutter's hatchet, modelled in Blender with Python (original work).

One mesh, 'axe', with per-corner vertex colours (ash handle, steel head with a polished edge),
authored in three.js coordinates: the grip at the origin, the handle running up +y, the blade's
edge facing +z. Exported to public/models/axe_parts.glb; src/player/Player.js swings it.

Run inside Blender:  exec(open(r'<project>/tools/blender/axelab.py').read()); build()
"""
import bpy, bmesh, math, os
from mathutils import Vector

OUT = os.path.join(os.getcwd(), "public", "models", "axe_parts.glb")  # run from the project folder


def B(v):
    return Vector((v[0], -v[2], v[1]))


def hexc(h):
    h = h.lstrip('#')
    lin = lambda c: (c / 12.92) if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(lin(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1.0,)


def build(export=True):
    bm = bmesh.new()
    col = bm.loops.layers.color.new('Col')

    def face(pts, cols):
        f = bm.faces.new([bm.verts.new(B(p)) for p in pts])
        for l, c in zip(f.loops, cols if isinstance(cols, list) else [cols] * len(pts)):
            l[col] = c
        return f

    # ---- handle: oval section, gently S-curved, swelling at the butt (a knob stops it slipping)
    wood, grain, dark = hexc('#a7743f'), hexc('#8c5e31'), hexc('#6b4424')
    rings, sides = 16, 10
    y0, y1 = -0.09, 0.44
    def centre(t):
        y = y0 + (y1 - y0) * t
        return Vector((0, y, 0.012 * math.sin(t * math.pi * 1.6)))
    def radius(t):
        r = 0.016 + 0.004 * math.sin(t * math.pi)
        if t < 0.1: r += 0.010 * (1 - t / 0.1)      # butt knob
        return r
    grid = []
    for k in range(rings + 1):
        t = k / rings; c = centre(t); r = radius(t)
        grid.append([c + Vector((math.cos(2 * math.pi * j / sides) * r * 0.8, 0, math.sin(2 * math.pi * j / sides) * r * 1.15)) for j in range(sides)])
    for k in range(rings):
        for j in range(sides):
            jn = (j + 1) % sides
            c = grain if (j % 3 == 0) else wood
            if k == 0: c = dark
            face([grid[k][j], grid[k][jn], grid[k + 1][jn], grid[k + 1][j]], c)
    # caps
    for k, flip in ((0, True), (rings, False)):
        c = centre(k / rings)
        ring = grid[k] if not flip else list(reversed(grid[k]))
        for j in range(sides):
            jn = (j + 1) % sides
            face([c, ring[j], ring[jn]], dark)

    # ---- head: a steel wedge around the top of the handle, flaring to a curved edge at +z
    steel, steel_d, edge = hexc('#7e878d'), hexc('#5d656a'), hexc('#dfe6ea')
    hy0, hy1 = 0.33, 0.43          # height of the eye (where it grips the handle)
    # profile slices from the poll (back, z<0) to the bit (front, z>0): (z, half-thickness x, y-lo, y-hi)
    slices = [(-0.035, 0.022, hy0 + 0.01, hy1 - 0.01),
              (-0.02, 0.026, hy0, hy1),
              (0.025, 0.024, hy0, hy1),
              (0.06, 0.013, hy0 - 0.012, hy1 + 0.006),
              (0.10, 0.006, hy0 - 0.035, hy1 + 0.018),
              (0.125, 0.0015, hy0 - 0.05, hy1 + 0.025)]
    def corners(s):
        z, hx, ya, yb = s
        return [Vector((-hx, ya, z)), Vector((hx, ya, z)), Vector((hx, yb, z)), Vector((-hx, yb, z))]
    prev = None
    for i, s in enumerate(slices):
        cur = corners(s)
        if prev is not None:
            ca = edge if i == len(slices) - 1 else (steel if i < 4 else steel_d)
            cb = steel if i < 4 else steel_d
            for a in range(4):
                b = (a + 1) % 4
                cols = [cb, cb, ca, ca] if i == len(slices) - 1 else [cb, cb, cb, cb]
                face([prev[a], prev[b], cur[b], cur[a]], cols)
        prev = cur
    first, last = corners(slices[0]), corners(slices[-1])
    face(list(reversed(first)), steel_d)
    face(last, edge)
    # a little wooden wedge showing at the top of the eye
    face([Vector((-0.012, hy1 + 0.004, -0.012)), Vector((0.012, hy1 + 0.004, -0.012)), Vector((0.012, hy1 + 0.004, 0.012)), Vector((-0.012, hy1 + 0.004, 0.012))], dark)

    me = bpy.data.meshes.new('axe')
    bm.normal_update(); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.get('axe')
    if o: bpy.data.objects.remove(o, do_unlink=True)
    o = bpy.data.objects.new('axe', me)
    c = bpy.data.collections.get('AxeLab') or bpy.data.collections.new('AxeLab')
    if c.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(c)
    c.objects.link(o)
    o.location = (60, -40, 0)
    if export:
        for ob in bpy.context.view_layer.objects: ob.select_set(False)
        o.select_set(True); bpy.context.view_layer.objects.active = o
        bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                                  export_materials='NONE', export_vertex_color='ACTIVE',
                                  export_yup=True, export_animations=False)
    return o
