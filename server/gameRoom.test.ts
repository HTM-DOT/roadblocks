import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  packBricks,
  sanitizePlaceForPublicSummary,
  sanitizePlaceForPlay,
  type PublishedPlaceRecord,
} from './types';
import { RoadblocksRepository } from './db';
import { ServerGameRoom } from './gameRoom';
import {
  encodeInputPacket,
  encodeRemoteEventPacket,
  encodePingPacket,
  encodeSnapshotPacket,
  applySnapshotPacket,
  PKT_PONG,
  PKT_REMOTE_EVENT,
  PKT_WELCOME,
} from '../src/engine/netcode';
import { WorldState, stepWorld, BF_SOLID, BTN_JUMP } from '../src/engine/physics';
import { loadMap } from '../src/engine/maps';
import { BlockScriptRuntime } from '../src/engine/scriptRuntime';
import { defaultAvatar } from '../src/engine/avatar';

function makeSamplePlace(): PublishedPlaceRecord {
  return {
    id: 'comm-sec-test',
    creatorId: 'user-creator',
    creatorName: 'BuilderPro',
    title: 'Secret Obby',
    description: 'Protected place',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [1],
    brickCount: 1,
    packedBricks: packBricks([
      { x: 0, y: 0, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 1, mat: 0, flags: BF_SOLID, tag: 'gate' },
    ]),
    scripts: [
      {
        id: 'sc-srv',
        name: 'ServerLogic',
        enabled: true,
        runContext: 'server',
        stacks: [
          [
            { id: 'h1', op: 'ev_server_event', fields: { name: 'open_gate' } },
            { id: 'm1', op: 'w_move_bricks', fields: { tag: 'gate', dx: 0, dy: 10, dz: 0 } },
            { id: 't1', op: 'p_award_tix', fields: { amt: 5 } },
            { id: 'f1', op: 'net_fire_client', fields: { target: 'Player', name: 'gate_opened', data: 'ok' } },
          ],
        ],
      },
      {
        id: 'sc-cli',
        name: 'LocalHUD',
        enabled: true,
        runContext: 'client',
        stacks: [
          [
            { id: 'h2', op: 'ev_client_event', fields: { name: 'gate_opened' } },
            { id: 'u2', op: 'ui_banner', fields: { text: 'Gate Opened!' } },
          ],
        ],
      },
    ],
    joints: [{ type: 'weld', brickA: 0, brickB: 0, breakForce: 50 }],
    copyLocked: true,
    thumbCamera: { eye: [20, 15, 20], target: [0, 0, 0] },
    thumbDataUrl: '',
    visits: 10,
    likes: 5,
    dislikes: 0,
    favorites: 2,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

test('Anti-Theft: public summaries & non-creator play responses strip server scripts and joints', () => {
  const place = makeSamplePlace();

  // 1. Public summary leaks NO bricks, scripts, joints, or customSfx
  const summary = sanitizePlaceForPublicSummary(place) as unknown as Record<string, unknown>;
  assert.equal(summary.packedBricks, undefined);
  assert.equal(summary.scripts, undefined);
  assert.equal(summary.joints, undefined);
  assert.equal(summary.copyLocked, true);
  assert.equal(summary.scriptCount, 2);

  // 2. Non-creator playing the place NEVER receives server scripts or joints
  const forStranger = sanitizePlaceForPlay(place, 'user-stranger', false);
  assert.equal(forStranger.scripts?.length, 1);
  assert.equal(forStranger.scripts?.[0].runContext, 'client');
  assert.equal(forStranger.joints?.length, 0);

  // 3. Creator receives full place (both server & client scripts + joints)
  const forCreator = sanitizePlaceForPlay(place, 'user-creator', false);
  assert.equal(forCreator.scripts?.length, 2);
  assert.equal(forCreator.joints?.length, 1);

  // 4. Official admin also receives full place
  const forAdmin = sanitizePlaceForPlay(place, 'user-admin', true);
  assert.equal(forAdmin.scripts?.length, 2);
});

test('ServerGameRoom: anti-exploit input clamping, rate limiting, secret server script execution & RemoteEvent roundtrip', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-gameroom-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  try {
  const user = repo.createUser('TesterOne', 'secret1234', 0);
  const startTix = user.tix;
  const place = makeSamplePlace();
  repo.upsertPlace(place);

  const unicastLog: Array<{ cid: string; data: Uint8Array }> = [];
  const broadcastLog: Uint8Array[] = [];

  const room = new ServerGameRoom(
    'wsrv-test',
    place.id,
    repo,
    {
      sendBinaryToClient: (cid, data) => unicastLog.push({ cid, data: new Uint8Array(data) }),
      broadcastBinaryToRoom: (data) => broadcastLog.push(new Uint8Array(data)),
    },
    false // manual stepping for deterministic test
  );

  room.addPlayer('c1', 0, user.id, user.username, defaultAvatar());
  assert.ok(unicastLog.some((m) => m.cid === 'c1' && m.data[0] === PKT_WELCOME), 'Player must receive PKT_WELCOME');

  // 1. Anti-exploit: speedhack moveX=999, moveZ=999 & illegal toolSlot=99
  const evilInput = encodeInputPacket(1, 999, 999, Number.NaN, 50, 0, 99);
  room.handleClientBinary('c1', evilInput);
  assert.ok(Math.hypot(room.world.inMoveX[0], room.world.inMoveZ[0]) <= 1.002, 'Movement vector must be clamped to unit circle');
  assert.ok(Number.isFinite(room.world.inYaw[0]), 'NaN yaw must be rejected');
  assert.ok(room.world.pToolSlot[0] <= 1, 'Illegal toolSlot must be clamped to place allowed tools');

  // 2. Binary PING -> PONG RTT handshake
  unicastLog.length = 0;
  room.handleClientBinary('c1', encodePingPacket(12345.5));
  assert.ok(unicastLog.some((m) => m.data[0] === PKT_PONG), 'ServerGameRoom must reply with PKT_PONG');

  // 3. Client fires RemoteEvent -> secret server script moves gate, awards Tix on server, and fires client event back!
  unicastLog.length = 0;
  room.handleClientBinary('c1', encodeRemoteEventPacket(0, 'open_gate', 'please'));
  room.stepServerTick();

  assert.equal(room.world.bPosY[0], 10, 'Secret server script must move gate brick authoritatively');
  assert.equal(user.tix, startTix + 5, 'Server script p_award_tix must credit authenticated user on server');
  assert.ok(
    unicastLog.some((m) => m.cid === 'c1' && m.data[0] === PKT_REMOTE_EVENT),
    'Server script net_fire_client must send PKT_REMOTE_EVENT back to player'
  );

  room.dispose();
  } finally {
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('FilteringEnabled Sandbox: client mode BlockScriptRuntime blocks all server-only mutations', () => {
  const w = new WorldState();
  w.resetPools();
  const b = w.addBrick(0, 0, 0, 4, 2, 4, 1, 1, 1, 0, BF_SOLID);
  w.setBrickTag(b, 'door');
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pHp[0] = 100;

  let awarded = 0;
  let banner = '';
  const rt = new BlockScriptRuntime({
    onAnnouncement: (t) => { banner = t; },
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: (_s, amt) => { awarded += amt; },
  });

  rt.loadScripts(
    [
      {
        id: 'evil-cli',
        name: 'EvilClientScript',
        enabled: true,
        runContext: 'client',
        stacks: [
          [
            { id: 'e1', op: 'ev_game_start', fields: {} },
            { id: 'x1', op: 'p_damage', fields: { amt: 90 } },
            { id: 'x2', op: 'p_award_tix', fields: { amt: 10 } },
            { id: 'x3', op: 'w_move_bricks', fields: { tag: 'door', dx: 50, dy: 0, dz: 0 } },
            { id: 'ok1', op: 'ui_banner', fields: { text: 'UI Allowed' } },
          ],
        ],
      },
    ],
    'client'
  );

  rt.triggerGameStart();
  rt.tick(w, 1 / 30);

  assert.equal(w.pHp[0], 100, 'Client script must NOT damage players');
  assert.equal(awarded, 0, 'Client script must NOT award Tix');
  assert.equal(w.bPosX[b], 0, 'Client script must NOT move authoritative bricks');
  assert.equal(banner, 'UI Allowed', 'Client script MUST still allow local UI opcodes');
});

test('Critic Online Movement Regressions: out-of-order input drop, key-release priority, slot reset, and zero post-stop slide', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-crit-mv-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  try {
    const room = new ServerGameRoom(
      'wsrv-mv',
      'crossroads',
      repo,
      { sendBinaryToClient: () => {}, broadcastBinaryToRoom: () => {} },
      false
    );
    room.addPlayer('pA', 0, null, 'Alpha', defaultAvatar());

    // 1. Send burst of 70 moving packets (seq 1..70), then seq 71 key-release (0,0,0) -> key-release MUST NOT be dropped!
    for (let seq = 1; seq <= 70; seq++) {
      room.handleClientBinary('pA', encodeInputPacket(seq, 1, 0, 0, 0, 0, 0));
    }
    room.handleClientBinary('pA', encodeInputPacket(71, 0, 0, 0, 0, 0, 0));
    assert.equal(room.world.inMoveX[0], 0, 'Key-release packet must NEVER be dropped by input rate limiter');

    // 2. Stale out-of-order moving packet (seq 65 < lastSeq 71) MUST be ignored
    room.handleClientBinary('pA', encodeInputPacket(65, 1, 0, 0, 0, 0, 0));
    assert.equal(room.world.inMoveX[0], 0, 'Out-of-order stale input packet must NOT make player walk on their own');

    // 3. Player A disconnects while moving; Player B joins slot 0 -> inputs must be cleanly zeroed!
    room.handleClientBinary('pA', encodeInputPacket(72, 1, 1, 0, 0, 1, 0));
    room.removePlayer('pA');
    room.addPlayer('pB', 0, null, 'Beta', defaultAvatar());
    assert.equal(room.world.inMoveX[0], 0, 'Reused slot must have zeroed inMoveX');
    assert.equal(room.world.inMoveZ[0], 0, 'Reused slot must have zeroed inMoveZ');
    assert.equal(room.world.inButtons[0], 0, 'Reused slot must have zeroed inButtons');

    // 4. Client reconciliation: stopped player at (10, 2, 0) receiving lagged server velocity vx=16 must NOT be pulled forward!
    const srv = new WorldState();
    srv.resetPools();
    srv.pConnected[0] = 1; srv.pAlive[0] = 1;
    srv.pPosX[0] = 10; srv.pPosY[0] = 2; srv.pPosZ[0] = 0;
    srv.pVelX[0] = 16; srv.pVelY[0] = 0; srv.pVelZ[0] = 0;
    const snap = encodeSnapshotPacket(srv, 10);

    const cli = new WorldState();
    cli.resetPools();
    cli.pConnected[0] = 1; cli.pAlive[0] = 1;
    cli.pPosX[0] = 10; cli.pPosY[0] = 2; cli.pPosZ[0] = 0;
    cli.inMoveX[0] = 0; cli.inMoveZ[0] = 0; // stopped!
    applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), cli, 0);
    assert.equal(cli.pPosX[0], 10, 'Stopped local player must NOT be pulled forward by lagged server velocity lead');

    // 5. Latched BTN_JUMP: seq=1 (BTN_JUMP) + seq=2 (buttons=0) arriving in same server tick must NOT lose the jump!
    // Settle Beta on ground first
    for (let t = 0; t < 20; t++) room.stepServerTick();
    const preJumpY = room.world.pPosY[0];
    room.handleClientBinary('pB', encodeInputPacket(1, 0, 0, 0, 0, BTN_JUMP, 0));
    room.handleClientBinary('pB', encodeInputPacket(2, 0, 0, 0, 0, 0, 0));
    room.stepServerTick();
    assert.ok(room.world.pVelY[0] > 10 && room.world.pPosY[0] > preJumpY, 'ServerGameRoom must latch BTN_JUMP across coalesced packets');

    // 6. ackSeq historical reconciliation at 200ms RTT:
    // Client is mid-air at (5.0, 6.0, 0) while receiving delayed snapshot for ackSeq=6 where both server & client were at (2.5, 1.0, 0)
    srv.pPosX[0] = 2.5; srv.pPosY[0] = 1.0; srv.pPosZ[0] = 0;
    srv.pVelX[0] = 16; srv.pVelY[0] = 0; srv.pVelZ[0] = 0;
    const delayedSnap = encodeSnapshotPacket(srv, 6);
    cli.pPosX[0] = 5.0; cli.pPosY[0] = 6.0; cli.pPosZ[0] = 0;
    const corr: [number, number, number] = [0, 0, 0];
    applySnapshotPacket(
      new DataView(delayedSnap.buffer, delayedSnap.byteOffset, delayedSnap.byteLength),
      cli,
      0,
      undefined,
      false,
      false,
      [2.5, 1.0, 0],
      corr
    );
    assert.equal(cli.pPosX[0], 5.0, 'Delayed snapshot matching ackSeq history must NOT pull stopped client backward');
    assert.equal(cli.pPosY[0], 6.0, 'Delayed snapshot matching ackSeq history must NOT yank jumping client downward');
    assert.deepEqual(corr, [0, 0, 0]);

    // 7. 1:1 Client-Server tick lock under TCP jitter (bursts of 3 packets + empty ticks):
    // Client walks, jumps, and stops; ServerGameRoom FIFO queue MUST match client(hist[ackSeq]) within < 0.05 studs!
    const roomJit = new ServerGameRoom(
      'wsrv-jit',
      'crossroads',
      repo,
      { sendBinaryToClient: () => {}, broadcastBinaryToRoom: () => {} },
      false
    );
    roomJit.addPlayer('pJ', 0, null, 'JitterTest', defaultAvatar());
    // Mirror exact client world & spawn
    const cWorld = new WorldState();
    loadMap(cWorld, roomJit.world.mode);
    cWorld.pConnected.fill(0); cWorld.pAlive.fill(0);
    cWorld.pConnected[0] = 1; cWorld.pAlive[0] = 1;
    cWorld.pPosX[0] = roomJit.world.pPosX[0];
    cWorld.pPosY[0] = roomJit.world.pPosY[0];
    cWorld.pPosZ[0] = roomJit.world.pPosZ[0];
    // Settle both on floor
    for (let t = 0; t < 20; t++) {
      stepWorld(cWorld, 1 / 30, undefined, true, 0);
      roomJit.stepServerTick();
    }
    const hist = new Map<number, [number, number, number]>();
    const packets: Uint8Array[] = [];
    for (let seq = 1; seq <= 24; seq++) {
      const mx = seq <= 16 ? 1 : 0;
      const btns = seq === 8 ? BTN_JUMP : 0;
      cWorld.inMoveX[0] = mx;
      cWorld.inMoveZ[0] = 0;
      cWorld.inButtons[0] = btns;
      stepWorld(cWorld, 1 / 30, undefined, true, 0);
      hist.set(seq, [cWorld.pPosX[0], cWorld.pPosY[0], cWorld.pPosZ[0]]);
      packets.push(new Uint8Array(encodeInputPacket(seq, mx, 0, 0, 0, btns, 0)));
    }
    // Deliver packets in jittery bursts of 3 followed by 2 empty ticks
    let sent = 0;
    for (let tick = 0; tick < 35; tick++) {
      if (tick % 3 === 0) {
        for (let b = 0; b < 3 && sent < packets.length; b++) {
          roomJit.handleClientBinary('pJ', packets[sent++]);
        }
      }
      roomJit.stepServerTick();
    }
    // After draining all 24 packets, server position must match client hist[24] to < 0.05 studs!
    const expected = hist.get(24)!;
    const errTotal = Math.hypot(
      roomJit.world.pPosX[0] - expected[0],
      roomJit.world.pPosY[0] - expected[1],
      roomJit.world.pPosZ[0] - expected[2]
    );
    assert.ok(errTotal < 0.05, `Server FIFO queue must match client prediction 1:1 under TCP jitter (err=${errTotal.toFixed(4)})`);
    roomJit.dispose();

    room.dispose();
  } finally {
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});
