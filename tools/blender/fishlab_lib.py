"""
FishLab: procedural fish parts for the game, modelled in Blender with Python.
Everything is generated from numbers here (original work, no imported assets).

Build public/models/fish_parts.glb (run from the project folder):

  blender --background --factory-startup --python tools/blender/fishlab_lib.py -- [out.glb]

Without an output path it writes public/models/fish_parts.glb. The shipped file is then compressed
(meshopt; the game bakes each node's transform back into its mesh):

  node tools/compress-assets.mjs public/models/fish_parts.glb public/models/fish_parts.glb

Parts (object names are what src/fishing/fishModel.js looks up):
  body_<shape>   one per body shape: slim deep torpedo tall long eel shark round disc needle flat
  tail_<type>    forked square round lunate shark
  dorsal_<type>  small spiky long sail shark
  fin_anal, fin_pectoral, fin_pelvic, fin_adipose

Model space (three.js, after export): length 1, nose at +z 0.5, tail at -0.5, back toward +y,
width along x. Blender is Z-up, so every point (x, y, z) is written to Blender as (x, -z, y) and the
glTF exporter turns it back.

Bodies are an analytic surface sampled on a grid: rings along the length (s: 0 tail .. 1 nose),
each a superellipse with its own back height, belly depth and half-width, plus anatomy on top:
gill cover (operculum) edge, mouth line and jaw (lower jaw ahead of the upper one on pike and
trout types), nostrils, an eye socket where the game puts the eye, a slight lateral-line groove,
shark gill slits and an underslung shark mouth. Grid lines are bent so the gill edge, the mouth
line and the lateral line each run along one line of vertices (crisp at a low triangle count),
and the faces round the eye, mouth and nostrils are split finer. Every vertex is then placed
from its own (u, v), so the finer faces lie exactly on the same surface.

UV layout matches the game's painted skins (src/fishing/fishModel.js):
u runs around the body from the belly (0) over the side (0.25) and back (0.5) to the belly (1),
and v runs along it from the tail (0) to the nose (1). u is the superellipse angle / 2pi, as before.

Fins are single thin sheets (edge thickness zero, for lighting as translucent): rays fan from the
base line to the outline, every ray a fold of the sheet (alternately up and down) so light picks
out the rays, with the membrane between ray tips cut back a little (deeply for spines).
Fin UV: u along the base (front 0 .. back 1), v from the base (0) to the edge (1).
"""
import bpy, bmesh, math, os, sys
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'public', 'models', 'fish_parts.glb')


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


def resample(poly, t):
    """Point at fraction t of the arc length of a polyline."""
    L = [0.0]
    for a, b in zip(poly, poly[1:]): L.append(L[-1] + math.dist(a, b))
    d = t * L[-1]
    for k in range(len(poly) - 1):
        if L[k] <= d <= L[k + 1] or k == len(poly) - 2:
            u = (d - L[k]) / max(L[k + 1] - L[k], 1e-9)
            return (poly[k][0] + (poly[k + 1][0] - poly[k][0]) * u, poly[k][1] + (poly[k + 1][1] - poly[k][1]) * u)


def _replace(name):
    old = bpy.data.objects.get(name)
    if old: bpy.data.objects.remove(old, do_unlink=True)


def smooth(a, b, x):
    t = min(max((x - a) / (b - a), 0.0), 1.0)
    return t * t * (3 - 2 * t)


def gauss(x, w):
    return math.exp(-(x / w) ** 2)


def to_blender(p):
    """three.js model space (x, y, z) -> Blender (x, -z, y)."""
    return (p[0], -p[2], p[1])


# ---------------------------------------------------------------------------------------------
# body shapes
# Profiles at stations along the body (s: 0 tail .. 1 nose): back height (top), belly depth (bot)
# and half-width (w), in model units. top+bot and 2w match SHAPES in fishModel.js (depth, width),
# so the game's scaling stays near 1 and the eye lands where the socket is.
#   expo: superellipse exponent of the cross-section (2 = ellipse, lower = lens-shaped)
#   kt/kb: how much narrower the section gets toward the back / belly
#   cheek: flatter cheeks on the head (gill covers)
#   op: gill cover edge (s at mid height, how far forward it curves at top/bottom, height range, size)
#   mouth: gape end (s), line height at the tip and its drop to the gape (as a fraction of the half
#          height), lower jaw lead (model units), groove depth
S_ = (0.0, 0.05, 0.12, 0.22, 0.35, 0.50, 0.60, 0.70, 0.78, 0.86, 0.93, 0.97, 1.0)
SHAPES = {
    'slim': dict(  # trout, minnow, whitefish
        top=(.040, .034, .034, .052, .085, .110, .115, .110, .098, .080, .060, .042, .016),
        bot=(.036, .030, .031, .046, .076, .093, .095, .090, .080, .065, .047, .032, .012),
        w=(.010, .009, .010, .019, .036, .051, .055, .054, .049, .041, .031, .022, .008),
        expo=2.1, kt=.28, kb=.10, cheek=.2,
        op=dict(s=.755, c=.045, lo=-.9, hi=.72, a=1.0),
        mouth=dict(sg=.866, tip=-.12, drop=.22, jaw=.006, depth=.12)),
    'deep': dict(  # perch, snapper, bream
        top=(.070, .060, .062, .102, .172, .220, .230, .218, .190, .146, .096, .060, .020),
        bot=(.062, .053, .056, .088, .142, .180, .190, .182, .160, .124, .082, .050, .015),
        w=(.013, .011, .012, .022, .042, .060, .065, .064, .059, .049, .035, .022, .007),
        expo=2.0, kt=.36, kb=.14, cheek=.25,
        op=dict(s=.745, c=.05, lo=-.9, hi=.72, a=1.0),
        mouth=dict(sg=.905, tip=-.05, drop=.25, jaw=.005, depth=.12)),
    'torpedo': dict(  # bass, mackerel, tuna, char
        top=(.036, .030, .032, .065, .115, .150, .155, .148, .130, .100, .066, .040, .012),
        bot=(.032, .027, .028, .055, .095, .120, .125, .120, .106, .084, .056, .034, .010),
        w=(.013, .010, .012, .030, .060, .080, .085, .083, .076, .062, .044, .027, .008),
        expo=2.25, kt=.22, kb=.08, cheek=.3,
        op=dict(s=.752, c=.045, lo=-.9, hi=.72, a=1.0),
        mouth=dict(sg=.872, tip=-.10, drop=.22, jaw=.005, depth=.12)),
    'tall': dict(  # angelfish, tang, butterflyfish
        top=(.070, .062, .095, .190, .278, .320, .330, .315, .280, .215, .140, .085, .025),
        bot=(.062, .055, .086, .168, .242, .280, .290, .278, .245, .190, .125, .075, .022),
        w=(.010, .008, .010, .020, .034, .043, .045, .044, .040, .034, .025, .016, .006),
        expo=2.0, kt=.42, kb=.18, cheek=.3,
        op=dict(s=.75, c=.05, lo=-.85, hi=.7, a=.9),
        mouth=dict(sg=.95, tip=0.0, drop=.1, jaw=.0, depth=.14)),
    'long': dict(  # pike, barracuda, catfish
        top=(.038, .031, .032, .050, .075, .086, .088, .086, .080, .064, .040, .025, .009),
        bot=(.034, .028, .029, .046, .070, .080, .082, .080, .074, .058, .034, .021, .008),
        w=(.013, .011, .012, .024, .044, .057, .060, .059, .056, .046, .032, .022, .009),
        expo=2.2, kt=.18, kb=.06, cheek=.3,
        op=dict(s=.765, c=.04, lo=-.9, hi=.72, a=1.0),
        mouth=dict(sg=.858, tip=-.05, drop=.18, jaw=.010, depth=.12)),
    'eel': dict(
        top=(.022, .026, .032, .040, .047, .051, .052, .052, .051, .048, .040, .028, .010),
        bot=(.020, .024, .030, .037, .044, .048, .048, .048, .047, .044, .036, .025, .008),
        w=(.006, .009, .014, .022, .032, .040, .043, .045, .045, .043, .036, .025, .008),
        expo=2.2, kt=.06, kb=.04, cheek=.1,
        op=dict(s=.84, c=.02, lo=-.6, hi=.05, a=.8),
        mouth=dict(sg=.925, tip=-.08, drop=.15, jaw=.004, depth=.15)),
    'shark': dict(
        top=(.030, .026, .028, .050, .085, .110, .115, .110, .098, .078, .052, .030, .006),
        bot=(.022, .019, .020, .036, .062, .080, .085, .082, .072, .055, .034, .018, .004),
        w=(.016, .013, .014, .030, .058, .080, .085, .083, .076, .062, .042, .024, .006),
        expo=2.3, kt=.2, kb=.05, cheek=0.0,
        op=None, slits=(.70, .717, .734, .751, .768),
        mouth=dict(ventral=True, s=.875, back=.035, wide=1.05, depth=.12)),
    'round': dict(  # puffers
        top=(.045, .042, .065, .135, .205, .250, .260, .250, .225, .180, .120, .075, .025),
        bot=(.040, .038, .060, .124, .190, .232, .240, .232, .208, .165, .110, .068, .022),
        w=(.020, .018, .036, .100, .165, .202, .210, .203, .182, .145, .096, .060, .020),
        expo=2.15, kt=.1, kb=.05, cheek=.0, no_ll=True,
        op=dict(s=.775, c=.03, lo=-.35, hi=.3, a=.8),
        mouth=dict(sg=.968, tip=-.05, drop=.05, jaw=.0, depth=.12)),
    'disc': dict(  # sunfish, dory
        top=(.060, .058, .135, .265, .365, .395, .400, .390, .355, .280, .180, .100, .030),
        bot=(.056, .054, .128, .250, .345, .375, .380, .370, .335, .262, .168, .093, .028),
        w=(.012, .010, .016, .030, .048, .058, .060, .059, .054, .045, .032, .020, .007),
        expo=2.0, kt=.42, kb=.18, cheek=.3,
        op=dict(s=.765, c=.05, lo=-.85, hi=.7, a=.9),
        mouth=dict(sg=.935, tip=-.05, drop=.3, jaw=.004, depth=.14)),
    'needle': dict(  # garfish
        top=(.016, .014, .016, .028, .040, .046, .047, .046, .043, .036, .024, .015, .005),
        bot=(.014, .012, .014, .025, .036, .042, .043, .042, .039, .032, .021, .013, .004),
        w=(.008, .007, .009, .020, .033, .039, .040, .039, .036, .030, .020, .013, .004),
        expo=2.2, kt=.12, kb=.05, cheek=.2,
        op=dict(s=.785, c=.035, lo=-.85, hi=.7, a=.9),
        mouth=dict(sg=.905, tip=-.05, drop=.1, jaw=.007, depth=.15)),
    'flat': dict(  # flatfish and rays: wide and thin
        top=(.008, .008, .010, .022, .042, .056, .060, .058, .052, .044, .032, .020, .008),
        bot=(.006, .006, .007, .015, .028, .037, .040, .039, .035, .030, .022, .014, .006),
        w=(.010, .010, .016, .070, .160, .215, .230, .225, .205, .175, .125, .075, .025),
        expo=2.0, kt=.0, kb=.0, cheek=.0, flat=True,
        op=None,
        mouth=dict(sg=.95, tip=0.0, drop=.05, jaw=.003, depth=.10)),
}

# grid: rings along the body (dense where the anatomy is) and columns round it
RINGS = (0.0, .02, .05, .09, .14, .2, .26, .32, .39, .46, .53, .60, .66, .71,
         .80, .835, .865, .89, .912, .932, .95, .965, .977, .986, .992, .9965, .9992, 1.0)
GILL_RINGS = (-.026, -.012, -.005, 0.0, .005, .012, .026)
HALF = 15                # column spans per side (30 round the body) ...
LL_SPLIT = .035          # ... plus a column each side of the lateral line (in radians)
EYE_S = 0.86             # the game puts the eye at z = 0.36, y = 0.18 * half height, x = 0.78 * half width there


class Body:
    def __init__(self, key, sp):
        self.key, self.sp = key, sp
        self.top = list(zip(S_, sp['top'])); self.bot = list(zip(S_, sp['bot'])); self.wid = list(zip(S_, sp['w']))
        self.e = sp['expo']
        self.op = sp.get('op'); self.mo = sp['mouth']; self.flat = sp.get('flat', False)
        self.eye = None
        # lateral line as painted on the skin: a quadratic curve from (u .31, v .8) via (.34, .5) to (.31, .08)
        self.ll = []
        for k in range(41):
            t = k / 40
            self.ll.append(((1 - t) ** 2 * .08 + 2 * t * (1 - t) * .5 + t * t * .8, (1 - t) ** 2 * .31 + 2 * t * (1 - t) * .34 + t * t * .31))
        self.ll.sort()

    # ---- the plain surface
    def tbw(self, s):
        t, b, w = interp(self.top, s), interp(self.bot, s), interp(self.wid, s)
        if s < .06 and not self.flat:   # the stalk thins and rounds off inside the caudal fin root
            k = smooth(0.0, .06, s)
            w *= .3 + .7 * k
            r = math.sqrt(max(0.0, 1 - ((.04 - s) / .04) ** 2)) if s < .04 else 1.0
            r = max(r, .3)
            t *= r; b *= r
        # round the snout off: the last stretch closes like a dome instead of a flat disc
        cap = 1.15 * max(self.sp['top'][-1], self.sp['bot'][-1], self.sp['w'][-1])
        if s > 1 - cap:
            k = math.sqrt(max(0.0, 1 - ((s - 1 + cap) / cap) ** 2))
            k = max(k, .02)
            t0, b0, w0 = interp(self.top, 1 - cap), interp(self.bot, 1 - cap), interp(self.wid, 1 - cap)
            t, b, w = t0 * k, b0 * k, w0 * k
        return max(t, 1e-4), max(b, 1e-4), max(w, 1e-4)

    def e_at(self, s):
        if not self.op: return self.e
        return self.e + self.sp['cheek'] * smooth(self.op['s'] - .06, self.op['s'] + .02, s) * (1 - smooth(.94, 1.0, s))

    def yn_of(self, phi, e=None):
        c = -math.cos(phi)
        return math.copysign(abs(c) ** (2 / (e or self.e)), c)

    def phi_of_yn(self, yn, e=None):
        c = math.copysign(abs(yn) ** ((e or self.e) / 2), yn)
        return math.acos(max(-1.0, min(1.0, -c)))

    def section(self, s, phi):
        t, b, w = self.tbw(s); e = self.e_at(s)
        sx = math.sin(phi); c = -math.cos(phi)
        yn = math.copysign(abs(c) ** (2 / e), c); xs = math.copysign(abs(sx) ** (2 / e), sx)
        taper = 1 - self.sp['kt'] * max(yn, 0) ** 2 - self.sp['kb'] * max(-yn, 0) ** 2
        return w * xs * taper, (t if yn > 0 else b) * yn, yn

    # ---- feature lines
    def ll_phi(self, s):
        """Angle (0..pi, right side) of the lateral line at s."""
        return 2 * math.pi * interp(self.ll, s)

    def ll_act(self, s):
        if self.flat: return 0.0
        end = self.op['s'] if self.op else .7
        return smooth(.05, .13, s) * (1 - smooth(end - .07, end - .015, s))

    def mouth_yn(self, s):
        m = self.mo
        return m['tip'] - m['drop'] * min(max((1 - s) / (1 - m['sg']), 0), 1.2)

    def mouth_phi(self, s):
        return self.phi_of_yn(max(min(self.mouth_yn(s), .95), -.95), self.e_at(s))

    def mouth_act(self, s):
        return 0.0 if self.mo.get('ventral') else smooth(self.mo['sg'] - .004, self.mo['sg'] + .03, s)

    def op_edge(self, phi):
        """s of the gill cover edge at this angle (curves forward toward the top and bottom)."""
        yn = min(self.yn_of(phi), .75)
        return self.op['s'] + self.op['c'] * yn * yn + .03 * max(-yn - .55, 0) ** 2 + .12 * max(yn - .35, 0) ** 2

    def vmouth_edge(self, phis):
        m = self.mo
        return m['s'] + m['back'] * min(phis / m['wide'], 1.0) ** 2 * (1 - smooth(m['wide'], m['wide'] + .6, phis))

    # ---- grid
    def columns(self):
        """Base angles of the columns on the right side, 0 (belly) .. pi (back), denser on the flank."""
        cols = []
        for j in range(HALF + 1):
            x = j / HALF
            cols.append(math.pi * (x + .32 * math.sin(2 * math.pi * x) / (2 * math.pi)) if 0 < j < HALF else math.pi * x)
        return cols

    def rings(self):
        rs = list(RINGS)
        def add(c, offs):
            for o in offs: rs.append(c + o)
        if self.op: add(self.op['s'], GILL_RINGS)
        for sl in self.sp.get('slits', ()): add(sl, (-.0045, 0.0, .0045))
        if self.mo.get('ventral'): add(self.mo['s'], (-.012, -.005, 0.0, .005, .012))
        rs = sorted(set(round(r, 5) for r in rs))
        out = []
        for r in rs:  # drop base rings that crowd a feature ring
            if out and r - out[-1] < .0035 and r not in (0.0, 1.0):
                continue
            out.append(r)
        if out[-1] != 1.0: out[-1] = 1.0
        return out

    def warp_phi(self, s, phi0, side_cols):
        """Bend the columns so one runs along the lateral line and one along the mouth line."""
        d = 0.0
        f0 = side_cols['ll']
        if abs(phi0 - f0) < .42:
            k = 1 - abs(phi0 - f0) / .42
            d += (self.ll_phi(min(max(s, .08), .8)) - f0) * k * k * (3 - 2 * k)
        if not self.mo.get('ventral'):
            f0 = side_cols['mouth']; a = smooth(self.mo['sg'] - .08, self.mo['sg'] - .01, s)
            if a > 0 and abs(phi0 - f0) < .6:
                k = 1 - abs(phi0 - f0) / .6
                d += (self.mouth_phi(max(s, self.mo['sg'])) - f0) * a * k * k * (3 - 2 * k)
        return phi0 + d

    def warp_s(self, s0, phi):
        phis = phi if phi <= math.pi else 2 * math.pi - phi
        d = 0.0
        if self.op:
            d += (self.op_edge(phis) - self.op['s']) * gauss(s0 - self.op['s'], .06)
        if self.mo.get('ventral'):
            d += (self.vmouth_edge(phis) - self.mo['s']) * gauss(s0 - self.mo['s'], .04)
        return min(max(s0 + d, 0.0), 1.0) if 0 < s0 < 1 else s0

    # ---- anatomy on the surface
    def displace(self, s, phi, yn, w, apr=None):
        """Outward offset (model units) and forward shift at (s, phi)."""
        phis = phi if phi <= math.pi else 2 * math.pi - phi
        d = 0.0; dz = 0.0
        if self.op:
            o = self.op
            ds = s - self.op_edge(phis)
            fade = (1 - smooth(o['hi'] - .18, o['hi'], yn)) * (1 - smooth(-o['lo'] - .18, -o['lo'], -yn)) * o['a']
            if fade > 0:
                # a soft flap: it rises gradually over its rear edge, with only a shallow dip just behind it
                lip = smooth(-.014, -.001, ds) * (1 - smooth(.015, .12, ds))
                d += w * fade * (.038 * lip - .01 * gauss(ds + .009, .008))
                d -= w * fade * .018 * gauss(ds - .05, .007) * (1 - smooth(.1, .45, yn))  # preopercle
        for sl in self.sp.get('slits', ()):
            fade = (1 - smooth(.2, .45, yn)) * (1 - smooth(.45, .7, -yn))
            d -= w * .05 * gauss(s - sl, .0028) * fade
        m = self.mo
        if m.get('ventral'):
            ds = s - self.vmouth_edge(phis)
            fade = 1 - smooth(m['wide'] * .85, m['wide'], phis)
            d -= w * m['depth'] * gauss(ds, .0042) * fade
            d -= w * .03 * smooth(-.004, .004, -ds) * fade * smooth(m['s'] - .03, m['s'], s)
        else:
            act = self.mouth_act(s)
            if act > 0:
                pm = self.mouth_phi(s)
                # a lip line, not a gash: a narrow shallow crease, the upper lip's edge rolled slightly over it
                d -= w * m['depth'] * .3 * act * gauss(phis - pm, .022)
                d += w * .014 * act * gauss(phis - pm - .035, .022)    # upper lip edge
                below = 1 - smooth(pm - .06, pm + .005, phis)
                d -= w * .01 * act * below                           # upper lip overhangs the lower jaw
                d += w * .04 * gauss(s - (m['sg'] + .03), .025) * gauss(phis - pm - .16, .12)  # maxilla
                S = smooth(m['sg'] - .02, 1.0, s) ** 1.5
                below_z = 1 - smooth(pm - .12, pm + .02, phis)
                dz += m['jaw'] * S * (below_z - 1)
        if self.eye and self.eye.get('nostrils'):
            for (sn, pn) in self.eye['nostrils']:
                sg_ = .15 * self.eye['R']
                d -= .35 * sg_ * gauss(s - sn, sg_) * gauss((phis - pn) * (apr or w), sg_)
        if self.ll_act(s) > 0 and not self.sp.get('no_ll'):
            d -= w * .03 * self.ll_act(s) * gauss(phis - self.ll_phi(s), .022)
        return d, dz

    def point(self, s, phi, socket=True):
        x, y, yn = self.section(s, phi)
        t, b, w = self.tbw(s)
        h = 1e-3
        xa, ya, _ = self.section(s, phi + h); xb, yb, _ = self.section(s, phi - h)
        tx, ty = xa - xb, ya - yb; L = math.hypot(tx, ty) or 1.0
        nx, ny = ty / L, -tx / L
        d, dz = self.displace(s, phi, yn, w, L / (2 * h))
        x += d * nx; y += d * ny
        z = s - .5 + dz
        if socket and self.eye and not self.flat:
            E = self.eye; side = 1 if x > 0 else -1
            r = math.hypot(z - E['z'], y - E['y'])
            if r < 1.8 * E['R']:
                R = E['R']
                # a groove round the eyeball and a soft orbit rim beyond it
                x = side * (abs(x) - min(.11 * R, .0032) * gauss(r - 1.04 * R, .17 * R) + min(.09 * R, .0026) * gauss(r - 1.45 * R, .28 * R))
        return (x, y, z)

    def measure(self):
        """Back height, belly depth and half-width per slice, measured as the game measures them."""
        N = 60
        top = [0.0] * N; bot = [0.0] * N; wid = [0.0] * N
        for i in range(301):
            s = i / 300
            for j in range(72):
                x, y, z = self.point(s, j / 72 * 2 * math.pi, socket=False)
                k = min(N - 1, max(0, int(math.floor((z + .5) * N))))
                top[k] = max(top[k], y); bot[k] = max(bot[k], -y); wid[k] = max(wid[k], abs(x))
        for a in (top, bot, wid):
            for k in range(1, N):
                if not a[k]: a[k] = a[k - 1]
        def at(a, s):
            f = min(max(s, 0), .9999) * (N - 1); k = int(f); u = f - k
            return a[k] + (a[min(k + 1, N - 1)] - a[k]) * u
        return dict(maxTop=max(top), maxBot=max(bot), maxW=max(wid), w=lambda s: at(wid, s), top=lambda s: at(top, s))

    def setup_eye(self):
        P = self.measure()
        H = (P['maxTop'] + P['maxBot']) / 2
        R = min(max(H * .16, .019), .042)   # the game's eye radius (fishModel.js eyeR)
        ye = .18 * H
        self.eye = dict(z=EYE_S - .5, y=ye, x=.78 * P['w'](EYE_S), R=R)
        # nostrils: two small pits in front of the eye, a little higher
        t, b, w = self.tbw(EYE_S)
        yn_e = ye / t
        pn = self.phi_of_yn(min(yn_e + .2, .8), self.e_at(.93))
        s0 = EYE_S + (1 - EYE_S) * .42
        self.eye['nostrils'] = [(s0, pn), (s0 + .013, pn - .03)]
        self.prof = P


def make_body(key, sp):
    """Build body_<key>: the sampled surface, refined round the eye, mouth and nostrils."""
    name = 'body_' + key
    _replace(name)
    B = Body(key, sp)
    B.setup_eye()
    cols = B.columns()
    ll0 = B.ll_phi(.45); mo0 = B.mouth_phi((1 + sp['mouth']['sg']) / 2) if not sp['mouth'].get('ventral') else -1
    def nearest(a): return min(range(1, HALF), key=lambda j: abs(cols[j] - a))
    jl = nearest(ll0)
    side = list(cols)
    side_cols = {'ll': cols[jl]}
    # split the lateral-line column into a narrow groove: one extra column on each side of it
    side = side[:jl] + [cols[jl] - LL_SPLIT, cols[jl], cols[jl] + LL_SPLIT] + side[jl + 1:]
    if mo0 >= 0:
        jm = min(range(1, len(side) - 1), key=lambda j: abs(side[j] - mo0) if abs(side[j] - cols[jl]) > .3 else 9)
        side_cols['mouth'] = side[jm]
    # full ring of base angles: right side 0..pi, then the left side mirrored
    ring = side[:-1] + [2 * math.pi - a for a in reversed(side[1:])]
    seg = len(ring)
    rings = B.rings()

    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('UVMap')
    poletag = bm.verts.layers.int.new('pole')
    grid = []; params = {}
    for s0 in rings:
        row = []
        for a0 in ring:
            mirror = a0 > math.pi
            a = 2 * math.pi - a0 if mirror else a0
            a = B.warp_phi(s0, a, side_cols)
            phi = 2 * math.pi - a if mirror else a
            s = B.warp_s(s0, phi)
            v = bm.verts.new(to_blender(B.point(s, phi)))
            params[v] = (s, phi)
            row.append(v)
        grid.append(row)
    nr = len(rings)
    for i in range(nr - 1):
        for j in range(seg):
            j2 = (j + 1) % seg
            vs = (grid[i][j], grid[i][j2], grid[i + 1][j2], grid[i + 1][j])
            f = bm.faces.new(vs)
            for loop in f.loops:
                s, phi = params[loop.vert]
                u = phi / (2 * math.pi)
                if j2 == 0 and loop.vert in (grid[i][j2], grid[i + 1][j2]): u = 1.0
                loop[uvl].uv = (u, s)
    for idx, rev in ((0, True), (nr - 1, False)):
        rowv = grid[idx]
        c = bm.verts.new(sum((v.co for v in rowv), Vector()) / seg)
        c[poletag] = 1
        for j in range(seg):
            vs = (rowv[(j + 1) % seg], rowv[j], c) if rev else (rowv[j], rowv[(j + 1) % seg], c)
            f = bm.faces.new(vs)
            for loop in f.loops: loop[uvl].uv = ((j + .5) / seg if loop.vert is c else (1.0 if (loop.vert is rowv[0] and j == seg - 1) else params[loop.vert][1] / (2 * math.pi)), rings[idx])

    # ---- finer faces where the detail is
    def face_param(f):
        us = [l[uvl].uv[0] for l in f.loops]; vs = [l[uvl].uv[1] for l in f.loops]
        if max(us) - min(us) > .5: return None
        return sum(vs) / len(vs), sum(us) / len(us) * 2 * math.pi, max(vs) - min(vs)
    E = B.eye
    def eye_r(f):
        pr = face_param(f)
        if pr is None: return 9
        s, phi, _ = pr
        x, y, z = B.point(s, phi, socket=False)
        return math.hypot(z - E['z'], y - E['y']) / E['R']
    def refine(pred, most):
        """Split the faces pred() scores below 1 (lowest scores first, at most `most` faces)."""
        scored = sorted((sc, i, f) for i, f in enumerate(bm.faces) for sc in [pred(f)] if sc < 1)
        faces = [f for _, _, f in scored[:most]]
        edges = list({e for f in faces for e in f.edges})
        if edges:
            bmesh.ops.subdivide_edges(bm, edges=edges, cuts=1, use_grid_fill=True)
        if os.environ.get('FISHLAB_DEBUG'): print(key, 'refine', len(faces), '->', sum(len(f.verts) - 2 for f in bm.faces), 'tris')
    if not B.flat:
        refine(lambda f: abs(eye_r(f) - 1.25) / .6, 36)
        refine(lambda f: abs(eye_r(f) - 1.3) / .45, 26)
        if not sp['mouth'].get('ventral'):
            def near_mouth(f):
                pr = face_param(f)
                if pr is None: return 9
                s, phi, _ = pr
                phis = phi if phi <= math.pi else 2 * math.pi - phi
                return abs(phis - B.mouth_phi(s)) / .13 if sp['mouth']['sg'] - .015 < s < .992 else 9
            refine(near_mouth, 30)
        def near_nostril(f):
            pr = face_param(f)
            if pr is None: return 9
            s, phi, _ = pr
            phis = phi if phi <= math.pi else 2 * math.pi - phi
            return min(math.hypot((s - sn) / .014, (phis - pn) / .18) for sn, pn in E['nostrils'])
        refine(near_nostril, 10)
        refine(near_nostril, 10)

    # ---- every vertex placed from its own (u, v): new vertices land on the true surface
    for v in bm.verts:
        if v[poletag] or not v.link_loops: continue
        uv = v.link_loops[0][uvl].uv
        s, u = uv[1], uv[0]
        v.co = to_blender(B.point(s, u * 2 * math.pi))
    for c in [v for v in bm.verts if v[poletag]]:
        nb = [e.other_vert(c) for e in c.link_edges]
        c.co = sum((v.co for v in nb), Vector()) / len(nb)
        # put the pole at the very end so no cap face turns backward (the lower jaw leads at the nose)
        c.co.y = min(v.co.y for v in nb) - 1e-4 if c.co.y < 0 else max(v.co.y for v in nb) + 1e-4
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method='BEAUTY', ngon_method='BEAUTY')
    bm.normal_update()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    # the flat end at the tail (under the caudal fin) keeps its own normals
    sharp = me.attributes.get('sharp_edge') or me.attributes.new('sharp_edge', 'BOOLEAN', 'EDGE')
    for e in me.edges:
        if all(me.vertices[i].co.y > .4999 for i in e.vertices): sharp.data[e.index].value = True
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    # eye socket centre and radius in model space (three.js axes), exported as node extras: userData.eye
    obj['eye'] = [round(E['x'], 5), round(E['y'], 5), round(E['z'], 5), round(E['R'], 5)]
    return obj


# ---------------------------------------------------------------------------------------------
# fins: fin space is three.js model space; z forward (toward the nose), y outward from the base

def make_fin(name, base, tips, rays=12, steps=6, pleat=.0045, notch=.05, bow=.03, edge_bias=1.0):
    """A fin as one thin sheet. base(t) and tips(t) give (z, y) of ray t (0 front .. 1 back) at the
    base and at its tip. Each ray is a fold of the sheet, alternately up and down; between ray tips
    the membrane is cut back by notch(t) (a number or a function)."""
    _replace(name)
    ncol = 2 * rays - 1
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new('UVMap')
    grid = []
    for c in range(ncol):
        t = c / (ncol - 1)
        B0 = base(t); E0 = tips(t)
        is_ray = c % 2 == 0
        n = notch(t) if callable(notch) else notch
        if not is_ray:
            E0 = (B0[0] + (E0[0] - B0[0]) * (1 - n), B0[1] + (E0[1] - B0[1]) * (1 - n))
        dz, dy = E0[0] - B0[0], E0[1] - B0[1]
        L = math.hypot(dz, dy) or 1.0
        pz, py = -dy / L, dz / L        # bend rays slightly backward
        sign = (1 if (c // 2) % 2 == 0 else -1) if is_ray else 0
        row = []
        for k in range(steps + 1):
            q = (k / steps) ** edge_bias
            z = B0[0] + dz * q + pz * bow * L * math.sin(math.pi * q)
            y = B0[1] + dy * q + py * bow * L * math.sin(math.pi * q)
            amp = pleat * sign * (.25 + .75 * q) * (1 - .35 * q ** 3)
            row.append(bm.verts.new(to_blender((amp, y, z))))
        grid.append((row, t))
    for c in range(ncol - 1):
        (ra, ta), (rb, tb) = grid[c], grid[c + 1]
        for k in range(steps):
            f = bm.faces.new((ra[k], rb[k], rb[k + 1], ra[k + 1]))
            for loop, uu, vv in zip(f.loops, (ta, tb, tb, ta), (k / steps, k / steps, (k + 1) / steps, (k + 1) / steps)):
                loop[uvl].uv = (uu, vv)
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method='BEAUTY')
    bm.normal_update()
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    obj = bpy.data.objects.new(name, me); lab().objects.link(obj)
    return obj


def outline(pts, n=48):
    return curve(pts, n)


def line(a, b):
    return lambda t: (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def along(poly):
    return lambda t: resample(poly, t)


def build_fins():
    # ---- tails: base is a short upright line at z 0.02 (the game scales y by the tail height and z by 0.27)
    def tail(name, hb, margin, rays=16, pleat=.005, notch=.03, steps=6):
        make_fin(name, line((.12, hb), (.12, -hb)), along(outline(margin, 60)), rays=rays, steps=steps,
                 pleat=pleat, notch=notch, bow=.0)
    tail('tail_forked', .3, [(-.93, .99), (-.80, .70), (-.66, .38), (-.56, .10), (-.54, 0), (-.56, -.10), (-.66, -.38), (-.80, -.70), (-.93, -.99)])
    tail('tail_square', .32, [(-.80, .86), (-.86, .62), (-.87, .30), (-.86, 0), (-.87, -.30), (-.86, -.62), (-.80, -.86)])
    tail('tail_round', .3, [(-.52, .72), (-.78, .58), (-.95, .32), (-1.0, 0), (-.95, -.32), (-.78, -.58), (-.52, -.72)], rays=15)
    tail('tail_lunate', .24, [(-.78, 1.15), (-.60, .78), (-.44, .38), (-.36, .10), (-.35, 0), (-.36, -.10), (-.44, -.38), (-.60, -.78), (-.78, -1.15)], rays=16, pleat=.003)
    tail('tail_shark', .24, [(-1.04, 1.28), (-.92, .98), (-.74, .58), (-.60, .26), (-.56, .06), (-.60, -.16), (-.70, -.40), (-.68, -.57)], rays=11, pleat=.0012, notch=0.0)

    # ---- dorsals: base along y = 0 from the front (+z) to the back (-z); the game bends it onto the back
    make_fin('dorsal_small', line((.5, 0), (-.5, 0)),
             along(outline([(.16, .89), (-.02, .80), (-.22, .58), (-.40, .30), (-.50, .04)], 48)), rays=12, steps=6, notch=.04)

    # perch-type: a spiny front part (spines stand clear of the membrane) and a soft, rounded rear part
    spines = [(0, .42), (.07, .80), (.14, .95), (.21, .92), (.28, .84), (.35, .72), (.42, .58), (.49, .42), (.54, .26)]
    soft = [(.56, .34), (.63, .62), (.71, .72), (.79, .68), (.87, .52), (.94, .30), (1.0, .05)]
    def spiky_tip(t):
        pts = spines + soft
        h = interp(pts, t)
        lean = .07 if t < .55 else .05 + .06 * (1 - t)
        return (.5 - t - lean, h)
    make_fin('dorsal_spiky', line((.5, 0), (-.5, 0)), spiky_tip, rays=17, steps=6,
             notch=lambda t: .34 if t < .54 else .05, pleat=.004)
    make_fin('dorsal_long', line((1.0, 0), (-1.0, 0)),
             along(outline([(.86, .30), (.6, .37), (.0, .38), (-.6, .33), (-.9, .2), (-1.0, .02)], 60)), rays=22, steps=4, notch=.04, pleat=.003)
    make_fin('dorsal_sail', line((.5, 0), (-.5, 0)),
             along(outline([(.32, 1.4), (.12, 1.72), (-.10, 1.6), (-.30, 1.1), (-.44, .5), (-.50, .04)], 60)), rays=14, steps=7, notch=.06, pleat=.004)
    make_fin('dorsal_shark', line((.5, 0), (-.5, 0)),
             along(outline([(-.05, 1.07), (-.20, .80), (-.24, .45), (-.30, .16), (-.50, .02)], 40)), rays=7, steps=6, notch=0.0, pleat=.0005, bow=.06)

    # ---- the rest
    make_fin('fin_anal', line((.5, 0), (-.5, 0)),
             along(outline([(.14, .80), (-.06, .66), (-.26, .42), (-.42, .20), (-.50, .03)], 40)), rays=10, steps=5, notch=.05)
    # pectoral: short base at the origin, rays fanning back (-z) and out (+y)
    make_fin('fin_pectoral', line((.15, 0), (0, 0)),
             along(outline([(-.28, .74), (-.52, .66), (-.70, .45), (-.76, .22), (-.62, .05)], 40)), rays=9, steps=5, notch=.04, pleat=.004, bow=.05)
    make_fin('fin_pelvic', line((.12, 0), (0, 0)),
             along(outline([(-.34, .62), (-.58, .48), (-.70, .24), (-.52, .04)], 40)), rays=7, steps=5, notch=.05, pleat=.004, bow=.04)
    # adipose: a small fleshy fin without rays (trout, char, salmon, catfish)
    make_fin('fin_adipose', line((.5, 0), (-.5, 0)),
             along(outline([(.2, .30), (.0, .50), (-.25, .52), (-.42, .32), (-.5, .05)], 30)), rays=5, steps=4, notch=0.0, pleat=0.0, bow=.0)


def build_all():
    for o in list(lab().objects): bpy.data.objects.remove(o, do_unlink=True)
    for key, sp in SHAPES.items():
        make_body(key, sp)
    build_fins()


def export(path=OUT):
    for o in bpy.context.view_layer.objects: o.select_set(False)
    for o in lab().objects: o.select_set(True)
    bpy.context.view_layer.objects.active = lab().objects[0]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True,
                              export_materials='NONE', export_vertex_color='NONE', export_animations=False,
                              export_normals=True, export_texcoords=True, export_extras=True)
    return path


def report():
    for o in sorted(lab().objects, key=lambda o: o.name):
        tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
        print('%-14s %5d tris %5d verts' % (o.name, tris, len(o.data.vertices)))


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    build_all()
    report()
    print('wrote', export(argv[0] if argv else OUT))
