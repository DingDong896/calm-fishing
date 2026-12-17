/**
 * Eyes get used to the shade: the picture brightens gently when the camera is under the trees and
 * settles back in the open. Looks at the standing trees around the camera a few times a second.
 *
 *   const shade = new ShadeExposure(game); shade.update(dt) every frame
 */
const REACH = 9;        // metres a tree counts for
const MAX_GAIN = 0.75;  // brightest: 1.75x the open-air exposure
const CHECK = 0.25;     // seconds between looks at the trees

/** 0 in the open, 1 deep in the forest. Palms let the light through, so they don't count. */
export function canopyAt(x, z, trees, isStanding) {
  let sum = 0;
  for (const t of trees) {
    if (t.kind === 'palm') continue;
    const d = Math.hypot(t.x - x, t.z - z);
    if (d < REACH && isStanding(t.id)) sum += 1 - d / REACH;
  }
  const k = Math.min(1, Math.max(0, (sum - 1.2) / 2));
  return k * k * (3 - 2 * k);
}

export class ShadeExposure {
  constructor(game) {
    this.game = game;
    this.base = game.renderer.toneMappingExposure;
    this.value = this.target = 0;
    this._wait = 0;
    this._standing = (id) => game.forestry.stageOf(id).stage === 'tree';
  }

  update(dt) {
    const { camera, forestry, renderer } = this.game;
    if ((this._wait -= dt) <= 0) {
      this._wait = CHECK;
      const p = camera.position;
      const below = Math.min(1, Math.max(0, (16 - p.y) / 5)); // flying above the treetops: full light
      // the home island's trees only (forestry.trees also holds Pine Isle's, which keeps its own darker look)
      this.target = canopyAt(p.x, p.z, this.game.world.scenery?.trees ?? forestry.trees, this._standing) * below;
    }
    this.value += (this.target - this.value) * (1 - Math.exp(-dt * 1.6));
    const gain = renderer.shadowMap.enabled ? MAX_GAIN : MAX_GAIN * 0.35; // without shadows the forest is light already
    renderer.toneMappingExposure = this.base * (1 + gain * this.value);
  }
}
