# Roadblocks

**Roadblocks** is a full-stack 3D game platform featuring an **Online Platform Mode** (cloud accounts, live WebSocket servers, community catalog, friends, profiles, and published places) and a cleanly separated **Offline Sandbox Mode** (local profile, solo + AI bots, local Studio, and LAN/P2P multiplayer).

## Features
- **Clear Online vs. Offline Mode Separation**: Explicit first-launch Mode Chooser and persistent switcher with distinct visual chrome, isolated storage (`roadblocks_online_*` vs `roadblocks_offline_*`), and 1-click import of offline Studio drafts to Online Mode.
- **Official Platform Accounts**: `Roadblocks` (core places & badges), `Klautthe` (catalog hats, apparel, and bundles), and `Jemni` (catalog faces), plus real player accounts with salted `scrypt` auth, daily `+15 Tix`, and `Player [randomID]` guest profiles.
- **12,000-Brick Game Studio**: Build worlds up to `12,000` bricks with a preallocated 3D spatial hash physics grid, frustum culling, 100-step delta undo/redo, brick tags, multi-select, box-fill/extrude, and compact packed serialization.
- **Roadblocks Blocks (Visual Scripting IDE)**: Drag-and-drop Scratch-style visual block scripting wired directly into the 3D engine (Events, Control, World & Bricks, Player & Combat, Sensing, Operators, Variables, UI/Audio/Rounds) with 5 built-in templates and a deterministic sandboxed runtime.
- **Catalog & Player Economy**: Procedural 3D hats, faces, T-shirts, bundles, live 3D "Try On" preview, and a 16×16 pixel-art T-Shirt creator with 70% Tix creator revenue share.

## Local Development
```bash
npm install --legacy-peer-deps
npm run build
npm start
# Open http://localhost:3000
```
- **Offline Standalone**: Open `dist/index.html` directly in Chrome or Edge.
- **Optional LAN Directory Helper**: `node lan-signal.mjs 3001`

## Free-Tier Cloud Deployment (Render / Koyeb / Fly.io)
1. **Optional PostgreSQL**: Create a free PostgreSQL database on Neon or Supabase and set `DATABASE_URL`. (If unset, Roadblocks automatically persists to `./data/roadblocks.json`.)
2. **Render**: Deploy directly using `render.yaml` (`npm run build` + `npm start`).
3. **Koyeb / Fly.io**: Deploy using `Dockerfile` — serves both the static frontend (`dist/`) and `/api/*` + `/ws` on a single `PORT`.
