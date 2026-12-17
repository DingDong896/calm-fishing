/**
 * Work done ahead of time, so nothing has to be built the first time it is seen.
 *
 * Things that only appear later in play (a fish on the line, a catch portrait) would otherwise compile
 * their shaders and send their textures to the graphics card on the frame they first show up: a freeze of
 * half a second or more per shader. A module registers a job here instead:
 *
 *   addWarmup((ctx) => objectsToCompile)               // or an async function, or nothing
 *   addWarmup((ctx) => { ... }, { now: true })         // quick set-up that must happen behind the loading screen
 *
 * Jobs run after RenderPipeline.compileAsync() (loading screen, and every graphics change, as the shaders then
 * differ). Objects a job hands back are compiled one at a time in the background while the game runs, in
 * parallel on the graphics driver's own threads, so the game keeps drawing meanwhile and they are ready long
 * before the first fish bites. Without parallel compiling (old browsers) that would freeze the game instead, so
 * there they are compiled behind the loading screen like the scene. ctx: { renderer, scene, camera }.
 * Safe to import in Node (no DOM, no three.js).
 */
const jobs = new Map(); // fn -> { now }

/** Register a warm-up job. Returns a function that removes it again. */
export function addWarmup(fn, { now = false } = {}) {
  jobs.set(fn, { now });
  return () => jobs.delete(fn);
}

/** Run every job (now: only the quick ones, or only the others); the objects they hand back, flattened. */
export async function runWarmups(ctx, { now = null } = {}) {
  const objects = [];
  for (const [fn, o] of [...jobs]) {
    if (now !== null && o.now !== now) continue;
    try {
      const out = await fn(ctx);
      if (Array.isArray(out)) objects.push(...out.filter(Boolean));
      else if (out?.isObject3D) objects.push(out);
    } catch (e) {
      console.warn('Warm-up skipped', e);
    }
  }
  return objects;
}

export const nextFrame = () => new Promise((resolve) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve()); else setTimeout(resolve, 16);
});
