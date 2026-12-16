import './home.css';
import { JournalScreen, fmtTime } from './JournalScreen.js';

/** Island Radio: now playing, transport buttons, track list, volume and power. */
export class RadioScreen extends JournalScreen {
  constructor(game) {
    super(game, 'radio', { title: 'Island Radio' });
    this.refreshOnChange = false; // economy changes don't matter here; music events re-render
    game.music?.subscribe((ev) => { if (this.isOpen && ev.type !== 'volume') this.render(); });
    this.body.addEventListener('input', (e) => {
      if (e.target.matches('[data-vol]')) {
        game.music.setVolume(Number(e.target.value) / 100);
        const out = this.body.querySelector('.hm-volnum');
        if (out) out.textContent = `${e.target.value}%`;
      }
    });
  }

  get music() { return this.game.music; }

  subtitle() { return 'Original music made right here on the island. Stand near a speaker to listen.'; }

  html() {
    const m = this.music, t = m.current, pos = m.position;
    const vol = Math.round(m.volume * 100);
    const far = m.isPlaying && m.proximity < 0.05;
    return `
      <div class="hm-radio">
        <div class="hm-disc${m.isPlaying ? ' spin' : ''}"><i></i></div>
        <div class="hm-now">
          <div class="eco-meta">${m.on ? (m.isPlaying ? 'Now playing' : 'Paused') : 'Radio off'} · ${m.stationName}</div>
          <h2>${t.title}</h2>
          <div class="blurb">${t.mood} · ${t.bpm} bpm</div>
          <div class="eco-prog"><div class="hm-pos" style="width:${(pos.seconds / pos.length) * 100}%"></div></div>
          <div class="hm-times"><span class="hm-t0">${fmtTime(pos.seconds * 1000)}</span><span>${fmtTime(pos.length * 1000)}</span></div>
          <div class="hm-transport">
            <button class="hm-round" data-act="prev" title="Previous">&#9198;</button>
            <button class="hm-round big" data-act="toggle" title="Play / pause">${m.isPlaying ? '&#10074;&#10074;' : '&#9654;'}</button>
            <button class="hm-round" data-act="next" title="Next">&#9197;</button>
          </div>
          ${far ? '<div class="cat-hint">You\'re too far from a speaker to hear it. Place one at home, or walk closer.</div>' : ''}
        </div>
      </div>
      <div class="hm-radio-row">
        <label>Volume <input type="range" min="0" max="100" value="${vol}" data-vol> <span class="hm-volnum">${vol}%</span></label>
        <button class="tk-btn ${m.on ? 'alt' : ''}" data-act="power">${m.on ? 'Turn radio off' : 'Turn radio on'}</button>
      </div>
      <section><h3>Playlist</h3><div class="eco-list">${m.tracks.map((tr, i) => `
        <div class="eco-row hm-track${i === m.index ? ' on' : ''}" data-act="pick" data-i="${i}">
          <span class="hm-tracknum">${i === m.index && m.isPlaying ? '&#9835;' : i + 1}</span>
          <div class="eco-main"><b>${tr.title}</b><span class="eco-meta">${tr.mood}</span></div>
          <span class="eco-meta">${fmtTime(m.composition(i).seconds * 1000)}</span>
        </div>`).join('')}</div></section>`;
  }

  tick() {
    super.tick();
    if (!this.isOpen) return;
    const pos = this.music.position;
    const bar = this.body.querySelector('.hm-pos'), t0 = this.body.querySelector('.hm-t0');
    if (bar) bar.style.width = `${(pos.seconds / pos.length) * 100}%`;
    if (t0) t0.textContent = fmtTime(pos.seconds * 1000);
  }

  onAction(act, d) {
    const m = this.music;
    if (act === 'toggle') m.toggle();
    else if (act === 'next') m.next();
    else if (act === 'prev') m.prev();
    else if (act === 'power') m.setOn(!m.on);
    else if (act === 'pick') { m.select(Number(d.i)); if (!m.isPlaying) m.play(); }
    this.render();
  }
}
