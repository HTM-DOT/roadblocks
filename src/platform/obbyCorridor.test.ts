import test from 'node:test';
import assert from 'node:assert/strict';

import { BF_CHECKPOINT, BF_FINISH, BF_KILL } from '../engine/physics';
import { CORRIDOR_BANK, buildCorridorRound, pickCorridorSessions } from './obbyCorridor';
import {
  CORRIDOR_SESSIONS_PER_ROUND,
  CORRIDOR_SESSION_LENGTH,
  KIND_LAVA,
  KIND_SOLID,
  canJump,
  chainCompletable,
  sessionShapeErrors,
  sessionsLinkable,
  type CorridorSession,
} from './obbyCorridorCore';
import type { SerializedBrick } from '../../server/types';

// Base bricks: the same spawn pads and finish pad the official place uses.
const BASE: SerializedBrick[] = [
  { x: 6, y: -0.3, z: -8, sx: 4, sy: 0.6, sz: 4, colorIdx: 21, mat: 5, flags: 1 },
  { x: -6, y: -0.3, z: -8, sx: 4, sy: 0.6, sz: 4, colorIdx: 21, mat: 5, flags: 1 },
  { x: 6, y: -0.3, z: -14, sx: 4, sy: 0.6, sz: 4, colorIdx: 21, mat: 5, flags: 1 },
  { x: -6, y: -0.3, z: -14, sx: 4, sy: 0.6, sz: 4, colorIdx: 21, mat: 5, flags: 1 },
  { x: 0, y: -0.3, z: CORRIDOR_SESSIONS_PER_ROUND * CORRIDOR_SESSION_LENGTH, sx: 8, sy: 0.6, sz: 4, colorIdx: 0, mat: 2, flags: 1025, tag: 'obby_finish' },
];

test('bank has at least 30 sessions, each with a valid shape', () => {
  assert.ok(CORRIDOR_BANK.length >= 30, `bank has ${CORRIDOR_BANK.length} sessions, need 30`);
  CORRIDOR_BANK.forEach((s, i) => {
    assert.deepEqual(sessionShapeErrors(s), [], `session ${i} shape`);
  });
});

test('every session is completable on its own (entry pad reaches the exit pad)', () => {
  CORRIDOR_BANK.forEach((s, i) => {
    assert.ok(chainCompletable([s]), `session ${i} is not completable`);
  });
});

test('every ordered pair of sessions links: a before b completes through the junction', () => {
  let pairs = 0;
  for (let i = 0; i < CORRIDOR_BANK.length; i++) {
    for (let j = 0; j < CORRIDOR_BANK.length; j++) {
      if (i === j) continue;
      pairs++;
      assert.ok(sessionsLinkable(CORRIDOR_BANK[i], CORRIDOR_BANK[j]), `session ${i} does not link to session ${j}`);
    }
  }
  assert.equal(pairs, CORRIDOR_BANK.length * (CORRIDOR_BANK.length - 1));
});

test('validator rejects a session with a 12-unit flat gap (beyond reach 9)', () => {
  const gap: CorridorSession = [
    [0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 7],
    [0, -5, 20, 24, 2, 40, KIND_LAVA, 3],
    [0, -0.75, 16, 4, 1.5, 4, KIND_SOLID, 7], // footprint 14..18, pad edge at 2: gap 12
    [0, -0.75, 34, 3, 1.5, 3, KIND_SOLID, 7],
  ];
  assert.deepEqual(sessionShapeErrors(gap), []);
  assert.equal(chainCompletable([gap]), false);
});

test('validator rejects a session whose only step rises 6.25 (beyond peak 4.5)', () => {
  const tall: CorridorSession = [
    [0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 7],
    [0, -5, 20, 24, 2, 40, KIND_LAVA, 3],
    [0, 6.25, 8, 3, 1.5, 3, KIND_SOLID, 7],
    [0, -0.75, 34, 3, 1.5, 3, KIND_SOLID, 7],
  ];
  assert.equal(chainCompletable([tall]), false);
});

test('validator rejects shape errors: pad off-centre, platform crossing the boundary, too narrow', () => {
  const offPad: CorridorSession = [[1, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 7], [0, -5, 20, 24, 2, 40, KIND_LAVA, 3], [0, 0, 20, 3, 1.5, 3, KIND_SOLID, 7]];
  assert.ok(sessionShapeErrors(offPad).some((e) => e.includes('entry pad')));
  const crosses: CorridorSession = [[0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 7], [0, 0, 39, 4, 1.5, 4, KIND_SOLID, 7]];
  assert.ok(sessionShapeErrors(crosses).some((e) => e.includes('session boundary')));
  const narrow: CorridorSession = [[0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 7], [0, 0, 20, 0.8, 1.5, 3, KIND_SOLID, 7]];
  assert.ok(sessionShapeErrors(narrow).some((e) => e.includes('MIN_LANDING')));
});

test('canJump respects rise, drop and gap limits', () => {
  const a = { x: 0, z: 0, top: 0, hx: 2, hz: 2 };
  assert.equal(canJump(a, { x: 0, z: 9, top: 0, hx: 2, hz: 2 }), true, 'flat gap 5 is reachable');
  assert.equal(canJump(a, { x: 0, z: 14, top: 0, hx: 2, hz: 2 }), false, 'flat gap 10 is out of reach');
  assert.equal(canJump(a, { x: 0, z: 8, top: 5, hx: 2, hz: 2 }), false, 'rise 5 beyond 4.5');
  assert.equal(canJump(a, { x: 0, z: 8, top: -11, hx: 2, hz: 2 }), false, 'drop 11 beyond 10');
});

test('pickCorridorSessions: 9 distinct sessions, deterministic per round', () => {
  for (let round = 0; round < 256; round++) {
    const picked = pickCorridorSessions(round);
    assert.equal(picked.length, CORRIDOR_SESSIONS_PER_ROUND);
    assert.equal(new Set(picked).size, CORRIDOR_SESSIONS_PER_ROUND, `round ${round} repeats a session`);
    assert.deepEqual(pickCorridorSessions(round), picked, `round ${round} is not deterministic`);
  }
});

test('every round is completable across its 9 sessions in order', () => {
  for (let round = 0; round < 256; round++) {
    assert.ok(chainCompletable(pickCorridorSessions(round)), `round ${round} is not completable`);
  }
});

test('buildCorridorRound places 9 checkpoints in order, one per session entry, and keeps the finish', () => {
  const bricks = buildCorridorRound(BASE, 7);
  const cps = bricks.filter((b) => (b.flags & BF_CHECKPOINT) !== 0);
  assert.equal(cps.length, CORRIDOR_SESSIONS_PER_ROUND);
  cps.forEach((cp, i) => {
    assert.equal(cp.tag, `cp_${i}`);
    assert.equal(cp.param, i);
    assert.equal(cp.z, i * CORRIDOR_SESSION_LENGTH);
  });
  const finish = bricks.filter((b) => (b.flags & BF_FINISH) !== 0);
  assert.equal(finish.length, 1);
  assert.equal(finish[0].tag, 'obby_finish');
  assert.ok(bricks.some((b) => (b.flags & BF_KILL) !== 0), 'lava floor present');
});

test('buildCorridorRound is deterministic and does not mutate the base', () => {
  const snapshot = JSON.stringify(BASE);
  const a = buildCorridorRound(BASE, 42);
  const b = buildCorridorRound(BASE, 42);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(BASE), snapshot);
  assert.notDeepEqual(buildCorridorRound(BASE, 43), a);
});
