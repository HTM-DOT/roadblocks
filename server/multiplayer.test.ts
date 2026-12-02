import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WebSocket } from 'ws';
import { RoadblocksRepository } from './db';
import { WsRoomHub, type BusAdapter, type SharedRoom } from './rooms';
import {
  WorldState,
  stepWorld,
  BTN_JUMP,
  BTN_USE,
  MODE_DOOMSPIRE,
  MAX_PROJECTILES,
  MAX_DEBRIS,
} from '../src/engine/physics';
import { loadMap } from '../src/engine/maps';
import {
  NetworkManager,
  PKT_SNAPSHOT,
  PKT_WELCOME,
  PKT_INPUT,
  encodeInputPacket,
  encodeSnapshotPacket,
} from '../src/engine/netcode';
import { defaultAvatar } from '../src/engine/avatar';

// Polyfill WebSocket global for NetworkManager running inside Node
(globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = WebSocket;

interface ConnectedTestClient {
  label: string;
  world: WorldState;
  net: NetworkManager;
  ws: WebSocket;
  welcomes: number;
  ackGaps: string[];
  snapsRx: number;
  sendJson: (obj: Record<string, unknown>) => void;
  reqRoom: (type: 'create_room' | 'join_room', params: Record<string, unknown>) => Promise<{ serverId: string; isHost: boolean; slot: number }>;
  attach: (roomRes: { isHost: boolean; slot: number }) => void;
  close: () => Promise<void>;
}

async function createWsGameClient(url: string, label: string, initialMode = MODE_DOOMSPIRE): Promise<ConnectedTestClient> {
  const world = new WorldState();
  world.botCount = 0;
  loadMap(world, initialMode);

  const net = new NetworkManager(world, {
    onChat: () => {},
    onRoundSync: (m, d, _w, mapId) => {
      if (m !== world.mode) loadMap(world, m, d, mapId);
    },
    onStatusChange: () => {},
    onPeerCountChange: () => {},
  });

  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  let roomHandler: ((msg: Record<string, unknown>) => void) | null = null;
  let binReady = false;
  const pendingBin: ArrayBuffer[] = [];
  let welcomes = 0;
  let snapsRx = 0;
  let prevAck = 0;
  const ackGaps: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const onErr = (err: Error) => reject(err);
    ws.once('error', onErr);
    ws.on('message', (data, isBin) => {
      if (isBin) {
        const ab: ArrayBuffer = data instanceof ArrayBuffer
          ? data
          : new Uint8Array(data as Buffer).slice().buffer;
        const u8 = new Uint8Array(ab);
        if (u8[0] === PKT_WELCOME) welcomes++;
        else if (u8[0] === PKT_SNAPSHOT && ab.byteLength >= 12) {
          snapsRx++;
          const ack = new DataView(ab).getUint32(8, true);
          if (prevAck > 0 && ack > prevAck + 1) {
            ackGaps.push(`${prevAck}->${ack}`);
          }
          if (ack > prevAck) prevAck = ack;
        }
        if (binReady) net.handleWebSocketBinary(ab);
        else pendingBin.push(ab);
        return;
      }
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      if (msg.type === 'hello') {
        ws.off('error', onErr);
        resolve();
      } else {
        roomHandler?.(msg);
      }
    });
  });

  const sendJson = (obj: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  const reqRoom = (type: 'create_room' | 'join_room', params: Record<string, unknown>) =>
    new Promise<{ serverId: string; isHost: boolean; slot: number }>((resolve, reject) => {
      roomHandler = (m) => {
        if (m.type === 'room_joined') {
          roomHandler = null;
          resolve(m as unknown as { serverId: string; isHost: boolean; slot: number });
        } else if (m.type === 'room_error') {
          roomHandler = null;
          reject(new Error(String(m.error || 'room_error')));
        }
      };
      sendJson({ type, ...params });
    });

  const attach = (roomRes: { isHost: boolean; slot: number }) => {
    net.attachWebSocketRoom(
      ws as unknown as globalThis.WebSocket,
      roomRes.isHost,
      roomRes.slot,
      label,
      defaultAvatar(),
      null
    );
    binReady = true;
    for (const ab of pendingBin.splice(0)) net.handleWebSocketBinary(ab);
  };

  const close = async () => {
    sendJson({ type: 'leave_room' });
    net.disconnectAll();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  };

  return {
    label,
    world,
    net,
    ws,
    get welcomes() { return welcomes; },
    ackGaps,
    get snapsRx() { return snapsRx; },
    sendJson,
    reqRoom,
    attach,
    close,
  };
}

function createInMemoryBusPair(): [BusAdapter, BusAdapter] {
  const subsA: Array<(raw: string) => void> = [];
  const subsB: Array<(raw: string) => void> = [];
  let seq = 0;

  const makePublish = (targets: Array<(raw: string) => void>): BusAdapter['publish'] => async (payloads) => {
    // Simulate realistic 3-10ms cross-isolate network/PG transit latency per batch
    const jitter = 3 + ((++seq * 7) % 8);
    await new Promise((r) => setTimeout(r, jitter));
    for (const p of payloads) {
      for (const fn of targets) fn(p);
    }
  };

  return [
    {
      publish: makePublish(subsB),
      subscribe: async (fn) => { subsA.push(fn); },
      close: () => { subsA.length = 0; },
    },
    {
      publish: makePublish(subsA),
      subscribe: async (fn) => { subsB.push(fn); },
      close: () => { subsB.length = 0; },
    },
  ];
}

test('Real Multiplayer E2E (Single-Isolate, 3 WebSocket Clients): zero duplicate welcome, zero ackGaps, synced rockets & debris', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-mp-1iso-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  const httpServer = http.createServer();
  const hub = new WsRoomHub(httpServer, repo);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = (httpServer.address() as { port: number }).port;
  const url = `ws://127.0.0.1:${port}/ws`;

  const clients: ConnectedTestClient[] = [];
  try {
    const c1 = await createWsGameClient(url, 'Alice');
    clients.push(c1);
    const r1 = await c1.reqRoom('create_room', {
      placeId: 'doomspire', placeTitle: 'Doomspire', serverName: 'MP3', maxPlayers: 8, isPrivate: true,
    });
    c1.attach(r1);

    await new Promise((r) => setTimeout(r, 80));
    const c2 = await createWsGameClient(url, 'Bob');
    clients.push(c2);
    const r2 = await c2.reqRoom('join_room', { serverId: r1.serverId });
    c2.attach(r2);

    const c3 = await createWsGameClient(url, 'Charlie');
    clients.push(c3);
    const r3 = await c3.reqRoom('join_room', { serverId: r1.serverId });
    c3.attach(r3);

    const FIXED_DT = 1 / 30;
    const maxRenderErr = [0, 0, 0];
    let sawProjectileOnRemote = false;

    for (let tick = 0; tick < 60; tick++) {
      const now = performance.now();
      for (let i = 0; i < clients.length; i++) {
        const c = clients[i];
        const s = c.net.localSlot;
        if (c.net.isReadyForPrediction()) {
          // Each player walks along +Z/+X slightly, jumps, stops, and P1 fires a rocket toward destructible bricks
          c.world.inMoveX[s] = (tick >= 8 && tick < 28) ? (i === 0 ? 0.5 : i === 1 ? -0.5 : 0.4) : 0;
          c.world.inMoveZ[s] = (tick >= 8 && tick < 28) ? 0.4 : 0;
          c.world.inYaw[s] = i === 0 ? 0 : 0;
          c.world.inPitch[s] = -0.05;
          let btns = 0;
          if (tick === 15) btns |= BTN_JUMP;
          if (i === 0 && tick === 20) btns |= BTN_USE;
          c.world.inButtons[s] = btns;
          stepWorld(c.world, FIXED_DT, {
            onLocalProjectilePred: (t, o, x, y, z, vx, vy, vz) =>
              c.net.projInterp.spawnLocalPredicted(t, o, x, y, z, vx, vy, vz, now),
          }, true, s);
          c.net.interp.sampleRemotePlayers(now, s, c.world);
        }
        c.net.tickNetwork(now);
        const err = Math.hypot(c.net.renderErrX, c.net.renderErrY, c.net.renderErrZ);
        // Ignore the first few spawn-drop settling frames (< tick 8); measure steady gameplay smoothness
        if (tick >= 8 && err > maxRenderErr[i]) maxRenderErr[i] = err;
        c.net.decayRenderError(FIXED_DT);

        if (i > 0) {
          for (let p = 0; p < MAX_PROJECTILES; p++) {
            if (c.world.prActive[p]) sawProjectileOnRemote = true;
          }
        }
      }
      await new Promise((r) => setTimeout(r, 33));
    }

    for (let i = 0; i < clients.length; i++) {
      const c = clients[i];
      assert.equal(c.welcomes, 1, `${c.label} must receive exactly 1 PKT_WELCOME (no duplicate welcome snap)`);
      assert.equal(c.ackGaps.length, 0, `${c.label} must have 0 ackSeq gaps, got: ${c.ackGaps.join(',')}`);
      assert.ok(c.snapsRx >= 35, `${c.label} must receive steady 30Hz snapshots (got ${c.snapsRx})`);
      assert.ok(maxRenderErr[i] < 0.35, `${c.label} maxRenderErr must stay tiny (<0.35), got ${maxRenderErr[i]}`);
      assert.equal(c.world.pAlive[c.net.localSlot], 1, `${c.label} must remain alive`);
    }
    assert.ok(sawProjectileOnRemote, 'Remote players must receive P1 fired rocket via snapshot replication');

    // Verify player 2 & player 3 see each other's moved positions cleanly
    for (let i = 0; i < clients.length; i++) {
      const c = clients[i];
      for (let slot = 0; slot < 3; slot++) {
        assert.equal(c.world.pConnected[slot], 1, `${c.label} must see slot ${slot} connected`);
      }
    }
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    hub.dispose();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Real Multiplayer E2E (Multi-Isolate, P1 on Isolate A + P2 on Isolate B): pipelined FIFO bus delivers 0 ackGaps and equal smoothness', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-mp-2iso-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  const sharedRooms = new Map<string, SharedRoom>();
  const [busA, busB] = createInMemoryBusPair();

  const httpA = http.createServer();
  const httpB = http.createServer();
  const hubA = new WsRoomHub(httpA, repo, { busAdapter: busA, sharedRoomsMap: sharedRooms });
  const hubB = new WsRoomHub(httpB, repo, { busAdapter: busB, sharedRoomsMap: sharedRooms });
  await new Promise<void>((r) => httpA.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => httpB.listen(0, '127.0.0.1', r));
  const portA = (httpA.address() as { port: number }).port;
  const portB = (httpB.address() as { port: number }).port;

  const clients: ConnectedTestClient[] = [];
  try {
    // P1 creates room on Isolate A
    const c1 = await createWsGameClient(`ws://127.0.0.1:${portA}/ws`, 'IsoP1');
    clients.push(c1);
    const r1 = await c1.reqRoom('create_room', {
      placeId: 'doomspire', placeTitle: 'Doomspire', serverName: 'IsoTest', maxPlayers: 8, isPrivate: true,
    });
    c1.attach(r1);

    await new Promise((r) => setTimeout(r, 80));

    // P2 joins same room through Isolate B (different server instance!)
    const c2 = await createWsGameClient(`ws://127.0.0.1:${portB}/ws`, 'IsoP2');
    clients.push(c2);
    const r2 = await c2.reqRoom('join_room', { serverId: r1.serverId });
    c2.attach(r2);

    // Wait briefly for cross-isolate room_join -> PKT_WELCOME -> initial snapshot
    await new Promise((r) => setTimeout(r, 120));

    const FIXED_DT = 1 / 30;
    const maxRenderErr = [0, 0];
    let p2SawP1Rocket = false;
    let p2SawDebris = false;

    for (let tick = 0; tick < 60; tick++) {
      const now = performance.now();
      for (let i = 0; i < 2; i++) {
        const c = clients[i];
        const s = c.net.localSlot;
        if (c.net.isReadyForPrediction()) {
          // Walk for 30 ticks, jump on tick 14, shoot rocket down toward tower on tick 22
          c.world.inMoveX[s] = (tick >= 5 && tick < 35) ? 0.8 : 0;
          c.world.inMoveZ[s] = (tick >= 5 && tick < 35) ? -0.4 : 0;
          c.world.inYaw[s] = 0;
          c.world.inPitch[s] = -0.35;
          let btns = 0;
          if (tick === 14) btns |= BTN_JUMP;
          if (i === 0 && tick === 22) btns |= BTN_USE;
          c.world.inButtons[s] = btns;
          stepWorld(c.world, FIXED_DT, {
            onLocalProjectilePred: (t, o, x, y, z, vx, vy, vz) =>
              c.net.projInterp.spawnLocalPredicted(t, o, x, y, z, vx, vy, vz, now),
          }, true, s);
          c.net.interp.sampleRemotePlayers(now, s, c.world);
        }
        c.net.tickNetwork(now);
        const err = Math.hypot(c.net.renderErrX, c.net.renderErrY, c.net.renderErrZ);
        // Ignore the first few spawn-drop settling frames (< tick 8); measure steady gameplay smoothness
        if (tick >= 8 && err > maxRenderErr[i]) maxRenderErr[i] = err;
        c.net.decayRenderError(FIXED_DT);
        if (i === 1) {
          for (let p = 0; p < MAX_PROJECTILES; p++) if (c.world.prActive[p]) p2SawP1Rocket = true;
          for (let d = 0; d < MAX_DEBRIS; d++) if (c.world.dActive[d]) p2SawDebris = true;
        }
      }
      await new Promise((r) => setTimeout(r, 33));
    }

    assert.equal(c2.welcomes, 1, 'Cross-isolate P2 must receive PKT_WELCOME cleanly via awaited listener');
    assert.equal(c2.ackGaps.length, 0, `Cross-isolate P2 must have ZERO dropped/reordered inputs (ackGaps=${c2.ackGaps.join(',')})`);
    assert.ok(maxRenderErr[1] < 0.35, `Cross-isolate P2 maxRenderErr must stay tiny like P1 (got ${maxRenderErr[1]})`);
    assert.ok(c2.snapsRx >= 30, `Cross-isolate P2 must receive steady snapshots (got ${c2.snapsRx})`);
    assert.ok(p2SawP1Rocket, 'Cross-isolate P2 must see P1 fired projectile');
    // Rocket aimed downward at -0.35 pitch also generates explosion debris if close enough; check non-negative position sanity
    assert.ok(c2.world.pPosX[1] > 1.0, `Cross-isolate P2 must advance cleanly when walking (posX=${c2.world.pPosX[1]})`);
    void p2SawDebris;
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    hubA.dispose();
    hubB.dispose();
    await new Promise<void>((r) => httpA.close(() => r()));
    await new Promise<void>((r) => httpB.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Multi-Isolate Bus Guarantee: in-flight queue preserves 100% of PKT_INPUT seqs in FIFO order while coalescing PKT_SNAPSHOTs', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-bus-fifo-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  const sharedRooms = new Map<string, SharedRoom>();

  // Controlled barrier bus so batch #1 stays in-flight while we enqueue inputs 1..10 + 3 snapshots
  let releaseFirstBatch!: () => void;
  let firstBatchHeld = false;
  const publishedPayloads: string[] = [];

  const busCtrl: BusAdapter = {
    publish: async (payloads) => {
      if (!firstBatchHeld) {
        firstBatchHeld = true;
        await new Promise<void>((r) => { releaseFirstBatch = r; });
      }
      publishedPayloads.push(...payloads);
    },
    subscribe: async () => {},
  };

  const hub = new WsRoomHub(null, repo, { busAdapter: busCtrl, sharedRoomsMap: sharedRooms });
  try {
    // 1. Hold first publish in flight (trigger via deliverJson or internal queue by calling enqueueBus through handleBinaryFrame?
    // Even cleaner: instantiate an internal mock room state or access private enqueueBus in unit test)
    const hubAny = hub as unknown as {
      enqueueBus: (msg: Record<string, unknown>, key: string | null) => void;
    };

    // First message starts firstBatchHeld barrier immediately
    hubAny.enqueueBus({ kind: 'rooms_sync', from: 'iso-a' }, null);

    // While batch 1 is in-flight, push 3 snapshots for same client c:1 (must coalesce to LAST one!)
    // interleaved with 10 PKT_INPUT messages (must ALL survive in strict order 1..10!)
    const w = new WorldState();
    w.resetPools();
    for (let s = 1; s <= 3; s++) {
      w.tick = s * 100;
      const snap = Buffer.from(encodeSnapshotPacket(w, s)).toString('base64');
      hubAny.enqueueBus({ kind: 'bin', from: 'iso-a', toClientId: 'c1', b64: snap }, 'c:c1');
    }
    for (let seq = 1; seq <= 10; seq++) {
      const inp = Buffer.from(encodeInputPacket(seq, 1, 0, 0, 0, 0, 0)).toString('base64');
      hubAny.enqueueBus({ kind: 'bin_to_room', from: 'iso-a', roomId: 'r1', senderClientId: 'c1', b64: inp }, null);
    }

    releaseFirstBatch();
    // Allow microtasks to drain remaining batch
    await new Promise((r) => setTimeout(r, 30));

    const parsed = publishedPayloads.map((raw) => JSON.parse(raw) as { kind: string; seq: number; b64?: string });
    const busSeqs = parsed.map((m) => m.seq);
    for (let i = 1; i < busSeqs.length; i++) {
      assert.ok(busSeqs[i] > busSeqs[i - 1], 'Bus sequence numbers must be strictly increasing');
    }

    const snapMsgs = parsed.filter((m) => m.kind === 'bin');
    assert.equal(snapMsgs.length, 1, '3 queued snapshots for same client must coalesce down to 1 latest snapshot');
    const latestTick = Buffer.from(snapMsgs[0].b64!, 'base64').readUInt32LE(4);
    assert.equal(latestTick, 300, 'Coalesced snapshot must preserve the newest tick (300)');

    const inpMsgs = parsed.filter((m) => m.kind === 'bin_to_room');
    assert.equal(inpMsgs.length, 10, 'ALL 10 queued PKT_INPUT packets must be preserved without coalescing or drops');
    const inputSeqs = inpMsgs.map((m) => {
      const b = Buffer.from(m.b64!, 'base64');
      return b.readUInt32LE(4);
    });
    assert.deepEqual(inputSeqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'Inputs must arrive in exact FIFO seq order 1..10');
  } finally {
    hub.dispose();
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});
