import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresBackend, RoadblocksRepository, pgSslOption } from './db';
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
