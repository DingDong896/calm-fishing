import { createIsland, causticUniforms } from './Island.js';
import { createWater } from './Water.js';
import { createSky } from './Sky.js';
import { createDock } from './Dock.js';
import { createVillage } from './Village.js';
import { createFerry } from './Ferry.js';
import { createNature } from './Nature.js';
import { createHouse } from './House.js';
import { createScenery } from './Scenery.js';
import { createWildlife } from './Wildlife.js';
import { createPineIsle } from './PineIsleScene.js';

/** Builds the shared world once. Modes (shore, boat) just walk/sail around in it. */
export function createWorld(scene, renderer) {
  const skyBits = createSky(scene, renderer);
  const island = createIsland();
  const water = createWater(renderer);
  const dock = createDock();
  const village = createVillage();
  const ferry = createFerry();
  scene.add(island, water, dock, village.group, ferry.group, ferry.crate);
  const house = createHouse();
  scene.add(house.root);
  const nature = createNature(scene);
  const scenery = createScenery(scene);    // trees, rocks, cliffs, beach details, lighthouse
  const wildlife = createWildlife(scene);  // fish schools, turtle, dolphins, crabs, ducks
  const pineIsle = createPineIsle(scene, scenery, skyBits.fog); // the second island, out to the south-west

  // extra per-frame world callbacks (dt, t), run after the built-in parts in the order added;
  // new render/world modules register here instead of editing update() below
  const updaters = [];

  return {
    ...skyBits,
    island,
    water,
    dock,
    village,
    ferry,
    nature,
    scenery,
    wildlife,
    pineIsle,
    cameraPos: null, // set by main.js so wildlife can skip far-away creatures
    playerPos: null, // set by main.js so grass bends around the player
    house,
    /** Register fn(dt, t) to run every frame after the built-in world parts. Returns a remove function. */
    addUpdater(fn) {
      updaters.push(fn);
      return () => { const i = updaters.indexOf(fn); if (i >= 0) updaters.splice(i, 1); };
    },
    update(dt, t) {
      water.userData.update(dt, t); causticUniforms.uTime.value = t; nature.update(dt, t, this.cameraPos || undefined, this.playerPos || undefined); house.update(dt); scenery.update(dt, t); wildlife.update(dt, t, this.cameraPos || undefined);
      pineIsle.update(dt, t, this.cameraPos || undefined);
      for (let i = 0; i < updaters.length; i++) updaters[i](dt, t);
    },
  };
}
