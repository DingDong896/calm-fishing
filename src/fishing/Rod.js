import * as THREE from 'three';
import { buildReel } from './Reel.js';

const N = 20;          // segments along the blank
const RADIAL = 10;
/** Reel seat radius (m): a hand-sized handle, whatever the blank's (exaggerated) butt thickness. */
const SEAT_R = 0.018;
const GRIP_END = 0.27;  // the fore grip ends here (m along the blank)
/** The rear grip's length (m) behind the reel seat; the butt cap ends 0.02 m further back (0.37 m behind the seat's middle). */
const REAR_LEN = 0.24;

// Spring that smooths the load: gives the rod weight and a little overshoot. Damping ratio 0.7: one soft
// overshoot of about 5 % and it is settled, instead of ringing three times. Solved exactly for any dt.
const SPRING_W = Math.sqrt(230);        // natural frequency (rad/s): about 2.4 Hz
const SPRING_ZETA = 0.7;
const MAX_LOAD = 1.7;

// Driven by a FishRig (update(dt, force, rig)): how the rig's 0..1 load becomes a pull on the tip.
const LOAD_GAIN = 1.25;   // rig.load 1 -> this much pull along the line
const LIFT_LOAD = 0.85;   // the least load while a fish hangs on the line being lifted out
// the hand-off: from this far through the lift (rig.phase; the lift is 0.7 s) the off hand takes the fish's weight, so
// over its last ~0.3 s the line's pull eases off and turns to hang straight down from the tip (the line to the held
// fish runs nearly along the blank: pulled that way the rod would spring straight and then flick back)
const HAND_FROM = 0.55;
const WEIGHT = 0.05;      // the blank's own weight (world down)
const LINE_DIR_FRESH = 0.25; // seconds a line direction from setLineDir() stays in use
const WHIP_END = 0.85;      // seconds the cast's whip pulse lasts
const CHARGE_LET_GO = 3;    // 1/s: how fast the charge's load eases off after the release

const _v = new THREE.Vector3(), _r = new THREE.Vector3(), _m = new THREE.Vector3();
const _n = new THREE.Vector3(), _b = new THREE.Vector3(), _t = new THREE.Vector3();
const _f = new THREE.Vector3(), _d = new THREE.Vector3(), _tw = new THREE.Vector3();
const _q = new THREE.Quaternion();
const DOWN = new THREE.Vector3(0, -1, 0);
const fired = (rig, name) => !!rig.events && rig.events.includes(name);
/** Bump 0 -> 1 -> 0 over [a, b] (smooth both ends). */
const bump = (x, a, b) => (x <= a || x >= b ? 0 : Math.sin(((x - a) / (b - a)) * Math.PI) ** 2);
const along = (g) => g.rotateX(Math.PI / 2); // cylinders along the rod (+z)

/**
 * A fishing rod that bends like a tapered cantilever beam, built from gear
 * specs (data/gear.js); setGear() swaps rod, reel and line.
 *
 * Physics: each frame it gets one force vector in rod-local space (line pull
 * + gravity + inertia). For every segment the bending moment is
 * (tip - segment) x force, and curvature = moment / stiffness. Stiffness falls
 * with radius^4, so the thin tip bends most. The solve runs a few fixed-point
 * passes, so under heavy load the rod curves round toward the fish.
 *
 * Rod-local space: the reel seat sits at the origin and the blank runs along +z.
 * `group` is posed (pitch/swing) by the owner; `tip` follows the real tip.
 */
export class Rod {
  constructor(gear) {
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ'; // swing around vertical, then pitch
    this.parts = new THREE.Group();
    this.group.add(this.parts);
    this.tip = new THREE.Object3D();
    this.group.add(this.tip);
    this.load = new THREE.Vector3();
    this.loadVel = new THREE.Vector3();
    this.reelSpin = 0; // set by the owner: 0 idle .. 1 cranking hard
    this.bendDeg = 0;  // how far the tip is bent off the butt's axis (degrees), for probes and other parts
    // rig-driven extras (see update): the line's real direction at the tip, the hook-set hold, the cast whip
    this.lineDir = new THREE.Vector3(0, -1, 0);
    this._lineDirAge = 1e9;
    this._hookHold = 0;
    this._whipT = -1;
    this._charge = 0;
    this._shakeSign = 1;
    this._state = '';
    this.setGear(gear);
  }

  /** gear: { rod, reel, line } specs from resolveLoadout(). */
  setGear({ rod, reel, line }) {
    this.parts.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.parts.clear();
    this.spec = rod;
    this.line = line;
    const L = (this.length = rod.length);
    this.ds = L / N;

    // taper: action shapes how quickly the blank thins toward the tip
    this.radius = [];
    for (let i = 0; i <= N; i++) {
      this.radius.push(rod.tipRadius + (rod.baseRadius - rod.tipRadius) * Math.pow(1 - i / N, rod.action));
    }
    // drawn radius: inside the handle the blank stays thinner than the grips, then swells back to its own
    // taper (the physics keeps the real radii)
    this.drawRadius = this.radius.map((r, i) => {
      const s = i * this.ds;
      return Math.min(r, s < GRIP_END ? SEAT_R - 0.002 : SEAT_R + (s - GRIP_END) * 0.04);
    });
    this.seatRadius = SEAT_R;            // what the hands close round
    this.rearRadius = SEAT_R + 0.006;
    this.stiff = [];
    for (let i = 0; i < N; i++) {
      const r = (this.radius[i] + this.radius[i + 1]) / 2;
      this.stiff.push(Math.pow(r / rod.baseRadius, 4));
    }
    let sum = 0;
    for (let i = 0; i < N; i++) sum += (L - (i + 0.5) * this.ds) * this.ds / this.stiff[i];
    this.K = rod.flex / sum; // a unit sideways load bends the tip about `flex` radians

    this.dirs = Array.from({ length: N }, () => new THREE.Vector3(0, 0, 1));
    this.points = Array.from({ length: N + 1 }, (_, i) => new THREE.Vector3(0, 0, i * this.ds));
    this._newDirs = Array.from({ length: N }, () => new THREE.Vector3());
    this.frames = Array.from({ length: N + 1 }, () => ({ t: new THREE.Vector3(), n: new THREE.Vector3(), b: new THREE.Vector3() }));

    // guides spread along the blank, closer together toward the tip, plus the tip-top
    this.guideDefs = [];
    for (let k = 0; k < rod.guides; k++) {
      const f = Math.pow(k / Math.max(1, rod.guides - 1), 0.8);
      const i = Math.round(3 + f * (N - 5));
      const r = 0.03 - f * 0.021;
      this.guideDefs.push({ i, r, h: r * 1.7 + 0.004 });
    }
    this.guideDefs.push({ i: N, r: 0.006, h: 0.006 });

    this._buildBlank(rod);
    this._buildHandle(rod);
    const built = buildReel(reel, line);
    this.parts.add(built.group);
    this.handle = built.handle;
    this.rotor = built.rotor;
    this.spoolFront = built.spoolFront;
    this._buildGuides();

    this._solve(this.load);
    this._rebuild();
  }

  _buildBlank(rod) {
    const verts = (N + 1) * RADIAL;
    this.positions = new Float32Array(verts * 3);
    const colors = new Float32Array(verts * 3);
    const blank = new THREE.Color(rod.blank), blankTip = new THREE.Color(rod.blankTip);
    const tipCol = new THREE.Color(rod.tip), wrap = new THREE.Color(rod.wraps), accent = new THREE.Color(rod.accent);
    const wrapAt = new Set(this.guideDefs.map((g) => g.i));
    const c = new THREE.Color();
    for (let i = 0; i <= N; i++) {
      const k = i / N;
      if (k > 0.955) c.copy(tipCol);                   // painted tip, easy to read against water
      else if (wrapAt.has(i)) c.copy(wrap);            // thread wraps under each guide
      else if (i === 1) c.copy(accent);                // decal band above the grip
      else c.copy(blank).lerp(blankTip, k);
      for (let j = 0; j < RADIAL; j++) colors.set([c.r, c.g, c.b], (i * RADIAL + j) * 3);
    }
    // NB winding: (a, b, c) must run so the face normal points outward,
    // otherwise the outside of the blank is culled and the rod looks invisible
    const index = [];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < RADIAL; j++) {
        const a = i * RADIAL + j, b = i * RADIAL + (j + 1) % RADIAL;
        const c2 = a + RADIAL, d = b + RADIAL;
        index.push(a, b, c2, b, d, c2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(index);
    this.blank = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: rod.gloss + 0.15, metalness: 0.1, clearcoat: 1, clearcoatRoughness: rod.gloss,
    }));
    this.blank.frustumCulled = false;
    this.parts.add(this.blank);
  }

  _buildHandle(rod) {
    const gripMat = new THREE.MeshStandardMaterial(
      rod.grip === 'eva' ? { color: '#262626', roughness: 0.9 }
        : rod.grip === 'wood' ? { color: '#7a4f2a', roughness: 0.5 }
          : { color: '#c79c68', roughness: 0.95 });
    const metal = new THREE.MeshStandardMaterial({ color: '#3d434b', roughness: 0.25, metalness: 0.9 });
    const trimMat = new THREE.MeshStandardMaterial({ color: rod.accent, roughness: 0.25, metalness: 0.8 });
    const rubber = new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.7 });
    const R = SEAT_R;

    // the rear grip and butt cap: REAR_LEN behind the reel seat's end, so the butt lies along the forearm and clears the body
    const rear = new THREE.Mesh(along(new THREE.CylinderGeometry(R + 0.004, R + 0.008, REAR_LEN, 16)), gripMat);
    rear.position.z = -0.09 - REAR_LEN / 2;
    const cap = new THREE.Mesh(along(new THREE.CylinderGeometry(R + 0.009, R + 0.004, 0.04, 16)), rubber);
    cap.position.z = -0.11 - REAR_LEN;
    const seat = new THREE.Mesh(along(new THREE.CylinderGeometry(R, R, 0.17, 16)), metal);
    const hood1 = new THREE.Mesh(along(new THREE.CylinderGeometry(R + 0.003, R + 0.003, 0.022, 16)), trimMat);
    hood1.position.z = -0.085;
    const hood2 = hood1.clone(); hood2.position.z = 0.085;
    const fore = new THREE.Mesh(along(new THREE.CylinderGeometry(R - 0.001, R + 0.003, 0.16, 16)), gripMat);
    fore.position.z = 0.18;
    const trim = new THREE.Mesh(along(new THREE.CylinderGeometry(R + 0.0015, R + 0.0015, 0.018, 16)), trimMat);
    trim.position.z = 0.268;
    this.parts.add(rear, cap, seat, hood1, hood2, fore, trim);
  }

  _buildGuides() {
    const chrome = new THREE.MeshStandardMaterial({ color: '#e4e8ec', roughness: 0.12, metalness: 1 });
    const insert = new THREE.MeshStandardMaterial({ color: '#2a2a2a', roughness: 0.3, metalness: 0.4 });
    this.guides = this.guideDefs.map((g) => {
      const grp = new THREE.Group();
      grp.matrixAutoUpdate = false;
      const frame = new THREE.Mesh(new THREE.TorusGeometry(g.r, g.r * 0.22 + 0.0015, 8, 20), chrome);
      frame.position.y = -g.h;
      const ins = new THREE.Mesh(new THREE.TorusGeometry(g.r * 0.85, g.r * 0.12 + 0.001, 6, 20), insert);
      ins.position.y = -g.h;
      grp.add(frame, ins);
      if (g.h > 0.008) {
        const legGeo = new THREE.CylinderGeometry(0.0022, 0.0022, g.h, 5);
        for (const s of [-1, 1]) {
          const leg = new THREE.Mesh(legGeo, chrome);
          leg.position.set(0, -g.h / 2, s * g.r * 0.6); leg.rotation.x = -s * 0.35;
          grp.add(leg);
        }
      }
      this.parts.add(grp);
      return { ...g, obj: grp };
    });

    // the line from the spool up through each guide to the tip
    this.guideLinePos = new Float32Array((this.guides.length + 1) * 3);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(this.guideLinePos, 3));
    this.guideLine = new THREE.Line(lg, new THREE.LineBasicMaterial({
      color: this.line.color, transparent: true, opacity: this.line.opacity,
    }));
    this.guideLine.frustumCulled = false;
    this.parts.add(this.guideLine);
  }

  /**
   * The line's real direction where it leaves the tip (world space, any length), e.g. from the rope's first
   * segments. Used for the bend while fresh; otherwise the rod pulls toward rig.fishPos / rig.bobberPos.
   */
  setLineDir(dirWorld) {
    if (dirWorld.lengthSq() < 1e-8) return;
    this.lineDir.copy(dirWorld).normalize();
    this._lineDirAge = 0;
  }

  /** This frame's tip in world space (call after the owner has posed `group`). */
  tipWorld(out = new THREE.Vector3()) { return this.tip.getWorldPosition(out); }

  /**
   * update(dt, force)       the old way: force is the whole load on the tip in rod-local space
   *                         (line pull + weight + hand inertia), smoothed by the spring.
   * update(dt, force, rig)  driven by a FishRig: force is only the hands' part (inertia etc., rod-local; may be
   *                         null) and the rod adds its own weight and the line's pull: rig.load along the line's
   *                         real direction (setLineDir, else toward the fish / float), so a side pull bends it
   *                         sideways. It never unloads on the hook set, bends most while lifting a fish, jerks on
   *                         head shakes and loads/flexes through the cast. Pose `group` first.
   */
  update(dt, targetLoad, rig = null) {
    if (rig) targetLoad = this._rigLoad(dt, targetLoad, rig);
    this._spring(Math.min(dt, 1 / 20), targetLoad);
    if (this.load.length() > MAX_LOAD) this.load.setLength(MAX_LOAD);
    this._solve(this.load);
    this._rebuild();
    this.bendDeg = THREE.MathUtils.radToDeg(Math.acos(Math.min(1, this.dirs[N - 1].z)));
    // crank handle and rotor turn while reeling
    const spin = this.reelSpin * 16 * dt;
    this.handle.rotation.x -= spin;
    this.rotor.rotation.z += spin * 1.5;
  }

  /** Damped spring of the load toward `target` (exact solution, so any frame rate gives the same curve). */
  _spring(dt, target) {
    if (dt <= 0) return;
    const w = SPRING_W, a = SPRING_ZETA * w, wd = w * Math.sqrt(1 - SPRING_ZETA * SPRING_ZETA);
    const e = Math.exp(-a * dt), c = Math.cos(wd * dt), sn = Math.sin(wd * dt);
    for (const k of ['x', 'y', 'z']) {
      const j0 = this.load[k] - target[k], j1 = (this.loadVel[k] + a * j0) / wd;
      const p = j0 * c + j1 * sn;
      this.load[k] = e * p + target[k];
      this.loadVel[k] = e * (-a * p + wd * (j1 * c - j0 * sn));
    }
  }

  /** The target load (rod-local) from a FishRig snapshot, plus impulses for its events. */
  _rigLoad(dt, hands, rig) {
    const st = rig.state === 'charging' ? 'charge' : rig.state === 'casting' ? 'cast' : rig.state;
    const entered = st !== this._state;
    this._state = st;
    this._lineDirAge += dt;
    this.group.updateWorldMatrix(true, false);
    this.group.getWorldQuaternion(_q).invert();   // world -> rod-local
    _f.set(0, -WEIGHT, 0);

    // line pull: rig.load (or the tension, whichever is more) along the line
    let pull = Math.max(rig.load || 0, (rig.tension || 0) * 0.9) * LOAD_GAIN;
    // 0 while the fish hangs on the line .. 1 once the off hand holds it (eased, see HAND_FROM)
    const held = st === 'lift' ? THREE.MathUtils.smoothstep(rig.phase ?? 0, HAND_FROM, 1)
      : st === 'present' || st === 'landed' ? 1 : 0;
    if (st === 'lift') pull = Math.max(pull, LIFT_LOAD * LOAD_GAIN * (1 - held));
    // hook set: never unload. Hold what the bite had and decay it slowly while the fight's tension builds
    if (fired(rig, 'hook')) this._hookHold = Math.max(this._hookHold, this.load.length(), 0.9);
    this._hookHold = Math.max(0, this._hookHold - dt * 0.9);
    if (st === 'fight' || st === 'bite') pull = Math.max(pull, this._hookHold);
    else this._hookHold = 0;
    const tgt = rig.fishPos || rig.bobberPos;
    let haveDir = false;
    if (this._lineDirAge < LINE_DIR_FRESH) { _d.copy(this.lineDir); haveDir = true; }
    if (tgt && (!haveDir || st === 'lift')) {
      this.tip.getWorldPosition(_tw);
      _v.copy(tgt).sub(_tw);
      if (_v.lengthSq() > 1e-6) {
        _v.normalize();
        if (haveDir) _d.lerp(_v, 0.5).normalize(); else _d.copy(_v);
        haveDir = true;
      }
    }
    if (held > 0) { if (haveDir) _d.lerp(DOWN, held).normalize(); else _d.copy(DOWN); haveDir = true; }
    if (haveDir && pull > 0 && st !== 'idle' && st !== 'charge') _f.addScaledVector(_d, pull);

    // charging: the float hanging behind loads the rod; release: the forward stroke bends the tip back, then it
    // flexes forward past straight as the line shoots out, and settles (rod-local +y = the tip's back/up side)
    // (after the release the float's load lets go gently, over the stroke, so the tip doesn't spring at its start)
    this._charge += ((st === 'charge' ? (rig.charge ?? rig.phase ?? 0) : 0) - this._charge) * Math.min(1, dt * (st === 'charge' ? 8 : CHARGE_LET_GO));
    if (fired(rig, 'release') || (entered && st === 'cast' && this._whipT < 0)) this._whipT = 0;
    _f.applyQuaternion(_q);
    _f.y -= this._charge * 0.45;
    if (this._whipT >= 0) {
      const w = this._whipT;
      // the last flick back (tip lags forward), the forward stroke (tip lags back), then the flex past straight
      // (timed to the controller's stroke: 0.08 s back, 0.22 s forward; the tip lags a little behind the butt, so it
      // turns over without a snap at the start or the end)
      _f.y += -0.8 * bump(w, 0, 0.16) + 1.0 * bump(w, 0.1, 0.38) - 0.45 * bump(w, 0.32, 0.8);
      this._whipT += dt;
      if (this._whipT > WHIP_END) this._whipT = -1;
    }
    if (hands) _f.add(hands);

    // impulses: the hook set yanks the tip toward the fish, head shakes jerk it side to side
    if (fired(rig, 'hook') && haveDir) {
      _v.copy(_d).applyQuaternion(_q);
      this.loadVel.addScaledVector(_v, 9);
    }
    if (fired(rig, 'headShake')) {
      this._shakeSign = -this._shakeSign;
      this.loadVel.x += this._shakeSign * 5.5 * (0.5 + Math.min(1, rig.tension || 0.5));
      this.loadVel.y -= 3;
    }
    if (fired(rig, 'bite')) this.loadVel.y -= 6;
    if (fired(rig, 'nibble')) this.loadVel.y -= 2.5;
    return _f;
  }

  _solve(F) {
    const { dirs, points, stiff, K, ds } = this;
    for (let iter = 0; iter < 4; iter++) {
      for (let i = 0; i < N; i++) points[i + 1].copy(points[i]).addScaledVector(dirs[i], ds);
      const tip = points[N];
      _t.set(0, 0, 1); // butt direction is fixed by the angler's hands
      for (let i = 0; i < N; i++) {
        // moment about this segment's midpoint from the load at the tip
        _r.copy(tip).sub(points[i]).addScaledVector(dirs[i], -ds / 2);
        _m.crossVectors(_r, F);
        const mag = _m.length();
        const nd = this._newDirs[i].copy(_t);
        if (mag > 1e-6) nd.applyAxisAngle(_m.divideScalar(mag), (mag * K * ds) / stiff[i]);
        _t.copy(nd);
      }
      // relax toward the new shape so large loads converge instead of flapping
      for (let i = 0; i < N; i++) dirs[i].lerp(this._newDirs[i], 0.6).normalize();
    }
    for (let i = 0; i < N; i++) points[i + 1].copy(points[i]).addScaledVector(dirs[i], ds);
  }

  _rebuild() {
    const { points, dirs, drawRadius: radius, positions } = this;
    _n.set(0, 1, 0); // parallel-transported frame, so rings don't twist
    for (let i = 0; i <= N; i++) {
      if (i === 0) _t.copy(dirs[0]);
      else if (i === N) _t.copy(dirs[N - 1]);
      else _t.copy(dirs[i - 1]).add(dirs[i]).normalize();
      _n.addScaledVector(_t, -_n.dot(_t)).normalize();
      _b.crossVectors(_t, _n);
      this.frames[i].t.copy(_t); this.frames[i].n.copy(_n); this.frames[i].b.copy(_b);
      const p = points[i], r = radius[i];
      for (let j = 0; j < RADIAL; j++) {
        const a = (j / RADIAL) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
        const o = (i * RADIAL + j) * 3;
        positions[o] = p.x + _n.x * ca + _b.x * sa;
        positions[o + 1] = p.y + _n.y * ca + _b.y * sa;
        positions[o + 2] = p.z + _n.z * ca + _b.z * sa;
      }
    }
    const geo = this.blank.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
    this.tip.position.copy(points[N]);
    this._poseGuides();
  }

  _poseGuides() {
    const lp = this.guideLinePos;
    lp.set([this.spoolFront.x, this.spoolFront.y, this.spoolFront.z], 0);
    this.guides.forEach((g, k) => {
      const f = this.frames[g.i], p = this.points[g.i];
      // ring faces along the blank; legs hang toward -n (under the rod, like a spinning rod)
      g.obj.matrix.makeBasis(f.b, f.n, f.t).setPosition(p);
      g.obj.matrixWorldNeedsUpdate = true;
      lp.set([p.x - f.n.x * g.h, p.y - f.n.y * g.h, p.z - f.n.z * g.h], (k + 1) * 3);
    });
    this.guideLine.geometry.attributes.position.needsUpdate = true;
  }
}
