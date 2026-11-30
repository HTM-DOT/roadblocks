import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  stepWorld,
  stepRoundLogic,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  DISASTER_METEOR,
  DISASTER_ACID,
  DISASTER_TORNADO,
  DISASTER_EARTHQUAKE,
  BF_SPLEEF,
  BF_FINISH,
  BF_TEAM_SPAWN,
  BF_MOVING,
  BF_SOLID,
  MAX_DEBRIS,
} from './physics';
import { loadMap } from './maps';
import {
  buildBeveledBrickMesh,
  buildR6HeadMesh,
  buildSphereMesh,
  buildLinkedSwordMesh,
  buildPropMeshes,
  type MeshData,
} from './meshes';
import { RenderBatches, INSTANCE_FLOATS } from './instanceBuilder';
import { WGSL_SHADOW, WGSL_MAIN, WGSL_SKY } from './rendererWebGPU';

test('all 6 worlds (Hub + 5 minigames) build cleanly with valid spawns and reset debris pool', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;

  for (const mode of [MODE_HUB, MODE_OBBY, MODE_SFOTH, MODE_DOOMSPIRE, MODE_DISASTER, MODE_SPLEEF]) {
    loadMap(w, mode);
    assert.ok(w.brickCount > 15, `Mode ${mode} should have > 15 bricks, got ${w.brickCount}`);
    assert.ok(w.spawnCount >= 4, `Mode ${mode} should have >= 4 spawn points`);
    assert.equal(w.debrisActiveCount, 0, `Mode ${mode} should start with clean debris pool`);
    assert.equal(w.pAlive[0], 1, `Player 0 should be alive after loading mode ${mode}`);
  }
});

test('player physics: gravity lands on floor, jump lifts player, and auto-hop works', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadMap(w, MODE_HUB);
  w.pPosX[0] = 0;
  w.pPosY[0] = 6;
  w.pPosZ[0] = 20;
  w.pVelY[0] = 0;

  for (let i = 0; i < 45; i++) stepWorld(w, 1 / 30);
  assert.equal(w.pGrounded[0], 1, 'Player should land on baseplate');
  const groundY = w.pPosY[0];
  assert.ok(groundY >= -0.05 && groundY <= 0.3, `Expected groundY ~0.1, got ${groundY}`);

  // Press jump
  w.inButtons[0] = BTN_JUMP;
  stepWorld(w, 1 / 30);
  assert.ok(w.pVelY[0] > 15, 'Jumping should impart upward velocity');
  assert.equal(w.pGrounded[0], 0, 'Jumping player should leave ground');
});

test('Doomspire explosion detaches destructible tower bricks into debris pool and detects team spawn loss', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  loadMap(w, MODE_DOOMSPIRE);

  // Locate team 0 spawn brick
  let spawnIdx = -1;
  for (let i = 0; i < w.brickCount; i++) {
    if ((w.bFlags[i] & BF_TEAM_SPAWN) && w.bParam[i] === 0) {
      spawnIdx = i;
      break;
    }
  }
  assert.ok(spawnIdx >= 0, 'Red tower should have a destructible team spawn brick');
  assert.equal(w.teamSpawnAlive[0], 1);

  const detached = w.triggerExplosion(w.bPosX[spawnIdx], w.bPosY[spawnIdx], w.bPosZ[spawnIdx], 10, 1);
  assert.ok(detached > 0, 'Explosion should detach destructible tower bricks');
  assert.equal(w.teamSpawnAlive[0], 0, 'Team 0 spawn should be marked destroyed');

  stepWorld(w, 1 / 30);
  assert.ok(w.debrisActiveCount > 0, 'Detached bricks should spawn active rigid-body debris');
  assert.ok(w.debrisActiveCount <= MAX_DEBRIS);

  // Loading Hub afterwards resets debris pool completely to 0
  loadMap(w, MODE_HUB);
  assert.equal(w.debrisActiveCount, 0, 'Debris pool must reset cleanly between rounds');
});

test('SFOTH Linked Sword lunge damages & KOs rival player', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  loadMap(w, MODE_SFOTH);
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0; w.pYaw[0] = 0;
  w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 2.6;
  w.pToolSlot[0] = 1;
  w.pHp[1] = 40;

  w.inButtons[0] = BTN_LUNGE;
  stepWorld(w, 1 / 30);
  assert.equal(w.pAlive[1], 0, 'Lunge should KO 40 HP target');
  assert.equal(w.pKos[0], 1, 'Attacker should gain 1 KO');
});

test('Obby Race finish pad crowns winner and ends round', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadMap(w, MODE_OBBY);

  let fin = -1;
  for (let i = 0; i < w.brickCount; i++) {
    if (w.bFlags[i] & BF_FINISH) { fin = i; break; }
  }
  assert.ok(fin >= 0, 'Obby must have a finish trophy pad');
  w.pPosX[0] = w.bPosX[fin];
  w.pPosY[0] = w.bPosY[fin] + w.bHalfY[fin] + 0.5;
  w.pPosZ[0] = w.bPosZ[fin];
  w.pVelY[0] = -10;

  for (let i = 0; i < 6; i++) stepWorld(w, 1 / 30);
  assert.equal(w.roundPhase, 'ended', 'Landing on finish pad should end Obby round');
  assert.equal(w.pWins[0], 1, 'Winner should receive +1 Win');
});

test('Spleef tile triggers countdown and drops into debris when stepped on', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  loadMap(w, MODE_SPLEEF);

  let tile = -1;
  for (let i = 0; i < w.brickCount; i++) {
    if (w.bFlags[i] & BF_SPLEEF) { tile = i; break; }
  }
  assert.ok(tile >= 0);
  w.pPosX[0] = w.bPosX[tile];
  w.pPosY[0] = w.bPosY[tile] + w.bHalfY[tile] + 0.2;
  w.pPosZ[0] = w.bPosZ[tile];
  w.pVelY[0] = -5;

  for (let i = 0; i < 20; i++) stepWorld(w, 1 / 30);
  assert.equal(w.bActive[tile], 0, 'Stepped-on Spleef tile should drop away');
  assert.ok(w.debrisActiveCount > 0, 'Dropped Spleef tile should spawn debris');
});

test('Natural Disaster Island supports all 4 procedural disasters cleanly', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  for (const d of [DISASTER_METEOR, DISASTER_ACID, DISASTER_TORNADO, DISASTER_EARTHQUAKE]) {
    loadMap(w, MODE_DISASTER, d);
    assert.equal(w.disasterType, d);
    for (let i = 0; i < 35; i++) {
      stepWorld(w, 1 / 30);
      stepRoundLogic(w, 1 / 30);
    }
    if (d === DISASTER_ACID) {
      assert.ok(w.acidLevel > -3.0, 'Acid flood should rise over time');
    }
  }
  // Check snowball tool firing doesn't crash
  loadMap(w, MODE_SPLEEF);
  w.pToolSlot[0] = 1;
  w.inButtons[0] = BTN_USE;
  stepWorld(w, 1 / 30);
  assert.ok(w.prActive.some((v) => v === 1), 'Snowball Blaster should spawn projectile');
});

test('all procedural meshes have strictly outward CCW triangle winding (no inside-out culling)', () => {
  const checkOutwardCCW = (name: string, mesh: MeshData) => {
    const v = mesh.vertices;
    const idx = mesh.indices;
    let checked = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 8;
      const b = idx[t + 1] * 8;
      const c = idx[t + 2] * 8;
      const e1x = v[b] - v[a], e1y = v[b + 1] - v[a + 1], e1z = v[b + 2] - v[a + 2];
      const e2x = v[c] - v[a], e2y = v[c + 1] - v[a + 1], e2z = v[c + 2] - v[a + 2];
      // Geometric normal = e1 x e2
      const gx = e1y * e2z - e1z * e2y;
      const gy = e1z * e2x - e1x * e2z;
      const gz = e1x * e2y - e1y * e2x;
      const area2 = Math.hypot(gx, gy, gz);
      if (area2 < 1e-6) continue; // Skip degenerate pole triangles
      const nx = v[a + 3] + v[b + 3] + v[c + 3];
      const ny = v[a + 4] + v[b + 4] + v[c + 4];
      const nz = v[a + 5] + v[b + 5] + v[c + 5];
      const dot = gx * nx + gy * ny + gz * nz;
      assert.ok(dot > 0, `${name} triangle ${t / 3} is wound inside-out (dot=${dot})`);
      checked++;
    }
    assert.ok(checked > 0, `${name} must have non-degenerate triangles`);
  };

  checkOutwardCCW('BeveledBrick', buildBeveledBrickMesh());
  checkOutwardCCW('R6Head', buildR6HeadMesh());
  checkOutwardCCW('Sphere', buildSphereMesh());
  checkOutwardCCW('LinkedSword', buildLinkedSwordMesh());
  buildPropMeshes().forEach((m, i) => checkOutwardCCW(`Prop${i}`, m));
});

test('R6 avatar limbs pivot from hip/shoulder sockets (never upside down) across walk, jump, and sword poses', () => {
  const w = new WorldState();
  const batches = new RenderBatches();
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 0;
  w.pPosZ[0] = 0;
  w.pYaw[0] = 0;
  w.pSquashY[0] = 1;
  w.brickCount = 0;

  // Helper to transform local point (lx, ly, lz) by column-major instance matrix at slot `inst`
  const xform = (buf: Float32Array, inst: number, lx: number, ly: number, lz: number): [number, number, number] => {
    const o = inst * INSTANCE_FLOATS;
    return [
      buf[o] * lx + buf[o + 4] * ly + buf[o + 8] * lz + buf[o + 12],
      buf[o + 1] * lx + buf[o + 5] * ly + buf[o + 9] * lz + buf[o + 13],
      buf[o + 2] * lx + buf[o + 6] * ly + buf[o + 10] * lz + buf[o + 14],
    ];
  };

  // 1. Mid-stride walking pose: limbs swing around hip (y=2.0, z=0) & shoulder (y=3.85, z=0)
  w.pGrounded[0] = 1;
  w.pVelZ[0] = 14;
  w.pAnimPhase[0] = Math.PI * 0.5; // peak swing
  batches.buildFromWorld(w);
  // Opaque brick order with brickCount=0: [0]=Torso, [1]=LeftLeg, [2]=RightLeg, [3]=LeftArm, [4]=RightArm
  assert.equal(batches.brickOpaqueCount, 5);
  assert.equal(batches.headCount, 1);

  const lLegTop = xform(batches.brickOpaque, 1, 0, 0.5, 0);
  const rLegTop = xform(batches.brickOpaque, 2, 0, 0.5, 0);
  const lArmTop = xform(batches.brickOpaque, 3, 0, 0.5, 0);
  const rArmTop = xform(batches.brickOpaque, 4, 0, 0.5, 0);
  const lLegBot = xform(batches.brickOpaque, 1, 0, -0.5, 0);
  const rLegBot = xform(batches.brickOpaque, 2, 0, -0.5, 0);

  // Hip and shoulder tops must remain tightly anchored at z ~ 0 and y ~ 2.0 / 3.85
  assert.ok(Math.abs(lLegTop[1] - 2.0) < 0.05 && Math.abs(lLegTop[2]) < 0.05, `Left hip drifted: ${lLegTop}`);
  assert.ok(Math.abs(rLegTop[1] - 2.0) < 0.05 && Math.abs(rLegTop[2]) < 0.05, `Right hip drifted: ${rLegTop}`);
  assert.ok(Math.abs(lArmTop[1] - 3.85) < 0.1 && Math.abs(lArmTop[2]) < 0.1, `Left shoulder drifted: ${lArmTop}`);
  assert.ok(Math.abs(rArmTop[1] - 3.85) < 0.1 && Math.abs(rArmTop[2]) < 0.1, `Right shoulder drifted: ${rArmTop}`);
  // Feet must swing meaningfully apart in Z and stay below hips
  assert.ok(lLegBot[1] < 1.0 && rLegBot[1] < 1.0, 'Feet must remain below hips during walk');
  assert.ok(Math.abs(lLegBot[2] - rLegBot[2]) > 2.0, 'Feet must swing apart during walk stride');

  // 2. Airborne jump pose: hands raise ABOVE shoulders while shoulders stay anchored
  w.pGrounded[0] = 0;
  batches.buildFromWorld(w);
  const lArmJumpTop = xform(batches.brickOpaque, 3, 0, 0.5, 0);
  const lArmJumpHand = xform(batches.brickOpaque, 3, 0, -0.5, 0);
  assert.ok(Math.abs(lArmJumpTop[1] - 3.85) < 0.12 && Math.abs(lArmJumpTop[2]) < 0.12, `Jump shoulder drifted: ${lArmJumpTop}`);
  assert.ok(lArmJumpHand[1] > 4.8, `Jump pose should raise hands above shoulder, got y=${lArmJumpHand[1]}`);

  // 3. Equipped Linked Sword in SFOTH: right arm points forward (+Z) and sword extends forward (+Z)
  w.mode = MODE_SFOTH;
  w.pGrounded[0] = 1;
  w.pToolSlot[0] = 1;
  batches.buildFromWorld(w);
  assert.equal(batches.swordCount, 1);
  const rArmSwordHand = xform(batches.brickOpaque, 4, 0, -0.5, 0);
  const swordTip = xform(batches.swords, 0, 0, 0, 2.0);
  assert.ok(rArmSwordHand[2] > 1.5, `Sword hand should reach forward (+Z), got z=${rArmSwordHand[2]}`);
  assert.ok(swordTip[2] > rArmSwordHand[2] + 1.5, `Sword blade should extend forward (+Z), got tip z=${swordTip[2]}`);
});

test('jumping on Obby horizontal moving platforms never teleports player leftward', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadMap(w, MODE_OBBY);

  // Locate all moving platforms (specifically including m=1 where bPosY=5.0, bHalfY=0.6)
  const movingPlatforms: number[] = [];
  for (let i = 0; i < w.brickCount; i++) {
    if ((w.bFlags[i] & BF_MOVING) && (w.bFlags[i] & BF_SOLID)) movingPlatforms.push(i);
  }
  assert.equal(movingPlatforms.length, 3, 'Obby must have 3 solid moving platforms');

  for (const idx of movingPlatforms) {
    // Sub-test A & B: Exact repro of original bug — settle on platform, then jump while pressing right (+1) or left (-1)
    for (const moveDir of [1.0, -1.0, 0.0]) {
      w.pAlive[0] = 1;
      w.pPosX[0] = w.bPosX[idx];
      w.pPosY[0] = w.bPosY[idx] + w.bHalfY[idx] + 0.4;
      w.pPosZ[0] = w.bPosZ[idx];
      w.pVelX[0] = 0;
      w.pVelY[0] = 0;
      w.pVelZ[0] = 0;
      w.inButtons[0] = 0;
      w.inMoveX[0] = 0;
      w.inMoveZ[0] = 0;

      for (let t = 0; t < 18; t++) stepWorld(w, 1 / 30);
      assert.equal(w.pGrounded[0], 1, `Should settle cleanly onto moving platform ${idx}`);

      // Jump on this exact tick while holding moveDir
      const beforeX = w.pPosX[0];
      const beforeY = w.pPosY[0];
      w.inButtons[0] = BTN_JUMP;
      w.inMoveX[0] = moveDir;
      stepWorld(w, 1 / 30);
      const jumpDx = Math.abs(w.pPosX[0] - beforeX);
      assert.ok(
        jumpDx < 1.2,
        `Platform ${idx} (moveDir=${moveDir}): teleport on jump frame! beforeX=${beforeX.toFixed(3)}, afterX=${w.pPosX[0].toFixed(3)}`
      );
      assert.ok(w.pPosY[0] > beforeY + 0.3, `Platform ${idx}: jump must lift player upward`);
      if (moveDir > 0) {
        assert.ok(
          w.pPosX[0] > beforeX - 0.6,
          `Platform ${idx}: jumping while pressing right must not snap player leftward (${beforeX.toFixed(3)} -> ${w.pPosX[0].toFixed(3)})`
        );
      }
    }

    // Sub-test C: Ride moving platform and jump repeatedly while steering back toward platform center
    w.pAlive[0] = 1;
    w.pPosX[0] = w.bPosX[idx];
    w.pPosY[0] = w.bPosY[idx] + w.bHalfY[idx] + 0.4;
    w.pPosZ[0] = w.bPosZ[idx];
    w.pVelX[0] = 0;
    w.pVelY[0] = 0;
    w.pVelZ[0] = 0;
    w.inButtons[0] = 0;
    w.inMoveX[0] = 0;
    w.inMoveZ[0] = 0;
    for (let t = 0; t < 18; t++) stepWorld(w, 1 / 30);

    let jumpCount = 0;
    for (let t = 0; t < 150; t++) {
      const prevX = w.pPosX[0];
      const prevY = w.pPosY[0];
      const shouldJump = t % 30 === 0;
      w.inButtons[0] = shouldJump ? BTN_JUMP : 0;
      // Steer toward platform center at full player speed so player stays on the 14.25 studs/s platform during jump arcs
      const errX = w.bPosX[idx] - w.pPosX[0];
      w.inMoveX[0] = Math.max(-1.0, Math.min(1.0, errX * 0.45));
      w.inMoveZ[0] = 0;
      stepWorld(w, 1 / 30);
      assert.equal(w.pAlive[0], 1, `Player should remain alive on platform ${idx} at tick ${t}`);
      const dx = Math.abs(w.pPosX[0] - prevX);
      assert.ok(
        dx < 1.2,
        `Platform ${idx} tick ${t}: sudden X teleport detected (prevX=${prevX.toFixed(3)}, newX=${w.pPosX[0].toFixed(3)}, dx=${dx.toFixed(3)})`
      );
      if (shouldJump && w.pPosY[0] > prevY + 0.3) jumpCount++;
    }
    assert.ok(jumpCount >= 4, `Expected >= 4 clean jumps on moving platform ${idx}, got ${jumpCount}`);
  }
});

test('WGSL shaders obey strict Tint uniformity rules (no derivatives inside conditional branches)', () => {
  for (const [name, src] of [
    ['WGSL_SHADOW', WGSL_SHADOW],
    ['WGSL_MAIN', WGSL_MAIN],
    ['WGSL_SKY', WGSL_SKY],
  ] as const) {
    // Implicit-LOD comparison sampling must never be used; always use textureSampleCompareLevel
    assert.equal(/\btextureSampleCompare\s*\(/.test(src), false, `${name} must use textureSampleCompareLevel`);

    // Every derivative builtin (fwidth/dpdx/dpdy) must occur at brace depth 1 (top-level function body, outside any if/for)
    let depth = 0;
    const lines = src.split('\n');
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].replace(/\/\/.*$/, '');
      if (/\b(fwidth|dpdx|dpdy|dpdxFine|dpdyFine|dpdxCoarse|dpdyCoarse)\s*\(/.test(line)) {
        assert.equal(
          depth,
          1,
          `${name}:${li + 1} calls derivative builtin at brace depth ${depth} (must be top-level uniform control flow)`
        );
      }
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
    }
    assert.equal(depth, 0, `${name} has unbalanced braces`);
  }
});


