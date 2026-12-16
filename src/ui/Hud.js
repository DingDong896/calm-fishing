import { RARITY, formatWeight } from '../data/fish.js';
import { getFishPreview } from '../catalog/FishPreview.js';
import { itemById } from '../data/items.js';
import { cropById } from '../data/crops.js';

/** Small DOM overlay: a status line, a catch card, progress toasts and the rod badge. */
export class Hud {
  constructor() {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;font-family:system-ui,sans-serif;color:#fff;';
    const style = document.createElement('style');
    style.textContent = `
      @keyframes bitePop { 0% { transform: translate(-50%,-50%) scale(.3); opacity: 0 }
        60% { transform: translate(-50%,-50%) scale(1.25); opacity: 1 } 100% { transform: translate(-50%,-50%) scale(1) } }
      @keyframes biteWobble { 0%,100% { rotate: -4deg } 50% { rotate: 4deg } }
      @keyframes edgePulse { 0%,100% { opacity: .55 } 50% { opacity: 1 } }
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
      <div id="edge" style="position:absolute;inset:0;opacity:0;display:none;
        box-shadow:inset 0 0 90px 30px rgba(255,205,80,.75);animation:edgePulse .35s ease-in-out infinite"></div>
      <div id="bite" style="position:absolute;top:20%;left:50%;display:none;text-align:center">
        <div style="font-size:64px;font-weight:900;letter-spacing:.04em;color:#ffd84a;
          -webkit-text-stroke:3px #5a3200;text-shadow:0 4px 0 #5a3200,0 6px 18px rgba(0,0,0,.5);
          animation:biteWobble .18s ease-in-out infinite">BITE!</div>
        <div style="font-size:18px;font-weight:700;margin-top:2px;text-shadow:0 2px 3px rgba(0,0,0,.7)">Press SPACE</div>
        <div style="width:200px;height:8px;margin:8px auto 0;border-radius:4px;background:rgba(0,0,0,.4);overflow:hidden">
          <div id="biteBar" style="height:100%;width:100%;background:#ffd84a;border-radius:4px"></div></div>
      </div>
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
      <div id="card" style="position:absolute;top:6%;left:50%;transform:translate(-50%,10px);
        width:300px;max-width:88vw;box-sizing:border-box;padding:14px 16px 16px;border-radius:20px;background:rgba(20,40,55,.82);
        box-shadow:0 12px 36px rgba(0,0,0,.35);pointer-events:none;
        backdrop-filter:blur(6px);text-align:center;opacity:0;transition:opacity .5s,transform .5s"></div>
      <div class="hud-rod" style="display:none"><div><span class="r-name"></span> <span class="r-lvl"></span></div>
        <div class="r-bar"><div></div></div></div>
      <div class="hud-coins" style="display:none"><i></i><span></span></div>
      <div class="hud-toasts"></div>`;
    document.body.appendChild(root);
    this.status = root.querySelector('#status');
    this.card = root.querySelector('#card');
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

  /** Big unmissable bite alert. The bar drains over the reaction window (seconds). */
  biteAlert(window) {
    this.bite.style.display = 'block';
    this.bite.style.animation = 'none'; void this.bite.offsetWidth; // restart the pop
    this.bite.style.animation = 'bitePop .28s ease-out forwards';
    this.edge.style.display = 'block';
    this.biteBar.style.transition = 'none';
    this.biteBar.style.width = '100%';
    void this.biteBar.offsetWidth;
    this.biteBar.style.transition = `width ${window}s linear`;
    this.biteBar.style.width = '0%';
  }

  clearBite() {
    this.bite.style.display = 'none';
    this.edge.style.display = 'none';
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

  showCatch(fish, size, kg, { isNew, isRecord }) {
    const r = RARITY[fish.rarity];
    // a studio portrait of the actual fish (same 3D model as in the water and the catalog)
    let img = '';
    try { img = getFishPreview().snapshot(fish, { w: 360, h: 210 }); } catch (e) { console.warn('fish portrait failed', e); }
    const portrait = img
      ? `<img alt="" src="${img}" style="display:block;width:100%;aspect-ratio:360/210;object-fit:contain">`
      : `<div style="width:84px;height:34px;margin:30px auto;border-radius:50% 60% 60% 50%/60%;background:${fish.color}"></div>`;
    this.card.style.boxShadow = `0 12px 36px rgba(0,0,0,.35), 0 0 0 2px ${r.color}55, 0 0 28px ${r.color}44`;
    this.card.innerHTML = `
      ${isNew ? '<div style="font-size:11px;letter-spacing:.22em;color:#ffd86b;margin-bottom:6px">★ NEW CATALOG ENTRY ★</div>' : ''}
      <div style="border-radius:14px;overflow:hidden;background:radial-gradient(ellipse at 50% 45%, #f4fbfa 0%, #d6ece9 55%, ${r.color}66 130%)">${portrait}</div>
      <div style="font-size:22px;font-weight:700;margin-top:10px">${fish.name}</div>
      <div style="display:inline-block;font-size:12px;font-weight:600;color:#14262f;background:${r.color};border-radius:999px;padding:2px 10px;margin:4px 0 8px">${r.label}</div>
      <div style="font-size:17px;font-weight:600">${formatWeight(kg)} <span style="font-weight:400;opacity:.75">· ${size} cm</span></div>
      ${isRecord ? '<div style="font-size:13px;color:#ffd86b;margin-top:2px">★ New personal best!</div>' : ''}
      <div style="font-size:13px;opacity:.7;margin-top:6px;font-style:italic">${fish.blurb}</div>`;
    this.card.style.opacity = 1;
    this.card.style.transform = 'translate(-50%,0)';
    clearTimeout(this._cardTimer);
    this._cardTimer = setTimeout(() => this.hideCatch(), 4500);
  }

  hideCatch() {
    this.card.style.opacity = 0;
    this.card.style.transform = 'translate(-50%,10px)';
  }
}
