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
