import { BufferAttribute, Mesh, Object3D } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Fewer draw calls for things built from many small parts that never move on their own (market
 * stalls, the cottage). Every draw call costs time on the CPU and in the graphics driver whether the
 * part covers one pixel or a thousand, and on laptop graphics a few hundred small ones add up to
 * several milliseconds a frame.
 *
 * mergeStatic(root, { skip }) joins the leaf meshes that sit directly under the same parent and share
 * a material (and shadow, order and visibility flags) into one mesh in that parent. Groups are kept, so
 * a group can still be shown, hidden or moved; only the joined parts can no longer move one by one.
 *
 * Left as they are: meshes with children, instanced, skinned or morphing meshes, see-through or
 * multi-material meshes, meshes with their own onBeforeRender, and everything under an object in `skip`.
 * The original geometries are not disposed: they may be shared with other objects.
 * Returns { before, after }: how many meshes were merged, and into how many.
 */
export function mergeStatic(root, { skip = [] } = {}) {
  const skipped = new Set(skip);
  const stats = { before: 0, after: 0 };
  const visit = (parent) => {
    if (skipped.has(parent)) return;
    const buckets = new Map();
    for (const o of [...parent.children]) {
      if (o.children.length) { visit(o); continue; }
      if (!mergeable(o) || skipped.has(o)) continue;
      const key = bucketKey(o);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(o);
    }
    for (const list of buckets.values()) {
      if (list.length < 2) continue;
      const merged = join(list);
      if (!merged) continue;
      for (const o of list) parent.remove(o);
      parent.add(merged);
      stats.before += list.length; stats.after++;
    }
  };
  visit(root);
  return stats;
}

const plainRender = Object3D.prototype.onBeforeRender;

function mergeable(o) {
  if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.visible) return false;
  if (Array.isArray(o.material) || o.material.transparent || o.onBeforeRender !== plainRender) return false;
  const g = o.geometry;
  if (!g || g.isInstancedBufferGeometry || Object.keys(g.morphAttributes).length) return false;
  // userData may only hold simple flags (noShadow, noCameraHit...): anything else may be looked up later
  return Object.values(o.userData).every((v) => v === null || typeof v !== 'object');
}

function bucketKey(o) {
  const attrs = Object.entries(o.geometry.attributes).map(([n, a]) => `${n}${a.itemSize}${a.normalized ? 'n' : ''}`).sort().join(',');
  return [o.material.uuid, o.castShadow, o.receiveShadow, o.renderOrder, o.frustumCulled, o.layers.mask, attrs, JSON.stringify(o.userData)].join('|');
}

/** One geometry in the parent's space; triangles of mirrored parts are turned back the right way round. */
function join(list) {
  const geos = list.map((o) => {
    o.updateMatrix();
    const g = o.geometry.clone();
    if (!g.index) g.setIndex(new BufferAttribute(Uint32Array.from({ length: g.attributes.position.count }, (_, i) => i), 1));
    g.applyMatrix4(o.matrix);
    if (o.matrix.determinant() < 0) {
      const idx = g.index.array.slice();
      for (let i = 0; i + 2 < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
      g.setIndex(new BufferAttribute(idx, 1));
    }
    g.groups.length = 0;
    return g;
  });
  const geo = mergeGeometries(geos, false);
  if (!geo) return null;
  geo.computeBoundingSphere();
  const first = list[0], mesh = new Mesh(geo, first.material);
  mesh.name = first.parent.name ? `${first.parent.name} (merged)` : 'merged';
  mesh.castShadow = first.castShadow; mesh.receiveShadow = first.receiveShadow;
  mesh.renderOrder = first.renderOrder; mesh.frustumCulled = first.frustumCulled;
  mesh.layers.mask = first.layers.mask;
  Object.assign(mesh.userData, first.userData);
  return mesh;
}
