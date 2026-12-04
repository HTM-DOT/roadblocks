import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANIM_CHANNELS,
  sanitizeAnimations,
  sanitizeLook,
  sampleAnimation,
  findAnimation,
  defaultLook,
  type CustomAnimation,
} from './charLook';

const CH = ANIM_CHANNELS.length;
const pose = (v: number) => Array.from({ length: CH }, () => v);

function anim(over: Partial<CustomAnimation> = {}): CustomAnimation {
  return { id: 'a1', name: 'Wave', duration: 2, loop: false, keys: [{ t: 0, p: pose(0) }, { t: 1, p: pose(90) }], ...over };
}

test('ANIM_CHANNELS has the 11 rig channels', () => {
  assert.equal(CH, 11);
  assert.equal(ANIM_CHANNELS[CH - 1], 'rootY');
});

test('sanitizeAnimations clamps, sorts keys and caps counts', () => {
  const raw = [
    { id: 'x', name: 'A'.repeat(80), duration: 99, loop: 1, keys: [{ t: 5, p: pose(999) }, { t: -1, p: [1] }, { t: 'bad' }] },
    null,
    ...Array.from({ length: 40 }, (_, i) => ({ id: 'n' + i, name: 'n' + i, duration: 1, keys: [] })),
  ];
  const out = sanitizeAnimations(raw);
  assert.equal(out.length, 32);
  const a = out[0];
  assert.equal(a.name.length, 32);
  assert.equal(a.duration, 30);
  assert.equal(a.loop, true);
  assert.equal(a.keys.length, 2);
  assert.equal(a.keys[0].t, 0);
  assert.equal(a.keys[0].p.length, CH);
  assert.equal(a.keys[0].p[1], 0, 'missing channels default to 0');
  assert.equal(a.keys[1].p[0], 180, 'angles clamp to ±180');
  assert.equal(a.keys[1].p[CH - 1], 3, 'rootY clamps to ±3');
  assert.deepEqual(sanitizeAnimations('nope'), []);
  const many = sanitizeAnimations([{ name: 'k', duration: 30, keys: Array.from({ length: 100 }, (_, i) => ({ t: i * 0.1, p: [] })) }]);
  assert.equal(many[0].keys.length, 64);
  assert.ok(many[0].id.length > 0, 'missing id gets generated');
});

test('sampleAnimation hits keys, interpolates, loops and ends', () => {
  const out = new Float32Array(CH);
  assert.equal(sampleAnimation(anim(), 0, out), true);
  assert.equal(out[0], 0);
  sampleAnimation(anim(), 1, out);
  assert.equal(out[3], 90);
  sampleAnimation(anim(), 0.5, out);
  assert.ok(Math.abs(out[2] - 45) < 1e-4, 'midpoint is the average');
  sampleAnimation(anim(), 1.7, out);
  assert.equal(out[0], 90, 'holds last key until duration');
  assert.equal(sampleAnimation(anim(), 2.01, out), false, 'non-loop ends after duration');
  assert.equal(sampleAnimation(anim({ loop: true }), 2.5, out), true);
  assert.ok(Math.abs(out[0] - 45) < 1e-4, 'loop wraps 2.5 -> 0.5');
  assert.equal(sampleAnimation(anim({ keys: [] }), 0, out), false);
});

test('findAnimation matches name case-insensitively or id', () => {
  const list = [anim()];
  assert.equal(findAnimation(list, 'wave'), list[0]);
  assert.equal(findAnimation(list, 'a1'), list[0]);
  assert.equal(findAnimation(list, 'dance'), null);
  assert.equal(findAnimation([], 'wave'), null);
});

test('sanitizeLook validates wire data', () => {
  assert.equal(sanitizeLook(null), null);
  assert.equal(sanitizeLook('x'), null);
  const l = sanitizeLook({
    colors: [3, 99, -1, 'a'],
    w: 9, h: 0.1,
    hideHat: 1,
    acc: Array.from({ length: 10 }, () => ({ tag: 'crown'.repeat(20), part: 'nose', x: 999, y: 1, z: 0 })),
    anim: 'Wave', animSeq: 4,
  })!;
  assert.deepEqual(l.colors, [3, -1, -1, -1, -1, -1]);
  assert.equal(l.w, 2);
  assert.equal(l.h, 0.5);
  assert.equal(l.hideHat, true);
  assert.equal(l.hideShirt, false);
  assert.equal(l.acc.length, 6);
  assert.equal(l.acc[0].tag.length, 32);
  assert.equal(l.acc[0].part, 'head', 'unknown part falls back to head');
  assert.equal(l.acc[0].x, 20);
  assert.equal(l.anim, 'Wave');
  assert.equal(l.animSeq, 4);
  assert.deepEqual(sanitizeLook(defaultLook()), defaultLook());
});

// ---- Runtime character blocks ----
import { BlockScriptRuntime } from './scriptRuntime';
import { makeBlock } from '../studio/blockScript';
import { WorldState } from './physics';
import type { BlockNode } from '../../server/types';

function runBlocks(blocks: BlockNode[], ctx: 'server' | 'client' = 'server') {
  const fired: number[] = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {}, onSystemChat: () => {}, onHudStat: () => {}, onAwardTix: () => {},
    onCharLook: (slot) => { fired.push(slot); },
  });
  const world = new WorldState();
  rt.loadScripts([{ id: 's', name: 's', enabled: true, runContext: ctx, stacks: [[makeBlock('ev_player_spawn'), ...blocks]] }], ctx);
  rt.triggerPlayerSpawn(2);
  rt.tick(world, 1 / 30);
  return { world, fired };
}

test('p_body_color Shirt paints torso and both arms', () => {
  const { world, fired } = runBlocks([makeBlock('p_body_color', { part: 'Shirt', colorIdx: 3 })]);
  assert.deepEqual(world.pLook[2]!.colors, [-1, 3, 3, 3, -1, -1]);
  assert.deepEqual(fired, [2]);
});

test('p_play_anim restarts with a new animSeq; p_stop_anim clears it', () => {
  const { world } = runBlocks([makeBlock('p_play_anim', { name: 'Wave' }), makeBlock('p_play_anim', { name: 'Wave' })]);
  assert.equal(world.pLook[2]!.anim, 'Wave');
  assert.equal(world.pLook[2]!.animSeq, 2);
  const stopped = runBlocks([makeBlock('p_play_anim', { name: 'Wave' }), makeBlock('p_stop_anim')]);
  assert.equal(stopped.world.pLook[2]!.anim, '');
});

test('p_body_scale clamps; accessories cap; hide items; reset clears', () => {
  const adds = Array.from({ length: 8 }, () => makeBlock('p_add_accessory', { tag: 'crown', part: 'Head', x: 0, y: 1.5, z: 0 }));
  const { world } = runBlocks([
    makeBlock('p_body_scale', { w: 9, h: 0.1 }),
    ...adds,
    makeBlock('p_avatar_item', { item: 'Hat', mode: 'Hide' }),
  ]);
  const l = world.pLook[2]!;
  assert.equal(l.w, 2);
  assert.equal(l.h, 0.5);
  assert.equal(l.acc.length, 6);
  assert.deepEqual(l.acc[0], { tag: 'crown', part: 'head', x: 0, y: 1.5, z: 0 });
  assert.equal(l.hideHat, true);
  const reset = runBlocks([makeBlock('p_body_scale', { w: 1.5, h: 1.5 }), makeBlock('p_clear_accessories'), makeBlock('p_reset_character')]);
  assert.equal(reset.world.pLook[2], null);
});

test('character blocks are server-only (blocked in client scripts)', () => {
  const { world, fired } = runBlocks([makeBlock('p_body_color', { part: 'All', colorIdx: 1 })], 'client');
  assert.equal(world.pLook[2], null);
  assert.deepEqual(fired, []);
});

// ---- Wire codec ----
import { encodeCharLookPacket, decodeCharLookPacket, PKT_CHAR_LOOK } from './netcode';

test('PKT_CHAR_LOOK round-trips and rejects garbage', () => {
  const look = { ...defaultLook(), w: 1.5, anim: 'Wave', animSeq: 3, acc: [{ tag: 'crown', part: 'head' as const, x: 0, y: 1, z: 0 }] };
  assert.deepEqual(decodeCharLookPacket(encodeCharLookPacket(4, look)), { slot: 4, look });
  assert.deepEqual(decodeCharLookPacket(encodeCharLookPacket(1, null)), { slot: 1, look: null });
  const bad = new Uint8Array([PKT_CHAR_LOOK, 2, 123, 34]);
  assert.equal(decodeCharLookPacket(bad), null, 'bad JSON');
  const wrong = encodeCharLookPacket(1, look); wrong[0] = 99;
  assert.equal(decodeCharLookPacket(wrong), null, 'wrong kind');
  const slotOob = encodeCharLookPacket(1, look); slotOob[1] = 200;
  assert.equal(decodeCharLookPacket(slotOob), null, 'slot out of range');
});

// ---- Rendering ----
import { RenderBatches } from './instanceBuilder';

function playerWorld() {
  const w = new WorldState();
  for (let i = 0; i < w.pConnected.length; i++) w.pConnected[i] = 0;
  w.pConnected[0] = 1; w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 0; w.pPosZ[0] = 0;
  const b = w.addBrick(50, 50, 50, 2, 1, 2, 1, 0.8, 0.2);
  w.setBrickTag(b, 'crown');
  return w;
}
const opaqueCount = (w: WorldState) => { const rb = new RenderBatches(); rb.buildFromWorld(w); return rb.brickOpaqueCount; };

test('accessory adds its bricks to the avatar; empty tag and missing animation draw nothing extra', () => {
  const w = playerWorld();
  const base = opaqueCount(w);
  w.setPlayerLook(0, { ...defaultLook(), acc: [{ tag: 'crown', part: 'head', x: 0, y: 1.4, z: 0 }] });
  assert.equal(opaqueCount(w), base + 1);
  w.setPlayerLook(0, { ...defaultLook(), anim: 'Missing', animSeq: 1, acc: [{ tag: 'nothing', part: 'leftArm', x: 0, y: 0, z: 0 }] });
  assert.equal(opaqueCount(w), base);
});

test('animation pose moves the arm; body scale grows the torso', () => {
  const w = playerWorld();
  w.customAnims = [{ id: 'up', name: 'ArmsUp', duration: 1, loop: true, keys: [{ t: 0, p: [0, 0, 180, 0, 180, 0, 0, 0, 0, 0, 0] }] }];
  const yOf = (look: ReturnType<typeof defaultLook> | null) => {
    w.setPlayerLook(0, look);
    const r = new RenderBatches(); r.buildFromWorld(w);
    let maxY = -Infinity;
    for (let k = 0; k < r.brickOpaqueCount; k++) {
      const y = r.brickOpaque[k * 24 + 13];
      if (y < 40) maxY = Math.max(maxY, y); // skip the tagged template brick at y=50
    }
    return maxY;
  };
  const restTop = yOf(null);
  const armsUpTop = yOf({ ...defaultLook(), anim: 'ArmsUp', animSeq: 1 });
  assert.ok(armsUpTop > 4.7 && armsUpTop > restTop, `arm centers swing up to shoulder + 0.92 (${armsUpTop} > ${restTop})`);
  const tallTop = yOf({ ...defaultLook(), h: 2 });
  assert.ok(tallTop > restTop * 1.8, 'height scale 2 roughly doubles the body');
});
