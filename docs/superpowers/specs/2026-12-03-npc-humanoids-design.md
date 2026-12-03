# Humanoid NPCs + classic surfaces (2026-12-03)

## NPCs
- Separate pool of `MAX_NPCS = 32` on `WorldState` (`n*` arrays), not player slots.
- Studio part **NPC Spawner** (`BF_NPC_SPAWN`): editor-only marker; `loadCustomPlace` spawns a humanoid at its base and does not build the brick (same on server and client, so brick indices stay aligned).
- Config packed in the brick's Int16 `param` (`encodeNpcParam`/`decodeNpcParam`): mode (Idle/Patrol/Enemy), HP 25–800 (step 25), damage 0–155 (step 5), speed 4–18 (step 2). Torso color = spawner color.
- Behaviors: Idle faces players within 12 studs; Patrol wanders within 14 studs of home; Enemy chases the nearest player within 60 studs and swings every 0.9 s.
- Damage: Linked Sword, custom melee, pellets/custom projectiles, explosions. Respawn at home after 5 s. Enemies only hurt players where pellets do (`mode !== MODE_HUB || standalonePlace`).
- Server-authoritative; snapshot carries an optional NPC section (15 B/NPC) after the physics-modifiers section; clients dead-reckon between snapshots.
- Rendering reuses the brick and head batches (`MAX_HEAD_INST` 48), so no new render batch.

## Classic surfaces
Materials 7 Inlet, 8 Weld, 9 Glue, 10 Universal: shader-only patterns on top and bottom faces (WebGL2 + WebGPU), available in the Studio material dropdown, the `mat` command and the "Set Bricks Material" block.

## Not covered
NPC pathfinding, wedge/truss-aware NPC collision, beam-tool hits on NPCs, script blocks driving NPCs.
