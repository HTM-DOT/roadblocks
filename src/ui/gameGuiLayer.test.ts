import test from 'node:test';
import assert from 'node:assert/strict';
import { anchorStyle, hotkeyOf, isTypingTarget } from './gameGuiLayer';
import type { GuiElement } from '../engine/gui';

const base = (over: Partial<GuiElement> = {}): GuiElement => ({
  id: 'a', name: 'a', kind: 'frame', anchor: 'tl',
  x: 10, y: 20, w: 30, h: 40, ox: 5, oy: -6, ow: 0, oh: 0,
  visible: true, z: 3, ...over,
});

test('anchorStyle br uses right/bottom', () => {
  const s = anchorStyle(base({ anchor: 'br', x: 90, y: 80 }));
  assert.ok(s.right !== undefined, 'right set');
  assert.ok(s.bottom !== undefined, 'bottom set');
  assert.equal(s.left, undefined);
  assert.equal(s.top, undefined);
  assert.equal(s.position, 'absolute');
  assert.equal(s.zIndex, '3');
});

test('anchorStyle c centers with translate', () => {
  const s = anchorStyle(base({ anchor: 'c', x: 50, y: 50, ox: 0, oy: 0 }));
  assert.equal(s.left, 'calc(50% + 0px)');
  assert.equal(s.top, 'calc(50% + 0px)');
  assert.equal(s.transform, 'translate(-50%, -50%)');
});

test('anchorStyle tl places from top-left without transform', () => {
  const s = anchorStyle(base({ anchor: 'tl' }));
  assert.equal(s.left, 'calc(10% + 5px)');
  assert.equal(s.top, 'calc(20% + -6px)');
  assert.equal(s.transform, undefined);
  assert.equal(s.width, 'calc(30% + 0px)');
  assert.equal(s.height, 'calc(40% + 0px)');
});

test('isTypingTarget true for input/textarea/contenteditable, false for div', () => {
  assert.equal(isTypingTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: 'textarea' } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget), true);
  assert.equal(isTypingTarget({ tagName: 'DIV' } as unknown as EventTarget), false);
  assert.equal(isTypingTarget({ tagName: 'CANVAS' } as unknown as EventTarget), false);
  assert.equal(isTypingTarget(null), false);
});

test('hotkeyOf reads the physical key, so AZERTY W (KeyW, typed as z) binds W', () => {
  assert.equal(hotkeyOf('KeyW'), 'W');
  assert.equal(hotkeyOf('KeyZ'), 'Z');
  assert.equal(hotkeyOf('Digit3'), '3');
  assert.equal(hotkeyOf('Numpad3'), null);
  assert.equal(hotkeyOf('ShiftLeft'), null);
  assert.equal(hotkeyOf(''), null);
});
