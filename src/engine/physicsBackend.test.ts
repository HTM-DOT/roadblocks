import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  stepWorld,
  BF_SOLID,
  BF_MOVING,
  MAX_DEBRIS,
  BF_DYNAMIC,
  BF_DESTRUCTIBLE,
  BF_TEAM_SPAWN,
  MODE_DOOMSPIRE,
  BF_WATER,
  BF_SEAT,
  BTN_JUMP,
  MAT_STUDDED,
  MAT_TRUSS,
} from './physics';
import { initRapierPhysics, RapierPhysicsBackend } from './physicsBackend';
import { loadMap } from './maps';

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

test('Track B (#2): incremental setBrickRotation, setBrickQuat, and addJoint preserve WASM world and active ragdolls', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Floor + static brick + dynamic brick + kinematic moving brick
  w.addBrick(0, -1, 0, 80, 2, 80, 0.4, 0.7, 0.4, MAT_STUDDED, BF_SOLID);
  const staticBrick = w.addBrick(0, 6, 0, 4, 2, 2, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID);
  const dynBrick = w.addBrick(4, 6, 0, 2, 2, 2, 0.9, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  const mover = w.addBrick(10, 4, 0, 4, 1, 4, 0.2, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_MOVING);
  w.setBrickMotion(mover, 1, 4, 2, 0);
  w.rebuildSpatialGrid();

  // Initial step builds the WASM world
  stepWorld(w, 1 / 30);

  const bInternal = backend as unknown as {
    rWorld: unknown;
    ragdolls: Array<{ bodies: Array<{ translation(): { x: number; y: number; z: number } }>; debrisSlots: number[]; life: number }>;
    bodyByBrick: Map<number, { rotation(): { x: number; y: number; z: number; w: number } }>;
    jointEntries: unknown[];
    kinematicBrickList?: number[];
  };
  const initialRWorld = bInternal.rWorld;
  assert.ok(initialRWorld !== null, 'Initial Rapier world must exist');
  assert.ok(Array.isArray(bInternal.kinematicBrickList) && bInternal.kinematicBrickList.includes(mover), 'Kinematic moving brick must be tracked in kinematicBrickList');

  // Spawn an active player ragdoll
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = -10;
  w.pPosY[0] = 5;
  w.pPosZ[0] = 0;
  w.killPlayer(0, -1);
  assert.equal(bInternal.ragdolls.length, 1, 'Ragdoll must be active before incremental updates');

  // 1. Incremental setBrickRotation must NOT recreate WASM world or destroy ragdoll
  w.setBrickRotation(staticBrick, 1);
  stepWorld(w, 1 / 30);
  assert.strictEqual(bInternal.rWorld, initialRWorld, 'setBrickRotation must not tear down WASM rWorld');
  assert.equal(bInternal.ragdolls.length, 1, 'setBrickRotation must preserve active ragdolls');
  const rbStatic = bInternal.bodyByBrick.get(staticBrick);
  assert.ok(rbStatic, 'Static brick rigid body must exist');
  const rot1 = rbStatic.rotation();
  assert.ok(Math.abs(Math.abs(rot1.y) - Math.SQRT1_2) < 1e-3, `Static brick rotation should be 90 deg in Rapier (qy=${rot1.y})`);

  // 2. Incremental setBrickQuat must NOT recreate WASM world or destroy ragdoll
  const halfAngle = 0.35;
  w.setBrickQuat(staticBrick, 0, 0, Math.sin(halfAngle), Math.cos(halfAngle));
  stepWorld(w, 1 / 30);
  assert.strictEqual(bInternal.rWorld, initialRWorld, 'setBrickQuat must not tear down WASM rWorld');
  assert.equal(bInternal.ragdolls.length, 1, 'setBrickQuat must preserve active ragdolls');
  const rot2 = rbStatic.rotation();
  assert.ok(Math.abs(rot2.z - Math.sin(halfAngle)) < 1e-3, `Static brick quaternion should update in Rapier (qz=${rot2.z})`);

  // 3. Incremental addJoint must NOT recreate WASM world or destroy ragdoll
  w.addJoint({ type: 'weld', brickA: staticBrick, brickB: dynBrick, breakForce: 200 });
  stepWorld(w, 1 / 30);
  assert.strictEqual(bInternal.rWorld, initialRWorld, 'addJoint must not tear down WASM rWorld');
  assert.equal(bInternal.ragdolls.length, 1, 'addJoint must preserve active ragdolls');
  assert.equal(bInternal.jointEntries.length, 1, 'New joint must be incrementally created in Rapier');

  backend.dispose();
});

test('Track B (#18): ragdoll-owned debris slots are never overwritten on debrisCursor wrap and are not double-integrated by stepDebris', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Floor + dummy dynamic brick to ensure Rapier world is active
  w.addBrick(0, -1, 0, 80, 2, 80, 0.4, 0.7, 0.4, MAT_STUDDED, BF_SOLID);
  w.addBrick(20, 2, 0, 2, 2, 2, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.rebuildSpatialGrid();
  stepWorld(w, 1 / 30);

  // Spawn 6-limb R6 ragdoll
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 8;
  w.pPosZ[0] = 0;
  w.killPlayer(0, -1);

  const bInternal = backend as unknown as {
    ragdolls: Array<{ bodies: Array<{ translation(): { x: number; y: number; z: number } }>; debrisSlots: number[]; life: number }>;
  };
  assert.equal(bInternal.ragdolls.length, 1, 'Ragdoll must be spawned');
  const ragdollSlots = new Set(bInternal.ragdolls[0].debrisSlots);
  assert.equal(ragdollSlots.size, 6, 'Ragdoll must own 6 distinct debris slots');

  // Verify dRagdollMask marks all 6 slots
  const mask = (w as unknown as { dRagdollMask?: Uint8Array }).dRagdollMask;
  assert.ok(mask instanceof Uint8Array, 'WorldState must expose dRagdollMask');
  for (const s of ragdollSlots) {
    assert.equal(mask[s], 1, `Ragdoll slot ${s} must be marked in dRagdollMask`);
  }

  // Wrap debrisCursor completely around MAX_DEBRIS -> must NEVER overwrite ragdoll slots
  for (let k = 0; k < MAX_DEBRIS; k++) {
    const idx = w.spawnDebris(50, 10, 50, 0, 0, 0, 0.2, 0.2, 0.2, 0.1, 0.1, 0.9, MAT_STUDDED, 5.0);
    assert.equal(ragdollSlots.has(idx), false, `spawnDebris must skip ragdoll-owned slot ${idx}`);
  }
  for (const s of ragdollSlots) {
    assert.equal(mask[s], 1, `Ragdoll slot ${s} must remain ragdoll-owned after wrap`);
    assert.ok(w.dHalfX[s] >= 0.45, `Ragdoll slot ${s} geometry must not be overwritten by debris`);
  }

  // Step 1 tick: ragdoll debris positions must match Rapier rigid bodies (NOT double-integrated by stepDebris)
  stepWorld(w, 1 / 30);
  const rd = bInternal.ragdolls[0];
  for (let k = 0; k < rd.bodies.length; k++) {
    const s = rd.debrisSlots[k];
    const t = rd.bodies[k].translation();
    assert.ok(Math.abs(w.dPosX[s] - t.x) < 1e-4, `Ragdoll limb ${k} X diverged from Rapier: ${w.dPosX[s]} vs ${t.x}`);
    assert.ok(Math.abs(w.dPosY[s] - t.y) < 1e-4, `Ragdoll limb ${k} Y diverged from Rapier (double-integrated!): ${w.dPosY[s]} vs ${t.y}`);
    assert.ok(Math.abs(w.dPosZ[s] - t.z) < 1e-4, `Ragdoll limb ${k} Z diverged from Rapier: ${w.dPosZ[s]} vs ${t.z}`);
  }

  backend.dispose();
});

test('Real-Physics Explosions (Doomspire): blasted tower bricks unanchor into Rapier BF_DYNAMIC with impulse/rotation and do not vanish', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;
  loadMap(w, MODE_DOOMSPIRE);

  // Locate a Red tower wall brick on floor 0 (z ~ -28)
  let wallIdx = -1;
  for (let i = 0; i < w.brickCount; i++) {
    if (w.bActive[i] && (w.bFlags[i] & BF_DESTRUCTIBLE) && w.bPosZ[i] < -20 && w.bPosY[i] > 1 && w.bPosY[i] < 6) {
      wallIdx = i;
      break;
    }
  }
  assert.ok(wallIdx >= 0, 'Expected destructible wall brick on Red tower floor 0');
  const origX = w.bPosX[wallIdx];
  const origY = w.bPosY[wallIdx];
  const origZ = w.bPosZ[wallIdx];

  const detached = w.triggerExplosion(origX, origY, origZ, 8, 1);
  assert.ok(detached > 0, 'Explosion must unanchor destructible tower bricks');
  assert.equal(w.bActive[wallIdx], 1, 'Blasted brick must stay active (not deleted into fake debris)');
  assert.ok((w.bFlags[wallIdx] & BF_DYNAMIC) !== 0, 'Blasted brick must become BF_DYNAMIC');
  assert.equal(w.debrisActiveCount, 0, 'BF_DESTRUCTIBLE explosion must not spawn fake 8s debris particles');

  // Step 30 ticks (1s) and verify Rapier moved and rotated the blasted brick physically
  for (let t = 0; t < 30; t++) stepWorld(w, 1 / 30);
  const moved = Math.hypot(w.bPosX[wallIdx] - origX, w.bPosY[wallIdx] - origY, w.bPosZ[wallIdx] - origZ);
  assert.ok(moved > 1.0, `Blasted brick must move under real Rapier impulse/gravity (moved=${moved.toFixed(2)})`);
  const qo = wallIdx * 4;
  const rotMag = Math.hypot(w.bQuat[qo], w.bQuat[qo + 1], w.bQuat[qo + 2]);
  assert.ok(rotMag > 0.01, `Blasted brick must tumble/rotate under torque impulse (rotMag=${rotMag.toFixed(4)})`);

  backend.dispose();
});

test('Real-Physics Explosions (Structural Collapse): blasting floor-0 supports collapses unsupported upper tower and void eliminates team spawn', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;
  loadMap(w, MODE_DOOMSPIRE);

  // Locate Red tower roof (y ~ 21) and Red team spawn (y ~ 21.9)
  let roofIdx = -1;
  let spawnIdx = -1;
  for (let i = 0; i < w.brickCount; i++) {
    if (!w.bActive[i]) continue;
    if ((w.bFlags[i] & BF_TEAM_SPAWN) && w.bParam[i] === 0) spawnIdx = i;
    if ((w.bFlags[i] & BF_DESTRUCTIBLE) && Math.abs(w.bPosX[i]) < 1 && Math.abs(w.bPosZ[i] + 28) < 1 && Math.abs(w.bPosY[i] - 21) < 0.5) {
      roofIdx = i;
    }
  }
  assert.ok(roofIdx >= 0 && spawnIdx >= 0, 'Expected Red tower roof and spawn pad');
  assert.equal(w.teamSpawnAlive[0], 1);

  // Blast out all 4 corners/walls on floor 0 (far below roof at y=21!)
  w.triggerExplosion(0, 3.5, -28, 12, 1);

  // Structural BFS must detect upper floors + roof + spawn are disconnected from tower foundation
  assert.ok((w.bFlags[roofIdx] & BF_DYNAMIC) !== 0, 'Unsupported upper roof must unanchor via structural collapse');
  assert.ok((w.bFlags[spawnIdx] & BF_DYNAMIC) !== 0, 'Unsupported spawn pad on roof must unanchor via structural collapse');

  // Bridge explosion alone must NOT collapse Blue tower (z = +28) because each tower has its own foundation
  let blueRoofIdx = -1;
  for (let i = 0; i < w.brickCount; i++) {
    if (w.bActive[i] && (w.bFlags[i] & BF_DESTRUCTIBLE) && Math.abs(w.bPosX[i]) < 1 && Math.abs(w.bPosZ[i] - 28) < 1 && Math.abs(w.bPosY[i] - 21) < 0.5) {
      blueRoofIdx = i;
      break;
    }
  }
  assert.ok(blueRoofIdx >= 0);
  w.triggerExplosion(0, 0.5, 14.9, 6, 1); // middle of Blue bridge
  assert.equal((w.bFlags[blueRoofIdx] & BF_DYNAMIC), 0, 'Blasting bridge must NOT collapse Blue tower on its own foundation');

  // Step simulation: collapsed upper roof & spawn must fall under gravity; pushing spawn off into void eliminates team respawn
  const startRoofY = w.bPosY[roofIdx];
  for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30);
  assert.ok(w.bPosY[roofIdx] < startRoofY - 4.0, `Collapsed upper roof must fall under gravity (start=${startRoofY}, now=${w.bPosY[roofIdx].toFixed(2)})`);

  // Knock the loose spawn pad off the foundation into the void
  backend.applyImpulse(spawnIdx, 0, 80, -320);
  let announced = '';
  for (let t = 0; t < 180 && w.teamSpawnAlive[0] === 1; t++) {
    stepWorld(w, 1 / 30, { onAnnouncement: (msg) => { announced = msg; } });
  }
  assert.equal(w.teamSpawnAlive[0], 0, 'Collapsed team spawn falling into void must eliminate team respawn');
  assert.ok(announced.includes('Red'), `Expected Red spawn destruction announcement, got "${announced}"`);

  backend.dispose();
});

test('Real-Physics Explosions (Scalability): generic Studio structure collapses when base is blown out and dynamic cap recycles sleeping rubble', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Indestructible Studio baseplate
  w.addBrick(0, -1, 0, 120, 2, 120, 0.4, 0.7, 0.4, MAT_STUDDED, BF_SOLID);
  // Generic destructible 2-story arch: 2 tall pillars + lintel + top block
  const p1 = w.addBrick(-4, 3, 0, 2, 6, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  const p2 = w.addBrick(4, 3, 0, 2, 6, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  const lintel = w.addBrick(0, 6.5, 0, 10, 1, 2, 0.8, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  const topBlock = w.addBrick(0, 8.5, 0, 3, 3, 2, 0.2, 0.6, 0.9, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  w.rebuildSpatialGrid();

  // Blast only base of pillar 1 -> lintel & topBlock still supported by pillar 2!
  w.triggerExplosion(-4, 1.5, 0, 2.5, 0);
  assert.ok((w.bFlags[p1] & BF_DYNAMIC) !== 0, 'Blasted pillar 1 must unanchor');
  assert.equal((w.bFlags[p2] & BF_DYNAMIC), 0, 'Pillar 2 must remain anchored');
  assert.equal((w.bFlags[lintel] & BF_DYNAMIC), 0, 'Lintel supported by pillar 2 must remain anchored');
  assert.equal((w.bFlags[topBlock] & BF_DYNAMIC), 0, 'Top block supported via pillar 2 must remain anchored');

  // Blast base of pillar 2 -> now lintel & topBlock have zero path to baseplate -> both collapse!
  w.triggerExplosion(4, 1.5, 0, 2.5, 0);
  assert.ok((w.bFlags[p2] & BF_DYNAMIC) !== 0, 'Blasted pillar 2 must unanchor');
  assert.ok((w.bFlags[lintel] & BF_DYNAMIC) !== 0, 'Unsupported lintel must collapse');
  assert.ok((w.bFlags[topBlock] & BF_DYNAMIC) !== 0, 'Unsupported top block must collapse');

  // Direct blast on an already-unanchored BF_TEAM_SPAWN must still eliminate teamSpawnAlive
  const looseSpawn = w.addBrick(20, 2, 0, 4, 1, 4, 1, 0, 0, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_DYNAMIC | BF_TEAM_SPAWN, 1.0, 2);
  w.teamSpawnAlive[2] = 1;
  w.triggerExplosion(20, 2, 0, 6, 0);
  assert.equal(w.teamSpawnAlive[2], 0, 'Direct blast on already-unanchored BF_TEAM_SPAWN must eliminate team spawn');
  assert.equal(w.bActive[looseSpawn], 1);

  // Soft cap (220): spawn 232 sleeping BF_DESTRUCTIBLE|BF_DYNAMIC bricks + 1 protected BF_SEAT + 1 protected BF_TEAM_SPAWN
  const seatIdx = w.addBrick(-30, 1, 20, 2, 1, 2, 0.2, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_DYNAMIC | BF_SEAT);
  const rubbleIds: number[] = [];
  for (let k = 0; k < 232; k++) {
    const gx = -50 + (k % 20) * 5;
    const gz = -50 + Math.floor(k / 20) * 5;
    const id = w.addBrick(gx, 0.5, gz, 1, 1, 1, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_DYNAMIC);
    rubbleIds.push(id);
  }
  w.rebuildSpatialGrid();
  // Step until resting blocks sleep and soft-cap recycler compacts excess sleeping rubble
  for (let t = 0; t < 90; t++) stepWorld(w, 1 / 30);

  let activeRubble = 0;
  for (const id of rubbleIds) if (w.bActive[id]) activeRubble++;
  assert.ok(activeRubble <= 220, `Soft cap must recycle excess sleeping destructible rubble (activeRubble=${activeRubble})`);
  assert.equal(w.bActive[seatIdx], 1, 'Protected BF_SEAT dynamic brick must never be recycled by rubble cap');
  assert.equal(w.bActive[looseSpawn], 1, 'Protected BF_TEAM_SPAWN dynamic brick must never be recycled by rubble cap');

  backend.dispose();
});

test('Workstream A (P0 #3): RapierPhysicsBackend lazy static collider streaming and sleeping fast-path on large world', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Build 10,000 static floor tiles spread across 1000x1000 studs + 1 dynamic block at origin
  for (let i = 0; i < 10000; i++) {
    const gx = (i % 100) * 10 - 500;
    const gz = Math.floor(i / 100) * 10 - 500;
    w.addBrick(gx, -1, gz, 10, 2, 10, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  }
  const dyn = w.addBrick(0, 3, 0, 2, 2, 2, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.rebuildSpatialGrid();

  backend.syncWorld(w);
  // Only dynamic body + local spatial neighborhood static colliders should be inserted (far fewer than 10,000)
  const initialBodies = backend.getBodyCount();
  assert.ok(initialBodies > 1 && initialBodies < 200, `Expected lazy local static colliders (<200), got ${initialBodies}`);

  // Step until the dynamic block lands on the streamed static floor and goes to sleep
  for (let t = 0; t < 90; t++) backend.step(w, 1 / 30);
  assert.ok(w.bPosY[dyn] >= 0.8 && w.bPosY[dyn] <= 1.25, `Dynamic block must land accurately on streamed floor (y=${w.bPosY[dyn].toFixed(3)})`);
  assert.equal(w.bAwake[dyn], 0, 'Settled dynamic block must enter sleep state');

  // Verify sleeping fast-path completes 60 idle ticks well under 5ms total
  const t0 = performance.now();
  for (let t = 0; t < 60; t++) backend.step(w, 1 / 30);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 15, `Sleeping fast-path 60 ticks should be near-instant (got ${elapsedMs.toFixed(2)} ms)`);

  backend.dispose();
});

test('P2 regression: updateBrickSize rebuilds Rapier collider so scaled bricks collide at new extents', async () => {
  await initRapierPhysics();
  const world = new WorldState();
  // Floor centered at Y=0 with initial size 20x2x20 (top at Y=1)
  const floor = world.addBrick(0, 0, 0, 20, 2, 20, 0.5, 0.5, 0.5, 0, BF_SOLID);
  // Dynamic cube centered at Y=12 with size 2x2x2 (halfY=1)
  const box = world.addBrick(0, 12, 0, 2, 2, 2, 0.9, 0.2, 0.2, 0, BF_SOLID | BF_DYNAMIC);
  world.rebuildSpatialGrid();
  const backend = new RapierPhysicsBackend();
  world.physicsBackend = backend;
  backend.syncWorld(world);
  // Step once to ensure floor static collider is streamed around box
  backend.step(world, 1 / 30);

  // Now scale floor height from 2 -> 10 (halfY = 5, new top at Y = 5)
  world.bHalfY[floor] = 5;
  world.updateBrickInGrid(floor);
  backend.updateBrickSize(world, floor);

  // Drop box for 90 ticks (3 seconds) — should settle on Y = 5 + 1 = 6.0 (not Y = 2.0!)
  for (let t = 0; t < 90; t++) backend.step(world, 1 / 30);
  assert.ok(world.bPosY[box] > 5.5 && world.bPosY[box] < 6.5, `Dynamic box must rest on resized floor top (~6.0), got Y=${world.bPosY[box]}`);
  backend.dispose();
});

test('Playtest Audit #3/#9/#10/#18: ragdoll respects charLook, syncWorld cleans ragdoll slots, client killPlayer skips WASM/debris, fallback preserves yaw', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.addBrick(0, 0, 0, 40, 2, 40, 0.5, 0.5, 0.5, 1, 1, 1, 0);
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;
  w.pConnected[0] = 1; w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  w.pLook[0] = { colors: [21, 23, -1, -1, -1, -1], w: 1.5, h: 1.25, hideHat: false, hideShirt: true, anim: '', animSeq: 0, acc: [] };
  w.pAvatar[8] = 3; // catalog tshirt should be hidden by hideShirt

  // #10: client-predicted killPlayer must NOT spawn ragdoll or mutate debris
  w.killPlayer(0, -1, undefined, true);
  assert.equal(w.debrisActiveCount, 0, 'client-predicted killPlayer must not spawn debris/ragdoll');

  // Authoritative killPlayer spawns ragdoll with charLook scale & hideShirt respected
  w.pAlive[0] = 1; w.pHp[0] = 100;
  w.killPlayer(0, -1, undefined, false);
  assert.equal(w.debrisActiveCount, 6, 'authoritative killPlayer must spawn 6 ragdoll limbs');
  let foundScaledTorso = false;
  for (let i = 0; i < 6; i++) {
    if (w.dActive[i] && w.dRagdollMask[i] && Math.abs(w.dHalfX[i] - 1.5) < 0.05) {
      foundScaledTorso = true;
      assert.equal(w.dMat[i], 1 /* MAT_SMOOTH */, 'hideShirt must hide catalog tshirt on ragdoll');
      assert.equal(w.dOwnerSlot[i], 0);
    }
  }
  assert.ok(foundScaledTorso, 'ragdoll torso must respect charLook w scale');

  // #9: syncWorld() during active ragdoll must clean dRagdollMask & dActive
  backend.syncWorld(w);
  for (let i = 0; i < 6; i++) {
    assert.equal(w.dRagdollMask[i], 0, 'syncWorld must clear dRagdollMask');
    assert.equal(w.dActive[i], 0, 'syncWorld must deactivate abandoned ragdoll debris');
  }
  backend.dispose();

  // #18: fallback ragdoll without Rapier initializes dQuat from player yaw (not identity)
  w.physicsBackend = null;
  w.pAlive[0] = 1; w.pHp[0] = 100;
  w.pYaw[0] = Math.PI * 0.5;
  w.killPlayer(0, -1, undefined, false);
  let checkedYaw = false;
  for (let i = 0; i < 32; i++) {
    if (w.dActive[i] && w.dMat[i] === 3 /* MAT_HEAD */) {
      assert.ok(Math.abs(w.dQuat[i * 4 + 1] - Math.sin(Math.PI * 0.25)) < 0.02, 'fallback head must inherit player yaw');
      checkedYaw = true;
    }
  }
  assert.ok(checkedYaw, 'fallback head debris must exist');
});

test('Bloco 3 #5: prefetchRapier() is exported, idempotent, non-throwing, and warms up initRapierPhysics()', async () => {
  const mod = await import('./physicsBackend');
  assert.equal(typeof mod.prefetchRapier, 'function');
  assert.doesNotThrow(() => {
    mod.prefetchRapier();
    mod.prefetchRapier();
  });
  const ok = await mod.initRapierPhysics();
  assert.equal(ok, true);
  assert.equal(mod.isRapierReady(), true);
  assert.doesNotThrow(() => mod.prefetchRapier());
});

test('Audit Block 1 (Rapier): non-solid sensor collider, re-anchor BF_MOVING kinematic, spawnPlayerRagdoll survives next step & custom T-shirt MAT_TSHIRT', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  // Non-solid seat brick gets a sensor collider
  const seatIdx = w.addBrick(0, 2, 0, 2, 1, 2, 0.5, 0.5, 0.5, 0, BF_SEAT);
  // Moving brick toggled unanchored -> re-anchored restores KinematicPositionBased
  const movIdx = w.addBrick(10, 4, 0, 4, 1, 4, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_MOVING);
  w.rebuildSpatialGrid();
  backend.syncWorld(w);

  const seatBody = (backend as unknown as { bodyByBrick: Map<number, { collider: (i: number) => { isSensor: () => boolean } }> }).bodyByBrick.get(seatIdx);
  assert.ok(seatBody, 'Seat brick should have Rapier body');
  assert.equal(seatBody!.collider(0).isSensor(), true, 'Non-solid Rapier brick must be a sensor');

  w.setBrickAnchored(movIdx, false);
  w.setBrickAnchored(movIdx, true);
  const movBody = (backend as unknown as { bodyByBrick: Map<number, { isKinematic: () => boolean }> }).bodyByBrick.get(movIdx);
  assert.equal(movBody?.isKinematic(), true, 'Re-anchoring BF_MOVING brick must restore Kinematic body type');

  // spawnPlayerRagdoll on empty-physics world must not be wiped on next step + custom T-shirt uses MAT_TSHIRT
  const w2 = new WorldState();
  w2.resetPools();
  const b2 = new RapierPhysicsBackend();
  w2.physicsBackend = b2;
  w2.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, 0, BF_SOLID);
  w2.rebuildSpatialGrid();
  w2.pConnected[0] = 1; w2.pAlive[0] = 1; w2.pHasCustomTShirt[0] = 1;
  w2.pPosX[0] = 0; w2.pPosY[0] = 4; w2.pPosZ[0] = 0;
  b2.syncWorld(w2); // returns early (no dynamic bricks)
  assert.equal(b2.spawnPlayerRagdoll(w2, 0), true);
  const torsoSlot = (b2 as unknown as { ragdolls: Array<{ debrisSlots: number[] }> }).ragdolls[0].debrisSlots[0];
  assert.equal(w2.dMat[torsoSlot], 6, 'Custom T-shirt ragdoll torso must use MAT_TSHIRT (6)');
  b2.step(w2, 1 / 30);
  assert.equal((b2 as unknown as { ragdolls: unknown[] }).ragdolls.length, 1, 'Ragdoll must survive next backend.step()');
  backend.dispose();
  b2.dispose();
});

test('Block 2 (#4): spawnPlayerRagdoll when rWorld is null syncs existing dynamic bricks and joints', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  w.addBrick(0, -1, 0, 80, 2, 80, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const d1 = w.addBrick(8, 12, 0, 2, 2, 2, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  const d2 = w.addBrick(8, 14, 0, 2, 2, 2, 0.2, 0.3, 0.9, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.addJoint({ id: 'j_rag_sync', type: 'weld', brickA: d1, brickB: d2, breakForce: 9999 });
  w.rebuildSpatialGrid();

  // Do NOT call syncWorld/step before spawnPlayerRagdoll: rWorld is still null
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = -8;
  w.pPosY[0] = 4;
  w.pPosZ[0] = 0;

  assert.equal(backend.spawnPlayerRagdoll(w, 0), true);
  const internal = backend as unknown as {
    bodyByBrick: Map<number, unknown>;
    jointEntries: unknown[];
    ragdolls: unknown[];
  };
  assert.equal(internal.bodyByBrick.has(d1), true, 'Existing dynamic brick d1 must be synced into rWorld');
  assert.equal(internal.bodyByBrick.has(d2), true, 'Existing dynamic brick d2 must be synced into rWorld');
  assert.equal(internal.jointEntries.length, 1, 'Existing joint must be synced into rWorld');
  assert.equal(internal.ragdolls.length, 1, 'Ragdoll must be active');

  const startY = w.bPosY[d1];
  for (let t = 0; t < 20; t++) backend.step(w, 1 / 30);
  assert.ok(w.bPosY[d1] < startY - 0.5, `Synced dynamic brick must fall under gravity (start=${startY}, now=${w.bPosY[d1]})`);
  assert.equal(internal.ragdolls.length, 1, 'Ragdoll must survive subsequent steps');
  backend.dispose();
});

test('Block 2 (#10): dynamicBrickList compaction removes Rapier bodies cleanly and setBrickActive resyncs reactivated dynamic bricks', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  w.addBrick(0, -1, 0, 200, 2, 200, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const dynIds: number[] = [];
  for (let i = 0; i < 235; i++) {
    const x = ((i % 16) - 8) * 4;
    const z = (Math.floor(i / 16) - 8) * 4;
    dynIds.push(w.addBrick(x, 1, z, 2, 2, 2, 0.8, 0.4, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC | BF_DESTRUCTIBLE));
  }
  w.rebuildSpatialGrid();
  backend.syncWorld(w);

  const internal = backend as unknown as {
    bodyByBrick: Map<number, { sleep: () => void; wakeUp: () => void }>;
    dynamicBrickList: number[];
  };
  assert.equal(internal.dynamicBrickList.length, 235);

  // Deactivate 10 bricks and step -> Loop 1 compacts them and removes their Rapier RigidBodies
  for (let i = 0; i < 10; i++) {
    w.setBrickActive(dynIds[i], 0);
  }
  backend.step(w, 1 / 30);
  for (let i = 0; i < 10; i++) {
    assert.equal(internal.bodyByBrick.has(dynIds[i]), false, 'Compacted deactivated brick must be removed from bodyByBrick');
  }

  // Put remaining bricks to sleep except the last one (so step runs) -> Loop 2 recycles sleeping rubble above cap (220)
  for (let i = 10; i < 234; i++) {
    internal.bodyByBrick.get(dynIds[i])?.sleep();
    w.bAwake[dynIds[i]] = 0;
  }
  internal.bodyByBrick.get(dynIds[234])?.wakeUp();
  backend.step(w, 1 / 30);
  assert.ok(internal.dynamicBrickList.length <= 220, `dynamicBrickList should compact to <= 220, got ${internal.dynamicBrickList.length}`);
  let recycledIdx = -1;
  for (let i = 10; i < 234; i++) {
    if (!w.bActive[dynIds[i]]) {
      recycledIdx = dynIds[i];
      assert.equal(internal.bodyByBrick.has(recycledIdx), false, 'Recycled rubble brick must be removed from bodyByBrick');
    }
  }
  assert.ok(recycledIdx >= 0, 'At least one excess sleeping destructible brick must be recycled');

  // Reactivating a compacted dynamic brick must recreate its RigidBody and reinsert it into dynamicBrickList
  const reactivateIdx = dynIds[0];
  w.bPosX[reactivateIdx] = 0;
  w.bPosY[reactivateIdx] = 24;
  w.bPosZ[reactivateIdx] = 0;
  w.bVelX[reactivateIdx] = 0;
  w.bVelY[reactivateIdx] = 0;
  w.bVelZ[reactivateIdx] = 0;
  w.setBrickActive(reactivateIdx, 1);
  assert.equal(internal.bodyByBrick.has(reactivateIdx), true, 'Reactivated dynamic brick must have a Rapier RigidBody');
  assert.equal(internal.dynamicBrickList.includes(reactivateIdx), true, 'Reactivated dynamic brick must be back in dynamicBrickList');

  for (let t = 0; t < 20; t++) backend.step(w, 1 / 30);
  assert.ok(w.bPosY[reactivateIdx] < 22, `Reactivated dynamic brick must simulate and sync position, got Y=${w.bPosY[reactivateIdx]}`);
  backend.dispose();
});

test('Block 2 (#20): ragdoll expiration decrements debrisActiveCount (clamped >= 0) and resets dOwnerSlot to -1', async () => {
  await initRapierPhysics();
  const w = new WorldState();
  w.resetPools();
  const backend = new RapierPhysicsBackend();
  w.physicsBackend = backend;

  w.addBrick(0, -1, 0, 60, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  w.rebuildSpatialGrid();
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 4;
  w.pPosZ[0] = 0;

  assert.equal(backend.spawnPlayerRagdoll(w, 0), true);
  const internal = backend as unknown as { ragdolls: Array<{ debrisSlots: number[] }> };
  const slots = internal.ragdolls[0].debrisSlots.slice();
  assert.equal(w.debrisActiveCount, 6);
  assert.equal(w.dOwnerSlot[slots[0]], 0);
  assert.equal(w.dOwnerSlot[slots[1]], 0);

  // Advance past 3.0s ragdoll lifetime
  for (let t = 0; t < 100; t++) backend.step(w, 1 / 30);
  assert.equal(internal.ragdolls.length, 0, 'Ragdoll must expire after 3s');
  assert.equal(w.debrisActiveCount, 0, 'debrisActiveCount must decrement back to 0 on ragdoll expiration');
  for (const dIdx of slots) {
    assert.equal(w.dActive[dIdx], 0);
    assert.equal(w.dRagdollMask[dIdx], 0);
    assert.equal(w.dOwnerSlot[dIdx], -1, 'dOwnerSlot must reset to -1 on ragdoll expiration');
  }

  // Verify clamp >= 0 even if debrisActiveCount was lower than ragdoll limb count
  assert.equal(backend.spawnPlayerRagdoll(w, 0), true);
  w.debrisActiveCount = 2;
  for (let t = 0; t < 100; t++) backend.step(w, 1 / 30);
  assert.equal(w.debrisActiveCount, 0, 'debrisActiveCount must clamp at >= 0');
  backend.dispose();
});

test('Sub-block B Rapier (RB-027..RB-029, RB-132..RB-135): wake on gravity/static disable, eviction breaks joints, zero restitution, buoyancy, motor restore, void cleanup & ragdoll moving bricks', async () => {
  await initRapierPhysics();

  // RB-029: restitution=0 is preserved on Rapier collider (not replaced with 0.12)
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    const b = w.addBrick(0, 5, 0, 2, 2, 2, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    w.bRestitution[b] = 0;
    w.rebuildSpatialGrid();
    backend.syncWorld(w);
    const rb = (backend as unknown as { bodyByBrick: Map<number, { collider: (i: number) => { restitution: () => number } }> }).bodyByBrick.get(b);
    assert.ok(rb, 'Dynamic brick must have Rapier body');
    assert.equal(rb!.collider(0).restitution(), 0, 'Zero restitution must not fall back to 0.12');
    backend.dispose();
  }

  // RB-027: Disabling supporting static brick and changing gravity wake sleeping dynamic bodies
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    const floor = w.addBrick(0, 0, 0, 20, 2, 20, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const box = w.addBrick(0, 2.0, 0, 2, 2, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    w.rebuildSpatialGrid();
    for (let t = 0; t < 120; t++) stepWorld(w, 1 / 30);
    const restedY = w.bPosY[box];
    // Disable supporting floor -> sleeping box must wake and fall
    w.setBrickActive(floor, 0);
    for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
    assert.ok(w.bPosY[box] < restedY - 1.0, `Sleeping dynamic box must wake and fall when supporting floor is disabled (rested=${restedY}, now=${w.bPosY[box]})`);
    backend.dispose();
  }

  // RB-028: Evicting dynamic bricks when dynamicBrickList > 220 marks world.joints broken
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    w.addBrick(0, -1, 0, 400, 2, 400, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const first = w.addBrick(0, 1, 0, 1, 1, 1, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_DYNAMIC);
    const second = w.addBrick(1.2, 1, 0, 1, 1, 1, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_DYNAMIC);
    const jRec = w.addJoint({ type: 'weld', brickA: first, brickB: second });
    for (let k = 0; k < 228; k++) {
      w.addBrick(-100 + (k % 25) * 4, 0.5, -100 + Math.floor(k / 25) * 4, 1, 1, 1, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_DYNAMIC);
    }
    w.rebuildSpatialGrid();
    backend.syncWorld(w);
    w.setBrickActive(first, 0); // mark inactive so section 6 eviction removes it
    for (let t = 0; t < 5; t++) stepWorld(w, 1 / 30);
    assert.equal(jRec.broken, true, 'Evicting dynamic brick must mark its world.joints record as broken');
    backend.dispose();
  }

  // RB-132: Overlapping water bricks do not double-apply buoyancy, and deactivating water updates bounds
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    const w1 = w.addBrick(0, 0, 0, 20, 10, 20, 0.1, 0.4, 0.9, MAT_STUDDED, BF_WATER);
    const w2 = w.addBrick(0, 0, 0, 20, 10, 20, 0.1, 0.4, 0.9, MAT_STUDDED, BF_WATER);
    const b1 = w.addBrick(0, 2, 0, 2, 2, 2, 0.8, 0.6, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    w.rebuildSpatialGrid();
    backend.step(w, 1 / 30);
    const vyDouble = w.bVelY[b1];

    // Compare against single water brick
    const wSingle = new WorldState();
    wSingle.resetPools();
    const bSingle = new RapierPhysicsBackend();
    wSingle.physicsBackend = bSingle;
    wSingle.addBrick(0, 0, 0, 20, 10, 20, 0.1, 0.4, 0.9, MAT_STUDDED, BF_WATER);
    const sb1 = wSingle.addBrick(0, 2, 0, 2, 2, 2, 0.8, 0.6, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    wSingle.rebuildSpatialGrid();
    bSingle.step(wSingle, 1 / 30);
    const vySingle = wSingle.bVelY[sb1];
    assert.ok(Math.abs(vyDouble - vySingle) < 0.05, `Overlapping water bricks must not double buoyancy (overlap=${vyDouble}, single=${vySingle})`);

    // Deactivating both water bricks updates waterMin/Max to empty
    w.setBrickActive(w1, 0);
    w.setBrickActive(w2, 0);
    backend.step(w, 1 / 30);
    const internal = backend as unknown as { waterMinX: number };
    assert.equal(internal.waterMinX, Infinity, 'Deactivating all water bricks must reset waterMinX to Infinity');
    backend.dispose();
    bSingle.dispose();
  }

  // RB-133: Exiting VehicleSeat restores pre-configured continuous motorSpeed hinge
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    w.addBrick(0, -1, 0, 60, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const seat = w.addBrick(0, 2, 0, 4, 1, 4, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC | BF_SEAT);
    const spinner = w.addBrick(0, 4, 0, 4, 0.5, 0.5, 0.2, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    w.addJoint({ type: 'hinge', brickA: seat, brickB: spinner, axis: [0, 1, 0], motorSpeed: 6.0, motorMaxTorque: 30.0 });
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pSeatedBrick[0] = seat;
    for (let t = 0; t < 4; t++) stepWorld(w, 1 / 30);
    // Exit seat
    w.inButtons[0] = BTN_JUMP;
    stepWorld(w, 1 / 30);
    w.inButtons[0] = 0;
    const qBefore = w.bQuat[spinner * 4 + 1];
    for (let t = 0; t < 15; t++) stepWorld(w, 1 / 30);
    const qAfter = w.bQuat[spinner * 4 + 1];
    assert.ok(Math.abs(qAfter - qBefore) > 0.05, 'Pre-configured continuous motorSpeed hinge must keep spinning after exiting VehicleSeat');
    backend.dispose();
  }

  // RB-134: Void-fallen dynamic brick immediately removes Rapier body, dynamicBrickList entry, and joints (count <= 220)
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    const fallen = w.addBrick(0, w.killPlaneY - 40, 0, 2, 2, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    const other = w.addBrick(0, 10, 0, 2, 2, 2, 0.2, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    const jRec = w.addJoint({ type: 'rope', brickA: fallen, brickB: other, restLength: 100 });
    w.rebuildSpatialGrid();
    stepWorld(w, 1 / 30);
    const internal = backend as unknown as { bodyByBrick: Map<number, unknown>; dynamicBrickList: number[]; jointEntries: unknown[] };
    assert.equal(w.bActive[fallen], 0, 'Void-fallen brick must be deactivated');
    assert.equal(internal.bodyByBrick.has(fallen), false, 'Void-fallen brick must immediately remove Rapier body');
    assert.equal(internal.dynamicBrickList.includes(fallen), false, 'Void-fallen brick must be removed from dynamicBrickList');
    assert.equal(jRec.broken, true, 'Void-fallen brick must mark attached joints broken');
    assert.equal(internal.jointEntries.length, 0, 'Void-fallen brick must remove attached jointEntries');
    backend.dispose();
  }

  // RB-135: Lazy rWorld creation in spawnPlayerRagdoll inserts BF_MOVING kinematic bricks
  {
    const w = new WorldState();
    w.resetPools();
    const backend = new RapierPhysicsBackend();
    w.physicsBackend = backend;
    const plat = w.addBrick(0, 2, 0, 10, 1, 10, 0.2, 0.7, 0.2, MAT_STUDDED, BF_SOLID | BF_MOVING);
    w.bMoveAxis[plat] = 1; w.bMoveAmp[plat] = 4; w.bMoveFreq[plat] = 1;
    w.rebuildSpatialGrid();
    backend.syncWorld(w); // No BF_DYNAMIC/BF_WATER/BF_SEAT -> rWorld stays null
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 4; w.pPosZ[0] = 0;
    assert.equal(backend.spawnPlayerRagdoll(w, 0), true);
    const internal = backend as unknown as { bodyByBrick: Map<number, unknown>; kinematicBrickList: number[] };
    assert.equal(internal.bodyByBrick.has(plat), true, 'Lazy rWorld in spawnPlayerRagdoll must insert BF_MOVING brick');
    assert.equal(internal.kinematicBrickList.includes(plat), true, 'BF_MOVING brick must be registered in kinematicBrickList');
    backend.dispose();
  }
});
