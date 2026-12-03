import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockScriptRuntime } from './scriptRuntime';
import { makeBlock } from '../studio/blockScript';
import { WorldState } from './physics';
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
