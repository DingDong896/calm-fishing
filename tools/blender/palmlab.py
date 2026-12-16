"""
PalmLab: the island's coconut palms, modelled in Blender with Python (original work).

Three variants (palm_a, palm_b, palm_c), authored in three.js coordinates (x right, y up,
z forward; base at the origin, the trunk leaning toward +x) and exported with per-corner
vertex colours to public/models/palm_parts.glb. src/world/Scenery.js instances them.

Run inside Blender:  exec(open(r'<project>/tools/blender/palmlab.py').read()); build_all()
"""
import bpy, bmesh, math, random
from mathutils import Vector

OUT = r"C:/Users/brand/Desktop/Fishing Three.js/public/models/palm_parts.glb"


def B(v):
    """three.js (x, y, z) -> Blender (x, -z, y). The glTF exporter undoes this."""
    return Vector((v[0], -v[2], v[1]))


def hexc(h, k=1.0):
    h = h.lstrip('#')
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    lin = lambda c: (c / 12.92) if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (lin(r) * k, lin(g) * k, lin(b) * k, 1.0)


def mix(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(4))


class Builder:
    def __init__(self):
        self.bm = bmesh.new()
        self.col = self.bm.loops.layers.color.new('Col')

    def face(self, pts, cols):
        vs = [self.bm.verts.new(B(p)) for p in pts]
        f = self.bm.faces.new(vs)
        for l, c in zip(f.loops, cols):
            l[self.col] = c
        return f

    def finish(self, name):
        me = bpy.data.meshes.new(name)
        self.bm.normal_update()
        self.bm.to_mesh(me); self.bm.free()
        return me


def trunk(bd, rnd, L, H):
    """Curved, ringed trunk: each ring band flares slightly at its top lip."""
    P = lambda t: Vector((L * t * t, H * t, 0))
    rings, sides = 15, 10
    light, dark, lip = hexc('#a2805a'), hexc('#7d5f3f'), hexc('#5e4630')
    prev = None
    for k in range(rings + 1):
        t = k / rings
        c = P(t)
        d = (P(min(1, t + 0.01)) - P(max(0, t - 0.01))).normalized()
        side = Vector((0, 0, 1)); n1 = d.cross(side).normalized(); n2 = d.cross(n1).normalized()
        base_r = 0.21 - 0.09 * t + (0.05 if k == 0 else 0)
        ring_lo, ring_hi = [], []
        for j in range(sides):
            a = 2 * math.pi * (j + 0.5 * (k % 2)) / sides
            off = (n1 * math.cos(a) + n2 * math.sin(a))
            ring_lo.append(c + off * base_r)
            ring_hi.append(c + off * (base_r * 1.09) + d * 0.02)
        if prev is not None:
            pl = prev
            tone = mix(light, dark, rnd.random() * 0.5)
            for j in range(sides):
                jn = (j + 1) % sides
                # main band (darker at the bottom of each segment), then the lip
                bd.face([pl[j], pl[jn], ring_lo[jn], ring_lo[j]], [mix(tone, dark, 0.4)] * 2 + [tone] * 2)
                bd.face([ring_lo[j], ring_lo[jn], ring_hi[jn], ring_hi[j]], [tone, tone, lip, lip])
        prev = ring_hi
    return P(1), prev


def crown(bd, top):
    """A fibrous bulb where the fronds meet."""
    rings = [(0.0, 0.2), (0.12, 0.23), (0.28, 0.17), (0.38, 0.08), (0.42, 0.0)]
    cols = [hexc('#6b5a35'), hexc('#6f6a35'), hexc('#78803c'), hexc('#7f8a40'), hexc('#7f8a40')]
    sides = 10
    pts = []
    for (dy, r) in rings:
        pts.append([top + Vector((math.cos(2 * math.pi * j / sides) * r, dy - 0.15, math.sin(2 * math.pi * j / sides) * r)) for j in range(sides)])
    for i in range(len(rings) - 1):
        for j in range(sides):
            jn = (j + 1) % sides
            bd.face([pts[i][j], pts[i][jn], pts[i + 1][jn], pts[i + 1][j]], [cols[i], cols[i], cols[i + 1], cols[i + 1]])


def frond(bd, rnd, top, yaw, length, lift, dead=False):
    """One arching frond: a rachis with paired leaflets folded into a shallow V, drooping at the tip."""
    out = Vector((math.cos(yaw), 0, math.sin(yaw)))
    side = Vector((0, 1, 0)).cross(out).normalized()
    steps = 14
    def spine(s):
        x = s * length
        y = lift * x - (0.55 if not dead else 0.2) * x * x / length * 1.6
        if dead: y = -1.1 * s * length * 0.8
        return top + out * x + Vector((0, y, 0))
    base_c = hexc('#8f7448') if dead else hexc(rnd.choice(['#3f8a34', '#4a9638', '#3a7f30']))
    tip_c = hexc('#b79a62') if dead else hexc(rnd.choice(['#8cc152', '#9ccc55', '#7fb84a']))
    rach = hexc('#a39456') if not dead else hexc('#8a6f45')
    # rachis: a thin flat strip
    for i in range(steps):
        s0, s1 = i / steps, (i + 1) / steps
        a, b = spine(s0), spine(s1)
        w0, w1 = 0.035 * (1 - s0 * 0.8), 0.035 * (1 - s1 * 0.8)
        bd.face([a - side * w0, a + side * w0, b + side * w1, b - side * w1], [rach] * 4)
    # leaflets
    n = 22
    for i in range(1, n):
        s = i / n
        p = spine(s)
        tang = (spine(min(1, s + 0.02)) - spine(max(0, s - 0.02))).normalized()
        span = (0.62 if not dead else 0.35) * math.sin(math.pi * min(1.0, s * 1.15)) + 0.06
        c0, c1 = mix(base_c, tip_c, s * 0.6), mix(base_c, tip_c, 0.5 + s * 0.5)
        for sd in (-1, 1):
            # leaflets sweep forward and droop: a V fold along the rachis
            dirv = (side * sd * 0.9 + tang * 0.45 + Vector((0, -0.55 if not dead else -0.9, 0))).normalized()
            tip = p + dirv * span
            w = 0.05 * (1 - s * 0.5)
            q0 = p - tang * w; q1 = p + tang * w
            bd.face([q0, q1, tip + tang * 0.01, tip - tang * 0.01] if sd > 0 else [q1, q0, tip - tang * 0.01, tip + tang * 0.01],
                    [c0, c0, c1, c1])


def coconuts(bd, rnd, top):
    sides, rings = 8, 5
    for i in range(4):
        a = i * 1.6 + rnd.random()
        c = top + Vector((math.cos(a) * 0.18, -0.28 - rnd.random() * 0.06, math.sin(a) * 0.18))
        r = 0.11 + rnd.random() * 0.02
        col = hexc('#5b3d22') if i % 2 else hexc('#7c8a3a')
        grid = []
        for k in range(rings + 1):
            ph = math.pi * k / rings
            grid.append([c + Vector((math.sin(ph) * math.cos(2 * math.pi * j / sides) * r, math.cos(ph) * r * 1.1, math.sin(ph) * math.sin(2 * math.pi * j / sides) * r)) for j in range(sides)])
        for k in range(rings):
            for j in range(sides):
                jn = (j + 1) % sides
                bd.face([grid[k][j], grid[k + 1][j], grid[k + 1][jn], grid[k][jn]], [col] * 4)


def build(name, seed):
    rnd = random.Random(seed)
    L, H = 0.6 + rnd.random() * 1.0, 4.2 + rnd.random() * 1.2
    bd = Builder()
    top, _ = trunk(bd, rnd, L, H)
    crown(bd, top)
    fronds = 11
    for i in range(fronds):
        yaw = 2 * math.pi * i / fronds + rnd.random() * 0.35
        upper = i % 2 == 0
        dead = i == 4
        frond(bd, rnd, top + Vector((0, 0.1, 0)), yaw, 1.7 if dead else 2.3 + rnd.random() * 0.6,
              0.25 if upper else -0.05, dead)
    coconuts(bd, rnd, top)
    me = bd.finish(name)
    o = bpy.data.objects.get(name)
    if o: bpy.data.objects.remove(o, do_unlink=True)
    o = bpy.data.objects.new(name, me)
    col = bpy.data.collections.get('PalmLab') or bpy.data.collections.new('PalmLab')
    if col.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(col)
    col.objects.link(o)
    return o


def build_all(export=True):
    objs = [build('palm_a', 11), build('palm_b', 23), build('palm_c', 37)]
    for i, o in enumerate(objs):
        o.location = (40 + i * 6, -40, 0)
    if export:
        for o in bpy.context.view_layer.objects: o.select_set(False)
        for o in objs: o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                                  export_materials='NONE', export_vertex_color='ACTIVE',
                                  export_yup=True, export_animations=False)
    return objs
