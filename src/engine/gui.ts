// Custom in-game GUI data model. Shared by client and server; no DOM usage.
// sanitizeGui is the trust boundary: it runs on publish/load and accepts arbitrary JSON.
import { isGameIcon, type GameIconName } from '../ui/gameIcons';

export type GuiKind = 'frame' | 'text' | 'button' | 'bar' | 'grid' | 'icon';
export type GuiAnchor = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
export type GuiFontSize = 'sm' | 'md' | 'lg' | 'xl';
export type GuiStyle = 'flat' | 'classic-navy' | 'classic-card' | 'classic-pill' | 'classic-btn' | 'classic-btn-green' | 'classic-btn-red' | 'classic-btn-amber' | 'classic-btn-grey' | 'classic-bar';
export type GuiLayout = 'none' | 'row' | 'col' | 'grid';
export type GuiAlign = 'start' | 'center' | 'end' | 'stretch';
export type GuiTextAlign = 'left' | 'center' | 'right';

export interface GuiElement {
  id: string; name: string; parent?: string;
  kind: GuiKind;
  anchor: GuiAnchor;
  x: number; y: number; w: number; h: number; // % of parent
  ox: number; oy: number; ow: number; oh: number; // px offsets
  visible: boolean; z: number;
  bg?: string; border?: string; radius?: number; textColor?: string; // hex
  text?: string; fontSize?: GuiFontSize; icon?: GameIconName;
  key?: string; // button hotkey (single key)
  barValue?: number; barColor?: string; // 0..1, hex
  template?: boolean; // subtree used as grid cell, not rendered directly
  gridTemplate?: string; gridCols?: number; cellW?: number; cellH?: number;
  style?: GuiStyle; // native Roadblocks visual surface preset
  layout?: GuiLayout; layoutCols?: number; pad?: number; gap?: number; align?: GuiAlign;
  textAlign?: GuiTextAlign; wrap?: boolean;
}

export const GUI_LIMITS = {
  maxElements: 300, maxDepth: 6, maxName: 32, maxText: 200, maxGridItems: 100, maxClicksPerSec: 20,
} as const;

export const GUI_PALETTE = [
  '#134a8a', '#196ec7', '#0c315e', '#ffffff', '#f3f5f8', '#ffdf33',
  '#18772c', '#cc2419', '#b45309', '#22c55e', '#38bdf8', '#ef4444',
] as const;
export const GUI_PILL_HEIGHT = 28;

export const RESERVED_HOTKEYS: ReadonlySet<string> = new Set([
  'W', 'A', 'S', 'D', 'V', 'R', 'M', 'P', '1', '2', '3', '4', '5', '6',
]);

// Object-prototype keys would collide with plain-object lookups of element names.
const RESERVED_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const KINDS: ReadonlySet<string> = new Set(['frame', 'text', 'button', 'bar', 'grid', 'icon']);
const ANCHORS: ReadonlySet<string> = new Set(['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br']);
const FONT_SIZES: ReadonlySet<string> = new Set(['sm', 'md', 'lg', 'xl']);
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const STYLES: ReadonlySet<string> = new Set(['flat', 'classic-navy', 'classic-card', 'classic-pill', 'classic-btn', 'classic-btn-green', 'classic-btn-red', 'classic-btn-amber', 'classic-btn-grey', 'classic-bar']);
const LAYOUTS: ReadonlySet<string> = new Set(['none', 'row', 'col', 'grid']);
const ALIGNS: ReadonlySet<string> = new Set(['start', 'center', 'end', 'stretch']);
const TEXT_ALIGNS: ReadonlySet<string> = new Set(['left', 'center', 'right']);
const MAX_ID = 32;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, def: number) => (typeof v === 'number' && Number.isFinite(v) ? v : def);
const optNum = (v: unknown, lo: number, hi: number, int = false) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return clamp(int ? Math.round(v) : v, lo, hi);
};
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const hex = (v: unknown) => (typeof v === 'string' && HEX.test(v) ? v : undefined);
const oneOf = (v: unknown, set: ReadonlySet<string>) => (typeof v === 'string' && set.has(v) ? v : undefined);
const hotkey = (v: unknown) => {
  if (typeof v !== 'string' || !/^[a-z0-9]$/i.test(v)) return undefined;
  const k = v.toUpperCase();
  return RESERVED_HOTKEYS.has(k) ? undefined : k;
};

// Parses one raw object into a GuiElement, or null when a required field is invalid.
function parseOne(r: Record<string, unknown>): GuiElement | null {
  const { id, name, kind } = r;
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID) return null;
  if (typeof name !== 'string' || name.length === 0 || RESERVED_NAMES.has(name)) return null;
  if (typeof kind !== 'string' || !KINDS.has(kind)) return null;

  const icon = typeof r.icon === 'string' && isGameIcon(r.icon) ? r.icon : undefined;
  const opt: Partial<GuiElement> = {
    parent: str(r.parent) || undefined,
    bg: hex(r.bg), border: hex(r.border), textColor: hex(r.textColor), barColor: hex(r.barColor),
    radius: optNum(r.radius, 0, 64),
    text: str(r.text)?.slice(0, GUI_LIMITS.maxText),
    fontSize: oneOf(r.fontSize, FONT_SIZES) as GuiElement['fontSize'],
    icon,
    key: hotkey(r.key),
    barValue: optNum(r.barValue, 0, 1),
    template: r.template === true ? true : undefined,
    gridTemplate: str(r.gridTemplate),
    gridCols: optNum(r.gridCols, 1, 12, true),
    cellW: optNum(r.cellW, 8, 400),
    cellH: optNum(r.cellH, 8, 400),
    style: oneOf(r.style, STYLES) as GuiElement['style'],
    layout: oneOf(r.layout, LAYOUTS) as GuiElement['layout'],
    layoutCols: optNum(r.layoutCols, 1, 6, true),
    pad: optNum(r.pad, 0, 48, true),
    gap: optNum(r.gap, 0, 48, true),
    align: oneOf(r.align, ALIGNS) as GuiElement['align'],
    textAlign: oneOf(r.textAlign, TEXT_ALIGNS) as GuiElement['textAlign'],
    wrap: r.wrap === true ? true : undefined,
  };
  for (const k of Object.keys(opt) as (keyof GuiElement)[]) if (opt[k] === undefined) delete opt[k];

  return Object.assign({
    id,
    name: name.slice(0, GUI_LIMITS.maxName),
    kind: kind as GuiKind,
    anchor: (oneOf(r.anchor, ANCHORS) ?? 'tl') as GuiAnchor,
    x: clamp(num(r.x, 0), 0, 100), y: clamp(num(r.y, 0), 0, 100),
    w: clamp(num(r.w, 10), 0, 100), h: clamp(num(r.h, 10), 0, 100),
    ox: clamp(num(r.ox, 0), -4000, 4000), oy: clamp(num(r.oy, 0), -4000, 4000),
    ow: clamp(num(r.ow, 0), -4000, 4000), oh: clamp(num(r.oh, 0), -4000, 4000),
    visible: typeof r.visible === 'boolean' ? r.visible : true,
    z: clamp(Math.round(num(r.z, 0)), 0, 1000),
  }, opt);
}

// A chain is valid when it has no cycle, no ancestor dropped during parsing,
// and at most maxDepth ancestors-inclusive (root = 1).
function chainValid(e: GuiElement, byId: Map<string, GuiElement>, droppedIds: Set<string>): boolean {
  const seen = new Set<string>();
  let cur: GuiElement | undefined = e;
  while (cur) {
    if (seen.has(cur.id)) return false;
    seen.add(cur.id);
    if (seen.size > GUI_LIMITS.maxDepth) return false;
    if (cur.parent === undefined) break;
    if (droppedIds.has(cur.parent)) return false;
    cur = byId.get(cur.parent);
  }
  return true;
}

export function sanitizeGui(raw: unknown): GuiElement[] {
  if (!Array.isArray(raw)) return [];

  // First valid element per id wins; track invalid item ids so their subtrees are dropped
  // instead of promoted to root, while truly missing/unknown parent ids still become roots.
  const list: GuiElement[] = [];
  const byId = new Map<string, GuiElement>();
  const droppedIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const e = parseOne(rec);
    if (!e) {
      if (typeof rec.id === 'string' && rec.id.length > 0 && rec.id.length <= MAX_ID && !byId.has(rec.id)) {
        droppedIds.add(rec.id);
      }
      continue;
    }
    if (byId.has(e.id)) continue;
    droppedIds.delete(e.id);
    list.push(e);
    byId.set(e.id, e);
  }
  for (const e of list) {
    if (e.parent !== undefined && !byId.has(e.parent) && !droppedIds.has(e.parent)) delete e.parent;
  }

  // Keep valid, name-unique elements in array order, up to the element cap.
  const names = new Set<string>();
  const kept: GuiElement[] = [];
  for (const e of list) {
    if (kept.length >= GUI_LIMITS.maxElements) break;
    if (names.has(e.name) || !chainValid(e, byId, droppedIds)) continue;
    names.add(e.name);
    kept.push(e);
  }

  // Drop orphaned subtrees whose parent (or any ancestor) was dropped by dedupe, depth, or cap.
  const keptById = new Map(kept.map((e) => [e.id, e]));
  const alive = kept.filter((e) => {
    let p = e.parent;
    while (p !== undefined) {
      const parent = keptById.get(p);
      if (!parent) return false;
      p = parent.parent;
    }
    return true;
  });

  // gridTemplate must name a template direct child of that grid.
  for (const g of alive) {
    if (g.gridTemplate === undefined) continue;
    const ok = alive.some((c) => c.parent === g.id && c.template === true && c.name === g.gridTemplate);
    if (!ok) delete g.gridTemplate;
  }
  return alive;
}

export type GuiOp =
  | { t: 'text'; n: string; v: string }
  | { t: 'vis'; n: string; v: 'show' | 'hide' | 'toggle' }
  | { t: 'bar'; n: string; v: number }
  | { t: 'color'; n: string; part: 'bg' | 'text' | 'border' | 'bar'; v: string }
  | { t: 'icon'; n: string; v: string }
  | { t: 'move'; n: string; x?: number; y?: number; w?: number; h?: number }
  | { t: 'gridAdd'; n: string; id: string; icon: string; text: string }
  | { t: 'gridRemove'; n: string; id: string }
  | { t: 'gridClear'; n: string };

export interface GuiResolved {
  text?: string; visible?: boolean; bar?: number; bg?: string; textColor?: string; border?: string;
  barColor?: string; icon?: string; x?: number; y?: number; w?: number; h?: number;
  items?: { id: string; icon: string; text: string }[];
}

type GuiItem = NonNullable<GuiResolved['items']>[number];

// Slot id for the shared layer that applies to every player.
export const GUI_ALL = 0xff;

const MAX_OP_ID = 48;
const COLOR_FIELD = new Map<string, 'bg' | 'textColor' | 'border' | 'barColor'>([
  ['bg', 'bg'], ['text', 'textColor'], ['border', 'border'], ['bar', 'barColor'],
]);

// Per-player GUI state. Layers: element defaults < shared (GUI_ALL) < slot. Ops from scripts are
// untrusted, so every malformed op is ignored (null) rather than thrown.
export class GuiState {
  private static readonly EMPTY_ITEMS: readonly GuiItem[] = [];
  private readonly byName = new Map<string, GuiElement>();
  private readonly byId = new Map<string, GuiElement>();
  private readonly shared = new Map<string, GuiResolved>();
  private readonly perSlot = new Map<number, Map<string, GuiResolved>>();

  constructor(defs: GuiElement[]) {
    for (const e of defs) { this.byName.set(e.name, e); this.byId.set(e.id, e); }
  }

  apply(slot: number, op: GuiOp): GuiOp | null {
    if (typeof op !== 'object' || op === null) return null;
    const o = op as unknown as Record<string, unknown>;
    const e = typeof o.n === 'string' ? this.byName.get(o.n) : undefined;
    if (!e) return null;
    const name = e.name;

    switch (o.t) {
      case 'text': {
        if (typeof o.v !== 'string') return null;
        const v = o.v.slice(0, GUI_LIMITS.maxText);
        this.write(slot, name, ['text']).text = v;
        return { t: 'text', n: name, v };
      }
      case 'vis': {
        if (o.v !== 'show' && o.v !== 'hide' && o.v !== 'toggle') return null;
        const show = o.v === 'toggle' ? !this.visibleFor(e, slot) : o.v === 'show';
        this.write(slot, name, ['visible']).visible = show;
        return { t: 'vis', n: name, v: show ? 'show' : 'hide' };
      }
      case 'bar': {
        if (e.kind !== 'bar' || typeof o.v !== 'number' || !Number.isFinite(o.v)) return null;
        const v = clamp(o.v, 0, 1);
        this.write(slot, name, ['bar']).bar = v;
        return { t: 'bar', n: name, v };
      }
      case 'color': {
        const field = typeof o.part === 'string' ? COLOR_FIELD.get(o.part) : undefined;
        if (!field || typeof o.v !== 'string' || !HEX.test(o.v)) return null;
        this.write(slot, name, [field])[field] = o.v;
        return { t: 'color', n: name, part: o.part as 'bg' | 'text' | 'border' | 'bar', v: o.v };
      }
      case 'icon': {
        if (typeof o.v !== 'string' || !isGameIcon(o.v)) return null;
        this.write(slot, name, ['icon']).icon = o.v;
        return { t: 'icon', n: name, v: o.v };
      }
      case 'move': {
        const fields: ('x' | 'y' | 'w' | 'h')[] = [];
        const out: { t: 'move'; n: string; x?: number; y?: number; w?: number; h?: number } = { t: 'move', n: name };
        for (const k of ['x', 'y', 'w', 'h'] as const) {
          const raw = o[k];
          if (raw === undefined) continue;
          if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
          out[k] = clamp(raw, 0, 100);
          fields.push(k);
        }
        if (fields.length === 0) return null;
        const ov = this.write(slot, name, fields);
        for (const k of fields) ov[k] = out[k];
        return out;
      }
      case 'gridAdd': {
        if (e.kind !== 'grid' || typeof o.id !== 'string' || o.id.length === 0 || o.id.length > MAX_OP_ID) return null;
        const id = o.id;
        const icon = typeof o.icon === 'string' && isGameIcon(o.icon) ? o.icon : '';
        const text = typeof o.text === 'string' ? o.text.slice(0, GUI_LIMITS.maxText) : '';
        const item = { id, icon, text };
        const canAccept = (list: readonly GuiItem[]) => list.some((i) => i.id === id) || list.length < GUI_LIMITS.maxGridItems;
        const edit = (list: readonly GuiItem[]): GuiItem[] => {
          const at = list.findIndex((i) => i.id === id);
          if (at >= 0) return list.map((i, k) => (k === at ? item : i));
          return list.length < GUI_LIMITS.maxGridItems ? [...list, item] : list.slice();
        };
        const items = this.effectiveItems(e, slot);
        if (slot !== GUI_ALL) {
          if (!canAccept(items)) return null;
          this.write(slot, name, []).items = edit(items);
          return { t: 'gridAdd', n: name, id, icon, text };
        }
        const sharedAccepts = canAccept(items);
        let anySlotOverrideAccepts = false;
        for (const m of this.perSlot.values()) {
          const ov = m.get(name);
          if (ov?.items && canAccept(ov.items)) {
            anySlotOverrideAccepts = true;
          }
        }
        // Any slot without a per-slot items override (including future late-joiners) inherits shared.
        if (!(sharedAccepts || anySlotOverrideAccepts)) return null;
        if (sharedAccepts) {
          this.write(GUI_ALL, name, []).items = edit(items);
        }
        this.mapSlotItems(name, edit);
        return { t: 'gridAdd', n: name, id, icon, text };
      }
      case 'gridRemove': {
        if (e.kind !== 'grid' || typeof o.id !== 'string') return null;
        const id = o.id;
        const items = this.effectiveItems(e, slot);
        // Removing an absent id from a slot is a no-op; don't copy the list into the slot layer.
        if (slot !== GUI_ALL && !items.some((i) => i.id === id)) return null;
        const edit = (list: readonly GuiItem[]) => list.filter((i) => i.id !== id);
        this.write(slot, name, []).items = edit(items);
        if (slot === GUI_ALL) this.mapSlotItems(name, edit);
        return { t: 'gridRemove', n: name, id };
      }
      case 'gridClear': {
        if (e.kind !== 'grid') return null;
        this.write(slot, name, []).items = [];
        if (slot === GUI_ALL) this.mapSlotItems(name, () => []);
        return { t: 'gridClear', n: name };
      }
      default:
        return null;
    }
  }

  // Only names with an override in the shared or slot layer; each value is fully merged.
  snapshot(slot: number): Record<string, GuiResolved> {
    const names = new Set<string>();
    for (const layer of this.layers(slot)) for (const n of layer.keys()) names.add(n);
    return Object.fromEntries([...names].map((n) => [n, this.resolve(this.byName.get(n)!, slot)]));
  }

  dropPlayer(slot: number): void {
    this.perSlot.delete(slot);
  }

  // True when the grid's resolved items (shared + slot) contain the item id.
  hasItem(slot: number, name: string, itemId: string): boolean {
    const e = this.byName.get(name);
    return !!e && e.kind === 'grid' && this.effectiveItems(e, slot).some((i) => i.id === itemId);
  }

  // Button or grid, not a template and not inside one, and visible for the slot along the whole chain.
  isClickable(slot: number, name: string): boolean {
    const e = this.byName.get(name);
    if (!e || (e.kind !== 'button' && e.kind !== 'grid')) return false;
    let cur: GuiElement | undefined = e;
    for (let depth = 0; cur && depth <= GUI_LIMITS.maxDepth; depth++) {
      if (cur.template || !this.visibleFor(cur, slot)) return false;
      cur = cur.parent !== undefined ? this.byId.get(cur.parent) : undefined;
    }
    return cur === undefined;
  }

  private layers(slot: number): Map<string, GuiResolved>[] {
    const own = slot === GUI_ALL ? undefined : this.perSlot.get(slot);
    return own ? [this.shared, own] : [this.shared];
  }

  private resolve(e: GuiElement, slot: number): GuiResolved {
    const r: GuiResolved = {
      text: e.text, visible: e.visible, bar: e.barValue, bg: e.bg, textColor: e.textColor,
      border: e.border, barColor: e.barColor, icon: e.icon,
      x: e.x, y: e.y, w: e.w, h: e.h,
      items: [],
    };
    for (const layer of this.layers(slot)) {
      const ov = layer.get(e.name);
      if (ov) Object.assign(r, ov);
    }
    r.items = (r.items ?? []).map((i) => ({ ...i }));
    return r;
  }

  private visibleFor(e: GuiElement, slot: number): boolean {
    const own = slot === GUI_ALL ? undefined : this.perSlot.get(slot)?.get(e.name)?.visible;
    return own ?? this.shared.get(e.name)?.visible ?? e.visible;
  }

  private effectiveItems(e: GuiElement, slot: number): readonly GuiItem[] {
    const own = slot === GUI_ALL ? undefined : this.perSlot.get(slot)?.get(e.name)?.items;
    return own ?? this.shared.get(e.name)?.items ?? GuiState.EMPTY_ITEMS;
  }

  // A shared write clears the same fields from every slot override, so latest op wins on both sides.
  private write(slot: number, name: string, fields: (keyof GuiResolved)[]): GuiResolved {
    if (slot === GUI_ALL) {
      for (const m of this.perSlot.values()) {
        const ov = m.get(name);
        if (ov) for (const f of fields) delete ov[f];
      }
    }
    let m = slot === GUI_ALL ? this.shared : this.perSlot.get(slot);
    if (!m) { m = new Map(); this.perSlot.set(slot, m); }
    let ov = m.get(name);
    if (!ov) { ov = {}; m.set(name, ov); }
    return ov;
  }

  // Shared grid ops also apply to each slot's existing items list (slots without one inherit shared).
  private mapSlotItems(name: string, fn: (items: GuiItem[]) => GuiItem[]): void {
    for (const m of this.perSlot.values()) {
      const ov = m.get(name);
      if (ov?.items) ov.items = fn(ov.items);
    }
  }
}
