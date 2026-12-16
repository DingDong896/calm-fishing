"""Renders the leaf cluster cards used by the island's trees and bushes.

  blender --background --python tools/blender/foliage_cards.py -- [layer ...]

Single scanned leaves (CC0, Poly Haven) are arranged on modelled twigs, then photographed straight
from above: once for colour, once for surface direction. Each layer is a 1024 px square:

  leaf0  broadleaf cluster A | broadleaf cluster B | open twig tip | hanging willow strands
  leaf1  fir bough A | fir bough B | bush cluster (toothed leaves) | bush cluster (small leaves)
  leaf2  blossom A | blossom B | flowering bush | coconut husk, with a cut trunk end in its upper right quarter
  leaf3  three long palm fronds (green, green, dry), stem on the left

Output: assets_src/trees/out/<layer>_col.png (sRGB, colour bled outwards past the leaf edges) and
<layer>_nrm.png (red/green = normal x/y, blue = opacity).
Quadrants are numbered from the bottom left: 0 = (0, 0), 1 = (0.5, 0), 2 = (0, 0.5), 3 = (0.5, 0.5).
"""
import bpy, sys, os, math
import numpy as np
from mathutils import Vector, Matrix, Euler

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = os.path.join(ROOT, 'assets_src', 'trees')
OUT = os.path.join(SRC, 'out')
os.makedirs(OUT, exist_ok=True)
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
WANT = args or ['leaf0', 'leaf1', 'leaf2', 'leaf3']
rng = np.random.default_rng(11)
U = lambda a, b: float(rng.uniform(a, b))


# ---------------------------------------------------------------- images
def load_px(path, noncolor=True):
    im = bpy.data.images.load(path, check_existing=False)   # a private copy: materials use the same file as sRGB
    if noncolor: im.colorspace_settings.name = 'Non-Color'
    w, h = im.size
    a = np.empty(w * h * 4, np.float32); im.pixels.foreach_get(a)
    if not im.users: bpy.data.images.remove(im)
    return a.reshape(h, w, 4)


def save_px(path, arr):
    h, w = arr.shape[:2]
    im = bpy.data.images.new('tmp', w, h, alpha=False, float_buffer=False)
    im.colorspace_settings.name = 'Non-Color'
    full = np.ones((h, w, 4), np.float32); full[..., :arr.shape[2]] = np.clip(arr, 0, 1)
    im.pixels.foreach_set(full.ravel()); im.filepath_raw = path; im.file_format = 'PNG'; im.save()
    bpy.data.images.remove(im)


def components(alpha_path, min_frac=0.0015, max_frac=0.12):
    """Bounding boxes (u0, v0, u1, v1) of the separate leaves in a cut-out sheet."""
    a = load_px(alpha_path)[..., 0]
    n = 256; k = a.shape[0] // n
    m = a[:n * k, :n * k].reshape(n, k, n, k).mean((1, 3)) > 0.35
    seen = np.zeros_like(m); out = []
    for y in range(n):
        for x in range(n):
            if not m[y, x] or seen[y, x]: continue
            st = [(y, x)]; seen[y, x] = True; pts = []
            while st:
                cy, cx = st.pop(); pts.append((cy, cx))
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    yy, xx = cy + dy, cx + dx
                    if 0 <= yy < n and 0 <= xx < n and m[yy, xx] and not seen[yy, xx]:
                        seen[yy, xx] = True; st.append((yy, xx))
            if not (min_frac * n * n < len(pts) < max_frac * n * n): continue
            p = np.array(pts)
            y0, x0 = p.min(0); y1, x1 = p.max(0) + 1
            if x0 <= 1 or y0 <= 1 or x1 >= n - 1 or y1 >= n - 1: continue
            out.append(((x0 - .5) / n, (y0 - .5) / n, (x1 + .5) / n, (y1 + .5) / n, len(pts)))
    out.sort(key=lambda b: -b[4])
    return [b[:4] for b in out]


def green(boxes, path, ratio=1.0):
    """Only the leaves whose green is at least `ratio` times their red (drops dead leaves and flower heads)."""
    px = load_px(path); n = px.shape[0]; out = []
    for b in boxes:
        x, y = int((b[0] + b[2]) * n / 2), int((b[1] + b[3]) * n / 2); k = n // 60
        c = px[y - k:y + k, x - k:x + k, :3].mean((0, 1))
        if c[1] >= c[0] * ratio and c[2] < c[1]: out.append(b)
    return out or boxes


# ---------------------------------------------------------------- scene and materials
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    try:
        pr = bpy.context.preferences.addons['cycles'].preferences
        pr.compute_device_type = 'CUDA'; pr.get_devices()
        for d in pr.devices: d.use = d.type == 'CUDA'
        sc.cycles.device = 'GPU'
    except Exception as e: print('CPU render', e)
    sc.cycles.samples = 64; sc.cycles.use_denoising = False
    sc.cycles.transparent_max_bounces = 64; sc.cycles.max_bounces = 64
    sc.render.film_transparent = True
    sc.render.image_settings.file_format = 'OPEN_EXR'
    sc.render.image_settings.color_depth = '32'
    sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Raw' if 'Raw' in [v.identifier for v in sc.view_settings.bl_rna.properties['view_transform'].enum_items] else 'Standard'
    w = bpy.data.worlds.new('w'); sc.world = w
    cam = bpy.data.cameras.new('c'); cam.type = 'ORTHO'
    co = bpy.data.objects.new('c', cam); sc.collection.objects.link(co); sc.camera = co
    co.location = (0, 0, 10); cam.clip_end = 50
    return sc, co


MATS = []
def material(name, col=None, alpha=None, nrm=None, rgb=None, gain=1.0, sat=1.0, hue=0.5, vcol=False, ao=0.55):
    """Emission material that can be switched between colour and normal output (see render())."""
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; N, L = nt.nodes, nt.links; N.clear()
    out = N.new('ShaderNodeOutputMaterial'); em = N.new('ShaderNodeEmission')
    tr = N.new('ShaderNodeBsdfTransparent'); mx = N.new('ShaderNodeMixShader')
    def img(p, data):
        t = N.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(p, check_existing=True)
        t.image.colorspace_settings.name = 'Non-Color' if data else 'sRGB'; return t
    if col:
        c = img(col, False); hs = N.new('ShaderNodeHueSaturation')
        hs.inputs['Saturation'].default_value = sat; hs.inputs['Value'].default_value = gain; hs.inputs['Hue'].default_value = hue
        L.new(c.outputs['Color'], hs.inputs['Color']); cs = hs.outputs['Color']
    else:
        r = N.new('ShaderNodeRGB'); r.outputs[0].default_value = (*rgb, 1); cs = r.outputs[0]
    if vcol:
        v = N.new('ShaderNodeVertexColor'); v.layer_name = 'Col'
        mu = N.new('ShaderNodeVectorMath'); mu.operation = 'MULTIPLY'
        L.new(cs, mu.inputs[0]); L.new(v.outputs['Color'], mu.inputs[1]); cs = mu.outputs[0]
    # soft contact shading between the leaves of one cluster
    aon = N.new('ShaderNodeAmbientOcclusion'); aon.samples = 8; aon.inputs['Distance'].default_value = 0.07
    mr = N.new('ShaderNodeMapRange'); mr.inputs['To Min'].default_value = 1 - ao; L.new(aon.outputs['AO'], mr.inputs['Value'])
    mu2 = N.new('ShaderNodeVectorMath'); mu2.operation = 'SCALE'; L.new(cs, mu2.inputs[0]); L.new(mr.outputs[0], mu2.inputs['Scale'])
    if nrm:
        ni = img(nrm, True); nm = N.new('ShaderNodeNormalMap'); nm.inputs['Strength'].default_value = 0.8
        L.new(ni.outputs['Color'], nm.inputs['Color']); ns = nm.outputs['Normal']
    else:
        g = N.new('ShaderNodeNewGeometry'); ns = g.outputs['Normal']
    half = N.new('ShaderNodeVectorMath'); half.operation = 'MULTIPLY_ADD'; half.inputs[1].default_value = (.5, .5, .5); half.inputs[2].default_value = (.5, .5, .5)
    L.new(ns, half.inputs[0])
    if alpha:
        a = img(alpha, True); L.new(a.outputs['Color'], mx.inputs[0])
    else: mx.inputs[0].default_value = 1
    L.new(tr.outputs[0], mx.inputs[1]); L.new(em.outputs[0], mx.inputs[2]); L.new(mx.outputs[0], out.inputs[0])
    MATS.append((m, em, mu2.outputs[0], half.outputs[0]))
    return m


def render(sc, w, h, span_x, name):
    """Orthographic photo of z from above, span_x metres wide. Returns (colour, normal, alpha)."""
    sc.render.resolution_x, sc.render.resolution_y = w, h; sc.render.resolution_percentage = 100
    cam = sc.camera; cam.data.sensor_fit = 'HORIZONTAL'; cam.data.ortho_scale = span_x
    cam.location = (0, span_x * h / w / 2, 10)
    res = []
    for which in (2, 3):
        for rec in MATS: rec[0].node_tree.links.new(rec[which], rec[1].inputs['Color'])
        sc.render.filepath = os.path.join(OUT, f'_{name}_{which}.exr')
        bpy.ops.render.render(write_still=True)
        res.append(load_px(sc.render.filepath).copy())
        os.remove(sc.render.filepath)
    c, n = res
    a = c[..., 3:4]
    return c[..., :3] / np.maximum(a, 1e-4), n[..., :3] / np.maximum(n[..., 3:4], 1e-4), a[..., 0]


class Geo:
    """Collects quads with uvs and colours into one object."""
    def __init__(s): s.v, s.f, s.uv, s.c = [], [], [], []

    def grid(s, P, box, col=(1, 1, 1)):
        """P[i][j]: points, i along the leaf (v), j across (u); box = uv rectangle."""
        u0, v0, u1, v1 = box; b = len(s.v); ni, nj = len(P), len(P[0])
        for i in range(ni):
            for j in range(nj): s.v.append(tuple(P[i][j]))
        for i in range(ni - 1):
            for j in range(nj - 1):
                s.f.append((b + i * nj + j, b + i * nj + j + 1, b + (i + 1) * nj + j + 1, b + (i + 1) * nj + j))
                for (a, c) in ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j)):
                    s.uv.append((u0 + (u1 - u0) * c / (nj - 1), v0 + (v1 - v0) * a / (ni - 1))); s.c.append((*col, 1))

    def make(s, mat):
        me = bpy.data.meshes.new('g'); me.from_pydata(s.v, [], s.f)
        uv = me.uv_layers.new(name='UV'); uv.data.foreach_set('uv', np.array(s.uv, np.float32).ravel())
        ca = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER'); ca.data.foreach_set('color', np.array(s.c, np.float32).ravel())
        me.materials.append(mat); me.polygons.foreach_set('use_smooth', [True] * len(s.f))
        o = bpy.data.objects.new('g', me); bpy.context.scene.collection.objects.link(o); return o


def leaf(g, base, d, up, length, box, aspect=None, curl=0.25, fold=0.2, col=(1, 1, 1), seg=4):
    """One leaf: d = growth direction, up = the way its face looks; folded along the midrib and curled down."""
    d = d.normalized(); side = d.cross(up).normalized(); up = side.cross(d).normalized()
    w = length * ((box[2] - box[0]) / (box[3] - box[1]) if aspect is None else aspect)
    P = []
    for i in range(seg + 1):
        t = i / seg; ang = curl * t
        c = base + d * (length * t * math.cos(ang * .6)) - up * (length * t * math.sin(ang))
        P.append([c + side * (w * (j / 2 - .5)) + up * (abs(j - 1) * w * fold) for j in range(3)])
    g.grid(P, box, col)


def stem(g, pts, r0, r1, box=(0, 0, 1, 1), col=(1, 1, 1)):
    n = len(pts); rings = []
    for i, p in enumerate(pts):
        d = (pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]).normalized()
        s = d.cross(Vector((0, 0, 1))); s = s.normalized() if s.length > 1e-4 else Vector((1, 0, 0)); t = s.cross(d)
        r = r0 + (r1 - r0) * i / (n - 1)
        rings.append([p + (s * math.cos(a) + t * math.sin(a)) * r for a in np.linspace(0, 2 * math.pi, 7)])
    g.grid(rings, box, col)


def curve(p, d, length, n, bend=0.25, pull=Vector((0, 0.25, 0))):
    pts = [p.copy()]; d = d.normalized()
    for i in range(n):
        d = (d + Vector((U(-bend, bend), U(-bend, bend), U(-bend, bend) * .6)) / n * 2 + pull / n).normalized()
        p = p + d * (length / n); pts.append(p.copy())
    return pts


# ---------------------------------------------------------------- clusters
def tint(lo=.75, hi=1.2, warm=.1):
    k = U(lo, hi); w = U(-warm, warm); return (k * (1 + w), k, k * (1 - abs(w)))


def leafy_twig(gl, gs, boxes, span=.8, leaf_len=(.085, .13), shoots=7, spread=1.0, fill=1.0, weights=None, droop=0.2):
    """A spray of leaves, stem at the bottom middle, about `span` wide and high."""
    main = curve(Vector((0, 0, -.05)), Vector((U(-.1, .1), 1, .05)), span * .8, 8)
    stem(gs, main, .0065, .002)
    lines = [(main, 2)]
    for k in range(shoots):
        i = 1 + int(k * 6 / shoots); s = 1 if k % 2 else -1
        a = U(.6, 1.15) * spread
        d = Vector((s * math.sin(a), math.cos(a), U(-.35, .45)))
        sh = curve(main[i], d, span * U(.36, .52) * (1.1 - i * .06), 6); stem(gs, sh, .004, .0012); lines.append((sh, 0))
        if U(0, 1) < .6:
            j = int(U(2, 4)); d2 = Vector((s * U(-.2, .9), U(.5, 1), U(-.5, .5)))
            s2 = curve(sh[j], d2, span * U(.14, .26), 4); stem(gs, s2, .003, .001); lines.append((s2, 0))
    for ln, start in lines:
        n = len(ln)
        for i in range(start, n):
            d = (ln[i] - ln[i - 1]).normalized() if i else Vector((0, 1, 0))
            cnt = 3 if i == n - 1 else (2 if U(0, 1) < fill else 1)
            for q in range(cnt):
                sd = (1 if (i + q) % 2 else -1) if i < n - 1 else (q - 1)
                side = Vector((d.y, -d.x, 0)) * sd
                ld = (d * U(.35, .8) + side * U(.6, 1.1) + Vector((0, 0, U(-.35, .45))))
                up = Vector((U(-.55, .55), U(-.55, .55) - droop, 1))
                b = boxes[int(rng.choice(len(boxes), p=weights))]
                leaf(gl, ln[i] + Vector((0, 0, U(-.02, .04))), ld, up, U(*leaf_len), b, curl=U(0, .5), fold=U(.02, .25), col=tint())


def clear(sc):
    for o in list(sc.collection.objects):
        if o.type == 'MESH': bpy.data.objects.remove(o)


T = lambda n, f: os.path.join(SRC, n, 'textures', f)
X = lambda f: os.path.join(SRC, 'tex', f)


def bleed(col, a):
    """Spread leaf colour into the empty space so mip levels never pick up black."""
    levels = [(col * a[..., None], a)]
    while levels[-1][1].shape[0] > 1:
        c, w = levels[-1]; h = c.shape[0] // 2
        levels.append((c.reshape(h, 2, h, 2, 3).mean((1, 3)), w.reshape(h, 2, h, 2).mean((1, 3))))
    c, w = levels[-1]; cur = c / max(1e-6, float(w.max()))
    for c, w in reversed(levels[:-1]):
        up = np.repeat(np.repeat(cur, 2, 0), 2, 1)
        k = np.clip(w * 4, 0, 1)[..., None]
        cur = np.where(w[..., None] > 1e-4, c / np.maximum(w, 1e-4)[..., None], up) * k + up * (1 - k)
    return cur


srgb = lambda x: np.where(x <= .0031308, x * 12.92, 1.055 * np.maximum(x, 1e-8) ** (1 / 2.4) - .055)


def write_layer(name, parts):
    """parts: [(x, y, col, nrm, alpha)] in pixels from the bottom left."""
    C = np.zeros((1024, 1024, 3), np.float32); N = np.full((1024, 1024, 3), .5, np.float32); A = np.zeros((1024, 1024), np.float32)
    for x, y, c, n, a in parts:
        h, w = a.shape; C[y:y + h, x:x + w] = c; N[y:y + h, x:x + w] = n; A[y:y + h, x:x + w] = a
    A = np.clip(A, 0, 1)
    C = bleed(C, A); Nb = bleed(N, A)
    save_px(os.path.join(OUT, f'{name}_col.png'), srgb(np.clip(C, 0, 1)))
    Nb[..., 2] = A
    save_px(os.path.join(OUT, f'{name}_nrm.png'), Nb)
    print('LAYER', name, 'coverage', [round(float(p[4].mean()), 2) for p in parts], 'mean colour', [(p[2] * p[4][..., None]).sum((0, 1)).round(0).tolist() and ((p[2] * p[4][..., None]).sum((0, 1)) / p[4].sum()).round(3).tolist() for p in parts])


Q = [(0, 0), (512, 0), (0, 512), (512, 512)]


def build_leaf0():
    sc, _ = reset(); MATS.clear()
    bx = components(X('island_tree_01_leaves_alpha_1k.png'), .004)
    bx = [b for b in bx if (b[3] - b[1]) > .2][:8]; print('leaves', len(bx))
    ml = material('l', X('island_tree_01_leaves_diff_1k.png'), X('island_tree_01_leaves_alpha_1k.png'), T('island_tree_01', 'island_tree_01_leaves_nor_gl_1k.jpg'), gain=1.25, vcol=True, sat=.92, hue=.515)
    ms = material('s', rgb=(.09, .075, .04), vcol=True)
    # greener leaves are picked more often than the yellowing ones
    import colorsys
    px = load_px(X('island_tree_01_leaves_diff_1k.png'))
    w = []
    for b in bx:
        x0, y0, x1, y1 = [int(v * 1024) for v in b]; c = px[y0 + (y1 - y0) // 3:y0 + 2 * (y1 - y0) // 3, x0 + (x1 - x0) // 3:x0 + 2 * (x1 - x0) // 3, :3].mean((0, 1))
        w.append(max(.03, float(c[1] - c[0]) * 4) ** 1.6)
    w = np.array(w); w /= w.sum(); print('weights', w.round(2))
    parts = []
    for i, kw in enumerate([dict(shoots=9, fill=1), dict(shoots=8, fill=.9, spread=1.15), dict(shoots=4, fill=.6, spread=.75)]):
        clear(sc); gl, gs = Geo(), Geo(); leafy_twig(gl, gs, bx, weights=w, leaf_len=(.075, .12), **kw); gl.make(ml); gs.make(ms)
        parts.append((*Q[i], *render(sc, 512, 512, .86, f'l0{i}')))
    # willow strands: long thin leaves on hanging whips; the stems start at the bottom of the tile
    b2 = [b for b in components(X('shrub_02_Alpha_1k.png'), .003) if (b[3] - b[1]) > 3 * (b[2] - b[0])]
    b2 = green(b2, T('shrub_02', 'shrub_02_diff_1k.jpg')); print('willow leaves', len(b2))
    mw = material('w', T('shrub_02', 'shrub_02_diff_1k.jpg'), X('shrub_02_Alpha_1k.png'), T('shrub_02', 'shrub_02_nor_gl_1k.jpg'), gain=.72, sat=1.5, hue=.49, vcol=True)
    clear(sc); gl, gs = Geo(), Geo()
    for k in range(19):
        x = U(-.2, .2); ln = curve(Vector((x * .6, 0, U(-.06, .06))), Vector((x * .9 + U(-.1, .1), 1, 0)), U(.65, 1.15), 16, bend=.5, pull=Vector((-x * .7, .3, 0)))
        stem(gs, ln, .0035, .001, col=(1.3, 1.5, .9))
        for i in range(1, len(ln)):
            d = (ln[i] - ln[i - 1]).normalized()
            for s in (-1, 1):
                ld = d * U(.8, 1.2) + Vector((d.y, -d.x, 0)) * s * U(.3, .7) + Vector((0, 0, U(-.3, .3)))
                leaf(gl, ln[i] - d * U(0, .03), ld, Vector((U(-.6, .6), U(-.3, .3), 1)), U(.07, .12), b2[int(U(0, len(b2)))], curl=U(0, .5), fold=.1, col=tint(.8, 1.3, .06))
    gl.make(mw); gs.make(ms); parts.append((*Q[3], *render(sc, 512, 512, 1.2, 'l03')))
    write_layer('leaf0', parts)


def build_leaf1():
    sc, _ = reset(); MATS.clear()
    bx = [b for b in components(X('fir_tree_01_twig_alpha_2k.png'), .001, .2) if b[0] > .17 and b[1] > .18]
    print('fir twigs', [tuple(round(x, 2) for x in b) for b in bx])
    big = [b for b in bx if (b[3] - b[1]) > .2]
    mf = material('f', X('fir_tree_01_twig_diff_2k.png'), X('fir_tree_01_twig_alpha_2k.png'), X('fir_tree_01_twig_nor_gl_2k.png'), gain=1.1, sat=.95, vcol=True, ao=.6)
    ms = material('s', rgb=(.085, .062, .042), vcol=True)
    parts = []
    for q, (n, spread) in enumerate([(11, 1.0), (9, .8)]):
        clear(sc); gl, gs = Geo(), Geo()
        main = curve(Vector((0, 0, 0)), Vector((0, 1, .03)), .98, 12, bend=.1, pull=Vector((0, 0, 0))); stem(gs, main, .011, .003)
        for k in range(n * 2 + 1):
            i = min(11, 1 + int(k / 2 * 11 / n)); s = 1 if k % 2 else -1; f = i / 12
            ln = (.40 * (1 - f) + .17) * U(.9, 1.12) * (1.15 if q == 0 else 1)
            a = U(.75, 1.0) * spread
            d = Vector((s * math.sin(a), math.cos(a), U(-.25, .15)))
            leaf(gl, main[i], d, Vector((U(-.4, .4), U(-.3, .3), 1)), ln, big[int(U(0, len(big)))], curl=U(.05, .35), fold=.06, col=tint(.75, 1.2, .07))
            if U(0, 1) < .5: leaf(gl, main[i] + Vector((0, 0, .03)), (d + Vector((0, .7, .1))), Vector((U(-.5, .5), U(-.5, .5), 1)), ln * .62, big[int(U(0, len(big)))], curl=.2, fold=.06, col=tint(.85, 1.35, .07))
        for e in (-.25, 0, .25): leaf(gl, main[-3], Vector((e, 1, 0)), Vector((0, 0, 1)), .24, big[0], col=tint(1, 1.4))
        gl.make(mf); gs.make(ms); parts.append((*Q[q], *render(sc, 512, 512, 1.08, f'l1{q}')))
    b1 = [b for b in components(X('shrub_01_Alpha_1k.png'), .006) if b[1] > .12]
    m1 = material('a', T('shrub_01', 'shrub_01_diff_1k.jpg'), X('shrub_01_Alpha_1k.png'), T('shrub_01', 'shrub_01_nor_gl_1k.jpg'), gain=.62, sat=1.05, vcol=True)
    px = load_px(T('shrub_01', 'shrub_01_diff_1k.jpg')); w = []
    for b in b1:
        x, y = int((b[0] + b[2]) * 512), int((b[1] + b[3]) * 512); c = px[y - 20:y + 20, x - 20:x + 20, :3].mean((0, 1)); w.append(1.0 if c[1] > c[0] * 1.15 else .04)
    w = [0 if v < .1 else v for v in w]
    w = np.array(w) / sum(w); print('bush leaves', len(b1), w.round(2))
    clear(sc); gl, gs = Geo(), Geo(); leafy_twig(gl, gs, b1, weights=w, span=.62, leaf_len=(.07, .12), shoots=9, spread=1.1); gl.make(m1); gs.make(ms)
    parts.append((*Q[2], *render(sc, 512, 512, .72, 'l12')))
    b3 = components(X('searsia_lucida_Alpha_1k.png'), .004); b3 = [b for b in b3 if b[1] > .6]
    m3 = material('b', T('searsia_lucida', 'searsia_lucida_diff_1k.jpg'), X('searsia_lucida_Alpha_1k.png'), T('searsia_lucida', 'searsia_lucida_nor_gl_1k.jpg'), gain=.8, sat=1.1, hue=.51, vcol=True)
    clear(sc); gl, gs = Geo(), Geo(); leafy_twig(gl, gs, b3, span=.55, leaf_len=(.045, .075), shoots=12, spread=1.1); leafy_twig(gl, gs, b3, span=.5, leaf_len=(.045, .07), shoots=10); gl.make(m3); gs.make(ms)
    parts.append((*Q[3], *render(sc, 512, 512, .64, 'l13')))
    write_layer('leaf1', parts)


def flower(g, gc, p, up, r, col, petals=5, centre=(.8, .5, .1)):
    up = up.normalized(); a0 = U(0, 6); t = up.cross(Vector((0, 1, .3))).normalized(); s = up.cross(t)
    for k in range(petals):
        a = a0 + k / petals * 2 * math.pi; d = t * math.cos(a) + s * math.sin(a); e = up.cross(d)
        P = []
        for i, w in enumerate((.12, .62, .95, .86, .42)):
            f = i / 4; lift = .35 * f * f + .06
            P.append([p + d * (r * f) + up * (r * lift) + e * (r * .62 * w * j) + up * (abs(j) * r * .05) - d * (r * .10 * (1 - abs(j)) if i == 4 else 0) for j in (-1, 0, 1)])
        k0 = U(.9, 1.08); b = len(g.c); g.grid(P, (0, 0, 1, 1), col)
        for q in range(b, len(g.c)):   # pinker towards the heart of the flower
            v = g.uv[q][1]; h = (1 - v) ** 2; c = g.c[q]; g.c[q] = (c[0] * k0 * (1 - .05 * h), c[1] * k0 * (1 - .5 * h), c[2] * k0 * (1 - .32 * h), 1)
    for k in range(7):
        a = U(0, 6.28); q = p + (t * math.cos(a) + s * math.sin(a)) * r * U(.05, .3) + up * r * .35
        gc.grid([[q + t * r * .05 * i + s * r * .05 * j for j in (0, 1)] for i in (0, 1)], (0, 0, 1, 1), centre)


def build_leaf2():
    sc, _ = reset(); MATS.clear()
    mp = material('p', rgb=(.86, .86, .86), vcol=True, ao=.5); mc = material('c', rgb=(1, 1, 1), vcol=True, ao=0)
    ms = material('s', rgb=(.07, .045, .035), vcol=True)
    b1 = [b for b in components(X('shrub_01_Alpha_1k.png'), .006) if b[1] > .12]
    m1 = material('a', T('shrub_01', 'shrub_01_diff_1k.jpg'), X('shrub_01_Alpha_1k.png'), T('shrub_01', 'shrub_01_nor_gl_1k.jpg'), gain=.75, sat=.85, vcol=True)
    parts = []
    for q in range(2):
        clear(sc); g, gc, gs, gl = Geo(), Geo(), Geo(), Geo()
        main = curve(Vector((0, 0, -.04)), Vector((U(-.1, .1), 1, 0)), .62, 8); stem(gs, main, .007, .002); lines = [main[1:]]
        for k in range(9 if q == 0 else 7):
            i = 1 + int(k * 6 / 9); s = 1 if k % 2 else -1; a = U(.5, 1.1)
            sh = curve(main[i], Vector((s * math.sin(a), math.cos(a), U(-.4, .5))), U(.22, .4), 6); stem(gs, sh, .004, .001); lines.append(sh)
        for ln in lines:
            for p in ln[1:]:
                for _ in range(5 if q == 0 else 3):
                    c = U(0, 1); col = (1.0, .80 - .16 * c, .87 - .09 * c); o = Vector((U(-1, 1), U(-1, 1), U(-.4, 1))) * .042
                    flower(g, gc, p + o, o + Vector((0, 0, .03)), U(.019, .027), col)
                if U(0, 1) < .3: leaf(gl, p, Vector((U(-1, 1), U(0, 1), U(-.3, .3))), Vector((U(-.4, .4), U(-.4, .4), 1)), U(.04, .07), b1[0], col=(1.0, .62, .6))
        g.make(mp); gc.make(mc); gs.make(ms); gl.make(m1); parts.append((*Q[q], *render(sc, 512, 512, .78, f'l2{q}')))
    clear(sc); g, gc, gs, gl = Geo(), Geo(), Geo(), Geo()
    good = green(b1, T('shrub_01', 'shrub_01_diff_1k.jpg'), 1.15); leafy_twig(gl, gs, good, span=.6, leaf_len=(.05, .085), shoots=10, spread=1.1)
    for k in range(17):
        a = U(-1.1, 1.1); r = U(.18, .56); p = Vector((math.sin(a) * r * .75, math.cos(a) * r, U(.06, .12))); w = U(0, 1)
        flower(g, gc, p, Vector((U(-.4, .4), U(-.4, .4), 1)), U(.022, .03), (1, .97, .9) if w < .7 else (1, .72, .8), centre=(.85, .55, .06))
    g.make(mp); gc.make(mc); gs.make(ms); gl.make(m1); parts.append((*Q[2], *render(sc, 512, 512, .7, 'l22')))
    # coconut husk: fibrous, green-brown; fills its whole tile
    n = 512; y, x = np.mgrid[0:n, 0:n] / n
    def noise(fx, fy):
        gr = rng.random((fy + 1, fx + 1)); gr[:, -1] = gr[:, 0]
        X0 = x * fx; Y0 = y * fy; xi = X0.astype(int); yi = Y0.astype(int); u = X0 - xi; v = Y0 - yi; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v)
        return (gr[yi, xi] * (1 - u) + gr[yi, xi + 1] * u) * (1 - v) + (gr[yi + 1, xi] * (1 - u) + gr[yi + 1, xi + 1] * u) * v
    f = noise(120, 5) * .5 + noise(40, 4) * .3 + noise(6, 5) * .4
    col = (np.array([.20, .13, .06])[None, None] * (1 - noise(4, 3)[..., None]) + np.array([.17, .19, .05])[None, None] * noise(4, 3)[..., None]) * (.5 + .8 * f[..., None])
    # upper right quarter of the tile: the end of a freshly cut trunk
    h = n // 2; yy, xx = np.mgrid[0:h, 0:h] / h * 2 - 1; rad = np.hypot(xx, yy); ang = np.arctan2(yy, xx)
    wob = rad * (1 + .05 * np.sin(ang * 3 + 1) + .03 * np.sin(ang * 7)) + noise(30, 30)[:h, :h] * .025
    ring = .5 + .5 * np.sin(wob * 74 + 2.5 * np.sin(wob * 9)); crack = np.zeros((h, h))
    for k in range(9): a1 = U(-3.14, 3.14); crack = np.maximum(crack, np.exp(-(np.angle(np.exp(1j * (ang - a1))) * rad / .008) ** 2) * (rad < U(.35, .9)) * (rad > .04))
    saw = noise(3, 120)[:h, :h]
    wood = np.array([.36, .235, .125])[None, None] * (.72 + .34 * ring + .22 * saw)[..., None] * (1 - .55 * crack)[..., None]
    wood *= np.where(wob > .90, .30, 1)[..., None] * (1 - .25 * np.exp(-(wob / .25) ** 2))[..., None]
    col[h:, h:] = wood; f[h:, h:] = ring * .12 - crack * .3
    gx = np.gradient(f, axis=1) * 12
    nn = np.stack([.5 - np.clip(gx, -.4, .4), np.full_like(f, .5), np.ones_like(f)], -1)
    parts.append((*Q[3], col.astype(np.float32), nn.astype(np.float32), np.ones((n, n), np.float32)))
    write_layer('leaf2', parts)


def build_leaf3():
    sc, _ = reset(); MATS.clear()
    mg = material('g', rgb=(1, 1, 1), vcol=True, ao=.45); parts = []
    L, Wd = 3.0, 1.0
    for q in range(3):
        clear(sc); g = Geo(); dry = q == 2
        base = (.105, .165, .035) if not dry else (.30, .215, .12)
        y0 = Wd / 2 * 341 / 341
        rach = [Vector((-L / 2 + L * (.02 + .93 * t), Wd / 2 + .015 * math.sin(t * 5 + q), 0)) for t in np.linspace(0, 1, 30)]
        stem(g, rach, .022, .004, col=(.22, .24, .09) if not dry else (.28, .2, .11))
        N = 62 if not dry else 44
        for k in range(N):
            t = .10 + .90 * k / (N - 1); p = rach[min(29, int(t * 29))].lerp(rach[min(29, int(t * 29) + 1)], t * 29 % 1)
            ln = (.22 + .36 * math.sin(math.pi * min(1, t * .95 + .05)) ** .8) * (.7 + .3 * (1 - t)) * 1.06
            if t > .9: ln *= .75
            for s in (-1, 1):
                if dry and U(0, 1) < .25: continue
                a = 1.12 - .75 * t ** 1.3 + U(-.09, .09) + (U(-.3, .2) if dry else 0)
                d = Vector((math.cos(a), s * math.sin(a), U(-.12, .12))); l = ln * U(.88, 1.06)
                sd = Vector((-d.y, d.x, 0)) * s; w = U(.0105, .0145) * (1.15 - .4 * t); P = []
                sag = Vector((U(.0, .10), 0, -U(.02, .12)))
                for i, ww in enumerate((.45, .95, 1, .85, .55, .06)):
                    f = i / 5; c = p + d * (l * f) + sag * (f * f * l)
                    P.append([c + sd * (w * ww * j) + Vector((0, 0, -abs(j) * w * .55)) for j in (-1, 0, 1)])
                b = len(g.c); kk = U(.75, 1.25); yel = U(0, 1) ** 3 * .6; g.grid(P, (0, 0, 1, 1), base)
                for z in range(b, len(g.c)):
                    uu, vv = g.uv[z]; mid = 1.25 if abs(uu - .5) < .1 else .95; tip = max(0, vv - .75) * 1.4 * (1 if not dry else .3)
                    c = base; m = kk * mid * (1 + .25 * vv)
                    g.c[z] = ((c[0] + (.10 * yel + .12 * tip)) * m, (c[1] + .05 * yel + .02 * tip) * m, (c[2] + .02 * tip) * m, 1)
        g.make(mg); parts.append((0, 341 * q, *render(sc, 1024, 341, L, f'l3{q}')))
    write_layer('leaf3', parts)


for n in WANT: globals()['build_' + n]()
