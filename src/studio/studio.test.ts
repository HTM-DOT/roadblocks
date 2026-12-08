import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { RoadblocksStudioEngine, STUDIO_PARTS, MAX_STUDIO_BRICKS, makeCarDemoTemplate } from './studio';
import { buildGuiPreset, hotkeyError, type GuiPresetKind } from './guiEditor';
import { isGameIcon } from '../ui/gameIcons';
import { sanitizeGui } from '../engine/gui';
import {
  WorldState,
  stepWorld,
  MAT_STUDDED,
  MAT_NEON,
  MAT_SMOOTH,
  MAT_WATER,
  BF_SOLID,
  BF_KILL,
  BF_MOVING,
  BF_WATER,
  BF_SEAT,
  BF_DYNAMIC,
  BF_CLICKABLE,
  BTN_USE,
  BTN_AIM,
  TOOL_ROCKET,
  TOOL_CUSTOM_BASE,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  TAG_OP_MAT,
  TAG_OP_SCALE,
  TAG_OP_ROTATE,
} from '../engine/physics';
import { loadCustomPlace } from '../engine/maps';
import { BlockScriptRuntime } from '../engine/scriptRuntime';
import { defaultAvatar } from '../engine/avatar';
import {
  PKT_CLICK_BRICK,
  encodeTagOpsPacket,
  applyTagOpsPacket,
  encodeClickBrickPacket,
  encodeSnapshotPacket,
  applySnapshotPacket,
} from '../engine/netcode';
import { CUSTOM_TOOL_PRESETS } from './toolEditor';
import { BLOCK_SPECS, SCRIPT_TEMPLATES } from './blockScript';
import { RPG_HUD_GUI } from './rpgHudTemplate';
import { packBricks, unpackBricks, sanitizePlaceForPlay, type BlockNode, type PublishedPlaceRecord } from '../../server/types';
import { PlaytestDataStore } from '../engine/playtestDataStore';
import { RoadblocksRepository } from '../../server/db';
import { ServerGameRoom } from '../../server/gameRoom';

function makeHeadlessStudio(): RoadblocksStudioEngine {
  return new RoadblocksStudioEngine(null as unknown as HTMLCanvasElement, [], () => {}, []);
}

test('Studio Palette: includes new geometry/gameplay parts (Cylinder, Sphere, CornerWedge, Water, Seat, Vanish, Button)', () => {
  const ids = new Set(STUDIO_PARTS.map((p) => p.id));
  for (const req of ['cylinder', 'sphere', 'corner_wedge', 'water', 'seat', 'vanish', 'button'] as const) {
    assert.ok(ids.has(req), `Missing palette part ${req}`);
  }
  const st = makeHeadlessStudio();
  st.addBrickDirect({ x: 0, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_CYLINDER });
  st.addBrickDirect({ x: 6, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_SPHERE });
  st.addBrickDirect({ x: 12, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 4, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_CORNER_WEDGE });
  assert.equal(st.bricks.length, 5); // 2 baseplate bricks + 3 new parts
  assert.equal(st.bricks[2].shape, SHAPE_CYLINDER);
  assert.equal(st.bricks[3].shape, SHAPE_SPHERE);
  assert.equal(st.bricks[4].shape, SHAPE_CORNER_WEDGE);
  st.dispose();
});

test('Studio Actions: copy/paste, mirror (with wedge rotY flip), drop to ground, align, distribute, stack, recolor, undo/redo', () => {
  const st = makeHeadlessStudio();
  // Keep only a flat floor (0..1 -> top = 0) and replace template cleanly
  st.replaceAllBricks([
    { x: 0, y: -1, z: 0, sx: 80, sy: 2, sz: 80, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'floor' },
    { x: -10, y: 12, z: 4, sx: 4, sy: 4, sz: 4, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE, rotY: 1, tag: 'ramp' },
    { x: 10, y: 8, z: 4, sx: 4, sy: 4, sz: 4, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'box' },
  ]);

  // 1. Drop to ground puts bottom of brick #1 (sy=4 => y=10..14) onto floor top y=0 => y=2
  st.selectedIdx = 1;
  assert.equal(st.dropSelectedToGround(), 1);
  assert.equal(st.bricks[1].y, 2);

  // Undo restores y=12, Redo returns y=2
  st.undo();
  assert.equal(st.bricks[1].y, 12);
  st.redo();
  assert.equal(st.bricks[1].y, 2);

  // 2. Copy & Paste preserves tag/shape and selects new brick
  st.selectedIdx = 1;
  assert.equal(st.copySelected(), 1);
  assert.equal(st.pasteClipboard(2, 0, 0), 1);
  assert.equal(st.bricks.length, 4);
  assert.equal(st.bricks[3].x, -8);
  assert.equal(st.bricks[3].tag, 'ramp');

  // 3. Mirror across X swaps brick positions around center and flips wedge rotY 1 <-> 3
  st.selectedIndices = new Set([1, 2]);
  assert.equal(st.mirrorSelected('x'), 2);
  assert.equal(st.bricks[1].x, 10);
  assert.equal(st.bricks[2].x, -10);
  assert.equal(st.bricks[1].rotY, 3);

  // 4. Align minY + Distribute X
  st.addBrickDirect({ x: 0, y: 20, z: 4, sx: 4, sy: 4, sz: 4, colorIdx: 5, mat: MAT_STUDDED, flags: BF_SOLID });
  st.selectedIndices = new Set([1, 2, 4]);
  assert.equal(st.alignSelected('minY'), 3);
  assert.equal(st.bricks[4].y, 2);
  // Distribute X spaces middle brick #4 halfway between -10 and +10 -> 0
  st.bricks[4].x = 6;
  assert.equal(st.distributeSelected('x'), 1);
  assert.equal(st.bricks[4].x, 0);

  // 5. Stack & ReplaceColor (brick #2 was aligned down to y=2)
  st.selectedIdx = 2;
  assert.equal(st.stackSelected(3, 'y', 1), 3);
  assert.equal(st.bricks[st.bricks.length - 1].y, 2 + 3 * (4 + 1));
  assert.ok(st.replaceColor(3, 9) >= 2);
  assert.equal(st.bricks[2].colorIdx, 9);

  st.dispose();
});

test('Studio Command Bar: parses select, move, scale, mirror, drop, mat, flag, motion, joint, cam, stats, help & errors', () => {
  const st = makeHeadlessStudio();
  st.replaceAllBricks([
    { x: 0, y: -1, z: 0, sx: 60, sy: 2, sz: 60, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'ground' },
    { x: 4, y: 10, z: 0, sx: 2, sy: 2, sz: 2, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'crate' },
    { x: 10, y: 14, z: 0, sx: 2, sy: 2, sz: 2, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'crate' },
  ]);

  assert.equal(st.runCommand('select tag crate').ok, true);
  assert.equal(st.selectedIndices.size, 2);

  assert.equal(st.runCommand('mat neon').ok, true);
  assert.equal(st.bricks[1].mat, MAT_NEON);

  assert.equal(st.runCommand('kill on').ok, true);
  assert.ok((st.bricks[1].flags & BF_KILL) !== 0);

  assert.equal(st.runCommand('water on').ok, true);
  assert.ok((st.bricks[1].flags & BF_WATER) !== 0);

  assert.equal(st.runCommand('motion y 8 2').ok, true);
  assert.ok((st.bricks[1].flags & BF_MOVING) !== 0);
  assert.equal(st.bricks[1].moveAxis, 2);
  assert.equal(st.bricks[1].moveAmp, 8);

  assert.equal(st.runCommand('joint spring 150').ok, true);
  assert.equal(st.joints.length, 1);
  assert.equal(st.joints[0].type, 'spring');

  assert.equal(st.runCommand('move 2 -2 0').ok, true);
  assert.equal(st.bricks[1].x, 6);

  assert.equal(st.runCommand('cam top').ok, true);
  assert.ok(st.camPitch < -1.0);

  assert.equal(st.runCommand('help').ok, true);
  assert.equal(st.runCommand('stats').ok, true);
  assert.equal(st.runCommand('not_a_cmd').ok, false);

  st.dispose();
});

test('ScriptRuntime: new World/Sensing/Operator blocks execute cleanly in Solo & Authoritative modes', () => {
  const w = new WorldState();
  w.resetPools();
  const b = w.addBrick(10, 2, 0, 4, 2, 4, 1, 1, 1, MAT_STUDDED, BF_SOLID);
  w.setBrickTag(b, 'target');
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;

  let hudStat = '';
  const tagOps: Array<{ op: number; tag: string; a: number; b: number; c: number }> = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: (_l, v) => { hudStat = v; },
    onAwardTix: () => {},
    onTagOp: (op, tag, a, bb, c) => tagOps.push({ op, tag, a, b: bb, c }),
  });

  rt.loadScripts([
    {
      id: 'new-blocks',
      name: 'new-blocks',
      enabled: true,
      stacks: [[
        { id: 'h1', op: 'ev_game_start', fields: {} },
        { id: 'w1', op: 'w_set_material', fields: { tag: 'target', mat: 'Neon' } },
        { id: 'w2', op: 'w_scale_bricks', fields: { tag: 'target', sx: 8, sy: 6, sz: 4 } },
        { id: 'w3', op: 'w_rotate_bricks', fields: { tag: 'target', turns: 1 } },
        {
          id: 'u1',
          op: 'ui_hud_stat',
          fields: { label: 'Dist', val: '0' },
          inputs: {
            val: {
              id: 'c1',
              op: 'op_clamp',
              fields: { val: 0, min: 1, max: 12 },
              inputs: {
                val: {
                  id: 'r1',
                  op: 'op_round',
                  fields: { fn: 'round', a: 0 },
                  inputs: { a: { id: 'd1', op: 's_dist_to_tag', fields: { tag: 'target' } } },
                },
              },
            },
          },
        },
      ]],
    },
  ]);

  rt.triggerGameStart();
  rt.tick(w, 1 / 30);

  assert.equal(w.bMat[b], MAT_NEON);
  assert.equal(w.bHalfX[b], 4);
  assert.equal(w.bHalfY[b], 3);
  assert.equal(w.bHalfZ[b], 2);
  assert.equal(w.bRotY[b], 1);
  assert.equal(hudStat, '10');
  assert.equal(tagOps.length, 3);

  // Verify binary PKT_TAG_OP roundtrip for TAG_OP_MAT, TAG_OP_SCALE, TAG_OP_ROTATE
  const client = new WorldState();
  client.resetPools();
  const cb = client.addBrick(10, 2, 0, 4, 2, 4, 1, 1, 1, MAT_STUDDED, BF_SOLID);
  client.setBrickTag(cb, 'target');
  const pkt = encodeTagOpsPacket([
    { op: TAG_OP_MAT, tag: 'target', a: MAT_SMOOTH, b: 0, c: 0 },
    { op: TAG_OP_SCALE, tag: 'target', a: 10, b: 8, c: 6 },
    { op: TAG_OP_ROTATE, tag: 'target', a: 2, b: 0, c: 0 },
  ]);
  const applied = applyTagOpsPacket(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength), pkt, client);
  assert.equal(applied, 3);
  assert.equal(client.bMat[cb], MAT_SMOOTH);
  assert.equal(client.bHalfX[cb], 5);
  assert.equal(client.bHalfY[cb], 4);
  assert.equal(client.bHalfZ[cb], 3);
  assert.equal(client.bRotY[cb], 2);
});

test('Sensing & Operators: all 17 new blocks + nested expression evaluation + click shop template', () => {
  const ops = new Set(BLOCK_SPECS.map((s) => s.op));
  for (const req of [
    's_player_speed', 's_player_grounded', 's_player_team', 's_player_tool',
    's_player_count', 's_sim_time', 's_tag_count', 's_brick_coord',
    's_player_near_tag', 's_last_clicked_tag', 's_last_event_data',
    'op_trig', 'op_minmax', 'op_lerp', 'op_str_cmp', 'op_str_len', 'op_random_float',
    'ev_brick_clicked', 'ev_custom_tool', 'p_give_custom_tool',
  ]) {
    assert.ok(ops.has(req), `Missing block spec ${req}`);
  }
  assert.ok(SCRIPT_TEMPLATES.some((t) => t.id === 'tpl_click_shop'), 'Missing tpl_click_shop template');

  const w = new WorldState();
  w.resetPools();
  const b1 = w.addBrick(12, 4, -8, 2, 2, 2, 1, 1, 1, MAT_STUDDED, BF_SOLID);
  w.setBrickTag(b1, 'crate');
  const b2 = w.addBrick(14, 4, -8, 2, 2, 2, 1, 1, 1, MAT_STUDDED, BF_SOLID);
  w.setBrickTag(b2, 'crate');
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 11; w.pPosY[0] = 4; w.pPosZ[0] = -8;
  w.pVelX[0] = 3; w.pVelZ[0] = 4;
  w.pGrounded[0] = 1;
  w.pTeam[0] = 2;
  w.pToolSlot[0] = 1;
  w.customTools = [TOOL_ROCKET];
  w.pConnected[1] = 1;
  w.pAlive[1] = 0;
  w.simTime = 12.5;

  const stats: Record<string, string> = {};
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: (l, v) => { stats[l] = v; },
    onAwardTix: () => {},
  });

  rt.loadScripts([
    {
      id: 'sense-ops',
      name: 'sense-ops',
      enabled: true,
      stacks: [[
        { id: 'h1', op: 'ev_game_start', fields: {} },
        { id: 'u1', op: 'ui_hud_stat', fields: { label: 'speed', val: '0' }, inputs: { val: { id: 'e1', op: 's_player_speed', fields: {} } } },
        { id: 'u2', op: 'ui_hud_stat', fields: { label: 'grounded', val: '0' }, inputs: { val: { id: 'e2', op: 's_player_grounded', fields: {} } } },
        { id: 'u3', op: 'ui_hud_stat', fields: { label: 'team', val: '0' }, inputs: { val: { id: 'e3', op: 's_player_team', fields: {} } } },
        { id: 'u4', op: 'ui_hud_stat', fields: { label: 'tool', val: '' }, inputs: { val: { id: 'e4', op: 's_player_tool', fields: {} } } },
        { id: 'u5', op: 'ui_hud_stat', fields: { label: 'pcount', val: '0' }, inputs: { val: { id: 'e5', op: 's_player_count', fields: {} } } },
        { id: 'u6', op: 'ui_hud_stat', fields: { label: 'alive', val: '0' }, inputs: { val: { id: 'e6', op: 's_alive_count', fields: {} } } },
        { id: 'u7', op: 'ui_hud_stat', fields: { label: 'simt', val: '0' }, inputs: { val: { id: 'e7', op: 's_sim_time', fields: {} } } },
        { id: 'u8', op: 'ui_hud_stat', fields: { label: 'tagc', val: '0' }, inputs: { val: { id: 'e8', op: 's_tag_count', fields: { tag: 'crate' } } } },
        { id: 'u9', op: 'ui_hud_stat', fields: { label: 'coord', val: '0' }, inputs: { val: { id: 'e9', op: 's_brick_coord', fields: { tag: 'crate', axis: 'x' } } } },
        { id: 'u10', op: 'ui_hud_stat', fields: { label: 'near', val: '0' }, inputs: { val: { id: 'e10', op: 's_player_near_tag', fields: { tag: 'crate', dist: 5 } } } },
        {
          id: 'u11',
          op: 'ui_hud_stat',
          fields: { label: 'nested', val: '0' },
          inputs: {
            val: {
              id: 'n1',
              op: 'op_lerp',
              fields: { a: 0, b: 100, t: 0.5 },
              inputs: {
                a: { id: 'n2', op: 'op_minmax', fields: { fn: 'min', a: 20, b: 50 } },
                b: { id: 'n3', op: 'op_minmax', fields: { fn: 'max', a: 40, b: 80 } },
              },
            },
          },
        },
        { id: 'u12', op: 'ui_hud_stat', fields: { label: 'trig', val: '0' }, inputs: { val: { id: 'e12', op: 'op_trig', fields: { fn: 'cos', a: 0 } } } },
        { id: 'u13', op: 'ui_hud_stat', fields: { label: 'strcmp', val: '0' }, inputs: { val: { id: 'e13', op: 'op_str_cmp', fields: { fn: 'contains', a: 'Roadblocks', b: 'block' } } } },
        { id: 'u14', op: 'ui_hud_stat', fields: { label: 'strlen', val: '0' }, inputs: { val: { id: 'e14', op: 'op_str_len', fields: { a: 'Studio' } } } },
        { id: 'u15', op: 'ui_hud_stat', fields: { label: 'rng', val: '0' }, inputs: { val: { id: 'e15', op: 'op_random_float', fields: { min: 10, max: 20 } } } },
      ]],
    },
  ]);

  rt.triggerGameStart();
  rt.tick(w, 1 / 30);

  assert.equal(stats.speed, '5');
  assert.equal(stats.grounded, 'true');
  assert.equal(stats.team, 'Yellow');
  assert.equal(stats.tool, 'Rocket');
  assert.equal(stats.pcount, '2');
  assert.equal(stats.alive, '1');
  assert.equal(stats.simt, '12.5');
  assert.equal(stats.tagc, '2');
  assert.equal(stats.coord, '12');
  assert.equal(stats.near, 'true');
  assert.equal(stats.nested, '50'); // lerp(min(20,50)=20, max(40,80)=80, 0.5) = 50
  assert.equal(stats.trig, '1');
  assert.equal(stats.strcmp, 'true');
  assert.equal(stats.strlen, '6');
  const rngVal = Number(stats.rng);
  assert.ok(rngVal >= 10 && rngVal <= 20);
});

test('ClickDetector: Studio command, packBricks persistence, raycast, PKT_CLICK_BRICK server validation & ev_brick_clicked', async () => {
  const st = makeHeadlessStudio();
  assert.ok(STUDIO_PARTS.some((p) => p.id === 'clicker'));
  st.addBrickDirect({ x: 0, y: 2, z: 12, sx: 4, sy: 4, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID });
  st.selectedIdx = 2;
  st.selectedIndices = new Set([2]);
  const res = st.runCommand('clickable on 24');
  assert.equal(res.ok, true);
  assert.ok((st.bricks[2].flags & BF_CLICKABLE) !== 0);
  assert.equal(st.bricks[2].clickDist, 24);

  const packed = packBricks(st.bricks);
  const unpacked = unpackBricks(packed);
  assert.ok((unpacked[2].flags & BF_CLICKABLE) !== 0);
  assert.equal(unpacked[2].clickDist, 24);
  st.dispose();

  // Packet roundtrip
  const pkt = encodeClickBrickPacket(7);
  assert.equal(pkt[0], PKT_CLICK_BRICK);
  assert.equal(new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength).getUint16(1, true), 7);

  // World raycast + ScriptRuntime click event
  const w = new WorldState();
  w.resetPools();
  const btn = w.addBrick(0, 3, -10, 4, 4, 4, 2, 1, 1, MAT_NEON, BF_SOLID);
  w.setBrickTag(btn, 'shop_btn');
  w.setBrickClickable(btn, true, 24);

  const hit = w.raycastBricks(0, 3, 0, 0, 0, -1, 100, true);
  assert.ok(hit !== null);
  assert.equal(hit.brickIdx, btn);

  let clickedTag = '';
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: (_l, v) => { clickedTag = v; },
    onAwardTix: () => {},
  });
  rt.loadScripts([
    {
      id: 'click-test',
      name: 'click-test',
      enabled: true,
      stacks: [[
        { id: 'hc', op: 'ev_brick_clicked', fields: { tag: 'shop_btn' } },
        { id: 'uc', op: 'ui_hud_stat', fields: { label: 'clicked', val: '' }, inputs: { val: { id: 'sc', op: 's_last_clicked_tag', fields: {} } } },
      ]],
    },
  ]);
  rt.triggerBrickClicked(w, 0, btn);
  rt.tick(w, 1 / 30);
  assert.equal(clickedTag, 'shop_btn');

  // ServerGameRoom validates distance & fires server script onClick
  const tmpDb = path.join(os.tmpdir(), `rb-click-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  const repo = await RoadblocksRepository.init();
  try {
    const user = repo.createUser('ClickTester', 'secret1234', 0);
    const startTix = user.tix;
    const place: PublishedPlaceRecord = {
      id: 'click-place',
      creatorId: user.id,
      creatorName: 'ClickTester',
      title: 'Click Place',
      description: '',
      genre: 'Obby',
      maxPlayers: 8,
      tools: [1],
      brickCount: 3,
      packedBricks: packBricks([
        { x: 0, y: 0, z: 0, sx: 64, sy: 2, sz: 64, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
        { x: 0, y: 3, z: -8, sx: 4, sy: 4, sz: 4, colorIdx: 3, mat: MAT_NEON, flags: BF_SOLID | BF_CLICKABLE, clickDist: 20, tag: 'btn' },
        { x: 0, y: 3, z: -80, sx: 4, sy: 4, sz: 4, colorIdx: 3, mat: MAT_NEON, flags: BF_SOLID | BF_CLICKABLE, clickDist: 10, tag: 'far' },
      ]),
      scripts: [
        {
          id: 'srv-click',
          name: 'SrvClick',
          enabled: true,
          runContext: 'server',
          stacks: [[
            { id: 'hb', op: 'ev_brick_clicked', fields: { tag: 'btn' } },
            { id: 'at', op: 'p_award_tix', fields: { amt: 4 } },
          ]],
        },
      ],
      joints: [],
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
      'wsrv-click',
      place.id,
      repo,
      { sendBinaryToClient: () => {}, broadcastBinaryToRoom: () => {} },
      false
    );
    room.addPlayer('c1', 0, user.id, user.username, defaultAvatar());
    room.world.pPosX[0] = 0;
    room.world.pPosY[0] = 3;
    room.world.pPosZ[0] = 0;

    // Out-of-range click must be rejected
    room.handleClientBinary('c1', encodeClickBrickPacket(2));
    room.stepServerTick();
    assert.equal(user.tix, startTix);

    // In-range click must succeed. Script Tix needs 20s in room and recent input; award runs under the economy lock.
    const clickPlayer = (room as unknown as { players: Map<string, { joinedAtMs: number; lastActiveInputMs: number }> }).players.get('c1')!;
    clickPlayer.joinedAtMs = Date.now() - 30_000;
    clickPlayer.lastActiveInputMs = Date.now();
    room.handleClientBinary('c1', encodeClickBrickPacket(1));
    room.stepServerTick();
    await repo.withEconomyLock(() => {});
    // p_award_tix amt 4 is clamped to SCRIPT_TIX_MAX_PER_CALL (3) by the economy rules
    assert.equal(user.tix, startTix + 3);
    room.dispose();
  } finally {
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
});

test('Weapon Aiming: stepWorld snaps pYaw/pPitch before firing Rocket on the exact tick', () => {
  const w = new WorldState();
  w.resetPools();
  w.addBrick(0, 0, 0, 128, 2, 128, 1, 1, 1, MAT_STUDDED, BF_SOLID);
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  w.pYaw[0] = 0;
  w.customTools = [TOOL_ROCKET];
  w.pToolSlot[0] = 1;

  w.inMoveX[0] = 0;
  w.inMoveZ[0] = 0;
  w.inYaw[0] = Math.PI / 2;
  w.inPitch[0] = 0.15;
  w.inButtons[0] = BTN_AIM | BTN_USE;
  stepWorld(w, 1 / 30);

  assert.ok(Math.abs(w.pYaw[0] - Math.PI / 2) < 0.01, `Expected pYaw ~ PI/2, got ${w.pYaw[0]}`);
  const activeProj = w.prActive.reduce((s, v) => s + v, 0);
  assert.equal(activeProj, 1, 'Rocket should spawn on the same tick');
  assert.ok(Math.abs(w.prVelX[0]) > 20, `Expected strong X velocity, got ${w.prVelX[0]}`);
});

test('Custom Tool Creator: loadCustomPlace, execution categories, p_give_custom_tool, ev_custom_tool & 4-bit slot sync', () => {
  const w = new WorldState();
  const defs = CUSTOM_TOOL_PRESETS.slice(0, 5).map((p) => p.make());
  assert.equal(defs.length, 5);

  loadCustomPlace(
    w,
    [{ x: 0, y: 0, z: 0, sx: 64, sy: 2, sz: 64, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID }],
    [],
    -28,
    [],
    defs
  );
  assert.equal(w.customToolDefs.length, 5);
  assert.ok(w.customTools !== null && w.customTools.length === 5);
  assert.equal(w.customTools[0], TOOL_CUSTOM_BASE);

  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  w.pToolSlot[0] = 5;

  const snap = encodeSnapshotPacket(w, 42);
  const client = new WorldState();
  client.resetPools();
  client.pConnected[0] = 1;
  applySnapshotPacket(new DataView(snap.buffer, snap.byteOffset, snap.byteLength), client, 1);
  assert.equal(client.pToolSlot[0], 5, '4-bit pToolSlot (slot 5) must survive binary snapshot roundtrip');

  let toolData = '';
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: (_l, v) => { toolData = v; },
    onAwardTix: () => {},
  });
  rt.loadScripts([
    {
      id: 'tool-script',
      name: 'tool-script',
      enabled: true,
      stacks: [[
        { id: 'ht', op: 'ev_custom_tool', fields: { event: 'fire_laser' } },
        { id: 'pg', op: 'p_give_custom_tool', fields: { name: defs[0].name } },
        { id: 'ut', op: 'ui_hud_stat', fields: { label: 'evt', val: '' }, inputs: { val: { id: 'ed', op: 's_last_event_data', fields: {} } } },
      ]],
    },
  ]);

  w.pToolSlot[0] = 0;
  rt.triggerCustomToolUsed(0, defs[0].name, 'fire_laser');
  rt.tick(w, 1 / 30);
  assert.equal(toolData, 'fire_laser');
  assert.equal(w.pToolSlot[0], 1, 'p_give_custom_tool should equip matching custom tool slot');

  w.pYaw[0] = 0;
  w.pPitch[0] = 0;
  let customFired = '';
  const callbacks = {
    onCustomToolUse: (_slot: number, toolName: string) => { customFired = toolName; },
  };
  const projIdx = defs.findIndex((d) => d.kind === 'projectile' || d.kind === 'explosive');
  assert.ok(projIdx >= 0);
  w.pToolSlot[0] = projIdx + 1;
  w.pCooldown[0] = 0;
  w.inMoveX[0] = 0;
  w.inMoveZ[0] = 0;
  w.inYaw[0] = 0;
  w.inPitch[0] = 0;
  w.inButtons[0] = BTN_USE;
  stepWorld(w, 1 / 30, callbacks);
  assert.equal(customFired, defs[projIdx].name);
  const activeProj = w.prActive.reduce((s, v) => s + v, 0);
  assert.ok(activeProj >= 1, 'Custom projectile/explosive tool should spawn a projectile');
});

test('Studio incremental world patching avoids resetPools on in-place edits and updates world SoA directly', () => {
  assert.equal(MAX_STUDIO_BRICKS, 60_000);
  const mk = (x: number, y: number, z: number) => ({ x, y, z, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID });
  const studio = new RoadblocksStudioEngine(null as any, [mk(0, 1, 0), mk(10, 1, 0)], () => {});
  (studio as any).syncWorldFromBricks();
  assert.equal((studio as any).worldDirty, false);
  assert.equal((studio as any).world.brickCount, 2);

  let resetCalls = 0;
  const origReset = (studio as any).world.resetPools.bind((studio as any).world);
  (studio as any).world.resetPools = () => {
    resetCalls++;
    return origReset();
  };

  studio.selectedIdx = 0;
  studio.nudgeSelected(4, 2, -2);
  assert.equal((studio as any).worldDirty, false, 'In-place move must not flag full worldDirty rebuild');
  assert.equal(resetCalls, 0, 'In-place move must not call world.resetPools()');
  assert.equal((studio as any).world.bPosX[0], 4);
  assert.equal((studio as any).world.bPosY[0], 3);
  assert.equal((studio as any).world.bPosZ[0], -2);
  assert.equal((studio as any).world.bPosX[1], 10);

  studio.addBrickDirect(mk(20, 1, 0));
  assert.equal((studio as any).worldDirty, true, 'Adding a brick must mark worldDirty for full sync');
});

test('Persistent world flag: round-trips when true and defaults to false when omitted', () => {
  const base = {
    id: 'pw-place',
    creatorId: 'owner-1',
    creatorName: 'Owner',
    title: 'PW',
    description: '',
    genre: 'Social',
    maxPlayers: 8,
    tools: [],
    packedBricks: packBricks([]),
    brickCount: 0,
    scripts: [],
    joints: [],
    copyLocked: false,
    thumbCamera: { eye: [0, 0, 0], target: [0, 0, 0] },
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: 1,
    updatedAt: 1,
  } as unknown as PublishedPlaceRecord;
  assert.equal(sanitizePlaceForPlay({ ...base, persistentWorld: true }, 'owner-1').persistentWorld, true);
  assert.equal(sanitizePlaceForPlay({ ...base, persistentWorld: true }, 'someone-else').persistentWorld, true);
  assert.equal(sanitizePlaceForPlay(base, 'owner-1').persistentWorld, false);
});

test('Playtest DataStore: saves/loads player keys, ranks leaderboards, clear() wipes everything', () => {
  const store = new PlaytestDataStore();
  const h = store.hooks();
  h.onDataStoreSave!(0, 'coins', 5);
  h.onDataStoreSave!(0, 'name', 'Ana');
  h.onDataStoreSave!(1, 'coins', 9);
  h.onDataStoreSave!(0, 'bad', Number.NaN);
  assert.equal(h.onDataStoreLoad!(0, 'coins'), 5);
  assert.equal(h.onDataStoreLoad!(1, 'coins'), 9);
  assert.equal(h.onDataStoreLoad!(0, 'name'), 'Ana');
  assert.equal(h.onDataStoreLoad!(0, 'bad'), undefined);
  h.onDataStoreSave!(0, 'long', 'x'.repeat(400));
  assert.equal((h.onDataStoreLoad!(0, 'long') as string).length, 256);

  h.onLeaderboardSet!(0, 'wins', 3);
  h.onLeaderboardSet!(1, 'wins', 7);
  h.onLeaderboardSet!(1, 'wins', 2); // overwrites, like the server board
  assert.equal(h.onLeaderboardTopScore!('wins', 1), 3);
  assert.equal(h.onLeaderboardTopName!('wins', 1), 'Player 1');
  assert.equal(h.onLeaderboardRank!(0, 'wins'), 1);
  assert.equal(h.onLeaderboardRank!(1, 'wins'), 2);
  assert.equal(h.onLeaderboardRank!(5, 'wins'), 0);
  assert.equal(h.onLeaderboardTopScore!('wins', 9), 0);

  store.clear();
  assert.equal(h.onDataStoreLoad!(0, 'coins'), undefined);
  assert.equal(h.onLeaderboardTopScore!('wins', 1), 0);
  assert.equal(h.onLeaderboardRank!(0, 'wins'), 0);
});

test('hotkeyError rejects W and multi-char keys, accepts z and empty', () => {
  assert.equal(hotkeyError(''), null);
  assert.equal(hotkeyError('z'), null);
  assert.equal(hotkeyError('Z'), null);
  assert.ok(hotkeyError('W'));
  assert.ok(hotkeyError('w'));
  assert.ok(hotkeyError('AB'));
  assert.ok(hotkeyError('#'));
});

test('sanitizeGui round-trip keeps an editor-shaped ability bar with Z/X/C buttons', () => {
  const base = { anchor: 'tl', x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0 };
  const bar = [
    { ...base, id: 'g1', name: 'AbilityBar', kind: 'frame', x: 30, y: 85, w: 40, h: 12 },
    { ...base, id: 'g2', name: 'AbilityZ', kind: 'button', parent: 'g1', key: 'Z', icon: 'flame' },
    { ...base, id: 'g3', name: 'AbilityX', kind: 'button', parent: 'g1', key: 'x', icon: 'ice' },
    { ...base, id: 'g4', name: 'AbilityC', kind: 'button', parent: 'g1', key: 'C', icon: 'lightning' },
  ];
  const once = sanitizeGui(JSON.parse(JSON.stringify(bar)));
  const twice = sanitizeGui(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice, once);
  const buttons = twice.filter((e) => e.kind === 'button' && e.parent === 'g1');
  assert.equal(buttons.length, 3);
  assert.deepEqual(buttons.map((b) => b.key), ['Z', 'X', 'C']);
});

test('RPG HUD template references only element names present in its sample GUI', () => {
  const tpl = SCRIPT_TEMPLATES.find((t) => t.id === 'tpl_rpg_hud');
  assert.ok(tpl, 'Missing RPG HUD template');
  const names = new Set(RPG_HUD_GUI.map((e) => e.name));
  const refs: string[] = [];
  const walk = (node: BlockNode | null | undefined): void => {
    if (!node) return;
    if (node.op.startsWith('gui_') || node.op.startsWith('ev_gui_')) {
      for (const key of ['name', 'grid'] as const) {
        const v = node.fields[key];
        if (typeof v === 'string') refs.push(v);
      }
    }
    for (const input of Object.values(node.inputs ?? {})) walk(input);
    node.body?.forEach(walk);
    node.elseBody?.forEach(walk);
  };
  for (const stack of tpl.build().stacks) stack.forEach(walk);
  assert.ok(refs.length >= 6, 'Template should reference the GUI');
  for (const ref of refs) assert.ok(names.has(ref), `Template references unknown GUI element "${ref}"`);
});

test('RPG_HUD_GUI survives sanitizeGui unchanged', () => {
  const clean = sanitizeGui(RPG_HUD_GUI);
  assert.equal(clean.length, RPG_HUD_GUI.length);
  assert.deepEqual(clean.map((e) => e.name), RPG_HUD_GUI.map((e) => e.name));
  assert.deepEqual(clean, RPG_HUD_GUI);
  for (const e of RPG_HUD_GUI) {
    if (e.icon !== undefined) assert.ok(isGameIcon(e.icon), `${e.name} has unknown icon ${e.icon}`);
    if (e.key !== undefined) assert.equal(hotkeyError(e.key), null, `${e.name} has bad key ${e.key}`);
  }
  const byName = new Map(RPG_HUD_GUI.map((e) => [e.name, e]));
  for (const name of ['AbilityBar', 'CoinFrame', 'InventoryPanel']) {
    assert.equal(byName.get(name)?.style, 'classic-navy', `${name} must use classic-navy`);
  }
  for (const name of ['AbilityZ', 'AbilityX', 'AbilityC']) {
    assert.equal(byName.get(name)?.style, 'classic-btn', `${name} must use classic-btn`);
  }
  assert.equal(byName.get('BagButton')?.style, 'classic-btn-amber', 'BagButton must use classic-btn-amber');
  for (const name of ['CooldownZ', 'CooldownX', 'CooldownC']) {
    assert.equal(byName.get(name)?.style, 'classic-bar', `${name} must use classic-bar`);
  }
  assert.equal(byName.get('Slot')?.style, 'classic-pill', 'Slot must use classic-pill');
});

test('RPG_HUD_GUI root boxes keep clear of the platform top bar and tool hotbar', () => {
  const H: Record<string, 'L' | 'C' | 'R'> = { tl: 'L', l: 'L', bl: 'L', tr: 'R', r: 'R', br: 'R', t: 'C', c: 'C', b: 'C' };
  const V: Record<string, 'T' | 'M' | 'B'> = { tl: 'T', t: 'T', tr: 'T', l: 'M', c: 'M', r: 'M', bl: 'B', b: 'B', br: 'B' };
  for (const e of RPG_HUD_GUI.filter((g) => g.parent === undefined)) {
    const left = H[e.anchor] === 'R' ? e.x - e.w : H[e.anchor] === 'C' ? e.x - e.w / 2 : e.x;
    const top = V[e.anchor] === 'B' ? e.y - e.h : V[e.anchor] === 'M' ? e.y - e.h / 2 : e.y;
    const bottom = top + e.h;
    // Keeps the template clear of the platform top bar (first ~8%).
    assert.ok(top >= 8, `${e.name} top ${top}% is under the platform top bar`);
    // Keeps the template clear of the tool hotbar (bottom-center, above 88%).
    if (left < 60 && left + e.w > 40) assert.ok(bottom <= 88, `${e.name} bottom ${bottom}% is under the tool hotbar`);
  }
});

test('RPG_HUD_GUI boxes stay inside their parent (anchor-point coords, 0..100%)', () => {
  const H: Record<string, 'L' | 'C' | 'R'> = { tl: 'L', l: 'L', bl: 'L', tr: 'R', r: 'R', br: 'R', t: 'C', c: 'C', b: 'C' };
  const V: Record<string, 'T' | 'M' | 'B'> = { tl: 'T', t: 'T', tr: 'T', l: 'M', c: 'M', r: 'M', bl: 'B', b: 'B', br: 'B' };
  for (const e of RPG_HUD_GUI) {
    const left = H[e.anchor] === 'R' ? e.x - e.w : H[e.anchor] === 'C' ? e.x - e.w / 2 : e.x;
    const top = V[e.anchor] === 'B' ? e.y - e.h : V[e.anchor] === 'M' ? e.y - e.h / 2 : e.y;
    assert.ok(left >= 0 && left + e.w <= 100, `${e.name} x-span ${left}..${left + e.w} outside parent`);
    assert.ok(top >= 0 && top + e.h <= 100, `${e.name} y-span ${top}..${top + e.h} outside parent`);
  }
});

test('GuiEditor buildGuiPreset creates sanitized, non-colliding Roadblocks-styled templates', () => {
  const kinds: GuiPresetKind[] = ['hud-panel', 'status-grid', 'progress-card', 'action-btn', 'info-card'];
  let all = [] as ReturnType<typeof sanitizeGui>;
  for (const kind of kinds) {
    const added = buildGuiPreset(all, kind);
    assert.ok(added.length >= 1, `${kind} produces elements`);
    assert.ok(added.some((e) => e.style && e.style !== 'flat'), `${kind} uses native Roadblocks style`);
    for (const e of added) {
      if (e.icon !== undefined) assert.ok(isGameIcon(e.icon), `${kind} icon ${e.icon} must be valid`);
      if (e.kind === 'text' && e.style === 'classic-pill') {
        assert.equal(e.oh, 28, `${kind} text pill ${e.name} must use oh: 28`);
      }
      if ((e.name.startsWith('PanelTitle') || e.name.startsWith('InfoTitle')) && e.text) {
        assert.notEqual(e.text, e.text.toUpperCase(), `${kind} title "${e.text}" must not be ALL-CAPS`);
      }
    }
    const merged = sanitizeGui([...all, ...added]);
    assert.equal(merged.length, all.length + added.length, `${kind} has unique ids/names and valid depth`);
    all = merged;
  }
});

test('all 6 official places customGui use native Roadblocks classic-navy style and preserve script-referenced names', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const expected: Record<string, string[]> = {
    'doomspire.json': ['TowerRed', 'TowerBlue', 'TowerYellow', 'TowerGreen'],
    'crossroads.json': ['WeatherVal', 'CrossKos'],
    'disaster.json': ['DisPhase', 'DisMap', 'DisBar'],
    'obby.json': ['ObbyBar', 'ObbyStage', 'ObbyTimer'],
    'sfoth.json': ['SfothBar', 'SfothTimer', 'SfothLeader'],
    'spleef.json': ['SpleefBar', 'SpleefAlive', 'SpleefTimer'],
  };
  for (const [file, reqNames] of Object.entries(expected)) {
    const rawText = fs.readFileSync(path.join('src/platform/officialPlaces', file), 'utf8');
    const rawJson = JSON.parse(rawText);
    const clean = sanitizeGui(rawJson.customGui);
    assert.equal(clean.length, rawJson.customGui.length, `${file} customGui must pass sanitizeGui without drops`);
    const root = clean.find((e) => e.parent === undefined);
    assert.equal(root?.style, 'classic-navy', `${file} root panel must use classic-navy`);
    assert.ok(root?.layout && root.layout !== 'none', `${file} root panel must use auto-layout`);
    const names = new Set(clean.map((e) => e.name));
    for (const n of reqNames) assert.ok(names.has(n), `${file} missing script-referenced element ${n}`);
    for (const e of rawJson.customGui) if (e.icon !== undefined) assert.ok(isGameIcon(e.icon), `${file} icon ${e.icon} must be valid`);
    for (const e of clean) {
      if (e.kind === 'text' && e.style === 'classic-pill') {
        assert.ok(e.oh >= 28, `${file} text status pill ${e.name} must have oh >= 28 (got ${e.oh})`);
      }
    }
    if (file === 'doomspire.json') {
      assert.equal(rawText.toLowerCase().includes('#475569'), false, 'doomspire.json must not use low-contrast #475569');
    }
  }
});

test('Studio P0/P1 Fix: deleteSelected removes orphan joints, remaps surviving brickA/brickB, and undo/redo restores joints', () => {
  const st = makeHeadlessStudio();
  st.replaceAllBricks([
    { x: 0, y: 0, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'b0' },
    { x: 5, y: 0, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'b1' },
    { x: 10, y: 0, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'b2' },
    { x: 15, y: 0, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 4, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'b3' },
  ]);

  // Create two joints: (0, 1) and (2, 3)
  st.selectedIndices = new Set([0, 1]);
  assert.equal(st.addJointBetweenSelected('weld', 250), 1);
  st.selectedIndices = new Set([2, 3]);
  assert.equal(st.addJointBetweenSelected('motor', 22), 1);
  assert.equal(st.joints.length, 2);
  assert.notEqual(st.joints[0].id, st.joints[1].id);
  assert.deepEqual(st.joints[1].axis, [1, 0, 0]);
  assert.equal(st.joints[1].motorMaxTorque, 36);

  // Delete brick #1 -> joint (0, 1) must be removed; joint (2, 3) must remap to (1, 2)
  st.selectedIndices = new Set([1]);
  st.deleteSelected();
  assert.equal(st.bricks.length, 3);
  assert.equal(st.joints.length, 1);
  assert.equal(st.joints[0].type, 'motor');
  assert.equal(st.joints[0].brickA, 1);
  assert.equal(st.joints[0].brickB, 2);
  assert.equal(st.bricks[st.joints[0].brickA].tag, 'b2');
  assert.equal(st.bricks[st.joints[0].brickB].tag, 'b3');

  // Undo restores brick #1 and both original joints (0,1) and (2,3)
  st.undo();
  assert.equal(st.bricks.length, 4);
  assert.equal(st.joints.length, 2);
  assert.equal(st.joints[0].brickA, 0);
  assert.equal(st.joints[0].brickB, 1);
  assert.equal(st.joints[1].brickA, 2);
  assert.equal(st.joints[1].brickB, 3);

  // Redo removes brick #1 and remaps joint back to (1, 2)
  st.redo();
  assert.equal(st.bricks.length, 3);
  assert.equal(st.joints.length, 1);
  assert.equal(st.joints[0].brickA, 1);
  assert.equal(st.joints[0].brickB, 2);

  // Duplicate & copy/paste clone internal joints cleanly
  st.selectedIndices = new Set([1, 2]);
  st.duplicateSelected();
  assert.equal(st.bricks.length, 5);
  assert.equal(st.joints.length, 2);
  assert.equal(st.joints[1].brickA, 3);
  assert.equal(st.joints[1].brickB, 4);
  st.undo();
  assert.equal(st.joints.length, 1);

  st.selectedIndices = new Set([1, 2]);
  st.copySelected();
  st.pasteClipboard(2, 0, 2);
  assert.equal(st.joints.length, 2);
  assert.equal(st.joints[1].brickA, 3);
  assert.equal(st.joints[1].brickB, 4);

  // Loading another template clears orphan joints and undo restores them
  st.loadTemplate('baseplate');
  assert.equal(st.joints.length, 0);
  st.undo();
  assert.equal(st.joints.length, 2);

  st.dispose();
});

test('Studio Car Demo Template: generates dynamic car with BF_SEAT, 4 cylindrical motor wheels, and MAT_WATER pool', () => {
  const demo = makeCarDemoTemplate();
  assert.ok(demo.bricks.length >= 15);
  assert.equal(demo.skybox, 'classic');

  const st = makeHeadlessStudio();
  st.loadTemplate('car_demo');
  assert.equal(st.bricks.length, demo.bricks.length);
  assert.equal(st.joints.length, demo.joints.length);

  // Verify VehicleSeat (BF_SEAT + BF_DYNAMIC)
  const seats = st.bricks.filter((b) => (b.flags & BF_SEAT) !== 0);
  assert.equal(seats.length, 1);
  assert.ok((seats[0].flags & BF_DYNAMIC) !== 0);

  // Verify 4 cylindrical wheels connected via motor constraints
  const motorJoints = st.joints.filter((j) => j.type === 'motor');
  assert.equal(motorJoints.length, 4);
  for (const mj of motorJoints) {
    assert.deepEqual(mj.axis, [1, 0, 0]);
    assert.equal(mj.motorMaxTorque, 36);
    assert.ok(mj.driveRole === 'drive' || mj.driveRole === 'drive_steer');
    const wheel = st.bricks[mj.brickB];
    assert.equal(wheel.shape, SHAPE_CYLINDER);
    assert.ok((wheel.flags & BF_DYNAMIC) !== 0);
    const chassis = st.bricks[mj.brickA];
    assert.ok((chassis.flags & BF_DYNAMIC) !== 0);
  }

  // Verify water pool with BF_WATER and MAT_WATER
  const waterParts = st.bricks.filter((b) => (b.flags & BF_WATER) !== 0);
  assert.ok(waterParts.length >= 1);
  assert.equal(waterParts[0].mat, MAT_WATER);

  // Verify Water palette part and setSelectedWater use MAT_WATER
  const waterPalette = STUDIO_PARTS.find((part) => part.id === 'water');
  assert.equal(waterPalette?.mat, MAT_WATER);
  assert.equal(waterPalette?.alpha, 0.62);

  // Verify skybox setter and viewportActive guard
  st.setSkybox('sunset');
  assert.equal(st.skybox, 'sunset');
  st.setViewportActive(false);
  assert.equal(st.viewportActive, false);

  st.dispose();
});

test('rotateSelectedAxis rotates brick in 3D via quaternion with undo/redo and selectBrickByIndex works', () => {
  const s = new RoadblocksStudioEngine(null as unknown as HTMLCanvasElement, [{ x: 0, y: 1, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 0, mat: 0, flags: 1 }], () => {}, []);
  s.selectBrickByIndex(0, false);
  assert.equal(s.selectedIdx, 0);
  s.rotateSelectedAxis(0, 45);
  const q1 = s.bricks[0].quat;
  assert.ok(q1 && q1.length === 4, 'quat should be set after 3D rotation');
  assert.ok(Math.abs(q1[0] - Math.sin(Math.PI / 8)) < 1e-3);
  s.undo();
  assert.equal(s.bricks[0].quat, undefined);
  s.redo();
  const q2 = s.bricks[0].quat as [number, number, number, number] | undefined;
  assert.ok(q2 && q2.length === 4);
});

test('Track C #12: GuiEditor.startDrag() cleans up window pointermove/pointerup/pointercancel on pointercancel and destroy()', async () => {
  const { GuiEditor } = await import('./guiEditor');

  // Minimal DOM + window mock for GuiEditor.startDrag()
  const winListeners = new Map<string, Set<(...args: any[]) => void>>();
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevResizeObserver = (globalThis as any).ResizeObserver;

  (globalThis as any).window = {
    addEventListener: (type: string, fn: (...args: any[]) => void) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: any[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
  };

  const countListeners = (type: string) => winListeners.get(type)?.size ?? 0;

  try {
    // Construct a bare instance without running full DOM render, then exercise startDrag + pointercancel + destroy
    const ed = Object.create(GuiEditor.prototype) as any;
    const el = { id: 'b1', name: 'Box', kind: 'panel', parentId: null, anchor: 'tl', x: 10, y: 10, w: 20, h: 20, visible: true };
    ed.els = [el];
    ed.selId = 'b1';
    ed.activeDragCleanup = null;
    ed.resizeObs = null;
    ed.layer = null;
    ed.host = { innerHTML: '' };
    ed.drawPreview = () => {};
    ed.commit = () => {};
    const parentEl = { getBoundingClientRect: () => ({ width: 1000, height: 500 }) };
    const boxEl = { parentElement: parentEl, style: {} as Record<string, string> };
    ed.boxes = new Map([['b1', boxEl]]);

    // Case 1: pointercancel removes all 3 global listeners
    ed.startDrag({ button: 0, clientX: 100, clientY: 100 } as PointerEvent, 'b1', 'move');
    assert.equal(countListeners('pointermove'), 1);
    assert.equal(countListeners('pointerup'), 1);
    assert.equal(countListeners('pointercancel'), 1);

    for (const fn of Array.from(winListeners.get('pointercancel') || [])) fn();
    assert.equal(countListeners('pointermove'), 0, 'pointermove leaked after pointercancel');
    assert.equal(countListeners('pointerup'), 0, 'pointerup leaked after pointercancel');
    assert.equal(countListeners('pointercancel'), 0, 'pointercancel leaked after pointercancel');

    // Case 2: destroy() mid-drag removes all 3 global listeners
    ed.startDrag({ button: 0, clientX: 100, clientY: 100 } as PointerEvent, 'b1', 'resize');
    assert.equal(countListeners('pointermove'), 1);
    assert.equal(countListeners('pointerup'), 1);
    assert.equal(countListeners('pointercancel'), 1);

    ed.destroy();
    assert.equal(countListeners('pointermove'), 0, 'pointermove leaked after destroy()');
    assert.equal(countListeners('pointerup'), 0, 'pointerup leaked after destroy()');
    assert.equal(countListeners('pointercancel'), 0, 'pointercancel leaked after destroy()');
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDocument;
    if (prevResizeObserver === undefined) delete (globalThis as any).ResizeObserver;
    else (globalThis as any).ResizeObserver = prevResizeObserver;
  }
});

test('Track C #19 (Studio): animEditor and toolEditor delete buttons include aria-label', () => {
  const animSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/animEditor.ts'), 'utf8');
  const toolSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/toolEditor.ts'), 'utf8');
  assert.match(
    animSrc,
    /data-an-del="\$\{idx\}"[^>]*aria-label="Delete animation"/,
    'animEditor delete button must include aria-label="Delete animation"'
  );
  assert.match(
    toolSrc,
    /data-ct-del="\$\{idx\}"[^>]*aria-label="Delete tool"/,
    'toolEditor delete button must include aria-label="Delete tool"'
  );
});

test('Camera flicker fix: Studio passes camera pos, lightViewProjMat and zeroToOneDepth to buildFromWorld, and WebGL2/WebGPU share MAT_WATER back-face discard', () => {
  const studioSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/studio.ts'), 'utf8');
  assert.match(
    studioSrc,
    /this\.batches\.buildFromWorld\(\s*this\.world,\s*-1,\s*this\.viewProjMat,\s*this\.camX,\s*this\.camY,\s*this\.camZ,\s*this\.lightViewProjMat,\s*this\.renderer\.zeroToOneDepth,\s*lightRefX,\s*lightRefY,\s*lightRefZ\s*\)/,
    'Studio must pass camera position, lightViewProjMat, and zeroToOneDepth to buildFromWorld'
  );
  const glSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/engine/rendererWebGL2.ts'), 'utf8');
  const gpuSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/engine/rendererWebGPU.ts'), 'utf8');
  assert.ok(glSrc.includes('cross(vTanZ, vTanX)') && glSrc.includes('sc.x * 0.5 + 0.45'), 'WebGL2 MAT_WATER exterior back-face discard missing');
  assert.ok(gpuSrc.includes('cross(in.tanZ, in.tanX)') && gpuSrc.includes('scale.x * 0.5 + 0.45'), 'WebGPU MAT_WATER exterior back-face discard missing');
  // Ensure WGSL discard appears AFTER fwidth(lx)/fwidth(lz) (uniform control flow)
  assert.ok(gpuSrc.indexOf('fwidth(lx)') < gpuSrc.indexOf('cross(in.tanZ, in.tanX)'), 'WGSL MAT_WATER discard must occur after fwidth');
});

test('Block 3 #1: Studio sub-editors mark dirty, sync customAnimationsList, and round-trip in autosave + computeMutationSig', () => {
  const studioViewsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');
  assert.match(studioViewsSrc, /let customAnimationsList\s*=\s*sanitizeAnimations/, 'customAnimationsList state must exist');
  assert.match(studioViewsSrc, /const scriptsSig\s*=\s*JSON\.stringify\(studio\.scripts\)/, 'computeMutationSig must hash studio.scripts content');
  // All 5 sub-editors call markDirtyRef?.()
  const dirtyCalls = studioViewsSrc.match(/markDirtyRef\?\.\(\)/g) || [];
  assert.ok(dirtyCalls.length >= 6, `Expected >= 6 markDirtyRef?.() calls (inspector + 5 sub-editors), found ${dirtyCalls.length}`);
  // Autosave payload includes all 4 custom sub-editor collections
  const autosaveBlock = studioViewsSrc.slice(studioViewsSrc.indexOf('const writeAutosaveNow'), studioViewsSrc.indexOf('const markDirty'));
  for (const key of ['customSfx:', 'customTools:', 'customGui:', 'customAnimations:']) {
    assert.ok(autosaveBlock.includes(key), `writeAutosaveNow must persist ${key}`);
  }
  // Autosave restore restores all 4 custom sub-editor collections
  const restoreBlock = studioViewsSrc.slice(studioViewsSrc.indexOf('#st-autosave-restore'), studioViewsSrc.indexOf('#st-autosave-discard'));
  assert.ok(restoreBlock.includes('sfxEditor.setAssets(parsed.customSfx)'), 'autosave restore must restore customSfx');
  assert.ok(restoreBlock.includes('toolEditor.setTools(parsed.customTools)'), 'autosave restore must restore customTools');
  assert.ok(restoreBlock.includes('guiEditor.setElements(parsed.customGui)'), 'autosave restore must restore customGui');
  assert.ok(restoreBlock.includes('animEditor.setAnimations(sanitizeAnimations(parsed.customAnimations))'), 'autosave restore must restore customAnimations');
});

test('Block 3 #8 & #31: All 5 sub-editors and template picker require rbConfirm (danger=true) with zero window.confirm/alert', () => {
  const files = [
    'src/ui/studioViews.ts',
    'src/studio/blockEditor.ts',
    'src/studio/guiEditor.ts',
    'src/studio/animEditor.ts',
    'src/studio/toolEditor.ts',
    'src/studio/sfxEditor.ts',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.ok(content.includes('rbConfirm('), `${rel} must use rbConfirm for destructive actions`);
    assert.doesNotMatch(content, /window\.(confirm|alert|prompt)\s*\(/, `${rel} must not use native window.confirm/alert/prompt`);
  }
  const studioViewsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');
  assert.ok(studioViewsSrc.includes('id="st-dirty-badge"') && studioViewsSrc.includes('• Unsaved'), 'Studio must render • Unsaved dirty badge');
  assert.ok(studioViewsSrc.includes('id="st-save-stay"'), 'Studio must offer Save-without-leaving button');
  assert.ok(studioViewsSrc.includes('syncHistoryButtons'), 'Studio must sync Undo/Redo disabled state');
});

test('Block 3 #33: CustomSfxEditor.setAssets([]) clears previous map SFX instead of keeping stale audio', async () => {
  const { CustomSfxEditor } = await import('./sfxEditor');
  const ed = Object.create(CustomSfxEditor.prototype) as any;
  let emitted: any[] = [];
  let rendered = 0;
  ed.assets = [{ id: 'stale-1', name: 'Old Map Boom', kind: 'wave', wave: new Array(64).fill(0), pitchCurve: new Array(32).fill(0), ampCurve: new Array(32).fill(1), baseFreq: 220, duration: 0.4, noiseMix: 0, filterHz: 4000, volume: 0.8 }];
  ed.selectedId = 'stale-1';
  ed.onChange = (next: any[]) => { emitted = next; };
  ed.render = () => { rendered++; };
  ed.setAssets([]);
  assert.equal(rendered, 1, 'setAssets([]) must re-render');
  assert.equal(emitted.length, 1, 'setAssets([]) must emit reset starter list');
  assert.notEqual(ed.assets[0].id, 'stale-1', 'stale SFX asset must be cleared');
  assert.notEqual(ed.assets[0].name, 'Old Map Boom', 'stale SFX name must be cleared');
});

test('Block 3 #32: GuiEditor resize updates ow/oh for pixel-sized presets and diagnoseRejection separates error rules', async () => {
  const { GuiEditor, buildGuiPreset } = await import('./guiEditor');
  const ed = Object.create(GuiEditor.prototype) as any;

  // Separate rejection diagnostics
  const dupErr = ed.diagnoseRejection([
    { id: 'g1', name: 'Same', kind: 'frame', anchor: 'tl', x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0 },
    { id: 'g2', name: 'Same', kind: 'text', anchor: 'tl', x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0 },
  ]);
  assert.match(dupErr, /duplicate element name/i);

  const deepEls = Array.from({ length: 8 }, (_, i) => ({
    id: `d${i}`, name: `D${i}`, parent: i > 0 ? `d${i - 1}` : undefined, kind: 'frame',
    anchor: 'tl', x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0,
  }));
  assert.match(ed.diagnoseRejection(deepEls), /maximum nesting depth/i);

  const capEls = Array.from({ length: 301 }, (_, i) => ({
    id: `c${i}`, name: `C${i}`, kind: 'frame', anchor: 'tl', x: 0, y: 0, w: 10, h: 10, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0,
  }));
  assert.match(ed.diagnoseRejection(capEls), /maximum 300 UI elements/i);

  // Pixel-sized preset resize updates ow/oh rather than mixing % w/h
  const winListeners = new Map<string, Set<(...args: any[]) => void>>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    addEventListener: (t: string, fn: (...args: any[]) => void) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: (...args: any[]) => void) => {
      winListeners.get(t)?.delete(fn);
    },
  };
  try {
    const [btn] = buildGuiPreset([], 'action-btn');
    assert.equal(btn.w, 0);
    assert.equal(btn.ow, 136);
    assert.equal(btn.oh, 40);
    ed.els = [btn];
    ed.selId = btn.id;
    ed.previewScale = 0.5;
    ed.activeDragCleanup = null;
    ed.drawPreview = () => {};
    ed.commit = () => {};
    const parentEl = { getBoundingClientRect: () => ({ width: 640, height: 360 }) };
    const boxEl = { parentElement: parentEl, style: {} as Record<string, string>, getBoundingClientRect: () => ({ width: 68, height: 20 }) };
    ed.boxes = new Map([[btn.id, boxEl]]);
    ed.startDrag({ button: 0, clientX: 100, clientY: 100 } as PointerEvent, btn.id, 'resize');
    for (const fn of Array.from(winListeners.get('pointermove') || [])) fn({ clientX: 120, clientY: 110 });
    for (const fn of Array.from(winListeners.get('pointerup') || [])) fn();
    assert.equal(ed.els[0].w, 0, 'w% must stay 0 when resizing pixel-sized preset');
    assert.equal(ed.els[0].h, 0, 'h% must stay 0 when resizing pixel-sized preset');
    assert.equal(ed.els[0].ow, 176, 'ow should increase by dx / previewScale (20 / 0.5 = 40)');
    assert.equal(ed.els[0].oh, 60, 'oh should increase by dy / previewScale (10 / 0.5 = 20)');
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});

test('Block 3 #11, #12, #33, #34 & #40: Split responsiveness, Block feedback, ARIA/keyboard & no promotional filler', () => {
  const studioViewsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');
  const blockSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/blockEditor.ts'), 'utf8');
  const guiSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/guiEditor.ts'), 'utf8');
  const animSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/animEditor.ts'), 'utf8');
  const toolSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/toolEditor.ts'), 'utf8');
  const sfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/sfxEditor.ts'), 'utf8');

  // #11: Split compact mode + 3D ribbon group hiding
  assert.ok(studioViewsSrc.includes("blockEditor?.setCompactMode(viewMode === 'split')"), 'setViewMode must toggle compact mode on Split');
  assert.ok(studioViewsSrc.includes('.aero-group[data-cap="History"]'), 'setViewMode must toggle 3D-only ribbon groups');
  assert.ok(blockSrc.includes("shell.dataset.split = '1'"), 'blockEditor must set data-split in compact mode');

  // #12: Block editor feedback & immediate selected-stack update
  assert.ok(blockSrc.includes('Click a socket first or drag this block into a slot.'), 'blockEditor must explain clicking expression pill without armed socket');
  assert.ok(blockSrc.includes("classList.toggle('selected-stack', i === sIdx)"), 'blockEditor must update .selected-stack immediately on click');
  assert.ok(blockSrc.includes("el.classList.add('is-armed')"), 'blockEditor must highlight armed socket');

  // #32 & #33: GUI deselect, Anim Reset Pose + focus preservation, Tool ballistic hide + audition, SFX piano pointerdown + keyboard
  assert.ok(guiSrc.includes('id="gu-deselect"') && guiSrc.includes('Deselect / Add at Root'), 'guiEditor must include Deselect / Add at Root button');
  assert.ok(animSrc.includes('id="an-reset-pose"') && animSrc.includes('rerenderPreservingFocus'), 'animEditor must include Reset Pose and preserve slider focus');
  assert.ok(toolSrc.includes('id="ct-sfx-play"') && toolSrc.includes('isBallistic'), 'toolEditor must support SFX audition and hide ballistic fields for melee/utility');
  assert.ok(sfxSrc.includes("btn.addEventListener('pointerdown'") && sfxSrc.includes("e.key === 'Enter' || e.key === ' '"), 'sfxEditor piano must respond to pointerdown and Enter/Space');

  // #34: ARIA & keyboard accessibility across Studio + 5 sub-editors
  assert.match(studioViewsSrc, /data-vmode="3d"[^>]*role="tab"[^>]*aria-selected="true"/, 'Studio mode switcher must use role="tab" and aria-selected');
  assert.match(studioViewsSrc, /data-pcat="all"[^>]*role="tab"[^>]*aria-selected="true"/, 'Part category tabs must have role="tab" and aria-selected');
  assert.match(studioViewsSrc, /data-qcmd="help"[^>]*aria-label=/, 'Command help ? button must have aria-label');
  assert.match(studioViewsSrc, /id="st-explorer-search"[^>]*aria-label=/, 'Scene Explorer search must have aria-label');
  assert.ok(blockSrc.includes("chip.setAttribute('role', 'button')") && blockSrc.includes("row.setAttribute('role', 'button')"), 'blockEditor rows and chips must be keyboard-accessible');
  assert.match(guiSrc, /data-gcolor="\$\{f\}"[^>]*aria-label=/, 'guiEditor color swatches must have aria-label');
  assert.match(guiSrc, /data-gicon="\$\{name\}"[^>]*aria-label=/, 'guiEditor icon buttons must have aria-label');
  assert.match(animSrc, /<button data-an-sel="\$\{idx\}"[^>]*type="button"/, 'animEditor list rows must use native button without nested buttons');
  assert.match(toolSrc, /<button data-ct-sel="\$\{idx\}"[^>]*type="button"/, 'toolEditor list rows must use native button without nested buttons');
  assert.match(toolSrc, /data-ct-c1="\$\{sw\.id\}"[^>]*aria-label=/, 'toolEditor color swatches must have aria-label');
  assert.match(sfxSrc, /<button data-sfx-select="\$\{esc\(a\.id\)\}" type="button" aria-pressed=/, 'sfxEditor list rows must use native button without nested buttons');
  assert.ok(!sfxSrc.includes('role="button"'), 'sfxEditor must not nest buttons inside role="button"');
  assert.match(sfxSrc, /id="sfx-name"[^>]*aria-label=/, 'sfxEditor name input must have aria-label');
  assert.match(sfxSrc, /data-piano-note="\$\{midi\}"[^>]*aria-label="Play note \$\{name\}"/, 'sfxEditor piano keys must have aria-label');

  // #40: Promotional copy removed from peak meter
  assert.ok(!sfxSrc.includes('zero guesswork'), 'sfxEditor must not contain promotional filler copy');
  assert.ok(sfxSrc.includes('id="sfx-peak-db"'), 'sfxEditor must render functional Peak dB readout');
});

test('Block 3 UX Audit P0 (#1, #2, #3): complete dirty detection, autosave flush on dispose + quota toast + hasUnsavedChanges, and savePlace in-flight lock', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');

  // #1: All editable brick properties + multi-selection + Default Tools + Thumbnail dirty tracking
  for (const prop of ['b.prompt', 'b.clickDist', 'b.alpha', 'b.shape', 'b.anchored', 'b.param', 'b.density', 'b.friction', 'b.restitution', 'b.moveAxis', 'b.moveAmp', 'b.moveFreq', 'b.quat']) {
    assert.ok(src.includes(prop), `computeMutationSig must track ${prop}`);
  }
  assert.ok(src.includes('sortedSel.join') && src.includes('selKey:'), 'computeMutationSig must track multi-selection via selKey');
  assert.match(src, /input\[data-sttool\][\s\S]{0,120}addEventListener\('change',\s*markDirty\)/, 'Default Tools checkboxes must trigger markDirty');
  const thumbBlock = src.slice(src.indexOf("querySelector('#st-thumb')"), src.indexOf("querySelector('#st-test')"));
  assert.ok(thumbBlock.includes('markDirtyRef?.()'), '#st-thumb capture must mark studio dirty');

  // #2: Autosave flush in dispose(), quota warning toast, and hasUnsavedChanges()
  const disposeBlock = src.slice(src.indexOf('dispose: () =>'), src.indexOf('getDraftPlace,'));
  assert.ok(disposeBlock.includes('if (autosaveTimer !== null || isDirty)') && disposeBlock.includes('writeAutosaveNow()'), 'dispose() must flush pending autosave before clearing timer');
  assert.ok(src.includes('autosaveQuotaWarned') && src.includes('storage quota full'), 'writeAutosaveNow must warn on localStorage quota error');
  assert.ok(src.includes('hasUnsavedChanges: () => boolean') && src.includes('hasUnsavedChanges: () => isDirty'), 'mountBloxStudioView must expose hasUnsavedChanges()');

  // #3: savePlace in-flight lock + disabled/aria-busy on Save & Publish buttons
  assert.ok(src.includes('if (isSaving) return;'), 'savePlace must ignore re-entrant double-clicks');
  assert.ok(src.includes("btn.setAttribute('aria-busy', 'true')") && src.includes('btn.disabled = busy'), 'savePlace must toggle disabled and aria-busy on Save/Publish buttons');
});

test('Block 3 UX Audit P1 (#4): Multi-level undo() works across all 5 sub-editors and Ctrl+Z/Ctrl+S are wired in studioViews', async () => {
  const { VisualBlockEditor } = await import('./blockEditor');
  const { GuiEditor } = await import('./guiEditor');
  const { CustomSfxEditor } = await import('./sfxEditor');
  const { CustomToolEditor } = await import('./toolEditor');
  const { AnimationEditor } = await import('./animEditor');

  // 1. VisualBlockEditor multi-level undo
  const be = Object.create(VisualBlockEditor.prototype) as any;
  let beScripts: any[] = [{ id: 's1', name: 'S1', enabled: true, stacks: [[{ id: 'b1', op: 'ctrl_wait', args: { sec: 1 } }]] }];
  be.cb = {
    getScripts: () => beScripts,
    setScripts: (next: any[]) => { beScripts = next; },
    onChange: () => {},
  };
  be.activeScriptIdx = 0;
  be.undoStack = [];
  be.activeSlot = null;
  be.renderPreservingFocus = () => {};
  be.pushUndoSnapshot();
  beScripts = [{ id: 's1', name: 'S1', enabled: true, stacks: [] }];
  be.pushUndoSnapshot();
  beScripts = [];
  assert.equal(be.undo(), true);
  assert.equal(beScripts.length, 1);
  assert.equal(be.activeScriptIdx, 0);
  assert.equal(be.undo(), true);
  assert.equal(beScripts[0].stacks.length, 1);
  assert.equal(be.activeScriptIdx, 0);
  assert.equal(be.undo(), false);

  // 2. GuiEditor multi-level undo
  const ge = Object.create(GuiEditor.prototype) as any;
  ge.els = [{ id: 'g1', name: 'Panel', kind: 'frame', anchor: 'tl', x: 0, y: 0, w: 20, h: 20, ox: 0, oy: 0, ow: 0, oh: 0, visible: true, z: 0 }];
  ge.selId = 'g1';
  ge.undoStack = [];
  ge.onChange = () => {};
  ge.renderPreservingFocus = () => {};
  ge.pushUndoSnapshot();
  ge.els = [];
  ge.selId = null;
  assert.equal(ge.undo(), true);
  assert.equal(ge.els.length, 1);
  assert.equal(ge.selId, 'g1');
  assert.equal(ge.undo(), false);

  // 3. CustomSfxEditor multi-level undo + play5 timer cleanup
  const se = Object.create(CustomSfxEditor.prototype) as any;
  se.assets = [{ id: 'a1', name: 'Hit', kind: 'wave', wave: new Array(64).fill(0), pitchCurve: new Array(32).fill(0), ampCurve: new Array(32).fill(1), baseFreq: 220, duration: 0.3, noiseMix: 0, filterHz: 4000, volume: 0.8 }];
  se.selectedId = 'a1';
  se.undoStack = [];
  se.host = { querySelector: () => null };
  const tHandle = setTimeout(() => {}, 60000);
  (tHandle as any).unref?.();
  se.play5Timers = [tHandle];
  se.player = { stop: () => {}, dispose: () => {} };
  se.onChange = () => {};
  se.render = () => {};
  se.pushUndo();
  se.assets = [{ ...se.assets[0], name: 'Renamed' }];
  assert.equal(se.undo(), true);
  assert.equal(se.assets[0].name, 'Hit');
  assert.equal(se.play5Timers.length, 0, 'undo must clear active play5 timers');
  assert.equal(se.undo(), false);

  // 4. CustomToolEditor multi-level undo
  const te = Object.create(CustomToolEditor.prototype) as any;
  te.tools = [{ id: 't1', name: 'Blade', kind: 'melee', shape: 'sword', damage: 25, cooldown: 0.5, range: 6, speed: 60, primary: 3, accent: 0, starter: true }];
  te.selectedId = 't1';
  te.host = { querySelector: () => null };
  te.undoStack = [];
  te.onChange = () => {};
  te.render = () => {};
  te.pushUndo();
  te.tools = [{ ...te.tools[0], damage: 99 }];
  assert.equal(te.undo(), true);
  assert.equal(te.tools[0].damage, 25);
  assert.equal(te.undo(), false);

  // 5. AnimationEditor multi-level undo
  const ae = Object.create(AnimationEditor.prototype) as any;
  ae.anims = [{ id: 'an1', name: 'Wave', duration: 1.0, loop: true, keys: [{ t: 0, p: new Array(10).fill(0) }] }];
  ae.activeIdx = 0;
  ae.time = 0;
  ae.host = { querySelector: () => null };
  ae.undoStack = [];
  ae.playing = false;
  ae.raf = 0;
  ae.onChange = () => {};
  ae.render = () => {};
  ae.pushUndo();
  ae.anims = [{ id: 'an1', name: 'Wave', duration: 0.5, loop: false, keys: [{ t: 0, p: new Array(10).fill(0) }] }];
  assert.equal(ae.undo(), true);
  assert.equal(ae.anims[0].duration, 1.0);
  assert.equal(ae.undo(), false);

  // 6. studioViews wires Ctrl+S and Ctrl+Z to active sub-editor
  const svSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');
  assert.ok(svSrc.includes("e.code === 'KeyS'") && svSrc.includes('savePlace(false)'), 'Ctrl+S must save place without leaving Studio');
  assert.ok(svSrc.includes("e.code === 'KeyZ'") && svSrc.includes('blockEditor?.undo()') && svSrc.includes('guiEditor.undo()') && svSrc.includes('sfxEditor.undo()') && svSrc.includes('animEditor.undo()') && svSrc.includes('toolEditor.undo()'), 'Ctrl+Z must route to active sub-editor undo()');
});

test('Block 3 UX Audit P1 (#5, #6, #7, #8, #9): C-block targeting, focus/scroll preservation, Anim dedupe/stopPlayback, GUI leaf sibling/icon hide/scroll, Split categories & resize exit', () => {
  const blockSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/blockEditor.ts'), 'utf8');
  const guiSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/guiEditor.ts'), 'utf8');
  const animSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/animEditor.ts'), 'utf8');
  const svSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');

  // #5: C-block & else targeting without DnD + Drop hint in elseWrap
  assert.ok(blockSrc.includes('activeSlot') && blockSrc.includes("branch: 'body' | 'elseBody'"), 'blockEditor must track activeSlot for C-block body/elseBody');
  assert.ok(blockSrc.includes('Drop blocks here'), 'blockEditor must render Drop blocks here hint in C-block/else slots');

  // #6: Focus & scroll preservation in Block and GUI editors
  assert.ok(blockSrc.includes('renderPreservingFocus') && blockSrc.includes('captureFocusAndScroll'), 'blockEditor must preserve focus and scroll on commit');
  assert.ok(guiSrc.includes('renderPreservingFocus') && guiSrc.includes('captureFocusAndScroll'), 'guiEditor must preserve focus and scroll on commit');

  // #7: Anim duration shrink dedupes colliding timestamps + setViewMode stops playback
  assert.ok(animSrc.includes('1e-4') || animSrc.includes('dedup'), 'animEditor must deduplicate colliding keyframes when shrinking duration');
  assert.ok(svSrc.includes("if (mode !== 'anims') animEditor.stopPlayback();"), 'setViewMode must stop animEditor playback when leaving Anim tab');

  // #8: GUI Editor leaf sibling insert, hide icon picker for frame/bar/grid, independent properties scroll
  assert.ok(guiSrc.includes('LEAF_KINDS') && guiSrc.includes('curSel.parent'), 'GuiEditor + Add must insert as sibling when a leaf element is selected');
  assert.ok(guiSrc.includes('ICON_UNUSED_KINDS') || (guiSrc.includes("'frame'") && guiSrc.includes("'bar'") && guiSrc.includes("'grid'")), 'GuiEditor must hide icon picker for frame/bar/grid');
  assert.ok(guiSrc.includes('overflow-y-auto') && guiSrc.includes('lg:sticky'), 'GuiEditor must scroll properties independently while keeping preview sticky');

  // #9: Split view keeps 8 categories accessible + auto-exits split below 1280px
  assert.ok(blockSrc.includes('beCompactCats'), 'blockEditor must render compact 8-category bar in Split mode');
  assert.ok(svSrc.includes('(max-width: 1279px)') && svSrc.includes("setViewMode('3d')"), 'studioViews must auto-exit split to 3d below 1280px');
});

test('Block 3 UX Audit P2/P3 (#10, #11, #12, #13, #14, #15): Tool SVG preview + live subtitle, Inspector narrow grid, distinct icons + Ctrl+K, SFX timers + patch duration, 32x32 copy, Anim toast throttle', async () => {
  const { STUDIO_ICONS } = await import('../ui/studioIcons');
  const svSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/studioViews.ts'), 'utf8');
  const toolSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/toolEditor.ts'), 'utf8');
  const sfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/sfxEditor.ts'), 'utf8');
  const animSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/studio/animEditor.ts'), 'utf8');

  // #10: Custom Tool SVG preview + live sidebar subtitle
  assert.ok(toolSrc.includes('renderToolPreviewSvg') && toolSrc.includes('id="ct-preview"'), 'toolEditor must render 2D SVG tool preview');
  assert.ok(toolSrc.includes('data-ct-sub=') && toolSrc.includes('updateActiveSidebarSubtitle'), 'toolEditor must update sidebar subtitle live on damage/starter edit');

  // #11: Inspector Position/Size min-w-0 + Align & Space grid-cols-3
  assert.ok(svSrc.includes('flex items-center gap-0.5 min-w-0'), 'Position/Size labels must include min-w-0');
  const alignBlock = svSrc.slice(svSrc.indexOf('Align &amp; Space'), svSrc.indexOf('id="st-joint-weld"'));
  assert.ok(alignBlock.includes('grid-cols-3 gap-1') && !alignBlock.includes('grid-cols-5'), 'Align & Space must use grid-cols-3 instead of cramped grid-cols-5');

  // #12: Distinct icons for Rotate 3D vs Rotate 90° and File vs Template + Ctrl+K switches to 3d if hidden
  assert.ok(STUDIO_ICONS.rotate3d && STUDIO_ICONS.rotate3d !== STUDIO_ICONS.rotate, 'STUDIO_ICONS.rotate3d must exist and differ from rotate');
  assert.ok(STUDIO_ICONS.file && STUDIO_ICONS.file !== STUDIO_ICONS.template, 'STUDIO_ICONS.file must exist and differ from template');
  assert.ok(svSrc.includes("t === 'rotate' ? 'rotate3d' : t") && svSrc.includes('STUDIO_ICONS.file'), 'studioViews must use rotate3d and file icons');
  assert.ok(svSrc.includes("if (pane3d.classList.contains('hidden'))") && svSrc.includes("setViewMode('3d')"), 'Ctrl+K must switch to 3d when #st-3d-pane is hidden');

  // #13: SFX play5 timers cleanup + patch duration in oscilloscope
  assert.ok(sfxSrc.includes('clearPlay5Timers') && sfxSrc.includes('play5Timers'), 'sfxEditor must track and cancel play5 timers');
  assert.ok(sfxSrc.includes('a.patch?.duration ?? a.duration'), 'sfxEditor oscilloscope label must use a.patch?.duration ?? a.duration');

  // #14: Create Hub T-Shirt copy updated to 32x32
  const createHubBlock = svSrc.slice(svSrc.indexOf('export function renderCreateHubView'), svSrc.indexOf('export function drawPixels16'));
  assert.ok(!createHubBlock.includes('16×16') && !createHubBlock.includes('16x16'), 'Create Hub must not reference obsolete 16×16 T-Shirt size');
  assert.ok(createHubBlock.includes('32×32'), 'Create Hub must reference 32×32 T-Shirt size');

  // #15: Anim MAX_ANIM_KEYS toast throttle & slider revert
  assert.ok(animSrc.includes('lastMaxKeyToastAt') && animSrc.includes('notifyMaxKeys'), 'animEditor must throttle MAX_ANIM_KEYS toast');
});

test('Studio Regression: mutationVersion increments on intermediate brick paint (not pure selection) and copySelected invokes onChange immediately', () => {
  let changeCalls = 0;
  const st = new RoadblocksStudioEngine(null as unknown as HTMLCanvasElement, [
    { x: 0, y: 0, z: 0, sx: 8, sy: 2, sz: 8, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 10, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 20, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID },
  ], () => { changeCalls += 1; }, []);

  const initialVer = st.mutationVersion;

  // Pure selection change must NOT increment mutationVersion
  st.selectBrickByIndex(0);
  st.selectBrickByIndex(2);
  st.selectAll();
  assert.equal(st.mutationVersion, initialVer, 'Pure selection changes must not increment mutationVersion');

  // Painting an intermediate brick (index 1 of 3) while switching selection must increment mutationVersion
  st.selectedIdx = 1;
  st.paintSelected(7);
  assert.equal(st.bricks[1].colorIdx, 7);
  assert.equal(st.mutationVersion, initialVer + 1, 'Painting an intermediate brick must increment mutationVersion');

  // Undo & redo also increment mutationVersion
  st.undo();
  assert.equal(st.mutationVersion, initialVer + 2, 'undo must increment mutationVersion');
  st.redo();
  assert.equal(st.mutationVersion, initialVer + 3, 'redo must increment mutationVersion');

  // copySelected() must invoke onChange immediately without incrementing mutationVersion
  st.selectedIdx = 1;
  const callsBeforeCopy = changeCalls;
  const verBeforeCopy = st.mutationVersion;
  assert.equal(st.copySelected(), 1);
  assert.equal(st.clipboardCount, 1);
  assert.equal(changeCalls, callsBeforeCopy + 1, 'copySelected() must invoke onChange immediately');
  assert.equal(st.mutationVersion, verBeforeCopy, 'copySelected() must not increment mutationVersion');

  st.dispose();
});

test('Block 3 Audit (#2): Studio split-view blocks all 3D shortcuts (Delete/Backspace, Ctrl+A/C/V/D, R/G/M/F, 1-8, arrows, WASD) when focus is inside #st-scripts-pane', () => {
  const winListeners = new Map<string, Array<(e: any) => void>>();
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;

  const scriptsChild = {
    tagName: 'DIV',
    isContentEditable: false,
    closest: (sel: string) => (sel.includes('#st-scripts-pane') ? {} : null),
  };

  (globalThis as any).window = {
    addEventListener: (ev: string, fn: (e: any) => void) => {
      const list = winListeners.get(ev) || [];
      list.push(fn);
      winListeners.set(ev, list);
    },
    removeEventListener: (ev: string, fn: (e: any) => void) => {
      const list = winListeners.get(ev) || [];
      winListeners.set(ev, list.filter((f) => f !== fn));
    },
    devicePixelRatio: 1,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };
  (globalThis as any).document = { activeElement: scriptsChild };

  const fakeCanvas = {
    width: 640,
    height: 480,
    getContext: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;

  const st = new RoadblocksStudioEngine(fakeCanvas, [
    { x: 0, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 10, y: 2, z: 0, sx: 4, sy: 4, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID },
  ], () => {}, []);

  try {
    st.setViewportActive(true);
    st.selectBrickByIndex(0);
    const beforeCount = st.bricks.length;
    const beforeRot = st.bricks[0].rotY;
    const beforeX = st.bricks[0].x;
    const beforeTool = st.tool;

    const fire = (code: string, extra: Record<string, unknown> = {}) => {
      const ev = { code, target: scriptsChild, preventDefault: () => {}, ...extra };
      for (const fn of winListeners.get('keydown') || []) fn(ev);
    };

    fire('Delete');
    fire('Backspace');
    fire('KeyA', { ctrlKey: true });
    fire('KeyC', { ctrlKey: true });
    fire('KeyV', { ctrlKey: true });
    fire('KeyD', { ctrlKey: true });
    fire('KeyR');
    fire('KeyG');
    fire('KeyM');
    fire('KeyF');
    fire('Digit3');
    fire('ArrowUp');
    fire('KeyW');

    assert.equal(st.bricks.length, beforeCount, 'Delete/Backspace/Ctrl+D/V must not alter bricks when focus is in #st-scripts-pane');
    assert.equal(st.bricks[0].rotY, beforeRot, 'R must not rotate bricks when focus is in #st-scripts-pane');
    assert.equal(st.bricks[0].x, beforeX, 'Arrow keys must not nudge bricks when focus is in #st-scripts-pane');
    assert.equal(st.tool, beforeTool, 'Digit keys 1-8 must not switch 3D tools when focus is in #st-scripts-pane');
    assert.equal(st.selectedIndices.size, 1, 'Ctrl+A must not change 3D selection when focus is in #st-scripts-pane');
    assert.equal(st.clipboardCount, 0, 'Ctrl+C must not copy 3D bricks when focus is in #st-scripts-pane');
  } finally {
    st.dispose();
    (globalThis as any).window = prevWin;
    (globalThis as any).document = prevDoc;
  }
});

// --- Sub-block E regression tests (studio.ts + sub-editors) ---

test('Sub-block E (studio.ts): RB-046..049, RB-169..172, RB-292', () => {
  // RB-171: constructor & replaceAllBricks sanitize NaN/out-of-bounds
  const fakeCanvas = {
    width: 900, height: 540, style: { cursor: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 540, right: 900, bottom: 540 }),
    addEventListener: () => {}, removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;
  const st = new RoadblocksStudioEngine(
    fakeCanvas,
    [{ x: Number.NaN, y: 9999, z: -9999, sx: Number.NaN, sy: -5, sz: 9999, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID }],
    () => {}
  );
  assert.equal(st.bricks[0].x, 0);
  assert.equal(st.bricks[0].y, 512);
  assert.equal(st.bricks[0].z, -512);
  assert.equal(st.bricks[0].sx, 4);
  assert.equal(st.bricks[0].sy, 0.2);
  assert.equal(st.bricks[0].sz, 1024);
  st.replaceAllBricks([
    { x: Number.POSITIVE_INFINITY, y: -999, z: 9999, sx: 0, sy: Number.NaN, sz: 9999, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
  ]);
  assert.equal(st.bricks[0].x, 0);
  assert.equal(st.bricks[0].y, -64);
  assert.equal(st.bricks[0].z, 512);
  assert.equal(st.bricks[0].sx, 0.2);
  assert.equal(st.bricks[0].sy, 2);
  assert.equal(st.bricks[0].sz, 1024);

  st.replaceAllBricks([
    { x: 0, y: 2, z: 0, sx: 10, sy: 2, sz: 2, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID },
    { x: 10, y: 2, z: 0, sx: 4, sy: 2, sz: 4, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID },
  ]);

  // RB-047: selectBrickByIndex(idx, true) preserves multi-selection
  st.selectBrickByIndex(0, false);
  st.selectBrickByIndex(1, true);
  assert.equal(st.selectedIndices.size, 2);
  assert.ok(st.selectedIndices.has(0) && st.selectedIndices.has(1));

  // RB-046: rotateSelected composes +90deg Y onto quat-rotated bricks
  st.selectBrickByIndex(0, false);
  st.rotateSelectedAxis(0, 90); // now brick 0 has a quat
  const qBefore = [...st.bricks[0].quat!];
  st.rotateSelected();
  assert.ok(st.bricks[0].quat, 'quat should remain defined');
  assert.notDeepEqual(st.bricks[0].quat, qBefore, 'rotateSelected must compose Y rotation into quat');

  // RB-169: selectionBounds and raycastBricks respect b.quat (10x2x2 rotated 90deg around Z -> 2x10x2)
  st.bricks[0] = {
    x: 0, y: 5, z: 0, sx: 10, sy: 2, sz: 2, colorIdx: 1, mat: MAT_STUDDED, flags: BF_SOLID,
    quat: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
  };
  st.selectBrickByIndex(0, false);
  const bb = (st as unknown as { selectionBounds: () => { c: number[]; h: number[] } | null }).selectionBounds()!;
  assert.ok(Math.abs(bb.h[0] - 1) < 0.05 && Math.abs(bb.h[1] - 5) < 0.05, `expected rotated half-extents ~(1,5,1), got ${bb.h.join(',')}`);
  const hitRotated = (st as unknown as { raycastBricks: (r: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }) => { idx: number } | null })
    .raycastBricks({ ox: 0, oy: 9.5, oz: 10, dx: 0, dy: 0, dz: -1 });
  assert.equal(hitRotated?.idx, 0, 'raycast must hit top of Z-rotated brick at y=9.5');

  // RB-048 & RB-292: beginDrag clones quat and endDrag records rotate drag in undo + mutationVersion
  const qOrig = [...st.bricks[0].quat!];
  const mutBefore = st.mutationVersion;
  const began = (st as unknown as { beginDrag: (m: string, h: { axis: 0 | 1 | 2; sign: 1 | -1 }, r: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }) => boolean })
    .beginDrag('rotate', { axis: 1, sign: 1 }, { ox: 0, oy: 5, oz: 20, dx: 0, dy: 0, dz: -1 });
  assert.equal(began, true);
  // Mutate quat in place to prove beginDrag cloned it (RB-292)
  st.bricks[0].quat = [0, 0, 0, 1];
  (st as unknown as { endDrag: () => void }).endDrag();
  assert.equal(st.mutationVersion, mutBefore + 1, 'rotate drag endDrag must increment mutationVersion');
  st.undo();
  assert.deepEqual(st.bricks[0].quat, qOrig, 'undo after rotate drag must restore original quat');

  // RB-049: ArrowRight nudges +X when camYaw=0 (looking -Z)
  st.camYaw = 0;
  st.selectBrickByIndex(0, false);
  const xBefore = st.bricks[0].x;
  (st as unknown as { onKeyDown: (e: unknown) => void }).onKeyDown({
    code: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    target: null, preventDefault() {},
  });
  assert.ok(st.bricks[0].x > xBefore, `ArrowRight at camYaw=0 must increase X (was ${xBefore}, now ${st.bricks[0].x})`);

  // RB-172: Undoing loadTemplate('car_demo') restores previous skybox
  st.setSkybox('sunset');
  assert.equal(st.skybox, 'sunset');
  st.loadTemplate('car_demo');
  assert.notEqual(st.skybox, 'sunset');
  st.undo();
  assert.equal(st.skybox, 'sunset');
  st.redo();
  assert.notEqual(st.skybox, 'sunset');
});
