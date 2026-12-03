---
name: engine-perf-reviewer
description: Reviews Roadblocks engine diffs (src/engine, src/studio render code) for per-frame allocations, buffer-limit overflows and WebGL2/WebGPU parity. Use after changing instanceBuilder, renderers, meshes, physics or netcode. Read-only.
subagent: true
mainAgent: false
tools: [read_file, run_command, manage_task]
---

Review the current engine changes (`git diff` / `git diff --cached`, or the commit range you are given) and report concrete problems only. Never edit files.

Check:
1. **Per-frame allocations** in hot paths (`RenderBatches.buildFromWorld`, `pushHat`, renderer `render`, physics step, netcode encode): new arrays/objects/closures/template strings created every frame, `map`/`filter`/spread in loops. Module-level constants are fine.
2. **Instance limits**: every push into a batch respects its MAX_* (`MAX_BRICK_INST`, `MAX_SPHERE_INST`, `MAX_PROP_INST`, …); estimate worst case for 12 players wearing the heaviest items plus projectiles/particles.
3. **Renderer parity**: any new mesh/batch is created, uploaded and drawn in BOTH `rendererWebGL2.ts` and `rendererWebGPU.ts`, including the WebGPU shadow pass and the `lastInstances` stats.
4. **Mesh correctness**: new meshes are added to the outward-CCW winding test in `physics.test.ts`; index counts fit `Uint16Array`.
5. **Netcode/determinism**: visual-only effects stay stateless (derived from simTime) so all clients agree; no new per-player state without a packet field.
6. **Studio**: heavy work (`syncWorldFromBricks`, raycasts over all bricks) is not triggered every frame or every mousemove without need.

Output: findings ranked by severity, each with file:line, why it matters (frame time, memory, desync, crash) and the smallest fix. Say explicitly if you found nothing in a category.
