import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { RoadblocksRepository } from './db';
import { packBricks, type PublishedPlaceRecord } from './types';
import { WsRoomHub, type BusAdapter } from './rooms';
import { ServerGameRoom, type ServerGameRoomTransport } from './gameRoom';
import { InMemoryDataStore } from './datastore';
import { BF_SOLID } from '../src/engine/physics';
import { TAG_OP_ACTIVE, type TagOpEntry } from '../src/engine/netcode';
import { defaultAvatar } from '../src/engine/avatar';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function withRepo(fn: (repo: RoadblocksRepository) => Promise<void>): Promise<void> {
  const tmpDb = path.join(os.tmpdir(), `rb-mrw-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  try {
    await fn(await RoadblocksRepository.init());
  } finally {
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
}

// Two isolates' buses wired directly to each other; publish resolves after delivering to the peer.
function createBusPair(): [BusAdapter, BusAdapter] {
  const subsA: Array<(raw: string) => void> = [];
  const subsB: Array<(raw: string) => void> = [];
  const relay = (targets: Array<(raw: string) => void>): BusAdapter['publish'] => async (payloads) => {
    for (const p of payloads) for (const fn of targets) fn(p);
  };
  return [
    { publish: relay(subsB), subscribe: async (fn) => { subsA.push(fn); } },
    { publish: relay(subsA), subscribe: async (fn) => { subsB.push(fn); } },
  ];
}

// Private hub surface the tests drive: room creation (production path), bus listener, and raw bus publish.
interface HubInternals {
  isolateId: string;
  createGameRoom(serverId: string, placeId: string): ServerGameRoom;
  ensureListener(): Promise<void>;
  publishBus(msg: unknown): void;
}
const internals = (hub: WsRoomHub) => hub as unknown as HubInternals;

// Captures room-wide broadcasts; the copy happens at call time because encoders reuse a shared buffer.
function captureBroadcasts(room: ServerGameRoom): Buffer[] {
  const frames: Buffer[] = [];
  const transport = (room as unknown as { transport: ServerGameRoomTransport }).transport;
  transport.broadcastBinaryToRoom = (data) => { frames.push(Buffer.from(data)); };
  return frames;
}

// Tick timers would flush queued tag ops before the test can inspect them.
function freezeTicks(room: ServerGameRoom): void {
  clearInterval((room as unknown as { tickTimer: ReturnType<typeof setInterval> | null }).tickTimer ?? undefined);
}

// stepServerTick is a no-op without a player, so script events only run once someone has joined.
function joinPilot(room: ServerGameRoom): void {
  room.addPlayer('pilot', 0, null, 'Pilot', defaultAvatar());
}

function makePlace(id: string, creatorId: string): PublishedPlaceRecord {
  return {
    id,
    creatorId,
    creatorName: 'Builder',
    title: 'Multi-room World',
    description: 'Persistent world fixture',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [1],
    brickCount: 1,
    packedBricks: packBricks([
      { x: 0, y: 0, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 1, mat: 0, flags: BF_SOLID, tag: 'door' },
    ]),
    scripts: [
      {
        id: 'sc-mrw',
        name: 'WorldLogic',
        enabled: true,
        runContext: 'server',
        stacks: [
          [
            { id: 'h-gold', op: 'ev_server_event', fields: { name: 'gold' } },
            { id: 'v-gold', op: 'var_set', fields: { name: 'goldPool', val: 200 } },
          ],
          [
            { id: 'h-hide', op: 'ev_server_event', fields: { name: 'hide' } },
            { id: 'w-hide', op: 'w_set_active', fields: { tag: 'door', val: 'False' } },
          ],
          [
            { id: 'h-loaded', op: 'ev_world_loaded', fields: {} },
            { id: 'v-loaded', op: 'var_set', fields: { name: 'loaded', val: 1 } },
          ],
        ],
      },
    ],
    joints: [],
    persistentWorld: true,
    copyLocked: true,
    thumbCamera: { eye: [20, 15, 20], target: [0, 0, 0] },
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

function fire(room: ServerGameRoom, name: string): void {
  room.scriptRuntime.triggerServerEvent(0, name, '');
  room.stepServerTick();
}

test('multi-room delta sync: a flushed delta reaches the other room of the same place on another isolate', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('mrw-sync', 'user-creator'));
    const store = new InMemoryDataStore();
    const [busA, busB] = createBusPair();
    const hubA = new WsRoomHub(null, repo, { busAdapter: busA, datastore: store });
    const hubB = new WsRoomHub(null, repo, { busAdapter: busB, datastore: store });
    await internals(hubB).ensureListener();

    const roomA = internals(hubA).createGameRoom('mrw-srv-a', 'mrw-sync');
    const roomB = internals(hubB).createGameRoom('mrw-srv-b', 'mrw-sync');
    freezeTicks(roomA);
    freezeTicks(roomB);
    joinPilot(roomA);
    joinPilot(roomB);
    await sleep(10); // initPersistence loads from the store

    fire(roomA, 'gold');
    fire(roomA, 'hide');
    await roomA.flushAllPersistence();
    await sleep(20); // the bus hop is asynchronous

    assert.equal(roomB.scriptRuntime.getGlobalVar('goldPool'), 200);
    const doorB = roomB.world.getBricksByTag('door')[0];
    assert.equal(roomB.world.bActive[doorB], 0, 'remote hide must apply to the live brick');
    assert.equal((roomB as unknown as { latestTagState: Map<string, { active?: number }> }).latestTagState.get('door')?.active, 0);
    const queued = (roomB as unknown as { pendingTagOps: TagOpEntry[] }).pendingTagOps;
    assert.ok(
      queued.some((op) => op.op === TAG_OP_ACTIVE && op.tag === 'door' && op.a === 0),
      'remote hide must queue a tag op so this room clients see it'
    );
    assert.equal((roomB as unknown as { pendingWorld: unknown }).pendingWorld, null, 'remote delta must not be re-recorded');

    hubA.dispose();
    hubB.dispose();
  });
});

test('world_reset: reloads rooms to the base map, announces it, and drops stale deltas', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('mrw-reset', 'user-creator'));
    const store = new InMemoryDataStore();
    const [busA, busB] = createBusPair();
    const hubA = new WsRoomHub(null, repo, { busAdapter: busA, datastore: store });
    const hubB = new WsRoomHub(null, repo, { busAdapter: busB, datastore: store });
    await internals(hubB).ensureListener();

    const roomA = internals(hubA).createGameRoom('mrw-r-a', 'mrw-reset');
    const roomB = internals(hubB).createGameRoom('mrw-r-b', 'mrw-reset');
    freezeTicks(roomA);
    freezeTicks(roomB);
    joinPilot(roomA);
    joinPilot(roomB);
    const framesA = captureBroadcasts(roomA);
    const framesB = captureBroadcasts(roomB);
    await sleep(10);

    fire(roomA, 'gold');
    fire(roomA, 'hide');
    await roomA.flushAllPersistence();
    await sleep(20);
    assert.equal(roomB.scriptRuntime.getGlobalVar('goldPool'), 200, 'precondition: room B saw the world change');

    hubA.broadcastWorldReset('mrw-reset', 2);
    await sleep(20);

    const banner = Buffer.from('Mundo resetado pelo criador');
    for (const [label, room, frames] of [['A', roomA, framesA], ['B', roomB, framesB]] as const) {
      room.stepServerTick(); // ev_world_loaded runs as a script thread on the next tick
      assert.equal(room.scriptRuntime.getGlobalVar('goldPool'), undefined, `room ${label}: globals must be cleared`);
      assert.equal(room.scriptRuntime.getGlobalVar('loaded'), 1, `room ${label}: ev_world_loaded must fire again`);
      assert.equal(room.world.bActive[room.world.getBricksByTag('door')[0]], 1, `room ${label}: door must be back to base`);
      assert.equal((room as unknown as { latestTagState: Map<string, unknown> }).latestTagState.size, 0, `room ${label}: tag state cleared`);
      assert.ok(frames.some((f) => f.includes(banner)), `room ${label}: reset banner must be broadcast`);
    }

    // A delta still carrying the pre-reset version must not touch the reset room.
    internals(hubA).publishBus({
      kind: 'world_delta',
      from: internals(hubA).isolateId,
      placeId: 'mrw-reset',
      originRoomId: 'mrw-r-a',
      delta: { version: 1, globalVars: { goldPool: 999 } },
    });
    await sleep(20);
    assert.equal(roomB.scriptRuntime.getGlobalVar('goldPool'), undefined, 'stale world_delta must be ignored');

    hubA.dispose();
    hubB.dispose();
  });
});

test('reset endpoint: 401 when signed out, 403 for a non-creator, 200 with the new version for the creator', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-mrw-http-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    const signup = async (username: string) => {
      const r = await fetch(`${base}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'password123' }),
      });
      assert.equal(r.status, 201);
      const cookie = r.headers.get('set-cookie')!.split(';')[0];
      const data = await r.json() as { user: { id: string } };
      return { cookie, user: data.user };
    };
    const owner = await signup('ResetOwner');
    const other = await signup('ResetOther');
    srv.repo.upsertPlace(makePlace('comm-mrw-http', owner.user.id));

    const reset = (placeId: string, cookie?: string) => fetch(`${base}/api/places/${placeId}/world/reset`, {
      method: 'POST',
      headers: cookie ? { Cookie: cookie } : {},
    });

    assert.equal((await reset('comm-mrw-http')).status, 401);
    assert.equal((await reset('comm-mrw-http', other.cookie)).status, 403);
    assert.equal((await reset('comm-missing', owner.cookie)).status, 404);

    const ok = await reset('comm-mrw-http', owner.cookie);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, version: 2 });
  } finally {
    srv.hub.dispose();
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
  }
});

test('flush across reset: a write in flight during a reset is dropped, whether it resolves or rejects', async () => {
  for (const mode of ['resolve', 'reject'] as const) {
    await withRepo(async (repo) => {
      const placeId = `mrw-flush-${mode}`;
      repo.upsertPlace(makePlace(placeId, 'user-creator'));
      const store = new InMemoryDataStore();
      const realMerge = store.mergeWorldDelta.bind(store);
      store.mergeWorldDelta = async (p, d) => {
        await sleep(40);
        if (mode === 'reject') throw new Error('write failed');
        return realMerge(p, d);
      };
      const transport: ServerGameRoomTransport = { sendBinaryToClient: () => {}, broadcastBinaryToRoom: () => {} };
      const room = new ServerGameRoom(`mrw-f-${mode}`, placeId, repo, transport, false, { datastore: store });
      await room.initPersistence();
      joinPilot(room);
      fire(room, 'gold');

      const flushing = room.flushAllPersistence();
      await sleep(5); // the write is now in flight
      room.applyWorldReset(2);
      await flushing;

      assert.equal((room as unknown as { worldVersion: number }).worldVersion, 2, `${mode}: reset version must not regress`);
      assert.equal((room as unknown as { pendingWorld: unknown }).pendingWorld, null, `${mode}: pre-reset delta must not be re-queued`);
    });
  }
});

test('publish keeps persistentWorld when a republish omits the flag', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-mrw-publish-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    const r = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'FlagOwner', password: 'password123' }),
    });
    assert.equal(r.status, 201);
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const publish = (body: Record<string, unknown>) => fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Flag Test', bricks: [{ x: 0, y: 0, z: 0, sx: 4, sy: 2, sz: 4 }], ...body }),
    });

    const created = await publish({ persistentWorld: true });
    assert.equal(created.status, 201);
    const { place } = await created.json() as { place: { id: string } };
    const flagOf = () => srv.repo.state.places[place.id].persistentWorld;
    assert.equal(flagOf(), true);

    assert.equal((await publish({ id: place.id })).status, 200);
    assert.equal(flagOf(), true, 'a republish that omits the flag must keep persistence');

    await publish({ id: place.id, persistentWorld: false });
    assert.equal(flagOf(), false, 'an explicit false must turn persistence off');
  } finally {
    srv.hub.dispose();
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
  }
});
