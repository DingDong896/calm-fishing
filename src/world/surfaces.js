import * as THREE from 'three';

/**
 * Real surfaces for everything people built on the island: the cottage, the village stalls, the dock,
 * built pieces and furniture. A few shared photo textures (public/textures/surfaces, made by
 * tools/surfaces-pack.mjs) with most of their own colour taken out, tinted per material, so one wood
 * texture gives weathered dock planks, dark posts and honey furniture alike.
 *
 *   loadSurfaces()                 download them (start-up, with the scenery). Never rejects.
 *   surface(kind, color, opts)     a cached MeshStandardMaterial with that texture and tint.
 *                                  Before loading, in Node or if a file is missing: plain colour.
 *   fitSurfaceUVs(root)            texture coordinates in metres for every mesh under root that wears a
 *                                  surface, so a 3 m beam and a 20 cm crate show the same grain size.
 *                                  Call before mergeStatic (it needs each part's own size).
 *   boxMapped(material, mode)      the same in the shader, for instanced boxes of any size (built pieces).
 *
 * Grain modes: 'grain' runs the texture along each part's longest side (planks, posts, beams),
 * 'level' keeps it level (wall boards, stone courses, roof tiles run down the slope).
 */
export const SURFACES = {
  wood:    { tile: 1.3, rough: 0.82, normal: 0.9, mode: 'grain' },
  siding:  { tile: 1.5, rough: 0.72, normal: 1.0, mode: 'level' },
  plaster: { tile: 2.2, rough: 0.92, normal: 0.7, mode: 'level' },
  floor:   { tile: 1.5, rough: 0.6,  normal: 0.7, mode: 'grain' },
  metal:   { tile: 0.9, rough: 0.55, normal: 0.6, mode: 'grain' },
  stone:   { tile: 1.5, rough: 0.92, normal: 1.0, mode: 'level' },
  rope:    { tile: 0.1, rough: 0.95, normal: 1.0, mode: 'grain' },
  canvas:  { tile: 0.7, rough: 0.95, normal: 0.8, mode: 'grain' },
  tiles:   { tile: 1.5, rough: 0.85, normal: 1.0, mode: 'level' },
  slate:   { tile: 2.4, rough: 0.72, normal: 1.0, mode: 'level' },  // the built roof styles: slates,
  thatch:  { tile: 0.9, rough: 0.95, normal: 1.0, mode: 'level' },  // reed thatch (stems run down the slope)
  tin:     { tile: 1.12, rough: 0.42, normal: 1.0, mode: 'level' }, // and corrugated tin
  finish:  { tile: 1.1, rough: 0.5,  normal: 0.45, mode: 'grain' }, // furniture: stained, oiled wood
  roof:    { tile: 1.5, rough: 0.85, normal: 1.0, mode: 'level', dir: 'foliage/', file: 'roof' }, // the lighthouse hut's tiles, in their own colour
};

const TEX = {};          // kind -> { map, normalMap }
const CACHE = new Map(); // key -> material
let loading = null;

const HAS_DOM = typeof document !== 'undefined';

/** Download every surface texture (each kind once). Resolves when done, also on errors. */
export function loadSurfaces() {
  if (!HAS_DOM) return Promise.resolve();
  if (loading) return loading;
  const base = `${import.meta.env?.BASE_URL ?? '/'}textures/`;
  const loader = new THREE.TextureLoader();
  const one = async (kind) => {
    const s = SURFACES[kind], dir = base + (s.dir || 'surfaces/'), name = s.file || kind;
    const [map, normalMap] = await Promise.all([loader.loadAsync(`${dir}${name}_c.webp`), loader.loadAsync(`${dir}${name}_n.jpg`)]);
    map.colorSpace = THREE.SRGBColorSpace;
    for (const t of [map, normalMap]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; }
    TEX[kind] = { map, normalMap };
  };
  loading = Promise.allSettled(Object.keys(SURFACES).map(one)).then((all) => {
    for (const r of all) if (r.status === 'rejected') console.warn('Surface texture not loaded, using plain colour', r.reason);
  });
  return loading;
}

/**
 * The shared material for a surface in one colour.
 * opts: rough, metal, normal (strength), side, vertexColors, emissive, emissiveIntensity, env (sky light, 0..1:
 * less for rooms the sky can't see into), mode, tile, name
 */
export function surface(kind, color = '#ffffff', opts = {}) {
  const s = SURFACES[kind];
  const c = new THREE.Color(color); // may be brighter than white (a lifted tint)
  const key = `${kind}|${c.r.toFixed(4)},${c.g.toFixed(4)},${c.b.toFixed(4)}|${JSON.stringify(opts)}|${TEX[kind] ? 1 : 0}`;
  let m = CACHE.get(key);
  if (m) return m;
  const t = TEX[kind];
  m = new THREE.MeshStandardMaterial({
    color: c, roughness: opts.rough ?? s.rough, metalness: opts.metal ?? 0,
    side: opts.side ?? THREE.FrontSide, vertexColors: !!opts.vertexColors, envMapIntensity: opts.env ?? 1,
    ...(opts.emissive ? { emissive: opts.emissive, emissiveIntensity: opts.emissiveIntensity ?? 1 } : {}),
    ...(t ? { map: t.map, normalMap: t.normalMap } : {}),
  });
  if (t) m.normalScale.setScalar(opts.normal ?? s.normal);
  m.name = opts.name || `${kind} ${m.color.getHexString()}`;
  m.userData.surface = { kind, tile: opts.tile ?? s.tile, mode: opts.mode ?? s.mode };
  CACHE.set(key, m);
  return m;
}

/** Are the textures in? (false in Node and before loadSurfaces finished) */
export const surfacesReady = () => Object.keys(TEX).length > 0;

// ------------------------------------------------------------------ texture coordinates on the CPU
const _n = new THREE.Vector3(), _p = new THREE.Vector3(), _h = new THREE.Vector3(), _w = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** A small stable number from a position, so neighbouring parts don't show the same patch of grain. */
const hash = (x, y, z) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return s - Math.floor(s); };

/**
 * Write metre-based texture coordinates into one geometry (in place).
 * scale: the part's own scale (so a stretched unit cylinder still gets the right grain size).
 */
export function metricUVs(geo, { tile = 1, mode = 'grain', scale = null, offset = [0, 0] } = {}) {
  const pos = geo.attributes.position;
  if (!pos) return geo;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const nor = geo.attributes.normal;
  const sx = Math.abs(scale?.x ?? 1), sy = Math.abs(scale?.y ?? 1), sz = Math.abs(scale?.z ?? 1);
  if (!geo.boundingBox) geo.computeBoundingBox();
  const ext = geo.boundingBox.getSize(new THREE.Vector3()).multiply(_w.set(sx, sy, sz));
  const uv = new Float32Array(pos.count * 2);
  const P = geo.parameters || {};
  const round = (geo.type === 'CylinderGeometry' || geo.type === 'ConeGeometry') && geo.attributes.uv;
  // tubes and rings: along and around, from their own coordinates (rope, hoops, tyres)
  const ring = geo.attributes.uv && (geo.type === 'TubeGeometry' ? [P.path.getLength() * sx, Math.PI * 2 * P.radius * sx]
    : geo.type === 'TorusGeometry' ? [P.arc * P.radius * sx, Math.PI * 2 * P.tube * sx] : null);
  const [ou, ov] = offset;
  for (let i = 0; i < pos.count; i++) {
    _p.set(pos.getX(i) * sx, pos.getY(i) * sy, pos.getZ(i) * sz);
    _n.set(nor.getX(i) / sx, nor.getY(i) / sy, nor.getZ(i) / sz).normalize();
    const ax = Math.abs(_n.x), ay = Math.abs(_n.y), az = Math.abs(_n.z);
    let u, v;
    if (ring) {
      u = geo.attributes.uv.getX(i) * ring[0]; v = geo.attributes.uv.getY(i) * ring[1];
    } else if (round && ay < 0.7) {
      // round side: around and along the post; along = the grain when the post is long
      const r = Math.max(P.radiusTop ?? 0, P.radiusBottom ?? P.radius ?? 0) * Math.max(sx, sz);
      const around = geo.attributes.uv.getX(i) * Math.PI * 2 * r, along = _p.y;
      if (mode === 'grain' && ext.y >= r * 2) { u = along; v = around; } else { u = around; v = along; }
    } else if (mode === 'level' && ay < 0.92) {
      // u along the level line of the face, v down its slope (wall boards stay level, tiles run downhill)
      _h.crossVectors(UP, _n).normalize();
      _w.crossVectors(_n, _h);
      u = _p.dot(_h); v = _p.dot(_w);
    } else {
      // the face's two axes; in grain mode the longer one carries the grain (u)
      let a, b, ea, eb;
      if (ay >= ax && ay >= az) { a = _p.x; b = _p.z; ea = ext.x; eb = ext.z; }
      else if (ax >= az) { a = _p.z; b = _p.y; ea = ext.z; eb = ext.y; }
      else { a = _p.x; b = _p.y; ea = ext.x; eb = ext.y; }
      if (mode === 'grain' && eb > ea) { u = b; v = a; } else { u = a; v = b; }
    }
    uv[i * 2] = u / tile + ou; uv[i * 2 + 1] = v / tile + ov;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * Give every mesh under root that wears a surface material metre-based texture coordinates. Geometries
 * are copied first (they may be shared with parts of another size). Parts in 'grain' mode get a random
 * offset so two crates side by side don't match.
 */
export function fitSurfaceUVs(root, { skip = [] } = {}) {
  const skipped = new Set(skip);
  const visit = (o) => {
    if (skipped.has(o)) return;
    if (o.isMesh && !o.isInstancedMesh && !o.userData.keepUV) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      // a part wearing several materials takes its coordinates from the one named in userData.surfaceUV
      const want = o.userData.surfaceUV;
      const s = (mats.find((m) => want && m?.userData?.surface?.kind === want) || mats.find((m) => m?.userData?.surface))?.userData.surface;
      if (s) {
        const geo = o.geometry.clone();
        const off = s.mode === 'grain' ? [hash(o.position.x, o.position.y, o.position.z), hash(o.position.z, o.position.x, o.position.y)] : [0, 0];
        o.geometry = metricUVs(geo, { tile: s.tile, mode: s.mode, scale: o.scale, offset: off });
      }
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
  return root;
}

// ------------------------------------------------------------------ texture coordinates in the shader
/**
 * For InstancedMesh boxes that are stretched to any size per instance (built walls, floors, roofs):
 * the texture coordinates are worked out in the vertex shader from the instance's own size.
 * mode 'grain' | 'level'; 'level' is anchored in the world so boards line up from piece to piece.
 */
export function boxMapped(mat, mode = 'grain') {
  const s = mat.userData.surface;
  if (!s || !mat.map) return mat;
  const tile = s.tile;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
      {
        vec3 sc = vec3(1.0), off = vec3(0.0);
        mat4 im = mat4(1.0);
        #ifdef USE_INSTANCING
          im = instanceMatrix;
          sc = vec3(length(im[0].xyz), length(im[1].xyz), length(im[2].xyz));
          off = im[3].xyz;
        #endif
        vec3 lp = position * sc, an = abs(normal);
        vec2 bu;
        ${mode === 'level' ? `
        vec3 wp = (modelMatrix * im * vec4(position, 1.0)).xyz;
        vec3 wn = normalize(mat3(modelMatrix) * mat3(im) * (normal / sc));
        if (abs(wn.y) < 0.92) {
          vec3 h = normalize(cross(vec3(0.0, 1.0, 0.0), wn));
          bu = vec2(dot(wp, h), dot(wp, cross(wn, h)));
        } else bu = wp.xz;` : `
        float r = fract(sin(dot(off, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        if (an.y >= an.x && an.y >= an.z) bu = sc.x >= sc.z ? lp.xz : lp.zx;
        else if (an.x >= an.z) bu = sc.z >= sc.y ? lp.zy : lp.yz;
        else bu = sc.x >= sc.y ? lp.xy : lp.yx;
        bu += vec2(r * 7.0, r * 3.0);`}
        bu /= ${tile.toFixed(3)};
        #ifdef USE_MAP
          vMapUv = bu;
        #endif
        #ifdef USE_NORMALMAP
          vNormalMapUv = bu;
        #endif
      }`);
  };
  mat.customProgramCacheKey = () => `boxmap-${mode}-${tile}`;
  return mat;
}

// ------------------------------------------------------------------ helpers for builders
/**
 * Move a group's parts into `parent` with the group's placement baked in, so mergeStatic can join them
 * with the parent's other parts (a crate made of twenty boards costs no extra draw call).
 */
export function bakeInto(parent, group) {
  group.updateMatrix();
  for (const c of [...group.children]) {
    c.applyMatrix4(group.matrix);
    parent.add(c);
  }
  return parent;
}

/**
 * A slatted wooden crate (boards with gaps, corner posts, a boarded lid) as loose parts in a group,
 * base at y = 0. Use bakeInto to drop it into a parent.
 */
export function crateParts(w, h, d, wood, frame = wood) {
  const g = new THREE.Group();
  const add = (sx, sy, sz, x, y, z, m = wood) => { const b = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m); b.position.set(x, y, z); g.add(b); };
  const t = 0.018, n = Math.max(2, Math.round(h / 0.14)), bh = (h - 0.02) / n;
  for (let i = 0; i < n; i++) {
    const y = 0.01 + bh * (i + 0.5);
    for (const s of [-1, 1]) {
      add(w - 0.01, bh - 0.022, t, 0, y, s * (d / 2 - t / 2));
      add(t, bh - 0.022, d - 0.05, s * (w / 2 - t / 2), y, 0);
    }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(0.045, h, 0.045, sx * (w / 2 - 0.03), h / 2, sz * (d / 2 - 0.03), frame);
  const lid = Math.max(2, Math.round(w / 0.12));
  for (let i = 0; i < lid; i++) add((w - 0.02) / lid - 0.012, t, d - 0.01, -w / 2 + (w / lid) * (i + 0.5), h - t / 2, 0);
  add(w - 0.04, 0.02, d - 0.04, 0, 0.01, 0, frame);
  return g;
}

/**
 * A painted sign board: real wood grain under the paint, a painted border and the text in cream,
 * readable from both sides (each face carries its own unmirrored copy). Edges in the frame wood.
 * Returns a Mesh w x h x depth, centred.
 */
export function signBoard(text, w, h, bg = '#2f5d4a', { depth = 0.045, edge = null, ink = '#f2ead4' } = {}) {
  const edgeMat = edge || surface('wood', '#6b5642');
  const geo = new THREE.BoxGeometry(w, h, depth);
  if (!HAS_DOM) return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: bg }));
  const cw = 1024, ch = Math.max(64, Math.round(cw * h / w));
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const g = cv.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, cw, ch);
  const img = TEX.wood?.map?.image;
  if (img) { // the grain shows through the paint
    g.globalCompositeOperation = 'multiply';
    const s = ch * 1.6;
    for (let x = 0; x < cw; x += s) g.drawImage(img, x, 0, s, s);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = bg; g.globalAlpha = 0.45; g.fillRect(0, 0, cw, ch); g.globalAlpha = 1;
  }
  const b = Math.round(ch * 0.07);
  g.strokeStyle = ink; g.globalAlpha = 0.85; g.lineWidth = Math.max(4, Math.round(ch * 0.035));
  g.strokeRect(b, b, cw - 2 * b, ch - 2 * b); g.globalAlpha = 1;
  g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = Math.round(ch * 0.5);
  g.font = `700 ${size}px Georgia, 'Times New Roman', serif`;
  while (g.measureText(text).width > cw - 4 * b && size > 10) { size -= 4; g.font = `700 ${size}px Georgia, 'Times New Roman', serif`; }
  g.fillText(text, cw / 2, ch / 2 + size * 0.05);
  // weathering: the paint has worn a little at random
  let r = text.length * 977 + 13;
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  g.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 260; i++) {
    g.fillStyle = rand() < 0.5 ? 'rgba(40,30,20,0.16)' : 'rgba(255,250,235,0.10)';
    const x = rand() * cw, y = rand() * ch, s = 1 + rand() * 4;
    g.fillRect(x, y, s * (1 + rand() * 3), s);
  }
  g.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.78, ...(TEX.wood ? { normalMap: TEX.wood.normalMap, normalScale: new THREE.Vector2(0.35, 0.35) } : {}) });
  const mesh = new THREE.Mesh(geo, [edgeMat, edgeMat, edgeMat, edgeMat, face, face]);
  mesh.userData.keepUV = true;
  return mesh;
}
