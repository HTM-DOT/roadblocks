import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import { startServer } from '../../server/index';
import { RoadblocksRepository } from '../../server/db';
import { ServerGameRoom } from '../../server/gameRoom';
import { packBricks, unpackBricks, type OfficialPlaceJson, type PublishedPlaceRecord } from '../../server/types';
import { defaultAvatar } from '../engine/avatar';
import { buildCorridorRound } from './obbyCorridor';
import {
  WorldState,
  stepWorld,
  BF_CLICKABLE,
  BF_SOLID,
  DISASTER_ACID,
  DISASTER_PHASE_ACTIVE,
  DISASTER_PHASE_INTERMISSION,
} from '../engine/physics';
import { loadCustomPlace } from '../engine/maps';
import { BlockScriptRuntime } from '../engine/scriptRuntime';
import { NetworkManager, encodeScriptHudPacket, PKT_SCRIPT_HUD, PKT_WELCOME } from '../engine/netcode';
import { ALL_BADGES, PLACES, type PlaceId } from './places';
import { OFFICIAL_PLACE_JSON_BY_ID, getOfficialPlaceRecord } from './officialPlaces';

async function withTempRepo<T>(fn: (repo: RoadblocksRepository) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-official-test-'));
  const prevData = process.env.DATA_FILE;
  process.env.DATA_FILE = path.join(dir, 'db.json');
  try {
    const repo = await RoadblocksRepository.init();
    return await fn(repo);
  } finally {
    if (prevData === undefined) delete process.env.DATA_FILE;
    else process.env.DATA_FILE = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Official Places JSON & getOfficialPlaceRecord: all 6 places match OfficialPlaceJson schema', () => {
  const expectedIds: PlaceId[] = ['crossroads', 'obby', 'sfoth', 'doomspire', 'disaster', 'spleef'];
  for (const id of expectedIds) {
    const raw: OfficialPlaceJson = OFFICIAL_PLACE_JSON_BY_ID[id];
    assert.ok(raw, `missing official JSON for ${id}`);
    assert.equal(raw.format, 'roadblocks-place-v1');
    assert.equal(raw.id, id);
    assert.equal(raw.copyLocked, false);
    assert.equal(raw.cameraPoses.length, 3);
    assert.ok(raw.packedBricks.rows.length > 0, `${id} should have packed bricks`);

    const rec = getOfficialPlaceRecord(id);
    assert.ok(rec, `getOfficialPlaceRecord(${id}) should return a record`);
    assert.equal(rec.id, id);
    assert.equal(rec.copyLocked, false);
    assert.equal(rec.brickCount, raw.packedBricks.rows.length);
    assert.equal(rec.thumbDataUrl, '');
  }
});

test('Express API: GET /api/places/:id serves Official Places with copyLocked:false + live counters, and POST /api/places preserves phys.cd', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-api-official-'));
  const dataFile = path.join(dir, 'db.json');
  const prevData = process.env.DATA_FILE;
  process.env.DATA_FILE = dataFile;

  const { httpServer, repo } = await startServer(0, {
    attachWs: false,
    disableRateLimit: true,
  });

  try {
    const port = (httpServer.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    // Seed official counters for crossroads
    repo.state.officialCounters['crossroads'] = { visits: 42, likes: 11, dislikes: 2, favorites: 7 };

    // 1. GET /api/places/crossroads returns 200 with full scripts, copyLocked:false, and live counters
    const offRes = await fetch(`${base}/api/places/crossroads`);
    assert.equal(offRes.status, 200);
    const offJson = (await offRes.json()) as { place: PublishedPlaceRecord };
    assert.equal(offJson.place.id, 'crossroads');
    assert.equal(offJson.place.copyLocked, false);
    assert.equal(offJson.place.visits, 42);
    assert.equal(offJson.place.likes, 11);
    assert.equal(offJson.place.dislikes, 2);
    assert.equal(offJson.place.favorites, 7);
    assert.ok((offJson.place.scripts?.length ?? 0) > 0, 'official place should include scripts');
    assert.ok((offJson.place.packedBricks?.rows.length ?? 0) > 0, 'official place should include packedBricks');

    // 2. Register a user and publish a place with clickDist (phys.cd)
    const regRes = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `ClickT${Date.now().toString(36).slice(-5)}`, password: 'password123' }),
    });
    assert.equal(regRes.status, 201);
    const { token } = (await regRes.json()) as { token: string };

    const packed = packBricks([
      { x: 0, y: 0, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 0, mat: 0, flags: BF_SOLID },
      { x: 4, y: 2, z: 0, sx: 2, sy: 2, sz: 2, colorIdx: 3, mat: 0, flags: BF_SOLID | BF_CLICKABLE, clickDist: 48 },
      { x: 8, y: 2, z: 0, sx: 2, sy: 2, sz: 2, colorIdx: 3, mat: 0, flags: BF_SOLID | BF_CLICKABLE, clickDist: 999 },
    ]);

    const pubRes = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: 'ClickDist Place',
        description: 'Testing clickDist preservation',
        genre: 'Social',
        maxPlayers: 8,
        tools: [1],
        packedBricks: packed,
        copyLocked: false,
      }),
    });
    assert.equal(pubRes.status, 201);
    const { place: published } = (await pubRes.json()) as { place: { id: string } };

    const getRes = await fetch(`${base}/api/places/${published.id}`);
    assert.equal(getRes.status, 200);
    const { place: fetched } = (await getRes.json()) as { place: PublishedPlaceRecord };
    const unpacked = unpackBricks(fetched.packedBricks);
    assert.equal(unpacked[1].clickDist, 48);
    assert.equal(unpacked[2].clickDist, 256, 'clickDist should be clamped to 256');
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (prevData === undefined) delete process.env.DATA_FILE;
    else process.env.DATA_FILE = prevData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ServerGameRoom: loads Official Place JSON, handles w_reset_map, unicast p_portal_place, and strict placeId-checked p_award_badge', async () => {
  await withTempRepo((repo) => {
    // Create a test user
    const userId = 'usr-badge-test';
    repo.state.users[userId] = {
      id: userId,
      username: 'BadgeHunter',
      usernameLower: 'badgehunter',
      passwordHash: 'x',
      salt: 'y',
      createdAt: Date.now(),
      lastLoginDate: '2026-12-04',
      tix: 100,
      roadbux: 10,
      bio: '',
      statusBlurb: '',
      avatar: defaultAvatar(),
      customTShirtId: null,
      ownedHats: [0],
      ownedFaces: [0],
      ownedTShirts: [0],
      ownedCustomTShirts: [],
      badges: {},
      favorites: [],
      votes: {},
      stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
    };

    const unicast: Array<{ clientId: string; kind: number; data: Uint8Array }> = [];
    const broadcasts: Array<{ kind: number; data: Uint8Array }> = [];
    const notifications: Array<{ userId: string; payload: unknown }> = [];

    const room = new ServerGameRoom(
      'srv-obby-1',
      'obby',
      repo,
      {
        sendBinaryToClient: (clientId, data) => unicast.push({ clientId, kind: data[0], data: new Uint8Array(data) }),
        broadcastBinaryToRoom: (data) => broadcasts.push({ kind: data[0], data: new Uint8Array(data) }),
      },
      false,
      {
        onNotifyUser: (uid, payload) => notifications.push({ userId: uid, payload }),
      }
    );

    try {
      // Loaded from official JSON => standalonePlace === true
      assert.equal(room.world.standalonePlace, true);
      // Corridor of Hell: base pads + 9 sessions of roughly 7-9 bricks each (round 0 builds ~75).
      assert.ok(room.world.brickCount > 60, `corridor round should load its sessions, got ${room.world.brickCount}`);

      room.addPlayer('c1', 0, userId, 'BadgeHunter', defaultAvatar());
      room.addPlayer('c2', 1, null, 'GuestPlayer', defaultAvatar());
      unicast.length = 0;

      // Test p_award_badge via scriptRuntime hook:
      // 1) Valid badge for 'obby' ('obby_nodeath') should be awarded once to authenticated user
      const obbyBadge = ALL_BADGES.find((b) => b.id === 'obby_nodeath')!;
      assert.ok(obbyBadge);

      room.scriptRuntime.loadScripts([
        {
          id: 'sc-test',
          name: 'Test',
          enabled: true,
          runContext: 'server',
          stacks: [
            [
              { id: 'h1', op: 'ev_player_chat', fields: { text: 'grant_valid' } },
              { id: 'b1', op: 'p_award_badge', fields: { badge: 'obby_nodeath' } },
            ],
            [
              { id: 'h2', op: 'ev_player_chat', fields: { text: 'grant_wrong_place' } },
              { id: 'b2', op: 'p_award_badge', fields: { badge: 'doom_toppler' } },
            ],
            [
              { id: 'h3', op: 'ev_player_chat', fields: { text: 'do_portal' } },
              { id: 'b3', op: 'p_portal_place', fields: { place: 'sfoth' } },
            ],
            [
              { id: 'h4', op: 'ev_player_chat', fields: { text: 'do_reset' } },
              { id: 'b4', op: 'w_reset_map', fields: {} },
            ],
          ],
        },
      ], 'server');

      // Trigger valid badge for slot 0 (authenticated)
      room.scriptRuntime.triggerChat(0, 'grant_valid');
      room.stepServerTick();
      assert.equal(repo.state.users[userId].badges['obby_nodeath'], true);
      assert.equal(repo.state.users[userId].tix, 100 + obbyBadge.rewardTix);
      assert.equal(repo.state.users[userId].roadbux, 10 + obbyBadge.rewardBux);
      assert.equal(notifications.length, 1);
      assert.equal(notifications[0].userId, userId);

      // Re-triggering same badge must not double-grant
      room.scriptRuntime.triggerChat(0, 'grant_valid');
      room.stepServerTick();
      assert.equal(repo.state.users[userId].tix, 100 + obbyBadge.rewardTix);
      assert.equal(notifications.length, 1);

      // Triggering a badge from another place ('doom_toppler' in 'obby') must be BLOCKED
      room.scriptRuntime.triggerChat(0, 'grant_wrong_place');
      room.stepServerTick();
      assert.equal(repo.state.users[userId].badges['doom_toppler'], undefined);
      assert.equal(notifications.length, 1);

      // Triggering valid badge for guest (slot 1) must be skipped cleanly
      room.scriptRuntime.triggerChat(1, 'grant_valid');
      room.stepServerTick();
      assert.equal(notifications.length, 1);

      // Test p_portal_place: sends PKT_SCRIPT_HUD kind 5 unicast ONLY to slot 0 ('c1')
      unicast.length = 0;
      room.scriptRuntime.triggerChat(0, 'do_portal');
      room.stepServerTick();
      const portalPkts = unicast.filter((u) => u.kind === PKT_SCRIPT_HUD && u.data[1] === 5);
      assert.equal(portalPkts.length, 1);
      assert.equal(portalPkts[0].clientId, 'c1');
      const lenA = portalPkts[0].data[2];
      const textA = new TextDecoder().decode(portalPkts[0].data.subarray(3, 3 + lenA));
      assert.equal(textA, 'sfoth');

      // Test w_reset_map: increments roundId and sends fresh PKT_WELCOME to all connected clients
      const prevRoundId = room.world.roundId;
      unicast.length = 0;
      room.scriptRuntime.triggerChat(0, 'do_reset');
      room.stepServerTick();
      assert.equal(room.world.roundId, (prevRoundId + 1) & 0xff);
      const welcomes = unicast.filter((u) => u.kind === PKT_WELCOME);
      assert.equal(welcomes.length, 2, 'both connected clients should receive fresh PKT_WELCOME');
    } finally {
      room.dispose();
    }
  });
});

test('Offline store.awardBadge: validates placeId, credits rewards once, and rejects cross-place badges', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  const { store } = await import('./store');

  const startTix = store.get().tix;
  const startBux = store.get().roadbux;
  const def = ALL_BADGES.find((b) => b.id === 'spleef_drop')!;
  assert.ok(def);

  // Wrong placeId must be rejected
  assert.equal(store.awardBadge('crossroads', 'spleef_drop'), null);
  assert.equal(store.get().badges['spleef_drop'], undefined);

  // Matching placeId grants once
  const granted = store.awardBadge('spleef', 'spleef_drop');
  assert.ok(granted);
  assert.equal(granted.id, 'spleef_drop');
  assert.equal(store.get().badges['spleef_drop'], true);
  assert.equal(store.get().tix, startTix + def.rewardTix);
  assert.equal(store.get().roadbux, startBux + def.rewardBux);

  // Second call is idempotent (returns null, no double credit)
  assert.equal(store.awardBadge('spleef', 'spleef_drop'), null);
  assert.equal(store.get().tix, startTix + def.rewardTix);
});

function makeScriptHooks(overrides: Partial<ConstructorParameters<typeof BlockScriptRuntime>[0]> = {}) {
  return {
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    ...overrides,
  };
}

function findBrickByTag(world: WorldState, tag: string): number {
  for (let i = 0; i < world.brickCount; i++) {
    if (world.getBrickTag(i) === tag) return i;
  }
  return -1;
}

test('Regression (Crossroads): actual JSON p_portal_place scripts fire onPortalPlace for all 5 portals', () => {
  const raw = OFFICIAL_PLACE_JSON_BY_ID['crossroads'];
  const world = new WorldState();
  loadCustomPlace(world, unpackBricks(raw.packedBricks), raw.tools, raw.killPlaneY, raw.joints, raw.customTools);
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;

  const portalEvents: Array<{ slot: number; placeId: string }> = [];
  const rt = new BlockScriptRuntime(makeScriptHooks({
    onPortalPlace: (slot, placeId) => portalEvents.push({ slot, placeId }),
  }));
  rt.loadScripts(raw.scripts, 'solo');

  const expected: Array<[string, string]> = [
    ['portal_obby', 'obby'],
    ['portal_sfoth', 'sfoth'],
    ['portal_doomspire', 'doomspire'],
    ['portal_disaster', 'disaster'],
    ['portal_spleef', 'spleef'],
  ];

  for (const [tag, expectedPlaceId] of expected) {
    const bIdx = findBrickByTag(world, tag);
    assert.ok(bIdx >= 0, `expected brick with tag ${tag}`);
    rt.triggerBrickTouched(world, 0, bIdx);
    rt.tick(world, 1 / 30);
    assert.ok(
      portalEvents.some((e) => e.slot === 0 && e.placeId === expectedPlaceId),
      `touching ${tag} should trigger onPortalPlace('${expectedPlaceId}')`
    );
  }
});

test('Regression (Doomspire): actual JSON ev_game_start sets teamDamageDisabled=true and ev_brick_destroyed awards doom_toppler', () => {
  const raw = OFFICIAL_PLACE_JSON_BY_ID['doomspire'];
  const world = new WorldState();
  loadCustomPlace(world, unpackBricks(raw.packedBricks), raw.tools, raw.killPlaneY, raw.joints, raw.customTools);
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;

  const badges: Array<{ slot: number; badgeId: string }> = [];
  const rt = new BlockScriptRuntime(makeScriptHooks({
    onAwardBadge: (slot, badgeId) => badges.push({ slot, badgeId }),
  }));
  rt.loadScripts(raw.scripts, 'solo');

  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(world.teamDamageDisabled, true, 'Doomspire ev_game_start must disable friendly fire');
  assert.equal(world.pvpDisabled, false, 'Doomspire ev_game_start must keep PvP enabled');

  const doomBrickIdx = findBrickByTag(world, 'doom_brick');
  assert.ok(doomBrickIdx >= 0, 'expected doom_brick in Doomspire');
  rt.triggerBrickDestroyed(world, doomBrickIdx, 0);
  rt.tick(world, 1 / 30);
  assert.ok(
    badges.some((b) => b.slot === 0 && b.badgeId === 'doom_toppler'),
    'destroying a doom_brick should award doom_toppler'
  );
});

test('Regression (Disaster): actual JSON ev_game_start sets pvpDisabled + disasterModeEnabled, and active DISASTER_ACID initializes acidLevel >= -3.0 and damages submerged player', () => {
  const raw = OFFICIAL_PLACE_JSON_BY_ID['disaster'];
  const world = new WorldState();
  loadCustomPlace(world, unpackBricks(raw.packedBricks), raw.tools, raw.killPlaneY, raw.joints, raw.customTools);
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;

  const rt = new BlockScriptRuntime(makeScriptHooks());
  rt.loadScripts(raw.scripts, 'solo');

  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  // Step once more so broadcast 'run_round' executes its opening w_disaster_config
  rt.tick(world, 1 / 30);
  assert.equal(world.pvpDisabled, true, 'Disaster ev_game_start must disable PvP');
  assert.equal(world.disasterModeEnabled, true, 'Disaster round must enable disasterModeEnabled');
  assert.equal(world.disasterPhase, DISASTER_PHASE_INTERMISSION);
  assert.equal(world.acidLevel, -18.0, 'Intermission must reset acidLevel to -18.0');

  // Execute w_disaster_config (Active) + w_disaster (Rising Acid) via BlockScriptRuntime
  const acidRt = new BlockScriptRuntime(makeScriptHooks());
  acidRt.loadScripts([
    {
      id: 'sc-acid-test',
      name: 'Acid Test',
      enabled: true,
      runContext: 'server',
      stacks: [
        [
          { id: 'h1', op: 'ev_game_start', fields: {} },
          {
            id: 'cfg1',
            op: 'w_disaster_config',
            fields: {
              disaster2: 'None',
              event: 'None',
              phase: 'Active',
              fallDamage: 'True',
              debrisDamage: 'True',
            },
          },
          { id: 'd1', op: 'w_disaster', fields: { kind: 'Rising Acid' } },
        ],
      ],
    },
  ], 'solo');
  acidRt.triggerGameStart();
  acidRt.tick(world, 1 / 30);

  assert.equal(world.disasterPhase, DISASTER_PHASE_ACTIVE);
  assert.equal(world.isActiveDisaster(DISASTER_ACID), true);
  assert.ok(world.acidLevel >= -3.0, `active DISASTER_ACID should initialize acidLevel >= -3.0, got ${world.acidLevel}`);

  // Place player submerged below acidLevel - 0.3 and above killPlaneY (-12)
  world.pPosX[0] = 0;
  world.pPosY[0] = world.acidLevel - 2.0;
  world.pPosZ[0] = 0;
  world.pVelX[0] = 0;
  world.pVelY[0] = 0;
  world.pVelZ[0] = 0;
  world.pHp[0] = 100;

  stepWorld(world, 1 / 30);
  assert.ok(world.pHp[0] < 100, `submerged player should take acid damage, hp=${world.pHp[0]}`);
});

test('Regression (Obby): loadCustomPlace registers ONLY 4 start spawns (excluding checkpoints) and ServerGameRoom.resetMapForNewRound resets pCheckpoint to -1', async () => {
  const raw = OFFICIAL_PLACE_JSON_BY_ID['obby'];
  const world = new WorldState();
  loadCustomPlace(world, buildCorridorRound(unpackBricks(raw.packedBricks), 0), raw.tools, raw.killPlaneY, raw.joints, raw.customTools);

  assert.equal(world.spawnCount, 4, `Obby should register exactly 4 start spawns, got ${world.spawnCount}`);
  assert.equal(world.cpCount, 9, `Obby should register 9 checkpoints, got ${world.cpCount}`);

  // Verify none of the registered start spawns coincide with cp_0..cp_8
  for (let cp = 0; cp < 9; cp++) {
    const cpBrick = findBrickByTag(world, `cp_${cp}`);
    assert.ok(cpBrick >= 0, `expected checkpoint brick cp_${cp}`);
    const cx = world.bPosX[cpBrick];
    const cz = world.bPosZ[cpBrick];
    for (let s = 0; s < world.spawnCount; s++) {
      const dist = Math.hypot(world.spawnX[s] - cx, world.spawnZ[s] - cz);
      assert.ok(dist > 1.0, `spawn #${s} should not be registered at checkpoint cp_${cp}`);
    }
  }

  // Verify ServerGameRoom.resetMapForNewRound resets pCheckpoint[slot] to -1
  await withTempRepo((repo) => {
    const room = new ServerGameRoom(
      'srv-obby-cp-reset',
      'obby',
      repo,
      {
        sendBinaryToClient: () => {},
        broadcastBinaryToRoom: () => {},
      },
      false
    );
    try {
      room.addPlayer('c1', 0, null, 'Runner', defaultAvatar());
      room.world.pCheckpoint[0] = 3;
      room.scriptRuntime.loadScripts([
        {
          id: 'sc-reset-cp',
          name: 'Reset CP',
          enabled: true,
          runContext: 'server',
          stacks: [
            [
              { id: 'h1', op: 'ev_player_chat', fields: { text: 'reset_now' } },
              { id: 'r1', op: 'w_reset_map', fields: {} },
            ],
          ],
        },
      ], 'server');
      room.scriptRuntime.triggerChat(0, 'reset_now');
      room.stepServerTick();
      assert.equal(room.world.pCheckpoint[0], -1, 'resetMapForNewRound must reset pCheckpoint[slot] to -1');
    } finally {
      room.dispose();
    }
  });
});

test('Regression (LAN Host): NetworkManager.sendRawToSlot unicasts only to the matching peer slot', () => {
  const world = new WorldState();
  const net = new NetworkManager(world, {
    onStatusChange: () => {},
    onPeerCountChange: () => {},
    onChat: () => {},
    onRoundSync: () => {},
  });
  (net as any).role = 'host';

  const sentToSlot1: Uint8Array[] = [];
  const sentToSlot2: Uint8Array[] = [];
  (net as any).peers = [
    { id: 'p1', slot: 1, lastSeq: 0, lastSeenMs: 0, dc: { readyState: 'open', send: (b: Uint8Array) => sentToSlot1.push(b) } },
    { id: 'p2', slot: 2, lastSeq: 0, lastSeenMs: 0, dc: { readyState: 'open', send: (b: Uint8Array) => sentToSlot2.push(b) } },
  ];

  const pkt = encodeScriptHudPacket(5, 'spleef');
  net.sendRawToSlot(2, pkt);

  assert.equal(sentToSlot1.length, 0, 'slot 1 peer must NOT receive unicast meant for slot 2');
  assert.equal(sentToSlot2.length, 1, 'slot 2 peer must receive the unicast packet');
  assert.deepEqual(sentToSlot2[0], pkt);
});

test('Block 2 SUB4 (RB-226/RB-227/RB-228): official place loaders return isolated clones and PLACES rules match quests.ts payouts', async () => {
  const { getOfficialPlaceRecord } = await import('./officialPlaces/index');
  const { loadOfficialPlaceRecord } = await import('./officialPlaces/lazy');
  const { PLACE_BY_ID } = await import('./places');

  // RB-226: getOfficialPlaceRecord clones mutable fields
  const recA = getOfficialPlaceRecord('crossroads');
  assert.ok(recA);
  const origScriptCount = recA.scripts!.length;
  const origBrickRows = recA.packedBricks!.rows.length;
  recA.scripts!.push({ id: 'mut-1', name: 'Mutated', enabled: true, stacks: [] });
  recA.packedBricks!.rows.pop();
  recA.thumbCamera.eye = [999, 999, 999];
  const recB = getOfficialPlaceRecord('crossroads');
  assert.ok(recB);
  assert.equal(recB.scripts!.length, origScriptCount, 'getOfficialPlaceRecord must not leak scripts mutations');
  assert.equal(recB.packedBricks!.rows.length, origBrickRows, 'getOfficialPlaceRecord must not leak packedBricks mutations');
  assert.notDeepEqual(recB.thumbCamera.eye, [999, 999, 999], 'getOfficialPlaceRecord must not leak thumbCamera mutations');

  // RB-227: loadOfficialPlaceRecord clones mutable fields
  const lazyA = await loadOfficialPlaceRecord('obby');
  assert.ok(lazyA);
  const origLazyScripts = lazyA.scripts!.length;
  lazyA.scripts!.push({ id: 'mut-lazy', name: 'MutatedLazy', enabled: true, stacks: [] });
  const lazyB = await loadOfficialPlaceRecord('obby');
  assert.ok(lazyB);
  assert.equal(lazyB.scripts!.length, origLazyScripts, 'loadOfficialPlaceRecord must not leak scripts mutations');

  // RB-228: PLACES reward copy matches computeSessionRewardRaw (+4 Tix/KO, +15 Tix Obby)
  assert.ok(PLACE_BY_ID.crossroads.rules.some((r) => r.includes('+4 Tix per KO')), 'Crossroads rules must state +4 Tix per KO');
  assert.ok(PLACE_BY_ID.obby.rules.some((r) => r.includes('+15 Tix')), 'Obby rules must state +15 Tix');
});
