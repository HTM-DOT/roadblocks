# Custom Game GUI Builder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let creators draw an in-game screen GUI in Studio (Frame/Text/Button/Bar/Grid/Icon), drive it per player from block scripts, and pick from a ≥100-icon built-in glossy library.

**Architecture:** A shared, validated `GuiElement[]` (`customGui`) travels with the place like `customTools`. Scripts emit typed GUI ops; a pure `GuiState` (shared layer + per-player layers) on the server/host decides what each player sees and is replayed on join. The client renders a DOM overlay below platform UI, applies ops by element name, and sends button/grid clicks back (validated, rate-limited).

**Tech Stack:** TypeScript, Vite, Tailwind 4 tokens (`src/index.css`), node:test via `tsx --test`, existing binary netcode (`src/engine/netcode.ts`).

**Spec:** `docs/superpowers/specs/2026-12-03-custom-game-gui-design.md`

## Global Constraints

- No image uploads; icons are inline SVG from the built-in registry only. All art original (Live Messenger is a style reference, never copied).
- Icon library ≥ 100 names, including the 20 existing `UiIconName` icons; style = `uiIcons.ts` (radial shading, darker thin outline, white gloss), unique gradient ids per SVG (`seq` pattern).
- Limits (validated on publish and on load): ≤ 300 elements, nesting depth ≤ 6, name ≤ 32 chars and unique, text ≤ 200 chars, grid ≤ 100 items per player, client clicks ≤ 20/s per player.
- Hotkey: single letter or digit; reject `W A S D V R M P` and digits `1-6`; Space/Shift/arrows/Esc/Tab/Enter are not representable. Ignored while chat/text input has focus.
- Script text → `textContent` only; colors must match `/^#[0-9a-f]{6}$/i`; icon names must exist in the registry; unknown values fall back to defaults, never throw.
- Creator layer renders below platform UI (chat, menu, mobile joystick/jump/tool buttons). Only Button and Grid cells take pointer events (and `stopPropagation`); everything else `pointer-events:none`.
- No per-frame DOM work: the layer changes only when an op or a resize arrives.
- GUI state survives death/respawn and round reset; dropped when a player leaves; never persisted.
- Repo rules: CRLF files, `npx.cmd`/`npm.cmd` in PowerShell, never edit `server/inline-html.ts`, `git fetch` before committing, read a file right before editing it.

## Review Focus

1. **Op before join snapshot / element renamed after publish** — an op naming a missing element is ignored silently (no throw, no DOM creation). Test: Task 3 `ignores ops for unknown element`.
2. **Player leaves and a new player takes the same slot** — the new player must not inherit the old player's inventory/text. Test: Task 3 `dropPlayer clears slot layer`; Task 6 `slot reuse starts from defaults`.
3. **Malicious publish payload** (5,000 elements, cyclic parents, `<img onerror>` text, bad colors, reserved hotkeys) — sanitized, never crashes the room. Test: Task 2 sanitizer cases.
4. **Spoofed click** on a hidden, non-button, or nonexistent element, or a click flood — dropped before any hat fires. Test: Task 6 `rejects hidden/unknown clicks` and `rate limits clicks`.
5. **Hotkey typed into chat** — must not fire the button. Test: Task 7 `isTypingTarget` unit test + live QA step.

---

### Task 1: Icon registry + first 50 icons

**Files:**
- Modify: `src/ui/uiIcons.ts` (export `radial`, `linear`, `line`, `gloss`, `stops`, `GOLD`, `GOLD_LINE`, `SKIN`, `ICONS`, and `nextIconPrefix(): string` wrapping `seq`)
- Create: `src/ui/gameIcons.ts`
- Test: `src/ui/gameIcons.test.ts` (add to `package.json` `test` script)

**Interfaces:**
- Produces: `export type GameIconName = keyof typeof GAME_ICON_DEFS`; `export const GAME_ICON_NAMES: readonly GameIconName[]`; `export function isGameIcon(n: string): n is GameIconName`; `export function gameIconSvg(name: GameIconName, cls?: string): string` (same output contract as `uiIcon`); `export const GAME_ICON_CATEGORIES: Record<string, GameIconName[]>`.
- `GAME_ICON_DEFS` = the 20 existing `ICONS` spread in + new entries.

- [ ] **Step 1: Write failing test** `src/ui/gameIcons.test.ts`: `registry includes all 20 existing ui icons`; `every icon renders an svg` (`gameIconSvg(n)` starts with `<svg`, contains `viewBox="0 0 20 20"`, no `undefined`/`NaN`); `gradient ids are unique across two renders` (ids in `gameIconSvg('flame')+gameIconSvg('flame')` never repeat); `isGameIcon('nope') === false`; `every category entry is a registered icon`; `at least 70 icons`.
- [ ] **Step 2:** `npx.cmd tsx --test src/ui/gameIcons.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement exports + 50 new icons. Categories: `faces` (happy, grin, wink, sad, cry, angry, cool, surprised, sleepy, sick, devil, angel), `hands` (wave, clap, fist, peace, point), `elements` (ice, lightning, water, wind, earth, light, dark, poison, magma, sand, smoke, plant, gravity, quake), `weapons` (bow, arrow, axe, spear, shield, staff, dagger, gun, hammer, scythe), `loot` (coin, coinStack, gem, chest, key, potionRed, potionBlue, potionGreen, scroll). Existing `flame/sword/bomb/star…` join their categories.
- [ ] **Step 4:** Test → PASS. `npx.cmd tsc --noEmit` → no new errors.
- [ ] **Step 5:** Commit `feat(ui): game icon registry with first 50 glossy icons`.

### Task 1b: Icons to ≥100 + contact sheet QA

**Files:** Modify `src/ui/gameIcons.ts`, `src/ui/gameIcons.test.ts`.

- [ ] **Step 1:** Raise test threshold to `GAME_ICON_NAMES.length >= 100`; run → FAIL.
- [ ] **Step 2:** Add ≥ 30 icons: `food` (apple, meat, pizza, cake, bread, fruitMystery), `nature` (sun, moon, cloud, rain, snowflake, tree, flower, mountain), `animals` (cat, dog, bird, fish, dragon, snake, bunny, turtle), `objects` (crown, trophy, bag, map, compass, clock, gift, lightbulb), `symbols` (heart, heartBroken, plus, minus, arrowUp, arrowDown, arrowLeft, arrowRight, lock, unlock, gear, info, warning, question).
- [ ] **Step 3:** Test → PASS.
- [ ] **Step 4: Visual QA:** `npm.cmd run dev`; in the browser console inject a grid of every icon at 20px and 48px; screenshot; check outline/gloss consistency with existing `uiIcons` and legibility at 20px; fix outliers. Nothing committed for the sheet.
- [ ] **Step 5:** Commit `feat(ui): expand game icons to 100+`.

### Task 2: GUI data model + sanitizer

**Files:**
- Create: `src/engine/gui.ts` (shared by client and server; no DOM imports)
- Test: `src/engine/gui.test.ts` (add to `test` script)

**Interfaces:**
- Consumes: `isGameIcon` (Task 1).
- Produces:
  - `export type GuiKind = 'frame'|'text'|'button'|'bar'|'grid'|'icon'`; `export type GuiAnchor = 'tl'|'t'|'tr'|'l'|'c'|'r'|'bl'|'b'|'br'`; `export type GuiFontSize = 'sm'|'md'|'lg'|'xl'`.
  - `export interface GuiElement` exactly as in the spec's Data model (incl. `template?: boolean`).
  - `export const GUI_LIMITS = { maxElements: 300, maxDepth: 6, maxName: 32, maxText: 200, maxGridItems: 100, maxClicksPerSec: 20 } as const`.
  - `export const RESERVED_HOTKEYS: ReadonlySet<string>` = `W A S D V R M P 1 2 3 4 5 6`.
  - `export function sanitizeGui(raw: unknown): GuiElement[]`.

- [ ] **Step 1: Failing tests:** `returns [] for non-array`; `caps at 300 elements`; `drops elements whose parent chain is cyclic or deeper than 6`; `dedupes names (second 'Coins' dropped)`; `truncates text to 200 and name to 32`; `invalid color becomes undefined`; `unknown icon becomes undefined`; `reserved or multi-char hotkey removed, 'z' normalized to 'Z'`; `clamps x/y/w/h to 0..100 and barValue to 0..1`; `unknown kind dropped`; `gridTemplate must reference a template child of that grid else removed`.
- [ ] **Step 2:** `npx.cmd tsx --test src/engine/gui.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Missing parent → element becomes root.
- [ ] **Step 4:** Tests PASS.
- [ ] **Step 5:** Commit `feat(engine): GUI element model and sanitizer`.

### Task 3: GuiState (layers, ops, snapshot)

**Files:** Modify `src/engine/gui.ts`; Test `src/engine/gui.test.ts`.

**Interfaces:**
- Produces:
  - `export type GuiOp = { t: 'text'; n: string; v: string } | { t: 'vis'; n: string; v: 'show'|'hide'|'toggle' } | { t: 'bar'; n: string; v: number } | { t: 'color'; n: string; part: 'bg'|'text'|'border'|'bar'; v: string } | { t: 'icon'; n: string; v: string } | { t: 'gridAdd'; n: string; id: string; icon: string; text: string } | { t: 'gridRemove'; n: string; id: string } | { t: 'gridClear'; n: string }`.
  - `export interface GuiResolved { text?: string; visible?: boolean; bar?: number; bg?: string; textColor?: string; border?: string; barColor?: string; icon?: string; items?: { id: string; icon: string; text: string }[] }`.
  - `export const GUI_ALL = 0xff`.
  - `export class GuiState { constructor(defs: GuiElement[]); apply(slot: number, op: GuiOp): GuiOp | null; snapshot(slot: number): Record<string, GuiResolved>; dropPlayer(slot: number): void; isClickable(slot: number, name: string): boolean }` — `apply` returns the sanitized op actually applied (`toggle` resolved to concrete `show`/`hide` against that slot's effective value) or `null` if ignored; `snapshot` merges shared then slot layer; `isClickable` = exists, is button or grid, and is visible for that slot including ancestors.

- [ ] **Step 1: Failing tests:** `ignores ops for unknown element`; `slot op overrides shared op in snapshot`; `GUI_ALL op visible in snapshot of a slot that never got ops`; `gridAdd caps at 100 items and replaces same id`; `gridRemove and gridClear`; `dropPlayer clears slot layer`; `text op sanitized to 200 chars`; `isClickable false for hidden parent / text element / unknown`; `bar clamps to 0..1`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(engine): per-player GUI state layers`.

### Task 4: customGui through the place contract

Run the `change-impact` skill first (place schema).

**Files:**
- Modify: `server/types.ts:183` (`customGui?: GuiElement[]` next to `customTools` on record and draft types), `server/index.ts:675` (`customGui: sanitizeGui(body.customGui)`), `src/platform/api.ts:870-995` (payload, clean, full record, draft — mirror `customTools`), `src/engine/game.ts:103` (`customPlace.customGui?`), `src/ui/gameClient.ts:212` (pass through), `server/rooms.ts` (republish keeps `customGui` like `persistentWorld`), `server/gameRoom.ts:455` (load `community.customGui` through `sanitizeGui`).
- Test: `server/gameRoom.gui.test.ts` (add to `test` script; harness from `server/gameRoom.datastore.test.ts` `withRepo`).

**Interfaces:**
- Consumes: `sanitizeGui`, `GuiElement` (Task 2).
- Produces: `ServerGameRoom.guiDefs: GuiElement[]`.

- [ ] **Step 1: Failing tests:** `room loads sanitized customGui from published place` (2 valid + 1 invalid → `room.guiDefs.length === 2`); `republish preserves customGui` (model on the existing persistentWorld republish test).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS + `npx.cmd tsc --noEmit` + `npm.cmd run build:server`.
- [ ] **Step 5:** Commit `feat(place): carry customGui through publish, load and republish`.

### Task 5: Script blocks + runtime ops

**Files:**
- Modify: `src/studio/blockScript.ts` (defs after line 194), `src/engine/scriptRuntime.ts` (hooks interface ~line 90, cases after `ui_end_round`, trigger near `triggerClientEvent` ~line 357)
- Test: `src/engine/scriptRuntime.gui.test.ts` (hooks stub from `scriptRuntime.datastore.test.ts`; add to `test` script)

**Interfaces:**
- Consumes: `GuiOp`, `GUI_ALL` (Task 3).
- Produces:
  - Hook `onGuiOp?: (slot: number, op: GuiOp) => void` (`slot` may be `GUI_ALL`).
  - Blocks (`category: 'ui'`): hats `ev_gui_click` {name}, `ev_gui_grid_click` {grid}; reporter `s_gui_item` ("Clicked Item Id"); stacks `gui_set_text` {name, text socket}, `gui_visible` {name, mode select show/hide/toggle}, `gui_set_bar` {name, val number socket}, `gui_set_color` {name, part select bg/text/border/bar, hex}, `gui_set_icon` {name, icon}, `gui_grid_add` {grid, id socket, icon, text socket}, `gui_grid_remove` {grid, id socket}, `gui_grid_clear` {grid}.
  - `public triggerGuiClick(slot: number, name: string, itemId?: string): void` — fires `ev_gui_click` where `fields.name === name`, or `ev_gui_grid_click` where `fields.grid === name` with `itemId` readable via `s_gui_item`. Runs in every mode.
  - Target: `th.playerSlot` when `>= 0`, else `GUI_ALL`. GUI ops are NOT added to `SERVER_ONLY_OPS`.

- [ ] **Step 1: Failing tests:** `gui_set_text emits op for the triggering player`; `op without player context targets GUI_ALL`; `triggerGuiClick runs matching hat only`; `grid click exposes item id via s_gui_item`; `client mode still emits gui ops`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm.cmd test` green.
- [ ] **Step 5:** Commit `feat(scripts): GUI blocks and click hats`.

### Task 6: Netcode + server state

**Files:**
- Modify: `src/engine/netcode.ts` (`PKT_GUI_OP = 18`, `PKT_GUI_CLICK = 19` after `PKT_CLICK_BRICK`; encoders near `encodeRemoteEventPacket`; client decode beside the `PKT_REMOTE_EVENT` branch ~line 3075; `NetworkManager.sendGuiClick`), `server/gameRoom.ts` (hook beside `onFireClient` ~274, join snapshot after `slotToClient.set` ~606, leave ~939, packet handler after `PKT_CLICK_BRICK` ~1059)
- Test: `src/engine/netcode.test.ts`, `server/gameRoom.gui.test.ts`

**Interfaces:**
- Consumes: `GuiState`, `GuiOp`, `GuiResolved`, `GUI_LIMITS` (Tasks 2-3); `triggerGuiClick`, `onGuiOp` (Task 5); `guiDefs` (Task 4).
- Produces: `encodeGuiOpPacket(msg: GuiOp | { t: 'snapshot'; s: Record<string, GuiResolved> }): Uint8Array` (kind byte + UTF-8 JSON, ≤ 16 KB; larger snapshots split into several snapshot packets that merge); `decodeGuiOpPacket(buf: Uint8Array): GuiOp | { t: 'snapshot'; s: Record<string, GuiResolved> } | null` (null on bad JSON/unknown `t`); `encodeGuiClickPacket(name: string, itemId?: string): Uint8Array`; `decodeGuiClickPacket(buf: Uint8Array): { name: string; itemId?: string } | null` (name ≤ 32, itemId ≤ 48). `NetworkCallbacks.onGuiOp?: (msg) => void`; `NetworkManager.sendGuiClick(name: string, itemId?: string): void`.
- Server: `ServerGameRoom.gui: GuiState`; `onGuiOp` → `gui.apply` → send applied op to that client or broadcast for `GUI_ALL`; on join send snapshot; on leave `gui.dropPlayer(slot)`; on `PKT_GUI_CLICK`: token bucket 20/s per slot, `gui.isClickable(slot, name)` else drop, then `scriptRuntime.triggerGuiClick(slot, name, itemId)`.

- [ ] **Step 1: Failing tests:** netcode `gui op round-trips`, `decode rejects garbage`; room `targeted op reaches only that client`, `GUI_ALL op is in a late joiner's snapshot`, `slot reuse starts from defaults`, `rejects hidden/unknown clicks`, `rate limits clicks (25 in one tick → 20 fire)`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm.cmd test`; `npm.cmd run build:server`.
- [ ] **Step 5:** Commit `feat(net): server-authoritative GUI ops and click validation`.

### Task 7: Client GUI layer + game wiring

**Files:**
- Create: `src/ui/gameGuiLayer.ts`
- Modify: `src/engine/game.ts` (hooks ~349: solo/host apply through a local `GuiState` and feed the layer; client: `onGuiOp` → layer; clicks → `net.sendGuiClick` and local `scriptRuntime.triggerGuiClick`), `src/ui/gameClient.ts` (layer container above canvas, below `#gc-hotbar`, chat and mobile controls)
- Test: `src/ui/gameGuiLayer.test.ts` (pure helpers only; add to `test` script)

**Interfaces:**
- Consumes: Tasks 1-3, 6.
- Produces: `export class GameGuiLayer { constructor(host: HTMLElement, defs: GuiElement[], onClick: (name: string, itemId?: string) => void); applyOp(op: GuiOp): void; applySnapshot(s: Record<string, GuiResolved>): void; destroy(): void }`; `export function anchorStyle(el: GuiElement): Record<string, string>`; `export function isTypingTarget(t: EventTarget | null): boolean`.
- Hotkeys: one `keydown` listener on `window`, skipped when `isTypingTarget(e.target)`; `e.key.toUpperCase()` → button name.

- [ ] **Step 1: Failing tests:** `anchorStyle br uses right/bottom`; `anchorStyle c centers with translate`; `isTypingTarget true for input/textarea/contenteditable, false for div` (use plain objects with `tagName`/`isContentEditable`, no DOM).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (text via `textContent`, icons via `gameIconSvg`, grid `overflow-y:auto` + `touch-action:pan-y`, pointer rules per Global Constraints, nothing in the render loop). **Step 4:** PASS.
- [ ] **Step 5: Live QA** (`npm.cmd run dev`, playtest with a test `customGui` injected): click and `Z` hotkey fire a banner script; typing `z` in chat does not; grid scrolls with 30 items; mobile preset: joystick works over the GUI, tapping a frame doesn't rotate the camera; zero console errors; screenshot.
- [ ] **Step 6:** Commit `feat(ui): in-game creator GUI layer`.

### Task 8: Studio UI Editor

**Files:**
- Create: `src/studio/guiEditor.ts` (pattern of `CustomToolEditor` in `src/studio/toolEditor.ts`)
- Modify: `src/ui/studioViews.ts` (mirror `customToolsList` ~259, editor mount ~897, save ~1004, draft ~1117, import ~1179, publish ~1278)
- Test: `src/studio/studio.test.ts`

**Interfaces:**
- Consumes: `GuiElement`, `sanitizeGui`, `RESERVED_HOTKEYS` (Task 2); `GAME_ICON_NAMES`, `GAME_ICON_CATEGORIES`, `gameIconSvg` (Task 1); `GameGuiLayer` (Task 7, canvas preview).
- Produces: `export class GuiEditor { constructor(host: HTMLElement, initial: GuiElement[], onChange: (els: GuiElement[]) => void); getElements(): GuiElement[]; setElements(els: GuiElement[]): void; destroy(): void }`; `export function hotkeyError(key: string): string | null` (pure, for the property field).
- UI: tree (add/delete/reparent/rename, mark template), 16:9 canvas + phone-frame toggle (drag move, corner resize, anchor picker), properties (color presets + hex, font size, radius, text, hotkey with error, bar value/color, grid cols/cell size/template), searchable icon picker by category. Every edit goes through `sanitizeGui` before `onChange`.

- [ ] **Step 1: Failing tests:** `hotkeyError rejects W and 'AB', accepts z`; `sanitizeGui round-trip of an editor-shaped ability bar keeps 3 buttons with Z/X/C`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement editor + wiring. **Step 4:** PASS.
- [ ] **Step 5: Live QA:** build ability bar (Z/X/C buttons with icons), coins text with coin icon, inventory frame with grid + template; save, reload Studio, still there; publish draft; zero console errors; screenshots desktop + phone frame.
- [ ] **Step 6:** Commit `feat(studio): UI editor for creator GUIs`.

### Task 9: RPG starter template + end-to-end check

**Files:** Modify `src/studio/blockScript.ts` (templates near line 251) and the Studio template picker in `src/ui/studioViews.ts`; Test `src/studio/studio.test.ts`.

- [ ] **Step 1: Failing test:** `RPG HUD template references only element names present in its sample GUI`.
- [ ] **Step 2:** Add template "RPG HUD": on spawn set `Coins` text from `Saved Player Data coins`; `ev_gui_click AbilityZ` → banner + `gui_set_bar CooldownZ`; coin touch → `Add Player Data coins` + update text + `gui_grid_add Inventory`. Choosing it also applies its sample `customGui` only when the place has no GUI yet. Test PASS.
- [ ] **Step 3: E2E:** Studio → template → solo playtest; then local multiplayer with two tabs: coins/inventory independent per player; leave + rejoin repopulates from saved data; screenshots.
- [ ] **Step 4:** `npm.cmd test`, `npx.cmd tsc --noEmit`, `npm.cmd run build` all green. Commit `feat(studio): RPG HUD starter template`.
