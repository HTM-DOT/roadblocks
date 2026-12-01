import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeInputPacket,
  decodeInputPacket,
  encodeSnapshotPacket,
  applySnapshotPacket,
  SnapshotInterpolator,
  INTERP_DELAY_MS,
} from './netcode';
import {
  WorldState,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  PROJ_ROCKET,
  DISASTER_TSUNAMI,
  DISASTER_LIGHTNING,
  EVENT_DOUBLE_DISASTER,
  EVENT_LOW_GRAVITY,
  DISASTER_PHASE_ACTIVE,
  BF_BURNING,
} from './physics';
import { loadMap } from './maps';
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
