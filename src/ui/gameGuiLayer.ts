// Creator GUI as a DOM overlay above the 3D canvas. Built once from the element defs; ops and
// snapshots touch only the affected nodes. Text is set via textContent; icons come only from the
// trusted gameIconSvg registry. Only buttons and grid cells take pointer events.
import { gameIconSvg, isGameIcon } from './gameIcons';
import { GUI_LIMITS, type GuiAnchor, type GuiElement, type GuiOp, type GuiResolved } from '../engine/gui';

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const H_MODE: Record<GuiAnchor, 'L' | 'R' | 'C'> = { tl: 'L', l: 'L', bl: 'L', tr: 'R', r: 'R', br: 'R', t: 'C', c: 'C', b: 'C' };
const V_MODE: Record<GuiAnchor, 'T' | 'B' | 'M'> = { tl: 'T', t: 'T', tr: 'T', l: 'M', c: 'M', r: 'M', bl: 'B', b: 'B', br: 'B' };
const ALIGN_CSS: Record<string, string> = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' };
const JUSTIFY_CSS: Record<string, string> = { left: 'flex-start', center: 'center', right: 'flex-end' };

export const hasAutoLayout = (el: GuiElement | undefined): boolean =>
  el?.kind === 'frame' && el.layout !== undefined && el.layout !== 'none';

// Position of an element inside its parent box: the anchor point sits at (x% + ox, y% + oy).
export function anchorStyle(el: GuiElement): Record<string, string> {
  const hx = H_MODE[el.anchor] ?? 'L';
  const vy = V_MODE[el.anchor] ?? 'T';
  const autoH = hasAutoLayout(el) && el.h === 0 && el.oh === 0;
  const s: Record<string, string> = {
    position: 'absolute',
    width: `calc(${el.w}% + ${el.ow}px)`,
    height: autoH ? 'auto' : `calc(${el.h}% + ${el.oh}px)`,
    zIndex: String(el.z),
  };
  if (hx === 'R') s.right = `calc(${100 - el.x}% - ${el.ox}px)`;
  else s.left = `calc(${el.x}% + ${el.ox}px)`;
  if (vy === 'B') s.bottom = `calc(${100 - el.y}% - ${el.oy}px)`;
  else s.top = `calc(${el.y}% + ${el.oy}px)`;
  if (hx === 'C' || vy === 'M') s.transform = `translate(${hx === 'C' ? '-50%' : '0'}, ${vy === 'M' ? '-50%' : '0'})`;
  return s;
}

// Flex/Grid container styles shared by GameGuiLayer and Studio GuiEditor overlay boxes.
export function layoutContainerStyle(el: GuiElement): Record<string, string> {
  if (!hasAutoLayout(el)) return {};
  const pad = el.pad !== undefined ? `${el.pad}px` : '0px';
  const gap = el.gap !== undefined ? `${el.gap}px` : '0px';
  if (el.layout === 'grid') {
    return {
      display: 'grid',
      gridTemplateColumns: `repeat(${el.layoutCols ?? 2}, minmax(0, 1fr))`,
      gap,
      padding: pad,
      alignItems: ALIGN_CSS[el.align ?? 'stretch'] ?? 'stretch',
      boxSizing: 'border-box',
    };
  }
  return {
    display: 'flex',
    flexDirection: el.layout === 'row' ? 'row' : 'column',
    gap,
    padding: pad,
    alignItems: ALIGN_CSS[el.align ?? (el.layout === 'row' ? 'center' : 'stretch')] ?? 'stretch',
    boxSizing: 'border-box',
  };
}

// Relative flow styles for children of an auto-layout frame.
export function flowChildStyle(el: GuiElement, parent: GuiElement): Record<string, string> {
  const s: Record<string, string> = {
    position: 'relative',
    zIndex: String(el.z),
    minWidth: '0',
    boxSizing: 'border-box',
  };
  const explicitW = el.w !== 0 || el.ow !== 0;
  const explicitH = el.h !== 0 || el.oh !== 0;
  const dim = (pct: number, px: number) => (pct === 0 ? `${px}px` : px === 0 ? `${pct}%` : `calc(${pct}% + ${px}px)`);
  if (explicitW) {
    s.width = dim(el.w, el.ow);
    if (parent.layout === 'row') s.flex = '0 0 auto';
  } else if (parent.layout === 'row') {
    s.flex = el.kind === 'icon' ? '0 0 auto' : '1 1 0';
  } else if (parent.layout === 'grid' || !parent.align || parent.align === 'stretch') {
    s.width = '100%';
  } else {
    s.width = 'auto';
  }
  s.height = explicitH ? dim(el.h, el.oh) : 'auto';
  return s;
}

// Hotkey letter or digit for a physical key code; the game binds by e.code, so layouts like AZERTY agree.
export function hotkeyOf(code: string): string | null {
  const m = /^Key([A-Z])$/.exec(code) ?? /^Digit([0-9])$/.exec(code);
  return m ? m[1] : null;
}

// True when keystrokes belong to a text field, so hotkeys must not fire.
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!t || typeof t !== 'object') return false;
  const o = t as { tagName?: unknown; isContentEditable?: unknown };
  if (o.isContentEditable === true) return true;
  const tag = typeof o.tagName === 'string' ? o.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

interface Cell { el: HTMLElement; icon: HTMLElement | null; text: HTMLElement | null }
interface Grid { inner: HTMLElement; cells: Map<string, Cell>; tpl: GuiElement | null }
interface Entry {
  def: GuiElement; parentDef?: GuiElement; el: HTMLElement; label: HTMLElement; icon: HTMLElement; text: HTMLElement;
  fill: HTMLElement | null; visible: boolean; grid: Grid | null;
  x: number; y: number; w: number; h: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const clamp100 = (v: number) => Math.min(100, Math.max(0, v));
// Grid item from an op or snapshot: every field type-checked before it reaches the DOM.
const validItem = (o: unknown): o is { id: string; icon: string; text: string } => {
  if (typeof o !== 'object' || o === null) return false;
  const r = o as Record<string, unknown>;
  return typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 48
    && typeof r.icon === 'string' && typeof r.text === 'string';
};

function setIconEl(holder: HTMLElement | null, name: string): void {
  if (!holder) return;
  if (isGameIcon(name)) {
    holder.innerHTML = gameIconSvg(name, 'w-full h-full');
    holder.style.display = 'inline-flex';
  } else {
    holder.textContent = '';
    holder.style.display = 'none';
  }
}

function setTextEl(holder: HTMLElement | null, text: string): void {
  if (!holder) return;
  holder.textContent = text;
  holder.style.display = text ? '' : 'none';
}

function stopPointer(e: Event): void {
  e.stopPropagation();
}

export class GameGuiLayer {
  private readonly host: HTMLElement;
  private readonly defs: GuiElement[];
  private readonly onClick: (name: string, itemId?: string) => void;
  private readonly byName = new Map<string, Entry>();
  private readonly byId = new Map<string, Entry>();
  private readonly hotkeys = new Map<string, Entry[]>();
  private readonly kids = new Map<string, GuiElement[]>();
  private readonly onKey = (e: KeyboardEvent) => this.handleKey(e);
  private readonly canHotkey: (() => boolean) | undefined;
  private destroyed = false;

  constructor(host: HTMLElement, defs: GuiElement[], onClick: (name: string, itemId?: string) => void, canHotkey?: () => boolean) {
    this.host = host;
    const cls = (this.host.className || '').split(/\s+/).filter(Boolean);
    if (!cls.includes('rb-gui-host')) this.host.className = [...cls, 'rb-gui-host'].join(' ');
    this.defs = defs;
    this.onClick = onClick;
    this.canHotkey = canHotkey;
    for (const d of defs) {
      if (d.parent === undefined) continue;
      const list = this.kids.get(d.parent);
      if (list) list.push(d);
      else this.kids.set(d.parent, [d]);
    }
    this.buildAll();
    window.addEventListener('keydown', this.onKey);
  }

  // Client contract: back to the defs on welcome / (re)join; snapshots and ops merge on top.
  reset(): void {
    if (this.destroyed) return;
    this.buildAll();
  }

  applyOp(op: GuiOp): void {
    if (this.destroyed || typeof op !== 'object' || op === null) return;
    const o = op as unknown as Record<string, unknown>;
    if (typeof o.n !== 'string') return;
    const entry = this.byName.get(o.n);
    if (!entry) return;
    switch (o.t) {
      case 'text':
        if (typeof o.v === 'string') this.setText(entry, o.v);
        break;
      case 'vis':
        if (o.v === 'show' || o.v === 'hide' || o.v === 'toggle') {
          this.setVisible(entry, o.v === 'toggle' ? !entry.visible : o.v === 'show');
        }
        break;
      case 'bar':
        if (typeof o.v === 'number') this.setBar(entry, o.v);
        break;
      case 'color':
        if (typeof o.part === 'string' && typeof o.v === 'string') this.setColor(entry, o.part, o.v);
        break;
      case 'icon':
        if (typeof o.v === 'string') this.setIcon(entry, o.v);
        break;
      case 'move':
        this.setBounds(
          entry,
          typeof o.x === 'number' ? o.x : undefined,
          typeof o.y === 'number' ? o.y : undefined,
          typeof o.w === 'number' ? o.w : undefined,
          typeof o.h === 'number' ? o.h : undefined,
        );
        break;
      case 'gridAdd':
        if (validItem(o)) this.gridAdd(entry, o.id, o.icon, o.text);
        break;
      case 'gridRemove':
        if (typeof o.id === 'string') this.gridRemove(entry, o.id);
        break;
      case 'gridClear':
        this.gridClear(entry);
        break;
    }
  }

  applySnapshot(s: Record<string, GuiResolved>): void {
    if (this.destroyed || typeof s !== 'object' || s === null) return;
    for (const name of Object.keys(s)) {
      const entry = this.byName.get(name);
      const r = s[name] as unknown;
      if (!entry || typeof r !== 'object' || r === null) continue;
      const g = r as Record<string, unknown>;
      if (typeof g.text === 'string') this.setText(entry, g.text);
      if (typeof g.visible === 'boolean') this.setVisible(entry, g.visible);
      if (typeof g.bar === 'number') this.setBar(entry, g.bar);
      if (typeof g.bg === 'string') this.setColor(entry, 'bg', g.bg);
      if (typeof g.textColor === 'string') this.setColor(entry, 'text', g.textColor);
      if (typeof g.border === 'string') this.setColor(entry, 'border', g.border);
      if (typeof g.barColor === 'string') this.setColor(entry, 'bar', g.barColor);
      if (typeof g.icon === 'string') this.setIcon(entry, g.icon);
      if (typeof g.x === 'number' || typeof g.y === 'number' || typeof g.w === 'number' || typeof g.h === 'number') {
        this.setBounds(
          entry,
          typeof g.x === 'number' ? g.x : undefined,
          typeof g.y === 'number' ? g.y : undefined,
          typeof g.w === 'number' ? g.w : undefined,
          typeof g.h === 'number' ? g.h : undefined,
        );
      }
      if (Array.isArray(g.items) && entry.grid) {
        this.gridClear(entry);
        for (const it of g.items as unknown[]) {
          if (validItem(it)) this.gridAdd(entry, it.id, it.icon, it.text);
        }
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('keydown', this.onKey);
    this.host.replaceChildren();
    this.byName.clear();
    this.byId.clear();
    this.hotkeys.clear();
  }

  private buildAll(): void {
    this.host.replaceChildren();
    this.byName.clear();
    this.byId.clear();
    this.hotkeys.clear();
    for (const d of this.defs) {
      if (d.parent === undefined && !d.template) this.build(d, this.host, null, true, undefined);
    }
  }

  // Template subtrees are never rendered directly; grid cells clone them with register=false.
  private build(def: GuiElement, parentEl: HTMLElement, out: Entry[] | null, register: boolean, parentDef?: GuiElement): Entry {
    const el = document.createElement('div');
    const classes = ['rb-gui-el'];
    if (register && def.parent === undefined) classes.push('rb-gui-root');
    if (def.style && def.style !== 'flat') classes.push(`rb-gui-style-${def.style}`);
    if (def.kind === 'button') { classes.push('rb-gui-btn'); if (def.key) classes.push('rb-gui-has-kbd'); }
    el.className = classes.join(' ');
    const pos = hasAutoLayout(parentDef) ? flowChildStyle(def, parentDef!) : anchorStyle(def);
    Object.assign(el.style, pos, layoutContainerStyle(def));
    const lbl = this.makeLabel();
    const entry: Entry = {
      def, parentDef, el, label: lbl.wrap, icon: lbl.icon, text: lbl.text, fill: null, visible: def.visible, grid: null,
      x: def.x, y: def.y, w: def.w, h: def.h,
    };
    if (def.kind === 'bar') {
      entry.fill = document.createElement('div');
      entry.fill.className = 'rb-gui-bar-fill';
      entry.fill.style.cssText = 'position:absolute;left:0;top:0;height:100%;width:0%;';
      el.appendChild(entry.fill);
      if (def.style === 'classic-bar') {
        const gloss = document.createElement('div');
        gloss.className = 'rb-gui-bar-gloss';
        el.appendChild(gloss);
      }
    }
    if (def.kind !== 'grid' && !hasAutoLayout(def)) el.appendChild(lbl.wrap);
    if (def.kind === 'button' && def.key) {
      const kbd = document.createElement('kbd');
      kbd.className = 'rb-gui-kbd';
      kbd.textContent = def.key;
      el.appendChild(kbd);
    }
    parentEl.appendChild(el);
    this.paint(entry);
    if (def.kind === 'grid') this.initGrid(entry);
    if (register) {
      this.byName.set(def.name, entry);
      this.byId.set(def.id, entry);
      if (def.kind === 'button') {
        el.style.pointerEvents = 'auto';
        el.style.cursor = 'pointer';
        el.setAttribute('role', 'button');
        el.tabIndex = 0;
        if (!(def.text && def.text.trim())) {
          el.setAttribute('aria-label', def.name);
        }
        el.addEventListener('pointerdown', stopPointer);
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          el.blur?.();
          (document.getElementById?.('blox-canvas') as HTMLElement | null)?.focus?.();
          this.onClick(def.name);
        });
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            this.onClick(def.name);
            el.blur?.();
          }
        });
      }
      if (def.key && def.kind === 'button') {
        const list = this.hotkeys.get(def.key);
        if (list) list.push(entry);
        else this.hotkeys.set(def.key, [entry]);
      }
    }
    out?.push(entry);
    for (const c of this.kids.get(def.id) ?? []) {
      if (!c.template) this.build(c, el, out, register, def);
    }
    return entry;
  }

  private makeLabel(): { wrap: HTMLElement; icon: HTMLElement; text: HTMLElement } {
    const wrap = document.createElement('div');
    wrap.className = 'rb-gui-label';
    wrap.style.cssText = 'position:relative;display:flex;align-items:center;justify-content:center;gap:5px;width:100%;height:100%;overflow:hidden;';
    const icon = document.createElement('span');
    icon.style.cssText = 'display:none;width:1.25em;height:1.25em;flex:none;';
    const text = document.createElement('span');
    text.style.cssText = 'display:none;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    wrap.append(icon, text);
    return { wrap, icon, text };
  }

  // Applies the element's own defaults (same setters the ops use).
  private paint(e: Entry): void {
    const d = e.def;
    if (d.bg) this.setColor(e, 'bg', d.bg);
    if (d.border) this.setColor(e, 'border', d.border);
    if (d.textColor) this.setColor(e, 'text', d.textColor);
    if (d.barColor) this.setColor(e, 'bar', d.barColor);
    if (d.radius !== undefined) e.el.style.borderRadius = `${d.radius}px`;
    if (d.fontSize) e.label.className = `rb-gui-label rb-gui-fs-${d.fontSize}`;
    if (d.textAlign) {
      e.label.style.justifyContent = JUSTIFY_CSS[d.textAlign] ?? 'center';
      e.label.style.textAlign = d.textAlign;
    }
    if (d.wrap) {
      e.text.style.whiteSpace = 'normal';
      e.text.style.wordBreak = 'break-word';
      e.text.style.overflow = 'visible';
      e.text.style.textOverflow = 'clip';
    }
    if (d.pad !== undefined && !hasAutoLayout(d)) {
      const py = Math.max(2, Math.round(d.pad * 0.65));
      const pr = d.kind === 'button' && d.key ? Math.max(d.pad, 24) : d.pad;
      e.label.style.padding = `${py}px ${pr}px ${py}px ${d.pad}px`;
    }
    if (d.barValue !== undefined) this.setBar(e, d.barValue);
    if (d.text !== undefined) this.setText(e, d.text);
    if (d.icon) this.setIcon(e, d.icon);
    if (!d.visible) this.setVisible(e, false);
  }

  private initGrid(e: Entry): void {
    const d = e.def;
    const inner = document.createElement('div');
    inner.style.cssText = `display:grid;grid-template-columns:repeat(${d.gridCols ?? 4}, ${d.cellW ?? 48}px);grid-auto-rows:${d.cellH ?? 48}px;gap:4px;align-content:start;`;
    e.el.prepend(inner);
    e.el.style.overflowX = 'auto';
    e.el.style.overflowY = 'auto';
    e.el.style.touchAction = 'pan-x pan-y';
    e.el.style.pointerEvents = '';
    e.el.addEventListener('wheel', stopPointer, { passive: true });
    const tpl = d.gridTemplate !== undefined
      ? (this.kids.get(d.id) ?? []).find((c) => c.template === true && c.name === d.gridTemplate) ?? null
      : null;
    e.grid = { inner, cells: new Map(), tpl };
  }

  private makeCell(gridName: string, g: Grid, id: string): Cell {
    const cellEl = document.createElement('div');
    cellEl.className = 'rb-gui-cell';
    cellEl.style.cssText = 'position:relative;overflow:hidden;min-width:0;min-height:0;pointer-events:auto;cursor:pointer;';
    let cell: Cell;
    if (g.tpl) {
      const out: Entry[] = [];
      const root = this.build(g.tpl, cellEl, out, false, undefined);
      // display: '' so a hidden template root doesn't hide every clone.
      Object.assign(root.el.style, { position: 'relative', left: '', top: '', right: '', bottom: '', transform: '', width: '100%', height: '100%', display: '' });
      cell = {
        el: cellEl,
        icon: out.find((n) => n.def.kind === 'icon')?.icon ?? null,
        text: out.find((n) => n.def.kind === 'text')?.text ?? null,
      };
    } else {
      const lbl = this.makeLabel();
      cellEl.appendChild(lbl.wrap);
      cell = { el: cellEl, icon: lbl.icon, text: lbl.text };
    }
    cellEl.setAttribute('role', 'button');
    cellEl.tabIndex = 0;
    cellEl.addEventListener('pointerdown', stopPointer);
    cellEl.addEventListener('click', (e) => {
      e.stopPropagation();
      cellEl.blur?.();
      (document.getElementById?.('blox-canvas') as HTMLElement | null)?.focus?.();
      this.onClick(gridName, id);
    });
    cellEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.onClick(gridName, id);
        cellEl.blur?.();
      }
    });
    return cell;
  }

  private setText(e: Entry, v: string): void {
    const clamped = v.slice(0, GUI_LIMITS.maxText);
    setTextEl(e.text, clamped);
    if (e.def.kind === 'button') {
      if (clamped.trim()) e.el.removeAttribute?.('aria-label');
      else e.el.setAttribute('aria-label', e.def.name);
    }
  }

  private setVisible(e: Entry, show: boolean): void {
    e.visible = show;
    e.el.style.display = show ? '' : 'none';
  }

  private setBar(e: Entry, v: number): void {
    if (!e.fill || !Number.isFinite(v)) return;
    e.fill.style.width = `${clamp01(v) * 100}%`;
  }

  private setColor(e: Entry, part: string, v: string): void {
    if (!HEX.test(v)) return;
    const styled = e.def.style !== undefined && e.def.style !== 'flat';
    if (part === 'bg') {
      if (styled) e.el.style.background = `linear-gradient(180deg, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0.02) 50%, rgba(255,255,255,0) 50%) ${v}`;
      else e.el.style.backgroundColor = v;
    } else if (part === 'border') {
      if (styled) e.el.style.borderColor = v;
      else e.el.style.border = `2px solid ${v}`;
    } else if (part === 'text') e.label.style.color = v;
    else if (part === 'bar' && e.fill) e.fill.style.backgroundColor = v;
  }

  private setIcon(e: Entry, name: string): void {
    if (name !== '' && !isGameIcon(name)) return;
    setIconEl(e.icon, name);
  }

  private setBounds(e: Entry, x?: number, y?: number, w?: number, h?: number): void {
    let changed = false;
    if (typeof x === 'number' && Number.isFinite(x)) { e.x = clamp100(x); changed = true; }
    if (typeof y === 'number' && Number.isFinite(y)) { e.y = clamp100(y); changed = true; }
    if (typeof w === 'number' && Number.isFinite(w)) { e.w = clamp100(w); changed = true; }
    if (typeof h === 'number' && Number.isFinite(h)) { e.h = clamp100(h); changed = true; }
    if (!changed) return;
    const nextDef = { ...e.def, x: e.x, y: e.y, w: e.w, h: e.h };
    if (hasAutoLayout(e.parentDef)) {
      const nextStyle = flowChildStyle(nextDef, e.parentDef!);
      if (nextStyle.width === undefined) e.el.style.width = '';
      if (nextStyle.flex === undefined) e.el.style.flex = '';
      Object.assign(e.el.style, nextStyle);
      return;
    }
    Object.assign(e.el.style, anchorStyle(nextDef));
  }

  private syncCellAriaLabel(el: HTMLElement, id: string, icon: string, text: string): void {
    if (text.trim()) {
      el.removeAttribute?.('aria-label');
    } else {
      const fallback = id.trim() || (isGameIcon(icon) ? icon : 'Item');
      el.setAttribute('aria-label', fallback);
    }
  }

  private gridAdd(e: Entry, id: string, icon: string, text: string): void {
    const g = e.grid;
    if (!g) return;
    const clamped = text.slice(0, GUI_LIMITS.maxText);
    const cur = g.cells.get(id);
    if (cur) {
      setIconEl(cur.icon, isGameIcon(icon) ? icon : '');
      setTextEl(cur.text, clamped);
      this.syncCellAriaLabel(cur.el, id, icon, clamped);
      return;
    }
    if (g.cells.size >= GUI_LIMITS.maxGridItems) return;
    const cell = this.makeCell(e.def.name, g, id);
    setIconEl(cell.icon, isGameIcon(icon) ? icon : '');
    setTextEl(cell.text, clamped);
    this.syncCellAriaLabel(cell.el, id, icon, clamped);
    g.cells.set(id, cell);
    g.inner.appendChild(cell.el);
    e.el.style.pointerEvents = g.cells.size > 0 ? 'auto' : '';
  }

  private gridRemove(e: Entry, id: string): void {
    const g = e.grid;
    const cell = g?.cells.get(id);
    if (!g || !cell) return;
    cell.el.remove();
    g.cells.delete(id);
    e.el.style.pointerEvents = g.cells.size > 0 ? 'auto' : '';
  }

  private gridClear(e: Entry): void {
    const g = e.grid;
    if (!g) return;
    g.inner.replaceChildren();
    g.cells.clear();
    e.el.style.pointerEvents = '';
  }

  private effectivelyVisible(e: Entry): boolean {
    let cur: Entry | undefined = e;
    for (let depth = 0; cur && depth <= GUI_LIMITS.maxDepth; depth++) {
      if (!cur.visible) return false;
      const p: string | undefined = cur.def.parent;
      cur = p !== undefined ? this.byId.get(p) : undefined;
    }
    return true;
  }

  private handleKey(e: KeyboardEvent): void {
    if (this.destroyed || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    if (this.canHotkey && !this.canHotkey()) return;
    const key = hotkeyOf(String(e.code));
    const list = key ? this.hotkeys.get(key) : undefined;
    if (!list) return;
    const hit = list.find((entry) => this.effectivelyVisible(entry));
    if (hit) this.onClick(hit.def.name);
  }
}
