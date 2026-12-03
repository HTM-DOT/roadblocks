// Unit tests for server economy state machine: Limited/Limited-U, 24h countdown, resale, trades, promote.

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DbStateSnapshot, UserRecord } from './types';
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
  promoteItemToLimited,
} from './economy';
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
