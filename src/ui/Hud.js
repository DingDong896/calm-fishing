import { Group, Mesh } from 'three';
import { FISH, RARITY, formatWeight } from '../data/fish.js';
import { getFishPreview } from '../catalog/FishPreview.js';
import { warmFishModels } from '../fishing/fishModel.js';
import { addWarmup } from '../render/warmup.js';
import { Quality } from '../render/Quality.js';
import { itemById } from '../data/items.js';
import { cropById } from '../data/crops.js';

/**
 * The catch card's portrait comes from a small studio renderer of its own (catalog/FishPreview.js). Made on the
 * first catch, it froze the game for a second or more: a new graphics context, its studio lighting, the shared
 * skin detail sent to it and every fish shader compiled on the spot. The studio and its textures are set up while
 * the game loads instead, and its shaders compiled in the background soon after (render/warmup.js). Low has its
 * own fish shaders (no iridescence), so a change to or from Low warms it again.
 */
let portraitsWarm = null, portraitSet = null;
function preparePortraits() {
  const key = Quality.tier === 'low' ? 'low' : 'rich';
  if (portraitsWarm === key || portraitSet?.key === key) return;
  const p = getFishPreview();
  const g = new Group();
  const models = warmFishModels(FISH, { plainOnly: true });
  for (const m of models) g.add(m);
  // the dark silhouette of a species not caught yet (catalog). (Not a clone of a fish: cloning copies
  // userData, which holds the materials, and would write out every texture in it.)
  let body = null;
  models[0]?.traverse((o) => { if (o.isMesh && !body) body = o; });
  if (body) g.add(new Mesh(body.geometry, p.silhouetteMat));
  const seen = new Set();
  g.traverse((o) => {
    if (!o.material) return;
    for (const k in o.material) {
      const v = o.material[k];
      if (v?.isTexture && !seen.has(v)) { seen.add(v); p.renderer.initTexture(v); }
    }
  });
  portraitSet = { key, g };
}
async function compilePortraits() {
  const set = portraitSet;
  if (!set) return;
  const p = getFishPreview();
  p.scene.add(set.g);
  try {
    await p.renderer.compileAsync(p.scene, p.camera);
    portraitsWarm = set.key;
    if (portraitSet === set) portraitSet = null;
  } finally { p.scene.remove(set.g); }
}
if (typeof document !== 'undefined') {
  addWarmup(preparePortraits, { now: true });
  addWarmup(compilePortraits);
}

/** Small DOM overlay: a status line, a catch card, progress toasts and the rod badge. */
export class Hud {
  constructor() {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;font-family:system-ui,sans-serif;color:#fff;';
    const style = document.createElement('style');
    style.textContent = `
      @keyframes biteGlow { 0% { opacity: 0 } 25% { opacity: 1 } 100% { opacity: 0 } }
      @keyframes bitePop { 0% { transform: translateX(-50%) scale(.6); opacity: 0 }
        60% { transform: translateX(-50%) scale(1.08); opacity: 1 } 100% { transform: translateX(-50%) scale(1); opacity: 1 } }
      .hud-bite { position:absolute; top:calc(70% - 62px); left:50%; transform:translateX(-50%); display:none;
        padding:4px 14px 6px; border-radius:999px; background:rgba(0,0,0,.35); text-align:center;
        text-shadow:0 1px 2px rgba(0,0,0,.6); transition:opacity .15s; }
      .hud-bite b { font-size:19px; font-weight:800; letter-spacing:.03em; color:#ffd86b; }
      .hud-bite span { font-size:12px; opacity:.85; margin-left:6px; }
      .hud-bite .b-bar { width:84px; height:3px; margin:3px auto 0; border-radius:2px; background:rgba(255,255,255,.22); overflow:hidden; }
      .hud-bite .b-bar div { height:100%; width:100%; background:#ffd86b; border-radius:2px; }
      .hud-edge { position:absolute; inset:0; opacity:0; display:none;
        box-shadow:inset 0 0 110px 18px rgba(255,214,120,.42); }
      .hud-card { position:absolute; right:20px; top:54%; width:290px; max-width:calc(100vw - 32px);
        max-height:calc(100vh - 24px); overflow:hidden; box-sizing:border-box; padding:14px 16px 16px; border-radius:20px;
        background:rgba(20,40,55,.82); backdrop-filter:blur(6px); text-align:center; pointer-events:none;
        opacity:0; transform:translate(calc(100% + 40px),-50%);
        transition:transform .55s cubic-bezier(.22,1,.36,1), opacity .35s ease; }
      .hud-card.show { opacity:1; transform:translate(0,-50%); }
      .hud-card .c-new { font-size:11px; letter-spacing:.22em; color:#ffd86b; margin-bottom:6px; }
      .hud-card .c-pic { border-radius:14px; overflow:hidden; }
      .hud-card .c-pic img { display:block; width:100%; aspect-ratio:360/210; object-fit:contain; }
      .hud-card .c-name { font-size:22px; font-weight:700; margin-top:10px; }
      .hud-card .c-rar { justify-self:start; display:inline-block; font-size:12px; font-weight:600; color:#14262f;
        border-radius:999px; padding:2px 10px; margin:4px 0 8px; }
      .hud-card .c-wt { font-size:17px; font-weight:600; }
      .hud-card .c-wt span { font-weight:400; opacity:.75; }
      .hud-card .c-rec { font-size:13px; color:#ffd86b; margin-top:2px; }
      .hud-card .c-blurb { font-size:13px; opacity:.7; margin-top:6px; font-style:italic; }
      @media (max-height: 520px) and (min-width: 561px) {
        .hud-card { top:12px; width:240px; padding:10px 12px 12px; transform:translateX(calc(100% + 40px)); }
        .hud-card.show { transform:none; }
        .hud-card .c-name { font-size:18px; margin-top:6px; }
        .hud-card .c-blurb { display:none; }
      }
      @media (max-width: 560px) {
        .hud-card { top:auto; bottom:52px; left:10px; right:10px; width:auto; max-width:none; padding:10px 12px;
          display:grid; grid-template-columns:38% 1fr; column-gap:12px; align-items:center; text-align:left;
          transform:translateY(calc(100% + 24px)); }
        .hud-card.show { transform:none; }
        .hud-card .c-pic { grid-column:1; grid-row:1 / span 5; }
        .hud-card > :not(.c-pic) { grid-column:2; }
        .hud-card .c-new { font-size:10px; letter-spacing:.12em; margin-bottom:2px; }
        .hud-card .c-name { font-size:17px; margin-top:0; }
        .hud-card .c-rar { margin:2px 0 4px; }
        .hud-card .c-wt { font-size:15px; }
        .hud-card .c-blurb { display:none; }
      }
      .hud-toasts { position:absolute; top:16px; right:16px; display:flex; flex-direction:column;
        align-items:flex-end; gap:8px; max-width:min(320px,70vw); }
      .hud-toast { padding:10px 16px; border-radius:14px; background:rgba(20,40,55,.72);
        backdrop-filter:blur(6px); font-size:14px; line-height:1.3; text-shadow:0 1px 2px rgba(0,0,0,.4);
        box-shadow:0 4px 14px rgba(0,0,0,.18); opacity:0; transform:translateY(-8px);
        transition:opacity .6s ease, transform .6s ease; }
      .hud-toast.show { opacity:1; transform:none; }
      .hud-toast .t-head { font-size:11px; letter-spacing:.16em; text-transform:uppercase; opacity:.8; }
      .hud-toast .t-main { font-size:16px; font-weight:600; }
      .hud-toast.xp { padding:6px 14px; font-size:13px; }
      .hud-toast.level { background:rgba(47,93,74,.82); }
      .hud-toast.level .t-head { color:#bdf0d2; }
      .hud-toast.unlock { background:linear-gradient(135deg,rgba(214,120,60,.85),rgba(120,70,140,.85)); }
      .hud-toast.unlock .t-head { color:#ffe7b0; }
      .hud-rod { position:absolute; top:16px; left:16px; padding:8px 12px 9px; border-radius:12px;
        background:rgba(0,0,0,.32); font-size:13px; min-width:150px; text-shadow:0 1px 2px rgba(0,0,0,.5); }
      .hud-rod .r-name { font-weight:600; }
      .hud-rod .r-lvl { opacity:.85; font-size:12px; }
      .hud-rod .r-bar { height:4px; border-radius:2px; background:rgba(255,255,255,.22); margin-top:5px; overflow:hidden; }
      .hud-rod .r-bar div { height:100%; border-radius:2px; background:linear-gradient(90deg,#9fe0b8,#ffd86b);
        transition:width .8s ease; }
      .hud-coins { position:absolute; top:70px; left:16px; padding:5px 12px 5px 8px; border-radius:999px;
        background:rgba(0,0,0,.32); font-size:15px; font-weight:600; display:flex; align-items:center; gap:7px;
        text-shadow:0 1px 2px rgba(0,0,0,.5); transition:transform .25s ease; }
      .hud-coins i { width:16px; height:16px; border-radius:50%; display:inline-block;
        background:radial-gradient(circle at 35% 35%,#fff3b0,#f2c84b 45%,#b8862a); box-shadow:inset 0 0 0 1.5px #a0721f; }
      .hud-coins.bump { transform:scale(1.12); }
      .hud-toast.coin { background:rgba(120,90,30,.78); }
      .hud-toast.coin .t-head { color:#ffe7a0; }
      .hud-toast.garden { background:rgba(70,105,50,.8); }
      .hud-toast.garden .t-head { color:#d9f5b8; }
      .hud-toast.ferry { background:rgba(40,85,120,.82); }
      .hud-toast.ferry .t-head { color:#cdeaff; }
      .hud-toast.meal { background:rgba(150,80,50,.82); }
      .hud-toast.meal .t-head { color:#ffe0c0; }
      .hud-toast.home { background:rgba(120,80,50,.82); }
      .hud-toast.home .t-head { color:#ffe3c4; }
      .hud-toast.music { background:rgba(60,50,90,.8); }
      .hud-toast.music .t-head { color:#e0d4ff; }`;
    document.head.appendChild(style);
    root.innerHTML = `
      <div id="edge" class="hud-edge"></div>
      <div id="bite" class="hud-bite"><b>Bite!</b><span>Space</span><div class="b-bar"><div id="biteBar"></div></div></div>
      <div id="status" style="position:absolute;top:70%;left:50%;transform:translateX(-50%);
        padding:8px 18px;border-radius:999px;background:rgba(0,0,0,.35);font-size:16px;
        text-shadow:0 1px 2px rgba(0,0,0,.5);opacity:0;transition:opacity .4s;white-space:nowrap"></div>
      <div id="power" style="position:absolute;top:calc(70% - 26px);left:50%;transform:translateX(-50%);
        width:180px;height:10px;border-radius:5px;background:rgba(0,0,0,.35);overflow:hidden;display:none">
        <div id="powerFill" style="height:100%;width:0;border-radius:5px;
          background:linear-gradient(90deg,#9fd8e6,#4fb3cf,#2a6f9e)"></div></div>
      <div id="fight" style="position:absolute;top:calc(70% - 46px);left:50%;transform:translateX(-50%);
        display:none;text-align:center;font-size:13px;text-shadow:0 1px 2px rgba(0,0,0,.6)">
        <div style="display:flex;justify-content:space-between;width:220px;margin-bottom:4px">
          <span id="runL" style="opacity:0;transition:opacity .2s">◀ running</span>
          <span id="fightDist"></span>
          <span id="runR" style="opacity:0;transition:opacity .2s">running ▶</span></div>
        <div style="width:220px;height:12px;border-radius:6px;background:rgba(0,0,0,.4);overflow:hidden;position:relative">
          <div id="fightFill" style="height:100%;width:0;border-radius:6px;transition:background .2s"></div>
          <div style="position:absolute;top:0;bottom:0;left:91%;width:2px;background:rgba(255,255,255,.7)"></div>
        </div></div>
      <div id="card" class="hud-card"></div>
      <div class="hud-rod" style="display:none"><div><span class="r-name"></span> <span class="r-lvl"></span></div>
        <div class="r-bar"><div></div></div></div>
      <div class="hud-coins" style="display:none"><i></i><span></span></div>
      <div class="hud-toasts"></div>`;
    document.body.appendChild(root);
    this.status = root.querySelector('#status');
    this.card = root.querySelector('#card');
    this._buildCard();
    this.power = root.querySelector('#power');
    this.powerFill = root.querySelector('#powerFill');
    this.edge = root.querySelector('#edge');
    this.bite = root.querySelector('#bite');
    this.biteBar = root.querySelector('#biteBar');
    this.fightEl = root.querySelector('#fight');
    this.fightFill = root.querySelector('#fightFill');
    this.fightDist = root.querySelector('#fightDist');
    this.runL = root.querySelector('#runL');
    this.runR = root.querySelector('#runR');
    this._cardTimer = 0;
    this._cardShownAt = 0;    // when the catch card came up (ms), or 0 while hidden
    this._cardPending = 0;    // a catch card waiting for the fish-in-hand moment to end (ms since), or 0
    this._holdCard = false;   // the fish is being lifted / held up: the card waits (see fishRig)
    this._biteHide = 0;
    // a click or any key puts the catch card away (not the very key or click that brought it up)
    const dismiss = (e) => {
      if (e.repeat || !this._cardShownAt || performance.now() - this._cardShownAt < 300) return;
      this.hideCatch();
    };
    window.addEventListener('keydown', dismiss);
    window.addEventListener('pointerdown', dismiss);
    this.rodEl = root.querySelector('.hud-rod');
    this.toasts = root.querySelector('.hud-toasts');
    this.coinsEl = root.querySelector('.hud-coins');
    this._coins = null;
  }

  /** Coin counter under the rod badge; bumps gently when it changes. */
  updateCoins(n) {
    this.coinsEl.style.display = 'flex';
    this.coinsEl.querySelector('span').textContent = n.toLocaleString();
    if (this._coins != null && n !== this._coins) {
      this.coinsEl.classList.add('bump');
      setTimeout(() => this.coinsEl.classList.remove('bump'), 250);
    }
    this._coins = n;
  }

  /** A generic calm toast: head (small caps line), main text, optional sub line. */
  toast(head, main, sub = '', kind = 'xp', life = 4500) {
    this._toast(kind, `${head ? `<div class="t-head">${head}</div>` : ''}<div class="t-main">${main}</div>${
      sub ? `<div style="opacity:.85;font-size:12px">${sub}</div>` : ''}`, 0, life);
  }

  /** Toasts for economy events (see economy/Economy.js). Events not listed here are quiet. */
  /** Toasts for home / dock / boat events (see home/*.js). */
  showHome(ev) {
    switch (ev.type) {
      case 'bought': this.toast('New furniture', ev.name, 'In your storage, ready to place', 'home', 4000); break;
      case 'dockUpgraded': this.toast('Dock upgraded', `The ${ev.name} is ready!`, 'Go and take a look', 'unlock', 6500); break;
      case 'boatBought': this.toast('New boat', `The ${ev.name} is yours!`, 'Take her out from the harbour', 'unlock', 6500); break;
      case 'boatEquipped': this.toast('Boat', `Sailing the ${ev.name}`, '', 'ferry', 3000); break;
      default: break;
    }
  }

  /** Gentle "Now playing" card for Island Radio. */
  nowPlaying(track, station = 'Island Radio') {
    this.toast(`Now playing · ${station}`, track.title, track.mood, 'music', 4500);
  }

  showEconomy(ev) {
    const name = (id) => itemById(id)?.name || cropById(id)?.name || id;
    const cropPlural = (id) => cropById(id)?.plural || `${name(id).toLowerCase()}s`;
    const list = (items) => items.map((l) => `${l.qty} × ${name(l.id)}`).join(', ');
    switch (ev.type) {
      case 'sold':
        this.toast('Sold', `+${ev.coins} coins`, ev.what === 'fish' ? `${ev.count} fish` : `${ev.count} × ${name(ev.what)}`, 'coin', 3000);
        break;
      case 'harvested': this.toast('Harvest', `${ev.qty} × ${name(ev.cropId)}`, 'Into your bag', 'garden', 3500); break;
      case 'cropReady': this.toast('Garden', `Your ${cropPlural(ev.cropId)} are ready to harvest`, '', 'garden', 5000); break;
      case 'cropsReadyOnLoad': this.toast('Garden', 'Your garden grew while you were away', `${ev.count} plot${ev.count > 1 ? 's' : ''} ready to harvest`, 'garden', 6000); break;
      case 'ordered': this.toast('Order sent', 'The ferry is on its way', `${ev.cost} coins`, 'ferry', 4000); break;
      case 'deliveryArrived': this.toast('Ferry', 'Your supplies have arrived at the dock', list(ev.items), 'ferry', 6500); break;
      case 'collected': this.toast('Collected', list(ev.items), 'Into your bag', 'ferry', 3500); break;
      case 'cooked': this.toast('Cooked', `${ev.qty > 1 ? `${ev.qty} × ` : ''}${ev.name}`, 'Into your bag', 'meal', 3500); break;
      case 'eaten': this.toast(ev.name, ev.message, '', 'meal', 6000); break;
      default: break;
    }
  }

  /** Always-visible rod badge: name, level and a thin XP bar. rodInfo comes from progression.rod. */
  updateRod(rod) {
    if (!rod) { this.rodEl.style.display = 'none'; return; }
    this.rodEl.style.display = 'block';
    this.rodEl.querySelector('.r-name').textContent = rod.name;
    const maxed = !rod.xpToNext;
    this.rodEl.querySelector('.r-lvl').textContent = maxed ? `Lv ${rod.level} · max` : `Lv ${rod.level}`;
    this.rodEl.querySelector('.r-bar div').style.width = maxed ? '100%' : `${Math.min(100, (rod.xp / rod.xpToNext) * 100)}%`;
    this.rodEl.title = maxed ? 'Max level' : `${rod.xp} / ${rod.xpToNext} XP`;
  }

  /**
   * Gentle toasts for progression events (the object Progression.onCatch returns):
   * { xpGained, levelUp: null | { rodName, level }, unlocked: [{ type, id, name }] }.
   * They stack in the top-right corner and fade out on their own.
   */
  showProgress(events) {
    if (!events) return;
    const { xpGained, levelUp, unlocked = [] } = events;
    let delay = 0;
    if (xpGained > 0 && !levelUp) this._toast('xp', `<b>+${xpGained} XP</b>`, delay, 2600);
    if (levelUp) {
      this._toast('level', `<div class="t-head">Rod level up</div>
        <div class="t-main">${levelUp.rodName} · Level ${levelUp.level}</div>
        <div style="opacity:.8;font-size:12px">${levelUp.maxed ? 'Fully levelled. Lovely work.' : `+${xpGained} XP`}</div>`, delay, 5000);
      delay += 600;
    }
    for (const u of unlocked) {
      const text = u.type === 'zone'
        ? `<div class="t-head">New fishing spot</div><div class="t-main">${u.name} is now open!</div>`
        : `<div class="t-head">New rod earned</div><div class="t-main">${u.name}</div>
           <div style="opacity:.85;font-size:12px">Press T to equip it</div>`;
      this._toast('unlock', text, delay, 6500);
      delay += 700;
    }
  }

  _toast(kind, html, delay, life) {
    const el = document.createElement('div');
    el.className = `hud-toast ${kind}`;
    el.innerHTML = html;
    setTimeout(() => {
      this.toasts.appendChild(el);
      while (this.toasts.children.length > 5) this.toasts.firstChild.remove();
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
      setTimeout(() => {
        el.classList.remove('show');
        setTimeout(() => el.remove(), 700);
      }, life);
    }, delay);
  }

  /** Tension meter during a fight; pass null to hide. The white mark is where the drag slips. */
  /** runDir: +1 fish running left, -1 right, 0 resting. opposing: player is countering it. */
  setFight(tension, distance, slipping, runDir = 0, opposing = false) {
    if (tension == null) { this.fightEl.style.display = 'none'; return; }
    this.fightEl.style.display = 'block';
    this.fightFill.style.width = `${Math.min(100, (tension / 1.1) * 100)}%`;
    this.fightFill.style.background = slipping ? '#e5604d' : tension > 0.8 ? '#e6c84f' : '#7fcf8a';
    this.fightDist.textContent = `${distance.toFixed(1)} m`;
    const col = opposing ? '#7fcf8a' : '#ffd86b';
    // shown from the angler's view: the fish's left is the left of the screen
    this.runL.style.opacity = runDir > 0 ? 1 : 0; this.runL.style.color = col;
    this.runR.style.opacity = runDir < 0 ? 1 : 0; this.runR.style.color = col;
  }

  /**
   * The bite cue: one soft glow round the screen's edge (about 0.4 s) and a small "Bite!" above the
   * status line, whose bar drains over the reaction window (seconds). The float and rod sell the rest.
   */
  biteAlert(window) {
    clearTimeout(this._biteHide);
    this.bite.style.display = 'block';
    this.bite.style.opacity = 1;
    this.bite.style.animation = 'none'; void this.bite.offsetWidth; // restart the pop
    this.bite.style.animation = 'bitePop .22s ease-out forwards';
    this.edge.style.display = 'block';
    this.edge.style.animation = 'none'; void this.edge.offsetWidth;
    this.edge.style.animation = 'biteGlow .42s ease-out forwards';
    this.biteBar.style.transition = 'none';
    this.biteBar.style.width = '100%';
    void this.biteBar.offsetWidth;
    this.biteBar.style.transition = `width ${window}s linear`;
    this.biteBar.style.width = '0%';
  }

  clearBite() {
    if (this.bite.style.display === 'none' || this.bite.style.display === '') { this.edge.style.display = 'none'; return; }
    this.bite.style.opacity = 0; // a quick fade, not a cut
    clearTimeout(this._biteHide);
    this._biteHide = setTimeout(() => { this.bite.style.display = 'none'; this.edge.style.display = 'none'; }, 160);
  }

  /** v: 0..1, or null to hide the cast meter. */
  setPower(v) {
    if (v == null) { this.power.style.display = 'none'; return; }
    this.power.style.display = 'block';
    this.powerFill.style.width = `${Math.round(v * 100)}%`;
  }

  say(text) {
    if (!text) { this.status.style.opacity = 0; return; }
    this.status.textContent = text;
    this.status.style.opacity = 1;
  }
  /** Keep the status line out of sight (its text stays, and comes back with muteStatus(false)). */
  muteStatus(on) { this.status.style.visibility = on ? 'hidden' : ''; }

  /**
   * Fishing presentation, once a frame with the FishRig (fishing/FishRig.js): while the fish is lifted
   * and held up ('lift' / 'present') a catch card waits, and slides in on 'presentEnd' / 'landed'.
   * Without these calls the card shows at once, as before.
   */
  fishRig(rig) {
    if (!rig) return;
    const ev = rig.events || [];
    const release = ev.includes('presentEnd') || ev.includes('landed');
    this._holdCard = !release && (rig.state === 'lift' || rig.state === 'present');
    if (this._cardPending && (!this._holdCard || performance.now() - this._cardPending > 8000)) this._showCard();
  }

  /**
   * The catch card's elements, made once: a catch only fills them in. (Building the card from HTML on the
   * catch made the browser parse, style and lay out a new tree in that frame.)
   */
  _buildCard() {
    const el = (cls, tag = 'div') => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
    const c = this._c = {
      isNew: el('c-new'), pic: el('c-pic'), img: el('', 'img'), blob: el(''), name: el('c-name'),
      rarRow: el(''), rar: el('c-rar', 'span'), wt: el('c-wt'), wtText: document.createTextNode(''), size: el('', 'span'),
      rec: el('c-rec'), blurb: el('c-blurb'),
    };
    c.isNew.textContent = '★ NEW CATALOG ENTRY ★';
    c.rec.textContent = '★ New personal best!';
    c.img.alt = '';
    c.blob.style.cssText = 'width:84px;height:34px;margin:30px auto;border-radius:50% 60% 60% 50%/60%';
    c.pic.append(c.img, c.blob);
    c.rarRow.append(c.rar);
    c.wt.append(c.wtText, c.size);
    this.card.replaceChildren(c.isNew, c.pic, c.name, c.rarRow, c.wt, c.rec, c.blurb);
    this._fillCard(FISH[0], 0, 0, {});
  }

  _fillCard(fish, size, kg, { isNew, isRecord }, img = '') {
    const r = RARITY[fish.rarity], c = this._c;
    c.isNew.style.display = isNew ? '' : 'none';
    c.pic.style.background = `radial-gradient(ellipse at 50% 45%, #f4fbfa 0%, #d6ece9 55%, ${r.color}66 130%)`;
    if (img) { if (c.img.getAttribute('src') !== img) c.img.src = img; c.img.style.display = ''; c.blob.style.display = 'none'; }
    else { c.img.style.display = 'none'; c.blob.style.display = ''; c.blob.style.background = fish.color; }
    c.name.textContent = fish.name;
    c.rar.style.background = r.color;
    c.rar.textContent = r.label;
    c.wtText.data = `${formatWeight(kg)} `;
    c.size.textContent = `· ${size} cm`;
    c.rec.style.display = isRecord ? '' : 'none';
    c.blurb.textContent = fish.blurb;
  }

  /**
   * The portrait of the fish just hooked, made a step at a time while it is played, so the catch card has it
   * ready (FishPreview.prepare). Unused if it gets away.
   */
  prepareCatch(fish) {
    try { getFishPreview().prepare(fish, { w: 360, h: 210 }); } catch (e) { /* made on the catch instead */ }
  }

  showCatch(fish, size, kg, { isNew, isRecord }) {
    const r = RARITY[fish.rarity];
    // a studio portrait of the actual fish (same 3D model as in the water and the catalog)
    let img = '';
    try { img = getFishPreview().snapshot(fish, { w: 360, h: 210 }); } catch (e) { console.warn('fish portrait failed', e); }
    this.card.style.boxShadow = `0 12px 36px rgba(0,0,0,.35), 0 0 0 2px ${r.color}55, 0 0 28px ${r.color}44`;
    this._fillCard(fish, size, kg, { isNew, isRecord }, img);
    clearTimeout(this._cardTimer);
    this.card.classList.remove('show');
    this._cardShownAt = 0;
    if (this._holdCard) { this._cardPending = performance.now(); return; } // after the fish-in-hand moment
    this._showCard();
  }

  _showCard() {
    this._cardPending = 0;
    void this.card.offsetWidth; // start the slide from off screen
    this.card.classList.add('show');
    this._cardShownAt = performance.now();
    clearTimeout(this._cardTimer);
    this._cardTimer = setTimeout(() => this.hideCatch(), 4500);
  }

  hideCatch() {
    this._cardPending = 0;
    this._cardShownAt = 0;
    clearTimeout(this._cardTimer);
    this.card.classList.remove('show');
  }
}
