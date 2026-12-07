import test from 'node:test';
import assert from 'node:assert/strict';
import { anchorStyle, GameGuiLayer, hotkeyOf, isTypingTarget } from './gameGuiLayer';
import type { GuiElement } from '../engine/gui';

const base = (over: Partial<GuiElement> = {}): GuiElement => ({
  id: 'a', name: 'a', kind: 'frame', anchor: 'tl',
  x: 10, y: 20, w: 30, h: 40, ox: 5, oy: -6, ow: 0, oh: 0,
  visible: true, z: 3, ...over,
});

interface MockEvent {
  type: string;
  key?: string;
  code?: string;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeEvent(type: string, extra: Partial<Pick<MockEvent, 'key' | 'code'>> = {}): MockEvent {
  const evt: MockEvent = {
    type,
    ...extra,
    defaultPrevented: false,
    stopped: false,
    preventDefault() { evt.defaultPrevented = true; },
    stopPropagation() { evt.stopped = true; },
  };
  return evt;
}

class MockEl {
  tagName: string;
  style: Record<string, string> = {};
  children: MockEl[] = [];
  parent: MockEl | null = null;
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(e: MockEvent) => void>>();
  tabIndex = -1;
  textContent = '';
  innerHTML = '';
  className = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  appendChild(child: MockEl): MockEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: MockEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  prepend(child: MockEl): void {
    child.parent = this;
    this.children.unshift(child);
  }

  replaceChildren(): void {
    for (const c of this.children) c.parent = null;
    this.children = [];
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  addEventListener(type: string, fn: (e: MockEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(evt: MockEvent): void {
    for (const fn of this.listeners.get(evt.type) ?? []) fn(evt);
  }
}

function withMockDom(fn: (host: MockEl) => void): void {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new MockEl(tag),
  };
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: (type: string, cb: (...args: unknown[]) => void) => {
      const s = winListeners.get(type) ?? new Set();
      s.add(cb);
      winListeners.set(type, s);
    },
    removeEventListener: (type: string, cb: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(cb);
    },
  };
  try {
    fn(new MockEl('div'));
  } finally {
    (globalThis as unknown as { document: unknown }).document = prevDoc;
    (globalThis as unknown as { window: unknown }).window = prevWin;
  }
}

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

test('GameGuiLayer grid toggles pointerEvents with cell count and stops wheel propagation', () => {
  withMockDom((host) => {
    const clicks: Array<[string, string | undefined]> = [];
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [base({ id: 'inv', name: 'Inventory', kind: 'grid', gridCols: 4, cellW: 48, cellH: 48 })],
      (name, itemId) => clicks.push([name, itemId]),
    );

    const gridEl = host.children[0];
    assert.ok(gridEl, 'grid element mounted');
    assert.notEqual(gridEl.style.pointerEvents, 'auto', 'empty grid does not block pointer events');

    const wheelEvt = makeEvent('wheel');
    gridEl.dispatch(wheelEvt);
    assert.equal(wheelEvt.stopped, true, 'wheel event stops propagation so 3D camera does not zoom');

    layer.applyOp({ t: 'gridAdd', n: 'Inventory', id: 'sword', icon: '', text: 'Sword' });
    assert.equal(gridEl.style.pointerEvents, 'auto', 'non-empty grid enables pointerEvents');

    const inner = gridEl.children[0];
    const cellEl = inner.children[0];
    assert.equal(cellEl.getAttribute('role'), 'button', 'grid cell has role="button"');
    assert.equal(cellEl.tabIndex, 0, 'grid cell is keyboard reachable via Tab (tabIndex=0)');

    const spaceEvt = makeEvent('keydown', { key: ' ' });
    cellEl.dispatch(spaceEvt);
    assert.equal(spaceEvt.defaultPrevented, true, 'Space prevents default when focused on grid cell');
    assert.equal(spaceEvt.stopped, true, 'Space stops propagation when activating grid cell');
    assert.deepEqual(clicks, [['Inventory', 'sword']], 'Space activates grid cell');

    const enterEvt = makeEvent('keydown', { key: 'Enter' });
    cellEl.dispatch(enterEvt);
    assert.equal(enterEvt.defaultPrevented, true, 'Enter prevents default');
    assert.equal(enterEvt.stopped, true, 'Enter stops propagation');
    assert.deepEqual(clicks, [['Inventory', 'sword'], ['Inventory', 'sword']], 'Enter activates grid cell');

    layer.applyOp({ t: 'gridRemove', n: 'Inventory', id: 'sword' });
    assert.equal(gridEl.style.pointerEvents, '', 'removing last item clears pointerEvents');

    layer.applyOp({ t: 'gridAdd', n: 'Inventory', id: 'shield', icon: '', text: 'Shield' });
    assert.equal(gridEl.style.pointerEvents, 'auto');
    layer.applyOp({ t: 'gridClear', n: 'Inventory' });
    assert.equal(gridEl.style.pointerEvents, '', 'gridClear clears pointerEvents');

    layer.destroy();
  });
});

test('GameGuiLayer buttons expose role="button", tabIndex=0, and activate on Enter and Space', () => {
  withMockDom((host) => {
    const clicks: Array<[string, string | undefined]> = [];
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [base({ id: 'btn1', name: 'ShopBtn', kind: 'button', text: 'Shop' })],
      (name, itemId) => clicks.push([name, itemId]),
    );

    const btnEl = host.children[0];
    assert.equal(btnEl.getAttribute('role'), 'button');
    assert.equal(btnEl.tabIndex, 0);

    let blurred = false;
    (btnEl as unknown as { blur: () => void }).blur = () => { blurred = true; };
    const clickEvt = makeEvent('click', {});
    btnEl.dispatch(clickEvt);
    assert.equal(blurred, true, 'clicking GUI button blurs focus so Space remains jump');

    const enterEvt = makeEvent('keydown', { key: 'Enter' });
    btnEl.dispatch(enterEvt);
    assert.equal(enterEvt.defaultPrevented, true);
    assert.equal(enterEvt.stopped, true);

    const spaceEvt = makeEvent('keydown', { key: ' ' });
    btnEl.dispatch(spaceEvt);
    assert.equal(spaceEvt.defaultPrevented, true, 'Space activates focused GUI button');
    assert.equal(spaceEvt.stopped, true, 'Space stops propagation when activating focused GUI button');

    const otherEvt = makeEvent('keydown', { key: 'a' });
    btnEl.dispatch(otherEvt);
    assert.equal(otherEvt.defaultPrevented, false);

    assert.deepEqual(clicks, [['ShopBtn', undefined], ['ShopBtn', undefined], ['ShopBtn', undefined]]);
    layer.destroy();
  });
});

test('Wave 4 #51 regression: GameGuiLayer renders 8-digit RGBA hex and applies runtime move ops & snapshot bounds', () => {
  withMockDom((host) => {
    const def = base({ name: 'HudPanel', bg: '#11223380', x: 10, y: 20, w: 30, h: 40, ox: 0, oy: 0, ow: 0, oh: 0 });
    const layer = new GameGuiLayer(host as unknown as HTMLElement, [def], () => {});
    const el = host.children[0];
    assert.equal(el.style.backgroundColor, '#11223380');

    layer.applyOp({ t: 'color', n: 'HudPanel', part: 'bg', v: '#aabbcc99' });
    assert.equal(el.style.backgroundColor, '#aabbcc99');

    layer.applyOp({ t: 'move', n: 'HudPanel', x: 55, y: 120, w: -5, h: 25 });
    assert.equal(el.style.left, 'calc(55% + 0px)');
    assert.equal(el.style.top, 'calc(100% + 0px)');
    assert.equal(el.style.width, 'calc(0% + 0px)');
    assert.equal(el.style.height, 'calc(25% + 0px)');

    layer.applySnapshot({
      HudPanel: {
        text: '', visible: true, bar: 0, bg: '#00ff0088', icon: '', items: [],
        x: 12, y: 34, w: 56, h: 78,
      },
    });
    assert.equal(el.style.backgroundColor, '#00ff0088');
    assert.equal(el.style.left, 'calc(12% + 0px)');
    assert.equal(el.style.top, 'calc(34% + 0px)');
    assert.equal(el.style.width, 'calc(56% + 0px)');
    assert.equal(el.style.height, 'calc(78% + 0px)');
  });
});

test('GameGuiLayer applies Roadblocks style classes, auto-layout, textAlign/wrap, bar gloss, and button hotkey badge', () => {
  withMockDom((host) => {
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [
        base({
          id: 'p', name: 'Panel', kind: 'frame', style: 'classic-navy',
          layout: 'col', pad: 8, gap: 6, w: 0, h: 0, ow: 260, oh: 0,
        }),
        base({
          id: 't', name: 'Title', kind: 'text', parent: 'p', style: 'classic-pill',
          text: 'DOOMSPIRE TOWERS', textAlign: 'left', wrap: true, pad: 6, w: 0, h: 0, ow: 0, oh: 0,
        }),
        base({
          id: 'b', name: 'HpBar', kind: 'bar', parent: 'p', style: 'classic-bar',
          barValue: 0.75, barColor: '#22c55e', w: 0, h: 0, ow: 0, oh: 14,
        }),
        base({
          id: 'btn', name: 'HealBtn', kind: 'button', parent: 'p', style: 'classic-btn',
          text: 'Heal', key: 'F', w: 0, h: 0, ow: 0, oh: 32,
        }),
      ],
      () => {},
    );

    const panel = host.children[0];
    assert.ok(panel.className.includes('rb-gui-root'));
    assert.ok(panel.className.includes('rb-gui-style-classic-navy'));
    assert.equal(panel.style.display, 'flex');
    assert.equal(panel.style.flexDirection, 'column');
    assert.equal(panel.style.height, 'auto');
    assert.equal(panel.style.padding, '8px');
    assert.equal(panel.style.gap, '6px');

    // Auto-layout frame has only its 3 real children (no empty label div)
    assert.equal(panel.children.length, 3);
    const [titleEl, barEl, btnEl] = panel.children;

    assert.equal(titleEl.style.position, 'relative');
    assert.ok(titleEl.className.includes('rb-gui-style-classic-pill'));
    const titleLabel = titleEl.children[0];
    assert.equal(titleLabel.style.justifyContent, 'flex-start');
    const titleText = titleLabel.children[1];
    assert.equal(titleText.style.whiteSpace, 'normal');

    assert.equal(barEl.style.height, '14px', 'pct=0 flow child uses pure px so height:auto parents do not collapse it');
    assert.ok(barEl.className.includes('rb-gui-style-classic-bar'));
    assert.ok(barEl.children.some((c) => c.className.includes('rb-gui-bar-gloss')), 'classic-bar includes gloss overlay');

    assert.ok(btnEl.className.includes('rb-gui-style-classic-btn'));
    assert.ok(btnEl.className.includes('rb-gui-btn'));
    const kbd = btnEl.children.find((c) => c.tagName === 'KBD');
    assert.ok(kbd, 'button with hotkey renders <kbd> badge');
    assert.equal(kbd?.textContent, 'F');

    layer.destroy();
  });
});

test('GameGuiLayer adds rb-gui-host to host, preserves CSS cascade for classic-card/classic-btn-grey, omits inline font-weight:800, and formats styled bg shorthand without comma', () => {
  withMockDom((host) => {
    host.className = 'existing-layer';
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [
        base({
          id: 'card', name: 'Card', kind: 'frame', style: 'classic-card',
          layout: 'col', pad: 8, gap: 6, w: 0, h: 0, ow: 240, oh: 0,
        }),
        base({
          id: 'cardText', name: 'CardText', kind: 'text', parent: 'card',
          text: 'Hello', w: 0, h: 0, ow: 0, oh: 0,
        }),
        base({
          id: 'greyBtn', name: 'GreyBtn', kind: 'button', parent: 'card', style: 'classic-btn-grey',
          text: 'Cancel', w: 0, h: 0, ow: 0, oh: 32,
        }),
        base({
          id: 'blueBtn', name: 'BlueBtn', kind: 'button', style: 'classic-btn',
          text: 'Action', bg: '#2563eb', w: 0, h: 0, ow: 120, oh: 32,
        }),
      ],
      () => {},
    );

    // (a) host gets rb-gui-host class without clobbering existing class
    assert.ok(host.className.split(/\s+/).includes('rb-gui-host'), 'host must include rb-gui-host class');
    assert.ok(host.className.split(/\s+/).includes('existing-layer'), 'host must keep existing classes');

    const [cardEl, blueBtnEl] = host.children;
    const [cardTextEl, greyBtnEl] = cardEl.children;

    // (b) classic-card child and classic-btn-grey do NOT get inline #ffffff color
    const cardTextLabel = cardTextEl.children[0];
    const greyBtnLabel = greyBtnEl.children[0];
    assert.notEqual(cardTextLabel.style.color, '#ffffff', 'classic-card child label must not hardcode inline #ffffff');
    assert.notEqual(greyBtnLabel.style.color, '#ffffff', 'classic-btn-grey label must not hardcode inline #ffffff');

    // (c) makeLabel does NOT hardcode font-weight:800 inline
    assert.ok(!cardTextLabel.style.cssText?.includes('font-weight:800'), 'makeLabel must not hardcode inline font-weight:800');
    assert.ok(!greyBtnLabel.style.cssText?.includes('font-weight:800'), 'makeLabel must not hardcode inline font-weight:800');

    // (d) setColor('bg') on a styled element preserves valid linear-gradient(...) #hex without comma before color
    assert.match(
      blueBtnEl.style.background,
      /^linear-gradient\(.+\) #2563eb$/,
      'styled initial bg must be valid CSS shorthand linear-gradient(...) #hex without comma before color',
    );
    layer.applyOp({ t: 'color', n: 'BlueBtn', part: 'bg', v: '#16a34a' });
    assert.match(
      blueBtnEl.style.background,
      /^linear-gradient\(.+\) #16a34a$/,
      'styled runtime bg op must be valid CSS shorthand linear-gradient(...) #hex without comma before color',
    );
    assert.ok(!blueBtnEl.style.background.includes(', #'), 'must not have comma before background color');

    layer.destroy();
  });
});

test('GameGuiLayer adds rb-gui-has-kbd class on buttons with a hotkey', () => {
  withMockDom(() => {
    const host = new MockEl('div');
    new GameGuiLayer(host as unknown as HTMLElement, [base({ id: 'b1', name: 'Dash', kind: 'button', text: 'Dash', key: 'F' })], () => {});
    assert.ok(host.children[0].className.split(/\s+/).includes('rb-gui-has-kbd'));
  });
});

test('GameGuiLayer enforces minimum 24px right padding on hotkey buttons when pad is set', () => {
  withMockDom((host) => {
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [
        base({ id: 'b1', name: 'Dash', kind: 'button', text: 'Dash', key: 'F', pad: 6 }),
        base({ id: 'b2', name: 'Wide', kind: 'button', text: 'Wide', key: 'G', pad: 30 }),
        base({ id: 'b3', name: 'Plain', kind: 'button', text: 'Plain', pad: 6 }),
      ],
      () => {},
    );
    const [b1, b2, b3] = host.children;
    assert.equal(b1.children[0].style.padding, '4px 24px 4px 6px');
    assert.equal(b2.children[0].style.padding, '20px 30px 20px 30px');
    assert.equal(b3.children[0].style.padding, '4px 6px 4px 6px');
    layer.destroy();
  });
});

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __testDir = dirname(fileURLToPath(import.meta.url));

function relLum(hex: string): number {
  const c = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(hexA: string, hexB: string): number {
  const l1 = relLum(hexA);
  const l2 = relLum(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Block 2 #38: move op on auto-layout child preserves relative flow instead of switching to absolute', () => {
  withMockDom((host) => {
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [
        base({ id: 'row', name: 'Row', kind: 'frame', layout: 'row', gap: 8, pad: 4, w: 0, h: 0, ow: 300, oh: 48 }),
        base({ id: 'item', name: 'RowItem', kind: 'text', parent: 'row', text: 'Score', w: 0, h: 0, ow: 80, oh: 32 }),
      ],
      () => {},
    );
    const rowEl = host.children[0];
    const itemEl = rowEl.children[0];
    assert.equal(itemEl.style.position, 'relative');
    assert.equal(itemEl.style.width, '80px');

    layer.applyOp({ t: 'move', n: 'RowItem', x: 50, y: 25, w: 40, h: 0 });
    assert.equal(itemEl.style.position, 'relative', 'auto-layout child must stay position:relative after move op');
    assert.equal(itemEl.style.left, undefined, 'auto-layout child must not receive absolute left');
    assert.equal(itemEl.style.top, undefined, 'auto-layout child must not receive absolute top');
    assert.equal(itemEl.style.width, 'calc(40% + 80px)', 'auto-layout child still updates flow width');

    layer.destroy();
  });
});

test('Block 2 #2, #30, #39: net-banner WCAG AA contrast, z-[25] class, and prefers-reduced-motion HUD coverage', () => {
  const clientSrc = readFileSync(resolve(__testDir, 'gameClient.ts'), 'utf8');
  const cssSrc = readFileSync(resolve(__testDir, '../index.css'), 'utf8');

  // #2: #gc-net-banner uses WCAG AA >= 4.5:1 dark text colors on light .hud-card
  const bannerBlock = clientSrc.slice(
    clientSrc.indexOf('private showNetBanner('),
    clientSrc.indexOf('private hideNetBanner('),
  );
  assert.doesNotMatch(bannerBlock, /text-\[#fecaca\]|text-\[#fde68a\]/, 'net-banner must not use illegible light pastel text on light .hud-card');
  const errColor = bannerBlock.match(/text-\[(#[0-9a-fA-F]{6})\]\s*['"]\s*:\s*['"]text-\[(#[0-9a-fA-F]{6})\]/);
  assert.ok(errColor, 'showNetBanner must declare explicit hex colors for error and warning states');
  for (const fg of [errColor[1], errColor[2]]) {
    for (const bg of ['#ffffff', '#eef3f8']) {
      const ratio = contrast(fg, bg);
      assert.ok(ratio >= 4.5, `net-banner text ${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`);
    }
  }

  // #30: valid Tailwind z-[25] on #gc-ds-panel
  assert.match(clientSrc, /id="gc-ds-panel"[^>]*\bz-\[25\](?=\s|")/, '#gc-ds-panel must use valid Tailwind z-[25]');
  assert.doesNotMatch(clientSrc, /id="gc-ds-panel"[^>]*\bz-25\b/, '#gc-ds-panel must not use invalid z-25');

  // #39: prefers-reduced-motion covers #gc-hp-ghost, #blox-crosshair, and #gc-joy-knob
  assert.match(
    cssSrc,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?#gc-hp-ghost[\s\S]*?#blox-crosshair[\s\S]*?#gc-joy-knob[\s\S]*?transition:\s*none;/,
    'prefers-reduced-motion must disable transitions on #gc-hp-ghost, #blox-crosshair, and #gc-joy-knob',
  );

  // #13, #25, #27, #28, #29 structural regression checks
  assert.match(clientSrc, /trapModalFocus\(this\.menuOverlay/, 'Esc menu must use trapModalFocus');
  assert.match(clientSrc, /trapModalFocus\(this\.teleportOverlay/, 'Teleport modal must use trapModalFocus');
  for (const id of ['gc-touch-zoom-out', 'gc-touch-zoom-in', 'gc-touch-shiftlock', 'gc-touch-aim']) {
    assert.match(clientSrc, new RegExp(`id="${id}"[^>]*min-w-11\\s+min-h-11`), `#${id} must enforce min 44x44px touch target`);
  }
  assert.match(clientSrc, /for="set-quality"/, 'Settings quality label must have for="set-quality"');
  assert.match(clientSrc, /for="set-fov"/, 'Settings FOV label must have for="set-fov"');
  assert.match(clientSrc, /for="set-vol"/, 'Settings volume label must have for="set-vol"');
  assert.match(clientSrc, /for="set-sens"/, 'Settings sensitivity label must have for="set-sens"');
  assert.match(clientSrc, /this\.engine\.net\.pingMs/, 'HUD/menu must read engine.net.pingMs');
  assert.match(cssSrc, /#gc-net-banner:not\(\.hidden\)\s*~\s*#gc-announce/, 'CSS must offset #gc-announce when #gc-net-banner is visible');
});

test('Block 2 audit #8: GameGuiLayer grid enables horizontal scroll on wide grids and classic-bar label has strong text-shadow', () => {
  withMockDom((host) => {
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [base({ id: 'wideGrid', name: 'WideGrid', kind: 'grid', gridCols: 8, cellW: 56, cellH: 48 })],
      () => {},
    );
    const gridEl = host.children[0];
    assert.equal(gridEl.style.overflowX, 'auto', 'grid must set overflowX = auto for wide mobile grids');
    assert.equal(gridEl.style.overflowY, 'auto', 'grid must keep overflowY = auto');
    assert.equal(gridEl.style.touchAction, 'pan-x pan-y', 'grid must allow pan-x pan-y touch scrolling');
    layer.destroy();
  });

  const cssSrc = readFileSync(resolve(__testDir, '../index.css'), 'utf8');
  assert.match(
    cssSrc,
    /\.rb-gui-style-classic-bar\s*>\s*\.rb-gui-label\s*\{[^}]*text-shadow:/,
    '.rb-gui-style-classic-bar > .rb-gui-label must declare strong text-shadow for readability over bright fills',
  );
});

test('Block 2 audit #1-#7, #9: HUD multi-touch, spectate hooks, loading error trap, landscape layout, chat pruning/mute, topbar, and polish', () => {
  const clientSrc = readFileSync(resolve(__testDir, 'gameClient.ts'), 'utf8');
  const gameSrc = readFileSync(resolve(__testDir, '../engine/game.ts'), 'utf8');
  const cssSrc = readFileSync(resolve(__testDir, '../index.css'), 'utf8');

  // #1: Multi-touch camera uses e.targetTouches (not e.touches)
  const touchStartBlock = clientSrc.slice(
    clientSrc.indexOf('this.onCanvasTouchStart ='),
    clientSrc.indexOf('this.bindCanvasTouch(this.canvas);'),
  );
  assert.doesNotMatch(touchStartBlock, /getCamTouches\(e\.touches\)/, 'canvas touch handlers must not read global e.touches');
  assert.equal(
    (touchStartBlock.match(/getCamTouches\(e\.targetTouches\)/g) || []).length,
    3,
    'onCanvasTouchStart/Move/End must all use getCamTouches(e.targetTouches)',
  );

  // #2: Spectator hooks match BloxGameEngine real methods (cycleSpectateTarget / getSpectateTargetName / spectateSlot)
  assert.doesNotMatch(clientSrc, /cycleSpectatorTarget|getSpectatorTargetName|spectatorTargetSlot/, 'stale Spectator hook names must be removed');
  assert.match(clientSrc, /typeof hooks\.cycleSpectateTarget === 'function'/, 'must check cycleSpectateTarget');
  assert.match(clientSrc, /typeof hooks\.getSpectateTargetName === 'function'/, 'must check getSpectateTargetName');
  assert.match(clientSrc, /hooks\.spectateSlot/, 'must support optional spectateSlot fallback');
  assert.match(gameSrc, /public cycleSpectateTarget\(/, 'BloxGameEngine must preserve cycleSpectateTarget');
  assert.match(gameSrc, /public getSpectateTargetName\(/, 'BloxGameEngine must preserve getSpectateTargetName');

  // #3: Loading error overlay focus trap + game.ts title-phase Enter/Space guard
  assert.match(clientSrc, /trapModalFocus\(this\.loadingOverlayEl/, 'showLoadingError must trap focus in #gc-loading-overlay');
  assert.match(clientSrc, /this\.releaseLoadingErrorFocusTrap\(\)/, 'must release loading focus trap on retry/hide/dispose');
  const titlePhaseBlock = gameSrc.slice(
    gameSrc.indexOf("if (this.phase === 'title')"),
    gameSrc.indexOf("if (e.code === 'Escape' || e.code === 'KeyP')"),
  );
  for (const tag of ['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA']) {
    assert.ok(titlePhaseBlock.includes(`'${tag}'`), `title-phase onKeyDown must ignore Enter/Space on <${tag.toLowerCase()}>`);
  }
  assert.match(titlePhaseBlock, /aria-modal="true"/, 'title-phase onKeyDown must ignore Enter/Space when a modal overlay is open');

  // #4: Landscape (max-height: 500px) compact hotbar + separated banners/pills in touch/compact modes
  const landscapeBlock = cssSrc.slice(cssSrc.indexOf('@media (max-height: 500px)'));
  assert.match(landscapeBlock, /#gc-hotbar\s*>\s*button\[data-slot\]\s*\{[^}]*width:\s*2\.75rem;\s*height:\s*2\.75rem;/, 'landscape must compact hotbar slots to 44px');
  assert.match(cssSrc, /#blox-game-client\.is-touch-hud\s+#gc-net-banner:not\(\.hidden\)\s*~\s*#gc-spectator-pill/, 'touch HUD must offset #gc-spectator-pill below #gc-net-banner');
  assert.match(cssSrc, /#blox-game-client\.is-touch-hud\s+#gc-net-banner:not\(\.hidden\)\s*~\s*#gc-disaster-card/, 'touch HUD must offset #gc-disaster-card below #gc-net-banner');
  assert.match(landscapeBlock, /#gc-net-banner:not\(\.hidden\)\s*~\s*#gc-announce/, 'landscape must offset #gc-announce below #gc-net-banner');
  assert.match(landscapeBlock, /#gc-net-banner:not\(\.hidden\)\s*~\s*#gc-spectator-pill/, 'landscape must offset #gc-spectator-pill below #gc-net-banner');
  assert.match(landscapeBlock, /#gc-net-banner:not\(\.hidden\)\s*~\s*#gc-disaster-card/, 'landscape must offset #gc-disaster-card below #gc-net-banner');

  // #5: 3D speech bubbles hidden for muted players
  const projBlock = clientSrc.slice(
    clientSrc.indexOf('public onProjectLabels('),
    clientSrc.indexOf('const portalCoords:'),
  );
  assert.match(projBlock, /this\.mutedChatPlayers\.has\(/, 'onProjectLabels must suppress 3D speech bubbles for muted players');

  // #6: Chat DOM pruning > 40 + onClearChat()
  const chatBlock = clientSrc.slice(
    clientSrc.indexOf('public onChat('),
    clientSrc.indexOf('public onAnnouncement('),
  );
  assert.match(chatBlock, /this\.chatListEl\.childElementCount\s*>\s*40/, 'onChat must prune chatListEl DOM children above 40');
  assert.match(chatBlock, /public onClearChat\(\):\s*void/, 'InPageGameClient must implement onClearChat()');
  assert.match(chatBlock, /this\.chatMessages\s*=\s*\[\]/, 'onClearChat must clear chatMessages');
  assert.match(chatBlock, /this\.chatListEl\.innerHTML\s*=\s*''/, 'onClearChat must clear chatListEl.innerHTML');

  // #7: Top bar collapses secondary controls in 640px-850px range
  const topBarBlock = clientSrc.slice(
    clientSrc.indexOf('<!-- Classic In-Game Top Bar -->'),
    clientSrc.indexOf('<!-- Persistent Network Disconnect'),
  );
  assert.match(topBarBlock, /id="gc-mode"[^>]*min-w-\[4rem\]/, '#gc-mode must keep minimum readable width');
  assert.match(topBarBlock, /id="gc-shiftlock"[^>]*hidden min-\[860px\]:inline-flex/, '#gc-shiftlock must collapse in 640-850px');
  assert.match(topBarBlock, /id="gc-audio"[^>]*hidden min-\[860px\]:inline-flex/, '#gc-audio must collapse in 640-850px');
  assert.match(topBarBlock, /id="gc-ds-toggle"[^>]*hidden lg:inline-flex/, '#gc-ds-toggle must collapse below lg');

  // #9: pinchDist reset, #gc-cam-hint wrap below sm, Esc menu toggle focus restoration
  const resetTouchBlock = clientSrc.slice(
    clientSrc.indexOf('private resetTouchTracking ='),
    clientSrc.indexOf('public onPhaseChange('),
  );
  assert.match(resetTouchBlock, /this\.pinchDist\s*=\s*0;/, 'resetTouchTracking must reset pinchDist to 0');
  assert.match(clientSrc, /id="gc-cam-hint"[^>]*whitespace-normal sm:whitespace-nowrap/, '#gc-cam-hint must allow wrapping below sm');
  assert.match(clientSrc, /querySelector\('#m-like'\)[^;]*\?\.focus\(\)/, 'Esc menu Like toggle must restore focus');
  assert.match(clientSrc, /querySelector\('#m-fav'\)[^;]*\?\.focus\(\)/, 'Esc menu Favorite toggle must restore focus');
  assert.match(clientSrc, /querySelector\('#m-mute-sfx'\)[^;]*\?\.focus\(\)/, 'Esc menu Mute Audio toggle must restore focus');
  assert.match(clientSrc, /\[data-pl-mute\][\s\S]{0,200}target\?\.focus\(\)/, 'Esc menu Mute Chat toggle must restore focus');
});

test('GameGuiLayer icon-only button falls back to aria-label=def.name and updates with setText', () => {
  withMockDom((host) => {
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [
        base({ id: 'iconBtn', name: 'MuteAudioBtn', kind: 'button', icon: 'star' }),
        base({ id: 'blankBtn', name: 'CloseModalBtn', kind: 'button', text: '   ' }),
        base({ id: 'txtBtn', name: 'PlayBtn', kind: 'button', text: 'Play' }),
      ],
      () => {},
    );

    const [iconEl, blankEl, txtEl] = host.children;
    assert.equal(iconEl.getAttribute('aria-label'), 'MuteAudioBtn', 'icon-only button without text gets aria-label=def.name');
    assert.equal(blankEl.getAttribute('aria-label'), 'CloseModalBtn', 'whitespace-only button gets aria-label=def.name');
    assert.equal(txtEl.getAttribute('aria-label'), null, 'button with visible text does not override accessible name with aria-label');

    // Clearing text dynamically restores aria-label fallback
    layer.applyOp({ t: 'text', n: 'PlayBtn', v: '' });
    assert.equal(txtEl.getAttribute('aria-label'), 'PlayBtn', 'clearing button text restores aria-label=def.name');

    // Setting visible text dynamically removes fallback aria-label
    layer.applyOp({ t: 'text', n: 'MuteAudioBtn', v: 'Mute' });
    assert.equal(iconEl.getAttribute('aria-label'), null, 'setting visible button text removes fallback aria-label');

    layer.destroy();
  });
});

test('Block 3 Audit (#8): GameGuiLayer icon-only grid cells get fallback aria-label and update cleanly', () => {
  withMockDom((host) => {
    const layer = new GameGuiLayer(
      host as unknown as HTMLElement,
      [base({ id: 'inv', name: 'InventoryGrid', kind: 'grid', gridCols: 2 })],
      () => {},
    );

    layer.applyOp({ t: 'gridAdd', n: 'InventoryGrid', id: 'sword_slot', icon: 'sword', text: '' });
    layer.applyOp({ t: 'gridAdd', n: 'InventoryGrid', id: '   ', icon: 'star', text: '   ' });
    layer.applyOp({ t: 'gridAdd', n: 'InventoryGrid', id: 'potion_slot', icon: 'heart', text: 'Health Potion' });

    const gridEl = host.children[0];
    const inner = gridEl.children[0];
    const [swordCell, iconOnlyCell, potionCell] = inner.children;

    assert.equal(swordCell.getAttribute('aria-label'), 'sword_slot', 'icon-only grid cell without text falls back to item id');
    assert.equal(iconOnlyCell.getAttribute('aria-label'), 'star', 'grid cell with blank id and text falls back to icon name');
    assert.equal(potionCell.getAttribute('aria-label'), null, 'grid cell with visible text omits redundant aria-label');

    // Updating existing cell text dynamically clears/restores aria-label
    layer.applyOp({ t: 'gridAdd', n: 'InventoryGrid', id: 'sword_slot', icon: 'sword', text: 'Iron Sword' });
    assert.equal(swordCell.getAttribute('aria-label'), null, 'adding visible text removes fallback aria-label');
    layer.applyOp({ t: 'gridAdd', n: 'InventoryGrid', id: 'potion_slot', icon: 'heart', text: '' });
    assert.equal(potionCell.getAttribute('aria-label'), 'potion_slot', 'clearing grid cell text restores fallback aria-label');

    layer.destroy();
  });
});
