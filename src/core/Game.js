import * as THREE from 'three';
import { Input } from './Input.js';
import { createWorld } from '../world/World.js';
import { Hud } from '../ui/Hud.js';
import { SaveGame } from '../save/SaveGame.js';
import { Catalog } from '../catalog/Catalog.js';
import { Sfx } from './Sfx.js';
import { resolveLoadout } from '../data/gear.js';
import { applyRodUpgrades } from '../data/shop.js';
import { TackleShop } from '../progression/TackleShop.js';
import { Structure } from '../home/Structure.js';
import { Forestry } from '../world/Forestry.js';
import { Progression } from '../progression/Progression.js';
import { TackleScreen } from '../ui/TackleScreen.js';
import { Economy } from '../economy/Economy.js';
import { ScreenManager } from '../ui/ScreenManager.js';
import { BagScreen } from '../ui/BagScreen.js';
import { MarketScreen } from '../ui/MarketScreen.js';
import { KitchenScreen } from '../ui/KitchenScreen.js';
import { SupplyBoardScreen } from '../ui/SupplyBoardScreen.js';
import { PlantScreen } from '../ui/PlantScreen.js';
import { Home } from '../home/Home.js';
import { DockUpgrades } from '../home/DockUpgrades.js';
import { Boats } from '../home/Boats.js';
import { MusicPlayer } from '../audio/Music.js';
import { FurnitureShopScreen } from '../ui/FurnitureShopScreen.js';
import { DockScreen } from '../ui/DockScreen.js';
import { RadioScreen } from '../ui/RadioScreen.js';
import { RenderPipeline } from '../render/RenderPipeline.js';

/**
 * Owns the renderer, scene, camera, input and the main loop.
 * Gameplay lives in "modes" (ShoreMode now, BoatMode later). A mode is any
 * object with enter(), exit() and update(dt, time). The Game only knows
 * how to swap between them, so adding a boat means adding a file, not
 * rewiring everything.
 */
export class Game {
  constructor(container, renderer) {
    // main.js creates the renderer before the preload (KTX2 needs it); fall back to our own
    this.renderer = renderer ?? new THREE.WebGLRenderer({ antialias: false });
    // resolution: start at up to 1.5x; the adaptive quality in start() moves it between
    // 0.65x and the screen's own ratio (max 2x) to keep the frame rate smooth
    this._prMax = Math.min(window.devicePixelRatio || 1, 2);
    this._prMin = Math.min(0.65, this._prMax);
    this._pr = Math.min(this._prMax, 1.5);
    this.renderer.setPixelRatio(this._pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 2000);
    // every size / pixel-ratio change and the final draw go through here (render/RenderPipeline.js)
    this.pipeline = new RenderPipeline(this.renderer, this.scene, this.camera);
    this.input = new Input(this.renderer.domElement);
    this.timer = new THREE.Timer(); // frame clock: dt and game time in seconds
    this.elapsed = 0;                // game time at the current frame (seconds since the first frame)

    // Shared world: island, water, sky. Modes use it but don't own it.
    this.world = createWorld(this.scene, this.renderer);

    this.hud = new Hud();
    this.save = SaveGame.load();        // the one save file (see SaveGame.js)
    this.catalog = new Catalog(this.save);
    this.sfx = new Sfx();
    // dolphins (and anything else in the wildlife) splash: louder up close, faint far out at sea
    this.world.wildlife.onSplash = (kind, x, z, size) => {
      const c = this.camera.position, d = Math.hypot(c.x - x, c.z - z);
      const loud = size * Math.max(0, 1 - d / 160) ** 1.5;
      if (loud < 0.05) return;
      if (kind === 'leap') this.sfx.fishLeap(loud); else this.sfx.fishSplash(loud);
    };
    // equipped gear ids, stored in the save; `gear` gives the full specs
    this.loadout = this.save.data.loadout;
    // rod levels, zone/rod unlocks, zone-aware fish rolls (see progression/Progression.js)
    this.progression = new Progression(this.save, this.catalog);
    this.progression.game = this; // lets equipRod() refresh the 3D rod
    this.progression.subscribe((p) => this.hud.updateRod(p.rod));
    this.hud.updateRod(this.progression.rod);
    if (this.progression.loadEvents.unlocked.length) {
      setTimeout(() => this.hud.showProgress(this.progression.loadEvents), 1500); // earned by an older save
    }
    // one full-screen UI at a time: game.screens.open('bag' | 'market' | 'kitchen' | 'supplies' | 'plant', opts)
    this.screens = new ScreenManager(this);
    this.tackleScreen = new TackleScreen(this); // T opens the tackle box

    // Phase 2: bag, coins, market, garden, kitchen, supply ferry (see economy/Economy.js)
    this.economy = new Economy(this.save, this.catalog, this.progression);
    this.shop = new TackleShop(this);    // buy rods, reels, lines, bait and rod upgrades
    this.forestry = new Forestry(this);  // chop trees, replant saplings, driftwood floats in
    this.forestry.subscribe((ev) => {
      if (ev.type === 'chopped') this.hud.toast('Timber!', `+${ev.wood} wood logs`, 'Into your bag · press E on the stump to replant', 'garden', 3500);
      if (ev.type === 'driftwood') this.hud.toast('Driftwood', `+${ev.wood} wood logs`, 'Washed up from the sea', 'ferry', 3000);
      if (ev.type === 'planted') this.hud.toast('Sapling planted', 'It will grow back in a few minutes', '', 'garden', 3000);
      this.screens.refresh();
    });
    new BagScreen(this);          // I
    new MarketScreen(this);
    new KitchenScreen(this);
    new SupplyBoardScreen(this);
    new PlantScreen(this);        // opened with { plot: i }
    this.hud.updateCoins(this.economy.wallet.coins);
    this.economy.subscribe((ev) => {
      this.hud.updateCoins(this.economy.wallet.coins);
      this.hud.showEconomy(ev);
      this.screens.refresh();
    });
    // timers run on real timestamps; this keeps crop/ferry announcements going even if
    // nothing else calls economy.update() (calling it more often is harmless)
    setInterval(() => this.economy.update(Date.now()), 1000);

    // Phase 3: the cottage, dock upgrades, boats and Island Radio
    this.home = new Home(this.save, this.economy, this.progression);
    // free building: materials come straight out of the bag; one economy event per batch
    const inv = this.economy.inventory;
    const bag = {
      count: (id) => inv.count(id),
      add: (id, n) => { inv.data.items[id] = (inv.data.items[id] || 0) + n; this._bagDirty = true; },
      remove: (id, n) => { const left = inv.count(id) - n; if (left > 0) inv.data.items[id] = left; else delete inv.data.items[id]; this._bagDirty = true; },
      flush: () => { if (this._bagDirty) { this._bagDirty = false; this.economy._changed({ type: 'materials' }); } },
    };
    this.structure = new Structure(this.save, bag, this.home, {
      owner: 'me',
      isBlocked: (x, z) => this.forestry?.blocksBuilding?.(x, z) ?? false,
    });
    this.dockUpgrades = new DockUpgrades(this.save, this.economy, this.progression);
    this.boats = new Boats(this.save, this.economy, this.progression);
    this.music = new MusicPlayer(this);
    new FurnitureShopScreen(this);  // game.screens.open('furniture')
    new DockScreen(this);           // game.screens.open('dock')  (opts { tab: 'boats' } opens the boats tab)
    new RadioScreen(this);          // game.screens.open('radio')
    const onHome = (ev) => { this.hud.showHome(ev); this.screens.refresh(); };
    this.home.subscribe(onHome);
    this.dockUpgrades.subscribe(onHome);
    this.boats.subscribe(onHome);
    this.music.subscribe((ev) => { if (ev.type === 'track' && this.music.audible) this.hud.nowPlaying(ev.track, this.music.stationName); });

    this.modes = new Map();
    this.mode = null;
    this.updaters = []; // extra per-frame callbacks (UI, etc.)

    window.addEventListener('resize', () => this.onResize());
  }

  /** Equipped gear specs, with the rod's shop upgrades applied (data/shop.js). */
  get gear() {
    const g = resolveLoadout(this.loadout);
    g.rod = applyRodUpgrades(g.rod, this.save.data.progression?.rods?.[g.rod.id]?.upg);
    return g;
  }

  registerMode(name, mode) { this.modes.set(name, mode); }

  setMode(name) {
    this.input.unlock(); // e.g. decorate mode needs the mouse pointer back
    if (this.mode) this.mode.exit();
    this.mode = this.modes.get(name);
    this.mode.enter();
  }

  /**
   * Adaptive quality: watches the frame time and nudges the render resolution down when the
   * game drops below ~50 fps, and back up when there's headroom. Ignores hidden tabs and the
   * first few seconds (shaders compiling).
   */
  /** Resolution setting: 'auto' (adapts to keep it smooth), 'native' (the screen's own detail), or a scale. */
  setResolution(v) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (v === 'auto') { this._prMax = dpr; this._prMin = Math.min(0.65, dpr); this._fixedPr = false; }
    else {
      const pr = v === 'native' ? dpr : Math.max(0.4, Number(v) * Math.min(dpr, 1.5));
      this._prMax = this._prMin = pr; this._fixedPr = true;
      this._pr = pr; this.pipeline.setPixelRatio(pr);
    }
  }

  _adaptQuality(rawDt, t) {
    if (this._fixedPr) return;
    // (nothing is drawn while new shaders compile, so those frames say nothing)
    if (document.hidden || rawDt > 0.25 || t < 2.5 || this.pipeline.hold) { this._qT = 0; return; }
    this._ema = this._ema ? this._ema + (rawDt - this._ema) * 0.08 : rawDt;
    this._qT = (this._qT || 0) + rawDt;
    const struggling = this._ema > 1 / 36; // well below the target: react sooner and in bigger steps
    if (this._qT < (struggling ? 0.75 : 2)) return;
    this._qT = 0;
    let pr = this._pr;
    if (this._ema > 1 / 50 && pr > this._prMin) pr = Math.max(this._prMin, pr - (struggling ? 0.15 : 0.1));
    else if (this._ema < 1 / 58 && pr < this._prMax) pr = Math.min(this._prMax, pr + 0.05);
    if (Math.abs(pr - this._pr) > 0.001) { this._pr = pr; this.pipeline.setPixelRatio(pr); }
  }

  start() {
    let frame = 0, first = true;
    this.renderer.setAnimationLoop(() => {
      // the first frame has dt 0 and time 0 (as THREE.Clock did); after that the real gap, capped below
      if (first) { first = false; this.timer.reset(); }
      this.timer.update();
      const raw = this.timer.getDelta();
      const dt = Math.min(raw, 0.1);
      const t = this.elapsed = this.timer.getElapsed();
      this._adaptQuality(raw, t);
      // sun shadows redraw every other frame (half the shadow cost; motion still looks smooth)
      const sm = this.renderer.shadowMap;
      if (sm.enabled) { sm.autoUpdate = false; if ((frame++ & 1) === 0) sm.needsUpdate = true; }
      this.world.update(dt, t);
      this.forestry?.update(dt, t);
      this.mode?.update(dt, t);
      for (const fn of this.updaters) fn(dt, t);
      this.input.endFrame();
      if (this.renderFrame) this.renderFrame(dt); // custom final draw, if a module sets one
      else this.pipeline.render(dt);
    });
  }

  onResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.pipeline.setSize(window.innerWidth, window.innerHeight);
  }
}
