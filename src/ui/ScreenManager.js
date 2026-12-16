/**
 * Keeps exactly one full-screen UI open at a time (catalog, tackle, bag, market,
 * kitchen, supplies, plant). Blocks game input while a screen is open; Esc closes.
 *
 * A screen is any object with show(opts), hide() and (optionally) render().
 *   screens.register('bag', bagScreen, { key: 'KeyI' })  // key toggles it
 *   screens.open('plant', { plot: 2 }); screens.close(); screens.isOpen; screens.current
 * refresh() re-renders the open screen if it sets `refreshOnChange` (Game calls it on
 * every economy change); once a second the open screen's tick() runs, if it has one.
 */
export class ScreenManager {
  constructor(game) {
    this.game = game;
    this.screens = new Map();
    this.keys = new Map();     // KeyboardEvent.code -> screen name
    this.current = null;       // name of the open screen, or null
    this.opts = null;
    this._timer = 0;

    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.code === 'Escape' && this.current) { e.preventDefault(); this.close(); return; }
      const name = this.keys.get(e.code);
      if (!name) return;
      if (this.current === name) this.close();
      else this.open(name);
    });
  }

  register(name, screen, { key } = {}) {
    this.screens.set(name, screen);
    if (key) this.keys.set(key, name);
    return screen;
  }

  get isOpen() { return this.current != null; }

  get(name) { return this.screens.get(name); }

  /** Open a screen (closing any other first). Returns false for an unknown name. */
  open(name, opts = {}) {
    const screen = this.screens.get(name);
    if (!screen) return false;
    if (this.current && this.current !== name) this._hideCurrent();
    this.current = name;
    this.opts = opts;
    this.game.input?.setBlocked(true);
    document.body.dataset.screen = name;
    screen.show(opts);
    clearInterval(this._timer);
    this._timer = setInterval(() => this.refresh(true), 1000);
    return true;
  }

  close() {
    if (!this.current) return;
    this._hideCurrent();
    this.current = null;
    this.opts = null;
    clearInterval(this._timer);
    delete document.body.dataset.screen;
    this.game.input?.setBlocked(false);
  }

  toggle(name, opts) { return this.current === name ? (this.close(), false) : this.open(name, opts); }

  /** Re-render the open screen. tick = the once-a-second refresh (screens can skip it). */
  refresh(tick = false) {
    const s = this.current && this.screens.get(this.current);
    if (!s?.render) return;
    if (tick) s.tick?.();
    else if (s.refreshOnChange) s.render();
  }

  _hideCurrent() { this.screens.get(this.current)?.hide(); }
}
