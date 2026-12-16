"""Grows the island's trees and bushes.

  blender --background --python tools/blender/treelab.py            models + far pictures
  blender --background --python tools/blender/treelab.py -- models  models only (seconds)

Every plant is a bark-covered skeleton (curved tubes) dressed with leaf cards from the sheets that
foliage_cards.py renders. Lengths are metres, y is up (three.js axes). One plant gives two meshes:
<name>_0 for close up and <name>_1 for the middle distance (fewer, larger cards on the same spots),
plus one row of pictures from 8 sides for far away.

Vertex data next to position/normal/uv:
  _VEG   (u8 x4)  texture layer | shade inside the crown | colour variation | flutter (0 = bark)
  _SWAY  (u8 x2)  how far this spot leans in a gust | phase
The normals of the leaves point out of the crown, not out of the card, so light rolls softly
around the tree.

Output: assets_src/trees/out/trees.glb, far_col.png, far_nrm.png (then tools/foliage-pack.mjs).
"""
import sys, os, math, json, struct
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'assets_src', 'trees', 'out')
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []

# layers of the texture array (keep in step with tools/foliage-pack.mjs)
LEAF, FIR, BLOSSOM, FROND, BARK_BROAD, BARK_PINE, BARK_CHERRY, BARK_PALM = range(8)
e = .004
quad = lambda layer, x, y: (layer, x + e, y + e, x + .5 - e, y + .5 - e)
T_BROAD = [quad(LEAF, 0, 0), quad(LEAF, .5, 0), quad(LEAF, 0, .5)]
T_WILLOW = quad(LEAF, .5, .5)
T_FIR = [quad(FIR, 0, 0), quad(FIR, .5, 0)]
T_BUSH_A, T_BUSH_B = quad(FIR, 0, .5), quad(FIR, .5, .5)
T_BLOSSOM = [quad(BLOSSOM, 0, 0), quad(BLOSSOM, .5, 0)]
T_BUSH_FLOWER = quad(BLOSSOM, 0, .5)
T_HUSK, T_CUT = (BLOSSOM, .5 + e, .5 + e, .75 - e, 1 - e), (BLOSSOM, .75 + e, .75 + e, 1 - e, 1 - e)
T_FROND = [(FROND, e, q / 3 + e, 1 - e, (q + 1) / 3 - e) for q in range(3)]

V = lambda *a: np.array(a, float)
UP = V(0, 1, 0)


def unit(a):
    n = np.linalg.norm(a)
    return a / n if n > 1e-9 else V(0, 1, 0)


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


class Plant:
    def __init__(s, name, seed, bark, height, bark_len=1.6):
        s.name, s.rng = name, np.random.default_rng(seed)
        s.bark, s.H, s.bark_len = bark, height, bark_len
        s.tubes, s.cards, s.fronds, s.balls, s.cuts = [], [], [], [], []
        s.lobes = []
        s.centre = V(0, height * .65, 0)
        s.lift = .25; s.dark = .30; s.tree_flex = .10
        s.lod_step, s.lod_scale = 3, 1.6

    def U(s, a, b): return float(s.rng.uniform(a, b))
    def jitter(s, k): return s.rng.uniform(-k, k, 3)
    def ball_dir(s): return unit(s.rng.normal(size=3))

    # ---- skeleton
    def tube(s, pts, r0, r1, sides=8, power=.8, flare=0, minor=False, vlen=None):
        """Tapering tube through the points. minor = only drawn close up."""
        s.tubes.append(dict(p=[np.asarray(p, float) for p in pts], r0=r0, r1=r1, sides=sides, pw=power, flare=flare, minor=minor, vlen=vlen))

    def limb(s, a, b, r0, r1, bow=.15, n=7, rise=.3, **kw):
        """Curved branch from a to b that first rises, then levels out."""
        a, b = np.asarray(a, float), np.asarray(b, float)
        L = np.linalg.norm(b - a)
        mid = (a + b) / 2 + UP * L * rise + s.jitter(bow) * L * .6
        pts = [(1 - t) ** 2 * a + 2 * t * (1 - t) * mid + t * t * b + (s.jitter(.022) * L if 0 < t < 1 else 0) for t in np.linspace(0, 1, n)]
        s.tube(pts, r0, r1, **kw)
        return pts

    # ---- foliage
    def card(s, c, d, n, w, h, tile, cup=.22, shade=None, tint=None, flutter=1., nrm=None, keep=False, flex=None):
        """Leaf card: c = its middle, d = the way the twig grows, n = the way the card faces."""
        d = unit(d); side = unit(np.cross(d, n)); n = unit(np.cross(side, d))
        s.cards.append(dict(c=np.asarray(c, float), d=d, s=side, n=n, w=w, h=h, tile=tile, cup=cup, shade=shade,
                            tint=s.U(0, 1) if tint is None else tint, fl=flutter, nrm=nrm, keep=keep, ph=s.U(0, 1), flex=flex))

    def depth(s, p):
        """0 on the outside of the crown .. 1 deep inside."""
        best = 0
        for c, r in s.lobes: best = max(best, 1 - np.linalg.norm((p - c) / r))
        return best

    def soft_normal(s, p, face):
        """Away from the nearest clump of leaves and from the middle of the crown."""
        if s.lobes:
            c, r = min(s.lobes, key=lambda l: np.linalg.norm((p - l[0]) / l[1]))
            a = unit((p - c) / r)
        else: a = unit(p - s.centre)
        n = unit(a * .75 + unit(p - s.centre) * .55 + UP * s.lift)
        f = face if np.dot(face, n) > 0 else -face
        return unit(n + f * .55)

    def shade(s, p):
        """Light that still gets here: dark inside the crown and low down."""
        q = s.depth(p)
        lo = min(c[1] - r[1] for c, r in s.lobes) if s.lobes else 0
        hi = max(c[1] + r[1] for c, r in s.lobes) if s.lobes else s.H
        k = 1 - (1 - s.dark) * smooth(.12, .75, q)
        return k * (.72 + .28 * smooth(lo, lo + (hi - lo) * .6, p[1]))

    # ---- meshes
    def mesh(s, lod):
        P, N, T, G, W, F = [], [], [], [], [], []

        def flex_at(p, extra=0):
            rad = math.hypot(p[0], p[2]); h = max(0, p[1]) / s.H
            return min(1, s.tree_flex * h * h * 2.2 + .30 * smooth(.25, 2.6, rad) * h + extra)

        def grid(rows):
            """rows[i][j] = (pos, nrm, uv, veg, sway)"""
            b = len(P); ni, nj = len(rows), len(rows[0])
            for r in rows:
                for v in r: P.append(v[0]); N.append(v[1]); T.append(v[2]); G.append(v[3]); W.append(v[4])
            for i in range(ni - 1):
                for j in range(nj - 1):
                    a = b + i * nj + j
                    F.append((a, a + 1, a + nj + 1)); F.append((a, a + nj + 1, a + nj))

        # bark
        for t in s.tubes:
            if lod and t['minor']: continue
            p = t['p']; sides = t['sides'] if not lod else max(3, t['sides'] // 2)
            if lod and len(p) > 4:
                p = [p[i] for i in sorted({0, 1, *range(0, len(p), 2), len(p) - 1})] if t['flare'] else [p[0], p[len(p) // 2], p[-1]]
            n = len(p); run = 0; rows = []; ref = None
            wrap = max(1, round(2 * math.pi * t['r0'] / 1.1)) if t['flare'] else 1
            vlen = t['vlen'] or (s.bark_len if t['flare'] else max(.45, s.bark_len * t['r0'] * 4.5))
            full = sum(np.linalg.norm(p[i] - p[i - 1]) for i in range(1, n))
            v0 = 0 if t['flare'] else (t['r0'] * 37) % 1
            for i in range(n):
                d = unit(p[min(i + 1, n - 1)] - p[max(i - 1, 0)])
                if ref is None: ref = unit(np.cross(d, V(0, 0, 1) if abs(d[2]) < .9 else V(1, 0, 0)))
                ref = unit(ref - d * np.dot(ref, d)); bi = np.cross(d, ref)
                if i: run += np.linalg.norm(p[i] - p[i - 1])
                r = t['r1'] + (t['r0'] - t['r1']) * (1 - min(1, run / full)) ** t['pw']; row = []
                for j in range(sides + 1):
                    a = 2 * math.pi * j / sides; o = ref * math.cos(a) + bi * math.sin(a); rr = r
                    if t['flare']:  # roots spread out at the ground
                        rr *= 1 + t['flare'] * math.exp(-max(0, p[i][1] + .05) / .22) * (.62 + .38 * math.sin(a * 5 + 1.3)) + .05 * math.sin(a * 3 + p[i][1] * 1.7)
                    q = p[i] + o * rr
                    k = .55 + .45 * smooth(-.1, .7, p[i][1]) if t['flare'] else 1
                    if s.lobes: k *= .55 + .45 * s.shade(q)
                    row.append((q, o, (j / sides * wrap, v0 + run / vlen), (s.bark, k, .5, 0), (flex_at(p[i]), .5)))
                rows.append(row)
            grid(rows)

        # leaf cards
        cards = s.cards
        if lod:
            keep = [c for c in cards if c['keep']]; rest = [c for c in cards if not c['keep']]
            cards = keep + rest[::s.lod_step]
        for c in cards:
            k = s.lod_scale if lod and not c['keep'] else 1
            w, h = c['w'] * k, c['h'] * k; res = 2 if not lod else 1
            la, u0, v0, u1, v1 = c['tile']; rows = []
            for i in range(res + 1):
                t = i / res; row = []
                for j in range(res + 1):
                    x = j / res - .5
                    q = c['c'] + c['d'] * (h * (t - .5)) + c['s'] * (w * x) - c['n'] * (c['cup'] * (4 * x * x * w * .5 + (t - .35) ** 2 * h * 1.3))
                    nn = s.soft_normal(q, c['n']) if c['nrm'] is None else unit(c['nrm'] + c['s'] * x * .9 + c['d'] * (t - .5) * .4)
                    sh = s.shade(q) if c['shade'] is None else c['shade']
                    fx = flex_at(q, .05 * t) if c['flex'] is None else min(1, c['flex'] * (.15 + .85 * t) + flex_at(c['c'] - c['d'] * h * .5))
                    row.append((q, nn, (u0 + (u1 - u0) * (x + .5), v0 + (v1 - v0) * t), (la, sh, c['tint'], c['fl'] * (.25 + .75 * t)), (fx, c['ph'])))
                rows.append(row)
            grid(rows)

        # palm fronds: long arching strips folded along the rib
        for f in s.fronds:
            n = 9 if not lod else 5
            la, u0, v0, u1, v1 = f['tile']; rows = []; path = []
            p = f['p'].copy(); L = f['len']; az = f['az']; sd0 = V(-math.sin(az), 0, math.cos(az))
            for i in range(33):
                th = f['e0'] - f['drop'] * (i / 32) ** 1.25
                path.append((p.copy(), th)); p = p + V(math.cos(az) * math.cos(th), math.sin(th), math.sin(az) * math.cos(th)) * L / 32
            for i in range(n):
                q = i / (n - 1); pt, th = path[round(q * 32)]
                d = V(math.cos(az) * math.cos(th), math.sin(th), math.sin(az) * math.cos(th))
                up = V(-math.cos(az) * math.sin(th), math.cos(th), -math.sin(az) * math.sin(th))
                tw = f['twist'] * q; sd = sd0 * math.cos(tw) + up * math.sin(tw); un = up * math.cos(tw) - sd0 * math.sin(tw)
                fold = f['fold'] * (1 - .3 * q); row = []
                for j in (-1, -.5, 0, .5, 1) if not lod else (-1, 0, 1):
                    qn = pt + sd * (j * f['w'] / 2 * math.cos(fold)) - un * (abs(j) ** 1.3 * f['w'] / 2 * math.sin(fold))
                    nn = unit(un * .9 + sd * j * .55 + UP * .25)
                    row.append((qn, nn, (u0 + (u1 - u0) * q, v0 + (v1 - v0) * (j + 1) / 2),
                                (la, f['shade'] * (.55 + .45 * smooth(0, .3, q)), f['tint'], .15 + .85 * abs(j)),
                                (min(1, flex_at(path[0][0]) + f['flex'] * q ** 1.6), f['ph'])))
                rows.append(row)
            grid(rows)

        # coconuts
        for (c, r, tint) in s.balls:
            la, u0, v0, u1, v1 = T_HUSK; m, k = (6, 8) if not lod else (3, 5); rows = []
            for i in range(m + 1):
                a = math.pi * i / m; row = []
                for j in range(k + 1):
                    b = 2 * math.pi * j / k; o = V(math.sin(a) * math.cos(b), -math.cos(a), math.sin(a) * math.sin(b))
                    row.append((c + o * r * V(1, 1.18, 1), o, (u0 + (u1 - u0) * j / k, v0 + (v1 - v0) * i / m), (la, .45 + .4 * smooth(-1, .4, -o[1]), tint, 0), (flex_at(c), .5)))
                rows.append(row)
            grid(rows)
        # sawn ends
        for (c, n, r) in s.cuts:
            la, u0, v0, u1, v1 = T_CUT; a1 = unit(np.cross(n, V(0, 0, 1))); a2 = np.cross(n, a1); rows = []
            for i, q in enumerate((.001, .5, .93, 1.0)):
                row = []
                for j in range(13):
                    a = 2 * math.pi * j / 12; d = a1 * math.cos(a) + a2 * math.sin(a); rr = r * (1 + .05 * math.sin(a * 3 + 1))
                    row.append((c + d * rr * q - n * (.02 * (q > .99)), unit(n + d * (.6 if q > .99 else 0)), ((u0 + u1) / 2 + math.cos(a) * q * (u1 - u0) * .5, (v0 + v1) / 2 + math.sin(a) * q * (v1 - v0) * .5), (la, .95, .5, 0), (0, .5)))
                rows.append(row)
            grid(rows)
        f32 = lambda a: np.array(a, np.float32)
        return dict(p=f32(P), n=f32(N), uv=f32(T), veg=f32(G), sway=f32(W), f=np.array(F, np.uint32))


# ------------------------------------------------------------------------------- species
def dress_lobe(s, c, r, count, size, tiles, hang=0., twigs=3, twig_r=.012, inner=.18):
    """Cover an ellipsoid clump with cards that mostly face outwards, plus a few inside it."""
    g = math.pi * (3 - math.sqrt(5)); off = s.U(0, 6)
    for i in range(count):
        y = 1 - 2 * (i + .5) / count; q = math.sqrt(1 - y * y); a = off + g * i
        o = unit(V(q * math.cos(a), y, q * math.sin(a)) + s.jitter(.22))
        if o[1] < -.55 and s.U(0, 1) < .6: continue               # thin underside: the branches show
        p = c + o * r * s.U(.74, 1.0)
        if s.depth(p) > .42: continue                             # buried in a neighbouring clump
        out = unit(o + s.jitter(.5)); d = s.ball_dir() * .7 + o * .55 + UP * (.25 - hang); sz = size * s.U(.8, 1.2)
        s.card(p, d, out, sz, sz, tiles[int(s.U(0, len(tiles)))], cup=s.U(.1, .32))
        if i < twigs * 3 and i % 3 == 0: s.limb(c, p, twig_r, .004, n=4, sides=3, minor=True, rise=.05)
    for i in range(int(count * inner)):
        o = s.ball_dir(); p = c + o * r * s.U(.3, .6); sz = size * s.U(.9, 1.2)
        s.card(p, s.ball_dir() + UP * .3, s.ball_dir(), sz, sz, tiles[0])


def broadleaf(name, seed, H, R, fork, tall=1.0, lean=.25, count=46, size=1.0):
    s = Plant(name, seed, BARK_BROAD, H); s.lod_step, s.lod_scale = 3, 1.62
    L = V(s.U(-lean, lean), 0, s.U(-lean, lean)); top = H - .75 * tall; r0 = .125 + .011 * H
    F = V(1, 0, 1)
    trunk = [V(0, -.35, 0), V(0, 0, 0), V(0, .16, 0), L * .10 + UP * fork * .25, L * .3 + s.jitter(.05) * F + UP * fork * .6, L * .5 + UP * fork,
             L * .8 + s.jitter(.12) * F + UP * (fork + (top - fork) * .4), L + s.jitter(.15) * F + UP * (fork + (top - fork) * .72), L * 1.1 + UP * top]
    s.tube(trunk, r0, .03, sides=10, power=.9, flare=.85)
    s.centre = V(L[0], fork + (H - fork) * .45, L[2])
    lobes = [(L * 1.1 + UP * (H - .95 * tall), V(1.0, .85 * tall, 1.0) * R * .5)]
    n = int(s.U(5, 6.9)); a0 = s.U(0, 6)
    for i in range(n):
        a = a0 + i / n * 2 * math.pi + s.U(-.25, .25); d = R * s.U(.56, .74)
        lobes.append((V(L[0] + math.cos(a) * d, fork + (H - fork) * s.U(.22, .42), L[2] + math.sin(a) * d), V(1, .72 * tall, 1) * R * s.U(.40, .52)))
    for i in range(3):
        a = a0 + .5 + i / 3 * 2 * math.pi + s.U(-.4, .4); d = R * s.U(.30, .46)
        lobes.append((V(L[0] + math.cos(a) * d, fork + (H - fork) * s.U(.55, .72), L[2] + math.sin(a) * d), V(1, .8 * tall, 1) * R * s.U(.42, .50)))
    s.lobes = lobes
    for i, (c, r) in enumerate(lobes[1:]):
        k = s.U(.82, 1.2) if i < n else s.U(1.15, 1.5); at = L * .6 * k + UP * min(top * .8, fork * k)
        pts = s.limb(at, c - UP * r[1] * .05, r0 * s.U(.36, .5), .012, sides=6, power=1.0, rise=.14 if i < n else .05)
        for k in range(5):        # side branches that reach into the leaves
            o = s.ball_dir(); o[1] = abs(o[1]) * .7 - .1
            s.limb(pts[2 + k % 4], c + o * r * s.U(.6, .85), r0 * .15, .006, n=5, sides=4, power=1.0, rise=.08, minor=k > 1)
    for c, r in lobes: dress_lobe(s, c, r, count, size, T_BROAD)
    return s


def willow(name, seed, H=6.6, R=2.7):
    s = Plant(name, seed, BARK_BROAD, H); s.lod_step, s.lod_scale = 2, 1.36; s.lift = .12; s.dark = .42
    fork = 1.9; L = V(.35, 0, .1)
    s.tube([V(0, -.35, 0), V(0, 0, 0), V(0, .16, 0), V(.05, .5, .03), V(.16, 1.2, .0), V(.2, fork, .06), V(.32, 3.2, .02), V(.45, 4.5, .12), V(.42, H - 1.1, .1)],
           .25, .04, sides=10, power=.8, flare=.9)
    s.centre = V(.35, H * .56, .1)
    s.lobes = [(V(.35, H - 1.9, .1), V(R * .78, 1.45, R * .78))]
    n = 11; tips = []
    for i in range(n):
        a = i / n * 2 * math.pi + s.U(-.2, .2); d = R * (s.U(.62, .86) if i % 2 else s.U(.36, .55))
        y = H - 1.25 - 1.3 * (d / R) ** 2 + s.U(-.1, .35)
        b = V(L[0] + math.cos(a) * d, y, L[2] + math.sin(a) * d)
        tips.append((a, s.limb(V(.2 + s.U(-.05, .1), fork + s.U(0, 1.6), .06), b, .10, .018, sides=6, rise=.32)))
    for a, pts in tips:           # hanging curtains all round the limbs
        for p in pts[2:]:
            for k in range(5):
                a2 = a + s.U(-1.1, 1.1); o = V(math.cos(a2), 0, math.sin(a2)); q = p + o * s.U(.05, .55) + UP * s.U(-.05, .25)
                ln = min(s.U(1.35, 2.25), q[1] - .75)
                if ln < .7: continue
                d = unit(-UP + o * s.U(.02, .22))
                s.card(q + d * ln / 2, d, unit(o + s.jitter(.55) * V(1, .2, 1)), s.U(.75, 1.05), ln, T_WILLOW, cup=.1, flutter=.5, flex=.55)
    for i in range(80):           # the rounded top
        a = s.U(0, 6.283); q = math.sqrt(s.U(0, 1)); c, sn = math.cos(a), math.sin(a)
        p = V(L[0] + c * q * R * .86, H - .55 - 1.55 * q * q + s.U(-.25, .1), L[2] + sn * q * R * .86)
        s.card(p, unit(V(c, .25 - q, sn) + s.jitter(.4)), unit(V(c * q, .8, sn * q)), .95, s.U(1.1, 1.5), T_WILLOW, cup=.35, flutter=.5, flex=.2)
    return s


def fir(name, seed, H, R, y0=.9, tiers=15, droop=.35):
    s = Plant(name, seed, BARK_PINE, H, bark_len=1.5); s.lod_step, s.lod_scale = 2, 1.36; s.tree_flex = .09
    bend = s.jitter(.10) * V(1, 0, 1); at = lambda y: bend * math.sin(y / H * 3) + UP * y
    s.tube([V(0, -.35, 0), V(0, 0, 0), V(0, .16, 0), *[at(y) for y in np.linspace(.45, H - .25, 8)]], .115 + .009 * H, .014, sides=9, power=1.0, flare=.55)
    s.centre = V(0, H * .35, 0)
    for k in range(tiers):
        f = (k / (tiers - 1)) ** .92; y = y0 + (H - y0 - .35) * f; r = R * (1 - f) ** .68 * s.U(.80, 1.12) + .30
        n = max(5, int(round(8 - 2.2 * f))); a0 = s.U(0, 6)
        for i in range(n):
            a = a0 + i / n * 2 * math.pi + s.U(-.28, .28); ln = r * s.U(.78, 1.12)
            o = V(math.cos(a), 0, math.sin(a)); side = V(-o[2], 0, o[0])
            pitch = -droop * (1 - f * 1.5) + s.U(-.12, .12) + .5 * smooth(.75, 1, f)
            d = unit(o + UP * pitch); p = at(y + s.U(-.12, .12)); tip = p + d * ln + UP * ln * .06
            if f < .8: s.tube([p, p + d * ln * .5, tip - d * ln * .12], .022 * (1 - f) + .008, .004, sides=4, minor=True)
            sh = lambda t: (.42 + .58 * t) * (.78 + .22 * f)
            # the bough itself, then sprays that hang to both sides so it has body from below and beside
            s.card(p + d * ln * .62, d, unit(UP + side * s.U(-.55, .55)), min(1.15, max(.5, ln * .78)), ln * .86, T_FIR[i % 2], cup=.30, shade=sh(.75),
                   nrm=unit(o * .75 + UP * .7), flutter=.35)
            for sd in (-1, 1):
                d2 = unit(o * .8 + side * sd * .62 + UP * (pitch - .25)); l2 = min(1.1, max(.42, ln * .62))
                s.card(p + d * ln * s.U(.34, .5) + d2 * l2 * .42 - UP * .03, d2, unit(UP * .75 + side * sd * .9 + o * .2), l2 * .8, l2, T_FIR[(i + 1) % 2],
                       cup=.25, shade=sh(.5), nrm=unit(o * .7 + UP * .45 + side * sd * .35), flutter=.35)
    for i in range(5):            # the leader
        a = i * 1.3; o = V(math.cos(a), 0, math.sin(a))
        s.card(at(H - .16) + o * .03, unit(UP + o * .12), o, .42, .78, T_FIR[1], cup=.1, shade=1, nrm=unit(o + UP * .5), flutter=.3, keep=i < 3)
    return s


def blossom(name, seed, H=4.6, R=2.15):
    s = Plant(name, seed, BARK_CHERRY, H, bark_len=1.1); s.lod_step, s.lod_scale = 3, 1.6; s.dark = .5
    fork = 1.25; L = V(s.U(-.2, .2), 0, s.U(-.2, .2)); r0 = .17
    s.tube([V(0, -.35, 0), V(0, 0, 0), V(0, .16, 0), V(.03, .42, .02), L * .5 + UP * .85, L + UP * fork], r0, r0 * .72, sides=9, flare=.6)
    s.centre = L + UP * H * .5; lobes = []; n = 6; a0 = s.U(0, 6)
    for i in range(n):
        a = a0 + i / n * 2 * math.pi + s.U(-.25, .25); d = R * s.U(.55, .74)
        lobes.append((L + V(math.cos(a) * d, H * s.U(.56, .68), math.sin(a) * d), V(1, .60, 1) * R * s.U(.36, .46)))
    for i in range(4):
        a = a0 + .4 + i / 3 * 2 * math.pi; d = R * s.U(.1, .4) if i < 3 else 0
        lobes.append((L + V(math.cos(a) * d, H * s.U(.76, .85), math.sin(a) * d), V(1, .62, 1) * R * s.U(.38, .46)))
    s.lobes = lobes
    for c, r in lobes: s.limb(L + UP * fork * s.U(.82, 1.0), c, r0 * s.U(.36, .5), .012, sides=6, rise=.12, bow=.22)
    for c, r in lobes: dress_lobe(s, c, r, 34, .78, T_BLOSSOM + T_BLOSSOM[:1], twigs=5, twig_r=.010)
    return s


def palm(name, seed, H, lean, n=25, flen=3.2):
    s = Plant(name, seed, BARK_PALM, H, bark_len=1.6); s.lod_step, s.lod_scale = 1, 1; s.tree_flex = .16
    P = lambda t: V(lean * t ** 1.7, H * t, .10 * math.sin(t * 4 + seed) * t)
    s.tube([V(0, -.4, 0), V(0, 0, 0), *[P(t) for t in (.03, .08, .18, .3, .42, .54, .66, .78, .9, 1)]], .165, .092, sides=10, power=.7, flare=.65)
    top = P(1); s.centre = top - UP * .8
    s.tube([top - UP * .12, top + UP * .12, top + UP * .42], .12, .035, sides=7)
    for i in range(n):            # young upright fronds in the middle, old ones hang
        f = i / (n - 1); az = i * 2.39996 + s.U(-.15, .15); dry = i >= n - 2
        s.fronds.append(dict(
            p=top + UP * (.28 - .30 * f) + V(math.cos(az), 0, math.sin(az)) * .06, az=az,
            e0=1.36 - 1.5 * f ** .8 + s.U(-.12, .12) if not dry else -.75, drop=s.U(1.25, 1.85) if not dry else .75,
            len=flen * s.U(.88, 1.06) * (.72 + .28 * smooth(0, .25, f)) * (1 if not dry else .8), w=flen * .335,
            fold=s.U(.35, .6) if not dry else 1.0, twist=s.U(-.6, .6), tile=T_FROND[i % 2] if not dry else T_FROND[2],
            shade=.92 - .22 * f, tint=s.U(0, 1), flex=.42, ph=s.U(0, 1)))
    for i in range(6):
        a = i * 1.05 + s.U(-.2, .2)
        s.balls.append((top + V(math.cos(a) * .17, -.10 - .07 * (i % 2), math.sin(a) * .17), s.U(.095, .118), s.U(0, 1)))
    return s


def bush(name, seed, tiles, R=.95, H=1.15, size=.62, count=34):
    s = Plant(name, seed, BARK_CHERRY, H * 2.2, bark_len=.8); s.lod_step, s.lod_scale = 3, 1.6
    s.lift = .4; s.dark = .34; s.tree_flex = .05; s.centre = UP * .1
    a0 = s.U(0, 6)                # uneven clumps of very different size and height, so it is no ball
    for i in range(7):
        a = a0 + i / 6 * 2 * math.pi + s.U(-.4, .4); d = R * s.U(.40, .86) if i < 6 else R * s.U(0, .25); h = H * (s.U(.26, .62) if i < 6 else .70)
        s.lobes.append((V(math.cos(a) * d, h, math.sin(a) * d), V(s.U(.85, 1.2), s.U(.7, 1.05), s.U(.85, 1.2)) * R * s.U(.30, .54)))
    for c, r in s.lobes:
        s.limb(V(c[0] * .12, -.12, c[2] * .12), c, .022, .007, sides=4, rise=.1)
        for k in range(3): s.limb(V(c[0] * .15, -.1, c[2] * .15), c + s.ball_dir() * r * .7, .012, .004, sides=3, rise=.1, minor=True)
        dress_lobe(s, c, r, int(count * .72), size, tiles, twigs=0)
    for i in range(14):           # shoots that stick out of the outline
        c, r = s.lobes[i % 7]; o = unit(s.ball_dir() * V(1, .5, 1) + UP * .8); p = c + o * r * s.U(1.0, 1.25); side = s.ball_dir()
        s.limb(c, p + o * .12, .009, .003, n=4, sides=3, rise=.05, minor=True)
        s.card(p, o + s.jitter(.25), side, size * s.U(.55, .8), size * s.U(.7, 1.0), tiles[i % len(tiles)], cup=.15)
    s.cards = [c for c in s.cards if c['c'][1] > .16]
    return s


def stump():
    """What the hatchet leaves behind: a low flared butt with a slanting cut."""
    s = Plant('stump', 2, BARK_BROAD, 8, bark_len=1.1); s.tree_flex = 0
    s.tube([V(0, -.35, 0), V(0, -.05, 0), V(0, .06, 0), V(0, .14, 0), V(.004, .24, 0), V(.008, .345, .004)], .262, .248, sides=14, flare=.75)
    s.cuts.append((V(.008, .350, .004), unit(V(.10, 1, .05)), .250))
    return s


def species():
    return [
        broadleaf('broadleaf_a', 3, 6.9, 2.7, 1.95),
        broadleaf('broadleaf_b', 8, 7.8, 2.5, 2.25, tall=1.2, count=46),
        broadleaf('broadleaf_c', 21, 6.4, 2.9, 1.75, tall=.95, lean=.5),
        willow('willow', 5),
        fir('pine_a', 2, 8.6, 2.05, tiers=21),
        fir('pine_b', 9, 9.6, 1.95, tiers=24, droop=.45),
        fir('pine_c', 14, 7.7, 2.15, tiers=19, droop=.32),
        blossom('blossom_a', 4),
        blossom('blossom_b', 12, 4.3, 2.25),
        palm('palm_a', 1, 5.6, 1.15),
        palm('palm_b', 6, 6.5, .75, n=27, flen=3.3),
        palm('palm_c', 11, 4.9, 1.55, n=23),
        bush('bush_a', 3, [T_BUSH_A], size=.54, count=44),
        bush('bush_b', 7, [T_BUSH_B], size=.52, count=44),
        bush('bush_c', 5, [T_BUSH_FLOWER, T_BUSH_A, T_BUSH_FLOWER], size=.55, count=42),
    ]


# ------------------------------------------------------------------------------- .glb writer
def write_glb(path, nodes):
    """nodes: [(name, mesh dict, extras)]; plain glTF, compressed later."""
    blob = bytearray(); views, acc, meshes, gn = [], [], [], []

    def add(a, typ, comp, target, norm=False, mm=False):
        while len(blob) % 4: blob.append(0)
        b = a.tobytes(); views.append(dict(buffer=0, byteOffset=len(blob), byteLength=len(b), target=target)); blob.extend(b)
        d = dict(bufferView=len(views) - 1, componentType=comp, count=len(a) if a.ndim > 1 else a.size, type=typ)
        if norm: d['normalized'] = True
        if mm: d['min'], d['max'] = a.min(0).tolist(), a.max(0).tolist()
        acc.append(d); return len(acc) - 1

    u8 = lambda a: np.clip(np.round(a * 255), 0, 255).astype(np.uint8)
    for name, m, extra in nodes:
        veg = m['veg'].copy(); veg[:, 0] = np.round(veg[:, 0]) * 16 / 255
        sway = np.concatenate([m['sway'], np.zeros_like(m['sway'])], 1)
        uv = m['uv'].copy(); uv[:, 1] = 1 - uv[:, 1]      # glTF counts v from the top
        at = dict(POSITION=add(m['p'], 'VEC3', 5126, 34962, mm=True), NORMAL=add(m['n'], 'VEC3', 5126, 34962),
                  TEXCOORD_0=add(uv.astype(np.float32), 'VEC2', 5126, 34962),
                  _VEG=add(u8(veg), 'VEC4', 5121, 34962, True), _SWAY=add(u8(sway), 'VEC4', 5121, 34962, True))
        meshes.append(dict(name=name, primitives=[dict(attributes=at, indices=add(m['f'].ravel(), 'SCALAR', 5125, 34963))]))
        gn.append(dict(name=name, mesh=len(meshes) - 1, extras=extra))
    js = json.dumps(dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=list(range(len(gn))))], nodes=gn, meshes=meshes,
                         accessors=acc, bufferViews=views, buffers=[dict(byteLength=len(blob) + (-len(blob) % 4))])).encode()
    js += b' ' * (-len(js) % 4); blob.extend(b'\0' * (-len(blob) % 4))
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(blob)))
        f.write(struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + blob)


# ------------------------------------------------------------------------------- far pictures
VIEWS, TILE = 8, 256


def far_pictures(rows):
    """One row of VIEWS pictures per plant: colour (with the crown shade) and normal + opacity."""
    import bpy
    sys.argv = sys.argv[:1] + ['--', 'none']
    g = {'__file__': os.path.join(HERE, 'foliage_cards.py'), '__name__': 'cards'}
    src = open(g['__file__']).read().replace("for n in WANT: globals()['build_' + n]()", '')
    exec(compile(src, 'foliage_cards.py', 'exec'), g)
    sc, _ = g['reset'](); sc.cycles.samples = 48
    mats = []
    for i in range(8):
        m = bpy.data.materials.new(f'layer{i}'); m.use_nodes = True; nt = m.node_tree; N, L = nt.nodes, nt.links; N.clear()
        out = N.new('ShaderNodeOutputMaterial'); em = N.new('ShaderNodeEmission')
        tr = N.new('ShaderNodeBsdfTransparent'); mx = N.new('ShaderNodeMixShader')

        def img(p, cs):
            t = N.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(os.path.join(OUT, p), check_existing=True)
            t.image.colorspace_settings.name = cs; return t

        col = img(f'layer{i}_col.png', 'sRGB'); at = N.new('ShaderNodeVertexColor'); at.layer_name = 'Shade'
        mu = N.new('ShaderNodeVectorMath'); mu.operation = 'MULTIPLY'
        L.new(col.outputs['Color'], mu.inputs[0]); L.new(at.outputs['Color'], mu.inputs[1])
        nr = N.new('ShaderNodeVertexColor'); nr.layer_name = 'Nrm'
        if i < 4:
            a = img(f'layer{i}_nrm.png', 'Non-Color'); sp = N.new('ShaderNodeSeparateColor'); L.new(a.outputs['Color'], sp.inputs[0])
            gt = N.new('ShaderNodeMath'); gt.operation = 'GREATER_THAN'; gt.inputs[1].default_value = .4
            L.new(sp.outputs[2], gt.inputs[0]); L.new(gt.outputs[0], mx.inputs[0])
        else: mx.inputs[0].default_value = 1
        L.new(tr.outputs[0], mx.inputs[1]); L.new(em.outputs[0], mx.inputs[2]); L.new(mx.outputs[0], out.inputs[0])
        mats.append(m); g['MATS'].append((m, em, mu.outputs[0], nr.outputs['Color']))
    H = len(rows) * TILE
    C = np.zeros((H, VIEWS * TILE, 3), np.float32); Nn = np.full_like(C, .5); A = np.zeros((H, VIEWS * TILE), np.float32)
    for r, (m, size, y0) in enumerate(rows):
        g['clear'](sc); la = np.round(m['veg'][:, 0]).astype(int); li = m['f'].ravel()
        for k in range(VIEWS):                           # picture k is taken from direction (sin a, 0, cos a)
            a = 2 * math.pi * k / VIEWS; ca, sa = math.cos(a), math.sin(a)
            R = np.array([[ca, 0, -sa], [0, 1, 0], [sa, 0, ca]]); p = m['p'] @ R.T; q = m['n'] @ R.T
            p = p / size; p[:, 1] -= y0 / size; p[:, 0] += k + .5 - VIEWS / 2
            me = bpy.data.meshes.new('t'); me.from_pydata(p.tolist(), [], m['f'].tolist())
            me.uv_layers.new(name='UV').data.foreach_set('uv', m['uv'][li].ravel())
            for name, v in (('Shade', np.repeat(m['veg'][li, 1:2], 3, 1)), ('Nrm', q[li] * .5 + .5)):
                full = np.ones((len(li), 4), np.float32); full[:, :3] = v
                me.color_attributes.new(name, 'FLOAT_COLOR', 'CORNER').data.foreach_set('color', full.ravel())
            for mt in mats: me.materials.append(mt)
            me.polygons.foreach_set('material_index', la[m['f'][:, 0]].astype(np.int32))
            sc.collection.objects.link(bpy.data.objects.new('t', me))
        c, nm, al = g['render'](sc, VIEWS * TILE, TILE, VIEWS, f'far{r}')
        y = H - (r + 1) * TILE                           # row 0 at the top of the file
        C[y:y + TILE] = c; Nn[y:y + TILE] = nm; A[y:y + TILE] = al
    S = 1
    while S < max(H, VIEWS * TILE): S *= 2               # a power of two, so colour can spread outwards

    def bleed(X):
        Y = np.zeros((S, S, 3), np.float32); B = np.zeros((S, S), np.float32)
        Y[:H, :X.shape[1]] = X; B[:H, :X.shape[1]] = A
        return g['bleed'](Y, B)[:H, :X.shape[1]]

    g['save_px'](os.path.join(OUT, 'far_col.png'), g['srgb'](np.clip(bleed(C), 0, 1)))
    Nn = bleed(Nn); Nn[..., 2] = A
    g['save_px'](os.path.join(OUT, 'far_nrm.png'), Nn)


if __name__ == '__main__':
    nodes, rows = [], []
    for r, s in enumerate(species()):
        a, b = s.mesh(0), s.mesh(1)
        hi = a['p'].max(0); rad = float(np.hypot(a['p'][:, 0], a['p'][:, 2]).max())
        y0 = -.05; size = float(max(hi[1] - y0, 2 * rad) * 1.03)
        ex = dict(row=r, size=round(size, 4), y0=y0, height=round(float(hi[1]), 3), radius=round(rad, 3))
        nodes += [(s.name + '_0', a, ex), (s.name + '_1', b, ex)]; rows.append((a, size, y0))
        print(f"{s.name:12s} h {hi[1]:.1f} r {rad:.1f}  near {len(a['f'])} tris {len(a['p'])} verts ({len(s.cards)} cards)  mid {len(b['f'])} tris")
    st = stump(); nodes.append(('stump_0', st.mesh(0), {})); nodes.append(('stump_1', st.mesh(1), {}))
    write_glb(os.path.join(OUT, 'trees.glb'), nodes)
    if 'models' not in args: far_pictures(rows)
