// Roadblocks UI icons in the glossy 2000s-messenger style: soft radial shading, thin outline
// a few shades darker than the fill, and a white gloss highlight on top.
// Replaces OS emoji so every platform renders the same art.

// Gradient ids must be unique per <svg>: a gradient defined inside a hidden icon would not paint
// a visible icon that references it.
let seq = 0;

export type Stops = [offset: number, color: string][];
export const stops = (s: Stops) => s.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('');
export const radial = (id: string, s: Stops, cx = 0.38, cy = 0.3, r = 0.8) =>
  `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}">${stops(s)}</radialGradient>`;
export const linear = (id: string, s: Stops) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops(s)}</linearGradient>`;
export const line = (c: string, w = 1.1) => `stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
// White gloss shape: fades from bright white to clear, top to bottom.
export const gloss = (id: string, d: string) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><path d="${d}" fill="url(#${id})"/>`;

export const GOLD: Stops = [[0, '#fff7b0'], [0.45, '#ffd426'], [1, '#e08a00']];
export const GOLD_LINE = '#8a5200';
export const SKIN: Stops = [[0, '#ffe9a8'], [0.5, '#ffc94a'], [1, '#e0951c']];

const thumb = (p: string) =>
  `<defs>${linear(p + 'c', [[0, '#7fc0ff'], [1, '#1f63c4']])}${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
  `<rect x="2.4" y="9" width="3.8" height="8.4" rx="1" fill="url(#${p}c)" ${line('#123f7a')}/>` +
  `<path d="M6.2 9.2l3.3-5.5c.8-1.3 2.7-.8 2.5.8L11.5 8.2h4.4c1.4 0 2.3 1.2 1.9 2.5l-1.5 5.3c-.3.9-1.1 1.4-2 1.4H6.2z" fill="url(#${p}h)" ${line('#8a4d00')}/>` +
  `<path d="M11.8 11.2h5M11.6 13.6h4.6" fill="none" ${line('#b06a10', 0.8)}/>` +
  gloss(p + 'g', 'M7.4 9.6l2.6-4.4c.4-.6 1-.5 1 .1l-.4 3.4z');

export const ICONS: Record<UiIconName, (p: string) => string> = {
  menu: (p) =>
    `<defs>${linear(p + 'b', [[0, '#ffffff'], [1, '#cfe0f2']])}</defs>` +
    [3.6, 8.6, 13.6].map((y) => `<rect x="2.8" y="${y}" width="14.4" height="2.9" rx="1.45" fill="url(#${p}b)" ${line('#0b3d72', 0.9)}/>`).join('') +
    gloss(p + 'g', 'M3.8 3.9h12.4v1.1H3.8zM3.8 8.9h12.4v1.1H3.8zM3.8 13.9h12.4v1.1H3.8z'),
  search: (p) =>
    `<defs>${linear(p + 'h', [[0, '#c98b4a'], [1, '#7a4413']])}${radial(p + 'l', [[0, '#ffffff'], [0.5, '#bfe6ff'], [1, '#5aa8e6']])}${linear(p + 'r', [[0, '#f2f5f8'], [1, '#8d99a6']])}</defs>` +
    `<path d="M12.2 12.2l4.9 4.9" stroke="#5a2f08" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M12.2 12.2l4.9 4.9" stroke="url(#${p}h)" stroke-width="2.6" stroke-linecap="round"/>` +
    `<circle cx="8.4" cy="8.4" r="5.9" fill="url(#${p}r)" ${line('#4a5563')}/>` +
    `<circle cx="8.4" cy="8.4" r="4.4" fill="url(#${p}l)" ${line('#4a5563', 0.7)}/>` +
    gloss(p + 'g', 'M5.2 7.6a3.4 3.2 0 0 1 6.4 0z'),
  bell: (p) =>
    `<defs>${radial(p + 'b', GOLD)}</defs>` +
    `<circle cx="10" cy="16.2" r="1.8" fill="#c27400" ${line(GOLD_LINE)}/>` +
    `<path d="M10 2.4c-3.3 0-4.8 2.5-4.8 5.6v3.3l-1.8 2.8h13.2l-1.8-2.8V8c0-3.1-1.5-5.6-4.8-5.6z" fill="url(#${p}b)" ${line(GOLD_LINE)}/>` +
    gloss(p + 'g', 'M6.9 7.6c.2-2.4 1.4-3.8 3.1-3.8s2.9 1.4 3.1 3.8z'),
  mail: (p) =>
    `<defs>${linear(p + 'e', [[0, '#ffffff'], [1, '#d9e3ee']])}${linear(p + 'f', [[0, '#ffffff'], [1, '#c3d3e6']])}</defs>` +
    `<rect x="2.2" y="4.6" width="15.6" height="11.2" rx="1.4" fill="url(#${p}e)" ${line('#4d6280')}/>` +
    `<path d="M2.7 15.2l5.6-4.6M17.3 15.2l-5.6-4.6" fill="none" ${line('#8ea1b8', 0.8)}/>` +
    `<path d="M2.7 5.3L10 11l7.3-5.7z" fill="url(#${p}f)" ${line('#4d6280')}/>` +
    gloss(p + 'g', 'M4 5.2h12l-6 4.4z'),
  thumbUp: thumb,
  thumbDown: (p) => `<g transform="rotate(180 10 10)">${thumb(p)}</g>`,
  flame: (p) =>
    `<defs>${radial(p + 'o', [[0, '#ffe066'], [0.45, '#ff8a1f'], [1, '#d4300a']], 0.5, 0.75, 0.8)}${radial(p + 'i', [[0, '#ffffff'], [0.4, '#fff59a'], [1, '#ffc21a']], 0.5, 0.7, 0.7)}</defs>` +
    `<path d="M10 1.4c1 3.4 5.8 5.1 5.8 10.1a5.8 5.8 0 0 1-11.6 0c0-3.1 2-4.6 2.6-7.2 1.5 1.5 1.5 3.1 2.1 3.6 1-2.1 1.6-4.1 1.1-6.5z" fill="url(#${p}o)" ${line('#8f2200')}/>` +
    `<path d="M10 9.2c1.1 2 3.1 2.5 3.1 4.6a3.1 3.1 0 0 1-6.2 0c0-1.6 1.6-2.7 3.1-4.6z" fill="url(#${p}i)"/>` +
    gloss(p + 'g', 'M8.6 4.4c.6 1.4 1.8 2.2 2.6 3.2-1.4-.2-2.8-1.4-2.6-3.2z'),
  party: (p) =>
    `<defs>${linear(p + 'c', [[0, '#d48bff'], [1, '#7a1fc4']])}${radial(p + 'b', [[0, '#bfe4ff'], [1, '#1f63c4']])}${radial(p + 'y', GOLD)}${radial(p + 'r', [[0, '#ffb3a8'], [1, '#c62a1c']])}</defs>` +
    `<path d="M2.6 17.4L6.8 6l7.2 7.2z" fill="url(#${p}c)" ${line('#4a0f80')}/>` +
    `<path d="M4.3 12.7l3 3M5.6 9.3l5.1 5.1" stroke="#ffe066" stroke-width="1.4" stroke-linecap="round"/>` +
    `<circle cx="13.6" cy="3.6" r="1.6" fill="url(#${p}b)" ${line('#123f7a', 0.8)}/>` +
    `<circle cx="17" cy="8.4" r="1.4" fill="url(#${p}y)" ${line(GOLD_LINE, 0.8)}/>` +
    `<circle cx="10.4" cy="2.8" r="1.2" fill="url(#${p}r)" ${line('#7a1209', 0.8)}/>` +
    `<path d="M12.6 7.4c1.6-1.6 3.4-1.2 4.6-2.6" fill="none" stroke="#ff4fa3" stroke-width="1.4" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M6.8 6.6l.8 1.5-1 .8-.5-1.3z'),
  play: (p) =>
    `<defs>${linear(p + 'p', [[0, '#ffffff'], [1, '#d7e4f0']])}</defs>` +
    `<path d="M5.8 3.4L16.6 10 5.8 16.6z" fill="url(#${p}p)" ${line('rgba(0,0,0,.4)', 1)}/>` +
    gloss(p + 'g', 'M6.6 5.2l6.2 4.2h-3.4L6.6 7.8z'),
  star: (p) =>
    `<defs>${radial(p + 's', GOLD, 0.45, 0.35, 0.75)}</defs>` +
    `<path d="M10 1.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="url(#${p}s)" ${line(GOLD_LINE)}/>` +
    gloss(p + 'g', 'M7.9 7.6L10 3.4l2.1 4.2z'),
  sparkle: (p) =>
    `<defs>${radial(p + 's', [[0, '#ffffff'], [0.45, '#fff2a0'], [1, '#f2b600']], 0.5, 0.5, 0.6)}</defs>` +
    `<path d="M10 1.4l2 6.6 6.6 2-6.6 2-2 6.6-2-6.6-6.6-2 6.6-2z" fill="url(#${p}s)" ${line('#9a6a00', 0.9)}/>` +
    gloss(p + 'g', 'M9.2 6.2L10 2.8l.8 3.4z'),
  close: (p) =>
    `<defs>${radial(p + 'r', [[0, '#ff9c8f'], [0.5, '#e8402f'], [1, '#a8170c']])}</defs>` +
    `<circle cx="10" cy="10" r="8" fill="url(#${p}r)" ${line('#6e0d06')}/>` +
    `<path d="M6.9 6.9l6.2 6.2M13.1 6.9l-6.2 6.2" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M4.4 8.6a5.8 4.6 0 0 1 11.2 0z'),
  stop: (p) =>
    `<defs>${radial(p + 'r', [[0, '#ff9c8f'], [0.5, '#e8402f'], [1, '#a8170c']])}</defs>` +
    `<rect x="3.8" y="3.8" width="12.4" height="12.4" rx="2.6" fill="url(#${p}r)" ${line('#6e0d06')}/>` +
    gloss(p + 'g', 'M5.2 9.6V6.4c0-.7.5-1.2 1.2-1.2h7.2c.7 0 1.2.5 1.2 1.2v3.2z'),
  check: (p) =>
    `<defs>${linear(p + 'k', [[0, '#9cf07a'], [1, '#1f9a2e']])}</defs>` +
    `<path d="M3.4 10.4l2.4-2.3 2.6 2.6 6-6.4 2.4 2.3-8.4 8.8z" fill="url(#${p}k)" ${line('#0d5a18')}/>` +
    `<path d="M5.6 9.3l2.8 2.8" stroke="#fff" stroke-opacity=".7" stroke-width=".9" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M3.6 9.8l2.4-2.3.9.9-2.4 2.3z'),
  caret: (p) => `<path d="M5 7.5l5 5.5 5-5.5z" fill="#1d3554" stroke="#1d3554" stroke-width="1.2" stroke-linejoin="round"/>` +
    gloss(p + 'g', 'M5.8 7.6h8.4v1H5.8z'),

  // ---- Weapons (hotbar). Same recipe: shaded fill, tinted outline, white gloss. ----
  sword: (p) =>
    `<defs>${linear(p + 'b', [[0, '#ffffff'], [0.5, '#d4dde8'], [1, '#8d9aab']])}${radial(p + 'g', GOLD)}${linear(p + 'h', [[0, '#a8683a'], [1, '#5a3214']])}</defs>` +
    `<g transform="rotate(45 10 10)">` +
    `<path d="M10 .8l1.7 2.2v9.2H8.3V3z" fill="url(#${p}b)" ${line('#3f4a5a', 0.9)}/>` +
    `<path d="M10 2.2v9.4" stroke="#fff" stroke-width=".7" stroke-opacity=".9"/>` +
    gloss(p + 'k', 'M8.6 3.2L10 1.2v8.4H8.6z') +
    `<rect x="9" y="14" width="2" height="3.4" rx=".6" fill="url(#${p}h)" ${line('#3d1f08', 0.8)}/>` +
    `<rect x="5.6" y="12" width="8.8" height="2.2" rx="1.1" fill="url(#${p}g)" ${line(GOLD_LINE, 0.9)}/>` +
    `<circle cx="10" cy="18.3" r="1.3" fill="url(#${p}g)" ${line(GOLD_LINE, 0.8)}/>` +
    `</g>`,
  rocket: (p) =>
    `<defs>${linear(p + 't', [[0, '#c6d98a'], [0.5, '#7f9a3e'], [1, '#4a5e1c']])}${radial(p + 'r', [[0, '#ffb3a8'], [0.5, '#e8402f'], [1, '#a8170c']], 0.3, 0.3, 0.9)}${linear(p + 'k', [[0, '#5d6878'], [1, '#2b323c']])}</defs>` +
    `<g transform="rotate(-12 10 10)">` +
    `<rect x="6.4" y="11.8" width="2.6" height="4.8" rx=".7" fill="url(#${p}k)" ${line('#161b22', 0.8)}/>` +
    `<path d="M14.6 7.2h1.6c1.8 0 3 1.3 3 2.8s-1.2 2.8-3 2.8h-1.6z" fill="url(#${p}r)" ${line('#6e0d06', 0.9)}/>` +
    `<rect x="1.4" y="6.6" width="13.6" height="6.8" rx="1.6" fill="url(#${p}t)" ${line('#2f3d0e', 1)}/>` +
    `<rect x="1.4" y="6.6" width="2.2" height="6.8" rx=".8" fill="#2f3d0e"/>` +
    `<rect x="9.6" y="4.6" width="3" height="2" rx=".5" fill="url(#${p}k)" ${line('#161b22', 0.7)}/>` +
    gloss(p + 'g', 'M4.2 7.4h10v2.2h-10z') +
    `</g>`,
  slingshot: (p) =>
    `<defs>${radial(p + 's', [[0, '#e8edf2'], [1, '#7a8594']])}</defs>` +
    `<path d="M5 3.2L10 10.6L15 3.2M10 10.6V18.4" fill="none" stroke="#4a2608" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M5 3.2L10 10.6L15 3.2M10 10.6V18.4" fill="none" stroke="#c98b4a" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M5.4 3.6L9.6 9.8M9.6 11.4v6" fill="none" stroke="#f3c78f" stroke-width=".8" stroke-linecap="round"/>` +
    `<path d="M5 4.2Q10 10 15 4.2" fill="none" stroke="#c62a1c" stroke-width="1.3" stroke-linecap="round"/>` +
    `<circle cx="10" cy="7.3" r="1.7" fill="url(#${p}s)" ${line('#3f4a5a', 0.8)}/>` +
    gloss(p + 'g', 'M5.2 3.2l1.6-.1 2.8 4.3-.8.4z'),
  bomb: (p) =>
    `<defs>${radial(p + 'b', [[0, '#7c8794'], [0.45, '#2e353f'], [1, '#0b0e12']], 0.35, 0.3, 0.8)}${linear(p + 'c', [[0, '#c3ccd6'], [1, '#5d6878']])}${radial(p + 'f', [[0, '#ffffff'], [0.4, '#fff07a'], [1, '#ff8a1f']], 0.5, 0.5, 0.6)}</defs>` +
    `<path d="M13.6 5.4c1-1.8 2.2-2.4 3.4-2" fill="none" stroke="#5a3214" stroke-width="1.6" stroke-linecap="round"/>` +
    `<circle cx="9.4" cy="12" r="6.4" fill="url(#${p}b)" ${line('#000', 1)}/>` +
    `<rect x="11.2" y="4.6" width="3.6" height="2.8" rx=".6" transform="rotate(40 13 6)" fill="url(#${p}c)" ${line('#20262e', 0.8)}/>` +
    `<path d="M17.4 .8l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z" fill="url(#${p}f)" ${line('#b4500a', 0.6)}/>` +
    gloss(p + 'g', 'M5.4 10.6a4.2 3.4 0 0 1 6.4-3.2 5 5 0 0 0-6.4 3.2z'),
  snowball: (p) =>
    `<defs>${radial(p + 's', [[0, '#ffffff'], [0.55, '#e6f5ff'], [1, '#8fc4ea']], 0.38, 0.32, 0.8)}</defs>` +
    `<circle cx="10" cy="10.6" r="7.4" fill="url(#${p}s)" ${line('#3d78a8', 1)}/>` +
    `<path d="M6.6 13.6c.8.4 1.4.4 2 0M11.6 15c.6.2 1.2.1 1.6-.3M12.8 9.6c.5.3 1 .3 1.4 0" fill="none" stroke="#a9d2f0" stroke-width=".8" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5.4 8.4a4.8 3.6 0 0 1 8.4-1.6 6 6 0 0 0-8.4 1.6z'),
};

export type UiIconName =
  | 'menu' | 'search' | 'bell' | 'mail' | 'thumbUp' | 'thumbDown' | 'flame' | 'party'
  | 'play' | 'star' | 'sparkle' | 'close' | 'stop' | 'check' | 'caret'
  | 'sword' | 'rocket' | 'slingshot' | 'bomb' | 'snowball';

/** Unique gradient-id prefix for one inline <svg>; shared by every icon registry. */
export function nextIconPrefix(): string {
  return `rbi${++seq}`;
}

/** Escape HTML attribute values (used for icon class names). */
export function escAttr(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Inline SVG icon; decorative (aria-hidden) — give the parent button its own label. */
export function uiIcon(name: UiIconName, cls = 'w-4 h-4'): string {
  if (!Object.prototype.hasOwnProperty.call(ICONS, name)) return '';
  return `<svg viewBox="0 0 20 20" class="rb-icon ${escAttr(cls)}" aria-hidden="true" focusable="false">${ICONS[name](nextIconPrefix())}</svg>`;
}
