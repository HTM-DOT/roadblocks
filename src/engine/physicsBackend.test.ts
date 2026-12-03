import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  stepWorld,
  BF_SOLID,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  BTN_JUMP,
  MAT_STUDDED,
  MAT_TRUSS,
} from './physics';
import { initRapierPhysics, RapierPhysicsBackend } from './physicsBackend';

test('Phase 2 & 3 (Rapier3D WASM): stacking 10 dynamic blocks settles stably without jitter or collapse', async () => {
  const ready = await initRapierPhysics();
  assert.equal(ready, true, 'Rapier3D WASM must initialize cleanly');

  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Solid anchored floor at y = -1 (top at y = 0)
  w.addBrick(0, -1, 0, 80, 2, 80, 0.4, 0.7, 0.4, MAT_STUDDED, BF_SOLID);

  // Stack 10 dynamic 2x2x2 blocks vertically on top of floor
  const stackIds: number[] = [];
  for (let i = 0; i < 10; i++) {
    const id = w.addBrick(0, 1.0 + i * 2.01, 0, 2, 2, 2, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    stackIds.push(id);
  }
  w.rebuildSpatialGrid();

  // Simulate 90 ticks (3 seconds)
  for (let t = 0; t < 90; t++) {
    stepWorld(w, 1 / 30);
  }

  // Top block should remain centered near x=0, z=0 and near y=19 (10 blocks * 2 studs - 1)
  const top = stackIds[9];
  assert.ok(Math.abs(w.bPosX[top]) < 0.25, `top block drifted in X: ${w.bPosX[top]}`);
  assert.ok(Math.abs(w.bPosZ[top]) < 0.25, `top block drifted in Z: ${w.bPosZ[top]}`);
  assert.ok(Math.abs(w.bPosY[top] - 19.0) < 0.5, `top block settled at unexpected Y: ${w.bPosY[top]}`);
  // Velocity should be near zero (no jitter)
  assert.ok(Math.abs(w.bVelY[top]) < 0.3, `top block still jittering: velY=${w.bVelY[top]}`);

  backend.dispose();
});

test('Phase 3 (Rapier3D WASM): WeldConstraint holds under normal gravity and snaps on explosion exceeding breakForce', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Anchored wall base + two welded dynamic blocks protruding horizontally
  const base = w.addBrick(0, 5, 0, 4, 4, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const blockA = w.addBrick(4, 5, 0, 4, 2, 4, 0.9, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  const blockB = w.addBrick(8, 5, 0, 4, 2, 4, 0.2, 0.5, 0.9, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.addJoint({ type: 'weld', brickA: base, brickB: blockA, breakForce: 150 });
  w.addJoint({ type: 'weld', brickA: blockA, brickB: blockB, breakForce: 150 });
  w.rebuildSpatialGrid();

  // Step 30 ticks: welded cantilever stays suspended near y=5
  for (let t = 0; t < 30; t++) stepWorld(w, 1 / 30);
  assert.ok(w.bPosY[blockB] > 4.2, `welded cantilever dropped prematurely: y=${w.bPosY[blockB]}`);

  // Trigger explosion right at the weld with force > 150 -> welds break and blocks separate/fall!
  const broken = backend.applyExplosion(w, 6, 5, 0, 12, 600);
  assert.ok(broken >= 1, 'explosion must break at least one weld');
  for (let t = 0; t < 30; t++) stepWorld(w, 1 / 30);
  const movedDist = Math.hypot(w.bPosX[blockB] - 8, w.bPosY[blockB] - 5, w.bPosZ[blockB]);
  assert.ok(movedDist > 2.0, `detached block should fly/fall after weld snaps, moved=${movedDist}`);

  backend.dispose();
});

test('Phase 3 (Rapier3D WASM): HingeConstraint motor rotates dynamic blade and BF_WATER floats buoyant block', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Hinge motor test: fixed hub + dynamic arm rotating around Y
  const hub = w.addBrick(0, 10, 0, 2, 2, 2, 0.5, 0.5, 0.5, MAT_TRUSS, BF_SOLID);
  const blade = w.addBrick(4, 10, 0, 6, 1, 1, 0.9, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.addJoint({
    type: 'hinge',
    brickA: hub,
    brickB: blade,
    anchorA: [0, 0, 0],
    anchorB: [-4, 0, 0],
    axis: [0, 1, 0],
    motorSpeed: 4.0,
  });

  // Water buoyancy test: floor at y=-12, water volume y=-6..0 (top at y=0), dynamic plastic block dropped at y=2
  w.addBrick(30, -13, 0, 30, 2, 30, 0.3, 0.3, 0.3, MAT_STUDDED, BF_SOLID);
  w.addBrick(30, -6, 0, 30, 12, 30, 0.1, 0.5, 0.9, MAT_STUDDED, BF_WATER, 0.5);
  const boat = w.addBrick(30, 2, 0, 4, 2, 4, 0.8, 0.5, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.bDensity[boat] = 0.7; // buoyant wood/plastic
  w.rebuildSpatialGrid();

  for (let t = 0; t < 60; t++) stepWorld(w, 1 / 30);

  // Blade should have rotated around hub (no longer at z=0)
  assert.ok(Math.abs(w.bPosZ[blade]) > 0.5 || w.bPosX[blade] < 3.0, 'hinge motor must rotate dynamic blade');

  // Boat should be floating near water surface (y > -3), NOT sunk to the floor (y = -11)
  assert.ok(w.bPosY[boat] > -3.0, `buoyant block sank instead of floating: y=${w.bPosY[boat]}`);

  backend.dispose();
});


import { encodeSnapshotPacket, applySnapshotPacket } from './netcode';
import { packBricks, unpackBricks } from '../../server/types';

test('Critic Regressions: runtime setBrickAnchored(false) enableCcd, uint32 BF_WATER/BF_SEAT netcode, and v2 packBricks roundtrip', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // 1. Runtime unanchor must NOT crash (was rb.setCcdEnabled TypeError!) and must fall under gravity
  w.addBrick(0, -20, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const b = w.addBrick(0, 10, 0, 2, 2, 2, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID);
  w.setBrickRotation(b, 2); // 180 deg rotation -> qw === 0!
  // Force Rapier world creation with a dummy dynamic brick so setBrickAnchored hits live rb path
  w.addBrick(20, 5, 0, 2, 2, 2, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.rebuildSpatialGrid();
  stepWorld(w, 1 / 30);

  w.setBrickAnchored(b, false);
  for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
  assert.ok(w.bPosY[b] < 8.5, `unanchored brick should fall under gravity, y=${w.bPosY[b]}`);

  // 2. uint32 bFlags (BF_WATER | BF_SEAT) must survive binary snapshot replication without uint16 truncation
  const waterIdx = w.addBrick(0, 0, 0, 10, 4, 10, 0.1, 0.5, 0.9, MAT_STUDDED, BF_WATER | BF_SEAT, 0.5);
  w.markBrickChanged(waterIdx);
  const client = new WorldState();
  client.resetPools();
  for (let i = 0; i < w.brickCount; i++) {
    client.addBrick(0, 0, 0, 2, 2, 2, 1, 1, 1, 0, BF_SOLID);
  }
  const snap = encodeSnapshotPacket(w, 1);
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);
  assert.ok((client.bFlags[waterIdx] & BF_WATER) !== 0, 'BF_WATER (bit 16) must survive netcode delta');
  assert.ok((client.bFlags[waterIdx] & BF_SEAT) !== 0, 'BF_SEAT (bit 17) must survive netcode delta');

  // 3. packBricks / unpackBricks preserves v2 fields (anchored, quat, density, friction, restitution, shape=2..4)
  const packed = packBricks([
    {
      x: 1, y: 2, z: 3, sx: 4, sy: 2, sz: 4, colorIdx: 1, mat: 0, flags: BF_SOLID,
      shape: 2, anchored: false, quat: [0, 1, 0, 0], density: 2.5, friction: 0.8, restitution: 0.4,
    },
  ]);
  const unpacked = unpackBricks(packed);
  assert.equal(unpacked[0].shape, 2);
  assert.equal(unpacked[0].anchored, false);
  assert.deepEqual(unpacked[0].quat, [0, 1, 0, 0]);
  assert.equal(unpacked[0].density, 2.5);
  assert.equal(unpacked[0].friction, 0.8);
  assert.equal(unpacked[0].restitution, 0.4);

  backend.dispose();
});

test('OBB collision on rotated dynamic brick, VehicleSeat driving/exit, and 6-limb R6 Ragdoll on killPlayer', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Floor at y = -1 (top at y = 0)
  w.addBrick(0, -1, 0, 120, 2, 120, 0.4, 0.7, 0.4, MAT_STUDDED, BF_SOLID);

  // 1. OBB collision against a 35-degree tilted dynamic plank
  const plank = w.addBrick(0, 2.5, 0, 10, 1, 6, 0.8, 0.4, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  const halfAng = (35 * Math.PI) / 360;
  w.setBrickQuat(plank, 0, 0, Math.sin(halfAng), Math.cos(halfAng));
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 5.0;
  w.pPosZ[0] = 0;
  w.rebuildSpatialGrid();
  for (let t = 0; t < 15; t++) stepWorld(w, 1 / 30);
  assert.ok(w.pPosY[0] > 0.5, `OBB collision should support/deflect player on tilted brick, y=${w.pPosY[0]}`);

  // 2. VehicleSeat: dynamic chassis with BF_SEAT + player sits, accelerates with WASD, and exits on Jump
  const chassis = w.addBrick(30, 1.5, 0, 4, 1.2, 6, 0.9, 0.1, 0.1, MAT_STUDDED, BF_SOLID | BF_DYNAMIC | BF_SEAT);
  w.bFriction[chassis] = 0.05;
  w.rebuildSpatialGrid();
  w.pPosX[0] = 30;
  w.pPosY[0] = 2.6;
  w.pPosZ[0] = 0;
  w.pVelX[0] = 0;
  w.pVelY[0] = -1;
  w.pVelZ[0] = 0;
  w.pSeatedBrick[0] = chassis;
  w.inMoveZ[0] = 1.0;
  w.inMoveX[0] = 0;
  w.inButtons[0] = 0;
  const startZ = w.bPosZ[chassis];
  for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
  assert.equal(w.pSeatedBrick[0], chassis, 'Player should remain seated while driving');
  assert.ok(Math.abs(w.bPosZ[chassis] - startZ) > 0.5, `Vehicle chassis should move under WASD throttle (dz=${w.bPosZ[chassis] - startZ})`);

  // Jump exits seat
  w.inButtons[0] = BTN_JUMP;
  stepWorld(w, 1 / 30);
  assert.equal(w.pSeatedBrick[0], -1, 'Pressing Jump must exit VehicleSeat');

  // 3. 6-limb R6 Ragdoll on killPlayer
  w.inButtons[0] = 0;
  w.pPosX[0] = -20;
  w.pPosY[0] = 4.0;
  w.pPosZ[0] = 0;
  w.killPlayer(0, -1);
  let activeDebris = 0;
  for (let i = 0; i < w.dActive.length; i++) {
    if (w.dActive[i]) activeDebris++;
  }
  assert.ok(activeDebris >= 6, `killPlayer with Rapier backend should spawn 6-limb R6 ragdoll synced to debris pool (got ${activeDebris})`);
  for (let t = 0; t < 15; t++) stepWorld(w, 1 / 30);

  backend.dispose();
});

test('RapierPhysicsBackend prevSpeedByBrick scales to MAX_BRICKS (65,535)', async () => {
  await initRapierPhysics();
  const { MAX_BRICKS } = await import('./physics');
  const backend = new RapierPhysicsBackend();
  const arr = (backend as unknown as { prevSpeedByBrick: Float32Array }).prevSpeedByBrick;
  assert.equal(arr.length, MAX_BRICKS, 'prevSpeedByBrick must match MAX_BRICKS so bricks >= 12288 do not compute NaN deltaV');
  backend.dispose();
});
