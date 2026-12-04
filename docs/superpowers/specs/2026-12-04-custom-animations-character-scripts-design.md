# Custom Animations + Character Scripts — Design

Date: 2026-12-04 · Status: scope fixed by the brief (side session); calls marked *(call)* are the builder's.
Plan: `docs/superpowers/plans/2026-12-04-custom-animations-character-scripts.md`.

## Intent
Creators want players' characters to *do* and *look like* place-specific things: emotes, sit/dance/attack poses,
costumes, giant/tiny bodies, team uniforms, place-built hats. Today the avatar is the user's saved catalog look plus
a fixed procedural walk cycle. This adds (1) a Studio tool to author keyframe animations saved with the place and
played in-game by scripts, and (2) script blocks that change a player's character at runtime, replicated to everyone.

## Goals
- Studio **Animations** view: list/add/rename/delete animations, set duration + loop, add/remove keyframes on a
  timeline, pose joints with sliders, live 2D preview (front + side), saved with the place (draft, publish, playtest).
- Script blocks (Player & Combat): play/stop animation, body part color, body scale, attach/clear place-built
  accessories, hide/show avatar hat or shirt, reset character.
- Changes replicate to all players (dedicated server + LAN host), including late joiners; cleared when a slot is reused.

## Non-goals / anti-goals
- **No change** to the Avatar page, Catalog UI/data, `HAT_DEFS`/`TSHIRT_DEFS`/`FACE_DEFS`, or the user's saved
  avatar. Overrides live only in the running world (`world.pLook`), never persisted to the account.
- No giving catalog items through scripts (would bypass the economy).
- No physics change: body scale is visual only *(call — collision stays R6-sized; upgrade later if needed)*.
- No torso rotation / IK / blending between animations *(call — smallest rig that covers emotes)*.

## Rig (animation channels)
11 channels, degrees, *(call)* semantic signs so data is side-agnostic:
`headPitch` (+ = nod down), `headYaw` (+ = turn left), `lArmSwing`, `lArmRaise`, `rArmSwing`, `rArmRaise`,
`lLegSwing`, `lLegRaise`, `rLegSwing`, `rLegRaise` (swing + = forward, raise + = outward), `rootY` (studs, ±3).
Renderer maps swing → limb pitch `-deg`, raise → roll `side * deg` (Euler order already `Ry·Rx·Rz`).
Hats follow head yaw but not pitch *(call — pushHat frame is yaw-only)*; held tools follow arm swing, not raise.

## Data
```ts
interface CustomAnimation { id: string; name: string; duration: number; loop: boolean; keys: { t: number; p: number[] }[] }
```
Stored as `customAnimations?: CustomAnimation[]` on the place (types, publish, draft, offline, playtest),
sanitized by `sanitizeAnimations` (≤32 anims, ≤64 keys, duration 0.1–30 s, values clamped, keys sorted).
Sampling: smoothstep-eased interpolation between surrounding keys; loop wraps, non-loop returns `false`
after `duration` (renderer falls back to the normal walk pose) — stateless, no per-frame allocation.

## Character look (runtime state)
```ts
interface CharLook { colors: number[6] /* palette idx or -1 */; w: number; h: number; hideHat: boolean;
  hideShirt: boolean; acc: { tag: string; part: CharPart; x: number; y: number; z: number }[] /* ≤6 */;
  anim: string; animSeq: number }
```
`world.pLook[slot]` (null = untouched) + `world.pLookAnimStart[slot]` (simTime when `animSeq` changed).
Accessories: the place's bricks with that tag are drawn on the chosen body part, anchored at the tagged bricks'
AABB center + offset, following yaw/limb rotation (quaternion compose), any brick shape; ≤48 bricks drawn per
accessory. Creators hide the template with "Set Bricks Active false" or build it out of view.

## Script blocks (server-only ops)
`p_play_anim(name)`, `p_stop_anim`, `p_body_color(part: Head|Torso|Left Arm|Right Arm|Left Leg|Right Leg|Shirt|Pants|All, colorIdx)`,
`p_body_scale(width, height)` clamped 0.5–2, `p_add_accessory(tag, part, x, y, z)`, `p_clear_accessories`,
`p_avatar_item(item: Hat|Shirt, mode: Hide|Show)`, `p_reset_character`.
Runtime mutates `world.pLook[s]` then calls hook `onCharLook(slot)`.

## Replication
New packet `PKT_CHAR_LOOK = 20`: `[20, slot, json(CharLook|null)]`. Server/LAN host broadcast on every change;
on join: clear the slot (unless reconnect-restored), broadcast its look, send all other non-null looks to the joiner.
Clients `sanitizeLook` every packet (trust boundary) and restart the animation clock when `animSeq` changes.

## Approaches considered
1. **Look snapshot per slot over one JSON packet (picked)** — tiny, idempotent, late-join trivial, mirrors GUI ops.
2. Per-op deltas (like GUI ops) — smaller packets but needs server-side replay for late joiners; more code.
3. Encode into the binary snapshot stream — per-tick cost for rarely-changing data; rejected.
Accessories: tagged place bricks (picked, reuses Studio building) vs a new accessory mesh editor (far bigger).
Animation preview: 2D canvas orthographic front+side (picked, zero renderer coupling) vs embedding a WebGL view.

## Left to the builder
UI layout of the Animations view; a demo "Wave" animation seeded when the list is empty *(call)*.
