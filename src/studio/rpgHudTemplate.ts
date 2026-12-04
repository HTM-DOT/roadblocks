// Sample GUI for the "RPG HUD" script template. Must pass sanitizeGui unchanged (see studio.test.ts).
// Every element lists its full field set so the sanitized copy deep-equals this literal.
import type { GuiElement } from '../engine/gui';

const WHITE = '#ffffff';

// x/y is the anchor point in % of the parent (top-left origin); anchor picks which point of the
// element sits there, so bottom/right anchors sit near 98, not at a small offset.
// Defaults mirror sanitizeGui's parseOne; overrides only add the fields a given element needs.
const el = (id: string, name: string, kind: GuiElement['kind'], over: Partial<GuiElement> = {}): GuiElement => ({
  id, name, kind, anchor: 'tl', x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0,
  ...over,
});

export const RPG_HUD_GUI: GuiElement[] = [
  // Bottom-center ability bar: Z/X/C buttons, each with a cooldown bar along its bottom edge.
  el('ability_bar', 'AbilityBar', 'frame', { anchor: 'b', x: 50, y: 86, w: 30, h: 14, style: 'classic-navy', radius: 8 }),
  el('ability_z', 'AbilityZ', 'button', { parent: 'ability_bar', x: 2, y: 10, w: 30, h: 80, key: 'Z', icon: 'flame', style: 'classic-btn', radius: 6 }),
  el('cooldown_z', 'CooldownZ', 'bar', { parent: 'ability_z', anchor: 'bl', x: 0, y: 100, w: 100, h: 15, style: 'classic-bar', barValue: 1, barColor: '#f97316' }),
  el('ability_x', 'AbilityX', 'button', { parent: 'ability_bar', x: 35, y: 10, w: 30, h: 80, key: 'X', icon: 'ice', style: 'classic-btn', radius: 6 }),
  el('cooldown_x', 'CooldownX', 'bar', { parent: 'ability_x', anchor: 'bl', x: 0, y: 100, w: 100, h: 15, style: 'classic-bar', barValue: 1, barColor: '#38bdf8' }),
  el('ability_c', 'AbilityC', 'button', { parent: 'ability_bar', x: 68, y: 10, w: 30, h: 80, key: 'C', icon: 'lightning', style: 'classic-btn', radius: 6 }),
  el('cooldown_c', 'CooldownC', 'bar', { parent: 'ability_c', anchor: 'bl', x: 0, y: 100, w: 100, h: 15, style: 'classic-bar', barValue: 1, barColor: '#facc15' }),

  // Bottom-center coin counter.
  el('coin_frame', 'CoinFrame', 'frame', { anchor: 'b', x: 50, y: 70, w: 14, h: 8, style: 'classic-navy', radius: 8 }),
  el('coin_icon', 'CoinIcon', 'icon', { parent: 'coin_frame', x: 2, y: 10, w: 25, h: 80, icon: 'coin' }),
  el('coins', 'Coins', 'text', { parent: 'coin_frame', x: 30, y: 10, w: 68, h: 80, text: '0', fontSize: 'lg', textColor: WHITE }),

  // Right-side inventory, hidden until BagButton toggles it. Grid cells clone the Slot template.
  el('inventory_panel', 'InventoryPanel', 'frame', { anchor: 'r', x: 99, y: 50, w: 22, h: 60, style: 'classic-navy', radius: 8, visible: false }),
  el('inventory', 'Inventory', 'grid', { parent: 'inventory_panel', x: 5, y: 8, w: 90, h: 84, gridTemplate: 'Slot', gridCols: 4, cellW: 48, cellH: 48 }),
  el('slot', 'Slot', 'frame', { parent: 'inventory', w: 100, h: 100, template: true, style: 'classic-pill', radius: 4 }),
  el('slot_icon', 'SlotIcon', 'icon', { parent: 'slot', x: 10, y: 5, w: 80, h: 60, icon: 'coin' }),
  el('slot_text', 'SlotText', 'text', { parent: 'slot', x: 0, y: 70, w: 100, h: 25, text: '', fontSize: 'sm', textColor: WHITE }),

  // Bottom-right bag toggle (B).
  el('bag_button', 'BagButton', 'button', { anchor: 'br', x: 98, y: 98, w: 8, h: 10, key: 'B', icon: 'bag', style: 'classic-btn-amber', radius: 6 }),
];
