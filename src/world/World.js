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
    cameraPos: null, // set by main.js so wildlife can skip far-away creatures
    house,
    update(dt, t) { water.userData.update(dt, t); causticUniforms.uTime.value = t; nature.update(dt, t); house.update(dt); scenery.update(dt, t); wildlife.update(dt, t, this.cameraPos || undefined); },
  };
}
