import { makeCarDemoTemplate } from '../studio/studio';
import { getBrickRGB } from './avatar';
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  WorldState,
  stepWorld,
  trySeatPlayerOnBrick,
  stepSinglePlayer,
  BF_SOLID,
  BF_KILL,
  BF_SEAT,
  BF_DYNAMIC,
  BF_WATER,
  BF_CLICKABLE,
  BF_TRUSS,
  BF_DESTRUCTIBLE,
  BF_TEAM_SPAWN,
  BTN_JUMP,
  MAT_STUDDED,
  MAT_SMOOTH,
  MAT_SPAWN,
  MAT_TRUSS,
  MAT_WATER,
  MAT_HEAD,
  MAT_TSHIRT,
  MAT_MAX,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  TOOL_ROCKET,
  TOOL_SLINGSHOT,
  TOOL_SNOWBALL,
  PROJ_ROCKET,
  PROJ_PELLET,
  PROJ_SNOWBALL,
  type RaycastHit,
} from './physics';
import {
  SKYBOX_PRESETS,
  resolveSkyboxId,
  resolveAtmospherePresetName,
  type SkyboxPresetName,
} from './atmosphere';
import { initRapierPhysics, RapierPhysicsBackend } from './physicsBackend';
import { loadCustomPlace } from './maps';
import { RenderBatches, INSTANCE_FLOATS } from './instanceBuilder';
import {
  encodeSnapshotPacket,
  applySnapshotPacket,
  reconcileLocalPlayerWithReplay,
  DynamicBodyInterpolator,
  type ReplayBuffer,
} from './netcode';
import { BlockScriptRuntime } from './scriptRuntime';
import { PlaytestDataStore, PLAYER_MAX_KEYS, GLOBAL_MAX_KEYS } from './playtestDataStore';
import { BotController } from './bots';
import { sanitizeGui, type GuiElement } from './gui';
import { defaultAvatar } from './avatar';
import { STUDIO_PARTS, buildPrefabBricks } from '../studio/studio';
import { BLOCK_CATEGORIES, BLOCK_SPECS, makeBlock } from '../studio/blockScript';
import { InMemoryDataStore } from '../../server/datastore';
import { RoadblocksRepository } from '../../server/db';
import { ServerGameRoom } from '../../server/gameRoom';
import { packBricks, type PublishedPlaceRecord } from '../../server/types';

function makeReplayBuffer(): ReplayBuffer {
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
    predSeatedBrick: new Int32Array(64),
  };
  buf.predSeatedBrick!.fill(-1);
  return buf;
}

function makeQuatY(angleRad: number): [number, number, number, number] {
  const half = angleRad * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

function makeQuatX(angleRad: number): [number, number, number, number] {
  const half = angleRad * 0.5;
  return [Math.sin(half), 0, 0, Math.cos(half)];
}

// ============================================================================
// M1: Mira & Crosshair
// ============================================================================

test('M1: usePlayerTool accepts +-1.25 pitch clamp and spawns projectiles uniformly along (fx, fy, fz)', () => {
  const w = new WorldState();
  w.resetPools();
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 10;
  w.pPosY[0] = 4;
  w.pPosZ[0] = -6;
  w.pYaw[0] = 0.6;
  w.customTools = [TOOL_ROCKET, TOOL_SLINGSHOT, TOOL_SNOWBALL];

  // Test +1.25 (not truncated at 1.1) and +1.6 (clamped to 1.25) with rocket
  w.pToolSlot[0] = 1; // TOOL_ROCKET
  w.pPitch[0] = 1.25;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);

  assert.equal(w.prActive[0], 1);
  assert.equal(w.prType[0], PROJ_ROCKET);
  const cosUp = Math.cos(1.25);
  const fxUp = Math.sin(0.6) * cosUp;
  const fyUp = Math.sin(1.25);
  const fzUp = Math.cos(0.6) * cosUp;
  assert.ok(Math.abs(w.prPosX[0] - (10 + fxUp * 1.55)) < 1e-4, 'Rocket spawn X must lie along fx');
  assert.ok(Math.abs(w.prPosY[0] - (4 + 3.0 + fyUp * 1.55)) < 1e-4, 'Rocket spawn Y must lie along fy without drift');
  assert.ok(Math.abs(w.prPosZ[0] - (-6 + fzUp * 1.55)) < 1e-4, 'Rocket spawn Z must lie along fz');
  assert.ok(Math.abs(w.prVelY[0] - fyUp * 56) < 1e-3, 'Rocket velY must use full +1.25 pitch, not 1.1');
  assert.ok(w.prVelY[0] > Math.sin(1.1) * 56 + 1.0, 'Pitch 1.25 must exceed old 1.1 clamp');

  // Test -1.25 clamp with slingshot
  w.pToolSlot[0] = 2; // TOOL_SLINGSHOT
  w.pPitch[0] = -1.6; // should clamp to -1.25
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);

  assert.equal(w.prActive[1], 1);
  assert.equal(w.prType[1], PROJ_PELLET);
  const cosDn = Math.cos(-1.25);
  const fxDn = Math.sin(0.6) * cosDn;
  const fyDn = Math.sin(-1.25);
  const fzDn = Math.cos(0.6) * cosDn;
  assert.ok(Math.abs(w.prPosX[1] - (10 + fxDn * 1.45)) < 1e-4);
  assert.ok(Math.abs(w.prPosY[1] - (4 + 3.0 + fyDn * 1.45)) < 1e-4);
  assert.ok(Math.abs(w.prPosZ[1] - (-6 + fzDn * 1.45)) < 1e-4);
  assert.ok(Math.abs(w.prVelY[1] - (fyDn * 62 + 5.0 * cosDn)) < 1e-3);
});

test('M1: slingshot and snowball vertical arc boost scales down when aiming downward', () => {
  const w = new WorldState();
  w.resetPools();
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 5;
  w.pPosZ[0] = 0;
  w.pYaw[0] = 0;
  w.customTools = [TOOL_SLINGSHOT, TOOL_SNOWBALL];

  // Slingshot: level (pitch=0) vs downward (pitch=-1.0)
  w.pToolSlot[0] = 1;
  w.pPitch[0] = 0;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  const slingBoostLevel = w.prVelY[0] - Math.sin(0) * 62;

  w.pPitch[0] = -1.0;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  const slingBoostDown = w.prVelY[1] - Math.sin(-1.0) * 62;

  assert.ok(Math.abs(slingBoostLevel - 5.0) < 1e-3);
  assert.ok(Math.abs(slingBoostDown - 5.0 * Math.cos(-1.0)) < 1e-3);
  assert.ok(slingBoostDown < slingBoostLevel * 0.6, 'Slingshot arc boost must scale down with cos(pitch)');

  // Snowball: level (pitch=0) vs downward (pitch=-1.0)
  w.pToolSlot[0] = 2;
  w.pPitch[0] = 0;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.prType[2], PROJ_SNOWBALL);
  const snowBoostLevel = w.prVelY[2] - Math.sin(0) * 68;

  w.pPitch[0] = -1.0;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  const snowBoostDown = w.prVelY[3] - Math.sin(-1.0) * 68;

  assert.ok(Math.abs(snowBoostLevel - 3.2) < 1e-3);
  assert.ok(Math.abs(snowBoostDown - 3.2 * Math.cos(-1.0)) < 1e-3);
  assert.ok(snowBoostDown < snowBoostLevel * 0.6, 'Snowball arc boost must scale down with cos(pitch)');
});

// ============================================================================
// M2: Assentos & VehicleSeat
// ============================================================================

test('M2: sitting on 45-degree rotated OBB BF_SEAT succeeds and enforces single-occupancy lock', () => {
  const w = new WorldState();
  w.resetPools();
  // Ground floor
  w.addBrick(0, -1, 0, 80, 2, 80, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  // 45-degree rotated seat brick
  const seatIdx = w.addBrick(0, 0.75, 0, 3, 1.5, 3, 0.2, 0.2, 0.2, MAT_SMOOTH, BF_SOLID | BF_SEAT);
  const [qx, qy, qz, qw] = makeQuatY(Math.PI / 4);
  w.bQuat[seatIdx * 4] = qx;
  w.bQuat[seatIdx * 4 + 1] = qy;
  w.bQuat[seatIdx * 4 + 2] = qz;
  w.bQuat[seatIdx * 4 + 3] = qw;
  w.rebuildSpatialGrid();

  // Player 0 drops onto rotated seat
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 2.0;
  w.pPosZ[0] = 0;
  w.pVelY[0] = -5;

  for (let i = 0; i < 15; i++) stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pSeatedBrick[0], seatIdx, 'Player 0 must sit on 45-degree rotated OBB seat');

  // Player 1 tries to touch/drop onto the same occupied seat
  w.pConnected[1] = 1;
  w.pAlive[1] = 1;
  w.pPosX[1] = 0;
  w.pPosY[1] = 2.0;
  w.pPosZ[1] = 0;
  w.pVelY[1] = -5;

  for (let i = 0; i < 15; i++) stepSinglePlayer(w, 1, 1 / 30);
  assert.equal(w.pSeatedBrick[1], -1, 'Single-occupancy lock must prevent player 1 from sitting on occupied seat');
  assert.equal(w.pSeatedBrick[0], seatIdx, 'Player 0 must remain seated');
});

test('M2: seated player follows bQuat tilt, ignores WASD yaw spin, dismounts cleanly on BTN_JUMP, and triggers BF_KILL', () => {
  const w = new WorldState();
  w.resetPools();
  w.addBrick(0, -1, 0, 80, 2, 80, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const seatIdx = w.addBrick(0, 2.0, 0, 3, 1.5, 3, 0.2, 0.2, 0.2, MAT_SMOOTH, BF_SOLID | BF_SEAT);
  // Tilt seat around X by 30 degrees
  const tiltRad = Math.PI / 6;
  const [qx, qy, qz, qw] = makeQuatX(tiltRad);
  w.bQuat[seatIdx * 4] = qx;
  w.bQuat[seatIdx * 4 + 1] = qy;
  w.bQuat[seatIdx * 4 + 2] = qz;
  w.bQuat[seatIdx * 4 + 3] = qw;
  w.rebuildSpatialGrid();

  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pSeatedBrick[0] = seatIdx;
  w.pYaw[0] = 0;

  // Apply WASD movement input while seated: yaw must follow seat forward, not WASD spin
  w.inMoveX[0] = 1;
  w.inMoveZ[0] = 0;
  w.inYaw[0] = 1.2;
  stepSinglePlayer(w, 0, 1 / 30);

  const upY = 1 - 2 * (qx * qx + qz * qz);
  const upZ = 2 * (qy * qz + qw * qx);
  const upOff = w.bHalfY[seatIdx] + 0.05;
  assert.ok(Math.abs(w.pPosY[0] - (2.0 + upY * upOff)) < 1e-4, 'Seated player Y must follow tilted bQuat up vector');
  assert.ok(Math.abs(w.pPosZ[0] - (0 + upZ * upOff)) < 1e-4, 'Seated player Z must follow tilted bQuat up vector');
  const expectedSeatYaw = Math.atan2(-2 * (qx * qz + qw * qy), -(1 - 2 * (qx * qx + qy * qy)));
  assert.ok(Math.abs(w.pYaw[0] - expectedSeatYaw) < 1e-4, 'Seated player must follow seat yaw and ignore WASD spin');

  // Dismount on BTN_JUMP while holding moveX=1: must return immediately with no horizontal walk burst
  const preX = w.pPosX[0];
  w.inButtons[0] = BTN_JUMP;
  w.inPrevButtons[0] = 0;
  w.inMoveX[0] = 1;
  w.inMoveZ[0] = 1;
  stepSinglePlayer(w, 0, 1 / 30);

  assert.equal(w.pSeatedBrick[0], -1, 'BTN_JUMP must dismount player');
  assert.ok(w.pVelY[0] > 10, 'Dismount must impart upward jump velocity');
  assert.equal(w.pVelX[0], 0, 'Dismount tick must not apply horizontal walk burst in X');
  assert.equal(w.pVelZ[0], 0, 'Dismount tick must not apply horizontal walk burst in Z');
  assert.ok(Math.abs(w.pPosX[0] - preX) < 1e-4, 'Dismount tick must return immediately without horizontal integration');

  // Re-seat and verify BF_KILL brick overlapping seated player kills them
  w.pSeatCooldown[0] = 0;
  w.pSeatedBrick[0] = seatIdx;
  w.inButtons[0] = 0;
  w.inPrevButtons[0] = 0;
  w.addBrick(0, 3.0, 0, 6, 4, 6, 1, 0, 0, MAT_SMOOTH, BF_KILL);
  w.rebuildSpatialGrid();
  stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pAlive[0], 0, 'BF_KILL overlapping a seated player must kill them');
});

test('M2: reconcileLocalPlayerWithReplay triggers replay on pSeatedBrick mismatch even with <=0.25 pos error', () => {
  const w = new WorldState();
  w.resetPools();
  w.addBrick(0, -1, 0, 120, 2, 120, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const seatIdx = w.addBrick(0, 0.75, 0, 3, 1.5, 3, 0.2, 0.2, 0.2, MAT_SMOOTH, BF_SOLID | BF_SEAT);
  w.rebuildSpatialGrid();

  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 1.55;
  w.pPosZ[0] = 0;
  // Authoritative server says player 0 IS seated on seatIdx
  w.pSeatedBrick[0] = seatIdx;

  const buf = makeReplayBuffer();
  const ack = 12;
  const hi = ack & 63;
  buf.predSeq[hi] = ack;
  // Predicted position is within 0.05 (<= 0.25), so pos error alone would NOT trigger replay
  buf.predX[hi] = 0.02;
  buf.predY[hi] = 1.55;
  buf.predZ[hi] = 0;
  // Predicted seated state was -1 (mismatch!)
  buf.predSeatedBrick![hi] = -1;

  // Next unacked tick (13) has horizontal movement input; if seated replay runs, player stays on seat
  const n1 = 13 & 63;
  buf.predSeq[n1] = 13;
  buf.predMoveX[n1] = 1;
  buf.predMoveZ[n1] = 0;
  buf.predYaw[n1] = 0;
  buf.predPitch[n1] = 0;
  buf.predButtons[n1] = 0;
  buf.predPrevButtons[n1] = 0;
  buf.predSeatedBrick![n1] = -1;

  reconcileLocalPlayerWithReplay(
    w,
    0,
    ack,
    13,
    new Float32Array([0, 1.55, 0, 0, 0, 0, 1]),
    buf,
    [0, 0, 0]
  );

  assert.equal(w.pSeatedBrick[0], seatIdx, 'Replay must respect authoritative pSeatedBrick');
  assert.equal(buf.predSeatedBrick![hi], seatIdx, 'History slot at ackSeq must sync to authoritative pSeatedBrick');
  assert.ok(Math.abs(w.pPosX[0]) < 1e-3, 'Replayed tick while seated must stay anchored to seat X');
});

test('M2: DynamicBodyInterpolator positions local and remote seated players on interpolated seat pose and restores cleanly', () => {
  const w = new WorldState();
  w.resetPools();
  const seatIdx = w.addBrick(10, 2, 0, 3, 1.5, 3, 0.2, 0.2, 0.2, MAT_SMOOTH, BF_SOLID | BF_SEAT | BF_DYNAMIC);
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pSeatedBrick[0] = seatIdx;
  w.pPosX[0] = 10; w.pPosY[0] = 2.8; w.pPosZ[0] = 0;

  w.pConnected[1] = 1;
  w.pAlive[1] = 1;
  w.pSeatedBrick[1] = seatIdx;
  w.pPosX[1] = 10; w.pPosY[1] = 2.8; w.pPosZ[1] = 0;

  const interp = new DynamicBodyInterpolator();
  // Snapshot 1 at t=1000: seat at x=0
  interp.pushDynamicBody(seatIdx, 1000, 0, 2, 0, 0, 0, 0, 1);
  // Snapshot 2 at t=1100: seat at x=10
  interp.pushDynamicBody(seatIdx, 1100, 10, 2, 0, 0, 0, 0, 1);

  // At nowMs=1150, span=100, alpha=(1150-1100)/100 = 0.5 -> interpolated seat x=5
  const applied = interp.applyForRender(1150, w);
  assert.equal(applied, true);
  assert.ok(Math.abs(w.bPosX[seatIdx] - 5.0) < 1e-3);
  assert.ok(Math.abs(w.pPosX[0] - 5.0) < 1e-3, 'Local seated player must move to interpolated seat X');
  assert.ok(Math.abs(w.pPosX[1] - 5.0) < 1e-3, 'Remote seated player must move to interpolated seat X');
  assert.ok(Math.abs(w.pPosY[0] - (2 + 0.75 + 0.05)) < 1e-3, 'Local seated player Y must sit on seat top');
  assert.ok(Math.abs(w.pPosY[1] - (2 + 0.75 + 0.05)) < 1e-3, 'Remote seated player Y must sit on seat top');

  interp.restoreAfterRender(w);
  assert.ok(Math.abs(w.bPosX[seatIdx] - 10.0) < 1e-3, 'Seat brick must restore cleanly');
  assert.ok(Math.abs(w.pPosX[0] - 10.0) < 1e-3, 'Local seated player must restore cleanly');
  assert.ok(Math.abs(w.pPosX[1] - 10.0) < 1e-3, 'Remote seated player must restore cleanly');
});

test('M2: RenderBatches produces lowered torso Y and seated limb pose when pSeatedBrick[0] >= 0', () => {
  const w = new WorldState();
  w.resetPools();
  const seatIdx = w.addBrick(0, 1, 0, 3, 1.5, 3, 0.3, 0.3, 0.3, MAT_SMOOTH, BF_SOLID | BF_SEAT);
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 2;
  w.pPosZ[0] = 0;
  w.pGrounded[0] = 1;
  w.pToolSlot[0] = 0;

  const batches = new RenderBatches();

  // Standing build: brick 0 is the seat, brick 1 is player 0 torso
  w.pSeatedBrick[0] = -1;
  batches.buildFromWorld(w, -1);
  const standTorsoY = batches.brickOpaque[1 * INSTANCE_FLOATS + 13];
  const standLeftLegM1 = batches.brickOpaque[2 * INSTANCE_FLOATS + 5]; // Y-axis up component of leg

  // Seated build
  w.pSeatedBrick[0] = seatIdx;
  batches.buildFromWorld(w, -1);
  const seatTorsoY = batches.brickOpaque[1 * INSTANCE_FLOATS + 13];
  const seatLeftLegM1 = batches.brickOpaque[2 * INSTANCE_FLOATS + 5];

  assert.ok(seatTorsoY < standTorsoY - 1.0, `Seated torsoY (${seatTorsoY}) must be lower than standing (${standTorsoY})`);
  assert.ok(Math.abs((standTorsoY - seatTorsoY) - 1.35) < 0.05, 'Seated torso must lower by ~1.35 studs');
  assert.ok(Math.abs(seatLeftLegM1 - standLeftLegM1) > 0.5, 'Seated legs must pitch forward compared to standing');
});

// ============================================================================
// M3: Truss Ladder, Presets & Part Palettes
// ============================================================================

test('M3: STUDIO_PARTS categories, truss flags, seat flags, and Moving Platform label', () => {
  const validCategories = new Set(['basic', 'gameplay', 'interactive', 'prefabs']);
  assert.ok(STUDIO_PARTS.length > 0);
  for (const part of STUDIO_PARTS) {
    assert.ok(validCategories.has(part.category), `Part '${part.id}' has invalid category '${part.category}'`);
  }

  const truss = STUDIO_PARTS.find((p) => p.id === 'truss');
  assert.ok(truss, 'truss part must exist');
  assert.equal(truss.flags, BF_SOLID | BF_TRUSS, 'truss must have BF_SOLID | BF_TRUSS');

  const seat = STUDIO_PARTS.find((p) => p.id === 'seat');
  assert.ok(seat, 'seat part must exist');
  assert.equal(seat.flags, BF_SOLID | BF_SEAT | BF_DYNAMIC, 'seat must have BF_SOLID | BF_SEAT | BF_DYNAMIC');

  const moving = STUDIO_PARTS.find((p) => p.id === 'moving');
  assert.ok(moving, 'moving part must exist');
  assert.equal(moving.label, 'Moving Platform');
});

test('M3: BF_SOLID | BF_TRUSS climbing supports hold-steady, climb up, climb down, and standable top', () => {
  const w = new WorldState();
  w.resetPools();
  // Ground at y=0 (top=0)
  w.addBrick(0, -1, 0, 80, 2, 80, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  // Solid truss centered at (0, 5, -3), size 2x10x2 -> x in [-1,1], y in [0,10], z in [-4,-2]
  w.addBrick(0, 5, -3, 2, 10, 2, 0.4, 0.4, 0.4, MAT_TRUSS, BF_SOLID | BF_TRUSS);
  w.rebuildSpatialGrid();

  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 2.0;
  w.pPosZ[0] = -1.1; // right in front of truss face at z = -2
  w.pYaw[0] = 0;

  // 1. Push into truss (inMoveZ = -1 -> moves in -Z toward truss)
  w.inMoveX[0] = 0;
  w.inMoveZ[0] = -1;
  for (let i = 0; i < 6; i++) stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pClimbing[0], 1, 'Touching solid truss must set pClimbing = 1');
  assert.ok(w.pVelY[0] > 0, `Pushing into truss must climb up (velY=${w.pVelY[0]})`);
  const climbedY = w.pPosY[0];
  assert.ok(climbedY > 2.2, 'Player Y must increase while climbing up');

  // 2. Release keys: must hold steady (velY === 0) and NOT fall off
  w.inMoveX[0] = 0;
  w.inMoveZ[0] = 0;
  for (let i = 0; i < 10; i++) stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pClimbing[0], 1, 'Releasing keys on truss must remain climbing');
  assert.equal(w.pVelY[0], 0, 'Releasing keys on truss must hold steady with velY === 0');
  assert.ok(Math.abs(w.pPosY[0] - climbedY) < 0.05, 'Player must not fall when releasing keys on truss');

  // 3. Pull away from truss (inMoveZ = +1 -> away from truss): climbs down (velY < 0)
  w.inMoveZ[0] = 1;
  stepSinglePlayer(w, 0, 1 / 30);
  assert.ok(w.pVelY[0] < 0, `Pulling away from truss must climb down (velY=${w.pVelY[0]})`);

  // 4. Top of solid truss (y=10) is standable
  w.pClimbing[0] = 0;
  w.pClimbBrick[0] = -1;
  w.inMoveX[0] = 0;
  w.inMoveZ[0] = 0;
  w.pPosX[0] = 0;
  w.pPosY[0] = 10.6;
  w.pPosZ[0] = -3.0;
  w.pVelX[0] = 0;
  w.pVelY[0] = -4;
  w.pVelZ[0] = 0;
  for (let i = 0; i < 15; i++) stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pGrounded[0], 1, 'Top of BF_SOLID | BF_TRUSS must be standable');
  assert.ok(Math.abs(w.pPosY[0] - 10.0) < 0.15, `Player should stand at y~10, got ${w.pPosY[0]}`);
});

test('M3: buildPrefabBricks produces cylindrical-trunk tree and rotated tower with BF_SOLID|BF_TRUSS|BF_DESTRUCTIBLE ladder', () => {
  const tree = buildPrefabBricks('prefab_tree', 10, 0, 20, 0, 7);
  assert.ok(tree && tree.length >= 4, 'prefab_tree must produce trunk + multi-tier canopy');
  const cylTrunks = tree.filter((b) => b.shape === SHAPE_CYLINDER);
  const canopyTiers = tree.filter((b) => b.y >= 6.0);
  const sphereCanopy = tree.filter((b) => b.shape === SHAPE_SPHERE);
  assert.ok(cylTrunks.length >= 1, 'prefab_tree must include cylindrical trunk');
  assert.ok(canopyTiers.length >= 3, 'prefab_tree must have multi-tier canopy');
  assert.ok(sphereCanopy.length >= 2, 'prefab_tree canopy must include upper sphere tiers');

  const tower0 = buildPrefabBricks('prefab_tower', 0, 0, 0, 0, 1);
  const tower1 = buildPrefabBricks('prefab_tower', 0, 0, 0, 1, 1);
  assert.ok(tower0 && tower1 && tower0.length === tower1.length);

  const ladder0 = tower0.find((b) => b.mat === MAT_TRUSS);
  const ladder1 = tower1.find((b) => b.mat === MAT_TRUSS);
  assert.ok(ladder0 && ladder1, 'prefab_tower must include a truss ladder');
  assert.equal(
    ladder0.flags,
    BF_SOLID | BF_TRUSS | BF_DESTRUCTIBLE,
    'prefab_tower ladder must have BF_SOLID | BF_TRUSS | BF_DESTRUCTIBLE'
  );
  // rotY=0 ladder is at (0, 5, 5.2); rotY=1 rotates (ox, oz) -> (oz, -ox) = (5.2, 0)
  assert.ok(Math.abs(ladder0.x - 0) < 1e-4 && Math.abs(ladder0.z - 5.2) < 1e-4);
  assert.ok(Math.abs(ladder1.x - 5.2) < 1e-4 && Math.abs(ladder1.z - 0) < 1e-4, 'rotY=1 must rotate ladder offset');
  for (let i = 0; i < tower1.length; i++) {
    assert.equal(tower1[i].rotY, 1, 'All tower sub-bricks must carry rotated rotY');
  }
});

// ============================================================================
// M4: Teams & Leaderboard
// ============================================================================

test('M4: loadCustomPlace populates teamDefs, sets neutral MAT_SPAWN to team=-1, and honors BF_TEAM_SPAWN team=0', () => {
  const w = new WorldState();
  const teams = [
    { id: 0, name: 'Knights', colorIdx: 1, hex: '#0d69ac', autoAssign: true },
    { id: 1, name: 'Dragons', colorIdx: 3, hex: '#c4281c', autoAssign: true },
    { id: 2, name: 'Spectators', colorIdx: 10, hex: '#a3a2a5', autoAssign: false },
  ];
  const bricks = [
    { x: 0, y: -1, z: 0, sx: 40, sy: 2, sz: 40, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: -10, y: 0.5, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 9, mat: MAT_SPAWN, flags: BF_SOLID },
    { x: 10, y: 0.5, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID | BF_TEAM_SPAWN, param: 0 },
  ];

  loadCustomPlace(w, bricks, [1], -28, undefined, undefined, teams);
  assert.equal(w.teamDefs.length, 3);
  assert.equal(w.teamDefs[0].name, 'Knights');
  assert.equal(w.teamDefs[2].autoAssign, false);
  assert.equal(w.spawnCount, 2);
  assert.equal(w.spawnTeam[0], -1, 'Neutral MAT_SPAWN must have team = -1');
  assert.equal(w.spawnTeam[1], 0, 'BF_TEAM_SPAWN with param=0 must have team = 0');
});

test('M4: netcode snapshot round-trip preserves >4 teams, Int32 teamScores, and empty-team backward compatibility', () => {
  // Case A: >4 teams & non-zero Int32 teamScores (including negative)
  const host = new WorldState();
  host.resetPools();
  host.pConnected[0] = 1;
  host.pConnected[1] = 1;
  host.pTeam[0] = 7;
  host.pTeam[1] = 2;
  host.teamDefs = Array.from({ length: 8 }, (_, id) => ({
    id,
    name: `Team ${id}`,
    colorIdx: id % 24,
    autoAssign: true,
  }));
  host.teamScores[0] = 420;
  host.teamScores[7] = -15;

  const pkt = encodeSnapshotPacket(host, 55);
  const client = new WorldState();
  client.resetPools();
  const ack = applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), client, 1);

  assert.equal(ack, 55);
  assert.equal(client.pTeam[0], 7, 'Extended team ID (>4) must survive snapshot round-trip');
  assert.equal(client.pTeam[1], 2);
  assert.equal(client.teamScores[0], 420, 'Positive Int32 teamScore must survive snapshot round-trip');
  assert.equal(client.teamScores[7], -15, 'Negative Int32 teamScore must survive snapshot round-trip');

  // Case B: empty teams & zero teamScores -> backward compatible (no extra trailer overhead)
  const emptyHost = new WorldState();
  emptyHost.resetPools();
  emptyHost.pConnected[0] = 1;
  emptyHost.pTeam[0] = 1;
  const emptyPkt = encodeSnapshotPacket(emptyHost, 56);
  const emptyClient = new WorldState();
  emptyClient.resetPools();
  const emptyAck = applySnapshotPacket(new DataView(emptyPkt.buffer, emptyPkt.byteOffset, emptyPkt.byteLength), emptyClient, 0);
  assert.equal(emptyAck, 56);
  assert.equal(emptyClient.pTeam[0], 1);
  assert.equal(emptyClient.teamScores[0], 0);
});

test('M4: BlockScriptRuntime executes team score, player count, ctrl_for_team, and p_set_team with custom names & numeric sockets', () => {
  const w = new WorldState();
  w.resetPools();
  w.teamDefs = [
    { id: 0, name: 'Red', colorIdx: 3, autoAssign: true },
    { id: 1, name: 'Blue', colorIdx: 1, autoAssign: true },
    { id: 5, name: 'Ninjas', colorIdx: 12, autoAssign: true },
  ];
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pTeam[0] = 0;
  w.pConnected[1] = 1; w.pAlive[1] = 1; w.pTeam[1] = 5;
  w.pConnected[2] = 1; w.pAlive[2] = 1; w.pTeam[2] = 5;

  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
  });

  const forTeamBlock = makeBlock('ctrl_for_team', { team: 'Ninjas' });
  forTeamBlock.body = [makeBlock('p_add_score', { amt: 10 })];

  rt.loadScripts([{
    id: 'team-script',
    name: 'Teams',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('t_set_score', { team: 'Ninjas', val: 100 }),
      makeBlock('t_add_score', { team: 5, by: 25 }),
      makeBlock('var_set', { name: 'ninjaScore' }, { val: makeBlock('t_get_score', { team: 'Ninjas' }) }),
      makeBlock('var_set', { name: 'ninjaCount' }, { val: makeBlock('t_player_count', { team: 5 }) }),
      forTeamBlock,
      makeBlock('p_set_team', { team: 'Ninjas' }),
    ]],
  }], 'server');

  rt.triggerGameStart();
  rt.tick(w, 1 / 30);

  assert.equal(w.teamScores[5], 125);
  assert.equal(rt.getGlobalVar('ninjaScore'), 125);
  assert.equal(rt.getGlobalVar('ninjaCount'), 2);
  assert.equal(w.pCustomScore[0], 0, 'Player 0 (Red) must not be affected by Ninjas loop');
  assert.equal(w.pCustomScore[1], 10, 'Player 1 (Ninjas) must receive +10 score');
  assert.equal(w.pCustomScore[2], 10, 'Player 2 (Ninjas) must receive +10 score');

  // Verify p_set_team with numeric socket via player spawn
  rt.loadScripts([{
    id: 'team-assign',
    name: 'Assign',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('p_set_team', {}, { team: makeBlock('op_math', { a: 2, fn: '+', b: 3 }) }),
    ]],
  }], 'server');
  rt.triggerPlayerSpawn(0);
  rt.tick(w, 1 / 30);
  assert.equal(w.pTeam[0], 5, 'p_set_team with numeric socket (2+3=5) must assign team 5');
});

test('M4: ServerGameRoom balances newly joined players across autoAssign !== false teams', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-m4-teams-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  try {
    const place: PublishedPlaceRecord = {
      id: 'place-teams-balance',
      creatorId: 'creator-1',
      creatorName: 'Builder',
      title: 'Team Arena',
      description: 'Balanced teams test',
      genre: 'Fighting',
      maxPlayers: 8,
      tools: [1],
      brickCount: 1,
      packedBricks: packBricks([
        { x: 0, y: -1, z: 0, sx: 40, sy: 2, sz: 40, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID },
      ]),
      teams: [
        { id: 0, name: 'Alpha', colorIdx: 3, autoAssign: true },
        { id: 1, name: 'Beta', colorIdx: 1, autoAssign: true },
        { id: 2, name: 'Refs', colorIdx: 10, autoAssign: false },
      ],
      copyLocked: false,
      thumbCamera: { eye: [20, 15, 20], target: [0, 0, 0] },
      thumbDataUrl: '',
      visits: 0,
      likes: 0,
      dislikes: 0,
      favorites: 0,
      createdAt: 1000,
      updatedAt: 1000,
    };
    repo.upsertPlace(place);

    const room = new ServerGameRoom(
      'srv-team-balance',
      place.id,
      repo,
      {
        sendBinaryToClient: () => {},
        broadcastBinaryToRoom: () => {},
      },
      false
    );
    try {
      room.addPlayer('c0', 0, null, 'P0', defaultAvatar());
      room.addPlayer('c1', 1, null, 'P1', defaultAvatar());
      room.addPlayer('c2', 2, null, 'P2', defaultAvatar());
      room.addPlayer('c3', 3, null, 'P3', defaultAvatar());

      const assigned = [room.world.pTeam[0], room.world.pTeam[1], room.world.pTeam[2], room.world.pTeam[3]];
      assert.ok(assigned.every((t) => t === 0 || t === 1), `Non-autoAssign team 2 must not be assigned, got ${assigned}`);
      const count0 = assigned.filter((t) => t === 0).length;
      const count1 = assigned.filter((t) => t === 1).length;
      assert.equal(count0, 2, 'Team 0 should have 2 players');
      assert.equal(count1, 2, 'Team 1 should have 2 players');
    } finally {
      room.dispose();
    }
  } finally {
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH;
    else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
});

// ============================================================================
// M5: DataStore
// ============================================================================

test('M5: BLOCK_CATEGORIES includes datastore and all ds_* blocks belong to datastore', () => {
  assert.ok(
    BLOCK_CATEGORIES.some((c) => c.id === 'datastore'),
    'BLOCK_CATEGORIES must include datastore category'
  );
  const dsBlocks = BLOCK_SPECS.filter((b) => b.op.startsWith('ds_'));
  assert.ok(dsBlocks.length >= 10, `Expected at least 10 ds_* blocks, found ${dsBlocks.length}`);
  for (const b of dsBlocks) {
    assert.equal(b.category, 'datastore', `Block '${b.op}' must belong to 'datastore' category`);
  }
});

test('M5: PlaytestDataStore supports delete/has/global/snapshot, blocks reserved keys, and enforces caps', () => {
  const ds = new PlaytestDataStore();
  ds.setPlayerKeyDirect(0, 'coins', 50);
  assert.equal(ds.hasPlayerKey(0, 'coins'), true);
  ds.deletePlayerKey(0, 'coins');
  assert.equal(ds.hasPlayerKey(0, 'coins'), false);

  ds.saveGlobal('season', 4);
  assert.equal(ds.loadGlobal('season'), 4);
  ds.saveGlobal('season', null);
  assert.equal(ds.loadGlobal('season'), undefined);

  // Reserved prototype-pollution keys must be blocked
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    ds.setPlayerKeyDirect(0, bad, 'pwn');
    assert.equal(ds.hasPlayerKey(0, bad), false, `Player key '${bad}' must be blocked`);
    ds.saveGlobal(bad, 'pwn');
    assert.equal(ds.loadGlobal(bad), undefined, `Global key '${bad}' must be blocked`);
  }

  // Enforce player key cap
  for (let i = 0; i < PLAYER_MAX_KEYS + 10; i++) {
    ds.setPlayerKeyDirect(1, `k${i}`, i);
  }
  const snap1 = ds.snapshot();
  assert.equal(Object.keys(snap1.players['1']).length, PLAYER_MAX_KEYS, 'Player keys must be capped at PLAYER_MAX_KEYS');

  // Enforce global key cap
  for (let i = 0; i < GLOBAL_MAX_KEYS + 10; i++) {
    ds.saveGlobal(`g${i}`, i);
  }
  const snap2 = ds.snapshot();
  assert.equal(Object.keys(snap2.globals).length, GLOBAL_MAX_KEYS, 'Global keys must be capped at GLOBAL_MAX_KEYS');
});

test('M5: BlockScriptRuntime executes ds_delete_pvar, ds_has_pvar, ds_save_global, ds_load_global and warns once when hooks absent', () => {
  const ds = new PlaytestDataStore();
  const world = new WorldState();
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    ...ds.hooks(),
  });

  rt.loadScripts([{
    id: 'ds-ops',
    name: 'DS Ops',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('ds_save_pvar', { key: 'gems', val: 99 }),
      makeBlock('var_set', { name: 'hasBefore' }, { val: makeBlock('ds_has_pvar', { key: 'gems' }) }),
      makeBlock('ds_delete_pvar', { key: 'gems' }),
      makeBlock('var_set', { name: 'hasAfter' }, { val: makeBlock('ds_has_pvar', { key: 'gems' }) }),
      makeBlock('ds_save_global', { key: 'worldBoss', val: 'Hydra' }),
      makeBlock('var_set', { name: 'boss' }, { val: makeBlock('ds_load_global', { key: 'worldBoss', def: 'None' }) }),
    ]],
  }], 'server');

  rt.triggerPlayerSpawn(0);
  rt.tick(world, 1 / 30);

  assert.equal(rt.getGlobalVar('hasBefore'), 1);
  assert.equal(rt.getGlobalVar('hasAfter'), 0);
  assert.equal(ds.hasPlayerKey(0, 'gems'), false);
  assert.equal(rt.getGlobalVar('boss'), 'Hydra');
  assert.equal(ds.loadGlobal('worldBoss'), 'Hydra');

  // Missing hooks: emit exactly ONE warning even across multiple ds_* calls
  const rtNoHooks = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
  });
  rtNoHooks.loadScripts([{
    id: 'ds-missing',
    name: 'DS Missing',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('ds_save_pvar', { key: 'a', val: 1 }),
      makeBlock('ds_delete_pvar', { key: 'a' }),
      makeBlock('ds_save_global', { key: 'b', val: 2 }),
      makeBlock('var_set', { name: 'x' }, { val: makeBlock('ds_load_global', { key: 'b', def: 7 }) }),
      makeBlock('var_set', { name: 'h' }, { val: makeBlock('ds_has_pvar', { key: 'a' }) }),
    ]],
  }], 'server');
  rtNoHooks.triggerPlayerSpawn(0);
  rtNoHooks.tick(world, 1 / 30);

  const dsWarnings = rtNoHooks.debugLogs.filter((l) => l.includes('[DataStore]'));
  assert.equal(dsWarnings.length, 1, `Expected single warning when hooks absent, got ${dsWarnings.length}`);
  assert.equal(rtNoHooks.getGlobalVar('x'), 7);
  assert.equal(rtNoHooks.getGlobalVar('h'), 0);
});

test('M5: InMemoryDataStore supports deletePlayerKey, listPlacePlayerData, clearLeaderboard, global data, and rejects reserved keys', async () => {
  const ds = new InMemoryDataStore();
  await ds.savePlayerData('place-1', 'u1', { coins: 10, level: 2 });
  await ds.savePlayerData('place-1', 'u2', { coins: 25 });
  await ds.savePlayerData('place-2', 'u3', { coins: 99 });

  const listed = await ds.listPlacePlayerData('place-1');
  assert.equal(listed.length, 2);
  assert.ok(listed.some((r) => r.userId === 'u1' && r.data.coins === 10));
  assert.ok(listed.some((r) => r.userId === 'u2' && r.data.coins === 25));

  await ds.deletePlayerKey('place-1', 'u1', 'coins');
  const u1After = await ds.loadPlayerData('place-1', 'u1');
  assert.equal(u1After.coins, undefined);
  assert.equal(u1After.level, 2);

  await ds.setLeaderboardScore('place-1', 'Wins', 'u1', 'Alice', 12);
  assert.equal((await ds.getLeaderboardTop('place-1', 'Wins', 10)).length, 1);
  await ds.clearLeaderboard('place-1', 'Wins');
  assert.equal((await ds.getLeaderboardTop('place-1', 'Wins', 10)).length, 0);

  await ds.saveGlobalKey('place-1', 'jackpot', 500);
  await ds.saveGlobalKey('place-1', '__proto__', 'bad');
  await ds.saveGlobalKey('place-1', 'constructor', 'bad');
  await ds.saveGlobalKey('place-1', 'prototype', 'bad');
  const globals = await ds.loadGlobalData('place-1');
  assert.equal(globals.jackpot, 500);
  assert.equal(Object.prototype.hasOwnProperty.call(globals, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(globals, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(globals, 'prototype'), false);

  await ds.saveGlobalKey('place-1', 'jackpot', null);
  const globalsAfter = await ds.loadGlobalData('place-1');
  assert.equal(globalsAfter.jackpot, undefined);
});

test('M4 regression: sparse team IDs preserve teamScores in snapshot and loadCustomPlace rejects non-#RRGGBB hex', () => {
  const host = new WorldState();
  loadCustomPlace(
    host,
    [{ x: 0, y: 0, z: 0, sx: 10, sy: 1, sz: 10, colorIdx: 0, mat: 0, flags: BF_SOLID }],
    [1], -28, undefined, undefined,
    [
      { id: 0, name: 'Alpha', colorIdx: 1, hex: '#112233' },
      { id: 5, name: 'Sparse', colorIdx: 3, hex: '#ff0000;position:fixed' },
    ],
  );
  assert.equal(host.teamDefs[0].hex, '#112233');
  assert.equal(host.teamDefs[1].hex, undefined, 'invalid CSS-injection hex must be stripped');

  host.pConnected[0] = 1;
  host.pAlive[0] = 1;
  host.pTeam[0] = 5;
  host.teamScores[0] = 12;
  host.teamScores[5] = 77;
  const pkt = encodeSnapshotPacket(host, 60);

  const client = new WorldState();
  client.resetPools();
  applySnapshotPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), client, 0);
  assert.equal(client.teamScores[0], 12);
  assert.equal(client.teamScores[5], 77, 'sparse team ID score must survive snapshot round-trip');
  assert.equal(client.pTeam[0], 5);
});

// ============================================================================
// Core Engine Mechanics Overhaul: 3D Swimming, Zero-Alloc Raycast, Skyboxes, 4-Wheel VehicleSeat
// ============================================================================

test('Core Overhaul: 3D swimming in BF_WATER (enter, dive with negative pitch, swim up, surface exit leap)', () => {
  const w = new WorldState();
  w.resetPools();
  // Pool floor at y = -1 (top at 0), water volume from y = 0 to y = 20 (center y = 10, height = 20)
  w.addBrick(0, -1, 0, 40, 2, 40, 0.4, 0.4, 0.4, MAT_STUDDED, BF_SOLID);
  w.addBrick(0, 10, 0, 30, 20, 30, 0.1, 0.5, 0.9, MAT_WATER, BF_WATER, 0.65);
  w.rebuildSpatialGrid();

  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 10;
  w.pPosZ[0] = 0;
  w.pVelX[0] = 0;
  w.pVelY[0] = 0;
  w.pVelZ[0] = 0;
  w.inMoveX[0] = 0;
  w.inMoveZ[0] = 0;
  w.inPitch[0] = 0;
  w.inButtons[0] = 0;

  // 1. Entering water activates pSwimming and records surface Y = 20
  stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pSwimming[0], 1, 'Player inside BF_WATER must have pSwimming === 1');
  assert.equal(w.pWaterSurfaceY[0], 20, 'pWaterSurfaceY must match water top');
  assert.equal(w.pGrounded[0], 0);

  // 2. Diving with negative pitch and forward input pushes player downward
  const yBeforeDive = w.pPosY[0];
  w.inMoveZ[0] = -1;
  w.inPitch[0] = -0.8;
  for (let t = 0; t < 15; t++) stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pSwimming[0], 1);
  assert.ok(w.pVelY[0] < -2.0, `Expected negative dive velocity, got ${w.pVelY[0]}`);
  assert.ok(w.pPosY[0] < yBeforeDive - 1.5, `Expected player to dive deeper: before=${yBeforeDive}, after=${w.pPosY[0]}`);

  // 3. Swimming upward from deep underwater with BTN_JUMP
  const yBeforeRise = w.pPosY[0];
  w.inMoveZ[0] = 0;
  w.inPitch[0] = 0;
  w.inButtons[0] = BTN_JUMP;
  for (let t = 0; t < 15; t++) stepSinglePlayer(w, 0, 1 / 30);
  assert.ok(w.pVelY[0] > 4.0, `Expected upward swim velocity with BTN_JUMP, got ${w.pVelY[0]}`);
  assert.ok(w.pPosY[0] > yBeforeRise + 1.5, `Expected player to rise: before=${yBeforeRise}, after=${w.pPosY[0]}`);

  // 4. Surface exit leap when near surface (py + 2.6 >= wTop - 0.5 and py + 2.4 < wTop)
  w.pPosY[0] = 17.2; // 17.2 + 2.4 = 19.6 < 20, 17.2 + 2.6 = 19.8 >= 19.5
  w.pVelY[0] = 0;
  w.inButtons[0] = BTN_JUMP;
  stepSinglePlayer(w, 0, 1 / 30);
  assert.equal(w.pSwimming[0], 0, 'Surface exit leap must clear pSwimming');
  assert.ok(w.pVelY[0] >= 23.0, `Expected surface exit leap velocity ~23.5, got ${w.pVelY[0]}`);

  // 5. killPlayer resets pSwimming and pWaterSurfaceY
  w.pSwimming[0] = 1;
  w.pWaterSurfaceY[0] = 20;
  w.killPlayer(0, -1);
  assert.equal(w.pSwimming[0], 0);
  assert.equal(w.pWaterSurfaceY[0], 0);
});

test('Core Overhaul: raycastBricksInto zero-alloc matches raycastBricks and tracks clickableBrickCount', () => {
  const w = new WorldState();
  w.resetPools();
  assert.equal(w.clickableBrickCount, 0);

  const solidB = w.addBrick(0, 2, -10, 4, 4, 4, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID);
  const clickB = w.addBrick(0, 2, -5, 2, 2, 2, 0.2, 0.8, 0.2, MAT_SMOOTH, BF_CLICKABLE);
  assert.equal(w.clickableBrickCount, 1);

  w.setBrickClickable(solidB, true, 40);
  assert.equal(w.clickableBrickCount, 2);
  w.setBrickClickable(solidB, false);
  assert.equal(w.clickableBrickCount, 1);

  w.setBrickActive(clickB, 0);
  assert.equal(w.clickableBrickCount, 0);
  w.setBrickActive(clickB, 1);
  assert.equal(w.clickableBrickCount, 1);
  w.rebuildSpatialGrid();

  const out: RaycastHit = { brickIdx: -1, dist: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };

  // Solid-only ray skips non-solid clickable brick and hits solidB
  const refSolid = w.raycastBricks(0, 2, 0, 0, 0, -1, 100, false);
  const hitSolid = w.raycastBricksInto(0, 2, 0, 0, 0, -1, 100, false, out);
  assert.equal(hitSolid, true);
  assert.ok(refSolid);
  assert.equal(out.brickIdx, solidB);
  assert.deepEqual(out, refSolid);

  // Solid-or-clickable ray hits closer clickB
  const refClick = w.raycastBricks(0, 2, 0, 0, 0, -1, 100, true);
  const hitClick = w.raycastBricksInto(0, 2, 0, 0, 0, -1, 100, true, out);
  assert.equal(hitClick, true);
  assert.ok(refClick);
  assert.equal(out.brickIdx, clickB);
  assert.deepEqual(out, refClick);

  // Miss ray returns false
  assert.equal(w.raycastBricksInto(0, 2, 0, 0, 1, 0, 100, true, out), false);

  w.resetPools();
  assert.equal(w.clickableBrickCount, 0);
});

test('Core Overhaul: SKYBOX_PRESETS, resolveSkyboxId, resolveAtmospherePresetName, MAT_WATER and loadCustomPlace', () => {
  assert.equal(MAT_WATER, 11);
  assert.equal(MAT_MAX, 11);

  const names: SkyboxPresetName[] = [
    'classic', 'sunset', 'night_stars', 'space_nebula',
    'overcast', 'volcano', 'desert', 'aurora',
  ];
  const ids = new Set<number>();
  for (const name of names) {
    const meta = SKYBOX_PRESETS[name];
    assert.ok(meta, `Missing SKYBOX_PRESETS.${name}`);
    assert.equal(meta.name, name);
    assert.ok(meta.id >= 0 && meta.id <= 7);
    ids.add(meta.id);
  }
  assert.equal(ids.size, 8);

  const w = new WorldState();
  w.resetPools();
  assert.equal(w.skyboxPreset, 'classic');
  assert.equal(resolveSkyboxId(w), 0);
  assert.equal(resolveAtmospherePresetName(w), 'day');

  w.skyboxPreset = 'volcano';
  assert.equal(resolveSkyboxId(w), SKYBOX_PRESETS.volcano.id);
  assert.equal(resolveAtmospherePresetName(w), 'volcano');

  // Explicit atmospherePreset overrides skyboxPreset atmosphere
  w.atmospherePreset = 'blizzard';
  assert.equal(resolveAtmospherePresetName(w), 'blizzard');

  // Unknown skybox falls back to classic (id 0)
  w.skyboxPreset = 'nonexistent';
  assert.equal(resolveSkyboxId(w), 0);

  // loadCustomPlace applies skybox and copies extended joint fields
  loadCustomPlace(
    w,
    [
      { x: 0, y: 2, z: 0, sx: 4, sy: 1, sz: 6, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID | BF_DYNAMIC, anchored: false },
      { x: 2.5, y: 1.5, z: 2, sx: 1, sy: 1, sz: 1, colorIdx: 2, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, shape: SHAPE_CYLINDER, anchored: false },
    ],
    [1],
    -28,
    [
      {
        type: 'motor',
        brickA: 0,
        brickB: 1,
        axis: [1, 0, 0],
        motorSpeed: 20,
        motorMaxTorque: 42,
        driveRole: 'drive_steer',
        invertDrive: true,
        maxSteerAngle: 0.45,
      },
    ],
    undefined,
    undefined,
    'aurora',
  );
  assert.equal(w.skyboxPreset, 'aurora');
  assert.equal(resolveSkyboxId(w), SKYBOX_PRESETS.aurora.id);
  assert.equal(w.joints.length, 1);
  assert.equal(w.joints[0].type, 'motor');
  assert.equal(w.joints[0].motorMaxTorque, 42);
  assert.equal(w.joints[0].driveRole, 'drive_steer');
  assert.equal(w.joints[0].invertDrive, true);
  assert.equal(w.joints[0].maxSteerAngle, 0.45);
});

test('Core Overhaul (Rapier3D): 4-wheel car (BF_DYNAMIC chassis + welded VehicleSeat + 4 motor wheels) accelerates and steers', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Flat road surface at y = -1 (top at y = 0)
  w.addBrick(0, -1, 0, 300, 2, 300, 0.3, 0.3, 0.3, MAT_STUDDED, BF_SOLID);

  // Dynamic chassis + welded VehicleSeat on top
  const chassis = w.addBrick(0, 2.2, 0, 4.0, 0.8, 6.4, 0.85, 0.15, 0.15, MAT_SMOOTH, BF_SOLID | BF_DYNAMIC);
  w.bDensity[chassis] = 1.0;
  const seat = w.addBrick(0, 2.9, 0.4, 1.8, 0.6, 1.8, 0.2, 0.2, 0.25, MAT_SMOOTH, BF_SOLID | BF_DYNAMIC | BF_SEAT);
  w.bDensity[seat] = 0.5;
  w.addJoint({ type: 'weld', brickA: chassis, brickB: seat });

  // 4 cylindrical wheels rotated 90 deg around Z so cylinder axis lies along X (rolling along Z)
  const wheelCoords: Array<[number, number, number]> = [
    [-2.5, 1.5, -2.0],
    [2.5, 1.5, -2.0],
    [-2.5, 1.5, 2.0],
    [2.5, 1.5, 2.0],
  ];
  const halfZ = Math.PI * 0.25; // 90 deg / 2
  for (const [wx, wy, wz] of wheelCoords) {
    const wheel = w.addBrick(wx, wy, wz, 2.0, 0.8, 2.0, 0.1, 0.1, 0.1, MAT_SMOOTH, BF_SOLID | BF_DYNAMIC);
    w.bShape[wheel] = SHAPE_CYLINDER;
    w.setBrickQuat(wheel, 0, 0, Math.sin(halfZ), Math.cos(halfZ));
    w.bFriction[wheel] = 1.1;
    w.bDensity[wheel] = 1.0;
    w.addJoint({
      type: 'motor',
      brickA: chassis,
      brickB: wheel,
      axis: [1, 0, 0],
      motorSpeed: 22,
      motorMaxTorque: 36,
      driveRole: 'drive',
      invertDrive: false,
    });
  }

  w.rebuildSpatialGrid();

  // Seat player 0 in the welded VehicleSeat
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pSeatedBrick[0] = seat;
  w.inButtons[0] = 0;
  w.inMoveX[0] = 0;
  w.inMoveZ[0] = 0;

  // Let car settle on road briefly
  for (let t = 0; t < 15; t++) stepWorld(w, 1 / 30);
  const startZ = w.bPosZ[chassis];

  // Accelerate forward (W => inMoveZ = -1 => throttle = +1)
  w.inMoveZ[0] = -1.0;
  w.inMoveX[0] = 0;
  for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30);

  const forwardDz = startZ - w.bPosZ[chassis];
  assert.equal(w.pSeatedBrick[0], seat, 'Player must stay seated while driving');
  assert.ok(forwardDz > 2.0, `4-wheel motor car must accelerate forward along -Z (moved ${forwardDz.toFixed(2)} studs)`);

  // Steer left while driving (A => inMoveX = -1 => steer = +1)
  const qo0 = chassis * 4;
  const yawBefore = Math.atan2(
    2 * (w.bQuat[qo0 + 3] * w.bQuat[qo0 + 1] + w.bQuat[qo0] * w.bQuat[qo0 + 2]),
    1 - 2 * (w.bQuat[qo0 + 1] * w.bQuat[qo0 + 1] + w.bQuat[qo0 + 2] * w.bQuat[qo0 + 2]),
  );
  w.inMoveX[0] = -1.0;
  w.inMoveZ[0] = -1.0;
  for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30);

  const yawAfter = Math.atan2(
    2 * (w.bQuat[qo0 + 3] * w.bQuat[qo0 + 1] + w.bQuat[qo0] * w.bQuat[qo0 + 2]),
    1 - 2 * (w.bQuat[qo0 + 1] * w.bQuat[qo0 + 1] + w.bQuat[qo0 + 2] * w.bQuat[qo0 + 2]),
  );
  const deltaYaw = Math.abs(yawAfter - yawBefore);
  assert.ok(deltaYaw > 0.12, `VehicleSeat steering must rotate welded 4-wheel car (deltaYaw=${deltaYaw.toFixed(3)} rad)`);

  backend.dispose();
});

test('Ragdoll replicates dead player avatar colors, MAT_HEAD faceId, MAT_TSHIRT tshirtId and yaw', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  const rb = new RapierPhysicsBackend();
  w.physicsBackend = rb;
  w.addBrick(0, -1, 0, 100, 2, 100, 0.3, 0.6, 0.3, MAT_STUDDED, BF_SOLID, 1, 0);
  w.rebuildSpatialGrid();
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pHp[0] = 100;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  w.pYaw[0] = Math.PI * 0.5;
  const av = defaultAvatar();
  av.head = 0;
  av.torso = 4;
  av.leftLeg = 8;
  av.face = 3;
  av.tshirt = 2;
  w.setPlayerAvatar(0, av);
  w.killPlayer(0, -1);

  const ragIndices: number[] = [];
  for (let i = 0; i < 512; i++) {
    if (w.dActive[i] && w.dRagdollMask[i]) ragIndices.push(i);
  }
  assert.equal(ragIndices.length, 6);
  const torsoRgb = getBrickRGB(av.torso);
  const headRgb = getBrickRGB(av.head);
  const tIdx = ragIndices[0];
  const hIdx = ragIndices[1];
  assert.ok(Math.hypot(w.dColR[tIdx] - torsoRgb[0], w.dColG[tIdx] - torsoRgb[1], w.dColB[tIdx] - torsoRgb[2]) < 0.05);
  assert.ok(Math.hypot(w.dColR[hIdx] - headRgb[0], w.dColG[hIdx] - headRgb[1], w.dColB[hIdx] - headRgb[2]) < 0.05);
  assert.equal(w.dMat[tIdx], MAT_TSHIRT);
  assert.equal(w.dParam[tIdx], av.tshirt);
  assert.equal(w.dMat[hIdx], MAT_HEAD);
  assert.equal(w.dParam[hIdx], av.face);
});

test('Studio makeCarDemoTemplate drives forward and turns via revoluteWithAxes & differential steering', async () => {
  await initRapierPhysics();
  const tpl = makeCarDemoTemplate();
  const w = new WorldState();
  const rb = new RapierPhysicsBackend();
  w.physicsBackend = rb;
  loadCustomPlace(w, tpl.bricks, undefined, -28, tpl.joints, undefined, undefined, tpl.skybox);
  stepWorld(w, 1 / 60);
  let seatIdx = -1;
  for (let i = 0; i < w.brickCount; i++) if (w.bFlags[i] & BF_SEAT) { seatIdx = i; break; }
  assert.ok(seatIdx >= 0);
  w.pConnected[0] = 1; w.pAlive[0] = 1;
  w.pPosX[0] = w.bPosX[seatIdx]; w.pPosY[0] = w.bPosY[seatIdx] + 1; w.pPosZ[0] = w.bPosZ[seatIdx];
  assert.ok(trySeatPlayerOnBrick(w, 0, seatIdx));
  const sx = w.bPosX[seatIdx], sz = w.bPosZ[seatIdx];
  w.inMoveZ[0] = -1; w.inMoveX[0] = 0;
  for (let f = 0; f < 90; f++) stepWorld(w, 1 / 60);
  assert.ok(Math.hypot(w.bPosX[seatIdx] - sx, w.bPosZ[seatIdx] - sz) > 3.0);
  const preX = w.bPosX[seatIdx];
  w.inMoveX[0] = -1;
  for (let f = 0; f < 60; f++) stepWorld(w, 1 / 60);
  assert.ok(Math.abs(w.bPosX[seatIdx] - preX) > 0.5);
});

test('Block 2 #16, #21, #24: BotController.reset(), onResetMap customGui sanitization, and zero-alloc equipToolSlot', async () => {
  // #16a: Direct BotController.reset() clears all internal per-bot state
  const bots = new BotController();
  const bState = bots as unknown as {
    goalX: Float32Array;
    goalZ: Float32Array;
    goalBrick: Int32Array;
    retargetTimer: Float32Array;
    chatCooldown: Float32Array;
    lastPosX: Float32Array;
    lastPosZ: Float32Array;
    hasLastPos: Uint8Array;
    stuckTimer: Float32Array;
    unstuckTimer: Float32Array;
    unstuckDirX: Float32Array;
    unstuckDirZ: Float32Array;
    steerCacheX: Float32Array;
    steerCacheZ: Float32Array;
    steerCacheBtns: Uint8Array;
    steerCacheInX: Float32Array;
    steerCacheInZ: Float32Array;
    steerCacheTick: Int32Array;
  };
  bState.goalX[1] = 42;
  bState.goalZ[1] = -18;
  bState.goalBrick[1] = 77;
  bState.retargetTimer[1] = 2.5;
  bState.chatCooldown[1] = 0.1;
  bState.lastPosX[1] = 9;
  bState.lastPosZ[1] = 11;
  bState.hasLastPos[1] = 1;
  bState.stuckTimer[1] = 3.0;
  bState.unstuckTimer[1] = 1.2;
  bState.unstuckDirX[1] = 0.8;
  bState.unstuckDirZ[1] = -0.6;
  bState.steerCacheX[1] = 0.5;
  bState.steerCacheZ[1] = 0.5;
  bState.steerCacheBtns[1] = 3;
  bState.steerCacheInX[1] = 1;
  bState.steerCacheInZ[1] = 1;
  bState.steerCacheTick[1] = 500;

  bots.reset();
  assert.equal(bState.goalX[1], 0);
  assert.equal(bState.goalZ[1], 0);
  assert.equal(bState.goalBrick[1], -1);
  assert.equal(bState.retargetTimer[1], 0);
  assert.equal(bState.chatCooldown[1], 6 + 1 * 3.5);
  assert.equal(bState.lastPosX[1], 0);
  assert.equal(bState.lastPosZ[1], 0);
  assert.equal(bState.hasLastPos[1], 0);
  assert.equal(bState.stuckTimer[1], 0);
  assert.equal(bState.unstuckTimer[1], 0);
  assert.equal(bState.unstuckDirX[1], 0);
  assert.equal(bState.unstuckDirZ[1], 0);
  assert.equal(bState.steerCacheX[1], 0);
  assert.equal(bState.steerCacheZ[1], 0);
  assert.equal(bState.steerCacheBtns[1], 0);
  assert.equal(bState.steerCacheInX[1], 0);
  assert.equal(bState.steerCacheInZ[1], 0);
  assert.equal(bState.steerCacheTick[1], -100);

  // #16b, #21, #24 via BloxGameEngine
  const { BloxGameEngine } = await import('./game');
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

  const dirtyGui = [
    { id: '', name: 'DropMeEmptyId', kind: 'text' },
    { id: 'bad-kind', name: 'DropMeKind', kind: 'not_a_kind' },
    { id: 'ok1', name: 'ScoreLbl', kind: 'text', x: 999, y: -50, bg: 'not-hex', text: 'Hi' },
  ] as unknown as GuiElement[];

  const engine = new BloxGameEngine(fakeCanvas, {
    onPhaseChange: () => {},
    onChat: () => {},
    onAnnouncement: () => {},
    onSyncHud: () => {},
    onProjectLabels: () => {},
  }, {
    customPlace: {
      title: 'Block 2 Reset Test',
      bricks: [{ x: 0, y: 0, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID }],
      tools: [TOOL_ROCKET, TOOL_SLINGSHOT],
      customGui: dirtyGui,
      scripts: [{
        id: 's-reset',
        name: 'Resetter',
        enabled: true,
        runContext: 'server',
        stacks: [[
          makeBlock('ev_player_chat', { text: 'do_reset' }),
          makeBlock('w_reset_map'),
        ]],
      }],
    },
  });

  try {
    const internal = engine as unknown as {
      bots: BotController;
      gui: { byName: Map<string, GuiElement>; snapshot: (slot: number) => Record<string, { visible: boolean; text?: string }> };
      world: WorldState;
      scriptRuntime: BlockScriptRuntime;
    };

    let botResetCalls = 0;
    const origReset = internal.bots.reset.bind(internal.bots);
    internal.bots.reset = () => {
      botResetCalls++;
      origReset();
    };

    // #16 + #21: Trigger onResetMap via w_reset_map
    internal.scriptRuntime.triggerChat(0, 'do_reset');
    internal.scriptRuntime.tick(internal.world, 1 / 30);
    assert.equal(botResetCalls, 1, 'onResetMap must invoke bots.reset()');

    const expectedGui = sanitizeGui(dirtyGui);
    const byName = internal.gui.byName;
    assert.equal(byName.size, expectedGui.length, 'onResetMap must drop invalid customGui elements via sanitizeGui');
    const cleanElem = byName.get('ScoreLbl');
    assert.ok(cleanElem, 'valid customGui element must survive sanitizeGui');
    assert.equal(cleanElem.id, 'ok1');
    assert.equal(cleanElem.x, 100, 'onResetMap must clamp customGui coordinates via sanitizeGui');
    assert.equal(cleanElem.y, 0);
    assert.equal(cleanElem.bg, undefined, 'onResetMap must strip invalid bg hex via sanitizeGui');

    // #16: selectMinigame must also invoke bots.reset()
    engine.selectMinigame(1);
    assert.equal(botResetCalls, 2, 'selectMinigame must invoke bots.reset()');

    // #24: equipToolSlot must use world.customTools.length without calling .map(...)
    const guardedTools = [TOOL_ROCKET, TOOL_SLINGSHOT];
    let mapCalled = false;
    Object.defineProperty(guardedTools, 'map', {
      value: () => {
        mapCalled = true;
        throw new Error('equipToolSlot must not call customTools.map');
      },
    });
    internal.world.customTools = guardedTools;
    internal.world.pToolSlot[0] = 0;

    engine.equipToolSlot(1);
    assert.equal(mapCalled, false, 'equipToolSlot must not allocate via customTools.map');
    assert.equal(internal.world.pToolSlot[0], 1);
    engine.equipToolSlot(2);
    assert.equal(internal.world.pToolSlot[0], 2);
    engine.equipToolSlot(2); // toggle off
    assert.equal(internal.world.pToolSlot[0], 0);
    engine.equipToolSlot(5); // out of range
    assert.equal(internal.world.pToolSlot[0], 0);
  } finally {
    engine.dispose();
    (globalThis as unknown as { window?: unknown }).window = origWin;
    (globalThis as unknown as { document?: unknown }).document = origDoc;
    (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
    (globalThis as unknown as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = origCancelRaf;
  }
});
