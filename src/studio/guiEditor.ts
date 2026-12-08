// Studio editor for the creator in-game GUI: element tree, 16:9 / phone canvas with a live
// GameGuiLayer preview and an overlay for select / move / resize, and a property panel.
// Creator text only reaches the DOM via .value or textContent (never innerHTML).
import {
  GUI_LIMITS, GUI_PALETTE, GUI_PILL_HEIGHT, RESERVED_HOTKEYS, sanitizeGui,
  type GuiAlign, type GuiAnchor, type GuiElement, type GuiFontSize, type GuiKind, type GuiLayout, type GuiStyle, type GuiTextAlign,
} from '../engine/gui';
import { GAME_ICON_CATEGORIES, GAME_ICON_NAMES, gameIconSvg, type GameIconName } from '../ui/gameIcons';
import { GameGuiLayer, anchorStyle, flowChildStyle, hasAutoLayout, layoutContainerStyle } from '../ui/gameGuiLayer';
import { rbConfirm } from '../ui/rbDialog';

/** Empty means no hotkey. Otherwise one letter or digit that is not a reserved game key. */
export function hotkeyError(key: string): string | null {
  if (key === '') return null;
  if (key.length !== 1 || !/^[a-z0-9]$/i.test(key)) return 'Hotkey must be one letter or digit.';
  if (RESERVED_HOTKEYS.has(key.toUpperCase())) return `${key.toUpperCase()} is reserved for game controls.`;
  return null;
}

const KINDS: GuiKind[] = ['frame', 'text', 'button', 'bar', 'grid', 'icon'];
const LEAF_KINDS = new Set<GuiKind>(['text', 'button', 'bar', 'icon']);
const ICON_UNUSED_KINDS = new Set<GuiKind>(['frame', 'bar', 'grid']);
const ANCHORS: GuiAnchor[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
const ANCHOR_TIP: Record<GuiAnchor, string> = {
  tl: 'Top left', t: 'Top', tr: 'Top right', l: 'Left', c: 'Center', r: 'Right', bl: 'Bottom left', b: 'Bottom', br: 'Bottom right',
};
export type GuiPresetKind = 'hud-panel' | 'status-grid' | 'progress-card' | 'action-btn' | 'info-card';
const PRESETS: [GuiPresetKind, string][] = [
  ['hud-panel', 'HUD Panel'],
  ['status-grid', 'Status Grid'],
  ['progress-card', 'Progress Bar'],
  ['action-btn', 'Action Button'],
  ['info-card', 'Info Card'],
];
const STYLES: [GuiStyle, string][] = [
  ['classic-navy', 'Classic HUD Navy'],
  ['classic-card', 'Classic White Card'],
  ['classic-pill', 'Classic Status Pill'],
  ['classic-btn', 'Classic Blue Button'],
  ['classic-btn-green', 'Classic Green Button'],
  ['classic-btn-red', 'Classic Red Button'],
  ['classic-btn-amber', 'Classic Amber Button'],
  ['classic-btn-grey', 'Classic Grey Button'],
  ['classic-bar', 'Classic Glossy Bar'],
];
const LAYOUTS: [GuiLayout, string][] = [
  ['none', 'Absolute (Manual)'],
  ['col', 'Auto Column'],
  ['row', 'Auto Row'],
  ['grid', 'Auto Grid'],
];
const ALIGNS: [GuiAlign, string][] = [
  ['stretch', 'Stretch'],
  ['start', 'Start'],
  ['center', 'Center'],
  ['end', 'End'],
];
const TEXT_ALIGNS: [GuiTextAlign, string][] = [
  ['left', 'Left'],
  ['center', 'Center'],
  ['right', 'Right'],
];
const COLOR_FIELDS: [keyof GuiElement, string][] = [['bg', 'Background'], ['border', 'Border'], ['textColor', 'Text color'], ['barColor', 'Bar color']];
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
// x/y/w/h are % of the parent; offsets and sizes are px.
const NUM_FIELDS: [keyof GuiElement, string][] = [
  ['x', 'X %'], ['y', 'Y %'], ['w', 'Width %'], ['h', 'Height %'],
  ['ox', 'X offset px'], ['oy', 'Y offset px'], ['ow', 'Width px'], ['oh', 'Height px'],
  ['z', 'Z order'], ['radius', 'Radius px'],
];

const nextId = (els: GuiElement[]): string => {
  const taken = new Set(els.map((e) => e.id));
  let n = els.length + 1;
  while (taken.has(`g${n}`)) n++;
  return `g${n}`;
};

// Renames an element, and every grid whose gridTemplate named its old name (the template link is by name).
export function renameElement(els: GuiElement[], id: string, name: string): GuiElement[] {
  const old = els.find((e) => e.id === id)?.name;
  return els.map((e) => {
    if (e.id === id) return { ...e, name };
    return old !== undefined && e.gridTemplate === old ? { ...e, gridTemplate: name } : e;
  });
}

const nextName = (els: GuiElement[], kind: GuiKind): string => {
  const base = kind.charAt(0).toUpperCase() + kind.slice(1);
  let n = 1;
  while (els.some((e) => e.name === `${base}${n}`)) n++;
  return `${base}${n}`;
};

const nextNamed = (els: GuiElement[], base: string): string => {
  if (!els.some((e) => e.name === base)) return base;
  let n = 2;
  while (els.some((e) => e.name === `${base}${n}`)) n++;
  return `${base}${n}`;
};

export function buildGuiPreset(existing: GuiElement[], preset: GuiPresetKind): GuiElement[] {
  const acc = [...existing];
  const created: GuiElement[] = [];
  const push = (baseName: string, spec: Omit<GuiElement, 'id' | 'name'>): GuiElement => {
    const el: GuiElement = { id: nextId(acc), name: nextNamed(acc, baseName), ...spec };
    acc.push(el);
    created.push(el);
    return el;
  };
  const zero = { anchor: 'tl' as GuiAnchor, x: 0, y: 0, w: 0, h: 0, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 3 };

  if (preset === 'action-btn') {
    push('ActionBtn', {
      kind: 'button', anchor: 'br', x: 98, y: 92, w: 0, h: 0, ox: -8, oy: -8, ow: 136, oh: 40,
      visible: true, z: 4, style: 'classic-btn', icon: 'lightning', text: 'Dash', fontSize: 'md', key: 'F', pad: 10,
    });
    return created;
  }

  if (preset === 'info-card') {
    const card = push('InfoCard', {
      kind: 'frame', anchor: 't', x: 50, y: 11, w: 0, h: 0, ox: 0, oy: 0, ow: 248, oh: 0,
      visible: true, z: 3, style: 'classic-card', layout: 'col', pad: 10, gap: 6,
    });
    push('InfoTitle', { ...zero, parent: card.id, kind: 'text', text: 'Objective', fontSize: 'md', textColor: '#134a8a', textAlign: 'left' });
    push('InfoBody', { ...zero, parent: card.id, kind: 'text', text: 'Defend your base and collect stars across the arena.', fontSize: 'sm', textColor: '#465466', textAlign: 'left', wrap: true });
    return created;
  }

  const panel = push(preset === 'status-grid' ? 'StatusPanel' : preset === 'progress-card' ? 'ProgressPanel' : 'HudPanel', {
    kind: 'frame', anchor: 'l', x: 1, y: 50, w: 0, h: 0, ox: 6, oy: 0, ow: preset === 'status-grid' ? 276 : 252, oh: 0,
    visible: true, z: 2, style: 'classic-navy', layout: 'col', pad: 8, gap: 6,
  });
  const hdr = push('PanelHeader', { ...zero, parent: panel.id, kind: 'frame', layout: 'row', gap: 6, align: 'center' });
  const iconBox = push('PanelIconBox', { ...zero, parent: hdr.id, kind: 'frame', style: 'classic-pill', ow: 26, oh: 26 });
  push('PanelIcon', {
    ...zero, parent: iconBox.id, kind: 'icon', w: 100, h: 100, z: 4,
    icon: preset === 'status-grid' ? 'shield' : preset === 'progress-card' ? 'star' : 'trophy',
  });
  push('PanelTitle', {
    ...zero, parent: hdr.id, kind: 'text', textAlign: 'left', fontSize: 'md', textColor: '#ffdf33',
    text: preset === 'status-grid' ? 'Team Status' : preset === 'progress-card' ? 'Progress' : 'Match Info',
  });

  if (preset === 'status-grid') {
    const grid = push('StatusGrid', { ...zero, parent: panel.id, kind: 'frame', layout: 'grid', layoutCols: 2, gap: 6 });
    push('TeamRed', { ...zero, parent: grid.id, kind: 'text', style: 'classic-pill', border: '#ef4444', textColor: '#f87171', text: 'RED: READY', fontSize: 'sm', pad: 6, oh: GUI_PILL_HEIGHT });
    push('TeamBlue', { ...zero, parent: grid.id, kind: 'text', style: 'classic-pill', border: '#3b82f6', textColor: '#60a5fa', text: 'BLUE: READY', fontSize: 'sm', pad: 6, oh: GUI_PILL_HEIGHT });
    push('TeamYellow', { ...zero, parent: grid.id, kind: 'text', style: 'classic-pill', border: '#eab308', textColor: '#facc15', text: 'YELLOW: READY', fontSize: 'sm', pad: 6, oh: GUI_PILL_HEIGHT });
    push('TeamGreen', { ...zero, parent: grid.id, kind: 'text', style: 'classic-pill', border: '#22c55e', textColor: '#4ade80', text: 'GREEN: READY', fontSize: 'sm', pad: 6, oh: GUI_PILL_HEIGHT });
  } else if (preset === 'progress-card') {
    push('ProgressBar', { ...zero, parent: panel.id, kind: 'bar', style: 'classic-bar', barValue: 0.65, barColor: '#22c55e', oh: 12 });
    const row = push('ProgressRow', { ...zero, parent: panel.id, kind: 'frame', layout: 'row', gap: 6 });
    push('StageText', { ...zero, parent: row.id, kind: 'text', style: 'classic-pill', text: 'Stage 4 / 6', fontSize: 'sm', textColor: '#4ade80', pad: 6, oh: GUI_PILL_HEIGHT });
    push('TimerText', { ...zero, parent: row.id, kind: 'text', style: 'classic-pill', text: 'Time: 42s', fontSize: 'sm', textColor: '#ffffff', pad: 6, oh: GUI_PILL_HEIGHT });
  } else {
    const row = push('InfoRow', { ...zero, parent: panel.id, kind: 'frame', layout: 'row', gap: 6 });
    push('StatusText', { ...zero, parent: row.id, kind: 'text', style: 'classic-pill', text: 'Round Active', fontSize: 'sm', textColor: '#e6f0ff', pad: 6, oh: GUI_PILL_HEIGHT });
    push('ScoreText', { ...zero, parent: row.id, kind: 'text', style: 'classic-pill', border: '#eab308', text: 'Score: 0', fontSize: 'sm', textColor: '#ffdf33', pad: 6, ow: 84, oh: GUI_PILL_HEIGHT });
  }
  return created;
}

function newElement(els: GuiElement[], kind: GuiKind, parent?: string): GuiElement {
  const parentEl = parent ? els.find((e) => e.id === parent) : undefined;
  const inFlow = hasAutoLayout(parentEl);
  const el: GuiElement = {
    id: nextId(els), name: nextName(els, kind), kind, parent, anchor: inFlow ? 'tl' : 'c',
    x: inFlow ? 0 : 50, y: inFlow ? 0 : 50,
    w: inFlow ? 0 : 20, h: inFlow ? 0 : 12,
    ox: 0, oy: 0, ow: 0, oh: inFlow ? (kind === 'bar' ? 12 : GUI_PILL_HEIGHT) : 0, visible: true, z: 0,
  };
  if (kind === 'frame') Object.assign(el, { style: 'classic-navy', layout: 'col', pad: 8, gap: 6, ...(inFlow ? { oh: 0 } : {}) });
  if (kind === 'text') Object.assign(el, { text: 'Text', fontSize: 'md', ...(inFlow ? { style: 'classic-pill', pad: 6 } : {}) });
  if (kind === 'button') Object.assign(el, { text: 'Button', fontSize: 'md', style: 'classic-btn', pad: 8 });
  if (kind === 'bar') Object.assign(el, { w: inFlow ? 0 : 30, h: inFlow ? 0 : 4, oh: inFlow ? 12 : 0, style: 'classic-bar', barValue: 1, barColor: '#22c55e' });
  if (kind === 'grid') Object.assign(el, { gridCols: 4, cellW: 40, cellH: 40 });
  if (kind === 'icon') Object.assign(el, { icon: 'star', w: inFlow ? 0 : 8, h: inFlow ? 0 : 12, ow: inFlow ? 24 : 0, oh: inFlow ? 24 : 0 });
  return el;
}

// The element plus all descendants.
function subtreeIds(els: GuiElement[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of els) {
      if (e.parent !== undefined && out.has(e.parent) && !out.has(e.id)) { out.add(e.id); grew = true; }
    }
  }
  return out;
}

function addOption(sel: HTMLSelectElement, value: string, label: string): void {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  sel.append(o);
}

interface GuiUndoEntry {
  els: GuiElement[];
  selId: string | null;
}

export class GuiEditor {
  private static readonly MAX_UNDO = 30;

  private readonly host: HTMLElement;
  private readonly onChange: (els: GuiElement[]) => void;
  private readonly onToast?: (msg: string) => void;
  private els: GuiElement[];
  private undoStack: GuiUndoEntry[] = [];
  private selId: string | null = null;
  private phone = false;
  private showGuides = true;
  private iconQuery = '';
  private status = '';
  private layer: GameGuiLayer | null = null;
  private boxes = new Map<string, HTMLElement>();
  private resizeObs: ResizeObserver | null = null;
  private previewScale = 1;
  private activeDragCleanup: (() => void) | null = null;
  private destroyed = false;

  constructor(
    host: HTMLElement,
    initial: GuiElement[],
    onChange: (els: GuiElement[]) => void,
    onToast?: (msg: string) => void
  ) {
    this.host = host;
    this.els = sanitizeGui(initial);
    this.onChange = onChange;
    this.onToast = onToast;
    this.render();
  }

  private cloneElements(els: GuiElement[]): GuiElement[] {
    return els.map((e) => ({ ...e }));
  }

  private pushUndoSnapshot(entry?: GuiUndoEntry): void {
    const snap = entry
      ? { els: this.cloneElements(entry.els), selId: entry.selId }
      : { els: this.cloneElements(this.els), selId: this.selId };
    this.undoStack.push(snap);
    if (this.undoStack.length > GuiEditor.MAX_UNDO) {
      this.undoStack.shift();
    }
  }

  public undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.els = sanitizeGui(this.cloneElements(snap.els));
    this.selId = snap.selId && this.els.some((e) => e.id === snap.selId) ? snap.selId : null;
    this.status = '';
    this.renderPreservingFocus();
    this.onChange(this.getElements());
    return true;
  }

  public getElements(): GuiElement[] {
    return this.els.map((e) => ({ ...e }));
  }

  public setElements(els: GuiElement[]): void {
    this.els = sanitizeGui(els);
    this.selId = null;
    this.undoStack = [];
    this.render();
  }

  public destroy(): void {
    this.destroyed = true;
    this.activeDragCleanup?.();
    this.activeDragCleanup = null;
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.layer?.destroy();
    this.layer = null;
    this.host.innerHTML = '';
  }

  private captureFocusAndScroll(): {
    selector: string | null;
    selStart: number | null;
    selEnd: number | null;
    scrolls: Array<{ sel: string; top: number; left: number }>;
    hostScroll: { top: number; left: number };
  } {
    const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const inHost = !!(active && this.host.contains(active));
    let selector: string | null = null;
    if (inHost) {
      const escAttr = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      if (active.id) {
        const safeId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(active.id)
          : active.id.replace(/([^\w-])/g, '\\$1');
        selector = `#${safeId}`;
      } else if (active.dataset?.f) {
        selector = `#gu-props [data-f="${escAttr(active.dataset.f)}"]`;
      } else if (active.dataset?.ganchor) {
        selector = `[data-ganchor="${escAttr(active.dataset.ganchor)}"]`;
      } else if (active.dataset?.gcolor && active.dataset?.v) {
        selector = `[data-gcolor="${escAttr(active.dataset.gcolor)}"][data-v="${escAttr(active.dataset.v)}"]`;
      } else if (active.dataset?.gclear) {
        selector = `[data-gclear="${escAttr(active.dataset.gclear)}"]`;
      } else if (active.dataset?.gicon !== undefined) {
        selector = `[data-gicon="${escAttr(active.dataset.gicon)}"]`;
      } else if (active.dataset?.gsel) {
        selector = `[data-gsel="${escAttr(active.dataset.gsel)}"]`;
      }
    }
    let selStart: number | null = null;
    let selEnd: number | null = null;
    if (inHost && active instanceof HTMLInputElement && (active.type === 'text' || active.type === 'search')) {
      try {
        selStart = active.selectionStart;
        selEnd = active.selectionEnd;
      } catch {
        /* ignore */
      }
    }
    const scrollSelectors = ['#gu-tree', '#gu-props', '#gu-icons'];
    const scrolls: Array<{ sel: string; top: number; left: number }> = [];
    for (const sel of scrollSelectors) {
      const el = this.host.querySelector<HTMLElement>(sel);
      if (el) scrolls.push({ sel, top: el.scrollTop, left: el.scrollLeft });
    }
    return {
      selector,
      selStart,
      selEnd,
      scrolls,
      hostScroll: { top: this.host.scrollTop, left: this.host.scrollLeft },
    };
  }

  private renderPreservingFocus(): void {
    const snap = this.captureFocusAndScroll();
    this.render();
    this.host.scrollTop = snap.hostScroll.top;
    this.host.scrollLeft = snap.hostScroll.left;
    for (const s of snap.scrolls) {
      const el = this.host.querySelector<HTMLElement>(s.sel);
      if (el) {
        el.scrollTop = s.top;
        el.scrollLeft = s.left;
      }
    }
    if (snap.selector) {
      const target = this.host.querySelector<HTMLElement>(snap.selector);
      if (target) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          target.focus();
        }
        if (
          target instanceof HTMLInputElement &&
          snap.selStart !== null &&
          snap.selEnd !== null &&
          (target.type === 'text' || target.type === 'search')
        ) {
          try {
            target.setSelectionRange(snap.selStart, snap.selEnd);
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  public render(): void {
    this.activeDragCleanup?.();
    this.activeDragCleanup = null;
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.layer?.destroy();
    this.layer = null;
    this.boxes.clear();
    const sel = this.selected();
    const vw = this.phone ? 844 : 1280;
    const vh = this.phone ? 390 : 720;
    this.host.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 text-xs items-start">
        <div class="lg:col-span-3 rbx-subpanel p-3 space-y-2 lg:sticky lg:top-2">
          <div class="flex items-center justify-between gap-1">
            <div class="font-bold text-sm text-rb-blue-dark">UI Elements (${this.els.length}/${GUI_LIMITS.maxElements})</div>
            <button id="gu-undo" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-rb-sm font-bold" ${this.undoStack.length > 0 ? '' : 'disabled'} title="Undo (Ctrl+Z)">Undo</button>
          </div>
          <div class="flex gap-1.5">
            <select id="gu-kind" aria-label="UI element kind" class="flex-1 rb-input">
              ${KINDS.map((k) => `<option value="${k}">${k}</option>`).join('')}
            </select>
            <button id="gu-add" type="button" class="rbx-btn-blue px-2.5 py-1 rounded text-rb-sm font-bold">+ Add</button>
          </div>
          <button id="gu-deselect" type="button" class="w-full rbx-btn-grey px-2 py-1 rounded text-rb-sm font-bold" ${this.selId ? '' : 'disabled'}>Deselect / Add at Root</button>
          <div id="gu-target-hint" class="text-rb-sm text-rb-text-3"></div>
          <div id="gu-tree" class="space-y-0.5 max-h-[460px] overflow-y-auto"></div>
        </div>
        <div class="lg:col-span-5 space-y-2 lg:sticky lg:top-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <div class="inline-flex gap-1">
                <button data-gphone="0" type="button" aria-pressed="${!this.phone}" class="px-2.5 py-1 rounded text-rb-sm font-bold ${this.phone ? 'rbx-btn-grey' : 'rbx-btn-blue'}">16:9</button>
                <button data-gphone="1" type="button" aria-pressed="${this.phone}" class="px-2.5 py-1 rounded text-rb-sm font-bold ${this.phone ? 'rbx-btn-blue' : 'rbx-btn-grey'}">Phone 19.5:9</button>
              </div>
              <button id="gu-guides-btn" type="button" aria-pressed="${this.showGuides}" class="rb-chip ${this.showGuides ? 'rb-chip-active' : ''} text-rb-sm py-1 px-2.5">HUD Guides</button>
            </div>
            <span id="gu-status" class="text-[#b91c1c] text-rb-sm text-right"></span>
          </div>
          <div class="flex flex-wrap items-center gap-1 bg-rb-surface-2 border border-rb-border-soft rounded px-2 py-1.5">
            <span class="text-rb-sm font-bold text-rb-blue-dark mr-1">Roadblocks Presets:</span>
            ${PRESETS.map(([k, lbl]) => `<button type="button" data-gpreset="${k}" class="rb-chip text-rb-sm py-0.5 px-2">+ ${lbl}</button>`).join('')}
          </div>
          <div id="gu-frame" class="relative w-full overflow-hidden bg-[#6eb2ee] ${this.phone ? 'rounded-[26px] border-[8px] border-[#1d2530]' : 'rounded border border-[#8fb0d6]'}" style="aspect-ratio: ${this.phone ? '19.5 / 9' : '16 / 9'}">
            ${this.showGuides ? `
            <div id="gu-guides" class="absolute inset-0 pointer-events-none z-0">
              <div style="position:absolute;top:0;left:0;right:0;height:8%;background:rgba(19,74,138,0.22);border-bottom:1px dashed rgba(255,255,255,0.75);display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:800;text-shadow:0 1px 2px #000">HUD Topbar</div>
              <div style="position:absolute;top:10%;right:1.5%;width:17%;height:26%;background:rgba(19,74,138,0.16);border:1px dashed rgba(255,255,255,0.7);border-radius:4px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:800;text-shadow:0 1px 2px #000">Players</div>
              <div style="position:absolute;top:10%;left:1.5%;width:22%;height:24%;background:rgba(19,74,138,0.16);border:1px dashed rgba(255,255,255,0.7);border-radius:4px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:800;text-shadow:0 1px 2px #000">Chat</div>
              <div style="position:absolute;bottom:2%;left:1.5%;width:15%;height:8%;background:rgba(19,74,138,0.16);border:1px dashed rgba(255,255,255,0.7);border-radius:4px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:800;text-shadow:0 1px 2px #000">Health</div>
              <div style="position:absolute;bottom:2%;left:50%;transform:translateX(-50%);width:32%;height:11%;background:rgba(19,74,138,0.18);border:1px dashed rgba(255,255,255,0.75);border-radius:4px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:800;text-shadow:0 1px 2px #000">Tool Hotbar</div>
            </div>` : ''}
            <div id="gu-stage" style="position:absolute;top:0;left:0;width:${vw}px;height:${vh}px;transform-origin:top left;pointer-events:none;">
              <div id="gu-preview" class="absolute inset-0 pointer-events-none rb-gui-host${this.phone ? ' is-mobile' : ''}"></div>
              <div id="gu-overlay" class="absolute inset-0 pointer-events-none"></div>
            </div>
          </div>
          <div class="text-rb-sm text-rb-text-3">Click an element to select it. Drag absolute elements to move or resize; auto-layout frames arrange children automatically.</div>
        </div>
        <div id="gu-props" class="lg:col-span-4 rbx-subpanel p-3 space-y-2.5 lg:max-h-[calc(100vh-140px)] lg:overflow-y-auto">
          ${sel ? this.propsHtml(sel) : '<div class="text-rb-text-3">Select an element in the tree or on the canvas to edit it.</div>'}
        </div>
      </div>`;
    (this.host.querySelector('#gu-status') as HTMLElement).textContent = this.status;
    const targetHint = this.host.querySelector('#gu-target-hint') as HTMLElement | null;
    if (targetHint) {
      if (!sel) {
        targetHint.textContent = 'New elements are placed at Root.';
      } else if (LEAF_KINDS.has(sel.kind)) {
        const parentEl = sel.parent ? this.els.find((x) => x.id === sel.parent) : undefined;
        targetHint.textContent = parentEl
          ? `New elements are placed as siblings inside "${parentEl.name}".`
          : `New elements are placed at Root (sibling of "${sel.name}").`;
      } else {
        targetHint.textContent = `New elements are placed inside "${sel.name}".`;
      }
    }
    this.buildTree();
    this.mountBoxes(this.host.querySelector('#gu-overlay') as HTMLElement, undefined, undefined);
    this.applyPreviewScale(vw);
    const frame = this.host.querySelector('#gu-frame') as HTMLElement | null;
    if (frame && typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.applyPreviewScale(vw));
      this.resizeObs.observe(frame);
    }
    if (sel) this.fillProps(sel);
    this.bind(sel);
    this.drawPreview();
  }

  private applyPreviewScale(vw: number): void {
    const frame = this.host.querySelector('#gu-frame') as HTMLElement | null;
    const stage = this.host.querySelector('#gu-stage') as HTMLElement | null;
    if (!frame || !stage) return;
    const scale = frame.clientWidth > 0 ? frame.clientWidth / vw : 1;
    this.previewScale = scale;
    stage.style.transform = `scale(${scale})`;
    const selOutline = Math.max(1, Math.round(2 / scale));
    const idleOutline = Math.max(1, Math.round(1 / scale));
    const handlePx = Math.round(11 / scale);
    const handleOff = Math.round(handlePx / 2);
    for (const [id, box] of this.boxes) {
      const sel = id === this.selId;
      box.style.outline = sel ? `${selOutline}px solid #ffdf33` : `${idleOutline}px dashed rgba(19,74,138,0.65)`;
      box.style.outlineOffset = `-${idleOutline}px`;
      const handle = box.querySelector<HTMLElement>('[data-ghandle]');
      if (handle) {
        handle.style.width = `${handlePx}px`;
        handle.style.height = `${handlePx}px`;
        handle.style.right = `-${handleOff}px`;
        handle.style.bottom = `-${handleOff}px`;
      }
    }
  }

  private selected(): GuiElement | undefined {
    const e = this.els.find((x) => x.id === this.selId);
    if (!e) this.selId = null;
    return e;
  }

  private select(id: string | null): void {
    this.selId = id;
    this.status = '';
    this.renderPreservingFocus();
  }

  private diagnoseRejection(next: GuiElement[]): string {
    if (next.length > GUI_LIMITS.maxElements) {
      return `Change rejected: maximum ${GUI_LIMITS.maxElements} UI elements reached.`;
    }
    const seenNames = new Set<string>();
    for (const e of next) {
      if (seenNames.has(e.name)) {
        return `Change rejected: duplicate element name "${e.name}".`;
      }
      seenNames.add(e.name);
    }
    const byId = new Map(next.map((e) => [e.id, e]));
    for (const e of next) {
      const visited = new Set<string>();
      let cur: GuiElement | undefined = e;
      while (cur) {
        if (visited.has(cur.id)) {
          return 'Change rejected: parent hierarchy cannot contain a cycle.';
        }
        visited.add(cur.id);
        if (visited.size > GUI_LIMITS.maxDepth) {
          return `Change rejected: maximum nesting depth (${GUI_LIMITS.maxDepth}) exceeded.`;
        }
        cur = cur.parent ? byId.get(cur.parent) : undefined;
      }
    }
    return 'Change rejected: invalid element name or hierarchy.';
  }

  // Validates through sanitizeGui: a dropped element means the change broke a rule (name, limit, depth).
  private commit(next: GuiElement[], undoOverride?: GuiUndoEntry | false): boolean {
    const out = sanitizeGui(next);
    if (out.length !== next.length) {
      this.status = this.diagnoseRejection(next);
      this.renderPreservingFocus();
      return false;
    }
    if (undoOverride !== false) {
      this.pushUndoSnapshot(undoOverride);
    }
    this.els = out;
    this.status = '';
    this.renderPreservingFocus();
    this.onChange(this.getElements());
    return true;
  }

  private patch(id: string, p: Partial<GuiElement>): void {
    this.commit(this.els.map((e) => (e.id === id ? { ...e, ...p } : e)));
  }

  private drawPreview(): void {
    this.layer?.destroy();
    const host = this.host.querySelector('#gu-preview') as HTMLElement | null;
    this.layer = host ? new GameGuiLayer(host, this.els, () => {}) : null;
  }

  private buildTree(): void {
    const tree = this.host.querySelector('#gu-tree') as HTMLElement;
    if (this.els.length === 0) { tree.textContent = 'No elements yet.'; return; }
    const visit = (parent: string | undefined, depth: number): void => {
      for (const e of this.els) {
        if (e.parent !== parent) continue;
        const row = document.createElement('button');
        row.type = 'button';
        row.dataset.gsel = e.id;
        row.className = `w-full flex items-center justify-between gap-2 py-1 pr-2 rounded text-left cursor-pointer ${e.id === this.selId ? 'bg-[#dbeafe]' : 'hover:bg-[#f4f7fb]'}`;
        row.style.paddingLeft = `${6 + depth * 14}px`;
        const name = document.createElement('span');
        name.className = 'font-bold text-[#16202c] truncate';
        name.textContent = e.name;
        const meta = document.createElement('span');
        meta.className = 'text-rb-sm text-rb-text-3 shrink-0';
        meta.textContent = `${e.kind}${e.template ? ' · template' : ''}${e.visible ? '' : ' · hidden'}`;
        row.append(name, meta);
        row.addEventListener('click', () => this.select(e.id));
        tree.append(row);
        visit(e.id, depth + 1);
      }
    };
    visit(undefined, 0);
  }

  // Transparent boxes mirror the tree (nested, positioned with the preview's anchorStyle) so pointer
  // hits resolve to the element. Template subtrees are not drawn by the layer, so they get no box.
  private mountBoxes(root: HTMLElement, parent: string | undefined, parentDef: GuiElement | undefined): void {
    const scale = this.previewScale > 0 ? this.previewScale : 1;
    const selOutline = Math.max(1, Math.round(2 / scale));
    const idleOutline = Math.max(1, Math.round(1 / scale));
    const handlePx = Math.round(11 / scale);
    const handleOff = Math.round(handlePx / 2);
    for (const e of this.els) {
      if (e.parent !== parent || e.template) continue;
      const sel = e.id === this.selId;
      const inFlow = hasAutoLayout(parentDef);
      const box = document.createElement('div');
      box.dataset.gbox = e.id;
      Object.assign(
        box.style,
        inFlow ? flowChildStyle(e, parentDef!) : anchorStyle(e),
        layoutContainerStyle(e),
        {
          pointerEvents: 'auto', boxSizing: 'border-box', cursor: inFlow ? 'pointer' : 'move',
          opacity: e.visible ? '1' : '0.45',
          outline: sel ? `${selOutline}px solid #ffdf33` : `${idleOutline}px dashed rgba(19,74,138,0.65)`,
          outlineOffset: `-${idleOutline}px`,
        },
      );
      box.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        if (inFlow) { this.select(e.id); return; }
        this.startDrag(ev, e.id, 'move');
      });
      if (sel && !inFlow) {
        const handle = document.createElement('div');
        handle.dataset.ghandle = '1';
        Object.assign(handle.style, {
          position: 'absolute', right: `-${handleOff}px`, bottom: `-${handleOff}px`, width: `${handlePx}px`, height: `${handlePx}px`,
          background: '#196ec7', border: '1px solid #fff', cursor: 'nwse-resize', pointerEvents: 'auto',
        });
        handle.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); this.startDrag(ev, e.id, 'resize'); });
        box.append(handle);
      }
      root.append(box);
      this.boxes.set(e.id, box);
      this.mountBoxes(box, e.id, e);
    }
  }

  // Pointer deltas become % of the parent box. Only the dragged box and the preview are updated live;
  // the full editor re-renders once on pointer up.
  private startDrag(ev: PointerEvent, id: string, mode: 'move' | 'resize'): void {
    const start = this.els.find((e) => e.id === id);
    const parentBox = this.boxes.get(id)?.parentElement;
    if (ev.button !== 0 || !start || !parentBox) return;
    const pr = parentBox.getBoundingClientRect();
    if (pr.width === 0 || pr.height === 0) return;
    this.activeDragCleanup?.();
    this.activeDragCleanup = null;
    if (this.selId !== id) this.select(id);
    const preDragSnapshot: GuiUndoEntry = { els: this.cloneElements(this.els), selId: this.selId };
    const sx = ev.clientX;
    const sy = ev.clientY;
    const scale = this.previewScale > 0 ? this.previewScale : 1;
    const startBox = this.boxes.get(id);
    const startBoxRect = startBox && typeof startBox.getBoundingClientRect === 'function' ? startBox.getBoundingClientRect() : null;
    const startBoxW = startBoxRect && startBoxRect.width > 0 ? startBoxRect.width / scale : start.ow;
    const startBoxH = startBoxRect && startBoxRect.height > 0 ? startBoxRect.height / scale : start.oh;
    let moved = false;
    const onMove = (m: PointerEvent) => {
      if (!moved && Math.abs(m.clientX - sx) + Math.abs(m.clientY - sy) < 3) return;
      moved = true;
      const dx = ((m.clientX - sx) / pr.width) * 100;
      const dy = ((m.clientY - sy) / pr.height) * 100;
      const dxPx = (m.clientX - sx) / scale;
      const dyPx = (m.clientY - sy) / scale;
      let p: Partial<GuiElement>;
      if (mode === 'move') {
        p = { x: start.x + dx, y: start.y + dy };
      } else {
        const useOw = start.w === 0 && start.ow > 0;
        const useOh = start.h === 0 && (start.oh > 0 || useOw);
        const ax = start.anchor === 'tr' || start.anchor === 'r' || start.anchor === 'br'
          ? 1
          : start.anchor === 't' || start.anchor === 'c' || start.anchor === 'b'
            ? 0.5
            : 0;
        const ay = start.anchor === 'bl' || start.anchor === 'b' || start.anchor === 'br'
          ? 1
          : start.anchor === 'l' || start.anchor === 'c' || start.anchor === 'r'
            ? 0.5
            : 0;
        p = {};
        if (useOw) {
          const baseOw = start.ow || startBoxW;
          const nextOw = Math.max(8, Math.round(baseOw + dxPx));
          p.ow = nextOw;
          if (ax !== 0) p.ox = Math.round(start.ox + (nextOw - baseOw) * ax);
        } else {
          const nextW = Math.max(1, start.w + dx);
          p.w = nextW;
          if (ax !== 0) p.x = start.x + (nextW - start.w) * ax;
        }
        if (useOh) {
          const baseOh = start.oh || startBoxH;
          const nextOh = Math.max(8, Math.round(baseOh + dyPx));
          p.oh = nextOh;
          if (ay !== 0) p.oy = Math.round(start.oy + (nextOh - baseOh) * ay);
        } else {
          const nextH = Math.max(1, start.h + dy);
          p.h = nextH;
          if (ay !== 0) p.y = start.y + (nextH - start.h) * ay;
        }
      }
      this.els = sanitizeGui(this.els.map((e) => (e.id === id ? { ...e, ...p } : e)));
      const live = this.els.find((e) => e.id === id);
      const box = this.boxes.get(id);
      if (live && box) Object.assign(box.style, anchorStyle(live));
      this.drawPreview();
    };
    const cleanup = (rollback = true) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onFinish);
      window.removeEventListener('pointercancel', onFinish);
      if (this.activeDragCleanup === cleanup) this.activeDragCleanup = null;
      if (rollback && moved) {
        moved = false;
        this.els = sanitizeGui(this.cloneElements(preDragSnapshot.els));
      }
    };
    const onFinish = () => {
      const didMove = moved;
      cleanup(false);
      if (didMove) this.commit(this.els, preDragSnapshot);
    };
    this.activeDragCleanup = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onFinish);
    window.addEventListener('pointercancel', onFinish);
  }

  private propsHtml(e: GuiElement): string {
    const numFields: [keyof GuiElement, string][] = [...NUM_FIELDS];
    if (e.kind === 'bar') numFields.push(['barValue', 'Bar value 0..1']);
    if (e.kind === 'grid') numFields.push(['gridCols', 'Columns'], ['cellW', 'Cell width px'], ['cellH', 'Cell height px']);
    const num = ([f, label]: [keyof GuiElement, string]) =>
      `<label class="block text-rb-sm font-bold text-[#354354]">${label}<input type="number" step="any" data-f="${f}" data-num="1" class="mt-0.5 w-full rb-input px-1.5 py-0.5 font-mono" /></label>`;
    const anchors = ANCHORS.map((a) => `<button type="button" data-ganchor="${a}" aria-label="Anchor ${ANCHOR_TIP[a]}" aria-pressed="${a === e.anchor}" title="${ANCHOR_TIP[a]}" class="h-7 rounded text-rb-sm font-bold ${a === e.anchor ? 'rbx-btn-blue' : 'rbx-btn-grey'}">${a}</button>`).join('');
    const colors = COLOR_FIELDS.map(([f, label]) => `
      <div>
        <div class="font-bold text-[#354354] mb-0.5">${label}</div>
        <div class="flex flex-wrap items-center gap-1">
          ${GUI_PALETTE.map((c) => `<button type="button" data-gcolor="${f}" data-v="${c}" aria-label="${label} ${c}" title="${c}" style="background:${c}" class="w-4 h-4 rounded-xs border border-black/30 focus-visible:outline-2 focus-visible:outline-[#196ec7]"></button>`).join('')}
          <button type="button" data-gclear="${f}" aria-label="Clear ${label}" class="rbx-btn-grey text-rb-sm px-1.5 py-0.5 rounded">none</button>
          <input type="text" data-f="${f}" data-hex="1" maxlength="9" placeholder="#rrggbb[aa]" aria-label="${label} hex value" class="w-28 rb-input px-1.5 py-0.5 font-mono" />
        </div>
      </div>`).join('');
    const styleField = `
      <label class="block font-bold text-[#354354]">Roadblocks Style
        <select data-f="style" class="mt-0.5 w-full rb-input">
          <option value="">Flat / Default</option>
          ${STYLES.map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('')}
        </select></label>`;
    const layoutFields = e.kind === 'frame' ? `
      <div class="p-2 rounded bg-rb-surface-2 border border-rb-border-soft space-y-1.5">
        <div class="font-bold text-rb-sm text-rb-blue-dark">Auto-Layout</div>
        <div class="grid grid-cols-2 gap-2">
          <label class="block text-rb-sm font-bold text-[#354354]">Layout
            <select data-f="layout" class="mt-0.5 w-full rb-input px-1.5 py-0.5">
              ${LAYOUTS.map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('')}
            </select></label>
          <label class="block text-rb-sm font-bold text-[#354354]">Align
            <select data-f="align" class="mt-0.5 w-full rb-input px-1.5 py-0.5">
              <option value="">auto</option>
              ${ALIGNS.map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('')}
            </select></label>
          <label class="block text-rb-sm font-bold text-[#354354]">Padding px<input type="number" step="1" min="0" max="48" data-f="pad" data-num="1" class="mt-0.5 w-full rb-input px-1.5 py-0.5 font-mono" /></label>
          <label class="block text-rb-sm font-bold text-[#354354]">Gap px<input type="number" step="1" min="0" max="48" data-f="gap" data-num="1" class="mt-0.5 w-full rb-input px-1.5 py-0.5 font-mono" /></label>
          ${e.layout === 'grid' ? `<label class="col-span-2 block text-rb-sm font-bold text-[#354354]">Grid columns (1..6)<input type="number" step="1" min="1" max="6" data-f="layoutCols" data-num="1" class="mt-0.5 w-full rb-input px-1.5 py-0.5 font-mono" /></label>` : ''}
        </div>
      </div>` : '';
    const textFields = e.kind === 'text' || e.kind === 'button' ? `
      <label class="block font-bold text-[#354354]">Text<input type="text" data-f="text" maxlength="${GUI_LIMITS.maxText}" class="mt-0.5 w-full rb-input" /></label>
      <div class="grid grid-cols-3 gap-2">
        <label class="block text-rb-sm font-bold text-[#354354]">Font size
          <select data-f="fontSize" class="mt-0.5 w-full rb-input px-1.5 py-0.5">
            <option value="">default</option><option value="sm">sm</option><option value="md">md</option><option value="lg">lg</option><option value="xl">xl</option>
          </select></label>
        <label class="block text-rb-sm font-bold text-[#354354]">Text align
          <select data-f="textAlign" class="mt-0.5 w-full rb-input px-1.5 py-0.5">
            <option value="">center</option>
            ${TEXT_ALIGNS.map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('')}
          </select></label>
        <label class="block text-rb-sm font-bold text-[#354354]">Padding px<input type="number" step="1" min="0" max="48" data-f="pad" data-num="1" class="mt-0.5 w-full rb-input px-1.5 py-0.5 font-mono" /></label>
      </div>
      <label class="flex items-center gap-1.5 font-bold text-[#243040]"><input type="checkbox" data-f="wrap" /> Wrap long text (multi-line)</label>` : '';
    const hotkey = e.kind === 'button' ? `
      <label class="block font-bold text-[#354354]">Hotkey (one letter or digit)<input type="text" data-f="key" class="mt-0.5 w-full rb-input font-mono" /></label>
      <div id="gu-keyerr" class="text-[#b91c1c] text-rb-sm"></div>` : '';
    const grid = e.kind === 'grid' ? `
      <label class="block font-bold text-[#354354]">Cell template (child with "template" checked)
        <select id="gu-tpl" class="mt-0.5 w-full rb-input"></select></label>` : '';
    const iconSection = ICON_UNUSED_KINDS.has(e.kind) ? '' : `
      <div id="gu-icon">
        <div class="font-bold text-[#354354] mb-1">Icon</div>
        <input id="gu-iq" type="search" placeholder="Search icons" aria-label="Search icons" class="mb-1.5 w-full rb-input" />
        <div id="gu-icons" class="max-h-44 overflow-y-auto space-y-1.5"></div>
      </div>`;
    return `
      <div class="font-bold text-sm text-rb-blue-dark">Properties</div>
      <label class="block font-bold text-[#354354]">Name<input type="text" data-f="name" maxlength="${GUI_LIMITS.maxName}" class="mt-0.5 w-full rb-input" /></label>
      <div class="grid grid-cols-2 gap-2">
        <label class="block font-bold text-[#354354]">Kind
          <select data-f="kind" class="mt-0.5 w-full rb-input">${KINDS.map((k) => `<option value="${k}">${k}</option>`).join('')}</select></label>
        <label class="block font-bold text-[#354354]">Parent<select id="gu-parent" class="mt-0.5 w-full rb-input"></select></label>
      </div>
      ${styleField}
      <div class="flex items-center gap-3 font-bold text-[#243040]">
        <label class="flex items-center gap-1"><input type="checkbox" data-f="visible" /> Visible</label>
        <label class="flex items-center gap-1" title="Drawn only as a grid cell, not directly"><input type="checkbox" data-f="template" /> Grid template</label>
      </div>
      ${layoutFields}
      <div class="grid grid-cols-[auto_1fr] gap-3 items-start">
        <div><div class="font-bold text-[#354354] mb-1">Anchor</div><div class="grid grid-cols-3 gap-1 w-24">${anchors}</div></div>
        <div class="grid grid-cols-2 gap-2">${numFields.map(num).join('')}</div>
      </div>
      ${colors}
      ${textFields}
      ${hotkey}
      ${grid}
      ${iconSection}
      <button id="gu-del" type="button" class="w-full rbx-btn-red px-2.5 py-1.5 rounded text-xs font-bold">Delete element and its children</button>`;
  }

  // Fills inputs by .value / .checked and rebuilds the parent and template selects from element names.
  private fillProps(e: GuiElement): void {
    const props = this.host.querySelector('#gu-props') as HTMLElement;
    props.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-f]').forEach((inp) => {
      const v = (e as unknown as Record<string, unknown>)[inp.dataset.f!];
      if (inp instanceof HTMLInputElement && inp.type === 'checkbox') inp.checked = v === true;
      else inp.value = typeof v === 'number' ? String(Math.round(v * 100) / 100) : typeof v === 'string' ? v : (inp.dataset.f === 'layout' ? 'none' : '');
    });
    const parent = props.querySelector('#gu-parent') as HTMLSelectElement;
    const blocked = subtreeIds(this.els, e.id);
    addOption(parent, '', '(none)');
    for (const o of this.els) if (!blocked.has(o.id)) addOption(parent, o.id, o.name);
    parent.value = e.parent ?? '';
    const tpl = props.querySelector('#gu-tpl') as HTMLSelectElement | null;
    if (tpl) {
      addOption(tpl, '', '(none)');
      for (const c of this.els) if (c.parent === e.id && c.template) addOption(tpl, c.name, c.name);
      tpl.value = e.gridTemplate ?? '';
    }
    const iq = props.querySelector<HTMLInputElement>('#gu-iq');
    if (iq) iq.value = this.iconQuery;
    this.renderIcons(e);
  }

  private renderIcons(e: GuiElement): void {
    const box = this.host.querySelector('#gu-icons') as HTMLElement | null;
    if (!box) return;
    const q = this.iconQuery.trim().toLowerCase();
    const cell = (name: string) => `<button type="button" data-gicon="${name}" title="${name}" aria-label="Icon ${name}" aria-pressed="${name === e.icon}" class="w-7 h-7 rounded border flex items-center justify-center focus-visible:outline-2 focus-visible:outline-[#196ec7] ${name === e.icon ? 'border-rb-blue bg-[#dbeafe]' : 'border-[#c3cbd6] bg-white hover:bg-[#f4f7fb]'}">${gameIconSvg(name as GameIconName, 'w-4 h-4')}</button>`;
    const listed = new Set<string>(Object.values(GAME_ICON_CATEGORIES).flat());
    const groups: [string, string[]][] = [...Object.entries(GAME_ICON_CATEGORIES), ['other', GAME_ICON_NAMES.filter((n) => !listed.has(n))]];
    const body = groups.map(([cat, names]) => {
      const hits = names.filter((n) => !q || n.toLowerCase().includes(q) || cat.includes(q));
      return hits.length ? `<div><div class="text-rb-sm font-bold text-rb-text-3 mb-0.5">${cat}</div><div class="flex flex-wrap gap-1">${hits.map(cell).join('')}</div></div>` : '';
    }).join('');
    box.innerHTML = `<button type="button" data-gicon="" class="mb-1 rbx-btn-grey px-2 py-0.5 rounded text-rb-sm font-bold">No icon</button>${body || '<div class="text-rb-text-3">No icons match.</div>'}`;
  }

  private bind(sel: GuiElement | undefined): void {
    const $ = (s: string) => this.host.querySelector(s) as HTMLElement | null;
    $('#gu-undo')?.addEventListener('click', () => {
      if (this.undo()) {
        this.onToast?.('Undid last UI change.');
      }
    });
    $('#gu-deselect')?.addEventListener('click', () => this.select(null));
    $('#gu-add')?.addEventListener('click', () => {
      const kind = ($('#gu-kind') as HTMLSelectElement).value as GuiKind;
      const prev: GuiUndoEntry = { els: this.cloneElements(this.els), selId: this.selId };
      const curSel = this.selected();
      const targetParent = curSel
        ? (LEAF_KINDS.has(curSel.kind) ? curSel.parent : curSel.id)
        : undefined;
      const el = newElement(this.els, kind, targetParent);
      this.selId = el.id;
      if (!this.commit([...this.els, el], prev)) {
        this.selId = prev.selId;
        this.renderPreservingFocus();
      }
    });
    this.host.querySelectorAll<HTMLElement>('[data-gphone]').forEach((b) => {
      b.addEventListener('click', () => { this.phone = b.dataset.gphone === '1'; this.renderPreservingFocus(); });
    });
    $('#gu-guides-btn')?.addEventListener('click', () => { this.showGuides = !this.showGuides; this.renderPreservingFocus(); });
    this.host.querySelectorAll<HTMLElement>('[data-gpreset]').forEach((b) => {
      b.addEventListener('click', () => {
        const prev: GuiUndoEntry = { els: this.cloneElements(this.els), selId: this.selId };
        const added = buildGuiPreset(this.els, b.dataset.gpreset as GuiPresetKind);
        if (added.length) this.selId = added[0].id;
        if (!this.commit([...this.els, ...added], prev)) {
          this.selId = prev.selId;
          this.renderPreservingFocus();
        }
      });
    });
    $('#gu-frame')?.addEventListener('pointerdown', (ev) => { if (ev.target === ev.currentTarget) this.select(null); });
    if (!sel) return;
    const id = sel.id;
    this.host.querySelectorAll<HTMLElement>('[data-ganchor]').forEach((b) => {
      b.addEventListener('click', () => this.patch(id, { anchor: b.dataset.ganchor as GuiAnchor }));
    });
    this.host.querySelectorAll<HTMLElement>('[data-gcolor]').forEach((b) => {
      b.addEventListener('click', () => this.patch(id, { [b.dataset.gcolor!]: b.dataset.v } as Partial<GuiElement>));
    });
    this.host.querySelectorAll<HTMLElement>('[data-gclear]').forEach((b) => {
      b.addEventListener('click', () => this.patch(id, { [b.dataset.gclear!]: undefined } as Partial<GuiElement>));
    });
    this.host.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#gu-props [data-f]').forEach((inp) => {
      inp.addEventListener('change', () => this.onField(id, inp));
    });
    $('#gu-parent')?.addEventListener('change', (e) => this.patch(id, { parent: (e.target as HTMLSelectElement).value || undefined }));
    $('#gu-tpl')?.addEventListener('change', (e) => this.patch(id, { gridTemplate: (e.target as HTMLSelectElement).value || undefined }));
    $('#gu-iq')?.addEventListener('input', (e) => {
      this.iconQuery = (e.target as HTMLInputElement).value;
      this.renderIcons(sel);
    });
    $('#gu-icons')?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-gicon]');
      if (b) this.patch(id, { icon: (b.dataset.gicon || undefined) as GameIconName | undefined });
    });
    $('#gu-del')?.addEventListener('click', async () => {
      const drop = subtreeIds(this.els, id);
      const childCount = drop.size - 1;
      const msg = childCount > 0
        ? `Delete "${sel.name}" and its ${childCount} child element${childCount === 1 ? '' : 's'}?`
        : `Delete "${sel.name}"?`;
      const ok = await rbConfirm('Delete UI Element', msg, 'Delete', true);
      if (!ok || this.destroyed || !this.host.isConnected) return;
      const liveSel = this.els.find((e) => e.id === id);
      if (!liveSel) return;
      const liveDrop = subtreeIds(this.els, id);
      const prev: GuiUndoEntry = { els: this.cloneElements(this.els), selId: this.selId };
      this.selId = null;
      if (this.commit(this.els.filter((e) => !liveDrop.has(e.id)), prev)) {
        this.onToast?.(`Deleted "${liveSel.name}".`);
      } else {
        this.selId = prev.selId;
        this.renderPreservingFocus();
      }
    });
  }

  // Invalid input is refused here (hotkey message, or the field re-renders from the stored value).
  private onField(id: string, inp: HTMLInputElement | HTMLSelectElement): void {
    const f = inp.dataset.f as keyof GuiElement;
    const raw = inp.value;
    if (f === 'name') {
      const name = raw.trim();
      if (name) this.commit(renameElement(this.els, id, name.slice(0, GUI_LIMITS.maxName)));
      else this.renderPreservingFocus();
      return;
    }
    if (inp instanceof HTMLInputElement && inp.type === 'checkbox') {
      this.patch(id, { [f]: inp.checked } as Partial<GuiElement>);
      return;
    }
    if (inp.dataset.hex !== undefined) {
      const v = raw.trim();
      if (v === '' || HEX.test(v)) this.patch(id, { [f]: v || undefined } as Partial<GuiElement>);
      else { this.status = 'Colors use #rrggbb or #rrggbbaa.'; this.renderPreservingFocus(); }
      return;
    }
    if (inp.dataset.num !== undefined) {
      const n = Number(raw);
      if (raw.trim() !== '' && Number.isFinite(n)) this.patch(id, { [f]: n } as Partial<GuiElement>);
      else this.renderPreservingFocus();
      return;
    }
    if (f === 'key') {
      const v = raw.trim();
      const err = hotkeyError(v);
      if (err) { (this.host.querySelector('#gu-keyerr') as HTMLElement).textContent = err; return; }
      this.patch(id, { key: v ? v.toUpperCase() : undefined });
      return;
    }
    if (f === 'kind') { this.patch(id, { kind: raw as GuiKind }); return; }
    if (f === 'fontSize') { this.patch(id, { fontSize: (raw || undefined) as GuiFontSize | undefined }); return; }
    if (f === 'style') { this.patch(id, { style: (raw || undefined) as GuiStyle | undefined }); return; }
    if (f === 'layout') { this.patch(id, { layout: (!raw || raw === 'none') ? undefined : raw as GuiLayout }); return; }
    if (f === 'align') { this.patch(id, { align: (raw || undefined) as GuiAlign | undefined }); return; }
    if (f === 'textAlign') { this.patch(id, { textAlign: (raw || undefined) as GuiTextAlign | undefined }); return; }
    this.patch(id, { [f]: raw } as Partial<GuiElement>);
  }
}
