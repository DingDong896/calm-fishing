import '../ui/build.css';
import * as THREE from 'three';
import { PLOT, WALL_H, PIECES, STYLES, MATERIALS, SAW, pieceById, pieceCost, styleById } from '../data/buildPieces.js';
import { furnitureById } from '../data/furniture.js';
import { itemById } from '../data/items.js';
import { Structure } from '../home/Structure.js';
import { ROOF_STEP } from '../world/StructureView.js';
import { isWalkable, groundAt } from '../world/walk.js';

/**
 * Free build mode (B outside, on or near the building plot by the cottage).
 *  - Pick a tab (Floors, Walls, Roofs, Fences, Garden, Furniture), a piece and a style.
 *  - Left click places; drag to lay a whole rectangle of floor or roof, or a straight run of wall.
 *  - Right click (or X) takes the piece under the mouse down: all its materials come back.
 *  - R turns roofs, decor and furniture; [ and ] raise or lower a roof level (stack slopes for big gables).
 *  - Right-drag or Q/E turns the camera, WASD slides it around, scroll zooms.
 * Materials come from your bag: order them at the supply board (the button opens it with
 * exactly what's missing in the cart), or saw your wood logs into planks right here.
 * Rules live in home/Structure.js; this file is the hands and eyes.
 */
const TABS = [
  { id: 'floor', name: 'Floors', kinds: ['floor'] },
  { id: 'wall', name: 'Walls', kinds: ['wall'] },
  { id: 'roof', name: 'Roofs', kinds: ['roof'] },
  { id: 'fence', name: 'Fences', kinds: ['fence'] },
  { id: 'decor', name: 'Garden', kinds: ['decor'] },
  { id: 'furn', name: 'Furniture', kinds: [] },
];
const MAX_BATCH = 400;
const GOOD = new THREE.MeshBasicMaterial({ color: '#7fdc9a', transparent: true, opacity: 0.45, depthWrite: false });
const BAD = new THREE.MeshBasicMaterial({ color: '#ff8a7a', transparent: true, opacity: 0.45, depthWrite: false });
const DEL = new THREE.MeshBasicMaterial({ color: '#ff5a4a', transparent: true, opacity: 0.35, depthWrite: false });

function gridTex() {
  const S = 64, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 2; g.strokeRect(1, 1, S - 2, S - 2);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(PLOT.w, PLOT.d);
  return t;
}

export class ConstructMode {
  constructor(game, shore, view) {
    this.game = game;
    this.shore = shore;
    this.view = view;
    this.tab = 'floor';
    this.piece = 'floor';
    this.style = { floor: 'plank', wall: 'wood', roof: 'red', fence: 'picket' };
    this.furn = null;
    this.rot = 0;
    this.lvl = 0;
    this.lvlAuto = true;
    this.showRoofs = false;
    this.focus = new THREE.Vector3(PLOT.x0 + PLOT.w / 2, PLOT.y, PLOT.z0 + PLOT.d / 2);
    this.yaw = 0.6; this.pitch = 0.9; this.dist = 18;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2(9, 9);
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PLOT.y);
    this.hit = null;      // world point under the mouse on the build plane
    this.drag = null;     // { start: hit } while the left button is held

    // the plot outline and grid
    this.overlay = new THREE.Group();
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(PLOT.w, PLOT.d).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: gridTex(), transparent: true, opacity: 0.55, depthWrite: false }));
    grid.position.set(PLOT.x0 + PLOT.w / 2, PLOT.y + 0.015, PLOT.z0 + PLOT.d / 2);
    grid.renderOrder = 2;
    this.overlay.add(grid);
    this.overlay.visible = false;
    game.scene.add(this.overlay);
    this.ghosts = new THREE.Group();
    game.scene.add(this.ghosts);
    this._ghostPool = [];

    this.ui = this._buildUI();
    this._onMove = (e) => {
      this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
      if (this._rdown) {
        this._rdrag += Math.abs(e.movementX) + Math.abs(e.movementY);
        this.yaw -= e.movementX * 0.006;
        this.pitch = THREE.MathUtils.clamp(this.pitch + e.movementY * 0.006, 0.3, 1.45);
      }
    };
    this._onDown = (e) => {
      if (e.target !== game.renderer.domElement || game.screens?.isOpen) return;
      this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
      this._updateHit();
      if (e.button === 0 && this.hit) this.drag = { start: this.hit.clone() };
      if (e.button === 2) { this._rdown = true; this._rdrag = 0; }
    };
    this._onUp = (e) => {
      if (e.button === 0 && this.drag) {
        // use the release point itself (there may not have been a frame since the last move)
        this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
        this._updateHit();
        this._commit(); this.drag = null;
      }
      if (e.button === 2 && this._rdown) { this._rdown = false; if (this._rdrag < 6) this._takeDownHovered(); }
    };
    this._onWheel = (e) => { if (e.target === game.renderer.domElement) this.dist = THREE.MathUtils.clamp(this.dist + e.deltaY * 0.02, 5, 45); };
    this._onContext = (e) => { if (this.active) e.preventDefault(); };
  }

  get S() { return this.game.structure; }

  // ------------------------------------------------------------------ lifecycle
  enter() {
    this.active = true;
    const p = this.shore.player.object.position;
    this.focus.set(THREE.MathUtils.clamp(p.x, PLOT.x0, PLOT.x0 + PLOT.w), PLOT.y, THREE.MathUtils.clamp(p.z, PLOT.z0, PLOT.z0 + PLOT.d));
    this.yaw = this.shore.rig?.yaw != null ? this.shore.rig.yaw + Math.PI : this.yaw;
    this.overlay.visible = true;
    this.ui.root.style.display = 'block';
    this.game.hud.say('');
    this.shore.prompt.hide();
    addEventListener('mousemove', this._onMove);
    addEventListener('mousedown', this._onDown);
    addEventListener('mouseup', this._onUp);
    addEventListener('wheel', this._onWheel, { passive: true });
    addEventListener('contextmenu', this._onContext);
    this._unsubs = [this.S.subscribe(() => this._refresh()), this.game.economy?.subscribe?.(() => this._refresh())].filter(Boolean);
    this._applyRoofs();
    this._refresh();
  }

  exit() {
    this.active = false;
    this.drag = null;
    this.overlay.visible = false;
    this._clearGhosts();
    this.ui.root.style.display = 'none';
    this.view.setRoofsVisible(true);
    removeEventListener('mousemove', this._onMove);
    removeEventListener('mousedown', this._onDown);
    removeEventListener('mouseup', this._onUp);
    removeEventListener('wheel', this._onWheel);
    removeEventListener('contextmenu', this._onContext);
    for (const u of this._unsubs || []) u?.();
  }

  leave() {
    // if you built over where you were standing, step to the nearest open spot
    const p = this.shore.player.object.position;
    if (!isWalkable(p.x, p.z)) {
      search: for (let r = 0.5; r < 12; r += 0.5) for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2, x = p.x + Math.sin(a) * r, z = p.z + Math.cos(a) * r;
        if (isWalkable(x, z)) { p.set(x, groundAt(x, z), z); break search; }
      }
    }
    this.game.setMode('shore'); this.game.hud.say('');
  }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    const { input, camera, screens } = this.game;
    if (!screens?.isOpen) {
      if (input.wasPressed('Escape')) { if (this.drag) this.drag = null; else return this.leave(); }
      if (input.wasPressed('KeyB')) return this.leave();
      if (input.wasPressed('KeyR')) { this.rot = (this.rot + 1) % 4; this._refresh(); }
      if (input.wasPressed('BracketRight')) { this.lvl = Math.min(6, this.lvl + 1); this.lvlAuto = false; this._refresh(); }
      if (input.wasPressed('BracketLeft')) { this.lvl = Math.max(0, this.lvl - 1); this.lvlAuto = this.lvl === 0; this._refresh(); }
      if (input.wasPressed('KeyX') || input.wasPressed('Delete')) this._takeDownHovered();
      if (input.wasPressed('KeyF')) { this.showRoofs = !this.showRoofs; this._applyRoofs(); this._refresh(); }
      if (input.isDown('KeyQ')) this.yaw += dt * 1.6;
      if (input.isDown('KeyE')) this.yaw -= dt * 1.6;
      // WASD slides the camera's focus over the plot (relative to where the camera looks)
      const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)), r = new THREE.Vector3(-f.z, 0, f.x);
      const m = new THREE.Vector3();
      if (input.isDown('KeyW') || input.isDown('ArrowUp')) m.add(f);
      if (input.isDown('KeyS') || input.isDown('ArrowDown')) m.sub(f);
      if (input.isDown('KeyD') || input.isDown('ArrowRight')) m.add(r);
      if (input.isDown('KeyA') || input.isDown('ArrowLeft')) m.sub(r);
      if (m.lengthSq()) this.focus.addScaledVector(m.normalize(), dt * (6 + this.dist * 0.5));
      this.focus.x = THREE.MathUtils.clamp(this.focus.x, PLOT.x0 - 4, PLOT.x0 + PLOT.w + 4);
      this.focus.z = THREE.MathUtils.clamp(this.focus.z, PLOT.z0 - 4, PLOT.z0 + PLOT.d + 4);
    }
    const cp = Math.cos(this.pitch);
    camera.position.set(this.focus.x + Math.sin(this.yaw) * cp * this.dist, this.focus.y + Math.sin(this.pitch) * this.dist, this.focus.z + Math.cos(this.yaw) * cp * this.dist);
    camera.lookAt(this.focus);
    this._updateHit();
    this._updateGhosts();
  }

  _updateHit() {
    this.hit = null;
    if (this.game.screens?.isOpen) return;
    this.raycaster.setFromCamera(this.mouse, this.game.camera);
    const y = this.tab === 'roof' ? PLOT.y + WALL_H + this._levelFor(null) * ROOF_STEP : PLOT.y;
    this.plane.constant = -y;
    const h = this.raycaster.ray.intersectPlane(this.plane, new THREE.Vector3());
    if (h) this.hit = h;
  }

  // ------------------------------------------------------------------ what would be built
  /** Specs for the current tool between the drag start and the mouse (or just under the mouse). */
  _specs() {
    if (!this.hit) return [];
    const def = this.tab === 'furn' ? null : pieceById(this.piece);
    const a = this.drag?.start || this.hit, b = this.hit;
    if (this.tab === 'furn') {
      if (!this.furn) return [];
      const f = furnitureById(this.furn);
      let [w, h] = f.footprint; if (this.rot % 2) [w, h] = [h, w];
      const hx = Math.round((b.x - PLOT.x0) * 2 - w / 2), hz = Math.round((b.z - PLOT.z0) * 2 - h / 2);
      return [{ type: 'furn', furn: this.furn, x: hx, z: hz, rot: this.rot }];
    }
    if (def.kind === 'wall' || def.kind === 'fence') {
      const style = this.style[def.styleOf];
      const va = { x: Math.round(a.x - PLOT.x0), z: Math.round(a.z - PLOT.z0) }, vb = { x: Math.round(b.x - PLOT.x0), z: Math.round(b.z - PLOT.z0) };
      if (!this.drag || (va.x === vb.x && va.z === vb.z)) {
        const e = Structure.worldToEdge(b.x, b.z);
        return e ? [{ type: this.piece, style, ...e }] : [];
      }
      const out = [];
      if (Math.abs(vb.x - va.x) >= Math.abs(vb.z - va.z)) {
        for (let x = Math.min(va.x, vb.x); x < Math.max(va.x, vb.x); x++) out.push({ type: this.piece, style, x, z: va.z, d: 'h' });
      } else {
        for (let z = Math.min(va.z, vb.z); z < Math.max(va.z, vb.z); z++) out.push({ type: this.piece, style, x: va.x, z, d: 'v' });
      }
      return out.filter((e) => Structure.edgeInPlot(e)).slice(0, MAX_BATCH);
    }
    const ca = Structure.worldToCell(a.x, a.z), cb = Structure.worldToCell(b.x, b.z);
    if (!cb) return [];
    const style = def.styleOf ? this.style[def.styleOf] : undefined;
    const area = def.kind === 'floor' || def.kind === 'roof';
    const from = area && ca ? ca : cb;
    const out = [];
    for (let x = Math.min(from.x, cb.x); x <= Math.max(from.x, cb.x); x++) {
      for (let z = Math.min(from.z, cb.z); z <= Math.max(from.z, cb.z); z++) {
        const s = { type: this.piece, style, x, z, rot: this.rot };
        if (def.kind === 'roof') s.lvl = this._levelFor(s);
        out.push(s);
        if (out.length >= MAX_BATCH) return out;
      }
    }
    return out;
  }

  /** Roof level: what you chose with [ ], or (auto) one above a matching slope on the low side. */
  _levelFor(spec) {
    if (!this.lvlAuto || !spec) return this.lvl;
    if (pieceById(this.piece)?.shape !== 'slope') return this.lvl;
    const low = [[0, 1], [1, 0], [0, -1], [-1, 0]][this.rot];
    const n = this.S.at(spec.x + low[0], spec.z + low[1]).roof;
    return n && n.type === 'roof_slope' && (n.rot || 0) === this.rot ? (n.lvl || 0) + 1 : this.lvl;
  }

  // ------------------------------------------------------------------ ghosts
  _ghost(i) {
    let m = this._ghostPool[i];
    if (!m) { m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), GOOD); m.renderOrder = 3; this._ghostPool[i] = m; this.ghosts.add(m); }
    m.visible = true;
    return m;
  }
  _clearGhosts() { for (const g of this._ghostPool) g.visible = false; }

  _updateGhosts() {
    this._clearGhosts();
    if (!this.hit) return;
    const hov = this._hovered();
    let n = 0;
    if (hov && !this.drag) {
      // the piece you'd take down with a right click, outlined in red when nothing new fits here
      const specs = this._specs();
      const fits = specs.length && !this.S.whyNot(specs[0]);
      if (!fits) { this._placeGhost(this._ghost(n++), hov, DEL); }
    }
    let affordable = { ...this.S.materials() };
    for (const s of this._specs()) {
      if (n > 300) break;
      let ok = !this.S.whyNot(s);
      if (ok && s.type !== 'furn') {
        const cost = pieceCost(s.type, s.style);
        ok = Object.entries(cost).every(([k, v]) => (affordable[k] || 0) >= v);
        if (ok) for (const [k, v] of Object.entries(cost)) affordable[k] -= v;
      } else if (ok && s.type === 'furn') ok = (this.game.home?.stored(s.furn) || 0) > 0;
      this._placeGhost(this._ghost(n++), s, ok ? GOOD : BAD);
    }
  }

  _placeGhost(m, p, mat) {
    m.material = mat;
    m.rotation.set(0, 0, 0);
    if (p.type === 'furn') {
      const f = furnitureById(p.furn);
      let [w, h] = f.footprint; if (p.rot % 2) [w, h] = [h, w];
      m.scale.set(w * 0.5, Math.max(0.1, f.height || 0.8), h * 0.5);
      m.position.set(PLOT.x0 + (p.x + w / 2) * 0.5, PLOT.y + m.scale.y / 2, PLOT.z0 + (p.z + h / 2) * 0.5);
      return;
    }
    const def = pieceById(p.type);
    if (def.kind === 'wall' || def.kind === 'fence') {
      const [ax, az, bx, bz] = Structure.edgeEnds(p);
      const H = def.kind === 'fence' ? 1 : def.shape === 'half' ? 1.05 : WALL_H;
      m.scale.set(p.d === 'h' ? 1 : 0.2, H, p.d === 'h' ? 0.2 : 1);
      m.position.set((ax + bx) / 2, PLOT.y + H / 2, (az + bz) / 2);
      return;
    }
    const c = Structure.cellCentre(p.x, p.z);
    if (def.kind === 'roof') {
      const y = PLOT.y + WALL_H + (p.lvl || 0) * ROOF_STEP;
      const h = def.shape === 'flat' ? 0.15 : def.shape === 'peak' ? 1.5 : 1;
      m.scale.set(0.98, h, 0.98); m.position.set(c.x, y + h / 2, c.z);
      if (def.shape === 'slope') { m.scale.y = 0.15; m.position.y = y + 0.5; m.rotation.set(0, (p.rot || 0) * Math.PI / 2, 0); m.rotateX(-Math.PI / 4); m.scale.z = 1.38; }
      return;
    }
    const h = def.kind === 'floor' ? 0.12 : 0.8;
    m.scale.set(0.98, h, 0.98);
    m.position.set(c.x, PLOT.y + h / 2 - (def.kind === 'floor' ? 0.1 : 0), c.z);
  }

  _hovered() {
    if (!this.hit) return null;
    const pref = { floor: ['floor'], wall: ['wall'], roof: ['roof'], fence: ['wall'], decor: ['decor'], furn: ['furn'] }[this.tab];
    // roofs hover at roof height; everything else on the floor plane
    return this.S.pieceAt(this.hit.x, this.hit.z, pref) || null;
  }

  // ------------------------------------------------------------------ doing it
  _commit() {
    const specs = this._specs();
    if (!specs.length) return;
    let built = 0, why = '', missing = {};
    this.S.batch(() => {
      for (const s of specs) {
        const r = this.S.build(s);
        if (r.ok) built++;
        else if (!why) { why = r.why; missing = r.missing || {}; }
        else if (r.missing) for (const [k, v] of Object.entries(r.missing)) missing[k] = Math.max(missing[k] || 0, v);
      }
    });
    if (built) this.game.sfx?.plop?.();
    else this.game.sfx?.nibble?.();
    if (Object.keys(missing).length) {
      // how much would the rest of the batch need?
      const need = {};
      for (const s of specs) if (s.type !== 'furn' && !this.S.whyNot(s)) for (const [k, v] of Object.entries(pieceCost(s.type, s.style))) need[k] = (need[k] || 0) + v;
      this._missing = this.S.missing(need);
    } else this._missing = null;
    this._msg = built ? `Built ${built}${why ? ` · ${why}` : ''}` : why;
    this._refresh();
  }

  _takeDownHovered() {
    const p = this._hovered() || (this.hit && this.S.pieceAt(this.hit.x, this.hit.z));
    if (!p) return;
    if (this.S.takeDown(p.id)) { this.game.sfx?.click?.(); this._msg = 'Taken down · materials back in your bag'; this._refresh(); }
  }

  _applyRoofs() { this.view.setRoofsVisible(this.showRoofs || this.tab === 'roof'); }

  // ------------------------------------------------------------------ UI
  _buildUI() {
    const root = document.createElement('div');
    root.className = 'cb-root';
    root.innerHTML = `
      <div class="cb-top">
        <b class="cb-title">Build</b>
        <div class="cb-tabs">${TABS.map((t) => `<button data-tab="${t.id}">${t.name}</button>`).join('')}</div>
        <div class="cb-mats"></div>
        <button class="cb-btn" data-act="order">Order materials</button>
        <button class="cb-btn" data-act="saw" title="Saw wood logs into planks">Saw logs</button>
        <button class="cb-btn ghost" data-act="roofs">Roofs (F)</button>
        <button class="cb-btn dark" data-act="done">Done (B)</button>
      </div>
      <div class="cb-pieces"></div>
      <div class="cb-styles"></div>
      <div class="cb-hint"></div>`;
    document.body.appendChild(root);
    const stop = (e) => e.stopPropagation();
    root.addEventListener('mousedown', stop); root.addEventListener('mouseup', stop); root.addEventListener('wheel', stop);
    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-tab],[data-act],[data-piece],[data-style],[data-furn]');
      if (!t) return;
      const d = t.dataset;
      if (d.tab) {
        this.tab = d.tab;
        const first = PIECES.find((p) => TABS.find((x) => x.id === d.tab).kinds.includes(p.kind));
        if (first) this.piece = first.id;
        if (d.tab === 'furn') this.furn = this._furnStock()[0]?.id || null;
        this._applyRoofs();
      } else if (d.piece) this.piece = d.piece;
      else if (d.style) this.style[pieceById(this.piece).styleOf] = d.style;
      else if (d.furn) this.furn = d.furn;
      else if (d.act === 'done') return this.leave();
      else if (d.act === 'roofs') { this.showRoofs = !this.showRoofs; this._applyRoofs(); }
      else if (d.act === 'saw') {
        const n = this.S.saw(this.game.economy.inventory.count('wood'));
        this._msg = n ? `Sawed ${n} planks from your logs` : 'No wood logs: chop a tree (E by a tree) or pick up driftwood';
      } else if (d.act === 'order') this._openSupplies(this._missing || {});
      this._refresh();
    });
    return { root, mats: root.querySelector('.cb-mats'), pieces: root.querySelector('.cb-pieces'), styles: root.querySelector('.cb-styles'), hint: root.querySelector('.cb-hint') };
  }

  _openSupplies(missing) {
    const scr = this.game.screens.get('supplies');
    if (scr && Object.keys(missing).length) {
      scr.cart = { ...scr.cart };
      for (const [k, v] of Object.entries(missing)) scr.cart[k] = Math.max(scr.cart[k] || 0, v);
    }
    this.game.screens.open('supplies');
  }

  _furnStock() {
    return (this.game.home?.storage() || []).filter(({ id }) => furnitureById(id)?.layer !== 'wall');
  }

  _refresh() {
    if (!this.ui || !this.active) return;
    const { mats, pieces, styles, hint } = this.ui;
    for (const b of this.ui.root.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === this.tab);
    this.ui.root.querySelector('[data-act=roofs]').classList.toggle('on', this.showRoofs || this.tab === 'roof');
    const have = this.S.materials();
    mats.innerHTML = MATERIALS.map((m) => { const it = itemById(m); return `<span class="cb-mat" title="${it?.name}"><i style="background:${it?.color}"></i>${have[m]}<em>${it?.name}</em></span>`; }).join('')
      + `<span class="cb-mat" title="Wood logs: saw into planks (${SAW.logs} log → ${SAW.planks} planks)"><i style="background:#9b6b3f"></i>${this.game.economy.inventory.count('wood')}<em>Logs</em></span>`;

    if (this.tab === 'furn') {
      const stock = this._furnStock();
      pieces.innerHTML = stock.length ? stock.map(({ id, qty }) => `<button data-furn="${id}" class="${this.furn === id ? 'on' : ''}"><b>${furnitureById(id).name}</b><small>${qty} in storage</small></button>`).join('')
        : '<div class="cb-empty">Your furniture storage is empty. Buy furniture at the furniture shop, or pick some up in decorate mode (B inside the cottage).</div>';
      styles.innerHTML = '';
    } else {
      const kinds = TABS.find((t) => t.id === this.tab).kinds;
      pieces.innerHTML = PIECES.filter((p) => kinds.includes(p.kind)).map((p) => {
        const cost = pieceCost(p.id, p.styleOf ? this.style[p.styleOf] : undefined);
        return `<button data-piece="${p.id}" class="${this.piece === p.id ? 'on' : ''}" title="${p.blurb}"><b>${p.name}</b><small>${costText(cost)}</small></button>`;
      }).join('');
      const def = pieceById(this.piece);
      styles.innerHTML = def?.styleOf ? STYLES[def.styleOf].map((s) => `<button data-style="${s.id}" class="${this.style[def.styleOf] === s.id ? 'on' : ''}" title="${s.name}"><i style="background:${s.color}${s.trim ? `;box-shadow:inset 0 -5px 0 ${s.trim}` : ''}"></i>${s.name}</button>`).join('') : '';
    }
    const def = this.tab === 'furn' ? null : pieceById(this.piece);
    const how = this.tab === 'furn' ? 'Click a floor to place · R turn'
      : def.kind === 'wall' || def.kind === 'fence' ? 'Click a grid line, or drag along it for a long wall'
        : def.kind === 'roof' ? `Drag to cover an area · R turn · [ ] roof level: ${this.lvlAuto && def.shape === 'slope' ? 'auto' : this.lvl}`
          : def.kind === 'floor' ? 'Drag to lay a rectangle of floor' : 'Click to place · R turn';
    const miss = this._missing && Object.keys(this._missing).length
      ? ` <button class="cb-btn small" data-act="order">Order what's missing: ${costText(this._missing)}</button>` : '';
    hint.innerHTML = `${this._msg ? `<b>${this._msg}</b> · ` : ''}${how} · right-click or X takes down · right-drag / Q E turn · WASD move · scroll zoom${miss}`;
  }
}

function costText(cost) {
  const e = Object.entries(cost);
  return e.length ? e.map(([k, v]) => `${v} ${(itemById(k)?.name || k).toLowerCase()}`).join(', ') : 'free';
}
