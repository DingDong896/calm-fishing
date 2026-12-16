/**
 * Little hand-drawn SVG pictures for the tackle shop, built from each item's own colours
 * in data/gear.js (so a new rod or bait gets a picture for free). All original drawings.
 */

let uid = 0;
const id = (p) => `${p}${++uid}`;

/** A rod lying diagonally: cork/EVA grip, reel seat, the blank with wraps and guides. */
export function rodArt(spec) {
  const g = id('rb'), gl = id('gl');
  const grip = spec.grip === 'cork' ? '#c9a36b' : spec.grip === 'eva' ? '#2b2b2b' : '#5a4632';
  const guides = Array.from({ length: Math.min(7, spec.guides || 6) }, (_, i) => {
    const t = 0.32 + i * (0.62 / Math.max(1, (spec.guides || 6) - 1));
    const x = 14 + t * 228, y = 92 - t * 78;
    const r = 4.2 - t * 2.6;
    return `<circle cx="${x}" cy="${y - 2}" r="${r}" fill="none" stroke="#d8d8dc" stroke-width="1.3"/>
      <rect x="${x - 3}" y="${y - 0.8}" width="6" height="2" rx="1" fill="${spec.wraps}" transform="rotate(-19 ${x} ${y})"/>`;
  }).join('');
  return `<svg viewBox="0 0 260 104" class="art art-rod" aria-hidden="true">
    <defs>
      <linearGradient id="${g}" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${spec.blank}"/><stop offset=".8" stop-color="${spec.blankTip}"/><stop offset="1" stop-color="${spec.tip}"/></linearGradient>
      <linearGradient id="${gl}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    </defs>
    <ellipse cx="130" cy="98" rx="112" ry="4" fill="#000" opacity=".08"/>
    <path d="M18 94 L250 14" stroke="url(#${g})" stroke-width="5" stroke-linecap="round"/>
    <path d="M18 92.5 L250 12.5" stroke="url(#${gl})" stroke-width="1.4" stroke-linecap="round" opacity="${0.4 + (spec.gloss || 0.3) * 0.6}"/>
    <path d="M6 99 L52 83" stroke="${grip}" stroke-width="9" stroke-linecap="round"/>
    ${spec.grip === 'cork' ? Array.from({ length: 6 }, (_, i) => `<path d="M${10 + i * 7} ${98.5 - i * 2.4} l1.8 -5" stroke="#a5814e" stroke-width="1" opacity=".6"/>`).join('') : ''}
    <path d="M52 83 L68 77.5" stroke="#3b3b40" stroke-width="7" stroke-linecap="round"/>
    <path d="M68 77.5 L74 75.5" stroke="${spec.accent}" stroke-width="7.5" stroke-linecap="round"/>
    <path d="M58 81 L59 89" stroke="#555" stroke-width="2"/><circle cx="59.5" cy="92" r="5.5" fill="#4a4f57"/><circle cx="59.5" cy="92" r="2.5" fill="${spec.accent}"/>
    ${guides}
  </svg>`;
}

/** A spinning reel from the side: body, spool with stripes, handle and knob. */
export function reelArt(spec) {
  const g = id('rs');
  return `<svg viewBox="0 0 120 100" class="art art-reel" aria-hidden="true">
    <defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
    <ellipse cx="60" cy="92" rx="38" ry="4" fill="#000" opacity=".1"/>
    <path d="M52 22 L58 10 L80 10" stroke="${spec.body}" stroke-width="6" stroke-linecap="round" fill="none"/>
    <rect x="30" y="40" width="46" height="40" rx="14" fill="${spec.body}"/>
    <rect x="30" y="40" width="46" height="40" rx="14" fill="url(#${g})"/>
    <rect x="22" y="24" width="20" height="40" rx="6" fill="${spec.spool}"/>
    ${[30, 38, 46, 54].map((y) => `<rect x="22" y="${y}" width="20" height="2" fill="#000" opacity=".12"/>`).join('')}
    <rect x="18" y="22" width="4" height="44" rx="2" fill="${spec.accent}"/>
    <circle cx="76" cy="60" r="7" fill="${spec.accent}"/>
    <path d="M76 60 L102 74" stroke="#bfc3c9" stroke-width="4" stroke-linecap="round"/>
    ${spec.knob === 't-bar'
      ? `<rect x="96" y="66" width="16" height="7" rx="3.5" fill="${spec.knobColor}" transform="rotate(30 104 70)"/>`
      : `<circle cx="104" cy="75" r="6.5" fill="${spec.knobColor}"/>`}
  </svg>`;
}

/** A spool of line, wound with the line's colour, a loose end curling off. */
export function lineArt(spec) {
  const c = spec.color;
  return `<svg viewBox="0 0 120 100" class="art art-line" aria-hidden="true">
    <ellipse cx="60" cy="92" rx="34" ry="4" fill="#000" opacity=".1"/>
    <rect x="28" y="20" width="64" height="64" rx="8" fill="#3b4a5a"/>
    <rect x="36" y="22" width="48" height="60" fill="${c}" opacity="${0.6 + (spec.opacity || 0.7) * 0.4}"/>
    ${Array.from({ length: 12 }, (_, i) => `<path d="M36 ${25 + i * 4.8} L84 ${27 + i * 4.8}" stroke="#000" stroke-opacity=".08"/>`).join('')}
    <rect x="28" y="20" width="64" height="6" rx="3" fill="#56697d"/><rect x="28" y="78" width="64" height="6" rx="3" fill="#56697d"/>
    <path d="M84 50 C 100 50, 108 36, 98 28 S 84 24, 92 12" stroke="${c}" stroke-width="2" fill="none" opacity=".95"/>
    <circle cx="60" cy="52" r="6" fill="#2a3542"/>
  </svg>`;
}

/** Each bait drawn as itself. */
export function baitArt(spec) {
  const c = spec.color;
  const art = {
    worm: `<path d="M20 64 C 34 40, 50 80, 64 56 S 92 40, 100 54" stroke="${c}" stroke-width="11" stroke-linecap="round" fill="none"/>
      ${[30, 44, 58, 72, 86].map((x, i) => `<path d="M${x} ${i % 2 ? 50 : 62} l2 7" stroke="#8a3f35" stroke-width="1.4" opacity=".5"/>`).join('')}
      <circle cx="99" cy="52" r="1.6" fill="#3b1f1a"/>`,
    shrimp: `<path d="M28 44 C 40 20, 86 18, 92 46 C 96 66, 70 80, 52 70" stroke="${c}" stroke-width="16" stroke-linecap="round" fill="none"/>
      ${[0, 1, 2, 3, 4].map((i) => `<path d="M${40 + i * 11} ${30 - (i === 2 ? 3 : 0)} l2 12" stroke="#d07a5f" stroke-width="1.6" opacity=".6"/>`).join('')}
      <path d="M50 70 L36 80 M52 72 L42 86" stroke="${c}" stroke-width="4" stroke-linecap="round"/>
      <path d="M28 44 C 14 34, 10 26, 6 18 M30 42 C 20 40, 12 40, 4 36" stroke="#d98a70" stroke-width="1.4" fill="none"/>
      <circle cx="32" cy="40" r="2.2" fill="#2a1a14"/>`,
    spinner: `<path d="M14 50 L40 50" stroke="#9aa0a8" stroke-width="2"/><circle cx="12" cy="50" r="3" fill="none" stroke="#9aa0a8" stroke-width="1.6"/>
      <ellipse cx="58" cy="40" rx="18" ry="10" fill="${c}" transform="rotate(-25 58 40)"/>
      <ellipse cx="54" cy="37" rx="9" ry="3.5" fill="#fff" opacity=".7" transform="rotate(-25 54 37)"/>
      <path d="M40 50 L84 50" stroke="#9aa0a8" stroke-width="2"/>
      <rect x="62" y="45" width="22" height="10" rx="5" fill="#e5483d"/>
      <path d="M86 50 C 96 50, 100 56, 96 64 C 92 70, 86 66, 88 60" stroke="#9aa0a8" stroke-width="2" fill="none"/>
      <path d="M84 50 l10 -6 M84 50 l12 2 M84 50 l9 8" stroke="#f2c94c" stroke-width="2"/>`,
    squid: `<ellipse cx="44" cy="50" rx="26" ry="13" fill="${c}"/>
      <path d="M18 50 L6 40 L8 60 Z" fill="${c}"/>
      ${[0, 1, 2, 3, 4].map((i) => `<path d="M68 ${44 + i * 3} C 84 ${38 + i * 5}, 92 ${46 + i * 4}, 106 ${36 + i * 8}" stroke="${c}" stroke-width="3" stroke-linecap="round" fill="none"/>`).join('')}
      <circle cx="58" cy="46" r="3.2" fill="#123"/><circle cx="59" cy="45" r="1" fill="#fff"/>
      <ellipse cx="38" cy="45" rx="14" ry="4" fill="#fff" opacity=".45"/>`,
  }[spec.id] || `<circle cx="60" cy="50" r="22" fill="${c}"/>`;
  return `<svg viewBox="0 0 120 100" class="art art-bait${spec.id === 'squid' ? ' glow' : ''}" aria-hidden="true">
    <ellipse cx="60" cy="92" rx="36" ry="4" fill="#000" opacity=".1"/>${art}</svg>`;
}

/** A boombox for the gadgets tab. */
export function boomboxArt() {
  return `<svg viewBox="0 0 120 100" class="art art-boom" aria-hidden="true">
    <ellipse cx="60" cy="92" rx="44" ry="4" fill="#000" opacity=".1"/>
    <path d="M30 34 L30 18 L90 18 L90 34" stroke="#cfd2d6" stroke-width="5" fill="none" stroke-linecap="round"/>
    <path d="M78 26 L84 2" stroke="#cfd2d6" stroke-width="1.5"/>
    <rect x="10" y="32" width="100" height="54" rx="12" fill="#e8735a"/>
    <rect x="16" y="40" width="88" height="38" rx="6" fill="#2a2725"/>
    ${[34, 86].map((x) => `<circle cx="${x}" cy="59" r="15" fill="#151413"/><circle cx="${x}" cy="59" r="12" fill="#3a3633"/><circle cx="${x}" cy="59" r="5" fill="#1d1b1a"/><circle cx="${x}" cy="59" r="15.5" fill="none" stroke="#d4d4d8" stroke-width="1.5"/>`).join('')}
    <rect x="50" y="46" width="20" height="11" rx="2" fill="#7fe0d0"/>
    ${[0, 1, 2, 3].map((i) => `<rect x="${51 + i * 5}" y="63" width="3" height="3" fill="#d4d4d8"/>`).join('')}
    <rect x="16" y="80" width="88" height="2" fill="#ff5fa2"/>
  </svg>`;
}

/** The scene across the top of the shop: sea, the stall's awning and a rod over the counter. */
export function shopBanner() {
  return `<svg viewBox="0 0 600 90" preserveAspectRatio="xMidYMid slice" class="tk-banner-art" aria-hidden="true">
    <defs>
      <linearGradient id="tkSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bfe6f2"/><stop offset="1" stop-color="#f6e7c4"/></linearGradient>
      <linearGradient id="tkSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3fa7b8"/><stop offset="1" stop-color="#2a7f9c"/></linearGradient>
    </defs>
    <rect width="600" height="90" fill="url(#tkSky)"/>
    <circle cx="520" cy="30" r="16" fill="#ffe28a"/>
    <path d="M0 56 Q 150 50 300 56 T 600 54 L600 90 L0 90 Z" fill="url(#tkSea)"/>
    ${[60, 190, 330, 460].map((x) => `<path d="M${x} 66 q 8 -4 16 0 t 16 0" stroke="#d8f2f2" stroke-width="2" fill="none" opacity=".7"/>`).join('')}
    <path d="M440 52 l 30 0 l -6 6 l -20 0 z" fill="#f4efe2"/><path d="M455 52 l0 -16 l 10 14 z" fill="#e8735a"/>
    ${Array.from({ length: 13 }, (_, i) => `<path d="M${i * 48} 0 L${i * 48 + 48} 0 L${i * 48 + 48} 16 Q ${i * 48 + 24} 28 ${i * 48} 16 Z" fill="${i % 2 ? '#f4efe2' : '#3f86b8'}"/>`).join('')}
  </svg>`;
}
