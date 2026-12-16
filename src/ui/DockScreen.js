import './home.css';
import { JournalScreen, coinHtml } from './JournalScreen.js';
import { getPreview } from './ModelPreview.js';

let boatFactory = null; // createBoatModel from world/Boat.js, loaded lazily (read-only use)
let boatFactoryTried = false;

/** Dock & boats: upgrade stages with requirement progress, and the boats you can buy and take out. */
export class DockScreen extends JournalScreen {
  constructor(game) {
    super(game, 'dock', { title: 'Harbour Master', wide: true });
    this.tab = 'dock';
    this.boatSel = null;
  }

  subtitle() {
    const d = this.game.dockUpgrades, b = this.game.boats;
    return `${d.current.name} (stage ${d.level} of ${d.maxLevel}) · sailing the ${b.equippedBoat.name}`;
  }

  show(opts = {}) {
    if (opts.tab) this.tab = opts.tab;
    super.show(opts);
    if (!boatFactoryTried) {
      boatFactoryTried = true;
      import('../world/Boat.js').then((m) => { boatFactory = m.createBoatModel || null; if (this.isOpen) this.render(); }).catch(() => {});
    }
  }

  html() {
    const tabs = `<div class="hm-tabs">
      <button class="hm-tab${this.tab === 'dock' ? ' on' : ''}" data-act="tab" data-id="dock">Dock upgrades</button>
      <button class="hm-tab${this.tab === 'boats' ? ' on' : ''}" data-act="tab" data-id="boats">Boats</button></div>`;
    return tabs + (this.tab === 'dock' ? this._dockHtml() : this._boatsHtml());
  }

  _dockHtml() {
    const d = this.game.dockUpgrades, nx = d.next;
    return `<div class="hm-stages">${d.stages.map((s) => {
      const done = s.level <= d.level, isNext = nx && s.level === nx.level;
      const reqs = d.requirementLines(s.level);
      return `<div class="hm-stage${done ? ' done' : ''}${isNext ? ' next' : ''}">
        <div class="hm-stage-head"><span class="hm-badge">${s.level}</span><b>${s.name}</b>
          <span class="hm-stage-tag">${s.level === d.level ? 'Current' : done ? 'Built' : isNext ? 'Next' : 'Later'}</span></div>
        <div class="eco-meta">${s.blurb}</div>
        <ul class="hm-adds">${s.adds.map((a) => `<li>${a}</li>`).join('')}</ul>
        ${!done && reqs.length ? `<ul class="eco-ings">${reqs.map((r) => `<li class="${r.ok ? 'have' : 'miss'}"><span>${r.ok ? '✓' : '·'}</span>${r.text}</li>`).join('')}</ul>` : ''}
        ${isNext ? `<div class="eco-prog"><div style="width:${Math.round(nx.progress * 100)}%"></div></div>
          <div class="hm-stage-foot"><span>${coinHtml(s.cost)}</span>
          ${nx.canUpgrade ? `<button class="tk-btn" data-act="upgrade">Build the ${s.name}</button>` : `<span class="eco-why">${nx.requirementHint}</span>`}</div>` : ''}
        ${!done && !isNext ? `<div class="hm-stage-foot"><span>${coinHtml(s.cost)}</span></div>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  _boatsHtml() {
    const boats = this.game.boats.boats;
    if (!this.boatSel || !boats.some((b) => b.id === this.boatSel)) this.boatSel = this.game.boats.equippedBoat.id;
    const stars = (n) => '●'.repeat(n) + '○'.repeat(5 - n);
    const maxSpeed = Math.max(...boats.map((b) => b.stats.speed));
    const cards = boats.map((b) => {
      const img = boatFactory ? getPreview().snapshot(`boat:${b.id}`, () => boatFactory(b), { w: 260, h: 160 }) : '';
      const action = b.equipped ? '<button class="tk-btn on" disabled>Sailing</button>'
        : b.owned ? `<button class="tk-btn" data-act="equip" data-id="${b.id}">Take her out</button>`
          : b.canBuy ? `<button class="tk-btn" data-act="buy" data-id="${b.id}">Buy for ${b.price} coins</button>`
            : `<div class="tk-lock"><span class="tk-locktag">${b.unlocked ? 'Not yet' : 'Locked'}</span>${b.reason}</div>`;
      return `<div class="hm-boat${b.equipped ? ' equipped' : ''}${b.unlocked ? '' : ' locked'}${this.boatSel === b.id ? ' sel' : ''}" data-act="boatsel" data-id="${b.id}">
        <div class="hm-boat-pic" style="background:linear-gradient(180deg,#dff1ee,#f6ecd6)">${img ? `<img alt="" src="${img}">`
          : `<div class="hm-boat-swatch"><i style="background:${b.colors.hull}"></i><i style="background:${b.colors.trim}"></i><i style="background:${b.colors.deck}"></i></div>`}</div>
        <div class="tk-title"><b>${b.name}</b><span class="tk-tier">Tier ${b.tier}</span></div>
        <div class="tk-blurb">${b.blurb}</div>
        <div class="tk-stats">
          <div class="tk-stat"><span>Top speed ${b.stats.speed} m/s</span><div class="tk-statbar"><div style="width:${(b.stats.speed / maxSpeed) * 100}%"></div></div></div>
          <div class="tk-stat"><span>Handling</span><div class="tk-statbar"><div style="width:${Math.min(100, (b.stats.turn / 1.2) * 100)}%"></div></div></div>
          <div class="tk-stat"><span>Comfort</span><div class="hm-stars">${stars(b.stats.comfort)}</div></div>
        </div>
        ${!b.owned && !b.unlocked ? `<div class="eco-prog"><div style="width:${Math.round(b.progress * 100)}%"></div></div>` : ''}
        <div class="hm-stage-foot">${b.owned ? '<span class="hm-own">Owned</span>' : coinHtml(b.price)}${action}</div>
      </div>`;
    }).join('');
    return `<div class="hm-boats">${cards}</div><div class="hm-boat-live"></div>`;
  }

  render() {
    super.render();
    const live = this.body.querySelector('.hm-boat-live');
    if (live && boatFactory && this.isOpen) {
      const b = this.game.boats.boats.find((x) => x.id === this.boatSel);
      if (b) getPreview().live(`boat:${b.id}`, () => boatFactory(b), live, 640, 260);
    } else if (live) live.remove();
  }

  hide() { super.hide(); getPreview().stopLive(); }

  onAction(act, d) {
    this.message = '';
    if (act === 'tab') this.tab = d.id;
    else if (act === 'upgrade') {
      const before = this.game.dockUpgrades.next;
      if (this.game.dockUpgrades.upgrade()) this.message = `The ${before.name} is built. Go and have a look!`;
    } else if (act === 'boatsel') this.boatSel = d.id;
    else if (act === 'buy') { if (this.game.boats.buyBoat(d.id)) { this.boatSel = d.id; this.message = 'She\'s yours! Take her out from here whenever you like.'; } }
    else if (act === 'equip') this.game.boats.equipBoat(d.id);
    this.render();
  }
}
