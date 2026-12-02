// Roadblocks cartoon UI icons: thick dark outline, flat bright fills, small white highlight.
// Replaces OS emoji so every platform renders the same art.

const O = 'stroke="#1b2430" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"';
const HI = 'fill="none" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round" opacity="0.75"';
// Cartoon stroke: dark wide pass under a coloured pass.
const inked = (d: string, color: string, w = 2.6) =>
  `<path d="${d}" fill="none" stroke="#1b2430" stroke-width="${w + 2}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

const THUMB =
  `<path d="M2.5 9h3.6v8.3H2.5z" fill="#2f7fd8" ${O}/>` +
  `<path d="M6.1 9l3.4-5.6c.8-1.2 2.6-.7 2.4.9L11.4 8H16c1.3 0 2.1 1.2 1.7 2.4l-1.6 5.6c-.3.8-1 1.3-1.8 1.3H6.1z" fill="#ffd23f" ${O}/>` +
  `<path d="M8.6 10.5h6" ${HI}/>`;

const PATHS = {
  menu:
    `<rect x="3" y="3.8" width="14" height="2.8" rx="1.4" fill="#ffffff" ${O}/>` +
    `<rect x="3" y="8.6" width="14" height="2.8" rx="1.4" fill="#ffffff" ${O}/>` +
    `<rect x="3" y="13.4" width="14" height="2.8" rx="1.4" fill="#ffffff" ${O}/>`,
  search:
    inked('M12.4 12.4L16.8 16.8', '#8a5a2b', 3) +
    `<circle cx="8.5" cy="8.5" r="5.2" fill="#bfe6ff" ${O}/>` +
    `<path d="M6 7.2a3 3 0 0 1 2.4-2" ${HI}/>`,
  bell:
    `<circle cx="10" cy="16" r="1.9" fill="#f59e0b" ${O}/>` +
    `<path d="M10 2.6c-3.2 0-4.6 2.4-4.6 5.4v3.4l-1.7 2.6h12.6l-1.7-2.6V8c0-3-1.4-5.4-4.6-5.4z" fill="#ffd23f" ${O}/>` +
    `<path d="M7.6 6.4c.3-1 1-1.6 1.8-1.8" ${HI}/>`,
  mail:
    `<rect x="2.4" y="4.8" width="15.2" height="10.8" rx="1.6" fill="#ffffff" ${O}/>` +
    `<path d="M2.9 5.6L10 11l7.1-5.4" fill="#cfe5ff" ${O}/>`,
  thumbUp: THUMB,
  thumbDown: `<g transform="rotate(180 10 10)">${THUMB}</g>`,
  flame:
    `<path d="M10 1.6c1 3.4 5.6 5 5.6 9.9a5.6 5.6 0 0 1-11.2 0c0-3 2-4.5 2.5-7 1.5 1.5 1.5 3 2 3.5 1-2 1.6-4 1.1-6.4z" fill="#ff7a1a" ${O}/>` +
    `<path d="M10 9.4c1 2 3 2.4 3 4.4a3 3 0 0 1-6 0c0-1.5 1.5-2.6 3-4.4z" fill="#ffd23f"/>`,
  party:
    `<path d="M2.6 17.4L6.8 6.2l7 7z" fill="#ffd23f" ${O}/>` +
    `<path d="M4.4 12.6l3 3M5.7 9.2l5.1 5.1" stroke="#e0463a" stroke-width="1.6" stroke-linecap="round"/>` +
    `<circle cx="13.6" cy="3.6" r="1.4" fill="#2f7fd8" ${O}/>` +
    `<circle cx="17" cy="8.4" r="1.2" fill="#43c859" ${O}/>` +
    `<rect x="9.6" y="2.2" width="2.2" height="2.2" rx=".5" transform="rotate(20 10.7 3.3)" fill="#e0463a" ${O}/>` +
    inked('M12.6 7.4c1.6-1.6 3.4-1.2 4.6-2.6', '#ff4fa3', 1.4),
  play: `<path d="M6 3.6L16.4 10 6 16.4z" fill="#ffffff" ${O}/>`,
  star:
    `<path d="M10 1.8l2.5 5.2 5.7.8-4.1 4 1 5.7L10 14.8l-5.1 2.7 1-5.7-4.1-4 5.7-.8z" fill="#ffd23f" ${O}/>` +
    `<path d="M8.4 6.8l.8-1.6" ${HI}/>`,
  sparkle: `<path d="M10 1.6l2 6.4 6.4 2-6.4 2-2 6.4-2-6.4-6.4-2 6.4-2z" fill="#ffe066" ${O}/>`,
  close: inked('M5.5 5.5l9 9M14.5 5.5l-9 9', '#e0463a', 2.8),
  stop: `<rect x="4.4" y="4.4" width="11.2" height="11.2" rx="2.2" fill="#e0463a" ${O}/><path d="M7 7.2h3" ${HI}/>`,
  check: inked('M4.5 10.5l3.5 3.5 7.5-8', '#43c859', 2.8),
  caret: `<path d="M5 7.5l5 5.5 5-5.5z" fill="#1d3554" stroke="#1d3554" stroke-width="1.2" stroke-linejoin="round"/>`,
} as const;

export type UiIconName = keyof typeof PATHS;

/** Inline SVG icon; decorative (aria-hidden) — give the parent button its own label. */
export function uiIcon(name: UiIconName, cls = 'w-4 h-4'): string {
  return `<svg viewBox="0 0 20 20" class="rb-icon ${cls}" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}
