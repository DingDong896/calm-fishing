"""
FerryLab: the island's supply ferry, a small steel work boat for the photoreal look (an original design).

    "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
        --python tools/blender/ferrylab.py [-- --size 2048 --preview]

A hard-chine steel hull with bulwarks, a rail cap and a rubber rubbing strake, a white wheelhouse with
a roof rail, mast, radar and searchlight, an exhaust stack, and a working foredeck: cargo hatch, crates,
drums, a small deck crane, a windlass, bollards, tyre fenders, rope and a life ring. Every surface gets
a procedural material (painted steel with plate dishing, weld seams, rust streaks under the freeing ports,
boot top and antifouling, anti-slip deck paint, weathered wood, plastics, rubber, glass) baked into two
texture atlases with bakelab.py. Also a loose delivery crate, which the game leaves on the dock.
Output: assets_src/ferry_real/ferry_raw.glb, then compressed to public/models/ferry_real.glb:

    node node_modules/@gltf-transform/cli/bin/cli.js webp assets_src/ferry_real/ferry_raw.glb tmp1.glb --quality 86
    node node_modules/@gltf-transform/cli/bin/cli.js meshopt tmp1.glb public/models/ferry_real.glb

Boat space as src/world/Ferry.js: x across (+x = port), y up, z toward the bow, waterline y = 0;
the hull runs from z = -4 (transom) to z = 5 (stem), like the ferry it replaces. Node names the game uses:
  ferry_real (root) > ferry_body, ferry_gear;  delivery_crate (its own root: sits on the dock, base at y = 0)
"""
import bpy, bmesh, math, os, sys, random
import numpy as np
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in dir() else os.path.join(os.getcwd(), 'tools', 'blender')
sys.path.insert(0, HERE)
import importlib, bakelab
importlib.reload(bakelab)
from bakelab import B, mesh_obj, apply_mods, join, set_active, point_attr, const_attr, ensure_attrs, \
    proc_material, bake_atlas, export_glb, rounded_box, cylinder, tube_along, assign, hermite, link

ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'assets_src', 'ferry_real')
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
SIZE = int(argv[argv.index('--size') + 1]) if '--size' in argv else 2048
PREVIEW = '--preview' in argv
random.seed(11)

bakelab.reset()

# ============================================================================ hull lines
Z0, L = -4.0, 9.0
BEAM = [(0, 1.40), (0.25, 1.55), (0.55, 1.60), (0.75, 1.45), (0.88, 1.0), (0.96, 0.42), (1.0, 0.04)]  # half-beam at the rail
RAIL = [(0, 1.30), (0.5, 1.32), (0.8, 1.48), (1.0, 1.82)]                 # top of the bulwark
DECK = [(0, 0.86), (0.6, 0.88), (0.85, 0.97), (1.0, 1.16)]                # deck surface
KEEL = [(0, -0.28), (0.2, -0.47), (0.65, -0.50), (0.85, -0.36), (0.95, -0.05), (1.0, 0.55)]
CHF = [(0, 0.93), (0.6, 0.91), (0.85, 0.78), (1.0, 0.5)]                  # chine half-width / rail half-width
DEAD = [(0, 0.10), (0.5, 0.16), (0.85, 0.28), (1.0, 0.35)]                # chine height above the keel
TH = 0.06            # bulwark thickness
NT = 80              # stations along the hull


def zt(t):
    return Z0 + L * t


def tz(z):
    return (z - Z0) / L


def zr(t, y):
    """z of a hull point: the stem rakes forward, more the higher up (up to 0.3 m at the rail)."""
    k = max(0.0, (t - 0.82) / 0.18)
    return zt(t) + 0.3 * k * k * min(max((y + 0.5) / 2.3, 0.0), 1.0)


def lines(t):
    hb = max(hermite(BEAM, t), 0.03)
    rail, deck, kl = hermite(RAIL, t), hermite(DECK, t), hermite(KEEL, t)
    hc = hb * hermite(CHF, t)
    cy = min(kl + hermite(DEAD, t), deck - 0.2)
    return hb, rail, deck, kl, hc, cy


def side_x(t, y):
    """Outer half-width of the hull at height y (topsides only, y above the chine)."""
    hb, rail, deck, kl, hc, cy = lines(t)
    u = min(max((y - cy) / (rail - cy), 0.0), 1.0)
    return hc + (hb - hc) * (1 - (1 - u) ** 1.6)


def half_ring(t):
    """One side, from below the deck inside the bulwark, over the rail, down the topsides to the keel."""
    hb, rail, deck, kl, hc, cy = lines(t)
    xin = lambda y: max(side_x(t, y) - TH, 0.012)
    pts = [(xin(deck - 0.04), deck - 0.04)]
    for k in range(1, 5):                                   # inside of the bulwark, up to the rail
        y = deck - 0.04 + (rail - deck + 0.04) * k / 4
        pts.append((xin(y), y))
    nt_ = 16
    for k in range(nt_ + 1):                                # topsides, rail down to the chine
        u = 1 - k / nt_
        y = cy + (rail - cy) * u
        pts.append((hc + (hb - hc) * (1 - (1 - u) ** 1.6), y))
    nb_ = 10
    for k in range(1, nb_ + 1):                             # bottom, chine to the keel (slightly convex)
        u = 1 - k / nb_
        pts.append((hc * u, kl + (cy - kl) * (u ** 1.15)))
    return pts


rings = []
for i in range(NT + 1):
    t = (i / NT) ** 1.0
    h = half_ring(t)
    port = [(x, y, zr(t, y)) for x, y in h]
    star = [(-x, y, zr(t, y)) for x, y in reversed(h[:-1])]       # mirror, sharing the keel point
    rings.append(port + star)
NR = len(rings[0])


# ============================================================================ materials
def paint_steel(kind):
    """Painted steel. kind: hull (blue topsides, boot top, antifouling), white (wheelhouse), deck, yellow (crane)."""
    def build(nb):
        P = nb.coord('Object')
        X, Y, Z = nb.xyz(P)            # Blender object space: Z up, -Y toward the bow
        N = nb.normal()
        NX, NY, NZ = nb.xyz(N)
        var = nb.noise(P, 1.4, 3.0)
        ao = nb.ao(0.18, samples=12)
        grime = nb.clamp01(nb.mul(nb.sub(1.0, ao), 1.6))
        height = nb.mul(nb.sub(nb.noise(P, 40.0, 2.0), 0.5), 0.0004)     # orange peel of the paint
        if kind == 'hull':
            base = (0.028, 0.060, 0.100)
            # the inside of the bulwark (facing the centre line, above the deck) is painted light grey
            inner = nb.mul(nb.smooth(nb.mul(X, NX), 0.004, -0.004), nb.smooth(Z, 0.78, 0.82))
            inner = nb.mul(inner, nb.mul(nb.smooth(nb.abs(NY), 0.8, 0.6), nb.smooth(NZ, 0.6, 0.4)))
            outside = nb.sub(1.0, inner)
            col = nb.mulc(base, nb.gray(nb.lin(var, 0.3, 0.7, 0.82, 1.1)))
            inner = nb.mulc((0.62, 0.62, 0.58), nb.gray(nb.lin(var, 0.3, 0.7, 0.9, 1.04)))
            col = nb.mixc(nb.sub(1.0, outside), col, inner)
            # plate dishing between the frames and weld seams (frames 0.6 m apart, seams at two heights)
            fr = nb.fract(nb.mul(Y, 1 / 0.6))
            dish = nb.mul(nb.mul(nb.add(nb.m('COSINE', nb.mul(fr, 2 * math.pi)), -1.0), 0.5), 0.0035)
            weld_v = nb.smooth(nb.abs(nb.sub(fr, 0.5)), 0.4917, 0.5)
            weld_h = nb.mx(nb.smooth(nb.abs(nb.sub(Z, 0.36)), 0.006, 0.0), nb.smooth(nb.abs(nb.sub(Z, -0.12)), 0.006, 0.0))
            weld = nb.mul(nb.mx(weld_v, weld_h), outside)
            height = nb.add(height, nb.add(nb.mul(dish, outside), nb.mul(weld, 0.0016)))
            # boot top (black band at the waterline), antifouling below, green slime just under the water
            wz = nb.add(Z, nb.mul(nb.sub(nb.noise(P, 5.0, 2.0), 0.5), 0.02))
            boot = nb.mul(nb.smooth(wz, -0.08, -0.06), nb.smooth(wz, 0.16, 0.14))
            anti = nb.smooth(wz, -0.06, -0.08)
            col = nb.mixc(nb.mul(boot, outside), col, (0.022, 0.022, 0.024))
            col = nb.mixc(nb.mul(anti, outside), col, nb.mulc((0.30, 0.055, 0.035), nb.gray(nb.lin(var, 0.3, 0.7, 0.8, 1.1))))
            slime = nb.mul(nb.mul(nb.smooth(wz, 0.0, -0.06), nb.smooth(wz, -0.4, -0.2)), nb.smooth(nb.noise(P, 3.0, 4.0), 0.4, 0.6))
            col = nb.mixc(nb.mul(nb.mul(slime, 0.75), outside), col, (0.07, 0.085, 0.045))
            # rust streaks running down from the freeing ports (every 1.1 m, just above the deck line)
            col_x = nb.smooth(nb.abs(nb.sub(nb.fract(nb.mul(nb.add(Y, 0.3), 1 / 1.1)), 0.5)), 0.05, 0.012)
            port_hole = nb.mul(nb.mul(col_x, nb.mul(nb.smooth(Z, 0.86, 0.88), nb.smooth(Z, 0.97, 0.95))), nb.smooth(nb.abs(Y), 3.6, 3.4))
            run = nb.mul(nb.mul(col_x, nb.smooth(Z, 0.2, 0.86)), nb.smooth(nb.noise(nb.mapping(P, (30, 30, 1.0)), 1.0, 3.0), 0.48, 0.66))
            run = nb.mul(run, nb.smooth(nb.abs(Y), 3.6, 3.4))
            col = nb.mixc(nb.mul(nb.mul(run, 0.7), outside), col, (0.20, 0.085, 0.035))
            col = nb.mixc(nb.mul(port_hole, outside), col, (0.012, 0.012, 0.012))
            height = nb.sub(height, nb.mul(nb.mul(port_hole, outside), 0.01))
            # scuffs where the fenders and the dock rub, salt bloom high on the topsides
            scuff = nb.mul(nb.mul(nb.smooth(Z, 0.25, 0.45), nb.smooth(Z, 1.1, 0.9)),
                           nb.smooth(nb.noise(nb.mapping(P, (2, 26, 6)), 1.0, 4.0), 0.6, 0.7))
            col = nb.mixc(nb.mul(nb.mul(scuff, 0.8), outside), col, (0.16, 0.15, 0.14))
            salt = nb.mul(nb.smooth(Z, 0.5, 1.1), nb.smooth(nb.noise(P, 2.2, 3.0), 0.5, 0.75))
            col = nb.mixc(nb.mul(nb.mul(salt, 0.12), outside), col, (0.26, 0.27, 0.27))
            rough = nb.add(0.42, nb.mul(nb.sub(nb.noise(P, 8.0, 3.0), 0.5), 0.14))
            rough = nb.mixf(nb.mx(anti, slime), rough, 0.75)
            rough = nb.mixf(salt, rough, 0.6)
        elif kind == 'white':
            col = nb.mulc((0.70, 0.70, 0.66), nb.gray(nb.lin(var, 0.3, 0.7, 0.92, 1.04)))
            streak = nb.mul(nb.smooth(nb.noise(nb.mapping(P, (34, 34, 1.6)), 1.0, 4.0), 0.56, 0.72), nb.smooth(nb.noise(P, 1.5), 0.42, 0.62))
            col = nb.mixc(nb.mul(streak, 0.45), col, (0.36, 0.31, 0.25))
            rust = nb.mul(nb.smooth(nb.noise(nb.mapping(P, (40, 40, 2.2)), 1.0, 3.0), 0.62, 0.74), nb.smooth(nb.noise(P, 2.0), 0.55, 0.7))
            col = nb.mixc(nb.mul(rust, 0.6), col, (0.30, 0.13, 0.05))
            rough = nb.add(0.38, nb.mul(nb.sub(nb.noise(P, 7.0, 3.0), 0.5), 0.12))
        elif kind == 'deck':
            col = nb.mulc((0.17, 0.19, 0.18), nb.gray(nb.lin(var, 0.3, 0.7, 0.85, 1.1)))
            walk = nb.smooth(nb.abs(X), 0.5, 0.15)
            worn = nb.mul(nb.smooth(nb.noise(P, 5.0, 5.0, 0.6), 0.5, 0.66), nb.add(0.3, walk))
            col = nb.mixc(nb.mul(worn, 0.6), col, (0.25, 0.25, 0.23))
            stain = nb.smooth(nb.noise(P, 1.8, 4.0), 0.58, 0.72)
            col = nb.mixc(nb.mul(stain, 0.55), col, (0.17, 0.085, 0.04))
            grit = nb.noise(P, 260.0, 1.0)
            height = nb.add(height, nb.mul(grit, 0.0006))
            rough = nb.add(0.78, nb.mul(nb.sub(grit, 0.5), 0.1))
            rough = nb.mixf(nb.mul(worn, 0.7), rough, 0.6)
        else:  # yellow
            col = nb.mulc((0.62, 0.42, 0.04), nb.gray(nb.lin(var, 0.3, 0.7, 0.85, 1.05)))
            rough = nb.add(0.4, nb.mul(nb.sub(nb.noise(P, 7.0, 3.0), 0.5), 0.12))
        col = nb.mixc(nb.mul(grime, 0.5), col, (0.10, 0.085, 0.06))
        # chipped edges and knocks: rust shows through
        edge = nb.bevel_edge(0.012)
        chip = nb.clamp01(nb.add(nb.smooth(nb.mul(edge, nb.add(nb.noise(P, 30.0, 6.0, 0.62), 0.4)), 0.62, 0.8),
                                 nb.mul(nb.smooth(nb.noise(P, 14.0, 8.0, 0.65), 0.7, 0.76), 0.8)))
        rust_col = nb.mulc((0.17, 0.075, 0.03), nb.gray(nb.lin(nb.noise(P, 25.0), 0.3, 0.7, 0.7, 1.2)))
        col = nb.mixc(chip, col, rust_col)
        rough = nb.mixf(chip, rough, 0.88)
        height = nb.sub(height, nb.mul(chip, 0.0005))
        return dict(albedo=col, rough=rough, metal=0.0, height=height)
    return build


def rubber(nb):
    P = nb.coord('Object')
    col = nb.mulc((0.028, 0.028, 0.028), nb.gray(nb.lin(nb.noise(P, 6.0, 3.0), 0.3, 0.7, 0.8, 1.15)))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.1, samples=8)), 1.5))
    sc = nb.smooth(nb.noise(nb.mapping(P, (3, 30, 30)), 1.0, 3.0), 0.6, 0.7)
    col = nb.mixc(nb.mul(sc, 0.5), col, (0.11, 0.105, 0.10))
    col = nb.mixc(nb.mul(g, 0.4), col, (0.012, 0.012, 0.012))
    rough = nb.add(0.78, nb.mul(sc, 0.12))
    return dict(albedo=col, rough=rough, metal=0.0, height=nb.mul(nb.noise(P, 120.0, 2.0), 0.0006))


def steel(nb):
    P = nb.coord('Object')
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.06, samples=8)), 1.5))
    rust = nb.smooth(nb.noise(P, 9.0, 5.0, 0.6), 0.5, 0.68)
    col = nb.mixc(rust, (0.42, 0.42, 0.41), (0.16, 0.075, 0.03))
    col = nb.mixc(nb.mul(g, 0.6), col, (0.08, 0.07, 0.05))
    rough = nb.add(0.35, nb.add(nb.mul(rust, 0.5), nb.mul(g, 0.1)))
    metal = nb.sub(1.0, nb.clamp01(nb.add(rust, nb.mul(g, 0.4))))
    return dict(albedo=col, rough=rough, metal=metal, height=nb.mul(rust, 0.0008))


def wood(nb):
    """Weathered crate boards: grain along the longest side, plank gaps, grey sun-bleached top."""
    P = nb.coord('Object')
    g = nb.noise(nb.mapping(P, (1.2, 40, 30)), 1.0, 6.0, 0.6, dist=1.5)
    col = nb.mixc(nb.smooth(g, 0.35, 0.65), (0.20, 0.15, 0.10), (0.42, 0.36, 0.28))
    col = nb.mixc(nb.smooth(nb.noise(P, 3.0), 0.4, 0.7), col, (0.40, 0.38, 0.34))
    grime = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.08, samples=8)), 1.5))
    col = nb.mixc(nb.mul(grime, 0.6), col, (0.07, 0.055, 0.04))
    X, Y, Z = nb.xyz(P)
    gap = nb.smooth(nb.abs(nb.sub(nb.fract(nb.mul(Z, 1 / 0.14)), 0.5)), 0.46, 0.49)
    col = nb.mixc(nb.mul(gap, 0.8), col, (0.05, 0.04, 0.03))
    rough = nb.add(0.8, nb.mul(nb.noise(P, 10.0), 0.12))
    h = nb.sub(nb.mul(g, 0.0008), nb.mul(gap, 0.003))
    return dict(albedo=col, rough=rough, metal=0.0, height=h)


def plastic(base, rough=0.45, faded=0.0, bands=None):
    def build(nb):
        P = nb.coord('Object')
        col = nb.mulc(base, nb.gray(nb.lin(nb.noise(P, 4.0, 3.0), 0.3, 0.7, 0.9, 1.05)))
        if faded:
            up = nb.smooth(nb.vm('DOT_PRODUCT', nb.normal(), (0, 0, 1)), 0.2, 0.9)
            col = nb.mixc(nb.mul(up, faded), col, nb.mulc(base, (1.5, 1.5, 1.5)))
        if bands is not None:
            col = nb.mixc(nb.attr('band'), col, bands)
        g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.1, samples=8)), 1.5))
        col = nb.mixc(nb.mul(g, 0.55), col, (0.09, 0.08, 0.06))
        sc = nb.mul(nb.smooth(nb.abs(nb.sub(nb.noise(nb.mapping(P, (60, 60, 8)), 1.0, 2.0), 0.5)), 0.01, 0.0),
                    nb.smooth(nb.noise(P, 3.0), 0.5, 0.6))
        col = nb.mixc(nb.mul(sc, 0.3), col, nb.mulc(base, (1.3, 1.3, 1.3)))
        r = nb.add(rough, nb.add(nb.mul(nb.sub(nb.noise(P, 9.0), 0.5), 0.12), nb.mul(g, 0.2)))
        return dict(albedo=col, rough=r, metal=0.0, height=nb.mul(nb.noise(P, 200.0, 1.0), 0.00012))
    return build


def glass(nb):
    P = nb.coord('Object')
    dirt = nb.smooth(nb.noise(P, 6.0, 4.0), 0.45, 0.7)
    col = nb.mixc(nb.mul(dirt, 0.5), (0.012, 0.016, 0.02), (0.08, 0.08, 0.075))
    rough = nb.add(0.05, nb.mul(dirt, 0.25))
    return dict(albedo=col, rough=rough, metal=0.0, height=None)


def rope_mat(nb):
    P = nb.coord('Object')
    f = nb.noise(P, 90.0, 4.0, 0.6)
    col = nb.mulc((0.46, 0.42, 0.33), nb.gray(nb.lin(f, 0.3, 0.7, 0.75, 1.08)))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.03, samples=8)), 1.5))
    col = nb.mixc(nb.mul(g, 0.6), col, (0.12, 0.10, 0.07))
    return dict(albedo=col, rough=0.88, metal=0.0, height=nb.mul(f, 0.0008))


M = {
    'hull': proc_material('M_hull', paint_steel('hull')),
    'white': proc_material('M_white', paint_steel('white')),
    'deck': proc_material('M_deck', paint_steel('deck')),
    'yellow': proc_material('M_yellow', paint_steel('yellow')),
    'rubber': proc_material('M_rubber', rubber),
    'steel': proc_material('M_steel', steel),
    'wood': proc_material('M_wood', wood),
    'glass': proc_material('M_glass', glass),
    'rope': proc_material('M_rope', rope_mat),
    'drum': proc_material('M_drum', plastic((0.03, 0.10, 0.30), 0.5, faded=0.35)),
    'ring': proc_material('M_ring', plastic((0.60, 0.12, 0.02), 0.5, faded=0.3, bands=(0.62, 0.62, 0.58))),
    'black': proc_material('M_black', plastic((0.03, 0.03, 0.03), 0.5)),
    'lamp': proc_material('M_lamp', plastic((0.5, 0.5, 0.48), 0.2)),
}
ATTRS = ['band']


def tag(ob, mat):
    if mat is not None:
        assign(ob, M[mat])
    return ob


def bake_transform(ob):
    """Put the object's transform into its mesh, so every part shares one object space."""
    bpy.context.view_layer.update()
    ob.data.transform(ob.matrix_world)
    ob.matrix_world = Matrix.Identity(4)
    return ob


def box3(name, center, size, mat, radius=0.01, seg=2):
    cx, cy, cz = center
    sx, sy, sz = size
    return tag(bake_transform(rounded_box(name, (sx, sz, sy), radius, seg, center=B(cx, cy, cz))), mat)


def hexa(name, c, mat, bevel=0.0, seg=2):
    """Box from 8 three.js corners: bottom 4, then the top 4 in the same order."""
    v = [B(*p) for p in c]
    f = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
    ob = mesh_obj(name, v, f)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data); bm.free()
    if bevel:
        m = ob.modifiers.new('bv', 'BEVEL'); m.width = bevel; m.segments = seg; m.limit_method = 'NONE'
        apply_mods(ob)
    for p in ob.data.polygons:
        p.use_smooth = True
    return tag(ob, mat)


def cyl3(name, r, h, center, mat, axis='y', verts=20, r2=None):
    rot = {'y': (0, 0, 0), 'x': (0, math.pi / 2, 0), 'z': (math.pi / 2, 0, 0)}[axis]
    return tag(bake_transform(cylinder(name, r, h, verts, B(*center), rot, r2)), mat)


def tube3(name, pts, r, mat, sides=10):
    return tag(tube_along(name, [B(*p) for p in pts], r, sides), mat)


def torus3(name, center, R, r, axis, mat, maj=32, mnr=12):
    rot = {'y': (0, 0, 0), 'x': (0, math.pi / 2, 0), 'z': (math.pi / 2, 0, 0)}[axis]
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=r, major_segments=maj, minor_segments=mnr,
                                     location=B(*center), rotation=rot)
    ob = bpy.context.active_object
    ob.name = name
    bpy.context.view_layer.update()
    bakelab.shade_smooth(ob)
    return tag(bake_transform(ob), mat)


def smooth_path(ctrl, n=12):
    """Catmull-Rom through three.js control points."""
    P = [Vector(c) for c in ctrl]
    P = [P[0] + (P[0] - P[1])] + P + [P[-1] + (P[-1] - P[-2])]
    out = []
    for i in range(1, len(P) - 2):
        for k in range(n):
            u = k / n
            p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3))
    out.append(P[-2])
    return [tuple(v) for v in out]


def sweep_side(name, prof, path_fn, ts, mat, sign=1):
    """A profile [(dx, dy)] swept along the hull side: path_fn(t) -> (x, y) of the profile origin, x > 0."""
    verts, faces = [], []
    n = len(prof)
    for t in ts:
        x, y = path_fn(t)
        for dx, dy in prof:
            verts.append(B(sign * (x + dx), y + dy, zr(t, y + dy)))
    for i in range(len(ts) - 1):
        for j in range(n):
            j2 = (j + 1) % n
            faces.append((i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j))
    faces.append(tuple(range(n)))
    faces.append(tuple((len(ts) - 1) * n + j for j in range(n)))
    ob = mesh_obj(name, verts, faces)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data); bm.free()
    return tag(ob, mat)


# ============================================================================ hull
verts = [B(*p) for r in rings for p in r]
faces = []
for i in range(NT):
    for j in range(NR - 1):
        a, b = i * NR + j, i * NR + j + 1
        faces.append((a, b, b + NR, a + NR))
faces.append(tuple(range(NR)))                                 # transom
faces.append(tuple(NT * NR + j for j in range(NR)))            # stem (tiny)
shell = mesh_obj('shell', verts, faces)
bm = bmesh.new(); bm.from_mesh(shell.data)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(shell.data); bm.free()
m = shell.modifiers.new('es', 'EDGE_SPLIT'); m.split_angle = math.radians(40); m.use_edge_sharp = False
apply_mods(shell)
tag(shell, 'hull')

# deck plate between the bulwarks
dv, df = [], []
NX_ = 12
for i in range(NT + 1):
    t = i / NT
    _, _, deck, _, _, _ = lines(t)
    xe = max(side_x(t, deck) - TH + 0.01, 0.012)
    for k in range(NX_ + 1):
        dv.append(B(-xe + 2 * xe * k / NX_, deck, zr(t, deck)))
for i in range(NT):
    for k in range(NX_):
        a = i * (NX_ + 1) + k
        df.append((a, a + NX_ + 1, a + NX_ + 2, a + 1))
deck_ob = tag(mesh_obj('deck', dv, df), 'deck')
if deck_ob.data.polygons[0].normal.z < 0:
    deck_ob.data.flip_normals()
for p in deck_ob.data.polygons:
    p.use_smooth = False

body_parts = [shell, deck_ob]
# rail cap along both sides, and across the transom
cap_prof = [(-TH - 0.025, 0.0), (0.02, 0.0), (0.025, 0.035), (0.0, 0.055), (-TH - 0.005, 0.055), (-TH - 0.03, 0.035)]
ts = [i / NT for i in range(NT + 1)][:-1] + [0.995]
for s in (1, -1):
    body_parts.append(sweep_side(f'railcap{s}', cap_prof if s > 0 else [(dx, dy) for dx, dy in reversed(cap_prof)],
                                 lambda t: (lines(t)[0], lines(t)[1]), ts, 'hull', s))
hb0, r0 = lines(0)[0], lines(0)[1]
body_parts.append(box3('transom_cap', (0, r0 + 0.028, Z0 + 0.0), (2 * hb0 + 0.05, 0.055, TH + 0.06), 'hull', 0.012))
# rubbing strake: a rubber D fender along the sheer, and a second, smaller one lower down
d_prof = [(0.0, -0.06), (0.03, -0.055), (0.055, -0.03), (0.065, 0.0), (0.055, 0.03), (0.03, 0.055), (0.0, 0.06)]
ts2 = [0.01 + 0.95 * i / 60 for i in range(61)]
for s in (1, -1):
    prof = d_prof if s > 0 else [(dx, dy) for dx, dy in reversed(d_prof)]
    body_parts.append(sweep_side(f'strake{s}', prof, lambda t: (side_x(t, 1.0), 1.0 + 0.12 * max(0, t - 0.6) ** 2 * 6), ts2, 'rubber', s))
# transom fender
body_parts.append(box3('transom_fender', (0, 1.0, Z0 - 0.04), (2 * side_x(0, 1.0) - 0.1, 0.11, 0.09), 'rubber', 0.04, 3))

# ---- wheelhouse (aft): sloping front, overhanging roof
WZ0, WZ1, WX, WY0, WY1 = -3.30, -0.90, 1.02, 0.86, 2.70
wh = hexa('wheelhouse', [(-WX, WY0, WZ0), (WX, WY0, WZ0), (WX, WY0, WZ1), (-WX, WY0, WZ1),
                         (-WX + 0.05, WY1, WZ0 + 0.02), (WX - 0.05, WY1, WZ0 + 0.02), (WX - 0.05, WY1, WZ1 - 0.22), (-WX + 0.05, WY1, WZ1 - 0.22)],
          'white', 0.035, 3)
body_parts.append(wh)
body_parts.append(box3('roof', (0, WY1 + 0.04, (WZ0 + WZ1 - 0.22) / 2 + 0.06), (2 * WX + 0.22, 0.08, WZ1 - WZ0 + 0.1), 'white', 0.025, 3))
body_parts.append(box3('roof_lip', (0, WY1 - 0.01, WZ1 - 0.06), (2 * WX + 0.2, 0.05, 0.26), 'white', 0.015))   # visor
# coaming / step around the wheelhouse foot
body_parts.append(box3('wh_foot', (0, WY0 + 0.05, (WZ0 + WZ1) / 2), (2 * WX + 0.06, 0.1, WZ1 - WZ0 + 0.06), 'white', 0.02))
# cargo hatch coaming and cover
HZ0, HZ1, HX = 0.10, 2.10, 0.82
dk = hermite(DECK, tz((HZ0 + HZ1) / 2))
body_parts.append(box3('hatch', (0, dk + 0.15, (HZ0 + HZ1) / 2), (2 * HX, 0.3, HZ1 - HZ0), 'deck', 0.03, 3))
body_parts.append(box3('hatch_lid', (0, dk + 0.32, (HZ0 + HZ1) / 2), (2 * HX + 0.08, 0.05, HZ1 - HZ0 + 0.08), 'hull', 0.02))
ensure_attrs(body_parts, ATTRS)
body = join(body_parts, 'ferry_body')

# ============================================================================ gear
gparts = []
# windows: front (3), sides (2 each), back (1); thin glass panes with a steel frame
zf = lambda y: WZ1 - 0.22 * (y - WY0) / (WY1 - WY0)     # the sloping front face
for i, x in enumerate((-0.62, 0.0, 0.62)):
    c = []
    for y in (1.72, 2.42):
        c += [(x - 0.27, y, zf(y) - 0.01), (x + 0.27, y, zf(y) - 0.01), (x + 0.27, y, zf(y) + 0.016), (x - 0.27, y, zf(y) + 0.016)]
    gparts.append(hexa(f'win_f{i}', c, 'glass', 0.006, 1))
for s in (1, -1):
    for i, z in enumerate((-1.55, -2.35)):
        gparts.append(box3(f'win_s{s}{i}', (s * (WX - 0.024), 2.02, z), (0.03, 0.62, 0.62), 'glass', 0.006, 1))
gparts.append(box3('win_b', (0.45, 2.0, WZ0 - 0.004), (0.55, 0.6, 0.03), 'glass', 0.006, 1))
# door on the starboard side, aft
gparts.append(box3('door', (-(WX + 0.005), 1.6, -2.9), (0.03, 1.45, 0.62), 'white', 0.012))
gparts.append(box3('door_win', (-(WX + 0.02), 2.0, -2.9), (0.02, 0.36, 0.34), 'glass', 0.006, 1))
gparts.append(cyl3('door_handle', 0.018, 0.12, (-(WX + 0.04), 1.55, -2.68), 'steel', 'z', 10))
# roof rail with stanchions
RY = WY1 + 0.08
rz0, rz1, rx = WZ0 + 0.0, WZ1 - 0.25, WX + 0.02
for x, z in ((-rx, rz0), (rx, rz0), (rx, rz1), (-rx, rz1), (rx, (rz0 + rz1) / 2), (-rx, (rz0 + rz1) / 2)):
    gparts.append(cyl3('stanchion', 0.016, 0.38, (x, RY + 0.19, z), 'steel', 'y', 10))
loop = [(-rx, RY + 0.38, rz0), (rx, RY + 0.38, rz0), (rx, RY + 0.38, rz1), (-rx, RY + 0.38, rz1), (-rx, RY + 0.38, rz0)]
pts = []
for a, b in zip(loop[:-1], loop[1:]):
    for k in range(8):
        u = k / 8
        pts.append(tuple(a[i] + (b[i] - a[i]) * u for i in range(3)))
pts.append(loop[-1])
gparts.append(tube3('roof_rail', pts, 0.02, 'steel', 10))
# mast with yard, lights and antenna; radar dome; searchlight; horn
MZ = -2.05
gparts.append(cyl3('mast', 0.045, 1.5, (0, RY + 0.75, MZ), 'white', 'y', 14, 0.035))
gparts.append(cyl3('yard', 0.025, 0.9, (0, RY + 1.25, MZ), 'white', 'x', 10))
for x, c in ((-0.45, 'lamp'), (0.45, 'lamp'), (0, 'lamp')):
    gparts.append(cyl3('navlight', 0.04, 0.08, (x, RY + 1.31 + (0.24 if x == 0 else 0), MZ), c, 'y', 12))
gparts.append(cyl3('whip', 0.008, 1.3, (0.3, RY + 1.9, MZ - 0.05), 'black', 'y', 6, 0.004))
gparts.append(cyl3('radar_post', 0.06, 0.25, (0, RY + 0.12, -2.85), 'white', 'y', 12))
gparts.append(cyl3('radar', 0.3, 0.17, (0, RY + 0.33, -2.85), 'lamp', 'y', 28, 0.27))
gparts.append(cyl3('searchlight', 0.11, 0.2, (0.55, RY + 0.17, WZ1 - 0.3), 'black', 'z', 16))
gparts.append(cyl3('searchlight_lens', 0.095, 0.02, (0.55, RY + 0.17, WZ1 - 0.19), 'glass', 'z', 16))
gparts.append(cyl3('horn', 0.05, 0.28, (-0.5, RY + 0.12, WZ1 - 0.35), 'lamp', 'z', 12, 0.08))
# exhaust stack behind the wheelhouse
gparts.append(cyl3('stack', 0.1, 2.3, (0.72, 1.0 + 1.15, WZ0 - 0.16), 'black', 'y', 16))
gparts.append(cyl3('stack_cap', 0.13, 0.06, (0.72, 3.32, WZ0 - 0.16), 'black', 'y', 16))
gparts.append(box3('stack_clamp', (0.72, 2.3, WZ0 - 0.07), (0.06, 0.05, 0.12), 'steel', 0.01))
# life ring on the back of the wheelhouse
ring = torus3('lifering', (-0.45, 1.85, WZ0 - 0.07), 0.25, 0.055, 'z', 'ring', 36, 12)
vb = np.array([v.co for v in ring.data.vertices])
ang = np.arctan2(vb[:, 2] - 1.85, vb[:, 0] + 0.45)
point_attr(ring, 'band', ((np.mod(ang + 0.2, math.pi / 2) < 0.38)).astype(np.float32))
gparts.append(ring)

# bollards (pairs) and fairleads near the bulwarks
for z in (-3.65, 0.0, 3.3):
    t = tz(z)
    dkz = hermite(DECK, t)
    xi = side_x(t, dkz) - TH - 0.22
    for s in (1, -1):
        for dz in (-0.14, 0.14):
            gparts.append(cyl3('bollard', 0.065, 0.26, (s * xi, dkz + 0.13, z + dz), 'steel', 'y', 14))
            gparts.append(cyl3('bollard_cap', 0.085, 0.03, (s * xi, dkz + 0.265, z + dz), 'steel', 'y', 14))
        gparts.append(box3('bollard_base', (s * xi, dkz + 0.015, z), (0.2, 0.03, 0.5), 'steel', 0.01))
# windlass and anchor chain at the bow
wz = 3.95
dkw = hermite(DECK, tz(wz))
gparts.append(box3('windlass_base', (0, dkw + 0.08, wz), (0.34, 0.16, 0.3), 'yellow', 0.02))
gparts.append(cyl3('windlass_drum', 0.11, 0.5, (0, dkw + 0.26, wz), 'steel', 'x', 18))
for s in (1, -1):
    gparts.append(cyl3('windlass_flange', 0.15, 0.03, (s * 0.25, dkw + 0.26, wz), 'yellow', 'x', 18))
chain = smooth_path([(0, dkw + 0.24, wz + 0.12), (0, dkw + 0.16, wz + 0.4), (0, hermite(DECK, tz(4.6)) + 0.05, 4.62)], 8)
gparts.append(tube3('chain', chain, 0.03, 'steel', 8))
gparts.append(box3('bow_roller', (0, hermite(RAIL, 0.975) + 0.03, zr(0.975, 1.8) - 0.1), (0.16, 0.1, 0.36), 'steel', 0.02))
# deck crane (port side, forward of the wheelhouse): post, slewing head, boom, hook
CX, CZ = 0.98, -0.45
dkc = hermite(DECK, tz(CZ))
gparts.append(cyl3('crane_post', 0.12, 1.55, (CX, dkc + 0.78, CZ), 'yellow', 'y', 18))
gparts.append(box3('crane_head', (CX, dkc + 1.62, CZ + 0.05), (0.3, 0.22, 0.4), 'yellow', 0.03))
b0 = Vector((CX - 0.05, dkc + 1.66, CZ + 0.2))
b1 = Vector((CX - 0.32, dkc + 2.05, CZ + 2.3))
d = (b1 - b0)
mid = (b0 + b1) / 2
boom = box3('crane_boom', (0, 0, 0), (0.14, 0.16, d.length), 'yellow', 0.02)
rot = Vector(B(d.x, d.y, d.z)).to_track_quat('-Y', 'Z').to_matrix().to_4x4()
boom.data.transform(Matrix.Translation(B(mid.x, mid.y, mid.z)) @ rot)
gparts.append(boom)
gparts.append(tube3('crane_wire', [(b1.x, b1.y - 0.05, b1.z), (b1.x, b1.y - 0.6, b1.z), (b1.x, b1.y - 1.0, b1.z)], 0.008, 'black', 6))
gparts.append(box3('crane_hook_block', (b1.x, b1.y - 1.05, b1.z), (0.08, 0.14, 0.05), 'yellow', 0.015))
gparts.append(tube3('crane_hook', smooth_path([(b1.x, b1.y - 1.12, b1.z), (b1.x, b1.y - 1.24, b1.z), (b1.x, b1.y - 1.28, b1.z + 0.06),
                                               (b1.x, b1.y - 1.22, b1.z + 0.1)], 6), 0.012, 'steel', 8))

# cargo on the hatch: crates (one strapped), drums, a coil of rope
top = dk + 0.345


def crate(name, c, size, ry=0.0, mat='wood'):
    cx, cy, cz = c
    sx, sy, sz = size
    ob = box3(name, (0, 0, 0), size, mat, 0.012)
    parts = [ob]
    for e in (-1, 1):   # corner battens
        for f in (-1, 1):
            parts.append(box3(name + 'b', (e * (sx / 2 - 0.02), 0, f * (sz / 2 - 0.02)), (0.05, sy + 0.01, 0.05), mat, 0.008))
    for y in (-sy / 2 + 0.05, sy / 2 - 0.05):
        parts.append(box3(name + 'r', (0, y, 0), (sx + 0.012, 0.06, sz + 0.012), mat, 0.008))
    j = join(parts, name)
    j.data.transform(Matrix.Translation(B(cx, cy + sy / 2, cz)) @ Matrix.Rotation(ry, 4, 'Z'))
    return j


gparts.append(crate('crate1', (-0.28, top, 0.72), (0.95, 0.72, 0.8), 0.05))
gparts.append(crate('crate2', (0.42, top, 1.55), (0.72, 0.6, 0.66), -0.12))
gparts.append(crate('crate3', (-0.3, top + 0.72, 0.68), (0.62, 0.48, 0.55), 0.3))
gparts.append(crate('crate4', (0.54, top, 0.55), (0.55, 0.5, 0.5), 0.2))
# strap over crate 1
gparts.append(box3('strap', (-0.28, top + 0.365, 0.72), (0.04, 0.735, 0.815), 'black', 0.005))
for z, x in ((2.55, -0.95), (2.55, -0.35), (3.05, -0.7)):
    dkd = hermite(DECK, tz(z))
    gparts.append(cyl3('drum', 0.28, 0.86, (x, dkd + 0.43, z), 'drum', 'y', 24))
    for y in (0.2, 0.62):
        gparts.append(cyl3('drum_rib', 0.287, 0.03, (x, dkd + y, z), 'drum', 'y', 24))
    gparts.append(cyl3('drum_cap', 0.04, 0.02, (x + 0.15, dkd + 0.87, z + 0.05), 'black', 'y', 10))
# rope coil on the aft deck
RC = (0.35, hermite(DECK, 0.03) + 0.01, -3.72)
coil = []
for k in range(int(4.6 * 36)):
    a = 2 * math.pi * k / 36
    r = 0.12 + 0.03 * a / (2 * math.pi)
    coil.append((RC[0] + r * math.cos(a), RC[1] + 0.02 + 0.006 * math.sin(a * 2.7), RC[2] + r * math.sin(a) * 0.9))
gparts.append(tube3('rope_coil', coil, 0.014, 'rope', 8))

# tyre fenders hanging over both sides on short ropes
for s in (1, -1):
    for z in (-2.6, -0.6, 1.4, 3.0):
        t = tz(z)
        x = side_x(t, 0.55) + 0.17
        gparts.append(torus3('tyre', (s * x, 0.55, z), 0.25, 0.1, 'x', 'rubber', 28, 10))
        rx_ = lines(t)[0]
        gparts.append(tube3('tyre_rope', [(s * (rx_ - 0.02), lines(t)[1] + 0.03, z), (s * (rx_ + 0.06), lines(t)[1] - 0.05, z),
                                          (s * (x + 0.02), 0.82, z)], 0.012, 'rope', 6))

ensure_attrs(gparts, ATTRS)
gear = join(gparts, 'ferry_gear')

# the delivery crate left on the dock (its own object, base at y = 0)
dc = crate('delivery_crate', (0, 0, 0), (0.7, 0.55, 0.7), 0.0)
dc_strap = box3('dc_strap', (0, 0.4, 0), (0.715, 0.05, 0.715), 'black', 0.005)
dc_tag = box3('dc_tag', (0.0, 0.3, 0.356), (0.25, 0.16, 0.006), 'lamp', 0.002)
ensure_attrs([dc, dc_strap, dc_tag], ATTRS)
dcrate = join([dc, dc_strap, dc_tag], 'delivery_crate')

# ============================================================================ bake
bake_atlas([body], 'ferry_body', SIZE, OUT, ao_dist=0.45, final_name='ferry_paint', fill=True)
bake_atlas([gear, dcrate], 'ferry_gear', SIZE // 2, OUT, ao_dist=0.2, final_name='ferry_gear', fill=True)

# ============================================================================ hierarchy + export
root = bpy.data.objects.new('ferry_real', None)
link(root)
for o in (body, gear):
    o.parent = root
objs = [root, body, gear, dcrate]
raw = os.path.join(OUT, 'ferry_raw.glb')
export_glb(raw, objs)
for o in (body, gear, dcrate):
    o.data.calc_loop_triangles()
    print('INFO', o.name, 'triangles', len(o.data.loop_triangles))

if PREVIEW:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=raw)
    bakelab.preview(os.path.join(OUT, 'preview_34.png'), cam_loc=(9, -9, 4.5), target=(0, 0, 1.0))
    bakelab.preview(os.path.join(OUT, 'preview_bow.png'), cam_loc=(-5, -12, 2.5), target=(0, -1, 0.8))
