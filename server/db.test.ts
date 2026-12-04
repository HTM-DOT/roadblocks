import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalFileBackend, PostgresBackend, RoadblocksRepository, pgSslOption } from './db';
import { createPlaceGamepass, buyPlaceGamepass } from './economy';
import type { PublishedPlaceRecord } from './types';

function makePlace(id: string, creatorId = 'u1', title = 'Test Place'): PublishedPlaceRecord {
  return {
    id,
    creatorId,
    creatorName: 'Builder',
    title,
    description: 'desc',
    genre: 'Social',
    maxPlayers: 8,
    tools: [],
    bricks: [],
    brickCount: 1,
    packedBricks: { v: 1, tags: [], rows: [[0, 0, 0, 4, 2, 4, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0]] },
    thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
    thumbDataUrl: '',
    createdAt: 1000,
    updatedAt: 1000,
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
  };
}

class FakePgPool {
  public stateRow: Record<string, unknown> | null = null;
  public placeRows = new Map<string, Record<string, unknown>>();
  public queries: Array<{ sql: string; params?: unknown[] }> = [];
  public failPlaceUpsert = false;

  public async query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> {
    this.queries.push({ sql, params });
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
    if (q.startsWith('CREATE TABLE')) return { rows: [] };
    if (q.startsWith("SELECT payload FROM roadblocks_state WHERE id = 'main'")) {
      return { rows: this.stateRow ? [{ payload: this.stateRow }] : [] };
    }
    if (q.startsWith('SELECT id, payload FROM roadblocks_places')) {
      return { rows: Array.from(this.placeRows.entries()).map(([id, payload]) => ({ id, payload })) };
    }
    if (q.startsWith('INSERT INTO roadblocks_places')) {
      if (this.failPlaceUpsert) throw new Error('simulated pg place upsert error');
      const id = String(params?.[0]);
      const payload = JSON.parse(String(params?.[1])) as Record<string, unknown>;
      this.placeRows.set(id, payload);
      return { rows: [] };
    }
    if (q.startsWith('DELETE FROM roadblocks_places')) {
      const id = String(params?.[0]);
      this.placeRows.delete(id);
      return { rows: [] };
    }
    if (q.startsWith('INSERT INTO roadblocks_state')) {
      this.stateRow = JSON.parse(String(params?.[0])) as Record<string, unknown>;
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in FakePgPool: ${q}`);
  }
}

test('PostgresBackend migrates legacy places out of roadblocks_state into roadblocks_places', async () => {
  const pool = new FakePgPool();
  const legacy = makePlace('comm-legacy1', 'u1', 'Legacy Map');
  pool.stateRow = { users: {}, sessions: {}, places: { [legacy.id]: legacy } };

  const backend = new PostgresBackend('postgres://fake', pool);
  const repo = await RoadblocksRepository.initWithBackend(backend);

  assert.equal(repo.state.places[legacy.id]?.title, 'Legacy Map');
  assert.equal((pool.placeRows.get(legacy.id) as unknown as PublishedPlaceRecord)?.title, 'Legacy Map');
  assert.deepEqual((pool.stateRow as { places?: Record<string, unknown> })?.places, {}, 'roadblocks_state must store empty places after migration');
});

test('RoadblocksRepository only writes dirty/deleted places and retries on upsert failure', async () => {
  const pool = new FakePgPool();
  const backend = new PostgresBackend('postgres://fake', pool);
  const repo = await RoadblocksRepository.initWithBackend(backend);

  // Non-place mutation must not touch roadblocks_places
  pool.queries.length = 0;
  repo.state.officialCounters['crossroads'] = { visits: 1, likes: 0, dislikes: 0, favorites: 0 };
  await repo.flushNow();
  const placeWritesOnNonPlace = pool.queries.filter((q) => q.sql.includes('roadblocks_places'));
  assert.equal(placeWritesOnNonPlace.length, 0, 'Non-place flush must execute zero roadblocks_places writes');

  // Upsert one place -> only that place is written
  const p1 = makePlace('comm-p1', 'u1', 'Big Build');
  pool.queries.length = 0;
  repo.upsertPlace(p1);
  await repo.flushNow();
  assert.equal(pool.placeRows.has('comm-p1'), true);
  assert.deepEqual((pool.stateRow as { places?: Record<string, unknown> })?.places, {});

  // markPlaceDirty + failure safety -> failed upsert stays dirty and succeeds on retry
  p1.visits = 7;
  repo.markPlaceDirty(p1.id);
  pool.failPlaceUpsert = true;
  await assert.rejects(() => repo.flushNow(), /simulated pg place upsert error/);
  pool.failPlaceUpsert = false;
  await repo.flushNow();
  assert.equal((pool.placeRows.get('comm-p1') as unknown as PublishedPlaceRecord).visits, 7);

  // deletePlace -> deletes from roadblocks_places
  const deleted = repo.deletePlace('comm-p1', 'u1');
  assert.equal(deleted, true);
  await repo.flushNow();
  assert.equal(pool.placeRows.has('comm-p1'), false);

  // Transaction wrapping: save() must run inside BEGIN .. COMMIT and ROLLBACK on error
  assert.ok(pool.queries.some((q) => q.sql.trim() === 'BEGIN'), 'PostgresBackend.save must begin a transaction');
  assert.ok(pool.queries.some((q) => q.sql.trim() === 'COMMIT'), 'PostgresBackend.save must commit the transaction');
  assert.ok(pool.queries.some((q) => q.sql.trim() === 'ROLLBACK'), 'PostgresBackend.save must rollback on failure');
});

test('pgSslOption disables TLS for Fly private network and sslmode=disable, enables for external hosts', () => {
  assert.equal(pgSslOption('postgres://u:p@localhost:5432/db'), false);
  assert.equal(pgSslOption('postgres://u:p@roadblocks-db.internal:5432/db'), false);
  assert.equal(pgSslOption('postgres://u:p@roadblocks-db.flycast:5432/db'), false);
  assert.equal(pgSslOption('postgres://u:p@db.example.com:5432/db?sslmode=disable'), false);
  assert.deepEqual(pgSslOption('postgres://u:p@ep-cool.us-east-1.aws.neon.tech/neondb'), { rejectUnauthorized: false });
});

test('Gamepasses round-trip in LocalFileBackend and PostgresBackend', async () => {
  // 1. LocalFileBackend round-trip in os.tmpdir()
  const tmpFile = path.join(os.tmpdir(), `roadblocks-gp-db-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    const repo1 = await RoadblocksRepository.initWithBackend(new LocalFileBackend(tmpFile));
    const creator = repo1.createUser('GpCreator', 'secret123');
    const buyer = repo1.createUser('GpBuyer', 'secret123');
    buyer.roadbux = 200;
    const place = makePlace('comm-gp1', creator.id, 'Gamepass World');
    repo1.upsertPlace(place);

    const created = createPlaceGamepass(repo1.state, creator, place.id, { name: 'VIP', description: 'Perks', priceBux: 50 }, 5000);
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const bought = buyPlaceGamepass(repo1.state, buyer, created.gamepass.id, 5001);
    assert.equal(bought.ok, true);
    await repo1.flushNow();

    const repo2 = await RoadblocksRepository.initWithBackend(new LocalFileBackend(tmpFile));
    assert.equal(repo2.state.gamepasses?.[created.gamepass.id]?.name, 'VIP');
    assert.equal(repo2.state.gamepasses?.[created.gamepass.id]?.sales, 1);
    assert.deepEqual(repo2.state.users[buyer.id]?.ownedGamepasses, [created.gamepass.id]);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }

  // 2. PostgresBackend round-trip
  const pool = new FakePgPool();
  const pgRepo1 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const creator = pgRepo1.createUser('PgCreator', 'secret123');
  const buyer = pgRepo1.createUser('PgBuyer', 'secret123');
  buyer.roadbux = 200;
  const place = makePlace('comm-pg-gp1', creator.id, 'PG World');
  pgRepo1.upsertPlace(place);

  const created = createPlaceGamepass(pgRepo1.state, creator, place.id, { name: 'Double Coins', priceBux: 40 }, 6000);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(buyPlaceGamepass(pgRepo1.state, buyer, created.gamepass.id, 6001).ok, true);
  await pgRepo1.flushNow();

  const pgRepo2 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  assert.equal(pgRepo2.state.gamepasses?.[created.gamepass.id]?.name, 'Double Coins');
  assert.equal(pgRepo2.state.gamepasses?.[created.gamepass.id]?.sales, 1);
  assert.deepEqual(pgRepo2.state.users[buyer.id]?.ownedGamepasses, [created.gamepass.id]);
});

test('Legacy snapshots without gamepasses or with invalid gamepasses normalize safely', async () => {
  const pool = new FakePgPool();
  pool.stateRow = { users: {}, sessions: {}, places: {} }; // missing gamepasses
  const repo1 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  assert.deepEqual(repo1.state.gamepasses, {});

  // Invalid array gamepasses on reloadFromBackend
  pool.stateRow = { users: {}, sessions: {}, places: {}, gamepasses: ['invalid'] };
  await repo1.reloadFromBackend();
  assert.deepEqual(repo1.state.gamepasses, {});
  assert.equal(Array.isArray(repo1.state.gamepasses), false);

  // Invalid primitive gamepasses in LocalFileBackend
  const tmpFile = path.join(os.tmpdir(), `roadblocks-gp-legacy-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    fs.writeFileSync(tmpFile, JSON.stringify({ users: {}, sessions: {}, places: {}, gamepasses: 'corrupt' }));
    const repo2 = await RoadblocksRepository.initWithBackend(new LocalFileBackend(tmpFile));
    assert.deepEqual(repo2.state.gamepasses, {});
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
});

test('deletePlace removes place gamepasses and cleans ownedGamepasses across all users', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const creator = repo.createUser('DelCreator', 'secret123');
  const buyer = repo.createUser('DelBuyer', 'secret123');
  buyer.roadbux = 500;

  const p1 = makePlace('comm-del1', creator.id, 'Place To Delete');
  const p2 = makePlace('comm-keep1', creator.id, 'Place To Keep');
  repo.upsertPlace(p1);
  repo.upsertPlace(p2);

  const g1 = createPlaceGamepass(repo.state, creator, p1.id, { name: 'Doomed Pass', priceBux: 20 }, 7000);
  const g2 = createPlaceGamepass(repo.state, creator, p2.id, { name: 'Kept Pass', priceBux: 20 }, 7001);
  assert.equal(g1.ok && g2.ok, true);
  if (!g1.ok || !g2.ok) return;

  assert.equal(buyPlaceGamepass(repo.state, buyer, g1.gamepass.id, 7002).ok, true);
  assert.equal(buyPlaceGamepass(repo.state, buyer, g2.gamepass.id, 7003).ok, true);
  assert.deepEqual(buyer.ownedGamepasses, [g1.gamepass.id, g2.gamepass.id]);

  const deleted = repo.deletePlace(p1.id, creator.id);
  assert.equal(deleted, true);
  assert.equal(repo.state.gamepasses?.[g1.gamepass.id], undefined);
  assert.equal(repo.state.gamepasses?.[g2.gamepass.id]?.name, 'Kept Pass');
  assert.deepEqual(buyer.ownedGamepasses, [g2.gamepass.id]);
});

test('withEconomyLock flushes pending dirty places before reloadFromBackend so newly upserted places are not lost', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const creator = repo.createUser('LockCreator', 'secret123');

  // Upsert place (only schedules debounced save, not flushed yet)
  const p = makePlace('comm-pending1', creator.id, 'Pending Place');
  repo.upsertPlace(p);

  // Immediately invoke withEconomyLock (which calls reloadFromBackend on PostgresBackend)
  const res = await repo.withEconomyLock(() => {
    return createPlaceGamepass(repo.state, creator, p.id, { name: 'Early Pass', priceBux: 10 }, 8000);
  });

  assert.equal(res.ok, true);
  assert.equal(repo.state.places[p.id]?.title, 'Pending Place');
  assert.equal(pool.placeRows.has(p.id), true);
});
