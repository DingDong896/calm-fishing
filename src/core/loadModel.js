// Loads Blender-made .glb models through ONE shared GLTFLoader.
//
// Decoders: the meshopt decoder and the KTX2 (Basis) texture loader are imported dynamically,
// never at the top of this file, because tests load this module in Node (fishModel.js imports
// it). Call initLoaders(renderer) once after the renderer exists and before the preload; KTX2
// needs detectSupport(renderer) before it can parse anything. Models without compressed
// textures load fine without initLoaders (the tests and today's boot rely on that).
//
// .glb.json fallback: some web hosts can't serve .glb files. tools/glb2json.mjs can write a
// models/<name>.glb.json ({ glb: base64 }) next to each .glb in dist/, but it is a manual step:
// `npm run build` and the GitHub Pages workflow do NOT run it, so normally no .json copy ships.
// If the .glb can't be fetched (or the host answers with an HTML page), loadGLTF tries the
// .json copy; when that is missing too, the load rejects with the original problem.
//
// Progress: onLoadProgress(cb) reports { done, total, fraction, url } while files download.
// beginLoadTask(label) lets other start-up work (e.g. shader compiling) share the same bar.

let _loader = null;       // the cached GLTFLoader (created on first use)
let _loaderPromise = null;
let _initPromise = null;  // initLoaders() in flight / done
let _ktx2 = null;

/** The one shared GLTFLoader (meshopt decoder attached). */
export function getGLTFLoader() {
  if (!_loaderPromise) {
    _loaderPromise = (async () => {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      _loader = new GLTFLoader();
      try {
        const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
        _loader.setMeshoptDecoder(MeshoptDecoder);
      } catch (e) {
        console.warn('Meshopt decoder unavailable; meshopt-compressed models will not load', e);
      }
      return _loader;
    })();
  }
  return _loaderPromise;
}

/**
 * Prepare the decoders that need the renderer (KTX2 textures). Safe to call more than once;
 * later calls return the first promise. Never rejects: on failure KTX2 stays off and a warning
 * is logged, so the game still boots with uncompressed assets.
 * @param {THREE.WebGLRenderer} renderer
 * @param {{ transcoderPath?: string }} [opts] folder serving basis_transcoder.{js,wasm}.
 *        Default '' = three r0.187's own copies, referenced via new URL(..., import.meta.url)
 *        inside KTX2Loader, so Vite bundles them into dist/assets/ and they always match three.
 */
export function initLoaders(renderer, { transcoderPath = '' } = {}) {
  if (!renderer) return getGLTFLoader(); // nothing renderer-bound to set up (e.g. Node)
  if (_initPromise) return _initPromise;
  _initPromise = (async () => {
    const loader = await getGLTFLoader();
    try {
      const { KTX2Loader } = await import('three/examples/jsm/loaders/KTX2Loader.js');
      _ktx2 = new KTX2Loader();
      if (transcoderPath) _ktx2.setTranscoderPath(transcoderPath);
      _ktx2.detectSupport(renderer);
      loader.setKTX2Loader(_ktx2);
    } catch (e) {
      console.warn('KTX2 loader unavailable; KTX2 textures will not load', e);
    }
    return loader;
  })();
  return _initPromise;
}

/** Free the KTX2 transcoder workers (e.g. if the renderer is ever thrown away). */
export function disposeLoaders() {
  _ktx2?.dispose();
  _ktx2 = null;
  _initPromise = null;
  _loader?.setKTX2Loader(null);
}

// ---------------------------------------------------------------- progress
const _listeners = new Set();
const _tasks = new Map(); // id -> { label, f (0..1), done }
let _taskId = 0;

/**
 * Listen to loading progress. cb({ done, total, fraction, url }) fires whenever a tracked file
 * or task starts, advances or finishes. fraction is 0..1 over everything tracked so far.
 * @returns {() => void} unsubscribe
 */
export function onLoadProgress(cb) {
  _listeners.add(cb);
  return () => _listeners.delete(cb);
}

/** Current progress snapshot (same shape as the callback argument). */
export function getLoadProgress(label = '') {
  let done = 0, sum = 0;
  for (const t of _tasks.values()) { if (t.done) done++; sum += t.done ? 1 : t.f; }
  const total = _tasks.size;
  return { done, total, fraction: total ? sum / total : 1, url: label };
}

function _emit(label) {
  if (!_listeners.size) return;
  const p = getLoadProgress(label);
  for (const cb of _listeners) { try { cb(p); } catch (e) { console.error(e); } }
}

/**
 * Track any start-up job on the same progress bar.
 * @returns {{ update(f: number): void, end(): void }}
 */
export function beginLoadTask(label = '') {
  const id = ++_taskId;
  const t = { label, f: 0, done: false };
  _tasks.set(id, t);
  _emit(label);
  return {
    update(f) { if (t.done) return; t.f = Math.max(0, Math.min(1, f)); _emit(label); },
    end() { if (t.done) return; t.done = true; t.f = 1; _emit(label); },
  };
}

/** Forget finished tasks (call after the loading screen is gone, before any later loads). */
export function resetLoadProgress() {
  for (const [id, t] of _tasks) if (t.done) _tasks.delete(id);
}

/** Read a fetch Response into an ArrayBuffer, reporting byte progress when the size is known. */
async function readBody(r, task) {
  const len = Number(r.headers.get('content-length')) || 0;
  if (!len || !r.body?.getReader) return r.arrayBuffer();
  const reader = r.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.byteLength;
    task.update(got / len); // gzip can make got > len; update() clamps
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out.buffer;
}

// ---------------------------------------------------------------- loading
/** Load a .glb (falls back to <url>.json if present, see the note at the top). */
export async function loadGLTF(url) {
  const task = beginLoadTask(url);
  try {
    const loader = _initPromise ? await _initPromise : await getGLTFLoader();
    let firstError = null;
    try {
      const r = await fetch(url);
      const type = r.headers.get('content-type') || '';
      if (r.ok && !type.includes('html')) return await loader.parseAsync(await readBody(r, task), '');
      firstError = new Error(`Could not fetch ${url} (${r.status}${type.includes('html') ? ', got HTML' : ''})`);
    } catch (e) { firstError = e; /* fall through to the JSON copy */ }
    let glb;
    try {
      const r = await fetch(`${url}.json`);
      if (!r.ok) throw new Error(`${r.status}`);
      ({ glb } = await r.json());
    } catch { throw firstError; }
    const bin = atob(glb), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return await loader.parseAsync(bytes.buffer, '');
  } finally {
    task.end();
  }
}
