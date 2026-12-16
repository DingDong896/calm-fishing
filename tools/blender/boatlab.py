"""
BoatLab: hulls for the game's three boats, modelled in Blender with Python (original designs).

Each hull is lofted from cross-sections along its length (t: 0 transom .. 1 bow):
a V-bottom that flares into the topsides, a sheer line that rises toward the bow,
a raked stem and a flat transom. The shell is given real wall thickness (so the
gunwale has a rounded top), then smoothed. A boot stripe, a wooden rub rail and a
deck that fits inside the hull are separate parts so the game can colour them.

Parts are authored in three.js boat space (x across, y up, z toward the bow,
waterline y = 0) and converted to Blender's Z-up; sizes match src/world/Boat.js.
"""
import bpy, bmesh, math
from mathutils import Vector

def B(x, y, z): return (x, -z, y)

def lab():
    col = bpy.data.collections.get('BoatLab') or bpy.data.collections.new('BoatLab')
    if col.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(col)
    return col

def _replace(name):
    o = bpy.data.objects.get(name)
    if o: bpy.data.objects.remove(o, do_unlink=True)

def finish(obj, subdiv=1, solidify=0.0, offset=-1.0):
    if solidify:
        m = obj.modifiers.new('sol', 'SOLIDIFY'); m.thickness = solidify; m.offset = offset; m.use_even_offset = True
    if subdiv:
        m = obj.modifiers.new('sub', 'SUBSURF'); m.levels = subdiv; m.render_levels = subdiv
    if obj.modifiers:
        dg = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(obj.evaluated_get(dg))
        obj.modifiers.clear(); old = obj.data; obj.data = me; bpy.data.meshes.remove(old)
    for p in obj.data.polygons: p.use_smooth = True
    return obj

def smooth(pts, t):
    """Monotone cubic (Fritsch-Carlson) through (t, value) control points: fair curves, no wobble."""
    n = len(pts)
    if t <= pts[0][0]: return pts[0][1]
    if t >= pts[-1][0]: return pts[-1][1]
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2 for i in range(1, n - 1)] + [d[-1]]
    for i in range(n - 1):
        if d[i] == 0: m[i] = m[i + 1] = 0.0
        else:
            a, b = m[i] / d[i], m[i + 1] / d[i]
            s = a * a + b * b
            if s > 9: k = 3 / math.sqrt(s); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]
    i = max(j for j in range(n - 1) if xs[j] <= t)
    h = xs[i + 1] - xs[i]; u = (t - xs[i]) / h
    h00 = 2 * u**3 - 3 * u**2 + 1; h10 = u**3 - 2 * u**2 + u; h01 = -2 * u**3 + 3 * u**2; h11 = u**3 - u**2
    return h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1]

class Hull:
    """Hull lines. beam/sheer/keel are (t, value) control points; L is the length."""
    def __init__(self, L, beam, sheer, keel, flare=0.75, chine=0.55):
        self.L, self.beam, self.sheer, self.keel, self.flare, self.chine = L, beam, sheer, keel, flare, chine

    def point(self, t, u, side):
        """Hull surface point. u: 0 at the keel .. 1 at the gunwale; side: +1 starboard (+x), -1 port."""
        hb = max(smooth(self.beam, t), 0.002)
        top = smooth(self.sheer, t); kl = smooth(self.keel, t)
        # V-bottom up to the chine, then flared topsides (sin/cos shaping gives a soft chine)
        phi = u * math.pi / 2
        x = hb * math.sin(phi) ** self.flare
        y = kl + (top - kl) * (1 - math.cos(phi)) ** self.chine
        z = (t - 0.5) * self.L
        return side * x, y, z

    def half_width_at(self, t, y, inset=0.0):
        """Inside half-width of the hull at height y (for fitting the deck)."""
        lo, hi = 0.0, 1.0
        for _ in range(30):
            mid = (lo + hi) / 2
            if self.point(t, mid, 1)[1] < y: lo = mid
            else: hi = mid
        return max(self.point(t, lo, 1)[0] - inset, 0.0)

def build_shell(name, hull, rows=48, seg=16, thick=0.04):
    """Outer skin from port gunwale, under the keel, to starboard gunwale; transom panel at the stern."""
    _replace(name)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    grid = []
    for i in range(rows + 1):
        t = i / rows
        row = [bm.verts.new(B(*hull.point(t, 1 - k / seg, -1))) for k in range(seg)]   # port, gunwale -> keel
        row += [bm.verts.new(B(*hull.point(t, k / seg, 1))) for k in range(seg + 1)]   # keel -> starboard gunwale
        grid.append(row)
    n = len(grid[0])
    for i in range(rows):
        for j in range(n - 1):
            f = bm.faces.new((grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]))
            for loop, uu, vv in zip(f.loops, [j / (n - 1), (j + 1) / (n - 1), (j + 1) / (n - 1), j / (n - 1)], [i / rows] * 2 + [(i + 1) / rows] * 2):
                loop[uv].uv = (uu, vv)
    bm.normal_update()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return finish(obj, 1, solidify=thick, offset=-1.0)

def u_at(hull, t, y):
    """Surface parameter u where the hull section at t reaches height y."""
    lo, hi = 0.0, 1.0
    for _ in range(30):
        mid = (lo + hi) / 2
        if hull.point(t, mid, 1)[1] < y: lo = mid
        else: hi = mid
    return lo

def build_transom(name, hull, thick=0.04, seg=40):
    """A flat stern panel: the t=0 section filled with a fan, slightly thick, set just inside the shell end."""
    _replace(name)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    pts = [hull.point(0.0, 1 - k / seg, -1) for k in range(seg)] + [hull.point(0.0, k / seg, 1) for k in range(seg + 1)]
    cy = sum(p[1] for p in pts) / len(pts)
    for dz in (0.004, thick):
        ring = [bm.verts.new(B(x * 0.995, y, z + dz)) for x, y, z in pts]
        c = bm.verts.new(B(0, cy, pts[0][2] + dz))
        for j in range(len(ring)):
            if j == len(ring) - 1: ring.append(ring[0])   # close across the top edge
            f = bm.faces.new((ring[j], ring[j + 1], c) if dz > 0.01 else (ring[j + 1], ring[j], c))
            for loop in f.loops: loop[uv].uv = (0.5, 0.5)
    bm.normal_update()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    for p in obj.data.polygons: p.use_smooth = False
    return obj

def build_band(name, hull, y0, y1, rows=64, seg=3, push=0.006, t_end=0.985):
    """A painted band on the outside of the hull between heights y0..y1 (both sides), following the sheer rise."""
    _replace(name)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    for side in (-1, 1):
        grid = []
        for i in range(rows + 1):
            t = t_end * i / rows
            rise = smooth(hull.sheer, t) - smooth(hull.sheer, 0.5)
            row = []
            for k in range(seg + 1):
                u = u_at(hull, t, y0 + rise + (y1 - y0) * k / seg)
                x, y, z = hull.point(t, u, side)
                # push slightly outward along the surface normal (approximate: outward in x and down a touch)
                row.append(bm.verts.new(B(x + side * push, y, z)))
            grid.append(row)
        for i in range(rows):
            for k in range(seg):
                vs = (grid[i][k], grid[i + 1][k], grid[i + 1][k + 1], grid[i][k + 1])
                f = bm.faces.new(vs if side > 0 else tuple(reversed(vs)))
                for loop in f.loops: loop[uv].uv = (i / rows, k / seg)
    bm.normal_update()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return finish(obj, 0)

def build_rail(name, hull, r=0.03, rows=60, ring=8, drop=0.0):
    """A rounded rub rail following the sheer line on both sides, meeting at the bow."""
    _replace(name)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    path = []
    for side in (-1, 1):
        rng = range(rows + 1) if side < 0 else range(rows, -1, -1)
        for i in rng:
            t = i / rows * 0.995
            x, y, z = hull.point(t, 1.0, -side)
            path.append(Vector((x - side * 0.0, y - drop, z)))
    # sweep a small circle along the path
    rings_v = []
    for p_i, p in enumerate(path):
        a = path[max(p_i - 1, 0)]; b = path[min(p_i + 1, len(path) - 1)]
        tng = (b - a).normalized()
        up = Vector((0, 1, 0)); nrm = tng.cross(up).normalized(); bin_ = nrm.cross(tng).normalized()
        rv = []
        for k in range(ring):
            ang = k / ring * 2 * math.pi
            q = p + nrm * math.cos(ang) * r + bin_ * math.sin(ang) * r
            rv.append(bm.verts.new(B(q.x, q.y, q.z)))
        rings_v.append(rv)
    for i in range(len(rings_v) - 1):
        for k in range(ring):
            f = bm.faces.new((rings_v[i][k], rings_v[i][(k + 1) % ring], rings_v[i + 1][(k + 1) % ring], rings_v[i + 1][k]))
            for loop in f.loops: loop[uv].uv = (i / len(rings_v), k / ring)
    bm.normal_update(); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return finish(obj, 0)

def build_deck(name, hull, deck_y, rows=40, inset=0.045, t_end=0.97):
    """Flat deck at deck_y filling the inside of the hull, with planking-friendly UVs (u across, v along, in metres)."""
    _replace(name)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    L = hull.L
    grid = []
    for i in range(rows + 1):
        t = 0.02 + (t_end - 0.02) * i / rows
        hw = hull.half_width_at(t, deck_y, inset)
        z = (t - 0.5) * L
        grid.append([bm.verts.new(B(-hw, deck_y, z)), bm.verts.new(B(0, deck_y, z)), bm.verts.new(B(hw, deck_y, z))])
    for i in range(rows):
        for k in range(2):
            f = bm.faces.new((grid[i][k], grid[i][k + 1], grid[i + 1][k + 1], grid[i + 1][k]))
            for loop in f.loops:
                co = loop.vert.co
                loop[uv].uv = (co.x * 2, -co.y * 2)  # Blender x/-y -> metres across / along (planks repeat every 0.5 m)
    bm.normal_update()
    for f in bm.faces:
        if f.normal.z < 0: f.normal_flip()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return finish(obj, 0)

def color(obj, name, rgb, rough=0.5):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name); mat.use_nodes = True
    b = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = rough
    obj.data.materials.clear(); obj.data.materials.append(mat)
