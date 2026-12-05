// Automated Platform, Economy, Quests, Outfits & Offline Store Unit Tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TIX_PER_ROADBUX,
  MAX_SAVED_OUTFITS,
  DAILY_QUEST_DEFS,
  createDailyQuestState,
  ensureDailyQuestState,
  advanceDailyQuests,
  computeDailyLoginBonus,
  computeCurrencyExchange,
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

test('Platform Retention: Daily Login Streak increments consecutively, caps at 45 Tix, and resets after missed day', () => {
  const day1 = Date.UTC(2026, 10, 10, 12, 0, 0);
  const day2 = Date.UTC(2026, 10, 11, 12, 0, 0);
  const day4 = Date.UTC(2026, 10, 13, 12, 0, 0);

  // Same day -> not awarded again
  const same = computeDailyLoginBonus('2026-11-10', 3, day1);
  assert.equal(same.awarded, false);
  assert.equal(same.nextStreak, 3);

  // Consecutive day -> streak increments & bonus scales (+5/day)
  const consec = computeDailyLoginBonus('2026-11-10', 3, day2);
  assert.equal(consec.awarded, true);
  assert.equal(consec.nextStreak, 4);
  assert.equal(consec.bonusTix, 15 + 3 * 5);

  // High streak caps bonus at 45 Tix/day
  const high = computeDailyLoginBonus('2026-11-10', 12, day2);
  assert.equal(high.nextStreak, 13);
  assert.equal(high.bonusTix, 45);

  // Skipped day -> streak resets to 1 (15 Tix)
  const missed = computeDailyLoginBonus('2026-11-10', 5, day4);
  assert.equal(missed.awarded, true);
  assert.equal(missed.nextStreak, 1);
  assert.equal(missed.bonusTix, 15);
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
  const startTix = p0.tix;
  const startBux = p0.roadbux;

  // Exchange 2 R$ worth of Tix -> +2 R$, -20 Tix
  const ex = store.exchangeCurrency('tix_to_bux', 2);
  assert.equal(ex.ok, true);
  assert.equal(store.get().tix, startTix - 20);
  assert.equal(store.get().roadbux, startBux + 2);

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
