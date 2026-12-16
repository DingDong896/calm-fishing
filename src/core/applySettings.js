import { Quality, applyViewDistance } from '../render/Quality.js';

/**
 * Connects the Settings to the running game: shadows, resolution, grass density, view distance,
 * sound levels, mouse controls and the FPS counter. Runs once with every value, then on each change.
 */
export function applySettings(game, { ambience, rig } = {}) {
  const S = game.settings;
  Quality.attach(S); // render modules subscribe with Quality.on(key, fn); no need to edit this file
  const fpsEl = document.createElement('div');
  fpsEl.className = 'fps-meter';
  document.body.appendChild(fpsEl);
  let frames = 0, acc = 0;
  game.updaters.push((dt) => { // dt is clamped, so count real time instead
    if (!S.get('showFps')) return;
    frames++;
    const now = performance.now();
    if (!acc) acc = now;
    if (now - acc >= 500) {
      const fps = Math.round(frames * 1000 / (now - acc));
      fpsEl.textContent = `${fps} FPS`;
      fpsEl.className = `fps-meter on ${fps >= 50 ? 'ok' : fps >= 30 ? 'mid' : 'low'}`;
      frames = 0; acc = now;
    }
  });

  const sun = game.world.sun;
  const apply = {
    shadows(v) {
      const r = game.renderer, on = v !== 'off';
      const size = { low: 1024, high: 2048, ultra: 4096 }[v] || 2048; // 'static': the island-wide map
      const changed = r.shadowMap.enabled !== on;
      r.shadowMap.enabled = on; sun.castShadow = on;
      if (on && sun.shadow.mapSize.x !== size) {
        sun.shadow.mapSize.set(size, size);
        sun.shadow.map?.dispose(); sun.shadow.map = null;
      }
      sun.shadow.radius = v === 'low' ? 4 : 3;
      game.fx?.setStaticShadows?.(v === 'static');
      if (changed) game.scene.traverse((o) => { // materials recompile with or without shadows
        const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of ms) m.needsUpdate = true;
      });
    },
    resolution(v) { game.setResolution?.(v); },
    plants(v) { game.world.nature?.setDensity?.(v); },
    viewDistance(v) { applyViewDistance(game.scene.fog, game.camera, v); }, // Fog and FogExp2
    showFps(v) { fpsEl.classList.toggle('on', !!v); if (!v) { frames = 0; acc = 0; } },
    sfxVolume(v) { game.sfx?.setVolume?.(v * 0.44); },
    ambienceVolume(v) { if (ambience) ambience.volume = v * 1.25; },
    sensitivity(v) { if (rig) rig.sensitivity = v; },
    invertY(v) { if (rig) rig.invertY = !!v; },
  };
  for (const [k, fn] of Object.entries(apply)) fn(S.get(k));
  S.onChange((k, v) => apply[k]?.(v));
}

