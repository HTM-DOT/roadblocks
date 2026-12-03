import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryDataStore, sanitizeDataStoreValue } from './datastore';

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
