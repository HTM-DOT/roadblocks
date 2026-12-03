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
