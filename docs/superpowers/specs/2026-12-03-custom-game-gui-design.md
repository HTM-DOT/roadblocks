# Custom Game GUI Builder — Design Spec

**Date:** 2026-12-03
**Status:** Draft — awaiting approval

## Intent & Why

Creators cannot build the screens a genre game needs. The user wants to make an action RPG with collectible powers (genre reference: "fruit"-power RPGs) and has nowhere to put the **power/ability bar**, the **currency counter**, or the **inventory**. Today the only in-game UI a script can produce is: a temporary banner, a system chat line, **one** HUD label/value pair (`world.customHudLabel/Value`), a round timer, and an end-round screen (`src/studio/blockScript.ts:186-194`, `src/engine/scriptRuntime.ts:1157-1214`). All display-only, fixed look, same for everyone.

Decision (user): a **free-form GUI builder** in Studio (not a set of ready-made widgets), plus a **built-in icon library of ≥100 icons** in the glossy 2000s-messenger style (style reference only — all art original), reusing the icons we already have. No image uploads.

## Goals, Non-Goals, Anti-Goals

**Goals**
- Studio "UI Editor": creators draw a screen GUI from elements — **Frame, Text, Button, Bar, Grid, Icon** — placed, resized, nested and styled (colors, corner radius, font size, icon).
- Layout works on desktop and phone: each element anchors to one of 9 points of its parent and sizes in % of parent plus px offset.
- Block scripts drive it **per player**: change text, show/hide/toggle, set bar value, change color/icon, fill a grid from data, react to button/grid-cell clicks.
- Buttons can carry an optional key binding (e.g. `Z`, `X`, `C`) so an ability bar is keyboard-usable; the key fires the same click event.
- Grid repeats a creator-drawn **cell template** once per item added by script (inventory with N items without drawing N slots).
- Saved with the place (`customGui`), loaded by game/server like `customTools` / `customSfx`.
- Icon library: ≥100 named icons in `uiIcons.ts` style (radial shading, darker thin outline, white gloss), including the 20 existing `UiIconName` icons. Categories: faces/emotions, hands, elemental powers (fire, ice, lightning, water, wind, earth, light, dark, poison, magma, sand, smoke…), weapons, loot (coins, gems, chest, key, potions, scroll…), food, nature/weather, animals, objects, UI symbols (arrows, plus/minus, lock, gear, heart, shield, clock…).

**Non-Goals (v1)**
- Image/texture uploads (later phase; needs storage + moderation).
- Tweens/animation, rich text, 3D billboard/world-space GUIs, per-device alternate layouts, drag-and-drop between grid cells.
- Replacing the existing banner/HUD-stat/round-timer blocks (they keep working).

**Anti-Goals (failure even if it "works")**
- Creator GUI can cover or imitate platform chrome (chat, menu, leave/report). Creator layer renders **below** platform UI.
- Any script text rendered as HTML (XSS). Text is set with `textContent` only; colors validated as hex; icon names validated against the registry.
- GUI unusable on phone (tiny hit areas, overflow off-screen).
- Per-frame DOM work or allocations: GUI updates are applied only when an op arrives.
- A client can spoof clicks on elements that do not exist / are hidden, or flood the server.
- Copying the original Microsoft emoticon art.

## Constraints

- Scripts run **server-side** in multiplayer (`server/gameRoom.ts`) and client-side in solo/playtest (`src/engine/game.ts`). GUI state lives on the server per player slot; ops are pushed to the target player; full snapshot on join.
- Existing pattern to mirror: `hooks.onFireClient(target, name, payload)` / `onFireServer` in `scriptRuntime.ts` (`net_fire_*`). GUI gets its own typed hook (`onGuiOp(slot, op)`) and server→client message type rather than overloading named events, so ops are typed and validated.
- Place data contract changes: `customPlace` in `src/engine/game.ts:103`, `src/platform/api.ts:870`, server types/storage, republish path (`server/rooms.ts` preserves fields — must carry `customGui`). Run `change-impact` before touching.
- Limits (server-validated on publish): ≤ 300 elements, nesting depth ≤ 6, name ≤ 32 chars unique, text ≤ 200 chars, grid ≤ 100 items per player, client click rate ≤ 20/s per player.
- Repo rules: CRLF, `npx.cmd`, Tailwind 4 tokens in `src/index.css`; DOM overlay (not WebGL), so no renderer parity work.

## Approaches (considered)

1. **Ready-made widgets driven by blocks** (currency counter, ability bar, inventory grid). Fast, consistent; but every game looks the same and anything off-template is impossible.
2. **Free-form GUI builder** — elements + layout editor + script API. Flexible for any genre; larger build (editor, layout, netcode). **← chosen by user.**
3. **Code-only GUI API** (scripts create elements at runtime, no editor). Less editor work, but unusable for the block-script audience and hard to lay out blind.

## Design

### Data model (`customGui: GuiElement[]`)
```
GuiElement {
  id: string; name: string; parent?: string;            // tree by parent id
  kind: 'frame'|'text'|'button'|'bar'|'grid'|'icon';
  anchor: 'tl'|'t'|'tr'|'l'|'c'|'r'|'bl'|'b'|'br';
  x: number; y: number; w: number; h: number;           // % of parent
  ox: number; oy: number; ow: number; oh: number;       // px offsets
  visible: boolean; z: number;
  bg?: hex; border?: hex; radius?: number; textColor?: hex;
  text?: string; fontSize?: 'sm'|'md'|'lg'|'xl'; icon?: IconName;
  key?: string;                                          // button hotkey (single key)
  barValue?: number; barColor?: hex;                     // 0..1
  template?: boolean;                                    // subtree used as grid cell, not rendered directly
  gridTemplate?: string; gridCols?: number; cellW?: number; cellH?: number;
}
```
Each grid item clones the grid's template subtree and fills the template's first Icon/Text descendants from the item's `icon`/`text`.

### Studio UI Editor
New modal, same pattern as `toolEditor.ts` / `sfxEditor.ts`: element tree (left), 16:9 canvas with phone-frame toggle (center, drag to move, handles to resize, anchor picker), properties panel (right) with color presets + hex, icon picker (searchable grid of the icon library). Saves into the Studio's place data and is published with the place.

### Script blocks (category `ui`, new)
- Hat: **When GUI Button Clicked** (name) — also fires on its hotkey. **When Grid Item Clicked** (grid) + reporter **Clicked Item Id**.
- Stack: **Set GUI Text** (name, text), **Show/Hide/Toggle GUI** (name), **Set GUI Bar** (name, 0–1), **Set GUI Color** (name, part, hex), **Set GUI Icon** (name, icon), **Add Grid Item** (grid, id, icon, text), **Remove Grid Item** (grid, id), **Clear Grid** (grid).
- Target = the player in the script's context (`s`); with no player context, applies to all players.

### Runtime
- `scriptRuntime` emits `onGuiOp(slot|ALL, op)`; server keeps per-slot GUI state (overrides on top of `customGui` defaults), sends ops, and a snapshot on join.
- Client: new GUI layer in `src/ui/` builds DOM once from `customGui`, applies ops by element name, maps clicks/hotkeys → `gui_click {name, itemId?}` to server; server validates (element exists, is button/grid, visible for that player, rate limit) then fires the hat.
- Solo/playtest: ops and clicks loop back locally (same as the `net_fire_*` solo path).

### State lifetime, input and edge cases (builder-check answers — calls by Claude, not yet confirmed by the user)
- **State model:** server holds one **shared layer** (ops sent to ALL) plus a **per-player layer** (ops targeted at a slot), applied on top of the `customGui` defaults. Join snapshot = defaults + shared + that player's layer.
- **Lifetime:** GUI state survives death/respawn and round end/reset. It is discarded when the player leaves; on rejoin the creator's script repopulates it from saved data (`Saved Player Data`, e.g. on player join). GUI state itself is never persisted — persistence stays in the existing DataStore blocks.
- **Client-mode scripts:** GUI ops are **not** server-only; a client-mode script may change the local player's GUI (local effect only). A click/hotkey fires matching hats in client scripts immediately (no round trip, for responsive ability bars) **and** is sent to the server, which validates and fires server hats.
- **Touch/pointer:** platform UI, including mobile joystick/jump/tool buttons, stays on top. In the GUI layer only Buttons and Grid cells take pointer events (and stop propagation so a tap does not turn the camera or fire a tool); Frames/Text/Bars/Icons are `pointer-events: none`.
- **Hotkeys:** single letter or digit only. Keys the game already binds (WASD, arrows, Space, Shift, V, R, M, P, Esc, Tab, Enter, tool-slot digits) are rejected in the editor and at publish. Hotkeys are ignored while chat or any text input has focus.
- **Grid overflow:** grids scroll vertically inside their own bounds (touch-scroll enabled); items beyond the visible area are reachable by scrolling, never rendered off-screen.

### Icons
New `src/ui/gameIcons.ts` reusing the helpers in `uiIcons.ts` (export `radial/linear/line/gloss/GOLD…`), registry merging the existing 20 icons. The icon-name union is the registry key set; renderer returns inline SVG with unique gradient ids (existing `seq` pattern). Visual QA: contact sheet of all icons at 20px and 48px.

## Build order
1. Icon library (independent, immediately reusable).
2. Data model + validation + publish/republish + Studio UI Editor.
3. Runtime: script blocks, server state + netcode, client GUI layer, solo loopback; then a sample template script ("ability bar + coins + inventory").

## Left to the builder
Exact Studio panel layout, icon art per name, color preset palette, font-size px mapping, protocol message encoding, how the template subtree is flagged in the tree UI.
