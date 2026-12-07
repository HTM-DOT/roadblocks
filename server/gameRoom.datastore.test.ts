import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { packBricks, type PublishedPlaceRecord } from './types';
import { RoadblocksRepository } from './db';
import { ServerGameRoom } from './gameRoom';
import { InMemoryDataStore } from './datastore';
import { BF_SOLID } from '../src/engine/physics';
import { defaultAvatar } from '../src/engine/avatar';
import { PKT_WELCOME } from '../src/engine/netcode';
import { PKT_SCRIPT_HUD } from '../src/engine/netcode';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function withRepo(fn: (repo: RoadblocksRepository) => Promise<void>): Promise<void> {
  const tmpDb = path.join(os.tmpdir(), `rb-ds-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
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

function makeTransport() {
  const unicast: Array<{ cid: string; data: Uint8Array }> = [];
  const broadcast: Uint8Array[] = [];
  return {
    unicast,
    transport: {
      sendBinaryToClient: (cid: string, data: Uint8Array) => unicast.push({ cid, data: new Uint8Array(data) }),
      broadcastBinaryToRoom: (data: Uint8Array) => broadcast.push(new Uint8Array(data)),
    },
  };
}

function makePlace(id: string, persistentWorld: boolean): PublishedPlaceRecord {
  return {
    id,
    creatorId: 'user-creator',
    creatorName: 'BuilderPro',
    title: 'DataStore Test',
    description: 'DataStore lifecycle fixture',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [1],
    brickCount: 1,
    packedBricks: packBricks([
      { x: 0, y: 0, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 1, mat: 0, flags: BF_SOLID, tag: 'bridge' },
    ]),
    scripts: [
      {
        id: 'sc-ds',
        name: 'DataStoreLogic',
        enabled: true,
        runContext: 'server',
        stacks: [
          [
            { id: 'h1', op: 'ev_server_event', fields: { name: 'save' } },
            { id: 's1', op: 'ds_save_pvar', fields: { key: 'coins', val: 50 } },
          ],
          [
            { id: 'h2', op: 'ev_server_event', fields: { name: 'read' } },
            {
              id: 'v1',
              op: 'var_set',
              fields: { name: 'seen' },
              inputs: { val: { id: 'r1', op: 'ds_load_pvar', fields: { key: 'coins', def: 0 } } },
            },
          ],
          [
            { id: 'h3', op: 'ev_server_event', fields: { name: 'move' } },
            { id: 'm1', op: 'w_move_bricks', fields: { tag: 'bridge', dx: 0, dy: 4, dz: 0 } },
            { id: 'a1', op: 'w_set_active', fields: { tag: 'bridge', val: 'False' } },
          ],
          [
            { id: 'h4', op: 'ev_server_event', fields: { name: 'setpos' } },
            { id: 'p1', op: 'w_set_pos', fields: { tag: 'bridge', x: 0, y: 7, z: 0 } },
          ],
        ],
      },
    ],
    joints: [],
    persistentWorld,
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

test('DataStore leave/rejoin barrier: rejoin reads the value saved by the previous room', async () => {
  await withRepo(async (repo) => {
    const user = repo.createUser('Alice', 'secret1234', 0);
    repo.upsertPlace(makePlace('ds-barrier', false));
    const store = new InMemoryDataStore();
    const realSave = store.savePlayerData.bind(store);
    store.savePlayerData = async (p, u, d) => { await sleep(80); return realSave(p, u, d); };

    const a = makeTransport();
    const roomA = new ServerGameRoom('ds-srv-a', 'ds-barrier', repo, a.transport, false, { datastore: store });
    await roomA.addPlayerAsync('a1', 0, user.id, 'Alice', defaultAvatar());
    fire(roomA, 'save');
    roomA.removePlayer('a1'); // save is still in flight (80 ms) when the next room starts loading

    const b = makeTransport();
    const roomB = new ServerGameRoom('ds-srv-b', 'ds-barrier', repo, b.transport, false, { datastore: store });
    await roomB.addPlayerAsync('b1', 0, user.id, 'Alice', defaultAvatar());
    fire(roomB, 'read');
    assert.equal(roomB.scriptRuntime.getGlobalVar('seen'), 50);

    roomA.dispose();
    roomB.dispose();
  });
});

test('DataStore load failure: warns the player and never writes the partial cache back', async () => {
  await withRepo(async (repo) => {
    const user = repo.createUser('Bob', 'secret1234', 0);
    repo.upsertPlace(makePlace('ds-load-fail', false));
    const store = new InMemoryDataStore();
    store.loadPlayerData = async () => { throw new Error('backend down'); };
    let saves = 0;
    const realSave = store.savePlayerData.bind(store);
    store.savePlayerData = async (p, u, d) => { saves++; return realSave(p, u, d); };

    const t = makeTransport();
    const room = new ServerGameRoom('ds-srv-fail', 'ds-load-fail', repo, t.transport, false, { datastore: store });
    await room.addPlayerAsync('c1', 0, user.id, 'Bob', defaultAvatar());
    assert.ok(
      t.unicast.some((m) => m.cid === 'c1' && m.data[0] === PKT_SCRIPT_HUD && m.data[1] === 2),
      'player must receive a system chat warning'
    );

    fire(room, 'save');
    room.removePlayer('c1');
    await room.flushAllPersistence();
    assert.equal(saves, 0, 'savePlayerData must never run for a player whose load failed');

    room.dispose();
  });
});

test('DataStore guests: in-session memory cache only, never written to the backend', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('ds-guest', false));
    const store = new InMemoryDataStore();
    let saves = 0;
    const realSave = store.savePlayerData.bind(store);
    store.savePlayerData = async (p, u, d) => { saves++; return realSave(p, u, d); };

    const t = makeTransport();
    const room = new ServerGameRoom('ds-srv-guest', 'ds-guest', repo, t.transport, false, { datastore: store });
    await room.addPlayerAsync('g1', 0, null, 'Guest', defaultAvatar());
    fire(room, 'save');
    fire(room, 'read');
    assert.equal(room.scriptRuntime.getGlobalVar('seen'), 50, 'guest value must be readable in-session');

    room.removePlayer('g1');
    await room.flushAllPersistence();
    assert.equal(saves, 0, 'guests must never reach the backend');

    room.dispose();
  });
});

test('DataStore persistent world: persisted w_move_bricks offset and w_set_active replay on a new room', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('ds-world', true));
    const store = new InMemoryDataStore();

    const a = makeTransport();
    const roomA = new ServerGameRoom('ds-srv-world-a', 'ds-world', repo, a.transport, false, { datastore: store });
    await roomA.initPersistence();
    roomA.addPlayer('p1', 0, null, 'Pilot', defaultAvatar());
    const idxA = roomA.world.getBricksByTag('bridge')[0];
    const yBefore = roomA.world.bPosY[idxA];
    fire(roomA, 'move');
    assert.equal(roomA.world.bPosY[idxA], yBefore + 4, 'move must apply on the live room');
    await roomA.flushAllPersistence();
    roomA.dispose();

    const b = makeTransport();
    const roomB = new ServerGameRoom('ds-srv-world-b', 'ds-world', repo, b.transport, false, { datastore: store });
    await roomB.initPersistence();
    const idxB = roomB.world.getBricksByTag('bridge')[0];
    assert.equal(roomB.world.bPosY[idxB], yBefore + 4, 'persisted move offset must replay into brick Y');
    assert.equal(roomB.world.bActive[idxB], 0, 'persisted w_set_active must replay');
    const tagState = (roomB as unknown as { latestTagState: Map<string, { active?: number; moveOffset?: number[] }> })
      .latestTagState.get('bridge');
    assert.equal(tagState?.active, 0);
    assert.deepEqual(tagState?.moveOffset, [0, 4, 0]);
    const changed = roomB.world.bChangedList.subarray(0, roomB.world.bChangedCount);
    assert.ok(changed.includes(idxB), 'replayed bricks must be marked changed so clients and late joiners receive them');
    roomB.dispose();
  });
});

test('DataStore persistent world: w_set_pos after w_move_bricks replays as the absolute position', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('ds-world-pos', true));
    const store = new InMemoryDataStore();

    const a = makeTransport();
    const roomA = new ServerGameRoom('ds-srv-pos-a', 'ds-world-pos', repo, a.transport, false, { datastore: store });
    await roomA.initPersistence();
    roomA.addPlayer('p1', 0, null, 'Pilot', defaultAvatar());
    const idxA = roomA.world.getBricksByTag('bridge')[0];
    fire(roomA, 'move');
    fire(roomA, 'setpos');
    const expected = roomA.world.bPosY[idxA];
    await roomA.flushAllPersistence();
    roomA.dispose();

    const b = makeTransport();
    const roomB = new ServerGameRoom('ds-srv-pos-b', 'ds-world-pos', repo, b.transport, false, { datastore: store });
    await roomB.initPersistence();
    const idxB = roomB.world.getBricksByTag('bridge')[0];
    assert.equal(roomB.world.bPosY[idxB], expected, 'replay must not add the earlier +4 move on top of the absolute position');
    roomB.dispose();
  });
});

test('DataStore ghost join: a client that leaves while its save loads is never added to the room', async () => {
  await withRepo(async (repo) => {
    const user = repo.createUser('Dan', 'secret1234', 0);
    repo.upsertPlace(makePlace('ds-ghost', false));
    const store = new InMemoryDataStore();
    const realLoad = store.loadPlayerData.bind(store);
    store.loadPlayerData = async (p, u) => { await sleep(40); return realLoad(p, u); };

    const t = makeTransport();
    const room = new ServerGameRoom('ds-srv-ghost', 'ds-ghost', repo, t.transport, false, { datastore: store });
    const join = room.addPlayerAsync('d1', 0, user.id, 'Dan', defaultAvatar());
    room.removePlayer('d1');
    await join;
    assert.equal(room.world.pConnected[0], 0, 'a client that left during load must not occupy the slot');
    room.dispose();
  });
});

function makeWorldPlace(id: string, scripts: PublishedPlaceRecord['scripts']): PublishedPlaceRecord {
  return { ...makePlace(id, true), scripts };
}

test('DataStore start-script race: saved globals survive a game-start var_set that runs before the load resolves', async () => {
  await withRepo(async (repo) => {
    const startScripts = [{
      id: 'sc-start', name: 'StartLogic', enabled: true, runContext: 'server',
      stacks: [[
        { id: 'g1', op: 'ev_game_start', fields: {} },
        { id: 'v1', op: 'var_set', fields: { name: 'seen', val: 0 } },
      ]],
    }] as PublishedPlaceRecord['scripts'];
    repo.upsertPlace(makeWorldPlace('ds-start-race', startScripts));
    const store = new InMemoryDataStore();
    await store.mergeWorldDelta('ds-start-race', { version: 1, globalVars: { seen: 7 } });
    const realLoad = store.loadWorldState.bind(store);
    store.loadWorldState = async (p) => { const snap = await realLoad(p); await sleep(30); return snap; };

    const t = makeTransport();
    const room = new ServerGameRoom('ds-srv-start','ds-start-race', repo, t.transport, false, { datastore: store });
    room.addPlayer('p1', 0, null, 'Pilot', defaultAvatar());
    room.stepServerTick(); // the live tick loop runs the game-start thread while the load is pending
    await room.initPersistence();
    assert.equal(room.scriptRuntime.getGlobalVar('seen'), 7, 'saved value must win over the start script default');
    assert.equal((room as unknown as { pendingWorld: unknown }).pendingWorld, null);
    await room.flushAllPersistence();
    assert.equal((await store.loadWorldState('ds-start-race')).globalVars.seen, 7, 'the default must not flush over the saved value');
    room.dispose();
  });
});

test('DataStore reset race: a load that resolves after a world reset does not restore the old version', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makeWorldPlace('ds-reset-race', []));
    const store = new InMemoryDataStore();
    await store.mergeWorldDelta('ds-reset-race', { version: 1, globalVars: { seen: 7 } });
    const realLoad = store.loadWorldState.bind(store);
    store.loadWorldState = async (p) => { const snap = await realLoad(p); await sleep(30); return snap; }; // read before the reset, resolve after

    const t = makeTransport();
    const room = new ServerGameRoom('ds-srv-reset','ds-reset-race', repo, t.transport, false, { datastore: store });
    const init = room.initPersistence();
    const newVersion = await store.resetWorldState('ds-reset-race');
    room.applyWorldReset(newVersion);
    await init;
    assert.equal(room.scriptRuntime.getGlobalVar('seen'), undefined, 'old-version globals must not be restored');
    assert.equal((room as unknown as { worldVersion: number }).worldVersion, 2);
    room.dispose();
  });
});

test('DataStore leaderboard writes: 10 rapid sets reach the backend at most twice and the last score wins', async () => {
  await withRepo(async (repo) => {
    const user = repo.createUser('Eve', 'secret1234', 0);
    repo.upsertPlace(makePlace('ds-lb-burst', false));
    const store = new InMemoryDataStore();
    const written: number[] = [];
    const realSet = store.setLeaderboardScore.bind(store);
    store.setLeaderboardScore = async (p, b, u, name, score) => { written.push(score); return realSet(p, b, u, name, score); };

    const t = makeTransport();
    const room = new ServerGameRoom('ds-srv-lb', 'ds-lb-burst', repo, t.transport, false, { datastore: store });
    await room.addPlayerAsync('e1', 0, user.id, 'Eve', defaultAvatar());
    const hooks = (room.scriptRuntime as unknown as {
      hooks: { onLeaderboardSet: (slot: number, board: string, score: number) => void };
    }).hooks;
    for (let i = 1; i <= 10; i++) hooks.onLeaderboardSet(0, 'coins', i);
    await sleep(1100); // the trailing write lands when the 1 s window closes
    assert.ok(written.length <= 2, `expected at most 2 backend writes, got ${written.length}`);
    assert.equal(written[written.length - 1], 10);
    room.dispose();
  });
});

test('Block 1 #8: addPlayerAsync awaits initPersistence before welcome and replayPersistedTagState enqueues pendingTagOps', async () => {
  await withRepo(async (repo) => {
    const store = new InMemoryDataStore();
    await store.mergeWorldDelta('ds-p8', {
      version: 1,
      tagState: { gate: { active: 0 } },
    });
    const origLoadWorld = store.loadWorldState.bind(store);
    let releaseWorldLoad!: () => void;
    const worldLoadStarted = new Promise<void>((r) => {
      store.loadWorldState = async (pid) => {
        r();
        await new Promise<void>((res) => { releaseWorldLoad = res; });
        return origLoadWorld(pid);
      };
    });

    const user = repo.createUser('PersistJoiner', 'secret123');
    repo.upsertPlace({
      id: 'ds-p8',
      creatorId: user.id,
      creatorName: user.username,
      title: 'Persistent Wait Place',
      description: '',
      genre: 'Social',
      maxPlayers: 8,
      tools: [1],
      brickCount: 1,
      packedBricks: packBricks([
        { x: 0, y: 1, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 1, mat: 0, flags: 1, tag: 'gate' },
      ]),
      scripts: [],
      persistentWorld: true,
      thumbCamera: { eye: [28, 18, 28], target: [0, 4, 0] },
      thumbDataUrl: '',
      visits: 0,
      likes: 0,
      dislikes: 0,
      favorites: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    let welcomeSent = false;
    const room = new ServerGameRoom(
      'srv-p8',
      'ds-p8',
      repo,
      {
        sendBinaryToClient: (_cid, data) => {
          if (data[0] === PKT_WELCOME) welcomeSent = true;
        },
        broadcastBinaryToRoom: () => {},
      },
      false,
      { datastore: store }
    );

    const initP = room.initPersistence();
    const joinP = room.addPlayerAsync('c1', 0, user.id, user.username, defaultAvatar());
    await worldLoadStarted;
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(welcomeSent, false, 'PKT_WELCOME must not be sent before initPersistence completes');

    releaseWorldLoad();
    await Promise.all([initP, joinP]);
    assert.equal(welcomeSent, true, 'PKT_WELCOME must be sent after initPersistence resolves');
    assert.equal(room.world.bActive[0], 0, 'persisted tagState must be applied before welcome');
    const pendingTagOps = (room as unknown as { pendingTagOps: unknown[] }).pendingTagOps;
    assert.ok(pendingTagOps.length > 0, 'replayPersistedTagState ops must be enqueued in pendingTagOps');
    await room.dispose();
  });
});
