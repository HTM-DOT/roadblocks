---
name: ship-neon
description: Commit, push and deploy Roadblocks to Neon Functions, verify production, then commit the regenerated inline HTML. Only invoke when the user explicitly asks to deploy/ship.
---

Ship the current work to GitHub `main` and production. Stop and report at the first failure.

1. **Check**: `git status --short` and `git fetch -q origin && git log --oneline HEAD..origin/main`.
   - If origin has new commits (Claude Code works in parallel), `git rebase origin/main` before committing; on conflict, stop and ask.
2. **Secret scan** on the files to commit: `grep -lE "postgres(ql)?://|npg_|DATABASE_URL\s*=" <files>` must print nothing. Never commit `.env*` or `.claude/settings.local.json`.
3. **Verify**: `npx tsc --noEmit` (ignore only the known noise listed in `AGENTS.md` / `CLAUDE.md`) and the engine tests. Do not ship red.
4. **Commit** the relevant files (not `server/inline-html.ts` yet) with a descriptive message, then `git push origin main`.
5. **Deploy**: `npm run deploy:neon` (builds the client, regenerates `server/inline-html.ts`, deploys function `roadblocks` to project `hidden-rice-32653580`). Expect `Status completed` and note the Deployment ID.
6. **Verify production** (`https://br-little-butterfly-bc9r41rt-roadblocks.compute.c-16.us-east-1.aws.neon.tech/`):
   - `curl -s <url> | grep -o "<a string unique to this change>"` must match;
   - `curl -s -o /dev/null -w "%{http_code}" <url>/api/catalog` must be `200`.
7. **Sync generated HTML**: commit `server/inline-html.ts` as `Regenerate inline HTML for Neon deploy #<id>` and push.
8. Report: commits pushed, deployment ID, what was verified and what was not.
