import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DataStoreLimitError, InMemoryDataStore, PostgresDataStore, sanitizeDataStoreValue } from './datastore';

test('sanitizes strings to 256 chars and rejects NaN/Infinity/objects', () => {
  assert.equal((sanitizeDataStoreValue('a'.repeat(400)) as string).length, 256);
  assert.equal(sanitizeDataStoreValue(Number.NaN), null);
  assert.equal(sanitizeDataStoreValue(Number.POSITIVE_INFINITY), null);
  assert.equal(sanitizeDataStoreValue({ nested: 1 }), null);
});

test('enforces 64-key and 16KB player data limits', async () => {
  const ds = new InMemoryDataStore();
  const tooMany: Record<string, number> = {};
  for (let i = 0; i < 80; i++) tooMany[`k${i}`] = i;
  await ds.savePlayerData('p1', 'u1', tooMany);
  const loaded = await ds.loadPlayerData('p1', 'u1');
  assert.equal(Object.keys(loaded).length, 64);
});

test('leaderboard ranks by score DESC and enforces max 8 board keys per place', async () => {
  const ds = new InMemoryDataStore();
  await ds.setLeaderboardScore('p1', 'coins', 'u1', 'Ana', 50);
  await ds.setLeaderboardScore('p1', 'coins', 'u2', 'Bob', 120);
  const top = await ds.getLeaderboardTop('p1', 'coins', 10);
  assert.equal(top[0].username, 'Bob');
  assert.equal(top[0].rank, 1);
  assert.equal(await ds.getLeaderboardRank('p1', 'coins', 'u1'), 2);
  assert.equal(await ds.getLeaderboardRank('p1', 'coins', 'u9'), 0);
  for (let i = 1; i <= 9; i++) {
    await ds.setLeaderboardScore('p1', `b${i}`, 'u1', 'Ana', i);
  }
  assert.deepEqual(await ds.getLeaderboardTop('p1', 'b9', 10), []);
});

test('world state merges granular keys and rejects stale deltas after reset', async () => {
  const ds = new InMemoryDataStore();
  const initial = await ds.loadWorldState('p1');
  assert.equal(initial.version, 1);
  const r1 = await ds.mergeWorldDelta('p1', { version: 1, globalVars: { bossHp: 500 }, tagState: { gate: { active: 0 } } });
  assert.equal(r1.applied, true);
  const newVer = await ds.resetWorldState('p1');
  assert.equal(newVer, 2);
  const stale = await ds.mergeWorldDelta('p1', { version: 1, globalVars: { bossHp: 1 } });
  assert.equal(stale.applied, false);
  assert.equal(stale.currentVersion, 2);
  const afterReset = await ds.loadWorldState('p1');
  assert.deepEqual(afterReset.globalVars, {});
  assert.deepEqual(afterReset.tagState, {});
});

test('a single oversized world delta is trimmed to 128 global keys', async () => {
  const ds = new InMemoryDataStore();
  const globalVars: Record<string, number> = {};
  for (let i = 0; i < 200; i++) globalVars[`g${i}`] = i;
  await ds.mergeWorldDelta('p1', { version: 1, globalVars });
  const world = await ds.loadWorldState('p1');
  assert.equal(Object.keys(world.globalVars).length, 128);
});

test('Postgres world merge sends the cap guard, distinguishes quota rejection, and rejects non-integer versions without an UPDATE', async () => {
  const sqls: string[] = [];
  const stub = {
    query: async (sql: string) => {
      sqls.push(sql);
      if (/SELECT version/.test(sql)) return { rows: [{ version: 1 }] };
      return { rows: [] };
    },
  };
  const ds = new PostgresDataStore(stub);
  const globalVars: Record<string, number> = {};
  for (let i = 0; i < 200; i++) globalVars[`g${i}`] = i;
  const res = await ds.mergeWorldDelta('p1', { version: 1, globalVars });
  assert.deepEqual(res, { applied: false, currentVersion: 1, quotaExceeded: true });
  const update = sqls.find((s) => s.includes('UPDATE roadblocks_world_state'));
  assert.ok(update && update.includes('jsonb_object_keys(global_vars || $2::jsonb)) <= 128'));
  assert.ok(update && update.includes('octet_length((tag_state || $3::jsonb)::text) <= 65536'));

  sqls.length = 0;
  const bad = await ds.mergeWorldDelta('p1', { version: Number.NaN, globalVars: {} });
  assert.equal(bad.applied, false);
  assert.equal(bad.quotaExceeded, undefined);
  assert.equal(sqls.some((s) => s.includes('UPDATE roadblocks_world_state')), false);
});

test('file-backed InMemoryDataStore survives a restart: player data, leaderboard tie-break order, world state', async () => {
  const file = path.join(os.tmpdir(), `rb-ds-snap-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    const first = new InMemoryDataStore(file);
    await first.savePlayerData('p1', 'u1', { coins: 7 });
    await first.setLeaderboardScore('p1', 'coins', 'u1', 'Ana', 90);
    await first.setLeaderboardScore('p1', 'coins', 'u2', 'Bob', 90);
    await first.mergeWorldDelta('p1', { version: 1, globalVars: { bossHp: 500 } });
    await first.flush();

    const restarted = new InMemoryDataStore(file);
    assert.deepEqual(await restarted.loadPlayerData('p1', 'u1'), { coins: 7 });
    assert.equal(await restarted.getLeaderboardRank('p1', 'coins', 'u1'), 1, 'equal scores keep the earlier writer first');
    assert.equal(await restarted.getLeaderboardRank('p1', 'coins', 'u2'), 2);
    const world = await restarted.loadWorldState('p1');
    assert.equal(world.version, 1);
    assert.deepEqual(world.globalVars, { bossHp: 500 });
  } finally {
    for (const f of [file, `${file}.tmp`]) {
      try { fs.unlinkSync(f); } catch { /* not written */ }
    }
  }
});

test('Block 1 #15: leaderboard rejects reserved/oversized board keys and non-finite scores', async () => {
  const ds = new InMemoryDataStore();
  await ds.setLeaderboardScore('p1', '__proto__', 'u1', 'Alice', 100);
  await ds.setLeaderboardScore('p1', 'constructor', 'u1', 'Alice', 100);
  await ds.setLeaderboardScore('p1', 'prototype', 'u1', 'Alice', 100);
  await ds.setLeaderboardScore('p1', 'x'.repeat(80), 'u1', 'Alice', 100);
  await ds.setLeaderboardScore('p1', 'validBoard', 'u1', 'Alice', Number.NaN);
  await ds.setLeaderboardScore('p1', 'validBoard', 'u1', 'Alice', Number.POSITIVE_INFINITY);
  await ds.setLeaderboardScore('p1', 'validBoard', 'u2', 'Bob', 42);
  const boards = await ds.listPlaceLeaderboards('p1', 10);
  assert.deepEqual(Object.keys(boards), ['validBoard']);
  assert.equal(boards.validBoard.length, 1);
  assert.equal(boards.validBoard[0].username, 'Bob');
  assert.equal(boards.validBoard[0].score, 42);
});

test('Block 1 #16: saveGlobalKey throws DataStoreLimitError (413) when GLOBAL_MAX_KEYS or GLOBAL_MAX_BYTES is exceeded', async () => {
  const ds = new InMemoryDataStore();
  for (let i = 0; i < 128; i++) {
    await ds.saveGlobalKey('p-cap', `k${i}`, i);
  }
  await assert.rejects(
    () => ds.saveGlobalKey('p-cap', 'k128', 128),
    (err: unknown) => err instanceof DataStoreLimitError && err.status === 413
  );
  const globals = await ds.loadGlobalData('p-cap');
  assert.equal(Object.keys(globals).length, 128);
  assert.equal(globals.k128, undefined);

  // PostgresDataStore throws DataStoreLimitError when UPDATE returns 0 rows
  const fakePool = {
    async query(sql: string) {
      if (sql.includes('UPDATE roadblocks_world_state')) return { rows: [] };
      return { rows: [] };
    },
  };
  const pgDs = new PostgresDataStore(fakePool);
  await assert.rejects(
    () => pgDs.saveGlobalKey('p-pg', 'overflowKey', 'val'),
    (err: unknown) => err instanceof DataStoreLimitError && err.status === 413
  );
});

test('RB-179: leaderboard sanitizes and caps usernames in both InMemory and Postgres stores', async () => {
  const ds = new InMemoryDataStore();
  await ds.setLeaderboardScore('p1', 'coins', 'u1', `  \x00${'A'.repeat(100)}\n  `, 50);
  await ds.setLeaderboardScore('p1', 'coins', 'u2', '   \x07\t  ', 40);
  const top = await ds.getLeaderboardTop('p1', 'coins', 10);
  assert.equal(top[0].username, 'A'.repeat(32));
  assert.equal(top[1].username, 'Player');

  const insertedParams: unknown[][] = [];
  const pgDs = new PostgresDataStore({
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('INSERT INTO roadblocks_place_leaderboard') && params) {
        insertedParams.push(params);
      }
      return { rows: [] };
    },
  });
  await pgDs.setLeaderboardScore('p1', 'coins', 'u1', `\x1b${'B'.repeat(80)}`, 99);
  assert.equal(insertedParams.length, 1);
  assert.equal(insertedParams[0][3], 'B'.repeat(32));
});

test('RB-180: whitespace-padded boardKey matches on leaderboard reads and clears in both stores', async () => {
  const ds = new InMemoryDataStore();
  await ds.setLeaderboardScore('p1', '  wins  ', 'u1', 'Ana', 77);
  const top = await ds.getLeaderboardTop('p1', '  wins  ', 10);
  assert.equal(top.length, 1);
  assert.equal(top[0].score, 77);
  assert.equal(await ds.getLeaderboardRank('p1', '  wins  ', 'u1'), 1);
  await ds.clearLeaderboard('p1', '  wins  ');
  assert.deepEqual(await ds.getLeaderboardTop('p1', 'wins', 10), []);

  const seenBoards: string[] = [];
  const pgDs = new PostgresDataStore({
    async query(sql: string, params?: unknown[]) {
      if (params && (sql.includes('FROM roadblocks_place_leaderboard') || sql.includes('DELETE FROM roadblocks_place_leaderboard'))) {
        if (typeof params[1] === 'string') seenBoards.push(params[1]);
      }
      return { rows: [] };
    },
  });
  await pgDs.getLeaderboardTop('p1', '  wins  ', 5);
  await pgDs.getLeaderboardRank('p1', '  wins  ', 'u1');
  await pgDs.clearLeaderboard('p1', '  wins  ');
  assert.deepEqual(seenBoards, ['wins', 'wins', 'wins']);
});

test('RB-181: Postgres leaderboard top and rank use deterministic user_id tie-breaker', async () => {
  const sqls: string[] = [];
  const pgDs = new PostgresDataStore({
    async query(sql: string) {
      sqls.push(sql);
      return { rows: [] };
    },
  });
  await pgDs.getLeaderboardTop('p1', 'coins', 10);
  await pgDs.getLeaderboardRank('p1', 'coins', 'u1');
  const topSql = sqls.find((s) => s.includes('ORDER BY score DESC'));
  const rankSql = sqls.find((s) => s.includes('AS rank'));
  assert.ok(topSql && topSql.includes('ORDER BY score DESC, updated_at ASC, user_id ASC'));
  assert.ok(rankSql && rankSql.includes('o.updated_at = me.updated_at AND o.user_id < me.user_id'));
});

test('RB-182: PostgresDataStore.mergeWorldDelta trims overflow keys when row state is present and distinguishes version mismatch', async () => {
  let storedGlobal: Record<string, number> = {};
  for (let i = 0; i < 120; i++) storedGlobal[`e${i}`] = i;
  let storedTag: Record<string, unknown> = {};
  let version = 1;
  let updateCalls = 0;

  const pgDs = new PostgresDataStore({
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('UPDATE roadblocks_world_state')) {
        updateCalls++;
        if (sql.includes('jsonb_object_keys')) {
          // Simulate fast-path cap guard rejection (120 existing + 20 new > 128)
          return { rows: [] };
        }
        // Trimmed fallback UPDATE
        const ver = Number(params?.[4]);
        if (ver !== version) return { rows: [] };
        storedGlobal = JSON.parse(String(params?.[1]));
        storedTag = JSON.parse(String(params?.[2]));
        return { rows: [{ version }] };
      }
      if (sql.includes('SELECT version, global_vars, tag_state')) {
        return { rows: [{ version, global_vars: storedGlobal, tag_state: storedTag }] };
      }
      if (sql.includes('SELECT version')) {
        return { rows: [{ version }] };
      }
      return { rows: [] };
    },
  });

  const extra: Record<string, number> = {};
  for (let i = 0; i < 20; i++) extra[`n${i}`] = i;
  const trimmedResult = await pgDs.mergeWorldDelta('p1', { version: 1, globalVars: extra });
  assert.deepEqual(trimmedResult, { applied: true, currentVersion: 1 });
  assert.equal(updateCalls, 2);
  assert.equal(Object.keys(storedGlobal).length, 128);

  // Version mismatch returns applied:false without quotaExceeded
  version = 2;
  const mismatch = await pgDs.mergeWorldDelta('p1', { version: 1, globalVars: { x: 1 } });
  assert.deepEqual(mismatch, { applied: false, currentVersion: 2 });
});

test('RB-183: sanitizeWorldDelta strips invalid tagState fields, non-finite numbers, nested objects, and reserved keys', async () => {
  const ds = new InMemoryDataStore();
  const maliciousTag = JSON.parse(
    '{"active":1,"alpha":0.5,"color":[1,0.5,0],"pos":[10,20,30],"prompt":"Press E","nested":{"evil":true},"__proto__":{"polluted":true},"rot":null,"extra":123}'
  );
  const badNanTag = { active: Number.NaN, pos: [1, Number.POSITIVE_INFINITY, 3] as [number, number, number] };
  const tagState: Record<string, unknown> = {
    gate: maliciousTag,
    broken: badNanTag,
    constructor: { active: 1 },
  };
  await ds.mergeWorldDelta('p1', {
    version: 1,
    tagState: tagState as Record<string, import('./types').PersistedTagEntry>,
  });
  const world = await ds.loadWorldState('p1');
  assert.deepEqual(Object.keys(world.tagState), ['gate']);
  assert.deepEqual(world.tagState.gate, {
    active: 1,
    alpha: 0.5,
    color: [1, 0.5, 0],
    pos: [10, 20, 30],
    prompt: 'Press E',
  });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});
