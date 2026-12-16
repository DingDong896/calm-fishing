"""Builds the three boat hulls with boatlab.py (run inside Blender via exec)."""
import os
exec(open(os.path.join(os.getcwd(), 'tools', 'blender', 'boatlab.py')).read())  # run from the project folder

SPECS = {
  'skiff':   dict(L=4.0, W=1.6,  top=0.36, keel=-0.40, rise=0.13, deck=0.05, flare=0.8,  chine=0.6,  bands=[(0.22, 0.30)], thick=0.035),
  'runner':  dict(L=5.2, W=1.95, top=0.46, keel=-0.42, rise=0.15, deck=0.10, flare=0.7,  chine=0.5,  bands=[(0.32, 0.38), (0.26, 0.29)], thick=0.04),
  'cruiser': dict(L=6.8, W=2.5,  top=0.62, keel=-0.47, rise=0.14, deck=0.15, flare=0.72, chine=0.55, bands=[(0.38, 0.50), (0.30, 0.33)], thick=0.045),
}

def hull_for(id):
    s = SPECS[id]; L, hw = s['L'], s['W'] / 2
    beam = [(0, hw * 0.9), (0.3, hw), (0.55, hw * 0.98), (0.75, hw * 0.82), (0.9, hw * 0.45), (1.0, 0.0)]
    sheer = [(0, s['top'] - 0.01), (0.5, s['top']), (0.8, s['top'] + s['rise'] * 0.35), (1.0, s['top'] + s['rise'])]
    keel = [(0, s['keel'] + 0.06), (0.25, s['keel']), (0.65, s['keel']), (0.88, s['keel'] + 0.2), (1.0, s['top'] + s['rise'] - 0.12)]
    return Hull(L, beam, sheer, keel, flare=s['flare'], chine=s['chine'])

def make(id):
    s = SPECS[id]; h = hull_for(id)
    objs = {'hull': build_shell(f'{id}_hull', h, rows=64, thick=s['thick'])}
    objs['transom'] = build_transom(f'{id}_transom', h, thick=s['thick'])
    for k, (a, b) in enumerate(s['bands']): objs[f'band{k}'] = build_band(f'{id}_band{k}', h, a, b)
    objs['rail'] = build_rail(f'{id}_rail', h, r=0.035 if id == 'skiff' else 0.03)
    objs['deck'] = build_deck(f'{id}_deck', h, s['deck'], inset=s['thick'] + 0.01)
    return objs

COLS = {'hull': ('bl_hull', (0.95, 0.93, 0.88), 0.25), 'transom': ('bl_hull', (0.95, 0.93, 0.88), 0.25),
        'band0': ('bl_trim0', (0.18, 0.43, 0.55), 0.4), 'band1': ('bl_trim1', (0.95, 0.8, 0.3), 0.4),
        'rail': ('bl_rail', (0.72, 0.54, 0.35), 0.5), 'deck': ('bl_deck', (0.76, 0.6, 0.4), 0.8)}
OFF = {'skiff': 0, 'runner': 3, 'cruiser': 6.5}
ALL = []
for id in SPECS:
    for key, o in make(id).items():
        n, rgb, r = COLS[key]; color(o, n, rgb, r); o.location = (OFF[id] - 10, -40, 1); ALL.append(o.name)
print(ALL)
