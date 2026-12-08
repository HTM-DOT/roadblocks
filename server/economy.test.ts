// Unit tests for server economy state machine: Limited/Limited-U, 24h countdown, resale, trades, promote.

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DbStateSnapshot, PublishedPlaceRecord, UserRecord } from './types';
import { MAX_GAMEPASSES_PER_PLACE, MIN_GAMEPASS_PRICE_BUX, MAX_GAMEPASS_PRICE_BUX } from './types';
import { defaultAvatar } from '../src/engine/avatar';
import {
  bootstrapLimitedCatalog,
  finalizeDueLimiteds,
  isBundleOffSale,
  buyOfficialCatalogItem,
  listInstanceForResale,
  cancelResaleListing,
  buyResaleInstance,
  createTradeOffer,
  respondToTrade,
  pruneTerminalTrades,
  expireTrades,
  promoteItemToLimited,
  ensureGamepasses,
  ensureOwnedGamepasses,
  listPlaceGamepasses,
  createPlaceGamepass,
  updatePlaceGamepass,
  buyPlaceGamepass,
  userOwnsGamepass,
  ensurePlaceDailyVisitors,
  applySessionRewards,
  applyCurrencyExchange,
  recordCreatorPlaceVisit,
} from './economy';
import {
  STARTER_TIX,
  STARTER_ROADBUX,
  TIX_PER_ROADBUX,
  MAX_DAILY_EXCHANGE_BUX,
  SESSION_DAILY_TIX_CAP,
  SESSION_DAILY_BUX_CAP,
  SCRIPT_TIX_HOURLY_CAP,
  SCRIPT_TIX_DAILY_CAP,
  SCRIPT_TIX_MAX_PER_CALL,
  CREATOR_VISITS_PER_BUX,
  CREATOR_VISIT_PAYOUT_BUX,
  CREATOR_DAILY_VISIT_BUX_CAP,
  DAILY_QUEST_DEFS,
  ensureDailyEconomyState,
  computeActivePlayStreakBonus,
  computeSessionRewardRaw,
  computeCurrencyExchange,
} from '../src/platform/quests';
import { computeRap, TRADE_EXPIRY_MS } from '../src/platform/economy';

function makeUser(id: string, username: string, opts: Partial<UserRecord> = {}): UserRecord {
  return {
    id,
    username,
    usernameLower: username.toLowerCase(),
    isOfficial: false,
    passwordHash: 'h',
    salt: 's',
    createdAt: 1000,
    lastLoginDate: '2026-12-02',
    tix: 500,
    roadbux: 5000,
    bio: '',
    statusBlurb: '',
    avatar: defaultAvatar(),
    customTShirtId: null,
    ownedHats: [0, 1, 2],
    ownedFaces: [0, 1, 2, 3, 4, 5],
    ownedTShirts: [0, 1, 2, 3, 4, 5],
    ownedCustomTShirts: [],
    badges: {},
    favorites: [],
    votes: {},
    stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    ...opts,
  };
}

function makeState(users: UserRecord[]): DbStateSnapshot {
  const userMap: Record<string, UserRecord> = {};
  for (const u of users) userMap[u.id] = u;
  return {
    users: userMap,
    sessions: {},
    places: {},
    customCatalog: {},
    friendships: [],
    feed: [],
    notifications: [],
    highScores: {},
    guestbook: {},
    itemComments: {},
    officialCounters: {},
    catalogSales: {},
    messages: [],
    limitedMeta: {},
    limitedInstances: {},
    trades: {},
  };
}

test('Bootstrap sets 24h countdowns for Domino/Valkyrie, Limited-U stock 25 for Ice Crown, and skips official accounts', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true, ownedHats: [0, 1, 2, 7, 9, 15] });
  const alice = makeUser('u1', 'Alice', { ownedHats: [0, 1, 2, 15] });
  const state = makeState([official, alice]);

  bootstrapLimitedCatalog(state, t0);
  // Idempotent second call
  bootstrapLimitedCatalog(state, t0 + 1000);

  assert.equal(state.limitedMeta!['hat:7'].status, 'scheduled');
  assert.equal(state.limitedMeta!['hat:7'].scheduledLimitedAt, t0 + 24 * 3_600_000);
  assert.equal(state.limitedMeta!['hat:9'].status, 'scheduled');
  assert.equal(state.limitedMeta!['hat:9'].scheduledLimitedAt, t0 + 24 * 3_600_000);

  const iceMeta = state.limitedMeta!['hat:15'];
  assert.equal(iceMeta.status, 'limited-u');
  assert.equal(iceMeta.stock, 25);
  assert.equal(iceMeta.minted, 1);

  const iceInstances = Object.values(state.limitedInstances!).filter((i) => i.itemKey === 'hat:15');
  assert.equal(iceInstances.length, 1);
  assert.equal(iceInstances[0].ownerId, 'u1');
  assert.equal(iceInstances[0].serial, 1);
});

test('24h countdown allows R$ purchase before expiry, then finalizes Limited & blocks item + Domino bundle', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true, ownedHats: [0, 1, 2, 7, 9] });
  const alice = makeUser('u1', 'Alice', { roadbux: 100 });
  const bob = makeUser('u2', 'Bob', { roadbux: 100 });
  const state = makeState([official, alice, bob]);
  bootstrapLimitedCatalog(state, t0);

  // Before 24h: Alice can buy Domino Crown for 15 R$
  const b1 = buyOfficialCatalogItem(state, alice, 'hat', 7, t0 + 1000);
  assert.equal(b1.ok, true);
  assert.equal(alice.roadbux, 85);
  assert.equal(isBundleOffSale(state, 'bundle-domino'), false);

  // At 24h: finalizeDueLimiteds converts hat:7 & hat:9 to Limited and mints 1 instance for Alice (not official)
  const changed = finalizeDueLimiteds(state, t0 + 24 * 3_600_000);
  assert.equal(changed, true);
  assert.equal(state.limitedMeta!['hat:7'].status, 'limited');
  assert.equal(isBundleOffSale(state, 'bundle-domino'), true);

  const dominoInstances = Object.values(state.limitedInstances!).filter((i) => i.itemKey === 'hat:7');
  assert.equal(dominoInstances.length, 1);
  assert.equal(dominoInstances[0].ownerId, 'u1');
  assert.equal(dominoInstances[0].serial, null);

  // After 24h: Bob cannot buy Domino Crown or Domino Champion Bundle from official store
  const b2 = buyOfficialCatalogItem(state, bob, 'hat', 7, t0 + 24 * 3_600_000 + 1);
  assert.equal(b2.ok, false);
  const b3 = buyOfficialCatalogItem(state, bob, 'bundle', 'bundle-domino', t0 + 24 * 3_600_000 + 1);
  assert.equal(b3.ok, false);
});

test('Limited-U allows multiple copies per user up to stock cap (25) and rejects 26th', () => {
  const t0 = 1_700_000_000_000;
  const whale = makeUser('u1', 'Whale', { roadbux: 30_000 });
  const state = makeState([whale]);
  bootstrapLimitedCatalog(state, t0);

  for (let i = 1; i <= 25; i++) {
    const r = buyOfficialCatalogItem(state, whale, 'hat', 15, t0 + i);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.instance?.serial, i);
  }
  assert.equal(state.limitedMeta!['hat:15'].minted, 25);
  const overflow = buyOfficialCatalogItem(state, whale, 'hat', 15, t0 + 26);
  assert.equal(overflow.ok, false);
});

test('Resale applies 30% fee, updates RAP, unequips last copy, and cancels competing pending trades', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 2000 });
  const bob = makeUser('u2', 'Bob', { roadbux: 2000 });
  const charlie = makeUser('u3', 'Charlie', { roadbux: 2000 });
  const state = makeState([alice, bob, charlie]);
  bootstrapLimitedCatalog(state, t0);

  const buy = buyOfficialCatalogItem(state, alice, 'hat', 15, t0);
  assert.equal(buy.ok, true);
  const instId = buy.ok ? buy.instance!.id : '';
  assert.equal(alice.avatar.hat, 15);

  // Create a pending trade from Charlie requesting Alice's instance before Alice lists it
  const tr = createTradeOffer(state, charlie, alice, { offerInstanceIds: [], offerBux: 50, requestInstanceIds: [instId], requestBux: 0 }, t0 + 10);
  assert.equal(tr.ok, true);

  // Reject price below min (2 R$)
  assert.equal(listInstanceForResale(state, alice, instId, 1, t0 + 20).ok, false);
  // List for 100 R$
  const listed = listInstanceForResale(state, alice, instId, 100, t0 + 20);
  assert.equal(listed.ok, true);
  // Self-buy rejected
  assert.equal(buyResaleInstance(state, alice, instId, t0 + 30).ok, false);

  // Bob buys for 100 R$ -> Alice gets 70 R$, Bob pays 100 R$, Alice unequipped, RAP = 100, Charlie's trade cancelled
  const sold = buyResaleInstance(state, bob, instId, t0 + 40);
  assert.equal(sold.ok, true);
  assert.equal(bob.roadbux, 1900);
  assert.equal(alice.roadbux, 1070);
  assert.equal(alice.avatar.hat, 0);
  assert.equal(alice.ownedHats.includes(15), false);
  assert.equal(bob.ownedHats.includes(15), true);
  assert.equal(computeRap(state.limitedMeta!['hat:15'].recentSales), 100);
  if (tr.ok) assert.equal(state.trades![tr.trade.id].status, 'cancelled');

  // Cancel listing works for current owner
  assert.equal(listInstanceForResale(state, bob, instId, 200, t0 + 50).ok, true);
  assert.equal(cancelResaleListing(state, bob, instId).ok, true);
  assert.equal(state.limitedInstances![instId].resalePriceBux, null);
});

test('Trades enforce limits, apply 30% fee on R$ sweetener, swap atomically, and reject expired/official', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true });
  const alice = makeUser('u1', 'Alice', { roadbux: 3000 });
  const bob = makeUser('u2', 'Bob', { roadbux: 3000 });
  const state = makeState([official, alice, bob]);
  bootstrapLimitedCatalog(state, t0);

  const aBuy = buyOfficialCatalogItem(state, alice, 'hat', 15, t0);
  const bBuy = buyOfficialCatalogItem(state, bob, 'hat', 15, t0 + 1);
  assert.equal(aBuy.ok && bBuy.ok, true);
  const aInst = aBuy.ok ? aBuy.instance!.id : '';
  const bInst = bBuy.ok ? bBuy.instance!.id : '';

  // Reject trade with official account or 0 instances total
  assert.equal(createTradeOffer(state, alice, official, { offerInstanceIds: [aInst], offerBux: 0, requestInstanceIds: [], requestBux: 0 }, t0 + 2).ok, false);
  assert.equal(createTradeOffer(state, alice, bob, { offerInstanceIds: [], offerBux: 100, requestInstanceIds: [], requestBux: 0 }, t0 + 2).ok, false);

  // Create valid trade: Alice offers her #1 + 100 R$ for Bob's #2
  const tr = createTradeOffer(state, alice, bob, { offerInstanceIds: [aInst], offerBux: 100, requestInstanceIds: [bInst], requestBux: 0 }, t0 + 5);
  assert.equal(tr.ok, true);
  if (!tr.ok) return;

  // Expired trade cannot be accepted
  const exp = respondToTrade(state, bob, tr.trade.id, 'accept', t0 + 5 + TRADE_EXPIRY_MS + 1);
  assert.equal(exp.ok, false);
  assert.equal(state.trades![tr.trade.id].status, 'expired');

  // Fresh trade accepted within window
  const tr2 = createTradeOffer(state, alice, bob, { offerInstanceIds: [aInst], offerBux: 100, requestInstanceIds: [bInst], requestBux: 0 }, t0 + 10);
  assert.equal(tr2.ok, true);
  if (!tr2.ok) return;

  const acc = respondToTrade(state, bob, tr2.trade.id, 'accept', t0 + 20);
  assert.equal(acc.ok, true);
  assert.equal(state.limitedInstances![aInst].ownerId, 'u2');
  assert.equal(state.limitedInstances![bInst].ownerId, 'u1');
  assert.equal(alice.roadbux, 1900); // 2000 - 100
  assert.equal(bob.roadbux, 2070);   // 2000 + 70 (30% fee burned)
});

test('promoteItemToLimited converts paid official item one-way and skips official accounts', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true, ownedHats: [0, 1, 2, 14] });
  const alice = makeUser('u1', 'Alice', { ownedHats: [0, 1, 2, 14] });
  const state = makeState([official, alice]);
  bootstrapLimitedCatalog(state, t0);

  // Reject free hat
  assert.equal(promoteItemToLimited(state, 'hat:1', t0).ok, false);
  // Promote Neon Visor (hat:14)
  const p = promoteItemToLimited(state, 'hat:14', t0);
  assert.equal(p.ok, true);
  if (p.ok) assert.equal(p.mintedOwners, 1);
  // Second promote rejected (already limited)
  assert.equal(promoteItemToLimited(state, 'hat:14', t0 + 1).ok, false);
});

test('Crimson Shogun Bundle: rejects standalone buys, mints synced #1 hat+face, grants non-Limited tshirt, supports resale/trade, and enforces 100 stock cap', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 30_000 });
  const bob = makeUser('u2', 'Bob', { roadbux: 5_000 });
  const state = makeState([alice, bob]);
  bootstrapLimitedCatalog(state, t0);

  // Bootstrap initializes both hat:16 and face:10 as limited-u stock 100, and bundle is on sale
  assert.equal(state.limitedMeta!['hat:16']?.status, 'limited-u');
  assert.equal(state.limitedMeta!['hat:16']?.stock, 100);
  assert.equal(state.limitedMeta!['face:10']?.status, 'limited-u');
  assert.equal(state.limitedMeta!['face:10']?.stock, 100);
  assert.equal(state.limitedMeta!['tshirt:11'], undefined);
  assert.equal(isBundleOffSale(state, 'bundle-samurai'), false);

  // Standalone primary buys of hat:16, face:10, and tshirt:11 must be REJECTED (status 400)
  const buyHatAlone = buyOfficialCatalogItem(state, alice, 'hat', 16, t0 + 1);
  assert.equal(buyHatAlone.ok, false);
  if (!buyHatAlone.ok) assert.equal(buyHatAlone.status, 400);

  const buyFaceAlone = buyOfficialCatalogItem(state, alice, 'face', 10, t0 + 2);
  assert.equal(buyFaceAlone.ok, false);
  if (!buyFaceAlone.ok) assert.equal(buyFaceAlone.status, 400);

  const buyShirtAlone = buyOfficialCatalogItem(state, alice, 'tshirt', 11, t0 + 3);
  assert.equal(buyShirtAlone.ok, false);
  if (!buyShirtAlone.ok) assert.equal(buyShirtAlone.status, 400);
  assert.equal(alice.roadbux, 30_000);

  // Buying bundle-samurai deducts 250 R$, mints synced serial #1 for hat:16 & face:10, grants tshirt:11 with 0 instances, equips avatar, updates sales
  const buyBundle = buyOfficialCatalogItem(state, alice, 'bundle', 'bundle-samurai', t0 + 10);
  assert.equal(buyBundle.ok, true);
  if (!buyBundle.ok) return;

  assert.equal(alice.roadbux, 29_750);
  const instances = buyBundle.instances;
  assert.ok(Array.isArray(instances));
  assert.equal(instances.length, 2);
  const [hatInst, faceInst] = instances;
  assert.equal(buyBundle.instance?.id, hatInst.id);
  assert.equal(hatInst.itemKey, 'hat:16');
  assert.equal(hatInst.serial, 1);
  assert.equal(hatInst.ownerId, alice.id);
  assert.equal(faceInst.itemKey, 'face:10');
  assert.equal(faceInst.serial, 1);
  assert.equal(faceInst.ownerId, alice.id);

  // Zero LimitedInstanceRecords for tshirt:11, legacy ownership granted
  const shirtInstances = Object.values(state.limitedInstances!).filter((i) => i.itemKey === 'tshirt:11');
  assert.equal(shirtInstances.length, 0);
  assert.equal(alice.ownedHats.includes(16), true);
  assert.equal(alice.ownedFaces.includes(10), true);
  assert.equal(alice.ownedTShirts.includes(11), true);

  // Avatar equipped with Samurai colors and items
  assert.deepEqual(alice.avatar, {
    head: 0,
    torso: 23,
    leftArm: 13,
    rightArm: 13,
    leftLeg: 12,
    rightLeg: 12,
    hat: 16,
    face: 10,
    tshirt: 11,
  });
  assert.equal(alice.customTShirtId, null);

  // Sales counters incremented
  assert.equal(state.catalogSales['bundle-samurai'], 1);
  assert.equal(state.catalogSales['hat-16'], 1);
  assert.equal(state.catalogSales['face-10'], 1);
  assert.equal(state.catalogSales['tshirt-11'], 1);

  // promoteItemToLimited rejects bundleOnly tshirt:11 (400)
  const promoShirt = promoteItemToLimited(state, 'tshirt:11', t0 + 15);
  assert.equal(promoShirt.ok, false);
  if (!promoShirt.ok) assert.equal(promoShirt.status, 400);

  // Resale works for hat:16
  assert.equal(listInstanceForResale(state, alice, hatInst.id, 400, t0 + 20).ok, true);
  assert.equal(buyResaleInstance(state, bob, hatInst.id, t0 + 25).ok, true);
  assert.equal(state.limitedInstances![hatInst.id].ownerId, bob.id);
  assert.equal(alice.ownedHats.includes(16), false);
  assert.equal(bob.ownedHats.includes(16), true);

  // Trade works for face:10 (Alice trades face:10 #1 for Bob's hat:16 #1)
  const tr = createTradeOffer(
    state,
    alice,
    bob,
    { offerInstanceIds: [faceInst.id], offerBux: 0, requestInstanceIds: [hatInst.id], requestBux: 0 },
    t0 + 30
  );
  assert.equal(tr.ok, true);
  if (tr.ok) {
    assert.equal(respondToTrade(state, bob, tr.trade.id, 'accept', t0 + 35).ok, true);
    assert.equal(state.limitedInstances![faceInst.id].ownerId, bob.id);
    assert.equal(state.limitedInstances![hatInst.id].ownerId, alice.id);
  }

  // Mint remaining 99 bundles up to stock cap 100
  for (let serial = 2; serial <= 100; serial++) {
    const r = buyOfficialCatalogItem(state, alice, 'bundle', 'bundle-samurai', t0 + 100 + serial);
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.instance?.serial, serial);
      assert.equal(r.instances?.[1]?.serial, serial);
    }
  }
  assert.equal(state.limitedMeta!['hat:16'].minted, 100);
  assert.equal(state.limitedMeta!['face:10'].minted, 100);
  assert.equal(isBundleOffSale(state, 'bundle-samurai'), true);

  // 101st purchase fails with Sold out message
  const soldOut = buyOfficialCatalogItem(state, bob, 'bundle', 'bundle-samurai', t0 + 500);
  assert.equal(soldOut.ok, false);
  if (!soldOut.ok) {
    assert.equal(soldOut.status, 400);
    assert.equal(soldOut.error, 'Sold out! This Limited-U bundle is off-sale.');
  }

  // tshirt:11 still cannot be purchased separately after sold out
  const shirtAfterSoldOut = buyOfficialCatalogItem(state, bob, 'tshirt', 11, t0 + 501);
  assert.equal(shirtAfterSoldOut.ok, false);
  if (!shirtAfterSoldOut.ok) assert.equal(shirtAfterSoldOut.status, 400);
});

test('HTTP economy routes: catalog limitedMeta, profile R$-only guard, admin promote auth, resale & trade flow', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tmpDb = path.join(os.tmpdir(), `roadblocks-econ-test-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevKey = process.env.ROADBLOCKS_ADMIN_KEY;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.ROADBLOCKS_ADMIN_KEY;

  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    // 1. GET /api/catalog includes limitedMeta & rapByItem
    const catRes = await fetch(`${base}/api/catalog`);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json() as any;
    assert.equal(cat.limitedMeta['hat:7'].status, 'scheduled');
    assert.equal(cat.limitedMeta['hat:15'].status, 'limited-u');
    assert.equal(cat.limitedMeta['hat:16'].status, 'limited-u');
    assert.equal(cat.limitedMeta['face:10'].status, 'limited-u');

    // 1b. GET /api/search finds bundle-samurai
    const searchRes = await fetch(`${base}/api/search?q=Crimson%20Shogun`);
    assert.equal(searchRes.status, 200);
    const searchData = await searchRes.json() as any;
    assert.equal(searchData.catalog.some((c: any) => c.key === 'bundle:bundle-samurai'), true);

    // 2. Register Alice & Bob
    const reg = async (username: string) => {
      const r = await fetch(`${base}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'password123' }),
      });
      assert.equal(r.status, 201);
      const cookie = r.headers.get('set-cookie')!.split(';')[0];
      const data = await r.json() as any;
      return { cookie, user: data.user };
    };
    const alice = await reg('EconAlice');
    const bob = await reg('EconBob');

    // Give both R$ directly in repo for test
    srv.repo.state.users[alice.user.id].roadbux = 3000;
    srv.repo.state.users[bob.user.id].roadbux = 3000;

    // 2b. HTTP POST /api/catalog/buy for bundle-samurai returns synced instances array
    const buySamuraiRes = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ kind: 'bundle', itemId: 'bundle-samurai' }),
    });
    assert.equal(buySamuraiRes.status, 200);
    const buySamuraiData = await buySamuraiRes.json() as any;
    assert.equal(Array.isArray(buySamuraiData.instances), true);
    assert.equal(buySamuraiData.instances.length, 2);
    assert.equal(buySamuraiData.instances[0].itemKey, 'hat:16');
    assert.equal(buySamuraiData.instances[1].itemKey, 'face:10');
    assert.equal(buySamuraiData.instances[0].serial, 1);
    assert.equal(buySamuraiData.instances[1].serial, 1);
    // Restore alice roadbux to 3000 for existing assertions below
    srv.repo.state.users[alice.user.id].roadbux = 3000;

    // 3. PATCH /api/me/profile must reject unowned R$-only hat (hat:14 Neon Visor)
    const profRes = await fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ avatar: { ...alice.user.avatar, hat: 14 } }),
    });
    const profData = await profRes.json() as any;
    assert.notEqual(profData.user.avatar.hat, 14);

    // 4. Admin promote returns 404 when env key unset, 403 when wrong, 200 when valid
    const p404 = await fetch(`${base}/api/admin/catalog/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemKey: 'hat:14' }),
    });
    assert.equal(p404.status, 404);

    process.env.ROADBLOCKS_ADMIN_KEY = 'super-secret-key';
    const p403 = await fetch(`${base}/api/admin/catalog/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
      body: JSON.stringify({ itemKey: 'hat:14' }),
    });
    assert.equal(p403.status, 403);

    const p200 = await fetch(`${base}/api/admin/catalog/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer super-secret-key' },
      body: JSON.stringify({ itemKey: 'hat:14' }),
    });
    assert.equal(p200.status, 200);

    // 5. Alice buys Limited-U Ice Crown (#1), lists for 100 R$, Bob buys it
    const buyRes = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ kind: 'hat', itemId: 15 }),
    });
    assert.equal(buyRes.status, 200);
    const buyData = await buyRes.json() as any;
    const instId = buyData.instance.id;
    assert.equal(buyData.instance.serial, 1);

    const listRes = await fetch(`${base}/api/catalog/resale`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ instanceId: instId, priceBux: 100 }),
    });
    assert.equal(listRes.status, 200);

    const buyResaleRes = await fetch(`${base}/api/catalog/resale/${instId}/buy`, {
      method: 'POST',
      headers: { Cookie: bob.cookie },
    });
    assert.equal(buyResaleRes.status, 200);
    const buyResaleData = await buyResaleRes.json() as any;
    assert.equal(buyResaleData.user.roadbux, 2900);

    // 6. Alice buys Ice Crown #2, proposes trade to Bob for #1, Bob accepts
    const buy2 = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ kind: 'hat', itemId: 15 }),
    });
    const inst2Id = ((await buy2.json()) as any).instance.id;

    const trCreate = await fetch(`${base}/api/trades`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({
        toUsername: 'EconBob',
        offerInstanceIds: [inst2Id],
        offerBux: 0,
        requestInstanceIds: [instId],
        requestBux: 0,
      }),
    });
    assert.equal(trCreate.status, 201);
    const tradeId = ((await trCreate.json()) as any).trade.id;

    const trAcc = await fetch(`${base}/api/trades/${tradeId}/accept`, {
      method: 'POST',
      headers: { Cookie: bob.cookie },
    });
    assert.equal(trAcc.status, 200);
    assert.equal(srv.repo.state.limitedInstances![instId].ownerId, alice.user.id);
    assert.equal(srv.repo.state.limitedInstances![inst2Id].ownerId, bob.user.id);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevKey === undefined) delete process.env.ROADBLOCKS_ADMIN_KEY; else process.env.ROADBLOCKS_ADMIN_KEY = prevKey;
  }
});

test('Review fixes: savedOutfits cleared on last-copy sale, starterPreset strips paid items, /api/auth/me finalizes due Limiteds', async () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', {
    roadbux: 2000,
    savedOutfits: [{ id: 'out-1', name: 'Glacier', avatar: { ...defaultAvatar(), hat: 15 }, customTShirtId: null, createdAt: t0 }],
  });
  const bob = makeUser('u2', 'Bob', { roadbux: 2000 });
  const state = makeState([alice, bob]);
  bootstrapLimitedCatalog(state, t0);

  const buy = buyOfficialCatalogItem(state, alice, 'hat', 15, t0);
  assert.equal(buy.ok, true);
  const instId = buy.ok ? buy.instance!.id : '';
  assert.equal(listInstanceForResale(state, alice, instId, 100, t0 + 10).ok, true);
  assert.equal(buyResaleInstance(state, bob, instId, t0 + 20).ok, true);
  // Important #2: savedOutfits must reset hat:15 -> 0 after losing last copy
  assert.equal(alice.savedOutfits![0].avatar.hat, 0);

  // Important #4 & #8 over HTTP
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tmpDb = path.join(os.tmpdir(), `roadblocks-econ-fix-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false });
  const base = `http://127.0.0.1:${srv.port}`;
  try {
    // Signup with starterPreset=7 (Wizard: paid hat:8, R$-only face:8, paid tshirt:6) must clamp unowned items to 0
    const r = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PresetTester', password: 'password123', starterPreset: 7 }),
    });
    assert.equal(r.status, 201);
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const data = await r.json() as any;
    assert.equal(data.user.avatar.hat, 0);
    assert.equal(data.user.avatar.face, 0);
    assert.equal(data.user.avatar.tshirt, 0);

    // Buy Domino Crown (hat:7), fast-forward scheduledLimitedAt into past, then call GET /api/auth/me BEFORE /api/catalog
    const u = srv.repo.state.users[data.user.id];
    u.roadbux = 100;
    const buyDom = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ kind: 'hat', itemId: 7 }),
    });
    assert.equal(buyDom.status, 200);
    srv.repo.state.limitedMeta!['hat:7'].scheduledLimitedAt = Date.now() - 1000;

    const meRes = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
    const me = await meRes.json() as any;
    assert.equal(me.user.limitedInstances.some((i: any) => i.itemKey === 'hat:7'), true);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
  }
});

test('Wild West Gold Rush & Saloon: zero limitedMeta, normal bux & tix buys debit once, grant ownership, equip, and create zero instances', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 500, tix: 500 });
  const state = makeState([alice]);
  bootstrapLimitedCatalog(state, t0);

  const wildWestKeys = [
    'hat:17', 'hat:18', 'hat:19',
    'face:11', 'face:12',
    'tshirt:12', 'tshirt:13', 'tshirt:14', 'tshirt:15', 'tshirt:16',
  ];
  for (const key of wildWestKeys) {
    assert.equal(state.limitedMeta![key], undefined, `Expected no limitedMeta for ${key}`);
  }

  // Bux purchases: hat:17 (8 R$), face:12 (5 R$), tshirt:12 (4 R$)
  const buyHat17 = buyOfficialCatalogItem(state, alice, 'hat', 17, t0 + 1);
  assert.equal(buyHat17.ok, true);
  if (buyHat17.ok) assert.equal(buyHat17.instance, undefined);
  assert.equal(alice.roadbux, 492);
  assert.equal(alice.tix, 500);
  assert.equal(alice.ownedHats.includes(17), true);
  assert.equal(alice.avatar.hat, 17);

  // Re-buying hat:17 does not debit again
  const rebuyHat17 = buyOfficialCatalogItem(state, alice, 'hat', 17, t0 + 2);
  assert.equal(rebuyHat17.ok, true);
  assert.equal(alice.roadbux, 492);

  const buyFace12 = buyOfficialCatalogItem(state, alice, 'face', 12, t0 + 3);
  assert.equal(buyFace12.ok, true);
  if (buyFace12.ok) assert.equal(buyFace12.instance, undefined);
  assert.equal(alice.roadbux, 487);
  assert.equal(alice.ownedFaces.includes(12), true);
  assert.equal(alice.avatar.face, 12);

  const rebuyFace12 = buyOfficialCatalogItem(state, alice, 'face', 12, t0 + 4);
  assert.equal(rebuyFace12.ok, true);
  assert.equal(alice.roadbux, 487);

  const buyShirt12 = buyOfficialCatalogItem(state, alice, 'tshirt', 12, t0 + 5);
  assert.equal(buyShirt12.ok, true);
  if (buyShirt12.ok) assert.equal(buyShirt12.instance, undefined);
  assert.equal(alice.roadbux, 483);
  assert.equal(alice.ownedTShirts.includes(12), true);
  assert.equal(alice.avatar.tshirt, 12);
  assert.equal(alice.customTShirtId, null);

  const rebuyShirt12 = buyOfficialCatalogItem(state, alice, 'tshirt', 12, t0 + 6);
  assert.equal(rebuyShirt12.ok, true);
  assert.equal(alice.roadbux, 483);

  // Tix purchases: hat:19 (45 Tix), face:11 (30 Tix), tshirt:16 (35 Tix)
  const buyHat19 = buyOfficialCatalogItem(state, alice, 'hat', 19, t0 + 7);
  assert.equal(buyHat19.ok, true);
  if (buyHat19.ok) assert.equal(buyHat19.instance, undefined);
  assert.equal(alice.tix, 455);
  assert.equal(alice.roadbux, 483);
  assert.equal(alice.ownedHats.includes(19), true);
  assert.equal(alice.avatar.hat, 19);

  const rebuyHat19 = buyOfficialCatalogItem(state, alice, 'hat', 19, t0 + 8);
  assert.equal(rebuyHat19.ok, true);
  assert.equal(alice.tix, 455);

  const buyFace11 = buyOfficialCatalogItem(state, alice, 'face', 11, t0 + 9);
  assert.equal(buyFace11.ok, true);
  if (buyFace11.ok) assert.equal(buyFace11.instance, undefined);
  assert.equal(alice.tix, 425);
  assert.equal(alice.ownedFaces.includes(11), true);
  assert.equal(alice.avatar.face, 11);

  const rebuyFace11 = buyOfficialCatalogItem(state, alice, 'face', 11, t0 + 10);
  assert.equal(rebuyFace11.ok, true);
  assert.equal(alice.tix, 425);

  const buyShirt16 = buyOfficialCatalogItem(state, alice, 'tshirt', 16, t0 + 11);
  assert.equal(buyShirt16.ok, true);
  if (buyShirt16.ok) assert.equal(buyShirt16.instance, undefined);
  assert.equal(alice.tix, 390);
  assert.equal(alice.ownedTShirts.includes(16), true);
  assert.equal(alice.avatar.tshirt, 16);
  assert.equal(alice.customTShirtId, null);

  const rebuyShirt16 = buyOfficialCatalogItem(state, alice, 'tshirt', 16, t0 + 12);
  assert.equal(rebuyShirt16.ok, true);
  assert.equal(alice.tix, 390);

  // Zero LimitedInstanceRecords created
  assert.equal(Object.values(state.limitedInstances!).length, 0);
});

test('Sci-Fi Orbital Explorer: zero limitedMeta, normal bux & tix buys debit once, grant ownership, equip, and create zero instances', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 500, tix: 500 });
  const state = makeState([alice]);
  bootstrapLimitedCatalog(state, t0);

  const sciFiKeys = [
    'hat:20', 'hat:21', 'hat:22',
    'face:13', 'face:14',
    'tshirt:17', 'tshirt:18', 'tshirt:19', 'tshirt:20', 'tshirt:21',
  ];
  for (const key of sciFiKeys) {
    assert.equal(state.limitedMeta![key], undefined, `Expected no limitedMeta for ${key}`);
  }

  // Bux purchases: hat:20 (8 R$), face:13 (5 R$), tshirt:17 (4 R$)
  const buyHat20 = buyOfficialCatalogItem(state, alice, 'hat', 20, t0 + 1);
  assert.equal(buyHat20.ok, true);
  if (buyHat20.ok) assert.equal(buyHat20.instance, undefined);
  assert.equal(alice.roadbux, 492);
  assert.equal(alice.tix, 500);
  assert.equal(alice.ownedHats.includes(20), true);
  assert.equal(alice.avatar.hat, 20);

  const rebuyHat20 = buyOfficialCatalogItem(state, alice, 'hat', 20, t0 + 2);
  assert.equal(rebuyHat20.ok, true);
  assert.equal(alice.roadbux, 492);

  const buyFace13 = buyOfficialCatalogItem(state, alice, 'face', 13, t0 + 3);
  assert.equal(buyFace13.ok, true);
  if (buyFace13.ok) assert.equal(buyFace13.instance, undefined);
  assert.equal(alice.roadbux, 487);
  assert.equal(alice.ownedFaces.includes(13), true);
  assert.equal(alice.avatar.face, 13);

  const rebuyFace13 = buyOfficialCatalogItem(state, alice, 'face', 13, t0 + 4);
  assert.equal(rebuyFace13.ok, true);
  assert.equal(alice.roadbux, 487);

  const buyShirt17 = buyOfficialCatalogItem(state, alice, 'tshirt', 17, t0 + 5);
  assert.equal(buyShirt17.ok, true);
  if (buyShirt17.ok) assert.equal(buyShirt17.instance, undefined);
  assert.equal(alice.roadbux, 483);
  assert.equal(alice.ownedTShirts.includes(17), true);
  assert.equal(alice.avatar.tshirt, 17);
  assert.equal(alice.customTShirtId, null);

  const rebuyShirt17 = buyOfficialCatalogItem(state, alice, 'tshirt', 17, t0 + 6);
  assert.equal(rebuyShirt17.ok, true);
  assert.equal(alice.roadbux, 483);

  // Tix purchases: hat:22 (55 Tix), face:14 (30 Tix), tshirt:21 (30 Tix)
  const buyHat22 = buyOfficialCatalogItem(state, alice, 'hat', 22, t0 + 7);
  assert.equal(buyHat22.ok, true);
  if (buyHat22.ok) assert.equal(buyHat22.instance, undefined);
  assert.equal(alice.tix, 445);
  assert.equal(alice.roadbux, 483);
  assert.equal(alice.ownedHats.includes(22), true);
  assert.equal(alice.avatar.hat, 22);

  const rebuyHat22 = buyOfficialCatalogItem(state, alice, 'hat', 22, t0 + 8);
  assert.equal(rebuyHat22.ok, true);
  assert.equal(alice.tix, 445);

  const buyFace14 = buyOfficialCatalogItem(state, alice, 'face', 14, t0 + 9);
  assert.equal(buyFace14.ok, true);
  if (buyFace14.ok) assert.equal(buyFace14.instance, undefined);
  assert.equal(alice.tix, 415);
  assert.equal(alice.ownedFaces.includes(14), true);
  assert.equal(alice.avatar.face, 14);

  const rebuyFace14 = buyOfficialCatalogItem(state, alice, 'face', 14, t0 + 10);
  assert.equal(rebuyFace14.ok, true);
  assert.equal(alice.tix, 415);

  const buyShirt21 = buyOfficialCatalogItem(state, alice, 'tshirt', 21, t0 + 11);
  assert.equal(buyShirt21.ok, true);
  if (buyShirt21.ok) assert.equal(buyShirt21.instance, undefined);
  assert.equal(alice.tix, 385);
  assert.equal(alice.ownedTShirts.includes(21), true);
  assert.equal(alice.avatar.tshirt, 21);
  assert.equal(alice.customTShirtId, null);

  const rebuyShirt21 = buyOfficialCatalogItem(state, alice, 'tshirt', 21, t0 + 12);
  assert.equal(rebuyShirt21.ok, true);
  assert.equal(alice.tix, 385);

  // Zero LimitedInstanceRecords created
  assert.equal(Object.values(state.limitedInstances!).length, 0);
});

test('Fantasy Arcane Kingdom & Knights: zero limitedMeta, normal bux & tix buys debit once, grant ownership, equip, and create zero instances', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 500, tix: 500 });
  const state = makeState([alice]);
  bootstrapLimitedCatalog(state, t0);

  const fantasyKeys = [
    'hat:23', 'hat:24', 'hat:25',
    'face:15', 'face:16',
    'tshirt:22', 'tshirt:23', 'tshirt:24', 'tshirt:25', 'tshirt:26',
  ];
  for (const key of fantasyKeys) {
    assert.equal(state.limitedMeta![key], undefined, `Expected no limitedMeta for ${key}`);
  }

  // Bux purchases: hat:23 (8 R$), face:15 (5 R$), tshirt:22 (4 R$)
  const buyHat23 = buyOfficialCatalogItem(state, alice, 'hat', 23, t0 + 1);
  assert.equal(buyHat23.ok, true);
  if (buyHat23.ok) assert.equal(buyHat23.instance, undefined);
  assert.equal(alice.roadbux, 492);
  assert.equal(alice.tix, 500);
  assert.equal(alice.ownedHats.includes(23), true);
  assert.equal(alice.avatar.hat, 23);

  const rebuyHat23 = buyOfficialCatalogItem(state, alice, 'hat', 23, t0 + 2);
  assert.equal(rebuyHat23.ok, true);
  assert.equal(alice.roadbux, 492);

  const buyFace15 = buyOfficialCatalogItem(state, alice, 'face', 15, t0 + 3);
  assert.equal(buyFace15.ok, true);
  if (buyFace15.ok) assert.equal(buyFace15.instance, undefined);
  assert.equal(alice.roadbux, 487);
  assert.equal(alice.ownedFaces.includes(15), true);
  assert.equal(alice.avatar.face, 15);

  const rebuyFace15 = buyOfficialCatalogItem(state, alice, 'face', 15, t0 + 4);
  assert.equal(rebuyFace15.ok, true);
  assert.equal(alice.roadbux, 487);

  const buyShirt22 = buyOfficialCatalogItem(state, alice, 'tshirt', 22, t0 + 5);
  assert.equal(buyShirt22.ok, true);
  if (buyShirt22.ok) assert.equal(buyShirt22.instance, undefined);
  assert.equal(alice.roadbux, 483);
  assert.equal(alice.ownedTShirts.includes(22), true);
  assert.equal(alice.avatar.tshirt, 22);
  assert.equal(alice.customTShirtId, null);

  const rebuyShirt22 = buyOfficialCatalogItem(state, alice, 'tshirt', 22, t0 + 6);
  assert.equal(rebuyShirt22.ok, true);
  assert.equal(alice.roadbux, 483);

  // Tix purchases: hat:25 (50 Tix), face:16 (30 Tix), tshirt:26 (30 Tix)
  const buyHat25 = buyOfficialCatalogItem(state, alice, 'hat', 25, t0 + 7);
  assert.equal(buyHat25.ok, true);
  if (buyHat25.ok) assert.equal(buyHat25.instance, undefined);
  assert.equal(alice.tix, 450);
  assert.equal(alice.roadbux, 483);
  assert.equal(alice.ownedHats.includes(25), true);
  assert.equal(alice.avatar.hat, 25);

  const rebuyHat25 = buyOfficialCatalogItem(state, alice, 'hat', 25, t0 + 8);
  assert.equal(rebuyHat25.ok, true);
  assert.equal(alice.tix, 450);

  const buyFace16 = buyOfficialCatalogItem(state, alice, 'face', 16, t0 + 9);
  assert.equal(buyFace16.ok, true);
  if (buyFace16.ok) assert.equal(buyFace16.instance, undefined);
  assert.equal(alice.tix, 420);
  assert.equal(alice.ownedFaces.includes(16), true);
  assert.equal(alice.avatar.face, 16);

  const rebuyFace16 = buyOfficialCatalogItem(state, alice, 'face', 16, t0 + 10);
  assert.equal(rebuyFace16.ok, true);
  assert.equal(alice.tix, 420);

  const buyShirt26 = buyOfficialCatalogItem(state, alice, 'tshirt', 26, t0 + 11);
  assert.equal(buyShirt26.ok, true);
  if (buyShirt26.ok) assert.equal(buyShirt26.instance, undefined);
  assert.equal(alice.tix, 390);
  assert.equal(alice.ownedTShirts.includes(26), true);
  assert.equal(alice.avatar.tshirt, 26);
  assert.equal(alice.customTShirtId, null);

  const rebuyShirt26 = buyOfficialCatalogItem(state, alice, 'tshirt', 26, t0 + 12);
  assert.equal(rebuyShirt26.ok, true);
  assert.equal(alice.tix, 390);

  // Zero LimitedInstanceRecords created
  assert.equal(Object.values(state.limitedInstances!).length, 0);
});

test('Special Accessories Pack: zero limitedMeta, normal bux & tix buys debit once, grant ownership, equip, and create zero instances', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 500, tix: 500 });
  const state = makeState([alice]);
  bootstrapLimitedCatalog(state, t0);

  const packKeys = ['hat:26', 'hat:27', 'hat:28', 'hat:29'];
  for (const key of packKeys) {
    assert.equal(state.limitedMeta![key], undefined, `Expected no limitedMeta for ${key}`);
  }

  // Bux purchases: hat:26 (12 R$), hat:27 (8 R$)
  const buyHat26 = buyOfficialCatalogItem(state, alice, 'hat', 26, t0 + 1);
  assert.equal(buyHat26.ok, true);
  if (buyHat26.ok) assert.equal(buyHat26.instance, undefined);
  assert.equal(alice.roadbux, 488);
  assert.equal(alice.tix, 500);
  assert.equal(alice.ownedHats.includes(26), true);
  assert.equal(alice.avatar.hat, 26);

  const rebuyHat26 = buyOfficialCatalogItem(state, alice, 'hat', 26, t0 + 2);
  assert.equal(rebuyHat26.ok, true);
  assert.equal(alice.roadbux, 488);

  const buyHat27 = buyOfficialCatalogItem(state, alice, 'hat', 27, t0 + 3);
  assert.equal(buyHat27.ok, true);
  if (buyHat27.ok) assert.equal(buyHat27.instance, undefined);
  assert.equal(alice.roadbux, 480);
  assert.equal(alice.tix, 500);
  assert.equal(alice.ownedHats.includes(27), true);
  assert.equal(alice.avatar.hat, 27);

  const rebuyHat27 = buyOfficialCatalogItem(state, alice, 'hat', 27, t0 + 4);
  assert.equal(rebuyHat27.ok, true);
  assert.equal(alice.roadbux, 480);

  // Tix purchases: hat:28 (45 Tix), hat:29 (40 Tix)
  const buyHat28 = buyOfficialCatalogItem(state, alice, 'hat', 28, t0 + 5);
  assert.equal(buyHat28.ok, true);
  if (buyHat28.ok) assert.equal(buyHat28.instance, undefined);
  assert.equal(alice.tix, 455);
  assert.equal(alice.roadbux, 480);
  assert.equal(alice.ownedHats.includes(28), true);
  assert.equal(alice.avatar.hat, 28);

  const rebuyHat28 = buyOfficialCatalogItem(state, alice, 'hat', 28, t0 + 6);
  assert.equal(rebuyHat28.ok, true);
  assert.equal(alice.tix, 455);

  const buyHat29 = buyOfficialCatalogItem(state, alice, 'hat', 29, t0 + 7);
  assert.equal(buyHat29.ok, true);
  if (buyHat29.ok) assert.equal(buyHat29.instance, undefined);
  assert.equal(alice.tix, 415);
  assert.equal(alice.roadbux, 480);
  assert.equal(alice.ownedHats.includes(29), true);
  assert.equal(alice.avatar.hat, 29);

  const rebuyHat29 = buyOfficialCatalogItem(state, alice, 'hat', 29, t0 + 8);
  assert.equal(rebuyHat29.ok, true);
  assert.equal(alice.tix, 415);

  // Zero LimitedInstanceRecords created
  assert.equal(Object.values(state.limitedInstances!).length, 0);
});

function makePlace(id: string, creatorId: string, creatorName = 'Creator', title = 'Test Place'): PublishedPlaceRecord {
  return {
    id,
    creatorId,
    creatorName,
    title,
    description: 'A test place',
    genre: 'Obby',
    maxPlayers: 12,
    tools: [],
    brickCount: 1,
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

test('Place gamepasses: ensureGamepasses & ensureOwnedGamepasses normalize invalid legacy values', () => {
  const alice = makeUser('u1', 'Alice');
  const state = makeState([alice]);

  delete state.gamepasses;
  assert.deepEqual(ensureGamepasses(state), {});

  (state as unknown as { gamepasses: unknown }).gamepasses = null;
  assert.deepEqual(ensureGamepasses(state), {});

  (state as unknown as { gamepasses: unknown }).gamepasses = 'bad';
  assert.deepEqual(ensureGamepasses(state), {});

  (state as unknown as { gamepasses: unknown }).gamepasses = [];
  assert.deepEqual(ensureGamepasses(state), {});
  assert.equal(Array.isArray(state.gamepasses), false);

  delete alice.ownedGamepasses;
  assert.deepEqual(ensureOwnedGamepasses(alice), []);

  (alice as unknown as { ownedGamepasses: unknown }).ownedGamepasses = 'bad';
  assert.deepEqual(ensureOwnedGamepasses(alice), []);
});

test('Place gamepasses: creation validation, sanitization, limits, duplicate names, and listing', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true });
  const creator = makeUser('u1', 'BuilderBob');
  const other = makeUser('u2', 'OtherGuy');
  const state = makeState([official, creator, other]);
  state.places['p1'] = makePlace('p1', creator.id, creator.username, 'Mega Obby');
  state.places['p2'] = makePlace('p2', creator.id, creator.username, 'Second Place');

  // Official account rejected (403)
  const rOff = createPlaceGamepass(state, official, 'p1', { name: 'VIP', priceBux: 50 }, t0);
  assert.equal(rOff.ok, false);
  if (!rOff.ok) assert.equal(rOff.status, 403);

  // Non-existent place rejected (404)
  const r404 = createPlaceGamepass(state, creator, 'missing', { name: 'VIP', priceBux: 50 }, t0);
  assert.equal(r404.ok, false);
  if (!r404.ok) assert.equal(r404.status, 404);

  // Non-owner rejected (403)
  const rNonOwner = createPlaceGamepass(state, other, 'p1', { name: 'VIP', priceBux: 50 }, t0);
  assert.equal(rNonOwner.ok, false);
  if (!rNonOwner.ok) assert.equal(rNonOwner.status, 403);

  // Invalid prices -> 400
  for (const badPrice of [0, 1, -5, 1.5, Number.NaN, MAX_GAMEPASS_PRICE_BUX + 1]) {
    const rBad = createPlaceGamepass(state, creator, 'p1', { name: 'ValidName', priceBux: badPrice }, t0);
    assert.equal(rBad.ok, false, `Expected price ${badPrice} to fail`);
    if (!rBad.ok) assert.equal(rBad.status, 400);
  }

  // Invalid names -> 400
  for (const badName of ['', '   ', 'A', 'X'.repeat(41)]) {
    const rBad = createPlaceGamepass(state, creator, 'p1', { name: badName, priceBux: 10 }, t0);
    assert.equal(rBad.ok, false, `Expected name "${badName}" to fail`);
    if (!rBad.ok) assert.equal(rBad.status, 400);
  }

  // Valid creation with sanitization & iconColorIdx clamping
  const created = createPlaceGamepass(
    state,
    creator,
    'p1',
    {
      name: '  VIP Access  ',
      description: '  ' + 'D'.repeat(260) + '  ',
      priceBux: MIN_GAMEPASS_PRICE_BUX,
      iconColorIdx: 99,
    },
    t0 + 100
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.match(created.gamepass.id, /^gp-[0-9a-f]{10}$/);
  assert.equal(created.gamepass.placeId, 'p1');
  assert.equal(created.gamepass.creatorId, creator.id);
  assert.equal(created.gamepass.creatorName, creator.username);
  assert.equal(created.gamepass.name, 'VIP Access');
  assert.equal(created.gamepass.description.length, 240);
  assert.equal(created.gamepass.priceBux, 2);
  assert.equal(created.gamepass.iconColorIdx, 23);
  assert.equal(created.gamepass.active, true);
  assert.equal(created.gamepass.sales, 0);
  assert.equal(created.gamepass.createdAt, t0 + 100);
  assert.equal(created.gamepass.updatedAt, t0 + 100);

  // Case-insensitive duplicate name in same place -> 409
  const dup = createPlaceGamepass(state, creator, 'p1', { name: 'vip access', priceBux: 25 }, t0 + 200);
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.status, 409);

  // Same name in a different place is allowed
  const otherPlacePass = createPlaceGamepass(state, creator, 'p2', { name: 'VIP Access', priceBux: 25, iconColorIdx: -3 }, t0 + 200);
  assert.equal(otherPlacePass.ok, true);
  if (otherPlacePass.ok) assert.equal(otherPlacePass.gamepass.iconColorIdx, 0);

  // Fill up to MAX_GAMEPASSES_PER_PLACE (10) in p1
  for (let i = 2; i <= MAX_GAMEPASSES_PER_PLACE; i++) {
    const r = createPlaceGamepass(state, creator, 'p1', { name: `Pass #${i}`, priceBux: 10 * i }, t0 + 100 * i);
    assert.equal(r.ok, true);
  }
  // 11th rejected with 400
  const overflow = createPlaceGamepass(state, creator, 'p1', { name: 'Pass #11', priceBux: 110 }, t0 + 2000);
  assert.equal(overflow.ok, false);
  if (!overflow.ok) assert.equal(overflow.status, 400);

  // listPlaceGamepasses returns sorted ascending by createdAt with proper owned flags
  const anonList = listPlaceGamepasses(state, 'p1', null);
  assert.equal(anonList.length, MAX_GAMEPASSES_PER_PLACE);
  assert.equal(anonList[0].name, 'VIP Access');
  assert.equal(anonList[0].owned, false);
  for (let i = 1; i < anonList.length; i++) {
    assert.ok(anonList[i].createdAt >= anonList[i - 1].createdAt);
  }
  const creatorList = listPlaceGamepasses(state, 'p1', creator.id);
  assert.equal(creatorList.every((gp) => gp.owned === true), true);
  const otherList = listPlaceGamepasses(state, 'p1', other.id);
  assert.equal(otherList.every((gp) => gp.owned === false), true);
});

test('Place gamepasses: updatePlaceGamepass validates ownership, fields, duplicates, and active flag', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true });
  const creator = makeUser('u1', 'BuilderBob');
  const other = makeUser('u2', 'OtherGuy');
  const state = makeState([official, creator, other]);
  state.places['p1'] = makePlace('p1', creator.id, creator.username);

  const g1 = createPlaceGamepass(state, creator, 'p1', { name: 'Speed Coil', priceBux: 50 }, t0);
  const g2 = createPlaceGamepass(state, creator, 'p1', { name: 'Gravity Coil', priceBux: 75 }, t0 + 1);
  assert.equal(g1.ok && g2.ok, true);
  if (!g1.ok || !g2.ok) return;

  // Non-owner -> 403
  const uOther = updatePlaceGamepass(state, other, g1.gamepass.id, { priceBux: 60 }, t0 + 10);
  assert.equal(uOther.ok, false);
  if (!uOther.ok) assert.equal(uOther.status, 403);

  // Official -> 403
  const uOff = updatePlaceGamepass(state, official, g1.gamepass.id, { priceBux: 60 }, t0 + 10);
  assert.equal(uOff.ok, false);
  if (!uOff.ok) assert.equal(uOff.status, 403);

  // Missing pass -> 404
  const uMissing = updatePlaceGamepass(state, creator, 'gp-missing', { priceBux: 60 }, t0 + 10);
  assert.equal(uMissing.ok, false);
  if (!uMissing.ok) assert.equal(uMissing.status, 404);

  // Duplicate name against sibling pass -> 409
  const uDup = updatePlaceGamepass(state, creator, g1.gamepass.id, { name: 'gravity coil' }, t0 + 10);
  assert.equal(uDup.ok, false);
  if (!uDup.ok) assert.equal(uDup.status, 409);

  // Invalid price -> 400 and atomic (no partial update)
  const uBadPrice = updatePlaceGamepass(state, creator, g1.gamepass.id, { name: 'Turbo Coil', priceBux: 1 }, t0 + 10);
  assert.equal(uBadPrice.ok, false);
  if (!uBadPrice.ok) assert.equal(uBadPrice.status, 400);
  assert.equal(g1.gamepass.name, 'Speed Coil');

  // Valid update: name, description, priceBux, iconColorIdx, active=false
  const uOk = updatePlaceGamepass(
    state,
    creator,
    g1.gamepass.id,
    { name: '  Super Speed Coil  ', description: '  Zoom fast!  ', priceBux: 120, iconColorIdx: 12, active: false },
    t0 + 50
  );
  assert.equal(uOk.ok, true);
  if (!uOk.ok) return;
  assert.equal(uOk.gamepass.name, 'Super Speed Coil');
  assert.equal(uOk.gamepass.description, 'Zoom fast!');
  assert.equal(uOk.gamepass.priceBux, 120);
  assert.equal(uOk.gamepass.iconColorIdx, 12);
  assert.equal(uOk.gamepass.active, false);
  assert.equal(uOk.gamepass.updatedAt, t0 + 50);
});

test('Place gamepasses: buyPlaceGamepass applies 70% payout, updates balances/sales/ownership, and enforces guards', () => {
  const t0 = 1_700_000_000_000;
  const official = makeUser('usr-official-klautthe', 'Klautthe', { isOfficial: true, roadbux: 9999 });
  const creator = makeUser('u1', 'BuilderBob', { roadbux: 100 });
  const buyer = makeUser('u2', 'RichPlayer', { roadbux: 250 });
  const poor = makeUser('u3', 'PoorPlayer', { roadbux: 10 });
  const state = makeState([official, creator, buyer, poor]);
  state.places['p1'] = makePlace('p1', creator.id, creator.username, 'Sky Tower');

  const g = createPlaceGamepass(state, creator, 'p1', { name: 'VIP Lounge', priceBux: 100 }, t0);
  assert.equal(g.ok, true);
  if (!g.ok) return;
  const passId = g.gamepass.id;

  // Official buyer -> 403
  const bOff = buyPlaceGamepass(state, official, passId, t0 + 1);
  assert.equal(bOff.ok, false);
  if (!bOff.ok) assert.equal(bOff.status, 403);

  // Self-buy -> 400
  const bSelf = buyPlaceGamepass(state, creator, passId, t0 + 2);
  assert.equal(bSelf.ok, false);
  if (!bSelf.ok) assert.equal(bSelf.status, 400);

  // Insufficient balance -> 400 without mutation
  const bPoor = buyPlaceGamepass(state, poor, passId, t0 + 3);
  assert.equal(bPoor.ok, false);
  if (!bPoor.ok) assert.equal(bPoor.status, 400);
  assert.equal(poor.roadbux, 10);
  assert.equal(creator.roadbux, 100);
  assert.equal(g.gamepass.sales, 0);

  // Successful buy -> 100 R$ debited, 70 R$ credited (30% fee), sales=1, ownedGamepasses updated
  const bOk = buyPlaceGamepass(state, buyer, passId, t0 + 4);
  assert.equal(bOk.ok, true);
  if (!bOk.ok) return;
  assert.equal(buyer.roadbux, 150);
  assert.equal(creator.roadbux, 170);
  assert.equal(g.gamepass.sales, 1);
  assert.deepEqual(buyer.ownedGamepasses, [passId]);
  assert.deepEqual(bOk.payout, { gross: 100, net: 70, fee: 30 });
  assert.deepEqual(bOk.creatorPayout, {
    creatorId: creator.id,
    payoutBux: 70,
    passName: 'VIP Lounge',
    placeTitle: 'Sky Tower',
  });

  // Duplicate purchase -> 409
  const bDup = buyPlaceGamepass(state, buyer, passId, t0 + 5);
  assert.equal(bDup.ok, false);
  if (!bDup.ok) assert.equal(bDup.status, 409);
  assert.equal(buyer.roadbux, 150);

  // Inactive pass -> 409
  updatePlaceGamepass(state, creator, passId, { active: false }, t0 + 6);
  poor.roadbux = 500;
  const bInactive = buyPlaceGamepass(state, poor, passId, t0 + 7);
  assert.equal(bInactive.ok, false);
  if (!bInactive.ok) assert.equal(bInactive.status, 409);

  // Re-activate, test missing/official creator -> 400
  updatePlaceGamepass(state, creator, passId, { active: true }, t0 + 8);
  creator.isOfficial = true;
  const bOffCreator = buyPlaceGamepass(state, poor, passId, t0 + 9);
  assert.equal(bOffCreator.ok, false);
  if (!bOffCreator.ok) assert.equal(bOffCreator.status, 400);

  delete state.users[creator.id];
  const bMissingCreator = buyPlaceGamepass(state, poor, passId, t0 + 10);
  assert.equal(bMissingCreator.ok, false);
  if (!bMissingCreator.ok) assert.equal(bMissingCreator.status, 400);
});

test('Place gamepasses: userOwnsGamepass supports ID, case-insensitive name, creator auto-ownership, cross-place isolation, and off-sale retention', () => {
  const t0 = 1_700_000_000_000;
  const creator = makeUser('u1', 'BuilderBob', { roadbux: 100 });
  const buyer = makeUser('u2', 'Buyer', { roadbux: 500 });
  const stranger = makeUser('u3', 'Stranger', { roadbux: 500 });
  const state = makeState([creator, buyer, stranger]);
  state.places['p1'] = makePlace('p1', creator.id, creator.username, 'Place One');
  state.places['p2'] = makePlace('p2', creator.id, creator.username, 'Place Two');

  const g1 = createPlaceGamepass(state, creator, 'p1', { name: 'VIP Sword', priceBux: 50 }, t0);
  const g2 = createPlaceGamepass(state, creator, 'p2', { name: 'VIP Sword', priceBux: 50 }, t0 + 1);
  assert.equal(g1.ok && g2.ok, true);
  if (!g1.ok || !g2.ok) return;

  assert.equal(buyPlaceGamepass(state, buyer, g1.gamepass.id, t0 + 2).ok, true);

  // Buyer owns g1 in p1 by ID and by case-insensitive name
  assert.equal(userOwnsGamepass(state, buyer.id, 'p1', g1.gamepass.id), true);
  assert.equal(userOwnsGamepass(state, buyer.id, 'p1', 'vip sword'), true);
  assert.equal(userOwnsGamepass(state, buyer.id, 'p1', '  VIP SWORD  '), true);

  // Cross-place isolation: buyer does NOT own g1 or 'VIP Sword' in p2
  assert.equal(userOwnsGamepass(state, buyer.id, 'p2', g1.gamepass.id), false);
  assert.equal(userOwnsGamepass(state, buyer.id, 'p2', 'VIP Sword'), false);

  // Creator has automatic ownership without buying
  assert.equal(userOwnsGamepass(state, creator.id, 'p1', g1.gamepass.id), true);
  assert.equal(userOwnsGamepass(state, creator.id, 'p1', 'vip sword'), true);

  // Buyer retains ownership after pass is set inactive
  updatePlaceGamepass(state, creator, g1.gamepass.id, { active: false }, t0 + 3);
  assert.equal(userOwnsGamepass(state, buyer.id, 'p1', g1.gamepass.id), true);
  assert.equal(userOwnsGamepass(state, buyer.id, 'p1', 'vip sword'), true);

  // Stranger, guest (null/undefined), empty passRef -> false
  assert.equal(userOwnsGamepass(state, stranger.id, 'p1', g1.gamepass.id), false);
  assert.equal(userOwnsGamepass(state, null, 'p1', g1.gamepass.id), false);
  assert.equal(userOwnsGamepass(state, undefined, 'p1', 'VIP Sword'), false);
  assert.equal(userOwnsGamepass(state, buyer.id, 'p1', '   '), false);
  assert.equal(userOwnsGamepass(state, buyer.id, '', g1.gamepass.id), false);
});

test('Non-Limited-U bundle rejects duplicate purchase with 409 Already owned without charging twice', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { tix: 500, roadbux: 100 });
  const state = makeState([alice]);

  const first = buyOfficialCatalogItem(state, alice, 'bundle', 'bundle-knight', t0);
  assert.equal(first.ok, true);
  assert.equal(alice.tix, 435); // 500 - 65

  const second = buyOfficialCatalogItem(state, alice, 'bundle', 'bundle-knight', t0 + 1);
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 409);
    assert.match(second.error, /already owned/i);
  }
  assert.equal(alice.tix, 435, 'Second bundle purchase must not debit Tix again');
});

test('HTTP Track 1 security & economy regressions: CORS PUT/trycloudflare, Secure cookie, guestbook/comments validation, message read changed, locked exchange/quests', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tmpDb = path.join(os.tmpdir(), `roadblocks-track1-http-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevCf = process.env.ALLOW_TRYCLOUDFLARE;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.ALLOW_TRYCLOUDFLARE;

  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, trustProxy: true });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    // 1. CORS includes PUT and blocks .trycloudflare.com unless ALLOW_TRYCLOUDFLARE=1
    const corsDenied = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://evil-tunnel.trycloudflare.com' },
    });
    assert.ok(corsDenied.headers.get('access-control-allow-methods')?.includes('PUT'), 'CORS methods must include PUT');
    assert.equal(corsDenied.headers.get('access-control-allow-origin'), null, '.trycloudflare.com must not be allowed by default');

    process.env.ALLOW_TRYCLOUDFLARE = '1';
    const corsAllowed = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://my-tunnel.trycloudflare.com' },
    });
    assert.equal(corsAllowed.headers.get('access-control-allow-origin'), 'https://my-tunnel.trycloudflare.com');
    delete process.env.ALLOW_TRYCLOUDFLARE;

    // 2. Secure cookie set when x-forwarded-proto is https, omitted on plain http
    const regHttp = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Track1Alice', password: 'password123' }),
    });
    assert.equal(regHttp.status, 201);
    const httpCookieHeader = regHttp.headers.get('set-cookie') || '';
    assert.ok(!/;\s*Secure\b/i.test(httpCookieHeader), 'Plain HTTP cookie should not have Secure');
    const aliceCookie = httpCookieHeader.split(';')[0];
    const aliceSignupBody = (await regHttp.json()) as any;
    assert.equal(aliceSignupBody.dailyStipendAwarded, false);
    const aliceUser = aliceSignupBody.user;
    assert.equal(aliceUser.tix, 20);
    assert.ok(aliceUser.dailyEconomy && typeof aliceUser.dailyEconomy.day === 'string');

    const regHttps = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({ username: 'Track1Bob', password: 'password123' }),
    });
    assert.equal(regHttps.status, 201);
    const httpsCookieHeader = regHttps.headers.get('set-cookie') || '';
    assert.ok(/;\s*Secure\b/i.test(httpsCookieHeader), 'HTTPS cookie must include Secure attribute');
    const bobCookie = httpsCookieHeader.split(';')[0];

    // 3. Guestbook & Catalog comments reject nonexistent / overly long IDs
    const badGb = await fetch(`${base}/api/places/nonexistent-place-xyz/guestbook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ text: 'spam' }),
    });
    assert.equal(badGb.status, 404);
    assert.equal(srv.repo.state.guestbook['nonexistent-place-xyz'], undefined);

    const longGb = await fetch(`${base}/api/places/${'x'.repeat(70)}/guestbook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ text: 'spam' }),
    });
    assert.equal(longGb.status, 400);

    const okGb = await fetch(`${base}/api/places/crossroads/guestbook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ text: 'Nice map!' }),
    });
    assert.equal(okGb.status, 201);

    const badComment = await fetch(`${base}/api/catalog/fake-item-key/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ text: 'spam' }),
    });
    assert.equal(badComment.status, 404);
    assert.equal(srv.repo.state.itemComments['fake-item-key'], undefined);

    const okComment = await fetch(`${base}/api/catalog/hat:1/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ text: 'Classic cap!' }),
    });
    assert.equal(okComment.status, 201);

    // 4. POST /api/messages/:id/read returns changed: true first time, changed: false second time
    const sendMsg = await fetch(`${base}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ toUsername: 'Track1Bob', subject: 'Hello', body: 'World' }),
    });
    assert.equal(sendMsg.status, 201);
    const msgId = ((await sendMsg.json()) as any).message.id;

    const read1 = await fetch(`${base}/api/messages/${msgId}/read`, {
      method: 'POST',
      headers: { Cookie: bobCookie },
    });
    assert.equal(read1.status, 200);
    assert.deepEqual(await read1.json(), { ok: true, changed: true });

    const read2 = await fetch(`${base}/api/messages/${msgId}/read`, {
      method: 'POST',
      headers: { Cookie: bobCookie },
    });
    assert.equal(read2.status, 200);
    assert.deepEqual(await read2.json(), { ok: true, changed: false });

    // 5. Economy exchange & quests claim work through withEconomyLock
    const exRes = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: 1 }),
    });
    assert.equal(exRes.status, 200);
    const exData = await exRes.json() as any;
    assert.equal(exData.user.roadbux, aliceUser.roadbux + 1);
    assert.equal(exData.user.tix, aliceUser.tix - 20);

    srv.repo.state.users[aliceUser.id].dailyQuests!.progress.win_match = 1;
    const qRes = await fetch(`${base}/api/me/quests/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ questId: 'win_match' }),
    });
    assert.equal(qRes.status, 200);
    const qResDup = await fetch(`${base}/api/me/quests/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ questId: 'win_match' }),
    });
    assert.equal(qResDup.status, 400);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevCf === undefined) delete process.env.ALLOW_TRYCLOUDFLARE; else process.env.ALLOW_TRYCLOUDFLARE = prevCf;
  }
});

test('Economy rebalance constants, DAILY_QUEST_DEFS, and computeSessionRewardRaw mutual exclusivity', () => {
  assert.equal(STARTER_TIX, 20);
  assert.equal(STARTER_ROADBUX, 15);
  assert.equal(TIX_PER_ROADBUX, 20);
  assert.equal(MAX_DAILY_EXCHANGE_BUX, 25);
  assert.equal(SESSION_DAILY_TIX_CAP, 120);
  assert.equal(SESSION_DAILY_BUX_CAP, 50);
  assert.equal(SCRIPT_TIX_HOURLY_CAP, 15);
  assert.equal(SCRIPT_TIX_DAILY_CAP, 30);
  assert.equal(SCRIPT_TIX_MAX_PER_CALL, 3);
  assert.equal(CREATOR_VISITS_PER_BUX, 5);
  assert.equal(CREATOR_VISIT_PAYOUT_BUX, 2);
  assert.equal(CREATOR_DAILY_VISIT_BUX_CAP, 40);

  const byId = Object.fromEntries(DAILY_QUEST_DEFS.map((q) => [q.id, q]));
  assert.equal(byId.play_rounds.rewardTix, 10);
  assert.equal(byId.play_rounds.rewardBux, 5);
  assert.equal(byId.score_kos.rewardTix, 15);
  assert.equal(byId.score_kos.rewardBux, 7);
  assert.equal(byId.win_match.rewardTix, 20);
  assert.equal(byId.win_match.rewardBux, 10);

  // Zero activity yields 0 Tix, 0 R$, isActivePlay=false
  const idle = computeSessionRewardRaw({ placeId: 'crossroads', kos: 0, wins: 0 });
  assert.equal(idle.isActivePlay, false);
  assert.equal(idle.rawTix, 0);
  assert.equal(idle.rawBux, 0);

  // Combat clamps kos<=12, wins<=2 and ignores obbySec
  const combat = computeSessionRewardRaw({ placeId: 'crossroads', kos: 99, wins: 9, obbySec: 25 });
  assert.equal(combat.obbyFinished, false);
  assert.equal(combat.isActivePlay, true);
  assert.equal(combat.rawTix, 12 * 4 + 2 * 15); // 78
  assert.equal(combat.rawBux, Math.floor(12 / 2) * 2 + 2 * 8); // 28

  // Obby ignores kos/wins and validates 8..3600 bounds
  const obbyCheat = computeSessionRewardRaw({ placeId: 'obby', kos: 10, wins: 2, obbySec: 7.9 });
  assert.equal(obbyCheat.obbyFinished, false);
  assert.equal(obbyCheat.isActivePlay, false);
  assert.equal(obbyCheat.rawTix, 0);
  assert.equal(obbyCheat.rawBux, 0);

  const obbyTooSlow = computeSessionRewardRaw({ placeId: 'obby', kos: 10, wins: 2, obbySec: 3601 });
  assert.equal(obbyTooSlow.obbyFinished, false);
  assert.equal(obbyTooSlow.rawTix, 0);

  const obbyOk = computeSessionRewardRaw({ placeId: 'obby', kos: 10, wins: 2, obbySec: 45.2 });
  assert.equal(obbyOk.obbyFinished, true);
  assert.equal(obbyOk.isActivePlay, true);
  assert.equal(obbyOk.rawTix, 15);
  assert.equal(obbyOk.rawBux, 8);
});

test('applySessionRewards: official guard, daily caps, UTC rollover, Day-1 & Day-7 streaks, and legacy mid-day migration', () => {
  const day1Ms = Date.UTC(2026, 11, 5, 12, 0, 0); // 2026-12-05
  const day2Ms = Date.UTC(2026, 11, 6, 12, 0, 0); // 2026-12-06

  // Official account rejected
  const official = makeUser('usr-off', 'Roadblocks', { isOfficial: true, tix: 0, roadbux: 0 });
  const offRes = applySessionRewards(official, { placeId: 'crossroads', kos: 5, wins: 1 }, day1Ms);
  assert.equal(offRes.ok, false);
  assert.equal(official.tix, 0);
  assert.equal(official.roadbux, 0);

  // Brand-new signup (lastActivePlayDate: '', loginStreak: 0, lastLoginDate: today) gets Day-1 active streak (5 Tix, 2 R$)
  const newbie = makeUser('u-new', 'NewPlayer', {
    tix: 20,
    roadbux: 15,
    lastLoginDate: '2026-12-05',
    lastActivePlayDate: '',
    loginStreak: 0,
  });
  // Empty round does NOT award streak or session rewards
  const emptyRes = applySessionRewards(newbie, { placeId: 'crossroads', kos: 0, wins: 0 }, day1Ms);
  assert.equal(emptyRes.ok, true);
  if (!emptyRes.ok) return;
  assert.equal(emptyRes.earnedTix, 0);
  assert.equal(emptyRes.earnedBux, 0);
  assert.equal(emptyRes.streakBonus, undefined);
  assert.equal(newbie.loginStreak, 0);

  // First active match awards session reward + Day-1 streak
  const s1 = applySessionRewards(newbie, { placeId: 'crossroads', kos: 4, wins: 1 }, day1Ms);
  assert.equal(s1.ok, true);
  if (!s1.ok) return;
  assert.equal(s1.earnedTix, 4 * 4 + 15); // 31
  assert.equal(s1.earnedBux, 4 + 8); // 12
  assert.deepEqual(s1.streakBonus, { awarded: true, streak: 1, bonusTix: 5, bonusBux: 2, isMilestone: false });
  assert.equal(newbie.tix, 20 + 31 + 5);
  assert.equal(newbie.roadbux, 15 + 12 + 2);
  assert.equal(newbie.loginStreak, 1);
  assert.equal(newbie.lastActivePlayDate, '2026-12-05');

  // Repeated sessions hit daily caps (120 Tix, 50 R$) and do not re-award streak
  applySessionRewards(newbie, { placeId: 'crossroads', kos: 12, wins: 2 }, day1Ms + 1000); // +78 Tix (tot 109), +28 R$ (tot 40)
  const s3 = applySessionRewards(newbie, { placeId: 'crossroads', kos: 12, wins: 2 }, day1Ms + 2000);
  assert.equal(s3.ok, true);
  if (!s3.ok) return;
  assert.equal(s3.earnedTix, 11); // 120 - 109
  assert.equal(s3.earnedBux, 10); // 50 - 40
  assert.equal(s3.streakBonus, undefined);
  assert.equal(newbie.dailyEconomy?.sessionTix, 120);
  assert.equal(newbie.dailyEconomy?.sessionBux, 50);

  // Next UTC day resets daily caps and advances streak to Day 2 (7 Tix, 2 R$)
  const sNextDay = applySessionRewards(newbie, { placeId: 'obby', kos: 0, wins: 0, obbySec: 30 }, day2Ms);
  assert.equal(sNextDay.ok, true);
  if (!sNextDay.ok) return;
  assert.equal(sNextDay.obbyFinished, true);
  assert.equal(sNextDay.earnedTix, 15);
  assert.equal(sNextDay.earnedBux, 8);
  assert.deepEqual(sNextDay.streakBonus, { awarded: true, streak: 2, bonusTix: 7, bonusBux: 2, isMilestone: false });

  // Day-7 milestone awards 15 Tix + 10 R$
  const day7Bonus = computeActivePlayStreakBonus('2026-12-04', 6, day1Ms);
  assert.deepEqual(day7Bonus, {
    awarded: true,
    today: '2026-12-05',
    nextStreak: 7,
    bonusTix: 15,
    bonusBux: 10,
    isMilestone: true,
  });

  // Pre-deploy legacy mid-day user (no dailyEconomy, no lastActivePlayDate, lastLoginDate === today, loginStreak: 4)
  // must NOT double-dip today and must keep loginStreak: 4
  const legacyMidDay = makeUser('u-leg', 'LegacyUser', {
    tix: 50,
    roadbux: 15,
    lastLoginDate: '2026-12-05',
    loginStreak: 4,
  });
  const legRes = applySessionRewards(legacyMidDay, { placeId: 'obby', kos: 0, wins: 0, obbySec: 25 }, day1Ms);
  assert.equal(legRes.ok, true);
  if (!legRes.ok) return;
  assert.equal(legRes.streakBonus, undefined);
  assert.equal(legacyMidDay.dailyEconomy?.activeStreakClaimed, true);
  assert.equal(legacyMidDay.loginStreak, 4);
  assert.equal(legacyMidDay.tix, 50 + 15);
  assert.equal(legacyMidDay.roadbux, 15 + 8);

  // ensureDailyEconomyState sanitizes corrupt/negative values
  const sanitized = ensureDailyEconomyState(
    { day: '2026-12-05', sessionTix: -5, sessionBux: Number.NaN, exchangedBux: 3.9, creatorVisitBux: Infinity, scriptTix: 2, activeStreakClaimed: false },
    '2026-12-05'
  );
  assert.deepEqual(sanitized, {
    day: '2026-12-05',
    sessionTix: 0,
    sessionBux: 0,
    exchangedBux: 3,
    creatorVisitBux: 0,
    scriptTix: 2,
    activeStreakClaimed: false,
  });
});

test('applyCurrencyExchange & computeCurrencyExchange: 20:1 rate, 25 R$/day cap, strict input validation, official guard', () => {
  const day1Ms = Date.UTC(2026, 11, 5, 12, 0, 0);
  const day2Ms = Date.UTC(2026, 11, 6, 12, 0, 0);

  // Strict invalid inputs rejected
  for (const bad of [true, false, null, undefined, '', 0, -1, 1.5, 26, Number.NaN]) {
    const r = computeCurrencyExchange(1000, 0, 'tix_to_bux', bad, 0);
    assert.equal(r.ok, false, `Expected ${String(bad)} to be rejected`);
  }

  // Official account rejected
  const official = makeUser('usr-off', 'Klautthe', { isOfficial: true, tix: 1000, roadbux: 0 });
  const offEx = applyCurrencyExchange(official, 'tix_to_bux', 1, day1Ms);
  assert.equal(offEx.ok, false);
  if (!offEx.ok) assert.equal(offEx.status, 403);

  const player = makeUser('u-ex', 'Exchanger', { tix: 1000, roadbux: 10 });
  const r1 = applyCurrencyExchange(player, 'tix_to_bux', 20, day1Ms);
  assert.equal(r1.ok, true);
  assert.equal(player.tix, 1000 - 20 * 20); // 600
  assert.equal(player.roadbux, 30);
  assert.equal(player.dailyEconomy?.exchangedBux, 20);

  // Exceeding remaining 5 R$ cap fails with 400
  const rOver = applyCurrencyExchange(player, 'tix_to_bux', 6, day1Ms);
  assert.equal(rOver.ok, false);
  if (!rOver.ok) {
    assert.equal(rOver.status, 400);
    assert.match(rOver.error, /5/);
  }

  // Remaining 5 R$ succeeds
  const r2 = applyCurrencyExchange(player, 'tix_to_bux', 5, day1Ms);
  assert.equal(r2.ok, true);
  assert.equal(player.tix, 500);
  assert.equal(player.roadbux, 35);
  assert.equal(player.dailyEconomy?.exchangedBux, 25);

  // Next UTC day resets cap
  const rNext = applyCurrencyExchange(player, 'tix_to_bux', 1, day2Ms);
  assert.equal(rNext.ok, true);
  assert.equal(player.tix, 480);
  assert.equal(player.roadbux, 36);
  assert.equal(player.dailyEconomy?.exchangedBux, 1);
});

test('recordCreatorPlaceVisit: Sybil 0-activity filter, deduplication, official/self guards, 5-visit +2 R$ payout, 40 R$/day cap, 100-cap, stale-day pruning', () => {
  const day1Ms = Date.UTC(2026, 11, 5, 12, 0, 0);
  const day2Ms = Date.UTC(2026, 11, 6, 12, 0, 0);

  const creator = makeUser('u-creator', 'MapMaker', { roadbux: 10 });
  const officialCreator = makeUser('u-off-c', 'Roadblocks', { isOfficial: true, roadbux: 0 });
  const sybilAlt = makeUser('u-alt', 'FreshAlt', { stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] } });
  const officialVisitor = makeUser('u-off-v', 'Jemni', { isOfficial: true, stats: { totalWins: 5, totalKos: 5, roundsPlayed: 5, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] } });

  const visitors: UserRecord[] = [];
  for (let i = 0; i < 105; i++) {
    visitors.push(makeUser(`u-vis-${i}`, `Visitor${i}`, {
      stats: { totalWins: 0, totalKos: 0, roundsPlayed: 1, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    }));
  }

  const state = makeState([creator, officialCreator, sybilAlt, officialVisitor, ...visitors]);
  state.places['p-comm'] = makePlace('p-comm', creator.id, creator.username, 'Creator World');
  state.places['p-off'] = makePlace('p-off', officialCreator.id, officialCreator.username, 'Official World');
  state.placeDailyVisitors = {
    'stale-place': { day: '2026-12-01', userIds: ['old-u'] },
  };

  // Stale-day entry pruned on first call; null / self / sybil / official visitor / official creator all ignored
  assert.equal(recordCreatorPlaceVisit(state, 'p-comm', null, day1Ms).uniqueToday, false);
  assert.equal(state.placeDailyVisitors!['stale-place'], undefined, 'Stale-day placeDailyVisitors must be pruned');
  assert.equal(recordCreatorPlaceVisit(state, 'p-comm', creator, day1Ms).uniqueToday, false);
  assert.equal(recordCreatorPlaceVisit(state, 'p-comm', sybilAlt, day1Ms).uniqueToday, false);
  assert.equal(recordCreatorPlaceVisit(state, 'p-comm', officialVisitor, day1Ms).uniqueToday, false);
  assert.equal(recordCreatorPlaceVisit(state, 'p-off', visitors[0], day1Ms).uniqueToday, false);
  assert.equal(state.places['p-comm'].qualifiedVisits || 0, 0);

  // First 4 unique active visitors -> no payout yet; duplicate visitor ignored
  for (let i = 0; i < 4; i++) {
    const res = recordCreatorPlaceVisit(state, 'p-comm', visitors[i], day1Ms);
    assert.equal(res.uniqueToday, true);
    assert.equal(res.creatorPayoutBux, 0);
  }
  const dup = recordCreatorPlaceVisit(state, 'p-comm', visitors[0], day1Ms);
  assert.equal(dup.uniqueToday, false);
  assert.equal(state.places['p-comm'].qualifiedVisits, 4);

  // 5th unique active visitor -> +2 R$ payout
  const fifth = recordCreatorPlaceVisit(state, 'p-comm', visitors[4], day1Ms);
  assert.equal(fifth.uniqueToday, true);
  assert.equal(fifth.creatorPayoutBux, 2);
  assert.equal(creator.roadbux, 12);
  assert.equal(creator.dailyEconomy?.creatorVisitBux, 2);

  // Remaining visitors up to 100 -> creator hits 40 R$/day cap (20 payouts * 2 R$) and stops appending to placeDailyVisitors
  for (let i = 5; i < 105; i++) {
    recordCreatorPlaceVisit(state, 'p-comm', visitors[i], day1Ms);
  }
  assert.equal(creator.dailyEconomy?.creatorVisitBux, 40);
  assert.equal(creator.roadbux, 50); // 10 + 40
  assert.equal(state.placeDailyVisitors!['p-comm'].userIds.length, 100);
  assert.equal(state.places['p-comm'].qualifiedVisits, 100);

  // Next UTC day prunes day1 entries and allows fresh unique visits again
  ensurePlaceDailyVisitors(state, '2026-12-06');
  assert.equal(state.placeDailyVisitors!['p-comm'], undefined);
  const nextDayVisit = recordCreatorPlaceVisit(state, 'p-comm', visitors[0], day2Ms);
  assert.equal(nextDayVisit.uniqueToday, true);
  assert.equal(ensurePlaceDailyVisitors(state, '2026-12-06')['p-comm']?.userIds.length, 1);
});

test('HTTP E2E Economy Rebalance: auth guards, session-result caps/exclusivity/streak, exchange 20:1 & 25/day cap, creator visits, republish qualifiedVisits, and public summary privacy', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-econ-rebal-http-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-econ-rebal-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const addr = srv.httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;

  async function signup(username: string) {
    const r = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'password123' }),
    });
    assert.equal(r.status, 201, `signup ${username} failed`);
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    const body = (await r.json()) as any;
    return { cookie, body, user: body.user };
  }

  try {
    // 1. 401 on unauthenticated /api/me/session-result and /api/economy/exchange
    const unauthSess = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ placeId: 'crossroads', deltaKos: 3, deltaWins: 1, roundsPlayed: 1 }),
    });
    assert.equal(unauthSess.status, 401);

    const unauthEx = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: 1 }),
    });
    assert.equal(unauthEx.status, 401);

    // 2. Signup gives 20 Tix, 15 R$, dailyStipendAwarded=false, dailyEconomy present
    const p1 = await signup('RebalPlayer1');
    assert.equal(p1.body.dailyStipendAwarded, false);
    assert.equal(p1.user.tix, 20);
    assert.equal(p1.user.roadbux, 15);
    assert.equal(p1.user.dailyEconomy.sessionTix, 0);
    assert.equal(p1.user.dailyEconomy.exchangedBux, 0);

    // 3. Session result with 0 KOs, 0 wins, roundsPlayed: 2 gives 0 Tix, 0 R$, no streakBonus
    const idleRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ placeId: 'crossroads', deltaKos: 0, deltaWins: 0, roundsPlayed: 2 }),
    });
    assert.equal(idleRes.status, 200);
    const idleData = (await idleRes.json()) as any;
    assert.equal(idleData.earnedTix, 0);
    assert.equal(idleData.earnedBux, 0);
    assert.equal(idleData.streakBonus, undefined);
    assert.equal(idleData.user.dailyEconomy.activeStreakClaimed, false);

    // 4. Active combat session awards Tix + R$ + Day-1 streakBonus (5 Tix, 2 R$)
    const activeRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ placeId: 'crossroads', deltaKos: 4, deltaWins: 1, roundsPlayed: 1 }),
    });
    assert.equal(activeRes.status, 200);
    const activeData = (await activeRes.json()) as any;
    assert.equal(activeData.earnedTix, 31); // 4*4 + 15
    assert.equal(activeData.earnedBux, 12); // 4 + 8
    assert.deepEqual(activeData.streakBonus, {
      awarded: true,
      streak: 1,
      bonusTix: 5,
      bonusBux: 2,
      isMilestone: false,
    });
    assert.equal(activeData.user.dailyEconomy.sessionTix, 31);
    assert.equal(activeData.user.dailyEconomy.sessionBux, 12);
    assert.equal(activeData.user.dailyEconomy.activeStreakClaimed, true);

    // 5. Obby vs combat mutual exclusivity
    const obbyPlayer = await signup('RebalObby');
    const obbyRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: obbyPlayer.cookie },
      body: JSON.stringify({ placeId: 'obby', deltaKos: 10, deltaWins: 2, roundsPlayed: 1, obbySec: 32.5 }),
    });
    assert.equal(obbyRes.status, 200);
    const obbyData = (await obbyRes.json()) as any;
    assert.equal(obbyData.earnedTix, 15);
    assert.equal(obbyData.earnedBux, 8);
    assert.equal(obbyData.user.stats.totalKos, 0, 'Obby must not credit combat KOs');
    assert.equal(obbyData.user.stats.totalWins, 0, 'Obby must not credit combat wins');
    assert.equal(obbyData.user.stats.obbyBestSec, 32.5);
    assert.equal(obbyData.user.badges.obby_finisher, true);

    const combatPlayer = await signup('RebalCombat');
    const combatRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: combatPlayer.cookie },
      body: JSON.stringify({ placeId: 'crossroads', deltaKos: 2, deltaWins: 0, roundsPlayed: 1, obbySec: 20 }),
    });
    assert.equal(combatRes.status, 200);
    const combatData = (await combatRes.json()) as any;
    assert.equal(combatData.earnedTix, 8);
    assert.equal(combatData.earnedBux, 2);
    assert.equal(combatData.user.stats.obbyBestSec, null, 'Combat must not set obbyBestSec');
    assert.equal(combatData.user.badges.obby_finisher, undefined, 'Combat must not unlock obby badge');

    // 6. Persisted daily session caps (120 Tix, 50 R$) across multiple requests
    await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ placeId: 'crossroads', deltaKos: 12, deltaWins: 2, roundsPlayed: 2 }),
    });
    const capRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ placeId: 'crossroads', deltaKos: 12, deltaWins: 2, roundsPlayed: 2 }),
    });
    assert.equal(capRes.status, 200);
    const capData = (await capRes.json()) as any;
    assert.equal(capData.earnedTix, 11); // 120 - (31 + 78)
    assert.equal(capData.earnedBux, 10); // 50 - (12 + 28)
    assert.equal(capData.user.dailyEconomy.sessionTix, 120);
    assert.equal(capData.user.dailyEconomy.sessionBux, 50);

    // 7. /api/economy/exchange: 20:1 rate, rejects booleans, enforces 25 R$/day persisted cap
    srv.repo.state.users[p1.user.id].tix = 1000;
    const boolEx = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: true }),
    });
    assert.equal(boolEx.status, 400);

    const ex20 = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: 20 }),
    });
    assert.equal(ex20.status, 200);
    const ex20Data = (await ex20.json()) as any;
    assert.equal(ex20Data.user.tix, 600);
    assert.equal(ex20Data.user.dailyEconomy.exchangedBux, 20);

    const exOver = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: 6 }),
    });
    assert.equal(exOver.status, 400);

    const ex5 = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: 5 }),
    });
    assert.equal(ex5.status, 200);
    const ex5Data = (await ex5.json()) as any;
    assert.equal(ex5Data.user.dailyEconomy.exchangedBux, 25);

    const exAfterCap = await fetch(`${base}/api/economy/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1.cookie },
      body: JSON.stringify({ direction: 'tix_to_bux', amount: 1 }),
    });
    assert.equal(exAfterCap.status, 400);

    // 8. Creator Place visit payouts (+2 R$ per 5 unique active visitors), 0-activity alt & self-visit ignored, republish preserves qualifiedVisits
    const creator = await signup('RebalCreator');
    const pubRes = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: creator.cookie },
      body: JSON.stringify({
        title: 'Creator Payout Place',
        description: 'Testing visit payouts',
        genre: 'Obby',
        bricks: [{ x: 0, y: 0, z: 0, sx: 10, sy: 1, sz: 10, colorIdx: 1, mat: 0, flags: 1 }],
      }),
    });
    assert.equal(pubRes.status, 201);
    const placeId = ((await pubRes.json()) as any).place.id as string;
    const creatorStartBux = srv.repo.state.users[creator.user.id].roadbux;

    // Creator self-visit ignored
    await fetch(`${base}/api/places/${placeId}/visit`, {
      method: 'POST',
      headers: { Cookie: creator.cookie },
    });
    assert.equal(srv.repo.state.places[placeId].qualifiedVisits || 0, 0);

    // 0-activity alt ignored
    const alt = await signup('RebalZeroAlt');
    await fetch(`${base}/api/places/${placeId}/visit`, {
      method: 'POST',
      headers: { Cookie: alt.cookie },
    });
    assert.equal(srv.repo.state.places[placeId].qualifiedVisits || 0, 0);

    // 5 unique active visitors -> creator earns +2 R$
    for (let i = 1; i <= 5; i++) {
      const vis = await signup(`RebalVis${i}`);
      srv.repo.state.users[vis.user.id].stats.roundsPlayed = 1;
      const vRes = await fetch(`${base}/api/places/${placeId}/visit`, {
        method: 'POST',
        headers: { Cookie: vis.cookie },
      });
      assert.equal(vRes.status, 200);
    }
    assert.equal(srv.repo.state.places[placeId].qualifiedVisits, 5);
    const payoutNotif = srv.repo.state.notifications.find(
      (n) => n.userId === creator.user.id && n.text.includes('Place Visit Payout:')
    );
    assert.ok(payoutNotif, 'expected creator visit payout notification');
    assert.equal(payoutNotif!.linkHash, `#/game/${encodeURIComponent(placeId)}`);
    assert.equal(srv.repo.state.users[creator.user.id].roadbux, creatorStartBux + 2);

    // Republishing preserves qualifiedVisits
    const repubRes = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: creator.cookie },
      body: JSON.stringify({
        id: placeId,
        title: 'Creator Payout Place v2',
        description: 'Republished',
        genre: 'Obby',
        bricks: [{ x: 0, y: 0, z: 0, sx: 12, sy: 1, sz: 12, colorIdx: 1, mat: 0, flags: 1 }],
      }),
    });
    assert.equal(repubRes.status, 200);
    assert.equal(srv.repo.state.places[placeId].qualifiedVisits, 5);

    // 9. Public summary (/api/users/:username) never leaks dailyEconomy, passwordHash, or salt
    const pubUserRes = await fetch(`${base}/api/users/${encodeURIComponent('RebalPlayer1')}`);
    assert.equal(pubUserRes.status, 200);
    const pubUserData = (await pubUserRes.json()) as any;
    assert.equal(pubUserData.user.dailyEconomy, undefined);
    assert.equal(pubUserData.user.passwordHash, undefined);
    assert.equal(pubUserData.user.salt, undefined);
    assert.equal(pubUserData.user.tix, undefined);
    assert.equal(pubUserData.user.roadbux, undefined);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpDs); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
  }
});

test('pruneTerminalTrades and expireTrades keep pending trades and bound terminal history', () => {
  const t0 = 1_700_000_000_000;
  const alice = makeUser('u1', 'Alice', { roadbux: 500 });
  const bob = makeUser('u2', 'Bob', { roadbux: 500 });
  const state = makeState([alice, bob]);

  const trades: NonNullable<DbStateSnapshot['trades']> = (state.trades = {});
  // Seed 210 terminal trades (mix of accepted/declined/cancelled/expired) and 5 pending trades
  for (let i = 0; i < 210; i++) {
    const statuses: Array<'accepted' | 'declined' | 'cancelled' | 'expired'> = ['accepted', 'declined', 'cancelled', 'expired'];
    const id = `tr-term-${i}`;
    trades[id] = {
      id,
      fromUserId: alice.id,
      toUserId: bob.id,
      offerInstanceIds: [],
      offerBux: 0,
      requestInstanceIds: [],
      requestBux: 0,
      status: statuses[i % statuses.length],
      createdAt: t0 + i * 1000,
      updatedAt: t0 + i * 1000,
      expiresAt: t0 + 86_400_000,
    };
  }
  for (let i = 0; i < 5; i++) {
    const id = `tr-pend-${i}`;
    trades[id] = {
      id,
      fromUserId: alice.id,
      toUserId: bob.id,
      offerInstanceIds: [],
      offerBux: 0,
      requestInstanceIds: [],
      requestBux: 0,
      status: 'pending',
      createdAt: t0 + i,
      updatedAt: t0 + i,
      expiresAt: i < 2 ? t0 + 500 : t0 + 999_999_999,
    };
  }

  // expireTrades at t0 + 300_000 expires the 2 due pending trades (making 212 terminal) and prunes oldest 12 (0..11)
  const expired = expireTrades(state, t0 + 300_000, 200);
  assert.equal(expired, 2);

  const remaining = Object.values(trades);
  const pendingLeft = remaining.filter((tr) => tr.status === 'pending');
  const terminalLeft = remaining.filter((tr) => tr.status !== 'pending');
  assert.equal(pendingLeft.length, 3, 'All non-expired pending trades must remain untouched');
  assert.equal(terminalLeft.length, 200, 'Terminal trades must be capped at maxTerminal=200');
  // Oldest terminal trades (0..11) were pruned; newest (including tr-term-209) were kept
  assert.equal(trades['tr-term-0'], undefined);
  assert.equal(trades['tr-term-11'], undefined);
  assert.ok(trades['tr-term-209']);

  // Direct pruneTerminalTrades with smaller cap
  const removed = pruneTerminalTrades(state, 50);
  assert.equal(removed, 150);
  assert.equal(Object.values(trades).filter((tr) => tr.status !== 'pending').length, 50);
  assert.equal(Object.values(trades).filter((tr) => tr.status === 'pending').length, 3);
});

test('POST /api/me/session-result with WS enabled rejects unknown places and unverified direct farming', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-sess-guard-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-sess-guard-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: true, disableRateLimit: true });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    const signRes = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'FarmAttempt1', password: 'password123' }),
    });
    assert.equal(signRes.status, 201);
    const cookie = (signRes.headers.get('set-cookie') || '').split(';')[0];
    const uid = ((await signRes.json()) as any).user.id as string;

    // 1. Unknown placeId is rejected with 404
    const badPlace = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ placeId: 'does-not-exist', deltaKos: 5, deltaWins: 1, roundsPlayed: 1 }),
    });
    assert.equal(badPlace.status, 404);

    // 2. Direct POST without active GameRoom or visit is rejected with 403
    const directFarm = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ placeId: 'obby', deltaKos: 10, deltaWins: 2, roundsPlayed: 2, sentChat: true, obbySec: 12.0 }),
    });
    assert.equal(directFarm.status, 403);
    assert.equal(srv.repo.state.users[uid].stats.obbyBestSec, null);
    assert.equal(Object.keys(srv.repo.state.users[uid].badges).length, 0);
    assert.equal((srv.repo.state.highScores['obby'] || []).length, 0);

    // 3. /api/places/:id/visit without a ServerGameRoom session is always rejected with 403
    const visitRes = await fetch(`${base}/api/places/obby/visit`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(visitRes.status, 200);
    const visitOnly = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ placeId: 'obby', deltaKos: 0, deltaWins: 1, roundsPlayed: 1, obbySec: 15.0 }),
    });
    assert.equal(visitOnly.status, 403);
    assert.equal(srv.repo.state.users[uid].stats.obbyBestSec, null);
    assert.equal(srv.repo.state.users[uid].badges['obby_finisher'], undefined);

    // Helper: connect an authenticated WS client, create a room, and optionally leave
    const { WebSocket } = await import('ws');
    const { encodeChatPacket } = await import('../src/engine/netcode');
    const token = cookie.split('=')[1];
    const openWsAndCreateRoom = async (placeId: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const waitMsg = (type: string) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 4000);
          const onMsg = (raw: Buffer | string, isBinary: boolean) => {
            if (isBinary) return;
            const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
            if (parsed.type === type) {
              clearTimeout(timer);
              ws.off('message', onMsg);
              resolve(parsed);
            }
          };
          ws.on('message', onMsg);
        });
      const authOk = waitMsg('auth_ok');
      ws.send(JSON.stringify({ type: 'auth', token }));
      await authOk;
      const joined = waitMsg('room_joined');
      ws.send(JSON.stringify({
        type: 'create_room',
        placeId,
        placeTitle: placeId,
        serverName: `Test ${placeId}`,
        maxPlayers: 8,
        isPrivate: false,
      }));
      const joinData = await joined;
      // Wait briefly for addPlayerAsync to settle on the ServerGameRoom
      await new Promise((r) => setTimeout(r, 30));
      return { ws, serverId: String(joinData.serverId), slot: Number(joinData.slot) };
    };

    // 4. Idle WS room player sending forged stats gets 0 KOs, 0 wins, 0 badges, 0 leaderboard entries
    const idleRoom = await openWsAndCreateRoom('sfoth');
    const forgedRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ placeId: 'sfoth', deltaKos: 12, deltaWins: 2, roundsPlayed: 2, sentChat: true, obbySec: 8.0 }),
    });
    assert.equal(forgedRes.status, 200);
    const forgedData = (await forgedRes.json()) as any;
    assert.equal(forgedData.earnedTix, 0);
    assert.equal(forgedData.earnedBux, 0);
    assert.equal(forgedData.user.stats.totalKos, 0);
    assert.equal(forgedData.user.stats.totalWins, 0);
    assert.equal(forgedData.user.stats.roundsPlayed, 0);
    assert.equal(Object.keys(forgedData.user.badges).length, 0);
    assert.equal((srv.repo.state.highScores['sfoth'] || []).length, 0);

    // 5. Legitimate player earns KOs + chat in ServerGameRoom, leaves via leave_room, THEN POSTs /api/me/session-result
    const gameRoom = (srv.hub as unknown as { gameRooms: Map<string, { world: { pKos: Int32Array } }> }).gameRooms.get(idleRoom.serverId);
    assert.ok(gameRoom, 'expected active ServerGameRoom in hub');
    gameRoom!.world.pKos[idleRoom.slot] = 3;
    idleRoom.ws.send(Buffer.from(encodeChatPacket(idleRoom.slot, 'gg!')));
    await new Promise((r) => setTimeout(r, 30));
    // Leave room BEFORE submitting session-result (reproduces gameClient.ts leave_room race)
    idleRoom.ws.send(JSON.stringify({ type: 'leave_room' }));
    await new Promise((r) => setTimeout(r, 40));
    assert.notEqual(srv.hub.getUserPresence(uid).status, 'playing', 'player should have already left room');

    const legitRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ placeId: 'sfoth', deltaKos: 0, deltaWins: 0, roundsPlayed: 0, sentChat: false }),
    });
    assert.equal(legitRes.status, 200);
    const legitData = (await legitRes.json()) as any;
    assert.equal(legitData.user.stats.totalKos, 3, 'server-observed KOs must survive leave_room race');
    assert.equal(legitData.user.badges['sfoth_firstko'], true, 'sfoth_firstko badge must unlock from server-observed KOs');
    assert.equal(legitData.user.badges['crossroads_social'], true, 'chat badge must unlock from server-observed PKT_CHAT');
    assert.ok(legitData.earnedTix > 0, 'legitimate server-observed KOs must earn Tix');

    // Second POST after consuming the ended session must be rejected with 403
    const replayRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ placeId: 'sfoth', deltaKos: 10 }),
    });
    assert.equal(replayRes.status, 403);
    idleRoom.ws.close();
  } finally {
    srv.hub.dispose();
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpDs); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
  }
});

test('Track A regressions: Neon requireVerifiedSession (#1), IP-only auth rate limit (#2), route payload limits (#17), and T-Shirt min price/fee (#20)', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-tracka-http-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-tracka-http-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;

  // Server configured like Neon: attachWs: false + requireVerifiedSession: true + rate limit enabled
  const srv = await startServer(0, {
    host: '127.0.0.1',
    attachWs: false,
    requireVerifiedSession: true,
    disableRateLimit: false,
  });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    // Sign up creator and buyer
    const s1 = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'TrackACreator', password: 'password123' }),
    });
    assert.equal(s1.status, 201);
    const d1 = (await s1.json()) as any;
    const creatorToken = d1.token as string;

    const s2 = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'TrackABuyer', password: 'password123' }),
    });
    assert.equal(s2.status, 201);
    const d2 = (await s2.json()) as any;
    const buyerToken = d2.token as string;

    // #1: With attachWs: false + requireVerifiedSession: true, unverified session-result MUST return 403
    const sessRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorToken}` },
      body: JSON.stringify({ placeId: 'sfoth', deltaKos: 5, deltaWins: 1, roundsPlayed: 1 }),
    });
    assert.equal(sessRes.status, 403, 'Neon config must enforce verified sessions even when attachWs is false');

    // #20: Custom T-Shirt with priceTix: 1 must be rejected with 400; priceTix: 2 succeeds and pays 70% (1 Tix)
    const pixels = new Array(256).fill(1);
    const badShirt = await fetch(`${base}/api/catalog/tshirt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorToken}` },
      body: JSON.stringify({ name: 'One Tix Shirt', priceTix: 1, pixels16: pixels }),
    });
    assert.equal(badShirt.status, 400);

    const goodShirt = await fetch(`${base}/api/catalog/tshirt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creatorToken}` },
      body: JSON.stringify({ name: 'Two Tix Shirt', priceTix: 2, pixels16: pixels }),
    });
    assert.equal(goodShirt.status, 201);
    const shirtId = ((await goodShirt.json()) as any).item.id as string;

    const creatorBefore = srv.repo.findUserById(d1.user.id)!.tix;
    const buyShirt = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ kind: 'custom-tshirt', itemId: shirtId }),
    });
    assert.equal(buyShirt.status, 200);
    assert.equal(srv.repo.findUserById(d1.user.id)!.tix, creatorBefore + 1, '2 Tix custom T-Shirt should pay creator 1 Tix (30% fee)');

    // #17: Per-route JSON payload limit: /api/auth/login rejects >512KB with 413, /api/places accepts >512KB
    const bigPayload = JSON.stringify({ username: 'TrackACreator', password: 'x'.repeat(600_000) });
    const bigLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bigPayload,
    });
    assert.equal(bigLogin.status, 413, 'Normal routes like /api/auth/login must reject >512KB payloads with 413');

    const bigPlace = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Big', data: 'a'.repeat(600_000) }),
    });
    assert.equal(bigPlace.status, 401, '/api/places must allow >512KB JSON bodies (reaching auth check 401, not 413)');

    // #2: Rotating Bearer tokens on /api/auth/signup must NOT bypass IP-based auth rate limit (15/min)
    // We already did 2 signups above; 13 more should succeed/process, and the 16th MUST return 429 even with fresh Bearer tokens!
    const tokens = [creatorToken, buyerToken];
    let hit429 = false;
    for (let i = 0; i < 16; i++) {
      const tok = tokens[i % tokens.length];
      const r = await fetch(`${base}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ username: `AuthRateU${i}`, password: 'password123' }),
      });
      if (r.status === 201) {
        const j = (await r.json()) as any;
        if (j.token) tokens.push(j.token);
      } else if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, 'Rotating Bearer tokens must not bypass /api/auth/signup IP rate limit');
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpDs); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
  }
});

test('createTradeOffer enforces MAX_PENDING_TRADES_PER_USER (25), prunes expired trades, and enforces global cap (#17)', async () => {
  const { MAX_PENDING_TRADES_PER_USER, MAX_PENDING_TRADES_GLOBAL } = await import('./economy');
  assert.equal(MAX_PENDING_TRADES_PER_USER, 25);
  assert.equal(MAX_PENDING_TRADES_GLOBAL, 2000);

  const alice = makeUser('u-alice', 'Alice', { tix: 0, roadbux: 5000 });
  const bob = makeUser('u-bob', 'Bob', { tix: 0, roadbux: 5000 });
  const state = makeState([alice, bob]);
  bootstrapLimitedCatalog(state, 1000);

  const buyA = buyOfficialCatalogItem(state, alice, 'hat', 15, 1000);
  assert.equal(buyA.ok, true);
  const instA = (buyA as any).instance.id as string;

  const now = 2000;
  for (let i = 0; i < MAX_PENDING_TRADES_PER_USER; i++) {
    const r = createTradeOffer(state, alice, bob, { offerInstanceIds: [instA], offerBux: 0, requestInstanceIds: [], requestBux: 0 }, now + i);
    assert.equal(r.ok, true, `trade ${i + 1} should succeed`);
  }

  // 26th pending trade for Alice must be rejected with 429
  const overflow = createTradeOffer(state, alice, bob, { offerInstanceIds: [instA], offerBux: 0, requestInstanceIds: [], requestBux: 0 }, now + 100);
  assert.equal(overflow.ok, false);
  if (!overflow.ok) assert.equal(overflow.status, 429);

  // After trades expire, createTradeOffer prunes them and allows a new trade
  const afterExpiry = now + 8 * 86400_000;
  const recovered = createTradeOffer(state, alice, bob, { offerInstanceIds: [instA], offerBux: 0, requestInstanceIds: [], requestBux: 0 }, afterExpiry);
  assert.equal(recovered.ok, true, 'expired trades should be pruned before checking pending cap');
});

test('buyOfficialCatalogItem applies computeSellerPayout to legacy priceTix=1 custom T-Shirts (no 0% fee bypass) (#20)', () => {
  const creator = makeUser('u-c1', 'LegacyCreator', { tix: 10, roadbux: 0 });
  const buyer = makeUser('u-b1', 'LegacyBuyer', { tix: 10, roadbux: 0 });
  const state = makeState([creator, buyer]);
  state.customCatalog['ctsh-legacy1'] = {
    id: 'ctsh-legacy1',
    kind: 'tshirt',
    creatorId: creator.id,
    creatorName: creator.username,
    name: 'Legacy 1 Tix',
    description: 'Legacy',
    priceTix: 1,
    pixels16: new Array(256).fill(1),
    sales: 0,
    createdAt: 1000,
  };
  const res = buyOfficialCatalogItem(state, buyer, 'custom-tshirt', 'ctsh-legacy1', 2000);
  assert.equal(res.ok, true);
  assert.equal(buyer.tix, 9);
  assert.equal(creator.tix, 10, 'Legacy 1-Tix T-Shirt must not pay 100% (0% fee) to creator');
});

test('Block 1 #10: createTradeOffer and POST /api/trades reject blocked users (either direction)', async () => {
  const [{ default: os }, { default: path }, { default: fs }, { startServer }] = await Promise.all([
    import('node:os'),
    import('node:path'),
    import('node:fs'),
    import('./index'),
  ]);
  const tmpDb = path.join(os.tmpdir(), `rb-block-trade-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-block-trade-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  delete process.env.DATABASE_URL;
  const srv = await startServer(0, { attachWs: false, disableRateLimit: true });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const suA = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'TradeBlockerA', password: 'password123' }),
    });
    const { token: tokA, user: userA } = (await suA.json()) as { token: string; user: { id: string } };
    const suB = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'TradeBlockerB', password: 'password123' }),
    });
    const { user: userB } = (await suB.json()) as { user: { id: string } };

    // Give userA a limited instance and have userB block userA
    srv.repo.state.limitedInstances = {
      'inst-blk-1': {
        id: 'inst-blk-1',
        itemKey: 'hat:1',
        serial: 1,
        ownerId: userA.id,
        acquiredAt: Date.now(),
        resalePriceBux: null,
        listedAt: null,
      },
    };
    srv.repo.findUserById(userB.id)!.blockedUsers = [userA.id];

    // Unit check
    const unitRes = createTradeOffer(srv.repo.state, srv.repo.findUserById(userA.id)!, srv.repo.findUserById(userB.id)!, {
      offerInstanceIds: ['inst-blk-1'],
      offerBux: 0,
      requestInstanceIds: [],
      requestBux: 0,
    });
    assert.equal(unitRes.ok, false);
    if (!unitRes.ok) assert.equal(unitRes.status, 403);

    // HTTP check
    const httpRes = await fetch(`${base}/api/trades`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokA}` },
      body: JSON.stringify({ toUsername: 'TradeBlockerB', offerInstanceIds: ['inst-blk-1'], offerBux: 0, requestInstanceIds: [], requestBux: 0 }),
    });
    assert.equal(httpRes.status, 403);
  } finally {
    srv.hub.dispose(); await new Promise<void>((r) => srv.httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`, tmpDs]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 1 #19: POST /api/me/session-result restores verified session if reward application fails inside withEconomyLock', async () => {
  const [{ default: os }, { default: path }, { default: fs }, { startServer }] = await Promise.all([
    import('node:os'),
    import('node:path'),
    import('node:fs'),
    import('./index'),
  ]);
  const tmpDb = path.join(os.tmpdir(), `rb-sess-restore-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-sess-restore-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  delete process.env.DATABASE_URL;
  const srv = await startServer(0, { attachWs: false, requireVerifiedSession: true, disableRateLimit: true });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const su = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'SessRestoreUser', password: 'password123' }),
    });
    const { token, user } = (await su.json()) as { token: string; user: { id: string } };

    // Seed a verified session and simulate an error inside withEconomyLock so catch restores it
    await srv.hub.restoreVerifiedSessionAsync(user.id, {
      placeId: 'crossroads',
      kos: 2,
      wins: 1,
      rounds: 1,
      sentChat: false,
      obbyBestSec: null,
    });
    const origAddHighScore = srv.repo.addHighScore.bind(srv.repo);
    srv.repo.addHighScore = () => {
      srv.repo.addHighScore = origAddHighScore;
      throw new Error('simulated session processing error');
    };

    const badRes = await fetch(`${base}/api/me/session-result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ placeId: 'crossroads' }),
    });
    assert.equal(badRes.status, 500);

    // Verified session must still be present (restored on error)
    const restored = await srv.hub.consumeVerifiedSessionAsync(user.id, 'crossroads');
    assert.ok(restored, 'verified session must be restored when withEconomyLock throws');
    assert.equal(restored!.kos, 2);
    assert.equal(restored!.wins, 1);
  } finally {
    srv.hub.dispose(); await new Promise<void>((r) => srv.httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`, tmpDs]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 1 Audit #10/#11/#14: trade banned/blocked guards, 1 R$ sweetener rejected, and purchased custom T-Shirt cannot be deleted', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  // #14: createTradeOffer rejects 1 R$ sweetener (100% fee) and accepts 0 or >= 2
  const alice = makeUser('u-a14', 'Alice14', { roadbux: 100 });
  const bob = makeUser('u-b14', 'Bob14', { roadbux: 100 });
  const state = makeState([alice, bob]);
  bootstrapLimitedCatalog(state);
  state.limitedInstances!['inst-a14'] = { id: 'inst-a14', itemKey: 'hat:41', serial: 1, ownerId: alice.id, resalePriceBux: null, listedAt: null, acquiredAt: 1000 };
  state.limitedInstances!['inst-b14'] = { id: 'inst-b14', itemKey: 'hat:41', serial: 2, ownerId: bob.id, resalePriceBux: null, listedAt: null, acquiredAt: 1000 };

  const badOffer1 = createTradeOffer(state, alice, bob, { offerInstanceIds: ['inst-a14'], offerBux: 1, requestInstanceIds: ['inst-b14'], requestBux: 0 });
  assert.equal(badOffer1.ok, false);
  assert.equal(badOffer1.status, 400);

  const badReq1 = createTradeOffer(state, alice, bob, { offerInstanceIds: ['inst-a14'], offerBux: 0, requestInstanceIds: ['inst-b14'], requestBux: 1 });
  assert.equal(badReq1.ok, false);
  assert.equal(badReq1.status, 400);

  const goodOffer2 = createTradeOffer(state, alice, bob, { offerInstanceIds: ['inst-a14'], offerBux: 2, requestInstanceIds: ['inst-b14'], requestBux: 0 });
  assert.equal(goodOffer2.ok, true);

  // #10: respondToTrade rejects accept when blocked or banned
  bob.blockedUsers = [alice.id];
  const blockedAccept = respondToTrade(state, bob, goodOffer2.trade.id, 'accept');
  assert.equal(blockedAccept.ok, false);
  assert.equal(blockedAccept.status, 403);
  bob.blockedUsers = [];

  alice.ban = { reason: 'rule violation', until: null, at: Date.now() };
  const bannedAccept = respondToTrade(state, bob, goodOffer2.trade.id, 'accept');
  assert.equal(bannedAccept.ok, false);
  assert.equal(bannedAccept.status, 403);
  assert.equal(state.trades![goodOffer2.trade.id].status, 'cancelled', 'accepting trade with banned user must cancel trade');

  // #11: HTTP DELETE /api/catalog/tshirt/:id returns 409 after purchase, 200 when unsold
  const tmpDb = path.join(os.tmpdir(), `rb-tshirt-del-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-tshirt-del-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  const srv = await startServer(0, { attachWs: false });
  const base = `http://127.0.0.1:${srv.port}`;
  try {
    const s1 = await fetch(`${base}/api/auth/signup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ShirtMaker', password: 'password123' }),
    });
    const { token: makerTok } = (await s1.json()) as { token: string };
    const s2 = await fetch(`${base}/api/auth/signup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ShirtBuyer', password: 'password123' }),
    });
    const { token: buyerTok } = (await s2.json()) as { token: string };

    const pixels16 = new Array(256).fill(1);
    const pub1 = await fetch(`${base}/api/catalog/tshirt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makerTok}` },
      body: JSON.stringify({ name: 'Sold Tee', priceTix: 10, pixels16 }),
    });
    assert.equal(pub1.status, 201);
    const { item: soldItem } = (await pub1.json()) as { item: { id: string } };

    const buyRes = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerTok}` },
      body: JSON.stringify({ kind: 'custom-tshirt', itemId: soldItem.id }),
    });
    assert.equal(buyRes.status, 200);

    const delSold = await fetch(`${base}/api/catalog/tshirt/${soldItem.id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${makerTok}` },
    });
    assert.equal(delSold.status, 409, 'purchased custom T-Shirt must return 409 on DELETE');

    const pub2 = await fetch(`${base}/api/catalog/tshirt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makerTok}` },
      body: JSON.stringify({ name: 'Unsold Tee', priceTix: 10, pixels16 }),
    });
    const { item: unsoldItem } = (await pub2.json()) as { item: { id: string } };
    const delUnsold = await fetch(`${base}/api/catalog/tshirt/${unsoldItem.id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${makerTok}` },
    });
    assert.equal(delUnsold.status, 200, 'unsold custom T-Shirt may still be deleted');
  } finally {
    srv.hub.dispose();
    await new Promise<void>((r) => srv.httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`, tmpDs]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 2 SUB1 (RB-054, RB-188, RB-189, RB-190): banned seller/creator guards, free item ownership, Limited-U bundle stock/serials/tshirt, createTradeOffer input validation', () => {
  const alice = makeUser('u-alice', 'Alice', { tix: 5000, roadbux: 5000 });
  const bob = makeUser('u-bob', 'Bob', { tix: 5000, roadbux: 5000 });
  const state = makeState([alice, bob]);

  // RB-054: banned seller cannot sell resale listing
  state.limitedInstances!['inst-resale-ban'] = {
    id: 'inst-resale-ban',
    itemKey: 'hat:15',
    ownerId: alice.id,
    serial: 1,
    resalePriceBux: 100,
    listedAt: 1000,
    acquiredAt: 1000,
  };
  alice.ban = { reason: 'banned', until: null, at: 1000 };
  const buyBannedResale = buyResaleInstance(state, bob, 'inst-resale-ban', 2000);
  assert.equal(buyBannedResale.ok, false);
  if (!buyBannedResale.ok) assert.equal(buyBannedResale.status, 400);

  // RB-054: banned creator receives no payout on custom-tshirt buy
  state.customCatalog['ctsh-ban-1'] = {
    id: 'ctsh-ban-1',
    kind: 'tshirt',
    creatorId: alice.id,
    creatorName: alice.username,
    name: 'Banned Tee',
    description: '',
    priceTix: 20,
    pixels16: new Array(256).fill(1),
    sales: 0,
    createdAt: 1000,
  };
  const aliceTixBefore = alice.tix;
  const buyBannedTee = buyOfficialCatalogItem(state, bob, 'custom-tshirt', 'ctsh-ban-1', 2000);
  assert.equal(buyBannedTee.ok, true);
  assert.equal(alice.tix, aliceTixBefore, 'RB-054: banned creator must not receive T-Shirt payout');

  // RB-054: banned creator gamepass purchase rejected
  state.places['comm-ban-gp'] = {
    id: 'comm-ban-gp',
    creatorId: alice.id,
    creatorName: alice.username,
    title: 'Banned Place',
    description: '',
    genre: 'Social',
    maxPlayers: 8,
    tools: [1],
    brickCount: 1,
    packedBricks: { v: 1, tags: [], rows: [[0, 0, 0, 4, 2, 4, 0, 0, 1, 1, 0, 0, 0, 0, 0, -1]] },
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: 1000,
    updatedAt: 1000,
  };
  (state.gamepasses ||= {})['gp-ban-1'] = {
    id: 'gp-ban-1',
    placeId: 'comm-ban-gp',
    creatorId: alice.id,
    creatorName: alice.username,
    name: 'VIP',
    description: '',
    priceBux: 50,
    iconColorIdx: 1,
    active: true,
    sales: 0,
    createdAt: 1000,
    updatedAt: 1000,
  };
  const buyBannedGp = buyPlaceGamepass(state, bob, 'gp-ban-1', 2000);
  assert.equal(buyBannedGp.ok, false);
  if (!buyBannedGp.ok) assert.equal(buyBannedGp.status, 400);
  delete alice.ban;

  // RB-188: Free official catalog item added to ownership array and increments catalogSales
  bob.ownedHats = [0];
  const freeBuy = buyOfficialCatalogItem(state, bob, 'hat', 1, 2000);
  assert.equal(freeBuy.ok, true);
  assert.ok(bob.ownedHats.includes(1), 'RB-188: free hat must be added to ownedHats');
  assert.equal(state.catalogSales['hat-1'], 1, 'RB-188: free hat must increment catalogSales');

  // RB-189: Limited-U bundle respects meta.stock, increments counters independently without skipping, and mints Limited-U tshirt
  bootstrapLimitedCatalog(state, 2000);
  state.limitedMeta!['hat:16'].minted = 2;
  state.limitedMeta!['face:10'].minted = 0;
  state.limitedMeta!['hat:16'].stock = 3;
  state.limitedMeta!['tshirt:11'] = {
    itemKey: 'tshirt:11',
    status: 'limited-u',
    stock: 5,
    minted: 0,
    recentSales: [],
  };
  const shogunBuy = buyOfficialCatalogItem(state, bob, 'bundle', 'bundle-samurai', 2000);
  assert.equal(shogunBuy.ok, true);
  if (shogunBuy.ok) {
    assert.equal(shogunBuy.instances?.length, 3, 'RB-189: Limited-U tshirt must also be minted');
    assert.equal(shogunBuy.instances?.[0].serial, 3, 'RB-189: hat serial advances to 3');
    assert.equal(shogunBuy.instances?.[1].serial, 1, 'RB-189: face serial must not skip to 3');
    assert.equal(shogunBuy.instances?.[2].itemKey, 'tshirt:11');
    assert.equal(shogunBuy.instances?.[2].serial, 1);
  }
  // Next buy must reject because hatMeta.minted (3) >= hatMeta.stock (3) even though def.limitedUStock is 100
  const shogunSoldOut = buyOfficialCatalogItem(state, bob, 'bundle', 'bundle-samurai', 2001);
  assert.equal(shogunSoldOut.ok, false, 'RB-189: must respect meta.stock');

  // RB-190: createTradeOffer rejects non-array instance IDs, NaN, and float Roadbux with 400
  const badArr = createTradeOffer(state, alice, bob, {
    offerInstanceIds: 'not-an-array' as unknown as string[],
    offerBux: 0,
    requestInstanceIds: [],
    requestBux: 0,
  }, 2000);
  assert.equal(badArr.ok, false);
  if (!badArr.ok) assert.equal(badArr.status, 400);

  state.limitedInstances!['inst-tr-1'] = {
    id: 'inst-tr-1',
    itemKey: 'hat:15',
    ownerId: alice.id,
    serial: 2,
    resalePriceBux: null,
    listedAt: null,
    acquiredAt: 1000,
  };
  const badFloat = createTradeOffer(state, alice, bob, {
    offerInstanceIds: ['inst-tr-1'],
    offerBux: 12.5,
    requestInstanceIds: [],
    requestBux: 0,
  }, 2000);
  assert.equal(badFloat.ok, false);
  if (!badFloat.ok) assert.equal(badFloat.status, 400);

  const badNaN = createTradeOffer(state, alice, bob, {
    offerInstanceIds: ['inst-tr-1'],
    offerBux: Number.NaN,
    requestInstanceIds: [],
    requestBux: 0,
  }, 2000);
  assert.equal(badNaN.ok, false);
  if (!badNaN.ok) assert.equal(badNaN.status, 400);
});

test('Block 2 SUB1 HTTP P0/P1/P2/P3 (RB-005, RB-058, RB-060, RB-061, RB-199, RB-200, RB-201, RB-203, RB-204, RB-205, RB-297)', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-sub1-http-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-sub1-http-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevKey = process.env.ROADBLOCKS_ADMIN_KEY;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  process.env.ROADBLOCKS_ADMIN_KEY = 'sub1-promote-secret';

  // trustProxy: false to test RB-205
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true, trustProxy: false });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    // RB-205: spoofed X-Forwarded-Proto: https must NOT set Secure when trustProxy is false
    const regA = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({ username: 'Sub1Alice', password: 'password123' }),
    });
    assert.equal(regA.status, 201);
    const cookieHeaderA = regA.headers.get('set-cookie') || '';
    assert.ok(!/;\s*Secure\b/i.test(cookieHeaderA), 'RB-205: trustProxy=false must ignore X-Forwarded-Proto');
    const cookieA = cookieHeaderA.split(';')[0];

    const regB = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Sub1Bob', password: 'password123' }),
    });
    assert.equal(regB.status, 201);
    const cookieB = (regB.headers.get('set-cookie') || '').split(';')[0];

    // RB-005: prototype pollution / global object corruption blocked
    const protoVote = await fetch(`${base}/api/places/__proto__/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ vote: 'up' }),
    });
    assert.equal(protoVote.status, 404, 'RB-005: __proto__ vote must return 404');
    assert.equal(({} as any).likes, undefined, 'RB-005: Object.prototype must not be polluted');

    const ctorVisit = await fetch(`${base}/api/places/constructor/visit`, { method: 'POST' });
    assert.equal(ctorVisit.status, 404, 'RB-005: constructor visit must return 404');
    assert.equal((Object as any).visits, undefined, 'RB-005: Object.visits must not be mutated');

    const protoFav = await fetch(`${base}/api/places/__proto__/favorite`, {
      method: 'POST',
      headers: { Cookie: cookieA },
    });
    assert.equal(protoFav.status, 404);

    // RB-058: /api/admin/catalog/promote rejects proxied/remote requests with 404
    const proxiedPromote = await fetch(`${base}/api/admin/catalog/promote`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sub1-promote-secret',
        'X-Forwarded-For': '203.0.113.5',
      },
      body: JSON.stringify({ itemKey: 'hat:14' }),
    });
    assert.equal(proxiedPromote.status, 404, 'RB-058: proxied /api/admin/catalog/promote must return 404');

    // RB-060: PATCH /api/me/profile blocks unreleased/undefined Live Item ID 249
    const unownedEquip = await fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ avatar: { hat: 249, face: 249, tshirt: 249 } }),
    });
    assert.equal(unownedEquip.status, 200);
    const profBody = (await unownedEquip.json()) as any;
    assert.notEqual(profBody.user.avatar.hat, 249, 'RB-060: undefined hat ID must not be equipped');
    assert.notEqual(profBody.user.avatar.face, 249, 'RB-060: undefined face ID must not be equipped');
    assert.notEqual(profBody.user.avatar.tshirt, 249, 'RB-060: undefined tshirt ID must not be equipped');

    // RB-199 + RB-297: sanitizeNode strips __proto__/constructor and POST /api/places truncates maxPlayers & clamps bricks
    const pubPlace = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        title: 'Sanitize Test',
        maxPlayers: 4.9,
        packedBricks: {
          v: 1,
          tags: ['t0'],
          rows: [[1e300, -1e300, 5, 99999, 2, 4, -5, 99, 1, 5, 0, 0, 0, 0, 0, 99]],
        },
        scripts: [{
          id: 'sc1',
          name: 'ProtoScript',
          stacks: [[{
            id: 'n1',
            op: 'on_start',
            fields: { __proto__: 'bad', constructor: 'bad', okField: 'good' },
            inputs: { __proto__: { op: 'const', fields: {} }, constructor: { op: 'const', fields: {} } },
          }]],
        }],
      }),
    });
    assert.equal(pubPlace.status, 201);
    const placeData = ((await pubPlace.json()) as any).place;
    assert.equal(placeData.maxPlayers, 4, 'RB-297: maxPlayers must be truncated integer');
    assert.equal(placeData.packedBricks.rows[0][0], 4096, 'RB-297: x clamped');
    assert.equal(placeData.packedBricks.rows[0][1], -4096, 'RB-297: y clamped');
    assert.equal(placeData.packedBricks.rows[0][3], 1024, 'RB-297: sx clamped');
    assert.equal(placeData.packedBricks.rows[0][6], 0, 'RB-297: negative colorIdx clamped to 0');
    assert.equal(placeData.packedBricks.rows[0][15], -1, 'RB-297: out-of-range tagIdx clamped to -1');
    const nodeFields = placeData.scripts[0].stacks[0][0].fields;
    assert.equal(Object.prototype.hasOwnProperty.call(nodeFields, '__proto__'), false, 'RB-199: __proto__ stripped');
    assert.equal(Object.prototype.hasOwnProperty.call(nodeFields, 'constructor'), false, 'RB-199: constructor stripped');
    assert.equal(nodeFields.okField, 'good');

    // RB-200: Player DataStore PUT returns 413 when 64-key quota would drop the new key
    const aliceId = srv.repo.findUserByUsername('Sub1Alice')!.id;
    for (let i = 0; i < 64; i++) {
      const r = await fetch(`${base}/api/places/${placeData.id}/datastore/player/${aliceId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ key: `k${i}`, value: i }),
      });
      assert.equal(r.status, 200);
    }
    const overQuota = await fetch(`${base}/api/places/${placeData.id}/datastore/player/${aliceId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ key: 'k64_overflow', value: 64 }),
    });
    assert.equal(overQuota.status, 413, 'RB-200: 65th player DataStore key must return 413 instead of silent 200');

    // RB-201: isValidCatalogItemId rejects prototype keys (toString, constructor)
    const badComment = await fetch(`${base}/api/catalog/toString/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(badComment.status, 404, 'RB-201: prototype key catalog comment must return 404');

    // RB-203: Pagination on /api/users, /api/places, /api/catalog
    const usersPage = await (await fetch(`${base}/api/users?limit=1&offset=0`)).json() as any;
    assert.equal(usersPage.users.length, 1);
    assert.ok(typeof usersPage.total === 'number' && usersPage.total >= 2);
    assert.equal(usersPage.limit, 1);

    const placesPage = await (await fetch(`${base}/api/places?limit=1&offset=0`)).json() as any;
    assert.equal(placesPage.communityPlaces.length, 1);
    assert.equal(placesPage.limit, 1);

    const catalogPage = await (await fetch(`${base}/api/catalog?limit=1&offset=0`)).json() as any;
    assert.equal(catalogPage.limit, 1);
    assert.equal(typeof catalogPage.totalCustomItems, 'number');

    // RB-204: POST /api/friends/respond rejects replaying accept/decline on already-accepted friendship
    const frReq = await fetch(`${base}/api/friends/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ username: 'Sub1Bob' }),
    });
    assert.equal(frReq.status, 201);
    const { requestId } = (await frReq.json()) as any;
    const frAcc = await fetch(`${base}/api/friends/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ requestId, action: 'accept' }),
    });
    assert.equal(frAcc.status, 200);
    const frReplay = await fetch(`${base}/api/friends/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ requestId, action: 'decline' }),
    });
    assert.equal(frReplay.status, 404, 'RB-204: replaying respond on accepted friendship must return 404');

    // RB-061: Per-user place creation cap (25)
    for (let i = 1; i < 25; i++) {
      const r = await fetch(`${base}/api/places`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({
          title: `CapPlace ${i}`,
          packedBricks: { v: 1, tags: [], rows: [[0, 0, 0, 4, 2, 4, 0, 0, 1, 1, 0, 0, 0, 0, 0, -1]] },
        }),
      });
      assert.equal(r.status, 201);
    }
    const cap26 = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        title: 'CapPlace 26',
        packedBricks: { v: 1, tags: [], rows: [[0, 0, 0, 4, 2, 4, 0, 0, 1, 1, 0, 0, 0, 0, 0, -1]] },
      }),
    });
    assert.equal(cap26.status, 400, 'RB-061: 26th place per user must be rejected');
  } finally {
    srv.hub.dispose();
    await new Promise<void>((r) => srv.httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevKey === undefined) delete process.env.ROADBLOCKS_ADMIN_KEY; else process.env.ROADBLOCKS_ADMIN_KEY = prevKey;
    for (const f of [tmpDb, `${tmpDb}.admin-key`, tmpDs]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 2 SUB1 Postgres middleware (RB-006, RB-057, RB-059): client abort does not release lock early, 4xx rolls back partial mutations, notifyUser skipped on rollback', async () => {
  const { RoadblocksRepository, PostgresBackend } = await import('./db');
  const { startServer } = await import('./index');
  let stateRow: Record<string, unknown> | null = null;
  let rollbacks = 0;
  let commits = 0;
  let failNextSave = false;
  const fakePool = {
    async query(sql: string, params?: unknown[]) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q === 'BEGIN' || q.startsWith('SELECT pg_advisory_xact_lock') || q.startsWith('CREATE TABLE')) return { rows: [] };
      if (q === 'COMMIT') { commits++; return { rows: [] }; }
      if (q === 'ROLLBACK') { rollbacks++; return { rows: [] }; }
      if (q.startsWith("SELECT payload FROM roadblocks_state")) return { rows: stateRow ? [{ payload: stateRow }] : [] };
      if (q.startsWith('SELECT id, payload FROM roadblocks_places')) return { rows: [] };
      if (q.startsWith('INSERT INTO roadblocks_state')) {
        if (failNextSave) throw new Error('simulated pg commit failure');
        stateRow = JSON.parse(String(params?.[0])) as Record<string, unknown>;
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const prevSingle = process.env.ROADBLOCKS_SINGLE_INSTANCE;
  delete process.env.ROADBLOCKS_SINGLE_INSTANCE;
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', fakePool));
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true, repo });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    // Sign up two users
    const rA = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PgSub1A', password: 'password123' }),
    });
    assert.equal(rA.status, 201);
    const cookieA = (rA.headers.get('set-cookie') || '').split(';')[0];

    // RB-059: 4xx response must roll back and NOT commit to Postgres
    const rollbacksBefore = rollbacks;
    const commitsBefore = commits;
    const badLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PgSub1A', password: 'wrongpassword' }),
    });
    assert.equal(badLogin.status, 401);
    assert.ok(rollbacks > rollbacksBefore, 'RB-059: 401 response must trigger pgTx rollback');
    assert.equal(commits, commitsBefore, 'RB-059: 401 response must not commit');

    // RB-057: When Postgres flush fails inside withEconomyLock, hub.notifyUser must NOT be called
    const rB = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PgSub1B', password: 'password123' }),
    });
    assert.equal(rB.status, 201);
    const cookieB = (rB.headers.get('set-cookie') || '').split(';')[0];
    const pubTee = await fetch(`${base}/api/catalog/tshirt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ name: 'PG Tee', priceTix: 10, pixels16: new Array(256).fill(1) }),
    });
    assert.equal(pubTee.status, 201);
    const teeId = ((await pubTee.json()) as any).item.id;

    let notifiedCount = 0;
    const origNotify = srv.hub.notifyUser.bind(srv.hub);
    srv.hub.notifyUser = (...args) => { notifiedCount++; return origNotify(...args); };
    failNextSave = true;
    const buyFail = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ kind: 'custom-tshirt', itemId: teeId }),
    });
    failNextSave = false;
    assert.equal(buyFail.status, 500);
    assert.equal(notifiedCount, 0, 'RB-057: notifyUser must not fire when withEconomyLock fails to persist');

    // RB-006: Aborting client mid-handler must not release mutationLock before handler completes
    let enteredSecond = false;
    const ac = new AbortController();
    const origFind = repo.findUserByUsername.bind(repo);
    let slowOnce = true;
    repo.findUserByUsername = (name: string) => {
      if (slowOnce && name === 'PgSub1A') {
        slowOnce = false;
        ac.abort();
      }
      return origFind(name);
    };
    const p1 = fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PgSub1A', password: 'password123' }),
      signal: ac.signal,
    }).catch(() => {});
    const p2 = fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PgSub1B', password: 'password123' }),
    }).then((res) => { enteredSecond = res.status === 200; });
    await Promise.all([p1, p2]);
    assert.equal(enteredSecond, true, 'RB-006: subsequent request completes cleanly after aborted request finishes');
  } finally {
    srv.hub.dispose();
    await new Promise<void>((r) => srv.httpServer.close(() => r()));
    if (prevSingle !== undefined) process.env.ROADBLOCKS_SINGLE_INSTANCE = prevSingle;
  }
});
