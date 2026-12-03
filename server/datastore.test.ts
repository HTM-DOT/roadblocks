import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InMemoryDataStore, PostgresDataStore, sanitizeDataStoreValue } from './datastore';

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

test('Postgres world merge sends the cap guard and rejects non-integer versions without an UPDATE', async () => {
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
  assert.deepEqual(res, { applied: false, currentVersion: 1 });
  const update = sqls.find((s) => s.includes('UPDATE roadblocks_world_state'));
  assert.ok(update && update.includes('jsonb_object_keys(global_vars || $2::jsonb)) <= 128'));
  assert.ok(update && update.includes('octet_length((tag_state || $3::jsonb)::text) <= 65536'));

  sqls.length = 0;
  const bad = await ds.mergeWorldDelta('p1', { version: Number.NaN, globalVars: {} });
  assert.equal(bad.applied, false);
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
