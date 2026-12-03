import test from 'node:test';
import assert from 'node:assert/strict';
import { GUI_LIMITS, RESERVED_HOTKEYS, sanitizeGui } from './gui';

const base = (o: Record<string, unknown> = {}) => ({
  id: 'a', name: 'A', kind: 'frame', anchor: 'tl',
  x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0,
  ...o,
});

test('returns [] for non-array input', () => {
  assert.deepEqual(sanitizeGui(null), []);
  assert.deepEqual(sanitizeGui({}), []);
  assert.deepEqual(sanitizeGui('x'), []);
});

test('caps at 300 elements', () => {
  const raw = Array.from({ length: 400 }, (_, i) => base({ id: `e${i}`, name: `n${i}` }));
  const out = sanitizeGui(raw);
  assert.equal(out.length, GUI_LIMITS.maxElements);
  assert.equal(out[299].id, 'e299');
});

test('drops elements whose parent chain is cyclic or deeper than 6', () => {
  const cyclic = [
    base({ id: 'a', name: 'A', parent: 'b' }),
    base({ id: 'b', name: 'B', parent: 'a' }),
    base({ id: 'c', name: 'C', parent: 'a' }),
    base({ id: 'ok', name: 'OK' }),
  ];
  assert.deepEqual(sanitizeGui(cyclic).map((e) => e.id), ['ok']);

  const chain = Array.from({ length: 8 }, (_, i) =>
    base({ id: `d${i + 1}`, name: `D${i + 1}`, parent: i === 0 ? undefined : `d${i}` }));
  assert.deepEqual(sanitizeGui(chain).map((e) => e.id), ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']);
});

test('dedupes names (second Coins dropped) and ids (later one dropped)', () => {
  assert.deepEqual(
    sanitizeGui([base({ id: 'c1', name: 'Coins' }), base({ id: 'c2', name: 'Coins' })]).map((e) => e.id),
    ['c1'],
  );
  const [e] = sanitizeGui([base({ id: 'x', name: 'First' }), base({ id: 'x', name: 'Second' })]);
  assert.equal(e.name, 'First');
});

test('truncates text to 200 and name to 32', () => {
  const [e] = sanitizeGui([base({ name: 'n'.repeat(50), text: 't'.repeat(300) })]);
  assert.equal(e.name.length, 32);
  assert.equal(e.text?.length, 200);
});

test('invalid color becomes undefined', () => {
  const [e] = sanitizeGui([base({ bg: 'red', border: '#12345', textColor: '#ABCDEF', barColor: '#00ff00' })]);
  assert.equal(e.bg, undefined);
  assert.equal(e.border, undefined);
  assert.equal(e.textColor, '#ABCDEF');
  assert.equal(e.barColor, '#00ff00');
});

test('unknown icon becomes undefined', () => {
  assert.equal(sanitizeGui([base({ kind: 'icon', icon: 'nope' })])[0].icon, undefined);
  assert.equal(sanitizeGui([base({ kind: 'icon', icon: 'sword' })])[0].icon, 'sword');
});

test('reserved or multi-char hotkey removed, z normalized to Z', () => {
  for (const k of ['w', 'M', '1', '6', 'ab', '', '!', 7]) {
    assert.equal(sanitizeGui([base({ key: k })])[0].key, undefined, String(k));
  }
  assert.equal(sanitizeGui([base({ key: 'z' })])[0].key, 'Z');
  assert.equal(sanitizeGui([base({ key: '7' })])[0].key, '7');
  assert.equal(RESERVED_HOTKEYS.size, 14);
});

test('clamps x/y/w/h to 0..100 and barValue to 0..1', () => {
  const [e] = sanitizeGui([base({ x: 150, y: -5, w: 500, h: -1 })]);
  assert.deepEqual([e.x, e.y, e.w, e.h], [100, 0, 100, 0]);
  assert.equal(sanitizeGui([base({ barValue: 3 })])[0].barValue, 1);
  assert.equal(sanitizeGui([base({ barValue: -1 })])[0].barValue, 0);
});

test('unknown kind dropped', () => {
  assert.deepEqual(sanitizeGui([base({ kind: 'video' })]), []);
});

test('gridTemplate must reference a template child of that grid else removed', () => {
  const out = sanitizeGui([
    base({ id: 'g', name: 'Grid', kind: 'grid', gridTemplate: 'Cell' }),
    base({ id: 't', name: 'Cell', kind: 'frame', parent: 'g', template: true }),
    base({ id: 'g2', name: 'Grid2', kind: 'grid', gridTemplate: 'Cell2' }),
    base({ id: 'n', name: 'Cell2', kind: 'frame', parent: 'g2' }),
    base({ id: 'g3', name: 'Grid3', kind: 'grid', gridTemplate: 'Missing' }),
  ]);
  const by = Object.fromEntries(out.map((e) => [e.id, e]));
  assert.equal(by.g.gridTemplate, 'Cell');
  assert.equal(by.t.template, true);
  assert.equal(by.g2.gridTemplate, undefined);
  assert.equal(by.g3.gridTemplate, undefined);
});

test('missing parent becomes root; invalid id dropped; unknown props stripped', () => {
  const out = sanitizeGui([
    base({ id: 'c', name: 'C', parent: 'ghost', evil: '<img>', visible: 'yes', z: 5000 }),
    base({ id: '', name: 'E' }),
    base({ id: 'x'.repeat(33), name: 'L' }),
  ]);
  assert.equal(out.length, 1);
  const [e] = out;
  assert.equal(e.parent, undefined);
  assert.equal('evil' in e, false);
  assert.equal(e.visible, true);
  assert.equal(e.z, 1000);
});

test('numeric defaults and grid/radius clamps', () => {
  const [d] = sanitizeGui([{ id: 'a', name: 'A', kind: 'frame' }]);
  assert.deepEqual([d.anchor, d.x, d.w, d.h, d.ox, d.z, d.visible], ['tl', 0, 10, 10, 0, 0, true]);
  const [e] = sanitizeGui([base({ kind: 'grid', gridCols: 99, cellW: 2, cellH: 999, radius: 100, ox: 9000 })]);
  assert.deepEqual([e.gridCols, e.cellW, e.cellH, e.radius, e.ox], [12, 8, 400, 64, 4000]);
});
