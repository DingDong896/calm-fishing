"""
Builds the distant islands and mountain ridges around the sea and renders them as four panorama
strips (nearest to farthest) that src/world/Mountains.js shows far behind the playable water.

    blender --background --python tools/blender/mountains.py -- [--width 8192] [--samples 96] [--layers 0,1,2,3]

Needs assets_src/sky/work/sky_day.hdr (tools/build-sky.mjs). Writes raw float strips to
assets_src/sky/work/ (strip<n>.rgba.f32 premultiplied linear light, strip<n>.dist.f32 metres);
tools/build-mountains.mjs packs them into public/env/.

Game axes (x, y up, z) map to Blender (x, -z, y). Azimuth runs from game +z toward +x and the image
column is u = 0.5 - azimuth / 360. Everything is procedural: no outside assets apart from the sky.
"""
import bpy, math, os, sys, json
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
WORK = os.path.join(ROOT, 'assets_src', 'sky', 'work')
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
opt = lambda k, d: args[args.index('--' + k) + 1] if '--' + k in args else d
WIDTH = int(opt('width', 8192)); SAMPLES = int(opt('samples', 96))
ONLY = [int(v) for v in opt('layers', '0,1,2,3').split(',')]
EYE = 5.0
SUN = dict(azimuth=78, elevation=34, strength=3.8, color=(1.0, 0.87, 0.70))

# bumps: azimuth (deg), distance, half width across, half depth, height (m)
LAYERS = [
    dict(lat=(-0.6, 7.4), half=1400, cell=3.0, scale=170, tree=(5.2, 0.82), steps=34, bumps=[
        (40, 930, 150, 100, 66), (47, 990, 80, 70, 40), (-50, 1010, 210, 130, 92), (-38, 950, 42, 38, 46),
        (141, 1010, 240, 130, 80), (129, 960, 70, 55, 34), (207, 930, 130, 90, 60), (262, 1080, 110, 80, 52)]),
    dict(lat=(-0.5, 9.5), half=2300, cell=4.6, scale=330, tree=(6.4, 0.92), steps=40, bumps=[
        (17, 1750, 330, 230, 170), (28, 1800, 260, 180, 105), (-72, 1560, 430, 260, 225), (-92, 1700, 330, 240, 150),
        (117, 1650, 380, 240, 175), (172, 1750, 560, 280, 240), (190, 1800, 300, 220, 150), (232, 1560, 400, 240, 205),
        (250, 1700, 260, 200, 110)]),
    dict(lat=(-0.4, 11.6), half=3700, cell=7.4, scale=700, tree=(7.8, 1.05), steps=46, bumps=[
        (-8, 2900, 420, 300, 190), (-27, 2800, 720, 480, 430), (-52, 2900, 900, 520, 520), (-100, 2750, 800, 480, 400),
        (-125, 2900, 700, 480, 460), (33, 2850, 620, 420, 330), (50, 3000, 460, 330, 220), (112, 2900, 520, 380, 270),
        (135, 2800, 780, 500, 470), (160, 2900, 700, 480, 380), (205, 2850, 900, 520, 540), (228, 2950, 560, 420, 330)]),
    dict(lat=(-0.3, 13.7), half=6200, cell=12.4, scale=1300, tree=(11.0, 1.4), steps=50, bumps=[
        (5, 5000, 1300, 800, 620), (-20, 4900, 1500, 900, 900), (-45, 5000, 1400, 900, 760), (-70, 4900, 1500, 900, 1010),
        (-98, 5000, 1400, 900, 820), (-128, 4900, 1500, 900, 930), (-155, 5000, 1400, 900, 1060), (178, 4900, 1500, 900, 840),
        (152, 5000, 1400, 900, 960), (126, 4900, 1400, 900, 740), (103, 5000, 1100, 700, 430), (74, 5100, 900, 600, 210),
        (48, 5000, 1200, 800, 520), (27, 4900, 1200, 800, 800)]),
]

# ---------------------------------------------------------------- noise and erosion
def perlin(x, y, seed):
    """Gradient noise, about -1..1, with its x and y derivative."""
    r = np.random.default_rng(seed)
    perm = r.permutation(256); ang = r.random(256) * 2 * np.pi
    gx, gy = np.cos(ang).astype('f4'), np.sin(ang).astype('f4')
    xi, yi = np.floor(x).astype(int), np.floor(y).astype(int)
    xf, yf = x - xi, y - yi
    def corner(dx, dy):
        k = perm[(perm[(xi + dx) & 255] + yi + dy) & 255]
        return gx[k], gy[k], gx[k] * (xf - dx) + gy[k] * (yf - dy)
    f = lambda t: t * t * t * (t * (t * 6 - 15) + 10)
    df = lambda t: 30 * t * t * (t - 1) ** 2
    u, v = f(xf), f(yf)
    ax, ay, a = corner(0, 0); bx, by, b = corner(1, 0); cx, cy, c = corner(0, 1); dx, dy, d = corner(1, 1)
    k1, k2, k4 = b - a, c - a, a - b - c + d
    n = a + u * k1 + v * k2 + u * v * k4
    nx = ax + u * (bx - ax) + v * (cx - ax) + u * v * (ax - bx - cx + dx) + df(xf) * (k1 + v * k4)
    ny = ay + u * (by - ay) + v * (cy - ay) + u * v * (ay - by - cy + dy) + df(yf) * (k2 + u * k4)
    return n * 1.5, nx * 1.5, ny * 1.5

def relief(x, y, seed, octaves):
    """Ridged noise whose small octaves fade on steep ground, so spurs and gullies read as eroded. 0..1."""
    wx, *_ = perlin(x * 0.7 + 5.2, y * 0.7 + 1.3, seed + 91)
    wy, *_ = perlin(x * 0.7 - 8.1, y * 0.7 + 7.7, seed + 92)
    x, y = x + wx * 0.45, y + wy * 0.45
    amp, total, out = 1.0, 0.0, np.zeros_like(x); sx = np.zeros_like(x); sy = np.zeros_like(x)
    for o in range(octaves):
        n, nx, ny = perlin(x, y, seed + o)
        s = np.where(n > 0, -1.0, 1.0)
        sx += s * nx * amp * 0.6; sy += s * ny * amp * 0.6
        out += amp * (1 - np.abs(n)) ** 2 / (1 + 0.5 * (sx * sx + sy * sy)) if o else amp * (1 - np.abs(n)) ** 2
        total += amp; amp *= 0.47
        x, y = 1.97 * (x * 0.8 - y * 0.6), 1.97 * (x * 0.6 + y * 0.8)
    return out / total

NB = [(0, 1, 1.0), (1, 0, 1.0), (0, -1, 1.0), (-1, 0, 1.0), (1, 1, 1.414), (1, -1, 1.414), (-1, 1, 1.414), (-1, -1, 1.414)]
shift = lambda a, dy, dx: np.roll(np.roll(a, dy, 0), dx, 1)

def erode(h, cell, steps):
    """Stream-power erosion: water collects downhill, cuts valleys, and loose slopes slump."""
    flow = np.ones_like(h)
    base = h.copy()
    for s in range(steps):
        drops = [np.maximum(0, (h - shift(h, -dy, -dx)) / (cell * l)) for dy, dx, l in NB]
        p = [d ** 1.6 for d in drops]
        tot = sum(p) + 1e-9
        frac = [(q / tot).astype('f4') for q in p]
        for _ in range(14):
            flow = 1 + sum(shift(flow * f, dy, dx) for f, (dy, dx, _) in zip(frac, NB))
        steep = np.maximum.reduce(drops)
        cut = 0.055 * cell * np.sqrt(np.minimum(flow, 4000)) * steep
        h = h - np.minimum(cut, steep * cell * 0.45) * (h > 0)
        lap = sum(shift(h, dy, dx) for dy, dx, _ in NB[:4]) / 4 - h
        h = h + lap * np.where(steep > 1.25, 0.5, 0.06)
        h = h + (base - h) * 0.012
    return h, flow

def terrain(i, L):
    n = int(2 * L['half'] / L['cell']) + 1
    ax = (np.arange(n, dtype='f4') - (n - 1) / 2) * L['cell']
    X, Y = np.meshgrid(ax, ax)
    env = np.zeros_like(X)
    for az, d, hw, hd, H in L['bumps']:
        a = math.radians(az); cx, cy = math.sin(a) * d, -math.cos(a) * d
        rx, ry = cx / d, cy / d
        rad = (X - cx) * rx + (Y - cy) * ry; tan = -(X - cx) * ry + (Y - cy) * rx
        q = np.sqrt((rad / hd) ** 2 + (tan / hw) ** 2) / 1.35
        env = np.maximum(env, 0) + H * np.clip(1 - q * q, 0, 1) ** 1.35 * (1 - 0.35 * np.minimum(env / H, 1))
    near = env > 0
    r = relief(X / L['scale'], Y / L['scale'], 40 + i * 17, 7)
    lo, hi = np.percentile(r[near], [2, 99.5]); r = np.clip((r - lo) / (hi - lo), 0, 1.15)
    coast, *_ = perlin(X / L['scale'] * 2.3, Y / L['scale'] * 2.3, 300 + i)
    h = env * (0.22 + 0.98 * r) + env * coast * 0.12 - np.percentile(env[near], 60) * 0.10
    h = np.where(near, h, -8)
    h, flow = erode(h.astype('f4'), L['cell'], L['steps'])
    rough, *_ = perlin(X / (L['cell'] * 4.3), Y / (L['cell'] * 4.3), 900 + i)
    h = h + rough * L['cell'] * 0.22 * (h > 1)
    return ax, X, Y, h

# ---------------------------------------------------------------- Blender scene
def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def mat(name):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    return m, nt, nt.nodes.new('ShaderNodeOutputMaterial')

def leaf_material():
    m, nt, out = mat('leaves')
    N, K = nt.nodes.new, nt.links.new
    info = N('ShaderNodeObjectInfo'); ramp = N('ShaderNodeValToRGB')
    cr = ramp.color_ramp
    cols = [(0.0, (0.030, 0.062, 0.020)), (0.35, (0.050, 0.092, 0.024)), (0.65, (0.074, 0.115, 0.030)), (0.86, (0.105, 0.135, 0.036)), (1.0, (0.135, 0.125, 0.045))]
    while len(cr.elements) < len(cols): cr.elements.new(0.5)
    for e, (p, c) in zip(cr.elements, cols): e.position = p; e.color = (*c, 1)
    K(info.outputs['Random'], ramp.inputs[0])
    d = N('ShaderNodeBsdfDiffuse'); t = N('ShaderNodeBsdfTranslucent'); mix = N('ShaderNodeMixShader'); mix.inputs[0].default_value = 0.32
    K(ramp.outputs[0], d.inputs[0]); K(ramp.outputs[0], t.inputs[0])
    K(d.outputs[0], mix.inputs[1]); K(t.outputs[0], mix.inputs[2]); K(mix.outputs[0], out.inputs[0])
    return m

def ground_material(L):
    m, nt, out = mat('ground')
    N, K = nt.nodes.new, nt.links.new
    attr = N('ShaderNodeAttribute'); attr.attribute_name = 'cover'
    geo = N('ShaderNodeNewGeometry')
    ns = N('ShaderNodeTexNoise'); ns.inputs['Scale'].default_value = 0.05 * 3 / L['cell']; ns.inputs['Detail'].default_value = 9; ns.inputs['Roughness'].default_value = 0.68
    stretch = N('ShaderNodeMapping'); stretch.inputs['Scale'].default_value = (1, 1, 0.45)
    K(geo.outputs['Position'], stretch.inputs[0]); K(stretch.outputs[0], ns.inputs['Vector'])
    rock = N('ShaderNodeValToRGB'); cr = rock.color_ramp
    cr.elements[0].position = 0.34; cr.elements[0].color = (0.040, 0.048, 0.030, 1)
    cr.elements[1].position = 0.70; cr.elements[1].color = (0.190, 0.178, 0.140, 1)
    K(ns.outputs['Fac'] if 'Fac' in ns.outputs else ns.outputs[0], rock.inputs[0])
    sep = N('ShaderNodeSeparateColor'); K(attr.outputs['Color'], sep.inputs[0])
    def mixc(a, b, fac):
        mx = N('ShaderNodeMix'); mx.data_type = 'RGBA'
        sock = [s for s in mx.inputs if s.type == 'RGBA']; fs = [s for s in mx.inputs if s.type == 'VALUE' and s.enabled][0]
        for s, v in ((sock[0], a), (sock[1], b)):
            if isinstance(v, tuple): s.default_value = (*v, 1)
            else: K(v, s)
        K(fac, fs)
        return [s for s in mx.outputs if s.type == 'RGBA'][0]
    c = mixc(rock.outputs[0], (0.045, 0.070, 0.022), sep.outputs[0])  # undergrowth
    c = mixc(c, (0.46, 0.40, 0.29), sep.outputs[1])                   # beach
    bump = N('ShaderNodeBump'); bump.inputs['Distance'].default_value = L['cell'] * 0.9; bump.inputs['Strength'].default_value = 0.9
    K(ns.outputs[0], bump.inputs['Height'])
    d = N('ShaderNodeBsdfDiffuse'); K(c, d.inputs[0]); K(bump.outputs[0], d.inputs['Normal']); K(d.outputs[0], out.inputs[0])
    return m

def crown(name, rng, mat_leaf, kind):
    """A tree about 1 unit across made of a few thousand leaf-cluster cards on overlapping lobes."""
    quads = []
    lobes = []
    if kind == 'round':
        for _ in range(rng.integers(6, 10)):
            a, r = rng.random() * 6.283, rng.random() ** 0.6 * 0.33
            lobes.append((math.cos(a) * r, math.sin(a) * r, 0.50 + rng.random() * 0.30 - r * 0.45, 0.17 + rng.random() * 0.10, 0.8))
    elif kind == 'tall':
        for k in range(8):
            a, r = rng.random() * 6.283, rng.random() * 0.17
            lobes.append((math.cos(a) * r, math.sin(a) * r, 0.45 + k * 0.10, 0.20 - abs(k - 2.5) * 0.015, 1.0))
    else:  # flat umbrella crown
        for _ in range(9):
            a, r = rng.random() * 6.283, rng.random() ** 0.5 * 0.46
            lobes.append((math.cos(a) * r, math.sin(a) * r, 0.56 + rng.random() * 0.08, 0.16 + rng.random() * 0.05, 0.6))
    co, fa = [], []
    for lx, ly, lz, lr, sq in lobes:
        for _ in range(int(5200 * lr)):
            v = rng.normal(size=3); v /= np.linalg.norm(v)
            if v[2] < -0.45: continue
            p = np.array([lx, ly, lz]) + v * np.array([1, 1, sq]) * lr * (0.80 + 0.28 * rng.random())
            n = v + rng.normal(size=3) * 0.55; n /= np.linalg.norm(n)
            t = np.cross(n, rng.normal(size=3)); t /= np.linalg.norm(t); b = np.cross(n, t)
            s = 0.026 + 0.022 * rng.random()
            k = len(co); co += [p - t * s - b * s * 0.6, p + t * s - b * s * 0.6, p + t * s + b * s * 0.6, p - t * s + b * s * 0.6]; fa.append((k, k + 1, k + 2, k + 3))
    # trunk and a few limbs, so wide crowns never look detached from the ground
    for tx, ty, tz in [(0.0, 0.0, 0.55)] + [(lx, ly, lz) for lx, ly, lz, _, _ in lobes[:5]]:
        w = 0.022 if tx == 0.0 else 0.012
        for dx, dy in ((w, 0), (0, w)):
            k = len(co); co += [(-dx, -dy, -0.1), (dx, dy, -0.1), (tx + dx * 0.6, ty + dy * 0.6, tz), (tx - dx * 0.6, ty - dy * 0.6, tz)]
            fa.append((k, k + 1, k + 2, k + 3))
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(c) for c in co], [], fa); me.materials.append(mat_leaf)
    return bpy.data.objects.new(name, me)

def scatter(i, L, ax, h, steep, rng, protos):
    """Tree positions: one jittered candidate per cell, thinned on cliffs and where the ridge in front hides them."""
    sp, size = L['tree']; half = L['half']
    g = np.arange(-half + 20, half - 20, sp)
    X, Y = np.meshgrid(g, g); X = (X + (rng.random(X.shape) - 0.5) * sp).ravel(); Y = (Y + (rng.random(Y.shape) - 0.5) * sp).ravel()
    c = L['cell']; fx, fy = (X - ax[0]) / c, (Y - ax[0]) / c; ix, iy = fx.astype(int), fy.astype(int); fx -= ix; fy -= iy
    bil = lambda a: (a[iy, ix] * (1 - fx) + a[iy, ix + 1] * fx) * (1 - fy) + (a[iy + 1, ix] * (1 - fx) + a[iy + 1, ix + 1] * fx) * fy
    Z, S = bil(h), bil(steep)
    patch, *_ = perlin(X / (L['scale'] * 0.22), Y / (L['scale'] * 0.22), 700 + i)
    keep = (Z > 2.2) & (rng.random(Z.shape) < np.clip((2.05 - S + patch * 0.55) * 1.7, 0.10, 1))
    X, Y, Z, patch = X[keep], Y[keep], Z[keep], patch[keep]
    # hidden behind the ridge in front?
    r = np.hypot(X, Y); col = ((np.arctan2(Y, X) + np.pi) / (2 * np.pi) * 5000).astype(int) % 5000
    el = (Z - EYE) / r; order = np.argsort(r); vis = np.zeros(len(r), bool)
    top = np.full(5000, -1.0); reach = 26.0 * size
    bins = np.array_split(order, 400)
    for b in bins:
        vis[b] = el[b] + reach / r[b] >= top[col[b]]
        np.maximum.at(top, col[b], el[b])
    X, Y, Z, patch = X[vis], Y[vis], Z[vis], patch[vis]
    n = len(X); print('layer', i, 'trees', n, flush=True)
    me = bpy.data.meshes.new('pts'); me.vertices.add(n)
    me.vertices.foreach_set('co', np.stack([X, Y, Z - 0.6 * size], 1).astype('f4').ravel())
    kind = rng.random(n); idx = np.where(kind + patch * 0.25 < 0.72, rng.integers(0, 5, n), np.where(rng.random(n) < 0.6, rng.integers(5, 8, n), rng.integers(8, 10, n)))
    sc = (8.5 + 6.5 * rng.random(n) ** 1.6 + patch * 2.0) * size * np.where(idx >= 5, 1.18, 1.0)
    for nm, t, v in (('scl', 'FLOAT', sc.astype('f4')), ('rot', 'FLOAT', (rng.random(n) * 6.283).astype('f4')), ('idx', 'INT', idx.astype('i4'))):
        me.attributes.new(nm, t, 'POINT').data.foreach_set('value', v)
    ob = bpy.data.objects.new('forest', me); bpy.context.scene.collection.objects.link(ob)
    col = bpy.data.collections.new('protos')
    for p in protos: col.objects.link(p)
    ng = bpy.data.node_groups.new('scatter', 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry'); ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    N, K = ng.nodes.new, ng.links.new
    gi, go = N('NodeGroupInput'), N('NodeGroupOutput')
    ci = N('GeometryNodeCollectionInfo'); ci.inputs[0].default_value = col; ci.inputs['Separate Children'].default_value = True; ci.inputs['Reset Children'].default_value = True
    iop = N('GeometryNodeInstanceOnPoints'); iop.inputs['Pick Instance'].default_value = True
    def named(nm, t):
        a = N('GeometryNodeInputNamedAttribute'); a.data_type = t; a.inputs[0].default_value = nm
        return [s for s in a.outputs if s.enabled and s.name == 'Attribute'][0]
    xyz = N('ShaderNodeCombineXYZ'); K(named('rot', 'FLOAT'), xyz.inputs[2])
    K(gi.outputs[0], iop.inputs['Points']); K(ci.outputs[0], iop.inputs['Instance']); K(named('idx', 'INT'), iop.inputs['Instance Index'])
    K(xyz.outputs[0], iop.inputs['Rotation']); K(named('scl', 'FLOAT'), iop.inputs['Scale']); K(iop.outputs[0], go.inputs[0])
    ob.modifiers.new('scatter', 'NODES').node_group = ng
    return ob

def build(i):
    L = LAYERS[i]; clear(); rng = np.random.default_rng(500 + i)
    ax, X, Y, h = terrain(i, L)
    gy, gx = np.gradient(h, L['cell']); steep = np.hypot(gx, gy)
    print('layer', i, 'grid', h.shape, 'top', h.max(), 'slope p50/p95', np.percentile(steep[h > 2], [50, 95]), flush=True)
    n = len(ax)
    idx = np.arange(n * n).reshape(n, n)
    land = (h > -7); cell = land[:-1, :-1] | land[1:, 1:]
    f = np.stack([idx[:-1, :-1][cell], idx[:-1, 1:][cell], idx[1:, 1:][cell], idx[1:, :-1][cell]], 1)
    used, inv = np.unique(f, return_inverse=True); f = inv.reshape(f.shape)
    me = bpy.data.meshes.new('land'); me.vertices.add(len(used)); me.vertices.foreach_set('co', np.stack([X, Y, h], 2).reshape(-1, 3)[used].astype('f4').ravel())
    me.loops.add(f.size); me.loops.foreach_set('vertex_index', f.ravel().astype('i4'))
    me.polygons.add(len(f)); me.polygons.foreach_set('loop_start', np.arange(0, f.size, 4, dtype='i4'))
    me.update(); me.polygons.foreach_set('use_smooth', np.ones(len(f), bool))
    cov = np.ones((n * n, 4), 'f4'); patch, *_ = perlin(X / (L['scale'] * 0.15), Y / (L['scale'] * 0.15), 800 + i)
    cov[:, 0] = np.clip((2.2 - steep + patch * 0.8) * 1.1, 0, 1).ravel()
    cov[:, 1] = (np.clip((2.6 + patch - h) / 1.0, 0, 1) * np.clip((0.5 - steep) * 4, 0, 1) * (1 if i < 2 else 0)).ravel()
    me.attributes.new('cover', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', cov[used].ravel())
    me.materials.append(ground_material(L))
    sc = bpy.context.scene
    sc.collection.objects.link(bpy.data.objects.new('land', me))
    leaf = leaf_material(); pr = np.random.default_rng(9)
    protos = [crown(f'p{k:02d}', pr, leaf, 'round' if k < 5 else 'tall' if k < 8 else 'flat') for k in range(10)]
    scatter(i, L, ax, h, steep, rng, protos)

    # the sea as a light source from below only: hidden from the camera
    s = bpy.data.lights.new('sun', 'SUN'); s.energy = SUN['strength']; s.color = SUN['color']; s.angle = math.radians(1.5)
    so = bpy.data.objects.new('sun', s); sc.collection.objects.link(so)
    a, e = math.radians(SUN['azimuth']), math.radians(SUN['elevation'])
    from mathutils import Vector
    so.rotation_euler = Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))).to_track_quat('Z', 'Y').to_euler()
    w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True; nt = w.node_tree
    bg = next(x for x in nt.nodes if x.type == 'BACKGROUND')
    tex = nt.nodes.new('ShaderNodeTexEnvironment'); tex.image = bpy.data.images.load(os.path.join(WORK, 'sky_day.hdr'))
    mp = nt.nodes.new('ShaderNodeMapping'); mp.inputs['Rotation'].default_value[2] = math.radians(90)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    nt.links.new(tc.outputs['Generated'], mp.inputs[0]); nt.links.new(mp.outputs[0], tex.inputs[0]); nt.links.new(tex.outputs[0], bg.inputs[0])

    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co); sc.camera = co
    co.location = (0, 0, EYE); co.rotation_euler = (math.pi / 2, 0, math.pi)
    cam.type = 'PANO'; cam.clip_end = 20000; cam.clip_start = 1
    P = cam if hasattr(cam, 'panorama_type') else cam.cycles
    P.panorama_type = 'EQUIRECTANGULAR'
    P.latitude_min, P.latitude_max = (math.radians(v) for v in L['lat']); P.longitude_min, P.longitude_max = -math.pi, math.pi
    H = round(WIDTH * (L['lat'][1] - L['lat'][0]) / 360)
    sc.render.engine = 'CYCLES'; sc.render.resolution_x = WIDTH; sc.render.resolution_y = H; sc.render.resolution_percentage = 100
    sc.render.film_transparent = True
    try:
        pf = bpy.context.preferences.addons['cycles'].preferences
        for t in ('OPTIX', 'CUDA'):
            try: pf.compute_device_type = t; break
            except TypeError: pass
        pf.get_devices()
        for d in pf.devices: d.use = d.type != 'CPU'
        sc.cycles.device = 'GPU'
    except Exception as ex: print('GPU not available:', ex)
    sc.cycles.samples = SAMPLES; sc.cycles.use_denoising = True; sc.cycles.max_bounces = 5; sc.cycles.transparent_max_bounces = 4
    sc.cycles.filter_width = 1.1; sc.cycles.use_adaptive_sampling = True; sc.cycles.adaptive_threshold = 0.02
    sc.render.image_settings.file_format = 'OPEN_EXR'; sc.render.image_settings.color_mode = 'RGBA'; sc.render.image_settings.color_depth = '32'

    def shoot(tag):
        p = os.path.join(WORK, f'strip{i}_{tag}.exr'); sc.render.filepath = p; bpy.ops.render.render(write_still=True)
        im = bpy.data.images.load(p); im.colorspace_settings.name = 'Non-Color' if 'Non-Color' in [c.name for c in type(im.colorspace_settings).bl_rna.properties['name'].enum_items] else im.colorspace_settings.name
        px = np.empty(WIDTH * H * 4, 'f4'); im.pixels.foreach_get(px)
        return px.reshape(H, WIDTH, 4)[::-1]  # top row first
    shoot('rgba').astype('<f4').tofile(os.path.join(WORK, f'strip{i}.rgba.f32'))

    m, nt, out = mat('distance')
    cd = nt.nodes.new('ShaderNodeCameraData'); em = nt.nodes.new('ShaderNodeEmission')
    nt.links.new(cd.outputs['View Distance'], em.inputs[0]); nt.links.new(em.outputs[0], out.inputs[0])
    sc.view_layers[0].material_override = m
    sc.cycles.samples = 4; sc.cycles.use_denoising = False; sc.cycles.use_adaptive_sampling = False
    d = shoot('dist'); dist = np.where(d[..., 3] > 0.02, d[..., 0] / np.maximum(d[..., 3], 1e-4), 0)
    dist.astype('<f4').tofile(os.path.join(WORK, f'strip{i}.dist.f32'))
    return dict(width=WIDTH, height=H, lat=L['lat'], dist=[float(dist[dist > 0].min()), float(dist.max())])

meta_path = os.path.join(WORK, 'strips.json')
meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
for i in ONLY:
    meta[str(i)] = build(i)
    meta['eye'] = EYE
    json.dump(meta, open(meta_path, 'w'), indent=1)
