import { Game } from './core/Game.js';
import { ShoreMode } from './modes/ShoreMode.js';
import { GalleryMode } from './modes/GalleryMode.js';
import { BoatMode } from './modes/BoatMode.js';
import { BuildMode } from './modes/BuildMode.js';
import { CatalogScreen } from './ui/CatalogScreen.js';
import { PostFX } from './core/PostFX.js';
import { Ambience } from './audio/Ambience.js';
import { ControlsHelp } from './ui/ControlsHelp.js';
import { Tips } from './ui/Tips.js';
import { HomeView } from './world/HomeView.js';
import { Boombox } from './world/Boombox.js';
import { StructureView } from './world/StructureView.js';
import { ConstructMode } from './modes/ConstructMode.js';
import { setDockLevel, DOCK } from './world/Dock.js';
import { createSubmerged } from './world/submerged.js';
import { VILLAGE } from './world/terrain.js';
import { loadFishParts } from './fishing/fishModel.js';
import { getFishPreview } from './catalog/FishPreview.js';
import { FISH } from './data/fish.js';
import { loadCharacterParts } from './player/Character.js';
import { loadBoatParts } from './world/Boat.js';
import { loadSceneryParts } from './world/Scenery.js';
import { loadTerrainTextures } from './world/terrainMaterial.js';
import { ShadeExposure } from './render/ShadeExposure.js';
import { Quality } from './render/Quality.js';
import { loadAxeParts } from './player/Axe.js';
import { loadRealAngler } from './player/RealAngler.js';
import { loadRealSkiff } from './world/RealSkiff.js';
import { loadRealFerry } from './world/Ferry.js';
import { startUpdateCheck } from './core/UpdateCheck.js';
import { Settings } from './core/Settings.js';
import { applySettings } from './core/applySettings.js';
import { SettingsScreen } from './ui/SettingsScreen.js';
import { WebGLRenderer } from 'three';
import { initLoaders, onLoadProgress, beginLoadTask, resetLoadProgress } from './core/loadModel.js';

// ---- boot order: settings -> renderer -> loaders -> preload -> game -> shader compile -> fade in
// 1) settings first, so they can decide what to download and how the renderer is made
const settings = new Settings();
Quality.attach(settings);

// 2) the renderer exists before the preload: KTX2 textures need detectSupport(renderer)
//    (every preset draws through the post-processing chain, which does its own anti-aliasing; a
//    multisampled canvas would only cost time)
const renderer = new WebGLRenderer({ antialias: false });
await initLoaders(renderer);

// the loading bar follows the real downloads (and the shader compile below)
const loadingBar = document.getElementById('loading-bar');
const loadingFill = loadingBar?.firstElementChild;
document.getElementById('loading')?.classList.add('has-progress');
let shownPct = 0; // never moves back when a late task (sky, terrain) joins the count
const showProgress = (p) => {
  const pct = shownPct = Math.max(shownPct, Math.min(100, Math.round(p)));
  if (loadingFill) loadingFill.style.width = `${pct}%`;
  loadingBar?.setAttribute('aria-valuenow', String(pct));
};
const stopProgress = onLoadProgress(({ fraction }) => showProgress(fraction * 100));

// 3) the Blender-made fish, angler, boats, plants, axe and ground textures load before
//    anything builds them
// the shader step is registered up front so the bar never jumps back after the downloads finish
const shaderTask = beginLoadTask('shaders');
await Promise.all([loadFishParts(), loadCharacterParts(), loadBoatParts(), loadSceneryParts(), loadAxeParts(), loadTerrainTextures(), loadRealSkiff(), loadRealFerry(),
  Quality.get('character') !== 'simple' && loadRealAngler()]); // the Simple angler skips the rig download

// 4) the game, on the renderer made above
const game = new Game(document.body, renderer);
game.world.cameraPos = game.camera.position;

// the dock is built to whatever stage the save has reached (before the boat moors to it)
setDockLevel(game.dockUpgrades?.level ?? 1);

const shore = new ShoreMode(game);
game.world.playerPos = shore.player.object.position;
const boat = new BoatMode(game, shore);
const gallery = new GalleryMode(game);
const homeView = new HomeView(game);
const build = new BuildMode(game, shore, homeView);
const builtView = new StructureView(game, game.structure);
game.builtView = builtView;
const construct = new ConstructMode(game, shore, builtView);
const boombox = new Boombox(game, shore);
game.boombox = boombox;
shore.boatMode = boat;
game.registerMode('shore', shore);
game.registerMode('boat', boat);
game.registerMode('gallery', gallery);
game.registerMode('build', build);
game.registerMode('construct', construct);
game.setMode(location.hash === '#gallery' ? 'gallery' : 'shore');

// G toggles the fish gallery, returning to whichever mode you were in (shore or boat)
let returnTo = 'shore';
game.updaters.push(() => {
  if (!game.input.wasPressed('KeyG') || game.mode === build) return;
  if (game.mode === gallery) {
    game.setMode(returnTo);
    game.hud.say('Hold Space to cast');
  } else {
    returnTo = game.mode === boat ? 'boat' : 'shore';
    shore.fishing.cancel('');
    game.setMode('gallery');
  }
});

// the boat keeps floating (and can be pushed off a beach) while you're ashore
game.updaters.push((dt, t) => { if (game.mode !== boat) boat.idle(dt, t); });

game.catalogScreen = new CatalogScreen(game); // C opens the fish catalog

// village crops, the supply ferry, and timed economy events (crops ripening, deliveries arriving)
let ecoTick = 0;
game.updaters.push((dt, t) => {
  ecoTick -= dt;
  if (ecoTick <= 0) { ecoTick = 0.5; game.economy?.update?.(Date.now()); }
  game.world.village.update(game.economy, t);
  game.world.ferry.update(game.economy, dt, t);
});

// ---- Phase 3: dock stages, boats, furniture, music
game.dockUpgrades?.subscribe(() => {
  setDockLevel(game.dockUpgrades.level);
  PostFX.shadows(game.world.dock);
  if (game.mode !== boat) boat.moor(); // the boat ties up at the new stage's mooring
});
game.boats?.subscribe(() => {
  const eq = game.boats.equippedBoat;
  if (eq && eq.id !== boat.boat.userData.boatId) { boat.setBoat(eq); if (game.mode !== boat) boat.moor(); }
});

// extra E stations: the harbourmaster's board (dock + boats), a furniture catalogue
// at the market, and the radio on your nearest speaker
const stations = game.world.village.stations;
stations.push(
  { id: 'harbour', x: DOCK.x - 2.6, z: DOCK.z0 + 1.6, r: 2.0, screen: 'dock', label: () => '[E] Harbourmaster · dock upgrades & boats' },
  { id: 'furniture', x: VILLAGE.x + 6.6, z: VILLAGE.z + 5.2, r: 1.8, screen: 'furniture', label: () => '[E] Furniture catalogue' },
);
const radioStation = { id: 'radio', x: 9999, z: 9999, r: 1.6, screen: 'radio', label: () => `[E] ${game.music?.stationName || 'Island Radio'}` };
stations.push(radioStation);

game.updaters.push((dt, t) => {
  homeView.update(dt, t);
  // music comes from the speakers you've placed: full volume close by, fading out ~16 m away
  const ear = game.mode === boat ? boat.boat.position : shore.player.object.position;
  let nearest = Infinity, nearestPos = null;
  const bp = boombox.position();
  for (const p of [...homeView.musicPositions(), ...builtView.musicPositions(), ...(bp ? [bp] : [])]) {
    const d = p.distanceTo(ear);
    if (d < nearest) { nearest = d; nearestPos = p; }
  }
  const indoors = game.world.house.contains(ear.x, ear.z);
  const prox = nearestPos ? (indoors && game.world.house.contains(nearestPos.x, nearestPos.z) ? 1 : Math.max(0, Math.min(1, 1 - (nearest - 4) / 12))) : 0;
  game.music?.setProximity?.(prox);
  const lvl = game.music?.level?.() ?? 0;
  const kick = lvl > 0.005 ? game.music?.kick?.() ?? 0 : 0;
  boombox.update(dt, t, lvl, kick);
  builtView.update(dt, t, lvl, kick, lvl > 0.005 ? game.music?.bass?.() ?? 0 : 0);
  if (nearestPos) { radioStation.x = nearestPos.x; radioStation.z = nearestPos.z; } else { radioStation.x = radioStation.z = 9999; }
});

// soft shadows following the player
const fx = new PostFX(game);
game.fx = fx;
const w = game.world;
PostFX.shadows(w.island);                  // trees, rocks, palms (terrain receives)
w.island.children[0].castShadow = false;   // the terrain itself only receives
PostFX.shadows(w.dock);
PostFX.shadows(w.village.group);
PostFX.shadows(w.house.root);

PostFX.shadows(w.ferry.group);
PostFX.shadows(w.ferry.crate);
PostFX.shadows(shore.player.object);

// on Low, hulls, posts and rocks fade into the sea below the surface instead of stopping at it
const ROCKS = /^(pine )?(rock_[abc]|driftwood|logs)$/;
game.submerged = createSubmerged(game.scene, w.water, () => ({
  meshes: [w.dock, w.ferry.group, boat.boat, game.scene.getObjectByName('pine isle detail')],
  sets: [...(w.scenery.lod?.sets ?? []), ...(w.pineIsle.rockSets ?? [])].filter((s) => ROCKS.test(s.name)),
}));
game.updaters.push(() => {
  const p = (game.mode === boat ? boat.boat : shore.player.object).position;
  fx.followShadow(game.mode === gallery ? game.camera.position : p);
});

// the picture brightens a little under the trees, like eyes getting used to the shade
const shade = new ShadeExposure(game);
game.updaters.push((dt) => shade.update(dt));

// compact controls help (H) instead of the long hint line
const help = new ControlsHelp(game);
game.updaters.push(() => help.update());

// first-time tips, one at a time
const tips = new Tips(game);
game.updaters.push((dt) => tips.update(dt));

// ocean, wind and gulls
const ambience = new Ambience(game.sfx);
game.updaters.push((dt, t) => ambience.update(dt, t, game.camera.position));

// settings (Esc / O / the cog chip): graphics, FPS counter, sound, mouse
game.settings = settings;
new SettingsScreen(game);
applySettings(game, { ambience, rig: shore.rig });

// the last step (sky, then the shaders) can take several seconds with no downloads to show: name it
// and let the bar keep creeping towards the end, so the loading screen never looks stuck
const loadingNote = document.querySelector('#loading p');
if (loadingNote) loadingNote.textContent = 'Preparing the sea…';
const creepFrom = shownPct, creepStart = performance.now();
const creep = setInterval(() => showProgress(creepFrom + (99 - creepFrom) * (1 - Math.exp(-(performance.now() - creepStart) / 4000))), 150);

// the sky is ready before the fade-in, so it never pops in (a slow connection waits 8 s at most)
await Promise.race([game.world.skyReady, new Promise((r) => setTimeout(r, 8000))]);

// 5) compile the scene's shaders behind the loading screen (in parallel where the browser
//    supports it). Never blocks the boot for long: a failure or a slow driver just falls back to
//    compiling on the first frames, as before.
{
  try {
    await Promise.race([
      fx.ready.then(() => fx.stack?.compilePasses?.()).then(() => game.pipeline.compileAsync()).then(() => game.pipeline.warmDraw()),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  } catch (e) {
    console.warn('Shader pre-compile skipped', e);
  }
  // the fish portrait studio too (its own graphics context and lighting): made on the first bite, it held up a frame
  try {
    await Promise.race([getFishPreview().warm(FISH[0]), new Promise((resolve) => setTimeout(resolve, 3000))]);
  } catch (e) {
    console.warn('Fish portraits set up later', e);
  }
  clearInterval(creep);
  shaderTask.end();
}

game.start();

// 6) fade the loading screen once a few frames have drawn
{
  const loading = document.getElementById('loading');
  const done = () => { stopProgress(); resetLoadProgress(); };
  if (loading) {
    let frames = 0;
    const tick = () => {
      if (++frames < 4) { requestAnimationFrame(tick); return; }
      loading.classList.add('done');
      setTimeout(() => { loading.remove(); done(); }, 900);
    };
    requestAnimationFrame(tick);
  } else done();
}

window.game = game; // handy for poking around in the browser console
startUpdateCheck(); // live updates: tells players when a new version has gone live
