import * as THREE from 'three';
import { Home } from '../home/Home.js';
import { furnitureById } from '../data/furniture.js';
import { createFurnitureModel } from '../home/furnitureModels.js';
import { HOUSE } from '../world/houseSpot.js';
import { GRID, INTERIOR } from '../world/House.js';

/**
 * Build mode (press B inside the cottage): decorate on the 12 x 10 grid.
 *  - Pick something from the bar along the bottom (your storage), then move the
 *    mouse over the floor: the preview turns green where it fits, red where it doesn't.
 *  - Click to place. R rotates. Wall items snap to the nearest free wall spot.
 *  - With nothing picked, click a placed item to move it; X or Delete puts the hovered item away.
 *  - Drag to orbit the camera, scroll to zoom. Esc cancels the pick, or leaves build mode.
 * All rules come from game.home (Home.canPlace etc); this file is just the hands and eyes.
 */
const GHOST_OK = new THREE.MeshStandardMaterial({ color: '#7fdc9a', emissive: '#2f8f5a', emissiveIntensity: 0.4, transparent: true, opacity: 0.6, depthWrite: false });
const GHOST_BAD = new THREE.MeshStandardMaterial({ color: '#ff8a7a', emissive: '#a0302a', emissiveIntensity: 0.4, transparent: true, opacity: 0.55, depthWrite: false });

function gridTexture() {
  const S = 64, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 2; g.strokeRect(1, 1, S - 2, S - 2);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(GRID.w, GRID.h);
  return t;
}

export class BuildMode {
  constructor(game, shore, view) {
    this.game = game;
    this.shore = shore;
    this.view = view;
    this.house = game.world.house;
    this.home = game.home;

    // grid overlay, doorway marker and hover square (house-local space)
    this.overlay = new THREE.Group();
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(INTERIOR.w, INTERIOR.d).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: gridTexture(), transparent: true, depthWrite: false }));
    grid.position.y = 0.03;
    const door = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffd86b', transparent: true, opacity: 0.25, depthWrite: false }));
    door.position.set(0, 0.031, INTERIOR.d / 2 - 0.5);
    this.hover = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.25, depthWrite: false }));
    this.hover.position.y = 0.032;
    this.overlay.add(grid, door, this.hover);
    this.overlay.visible = false;
    this.house.furniture.add(this.overlay);

    this.ghost = null;
    this.sel = null;        // { id, uid? } what's in hand
    this.rot = 0;
    this.cell = null;
    this.yaw = 0.0; this.pitch = 0.95; this.dist = 9;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2(9, 9);
    this.floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -HOUSE.floorY);

    this._bar = this._buildBar();
    this._onMove = (e) => { this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); if (this._down) { this._dragDist += Math.abs(e.movementX) + Math.abs(e.movementY); if (this._dragDist > 6) { this.yaw -= e.movementX * 0.006; this.pitch = THREE.MathUtils.clamp(this.pitch + e.movementY * 0.006, 0.35, 1.45); } } };
    this._onDown = (e) => { if (e.button === 0 && e.target === game.renderer.domElement) { this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); this._down = true; this._dragDist = 0; } };
    this._onUp = (e) => {
      if (this._down && e.button === 0 && this._dragDist <= 6) {
        // use the click's own position (and refresh the cell under it) so a click without a prior move still lands right
        this.mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
        this._updateCell();
        this._click();
      }
      this._down = false;
    };
    this._onWheel = (e) => { if (e.target === game.renderer.domElement) this.dist = THREE.MathUtils.clamp(this.dist + e.deltaY * 0.006, 4, 14); };
    this._onContext = (e) => { if (this.active) { e.preventDefault(); this._cancel(); } };
  }

  // ------------------------------------------------------------------ mode lifecycle
  enter() {
    this.active = true;
    this.house.setCutaway(true); // roof off, low walls: see in from above while you decorate
    this.overlay.visible = true;
    this._bar.root.style.display = 'block';
    this.game.hud.say('');
    this.shore.prompt.hide();
    addEventListener('mousemove', this._onMove);
    addEventListener('mousedown', this._onDown);
    addEventListener('mouseup', this._onUp);
    addEventListener('wheel', this._onWheel, { passive: true });
    addEventListener('contextmenu', this._onContext);
    this._unsub = this.home.subscribe(() => this._refreshBar());
    this._refreshBar();
  }

  exit() {
    this.active = false;
    this.house.setCutaway(false); // the roof comes back
    this._cancel();
    this.overlay.visible = false;
    this._bar.root.style.display = 'none';
    this.game.scene.remove(this.shore.player.object);
    removeEventListener('mousemove', this._onMove);
    removeEventListener('mousedown', this._onDown);
    removeEventListener('mouseup', this._onUp);
    removeEventListener('wheel', this._onWheel);
    removeEventListener('contextmenu', this._onContext);
    this._unsub?.();
  }

  leave() { this.game.setMode('shore'); this.game.hud.say('Hold Space to cast'); }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    const { input, camera, screens } = this.game;
    // keyboard (screens such as the furniture shop block input while open)
    if (input.wasPressed('Escape')) { if (this.sel) this._cancel(); else return this.leave(); }
    if (input.wasPressed('KeyB')) return this.leave();
    if (input.wasPressed('KeyR') && this.sel) this.rot = (this.rot + 1) % 4;
    if ((input.wasPressed('KeyX') || input.wasPressed('Delete')) && !this.sel) {
      const p = this._placedAtCell(this.cell);
      if (p) { this.home.pickUp(p.uid); this.game.sfx.click(); }
    }

    // camera orbits the middle of the room
    const c = new THREE.Vector3(HOUSE.x, HOUSE.floorY + 0.6, HOUSE.z);
    const cp = Math.cos(this.pitch);
    camera.position.set(c.x + Math.sin(this.yaw) * cp * this.dist, c.y + Math.sin(this.pitch) * this.dist, c.z + Math.cos(this.yaw) * cp * this.dist);
    camera.lookAt(c);
    this.house.setCutaway(true);

    this._updateCell();
    this._updateGhost();
    this._updateHover();
  }

  /** Which floor cell is under the mouse? */
  _updateCell() {
    this.cell = null;
    if (this.game.screens?.isOpen) return;
    this.raycaster.setFromCamera(this.mouse, this.game.camera);
    const hit = this.raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
    if (hit) this.cell = this.house.worldToCell(hit.x, hit.z);
  }

  // ------------------------------------------------------------------ placing
  /** Where the item in hand would go for the current cell: { x, y, rot } (wall items snap). */
  _target() {
    if (!this.sel || !this.cell) return null;
    const f = furnitureById(this.sel.id);
    if (f.layer === 'wall') return this.home.snapWall(this.sel.id, this.cell.x, this.cell.y, this.sel.uid ?? null);
    const [w, h] = this.home.footprint(this.sel.id, this.rot);
    // centre the footprint on the mouse cell, clamped inside the room
    const x = THREE.MathUtils.clamp(this.cell.x - Math.floor((w - 1) / 2), 0, GRID.w - w);
    const y = THREE.MathUtils.clamp(this.cell.y - Math.floor((h - 1) / 2), 0, GRID.h - h);
    return { x, y, rot: this.rot };
  }

  _updateGhost() {
    if (!this.ghost) return;
    const t = this._target();
    this.ghost.visible = !!t;
    if (!t) return;
    const ok = this.home.canPlace(this.sel.id, t.x, t.y, t.rot, this.sel.uid ?? null);
    this.ghost.position.copy(this.view.localCentre(this.sel.id, t.x, t.y, t.rot));
    this.ghost.position.y += 0.01;
    this.ghost.rotation.y = Home.rotationY(t.rot);
    const m = ok ? GHOST_OK : GHOST_BAD;
    if (this.ghost.userData.mat !== m) { this.ghost.traverse((o) => { if (o.isMesh) o.material = m; }); this.ghost.userData.mat = m; }
  }

  _updateHover() {
    const show = !!this.cell && !this.sel;
    this.hover.visible = show;
    if (!show) return;
    const p = this._placedAtCell(this.cell);
    if (p) {
      const [w, h] = this.home.footprint(p.id, p.rot);
      this.hover.scale.set(w * GRID.cell, 1, h * GRID.cell);
      this.hover.position.copy(this.view.localCentre(p.id, p.x, p.y, p.rot)).setY(0.032);
      this.hover.material.color.set('#ffd86b');
    } else {
      this.hover.scale.set(GRID.cell, 1, GRID.cell);
      const l = this.house.cellToLocal(this.cell.x + 0.5, this.cell.y + 0.5);
      this.hover.position.set(l.x, 0.032, l.z);
      this.hover.material.color.set('#ffffff');
    }
  }

  /** The placed item covering a cell, preferring furniture over wall items over rugs. */
  _placedAtCell(cell) {
    if (!cell) return null;
    const order = { object: 0, wall: 1, rug: 2 };
    return this.home.placed()
      .filter((p) => this.home.cells(p.id, p.x, p.y, p.rot).some(([i, j]) => i === cell.x && j === cell.y))
      .sort((a, b) => order[furnitureById(a.id).layer] - order[furnitureById(b.id).layer])[0] || null;
  }

  _pick(id, uid = null, rot = 0) {
    this._cancel();
    this.sel = { id, uid };
    this.rot = rot;
    this.ghost = createFurnitureModel(id, this.home.modelContext());
    this.ghost.traverse((o) => { if (o.isMesh) { o.material = GHOST_OK; o.castShadow = false; } });
    this.ghost.userData.mat = GHOST_OK;
    this.house.furniture.add(this.ghost);
    if (uid != null) this.view.modelFor(uid)?.traverse((o) => { o.visible = o.visible; }); // keep the original visible until moved
    this._refreshBar();
  }

  _cancel() {
    if (this.ghost) { this.house.furniture.remove(this.ghost); this.ghost = null; }
    this.sel = null;
    this._refreshBar?.();
  }

  _click() {
    if (this.game.screens?.isOpen) return;
    if (this.sel) {
      const t = this._target();
      if (!t) return;
      const ok = this.sel.uid != null
        ? this.home.move(this.sel.uid, t.x, t.y, t.rot)
        : this.home.place(this.sel.id, t.x, t.y, t.rot) != null;
      if (ok) {
        this.game.sfx.plop();
        // keep placing the same thing while you still have more of it
        if (this.sel.uid != null || this.home.stored(this.sel.id) < 1) this._cancel();
      } else this.game.sfx.nibble();
    } else {
      const p = this._placedAtCell(this.cell);
      if (p) this._pick(p.id, p.uid, p.rot); // pick it up to move it
    }
  }

  // ------------------------------------------------------------------ the bar
  _buildBar() {
    const root = document.createElement('div');
    root.style.cssText = `position:fixed;left:50%;bottom:14px;transform:translateX(-50%);display:none;z-index:15;
      width:min(900px,94vw);padding:10px 14px 12px;border-radius:18px;background:rgba(251,243,226,.95);
      box-shadow:0 10px 30px rgba(0,0,0,.3),inset 0 0 0 2px #e6d2a8;font-family:system-ui,sans-serif;color:#3b2f22`;
    root.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
        <b style="font-size:16px;color:#2f5d4a">Decorate</b>
        <span class="bb-hint" style="flex:1;font-size:12px;color:#7a6548"></span>
        <button class="bb-shop" style="border:none;background:#d9b45a;color:#3b2f22;border-radius:999px;padding:6px 14px;cursor:pointer;font-weight:600">Furniture shop</button>
        <button class="bb-done" style="border:none;background:#2f5d4a;color:#fff;border-radius:999px;padding:6px 14px;cursor:pointer">Done (B)</button>
      </div>
      <div class="bb-items" style="display:flex;gap:8px;overflow-x:auto;padding-bottom:4px"></div>`;
    document.body.appendChild(root);
    root.querySelector('.bb-done').addEventListener('click', () => this.leave());
    root.querySelector('.bb-shop').addEventListener('click', () => this.game.screens?.open('furniture'));
    // clicks on the bar must not place furniture in the room behind it
    root.addEventListener('mousedown', (e) => e.stopPropagation());
    root.addEventListener('mouseup', (e) => e.stopPropagation());
    return { root, items: root.querySelector('.bb-items'), hint: root.querySelector('.bb-hint') };
  }

  _refreshBar() {
    if (!this._bar) return;
    const { items, hint } = this._bar;
    const stock = this.home.storage();
    hint.textContent = this.sel
      ? `Placing ${furnitureById(this.sel.id).name} · click to place · R rotate · right-click or Esc to cancel`
      : (stock.length ? 'Pick something to place · click placed furniture to move it · X puts it away · drag to look around'
        : 'Your storage is empty · click placed furniture to move it, or visit the furniture shop');
    items.innerHTML = '';
    const catColour = { seating: '#d98b5f', tables: '#a87b4f', beds: '#8fa8d8', storage: '#9b7a52', lights: '#f2c14e', decor: '#6fbf8f', rugs: '#c96f8f', wall: '#7a9fb5', music: '#b48cff', kitchen: '#e07a5f' };
    for (const { id, qty } of stock) {
      const f = furnitureById(id);
      const b = document.createElement('button');
      const on = this.sel && this.sel.id === id && this.sel.uid == null;
      b.style.cssText = `flex:none;min-width:120px;text-align:left;border:2px solid ${on ? '#2f9e7a' : 'transparent'};background:#fffaf0;
        border-radius:12px;padding:7px 10px;cursor:pointer;box-shadow:0 2px 0 #e6d2a8;font:13px system-ui,sans-serif;color:#3b2f22`;
      b.innerHTML = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${catColour[f.category] || '#999'};margin-right:6px"></span><b>${f.name}</b><div style="font-size:11px;color:#9a8462;margin-top:2px">${qty} in storage · ${f.footprint[0]}×${f.footprint[1]}</div>`;
      b.addEventListener('click', () => this._pick(id));
      items.appendChild(b);
    }
  }
}
