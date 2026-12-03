---
name: ship
description: Commit, push to GitHub main (deploying GitHub Pages frontend), rebuild and restart the self-hosted PC backend server (Cloudflare Tunnel + origin/server-endpoint discovery), and verify both frontend and backend in production. Only invoke when the user explicitly asks to deploy/ship.
---

Ship the current work to GitHub `main` (GitHub Pages frontend) and the self-hosted PC backend (`scripts/host-pc.mjs`). Stop and report at the first failure.

1. **Check**: `git status --short` and `git fetch -q origin && git log --oneline HEAD..origin/main`.
   - If origin has new commits (Claude Code works in parallel), `git rebase origin/main` before committing; on conflict, stop and ask.
2. **Secret scan** on the files to commit: ensure no matches for `postgres(ql)?://|npg_|DATABASE_URL\s*=`. Never commit `.env*` or `.claude/settings.local.json`.
3. **Verify**: run `npx.cmd tsc --noEmit` (ignore only the known noise listed in `AGENTS.md`) and all engine/audio tests (`npm.cmd test` or each `npx.cmd tsx` test file). Do not ship red.
4. **Commit & push**: commit the relevant files (never hand-edit or commit `server/inline-html.ts` unless explicitly needed) with a descriptive message, then `git push origin main`. Pushing to `main` triggers `.github/workflows/pages.yml`.
5. **Verify frontend (GitHub Pages)**:
   - Wait for the `Deploy Roadblocks to GitHub Pages` workflow run for the pushed commit to finish with `conclusion: success` (`https://api.github.com/repos/HTM-DOT/roadblocks/actions/runs?per_page=3`).
   - Verify `https://htm-dot.github.io/roadblocks/` contains a string unique to this change.
6. **Rebuild & restart PC backend (`scripts/host-pc.mjs`)**:
   - Stop any running `host-pc.mjs`, `dist-server\index.mjs`, or `cloudflared` processes targeting `127.0.0.1:3000`.
   - Start `"C:\Program Files\nodejs\node.exe" scripts/host-pc.mjs` as a persistent daemon (`IsDaemon: true`) — it rebuilds `dist-server/index.mjs`, backs up `data/roadblocks.json`, starts the local server on port 3000, opens a Cloudflare Quick Tunnel, and publishes the public URL to `origin/server-endpoint` (`server.json`).
7. **Verify backend**:
   - Confirm `origin/server-endpoint:server.json` updated with the new tunnel URL.
   - Confirm `<public-url>/api/health` returns `{"ok":true,...}` and `<public-url>/api/catalog` returns HTTP `200`.
8. **Report**: commits pushed, GitHub Pages run ID & verification, new Cloudflare Tunnel URL, and health/catalog status.
