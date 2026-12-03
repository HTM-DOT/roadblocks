# Economy Update (Single Currency, Limited, Limited-U, Resale & Trades) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate dual-currency item pricing and launch Limited (including 24h scheduled countdowns), Limited-U (fixed stock + serials), R$ resale with 30% fee & RAP, and player-to-player trades with R$ sweetener.

**Architecture:** All economy state (`limitedMeta`, `limitedInstances`, `trades`) lives in the existing `DbStateSnapshot` in `server/db.ts` (compatible with local JSON and Neon Postgres JSONB) with an in-memory sequential mutex (`withEconomyLock`) that reloads from Postgres before mutating and calls `flushNow()` immediately. Pure pricing/fee/RAP helpers live in `src/platform/economy.ts`, authoritative server mutations live in `server/economy.ts`, and UI integrates into `catalogViews.ts`, `socialViews.ts`, `portalApp.ts`, and a new `src/ui/tradeViews.ts`.

**Tech Stack:** TypeScript, Node `node:test` + `tsx`, Express, Tailwind CSS, existing `RoadblocksRepository` (`server/db.ts`).

**Spec:** [2026-12-02-economy-limiteds-design.md](file:///c:/Users/gabri/Documents/roadblocks-platform/docs/superpowers/specs/2026-12-02-economy-limiteds-design.md)

## Global Constraints

- Zero new dependencies; use existing Node/Express/TypeScript/Tailwind stack.
- Every catalog item has strictly one currency: `'free' | 'tix' | 'bux'` (never both Tix and R$).
- Limited / Limited-U resale and trade R$ sweeteners are strictly in `R$` with a **30% platform fee** (`Math.floor(gross * 0.7)`).
- Minimum resale price is `2 R$`, max `1_000_000 R$`; trades allow max `4` instances per side and require >= `1` instance total.
- Official system accounts (`isOfficial: true`: `Roadblocks`, `Klautthe`, `Jemni`) are excluded from Limited instance minting and trading.
- Offline Sandbox (`src/platform/store.ts`) respects single-currency pricing and hides/blocks resale and trading.
- Document the single-snapshot multi-container concurrency limit in `server/db.ts` with `shortcut: single-snapshot JSONB lock; migrate limitedInstances/trades to SQL rows if multi-instance Neon concurrency causes conflicts`.
- Never hand-edit `server/inline-html.ts`.

## Review Focus

1. **R$-only items misidentified as free:** Legacy `costTix === 0` checks in `server/index.ts` (`PUT /api/profile`), `src/platform/store.ts`, `src/ui/catalogViews.ts`, and `src/ui/portalApp.ts` could let players equip or buy R$-only items for free -> pinned by Task 1 & Task 3 tests.
2. **Double-spending / race on last Limited-U copy or resale listing:** Two concurrent requests buying `#25/25` or the same resale listing must never mint `#26` or double-sell -> pinned by Task 2 tests (`withEconomyLock` + stock/owner re-check).
3. **Stale pending trades after resale or competing trade:** Accepting Trade A or selling an instance on resale must automatically cancel any other `pending` trade referencing that instance -> pinned by Task 2 tests.
4. **Losing last copy while equipped:** Selling or trading away the last copy of a Limited hat/face/tshirt must remove it from `ownedHats`/`ownedFaces`/`ownedTShirts` and reset the equipped `avatar` slot to `0` -> pinned by Task 2 tests.
5. **24h countdown expiry & bundle bypass:** Once `Domino Crown` or `Valkyrie Helm` reaches `scheduledLimitedAt`, official purchase of the item AND of `Domino Champion Bundle` must be rejected and existing real owners must receive 1 instance each (idempotently, never duplicated on restart) -> pinned by Task 2 tests.

---

### Task 1: Single-Currency Catalog Definitions & Pure Economy Rules

**Files:**
- Modify: `src/engine/avatar.ts:43-180`
- Create: `src/platform/economy.ts`
- Modify: `src/platform/store.ts:212-295`
- Test: `src/platform/economy.test.ts`

**Interfaces:**
- Consumes: `HAT_DEFS`, `FACE_DEFS`, `TSHIRT_DEFS`, `BUNDLE_DEFS` in `src/engine/avatar.ts`
- Produces:
  - `export type ItemCurrency = 'free' | 'tix' | 'bux';` in `src/engine/avatar.ts`
  - `HatDef`, `FaceDef`, `TShirtDef`, `BundleDef` with `currency: ItemCurrency; price: number;` (removing `costTix`, `costBux`, `buxOnly`), plus optional `limitedScheduleHours?: number` (`hat:7`, `hat:9` = `24`) and `limitedUStock?: number` (`hat:15` = `25`)
  - `export function isItemFree(def: { currency: ItemCurrency; price: number }): boolean`
  - `export function formatItemPrice(def: { currency: ItemCurrency; price: number }): string`
  - `export function getOfficialItemDef(itemKey: string): { kind: 'hat' | 'face' | 'tshirt'; id: number; name: string; currency: ItemCurrency; price: number; badgeReq?: string; limitedScheduleHours?: number; limitedUStock?: number } | null`
  - `src/platform/economy.ts`:
    - `MARKET_FEE_RATE = 0.30`, `MIN_RESALE_PRICE_BUX = 2`, `MAX_RESALE_PRICE_BUX = 1_000_000`, `MAX_TRADE_ITEMS_PER_SIDE = 4`, `TRADE_EXPIRY_MS = 7 * 86_400_000`, `RAP_WINDOW = 10`
    - `export function computeSellerPayout(grossBux: number): { net: number; fee: number }`
    - `export function computeRap(recentSales: readonly number[]): number | null`
    - `export function validateResalePrice(raw: unknown): { ok: true; price: number } | { ok: false; error: string }`
    - `export function formatCountdown(msRemaining: number): string`

- [ ] **Step 1: Write the failing test in `src/platform/economy.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HAT_DEFS, FACE_DEFS, TSHIRT_DEFS, BUNDLE_DEFS,
  isItemFree, formatItemPrice, getOfficialItemDef,
} from '../engine/avatar';
import {
  computeSellerPayout, computeRap, validateResalePrice, formatCountdown,
} from './economy';

test('Catalog defs enforce single currency and exact remapped prices', () => {
  for (const list of [HAT_DEFS, FACE_DEFS, TSHIRT_DEFS, BUNDLE_DEFS]) {
    for (const item of list) {
      assert.ok(item.currency === 'free' || item.currency === 'tix' || item.currency === 'bux');
      assert.equal('costTix' in item, false);
      assert.equal('costBux' in item, false);
      if (item.currency === 'free') assert.equal(item.price, 0);
      else assert.ok(item.price > 0);
    }
  }
  const domino = getOfficialItemDef('hat:7')!;
  assert.equal(domino.currency, 'bux');
  assert.equal(domino.price, 15);
  assert.equal(domino.limitedScheduleHours, 24);
  const valk = getOfficialItemDef('hat:9')!;
  assert.equal(valk.currency, 'bux');
  assert.equal(valk.price, 12);
  assert.equal(valk.limitedScheduleHours, 24);
  const ice = getOfficialItemDef('hat:15')!;
  assert.equal(ice.currency, 'bux');
  assert.equal(ice.price, 1000);
  assert.equal(ice.limitedUStock, 25);
  const golden = getOfficialItemDef('hat:6')!;
  assert.equal(golden.currency, 'tix');
  assert.equal(golden.price, 60);
  assert.equal(isItemFree(ice), false);
  assert.equal(formatItemPrice(ice), '1,000 R$');
});

test('Economy pure helpers: 30% fee, RAP window, resale validation, countdown', () => {
  assert.deepEqual(computeSellerPayout(100), { net: 70, fee: 30 });
  assert.deepEqual(computeSellerPayout(2), { net: 1, fee: 1 });
  assert.deepEqual(computeSellerPayout(0), { net: 0, fee: 0 });
  assert.equal(computeRap([]), null);
  assert.equal(computeRap([100, 150, 200]), 150);
  assert.equal(validateResalePrice(1).ok, false);
  assert.equal(validateResalePrice(1.5).ok, false);
  assert.equal(validateResalePrice(1_000_001).ok, false);
  assert.deepEqual(validateResalePrice(250), { ok: true, price: 250 });
  assert.equal(formatCountdown(3_661_000), '01:01:01');
  assert.equal(formatCountdown(0), '00:00:00');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/platform/economy.test.ts`
Expected: FAIL (missing exports from `avatar.ts` and `economy.ts`).

- [ ] **Step 3: Update `src/engine/avatar.ts`, create `src/platform/economy.ts`, and update `src/platform/store.ts`**

- In `src/engine/avatar.ts`: replace `costTix`/`costBux`/`buxOnly` on `FaceDef`, `HatDef`, `TShirtDef`, `BundleDef` with `currency: ItemCurrency; price: number;` using the spec's exact remapping (`Starry Eyes` 4 R$, `Domino Crown` 15 R$ + `limitedScheduleHours: 24`, `Valkyrie Helm` 12 R$ + `limitedScheduleHours: 24`, `Neon Visor` 8 R$, `Ice Crown` 1000 R$ + `limitedUStock: 25`, `Golden Crown` 60 Tix + `badgeReq: 'sfoth_champion'`, `Domino Champion Bundle` 18 R$, `Cyber Runner Bundle` 10 R$). Export `isItemFree`, `formatItemPrice`, `getOfficialItemDef`, and keep `hatPriceLabel = formatItemPrice`.
- In `src/platform/economy.ts`: implement `computeSellerPayout`, `computeRap`, `validateResalePrice`, `formatCountdown`, and export constants.
- In `src/platform/store.ts`: update `buyHat`, `buyFace`, `buyTShirt`, `isHatUnlocked`, `isFaceUnlocked`, `isTShirtUnlocked` to check `isItemFree(def)` and spend `tix` or `roadbux` according to `def.currency`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx tsx --test src/platform/economy.test.ts src/platform/platform.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/engine/avatar.ts src/platform/economy.ts src/platform/store.ts src/platform/economy.test.ts
git commit -m "feat(economy): enforce single-currency catalog defs and pure fee/RAP helpers"
```

---

### Task 2: Server Economy State Machine, Migration, 24h Countdown, Resale & Trades

**Files:**
- Modify: `server/types.ts:243-345`
- Create: `server/economy.ts`
- Modify: `server/db.ts:91-296`
- Test: `server/economy.test.ts`

**Interfaces:**
- Consumes: `getOfficialItemDef`, `BUNDLE_DEFS`, `HAT_DEFS`, `FACE_DEFS`, `TSHIRT_DEFS`, `isItemFree` from `src/engine/avatar.ts`; `computeSellerPayout`, `computeRap`, `validateResalePrice`, `MAX_TRADE_ITEMS_PER_SIDE`, `TRADE_EXPIRY_MS`, `RAP_WINDOW` from `src/platform/economy.ts`.
- Produces in `server/types.ts`:
  - `LimitedStatus = 'scheduled' | 'limited' | 'limited-u'`
  - `LimitedItemMeta { itemKey: string; status: LimitedStatus; scheduledLimitedAt?: number; offSaleAt?: number; stock?: number; minted: number; recentSales: number[]; }`
  - `LimitedInstanceRecord { id: string; itemKey: string; ownerId: string; serial: number | null; resalePriceBux: number | null; listedAt: number | null; acquiredAt: number; }`
  - `TradeStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired'`
  - `TradeRecord { id: string; fromUserId: string; toUserId: string; offerInstanceIds: string[]; offerBux: number; requestInstanceIds: string[]; requestBux: number; status: TradeStatus; createdAt: number; updatedAt: number; expiresAt: number; }`
  - Added to `DbStateSnapshot`: `limitedMeta: Record<string, LimitedItemMeta>; limitedInstances: Record<string, LimitedInstanceRecord>; trades: Record<string, TradeRecord>;`
  - Added to `OnlineUserSelf`: `limitedInstances: LimitedInstanceRecord[];`
- Produces in `server/economy.ts`:
  - `bootstrapLimitedCatalog(state: DbStateSnapshot, nowMs?: number): boolean`
  - `finalizeDueLimiteds(state: DbStateSnapshot, nowMs?: number): boolean`
  - `isBundleOffSale(state: DbStateSnapshot, bundleId: string): boolean`
  - `syncUserLimitedOwnership(state: DbStateSnapshot, user: UserRecord): void`
  - `buyOfficialCatalogItem(state: DbStateSnapshot, user: UserRecord, kind: 'hat' | 'face' | 'tshirt' | 'bundle' | 'custom-tshirt', itemId: number | string, nowMs?: number): { ok: true; instance?: LimitedInstanceRecord; creatorPayout?: { creatorId: string; payoutTix: number; itemName: string } } | { ok: false; status: number; error: string }`
  - `listInstanceForResale(state: DbStateSnapshot, user: UserRecord, instanceId: string, priceBux: unknown, nowMs?: number): { ok: true; instance: LimitedInstanceRecord } | { ok: false; status: number; error: string }`
  - `cancelResaleListing(state: DbStateSnapshot, user: UserRecord, instanceId: string): { ok: true; instance: LimitedInstanceRecord } | { ok: false; status: number; error: string }`
  - `buyResaleInstance(state: DbStateSnapshot, buyer: UserRecord, instanceId: string, nowMs?: number): { ok: true; instance: LimitedInstanceRecord; sellerId: string; priceBux: number; sellerNet: number } | { ok: false; status: number; error: string }`
  - `createTradeOffer(state: DbStateSnapshot, fromUser: UserRecord, toUser: UserRecord, input: { offerInstanceIds: string[]; offerBux: number; requestInstanceIds: string[]; requestBux: number }, nowMs?: number): { ok: true; trade: TradeRecord } | { ok: false; status: number; error: string }`
  - `respondToTrade(state: DbStateSnapshot, actor: UserRecord, tradeId: string, action: 'accept' | 'decline' | 'cancel', nowMs?: number): { ok: true; trade: TradeRecord } | { ok: false; status: number; error: string }`
  - `promoteItemToLimited(state: DbStateSnapshot, itemKey: string, nowMs?: number): { ok: true; meta: LimitedItemMeta; mintedOwners: number } | { ok: false; status: number; error: string }`
- Produces in `server/db.ts`:
  - `repo.withEconomyLock<T>(fn: () => Promise<T> | T): Promise<T>` (chains onto an internal promise queue, calls `reloadFromBackend()` when Postgres, runs `finalizeDueLimiteds`, executes `fn()`, and calls `flushNow()`; includes the `shortcut:` comment).

- [ ] **Step 1: Write the failing test suite in `server/economy.test.ts`**

Cover all core rules and the 5 Review Focus cases:
1. `bootstrapLimitedCatalog` creates 24h `scheduled` entries for `hat:7` and `hat:9` and `limited-u` (`stock: 25`) for `hat:15`, minting initial serials ONLY for non-official existing owners (official accounts skipped), and is idempotent on re-run.
2. `finalizeDueLimiteds`: before 24h `hat:7` and `bundle-domino` can be bought for R$; at `now + 24h`, `hat:7` becomes `limited`, existing real owners get 1 `serial: null` instance, and both `hat:7` and `bundle-domino` reject new official purchases.
3. `Limited-U` stock cap: buying `hat:15` mints `#1`, `#2` (allows multiple copies per user), and rejects once `minted === 25`.
4. `Resale`: min price `2 R$`, 30% fee (`100 R$` -> buyer `-100`, seller `+70`), updates `recentSales` & RAP, unequips seller's `avatar.hat` when losing last copy, rejects self-buy, and cancels competing pending trades referencing that instance.
5. `Trades`: rejects >4 items/side, 0 items total, listed instances, official target, or insufficient R$; `accept` swaps instances + applies 30% fee to R$ sweetener, unequips last copies, and auto-cancels overlapping pending trades; expired trade (>7d) cannot be accepted.
6. `promoteItemToLimited`: promotes paid official item `normal -> limited`, mints instances for real owners only, rejects free items and already-limited items.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test server/economy.test.ts`
Expected: FAIL (`server/economy.ts` does not exist).

- [ ] **Step 3: Implement `server/types.ts`, `server/economy.ts`, and `server/db.ts`**

- Add types to `server/types.ts`.
- Implement all functions in `server/economy.ts` keeping mutations atomic (validate everything before mutating balances or ownership).
- Wire `limitedMeta`, `limitedInstances`, `trades`, `bootstrapLimitedCatalog`, `finalizeDueLimiteds`, and `withEconomyLock` into `server/db.ts`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx tsx --test server/economy.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/types.ts server/economy.ts server/db.ts server/economy.test.ts
git commit -m "feat(server): add Limited/Limited-U state machine, 24h countdown, resale, trades & economy lock"
```

---

### Task 3: Server HTTP Routes & Runtime Admin Promote Endpoint

**Files:**
- Modify: `server/index.ts:50-90,285-305,805-945,1165-1185`
- Modify: `server/economy.test.ts` (add HTTP route integration test using `startServer(0)` on ephemeral port)

**Interfaces:**
- Consumes: all functions from `server/economy.ts`, `repo.withEconomyLock` from `server/db.ts`, `computeRap` from `src/platform/economy.ts`, `isItemFree` from `src/engine/avatar.ts`.
- Produces HTTP endpoints:
  - `GET /api/catalog` -> `{ customItems, sales, limitedMeta, resaleListings, rapByItem }`
  - `POST /api/catalog/buy` -> `{ ok: true, user, instance? }`
  - `POST /api/catalog/resale` (`{ instanceId, priceBux }`) -> `{ ok: true, instance, user }`
  - `DELETE /api/catalog/resale/:instanceId` -> `{ ok: true, instance, user }`
  - `POST /api/catalog/resale/:instanceId/buy` -> `{ ok: true, instance, user }`
  - `GET /api/trades` -> `{ trades, usersById, instancesById }`
  - `GET /api/users/:username/limiteds` -> `{ userId, username, instances }`
  - `POST /api/trades` -> `{ ok: true, trade }`
  - `POST /api/trades/:id/accept` / `decline` / `cancel` -> `{ ok: true, trade, user }`
  - `POST /api/admin/catalog/promote` (`Authorization: Bearer <ROADBLOCKS_ADMIN_KEY>`, `{ itemKey }`) -> `404` if env unset, `403` on bad key, `200 { ok: true, meta, mintedOwners }` on success.

- [ ] **Step 1: Add failing HTTP integration test in `server/economy.test.ts`**

Test:
- `GET /api/catalog` returns `limitedMeta` with `hat:7`, `hat:9`, `hat:15`.
- `PUT /api/profile` rejects equipping an unowned R$-only hat (`hat:14` Neon Visor) even though it has no Tix price.
- `POST /api/admin/catalog/promote` returns `404` when `ROADBLOCKS_ADMIN_KEY` is unset, `403` with wrong bearer token, and `200` with valid token.
- End-to-end buy Limited-U -> list resale -> buy resale by second user -> create & accept trade over HTTP.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test server/economy.test.ts`
Expected: FAIL (new routes return 404).

- [ ] **Step 3: Wire routes and fix legacy `costTix` checks in `server/index.ts`**

- Include `limitedInstances` in `sanitizeUserForSelf`.
- Fix `PUT /api/profile` (lines 291–293) to use `!isItemFree(def)` instead of `(def?.costTix || 0) > 0`.
- Fix `GET /api/search` (lines 1171–1173) to return `currency` and `price` (formatted cleanly).
- Wire `GET /api/catalog`, `POST /api/catalog/buy`, resale routes, trade routes (with notifications via `repo.addNotification` + `hub.notifyUser`), and `POST /api/admin/catalog/promote` (using `crypto.timingSafeEqual`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx tsx --test server/economy.test.ts server/multiplayer.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/index.ts server/economy.test.ts
git commit -m "feat(api): expose Limited/resale/trade endpoints and headless runtime promote"
```

---

### Task 4: Client API Layer & Catalog / Item Detail UI

**Files:**
- Modify: `src/platform/api.ts` (catalog state, `buyCatalogItem`, resale & trade client methods)
- Modify: `src/ui/catalogViews.ts` (single-currency UI, `LIMITED` / `LIMITED U` / 24h countdown badges, `Limiteds` filter, `Resellers` & `My Copies` panels on detail view)

**Interfaces:**
- Consumes: HTTP endpoints from Task 3; `formatItemPrice`, `isItemFree` from `src/engine/avatar.ts`; `formatCountdown`, `computeSellerPayout` from `src/platform/economy.ts`.
- Produces on `platformApi`:
  - `limitedMeta: Record<string, LimitedItemMeta>`
  - `resaleListings: ResaleListingView[]`
  - `rapByItem: Record<string, number | null>`
  - `refreshCatalog(): Promise<void>`
  - `buyCatalogItem(kind, itemId): Promise<OnlineUserSelf | null>` (no dual currency parameter)
  - `listForResale(instanceId: string, priceBux: number): Promise<void>`
  - `cancelResale(instanceId: string): Promise<void>`
  - `buyResale(instanceId: string): Promise<void>`
  - `fetchTrades(): Promise<TradesResponse>`
  - `fetchUserLimiteds(username: string): Promise<{ userId: string; username: string; instances: LimitedInstanceRecord[] }>`
  - `createTrade(payload): Promise<TradeRecord>`
  - `respondToTrade(tradeId: string, action: 'accept' | 'decline' | 'cancel'): Promise<TradeRecord>`

- [ ] **Step 1: Update `src/platform/api.ts`**

- Store `limitedMeta`, `resaleListings`, `rapByItem` from `GET /api/catalog`.
- Update `buyCatalogItem` for single-currency online & offline purchases (offline checks `def.currency` and `def.price`, blocks Limited-U/Limited market actions offline).
- Add resale and trade fetch helpers.

- [ ] **Step 2: Update `src/ui/catalogViews.ts`**

- Replace `priceTix`/`priceBux`/`buxOnly` on `UnifiedCatalogItem` with `currency`, `price`, `limitedMeta`, `bestResaleBux`, `rapBux`, `offSale`.
- Add `'limiteds'` tab/category in `CatalogCategory` and single-currency card footers (`Free`, `X Tix`, `X R$`, or `Best: X R$ · RAP: Y R$` when Limited/sold out).
- Render badges: `LIMITED`, `LIMITED U (X/25)` / `SOLD OUT`, and live `GOING LIMITED IN HH:MM:SS` countdown.
- On Item Detail page:
  - Live 1-second interval updating countdown text (cleared in `dispose()`).
  - Hide official Buy button when off-sale/sold out; show `Buy with X R$` for Limited-U while stock remains (even if user already owns a copy, so they can buy multiple copies!).
  - Online-only **Resellers** panel (sorted cheapest first, showing `#serial` for Limited-U, seller name, price in R$, `Buy` button) and **My Copies** panel (list each copy with `#serial`, input for resale price in R$ showing 70% net payout preview, `List` / `Update` / `Cancel`).
  - Show a concise note in Offline Sandbox that resale/trading require Online mode.

- [ ] **Step 3: Typecheck and run existing tests**

Run: `npx tsc --noEmit` and `npx tsx --test src/platform/economy.test.ts src/platform/platform.test.ts`
Expected: No new TS errors (only known pre-existing `pg` / `physics.test.ts` noise); all tests PASS.

- [ ] **Step 4: Commit**

```bash
git add src/platform/api.ts src/ui/catalogViews.ts
git commit -m "feat(catalog): single-currency pricing, Limited/Limited-U badges, 24h countdown and resale UI"
```

---

### Task 5: Trades UI, Profile Integration & Portal Wiring

**Files:**
- Create: `src/ui/tradeViews.ts`
- Modify: `src/ui/socialViews.ts:220-290`
- Modify: `src/ui/portalApp.ts` (nav tab `Trades`, `#trades` route, Avatar Editor `isItemFree` / `formatItemPrice`, Global Search price display)

**Interfaces:**
- Consumes: `platformApi` trade methods from Task 4, `getOfficialItemDef`, `formatItemPrice`, `isItemFree` from `src/engine/avatar.ts`, `computeSellerPayout` from `src/platform/economy.ts`, `renderAvatarPortrait` from `src/engine/thumbnails.ts`.
- Produces in `src/ui/tradeViews.ts`:
  - `export function renderTradesPageView(container: HTMLElement, cb: { onOpenItem: (k: string) => void; onOpenUser: (u: string) => void; onToast: (m: string) => void; onChanged: () => void }): Promise<void>`
  - `export function openTradeComposerModal(host: HTMLElement, targetUsername: string, cb: { onCreated: () => void; onToast: (m: string) => void }): Promise<void>`

- [ ] **Step 1: Create `src/ui/tradeViews.ts`**

- `renderTradesPageView`: `Inbound` / `Outbound` / `Completed` tabs, each card showing offered & requested items (thumbnails, names, `#serial`, RAP sum), R$ sweetener (gross & net after 30% fee), status badge, and `Accept` / `Decline` / `Cancel` buttons.
- `openTradeComposerModal`: fetches target's unlisted Limited instances (`fetchUserLimiteds`), lets sender toggle up to 4 own unlisted instances and up to 4 target instances, enter optional `offerBux` or `requestBux` with live 30% fee preview and RAP comparison, and submit via `platformApi.createTrade`.

- [ ] **Step 2: Update `src/ui/socialViews.ts` and `src/ui/portalApp.ts`**

- In `src/ui/socialViews.ts`: replace `t.costTix` / `b.costTix` / `f.costTix` with `formatItemPrice(...)`; add `Trade` button on non-self, non-official online profiles that calls `openTradeComposerModal`.
- In `src/ui/portalApp.ts`:
  - Add `'trades'` page + `#trades` hash route + `Trades` nav button (visible in online mode when signed in).
  - Fix Avatar Editor lines ~1688–1737 (`isItemFree(f)`, `isItemFree(h)`, `isItemFree(t)` + `formatItemPrice(...)`) and Global Search price display so R$-only items never appear as `Free` or `Tix`.

- [ ] **Step 3: Full verification**

Run:
- `npx tsc --noEmit`
- `npx tsx --test src/platform/economy.test.ts src/platform/platform.test.ts server/economy.test.ts`
- `npx tsx src/engine/physics.test.ts`
Expected: Zero new TypeScript errors; all test suites PASS.

- [ ] **Step 4: Commit**

```bash
git add src/ui/tradeViews.ts src/ui/socialViews.ts src/ui/portalApp.ts
git commit -m "feat(ui): add Trades page, trade composer, profile Trade button & single-currency portal cleanup"
```
