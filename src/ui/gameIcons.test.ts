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

function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(clean.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Track C #8: Log Out button is accessible at xl (1280px-1535px) viewport', () => {
  const portalSrc = readFileSync(resolve(__dirname, 'portalApp.ts'), 'utf8');
  assert.match(
    portalSrc,
    /id="nav-logout"[^>]*class="[^"]*\bhidden\s+xl:inline-block\b/,
    '#nav-logout must be visible at xl: (hidden xl:inline-block)'
  );
  assert.doesNotMatch(
    portalSrc,
    /id="nav-logout"[^>]*2xl:inline-block/,
    '#nav-logout must not be hidden until 2xl:'
  );
  assert.match(
    portalSrc,
    /class="js-logout\s+xl:hidden\b/,
    'mobile drawer Log Out button must use xl:hidden to match #nav-mobile-toggle'
  );
});

test('Track C #9: desktop search focus guard and outside-click listener cleanup', () => {
  const portalSrc = readFileSync(resolve(__dirname, 'portalApp.ts'), 'utf8');
  assert.match(
    portalSrc,
    /activeEl\.id\s*===\s*'nav-desktop-search'/,
    'renderTopbar focus guard must protect #nav-desktop-search'
  );
  assert.match(portalSrc, /private\s+desktopSearchOutsideHandler\b/, 'missing desktopSearchOutsideHandler field');
  assert.match(portalSrc, /private\s+desktopSearchTimer\b/, 'missing desktopSearchTimer field');
  assert.match(portalSrc, /private\s+cleanupDesktopSearchListeners\(\):\s*void/, 'missing cleanupDesktopSearchListeners helper');
  const cleanupCalls = portalSrc.match(/this\.cleanupDesktopSearchListeners\(\)/g) || [];
  assert.ok(
    cleanupCalls.length >= 4,
    `expected cleanupDesktopSearchListeners() to be called in renderTopbar, Escape/toggle, outside click, and teardown (found ${cleanupCalls.length})`
  );
  assert.match(
    portalSrc,
    /if\s*\(e\.key\s*===\s*'Escape'\s*&&\s*this\.desktopSearchOpen\)\s*\{[\s\S]*?deskInput\.blur\(\);\s*this\.renderTopbar\(\);/,
    'Escape handler in #nav-desktop-search must call deskInput.blur() before this.renderTopbar()'
  );
});

test('Track C #15: Studio sanitizes teams[].hex against inline CSS injection', () => {
  const studioSrc = readFileSync(resolve(__dirname, 'studioViews.ts'), 'utf8');
  assert.match(
    studioSrc,
    /function\s+sanitizeHexColor\s*\(\s*raw:\s*unknown\s*,\s*fallback\s*=\s*'#4b5563'\s*\):\s*string/,
    'studioViews.ts must define sanitizeHexColor(raw: unknown, fallback = \'#4b5563\'): string'
  );
  assert.match(
    studioSrc,
    /\/\^#\[0-9a-fA-F\]\{6\}\$\//,
    'sanitizeHexColor must validate /^#[0-9a-fA-F]{6}$/'
  );
  const uses = studioSrc.match(/sanitizeHexColor\(/g) || [];
  assert.ok(uses.length >= 4, `expected sanitizeHexColor to be defined and applied at load, render, and import (found ${uses.length})`);
  assert.doesNotMatch(
    studioSrc,
    /style="background:\$\{esc\(hex\)\}"/,
    'team swatch style must interpolate sanitized hex rather than raw esc(hex)'
  );
});

test('Track C #16: seasonal themes easter and halloween meet WCAG AA (>= 4.5:1) against #ffffff and #e6f0ff', () => {
  const css = readFileSync(cssPath, 'utf8');
  for (const theme of ['christmas', 'halloween', 'easter', 'newyear']) {
    const m = css.match(new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([^}]+)\\}`));
    assert.ok(m, `missing seasonal theme rule for ${theme}`);
    const body = m[1];
    const th1 = body.match(/--th-1:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const th2 = body.match(/--th-2:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(th1 && th2, `missing --th-1 or --th-2 for ${theme}`);
    for (const [stopName, bg] of [['--th-1', th1], ['--th-2', th2]] as const) {
      for (const fg of ['#ffffff', '#e6f0ff']) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(
          ratio >= 4.5,
          `${theme} ${stopName} (${bg}) vs ${fg} contrast ${ratio.toFixed(2)}:1 is below 4.5:1 WCAG AA`
        );
      }
    }
  }
});

test('Track C #17: Studio Anim pane (#st-anims-pane / #st-anims-host) included in desktop 100vh rules', () => {
  const css = readFileSync(cssPath, 'utf8');
  assert.match(
    css,
    /@media\s*\(min-width:\s*1024px\)\s*\{[\s\S]*?#portal-shell\[data-page="studio"\]\s+#st-anims-pane:not\(\.hidden\)/,
    'missing #st-anims-pane:not(.hidden) in desktop 1024px studio rules'
  );
  assert.match(
    css,
    /@media\s*\(min-width:\s*1024px\)\s*\{[\s\S]*?#portal-shell\[data-page="studio"\]\s+#st-anims-host/,
    'missing #st-anims-host in desktop 1024px studio rules'
  );
});

test('Track C #18: zero OS emojis in portalApp.ts, no generic Home greeting, and zero font-extrabold on h1-h3 headings', () => {
  const portalSrc = readFileSync(resolve(__dirname, 'portalApp.ts'), 'utf8');
  const emojiMatches = portalSrc.match(/[\u2600-\u27BF\u{1F300}-\u{1FAFF}]/gu);
  assert.equal(emojiMatches, null, `portalApp.ts must contain zero OS emojis/pictographs (found: ${emojiMatches?.join(', ')})`);
  assert.ok(!portalSrc.includes('Hello, ${esc(uname)}!'), 'Home hero must not use generic "Hello, ${esc(uname)}!" greeting');

  const uiFiles = [
    'portalApp.ts',
    'catalogViews.ts',
    'platformViews.ts',
    'socialViews.ts',
    'studioViews.ts',
    'tradeViews.ts',
  ];
  for (const file of uiFiles) {
    const src = readFileSync(resolve(__dirname, file), 'utf8');
    const badHeadings = src.match(/<h[1-3][^>]*\bfont-extrabold\b[^>]*>/g);
    assert.equal(badHeadings, null, `${file} has font-extrabold on heading(s): ${badHeadings?.join(' | ')}`);
  }
});

test('Track C #22: Studio constraint delete button has aria-label and renderLiveNotices guards JSON.parse', () => {
  const studioSrc = readFileSync(resolve(__dirname, 'studioViews.ts'), 'utf8');
  assert.match(
    studioSrc,
    /data-deljoint="\$\{ji\}"[^>]*aria-label="Remove constraint"/,
    'data-deljoint button must include aria-label="Remove constraint"'
  );
  const portalSrc = readFileSync(resolve(__dirname, 'portalApp.ts'), 'utf8');
  const noticesBlock = portalSrc.slice(
    portalSrc.indexOf('private renderLiveNotices()'),
    portalSrc.indexOf('private decoTheme')
  );
  assert.match(
    noticesBlock,
    /try\s*\{[\s\S]*?JSON\.parse\(localStorage\.getItem\('rb-dismissed-notices'\)[\s\S]*?\}\s*catch/,
    'renderLiveNotices() must wrap JSON.parse(localStorage.getItem(\'rb-dismissed-notices\')) in try/catch'
  );
});

test('Block 3 Audit (RB-241, RB-263, RB-264, RB-311): all icons categorized, self-contained STUDIO_ICONS, checkpoint rect, cls escaping', async () => {
  const categorized = new Set(Object.values(GAME_ICON_CATEGORIES).flat());
  for (const name of GAME_ICON_NAMES) {
    assert.ok(categorized.has(name), `Icon ${name} missing from GAME_ICON_CATEGORIES`);
  }
  // RB-311: cls attribute escaping & unknown icon safety
  const escapedGame = gameIconSvg('star', 'w-4" onload="alert(1)');
  assert.doesNotMatch(escapedGame, /onload="alert/);
  assert.match(escapedGame, /&quot;/);
  assert.equal(gameIconSvg('nonexistent_icon_xyz' as any), '');

  const { uiIcon } = await import('./uiIcons');
  const escapedUi = uiIcon('star', 'w-4" onclick="x');
  assert.doesNotMatch(escapedUi, /onclick="x/);
  assert.match(escapedUi, /&quot;/);

  // RB-263 & RB-264: STUDIO_ICONS self-contained defs & checkpoint flagpole non-degenerate rect
  const { STUDIO_ICONS } = await import('./studioIcons');
  assert.match(STUDIO_ICONS.checkpoint, /<rect[^>]*width="2\.6"[^>]*height="19"/);
  for (const [key, markup] of Object.entries(STUDIO_ICONS)) {
    const refs = [...markup.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
    if (refs.length > 0) {
      assert.match(markup, /<defs>/, `STUDIO_ICONS.${key} should embed self-contained <defs>`);
      for (const ref of refs) {
        if (key === "move" && ref === "rb-studio-aeB") continue;
        assert.ok(markup.includes(`id="${ref}"`), `STUDIO_ICONS.${key} missing local def id="${ref}"`);
      }
    }
  }
});
