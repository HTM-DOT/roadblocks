// Automated Platform, Economy, Quests, Outfits & Offline Store Unit Tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STARTER_TIX,
  STARTER_ROADBUX,
  TIX_PER_ROADBUX,
  MAX_DAILY_EXCHANGE_BUX,
  SESSION_DAILY_TIX_CAP,
  SESSION_DAILY_BUX_CAP,
  MAX_SAVED_OUTFITS,
  DAILY_QUEST_DEFS,
  createDailyQuestState,
  ensureDailyQuestState,
  advanceDailyQuests,
  computeActivePlayStreakBonus,
  computeCurrencyExchange,
  todayUtcStr,
  yesterdayUtcStr,
} from './quests';

test('Platform Economy: Trade Currency converts Tix -> Roadbux and rejects bux_to_tix or invalid amounts', () => {
  const r1 = computeCurrencyExchange(100, 10, 'tix_to_bux', 3);
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.nextTix, 100 - 3 * TIX_PER_ROADBUX);
    assert.equal(r1.nextBux, 13);
  }

  // Roadbux -> Tix is disabled
  assert.equal(computeCurrencyExchange(10, 5, 'bux_to_tix', 4).ok, false);

  // Reject insufficient funds, floats, zero, negative, huge values
  assert.equal(computeCurrencyExchange(15, 0, 'tix_to_bux', 2).ok, false);
  assert.equal(computeCurrencyExchange(0, 2, 'bux_to_tix', 3).ok, false);
  assert.equal(computeCurrencyExchange(500, 50, 'tix_to_bux', 0).ok, false);
  assert.equal(computeCurrencyExchange(500, 50, 'tix_to_bux', -2).ok, false);
  assert.equal(computeCurrencyExchange(500, 50, 'tix_to_bux', 1.5).ok, false);
  assert.equal(computeCurrencyExchange(500, 50, 'tix_to_bux', Number.NaN).ok, false);
  assert.equal(computeCurrencyExchange(500_000, 50_000, 'tix_to_bux', 10_001).ok, false);
});

test('Platform Retention: Active Play Streak scales Days 1-6, awards Day-7 milestone, and resets after missed day', () => {
  const day1 = Date.UTC(2026, 10, 10, 12, 0, 0);
  const day2 = Date.UTC(2026, 10, 11, 12, 0, 0);
  const day4 = Date.UTC(2026, 10, 13, 12, 0, 0);

  // Same day -> not awarded again
  const same = computeActivePlayStreakBonus('2026-11-10', 3, day1);
  assert.equal(same.awarded, false);
  assert.equal(same.nextStreak, 3);
  assert.equal(same.bonusTix, 0);
  assert.equal(same.bonusBux, 0);

  // Consecutive day (Day 4) -> streak increments & bonus scales (+2 Tix/day, +2 R$)
  const consec = computeActivePlayStreakBonus('2026-11-10', 3, day2);
  assert.equal(consec.awarded, true);
  assert.equal(consec.nextStreak, 4);
  assert.equal(consec.bonusTix, 11);
  assert.equal(consec.bonusBux, 2);
  assert.equal(consec.isMilestone, false);

  // Day 7 milestone -> 15 Tix + 10 R$
  const milestone = computeActivePlayStreakBonus('2026-11-10', 6, day2);
  assert.equal(milestone.awarded, true);
  assert.equal(milestone.nextStreak, 7);
  assert.equal(milestone.bonusTix, 15);
  assert.equal(milestone.bonusBux, 10);
  assert.equal(milestone.isMilestone, true);

  // Skipped day -> streak resets to 1 (5 Tix, 2 R$)
  const missed = computeActivePlayStreakBonus('2026-11-10', 5, day4);
  assert.equal(missed.awarded, true);
  assert.equal(missed.nextStreak, 1);
  assert.equal(missed.bonusTix, 5);
  assert.equal(missed.bonusBux, 2);
  assert.equal(missed.isMilestone, false);
});

test('Platform Quests: Daily quests advance, cap at targets, and reset cleanly on new UTC date', () => {
  let q = createDailyQuestState('2026-11-10');
  q = advanceDailyQuests(q, { rounds: 1, kos: 2, wins: 0 }, '2026-11-10');
  assert.equal(q.progress.play_rounds, 1);
  assert.equal(q.progress.score_kos, 2);
  assert.equal(q.progress.win_match, 0);

  q = advanceDailyQuests(q, { rounds: 5, kos: 5, wins: 3 }, '2026-11-10');
  assert.equal(q.progress.play_rounds, 2);
  assert.equal(q.progress.score_kos, 3);
  assert.equal(q.progress.win_match, 1);

  // Next UTC date resets progress and claimed map
  q.claimed.win_match = true;
  const nextDay = ensureDailyQuestState(q, '2026-11-11');
  assert.equal(nextDay.date, '2026-11-11');
  assert.equal(nextDay.progress.play_rounds, 0);
  assert.equal(nextDay.claimed.win_match, undefined);
  assert.equal(DAILY_QUEST_DEFS.length, 3);
});

test('Platform Offline Store: Trade Currency, Daily Quests claim idempotency, and Saved Outfits cap', async () => {
  // Minimal localStorage stub for Node test environment
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  const { store } = await import('./store');

  const p0 = store.get();
  assert.equal(p0.tix, STARTER_TIX);
  assert.equal(p0.roadbux, STARTER_ROADBUX);
  const startTix = p0.tix;
  const startBux = p0.roadbux;

  // Exchange 1 R$ worth of Tix -> +1 R$, -20 Tix (20:1 rate)
  const ex = store.exchangeCurrency('tix_to_bux', 1);
  assert.equal(ex.ok, true);
  assert.equal(store.get().tix, startTix - TIX_PER_ROADBUX);
  assert.equal(store.get().roadbux, startBux + 1);
  assert.equal(store.getRemainingDailyExchangeBux(), MAX_DAILY_EXCHANGE_BUX - 1);

  // Record session to complete win_match quest, then claim once (second claim must fail)
  store.recordSessionResult('disaster', 3, 1, 2, false);
  const c1 = store.claimDailyQuest('win_match');
  assert.equal(c1.ok, true);
  const c2 = store.claimDailyQuest('win_match');
  assert.equal(c2.ok, false);

  // Save up to MAX_SAVED_OUTFITS and verify cap + delete
  for (let i = 0; i < MAX_SAVED_OUTFITS; i++) {
    const r = store.saveOutfit(`Look ${i + 1}`);
    assert.equal(r.ok, true);
  }
  assert.equal(store.saveOutfit('Overflow Look').ok, false);
  const firstId = store.get().savedOutfits![0].id;
  store.deleteOutfit(firstId);
  assert.equal(store.get().savedOutfits!.length, MAX_SAVED_OUTFITS - 1);
});

test('Platform Regressions: Offline searchGlobal matches official places & Online guest quests do not leak offline store', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  const { platformApi } = await import('./api');
  const { store } = await import('./store');

  // Force offline mode and search for an official place ("Doomspire")
  (platformApi as any).appMode = 'offline';
  (platformApi as any).mode = 'offline';
  assert.equal(platformApi.isOfflineMode(), true);
  const res = await platformApi.searchGlobal('Doomspire');
  assert.ok(res.places.some(p => p.title.toLowerCase().includes('doomspire')), 'Offline searchGlobal should return official Doomspire place');

  // Advance offline store quest progress, then switch to online guest (currentUser = null)
  store.recordSessionResult('disaster', 2, 1, 1, false);
  assert.ok(store.getDailyQuests().progress.win_match >= 1);

  (platformApi as any).appMode = 'online';
  (platformApi as any).mode = 'online';
  (platformApi as any).currentUser = null;
  assert.equal(platformApi.isOnline(), true);
  const guestQuests = platformApi.getActiveDailyQuests();
  assert.equal(guestQuests.progress.win_match, 0, 'Online guest must not inherit offline store quest progress');
  assert.equal(guestQuests.progress.play_rounds, 0);
});

test('Offline publishPlace surfaces localStorage QuotaExceededError and rolls back in-memory list', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (k === 'roadblocks_offline_places_v1') {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      mem.set(k, String(v));
    },
    removeItem: (k: string) => { mem.delete(k); },
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  const { platformApi } = await import('./api');
  (platformApi as any).appMode = 'offline';
  (platformApi as any).mode = 'offline';
  const beforeCount = platformApi.offlinePlaces.length;

  await assert.rejects(
    () =>
      platformApi.publishPlace({
        title: 'Huge Offline Build',
        description: 'Too big for localStorage',
        genre: 'Social',
        maxPlayers: 8,
        tools: [],
        bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: 0, flags: 1 }],
        thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
        thumbDataUrl: '',
      }),
    /storage full|quota|online/i
  );
  assert.equal(platformApi.offlinePlaces.length, beforeCount, 'Failed offline save must roll back in-memory offlinePlaces');
});

test('PlatformClient Offline Sandbox: place gamepasses CRUD, purchase, ownsGamepass, validation and deletePlace cleanup', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  const { PlatformClient } = await import('./api');
  const { store } = await import('./store');

  const client = new PlatformClient();
  client.appMode = 'offline';
  client.mode = 'offline';
  assert.equal(client.isOfflineMode(), true);

  const place = await client.publishPlace({
    title: 'Offline Gamepass Park',
    description: 'Testing gamepasses offline',
    genre: 'Social',
    maxPlayers: 8,
    tools: [],
    bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: 0, flags: 1 }],
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
  });

  // Starts empty
  assert.deepEqual(await client.listPlaceGamepasses(place.id), []);

  // Create valid gamepass
  const vip = await client.createPlaceGamepass(place.id, {
    name: 'VIP Door',
    description: 'Unlocks golden lounge',
    priceBux: 5,
    iconColorIdx: 4,
  });
  assert.ok(vip.id.startsWith('gp-'));
  assert.equal(vip.placeId, place.id);
  assert.equal(vip.name, 'VIP Door');
  assert.equal(vip.priceBux, 5);
  assert.equal(vip.iconColorIdx, 4);
  assert.equal(vip.active, true);
  assert.equal(vip.sales, 0);

  // Validation: duplicate name (case-insensitive), short name, invalid price
  await assert.rejects(() => client.createPlaceGamepass(place.id, { name: 'vip door', priceBux: 5 }), /already exists/i);
  await assert.rejects(() => client.createPlaceGamepass(place.id, { name: 'X', priceBux: 5 }), /2/);
  await assert.rejects(() => client.createPlaceGamepass(place.id, { name: 'Bad Price', priceBux: 1 }), /2/);
  await assert.rejects(() => client.createPlaceGamepass(place.id, { name: 'Float Price', priceBux: 5.5 }), /whole/i);

  // Offline list does NOT auto-own by authorship so local purchase flow is testable
  const listedBefore = await client.listPlaceGamepasses(place.id);
  assert.equal(listedBefore.length, 1);
  assert.equal(listedBefore[0].owned, false);
  assert.equal(client.ownsGamepass(vip.id), false);
  assert.equal(client.ownsGamepass('vip door', place.id), false);

  // Update gamepass
  const updated = await client.updatePlaceGamepass(vip.id, {
    name: 'Super VIP',
    description: 'Updated perks',
    priceBux: 6,
    iconColorIdx: 7,
  });
  assert.equal(updated.name, 'Super VIP');
  assert.equal(updated.description, 'Updated perks');
  assert.equal(updated.priceBux, 6);
  assert.equal(updated.iconColorIdx, 7);

  // Expensive pass fails with insufficient Roadbux
  const expensive = await client.createPlaceGamepass(place.id, { name: 'Mega Yacht', priceBux: 999_999 });
  await assert.rejects(() => client.buyPlaceGamepass(expensive.id), /enough|roadbux/i);
  assert.equal(client.ownsGamepass(expensive.id), false);

  // Purchase affordable pass debits store.get().roadbux and grants ownership
  const buxBefore = store.get().roadbux;
  assert.ok(buxBefore >= 6, 'Test precondition: offline store should have at least 6 R$');
  const res = await client.buyPlaceGamepass(vip.id);
  assert.equal(store.get().roadbux, buxBefore - 6);
  assert.equal(res.gamepass.sales, 1);
  assert.deepEqual(res.payout, { gross: 6, net: 4, fee: 2 });
  assert.equal(client.ownsGamepass(vip.id), true);
  assert.equal(client.ownsGamepass(vip.id, place.id), true);
  assert.equal(client.ownsGamepass(vip.id, 'other-place'), false);
  assert.equal(client.ownsGamepass('super vip', place.id), true);
  assert.equal(client.ownsGamepass('super vip', 'other-place'), false);

  const listedAfter = await client.listPlaceGamepasses(place.id);
  const vipView = listedAfter.find((g) => g.id === vip.id);
  assert.equal(vipView?.owned, true);
  assert.equal(vipView?.sales, 1);

  // Duplicate purchase rejected
  await assert.rejects(() => client.buyPlaceGamepass(vip.id), /already own/i);

  // deletePlace removes gamepasses for that place and cleans ownedGamepasses from localStorage
  await client.deletePlace(place.id);
  assert.deepEqual(await client.listPlaceGamepasses(place.id), []);
  assert.equal(client.ownsGamepass(vip.id), false);
  assert.equal(client.ownsGamepass('super vip', place.id), false);
});

test('Offline publishPlace preserves existing customGui and customAnimations when omitted on republish', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  const { PlatformClient } = await import('./api');
  const client = new PlatformClient();
  client.appMode = 'offline';
  client.mode = 'offline';

  const initialGui = [{
    id: 'hud-1', name: 'StatusPill', kind: 'text' as const, anchor: 'tl' as const,
    x: 0, y: 0, w: 10, h: 10, ox: 12, oy: 12, ow: 120, oh: 28, visible: true, z: 1,
    style: 'classic-pill' as const, text: 'Ready',
  }];
  const initialAnims = [{
    id: 'anim-1', name: 'Wave', duration: 1, loop: false,
    keys: [{ t: 0, p: [0, 0, 0, 0, 45, 0, 0, 0, 0, 0, 0] }],
  }];

  const created = await client.publishPlace({
    title: 'Offline GUI Place',
    description: 'Initial publish',
    genre: 'Social',
    maxPlayers: 8,
    tools: [],
    bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: 0, flags: 1 }],
    customGui: initialGui,
    customAnimations: initialAnims,
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
  });
  assert.equal(created.customGui?.length, 1);
  assert.equal(created.customAnimations?.length, 1);

  const republished = await client.publishPlace({
    id: created.id,
    title: 'Offline GUI Place v2',
    description: 'Republished without gui/anims fields',
    genre: 'Social',
    maxPlayers: 8,
    tools: [],
    bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: 0, flags: 1 }],
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
  });
  assert.equal(republished.customGui?.length, 1, 'omitted customGui must preserve stored offline GUI');
  assert.equal(republished.customGui?.[0].name, 'StatusPill');
  assert.equal(republished.customAnimations?.length, 1, 'omitted customAnimations must preserve stored offline animations');
  assert.equal(republished.customAnimations?.[0].name, 'Wave');
});

test('PlatformClient Track 1 parity: offline resetPlaceWorld, votePlace, favoritePlace, buyCatalogItem equip & no double charge, and markMessageRead changed flag', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  const { PlatformClient } = await import('./api');
  const { store } = await import('./store');

  const client = new PlatformClient();
  client.appMode = 'offline';
  client.mode = 'offline';

  let emits = 0;
  const unsub = client.subscribe(() => { emits++; });

  // 1. Offline resetPlaceWorld clears local keys and returns { ok: true, version: 1 }
  mem.set('rb_ds_offline_my-place', JSON.stringify({ players: {}, globals: { k: 1 }, boards: {} }));
  const resetRes = await client.resetPlaceWorld('my-place');
  assert.deepEqual(resetRes, { ok: true, version: 1 });
  assert.equal(mem.has('rb_ds_offline_my-place'), false);

  // 2. Offline votePlace and favoritePlace delegate to store + emit()
  const emitsBeforeSocial = emits;
  await client.votePlace('crossroads', 'up');
  assert.equal(store.get().votes['crossroads'], 'up');
  assert.ok(emits > emitsBeforeSocial);

  const fav1 = await client.favoritePlace('crossroads');
  assert.equal(fav1, true);
  assert.equal(store.get().favorites.includes('crossroads'), true);
  const fav2 = await client.favoritePlace('crossroads');
  assert.equal(fav2, false);
  assert.equal(store.get().favorites.includes('crossroads'), false);

  // 3. Offline buyCatalogItem equips bundle + colors and prevents double charge
  store.get().tix = 300;
  store.get().ownedHats = [0, 1, 2];
  store.get().ownedFaces = [0, 1, 2, 3, 4, 5];
  store.get().ownedTShirts = [0, 1, 2, 3, 4, 5];
  await client.buyCatalogItem('bundle', 'bundle-knight');
  assert.equal(store.get().tix, 235); // 300 - 65
  assert.equal(store.get().avatar.hat, 5);
  assert.equal(store.get().avatar.face, 2);
  assert.equal(store.get().avatar.tshirt, 3);
  assert.equal(store.get().avatar.torso, 10); // def.colors applied

  // Second call must not charge again
  await client.buyCatalogItem('bundle', 'bundle-knight');
  assert.equal(store.get().tix, 235);

  // 4. Online markMessageRead only decrements unreadMessages when res.changed !== false
  client.appMode = 'online';
  client.mode = 'online';
  client.serverUrl = 'http://127.0.0.1:9999';
  client.currentUser = {
    id: 'u1',
    username: 'Tester',
    createdAt: 1,
    unreadMessages: 2,
    tix: 0,
    roadbux: 0,
    bio: '',
    statusBlurb: '',
    avatar: store.get().avatar,
    customTShirtId: null,
    customTShirtPixels: null,
    ownedHats: [],
    ownedFaces: [],
    ownedTShirts: [],
    ownedCustomTShirts: [],
    badges: {},
    favorites: [],
    votes: {},
    stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
  };
  const origFetch = globalThis.fetch;
  try {
    let nextChanged = false;
    (globalThis as any).fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, changed: nextChanged }),
    });
    await client.markMessageRead('pm-1');
    assert.equal(client.currentUser.unreadMessages, 2, 'unreadMessages must not decrement when changed === false');

    nextChanged = true;
    await client.markMessageRead('pm-1');
    assert.equal(client.currentUser.unreadMessages, 1, 'unreadMessages must decrement when changed === true');
  } finally {
    globalThis.fetch = origFetch;
    unsub();
  }
});

test('Offline Sandbox Parity: starter balance, zero passive daily bonus, idle sessions, obby bounds & mutual exclusivity, streaks, caps, corruption sanitization, and PlatformClient remaining exchange', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  const { OfflineSandboxStore, store } = await import('./store');
  const { PlatformClient } = await import('./api');

  // 1. Fresh offline profile starts at 20 Tix, 15 R$, loginStreak 0, lastActivePlayDate ''
  const s1 = new OfflineSandboxStore();
  assert.equal(s1.get().tix, 20);
  assert.equal(s1.get().roadbux, 15);
  assert.equal(s1.get().loginStreak, 0);
  assert.equal(s1.get().lastActivePlayDate, '');
  assert.equal(s1.getRemainingDailyExchangeBux(), MAX_DAILY_EXCHANGE_BUX);

  // 2. claimOfflineDailyBonus awards 0 passive Tix
  const passive = s1.claimOfflineDailyBonus();
  assert.equal(passive.awarded, false);
  assert.equal(passive.bonusTix, 0);
  assert.equal(passive.streak, 0);
  assert.equal(s1.get().tix, 20);

  // 3. Idle session (rounds: 2, kos: 0, wins: 0) yields 0 Tix, 0 R$, no streak bonus
  const idleRes = s1.recordSessionResult('crossroads', 0, 0, 2, false);
  assert.equal(idleRes.earnedTix, 0);
  assert.equal(idleRes.earnedBux, 0);
  assert.equal(idleRes.streakBonus, undefined);
  assert.equal(s1.get().tix, 20);
  assert.equal(s1.get().roadbux, 15);
  assert.equal(s1.get().dailyEconomy?.activeStreakClaimed, false);

  // 4. Obby bounds (<8s and >3600s rejected) & combat mutual exclusivity
  const fastObby = s1.recordSessionResult('obby', 5, 1, 1, false, 7.9);
  assert.equal(fastObby.earnedTix, 0);
  assert.equal(fastObby.earnedBux, 0);
  assert.equal(fastObby.streakBonus, undefined);
  assert.equal(s1.get().badges['obby_finisher'], undefined);

  const slowObby = s1.recordSessionResult('obby', 5, 1, 1, false, 3601);
  assert.equal(slowObby.earnedTix, 0);
  assert.equal(slowObby.earnedBux, 0);
  assert.equal(slowObby.streakBonus, undefined);

  // Non-obby ignores obbySec
  const nonObby = s1.recordSessionResult('crossroads', 0, 0, 1, false, 30);
  assert.equal(nonObby.earnedTix, 0);
  assert.equal(nonObby.earnedBux, 0);

  // Valid obby (30s) with combat kos/wins -> ignores combat kos/wins, awards Obby (15T/8R$) + Day-1 streak (5T/2R$)
  const validObby = s1.recordSessionResult('obby', 6, 2, 1, false, 30);
  assert.equal(validObby.earnedTix, 15);
  assert.equal(validObby.earnedBux, 8);
  assert.equal(validObby.streakBonus?.awarded, true);
  assert.equal(validObby.streakBonus?.nextStreak, 1);
  assert.equal(validObby.streakBonus?.bonusTix, 5);
  assert.equal(validObby.streakBonus?.bonusBux, 2);
  assert.equal(s1.get().stats.totalKos, 0);
  assert.equal(s1.get().stats.totalWins, 0);
  assert.equal(s1.get().dailyEconomy?.activeStreakClaimed, true);

  // Second active session same UTC day does NOT double-award streak
  const secondToday = s1.recordSessionResult('crossroads', 4, 1, 2, false);
  assert.equal(secondToday.earnedTix, 4 * 4 + 15);
  assert.equal(secondToday.earnedBux, Math.floor(4 / 2) * 2 + 8);
  assert.equal(secondToday.streakBonus, undefined);

  // 5. Persisted daily session caps (120 Tix, 50 R$) across multiple sessions
  for (let i = 0; i < 6; i++) {
    s1.recordSessionResult('crossroads', 12, 2, 2, false);
  }
  assert.equal(s1.get().dailyEconomy?.sessionTix, SESSION_DAILY_TIX_CAP);
  assert.equal(s1.get().dailyEconomy?.sessionBux, SESSION_DAILY_BUX_CAP);
  const capped = s1.recordSessionResult('crossroads', 12, 2, 2, false);
  assert.equal(capped.earnedTix, 0);
  assert.equal(capped.earnedBux, 0);

  // 6. Day-7 active streak milestone (15 Tix, 10 R$)
  mem.clear();
  const yesterday = yesterdayUtcStr();
  mem.set(
    'roadblocks_offline_profile_v1',
    JSON.stringify({
      tix: 20,
      roadbux: 15,
      lastLoginDate: yesterday,
      lastActivePlayDate: yesterday,
      loginStreak: 6,
      dailyEconomy: { day: yesterday, sessionTix: 50, sessionBux: 20, exchangedBux: 10, creatorVisitBux: 0, scriptTix: 0, activeStreakClaimed: true },
    })
  );
  const sDay7 = new OfflineSandboxStore();
  const day7Res = sDay7.recordSessionResult('crossroads', 2, 0, 1, false);
  assert.equal(day7Res.streakBonus?.awarded, true);
  assert.equal(day7Res.streakBonus?.nextStreak, 7);
  assert.equal(day7Res.streakBonus?.bonusTix, 15);
  assert.equal(day7Res.streakBonus?.bonusBux, 10);
  assert.equal(day7Res.streakBonus?.isMilestone, true);

  // 7. Persisted daily exchange cap (25 R$/day)
  sDay7.get().tix = 2000;
  const ex1 = sDay7.exchangeCurrency('tix_to_bux', 20);
  assert.equal(ex1.ok, true);
  assert.equal(sDay7.getRemainingDailyExchangeBux(), 5);
  const exOver = sDay7.exchangeCurrency('tix_to_bux', 6);
  assert.equal(exOver.ok, false);
  const exRest = sDay7.exchangeCurrency('tix_to_bux', 5);
  assert.equal(exRest.ok, true);
  assert.equal(sDay7.getRemainingDailyExchangeBux(), 0);
  assert.equal(sDay7.exchangeCurrency('tix_to_bux', 1).ok, false);

  // 8. localStorage corruption sanitization & legacy pre-deploy no-double-dip migration
  const today = todayUtcStr();
  mem.set(
    'roadblocks_offline_profile_v1',
    JSON.stringify({
      tix: 100,
      roadbux: 10,
      lastLoginDate: today,
      loginStreak: 3,
      dailyEconomy: {
        day: today,
        sessionTix: 'not-a-number',
        sessionBux: -99,
        exchangedBux: null,
        creatorVisitBux: Number.NaN,
        scriptTix: -5,
        activeStreakClaimed: false,
      },
    })
  );
  const sCorrupt = new OfflineSandboxStore();
  assert.equal(sCorrupt.get().dailyEconomy?.sessionTix, 0);
  assert.equal(sCorrupt.get().dailyEconomy?.sessionBux, 0);
  assert.equal(sCorrupt.get().dailyEconomy?.exchangedBux, 0);
  assert.equal(sCorrupt.get().dailyEconomy?.scriptTix, 0);

  // Legacy pre-deploy profile (no dailyEconomy, no lastActivePlayDate, lastLoginDate === today)
  mem.set(
    'roadblocks_offline_profile_v1',
    JSON.stringify({
      tix: 65,
      roadbux: 15,
      lastLoginDate: today,
      loginStreak: 4,
    })
  );
  const sLegacy = new OfflineSandboxStore();
  assert.equal(sLegacy.get().dailyEconomy?.activeStreakClaimed, true);
  const legacySession = sLegacy.recordSessionResult('crossroads', 2, 0, 1, false);
  assert.equal(legacySession.streakBonus, undefined);
  assert.equal(sLegacy.get().loginStreak, 4);

  // 9. PlatformClient.getRemainingDailyExchangeBux() in Offline & Online modes
  const client = new PlatformClient();
  client.appMode = 'offline';
  client.mode = 'offline';
  assert.equal(client.getRemainingDailyExchangeBux(), store.getRemainingDailyExchangeBux());

  client.appMode = 'online';
  client.mode = 'online';
  client.currentUser = null;
  assert.equal(client.getRemainingDailyExchangeBux(), 0);
  client.currentUser = {
    id: 'u1',
    username: 'Tester',
    createdAt: 1,
    tix: 500,
    roadbux: 20,
    bio: '',
    statusBlurb: '',
    avatar: store.get().avatar,
    customTShirtId: null,
    customTShirtPixels: null,
    ownedHats: [],
    ownedFaces: [],
    ownedTShirts: [],
    ownedCustomTShirts: [],
    badges: {},
    favorites: [],
    votes: {},
    dailyEconomy: {
      day: today,
      sessionTix: 0,
      sessionBux: 0,
      exchangedBux: 9,
      creatorVisitBux: 0,
      scriptTix: 0,
      activeStreakClaimed: false,
    },
    stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
  };
  assert.equal(client.getRemainingDailyExchangeBux(), MAX_DAILY_EXCHANGE_BUX - 9);

  // Brand-new Online and Offline accounts with loginStreak === 0 report 0 (not 1)
  client.currentUser.loginStreak = 0;
  assert.equal(client.getActiveLoginStreak(), 0);
  client.appMode = 'offline';
  store.get().loginStreak = 0;
  assert.equal(client.getActiveLoginStreak(), 0);
});

test('Offline publishPlace preserves visits, likes, dislikes, favorites, createdAt, and persistentWorld on republish', async () => {
  const { PlatformClient } = await import('./api');
  const mem = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
  (globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage as unknown as Storage;

  const client = new PlatformClient();
  client.appMode = 'offline';
  client.mode = 'offline';

  const created = await client.publishPlace({
    title: 'Original Place',
    description: 'v1',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [],
    bricks: [{ x: 0, y: 0, z: 0, sx: 8, sy: 1, sz: 8, colorIdx: 1, mat: 0, flags: 1 }],
    persistentWorld: true,
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
  });

  // Simulate accumulated engagement stats
  const stored = client.offlinePlaces.find((p) => p.id === created.id)!;
  stored.visits = 42;
  stored.likes = 17;
  stored.dislikes = 3;
  stored.favorites = 9;
  const origCreatedAt = stored.createdAt;

  // Republish without specifying persistentWorld
  const updated = await client.publishPlace({
    id: created.id,
    title: 'Updated Place v2',
    description: 'v2',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [],
    bricks: [{ x: 0, y: 0, z: 0, sx: 10, sy: 1, sz: 10, colorIdx: 2, mat: 0, flags: 1 }],
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
  });

  assert.equal(updated.visits, 42);
  assert.equal(updated.likes, 17);
  assert.equal(updated.dislikes, 3);
  assert.equal(updated.favorites, 9);
  assert.equal(updated.createdAt, origCreatedAt);
  assert.equal(updated.persistentWorld, true);

  // Explicit persistentWorld: false still overrides
  const toggled = await client.publishPlace({
    id: created.id,
    title: 'Updated Place v3',
    description: 'v3',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [],
    bricks: [{ x: 0, y: 0, z: 0, sx: 10, sy: 1, sz: 10, colorIdx: 2, mat: 0, flags: 1 }],
    persistentWorld: false,
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
  });
  assert.equal(toggled.persistentWorld, false);
  assert.equal(toggled.visits, 42);
});

test('Online PlatformClient.ownsGamepass supports case-insensitive name lookup, cross-place isolation, and creator auto-ownership', async () => {
  const { PlatformClient } = await import('./api');
  const { store } = await import('./store');
  const prevFetch = globalThis.fetch;
  const client = new PlatformClient();
  client.appMode = 'online';
  client.mode = 'online';
  client.serverUrl = 'http://localhost:9999';
  client.communityPlaces = [
    {
      id: 'place-a',
      creatorId: 'creator-1',
      creatorName: 'BuilderOne',
      title: 'Place A',
      description: '',
      genre: 'Obby',
      maxPlayers: 8,
      tools: [],
      brickCount: 1,
      scriptCount: 0,
      thumbDataUrl: '',
      visits: 0,
      likes: 0,
      dislikes: 0,
      favorites: 0,
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  client.currentUser = {
    id: 'buyer-1',
    username: 'BuyerOne',
    createdAt: 1,
    tix: 100,
    roadbux: 100,
    bio: '',
    statusBlurb: '',
    avatar: store.get().avatar,
    customTShirtId: null,
    customTShirtPixels: null,
    ownedHats: [],
    ownedFaces: [],
    ownedTShirts: [],
    ownedCustomTShirts: [],
    ownedGamepasses: ['gp-vip-1'],
    badges: {},
    favorites: [],
    votes: {},
    stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
  };

  try {
    (globalThis as any).fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        gamepasses: [
          {
            id: 'gp-vip-1',
            placeId: 'place-a',
            creatorId: 'creator-1',
            creatorName: 'BuilderOne',
            name: 'VIP Gravity Coil',
            description: '',
            priceBux: 25,
            iconColorIdx: 1,
            active: true,
            sales: 1,
            createdAt: 1,
            updatedAt: 1,
            owned: true,
          },
          {
            id: 'gp-speed-2',
            placeId: 'place-a',
            creatorId: 'creator-1',
            creatorName: 'BuilderOne',
            name: 'Speed Coil',
            description: '',
            priceBux: 15,
            iconColorIdx: 2,
            active: true,
            sales: 0,
            createdAt: 2,
            updatedAt: 2,
            owned: false,
          },
        ],
      }),
    });

    await client.listPlaceGamepasses('place-a');

    // Buyer owns gp-vip-1 by ID and case-insensitive name, but not Speed Coil
    assert.equal(client.ownsGamepass('gp-vip-1'), true);
    assert.equal(client.ownsGamepass('gp-vip-1', 'place-a'), true);
    assert.equal(client.ownsGamepass('vip gravity coil', 'place-a'), true);
    assert.equal(client.ownsGamepass('VIP GRAVITY COIL', 'place-a'), true);
    assert.equal(client.ownsGamepass('Speed Coil', 'place-a'), false);
    assert.equal(client.ownsGamepass('Nonexistent', 'place-a'), false);

    // Creator auto-ownership for all passes on their own place
    client.currentUser.id = 'creator-1';
    client.currentUser.ownedGamepasses = [];
    assert.equal(client.ownsGamepass('Speed Coil', 'place-a'), true);
    assert.equal(client.ownsGamepass('gp-vip-1', 'place-a'), true);
    assert.equal(client.ownsGamepass('Nonexistent', 'place-a'), false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Track C #7: InPageGameClient.start() guards this.disposed after every await and cleans up orphan WS room', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const gameClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/gameClient.ts'), 'utf8');
  const startIdx = gameClientSrc.indexOf('public async start(): Promise<void>');
  const endIdx = gameClientSrc.indexOf('private syncHostBeacon(): void');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'Could not locate InPageGameClient.start()');
  const startBody = gameClientSrc.slice(startIdx, endIdx);

  // Guard immediately after initRenderer()
  assert.match(
    startBody,
    /await this\.engine\.initRenderer\(\);\s*if \(this\.disposed\) return;/,
    'start() must check this.disposed right after initRenderer()'
  );
  // Guard immediately after waitForWebSocket()
  assert.match(
    startBody,
    /await platformApi\.waitForWebSocket\(5000\);\s*if \(this\.disposed\) return;/,
    'start() must check this.disposed right after waitForWebSocket()'
  );
  // Guard + WS cleanup immediately after createOrJoinWsRoom() and before attachWebSocketRoom / setRoomHandlers
  assert.match(
    startBody,
    /createOrJoinWsRoom\([\s\S]*?\);\s*if \(this\.disposed\)\s*\{[\s\S]*?platformApi\.clearActiveRoomSession\(\);[\s\S]*?platformApi\.setRoomHandlers\(null,\s*null\);[\s\S]*?leave_room[\s\S]*?return;\s*\}[\s\S]*?attachWebSocketRoom/,
    'start() must guard this.disposed and clean up WS room after createOrJoinWsRoom() before attachWebSocketRoom'
  );
  // Guard immediately after joinLanDirectoryServer()
  assert.match(
    startBody,
    /joinLanDirectoryServer\([\s\S]*?\);\s*if \(this\.disposed\) return;/,
    'start() must check this.disposed right after joinLanDirectoryServer()'
  );
  // Final guard before engine.startGame() and setInterval
  assert.match(
    startBody,
    /if \(this\.disposed\) return;\s*this\.engine\.startGame\(\);\s*this\.perfTickTimer = window\.setInterval\(/,
    'start() must guard this.disposed before startGame() and setInterval()'
  );
});

test('Track C #13: Offline mode suppresses seasonal theme (html[data-theme]) and #portal-theme-deco in portalApp.ts and index.css', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/portalApp.ts'), 'utf8');
  const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');

  const decoStart = portalSrc.indexOf('private renderThemeDeco(): void');
  const decoEnd = portalSrc.indexOf('private renderColdBanner(): void', decoStart);
  assert.ok(decoStart > 0 && decoEnd > decoStart, 'Could not locate renderThemeDeco()');
  const decoBody = portalSrc.slice(decoStart, decoEnd);

  assert.match(
    decoBody,
    /if \(!platformApi\.isOnlineMode\(\)\)/,
    'renderThemeDeco() must check !platformApi.isOnlineMode() to suppress seasonal theme offline'
  );
  assert.match(
    decoBody,
    /document\.documentElement\.dataset\.theme\s*=\s*''/,
    'renderThemeDeco() must clear document.documentElement.dataset.theme when offline'
  );
  assert.match(
    decoBody,
    /#portal-theme-deco'\)\?\.remove\(\)/,
    'renderThemeDeco() must remove #portal-theme-deco when offline'
  );

  // Every seasonal override in index.css using html[data-theme]:not([data-theme=""]) must exclude offline mode
  const seasonalLines = cssSrc.split(/\r?\n/).filter((l) => l.includes('html[data-theme]:not([data-theme=""])'));
  assert.ok(seasonalLines.length >= 6, 'Expected seasonal theme rules in index.css');
  for (const line of seasonalLines) {
    assert.ok(
      line.includes(':not(:has(body[data-app-mode="offline"]))') || line.includes('body:not([data-app-mode="offline"])'),
      `Seasonal CSS rule must exclude offline mode: ${line}`
    );
  }
  assert.match(
    cssSrc,
    /body\[data-app-mode="offline"\]\s+#portal-theme-deco\s*\{\s*display:\s*none;\s*\}/,
    'index.css must hide #portal-theme-deco in offline mode'
  );
});

test('Track C #14: loadGb tab race guard and openTradeComposerModal stale guard prevent UI overwrite and onEsc leak', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/portalApp.ts'), 'utf8');

  // 1. Verify loadGb checks staleness after fetchPlaceGuestbook before overwriting body.innerHTML
  const gbStart = portalSrc.indexOf('const loadGb = async () =>');
  const gbEnd = portalSrc.indexOf('body.innerHTML =', gbStart);
  assert.ok(gbStart > 0 && gbEnd > gbStart, 'Could not locate loadGb');
  const gbHead = portalSrc.slice(gbStart, gbEnd);
  assert.match(
    gbHead,
    /fetchPlaceGuestbook\(pid\)[\s\S]*?if\s*\([^)]*isStale\(\)|detailTab\s*!==\s*'leaderboard'|!body\.isConnected/,
    'loadGb must abort if stale/tab switched after awaiting fetchPlaceGuestbook(pid)'
  );

  // 2. Verify onOpenTrade uses modalSeq and passes isStale to openTradeComposerModal
  const openTradeIdx = portalSrc.indexOf('onOpenTrade:');
  const openTradeBlock = portalSrc.slice(openTradeIdx, openTradeIdx + 650);
  assert.match(openTradeBlock, /modalSeq/, 'onOpenTrade must track modalSeq');
  assert.match(openTradeBlock, /cleanup\(\)/, 'onOpenTrade must invoke cleanup() if stale after resolving');

  // 3. Behavioral test of openTradeComposerModal: when isStale flips true during fetchUserLimiteds,
  // it must not mutate host.innerHTML and must not register a keydown (onEsc) listener.
  const { platformApi } = await import('./api');
  const { openTradeComposerModal } = await import('../ui/tradeViews');

  const prevAppMode = platformApi.appMode;
  const prevMode = platformApi.mode;
  const prevUser = platformApi.currentUser;
  const prevFetch = platformApi.fetchUserLimiteds.bind(platformApi);
  const prevWindow = (globalThis as any).window;

  let addedKeydown = 0;
  (globalThis as any).window = {
    addEventListener: (ev: string) => { if (ev === 'keydown') addedKeydown++; },
    removeEventListener: () => {},
  };

  let stale = false;
  let resolveFetch!: (v: { instances: [] }) => void;
  platformApi.appMode = 'online';
  platformApi.mode = 'online';
  platformApi.currentUser = {
    id: 'u1',
    username: 'Tester',
    createdAt: 1,
    tix: 0,
    roadbux: 100,
    bio: '',
    statusBlurb: '',
    avatar: {} as any,
    customTShirtId: null,
    customTShirtPixels: null,
    ownedHats: [],
    ownedFaces: [],
    ownedTShirts: [],
    ownedCustomTShirts: [],
    ownedGamepasses: [],
    limitedInstances: [],
    badges: {},
    favorites: [],
    votes: {},
    stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
  };
  platformApi.fetchUserLimiteds = () => new Promise((res) => { resolveFetch = res; }) as any;

  const host = { innerHTML: 'EXISTING_MODAL' } as unknown as HTMLElement;
  const toasts: string[] = [];
  try {
    const p = openTradeComposerModal(
      host,
      'TargetUser',
      { onCreated: () => {}, onToast: (m) => toasts.push(m) },
      () => stale
    );
    // Simulate user closing/switching modal before fetch resolves
    stale = true;
    resolveFetch({ instances: [] });
    const cleanup = await p;
    assert.equal(cleanup, undefined, 'Stale openTradeComposerModal must return undefined');
    assert.equal(host.innerHTML, 'EXISTING_MODAL', 'Stale openTradeComposerModal must not overwrite active modal host');
    assert.equal(addedKeydown, 0, 'Stale openTradeComposerModal must not leak window keydown listener');
    assert.equal(toasts.length, 0);
  } finally {
    platformApi.appMode = prevAppMode;
    platformApi.mode = prevMode;
    platformApi.currentUser = prevUser;
    platformApi.fetchUserLimiteds = prevFetch;
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});

test('Track C #19 (gameClient): ESC menu overlay uses rbx-modal-header for Offline theme and has aria-label', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const gameClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/gameClient.ts'), 'utf8');
  const menuIdx = gameClientSrc.indexOf('id="gc-menu-overlay"');
  assert.ok(menuIdx > 0, 'Could not locate #gc-menu-overlay');
  const menuBlock = gameClientSrc.slice(menuIdx, menuIdx + 420);
  assert.match(menuBlock, /aria-label="Game menu"/, '#gc-menu-overlay must have aria-label="Game menu"');
  assert.match(menuBlock, /class="rbx-modal-header\b/, '#gc-menu-overlay header must use rbx-modal-header');
  assert.doesNotMatch(menuBlock, /class="rbx-topbar\b/, '#gc-menu-overlay header must not hardcode rbx-topbar');
});

test('Bloco 3 #4: OfflineSandboxStore preserves custom username across reloads, strips control chars, and preserves settings.muted', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;

  try {
    const { OfflineSandboxStore, sanitizeOfflineUsername } = await import('./store');
    assert.equal(sanitizeOfflineUsername('  BrickMaster\x00\x1f  '), 'BrickMaster');
    assert.equal(sanitizeOfflineUsername('   \x07\n\t  '), null);
    assert.equal(sanitizeOfflineUsername('A'.repeat(30)), 'A'.repeat(18));

    const s1 = new OfflineSandboxStore();
    s1.setUsername('  ClassicBuilder\x01  ');
    s1.updateSettings({ muted: true });
    assert.equal(s1.get().username, 'ClassicBuilder');
    assert.equal(s1.get().settings.muted, true);

    // Reload from localStorage -> custom username and muted setting must survive
    const s2 = new OfflineSandboxStore();
    assert.equal(s2.get().username, 'ClassicBuilder', 'Custom offline username must persist across reloads');
    assert.equal(s2.get().settings.muted, true, 'settings.muted must persist across reloads');

    // Corrupted/control-only username falls back to Player XXXXX
    const raw = JSON.parse(mem.get('roadblocks_offline_profile_v1')!) as Record<string, unknown>;
    raw.username = '\x00\x1b   ';
    mem.set('roadblocks_offline_profile_v1', JSON.stringify(raw));
    const s3 = new OfflineSandboxStore();
    assert.match(s3.get().username, /^Player \d{5}$/);
  } finally {
    if (prevStorage !== undefined) {
      (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
    }
  }
});

test('Bloco 3 #1/#2/#3: PlatformClient waits for auth_ok, restores prevHandler on timeout, clears activeRoomSession on room_error, stops reconnect on 4003, backs off & reprobes health, and handles apiFetch timeout & 401 session cleanup', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  const prevWs = (globalThis as unknown as { WebSocket?: unknown }).WebSocket;
  const prevFetch = globalThis.fetch;

  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;

  (globalThis as unknown as { window: unknown }).window = {
    location: { search: '', hostname: 'localhost', protocol: 'http:', origin: 'http://localhost:3000' },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };

  class MockWS {
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    public readyState = 0;
    public binaryType = 'arraybuffer';
    public sent: string[] = [];
    public onopen: (() => void) | null = null;
    public onmessage: ((ev: { data: unknown }) => void) | null = null;
    public onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
    constructor(public url: string) {
      mockInstances.push(this);
    }
    send(data: string) { this.sent.push(data); }
    close() { this.readyState = MockWS.CLOSED; }
    triggerOpen() { this.readyState = MockWS.OPEN; this.onopen?.(); }
    triggerJson(obj: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(obj) }); }
    triggerClose(code = 1006, reason = '') { this.readyState = MockWS.CLOSED; this.onclose?.({ code, reason }); }
  }
  const mockInstances: MockWS[] = [];
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWS;

  try {
    const { PlatformClient } = await import('./api');
    const client = new PlatformClient();
    client.appMode = 'online';
    client.mode = 'online';
    client.serverUrl = 'http://localhost:3000';
    client.token = 'tok-valid';
    mem.set('roadblocks_online_token_v1', 'tok-valid');

    // 1. waitForWebSocket waits for auth_ok (not just ws.onopen)
    let wsResolved = false;
    const waitPromise = client.waitForWebSocket(1500).then((ws) => { wsResolved = true; return ws; });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockInstances.length, 1);
    const ws1 = mockInstances[0];
    ws1.triggerOpen();
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(wsResolved, false, 'waitForWebSocket must NOT resolve before auth_ok');
    ws1.triggerJson({ type: 'auth_ok', userId: 'u-1' });
    await waitPromise;
    assert.equal(wsResolved, true, 'waitForWebSocket must resolve once auth_ok arrives');

    // 2. createOrJoinWsRoom timeout restores prevHandler (does not wipe it to null)
    const receivedEvents: Record<string, unknown>[] = [];
    const prevHandler = (ev: Record<string, unknown>) => { receivedEvents.push(ev); };
    client.setRoomHandlers(null, prevHandler);
    await assert.rejects(
      () => client.createOrJoinWsRoom('create_room', { placeId: 'crossroads' }, 60),
      /Timed out joining Online Server/
    );
    // Verify prevHandler is still active after timeout
    ws1.triggerJson({ type: 'room_joined', serverId: 'srv-1', sessionToken: 'st-1', placeId: 'crossroads', isHost: false, slot: 0, serverName: 'S1' });
    assert.equal(receivedEvents.length, 1);
    assert.equal(receivedEvents[0].type, 'room_joined');

    // 3. room_error clears activeRoomSession and forwards to roomEventHandler
    const clientAny = client as unknown as {
      activeRoomSession: { serverId: string; sessionToken: string } | null;
      computeNextWsReconnectDelayMs: () => number;
      wsReconnectAttempts: number;
      attemptWsReconnect: () => Promise<void>;
      apiFetch: <T>(path: string, opts?: RequestInit & { timeoutMs?: number }) => Promise<T>;
      closeWebSocket: (reset?: boolean) => void;
    };
    assert.deepEqual(clientAny.activeRoomSession, { serverId: 'srv-1', sessionToken: 'st-1' });
    ws1.triggerJson({ type: 'room_error', error: 'Room ended while disconnected.' });
    assert.equal(clientAny.activeRoomSession, null, 'room_error must clear activeRoomSession');
    assert.equal(receivedEvents[receivedEvents.length - 1].type, 'room_error');

    // 4. CloseEvent 4003 (kick/ban) does NOT reconnect, clears activeRoomSession, and notifies handler
    clientAny.activeRoomSession = { serverId: 'srv-2', sessionToken: 'st-2' };
    const countBeforeKick = mockInstances.length;
    ws1.triggerClose(4003, 'Kicked by moderator');
    assert.equal(clientAny.activeRoomSession, null, '4003 close must clear activeRoomSession');
    const lastEv = receivedEvents[receivedEvents.length - 1];
    assert.equal(lastEv.type, 'room_error');
    assert.equal(lastEv.error, 'Kicked by moderator');
    // Wait briefly and verify no reconnect timer opened another WS
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(mockInstances.length, countBeforeKick, '4003 close must NOT reconnect');
    await assert.rejects(() => client.waitForWebSocket(200), /Disconnected by server/);

    // 5. Exponential backoff escalates and caps at 20_000ms, and reprobes /api/health after 3 failures
    clientAny.wsReconnectAttempts = 0;
    const d0 = clientAny.computeNextWsReconnectDelayMs();
    const d1 = clientAny.computeNextWsReconnectDelayMs();
    const d2 = clientAny.computeNextWsReconnectDelayMs();
    const d3 = clientAny.computeNextWsReconnectDelayMs();
    const d4 = clientAny.computeNextWsReconnectDelayMs();
    const d5 = clientAny.computeNextWsReconnectDelayMs();
    assert.ok(d0 >= 1200 && d0 <= 1500, `attempt 0 delay out of range: ${d0}`);
    assert.ok(d1 > d0, `attempt 1 (${d1}) should exceed attempt 0 (${d0})`);
    assert.ok(d2 > d1, `attempt 2 (${d2}) should exceed attempt 1 (${d1})`);
    assert.ok(d3 > d2, `attempt 3 (${d3}) should exceed attempt 2 (${d2})`);
    assert.ok(d4 <= 20_000 && d5 <= 20_000, `backoff must cap at 20_000ms (got ${d4}, ${d5})`);

    // Health reprobe when unhealthy transitions client to offline
    (client as unknown as { wsBlockedByKick: boolean }).wsBlockedByKick = false;
    client.appMode = 'online';
    client.mode = 'online';
    let healthProbed = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input).includes('/api/health')) {
        healthProbed++;
        return new Response(JSON.stringify({ ok: false }), { status: 503 });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    clientAny.wsReconnectAttempts = 3;
    await clientAny.attemptWsReconnect();
    assert.equal(healthProbed, 1, 'attemptWsReconnect must probe /api/health after 3 consecutive failures');
    assert.equal(client.mode, 'offline', 'Unhealthy /api/health reprobe must transition mode to offline');

    // 6. apiFetch timeout aborts hanging request
    client.mode = 'online';
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      })) as typeof fetch;
    await assert.rejects(
      () => clientAny.apiFetch('/api/slow', { timeoutMs: 50 }),
      /Request timed out/
    );

    // 7. apiFetch 401 with active session (and open WS) clears token/currentUser/localStorage, preserves sessionExpiredMessage, resets wsAuthReady, and triggers onSessionExpired
    const wsOpen = new MockWS('ws://localhost:3000/ws');
    wsOpen.readyState = MockWS.OPEN;
    (client as unknown as { ws: MockWS | null; wsAuthReady: boolean }).ws = wsOpen;
    (client as unknown as { ws: MockWS | null; wsAuthReady: boolean }).wsAuthReady = true;
    client.token = 'tok-expired';
    mem.set('roadblocks_online_token_v1', 'tok-expired');
    client.currentUser = {
      id: 'u-exp',
      username: 'ExpiredUser',
      createdAt: 1,
      tix: 10,
      roadbux: 0,
      bio: '',
      statusBlurb: '',
      avatar: { head: 24, torso: 23, leftArm: 24, rightArm: 24, leftLeg: 119, rightLeg: 119, face: 0, hat: 0, tshirt: 0 },
      customTShirtId: null,
      customTShirtPixels: null,
      ownedHats: [],
      ownedFaces: [],
      ownedTShirts: [],
      ownedCustomTShirts: [],
      badges: {},
      favorites: [],
      votes: {},
      stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    };
    const expiredReasons: string[] = [];
    const unsubExpired = client.onSessionExpired((r) => expiredReasons.push(r));
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'Invalid or expired session.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    // Calling recordSessionResult hits /api/me/session-result -> 401 -> clears session cleanly
    await client.recordSessionResult('crossroads', 1, 0, 1, false);
    unsubExpired();
    assert.equal(client.token, null, '401 must clear client.token');
    assert.equal(client.currentUser, null, '401 must clear client.currentUser');
    assert.equal(mem.get('roadblocks_online_token_v1'), undefined, '401 must remove token from localStorage');
    assert.equal(expiredReasons.length, 1, '401 must notify onSessionExpired subscribers');
    assert.equal(expiredReasons[0], 'Invalid or expired session.');
    assert.equal(client.sessionExpiredMessage, 'Invalid or expired session.', '401 with open WS must preserve sessionExpiredMessage');
    assert.equal((client as unknown as { wsAuthReady: boolean }).wsAuthReady, false, '401 with open WS must reset wsAuthReady until guest auth_ok');
    assert.ok(wsOpen.sent.some((s) => s.includes('"type":"auth"') && s.includes('"token":null')), '401 with open WS must send guest auth');

    clientAny.closeWebSocket(true);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWs !== undefined) (globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWs;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  }
});

test('Offline fetchLeaderboards().topPlaces resolves official and offline places from store.recordVisit', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  try {
    const { PlatformClient } = await import('./api');
    const { store } = await import('./store');

    const client = new PlatformClient();
    client.appMode = 'offline';
    client.mode = 'offline';

    // Reset visitsByPlace cleanly for this test
    store.get().stats.visitsByPlace = {};

    const localPlace = await client.publishPlace({
      title: 'My Offline Tower',
      description: 'Local build',
      genre: 'Obby',
      maxPlayers: 8,
      tools: [],
      bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: 0, flags: 1 }],
      thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
      thumbDataUrl: '',
    });

    store.recordVisit('crossroads');
    store.recordVisit('crossroads');
    store.recordVisit('crossroads');
    store.recordVisit(localPlace.id);
    store.recordVisit(localPlace.id);
    store.recordVisit('doomspire');
    store.recordVisit('deleted-unknown-place');
    store.get().stats.visitsByPlace['sfoth'] = 0;

    const lb = await client.fetchLeaderboards();
    assert.equal(lb.topPlaces.length, 3);
    assert.deepEqual(lb.topPlaces[0], {
      id: 'crossroads',
      title: 'Crossroads',
      creatorName: 'Roadblocks',
      visits: 3,
      isOfficial: true,
    });
    assert.deepEqual(lb.topPlaces[1], {
      id: localPlace.id,
      title: 'My Offline Tower',
      creatorName: store.get().username,
      visits: 2,
      isOfficial: false,
    });
    assert.equal(lb.topPlaces[2].id, 'doomspire');
    assert.equal(lb.topPlaces[2].visits, 1);
    assert.equal(lb.topPlaces[2].isOfficial, true);
  } finally {
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  }
});

test('Offline deleteCustomTShirt removes from offlineTShirts, persists, and clears active customTShirtId', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  try {
    const { PlatformClient } = await import('./api');
    const { store } = await import('./store');

    const client = new PlatformClient();
    client.appMode = 'offline';
    client.mode = 'offline';

    const pixels = new Array(256).fill(3);
    const created = await client.publishCustomTShirt('Retro Star', 'Local pixel tee', 10, pixels);
    assert.ok(client.offlineTShirts.some((t) => t.id === created.id));
    assert.equal(store.get().customTShirtId, created.id);
    assert.ok(store.get().ownedCustomTShirts.includes(created.id));

    let emitted = 0;
    const unsub = client.subscribe(() => { emitted++; });
    await client.deleteCustomTShirt(created.id);
    unsub();

    assert.equal(client.offlineTShirts.some((t) => t.id === created.id), false);
    assert.equal(store.get().ownedCustomTShirts.includes(created.id), false);
    assert.equal(store.get().customTShirtId, null);
    assert.equal(store.get().customTShirtPixels, null);
    const saved = JSON.parse(mem.get('roadblocks_offline_tshirts_v1') || '[]') as Array<{ id: string }>;
    assert.equal(saved.some((t) => t.id === created.id), false);
    assert.ok(emitted >= 1);
  } finally {
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  }
});

test('PlatformClient pendingInboundTradesCount tracks refreshSocial, fetchTrades, respondToTrade, logout, and offline switch', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  try {
    const { PlatformClient } = await import('./api');
    const { store } = await import('./store');

    const client = new PlatformClient();
    client.appMode = 'online';
    client.mode = 'online';
    client.serverUrl = 'http://127.0.0.1:9999';
    const user = {
      id: 'u-me',
      username: 'TraderMe',
      createdAt: 1,
      tix: 50,
      roadbux: 50,
      bio: '',
      statusBlurb: '',
      avatar: store.get().avatar,
      customTShirtId: null,
      customTShirtPixels: null,
      ownedHats: [],
      ownedFaces: [],
      ownedTShirts: [],
      ownedCustomTShirts: [],
      badges: {},
      favorites: [],
      votes: {},
      stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    };
    client.currentUser = user;

    let tradesPayload = [
      { id: 't1', fromUserId: 'u-other', toUserId: 'u-me', status: 'pending', offerInstanceIds: [], offerBux: 10, requestInstanceIds: [], requestBux: 0, createdAt: 1 },
      { id: 't2', fromUserId: 'u-other', toUserId: 'u-me', status: 'pending', offerInstanceIds: [], offerBux: 20, requestInstanceIds: [], requestBux: 0, createdAt: 2 },
      { id: 't3', fromUserId: 'u-me', toUserId: 'u-other', status: 'pending', offerInstanceIds: [], offerBux: 5, requestInstanceIds: [], requestBux: 0, createdAt: 3 },
      { id: 't4', fromUserId: 'u-other', toUserId: 'u-me', status: 'declined', offerInstanceIds: [], offerBux: 5, requestInstanceIds: [], requestBux: 0, createdAt: 4 },
    ];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/friends')) {
        return new Response(JSON.stringify({ friends: [], incoming: [], outgoing: [] }), { status: 200 });
      }
      if (url.endsWith('/api/notifications')) {
        return new Response(JSON.stringify({ notifications: [], unread: 0 }), { status: 200 });
      }
      if (url.endsWith('/api/trades')) {
        return new Response(JSON.stringify({ trades: tradesPayload, usersById: {}, instancesById: {} }), { status: 200 });
      }
      if (url.includes('/api/trades/t1/decline')) {
        tradesPayload = tradesPayload.map((t) => (t.id === 't1' ? { ...t, status: 'declined' } : t));
        return new Response(JSON.stringify({ trade: tradesPayload[0], user }), { status: 200 });
      }
      if (url.endsWith('/api/catalog')) {
        return new Response(JSON.stringify({ customItems: [], sales: {} }), { status: 200 });
      }
      if (url.endsWith('/api/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    await client.refreshSocial();
    assert.equal(client.pendingInboundTradesCount, 2);

    await client.respondToTrade('t1', 'decline');
    assert.equal(client.pendingInboundTradesCount, 1);

    tradesPayload = [];
    await client.fetchTrades();
    assert.equal(client.pendingInboundTradesCount, 0);

    client.pendingInboundTradesCount = 3;
    await client.logout();
    assert.equal(client.pendingInboundTradesCount, 0);

    client.pendingInboundTradesCount = 4;
    await client.chooseMode('offline');
    assert.equal(client.pendingInboundTradesCount, 0);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  }
});

test('Bloco 2 #5/#6: publishPlace copyLocked, listPlaceGamepasses apiFetch, importOfflinePlaceToOnline gamepasses, and offline parity', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };
  try {
    const { PlatformClient } = await import('./api');
    const { store } = await import('./store');

    const client = new PlatformClient();
    client.appMode = 'offline';
    client.mode = 'offline';

    // Offline publishPlace defaults copyLocked to true and respects copyLocked: false
    const defaultPlace = await client.publishPlace({
      title: 'Locked Offline',
      description: 'Default locked',
      genre: 'Social',
      maxPlayers: 8,
      tools: [1],
      bricks: [{ x: 0, y: 0, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 0, mat: 0, flags: 0 }],
      thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
      thumbDataUrl: '',
    });
    assert.equal(defaultPlace.copyLocked, true);

    const openPlace = await client.publishPlace({
      title: 'Open Offline',
      description: 'Copyable',
      genre: 'Social',
      maxPlayers: 8,
      tools: [1],
      bricks: [{ x: 0, y: 0, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 0, mat: 0, flags: 0 }],
      copyLocked: false,
      thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
      thumbDataUrl: '',
    });
    assert.equal(openPlace.copyLocked, false);

    // Offline DataStore global key set/delete
    await client.setPlaceGlobalDataKey(openPlace.id, 'round', 3);
    let dsSnap = await client.fetchPlaceDataStore(openPlace.id);
    assert.equal(dsSnap.globals.round, 3);
    await client.deletePlaceGlobalDataKey(openPlace.id, 'round');
    dsSnap = await client.fetchPlaceDataStore(openPlace.id);
    assert.equal('round' in dsSnap.globals, false);

    // Offline guestbook delete parity
    store.addGuestbookComment(openPlace.id, 'Hello local');
    const cid = store.get().guestbook[openPlace.id][0].id;
    await client.deletePlaceGuestbookComment(openPlace.id, cid);
    assert.equal(store.get().guestbook[openPlace.id].length, 0);

    // Offline gamepass create, delete (sales === 0), and prepare pass for import
    const tempPass = await client.createPlaceGamepass(openPlace.id, { name: 'Temp Pass', priceBux: 10 });
    await client.deletePlaceGamepass(tempPass.id);
    assert.equal((await client.listPlaceGamepasses(openPlace.id)).length, 0);

    const importPass = await client.createPlaceGamepass(openPlace.id, { name: 'Import VIP', description: 'Offline VIP', priceBux: 50, iconColorIdx: 4 });
    await client.updatePlaceGamepass(importPass.id, { active: false });

    // Switch to Online mode and mock fetch to verify copyLocked, importOfflinePlaceToOnline gamepasses, and listPlaceGamepasses via apiFetch
    client.appMode = 'online';
    client.mode = 'online';
    client.serverUrl = 'http://localhost:3000';
    client.token = 'tok-b2';
    client.currentUser = {
      id: 'usr-b2',
      username: 'B2Tester',
      createdAt: Date.now(),
      tix: 20,
      roadbux: 15,
      bio: '',
      statusBlurb: '',
      avatar: store.get().avatar,
      customTShirtId: null,
      customTShirtPixels: null,
      ownedHats: [0],
      ownedFaces: [0],
      ownedTShirts: [0],
      ownedCustomTShirts: [],
      ownedGamepasses: [],
      badges: {},
      favorites: [],
      votes: {},
      stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    };

    const calls: Array<{ url: string; method: string; body: any }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith('/api/places') && method === 'POST') {
        return new Response(JSON.stringify({
          place: {
            id: 'comm-imported1',
            creatorId: 'usr-b2',
            creatorName: 'B2Tester',
            title: body.title,
            description: body.description,
            genre: body.genre,
            maxPlayers: body.maxPlayers,
            tools: body.tools,
            brickCount: 1,
            copyLocked: body.copyLocked,
            thumbCamera: body.thumbCamera,
            thumbDataUrl: '',
            visits: 0,
            likes: 0,
            dislikes: 0,
            favorites: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        }), { status: 201 });
      }
      if (url.endsWith('/api/places/comm-imported1/gamepasses') && method === 'POST') {
        return new Response(JSON.stringify({
          gamepass: {
            id: 'gp-online1',
            placeId: 'comm-imported1',
            creatorId: 'usr-b2',
            creatorName: 'B2Tester',
            name: body.name,
            description: body.description || '',
            priceBux: body.priceBux,
            iconColorIdx: body.iconColorIdx || 0,
            active: true,
            sales: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        }), { status: 201 });
      }
      if (url.endsWith('/api/gamepasses/gp-online1') && method === 'PATCH') {
        return new Response(JSON.stringify({
          gamepass: {
            id: 'gp-online1',
            placeId: 'comm-imported1',
            creatorId: 'usr-b2',
            creatorName: 'B2Tester',
            name: 'Import VIP',
            description: 'Offline VIP',
            priceBux: 50,
            iconColorIdx: 4,
            active: body.active,
            sales: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        }), { status: 200 });
      }
      if (url.endsWith('/api/places/comm-missing/gamepasses') && method === 'GET') {
        return new Response(JSON.stringify({ error: 'Place not found.' }), { status: 404 });
      }
      if (url.endsWith('/api/places/comm-expired/gamepasses') && method === 'GET') {
        return new Response(JSON.stringify({ error: 'Invalid or expired session.' }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const imported = await client.importOfflinePlaceToOnline(openPlace.id);
    assert.equal(imported.id, 'comm-imported1');
    assert.equal(imported.copyLocked, false);
    const pubCall = calls.find((c) => c.url.endsWith('/api/places') && c.method === 'POST');
    assert.equal(pubCall?.body.copyLocked, false);
    const gpCreateCall = calls.find((c) => c.url.endsWith('/api/places/comm-imported1/gamepasses') && c.method === 'POST');
    assert.equal(gpCreateCall?.body.name, 'Import VIP');
    assert.equal(gpCreateCall?.body.priceBux, 50);
    const gpPatchCall = calls.find((c) => c.url.endsWith('/api/gamepasses/gp-online1') && c.method === 'PATCH');
    assert.equal(gpPatchCall?.body.active, false);

    // listPlaceGamepasses uses apiFetch: 404 -> [], 401 -> clears expired session
    assert.deepEqual(await client.listPlaceGamepasses('comm-missing'), []);
    await assert.rejects(() => client.listPlaceGamepasses('comm-expired'), /expired session/i);
    assert.equal(client.token, null);
    assert.equal(client.currentUser, null);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  }
});

test('Block 1 Cluster C #7: PlatformClient invalidates fullPlaceCache on auth/hydrate transitions and checks updatedAt against communityPlaces', async () => {
  const mem = new Map<string, string>();
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: 'http://localhost:3000', protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
  };

  try {
    const { PlatformClient } = await import('./api');
    const { store } = await import('./store');
    const client = new PlatformClient();
    client.appMode = 'online';
    client.mode = 'online';
    client.serverUrl = 'http://127.0.0.1:9999';
    client.token = 'tok-1';

    let placeVersion = 1;
    let placeFetchCount = 0;
    const sampleUser = {
      id: 'usr-c7',
      username: 'CacheTester',
      createdAt: 1,
      tix: 50,
      roadbux: 10,
      bio: '',
      statusBlurb: '',
      avatar: store.get().avatar,
      customTShirtId: null,
      customTShirtPixels: null,
      ownedHats: [],
      ownedFaces: [],
      ownedTShirts: [],
      ownedCustomTShirts: [],
      badges: {},
      favorites: [],
      votes: {},
      stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    };

    const makeSummary = (ver: number) => ({
      id: 'comm-cache1',
      creatorId: 'usr-c7',
      creatorName: 'CacheTester',
      title: `Place v${ver}`,
      description: '',
      genre: 'Obby' as const,
      maxPlayers: 8,
      tools: [],
      brickCount: 1,
      scriptCount: 0,
      thumbDataUrl: '',
      visits: 0,
      likes: 0,
      dislikes: 0,
      favorites: 0,
      createdAt: 100,
      updatedAt: ver * 1000,
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/places/comm-cache1')) {
        placeFetchCount++;
        const s = makeSummary(placeVersion);
        return new Response(JSON.stringify({
          place: {
            ...s,
            bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: placeVersion, mat: 0, flags: 1 }],
            thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
          },
        }), { status: 200 });
      }
      if (url.endsWith('/api/auth/me')) {
        return new Response(JSON.stringify({ user: sampleUser, dailyStipendAwarded: false }), { status: 200 });
      }
      if (url.endsWith('/api/places')) {
        return new Response(JSON.stringify({ communityPlaces: [makeSummary(placeVersion)], officialCounters: {} }), { status: 200 });
      }
      if (url.endsWith('/api/catalog')) {
        return new Response(JSON.stringify({ customItems: [], sales: {} }), { status: 200 });
      }
      if (url.endsWith('/api/feed')) {
        return new Response(JSON.stringify({ feed: [] }), { status: 200 });
      }
      if (url.endsWith('/api/servers')) {
        return new Response(JSON.stringify({ servers: [] }), { status: 200 });
      }
      if (url.endsWith('/api/live')) {
        return new Response(JSON.stringify({ items: [], notices: [], theme: 'none' }), { status: 200 });
      }
      if (url.endsWith('/api/friends')) {
        return new Response(JSON.stringify({ friends: [], incoming: [], outgoing: [] }), { status: 200 });
      }
      if (url.endsWith('/api/notifications')) {
        return new Response(JSON.stringify({ notifications: [], unread: 0 }), { status: 200 });
      }
      if (url.endsWith('/api/trades')) {
        return new Response(JSON.stringify({ trades: [] }), { status: 200 });
      }
      if (url.endsWith('/api/auth/login') || url.endsWith('/api/auth/signup')) {
        return new Response(JSON.stringify({ token: 'tok-next', user: sampleUser, dailyStipendAwarded: false }), { status: 200 });
      }
      if (url.endsWith('/api/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/api/places/comm-expired-check/gamepasses')) {
        return new Response(JSON.stringify({ error: 'Invalid or expired session.' }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const cache = (client as unknown as { fullPlaceCache: Map<string, unknown> }).fullPlaceCache;
    client.communityPlaces = [makeSummary(1)];

    // 1. Initial fetch populates cache; second fetch with matching updatedAt hits cache
    const p1 = await client.fetchPlaceFull('comm-cache1');
    assert.equal(p1?.title, 'Place v1');
    assert.equal(placeFetchCount, 1);
    const p1Cached = await client.fetchPlaceFull('comm-cache1');
    assert.equal(p1Cached?.title, 'Place v1');
    assert.equal(placeFetchCount, 1);

    // 2. When communityPlaces has newer updatedAt, fetchPlaceFull invalidates and refetches
    placeVersion = 2;
    client.communityPlaces = [makeSummary(2)];
    const p2 = await client.fetchPlaceFull('comm-cache1');
    assert.equal(p2?.title, 'Place v2');
    assert.equal(placeFetchCount, 2);

    // 3. hydrateOnlineState clears fullPlaceCache
    assert.equal(cache.size, 1);
    await client.hydrateOnlineState();
    assert.equal(cache.size, 0, 'hydrateOnlineState must clear fullPlaceCache');

    // 4. login clears fullPlaceCache
    await client.fetchPlaceFull('comm-cache1');
    assert.equal(cache.size, 1);
    await client.login('CacheTester', 'secret123');
    assert.equal(cache.size, 0, 'login must clear fullPlaceCache');

    // 5. signup clears fullPlaceCache
    await client.fetchPlaceFull('comm-cache1');
    assert.equal(cache.size, 1);
    await client.signup('CacheTester2', 'secret123');
    assert.equal(cache.size, 0, 'signup must clear fullPlaceCache');

    // 6. logout clears fullPlaceCache
    await client.fetchPlaceFull('comm-cache1');
    assert.equal(cache.size, 1);
    await client.logout();
    assert.equal(cache.size, 0, 'logout must clear fullPlaceCache');

    // 7. handleExpiredSession (triggered by 401) clears fullPlaceCache
    client.token = 'tok-expired';
    client.currentUser = sampleUser;
    await client.fetchPlaceFull('comm-cache1');
    assert.equal(cache.size, 1);
    await assert.rejects(() => client.listPlaceGamepasses('comm-expired-check'), /expired session/i);
    assert.equal(cache.size, 0, 'handleExpiredSession must clear fullPlaceCache');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  }
});

test('Block 1 Cluster C #9/#17: lan-signal.mjs preserves sanitized ServerPlayerInfo, enforces registered serverId + host auth, and caps global signals.size', async () => {
  const net = await import('node:net');
  const { spawn } = await import('node:child_process');
  const path = await import('node:path');

  const getFreePort = () =>
    new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close(() => resolve(port));
      });
    });

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const scriptPath = path.resolve(process.cwd(), 'lan-signal.mjs');
  const child = spawn(process.execPath, [scriptPath, String(port)], {
    env: { ...process.env, MAX_SIGNAL_SERVERS: '2' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    // Wait until server is ready
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('lan-signal.mjs failed to start in time')), 4000);
      const onData = (chunk: Buffer) => {
        if (chunk.toString('utf8').includes('Listening on')) {
          clearTimeout(deadline);
          child.stdout?.off('data', onData);
          resolve();
        }
      };
      child.stdout?.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(deadline);
        reject(new Error(`lan-signal.mjs exited early with code ${code}`));
      });
    });

    // #9: Register server with ServerPlayerInfo objects + legacy string player
    const regRes = await fetch(`${baseUrl}/servers/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverId: 'srv-alpha',
        placeId: 'crossroads',
        serverName: 'Alpha LAN',
        hostName: 'Alice',
        roomCode: 'ALPH',
        maxPlayers: 8,
        players: [
          {
            name: 'Alice',
            avatar: { head: 3, torso: 1, leftArm: 0, rightArm: 0, leftLeg: 2, rightLeg: 2, face: 4, hat: 205, tshirt: 12 },
          },
          {
            name: 'BotOne',
            avatar: { head: 99, torso: -5, leftArm: 2, rightArm: 2, leftLeg: 1, rightLeg: 1, face: 1, hat: 300, tshirt: 3 },
            isBot: true,
          },
          'LegacyBob',
        ],
      }),
    });
    assert.equal(regRes.status, 200);
    const { hostToken } = (await regRes.json()) as { ok: boolean; hostToken: string };
    assert.ok(hostToken.length >= 16);

    const listRes = await fetch(`${baseUrl}/servers`);
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as { servers: Array<{ serverId: string; players: Array<{ name: string; avatar: Record<string, number>; isBot?: boolean }> }> };
    const alpha = listData.servers.find((s) => s.serverId === 'srv-alpha');
    assert.ok(alpha, 'Registered server should appear in GET /servers');
    assert.equal(alpha.players.length, 3);
    assert.equal(alpha.players[0].name, 'Alice');
    assert.equal(alpha.players[0].avatar.head, 3);
    assert.equal(alpha.players[0].avatar.hat, 205);
    assert.equal(alpha.players[0].isBot, undefined);
    assert.equal(alpha.players[1].name, 'BotOne');
    assert.equal(alpha.players[1].avatar.head, 23, 'avatar body color clamped to palette max');
    assert.equal(alpha.players[1].avatar.torso, 0, 'negative avatar color clamped to 0');
    assert.equal(alpha.players[1].avatar.hat, 255, 'avatar hat clamped to 255');
    assert.equal(alpha.players[1].isBot, true);
    assert.equal(alpha.players[2].name, 'LegacyBob');
    assert.equal(alpha.players[2].avatar.torso, 1);

    // #17: Unregistered serverId rejected with 404 across all /signal endpoints
    const unknownJoin = await fetch(`${baseUrl}/signal/unknown-srv/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'cli-1' }),
    });
    assert.equal(unknownJoin.status, 404);
    assert.equal((await fetch(`${baseUrl}/signal/unknown-srv/joins`)).status, 404);
    const unknownOffer = await fetch(`${baseUrl}/signal/unknown-srv/cli-1/offer`, {
      method: 'POST',
      body: 'sdp-offer',
    });
    assert.equal(unknownOffer.status, 404);
    assert.equal((await fetch(`${baseUrl}/signal/unknown-srv/cli-1/offer`)).status, 404);

    // #17: Authorized host check preserved on GET /joins and POST /offer
    const okJoin = await fetch(`${baseUrl}/signal/srv-alpha/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'cli-1' }),
    });
    assert.equal(okJoin.status, 200);
    const badHostJoins = await fetch(`${baseUrl}/signal/srv-alpha/joins`, {
      headers: { 'X-Host-Token': 'wrong-token' },
    });
    assert.equal(badHostJoins.status, 403);
    const goodHostJoins = await fetch(`${baseUrl}/signal/srv-alpha/joins`, {
      headers: { 'X-Host-Token': hostToken },
    });
    assert.equal(goodHostJoins.status, 200);
    const badHostOffer = await fetch(`${baseUrl}/signal/srv-alpha/cli-1/offer`, {
      method: 'POST',
      headers: { 'X-Host-Token': 'wrong-token' },
      body: 'sdp-offer',
    });
    assert.equal(badHostOffer.status, 403);
    const goodHostOffer = await fetch(`${baseUrl}/signal/srv-alpha/cli-1/offer`, {
      method: 'POST',
      headers: { 'X-Host-Token': hostToken },
      body: 'sdp-offer',
    });
    assert.equal(goodHostOffer.status, 200);

    // #17: Global signals.size cap (MAX_SIGNAL_SERVERS=2) rejects 3rd distinct server with 429
    for (const sid of ['srv-beta', 'srv-gamma']) {
      const r = await fetch(`${baseUrl}/servers/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: sid, placeId: 'crossroads', serverName: sid, hostName: 'Host', players: [] }),
      });
      assert.equal(r.status, 200);
    }
    const betaJoin = await fetch(`${baseUrl}/signal/srv-beta/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'cli-2' }),
    });
    assert.equal(betaJoin.status, 200);
    const gammaJoin = await fetch(`${baseUrl}/signal/srv-gamma/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'cli-3' }),
    });
    assert.equal(gammaJoin.status, 429);
    const gammaAnswer = await fetch(`${baseUrl}/signal/srv-gamma/cli-3/answer`, {
      method: 'POST',
      body: 'sdp-answer',
    });
    assert.equal(gammaAnswer.status, 429);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      setTimeout(resolve, 1000);
    });
  }
});

test('Block 1 Cluster C #9/#22: ServerDiscovery normalizes legacy & object players, aborts timed-out pollLanOnce, and ignores stale lanUrl responses', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  (globalThis as unknown as { window: unknown }).window = {
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  const { ServerDiscovery, normalizeServerPlayers } = await import('./discovery');
  const disc = new ServerDiscovery('');

  try {
    // #9: normalizeServerPlayers handles both legacy strings and sanitized ServerPlayerInfo objects
    const normalized = normalizeServerPlayers([
      'LegacyName',
      { name: 'Builder', avatar: { head: 5, torso: 6, leftArm: 7, rightArm: 8, leftLeg: 9, rightLeg: 10, face: 2, hat: 210, tshirt: 4 }, isBot: true },
      { name: 'Malformed', avatar: null },
      null,
    ]);
    assert.equal(normalized.length, 3);
    assert.equal(normalized[0].name, 'LegacyName');
    assert.equal(normalized[0].avatar.torso, 1);
    assert.equal(normalized[1].name, 'Builder');
    assert.equal(normalized[1].avatar.hat, 210);
    assert.equal(normalized[1].isBot, true);
    assert.equal(normalized[2].name, 'Malformed');
    assert.equal(normalized[2].avatar.head, 0);

    // #22a: pollLanOnce aborts via AbortController timeout and clears lanConnected
    const internal = disc as unknown as {
      lanUrl: string;
      lanConnected: boolean;
      lanPollTimeoutMs: number;
      pollLanOnce: () => Promise<void>;
    };
    internal.lanUrl = 'http://lan-slow.local:3001';
    internal.lanConnected = true;
    internal.lanPollTimeoutMs = 40;
    let sawAbortSignal = false;
    let aborted = false;
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal) {
          sawAbortSignal = true;
          init.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('Aborted'));
          });
        }
      })) as typeof fetch;

    await internal.pollLanOnce();
    assert.equal(sawAbortSignal, true, 'pollLanOnce must pass AbortController signal to fetch');
    assert.equal(aborted, true, 'pollLanOnce must abort when timeout expires');
    assert.equal(disc.isLanConnected(), false, 'timed-out pollLanOnce must mark LAN disconnected');

    // #22b: pollLanOnce ignores stale response if this.lanUrl changed while fetch was in flight
    internal.lanUrl = 'http://lan-old.local:3001';
    internal.lanConnected = true;
    internal.lanPollTimeoutMs = 2000;
    let resolveOldFetch!: (r: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveOldFetch = resolve;
      })) as typeof fetch;

    const oldPollPromise = internal.pollLanOnce();
    // Switch lanUrl before the old fetch resolves
    internal.lanUrl = 'http://lan-new.local:3002';
    resolveOldFetch(
      new Response(
        JSON.stringify({
          servers: [
            {
              serverId: 'stale-srv',
              placeId: 'crossroads',
              serverName: 'Stale',
              hostName: 'OldHost',
              roomCode: 'OLD1',
              maxPlayers: 8,
              players: ['OldPlayer'],
              state: 'In Game',
            },
          ],
        }),
        { status: 200 }
      )
    );
    await oldPollPromise;
    assert.equal(disc.getAllServers().length, 0, 'stale pollLanOnce response must not be applied after lanUrl changed');

    // #22c: pollLanOnce error for stale lanUrl must not clear new lanConnected state
    internal.lanUrl = 'http://lan-old.local:3001';
    internal.lanConnected = true;
    let rejectOldFetch!: (e: Error) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((_resolve, reject) => {
        rejectOldFetch = reject;
      })) as typeof fetch;

    const oldErrPoll = internal.pollLanOnce();
    internal.lanUrl = 'http://lan-new.local:3002';
    internal.lanConnected = true;
    rejectOldFetch(new Error('network down'));
    await oldErrPoll;
    assert.equal(disc.isLanConnected(), true, 'stale pollLanOnce error must not clear new lanUrl connection state');
  } finally {
    disc.dispose();
    globalThis.fetch = prevFetch;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
  }
});

test('Block 1 Audit #5/#12/#13: refreshSocial coalescing + presence_list debounce without /api/trades, lan-signal hostToken required without IP fallback, and cold-cache ownsGamepass', async () => {
  // #13: Cold-cache ownsGamepass must NOT return true for nonexistent pass names even for place creator
  const storage = new Map<string, string>();
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() { return storage.size; },
    clear() { storage.clear(); },
    getItem(k: string) { return storage.get(k) ?? null; },
    key(i: number) { return Array.from(storage.keys())[i] ?? null; },
    removeItem(k: string) { storage.delete(k); },
    setItem(k: string, v: string) { storage.set(k, String(v)); },
  };
  (globalThis as unknown as { window: unknown }).window = {
    location: { search: '', protocol: 'http:', hostname: 'localhost', origin: 'http://localhost:3000' },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
  };

  const { PlatformClient } = await import('./api');
  const { ServerDiscovery } = await import('./discovery');
  const { spawn } = await import('node:child_process');
  const path = await import('node:path');

  try {
    const client = new PlatformClient();
    const internal = client as unknown as {
      appMode: string;
      mode: string;
      serverUrl: string;
      token: string;
      currentUser: { id: string; username: string; ownedGamepasses: string[] };
      communityPlaces: Array<{ id: string; creatorId: string }>;
      schedulePresenceRefresh: () => void;
    };
    internal.appMode = 'online';
    internal.mode = 'online';
    internal.serverUrl = 'http://localhost:3000';
    internal.token = 'tok-audit';
    internal.currentUser = { id: 'creator-1', username: 'CreatorOne', ownedGamepasses: ['gp-real-1'] };
    internal.communityPlaces = [{ id: 'place-cold', creatorId: 'creator-1' }];

    assert.equal(client.ownsGamepass('NonExistentPass', 'place-cold'), false, 'cold cache must not grant nonexistent pass to creator');
    assert.equal(client.ownsGamepass('gp-real-1', 'place-cold'), true, 'owned pass ID still returns true on cold cache');

    // #5: refreshSocial coalesces concurrent calls and presence_list debounce only hits /api/friends (zero /api/trades)
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      calls.push(u);
      await new Promise((r) => setTimeout(r, 15));
      if (u.includes('/api/friends')) return new Response(JSON.stringify({ friends: [], incoming: [], outgoing: [] }), { status: 200 });
      if (u.includes('/api/notifications')) return new Response(JSON.stringify({ notifications: [], unread: 0 }), { status: 200 });
      if (u.includes('/api/trades')) return new Response(JSON.stringify({ trades: [] }), { status: 200 });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await Promise.all([client.refreshSocial(), client.refreshSocial(), client.refreshSocial()]);
    assert.equal(calls.filter((u) => u.includes('/api/trades')).length, 1, '3 concurrent refreshSocial calls must coalesce into 1 /api/trades fetch');

    calls.length = 0;
    for (let i = 0; i < 5; i++) internal.schedulePresenceRefresh();
    assert.equal(calls.length, 0, 'presence_list refresh must be debounced');
    await new Promise((r) => setTimeout(r, 1650));
    assert.equal(calls.filter((u) => u.includes('/api/friends')).length, 1, 'burst of 5 presence_list events must coalesce to 1 /api/friends call');
    assert.equal(calls.filter((u) => u.includes('/api/trades')).length, 0, 'presence_list must never trigger /api/trades');

    // #12: lan-signal.mjs rejects same-IP requests without hostToken, and ServerDiscovery stores + sends hostToken
    const port = 34200 + Math.floor(Math.random() * 500);
    const child = spawn(process.execPath, [path.resolve(process.cwd(), 'lan-signal.mjs'), String(port)], {
      stdio: 'ignore',
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      globalThis.fetch = prevFetch;
      let ready = false;
      for (let i = 0; i < 40; i++) {
        try {
          const h = await fetch(`${baseUrl}/health`);
          if (h.ok) { ready = true; break; }
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(ready, true, 'lan-signal.mjs should start');

      const regRes = await fetch(`${baseUrl}/servers/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: 'srv-tok', placeId: 'crossroads', serverName: 'TokSrv', hostName: 'Alice', players: [] }),
      });
      assert.equal(regRes.status, 200);
      const { hostToken } = (await regRes.json()) as { hostToken: string };
      assert.ok(hostToken.length >= 16);

      // Same-IP request WITHOUT hostToken must be rejected with 403 (no IP fallback!)
      const noTokUpdate = await fetch(`${baseUrl}/servers/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: 'srv-tok', placeId: 'crossroads', serverName: 'Hijacked', hostName: 'Evil', players: [] }),
      });
      assert.equal(noTokUpdate.status, 403, 'same-IP register overwrite without hostToken must be 403');

      const noTokUnreg = await fetch(`${baseUrl}/servers/unregister`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: 'srv-tok' }),
      });
      assert.equal(noTokUnreg.status, 403, 'same-IP unregister without hostToken must be 403');

      const noTokJoins = await fetch(`${baseUrl}/signal/srv-tok/joins`);
      assert.equal(noTokJoins.status, 403, 'same-IP GET /joins without hostToken must be 403');

      // ServerDiscovery stores and sends hostToken on register/update/unregister
      const disc = new ServerDiscovery(baseUrl);
      const discInt = disc as unknown as { lanUrl: string; lanConnected: boolean; hostRegisterInFlight: Promise<string | null> | null };
      discInt.lanUrl = baseUrl;
      discInt.lanConnected = true;
      disc.startHostingBeacon({
        serverId: 'srv-disc',
        placeId: 'crossroads',
        serverName: 'DiscSrv',
        hostName: 'Host',
        roomCode: 'DISC',
        maxPlayers: 8,
        players: [],
        state: 'In Game',
        isPrivate: false,
      });
      await discInt.hostRegisterInFlight;
      assert.ok(disc.getHostToken(), 'ServerDiscovery must store hostToken returned by /servers/register');
      disc.updateHostedServer({ serverName: 'DiscSrv Updated' });
      await discInt.hostRegisterInFlight;
      const listAfterUpdate = (await (await fetch(`${baseUrl}/servers`)).json()) as { servers: Array<{ serverId: string; serverName: string }> };
      assert.equal(listAfterUpdate.servers.find((s) => s.serverId === 'srv-disc')?.serverName, 'DiscSrv Updated');
      disc.stopHostingBeacon();
      await new Promise((r) => setTimeout(r, 80));
      const listAfterStop = (await (await fetch(`${baseUrl}/servers`)).json()) as { servers: Array<{ serverId: string }> };
      assert.equal(listAfterStop.servers.find((s) => s.serverId === 'srv-disc'), undefined, 'stopHostingBeacon must unregister with hostToken');
      disc.dispose();
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((r) => { child.once('exit', () => r()); setTimeout(r, 1000); });
    }
  } finally {
    globalThis.fetch = prevFetch;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
  }
});

test('Block 2 SUB4 P1 regressions (RB-070..RB-076) and key P2 guards', async () => {
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  const prevWs = (globalThis as unknown as { WebSocket?: unknown }).WebSocket;

  const mem = new Map<string, string>();
  let quotaFailKey: string | null = null;
  const mockStorage: Storage = {
    get length() { return mem.size; },
    clear() { mem.clear(); },
    getItem(k: string) { return mem.has(k) ? mem.get(k)! : null; },
    key(i: number) { return Array.from(mem.keys())[i] ?? null; },
    removeItem(k: string) { mem.delete(k); },
    setItem(k: string, v: string) {
      if (quotaFailKey && k === quotaFailKey) {
        throw new Error('QuotaExceededError');
      }
      mem.set(k, String(v));
    },
  };

  (globalThis as unknown as { localStorage: Storage }).localStorage = mockStorage;
  (globalThis as unknown as { window: unknown }).window = {
    location: { search: '', hostname: 'play.example.com', protocol: 'https:', origin: 'https://play.example.com' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  };

  try {
    const { store, OfflineSandboxStore } = await import('./store');
    const { PlatformClient } = await import('./api');
    const { ServerDiscovery } = await import('./discovery');

    // RB-076: spendCurrency rejects negative and NaN amounts; RB-231: unknown face/tshirt return false; RB-230: load() sanitizes corrupted numbers
    const beforeTix = store.get().tix;
    const beforeBux = store.get().roadbux;
    assert.equal(store.spendCurrency(-50, 0), false, 'spendCurrency must reject negative tix');
    assert.equal(store.spendCurrency(0, -10), false, 'spendCurrency must reject negative roadbux');
    assert.equal(store.spendCurrency(Number.NaN, 0), false, 'spendCurrency must reject NaN tix');
    assert.equal(store.spendCurrency(0, Number.NaN), false, 'spendCurrency must reject NaN roadbux');
    assert.equal(store.get().tix, beforeTix);
    assert.equal(store.get().roadbux, beforeBux);
    assert.equal(store.isFaceUnlocked(99999), false, 'unknown face ID must not be treated as unlocked');
    assert.equal(store.isTShirtUnlocked(99999), false, 'unknown tshirt ID must not be treated as unlocked');

    mem.set('roadblocks_offline_profile_v1', JSON.stringify({
      tix: 'corrupted',
      roadbux: -20,
      stats: { totalWins: 'NaN', totalKos: -5, roundsPlayed: null, obbyBestSec: 'fast' },
    }));
    const sanitizedStore = new OfflineSandboxStore();
    assert.equal(typeof sanitizedStore.get().tix, 'number');
    assert.ok(Number.isFinite(sanitizedStore.get().tix) && sanitizedStore.get().tix >= 0);
    assert.ok(Number.isFinite(sanitizedStore.get().roadbux) && sanitizedStore.get().roadbux >= 0);
    assert.equal(sanitizedStore.get().stats.totalWins, 0);
    assert.equal(sanitizedStore.get().stats.totalKos, 0);
    assert.equal(sanitizedStore.get().stats.roundsPlayed, 0);
    assert.equal(sanitizedStore.get().stats.obbyBestSec, null);
    assert.ok(sanitizedStore.get().settings.lanSignalUrl.startsWith('https://'), 'RB-229: default lanSignalUrl must use https on HTTPS origin');

    // RB-070: Offline buyPlaceGamepass must not deduct Roadbux when localStorage is full
    const client = new PlatformClient();
    await client.chooseMode('offline');
    const gp = await client.createPlaceGamepass('offline-p1', { name: 'VIP Sword', priceBux: 5 });
    store.get().roadbux = 50;
    quotaFailKey = 'roadblocks_offline_owned_gamepasses_v1';
    await assert.rejects(() => client.buyPlaceGamepass(gp.id), /storage full/i);
    assert.equal(store.get().roadbux, 50, 'RB-070: Roadbux must NOT be deducted when localStorage write fails');
    assert.equal(client.ownsGamepass(gp.id, 'offline-p1'), false, 'RB-070: gamepass must not appear owned after failed persistence');
    quotaFailKey = null;

    // RB-071: Online-mode disconnect must NOT leak Offline Sandbox data in fetchLeaderboards or searchGlobal
    store.get().stats.totalWins = 9;
    store.get().stats.totalKos = 25;
    client.appMode = 'online';
    client.mode = 'offline';
    const lbDisconnected = await client.fetchLeaderboards();
    assert.deepEqual(lbDisconnected, { topWins: [], topKos: [], topObby: [], topPlaces: [] }, 'RB-071: fetchLeaderboards must not leak offline store when online mode is disconnected');
    const searchDisconnected = await client.searchGlobal('Crossroads');
    assert.deepEqual(searchDisconnected, { places: [], users: [], catalog: [] }, 'RB-071: searchGlobal must not leak offline data when online mode is disconnected');

    // RB-072: setServerUrl validates ^https?:// and restores window.location.origin when cleared
    client.appMode = 'offline';
    const prevServerUrl = client.serverUrl;
    client.setServerUrl('javascript:alert(1)');
    assert.equal(client.serverUrl, prevServerUrl, 'RB-072: invalid server URL must be rejected without mutating serverUrl');
    assert.equal(mockStorage.getItem('roadblocks_online_server_url_v1'), null, 'RB-072: invalid server URL must not be saved to localStorage');
    client.setServerUrl('https://custom.example.com/');
    assert.equal(client.serverUrl, 'https://custom.example.com');
    client.setServerUrl('');
    assert.equal(client.serverUrl, 'https://play.example.com', 'RB-072: clearing serverUrl must restore window.location.origin on non-static host');

    // RB-073: connect() aborts when chooseMode('offline') is called while connect() is in flight
    let resolveHealth!: (v: Response) => void;
    globalThis.fetch = (() => new Promise<Response>((r) => { resolveHealth = r; })) as typeof fetch;
    client.appMode = 'online';
    const connectPromise = client.connect();
    await client.chooseMode('offline');
    resolveHealth({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => JSON.stringify({ ok: true }) } as Response);
    const connected = await connectPromise;
    assert.equal(connected, false, 'RB-073: stale connect() must return false after switching to offline');
    assert.equal(client.appMode, 'offline');
    assert.equal(client.mode, 'offline');

    // RB-074: apiFetch throws on invalid JSON on HTTP 200
    client.appMode = 'online';
    client.mode = 'online';
    client.serverUrl = 'https://play.example.com';
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><body>SPA Fallback</body></html>',
    }) as Response) as typeof fetch;
    await assert.rejects(
      () => client.fetchPlaceGuestbook('crossroads'),
      /invalid JSON/i,
      'RB-074 & RB-213: invalid JSON on 200 must reject and propagate out of fetchPlaceGuestbook'
    );

    // RB-075: ServerDiscovery.connectLanDirectory ignores stale response when superseded by disconnect/new URL
    let resolveStaleLan!: (v: Response) => void;
    globalThis.fetch = (() => new Promise<Response>((r) => { resolveStaleLan = r; })) as typeof fetch;
    const disc = new ServerDiscovery('');
    const pStale = disc.connectLanDirectory('http://10.0.0.1:3001');
    const pClear = disc.connectLanDirectory('');
    await pClear;
    resolveStaleLan({
      ok: true,
      status: 200,
      json: async () => ({ servers: [{ serverId: 's-stale', placeId: 'crossroads', serverName: 'Stale', hostName: 'H', roomCode: 'AAAA', maxPlayers: 8, players: [], state: 'In Game' }] }),
    } as Response);
    const staleOk = await pStale;
    assert.equal(staleOk, false, 'RB-075: superseded connectLanDirectory must return false');
    assert.equal(disc.isLanConnected(), false, 'RB-075: stale connectLanDirectory must not flip lanConnected to true');
    assert.equal(disc.getAllServers().length, 0, 'RB-075: stale connectLanDirectory must not populate lanServers');
    disc.dispose();
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWs !== undefined) (globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWs;
    if (prevStorage !== undefined) (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
    if (prevWindow !== undefined) (globalThis as unknown as { window: unknown }).window = prevWindow;
  }
});
