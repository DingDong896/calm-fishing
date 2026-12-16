/**
 * Small context prompt near the bottom of the screen, e.g. "E  Board the boat".
 * show(text) keeps it up while called each frame; flash(text, s) shows it briefly.
 */
export class Prompt {
  constructor() {
    this.el = document.createElement('div');
    this.el.style.cssText = `position:fixed;left:50%;bottom:118px;transform:translateX(-50%);
      padding:7px 16px;border-radius:999px;background:rgba(20,40,55,.6);color:#fff;
      font:15px system-ui,sans-serif;pointer-events:none;opacity:0;transition:opacity .25s;white-space:nowrap`;
    document.body.appendChild(this.el);
    this._flashUntil = 0;
    this._text = '';
  }

  /** Format "E" etc as a key cap. */
  _html(text) {
    return text.replace(/\[(\w+)\]/g, '<b style="display:inline-block;min-width:18px;padding:1px 6px;margin-right:6px;border-radius:5px;background:#fff;color:#234;font-size:13px;text-align:center">$1</b>');
  }

  show(text) {
    if (performance.now() < this._flashUntil) return;
    if (text !== this._text) { this._text = text; this.el.innerHTML = this._html(text); }
    this.el.style.opacity = text ? 1 : 0;
  }

  flash(text, seconds = 2.5) {
    this._text = text;
    this.el.innerHTML = this._html(text);
    this.el.style.opacity = 1;
    this._flashUntil = performance.now() + seconds * 1000;
  }

  hide() { if (performance.now() >= this._flashUntil) { this.el.style.opacity = 0; this._text = ''; } }
}
