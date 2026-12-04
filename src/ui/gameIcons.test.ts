import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_ICON_NAMES, GAME_ICON_CATEGORIES, gameIconSvg, isGameIcon } from './gameIcons';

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
