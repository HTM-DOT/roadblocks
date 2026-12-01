import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  stepWorld,
  BF_SOLID,
  BF_DYNAMIC,
  BF_WATER,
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
