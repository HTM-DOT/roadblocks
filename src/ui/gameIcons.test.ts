import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_ICON_NAMES, GAME_ICON_CATEGORIES, gameIconSvg, isGameIcon } from './gameIcons';
import { STUDIO_ICONS } from './studioIcons';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cssPath = resolve(__dirname, '../index.css');

const UI_ICON_NAMES = [
  'menu', 'search', 'bell', 'mail', 'thumbUp', 'thumbDown', 'flame', 'party',
  'play', 'star', 'sparkle', 'close', 'stop', 'check', 'caret',
  'sword', 'rocket', 'slingshot', 'bomb', 'snowball',
];

test('registry includes all 20 existing ui icons', () => {
  assert.equal(UI_ICON_NAMES.length, 20);
  for (const n of UI_ICON_NAMES) assert.ok(isGameIcon(n), `missing ${n}`);
});

test('every icon renders an svg', () => {
  for (const n of GAME_ICON_NAMES) {
    const svg = gameIconSvg(n);
    assert.ok(svg.startsWith('<svg'), `${n} does not start with <svg`);
    assert.ok(svg.includes('viewBox="0 0 20 20"'), `${n} missing viewBox`);
    assert.ok(!/undefined|NaN/.test(svg), `${n} contains undefined/NaN`);
  }
});

test('gradient ids are unique across two renders', () => {
  const svg = gameIconSvg('flame') + gameIconSvg('flame');
  const ids = [...svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length);
});

test('isGameIcon rejects unknown names', () => {
  assert.equal(isGameIcon('nope'), false);
});

test('every category entry is a registered icon', () => {
  for (const names of Object.values(GAME_ICON_CATEGORIES)) {
    for (const n of names) assert.ok(isGameIcon(n), `category entry ${n} not registered`);
  }
});

test('at least 100 icons', () => {
  assert.ok(GAME_ICON_NAMES.length >= 100, `only ${GAME_ICON_NAMES.length} icons`);
});

test('every icon has unique ids, resolvable url refs and a gloss', () => {
  for (const n of GAME_ICON_NAMES) {
    const svg = gameIconSvg(n);
    const ids = [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, `${n} repeats an id`);
    for (const m of svg.matchAll(/url\(#([^)]+)\)/g)) {
      assert.ok(ids.includes(m[1]), `${n} references missing #${m[1]}`);
    }
    assert.match(svg, /<linearGradient[^>]*><stop offset="0" stop-color="#fff" stop-opacity="\.95"\/>/, `${n} has no gloss`);
  }
});

test('STUDIO_ICONS SVGs include focusable="false" and class="rb-icon"', () => {
  const entries = Object.entries(STUDIO_ICONS);
  assert.ok(entries.length > 0, 'STUDIO_ICONS should not be empty');
  for (const [name, svg] of entries) {
    assert.ok(svg.includes('focusable="false"'), `STUDIO_ICONS.${name} missing focusable="false"`);
    assert.ok(svg.includes('class="rb-icon"'), `STUDIO_ICONS.${name} missing class="rb-icon"`);
  }
});

test('src/index.css satisfies Task 1 design system, cascade, contrast, and accessibility invariants', () => {
  const css = readFileSync(cssPath, 'utf8');

  assert.match(css, /\.aero-chip\.hidden\s*\{\s*display:\s*none;\s*\}/, 'missing .aero-chip.hidden');
  assert.match(css, /\.rb-dot\s*\{/, 'missing .rb-dot');
  assert.match(css, /\.rb-dot-hollow\s*\{/, 'missing .rb-dot-hollow');
  assert.match(css, /\.rbx-toast\s*\{[^}]*z-index:\s*80;/, '.rbx-toast must have z-index: 80');
  assert.match(css, /:focus-visible/, 'missing :focus-visible rules');
  assert.match(css, /\.rbx-topbar-offline[^{]*:focus-visible/, 'missing .rbx-topbar-offline :focus-visible rule');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.rbx-shimmer/, 'prefers-reduced-motion must cover .rbx-shimmer');

  const baseAeroBtnIdx = css.indexOf('.aero-btn {');
  const narrowMediaIdx = css.indexOf('@media (max-width: 1279px)');
  assert.ok(baseAeroBtnIdx !== -1, 'missing base .aero-btn { rule');
  assert.ok(narrowMediaIdx !== -1, 'missing @media (max-width: 1279px) rule');
  assert.ok(narrowMediaIdx > baseAeroBtnIdx, '@media (max-width: 1279px) must appear AFTER base .aero-btn { rule');

  assert.ok(css.includes('#st-tools-host'), 'missing #st-tools-host');
  assert.ok(css.includes('#st-gui-host'), 'missing #st-gui-host');
  assert.ok(css.includes('#st-sfx-host'), 'missing #st-sfx-host');

  assert.ok(!css.includes('.classic-bevel'), 'dead .classic-bevel selector must be removed');
  assert.ok(!css.includes('.classic-btn-green'), 'dead .classic-btn-green selector must be removed');

  // Task 2 design system & GameGuiLayer invariants
  assert.match(css, /\.rb-gui-style-classic-btn-green\b/, 'missing .rb-gui-style-classic-btn-green');
  assert.match(css, /\.rb-gui-style-classic-btn-red\b/, 'missing .rb-gui-style-classic-btn-red');
  assert.match(css, /\.rb-gui-style-classic-btn-amber\b/, 'missing .rb-gui-style-classic-btn-amber');
  assert.match(css, /\.rb-gui-style-classic-btn-grey\b/, 'missing .rb-gui-style-classic-btn-grey');
  assert.match(css, /\.rb-badge\s*\{/, 'missing .rb-badge');
  assert.match(css, /\.rb-input-sm\s*\{/, 'missing .rb-input-sm');
  assert.match(css, /\.rbx-modal-header\s*\{/, 'missing .rbx-modal-header');
  assert.match(css, /\.rb-gui-host\s*\{/, 'missing .rb-gui-host');

  assert.ok(!css.includes('.rb-btn-blue'), 'dead .rb-btn-blue selector must be removed');
  assert.ok(!css.includes('.rb-muted'), 'dead .rb-muted selector must be removed');
  assert.ok(!css.includes('.classic-btn-blue'), 'dead .classic-btn-blue selector must be removed');
});
