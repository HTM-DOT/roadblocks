// Roadblocks Studio icon set — late-2000s "Aero" glass style: glossy gradients, soft highlights, dark outlines.
// Icons are the primary language of the Studio UI (labels are secondary), so every tool and part must be
// recognizable at 22–24 px without reading. Each icon inlines its own uniquely-prefixed gradient defs so
// icons remain self-contained even if STUDIO_ICON_DEFS is inside a hidden container or duplicated.

export const STUDIO_ICON_PREFIX = 'rb-studio-';
const OUT = 'stroke="#0d2c4f" stroke-opacity=".6" stroke-width=".8" stroke-linejoin="round"';

const grad = (id: string, a: string, b: string, c: string) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset=".5" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>`;

const STUDIO_GRAD_DEFS: Record<string, (id: string) => string> = {
  aeB: (id) => grad(id, '#a8dbff', '#3a8ee6', '#1a5bb0'),
  aeG: (id) => grad(id, '#c4f59a', '#46b43a', '#1f7a1c'),
  aeR: (id) => grad(id, '#ffa596', '#e0392b', '#9e140b'),
  aeO: (id) => grad(id, '#ffe596', '#f2a619', '#bd6406'),
  aeS: (id) => grad(id, '#ffffff', '#d3dce7', '#8d9db1'),
  aeC: (id) => grad(id, '#d2fdff', '#2fd4f0', '#0a8bb0'),
  aeK: (id) => grad(id, '#8a96a8', '#3b4656', '#1b222c'),
  aeN: (id) => grad(id, '#e7c8a0', '#a8743f', '#6b4520'),
  aeGl: (id) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
};

/** Shared gradient definitions; retained for compatibility while icons also inline their own defs. */
export const STUDIO_ICON_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
${STUDIO_GRAD_DEFS.aeB(`${STUDIO_ICON_PREFIX}aeB`)}
${STUDIO_GRAD_DEFS.aeG(`${STUDIO_ICON_PREFIX}aeG`)}
${STUDIO_GRAD_DEFS.aeR(`${STUDIO_ICON_PREFIX}aeR`)}
${STUDIO_GRAD_DEFS.aeO(`${STUDIO_ICON_PREFIX}aeO`)}
${STUDIO_GRAD_DEFS.aeS(`${STUDIO_ICON_PREFIX}aeS`)}
${STUDIO_GRAD_DEFS.aeC(`${STUDIO_ICON_PREFIX}aeC`)}
${STUDIO_GRAD_DEFS.aeK(`${STUDIO_ICON_PREFIX}aeK`)}
${STUDIO_GRAD_DEFS.aeN(`${STUDIO_ICON_PREFIX}aeN`)}
${STUDIO_GRAD_DEFS.aeGl(`${STUDIO_ICON_PREFIX}aeGl`)}
</defs></svg>`;

/** Wraps an icon body with its own inline <defs> using unique per-icon gradient IDs. */
function inlineStudioIcon(key: string, body: string): string {
  const used: string[] = [];
  const seen = new Set<string>();
  const rewritten = body.replace(/url\(#rb-studio-(ae[A-Za-z]+)\)/g, (match, g: string) => {
    if (!Object.prototype.hasOwnProperty.call(STUDIO_GRAD_DEFS, g)) return match;
    if (!seen.has(g)) {
      seen.add(g);
      used.push(g);
    }
    return `url(#${STUDIO_ICON_PREFIX}${key}-${g})`;
  });
  const defs = used.length
    ? `<defs>${used.map((g) => STUDIO_GRAD_DEFS[g](`${STUDIO_ICON_PREFIX}${key}-${g}`)).join('')}</defs>`
    : '';
  // Preserve legacy prefix marker on inherited group fill for move (overridden by explicit path fill).
  const inner = key === 'move' ? `<g fill="url(#${STUDIO_ICON_PREFIX}aeB)">${rewritten}</g>` : rewritten;
  return `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" class="rb-icon" aria-hidden="true" focusable="false">${defs}${inner}</svg>`;
}

/** Isometric block: top/left/right fills, height h, optional studs on top. */
function iso(top: string, left: string, right: string, h = 8, y0 = 4, studs = false): string {
  const a = y0, m = y0 + 4.5, bt = y0 + 9;
  let s = `<path d="M3 ${m}L12 ${bt}V${bt + h}L3 ${m + h}Z" fill="${left}" ${OUT}/>`
    + `<path d="M21 ${m}L12 ${bt}V${bt + h}L21 ${m + h}Z" fill="${right}" ${OUT}/>`
    + `<path d="M12 ${a}L21 ${m}L12 ${bt}L3 ${m}Z" fill="${top}" ${OUT}/>`
    + `<path d="M12 ${a + 0.8}L19 ${m}L12 ${m + 0.6}L5 ${m}Z" fill="url(#rb-studio-aeGl)" opacity=".55"/>`;
  if (studs) {
    for (const [x, y] of [[9, m - 1], [15, m - 1], [12, m + 1.3]]) {
      s += `<ellipse cx="${x}" cy="${y}" rx="1.8" ry="1" fill="${top}" ${OUT}/><ellipse cx="${x}" cy="${y - 0.3}" rx="1.1" ry=".5" fill="#fff" opacity=".55"/>`;
    }
  }
  return s;
}

/** Glossy round badge (used by play/delete/plus overlays). */
const orb = (cx: number, cy: number, r: number, fill: string) =>
  `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" ${OUT}/><ellipse cx="${cx}" cy="${cy - r * 0.45}" rx="${r * 0.7}" ry="${r * 0.42}" fill="url(#rb-studio-aeGl)"/>`;

const RAW_STUDIO_ICONS: Record<string, string> = {
  // ---- tools ----
  select: `<path d="M6 2.5V19l4.2-4 3 6.3 2.7-1.2-3-6.2H19Z" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M7 4.5v9l2.5-2.4" fill="none" stroke="#fff" stroke-width="1" opacity=".8"/>`,
  move: `<path d="M12 1.5l4 4.5h-2.6v4.6H18V8l4.5 4-4.5 4v-2.6h-4.6V18H16l-4 4.5L8 18h2.6v-4.6H6V16l-4.5-4L6 8v2.6h4.6V6H8Z" fill="url(#rb-studio-aeB)" ${OUT}/><path d="M12 3l2.2 2.5h-4.4Z M3 12l2.5-2.2v4.4Z" fill="#fff" opacity=".5"/>`,
  resize: `<rect x="3" y="9" width="12" height="12" rx="1.2" fill="url(#rb-studio-aeS)" ${OUT}/><rect x="3" y="9" width="12" height="12" rx="1.2" fill="none" stroke="#1a5bb0" stroke-dasharray="2 1.5" stroke-width=".9"/><path d="M13 3h8v8l-2.8-2.8-6 6-2.4-2.4 6-6Z" fill="url(#rb-studio-aeG)" ${OUT}/>`,
  place: iso('url(#rb-studio-aeR)', '#b3241a', '#86160e', 7, 5, true) + orb(18.5, 18.5, 4.3, 'url(#rb-studio-aeG)') + `<path d="M18.5 16.2v4.6M16.2 18.5h4.6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>`,
  paint: `<path d="M4 10l8-5.5 6.5 8.5-8 5.5Z" fill="url(#rb-studio-aeB)" ${OUT}/><path d="M4 10l8-5.5 1 1.3L5 11.3Z" fill="url(#rb-studio-aeGl)"/><path d="M8 7.3l-2.3-3.5" stroke="#3b4656" stroke-width="1.4" stroke-linecap="round"/><path d="M19.5 14s3 3.6 3 5.2a3 3 0 0 1-6 0c0-1.6 3-5.2 3-5.2Z" fill="url(#rb-studio-aeR)" ${OUT}/><ellipse cx="18.6" cy="18" rx=".8" ry="1.2" fill="#fff" opacity=".7"/>`,
  boxfill: [0, 1, 2].map((r) => [0, 1, 2].map((c) => `<rect x="${3 + c * 6.3}" y="${3 + r * 6.3}" width="5.4" height="5.4" rx="1" fill="url(#rb-studio-aeO)" ${OUT}/><rect x="${3.6 + c * 6.3}" y="${3.5 + r * 6.3}" width="4.2" height="2" rx=".8" fill="url(#rb-studio-aeGl)"/>`).join('')).join(''),
  delete: orb(12, 12, 9.5, 'url(#rb-studio-aeR)') + `<path d="M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>`,
  rotate: `<path d="M18.8 8.2A8 8 0 1 0 20 13" fill="none" stroke="#bd6406" stroke-width="4.2" stroke-linecap="round"/><path d="M18.8 8.2A8 8 0 1 0 20 13" fill="none" stroke="url(#rb-studio-aeO)" stroke-width="2.6" stroke-linecap="round"/><path d="M22.5 3.5l-.6 7.6-7-2.8Z" fill="url(#rb-studio-aeO)" ${OUT}/>`,
  rotate3d: `<ellipse cx="12" cy="12" rx="9.2" ry="4" fill="none" stroke="#1f7a1c" stroke-width="2.6"/><ellipse cx="12" cy="12" rx="9.2" ry="4" fill="none" stroke="url(#rb-studio-aeG)" stroke-width="1.5"/><ellipse cx="12" cy="12" rx="4" ry="9.2" fill="none" stroke="#1a5bb0" stroke-width="2.6"/><ellipse cx="12" cy="12" rx="4" ry="9.2" fill="none" stroke="url(#rb-studio-aeB)" stroke-width="1.5"/><circle cx="12" cy="12" r="8.2" fill="none" stroke="#9e140b" stroke-opacity=".85" stroke-width="1.3" stroke-dasharray="3.2 2.4"/>` + orb(12, 12, 2.8, 'url(#rb-studio-aeO)'),
  clone: `<rect x="2.5" y="2.5" width="12.5" height="12.5" rx="2" fill="url(#rb-studio-aeS)" ${OUT}/><rect x="9" y="9" width="12.5" height="12.5" rx="2" fill="url(#rb-studio-aeB)" ${OUT}/><rect x="10" y="9.8" width="10.5" height="4.5" rx="1.6" fill="url(#rb-studio-aeGl)"/>`,
  undo: `<path d="M9 5L2.5 10.5 9 16v-3.3c5 0 8.5 1.3 11 6.3-.6-6.6-4.3-10.6-11-11Z" fill="url(#rb-studio-aeO)" ${OUT}/><path d="M4.5 10.5L9 6.8v1.6" fill="none" stroke="#fff" stroke-width=".9" opacity=".7"/>`,
  redo: `<g transform="matrix(-1 0 0 1 24 0)"><path d="M9 5L2.5 10.5 9 16v-3.3c5 0 8.5 1.3 11 6.3-.6-6.6-4.3-10.6-11-11Z" fill="url(#rb-studio-aeO)" ${OUT}/><path d="M4.5 10.5L9 6.8v1.6" fill="none" stroke="#fff" stroke-width=".9" opacity=".7"/></g>`,
  focus: `<circle cx="12" cy="12" r="8" fill="none" stroke="url(#rb-studio-aeB)" stroke-width="2.6"/><circle cx="12" cy="12" r="8" fill="none" stroke="#0d2c4f" stroke-opacity=".5" stroke-width=".6"/><path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5" stroke="#1a5bb0" stroke-width="1.8" stroke-linecap="round"/>` + orb(12, 12, 2.6, 'url(#rb-studio-aeR)'),
  snap: `<path d="M5 3h4.5v9a2.5 2.5 0 0 0 5 0V3H19v9a7 7 0 0 1-14 0Z" fill="url(#rb-studio-aeR)" ${OUT}/><path d="M5 3h4.5v3.2H5ZM14.5 3H19v3.2h-4.5Z" fill="url(#rb-studio-aeS)" ${OUT}/>`,
  template: iso('url(#rb-studio-aeG)', '#2f8a26', '#1f6a1a', 3, 7, true) + `<path d="M12 8.5l3 1.5-3 1.5-3-1.5Z" fill="url(#rb-studio-aeB)" opacity=".9"/>`,
  file: `<path d="M4.5 2.5h9.5l5.5 5.5v13.5h-15Z" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M14 2.5v5.5h5.5Z" fill="url(#rb-studio-aeB)" ${OUT}/><rect x="5.5" y="3.5" width="7.5" height="3.2" rx=".7" fill="url(#rb-studio-aeGl)"/><path d="M7.5 11.5h9M7.5 14.8h9M7.5 18h6" stroke="#3b4656" stroke-width="1.3" stroke-linecap="round"/>`,
  thumb: `<rect x="2" y="7" width="20" height="13" rx="2.5" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M8 7l1.8-3h4.4L16 7Z" fill="url(#rb-studio-aeK)" ${OUT}/><circle cx="12" cy="13.5" r="4.6" fill="url(#rb-studio-aeK)" ${OUT}/><circle cx="12" cy="13.5" r="3" fill="url(#rb-studio-aeB)"/><ellipse cx="11" cy="12.3" rx="1.3" ry=".8" fill="#fff" opacity=".8"/><circle cx="18.5" cy="10" r="1" fill="#e0392b"/>`,
  play: orb(12, 12, 10, 'url(#rb-studio-aeG)') + `<path d="M9.5 6.8v10.4l8-5.2Z" fill="#fff" ${OUT}/>`,
  publish: orb(11, 12, 9, 'url(#rb-studio-aeB)') + `<path d="M2.5 12h17M11 3c-3.4 3-3.4 15 0 18M11 3c3.4 3 3.4 15 0 18M4 7.5h14M4 16.5h14" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width=".9"/>` + orb(18.5, 17.5, 4.5, 'url(#rb-studio-aeG)') + `<path d="M18.5 20v-5M16.4 17.1l2.1-2.1 2.1 2.1" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  save: `<path d="M3 3h15l3 3v15H3Z" fill="url(#rb-studio-aeB)" ${OUT}/><rect x="6.5" y="3" width="10" height="6.5" rx=".8" fill="url(#rb-studio-aeS)" ${OUT}/><rect x="13.3" y="4.2" width="2" height="4" fill="#3b4656"/><rect x="6" y="12.5" width="12" height="8.5" rx="1" fill="#fff" ${OUT}/><path d="M8 15h8M8 17.5h8" stroke="#8d9db1" stroke-width=".9"/>`,
  keys: `<rect x="1.5" y="6" width="21" height="12" rx="2.5" fill="url(#rb-studio-aeS)" ${OUT}/>${[0, 1, 2, 3, 4].map((i) => `<rect x="${3.5 + i * 3.6}" y="8.2" width="2.6" height="2.6" rx=".6" fill="#fff" ${OUT}/>`).join('')}<rect x="6" y="13" width="12" height="2.8" rx=".7" fill="#fff" ${OUT}/>`,
  mirror: `<path d="M12 2.5v19" stroke="#0d2c4f" stroke-width="1.6" stroke-dasharray="2.5 1.8"/><path d="M9.5 6L3 12l6.5 6Z" fill="url(#rb-studio-aeB)" ${OUT}/><path d="M14.5 6L21 12l-6.5 6Z" fill="url(#rb-studio-aeO)" ${OUT}/>`,
  drop: `<path d="M12 2.5v10.5M8.2 9.5L12 13.5l3.8-4" fill="none" stroke="url(#rb-studio-aeB)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 16h18v4.5H3Z" fill="url(#rb-studio-aeG)" ${OUT}/><path d="M4 16.6h16v1.6H4Z" fill="url(#rb-studio-aeGl)"/>`,
  copy: `<rect x="3" y="3" width="11" height="13" rx="1.6" fill="url(#rb-studio-aeS)" ${OUT}/><rect x="10" y="8" width="11" height="13" rx="1.6" fill="url(#rb-studio-aeB)" ${OUT}/><rect x="11" y="9" width="9" height="4" rx="1" fill="url(#rb-studio-aeGl)"/>`,
  paste: `<rect x="5" y="5" width="14" height="16.5" rx="2" fill="url(#rb-studio-aeO)" ${OUT}/><rect x="8.5" y="2.5" width="7" height="4" rx="1" fill="url(#rb-studio-aeS)" ${OUT}/><rect x="7.5" y="8.5" width="9" height="10.5" rx="1" fill="#fff" ${OUT}/>`,
  command: `<rect x="2" y="4" width="20" height="16" rx="2.6" fill="url(#rb-studio-aeK)" ${OUT}/><path d="M6.5 8.5L11 12l-4.5 3.5M12.5 15.5h5" fill="none" stroke="#9fd4ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  camera: `<path d="M2.5 7h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" fill="url(#rb-studio-aeB)" ${OUT}/><path d="M16.5 10l5-3v10l-5-3Z" fill="url(#rb-studio-aeS)" ${OUT}/><circle cx="8" cy="12" r="2.2" fill="#fff" opacity=".8"/>`,

  // ---- parts ----
  brick: iso('url(#rb-studio-aeR)', '#b3241a', '#86160e', 7, 4, true),
  wedge: `<path d="M12 4L21 8.5 12 21 3 16.5Z" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M21 8.5V16.5L12 21Z" fill="#6f7e92" ${OUT}/><path d="M12 5.2L19.5 9 12 13.2 5 10.5Z" fill="url(#rb-studio-aeGl)" opacity=".5"/>`,
  corner_wedge: `<path d="M12 3.5L21 15.5L12 20.5L3 15.5Z" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M12 3.5V20.5L21 15.5Z" fill="#7d8b9d" ${OUT}/><path d="M12 4.5L18.5 14.5L12 18Z" fill="url(#rb-studio-aeGl)" opacity=".55"/>`,
  cylinder: `<path d="M5 7v10c0 2 3.1 3.5 7 3.5s7-1.5 7-3.5V7Z" fill="url(#rb-studio-aeB)" ${OUT}/><ellipse cx="12" cy="7" rx="7" ry="3.2" fill="url(#rb-studio-aeC)" ${OUT}/><ellipse cx="10.5" cy="6.4" rx="4" ry="1.4" fill="url(#rb-studio-aeGl)"/>`,
  sphere: orb(12, 12, 9, 'url(#rb-studio-aeO)') + `<path d="M5.5 12c2.5-1.8 10.5-1.8 13 0" fill="none" stroke="#fff" stroke-opacity=".4" stroke-width="1"/>`,
  smooth: iso('url(#rb-studio-aeS)', '#a3b0c0', '#7d8b9d', 7, 4),
  neon: `<path d="M12 2.5L22.5 8.2V17L12 22.5 1.5 17V8.2Z" fill="#2fd4f0" opacity=".28"/>` + iso('url(#rb-studio-aeC)', '#18a8cc', '#0a7c9c', 7, 4),
  spawn: iso('url(#rb-studio-aeB)', '#1f63b8', '#164c8f', 3, 7) + `<ellipse cx="12" cy="11.5" rx="5.2" ry="2.6" fill="none" stroke="#fff" stroke-width="1.4"/><path d="M12 9.3l1 1.9h2l-1.6 1.2.6 1.9-2-1.2-2 1.2.6-1.9-1.6-1.2h2Z" fill="#fff"/>`,
  kill: `<rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="url(#rb-studio-aeR)" ${OUT}/><rect x="3.5" y="3.3" width="17" height="7.5" rx="3" fill="url(#rb-studio-aeGl)" opacity=".8"/><path d="M13.5 4L7.5 13.2h4.2L10 20l7-9.6h-4.3Z" fill="#ffd93b" ${OUT}/>`,
  bounce: iso('url(#rb-studio-aeG)', '#2f8a26', '#1f6a1a', 3, 11) + `<path d="M12 1.5l5 5.2h-3.1v5.4h-3.8V6.7H7Z" fill="url(#rb-studio-aeG)" ${OUT}/><path d="M12 3l2.6 2.7h-5.2Z" fill="#fff" opacity=".6"/>`,
  vanish: iso('url(#rb-studio-aeC)', '#18a8cc', '#0a7c9c', 5, 6) + `<path d="M5 10.5l14 0M5 14l14 0" stroke="#fff" stroke-dasharray="2 2" stroke-width="1.3" opacity=".8"/>`,
  truss: `<path d="M6 2v20M18 2v20" stroke="url(#rb-studio-aeS)" stroke-width="3.2" stroke-linecap="round"/><path d="M6 2v20M18 2v20" stroke="#0d2c4f" stroke-opacity=".45" stroke-width=".7"/><path d="M6 5.5h12M6 12h12M6 18.5h12M6 5.5L18 12M6 12l12 6.5" stroke="#8d9db1" stroke-width="1.6"/>`,
  destructible: iso('url(#rb-studio-aeN)', '#8a5a2b', '#64401c', 7, 4, false) + `<path d="M12 4.5l-1.5 3.5 2.2 2-1.8 3 1.3 2.6-1 4" fill="none" stroke="#2b1a0b" stroke-width="1.3" stroke-linejoin="round"/><path d="M15 9.5l2 1.5 1.3 3.2" fill="none" stroke="#2b1a0b" stroke-width="1"/>`,
  moving: iso('url(#rb-studio-aeB)', '#1f63b8', '#164c8f', 3, 12) + `<path d="M12 1l3.6 3.8h-2.2v4.4h2.2L12 13 8.4 9.2h2.2V4.8H8.4Z" fill="url(#rb-studio-aeO)" ${OUT}/>`,
  water: `<rect x="2.5" y="4" width="19" height="16" rx="2.5" fill="url(#rb-studio-aeC)" fill-opacity=".82" ${OUT}/><path d="M3.5 10c2.5-2 4.5 2 7 0s4.5 2 7 0 2.5 1.2 3 1.2" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><path d="M3.5 14.5c2.5-1.8 4.5 1.8 7 0s4.5 1.8 7 0" fill="none" stroke="#fff" stroke-opacity=".65" stroke-width="1.3" stroke-linecap="round"/>`,
  seat: `<rect x="5" y="4" width="14" height="7" rx="1.6" fill="url(#rb-studio-aeK)" ${OUT}/><rect x="4" y="11" width="16" height="8" rx="1.6" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M6 12h12v2H6Z" fill="url(#rb-studio-aeGl)"/>`,
  button: iso('url(#rb-studio-aeK)', '#2c3543', '#1b222c', 4, 10) + orb(12, 11.5, 4.4, 'url(#rb-studio-aeG)'),
  clicker: iso('url(#rb-studio-aeC)', '#18a8cc', '#0a7c9c', 4, 9) + `<path d="M13 7.5V16l2.4-2.1 1.6 3.5 1.5-.7-1.6-3.4H20Z" fill="#fff" ${OUT}/>`,
  checkpoint: `<rect x="4.7" y="2.5" width="2.6" height="19" rx="1.3" fill="url(#rb-studio-aeS)" stroke="#0d2c4f" stroke-opacity=".5" stroke-width=".6"/><path d="M7.3 3.5c4-1.8 6.5 1.6 12.7-.2v8.8c-6.2 1.8-8.7-1.6-12.7.2Z" fill="url(#rb-studio-aeG)" ${OUT}/><path d="M7.8 4.3c3.6-1.3 6 1.2 11.6-.1v2.8c-5.6 1.3-8-1.2-11.6.1Z" fill="url(#rb-studio-aeGl)" opacity=".7"/><ellipse cx="6" cy="21.5" rx="4" ry="1.2" fill="#3b4656" opacity=".5"/>`,
  npc: `<rect x="9" y="2" width="6" height="5.5" rx="1.2" fill="url(#rb-studio-aeO)" ${OUT}/><rect x="7.5" y="8" width="9" height="7" rx="1" fill="url(#rb-studio-aeB)" ${OUT}/><rect x="4.5" y="8" width="2.6" height="6.5" rx=".8" fill="url(#rb-studio-aeO)" ${OUT}/><rect x="16.9" y="8" width="2.6" height="6.5" rx=".8" fill="url(#rb-studio-aeO)" ${OUT}/><rect x="7.8" y="15.4" width="4" height="6.6" rx=".8" fill="url(#rb-studio-aeG)" ${OUT}/><rect x="12.2" y="15.4" width="4" height="6.6" rx=".8" fill="url(#rb-studio-aeG)" ${OUT}/>`,
  finish: `<path d="M7 3h10v5a5 5 0 0 1-10 0Z" fill="url(#rb-studio-aeO)" ${OUT}/><path d="M7 4.5H3.5c0 3.3 1.6 5 4 5.3M17 4.5h3.5c0 3.3-1.6 5-4 5.3" fill="none" stroke="#bd6406" stroke-width="1.6"/><path d="M10.5 12.5h3v4h-3Z" fill="url(#rb-studio-aeO)" ${OUT}/><path d="M7 17h10v4.5H7Z" fill="url(#rb-studio-aeK)" ${OUT}/><path d="M8 3.8h8v2.8c-2.6 1-5.4 1-8 0Z" fill="url(#rb-studio-aeGl)" opacity=".8"/>`,
  prefab_tree: `<rect x="10" y="13" width="4" height="9" fill="url(#rb-studio-aeN)" ${OUT}/>` + iso('url(#rb-studio-aeG)', '#2f8a26', '#1f6a1a', 5, 1),
  prefab_tower: `<path d="M5 6h3v2h2.5V6h3v2H16V6h3v16H5Z" fill="url(#rb-studio-aeS)" ${OUT}/><path d="M10 22v-5a2 2 0 0 1 4 0v5Z" fill="url(#rb-studio-aeK)"/><rect x="11" y="10.5" width="2" height="3" rx=".6" fill="url(#rb-studio-aeB)"/><path d="M5.6 6.6h2v1.6" stroke="#fff" opacity=".7" fill="none"/>`,
};

export const STUDIO_ICONS: Record<string, string> = Object.fromEntries(
  Object.entries(RAW_STUDIO_ICONS).map(([key, body]) => [key, inlineStudioIcon(key, body)]),
);
