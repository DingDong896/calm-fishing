// Live updates: every few minutes the game quietly checks version.json. When a newer build
// has gone live it shows a small banner; clicking it reloads (the save is kept, it lives in
// the browser). Nothing happens in dev, or if the check fails.
/* global __BUILD_ID__ */
const EVERY_MS = 3 * 60 * 1000;

export function startUpdateCheck() {
  const current = typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : null;
  if (!current || import.meta.env?.DEV) return;
  let shown = false;

  const check = async () => {
    if (shown || document.hidden) return;
    try {
      const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) return;
      const { build } = await r.json();
      if (build && build !== current) show();
    } catch { /* offline or blocked: try again later */ }
  };

  function show() {
    shown = true;
    const el = document.createElement('button');
    el.className = 'update-banner';
    el.innerHTML = '<b>New update is out!</b><span>Click to refresh. Your save is kept.</span>';
    el.addEventListener('click', () => { window.game?.save?.save?.(); location.reload(); });
    document.body.appendChild(el);
  }

  setInterval(check, EVERY_MS);
  document.addEventListener('visibilitychange', check);
}
