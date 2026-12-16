"""
Angler, stage 2: dress, texture, rig, animate and export the photoreal angler.

    (same isolated environment as angler_base.py; MPFB itself is not needed here)
    blender --background --factory-startup --python tools/blender/angler_build.py -- [--size 2048] [--preview] [--stop shapes]

Starts from assets_src/angler_real/base.blend (angler_base.py): an MPFB human with a standard humanoid rig.
  - Clothes are grown from the body itself. Jacket: a voxel remesh of the body (even topology, so smoothing
    really removes anatomy), cut to the garment, pushed 3.6-4.2 cm out so it hangs loose, smooth sinusoid
    folds (elbows, cuffs, back waist, hips) displaced into the geometry, a 6 mm rim on open edges. Trousers:
    the skin surface offset outward with knee and ankle creases. Hood: a soft envelope around the skull with
    a rolled brim, a fleece lining and drawstrings. Stand collar with lining. Lace-up leather work boots with
    rubber soles. Weights come from the body.
  - Materials: CC0 photo skin (MakeHuman 'aksel' skin: colour (one eye socket repainted from the other side),
    normal, specular), MakeHuman eyes, brows and lashes; CC0 Poly Haven fabrics (caban weave on the jacket,
    denim_fabric on the trousers) plus procedural zip, storm flap, pockets, seams, laces, eyelets, welt,
    wear and dirt. Everything opaque is baked into one atlas; brows and lashes keep their own alpha-tested
    textures.
  - Bones keep the standard names (Hips ... LeftHandGrip / RightHandGrip sockets), so the game code that
    used the earlier angler still works. Clips: idle, walk, run, sit, sit_tiller, cast, reel, chop.
Output: assets_src/angler_real/angler_raw.glb  (compress to public/models/angler_real.glb with gltf-transform)
"""
import bpy, bmesh, math, os, sys
import numpy as np
from mathutils import Vector, Matrix, Euler, Quaternion
from mathutils.kdtree import KDTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import importlib, bakelab
importlib.reload(bakelab)
from bakelab import B, NB, apply_mods, join, set_active, proc_material, bake_atlas, export_glb, link, assign, MATS

ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
A = os.path.join(ROOT, 'assets_src')
OUT = os.path.join(A, 'angler_real')
SKIN = os.path.join(A, 'dl_mh_skins02', 'x', 'skins', 'mindfront_aksel_skin')
SYS = os.path.join(A, 'dl_mh_system', 'x')
PH = os.path.join(A, 'dl_polyhaven')
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
SIZE = int(argv[argv.index('--size') + 1]) if '--size' in argv else 2048
PREVIEW = '--preview' in argv
NOSIM = '--nosim' in argv
STOP = argv[argv.index('--stop') + 1] if '--stop' in argv else ''

bpy.ops.wm.open_mainfile(filepath=os.path.join(OUT, 'base.blend'))
sc = bpy.context.scene
rig = bpy.data.objects['rig']
body = bpy.data.objects['body']
eyes = bpy.data.objects['body.high-poly']
brows = bpy.data.objects['body.eyebrow001']
lashes = bpy.data.objects['body.eyelashes01']
for o in (body, eyes, brows, lashes):
    o.name = {body: 'skin', eyes: 'eyes', brows: 'brows', lashes: 'lashes'}[o]


def drop_cornea():
    """The high-poly eyes carry a cornea shell mapped to the transparent part of the eye texture; the
    eyeball is drawn opaque, so the shell is removed (it would hide the iris)."""
    im = bpy.data.images.load(os.path.join(SYS, 'eyes', 'materials', 'brown_eye.png'))
    w, h = im.size
    px = np.empty(w * h * 4, dtype=np.float32)
    im.pixels.foreach_get(px)
    alpha = px.reshape(h, w, 4)[..., 3]
    me_ = eyes.data
    uv = me_.uv_layers[0].data
    bm = bmesh.new()
    bm.from_mesh(me_)
    bm.faces.ensure_lookup_table()
    gone = []
    for p in me_.polygons:
        u = sum(uv[li].uv.x for li in p.loop_indices) / p.loop_total
        v = sum(uv[li].uv.y for li in p.loop_indices) / p.loop_total
        if alpha[min(h - 1, max(0, int(v * h))), min(w - 1, max(0, int((u % 1.0) * w)))] < 0.5:
            gone.append(bm.faces[p.index])
    bmesh.ops.delete(bm, geom=gone, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(me_)
    bm.free()
    bpy.data.images.remove(im)
    print(f'[eyes] cornea faces removed {len(gone)}, left {len(me_.polygons)}', flush=True)


drop_cornea()

# ---------------------------------------------------------------- rig: plain names, applied transforms
for b in rig.data.bones:
    b.name = b.name.replace('mixamorig:', '')
for o in (body, eyes, brows, lashes):
    for g in o.vertex_groups:
        if g.name.startswith('mixamorig:'):
            g.name = g.name.replace('mixamorig:', '')
    for m in o.modifiers:
        if m.type == 'ARMATURE':
            m.object = rig
assert rig.matrix_world == Matrix.Identity(4), rig.matrix_world
wsrc = body.copy()
wsrc.data = body.data.copy()
wsrc.name = 'skin_full'
wsrc.modifiers.clear()
wsrc.parent = None
link(wsrc)
wsrc.hide_render = True
from mathutils.bvhtree import BVHTree
_bm = bmesh.new()
_bm.from_mesh(wsrc.data)
BVH = BVHTree.FromBMesh(_bm)
_bm.free()
BONES = {b.name for b in rig.data.bones}
H = {b.name: b.head_local.copy() for b in rig.data.bones}
T_ = {b.name: b.tail_local.copy() for b in rig.data.bones}
print('[rig]', len(BONES), 'bones; hips', tuple(round(c, 3) for c in H['Hips']), flush=True)


def three(v):
    """Blender -> three.js coordinates."""
    return Vector((v.x, v.z, -v.y))


# ---------------------------------------------------------------- measurements (Blender coords: z up, front = -y)
HIP_Z = H['LeftUpLeg'].z
WAIST_Z = H['Spine'].z
CHEST_Z = H['Spine2'].z
NECK_Z = H['Neck'].z
HEAD_Z = H['Head'].z
ANK_Z = H['LeftFoot'].z
SH_Z = H['LeftArm'].z
HEM_Z = HIP_Z - 0.03            # jacket body ends here; a hanging hem is added below it
COLLAR_TOP = HEAD_Z + 0.012     # the stand collar reaches the jaw
TROUSER_TOP = WAIST_Z + 0.02
BOOT_TOP = 0.25                 # tall enough that the trouser hem never shows the ankle when seated
WRIST = {s: H[f'{s}Hand'] for s in ('Left', 'Right')}
FORE = {s: (H[f'{s}Hand'] - H[f'{s}ForeArm']).normalized() for s in ('Left', 'Right')}

vg_name = {g.index: g.name for g in body.vertex_groups}


def weights(v):
    return {vg_name[g.group]: g.weight for g in v.groups if vg_name[g.group] in BONES and g.weight > 0}


def dom(w):
    return max(w, key=w.get) if w else ''


HANDS = {n for n in BONES if any(k in n for k in ('Hand', 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky'))}
me = body.data
VINFO = []
for v in me.vertices:
    w = weights(v)
    VINFO.append((v.co.copy(), dom(w), w))


def past_wrist(co, side, margin=0.0):
    return (co - WRIST[side]).dot(FORE[side]) > -margin


def in_arm(i):
    co, d, w = VINFO[i]
    return any(k in d for k in ('Arm', 'Shoulder')) or d in HANDS


def jacket_vert(i):
    co, d, w = VINFO[i]
    if d in HANDS:
        return False
    for s in ('Left', 'Right'):
        if d.startswith(s) and ('ForeArm' in d or 'Hand' in d) and past_wrist(co, s, 0.012):
            return False
    if d in ('Head',) or 'UpLeg' in d or d.endswith('Leg') or 'Foot' in d or 'Toe' in d:
        return co.z >= HEM_Z and 'UpLeg' in d
    if co.z < HEM_Z:
        return False
    back = max(0.0, min(1.0, (co.y - H['Neck'].y) / 0.06))
    return co.z <= NECK_Z - 0.01 + 0.015 * back


def trouser_vert(i):
    co, d, w = VINFO[i]
    return co.z <= TROUSER_TOP and co.z >= 0.10 and d not in HANDS and not in_arm(i)


def boot_vert(i):
    co, d, w = VINFO[i]
    return co.z <= BOOT_TOP and d not in HANDS and not in_arm(i)


def head_vert(i):
    co, d, w = VINFO[i]
    return co.z >= NECK_Z + 0.01 and d not in HANDS and not in_arm(i)


# face opening of the hood (in the skin's front)
EYE_Z = (eyes.matrix_world @ Vector(eyes.bound_box[0])).z * 0.5 + (eyes.matrix_world @ Vector(eyes.bound_box[6])).z * 0.5
FACE_Y = min(v.co.y for v in eyes.data.vertices)
print('[measure] hip', round(HIP_Z, 3), 'waist', round(WAIST_Z, 3), 'neck', round(NECK_Z, 3), 'head', round(HEAD_Z, 3),
      'eye z', round(EYE_Z, 3), 'eye front y', round(FACE_Y, 3), flush=True)


def face_open(co):
    """Inside the hood's face opening: an ellipse on the front of the head."""
    if co.y > H['Head'].y - 0.035:
        return False
    zc, rz, rx = EYE_Z - 0.035, 0.105, 0.078
    if co.z < zc and abs(co.x) < rx:      # open all the way down the front: the collar covers the throat
        return True
    return (co.x / rx) ** 2 + ((co.z - zc) / rz) ** 2 < 1.0


# ---------------------------------------------------------------- shells grown from the body
def shell(name, keep, offset, smooth=0, lam=0.5, post_smooth=0, push=0.7):
    """Copy of the skin with only the faces whose vertices all pass keep(i); smoothed (keeping volume),
    then every vertex pushed out along its normal by offset(co, i) metres."""
    ob = body.copy()
    ob.data = body.data.copy()
    ob.name = ob.data.name = name
    ob.modifiers.clear()
    ob.parent = None
    link(ob)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.verts.ensure_lookup_table()
    kv = [keep(i) for i in range(len(bm.verts))]
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not all(kv[v.index] for v in f.verts)], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(ob.data)
    bm.free()
    if smooth:
        m = ob.modifiers.new('ls', 'LAPLACIANSMOOTH')
        m.iterations, m.lambda_factor, m.lambda_border = smooth, lam, 0.0
        m.use_volume_preserve = False
        m.use_normalized = True
        apply_mods(ob)
    ob.data.update()
    kd = KDTree(len(VINFO))
    for i, (co, d, w) in enumerate(VINFO):
        kd.insert(co, i)
    kd.balance()
    # how far the real skin lies outside the smoothed surface along each normal (outermost hit), then a
    # max-filter and blur of that distance: small bumps vanish, but the cloth never ends up inside the body
    me_ = ob.data
    nbr = [[] for _ in me_.vertices]
    for e in me_.edges:
        a, b = e.vertices
        nbr[a].append(b)
        nbr[b].append(a)
    hgt = []
    for v in me_.vertices:
        hit = BVH.ray_cast(v.co + v.normal * 0.05, -v.normal, 0.1)
        hgt.append(min(0.02, 0.05 - hit[3]) if hit[0] is not None else 0.0)
    for it in range(3):
        hgt = [max([hgt[i]] + [hgt[j] for j in nbr[i]]) for i in range(len(hgt))]
    for it in range(16):
        hgt = [0.5 * hgt[i] + 0.5 * sum(hgt[j] for j in nbr[i]) / max(1, len(nbr[i])) for i in range(len(hgt))]
    want = []
    for v, hh in zip(me_.vertices, hgt):
        _, i, _ = kd.find(v.co)
        want.append(offset(v.co, i))
        v.co = v.co + v.normal * (max(hh, 0.0) + want[-1])
    # second pass: smooth the cloth itself, then push out anything that came closer to the skin than 70 %
    # of its offset (measured with the closest point on the skin)
    if post_smooth:
        push_on = push > 0
        m = ob.modifiers.new('ls2', 'LAPLACIANSMOOTH')
        m.iterations, m.lambda_factor, m.lambda_border = post_smooth, 0.5, 0.0
        m.use_volume_preserve = False
        m.use_normalized = True
        apply_mods(ob)
        me_ = ob.data
        for k in range(3 if push_on else 0):
            me_.update()
            for v, wo in zip(me_.vertices, want):
                loc, nrm, fi, dist = BVH.find_nearest(v.co, 0.2)
                if loc is None:
                    continue
                d = v.co - loc
                side = d.dot(nrm)
                if side < push * wo:
                    v.co = v.co + nrm * (push * wo - side)
    print(f'[shell] {name}: {len(ob.data.vertices)} verts', flush=True)
    return ob


# ---- UVs for the new pieces, in the same units as the skin's UVs (so the fabric weave has one scale)
def uv_scale(ob):
    me_ = ob.data
    uv = me_.uv_layers[0].data
    d3 = duv = 0.0
    for p in list(me_.polygons)[::7]:
        li = list(p.loop_indices)
        for a, b in zip(li, li[1:] + li[:1]):
            va, vb = me_.loops[a].vertex_index, me_.loops[b].vertex_index
            d3 += (me_.vertices[va].co - me_.vertices[vb].co).length
            duv += (uv[a].uv - uv[b].uv).length
    return d3 / max(duv, 1e-9)       # metres per UV unit


MPU = uv_scale(body)


def radial_from(co, a, b):
    """Distance and unit direction of co from the segment a-b (in the plane across it)."""
    ab = b - a
    t = max(0.0, min(1.0, (co - a).dot(ab) / ab.length_squared))
    p = a + ab * t
    d = co - p
    return d.length, (d.normalized() if d.length > 1e-6 else Vector((0, 0, 1))), t


def jacket_off(co, i):
    d = VINFO[i][1]
    if 'Arm' in d or 'Shoulder' in d:
        return 0.036
    if co.z > NECK_Z - 0.02:
        return 0.034
    return 0.042                     # a loose shell: it hangs from the chest and shoulder blades


def shell_remesh(name, keep, offset, voxel=0.01, smooth=30):
    """A garment surface from a voxel remesh of the whole body: even topology, so smoothing really removes
    small anatomy (nipples, navel, collar bones) instead of keeping it. Cut to the garment by the nearest
    original vertex, pushed out by offset(co, i), smoothed again, unwrapped at the skin's texel scale."""
    ob = body.copy()
    ob.data = body.data.copy()
    ob.name = ob.data.name = name
    ob.modifiers.clear()
    ob.parent = None
    link(ob)
    if ob.data.shape_keys:
        set_active(ob)
        bpy.ops.object.shape_key_remove(all=True)
    m = ob.modifiers.new('vx', 'REMESH')
    m.mode = 'VOXEL'
    m.voxel_size = voxel
    m.adaptivity = 0.0
    apply_mods(ob)
    m = ob.modifiers.new('ls', 'LAPLACIANSMOOTH')
    m.iterations, m.lambda_factor, m.lambda_border = smooth, 0.8, 0.0
    m.use_volume_preserve = True
    apply_mods(ob)
    kd = KDTree(len(VINFO))
    for i, (co, d, w) in enumerate(VINFO):
        kd.insert(co, i)
    kd.balance()
    me_ = ob.data
    near = [kd.find(v.co)[1] for v in me_.vertices]
    kv = [keep(i) for i in near]
    bm = bmesh.new()
    bm.from_mesh(me_)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not all(kv[v.index] for v in f.verts)], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    # keep only the biggest connected piece (stray islands between the fingers or at the ears)
    seen, best = set(), []
    for f0 in bm.faces:
        if f0 in seen:
            continue
        comp, stack = [], [f0]
        seen.add(f0)
        while stack:
            f = stack.pop()
            comp.append(f)
            for e in f.edges:
                for g in e.link_faces:
                    if g not in seen:
                        seen.add(g)
                        stack.append(g)
        if len(comp) > len(best):
            best = comp
    keepf = set(best)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f not in keepf], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.normal_update()
    for v in bm.verts:
        _, i, _ = kd.find(v.co)
        v.co = v.co + v.normal * offset(v.co, i)
    bm.to_mesh(me_)
    bm.free()
    m = ob.modifiers.new('ls2', 'LAPLACIANSMOOTH')
    m.iterations, m.lambda_factor, m.lambda_border = 25, 0.8, 0.0
    m.use_volume_preserve = True
    apply_mods(ob)
    me_ = ob.data
    for lay in list(me_.uv_layers):
        me_.uv_layers.remove(lay)
    me_.uv_layers.new(name='UVMap')
    set_active(ob)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(55), island_margin=0.004, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    k = uv_scale(ob) / MPU
    for d in me_.uv_layers[0].data:
        d.uv = d.uv * k
    print(f'[shell] {name}: remeshed {len(me_.vertices)} verts, uv x{k:.2f}', flush=True)
    return ob


jacket = shell_remesh('jacket', jacket_vert, jacket_off)
trousers = shell('trousers', trouser_vert, lambda co, i: 0.012 + 0.012 * max(0.0, min(1.0, (HIP_Z - co.z) / 0.5)), smooth=10, post_smooth=12)


def straighten_legs(ob, rmin_top, rmin_bot, z_top, z_bot):
    """Trouser legs hang straight: push vertices out to a minimum radius from the leg line."""
    for v in ob.data.vertices:
        if v.co.z > z_top:
            continue
        s = 'Left' if v.co.x > 0 else 'Right'
        a, b = H[f'{s}Leg'], H[f'{s}Foot']
        r, n, t = radial_from(v.co, a, b)
        f = max(0.0, min(1.0, (z_top - v.co.z) / max(1e-3, z_top - z_bot)))
        rm = rmin_top + (rmin_bot - rmin_top) * f
        n.z = 0.0
        if r < rm and n.length > 1e-6:
            v.co = v.co + n.normalized() * (rm - r)


straighten_legs(trousers, 0.0, 0.06, H['LeftLeg'].z + 0.05, 0.12)
trousers.data.update()
for v in trousers.data.vertices:      # under the jacket the trousers sit close to the body (never through it)
    if v.co.z > HEM_Z - 0.04:
        loc, nrm, fi, dist = BVH.find_nearest(v.co, 0.2)
        if loc is not None:
            k = min(1.0, (v.co.z - (HEM_Z - 0.04)) / 0.04)
            v.co = v.co.lerp(loc + nrm * 0.007, k)
bm = bmesh.new()                      # above the jacket hem the trousers are never seen: cut them off there
bm.from_mesh(trousers.data)
bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, HEM_Z + 0.06), plane_no=(0, 0, 1), clear_outer=True)
bm.to_mesh(trousers.data)
bm.free()


def extrude_hem(ob, z_below, drop, flare):
    """A hanging band below the open bottom edge of the jacket."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    edges = [e for e in bm.edges if e.is_boundary and all(v.co.z < z_below for v in e.verts)]
    for k in range(2):
        ret = bmesh.ops.extrude_edge_only(bm, edges=edges)
        nv = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMVert)]
        edges = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMEdge) and all(v in nv for v in g.verts)]
        cx = sum(v.co.x for v in nv) / max(1, len(nv))
        cy = sum(v.co.y for v in nv) / max(1, len(nv))
        for v in nv:
            r = Vector((v.co.x - cx, v.co.y - cy, 0))
            v.co.z -= drop / 2
            if r.length > 1e-6:
                v.co += r.normalized() * flare / 2
    bm.to_mesh(ob.data)
    bm.free()


bm = bmesh.new()
bm.from_mesh(jacket.data)
bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, HEM_Z + 0.01), plane_no=(0, 0, 1), clear_inner=True)
for s_ in ('Left', 'Right'):
    c0 = WRIST[s_] - FORE[s_] * 0.012
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=c0, plane_no=FORE[s_], clear_outer=True)
bm.to_mesh(jacket.data)
bm.free()
# (the hem is the straight cut above; a rim gives it thickness later)


# ---- hood: a smooth envelope around the head (support distance of the skull + room), face opening cut out
HEADV = [co for co, d, w in VINFO if d == 'Head' and co.z > NECK_Z + 0.03]
HC = sum(HEADV, Vector()) / len(HEADV)
HC = Vector((0.0, HC.y + 0.005, HC.z))


def envelope(center, pts, margin, segs=96, rings=64, smooth_it=10):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    rel = [p - center for p in pts]
    arr = np.array([tuple(p) for p in rel])
    rad = {}
    for v in bm.verts:
        d = v.co.normalized()
        rad[v] = float(np.max(arr @ np.array(tuple(d))))
    for it in range(smooth_it):
        new = {}
        for v in bm.verts:
            nb_ = [e.other_vert(v) for e in v.link_edges]
            new[v] = 0.5 * rad[v] + 0.5 * sum(rad[n] for n in nb_) / len(nb_)
        rad = new
    for v in bm.verts:
        d = v.co.normalized()
        v.co = center + d * (rad[v] + margin(d))
    return bm


def hood_margin(d):
    return 0.026 + 0.034 * max(0.0, d.y) + 0.016 * max(0.0, d.z) + 0.008 * abs(d.x)


bm = envelope(HC, HEADV, hood_margin)


def hood_cut(c):
    d = (c - HC).normalized()
    yaw = math.atan2(d.x, -d.y)
    pitch = math.asin(max(-1.0, min(1.0, d.z)))
    if (yaw / 1.05) ** 2 + ((pitch + 0.12) / 0.7) ** 2 < 1.0:      # face opening
        return True
    if pitch < -0.3 and abs(yaw) < 1.25:                           # open under the jaw (the collar is there)
        return True
    back = max(0.0, -math.cos(yaw))
    return c.z < NECK_Z + 0.035 - 0.085 * back                      # the back drapes down onto the collar


bmesh.ops.delete(bm, geom=[f for f in bm.faces if hood_cut(f.calc_center_median())], context='FACES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
for it in range(6):          # smooth the cut rim
    bnd = [v for v in bm.verts if v.is_boundary]
    newp = {}
    for v in bnd:
        nb_ = [e.other_vert(v) for e in v.link_edges if e.is_boundary]
        if len(nb_) == 2:
            newp[v] = v.co * 0.5 + (nb_[0].co + nb_[1].co) * 0.25
    for v, c in newp.items():
        v.co = c
for v in bm.verts:            # peak: the rim above the eyes stands forward
    if v.is_boundary:
        d = (v.co - HC).normalized()
        if d.z > -0.05 and d.y < 0:
            k = min(1.0, (d.z + 0.05) / 0.4)
            v.co.y -= 0.018 * k
            v.co.z -= 0.004 * k
for v in bm.verts:            # the crown sags back and down a little: a hood, not a helmet
    d = (v.co - HC)
    if d.z > 0:
        v.co.z -= 0.012 * max(0.0, d.y + 0.05) / 0.15
        v.co.y += 0.008 * d.z / 0.1
# brim: the face opening is turned outward into a rolled band about 2.5 cm wide
rim_e = [e for e in bm.edges if e.is_boundary and all(((v.co - HC).normalized().z > -0.62 and (v.co - HC).normalized().y < 0.35) for v in e.verts)]
for k, (out_, fwd) in enumerate(((0.012, 0.012), (0.01, 0.004))):
    ret = bmesh.ops.extrude_edge_only(bm, edges=rim_e)
    nv = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMVert)]
    rim_e = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMEdge) and all(v in nv for v in g.verts)]
    for v in nv:
        d = v.co - HC
        r = Vector((d.x, d.y, d.z * 0.5)).normalized()
        v.co += r * out_ + Vector((0, -fwd, 0))
hood = bpy.data.objects.new('hood', bpy.data.meshes.new('hood'))
bm.to_mesh(hood.data)
bm.free()
link(hood)


# ---- stand collar: a ring around the neck, lower at the front, flaring onto the shoulders
def ring_collar():
    NV = [co for co, d, w in VINFO if NECK_Z - 0.01 < co.z < HEAD_Z + 0.005 and d == 'Neck']
    nc = Vector((0.0, (max(c.y for c in NV) + min(c.y for c in NV)) / 2, 0))
    rx = max(abs(c.x) for c in NV) + 0.016
    ry = (max(c.y for c in NV) - min(c.y for c in NV)) / 2 + 0.016
    print('[collar] centre y', round(nc.y, 3), 'radii', round(rx, 3), round(ry, 3), flush=True)
    bm = bmesh.new()
    seg = 40
    rows = []
    for k, (z0, sc_, fr) in enumerate(((NECK_Z - 0.06, 1.38, 0.0), (NECK_Z - 0.035, 1.16, 0.0), (NECK_Z - 0.0, 1.03, 0.0),
                                        (COLLAR_TOP - 0.02, 1.0, 0.0), (COLLAR_TOP + 0.008, 1.02, 1.0))):
        row = []
        for j in range(seg):
            a = 2 * math.pi * j / seg
            front = max(0.0, -math.cos(a))           # a = 0 at the back (+y)
            z = z0 + (0.022 * (1 - front) if k == 4 else 0.0) + (0.012 * (1 - front) if k == 3 else 0.0)
            row.append(bm.verts.new((math.sin(a) * rx * sc_, nc.y + math.cos(a) * ry * sc_, z)))
        rows.append(row)
    for r0, r1 in zip(rows, rows[1:]):
        for j in range(seg):
            bm.faces.new((r0[j], r0[(j + 1) % seg], r1[(j + 1) % seg], r1[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if sum((f.calc_center_median() - Vector((0, nc.y, f.calc_center_median().z))).dot(f.normal) for f in bm.faces) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
    ob = bpy.data.objects.new('collar', bpy.data.meshes.new('collar'))
    bm.to_mesh(ob.data)
    bm.free()
    link(ob)
    return ob


collar = ring_collar()


# ---- boots: metaball solids fitted to the feet, flat soles
def make_boots():
    mb = bpy.data.metaballs.new('bootsmb')
    mb.resolution = 0.006
    mb.render_resolution = 0.006
    mb.threshold = 0.6
    for s, sx in (('Left', 1), ('Right', -1)):
        FV = [co for co, d, w in VINFO if d.startswith(s) and ('Foot' in d or 'Toe' in d)]
        heel = max(c.y for c in FV)
        toe = min(c.y for c in FV)
        cx = sum(c.x for c in FV) / len(FV)
        ank = H[f'{s}Foot']
        L_ = heel - toe
        def el(x, y, z, rx_, ry_, rz_, kind='ELLIPSOID'):
            e = mb.elements.new()
            e.type = kind
            e.co = (x, y, z)
            e.radius = 1.0
            e.size_x, e.size_y, e.size_z = rx_, ry_, rz_
            e.stiffness = 10.0
        BOOTC[s] = (cx, ank.y, heel, toe)
        el(ank.x, ank.y + 0.005, 0.17, 0.056, 0.062, 0.12)                     # shaft
        el(ank.x, heel - 0.045, 0.06, 0.055, 0.055, 0.07)                      # heel
        el(cx, heel - L_ * 0.45, 0.045, 0.062, 0.09, 0.055)                    # instep
        el(cx + 0.006 * sx, toe + 0.05, 0.035, 0.055, 0.06, 0.042)             # toe box
    ob = bpy.data.objects.new('boots_mb', mb)
    link(ob)
    bpy.context.view_layer.update()
    set_active(ob)
    bpy.ops.object.convert(target='MESH')
    ob = bpy.context.view_layer.objects.active
    ob.name = 'boots'
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0.0), plane_no=(0, 0, 1), clear_inner=True)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, BOOT_TOP), plane_no=(0, 0, 1), clear_outer=True)
    # rubber soles: the footprint of each boot, outset 4 mm, 2.6 cm thick
    for s in ('Left', 'Right'):
        cx, ay, heel, toe = BOOTC[s]
        pts = [v.co.copy() for v in bm.verts if v.co.z < 0.03 and (v.co.x > 0) == (s == 'Left')]
        c2 = sum(pts, Vector()) / len(pts)
        ring = []
        for z in (0.0, 0.026):
            for p_ in pts:
                q = Vector((p_.x, p_.y, 0)) - Vector((c2.x, c2.y, 0))
                ring.append(bm.verts.new((c2.x + q.x * 1.0 + (q.normalized().x * 0.004 if q.length else 0),
                                          c2.y + q.y * 1.0 + (q.normalized().y * 0.004 if q.length else 0), z)))
        hull = bmesh.ops.convex_hull(bm, input=ring)
        junk = {v for v in hull.get('geom_interior', []) + hull.get('geom_unused', []) if isinstance(v, bmesh.types.BMVert) and v.is_valid}
        bmesh.ops.delete(bm, geom=list(junk), context='VERTS')
    bm.to_mesh(ob.data)
    bm.free()
    return ob


BOOTC = {}
boots = make_boots()
print('[boots] verts', len(boots.data.vertices), flush=True)
TROUSER_HEM = 0.205             # the hem rests on the boot shaft; the boot's upper shows below it


def taper_trousers():
    """Narrow the lower legs onto the boot shafts (no flare): below the calf every trouser vertex is pulled
    in toward the leg line to the boot's own radius in that direction plus a little ease, then the legs are
    cut at TROUSER_HEM so the laced upper of each boot shows."""
    NA, Z0, Z1 = 24, TROUSER_HEM - 0.03, 0.42
    prof = {}
    for v in boots.data.vertices:
        c = v.co
        if not (Z0 - 0.01 < c.z < BOOT_TOP - 0.004):
            continue
        s = 'Left' if c.x > 0 else 'Right'
        r, n, t = radial_from(c, H[f'{s}Leg'], H[f'{s}Foot'])
        a = int((math.atan2(n.y, n.x) + math.pi) / (2 * math.pi) * NA) % NA
        prof[(s, a)] = max(prof.get((s, a), 0.0), r)
    moved = 0
    for v in trousers.data.vertices:
        c = v.co
        if c.z > Z1:
            continue
        s = 'Left' if c.x > 0 else 'Right'
        r, n, t = radial_from(c, H[f'{s}Leg'], H[f'{s}Foot'])
        a = int((math.atan2(n.y, n.x) + math.pi) / (2 * math.pi) * NA) % NA
        rb = max(prof.get((s, (a + k) % NA), 0.0) for k in (-1, 0, 1))
        if rb <= 0:
            continue
        # ease above the boot: 9 mm over the shaft, widening smoothly to the trouser's own cut at the calf
        f = max(0.0, min(1.0, (Z1 - c.z) / (Z1 - BOOT_TOP)))
        f = f * f * (3 - 2 * f)
        want = rb + 0.009 + 0.012 * (1 - f)
        if r > want:
            nr = r + (want - r) * f
            c2 = c - n * (r - nr)
            v.co = c2
            moved += 1
    bm = bmesh.new()
    bm.from_mesh(trousers.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, TROUSER_HEM), plane_no=(0, 0, 1), clear_inner=True)
    bm.to_mesh(trousers.data)
    bm.free()
    print(f'[trousers] tapered {moved} verts onto the boots, hem at {TROUSER_HEM}', flush=True)


taper_trousers()

GARMENTS = [jacket, collar, hood, trousers, boots]
for ob in GARMENTS:           # the shells inherited the skin's custom normals (they would draw nipples on the jacket)
    set_active(ob)
    if ob.data.has_custom_normals:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()


print('[uv] metres per skin UV unit', round(MPU, 3), flush=True)


def meter_uv(ob, fn, period=None):
    me_ = ob.data
    lay = me_.uv_layers.new(name='UVMap')
    for p in me_.polygons:
        uvs = [fn(me_.vertices[me_.loops[li].vertex_index].co) for li in p.loop_indices]
        if period:
            us = [u for u, v in uvs]
            if max(us) - min(us) > period / 2:
                uvs = [(u + period if u < period / 2 else u, v) for u, v in uvs]
        for li, (u, v) in zip(p.loop_indices, uvs):
            lay.data[li].uv = (u / MPU, v / MPU)


def ang_uv(c0, r):
    def f(co):
        a = math.atan2(co.x - c0.x, co.y - c0.y) % (2 * math.pi)
        return a * r, co.z
    return f


meter_uv(collar, ang_uv(Vector((0, H['Neck'].y, 0)), 0.07), period=2 * math.pi * 0.07)
meter_uv(hood, ang_uv(HC, 0.12), period=2 * math.pi * 0.12)
set_active(boots)
boots.data.uv_layers.new(name='UVMap')
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.01)
bpy.ops.object.mode_set(mode='OBJECT')


# ---------------------------------------------------------------- folds: sculpted into the geometry
from mathutils import noise as mnoise


def ridged(p):
    return 1.0 - abs(mnoise.noise(p))


def subdivide(ob, levels=1):
    m = ob.modifiers.new('sub', 'SUBSURF')
    m.levels = m.render_levels = levels
    m.quality = 2
    apply_mods(ob)


def fold_jacket(co, nrm):
    """Smooth cloth folds: sinusoids with a noise-driven phase (so they wander like real folds)."""
    ph = mnoise.noise(co * 6.0) * 2.2
    s = 'Left' if co.x > 0 else 'Right'
    a, w = H[f'{s}Arm'], H[f'{s}Hand']
    r, n, t = radial_from(co, a, w)
    if abs(co.x) > abs(a.x) + 0.01 and t > 0.0:
        L = (w - a).length * t
        elbow = math.exp(-((t - 0.52 + 0.04 * mnoise.noise(co * 3.0 + Vector((5, 2, 1)))) / 0.14) ** 2)
        wrist = max(0.0, min(1.0, (t - 0.78) / 0.15))
        inner = 0.45 + 0.55 * max(0.0, -n.z)
        # folds wrap the arm at a slant that changes along it (angle around the arm feeds the phase), the
        # spacing stretches and squeezes (warped distance along the arm), and each ring breaks up and fades
        # (ridged noise), so no two folds repeat
        ang = math.atan2(n.y, n.z)
        slant = 0.6 + 0.5 * mnoise.noise(Vector((L * 9.0, 1.7, 3.3 if s == 'Left' else 8.1)))
        Lw = L + 0.014 * mnoise.noise(co * 11.0 + Vector((1, 9, 4))) + 0.008 * math.sin(ang) * slant
        period = 0.036 + 0.014 * (0.5 + 0.5 * mnoise.noise(Vector((L * 6.0, 4.2, 0.5 if s == 'Left' else 6.5))))
        ring = 0.5 + 0.5 * math.sin(Lw * 2 * math.pi / period + ph)
        broken = max(0.0, min(1.0, 0.25 + 1.1 * (ridged(co * 7.0 + Vector((2, 5, 3))) - 0.35)))
        ring *= (0.3 + 0.7 * broken) * (0.35 + 0.65 * max(0.0, mnoise.noise(co * 4.0 + Vector((3, 1, 7))) + 0.4))
        sag = 0.007 * max(0.0, -n.z) * (1 - wrist) * (0.7 + 0.6 * max(0.0, mnoise.noise(co * 5.0)))
        return ring * (0.0015 + 0.009 * elbow * inner + 0.007 * wrist) + sag
    below = max(0.0, min(1.0, (CHEST_Z - co.z) / 0.25))
    drape = 0.5 + 0.5 * math.sin(co.x * 2 * math.pi / 0.085 + ph + (2.0 if co.y > H['Spine'].y else 0.0))
    back = max(0.0, min(1.0, (co.y - H['Spine'].y) / 0.05))
    waist = math.exp(-((co.z - WAIST_Z + 0.02) / 0.06) ** 2)
    comp = 0.5 + 0.5 * math.sin(co.z * 2 * math.pi / 0.04 + ph * 1.3)
    side = math.exp(-((abs(co.x) - 0.16) / 0.05) ** 2) * waist      # bunching over the hips at the sides
    return drape * (0.002 + 0.008 * below) + comp * (0.007 * waist * back + 0.005 * side)


def fold_trousers(co, nrm):
    knee = math.exp(-((co.z - H['LeftLeg'].z) / 0.07) ** 2)
    ankle = math.exp(-((co.z - TROUSER_HEM - 0.05) / 0.05) ** 2)   # a soft stack just above the boot
    hz = ridged(Vector((co.z / 0.028, math.atan2(co.y, co.x) * 0.6, 2.2 if co.x > 0 else 6.6))) ** 3
    v = ridged(Vector((co.x / 0.05, co.z / 0.3, 4.4 + co.y * 4))) ** 3
    return hz * (0.007 * knee + 0.006 * ankle) + v * 0.005 * (1 - 0.6 * ankle)


def fold_hood(co, nrm):
    return ridged(Vector((co.x / 0.06, co.z / 0.045, co.y / 0.07))) ** 3 * 0.005 + mnoise.noise(co * 7.0) * 0.002


def displace(ob, fn, relax=4, dirfn=None):
    ob.data.update()
    for v in ob.data.vertices:
        d = dirfn(v.co) if dirfn else v.normal
        v.co = v.co + d * fn(v.co, v.normal)
    if relax:                  # round the crests: cloth folds are soft, never knife-edged
        m = ob.modifiers.new('relax', 'LAPLACIANSMOOTH')
        m.iterations, m.lambda_factor, m.lambda_border = relax, 0.6, 0.0
        m.use_volume_preserve = True
        apply_mods(ob)


subdivide(jacket)
def jacket_dir(co):
    """Smooth push direction for the folds (vertex normals of the remesh are noisy in body creases)."""
    s = 'Left' if co.x > 0 else 'Right'
    a, w = H[f'{s}Arm'], H[f'{s}Hand']
    r, n, t = radial_from(co, a, w)
    if abs(co.x) > abs(a.x) + 0.01 and t > 0.0:
        return n
    d = Vector((co.x, co.y - H['Spine'].y, 0.0))
    return d.normalized() if d.length > 1e-6 else Vector((0, 1, 0))


displace(jacket, fold_jacket, dirfn=jacket_dir)
subdivide(trousers)
displace(trousers, fold_trousers)
subdivide(hood)
displace(hood, fold_hood)
subdivide(collar)
for ob in GARMENTS:
    for p in ob.data.polygons:
        p.use_smooth = True
if STOP == 'shapes':
    for o in (eyes, brows, lashes):
        o.hide_render = True
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'dbg_drape.blend'))
    raise SystemExit

# a thin rim on open edges (hem, cuffs, hood opening) so they read as fabric, not paper
for ob, t in ((jacket, 0.006), (hood, 0.005), (collar, 0.005), (trousers, 0.003)):
    m = ob.modifiers.new('rim', 'SOLIDIFY')
    m.thickness = t
    m.offset = -1.0
    m.use_rim = True
    m.use_rim_only = True
    m.use_even_offset = True
    apply_mods(ob)

# decimate to the budget
for ob, tris in ((jacket, 16000), (hood, 4500), (collar, 1600), (trousers, 10000), (boots, 3000)):
    n = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    if n > tris:
        m = ob.modifiers.new('dec', 'DECIMATE')
        m.ratio = tris / n
        apply_mods(ob)
    for p in ob.data.polygons:
        p.use_smooth = True
    print(f'[mesh] {ob.name}: {sum(len(p.vertices) - 2 for p in ob.data.polygons)} tris', flush=True)

# ---------------------------------------------------------------- skin: keep only what shows (head, neck, hands)
bm = bmesh.new()
bm.from_mesh(body.data)
bm.verts.ensure_lookup_table()


def skin_visible(i):
    co, d, w = VINFO[i]
    if d in HANDS:
        return True
    for s in ('Left', 'Right'):
        if d.startswith(s) and 'ForeArm' in d and past_wrist(co, s, 0.03):
            return True
    return co.z > COLLAR_TOP - 0.05 and not in_arm(i)


vis = [skin_visible(i) for i in range(len(bm.verts))]
bmesh.ops.delete(bm, geom=[f for f in bm.faces if not any(vis[v.index] for v in f.verts)], context='FACES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
bm.to_mesh(body.data)
bm.free()
print('[skin] verts', len(body.data.vertices), flush=True)
rig.data.pose_position = 'POSE'

# ---------------------------------------------------------------- weights for the clothes
for ob in GARMENTS:
    for m in list(ob.modifiers):
        ob.modifiers.remove(m)
    # weights are transferred from an untouched copy of the full skin

for ob in GARMENTS:
    for g in list(ob.vertex_groups):
        ob.vertex_groups.remove(g)
    for bn in sorted(BONES):
        ob.vertex_groups.new(name=bn)
    m = ob.modifiers.new('dt', 'DATA_TRANSFER')
    m.object = wsrc
    m.use_vert_data = True
    m.data_types_verts = {'VGROUP_WEIGHTS'}
    m.vert_mapping = 'POLYINTERP_NEAREST'
    m.layers_vgroup_select_src = 'ALL'
    m.layers_vgroup_select_dst = 'NAME'
    set_active(ob)
    bpy.ops.object.datalayer_transfer(modifier=m.name) if False else None
    apply_mods(ob)


def fix_weights(ob, rule):
    """rule(co, {bone: w}) -> new dict; then normalised and limited to 4."""
    names = {g.index: g.name for g in ob.vertex_groups}
    idx = {g.name: g.index for g in ob.vertex_groups}
    for v in ob.data.vertices:
        w = {names[g.group]: g.weight for g in v.groups if g.weight > 1e-4}
        w = rule(v.co, w)
        w = dict(sorted(w.items(), key=lambda kv: -kv[1])[:4])
        s = sum(w.values()) or 1.0
        for g in list(v.groups):
            ob.vertex_groups[g.group].remove([v.index])
        for n, x in w.items():
            ob.vertex_groups[idx[n]].add([v.index], x / s, 'REPLACE')


def jacket_rule(co, w):
    # below the hips the jacket follows the pelvis at the back and half the thigh at the front,
    # so it rides over the thighs when seated instead of stretching into the bench
    if co.z < HIP_Z + 0.02:
        leg = {k: x for k, x in w.items() if 'UpLeg' in k or k.endswith('Leg')}
        front = max(0.0, min(1.0, (H['Hips'].y - co.y) / 0.08))
        keep = 0.5 * front
        out = {k: x for k, x in w.items() if k not in leg}
        out['Hips'] = out.get('Hips', 0.0) + sum(leg.values()) * (1 - keep)
        for k, x in leg.items():
            out[k] = x * keep
        return out
    return w


fix_weights(jacket, jacket_rule)
fix_weights(hood, lambda co, w: {'Head': 0.75, 'Neck': 0.25} if co.z > NECK_Z + 0.05 else {'Neck': 0.6, 'Spine2': 0.4})
fix_weights(trousers, lambda co, w: w)
fix_weights(collar, lambda co, w: {'Neck': 0.7, 'Spine2': 0.3} if co.z > NECK_Z else {'Spine2': 0.7, 'Neck': 0.3})
fix_weights(boots, lambda co, w: {k: x for k, x in w.items() if 'Foot' in k or 'Toe' in k or k.endswith('Leg')} or w)


def make_lining(src, name, inset):
    """Inside face of a garment: a copy pushed in along the normals, facing inward (keeps the weights)."""
    ob = src.copy()
    ob.data = src.data.copy()
    ob.name = ob.data.name = name
    link(ob)
    me_ = ob.data
    bm = bmesh.new()
    bm.from_mesh(me_)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if abs(f.normal.length) < 1e-6], context='FACES')
    bm.normal_update()
    for v in bm.verts:
        v.co -= v.normal * inset
    bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
    bm.to_mesh(me_)
    bm.free()
    return ob


hood_lin = make_lining(hood, 'hood_lining', 0.004)
collar_lin = make_lining(collar, 'collar_lining', 0.004)


def make_cords():
    """Hood drawstrings: two round cords out of the brim at the jaw, hanging onto the chest, with black tips."""
    bm = bmesh.new()
    for sx in (1, -1):
        top = Vector((0.045 * sx, H['Head'].y - 0.105, NECK_Z + 0.035))
        pts = [top + Vector((0.004 * sx * t, -0.012 * t, -0.15 * t)) for t in (0.0, 0.33, 0.66, 1.0)]
        prev = None
        for k, c in enumerate(pts):
            ring = [bm.verts.new(c + Vector((math.cos(a) * 0.0032, math.sin(a) * 0.0032, 0))) for a in [i * math.pi / 3 for i in range(6)]]
            if prev:
                for i in range(6):
                    bm.faces.new((prev[i], prev[(i + 1) % 6], ring[(i + 1) % 6], ring[i]))
            prev = ring
        bm.faces.new(prev[::-1])
    ob = bpy.data.objects.new('cords', bpy.data.meshes.new('cords'))
    bm.to_mesh(ob.data)
    bm.free()
    link(ob)
    for p in ob.data.polygons:
        p.use_smooth = True
    ob.data.uv_layers.new(name='UVMap')
    set_active(ob)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(70), island_margin=0.02)
    bpy.ops.object.mode_set(mode='OBJECT')
    for bn in ('Neck', 'Spine2'):
        ob.vertex_groups.new(name=bn)
    for v in ob.data.vertices:
        t = max(0.0, min(1.0, (NECK_Z + 0.035 - v.co.z) / 0.15))
        ob.vertex_groups['Neck'].add([v.index], 1.0 - 0.6 * t, 'REPLACE')
        ob.vertex_groups['Spine2'].add([v.index], 0.6 * t, 'REPLACE')
    return ob


cords = make_cords()
bpy.data.objects.remove(wsrc, do_unlink=True)
for ob in GARMENTS:
    ob.parent = rig
    m = ob.modifiers.new('rig', 'ARMATURE')
    m.object = rig

# ---------------------------------------------------------------- materials
SKIN_D = os.path.join(OUT, 'aksel_diffuse_fixed.png')     # the Aksel diffuse with one bruised eye socket
if not os.path.exists(SKIN_D):                              # repainted from the other eye (mirror copy)
    SKIN_D = os.path.join(SKIN, 'Aksel_Skin_diffuse.png')
SKIN_N = os.path.join(SKIN, 'Aksel_Skin_NRM.png')
SKIN_S = os.path.join(SKIN, 'Aksel_Skin_SPEC.png')
EYE_T = os.path.join(SYS, 'eyes', 'materials', 'brown_eye.png')


def skin_mat(nb):
    uv = nb.uv('UVMap')
    col = nb.tex(SKIN_D, uv)
    spec = nb.channel(nb.tex(SKIN_S, uv, data=True), 0)
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    # outdoors: a touch of weathered redness on the cheeks and nose, cooler under the hood
    red = nb.mul(nb.smooth(nb.noise(P, 18.0, 3.0), 0.45, 0.7), nb.smooth(Z, COLLAR_TOP + 0.02, COLLAR_TOP + 0.08))
    col = nb.mixc(nb.mul(red, 0.12), col, (0.55, 0.25, 0.2))
    # hands: a little grime in the creases
    hand = nb.smooth(Z, 1.2, 1.15)
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.012, samples=12)), 1.6))
    col = nb.mixc(nb.mul(nb.mul(g, hand), 0.35), col, (0.16, 0.11, 0.08))
    # face: a little baked shading so it still reads with flat lighting (Low has no AO and no grade):
    # cavities (eye sockets, nostrils, lip and ear creases) a warm darker tone, broad occlusion under the
    # brow, nose and jaw softer still, and the whole face a touch deeper in tone
    face = nb.smooth(Z, COLLAR_TOP - 0.06, COLLAR_TOP - 0.02)
    cav = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.012, samples=16)), 1.4))
    broad = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.045, samples=16)), 1.1))
    col = nb.mixc(nb.mul(face, 0.1), col, nb.mulc(col, (0.78, 0.66, 0.6)))
    col = nb.mixc(nb.mul(nb.mul(broad, face), 0.3), col, nb.mulc(col, (0.62, 0.5, 0.45)))
    col = nb.mixc(nb.mul(nb.mul(cav, face), 0.45), col, nb.mulc(col, (0.45, 0.32, 0.28)))
    rough = nb.clamp01(nb.sub(0.62, nb.mul(spec, 0.35)))
    return dict(albedo=col, rough=rough, metal=0.0, normal=nb.tex(SKIN_N, uv, data=True), normal_uv='UVMap',
                normal_strength=0.8, height=None)


def eye_mat(nb):
    col = nb.tex(EYE_T, nb.uv('UVMap'))
    return dict(albedo=nb.mulc(col, (0.85, 0.85, 0.85)), rough=0.12, metal=0.0, height=None)


def fabric(nb, name, scale, strength):
    uv = nb.uv('UVMap', (scale, scale, 1))
    return (nb.tex(os.path.join(PH, f'{name}_diff_2k.jpg'), uv), nb.channel(nb.tex(os.path.join(PH, f'{name}_rough_2k.jpg'), uv, data=True)),
            nb.tex(os.path.join(PH, f'{name}_nor_gl_2k.jpg'), uv, data=True))


def seam(nb, d, w=0.0025, h=0.0006):
    a = nb.abs(d)
    return nb.add(nb.mul(nb.smooth(a, w, w * 0.3), h), nb.mul(nb.smooth(a, w * 0.35, 0.0), -h * 0.8))


def jacket_mat(nb, hood_part=False):
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    AX = nb.abs(X)
    dif, rgh, nrm = fabric(nb, 'caban', 6.0, 1.0)
    lum = nb.gray(nb.lin(nb.channel(dif, 1), 0.02, 0.5, 0.7, 1.3))
    base = (0.018, 0.026, 0.042)                               # dark navy rain shell
    col = nb.mulc(base, lum)
    col = nb.mulc(col, nb.gray(nb.lin(nb.noise(P, 3.0, 3.0), 0.3, 0.7, 0.9, 1.08)))
    # matte waxed cotton: high roughness with a slow, uneven variation (worn wax), never a plastic sheen
    rough = nb.add(0.8, nb.mul(nb.sub(rgh, 0.5), 0.16))
    rough = nb.add(rough, nb.mul(nb.sub(nb.noise(P, 9.0, 3.0), 0.5), 0.12))
    h = None
    if not hood_part:
        # front zip and storm flap, side seams, pockets with flaps, hem band, cuffs
        front = nb.smooth(Y, H['Spine2'].y - 0.02, H['Spine2'].y - 0.06)
        zipz = nb.mul(nb.smooth(Z, HEM_Z - 0.12, HEM_Z - 0.1), nb.smooth(Z, COLLAR_TOP + 0.02, COLLAR_TOP))
        flap = nb.mul(nb.mul(nb.smooth(AX, 0.018, 0.012), front), zipz)
        zl = nb.mul(nb.smooth(nb.abs(nb.sub(X, 0.009)), 0.0016, 0.0006), flap)
        h = nb.add(nb.mul(flap, 0.0025), seam(nb, nb.sub(AX, 0.018)))
        col = nb.mixc(nb.mul(zl, 0.9), col, (0.02, 0.02, 0.022))
        side = seam(nb, nb.sub(Y, H['Spine'].y + 0.01))
        h = nb.add(h, nb.mul(side, nb.smooth(AX, 0.12, 0.15)))
        for sx in (1, -1):
            px = nb.abs(nb.sub(X, 0.1 * sx))
            pz = nb.abs(nb.sub(Z, WAIST_Z - 0.06))
            box = nb.mul(nb.mul(nb.smooth(px, 0.072, 0.066), nb.smooth(pz, 0.022, 0.017)), front)
            edge = nb.sub(box, nb.mul(nb.mul(nb.smooth(px, 0.066, 0.06), nb.smooth(pz, 0.017, 0.012)), front))
            h = nb.add(h, nb.add(nb.mul(box, 0.0025), nb.mul(edge, -0.0012)))
            under = nb.mul(nb.mul(nb.smooth(px, 0.07, 0.05), nb.smooth(nb.abs(nb.sub(Z, WAIST_Z - 0.085)), 0.006, 0.0)), front)
            col = nb.mixc(nb.mul(under, 0.9), col, (0.004, 0.005, 0.008))
        hemb = nb.smooth(Z, HEM_Z - 0.06, HEM_Z - 0.065)
        h = nb.add(h, seam(nb, nb.sub(Z, HEM_Z - 0.065)))
        col = nb.mixc(nb.mul(hemb, 0.2), col, (0.012, 0.018, 0.03))
    else:
        h = seam(nb, X)
    # weather: damp darker shoulders and hood top, salt and grime in folds
    N = nb.normal()
    up = nb.smooth(nb.vm('DOT_PRODUCT', N, (0, 0, 1)), 0.2, 0.8)
    wet = nb.mul(nb.mul(nb.smooth(nb.noise(P, 5.0, 3.0), 0.45, 0.62), up), 0.9)
    col = nb.mixc(nb.mul(wet, 0.25), col, nb.mulc(col, (0.7, 0.72, 0.74)))
    rough = nb.mixf(nb.mul(wet, 0.5), rough, 0.66)
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.05, samples=12)), 1.3))
    col = nb.mixc(nb.mul(g, 0.4), col, (0.01, 0.012, 0.016))
    salt = nb.mul(nb.smooth(nb.noise(P, 28.0, 4.0), 0.68, 0.78), 0.25)
    col = nb.mixc(salt, col, (0.09, 0.095, 0.1))
    return dict(albedo=col, rough=nb.clamp01(rough), metal=0.0, height=h, normal=nrm, normal_uv='UVMap', normal_strength=1.0)


def trousers_mat(nb):
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    dif, rgh, nrm = fabric(nb, 'denim_fabric', 6.0, 1.0)
    lum = nb.gray(nb.lin(nb.channel(dif, 1), 0.05, 0.6, 0.6, 1.45))
    col = nb.mulc((0.085, 0.078, 0.06), lum)                   # dark olive-brown canvas work trousers
    rough = nb.add(0.74, nb.mul(nb.sub(rgh, 0.5), 0.15))
    knee = nb.mul(nb.smooth(nb.abs(nb.sub(Z, H['LeftLeg'].z)), 0.09, 0.03), nb.smooth(Y, -0.0, -0.06))
    col = nb.mixc(nb.mul(knee, 0.45), col, (0.085, 0.078, 0.065))
    low = nb.smooth(Z, 0.32, 0.14)
    mud = nb.mul(low, nb.smooth(nb.noise(P, 14.0, 5.0), 0.55, 0.7))
    col = nb.mixc(nb.mul(mud, 0.7), col, (0.11, 0.088, 0.06))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.05, samples=12)), 1.3))
    col = nb.mixc(nb.mul(g, 0.45), col, (0.012, 0.012, 0.012))
    return dict(albedo=col, rough=rough, metal=0.0, height=None, normal=nrm, normal_uv='UVMap', normal_strength=1.0)


def boots_mat(nb):
    """Brown leather work boots: lacing up the front, eyelets, a stitched welt and a dark lugged rubber sole."""
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    AX = nb.abs(X)
    cx, ay = abs(BOOTC['Left'][0]), BOOTC['Left'][1]
    XL = nb.sub(AX, cx)                                         # across the foot, 0 on its centre line
    leather = nb.mulc((0.05, 0.028, 0.014), nb.gray(nb.lin(nb.noise(P, 40.0, 4.0), 0.3, 0.7, 0.8, 1.15)))
    col = nb.mixc(nb.mul(nb.smooth(nb.noise(P, 7.0, 3.0), 0.5, 0.75), 0.5), leather, (0.045, 0.026, 0.016))
    rough = nb.add(0.5, nb.mul(nb.noise(P, 12.0), 0.15))
    # creases over the toe joint
    crease = nb.mul(nb.smooth(nb.abs(nb.sub(Y, BOOTC['Left'][3] + 0.085)), 0.03, 0.0), nb.smooth(Z, 0.04, 0.08))
    h = nb.mul(nb.mul(crease, nb.m('SINE', nb.mul(nb.add(Y, nb.mul(XL, 0.3)), 2 * math.pi / 0.011))), 0.0008)
    # lacing: tongue strip up the front of the shaft and instep, crossed laces, eyelets on both edges
    front = nb.smooth(Y, ay - 0.01, ay - 0.035)
    zone = nb.mul(nb.mul(nb.smooth(nb.abs(XL), 0.026, 0.02), front), nb.mul(nb.smooth(Z, 0.065, 0.08), nb.smooth(Z, BOOT_TOP - 0.004, BOOT_TOP - 0.012)))
    col = nb.mixc(nb.mul(zone, 0.6), col, (0.035, 0.02, 0.012))
    l1 = nb.smooth(nb.m('SINE', nb.mul(nb.add(Z, nb.mul(XL, 0.75)), 2 * math.pi / 0.017)), 0.55, 0.85)
    l2 = nb.smooth(nb.m('SINE', nb.mul(nb.sub(Z, nb.mul(XL, 0.75)), 2 * math.pi / 0.017)), 0.55, 0.85)
    lace = nb.mul(nb.clamp01(nb.add(l1, l2)), nb.mul(zone, nb.smooth(nb.abs(XL), 0.019, 0.015)))
    col = nb.mixc(lace, col, (0.11, 0.085, 0.05))               # waxed tan laces
    rough = nb.mixf(lace, rough, 0.6)
    eye_ = nb.mul(nb.mul(nb.smooth(nb.abs(nb.sub(nb.abs(XL), 0.021)), 0.004, 0.002), zone),
                  nb.smooth(nb.m('SINE', nb.mul(Z, 2 * math.pi / 0.017)), 0.6, 0.9))
    col = nb.mixc(eye_, col, (0.12, 0.11, 0.09))
    h = nb.add(h, nb.add(nb.mul(lace, 0.0012), nb.mul(eye_, 0.0008)))
    # stitched welt above the sole, the sole itself with lugs on the edge
    welt = nb.smooth(nb.abs(nb.sub(Z, 0.031)), 0.005, 0.002)
    col = nb.mixc(nb.mul(welt, 0.7), col, (0.03, 0.02, 0.012))
    stitch = nb.mul(nb.smooth(nb.abs(nb.sub(Z, 0.032)), 0.0012, 0.0004), nb.smooth(nb.m('SINE', nb.mul(nb.add(X, Y), 2 * math.pi / 0.006)), 0.0, 0.5))
    col = nb.mixc(stitch, col, (0.13, 0.1, 0.06))
    sole = nb.smooth(Z, 0.027, 0.024)
    col = nb.mixc(sole, col, nb.mulc((0.018, 0.017, 0.016), nb.gray(nb.lin(nb.noise(P, 30.0), 0.3, 0.7, 0.8, 1.2))))
    rough = nb.mixf(sole, rough, 0.85)
    lug = nb.mul(nb.smooth(Z, 0.02, 0.012), nb.m('SINE', nb.mul(nb.add(Y, nb.mul(X, 0.5)), 2 * math.pi / 0.012)))
    h = nb.add(h, nb.mul(lug, 0.0016))
    # wear: dusty sand in the welt and on the toes, scuffs
    mz = nb.add(Z, nb.mul(nb.sub(nb.noise(P, 12.0, 4.0), 0.5), 0.04))
    dust = nb.mul(nb.smooth(mz, 0.07, 0.03), 0.6)
    col = nb.mixc(dust, col, (0.16, 0.13, 0.095))
    rough = nb.mixf(dust, rough, 0.9)
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.03, samples=8)), 1.3))
    col = nb.mixc(nb.mul(g, 0.5), col, (0.01, 0.008, 0.006))
    return dict(albedo=col, rough=rough, metal=0.0, height=h)


def lining_mat(nb):
    """Grey fleece inside the hood and collar."""
    P = nb.coord('Object')
    col = nb.mulc((0.16, 0.16, 0.15), nb.gray(nb.lin(nb.noise(P, 220.0, 2.0), 0.3, 0.7, 0.75, 1.15)))
    g = nb.clamp01(nb.mul(nb.sub(1.0, nb.ao(0.04, samples=8)), 1.2))
    col = nb.mixc(nb.mul(g, 0.5), col, (0.03, 0.03, 0.03))
    return dict(albedo=col, rough=0.9, metal=0.0, height=nb.mul(nb.noise(P, 400.0, 2.0), 0.0003))


def cord_mat(nb):
    P = nb.coord('Object')
    X, Y, Z = nb.xyz(P)
    col = nb.mulc((0.12, 0.12, 0.11), nb.gray(nb.lin(nb.m('SINE', nb.mul(nb.add(Z, nb.mul(X, 3.0)), 2 * math.pi / 0.003)), -1.0, 1.0, 0.8, 1.1)))
    tip = nb.smooth(Z, NECK_Z - 0.115, NECK_Z - 0.105)
    col = nb.mixc(tip, col, (0.02, 0.02, 0.02))
    return dict(albedo=col, rough=0.7, metal=0.0, height=None)


M = {
    'skin': proc_material('A_skin', skin_mat), 'eyes': proc_material('A_eyes', eye_mat),
    'jacket': proc_material('A_jacket', jacket_mat), 'collar': proc_material('A_collar', lambda nb: jacket_mat(nb, True)), 'hood': proc_material('A_hood', lambda nb: jacket_mat(nb, True)),
    'trousers': proc_material('A_trousers', trousers_mat), 'boots': proc_material('A_boots', boots_mat),
    'lining': proc_material('A_lining', lining_mat), 'cord': proc_material('A_cord', cord_mat),
}
for ob, k in ((body, 'skin'), (eyes, 'eyes'), (jacket, 'jacket'), (collar, 'collar'), (hood, 'hood'), (trousers, 'trousers'), (boots, 'boots'),
              (hood_lin, 'lining'), (collar_lin, 'lining'), (cords, 'cord')):
    ob.data.materials.clear()
    ob.data.materials.append(M[k])
    for p in ob.data.polygons:
        p.material_index = 0

# ---------------------------------------------------------------- one atlas: MakeHuman UV islands, re-packed
OPAQUE = [body, eyes, jacket, collar, hood, trousers, boots, hood_lin, collar_lin, cords]
BOOST = {'skin': 2.6, 'eyes': 1.6, 'jacket': 1.0, 'collar': 1.0, 'hood': 1.15, 'trousers': 0.8, 'boots': 1.0,
         'hood_lining': 0.5, 'collar_lining': 0.5, 'cords': 0.6}
for ob in OPAQUE:
    uvs = ob.data.uv_layers
    src = uvs.get('UVMap') or uvs[0]
    src.name = 'UVMap'
    at = uvs.new(name='atlas')
    at.active = True
    at.active_render = True
set_active(OPAQUE[0], OPAQUE[1:])
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.select_all(action='SELECT')
bpy.ops.uv.average_islands_scale()
bpy.ops.object.mode_set(mode='OBJECT')
for ob in OPAQUE:
    k = BOOST[ob.name]
    for l in ob.data.uv_layers['atlas'].data:
        l.uv = l.uv * k


def split_long_islands(objs, layer='atlas'):
    """Long thin islands (the rims of hems and cuffs, cords) set the packer's scale: one strip as long as
    the atlas leaves most of it empty. Cut each into pieces along its main axis so everything packs tighter."""
    islands = []
    for ob in objs:
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        uvl = bm.loops.layers.uv[layer]
        bm.faces.ensure_lookup_table()
        par = list(range(len(bm.faces)))

        def find(i):
            while par[i] != i:
                par[i] = par[par[i]]
                i = par[i]
            return i
        for e in bm.edges:
            lf = e.link_faces
            if len(lf) != 2:
                continue
            f0, f1 = lf
            ok = True
            for v in e.verts:
                u0 = next(l[uvl].uv for l in f0.loops if l.vert == v)
                u1 = next(l[uvl].uv for l in f1.loops if l.vert == v)
                if (u0 - u1).length > 1e-5:
                    ok = False
            if ok:
                par[find(f0.index)] = find(f1.index)
        groups = {}
        for f in bm.faces:
            groups.setdefault(find(f.index), []).append(f)
        islands.append((ob, bm, uvl, list(groups.values())))
    area = 0.0
    for ob, bm, uvl, gs in islands:
        for f in bm.faces:
            uv = [l[uvl].uv for l in f.loops]
            area += 0.5 * abs(sum(uv[i].x * uv[i - 1].y - uv[i - 1].x * uv[i].y for i in range(len(uv))))
    side = math.sqrt(area)
    cut = 0.0
    for ob, bm, uvl, gs in islands:
        for fs in gs:
            pts = np.array([tuple(l[uvl].uv) for f in fs for l in f.loops])
            c = pts.mean(0)
            _, _, vt = np.linalg.svd(pts - c, full_matrices=False)
            ax = vt[0]
            pr = (pts - c) @ ax
            L = pr.max() - pr.min()
            pw = (pts - c) @ vt[1]
            Wd = pw.max() - pw.min()
            if ob.name in ('skin', 'eyes') or L < 0.3 * side or L < 5.0 * Wd:   # only long thin strips
                continue
            nbin = int(math.ceil(L / (0.12 * side)))
            for f in fs:
                fc = np.mean([tuple(l[uvl].uv) for l in f.loops], 0)
                k = min(nbin - 1, int((float((fc - c) @ ax) - pr.min()) / L * nbin))
                for l in f.loops:
                    l[uvl].uv = l[uvl].uv + Vector((0.003 * k, 0.0))
            cut += 1
        bm.to_mesh(ob.data)
        bm.free()
    print(f'[atlas] long islands cut into pieces: {cut}', flush=True)


split_long_islands(OPAQUE)
set_active(OPAQUE[0], OPAQUE[1:])
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.select_all(action='SELECT')
try:                     # everything into the 0..1 tile (islands that start elsewhere must not land in other tiles)
    bpy.ops.uv.pack_islands(udim_source='ACTIVE_UDIM', rotate=True, scale=True, margin_method='FRACTION', margin=0.008, shape_method='CONCAVE')
except TypeError:
    bpy.ops.uv.pack_islands(rotate=True, margin=0.008)
bpy.ops.object.mode_set(mode='OBJECT')
lo = min(min(l.uv.x for l in ob.data.uv_layers['atlas'].data) for ob in OPAQUE)
hi = max(max(l.uv.x for l in ob.data.uv_layers['atlas'].data) for ob in OPAQUE)
lo2 = min(min(l.uv.y for l in ob.data.uv_layers['atlas'].data) for ob in OPAQUE)
hi2 = max(max(l.uv.y for l in ob.data.uv_layers['atlas'].data) for ob in OPAQUE)
print(f'[atlas] u {lo:.3f}..{hi:.3f} v {lo2:.3f}..{hi2:.3f}', flush=True)
if lo < -0.001 or lo2 < -0.001 or hi > 1.001 or hi2 > 1.001:      # the packer overshot: fit it back uniformly
    k = 1.0 / max(hi - min(lo, 0), hi2 - min(lo2, 0))
    for ob in OPAQUE:
        for l in ob.data.uv_layers['atlas'].data:
            l.uv = Vector(((l.uv.x - min(lo, 0)) * k, (l.uv.y - min(lo2, 0)) * k))
    print(f'[atlas] refit x{k:.3f}', flush=True)

# bake in the rest pose
rig.data.pose_position = 'REST'
fm = bake_atlas(OPAQUE, 'angler', SIZE, OUT, ao_dist=0.12, ao_samples=32, final_name='angler_mat', unwrap=False, fill=True)
fm.use_backface_culling = False
for ob in OPAQUE:
    uvs = ob.data.uv_layers
    uvs.remove(uvs['UVMap'])
    uvs['atlas'].name = 'UVMap'


# brows and lashes: their own small alpha-tested texture
def alpha_mat(name, png, size=512):
    img = bpy.data.images.load(png)
    img.scale(size, size)
    img.filepath_raw = os.path.join(OUT, f'{name}.png')
    img.file_format = 'PNG'
    img.save()
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    t = nt.nodes.new('ShaderNodeTexImage')
    t.image = img
    nt.links.new(t.outputs['Color'], bsdf.inputs['Base Color'])
    r = nt.nodes.new('ShaderNodeMath')
    r.operation = 'ROUND'
    nt.links.new(t.outputs['Alpha'], r.inputs[0])
    nt.links.new(r.outputs[0], bsdf.inputs['Alpha'])
    bsdf.inputs['Roughness'].default_value = 0.6
    mat.use_backface_culling = False
    try:
        mat.surface_render_method = 'DITHERED'
    except Exception:
        pass
    return mat


for ob, png, nm in ((brows, os.path.join(SYS, 'eyebrows', 'eyebrow001', 'eyebrow001.png'), 'angler_brows'),
                    (lashes, os.path.join(SYS, 'eyelashes', 'eyelashes01', 'eyelashes01.png'), 'angler_lashes')):
    ob.data.materials.clear()
    ob.data.materials.append(alpha_mat(nm, png, 256 if 'lash' in nm else 512))
    while len(ob.data.uv_layers) > 1:
        ob.data.uv_layers.remove(ob.data.uv_layers[-1])
    ob.data.uv_layers[0].name = 'UVMap'

# one skinned mesh
for ob in OPAQUE + [brows, lashes]:
    for m in list(ob.modifiers):
        if m.type != 'ARMATURE':
            ob.modifiers.remove(m)
    for g in list(ob.vertex_groups):     # drop MakeHuman's non-bone groups
        if g.name not in BONES:
            ob.vertex_groups.remove(g)
    set_active(ob)
    try:
        bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
    except RuntimeError as e:
        print('[weights]', ob.name, e)
angler = join(OPAQUE + [brows, lashes], 'angler_body')
for m in [m for m in angler.modifiers if m.type == 'ARMATURE'][1:]:
    angler.modifiers.remove(m)
if not any(m.type == 'ARMATURE' for m in angler.modifiers):
    angler.modifiers.new('rig', 'ARMATURE').object = rig
angler.modifiers[0].object = rig
angler.parent = rig
for g in list(angler.vertex_groups):     # drop MakeHuman's non-bone groups
    if g.name not in BONES:
        angler.vertex_groups.remove(g)
print('[body] tris', sum(len(p.vertices) - 2 for p in angler.data.polygons), flush=True)
rig.data.pose_position = 'POSE'

# ---------------------------------------------------------------- grip sockets and the closed hand
across, along, palm = {}, {}, {}
for s in ('Left', 'Right'):
    al = (H[f'{s}HandMiddle1'] - H[f'{s}Hand']).normalized()
    ac = (H[f'{s}HandIndex1'] - H[f'{s}HandPinky1'])
    ac = (ac - al * ac.dot(al)).normalized()
    pn = al.cross(ac).normalized()
    th = H[f'{s}HandThumb2'] - (H[f'{s}HandIndex1'] + H[f'{s}HandPinky1']) * 0.5
    if pn.dot(th) < 0:
        pn = -pn
    across[s], along[s], palm[s] = ac, al, pn

CURL = {'Index': (62, 88, 55), 'Middle': (66, 92, 55), 'Ring': (70, 92, 55), 'Pinky': (74, 90, 55)}


def curl_rot(s, name):
    """World-space (rest) rotation that folds this finger joint toward the palm."""
    for f, angs in CURL.items():
        if f in name and 'Thumb' not in name:
            a = math.radians(angs[int(name[-1]) - 1])
            R = Matrix.Rotation(a, 3, across[s])
            return R if (R @ along[s]).dot(palm[s]) > 0 else Matrix.Rotation(-a, 3, across[s])
    if 'Thumb' in name:
        k = int(name[-1])
        a = math.radians((18, 28, 30)[k - 1])
        ax = along[s] if k == 1 else across[s]
        R = Matrix.Rotation(a, 3, ax)
        tip = T_[name] - H[name]
        return R if (R @ tip).dot(palm[s]) > 0 else Matrix.Rotation(-a, 3, ax)
    return None


GRIP_AT = {}
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
for s in ('Left', 'Right'):
    k1 = (H[f'{s}HandIndex1'] + H[f'{s}HandPinky1']) * 0.5
    g = k1 - along[s] * 0.012 + palm[s] * 0.03
    GRIP_AT[s] = g
    eb = rig.data.edit_bones.new(f'{s}HandGrip')
    eb.head = g
    eb.tail = g + across[s] * 0.08
    eb.parent = rig.data.edit_bones[f'{s}Hand']
    eb.use_deform = False
    eb.align_roll(palm[s])
bpy.ops.object.mode_set(mode='OBJECT')
BONES = {b.name for b in rig.data.bones}

# ---------------------------------------------------------------- pose solver (world-space specs)
FPS = 30
sc.render.fps = FPS
REST = {b.name: b.matrix_local.copy() for b in rig.data.bones}
PAR = {b.name: (b.parent.name if b.parent else None) for b in rig.data.bones}
DEPTH = {}
for b in rig.data.bones:
    d, p = 0, b.parent
    while p:
        d, p = d + 1, p.parent
    DEPTH[b.name] = d
ORDER = sorted(BONES, key=lambda n: DEPTH[n])
BLEN = {b.name: b.length for b in rig.data.bones}
CHAINS = {'L_arm': ('LeftArm', 'LeftForeArm', 'LeftHand'), 'R_arm': ('RightArm', 'RightForeArm', 'RightHand'),
          'L_leg': ('LeftUpLeg', 'LeftLeg', 'LeftFoot'), 'R_leg': ('RightUpLeg', 'RightLeg', 'RightFoot')}
UPPER = {v[0]: k for k, v in CHAINS.items()}
C3 = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
FIST = {}
for n in ORDER:
    s = 'Left' if n.startswith('Left') else 'Right'
    if any(k in n for k in ('Index', 'Middle', 'Ring', 'Pinky', 'Thumb')):
        R = curl_rot(s, n)
        if R is not None:
            Rr = REST[n].to_3x3()
            FIST[n] = (Rr.inverted() @ R @ Rr).to_4x4()


def rot3(deg):
    if deg is None:
        return Matrix.Identity(4)
    R = Euler([math.radians(a) for a in deg], 'YXZ').to_matrix()
    return (C3 @ R @ C3.inverted()).to_4x4()


def about(p, R):
    return Matrix.Translation(p) @ R @ Matrix.Translation(-p)


def rotdiff(a, b):
    return a.normalized().rotation_difference(b.normalized()).to_matrix().to_4x4()


def two_bone(S, Tt, a, b, pole):
    d = Tt - S
    dist = min(max(d.length, abs(a - b) + 1e-4), a + b - 1e-4)
    dn = d.normalized()
    p = pole - dn * pole.dot(dn)
    p = p.normalized() if p.length > 1e-6 else Vector((0, 0, 1))
    ca = (a * a + dist * dist - b * b) / (2 * a * dist)
    Aa = math.acos(max(-1.0, min(1.0, ca)))
    return S + dn * (math.cos(Aa) * a) + p * (math.sin(Aa) * a), S + dn * dist


def solve(spec):
    """spec (three.js coords): hips (offset), hips_rot, rot {bone: deg}, ik {chain: dict}, abs {bone: deg}."""
    W, local = {}, {}
    rots, absr, iks = spec.get('rot', {}), spec.get('abs', {}), spec.get('ik', {})
    done = set()
    for n in ORDER:
        if n in done:
            continue
        p = PAR[n]
        F = REST[n] if p is None else W[p] @ (REST[p].inverted() @ REST[n])
        if n == 'Hips':
            hh = F.translation.copy()
            M = Matrix.Translation(B(*spec.get('hips', (0, 0, 0)))) @ about(hh, rot3(spec.get('hips_rot'))) @ F
        elif n in UPPER and UPPER[n] in iks:
            ik = iks[UPPER[n]]
            u, l, e = CHAINS[UPPER[n]]
            S = F.translation.copy()
            a, b = BLEN[u], BLEN[l]
            Tt = B(*ik['target'])
            pole = B(*ik['pole'])
            grip = ik.get('grip')
            gname = e + 'Grip' if grip else None
            Tw = Tt.copy()
            for it in range(5 if grip else 1):
                E, Tc = two_bone(S, Tw, a, b, pole)
                Mu = about(S, rotdiff(F.col[1].xyz, E - S)) @ F
                Fl = Mu @ (REST[u].inverted() @ REST[l])
                El = Fl.translation.copy()
                Ml = about(El, rotdiff(Fl.col[1].xyz, Tc - El)) @ Fl
                Fe = Ml @ (REST[l].inverted() @ REST[e])
                if e in absr:
                    Me = Matrix.Translation(Fe.translation) @ (rot3(absr[e]).to_3x3() @ REST[e].to_3x3()).to_4x4()
                else:
                    Me = Fe @ rot3(ik['hand_rot']) if ik.get('hand_rot') else Fe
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
            M = Matrix.Translation(F.translation) @ (rot3(absr[n]).to_3x3() @ REST[n].to_3x3()).to_4x4()
        elif n in FIST:
            M = F @ FIST[n]
        else:
            M = about(F.translation.copy(), rot3(rots.get(n))) @ F
        W[n] = M
        local[n] = F.inverted() @ M
        done.add(n)
    return local


def apply_pose(loc):
    for pb in rig.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        Ml = loc.get(pb.name, Matrix.Identity(4))
        pb.rotation_quaternion = Ml.to_quaternion()
        pb.location = Ml.translation if pb.name == 'Hips' else Vector()


def key_clip(name, frames, pose_fn):
    rig.animation_data_create()
    act = bpy.data.actions.new(name)
    rig.animation_data.action = act
    prev = {}
    for pb in rig.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    for f in range(frames + 1):
        loc = solve(pose_fn(f / FPS))
        for pb in rig.pose.bones:
            Ml = loc.get(pb.name, Matrix.Identity(4))
            q = Ml.to_quaternion()
            if pb.name in prev and prev[pb.name].dot(q) < 0:
                q.negate()
            prev[pb.name] = q
            pb.rotation_quaternion = q
            pb.keyframe_insert('rotation_quaternion', frame=f)
            if pb.name == 'Hips':
                pb.location = Ml.translation
                pb.keyframe_insert('location', frame=f)
    tr = rig.animation_data.nla_tracks.new()
    tr.name = name
    tr.strips.new(name, 0, act)
    rig.animation_data.action = None
    print(f'[clip] {name}: {frames} frames', flush=True)


# ---------------------------------------------------------------- clip helpers (three.js coords)
SH3 = three(H['LeftArm'])
HIP3 = three(H['LeftUpLeg'])
ANK3 = three(H['LeftFoot'])
OLD_SH, OLD_ARM = Vector((0.175, 1.44, -0.035)), 0.545
NEW_ARM = BLEN['LeftArm'] + BLEN['LeftForeArm']
OLD_HIP, OLD_LEG = Vector((0.098, 0.93, 0.0)), 0.84
NEW_LEG = BLEN['LeftUpLeg'] + BLEN['LeftLeg']
KA, KL = NEW_ARM / OLD_ARM, NEW_LEG / OLD_LEG
FOOT_H = ANK3.y                      # ankle above the sole
print('[clip] arm', round(NEW_ARM, 3), 'leg', round(NEW_LEG, 3), 'ankle h', round(FOOT_H, 3), flush=True)


def arm(x, y, z):
    """A hand target written for the old proportions -> this body (relative to the shoulder)."""
    sx = 1 if x >= 0 else -1
    o = Vector((x, y, z)) - Vector((OLD_SH.x * sx, OLD_SH.y, OLD_SH.z))
    return tuple(Vector((SH3.x * sx, SH3.y, SH3.z)) + o * KA)


def leg(x, y, z):
    sx = 1 if x >= 0 else -1
    o = Vector((x, y, z)) - Vector((OLD_HIP.x * sx, OLD_HIP.y, OLD_HIP.z))
    return tuple(Vector((HIP3.x * sx, HIP3.y, HIP3.z)) + o * KL)


HEEL_V = Vector((0, FOOT_H, 0.07))
BALL_V = Vector((0, FOOT_H, -0.14))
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
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return Vector((v.x, v.y * c - v.z * s, v.y * s + v.z * c))


def keyed(keys, t):
    if t <= keys[0][0]:
        return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t <= t1:
            return lerp(v0, v1, sm((t - t0) / (t1 - t0)))
    return keys[-1][1]


def stand_legs(spec, lz=0.0, rz=0.0, lx=None, rx_=None, toe_out=7):
    ik = spec.setdefault('ik', {})
    ab = spec.setdefault('abs', {})
    for sx, z, x, key, foot in ((1, lz, lx, 'L_leg', 'LeftFoot'), (-1, rz, rx_, 'R_leg', 'RightFoot')):
        xx = (x if x is not None else ANK3.x + 0.01) * sx
        ik[key] = dict(target=(xx, ANK3.y, ANK3.z + z), pole=LEG_POLE(sx))
        ab[foot] = (0, toe_out * sx, 0)
    return spec


def hang(sx, w=0.0, swing=0.0, lift=0.0):
    return dict(target=arm(0.235 * sx, 0.875 + 0.004 * math.sin(w) + lift, 0.035 + swing), pole=ARM_POLE(sx))


def idle(t):
    w = 2 * math.pi * t / 4.0
    br = math.sin(2 * w)
    s = dict(hips=(0.012 * math.sin(w), -0.012 + 0.003 * math.sin(2 * w), 0.0), hips_rot=(2, 3 * math.sin(w), -2 * math.sin(w)),
             rot={'Spine': (1.5, 0, 0), 'Spine1': (0.8 * br, -1.0 * math.sin(w), 0), 'Spine2': (-0.8 * br - 1.0, -1.5 * math.sin(w), 0),
                  'Neck': (3, 0, 0), 'Head': (-3 + 3 * math.sin(w * 0.5), 10 * math.sin(w * 0.5 + 1), 1.5 * math.sin(w)),
                  'LeftShoulder': (0, 0, -2 - br), 'RightShoulder': (0, 0, 2 + br)})
    stand_legs(s, lz=0.02, rz=-0.03)
    s['ik']['L_arm'] = hang(1, w, 0.01)
    s['ik']['R_arm'] = hang(-1, w + 1, -0.01)
    return s


def gait(t, T, duty, front, back, lift, pitch_in, pitch_out, drop, bob, sway, lean, arm_amp, run=False):
    s = dict(ik={}, abs={}, rot={})
    for sx, off, key, foot in ((1, 0.0, 'L_leg', 'LeftFoot'), (-1, 0.5, 'R_leg', 'RightFoot')):
        ph = (t / T + off) % 1.0
        x = (ANK3.x + 0.005) * sx

        def stance(u):
            zf = front + (back - front) * u
            if u < 0.12:
                p = pitch_in * (1 - u / 0.12)
                a = Vector((x, 0, zf - HEEL_V.z)) + rx(HEEL_V, p)
            elif u < 0.5:
                p, a = 0.0, Vector((x, FOOT_H, zf))
            else:
                p = pitch_out * ((u - 0.5) / 0.5) ** 1.3
                a = Vector((x, 0, zf - BALL_V.z)) + rx(BALL_V, p)
            return a, p
        if ph < duty:
            a, p = stance(ph / duty)
        else:
            u = (ph - duty) / (1 - duty)
            a0, p0 = stance(1.0)
            a1, p1 = stance(0.0)
            z = lerp(a0.z, a1.z, sm(u))
            y = lerp(a0.y, a1.y, u) + lift * math.sin(math.pi * min(1.0, u * 1.1)) * (1.1 - 0.25 * u)
            a = Vector((x, y, z))
            p = lerp(p0, p1, sm(min(1.0, u * 1.4)))
        s['ik'][key] = dict(target=tuple(a), pole=LEG_POLE(sx))
        s['abs'][foot] = (p, 5 * sx, 0)
    ph = t / T
    c2 = math.cos(2 * math.pi * ph)
    s['hips'] = (sway * math.sin(2 * math.pi * (ph - 0.05)), -drop + bob * (1 - math.cos(4 * math.pi * (ph - duty * 0.5 + 0.25))) / 2, 0)
    s['hips_rot'] = (lean, -7 * c2, 3 * math.sin(2 * math.pi * ph))
    s['rot'] = {'Spine': (lean * 0.4, 3 * c2, 0), 'Spine1': (lean * 0.3, 4 * c2, 0),
                'Spine2': (-lean * 0.2, 6 * c2, -2 * math.sin(2 * math.pi * ph)),
                'Neck': (-lean * 0.4, -4 * c2, 0), 'Head': (-lean * 0.5, -4 * c2, 0)}
    for sx, key, sh in ((1, 'L_arm', 'LeftShoulder'), (-1, 'R_arm', 'RightShoulder')):
        # arms swing opposite to the legs with a little follow-through (phase lag), elbows bend on the forward swing
        sw = -math.cos(2 * math.pi * (ph - 0.06)) * sx
        if run:
            tgt = arm(0.19 * sx, 1.0 + 0.09 * max(0, sw) - 0.02 * max(0, -sw), 0.06 + arm_amp * sw)
            pole = (0.5 * sx, -0.7, -1.3)
        else:
            tgt = arm(0.225 * sx, 0.885 + 0.045 * max(0, sw) ** 1.5, 0.035 + arm_amp * sw)
            pole = ARM_POLE(sx)
        s['ik'][key] = dict(target=tgt, pole=pole)
        s['rot'][sh] = (0, 0, (-2 - 2 * max(0, sw)) * sx)
    return s


WALK_T, WALK_V = 1.0, 1.35
RUN_T, RUN_V = 0.7, 4.0         # the game's walking pace (4 m/s) is a jog: this clip at timeScale 1


def walk(t):
    return gait(t, WALK_T, 0.6, 0.29, 0.29 - WALK_V * WALK_T * 0.6, 0.075, -16, 40, 0.025, 0.02, 0.018, 3, 0.19)


def run(t):
    return gait(t, RUN_T, 0.3, 0.3, 0.3 - RUN_V * RUN_T * 0.3, 0.2, -8, 46, 0.06, 0.03, 0.012, 9, 0.21, run=True)


SEAT_CONTACT = 0.78
SIT = {'hips': (0.0, -0.08, -0.02)}
# skiff (measured in the game): seat contact 0.407 and floor 0.06 above the boat origin, so the floor is
# 0.347 below the seat contact. The sit clips put the lowest point of both boot soles flat on it, 4 mm into
# it so no gap can open from any angle (solved below against the posed mesh, not guessed from the bones).
FLOOR_SIT = SEAT_CONTACT - 0.347 - 0.004
FOOT_ADJ = {'Left': 0.0, 'Right': 0.0}
TILLER = (-0.27, SEAT_CONTACT + (0.666 - 0.407), 0.11)


def sit_base(t, w):
    br = math.sin(2 * w)
    s = dict(hips=SIT['hips'], hips_rot=(-4, 0, 0),
             rot={'Spine': (14, 0, 0), 'Spine1': (7 + 0.6 * br, 0, 0), 'Spine2': (3 - 0.6 * br, 0, 0), 'Neck': (4, 0, 0),
                  'Head': (-8 + 2 * math.sin(w * 0.5), 9 * math.sin(w * 0.5 + 0.7), 0),
                  'LeftShoulder': (0, 0, -3), 'RightShoulder': (0, 0, 3)}, ik={}, abs={})
    for sx, key, foot in ((1, 'L_leg', 'LeftFoot'), (-1, 'R_leg', 'RightFoot')):
        side = 'Left' if sx > 0 else 'Right'
        s['ik'][key] = dict(target=(0.15 * sx, SEAT_CONTACT - 0.347 + FOOT_H + FOOT_ADJ[side], 0.42), pole=(0.25 * sx, 0.8, 1.0))
        s['abs'][foot] = (0, 9 * sx, 0)
    return s


def sit(t):
    w = 2 * math.pi * t / 4.0
    s = sit_base(t, w)
    for sx, key in ((1, 'L_arm'), (-1, 'R_arm')):
        s['ik'][key] = dict(target=(0.14 * sx, SEAT_CONTACT + 0.22 + 0.003 * math.sin(2 * w), 0.25), pole=(0.9 * sx, -0.3, -1.0))
    return s


def sit_tiller(t):
    w = 2 * math.pi * t / 4.0
    s = sit_base(t, w)
    s['rot']['Spine1'] = (5, -6, 3)
    s['rot']['Spine2'] = (2, -4, 2)
    s['rot']['Head'] = (-8, 10 + 6 * math.sin(w * 0.5), -2)
    s['ik']['R_arm'] = dict(target=(TILLER[0], TILLER[1] + 0.004 * math.sin(w * 2), TILLER[2]), pole=(-0.6, -0.6, -1.0),
                            grip=True, grip_dir=(0, -0.05, 1))
    s['ik']['L_arm'] = dict(target=(0.14, SEAT_CONTACT + 0.22, 0.25), pole=(0.9, -0.3, -1.0))
    return s


CAST_STANCE = dict(lz=0.13, rz=-0.1)


def cast(t):
    keys_r = [(0.0, (-0.2, 1.12, 0.3)), (0.45, (-0.21, 1.6, -0.03)), (0.6, (-0.18, 1.5, 0.3)), (0.8, (-0.16, 1.25, 0.48)), (1.3, (-0.2, 1.12, 0.3))]
    keys_l = [(0.0, (-0.07, 1.0, 0.2)), (0.45, (-0.11, 1.36, 0.05)), (0.6, (-0.06, 1.22, 0.22)), (0.8, (-0.04, 1.05, 0.32)), (1.3, (-0.07, 1.0, 0.2))]
    keys_b = [(0.0, (0, 0, 0)), (0.45, (-6, -22, 0)), (0.6, (6, 8, 0)), (0.8, (10, 12, 0)), (1.3, (0, 0, 0))]
    b = keyed(keys_b, t)
    s = dict(hips=(0, -0.02, 0), hips_rot=(b[0] * 0.3, b[1] * 0.4, 0),
             rot={'Spine1': (b[0] * 0.4, b[1] * 0.3, 0), 'Spine2': (b[0] * 0.3, b[1] * 0.3, 0), 'Head': (-b[0] * 0.6, -b[1] * 0.7, 0)})
    stand_legs(s, **CAST_STANCE)
    s['ik']['R_arm'] = dict(target=arm(*keyed(keys_r, t)), pole=(-0.9, -0.4, -1.0), grip=True)
    s['ik']['L_arm'] = dict(target=arm(*keyed(keys_l, t)), pole=(0.9, -0.6, -1.0), grip=True)
    return s


def reel(t):
    w = 2 * math.pi * t / 0.8
    s = dict(hips=(0, -0.02, 0), hips_rot=(2, -4, 0), rot={'Spine1': (4, -3, 0), 'Spine2': (2, -3, 0), 'Head': (-4, 6, 0)})
    stand_legs(s, **CAST_STANCE)
    s['ik']['R_arm'] = dict(target=arm(-0.17, 1.13 + 0.004 * math.sin(w), 0.33), pole=(-0.9, -0.4, -1.0), grip=True, grip_dir=(0, 0.45, 1))
    c = Vector(arm(-0.08, 1.08, 0.36))
    s['ik']['L_arm'] = dict(target=tuple(c + Vector((0, 0.045 * math.cos(w), 0.045 * math.sin(w)))), pole=(0.9, -0.6, -1.0), grip=True)
    return s


def chop(t):
    keys_r = [(0.0, (-0.24, 1.05, 0.26)), (0.32, (-0.2, 1.72, -0.1)), (0.42, (-0.1, 1.02, 0.55)), (0.8, (-0.24, 1.05, 0.26))]
    keys_l = [(0.0, (0.26, 1.0, 0.12)), (0.32, (0.3, 1.15, 0.2)), (0.42, (0.22, 0.98, 0.3)), (0.8, (0.26, 1.0, 0.12))]
    keys_b = [(0.0, (0, 0, 0, 0)), (0.32, (-8, -18, 0, 0.0)), (0.42, (20, 6, 0, -0.04)), (0.8, (0, 0, 0, 0))]
    b = keyed(keys_b, t)
    s = dict(hips=(0, -0.02 + b[3], 0), hips_rot=(b[0] * 0.3, b[1] * 0.4, 0),
             rot={'Spine1': (b[0] * 0.4, b[1] * 0.3, 0), 'Spine2': (b[0] * 0.3, b[1] * 0.3, 0), 'Head': (-b[0] * 0.7, -b[1] * 0.6, 0)})
    stand_legs(s, lz=0.16, rz=-0.12)
    s['ik']['R_arm'] = dict(target=arm(*keyed(keys_r, t)), pole=(-0.9, -0.5, -0.8), grip=True)
    s['ik']['L_arm'] = dict(target=arm(*keyed(keys_l, t)), pole=(0.9, -0.6, -1.0))
    return s


# seat contact: lower the pelvis until the trousers touch a bench SEAT_CONTACT above the origin
def seat_low():
    apply_pose(solve(sit(0.0)))
    bpy.context.view_layer.update()
    ev = angler.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = ev.to_mesh()
    hy = H['Hips'].y
    zs = [v.co.z for v in m.vertices if abs(v.co.x) < 0.17 and hy - 0.06 < v.co.y < hy + 0.2 and v.co.z < H['Hips'].z]
    ev.to_mesh_clear()
    return min(zs) if zs else None


# feet planted: the lowest sole point of each boot exactly on the floor, both sit clips, every phase
SOLES = {sd: [v.index for v in angler.data.vertices if v.co.z < 0.03 and (v.co.x > 0) == (sd == 'Left')] for sd in ('Left', 'Right')}


def sole_low(fn, t):
    apply_pose(solve(fn(t)))
    bpy.context.view_layer.update()
    ev = angler.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = ev.to_mesh()
    low = {sd: min(m.vertices[i].co.z for i in idx) for sd, idx in SOLES.items()}
    ev.to_mesh_clear()
    return low


# seat and feet together: lowering the pelvis onto the bench and putting the soles on the floor move
# each other a little (the thighs tilt), so both are corrected in turn until both hold
for it in range(8):
    lowz = seat_low()
    dz = SEAT_CONTACT - lowz
    SIT['hips'] = (SIT['hips'][0], SIT['hips'][1] + dz, SIT['hips'][2])
    low = sole_low(sit, 0.0)
    for sd in ('Left', 'Right'):
        FOOT_ADJ[sd] += FLOOR_SIT - low[sd]
    print('[sit] lowest under the pelvis', round(lowz, 4), 'soles', {k: round(v, 4) for k, v in low.items()}, 'floor', round(FLOOR_SIT, 3),
          'hips', tuple(round(c, 4) for c in SIT['hips']), 'feet', {k: round(v, 4) for k, v in FOOT_ADJ.items()}, flush=True)
    if abs(dz) < 0.0015 and max(abs(FLOOR_SIT - low[sd]) for sd in low) < 0.0015:
        break
print('[sit] seat contact', round(seat_low(), 4), 'want', SEAT_CONTACT, flush=True)
for fn in (sit, sit_tiller):
    for t in (0.0, 1.0, 2.0, 3.0):
        low = sole_low(fn, t)
        print(f'[sit] check {fn.__name__} t={t}: soles', {k: round(v - FLOOR_SIT, 4) for k, v in low.items()}, '(above the floor)', flush=True)

CLIPS = [('idle', 120, idle), ('walk', round(WALK_T * FPS), walk), ('run', round(RUN_T * FPS), run), ('sit', 120, sit),
         ('sit_tiller', 120, sit_tiller), ('cast', 39, cast), ('reel', 24, reel), ('chop', 24, chop)]
for name, n, fn in CLIPS:
    key_clip(name, n, fn)
for pb in rig.pose.bones:
    pb.rotation_quaternion = (1, 0, 0, 0)
    pb.location = (0, 0, 0)

# ---------------------------------------------------------------- export
for o in list(bpy.data.objects):
    if o not in (rig, angler):
        bpy.data.objects.remove(o, do_unlink=True)
raw = os.path.join(OUT, 'angler_raw.glb')
set_active(rig, [angler])
export_glb(raw, [rig, angler], animations=True,
           extra=dict(export_animation_mode='ACTIONS', export_skins=True, export_force_sampling=True,
                      export_optimize_animation_size=True, export_def_bones=False, export_morph=False))
print('[grip] L', tuple(round(c, 4) for c in three(GRIP_AT['Left'])), flush=True)

if PREVIEW:
    for name, t, cam, tgt, lens in (('idle', 0.0, (1.3, -2.4, 1.25), (0, 0, 0.95), 50), ('face', 0.0, (0.35, -0.95, 1.6), (0, 0, 1.58), 85),
                                    ('walk', 0.25, (2.4, -0.7, 1.1), (0, 0, 0.9), 50), ('sit_tiller', 1.0, (1.3, -2.1, 1.2), (0, 0, 0.8), 50),
                                    ('hand', 0.0, (-0.65, -0.95, 1.3), (-0.17, -0.32, 1.1), 85),
                                    ('fist', 0.0, (0.62, -0.5, 0.95), (0.25, -0.04, 0.85), 85)):
        tr = rig.animation_data.nla_tracks.get({'face': 'idle', 'fist': 'idle', 'hand': 'reel'}.get(name, name))
        rig.animation_data.action = tr.strips[0].action
        sc.frame_set(int(t * FPS))
        bakelab.preview(os.path.join(OUT, f'preview_{name}.png'), cam_loc=cam, target=tgt, size=(640, 640), samples=32,
                        lens=lens, sun=(55, 0, 150))
    rig.animation_data.action = None
