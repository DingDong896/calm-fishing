import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

// Warm afternoon sun off to the side of the spawn view (which looks out to sea along +z):
// it lights the beach and the water's colour, but you're never staring into it.
const SUN_ELEVATION = 32;   // degrees above the horizon
const SUN_AZIMUTH = 78;     // degrees from +z toward +x

const SKY = { turbidity: 6, rayleigh: 2.4, mieCoefficient: 0.0035, mieDirectionalG: 0.72 };

/** Sky, warm sun + soft fill light, matching haze, and sky reflections (scene.environment). */
export function createSky(scene, renderer) {
  const sunDir = new THREE.Vector3().setFromSphericalCoords(
    1, THREE.MathUtils.degToRad(90 - SUN_ELEVATION), THREE.MathUtils.degToRad(SUN_AZIMUTH));

  const makeSky = () => {
    const sky = new Sky();
    sky.scale.setScalar(5000);
    const u = sky.material.uniforms;
    for (const k in SKY) u[k].value = SKY[k];
    u.sunPosition.value.copy(sunDir);
    return sky;
  };
  const sky = makeSky();
  scene.add(sky);

  // reflections for water, metal reel parts and glossy fish
  if (renderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(makeSky());
    scene.environment = pmrem.fromScene(envScene, 0, 0.1, 10000).texture;
    scene.environmentIntensity = 0.38;
    pmrem.dispose();
  }

  const sun = new THREE.DirectionalLight('#ffd3a0', 2.4);
  sun.position.copy(sunDir).multiplyScalar(100);
  scene.add(sun);
  scene.add(new THREE.HemisphereLight('#ffe2c0', '#b39a72', 0.8));

  scene.fog = new THREE.Fog('#f0d9be', 140, 950);
  return { sky, sun, sunDir };
}
