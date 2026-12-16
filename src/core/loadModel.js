// Loads a Blender-made .glb. Some web hosts can't serve .glb files, so the
// page build also ships each model as models/<name>.glb.json ({ glb: base64 }): if the .glb
// isn't there, that copy is used instead. Locally the .glb loads as before.
export async function loadGLTF(url) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  try {
    const r = await fetch(url);
    const type = r.headers.get('content-type') || '';
    if (r.ok && !type.includes('html')) return await loader.parseAsync(await r.arrayBuffer(), '');
  } catch { /* fall through to the JSON copy */ }
  const { glb } = await (await fetch(`${url}.json`)).json();
  const bin = atob(glb), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return loader.parseAsync(bytes.buffer, '');
}
