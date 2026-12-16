"""
AnglerLab: the photoreal angler, an original design made entirely in Blender with Python.

    "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
        --python tools/blender/anglerlab.py [-- --size 2048 --preview]

An adult in a grey hooded rain jacket (hood up, high collar), dark rain trousers, rubber boots and
neoprene gloves; gender-neutral, the face set back in the hood. Each garment is modelled as a union
of simple solids (ellipsoids, tapered capsules) that is voxel-remeshed, smoothed and decimated into
one clean surface, then given procedural fabric/rubber/skin materials (seams, zip, pockets, folds,
wet patches, mud) baked into one 2k atlas.

Rig: a standard humanoid skeleton with the common (Mixamo-style) bone names:
  Hips > Spine > Spine1 > Spine2 > Neck > Head
  Spine2 > LeftShoulder > LeftArm > LeftForeArm > LeftHand > LeftHandGrip (socket, not deforming)
  Hips > LeftUpLeg > LeftLeg > LeftFoot > LeftToeBase           (and the same on the Right)
Rest pose: A-pose, facing +z in three.js (feet at y = 0). LeftHandGrip / RightHandGrip sit in the
middle of the closed hand: their +y axis runs along whatever the hand holds (rod, tiller, axe).

Clips (all keyed with IK-solved poses): idle, walk, run (loops), sit, sit_tiller (loops), cast, reel
(loop), chop. Output: assets_src/angler_real/angler_raw.glb, compressed to public/models/angler_real.glb.
"""
import bpy, bmesh, math, os, sys, random
import numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in dir() else r'C:\Users\brand\Desktop\Fishing Three.js\tools\blender'
sys.path.insert(0, HERE)
import importlib, bakelab
importlib.reload(bakelab)
from bakelab import B, NB, mesh_obj, apply_mods, join, set_active, proc_material, bake_atlas, export_glb, link, assign

ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'assets_src', 'angler_real')
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
SIZE = int(argv[argv.index('--size') + 1]) if '--size' in argv else 2048
PREVIEW = '--preview' in argv
FAST = '--fast' in argv
random.seed(3)
bakelab.reset()

C3 = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))    # three.js -> Blender (rotation)


def V(*p):
    return Vector(p)


# ============================================================================ skeleton (three.js coords)
ARM_DIR = V(math.sin(math.radians(50)), -math.cos(math.radians(50)), 0.0)        # A-pose upper arm
FORE_DIR = (ARM_DIR + V(0, 0, 0.18)).normalized()
SH = V(0.175, 1.44, -0.035)
EL = SH + ARM_DIR * 0.285
WR = EL + FORE_DIR * 0.26
HAND_END = WR + FORE_DIR * 0.16
FWD = V(0, 0, 1)
PALM = FORE_DIR.cross(FWD).normalized()          # palm normal (toward the body / down) for the left hand
THUMB = PALM.cross(FORE_DIR).normalized()         # ~ +z
GRIP = WR + FORE_DIR * 0.085 + PALM * 0.034       # middle of the closed fist

BONES = [  # name, head, tail, parent, connected
    ('Hips', V(0, 0.98, -0.005), V(0, 1.07, -0.005), None, False),
    ('Spine', V(0, 1.07, -0.005), V(0, 1.19, -0.005), 'Hips', True),
    ('Spine1', V(0, 1.19, -0.005), V(0, 1.31, -0.012), 'Spine', True),
    ('Spine2', V(0, 1.31, -0.012), V(0, 1.46, -0.028), 'Spine1', True),
    ('Neck', V(0, 1.46, -0.028), V(0, 1.575, -0.012), 'Spine2', True),
    ('Head', V(0, 1.575, -0.012), V(0, 1.76, 0.0), 'Neck', True),
]
for side, sx in (('Left', 1), ('Right', -1)):
    m = V(sx, 1, 1)
    mul = lambda v: V(v.x * sx, v.y, v.z)
    BONES += [
        (f'{side}Shoulder', V(0.025 * sx, 1.43, -0.025), mul(SH), 'Spine2', False),
        (f'{side}Arm', mul(SH), mul(EL), f'{side}Shoulder', True),
        (f'{side}ForeArm', mul(EL), mul(WR), f'{side}Arm', True),
        (f'{side}Hand', mul(WR), mul(HAND_END), f'{side}ForeArm', True),
        (f'{side}HandGrip', mul(GRIP), mul(GRIP) + THUMB * 0.08, f'{side}Hand', False),
        (f'{side}UpLeg', V(0.098 * sx, 0.93, 0.0), V(0.102 * sx, 0.52, 0.012), 'Hips', False),
        (f'{side}Leg', V(0.102 * sx, 0.52, 0.012), V(0.106 * sx, 0.09, -0.012), f'{side}UpLeg', True),
        (f'{side}Foot', V(0.106 * sx, 0.09, -0.012), V(0.112 * sx, 0.025, 0.135), f'{side}Leg', True),
        (f'{side}ToeBase', V(0.112 * sx, 0.025, 0.135), V(0.114 * sx, 0.02, 0.215), f'{side}Foot', True),
    ]
JOINT = {n: (h, t) for n, h, t, p, c in BONES}

arm_data = bpy.data.armatures.new('angler_rig')
rig = link(bpy.data.objects.new('angler', arm_data))
set_active(rig)
bpy.ops.object.mode_set(mode='EDIT')
for n, h, t, p, c in BONES:
    eb = arm_data.edit_bones.new(n)
    eb.head, eb.tail = B(*h), B(*t)
    if p:
        eb.parent = arm_data.edit_bones[p]
        eb.use_connect = c
    eb.align_roll(B(0, 0, 1) if abs((t - h).normalized().z) < 0.9 else B(0, 1, 0))
    eb.use_deform = not n.endswith('Grip')
bpy.ops.object.mode_set(mode='OBJECT')


# ============================================================================ primitives (three.js coords)
class Solid:
    """Collects simple closed shapes, then voxel-remeshes them into one surface."""

    def __init__(self):
        self.v, self.f = [], []

    def _add(self, verts, faces):
        o = len(self.v)
        self.v += verts
        self.f += [tuple(i + o for i in fc) for fc in faces]

    def ellipsoid(self, c, r, rot=(0, 0, 0), seg=28, rings=16):
        R = Euler([math.radians(a) for a in rot], 'XYZ').to_matrix()
        vs, fs = [], []
        for i in range(rings + 1):
            th = math.pi * i / rings
            for j in range(seg):
                ph = 2 * math.pi * j / seg
                p = V(r[0] * math.sin(th) * math.cos(ph), r[1] * math.cos(th), r[2] * math.sin(th) * math.sin(ph))
                vs.append(V(*c) + R @ p)
        for i in range(rings):
            for j in range(seg):
                fs.append((i * seg + j, i * seg + (j + 1) % seg, (i + 1) * seg + (j + 1) % seg, (i + 1) * seg + j))
        self._add(vs, fs)
        return self

    def capsule(self, p0, p1, r0, r1, seg=24, n=10, cap=7, flat=1.0):
        """Tapered capsule from p0 (radius r0) to p1 (radius r1). flat < 1 squashes it front-to-back."""
        p0, p1 = V(*p0), V(*p1)
        ax = p1 - p0
        Ln = ax.length
        ax.normalize()
        ref = V(0, 0, 1) if abs(ax.z) < 0.9 else V(1, 0, 0)
        u = ax.cross(ref).normalized()
        w = ax.cross(u).normalized()
        prof = [(-r0 * math.sin(k / cap * math.pi / 2), r0 * math.cos(k / cap * math.pi / 2)) for k in range(cap, 0, -1)]
        prof += [(Ln * k / n, r0 + (r1 - r0) * k / n) for k in range(n + 1)]
        prof += [(Ln + r1 * math.sin(k / cap * math.pi / 2), r1 * math.cos(k / cap * math.pi / 2)) for k in range(1, cap + 1)]
        vs, fs = [], []
        for a, r in prof:
            for j in range(seg):
                ph = 2 * math.pi * j / seg
                vs.append(p0 + ax * a + u * (r * math.cos(ph)) + w * (r * math.sin(ph) * flat))
        for i in range(len(prof) - 1):
            for j in range(seg):
                fs.append((i * seg + j, i * seg + (j + 1) % seg, (i + 1) * seg + (j + 1) % seg, (i + 1) * seg + j))
        self._add(vs, fs)
        return self

    def chain(self, pts, r, seg=16):
        for a, b in zip(pts, pts[1:]):
            ra = r if not callable(r) else r(pts.index(a) / (len(pts) - 1))
            rb = r if not callable(r) else r(pts.index(b) / (len(pts) - 1))
            self.capsule(a, b, ra, rb, seg=seg, n=3, cap=4)
        return self

    def box(self, c, size, rot=(0, 0, 0)):
        R = Euler([math.radians(a) for a in rot], 'XYZ').to_matrix()
        hx, hy, hz = [s / 2 for s in size]
        corners = [V(sx * hx, sy * hy, sz * hz) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
        vs = [V(*c) + R @ p for p in corners]
        fs = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        self._add(vs, fs)
        return self

    def build(self, name, voxel, smooth=6, factor=0.6, cutters=(), target=None, post_voxel=None, post_smooth=2):
        ob = mesh_obj(name, [B(*p) for p in self.v], self.f)
        bm = bmesh.new(); bm.from_mesh(ob.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bm.to_mesh(ob.data); bm.free()
        remesh(ob, voxel)
        if smooth:
            m = ob.modifiers.new('sm', 'SMOOTH'); m.factor = factor; m.iterations = smooth
            apply_mods(ob)
        for c in cutters:
            m = ob.modifiers.new('cut', 'BOOLEAN'); m.operation = 'DIFFERENCE'; m.object = c
            for sol in ('MANIFOLD', 'EXACT'):
                try:
                    m.solver = sol
                    break
                except TypeError:
                    pass
            apply_mods(ob)
        if post_voxel:
            remesh(ob, post_voxel)
            if post_smooth:
                m = ob.modifiers.new('sm', 'SMOOTH'); m.factor = 0.5; m.iterations = post_smooth
                apply_mods(ob)
        if target and len(ob.data.polygons) > target:
            m = ob.modifiers.new('dec', 'DECIMATE'); m.ratio = target / len(ob.data.polygons)
            apply_mods(ob)
        for p in ob.data.polygons:
            p.use_smooth = True
        print(f'[solid] {name}: {len(ob.data.polygons)} faces', flush=True)
        return ob


def remesh(ob, voxel):
    m = ob.modifiers.new('rm', 'REMESH'); m.mode = 'VOXEL'; m.voxel_size = voxel; m.adaptivity = 0.0
    apply_mods(ob)


def cutter(name, solid):
    ob = mesh_obj(name, [B(*p) for p in solid.v], solid.f)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data); bm.free()
    return ob


def mirror_x(v):
    return V(-v[0], v[1], v[2])


# ============================================================================ garments
D = 0.75 if FAST else 1.0      # remesh detail
# ---- jacket: torso, shoulders, sleeves, high collar and the hood (hollowed below)
J = Solid()
J.ellipsoid((0, 1.33, -0.008), (0.182, 0.14, 0.128))
J.ellipsoid((0, 1.37, -0.045), (0.17, 0.11, 0.105))
J.capsule((0, 0.93, 0.004), (0, 1.27, -0.004), 0.186, 0.18, flat=0.71)   # the body hangs straight down
J.ellipsoid((0, 1.08, 0.03), (0.15, 0.13, 0.1))                   # a little belly fullness
for sx in (1, -1):
    s = V(sx, 1, 1)
    J.ellipsoid((0.155 * sx, 1.40, -0.032), (0.075, 0.055, 0.075))
    sh, el, wr = [V(p.x * sx, p.y, p.z) for p in (SH, EL, WR)]
    fd = V(FORE_DIR.x * sx, FORE_DIR.y, FORE_DIR.z)
    J.capsule(sh + V(ARM_DIR.x * sx, ARM_DIR.y, 0) * 0.025, el, 0.06, 0.055)
    J.ellipsoid(tuple(el), (0.056, 0.056, 0.056))
    J.capsule(el, wr - fd * 0.012, 0.054, 0.047)
    J.capsule(wr - fd * 0.045, wr - fd * 0.005, 0.05, 0.047)       # cuff
    for k, a in enumerate((0.25, 0.55)):                             # loose fabric bunching on the forearm
        c = el + (wr - el) * a
        J.ellipsoid(tuple(c), (0.055 - 0.004 * k, 0.055 - 0.004 * k, 0.055 - 0.004 * k))
    J.ellipsoid((0.105 * sx, 1.035, 0.118), (0.07, 0.034, 0.016))   # pocket flaps
J.capsule((0, 1.40, -0.03), (0, 1.56, -0.02), 0.08, 0.075)       # collar
J.ellipsoid((0, 1.53, 0.04), (0.075, 0.052, 0.068))               # chin guard
J.capsule((0, 0.90, 0.13), (0, 1.52, 0.112), 0.012, 0.012, flat=0.6)  # storm flap over the zip
# hood: outer shell, peak; cavity and the face opening are cut out
J.ellipsoid((0, 1.655, 0.0), (0.117, 0.135, 0.158))
J.ellipsoid((0, 1.72, 0.095), (0.098, 0.045, 0.075))
J.ellipsoid((0, 1.6, 0.085), (0.105, 0.07, 0.07))                  # hood cheeks, beside the face
J.ellipsoid((0, 1.595, -0.07), (0.105, 0.09, 0.092))                 # hood falls onto the shoulders at the back
hood_cav = cutter('hood_cav', Solid().ellipsoid((0, 1.648, 0.03), (0.099, 0.119, 0.145)))
face_hole = cutter('face_hole', Solid().ellipsoid((0, 1.628, 0.205), (0.068, 0.088, 0.08)))
hem_cut = cutter('hem_cut', Solid().box((0, 0.705, 0), (1.2, 0.35, 1.2)))
jacket = J.build('jacket', 0.006 / D, smooth=8, factor=0.6, cutters=[hood_cav, face_hole, hem_cut],
                 post_voxel=0.0045 / D, post_smooth=5, target=int(8000 * D))

# ---- trousers
T = Solid()
T.ellipsoid((0, 0.95, 0.0), (0.172, 0.115, 0.122))
for sx in (1, -1):
    T.ellipsoid((0.066 * sx, 0.905, -0.055), (0.085, 0.085, 0.075))
    hip, knee, ank = V(0.098 * sx, 0.93, 0.0), V(0.102 * sx, 0.52, 0.012), V(0.106 * sx, 0.09, -0.012)
    T.capsule(hip, knee, 0.084, 0.066)
    T.ellipsoid(tuple(knee + V(0, 0, 0.01)), (0.064, 0.064, 0.066))
    T.capsule(knee, V(0.106 * sx, 0.24, -0.004), 0.064, 0.064)
    T.ellipsoid((0.106 * sx, 0.255, -0.004), (0.071, 0.04, 0.072))  # bunched over the boot
    T.ellipsoid((0.104 * sx, 0.37, -0.002), (0.067, 0.03, 0.068))
trousers = T.build('trousers', 0.006 / D, smooth=8, factor=0.6, target=int(6000 * D))

# ---- boots: shaft, heel, foot, toe and a flat sole slab, one surface (the sole is coloured by height)
Bt = Solid()
for sx in (1, -1):
    x = 0.108 * sx
    Bt.capsule((x, 0.31, -0.008), (x, 0.11, -0.014), 0.056, 0.053)
    Bt.capsule((x, 0.31, -0.008), (x, 0.30, -0.008), 0.06, 0.06)       # rolled top
    for z, rx_, ry, rz in ((-0.035, 0.05, 0.085, 0.058), (0.04, 0.054, 0.068, 0.08), (0.115, 0.051, 0.052, 0.07), (0.165, 0.045, 0.04, 0.048)):
        Bt.ellipsoid((x + 0.03 * z * sx, 0.022, z), (rx_, ry, rz))
boot_cut = cutter('boot_cut', Solid().box((0, -0.15, 0), (1, 0.3, 1)))
boots = Bt.build('boots', 0.004 / D, smooth=5, factor=0.5, cutters=[boot_cut], target=int(2600 * D))
bpy.data.objects.remove(boot_cut, do_unlink=True)

# ---- gloves: palm, curled fingers around a grip, thumb over them, gauntlet cuff
G = Solid()


def hand_pt(a, b, c, sx):
    """Hand-local (a along the hand, b toward the palm side, c toward the thumb) -> three.js."""
    fd = V(FORE_DIR.x * sx, FORE_DIR.y, FORE_DIR.z)
    pm = V(PALM.x * sx, PALM.y, PALM.z)
    th = V(THUMB.x * sx, THUMB.y, THUMB.z)
    w = V(WR.x * sx, WR.y, WR.z)
    return w + fd * a + pm * b + th * c


for sx in (1, -1):
    hp = lambda a, b, c: tuple(hand_pt(a, b, c, sx))
    G.capsule(hp(-0.055, 0, 0), hp(0.01, 0, 0), 0.043, 0.036)                      # gauntlet into the sleeve
    G.capsule(hp(0.005, 0.0, 0.0), hp(0.075, -0.002, 0.0), 0.031, 0.029, flat=0.75)  # palm / back of hand
    G.ellipsoid(hp(0.04, 0.006, 0.0), (0.03, 0.03, 0.03))
    gc = (0.085, 0.034)            # grip centre in (a, b)
    for k, (c, rr, ln) in enumerate(((0.025, 0.0105, 1.0), (0.008, 0.011, 1.05), (-0.009, 0.0105, 1.0), (-0.025, 0.0092, 0.85))):
        k0 = math.atan2(0.0 - gc[1], 0.083 - gc[0])
        pts = []
        R = 0.034
        for i in range(6):
            ang = k0 + (i / 5) * 3.0 * ln
            pts.append(hp(gc[0] + R * math.cos(ang), gc[1] + R * math.sin(ang), c))
        G.chain(pts, rr)
    G.chain([hp(0.012, 0.016, 0.026), hp(0.04, 0.03, 0.044), hp(0.068, 0.048, 0.04), hp(0.088, 0.064, 0.022), hp(0.1, 0.07, 0.006)],
            lambda t: 0.0135 - 0.002 * t)
gloves = G.build('gloves', 0.0028 / D, smooth=2, factor=0.5, target=int(3200 * D))

# ---- face and neck (inside the hood)
F = Solid()
F.ellipsoid((0, 1.665, -0.008), (0.077, 0.097, 0.094))
F.ellipsoid((0, 1.618, 0.026), (0.066, 0.084, 0.072))
F.ellipsoid((0, 1.568, 0.033), (0.055, 0.042, 0.056), rot=(-15, 0, 0))
F.ellipsoid((0, 1.542, 0.066), (0.022, 0.017, 0.018))
for sx in (1, -1):
    F.ellipsoid((0.043 * sx, 1.618, 0.062), (0.024, 0.02, 0.02))           # cheekbones
    F.ellipsoid((0.033 * sx, 1.664, 0.07), (0.026, 0.007, 0.009))         # brow ridge
    F.ellipsoid((0.032 * sx, 1.644, 0.078), (0.016, 0.0068, 0.0095), rot=(-20, 0, 0))   # upper lids
    F.ellipsoid((0.032 * sx, 1.628, 0.077), (0.014, 0.004, 0.007))        # lower lids
F.capsule((0, 1.66, 0.084), (0, 1.616, 0.104), 0.0085, 0.0115)
F.ellipsoid((0, 1.611, 0.104), (0.0125, 0.0105, 0.012))
for sx in (1, -1):
    F.ellipsoid((0.0125 * sx, 1.607, 0.095), (0.0095, 0.0085, 0.009))
F.ellipsoid((0, 1.586, 0.091), (0.02, 0.0055, 0.008))
F.ellipsoid((0, 1.576, 0.088), (0.018, 0.006, 0.0075))
F.capsule((0, 1.555, -0.02), (0, 1.42, -0.03), 0.054, 0.056)
eye_cut = cutter('eye_cut', Solid().ellipsoid((0.032, 1.636, 0.084), (0.0135, 0.0068, 0.012)).ellipsoid((-0.032, 1.636, 0.084), (0.0135, 0.0068, 0.012)))
face = F.build('face', 0.0026 / D, smooth=3, factor=0.5, cutters=[eye_cut], post_voxel=0.0024 / D, post_smooth=2,
               target=int(4000 * D))

# eyes, hood cords with toggles, zip pull
E = Solid()
for sx in (1, -1):
    E.ellipsoid((0.032 * sx, 1.637, 0.072), (0.0118, 0.0118, 0.0118), seg=16, rings=10)
eyes = mesh_obj('eyes', [B(*p) for p in E.v], E.f)
cords_s = Solid()
for sx in (1, -1):
    top = V(0.05 * sx, 1.555, 0.13)
    pts = [top, top + V(0.004 * sx, -0.04, 0.012), top + V(0.006 * sx, -0.09, 0.02), top + V(0.006 * sx, -0.12, 0.022)]
    cords_s.chain(pts, 0.0028, seg=8)
    cords_s.capsule(pts[-1], pts[-1] + V(0, -0.025, 0.002), 0.0075, 0.0075, seg=12, n=2, cap=3)
cords = mesh_obj('cords', [B(*p) for p in cords_s.v], cords_s.f)
zp = Solid().box((0, 1.505, 0.133), (0.012, 0.03, 0.004), rot=(8, 0, 0)).box((0, 1.52, 0.128), (0.016, 0.01, 0.008))
zip_pull = mesh_obj('zip_pull', [B(*p) for p in zp.v], zp.f)
for o in (eyes, cords, zip_pull):
    for p in o.data.polygons:
        p.use_smooth = True

for c in (hood_cav, face_hole, hem_cut, eye_cut):
    bpy.data.objects.remove(c, do_unlink=True)


# ============================================================================ materials
def _hp(nb):
    return nb.coord('Object')


def seam(nb, d, w=0.003, h=0.0007):
    """A stitched seam along d = 0: a small raised welt with a darker stitch groove in the middle."""
    a = nb.abs(d)
    welt = nb.mul(nb.smooth(a, w, w * 0.3), h)
    groove = nb.mul(nb.smooth(a, w * 0.35, 0.0), -h * 0.8)
    return nb.add(welt, groove), nb.smooth(a, w * 0.5, 0.0)


def jacket_mat(nb):
    P = _hp(nb)
    X, Y, Z = nb.xyz(P)
    N = nb.normal()
    AX = nb.abs(X)
    col = nb.mulc((0.155, 0.158, 0.162), nb.gray(nb.lin(nb.noise(P, 3.0, 3.0), 0.3, 0.7, 0.9, 1.06)))
    rough = nb.add(0.5, nb.mul(nb.sub(nb.noise(P, 6.0), 0.5), 0.12))
    # folds: a creased noise field, vertical drape on the body, rings at the elbows
    n1 = nb.noise(P, 7.0, 4.0, 0.55, dist=0.7)
    crease = nb.m('POWER', nb.sub(1.0, nb.abs(nb.sub(nb.mul(n1, 2.0), 1.0))), 4.0)
    drape = nb.noise(nb.mapping(P, (14, 14, 2.5)), 1.0, 3.0, 0.5)
    height = nb.add(nb.mul(crease, 0.0045), nb.mul(drape, 0.0025))
    for sx in (1, -1):
        e = B(EL.x * sx, EL.y, EL.z)
        d = B(FORE_DIR.x * sx, FORE_DIR.y, FORE_DIR.z)
        rel = nb.vm('SUBTRACT', P, tuple(e))
        along = nb.vm('DOT_PRODUCT', rel, tuple(d))
        near = nb.smooth(nb.vm('LENGTH', rel), 0.12, 0.03)
        ring = nb.m('SINE', nb.add(nb.mul(along, 2 * math.pi / 0.03), nb.mul(nb.noise(P, 8.0), 4.0)))
        height = nb.add(height, nb.mul(nb.mul(ring, near), 0.0012))
        w = B(WR.x * sx, WR.y, WR.z)
        relw = nb.vm('SUBTRACT', P, tuple(w))
        cuff_t = nb.vm('DOT_PRODUCT', relw, tuple(d))
        cs, cl = seam(nb, nb.add(cuff_t, 0.048))
        height = nb.add(height, nb.mul(cs, nb.smooth(nb.vm('LENGTH', relw), 0.09, 0.07)))
        col = nb.mixc(nb.mul(nb.smooth(nb.vm('LENGTH', relw), 0.1, 0.02), 0.35), col, (0.1, 0.095, 0.09))
    # seams: sides (also running along the sleeves), back yoke, hem, hood centre
    torso = nb.mul(nb.smooth(Z, 0.86, 0.88), nb.smooth(Z, 1.47, 1.45))
    s1, l1 = seam(nb, nb.sub(Y, 0.012))
    side = nb.mul(nb.smooth(AX, 0.11, 0.13), torso)
    height = nb.add(height, nb.mul(s1, side))
    s2, l2 = seam(nb, nb.sub(Z, 1.385))
    yoke = nb.mul(nb.smooth(Y, 0.04, 0.07), nb.smooth(AX, 0.2, 0.17))
    height = nb.add(height, nb.mul(s2, yoke))
    s3, l3 = seam(nb, nb.sub(Z, 0.905), 0.004, 0.0015)
    height = nb.add(height, nb.mul(s3, nb.smooth(Z, 0.95, 0.93)))
    hem = nb.smooth(Z, 0.905, 0.9)
    col = nb.mixc(nb.mul(hem, 0.25), col, (0.12, 0.123, 0.127))
    hoodtop = nb.mul(nb.smooth(Z, 1.6, 1.64), nb.smooth(nb.vm('DOT_PRODUCT', N, (0, 0, 1)), -0.3, 0.2))
    s4, l4 = seam(nb, X)
    height = nb.add(height, nb.mul(s4, nb.mul(hoodtop, nb.smooth(Y, -0.12, -0.08))))
    # zip and storm flap down the front
    front = nb.smooth(Y, -0.07, -0.1)
    fl = nb.mul(nb.smooth(AX, 0.016, 0.011), nb.mul(front, nb.mul(nb.smooth(Z, 0.88, 0.9), nb.smooth(Z, 1.56, 1.54))))
    height = nb.add(height, nb.mul(fl, 0.0015))
    zl = nb.mul(nb.smooth(nb.abs(nb.sub(X, 0.006)), 0.0018, 0.0006), fl)
    col = nb.mixc(nb.mul(zl, 0.85), col, (0.04, 0.04, 0.045))
    # pocket flaps
    for sx in (1, -1):
        px = nb.abs(nb.sub(X, 0.105 * sx))
        inside = nb.mul(nb.mul(nb.smooth(px, 0.066, 0.06), nb.smooth(nb.abs(nb.sub(Z, 1.036)), 0.03, 0.024)), front)
        edge = nb.mul(inside, nb.sub(1.0, nb.mul(nb.smooth(px, 0.06, 0.054), nb.smooth(nb.abs(nb.sub(Z, 1.036)), 0.024, 0.018))))
        height = nb.add(height, nb.add(nb.mul(inside, 0.0012), nb.mul(edge, -0.0008)))
        shadow = nb.mul(nb.mul(nb.smooth(px, 0.066, 0.05), nb.smooth(nb.abs(nb.sub(Z, 1.004)), 0.007, 0.0)), front)
        col = nb.mixc(nb.mul(shadow, 0.5), col, (0.07, 0.07, 0.075))
    # hood opening binding
    ell = nb.add(nb.add(nb.m('POWER', nb.mul(X, 1 / 0.068), 2.0), nb.m('POWER', nb.mul(nb.sub(Z, 1.628), 1 / 0.088), 2.0)),
                 nb.m('POWER', nb.mul(nb.add(Y, 0.205), 1 / 0.08), 2.0))
    bind = nb.mul(nb.smooth(ell, 1.55, 1.15), nb.smooth(Z, 1.5, 1.53))
    col = nb.mixc(nb.mul(bind, 0.3), col, (0.12, 0.125, 0.13))
    height = nb.add(height, nb.mul(bind, 0.0015))
    # grime in the folds, damp patches on the shoulders and hood
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.06, samples=10)), 1.3))
    col = nb.mixc(nb.mul(g, 0.55), col, (0.055, 0.055, 0.06))
    up = nb.smooth(nb.vm('DOT_PRODUCT', N, (0, 0, 1)), 0.25, 0.85)
    wet = nb.mul(nb.mul(nb.smooth(nb.noise(P, 4.0, 3.0), 0.5, 0.66), up), 0.85)
    col = nb.mixc(nb.mul(wet, 0.5), col, nb.mulc(col, (0.55, 0.56, 0.58)))
    rough = nb.mixf(wet, rough, 0.3)
    dirt = nb.mul(nb.smooth(nb.noise(P, 9.0, 5.0), 0.6, 0.75), 0.3)
    col = nb.mixc(dirt, col, (0.12, 0.11, 0.095))
    rough = nb.add(rough, nb.mul(g, 0.1))
    return dict(albedo=col, rough=rough, metal=0.0, height=height)


def trousers_mat(nb):
    P = _hp(nb)
    X, Y, Z = nb.xyz(P)
    col = nb.mulc((0.034, 0.036, 0.04), nb.gray(nb.lin(nb.noise(P, 3.0, 3.0), 0.3, 0.7, 0.88, 1.1)))
    rough = nb.add(0.72, nb.mul(nb.sub(nb.noise(P, 8.0), 0.5), 0.1))
    n1 = nb.noise(P, 8.0, 4.0, 0.55, dist=0.7)
    crease = nb.m('POWER', nb.sub(1.0, nb.abs(nb.sub(nb.mul(n1, 2.0), 1.0))), 4.0)
    rings = nb.m('SINE', nb.add(nb.mul(Z, 2 * math.pi / 0.032), nb.mul(nb.noise(P, 6.0), 5.0)))
    knee = nb.add(nb.mul(nb.smooth(nb.abs(nb.sub(Z, 0.5)), 0.09, 0.02), 1.0), nb.mul(nb.smooth(nb.abs(nb.sub(Z, 0.3)), 0.12, 0.03), 1.0))
    height = nb.add(nb.mul(crease, 0.0035), nb.mul(nb.mul(rings, knee), 0.003))
    s1, l1 = seam(nb, Y, 0.003, 0.001)
    legs = nb.smooth(Z, 0.86, 0.82)
    height = nb.add(height, nb.mul(s1, legs))
    kn = nb.mul(nb.smooth(nb.abs(nb.sub(Z, 0.52)), 0.08, 0.02), nb.smooth(Y, -0.02, -0.05))
    col = nb.mixc(nb.mul(kn, 0.4), col, (0.08, 0.075, 0.065))
    low = nb.smooth(Z, 0.4, 0.22)
    mud = nb.mul(low, nb.clamp01(nb.add(nb.smooth(nb.noise(P, 14.0, 5.0), 0.58, 0.7),
                                        nb.smooth(nb.voronoi(P, 90.0), 0.18, 0.05))))
    col = nb.mixc(nb.mul(mud, 0.75), col, (0.1, 0.08, 0.055))
    rough = nb.mixf(mud, rough, 0.85)
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.06, samples=10)), 1.3))
    col = nb.mixc(nb.mul(g, 0.5), col, (0.012, 0.012, 0.014))
    return dict(albedo=col, rough=rough, metal=0.0, height=height)


def boots_mat(nb):
    P = _hp(nb)
    X, Y, Z = nb.xyz(P)
    col = nb.mulc((0.03, 0.035, 0.031), nb.gray(nb.lin(nb.noise(P, 6.0, 3.0), 0.3, 0.7, 0.85, 1.1)))
    rough = nb.add(0.42, nb.mul(nb.noise(P, 10.0), 0.15))
    sc = nb.mul(nb.smooth(nb.abs(nb.sub(nb.noise(nb.mapping(P, (60, 60, 10)), 1.0, 2.0), 0.5)), 0.012, 0.0),
                nb.smooth(nb.noise(P, 4.0), 0.5, 0.6))
    col = nb.mixc(nb.mul(sc, 0.6), col, (0.09, 0.09, 0.085))
    mz = nb.add(Z, nb.mul(nb.sub(nb.noise(P, 12.0, 4.0), 0.5), 0.05))
    mud = nb.smooth(mz, 0.075, 0.035)
    col = nb.mixc(nb.mul(mud, 0.8), col, (0.1, 0.08, 0.055))
    rough = nb.mixf(mud, rough, 0.85)
    sole = nb.smooth(Z, 0.03, 0.024)
    col = nb.mixc(sole, col, nb.mulc((0.022, 0.021, 0.02), nb.gray(nb.add(0.8, nb.mul(mud, 1.5)))))
    rough = nb.mixf(sole, rough, 0.85)
    rim = nb.smooth(nb.abs(nb.sub(Z, 0.3)), 0.012, 0.004)
    height = nb.add(nb.mul(nb.noise(P, 60.0, 2.0), 0.0004), nb.mul(rim, 0.001))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.05, samples=8)), 1.3))
    col = nb.mixc(nb.mul(g, 0.5), col, (0.01, 0.01, 0.01))
    return dict(albedo=col, rough=rough, metal=0.0, height=height)


def sole_mat(nb):
    P = _hp(nb)
    X, Y, Z = nb.xyz(P)
    col = nb.mulc((0.022, 0.021, 0.02), nb.gray(nb.lin(nb.noise(P, 8.0), 0.3, 0.7, 0.85, 1.15)))
    mud = nb.smooth(nb.noise(P, 10.0, 4.0), 0.5, 0.65)
    col = nb.mixc(nb.mul(mud, 0.7), col, (0.11, 0.09, 0.06))
    lug = nb.mul(nb.m('SINE', nb.mul(X, 2 * math.pi / 0.012)), nb.m('SINE', nb.mul(Y, 2 * math.pi / 0.014)))
    ribs = nb.m('SINE', nb.mul(Z, 2 * math.pi / 0.006))
    height = nb.add(nb.mul(nb.smooth(lug, 0.0, 0.3), 0.0015), nb.mul(ribs, 0.0003))
    return dict(albedo=col, rough=0.85, metal=0.0, height=height)


def gloves_mat(nb):
    P = _hp(nb)
    col = nb.mulc((0.032, 0.034, 0.037), nb.gray(nb.lin(nb.noise(P, 20.0, 3.0), 0.3, 0.7, 0.85, 1.15)))
    n1 = nb.noise(P, 40.0, 3.0, 0.5, dist=0.5)
    crease = nb.m('POWER', nb.sub(1.0, nb.abs(nb.sub(nb.mul(n1, 2.0), 1.0))), 5.0)
    worn = nb.smooth(nb.noise(P, 25.0, 4.0), 0.6, 0.72)
    col = nb.mixc(nb.mul(worn, 0.5), col, (0.09, 0.09, 0.088))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.03, samples=8)), 1.3))
    col = nb.mixc(nb.mul(g, 0.5), col, (0.008, 0.008, 0.009))
    return dict(albedo=col, rough=nb.add(0.58, nb.mul(worn, 0.15)), metal=0.0, height=nb.mul(crease, 0.0012))


def skin_mat(nb):
    P = _hp(nb)
    X, Y, Z = nb.xyz(P)
    AX = nb.abs(X)
    col = nb.mulc((0.42, 0.255, 0.19), nb.gray(nb.lin(nb.noise(P, 30.0, 3.0), 0.3, 0.7, 0.9, 1.06)))
    red = nb.smooth(nb.noise(P, 9.0, 2.0), 0.5, 0.7)
    col = nb.mixc(nb.mul(red, 0.35), col, (0.45, 0.2, 0.15))
    front = nb.smooth(Y, -0.06, -0.08)
    lips = nb.mul(nb.mul(nb.smooth(AX, 0.024, 0.016), nb.smooth(nb.abs(nb.sub(Z, 1.581)), 0.011, 0.006)), nb.smooth(Y, -0.08, -0.085))
    col = nb.mixc(nb.mul(lips, 0.35), col, (0.3, 0.14, 0.12))
    bz = nb.add(1.67, nb.mul(nb.smooth(AX, 0.015, 0.05), 0.002))
    brow = nb.mul(nb.mul(nb.smooth(nb.abs(nb.sub(Z, bz)), 0.0055, 0.003), nb.mul(nb.smooth(AX, 0.01, 0.016), nb.smooth(AX, 0.058, 0.05))), front)
    col = nb.mixc(nb.mul(brow, 0.6), col, (0.05, 0.035, 0.025))
    hz = nb.add(1.712, nb.mul(nb.sub(nb.noise(P, 30.0, 2.0), 0.5), 0.012))
    hair = nb.smooth(Z, hz, nb.add(hz, 0.006))
    hcol = nb.mulc((0.045, 0.032, 0.022), nb.gray(nb.lin(nb.noise(nb.mapping(P, (300, 300, 30)), 1.0, 2.0), 0.3, 0.7, 0.7, 1.3)))
    col = nb.mixc(hair, col, hcol)
    lash = nb.mul(nb.mul(nb.smooth(nb.abs(nb.sub(Z, 1.645)), 0.003, 0.001), nb.smooth(nb.abs(nb.sub(AX, 0.032)), 0.017, 0.01)), front)
    col = nb.mixc(nb.mul(lash, 0.7), col, (0.03, 0.02, 0.015))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.02, samples=12)), 1.4))
    col = nb.mixc(nb.mul(g, 0.45), col, (0.12, 0.06, 0.045))
    rough = nb.add(nb.mixf(hair, 0.5, 0.65), nb.mul(nb.noise(P, 20.0), 0.1))
    h = nb.mul(nb.noise(P, 350.0, 1.0), 0.00008)
    return dict(albedo=col, rough=rough, metal=0.0, height=h)


def eye_mat(nb):
    P = _hp(nb)
    X, Y, Z = nb.xyz(P)
    rel = nb.vm('SUBTRACT', nb.vec(nb.abs(X), Y, Z), tuple(B(0.032, 1.637, 0.072)))
    f = nb.vm('DOT_PRODUCT', nb.vm('NORMALIZE', rel), tuple(B(0, 0, 1)))
    iris = nb.smooth(f, 0.82, 0.86)
    pupil = nb.smooth(f, 0.955, 0.97)
    col = nb.mixc(iris, (0.3, 0.27, 0.25), (0.05, 0.032, 0.02))
    col = nb.mixc(pupil, col, (0.01, 0.01, 0.01))
    return dict(albedo=col, rough=0.08, metal=0.0, height=None)


def cord_mat(nb):
    P = _hp(nb)
    col = nb.mulc((0.13, 0.135, 0.14), nb.gray(nb.lin(nb.noise(P, 200.0), 0.3, 0.7, 0.8, 1.2)))
    return dict(albedo=col, rough=0.7, metal=0.0, height=None)


def zip_mat(nb):
    return dict(albedo=(0.12, 0.12, 0.125), rough=0.35, metal=0.9, height=None)


MATS = {
    'jacket': proc_material('A_jacket', jacket_mat), 'trousers': proc_material('A_trousers', trousers_mat),
    'boots': proc_material('A_boots', boots_mat),
    'gloves': proc_material('A_gloves', gloves_mat), 'face': proc_material('A_skin', skin_mat),
    'eyes': proc_material('A_eyes', eye_mat), 'cords': proc_material('A_cords', cord_mat), 'zip_pull': proc_material('A_zip', zip_mat),
}
PARTS = {'jacket': jacket, 'trousers': trousers, 'boots': boots, 'gloves': gloves, 'face': face,
         'eyes': eyes, 'cords': cords, 'zip_pull': zip_pull}
for k, o in PARTS.items():
    assign(o, MATS[k])

# ============================================================================ skinning
FIXED = {'eyes': 'Head', 'cords': 'Neck', 'zip_pull': 'Neck'}


def skin(ob, fixed=None):
    if fixed:
        set_active(rig, [ob])
        bpy.ops.object.parent_set(type='ARMATURE_NAME')
        vg = ob.vertex_groups.get(fixed) or ob.vertex_groups.new(name=fixed)
        vg.add(list(range(len(ob.data.vertices))), 1.0, 'REPLACE')
        return
    set_active(rig, [ob])
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    # any vertex the heat solver missed: give it the nearest deforming bone
    names = [g.name for g in ob.vertex_groups]
    unweighted = [v.index for v in ob.data.vertices if sum(g.weight for g in v.groups) < 1e-4]
    if unweighted:
        print(f'[skin] {ob.name}: {len(unweighted)} unweighted vertices, using nearest bones', flush=True)
        segs = [(n, B(*JOINT[n][0]), B(*JOINT[n][1])) for n, *_ in BONES if not n.endswith('Grip')]
        for i in unweighted:
            p = ob.data.vertices[i].co
            best, bd = None, 1e9
            for n, a, b in segs:
                ab = b - a
                t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
                d = (a + ab * t - p).length
                if d < bd:
                    best, bd = n, d
            (ob.vertex_groups.get(best) or ob.vertex_groups.new(name=best)).add([i], 1.0, 'REPLACE')


# restrict each garment to the bones that can move it (keeps e.g. the hood off the arms)
ALLOW = {
    'jacket': {'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
               'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand'},
    'trousers': {'Hips', 'Spine', 'LeftUpLeg', 'LeftLeg', 'RightUpLeg', 'RightLeg', 'LeftFoot', 'RightFoot'},
    'boots': {'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightLeg', 'RightFoot', 'RightToeBase'},
    'soles': {'LeftFoot', 'LeftToeBase', 'RightFoot', 'RightToeBase'},
    'gloves': {'LeftForeArm', 'LeftHand', 'RightForeArm', 'RightHand'},
    'face': {'Head', 'Neck', 'Spine2'},
}
arm_data.pose_position = 'REST'
for k, o in PARTS.items():
    allow = ALLOW.get(k)
    if allow:   # hide the other bones from the heat solver by turning their deform off for this part
        saved = {b.name: b.use_deform for b in arm_data.bones}
        for b in arm_data.bones:
            b.use_deform = saved[b.name] and b.name in allow
        skin(o, FIXED.get(k))
        for b in arm_data.bones:
            b.use_deform = saved[b.name]
    else:
        skin(o, FIXED.get(k))

# limit to 4 influences, normalised
for o in PARTS.values():
    set_active(o)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)

body = join([PARTS[k] for k in ('jacket', 'trousers', 'boots', 'gloves', 'face', 'eyes', 'cords', 'zip_pull')], 'angler_body')
if not any(m.type == 'ARMATURE' for m in body.modifiers):
    m = body.modifiers.new('rig', 'ARMATURE'); m.object = rig
body.parent = rig
print('[body] faces', len(body.data.polygons), 'verts', len(body.data.vertices), flush=True)


# ============================================================================ texture atlas
def unwrap_angler(ob):
    me = ob.data
    if not me.uv_layers:
        me.uv_layers.new(name='UVMap')
    set_active(ob)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(72), island_margin=0.002, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode='OBJECT')
    # more texels for the face, eyes and gloves (seen up close in first person)
    boost = {'A_skin': 2.0, 'A_eyes': 1.6, 'A_gloves': 1.5}
    uv = me.uv_layers.active.data
    for p in me.polygons:
        k = boost.get(ob.material_slots[p.material_index].material.name)
        if k:
            for li in p.loop_indices:
                uv[li].uv = uv[li].uv * k
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, margin=0.002)
    bpy.ops.object.mode_set(mode='OBJECT')


unwrap_angler(body)
bake_atlas([body], 'angler', SIZE, OUT, ao_dist=0.12, final_name='angler_mat', unwrap=False)
arm_data.pose_position = 'POSE'

# ============================================================================ animation
FPS = 30
bpy.context.scene.render.fps = FPS
REST = {b.name: b.matrix_local.copy() for b in arm_data.bones}
PAR = {b.name: (b.parent.name if b.parent else None) for b in arm_data.bones}
ORDER = [n for n, *_ in BONES]
BLEN = {b.name: b.length for b in arm_data.bones}
CHAINS = {
    'L_arm': ('LeftArm', 'LeftForeArm', 'LeftHand'), 'R_arm': ('RightArm', 'RightForeArm', 'RightHand'),
    'L_leg': ('LeftUpLeg', 'LeftLeg', 'LeftFoot'), 'R_leg': ('RightUpLeg', 'RightLeg', 'RightFoot'),
}
UPPER = {v[0]: k for k, v in CHAINS.items()}


def rot3(deg):
    """Euler (degrees, three.js axes: x pitch forward, y yaw left, z roll right) -> Blender 4x4 rotation."""
    if deg is None:
        return Matrix.Identity(4)
    R = Euler([math.radians(a) for a in deg], 'YXZ').to_matrix()
    return (C3 @ R @ C3.inverted()).to_4x4()


def about(p, R):
    return Matrix.Translation(p) @ R @ Matrix.Translation(-p)


def rotdiff(a, b):
    return a.normalized().rotation_difference(b.normalized()).to_matrix().to_4x4()


def two_bone(S, T, a, b, pole):
    d = T - S
    dist = min(max(d.length, abs(a - b) + 1e-4), a + b - 1e-4)
    dn = d.normalized()
    p = pole - dn * pole.dot(dn)
    p = p.normalized() if p.length > 1e-6 else Vector((0, 0, 1))
    ca = (a * a + dist * dist - b * b) / (2 * a * dist)
    A = math.acos(max(-1.0, min(1.0, ca)))
    E = S + dn * (math.cos(A) * a) + p * (math.sin(A) * a)
    return E, S + dn * dist


def solve(spec):
    """spec -> {bone: local 4x4}. Keys: hips (offset three), hips_rot, rot {bone: deg}, ik {chain: dict}, abs {bone: deg}."""
    W, local = {}, {}
    rots = spec.get('rot', {})
    absr = spec.get('abs', {})
    done = set()
    for n in ORDER:
        if n in done:
            continue
        p = PAR[n]
        F = REST[n] if p is None else W[p] @ (REST[p].inverted() @ REST[n])
        if n == 'Hips':
            h = F.translation.copy()
            M = Matrix.Translation(B(*spec.get('hips', (0, 0, 0)))) @ about(h, rot3(spec.get('hips_rot'))) @ F
        elif n in UPPER and UPPER[n] in spec.get('ik', {}):
            ik = spec['ik'][UPPER[n]]
            u, l, e = CHAINS[UPPER[n]]
            S = F.translation.copy()
            a, b = BLEN[u], BLEN[l]
            Tt = B(*ik['target'])
            pole = B(*ik['pole'])
            grip = ik.get('grip')                       # target is the HandGrip socket, not the wrist
            gname = e.replace('Hand', 'HandGrip') if grip else None
            Tw = Tt.copy()
            for it in range(4 if grip else 1):
                E, Tc = two_bone(S, Tw, a, b, pole)
                Mu = about(S, rotdiff(F.col[1].xyz, E - S)) @ F
                Fl = Mu @ (REST[u].inverted() @ REST[l])
                El = Fl.translation.copy()
                Ml = about(El, rotdiff(Fl.col[1].xyz, Tc - El)) @ Fl
                Fe = Ml @ (REST[l].inverted() @ REST[e])
                if e in absr:
                    R = rot3(absr[e]).to_3x3() @ REST[e].to_3x3()
                    Me = Matrix.Translation(Fe.translation) @ R.to_4x4()
                else:
                    Me = Fe @ rot3(ik.get('hand_rot')) if ik.get('hand_rot') else Fe
                if ik.get('grip_dir') and grip:
                    G = Me @ (REST[e].inverted() @ REST[gname])
                    Me = about(Fe.translation, rotdiff(G.col[1].xyz, B(*ik['grip_dir']))) @ Me
                if grip:
                    G = Me @ (REST[e].inverted() @ REST[gname])
                    Tw = Tw + (Tt - G.translation)
            for bn, Mb, Fb in ((u, Mu, F), (l, Ml, Fl), (e, Me, Fe)):
                W[bn] = Mb
                local[bn] = Fb.inverted() @ Mb
                done.add(bn)
            continue
        elif n in absr:
            R = rot3(absr[n]).to_3x3() @ REST[n].to_3x3()
            M = Matrix.Translation(F.translation) @ R.to_4x4()
        else:
            M = about(F.translation.copy(), rot3(rots.get(n))) @ F
        W[n] = M
        local[n] = F.inverted() @ M
        done.add(n)
    return local


def key_clip(name, frames, pose_fn, loop=True):
    """Bake pose_fn(t seconds) at every frame into a new action, stashed on an NLA track."""
    rig.animation_data_create()
    act = bpy.data.actions.new(name)
    rig.animation_data.action = act
    prev = {}
    for pb in rig.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    for f in range(frames + 1):
        t = f / FPS
        loc = solve(pose_fn(t))
        for pb in rig.pose.bones:
            Mloc = loc.get(pb.name, Matrix.Identity(4))
            q = Mloc.to_quaternion()
            if pb.name in prev and prev[pb.name].dot(q) < 0:
                q.negate()
            prev[pb.name] = q
            pb.rotation_quaternion = q
            pb.keyframe_insert('rotation_quaternion', frame=f)
            if pb.name == 'Hips':
                pb.location = Mloc.translation
                pb.keyframe_insert('location', frame=f)
    try:
        for fc in act.fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = 'LINEAR'
    except AttributeError:
        pass
    tr = rig.animation_data.nla_tracks.new()
    tr.name = name
    tr.strips.new(name, 0, act)
    rig.animation_data.action = None
    print(f'[clip] {name}: {frames} frames', flush=True)


# ---------------------------------------------------------------- shared pose pieces (three.js coords)
ANK = V(0.106, 0.09, -0.012)          # rest ankle (left)
HEEL_V = V(0, 0.09, 0.07)             # heel contact -> ankle
BALL_V = V(0, 0.09, -0.14)            # ball contact -> ankle
LEG_POLE = lambda sx: (0.12 * sx, 0.0, 1.0)
ARM_POLE = lambda sx: (0.8 * sx, -0.5, -1.4)


def sm(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def lerp(a, b, t):
    if isinstance(a, (tuple, list)):
        return tuple(x + (y - x) * t for x, y in zip(a, b))
    return a + (b - a) * t


def rx(v, deg):
    """Rotate a three.js vector about +x (positive = toes down / heel up for a foot)."""
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return V(v.x, v.y * c - v.z * s, v.y * s + v.z * c)


def keyed(keys, t):
    """keys: [(time, value)], smoothstep between them (values: numbers or tuples)."""
    if t <= keys[0][0]:
        return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t <= t1:
            return lerp(v0, v1, sm((t - t0) / (t1 - t0)))
    return keys[-1][1]


def stand_legs(spec, lz=0.0, rz=0.0, lx=0.115, rx_=0.115, toe_out=7):
    ik = spec.setdefault('ik', {})
    ab = spec.setdefault('abs', {})
    for sx, z, x, key, foot in ((1, lz, lx, 'L_leg', 'LeftFoot'), (-1, rz, rx_, 'R_leg', 'RightFoot')):
        ik[key] = dict(target=(x * sx, ANK.y, ANK.z + z), pole=LEG_POLE(sx))
        ab[foot] = (0, toe_out * sx, 0)
    return spec


def hang_arms(spec, t=0.0, swing=0.0):
    ik = spec.setdefault('ik', {})
    for sx, key in ((1, 'L_arm'), (-1, 'R_arm')):
        ik[key] = dict(target=(0.235 * sx, 0.875 + 0.004 * math.sin(t), 0.035 + swing * sx), pole=ARM_POLE(sx))
    return spec


# ---------------------------------------------------------------- clips
def idle(t):
    w = 2 * math.pi * t / 4.0
    br = math.sin(2 * w)
    s = dict(hips=(0.01 * math.sin(w), -0.014 + 0.003 * math.sin(2 * w), 0.0), hips_rot=(2, 2.5 * math.sin(w), -1.5 * math.sin(w)),
             rot={'Spine': (1.0, 0, 0), 'Spine1': (0.8 * br, 0, 0), 'Spine2': (-0.8 * br - 1.5, -1.5 * math.sin(w), 0), 'Neck': (2, 0, 0),
                  'Head': (-2 + 2 * math.sin(w * 0.5), 7 * math.sin(w * 0.5 + 1), 0),
                  'LeftShoulder': (0, 0, -3 - br), 'RightShoulder': (0, 0, 3 + br)})
    stand_legs(s)
    hang_arms(s, w)
    return s


def gait(t, T, duty, front, back, lift, pitch_in, pitch_out, hip_drop, bob, sway, lean, arm, run=False):
    """A walking/running cycle in place (the body stays at the origin, feet move under it)."""
    s = dict(ik={}, abs={}, rot={})
    for sx, off, key, foot, toe in ((1, 0.0, 'L_leg', 'LeftFoot', 'LeftToeBase'), (-1, 0.5, 'R_leg', 'RightFoot', 'RightToeBase')):
        ph = (t / T + off) % 1.0
        x = 0.11 * sx

        def stance(u):
            zf = front + (back - front) * u                      # flat-foot ankle z, moving back
            if u < 0.12:
                p = pitch_in * (1 - u / 0.12)
                a = V(x, 0, zf - HEEL_V.z) + rx(HEEL_V, p)
            elif u < 0.5:
                p = 0.0
                a = V(x, ANK.y, zf)
            else:
                p = pitch_out * ((u - 0.5) / 0.5) ** 1.3
                a = V(x, 0, zf - BALL_V.z) + rx(BALL_V, p)
            return a, p
        if ph < duty:
            a, p = stance(ph / duty)
            toe_flat = p > 0
        else:
            u = (ph - duty) / (1 - duty)
            a0, p0 = stance(1.0)
            a1, p1 = stance(0.0)
            if run:
                zc = [a0.z, a0.z + 0.12, 0.05, front + 0.07, a1.z]
                yc = [a0.y, a0.y + lift, a0.y + lift * 0.9, a1.y + 0.12, a1.y]
                k = min(int(u * 4), 3)
                f = u * 4 - k
                z = lerp(zc[k], zc[k + 1], sm(f))
                y = lerp(yc[k], yc[k + 1], sm(f))
            else:
                z = lerp(a0.z, a1.z, sm(u))
                y = lerp(a0.y, a1.y, u) + lift * math.sin(math.pi * u) * (1.15 - 0.3 * u)
            a = V(x, y, z)
            p = lerp(p0, p1, sm(min(1.0, u * 1.4)))
            toe_flat = False
        s['ik'][key] = dict(target=tuple(a), pole=LEG_POLE(sx))
        s['abs'][foot] = (p, 5 * sx, 0)
        if toe_flat:
            s['abs'][toe] = (0, 5 * sx, 0)
    ph = t / T
    c2 = math.cos(2 * math.pi * ph)
    s['hips'] = (sway * math.sin(2 * math.pi * (ph - 0.05)), -hip_drop + bob * (1 - math.cos(4 * math.pi * (ph - duty * 0.5 + 0.25))) / 2, 0)
    s['hips_rot'] = (lean, -6 * c2, 3 * math.sin(2 * math.pi * ph))
    s['rot'] = {'Spine': (lean * 0.4, 3 * c2, 0), 'Spine1': (lean * 0.3, 3 * c2, 0), 'Spine2': (-lean * 0.2, 4 * c2, -2 * math.sin(2 * math.pi * ph)),
                'Neck': (-lean * 0.4, -2 * c2, 0), 'Head': (-lean * 0.6, -2 * c2, 0)}
    for sx, key in ((1, 'L_arm'), (-1, 'R_arm')):
        sw = -c2 * sx                       # left arm back when the left leg is forward
        if run:
            tgt = (0.2 * sx, 1.02 + 0.07 * max(0, sw) - 0.03 * max(0, -sw), 0.06 + arm * sw)
            pole = (0.4 * sx, -0.6, -1.4)
        else:
            tgt = (0.225 * sx, 0.88 + 0.03 * max(0, sw), 0.03 + arm * sw)
            pole = ARM_POLE(sx)
        s['ik'][key] = dict(target=tgt, pole=pole)
    return s


WALK_T, WALK_V = 0.9, 1.35
RUN_T, RUN_V = 0.7, 3.5


def walk(t):
    return gait(t, WALK_T, 0.6, 0.27, 0.27 - WALK_V * WALK_T * 0.6, 0.1, -14, 42, 0.028, 0.022, 0.02, 3, 0.15)


def run(t):
    return gait(t, RUN_T, 0.34, 0.28, 0.28 - RUN_V * RUN_T * 0.34, 0.38, -6, 52, 0.07, 0.035, 0.015, 10, 0.2, run=True)


SIT_HIPS = (0.0, -0.08, -0.03)          # pelvis down onto the bench: the seat contact ends up 0.78 above the origin
SIT_FEET = 0.433 + 0.09                 # ankles when the soles rest 0.347 below the seat (bench height in the skiff)


def sit_base(t, w):
    br = math.sin(2 * w)
    s = dict(hips=SIT_HIPS, hips_rot=(-4, 0, 0),
             rot={'Spine': (15, 0, 0), 'Spine1': (7 + 0.6 * br, 0, 0), 'Spine2': (3 - 0.6 * br, 0, 0), 'Neck': (4, 0, 0),
                  'Head': (-8 + 2 * math.sin(w * 0.5), 8 * math.sin(w * 0.5 + 0.7), 0),
                  'LeftShoulder': (0, 0, -3), 'RightShoulder': (0, 0, 3)},
             ik={}, abs={})
    for sx, key, foot in ((1, 'L_leg', 'LeftFoot'), (-1, 'R_leg', 'RightFoot')):
        s['ik'][key] = dict(target=(0.14 * sx, SIT_FEET, 0.40), pole=(0.25 * sx, 0.8, 1.0))
        s['abs'][foot] = (0, 9 * sx, 0)
    return s


def sit(t):
    w = 2 * math.pi * t / 4.0
    s = sit_base(t, w)
    for sx, key in ((1, 'L_arm'), (-1, 'R_arm')):
        s['ik'][key] = dict(target=(0.15 * sx, 1.0 + 0.003 * math.sin(2 * w), 0.23), pole=(0.9 * sx, -0.3, -1.0))
    return s


TILLER = (-0.27, 0.78 + (0.666 - 0.407), 0.11)     # tiller grip relative to the seated angler (seat at x 0.27)


def sit_tiller(t):
    w = 2 * math.pi * t / 4.0
    s = sit_base(t, w)
    s['rot']['Spine1'] = (5, -6, 3)
    s['rot']['Spine2'] = (2, -4, 2)
    s['rot']['Head'] = (-8, 8 + 6 * math.sin(w * 0.5), -2)
    s['ik']['R_arm'] = dict(target=(TILLER[0], TILLER[1] + 0.004 * math.sin(w * 2), TILLER[2]), pole=(-0.6, -0.6, -1.0),
                            grip=True, grip_dir=(0, -0.05, 1))
    s['ik']['L_arm'] = dict(target=(0.15, 1.0, 0.23), pole=(0.9, -0.3, -1.0))
    return s


CAST_STANCE = dict(lz=0.13, rz=-0.1, lx=0.13, rx_=0.11)


def cast(t):
    keys_r = [(0.0, (-0.2, 1.12, 0.3)), (0.45, (-0.21, 1.6, -0.03)), (0.6, (-0.18, 1.5, 0.3)), (0.8, (-0.16, 1.25, 0.48)), (1.3, (-0.2, 1.12, 0.3))]
    keys_l = [(0.0, (-0.07, 1.0, 0.2)), (0.45, (-0.11, 1.36, 0.05)), (0.6, (-0.06, 1.22, 0.22)), (0.8, (-0.04, 1.05, 0.32)), (1.3, (-0.07, 1.0, 0.2))]
    keys_b = [(0.0, (0, 0, 0)), (0.45, (-6, -22, 0)), (0.6, (6, 8, 0)), (0.8, (10, 12, 0)), (1.3, (0, 0, 0))]
    b = keyed(keys_b, t)
    s = dict(hips=(0, -0.02, 0), hips_rot=(b[0] * 0.3, b[1] * 0.4, 0),
             rot={'Spine1': (b[0] * 0.4, b[1] * 0.3, 0), 'Spine2': (b[0] * 0.3, b[1] * 0.3, 0), 'Head': (-b[0] * 0.6, -b[1] * 0.7, 0)})
    stand_legs(s, **CAST_STANCE)
    s['ik']['R_arm'] = dict(target=keyed(keys_r, t), pole=(-0.9, -0.4, -1.0), grip=True)
    s['ik']['L_arm'] = dict(target=keyed(keys_l, t), pole=(0.9, -0.6, -1.0), grip=True)
    return s


def reel(t):
    w = 2 * math.pi * t / 0.8
    s = dict(hips=(0, -0.02, 0), hips_rot=(2, -4, 0), rot={'Spine1': (4, -3, 0), 'Spine2': (2, -3, 0), 'Head': (-4, 6, 0)})
    stand_legs(s, **CAST_STANCE)
    s['ik']['R_arm'] = dict(target=(-0.17, 1.13 + 0.004 * math.sin(w), 0.33), pole=(-0.9, -0.4, -1.0), grip=True, grip_dir=(0, 0.45, 1))
    c = V(-0.08, 1.08, 0.36)
    s['ik']['L_arm'] = dict(target=tuple(c + V(0, 0.045 * math.cos(w), 0.045 * math.sin(w))), pole=(0.9, -0.6, -1.0), grip=True)
    return s


def chop(t):
    # timing matches Player._updateAxe: wind up 0..0.32 s, strike 0.32..0.42 s, recover to 0.8 s
    keys_r = [(0.0, (-0.24, 1.05, 0.26)), (0.32, (-0.2, 1.72, -0.1)), (0.42, (-0.1, 1.02, 0.55)), (0.8, (-0.24, 1.05, 0.26))]
    keys_l = [(0.0, (0.26, 1.0, 0.12)), (0.32, (0.3, 1.15, 0.2)), (0.42, (0.22, 0.98, 0.3)), (0.8, (0.26, 1.0, 0.12))]
    keys_b = [(0.0, (0, 0, 0, 0)), (0.32, (-8, -18, 0, 0.0)), (0.42, (20, 6, 0, -0.04)), (0.8, (0, 0, 0, 0))]
    b = keyed(keys_b, t)
    s = dict(hips=(0, -0.02 + b[3], 0), hips_rot=(b[0] * 0.3, b[1] * 0.4, 0),
             rot={'Spine1': (b[0] * 0.4, b[1] * 0.3, 0), 'Spine2': (b[0] * 0.3, b[1] * 0.3, 0), 'Head': (-b[0] * 0.7, -b[1] * 0.6, 0)})
    stand_legs(s, lz=0.16, rz=-0.12, lx=0.14, rx_=0.12)
    s['ik']['R_arm'] = dict(target=keyed(keys_r, t), pole=(-0.9, -0.5, -0.8), grip=True)
    s['ik']['L_arm'] = dict(target=keyed(keys_l, t), pole=(0.9, -0.6, -1.0))
    return s


CLIPS = [('idle', 120, idle), ('walk', round(WALK_T * FPS), walk), ('run', round(RUN_T * FPS), run), ('sit', 120, sit),
         ('sit_tiller', 120, sit_tiller), ('cast', 39, cast), ('reel', 24, reel), ('chop', 24, chop)]
for name, n, fn in CLIPS:
    key_clip(name, n, fn)

# ============================================================================ export
raw = os.path.join(OUT, 'angler_raw.glb')
set_active(rig, [body])
export_glb(raw, [rig, body], animations=True,
           extra=dict(export_animation_mode='ACTIONS', export_skins=True, export_force_sampling=True,
                      export_optimize_animation_size=True, export_def_bones=False, export_morph=False))

print('INFO grip L (three)', tuple(round(c, 4) for c in GRIP), 'wrist', tuple(round(c, 4) for c in WR))

if PREVIEW:
    # stills of a few poses, rendered from the current file (checking only)
    sc = bpy.context.scene
    for name, t, cam in (('idle', 0.0, (1.6, -2.6, 1.3)), ('walk', 0.2, (2.4, -0.6, 1.1)), ('sit_tiller', 1.0, (1.4, -2.2, 1.2)),
                         ('chop', 0.33, (2.0, -1.8, 1.4)), ('face', 0.0, (0.25, -0.9, 1.62))):
        tr = rig.animation_data.nla_tracks.get(name if name != 'face' else 'idle')
        rig.animation_data.action = tr.strips[0].action
        sc.frame_set(int(t * FPS))
        tgt = (0, 0, 1.6) if name == 'face' else (0, 0, 0.9)
        bakelab.preview(os.path.join(OUT, f'preview_{name}.png'), cam_loc=cam, target=tgt, size=(640, 640), samples=24,
                        lens=85 if name == 'face' else 50, sun=(50, 0, 140))
    rig.animation_data.action = None
