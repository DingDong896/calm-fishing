"""
SkiffLab: a small riveted aluminium fishing skiff for the photoreal look (an original design).

    "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
        --python tools/blender/skifflab.py [-- --size 2048 --preview]

Builds the hull from cross-sections (V bow, flat-ish run aft, flared topsides, pressed strakes),
adds rib frames, bench seats, a floor, extruded gunwale rails, a small tiller outboard and loose
gear (fuel tank, tackle box, cooler, rope coil). Every surface gets a procedural material (worn
paint, rivets, dents, scuffs, waterline stain, bare aluminium, weathered wood, plastics) which is
baked into two texture atlases. Output: assets_src/skiff_real/skiff_raw.glb (then compressed to
public/models/skiff_real.glb by the commands printed at the end).

Boat space matches src/world/Boat.js: x across (+x = port: the left side when facing the bow), y up, z toward
the bow, waterline y = 0, origin midway between bow and transom. Node names the game uses:
  skiff_real (root) > skiff_body, skiff_props, seat, seat_mid, wake,
  motor (tilt pin: rotation.x > 0 tilts it up) > motor_steer (rotation.y steers) > motor_body,
  prop (spins about z), tiller_grip (where the hand holds the tiller).
"""
import bpy, bmesh, math, os, sys, random
import numpy as np
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in dir() else r'C:\Users\brand\Desktop\Fishing Three.js\tools\blender'
sys.path.insert(0, HERE)
import importlib, bakelab
importlib.reload(bakelab)
from bakelab import B, NB, mesh_obj, apply_mods, join, set_active, point_attr, const_attr, ensure_attrs, \
    proc_material, bake_atlas, export_glb, sweep, rounded_box, cylinder, tube_along, assign, hermite, link

ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'assets_src', 'skiff_real')
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
SIZE = int(argv[argv.index('--size') + 1]) if '--size' in argv else 2048
PREVIEW = '--preview' in argv
random.seed(7)

bakelab.reset()

# ============================================================================ hull lines
L = 3.80
Z0 = -L / 2            # transom
RAKE = 0.05            # transom top leans aft by this much
BEAM = [(0, 0.64), (0.15, 0.73), (0.42, 0.78), (0.65, 0.73), (0.82, 0.56), (0.93, 0.32), (1.0, 0.0)]
SHEER = [(0, 0.47), (0.45, 0.485), (0.72, 0.52), (0.9, 0.59), (1.0, 0.66)]
KEEL = [(0, -0.17), (0.35, -0.24), (0.68, -0.23), (0.84, -0.13), (0.94, 0.08), (1.0, 0.40)]
CHF = [(0, 0.86), (0.5, 0.84), (0.8, 0.70), (1.0, 0.5)]       # chine half-width / gunwale half-width
DEAD = [(0, 0.045), (0.45, 0.07), (0.78, 0.13), (1.0, 0.16)]   # chine height above the keel
NSEC = 30
NR = 64
SHELL = 0.004
FLOOR_Y = 0.06


def section(t, n=NSEC):
    """Half cross-section at t (0 transom .. 1 bow): x, y arrays from keel to gunwale, arc lengths."""
    hb = max(hermite(BEAM, t), 0.0015)
    top = hermite(SHEER, t)
    kl = hermite(KEEL, t)
    hc = hb * hermite(CHF, t)
    cy = min(kl + hermite(DEAD, t), top - 0.04)
    nb_, ns_ = 36, 54
    pts = [[hc * (i / nb_), kl + (cy - kl) * (i / nb_) ** 1.08] for i in range(nb_)]
    pts += [[hc + (hb - hc) * (1 - (1 - i / ns_) ** 1.35), cy + (top - cy) * (i / ns_)] for i in range(ns_ + 1)]
    P = np.array(pts)
    for _ in range(4):                       # round the chine a little
        Q = P.copy()
        for k in range(nb_ - 5, nb_ + 6):
            Q[k] = (P[k - 1] + P[k] + P[k + 1]) / 3
        P = Q
    seg = np.linalg.norm(np.diff(P, axis=0), axis=1)
    arc = np.concatenate([[0], np.cumsum(seg)])
    A = np.linspace(0, arc[-1], n)
    X = np.interp(A, arc, P[:, 0])
    Y = np.interp(A, arc, P[:, 1])
    return dict(X=X, Y=Y, A=A, chine=arc[nb_], hb=hb, top=top, kl=kl, dense=P, darc=arc)


SEC0 = section(0.0)


def zt(y):
    """z of the transom's outer face at height y (it leans aft toward the top)."""
    return Z0 - RAKE * (y - SEC0['kl']) / (SEC0['top'] - SEC0['kl'])


def inner_hw(t, y, inset=0.0):
    """Inside half-width of the hull at station t and height y."""
    s = section(t)
    P = s['dense']
    x = float(np.interp(y, P[:, 1], P[:, 0]))
    return max(0.0, x - SHELL - 0.002 - inset)


def tz(z):
    return (z - Z0) / L


# ============================================================================ materials
def paint(kind):
    """Worn marine paint on riveted aluminium. kind: out (hull outside), in (inside), floor."""
    def build(nb):
        P = nb.coord('Object')
        X, Y, Z = nb.xyz(P)           # Blender object space: Z is up, -Y toward the bow
        s, dc, ak = nb.attr('s'), nb.attr('dc'), nb.attr('ak')
        hull, rib = nb.attr('hull'), nb.attr('rib')

        def ridge(v, c, w, h):
            return nb.mul(nb.smooth(nb.abs(nb.sub(v, c)), w, 0.0), h)

        def dome(dist, r=0.0055, h=0.0022):
            q = nb.sub(1.0, nb.mul(nb.mul(dist, 1 / r), nb.mul(dist, 1 / r)))
            return nb.mul(nb.m('SQRT', nb.clamp01(q)), h)

        def centred(v, period):
            return nb.mul(nb.sub(nb.fract(nb.mul(v, 1 / period)), 0.5), period)

        # pressed strakes and the keel strip (hull only)
        strakes = nb.add(nb.add(ridge(dc, 0.10, 0.017, 0.006), ridge(dc, 0.24, 0.017, 0.006)),
                         nb.add(ridge(dc, -0.17, 0.016, 0.005), ridge(dc, -0.34, 0.016, 0.005)))
        keel = nb.mul(nb.smooth(ak, 0.036, 0.028), 0.003)
        # rivet rows: keel seam and chine seam (along the hull), rib lines (across), transom seam
        ds = centred(s, 0.07)
        drow = nb.mn(nb.abs(nb.sub(ak, 0.045)), nb.abs(dc))
        r1 = nb.mul(dome(nb.vm('LENGTH', nb.vec(ds, drow, 0.0))), hull)
        dsr = nb.mul(nb.sub(nb.fract(nb.add(nb.mul(s, 1 / 0.42), 0.5)), 0.5), 0.42)
        da = centred(ak, 0.07)
        ribmask = nb.mul(nb.smooth(s, 0.3, 0.32), nb.smooth(s, 3.5, 3.48))
        r2 = nb.mul(dome(nb.vm('LENGTH', nb.vec(dsr, da, 0.0))), nb.mul(ribmask, nb.mx(hull, rib)))
        dtr = nb.sub(s, 0.018)
        r3 = nb.mul(dome(nb.vm('LENGTH', nb.vec(dtr, centred(ak, 0.06), 0.0))), hull)
        rivet = nb.mx(nb.mx(r1, r2), r3)
        rivd = nb.mn(nb.mn(nb.vm('LENGTH', nb.vec(ds, drow, 0.0)), nb.vm('LENGTH', nb.vec(dsr, da, 0.0))),
                     nb.vm('LENGTH', nb.vec(dtr, centred(ak, 0.06), 0.0)))
        # dents (sparse cells), oil-canning between the frames
        vd = nb.voronoi(P, 3.2, out='Distance')
        vc = nb.voronoi(P, 3.2, out='Color')
        cr, _, _ = nb.xyz(vc)
        dent = nb.mul(nb.mul(nb.smooth(vd, 0.42, 0.0), nb.smooth(cr, 0.52, 0.75)), -0.008)
        oil = nb.mul(nb.sub(nb.noise(P, 1.3, 1.0), 0.5), 0.003)
        height = nb.add(nb.mul(nb.add(nb.add(strakes, keel), nb.add(dent, oil)), hull), rivet)
        if kind == 'floor':
            height = nb.mul(nb.sub(nb.noise(P, 3.0, 2.0), 0.5), 0.0015)

        # ---- colour
        base = {'out': (0.50, 0.51, 0.50), 'in': (0.42, 0.43, 0.43), 'floor': (0.34, 0.35, 0.35)}[kind]
        var = nb.noise(P, 1.6, 3.0)
        col = nb.mulc(base, nb.gray(nb.lin(var, 0.3, 0.7, 0.86, 1.04)))
        patch = nb.smooth(nb.noise(P, 0.7, 2.0), 0.45, 0.7)          # chalky, faded patches
        col = nb.mixc(nb.mul(patch, 0.35), col, (0.58, 0.58, 0.56))
        ao = nb.ao(0.15, samples=12)
        grime = nb.clamp01(nb.mul(nb.sub(1.0, ao), 1.5))
        rough = nb.add({'out': 0.44, 'in': 0.5, 'floor': 0.62}[kind], nb.mul(nb.sub(nb.noise(P, 7.0, 3.0), 0.5), 0.16))
        if kind == 'out':
            st = nb.mul(nb.smooth(nb.noise(nb.mapping(P, (35, 35, 2.5)), 1.0, 3.0), 0.56, 0.72), nb.smooth(Z, -0.05, 0.1))
            col = nb.mixc(nb.mul(st, 0.45), col, (0.28, 0.27, 0.23))
            wz = nb.add(Z, nb.mul(nb.sub(nb.noise(P, 6.0, 3.0), 0.5), 0.04))
            wl = nb.smooth(wz, -0.07, -0.12)
            col = nb.mixc(nb.mul(wl, 0.7), col, (0.16, 0.155, 0.105))
            alg = nb.smooth(wz, -0.14, -0.22)
            col = nb.mixc(nb.mul(alg, 0.8), col, (0.075, 0.095, 0.05))
            rough = nb.mixf(nb.mx(wl, alg), rough, 0.72)
            sc = nb.mul(nb.smooth(nb.noise(nb.mapping(P, (22, 1.2, 22)), 1.0, 4.0), 0.63, 0.7),
                        nb.mul(nb.smooth(Z, 0.05, 0.18), nb.smooth(Z, 0.5, 0.4)))
            col = nb.mixc(nb.mul(sc, 0.45), col, (0.11, 0.11, 0.11))
            col = nb.mixc(nb.mul(grime, 0.35), col, (0.2, 0.19, 0.16))
        else:
            col = nb.mixc(nb.mul(grime, 0.45), col, (0.17, 0.155, 0.13))
            rough = nb.add(rough, nb.mul(grime, 0.15))
        walk = nb.smooth(nb.abs(X), 0.38, 0.12) if kind == 'floor' else 0.0
        if kind == 'floor':
            dp = nb.smooth(nb.noise(P, 6.0, 4.0), 0.48, 0.68)
            col = nb.mixc(nb.mul(dp, 0.5), col, (0.25, 0.22, 0.17))
            sd = nb.mul(nb.smooth(nb.voronoi(P, 160.0), 0.14, 0.06), nb.smooth(nb.noise(P, 4.0), 0.48, 0.6))
            col = nb.mixc(nb.mul(sd, 0.55), col, (0.52, 0.47, 0.38))
        # ---- wear: chipped edges, scratches, worn patches -> bare aluminium
        edge = nb.bevel_edge(0.006)
        chipn = nb.noise(P, 40.0, 6.0, 0.6)
        echip = nb.smooth(nb.mul(edge, nb.add(chipn, 0.45)), 0.6, 0.8)
        ns = nb.noise(nb.mapping(P, (90, 4, 90)), 1.0, 2.0)
        line = nb.mul(nb.smooth(nb.abs(nb.sub(ns, 0.5)), 0.012, 0.0), nb.smooth(nb.noise(P, 2.5), 0.5, 0.62))
        gc = nb.mul(nb.smooth(nb.noise(P, 16.0, 8.0, 0.65), 0.66, 0.73), nb.smooth(nb.noise(P, 1.5), 0.5, 0.66))
        if kind == 'out':
            gc = nb.mul(gc, nb.add(0.4, nb.smooth(Z, 0.1, -0.1)))   # more where it scrapes on the beach
        rv = nb.mul(nb.smooth(rivet, 0.0012, 0.002), 0.55)
        bare = nb.clamp01(nb.add(nb.add(echip, nb.mul(line, 0.9)), nb.add(gc, rv)))
        if kind == 'floor':
            bare = nb.clamp01(nb.add(bare, nb.mul(nb.smooth(nb.noise(P, 14.0, 8.0, 0.6), 0.56, 0.64), walk)))
        metal_col = nb.mulc((0.50, 0.51, 0.52), nb.gray(nb.lin(nb.noise(P, 30.0), 0.3, 0.7, 0.85, 1.05)))
        col = nb.mixc(bare, col, metal_col)
        ring = nb.mul(nb.smooth(rivd, 0.009, 0.0055), nb.sub(1.0, nb.smooth(rivd, 0.0055, 0.004)))
        col = nb.mixc(nb.mul(ring, 0.35), col, (0.16, 0.15, 0.13))
        rough = nb.mixf(bare, rough, nb.add(0.32, nb.mul(nb.noise(P, 25.0), 0.12)))
        metal = nb.mul(bare, nb.sub(1.0, nb.mul(grime, 0.5)))
        return dict(albedo=col, rough=rough, metal=metal, height=height)
    return build


def bare_alu(nb):
    P = nb.coord('Object')
    ox = nb.smooth(nb.noise(P, 9.0, 5.0), 0.58, 0.72)
    col = nb.mulc((0.56, 0.57, 0.58), nb.gray(nb.lin(nb.noise(P, 20.0), 0.3, 0.7, 0.9, 1.05)))
    col = nb.mixc(ox, col, (0.6, 0.6, 0.58))
    grime = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.08, samples=8)), 1.6))
    col = nb.mixc(nb.mul(grime, 0.6), col, (0.12, 0.11, 0.09))
    rough = nb.add(0.36, nb.add(nb.mul(nb.noise(P, 12.0), 0.15), nb.mul(ox, 0.3)))
    metal = nb.sub(1.0, nb.clamp01(nb.add(nb.mul(ox, 0.6), nb.mul(grime, 0.6))))
    h = nb.mul(nb.noise(nb.mapping(P, (60, 3, 60)), 1.0, 2.0), 0.0003)
    return dict(albedo=col, rough=rough, metal=metal, height=h)


def wood(nb):
    P = nb.coord('Object')
    g = nb.noise(nb.mapping(P, (1.2, 30, 40)), 1.0, 6.0, 0.6, dist=1.5)
    col = nb.mixc(nb.smooth(g, 0.35, 0.65), (0.11, 0.085, 0.06), (0.30, 0.27, 0.23))
    col = nb.mixc(nb.smooth(nb.noise(P, 3.0), 0.4, 0.7), col, (0.34, 0.31, 0.27))
    grime = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.06, samples=8)), 1.5))
    col = nb.mixc(nb.mul(grime, 0.6), col, (0.08, 0.065, 0.05))
    crack = nb.smooth(nb.abs(nb.sub(nb.noise(nb.mapping(P, (0.8, 18, 25)), 1.0, 3.0), 0.5)), 0.01, 0.0)
    col = nb.mixc(nb.mul(crack, 0.6), col, (0.05, 0.04, 0.03))
    rough = nb.add(0.78, nb.mul(nb.noise(P, 10.0), 0.12))
    h = nb.sub(nb.mul(g, 0.0008), nb.mul(crack, 0.0012))
    return dict(albedo=col, rough=rough, metal=0.0, height=h)


def plastic(base, rough=0.45, var=0.08, grime=0.6, faded=0.0, chip=None, chip_amt=0.0, chip_metal=0.0,
            tex=0.00012, wl=False, ribs=None, scuff=0.25):
    """Moulded plastic / painted parts. chip: colour that shows through worn edges."""
    def build(nb):
        P = nb.coord('Object')
        X, Y, Z = nb.xyz(P)
        col = nb.mulc(base, nb.gray(nb.lin(nb.noise(P, 4.0, 3.0), 0.3, 0.7, 1 - var, 1 + var * 0.5)))
        if faded:
            up = nb.smooth(nb.vm('DOT_PRODUCT', nb.normal(), (0, 0, 1)), 0.2, 0.9)
            col = nb.mixc(nb.mul(up, faded), col, nb.mulc(base, (1.6, 1.6, 1.6)))
        g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.12, samples=8)), 1.5))
        col = nb.mixc(nb.mul(g, grime), col, (0.10, 0.09, 0.07))
        r = nb.add(rough, nb.add(nb.mul(nb.sub(nb.noise(P, 9.0), 0.5), 0.12), nb.mul(g, 0.2)))
        sc = nb.mul(nb.smooth(nb.abs(nb.sub(nb.noise(nb.mapping(P, (70, 70, 8)), 1.0, 2.0), 0.5)), 0.01, 0.0),
                    nb.smooth(nb.noise(P, 3.0), 0.5, 0.6))
        col = nb.mixc(nb.mul(sc, scuff), col, nb.mulc(base, (1.35, 1.35, 1.35)))
        r = nb.mixf(nb.mul(sc, scuff), r, nb.add(rough, 0.2))
        metal = 0.0
        if chip is not None:
            e = nb.bevel_edge(0.004)
            ch = nb.clamp01(nb.add(nb.smooth(nb.mul(e, nb.add(nb.noise(P, 35.0, 6.0, 0.6), 0.4)), 0.6, 0.8),
                                   nb.mul(nb.smooth(nb.noise(P, 18.0, 8.0, 0.65), 0.68, 0.74), chip_amt)))
            col = nb.mixc(ch, col, chip)
            r = nb.mixf(ch, r, 0.35)
            metal = nb.mul(ch, chip_metal)
        if wl:
            wz = nb.add(Z, nb.mul(nb.sub(nb.noise(P, 6.0, 3.0), 0.5), 0.04))
            w = nb.smooth(wz, -0.08, -0.16)
            col = nb.mixc(nb.mul(w, 0.75), col, (0.08, 0.09, 0.055))
            r = nb.mixf(w, r, 0.7)
            metal = nb.mul(metal, nb.sub(1.0, w)) if chip is not None else 0.0
        h = nb.mul(nb.noise(P, 220.0, 1.0), tex)
        if ribs:   # rings around a grip (axis along Blender Y)
            h = nb.add(h, nb.mul(nb.mul(nb.add(nb.m('SINE', nb.mul(Y, 2 * math.pi / ribs)), 1.0), 0.5), 0.0012))
        return dict(albedo=col, rough=r, metal=metal, height=h)
    return build


def steel(nb):
    P = nb.coord('Object')
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.05, samples=8)), 1.5))
    col = nb.mixc(nb.mul(g, 0.6), (0.55, 0.55, 0.54), (0.12, 0.11, 0.09))
    rough = nb.add(0.28, nb.add(nb.mul(nb.noise(P, 30.0), 0.12), nb.mul(g, 0.3)))
    return dict(albedo=col, rough=rough, metal=nb.sub(1.0, nb.mul(g, 0.6)), height=None)


def rope_mat(nb):
    P = nb.coord('Object')
    f = nb.noise(P, 90.0, 4.0, 0.6)
    col = nb.mulc((0.46, 0.43, 0.36), nb.gray(nb.lin(f, 0.3, 0.7, 0.75, 1.08)))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.03, samples=8)), 1.5))
    col = nb.mixc(nb.mul(g, 0.6), col, (0.12, 0.10, 0.07))
    col = nb.mixc(nb.mul(nb.smooth(nb.noise(P, 5.0), 0.55, 0.7), 0.4), col, (0.22, 0.2, 0.15))
    return dict(albedo=col, rough=0.88, metal=0.0, height=nb.mul(f, 0.0008))


def cowl_mat(nb):
    """Painted cowl: a parting groove, vent slots at the top rear, a side character line, chalky top, streaks."""
    d = plastic((0.40, 0.41, 0.41), 0.32, chip=(0.08, 0.08, 0.08), chip_amt=0.15, scuff=0.35, faded=0.3)(nb)
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    AX = nb.abs(X)
    part = nb.smooth(nb.abs(nb.sub(Z, 0.79)), 0.0025, 0.0008)
    vy = nb.mul(nb.smooth(Y, 2.225, 2.235), nb.smooth(Y, 2.35, 2.34))
    vent = nb.mul(nb.mul(vy, nb.smooth(Z, 0.915, 0.93)), nb.smooth(AX, 0.075, 0.065))
    vent = nb.mul(vent, nb.smooth(nb.m('SINE', nb.mul(X, 2 * math.pi / 0.014)), 0.25, 0.6))
    line = nb.mul(nb.smooth(nb.abs(nb.sub(Z, 0.87)), 0.004, 0.0), nb.smooth(AX, 0.1, 0.125))
    streak = nb.mul(nb.smooth(nb.noise(nb.mapping(P, (40, 40, 2)), 1.0, 3.0), 0.55, 0.68), nb.smooth(Z, 0.9, 0.82))
    col = nb.mixc(nb.mul(streak, 0.35), d['albedo'], (0.23, 0.225, 0.21))
    col = nb.mixc(nb.clamp01(nb.add(nb.mul(part, 0.85), vent)), col, (0.018, 0.018, 0.02))
    d['albedo'] = col
    d['height'] = nb.add(d['height'], nb.add(nb.add(nb.mul(part, -0.0012), nb.mul(vent, -0.0025)), nb.mul(line, 0.0008)))
    return d


def leg_mat(nb):
    """Painted midsection and gearcase: horizontal ribs under the powerhead, a water intake grille, worn edges."""
    d = plastic((0.05, 0.055, 0.06), 0.4, chip=(0.48, 0.49, 0.5), chip_amt=0.5, chip_metal=1.0, wl=True, scuff=0.4)(nb)
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    band = nb.mul(nb.smooth(Z, 0.36, 0.38), nb.smooth(Z, 0.62, 0.60))
    rib = nb.mul(nb.smooth(nb.abs(nb.sub(nb.fract(nb.mul(Z, 1 / 0.022)), 0.5)), 0.32, 0.2), band)
    grille = nb.mul(nb.mul(nb.smooth(Z, -0.255, -0.248), nb.smooth(Z, -0.2, -0.207)),
                    nb.smooth(nb.m('SINE', nb.mul(Y, 2 * math.pi / 0.01)), 0.2, 0.55))
    grille = nb.mul(grille, nb.mul(nb.smooth(Y, 2.06, 2.07), nb.smooth(Y, 2.13, 2.12)))   # front half of the gearcase
    d['albedo'] = nb.mixc(nb.mul(grille, 0.9), nb.mixc(nb.mul(rib, 0.25), d['albedo'], (0.09, 0.095, 0.1)), (0.01, 0.01, 0.01))
    d['height'] = nb.add(d['height'], nb.add(nb.mul(rib, 0.0018), nb.mul(grille, -0.002)))
    return d


M = {
    'out': proc_material('M_paint_out', paint('out')),
    'in': proc_material('M_paint_in', paint('in')),
    'floor': proc_material('M_floor', paint('floor')),
    'alu': proc_material('M_alu', bare_alu),
    'wood': proc_material('M_wood', wood),
    'steel': proc_material('M_steel', steel),
    'cowl': proc_material('M_cowl', cowl_mat),
    'leg': proc_material('M_leg', leg_mat),
    'pan': proc_material('M_pan', plastic((0.035, 0.036, 0.038), 0.45, grime=0.4, scuff=0.5)),
    'lower': proc_material('M_lower', plastic((0.05, 0.055, 0.06), 0.4, chip=(0.48, 0.49, 0.5), chip_amt=0.5,
                                              chip_metal=1.0, wl=True, scuff=0.4)),
    'rubber': proc_material('M_rubber', plastic((0.022, 0.022, 0.022), 0.72, grime=0.3, tex=0.0002, scuff=0.15)),
    'grip': proc_material('M_grip', plastic((0.022, 0.022, 0.022), 0.7, grime=0.3, ribs=0.008, scuff=0.1)),
    'prop': proc_material('M_prop', plastic((0.03, 0.03, 0.032), 0.4, chip=(0.5, 0.5, 0.5), chip_amt=0.6,
                                            chip_metal=1.0, wl=False, scuff=0.5)),
    'red': proc_material('M_red', plastic((0.42, 0.035, 0.02), 0.42, faded=0.35, grime=0.7, scuff=0.4)),
    'black': proc_material('M_black', plastic((0.03, 0.03, 0.03), 0.5, grime=0.3)),
    'tackle': proc_material('M_tackle', plastic((0.055, 0.07, 0.045), 0.48, faded=0.2, scuff=0.4)),
    'latch': proc_material('M_latch', plastic((0.26, 0.26, 0.25), 0.4)),
    'cooler': proc_material('M_cooler', plastic((0.56, 0.56, 0.53), 0.55, grime=0.8, scuff=0.5)),
    'coolerlid': proc_material('M_coolerlid', plastic((0.07, 0.12, 0.18), 0.5, faded=0.3, scuff=0.45)),
    'rope': proc_material('M_rope', rope_mat),
    'kill': proc_material('M_kill', plastic((0.35, 0.03, 0.02), 0.4)),
}

ATTRS = ['s', 'dc', 'ak', 'hull', 'rib']


def tag(ob, mat, **attrs):
    if mat is not None:
        assign(ob, M[mat])
    for k, v in attrs.items():
        const_attr(ob, k, v)
    return ob


def hexa(name, c, mat, bevel=0.0, seg=2):
    """Box from 8 three.js corners: bottom 4 (any consistent order), top 4 matching."""
    v = [B(*p) for p in c]
    f = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
    ob = mesh_obj(name, v, f)
    me = ob.data
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free()
    if bevel:
        m = ob.modifiers.new('bv', 'BEVEL'); m.width = bevel; m.segments = seg; m.limit_method = 'NONE'
        apply_mods(ob)
    for p in ob.data.polygons:
        p.use_smooth = True
    return tag(ob, mat)


def box3(name, center, size, mat, radius=0.005, seg=2):
    """Axis-aligned rounded box in three.js space."""
    cx, cy, cz = center
    sx, sy, sz = size
    ob = rounded_box(name, (sx, sz, sy), radius, seg, center=B(cx, cy, cz))
    return tag(ob, mat)


def loft(name, rings, mat, cap=True):
    """Closed loops (three.js points) joined ring to ring."""
    n = len(rings[0])
    verts = [B(*p) for r in rings for p in r]
    faces = []
    for i in range(len(rings) - 1):
        for j in range(n):
            j2 = (j + 1) % n
            faces.append((i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j))
    if cap:
        faces.append(tuple(range(n)))
        faces.append(tuple((len(rings) - 1) * n + j for j in range(n)))
    ob = mesh_obj(name, verts, faces)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data); bm.free()
    return tag(ob, mat)


def lathe(name, prof, origin, mat, segs=20, axis='z'):
    """Revolve [(axial, radius)] around an axis through `origin` (three.js), axis along +z or +y."""
    rings = []
    for a, r in prof:
        ring = []
        for k in range(segs):
            th = 2 * math.pi * k / segs
            if axis == 'z':
                ring.append((origin[0] + r * math.cos(th), origin[1] + r * math.sin(th), origin[2] + a))
            else:
                ring.append((origin[0] + r * math.cos(th), origin[1] + a, origin[2] + r * math.sin(th)))
        rings.append(ring)
    return loft(name, rings, mat)


def tube3(name, pts, r, mat, sides=10):
    return tag(tube_along(name, [B(*p) for p in pts], r, sides), mat)


def smooth_path(ctrl, n=40):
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


def foil(chord, thick, n=14):
    """Symmetric foil outline (leading edge toward +z), as (x, dz) pairs, closed loop."""
    pts = []
    for k in range(n + 1):
        c = (1 - math.cos(math.pi * k / n)) / 2        # 0 leading .. 1 trailing
        yt = 5 * thick * (0.2969 * math.sqrt(c) - 0.126 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1036 * c ** 4)
        pts.append((yt, chord * (0.5 - c)))
    upper = pts
    lower = [(-x, z) for x, z in reversed(pts[1:-1])]
    return upper + lower


# ============================================================================ hull
rows = []
for i in range(NR):
    t = i / (NR - 1)
    rows.append((t, section(t)))

verts, idx = [], {}
at = {k: [] for k in ATTRS}
for i, (t, s) in enumerate(rows):
    z = Z0 + t * L
    for j in range(-(NSEC - 1), NSEC):
        k = abs(j)
        x = s['X'][k] * (1 if j >= 0 else -1)
        y = s['Y'][k]
        zz = zt(y) if i == 0 else z
        idx[(i, j)] = len(verts)
        verts.append(B(x, y, zz))
        at['s'].append(t * L); at['dc'].append(s['A'][k] - s['chine']); at['ak'].append(s['A'][k])
        at['hull'].append(1.0); at['rib'].append(0.0)
faces = []
for i in range(NR - 1):
    for j in range(-(NSEC - 1), NSEC - 1):
        faces.append((idx[(i, j)], idx[(i, j + 1)], idx[(i + 1, j + 1)], idx[(i + 1, j)]))
hull = mesh_obj('hull', verts, faces)
for k, v in at.items():
    point_attr(hull, k, v)
# the outside must face out (starboard faces toward +x)
me = hull.data
mid = next(p for p in me.polygons if p.center.x > 0.3 and abs(p.center.y) < 0.3 and p.center.z > 0.1)
if mid.normal.x < 0:
    for p in me.polygons:
        p.flip()
bm = bmesh.new(); bm.from_mesh(me)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0035)
bm.to_mesh(me); bm.free()
hull.data.materials.append(M['out']); hull.data.materials.append(M['in'])
m = hull.modifiers.new('sol', 'SOLIDIFY'); m.thickness = SHELL; m.offset = -1; m.use_even_offset = True
m.material_offset = 1; m.material_offset_rim = 0
apply_mods(hull)

# transom plate (outer face aft, solidified forward)
s0 = SEC0
ring = [(s0['X'][k], s0['Y'][k]) for k in range(NSEC - 1, -1, -1)] + [(-s0['X'][k], s0['Y'][k]) for k in range(1, NSEC)]
cy0 = (s0['kl'] + s0['top']) / 2
tv = [B(0, cy0, zt(cy0))] + [B(x, y, zt(y)) for x, y in ring]
tf = [(0, k + 1, k + 2) for k in range(len(ring) - 1)] + [(0, len(ring), 1)]
transom = mesh_obj('transom', tv, tf)
if transom.data.polygons[0].normal.y < 0:   # outer face must look aft (+Y in Blender)
    for p in transom.data.polygons:
        p.flip()
transom.data.materials.append(M['out']); transom.data.materials.append(M['in'])
m = transom.modifiers.new('sol', 'SOLIDIFY'); m.thickness = 0.005; m.offset = -1; m.material_offset = 1
apply_mods(transom)
const_attr(transom, 's', -1.0)

parts_a = [hull, transom]

# ribs: L-section frames inside the hull every 0.42 m
RIB_S = [0.42 * k for k in range(1, 9)]
for k, sk in enumerate(RIB_S):
    s = section(sk / L)
    P = s['dense']; A = s['darc']
    for side in (-1, 1):
        sel = [i for i in range(1, len(P) - 1) if 0.03 < P[i][1] < s['top'] - 0.035]
        path, frames, aks = [], [], []
        for i in sel[::2]:
            tx, ty = P[i + 1] - P[i - 1]
            nl = math.hypot(tx, ty)
            nx, ny = ty / nl, -tx / nl            # outward normal of the half section (x>0 side)
            if nx < 0:
                nx, ny = -nx, -ny
            px, py = P[i][0] - nx * SHELL, P[i][1] - ny * SHELL
            path.append(B(side * px, py, Z0 + sk))
            frames.append((B(-side * nx, -ny, 0).normalized(), B(0, 0, 1)))
            aks.append(A[i])
        prof = [(0, -0.018), (0.003, -0.018), (0.003, 0.015), (0.024, 0.015), (0.024, 0.018), (0, 0.018)]
        rb = sweep(f'rib{k}{side}', path, prof, frames, smooth=False)
        n = len(prof)
        point_attr(rb, 's', [sk + b for _ in path for (a, b) in prof])
        point_attr(rb, 'ak', [ak for ak in aks for _ in prof])
        const_attr(rb, 'dc', 9.0); const_attr(rb, 'rib', 1.0)
        tag(rb, 'in')
        parts_a.append(rb)

# floor plate
fl_rows = []
for t in np.linspace(0.012, 0.80, 24):
    w = inner_hw(t, FLOOR_Y)
    z = Z0 + t * L
    fl_rows.append([B(x, FLOOR_Y, z) for x in np.linspace(-w, w, 5)])
fv = [v for r in fl_rows for v in r]
ff = [(i * 5 + j, i * 5 + j + 1, (i + 1) * 5 + j + 1, (i + 1) * 5 + j) for i in range(len(fl_rows) - 1) for j in range(4)]
floor = mesh_obj('floor', fv, ff)
if floor.data.polygons[0].normal.z < 0:
    for p in floor.data.polygons:
        p.flip()
m = floor.modifiers.new('sol', 'SOLIDIFY'); m.thickness = 0.012; m.offset = -1
apply_mods(floor)
tag(floor, 'floor')
parts_a.append(floor)


def bench(name, z0, z1, y0, y1, mat='in', bevel=0.008):
    t0, t1 = tz(z0), tz(z1)
    c = []
    for y in (y0, y1):
        a, b = inner_hw(t0, y), inner_hw(t1, y)
        c += [(-a, y, z0), (a, y, z0), (b, y, z1), (-b, y, z1)]
    return hexa(name, c, mat, bevel)


STERN = (Z0 + 0.12, Z0 + 0.56)
MID = (-0.06, 0.20)
BOW = (0.94, 1.18)
SEAT_TOP = 0.407
parts_a.append(bench('bench_stern', STERN[0], STERN[1], FLOOR_Y, 0.385))
parts_a.append(bench('bench_mid', MID[0], MID[1], 0.345, 0.385))
parts_a.append(hexa('bench_mid_leg', [(-0.08, FLOOR_Y, 0.0), (0.08, FLOOR_Y, 0.0), (0.08, FLOOR_Y, 0.14), (-0.08, FLOOR_Y, 0.14),
                                      (-0.08, 0.345, 0.0), (0.08, 0.345, 0.0), (0.08, 0.345, 0.14), (-0.08, 0.345, 0.14)], 'in', 0.006))
parts_a.append(bench('bench_bow', BOW[0], BOW[1], FLOOR_Y, 0.395))
# wooden seat planks on the stern bench (athwartships)
pw = (STERN[1] - STERN[0] - 0.05) / 3
for k in range(3):
    za = STERN[0] + 0.03 + k * (pw + 0.01)
    w = min(inner_hw(tz(za), 0.4), inner_hw(tz(za + pw), 0.4)) - 0.015
    parts_a.append(box3(f'plank{k}', (0, 0.396, za + pw / 2), (2 * w, 0.022, pw - 0.004), 'wood', 0.004))

# foredeck
fd_rows = []
for t in np.linspace(0.85, 0.986, 10):
    y = hermite(SHEER, t) - 0.012
    w = max(inner_hw(t, y), 0.004)
    fd_rows.append([B(x, y, Z0 + t * L) for x in np.linspace(-w, w, 5)])
fv = [v for r in fd_rows for v in r]
ff = [(i * 5 + j, i * 5 + j + 1, (i + 1) * 5 + j + 1, (i + 1) * 5 + j) for i in range(len(fd_rows) - 1) for j in range(4)]
fdeck = mesh_obj('foredeck', fv, ff)
if fdeck.data.polygons[0].normal.z < 0:
    for p in fdeck.data.polygons:
        p.flip()
m = fdeck.modifiers.new('sol', 'SOLIDIFY'); m.thickness = 0.004; m.offset = -1
apply_mods(fdeck)
tag(fdeck, 'in')
parts_a.append(fdeck)

# gunwale rails: a capped extrusion over the sheer, both sides and across the transom
RAIL = [(-0.014, -0.012), (-0.014, 0.004), (-0.010, 0.010), (0.010, 0.012), (0.018, 0.006), (0.022, -0.005),
        (0.022, -0.040), (0.016, -0.046), (0.010, -0.040), (0.010, -0.012)]
for side in (-1, 1):
    pts = []
    for i in range(0, NR - 2):
        t, s = rows[i]
        y = s['Y'][-1]
        pts.append(Vector((side * s['X'][-1], y, zt(y) if i == 0 else Z0 + t * L)))
    path, frames = [], []
    for i, p in enumerate(pts):
        d = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        n = Vector((d.z, 0, -d.x)).normalized()
        if n.x * side < 0:
            n = -n
        path.append(B(*p))
        frames.append((B(*n).normalized(), Vector((0, 0, 1))))
    parts_a.append(tag(sweep(f'rail{side}', path, RAIL, frames), 'alu'))
hb0, top0 = SEC0['X'][-1], SEC0['Y'][-1]
tp = [B(x, top0, zt(top0)) for x in np.linspace(-hb0 - 0.01, hb0 + 0.01, 12)]
parts_a.append(tag(sweep('rail_t', tp, RAIL, [(B(0, 0, -1), Vector((0, 0, 1)))] * len(tp)), 'alu'))
# bow cap, bow eye, bow handle
tb = 0.975
parts_a.append(box3('bowcap', (0, hermite(SHEER, tb) + 0.004, Z0 + tb * L + 0.02), (0.07, 0.035, 0.13), 'alu', 0.012))
bpy.ops.mesh.primitive_torus_add(major_radius=0.022, minor_radius=0.006, location=B(0, 0.28, 1.83), rotation=(0, math.pi / 2, 0))
eye = bpy.context.active_object; eye.name = 'boweye'; parts_a.append(tag(eye, 'steel'))
ht = hermite(SHEER, 0.9)
parts_a.append(tube3('bowhandle', smooth_path([(-0.09, ht - 0.005, 1.48), (-0.08, ht + 0.05, 1.50), (0.0, ht + 0.065, 1.51),
                                               (0.08, ht + 0.05, 1.50), (0.09, ht - 0.005, 1.48)], 6), 0.009, 'steel'))
# transom: motor pad, top channel, lifting handles, drain plug, corner cleats, oar sockets
yl, yh = top0 - 0.24, top0 - 0.005
parts_a.append(hexa('motorpad', [(-0.17, yl, zt(yl) + 0.005), (0.17, yl, zt(yl) + 0.005), (0.17, yl, zt(yl) + 0.04), (-0.17, yl, zt(yl) + 0.04),
                                 (-0.17, yh, zt(yh) + 0.005), (0.17, yh, zt(yh) + 0.005), (0.17, yh, zt(yh) + 0.04), (-0.17, yh, zt(yh) + 0.04)], 'wood', 0.004))
for sx in (-1, 1):
    x = sx * 0.5
    y = 0.40
    z = zt(y)
    parts_a.append(tube3(f'thandle{sx}', smooth_path([(x - 0.07, y, z + 0.002), (x - 0.065, y, z - 0.045), (x, y, z - 0.055),
                                                      (x + 0.065, y, z - 0.045), (x + 0.07, y, z + 0.002)], 6), 0.008, 'steel'))
    parts_a.append(box3(f'cleat{sx}', (sx * (hb0 - 0.08), top0 + 0.02, Z0 + 0.14), (0.025, 0.018, 0.12), 'steel', 0.008))
    so = section(tz(0.07))
    parts_a.append(tag(cylinder(f'oarsock{sx}', 0.011, 0.05, 10, B(sx * (so['X'][-1] + 0.03), so['Y'][-1] - 0.01, 0.07)), 'steel'))
parts_a.append(tag(cylinder('drain', 0.016, 0.018, 8, B(0, -0.10, zt(-0.10) - 0.008), (math.pi / 2, 0, 0)), 'steel'))

ensure_attrs(parts_a, ATTRS)
body = join(parts_a, 'skiff_body')


def unwrap_body(ob):
    """Hull faces: UVs straight from the hull lines (metres along x metres around), so the big panels have
    no seams; everything else: smart projection. Then one texel density for all and a tight pack."""
    me = ob.data
    uv = me.uv_layers.new(name='UVMap')
    sv = np.zeros(len(me.vertices)); me.attributes['s'].data.foreach_get('value', sv)
    av = np.zeros(len(me.vertices)); me.attributes['ak'].data.foreach_get('value', av)
    hv = np.zeros(len(me.vertices)); me.attributes['hull'].data.foreach_get('value', hv)
    for p in me.polygons:
        if all(hv[v] > 0.5 for v in p.vertices):
            sg = 1.0 if p.center.x >= 0 else -1.0
            for li in p.loop_indices:
                v = me.loops[li].vertex_index
                uv.data[li].uv = (sv[v], sg * av[v])
            p.select = False
        else:
            p.select = True
    set_active(ob)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.003, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=False)
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin=0.003)
    bpy.ops.object.mode_set(mode='OBJECT')


unwrap_body(body)
# hard edges on the rails/ribs/benches, smooth on the hull
body.data.set_sharp_from_angle(angle=math.radians(50)) if hasattr(body.data, 'set_sharp_from_angle') else None

# ============================================================================ outboard
P_TILT = (0.0, 0.50, zt(0.5) - 0.045)
S_Z = P_TILT[2] - 0.06
ZC = S_Z - 0.10
mparts = []
# clamp bracket outside, over the top and inside, with two screws and T handles
c = []
for y in (0.33, 0.52):
    za = zt(y) - 0.001
    c += [(-0.075, y, za), (0.075, y, za), (0.075, y, za - 0.032), (-0.075, y, za - 0.032)]
mparts.append(hexa('clamp_out', c, 'lower', 0.006))
mparts.append(box3('clamp_top', (0, 0.505, (zt(0.5) - 0.03 + Z0 + 0.075) / 2), (0.15, 0.03, (Z0 + 0.075) - (zt(0.5) - 0.03)), 'lower', 0.008))
zi = zt(0.42) + 0.045
mparts.append(box3('clamp_in', (0, 0.445, zi + 0.012), (0.15, 0.14, 0.02), 'lower', 0.006))
for sx in (-1, 1):
    x = sx * 0.06
    mparts.append(tag(cylinder(f'screw{sx}', 0.007, 0.09, 10, B(x, 0.42, zi + 0.03), (math.pi / 2, 0, 0)), 'steel'))
    mparts.append(tag(cylinder(f'thandle{sx}', 0.006, 0.08, 8, B(x, 0.42, zi + 0.07), (0, math.pi / 2, 0)), 'steel'))
    mparts.append(tag(cylinder(f'pad{sx}', 0.02, 0.008, 12, B(x, 0.42, zi - 0.004), (math.pi / 2, 0, 0)), 'steel'))
# tilt tube and swivel bracket
mparts.append(tag(cylinder('tilttube', 0.016, 0.2, 12, B(*P_TILT), (0, math.pi / 2, 0)), 'steel'))
mparts.append(tag(cylinder('swivel', 0.03, 0.36, 14, B(0, 0.46, S_Z)), 'lower'))
mparts.append(box3('swivel_arm', (0, 0.50, (S_Z + P_TILT[2]) / 2), (0.07, 0.07, 0.07), 'lower', 0.01))
# powerhead: lower pan and the top cowl (narrower toward the back)
mparts.append(box3('pan', (0, 0.70, ZC), (0.27, 0.13, 0.42), 'pan', 0.035, 3))
cowl = box3('cowl', (0, 0.865, ZC - 0.005), (0.29, 0.22, 0.44), 'cowl', 0.075, 4)
for v in cowl.data.vertices:
    z3 = -v.co.y
    back = max(0.0, (ZC - z3) / 0.22)
    up = max(0.0, (v.co.z - 0.865) / 0.11)
    v.co.x *= (1 - 0.14 * back) * (1 - 0.10 * up)
    v.co.z -= 0.035 * back * max(0.0, (v.co.z - 0.8) / 0.1)
mparts.append(cowl)
mparts.append(box3('latch', (0, 0.765, ZC + 0.215), (0.06, 0.02, 0.012), 'black', 0.004))
mparts.append(box3('vent', (0, 0.95, ZC - 0.19), (0.12, 0.03, 0.03), 'pan', 0.01))
# midsection and gearcase (streamlined), cavitation plate, torpedo, skeg
def foil_ring(y, chord, thick, zc):
    return [(x, y, zc + dz) for x, dz in foil(chord, thick / chord)]
rings = [foil_ring(y, 0.19 - 0.03 * k / 6, 0.068 - 0.012 * k / 6, S_Z - 0.06) for k, y in enumerate(np.linspace(0.64, -0.18, 7))]
mparts.append(loft('midsection', rings, 'leg'))
mparts.append(box3('avplate', (0, -0.18, S_Z - 0.13), (0.24, 0.012, 0.32), 'lower', 0.005))
rings = [foil_ring(y, 0.16, 0.055, S_Z - 0.07) for y in np.linspace(-0.185, -0.27, 3)]
mparts.append(loft('gearcase', rings, 'leg'))
tor = [(0.0, 0.0), (0.006, 0.02), (0.02, 0.034), (0.05, 0.042), (0.2, 0.042), (0.24, 0.036)]
mparts.append(lathe('torpedo', [(-a, r) for a, r in tor], (0, -0.29, S_Z + 0.03), 'lower', 18))
mparts.append(hexa('skeg', [(-0.006, -0.31, S_Z - 0.06), (0.006, -0.31, S_Z - 0.06), (0.006, -0.31, S_Z - 0.22), (-0.006, -0.31, S_Z - 0.22),
                            (-0.004, -0.43, S_Z - 0.14), (0.004, -0.43, S_Z - 0.14), (0.004, -0.43, S_Z - 0.21), (-0.004, -0.43, S_Z - 0.21)], 'lower', 0.002))
# tiller arm with a rubber twist grip, hinge, kill switch, fuel connector
ZG0, ZG1 = -1.47, -1.31
tbase = (0, 0.69, ZC + 0.215)
pts = smooth_path([tbase, (0, 0.695, -1.80), (0, 0.68, -1.6), (0, 0.668, ZG0)], 8)
mparts.append(tube3('tiller', pts, 0.022, 'pan', 12))
mparts.append(tag(cylinder('grip', 0.022, ZG1 - ZG0, 16, B(0, 0.666, (ZG0 + ZG1) / 2), (math.pi / 2, 0, 0)), 'grip'))
mparts.append(lathe('gripend', [(0, 0.0), (0.0, 0.016), (0.006, 0.022), (0.016, 0.022)], (0, 0.666, ZG1 + 0.016), 'rubber', 16)
              if False else tag(cylinder('gripend', 0.024, 0.012, 16, B(0, 0.666, ZG1 + 0.004), (math.pi / 2, 0, 0)), 'rubber'))
mparts.append(box3('hinge', tbase, (0.07, 0.06, 0.07), 'pan', 0.01))
mparts.append(tag(cylinder('kill', 0.012, 0.02, 12, B(0.04, 0.70, ZC + 0.23), (0, math.pi / 2, 0)), 'kill'))
mparts.append(tag(cylinder('fuelport', 0.012, 0.03, 10, B(-0.09, 0.68, ZC + 0.215), (math.pi / 2, 0, 0)), 'black'))
ensure_attrs(mparts, ATTRS)
motor_body = join(mparts, 'motor_body')

# propeller: hub and three twisted blades
PROP_C = (0, -0.29, S_Z - 0.235)
pparts = [lathe('hub', [(0.0, 0.0), (0.0, 0.03), (0.06, 0.033), (0.075, 0.02), (0.085, 0.0)],
                (PROP_C[0], PROP_C[1], PROP_C[2] + 0.03), 'prop', 16)]
pparts[0].data.transform(Matrix.Translation(Vector((0, 0, 0))))
for b_ in range(3):
    th0 = 2 * math.pi * b_ / 3
    vs, fs = [], []
    NU, NV = 8, 7
    for iu in range(NU):
        u = iu / (NU - 1)
        r = 0.028 + u * 0.085
        w = 0.05 * math.sin(math.pi * (0.2 + 0.75 * u)) + 0.008
        for iv in range(NV):
            v = (iv / (NV - 1)) * 2 - 1
            ang = th0 + v * w / r
            axial = -v * w * 0.55 - 0.03 * u      # pitch, a little rake aft
            vs.append(B(PROP_C[0] + r * math.cos(ang), PROP_C[1] + r * math.sin(ang), PROP_C[2] + axial))
    for iu in range(NU - 1):
        for iv in range(NV - 1):
            a = iu * NV + iv
            fs.append((a, a + 1, a + NV + 1, a + NV))
    bl = mesh_obj(f'blade{b_}', vs, fs)
    mm = bl.modifiers.new('sol', 'SOLIDIFY'); mm.thickness = 0.004; mm.offset = 0
    apply_mods(bl)
    pparts.append(tag(bl, 'prop'))
ensure_attrs(pparts, ATTRS)
prop = join(pparts, 'prop')

# ============================================================================ loose gear
gparts = []
# portable fuel tank (red), cap, vent, moulded handle, hose to the motor with a primer bulb
FT = (-0.30, FLOOR_Y + 0.105, -1.0)
gparts.append(box3('tank', FT, (0.24, 0.21, 0.34), 'red', 0.03, 3))
gparts.append(tag(cylinder('tankcap', 0.03, 0.022, 16, B(-0.30, FT[1] + 0.112, -0.90)), 'black'))
gparts.append(tag(cylinder('tankvent', 0.008, 0.012, 8, B(-0.37, FT[1] + 0.108, -0.86)), 'black'))
gparts.append(tube3('tankhandle', smooth_path([(-0.30, FT[1] + 0.1, -1.13), (-0.30, FT[1] + 0.135, -1.10), (-0.30, FT[1] + 0.14, -1.0),
                                               (-0.30, FT[1] + 0.135, -0.96), (-0.30, FT[1] + 0.1, -0.94)], 6), 0.012, 'red'))
gparts.append(tag(cylinder('tankport', 0.011, 0.03, 10, B(-0.30, FT[1] + 0.075, -1.175), (math.pi / 2, 0, 0)), 'black'))
hose = smooth_path([(-0.09, 0.68, ZC + 0.232), (-0.12, 0.62, -1.88), (-0.17, 0.48, -1.84), (-0.24, 0.44, -1.70), (-0.30, 0.43, -1.50),
                    (-0.33, 0.36, -1.32), (-0.32, 0.25, -1.22), (-0.30, FT[1] + 0.075, -1.19)], 8)
gparts.append(tube3('hose', hose, 0.008, 'rubber', 8))
bulb_p = Vector(hose[30])
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10, radius=0.024, location=B(*bulb_p))
bulb = bpy.context.active_object; bulb.name = 'bulb'; bulb.scale = (1, 1.9, 1)
d = (Vector(hose[32]) - Vector(hose[28])).normalized()
bulb.rotation_euler = B(*d).to_track_quat('Y', 'Z').to_euler()
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
bakelab.shade_smooth(bulb); gparts.append(tag(bulb, 'rubber'))
# tackle box
TB = (0.38, FLOOR_Y + 0.065, -0.35)
gparts.append(box3('tb_base', TB, (0.21, 0.13, 0.38), 'tackle', 0.012, 3))
gparts.append(box3('tb_lid', (TB[0], TB[1] + 0.088, TB[2]), (0.216, 0.045, 0.386), 'tackle', 0.014, 3))
lt = TB[1] + 0.11
gparts.append(tube3('tb_handle', smooth_path([(TB[0], lt - 0.002, TB[2] - 0.08), (TB[0], lt + 0.025, TB[2] - 0.065), (TB[0], lt + 0.03, TB[2]),
                                              (TB[0], lt + 0.025, TB[2] + 0.065), (TB[0], lt - 0.002, TB[2] + 0.08)], 6), 0.009, 'latch'))
for dz in (-0.12, 0.12):
    gparts.append(box3('tb_latch', (TB[0] - 0.109, TB[1] + 0.062, TB[2] + dz), (0.008, 0.045, 0.035), 'latch', 0.003))
# cooler
CO = (-0.30, FLOOR_Y + 0.14, 0.62)
gparts.append(box3('cooler', CO, (0.30, 0.28, 0.44), 'cooler', 0.03, 3))
gparts.append(box3('cooler_lid', (CO[0], CO[1] + 0.155, CO[2]), (0.31, 0.045, 0.45), 'coolerlid', 0.018, 3))
for dz in (-1, 1):
    gparts.append(box3('cooler_hdl', (CO[0], CO[1] + 0.08, CO[2] + dz * 0.228), (0.12, 0.025, 0.02), 'black', 0.008))
for dx in (-1, 1):
    gparts.append(box3('cooler_hinge', (CO[0] + 0.157, CO[1] + 0.14, CO[2] + dx * 0.12), (0.01, 0.03, 0.05), 'black', 0.003))
# rope coil on the bow seat, its tail tied to the bow handle
RC = (0.06, 0.395 + 0.008, 1.06)
coil = []
turns = 5.2
for k in range(int(turns * 40)):
    a = 2 * math.pi * k / 40
    r = 0.075 + 0.016 * a / (2 * math.pi)
    coil.append((RC[0] + r * math.cos(a), RC[1] + 0.003 * math.sin(a * 3.1) + 0.0015 * random.random(), RC[2] + r * math.sin(a) * 0.92))
end = Vector(coil[-1])
tail = smooth_path([tuple(end), (end.x + 0.03, RC[1] + 0.01, 1.24), (0.06, hermite(SHEER, 0.84) + 0.02, 1.36),
                    (0.0, hermite(SHEER, 0.9) + 0.05, 1.49)], 8)
gparts.append(tube3('rope', coil + tail[1:], 0.0075, 'rope', 8))
ensure_attrs(gparts, ATTRS)
props = join(gparts, 'skiff_props')

# ============================================================================ bake
bake_atlas([body], 'skiff_body', SIZE, OUT, ao_dist=0.35, final_name='skiff_paint', unwrap=False)
bake_atlas([motor_body, prop, props], 'skiff_gear', SIZE // 2, OUT, ao_dist=0.15, final_name='skiff_gear')

# ============================================================================ hierarchy + export
def empty(name, loc, parent=None):
    e = bpy.data.objects.new(name, None)
    link(e)
    e.location = B(*loc)
    if parent:
        e.parent = parent
        e.matrix_parent_inverse = parent.matrix_world.inverted()
    bpy.context.view_layer.update()
    return e


def parent_keep(ob, parent):
    bpy.context.view_layer.update()
    mw = ob.matrix_world.copy()
    ob.parent = parent
    ob.matrix_world = mw


def set_origin(ob, loc3):
    """Move the object's origin to a three.js point without moving the mesh."""
    o = B(*loc3)
    ob.data.transform(Matrix.Translation(-o))
    ob.location = ob.location + o


root = empty('skiff_real', (0, 0, 0))
for o in (body, props):
    parent_keep(o, root)
motor = empty('motor', P_TILT, root)
steer = empty('motor_steer', (0, P_TILT[1], S_Z), motor)
set_origin(motor_body, (0, P_TILT[1], S_Z))
parent_keep(motor_body, steer)
set_origin(prop, PROP_C)
parent_keep(prop, steer)
empty('tiller_grip', (0, 0.666, (ZG0 + ZG1) / 2), steer)
SEAT = (0.27, SEAT_TOP, -1.50)
empty('seat', SEAT, root)
empty('seat_mid', (0.0, 0.385, 0.07), root)
empty('wake', (0, 0, Z0 - 0.45), root)

for o in (body, props, motor_body, prop):
    o.data.update()
objs = [o for o in bpy.data.objects if o.name in ('skiff_real', 'skiff_body', 'skiff_props', 'motor', 'motor_steer', 'motor_body',
                                                  'prop', 'tiller_grip', 'seat', 'seat_mid', 'wake')]
raw = os.path.join(OUT, 'skiff_raw.glb')
export_glb(raw, objs)

# walkable table for RealSkiff.js (floor half-width per station)
tab = []
for z in np.linspace(Z0 + 0.05, 1.2, 25):
    tab.append((round(float(z), 3), round(inner_hw(tz(z), FLOOR_Y) - 0.06, 3)))
print('WALK_TABLE', tab)
print('INFO seat', SEAT, 'tilt', P_TILT, 'steer_z', S_Z, 'grip', (0, 0.666, (ZG0 + ZG1) / 2), 'prop', PROP_C)
print('INFO max half beam', max(section(t)['X'][-1] for t in np.linspace(0, 1, 50)))

if PREVIEW:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=raw)
    bakelab.preview(os.path.join(OUT, 'preview_34.png'), cam_loc=(3.6, -4.2, 2.0), target=(0, 0, 0.2))
    bakelab.preview(os.path.join(OUT, 'preview_top.png'), cam_loc=(0.8, 1.2, 3.2), target=(0, -0.2, 0.1), lens=30)
