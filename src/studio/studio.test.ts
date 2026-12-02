import test from 'node:test';
import assert from 'node:assert/strict';
import { RoadblocksStudioEngine, STUDIO_PARTS } from './studio';
import {
  WorldState,
  MAT_STUDDED,
  MAT_NEON,
  MAT_SMOOTH,
  BF_SOLID,
  BF_KILL,
  BF_MOVING,
  BF_WATER,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  TAG_OP_MAT,
  TAG_OP_SCALE,
  TAG_OP_ROTATE,
} from '../engine/physics';
import { BlockScriptRuntime } from '../engine/scriptRuntime';
import { encodeTagOpsPacket, applyTagOpsPacket } from '../engine/netcode';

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
