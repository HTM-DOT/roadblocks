import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeInputPacket,
  decodeInputPacket,
  encodeSnapshotPacket,
  applySnapshotPacket,
  SnapshotInterpolator,
  DebrisInterpolator,
  ProjectileInterpolator,
  INTERP_DELAY_MS,
  encodeTagOpsPackets,
  applyTagOpsPacket,
  TAG_OP_ACTIVE,
  TAG_OP_COLOR,
  TAG_OP_ALPHA,
  TAG_OP_SOLID,
  TAG_OP_MOVE,
  TAG_OP_POS,
  TAG_OP_ANCHORED,
  TAG_OP_KILL,
  TAG_OP_MAT,
  TAG_OP_SCALE,
  TAG_OP_ROTATE,
  PKT_TAG_OP,
  PKT_WELCOME,
  PKT_JOIN,
  PKT_CHAT,
  PKT_LEAVE,
  PKT_REMOTE_EVENT,
  PKT_CLICK_BRICK,
  PKT_GUI_OP,
  PKT_GUI_CLICK,
  encodeChatPacket,
  encodeRoundPacket,
  encodeScriptHudPacket,
  encodeRemoteEventPacket,
  encodeGuiOpPacket,
  decodeGuiOpPacket,
  encodeGuiSnapshotPackets,
  encodeGuiClickPacket,
  decodeGuiClickPacket,
  DynamicBodyInterpolator,
  NetworkManager,
  reconcileLocalPlayerWithReplay,
  type ReplayBuffer,
} from './netcode';
import {
  WorldState,
  stepWorld,
  NPC_ENEMY,
  encodeNpcParam,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SFOTH,
  TOOL_ROCKET,
  TOOL_SWORD,
  PROJ_ROCKET,
  PROJ_PELLET,
  DISASTER_TSUNAMI,
  DISASTER_LIGHTNING,
  EVENT_DOUBLE_DISASTER,
  EVENT_LOW_GRAVITY,
  DISASTER_PHASE_ACTIVE,
  BF_BURNING,
  BF_KILL,
  BF_START_HIDDEN,
  BF_CLICKABLE,
  MAX_PLAYERS,
  MAX_PROJECTILES,
  MAX_DEBRIS,
} from './physics';
import { loadMap } from './maps';
import { packBricks, unpackBricks, type SerializedBrick } from '../../server/types';
import { encodeQR } from './qrcode';

test('binary input packet encodes and decodes with exact values and compact 24-byte size', () => {
  const pkt = encodeInputPacket(42, 0.75, -0.5, 1.25, -0.35, 0b0101, 2);
  assert.equal(pkt.byteLength, 24);
  const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  const dec = decodeInputPacket(view);
  assert.equal(dec.seq, 42);
  assert.ok(Math.abs(dec.moveX - 0.75) < 1e-5);
  assert.ok(Math.abs(dec.moveZ - -0.5) < 1e-5);
  assert.ok(Math.abs(dec.yaw - 1.25) < 1e-5);
  assert.ok(Math.abs(dec.pitch - -0.35) < 1e-5);
  assert.equal(dec.buttons, 0b0101);
  assert.equal(dec.toolSlot, 2);
});

test('binary snapshot packet syncs players, projectiles, debris, and destroyed bricks bitfield', () => {
  const host = new WorldState();
  host.pConnected[0] = 1;
  host.pConnected[1] = 1;
  loadMap(host, MODE_DOOMSPIRE);
  host.pPosX[0] = 12.5;
  host.pPosY[0] = 4.25;
  host.pPosZ[0] = -8.75;
  host.pKos[0] = 7;
  host.pWins[0] = 3;
  host.spawnProjectile(PROJ_ROCKET, 0, 5, 10, -4, 0, 0, -20, 2);
  host.bActive[10] = 0; // simulate destroyed brick
  host.spawnDebris(3, 6, -2, 1, 2, 3, 1, 1, 1, 0.8, 0.2, 0.1);

  const pkt = encodeSnapshotPacket(host, 99);
  assert.ok(pkt.byteLength > 40 && pkt.byteLength < 1600, `Unexpected snapshot size: ${pkt.byteLength}`);

  const client = new WorldState();
  loadMap(client, MODE_DOOMSPIRE);
  const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  const ack = applySnapshotPacket(view, client, 1);

  assert.equal(ack, 99);
  assert.ok(Math.abs(client.pPosX[0] - 12.5) < 0.01);
  assert.ok(Math.abs(client.pPosY[0] - 4.25) < 0.01);
  assert.equal(client.pKos[0], 7);
  assert.equal(client.pWins[0], 3);
  assert.equal(client.bActive[10], 0, 'Destroyed brick bit must replicate to client');
  assert.equal(client.prActive[0], 1, 'Projectile must replicate to client');
  assert.equal(client.dActive[0], 1, 'Debris must replicate to client');
});

test('SnapshotInterpolator smoothly interpolates remote avatars across 100ms window', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  const interp = new SnapshotInterpolator();

  w.pPosX[0] = 0;
  interp.pushSnapshot(1000, w);
  w.pPosX[0] = 10;
  interp.pushSnapshot(1100, w);

  // Sample at now = 1150 -> renderTime = 1150 - 100 = 1050 (midpoint = 5.0)
  interp.sampleRemotePlayers(1050 + INTERP_DELAY_MS, 1, w);
  assert.ok(Math.abs(w.pPosX[0] - 5.0) < 0.05, `Expected interpolated x ~5.0, got ${w.pPosX[0]}`);
});

test('procedural QR code encoder generates valid finder-patterned square matrix', () => {
  const qr = encodeQR('Z_TEST_WEBRTC_SDP_INVITE_CODE_12345');
  assert.ok(qr.size >= 21 && (qr.size - 17) % 4 === 0, `Invalid QR size: ${qr.size}`);
  // Verify top-left finder pattern center (3,3) is dark and border (0,0) is dark
  assert.equal(qr.modules[0], 1);
  assert.equal(qr.modules[3 * qr.size + 3], 1);
  assert.equal(qr.modules[1 * qr.size + 1], 0);
});

test('binary snapshot replicates Natural Disaster mapId, roundId, events, lightning, tsunami, and uint16 BF_BURNING + >160 brick deltas', () => {
  const host = new WorldState();
  host.pConnected[0] = 1;
  host.pConnected[1] = 1;
  loadMap(host, MODE_DISASTER, DISASTER_TSUNAMI, 3);
  host.disasterType2 = DISASTER_LIGHTNING;
  host.disasterEvent = EVENT_DOUBLE_DISASTER;
  host.disasterPhase = DISASTER_PHASE_ACTIVE;
  host.roundId = 7;
  host.tsunamiActive = 1;
  host.tsunamiDir = -1;
  host.tsunamiX = 14.5;
  host.lightningX = 6.25;
  host.lightningY = 4.0;
  host.lightningZ = -9.5;
  host.lightningWarnTimer = 0.85;
  host.disasterGraceTimer = 4.2;
  // Mark brick 5 burning and change 180 bricks to verify round-robin pagination
  host.bFlags[5] |= BF_BURNING;
  host.markBrickChanged(5);
  const limit = Math.min(host.brickCount, 185);
  for (let b = 6; b < limit; b++) {
    host.setBrickActive(b, 0);
  }

  const client = new WorldState();
  loadMap(client, MODE_DISASTER, DISASTER_TSUNAMI, 0); // starts on different mapId!
  let reloadedMap = -1;
  let reloadedRound = -1;

  // Send 2 snapshots so round-robin covers >160 changed bricks
  for (let s = 0; s < 2; s++) {
    const pkt = encodeSnapshotPacket(host, 10 + s);
    const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
    applySnapshotPacket(view, client, 1, (_m, _d, mapId, roundId) => {
      reloadedMap = mapId;
      reloadedRound = roundId;
      loadMap(client, MODE_DISASTER, DISASTER_TSUNAMI, mapId);
    });
  }

  assert.equal(reloadedMap, 3, 'Client must detect same-mode map rotation via disasterMapId');
  assert.equal(reloadedRound, 7, 'Client must detect roundId change');
  assert.equal(client.disasterType2, DISASTER_LIGHTNING);
  assert.equal(client.disasterEvent, EVENT_DOUBLE_DISASTER);
  assert.equal(client.tsunamiActive, 1);
  assert.equal(client.tsunamiDir, -1);
  assert.ok(Math.abs(client.tsunamiX - 14.5) < 0.01);
  assert.ok(Math.abs(client.lightningX - 6.25) < 0.01);
  assert.ok(Math.abs(client.lightningWarnTimer - 0.85) < 0.01);
  assert.ok(Math.abs(client.disasterGraceTimer - 4.2) < 0.15, "disasterGraceTimer must replicate to clients");
  assert.ok((client.bFlags[5] & BF_BURNING) !== 0, 'uint16 BF_BURNING flag must replicate');
  if (limit > 170) {
    assert.equal(client.bActive[limit - 1], 0, 'Brick #170+ must replicate via round-robin pagination');
  }

  // Verify Low Gravity client prediction sync
  host.disasterEvent = EVENT_LOW_GRAVITY;
  const pkt2 = encodeSnapshotPacket(host, 12);
  applySnapshotPacket(new DataView(pkt2.buffer, pkt2.byteOffset, pkt2.byteLength), client, 1);
  assert.equal(client.gravity, 27.0, 'Client gravity must derive from replicated EVENT_LOW_GRAVITY');
});


test('Engine Upgrade: binary snapshot replicates atmospherePreset cleanly', () => {
  const host = new WorldState();
  const client = new WorldState();
  host.pConnected[0] = 1;
  client.pConnected[0] = 1;
  host.atmospherePreset = 'volcano';
  const pkt = encodeSnapshotPacket(host, 42);
  applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), client, 0);
  assert.equal(client.atmospherePreset, 'volcano');
  host.atmospherePreset = '';
  const pkt2 = encodeSnapshotPacket(host, 43);
  applySnapshotPacket(new DataView(pkt2.buffer, pkt2.byteOffset, pkt2.byteLength), client, 0);
  assert.equal(client.atmospherePreset, '');
});


import { packSmallestThreeQuat, unpackSmallestThreeQuat } from './netcode';
import { BF_SOLID, BF_DYNAMIC } from './physics';

test('Phase 4: smallest-three 6-byte quaternion compression & awake dynamic rigid-body replication', () => {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  const out = new Float32Array(4);

  // Test arbitrary normalized quaternion
  const raw = [0.27, -0.65, 0.38, 0.60];
  const len = Math.hypot(...raw);
  const q = raw.map((v) => v / len);
  packSmallestThreeQuat(view, 0, q[0], q[1], q[2], q[3]);
  unpackSmallestThreeQuat(view, 0, out, 0);

  // Quaternions q and -q represent the same orientation (dot product near ±1)
  const dot = Math.abs(q[0] * out[0] + q[1] * out[1] + q[2] * out[2] + q[3] * out[3]);
  assert.ok(dot > 0.9999, `quaternion dot accuracy too low: ${dot}`);

  // Test full snapshot replication of an awake BF_DYNAMIC brick
  const host = new WorldState();
  host.resetPools();
  const b = host.addBrick(12.5, 8.25, -4.5, 2, 2, 2, 1, 0.5, 0.2, 0, BF_SOLID | BF_DYNAMIC);
  host.bAwake[b] = 1;
  host.setBrickQuat(b, q[0], q[1], q[2], q[3]);

  const client = new WorldState();
  client.resetPools();
  client.addBrick(0, 0, 0, 2, 2, 2, 1, 0.5, 0.2, 0, BF_SOLID | BF_DYNAMIC);

  const snap = encodeSnapshotPacket(host, 1);
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);

  assert.ok(Math.abs(client.bPosX[0] - 12.5) < 0.05);
  assert.ok(Math.abs(client.bPosY[0] - 8.25) < 0.05);
  assert.ok(Math.abs(client.bPosZ[0] - -4.5) < 0.05);
  const cdot = Math.abs(
    q[0] * client.bQuat[0] + q[1] * client.bQuat[1] + q[2] * client.bQuat[2] + q[3] * client.bQuat[3]
  );
  assert.ok(cdot > 0.999, `replicated dynamic brick quaternion diverged: dot=${cdot}`);
});

test('Debris survival, quaternion replication & DebrisInterpolator 60-144Hz smoothing', () => {
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pConnected[1] = 1;
  const dId = host.spawnDebris(4, 10, -6, 2, 5, -1, 1.5, 1.5, 1.5, 0.9, 0.3, 0.2, 0, 6.0);
  const s30 = Math.sin(Math.PI / 6);
  const c30 = Math.cos(Math.PI / 6);
  host.dQuat[dId * 4] = s30;
  host.dQuat[dId * 4 + 1] = 0;
  host.dQuat[dId * 4 + 2] = 0;
  host.dQuat[dId * 4 + 3] = c30;

  const client = new WorldState();
  client.resetPools();
  client.pConnected[0] = 1; client.pAlive[0] = 1;
  client.pConnected[1] = 1; client.pAlive[1] = 1;
  const dInterp = new DebrisInterpolator();

  dInterp.beginSnapshot();
  const snap1 = encodeSnapshotPacket(host, 1);
  applySnapshotPacket(
    new DataView(snap1.buffer, snap1.byteOffset, snap1.byteLength),
    client,
    1,
    undefined, false, false, null, undefined, undefined, undefined,
    (id, x, y, z, qx, qy, qz, qw) => dInterp.pushDebris(id, 1000, x, y, z, qx, qy, qz, qw)
  );
  dInterp.endSnapshot();

  assert.equal(client.dActive[dId], 1);
  assert.ok(client.dLife[dId] >= 1.5, 'Replicated debris must have valid dLife so it does not blink/expire');
  const dDot = Math.abs(
    s30 * client.dQuat[dId * 4] + 0 * client.dQuat[dId * 4 + 1] + 0 * client.dQuat[dId * 4 + 2] + c30 * client.dQuat[dId * 4 + 3]
  );
  assert.ok(dDot > 0.999, `Replicated debris quaternion must match host: dot=${dDot}`);

  // Run multiple 30 Hz client simulation ticks — replicated debris MUST stay alive (no blinking/vanishing!)
  for (let t = 0; t < 15; t++) {
    stepWorld(client, 1 / 30, undefined, true, 1);
  }
  assert.equal(client.dActive[dId], 1, 'Client stepWorld must NOT kill or drop replicated debris');

  // Second snapshot moves debris to x=14 -> verify midpoint interpolation & clean restore
  host.dPosX[dId] = 14;
  dInterp.beginSnapshot();
  const snap2 = encodeSnapshotPacket(host, 2);
  applySnapshotPacket(
    new DataView(snap2.buffer, snap2.byteOffset, snap2.byteLength),
    client,
    1,
    undefined, false, false, null, undefined, undefined, undefined,
    (id, x, y, z, qx, qy, qz, qw) => dInterp.pushDebris(id, 1050, x, y, z, qx, qy, qz, qw)
  );
  dInterp.endSnapshot();

  const applied = dInterp.applyForRender(1075, client);
  assert.equal(applied, true);
  assert.ok(Math.abs(client.dPosX[dId] - 9.0) < 0.05, `DebrisInterpolator midpoint expected ~9.0, got ${client.dPosX[dId]}`);
  dInterp.restoreAfterRender(client);
  assert.ok(Math.abs(client.dPosX[dId] - 14.0) < 0.05, 'Debris position must restore cleanly after render');
});

test('Projectile velocity replication, client tool safety & ProjectileInterpolator seamless local handoff', () => {
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1; host.pAlive[0] = 1;
  host.pConnected[1] = 1; host.pAlive[1] = 1;
  // Rocket spawned at (10, 5, 0) traveling +X at 56 studs/s; after 100ms it is at x = 15.6
  host.spawnProjectile(PROJ_ROCKET, 1, 15.6, 5, 0, 56, 0, 0, 4.0);

  const client = new WorldState();
  client.resetPools();
  loadMap(client, MODE_DOOMSPIRE);
  client.pConnected[0] = 1; client.pAlive[0] = 1; client.pHp[0] = 100;
  client.pConnected[1] = 1; client.pAlive[1] = 1; client.pHp[1] = 100;
  // Aim player 1 along +X (yaw = pi/2, pitch = 0) from (7.8, 2, 0) -> muzzle at (10, 5, 0)
  client.pPosX[1] = 7.8;
  client.pPosY[1] = 2.0;
  client.pPosZ[1] = 0;
  client.pYaw[1] = Math.PI * 0.5;
  client.pPitch[1] = 0;

  // Client firing Rocket Launcher must call onLocalProjectilePred instead of polluting world.prActive
  client.pToolSlot[1] = 1; // TOOL_ROCKET in MODE_DOOMSPIRE
  assert.equal(client.getEquippedToolId(1), TOOL_ROCKET);
  const pInterp = new ProjectileInterpolator();
  let localPredCount = 0;
  client.usePlayerTool(1, false, {
    onLocalProjectilePred: (type, owner, x, y, z, vx, vy, vz) => {
      localPredCount++;
      pInterp.spawnLocalPredicted(type, owner, x, y, z, vx, vy, vz, 1000);
    },
  }, true);
  assert.equal(localPredCount, 1, 'Client ranged tool use must invoke onLocalProjectilePred');
  assert.equal(client.prActive.reduce((a, b) => a + b, 0), 0, 'Client ranged tool use must NOT inject ghost projectiles into world.prActive');

  // Verify local predicted bullet renders immediately in an unused slot and cleans up on restore
  assert.equal(pInterp.applyForRender(1050, client), true);
  let visibleCount = 0;
  for (let i = 0; i < MAX_PROJECTILES; i++) visibleCount += client.prActive[i];
  assert.equal(visibleCount, 1, 'Local predicted tracer must render at 0ms before server snapshot arrives');
  pInterp.restoreAfterRender(client);
  visibleCount = 0;
  for (let i = 0; i < MAX_PROJECTILES; i++) visibleCount += client.prActive[i];
  assert.equal(visibleCount, 0, 'Temporary local predicted slot must clear cleanly in restoreAfterRender');

  // Server snapshot arrives containing authoritative projectile for owner=1 -> hands off cleanly (only 1 visible bullet)
  const snap = encodeSnapshotPacket(host, 5);
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);
  assert.equal(client.prActive[0], 1);
  assert.equal(client.prOwner[0], 1);
  assert.ok(Math.abs(client.prVelX[0] - 56) < 0.1, `Projectile velocity must replicate (got ${client.prVelX[0]})`);

  pInterp.onSnapshot(1100, client, 1);
  pInterp.applyForRender(1125, client);
  visibleCount = 0;
  for (let i = 0; i < MAX_PROJECTILES; i++) visibleCount += client.prActive[i];
  assert.equal(visibleCount, 1, 'Handoff must render exactly 1 bullet (no double bullet / blink)');
  assert.ok(client.prPosX[0] > 16.5, `Projectile must smoothly extrapolate at 60-144Hz (got x=${client.prPosX[0]})`);
  pInterp.restoreAfterRender(client);
  assert.ok(Math.abs(client.prPosX[0] - 15.6) < 0.05, 'Server projectile pos must restore after render');

  // Client sword attack must NOT deal fake damage
  client.mode = MODE_SFOTH;
  client.pToolSlot[1] = 1;
  assert.equal(client.getEquippedToolId(1), TOOL_SWORD);
  client.pPosX[0] = 0; client.pPosY[0] = 2; client.pPosZ[0] = 2.0;
  client.pPosX[1] = 0; client.pPosY[1] = 2; client.pPosZ[1] = 0;
  client.pYaw[1] = 0;
  client.pCooldown[1] = 0;
  client.usePlayerTool(1, true, undefined, true);
  assert.equal(client.pHp[0], 100, 'Client-predicted sword swing must never deal damage');
});

test('Large snapshot stress: 160 deltas + 48 debris + 24 projectiles + 32 awake dynamic bodies never truncates dynCount or gravity', () => {
  const host = new WorldState();
  host.resetPools();
  host.gravity = 42.5;
  for (let p = 0; p < 8; p++) {
    host.pConnected[p] = 1;
    host.pAlive[p] = 1;
  }
  for (let i = 0; i < 200; i++) {
    const idx = host.addBrick(i * 2, 5, 0, 2, 2, 2, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_DYNAMIC);
    if (i < 160) host.markBrickChanged(idx);
    host.bAwake[idx] = (i >= 160 && i < 192) ? 1 : 0;
  }
  for (let i = 0; i < 24; i++) {
    host.spawnProjectile(PROJ_PELLET, 0, i, 4, 0, 10, 2, -5, 2);
  }
  for (let i = 0; i < MAX_DEBRIS; i++) {
    host.spawnDebris(i, 3, 1, 1, 2, 3, 0.5, 0.5, 0.5, 1, 0, 0);
  }

  const pkt = encodeSnapshotPacket(host, 77);
  assert.ok(pkt.byteLength < 8192, `Large snapshot must fit inside 8192B buffer (got ${pkt.byteLength}B)`);

  const client = new WorldState();
  client.resetPools();
  for (let i = 0; i < 200; i++) {
    client.addBrick(0, 0, 0, 2, 2, 2, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_DYNAMIC);
  }
  applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), client, 0);
  assert.ok(Math.abs(client.bPosX[191] - 191 * 2) < 0.05, 'All 32 awake dynamic bricks must replicate without truncation');
  assert.ok(Math.abs(client.gravity - 42.5) < 1e-4, 'Trailing world.gravity must never be truncated');
});

test('PKT_TAG_OP roundtrip & bDirtyList priority jumps ahead of 500-brick backlog', () => {
  const host = new WorldState();
  host.resetPools();
  for (let i = 0; i < 600; i++) {
    const idx = host.addBrick(i, 2, 0, 2, 2, 2, 0.5, 0.5, 0.5, 0, BF_SOLID);
    if (i < 10) host.setBrickTag(idx, 'led_panel');
    if (i >= 10 && i < 15) host.setBrickTag(idx, 'moving_gate');
  }
  // Saturate bChangedList with 500 previously changed bricks and drain their initial dirty flags
  for (let i = 100; i < 600; i++) {
    host.markBrickChanged(i);
  }
  while (host.bDirtyCount > 0) encodeSnapshotPacket(host, 1);

  // Now mutate 5 brand-new bricks at indices 20..24 -> NEXT single snapshot MUST deliver all 5 immediately!
  for (let i = 20; i < 25; i++) {
    host.setBrickActive(i, 0);
  }
  const client = new WorldState();
  client.resetPools();
  for (let i = 0; i < 600; i++) {
    const idx = client.addBrick(i, 2, 0, 2, 2, 2, 0.5, 0.5, 0.5, 0, BF_SOLID);
    if (i < 10) client.setBrickTag(idx, 'led_panel');
    if (i >= 10 && i < 15) client.setBrickTag(idx, 'moving_gate');
  }
  const snap = encodeSnapshotPacket(host, 2);
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 0);
  for (let i = 20; i < 25; i++) {
    assert.equal(client.bActive[i], 0, `Freshly dirty brick ${i} must replicate on very next snapshot despite 500-brick backlog`);
  }

  // Test all 8 PKT_TAG_OP mutations
  const chunks = encodeTagOpsPackets([
    { op: TAG_OP_ACTIVE, tag: 'led_panel', a: 0, b: 0, c: 0 },
    { op: TAG_OP_COLOR, tag: 'led_panel', a: 1, b: 0.2, c: 0.4 },
    { op: TAG_OP_ALPHA, tag: 'led_panel', a: 0.5, b: 0, c: 0 },
    { op: TAG_OP_SOLID, tag: 'led_panel', a: 0, b: 0, c: 0 },
    { op: TAG_OP_KILL, tag: 'led_panel', a: 1, b: 0, c: 0 },
    { op: TAG_OP_ANCHORED, tag: 'led_panel', a: 0, b: 0, c: 0 },
    { op: TAG_OP_POS, tag: 'moving_gate', a: 25, b: 12, c: -4 },
    { op: TAG_OP_MOVE, tag: 'moving_gate', a: 1.5, b: -2, c: 0.5 },
  ]);
  assert.equal(chunks.length, 1);
  const v = new DataView(chunks[0].buffer, chunks[0].byteOffset, chunks[0].byteLength);
  const applied = applyTagOpsPacket(v, chunks[0], client);
  assert.equal(applied, 8);
  assert.equal(client.bActive[0], 0);
  assert.ok(Math.abs(client.bColR[0] - 1.0) < 0.01);
  assert.ok(Math.abs(client.bAlpha[0] - 0.5) < 0.02);
  assert.ok((client.bFlags[0] & BF_KILL) !== 0);
  assert.ok((client.bFlags[0] & BF_DYNAMIC) !== 0);
  assert.ok(Math.abs(client.bPosX[10] - 26.5) < 0.01);
  assert.ok(Math.abs(client.bPosY[10] - 10.0) < 0.01);
});

test('remote player pGrounded replicates in snapshot and advances remote pAnimPhase during client stepWorld', () => {
  const host = new WorldState();
  host.resetPools();
  host.mode = MODE_SFOTH;
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;
  host.pGrounded[0] = 1;
  host.pVelX[0] = 12.0;
  host.pVelZ[0] = 0;

  host.pConnected[1] = 1;
  host.pAlive[1] = 1;
  host.pGrounded[1] = 1;

  const snap = encodeSnapshotPacket(host, 5);
  const client = new WorldState();
  client.resetPools();
  client.mode = MODE_SFOTH;
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);

  assert.equal(client.pGrounded[0], 1, 'Remote slot 0 pGrounded must replicate to client');
  assert.equal(client.pAnimPhase[0], 0);
  stepWorld(client, 1 / 30, undefined, true, 1);
  assert.ok(client.pAnimPhase[0] > 0.1, `Remote walking player pAnimPhase must advance on client, got ${client.pAnimPhase[0]}`);
});

test('pSeatedBrick snapshot roundtrip preserves brick indices >= 32768 without Int16 wrap', () => {
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;
  host.pSeatedBrick[0] = 40_000;

  const snap = encodeSnapshotPacket(host, 10);
  const client = new WorldState();
  client.resetPools();
  client.brickCount = 40_001;
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);

  assert.equal(client.pSeatedBrick[0], 40_000, 'pSeatedBrick must use Uint16 on wire so indices 32768..65534 do not wrap negative');
});

test('snapshot replicates NPC pool (position, yaw, hp, mode)', () => {
  const host = new WorldState();
  host.pConnected[0] = 1;
  loadMap(host, MODE_DOOMSPIRE);
  const n = host.spawnNpc(10, 3, -6, encodeNpcParam(NPC_ENEMY, 200, 10, 12), 3);
  host.nYaw[n] = 1.25;
  host.nHp[n] = 100;
  const pkt = encodeSnapshotPacket(host, 1);
  const client = new WorldState();
  loadMap(client, MODE_DOOMSPIRE);
  applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), client, 1);
  assert.equal(client.npcCount, 1);
  assert.equal(client.nMode[0], NPC_ENEMY);
  assert.ok(Math.abs(client.nPosX[0] - 10) < 0.05 && Math.abs(client.nPosY[0] - 3) < 0.05 && Math.abs(client.nPosZ[0] + 6) < 0.05);
  assert.ok(Math.abs(client.nYaw[0] - 1.25) < 0.01);
  assert.ok(client.nHp[0] > 0, 'Alive NPC must replicate as alive');
  assert.equal(client.nColor[0], 3, 'Torso color must replicate');
});

test('gui op round-trips', () => {
  const op = { t: 'text' as const, n: 'HUD', v: 'hi' };
  const pkt = encodeGuiOpPacket(op);
  assert.equal(pkt[0], PKT_GUI_OP);
  assert.deepEqual(decodeGuiOpPacket(pkt), op);
  const snap = { t: 'snapshot' as const, s: { HUD: { text: 'hi', visible: false, items: [{ id: 'a', icon: 'sword', text: 'x' }] } } };
  assert.deepEqual(decodeGuiOpPacket(encodeGuiOpPacket(snap)), snap);
});

test('decode rejects garbage', () => {
  const enc = (s: string) => [...new TextEncoder().encode(s)];
  const bad: Uint8Array[] = [
    new Uint8Array(0),
    Uint8Array.of(PKT_GUI_OP),
    Uint8Array.of(PKT_GUI_OP, 0xff, 0xfe),
    Uint8Array.from([PKT_GUI_OP, ...enc('{nope')]),
    Uint8Array.from([PKT_GUI_OP, ...enc('[1,2]')]),
    Uint8Array.from([PKT_GUI_OP, ...enc('null')]),
    Uint8Array.from([PKT_GUI_OP, ...enc('{"t":"bogus"}')]),
    Uint8Array.from([PKT_GUI_OP, ...enc('{"t":"snapshot"}')]),
    Uint8Array.from([PKT_GUI_OP + 1, ...enc('{"t":"vis","n":"A","v":"show"}')]),
  ];
  for (const b of bad) assert.equal(decodeGuiOpPacket(b), null);
});

test('large snapshots split into packets of at most 16 KB that merge back', () => {
  const s: Record<string, { text: string }> = {};
  for (let i = 0; i < 300; i++) s[`el${i}`] = { text: 'x'.repeat(200) };
  const pkts = encodeGuiSnapshotPackets(s);
  assert.ok(pkts.length > 1);
  const merged: Record<string, unknown> = {};
  for (const p of pkts) {
    assert.ok(p.byteLength <= 16 * 1024);
    const m = decodeGuiOpPacket(p);
    assert.ok(m && m.t === 'snapshot');
    Object.assign(merged, m.s);
  }
  assert.deepEqual(merged, s);
});

test('gui click round-trips and validates name and item id', () => {
  assert.deepEqual(decodeGuiClickPacket(encodeGuiClickPacket('Buy')), { name: 'Buy' });
  assert.deepEqual(decodeGuiClickPacket(encodeGuiClickPacket('Shop', 'sword')), { name: 'Shop', itemId: 'sword' });
  assert.deepEqual(decodeGuiClickPacket(encodeGuiClickPacket('Shop', '')), { name: 'Shop', itemId: '' });
  assert.equal(decodeGuiClickPacket(encodeGuiClickPacket('x'.repeat(33))), null);
  assert.equal(decodeGuiClickPacket(encodeGuiClickPacket('Shop', 'i'.repeat(49))), null);
  assert.equal(decodeGuiClickPacket(encodeGuiClickPacket('')), null);
  assert.equal(decodeGuiClickPacket(Uint8Array.of(PKT_GUI_CLICK)), null);
  assert.equal(decodeGuiClickPacket(Uint8Array.of(PKT_GUI_CLICK, 5, 0, 65)), null, 'declared length past end');
  assert.equal(decodeGuiClickPacket(Uint8Array.of(PKT_GUI_OP, 1, 0, 65)), null, 'wrong kind byte');
});

test('Track C #5: round-robin projectile and debris snapshot cursors replicate >24 projectiles and >48 debris across ticks', () => {
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;

  for (let i = 0; i < 36; i++) {
    host.prActive[i] = 1;
    host.prType[i] = PROJ_ROCKET;
    host.prOwner[i] = 0;
    host.prPosX[i] = i + 1;
    host.prPosY[i] = 5;
    host.prPosZ[i] = 0;
  }
  for (let i = 0; i < 72; i++) {
    host.dActive[i] = 1;
    host.dPosX[i] = i + 1;
    host.dPosY[i] = 4;
    host.dPosZ[i] = 0;
    host.dHalfX[i] = 0.5;
    host.dHalfY[i] = 0.5;
    host.dHalfZ[i] = 0.5;
    host.dQuat[i * 4 + 3] = 1;
  }

  const seenProj = new Set<number>();
  const seenDeb = new Set<number>();
  for (let tick = 1; tick <= 2; tick++) {
    const snap = new Uint8Array(encodeSnapshotPacket(host, tick));
    const client = new WorldState();
    client.resetPools();
    applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);
    for (let i = 0; i < 36; i++) if (client.prActive[i]) seenProj.add(i);
    for (let i = 0; i < 72; i++) if (client.dActive[i]) seenDeb.add(i);
  }
  assert.equal(seenProj.size, 36, `Expected all 36 active projectiles across 2 ticks, got ${seenProj.size}`);
  assert.equal(seenDeb.size, 72, `Expected all 72 active debris across 2 ticks, got ${seenDeb.size}`);
});

test('Track C #23: DynamicBodyInterpolator evicts stale/inactive bodies after 256+ distinct dynamic bricks', () => {
  const world = new WorldState();
  world.resetPools();
  for (let i = 0; i < 300; i++) {
    world.addBrick(i * 2, 2, 0, 1, 1, 1, 1, 0.5, 0.2, 0, BF_SOLID | BF_DYNAMIC);
  }
  const interp = new DynamicBodyInterpolator();
  for (let i = 0; i < 300; i++) {
    interp.pushDynamicBody(i, 1000 + i * 10, i * 2, 2, 0, 0, 0, 0, 1);
  }
  assert.ok(interp.count <= 256, `count must stay <= 256 (got ${interp.count})`);
  // Brick 299 must NOT be dropped due to saturation; pushing a second sample should interpolate it
  const t2 = 1000 + 299 * 10 + 40;
  interp.pushDynamicBody(299, t2, 299 * 2 + 10, 2, 0, 0, 0, 0, 1);
  world.bPosX[299] = 299 * 2 + 10;
  interp.applyForRender(t2 + 20, world);
  assert.ok(
    world.bPosX[299] > 299 * 2 + 1 && world.bPosX[299] < 299 * 2 + 9,
    `Brick 299 must be actively interpolated after eviction (got x=${world.bPosX[299]})`
  );
  interp.restoreAfterRender(world);

  // Deactivating a brick must allow restoreAfterRender to evict it
  const beforeCount = interp.count;
  world.bActive[299] = 0;
  interp.applyForRender(t2 + 50, world);
  interp.restoreAfterRender(world);
  assert.ok(interp.count < beforeCount, 'Inactive dynamic brick must be evicted on restoreAfterRender');
});

test('Track C #20: P2P handleHostPacket sanitizes NaN/Infinity and clamps movement vector to unit disk', () => {
  const world = new WorldState();
  world.resetPools();
  const net = new NetworkManager(world, {
    onChat: () => {},
    onRoundSync: () => {},
    onStatusChange: () => {},
    onPeerCountChange: () => {},
  });
  (net as unknown as { peers: Array<{ id: string; slot: number; lastSeq: number; lastSeenMs: number }> }).peers.push({
    id: 'peer-evil',
    slot: 1,
    lastSeq: 0,
    lastSeenMs: 0,
  });
  world.inYaw[1] = 0.5;
  world.inPitch[1] = 0.1;

  const evil = new Uint8Array(encodeInputPacket(1, Number.NaN, 999, Number.POSITIVE_INFINITY, 99, 0, 99));
  (net as unknown as { handleHostPacket: (id: string, u8: Uint8Array, reply: (d: Uint8Array) => void) => void }).handleHostPacket(
    'peer-evil',
    evil,
    () => {}
  );
  assert.ok(Number.isFinite(world.inMoveX[1]), 'inMoveX must be finite');
  assert.ok(Number.isFinite(world.inMoveZ[1]), 'inMoveZ must be finite');
  assert.ok(Math.hypot(world.inMoveX[1], world.inMoveZ[1]) <= 1.001, 'Movement must be clamped to unit disk');
  assert.ok(Number.isFinite(world.inYaw[1]), 'inYaw must reject Infinity/NaN');
  assert.ok(Math.abs(world.inPitch[1]) <= 1.56, 'inPitch must be clamped');
  assert.ok(world.pToolSlot[1] <= 15, 'pToolSlot must be clamped');
});

test('Track C #22: replay reconciliation corrects missed ackSeq >0.5 studs and preserves coyote/jumpBuf', () => {
  const world = new WorldState();
  world.resetPools();
  world.addBrick(0, -1, 0, 120, 2, 120, 0.5, 0.5, 0.5, 0, BF_SOLID);
  world.rebuildSpatialGrid();
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;
  world.pPosX[0] = 0; world.pPosY[0] = 2; world.pPosZ[0] = 0;

  const buf: ReplayBuffer = {
    predSeq: new Uint32Array(64),
    predX: new Float32Array(64),
    predY: new Float32Array(64),
    predZ: new Float32Array(64),
    predMoveX: new Float32Array(64),
    predMoveZ: new Float32Array(64),
    predYaw: new Float32Array(64),
    predPitch: new Float32Array(64),
    predButtons: new Uint8Array(64),
    predPrevButtons: new Uint8Array(64),
  };

  // Missed ackSeq (predSeq[hi] !== ackSeq) with 3.0 stud error must NOT be silently ignored
  const renderErr: [number, number, number] = [0, 0, 0];
  reconcileLocalPlayerWithReplay(
    world,
    0,
    99,
    100,
    new Float32Array([3.0, 2.0, 0, 0, 0, 0, 1]),
    buf,
    renderErr
  );
  assert.ok(world.pPosX[0] > 0.5, `Expected position to move toward server (got ${world.pPosX[0]})`);
  assert.ok(Math.abs(renderErr[0]) > 0.1, 'Smooth correction must record visual renderErr offset');

  // Matching ackSeq replay must preserve pCoyote and pJumpBuf when airborne
  const ack = 10;
  const hi = ack & 63;
  buf.predSeq[hi] = ack;
  buf.predX[hi] = 0; buf.predY[hi] = 5; buf.predZ[hi] = 0;
  world.pPosX[0] = 0; world.pPosY[0] = 5; world.pPosZ[0] = 0;
  world.pCoyote[0] = 0.09;
  world.pJumpBuf[0] = 0.08;
  reconcileLocalPlayerWithReplay(
    world,
    0,
    ack,
    ack,
    new Float32Array([1.0, 5.0, 0, 0, 0, 0, 0]),
    buf,
    [0, 0, 0]
  );
  assert.ok(world.pCoyote[0] > 0.05, `pCoyote must be preserved across replay (got ${world.pCoyote[0]})`);
  assert.ok(world.pJumpBuf[0] > 0.05, `pJumpBuf must be preserved across replay (got ${world.pJumpBuf[0]})`);
});

test('Wave 2 #22: ReplayBuffer preserves predToolSlot and respects authoritative pSeatedBrick on mismatch', () => {
  const world = new WorldState();
  world.resetPools();
  world.addBrick(0, -1, 0, 120, 2, 120, 0.5, 0.5, 0.5, 0, BF_SOLID);
  world.rebuildSpatialGrid();
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;
  world.pPosX[0] = 0; world.pPosY[0] = 2; world.pPosZ[0] = 0;

  const buf: ReplayBuffer = {
    predSeq: new Uint32Array(64),
    predX: new Float32Array(64),
    predY: new Float32Array(64),
    predZ: new Float32Array(64),
    predMoveX: new Float32Array(64),
    predMoveZ: new Float32Array(64),
    predYaw: new Float32Array(64),
    predPitch: new Float32Array(64),
    predButtons: new Uint8Array(64),
    predPrevButtons: new Uint8Array(64),
    predCoyote: new Float32Array(64),
    predJumpBuf: new Float32Array(64),
    predToolSlot: new Uint8Array(64),
    predSeatedBrick: new Int32Array(64).fill(-1),
  };

  const ack = 5;
  const hi = ack & 63;
  buf.predSeq[hi] = ack;
  buf.predX[hi] = 0; buf.predY[hi] = 2; buf.predZ[hi] = 0;
  buf.predToolSlot![hi] = 2;
  buf.predSeatedBrick![hi] = 0; // Client predicted seated on brick 0

  // Authoritative server says player is NOT seated (-1) even with identical position
  world.pToolSlot[0] = 0;
  world.pSeatedBrick[0] = -1;

  reconcileLocalPlayerWithReplay(
    world,
    0,
    ack,
    ack,
    new Float32Array([0, 2.0, 0, 0, 0, 0, 1]),
    buf,
    [0, 0, 0]
  );

  assert.equal(world.pToolSlot[0], 2, 'predToolSlot must be restored across replay');
  assert.equal(world.pSeatedBrick[0], -1, 'authoritative server pSeatedBrick must not be overwritten by stale prediction');
  assert.equal(buf.predSeatedBrick![hi], -1, 'replay history at ackSeq must sync to authoritative pSeatedBrick');
});

test('Wave 2 #23: SnapshotInterpolator extrapolates smoothly up to 150ms during jitter and clamps past 150ms', () => {
  const world = new WorldState();
  world.resetPools();
  world.pConnected[0] = 1;
  world.pConnected[1] = 1;
  world.pPosX[1] = 10; world.pPosY[1] = 2; world.pPosZ[1] = 0;
  world.pVelX[1] = 20; world.pVelY[1] = 0; world.pVelZ[1] = 0;

  const interp = new SnapshotInterpolator();
  interp.pushSnapshot(1000, world);

  world.pPosX[1] = 12;
  world.pVelX[1] = 20;
  interp.pushSnapshot(1100, world);

  // Sample at nowMs = 1275 => renderTime = 1175 => 75ms past newest snapshot (1100)
  // Expected: damping = 1 - 0.5*(75/150) = 0.75; dx = 20 * 0.075 * 0.75 = 1.125 => x = 13.125
  interp.sampleRemotePlayers(1275, 0, world);
  assert.ok(
    Math.abs(world.pPosX[1] - 13.125) < 0.05,
    `Expected smooth damped extrapolation ~13.125 at +75ms jitter, got ${world.pPosX[1]}`
  );

  // Sample at nowMs = 1350 => renderTime = 1250 => 150ms past newest snapshot
  // Expected: damping = 0.5; dx = 20 * 0.15 * 0.5 = 1.5 => x = 13.5
  interp.sampleRemotePlayers(1350, 0, world);
  const at150 = world.pPosX[1];
  assert.ok(
    Math.abs(at150 - 13.5) < 0.05,
    `Expected clamped extrapolation ~13.5 at +150ms, got ${at150}`
  );

  // Sample far past 150ms (nowMs = 5000 => renderTime = 4900): must hold cleanly at 150ms cap
  interp.sampleRemotePlayers(5000, 0, world);
  assert.ok(
    Math.abs(world.pPosX[1] - at150) < 1e-4,
    `Expected remote player to hold cleanly past 150ms (got ${world.pPosX[1]}, expected ${at150})`
  );
});

test('Wave 2 #46: Int16 yaw/velocity clamp & wrap without sign overflow + zero-alloc quat roundtrip', () => {
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;
  host.pConnected[1] = 1;
  host.pAlive[1] = 1;
  // yaw = 100 rad (> 5.2 rotations, previously overflowed Int16!)
  host.pYaw[1] = 100;
  // vel = 500 studs/s (> 327.67, previously wrapped sign to negative Int16!)
  host.pVelX[1] = 500;
  host.pVelY[1] = -500;
  host.pVelZ[1] = 400;

  const snap = new Uint8Array(encodeSnapshotPacket(host, 1));
  const client = new WorldState();
  client.resetPools();
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 0);

  // Wrapped yaw of 100 rad into [-PI, PI]
  const expectedYaw = ((100 + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  assert.ok(
    Math.abs(client.pYaw[1] - expectedYaw) < 0.005,
    `Wrapped yaw mismatch: got ${client.pYaw[1]}, expected ${expectedYaw}`
  );
  assert.ok(client.pVelX[1] > 327 && client.pVelX[1] <= 327.68, `VelX must clamp positive without sign wrap (got ${client.pVelX[1]})`);
  assert.ok(client.pVelY[1] < -327 && client.pVelY[1] >= -327.68, `VelY must clamp negative without sign wrap (got ${client.pVelY[1]})`);
  assert.ok(client.pVelZ[1] > 327 && client.pVelZ[1] <= 327.68, `VelZ must clamp positive without sign wrap (got ${client.pVelZ[1]})`);

  // Smallest-three quaternion roundtrip across all 4 maxIdx branches
  const qBuf = new ArrayBuffer(24);
  const qView = new DataView(qBuf);
  const out = new Float32Array(4);
  const samples: Array<[number, number, number, number]> = [
    [0.9, 0.2, -0.3, 0.2],
    [0.1, -0.95, 0.2, 0.2],
    [-0.2, 0.1, 0.92, -0.3],
    [0.25, -0.15, 0.3, 0.9],
  ];
  for (const [qx, qy, qz, qw] of samples) {
    const len = Math.hypot(qx, qy, qz, qw);
    const nx = qx / len, ny = qy / len, nz = qz / len, nw = qw / len;
    packSmallestThreeQuat(qView, 0, qx, qy, qz, qw);
    unpackSmallestThreeQuat(qView, 0, out, 0);
    const dot = Math.abs(nx * out[0] + ny * out[1] + nz * out[2] + nw * out[3]);
    assert.ok(dot > 0.9999, `Quaternion roundtrip dot must be >0.9999 (got ${dot})`);
  }
});

test('Wave 2 #47: P2P host stamps each peer own peer.lastSeq as ackSeq in snapshots', () => {
  const world = new WorldState();
  world.resetPools();
  world.pConnected[0] = 1;
  world.pConnected[1] = 1;
  world.pConnected[2] = 1;

  const net = new NetworkManager(world, {
    onChat: () => {},
    onRoundSync: () => {},
    onStatusChange: () => {},
    onPeerCountChange: () => {},
  });
  net.role = 'host';
  net.transport = 'webrtc';

  const sentA: Uint8Array[] = [];
  const sentB: Uint8Array[] = [];
  const makeDc = (sink: Uint8Array[]) => ({
    readyState: 'open',
    send: (d: Uint8Array) => sink.push(d),
  });
  (net as unknown as { peers: Array<Record<string, unknown>> }).peers.push(
    { id: 'peer-a', slot: 1, lastSeq: 17, lastSeenMs: 1000, dc: makeDc(sentA) },
    { id: 'peer-b', slot: 2, lastSeq: 42, lastSeenMs: 1000, dc: makeDc(sentB) }
  );

  net.tickNetwork(1033);

  assert.equal(sentA.length, 1, 'Peer A must receive 1 snapshot');
  assert.equal(sentB.length, 1, 'Peer B must receive 1 snapshot');
  const ackA = new DataView(sentA[0].buffer, sentA[0].byteOffset, sentA[0].byteLength).getUint32(8, true);
  const ackB = new DataView(sentB[0].buffer, sentB[0].byteOffset, sentB[0].byteLength).getUint32(8, true);
  assert.equal(ackA, 17, `Peer A must receive its own ackSeq=17 (got ${ackA})`);
  assert.equal(ackB, 42, `Peer B must receive its own ackSeq=42 (got ${ackB})`);
});

test('Wave 4 #51 regression: GUI move op round-trips through encodeGuiOpPacket/decodeGuiOpPacket', () => {
  const op = { t: 'move' as const, n: 'HudBox', x: 15, y: 25, w: 40, h: 12 };
  const decoded = decodeGuiOpPacket(encodeGuiOpPacket(op));
  assert.deepEqual(decoded, op);
});

test('Real-Physics Explosions: unanchoring BF_DESTRUCTIBLE bricks replicates BF_DYNAMIC flags, position, and quaternion cleanly to clients', async () => {
  const { initRapierPhysics, RapierPhysicsBackend } = await import('./physicsBackend');
  await initRapierPhysics();
  const host = new WorldState();
  const client = new WorldState();
  const backend = new RapierPhysicsBackend();
  host.physicsBackend = backend;
  loadMap(host, MODE_DOOMSPIRE);
  loadMap(client, MODE_DOOMSPIRE);

  // Find a destructible wall brick on Red tower floor 0
  let wallIdx = -1;
  for (let i = 0; i < host.brickCount; i++) {
    if (host.bActive[i] && (host.bFlags[i] & BF_SOLID) && !(host.bFlags[i] & BF_DYNAMIC) && host.bPosZ[i] < -20 && host.bPosY[i] > 1 && host.bPosY[i] < 6) {
      wallIdx = i;
      break;
    }
  }
  assert.ok(wallIdx >= 0);

  host.triggerExplosion(host.bPosX[wallIdx], host.bPosY[wallIdx], host.bPosZ[wallIdx], 8, 0);
  assert.equal(host.bActive[wallIdx], 1);
  assert.ok((host.bFlags[wallIdx] & BF_DYNAMIC) !== 0);

  // Step real Rapier3D physics so the brick moves & rotates naturally
  for (let t = 0; t < 10; t++) stepWorld(host, 1 / 30);

  const pkt = encodeSnapshotPacket(host, 1);
  const dynSeen = new Set<number>();
  applySnapshotPacket(
    new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength),
    client,
    1,
    undefined, false, false, null, undefined, undefined,
    (idx) => dynSeen.add(idx)
  );

  assert.equal(client.bActive[wallIdx], 1, 'Client brick must remain active');
  assert.ok((client.bFlags[wallIdx] & BF_DYNAMIC) !== 0, 'Client brick must receive BF_DYNAMIC flag');
  assert.ok(dynSeen.has(wallIdx), 'Client DynamicBodyInterpolator callback must receive unanchored brick');
  assert.ok(Math.abs(client.bPosY[wallIdx] - host.bPosY[wallIdx]) < 0.08, 'Client dynamic Y must match host');
  backend.dispose();
});

test('Workstream C P1 #7 regression: applySnapshotPacket on identical bricks produces 0 renderStaticVersion bumps and idle snapshots send 0 brick deltas', () => {
  const host = new WorldState();
  const client = new WorldState();
  host.resetPools();
  client.resetPools();
  for (let i = 0; i < 40; i++) {
    host.addBrick(i * 2, 2, 0, 2, 2, 2, 0.5, 0.25, 0.75, 0, BF_SOLID);
    client.addBrick(i * 2, 2, 0, 2, 2, 2, 0.5, 0.25, 0.75, 0, BF_SOLID);
  }

  // Mark 24 bricks changed on host and trigger a late-joiner sync snapshot so all 24 are encoded
  for (let i = 0; i < 24; i++) host.markBrickChanged(i);
  const firstSnap = new Uint8Array(encodeSnapshotPacket(host, 1));
  applySnapshotPacket(new DataView(firstSnap.buffer, firstSnap.byteOffset, firstSnap.byteLength), client, 0);

  // Now re-apply the EXACT same snapshot containing 24 identical bricks -> must produce 0 renderStaticVersion bumps
  const verBefore = client.renderStaticVersion;
  applySnapshotPacket(new DataView(firstSnap.buffer, firstSnap.byteOffset, firstSnap.byteLength), client, 0);
  assert.equal(client.renderStaticVersion - verBefore, 0, 'Identical brick deltas must produce 0 renderStaticVersion bumps');

  // With bDirtyCount drained (after 3x loss-resilient transmit window) and bSyncAllBricksTicks === 0, idle snapshots must NOT re-send unchanged bricks
  while (host.bDirtyCount > 0) encodeSnapshotPacket(host, 1);
  host.bSyncAllBricksTicks = 0;
  const idleSnap = new Uint8Array(encodeSnapshotPacket(host, 2));
  assert.ok(idleSnap.byteLength < firstSnap.byteLength - 300, `Idle snapshot should drop unchanged Priority 2 brick deltas (first=${firstSnap.byteLength}B, idle=${idleSnap.byteLength}B)`);

  // When a late-joiner arrives (bSyncAllBricksTicks > 0), Priority 2 must still replicate bChangedList cleanly
  host.bSyncAllBricksTicks = 5;
  host.setBrickActive(3, 0);
  while (host.bDirtyCount > 0) encodeSnapshotPacket(host, 3);
  const lateClient = new WorldState();
  lateClient.resetPools();
  for (let i = 0; i < 40; i++) {
    lateClient.addBrick(i * 2, 2, 0, 2, 2, 2, 0.5, 0.25, 0.75, 0, BF_SOLID);
  }
  const catchupSnap = new Uint8Array(encodeSnapshotPacket(host, 4));
  applySnapshotPacket(new DataView(catchupSnap.buffer, catchupSnap.byteOffset, catchupSnap.byteLength), lateClient, 0);
  assert.equal(lateClient.bActive[3], 0, 'Late-joiner catch-up snapshot must still deliver bChangedList state');
});

test('Workstream C P2 #28 regression: packBricks / unpackBricks round-trip numeric equivalence', () => {
  const input: SerializedBrick[] = [
    {
      x: 12.3456, y: -0.004, z: -99.999,
      sx: 4.125, sy: 1.5, sz: 8.666,
      colorIdx: 5, mat: 2, flags: BF_SOLID,
      alpha: 0.754, param: 3,
      moveAxis: 2, moveAmp: 6.256, moveFreq: 1.555, movePhase: 0.789,
      tag: '  elevator_1  ',
    },
    {
      x: 0, y: 10.25, z: 0,
      sx: 2, sy: 2, sz: 2,
      colorIdx: 1, mat: 0, flags: BF_SOLID,
      alpha: 1, param: 0,
      shape: 2, rotY: 3,
      prompt: 'Press E to Open',
      anchored: false,
      quat: [0, 0.7071, 0, 0.7071],
      density: 2.5, friction: 0.4, restitution: 0.2, clickDist: 24,
    },
  ];
  const packed = packBricks(input);
  assert.equal(packed.rows.length, 2);
  assert.equal(packed.rows[0].length, 16);
  assert.equal(packed.rows[1].length, 19);
  // Ensure -0.004 rounds to +0 (not -0)
  assert.ok(Object.is(packed.rows[0][1], 0), 'Near-zero negative must normalize to +0');

  const unpacked = unpackBricks(packed);
  assert.equal(unpacked.length, 2);
  assert.equal(unpacked[0].x, 12.35);
  assert.equal(unpacked[0].y, 0);
  assert.equal(unpacked[0].z, -100);
  assert.equal(unpacked[0].sx, 4.13);
  assert.equal(unpacked[0].sy, 1.5);
  assert.equal(unpacked[0].sz, 8.67);
  assert.equal(unpacked[0].alpha, 0.75);
  assert.equal(unpacked[0].moveAmp, 6.26);
  assert.equal(unpacked[0].moveFreq, 1.56);
  assert.equal(unpacked[0].movePhase, 0.79);
  assert.equal(unpacked[0].tag, 'elevator_1');
  assert.equal(unpacked[1].shape, 2);
  assert.equal(unpacked[1].rotY, 3);
  assert.equal(unpacked[1].prompt, 'Press E to Open');
  assert.equal(unpacked[1].anchored, false);
  assert.deepEqual(unpacked[1].quat, [0, 0.7071, 0, 0.7071]);
  assert.equal(unpacked[1].density, 2.5);
  assert.equal(unpacked[1].friction, 0.4);
  assert.equal(unpacked[1].restitution, 0.2);
  assert.equal(unpacked[1].clickDist, 24);
});

test('Track 5 Netcode #1: BF_START_HIDDEN bricks are skipped by idle fallback and untracked inactive bricks do not re-broadcast at 30Hz', () => {
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;

  // Add 100 intentionally hidden bricks (BF_START_HIDDEN -> bActive=0) and 10 active bricks
  for (let i = 0; i < 100; i++) {
    const idx = host.addBrick(i * 2, 2, 0, 2, 2, 2, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_START_HIDDEN);
    host.bActive[idx] = 0;
  }
  for (let i = 0; i < 10; i++) {
    host.addBrick(i * 2, 6, 0, 2, 2, 2, 0.2, 0.7, 0.3, 0, BF_SOLID);
  }
  assert.equal(host.bChangedCount, 0);
  assert.equal(host.bDirtyCount, 0);

  // Baseline snapshot with 100 BF_START_HIDDEN bricks must send 0 brick deltas (no 1700B waste!)
  const hiddenSnap = new Uint8Array(encodeSnapshotPacket(host, 1));
  assert.ok(
    hiddenSnap.byteLength < 250,
    `Idle snapshot with 100 BF_START_HIDDEN bricks must not encode hidden bricks (got ${hiddenSnap.byteLength}B)`
  );

  // Manually deactivate one normal brick (without markBrickChanged) -> first snapshot sends it once
  host.bActive[100] = 0;
  const firstDestroySnap = new Uint8Array(encodeSnapshotPacket(host, 2));
  assert.equal(
    firstDestroySnap.byteLength,
    hiddenSnap.byteLength + 17,
    'First fallback snapshot must send the newly inactive non-BF_START_HIDDEN brick (17B)'
  );

  const client = new WorldState();
  client.resetPools();
  for (let i = 0; i < 100; i++) {
    const idx = client.addBrick(i * 2, 2, 0, 2, 2, 2, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_START_HIDDEN);
    client.bActive[idx] = 0;
  }
  for (let i = 0; i < 10; i++) {
    client.addBrick(i * 2, 6, 0, 2, 2, 2, 0.2, 0.7, 0.3, 0, BF_SOLID);
  }
  applySnapshotPacket(new DataView(firstDestroySnap.buffer, firstDestroySnap.byteOffset, firstDestroySnap.byteLength), client, 1);
  assert.equal(client.bActive[100], 0, 'Deactivated brick must replicate on first fallback snapshot');

  // Subsequent idle tick with bSyncAllBricksTicks === 0 must NOT re-broadcast the same inactive brick
  host.bSyncAllBricksTicks = 0;
  const idleRepeatSnap = new Uint8Array(encodeSnapshotPacket(host, 3));
  assert.equal(
    idleRepeatSnap.byteLength,
    hiddenSnap.byteLength,
    'Idle repeat snapshot must not re-send already-synced inactive brick'
  );

  // Late-joiner catch-up (bSyncAllBricksTicks > 0) must still resend the non-BF_START_HIDDEN inactive brick
  host.bSyncAllBricksTicks = 2;
  const catchupSnap = new Uint8Array(encodeSnapshotPacket(host, 4));
  assert.equal(
    catchupSnap.byteLength,
    hiddenSnap.byteLength + 17,
    'Late-joiner sync (bSyncAllBricksTicks > 0) must resend non-BF_START_HIDDEN inactive brick'
  );
});

test('Track 5 Netcode #2: SnapshotInterpolator adapts delay below 100ms under low jitter and above 100ms under high jitter', () => {
  const w = new WorldState();
  w.resetPools();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  const interp = new SnapshotInterpolator();

  // Initial delay starts at INTERP_DELAY_MS (100ms) for compatibility
  assert.equal(interp.getInterpDelayMs(), INTERP_DELAY_MS);

  // Feed 25 steady 30 Hz (~33.3ms) snapshots (zero jitter)
  let t = 1000;
  for (let i = 0; i < 25; i++) {
    w.pPosX[0] = i * 2;
    w.pVelX[0] = 60;
    interp.pushSnapshot(t, w);
    t += 33.333;
  }
  const lowJitterDelay = interp.getInterpDelayMs();
  assert.ok(
    lowJitterDelay >= 48 && lowJitterDelay < 70,
    `Steady arrivals must adapt delay well below 100ms (got ${lowJitterDelay.toFixed(2)}ms)`
  );

  // Verify smooth interpolation uses the reduced adaptive delay
  const lastT = t - 33.333;
  const sampleNow = lastT + lowJitterDelay - 33.333 * 1.5; // renderTime = lastT - 1.5 ticks => between i=22 (44) and i=23 (46) => x=45
  interp.sampleRemotePlayers(sampleNow, 1, w);
  assert.ok(
    Math.abs(w.pPosX[0] - 45.0) < 0.25,
    `Expected smooth interpolated x ~45.0 at adapted delay, got ${w.pPosX[0]}`
  );

  // Now inject high arrival jitter (alternating 8ms and 80ms intervals)
  const jitterIntervals = [8, 80, 10, 85, 7, 90, 9, 82, 8, 88, 10, 84, 8, 90, 9, 86];
  let x = 50;
  for (const dt of jitterIntervals) {
    t += dt;
    x += 2;
    w.pPosX[0] = x;
    interp.pushSnapshot(t, w);
  }
  const highJitterDelay = interp.getInterpDelayMs();
  assert.ok(
    highJitterDelay > 100 && highJitterDelay <= 160,
    `High jitter must raise adaptive delay above 100ms and clamp <= 160ms (got ${highJitterDelay.toFixed(2)}ms)`
  );

  // clear() must reset adaptive state back to default INTERP_DELAY_MS
  interp.clear();
  assert.equal(interp.getInterpDelayMs(), INTERP_DELAY_MS);
});

test('Track A #4: P2P handleHostPacket rejects unjoined peer spoofing, bounds-checks packets, and forwards PKT_CLICK_BRICK & PKT_GUI_CLICK', () => {
  const w = new WorldState();
  const chats: Array<{ slot: number; text: string }> = [];
  const remotes: Array<{ slot: number; name: string; payload: string }> = [];
  const clicks: Array<{ slot: number; brickIdx: number }> = [];
  const guiClicks: Array<{ slot: number; name: string; itemId?: string }> = [];

  const nm = new NetworkManager(w, {
    onChat: (slot, text) => chats.push({ slot, text }),
    onRoundSync: () => {},
    onStatusChange: () => {},
    onPeerCountChange: () => {},
    onRemoteEvent: (slot, name, payload) => remotes.push({ slot, name, payload }),
    onClickBrick: (slot, brickIdx) => clicks.push({ slot, brickIdx }),
    onGuiClick: (slot, name, itemId) => guiClicks.push({ slot, name, itemId }),
  });
  const handleHostPacket = (nm as unknown as {
    handleHostPacket: (peerId: string, u8: Uint8Array, reply: (pkt: Uint8Array) => void) => void;
  }).handleHostPacket.bind(nm);
  const noopReply = () => {};

  // Unjoined peer attempting slot-0 spoofing on PKT_CHAT, PKT_REMOTE_EVENT, PKT_CLICK_BRICK, PKT_GUI_CLICK, PKT_AVATAR, PKT_CUSTOM_TSHIRT, PKT_LEAVE
  const spoofChat = new Uint8Array([PKT_CHAT, 0, 2, 104, 105]);
  const spoofClick = new Uint8Array([PKT_CLICK_BRICK, 42, 0]);
  const spoofGui = encodeGuiClickPacket('btn_shop', 'sword');
  const spoofRemote = new Uint8Array([PKT_REMOTE_EVENT, 0, 2, 101, 118, 0]);
  handleHostPacket('unjoined-peer', spoofChat, noopReply);
  handleHostPacket('unjoined-peer', spoofClick, noopReply);
  handleHostPacket('unjoined-peer', spoofGui, noopReply);
  handleHostPacket('unjoined-peer', spoofRemote, noopReply);
  handleHostPacket('unjoined-peer', new Uint8Array([PKT_LEAVE, 0]), noopReply);
  assert.equal(chats.length, 0, 'unjoined peer PKT_CHAT must be rejected');
  assert.equal(remotes.length, 0, 'unjoined peer PKT_REMOTE_EVENT must be rejected');
  assert.equal(clicks.length, 0, 'unjoined peer PKT_CLICK_BRICK must be rejected');
  assert.equal(guiClicks.length, 0, 'unjoined peer PKT_GUI_CLICK must be rejected');

  // Truncated / malformed packets must not throw
  handleHostPacket('p-bad', new Uint8Array(0), noopReply);
  handleHostPacket('p-bad', new Uint8Array([PKT_JOIN]), noopReply);
  handleHostPacket('p-bad', new Uint8Array([PKT_JOIN, 0, 50, 65]), noopReply);

  // Join peer legitimately -> gets slot 1
  const joinPkt = new Uint8Array([PKT_JOIN, 0, 3, 66, 111, 98]);
  handleHostPacket('peer-1', joinPkt, noopReply);
  chats.length = 0;

  // Joined peer sending truncated PKT_CHAT / PKT_CLICK_BRICK must be ignored safely
  handleHostPacket('peer-1', new Uint8Array([PKT_CHAT, 0, 99, 65]), noopReply);
  handleHostPacket('peer-1', new Uint8Array([PKT_CLICK_BRICK, 1]), noopReply);
  assert.equal(chats.length, 0);
  assert.equal(clicks.length, 0);

  // Joined peer sending valid PKT_CLICK_BRICK & PKT_GUI_CLICK must forward with authoritative peer.slot (1)
  handleHostPacket('peer-1', new Uint8Array([PKT_CLICK_BRICK, 0x34, 0x01]), noopReply);
  handleHostPacket('peer-1', encodeGuiClickPacket('btn_buy', 'item_7'), noopReply);
  assert.deepEqual(clicks, [{ slot: 1, brickIdx: 308 }]);
  assert.deepEqual(guiClicks, [{ slot: 1, name: 'btn_buy', itemId: 'item_7' }]);
});

test('src/engine/game.ts wires onClickBrick and onGuiClick callbacks on NetworkManager', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const gameSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'game.ts'), 'utf8');
  const nmStart = gameSrc.indexOf('this.net = new NetworkManager(this.world, {');
  assert.ok(nmStart >= 0, 'expected new NetworkManager(this.world, { ... }) in src/engine/game.ts');
  const nmBlock = gameSrc.slice(nmStart, nmStart + 6500);
  assert.match(nmBlock, /onClickBrick:\s*\(\s*slot\s*,\s*brickIdx\s*\)\s*=>\s*\{/, 'NetworkManager must wire onClickBrick');
  assert.match(nmBlock, /this\.net\.role\s*!==\s*'host'/, 'onClickBrick must verify host role');
  assert.match(nmBlock, /BF_CLICKABLE/, 'onClickBrick must verify BF_CLICKABLE');
  assert.match(nmBlock, /triggerBrickClicked\(this\.world,\s*slot,\s*brickIdx\)/, 'onClickBrick must triggerBrickClicked');
  assert.match(nmBlock, /SFX_INTERACT/, 'onClickBrick must emit SFX_INTERACT');
  assert.match(nmBlock, /onGuiClick:\s*\(\s*slot\s*,\s*name\s*,\s*itemId\s*\)\s*=>\s*\{/, 'NetworkManager must wire onGuiClick');
  assert.match(nmBlock, /this\.gui\.isClickable\(slot,\s*name\)/, 'onGuiClick must check this.gui.isClickable');
  assert.match(nmBlock, /triggerGuiClick\(slot,\s*name,\s*itemId\)/, 'onGuiClick must triggerGuiClick');
});

test('Track B #6: multi-byte UTF-8 packets never wrap Uint8 length or corrupt subsequent fields', () => {
  const dec = new TextDecoder('utf-8', { fatal: true });
  // > 255 UTF-8 bytes in <= 180 chars: emojis (4B each), CJK (3B each), accented Latin (2B each)
  const emojiStr = '🔥'.repeat(90); // 180 UTF-16 code units, 360 UTF-8 bytes
  const cjkStr = '漢'.repeat(120); // 120 chars, 360 UTF-8 bytes
  const accentStr = 'é'.repeat(180); // 180 chars, 360 UTF-8 bytes

  for (const sample of [emojiStr, cjkStr, accentStr]) {
    // PKT_CHAT
    const chatPkt = new Uint8Array(encodeChatPacket(2, sample));
    const chatLen = chatPkt[2];
    assert.ok(chatLen <= 255 && chatLen > 0, `chatLen must be in 1..255 (got ${chatLen})`);
    assert.equal(chatPkt.length, 3 + chatLen, 'PKT_CHAT total length must match header Uint8 length (no mod-256 wrap)');
    assert.doesNotThrow(() => dec.decode(chatPkt.subarray(3, 3 + chatLen)), 'PKT_CHAT must truncate on valid UTF-8 boundary');

    // PKT_ROUND
    const roundPkt = new Uint8Array(encodeRoundPacket(1, 2, sample));
    const roundLen = roundPkt[7];
    assert.ok(roundLen <= 255 && roundLen > 0, `roundLen must be in 1..255 (got ${roundLen})`);
    assert.equal(roundPkt.length, 8 + roundLen, 'PKT_ROUND total length must match header Uint8 length');
    assert.doesNotThrow(() => dec.decode(roundPkt.subarray(8, 8 + roundLen)), 'PKT_ROUND must truncate on valid UTF-8 boundary');

    // PKT_SCRIPT_HUD (textA > 255 bytes must NOT corrupt textB)
    const hudPkt = new Uint8Array(encodeScriptHudPacket(1, sample, 'STAT_OK'));
    const lenA = hudPkt[2];
    assert.ok(lenA <= 255 && lenA > 0);
    assert.doesNotThrow(() => dec.decode(hudPkt.subarray(3, 3 + lenA)));
    const lenB = hudPkt[3 + lenA];
    assert.equal(dec.decode(hudPkt.subarray(4 + lenA, 4 + lenA + lenB)), 'STAT_OK', 'PKT_SCRIPT_HUD textB must decode cleanly');
    assert.equal(hudPkt.length, 4 + lenA + lenB);

    // PKT_REMOTE_EVENT (payload > 255 bytes must NOT wrap or truncate)
    const remPkt = new Uint8Array(encodeRemoteEventPacket(0xff, 'ev_unicode', sample));
    const nLen = remPkt[2];
    assert.equal(dec.decode(remPkt.subarray(3, 3 + nLen)), 'ev_unicode');
    const pLen = remPkt[3 + nLen];
    assert.ok(pLen <= 255 && pLen > 0);
    assert.equal(remPkt.length, 4 + nLen + pLen, 'PKT_REMOTE_EVENT payload length must not wrap mod 256');
    assert.doesNotThrow(() => dec.decode(remPkt.subarray(4 + nLen, 4 + nLen + pLen)));
  }
});

test('Track B #18: snapshot round-trip preserves pHp > 255 and pMaxHp up to 500 via Uint16', () => {
  const host = new WorldState();
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;
  host.pHp[0] = 420;
  host.pMaxHp[0] = 500;

  const snap = new Uint8Array(encodeSnapshotPacket(host, 1));
  const client = new WorldState();
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);

  assert.equal(client.pHp[0], 420, 'pHp=420 must not truncate to 255');
  assert.equal(client.pMaxHp[0], 500, 'pMaxHp=500 must replicate cleanly');
});

test('Track B #11: BloxGameEngine.dispose() calls sound.stopAll() without disposing global AudioContext', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const gameSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'game.ts'), 'utf8');
  const disposeIdx = gameSrc.indexOf('public dispose(): void');
  assert.ok(disposeIdx >= 0, 'expected public dispose(): void in src/engine/game.ts');
  const disposeBody = gameSrc.slice(disposeIdx);
  assert.match(disposeBody, /this\.sound\.stopAll\(\)/, 'dispose() must call this.sound.stopAll()');
  assert.doesNotMatch(disposeBody, /this\.sound\.dispose\(\)/, 'dispose() must NOT close the shared global SoundEngine singleton');
});

test('Playtest Audit #2/#5/#16/#17: ragdoll dMat/dParam/owner replication, remote climb/swim/pitch/hitFlash, partial debris non-flicker, and respawn/teleport snap', () => {
  const srv = new WorldState();
  const cli = new WorldState();
  srv.pConnected[0] = 1; srv.pAlive[0] = 1;
  srv.pConnected[1] = 1; srv.pAlive[1] = 1;
  srv.pHp[1] = 80;
  srv.pClimbing[1] = 1;
  srv.pSwimming[1] = 1;
  srv.pPitch[1] = -0.65;
  srv.pHitFlash[1] = 0.22;

  // Spawn ragdoll head & torso debris on server
  const dHead = srv.spawnDebris(5, 6, 7, 0, 0, 0, 0.62, 0.62, 0.62, 1, 0.9, 0.2, 3 /* MAT_HEAD */, 3.0, 4);
  srv.dRagdollMask[dHead] = 1;
  srv.dOwnerSlot[dHead] = 1;
  const dTorso = srv.spawnDebris(5, 4, 7, 0, 0, 0, 1.0, 1.0, 0.5, 0.1, 0.4, 0.9, 6 /* MAT_TSHIRT */, 3.0, 5);
  srv.dRagdollMask[dTorso] = 1;
  srv.dOwnerSlot[dTorso] = 1;

  cli.pConnected[1] = 1; cli.pAlive[1] = 1; cli.pHp[1] = 100;
  const pkt = encodeSnapshotPacket(srv, 1);
  applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), cli, 0);

  // #2: dMat, dParam, dOwnerSlot, dRagdollMask replicated
  assert.equal(cli.dActive[dHead], 1);
  assert.equal(cli.dMat[dHead], 3);
  assert.equal(cli.dParam[dHead], 4);
  assert.equal(cli.dOwnerSlot[dHead], 1);
  assert.equal(cli.dRagdollMask[dHead], 1);
  assert.equal(cli.dMat[dTorso], 6);
  assert.equal(cli.dParam[dTorso], 5);

  // #5: pClimbing, pSwimming, pPitch, pHitFlash replicated
  assert.equal(cli.pClimbing[1], 1);
  assert.equal(cli.pSwimming[1], 1);
  assert.ok(Math.abs(cli.pPitch[1] - (-0.65)) < 0.03);
  assert.ok(cli.pHitFlash[1] >= 0.18, 'hitFlash must trigger on remote damage');

  // #5: remote player climbing advances pAnimPhase during client stepWorld
  cli.pGrounded[1] = 0;
  cli.pVelY[1] = 12;
  const phase0 = cli.pAnimPhase[1];
  stepWorld(cli, 0.1, undefined, true, 0);
  assert.ok(cli.pAnimPhase[1] > phase0, 'remote climbing player must advance pAnimPhase');

  // #16: >64 active debris -> partial snapshot does NOT wipe unseen active debris immediately
  for (let k = 0; k < 75; k++) {
    srv.spawnDebris(k * 0.5, 3, 0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 0, 0, 1, 5.0, 0);
  }
  const pkt1 = encodeSnapshotPacket(srv, 2);
  applySnapshotPacket(new DataView(pkt1.buffer, pkt1.byteOffset, pkt1.byteLength), cli, 0);
  const pkt2 = encodeSnapshotPacket(srv, 3);
  applySnapshotPacket(new DataView(pkt2.buffer, pkt2.byteOffset, pkt2.byteLength), cli, 0);
  assert.equal(cli.dActive[dHead], 1, 'ragdoll debris must be prioritized across partial snapshots');
  assert.ok(cli.debrisActiveCount > 64, 'partial snapshots must retain unseen debris briefly to prevent 30Hz flicker');

  // #17: SnapshotInterpolator snaps on teleport (>14 studs) and respawn (pAlive 0 -> 1)
  const interp = new SnapshotInterpolator();
  const wSnap = new WorldState();
  wSnap.pConnected[1] = 1; wSnap.pAlive[1] = 1; wSnap.pPosX[1] = 0; wSnap.pPosY[1] = 2; wSnap.pPosZ[1] = 0;
  interp.pushSnapshot(1000, wSnap);
  wSnap.pPosX[1] = 50; // teleport > 14 studs
  interp.pushSnapshot(1060, wSnap);
  interp.sampleRemotePlayers(1080, 0, wSnap);
  assert.equal(wSnap.pPosX[1], 50, 'teleport >14 studs must snap instead of sliding through walls');
});

test('Bloco 1 #1 & #4: BloxGameEngine pause zeros inputs & throttles netcode to 30Hz; setVirtualButton latches quick taps', async () => {
  const { BloxGameEngine } = await import('./game');
  const { BTN_JUMP, BTN_USE, BTN_LUNGE, BTN_INTERACT } = await import('./physics');

  // Minimal mock DOM environment for BloxGameEngine
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  const addL = (t: string, fn: (...a: unknown[]) => void) => {
    if (!listeners.has(t)) listeners.set(t, new Set());
    listeners.get(t)!.add(fn);
  };
  const remL = (t: string, fn: (...a: unknown[]) => void) => { listeners.get(t)?.delete(fn); };

  const origWin = (globalThis as unknown as { window?: unknown }).window;
  const origDoc = (globalThis as unknown as { document?: unknown }).document;
  const origRaf = (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const origCancelRaf = (globalThis as unknown as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

  (globalThis as unknown as { window: unknown }).window = {
    location: { search: '' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: addL,
    removeEventListener: remL,
  };
  (globalThis as unknown as { document: unknown }).document = {
    body: { dataset: {} },
    hidden: false,
    pointerLockElement: null,
    activeElement: null,
    addEventListener: addL,
    removeEventListener: remL,
    exitPointerLock: () => {},
  };
  (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 1;
  (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = () => {};

  const fakeCanvas = {
    width: 1280,
    height: 720,
    style: { cursor: '' },
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    addEventListener: () => {},
    removeEventListener: () => {},
    focus: () => {},
  } as unknown as HTMLCanvasElement;

  const engine = new BloxGameEngine(fakeCanvas, {
    onPhaseChange: () => {},
    onChat: () => {},
    onAnnouncement: () => {},
    onSyncHud: () => {},
    onProjectLabels: () => {},
  });

  try {
    // 1. Test setVirtualButton 1-tick latches (quick tap < 33ms)
    engine.setPhase('playing');
    engine.setVirtualButton(BTN_JUMP, true);
    engine.setVirtualButton(BTN_JUMP, false);
    engine.setVirtualButton(BTN_USE, true);
    engine.setVirtualButton(BTN_USE, false);
    engine.setVirtualButton(BTN_LUNGE, true);
    engine.setVirtualButton(BTN_LUNGE, false);
    engine.setVirtualButton(BTN_INTERACT, true);
    engine.setVirtualButton(BTN_INTERACT, false);
    (engine as unknown as { gatherLocalInput: () => void }).gatherLocalInput();
    const btns = engine.world.inButtons[engine.net.localSlot];
    assert.ok((btns & BTN_JUMP) !== 0, 'quick tap BTN_JUMP must latch for 1 tick');
    assert.ok((btns & BTN_USE) !== 0, 'quick tap BTN_USE must latch for 1 tick');
    assert.ok((btns & BTN_LUNGE) !== 0, 'quick tap BTN_LUNGE must latch for 1 tick');
    assert.ok((btns & BTN_INTERACT) !== 0, 'quick tap BTN_INTERACT must latch for 1 tick');

    // 2. Test multiplayer pause zeros inputs & throttles tickNetwork to 30Hz (not 120Hz)
    engine.world.inMoveX[engine.net.localSlot] = 1;
    engine.world.inMoveZ[engine.net.localSlot] = -1;
    engine.world.inButtons[engine.net.localSlot] = BTN_USE;
    (engine.net as unknown as { role: string }).role = 'client';
    let tickCount = 0;
    const origTick = engine.net.tickNetwork.bind(engine.net);
    engine.net.tickNetwork = () => { tickCount++; };

    engine.setPhase('paused');
    assert.equal(engine.world.inMoveX[engine.net.localSlot], 0, 'pause must zero inMoveX');
    assert.equal(engine.world.inMoveZ[engine.net.localSlot], 0, 'pause must zero inMoveZ');
    assert.equal(engine.world.inButtons[engine.net.localSlot], 0, 'pause must zero inButtons');

    // Simulate 120 frames at 120 Hz (1.0 second total, 8.333ms per frame)
    const loopFn = (engine as unknown as { loop: (nowMs: number) => void }).loop;
    let t = 1000;
    (engine as unknown as { lastFrameMs: number }).lastFrameMs = t;
    for (let f = 0; f < 120; f++) {
      t += 1000 / 120;
      loopFn(t);
    }
    // Should be ~30-31 ticks (30 Hz + 1 immediate release), NEVER 120!
    assert.ok(tickCount >= 29 && tickCount <= 32, `paused tickNetwork must be throttled to ~30 Hz, got ${tickCount}`);
    engine.net.tickNetwork = origTick;
  } finally {
    engine.dispose();
    if (origWin === undefined) delete (globalThis as unknown as { window?: unknown }).window;
    else (globalThis as unknown as { window: unknown }).window = origWin;
    if (origDoc === undefined) delete (globalThis as unknown as { document?: unknown }).document;
    else (globalThis as unknown as { document: unknown }).document = origDoc;
    if (origRaf === undefined) delete (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    else (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = origRaf;
    if (origCancelRaf === undefined) delete (globalThis as unknown as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    else (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origCancelRaf;
  }
});

test('Bloco 1 #12/#21: snapshot flags2 round-trips pSpawnProtect and pEmote compactly', async () => {
  const { EMOTE_DANCE, EMOTE_NONE } = await import('./physics.ts');
  const srv = new WorldState();
  srv.pConnected[0] = 1; srv.pAlive[0] = 1;
  srv.pConnected[1] = 1; srv.pAlive[1] = 1;
  srv.pSpawnProtect[1] = 2.8;
  srv.pEmote[1] = EMOTE_DANCE;
  srv.pEmoteTimer[1] = 5.0;

  const cli = new WorldState();
  const pkt = encodeSnapshotPacket(srv, 10);
  applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), cli, 0);
  assert.ok(cli.pSpawnProtect[1] >= 0.6, 'Client ForceField floor must be >= 0.6 for steady full opacity');
  assert.equal(cli.pEmote[1], EMOTE_DANCE, 'Client must receive active emote from flags2');

  srv.pSpawnProtect[1] = 0;
  srv.pEmote[1] = EMOTE_NONE;
  const pkt2 = encodeSnapshotPacket(srv, 11);
  applySnapshotPacket(new DataView(pkt2.buffer, pkt2.byteOffset, pkt2.byteLength), cli, 0);
  assert.equal(cli.pSpawnProtect[1], 0, 'Client must clear ForceField immediately when bit clears');
  assert.equal(cli.pEmote[1], EMOTE_NONE, 'Client must clear emote immediately when bits clear');
});

test('Bloco 1 #4/#11/#21/#14/#15: BloxGameEngine Shift+R vs Shift-Lock, Spectate, Chat commands, I/O zoom, FOV, Invert Y, and reducedMotion', async () => {
  const { BloxGameEngine } = await import('./game.ts');
  const { EMOTE_DANCE, EMOTE_WAVE, BTN_RESET } = await import('./physics.ts');

  const winListeners = new Map<string, Set<(e: unknown) => void>>();
  const addW = (ev: string, fn: (e: unknown) => void) => {
    let set = winListeners.get(ev);
    if (!set) { set = new Set(); winListeners.set(ev, set); }
    set.add(fn);
  };
  const remW = (ev: string, fn: (e: unknown) => void) => { winListeners.get(ev)?.delete(fn); };
  const fireWin = (ev: string, payload: unknown) => {
    for (const fn of winListeners.get(ev) ?? []) fn(payload);
  };

  const origWin = (globalThis as unknown as { window?: unknown }).window;
  const origDoc = (globalThis as unknown as { document?: unknown }).document;
  const origRaf = (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const origCancelRaf = (globalThis as unknown as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

  (globalThis as unknown as { window: unknown }).window = {
    location: { search: '' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: (q: string) => ({ matches: q.includes('prefers-reduced-motion') }),
    addEventListener: addW,
    removeEventListener: remW,
  };
  (globalThis as unknown as { document: unknown }).document = {
    body: { dataset: {} },
    hidden: false,
    pointerLockElement: null,
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    exitPointerLock: () => {},
  };
  (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 1;
  (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = () => {};

  const fakeCanvas = {
    width: 1280,
    height: 720,
    style: { cursor: '' },
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    addEventListener: () => {},
    removeEventListener: () => {},
    focus: () => {},
  } as unknown as HTMLCanvasElement;

  const chats: Array<{ sender: string; text: string; system?: boolean }> = [];
  let clearedCount = 0;

  const engine = new BloxGameEngine(fakeCanvas, {
    onPhaseChange: () => {},
    onChat: (msg) => { chats.push({ sender: msg.sender, text: msg.text, system: msg.system }); },
    onClearChat: () => { clearedCount++; },
    onAnnouncement: () => {},
    onSyncHud: () => {},
    onProjectLabels: () => {},
  }, { fov: 80, invertY: true, botCount: 0 });

  try {
    engine.setPhase('playing');

    // 1. reducedMotion auto-detected from matchMedia + setter
    assert.equal(engine.getReducedMotion(), true, 'reducedMotion must detect prefers-reduced-motion: reduce');
    assert.equal(engine.getFov(), 80, 'EngineOptions.fov must initialize baseFovDeg');
    assert.equal(engine.getInvertY(), true, 'EngineOptions.invertY must initialize invertY');

    // Trauma shake suppressed when reducedMotion === true
    const s = engine.net.localSlot;
    engine.world.pPosX[s] = 0; engine.world.pPosY[s] = 0; engine.world.pPosZ[s] = 0;
    engine.world.cameraTrauma = 1.0;
    engine.world.simTime = 0.5;
    (engine as unknown as { computeCameraMatrices: (x: number, y: number, z: number) => void }).computeCameraMatrices(0, 0, 0);
    const camXReduced = (engine as unknown as { camPosX: number }).camPosX;
    engine.setReducedMotion(false);
    (engine as unknown as { computeCameraMatrices: (x: number, y: number, z: number) => void }).computeCameraMatrices(0, 0, 0);
    const camXShake = (engine as unknown as { camPosX: number }).camPosX;
    assert.notEqual(camXReduced, camXShake, 'Disabling reducedMotion must restore trauma camera shake');

    // 2. Invert Y flips pitch delta sign
    engine.camPitch = 0;
    engine.setInvertY(true);
    engine.applyCameraDelta(0, 100);
    assert.ok(engine.camPitch < 0, 'invertY=true must invert positive dy to negative pitch');
    engine.camPitch = 0;
    engine.setInvertY(false);
    engine.applyCameraDelta(0, 100);
    assert.ok(engine.camPitch > 0, 'invertY=false must map positive dy to positive pitch');

    // 3. Custom FOV clamped [50, 100] and applied in advanceCameraState
    engine.setFov(95);
    assert.equal(engine.getFov(), 95);
    (engine as unknown as { advanceCameraState: (dt: number) => void }).advanceCameraState(1.0);
    assert.equal((engine as unknown as { currentFovDeg: number }).currentFovDeg, 95, 'advanceCameraState must converge to custom FOV');

    // 4. Keyboard I / O zoom
    engine.targetCamDist = 14.0;
    fireWin('keydown', { code: 'KeyI', repeat: false, shiftKey: false, preventDefault: () => {} });
    assert.equal(engine.targetCamDist, 12.0, 'KeyI must zoom in');
    fireWin('keydown', { code: 'KeyO', repeat: false, shiftKey: false, preventDefault: () => {} });
    assert.equal(engine.targetCamDist, 14.0, 'KeyO must zoom out');

    // 5. #4 Shift+R must reset character WITHOUT toggling Shift-Lock; standalone Shift tap DOES toggle
    assert.equal(engine.shiftLock, false);
    fireWin('keydown', { code: 'ShiftLeft', repeat: false, shiftKey: true, preventDefault: () => {} });
    fireWin('keydown', { code: 'KeyR', repeat: false, shiftKey: true, preventDefault: () => {} });
    fireWin('keyup', { code: 'KeyR', shiftKey: true });
    fireWin('keyup', { code: 'ShiftLeft', shiftKey: false });
    assert.equal(engine.shiftLock, false, 'Shift+R must NOT toggle Shift-Lock');
    (engine as unknown as { gatherLocalInput: () => void }).gatherLocalInput();
    assert.ok((engine.world.inButtons[s] & BTN_RESET) !== 0, 'Shift+R must set BTN_RESET');

    // Standalone Shift tap toggles Shift-Lock on keyup
    fireWin('keydown', { code: 'ShiftLeft', repeat: false, shiftKey: true, preventDefault: () => {} });
    fireWin('keyup', { code: 'ShiftLeft', shiftKey: false });
    assert.equal(engine.shiftLock, true, 'Standalone Shift tap must toggle Shift-Lock on keyup');

    // 6. #11 Spectating camera when local player is eliminated
    engine.world.pConnected[0] = 1; engine.world.pAlive[0] = 0; engine.world.pEliminated[0] = 1; engine.world.pNames[0] = 'Local';
    engine.world.pConnected[1] = 1; engine.world.pAlive[1] = 1; engine.world.pEliminated[1] = 0; engine.world.pNames[1] = 'Alice';
    engine.world.pConnected[2] = 1; engine.world.pAlive[2] = 1; engine.world.pEliminated[2] = 0; engine.world.pNames[2] = 'Bob';
    engine.world.pPosX[1] = 50; engine.world.pPosY[1] = 0; engine.world.pPosZ[1] = 0;
    engine.world.pPosX[2] = -50; engine.world.pPosY[2] = 0; engine.world.pPosZ[2] = 0;

    assert.equal(engine.getSpectateTargetName(), 'Alice', 'Eliminated player must auto-focus first living player');
    fireWin('keydown', { code: 'BracketRight', repeat: false, shiftKey: false, preventDefault: () => {} });
    assert.equal(engine.getSpectateTargetName(), 'Bob', 'BracketRight must cycle spectate target forward');
    engine.cycleSpectateTarget(-1);
    assert.equal(engine.getSpectateTargetName(), 'Alice', 'cycleSpectateTarget(-1) must cycle backward');

    // Target dies -> clean fallback to remaining living player, then null if none left
    engine.world.pAlive[1] = 0;
    assert.equal(engine.getSpectateTargetName(), 'Bob', 'Must cleanly fall back when spectated target dies');
    engine.world.pAlive[2] = 0;
    assert.equal(engine.getSpectateTargetName(), null, 'Must return null when no living targets remain');

    // 7. #21 Chat commands (/e dance, /e wave, /w <user> <msg>, /clear) without breaking normal chat
    engine.world.pConnected[1] = 1; engine.world.pNames[1] = 'Alice';
    engine.world.pSpeech[s] = '';
    engine.sendChat('/e dance');
    assert.equal(engine.world.pEmote[s], EMOTE_DANCE, '/e dance must trigger EMOTE_DANCE');
    assert.equal(engine.world.pSpeech[s], '', '/e dance must not overwrite speech bubble');

    engine.sendChat('/e wave');
    assert.equal(engine.world.pEmote[s], EMOTE_WAVE, '/e wave must trigger EMOTE_WAVE');

    chats.length = 0;
    engine.sendChat('/w Alice secret hi');
    assert.equal(chats.length, 1);
    assert.equal(chats[0].sender, 'To Alice');
    assert.equal(chats[0].text, 'secret hi');
    assert.equal(engine.world.pSpeech[s], '', '/w must never leak whisper into public speech bubble');

    engine.sendChat('/clear');
    assert.equal(clearedCount, 1, '/clear must invoke hud.onClearChat');

    engine.sendChat('Hello world!');
    assert.equal(engine.world.pSpeech[s], 'Hello world!', 'Normal chat must still populate speech bubble');

    // 8. Harsh Critic regressions: host anti-spoofing, out-of-bounds toSlot rejection, long UTF-8 whisper safety, and client rate-limit on /w & /e
    const netCb = (engine.net as unknown as { cb: { onRemoteEvent?: (slot: number, name: string, payload: string) => void } }).cb;
    (engine.net as unknown as { role: string }).role = 'host';
    const relayed: Array<{ to: number; name: string; payload: string }> = [];
    engine.net.broadcastRemoteEvent = (to, name, payload) => { relayed.push({ to, name, payload }); };
    engine.world.pConnected[2] = 1; engine.world.pNames[2] = 'Bob';
    // Spoofed sender slot (99) must be replaced by authoritative senderSlot (1); invalid toSlot (255) must be dropped
    netCb.onRemoteEvent?.(1, '__whisper', '255\n99\nspoof broadcast');
    assert.equal(relayed.length, 0, 'Host must reject out-of-bounds toSlot (e.g. 255)');
    const { encodeRemoteEventPacket } = await import('./netcode.ts');
    const longEmoji = 'a' + '😀'.repeat(50); // 201 UTF-8 bytes (>160)
    const pktLong = encodeRemoteEventPacket(1, '__whisper', `2\n99\n${longEmoji}`);
    (engine.net as unknown as { peers: Array<{ id: string; slot: number }> }).peers = [{ id: 'p1', slot: 1 }];
    (engine.net as unknown as { handleHostPacket: (peerId: string, data: Uint8Array) => void }).handleHostPacket('p1', pktLong);
    assert.equal(relayed.length, 1, 'Host must decode and relay >160-byte UTF-8 whisper cleanly');
    assert.ok(relayed[0].payload.startsWith('2\n1\n'), 'Host must overwrite declared sender slot with authoritative senderSlot');
    assert.ok(!relayed[0].payload.includes('\uFFFD'), 'Host must never corrupt multi-byte UTF-8 codepoints');
    assert.ok(relayed[0].payload.endsWith(longEmoji), 'Host must preserve full >160-byte UTF-8 whisper payload');
    // Client 800ms rate-limit applies to /w and /e
    (engine.net as unknown as { role: string }).role = 'client';
    (engine as unknown as { lastChatSendMs: number }).lastChatSendMs = performance.now();
    chats.length = 0;
    engine.sendChat('/e dance');
    assert.ok(chats.some((c) => c.system && c.text.includes('Slow down')), 'Client /e must obey 800ms rate-limit');
    chats.length = 0;
    engine.sendChat('/w Alice hi');
    assert.ok(chats.some((c) => c.system && c.text.includes('Slow down')), 'Client /w must obey 800ms rate-limit');
  } finally {
    engine.dispose();
    if (origWin === undefined) delete (globalThis as unknown as { window?: unknown }).window;
    else (globalThis as unknown as { window: unknown }).window = origWin;
    if (origDoc === undefined) delete (globalThis as unknown as { document?: unknown }).document;
    else (globalThis as unknown as { document: unknown }).document = origDoc;
    if (origRaf === undefined) delete (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    else (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = origRaf;
    if (origCancelRaf === undefined) delete (globalThis as unknown as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    else (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origCancelRaf;
  }
});

test('Audit Block 1 (Netcode): P0 bounds checks, >1024 stud coords, bDirtyList 3x retransmit, NPC clear, clickable/grid sync, WS sendRawToSlot, removePeer close, dynList & replay pToolSlot', () => {
  const client = new WorldState();
  client.resetPools();

  // P0: applySnapshotPacket truncated buffers must not throw RangeError
  for (const len of [0, 1, 10, 63, 64, 80]) {
    const buf = new Uint8Array(len);
    if (len > 0) buf[0] = 2; // PKT_SNAPSHOT
    if (len >= 64) buf[63] = 4; // claim 4 players with insufficient bytes
    assert.doesNotThrow(() => applySnapshotPacket(new DataView(buf.buffer), client, 0));
  }

  // P0: handleClientPacket truncated packets must not throw
  const nm = new NetworkManager(client, {
    onChat: () => {},
    onRoundSync: () => {},
    onStatusChange: () => {},
    onPeerCountChange: () => {},
  });
  const handleClient = (nm as unknown as { handleClientPacket: (u8: Uint8Array) => void }).handleClientPacket.bind(nm);
  for (const kind of [1, 2, 3, 4, 5, 8, 9, 10, 12, 13, 14, 15]) {
    for (const len of [1, 2, 3, 5, 7]) {
      const p = new Uint8Array(len);
      p[0] = kind;
      if (len >= 3) { p[1] = 0; p[2] = 250; }
      assert.doesNotThrow(() => handleClient(p), `kind=${kind} len=${len} must not throw`);
    }
  }

  // P1: > ±1024 stud range for bricks, dynamic bricks, debris, and NPCs + bDirtyList 3x retransmit + NPC omission clear
  const host = new WorldState();
  host.resetPools();
  client.resetPools();
  const b0 = host.addBrick(2400, 120, -3100, 4, 4, 4, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_CLICKABLE);
  const b1 = host.addBrick(1800, 50, -2200, 4, 4, 4, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_DYNAMIC);
  client.addBrick(0, 0, 0, 4, 4, 4, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_CLICKABLE);
  client.addBrick(0, 0, 0, 4, 4, 4, 0.5, 0.5, 0.5, 0, BF_SOLID);
  client.rebuildSpatialGrid();
  host.bAwake[b1] = 1;
  host.markBrickChanged(b0);
  host.spawnDebris(2100, 40, -1900, 0, 0, 0, 1, 1, 1, 1, 0, 0);
  host.spawnNpc(2600, 10, -2500, 1, 2);

  // Drop snapshot 1 (simulate packet loss); snapshot 2 must still carry dirty brick b0!
  const snap1 = new Uint8Array(encodeSnapshotPacket(host, 1));
  assert.ok(snap1.byteLength > 64);
  const snap2 = new Uint8Array(encodeSnapshotPacket(host, 2));
  applySnapshotPacket(new DataView(snap2.buffer, snap2.byteOffset, snap2.byteLength), client, 0);

  assert.ok(Math.abs(client.bPosX[b0] - 2400) <= 0.5, `Brick X >1024 must replicate (got ${client.bPosX[b0]})`);
  assert.ok(Math.abs(client.bPosZ[b0] - -3100) <= 0.5, `Brick Z <-1024 must replicate (got ${client.bPosZ[b0]})`);
  assert.ok(Math.abs(client.bPosX[b1] - 1800) <= 0.5, `Dyn brick X >1024 must replicate (got ${client.bPosX[b1]})`);
  assert.ok(client.dynamicBrickCount >= 1, 'Client dynamicBrickList must track replicated dynamic bricks');
  assert.ok(Math.abs(client.dPosX[0] - 2100) <= 0.5, `Debris X >1024 must replicate (got ${client.dPosX[0]})`);
  assert.ok(Math.abs(client.nPosX[0] - 2600) <= 0.5, `NPC X >1024 must replicate (got ${client.nPosX[0]})`);
  assert.equal(client.nActive[0], 1);

  // Deactivate brick b0 -> client clickableBrickCount decrements
  const clicksBefore = client.clickableBrickCount;
  host.setBrickActive(b0, 0);
  // Also despawn NPC 0 -> omitted NPC must be deactivated on client
  host.nActive[0] = 0;
  const snap3 = new Uint8Array(encodeSnapshotPacket(host, 3));
  applySnapshotPacket(new DataView(snap3.buffer, snap3.byteOffset, snap3.byteLength), client, 0);
  assert.equal(client.bActive[b0], 0);
  assert.equal(client.clickableBrickCount, clicksBefore - 1, 'clickableBrickCount must update on snapshot deactivation');
  assert.equal(client.nActive[0], 0, 'Omitted NPC must be cleared on client');

  // P1: sendRawToSlot on WS transport
  const sentWs: Uint8Array[] = [];
  const fakeWs = { readyState: 1, send: (d: Uint8Array) => sentWs.push(new Uint8Array(d)) };
  const origWs = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = { OPEN: 1 };
  try {
    (nm as unknown as { role: string; transport: string; wsRoom: unknown }).role = 'host';
    (nm as unknown as { transport: string }).transport = 'ws';
    (nm as unknown as { wsRoom: unknown }).wsRoom = fakeWs;
    const payload = new Uint8Array([9, 1, 2, 3]);
    nm.sendRawToSlot(3, payload);
    assert.equal(sentWs.length, 1);
    assert.equal(sentWs[0][0], 0xfd);
    assert.equal(sentWs[0][1], 3);
    assert.equal(sentWs[0][2], 9);
  } finally {
    (globalThis as { WebSocket?: unknown }).WebSocket = origWs;
  }

  // P2: removePeer closes dc/pc and clears pSeatedBrick
  let dcClosed = false;
  let pcClosed = false;
  client.pConnected[2] = 1;
  client.pSeatedBrick[2] = 0;
  (nm as unknown as { peers: Array<Record<string, unknown>> }).peers = [{
    id: 'peer-2',
    slot: 2,
    dc: { close: () => { dcClosed = true; } },
    pc: { close: () => { pcClosed = true; } },
    lastSeq: 0,
    lastSeenMs: 0,
  }];
  nm.removePeer('peer-2');
  assert.equal(dcClosed, true);
  assert.equal(pcClosed, true);
  assert.equal(client.pSeatedBrick[2], -1);
});

test('Block 2 #6: handleHostPacket enforces modular uint32 sequence ordering on PKT_INPUT including first packet and wraparound', () => {
  const world = new WorldState();
  world.resetPools();
  const net = new NetworkManager(world, {
    onChat: () => {},
    onRoundSync: () => {},
    onStatusChange: () => {},
    onPeerCountChange: () => {},
  });
  const peers = (net as unknown as { peers: Array<{ id: string; slot: number; lastSeq: number; hasInput?: boolean; lastSeenMs: number }> }).peers;
  peers.push({ id: 'peer-rtc', slot: 1, lastSeq: 0, hasInput: false, lastSeenMs: 0 });
  const handleHost = (net as unknown as { handleHostPacket: (id: string, u8: Uint8Array, reply: (d: Uint8Array) => void) => void }).handleHostPacket.bind(net);

  // First packet with seq=0 must be accepted when peer has not received input yet
  handleHost('peer-rtc', new Uint8Array(encodeInputPacket(0, 0.5, 0, 1.0, 0.1, 1, 2)), () => {});
  assert.equal(peers[0].lastSeq, 0);
  assert.equal(peers[0].hasInput, true);
  assert.ok(Math.abs(world.inMoveX[1] - 0.5) < 1e-4);

  // Duplicate seq=0 must be dropped
  handleHost('peer-rtc', new Uint8Array(encodeInputPacket(0, -1, 0, 2.0, 0.2, 2, 3)), () => {});
  assert.ok(Math.abs(world.inMoveX[1] - 0.5) < 1e-4, 'Duplicate seq must not overwrite input');

  // Newer seq=10 accepted
  handleHost('peer-rtc', new Uint8Array(encodeInputPacket(10, 0.8, 0, 1.5, 0.2, 4, 3)), () => {});
  assert.equal(peers[0].lastSeq, 10);
  assert.ok(Math.abs(world.inMoveX[1] - 0.8) < 1e-4);

  // Stale out-of-order seq=9 must be dropped
  handleHost('peer-rtc', new Uint8Array(encodeInputPacket(9, -0.9, 0, 0.0, 0.0, 0, 0)), () => {});
  assert.equal(peers[0].lastSeq, 10);
  assert.ok(Math.abs(world.inMoveX[1] - 0.8) < 1e-4, 'Out-of-order stale seq must be dropped');

  // Uint32 wraparound: 0xFFFFFFFE -> 0xFFFFFFFF -> 0 -> 2
  peers.push({ id: 'peer-wrap', slot: 2, lastSeq: 0, hasInput: false, lastSeenMs: 0 });
  handleHost('peer-wrap', new Uint8Array(encodeInputPacket(0xfffffffe, 0.25, 0, 0, 0, 0, 1)), () => {});
  assert.equal(peers[1].lastSeq, 0xfffffffe);
  assert.ok(Math.abs(world.inMoveX[2] - 0.25) < 1e-4);

  handleHost('peer-wrap', new Uint8Array(encodeInputPacket(0xffffffff, 0.5, 0, 0, 0, 0, 2)), () => {});
  assert.equal(peers[1].lastSeq, 0xffffffff);
  assert.ok(Math.abs(world.inMoveX[2] - 0.5) < 1e-4);

  handleHost('peer-wrap', new Uint8Array(encodeInputPacket(0, 0.75, 0, 0, 0, 0, 3)), () => {});
  assert.equal(peers[1].lastSeq, 0);
  assert.ok(Math.abs(world.inMoveX[2] - 0.75) < 1e-4);

  handleHost('peer-wrap', new Uint8Array(encodeInputPacket(2, 1.0, 0, 0, 0, 0, 4)), () => {});
  assert.equal(peers[1].lastSeq, 2);
  assert.ok(Math.abs(world.inMoveX[2] - 1.0) < 1e-4);

  // Pre-wrap stale packet 0xFFFFFFFF after seq=2 must be rejected
  handleHost('peer-wrap', new Uint8Array(encodeInputPacket(0xffffffff, -1.0, 0, 0, 0, 0, 0)), () => {});
  assert.equal(peers[1].lastSeq, 2);
  assert.ok(Math.abs(world.inMoveX[2] - 1.0) < 1e-4, 'Stale pre-wrap seq must be rejected');
});

test('Block 2 #11 & #25: bounds validation in PKT_WELCOME, PKT_SNAPSHOT pSeatedBrick, applyTagOpsPacket finite floats, and PKT_CHAT slot', () => {
  const world = new WorldState();
  world.resetPools();
  const b0 = world.addBrick(10, 5, 20, 4, 4, 4, 0.5, 0.5, 0.5, 0, 1);
  world.setBrickTag(b0, 'target');

  let welcomeCount = 0;
  let roundSyncCount = 0;
  const chats: Array<{ slot: number; txt: string }> = [];
  const net = new NetworkManager(world, {
    onChat: (slot, txt) => chats.push({ slot, txt }),
    onRoundSync: () => { roundSyncCount++; },
    onStatusChange: () => {},
    onPeerCountChange: () => {},
    onWelcome: () => { welcomeCount++; },
  });
  const handleClient = (net as unknown as { handleClientPacket: (u8: Uint8Array) => void }).handleClientPacket.bind(net);

  // #11a: PKT_WELCOME with nextSlot >= MAX_PLAYERS must be rejected
  net.localSlot = 1;
  const badWelcome = new Uint8Array([PKT_WELCOME, MAX_PLAYERS, 0, 0, 0, 0]);
  handleClient(badWelcome);
  assert.equal(net.localSlot, 1, 'Out-of-range nextSlot must not overwrite localSlot');
  assert.equal(welcomeCount, 0);
  assert.equal(roundSyncCount, 0);

  // #11b: PKT_SNAPSHOT pSeatedBrick with bIdx >= world.brickCount must be ignored
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pAlive[0] = 1;
  host.pConnected[1] = 1;
  host.pAlive[1] = 1;
  host.pSeatedBrick[0] = 0;
  host.pSeatedBrick[1] = 999; // >= world.brickCount (which is 1)
  const snap = encodeSnapshotPacket(host, 1);
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), world, 0);
  assert.equal(world.pSeatedBrick[0], 0, 'Valid bIdx < brickCount must be accepted');
  assert.equal(world.pSeatedBrick[1], -1, 'Out-of-range bIdx >= brickCount must remain -1');

  // #11c: applyTagOpsPacket must skip non-finite a/b/c for MOVE/POS/SCALE without corrupting brick
  const pkts = encodeTagOpsPackets([
    { tag: 'target', op: TAG_OP_MOVE, a: Number.NaN, b: 1, c: 2 },
    { tag: 'target', op: TAG_OP_POS, a: 1, b: Number.POSITIVE_INFINITY, c: 2 },
    { tag: 'target', op: TAG_OP_SCALE, a: 2, b: 2, c: Number.NEGATIVE_INFINITY },
    { tag: 'target', op: TAG_OP_MOVE, a: 3, b: -1, c: 4 },
  ]);
  let applied = 0;
  for (const p of pkts) applied += applyTagOpsPacket(new DataView(p.buffer, p.byteOffset, p.byteLength), p, world);
  assert.equal(applied, 1, 'Only the single finite op should be applied');
  assert.ok(Math.abs(world.bPosX[b0] - 13) < 1e-4);
  assert.ok(Math.abs(world.bPosY[b0] - 4) < 1e-4);
  assert.ok(Math.abs(world.bPosZ[b0] - 24) < 1e-4);
  assert.ok(Math.abs(world.bHalfX[b0] - 2) < 1e-4);
  assert.ok(Math.abs(world.bHalfY[b0] - 2) < 1e-4);
  assert.ok(Math.abs(world.bHalfZ[b0] - 2) < 1e-4);

  // #25: PKT_CHAT with slot >= MAX_PLAYERS must not invoke onChat
  const badChat = new Uint8Array([PKT_CHAT, MAX_PLAYERS, 2, 0x68, 0x69]);
  handleClient(badChat);
  assert.equal(chats.length, 0, 'PKT_CHAT with slot >= MAX_PLAYERS must be ignored');

  const goodChat = new Uint8Array(encodeChatPacket(2, 'hello'));
  handleClient(goodChat);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].slot, 2);
  assert.equal(chats[0].txt, 'hello');
});

test('Block 2 #12: applyTagOpsPacket TAG_OP_ANCHORED calls syncBrickBehaviorLists on BF_DYNAMIC changes', () => {
  const world = new WorldState();
  world.resetPools();
  const b0 = world.addBrick(0, 5, 0, 4, 4, 4, 0.5, 0.5, 0.5, 0, 1);
  world.setBrickTag(b0, 'crate');
  assert.equal(world.dynamicBrickCount, 0);

  // Unanchor -> sets BF_DYNAMIC and adds to dynamicBrickList
  const unanchorPkts = encodeTagOpsPackets([{ tag: 'crate', op: TAG_OP_ANCHORED, a: 0, b: 0, c: 0 }]);
  for (const p of unanchorPkts) applyTagOpsPacket(new DataView(p.buffer, p.byteOffset, p.byteLength), p, world);
  assert.ok((world.bFlags[b0] & BF_DYNAMIC) !== 0, 'Unanchoring must set BF_DYNAMIC');
  assert.equal(world.dynamicBrickCount, 1, 'Unanchoring must sync dynamicBrickList');

  // Re-anchor -> clears BF_DYNAMIC and removes from dynamicBrickList
  const anchorPkts = encodeTagOpsPackets([{ tag: 'crate', op: TAG_OP_ANCHORED, a: 1, b: 0, c: 0 }]);
  for (const p of anchorPkts) applyTagOpsPacket(new DataView(p.buffer, p.byteOffset, p.byteLength), p, world);
  assert.equal(world.bFlags[b0] & BF_DYNAMIC, 0, 'Re-anchoring must clear BF_DYNAMIC');
  assert.equal(world.dynamicBrickCount, 0, 'Re-anchoring must remove brick from dynamicBrickList');
});

test('Block 2 #15: hostLanRoom and startLanDirectorySignaling guard connection generation across awaits and avoid setInterval leaks', async () => {
  const origWin = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;
  let nextTimerId = 1;
  const activeTimers = new Map<number, () => Promise<void> | void>();

  (globalThis as { window?: unknown }).window = {
    setInterval: (fn: () => Promise<void> | void) => {
      const id = nextTimerId++;
      activeTimers.set(id, fn);
      return id;
    },
    clearInterval: (id: number) => {
      activeTimers.delete(id);
    },
  };

  try {
    const world = new WorldState();
    world.resetPools();
    const net = new NetworkManager(world, {
      onChat: () => {},
      onRoundSync: () => {},
      onStatusChange: () => {},
      onPeerCountChange: () => {},
    });

    // 1) hostLanRoom: disconnectAll() during awaited fetch must not leak a poll timer
    let resolveOfferPost!: () => void;
    const offerPostPromise = new Promise<void>((r) => { resolveOfferPost = r; });
    globalThis.fetch = (async () => {
      await offerPostPromise;
      return { ok: true, status: 200, text: async () => '' } as Response;
    }) as typeof fetch;

    (net as unknown as { createWebRTCHostOffer: () => Promise<string> }).createWebRTCHostOffer = async () => {
      net.role = 'host';
      net.transport = 'webrtc';
      (net as unknown as { pendingHostPC: unknown }).pendingHostPC = { close: () => {} };
      return 'FAKE-OFFER';
    };

    const hostPromise = net.hostLanRoom('ABCD', 'http://localhost:3001');
    await Promise.resolve();
    net.disconnectAll();
    resolveOfferPost();
    await hostPromise;

    assert.equal(activeTimers.size, 0, 'hostLanRoom must not leak setInterval when disconnectAll() runs before fetch resolves');

    // 2) startLanDirectorySignaling: replacing timer clears previous interval, and disconnectAll() during in-flight poll aborts offer creation
    let resolveJoins!: () => void;
    const joinsPromise = new Promise<void>((r) => { resolveJoins = r; });
    let offerCreated = false;
    (net as unknown as { createLanClientOffer: () => Promise<string> }).createLanClientOffer = async () => {
      offerCreated = true;
      return 'FAKE-CLIENT-OFFER';
    };
    globalThis.fetch = (async () => {
      await joinsPromise;
      return {
        ok: true,
        status: 200,
        json: async () => ({ pending: [{ clientId: 'c1', hasOffer: false, hasAnswer: false, answer: '' }] }),
      } as Response;
    }) as typeof fetch;

    net.role = 'host';
    net.startLanDirectorySignaling('srv-1', 'http://localhost:3001');
    assert.equal(activeTimers.size, 1);
    net.startLanDirectorySignaling('srv-1', 'http://localhost:3001');
    assert.equal(activeTimers.size, 1, 'Restarting startLanDirectorySignaling must clear previous interval');

    const pollFn = Array.from(activeTimers.values())[0];
    const pollExec = pollFn();
    net.disconnectAll();
    assert.equal(activeTimers.size, 0, 'disconnectAll must clear lanDirTimer');
    resolveJoins();
    await pollExec;
    assert.equal(offerCreated, false, 'In-flight directory poll must abort after disconnectAll()');
  } finally {
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWin;
    globalThis.fetch = origFetch;
  }
});

test('Block 2 #2: LAN/P2P host replays accumulated PKT_TAG_OP mutations to late-joiners without double-applying', async () => {
  const { BlockScriptRuntime } = await import('./scriptRuntime');
  const { makeBlock } = await import('../studio/blockScript');

  const buildTaggedWorld = () => {
    const w = new WorldState();
    w.resetPools();
    const bDoor = w.addBrick(10, 4, 0, 4, 4, 4, 0.5, 0.5, 0.5, 0, BF_SOLID);
    w.setBrickTag(bDoor, 'door');
    const bPlat = w.addBrick(0, 2, 0, 4, 2, 4, 0.2, 0.6, 0.2, 0, BF_SOLID);
    w.setBrickTag(bPlat, 'plat');
    const bBox = w.addBrick(20, 3, 0, 2, 2, 2, 0.8, 0.8, 0.8, 0, BF_SOLID);
    w.setBrickTag(bBox, 'box');
    w.rebuildSpatialGrid();
    return { w, bDoor, bPlat, bBox };
  };

  const hostSetup = buildTaggedWorld();
  const hostWorld = hostSetup.w;
  const noopCb = {
    onStatusChange: () => {},
    onPeerCountChange: () => {},
    onChat: () => {},
    onRoundSync: () => {},
    onWelcome: () => {},
    onModeSync: () => {},
    onScriptHud: () => {},
    onRemoteEvent: () => {},
    onClickBrick: () => {},
    onGuiOp: () => {},
    onGuiClick: () => {},
    onPortalPlace: () => {},
  };
  const hostNet = new NetworkManager(hostWorld, noopCb);
  hostNet.role = 'host';

  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onTagOp: (op, tag, a, b, c) => {
      hostNet.recordTagOp(op, tag, a, b, c);
    },
  });

  rt.loadScripts([{
    id: 's-tag',
    name: 'tag-mutations',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('w_set_active', { tag: 'door', val: 'False' }),
      makeBlock('w_set_solid', { tag: 'door', val: 'False' }),
      makeBlock('w_set_kill', { tag: 'door', val: 'True' }),
      makeBlock('w_move_bricks', { tag: 'plat', dx: 3, dy: 1, dz: -2 }),
      makeBlock('w_move_bricks', { tag: 'plat', dx: 2, dy: 0, dz: 5 }),
      makeBlock('w_rotate_bricks', { tag: 'plat', turns: 1 }),
      makeBlock('w_rotate_bricks', { tag: 'plat', turns: 2 }),
      makeBlock('w_set_pos', { tag: 'box', x: 30, y: 8, z: -4 }),
      makeBlock('w_move_bricks', { tag: 'box', dx: 5, dy: 0, dz: 1 }),
      makeBlock('w_scale_bricks', { tag: 'box', sx: 6, sy: 4, sz: 8 }),
      makeBlock('w_set_material', { tag: 'box', mat: 'Neon' }),
      makeBlock('w_set_alpha', { tag: 'box', alpha: 0.4 }),
      makeBlock('w_set_color', { tag: 'box', colorIdx: 2 }),
      makeBlock('w_set_anchored', { tag: 'box', val: 'False' }),
    ]],
  }], 'server');

  rt.triggerGameStart();
  rt.tick(hostWorld, 1 / 30);

  // Because onTagOp is connected, bChangedCount stayed 0 on the host
  assert.equal(hostWorld.bChangedCount, 0, 'onTagOp path skips markBrickChanged');

  // Late-joiner sends PKT_JOIN
  const joinName = new TextEncoder().encode('LatePeer');
  const joinPkt = new Uint8Array(3 + joinName.length);
  joinPkt[0] = PKT_JOIN;
  joinPkt[1] = 0;
  joinPkt[2] = joinName.length;
  joinPkt.set(joinName, 3);

  const replies: Uint8Array[] = [];
  (hostNet as unknown as {
    handleHostPacket: (peerId: string, u8: Uint8Array, reply: (pkt: Uint8Array) => void) => void;
  }).handleHostPacket('late-peer-1', joinPkt, (pkt) => {
    replies.push(pkt.slice());
  });

  const tagOpReplies = replies.filter((p) => p.length > 0 && p[0] === PKT_TAG_OP);
  assert.ok(tagOpReplies.length >= 1, 'late-joiner must receive PKT_TAG_OP replay packets on PKT_JOIN');

  // Apply replayed packets to a fresh client world
  const clientSetup = buildTaggedWorld();
  const clientWorld = clientSetup.w;
  for (const pkt of tagOpReplies) {
    applyTagOpsPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), pkt, clientWorld);
  }

  // Verify door state
  assert.equal(clientWorld.bActive[clientSetup.bDoor], 0);
  assert.equal((clientWorld.bFlags[clientSetup.bDoor] & BF_SOLID) !== 0, false);
  assert.equal((clientWorld.bFlags[clientSetup.bDoor] & BF_KILL) !== 0, true);

  // Verify plat cumulative move (+5, +1, +3) and cumulative rotate (3 turns)
  assert.ok(Math.abs(clientWorld.bPosX[clientSetup.bPlat] - 5) < 1e-3);
  assert.ok(Math.abs(clientWorld.bPosY[clientSetup.bPlat] - 3) < 1e-3);
  assert.ok(Math.abs(clientWorld.bPosZ[clientSetup.bPlat] - 3) < 1e-3);
  assert.equal(clientWorld.bRotY[clientSetup.bPlat], 3);

  // Verify box pos+move (35, 8, -3), scale (6,4,8 -> half 3,2,4), material, alpha, color, anchored
  assert.ok(Math.abs(clientWorld.bPosX[clientSetup.bBox] - 35) < 1e-3);
  assert.ok(Math.abs(clientWorld.bPosY[clientSetup.bBox] - 8) < 1e-3);
  assert.ok(Math.abs(clientWorld.bPosZ[clientSetup.bBox] - (-3)) < 1e-3);
  assert.ok(Math.abs(clientWorld.bHalfX[clientSetup.bBox] - 3) < 1e-3);
  assert.ok(Math.abs(clientWorld.bHalfY[clientSetup.bBox] - 2) < 1e-3);
  assert.ok(Math.abs(clientWorld.bHalfZ[clientSetup.bBox] - 4) < 1e-3);
  assert.equal(clientWorld.bMat[clientSetup.bBox], hostWorld.bMat[hostSetup.bBox]);
  assert.ok(Math.abs(clientWorld.bAlpha[clientSetup.bBox] - hostWorld.bAlpha[hostSetup.bBox]) < 0.02);
  assert.ok(Math.abs(clientWorld.bColR[clientSetup.bBox] - hostWorld.bColR[hostSetup.bBox]) < 0.02);
  assert.equal((clientWorld.bFlags[clientSetup.bBox] & BF_DYNAMIC) !== 0, true);

  // Duplicate PKT_JOIN from the same peer must NOT replay cumulative ops again
  const dupReplies: Uint8Array[] = [];
  (hostNet as unknown as {
    handleHostPacket: (peerId: string, u8: Uint8Array, reply: (pkt: Uint8Array) => void) => void;
  }).handleHostPacket('late-peer-1', joinPkt, (pkt) => {
    dupReplies.push(pkt.slice());
  });
  assert.equal(
    dupReplies.filter((p) => p.length > 0 && p[0] === PKT_TAG_OP).length,
    0,
    'duplicate PKT_JOIN must not double-apply cumulative PKT_TAG_OPs',
  );

  // Round change clears recorded tag ops so next-round late-joiners do not receive stale mutations
  hostNet.broadcastRoundChange(0, 0, '', 0, 1);
  assert.equal(hostNet.getLateJoinTagOps().length, 0, 'broadcastRoundChange must clear hostTagState');
  assert.ok(TAG_OP_MAT >= 0 && TAG_OP_ROTATE >= 0);
});

test('Block 2 #3: RoadblocksGame.dispose() clears window.__ROADBLOCKS__ and window.__BLOX__ only if still owned', async () => {
  const { BloxGameEngine } = await import('./game');
  const origWin = (globalThis as { window?: unknown }).window;
  const origDoc = (globalThis as { document?: unknown }).document;
  const origCancelRaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

  const mockWin: Record<string, unknown> = {
    removeEventListener: () => {},
  };
  const mockDoc: Record<string, unknown> = {
    pointerLockElement: null,
    removeEventListener: () => {},
  };
  const makeStubGame = () => {
    const stub = Object.create(BloxGameEngine.prototype) as Record<string, unknown>;
    stub.disposed = false;
    stub.rafId = 0;
    stub.canvas = { removeEventListener: () => {} };
    stub.keys = new Set<string>();
    stub.guiLayer = null;
    stub.net = { disconnectAll: () => {} };
    stub.renderer = null;
    stub.sound = { stopAll: () => {} };
    stub.customSfxPlayer = { dispose: () => {} };
    stub.world = { physicsBackend: null };
    stub.resizeObserver = null;
    stub.debugApi = null;
    return stub;
  };

  try {
    (globalThis as { window?: unknown }).window = mockWin;
    (globalThis as { document?: unknown }).document = mockDoc;
    (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = () => {};

    const g1 = makeStubGame();
    const api1 = { tag: 'g1' };
    g1.debugApi = api1;
    mockWin.__ROADBLOCKS__ = api1;
    mockWin.__BLOX__ = api1;

    // Disposing g1 while it owns the globals must delete both and clear debugApi
    (g1 as unknown as { dispose: () => void }).dispose();
    assert.equal('__ROADBLOCKS__' in mockWin, false, 'dispose() must delete window.__ROADBLOCKS__');
    assert.equal('__BLOX__' in mockWin, false, 'dispose() must delete window.__BLOX__');
    assert.equal(g1.debugApi, null, 'dispose() must clear debugApi reference');

    // If gB replaces gA before gA.dispose() runs, gA.dispose() must NOT clobber gB's globals
    const gA = makeStubGame();
    const gB = makeStubGame();
    const apiA = { tag: 'gA' };
    const apiB = { tag: 'gB' };
    gA.debugApi = apiA;
    gB.debugApi = apiB;
    mockWin.__ROADBLOCKS__ = apiB;
    mockWin.__BLOX__ = apiB;
    (gA as unknown as { dispose: () => void }).dispose();
    assert.equal(mockWin.__ROADBLOCKS__, apiB, 'disposing stale instance must preserve newer __ROADBLOCKS__');
    assert.equal(mockWin.__BLOX__, apiB, 'disposing stale instance must preserve newer __BLOX__');
    (gB as unknown as { dispose: () => void }).dispose();
    assert.equal('__ROADBLOCKS__' in mockWin, false);
    assert.equal('__BLOX__' in mockWin, false);
  } finally {
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWin;
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
    if (origCancelRaf === undefined) delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    else (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = origCancelRaf;
  }
});

test('Sub-block C RB-001 & RB-016: WS host oversized late-join reply does not overflow TX_WS_UNICAST_U8 and honors senderSlot', () => {
  const world = new WorldState();
  const net = new NetworkManager(world, {
    onStatusChange: () => {},
    onChat: () => {},
    onRoundSync: () => {},
    onPeerCountChange: () => {},
  });

  // Ensure WebSocket.OPEN is defined in Node
  const origWS = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = { OPEN: 1 };

  const sent: Uint8Array[] = [];
  const fakeWs = {
    readyState: 1,
    bufferedAmount: 0,
    send(data: Uint8Array) {
      sent.push(new Uint8Array(data));
    },
  } as unknown as WebSocket;

  try {
    net.attachWebSocketRoom(fakeWs, true, 0, 'Host', world.getPlayerAvatar(0));

    // Accumulate enough late-join tag ops to exceed 1028 bytes (TX_WS_UNICAST_U8)
    for (let i = 0; i < 120; i++) {
      net.recordTagOp(TAG_OP_POS, `platform_tag_${i}`, i * 1.5, 10, -i);
    }
    sent.length = 0;

    // Simulate a late-joining WS client assigned server slot 4 (not slot 1!)
    const joinInner = new Uint8Array([PKT_JOIN, 0, 4, 66, 111, 98, 52, 0]); // "Bob4"
    const wsFrame = new Uint8Array(2 + joinInner.length);
    wsFrame[0] = 0xfe;
    wsFrame[1] = 4; // senderSlot = 4
    wsFrame.set(joinInner, 2);

    assert.doesNotThrow(() => {
      net.handleWebSocketBinary(wsFrame.buffer);
    }, 'RB-001: oversized late-join PKT_TAG_OP reply must not throw RangeError');

    const oversizedUnicast = sent.find((p) => p[0] === 0xfd && p[1] === 4 && p.byteLength > 1028);
    assert.ok(oversizedUnicast, 'RB-001: oversized >1028B reply must be framed with [0xFD, senderSlot, ...]');
    assert.equal(oversizedUnicast[2], PKT_TAG_OP, 'oversized reply payload must be PKT_TAG_OP');

    // RB-016: tickNetwork must route snapshots to slot 4, not slot 1
    sent.length = 0;
    net.tickNetwork(1000);
    const snapFrame = sent.find((p) => p[0] === 0xfd && p[2] === 2);
    assert.ok(snapFrame, 'tickNetwork must emit framed snapshot');
    assert.equal(snapFrame[1], 4, 'RB-016: snapshot unicast header must address server-assigned senderSlot 4');
    assert.equal(world.pConnected[4], 1, 'RB-016: player must be connected in slot 4');
    assert.equal(world.pConnected[1], 0, 'RB-016: slot 1 must remain unused when senderSlot is 4');
  } finally {
    net.disconnectAll();
    if (origWS === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket;
    else (globalThis as { WebSocket?: unknown }).WebSocket = origWS;
  }
});

test('Sub-block C RB-014: >24 active projectiles do not flicker on partial snapshots and ProjectileInterpolator keeps srvActive', () => {
  const srv = new WorldState();
  const cli = new WorldState();
  const interp = new ProjectileInterpolator();

  // Activate 30 projectiles on server (> MAX_SNAP_PROJ = 24)
  for (let i = 0; i < 30; i++) {
    srv.prActive[i] = 1;
    srv.prType[i] = PROJ_ROCKET;
    srv.prOwner[i] = 0;
    srv.prPosX[i] = i * 2;
    srv.prPosY[i] = 10;
    srv.prPosZ[i] = 0;
    srv.prVelX[i] = 10;
    srv.prVelY[i] = 0;
    srv.prVelZ[i] = 0;
  }

  // Tick 1: receives first 24 projectiles (0..23)
  const snap1 = encodeSnapshotPacket(srv, 1);
  applySnapshotPacket(new DataView(snap1.buffer, snap1.byteOffset, snap1.byteLength), cli, 1);
  interp.onSnapshot(100, cli, 1);

  // Tick 2: round-robin wraps (24..29, 0..17); projectiles 18..23 are NOT in snap2
  const snap2 = encodeSnapshotPacket(srv, 2);
  applySnapshotPacket(new DataView(snap2.buffer, snap2.byteOffset, snap2.byteLength), cli, 1);
  interp.onSnapshot(133, cli, 1);

  // All 30 projectiles must remain active (zero 30 Hz flicker!)
  let activeCount = 0;
  for (let i = 0; i < 30; i++) {
    if (cli.prActive[i]) activeCount++;
  }
  assert.equal(activeCount, 30, 'RB-014: all 30 projectiles must remain active across partial snapshots');
  assert.equal(interp.applyForRender(150, cli), true);
  interp.restoreAfterRender(cli);

  // If projectile 29 disappears on server while >=24 others remain, it evicts after 4 misses
  srv.prActive[29] = 0;
  for (let t = 0; t < 5; t++) {
    const sn = encodeSnapshotPacket(srv, 3 + t);
    applySnapshotPacket(new DataView(sn.buffer, sn.byteOffset, sn.byteLength), cli, 1);
  }
  assert.equal(cli.prActive[29], 0, 'RB-014: truly vanished projectile must be evicted after 4 misses');
});

test('Sub-block C RB-015: reconcileLocalPlayerWithReplay preserves cooldowns, animPhase, squashY, climb/swim/standing states', () => {
  const world = new WorldState();
  const s = 1;
  world.pConnected[s] = 1;
  world.pAlive[s] = 1;
  world.pPosX[s] = 10;
  world.pPosY[s] = 5;
  world.pPosZ[s] = 0;

  world.pSeatCooldown[s] = 0.75;
  world.pDebrisHitCooldown[s] = 0.45;
  world.pAnimPhase[s] = 2.35;
  world.pSquashY[s] = 0.82;
  world.pClimbing[s] = 1;
  world.pSwimming[s] = 1;
  world.pClimbBrick[s] = 42;
  world.pStandingBrick[s] = 17;

  const buf: ReplayBuffer = {
    predSeq: new Uint32Array(64),
    predX: new Float32Array(64),
    predY: new Float32Array(64),
    predZ: new Float32Array(64),
    predMoveX: new Float32Array(64),
    predMoveZ: new Float32Array(64),
    predYaw: new Float32Array(64),
    predPitch: new Float32Array(64),
    predButtons: new Uint8Array(64),
    predPrevButtons: new Uint8Array(64),
    predCoyote: new Float32Array(64),
    predJumpBuf: new Float32Array(64),
    predToolSlot: new Uint8Array(64),
    predSeatedBrick: new Int32Array(64).fill(-1),
  };

  for (let seq = 1; seq <= 25; seq++) {
    const i = seq & 63;
    buf.predSeq[i] = seq;
    buf.predX[i] = seq * 0.5;
    buf.predY[i] = 5;
    buf.predZ[i] = 0;
    buf.predMoveX[i] = 1;
    buf.predMoveZ[i] = 0;
  }

  // Trigger misprediction at ackSeq = 1 (server at x=2.0 vs predicted 0.5 -> >0.25)
  const srvState = new Float32Array([2.0, 5.0, 0.0, 0.0, 0.0, 0.0, 1]);
  const renderErr: [number, number, number] = [0, 0, 0];
  reconcileLocalPlayerWithReplay(world, s, 1, 25, srvState, buf, renderErr, true);

  assert.equal(world.pSeatCooldown[s], Math.fround(0.75), 'pSeatCooldown must be preserved across replay');
  assert.equal(world.pDebrisHitCooldown[s], Math.fround(0.45), 'pDebrisHitCooldown must be preserved across replay');
  assert.equal(world.pAnimPhase[s], Math.fround(2.35), 'pAnimPhase must be preserved across replay');
  assert.equal(world.pSquashY[s], Math.fround(0.82), 'pSquashY must be preserved across replay');
  assert.equal(world.pClimbing[s], 1, 'pClimbing must be preserved across replay');
  assert.equal(world.pSwimming[s], 1, 'pSwimming must be preserved across replay');
  assert.equal(world.pClimbBrick[s], 42, 'pClimbBrick must be preserved across replay');
  assert.equal(world.pStandingBrick[s], 17, 'pStandingBrick must be preserved across replay');
});

test('Sub-block C RB-017, RB-018, RB-116, RB-118, RB-119, RB-282, RB-283 regressions', () => {
  // RB-017 & RB-118 & RB-119: UTF-8 PKT_REMOTE_EVENT, PKT_CHAT, and PKT_INPUT button latching
  const hostWorld = new WorldState();
  const remoteEvents: Array<{ slot: number; name: string; payload: string }> = [];
  const chats: Array<{ slot: number; text: string }> = [];
  const hostNet = new NetworkManager(hostWorld, {
    onStatusChange: () => {},
    onChat: (slot, text) => chats.push({ slot, text }),
    onRoundSync: () => {},
    onPeerCountChange: () => {},
    onRemoteEvent: (slot, name, payload) => remoteEvents.push({ slot, name, payload }),
  });
  const handleHost = (hostNet as unknown as {
    handleHostPacket: (peerId: string, u8: Uint8Array, reply: (p: Uint8Array) => void) => void;
  }).handleHostPacket.bind(hostNet);

  // Join peer
  handleHost('p1', new Uint8Array([PKT_JOIN, 0, 2, 80, 49, 0]), () => {});

  // RB-017: 20 multi-byte UTF-8 emojis = 80 UTF-8 bytes (>48 bytes!)
  const utf8Name = '🔥'.repeat(20);
  const remotePkt = encodeRemoteEventPacket(0xff, utf8Name, 'ok-payload');
  handleHost('p1', remotePkt, () => {});
  assert.equal(remoteEvents.length, 1);
  assert.equal(remoteEvents[0].name, utf8Name, 'RB-017: full multi-byte UTF-8 event name must decode');
  assert.equal(remoteEvents[0].payload, 'ok-payload', 'RB-017: payload after >48-byte UTF-8 name must not desync');

  // RB-119: Multi-byte UTF-8 chat >120 bytes must not produce U+FFFD
  const utf8Chat = 'é'.repeat(80); // 160 UTF-8 bytes, 80 chars
  const chatPkt = encodeChatPacket(1, utf8Chat);
  chats.length = 0;
  handleHost('p1', chatPkt, () => {});
  assert.equal(chats.length, 1);
  assert.equal(chats[0].text.includes('�'), false, 'RB-119: chat decode must not produce U+FFFD');
  assert.equal(chats[0].text, utf8Chat);

  // RB-118: Two PKT_INPUT packets in same host tick latch edge-triggered BTN_JUMP
  hostWorld.tick = 50;
  const inpJump = encodeInputPacket(1, 0, 0, 0, 0, 1 /* BTN_JUMP */, 0);
  handleHost('p1', inpJump, () => {});
  const inpRelease = encodeInputPacket(2, 0, 0, 0, 0, 0, 0);
  handleHost('p1', inpRelease, () => {});
  assert.equal(hostWorld.inButtons[1] & 1, 1, 'RB-118: BTN_JUMP tap must remain latched within same host tick');
  // Next host tick clears latched button when release arrives
  hostWorld.tick = 51;
  const inpNext = encodeInputPacket(3, 0, 0, 0, 0, 0, 0);
  handleHost('p1', inpNext, () => {});
  assert.equal(hostWorld.inButtons[1] & 1, 0, 'RB-118: BTN_JUMP must clear on subsequent host tick');
  hostNet.disconnectAll();

  // RB-018: Map/round change mid-PKT_SNAPSHOT snaps local player immediately on that snapshot
  const srvWorld = new WorldState();
  srvWorld.mode = MODE_SFOTH;
  srvWorld.pConnected[1] = 1;
  srvWorld.pAlive[1] = 1;
  srvWorld.pPosX[1] = 77;
  srvWorld.pPosY[1] = 22;
  srvWorld.pPosZ[1] = -33;
  const cliWorld = new WorldState();
  cliWorld.mode = MODE_DOOMSPIRE;
  cliWorld.pConnected[1] = 1;
  cliWorld.pAlive[1] = 1;
  cliWorld.pPosX[1] = 0;
  cliWorld.pPosY[1] = 5;
  cliWorld.pPosZ[1] = 0;
  const cliNet = new NetworkManager(cliWorld, {
    onStatusChange: () => {},
    onChat: () => {},
    onRoundSync: (m) => { cliWorld.mode = m; },
    onPeerCountChange: () => {},
  });
  (cliNet as unknown as { role: string; localSlot: number; clientWelcomed: boolean; localHasFirstSnap: boolean }).role = 'client';
  (cliNet as unknown as { localSlot: number }).localSlot = 1;
  (cliNet as unknown as { clientWelcomed: boolean }).clientWelcomed = true;
  (cliNet as unknown as { localHasFirstSnap: boolean }).localHasFirstSnap = true;
  const mapChangeSnap = encodeSnapshotPacket(srvWorld, 1);
  (cliNet as unknown as { handleClientPacket: (u8: Uint8Array) => void }).handleClientPacket(mapChangeSnap);
  assert.ok(Math.abs(cliWorld.pPosX[1] - 77) < 0.1, `RB-018: local X must snap to 77, got ${cliWorld.pPosX[1]}`);
  assert.ok(Math.abs(cliWorld.pPosY[1] - 22) < 0.1, `RB-018: local Y must snap to 22, got ${cliWorld.pPosY[1]}`);
  assert.ok(Math.abs(cliWorld.pPosZ[1] - -33) < 0.1, `RB-018: local Z must snap to -33, got ${cliWorld.pPosZ[1]}`);
  cliNet.disconnectAll();

  // RB-116 & RB-282: applyTagOpsPacket syncs physicsBackend and TAG_OP_ALPHA allows 0
  const tagWorld = new WorldState();
  const bIdx = tagWorld.addBrick(0, 5, 0, 2, 2, 2, 0, 0, 1);
  tagWorld.setBrickTag(bIdx, 'sync_brick');
  const pbCalls: string[] = [];
  tagWorld.physicsBackend = {
    isReady: () => true,
    setBrickSolid: (idx: number, solid: boolean) => pbCalls.push(`solid:${idx}:${solid}`),
    updateBrickTransform: (_w: WorldState, idx: number) => pbCalls.push(`transform:${idx}`),
    updateBrickSize: (_w: WorldState, idx: number) => pbCalls.push(`size:${idx}`),
    setBrickAnchored: (_w: WorldState, idx: number, anchored: boolean) => pbCalls.push(`anchored:${idx}:${anchored}`),
  } as unknown as WorldState['physicsBackend'];

  const tagChunks = encodeTagOpsPackets([
    { op: TAG_OP_ALPHA, tag: 'sync_brick', a: 0, b: 0, c: 0 },
    { op: TAG_OP_SOLID, tag: 'sync_brick', a: 0, b: 0, c: 0 },
    { op: TAG_OP_MOVE, tag: 'sync_brick', a: 2, b: 0, c: 0 },
    { op: TAG_OP_POS, tag: 'sync_brick', a: 10, b: 10, c: 10 },
    { op: TAG_OP_SCALE, tag: 'sync_brick', a: 4, b: 4, c: 4 },
    { op: TAG_OP_ANCHORED, tag: 'sync_brick', a: 0, b: 0, c: 0 },
  ]);
  for (const ch of tagChunks) {
    applyTagOpsPacket(new DataView(ch.buffer, ch.byteOffset, ch.byteLength), ch, tagWorld);
  }
  assert.equal(tagWorld.bAlpha[bIdx], 0, 'RB-282: TAG_OP_ALPHA with 0 must replicate as exact 0');
  assert.deepEqual(
    pbCalls,
    [`solid:${bIdx}:false`, `transform:${bIdx}`, `transform:${bIdx}`, `size:${bIdx}`, `anchored:${bIdx}:false`],
    'RB-116: applyTagOpsPacket must sync physicsBackend for solid, move, pos, scale, and anchored'
  );

  // RB-283: WS backpressure skips incrementing inputSeq / recording predSeq
  const origWS = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = { OPEN: 1 };
  const bpWorld = new WorldState();
  bpWorld.inMoveX[1] = 1;
  bpWorld.inMoveZ[1] = 0;
  bpWorld.inButtons[1] = 0;
  const bpSent: Uint8Array[] = [];
  const bpWs = {
    readyState: 1,
    bufferedAmount: 8192, // > 4096 backpressure threshold
    send(d: Uint8Array) { bpSent.push(new Uint8Array(d)); },
  } as unknown as WebSocket;
  const bpNet = new NetworkManager(bpWorld, {
    onStatusChange: () => {},
    onChat: () => {},
    onRoundSync: () => {},
    onPeerCountChange: () => {},
  });
  try {
    bpNet.attachWebSocketRoom(bpWs, false, 1, 'Cli', bpWorld.getPlayerAvatar(0));
    bpWorld.inMoveX[1] = 1;
    bpWorld.inMoveZ[1] = 0;
    bpWorld.inButtons[1] = 0;
    (bpNet as unknown as { clientWelcomed: boolean; localHasFirstSnap: boolean }).clientWelcomed = true;
    (bpNet as unknown as { localHasFirstSnap: boolean }).localHasFirstSnap = true;
    bpSent.length = 0;
    const seqBefore = (bpNet as unknown as { inputSeq: number }).inputSeq;
    bpNet.tickNetwork(1000);
    const seqAfter = (bpNet as unknown as { inputSeq: number }).inputSeq;
    assert.equal(bpSent.filter((p) => p[0] === 1).length, 0, 'RB-283: non-critical PKT_INPUT must be skipped under WS backpressure');
    assert.equal(seqAfter, seqBefore, 'RB-283: inputSeq must NOT increment when input is dropped by backpressure');
  } finally {
    bpNet.disconnectAll();
    if (origWS === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket;
    else (globalThis as { WebSocket?: unknown }).WebSocket = origWS;
  }
});

test('Sub-block C RB-117: disconnectAll() mid-handshake aborts joinLanRoom without overwriting Offline / Solo status', async () => {
  const world = new WorldState();
  let lastStatus = '';
  const net = new NetworkManager(world, {
    onStatusChange: (s) => { lastStatus = s; },
    onChat: () => {},
    onRoundSync: () => {},
    onPeerCountChange: () => {},
  });
  const origFetch = globalThis.fetch;
  let fetchCount = 0;
  try {
    globalThis.fetch = (async () => {
      fetchCount++;
      // Disconnect mid-flight while awaiting the offer fetch
      net.disconnectAll();
      return new Response('dummy-offer', { status: 200 });
    }) as typeof fetch;

    await net.joinLanRoom('ABCD', 'Tester', 0, 'http://localhost:3001');
    assert.equal(fetchCount, 1, 'RB-117: must not POST answer after disconnectAll()');
    assert.equal(lastStatus, 'Offline / Solo', 'RB-117: must not overwrite Offline / Solo status after abort');
  } finally {
    globalThis.fetch = origFetch;
    net.disconnectAll();
  }
});
