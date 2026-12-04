import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  stepWorld,
  BF_SOLID,
  BF_DESTRUCTIBLE,
  BF_TEAM_SPAWN,
  BF_CHECKPOINT,
  BF_FINISH,
  BF_SPLEEF,
  BF_START_HIDDEN,
  MAT_STUDDED,
  MAT_SPAWN,
  MODE_HUB,
  TOOL_SWORD,
  TOOL_SLINGSHOT,
  TOOL_SNOWBALL,
  TOOL_CUSTOM_BASE,
  PROJ_PELLET,
  DISASTER_NONE,
  DISASTER_METEOR,
  DISASTER_BLIZZARD,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_GRACE,
  DISASTER_PHASE_ACTIVE,
  DISASTER_PHASE_RECAP,
  EVENT_NONE,
  EVENT_DOUBLE_DISASTER,
  EVENT_LOW_GRAVITY,
  EVENT_TURBO_SPEED,
  GRAVITY,
  MOVE_SPEED,
  JUMP_VEL,
  BTN_USE,
} from './physics';
import { loadCustomPlace } from './maps';
import { BlockScriptRuntime } from './scriptRuntime';
import { BLOCK_SPECS } from '../studio/blockScript';
import type { BlockScriptDoc } from '../../server/types';
import { encodeSnapshotPacket, applySnapshotPacket, encodeScriptHudPacket, PKT_SCRIPT_HUD } from './netcode';
import { BotController } from './bots';

function makeBasePlace(extraBricks: any[] = [], tools: number[] = [TOOL_SWORD, TOOL_SLINGSHOT]) {
  return [
    { x: 0, y: 0, z: 0, sx: 60, sy: 2, sz: 60, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 0, y: 1.5, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID },
    ...extraBricks,
  ];
}

function makeHooks(overrides: Partial<ConstructorParameters<typeof BlockScriptRuntime>[0]> = {}) {
  return {
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    ...overrides,
  };
}

test('physics: BF_START_HIDDEN, WorldState combat/disaster flags reset in resetPools, and setCheckpointAt', () => {
  assert.equal(BF_START_HIDDEN, 1 << 20);

  const w = new WorldState();
  assert.equal(w.pvpDisabled, false);
  assert.equal(w.teamDamageDisabled, false);
  assert.equal(w.disasterModeEnabled, false);

  w.pvpDisabled = true;
  w.teamDamageDisabled = true;
  w.disasterModeEnabled = true;
  w.resetPools();
  assert.equal(w.pvpDisabled, false);
  assert.equal(w.teamDamageDisabled, false);
  assert.equal(w.disasterModeEnabled, false);

  w.setCheckpointAt(3, 10, 5, -20);
  assert.equal(w.cpCount, 4);
  assert.equal(w.cpX[3], 10);
  assert.equal(w.cpY[3], 5);
  assert.equal(w.cpZ[3], -20);

  w.setCheckpointAt(1, 2, 3, 4);
  assert.equal(w.cpCount, 4);
  assert.equal(w.cpX[1], 2);

  // Out-of-bounds ignored safely
  w.setCheckpointAt(-1, 9, 9, 9);
  w.setCheckpointAt(999, 9, 9, 9);
  assert.equal(w.cpCount, 4);
});

test('physics: all 4 damage paths align PvP and friendly-fire rules in standalonePlace + onPlayerKo callback', () => {
  const customToolDefs = [
    {
      id: 'ct-melee', name: 'Test Hammer', kind: 'melee' as const, shape: 'hammer' as const,
      colorIdx: 0, accentColorIdx: 1, damage: 40, cooldown: 0.1, speed: 40, range: 8,
      blastRadius: 0, gravityScale: 0, sfx: 'Slash' as const, giveByDefault: true,
    },
    {
      id: 'ct-beam', name: 'Test Beam', kind: 'beam' as const, shape: 'blaster' as const,
      colorIdx: 0, accentColorIdx: 1, damage: 40, cooldown: 0.1, speed: 80, range: 60,
      blastRadius: 0, gravityScale: 0, sfx: 'Slingshot' as const, giveByDefault: true,
    },
  ];
  const w = new WorldState();
  loadCustomPlace(w, makeBasePlace(), [TOOL_SWORD, TOOL_SLINGSHOT], -28, [], customToolDefs);
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pHp[0] = 100; w.pTeam[0] = 0;
  w.pConnected[1] = 1; w.pAlive[1] = 1; w.pHp[1] = 100; w.pTeam[1] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0; w.pYaw[0] = 0; w.pPitch[0] = 0;
  w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 3;

  // 1) Sword damages enemy in standalonePlace when pvpDisabled=false
  w.pToolSlot[0] = 1; // TOOL_SWORD
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.ok(w.pHp[1] < 100, 'sword should damage enemy in standalonePlace');

  // 2) Sword blocked when pvpDisabled=true
  w.pHp[1] = 100;
  w.pvpDisabled = true;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.pHp[1], 100, 'sword blocked when pvpDisabled=true');

  // 3) Sword blocked on teammate when teamDamageDisabled=true
  w.pvpDisabled = false;
  w.teamDamageDisabled = true;
  w.pTeam[1] = 0;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.pHp[1], 100, 'sword blocked on friendly teammate');

  // 4) triggerExplosion: blocked on teammate, damages enemy, blocked when pvpDisabled (except env owner=-1)
  w.triggerExplosion(0, 3, 3, 10, 0);
  assert.equal(w.pHp[1], 100, 'explosion blocked on friendly teammate');
  w.pTeam[1] = 1;
  w.triggerExplosion(0, 3, 3, 10, 0);
  assert.ok(w.pHp[1] < 100, 'explosion damages enemy in standalonePlace');
  w.pHp[1] = 100;
  w.pvpDisabled = true;
  w.triggerExplosion(0, 3, 3, 10, 0);
  assert.equal(w.pHp[1], 100, 'player explosion blocked when pvpDisabled=true');
  w.triggerExplosion(0, 3, 3, 10, -1);
  assert.ok(w.pHp[1] < 100, 'environmental explosion (owner=-1) still damages when pvpDisabled=true');

  // 5) Custom tool melee & beam respect pvpDisabled and teamDamageDisabled
  w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 3;
  w.pVelX[1] = 0; w.pVelY[1] = 0; w.pVelZ[1] = 0;
  w.pHp[1] = 100; w.pTeam[1] = 0; w.pvpDisabled = false; w.teamDamageDisabled = true;
  w.pToolSlot[0] = 3; // ct-melee
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.pHp[1], 100, 'custom melee blocked on teammate');
  w.pToolSlot[0] = 4; // ct-beam
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.pHp[1], 100, 'custom beam blocked on teammate');

  w.pTeam[1] = 1;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.pHp[1], 60, 'custom beam damages enemy');

  w.pvpDisabled = true;
  w.pCooldown[0] = 0;
  w.usePlayerTool(0, false);
  assert.equal(w.pHp[1], 60, 'custom beam blocked when pvpDisabled=true');

  // 6) PROJ_PELLET respects pvpDisabled and teamDamageDisabled
  w.pHp[1] = 100; w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 6;
  w.pvpDisabled = false; w.teamDamageDisabled = true; w.pTeam[1] = 0;
  w.spawnProjectile(PROJ_PELLET, 0, 0, 4, 4, 0, 0, 60, 2.0);
  stepWorld(w, 1 / 30);
  assert.equal(w.pHp[1], 100, 'pellet blocked on teammate');

  w.pTeam[1] = 1;
  w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 6;
  w.spawnProjectile(PROJ_PELLET, 0, 0, 4, 4, 0, 0, 60, 2.0);
  stepWorld(w, 1 / 30);
  assert.ok(w.pHp[1] < 100, 'pellet damages enemy');

  // 7) onPlayerKo fires on killPlayer with valid killer != victim
  const kos: Array<[number, number]> = [];
  w.pHp[1] = 10; w.pAlive[1] = 1;
  w.killPlayer(1, 0, { onPlayerKo: (k, v) => kos.push([k, v]) });
  assert.deepEqual(kos, [[0, 1]]);
  // Does not fire on self-kill
  w.pAlive[0] = 1; w.pHp[0] = 10;
  w.killPlayer(0, 0, { onPlayerKo: (k, v) => kos.push([k, v]) });
  assert.deepEqual(kos, [[0, 1]]);
});

test('physics: disasterModeEnabled supports immunity, event modifiers, and gated stepDisasters in standalonePlace', () => {
  const w = new WorldState();
  loadCustomPlace(w, makeBasePlace(), []);
  w.pConnected[0] = 1; w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;

  w.disasterModeEnabled = true;
  w.disasterPhase = DISASTER_PHASE_INTERMISSION;
  w.disasterType = DISASTER_METEOR;
  w.disasterEvent = EVENT_LOW_GRAVITY;

  assert.equal(w.isPlayerDisasterImmune(0), true, 'immune during intermission');
  w.applyDisasterEventModifiers();
  assert.equal(w.gravity, GRAVITY, 'low gravity inactive during intermission');

  // Stepping during intermission must NOT advance disasterTimer
  const t0 = w.disasterTimer;
  stepWorld(w, 1 / 30);
  assert.equal(w.disasterTimer, t0, 'stepDisasters gated while disasterPhase !== ACTIVE');

  // Switch to ACTIVE
  w.disasterPhase = DISASTER_PHASE_ACTIVE;
  assert.equal(w.isPlayerDisasterImmune(0), false, 'vulnerable in arena during active phase');
  w.applyDisasterEventModifiers();
  assert.equal(w.gravity, 27.0, 'low gravity active in standalone disaster mode');

  w.disasterEvent = EVENT_TURBO_SPEED;
  w.applyDisasterEventModifiers();
  assert.equal(w.pWalkSpeed[0], 26.0);
  assert.equal(w.pJumpPower[0], 31.0);

  // Lobby Tower immunity
  w.pPosX[0] = 0; w.pPosY[0] = 27; w.pPosZ[0] = 60;
  assert.equal(w.isPlayerDisasterImmune(0), true, 'immune inside lobby tower');

  stepWorld(w, 1 / 30);
  assert.ok(w.disasterTimer > t0, 'stepDisasters runs when disasterPhase === ACTIVE');
});

test('maps & physics: loadCustomPlace clamps (0.25/0.1/0.25), BF_START_HIDDEN, BF_TEAM_SPAWN team, BF_CHECKPOINT index, and BF_FINISH', () => {
  const w = new WorldState();
  const bricks = [
    { x: 0, y: 0, z: 0, sx: 40, sy: 2, sz: 40, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
    // Thin trim brick
    { x: 5, y: 2, z: 5, sx: 0.25, sy: 0.1, sz: 0.25, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
    // Start hidden brick
    { x: 10, y: 2, z: 10, sx: 4, sy: 2, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID | BF_START_HIDDEN, tag: 'map_1' },
    // Team spawns out of order (team 2 and team 1)
    { x: -15, y: 2, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 3, mat: MAT_SPAWN, flags: BF_SOLID | BF_TEAM_SPAWN, param: 2 },
    { x: 15, y: 2, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 4, mat: MAT_SPAWN, flags: BF_SOLID | BF_TEAM_SPAWN, param: 1 },
    // Checkpoint with explicit param index 2
    { x: 0, y: 2, z: -12, sx: 4, sy: 1, sz: 4, colorIdx: 5, mat: MAT_STUDDED, flags: BF_SOLID | BF_CHECKPOINT, param: 2 },
    // Finish pad
    { x: 0, y: 1.5, z: -18, sx: 6, sy: 1, sz: 6, colorIdx: 6, mat: MAT_STUDDED, flags: BF_SOLID | BF_FINISH },
  ];
  loadCustomPlace(w, bricks, []);

  // Size floor: half-extents of thin trim brick
  assert.ok(Math.abs(w.bHalfX[1] - 0.125) < 1e-4, `expected halfX 0.125, got ${w.bHalfX[1]}`);
  assert.ok(Math.abs(w.bHalfY[1] - 0.05) < 1e-4, `expected halfY 0.05, got ${w.bHalfY[1]}`);
  assert.ok(Math.abs(w.bHalfZ[1] - 0.125) < 1e-4, `expected halfZ 0.125, got ${w.bHalfZ[1]}`);

  // BF_START_HIDDEN
  assert.equal(w.bActive[2], 0, 'BF_START_HIDDEN brick starts inactive');

  // Team spawn matching in standalonePlace
  w.pConnected[0] = 1; w.pTeam[0] = 2;
  w.spawnPlayerAtMapSpawn(0);
  assert.ok(Math.abs(w.pPosX[0] - (-15)) < 4, `expected spawn near team 2 (-15), got ${w.pPosX[0]}`);

  // Checkpoint respawn in standalonePlace
  assert.equal(w.cpCount, 3);
  assert.equal(w.cpZ[2], -12);
  w.pCheckpoint[0] = 2;
  w.spawnPlayerAtMapSpawn(0);
  assert.equal(w.pPosZ[0], -12, 'standalonePlace respawns at checkpoint');

  // BF_FINISH trigger in standalonePlace
  let roundEnded = false;
  w.pPosX[0] = 0; w.pPosY[0] = 2.05; w.pPosZ[0] = -18;
  w.pVelX[0] = 0; w.pVelY[0] = -1; w.pVelZ[0] = 0;
  w.roundPhase = 'active';
  for (let i = 0; i < 6; i++) {
    stepWorld(w, 1 / 30, { onRoundEnd: () => { roundEnded = true; } });
  }
  assert.equal(roundEnded, true, 'BF_FINISH should trigger onRoundEnd in standalonePlace');
  assert.equal(w.winnerSlot, 0);
  assert.equal(w.roundPhase, 'ended');
});

test('physics: stepDebris in standalonePlace uses spatial-grid floor check instead of phantom y=0', () => {
  const w = new WorldState();
  // One solid platform at y = 20, nothing at x=40, z=40
  loadCustomPlace(w, [
    { x: 0, y: 20, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
  ], [], -10);

  // Debris above y=20 platform should bounce around y=21+halfY
  const d1 = w.spawnDebris(0, 23, 0, 0, -10, 0, 0.5, 0.5, 0.5, 1, 0, 0);
  // Debris over empty void at (40, 1, 40) should fall straight past y=0 and despawn below killPlaneY
  const d2 = w.spawnDebris(40, 1, 40, 0, -15, 0, 0.5, 0.5, 0.5, 0, 1, 0);

  for (let i = 0; i < 45; i++) {
    stepWorld(w, 1 / 30);
  }
  assert.ok(w.dPosY[d1] >= 20.5, `debris over elevated platform should bounce on it, got y=${w.dPosY[d1]}`);
  assert.equal(w.dActive[d2], 0, 'debris over void should fall below killPlaneY and despawn');
});

test('scriptRuntime & blockScript: new opcodes, hats, reporters, attackerSlot, and FilteringEnabled sandbox', () => {
  // Verify blockScript palette registration
  const requiredOps = [
    'ev_player_ko', 'w_reset_map', 'w_disaster_config', 'w_combat_rules',
    'p_portal_place', 'p_award_badge', 's_player_kos', 's_team_spawn_alive',
  ];
  for (const op of requiredOps) {
    assert.ok(BLOCK_SPECS.some((s) => s.op === op), `BLOCK_SPECS missing ${op}`);
  }

  const w = new WorldState();
  loadCustomPlace(w, [
    { x: 0, y: 0, z: 0, sx: 30, sy: 2, sz: 30, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 0, y: 2, z: -10, sx: 4, sy: 2, sz: 4, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID | BF_TEAM_SPAWN | BF_DESTRUCTIBLE, param: 0, tag: 'red_spawn' },
  ], []);
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pRoundKos[0] = 3;
  w.pConnected[2] = 1; w.pAlive[2] = 1;

  let resetCount = 0;
  const portals: Array<[number, string]> = [];
  const badges: Array<[number, string]> = [];
  const logs: string[] = [];

  const rt = new BlockScriptRuntime(makeHooks({
    onResetMap: () => { resetCount++; },
    onPortalPlace: (slot, placeId) => { portals.push([slot, placeId]); },
    onAwardBadge: (slot, badgeId) => { badges.push([slot, badgeId]); },
    onAnnouncement: (txt) => { logs.push(txt); },
  }));

  const doc: BlockScriptDoc = {
    id: 'test-official',
    name: 'OfficialTest',
    enabled: true,
    runContext: 'server',
    stacks: [
      [
        { id: 'h1', op: 'ev_game_start', fields: {} },
        { id: 'b1', op: 'w_combat_rules', fields: { pvp: 'False', friendlyFire: 'False' } },
        { id: 'b2', op: 'w_disaster_config', fields: { disaster2: 'Blizzard', event: 'Double', phase: '2', fallDamage: 'True', debrisDamage: 'True' } },
        { id: 'b3', op: 'w_reset_map', fields: {} },
      ],
      [
        { id: 'h2', op: 'ev_player_ko', fields: {} },
        { id: 'b4', op: 'p_award_badge', fields: { badge: 'sfoth_champ' } },
        { id: 'b5', op: 'p_portal_place', fields: { place: 'obby' } },
        { id: 'b6', op: 'var_set', fields: { name: 'kos', val: 0 }, inputs: { val: { id: 'r1', op: 's_player_kos', fields: {} } } },
      ],
      [
        { id: 'h3', op: 'ev_brick_destroyed', fields: { tag: 'red_spawn' } },
        { id: 'b7', op: 'p_award_badge', fields: { badge: 'doom_toppler' } },
        { id: 'b8', op: 'var_set', fields: { name: 'redAlive', val: 0 }, inputs: { val: { id: 'r2', op: 's_team_spawn_alive', fields: { team: 'Red' } } } },
      ],
    ],
  };

  rt.loadScripts([doc], 'server');
  rt.triggerGameStart();
  rt.tick(w, 1 / 30);

  assert.equal(w.pvpDisabled, true);
  assert.equal(w.teamDamageDisabled, true);
  assert.equal(w.disasterModeEnabled, true);
  assert.equal(w.disasterType2, DISASTER_BLIZZARD);
  assert.equal(w.disasterEvent, EVENT_DOUBLE_DISASTER);
  assert.equal(w.disasterPhase, DISASTER_PHASE_ACTIVE);
  assert.equal(w.fallDamageEnabled, true);
  assert.equal(w.debrisDamageEnabled, true);
  assert.equal(resetCount, 1);

  // ev_player_ko + s_player_kos + p_award_badge + p_portal_place
  rt.triggerPlayerKo(w, 0);
  rt.tick(w, 1 / 30);
  assert.deepEqual(badges, [[0, 'sfoth_champ']]);
  assert.deepEqual(portals, [[0, 'obby']]);
  assert.equal(rt.getGlobalVar('kos'), 3);

  // s_team_spawn_alive before & after destroying red_spawn, with attackerSlot=2
  w.setBrickActive(1, 0);
  rt.triggerBrickDestroyed(w, 1, 2);
  rt.tick(w, 1 / 30);
  assert.deepEqual(badges[1], [2, 'doom_toppler']);
  assert.equal(rt.getGlobalVar('redAlive'), 0);

  // FilteringEnabled: client mode must block all 5 new SERVER_ONLY_OPS
  const clientDoc: BlockScriptDoc = {
    id: 'test-client-fe',
    name: 'ClientFE',
    enabled: true,
    runContext: 'client',
    stacks: [
      [
        { id: 'ch1', op: 'ev_game_start', fields: {} },
        { id: 'cb1', op: 'w_combat_rules', fields: { pvp: 'True', friendlyFire: 'True' } },
        { id: 'cb2', op: 'w_disaster_config', fields: { phase: '0' } },
        { id: 'cb3', op: 'w_reset_map', fields: {} },
        { id: 'cb4', op: 'p_portal_place', fields: { place: 'spleef' } },
        { id: 'cb5', op: 'p_award_badge', fields: { badge: 'obby_nodeath' } },
      ],
    ],
  };
  rt.loadScripts([clientDoc], 'client');
  rt.triggerGameStart();
  rt.tick(w, 1 / 30);
  assert.equal(resetCount, 1, 'w_reset_map blocked in client mode');
  assert.equal(badges.length, 2, 'p_award_badge blocked in client mode');
  assert.equal(portals.length, 1, 'p_portal_place blocked in client mode');
  assert.equal(w.pvpDisabled, true, 'w_combat_rules blocked in client mode');
  assert.equal(w.disasterPhase, DISASTER_PHASE_ACTIVE, 'w_disaster_config blocked in client mode');
});

test('netcode: applySnapshot handles standalonePlace roundId reload, disasterModeEnabled modifiers, and PKT_SCRIPT_HUD kind 5', () => {
  const srv = new WorldState();
  loadCustomPlace(srv, makeBasePlace(), []);
  srv.roundId = 5;
  srv.disasterModeEnabled = true;
  srv.disasterPhase = DISASTER_PHASE_ACTIVE;
  srv.disasterEvent = EVENT_LOW_GRAVITY;

  const cli = new WorldState();
  loadCustomPlace(cli, makeBasePlace(), []);
  cli.roundId = 4;

  const pkt = encodeSnapshotPacket(srv, 0);
  const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
  let reloadRoundId = -1;
  applySnapshotPacket(view, cli, -1, (_m, _d, _mapId, rId) => {
    reloadRoundId = rId;
  });
  assert.equal(reloadRoundId, 5, 'standalonePlace roundId change triggers onModeChange');
  assert.equal(cli.gravity, 27.0, 'applySnapshot applies disaster event modifiers when disasterModeEnabled=true');

  // PKT_SCRIPT_HUD kind 5 encoding
  const hudPkt = encodeScriptHudPacket(5, 'doomspire');
  assert.equal(hudPkt[0], PKT_SCRIPT_HUD);
  assert.equal(hudPkt[1], 5);
  const lenA = hudPkt[2];
  const decoded = new TextDecoder().decode(hudPkt.subarray(3, 3 + lenA));
  assert.equal(decoded, 'doomspire');
});

test('bots: standalonePlace AI plays Obby, Spleef, and armed combat safely', () => {
  const bots = new BotController();

  // 1) Obby standalonePlace: bot walks toward checkpoint/finish
  const wObby = new WorldState();
  loadCustomPlace(wObby, [
    { x: 0, y: 0, z: 0, sx: 40, sy: 2, sz: 40, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 0, y: 1, z: -20, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID | BF_CHECKPOINT, param: 0 },
    { x: 0, y: 1, z: -40, sx: 6, sy: 1, sz: 6, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID | BF_FINISH },
  ], []);
  wObby.pConnected[1] = 1; wObby.pIsBot[1] = 1; wObby.pAlive[1] = 1;
  wObby.pPosX[1] = 0; wObby.pPosY[1] = 2; wObby.pPosZ[1] = 0;
  bots.update(wObby, 1 / 30);
  assert.ok(wObby.inMoveZ[1] < -0.5, `Obby bot should walk toward -Z checkpoint, got mz=${wObby.inMoveZ[1]}`);

  // 2) Spleef standalonePlace: bot targets active BF_SPLEEF tile
  const wSpleef = new WorldState();
  loadCustomPlace(wSpleef, [
    { x: 10, y: 0, z: 0, sx: 4, sy: 1, sz: 4, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID | BF_SPLEEF },
  ], [TOOL_SNOWBALL]);
  wSpleef.pConnected[1] = 1; wSpleef.pIsBot[1] = 1; wSpleef.pAlive[1] = 1;
  wSpleef.pPosX[1] = 0; wSpleef.pPosY[1] = 2; wSpleef.pPosZ[1] = 0;
  bots.update(wSpleef, 1 / 30);
  assert.ok(wSpleef.inMoveX[1] > 0.5, `Spleef bot should move toward active tile at +X, got mx=${wSpleef.inMoveX[1]}`);

  // 3) Combat standalonePlace: armed bot engages nearby enemy
  const wFight = new WorldState();
  loadCustomPlace(wFight, makeBasePlace(), [TOOL_SWORD]);
  wFight.pConnected[0] = 1; wFight.pIsBot[0] = 0; wFight.pAlive[0] = 1; wFight.pTeam[0] = 0;
  wFight.pConnected[1] = 1; wFight.pIsBot[1] = 1; wFight.pAlive[1] = 1; wFight.pTeam[1] = 1;
  wFight.pPosX[0] = 0; wFight.pPosY[0] = 2; wFight.pPosZ[0] = 3;
  wFight.pPosX[1] = 0; wFight.pPosY[1] = 2; wFight.pPosZ[1] = 0;
  wFight.pToolSlot[1] = 1;
  bots.update(wFight, 1 / 30);
  assert.ok((wFight.inButtons[1] & BTN_USE) !== 0 || wFight.inMoveZ[1] > 0.3, 'Combat bot should move/attack enemy');
});
