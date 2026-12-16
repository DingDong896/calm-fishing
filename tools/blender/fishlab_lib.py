"""
FishLab: procedural fish parts for the game, modelled in Blender with Python.
Everything is generated from numbers here (original work, no imported assets).

Axes: Blender is Z-up. Parts are built with the nose toward -Y, back toward +Z,
width along X, which the glTF exporter turns into three.js space with the nose
toward +Z, back toward +Y. Bodies are 1 unit long.

UV layout matches the game's painted skins (src/fishing/fishModel.js):
u runs around the body from the belly (0) over the back (0.5) to the belly (1),
and v runs along it from the tail (0) to the nose (1).
"""
import bpy, bmesh, math
from mathutils import Vector

def lab():
    col = bpy.data.collections.get('FishLab') or bpy.data.collections.new('FishLab')
    if col.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(col)
    return col

def interp(pts, s):
    """Catmull-Rom through (s, value) control points."""
    if s <= pts[0][0]: return pts[0][1]
    if s >= pts[-1][0]: return pts[-1][1]
    for i in range(len(pts) - 1):
        if pts[i][0] <= s <= pts[i + 1][0]:
            p0 = pts[max(i - 1, 0)][1]; p1 = pts[i][1]; p2 = pts[i + 1][1]; p3 = pts[min(i + 2, len(pts) - 1)][1]
            t = (s - pts[i][0]) / (pts[i + 1][0] - pts[i][0])
            return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3)

def _replace(name):
    old = bpy.data.objects.get(name)
    if old: bpy.data.objects.remove(old, do_unlink=True)

def _finish(obj, subdiv=1, smooth=True):
    if subdiv:
        mod = obj.modifiers.new('sub', 'SUBSURF'); mod.levels = subdiv; mod.render_levels = subdiv
        dg = bpy.context.evaluated_depsgraph_get()
        newme = bpy.data.meshes.new_from_object(obj.evaluated_get(dg))
        obj.modifiers.clear(); old = obj.data; obj.data = newme; bpy.data.meshes.remove(old)
    for p in obj.data.polygons: p.use_smooth = smooth
    return obj

def make_body(name, top, bottom, width, expo=2.2, rings=44, seg=32, gill=0.03, mouth=0.012):
    """Fish body from rings along the length (s: 0 tail .. 1 nose), each a superellipse with its
    own back height (top), belly depth (bottom) and half-width. Adds a gill-cover lip and a mouth crease."""
    _replace(name)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new('UVMap')
    grid = []
    for i in range(rings + 1):
        s = i / rings
        t = max(interp(top, s), 0.0005); b = max(interp(bottom, s), 0.0005); w = max(interp(width, s), 0.0005)
        row = []
        for j in range(seg):
            th = j / seg * 2 * math.pi
            sx, cz = math.sin(th), -math.cos(th)
            e = 2.0 / expo
            x = w * math.copysign(abs(sx) ** e, sx)
            z = (t if cz > 0 else b) * math.copysign(abs(cz) ** e, cz)
            x *= 1 + gill * math.exp(-((s - 0.76) / 0.018) ** 2) * abs(sx)
            if s > 0.9:
                k = math.exp(-((th - math.pi * 0.32) / 0.12) ** 2) + math.exp(-((th - math.pi * 1.68) / 0.12) ** 2)
                x *= 1 - mouth / max(w, 0.01) * k * (s - 0.9) * 10
            row.append(bm.verts.new((x, -(s - 0.5), z)))
        grid.append(row)
    for i in range(rings):
        for j in range(seg):
            f = bm.faces.new((grid[i][j], grid[i][(j + 1) % seg], grid[i + 1][(j + 1) % seg], grid[i + 1][j]))
            for loop, uu, vv in zip(f.loops, [j / seg, (j + 1) / seg, (j + 1) / seg, j / seg], [i / rings, i / rings, (i + 1) / rings, (i + 1) / rings]):
                loop[uv].uv = (uu, vv)
    for idx, rev in ((0, True), (rings, False)):
        ring = grid[idx]
        c = bm.verts.new(sum((v.co for v in ring), Vector()) / seg)
        for j in range(seg):
            vs = (ring[(j + 1) % seg], ring[j], c) if rev else (ring[j], ring[(j + 1) % seg], c)
            f = bm.faces.new(vs)
            for loop in f.loops: loop[uv].uv = (j / seg, idx / rings)
    bm.normal_update()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return _finish(obj, 1)

def make_fin(name, outline, base, rays=22, steps=10, thick=0.006, ridge=0.0016, plane='side'):
    """A fin with real rays: vertices run from points along the base line out to points along the
    outline, with alternating ridges so light catches the rays; thin and double sided (solidified).
    outline/base: lists of (x, y) in fin space where x runs forward (toward the nose) and y outward
    (up for dorsal/tail, down for anal). plane='side' puts it in the fish's side plane (Y/Z)."""
    _replace(name)
    def sample(poly, t):
        L = [0]
        for a, b in zip(poly, poly[1:]): L.append(L[-1] + math.dist(a, b))
        d = t * L[-1]
        for k in range(len(poly) - 1):
            if L[k] <= d <= L[k + 1] or k == len(poly) - 2:
                u = (d - L[k]) / max(L[k + 1] - L[k], 1e-9)
                return (poly[k][0] + (poly[k + 1][0] - poly[k][0]) * u, poly[k][1] + (poly[k + 1][1] - poly[k][1]) * u)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
    grid = []
    for i in range(rays + 1):
        t = i / rays
        B = sample(base, t); E = sample(outline, t)
        row = []
        for j in range(steps + 1):
            k = j / steps
            x = B[0] + (E[0] - B[0]) * k; y = B[1] + (E[1] - B[1]) * k
            bump = ridge * (1 if i % 2 else -1) * math.sin(k * math.pi) * (0.4 + 0.6 * k)
            # side plane: fin-x -> Blender -Y (forward), fin-y -> Z, thickness along X
            row.append(bm.verts.new((bump, -x, y) if plane == 'side' else (x, y, bump)))
        grid.append(row)
    for i in range(rays):
        for j in range(steps):
            f = bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
            for loop, uu, vv in zip(f.loops, [i / rays, (i + 1) / rays, (i + 1) / rays, i / rays], [j / steps, j / steps, (j + 1) / steps, (j + 1) / steps]):
                loop[uv].uv = (uu, vv)
    bm.normal_update()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    sol = obj.modifiers.new('thick', 'SOLIDIFY'); sol.thickness = thick; sol.offset = 0
    dg = bpy.context.evaluated_depsgraph_get()
    newme = bpy.data.meshes.new_from_object(obj.evaluated_get(dg))
    obj.modifiers.clear(); old = obj.data; obj.data = newme; bpy.data.meshes.remove(old)
    for p in obj.data.polygons: p.use_smooth = True
    return obj

def curve(pts, n=24):
    """Smooth a list of (x, y) control points into n+1 points (Catmull-Rom by arc index)."""
    out = []
    m = len(pts) - 1
    for i in range(n + 1):
        t = i / n * m
        k = min(int(t), m - 1); u = t - k
        p0 = pts[max(k - 1, 0)]; p1 = pts[k]; p2 = pts[k + 1]; p3 = pts[min(k + 2, m)]
        out.append(tuple(0.5 * ((2 * p1[a]) + (-p0[a] + p2[a]) * u + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * u * u + (-p0[a] + 3 * p1[a] - 3 * p2[a] + p3[a]) * u ** 3) for a in (0, 1)))
    return out
