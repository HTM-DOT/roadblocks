// Roadblocks UI icons in the glossy 2000s-messenger style: soft radial shading, thin outline
// a few shades darker than the fill, and a white gloss highlight on top.
// Replaces OS emoji so every platform renders the same art.

// Gradient ids must be unique per <svg>: a gradient defined inside a hidden icon would not paint
// a visible icon that references it.
let seq = 0;

type Stops = [offset: number, color: string][];
const stops = (s: Stops) => s.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('');
const radial = (id: string, s: Stops, cx = 0.38, cy = 0.3, r = 0.8) =>
  `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}">${stops(s)}</radialGradient>`;
const linear = (id: string, s: Stops) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops(s)}</linearGradient>`;
const line = (c: string, w = 1.1) => `stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
// White gloss shape: fades from bright white to clear, top to bottom.
const gloss = (id: string, d: string) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><path d="${d}" fill="url(#${id})"/>`;

const GOLD: Stops = [[0, '#fff7b0'], [0.45, '#ffd426'], [1, '#e08a00']];
const GOLD_LINE = '#8a5200';
const SKIN: Stops = [[0, '#ffe9a8'], [0.5, '#ffc94a'], [1, '#e0951c']];

const thumb = (p: string) =>
  `<defs>${linear(p + 'c', [[0, '#7fc0ff'], [1, '#1f63c4']])}${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
  `<rect x="2.4" y="9" width="3.8" height="8.4" rx="1" fill="url(#${p}c)" ${line('#123f7a')}/>` +
  `<path d="M6.2 9.2l3.3-5.5c.8-1.3 2.7-.8 2.5.8L11.5 8.2h4.4c1.4 0 2.3 1.2 1.9 2.5l-1.5 5.3c-.3.9-1.1 1.4-2 1.4H6.2z" fill="url(#${p}h)" ${line('#8a4d00')}/>` +
  `<path d="M11.8 11.2h5M11.6 13.6h4.6" fill="none" ${line('#b06a10', 0.8)}/>` +
  gloss(p + 'g', 'M7.4 9.6l2.6-4.4c.4-.6 1-.5 1 .1l-.4 3.4z');

const ICONS: Record<UiIconName, (p: string) => string> = {
  menu: (p) =>
    `<defs>${linear(p + 'b', [[0, '#ffffff'], [1, '#cfe0f2']])}</defs>` +
    [3.6, 8.6, 13.6].map((y) => `<rect x="2.8" y="${y}" width="14.4" height="2.9" rx="1.45" fill="url(#${p}b)" ${line('#0b3d72', 0.9)}/>`).join(''),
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
    `<path d="M2.7 5.3L10 11l7.3-5.7z" fill="url(#${p}f)" ${line('#4d6280')}/>`,
  thumbUp: thumb,
  thumbDown: (p) => `<g transform="rotate(180 10 10)">${thumb(p)}</g>`,
  flame: (p) =>
    `<defs>${radial(p + 'o', [[0, '#ffe066'], [0.45, '#ff8a1f'], [1, '#d4300a']], 0.5, 0.75, 0.8)}${radial(p + 'i', [[0, '#ffffff'], [0.4, '#fff59a'], [1, '#ffc21a']], 0.5, 0.7, 0.7)}</defs>` +
    `<path d="M10 1.4c1 3.4 5.8 5.1 5.8 10.1a5.8 5.8 0 0 1-11.6 0c0-3.1 2-4.6 2.6-7.2 1.5 1.5 1.5 3.1 2.1 3.6 1-2.1 1.6-4.1 1.1-6.5z" fill="url(#${p}o)" ${line('#8f2200')}/>` +
    `<path d="M10 9.2c1.1 2 3.1 2.5 3.1 4.6a3.1 3.1 0 0 1-6.2 0c0-1.6 1.6-2.7 3.1-4.6z" fill="url(#${p}i)"/>`,
  party: (p) =>
    `<defs>${linear(p + 'c', [[0, '#d48bff'], [1, '#7a1fc4']])}${radial(p + 'b', [[0, '#bfe4ff'], [1, '#1f63c4']])}${radial(p + 'y', GOLD)}${radial(p + 'r', [[0, '#ffb3a8'], [1, '#c62a1c']])}</defs>` +
    `<path d="M2.6 17.4L6.8 6l7.2 7.2z" fill="url(#${p}c)" ${line('#4a0f80')}/>` +
    `<path d="M4.3 12.7l3 3M5.6 9.3l5.1 5.1" stroke="#ffe066" stroke-width="1.4" stroke-linecap="round"/>` +
    `<circle cx="13.6" cy="3.6" r="1.6" fill="url(#${p}b)" ${line('#123f7a', 0.8)}/>` +
    `<circle cx="17" cy="8.4" r="1.4" fill="url(#${p}y)" ${line(GOLD_LINE, 0.8)}/>` +
    `<circle cx="10.4" cy="2.8" r="1.2" fill="url(#${p}r)" ${line('#7a1209', 0.8)}/>` +
    `<path d="M12.6 7.4c1.6-1.6 3.4-1.2 4.6-2.6" fill="none" stroke="#ff4fa3" stroke-width="1.4" stroke-linecap="round"/>`,
  play: (p) =>
    `<defs>${linear(p + 'p', [[0, '#ffffff'], [1, '#d7e4f0']])}</defs>` +
    `<path d="M5.8 3.4L16.6 10 5.8 16.6z" fill="url(#${p}p)" ${line('rgba(0,0,0,.4)', 1)}/>`,
  star: (p) =>
    `<defs>${radial(p + 's', GOLD, 0.45, 0.35, 0.75)}</defs>` +
    `<path d="M10 1.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="url(#${p}s)" ${line(GOLD_LINE)}/>` +
    gloss(p + 'g', 'M7.9 7.6L10 3.4l2.1 4.2z'),
  sparkle: (p) =>
    `<defs>${radial(p + 's', [[0, '#ffffff'], [0.45, '#fff2a0'], [1, '#f2b600']], 0.5, 0.5, 0.6)}</defs>` +
    `<path d="M10 1.4l2 6.6 6.6 2-6.6 2-2 6.6-2-6.6-6.6-2 6.6-2z" fill="url(#${p}s)" ${line('#9a6a00', 0.9)}/>`,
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
    `<path d="M5.6 9.3l2.8 2.8" stroke="#fff" stroke-opacity=".7" stroke-width=".9" stroke-linecap="round"/>`,
  caret: () => `<path d="M5 7.5l5 5.5 5-5.5z" fill="#1d3554" stroke="#1d3554" stroke-width="1.2" stroke-linejoin="round"/>`,
};

export type UiIconName =
  | 'menu' | 'search' | 'bell' | 'mail' | 'thumbUp' | 'thumbDown' | 'flame' | 'party'
  | 'play' | 'star' | 'sparkle' | 'close' | 'stop' | 'check' | 'caret';

/** Inline SVG icon; decorative (aria-hidden) — give the parent button its own label. */
export function uiIcon(name: UiIconName, cls = 'w-4 h-4'): string {
  return `<svg viewBox="0 0 20 20" class="rb-icon ${cls}" aria-hidden="true" focusable="false">${ICONS[name](`rbi${++seq}`)}</svg>`;
}
