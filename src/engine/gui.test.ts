import test from 'node:test';
import assert from 'node:assert/strict';
import { GUI_ALL, GUI_LIMITS, GuiState, RESERVED_HOTKEYS, sanitizeGui, type GuiOp } from './gui';
import { renameElement } from '../studio/guiEditor';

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

const scene = () => new GuiState(sanitizeGui([
  base({ id: 'p', name: 'Panel' }),
  base({ id: 'b', name: 'Buy', kind: 'button', parent: 'p' }),
  base({ id: 'l', name: 'Label', kind: 'text', text: 'hi' }),
  base({ id: 'hp', name: 'Hp', kind: 'bar', barValue: 0.5 }),
  base({ id: 'g', name: 'Inv', kind: 'grid', gridTemplate: 'Cell' }),
  base({ id: 'cell', name: 'Cell', kind: 'frame', parent: 'g', template: true }),
]));

test('ignores ops for unknown element', () => {
  const s = scene();
  assert.equal(s.apply(1, { t: 'text', n: 'Nope', v: 'x' }), null);
  assert.deepEqual(s.snapshot(1), {});
});

test('slot op overrides shared op in snapshot', () => {
  const s = scene();
  s.apply(GUI_ALL, { t: 'text', n: 'Label', v: 'shared' });
  s.apply(3, { t: 'text', n: 'Label', v: 'mine' });
  assert.equal(s.snapshot(3).Label.text, 'mine');
  assert.equal(s.snapshot(4).Label.text, 'shared');
});

test('GUI_ALL op visible in snapshot of a slot that never got ops', () => {
  const s = scene();
  s.apply(GUI_ALL, { t: 'vis', n: 'Label', v: 'hide' });
  assert.equal(s.snapshot(9).Label.visible, false);
});

test('gridAdd caps at 100 items and replaces same id', () => {
  const s = scene();
  for (let i = 0; i < 100; i++) {
    assert.ok(s.apply(2, { t: 'gridAdd', n: 'Inv', id: `i${i}`, icon: 'sword', text: 'a' }));
  }
  assert.equal(s.apply(2, { t: 'gridAdd', n: 'Inv', id: 'extra', icon: 'sword', text: 'a' }), null);
  assert.equal(s.snapshot(2).Inv.items?.length, 100);
  s.apply(2, { t: 'gridAdd', n: 'Inv', id: 'i5', icon: 'sword', text: 'new' });
  const items = s.snapshot(2).Inv.items ?? [];
  assert.equal(items.length, 100);
  assert.deepEqual(items[5], { id: 'i5', icon: 'sword', text: 'new' });
});

test('gridRemove and gridClear', () => {
  const s = scene();
  s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'a', icon: 'sword', text: '' });
  s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'b', icon: 'sword', text: '' });
  s.apply(GUI_ALL, { t: 'gridRemove', n: 'Inv', id: 'a' });
  assert.deepEqual((s.snapshot(1).Inv.items ?? []).map((i) => i.id), ['b']);
  s.apply(GUI_ALL, { t: 'gridClear', n: 'Inv' });
  assert.deepEqual(s.snapshot(1).Inv.items, []);
});

test('dropPlayer clears slot layer only', () => {
  const s = scene();
  s.apply(5, { t: 'vis', n: 'Label', v: 'hide' });
  s.apply(GUI_ALL, { t: 'text', n: 'Label', v: 'shared' });
  s.dropPlayer(5);
  assert.equal(s.snapshot(5).Label.text, 'shared');
  assert.equal(s.snapshot(5).Label.visible, true);
  assert.deepEqual(Object.keys(s.snapshot(5)), ['Label']);
});

test('text op sanitized to 200 chars', () => {
  const s = scene();
  const op = s.apply(1, { t: 'text', n: 'Label', v: 'q'.repeat(300) });
  assert.equal(op?.t === 'text' ? op.v.length : -1, 200);
  assert.equal(s.snapshot(1).Label.text?.length, 200);
});

test('isClickable false for hidden parent / text element / template cell / unknown', () => {
  const s = scene();
  assert.equal(s.isClickable(1, 'Buy'), true);
  assert.equal(s.isClickable(1, 'Label'), false);
  assert.equal(s.isClickable(1, 'Cell'), false);
  assert.equal(s.isClickable(1, 'Nope'), false);
  s.apply(1, { t: 'vis', n: 'Panel', v: 'hide' });
  assert.equal(s.isClickable(1, 'Buy'), false);
  assert.equal(s.isClickable(2, 'Buy'), true);
});

test('bar clamps to 0..1 and rejects non-finite', () => {
  const s = scene();
  s.apply(1, { t: 'bar', n: 'Hp', v: 3 });
  assert.equal(s.snapshot(1).Hp.bar, 1);
  s.apply(1, { t: 'bar', n: 'Hp', v: -2 });
  assert.equal(s.snapshot(1).Hp.bar, 0);
  assert.equal(s.apply(1, { t: 'bar', n: 'Hp', v: Number.NaN }), null);
  assert.equal(s.snapshot(1).Hp.bar, 0);
});

test('toggle resolves against effective visibility and returns concrete op', () => {
  const s = scene();
  assert.deepEqual(s.apply(1, { t: 'vis', n: 'Label', v: 'toggle' }), { t: 'vis', n: 'Label', v: 'hide' });
  assert.deepEqual(s.apply(1, { t: 'vis', n: 'Label', v: 'toggle' }), { t: 'vis', n: 'Label', v: 'show' });
  s.apply(GUI_ALL, { t: 'vis', n: 'Label', v: 'hide' });
  assert.deepEqual(s.apply(GUI_ALL, { t: 'vis', n: 'Label', v: 'toggle' }), { t: 'vis', n: 'Label', v: 'show' });
});

test('color op sets the part; invalid hex ignored', () => {
  const s = scene();
  s.apply(1, { t: 'color', n: 'Label', part: 'text', v: '#ff0000' });
  assert.equal(s.snapshot(1).Label.textColor, '#ff0000');
  assert.equal(s.apply(1, { t: 'color', n: 'Label', part: 'bg', v: 'red' }), null);
});

test('slot items replace shared list; gridAdd starts from slot effective items', () => {
  const s = scene();
  s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'a', icon: 'sword', text: '' });
  s.apply(2, { t: 'gridAdd', n: 'Inv', id: 'b', icon: 'sword', text: '' });
  assert.deepEqual((s.snapshot(2).Inv.items ?? []).map((i) => i.id), ['a', 'b']);
  assert.deepEqual((s.snapshot(3).Inv.items ?? []).map((i) => i.id), ['a']);
});

test('gridAdd with invalid icon stores empty icon', () => {
  const s = scene();
  assert.deepEqual(
    s.apply(1, { t: 'gridAdd', n: 'Inv', id: 'a', icon: 'nope', text: 'x' }),
    { t: 'gridAdd', n: 'Inv', id: 'a', icon: '', text: 'x' },
  );
});

test('malformed or wrong-kind ops return null without throwing', () => {
  const s = scene();
  const bad: unknown[] = [
    null, 5, 'x', {}, { t: 'nope', n: 'Label' },
    { t: 'color', n: 'Label', part: 'bg', v: 'red' },
    { t: 'color', n: 'Label', part: 'constructor', v: '#ffffff' },
    { t: 'icon', n: 'Label', v: 'nope' },
    { t: 'bar', n: 'Label', v: 0.5 },
    { t: 'gridAdd', n: 'Label', id: 'a', icon: 'sword', text: '' },
    { t: 'gridAdd', n: 'Inv', id: '', icon: 'sword', text: '' },
    { t: 'gridAdd', n: 'Inv', id: 'a'.repeat(49), icon: 'sword', text: '' },
    { t: 'text', n: 'Label', v: 7 },
  ];
  for (const op of bad) assert.equal(s.apply(1, op as GuiOp), null, JSON.stringify(op));
  assert.deepEqual(s.snapshot(1), {});
});

test('shared op beats an earlier slot override (latest op wins)', () => {
  const s = scene();
  s.apply(1, { t: 'vis', n: 'Panel', v: 'hide' });
  assert.equal(s.isClickable(1, 'Buy'), false);
  s.apply(GUI_ALL, { t: 'vis', n: 'Panel', v: 'show' });
  assert.equal(s.isClickable(1, 'Buy'), true);
  assert.equal(s.snapshot(1).Panel.visible, true);
});

test('shared gridAdd also reaches an existing slot items list', () => {
  const s = scene();
  s.apply(1, { t: 'gridAdd', n: 'Inv', id: 'sword', icon: 'sword', text: '' });
  s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'potion', icon: 'sword', text: '' });
  assert.deepEqual((s.snapshot(1).Inv.items ?? []).map((i) => i.id), ['sword', 'potion']);
});

test('per-slot gridRemove of an absent id is a no-op and creates no slot copy', () => {
  const s = scene();
  assert.equal(s.apply(1, { t: 'gridRemove', n: 'Inv', id: 'ghost' }), null);
  assert.deepEqual(Object.keys(s.snapshot(1)), []);
});

test('hasItem checks shared and slot items', () => {
  const s = scene();
  s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'a', icon: 'sword', text: '' });
  s.apply(2, { t: 'gridAdd', n: 'Inv', id: 'b', icon: 'sword', text: '' });
  assert.equal(s.hasItem(2, 'Inv', 'a'), true);
  assert.equal(s.hasItem(2, 'Inv', 'b'), true);
  assert.equal(s.hasItem(3, 'Inv', 'b'), false);
  assert.equal(s.hasItem(2, 'Inv', 'forged'), false);
  assert.equal(s.hasItem(2, 'Buy', 'a'), false);
});

test('prototype-like element names are dropped', () => {
  assert.deepEqual(sanitizeGui([
    base({ id: 'p', name: '__proto__' }),
    base({ id: 'c', name: 'constructor' }),
    base({ id: 'r', name: 'prototype' }),
  ]), []);
});

test('renaming a template child re-points the grids that used its name', () => {
  const els = sanitizeGui([
    base({ id: 'g', name: 'Grid', kind: 'grid', gridTemplate: 'Cell' }),
    base({ id: 't', name: 'Cell', kind: 'frame', parent: 'g', template: true }),
  ]);
  const out = renameElement(els, 't', 'Slot');
  assert.equal(out.find((e) => e.id === 't')?.name, 'Slot');
  assert.equal(out.find((e) => e.id === 'g')?.gridTemplate, 'Slot');
  assert.equal(sanitizeGui(out).find((e) => e.id === 'g')?.gridTemplate, 'Slot', 'link stays valid');
});

test('#33: GUI_ALL gridAdd returns null when shared and all overrides are at capacity, but updates shared when only one slot override is full', () => {
  const s = scene();
  for (let i = 0; i < GUI_LIMITS.maxGridItems; i++) {
    assert.ok(s.apply(1, { t: 'gridAdd', n: 'Inv', id: `s${i}`, icon: 'sword', text: 'a' }));
  }
  // Slot 1 override is full, but shared still has room for other slots & late joiners
  const sharedOp = s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'shared_item', icon: 'sword', text: 'b' });
  assert.ok(sharedOp, 'GUI_ALL gridAdd must still update shared for inheriting slots');
  assert.equal(s.snapshot(1).Inv.items?.length, GUI_LIMITS.maxGridItems);
  assert.equal(s.hasItem(2, 'Inv', 'shared_item'), true);

  // Fill shared to capacity as well: now neither shared nor slot 1 can accept a new id
  for (let i = 1; i < GUI_LIMITS.maxGridItems; i++) {
    assert.ok(s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: `sh${i}`, icon: 'sword', text: 'c' }));
  }
  assert.equal(s.apply(GUI_ALL, { t: 'gridAdd', n: 'Inv', id: 'overflow', icon: 'sword', text: 'd' }), null);
  assert.equal(s.hasItem(2, 'Inv', 'overflow'), false);
});
