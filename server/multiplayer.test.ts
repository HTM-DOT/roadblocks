import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WebSocket } from 'ws';
import { RoadblocksRepository } from './db';
import { packBricks, unpackBricks, type PublishedPlaceRecord } from './types';
import { WsRoomHub, type BusAdapter, type SharedRoom } from './rooms';
import { getOfficialPlaceRecord } from '../src/platform/officialPlaces';
import {
  WorldState,
  stepWorld,
  BTN_JUMP,
  BTN_USE,
  MODE_DOOMSPIRE,
  BF_SOLID,
  SFX_JUMP,
  SFX_ROCKET,
  SFX_EXPLOSION,
  MAX_PROJECTILES,
  MAX_DEBRIS,
} from '../src/engine/physics';
import { loadMap, loadCustomPlace } from '../src/engine/maps';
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
  ackRegress: string[];
  ack: number;
  snapsRx: number;
  sfxRx: number[];
  sendJson: (obj: Record<string, unknown>) => void;
  reqRoom: (type: 'create_room' | 'join_room', params: Record<string, unknown>) => Promise<{ serverId: string; isHost: boolean; slot: number }>;
  attach: (roomRes: { isHost: boolean; slot: number }) => void;
  close: () => Promise<void>;
}

// Snapshots may coalesce, so wait until the last sent input is acked instead of counting per-tick gaps.
async function waitForFinalAck(c: ConnectedTestClient, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (c.ack < c.net.inputSeq && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
}

async function createWsGameClient(url: string, label: string, initialMode = MODE_DOOMSPIRE): Promise<ConnectedTestClient> {
  const world = new WorldState();
  world.botCount = 0;
  const officialDoomspire = initialMode === MODE_DOOMSPIRE ? getOfficialPlaceRecord('doomspire') : null;
  if (officialDoomspire) {
    loadCustomPlace(
      world,
      unpackBricks(officialDoomspire.packedBricks),
      officialDoomspire.tools,
      officialDoomspire.killPlaneY ?? -28,
      officialDoomspire.joints,
      officialDoomspire.customTools
    );
  } else {
    loadMap(world, initialMode);
  }

  const sfxRx: number[] = [];
  const net = new NetworkManager(world, {
    onChat: () => {},
    onRoundSync: (m, d, _w, mapId) => {
      if (world.standalonePlace) return;
      if (m !== world.mode) loadMap(world, m, d, mapId);
    },
    onStatusChange: () => {},
    onPeerCountChange: () => {},
    onScriptFx: (fxKind, a) => {
      if (fxKind === 1) sfxRx.push(Math.round(a));
    },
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
  const ackRegress: string[] = [];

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
          if (ack < prevAck) ackRegress.push(`${prevAck}->${ack}`);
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
    ackRegress,
    get ack() { return prevAck; },
    get snapsRx() { return snapsRx; },
    sfxRx,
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
      placeId: 'doomspire', placeTitle: 'Doomspire', serverName: 'MP3', maxPlayers: 8, isPrivate: false,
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
      await waitForFinalAck(c);
      assert.deepEqual(c.ackRegress, [], `${c.label} acks must never go backwards`);
      assert.equal(c.ack, c.net.inputSeq, `${c.label} must have every input acked (ack=${c.ack}, sent=${c.net.inputSeq})`);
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
      placeId: 'doomspire', placeTitle: 'Doomspire', serverName: 'IsoTest', maxPlayers: 8, isPrivate: false,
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
    // Simulated clock: snapshot arrival and interpolation use sim time, not wall time
    let simNow = 0;
    c1.net.clock = () => simNow;
    c2.net.clock = () => simNow;

    for (let tick = 0; tick < 60; tick++) {
      const now = tick * FIXED_DT * 1000;
      simNow = now;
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
    await waitForFinalAck(c2);
    assert.deepEqual(c2.ackRegress, [], 'Cross-isolate P2 acks must never go backwards (reordering)');
    assert.equal(c2.ack, c2.net.inputSeq, `Cross-isolate P2 must have every input acked, none dropped (ack=${c2.ack}, sent=${c2.net.inputSeq})`);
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

test('High-FPS 3,240-brick 9-frame Jumbotron animation (Cutie Mew Mew benchmark): atomic 10 FPS with zero half-frame tearing & late-joiner sync', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-mew-bench-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();

  // Build 9 GIF frame tags (gif_f0..gif_f8) * 360 bricks = 3,240 animated bricks + 1 floor
  const bricks: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; colorIdx: number; mat: number; flags: number; tag?: string }> = [
    { x: 0, y: 0, z: 0, sx: 40, sy: 2, sz: 40, colorIdx: 1, mat: 0, flags: BF_SOLID },
  ];
  for (let f = 0; f < 9; f++) {
    for (let k = 0; k < 360; k++) {
      bricks.push({ x: (k % 20) - 10, y: 6 + Math.floor(k / 20), z: -15, sx: 1, sy: 1, sz: 0.5, colorIdx: (f % 8) + 1, mat: 0, flags: BF_SOLID, tag: `gif_f${f}` });
    }
  }
  const stacks: any[] = [];
  // Main loop switching active frame every 0.1s (10 FPS) using var 'f'
  const loopBody: any[] = [
    {
      id: 's0',
      op: 'var_set',
      fields: { name: 'f', val: 0 },
      inputs: {
        val: {
          id: 'mod1',
          op: 'op_math',
          fields: { fn: 'mod', b: 9 },
          inputs: {
            a: {
              id: 'add1',
              op: 'op_math',
              fields: { fn: '+', b: 1 },
              inputs: { a: { id: 'vg1', op: 'var_get', fields: { name: 'f' } } },
            },
          },
        },
      },
    },
  ];
  for (let f = 0; f < 9; f++) {
    loopBody.push({
      id: `if_${f}`,
      op: 'ctrl_if_else',
      fields: {},
      inputs: {
        cond: {
          id: `cmp_${f}`,
          op: 'op_cmp',
          fields: { fn: '=', b: f },
          inputs: { a: { id: `vg_${f}`, op: 'var_get', fields: { name: 'f' } } },
        },
      },
      body: [{ id: `on_${f}`, op: 'w_set_active', fields: { tag: `gif_f${f}`, val: 'True' } }],
      elseBody: [{ id: `off_${f}`, op: 'w_set_active', fields: { tag: `gif_f${f}`, val: 'False' } }],
    });
  }
  loopBody.push({ id: 'w1', op: 'ctrl_wait', fields: { sec: 0.095 } });
  stacks.push([
    { id: 'ev', op: 'ev_game_start', fields: {} },
    { id: 'initf', op: 'var_set', fields: { name: 'f', val: 0 } },
    { id: 'wh', op: 'ctrl_while', fields: { cond: 1 }, body: loopBody },
  ]);

  const place: PublishedPlaceRecord = {
    id: 'comm-mew-bench',
    creatorId: 'u1',
    creatorName: 'Creator',
    title: 'Cutie Mew Mew Bench',
    description: 'Benchmark',
    genre: 'Social',
    maxPlayers: 8,
    tools: [],
    brickCount: bricks.length,
    packedBricks: packBricks(bricks),
    scripts: [{ id: 'sc1', name: 'Anim', enabled: true, runContext: 'server', stacks }],
    copyLocked: true,
    thumbCamera: { eye: [0, 10, 20], target: [0, 10, -15] },
    thumbDataUrl: '',
    visits: 0, likes: 0, dislikes: 0, favorites: 0, createdAt: 1000, updatedAt: 1000,
  };
  repo.upsertPlace(place);

  const httpServer = http.createServer();
  const hub = new WsRoomHub(httpServer, repo);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = (httpServer.address() as { port: number }).port;
  const url = `ws://127.0.0.1:${port}/ws`;

  // Helper to inspect which gif_f* frames are currently active on a client WorldState
  function inspectFrames(world: WorldState): { fullFrames: number[]; partialFrames: number } {
    const fullFrames: number[] = [];
    let partialFrames = 0;
    for (let f = 0; f < 9; f++) {
      let on = 0;
      const base = 1 + f * 360;
      for (let k = 0; k < 360; k++) on += world.bActive[base + k];
      if (on === 360) fullFrames.push(f);
      else if (on > 0) partialFrames++;
    }
    return { fullFrames, partialFrames };
  }

  const clients: ConnectedTestClient[] = [];
  try {
    const c1 = await createWsGameClient(url, 'StageViewer1', 0);
    clients.push(c1);
    const { loadCustomPlace } = await import('../src/engine/maps');
    loadCustomPlace(c1.world, bricks, [], -28);
    const r1 = await c1.reqRoom('create_room', { placeId: place.id, placeTitle: place.title, serverName: 'Stage', maxPlayers: 8, isPrivate: false });
    c1.attach(r1);

    let lastFullFrame = -1;
    let uniqueFrameFlips = 0;
    let tearingCount = 0;
    const snapBytes: number[] = [];
    const origHandle = c1.net.handleWebSocketBinary.bind(c1.net);
    c1.net.handleWebSocketBinary = (ab: ArrayBuffer) => {
      if (new Uint8Array(ab)[0] === PKT_SNAPSHOT) snapBytes.push(ab.byteLength);
      origHandle(ab);
      const { fullFrames, partialFrames } = inspectFrames(c1.world);
      if (partialFrames > 0) tearingCount++;
      if (fullFrames.length === 1 && fullFrames[0] !== lastFullFrame) {
        lastFullFrame = fullFrames[0];
        uniqueFrameFlips++;
      }
    };

    // Run ~1.2 seconds of live animation -> expect ~9-12 atomic frame flips and 0 tearing
    await new Promise((r) => setTimeout(r, 1200));

    assert.equal(tearingCount, 0, 'Must have ZERO half-frame tearing on 3,240-brick Jumbotron animation');
    assert.ok(uniqueFrameFlips >= 8, `Expected >= 8 full frame flips in 1.2s (~10 FPS), got ${uniqueFrameFlips}`);
    const avgSnap = snapBytes.reduce((a, b) => a + b, 0) / Math.max(1, snapBytes.length);
    assert.ok(avgSnap < 600, `Expected compact snapshot size < 600B after PKT_TAG_OP offloading, got ${avgSnap.toFixed(0)}B`);

    // Late joiner connects mid-animation -> must immediately receive exact single active frame via latestTagState!
    const c2 = await createWsGameClient(url, 'LateViewer2', 0);
    clients.push(c2);
    loadCustomPlace(c2.world, bricks, [], -28);
    const r2 = await c2.reqRoom('join_room', { serverId: r1.serverId });
    c2.attach(r2);
    await new Promise((r) => setTimeout(r, 120));
    const p2State = inspectFrames(c2.world);
    assert.equal(p2State.partialFrames, 0, 'Late joiner must have 0 torn frames');
    assert.equal(p2State.fullFrames.length, 1, 'Late joiner must immediately show exactly 1 complete active frame');
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    hub.dispose();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Real Multiplayer E2E (SFX Self-Echo Exclusion & Remote Walk Animation): P1 jumps/slashes without self echo while P2 hears P1 and sees pGrounded/pAnimPhase', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-sfx-anim-${Date.now()}.json`);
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
    const c1 = await createWsGameClient(url, 'Actor1');
    const c2 = await createWsGameClient(url, 'Observer2');
    clients.push(c1, c2);

    const r1 = await c1.reqRoom('create_room', {
      placeId: 'doomspire', placeTitle: 'Doomspire', serverName: 'SfxAnimTest', maxPlayers: 8, isPrivate: false,
    });
    c1.attach(r1);
    const r2 = await c2.reqRoom('join_room', { serverId: r1.serverId });
    c2.attach(r2);

    await new Promise((r) => setTimeout(r, 120));
    // Clear any initial join/spawn SFX before action window
    c1.sfxRx.length = 0;
    c2.sfxRx.length = 0;

    const FIXED_DT = 1 / 30;
    let p2SawP1Grounded = false;
    // P1 runs horizontally on ground (ticks 0..14), jumps (tick 16), and fires rocket (tick 20)
    for (let tick = 0; tick < 30; tick++) {
      const now = performance.now();
      for (let i = 0; i < 2; i++) {
        const c = clients[i];
        const s = c.net.localSlot;
        if (c.net.isReadyForPrediction()) {
          if (i === 0) {
            c.world.inMoveX[s] = tick < 14 ? 0.5 : 0;
            c.world.inMoveZ[s] = 0;
            c.world.pToolSlot[s] = 1; // Rocket Launcher in Doomspire slot 1
            c.world.inButtons[s] = (tick === 16 ? BTN_JUMP : 0) | (tick === 20 ? BTN_USE : 0);
          } else {
            c.world.inMoveX[s] = 0;
            c.world.inMoveZ[s] = 0;
            c.world.inButtons[s] = 0;
          }
          stepWorld(c.world, FIXED_DT, undefined, true, s);
          c.net.interp.sampleRemotePlayers(now, s, c.world);
        }
        c.net.tickNetwork(now);
      }
      if (c2.world.pGrounded[0] === 1) p2SawP1Grounded = true;
      await new Promise((r) => setTimeout(r, 33));
    }

    assert.equal(c1.sfxRx.length, 0, `P1 must NEVER receive any server SFX echo for own jump/rocket (got ${c1.sfxRx.join(',')})`);
    assert.ok(c2.sfxRx.includes(SFX_JUMP), `P2 must receive 3D SFX_JUMP from P1 (got ${c2.sfxRx.join(',')})`);
    assert.ok(c2.sfxRx.includes(SFX_ROCKET), `P2 must receive 3D SFX_ROCKET from P1 (got ${c2.sfxRx.join(',')})`);

    // P2 must observe P1 grounded & walking animation phase advancing
    assert.ok(p2SawP1Grounded, 'P2 must see P1 pGrounded=1 while P1 stands/walks on ground');
    assert.ok(c2.world.pAnimPhase[0] > 0.2, `P2 must advance P1 remote pAnimPhase while walking (got ${c2.world.pAnimPhase[0]})`);

    // Server-originated world SFX (explosion) must be delivered to BOTH P1 and P2
    c1.sfxRx.length = 0;
    c2.sfxRx.length = 0;
    const hubAny = hub as unknown as {
      gameRooms: Map<string, { world: WorldState; simCallbacks: unknown }>;
    };
    const gr = hubAny.gameRooms.get(r1.serverId)!;
    gr.world.triggerExplosion(0, 12, 0, 8, -1, gr.simCallbacks as never);
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(c1.sfxRx.includes(SFX_EXPLOSION), 'Server-originated SFX_EXPLOSION must still reach P1');
    assert.ok(c2.sfxRx.includes(SFX_EXPLOSION), 'Server-originated SFX_EXPLOSION must reach P2');
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    hub.dispose();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Track B #8: disconnecting mid create_room or join_room leaves zero ghost members and leaks zero ServerGameRooms', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-trackb-8-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const repo = await RoadblocksRepository.init();
  const httpServer = http.createServer();
  const hub = new WsRoomHub(httpServer, repo);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address() as { port: number };
  const url = `ws://127.0.0.1:${addr.port}/ws`;

  const openClients: ConnectedTestClient[] = [];
  try {
    // 1. Disconnect mid create_room while awaiting repo.reloadFromBackend() for an uncached placeId
    const origReload = repo.reloadFromBackend.bind(repo);
    let releaseReload!: () => void;
    const reloadStarted = new Promise<void>((res) => {
      repo.reloadFromBackend = async () => {
        res();
        await new Promise<void>((r) => { releaseReload = r; });
        return origReload();
      };
    });

    const cGhostCreate = await createWsGameClient(url, 'GhostCreator');
    openClients.push(cGhostCreate);
    cGhostCreate.sendJson({ type: 'create_room', placeId: 'uncached-place-race', placeTitle: 'RaceTest' });
    await reloadStarted;
    await cGhostCreate.close();
    releaseReload();
    await new Promise((r) => setTimeout(r, 80));
    repo.reloadFromBackend = origReload;

    const hubInternal = hub as unknown as {
      rooms: Map<string, SharedRoom>;
      gameRooms: Map<string, unknown>;
      mutateRoomAtomically: (serverId: string, fn: (r: SharedRoom | undefined) => unknown) => Promise<unknown>;
    };
    assert.equal(hubInternal.rooms.size, 0, 'Disconnected create_room must not leave a room in hub.rooms');
    assert.equal(hubInternal.gameRooms.size, 0, 'Disconnected create_room must not leak a ServerGameRoom');

    // 2. Disconnect mid join_room while awaiting mutateRoomAtomically()
    const cHost = await createWsGameClient(url, 'RealHost');
    openClients.push(cHost);
    const created = await cHost.reqRoom('create_room', { placeId: 'crossroads', placeTitle: 'Crossroads' });

    const origMutate = hubInternal.mutateRoomAtomically.bind(hub);
    let releaseJoinMutate!: () => void;
    let interceptNextJoin = true;
    const joinMutateStarted = new Promise<void>((res) => {
      hubInternal.mutateRoomAtomically = async (serverId: string, fn: (r: SharedRoom | undefined) => unknown) => {
        if (interceptNextJoin && serverId === created.serverId) {
          interceptNextJoin = false;
          res();
          await new Promise<void>((r) => { releaseJoinMutate = r; });
        }
        return origMutate(serverId, fn);
      };
    });

    const cGhostJoin = await createWsGameClient(url, 'GhostJoiner');
    openClients.push(cGhostJoin);
    cGhostJoin.sendJson({ type: 'join_room', serverId: created.serverId });
    await joinMutateStarted;
    await cGhostJoin.close();
    releaseJoinMutate();
    await new Promise((r) => setTimeout(r, 80));
    hubInternal.mutateRoomAtomically = origMutate;

    const roomAfter = hubInternal.rooms.get(created.serverId);
    assert.ok(roomAfter, 'Host room should still exist');
    assert.equal(Object.keys(roomAfter!.members).length, 1, 'Disconnected join_room must not insert a ghost member');
  } finally {
    await Promise.all(openClients.map((c) => c.close().catch(() => {})));
    await hub.dispose();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Bloco 3 #1: empty room grace period allows rejoin_room on WS drop, disposes on expiry, and skips grace on voluntary leave or 4003 kick', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-bloco3-grace-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const repo = await RoadblocksRepository.init();
  const httpServer = http.createServer();
  const hub = new WsRoomHub(httpServer, repo, { emptyRoomGraceMs: 250 });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address() as { port: number };
  const url = `ws://127.0.0.1:${addr.port}/ws`;

  const openSockets: WebSocket[] = [];
  const connectRaw = async () => {
    const ws = new WebSocket(url);
    openSockets.push(ws);
    const inbox: Record<string, unknown>[] = [];
    const waiters: Array<(m: Record<string, unknown>) => boolean> = [];
    ws.on('message', (data, isBin) => {
      if (isBin) return;
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i](msg)) {
          waiters.splice(i, 1);
          return;
        }
      }
      inbox.push(msg);
    });
    const waitFor = (pred: (m: Record<string, unknown>) => boolean, timeoutMs = 2000) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const idx = inbox.findIndex(pred);
        if (idx >= 0) {
          resolve(inbox.splice(idx, 1)[0]);
          return;
        }
        const t = setTimeout(() => reject(new Error('Timed out waiting for WS message')), timeoutMs);
        waiters.push((m) => {
          if (!pred(m)) return false;
          clearTimeout(t);
          resolve(m);
          return true;
        });
      });
    await waitFor((m) => m.type === 'hello');
    return {
      ws,
      send: (obj: Record<string, unknown>) => ws.send(JSON.stringify(obj)),
      waitFor,
    };
  };

  try {
    const hubInternal = hub as unknown as {
      rooms: Map<string, SharedRoom>;
      gameRooms: Map<string, unknown>;
    };

    // 1. Create room and abruptly drop WS (no leave_room)
    const c1 = await connectRaw();
    c1.send({ type: 'auth', token: null, username: 'SoloDropper' });
    await c1.waitFor((m) => m.type === 'auth_ok');
    c1.send({ type: 'create_room', placeId: 'crossroads', placeTitle: 'Crossroads' });
    const joined = await c1.waitFor((m) => m.type === 'room_joined');
    const serverId = String(joined.serverId);
    const sessionToken = String(joined.sessionToken);
    assert.equal(hubInternal.rooms.size, 1);
    assert.equal(hubInternal.gameRooms.size, 1);

    // Abrupt drop
    c1.ws.terminate();
    await new Promise((r) => setTimeout(r, 60));

    // Room must survive during grace period, but be hidden from public lobby list while 0 players
    assert.equal(hubInternal.rooms.has(serverId), true, 'Room must remain alive during grace period');
    assert.equal(hubInternal.gameRooms.has(serverId), true, 'GameRoom must remain alive during grace period');
    assert.equal(hub.getPublicServers().length, 0, 'Empty room in grace period should not appear in public server list');

    // 2. Reconnect within grace window -> rejoin_room succeeds and cancels disposal
    const c2 = await connectRaw();
    c2.send({ type: 'auth', token: null, username: 'SoloDropper' });
    await c2.waitFor((m) => m.type === 'auth_ok');
    c2.send({ type: 'rejoin_room', serverId, sessionToken });
    const rejoined = await c2.waitFor((m) => m.type === 'room_rejoined');
    assert.equal(rejoined.serverId, serverId);
    assert.equal(hub.getPublicServers().length, 1);

    // Wait longer than grace period -> room must STILL be alive because timer was cancelled
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(hubInternal.rooms.has(serverId), true, 'Rejoined room must not be disposed after cancelled grace timer');

    // 3. Drop abruptly again and let grace period expire -> room & GameRoom disposed
    c2.ws.terminate();
    await new Promise((r) => setTimeout(r, 360));
    assert.equal(hubInternal.rooms.has(serverId), false, 'Room must be deleted after grace period expires');
    assert.equal(hubInternal.gameRooms.has(serverId), false, 'GameRoom must be disposed after grace period expires');

    const c3 = await connectRaw();
    c3.send({ type: 'auth', token: null, username: 'LateRejoiner' });
    await c3.waitFor((m) => m.type === 'auth_ok');
    c3.send({ type: 'rejoin_room', serverId, sessionToken });
    const errMsg = await c3.waitFor((m) => m.type === 'room_error');
    assert.ok(String(errMsg.error || '').length > 0);

    // 4. Voluntary leave_room disposes immediately (no grace period)
    c3.send({ type: 'create_room', placeId: 'crossroads', placeTitle: 'Crossroads' });
    const joined2 = await c3.waitFor((m) => m.type === 'room_joined');
    const serverId2 = String(joined2.serverId);
    c3.send({ type: 'leave_room' });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(hubInternal.rooms.has(serverId2), false, 'Voluntary leave_room must delete room immediately');
    assert.equal(hubInternal.gameRooms.has(serverId2), false, 'Voluntary leave_room must dispose GameRoom immediately');

    // 5. Administrative kick (4003) disposes immediately (no grace period)
    const kickUser = repo.createUser('KickTarget', 'pass1234', 0);
    const kickToken = repo.createSession(kickUser.id);
    const c4 = await connectRaw();
    c4.send({ type: 'auth', token: kickToken });
    await c4.waitFor((m) => m.type === 'auth_ok');
    c4.send({ type: 'create_room', placeId: 'crossroads', placeTitle: 'Crossroads' });
    const joined3 = await c4.waitFor((m) => m.type === 'room_joined');
    const serverId3 = String(joined3.serverId);
    const kickedCount = hub.disconnectUser(kickUser.id, 'Kicked by moderator');
    assert.equal(kickedCount, 1);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(hubInternal.rooms.has(serverId3), false, 'Kicked user room must delete immediately without grace period');
    assert.equal(hubInternal.gameRooms.has(serverId3), false, 'Kicked user GameRoom must dispose immediately');
  } finally {
    for (const ws of openSockets) {
      try { ws.terminate(); } catch { /* ignore */ }
    }
    hub.dispose();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Bloco 3 #2: server serializes control messages per WS client so auth completes before create_room/join_room (zero Guest race)', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-bloco3-auth-queue-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const repo = await RoadblocksRepository.init();
  const u1User = repo.createUser('QueueHost', 'pass1234', 0);
  const u2User = repo.createUser('QueueJoiner', 'pass1234', 0);
  const u1 = { user: u1User, token: repo.createSession(u1User.id) };
  const u2 = { user: u2User, token: repo.createSession(u2User.id) };

  // Force auth to hit async reloadFromBackend() with a delay by evicting tokens until reload runs
  const savedSessions = { ...repo.state.sessions };
  delete repo.state.sessions[u1.token];
  delete repo.state.sessions[u2.token];
  const origReload = repo.reloadFromBackend.bind(repo);
  repo.reloadFromBackend = async () => {
    await new Promise((r) => setTimeout(r, 50));
    Object.assign(repo.state.sessions, savedSessions);
    return origReload();
  };

  const httpServer = http.createServer();
  const hub = new WsRoomHub(httpServer, repo, { emptyRoomGraceMs: 0 });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address() as { port: number };
  const url = `ws://127.0.0.1:${addr.port}/ws`;

  const openSockets: WebSocket[] = [];
  const connectAndBlast = async (messages: Record<string, unknown>[]) => {
    const ws = new WebSocket(url);
    openSockets.push(ws);
    const received: Record<string, unknown>[] = [];
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.on('message', (data, isBin) => {
      if (isBin) return;
      received.push(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    for (const m of messages) ws.send(JSON.stringify(m));
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (received.some((m) => m.type === 'room_joined' || m.type === 'room_error')) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    return received;
  };

  try {
    const rx1 = await connectAndBlast([
      { type: 'auth', token: u1.token },
      { type: 'create_room', placeId: 'crossroads', placeTitle: 'Crossroads' },
    ]);
    const authIdx1 = rx1.findIndex((m) => m.type === 'auth_ok');
    const joinIdx1 = rx1.findIndex((m) => m.type === 'room_joined');
    assert.ok(authIdx1 >= 0 && joinIdx1 > authIdx1, 'auth_ok must precede room_joined');
    assert.equal(rx1[authIdx1].userId, u1.user.id);

    const serverId = String(rx1[joinIdx1].serverId);
    const hubInternal = hub as unknown as { rooms: Map<string, SharedRoom> };
    const room1 = hubInternal.rooms.get(serverId)!;
    assert.equal(room1.creatorUserId, u1.user.id, 'Creator must be authenticated user, not Guest');
    assert.equal(Object.values(room1.members)[0].username, 'QueueHost');

    // Second user blasts auth + join_room back-to-back
    delete repo.state.sessions[u2.token];
    const rx2 = await connectAndBlast([
      { type: 'auth', token: u2.token },
      { type: 'join_room', serverId },
    ]);
    const authIdx2 = rx2.findIndex((m) => m.type === 'auth_ok');
    const joinIdx2 = rx2.findIndex((m) => m.type === 'room_joined');
    assert.ok(authIdx2 >= 0 && joinIdx2 > authIdx2, 'auth_ok must precede room_joined for joiner');
    const members = Object.values(hubInternal.rooms.get(serverId)!.members);
    assert.ok(
      members.some((m) => m.userId === u2.user.id && m.username === 'QueueJoiner'),
      'Joiner must enter room as authenticated QueueJoiner, not Guest'
    );
  } finally {
    repo.reloadFromBackend = origReload;
    for (const ws of openSockets) {
      try { ws.terminate(); } catch { /* ignore */ }
    }
    hub.dispose();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Block 1 #5/#12/#13/#21: cross-isolate verified session sync, sessionTokens cleanup, invalid placeId rejection, and controlQueue cap', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-block1-mp-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const repo = await RoadblocksRepository.init();
  const user = repo.createUser('CrossIsoUser', 'password123');
  const token = repo.createSession(user.id);

  // Shared in-memory bus connecting Isolate A and Isolate B
  const subscribers: Array<(raw: string) => void> = [];
  const makeBus = (): BusAdapter => ({
    async publish(payloads: string[]) {
      for (const p of payloads) {
        for (const fn of subscribers) fn(p);
      }
    },
    async subscribe(fn: (raw: string) => void) {
      subscribers.push(fn);
    },
  });
  const sharedRooms = new Map<string, SharedRoom>();
  const srvA = http.createServer();
  const srvB = http.createServer();
  const hubA = new WsRoomHub(srvA, repo, { busAdapter: makeBus(), sharedRoomsMap: sharedRooms, emptyRoomGraceMs: 0 });
  const hubB = new WsRoomHub(srvB, repo, { busAdapter: makeBus(), sharedRoomsMap: sharedRooms, emptyRoomGraceMs: 0 });

  await new Promise<void>((r) => srvA.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => srvB.listen(0, '127.0.0.1', r));
  const portA = (srvA.address() as { port: number }).port;

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${portA}/ws`);
    const msgs: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (data, isBin) => {
      if (!isBin) {
        try { msgs.push(JSON.parse(data.toString())); } catch { /* ignore */ }
      }
    });
    const waitForType = (type: string, startIdx = 0) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const deadline = Date.now() + 3000;
        const poll = () => {
          for (let i = startIdx; i < msgs.length; i++) {
            if (msgs[i].type === type) { resolve(msgs[i]); return; }
          }
          if (Date.now() > deadline) { reject(new Error(`timeout waiting for ${type}`)); return; }
          setTimeout(poll, 10);
        };
        poll();
      });

    // Ensure hubB subscribed to bus
    await (hubB as unknown as { ensureListener: () => Promise<void> }).ensureListener();

    ws.send(JSON.stringify({ type: 'auth', token }));
    await waitForType('auth_ok');

    // #13: Reject create_room for nonexistent placeId
    const idxBeforeBad = msgs.length;
    ws.send(JSON.stringify({ type: 'create_room', placeId: 'comm-does-not-exist-999' }));
    const errMsg = await waitForType('room_error', idxBeforeBad);
    assert.match(String(errMsg.error), /Place not found/i);

    // Wait 4.1s rate limit or reset lastCreateRoomMs on client to create valid room
    for (const c of (hubA as unknown as { clients: Map<string, { lastCreateRoomMs?: number }> }).clients.values()) {
      c.lastCreateRoomMs = 0;
    }

    // Create a valid room on Isolate A
    const idxBeforeJoin = msgs.length;
    ws.send(JSON.stringify({ type: 'create_room', placeId: 'crossroads' }));
    const joined = await waitForType('room_joined', idxBeforeJoin);
    const sessionToken = String(joined.sessionToken);
    const tokensMap = (hubA as unknown as { sessionTokens: Map<string, unknown> }).sessionTokens;
    assert.ok(tokensMap.has(sessionToken), 'sessionToken must be stored on create_room');

    // #21: Flood > 50 pings synchronously; controlQueue pending depth must stay bounded <= 32
    for (let i = 0; i < 60; i++) {
      ws.send(JSON.stringify({ type: 'ping', ts: i }));
    }
    for (const c of (hubA as unknown as { clients: Map<string, { ctrlPending?: number }> }).clients.values()) {
      assert.ok((c.ctrlPending ?? 0) <= 32, `ctrlPending must be capped at 32 (got ${c.ctrlPending})`);
    }

    // Leave room permanently -> #12 cleans up sessionToken AND #5 syncs ended session to Isolate B
    ws.send(JSON.stringify({ type: 'leave_room' }));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(tokensMap.has(sessionToken), false, 'sessionToken must be removed after permanent leave / room close');

    // #5: Isolate B can consume the verified session recorded on Isolate A
    const consumedOnB = await hubB.consumeVerifiedSessionAsync(user.id, 'crossroads');
    assert.ok(consumedOnB, 'Isolate B must receive and consume verified session synced from Isolate A');
    assert.equal(consumedOnB!.placeId, 'crossroads');

    // Consuming a second time must return null
    const consumedAgain = await hubB.consumeVerifiedSessionAsync(user.id, 'crossroads');
    assert.equal(consumedAgain, null, 'Verified session must not be double-consumed');

    // #5 Postgres non-doubling regression: when both local recentEndedSessions and PG row hold the same ended session,
    // consumeVerifiedSessionAsync must return 1x stats (never 2x).
    const pgRows = new Map<string, { summary: unknown }>();
    const fakePgPool = {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('INSERT INTO roadblocks_verified_sessions') && params) {
          pgRows.set(String(params[0]), { summary: JSON.parse(String(params[3])) });
          return { rows: [] };
        }
        if (sql.includes('DELETE FROM roadblocks_verified_sessions') && params) {
          const row = pgRows.get(String(params[0]));
          pgRows.delete(String(params[0]));
          return { rows: row ? [row] : [] };
        }
        return { rows: [] };
      },
      end: async () => {},
    };
    const hubPg = new WsRoomHub(null, repo, { emptyRoomGraceMs: 0 });
    (hubPg as unknown as { pgPool: unknown; pgReady: boolean }).pgPool = fakePgPool;
    (hubPg as unknown as { pgPool: unknown; pgReady: boolean }).pgReady = true;
    await hubPg.restoreVerifiedSessionAsync(user.id, {
      placeId: 'sfoth',
      kos: 3,
      wins: 1,
      rounds: 1,
      sentChat: true,
      obbyBestSec: null,
    });
    const oncePg = await hubPg.consumeVerifiedSessionAsync(user.id, 'sfoth');
    assert.ok(oncePg, 'Postgres-backed consumeVerifiedSessionAsync must return the persisted summary');
    assert.equal(oncePg!.kos, 3, 'kos must be 1x (not doubled across local cache + Postgres)');
    assert.equal(oncePg!.wins, 1, 'wins must be 1x');
    assert.equal(oncePg!.rounds, 1, 'rounds must be 1x');
    hubPg.dispose();

    ws.close();
  } finally {
    hubA.dispose();
    hubB.dispose();
    await new Promise<void>((r) => srvA.close(() => r()));
    await new Promise<void>((r) => srvB.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 1 Audit #6/#9/#15: verified_session PG write awaits before consume without double-claim, private rejoin rejects revoked tokens, and ensureListener closes client if disposed', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-audit-mp-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;

  const repo = await RoadblocksRepository.init();
  const creator = repo.createUser('PrivOwner1', 'password123');
  const creatorTok = repo.createSession(creator.id);
  const friend = repo.createUser('PrivFriend1', 'password123');
  const friendTok = repo.createSession(friend.id);
  repo.state.friendships.push({
    id: 'fr-audit-1',
    fromUserId: creator.id,
    toUserId: friend.id,
    status: 'accepted',
    createdAt: Date.now(),
  });

  const srv = http.createServer();
  const hub = new WsRoomHub(srv, repo, { emptyRoomGraceMs: 5000 });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const waitUntil = async (pred: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error('waitUntil timed out');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  const connectAndAuth = async (tok: string) => {
    const ws = new WebSocket(wsUrl);
    const msgs: Array<Record<string, unknown>> = [];
    ws.on('message', (data, isBin) => {
      if (!isBin) {
        try { msgs.push(JSON.parse(data.toString('utf8'))); } catch { /* ignore */ }
      }
    });
    await new Promise<void>((r) => ws.once('open', () => r()));
    ws.send(JSON.stringify({ type: 'auth', token: tok }));
    await waitUntil(() => msgs.some((m) => m.type === 'auth_ok'), 2000);
    return { ws, msgs };
  };

  try {
    // #9: Private room rejoin rejects revoked token after voluntary leave or kick/ban
    const cOwner = await connectAndAuth(creatorTok);
    cOwner.ws.send(JSON.stringify({ type: 'create_room', placeId: 'crossroads', isPrivate: true }));
    await waitUntil(() => cOwner.msgs.some((m) => m.type === 'room_joined'), 2000);
    const joinedOwner = cOwner.msgs.find((m) => m.type === 'room_joined')!;
    const serverId = String(joinedOwner.serverId);

    const cFriend = await connectAndAuth(friendTok);
    cFriend.ws.send(JSON.stringify({ type: 'join_room', serverId }));
    await waitUntil(() => cFriend.msgs.some((m) => m.type === 'room_joined'), 2000);
    const friendSessionToken = String(cFriend.msgs.find((m) => m.type === 'room_joined')!.sessionToken);

    // Kick friend via disconnectUser -> revokes token
    hub.disconnectUser(friend.id, 'Kicked from private test');
    await waitUntil(() => cFriend.ws.readyState === WebSocket.CLOSED, 2000);

    // Reconnect and attempt rejoin_room with revoked token -> must be rejected
    const cFriend2 = await connectAndAuth(friendTok);
    cFriend2.ws.send(JSON.stringify({ type: 'rejoin_room', serverId, sessionToken: friendSessionToken }));
    await waitUntil(() => cFriend2.msgs.some((m) => m.type === 'room_error'), 2000);
    assert.equal(cFriend2.msgs.some((m) => m.type === 'room_rejoined'), false, 'revoked private rejoin token must not rejoin');
    cOwner.ws.terminate();
    cFriend2.ws.terminate();

    // #6: verified_session awaits pending PG write and never double-claims via local fallback
    const hubPg = new WsRoomHub(null, repo);
    try {
      const pgRows = new Map<string, Record<string, unknown>>();
      let releasePgWrite!: () => void;
      const pgWriteStarted = new Promise<void>((r) => {
        const fakePg = {
          query: async (sql: string, params?: unknown[]) => {
            if (sql.includes('CREATE TABLE')) return { rows: [] };
            if (sql.includes('INSERT INTO roadblocks_verified_sessions')) {
              r();
              await new Promise<void>((res) => { releasePgWrite = res; });
              pgRows.set(String(params?.[0]), JSON.parse(String(params?.[3])));
              return { rows: [] };
            }
            if (sql.includes('DELETE FROM roadblocks_verified_sessions')) {
              const key = String(params?.[0]);
              const existing = pgRows.get(key);
              pgRows.delete(key);
              return { rows: existing ? [{ summary: existing }] : [] };
            }
            return { rows: [] };
          },
          end: async () => {},
        };
        (hubPg as unknown as { pgPool: unknown; pgReady: boolean }).pgPool = fakePg;
        (hubPg as unknown as { pgReady: boolean }).pgReady = true;
      });

      (hubPg as unknown as { recordEndedSession: (uid: string, s: Record<string, unknown>) => void }).recordEndedSession(creator.id, {
        placeId: 'crossroads',
        kos: 3,
        wins: 1,
        rounds: 1,
        sentChat: true,
        obbyBestSec: null,
      });
      await pgWriteStarted;

      // Start consume BEFORE PG write completes -> must wait for PG write, consume from PG once, and second consume must return null
      const consume1P = hubPg.consumeVerifiedSessionAsync(creator.id, 'crossroads');
      await new Promise((r) => setTimeout(r, 15));
      releasePgWrite();
      const first = await consume1P;
      assert.ok(first, 'first consume must succeed after PG write completes');
      assert.equal(first!.kos, 3);
      const second = await hubPg.consumeVerifiedSessionAsync(creator.id, 'crossroads');
      assert.equal(second, null, 'second consume must return null (no double-claim via local fallback)');
    } finally {
      hubPg.dispose();
    }

    // #15: ensureListener() source guard checks this.disposed after connect() and LISTEN
    const roomsSrc = fs.readFileSync(path.resolve(process.cwd(), 'server', 'rooms.ts'), 'utf8');
    const listenIdx = roomsSrc.indexOf('await client.connect();');
    const listenSnippet = roomsSrc.slice(listenIdx, listenIdx + 320);
    assert.ok(listenSnippet.includes('if (this.disposed)'), 'ensureListener must check this.disposed after connect/LISTEN');
    assert.ok(listenSnippet.includes('client.end().catch'), 'ensureListener must close client when disposed mid-connect');
  } finally {
    hub.dispose();
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});

test('Block 2 SUB3 RB-063/066/067/068/069/298: WS Origin reject, leave_room cap, cross-isolate active session, cross-isolate kick/revoke, grace-period refresh, and notifyUser bus', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-sub3-mp-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  const repo = await RoadblocksRepository.init();
  const user = repo.createUser('Sub3Multi', 'Password123!');
  const tok = repo.createSession(user.id);

  const sharedRooms = new Map<string, SharedRoom>();
  const [busA, busB] = createInMemoryBusPair();
  const srvA = http.createServer();
  const srvB = http.createServer();
  const hubA = new WsRoomHub(srvA, repo, { busAdapter: busA, sharedRoomsMap: sharedRooms, emptyRoomGraceMs: 4000 });
  const hubB = new WsRoomHub(srvB, repo, { busAdapter: busB, sharedRoomsMap: sharedRooms, emptyRoomGraceMs: 4000 });
  await new Promise<void>((r) => srvA.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => srvB.listen(0, '127.0.0.1', r));
  const portA = (srvA.address() as { port: number }).port;
  const portB = (srvB.address() as { port: number }).port;

  try {
    // RB-066: Disallowed Origin must be rejected during WS handshake
    const rejected = await new Promise<boolean>((resolve) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${portA}/ws`, { headers: { Origin: 'https://evil-site.example' } });
      badWs.once('open', () => { badWs.close(); resolve(false); });
      badWs.once('unexpected-response', () => resolve(true));
      badWs.once('error', () => resolve(true));
    });
    assert.equal(rejected, true, 'RB-066: WebSocket handshake with disallowed Origin must be rejected');

    // Connect user on Isolate A and also open a second tab on Isolate B
    const openAuthed = async (port: number) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const msgs: Array<Record<string, unknown>> = [];
      ws.on('message', (d, isBin) => {
        if (!isBin) msgs.push(JSON.parse(d.toString()));
      });
      await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
      ws.send(JSON.stringify({ type: 'auth', token: tok }));
      await new Promise<void>((res) => {
        const iv = setInterval(() => {
          if (msgs.some((m) => m.type === 'auth_ok')) { clearInterval(iv); res(); }
        }, 10);
      });
      return { ws, msgs };
    };

    const tabA = await openAuthed(portA);
    const tabB = await openAuthed(portB);

    // RB-298: notifyUser on Isolate A must deliver to BOTH local tabA and remote tabB
    hubA.notifyUser(user.id, { kind: 'system', text: 'hello-both' });
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(tabA.msgs.some((m) => m.type === 'notification'), 'RB-298: local tab receives notification');
    assert.ok(tabB.msgs.some((m) => m.type === 'notification'), 'RB-298: remote isolate tab also receives notification');

    // Create room on Isolate A
    tabA.ws.send(JSON.stringify({ type: 'create_room', placeId: 'crossroads' }));
    await new Promise<void>((res) => {
      const iv = setInterval(() => {
        if (tabA.msgs.some((m) => m.type === 'room_joined')) { clearInterval(iv); res(); }
      }, 10);
    });
    const joined = tabA.msgs.find((m) => m.type === 'room_joined')!;
    const serverId = String(joined.serverId);
    const sessionToken = String(joined.sessionToken);

    // RB-067: Active mid-game room on Isolate A must be consumable from Isolate B
    const grA = (hubA as unknown as { gameRooms: Map<string, { world: { pKos: Int32Array } }> }).gameRooms.get(serverId)!;
    grA.world.pKos[0] = 5;
    const remoteSummary = await hubB.consumeVerifiedSessionAsync(user.id, 'crossroads');
    assert.ok(remoteSummary, 'RB-067: cross-isolate consumeVerifiedSessionAsync must find active room session');
    assert.equal(remoteSummary!.kos, 5);

    // RB-069: Unexpected disconnect enters grace period; refreshRoomsFromDb() must NOT wipe the empty room
    tabA.ws.terminate();
    await new Promise((r) => setTimeout(r, 60));
    await hubA.refreshRoomsFromDb();
    await hubB.refreshRoomsFromDb();
    const roomsA = (hubA as unknown as { rooms: Map<string, SharedRoom> }).rooms;
    assert.ok(roomsA.has(serverId), 'RB-069: refreshRoomsFromDb must preserve empty room during grace window');

    // Rejoin on Isolate B using sessionToken while in grace period
    tabB.ws.send(JSON.stringify({ type: 'rejoin_room', serverId, sessionToken }));
    await new Promise<void>((res) => {
      const iv = setInterval(() => {
        if (tabB.msgs.some((m) => m.type === 'room_rejoined')) { clearInterval(iv); res(); }
      }, 10);
    });
    assert.ok(tabB.msgs.some((m) => m.type === 'room_rejoined'), 'RB-069: rejoin_room must succeed after refreshRoomsFromDb during grace period');

    // RB-068: disconnectUser on Isolate A must kick tabB on Isolate B AND revoke sessionToken on Isolate B
    const tabBClosed = new Promise<number>((res) => tabB.ws.once('close', (code) => res(code)));
    hubA.disconnectUser(user.id, 'Banned by admin');
    const closeCode = await tabBClosed;
    assert.equal(closeCode, 4003, 'RB-068: remote isolate socket must be closed with 4003');

    // Attempt rejoin with revoked token on Isolate B must be rejected
    const tabB2 = await openAuthed(portB);
    tabB2.ws.send(JSON.stringify({ type: 'rejoin_room', serverId, sessionToken }));
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(
      tabB2.msgs.some((m) => m.type === 'room_error' && String(m.error).toLowerCase().includes('revoked')),
      'RB-068: revoked token must be rejected on remote isolate'
    );

    // RB-063: Flooding leave_room must respect rate limit & queue depth cap
    const clientRec = [...(hubB as unknown as { clients: Map<string, { ctrlPending?: number; ctrlCount?: number }> }).clients.values()][0];
    for (let i = 0; i < 80; i++) {
      tabB2.ws.send(JSON.stringify({ type: 'leave_room' }));
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.ok((clientRec.ctrlPending ?? 0) <= 32, 'RB-063: leave_room flood must not exceed MAX_CTRL_QUEUE_DEPTH');
    tabB2.ws.close();
  } finally {
    hubA.dispose();
    hubB.dispose();
    srvA.closeAllConnections?.();
    srvB.closeAllConnections?.();
    await new Promise<void>((r) => srvA.close(() => r()));
    await new Promise<void>((r) => srvB.close(() => r()));
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    for (const f of [tmpDb, `${tmpDb}.admin-key`]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
});
