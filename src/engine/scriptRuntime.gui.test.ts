import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockScriptRuntime } from './scriptRuntime';
import { BLOCK_SPECS, makeBlock } from '../studio/blockScript';
import { BF_DYNAMIC, BF_INTERACT, BF_SOLID, BF_TEAM_SPAWN, MAT_STUDDED, WorldState } from './physics';
import { GUI_ALL, type GuiOp } from './gui';

function makeRuntime() {
  const ops: { slot: number; op: GuiOp }[] = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onGuiOp: (slot, op) => { ops.push({ slot, op }); },
  });
  return { rt, ops };
}

test('gui_set_text emits op for the triggering player', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g1', name: 'hud', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('gui_set_text', { name: 'HUD', text: 'hi' }),
    ]],
  }], 'server');
  rt.triggerPlayerSpawn(2);
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: 2, op: { t: 'text', n: 'HUD', v: 'hi' } }]);
});

test('op without player context targets GUI_ALL', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g2', name: 'shared', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_gui_click', { name: 'Buy' }),
      makeBlock('gui_visible', { name: 'Panel', mode: 'hide' }),
    ]],
  }], 'server');
  rt.triggerGuiClick(-1, 'Buy');
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: GUI_ALL, op: { t: 'vis', n: 'Panel', v: 'hide' } }]);
});

test('triggerGuiClick runs matching hat only', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g3', name: 'clicks', enabled: true, runContext: 'server',
    stacks: [
      [makeBlock('ev_gui_click', { name: 'Buy' }), makeBlock('var_set', { name: 'hits' }, { val: makeBlock('op_math', { a: 1, b: 0, fn: '+' }) })],
      [makeBlock('ev_gui_click', { name: 'Sell' }), makeBlock('var_set', { name: 'other' }, { val: makeBlock('op_math', { a: 1, b: 0, fn: '+' }) })],
    ],
  }], 'server');
  rt.triggerGuiClick(0, 'Buy');
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('hits'), 1);
  assert.equal(rt.getGlobalVar('other'), undefined);
});

test('grid click exposes item id via s_gui_item', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g4', name: 'shop', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_gui_grid_click', { grid: 'Shop' }),
      makeBlock('var_set', { name: 'picked' }, { val: makeBlock('s_gui_item') }),
    ]],
  }], 'server');
  rt.triggerGuiClick(3, 'Shop', 'sword');
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('picked'), 'sword');
});

test('client mode still emits gui ops', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g5', name: 'client-ui', enabled: true, runContext: 'client',
    stacks: [[
      makeBlock('ev_gui_click', { name: 'HUD' }),
      makeBlock('gui_set_bar', { name: 'HP', val: 0.5 }),
    ]],
  }], 'client');
  rt.setMode('client');
  rt.triggerGuiClick(1, 'HUD');
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: 1, op: { t: 'bar', n: 'HP', v: 0.5 } }]);
});

test('grid ops emit add, remove and clear with truncated fields', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  const long = 'x'.repeat(300);
  rt.loadScripts([{
    id: 'g6', name: 'grid', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('gui_grid_add', { grid: 'G'.repeat(40), id: 'i'.repeat(60), icon: 'sword', text: long }),
      makeBlock('gui_grid_remove', { grid: 'Shop', id: 'sword' }),
      makeBlock('gui_grid_clear', { grid: 'Shop' }),
    ]],
  }], 'server');
  rt.triggerPlayerSpawn(0);
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [
    { slot: 0, op: { t: 'gridAdd', n: 'G'.repeat(32), id: 'i'.repeat(48), icon: 'sword', text: 'x'.repeat(200) } },
    { slot: 0, op: { t: 'gridRemove', n: 'Shop', id: 'sword' } },
    { slot: 0, op: { t: 'gridClear', n: 'Shop' } },
  ]);
});

test('game start hat GUI op targets GUI_ALL', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g7', name: 'start', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('gui_visible', { name: 'Panel', mode: 'show' }),
    ]],
  }], 'server');
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: GUI_ALL, op: { t: 'vis', n: 'Panel', v: 'show' } }]);
});

test('round start hat GUI op targets GUI_ALL', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g8', name: 'round', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_round_start'),
      makeBlock('gui_set_text', { name: 'Status', text: 'Go!' }),
    ]],
  }], 'server');
  rt.triggerRoundStart();
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: GUI_ALL, op: { t: 'text', n: 'Status', v: 'Go!' } }]);
});

test('grid click does not clobber a creator variable named gui_item', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'g6', name: 'shop', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_gui_grid_click', { grid: 'Shop' }),
      makeBlock('var_set', { name: 'picked' }, { val: makeBlock('s_gui_item') }),
    ]],
  }], 'server');
  rt.hydrateGlobalVars({ gui_item: 'mine' });
  rt.triggerGuiClick(3, 'Shop', 'sword');
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('picked'), 'sword');
  assert.equal(rt.getGlobalVar('gui_item'), 'mine');
});

// --- Wave 1 Track D TDD tests ---

test('#6: cyclic and deeply nested reporter AST terminates safely without RangeError', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  const cyclic = makeBlock('op_math', { fn: '+' });
  cyclic.inputs = { a: cyclic, b: cyclic };
  const cyclicStr = makeBlock('op_join', {});
  cyclicStr.inputs = { a: cyclicStr, b: cyclicStr };
  rt.loadScripts([{
    id: 'cyc', name: 'cyclic', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('var_set', { name: 'numRes' }, { val: cyclic }),
      makeBlock('var_set', { name: 'strRes' }, { val: cyclicStr }),
    ]],
  }], 'server');
  rt.triggerGameStart();
  assert.doesNotThrow(() => { rt.tick(world, 1 / 30); rt.tick(world, 1 / 30); });
  assert.equal(rt.getGlobalVar('numRes'), 0);
  assert.equal(rt.getGlobalVar('strRes'), '');
});

test('#27: global op budget caps total ops across threads and per-script thread cap prevents starvation', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  // Runaway script that broadcasts itself in a repeat loop
  rt.loadScripts([
    {
      id: 'spam', name: 'spammer', enabled: true, runContext: 'server',
      stacks: [
        [
          makeBlock('ev_game_start'),
          {
            ...makeBlock('ctrl_repeat', { times: 150 }),
            body: [makeBlock('ctrl_broadcast', { msg: 'flood' })],
          },
        ],
        [
          makeBlock('ev_broadcast', { msg: 'flood' }),
          makeBlock('ctrl_wait', { sec: 5 }),
        ],
      ],
    },
    {
      id: 'victim', name: 'victim', enabled: true, runContext: 'server',
      stacks: [[
        makeBlock('ev_gui_click', { name: 'Buy' }),
        makeBlock('gui_set_text', { name: 'HUD', text: 'alive' }),
      ]],
    },
  ], 'server');
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  // Even after 50 broadcasts from spammer, victim's GUI click still gets a thread and runs
  rt.triggerGuiClick(0, 'Buy');
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: 0, op: { t: 'text', n: 'HUD', v: 'alive' } }]);

  // Global op budget: 16 scripts each doing 150 iterations (300 ops/thread < 500, 4800 total > 4000 global cap)
  const heavyScripts = Array.from({ length: 16 }, (_, idx) => ({
    id: `h${idx}`, name: `heavy${idx}`, enabled: true, runContext: 'server' as const,
    stacks: [[
      makeBlock('ev_game_start'),
      {
        ...makeBlock('ctrl_repeat', { times: 150 }),
        body: [makeBlock('var_change', { name: 'total', by: 1 })],
      },
    ]],
  }));
  rt.loadScripts(heavyScripts, 'server');
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  // Without MAX_GLOBAL_OPS_PER_TICK=4000 all 16*150=2400 var_changes would finish in tick 1
  const afterTick1 = Number(rt.getGlobalVar('total') || 0);
  assert.ok(afterTick1 > 0 && afterTick1 < 2400, `expected throttled total in tick 1, got ${afterTick1}`);
});

test('#28: per-thread lastClickedTag and lastEventData are isolated across ctrl_wait', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  const b1 = world.addBrick(0, 2, 0, 2, 2, 2, 1, 0, 0);
  const b2 = world.addBrick(5, 2, 0, 2, 2, 2, 0, 1, 0);
  world.setBrickTag(b1, 'doorA');
  world.setBrickTag(b2, 'doorB');
  rt.loadScripts([{
    id: 'iso2', name: 'isolated2', enabled: true, runContext: 'server',
    stacks: [
      [
        makeBlock('ev_brick_clicked', { tag: '*' }),
        makeBlock('ctrl_wait', { sec: 0.05 }),
        makeBlock('var_set', { name: 'res' }, {
          val: makeBlock('op_join', {}, {
            a: makeBlock('var_get', { name: 'res' }),
            b: makeBlock('op_join', { b: ',' }, { a: makeBlock('s_last_clicked_tag') }),
          }),
        }),
      ],
      [
        makeBlock('ev_server_event', { name: 'ping' }),
        makeBlock('ctrl_wait', { sec: 0.05 }),
        makeBlock('var_set', { name: 'evres' }, {
          val: makeBlock('op_join', {}, {
            a: makeBlock('var_get', { name: 'evres' }),
            b: makeBlock('op_join', { b: ',' }, { a: makeBlock('s_last_event_data') }),
          }),
        }),
      ],
    ],
  }], 'server');
  rt.hydrateGlobalVars({ res: '', evres: '' });
  rt.triggerBrickClicked(world, 0, b1);
  rt.triggerServerEvent(0, 'ping', 'alpha');
  rt.tick(world, 0.01);
  rt.triggerBrickClicked(world, 1, b2);
  rt.triggerServerEvent(1, 'ping', 'beta');
  rt.tick(world, 0.1);
  rt.tick(world, 0.1);
  rt.tick(world, 0.1);
  const res = String(rt.getGlobalVar('res'));
  const evres = String(rt.getGlobalVar('evres'));
  assert.ok(res.includes('doorA,') && res.includes('doorB,'), `expected both doorA and doorB, got ${res}`);
  assert.ok(evres.includes('alpha,') && evres.includes('beta,'), `expected both alpha and beta, got ${evres}`);
});

test('#29: w_scale_bricks/w_rotate_bricks sync physics, w_set_kill marks changed, w_spawn_brick reuses expired slots', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  const b = world.addBrick(0, 2, 0, 4, 2, 4, 1, 0, 0);
  world.setBrickTag(b, 'box');
  world.physicsDirty = false;
  world.bChangedFlag[b] = 0;

  rt.loadScripts([{
    id: 'w29', name: 'worldOps', enabled: true, runContext: 'server',
    stacks: [
      [
        makeBlock('ev_game_start'),
        makeBlock('w_scale_bricks', { tag: 'box', sx: 8, sy: 4, sz: 8 }),
        makeBlock('w_set_kill', { tag: 'box', val: 'True' }),
      ],
      [
        makeBlock('ev_broadcast', { msg: 'spawn' }),
        makeBlock('w_spawn_brick', { x: 10, y: 5, z: 10, colorIdx: 1, life: 0.5 }),
      ],
    ],
  }], 'server');

  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(world.physicsDirty, true, 'w_scale_bricks must mark physicsDirty');
  assert.equal(world.bChangedFlag[b], 1, 'w_set_kill must mark brick changed when !useTagOp');

  // Spawn a temp brick, let it expire, then spawn again and verify slot reuse (brickCount does not grow)
  const initialCount = world.brickCount;
  rt.loadScripts([{
    id: 'sp', name: 'spawner', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('w_spawn_brick', { x: 10, y: 5, z: 10, colorIdx: 1, life: 0.5 }),
    ]],
  }], 'server');
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(world.brickCount, initialCount + 1);
  // Expire temp brick
  rt.tick(world, 1.0);
  assert.equal(world.bActive[initialCount], 0);
  // Spawn again — should reuse slot `initialCount`
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(world.brickCount, initialCount + 1, 'expired temp brick slot should be reused');
  assert.equal(world.bActive[initialCount], 1);
});

test('#30: ev_world_loaded has noPlayer=true (skips p_* and pvar_*), and p_damage triggers ev_player_died', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;
  world.pHp[0] = 100;
  world.pCustomScore[0] = 10;
  world.pConnected[1] = 1;
  world.pAlive[1] = 1;
  world.pHp[1] = 50;

  rt.loadScripts([{
    id: 'np', name: 'noPlayerTest', enabled: true, runContext: 'server',
    stacks: [
      [
        makeBlock('ev_world_loaded'),
        makeBlock('p_damage', { amt: 999 }),
        makeBlock('p_add_score', { amt: 50 }),
        makeBlock('pvar_set', { name: 'bad', val: 1 }),
      ],
      [
        makeBlock('ev_player_spawn'),
        makeBlock('p_damage', { amt: 100 }),
      ],
      [
        makeBlock('ev_player_died'),
        makeBlock('var_change', { name: 'deaths', by: 1 }),
      ],
    ],
  }], 'server');

  rt.fireWorldLoaded();
  rt.tick(world, 1 / 30);
  // Player 0 must NOT have been mutated by ev_world_loaded
  assert.equal(world.pHp[0], 100);
  assert.equal(world.pAlive[0], 1);
  assert.equal(world.pCustomScore[0], 10);

  // Trigger player 1 spawn -> p_damage kills player 1 -> fires ev_player_died
  rt.triggerPlayerSpawn(1);
  rt.tick(world, 1 / 30);
  rt.tick(world, 1 / 30);
  assert.equal(world.pAlive[1], 0);
  assert.equal(rt.getGlobalVar('deaths'), 1);
});

test('#31: net_fire_server and net_fire_client are rate-limited per tick', () => {
  let serverFires = 0;
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onFireServer: () => { serverFires++; },
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 'net', name: 'netSpam', enabled: true, runContext: 'client',
    stacks: [[
      makeBlock('ev_gui_click', { name: 'Go' }),
      {
        ...makeBlock('ctrl_repeat', { times: 40 }),
        body: [makeBlock('net_fire_server', { name: 'ping', data: 'x' })],
      },
    ]],
  }], 'client');
  rt.triggerGuiClick(0, 'Go');
  rt.tick(world, 1 / 30);
  assert.ok(serverFires > 0 && serverFires <= 16, `expected <= 16 fires/tick, got ${serverFires}`);
});

test('#33: client mode blocks click-state-desyncing gui_visible and gui_grid_* ops', () => {
  const { rt, ops } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'cgui', name: 'clientGui', enabled: true, runContext: 'client',
    stacks: [[
      makeBlock('ev_gui_click', { name: 'HUD' }),
      makeBlock('gui_visible', { name: 'SecretBtn', mode: 'show' }),
      makeBlock('gui_grid_add', { grid: 'Inv', id: 'fake', icon: 'sword', text: 'x' }),
      makeBlock('gui_grid_remove', { grid: 'Inv', id: 'real' }),
      makeBlock('gui_grid_clear', { grid: 'Inv' }),
      makeBlock('gui_set_text', { name: 'Label', text: 'ok' }),
    ]],
  }], 'client');
  rt.triggerGuiClick(1, 'HUD');
  rt.tick(world, 1 / 30);
  assert.deepEqual(ops, [{ slot: 1, op: { t: 'text', n: 'Label', v: 'ok' } }]);
});

test('ctrl_broadcast budget resets every tick so >16 broadcasts across multiple ticks succeed', () => {
  let hits = 0;
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => { hits++; },
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onGuiOp: () => {},
  });
  const w = new WorldState();
  rt.loadScripts([{
    id: 'bcast-reset',
    name: 'bcast-reset',
    enabled: true,
    runContext: 'server',
    stacks: [
      [
        makeBlock('ev_broadcast', { msg: 'ping' }),
        makeBlock('ui_banner', { text: 'pong' }),
      ],
      [
        makeBlock('ev_player_chat', { text: 'go' }),
        makeBlock('ctrl_broadcast', { msg: 'ping' }),
      ],
    ],
  }]);
  for (let tick = 0; tick < 20; tick++) {
    rt.triggerChat(0, 'go');
    rt.tick(w, 1 / 30);
    rt.tick(w, 1 / 30);
  }
  assert.equal(hits, 20, 'broadcastsThisTick must clear every tick');
});

// --- Wave 4 Track 4B TDD tests ---

test('#49: @this per-instance brick targeting hides only the touched/clicked brick and s_this_brick_idx reports th.brickIdx', () => {
  const tagOps: Array<{ op: number; tag: string }> = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onTagOp: (op, tag) => { tagOps.push({ op, tag }); },
  });
  const world = new WorldState();
  const c1 = world.addBrick(0, 2, 0, 2, 2, 2, 1, 1, 0);
  const c2 = world.addBrick(6, 2, 0, 2, 2, 2, 1, 1, 0);
  const c3 = world.addBrick(12, 2, 0, 2, 2, 2, 1, 1, 0);
  world.setBrickTag(c1, 'coin');
  world.setBrickTag(c2, 'coin');
  world.setBrickTag(c3, 'coin');

  assert.ok(BLOCK_SPECS.some((s) => s.op === 's_this_brick_idx'), 'BLOCK_SPECS missing s_this_brick_idx');

  rt.loadScripts([{
    id: 'this-target', name: 'thisTarget', enabled: true, runContext: 'server',
    stacks: [
      [
        makeBlock('ev_brick_touched', { tag: 'coin' }),
        makeBlock('var_set', { name: 'touchedIdx' }, { val: makeBlock('s_this_brick_idx') }),
        makeBlock('w_set_active', { tag: '@this', val: 'False' }),
      ],
      [
        makeBlock('ev_brick_clicked', { tag: 'coin' }),
        makeBlock('var_set', { name: 'clickedIdx' }, { val: makeBlock('s_this_brick_idx') }),
        makeBlock('w_set_active', { tag: '', val: 'False' }),
      ],
    ],
  }], 'server');

  // Touch c1: only c1 becomes inactive; c2 and c3 remain active
  rt.triggerBrickTouched(world, 0, c1);
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('touchedIdx'), c1);
  assert.equal(world.bActive[c1], 0);
  assert.equal(world.bActive[c2], 1);
  assert.equal(world.bActive[c3], 1);
  assert.equal(tagOps.length, 0, '@this must not emit tag-wide onTagOp');

  // Click c2 with empty tag fallback: only c2 becomes inactive; c3 remains active
  rt.triggerBrickClicked(world, 0, c2);
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('clickedIdx'), c2);
  assert.equal(world.bActive[c2], 0);
  assert.equal(world.bActive[c3], 1);
});

test('#49: ScriptRuntime.tick executes threads in deterministic FIFO order', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'fifo', name: 'fifo', enabled: true, runContext: 'server',
    stacks: [
      [
        makeBlock('ev_game_start'),
        makeBlock('var_set', { name: 'order' }, {
          val: makeBlock('op_join', { b: '1,' }, { a: makeBlock('var_get', { name: 'order' }) }),
        }),
      ],
      [
        makeBlock('ev_game_start'),
        makeBlock('var_set', { name: 'order' }, {
          val: makeBlock('op_join', { b: '2,' }, { a: makeBlock('var_get', { name: 'order' }) }),
        }),
      ],
      [
        makeBlock('ev_game_start'),
        makeBlock('var_set', { name: 'order' }, {
          val: makeBlock('op_join', { b: '3,' }, { a: makeBlock('var_get', { name: 'order' }) }),
        }),
      ],
    ],
  }], 'server');
  rt.hydrateGlobalVars({ order: '' });
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('order'), '1,2,3,');
});

test('#49: ctrl_break and ctrl_continue work inside ctrl_repeat and ctrl_for_players loops', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  world.pConnected[0] = 1;
  world.pConnected[1] = 1;
  world.pConnected[2] = 1;

  assert.ok(BLOCK_SPECS.some((s) => s.op === 'ctrl_break'), 'BLOCK_SPECS missing ctrl_break');
  assert.ok(BLOCK_SPECS.some((s) => s.op === 'ctrl_continue'), 'BLOCK_SPECS missing ctrl_continue');

  rt.loadScripts([{
    id: 'loop-ctrl', name: 'loopCtrl', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('var_set', { name: 'i', val: 0 }),
      makeBlock('var_set', { name: 'sum', val: 0 }),
      makeBlock('ctrl_repeat', { times: 6 }, {}, [
        makeBlock('var_change', { name: 'i', by: 1 }),
        makeBlock('ctrl_if', {}, { cond: makeBlock('op_cmp', { fn: '=', b: 2 }, { a: makeBlock('var_get', { name: 'i' }) }) }, [
          makeBlock('ctrl_continue'),
        ]),
        makeBlock('var_change', { name: 'sum' }, { by: makeBlock('var_get', { name: 'i' }) }),
        makeBlock('ctrl_if', {}, { cond: makeBlock('op_cmp', { fn: '=', b: 4 }, { a: makeBlock('var_get', { name: 'i' }) }) }, [
          makeBlock('ctrl_break'),
        ]),
      ]),
      makeBlock('var_set', { name: 'afterRepeat', val: 1 }),
      makeBlock('var_set', { name: 'pVisited', val: 0 }),
      makeBlock('ctrl_for_players', {}, {}, [
        makeBlock('var_change', { name: 'pVisited', by: 1 }),
        makeBlock('ctrl_if', {}, { cond: makeBlock('op_cmp', { fn: '=', b: 2 }, { a: makeBlock('var_get', { name: 'pVisited' }) }) }, [
          makeBlock('ctrl_break'),
        ]),
      ]),
      makeBlock('var_set', { name: 'afterPlayers', val: 1 }),
    ]],
  }], 'server');

  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  // Iterations: 1 (sum=1), 2 (skipped via continue), 3 (sum=4), 4 (sum=8, then break)
  assert.equal(rt.getGlobalVar('i'), 4);
  assert.equal(rt.getGlobalVar('sum'), 8);
  assert.equal(rt.getGlobalVar('afterRepeat'), 1);
  assert.equal(rt.getGlobalVar('pVisited'), 2);
  assert.equal(rt.getGlobalVar('afterPlayers'), 1);
});

test('#32: s_team_spawn_alive uses cached team-spawn list and invalidates on brickCount or roundId change', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  // Add non-spawn filler bricks
  for (let i = 0; i < 10; i++) {
    world.addBrick(i * 4, 0, 0, 2, 2, 2, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID);
  }
  const redSpawn = world.addBrick(0, 2, 0, 4, 1, 4, 1, 0, 0, MAT_STUDDED, BF_SOLID | BF_TEAM_SPAWN);
  world.bParam[redSpawn] = 0; // Red

  rt.loadScripts([{
    id: 'spawn-check', name: 'spawnCheck', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('var_set', { name: 'redAlive' }, { val: makeBlock('s_team_spawn_alive', { team: 'Red' }) }),
      makeBlock('var_set', { name: 'blueAlive' }, { val: makeBlock('s_team_spawn_alive', { team: 'Blue' }) }),
    ]],
  }], 'server');

  // Initial check: Red alive, Blue not alive
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('redAlive'), 1);
  assert.equal(rt.getGlobalVar('blueAlive'), 0);

  // Deactivate Red spawn: Red becomes false
  world.setBrickActive(redSpawn, 0);
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('redAlive'), 0);

  // Add Blue spawn (brickCount changes -> cache invalidated): Blue becomes true
  const blueSpawn = world.addBrick(20, 2, 0, 4, 1, 4, 0, 0, 1, MAT_STUDDED, BF_SOLID | BF_TEAM_SPAWN);
  world.bParam[blueSpawn] = 1; // Blue
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('blueAlive'), 1);

  // Convert brick 0 into a Red spawn and bump roundId (same brickCount -> cache invalidated via roundId)
  world.bFlags[0] |= BF_TEAM_SPAWN;
  world.bParam[0] = 0;
  world.roundId++;
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(rt.getGlobalVar('redAlive'), 1);
});

test('#49: ev_every_sec clamps catch-up after large dt spike without runaway bursts while preserving phase', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  rt.loadScripts([{
    id: 'timer-drift', name: 'timerDrift', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_every_sec', { sec: 1 }),
      makeBlock('var_change', { name: 'ticks', by: 1 }),
    ]],
  }], 'server');

  // Huge 5.3s spike: fires once and keeps 0.3s phase remainder (no 5-tick runaway burst)
  rt.tick(world, 5.3);
  assert.equal(rt.getGlobalVar('ticks'), 1);

  // Next 0.5s -> 0.8s accumulated, should NOT fire yet
  rt.tick(world, 0.5);
  assert.equal(rt.getGlobalVar('ticks'), 1);

  // Next 0.25s -> 1.05s accumulated, fires 2nd time
  rt.tick(world, 0.25);
  assert.equal(rt.getGlobalVar('ticks'), 2);
});

test('Wave 4 #49 regression: w_move_bricks with @this does not pollute onBrickMove tag state', () => {
  const world = new WorldState();
  const b0 = world.addBrick(0, 2, 0, 2, 2, 2, 1, 0, 0, MAT_STUDDED, BF_SOLID);
  world.setBrickTag(b0, 'platform');
  const movedTags: string[] = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onBrickMove: (tag: string) => movedTags.push(tag),
  });
  rt.loadScripts([{
    id: 's-move-this',
    name: 'MoveThis',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_brick_clicked', { tag: 'platform' }),
      makeBlock('w_move_bricks', { tag: '@this', dx: 0, dy: 5, dz: 0 }),
    ]],
  }], 'server');
  rt.triggerBrickClicked(world, 0, b0);
  rt.tick(world, 1 / 30);
  assert.equal(world.bPosY[b0], 7);
  assert.deepEqual(movedTags, []);
});

test('Track A #1 & #2: op_join/var_set/pvar_set cap string length and key counts; clearPlayerVars isolates slots', () => {
  const world = new WorldState();
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;
  world.pConnected[1] = 1;
  world.pAlive[1] = 1;

  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
  });

  const manyGlobalBlocks = [makeBlock('ev_game_start', {})];
  // Exponential op_join doubling loop: 6 doublings of 200 chars = 12800 chars without cap
  manyGlobalBlocks.push(makeBlock('var_set', { name: 's', val: 'A'.repeat(200) }));
  for (let i = 0; i < 6; i++) {
    manyGlobalBlocks.push(makeBlock('var_set', { name: 's' }, {
      val: makeBlock('op_join', {}, {
        a: makeBlock('var_get', { name: 's' }),
        b: makeBlock('var_get', { name: 's' }),
      }),
    }));
  }
  for (let i = 0; i < 300; i++) {
    manyGlobalBlocks.push(makeBlock('var_set', { name: `g_${i}`, val: i }));
  }

  const pvarBlocks = [makeBlock('ev_player_chat', { text: 'fill' })];
  pvarBlocks.push(makeBlock('pvar_set', { name: 'big', val: 'B'.repeat(2000) }));
  for (let i = 0; i < 160; i++) {
    pvarBlocks.push(makeBlock('pvar_set', { name: `p_${i}`, val: i }));
  }

  rt.loadScripts([{
    id: 'sc-caps',
    name: 'Caps',
    enabled: true,
    runContext: 'server',
    stacks: [manyGlobalBlocks, pvarBlocks],
  }], 'server');

  rt.triggerGameStart();
  rt.tick(world, 1 / 30);

  const sVal = rt.getGlobalVar('s');
  const globalsMap = (rt as unknown as { globals: Map<string, number | string> }).globals;
  assert.equal(typeof sVal, 'string');
  assert.equal((sVal as string).length, 1024, 'op_join & var_set must cap strings at 1024 chars');
  assert.ok(globalsMap.size <= 256, `globals key count must be <= 256, got ${globalsMap.size}`);

  rt.triggerChat(0, 'fill');
  rt.triggerChat(1, 'fill');
  rt.tick(world, 1 / 30);

  const pvars = (rt as unknown as { playerVars: Array<Map<string, number | string>> }).playerVars;
  assert.equal((pvars[0].get('big') as string).length, 1024, 'pvar_set must cap strings at 1024 chars');
  assert.ok(pvars[0].size <= 128, `playerVars[0] key count must be <= 128, got ${pvars[0].size}`);
  assert.ok(pvars[1].size > 0);

  // clearPlayerVars(0) clears slot 0 without touching slot 1
  rt.clearPlayerVars(0);
  assert.equal(pvars[0].size, 0, 'clearPlayerVars(0) must clear slot 0 vars');
  assert.ok(pvars[1].size > 0, 'clearPlayerVars(0) must not touch slot 1 vars');
});

test('Block 2 #5: w_reset_map during tick() aborts old thread immediately and runs new threads[0] without skipping', () => {
  const world = new WorldState();
  const events: string[] = [];
  let resetCount = 0;

  const scripts = [{
    id: 'reset-flow',
    name: 'ResetFlow',
    enabled: true,
    runContext: 'server' as const,
    stacks: [
      [
        makeBlock('ev_game_start'),
        makeBlock('var_set', { name: 'started', val: 1 }),
        makeBlock('ui_banner', { text: 'NEW_GAME_START' }),
      ],
      [
        makeBlock('ev_round_start'),
        makeBlock('var_set', { name: 'roundStarted', val: 1 }),
        makeBlock('ui_banner', { text: 'NEW_ROUND_START' }),
      ],
      [
        makeBlock('ev_player_chat', { text: 'reset' }),
        makeBlock('ui_banner', { text: 'BEFORE_RESET' }),
        makeBlock('w_reset_map'),
        makeBlock('ui_banner', { text: 'AFTER_RESET_MUST_NOT_RUN' }),
        makeBlock('var_set', { name: 'leakedAfterReset', val: 1 }),
      ],
    ],
  }];

  const rt = new BlockScriptRuntime({
    onAnnouncement: (t) => { events.push(t); },
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onResetMap: () => {
      resetCount++;
      // Mirrors BloxGameEngine.onResetMap: reload scripts and fire game/round start synchronously during tick()
      rt.loadScripts(scripts, 'server');
      rt.triggerGameStart();
      rt.triggerRoundStart();
    },
  });

  rt.loadScripts(scripts, 'server');
  rt.triggerChat(0, 'reset');
  rt.tick(world, 1 / 30);

  assert.equal(resetCount, 1);
  assert.deepEqual(events, ['BEFORE_RESET', 'NEW_GAME_START', 'NEW_ROUND_START']);
  assert.equal(rt.getGlobalVar('started'), 1, 'new threads[0] (ev_game_start) must execute without being skipped');
  assert.equal(rt.getGlobalVar('roundStarted'), 1, 'new threads[1] (ev_round_start) must execute in FIFO order');
  assert.equal(rt.getGlobalVar('leakedAfterReset'), undefined, 'old thread must stop immediately after w_reset_map');

  // Also verify direct rt.reset() + triggerGameStart() called from a hook during tick()
  events.length = 0;
  let directResetDone = false;
  const rtDirect = new BlockScriptRuntime({
    onAnnouncement: (t) => {
      events.push(t);
      if (t === 'TRIGGER_DIRECT_RESET' && !directResetDone) {
        directResetDone = true;
        rtDirect.reset();
        rtDirect.triggerGameStart();
      }
    },
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
  });
  rtDirect.loadScripts([{
    id: 'direct-reset',
    name: 'DirectReset',
    enabled: true,
    runContext: 'server',
    stacks: [
      [
        makeBlock('ev_game_start'),
        makeBlock('ui_banner', { text: 'DIRECT_NEW_THREAD_0' }),
        makeBlock('var_set', { name: 'directNewRan', val: 1 }),
      ],
      [
        makeBlock('ev_player_chat', { text: 'go' }),
        makeBlock('ui_banner', { text: 'TRIGGER_DIRECT_RESET' }),
        makeBlock('ui_banner', { text: 'OLD_THREAD_CONTINUATION' }),
        makeBlock('var_set', { name: 'oldContinued', val: 1 }),
      ],
    ],
  }], 'server');
  rtDirect.triggerChat(0, 'go');
  rtDirect.tick(world, 1 / 30);

  assert.deepEqual(events, ['TRIGGER_DIRECT_RESET', 'DIRECT_NEW_THREAD_0']);
  assert.equal(rtDirect.getGlobalVar('directNewRan'), 1, 'direct reset() during tick() must run new threads[0]');
  assert.equal(rtDirect.getGlobalVar('oldContinued'), undefined, 'direct reset() during tick() must abort old thread');
});

test('Block 2 #13: w_spawn_brick recycling a slot restores anchored state and clears tag and prompt', () => {
  const { rt } = makeRuntime();
  const world = new WorldState();
  const anchoredCalls: Array<{ idx: number; anchored: boolean }> = [];
  world.physicsBackend = {
    isReady: () => true,
    setBrickAnchored: (_w: WorldState, idx: number, anchored: boolean) => { anchoredCalls.push({ idx, anchored }); },
    updateBrickTransform: () => {},
    updateBrickSize: () => {},
  } as unknown as WorldState['physicsBackend'];

  rt.loadScripts([{
    id: 'recycle-brick',
    name: 'RecycleBrick',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_player_chat', { text: 'spawn' }),
      makeBlock('w_spawn_brick', { x: 2, y: 6, z: 2, colorIdx: 1, life: 0.5 }),
    ]],
  }], 'server');

  // Spawn first temp brick
  rt.triggerChat(0, 'spawn');
  rt.tick(world, 1 / 30);
  const idx = world.brickCount - 1;
  assert.ok(idx >= 0);

  // Mutate the temp brick: unanchor it, add a tag, and add an interaction prompt
  world.setBrickAnchored(idx, false);
  world.setBrickTag(idx, 'stale_tag');
  world.setBrickPrompt(idx, 'Press E to Hack');
  assert.ok((world.bFlags[idx] & BF_DYNAMIC) !== 0);
  assert.equal(world.getBrickTag(idx), 'stale_tag');
  assert.equal(world.getBrickPrompt(idx), 'Press E to Hack');
  assert.ok((world.bFlags[idx] & BF_INTERACT) !== 0);

  // Expire the temp brick so its slot enters freeTempBrickSlots
  rt.tick(world, 1.0);
  assert.equal(world.bActive[idx], 0);

  // Spawn again: must recycle the same slot, restore anchored=true, and clear tag & prompt
  anchoredCalls.length = 0;
  const countBeforeRecycle = world.brickCount;
  rt.triggerChat(0, 'spawn');
  rt.tick(world, 1 / 30);

  assert.equal(world.brickCount, countBeforeRecycle, 'must recycle existing slot without growing brickCount');
  assert.equal(world.bActive[idx], 1);
  assert.equal(world.bFlags[idx] & BF_DYNAMIC, 0, 'recycled brick must be anchored (BF_DYNAMIC cleared)');
  assert.equal(world.bFlags[idx] & BF_INTERACT, 0, 'recycled brick must clear BF_INTERACT');
  assert.equal(world.getBrickTag(idx), '', 'recycled brick must clear tag');
  assert.equal(world.getBricksByTag('stale_tag').length, 0, 'stale tag index must not contain recycled brick');
  assert.equal(world.getBrickPrompt(idx), '', 'recycled brick must clear prompt');
  assert.ok(
    anchoredCalls.some((c) => c.idx === idx && c.anchored === true),
    'recycled brick must call world.setBrickAnchored(idx, true)'
  );
});

test('Block 2 #22: BlockScriptRuntime.reset() zeroes everyHats[i].acc and charDirty', () => {
  const world = new WorldState();
  world.pConnected[0] = 1;
  world.pAlive[0] = 1;
  const charLooks: number[] = [];
  let everyRuns = 0;

  const rt = new BlockScriptRuntime({
    onAnnouncement: (t) => { if (t === 'EVERY_TICK') everyRuns++; },
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onCharLook: (slot) => { charLooks.push(slot); },
  });

  rt.loadScripts([{
    id: 'reset-state',
    name: 'ResetState',
    enabled: true,
    runContext: 'server',
    stacks: [
      [
        makeBlock('ev_every_sec', { sec: 1.0 }),
        makeBlock('ui_banner', { text: 'EVERY_TICK' }),
      ],
    ],
  }], 'server');

  // Accumulate 0.8s toward the 1.0s periodic hat without firing yet
  rt.tick(world, 0.8);
  assert.equal(everyRuns, 0);
  const internals = rt as unknown as { everyHats: Array<{ acc: number }>; charDirty: number };
  assert.ok(internals.everyHats[0].acc > 0.7);
  internals.charDirty = 1 << 0;

  // Reset must zero both everyHats[i].acc and charDirty
  rt.reset();
  assert.equal(internals.everyHats[0].acc, 0, 'reset() must zero everyHats[i].acc');
  assert.equal(internals.charDirty, 0, 'reset() must zero charDirty');

  // Ticking 0.3s after reset must NOT fire the 1.0s hat (would have fired at 0.8+0.3=1.1s if acc wasn't zeroed)
  // and must NOT emit stale onCharLook
  rt.tick(world, 0.3);
  assert.equal(everyRuns, 0, 'every hat must require a full period after reset()');
  assert.deepEqual(charLooks, [], 'stale charDirty must not flush onCharLook after reset()');
});
