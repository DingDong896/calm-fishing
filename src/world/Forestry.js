import * as THREE from 'three';
import { heightAt, WATER_LEVEL } from './terrain.js';
import { FORESTRY } from '../data/forestry.js';
import { OBSTACLES } from './Scenery.js';

/**
 * Chop trees for wood, plant saplings that grow back, and collect driftwood that floats in.
 *
 * State (save.data.forest, added in save v6), keyed by stable tree ids from world/Scenery.js (home) and
 * world/pineIsle.js (Pine Isle, 'pi:x,z'; same list, so no change to the save format):
 *   { trees: { [treeId]: { choppedAt, plantedAt: null | ms } } }
 *   - not listed            a full tree
 *   - choppedAt, no planted a stump (sprouts by itself after FORESTRY.selfSeedMs)
 *   - plantedAt             a sapling growing back over FORESTRY.growMs, then removed from the list
 * Every change is a small op on one tree id, so a later online version can sync them one by one.
 * Driftwood is never saved: logs simply float in now and then.
 *
 *   game.forestry = new Forestry(game)
 *   forestry.target(pos)  -> { label, act } for the nearest tree/stump/log, or null (ShoreMode shows it)
 *   forestry.update(dt, t)
 */
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

export class Forestry {
  constructor(game) {
    this.game = game;
    this.scenery = game.world.scenery;
    this.scenery.setCamera?.(game.camera); // trees pick their level of detail for this view
    // the home island's trees, then Pine Isle's (ids 'pi:x,z', see world/pineIsle.js): one list, the same rules
    this.trees = [...this.scenery.trees, ...(game.world.pineIsle?.trees ?? [])];
    this.byId = new Map(this.trees.map((t) => [t.id, t]));
    const f = (game.save.data.forest ||= { trees: {} });
    f.trees = f.trees && typeof f.trees === 'object' ? f.trees : {};
    for (const id of Object.keys(f.trees)) if (!this.byId.has(id)) delete f.trees[id];
    this.hits = new Map();      // treeId -> swings so far (not saved: a half-chopped tree heals)
    this.falling = [];          // { tree, t, dir }
    this.shake = new Map();     // treeId -> seconds of wobble left after a swing
    this.logs = [];             // floating driftwood
    this._driftT = FORESTRY.drift.first;
    this._applyT = 0;
    this.listeners = [];
    this._logMat = new THREE.MeshStandardMaterial({ color: '#b39a78', roughness: 0.9 });
    this._logGeo = new THREE.CylinderGeometry(0.12, 0.16, 1.5, 7).rotateZ(Math.PI / 2);
    this._branchGeo = new THREE.CylinderGeometry(0.035, 0.06, 0.55, 5).translate(0, 0.27, 0);
    this.applyAll();
  }

  get state() { return this.game.save.data.forest.trees; }
  now() { return Date.now(); }

  /** 'tree' | 'stump' | 'growing' (+ progress 0..1) */
  stageOf(id, now = this.now()) {
    const st = this.state[id];
    if (!st) return { stage: 'tree', progress: 1 };
    if (st.plantedAt == null) return { stage: 'stump', progress: 0 };
    return { stage: 'growing', progress: Math.min(1, (now - st.plantedAt) / FORESTRY.growMs) };
  }

  // ------------------------------------------------------------------ actions (one op per tree)
  /** One swing of the hatchet. Returns { felled, wood } or null. */
  chop(id) {
    const tree = this.byId.get(id);
    if (!tree || this.stageOf(id).stage !== 'tree' || this.falling.some((f) => f.tree === tree)) return null;
    const need = FORESTRY.hits[tree.kind] ?? 3;
    const n = (this.hits.get(id) || 0) + 1;
    this.hits.set(id, n);
    this.shake.set(id, 0.35);
    this.game.sfx?.chop?.();
    if (n < need) return { felled: false, hit: n, need };
    this.hits.delete(id);
    const pos = this.game.modes?.get?.('shore')?.player?.object?.position;
    const dir = pos ? Math.atan2(tree.x - pos.x, tree.z - pos.z) : Math.random() * 6.28;
    this.falling.push({ tree, t: 0, dir });
    this.game.sfx?.treeFall?.();
    const wood = Math.round((FORESTRY.wood[tree.kind] ?? 3) * (0.8 + tree.s * 0.3));
    this.state[id] = { choppedAt: this.now(), plantedAt: null };
    this._give(wood);
    this._changed({ type: 'chopped', id, wood });
    return { felled: true, wood };
  }

  /** Plant a sapling on a stump. */
  plant(id) {
    const st = this.state[id];
    if (!st || st.plantedAt != null) return false;
    const tree = this.byId.get(id);
    if (this.game.structure?.coversPoint?.(tree.x, tree.z)) return false; // something's built over the stump
    st.plantedAt = this.now();
    this.game.sfx?.plop?.();
    this.applyTree(this.byId.get(id));
    this._changed({ type: 'planted', id });
    return true;
  }

  _give(n) {
    this.game.economy?.inventory?.add?.('wood', n);
    this.game.save.data.stats.woodGathered = (this.game.save.data.stats.woodGathered || 0) + n;
  }

  // ------------------------------------------------------------------ what's in reach
  /** The nearest thing to interact with: a floating log, a tree to chop, or a stump to replant. */
  /** Is a standing tree (or a rock) in the way of building at this point? Stumps aren't. */
  blocksBuilding(x, z) {
    for (const t of this.trees) {
      if (Math.abs(t.x - x) > 1.2 || Math.abs(t.z - z) > 1.2) continue;
      if (Math.hypot(t.x - x, t.z - z) < 0.75 && this.stageOf(t.id).stage !== 'stump') return true;
    }
    this._rocks ||= OBSTACLES.filter((o) => !this.trees.some((t) => Math.abs(t.x - o.x) < 0.01 && Math.abs(t.z - o.z) < 0.01));
    return this._rocks.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + 0.35);
  }

  target(pos) {
    let best = null, bd = Infinity;
    for (const log of this.logs) {
      if (!log.reachable) continue;
      const d = Math.hypot(pos.x - log.m.position.x, pos.z - log.m.position.z);
      if (d < 2.3 && d < bd) { bd = d; best = { label: '[E] Grab the driftwood', act: () => this.collect(log) }; }
    }
    if (best) return best;
    const now = this.now();
    for (const t of this.trees) {
      const dx = pos.x - t.x, dz = pos.z - t.z;
      if (Math.abs(dx) > 2.4 || Math.abs(dz) > 2.4) continue;
      const d = Math.hypot(dx, dz);
      if (d > 1.0 + 0.6 * t.s || d >= bd) continue;
      const { stage, progress } = this.stageOf(t.id, now);
      if (this.falling.some((f) => f.tree === t)) continue;
      if (stage === 'stump' && this.game.structure?.coversPoint?.(t.x, t.z)) continue; // built over: no replanting here
      bd = d;
      if (stage === 'tree') {
        const need = FORESTRY.hits[t.kind] ?? 3, n = this.hits.get(t.id) || 0;
        best = { label: `[E] Chop the ${FORESTRY.names[t.kind] || 'tree'}${n ? ` · ${need - n} more` : ''}`, act: () => { this.swing ? this.swing(t, () => this.chop(t.id)) : this.chop(t.id); } };
      } else if (stage === 'stump') {
        best = { label: '[E] Plant a sapling here', act: () => { this.plant(t.id); } };
      } else {
        best = { label: `Sapling growing · ${Math.round(progress * 100)}%`, act: () => {} };
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ driftwood
  _spawnLog() {
    // pick a beach and start a little way out to sea from it
    for (let tries = 0; tries < 40; tries++) {
      const a = Math.random() * Math.PI * 2;
      let r = 20, shore = null;
      for (; r < 80; r += 0.5) {
        const h = heightAt(Math.cos(a) * r, Math.sin(a) * r);
        if (h < -0.45) { shore = r; break; }
      }
      if (shore == null) continue;
      // beaches only: the land just inside must be low (sand), not a cliff
      if (heightAt(Math.cos(a) * (shore - 3), Math.sin(a) * (shore - 3)) > 1.6) continue;
      const start = shore + 9 + Math.random() * 8;
      const x = Math.cos(a) * start, z = Math.sin(a) * start;
      if (heightAt(x, z) > -1.2) continue;
      const m = new THREE.Group();
      const body = new THREE.Mesh(this._logGeo, this._logMat);
      const br = new THREE.Mesh(this._branchGeo, this._logMat); br.position.set(0.35, 0, 0); br.rotation.z = -0.9;
      m.add(body, br);
      m.scale.setScalar(0.8 + Math.random() * 0.5);
      m.position.set(x, WATER_LEVEL, z);
      m.rotation.y = Math.random() * 6.28;
      for (const c of m.children) { c.castShadow = true; }
      this.game.scene.add(m);
      this.logs.push({ m, a, age: 0, beached: false, reachable: false, wood: 2 + Math.floor(Math.random() * 2), phase: Math.random() * 6.28 });
      return true;
    }
    return false;
  }

  collect(log) {
    if (!this.logs.includes(log)) return false;
    this._give(log.wood);
    this.game.sfx?.fishLift?.(0.6);
    this._removeLog(log);
    this._changed({ type: 'driftwood', wood: log.wood });
    return true;
  }

  _removeLog(log) {
    this.game.scene.remove(log.m);
    this.logs = this.logs.filter((l) => l !== log);
  }

  _updateLogs(dt, t) {
    const D = FORESTRY.drift;
    this._driftT -= dt;
    if (this._driftT <= 0) {
      this._driftT = D.every[0] + Math.random() * (D.every[1] - D.every[0]);
      if (this.logs.length < D.max) this._spawnLog();
    }
    for (const log of [...this.logs]) {
      log.age += dt;
      const p = log.m.position;
      const h = heightAt(p.x, p.z);
      if (!log.beached) {
        // drift slowly toward the island on the swell, turning a little
        const sp = D.speed * (0.7 + 0.3 * Math.sin(t * 0.4 + log.phase));
        p.x -= Math.cos(log.a) * sp * dt; p.z -= Math.sin(log.a) * sp * dt;
        log.m.rotation.y += Math.sin(t * 0.2 + log.phase) * dt * 0.1;
        if (h > -0.42) log.beached = true;
      }
      const bob = log.beached ? 0 : Math.sin(t * 1.6 + log.phase) * 0.05;
      p.y = Math.max(WATER_LEVEL - 0.02, h + 0.1) + bob;
      log.m.rotation.x = log.beached ? 0 : Math.sin(t * 1.2 + log.phase) * 0.08;
      log.reachable = h > -0.75;    // you can wade out to it in the shallows
      if (log.age > D.lifetime) this._removeLog(log);
    }
  }

  // ------------------------------------------------------------------ visuals
  /** Set one tree's instance (and its stump) from its stage. */
  applyTree(tree, now = this.now(), extra = null) {
    if (!tree) return;
    const { stage, progress } = this.stageOf(tree.id, now);
    let scale = tree.s, tilt = 0, tiltDir = 0;
    if (stage === 'stump') scale = 0;
    else if (stage === 'growing') { const k = progress; scale = tree.s * (0.18 + 0.82 * k * k * (3 - 2 * k)); }
    if (extra) { scale = tree.s; tilt = extra.tilt; tiltDir = extra.dir; }
    const wob = this.shake.get(tree.id) || 0;
    _e.set(0, tree.ry, 0);
    _q.setFromEuler(_e);
    if (tilt || wob) {
      const axis = _p.set(Math.cos(tiltDir), 0, -Math.sin(tiltDir));
      const ang = tilt + Math.sin(wob * 40) * wob * 0.06;
      _q.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, ang));
    }
    _m.compose(_p.set(tree.x, tree.y, tree.z), _q, _s.setScalar(Math.max(scale, 0.0001)));
    tree.mesh.setMatrixAt(tree.index, _m);
    tree.mesh.instanceMatrix.needsUpdate = true;
    // stump shows while chopped (and under a young sapling)
    const stumpOn = stage === 'stump' || (stage === 'growing' && progress < 0.35) || !!extra;
    _e.set(0, tree.ry, 0); _q.setFromEuler(_e);
    _m.compose(_p.set(tree.x, tree.y + 0.05, tree.z), _q, _s.setScalar(stumpOn ? tree.s : 0.0001));
    // a tree may carry its own stump ({ mesh, index }, Pine Isle); the home trees share scenery.stumps in tree order
    const stump = tree.stump?.mesh ?? this.scenery.stumps, i = tree.stump ? tree.stump.index : this.trees.indexOf(tree);
    stump.setMatrixAt(i, _m);
    stump.instanceMatrix.needsUpdate = true;
  }

  applyAll() {
    const now = this.now();
    for (const t of this.trees) if (this.state[t.id] || this.shake.has(t.id)) this.applyTree(t, now);
  }

  update(dt, t) {
    // finished regrowth / self-seeding stumps
    this._applyT -= dt;
    if (this._applyT <= 0) {
      this._applyT = 1;
      const now = this.now();
      let dirty = false;
      for (const [id, st] of Object.entries(this.state)) {
        const tree = this.byId.get(id);
        const builtOver = !!this.game.structure?.coversPoint?.(tree.x, tree.z); // never grow up through a floor
        if (st.plantedAt == null && !builtOver && now - st.choppedAt > FORESTRY.selfSeedMs) { st.plantedAt = now; dirty = true; }
        if (st.plantedAt != null && now - st.plantedAt >= FORESTRY.growMs) { delete this.state[id]; dirty = true; this.applyTree(tree, now); continue; }
        if (st.plantedAt != null && !this.falling.some((f) => f.tree === tree)) this.applyTree(tree, now);
      }
      if (dirty) this.game.save.save();
    }
    // swing wobble
    for (const [id, w] of this.shake) {
      const left = w - dt;
      if (left <= 0) this.shake.delete(id); else this.shake.set(id, left);
      if (!this.falling.some((f) => f.tree.id === id)) this.applyTree(this.byId.get(id));
    }
    // falling trees: tip over faster and faster, then vanish into a stump
    for (const f of [...this.falling]) {
      f.t += dt;
      const k = Math.min(1, f.t / 1.3);
      this.applyTree(f.tree, undefined, { tilt: k * k * 1.45, dir: f.dir });
      if (k >= 1 && !f.thud) { f.thud = true; this.game.sfx?.thud?.(); }
      if (f.t > 1.6) { this.falling = this.falling.filter((x) => x !== f); this.applyTree(f.tree); }
    }
    this._updateLogs(dt, t);
  }

  subscribe(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((x) => x !== fn); }; }
  _changed(ev) { this.game.save.save(); for (const fn of this.listeners) fn(ev); }
}
