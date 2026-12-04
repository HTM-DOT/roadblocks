# Custom Animations + Character Scripts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Studio keyframe animations saved with the place + script blocks that restyle/animate a player's character, replicated in multiplayer.

**Architecture:** Pure data/logic module `src/engine/charLook.ts` (types, sanitizers, sampler). Runtime mutates `world.pLook[s]` and fires `onCharLook(slot)`; hosts broadcast a JSON `PKT_CHAR_LOOK`; clients sanitize and store. `instanceBuilder` reads look + animation per frame with preallocated scratch.

**Tech Stack:** TypeScript, custom WebGL2/WebGPU instancing (existing brick/prop/wedge batches only — no new render batch), node `tsx` tests.

**Spec:** `docs/superpowers/specs/2026-12-04-custom-animations-character-scripts-design.md`

## Global Constraints
- Do not touch `src/ui/` avatar/catalog views, `HAT_DEFS`, `TSHIRT_DEFS`, `FACE_DEFS`, saved avatars.
- No per-frame allocation in `instanceBuilder.ts`; reuse existing batches (no renderer change needed).
- Limits: ≤32 animations, ≤64 keys, duration 0.1–30 s, 11 channels, ≤6 accessories, ≤48 bricks drawn per accessory, scale 0.5–2, tag ≤32 chars, anim name ≤32 chars.
- CRLF files; read before edit; never include `scripts/host-pc.mjs` in commits.

## Review Focus
- Animation name not found / list empty → default walk pose, no crash (Task 1 `findAnimation` null + Task 4 guard test).
- Malformed `PKT_CHAR_LOOK` JSON from the wire → ignored (Task 3 decode test).
- Slot reused by a new player → previous look cleared everywhere (Task 3 join path).
- Accessory tag with no bricks / >48 bricks → nothing drawn / capped (Task 4 test).
- Client-mode script calling a character op → blocked (Task 2 test).

---

### Task 1: `charLook.ts` data module
**Files:** Create `src/engine/charLook.ts`, `src/engine/charLook.test.ts`.
**Produces:** `ANIM_CHANNELS` (11), `CHAR_PARTS`, `type CharPart`, `interface CustomAnimation`, `interface CharLook`,
`defaultLook()`, `sanitizeLook(raw: unknown): CharLook | null`, `sanitizeAnimations(raw: unknown): CustomAnimation[]`,
`sampleAnimation(anim, t, out: Float32Array): boolean`, `findAnimation(list, name): CustomAnimation | null`.
- [ ] Tests: sanitize clamps/sorts/caps; key times return key values; midpoint = average; loop wraps; non-loop past duration → false; empty keys → false; sanitizeLook rejects non-objects, caps acc at 6.
- [ ] Implement; `npx tsx src/engine/charLook.test.ts` passes.

### Task 2: Runtime blocks + world state
**Files:** `src/engine/physics.ts` (`pLook`, `pLookAnimStart`, `customAnims`, `setPlayerLook(slot, look|null)`), `src/engine/scriptRuntime.ts` (hook `onCharLook?: (slot: number) => void`, 8 opcodes in `SERVER_ONLY_OPS`), `src/studio/blockScript.ts` (8 block specs).
- [ ] Tests: `p_body_color Shirt 3` → colors torso+arms = 3, hook fires once; `p_play_anim` twice → animSeq +2; `p_body_scale 9 0.1` → 2/0.5; `p_reset_character` → null; client mode → no change.

### Task 3: Replication
**Files:** `src/engine/netcode.ts` (`PKT_CHAR_LOOK = 20`, `encodeCharLookPacket`, `decodeCharLookPacket`, client handler, LAN host join sync), `server/gameRoom.ts` (hook broadcast; join: clear + broadcast + send others), `src/engine/game.ts` (host broadcast; `world.customAnims` from customPlace).
- [ ] Tests: round trip; garbage JSON → null; wrong kind → null.

### Task 4: Rendering
**Files:** `src/engine/instanceBuilder.ts` player loop: colors, scale, hide hat/shirt, pose from scratch `Float32Array(11)`, limb roll, accessories via quaternion compose.
- [ ] Test: player with accessory tag of 1 brick adds 1 opaque brick; missing anim name doesn't throw. engine-perf-reviewer on diff.

### Task 5: Persistence + Studio editor
**Files:** `server/types.ts`, `server/index.ts`, `src/platform/api.ts`, `src/ui/gameClient.ts`, `src/engine/game.ts`, `src/ui/studioViews.ts` (view `anims`), create `src/studio/animEditor.ts` (`AnimationEditor(host, list, onChange)`, `render()`, `getAnimations()`, `setAnimations()`).
- [ ] Live QA: create anim, pose keys, preview, playtest with `p_play_anim`.

### Task 6: Verify
- [ ] `npx tsc --noEmit`, all tests, `npm run build`, browser QA screenshot.
