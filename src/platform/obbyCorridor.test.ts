import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BF_BOUNCE,
  BF_CHECKPOINT,
  BF_FINISH,
  BF_KILL,
  BF_MOVING,
  BF_SOLID,
  BF_TRUSS,
  BF_VANISHING,
  MAT_SPAWN,
  WorldState,
} from '../engine/physics';
import { loadCustomPlace } from '../engine/maps';
import { unpackBricks, type SerializedBrick } from '../../server/types';
import { OFFICIAL_PLACE_JSON_BY_ID } from './officialPlaces';
import { CORRIDOR_BANK, buildCorridorRound, pickCorridorSessions } from './obbyCorridor';
import {
  CORRIDOR_SESSIONS_PER_ROUND,
  CORRIDOR_SESSION_LENGTH,
  KIND_BOUNCE,
  KIND_DECO,
  KIND_KILLBAR,
  KIND_LAVA,
  KIND_MOVING,
  KIND_SOLID,
  KIND_TRUSS,
  KIND_VANISHING,
  KIND_WALL,
  canJump,
  chainCompletable,
  sessionShapeErrors,
  sessionsLinkable,
  type CorridorSession,
} from './obbyCorridorCore';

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

test('36-session bank covers all 6 themes and modern obstacle mechanics with proper engine flags', () => {
  assert.equal(CORRIDOR_BANK.length, 36, 'bank should have 36 themed sessions (6 themes x 6 archetypes)');

  const kindCounts = new Map<number, number>();
  for (const s of CORRIDOR_BANK) {
    let hasWalls = 0;
    let hasDeco = 0;
    for (const box of s) {
      const k = box[6];
      kindCounts.set(k, (kindCounts.get(k) ?? 0) + 1);
      if (k === KIND_WALL) hasWalls++;
      if (k === KIND_DECO) hasDeco++;
    }
    assert.ok(hasWalls >= 2, 'every session should have left/right anti-exploit containment walls');
    assert.ok(hasDeco >= 6, 'every session should have architectural deco trim and arches');
  }

  for (const requiredKind of [
    KIND_SOLID,
    KIND_LAVA,
    KIND_KILLBAR,
    KIND_MOVING,
    KIND_VANISHING,
    KIND_BOUNCE,
    KIND_TRUSS,
    KIND_WALL,
    KIND_DECO,
  ]) {
    assert.ok((kindCounts.get(requiredKind) ?? 0) > 0, `bank missing kind ${requiredKind}`);
  }

  // Verify buildCorridorRound maps all mechanics to proper engine flags across rounds
  const allBricks: SerializedBrick[] = [];
  for (let r = 0; r < 16; r++) {
    allBricks.push(...buildCorridorRound([], r));
  }
  assert.ok(allBricks.some((b) => (b.flags & BF_MOVING) !== 0 && (b.moveAxis ?? 0) > 0), 'BF_MOVING present');
  assert.ok(allBricks.some((b) => (b.flags & BF_VANISHING) !== 0), 'BF_VANISHING present');
  assert.ok(allBricks.some((b) => (b.flags & BF_BOUNCE) !== 0), 'BF_BOUNCE present');
  assert.ok(allBricks.some((b) => (b.flags & BF_TRUSS) !== 0), 'BF_TRUSS present');
  assert.ok(allBricks.some((b) => (b.flags & BF_KILL) !== 0 && b.y > -2), 'elevated BF_KILL kill-bars present');
  assert.ok(allBricks.some((b) => b.flags === 0), 'non-collidable deco bricks (flags=0) present');

  // Critical engine invariant: BF_TRUSS must NEVER carry BF_SOLID
  for (const b of allBricks) {
    if (b.flags & BF_TRUSS) {
      assert.equal(b.flags & BF_SOLID, 0, 'BF_TRUSS brick must never have BF_SOLID set');
    }
  }
});

test('validator checks 3D walkable overlaps, wall bounds, truss height, and bounce/truss jumps', () => {
  const overlapping: CorridorSession = [
    [0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 21],
    [0, -5, 20, 24, 2, 40, KIND_LAVA, 3],
    [0, -0.75, 10, 4, 1.5, 4, KIND_SOLID, 7],
    [1, -0.75, 10, 4, 1.5, 4, KIND_MOVING, 6],
  ];
  assert.ok(sessionShapeErrors(overlapping).some((e) => e.includes('overlap in 3D')));

  const badWall: CorridorSession = [
    [0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 21],
    [5, 6, 20, 1, 20, 40, KIND_WALL, 12],
  ];
  assert.ok(sessionShapeErrors(badWall).some((e) => e.includes('wall box')));

  const shortTruss: CorridorSession = [
    [0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 21],
    [0, 1, 10, 2, 2, 1.5, KIND_TRUSS, 22],
  ];
  assert.ok(sessionShapeErrors(shortTruss).some((e) => e.includes('truss box')));

  // Bounce pad rise & truss climb reachability
  assert.equal(
    canJump(
      { x: 0, z: 7, top: 0, hx: 2, hz: 2, kind: KIND_BOUNCE },
      { x: 0, z: 16, top: 9.5, hx: 2, hz: 2, kind: KIND_SOLID }
    ),
    true,
    'bounce pad reaches +9.5 rise'
  );
  assert.equal(
    canJump(
      { x: 0, z: 7, top: 0, hx: 2, hz: 2, kind: KIND_SOLID },
      { x: 0, z: 10.5, top: 8, bottom: 0, hx: 1.2, hz: 0.7, kind: KIND_TRUSS }
    ),
    true,
    'player can enter truss from base platform'
  );
  assert.equal(
    canJump(
      { x: 0, z: 10.5, top: 8, bottom: 0, hx: 1.2, hz: 0.7, kind: KIND_TRUSS },
      { x: 0, z: 14, top: 8, hx: 2, hz: 2, kind: KIND_SOLID }
    ),
    true,
    'player can exit truss onto upper platform'
  );
});

test('obby.json base has >= 300 bricks, grounded start spawns, finish >= 360, safe skipper teleport, and loads cleanly in WorldState', () => {
  const raw = OFFICIAL_PLACE_JSON_BY_ID['obby'];
  const baseBricks = unpackBricks(raw.packedBricks);
  assert.ok(baseBricks.length >= 300, `obby.json base should have >= 300 bricks, got ${baseBricks.length}`);

  // 4 start spawn pads grounded on top of solid floor
  const spawns = baseBricks.filter((b) => b.mat === MAT_SPAWN);
  assert.equal(spawns.length, 4, 'obby.json should have exactly 4 start spawn pads');
  for (const sp of spawns) {
    const spBottom = sp.y - sp.sy / 2;
    const hasSupport = baseBricks.some(
      (f) =>
        f !== sp &&
        (f.flags & BF_SOLID) !== 0 &&
        Math.abs(f.y + f.sy / 2 - spBottom) < 0.05 &&
        Math.abs(f.x - sp.x) <= (f.sx + sp.sx) / 2 &&
        Math.abs(f.z - sp.z) <= (f.sz + sp.sz) / 2
    );
    assert.ok(hasSupport, `spawn at (${sp.x}, ${sp.y}, ${sp.z}) has no solid floor directly beneath it`);
  }

  // Finish pad at z >= 360
  const finish = baseBricks.find((b) => b.tag === 'obby_finish');
  assert.ok(finish, 'obby_finish pad must exist');
  assert.ok((finish.flags & BF_FINISH) !== 0, 'obby_finish must have BF_FINISH');
  assert.ok(finish.z >= 360, `obby_finish should sit at z >= 360, got ${finish.z}`);

  // Skipper teleport ob_83 points safely inside Start Lobby (z < 0)
  let tpZ: number | null = null;
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.id === 'ob_83' && node.op === 'p_tp_pos') {
      tpZ = Number(node.fields?.z);
    }
    if (Array.isArray(node.body)) node.body.forEach(visit);
    if (Array.isArray(node.elseBody)) node.elseBody.forEach(visit);
  };
  for (const sc of raw.scripts) {
    for (const st of sc.stacks) st.forEach(visit);
  }
  assert.ok(tpZ !== null && tpZ < 0, `ob_83 skipper teleport should be inside Start Lobby (z < 0), got ${tpZ}`);

  // Initial HUD values
  const stageEl = raw.customGui.find((g) => g.id === 'ob-stage');
  const barEl = raw.customGui.find((g) => g.id === 'ob-bar');
  assert.equal(stageEl?.text, 'Session 1 / 9');
  assert.equal(barEl?.barValue, 0);

  // Real-engine loadCustomPlace + buildCorridorRound: 0 dropped bricks, 4 spawns, 9 checkpoints cp_0..cp_8
  const roundBricks = buildCorridorRound(baseBricks, 0);
  const world = new WorldState();
  loadCustomPlace(world, roundBricks, raw.tools, raw.killPlaneY, raw.joints, raw.customTools);
  assert.equal(world.brickCount, roundBricks.length, 'loadCustomPlace should drop 0 bricks');
  assert.equal(world.spawnCount, 4, 'world should register 4 start spawns');
  assert.equal(world.cpCount, 9, 'world should register 9 checkpoints');
  for (let i = 0; i < 9; i++) {
    let found = -1;
    for (let idx = 0; idx < world.brickCount; idx++) {
      if (world.getBrickTag(idx) === `cp_${i}`) {
        found = idx;
        break;
      }
    }
    assert.ok(found >= 0, `missing checkpoint tag cp_${i} in loaded WorldState`);
  }
});

test('Block 2 SUB4 (RB-224/RB-225/RB-301): sessionShapeErrors validates vertical ampY, moving swept overlaps, and wall inner face', () => {
  const entry = [0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, 1] as const;

  // RB-224: vertical moving platform sweeping above 14 or below -2 / lava top
  const badAmpYHigh = sessionShapeErrors([
    entry,
    [0, 12, 12, 4, 1.5, 4, KIND_MOVING, 2, 0, 0, 0, 2, 3, 1, 0],
  ]);
  assert.ok(badAmpYHigh.some((e) => e.includes('top outside [-2, 14]')), 'must reject vertical moving platform sweeping above 14');

  const badAmpYLava = sessionShapeErrors([
    entry,
    [0, -2.25, 12, 4, 1.5, 4, KIND_MOVING, 2, 0, 0, 0, 2, 2, 1, 0],
  ]);
  assert.ok(badAmpYLava.some((e) => e.includes('sweeps below lava top')), 'must reject vertical moving platform sweeping into lava');

  // RB-225: moving platform swept volume overlapping adjacent solid platform
  const badSweptOverlap = sessionShapeErrors([
    entry,
    [0, -0.75, 10, 4, 1.5, 4, KIND_SOLID, 1],
    [6, -0.75, 10, 4, 1.5, 4, KIND_MOVING, 2, 0, 0, 0, 1, 3, 1, 0],
  ]);
  assert.ok(badSweptOverlap.some((e) => e.includes('overlap in 3D')), 'must reject moving platform whose swept volume overlaps a walkable box');

  // RB-301: thick wall whose center is >= CORRIDOR_HALF_WIDTH but inner face intrudes
  const badThickWall = sessionShapeErrors([
    entry,
    [0, -0.75, 10, 4, 1.5, 4, KIND_SOLID, 1],
    [12.5, 10, 20, 4, 24, 40, KIND_WALL, 23],
  ]);
  assert.ok(badThickWall.some((e) => e.includes('wall box') && e.includes('inside corridor width')), 'must reject wall whose inner face intrudes into corridor');
});
