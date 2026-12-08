import test from 'node:test';
import assert from 'node:assert/strict';
import { applySessionRewards } from './economy';
import { todayUtcStr, yesterdayUtcStr } from '../src/platform/quests';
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
    if (q.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [] };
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
  const prevInsecure = process.env.PGSSL_INSECURE;
  try {
    delete process.env.PGSSL_INSECURE;
    assert.deepEqual(pgSslOption('postgres://u:p@ep-cool.us-east-1.aws.neon.tech/neondb'), { rejectUnauthorized: true });
    process.env.PGSSL_INSECURE = '1';
    assert.deepEqual(pgSslOption('postgres://u:p@ep-cool.us-east-1.aws.neon.tech/neondb'), { rejectUnauthorized: false });
  } finally {
    if (prevInsecure === undefined) delete process.env.PGSSL_INSECURE;
    else process.env.PGSSL_INSECURE = prevInsecure;
  }
});

test('deleteUser removes the account, its sessions and friendships; refuses owners of places', async () => {
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', new FakePgPool()));
  const bot = repo.createUser('ClickBot1', 'secret123');
  const keep = repo.createUser('KeepMe1', 'secret123');
  const owner = repo.createUser('PlaceOwner', 'secret123');
  repo.upsertPlace(makePlace('del-p1', owner.id));
  repo.createSession(bot.id);
  repo.state.friendships.push({ id: 'f1', fromUserId: bot.id, toUserId: keep.id, status: 'accepted', createdAt: Date.now() });
  assert.equal(repo.deleteUser(owner.id), false, 'owner of a place must be refused');
  assert.equal(repo.deleteUser(bot.id), true);
  assert.equal(repo.findUserById(bot.id), undefined);
  assert.equal(Object.values(repo.state.sessions).some((s) => s.userId === bot.id), false);
  assert.equal(repo.state.friendships.length, 0);
  assert.equal(repo.deleteUser(bot.id), false, 'already deleted');
  assert.ok(repo.findUserById(keep.id), 'other accounts untouched');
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

test('Password max length (128) is enforced in createUser and verifyPassword to prevent scrypt CPU DoS', async () => {
  const { hashPassword, verifyPassword, MAX_PASSWORD_LENGTH } = await import('./db');
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));

  const longPw = 'a'.repeat(MAX_PASSWORD_LENGTH + 1);
  assert.throws(() => repo.createUser('LongPwUser', longPw), /128/);

  const okPw = 'b'.repeat(MAX_PASSWORD_LENGTH);
  const user = repo.createUser('MaxPwUser', okPw);
  assert.equal(verifyPassword(okPw, user.salt, user.passwordHash), true);
  assert.equal(verifyPassword(longPw, user.salt, user.passwordHash), false);

  const { salt, hash } = hashPassword('shortpw');
  assert.equal(verifyPassword(longPw, salt, hash), false);
});

test('WsRoomHub security: private presence hides roomId, private join_room rejects non-creators, serverId entropy, guest impersonation, MAX_ACTIVE_ROOMS & MAX_WS_PER_IP', async () => {
  const { WsRoomHub, MAX_ACTIVE_ROOMS, MAX_WS_PER_IP } = await import('./rooms');
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const userA = repo.createUser('SecOwner', 'secret123');
  const userB = repo.createUser('SecOther', 'secret123');
  const tokA = repo.createSession(userA.id);
  const tokB = repo.createSession(userB.id);

  const hub = new WsRoomHub(null, repo);
  const makeFakeWs = (remoteAddress?: string) => {
    const sent: unknown[] = [];
    let closedCode: number | undefined;
    const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    const ws = {
      readyState: 1,
      _socket: remoteAddress ? { remoteAddress, setNoDelay: () => {} } : undefined,
      send: (d: unknown) => {
        if (typeof d === 'string') {
          try { sent.push(JSON.parse(d)); } catch { sent.push(d); }
        }
      },
      close: (code?: number) => {
        closedCode = code;
        ws.readyState = 3;
        for (const fn of handlers.close || []) fn();
      },
      terminate: () => { ws.readyState = 3; },
      on: (ev: string, fn: (...args: unknown[]) => void) => {
        (handlers[ev] ||= []).push(fn);
      },
    };
    return { ws, sent, getClosedCode: () => closedCode };
  };

  try {
    const cA = makeFakeWs();
    const cB = makeFakeWs();
    const cGuest = makeFakeWs();
    hub.handleConnection(cA.ws as never);
    hub.handleConnection(cB.ws as never);
    hub.handleConnection(cGuest.ws as never);
    const clients = Array.from((hub as unknown as { clients: Map<string, { username: string }> }).clients.values());
    const handleCtrl = (hub as unknown as { handleControlMessage: (c: unknown, raw: string) => Promise<void> }).handleControlMessage.bind(hub);

    await handleCtrl(clients[0], JSON.stringify({ type: 'auth', token: tokA }));
    await handleCtrl(clients[1], JSON.stringify({ type: 'auth', token: tokB }));

    // Guest trying to impersonate registered or official account gets Guest_ prefix
    await handleCtrl(clients[2], JSON.stringify({ type: 'auth', username: 'Klautthe' }));
    assert.ok(clients[2].username.startsWith('Guest_'), `Expected Guest_ prefix for official name, got ${clients[2].username}`);
    await handleCtrl(clients[2], JSON.stringify({ type: 'auth', username: 'SecOwner' }));
    assert.ok(clients[2].username.startsWith('Guest_'), `Expected Guest_ prefix for registered name, got ${clients[2].username}`);

    // User A creates a private room -> serverId has 12 hex chars (48 bits entropy)
    await handleCtrl(clients[0], JSON.stringify({ type: 'create_room', placeId: 'crossroads', isPrivate: true }));
    const joined = cA.sent.find((m) => (m as { type?: string }).type === 'room_joined') as { serverId: string } | undefined;
    assert.ok(joined && /^wsrv-[0-9a-f]{12}$/.test(joined.serverId), `Expected 12-hex serverId, got ${joined?.serverId}`);

    // Presence for user in private room omits roomId
    const pres = hub.getUserPresence(userA.id);
    assert.equal(pres.status, 'playing');
    assert.equal(pres.roomId, undefined, 'Private room presence must omit roomId');

    // User B cannot join User A's private room via join_room
    cB.sent.length = 0;
    await handleCtrl(clients[1], JSON.stringify({ type: 'join_room', serverId: joined!.serverId }));
    assert.ok(cB.sent.some((m) => (m as { type?: string }).type === 'room_error'), 'join_room into another user private room must fail');
    assert.ok(!cB.sent.some((m) => (m as { type?: string }).type === 'room_joined'));

    // MAX_WS_PER_IP enforces 24 connections per IP
    const ipSockets: Array<ReturnType<typeof makeFakeWs>> = [];
    for (let i = 0; i < MAX_WS_PER_IP; i++) {
      const s = makeFakeWs('203.0.113.9');
      hub.handleConnection(s.ws as never);
      assert.equal(s.getClosedCode(), undefined);
      ipSockets.push(s);
    }
    const overflowSock = makeFakeWs('203.0.113.9');
    hub.handleConnection(overflowSock.ws as never);
    assert.equal(overflowSock.getClosedCode(), 1008, '25th connection from same IP must be rejected with 1008');
    // Closing one frees a slot
    ipSockets[0].ws.close();
    const retrySock = makeFakeWs('203.0.113.9');
    hub.handleConnection(retrySock.ws as never);
    assert.equal(retrySock.getClosedCode(), undefined, 'Connection should succeed after a slot is freed');

    // MAX_ACTIVE_ROOMS enforces 64 rooms cap
    const roomsMap = (hub as unknown as { rooms: Map<string, unknown> }).rooms;
    while (roomsMap.size < MAX_ACTIVE_ROOMS) {
      roomsMap.set(`wsrv-dummy-${roomsMap.size}`, { serverId: `wsrv-dummy-${roomsMap.size}`, placeId: 'crossroads', placeTitle: 'X', serverName: 'X', hostClientId: 'server', maxPlayers: 8, isPrivate: false, members: {}, createdAt: Date.now() });
    }
    cB.sent.length = 0;
    await handleCtrl(clients[1], JSON.stringify({ type: 'create_room', placeId: 'crossroads', isPrivate: false }));
    assert.ok(cB.sent.some((m) => (m as { type?: string }).type === 'room_error'), 'Creating 65th room must fail with room_error');
  } finally {
    hub.dispose();
  }
});

test('ServerGameRoom rate-limits PKT_PING (~5/s) and PKT_AVATAR (~2/s)', async () => {
  const { ServerGameRoom } = await import('./gameRoom');
  const { PKT_PING, PKT_AVATAR, PKT_PONG } = await import('../src/engine/netcode');
  const { defaultAvatar, packAvatarBytes, AVATAR_BYTES } = await import('../src/engine/avatar');
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));

  const sentToClient: Uint8Array[] = [];
  const broadcasts: Uint8Array[] = [];
  const gr = new ServerGameRoom(
    'wsrv-ratelimit-test',
    'crossroads',
    repo,
    {
      sendBinaryToClient: (_cid, data) => sentToClient.push(new Uint8Array(data)),
      broadcastBinaryToRoom: (data) => broadcasts.push(new Uint8Array(data)),
    },
    false
  );
  try {
    gr.addPlayer('c1', 0, null, 'Spammer', defaultAvatar());
    sentToClient.length = 0;
    broadcasts.length = 0;

    // Send 10 PKT_PING packets in rapid succession -> at most 5 PKT_PONG replies
    const pingBuf = Buffer.alloc(9);
    pingBuf[0] = PKT_PING;
    pingBuf.writeDoubleLE(Date.now(), 1);
    for (let i = 0; i < 10; i++) {
      gr.handleClientBinary('c1', pingBuf);
    }
    const pongs = sentToClient.filter((b) => b[0] === PKT_PONG);
    assert.equal(pongs.length, 5, 'PKT_PING must be rate-limited to 5/sec');

    // Send 6 PKT_AVATAR packets in rapid succession -> at most 2 avatar broadcasts
    const avBuf = new Uint8Array(2 + AVATAR_BYTES);
    avBuf[0] = PKT_AVATAR;
    avBuf[1] = 0;
    packAvatarBytes(defaultAvatar(), avBuf, 2);
    for (let i = 0; i < 6; i++) {
      gr.handleClientBinary('c1', avBuf);
    }
    const avBroadcasts = broadcasts.filter((b) => b[0] === PKT_AVATAR);
    assert.equal(avBroadcasts.length, 2, 'PKT_AVATAR must be rate-limited to 2/sec');
  } finally {
    await gr.dispose();
  }
});

test('Economy rebalance: new users start with 20 Tix / 15 R$, loginStreak 0, and claimDailyStipend awards 0 passive Tix', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const user = repo.createUser('RebalNewbie', 'secret123');

  assert.equal(user.tix, 20);
  assert.equal(user.roadbux, 15);
  assert.equal(user.loginStreak, 0);
  assert.equal(user.lastActivePlayDate, '');
  assert.equal(user.dailyEconomy?.activeStreakClaimed, false);

  // Welcome notification mentions active play / daily quests, not passive +15 Daily Tix
  const welcome = repo.state.notifications.find((n) => n.userId === user.id);
  assert.ok(welcome && /Daily Quests/i.test(welcome.text));
  assert.ok(welcome && !/\+15 Daily Tix/i.test(welcome.text));

  // Simulate next-day login: claimDailyStipend must NOT award passive Tix and must keep loginStreak = 0
  user.lastLoginDate = '2020-01-01';
  const awarded = repo.claimDailyStipend(user);
  assert.equal(awarded, false);
  assert.equal(user.tix, 20);
  assert.equal(user.loginStreak, 0);
});

test('Economy rebalance: legacy snapshots missing dailyEconomy, placeDailyVisitors, qualifiedVisits load and round-trip in LocalFileBackend and PostgresBackend', async () => {
  const tmpFile = path.join(os.tmpdir(), `roadblocks-econ-legacy-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    // Write a legacy snapshot with missing placeDailyVisitors and corrupt array test
    const legacyPlace = makePlace('comm-leg-econ', 'u-leg', 'Legacy Econ Place');
    fs.writeFileSync(tmpFile, JSON.stringify({
      users: {},
      sessions: {},
      places: { [legacyPlace.id]: legacyPlace },
      placeDailyVisitors: ['corrupt-array'],
    }));
    const repo1 = await RoadblocksRepository.initWithBackend(new LocalFileBackend(tmpFile));
    assert.deepEqual(repo1.state.placeDailyVisitors, {});
    assert.equal(Array.isArray(repo1.state.placeDailyVisitors), false);
    assert.equal(repo1.state.places[legacyPlace.id]?.qualifiedVisits, undefined);

    // Mutate and persist dailyEconomy, placeDailyVisitors, qualifiedVisits
    const u = repo1.createUser('LocalLegacyU', 'secret123');
    u.dailyEconomy = {
      day: '2026-12-05',
      sessionTix: 40,
      sessionBux: 16,
      exchangedBux: 5,
      creatorVisitBux: 2,
      scriptTix: 3,
      activeStreakClaimed: true,
    };
    repo1.state.places[legacyPlace.id].qualifiedVisits = 5;
    repo1.markPlaceDirty(legacyPlace.id);
    repo1.state.placeDailyVisitors![legacyPlace.id] = { day: '2026-12-05', userIds: [u.id] };
    await repo1.flushNow();

    const repo2 = await RoadblocksRepository.initWithBackend(new LocalFileBackend(tmpFile));
    assert.equal(repo2.state.users[u.id]?.dailyEconomy?.sessionTix, 40);
    assert.equal(repo2.state.users[u.id]?.dailyEconomy?.exchangedBux, 5);
    assert.equal(repo2.state.places[legacyPlace.id]?.qualifiedVisits, 5);
    assert.deepEqual(repo2.state.placeDailyVisitors?.[legacyPlace.id], { day: '2026-12-05', userIds: [u.id] });
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }

  // PostgresBackend legacy normalization + reloadFromBackend + round-trip
  const pool = new FakePgPool();
  const pgPlace = makePlace('comm-pg-econ', 'u-pg', 'PG Econ Place');
  pool.stateRow = { users: {}, sessions: {}, places: { [pgPlace.id]: pgPlace } };
  const pgRepo1 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  assert.deepEqual(pgRepo1.state.placeDailyVisitors, {});

  // Corrupt array on reloadFromBackend normalizes to {}
  pool.stateRow = { ...pool.stateRow, placeDailyVisitors: ['bad'] };
  await pgRepo1.reloadFromBackend();
  assert.deepEqual(pgRepo1.state.placeDailyVisitors, {});
  assert.equal(Array.isArray(pgRepo1.state.placeDailyVisitors), false);

  const pgUser = pgRepo1.createUser('PgLegacyU', 'secret123');
  pgUser.dailyEconomy = {
    day: '2026-12-05',
    sessionTix: 60,
    sessionBux: 24,
    exchangedBux: 10,
    creatorVisitBux: 4,
    scriptTix: 6,
    activeStreakClaimed: true,
  };
  pgRepo1.state.places[pgPlace.id].qualifiedVisits = 10;
  pgRepo1.markPlaceDirty(pgPlace.id);
  pgRepo1.state.placeDailyVisitors![pgPlace.id] = { day: '2026-12-05', userIds: [pgUser.id] };
  await pgRepo1.flushNow();

  const pgRepo2 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  assert.equal(pgRepo2.state.users[pgUser.id]?.dailyEconomy?.sessionBux, 24);
  assert.equal(pgRepo2.state.places[pgPlace.id]?.qualifiedVisits, 10);
  assert.deepEqual(pgRepo2.state.placeDailyVisitors?.[pgPlace.id], { day: '2026-12-05', userIds: [pgUser.id] });
});

test('deletePlace removes placeDailyVisitors entry for the deleted place', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const creator = repo.createUser('VisDelCreator', 'secret123');
  const p1 = makePlace('comm-vis-del', creator.id, 'Delete Me');
  const p2 = makePlace('comm-vis-keep', creator.id, 'Keep Me');
  repo.upsertPlace(p1);
  repo.upsertPlace(p2);

  repo.state.placeDailyVisitors = {
    [p1.id]: { day: '2026-12-05', userIds: ['u-a', 'u-b'] },
    [p2.id]: { day: '2026-12-05', userIds: ['u-c'] },
  };

  assert.equal(repo.deletePlace(p1.id, creator.id), true);
  assert.equal(repo.state.placeDailyVisitors[p1.id], undefined);
  assert.deepEqual(repo.state.placeDailyVisitors[p2.id], { day: '2026-12-05', userIds: ['u-c'] });
});

test('claimDailyStipend migrates pre-deploy Online users without locking out Active Play Streak', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const now = Date.now();
  const today = todayUtcStr(now);
  const yesterday = yesterdayUtcStr(now);

  // Case A: Legacy user logged in yesterday (pre-deploy) -> logs in today -> plays first match today -> advances streak
  const userA = repo.createUser('LegacyYest', 'secret123');
  delete (userA as any).lastActivePlayDate;
  delete (userA as any).dailyEconomy;
  userA.lastLoginDate = yesterday;
  userA.loginStreak = 3;

  assert.equal(repo.claimDailyStipend(userA), false);
  assert.equal(userA.lastLoginDate, today);
  assert.equal(userA.lastActivePlayDate, yesterday);

  const resA = applySessionRewards(userA, { placeId: 'crossroads', kos: 2, wins: 0 }, now);
  assert.equal(resA.ok, true);
  if (!resA.ok) throw new Error('expected ok');
  assert.equal(resA.streakBonus?.awarded, true);
  assert.equal(resA.streakBonus?.streak, 4);
  assert.equal(userA.lastActivePlayDate, today);
  assert.equal(userA.loginStreak, 4);

  // Case B: Legacy user already logged in today pre-deploy -> no double-dip today, but unlocks tomorrow
  const userB = repo.createUser('LegacyToday', 'secret123');
  delete (userB as any).lastActivePlayDate;
  delete (userB as any).dailyEconomy;
  userB.lastLoginDate = today;
  userB.loginStreak = 2;

  assert.equal(repo.claimDailyStipend(userB), false);
  assert.equal(userB.lastActivePlayDate, today);
  assert.equal(userB.dailyEconomy?.activeStreakClaimed, true);

  const resB0 = applySessionRewards(userB, { placeId: 'crossroads', kos: 2, wins: 0 }, now);
  assert.equal(resB0.ok, true);
  if (!resB0.ok) throw new Error('expected ok');
  assert.equal(resB0.streakBonus?.awarded ?? false, false);

  const tomorrowMs = now + 86_400_000;
  const resB1 = applySessionRewards(userB, { placeId: 'crossroads', kos: 2, wins: 0 }, tomorrowMs);
  assert.equal(resB1.ok, true);
  if (!resB1.ok) throw new Error('expected ok');
  assert.equal(resB1.streakBonus?.awarded, true);
  assert.equal(resB1.streakBonus?.streak, 3);
});

test('withEconomyLock flushes pending scheduleSave mutations before reloadFromBackend in Postgres mode', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));

  // createUser triggers scheduleSave() (150ms debounced timer), NOT flushNow()
  const newcomer = repo.createUser('PendingSaveUser', 'secret123');
  newcomer.bio = 'Saved before economy lock';
  repo.scheduleSave();

  // Immediately run withEconomyLock before the 150ms timer fires
  const seen = await repo.withEconomyLock(() => {
    const u = repo.findUserById(newcomer.id);
    return u ? { username: u.username, bio: u.bio } : null;
  });

  assert.deepEqual(seen, { username: 'PendingSaveUser', bio: 'Saved before economy lock' });
  assert.equal(repo.findUserById(newcomer.id)?.bio, 'Saved before economy lock');

  // Verify persisted in Postgres state row
  const repo2 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  assert.equal(repo2.findUserById(newcomer.id)?.bio, 'Saved before economy lock');
});

test('flushPersistence flushes pending repo.scheduleSave mutations to disk immediately', async () => {
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-flush-persist-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-flush-persist-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });

  try {
    const u = srv.repo.createUser('ShutdownFlushU', 'secret123');
    u.bio = 'Must survive shutdown';
    srv.repo.scheduleSave();

    // Flush before the 150ms scheduleSave timer fires
    await srv.flushPersistence();

    const disk = JSON.parse(fs.readFileSync(tmpDb, 'utf8'));
    assert.equal(disk.users[u.id]?.bio, 'Must survive shutdown');
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpDs); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
  }
});

test('Official account login with OFFICIAL_ADMIN_PASSWORD produces a working session, rejected when unset', async () => {
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-official-auth-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-official-auth-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevAdminPw = process.env.OFFICIAL_ADMIN_PASSWORD;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  process.env.OFFICIAL_ADMIN_PASSWORD = 'super-secret-official-pw';
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Roadblocks', password: 'super-secret-official-pw' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = (await loginRes.json()) as any;
    const token = loginData.token as string;
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(token);
    assert.equal(loginData.user.username, 'Roadblocks');
    assert.equal(loginData.user.isOfficial, true);

    // Token works with getUserByToken() and /api/auth/me while OFFICIAL_ADMIN_PASSWORD is set
    assert.equal(srv.repo.getUserByToken(token)?.username, 'Roadblocks');
    const meRes = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.equal(meRes.status, 200);
    const meData = (await meRes.json()) as any;
    assert.equal(meData.user?.username, 'Roadblocks');
    assert.equal(meData.user?.isOfficial, true);

    // Without OFFICIAL_ADMIN_PASSWORD, official sessions are rejected
    delete process.env.OFFICIAL_ADMIN_PASSWORD;
    assert.equal(srv.repo.getUserByToken(token), null);
    const meRejected = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.equal(meRejected.status, 200);
    assert.equal(((await meRejected.json()) as any).user, null);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpDs); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevAdminPw === undefined) delete process.env.OFFICIAL_ADMIN_PASSWORD; else process.env.OFFICIAL_ADMIN_PASSWORD = prevAdminPw;
  }
});

test('LocalFileBackend.load throws on corrupt JSON instead of wiping data file on startup (#4)', async () => {
  const tmpFile = path.join(os.tmpdir(), `rb-corrupt-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  const corruptContent = '{"users": {BROKEN JSON';
  fs.writeFileSync(tmpFile, corruptContent, 'utf8');
  try {
    const backend = new LocalFileBackend(tmpFile);
    await assert.rejects(() => backend.load(), /Failed to load Roadblocks database file/);
    await assert.rejects(() => RoadblocksRepository.initWithBackend(backend), /Failed to load Roadblocks database file/);
    // File on disk must remain untouched (not overwritten with empty initial state)
    assert.equal(fs.readFileSync(tmpFile, 'utf8'), corruptContent);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
});

test('ROADBLOCKS_SINGLE_INSTANCE=1 skips reloadFromBackend inside withEconomyLock so in-memory state is never overwritten (#3)', async () => {
  const prevSingle = process.env.ROADBLOCKS_SINGLE_INSTANCE;
  process.env.ROADBLOCKS_SINGLE_INSTANCE = '1';
  try {
    const pool = new FakePgPool();
    const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
    const user = repo.createUser('SingleInstUser', 'secret123');
    await repo.flushNow();

    // Mutate in-memory state AND inject a stale snapshot into Postgres directly
    user.bio = 'Fresh In-Memory Bio';
    if (pool.stateRow && pool.stateRow.users && typeof pool.stateRow.users === 'object') {
      const staleUsers = JSON.parse(JSON.stringify(pool.stateRow.users));
      staleUsers[user.id].bio = 'Stale DB Bio';
      pool.stateRow = { ...pool.stateRow, users: staleUsers };
    }

    const seenBio = await repo.withEconomyLock(() => {
      return repo.findUserById(user.id)?.bio;
    });
    assert.equal(seenBio, 'Fresh In-Memory Bio', 'single-instance withEconomyLock must not overwrite in-memory state via reloadFromBackend');
  } finally {
    if (prevSingle === undefined) delete process.env.ROADBLOCKS_SINGLE_INSTANCE;
    else process.env.ROADBLOCKS_SINGLE_INSTANCE = prevSingle;
  }
});

test('reloadFromBackend flushes dirty state before loading from Postgres so unsaved mutations are not wiped (#3)', async () => {
  const pool = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const user = repo.createUser('DirtyReloadUser', 'secret123');
  user.bio = 'Unsaved bio before reload';
  repo.scheduleSave();
  assert.equal(repo.isDirty(), true);

  await repo.reloadFromBackend();
  assert.equal(repo.findUserById(user.id)?.bio, 'Unsaved bio before reload');
});

test('Serverless Postgres mode awaits flushNow COMMIT before sending HTTP response and returns 500 on save failure (#15)', async () => {
  const { startServer } = await import('./index');
  const prevSingle = process.env.ROADBLOCKS_SINGLE_INSTANCE;
  delete process.env.ROADBLOCKS_SINGLE_INSTANCE;

  const pool = new FakePgPool();
  let commitDelayMs = 60;
  let failNextStateSave = false;
  let committedBio: string | null = null;
  const origQuery = pool.query.bind(pool);
  pool.query = async (sql: string, params?: unknown[]) => {
    const trimmed = sql.trim();
    if (trimmed.startsWith('INSERT INTO roadblocks_state')) {
      if (commitDelayMs > 0) await new Promise((r) => setTimeout(r, commitDelayMs));
      if (failNextStateSave) {
        failNextStateSave = false;
        throw new Error('Simulated Postgres write error');
      }
      const parsed = JSON.parse(String(params?.[0] ?? '{}'));
      const anyUser = Object.values(parsed.users || {}).find((u: any) => u.username === 'ServerlessPgUser') as any;
      if (anyUser) committedBio = anyUser.bio;
    }
    return origQuery(sql, params);
  };

  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const user = repo.createUser('ServerlessPgUser', 'secret123');
  const token = repo.createSession(user.id);
  await repo.flushNow();

  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true, repo });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    // 1. Mutation must not return HTTP 200 until Postgres COMMIT has completed
    const patchRes = await fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bio: 'Committed before response!' }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(committedBio, 'Committed before response!', 'Postgres COMMIT must complete before HTTP response returns');

    // 2. If Postgres flush fails, server must return HTTP 500 instead of false 200
    commitDelayMs = 0;
    failNextStateSave = true;
    const failRes = await fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bio: 'Should fail with 500' }),
    });
    assert.equal(failRes.status, 500);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    if (prevSingle === undefined) delete process.env.ROADBLOCKS_SINGLE_INSTANCE;
    else process.env.ROADBLOCKS_SINGLE_INSTANCE = prevSingle;
  }
});

test('neon-function readBoundedBody enforces 16MB proxy cap and source guards verified sessions & bootPromise reset (#1, #17, #21)', async () => {
  const { readBoundedBody, MAX_PROXY_BODY_BYTES } = await import('./neon-function');
  assert.equal(MAX_PROXY_BODY_BYTES, 16 * 1024 * 1024);

  // Content-Length header exceeding cap is rejected immediately
  const reqByHeader = new Request('http://localhost/api/test', {
    method: 'POST',
    headers: { 'content-length': String(MAX_PROXY_BODY_BYTES + 1) },
    body: 'tiny',
  });
  assert.equal((await readBoundedBody(reqByHeader, MAX_PROXY_BODY_BYTES)).ok, false);

  // Streamed body exceeding cap without content-length is rejected
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(64));
      controller.enqueue(new Uint8Array(64));
      controller.close();
    },
  });
  const reqByStream = new Request('http://localhost/api/test', {
    method: 'POST',
    body: oversizedStream,
    duplex: 'half',
  } as RequestInit);
  assert.equal((await readBoundedBody(reqByStream, 100)).ok, false);

  // Valid body within cap succeeds
  const okReq = new Request('http://localhost/api/test', { method: 'POST', body: 'hello' });
  const okRes = await readBoundedBody(okReq, 100);
  assert.equal(okRes.ok, true);
  if (okRes.ok) assert.equal(Buffer.from(okRes.body).toString('utf8'), 'hello');

  // Verify neon-function.ts enforces requireVerifiedSession: true and resets bootPromise on failure
  const neonSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/neon-function.ts'), 'utf8');
  assert.match(neonSrc, /requireVerifiedSession:\s*true/);
  assert.match(neonSrc, /bootPromise\s*=\s*null/);
});

test('Bloco 2 #1/#3/#4/#6: vehicles motor+driveRole, private inviteCode/friends, real hostName, password/block/deletes/global DataStore', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-bloco2-'));
  const dbPath = path.join(tmpDir, 'roadblocks.json');
  const dsPath = path.join(tmpDir, 'datastore.json');
  const prevDbPath = process.env.ROADBLOCKS_DB_PATH;
  const prevDsPath = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevOfficialPw = process.env.OFFICIAL_ADMIN_PASSWORD;
  process.env.ROADBLOCKS_DB_PATH = dbPath;
  process.env.ROADBLOCKS_DATASTORE_PATH = dsPath;
  process.env.OFFICIAL_ADMIN_PASSWORD = 'bloco2-official-pw';
  delete process.env.DATABASE_URL;

  const { startServer } = await import('./index');
  const { WebSocket } = await import('ws');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: true, disableRateLimit: true });
  const baseUrl = `http://127.0.0.1:${srv.port}`;
  const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;

  const reqJson = async (method: string, urlPath: string, opts?: { token?: string; body?: unknown }) => {
    const headers: Record<string, string> = {};
    if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await r.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data };
  };

  const openWs = (token?: string): Promise<{ ws: InstanceType<typeof WebSocket>; nextJson: (pred: (m: any) => boolean) => Promise<any> }> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const queue: any[] = [];
      const waiters: Array<{ pred: (m: any) => boolean; res: (m: any) => void }> = [];
      ws.on('message', (raw, isBinary) => {
        if (isBinary) return;
        let m: any;
        try { m = JSON.parse(raw.toString('utf8')); } catch { return; }
        const idx = waiters.findIndex((w) => w.pred(m));
        if (idx >= 0) {
          const w = waiters.splice(idx, 1)[0];
          w.res(m);
        } else {
          queue.push(m);
        }
      });
      const nextJson = (pred: (m: any) => boolean) =>
        new Promise<any>((res, rej) => {
          const idx = queue.findIndex(pred);
          if (idx >= 0) { res(queue.splice(idx, 1)[0]); return; }
          const t = setTimeout(() => rej(new Error('WS json timeout')), 3000);
          waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
        });
      ws.once('error', reject);
      ws.once('open', async () => {
        if (token) {
          ws.send(JSON.stringify({ type: 'auth', token }));
          await nextJson((m) => m.type === 'auth_ok');
        }
        resolve({ ws, nextJson });
      });
    });

  const sockets: Array<InstanceType<typeof WebSocket>> = [];
  try {
    const alice = (await reqJson('POST', '/api/auth/signup', { body: { username: 'B2Alice', password: 'password123' } })).data;
    const bob = (await reqJson('POST', '/api/auth/signup', { body: { username: 'B2Bob', password: 'password123' } })).data;
    const carol = (await reqJson('POST', '/api/auth/signup', { body: { username: 'B2Carol', password: 'password123' } })).data;

    // #1: Vehicle joints ('motor' + driveRole) preserved on POST /api/places
    const pubRes = await reqJson('POST', '/api/places', {
      token: alice.token,
      body: {
        title: 'Vehicle Garage',
        genre: 'Social',
        copyLocked: false,
        bricks: [
          { x: 0, y: 1, z: 0, sx: 4, sy: 1, sz: 6, colorIdx: 0, mat: 0, flags: 0 },
          { x: -2, y: 1, z: 2, sx: 1, sy: 1, sz: 1, colorIdx: 1, mat: 0, flags: 0 },
        ],
        joints: [
          {
            id: 'wheel-fl',
            type: 'motor',
            brickA: 0,
            brickB: 1,
            axis: [1, 0, 0],
            motorSpeed: 12,
            motorMaxTorque: 5000,
            driveRole: 'drive_steer',
            invertDrive: true,
            maxSteerAngle: 0.6,
          },
          {
            type: 'motor',
            brickA: 0,
            brickB: 1,
            driveRole: 'invalid_role',
          },
        ],
      },
    });
    assert.equal(pubRes.status, 201);
    const placeId = pubRes.data.place.id;
    assert.equal(pubRes.data.place.joints.length, 2);
    assert.equal(pubRes.data.place.joints[0].type, 'motor');
    assert.equal(pubRes.data.place.joints[0].driveRole, 'drive_steer');
    assert.equal(pubRes.data.place.joints[0].motorMaxTorque, 5000);
    assert.equal(pubRes.data.place.joints[0].invertDrive, true);
    assert.equal(pubRes.data.place.joints[0].maxSteerAngle, 0.6);
    assert.equal(pubRes.data.place.joints[1].type, 'motor');
    assert.equal(pubRes.data.place.joints[1].driveRole, undefined);

    // #6-a: Cancel outgoing friend request
    const fr1 = await reqJson('POST', '/api/friends/request', { token: alice.token, body: { username: 'B2Bob' } });
    assert.equal(fr1.status, 201);
    const cancelRes = await reqJson('DELETE', `/api/friends/requests/${bob.user.id}`, { token: alice.token });
    assert.equal(cancelRes.status, 200);
    assert.equal((await reqJson('DELETE', `/api/friends/requests/${bob.user.id}`, { token: alice.token })).status, 404);

    // Re-send & accept friendship between Alice and Bob for private room test
    const fr2 = await reqJson('POST', '/api/friends/request', { token: alice.token, body: { username: 'B2Bob' } });
    assert.equal(fr2.status, 201);
    assert.equal(
      (await reqJson('POST', '/api/friends/respond', { token: bob.token, body: { requestId: fr2.data.requestId, action: 'accept' } })).status,
      200
    );

    // #3 & #4: Authoritative room hostName + private room inviteCode & accepted friend access
    const wsAlice = await openWs(alice.token);
    const wsBob = await openWs(bob.token);
    const wsCarol = await openWs(carol.token);
    sockets.push(wsAlice.ws, wsBob.ws, wsCarol.ws);

    // Public room -> hostName resolves to 'B2Alice' (not 'Host')
    wsAlice.ws.send(JSON.stringify({ type: 'create_room', placeId, serverName: 'Public Track', isPrivate: false }));
    const pubJoined = await wsAlice.nextJson((m) => m.type === 'room_joined');
    assert.equal(pubJoined.inviteCode, undefined);
    const publicList = srv.hub.getPublicServers();
    const pubSrv = publicList.find((s) => s.serverId === pubJoined.serverId);
    assert.ok(pubSrv);
    assert.equal(pubSrv!.hostName, 'B2Alice');
    assert.equal('inviteCode' in (pubSrv as any), false);

    wsAlice.ws.send(JSON.stringify({ type: 'leave_room' }));
    await new Promise((r) => setTimeout(r, 30));
    // Private room -> creator gets inviteCode, public list never leaks it
    const wsAlicePriv = await openWs(alice.token);
    sockets.push(wsAlicePriv.ws);
    wsAlicePriv.ws.send(JSON.stringify({ type: 'create_room', placeId, serverName: 'Private Track', isPrivate: true }));
    const privJoined = await wsAlicePriv.nextJson((m) => m.type === 'room_joined');
    assert.equal(typeof privJoined.inviteCode, 'string');
    assert.ok(privJoined.inviteCode.length >= 8);
    assert.equal(srv.hub.getPublicServers().some((s) => s.serverId === privJoined.serverId), false);
    assert.equal(srv.hub.getUserPresence(alice.user.id).roomId, undefined);

    // Stranger Carol without inviteCode -> rejected
    wsCarol.ws.send(JSON.stringify({ type: 'join_room', serverId: privJoined.serverId }));
    const carolDenied = await wsCarol.nextJson((m) => m.type === 'room_error');
    assert.match(String(carolDenied.error), /private/i);

    // Stranger Carol with wrong inviteCode -> rejected
    wsCarol.ws.send(JSON.stringify({ type: 'join_room', serverId: privJoined.serverId, inviteCode: 'wrongcode123' }));
    const carolWrong = await wsCarol.nextJson((m) => m.type === 'room_error');
    assert.match(String(carolWrong.error), /private/i);

    // Accepted friend Bob without inviteCode -> allowed!
    wsBob.ws.send(JSON.stringify({ type: 'join_room', serverId: privJoined.serverId }));
    const bobJoined = await wsBob.nextJson((m) => m.type === 'room_joined');
    assert.equal(bobJoined.serverId, privJoined.serverId);
    assert.equal(bobJoined.inviteCode, privJoined.inviteCode);

    // Stranger Carol WITH valid inviteCode -> allowed!
    wsCarol.ws.send(JSON.stringify({ type: 'join_room', serverId: privJoined.serverId, inviteCode: privJoined.inviteCode }));
    const carolJoined = await wsCarol.nextJson((m) => m.type === 'room_joined');
    assert.equal(carolJoined.serverId, privJoined.serverId);
    assert.equal(carolJoined.inviteCode, privJoined.inviteCode);

    // #6-b: Delete own PM, place guestbook comment, catalog item comment, feed post (with 403 non-owner checks)
    const pmRes = await reqJson('POST', '/api/messages', { token: alice.token, body: { toUsername: 'B2Bob', subject: 'Hi', body: 'Hello Bob' } });
    assert.equal(pmRes.status, 201);
    assert.equal((await reqJson('DELETE', `/api/messages/${pmRes.data.message.id}`, { token: carol.token })).status, 403);
    assert.equal((await reqJson('DELETE', `/api/messages/${pmRes.data.message.id}`, { token: alice.token })).status, 200);

    const gbRes = await reqJson('POST', `/api/places/${placeId}/guestbook`, { token: alice.token, body: { text: 'Nice garage' } });
    assert.equal(gbRes.status, 201);
    assert.equal((await reqJson('DELETE', `/api/places/${placeId}/guestbook/${gbRes.data.comment.id}`, { token: bob.token })).status, 403);
    assert.equal((await reqJson('DELETE', `/api/places/${placeId}/guestbook/${gbRes.data.comment.id}`, { token: alice.token })).status, 200);

    const icRes = await reqJson('POST', '/api/catalog/hat:1/comments', { token: alice.token, body: { text: 'Classic hat' } });
    assert.equal(icRes.status, 201);
    assert.equal((await reqJson('DELETE', `/api/catalog/hat:1/comments/${icRes.data.comment.id}`, { token: bob.token })).status, 403);
    assert.equal((await reqJson('DELETE', `/api/catalog/hat:1/comments/${icRes.data.comment.id}`, { token: alice.token })).status, 200);

    const feedRes = await reqJson('POST', '/api/feed', { token: alice.token, body: { text: 'Building cars!' } });
    assert.equal(feedRes.status, 201);
    assert.equal((await reqJson('DELETE', `/api/feed/${feedRes.data.post.id}`, { token: bob.token })).status, 403);
    assert.equal((await reqJson('DELETE', `/api/feed/${feedRes.data.post.id}`, { token: alice.token })).status, 200);

    // #6-c: Block / unblock user (filters PMs & friend requests, never leaks in public summary)
    const preBlockPm = await reqJson('POST', '/api/messages', { token: bob.token, body: { toUsername: 'B2Alice', subject: 'Before', body: 'Before block' } });
    assert.equal(preBlockPm.status, 201);
    const blockRes = await reqJson('POST', '/api/me/blocked', { token: alice.token, body: { username: 'B2Bob' } });
    assert.equal(blockRes.status, 200);
    assert.deepEqual(blockRes.data.blockedUserIds, [bob.user.id]);
    // Public profile must never leak blockedUsers
    const pubAlice = await reqJson('GET', '/api/users/B2Alice');
    assert.equal('blockedUsers' in pubAlice.data.user, false);
    // Blocked sender's prior PM hidden from Alice's inbox
    const aliceMsgs = await reqJson('GET', '/api/messages', { token: alice.token });
    assert.equal(aliceMsgs.data.inbox.some((m: any) => m.id === preBlockPm.data.message.id), false);
    // Blocked PM & friend request rejected with 403
    assert.equal((await reqJson('POST', '/api/messages', { token: bob.token, body: { toUsername: 'B2Alice', subject: 'Blocked', body: 'Ping' } })).status, 403);
    assert.equal((await reqJson('POST', '/api/friends/request', { token: bob.token, body: { username: 'B2Alice' } })).status, 403);
    // Unblock restores ability to send friend request
    const unblockRes = await reqJson('DELETE', `/api/me/blocked/${bob.user.id}`, { token: alice.token });
    assert.equal(unblockRes.status, 200);
    assert.deepEqual(unblockRes.data.blockedUserIds, []);
    assert.equal((await reqJson('POST', '/api/friends/request', { token: bob.token, body: { username: 'B2Alice' } })).status, 201);

    // #6-d: Change password (128-char cap, wrong current password 403, revokeOtherSessions)
    const aliceSecondLogin = await reqJson('POST', '/api/auth/login', { body: { username: 'B2Alice', password: 'password123' } });
    assert.equal(aliceSecondLogin.status, 200);
    assert.equal(
      (await reqJson('POST', '/api/auth/password', { token: alice.token, body: { currentPassword: 'wrong', newPassword: 'newpassword456' } })).status,
      403
    );
    assert.equal(
      (await reqJson('POST', '/api/auth/password', { token: alice.token, body: { currentPassword: 'password123', newPassword: 'a'.repeat(129) } })).status,
      400
    );
    const pwRes = await reqJson('POST', '/api/auth/password', {
      token: alice.token,
      body: { currentPassword: 'password123', newPassword: 'newpassword456', revokeOtherSessions: true },
    });
    assert.equal(pwRes.status, 200);
    assert.equal(pwRes.data.revokedSessions, 1);
    // Current session still works, second session revoked
    assert.equal((await reqJson('GET', '/api/auth/me', { token: alice.token })).data.user.username, 'B2Alice');
    assert.equal((await reqJson('GET', '/api/auth/me', { token: aliceSecondLogin.data.token })).data.user, null);
    // Old password fails, new password works
    assert.equal((await reqJson('POST', '/api/auth/login', { body: { username: 'B2Alice', password: 'password123' } })).status, 401);
    assert.equal((await reqJson('POST', '/api/auth/login', { body: { username: 'B2Alice', password: 'newpassword456' } })).status, 200);

    // #6-e: Global DataStore PUT/DELETE + hub.invalidatePlaceDataStore
    const invalidated: Array<{ placeId: string; opts: any }> = [];
    const origInvalidate = srv.hub.invalidatePlaceDataStore.bind(srv.hub);
    srv.hub.invalidatePlaceDataStore = (pid: string, opts: any) => {
      invalidated.push({ placeId: pid, opts });
      origInvalidate(pid, opts);
    };
    assert.equal((await reqJson('PUT', `/api/places/${placeId}/datastore/global`, { token: bob.token, body: { key: 'season', value: 2 } })).status, 403);
    const putGlob = await reqJson('PUT', `/api/places/${placeId}/datastore/global`, { token: alice.token, body: { key: 'season', value: 2 } });
    assert.equal(putGlob.status, 200);
    const dsAfterPut = await reqJson('GET', `/api/places/${placeId}/datastore`, { token: alice.token });
    assert.equal(dsAfterPut.data.globals.season, 2);
    assert.deepEqual(invalidated[0], { placeId, opts: { globalKey: 'season', globalVal: 2 } });

    const delGlob = await reqJson('DELETE', `/api/places/${placeId}/datastore/global/season`, { token: alice.token });
    assert.equal(delGlob.status, 200);
    const dsAfterDel = await reqJson('GET', `/api/places/${placeId}/datastore`, { token: alice.token });
    assert.equal('season' in dsAfterDel.data.globals, false);
    assert.deepEqual(invalidated[1], { placeId, opts: { globalKey: 'season', globalVal: null } });
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* ignore */ } }
    srv.hub.dispose();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    if (prevDbPath === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDbPath;
    if (prevDsPath === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDsPath;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDbUrl;
    if (prevOfficialPw === undefined) delete process.env.OFFICIAL_ADMIN_PASSWORD; else process.env.OFFICIAL_ADMIN_PASSWORD = prevOfficialPw;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Block 1 #1/#2/#3: client abort during reloadFromBackend does not deadlock, reload error aborts mutation without overwrite, and flushNow is single-flight', async () => {
  const pool = new FakePgPool();
  const backend = new PostgresBackend('postgres://fake', pool);
  const repo = await RoadblocksRepository.initWithBackend(backend);

  // #3: flushNow serializes concurrent calls (single-flight)
  let activeSaves = 0;
  let maxConcurrentSaves = 0;
  const origSave = backend.save.bind(backend);
  backend.save = async (state, opts) => {
    activeSaves++;
    maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
    await new Promise((r) => setTimeout(r, 25));
    try {
      await origSave(state, opts);
    } finally {
      activeSaves--;
    }
  };
  await Promise.all([repo.flushNow(), repo.flushNow(), repo.flushNow()]);
  assert.equal(maxConcurrentSaves, 1, 'flushNow must serialize concurrent backend.save calls');
  backend.save = origSave;

  // #2: reloadFromBackend({ throwOnError: true }) propagates backend.load failure
  const origLoad = backend.load.bind(backend);
  backend.load = async () => {
    throw new Error('simulated PG load outage');
  };
  await assert.rejects(() => repo.reloadFromBackend({ throwOnError: true }), /simulated PG load outage/);
  backend.load = origLoad;

  // #1 & #2 & #3 HTTP middleware tests with Postgres repo
  const prevSingle = process.env.ROADBLOCKS_SINGLE_INSTANCE;
  delete process.env.ROADBLOCKS_SINGLE_INSTANCE;
  const { startServer } = await import('./index');
  const srv = await startServer(0, { repo, attachWs: false, disableRateLimit: true });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    // Create a user first
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'AbortTestUser', password: 'password123' }),
    });
    assert.equal(signup.status, 201);
    const { token } = (await signup.json()) as { token: string };

    // #1: Abort a mutation while reloadFromBackend is awaiting -> must not throw TDZ or deadlock mutationQueue
    let releaseSlowLoad!: () => void;
    const slowLoadStarted = new Promise<void>((r) => {
      const origReload = repo.reloadFromBackend.bind(repo);
      repo.reloadFromBackend = async (opts) => {
        r();
        await new Promise<void>((res) => { releaseSlowLoad = res; });
        repo.reloadFromBackend = origReload;
        return origReload(opts);
      };
    });
    const ac = new AbortController();
    const abortedReq = fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bio: 'Aborted' }),
      signal: ac.signal,
    }).catch(() => null);
    await slowLoadStarted;
    ac.abort();
    await new Promise((r) => setTimeout(r, 30));
    releaseSlowLoad();
    await abortedReq;

    // Subsequent mutation must complete promptly (proves mutationQueue did NOT deadlock)
    const afterAbort = await fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bio: 'AfterAbortOK' }),
    });
    assert.equal(afterAbort.status, 200);
    const afterBody = (await afterAbort.json()) as { user: { bio: string } };
    assert.equal(afterBody.user.bio, 'AfterAbortOK');

    // #2: Backend load error on mutation returns 500 and NEVER calls backend.save
    let savesDuringFailedReload = 0;
    const origSave2 = backend.save.bind(backend);
    const origLoad2 = backend.load.bind(backend);
    backend.save = async (s, o) => {
      savesDuringFailedReload++;
      return origSave2(s, o);
    };
    backend.load = async () => {
      throw new Error('pg read failure');
    };
    const failedMut = await fetch(`${base}/api/me/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bio: 'ShouldNotOverwrite' }),
    });
    assert.equal(failedMut.status, 500);
    assert.equal(savesDuringFailedReload, 0, 'failed reloadFromBackend must not save stale state to Postgres');
    backend.save = origSave2;
    backend.load = origLoad2;

    // #3: GET /api/auth/me runs under mutation lock in Postgres multi-instance mode
    const meRes = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meRes.status, 200);

    // #3: Expired session in getUserByToken does not dirty state outside mutation lock in Postgres multi-instance mode
    repo.state.sessions['expired-tok-test'] = {
      token: 'expired-tok-test',
      userId: 'u-nonexistent',
      createdAt: Date.now() - 10_000,
      expiresAt: Date.now() - 1000,
    };
    await repo.flushNow();
    assert.equal(repo.isDirty(), false);
    assert.equal(repo.getUserByToken('expired-tok-test'), null);
    assert.equal(repo.isDirty(), false, 'expired session check outside lock in Postgres multi-instance must not dirty snapshot');
  } finally {
    if (prevSingle === undefined) delete process.env.ROADBLOCKS_SINGLE_INSTANCE;
    else process.env.ROADBLOCKS_SINGLE_INSTANCE = prevSingle;
    srv.hub.dispose(); await new Promise<void>((r) => srv.httpServer.close(() => r()));
  }
});

test('Block 1 #11: deleteUser clears resalePriceBux on limitedInstances, cancels pending trades, and removes blockedUsers references', async () => {
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', new FakePgPool()));
  const victim = repo.createUser('DelVictim1', 'secret123');
  const peer = repo.createUser('DelPeer1', 'secret123');
  peer.blockedUsers = [victim.id, 'other-id'];
  repo.state.limitedInstances = {
    'inst-del-1': {
      id: 'inst-del-1',
      itemKey: 'hat:1',
      serial: 1,
      ownerId: victim.id,
      acquiredAt: Date.now(),
      resalePriceBux: 250,
      listedAt: Date.now(),
    },
  };
  repo.state.trades = {
    'tr-del-1': {
      id: 'tr-del-1',
      fromUserId: victim.id,
      toUserId: peer.id,
      offerInstanceIds: ['inst-del-1'],
      offerBux: 0,
      requestInstanceIds: [],
      requestBux: 10,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    },
  };
  assert.equal(repo.deleteUser(victim.id), true);
  assert.equal(repo.state.limitedInstances['inst-del-1'].resalePriceBux, null);
  assert.equal(repo.state.limitedInstances['inst-del-1'].listedAt, null);
  assert.equal(repo.state.trades['tr-del-1'].status, 'cancelled');
  assert.deepEqual(peer.blockedUsers, ['other-id']);
});

test('Block 1 #6: NeonWsAdapter enforces 64 KB maxPayload and extractClientIpFromRequest extracts client IP', async () => {
  const { NeonWsAdapter, MAX_WS_PAYLOAD_BYTES, extractClientIpFromRequest } = await import('./neon-function');
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  let closedCode: number | undefined;
  let closedReason: string | undefined;
  const fakeSock = {
    readyState: 1,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    send() {},
    close(code?: number, reason?: string) {
      closedCode = code;
      closedReason = reason;
    },
  };
  const adapter = new NeonWsAdapter(fakeSock as unknown as globalThis.WebSocket);
  let received = 0;
  adapter.on('message', () => { received++; });

  // Oversized string (> 64 KB) must close with 1009 without emitting 'message'
  const bigStr = 'x'.repeat(MAX_WS_PAYLOAD_BYTES + 10);
  for (const fn of listeners.get('message') ?? []) fn({ data: bigStr });
  assert.equal(received, 0, 'oversized WS payload must not emit message');
  assert.equal(closedCode, 1009);
  assert.equal(closedReason, 'Message too big');
  adapter.close();

  // IP extraction: cf-connecting-ip takes precedence, and X-Forwarded-For uses rightmost (proxy-appended) IP
  const req1 = new Request('https://example.com/ws', { headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' } });
  assert.equal(extractClientIpFromRequest(req1), '10.0.0.1');
  const req2 = new Request('https://example.com/ws', { headers: { 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.5, 10.0.0.1' } });
  assert.equal(extractClientIpFromRequest(req2), '198.51.100.7');
});

test('Block 1 #14: POST /api/places filters NaN from tools and defaults invalid customTools.gravityScale to 0.3', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-place-sanitize-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-place-sanitize-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  delete process.env.DATABASE_URL;
  const { startServer } = await import('./index');
  const srv = await startServer(0, { attachWs: false, disableRateLimit: true });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const su = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ToolSanitizer', password: 'password123' }),
    });
    const { token } = (await su.json()) as { token: string };
    const pub = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: 'Sanitize Test',
        bricks: [{ x: 0, y: 1, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 1, mat: 0, flags: 1 }],
        tools: ['bad', null, '', 2, 999, 1],
        customTools: [
          { name: 'Ray', kind: 'projectile', gravityScale: undefined },
          { name: 'NullG', kind: 'projectile', gravityScale: null },
          { name: 'Drop', kind: 'projectile', gravityScale: 0 },
        ],
      }),
    });
    assert.equal(pub.status, 201);
    const { place } = (await pub.json()) as { place: { tools: number[]; customTools: Array<{ gravityScale: number }> } };
    assert.deepEqual(place.tools, [2, 1]);
    assert.equal(place.customTools[0].gravityScale, 0.3, 'undefined/NaN gravityScale must default to 0.3');
    assert.equal(place.customTools[1].gravityScale, 0.3, 'null gravityScale must default to 0.3');
    assert.equal(place.customTools[2].gravityScale, 0, 'explicit 0 gravityScale must be preserved');
  } finally {
    srv.hub.dispose(); await new Promise<void>((r) => srv.httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`, tmpDs]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 1 #20: scripts/host-pc.mjs includes data/roadblocks-datastore.json in backupDatabase', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'host-pc.mjs'), 'utf8');
  assert.ok(src.includes("roadblocks-datastore.json"), 'host-pc.mjs must reference roadblocks-datastore.json');
  assert.ok(src.includes("backupFileWithRetention(DATASTORE_FILE"), 'backupDatabase must back up DATASTORE_FILE');
});

test('Block 1 Audit #1/#2: reloadFromBackend serializes with mutationLock and Postgres advisory lock prevents cross-isolate double-spend', async () => {
  // #1: Concurrent reloadFromBackend() called outside mutationLock must wait for in-flight withEconomyLock and never wipe mutations
  const pool1 = new FakePgPool();
  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool1));
  const u = repo.createUser('LockSerialUser', 'password123');
  u.roadbux = 100;
  await repo.flushNow();

  let releaseInFlight!: () => void;
  const inFlightStarted = new Promise<void>((r) => {
    void repo.withEconomyLock(async () => {
      r();
      await new Promise<void>((res) => { releaseInFlight = res; });
      const cur = repo.findUserById(u.id)!;
      cur.roadbux = 250;
      repo.markPlaceDirty('nonexistent-marker');
    });
  });
  await inFlightStarted;

  let reloadFinished = false;
  const reloadPromise = repo.reloadFromBackend().then(() => { reloadFinished = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reloadFinished, false, 'reloadFromBackend must wait for in-flight mutationLock');
  releaseInFlight();
  await reloadPromise;
  assert.equal(repo.findUserById(u.id)?.roadbux, 250, 'reloadFromBackend must not overwrite in-flight mutation');

  // #2: Cross-isolate advisory lock prevents lost updates and double-spend across two repositories sharing one Postgres pool
  let lockQueue = Promise.resolve();
  const sharedPool = new FakePgPool();
  const connectablePool = {
    query: (sql: string, params?: unknown[]) => sharedPool.query(sql, params),
    connect: async () => {
      let releaseAdvisory: (() => void) | null = null;
      return {
        query: async (sql: string, params?: unknown[]) => {
          const q = sql.replace(/\s+/g, ' ').trim();
          if (q.startsWith('SELECT pg_advisory_xact_lock')) {
            let unlock!: () => void;
            const prev = lockQueue;
            lockQueue = new Promise<void>((r) => { unlock = r; });
            await prev;
            releaseAdvisory = unlock;
            return { rows: [] };
          }
          if (q === 'COMMIT' || q === 'ROLLBACK') {
            const res = await sharedPool.query(sql, params);
            if (releaseAdvisory) { const fn = releaseAdvisory; releaseAdvisory = null; fn(); }
            return res;
          }
          return sharedPool.query(sql, params);
        },
        release: () => {
          if (releaseAdvisory) { const fn = releaseAdvisory; releaseAdvisory = null; fn(); }
        },
      };
    },
  };

  const isoA = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', connectablePool));
  const buyer = isoA.createUser('CrossIsoBuyer', 'password123');
  buyer.roadbux = 100;
  await isoA.flushNow();

  const isoB = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', connectablePool));

  const tryDebit80 = (r: RoadblocksRepository) =>
    r.withEconomyLock(async () => {
      const rec = r.findUserById(buyer.id)!;
      await new Promise((res) => setTimeout(res, 15));
      if (rec.roadbux < 80) return false;
      rec.roadbux -= 80;
      return true;
    });

  const [resA, resB] = await Promise.all([tryDebit80(isoA), tryDebit80(isoB)]);
  assert.equal(Number(resA) + Number(resB), 1, 'exactly one isolate may spend 80 from a 100 R$ balance (no double-spend)');
  await isoA.reloadFromBackend();
  assert.equal(isoA.findUserById(buyer.id)?.roadbux, 20, 'final persisted balance must be 20 R$');
});

test('Block 1 Audit #4/#8: NeonWsAdapter handles pre-open error without throwing and WsRoomHub uses rightmost XFF / cf-connecting-ip for MAX_WS_PER_IP', async () => {
  const { NeonWsAdapter } = await import('./neon-function');
  const { WsRoomHub } = await import('./rooms');
  const { EventEmitter } = await import('node:events');

  // #8: Pre-open error on NeonWsAdapter must NOT throw unhandled EventEmitter error
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const fakeSock = {
    readyState: 0,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    send() {},
    close() {},
  };
  const adapter = new NeonWsAdapter(fakeSock as unknown as globalThis.WebSocket);
  assert.doesNotThrow(() => {
    for (const fn of listeners.get('error') ?? []) fn(new Error('pre-open socket reset'));
  });
  adapter.close();

  // #4: Spoofed leftmost X-Forwarded-For IP cannot bypass MAX_WS_PER_IP when TRUST_PROXY=1
  const prevTrust = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '1';
  const repo = await RoadblocksRepository.initWithBackend(new LocalFileBackend(path.join(os.tmpdir(), `rb-ip-xff-${Date.now()}.json`)));
  const hub = new WsRoomHub(null, repo);
  const sockets: Array<InstanceType<typeof EventEmitter> & { readyState: number; closedCode?: number; send: () => void; close: (c?: number) => void; terminate: () => void }> = [];
  try {
    for (let i = 0; i < 26; i++) {
      const ee = new EventEmitter();
      const ws = Object.assign(ee, {
        readyState: 1,
        closedCode: undefined as number | undefined,
        send() {},
        close(code?: number) { this.closedCode = code; this.readyState = 3; ee.emit('close'); },
        terminate() { this.close(1006); },
      });
      sockets.push(ws);
      const req = {
        headers: { 'x-forwarded-for': `198.51.100.${i + 1}, 203.0.113.99` },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as import('node:http').IncomingMessage;
      hub.handleConnection(ws as unknown as import('ws').WebSocket, req);
    }
    const rejected = sockets.filter((s) => s.closedCode === 1008);
    assert.ok(rejected.length >= 2, `spoofed leftmost XFF must still hit MAX_WS_PER_IP on rightmost IP (rejected=${rejected.length})`);
  } finally {
    hub.dispose();
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
  }
});

test('Block 2 SUB1 (RB-003, RB-004, RB-052, RB-053): cold-start lock/no-op flush, stale debounced save guard, withEconomyLock rollback, official account preservation', async () => {
  // RB-003: Warm Postgres initWithBackend acquires advisory lock and does NOT overwrite roadblocks_state when unchanged
  const pool = new FakePgPool();
  const repo1 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const officialId = Object.values(repo1.state.users).find((u) => u.isOfficial)!.id;
  repo1.state.users[officialId].createdAt = 123456789;
  repo1.state.users[officialId].stats.totalWins = 7;
  repo1.state.users[officialId].favorites = ['crossroads'];
  await repo1.flushNow();

  const queriesBeforeColdStart = pool.queries.length;
  const repo2 = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  const coldStartQueries = pool.queries.slice(queriesBeforeColdStart).map((q) => q.sql.replace(/\s+/g, ' ').trim());
  assert.ok(coldStartQueries.some((q) => q.startsWith('SELECT pg_advisory_xact_lock')), 'RB-003: initWithBackend must acquire pg_advisory_xact_lock');
  assert.equal(coldStartQueries.some((q) => q.startsWith('INSERT INTO roadblocks_state')), false, 'RB-003: unchanged warm DB must not flush roadblocks_state');

  // RB-053: Official account persisted fields survive initWithBackend and reloadFromBackend
  assert.equal(repo2.state.users[officialId].createdAt, 123456789);
  assert.equal(repo2.state.users[officialId].stats.totalWins, 7);
  assert.deepEqual(repo2.state.users[officialId].favorites, ['crossroads']);
  await repo2.reloadFromBackend({ throwOnError: true });
  assert.equal(repo2.state.users[officialId].createdAt, 123456789);
  assert.equal(repo2.state.users[officialId].stats.totalWins, 7);

  // RB-052: withEconomyLock reverts in-memory state when fn() throws
  const alice = repo2.createUser('RollbackAlice', 'secret123');
  await repo2.flushNow();
  const prevBux = repo2.state.users[alice.id].roadbux;
  await assert.rejects(
    () => repo2.withEconomyLock(() => {
      repo2.state.users[alice.id].roadbux += 9999;
      throw new Error('boom inside economy lock');
    }),
    /boom inside economy lock/
  );
  assert.equal(repo2.state.users[alice.id].roadbux, prevBux, 'RB-052: in-memory state must be reverted on throw');

  // RB-004: Multi-instance Postgres debounced scheduleSave skips stale overwrite when peer isolate committed newer state
  const peerRepo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', pool));
  // Mutate repo2 outside lock so a 150ms debounced save is scheduled on stale base
  repo2.state.users[alice.id].bio = 'stale bio from isolate A';
  repo2.scheduleSave();
  // Peer isolate commits a new signup before repo2's 150ms timer fires
  const peerBob = peerRepo.createUser('PeerBob004', 'secret123');
  await peerRepo.flushNow();
  // Wait for repo2's 150ms debounced timer to fire and settle
  await new Promise((r) => setTimeout(r, 260));
  await repo2.waitForMutationQueue();
  assert.ok((pool.stateRow as { users?: Record<string, unknown> })?.users?.[peerBob.id], 'RB-004: peer commit must not be overwritten by stale debounced save');
  assert.ok(repo2.state.users[peerBob.id], 'RB-004: stale isolate should reload fresher peer state');
});

test('Block 2 SUB1 (RB-184, RB-185, RB-186, RB-187): pgSslOption hostname, session/notif/msg caps, deleteUser full cleanup', async () => {
  // RB-185: password or db name containing localhost/.internal must not disable TLS
  assert.deepEqual(
    pgSslOption('postgres://user:localhost_pass@ep-prod.neon.tech:5432/my.internal_db'),
    { rejectUnauthorized: true }
  );
  assert.equal(pgSslOption('postgres://user:pass@127.0.0.1:5432/db'), false);

  const repo = await RoadblocksRepository.initWithBackend(new PostgresBackend('postgres://fake', new FakePgPool()));
  const u1 = repo.createUser('CapUserOne', 'secret123');
  const u2 = repo.createUser('CapUserTwo', 'secret123');

  // RB-186: per-user session cap (10)
  for (let i = 0; i < 15; i++) repo.createSession(u1.id);
  const u1Sessions = Object.values(repo.state.sessions).filter((s) => s.userId === u1.id);
  assert.equal(u1Sessions.length, 10, 'RB-186: per-user active sessions capped at 10');

  // RB-187: deleteUser reclaims limitedInstances, cleans unpurchased customCatalog, and removes legacy comments
  repo.state.limitedInstances!['inst-rb187'] = {
    id: 'inst-rb187',
    itemKey: 'hat:15',
    ownerId: u1.id,
    serial: 1,
    resalePriceBux: 500,
    listedAt: Date.now(),
    acquiredAt: Date.now(),
  };
  repo.addCustomCatalogItem({
    id: 'ctsh-rb187',
    kind: 'tshirt',
    creatorId: u1.id,
    creatorName: u1.username,
    name: 'Orphan Shirt',
    description: 'desc',
    priceTix: 10,
    pixels16: new Array(256).fill(1),
    sales: 0,
    createdAt: Date.now(),
  });
  // Legacy comment without authorId
  repo.addGuestbookEntry('crossroads', u1.username, u1.avatar, 'legacy comment');
  repo.addItemComment('hat:1', u1.username, u1.avatar, 'legacy item comment');
  assert.equal(repo.deleteUser(u1.id), true);
  assert.notEqual(repo.state.limitedInstances!['inst-rb187'].ownerId, u1.id);
  assert.equal(repo.state.limitedInstances!['inst-rb187'].resalePriceBux, null);
  assert.equal(repo.state.customCatalog['ctsh-rb187'], undefined);
  assert.equal((repo.state.guestbook['crossroads'] || []).length, 0);
  assert.equal((repo.state.itemComments['hat:1'] || []).length, 0);

  // RB-184: global cap on notifications and messages
  for (let i = 0; i < 105; i++) {
    repo.addNotification(u2.id, 'stipend', `notif ${i}`);
    repo.addMessage(u2, u2, `subj ${i}`, `body ${i}`);
  }
  assert.ok(repo.state.notifications.length <= 100);
  assert.ok(repo.state.messages!.length <= 100);
});
