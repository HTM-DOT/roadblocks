import { ATMOSPHERE_PRESETS, cloneAtmosphere, lerpAtmosphereInPlace, resolveAtmospherePresetName } from './atmosphere';
import { packBricks, unpackBricks, MAX_STUDIO_BRICKS } from '../../server/types';
import { loadCustomPlace } from './maps';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  MAX_BRICKS,
  stepWorld,
  stepRoundLogic,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  SPAWN_PROTECT_DURATION,
  EMOTE_NONE,
  EMOTE_DANCE,
  EMOTE_WAVE,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  DISASTER_METEOR,
  DISASTER_ACID,
  DISASTER_TORNADO,
  DISASTER_EARTHQUAKE,
  DISASTER_TSUNAMI,
  DISASTER_BLIZZARD,
  DISASTER_VOLCANO,
  DISASTER_LIGHTNING,
  DISASTER_SANDSTORM,
  DISASTER_INFERNO,
  DISASTER_COUNT,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_GRACE,
  DISASTER_PHASE_ACTIVE,
  DISASTER_PHASE_RECAP,
  EVENT_DOUBLE_DISASTER,
  EVENT_LOW_GRAVITY,
  EVENT_TURBO_SPEED,
  EVENT_BLITZ,
  BF_BURNING,
  BF_INTERACT,
  BF_BOUNCE,
  BTN_INTERACT,
  SFX_INTERACT,
  SFX_FALL_THUD,
  SHAPE_WEDGE,
  SHAPE_CORNER_WEDGE,
  SHAPE_SPHERE,
  SHAPE_CYLINDER,
  BF_DYNAMIC,
  BF_DESTRUCTIBLE,
  PROJ_ROCKET,
  PROJ_PELLET,
  PROJ_BOMB,
  MAT_STUDDED,
  MAT_NEON,
  BF_FOLIAGE,
  PROJ_LAVA,
  GRAVITY,
  areDisastersCompatible,
  PLAYER_HALF_W,
  PLAYER_HEIGHT,
  BF_SOLID,
  BF_KILL,
  BF_CLICKABLE,
  BF_TRUSS,
  BF_VANISHING,
  BF_SPLEEF,
  BF_FINISH,
  BF_TEAM_SPAWN,
  BF_MOVING,
  MAX_DEBRIS,
  BF_NPC_SPAWN,
  NPC_IDLE,
  NPC_ENEMY,
  encodeNpcParam,
  decodeNpcParam,
  BF_SEAT,
  BF_WATER,
  PROJ_SNOWBALL,
  SFX_JUMP,
  TOOL_CUSTOM_BASE,
} from './physics';
import { loadMap, DISASTER_MAP_COUNT, DISASTER_MAPS } from './maps';
import { BotController } from './bots';
import {
  buildBeveledBrickMesh,
  buildWedgeMesh,
  buildCornerWedgeMesh,
  buildR6HeadMesh,
  buildSphereMesh,
  buildLinkedSwordMesh,
  buildPropMeshes,
  type MeshData,
} from './meshes';
import { RenderBatches, INSTANCE_FLOATS, PROP_CORNER_WEDGE, MAX_POINT_LIGHTS } from './instanceBuilder';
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
  w.pSpawnProtect[1] = 0; // clear spawn ForceField for combat KO test

  w.inButtons[0] = BTN_LUNGE;
  stepWorld(w, 1 / 30);
  assert.equal(w.pAlive[1], 0, 'Lunge should KO 40 HP target');
  assert.equal(w.pKos[0], 1, 'Attacker should gain 1 KO');
});

test('Clicking with a melee tool does not snap facing to camera (no instant shift-lock)', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadMap(w, MODE_SFOTH);
  w.pToolSlot[0] = 1;
  w.pYaw[0] = 0;
  w.inYaw[0] = Math.PI / 2;
  w.inButtons[0] = BTN_USE;
  stepWorld(w, 1 / 30);
  assert.equal(w.pYaw[0], 0, 'Sword click must keep the character facing, not the camera yaw');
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
  // The sword is built from parts; its blade is the first brick pushed after the right arm (index 4)
  const rArmSwordHand = xform(batches.brickOpaque, 4, 0, -0.5, 0);
  const swordTip = xform(batches.brickOpaque, 5, 0, 0, 0.5);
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



test('Natural Disaster Overhaul: all 5 maps build cleanly with Lobby + Arena spawns', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  for (let mapId = 0; mapId < DISASTER_MAP_COUNT; mapId++) {
    loadMap(w, MODE_DISASTER, undefined, mapId);
    assert.equal(w.disasterMapId, mapId);
    assert.equal(w.roundPhase, 'intermission');
    assert.equal(w.disasterPhase, DISASTER_PHASE_INTERMISSION);
    assert.ok(w.lobbySpawnCount >= 8, `Map ${mapId} must have >= 8 lobby spawns`);
    assert.ok(w.spawnCount >= 8, `Map ${mapId} must have >= 8 arena spawns`);
    assert.ok(w.isInDisasterLobby(w.pPosX[0], w.pPosY[0], w.pPosZ[0]), `Map ${mapId}: player should spawn in Lobby during intermission`);
  }
});

test('Natural Disaster Overhaul: all 10 disasters run cleanly with distinct physics effects', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  for (let d = 1; d <= DISASTER_COUNT; d++) {
    loadMap(w, MODE_DISASTER, d, 0);
    assert.equal(w.disasterType, d);
    assert.equal(w.roundPhase, 'active');
    assert.equal(w.disasterPhase, DISASTER_PHASE_ACTIVE);

    if (d === DISASTER_BLIZZARD) {
      // Exposed player in open air takes cold damage
      w.pPosX[0] = 0; w.pPosY[0] = 1.5; w.pPosZ[0] = -15;
      const hpBefore = w.pHp[0];
      for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30);
      assert.ok(w.pHp[0] < hpBefore, 'Blizzard must damage exposed player');
    } else if (d === DISASTER_TSUNAMI) {
      const xBefore = w.tsunamiX;
      for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30);
      assert.equal(w.tsunamiActive, 1);
      assert.ok(w.tsunamiX > xBefore, 'Tsunami must sweep across X');
    } else if (d === DISASTER_VOLCANO) {
      let sawLava = false;
      for (let t = 0; t < 60; t++) {
        stepWorld(w, 1 / 30);
        for (let p = 0; p < 32; p++) if (w.prActive[p] && w.prType[p] === PROJ_LAVA) sawLava = true;
      }
      assert.ok(sawLava, 'Volcano must launch PROJ_LAVA projectiles');
    } else if (d === DISASTER_LIGHTNING) {
      let sawWarn = false;
      for (let t = 0; t < 75; t++) {
        stepWorld(w, 1 / 30);
        if (w.lightningWarnTimer > 0) sawWarn = true;
      }
      assert.ok(sawWarn, 'Thunderstorm must telegraph lightning strikes');
    } else if (d === DISASTER_INFERNO) {
      for (let t = 0; t < 30; t++) stepWorld(w, 1 / 30);
      let burning = 0;
      for (let b = 0; b < w.brickCount; b++) if (w.bActive[b] && (w.bFlags[b] & BF_BURNING)) burning++;
      assert.ok(burning >= 1, 'Inferno must ignite BF_BURNING bricks');
    } else {
      for (let t = 0; t < 40; t++) stepWorld(w, 1 / 30);
    }
  }
});

test('Natural Disaster Overhaul: Lobby containment, PvP immunity, and Double Disaster non-starvation', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  loadMap(w, MODE_DISASTER, undefined, 0);

  // Jump off lobby during intermission -> teleported back, never eliminated
  w.pPosX[0] = 0; w.pPosY[0] = 5; w.pPosZ[0] = 0;
  stepWorld(w, 1 / 30);
  assert.ok(w.isInDisasterLobby(w.pPosX[0], w.pPosY[0], w.pPosZ[0]), 'Jumping off lobby during intermission must snap back to lobby');
  assert.equal(w.pEliminated[0], 0);

  // PvP sword attacks deal zero damage in MODE_DISASTER
  loadMap(w, MODE_DISASTER, DISASTER_METEOR, 0);
  w.pPosX[0] = 0; w.pPosY[0] = 1.5; w.pPosZ[0] = 0; w.pYaw[0] = 0; w.pToolSlot[0] = 1;
  w.pPosX[1] = 0; w.pPosY[1] = 1.5; w.pPosZ[1] = 2.0;
  const hp1 = w.pHp[1];
  w.usePlayerTool(0, true);
  assert.equal(w.pHp[1], hp1, 'Linked Sword must not deal PvP damage in MODE_DISASTER');

  // Double Disaster compatibility & non-starvation (Tornado + Lightning)
  assert.equal(areDisastersCompatible(DISASTER_ACID, DISASTER_TSUNAMI), false);
  assert.equal(areDisastersCompatible(DISASTER_ACID, DISASTER_BLIZZARD), false);
  assert.equal(areDisastersCompatible(DISASTER_TSUNAMI, DISASTER_BLIZZARD), false);
  assert.equal(areDisastersCompatible(DISASTER_TORNADO, DISASTER_LIGHTNING), true);

  w.disasterType = DISASTER_TORNADO;
  w.disasterType2 = DISASTER_LIGHTNING;
  w.disasterEvent = EVENT_DOUBLE_DISASTER;
  let sawWarn = false;
  for (let t = 0; t < 75; t++) {
    stepWorld(w, 1 / 30);
    if (w.lightningWarnTimer > 0) sawWarn = true;
  }
  assert.ok(sawWarn, 'Tornado timer must never starve Lightning in Double Disaster');
});

test('Natural Disaster Overhaul: full 4-stage lifecycle and Low Gravity / Turbo Speed events', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  loadMap(w, MODE_DISASTER, undefined, 1);
  w.disasterEvent = EVENT_LOW_GRAVITY;
  w.roundTimer = 0.05;

  // Intermission -> Grace
  stepRoundLogic(w, 0.1);
  assert.equal(w.roundPhase, 'active');
  assert.equal(w.disasterPhase, DISASTER_PHASE_GRACE);
  assert.equal(w.gravity, GRAVITY, 'Low Gravity should wait until disasterPhase === ACTIVE');

  // Grace -> Active
  w.disasterGraceTimer = 0.05;
  stepRoundLogic(w, 0.1);
  assert.equal(w.disasterPhase, DISASTER_PHASE_ACTIVE);
  assert.equal(w.gravity, 27.0, 'Low Gravity must activate with gravity=27.0');

  // Active -> Recap (both players survive -> both get wins!)
  w.roundTimer = 0.05;
  stepRoundLogic(w, 0.1);
  assert.equal(w.roundPhase, 'ended');
  assert.equal(w.disasterPhase, DISASTER_PHASE_RECAP);
  assert.equal(w.pWins[0], 1);
  assert.equal(w.pWins[1], 1);
  assert.equal(w.gravity, GRAVITY, 'Gravity must reset after round ends');

  // Recap -> returns MODE_DISASTER (stays in mode)
  w.roundTimer = 0.05;
  const next = stepRoundLogic(w, 0.1);
  assert.equal(next, MODE_DISASTER);
});

test('Natural Disaster Overhaul: ZERO spawn overlaps, climbable trusses (>14 studs), and valid Blizzard shelters across all 5 maps', () => {
  const w = new WorldState();
  for (let i = 0; i < 8; i++) w.pConnected[i] = 1;

  for (let mapId = 0; mapId < DISASTER_MAP_COUNT; mapId++) {
    loadMap(w, MODE_DISASTER, DISASTER_METEOR, mapId);

    // 1. Check all 8 player spawns for zero solid-brick intersection
    for (let slot = 0; slot < 8; slot++) {
      w.spawnPlayerAtMapSpawn(slot);
      const px = w.pPosX[slot], py = w.pPosY[slot], pz = w.pPosZ[slot];
      for (let b = 0; b < w.brickCount; b++) {
        if (!w.bActive[b] || !(w.bFlags[b] & BF_SOLID)) continue;
        const overlap =
          px + PLAYER_HALF_W > w.bPosX[b] - w.bHalfX[b] &&
          px - PLAYER_HALF_W < w.bPosX[b] + w.bHalfX[b] &&
          pz + PLAYER_HALF_W > w.bPosZ[b] - w.bHalfZ[b] &&
          pz - PLAYER_HALF_W < w.bPosZ[b] + w.bHalfZ[b] &&
          py + PLAYER_HEIGHT > w.bPosY[b] - w.bHalfY[b] &&
          py < w.bPosY[b] + w.bHalfY[b];
        assert.equal(overlap, false, `Map ${mapId} slot ${slot} at (${px.toFixed(1)},${py.toFixed(1)},${pz.toFixed(1)}) overlaps brick #${b}`);
      }
    }

    // 2. Verify at least one truss on every map lets a player climb above y >= 14 (above Acid 12.5 & Tsunami 12.0)
    let maxReached = 0;
    for (let b = 0; b < w.brickCount; b++) {
      if (!w.bActive[b] || !(w.bFlags[b] & BF_TRUSS)) continue;
      w.pPosX[0] = w.bPosX[b];
      w.pPosY[0] = 1.5;
      w.pPosZ[0] = w.bPosZ[b];
      w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
      w.inMoveX[0] = 0; w.inMoveZ[0] = 0;
      w.inButtons[0] = BTN_JUMP;
      for (let t = 0; t < 120; t++) {
        stepWorld(w, 1 / 30, undefined, true); // isClient=true so meteors don't interfere with climb check
        if (w.pPosY[0] > maxReached) maxReached = w.pPosY[0];
      }
    }
    assert.ok(maxReached >= 14.0, `Map ${mapId} (${DISASTER_MAPS[mapId].name}) max truss climb height was only ${maxReached.toFixed(2)} (< 14.0)`);

    // 3. Verify every shelter waypoint in DISASTER_MAPS protects from Blizzard (no cold damage)
    loadMap(w, MODE_DISASTER, DISASTER_BLIZZARD, mapId);
    for (const [sx, sz] of DISASTER_MAPS[mapId].shelters) {
      w.pPosX[0] = sx; w.pPosY[0] = 1.6; w.pPosZ[0] = sz;
      w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
      w.pHp[0] = 100; w.inButtons[0] = 0; w.inMoveX[0] = 0; w.inMoveZ[0] = 0;
      for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30);
      assert.equal(w.pHp[0], 100, `Map ${mapId} shelter (${sx},${sz}) failed to protect from Blizzard (hp=${w.pHp[0]})`);
    }
  }
});

test('Natural Disaster Overhaul: client prediction (isClient=true) never runs authoritative destructive disasters', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadMap(w, MODE_DISASTER, DISASTER_INFERNO, 0);
  for (let t = 0; t < 45; t++) stepWorld(w, 1 / 30, undefined, true);
  let burning = 0;
  for (let b = 0; b < w.brickCount; b++) if (w.bFlags[b] & BF_BURNING) burning++;
  assert.equal(burning, 0, 'Client prediction must not locally ignite or destroy bricks');
});


test('Engine Upgrade: Wedge ramps allow smooth walking UP in all 4 rotY orientations and block back wall', () => {
  for (let rotY = 0; rotY < 4; rotY++) {
    const w = new WorldState();
    w.pConnected[0] = 1;
    // Floor + wedge ramp centered at (0, 2, 0), height 4 (y in [0, 4]), run 8 along local Z, width 6 along local X
    w.addBrick(0, -1, 0, 60, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addWedge(0, 2, 0, 6, 4, 8, 0.8, 0.8, 0.8, rotY, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    // Direction of climb: rotY=0 -> +Z, 1 -> +X, 2 -> -Z, 3 -> -X
    const dirs: Array<[number, number]> = [[0, 1], [1, 0], [0, -1], [-1, 0]];
    const [dx, dz] = dirs[rotY];

    // Place player right before low edge and walk up without jumping
    w.pAlive[0] = 1;
    w.pPosX[0] = -dx * 5.2;
    w.pPosY[0] = 0.05;
    w.pPosZ[0] = -dz * 5.2;
    w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
    w.inMoveX[0] = dx;
    w.inMoveZ[0] = dz;
    w.inButtons[0] = 0;

    let maxY = 0;
    for (let t = 0; t < 26; t++) {
      stepWorld(w, 1 / 30);
      if (w.pPosY[0] > maxY) maxY = w.pPosY[0];
    }
    assert.ok(maxY >= 3.2, `rotY=${rotY}: expected player to climb smoothly up ramp without jumping, got maxY=${maxY.toFixed(2)}`);

    // Now test approaching the tall vertical back wall from behind — should be blocked, not teleported onto top!
    w.pPosX[0] = dx * 5.5;
    w.pPosY[0] = 0.05;
    w.pPosZ[0] = dz * 5.5;
    w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
    w.inMoveX[0] = -dx;
    w.inMoveZ[0] = -dz;
    for (let t = 0; t < 15; t++) stepWorld(w, 1 / 30);
    assert.ok(w.pPosY[0] < 1.0, `rotY=${rotY}: back vertical wall must block climbing from behind (got y=${w.pPosY[0].toFixed(2)})`);
  }
});

test('Engine Upgrade: 90-degree rotated box uses swapped world half-extents for collision & spatial grid', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  // Long wall sx=12, sy=6, sz=2 rotated 90 deg -> world halfX=1, world halfZ=6!
  const wall = w.addBrick(0, 3, 0, 12, 6, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID);
  w.setBrickRotation(wall, 1);
  w.rebuildSpatialGrid();

  assert.equal(w.brickWorldHalfX(wall), 1);
  assert.equal(w.brickWorldHalfZ(wall), 6);

  // Walking at z=4.5 across x=0 must hit the rotated wall (since world halfZ=6)
  w.pAlive[0] = 1;
  w.pPosX[0] = -3.0; w.pPosY[0] = 0.05; w.pPosZ[0] = 4.5;
  w.inMoveX[0] = 1; w.inMoveZ[0] = 0;
  for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
  assert.ok(w.pPosX[0] < -1.0, `Rotated wall should block player at z=4.5 (got x=${w.pPosX[0].toFixed(2)})`);
});

test('Engine Upgrade: Fall damage & Falling Debris impact damage respect thresholds, cooldown, and Lobby immunity', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadMap(w, MODE_DISASTER, 1, 0); // Active disaster phase -> fall & debris damage enabled
  assert.equal(w.fallDamageEnabled, true);
  assert.equal(w.debrisDamageEnabled, true);

  // 1. High-velocity landing deals fall damage (capped <= 85) and emits SFX_FALL_THUD
  let thuds = 0;
  w.pPosX[0] = 0; w.pPosY[0] = 4.0; w.pPosZ[0] = -20;
  w.pVelY[0] = -64; // > 46 studs/s threshold
  w.pGrounded[0] = 0;
  w.pHp[0] = 100;
  for (let t = 0; t < 10 && !w.pGrounded[0]; t++) {
    stepWorld(w, 1 / 30, { onSfx: (id) => { if (id === SFX_FALL_THUD) thuds++; } });
  }
  assert.ok(w.pHp[0] < 100 && w.pHp[0] >= 15, `Expected fall damage in (0, 85], got hp=${w.pHp[0]}`);
  assert.ok(thuds >= 1, 'Expected SFX_FALL_THUD on hard landing');

  // 2. Fast large falling debris damages player once per 0.6s cooldown
  w.pPosX[0] = 0; w.pPosY[0] = 1.0; w.pPosZ[0] = -20;
  w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
  w.pHp[0] = 100;
  w.pDebrisHitCooldown[0] = 0;
  w.spawnDebris(0, 4.0, -20, 0, -24, 0, 1.2, 1.0, 1.2, 0.8, 0.3, 0.2, MAT_STUDDED, 5.0);
  for (let t = 0; t < 5; t++) stepWorld(w, 1 / 30);
  assert.equal(w.pHp[0], 84, 'Large fast falling debris must deal 16 HP damage');

  // 3. Lobby players are completely immune to fall damage & debris damage
  w.spawnPlayerAtLobby(0);
  w.pHp[0] = 100;
  w.pPosY[0] += 3.0;
  w.pVelY[0] = -65;
  w.pGrounded[0] = 0;
  for (let t = 0; t < 10; t++) stepWorld(w, 1 / 30);
  assert.equal(w.pHp[0], 100, 'Lobby player must be immune to fall damage');
});

test('Engine Upgrade: ProximityPrompt [E] triggers on rising edge only and Atmosphere presets lerp cleanly', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const kiosk = w.addBrick(3, 2, 0, 2, 3, 2, 0.2, 0.8, 1.0, MAT_STUDDED, BF_SOLID);
  w.setBrickTag(kiosk, 'test_kiosk');
  w.setBrickPrompt(kiosk, 'Activate Terminal');
  w.rebuildSpatialGrid();

  assert.ok((w.bFlags[kiosk] & BF_INTERACT) !== 0);
  assert.equal(w.getBrickPrompt(kiosk), 'Activate Terminal');
  assert.equal(w.findNearestPromptBrick(0, 2, 0, 9.0), kiosk);

  w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 0.05; w.pPosZ[0] = 0;
  let interactCalls = 0;
  let interactSfx = 0;
  w.inButtons[0] = BTN_INTERACT;
  // Hold BTN_INTERACT for 5 ticks — must trigger ONCE (rising edge only)
  for (let t = 0; t < 5; t++) {
    stepWorld(w, 1 / 30, {
      onBrickInteract: (_slot, b) => { if (b === kiosk) interactCalls++; },
      onSfx: (id) => { if (id === SFX_INTERACT) interactSfx++; },
    });
  }
  assert.equal(interactCalls, 1, 'ProximityPrompt must fire once on rising edge');
  assert.equal(interactSfx, 1, 'ProximityPrompt must emit SFX_INTERACT');

  // Atmosphere resolution & lerp
  w.atmospherePreset = 'night';
  assert.equal(resolveAtmospherePresetName(w), 'night');
  const atmos = cloneAtmosphere(ATMOSPHERE_PRESETS.day);
  lerpAtmosphereInPlace(atmos, ATMOSPHERE_PRESETS.night, 0.5, 0.8);
  assert.ok(atmos.ambientTint < ATMOSPHERE_PRESETS.day.ambientTint && atmos.ambientTint > ATMOSPHERE_PRESETS.night.ambientTint);
  assert.equal(atmos.flashBoost, 0.8);

  // Packed brick round-trip preserves shape, rotY, and prompt
  const packed = packBricks([
    { x: 1, y: 2, z: 3, sx: 4, sy: 4, sz: 6, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE, rotY: 3, tag: 'ramp1', prompt: 'Inspect Ramp' },
  ]);
  const unpacked = unpackBricks(packed);
  assert.equal(unpacked.length, 1);
  assert.equal(unpacked[0].shape, SHAPE_WEDGE);
  assert.equal(unpacked[0].rotY, 3);
  assert.equal(unpacked[0].prompt, 'Inspect Ramp');
  loadCustomPlace(w, unpacked, [1]);
  assert.equal(w.bShape[0], SHAPE_WEDGE);
  assert.equal(w.bRotY[0], 3);
  assert.equal(w.getBrickPrompt(0), 'Inspect Ramp');
});


test('Engine Upgrade Regressions: Jumping on wedge, walking DOWN wedge, client prediction immunity, and surface-distance prompt', () => {
  // 1. P0-1: Jumping on the middle of a wedge must lift the player UP, never teleport under the floor!
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.addBrick(0, -1, 0, 60, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  w.addWedge(0, 2, 0, 6, 4, 8, 0.8, 0.8, 0.8, 0, MAT_STUDDED, BF_SOLID);
  w.rebuildSpatialGrid();

  w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2.05; w.pPosZ[0] = 0;
  w.pGrounded[0] = 1;
  w.pVelY[0] = 0;
  w.inButtons[0] = BTN_JUMP;
  stepWorld(w, 1 / 30);
  assert.ok(w.pPosY[0] > 2.4, `P0-1: Jumping on wedge must move player upward, got y=${w.pPosY[0].toFixed(3)}`);
  assert.ok(w.pVelY[0] > 15, `P0-1: Jumping on wedge must keep upward velocity, got velY=${w.pVelY[0].toFixed(2)}`);

  // 1b. P0-Round2: Jumping WHILE running uphill on a wedge must never horizontally eject the player!
  w.pPosX[0] = 0; w.pPosY[0] = 2.01; w.pPosZ[0] = 0;
  w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
  w.pGrounded[0] = 1;
  w.inMoveX[0] = 0; w.inMoveZ[0] = 1;
  w.inButtons[0] = BTN_JUMP;
  stepWorld(w, 1 / 30);
  assert.ok(Math.abs(w.pPosZ[0]) < 1.2, `P0-R2: Uphill wedge jump must not eject player horizontally, got z=${w.pPosZ[0].toFixed(3)}`);
  assert.ok(w.pPosY[0] > 2.4, `P0-R2: Uphill wedge jump must lift player cleanly, got y=${w.pPosY[0].toFixed(3)}`);

  // 2. P1-1: Walking DOWN a wedge stays grounded smoothly without bouncing
  w.pPosX[0] = 0; w.pPosY[0] = 3.55; w.pPosZ[0] = 3.0;
  w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
  w.pGrounded[0] = 1;
  w.inMoveX[0] = 0; w.inMoveZ[0] = -1;
  w.inButtons[0] = 0;
  let groundedTicks = 0;
  for (let t = 0; t < 10; t++) {
    stepWorld(w, 1 / 30);
    if (w.pGrounded[0]) groundedTicks++;
  }
  assert.ok(groundedTicks >= 8, `P1-1: Walking down wedge must stay grounded (>=8/10 ticks), got ${groundedTicks}/10`);

  // 3. P1-2: Client-side prediction (isClient=true) never applies authoritative fall or debris damage
  const w2 = new WorldState();
  w2.pConnected[0] = 1;
  loadMap(w2, MODE_DISASTER, 1, 0);
  w2.pPosX[0] = 0; w2.pPosY[0] = 4.0; w2.pPosZ[0] = -20;
  w2.pVelY[0] = -64;
  w2.pGrounded[0] = 0;
  w2.pHp[0] = 100;
  for (let t = 0; t < 10; t++) stepWorld(w2, 1 / 30, undefined, true);
  assert.equal(w2.pHp[0], 100, 'P1-2: Client prediction must never apply fall damage');
  w2.spawnDebris(0, 4.0, -20, 0, -24, 0, 1.2, 1.0, 1.2, 0.8, 0.3, 0.2, MAT_STUDDED, 5.0);
  for (let t = 0; t < 5; t++) stepWorld(w2, 1 / 30, undefined, true);
  assert.equal(w2.pHp[0], 100, 'P1-2: Client prediction must never apply debris impact damage');

  // 4. P2-7: findNearestPromptBrick uses brick AABB surface distance (not center)
  const w3 = new WorldState();
  const wideDoor = w3.addBrick(0, 3, 0, 26, 6, 2, 0.4, 0.4, 0.4, MAT_STUDDED, BF_SOLID);
  w3.setBrickPrompt(wideDoor, 'Open Gate');
  w3.rebuildSpatialGrid();
  // Player at x=15 (2 studs from surface, 15 studs from center > 9.0) must still detect prompt!
  assert.equal(w3.findNearestPromptBrick(15, 2, 0, 9.0), wideDoor, 'P2-7: Large brick prompt must be detectable near its surface');
});


// --- Phase 1 Engine Stabilization & Structural Bug Tests ---

import { BlockScriptRuntime } from './scriptRuntime';
import { encodeSnapshotPacket, applySnapshotPacket } from './netcode';

test('Phase 1.1: 2,000+ large bricks never overflow spatial grid & decorative bricks are skipped', () => {
  const w = new WorldState();
  w.resetPools();
  // Add 1,000 purely decorative (flags=0, no tag) bricks
  for (let i = 0; i < 1000; i++) {
    w.addBrick(i * 2, 10, 0, 2, 2, 2, 1, 1, 1, 0, 0, 0.5);
  }
  // Add 2,100 large solid bricks (each spans > 24 small cells at 8-stud grid!)
  const firstLarge = w.brickCount;
  for (let i = 0; i < 2100; i++) {
    const gx = (i % 50) * 40;
    const gz = Math.floor(i / 50) * 40;
    w.addBrick(gx, 0, gz, 36, 4, 36, 0.5, 0.5, 0.5, 0, BF_SOLID);
  }
  w.rebuildSpatialGrid();

  // Verify the 2,099th large brick (way past old LARGE_BRICK_CAP=512!) is found by querySpatialAABB
  const lastIdx = firstLarge + 2099;
  const lx = w.bPosX[lastIdx];
  const lz = w.bPosZ[lastIdx];
  const hits = w.querySpatialAABB(lx - 1, -2, lz - 1, lx + 1, 2, lz + 1);
  let foundLast = false;
  for (let i = 0; i < hits; i++) {
    if (w.queryOut[i] === lastIdx) foundLast = true;
  }
  assert.equal(foundLast, true, '2,100th large brick must still have collision');

  // Verify decorative bricks (flags=0, no tag) are NOT returned by spatial query
  const decHits = w.querySpatialAABB(-1, 8, -1, 5, 12, 1);
  for (let i = 0; i < decHits; i++) {
    assert.ok(w.queryOut[i] >= firstLarge, 'purely decorative brick should not be in spatial grid');
  }
});

test('Phase 1.2: loadCustomPlace respects movePhase=0 sync and empty tools=[]', () => {
  const w = new WorldState();
  loadCustomPlace(
    w,
    [
      { x: 0, y: 2, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 0, mat: 0, flags: BF_SOLID, moveAxis: 1, moveAmp: 8, moveFreq: 2, movePhase: 0 },
      { x: 0, y: 3, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 1, mat: 0, flags: BF_SOLID, moveAxis: 1, moveAmp: 8, moveFreq: 2, movePhase: 0 },
    ],
    []
  );
  assert.deepEqual(w.customTools, [], 'tools: [] must stay empty');
  assert.equal(w.bMovePhase[0], 0);
  assert.equal(w.bMovePhase[1], 0);
  stepWorld(w, 1 / 30);
  assert.equal(w.bPosX[0], w.bPosX[1], 'multi-brick moving group with movePhase=0 must stay synchronized');
});

test('Phase 1.3 & 1.4: tagToBricks incremental grid update, color/alpha netcode delta, pvar, ui_sound_at_tag, and back-to-front transp sort', () => {
  const host = new WorldState();
  host.resetPools();
  const b0 = host.addBrick(0, 0, 0, 4, 2, 4, 1, 1, 1, 0, BF_SOLID, 1.0);
  host.setBrickTag(b0, 'door');
  const b1 = host.addBrick(30, 5, -10, 2, 2, 2, 1, 1, 1, 0, BF_SOLID, 1.0);
  host.setBrickTag(b1, 'bell');
  host.rebuildSpatialGrid();

  // Client mirror
  const client = new WorldState();
  client.resetPools();
  client.addBrick(0, 0, 0, 4, 2, 4, 1, 1, 1, 0, BF_SOLID, 1.0);
  client.addBrick(30, 5, -10, 2, 2, 2, 1, 1, 1, 0, BF_SOLID, 1.0);

  let lastSfxPos: [number, number, number] | null = null;
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
  });
  rt.loadScripts([
    {
      id: 's1',
      name: 'test',
      enabled: true,
      stacks: [
        [
          { id: 'e1', op: 'ev_game_start', fields: {} },
          { id: 'm1', op: 'w_move_bricks', fields: { tag: 'door', dx: 12, dy: 0, dz: 0 } },
          { id: 'c1', op: 'w_set_color', fields: { tag: 'door', colorIdx: 2 } },
          { id: 'a1', op: 'w_set_alpha', fields: { tag: 'door', alpha: 0.5 } },
          { id: 'p1', op: 'pvar_set', fields: { name: 'keys', val: 3 } },
          { id: 'u1', op: 'ui_sound_at_tag', fields: { tag: 'bell', sound: 'Chime' } },
        ],
      ],
    },
  ]);
  rt.triggerGameStart();
  rt.tick(host, 1 / 30, {
    onSfx: (_id, x, y, z) => { lastSfxPos = [x, y, z]; },
  });

  // Incremental grid update found moved brick at x=12
  assert.equal(host.bPosX[b0], 12);
  const hits = host.querySpatialAABB(11, -1, -1, 13, 1, 1);
  let foundMoved = false;
  for (let i = 0; i < hits; i++) if (host.queryOut[i] === b0) foundMoved = true;
  assert.equal(foundMoved, true);

  // ui_sound_at_tag played at bell's world coordinates (30, 5, -10)
  assert.deepEqual(lastSfxPos, [30, 5, -10]);

  // Color & alpha delta replicate through binary snapshot
  const snap = encodeSnapshotPacket(host, 1);
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);
  assert.ok(Math.abs(client.bAlpha[0] - 0.5) < 0.02, 'alpha delta must replicate');
  assert.ok(Math.abs(client.bColR[0] - host.bColR[0]) < 0.02, 'color delta must replicate');

  // Back-to-front transparent sort places farthest brick first
  const tw = new WorldState();
  tw.resetPools();
  tw.addBrick(0, 0, -5, 2, 2, 2, 1, 0, 0, 0, BF_SOLID, 0.4);   // near (dist 5)
  tw.addBrick(0, 0, -30, 2, 2, 2, 0, 1, 0, 0, BF_SOLID, 0.4);  // far (dist 30)
  tw.addBrick(0, 0, -15, 2, 2, 2, 0, 0, 1, 0, BF_SOLID, 0.4);  // mid (dist 15)
  const batches = new RenderBatches();
  batches.buildFromWorld(tw, -1, undefined, 0, 0, 0);
  assert.equal(batches.brickTranspCount, 3);
  assert.equal(batches.brickTransp[14], -30, 'farthest transparent brick must be drawn first');
  assert.equal(batches.brickTransp[INSTANCE_FLOATS + 14], -15);
  assert.equal(batches.brickTransp[2 * INSTANCE_FLOATS + 14], -5, 'nearest transparent brick must be drawn last');
});

test('CornerWedge mesh outward CCW winding + RenderBatches PROP_CORNER_WEDGE and 16 MAT_NEON point lights', () => {
  // 1. Verify buildCornerWedgeMesh has strictly outward CCW winding on every triangle
  const m = buildCornerWedgeMesh();
  assert.ok(m.indexCount >= 18, 'CornerWedge must have 6 triangles (18 indices)');
  for (let i = 0; i < m.indexCount; i += 3) {
    const i0 = m.indices[i] * 8;
    const i1 = m.indices[i + 1] * 8;
    const i2 = m.indices[i + 2] * 8;
    const ax = m.vertices[i1] - m.vertices[i0];
    const ay = m.vertices[i1 + 1] - m.vertices[i0 + 1];
    const az = m.vertices[i1 + 2] - m.vertices[i0 + 2];
    const bx = m.vertices[i2] - m.vertices[i0];
    const by = m.vertices[i2 + 1] - m.vertices[i0 + 1];
    const bz = m.vertices[i2 + 2] - m.vertices[i0 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const nx = m.vertices[i0 + 3];
    const ny = m.vertices[i0 + 4];
    const nz = m.vertices[i0 + 5];
    const dot = cx * nx + cy * ny + cz * nz;
    assert.ok(dot > 0, `CornerWedge triangle ${i / 3} winding must match outward normal (dot=${dot})`);
  }

  // 2. Verify SHAPE_CORNER_WEDGE routes to PROP_CORNER_WEDGE & MAT_NEON collects nearest 16 point lights
  const w = new WorldState();
  w.resetPools();
  const cw = w.addBrick(0, 2, 0, 4, 4, 4, 0.2, 0.8, 0.9, MAT_STUDDED, BF_SOLID);
  w.bShape[cw] = SHAPE_CORNER_WEDGE;
  // Add 20 neon lamps at increasing distances from camera (0, 10, 0)
  for (let k = 0; k < 20; k++) {
    w.addBrick(k * 5, 4, 0, 2, 2, 2, 0.1, 0.9, 1.0, MAT_NEON, BF_SOLID);
  }
  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1, undefined, 0, 10, 0);
  assert.equal(batches.propCount[PROP_CORNER_WEDGE], 1, 'SHAPE_CORNER_WEDGE must route to PROP_CORNER_WEDGE');
  assert.equal(batches.pointLightCount, MAX_POINT_LIGHTS, 'MAT_NEON point lights must cap at MAX_POINT_LIGHTS (16)');
  // Ensure the nearest lamp (x=0) is included and the farthest (x=95) was evicted
  let hasNear = false;
  let hasFar = false;
  for (let k = 0; k < batches.pointLightCount; k++) {
    const lx = batches.pointLightPos[k * 4];
    if (lx === 0) hasNear = true;
    if (lx === 95) hasFar = true;
  }
  assert.equal(hasNear, true, 'Nearest MAT_NEON light must be selected');
  assert.equal(hasFar, false, 'Farthest MAT_NEON light beyond 16 must be evicted');
});

import { mat4LookAt, mat4Perspective, mat4Ortho, mat4Multiply } from './math';

test('Shadow-caster preservation: off-screen opaque bricks inside lightViewProj are kept while distant/transparent ones are culled', () => {
  const w = new WorldState();
  w.resetPools();
  // Add >64 bricks so frustum culling activates
  for (let i = 0; i < 70; i++) {
    w.addBrick(0, 0, -20 - i * 0.5, 1, 1, 1, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  }
  // 1. Opaque tower BEHIND camera (z = +20, camera at (0,5,0) looking toward -Z), inside shadow frustum
  w.addBrick(0, 10, 20, 6, 20, 6, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID, 1.0);
  // 2. Transparent pane BEHIND camera (z = +20) — does not cast shadows, must be culled
  w.addBrick(0, 10, 20, 6, 10, 1, 0.2, 0.6, 0.9, MAT_STUDDED, BF_SOLID, 0.4);
  // 3. Distant opaque brick far outside both camera AND shadow frustum (z = +400) — must be culled
  w.addBrick(0, 10, 400, 6, 20, 6, 0.2, 0.8, 0.2, MAT_STUDDED, BF_SOLID, 1.0);

  const view = new Float32Array(16);
  const proj = new Float32Array(16);
  const vp = new Float32Array(16);
  mat4LookAt(view, 0, 5, 0, 0, 5, -20, 0, 1, 0);
  mat4Perspective(proj, (65 * Math.PI) / 180, 16 / 9, 0.35, 520, true);
  mat4Multiply(vp, proj, view);

  const lView = new Float32Array(16);
  const lProj = new Float32Array(16);
  const lvp = new Float32Array(16);
  mat4LookAt(lView, 55, 95, 50, 0, 5, 0, 0, 1, 0);
  mat4Ortho(lProj, -80, 80, -80, 80, 5, 240, true);
  mat4Multiply(lvp, lProj, lView);

  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1, vp, 0, 5, 0, lvp);
  assert.equal(batches.brickOpaqueCount, 71, '70 visible bricks + 1 off-screen shadow-casting tower must be kept; distant brick culled');
  assert.equal(batches.brickTranspCount, 0, 'Off-screen transparent brick must be culled');
  assert.equal(batches.lastCulledCount, 2, 'Exactly 2 off-screen non-shadow-casting bricks must be culled');
});

test('Occlusion Teleport Fix: wide wall, tall falling wall, jump floor-seam, low-ceiling step-up, far plane & client vanishing guard', () => {
  // 1. Wide wall (40 studs along X): shallow Z overlap near x=5 must resolve along Z, NOT teleport sideways!
  const w1 = new WorldState();
  w1.pConnected[0] = 1;
  w1.addBrick(0, -1, 0, 80, 2, 80, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  w1.addBrick(0, 4, 0, 40, 8, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID);
  w1.rebuildSpatialGrid();
  w1.pAlive[0] = 1;
  w1.pPosX[0] = 5.0; w1.pPosY[0] = 0.05; w1.pPosZ[0] = 1.0 + PLAYER_HALF_W - 0.05;
  w1.pVelX[0] = 0; w1.pVelY[0] = 0; w1.pVelZ[0] = 0;
  w1.inMoveX[0] = 1; w1.inMoveZ[0] = 0;
  stepWorld(w1, 1 / 30);
  assert.ok(Math.abs(w1.pPosX[0] - 5.0) < 0.5, `Wide wall overlap must NOT teleport sideways (got x=${w1.pPosX[0]})`);
  assert.ok(w1.pPosZ[0] >= 1.0 + PLAYER_HALF_W, `Wide wall overlap must push out cleanly along Z (got z=${w1.pPosZ[0]})`);

  // 2. Tall wall while falling: side X overlap at y=2 must push out sideways, NOT teleport onto roof y=30!
  const w2 = new WorldState();
  w2.pConnected[0] = 1;
  w2.addBrick(0, 15, 0, 4, 30, 4, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID);
  w2.rebuildSpatialGrid();
  w2.pAlive[0] = 1;
  w2.pPosX[0] = -2.0 - PLAYER_HALF_W + 0.05; w2.pPosY[0] = 2.0; w2.pPosZ[0] = 0;
  w2.pVelX[0] = 0; w2.pVelY[0] = -8; w2.pVelZ[0] = 0;
  w2.pGrounded[0] = 0;
  stepWorld(w2, 1 / 30);
  assert.ok(w2.pPosY[0] < 4.0, `Tall wall side overlap while falling must NOT roof-teleport (got y=${w2.pPosY[0]})`);
  assert.ok(w2.pPosX[0] <= -2.0 - PLAYER_HALF_W + 0.01, `Tall wall side overlap must push out along X (got x=${w2.pPosX[0]})`);

  // 3. Jump from floor seam: upward velocity while overlapping floor top must NOT teleport beneath floor!
  const w3 = new WorldState();
  w3.pConnected[0] = 1;
  w3.addBrick(0, 0, 0, 20, 2, 20, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  w3.rebuildSpatialGrid();
  w3.pAlive[0] = 1;
  w3.pPosX[0] = 0; w3.pPosY[0] = 0.96; w3.pPosZ[0] = 0;
  w3.pVelY[0] = 24;
  w3.pGrounded[0] = 0;
  stepWorld(w3, 1 / 30);
  assert.ok(w3.pPosY[0] > 0.9, `Jumping near floor top must never void-teleport underneath (got y=${w3.pPosY[0]})`);

  // 4. Low ceiling step-up headroom check: step height 1.0 under ceiling gap 4.4 (< PLAYER_HEIGHT) must block cleanly!
  const w4 = new WorldState();
  w4.pConnected[0] = 1;
  w4.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  w4.addBrick(3, 0.5, 0, 4, 1, 4, 0.8, 0.6, 0.2, MAT_STUDDED, BF_SOLID); // top at y=1.0
  w4.addBrick(3, 6.4, 0, 4, 2, 4, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID); // bot at y=5.4, headroom above step = 4.4 < 5.0
  w4.rebuildSpatialGrid();
  w4.pAlive[0] = 1;
  w4.pPosX[0] = 0.0; w4.pPosY[0] = 0.02; w4.pPosZ[0] = 0;
  w4.pGrounded[0] = 1;
  w4.inMoveX[0] = 1;
  for (let t = 0; t < 10; t++) stepWorld(w4, 1 / 30);
  assert.ok(w4.pPosY[0] < 0.5, `Step-up under low ceiling must be blocked cleanly (got y=${w4.pPosY[0]})`);

  // 5. Large-map far plane (1800) preserves bricks at z=-800 without clipping
  const w5 = new WorldState();
  w5.resetPools();
  for (let i = 0; i < 66; i++) {
    w5.addBrick(0, 0, -20 - i, 1, 1, 1, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  }
  w5.addBrick(0, 10, -800, 12, 20, 12, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID);
  const view5 = new Float32Array(16);
  const proj5 = new Float32Array(16);
  const vp5 = new Float32Array(16);
  mat4LookAt(view5, 0, 5, 0, 0, 5, -20, 0, 1, 0);
  mat4Perspective(proj5, (65 * Math.PI) / 180, 16 / 9, 0.4, 1800, true);
  mat4Multiply(vp5, proj5, view5);
  const batches5 = new RenderBatches();
  batches5.buildFromWorld(w5, -1, vp5, 0, 5, 0);
  assert.equal(batches5.brickOpaqueCount, 67, 'Far plane 1800 must render distant bricks at z=-800');

  // 6. Client prediction (isClient=true) never deactivates BF_VANISHING bricks locally
  const w6 = new WorldState();
  w6.resetPools();
  const vb = w6.addBrick(0, 0, 0, 4, 1, 4, 0.4, 0.8, 1.0, MAT_NEON, BF_SOLID | BF_VANISHING);
  w6.bTimer[vb] = 0.01;
  stepWorld(w6, 1 / 30, undefined, true);
  assert.equal(w6.bActive[vb], 1, 'isClient=true must keep BF_VANISHING brick active until server snapshot');
  w6.bTimer[vb] = 0.01;
  stepWorld(w6, 1 / 30, undefined, false);
  assert.equal(w6.bActive[vb], 0, 'Authoritative server/solo must deactivate expired BF_VANISHING brick');
});

test('60k brick limit: MAX_STUDIO_BRICKS, MAX_BRICKS Uint16 boundary, and spatial grid capacity', () => {
  assert.equal(MAX_STUDIO_BRICKS, 60_000, 'MAX_STUDIO_BRICKS must be 60,000');
  assert.equal(MAX_BRICKS, 65_535, 'MAX_BRICKS must be 65,535 (Uint16 ceiling)');

  const w = new WorldState();
  w.resetPools();
  // Insert 60,000 normal-sized solid bricks on a 3D grid (each spans 1-2 small grid cells)
  for (let i = 0; i < 60_000; i++) {
    const gx = (i % 100) * 6;
    const gz = (Math.floor(i / 100) % 100) * 6;
    const gy = Math.floor(i / 10_000) * 6;
    const idx = w.addBrick(gx, gy, gz, 4, 2, 4, 0.7, 0.7, 0.7, MAT_STUDDED, BF_SOLID);
    assert.equal(idx, i, `Expected brick index ${i}`);
  }
  w.rebuildSpatialGrid();
  assert.equal(w.brickCount, 60_000);
  assert.equal((w as unknown as { largeBricks: number[] }).largeBricks.length, 0, '60k normal bricks must not overflow spatial hash grid into largeBricks[]');

  // Fill up to Uint16 boundary (index 65534 = MAX_BRICKS - 1) and verify dirty tracking + cap
  for (let i = 60_000; i < MAX_BRICKS; i++) {
    const idx = w.addBrick(0, i * 2, 0, 1, 1, 1, 0.5, 0.5, 0.5, MAT_STUDDED, 0);
    assert.equal(idx, i);
  }
  const lastIdx = MAX_BRICKS - 1;
  assert.equal(lastIdx, 65_534);
  w.markBrickChanged(lastIdx);
  assert.equal(w.bDirtyList[w.bDirtyCount - 1], 65_534, 'Uint16 dirty list must preserve index 65534');
  assert.equal(w.bChangedList[w.bChangedCount - 1], 65_534, 'Uint16 changed list must preserve index 65534');
  w.pStandingBrick[0] = 40_000;
  assert.equal(w.pStandingBrick[0], 40_000, 'pStandingBrick must not overflow Int16 at brick index >= 32768');
  assert.equal(w.addBrick(0, 0, 0, 1, 1, 1, 0.5, 0.5, 0.5, MAT_STUDDED, 0), -1, 'Exceeding MAX_BRICKS must return -1');
});

test('60k render batches: buildFromWorld emits all 60,000 opaque bricks without truncation', () => {
  const w = new WorldState();
  w.resetPools();
  for (let i = 0; i < 60_000; i++) {
    w.addBrick((i % 200) * 2, Math.floor(i / 200) * 2, 0, 1, 1, 1, 0.6, 0.7, 0.8, MAT_STUDDED, BF_SOLID);
  }
  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1);
  assert.equal(batches.brickOpaqueCount, 60_000, 'RenderBatches must hold all 60,000 opaque bricks without truncation');
});

test('NPC param encode/decode round-trips Studio spawner config', () => {
  const cfg = decodeNpcParam(encodeNpcParam(NPC_ENEMY, 300, 25, 14));
  assert.deepEqual(cfg, { mode: NPC_ENEMY, hp: 300, damage: 25, speed: 14 });
  const max = encodeNpcParam(2, 9999, 9999, 99);
  assert.ok(max > 0 && max <= 0x7fff, 'Packed param must fit a positive Int16');
  assert.deepEqual(decodeNpcParam(max), { mode: 2, hp: 800, damage: 155, speed: 18 });
});

test('NPC Spawner: enemy humanoid chases + hits player, sword KOs it, it respawns at home', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadCustomPlace(w, [
    { x: 0, y: -1, z: 0, sx: 80, sy: 2, sz: 80, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 0, y: 2.5, z: 12, sx: 2, sy: 5, sz: 2, colorIdx: 3, mat: MAT_NEON, flags: BF_NPC_SPAWN, param: encodeNpcParam(NPC_ENEMY, 50, 10, 12) },
  ], [1]);
  assert.equal(w.npcCount, 1, 'Spawner must create one NPC');
  assert.equal(w.brickCount, 1, 'Spawner marker must not be built as a brick in play');
  assert.equal(w.nPosY[0], 0, 'NPC feet start at the spawner base');

  w.pAlive[0] = 1; w.pHp[0] = 100; w.pMaxHp[0] = 100;
  w.pPosX[0] = 0; w.pPosY[0] = 0; w.pPosZ[0] = 0; w.pVelX[0] = 0; w.pVelZ[0] = 0;
  for (let t = 0; t < 90; t++) {
    w.pPosX[0] = 0; w.pPosZ[0] = 0; // hold player in place
    stepWorld(w, 1 / 30);
  }
  assert.ok(w.nPosZ[0] < 6, `Enemy NPC must chase the player (z=${w.nPosZ[0].toFixed(2)})`);
  assert.ok(Math.abs(w.nPosY[0]) < 0.1, 'NPC must stand on the baseplate, not fall through');
  assert.ok(w.pHp[0] < 100 || !w.pAlive[0], 'Enemy NPC must damage the player');

  // Sword KO: face the NPC and swing until it dies
  w.pAlive[0] = 1; w.pHp[0] = 100; w.pToolSlot[0] = 1;
  for (let k = 0; k < 6 && w.nHp[0] > 0; k++) {
    w.pPosX[0] = w.nPosX[0]; w.pPosZ[0] = w.nPosZ[0] - 2.0; w.pPosY[0] = w.nPosY[0];
    w.pYaw[0] = 0; w.pCooldown[0] = 0;
    w.usePlayerTool(0, false);
  }
  assert.equal(w.nHp[0], 0, 'Sword hits must KO a 50 HP NPC');
  for (let t = 0; t < 30 * 6; t++) stepWorld(w, 1 / 30);
  assert.equal(w.nHp[0], 50, 'NPC must respawn with full HP');
});

test('Idle NPC never moves toward players', () => {
  const w = new WorldState();
  w.pConnected[0] = 1;
  loadCustomPlace(w, [
    { x: 0, y: -1, z: 0, sx: 80, sy: 2, sz: 80, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 0, y: 2.5, z: 6, sx: 2, sy: 5, sz: 2, colorIdx: 3, mat: MAT_NEON, flags: BF_NPC_SPAWN, param: encodeNpcParam(NPC_IDLE, 100, 0, 12) },
  ], [1]);
  w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 0; w.pPosZ[0] = 0;
  for (let t = 0; t < 60; t++) stepWorld(w, 1 / 30);
  assert.ok(Math.abs(w.nPosZ[0] - 6) < 0.01, 'Idle NPC stays at its spawner');
  assert.ok(Math.abs(w.nYaw[0]) > 3, 'Idle NPC turns to face a nearby player');
});

test('NPC spawner before jointed bricks keeps joint indices pointing at the right bricks', () => {
  const w = new WorldState();
  loadCustomPlace(w, [
    { x: 0, y: 2.5, z: 0, sx: 2, sy: 5, sz: 2, colorIdx: 3, mat: MAT_NEON, flags: BF_NPC_SPAWN },
    { x: 10, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 14, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
  ], [1], -28, [{ type: 'weld', brickA: 1, brickB: 2 }]);
  assert.equal(w.joints.length, 1);
  assert.equal(w.joints[0].brickA, 0, "Saved index 1 must map to world brick 0");
  assert.equal(w.joints[0].brickB, 1, "Saved index 2 must map to world brick 1");
});

test('Track B (#3): raycastBricks spatial grid DDA matches linear scan across small, large, rotated, clickable, and runtime-spawned bricks', () => {
  const w = new WorldState();
  w.resetPools();

  // Reference linear scan matching original raycastBricks semantics
  const linearRaycast = (
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist = 400,
    solidOrClickable = false
  ) => {
    const invX = dx !== 0 ? 1 / dx : 1e9;
    const invY = dy !== 0 ? 1 / dy : 1e9;
    const invZ = dz !== 0 ? 1 / dz : 1e9;
    const mask = solidOrClickable ? (BF_SOLID | BF_CLICKABLE) : BF_SOLID;
    let bestT = maxDist;
    let bestIdx = -1;
    let bnx = 0, bny = 1, bnz = 0;
    for (let i = 0; i < w.brickCount; i++) {
      if (!w.bActive[i] || !(w.bFlags[i] & mask)) continue;
      const whx = w.brickWorldHalfX(i);
      const hy = w.bHalfY[i];
      const whz = w.brickWorldHalfZ(i);
      const bx = w.bPosX[i], by = w.bPosY[i], bz = w.bPosZ[i];
      const t1 = (bx - whx - ox) * invX, t2 = (bx + whx - ox) * invX;
      const t3 = (by - hy - oy) * invY, t4 = (by + hy - oy) * invY;
      const t5 = (bz - whz - oz) * invZ, t6 = (bz + whz - oz) * invZ;
      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
      if (tmax < 0 || tmin > tmax || tmin <= 0 || tmin >= bestT) continue;
      bestT = tmin;
      bestIdx = i;
      const hx = ox + dx * tmin, hyP = oy + dy * tmin, hz = oz + dz * tmin;
      const rx = Math.abs((hx - bx) / Math.max(0.01, whx));
      const ry = Math.abs((hyP - by) / Math.max(0.01, hy));
      const rz = Math.abs((hz - bz) / Math.max(0.01, whz));
      if (ry >= rx && ry >= rz) { bnx = 0; bny = hyP > by ? 1 : -1; bnz = 0; }
      else if (rx >= rz) { bnx = hx > bx ? 1 : -1; bny = 0; bnz = 0; }
      else { bnx = 0; bny = 0; bnz = hz > bz ? 1 : -1; }
    }
    if (bestIdx < 0) return null;
    return {
      brickIdx: bestIdx,
      dist: bestT,
      hx: ox + dx * bestT,
      hy: oy + dy * bestT,
      hz: oz + dz * bestT,
      nx: bnx, ny: bny, nz: bnz,
    };
  };

  // Small bricks (Level 0: 8-stud grid)
  w.addBrick(10, 2, 0, 4, 4, 4, 1, 0, 0, MAT_STUDDED, BF_SOLID);
  w.addBrick(-12, 3, 6, 3, 6, 3, 0, 1, 0, MAT_STUDDED, BF_SOLID);
  // Rotated brick (swaps X/Z extents: 12x2x2 rotated 90deg -> 2x2x12)
  const rotIdx = w.addBrick(25, 2, 0, 12, 2, 2, 0, 0, 1, MAT_STUDDED, BF_SOLID);
  w.setBrickRotation(rotIdx, 1);
  // Large brick (Level 1: 32-stud grid)
  w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  // Ultra-large brick (largeBricks fallback)
  w.addBrick(0, -10, 0, 300, 2, 300, 0.3, 0.3, 0.3, MAT_STUDDED, BF_SOLID);
  // Moving brick (largeBricks)
  w.addBrick(0, 6, -20, 6, 4, 6, 1, 1, 0, MAT_STUDDED, BF_SOLID | BF_MOVING);
  // Clickable-only non-solid brick
  w.addBrick(0, 2, 15, 4, 4, 4, 1, 0, 1, MAT_STUDDED, BF_CLICKABLE);
  // Inactive brick
  const dead = w.addBrick(5, 2, 0, 2, 2, 2, 1, 1, 1, MAT_STUDDED, BF_SOLID);
  w.setBrickActive(dead, 0);

  // 1. Before rebuildSpatialGrid(): fallback still matches linear scan
  const preHit = w.raycastBricks(0, 2, 0, 1, 0, 0, 50, false);
  const preRef = linearRaycast(0, 2, 0, 1, 0, 0, 50, false);
  assert.deepEqual(preHit, preRef, 'raycastBricks before grid build must match linear scan');

  // 2. Build spatial grid, then add a runtime-spawned brick AFTER rebuildSpatialGrid()
  w.rebuildSpatialGrid();
  const runtimeBrick = w.addBrick(40, 5, 40, 4, 4, 4, 0, 1, 1, MAT_STUDDED, BF_SOLID);

  const rays: Array<[number, number, number, number, number, number, number, boolean]> = [
    [0, 2, 0, 1, 0, 0, 50, false],            // hits small brick at x=10 (skips inactive at x=5)
    [0, 2, 0, 1, 0, 0, 5, false],             // maxDist cutoff -> null
    [25, 2, -10, 0, 0, 1, 50, false],         // hits rotated brick along +Z
    [20, 2, 5, 1, 0, 0, 20, false],           // hits rotated brick extended Z-wing at z=5
    [0, 10, 0, 0, -1, 0, 50, false],          // hits Level-1 floor at y=-1
    [60, 10, 60, 0, -1, 0, 50, false],        // hits ultra-large floor at y=-10
    [0, 6, 0, 0, 0, -1, 50, false],           // hits moving brick at z=-20
    [0, 2, 0, 0, 0, 1, 50, false],            // solid-only misses clickable brick
    [0, 2, 0, 0, 0, 1, 50, true],             // solidOrClickable hits clickable brick
    [40, 20, 40, 0, -1, 0, 40, false],        // hits runtime-spawned brick at (40,5,40)
    [8, 8, 8, -0.577, -0.577, -0.577, 80, false], // boundary-aligned negative diagonal
    [0, 2, 0, 2, 0, 0, 10, false],            // non-unit direction vector
    [0, 50, 0, 0, 1, 0, 100, false],          // miss upward
  ];

  for (const [ox, oy, oz, dx, dy, dz, maxDist, clickable] of rays) {
    const got = w.raycastBricks(ox, oy, oz, dx, dy, dz, maxDist, clickable);
    const ref = linearRaycast(ox, oy, oz, dx, dy, dz, maxDist, clickable);
    if (ref === null) {
      assert.equal(got, null, `Expected miss for ray (${ox},${oy},${oz})->(${dx},${dy},${dz})`);
    } else {
      assert.ok(got !== null, `Expected hit brick ${ref.brickIdx} for ray (${ox},${oy},${oz})->(${dx},${dy},${dz})`);
      assert.equal(got.brickIdx, ref.brickIdx, `brickIdx mismatch for ray (${ox},${oy},${oz})->(${dx},${dy},${dz})`);
      assert.ok(Math.abs(got.dist - ref.dist) < 1e-6, `dist mismatch: ${got.dist} vs ${ref.dist}`);
      assert.equal(got.nx, ref.nx);
      assert.equal(got.ny, ref.ny);
      assert.equal(got.nz, ref.nz);
    }
  }

  // Confirm runtime-spawned brick was specifically hit
  const rtHit = w.raycastBricks(40, 20, 40, 0, -1, 0, 40, false);
  assert.equal(rtHit?.brickIdx, runtimeBrick, 'runtime-spawned brick must be hit by accelerated raycastBricks');
});

test('Track B (#17): spatial grid handles >2,048 overlapping bricks without truncation, avoids largeBricks duplicates, and inserts runtime addBrick', () => {
  const w = new WorldState();
  w.resetPools();

  // 1. Add 2,500 overlapping solid bricks at the same region
  const total = 2500;
  for (let i = 0; i < total; i++) {
    w.addBrick(0, 1, 0, 2, 2, 2, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  }
  w.rebuildSpatialGrid();

  const hitCount = w.querySpatialAABB(-4, -4, -4, 4, 4, 4);
  assert.equal(hitCount, total, `querySpatialAABB must not truncate at 2048 (got ${hitCount})`);
  const seen = new Set<number>();
  for (let i = 0; i < hitCount; i++) seen.add(w.queryOut[i]);
  assert.equal(seen.size, total, 'All 2,500 distinct brick indices must be present in queryOut');

  // 2. Repeated updateBrickInGrid + insertBrickIntoGrid must never duplicate in largeBricks
  const b0 = 0;
  for (let k = 0; k < 10; k++) {
    w.updateBrickInGrid(b0);
    w.insertBrickIntoGrid(b0);
    w.updateBrickInGrid(b0);
  }
  const largeBricks = (w as unknown as { largeBricks: number[] }).largeBricks;
  const occurrences = largeBricks.filter((id) => id === b0).length;
  assert.equal(occurrences, 1, `Brick ${b0} must appear at most once in largeBricks (got ${occurrences})`);

  // Deactivating a brick removes/skips it cleanly from largeBricks
  w.setBrickActive(b0, 0);
  w.updateBrickInGrid(b0);
  const occurrencesAfterDeactivate = largeBricks.filter((id) => id === b0).length;
  assert.equal(occurrencesAfterDeactivate, 0, 'Inactive brick must be removed from largeBricks');

  // 3. Runtime addBrick after rebuildSpatialGrid() is immediately queryable
  const rtIdx = w.addBrick(120, 5, 120, 4, 4, 4, 1, 0, 0, MAT_STUDDED, BF_SOLID);
  const rtCount = w.querySpatialAABB(115, 0, 115, 125, 10, 125);
  let foundRt = false;
  for (let i = 0; i < rtCount; i++) {
    if (w.queryOut[i] === rtIdx) foundRt = true;
  }
  assert.equal(foundRt, true, 'Runtime addBrick while gridBuilt must be immediately visible to querySpatialAABB');
});

test('Wave 2 #15: sphere, cylinder, corner-wedge narrowphase, 45-deg static OBB, and NPC tilted dynamic brick collision', () => {
  // 1. SHAPE_SPHERE narrowphase: corner of sphere AABB must NOT snag player
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const sph = w.addBrick(0, 5, 0, 10, 10, 10, 1, 0, 0, MAT_STUDDED, BF_SOLID);
    w.bShape[sph] = SHAPE_SPHERE;
    w.rebuildSpatialGrid();

    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    // Place player at corner of sphere's 10x10x10 AABB: x=4.6, z=4.6, y=0.05
    // Closest point on player AABB [3.65..5.55] x [0.05..5.25] x [3.65..5.55] to (0,5,0) is (3.65, 5, 3.65)
    // Dist^2 = 3.65^2 + 3.65^2 = 26.645 > R^2 (25), so NO overlap with sphere!
    w.pPosX[0] = 4.6;
    w.pPosY[0] = 0.05;
    w.pPosZ[0] = 4.6;
    w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
    stepWorld(w, 1 / 30);
    assert.ok(Math.abs(w.pPosX[0] - 4.6) < 0.05 && Math.abs(w.pPosZ[0] - 4.6) < 0.05,
      `Player in sphere AABB corner should not be pushed out (got ${w.pPosX[0].toFixed(2)}, ${w.pPosZ[0].toFixed(2)})`);
  }

  // 2. SHAPE_CYLINDER narrowphase: corner of cylinder AABB must NOT snag player
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const cyl = w.addBrick(0, 5, 0, 10, 10, 10, 0, 1, 0, MAT_STUDDED, BF_SOLID);
    w.bShape[cyl] = SHAPE_CYLINDER;
    w.rebuildSpatialGrid();

    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosX[0] = 4.6;
    w.pPosY[0] = 0.05;
    w.pPosZ[0] = 4.6;
    w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
    stepWorld(w, 1 / 30);
    assert.ok(Math.abs(w.pPosX[0] - 4.6) < 0.05 && Math.abs(w.pPosZ[0] - 4.6) < 0.05,
      `Player in cylinder AABB corner should not be pushed out (got ${w.pPosX[0].toFixed(2)}, ${w.pPosZ[0].toFixed(2)})`);
  }

  // 3. SHAPE_CORNER_WEDGE narrowphase: upper empty diagonal corner must NOT collide
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const cw = w.addBrick(0, 4, 0, 8, 8, 8, 0, 0, 1, MAT_STUDDED, BF_SOLID);
    w.bShape[cw] = SHAPE_CORNER_WEDGE;
    w.rebuildSpatialGrid();

    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    // rot=0 apex is at (-4, 8, +4). At (+3, 4, -3) the slope surface is near y=1, well below y=5.
    w.pPosX[0] = 3.0;
    w.pPosY[0] = 5.0;
    w.pPosZ[0] = -3.0;
    w.pVelX[0] = 0; w.pVelY[0] = 0; w.pVelZ[0] = 0;
    stepWorld(w, 1 / 30);
    assert.ok(Math.abs(w.pPosX[0] - 3.0) < 0.05 && Math.abs(w.pPosZ[0] - -3.0) < 0.05,
      `Player in empty upper corner of CornerWedge should not be pushed horizontally (got ${w.pPosX[0].toFixed(2)}, ${w.pPosZ[0].toFixed(2)})`);
  }

  // 4. 45-degree rotated STATIC brick OBB collision
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 60, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Long static wall 20x8x2 rotated 45 deg around Y
    const wall = w.addBrick(0, 4, 0, 20, 8, 2, 0.8, 0.4, 0.2, MAT_STUDDED, BF_SOLID);
    const ang = Math.PI / 4;
    w.setBrickQuat(wall, 0, Math.sin(ang * 0.5), 0, Math.cos(ang * 0.5));
    w.rebuildSpatialGrid();

    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    // Walk into the 45-deg rotated wall from (4, 0.05, 4) toward (-1, 0, -1)
    // Wall local X is along (cos45, 0, -sin45) = (0.707, 0, -0.707), local Z is along (0.707, 0, 0.707)
    // So (4, 0, 4) is perpendicular distance 4*sqrt(2) = 5.66 from wall center along local Z.
    w.pPosX[0] = 2.5;
    w.pPosY[0] = 0.05;
    w.pPosZ[0] = 2.5;
    w.inMoveX[0] = -0.707;
    w.inMoveZ[0] = -0.707;
    for (let t = 0; t < 25; t++) stepWorld(w, 1 / 30);
    // Player must be blocked on the positive side of the 45-deg wall (x + z > 0)
    assert.ok(w.pPosX[0] + w.pPosZ[0] > 1.5,
      `Player must be blocked by 45-deg static OBB wall (got ${w.pPosX[0].toFixed(2)}, ${w.pPosZ[0].toFixed(2)})`);
  }

  // 5. NPC colliding with tilted dynamic brick
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 60, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Tilted dynamic barrier blocking +Z path at z=5
    const tilted = w.addBrick(0, 3, 5, 10, 6, 2, 0.9, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
    const tilt = 0.35; // ~20 deg roll around Z
    w.setBrickQuat(tilted, 0, 0, Math.sin(tilt * 0.5), Math.cos(tilt * 0.5));
    w.rebuildSpatialGrid();

    // Spawn an enemy NPC at (0, 0.05, 1) and a player behind the tilted brick at (0, 0.05, 12)
    const npc = w.spawnNpc(0, 0.05, 1, encodeNpcParam(NPC_ENEMY, 100, 16, 10), 1);
    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosX[0] = 0;
    w.pPosY[0] = 0.05;
    w.pPosZ[0] = 12;

    for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
    // NPC must NOT pass straight through the tilted dynamic barrier at z=5
    assert.ok(w.nPosZ[npc] < 4.5,
      `NPC must collide with tilted dynamic brick instead of walking through (got nPosZ=${w.nPosZ[npc].toFixed(2)})`);
  }
});

test('Wave 2 #16: swept CCD for fast projectiles, vertical substepping for fast-falling players, and MODE_OBBY debris floor collision', () => {
  // 1. Fast projectile (4.67 studs/tick) hits 0.2-stud thin wall without tunneling
  {
    const w = new WorldState();
    w.resetPools();
    // Thin 0.2-stud wall at x=5
    w.addBrick(5, 5, 0, 0.2, 10, 10, 0.8, 0.8, 0.8, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    // Rocket at x=2 moving at vx=140 studs/s -> 4.67 studs/tick at dt=1/30 (would jump from x=2 to x=6.67!)
    const pr = w.spawnProjectile(PROJ_ROCKET, 0, 2, 5, 0, 140, 0, 0, 4.0);
    assert.ok(pr >= 0);
    stepWorld(w, 1 / 30);
    assert.equal(w.prActive[pr], 0, 'Fast projectile must hit 0.2-stud thin wall without tunneling');
  }

  // 1b. Fast projectile (4.67 studs/tick) hits player without tunneling
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_SFOTH;
    w.standalonePlace = false;
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = -10; w.pPosY[0] = 0.05; w.pPosZ[0] = 0;
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pHp[1] = 100; w.pMaxHp[1] = 100; w.pPosX[1] = 4.5; w.pPosY[1] = 0.05; w.pPosZ[1] = 0;
    const pr = w.spawnProjectile(PROJ_PELLET, 0, 2, 2.5, 0, 140, 0, 0, 4.0);
    stepWorld(w, 1 / 30);
    assert.equal(w.prActive[pr], 0, 'Fast projectile must hit player along swept segment without tunneling');
    assert.ok(w.pHp[1] < 100, 'Swept projectile hit must damage player');
  }

  // 2. Fast-falling player lands on 0.15-stud thin floor without tunneling
  {
    const w = new WorldState();
    w.resetPools();
    // Ultra-thin 0.15-stud floor at y=0 (top=0.075, bottom=-0.075)
    w.addBrick(0, 0, 0, 20, 0.15, 20, 0.4, 0.8, 0.4, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosX[0] = 0;
    w.pPosY[0] = 1.0;
    w.pPosZ[0] = 0;
    w.pVelY[0] = -80; // -2.67 studs/tick at dt=1/30
    // Step with dt=0.05 (-4.0 studs/tick) to stress-test thin floor
    stepWorld(w, 0.05);
    assert.equal(w.pGrounded[0], 1, 'Fast-falling player must land on 0.15-stud thin floor');
    assert.ok(w.pPosY[0] >= 0.05, `Player must not tunnel below thin floor (got y=${w.pPosY[0].toFixed(3)})`);
  }

  // 3. Debris bounces on elevated floor in MODE_OBBY
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_OBBY;
    w.standalonePlace = false;
    // Elevated floor at y=20 (top=20.5)
    w.addBrick(0, 20, 0, 20, 1, 20, 0.6, 0.6, 0.9, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    w.spawnDebris(0, 22, 0, 0, -10, 0, 0.5, 0.5, 0.5, 1, 0.5, 0, MAT_STUDDED, 5.0);
    for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
    // Debris should have bounced and stayed above the elevated floor at y=20.5
    assert.ok(w.dPosY[0] >= 20.4, `Debris in MODE_OBBY must collide with elevated floor at y=20.5 (got y=${w.dPosY[0].toFixed(2)})`);
  }
});

test('Wave 2 #19: compact moving/vanishing/spleef brick lists, Inferno spatial spread, and BotController spleef list', () => {
  const w = new WorldState();
  w.resetPools();
  const mover = w.addBrick(0, 2, 0, 4, 1, 4, 0.2, 0.8, 0.2, MAT_STUDDED, BF_SOLID);
  w.setBrickMotion(mover, 1, 5, 2.0, 0);
  const van = w.addBrick(10, 2, 0, 4, 1, 4, 0.2, 0.2, 0.8, MAT_STUDDED, BF_SOLID | BF_VANISHING);
  const spl = w.addBrick(20, 2, 0, 4, 1, 4, 0.8, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_SPLEEF);
  assert.ok(w.movingBricks.includes(mover), 'movingBricks must contain mover');
  assert.ok(w.vanishingBricks.includes(van), 'vanishingBricks must contain van');
  assert.ok(w.spleefBricks.includes(spl), 'spleefBricks must contain spl');

  // Verify moving brick actually moves via compact list
  const startX = w.bPosX[mover];
  stepWorld(w, 0.1);
  assert.notEqual(w.bPosX[mover], startX, 'Moving brick must advance via compact movingBricks list');

  // Verify BotController uses spleefBricks cleanly
  w.mode = MODE_HUB;
  w.standalonePlace = true;
  w.pConnected[1] = 1;
  w.pAlive[1] = 1;
  w.pIsBot[1] = 1;
  w.pPosX[1] = 12; w.pPosY[1] = 3; w.pPosZ[1] = 0;
  const bots = new BotController();
  bots.update(w, 1 / 30);
  assert.ok(w.inMoveX[1] > 0.5, `Bot should steer toward spleef tile at x=20 (got inMoveX=${w.inMoveX[1].toFixed(2)})`);

  // Verify Inferno spatial fire spread ignites near brick (dist=6 < 12) and NOT far brick (dist=30 > 12)
  w.resetPools();
  assert.equal(w.movingBricks.length, 0, 'resetPools must clear movingBricks');
  assert.equal(w.vanishingBricks.length, 0, 'resetPools must clear vanishingBricks');
  assert.equal(w.spleefBricks.length, 0, 'resetPools must clear spleefBricks');
  w.mode = MODE_DISASTER;
  w.roundPhase = 'active';
  w.disasterPhase = DISASTER_PHASE_ACTIVE;
  w.disasterType = DISASTER_INFERNO;
  w.fireIgnited = 1;
  w.fireSpreadTimer = 1.2;
  const srcB = w.addBrick(0, 2, 0, 4, 4, 4, 1, 0.3, 0, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_BURNING);
  w.bTimer[srcB] = 5.0;
  const nearB = w.addBrick(6, 2, 0, 4, 4, 4, 0.8, 0.8, 0.8, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  const farB = w.addBrick(30, 2, 0, 4, 4, 4, 0.8, 0.8, 0.8, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  w.rebuildSpatialGrid();
  stepWorld(w, 1 / 30);
  assert.ok((w.bFlags[nearB] & BF_BURNING) !== 0, 'Inferno spatial spread must ignite nearby destructible brick');
  assert.equal(w.bFlags[farB] & BF_BURNING, 0, 'Inferno spatial spread must not ignite distant brick');
});

test('Wave 2 #43: per-player pHitstopTimer freezes involved players without freezing unrelated players or projectiles', () => {
  const w = new WorldState();
  w.resetPools();
  w.mode = MODE_SFOTH;
  w.standalonePlace = false;
  w.addBrick(0, -1, 0, 80, 2, 80, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  w.rebuildSpatialGrid();

  // Player 0 (attacker) and Player 1 (victim) at origin; Player 2 (bystander) at x=20 walking +X
  for (let p = 0; p < 3; p++) {
    w.pConnected[p] = 1;
    w.pAlive[p] = 1;
    w.pHp[p] = 100;
    w.pMaxHp[p] = 100;
    w.pPosY[p] = 0.05;
    w.pToolSlot[p] = 1;
  }
  w.pPosX[0] = 0; w.pPosZ[0] = 0; w.pYaw[0] = 0;
  w.pPosX[1] = 0; w.pPosZ[1] = 2.5;
  w.pPosX[2] = 20; w.pPosZ[2] = 0; w.inMoveX[2] = 1;

  // Spawn an unrelated projectile at x=-20
  const pr = w.spawnProjectile(PROJ_PELLET, 2, -20, 5, 0, 30, 0, 0, 3.0);

  // Trigger sword lunge hit from Player 0 onto Player 1
  w.inButtons[0] = BTN_LUNGE;
  stepWorld(w, 1 / 30);
  assert.ok(w.pHitstopTimer[0] > 0, 'Attacker should receive per-player hitstop');
  assert.ok(w.pHitstopTimer[1] > 0, 'Victim should receive per-player hitstop');
  assert.equal(w.pHitstopTimer[2], 0, 'Unrelated player must NOT receive hitstop');

  // Step again while hitstop is active: Player 2 and projectile must continue moving!
  const p2XBefore = w.pPosX[2];
  const prXBefore = w.prPosX[pr];
  w.inButtons[0] = 0;
  stepWorld(w, 1 / 30);
  assert.ok(w.pPosX[2] > p2XBefore + 0.1, `Unrelated player must keep moving during melee hitstop (before=${p2XBefore}, after=${w.pPosX[2]})`);
  assert.ok(w.prPosX[pr] > prXBefore + 0.5, `Projectile must keep moving during melee hitstop (before=${prXBefore}, after=${w.prPosX[pr]})`);
});

test('Wave 2 #44: loadCustomPlace rejects/clamps NaN & out-of-bounds coords and projectiles respect custom killPlaneY', () => {
  const w = new WorldState();
  loadCustomPlace(
    w,
    [
      { x: Number.NaN, y: 0, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: Number.POSITIVE_INFINITY, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 0, z: 0, sx: Number.NaN, sy: 1, sz: 4, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 99999, y: -99999, z: 0, sx: 5000, sy: 0.01, sz: 5000, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
    ],
    [1],
    -5 // custom killPlaneY = -5
  );
  // Only the 4th brick is valid (first 3 have NaN/Infinity and must be rejected)
  assert.equal(w.brickCount, 1, 'NaN/Infinity bricks must be rejected by loadCustomPlace');
  assert.equal(w.bPosX[0], 4096, 'Huge X coordinate must be clamped to 4096');
  assert.equal(w.bPosY[0], -4096, 'Huge negative Y coordinate must be clamped to -4096');
  assert.equal(w.bHalfX[0], 512, 'Huge sx must be clamped to 1024 (half=512)');
  assert.ok(Math.abs(w.bHalfY[0] - 0.05) < 1e-6, `Tiny sy must be clamped to 0.1 (half=0.05, got ${w.bHalfY[0]})`);
  assert.equal(w.killPlaneY, -5);

  // Projectile below custom killPlaneY - 10 (= -15), even though above VOID_Y - 10 (= -38), must despawn!
  const pr = w.spawnProjectile(PROJ_PELLET, 0, 0, -16, 0, 0, -1, 0, 5.0);
  stepWorld(w, 1 / 30);
  assert.equal(w.prActive[pr], 0, 'Projectile below custom killPlaneY - 10 must despawn');

  // Conversely, when killPlaneY = -100, a projectile at y = -50 (below VOID_Y - 10) must stay active!
  w.killPlaneY = -100;
  const pr2 = w.spawnProjectile(PROJ_PELLET, 0, 0, -50, 0, 0, -1, 0, 5.0);
  stepWorld(w, 1 / 30);
  assert.equal(w.prActive[pr2], 1, 'Projectile above custom killPlaneY - 10 must stay active');
});

test('Wave 2 #15 regression: raycastBricks hits SHAPE_CYLINDER top cap cleanly', () => {
  const w = new WorldState();
  const idx = w.addBrick(0, 2, 0, 4, 4, 4, 1, 1, 1, 0, BF_SOLID, SHAPE_CYLINDER);
  w.rebuildSpatialGrid();
  const hit = w.raycastBricks(0, 10, 0, 0, -1, 0, 20, false);
  assert.ok(hit, 'Downward ray must hit cylinder top cap');
  assert.equal(hit.brickIdx, idx);
  assert.ok(Math.abs(hit.hy - 4) < 0.05, `Expected top cap hit at y=4, got ${hit.hy}`);
});

test('Wave 4 #45: Bot avoids BF_KILL lava strip, cliff edges, and crumbling tiles instead of walking to death', () => {
  const bots = new BotController();

  // 1. Bot avoids walking onto a BF_KILL lava strip sitting on top of a baseplate toward a target
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_HUB;
    w.standalonePlace = true;
    w.customTools = [1]; // sword
    w.pvpDisabled = false;
    // Continuous baseplate from z=-30 to z=30
    w.addBrick(0, -1, 0, 30, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Wide BF_KILL lava strip across z in [5, 13] spanning full width (x in [-15, 15])
    w.addBrick(0, 0.25, 9, 30, 0.5, 8, 1.0, 0.2, 0.0, MAT_NEON, BF_SOLID | BF_KILL);
    w.rebuildSpatialGrid();

    // Enemy player across the lava at z=20; bot starts at z=0
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pIsBot[0] = 0; w.pPosX[0] = 0; w.pPosY[0] = 0.05; w.pPosZ[0] = 20;
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1; w.pPosX[1] = 0; w.pPosY[1] = 0.05; w.pPosZ[1] = 0;
    w.pGrounded[1] = 1;

    for (let t = 0; t < 75; t++) {
      bots.update(w, 1 / 30);
      stepWorld(w, 1 / 30);
    }
    assert.equal(w.pAlive[1], 1, 'Bot must survive and avoid walking onto BF_KILL lava strip');
    assert.ok(w.pPosZ[1] < 5.5, `Bot must stop/steer before BF_KILL lava strip at z=5 (got z=${w.pPosZ[1].toFixed(2)})`);
  }

  // 2. Bot in MODE_DOOMSPIRE avoids walking off a cliff edge toward an opposing tower
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_DOOMSPIRE;
    w.standalonePlace = false;
    w.teamSpawnAlive.fill(1);
    // Isolated elevated platform at z in [-10, 10], x in [-10, 10], y=10 (void below)
    w.addBrick(0, 9, 0, 20, 2, 20, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1; w.pTeam[1] = 0;
    w.pPosX[1] = 0; w.pPosY[1] = 10.05; w.pPosZ[1] = 0;
    w.pGrounded[1] = 1;

    for (let t = 0; t < 90; t++) {
      bots.update(w, 1 / 30);
      stepWorld(w, 1 / 30);
    }
    assert.equal(w.pAlive[1], 1, 'Doomspire bot must not walk off cliff edge into void');
    assert.ok(w.pPosY[1] >= 9.5, `Doomspire bot must stay on elevated platform (got y=${w.pPosY[1].toFixed(2)})`);
  }

  // 3. Bot avoids crumbling BF_VANISHING tile (bTimer > 0)
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_HUB;
    w.standalonePlace = true;
    w.customTools = [1];
    w.pvpDisabled = false;
    // Safe start platform at z in [-6, 2]
    w.addBrick(0, -1, -2, 16, 2, 8, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Crumbling vanishing bridge at z in [2, 14] with active countdown timer
    const crumble = w.addBrick(0, -1, 8, 16, 2, 12, 0.3, 0.3, 0.9, MAT_STUDDED, BF_SOLID | BF_VANISHING);
    w.bTimer[crumble] = 0.4;
    w.rebuildSpatialGrid();

    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pIsBot[0] = 0; w.pPosX[0] = 0; w.pPosY[0] = 0.05; w.pPosZ[0] = 18;
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1; w.pPosX[1] = 0; w.pPosY[1] = 0.05; w.pPosZ[1] = 0.5;
    w.pGrounded[1] = 1;

    for (let t = 0; t < 45; t++) {
      w.bTimer[crumble] = 0.4; // keep crumbling state active
      bots.update(w, 1 / 30);
      stepWorld(w, 1 / 30);
    }
    assert.equal(w.pAlive[1], 1, 'Bot must survive and avoid crumbling vanishing tile');
    assert.ok(w.pPosZ[1] < 2.2, `Bot must not step onto crumbling vanishing tile at z>=2 (got z=${w.pPosZ[1].toFixed(2)})`);
  }
});

test('Wave 4 #45: Bot in MODE_SPLEEF targets intact spleefBricks rather than destroyed holes', () => {
  const bots = new BotController();
  const w = new WorldState();
  w.resetPools();
  w.mode = MODE_SPLEEF;
  w.standalonePlace = false;
  w.roundPhase = 'active';

  // Create a ring of destroyed tiles on the -X side and intact tiles ONLY on the +X side (x = 12..16)
  for (let gx = -3; gx <= 3; gx++) {
    for (let gz = -2; gz <= 2; gz++) {
      const b = w.addBrick(gx * 4, 0, gz * 4, 3.8, 1, 3.8, 0.9, 0.9, 1.0, MAT_STUDDED, BF_SOLID | BF_SPLEEF);
      if (gx < 2) {
        // Destroy all tiles at x < 8 except the bot's starting tile at (0, 0)
        if (!(gx === 0 && gz === 0)) {
          w.bActive[b] = 0;
        }
      }
    }
  }
  w.rebuildSpatialGrid();

  w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1;
  w.pPosX[1] = 0; w.pPosY[1] = 0.55; w.pPosZ[1] = 0;
  w.pGrounded[1] = 0; // airborne/ready to steer toward target tile

  // Across multiple retargets, MODE_SPLEEF bot must consistently pick intact tiles on the +X side
  let positiveXCount = 0;
  for (let trial = 0; trial < 10; trial++) {
    const freshBots = new BotController();
    freshBots.update(w, 1 / 30);
    if (w.inMoveX[1] > 0.3) positiveXCount++;
  }
  assert.equal(positiveXCount, 10, `MODE_SPLEEF bot must always target intact +X spleef tiles (got ${positiveXCount}/10)`);
});

test('Wave 4 #45 & #58: Humanoid NPC stops/steers away from cliff edge and BF_KILL lava strip, and wall-slides around obstacles', () => {
  // 1. Enemy NPC stops at cliff edge instead of walking off into void
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_HUB;
    w.standalonePlace = true;
    // Elevated platform for NPC: z in [-10, 4], y=10; void chasm from z=4 to z=16; player platform at z=20
    w.addBrick(0, 9, -3, 16, 2, 14, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addBrick(0, 9, 20, 16, 2, 8, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    const npc = w.spawnNpc(0, 10.05, 0, encodeNpcParam(NPC_ENEMY, 100, 15, 14), 1);
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 10.05; w.pPosZ[0] = 20;

    for (let t = 0; t < 90; t++) stepWorld(w, 1 / 30);
    assert.ok(w.nHp[npc] > 0, 'NPC must remain alive and not walk off cliff edge');
    assert.ok(w.nPosY[npc] >= 9.5, `NPC must stay on cliff platform (got y=${w.nPosY[npc].toFixed(2)})`);
    assert.ok(w.nPosZ[npc] <= 4.6, `NPC must halt near cliff ledge z=4 (got z=${w.nPosZ[npc].toFixed(2)})`);
  }

  // 2. Enemy NPC stops/steers away from BF_KILL lava strip instead of walking across it
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_HUB;
    w.standalonePlace = true;
    w.addBrick(0, -1, 0, 30, 2, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Wide BF_KILL lava strip spanning z in [5, 13]
    w.addBrick(0, 0.25, 9, 30, 0.5, 8, 1.0, 0.2, 0.0, MAT_NEON, BF_SOLID | BF_KILL);
    w.rebuildSpatialGrid();

    const npc = w.spawnNpc(0, 0.05, 0, encodeNpcParam(NPC_ENEMY, 100, 15, 14), 1);
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 0.05; w.pPosZ[0] = 20;

    for (let t = 0; t < 90; t++) stepWorld(w, 1 / 30);
    assert.ok(w.nPosZ[npc] < 5.0, `NPC must not walk onto BF_KILL lava strip at z=5 (got z=${w.nPosZ[npc].toFixed(2)})`);
  }

  // 3. Enemy NPC wall-slides laterally around a tall blocking pillar to reach player
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_HUB;
    w.standalonePlace = true;
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Tall 8-stud wall centered at (0, 4, 5), width 4 (x in [-2, 2])
    w.addBrick(0, 4, 5, 4, 8, 2, 0.7, 0.7, 0.7, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    const npc = w.spawnNpc(0, 0.05, 1, encodeNpcParam(NPC_ENEMY, 100, 15, 12), 1);
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 0.05; w.pPosZ[0] = 12;

    for (let t = 0; t < 120; t++) stepWorld(w, 1 / 30);
    assert.ok(w.nPosZ[npc] > 6.5, `NPC should wall-slide around tall narrow wall at z=5 (got x=${w.nPosX[npc].toFixed(2)}, z=${w.nPosZ[npc].toFixed(2)})`);
  }
});

test('Workstream A (P0 #4): 60k 20x12x20 bricks grow spatial hash grid dynamically with zero largeBricks spill', () => {
  const w = new WorldState();
  w.resetPools();
  for (let i = 0; i < 60000; i++) {
    const gx = (i % 250) * 22 - 2750;
    const gz = Math.floor(i / 250) * 22 - 2640;
    w.addBrick(gx, 0, gz, 20, 12, 20, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  }
  w.rebuildSpatialGrid();
  assert.equal(w.largeBrickCount, 0, `Expected zero largeBricks spill on 60k 20x12x20 bricks, got ${w.largeBrickCount}`);
  // Verify spatial query still accurately locates a brick in the middle of the 60k field
  const cnt = w.querySpatialAABB(-2, -8, -2, 2, 8, 2);
  assert.ok(cnt >= 1 && cnt < 32, `Expected tight filtered candidate set around origin, got ${cnt}`);
});

test('Workstream A (P1 #6): setBrickActive & markBrickChanged on BF_SPLEEF/BF_DYNAMIC do not bump renderStaticVersion', () => {
  const w = new WorldState();
  w.resetPools();
  const staticB = w.addBrick(0, 0, 0, 4, 2, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const spleefB = w.addBrick(8, 0, 0, 4, 1, 4, 0.9, 0.9, 1.0, MAT_STUDDED, BF_SOLID | BF_SPLEEF);
  const dynB = w.addBrick(16, 4, 0, 2, 2, 2, 0.9, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);

  const vBefore = w.renderStaticVersion;
  w.setBrickActive(spleefB, 0);
  w.setBrickActive(spleefB, 1);
  w.markBrickChanged(spleefB);
  w.setBrickActive(dynB, 0);
  w.setBrickActive(dynB, 1);
  w.markBrickChanged(dynB);
  assert.equal(w.renderStaticVersion, vBefore, 'Mutating BF_SPLEEF or BF_DYNAMIC bricks must not bump renderStaticVersion');

  // Mutating a true static brick or transitioning anchor state MUST bump renderStaticVersion
  w.setBrickActive(staticB, 0);
  assert.ok(w.renderStaticVersion > vBefore, 'Mutating static brick must bump renderStaticVersion');
  const vAfterStatic = w.renderStaticVersion;
  w.setBrickAnchored(staticB, false);
  assert.ok(w.renderStaticVersion > vAfterStatic, 'Transitioning static -> dynamic via setBrickAnchored must bump renderStaticVersion');
});

test('Workstream A (Shared Contract + P1 #13): dynamicBrickList tracking and updateBrickInGrid deduplication / re-anchor demotion', () => {
  const w = new WorldState();
  w.resetPools();
  const s0 = w.addBrick(0, 0, 0, 4, 2, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  const d0 = w.addBrick(10, 4, 0, 2, 2, 2, 0.9, 0.3, 0.2, MAT_STUDDED, BF_SOLID | BF_DYNAMIC);
  w.rebuildSpatialGrid();

  assert.equal(w.dynamicBrickCount, 1);
  assert.equal(w.dynamicBrickFlag[d0], 1);
  assert.equal(w.dynamicBrickFlag[s0], 0);
  assert.equal(w.dynamicBrickList[0], d0);

  // Unanchor s0 -> added to dynamicBrickList & largeBricks; repeated updateBrickInGrid must not duplicate
  w.setBrickAnchored(s0, false);
  assert.equal(w.dynamicBrickCount, 2);
  assert.equal(w.dynamicBrickFlag[s0], 1);
  const largeAfterUnanchor = w.largeBrickCount;
  for (let k = 0; k < 10; k++) w.updateBrickInGrid(s0);
  assert.equal(w.largeBrickCount, largeAfterUnanchor, 'Repeated updateBrickInGrid calls must not duplicate largeBricks entries');

  // Re-anchor s0 -> removed from dynamicBrickList and demoted back out of largeBricks
  w.setBrickAnchored(s0, true);
  assert.equal(w.dynamicBrickCount, 1);
  assert.equal(w.dynamicBrickFlag[s0], 0);
  assert.equal(w.dynamicBrickList[0], d0);
  assert.equal(w.largeBrickCount, largeAfterUnanchor - 1, 'Re-anchoring brick must demote it out of largeBricks');

  // resetPools clears dynamicBrickList
  w.resetPools();
  assert.equal(w.dynamicBrickCount, 0);
  assert.equal(w.dynamicBrickFlag[d0], 0);
});

test('Bloco 1 #12 & #21: ForceField spawn protection blocks SFOTH/Doomspire damage, decays after 3s, cancels on attack, and emotes decay/cancel', () => {
  // 1. SFOTH grants 3s ForceField on spawnPlayerAtMapSpawn; Hub does not
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pConnected[1] = 1;
  loadMap(w, MODE_HUB);
  assert.equal(w.pSpawnProtect[0], 0, 'MODE_HUB must not grant combat ForceField');

  loadMap(w, MODE_SFOTH);
  assert.equal(w.pSpawnProtect[0], SPAWN_PROTECT_DURATION, 'MODE_SFOTH must grant 3s ForceField on spawn');
  assert.equal(w.pSpawnProtect[1], SPAWN_PROTECT_DURATION, 'MODE_SFOTH must grant 3s ForceField to slot 1');

  // Position players face-to-face; clear attacker ForceField only
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0; w.pYaw[0] = 0;
  w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 2.6;
  w.pToolSlot[0] = 1;
  w.pHp[1] = 100;

  // 2. Sword lunge blocked while defender has ForceField; attacker's ForceField cancels on attack
  w.inButtons[0] = BTN_LUNGE;
  stepWorld(w, 1 / 30);
  assert.equal(w.pSpawnProtect[0], 0, 'Attacking must cancel attacker ForceField immediately');
  assert.equal(w.pHp[1], 100, 'Sword lunge must deal 0 damage while target ForceField is active');

  // 3. Explosion and slingshot pellet blocked in Doomspire while ForceField is active
  loadMap(w, MODE_DOOMSPIRE);
  w.pTeam[0] = 0;
  w.pTeam[1] = 1;
  w.spawnPlayerAtMapSpawn(1);
  assert.equal(w.pSpawnProtect[1], SPAWN_PROTECT_DURATION, 'MODE_DOOMSPIRE must grant ForceField on respawn');
  w.pPosX[1] = 10; w.pPosY[1] = 2; w.pPosZ[1] = 10;
  w.pHp[1] = 100;
  w.pVelX[1] = 0; w.pVelY[1] = 0; w.pVelZ[1] = 0;
  w.triggerExplosion(10, 2, 10, 8, 0);
  assert.equal(w.pHp[1], 100, 'Explosion must deal 0 damage while ForceField is active');
  assert.equal(w.pVelY[1], 0, 'Explosion must not apply knockback while ForceField is active');

  w.spawnProjectile(PROJ_PELLET, 0, 10, 4.2, 8.5, 0, 0, 60, 2.0);
  stepWorld(w, 1 / 30);
  assert.equal(w.pHp[1], 100, 'Slingshot pellet must deal 0 damage while ForceField is active');

  // 4. After 3.1s, ForceField expires and damage lands normally
  for (let i = 0; i < 95; i++) stepWorld(w, 1 / 30);
  assert.equal(w.pSpawnProtect[1], 0, 'ForceField must expire after 3s');
  w.triggerExplosion(w.pPosX[1], w.pPosY[1], w.pPosZ[1], 8, 0);
  assert.ok(w.pHp[1] < 100, 'Damage must apply once ForceField has expired');

  // 5. Emotes decay and cancel on movement
  w.pEmote[0] = EMOTE_DANCE;
  w.pEmoteTimer[0] = 0.2;
  w.inMoveX[0] = 0; w.inMoveZ[0] = 0; w.inButtons[0] = 0;
  for (let i = 0; i < 10; i++) stepWorld(w, 1 / 30);
  assert.equal(w.pEmote[0], EMOTE_NONE, 'Emote must expire when timer reaches 0');

  w.pEmote[0] = EMOTE_WAVE;
  w.pEmoteTimer[0] = 3.0;
  w.inMoveX[0] = 1;
  stepWorld(w, 1 / 30);
  assert.equal(w.pEmote[0], EMOTE_NONE, 'Moving must cancel active emote');
});

test('Audit Block 1 (Physics/Scripts/Bots): standalone ended, !isClient BF_FINISH, wedge/rotated raycast, rotated trigger, knockback PvP, NPC spawnProtect, swim anim, setCheckpointAt int, quat zero, SFOTH empty, ScriptRuntime & BotController', async () => {
  const { BlockScriptRuntime } = await import('./scriptRuntime');
  const { stepSinglePlayer, BF_WATER } = await import('./physics');
  const { BotController } = await import('./bots');

  // 1. Standalone roundPhase='ended' resets to 'active'
  const w = new WorldState();
  w.resetPools();
  w.mode = MODE_HUB;
  w.standalonePlace = true;
  w.roundPhase = 'ended';
  w.roundTimer = 0.05;
  w.winnerSlot = 0;
  w.winnerText = 'Winner!';
  stepRoundLogic(w, 0.1);
  assert.equal(w.roundPhase, 'active');
  assert.equal(w.winnerSlot, -1);
  assert.equal(w.winnerText, '');

  // 2. BF_FINISH !isClient guard
  w.resetPools();
  w.mode = MODE_OBBY;
  w.roundPhase = 'active';
  w.addBrick(0, 0, 0, 10, 2, 10, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_FINISH);
  w.rebuildSpatialGrid();
  w.pConnected[0] = 1; w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 1.05; w.pPosZ[0] = 0;
  w.pVelY[0] = -2;
  stepSinglePlayer(w, 0, 1 / 30, undefined, true);
  assert.equal(w.roundPhase, 'active', 'Client prediction must not end round on BF_FINISH');
  assert.equal(w.pWins[0], 0);

  // 3. rayIntersectBrick SHAPE_WEDGE (miss air above slope, hit solid below slope)
  w.resetPools();
  const wb = w.addBrick(0, 2, 0, 4, 4, 4, 0.5, 0.5, 0.5, 0, BF_SOLID);
  w.bShape[wb] = SHAPE_WEDGE; // rot=0 rises toward +Z: at z=-1.5 surface is near y=0.5
  w.rebuildSpatialGrid();
  const missT = w.raycastBrickHit(-5, 3.5, -1.5, 1, 0, 0, 10, false);
  assert.equal(missT, -1, 'Ray above wedge slope must miss');
  const hitT = w.raycastBrickHit(-5, 0.5, 1.5, 1, 0, 0, 10, false);
  assert.equal(hitT, wb, 'Ray into solid part of wedge must hit');

  // 4. setCheckpointAt ignores non-integer & setBrickQuat(0,0,0,0) writes identity
  w.setCheckpointAt(1.5, 1, 2, 3);
  assert.equal(w.cpCount, 0);
  w.setBrickQuat(wb, 0, 0, 0, 0);
  assert.equal(w.bQuat[wb * 4 + 3], 1);

  // 5. Explosion knockback blocked by friendlyFire & pvpDisabled
  w.resetPools();
  w.mode = MODE_DOOMSPIRE;
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pTeam[0] = 0; w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  w.pConnected[1] = 1; w.pAlive[1] = 1; w.pTeam[1] = 0; w.pPosX[1] = 3; w.pPosY[1] = 2; w.pPosZ[1] = 0;
  w.triggerExplosion(1, 2, 0, 10, 0);
  assert.equal(w.pVelX[1], 0, 'Friendly fire must not apply explosion knockback');
  assert.equal(w.pVelY[1], 0);

  // 6. SFOTH empty round does not produce -1 KOs
  w.resetPools();
  w.pConnected.fill(0);
  w.mode = MODE_SFOTH;
  w.roundPhase = 'active';
  w.roundTimer = 0.01;
  stepRoundLogic(w, 0.1);
  assert.equal(w.winnerSlot, -1);
  assert.equal(w.pWins[0], 0);
  assert.ok(!w.winnerText.includes('-1 KOs'));

  // 7. Local swimming advances pAnimPhase
  w.resetPools();
  w.addBrick(0, 0, 0, 20, 10, 20, 0.2, 0.5, 0.9, 0, BF_WATER);
  w.rebuildSpatialGrid();
  w.pConnected[0] = 1; w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 1; w.pPosZ[0] = 0;
  w.pAnimPhase[0] = 0;
  stepSinglePlayer(w, 0, 1 / 30, undefined, false);
  assert.equal(w.pSwimming[0], 1);
  assert.ok(w.pAnimPhase[0] > 0, 'Local swimming must advance pAnimPhase');

  // 8. ScriptRuntime: ui_end_round noPlayer guard, p_tp_pos dismounts seat, ctrl_for_players restores playerSlot
  w.resetPools();
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pSeatedBrick[0] = 0;
  w.pConnected[1] = 1; w.pAlive[1] = 1;
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onLog: () => {},
  });
  rt.loadScripts([{
    id: 's1', name: 's1', enabled: true,
    stacks: [
      [
        { id: 'h1', op: 'ev_game_start', fields: {} },
        { id: 'b1', op: 'ui_end_round', fields: { text: 'Time Up' } },
      ],
      [
        { id: 'h2', op: 'ev_player_spawn', fields: {} },
        { id: 'b2', op: 'ctrl_for_players', fields: {}, body: [
          { id: 'b3', op: 'p_tp_pos', fields: { x: 10, y: 5, z: 10 } },
        ] },
        { id: 'b4', op: 'p_add_score', fields: { amt: 7 } },
      ],
    ],
  }]);
  rt.triggerGameStart();
  rt.tick(w, 1 / 30);
  assert.equal(w.winnerSlot, -1, 'ui_end_round with noPlayer must not credit slot 0');
  assert.equal(w.pWins[0], 0);
  rt.triggerPlayerSpawn(0);
  rt.tick(w, 1 / 30);
  assert.equal(w.pSeatedBrick[0], -1, 'p_tp_pos must dismount seated player');
  assert.equal(w.pCustomScore[0], 7, 'ctrl_for_players must restore th.playerSlot=0 after iterating slot 1');
  assert.equal(w.pCustomScore[1], 0);

  // 9. BotController resets stuckTimer when stationary
  const bots = new BotController();
  w.resetPools();
  w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1;
  (bots as unknown as { stuckTimer: Float32Array; hasLastPos: Uint8Array }).stuckTimer[1] = 0.5;
  (bots as unknown as { hasLastPos: Uint8Array }).hasLastPos[1] = 1;
  bots.update(w, 1 / 30);
  assert.ok((bots as unknown as { stuckTimer: Float32Array }).stuckTimer[1] <= 0.5);
});

test('Block 2 (#2/#3/#23): rotated largeBricks querySpatialAABB, PROJ_PELLET team spawn destruction, and prBlastRadius on timer expiration', () => {
  const w = new WorldState();
  w.resetPools();

  // #2: Rotated non-dynamic brick in largeBricks (BF_MOVING) expands query AABB by bounding radius
  const largeB = w.addBrick(0, 10, 0, 80, 2, 4, 0.5, 0.5, 0.5, 0, BF_SOLID | BF_MOVING);
  w.setBrickQuat(largeB, 0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)); // 45 deg around Z
  w.rebuildSpatialGrid();
  const gridTier = (w as unknown as { brickGridTier: Uint8Array }).brickGridTier;
  assert.equal(gridTier[largeB], 3, 'Ultra-large static brick must reside in largeBricks tier');
  const qCount = w.querySpatialAABB(26, 34, -2, 30, 38, 2);
  let foundLarge = false;
  for (let i = 0; i < qCount; i++) {
    if (w.queryOut[i] === largeB) foundLarge = true;
  }
  assert.equal(foundLarge, true, 'querySpatialAABB must hit rotated static brick in largeBricks');

  // #3: PROJ_PELLET destroying a BF_DESTRUCTIBLE | BF_TEAM_SPAWN brick calls markTeamSpawnDestroyed
  w.resetPools();
  w.mode = MODE_DOOMSPIRE;
  w.teamSpawnAlive[1] = 1;
  const spawnB = w.addBrick(10, 5, 0, 4, 4, 4, 1, 0.2, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE | BF_TEAM_SPAWN, 0, 1);
  w.rebuildSpatialGrid();
  let announcement = '';
  w.spawnProjectile(PROJ_PELLET, 0, 0, 5, 0, 120, 0, 0, 2.0);
  for (let t = 0; t < 15; t++) {
    stepWorld(w, 1 / 30, {
      onAnnouncement: (msg) => { announcement = msg; },
    });
  }
  assert.equal(w.bActive[spawnB], 0, 'PROJ_PELLET must destroy BF_DESTRUCTIBLE brick');
  assert.equal(w.teamSpawnAlive[1], 0, 'PROJ_PELLET destroying team spawn must mark teamSpawnAlive=0');
  assert.ok(announcement.length > 0, 'PROJ_PELLET destroying team spawn must announce spawn destruction');

  // #23: Timer-expiration detonation respects custom prBlastRadius and falls back to 7.5 (rocket) / 10.5 (bomb)
  w.resetPools();
  const farBrick = w.addBrick(18, 5, 0, 2, 2, 2, 0.8, 0.8, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  w.rebuildSpatialGrid();
  const piCustom = w.spawnProjectile(PROJ_ROCKET, 0, 0, 5, 0, 0, 0, 0, 0.01);
  w.prBlastRadius[piCustom] = 22;
  stepWorld(w, 1 / 30);
  assert.equal(w.bActive[farBrick], 0, 'Custom prBlastRadius (22) on expired PROJ_ROCKET must destroy brick at distance 18');

  // Default PROJ_ROCKET (7.5): destroys brick at distance 6, spares brick at distance 9
  w.resetPools();
  const nearRocketBrick = w.addBrick(6, 5, 0, 2, 2, 2, 0.8, 0.8, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  const midRocketBrick = w.addBrick(9, 5, 0, 2, 2, 2, 0.8, 0.8, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  w.rebuildSpatialGrid();
  w.spawnProjectile(PROJ_ROCKET, 0, 0, 5, 0, 0, 0, 0, 0.01);
  stepWorld(w, 1 / 30);
  assert.equal(w.bActive[nearRocketBrick], 0, 'Default expired PROJ_ROCKET (7.5) must destroy brick at distance 6');
  assert.equal(w.bActive[midRocketBrick], 1, 'Default expired PROJ_ROCKET (7.5) must spare brick at distance 9');

  // Default PROJ_BOMB (10.5): destroys brick at distance 9, spares brick at distance 13
  w.resetPools();
  const midBombBrick = w.addBrick(9, 5, 0, 2, 2, 2, 0.8, 0.8, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  const farBombBrick = w.addBrick(13, 5, 0, 2, 2, 2, 0.8, 0.8, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  w.rebuildSpatialGrid();
  w.spawnProjectile(PROJ_BOMB, 0, 0, 5, 0, 0, 0, 0, 0.01);
  stepWorld(w, 1 / 30);
  assert.equal(w.bActive[midBombBrick], 0, 'Default expired PROJ_BOMB (10.5) must destroy brick at distance 9');
  assert.equal(w.bActive[farBombBrick], 1, 'Default expired PROJ_BOMB (10.5) must spare brick at distance 13');
});

test('Block 2 #1: triggerExplosion copies queryOut before iterating so reentrant querySpatialAABB cannot skip bricks', () => {
  const w = new WorldState();
  w.resetPools();

  // Create 4 destructible bricks inside blast radius around (0, 5, 0)
  const b0 = w.addBrick(0, 5, 0, 2, 2, 2, 0.9, 0.2, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  const b1 = w.addBrick(3, 5, 0, 2, 2, 2, 0.9, 0.2, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  const b2 = w.addBrick(-3, 5, 0, 2, 2, 2, 0.9, 0.2, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  const b3 = w.addBrick(0, 5, 3, 2, 2, 2, 0.9, 0.2, 0.2, 0, BF_SOLID | BF_DESTRUCTIBLE);
  // Distant decoy bricks whose indices will overwrite world.queryOut on reentrant queries
  const decoy0 = w.addBrick(200, 5, 200, 2, 2, 2, 0.2, 0.2, 0.9, 0, BF_SOLID);
  const decoy1 = w.addBrick(204, 5, 200, 2, 2, 2, 0.2, 0.2, 0.9, 0, BF_SOLID);
  const decoy2 = w.addBrick(208, 5, 200, 2, 2, 2, 0.2, 0.2, 0.9, 0, BF_SOLID);
  const decoy3 = w.addBrick(212, 5, 200, 2, 2, 2, 0.2, 0.2, 0.9, 0, BF_SOLID);
  w.rebuildSpatialGrid();

  // Mock Rapier backend whose setBrickAnchored reentrantly queries the distant AABB
  // (mirroring RapierPhysicsBackend.streamStaticCollidersInAABB -> world.querySpatialAABB).
  let reentrantQueries = 0;
  w.physicsBackend = {
    isReady: () => true,
    setBrickAnchored: (world: WorldState, _idx: number, _anchored: boolean) => {
      reentrantQueries++;
      const c = world.querySpatialAABB(195, 0, 195, 220, 15, 220);
      assert.ok(c >= 4, 'reentrant AABB query must overwrite queryOut with decoy indices');
      assert.ok(
        world.queryOut[0] === decoy0 || world.queryOut[0] === decoy1 || world.queryOut[0] === decoy2 || world.queryOut[0] === decoy3,
      );
    },
    breakJointsForBrick: () => 0,
    ensureSynced: () => {},
    applyExplosion: () => {},
    dispose: () => {},
  } as unknown as WorldState['physicsBackend'];

  const destroyed: number[] = [];
  w.triggerExplosion(0, 5, 0, 10, 0, {
    onBrickDestroyed: (idx) => {
      destroyed.push(idx);
      // Callback itself also reentrantly clobbers world.queryOut
      w.querySpatialAABB(195, 0, 195, 220, 15, 220);
    },
  });

  assert.equal(reentrantQueries, 4, 'every destructible brick must trigger setBrickAnchored');
  assert.deepEqual(
    destroyed.slice().sort((a, b) => a - b),
    [b0, b1, b2, b3],
    'all 4 destructible bricks must be hit without skipping due to queryOut overwrite',
  );
  for (const idx of [b0, b1, b2, b3]) {
    assert.ok((w.bFlags[idx] & BF_DYNAMIC) !== 0, `brick ${idx} must be unanchored (BF_DYNAMIC)`);
  }
});

test('Sub-block B P1 (RB-020..RB-026): NaN custom tools, hidden vanishing, seated acid, E/W truss climb, substepped OBB & moveNpc', () => {
  // RB-020: NaN/undefined CustomToolDef fields must not yield NaN cooldown or NaN projectile velocities
  {
    const w = new WorldState();
    w.resetPools();
    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosY[0] = 2;
    w.customToolDefs = [
      {
        id: '1',
        name: 'BrokenBlaster',
        kind: 'explosive',
        shape: 'blaster',
        colorIdx: 1,
        accentColorIdx: 2,
        damage: Number.NaN,
        cooldown: Number.NaN,
        range: Number.NaN,
        speed: Number.NaN,
        blastRadius: Number.NaN,
        gravityScale: Number.NaN,
        sfx: 'Rocket',
      },
    ];
    w.customTools = [TOOL_CUSTOM_BASE];
    w.pToolSlot[0] = 1;
    w.usePlayerTool(0, false);
    assert.ok(Number.isFinite(w.pCooldown[0]) && w.pCooldown[0] >= 0.1, `pCooldown must be finite >= 0.1, got ${w.pCooldown[0]}`);
    assert.equal(w.prActive[0], 1);
    assert.ok(Number.isFinite(w.prVelX[0]) && Number.isFinite(w.prVelY[0]) && Number.isFinite(w.prVelZ[0]), 'Projectile vel must be finite');
    assert.ok(Number.isFinite(w.prBlastRadius[0]) && w.prBlastRadius[0] >= 2, 'Projectile blastRadius must be finite');
  }

  // RB-021: BF_VANISHING hidden with bTimer <= 0 (BF_START_HIDDEN / script hide) stays hidden
  {
    const w = new WorldState();
    w.resetPools();
    const vb = w.addBrick(0, 2, 0, 4, 1, 4, 1, 1, 1, MAT_STUDDED, BF_SOLID | BF_VANISHING);
    w.setBrickActive(vb, 0);
    w.bTimer[vb] = 0;
    for (let t = 0; t < 5; t++) stepWorld(w, 1 / 30);
    assert.equal(w.bActive[vb], 0, 'Hidden BF_VANISHING brick with bTimer=0 must remain hidden');
  }

  // RB-022: Seated player takes Acid Flood / hazard fluid damage
  {
    const w = new WorldState();
    w.resetPools();
    const seat = w.addBrick(0, 2, 0, 4, 1, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID | BF_SEAT);
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pHp[0] = 100;
    w.pSeatedBrick[0] = seat;
    w.hazardFluidActive = true;
    w.acidLevel = 10;
    for (let t = 0; t < 10; t++) stepWorld(w, 1 / 30);
    assert.ok(w.pHp[0] < 95, `Seated player submerged in hazard fluid must take damage, hp=${w.pHp[0]}`);
  }

  // RB-023: Non-solid BF_TRUSS East/West climbing preserves X normal
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addBrick(2, 5, 0, 2, 10, 2, 0.6, 0.6, 0.6, MAT_STUDDED, BF_TRUSS);
    w.addBrick(3.5, 5, 0, 1, 10, 4, 0.4, 0.4, 0.4, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosX[0] = 0.0;
    w.pPosY[0] = 0.01;
    w.pPosZ[0] = 0;
    w.pGrounded[0] = 1;
    w.inMoveX[0] = 1; // push East (+X) into West face of ladder
    w.inMoveZ[0] = 0;
    for (let t = 0; t < 20; t++) stepWorld(w, 1 / 30);
    assert.ok(w.pPosY[0] > 1.5, `Player pushing East into non-solid truss must climb upward, y=${w.pPosY[0]}`);
  }

  // RB-024: Substepped OBB stops high-speed falling player from tunneling through thin tilted slab
  {
    const w = new WorldState();
    w.resetPools();
    const slab = w.addBrick(0, 5, 0, 20, 0.3, 20, 0.6, 0.6, 0.6, MAT_STUDDED, BF_SOLID);
    const halfAng = 0.25 * 0.5;
    w.setBrickQuat(slab, Math.sin(halfAng), 0, 0, Math.cos(halfAng));
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosX[0] = 0;
    w.pPosY[0] = 7.0;
    w.pPosZ[0] = 0;
    w.pVelY[0] = -80; // ~2.67 studs per tick
    for (let t = 0; t < 6; t++) stepWorld(w, 1 / 30);
    assert.ok(w.pPosY[0] >= 4.0, `Fast-falling player must not tunnel through thin tilted OBB slab, y=${w.pPosY[0]}`);
  }

  // RB-025 & RB-026: moveNpc pre-move horizontal resolution, Y-substepping thin floor, and no side-wall roof teleport
  {
    const w = new WorldState();
    w.resetPools();
    // Thin floor at y = 0 (thickness 0.3)
    w.addBrick(0, 0, 0, 60, 0.3, 60, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Thin wall at x = 4 (thickness 0.4, height 10)
    w.addBrick(4, 5, 0, 0.4, 10, 10, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();

    // Fast horizontal knockback toward thin wall must NOT pop NPC through to x > 4
    const n1 = w.spawnNpc(2.6, 0.2, 0, encodeNpcParam(NPC_IDLE, 100, 10, 10), 1);
    w.nVelX[n1] = 60; // dx = 2.0 > distance to wall center (1.4)
    stepWorld(w, 1 / 30);
    assert.ok(w.nPosX[n1] < 4.0, `Knocked-back NPC must stay on near side of thin wall, x=${w.nPosX[n1]}`);

    // Fast-falling NPC must NOT tunnel through thin floor
    const n2 = w.spawnNpc(-10, 2.0, 0, encodeNpcParam(NPC_IDLE, 100, 10, 10), 1);
    w.nVelY[n2] = -80;
    for (let t = 0; t < 4; t++) stepWorld(w, 1 / 30);
    assert.ok(w.nPosY[n2] >= 0.0, `Fast-falling NPC must not tunnel through thin floor, y=${w.nPosY[n2]}`);

    // Falling NPC overlapping side of tall wall must NOT teleport onto wall roof (y=10)
    const n3 = w.spawnNpc(3.2, 3.0, 0, encodeNpcParam(NPC_IDLE, 100, 10, 10), 1);
    w.nVelY[n3] = -10;
    stepWorld(w, 1 / 30);
    assert.ok(w.nPosY[n3] < 5.0, `Falling NPC brushing wall side must not roof-teleport, y=${w.nPosY[n3]}`);
  }
});

test('Sub-block B P2/P3 (RB-120..RB-131, RB-284): corner wedge raycast, OBB normal, grid tier, beam blast, seat eject, swim jump, bomb bounce, snowball/pellet, disasters, rounds & client killPlayer', () => {
  // RB-120: Axis-aligned SHAPE_CORNER_WEDGE exact two-plane raycast
  {
    const w = new WorldState();
    w.resetPools();
    const cw = w.addBrick(0, 2, 0, 4, 4, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.bShape[cw] = SHAPE_CORNER_WEDGE;
    w.rebuildSpatialGrid();
    // Ray grazing downward near the (-X, +Z) apex at x = -1.8, z = 1.8 from y = 10 -> should hit near top y ≈ 3.6
    const hit = w.raycastBricks(-1.8, 10, 1.8, 0, -1, 0, 20, false);
    assert.ok(hit && hit.brickIdx === cw, 'Vertical ray onto corner wedge apex must hit');
    assert.ok(Math.abs(hit!.hy - 3.8) < 0.05, `Corner wedge raycast hit Y must match exact slope (expected ~3.8, got ${hit!.hy})`);
  }

  // RB-121: raycastBricksInto returns rotated world-space normal for rotated OBB
  {
    const w = new WorldState();
    w.resetPools();
    const b = w.addBrick(0, 4, 0, 8, 1, 8, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    const ang = Math.PI / 4; // 45 deg around X
    w.setBrickQuat(b, Math.sin(ang * 0.5), 0, 0, Math.cos(ang * 0.5));
    w.rebuildSpatialGrid();
    const hit = w.raycastBricks(0, 12, 0, 0, -1, 0, 20, false);
    assert.ok(hit && hit.brickIdx === b, 'Ray must hit tilted OBB');
    assert.ok(Math.abs(hit!.ny - Math.cos(ang)) < 0.05 && Math.abs(hit!.nz - Math.sin(ang)) < 0.05,
      `Rotated OBB normal must be tilted (expected ny≈0.707, nz≈0.707, got ${hit!.nx},${hit!.ny},${hit!.nz})`);
  }

  // RB-122: updateBrickInGrid clears brickGridTier when brick loses all interactive flags
  {
    const w = new WorldState();
    w.resetPools();
    const b = w.addBrick(0, 2, 0, 4, 4, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();
    assert.ok(w.querySpatialAABB(-3, 0, -3, 3, 5, 3) >= 1);
    w.bFlags[b] = 0;
    w.updateBrickInGrid(b);
    assert.equal(w.querySpatialAABB(-3, 0, -3, 3, 5, 3), 0, 'Non-interactive brick must no longer be returned by querySpatialAABB');
  }

  // RB-123: Custom beam tool with blastRadius > 0 explodes on direct player hit
  {
    const w = new WorldState();
    w.resetPools();
    w.standalonePlace = true;
    const dest = w.addBrick(0, 2, 10, 2, 2, 2, 1, 0, 0, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 0; w.pPosZ[0] = 0; w.pYaw[0] = 0; w.pPitch[0] = 0;
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pPosX[1] = 0; w.pPosY[1] = 0; w.pPosZ[1] = 8; w.pHp[1] = 100;
    w.customToolDefs = [{
      id: '2', name: 'RailBomb', kind: 'beam', shape: 'blaster', colorIdx: 1, accentColorIdx: 2, damage: 25, cooldown: 0.5,
      range: 50, speed: 60, blastRadius: 8, gravityScale: 0, sfx: 'Rocket',
    }];
    w.customTools = [TOOL_CUSTOM_BASE];
    w.pToolSlot[0] = 1;
    let explodedBricks = 0;
    w.usePlayerTool(0, false, { onBrickDestroyed: () => { explodedBricks++; } });
    assert.ok(explodedBricks >= 1 && (w.bActive[dest] === 0 || (w.bFlags[dest] & BF_DYNAMIC) !== 0), 'Beam with blastRadius > 0 must explode on direct player hit');
  }

  // RB-124: Ejecting from overturned VehicleSeat ejects player upward above the seat
  {
    const w = new WorldState();
    w.resetPools();
    const seat = w.addBrick(0, 2, 0, 4, 1, 4, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID | BF_SEAT);
    // Flip 180 degrees around X (upY = -1)
    w.setBrickQuat(seat, 1, 0, 0, 0);
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pSeatedBrick[0] = seat;
    w.inButtons[0] = BTN_JUMP;
    stepWorld(w, 1 / 30);
    assert.equal(w.pSeatedBrick[0], -1);
    assert.ok(w.pPosY[0] > 3.0, `Ejecting from upside-down seat must place player above seat, y=${w.pPosY[0]}`);
  }

  // RB-125: Holding BTN_JUMP at water surface under low ceiling does not spam SFX_JUMP
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, 0, 0, 20, 10, 20, 0.1, 0.5, 0.9, MAT_STUDDED, BF_WATER); // top at y = 5
    w.addBrick(0, 7.9, 0, 20, 1, 20, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID); // ceiling bottom at y = 7.4 (above head 2.4+4.8=7.2)
    w.rebuildSpatialGrid();
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 2.4; w.pPosZ[0] = 0;
    w.inButtons[0] = BTN_JUMP;
    let jumpSfxCount = 0;
    for (let t = 0; t < 10; t++) {
      stepWorld(w, 1 / 30, { onSfx: (id) => { if (id === SFX_JUMP) jumpSfxCount++; } });
    }
    assert.ok(jumpSfxCount <= 1, `Holding BTN_JUMP at water surface under ceiling must not spam SFX_JUMP, got ${jumpSfxCount}`);
  }

  // RB-126: PROJ_BOMB bounces horizontally off vertical wall instead of climbing it
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(5, 5, 0, 2, 10, 10, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.rebuildSpatialGrid();
    const bi = w.spawnProjectile(PROJ_BOMB, 0, 3.5, 5, 0, 30, 0, 0, 3.0);
    stepWorld(w, 1 / 30);
    assert.ok(w.prVelX[bi] < 0, `PROJ_BOMB hitting +X wall must bounce back (vx < 0), got vx=${w.prVelX[bi]}`);
    assert.ok(w.prVelY[bi] <= 0.5, `PROJ_BOMB hitting vertical wall must not hop upward, got vy=${w.prVelY[bi]}`);
  }

  // RB-127: PROJ_SNOWBALL respects pvpDisabled/teamDamageDisabled and sets pLastAttacker
  {
    const w = new WorldState();
    w.resetPools();
    w.pvpDisabled = true;
    w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 0; w.pPosZ[0] = 0;
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pPosX[1] = 4; w.pPosY[1] = 0; w.pPosZ[1] = 0;
    w.spawnProjectile(PROJ_SNOWBALL, 0, 3.0, 2.0, 0, 30, 0, 0, 2.0);
    stepWorld(w, 1 / 30);
    assert.equal(w.pVelX[1], 0, 'Snowball must not knock back when pvpDisabled=true');

    w.pvpDisabled = false;
    w.spawnProjectile(PROJ_SNOWBALL, 0, 3.0, 2.0, 0, 30, 0, 0, 2.0);
    stepWorld(w, 1 / 30);
    assert.ok(w.pVelX[1] > 0 && w.pLastAttacker[1] === 0, 'Snowball hit must apply knockback and credit pLastAttacker');
  }

  // RB-128: PROJ_PELLET breaks joints and triggers collapseUnsupportedBricks
  {
    const w = new WorldState();
    w.resetPools();
    w.addBrick(0, -1, 0, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID); // foundation
    const pillar = w.addBrick(0, 2, 0, 2, 4, 2, 0.8, 0.2, 0.2, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
    const roof = w.addBrick(0, 5, 0, 4, 2, 4, 0.8, 0.8, 0.2, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
    const jRec = w.addJoint({ type: 'weld', brickA: pillar, brickB: roof });
    w.rebuildSpatialGrid();
    w.spawnProjectile(PROJ_PELLET, 0, -2.5, 2, 0, 90, 0, 0, 2.0);
    stepWorld(w, 1 / 30);
    assert.equal(w.bActive[pillar], 0, 'Pellet must destroy destructible pillar');
    assert.equal(jRec.broken, true, 'Pellet brick destruction must break attached joints');
    assert.ok((w.bFlags[roof] & BF_DYNAMIC) !== 0, 'Unsupported roof above chipped pillar must collapse (unanchor)');
  }

  // RB-129: Disaster brick destruction breaks joints, marks team spawn, fires onBrickDestroyed
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_DISASTER;
    w.roundPhase = 'active';
    w.disasterPhase = DISASTER_PHASE_ACTIVE;
    w.disasterType = DISASTER_INFERNO;
    w.fireIgnited = 1;
    w.teamSpawnAlive[0] = 1;
    const sp = w.addBrick(0, 2, 0, 4, 2, 4, 1, 0, 0, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE | BF_TEAM_SPAWN | BF_BURNING, 1, 0);
    w.bTimer[sp] = 0.01;
    w.addBurningBrick(sp);
    const top = w.addBrick(0, 4, 0, 4, 2, 4, 1, 1, 0, MAT_STUDDED, BF_SOLID);
    const jRec = w.addJoint({ type: 'weld', brickA: sp, brickB: top });
    w.rebuildSpatialGrid();
    let cbCount = 0;
    stepWorld(w, 1 / 30, { onBrickDestroyed: () => { cbCount++; } });
    assert.equal(w.bActive[sp], 0, 'Inferno must destroy burned-out destructible brick');
    assert.equal(jRec.broken, true, 'Disaster destruction must break attached joints');
    assert.equal(w.teamSpawnAlive[0], 0, 'Disaster destruction must mark team spawn destroyed');
    assert.equal(cbCount, 1, 'Disaster destruction must fire onBrickDestroyed');
  }

  // RB-130: Solo MODE_SPLEEF player eliminated ends round instead of stalling
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_SPLEEF;
    w.roundPhase = 'active';
    w.roundTimer = 60;
    w.pConnected[0] = 1;
    w.pAlive[0] = 0;
    w.pEliminated[0] = 1;
    stepRoundLogic(w, 1 / 30);
    assert.equal(w.roundPhase, 'ended', 'Solo Spleef player elimination must end round immediately');
  }

  // RB-131: MODE_DOOMSPIRE timeout awards victory to leading team rather than arbitrary lastAlive slot
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_DOOMSPIRE;
    w.roundPhase = 'active';
    w.roundTimer = 0.01;
    w.teamSpawnAlive[0] = 1; // Red alive
    w.teamSpawnAlive[1] = 1; // Blue alive
    w.teamSpawnAlive[2] = 0;
    w.teamSpawnAlive[3] = 0;
    // Red has 2 alive players (slots 0, 1); Blue has 1 alive player (slot 5, highest slot index!)
    w.pConnected[0] = 1; w.pTeam[0] = 0; w.pEliminated[0] = 0;
    w.pConnected[1] = 1; w.pTeam[1] = 0; w.pEliminated[1] = 0;
    w.pConnected[5] = 1; w.pTeam[5] = 1; w.pEliminated[5] = 0;
    stepRoundLogic(w, 1 / 30);
    assert.equal(w.roundPhase, 'ended');
    assert.equal(w.pWins[0], 1, 'Red team member 0 must receive win');
    assert.equal(w.pWins[1], 1, 'Red team member 1 must receive win');
    assert.equal(w.pWins[5], 0, 'Trailing Blue team slot 5 must not steal Doomspire timeout win');
  }

  // RB-284: killPlayer with isClient=true must not mutate pKos/pRoundKos/pEliminated
  {
    const w = new WorldState();
    w.resetPools();
    w.mode = MODE_SPLEEF;
    w.pConnected[0] = 1; w.pAlive[0] = 1;
    w.pConnected[1] = 1; w.pAlive[1] = 1;
    w.killPlayer(1, 0, undefined, true);
    assert.equal(w.pKos[0], 0, 'isClient killPlayer must not mutate pKos');
    assert.equal(w.pRoundKos[0], 0, 'isClient killPlayer must not mutate pRoundKos');
    assert.equal(w.pEliminated[1], 0, 'isClient killPlayer must not mutate pEliminated');
  }
});

test('Sub-block B Bots (RB-103 & RB-276): feeler-halted bots trigger unstuck recovery and standalone disaster places use custom spawn centroid', () => {
  // RB-103: Cornered bot halted by feelers still accumulates stuckTimer and triggers unstuck recovery
  {
    const w = new WorldState();
    w.resetPools();
    w.standalonePlace = true;
    w.addBrick(0, -1, 0, 20, 2, 20, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    // Box in bot tightly on front/left/right (+Z, +X, -X) leaving -Z open behind
    w.addBrick(0, 2, 2.0, 6, 4, 1, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addBrick(2.0, 2, 0, 1, 4, 6, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addBrick(-2.0, 2, 0, 1, 4, 6, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addCheckpoint(0, 0, 15); // target directly behind wall (+Z)
    w.pCheckpoint[1] = -1;
    w.rebuildSpatialGrid();
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1;
    w.pPosX[1] = 0; w.pPosY[1] = 0.01; w.pPosZ[1] = 0; w.pGrounded[1] = 1;
    const bots = new BotController();
    let sawUnstuckMove = false;
    for (let t = 0; t < 40; t++) {
      bots.update(w, 1 / 30);
      if (w.inMoveZ[1] < -0.1) sawUnstuckMove = true;
    }
    assert.ok(sawUnstuckMove, 'Cornered bot halted by feelers must trigger unstuck recovery and back out');
  }

  // RB-276: Standalone disaster place with custom spawn at (-100, 0, -100) must steer around (-100, -100), not z∈[55.5,68.5]
  {
    const w = new WorldState();
    w.resetPools();
    w.standalonePlace = true;
    w.disasterModeEnabled = true;
    w.disasterPhase = DISASTER_PHASE_INTERMISSION;
    w.addBrick(-100, -1, -100, 40, 2, 40, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
    w.addSpawn(-100, 1, -100);
    w.rebuildSpatialGrid();
    w.pConnected[1] = 1; w.pAlive[1] = 1; w.pIsBot[1] = 1;
    w.pPosX[1] = -100; w.pPosY[1] = 0.01; w.pPosZ[1] = -100; w.pGrounded[1] = 1;
    const bots = new BotController();
    bots.update(w, 1 / 30);
    const goalZ = (bots as unknown as { goalZ: Float32Array }).goalZ[1];
    assert.ok(Math.abs(goalZ - (-100)) <= 12, `Standalone disaster bot goalZ must stay near custom spawn -100, got ${goalZ}`);
  }
});
