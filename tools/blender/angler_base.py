"""
Angler, stage 1: the human base made with MPFB (MakeHuman for Blender) from CC0 MakeHuman assets.

Run headless with an isolated Blender user setup, so MPFB only lives in assets_src/blender_user:
    BLENDER_USER_RESOURCES=assets_src/blender_user/resources  BLENDER_USER_CONFIG=assets_src/blender_user/config
    BLENDER_USER_SCRIPTS=assets_src/blender_user/scripts      BLENDER_USER_EXTENSIONS=assets_src/blender_user/extensions
    "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup --python tools/blender/angler_base.py
(MPFB 2.0.18 extracted into assets_src/blender_user/extensions/user_default/mpfb.)

Inputs (CC0, extracted under assets_src/):
  dl_mh_system/x   makehuman_system_assets_cc0.zip   eyes (high-poly, brown), eyebrow001, eyelashes01
  dl_mh_skins02/x  skins02_cc0.zip                   mindfront_aksel_skin (diffuse, normal, specular)
Output: assets_src/angler_real/base.blend  (body without helpers, mixamo-named rig, eyes, brows, lashes)
"""
import bpy, addon_utils, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
A = os.path.join(ROOT, 'assets_src')
SYS = os.path.join(A, 'dl_mh_system', 'x')
OUT = os.path.join(A, 'angler_real')
os.makedirs(OUT, exist_ok=True)

addon_utils.enable('bl_ext.user_default.mpfb', default_set=True)
from bl_ext.user_default.mpfb.services.humanservice import HumanService
from bl_ext.user_default.mpfb.services.targetservice import TargetService

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

macro = TargetService.get_default_macro_info_dict()
macro.update(gender=0.62, age=0.62, muscle=0.55, weight=0.56, proportions=0.6, height=0.5)
macro['race'] = {'asian': 0.0, 'caucasian': 1.0, 'african': 0.0}
body = HumanService.create_human(mask_helpers=True, detailed_helpers=True, extra_vertex_groups=True,
                                 feet_on_ground=True, scale=0.1, macro_detail_dict=macro)
body.name = 'body'
rig = HumanService.add_builtin_rig(body, 'mixamo', import_weights=True)
rig.name = 'rig'

assets = [
    (os.path.join(SYS, 'eyes', 'high-poly', 'high-poly.mhclo'), 'Eyes'),
    (os.path.join(SYS, 'eyebrows', 'eyebrow001', 'eyebrow001.mhclo'), 'Eyebrows'),
    (os.path.join(SYS, 'eyelashes', 'eyelashes01', 'eyelashes01.mhclo'), 'Eyelashes'),
]
for path, kind in assets:
    ob = HumanService.add_mhclo_asset(path, body, asset_type=kind, subdiv_levels=0, material_type='MAKESKIN')
    print('[asset]', kind, ob and ob.name, ob and len(ob.data.vertices))

# apply the helper mask so only the visible body remains (vertex groups stay)
bpy.context.view_layer.objects.active = body
if body.data.shape_keys:
    bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
for m in list(body.modifiers):
    if m.type == 'MASK':
        bpy.ops.object.modifier_apply(modifier=m.name)
for o in bpy.data.objects:
    print('[obj]', o.name, o.type, o.parent and o.parent.name, len(o.data.vertices) if o.type == 'MESH' else '',
          [m.type for m in o.modifiers] if o.type == 'MESH' else '')
print('[dims]', tuple(round(v, 3) for v in body.dimensions))
for b in rig.data.bones:
    if not any(k in b.name for k in ('Index', 'Middle', 'Ring', 'Pinky', 'Thumb')):
        print('[bone]', b.name, tuple(round(v, 3) for v in b.head_local), tuple(round(v, 3) for v in b.tail_local))
print('[vgroups]', [g.name for g in body.vertex_groups if not g.name.startswith(('helper', 'joint', 'mixamorig'))])
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'base.blend'))
print('[saved]')
