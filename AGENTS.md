# Roadblocks — project instructions (synced with CLAUDE.md)

Classic-brick 3D game platform: custom WebGL2/WebGPU engine (no Three.js), 60k-brick Studio, catalog/avatars, WebSocket multiplayer. Prod: GitHub Pages frontend (`https://htm-dot.github.io/roadblocks/`) + self-hosted PC backend via Cloudflare Tunnel (`scripts/host-pc.mjs`, endpoint published to `origin/server-endpoint`).

## Commands
- Typecheck: `npx tsc --noEmit` (known pre-existing noise: `pg` typings in `server/`, duplicate imports in `physics.test.ts` from `df85ce5`)
- Tests: `npx tsx src/engine/physics.test.ts` (also `netcode.test.ts`, `physicsBackend.test.ts`, `src/studio/sfxSynth.test.ts`, `src/engine/audio/audio.test.ts`)
- Dev: `npm run dev` (Vite; port 3000 is often taken, it falls back to 3001)
- Deploy: `/ship` skill — only when the user asks (push to `main` for GitHub Pages + rebuild/restart PC server via `scripts/host-pc.mjs`)
- Workflow: `/roadblocks <pedido>` skill — adaptive project workflow (mandatory `using-superpowers` + `ponytail` + `agy-customizations`)

## Rules
- Never commit secrets or `DATABASE_URL`.
- `server/inline-html.ts` is legacy generated output (~0.5 MB): never hand-edit it, exclude it from searches.
- Claude Code edits this folder in parallel: `git fetch` before committing, read a file right before editing it.
- Files use CRLF (`core.autocrlf`). In patch scripts normalize `\r\n` and never pass a replacement string containing `$` to `String.replace` (use split/join).
- On Windows PowerShell, use `npx.cmd` / `npm.cmd` (ExecutionPolicy blocks `.ps1` shims) and `C:\Program Files\nodejs\node.exe` (Nodist shim is 20.10; system Node is 24+).
- Engine hot paths (`instanceBuilder.ts`, renderers) must not allocate per frame; a new render batch must be wired into BOTH `rendererWebGL2.ts` and `rendererWebGPU.ts` (incl. the WebGPU shadow pass).

## Catalog accessories (creator Klautthe)
Geometry lives in `pushHat` (`src/engine/instanceBuilder.ts`); keep `HAT_TOP` in sync with item heights; definitions in `HAT_DEFS` (`src/engine/avatar.ts`). Visual QA with the `accessory-lab` skill, review with the `art-director` agent.
