/**
 * Gentle first-time tips: one small card at a time, each shown once, as the player
 * reaches each part of the game (fish -> sell -> plant -> order -> cook, plus the
 * boat and the cottage). Seen tips are remembered in save.data.tips.
 * Click a card (or wait) to dismiss it.
 */
const TIPS = [
  { id: 'welcome', when: () => true,
    title: 'Welcome to the island', text: 'Walk to the water’s edge or out along the dock, then hold <b>Space</b> to cast. Press <b>H</b> any time for controls.' },
  { id: 'firstCatch', when: (g) => g.save.data.stats.totalCatches >= 1,
    title: 'Into the bag it goes', text: 'Your catches wait in your bag (<b>I</b>). Sell them at the <b>Market</b> up the sandy path, or keep some to cook.' },
  { id: 'firstSale', when: (g) => (g.save.data.stats.fishSold || 0) >= 1,
    title: 'Grow something', text: 'Plant your potato seeds in the garden beds beside the market: walk up and press <b>E</b>. They grow while you fish.' },
  { id: 'firstPlant', when: (g) => (g.save.data.farm?.plots || []).some((p) => p.cropId) || (g.save.data.stats.cropsHarvested || 0) > 0,
    title: 'More seeds', text: 'Order seeds at the <b>Supply board</b> by the dock. The ferry brings them over in about a minute.' },
  { id: 'firstHarvest', when: (g) => (g.save.data.stats.cropsHarvested || 0) >= 1,
    title: 'Something tasty', text: 'At the <b>Kitchen</b> fire, a fish and two potatoes make Fish & Chips, worth far more than either on its own.' },
  { id: 'boat', when: (g) => g.save.data.stats.totalCatches >= 3,
    title: 'Your boat', text: 'Your skiff is tied up at the end of the dock. Press <b>E</b> beside it to sail. Deeper water holds bigger fish.' },
  { id: 'cottage', when: (g) => g.save.data.stats.totalCatches >= 5,
    title: 'A place of your own', text: 'Your cottage is just west of the village. Step inside and press <b>B</b> to decorate. Your starter furniture, radio speaker included, is waiting.' },
];

export class Tips {
  constructor(game) {
    this.game = game;
    const d = game.save.data;
    if (!d.tips || typeof d.tips !== 'object') d.tips = {};
    this.seen = d.tips;
    this.card = document.createElement('div');
    this.card.style.cssText = `position:fixed;left:50%;top:104px;transform:translate(-50%,-12px);z-index:13;
      width:min(420px,86vw);padding:12px 18px 13px;border-radius:16px;background:rgba(251,243,226,.96);
      color:#3b2f22;font:14px/1.45 system-ui,sans-serif;box-shadow:0 10px 28px rgba(0,0,0,.25),inset 0 0 0 2px #e6d2a8;
      opacity:0;pointer-events:none;transition:opacity .35s, transform .35s;cursor:pointer`;
    document.body.appendChild(this.card);
    this.card.addEventListener('click', () => this._hide());
    this.showing = null;
    this._t = 0;
    this._delay = 1.5; // let the island load in before the welcome
  }

  update(dt) {
    if (this._delay > 0) { this._delay -= dt; return; }
    // wait for a quiet moment: no menu, no catch card, no bite alert, no fish on the line
    const catchCard = document.getElementById('card'), bite = document.getElementById('bite');
    const fishing = this.game.modes?.get?.('shore')?.fishing;
    const busy = this.game.screens?.isOpen || this.game.mode?.constructor?.name === 'GalleryMode' ||
      (catchCard && catchCard.style.opacity === '1') || (bite && bite.style.display === 'block') || fishing?.busy;
    if (this.showing) {
      this._t -= dt;
      if (this._t <= 0 || busy) this._hide();
      return;
    }
    if (busy) return;
    const next = TIPS.find((t) => !this.seen[t.id] && t.when(this.game));
    if (next) this._show(next);
  }

  _show(tip) {
    this.showing = tip;
    this._t = 11;
    this.seen[tip.id] = true;
    this.game.save.save();
    this.card.innerHTML = `<div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#2f9e7a;font-weight:700">Tip</div>
      <div style="font-size:16px;font-weight:700;color:#2f5d4a;margin:2px 0 3px">${tip.title}</div><div>${tip.text}</div>
      <div style="font-size:11px;color:#a08a66;margin-top:6px">click to dismiss</div>`;
    this.card.style.opacity = 1; this.card.style.transform = 'translate(-50%,0)'; this.card.style.pointerEvents = 'auto';
  }

  _hide() {
    this.showing = null;
    this._delay = 2.5; // a breather before the next tip
    this.card.style.opacity = 0; this.card.style.transform = 'translate(-50%,-12px)'; this.card.style.pointerEvents = 'none';
  }
}
