// Custom in-game GUI data model. Shared by client and server; no DOM usage.
// sanitizeGui is the trust boundary: it runs on publish/load and accepts arbitrary JSON.
import { isGameIcon, type GameIconName } from '../ui/gameIcons';

export type GuiKind = 'frame' | 'text' | 'button' | 'bar' | 'grid' | 'icon';
export type GuiAnchor = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
export type GuiFontSize = 'sm' | 'md' | 'lg' | 'xl';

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
}

export const GUI_LIMITS = {
  maxElements: 300, maxDepth: 6, maxName: 32, maxText: 200, maxGridItems: 100, maxClicksPerSec: 20,
} as const;

export const RESERVED_HOTKEYS: ReadonlySet<string> = new Set([
  'W', 'A', 'S', 'D', 'V', 'R', 'M', 'P', '1', '2', '3', '4', '5', '6',
]);

const KINDS: ReadonlySet<string> = new Set(['frame', 'text', 'button', 'bar', 'grid', 'icon']);
const ANCHORS: ReadonlySet<string> = new Set(['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br']);
const FONT_SIZES: ReadonlySet<string> = new Set(['sm', 'md', 'lg', 'xl']);
const HEX = /^#[0-9a-f]{6}$/i;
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
  if (typeof name !== 'string' || name.length === 0) return null;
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

// A chain is valid when it has no cycle and at most maxDepth ancestors-inclusive (root = 1).
function chainValid(e: GuiElement, byId: Map<string, GuiElement>): boolean {
  const seen = new Set<string>();
  let cur: GuiElement | undefined = e;
  while (cur) {
    if (seen.has(cur.id)) return false;
    seen.add(cur.id);
    if (seen.size > GUI_LIMITS.maxDepth) return false;
    cur = cur.parent !== undefined ? byId.get(cur.parent) : undefined;
  }
  return true;
}

export function sanitizeGui(raw: unknown): GuiElement[] {
  if (!Array.isArray(raw)) return [];

  // First id wins; a missing parent turns the element into a root.
  const list: GuiElement[] = [];
  const byId = new Map<string, GuiElement>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const e = parseOne(item as Record<string, unknown>);
    if (!e || byId.has(e.id)) continue;
    list.push(e);
    byId.set(e.id, e);
  }
  for (const e of list) if (e.parent !== undefined && !byId.has(e.parent)) delete e.parent;

  // Keep valid, name-unique elements in array order, up to the element cap.
  const names = new Set<string>();
  const kept: GuiElement[] = [];
  for (const e of list) {
    if (kept.length >= GUI_LIMITS.maxElements) break;
    if (names.has(e.name) || !chainValid(e, byId)) continue;
    names.add(e.name);
    kept.push(e);
  }

  // Parents dropped by dedupe/cap orphan their children, which become roots.
  const keptIds = new Set(kept.map((e) => e.id));
  for (const e of kept) if (e.parent !== undefined && !keptIds.has(e.parent)) delete e.parent;

  // gridTemplate must name a template direct child of that grid.
  for (const g of kept) {
    if (g.gridTemplate === undefined) continue;
    const ok = kept.some((c) => c.parent === g.id && c.template === true && c.name === g.gridTemplate);
    if (!ok) delete g.gridTemplate;
  }
  return kept;
}
