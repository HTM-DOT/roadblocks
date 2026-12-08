// Creator-facing game icons (faces, hands, elements, weapons, loot) in the same glossy style as
// uiIcons.ts. Every icon is a 20x20 inline SVG built from the shared helpers; no image files.
import { GOLD, GOLD_LINE, ICONS, SKIN, Stops, escAttr, gloss, line, linear, nextIconPrefix, radial } from './uiIcons';

const EYES = `<circle cx="7.2" cy="8.4" r="1.1" fill="#3a2200"/><circle cx="12.8" cy="8.4" r="1.1" fill="#3a2200"/>`;
const MOUTH = (d: string) => `<path d="${d}" fill="none" stroke="#6b3a00" stroke-width="1.2" stroke-linecap="round"/>`;
const WOOD: Stops = [[0, '#c98b4a'], [1, '#5a3214']];
const STEEL: Stops = [[0, '#ffffff'], [0.5, '#d4dde8'], [1, '#8d9aab']];
const GREEN: Stops = [[0, '#b9f08a'], [0.5, '#4fb24a'], [1, '#1d5a24']];
const BLUE: Stops = [[0, '#e6f7ff'], [0.5, '#58b8f0'], [1, '#1a5fa8']];
const RED: Stops = [[0, '#ffd0c8'], [0.5, '#e8302a'], [1, '#7a0c08']];
const MEAT: Stops = [[0, '#ffd6c2'], [0.5, '#e0604a'], [1, '#8a1e14']];
const ORANGE: Stops = [[0, '#ffe2b0'], [0.5, '#f08a2a'], [1, '#8a4410']];
const BROWN: Stops = [[0, '#ffe6c2'], [0.5, '#c98b4a'], [1, '#5a3214']];
const CREAM: Stops = [[0, '#ffffff'], [1, '#e8d6a8']];
const PEARL: Stops = [[0, '#ffffff'], [1, '#b8c8da']];
const STONE: Stops = [[0, '#e8edf2'], [0.5, '#8d99a6'], [1, '#3a4250']];
const SUN: Stops = [[0, '#fff7b0'], [0.5, '#ffc21a'], [1, '#ff7a1a']];
const MOON: Stops = [[0, '#ffffff'], [0.5, '#fff3b0'], [1, '#e0b640']];
const VIOLET: Stops = [[0, '#e6d4ff'], [0.5, '#9a5fd8'], [1, '#3a1466']];
const PINK: Stops = [[0, '#ffe0ec'], [1, '#d43c7a']];
const PETAL: Stops = [[0, '#ffe0f0'], [1, '#e0307a']];

// Face disc with gloss first, features on top. Each face gets its own gradient prefix.
const face = (p: string, base: Stops, features: string) =>
  `<defs>${radial(p + 'f', base, 0.4, 0.32, 0.85)}</defs>` +
  `<circle cx="10" cy="10" r="8" fill="url(#${p}f)" ${line(GOLD_LINE)}/>` +
  gloss(p + 'g', 'M5.2 8.2a4.8 4 0 0 1 9.6 0q-4.8-1.6-9.6 0z') +
  features;

// Two-pass stroke: dark wide line under a light narrow one, reads as a shaded rod.
const rod = (d: string, w: number, dark = '#3d1f08', light = '#c98b4a') =>
  `<path d="${d}" fill="none" stroke="${dark}" stroke-width="${w + 1.2}" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<path d="${d}" fill="none" stroke="${light}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

// Solid shape with the shared radial fill and outline.
const solid = (id: string, s: Stops, d: string, outline: string, w = 1) =>
  `<defs>${radial(id, s)}</defs><path d="${d}" fill="url(#${id})" ${line(outline, w)}/>`;

const potion = (liquid: Stops, outline: string) => (p: string) =>
  `<rect x="7.6" y="1.2" width="4.8" height="2" rx=".8" fill="#c98b4a" ${line('#5a3214', 0.8)}/>` +
  `<rect x="8.2" y="3.2" width="3.6" height="3" rx=".8" fill="#e6f0f8" ${line('#7f93a6', 0.8)}/>` +
  solid(p + 'l', liquid, 'M8.2 6.2V7.4C5.2 8.8 4 10.6 4 13c0 3 2.6 4.6 6 4.6s6-1.6 6-4.6c0-2.4-1.2-4.2-4.2-5.6V6.2z', outline) +
  gloss(p + 'g', 'M6 10.4c.2-1.2 1-2.2 2-2.8v4c-1.2.4-2-.2-2-1.2z');

// Arrow pointing up; the other directions rotate this shape.
const arrowShape = (p: string) =>
  solid(p + 'a', BLUE, 'M10 2.8l6 6.6h-3.6v7.8H7.6V9.4H4z', '#0e3d70') +
  gloss(p + 'g', 'M10 3.8L5.8 8.6h1.6L10 5.4z');

// Padlock body with a caller-supplied shackle path (closed for lock, raised for unlock).
const padlock = (shackle: string) => (p: string) =>
  rod(shackle, 1.4, '#3a4250', '#c9d2dc') +
  solid(p + 'b', GOLD, 'M4.6 9.2h10.8a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4H4.6a1.4 1.4 0 0 1-1.4-1.4v-4.8a1.4 1.4 0 0 1 1.4-1.4z', GOLD_LINE) +
  `<circle cx="10" cy="12.2" r="1.1" fill="#3a2200"/><rect x="9.5" y="12.6" width="1" height="2.2" rx=".4" fill="#3a2200"/>` +
  gloss(p + 'g', 'M4.8 9.6h10.4v1.1H4.8z');

export const GAME_ICON_DEFS = {
  ...ICONS,

  // ---- Faces ----
  happy: (p: string) => face(p, SKIN, EYES + MOUTH('M6.6 11.6q3.4 3.2 6.8 0')),
  grin: (p: string) =>
    face(p, SKIN, EYES + `<path d="M6 11h8q-.4 3.6-4 3.6T6 11z" fill="#6b3a00" ${line('#6b3a00', 0.8)}/>`),
  wink: (p: string) =>
    face(p, SKIN, MOUTH('M5.9 8.6q1.3-1.2 2.6 0') + `<circle cx="12.8" cy="8.4" r="1.1" fill="#3a2200"/>` + MOUTH('M6.6 11.6q3.4 3.2 6.8 0')),
  sad: (p: string) => face(p, SKIN, EYES + MOUTH('M6.6 13.2q3.4-3 6.8 0')),
  cry: (p: string) =>
    face(p, SKIN, EYES + MOUTH('M6.6 13.2q3.4-3 6.8 0') +
      `<path d="M6.3 9.6c-.6 1-.6 1.6 0 1.9.6-.3.6-.9 0-1.9z" fill="#7fc0ff" ${line('#1f63c4', 0.6)}/>`),
  angry: (p: string) =>
    face(p, SKIN, EYES + MOUTH('M6.6 13.2q3.4-3 6.8 0') +
      `<path d="M5.2 6.6l3.6 1.2M14.8 6.6l-3.6 1.2" fill="none" stroke="#6b1a00" stroke-width="1.2" stroke-linecap="round"/>`),
  cool: (p: string) =>
    face(p, SKIN, `<rect x="4.2" y="7.2" width="5.2" height="3.2" rx="1" fill="#1a1a1a"/>` +
      `<rect x="10.6" y="7.2" width="5.2" height="3.2" rx="1" fill="#1a1a1a"/>` +
      `<path d="M9.4 8.2h1.2" stroke="#1a1a1a" stroke-width="1"/>` + MOUTH('M6.6 11.6q3.4 3.2 6.8 0')),
  surprised: (p: string) =>
    face(p, SKIN, EYES + `<ellipse cx="10" cy="12.6" rx="1.6" ry="2" fill="#6b3a00"/>`),
  sleepy: (p: string) =>
    face(p, SKIN, MOUTH('M5.8 8.6q1.4 1.2 2.8 0M11.4 8.6q1.4 1.2 2.8 0') + MOUTH('M8.6 12.6h2.8')),
  sick: (p: string) =>
    face(p, GREEN, MOUTH('M5.8 8.6l2.6 1M11.6 9.6l2.6-1') +
      MOUTH('M6.4 12.8q.9-.9 1.8 0t1.8 0 1.8 0 1.8 0')),
  devil: (p: string) =>
    face(p, [[0, '#ffb3a8'], [1, '#c62a1c']], `<path d="M4.6 4.6l1.6 2.4 1-2.8zM15.4 4.6l-1.6 2.4-1-2.8z" fill="#3a0a04" ${line('#3a0a04', 0.6)}/>` +
      `<path d="M5.2 7.2l3 1M14.8 7.2l-3 1" fill="none" stroke="#3a0a04" stroke-width="1.2" stroke-linecap="round"/>` +
      `<path d="M6 11h8q-.4 3.6-4 3.6T6 11z" fill="#3a0a04"/>` +
      `<path d="M8.6 12.2l.5 1.2.5-1.2" fill="none" stroke="#fff" stroke-width=".8" stroke-linecap="round"/>`),
  angel: (p: string) =>
    face(p, SKIN, `<ellipse cx="10" cy="3.2" rx="4" ry="1.3" fill="none" stroke="#e8a800" stroke-width="1.2"/>` +
      `<path d="M5.8 8.6q1.4-1.2 2.8 0M11.4 8.6q1.4-1.2 2.8 0" fill="none" stroke="#3a2200" stroke-width="1" stroke-linecap="round"/>` +
      MOUTH('M7.2 11.8q2.8 2.4 5.6 0')),

  // ---- Hands ----
  wave: (p: string) =>
    `<defs>${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
    [[5.6, 3.6, 6], [7.6, 2.4, 7], [9.6, 2.8, 6.6]].map(([x, y, h]) =>
      `<rect x="${x}" y="${y}" width="1.9" height="${h}" rx=".95" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>`).join('') +
    `<rect x="3.4" y="8.6" width="2.6" height="4.4" rx="1.3" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="5.4" y="7.6" width="7" height="8" rx="2.6" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    gloss(p + 'g', 'M6.4 8.6h5.6v1.4H6.4z') +
    `<path d="M15 5.6a2.6 2.6 0 0 1 0 3.8M17.4 3.6a5 5 0 0 1 0 8.2" fill="none" stroke="#ffb400" stroke-width="1.2" stroke-linecap="round"/>`,
  clap: (p: string) =>
    `<defs>${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
    `<g transform="rotate(-32 10 10)"><rect x="2.6" y="7.4" width="7.6" height="5.4" rx="2.6" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>${gloss(p + 'g', 'M4 8.6h5.6v1.2H4z')}</g>` +
    `<g transform="rotate(32 10 10)"><rect x="9.8" y="7.4" width="7.6" height="5.4" rx="2.6" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>${gloss(p + 'k', 'M10.4 8.6H16v1.2h-5.6z')}</g>` +
    `<path d="M10 2.8v2.2M5 4.4l1.4 1.4M15 4.4l-1.4 1.4" stroke="#ffb400" stroke-width="1.2" stroke-linecap="round"/>`,
  fist: (p: string) =>
    `<defs>${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
    `<rect x="4.4" y="5.2" width="11.2" height="9.6" rx="3" fill="url(#${p}h)" ${line('#8a4d00')}/>` +
    `<path d="M7.2 5.6v3.2M10 5.6v3.2M12.8 5.6v3.2" stroke="#8a4d00" stroke-width=".7" stroke-linecap="round"/>` +
    `<rect x="2.2" y="7.2" width="3.6" height="4.4" rx="1.6" fill="url(#${p}h)" ${line('#8a4d00')}/>` +
    gloss(p + 'g', 'M6 6.2h8v2.2H6z'),
  peace: (p: string) =>
    `<defs>${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
    `<rect x="6.2" y="2.8" width="2.4" height="7.6" rx="1.2" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="10.2" y="2.8" width="2.4" height="7.6" rx="1.2" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="5" y="9.6" width="10" height="6.8" rx="2.6" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="2.8" y="10.8" width="2.6" height="4.6" rx="1.3" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    gloss(p + 'g', 'M6 10.4h8v2H6z'),
  point: (p: string) =>
    `<defs>${radial(p + 'h', SKIN, 0.4, 0.3, 0.85)}</defs>` +
    `<rect x="4.2" y="7.4" width="6.4" height="7.4" rx="2.6" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="8.6" y="7.6" width="8.4" height="2.6" rx="1.3" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="6.2" y="4.6" width="5" height="2.6" rx="1.3" fill="url(#${p}h)" ${line('#8a4d00', 0.9)}/>` +
    gloss(p + 'g', 'M5.4 8.2h5.2v1.4H5.4z'),

  // ---- Elements ----
  ice: (p: string) =>
    `<defs>${radial(p + 'i', [[0, '#ffffff'], [0.5, '#bfe6ff'], [1, '#3c86d0']])}</defs>` +
    `<path d="M10 1.8l5.4 3.1v6.2L10 14.2 4.6 11.1V4.9z" fill="url(#${p}i)" ${line('#1d4f8a')}/>` +
    `<path d="M10 1.8v12.4M4.6 4.9l10.8 6.2M15.4 4.9L4.6 11.1" stroke="#fff" stroke-width=".6" stroke-opacity=".7"/>` +
    gloss(p + 'g', 'M6 6.2L10 3.9l4 2.3-4 2.2z'),
  lightning: (p: string) =>
    solid(p + 'b', GOLD, 'M11.4 1.6L4.4 11h4.6l-1.2 7.4 7.4-9.6h-4.6z', GOLD_LINE) +
    gloss(p + 'g', 'M10.2 4.6L6.6 9.4h2.4z'),
  water: (p: string) =>
    solid(p + 'w', BLUE, 'M10 2.2c2.6 3.6 5.4 6.6 5.4 9.8a5.4 5.4 0 0 1-10.8 0c0-3.2 2.8-6.2 5.4-9.8z', '#0e3d70') +
    gloss(p + 'g', 'M6.8 11.4c0-2 1.4-3.6 3-4.8-.4 1.6.2 2.6 1.2 3.4-1.4.6-2.4.6-4.2 1.4z'),
  wind: (p: string) =>
    rod('M2.4 7.4h9.6c1.3 0 2.2-.9 2.2-2.1s-.9-2.1-2.2-2.1', 1.6, '#2a6a9a', '#dff4ff') +
    rod('M2.4 12.6h12.4c1.3 0 2.2.9 2.2 2.1s-.9 2.1-2.2 2.1-2.1-.9-2.1-2', 1.6, '#2a6a9a', '#dff4ff') +
    rod('M2.4 10h5', 1.2, '#2a6a9a', '#dff4ff') +
    gloss(p + 'g', 'M3 6.6h9.4v.8H3zM3 11.8h12.2v.8H3z'),
  earth: (p: string) =>
    `<defs>${radial(p + 'e', BLUE, 0.4, 0.35, 0.8)}</defs>` +
    `<circle cx="10" cy="10" r="8" fill="url(#${p}e)" ${line('#0e3d70')}/>` +
    `<path d="M5.4 7.2c1.6-1.2 3.2-.4 3.4 1.2s-1.4 2.2-.6 3.6-.4 3-2 2.4C4.8 13.6 3.6 9.6 5.4 7.2zM12.4 4.6c1.6.2 2.8 1.8 2.6 3.2s-1.4 1.6-.8 3 1.4 2.4.2 3.2c-2.4-.4-3.8-3-2.8-5.2s-1-3.4.8-4.2z" fill="#4fb24a"/>` +
    gloss(p + 'g', 'M5.4 6.4a5.4 4.4 0 0 1 9.2 0z'),
  light: (p: string) =>
    `<defs>${radial(p + 'l', [[0, '#ffffff'], [0.4, '#fff59a'], [1, '#ffb300']], 0.5, 0.5, 0.6)}</defs>` +
    `<path d="M10 1.6v2.4M10 16v2.4M1.6 10h2.4M16 10h2.4M4 4l1.7 1.7M14.3 14.3L16 16M16 4l-1.7 1.7M5.7 14.3L4 16" stroke="#ffb400" stroke-width="1.4" stroke-linecap="round"/>` +
    `<circle cx="10" cy="10" r="4.4" fill="url(#${p}l)" ${line('#b87400', 0.9)}/>` +
    gloss(p + 'g', 'M6.6 9.2a3.6 3.6 0 0 1 3.2-3.4 3 3 0 0 0-3.2 3.4z'),
  dark: (p: string) =>
    solid(p + 'd', [[0, '#8a6fd0'], [0.5, '#3a2370'], [1, '#120a30']], 'M12.6 2.4a7.6 7.6 0 1 0 5 12.4 6.2 6.2 0 0 1-5-12.4z', '#0a0520') +
    gloss(p + 'g', 'M6.2 6.6a5.4 5.4 0 0 1 3.4-3.6 4.8 4.8 0 0 0-3.4 3.6z'),
  poison: (p: string) =>
    `<defs>${radial(p + 'p', [[0, '#eaffd0'], [0.5, '#6fd24a'], [1, '#2a6d12']])}</defs>` +
    `<circle cx="7" cy="12.4" r="4.4" fill="url(#${p}p)" ${line('#1c4a0c', 0.9)}/>` +
    `<circle cx="11.8" cy="7" r="3.2" fill="url(#${p}p)" ${line('#1c4a0c', 0.9)}/>` +
    `<circle cx="14.4" cy="13" r="2.6" fill="url(#${p}p)" ${line('#1c4a0c', 0.9)}/>` +
    gloss(p + 'g', 'M4.4 11a3.2 3.2 0 0 1 2.2-3.8 3.4 3.4 0 0 0-2.2 3.8z'),
  magma: (p: string) =>
    `<defs>${radial(p + 'r', [[0, '#6a5a52'], [1, '#1e1412']], 0.4, 0.3, 0.9)}</defs>` +
    `<path d="M3.4 13.4l2.2-6.4 4-2.8 5.4.4 2.8 3.8-1.6 4.8-5.2 1.8z" fill="url(#${p}r)" ${line('#0a0504', 0.9)}/>` +
    `<path d="M7 9l2 2.4-1.2 2.6M12 8.6l-1 2.6 2.2 1.6" fill="none" stroke="#ff7a1a" stroke-width="1.2" stroke-linecap="round"/>` +
    `<path d="M7.4 9.2l1.4 1.6" fill="none" stroke="#ffe066" stroke-width=".6" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5.6 7l4-2.8 1.2 1.2-3.2 2.2-1.4 3.8-1.4.4z'),
  sand: (p: string) =>
    `<defs>${radial(p + 'w', WOOD, 0.4, 0.3, 0.9)}${radial(p + 's', GOLD)}</defs>` +
    `<path d="M6 2.6c0 4 4 4.4 4 7.4 0-3 4-3.4 4-7.4z M6 17.4c0-4 4-4.4 4-7.4 0 3 4 3.4 4 7.4z" fill="#dff4ff" fill-opacity=".5" ${line('#6a8aa8', 0.8)}/>` +
    `<path d="M6.6 17.4c0-2.6 2.2-3 3.4-4.6 1.2 1.6 3.4 2 3.4 4.6z" fill="url(#${p}s)" ${line(GOLD_LINE, 0.6)}/>` +
    `<rect x="4" y="1.4" width="12" height="1.8" rx=".8" fill="url(#${p}w)" ${line('#3d1f08', 0.8)}/>` +
    `<rect x="4" y="16.8" width="12" height="1.8" rx=".8" fill="url(#${p}w)" ${line('#3d1f08', 0.8)}/>` +
    gloss(p + 'g', 'M6.6 3.2c.4 2.4 2.6 3.2 3.2 5.2-1.6-.4-3.4-1.4-3.6-5.2z'),
  smoke: (p: string) =>
    `<defs>${radial(p + 's', [[0, '#ffffff'], [1, '#8d99a6']])}</defs>` +
    [[7, 11.2, 3.8], [11.2, 8.6, 4.4], [13.8, 12.4, 3.4], [9.2, 13.8, 3]].map(([x, y, r]) =>
      `<circle cx="${x}" cy="${y}" r="${r}" fill="url(#${p}s)" ${line('#4a5563', 0.8)}/>`).join('') +
    gloss(p + 'g', 'M7.6 5.8a4 3 0 0 1 6.4-.4 4.6 4.6 0 0 0-6.4.4z'),
  plant: (p: string) =>
    `<defs>${radial(p + 'p', [[0, '#c6f29a'], [1, '#2f7a24']], 0.4, 0.3, 0.9)}</defs>` +
    `<path d="M10 16.8C9.6 11.4 7.4 7.4 3.2 6.6c.2 5.2 3 9.2 6.8 10.2z" fill="url(#${p}p)" ${line('#1c4a0c')}/>` +
    `<path d="M10 13.2c.4-3.8 2.6-6.6 6.8-7-.2 4.6-2.8 7-6.8 7z" fill="url(#${p}p)" ${line('#1c4a0c')}/>` +
    `<path d="M10 17.2V8" stroke="#1c4a0c" stroke-width="1" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M4.2 7.6c2.6.2 4.4 2 5.6 5.4-2.4-.6-4.4-2.2-5.6-5.4zM11.4 8.8c1.4-1.2 3-1.6 4.8-1.6-.4 1.4-1.8 2.4-4.8 1.6z'),
  gravity: (p: string) =>
    solid(p + 'o', [[0, '#e2c6ff'], [0.5, '#8a3fd6'], [1, '#3a0f6e']], 'M10 1.8a8.2 8.2 0 1 0 .01 0z', '#2a0a50') +
    `<path d="M10 4.6v8.4M7 10.2l3 3 3-3" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>` +
    gloss(p + 'g', 'M4.4 8.2a6 6 0 0 1 6-5.4 5.4 5.4 0 0 0-6 5.4z'),
  quake: (p: string) =>
    `<defs>${radial(p + 'f', [[0, '#e0b27a'], [1, '#6a3c14']])}${radial(p + 't', [[0, '#fff0c8'], [1, '#c98b4a']], 0.4, 0.3, 0.9)}</defs>` +
    `<path d="M3.2 8.4h12.2v8.2H3.2z" fill="url(#${p}f)" ${line('#3d1f08')}/>` +
    `<path d="M3.2 8.4L5.8 5.6h12.2l-2.6 2.8z" fill="url(#${p}t)" ${line('#3d1f08')}/>` +
    `<path d="M7.2 8.4L8.6 11.2 7 12.8 9.2 15.6 8.2 17.2" fill="none" stroke="#1a0c02" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"/>` +
    `<path d="M13.4 13.2l1.4-.9 1.1 1.2-.7 1.3z" fill="#8a5200" ${line('#3d1f08', 0.6)}/>` +
    `<path d="M11.2 16.4l1-.6.8.9-.6.9z" fill="#8a5200" ${line('#3d1f08', 0.6)}/>` +
    `<path d="M3.2 3.6h2M15.4 3.6h1.6M10 1.6v2" stroke="#8a5200" stroke-width="1.2" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M4 6.6l1.8-1.2h10.4l-.8.8-10.6.4z'),

  // ---- Weapons ----
  bow: (p: string) =>
    rod('M14.6 2.6C6.4 6.4 6.4 13.6 14.6 17.4', 1.8) +
    `<path d="M14.6 2.6V17.4" fill="none" stroke="#f2f5f8" stroke-width=".7" stroke-linecap="round"/>` +
    `<path d="M6.3 8.2l3.6 1.2M6.1 10.2l3.6 1.2M6.2 12.2l3.4 1.2" stroke="#2a1404" stroke-width=".9" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M13.4 3.4C7.6 7 7.6 13 13.4 16.4l.4-.2C8.6 13 8.6 7 13.8 3.2z'),
  arrow: (p: string) =>
    `<defs>${radial(p + 's', STEEL)}</defs>` +
    rod('M3.2 16.8L14.2 5.8', 1) +
    `<path d="M17 3L11.8 4.4 15.6 8.2z" fill="url(#${p}s)" ${line('#3f4a5a', 0.8)}/>` +
    `<path d="M3.4 16.6l.4-3.2 2.8 2.8z" fill="#e8402f" ${line('#6e0d06', 0.6)}/>` +
    gloss(p + 'g', 'M3.2 16.2L13.8 5.8l.4.4L3.6 16.6zM16.6 3.2L12.4 4.6l1.4.6z'),
  axe: (p: string) =>
    `<defs>${radial(p + 's', STEEL)}</defs>` +
    rod('M4.4 16.4L12.4 8.6', 1.6) +
    `<path d="M10.2 2.8L15.8 4.4c1.4 1.6 1 4-.6 4.6L11.2 9.8z" fill="url(#${p}s)" ${line('#3f4a5a', 0.9)}/>` +
    gloss(p + 'g', 'M10.6 3.2l4.8 1.4.4 1.2-4.4-1.4zM4.6 16.2L12.2 8.6l.4.4L5 16.6z'),
  spear: (p: string) =>
    `<defs>${radial(p + 's', STEEL)}</defs>` +
    rod('M3 17.2L15.2 4.8', 1.2) +
    `<path d="M17.4 2.6L13.2 4.2 15.8 6.8z" fill="url(#${p}s)" ${line('#3f4a5a', 0.9)}/>` +
    `<path d="M14.6 6.4l1.4 1.4" stroke="#e8402f" stroke-width="1.4" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M17 2.9l-3.4 1.4 1 .9zM3.2 16.8L14.9 5.2l.3.3L3.5 17.1z'),
  shield: (p: string) =>
    `<defs>${radial(p + 'b', GOLD)}</defs>` +
    solid(p + 's', [[0, '#bfe4ff'], [0.5, '#3b78c4'], [1, '#12305e']], 'M10 1.8L16.4 4v5.4c0 4-2.8 6.8-6.4 8.8-3.6-2-6.4-4.8-6.4-8.8V4z', '#0a1f40') +
    `<circle cx="10" cy="8.6" r="1.8" fill="url(#${p}b)" ${line(GOLD_LINE, 0.8)}/>` +
    gloss(p + 'g', 'M5.4 4.6L10 3.1l4.6 1.5v2.2C12.6 6.2 7.4 6.2 5.4 6.8z'),
  staff: (p: string) =>
    `<defs>${radial(p + 'o', [[0, '#e6d4ff'], [0.5, '#9a5fd8'], [1, '#3a1466']], 0.4, 0.35, 0.8)}</defs>` +
    rod('M10 7.6V18.2', 2) +
    `<circle cx="10" cy="4.4" r="3.2" fill="url(#${p}o)" ${line('#2a0a50', 0.9)}/>` +
    gloss(p + 'g', 'M7.6 3.8a2.6 2.4 0 0 1 4.8 0z'),
  dagger: (p: string) =>
    `<defs>${linear(p + 'b', STEEL)}${radial(p + 'g', GOLD)}</defs>` +
    `<g transform="rotate(45 10 10)">` +
    `<path d="M10 1.4l1.6 2.2v8.6H8.4V3.6z" fill="url(#${p}b)" ${line('#3f4a5a', 0.9)}/>` +
    gloss(p + 'h', 'M8.8 3.6L10 1.8v9.4H8.8z') +
    `<rect x="6.2" y="11.6" width="7.6" height="1.8" rx=".9" fill="url(#${p}g)" ${line(GOLD_LINE, 0.8)}/>` +
    `<rect x="9" y="13.2" width="2" height="4" rx=".6" fill="#5a3214" ${line('#3d1f08', 0.8)}/>` +
    `</g>`,
  gun: (p: string) =>
    `<defs>${radial(p + 's', STEEL)}${radial(p + 'd', [[0, '#8a96a8'], [1, '#2b323c']], 0.4, 0.3, 0.9)}${radial(p + 'e', [[0, '#ffffff'], [0.5, '#58e0ff'], [1, '#0a7ab8']])}</defs>` +
    `<rect x="1.8" y="6.2" width="9.4" height="2.8" rx="1" fill="url(#${p}s)" ${line('#3f4a5a', 0.9)}/>` +
    `<path d="M10.6 10.2h2.8l-1.1 5.1c-.1.5-.5.9-1 .9H10c-.5 0-.8-.4-.7-.9z" fill="url(#${p}d)" ${line('#161b22', 0.9)}/>` +
    `<rect x="7.2" y="5" width="6.6" height="5.6" rx="1.6" fill="url(#${p}d)" ${line('#161b22', 0.9)}/>` +
    `<rect x="9.2" y="6.6" width="3.6" height=".9" rx=".45" fill="#58e0ff"/>` +
    `<path d="M11.2 11.6l.6 1.6" stroke="#161b22" stroke-width=".8" stroke-linecap="round"/>` +
    `<circle cx="1.6" cy="7.6" r="1.2" fill="url(#${p}e)"/>` +
    gloss(p + 'g', 'M2.8 6.6h7.6v.9H2.8z'),
  hammer: (p: string) =>
    `<defs>${linear(p + 'h', STEEL)}</defs>` +
    rod('M10 7.6V17.6', 2) +
    `<rect x="4.6" y="3" width="10.8" height="4.8" rx="1.2" fill="url(#${p}h)" ${line('#3f4a5a', 0.9)}/>` +
    gloss(p + 'g', 'M5.6 3.8h8.8v1.2H5.6zM9.2 8v9.6h.4V8z'),
  scythe: (p: string) =>
    `<defs>${radial(p + 's', STEEL)}</defs>` +
    rod('M4.4 18L9.4 7.6', 1.8) +
    `<path d="M6.2 2.6C12.8 1.2 18.6 5.4 17.8 10.6 17.6 8.2 15.4 6.2 12.6 6 9.6 5.8 7.6 7.4 7 9.2 5.8 7.2 5.2 4.6 6.2 2.6Z" fill="url(#${p}s)" ${line('#3f4a5a', 0.9)}/>` +
    gloss(p + 'g', 'M7.2 3.4C11.4 2.6 14.8 4.2 16.4 6.8 13.4 4.9 10.2 4.8 7.2 5.4z'),

  // ---- Loot ----
  coin: (p: string) =>
    `<defs>${radial(p + 'c', GOLD)}</defs>` +
    `<circle cx="10" cy="10" r="7.4" fill="url(#${p}c)" ${line(GOLD_LINE)}/>` +
    `<circle cx="10" cy="10" r="4.8" fill="none" stroke="#b8760a" stroke-width=".8"/>` +
    gloss(p + 'g', 'M5.4 8.4a4.8 4.2 0 0 1 9.2 0z'),
  coinStack: (p: string) =>
    `<defs>${radial(p + 'c', GOLD)}</defs>` +
    [13, 10, 7].map((y) =>
      `<rect x="4.2" y="${y}" width="11.6" height="2.8" rx="1.4" fill="url(#${p}c)" ${line(GOLD_LINE, 0.9)}/>`).join('') +
    gloss(p + 'g', 'M5.6 7.4h8.8v1.1H5.6z'),
  gem: (p: string) =>
    solid(p + 'g', [[0, '#ffffff'], [0.4, '#7fe0ff'], [1, '#1672c8']], 'M5 7.4L8.2 3.6h3.6L15 7.4 10 16.6z', '#0e4a8a') +
    `<path d="M5 7.4h10M8.2 3.6L10 7.4 11.8 3.6M10 7.4v9.2" fill="none" stroke="#0e4a8a" stroke-width=".6" stroke-opacity=".6"/>` +
    gloss(p + 'h', 'M6.4 4.6h2.4L8 7H5.6z'),
  chest: (p: string) =>
    `<defs>${radial(p + 'w', WOOD, 0.4, 0.3, 0.9)}${radial(p + 'g', GOLD)}</defs>` +
    `<rect x="3" y="8.2" width="14" height="9" rx="1.4" fill="url(#${p}w)" ${line('#3d1f08', 0.9)}/>` +
    `<path d="M3 8.4V6.4c0-1.6 1.3-2.8 3-2.8h8c1.7 0 3 1.2 3 2.8v2z" fill="url(#${p}w)" ${line('#3d1f08', 0.9)}/>` +
    `<rect x="8.6" y="5" width="2.8" height="12.2" rx=".6" fill="url(#${p}g)" ${line(GOLD_LINE, 0.7)}/>` +
    `<circle cx="10" cy="10.6" r="1.2" fill="url(#${p}g)" ${line(GOLD_LINE, 0.6)}/>` +
    gloss(p + 'h', 'M4 6.2c0-1.4 1.2-2.4 2.6-2.4h6.8c1.4 0 2.6 1 2.6 2.4v.4H4z'),
  key: (p: string) =>
    `<defs>${radial(p + 'g', GOLD)}</defs>` +
    `<circle cx="6" cy="10" r="3.6" fill="url(#${p}g)" ${line(GOLD_LINE)}/>` +
    `<circle cx="6" cy="10" r="1.3" fill="#2a1a06"/>` +
    `<rect x="9" y="9" width="8.4" height="2" rx=".8" fill="url(#${p}g)" ${line(GOLD_LINE, 0.8)}/>` +
    `<rect x="14.2" y="11" width="1.6" height="2.4" rx=".5" fill="url(#${p}g)" ${line(GOLD_LINE, 0.7)}/>` +
    `<rect x="16.4" y="11" width="1.6" height="1.6" rx=".5" fill="url(#${p}g)" ${line(GOLD_LINE, 0.7)}/>` +
    gloss(p + 'h', 'M3.4 8.6a3.6 3.6 0 0 1 4.8-2.6 3.4 3.4 0 0 0-4.8 2.6zM9.2 9.2h8.2v.8H9.2z'),
  potionRed: potion([[0, '#ffd0c8'], [0.5, '#e8302a'], [1, '#7a0c08']], '#4a0a06'),
  potionBlue: potion([[0, '#d0ecff'], [0.5, '#2b8be0'], [1, '#0b3a7a']], '#0a2a5a'),
  potionGreen: potion([[0, '#dcffd0'], [0.5, '#3cc04a'], [1, '#156a1e']], '#0a3a10'),
  scroll: (p: string) =>
    `<defs>${radial(p + 'p', [[0, '#fffbe8'], [1, '#e2c98a']], 0.4, 0.35, 0.9)}${radial(p + 'r', WOOD, 0.4, 0.3, 0.9)}</defs>` +
    `<rect x="4.4" y="4.2" width="11.2" height="11.6" rx="1" fill="url(#${p}p)" ${line('#8a6a2a', 0.8)}/>` +
    `<rect x="3.2" y="3" width="13.6" height="2.4" rx="1.2" fill="url(#${p}r)" ${line('#3d1f08', 0.8)}/>` +
    `<rect x="3.2" y="14.4" width="13.6" height="2.4" rx="1.2" fill="url(#${p}r)" ${line('#3d1f08', 0.8)}/>` +
    `<path d="M6.6 7.6h6.8M6.6 10h6.8M6.6 12.4h4.6" stroke="#8a6a2a" stroke-width=".7" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5.4 5.8h9.2v2c-2.4-.6-6.8-.6-9.2 0z'),

  // ---- Food ----
  apple: (p: string) =>
    `<defs>${radial(p + 'a', RED, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M10 6.4C8.6 5.2 3.4 5 3.4 10.2C3.4 13.8 5.8 17.2 8 17.2C8.8 17.2 9.4 16.6 10 16.6C10.6 16.6 11.2 17.2 12 17.2C14.2 17.2 16.6 13.8 16.6 10.2C16.6 5 11.4 5.2 10 6.4Z" fill="url(#${p}a)" ${line('#6e0d06')}/>` +
    `<path d="M10 6.4V3.6" stroke="#5a3214" stroke-width="1.2" stroke-linecap="round"/>` +
    `<path d="M10.8 4.6c.4-1.9 1.9-2.8 3.6-2.6-.2 1.8-1.8 2.8-3.6 2.6z" fill="#4fb24a" ${line('#1d5a24', 0.7)}/>` +
    gloss(p + 'g', 'M5.8 9.2c0-1.8 1.4-3.2 3.2-3.4-1.4.8-2 2-2 3.4-.4 0-.8-.1-1.2 0z'),
  meat: (p: string) =>
    rod('M10.4 8.6L15.6 3.4', 2, '#8a6a4a', '#fff4dc') +
    `<circle cx="16.4" cy="2.6" r="1.5" fill="#fff4dc" ${line('#8a6a4a', 0.8)}/>` +
    `<circle cx="17.2" cy="4.6" r="1.4" fill="#fff4dc" ${line('#8a6a4a', 0.8)}/>` +
    solid(p + 'm', MEAT, 'M3.6 11.2c-.6-2.6.8-5.2 3.6-5.8 2.4-.5 4.6.6 4.8 2.8.2 1.8-.8 3.2-2.4 3.6-.6 2.2-3 3.2-4.6 2.4-1.8-.6-2.6-1.6-1.4-3z', '#6b1a10') +
    gloss(p + 'g', 'M5.2 8.4c.8-1.4 2.2-2 3.6-1.8-1.2.6-2 1.4-2.2 2.6-.6-.2-1-.4-1.4-.8z'),
  pizza: (p: string) =>
    solid(p + 'c', [[0, '#fff3b0'], [0.5, '#ffc21a'], [1, '#c27400']], 'M2.4 5.6c4.2-2.2 10.6-2.2 15.2 0L10 17.4z', '#8a4a00') +
    `<path d="M2.4 5.6c4.2-2.2 10.6-2.2 15.2 0" fill="none" stroke="#d9913a" stroke-width="1.8" stroke-linecap="round"/>` +
    `<circle cx="7.2" cy="8.6" r="1.3" fill="#c62a1c" stroke="#6e0d06" stroke-width=".6"/>` +
    `<circle cx="12.4" cy="8.2" r="1.2" fill="#c62a1c" stroke="#6e0d06" stroke-width=".6"/>` +
    `<circle cx="10" cy="12.6" r="1.1" fill="#c62a1c" stroke="#6e0d06" stroke-width=".6"/>` +
    gloss(p + 'g', 'M4.2 6.4c3.4-1.4 8-1.6 11.6 0-3.8-.8-7.8-.6-11.6 0z'),
  cake: (p: string) =>
    `<defs>${radial(p + 's', [[0, '#ffe9a8'], [1, '#c98b4a']], 0.4, 0.3, 0.9)}${radial(p + 'f', PINK, 0.4, 0.3, 0.85)}${radial(p + 'c', RED, 0.4, 0.3, 0.85)}</defs>` +
    `<ellipse cx="10" cy="16.8" rx="8" ry="1.6" fill="#dfe6ee" ${line('#7a8594', 0.8)}/>` +
    `<rect x="3.2" y="12.2" width="13.6" height="4.2" rx="1" fill="url(#${p}s)" ${line('#8a4d00', 0.9)}/>` +
    `<rect x="3.2" y="10.6" width="13.6" height="1.8" fill="#fffaf0" ${line('#c9a56a', 0.6)}/>` +
    `<rect x="3.2" y="8.8" width="13.6" height="2" rx=".6" fill="url(#${p}s)" ${line('#8a4d00', 0.9)}/>` +
    `<path d="M3 9.4V7.6c0-.9.7-1.4 1.6-1.4h10.8c.9 0 1.6.5 1.6 1.4v1.8c-.8 0-1 1.2-2 1.2s-1.2-1.4-2.4-1.4-1.2 1.6-2.4 1.6-1.2-1.6-2.4-1.6-1.2 1.4-2.4 1.4-1.2-1.2-2.1-1.2z" fill="url(#${p}f)" ${line('#8a1e4a', 0.8)}/>` +
    `<path d="M10 6.2C10 5 10.8 4 12 3.6" fill="none" stroke="#4fb24a" stroke-width="1" stroke-linecap="round"/>` +
    `<circle cx="10" cy="6.2" r="1.2" fill="url(#${p}c)" ${line('#6e0d06', 0.6)}/>` +
    `<path d="M5.8 8l.8-.3M9.2 8.4l.8-.4M13 8l.8-.2" stroke="#2b8be0" stroke-width=".9" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M4.8 7.6h10.4v.8H4.8z'),
  bread: (p: string) =>
    solid(p + 'b', [[0, '#ffe2a0'], [0.5, '#d9913a'], [1, '#6a3510']], 'M3 13.4c-.8-3.4 1.4-6.6 5.6-6.6h2.8c4.2 0 6.4 3.2 5.6 6.6-.2.9-.9 1.4-1.8 1.4H4.8c-.9 0-1.6-.5-1.8-1.4z', '#5a2a08') +
    `<path d="M6.8 8.6l1 2.2M10 7.8v2.6M13.2 8.6l-1 2.2" fill="none" stroke="#fff4dc" stroke-width=".9" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5.4 9.2c1.2-1.2 3-1.8 4.8-1.6 1.4.2 2.6.8 3.6 1.6-2.4-.8-5.2-.8-8.4 0z'),
  fruitMystery: (p: string) =>
    `<defs>${radial(p + 'f', VIOLET, 0.4, 0.3, 0.85)}</defs>` +
    `<circle cx="10" cy="11.2" r="6.2" fill="url(#${p}f)" ${line('#2a0a50')}/>` +
    `<path d="M10 5.4V3.2" stroke="#5a3214" stroke-width="1.2" stroke-linecap="round"/>` +
    `<path d="M10.6 4.2c.5-1.8 2-2.6 3.4-2.4-.2 1.7-1.6 2.6-3.4 2.4z" fill="#4fb24a" ${line('#1d5a24', 0.7)}/>` +
    `<path d="M8.2 9.4c0-1.8 1.2-2.8 2.6-2.8s2.4.9 2.4 2.2c0 1.6-2.4 1.8-2.4 3.8" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round"/>` +
    `<circle cx="10.2" cy="16.2" r=".9" fill="#fff"/>` +
    gloss(p + 'g', 'M6.2 8.4c.4-1.6 1.8-2.6 3.4-2.8-1.2.8-1.8 1.8-1.8 3z'),

  // ---- Nature ----
  sun: (p: string) =>
    `<defs>${radial(p + 's', SUN, 0.4, 0.35, 0.8)}</defs>` +
    `<path d="M10 1.2v2.6M10 16.2v2.6M1.2 10h2.6M16.2 10h2.6M3.8 3.8l1.8 1.8M14.4 14.4l1.8 1.8M16.2 3.8l-1.8 1.8M5.6 14.4l-1.8 1.8" stroke="#ff9a1f" stroke-width="1.6" stroke-linecap="round"/>` +
    `<circle cx="10" cy="10" r="4.8" fill="url(#${p}s)" ${line('#b8500a')}/>` +
    gloss(p + 'g', 'M6.4 8.6a3.6 3.4 0 0 1 7.2 0z'),
  moon: (p: string) =>
    `<defs>${radial(p + 'm', MOON, 0.4, 0.35, 0.8)}</defs>` +
    `<path d="M12.2 3a7 7 0 1 0 4.8 11.6 6 6 0 0 1-4.8-11.6z" fill="url(#${p}m)" ${line('#8a6a10')}/>` +
    `<circle cx="7.4" cy="8.4" r="1" fill="#d8b040"/><circle cx="8.8" cy="13" r=".7" fill="#d8b040"/>` +
    gloss(p + 'g', 'M5.6 6.6a5.6 5.6 0 0 1 3.4-3.6 4.6 4.6 0 0 0-3.4 3.6z'),
  cloud: (p: string) =>
    `<defs>${radial(p + 'c', PEARL, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M5.2 15.2h9.8a3.4 3.4 0 0 0 .3-6.8 4.8 4.8 0 0 0-9.2-1.2 3.8 3.8 0 0 0-.9 8z" fill="url(#${p}c)" ${line('#5a7090')}/>` +
    gloss(p + 'g', 'M6.2 8.4a3.6 3.6 0 0 1 4.4-2.6 4 4 0 0 0-4.4 2.6z'),
  rain: (p: string) =>
    `<defs>${radial(p + 'c', [[0, '#e8eef5'], [1, '#7a8a9e']], 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M4.4 10.6h8.6a2.8 2.8 0 0 0 .2-5.6 3.8 3.8 0 0 0-7.4-.8 3 3 0 0 0-1.4 6.4z" fill="url(#${p}c)" ${line('#4a5563')}/>` +
    `<path d="M6.2 13.6l-1 2.6M10.2 13.6l-1 2.6M14.2 13.6l-1 2.6" stroke="#1a5fa8" stroke-width="1.4" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5.4 6.6a3.4 3.4 0 0 1 3.6-2.6 3.8 3.8 0 0 0-3.6 2.6z'),
  snowflake: (p: string) =>
    rod('M10 2.6v14.8', 1.6, '#2a6a9a', '#dff4ff') +
    rod('M3.4 6.3l13.2 7.4', 1.6, '#2a6a9a', '#dff4ff') +
    rod('M16.6 6.3L3.4 13.7', 1.6, '#2a6a9a', '#dff4ff') +
    `<path d="M7.8 4.2L10 5.8l2.2-1.6M7.8 15.8L10 14.2l2.2 1.6" fill="none" stroke="#2a6a9a" stroke-width=".9" stroke-linecap="round"/>` +
    `<circle cx="10" cy="10" r="1.8" fill="#fff" stroke="#2a6a9a" stroke-width=".8"/>` +
    gloss(p + 'g', 'M9.2 2.6h1.6v4.4H9.2z'),
  tree: (p: string) =>
    `<defs>${radial(p + 'w', WOOD, 0.4, 0.3, 0.9)}${radial(p + 'c', GREEN, 0.4, 0.3, 0.85)}</defs>` +
    `<rect x="8.4" y="11.4" width="3.2" height="6" rx=".6" fill="url(#${p}w)" ${line('#3d1f08', 0.8)}/>` +
    `<circle cx="6.4" cy="11.4" r="4.4" fill="url(#${p}c)" ${line('#1d5a24')}/>` +
    `<circle cx="13.6" cy="11.4" r="4.4" fill="url(#${p}c)" ${line('#1d5a24')}/>` +
    `<circle cx="10" cy="7.2" r="5.4" fill="url(#${p}c)" ${line('#1d5a24')}/>` +
    gloss(p + 'g', 'M6 5.6a4.6 4 0 0 1 7.8-1.4 5.4 5.4 0 0 0-7.8 1.4z'),
  flower: (p: string) =>
    rod('M10 10.4V17.6', 1.2, '#1d5a24', '#4fb24a') +
    `<defs>${radial(p + 'q', PETAL, 0.4, 0.3, 0.85)}${radial(p + 'y', GOLD)}</defs>` +
    [[10, 3.8], [13.4, 6], [12.2, 10.2], [7.8, 10.2], [6.6, 6]].map(([x, y]) =>
      `<circle cx="${x}" cy="${y}" r="2.4" fill="url(#${p}q)" ${line('#8a1e4a', 0.8)}/>`).join('') +
    `<circle cx="10" cy="7" r="1.8" fill="url(#${p}y)" ${line(GOLD_LINE, 0.7)}/>` +
    gloss(p + 'g', 'M8.6 3.6a2 1.8 0 0 1 2.8 0 2.4 2.4 0 0 0-2.8 0z'),
  mountain: (p: string) =>
    `<defs>${radial(p + 'm', STONE, 0.4, 0.3, 0.9)}</defs>` +
    `<path d="M1.6 16.6L8 4.2l4.6 8.4 2.2-3.2 3.6 7.2z" fill="url(#${p}m)" ${line('#2a3240')}/>` +
    `<path d="M6.4 8.2L8 4.2l1.6 3.4-1 .6-1.2-.6-1 .8z" fill="#ffffff" ${line('#8d99a6', 0.6)}/>` +
    gloss(p + 'g', 'M3.4 14.4l4.4-6.8 1 1.6-3.6 5.2z'),

  // ---- Animals ----
  cat: (p: string) =>
    `<defs>${radial(p + 'h', ORANGE, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M4.4 7.6L4.4 2.6l3.6 2.4zM15.6 7.6L15.6 2.6l-3.6 2.4z" fill="url(#${p}h)" ${line('#8a4410')}/>` +
    `<path d="M3.8 9.4c0-3.4 2.8-5.4 6.2-5.4s6.2 2 6.2 5.4c0 3.6-2.8 6.2-6.2 6.2S3.8 13 3.8 9.4z" fill="url(#${p}h)" ${line('#8a4410')}/>` +
    `<ellipse cx="7.6" cy="9.4" rx=".9" ry="1.2" fill="#1a1a1a"/><ellipse cx="12.4" cy="9.4" rx=".9" ry="1.2" fill="#1a1a1a"/>` +
    `<path d="M9.2 11.4h1.6l-.8 1z" fill="#e8607a" ${line('#8a1e4a', 0.5)}/>` +
    `<path d="M2.4 11l3 .4M2.6 13l3-.8M17.6 11l-3 .4M17.4 13l-3-.8" stroke="#5a3214" stroke-width=".6" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5.4 8.4c.8-2.2 2.8-3.4 4.6-3.2-2 .6-3.2 1.8-3.8 3.4z'),
  dog: (p: string) =>
    `<defs>${radial(p + 'h', BROWN, 0.4, 0.3, 0.85)}</defs>` +
    `<ellipse cx="4.4" cy="9.6" rx="2.2" ry="3.8" fill="#7a4a1e" ${line('#3d1f08')}/>` +
    `<ellipse cx="15.6" cy="9.6" rx="2.2" ry="3.8" fill="#7a4a1e" ${line('#3d1f08')}/>` +
    `<circle cx="10" cy="9.6" r="5.6" fill="url(#${p}h)" ${line('#5a3214')}/>` +
    `<ellipse cx="10" cy="12.6" rx="3" ry="2.2" fill="#f3dcb5" ${line('#8a5a2a', 0.7)}/>` +
    `<ellipse cx="10" cy="11.8" rx="1.2" ry=".9" fill="#1a1a1a"/>` +
    `<circle cx="7.8" cy="8.4" r=".9" fill="#1a1a1a"/><circle cx="12.2" cy="8.4" r=".9" fill="#1a1a1a"/>` +
    gloss(p + 'g', 'M6 6.8c1-2 2.8-3 4-3s3 1 4 3c-2-.8-6-.8-8 0z'),
  bird: (p: string) =>
    `<defs>${radial(p + 'b', BLUE, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M3.6 11.6L1.2 9.4l.2 4.6z" fill="#1a5fa8" ${line('#0e3d70', 0.8)}/>` +
    `<path d="M9 15.6v1.8M11.6 15.6v1.8" stroke="#8a5200" stroke-width="1" stroke-linecap="round"/>` +
    `<ellipse cx="9.6" cy="11" rx="6" ry="4.6" fill="url(#${p}b)" ${line('#0e3d70')}/>` +
    `<circle cx="14" cy="6.4" r="3.2" fill="url(#${p}b)" ${line('#0e3d70')}/>` +
    `<path d="M16.8 6.2l2.6.8-2.6 1z" fill="#ffb400" ${line('#8a5200', 0.7)}/>` +
    `<circle cx="14.6" cy="5.8" r=".8" fill="#1a1a1a"/>` +
    `<path d="M5.4 12.2c.6-2.6 3.2-3.8 5.6-3.2-1.8 1.4-2.6 3-2.6 4.6-1-.2-2.2-.6-3-1.4z" fill="#1a5fa8" ${line('#0e3d70', 0.7)}/>` +
    gloss(p + 'g', 'M6 9.6c1.8-2 5-2.6 7.4-1.4-2.6-.4-5 .2-7.4 1.4z'),
  fish: (p: string) =>
    `<defs>${radial(p + 'f', [[0, '#ffe9a8'], [0.5, '#ff9a3c'], [1, '#c4451a']], 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M14.4 10L18.4 6.2v7.6z" fill="url(#${p}f)" ${line('#8a2a0a')}/>` +
    `<path d="M3.2 10c2.4-3.4 6.6-4.6 10.2-2.8 1.4.7 2.4 1.8 3.4 2.8-1 1-2 2.1-3.4 2.8-3.6 1.8-7.8.6-10.2-2.8z" fill="url(#${p}f)" ${line('#8a2a0a')}/>` +
    `<path d="M9.2 7.6v4.8M11.6 8.2v3.6" stroke="#8a2a0a" stroke-width=".7" stroke-opacity=".6" stroke-linecap="round"/>` +
    `<circle cx="6.4" cy="8.8" r="1.1" fill="#fff"/><circle cx="6.6" cy="8.8" r=".6" fill="#1a1a1a"/>` +
    gloss(p + 'g', 'M4.6 9.4c2-2.4 5-3.4 8-2.6-2.4-.2-5.2.6-8 2.6z'),
  dragon: (p: string) =>
    `<defs>${radial(p + 'd', GREEN, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M9 6.8l-1.2-3.4 2.6 2.4zM12.6 6.6l.4-3.2 1.2 3z" fill="#f0d080" ${line('#8a5200', 0.7)}/>` +
    `<path d="M3.4 11.6c0-3.4 2.4-5.6 5.6-5.6h3.6c2 0 3.6 1.4 3.6 3.2 0 .8-.4 1.4-1 1.8l1.4 1.4c.4.4.2 1-.4 1l-2 .2c-.8 2-2.4 3-4.6 3-3 0-6.6-1.4-6.6-4z" fill="url(#${p}d)" ${line('#1d5a24')}/>` +
    `<circle cx="12.2" cy="8.6" r="1" fill="#fff"/><circle cx="12.4" cy="8.6" r=".5" fill="#1a1a1a"/>` +
    `<path d="M14.2 12.6l.6 1 .6-1" fill="#fff" ${line('#8a5200', 0.4)}/>` +
    gloss(p + 'g', 'M5.4 8.4c1.4-1.8 3.4-2.6 5.8-2.6-2 .8-3.6 1.6-4.6 3z'),
  snake: (p: string) =>
    rod('M3.4 16.6C6.8 13.4 2.6 10 6.6 8.2s4.2-4.2 2.6-5.6', 3, '#1d5a24', '#4fb24a') +
    `<defs>${radial(p + 'h', GREEN, 0.4, 0.3, 0.85)}</defs>` +
    `<ellipse cx="9.2" cy="2.8" rx="2.6" ry="1.9" fill="url(#${p}h)" ${line('#1d5a24')}/>` +
    `<circle cx="8.4" cy="2.4" r=".5" fill="#1a1a1a"/><circle cx="10" cy="2.4" r=".5" fill="#1a1a1a"/>` +
    `<path d="M11.6 3.4l1.6-.2M13.2 3.2l.8-.6M13.2 3.2l.8.6" stroke="#e8402f" stroke-width=".6" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M7.2 2.2c.6-1 2.4-1.4 3.6-.8-1.4-.2-2.6.2-3.6.8z'),
  bunny: (p: string) =>
    `<defs>${radial(p + 'b', PEARL, 0.4, 0.3, 0.85)}</defs>` +
    `<ellipse cx="7.6" cy="4.6" rx="1.6" ry="3.8" fill="url(#${p}b)" ${line('#7a8594')}/>` +
    `<ellipse cx="12.4" cy="4.6" rx="1.6" ry="3.8" fill="url(#${p}b)" ${line('#7a8594')}/>` +
    `<ellipse cx="7.6" cy="4.8" rx=".6" ry="2.4" fill="#ffb3c6"/><ellipse cx="12.4" cy="4.8" rx=".6" ry="2.4" fill="#ffb3c6"/>` +
    `<circle cx="10" cy="13.4" r="5" fill="url(#${p}b)" ${line('#7a8594')}/>` +
    `<circle cx="10" cy="10.4" r="4.4" fill="url(#${p}b)" ${line('#7a8594')}/>` +
    `<circle cx="8.2" cy="10" r=".7" fill="#1a1a1a"/><circle cx="11.8" cy="10" r=".7" fill="#1a1a1a"/>` +
    `<path d="M9.4 11.8h1.2l-.6.8z" fill="#ff6f9a"/>` +
    gloss(p + 'g', 'M6.2 8.2c.6-2.2 2.2-3.4 3.8-3.4s3.2 1.2 3.8 3.4c-2-.8-5.6-.8-7.6 0z'),
  turtle: (p: string) =>
    `<defs>${radial(p + 's', GREEN, 0.4, 0.3, 0.85)}${radial(p + 'h', [[0, '#e8ffd0'], [1, '#6fb24a']], 0.4, 0.3, 0.85)}</defs>` +
    `<ellipse cx="5.4" cy="14.6" rx="1.6" ry="1.4" fill="url(#${p}h)" ${line('#3d6a24', 0.8)}/>` +
    `<ellipse cx="14.4" cy="14.6" rx="1.6" ry="1.4" fill="url(#${p}h)" ${line('#3d6a24', 0.8)}/>` +
    `<circle cx="16.6" cy="11" r="2.2" fill="url(#${p}h)" ${line('#3d6a24', 0.8)}/>` +
    `<circle cx="17.2" cy="10.6" r=".5" fill="#1a1a1a"/>` +
    `<path d="M3.2 12.4c0-4.6 3-7.6 6.8-7.6s6.8 3 6.8 7.6z" fill="url(#${p}s)" ${line('#1d5a24')}/>` +
    `<path d="M10 5v7.4M6.4 9.2h7.2" stroke="#1d5a24" stroke-width=".7" stroke-linecap="round"/>` +
    `<rect x="2.8" y="12.2" width="14.2" height="1.8" rx=".9" fill="#c9a04a" ${line('#6a4a10', 0.8)}/>` +
    gloss(p + 'g', 'M5.2 9.8c1.2-2 3-3 4.8-3.2-2 .8-3.6 2-4.8 3.2z'),

  // ---- Objects ----
  crown: (p: string) =>
    `<defs>${radial(p + 'c', GOLD)}${radial(p + 'j', [[0, '#ffffff'], [1, '#2b8be0']], 0.4, 0.3, 0.9)}</defs>` +
    `<path d="M2.8 15.2L2.4 6.2l4.4 3.4L10 3.4l3.2 6.2 4.4-3.4-.4 9z" fill="url(#${p}c)" ${line(GOLD_LINE)}/>` +
    `<rect x="2.8" y="14.2" width="14.4" height="2.8" rx=".8" fill="url(#${p}c)" ${line(GOLD_LINE, 0.9)}/>` +
    `<circle cx="10" cy="11.2" r="1" fill="#e8402f" ${line('#6e0d06', 0.5)}/>` +
    `<circle cx="6.4" cy="12.2" r=".8" fill="url(#${p}j)"/><circle cx="13.6" cy="12.2" r=".8" fill="url(#${p}j)"/>` +
    gloss(p + 'g', 'M3.4 8.4l2.6 1.6 3-4.4-.6 3.2-1.6 0z'),
  trophy: (p: string) =>
    `<defs>${radial(p + 't', GOLD)}${radial(p + 'w', WOOD, 0.4, 0.3, 0.9)}</defs>` +
    `<path d="M5.4 4.6H3.6c0 2.4 1 3.6 2.4 3.8M14.6 4.6h1.8c0 2.4-1 3.6-2.4 3.8" fill="none" ${line(GOLD_LINE, 1.2)}/>` +
    `<rect x="8.8" y="12.2" width="2.4" height="3" fill="url(#${p}t)" ${line(GOLD_LINE, 0.8)}/>` +
    `<rect x="5.8" y="15.2" width="8.4" height="2.4" rx=".8" fill="url(#${p}w)" ${line('#3d1f08', 0.8)}/>` +
    `<path d="M5.4 3.4h9.2v4.4c0 3-2 5.2-4.6 5.2s-4.6-2.2-4.6-5.2z" fill="url(#${p}t)" ${line(GOLD_LINE)}/>` +
    gloss(p + 'g', 'M6.2 4.4h3v3.2c-1.4-.4-2.6-1.6-3-3.2z'),
  bag: (p: string) =>
    `<defs>${radial(p + 'b', [[0, '#e0a060'], [1, '#6a3510']], 0.4, 0.3, 0.9)}${radial(p + 'k', GOLD)}</defs>` +
    `<path d="M7.2 7.6V5.6a2.8 2.8 0 0 1 5.6 0v2" fill="none" ${line('#3d1f08', 1.2)}/>` +
    `<path d="M4.2 7.6h11.6l.8 9.4H3.4z" fill="url(#${p}b)" ${line('#3d1f08')}/>` +
    `<rect x="8.4" y="10" width="3.2" height="2.4" rx=".6" fill="url(#${p}k)" ${line(GOLD_LINE, 0.8)}/>` +
    gloss(p + 'g', 'M4.6 7.8h10.8v1.2H4.6z'),
  map: (p: string) =>
    `<defs>${radial(p + 'm', [[0, '#fffbe8'], [1, '#e2c98a']], 0.4, 0.35, 0.9)}</defs>` +
    `<path d="M2.4 5.2L7 3.4l6 2.2 4.6-1.8v11.2L13 16.6l-6-2.2-4.6 1.8z" fill="url(#${p}m)" ${line('#8a6a2a')}/>` +
    `<path d="M7 3.4v11.2M13 5.6v11" fill="none" stroke="#c9a56a" stroke-width=".7"/>` +
    `<path d="M4.2 8.6c1.6 1.4 2 2.8 3.6 3" fill="none" stroke="#2a6a9a" stroke-width="1" stroke-dasharray="1.2 .9" stroke-linecap="round"/>` +
    `<path d="M11.4 9.2l1.6 1.6M13 9.2l-1.6 1.6" stroke="#e8402f" stroke-width="1.2" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M2.8 5.4L7 3.8v6.4L2.8 11.2z'),
  compass: (p: string) =>
    `<defs>${radial(p + 'c', PEARL, 0.4, 0.3, 0.85)}</defs>` +
    `<circle cx="10" cy="10" r="7.6" fill="url(#${p}c)" ${line('#3a4250')}/>` +
    `<circle cx="10" cy="10" r="6.2" fill="none" stroke="#8d99a6" stroke-width=".6"/>` +
    `<path d="M10 3.2L11.8 10H8.2z" fill="#e8402f" ${line('#6e0d06', 0.6)}/>` +
    `<path d="M10 16.8L8.2 10h3.6z" fill="#ffffff" ${line('#4a5563', 0.6)}/>` +
    `<circle cx="10" cy="10" r=".9" fill="#3a4250"/>` +
    gloss(p + 'g', 'M4.6 8.6a5.4 5.2 0 0 1 10.8 0c-2-.8-8.8-.8-10.8 0z'),
  clock: (p: string) =>
    `<defs>${radial(p + 'c', CREAM, 0.4, 0.3, 0.85)}</defs>` +
    `<circle cx="10" cy="10" r="7.4" fill="url(#${p}c)" ${line('#3a4250')}/>` +
    `<path d="M10 3.8v1M16.2 10h-1M10 16.2v-1M3.8 10h1" stroke="#3a4250" stroke-width=".9" stroke-linecap="round"/>` +
    `<path d="M10 10V5.4M10 10l3 1.8" fill="none" stroke="#3a4250" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<circle cx="10" cy="10" r=".9" fill="#e8402f"/>` +
    gloss(p + 'g', 'M5.4 7.6a4.8 4.8 0 0 1 9.2 0z'),
  gift: (p: string) =>
    `<defs>${radial(p + 'b', RED, 0.4, 0.3, 0.9)}${radial(p + 'g', GOLD)}</defs>` +
    `<rect x="3.6" y="8.4" width="12.8" height="8.4" rx="1" fill="url(#${p}b)" ${line('#6e0d06')}/>` +
    `<rect x="2.6" y="5.4" width="14.8" height="3.2" rx="1" fill="url(#${p}b)" ${line('#6e0d06')}/>` +
    `<rect x="8.8" y="5.4" width="2.4" height="11.4" fill="url(#${p}g)" ${line(GOLD_LINE, 0.7)}/>` +
    `<path d="M10 5.4C8.2 2.2 4.8 2.2 5 4.6c.1 1.2 2.4.8 5 .8zM10 5.4c1.8-3.2 5.2-3.2 5-.8-.1 1.2-2.4.8-5 .8z" fill="url(#${p}g)" ${line(GOLD_LINE, 0.8)}/>` +
    gloss(p + 'h', 'M3.4 5.8h13.2v1H3.4z'),
  lightbulb: (p: string) =>
    `<defs>${radial(p + 'b', [[0, '#ffffff'], [0.4, '#fff59a'], [1, '#ffb300']], 0.5, 0.4, 0.7)}${radial(p + 's', STEEL)}</defs>` +
    `<rect x="7.2" y="13" width="5.6" height="3.2" rx=".9" fill="url(#${p}s)" ${line('#3f4a5a', 0.8)}/>` +
    `<circle cx="10" cy="7.6" r="5.4" fill="url(#${p}b)" ${line(GOLD_LINE)}/>` +
    gloss(p + 'g', 'M6 6.8a4.2 4.2 0 0 1 3.4-3.6 4.6 4.6 0 0 0-3.4 3.6z'),

  // ---- Symbols ----
  heart: (p: string) =>
    `<defs>${radial(p + 'h', RED, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M10 17.2L3.4 10.8C1.6 9 1.8 5.8 4 4.4 5.8 3.2 8.4 3.8 10 5.8c1.6-2 4.2-2.6 6-1.4 2.2 1.4 2.4 4.6.6 6.4z" fill="url(#${p}h)" ${line('#6e0d06')}/>` +
    gloss(p + 'g', 'M5 6.4c.8-1.6 2.6-2.2 4-1.4-1.4-.4-2.8.2-3.6 1.4z'),
  heartBroken: (p: string) =>
    `<defs>${radial(p + 'h', RED, 0.4, 0.3, 0.85)}</defs>` +
    `<path d="M10 17.2L3.4 10.8C1.6 9 1.8 5.8 4 4.4 5.8 3.2 8.4 3.8 10 5.8c1.6-2 4.2-2.6 6-1.4 2.2 1.4 2.4 4.6.6 6.4z" fill="url(#${p}h)" ${line('#6e0d06')}/>` +
    `<path d="M10.6 5.6L9.2 8.4l1.8 1.6-1.4 2.8" fill="none" stroke="#fff" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round"/>` +
    gloss(p + 'g', 'M5 6.4c.8-1.6 2.6-2.2 4-1.4-1.4-.4-2.8.2-3.6 1.4z'),
  plus: (p: string) =>
    solid(p + 'p', GREEN, 'M7.8 2.6h4.4v5.2h5.2v4.4h-5.2v5.2H7.8v-5.2H2.6V7.8h5.2z', '#1d5a24') +
    gloss(p + 'g', 'M8 3.4h4v3.6H8z'),
  minus: (p: string) =>
    solid(p + 'm', RED, 'M4.6 8.2h10.8a1.6 1.6 0 0 1 0 3.2H4.6a1.6 1.6 0 0 1 0-3.2z', '#6e0d06') +
    gloss(p + 'g', 'M5 8.6h10v1.1H5z'),
  arrowUp: arrowShape,
  arrowDown: (p: string) => `<g transform="rotate(180 10 10)">${arrowShape(p)}</g>`,
  arrowLeft: (p: string) => `<g transform="rotate(-90 10 10)">${arrowShape(p)}</g>`,
  arrowRight: (p: string) => `<g transform="rotate(90 10 10)">${arrowShape(p)}</g>`,
  lock: padlock('M6.8 9.4V6.4a3.2 3.2 0 0 1 6.4 0v3'),
  unlock: padlock('M6.8 9.4V6.4a3.2 3.2 0 0 1 6.4-.6'),
  gear: (p: string) =>
    [0, 45, 90, 135, 180, 225, 270, 315].map((a) =>
      `<rect x="8.6" y="1.8" width="2.8" height="3.8" rx=".7" transform="rotate(${a} 10 10)" fill="#c9d2dc" ${line('#3f4a5a', 0.8)}/>`).join('') +
    solid(p + 'k', STEEL, 'M10 4.6a5.4 5.4 0 1 1 0 10.8a5.4 5.4 0 1 1 0-10.8z', '#3f4a5a') +
    `<circle cx="10" cy="10" r="2.2" fill="#3a4250" ${line('#161b22', 0.6)}/>` +
    gloss(p + 'g', 'M5.6 8.4a4.4 4.4 0 0 1 8.8 0 5 5 0 0 0-8.8 0z'),
  info: (p: string) =>
    solid(p + 'i', BLUE, 'M10 1.8a8.2 8.2 0 1 1 0 16.4a8.2 8.2 0 1 1 0-16.4z', '#0e3d70') +
    `<circle cx="10" cy="6.2" r="1.3" fill="#fff"/><rect x="8.9" y="8.6" width="2.2" height="6" rx="1" fill="#fff"/>` +
    gloss(p + 'g', 'M5 8.4a5 4.6 0 0 1 10 0z'),
  warning: (p: string) =>
    solid(p + 'w', GOLD, 'M10 2.4l8 14.4a.6.6 0 0 1-.5.9H2.5a.6.6 0 0 1-.5-.9z', '#6a4400', 1.2) +
    `<rect x="9" y="7.2" width="2" height="4.6" rx=".9" fill="#3a2200"/><circle cx="10" cy="14" r="1.1" fill="#3a2200"/>` +
    gloss(p + 'g', 'M6.4 8.2L10 4.4l1 1.5-2.6 2.6z'),
  question: (p: string) =>
    solid(p + 'q', VIOLET, 'M10 1.8a8.2 8.2 0 1 1 0 16.4a8.2 8.2 0 1 1 0-16.4z', '#2a0a50') +
    `<path d="M7.6 7.4c0-1.6 1-2.6 2.4-2.6s2.4.9 2.4 2.2c0 1.8-2.4 2-2.4 3.8" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>` +
    `<circle cx="10" cy="14.4" r="1.1" fill="#fff"/>` +
    gloss(p + 'g', 'M5 6.4a5 4.6 0 0 1 10 0z'),
};

export type GameIconName = keyof typeof GAME_ICON_DEFS;

export const GAME_ICON_NAMES = Object.keys(GAME_ICON_DEFS) as GameIconName[];

export function isGameIcon(n: string): n is GameIconName {
  return Object.prototype.hasOwnProperty.call(GAME_ICON_DEFS, n);
}

export const GAME_ICON_CATEGORIES: Record<string, GameIconName[]> = {
  faces: ['happy', 'grin', 'wink', 'sad', 'cry', 'angry', 'cool', 'surprised', 'sleepy', 'sick', 'devil', 'angel', 'party'],
  hands: ['wave', 'clap', 'fist', 'peace', 'point', 'thumbUp', 'thumbDown'],
  elements: ['flame', 'ice', 'lightning', 'water', 'wind', 'earth', 'light', 'dark', 'poison', 'magma', 'sand', 'smoke', 'plant', 'gravity', 'quake'],
  weapons: ['sword', 'rocket', 'slingshot', 'bomb', 'snowball', 'bow', 'arrow', 'axe', 'spear', 'shield', 'staff', 'dagger', 'gun', 'hammer', 'scythe'],
  loot: ['star', 'sparkle', 'coin', 'coinStack', 'gem', 'chest', 'key', 'potionRed', 'potionBlue', 'potionGreen', 'scroll'],
  food: ['apple', 'meat', 'pizza', 'cake', 'bread', 'fruitMystery'],
  nature: ['sun', 'moon', 'cloud', 'rain', 'snowflake', 'tree', 'flower', 'mountain'],
  animals: ['cat', 'dog', 'bird', 'fish', 'dragon', 'snake', 'bunny', 'turtle'],
  objects: ['crown', 'trophy', 'bag', 'map', 'compass', 'clock', 'gift', 'lightbulb'],
  symbols: ['heart', 'heartBroken', 'plus', 'minus', 'arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight', 'lock', 'unlock', 'gear', 'info', 'warning', 'question'],
  ui: ['menu', 'search', 'bell', 'mail', 'play', 'close', 'stop', 'check', 'caret'],
};

/** Inline SVG icon, same output contract as uiIcon; decorative (aria-hidden). */
export function gameIconSvg(name: GameIconName, cls = 'w-4 h-4'): string {
  if (!Object.hasOwn(GAME_ICON_DEFS, name)) return '';
  return `<svg viewBox="0 0 20 20" class="rb-icon ${escAttr(cls)}" aria-hidden="true" focusable="false">${GAME_ICON_DEFS[name](nextIconPrefix())}</svg>`;
}
