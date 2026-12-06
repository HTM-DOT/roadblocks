---
name: roadblocks
description: >-
  Adaptive generic workflow command for roadblocks-platform, hardened for both
  engineering and design. Mandatorily activates using-superpowers, ponytail, and
  agy-customizations, then routes any request (engineering, engine/render, backend/Neon,
  UI/UX design, 3D catalog accessories, product/game design, customizations, review,
  or deploy) through the right skills, agents, guardrails, and verification.
argument-hint: "<pedido> [ponytail:lite|full|ultra]"
---

# Roadblocks Adaptive Workflow (`/roadblocks`)

Generic, self-adapting workflow for `roadblocks-platform`, hardened for **Engineering** and **Design**. Every run **must** bootstrap the three mandatory foundations first, classify the request, and execute every matching lane.

## 0. Mandatory Bootstrap (Non-Negotiable)

Before answering, asking clarifying questions, or exploring code, read and activate all three:

1. **`using-superpowers`** — Check every available skill before acting. If a skill even *might* apply (≥1%), invoke it and announce `"Using [skill] to [purpose]"`. Process skills (`brainstorming`, `systematic-debugging`) always run before implementation skills.
2. **`ponytail`** — Active for the whole session at level `full` (or `lite`/`ultra` if passed in arguments). Solve the full problem with the smallest complete diff: reuse existing codebase helpers, zero unrequested abstractions/config, grep all callers before bug fixes, add a small test/assert for non-trivial logic, and end the final reply with 1–2 lines stating what was skipped/not checked and any risk.
3. **`agy-customizations`** — Keep Antigravity customization conventions active: workspace customizations live in `.agents/` (mirrored to `.claude/` in this repo), follow progressive disclosure, and respect workspace > global > built-in precedence. This skill is not in the Claude Code skill list; read `C:\Users\gabri\.gemini\antigravity\builtin\skills\agy-customizations\SKILL.md` directly. Read it whenever the task touches skills, rules, agents, hooks, plugins, or MCP configs.

## 1. Classify & Route the Request

Pick **every** lane that matches the request (combine Engineering + Design lanes when a task spans both):

### Engineering Lanes
| Request Type | Mandatory Skills / Agents / Tools | Guardrails & Verification |
| :--- | :--- | :--- |
| **Feature / multi-step engineering** | `brainstorming` → `writing-plans` (for multi-step) → `test-driven-development`; `documentation-lookup` (Context7) before using WebGPU, Rapier3D, React 19, Tailwind 4, or Neon APIs | Check blast radius with `change-impact` before touching shared contracts, schemas, auth, or netcode. |
| **Bug fix / regression** | `systematic-debugging` | Grep every caller of any function touched; fix root cause once; add a regression check. |
| **Engine / render / physics / netcode / audio** (`src/engine/`, Studio renderers) | `engine-perf-reviewer` subagent after edits | Zero per-frame allocations in `instanceBuilder.ts` and renderers; wire any new render batch into **both** `rendererWebGL2.ts` and `rendererWebGPU.ts` (including WebGPU shadow pass). Run `npm test`. |
| **Backend / Storage / API** (`server/`, `scripts/host-pc.mjs`) | `backend-patterns`; `change-impact` (schema/API); `security-review` (auth, user input, economy) | Never commit secrets, `.env*`, or `DATABASE_URL`. Prod runs locally via `scripts/host-pc.mjs` (local-file storage + Cloudflare Tunnel). Run `npm run build:server` if server entrypoints/imports change. |
| **Code review / audit / refactor** | `ponytail-review` (diff) or `ponytail-audit` (repo) | Read connected callers/files, not only the diff. |
| **Workspace customizations** (skills, rules, agents, hooks, MCP) | `agy-customizations` + `writing-skills` (for skills) | Mirror `.agents/` ↔ `.claude/` and keep `AGENTS.md` ↔ `CLAUDE.md` in sync. |
| **Deploy / ship** *(only when user explicitly asks)* | `/ship` (project skill, `disable-model-invocation: true`: the user must type `/ship`; Claude cannot invoke it) | Never deploy unprompted; pushes to `main` (GitHub Pages) and rebuilds/restarts `scripts/host-pc.mjs`. |

### Design Lanes
| Design Type | Mandatory Skills / Agents / Tools | Guardrails & Visual QA |
| :--- | :--- | :--- |
| **UI / UX & Web Design** (Studio HUD, catalog UI, modals, landing, pages) | `brainstorming` (visual direction) → `hallmark` (for net-new pages or explicit redesigns; not in the Claude Code skill list, read `C:\Users\gabri\.agents\skills\hallmark\SKILL.md` directly) + `ecc:frontend-patterns` (React/Tailwind/Motion) + `unslop:unslop` (anti-AI-slop guardrail for user-facing copy and UI text) | Reuse existing UI tokens/components on existing screens. **Mandatory live QA**: start dev server (`npm run dev`, port 3000/3001) and verify layout, contrast, interactive states, and zero console errors via the built-in browser (`mcp__Claude_Browser__*`) or the `chrome-devtools` MCP (`mcp__plugin_ecc_chrome-devtools__*`, loaded via ToolSearch). |
| **3D / Catalog Accessories** (`pushHat`, `HAT_DEFS`, `HAT_TOP`) | `accessory-lab` skill + `art-director` subagent | Keep `HAT_TOP` in sync with item heights in `src/engine/instanceBuilder.ts` and `HAT_DEFS` in `src/engine/avatar.ts`. Do not mark done without rendered angle/portrait QA and `art-director` ship verdict. |
| **Product / Game / System Design** (mechanics, economy, Studio tools, multiplayer flows) | `brainstorming` → concise spec in `docs/superpowers/specs/` → `writing-plans` in `docs/superpowers/plans/`; optional spec review with EGM (`/egm:egm-brainstorm`, `/egm:egm-review`; repo: https://github.com/google/elephant-goldfish-model, plugin `egm@egm`) | Lock constraints, edge cases, and invariants before writing code; keep specs scoped (Ponytail). |

## 2. Roadblocks Workspace Guardrails

- **Parallel editing**: Antigravity and Claude Code share this workspace. Always read a file right before editing it, and run `git fetch` before committing.
- **Generated files**: Never hand-edit `server/inline-html.ts` (~0.5 MB, generated by `npm run build:inline`) and exclude it from searches.
- **Line endings**: Repo uses CRLF (`core.autocrlf`). In patch scripts, normalize `\r\n` and never pass replacement strings containing `$` to `String.replace` (use `split`/`join`).

## 3. Execution Loop

1. **Scope check (Ponytail)**: Read the target code and list every caller, test, fixture, config, and export the change touches. Do not expand scope beyond what was asked.
2. **Track multi-step work**: Use `update_plan` in Claude Code (`update_steps` is the Antigravity name; use it only when running via `agy`) for 3+ step plans.
3. **Implement**: Apply the smallest complete change following every active Engineering and Design lane.
4. **Verify (`verification-before-completion`)**:
   - Run `npx tsc --noEmit` (ignore only the known pre-existing noise listed in `AGENTS.md`).
   - Run `npm test` (or targeted `npx tsx <test>` for the touched subsystem).
   - Run `npm run build` when touching bundler config, imports, or `server/`.
   - Run lane-specific QA (`engine-perf-reviewer`, built-in browser or `chrome-devtools` visual check, `accessory-lab` + `art-director`) whenever applicable.
   - Never claim fixed/passing without observed command/visual output.

## 4. Closeout Format

- Summarize what changed with clickable `file://` links and exact verification results.
- **Ponytail closing (mandatory, 1–2 lines)**: state what was skipped or not checked, and any risk the user must know.
