import * as THREE from 'three';
import { loadGLTF } from '../core/loadModel.js';

// public/models/axe_parts.glb (tools/blender/axelab.py): the hatchet, grip at the origin,
// handle up +y, edge facing +z, coloured with vertex colours (ash handle, steel head).
let AXE = null;
export async function loadAxeParts(url = `${import.meta.env?.BASE_URL ?? '/'}models/axe_parts.glb`) {
  try {
    const gltf = await loadGLTF(url);
    gltf.scene.traverse((o) => { if (o.isMesh && o.name === 'axe') AXE = o.geometry; });
  } catch (e) {
    console.warn('Axe model not loaded, using a simple one', e);
  }
  return !!AXE;
}

/** A simple hatchet from boxes, for when the Blender model didn't load. */
function fallbackAxe() {
  const g = new THREE.Group();
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 0.53, 8), new THREE.MeshStandardMaterial({ color: '#a7743f', roughness: 0.7 }));
  handle.position.y = 0.175;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.1, 0.15), new THREE.MeshStandardMaterial({ color: '#7e878d', metalness: 0.6, roughness: 0.4 }));
  head.position.set(0, 0.38, 0.04);
  g.add(handle, head);
  return g;
}

/** The hatchet as an object to hold: grip at the origin. */
export function createAxe() {
  if (!AXE) return fallbackAxe();
  const m = new THREE.Mesh(AXE, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
  m.castShadow = true;
  return m;
}
