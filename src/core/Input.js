/** Keyboard + mouse state. Modes poll this each frame. */
export class Input {
  constructor(el) {
    this.keys = new Set();
    this.pressed = new Set(); // keys that went down this frame
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.wheel = 0;
    this.dragging = false;
    this.blocked = false; // true while a menu (e.g. the catalog) is open
    this.clicked = false; // the game view was clicked this frame
    this.locked = false;  // mouse captured for first-person look (pointer lock)
    this.el = el;

    // first-person look: the browser's pointer lock, with a small dot in the middle of the screen
    this.crosshair = document.createElement('div');
    this.crosshair.style.cssText = 'position:fixed;left:50%;top:50%;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;' +
      'background:rgba(255,255,255,.9);box-shadow:0 0 0 1.5px rgba(0,0,0,.35);pointer-events:none;z-index:15;display:none';
    document.body.appendChild(this.crosshair);
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      this.crosshair.style.display = this.locked ? 'block' : 'none';
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    el.addEventListener('mousedown', () => { this.dragging = true; this.clicked = true; });
    window.addEventListener('mouseup', () => (this.dragging = false));
    window.addEventListener('mousemove', (e) => {
      if (this.dragging || this.locked) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; }
    });
    el.addEventListener('wheel', (e) => { this.wheel += e.deltaY; e.preventDefault(); }, { passive: false });
  }

  isDown(code) { return !this.blocked && this.keys.has(code); }
  wasPressed(code) { return !this.blocked && this.pressed.has(code); }

  /** Capture the mouse for first-person look (needs a recent click or key press). */
  lock() {
    if (this.locked || this.blocked || !this.el.requestPointerLock) return;
    try { const r = this.el.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* not allowed right now */ }
  }
  unlock() { if (this.locked && document.exitPointerLock) document.exitPointerLock(); }

  /** Menus block game input; held keys are dropped so nothing stays 'down'. */
  setBlocked(v) { this.blocked = v; this.keys.clear(); this.pressed.clear(); this.dragging = false; if (v) this.unlock(); }

  /** Called by Game at the end of every frame to reset per-frame values. */
  endFrame() {
    this.pressed.clear();
    this.clicked = false;
    this.mouseDX = this.mouseDY = this.wheel = 0;
  }
}
