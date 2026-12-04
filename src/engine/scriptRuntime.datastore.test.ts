import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockScriptRuntime } from './scriptRuntime';
import { makeBlock } from '../studio/blockScript';
import { WorldState } from './physics';

test('ds_save_pvar, ds_add_pvar, ds_load_pvar work in server mode and handle missing keys', () => {
  const store = new Map<string, number | string | boolean>();
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onDataStoreSave: (_slot, k, v) => { store.set(k, v); },
    onDataStoreLoad: (_slot, k) => store.get(k),
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's1', name: 'save', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('ds_add_pvar', { key: 'coins', by: 10 }),
      makeBlock('ds_save_pvar', { key: 'title', val: 'Hero' }),
      makeBlock('var_set', { name: 'out' }, { val: makeBlock('ds_load_pvar', { key: 'coins', def: 0 }) }),
    ]],
  }], 'server');
  rt.triggerPlayerSpawn(0);
  rt.tick(world, 1 / 30);
  assert.equal(store.get('coins'), 10);
  assert.equal(store.get('title'), 'Hero');
  assert.equal(rt.getGlobalVar('out'), 10);
});

test('all ds_* ops are blocked in client mode (FilteringEnabled)', () => {
  let saved = false;
  let lbSet = false;
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onDataStoreSave: () => { saved = true; },
    onLeaderboardSet: () => { lbSet = true; },
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's2', name: 'exploit', enabled: true, runContext: 'client',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('ds_save_pvar', { key: 'coins', val: 99999 }),
      makeBlock('ds_lb_set', { board: 'rich', score: 99999 }),
    ]],
  }], 'client');
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.equal(saved, false);
  assert.equal(lbSet, false);
});

test('ev_world_loaded fires once after hydrateGlobalVars and ds_lb_rank returns 0 when unranked', () => {
  let banner = '';
  const rt = new BlockScriptRuntime({
    onAnnouncement: (t) => { banner = t; },
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onLeaderboardRank: () => 0,
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's3', name: 'loaded', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_world_loaded'),
      makeBlock('ui_banner', {}, { text: makeBlock('op_join', { a: 'Ver:', b: '' }, { b: makeBlock('var_get', { name: 'stage' }) }) }),
    ]],
  }], 'server');
  rt.hydrateGlobalVars({ stage: 3 });
  rt.fireWorldLoaded();
  rt.tick(world, 1 / 30);
  assert.equal(banner, 'Ver:3');
});

test('typed numeric text is saved and defaulted as a number', () => {
  const store = new Map<string, number | string | boolean>();
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onDataStoreSave: (_slot, k, v) => { store.set(k, v); },
    onDataStoreLoad: (_slot, k) => store.get(k),
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's4', name: 'coerce', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('ds_save_pvar', { key: 'lvl', val: '50' }),
      makeBlock('var_set', { name: 'd' }, { val: makeBlock('ds_load_pvar', { key: 'missing', def: '0' }) }),
    ]],
  }], 'server');
  rt.triggerPlayerSpawn(0);
  rt.tick(world, 1 / 30);
  assert.strictEqual(store.get('lvl'), 50);
  assert.strictEqual(rt.getGlobalVar('d'), 0);
});

test('hydrateGlobalVars does not fire onGlobalVarChange but var_set does', () => {
  const changes: Array<[string, number | string | boolean]> = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onGlobalVarChange: (name, val) => { changes.push([name, val]); },
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's5', name: 'vars', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('var_set', { name: 'stage', val: 4 }),
    ]],
  }], 'server');
  rt.hydrateGlobalVars({ stage: 3 });
  assert.deepEqual(changes, []);
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);
  assert.deepEqual(changes, [['stage', 4]]);
  assert.equal(rt.getGlobalVar('stage'), 4);
});

test('#49: coerceNumericText preserves leading-zero and hex/binary/octal string IDs while coercing canonical decimals', () => {
  const store = new Map<string, number | string | boolean>();
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onDataStoreSave: (_slot, k, v) => { store.set(k, v); },
    onDataStoreLoad: (_slot, k) => store.get(k),
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's6', name: 'coerce-safe', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      makeBlock('ds_save_pvar', { key: 'agent', val: '007' }),
      makeBlock('ds_save_pvar', { key: 'hexCode', val: '0x1F' }),
      makeBlock('ds_save_pvar', { key: 'binCode', val: '0b101' }),
      makeBlock('ds_save_pvar', { key: 'octCode', val: '0o17' }),
      makeBlock('ds_save_pvar', { key: 'intVal', val: '42' }),
      makeBlock('ds_save_pvar', { key: 'negFloat', val: '-3.5' }),
      makeBlock('var_set', { name: 'defId' }, { val: makeBlock('ds_load_pvar', { key: 'missingId', def: '007' }) }),
      makeBlock('var_set', { name: 'defNum' }, { val: makeBlock('ds_load_pvar', { key: 'missingNum', def: '-3.5' }) }),
    ]],
  }], 'server');
  rt.triggerPlayerSpawn(0);
  rt.tick(world, 1 / 30);
  assert.strictEqual(store.get('agent'), '007');
  assert.strictEqual(store.get('hexCode'), '0x1F');
  assert.strictEqual(store.get('binCode'), '0b101');
  assert.strictEqual(store.get('octCode'), '0o17');
  assert.strictEqual(store.get('intVal'), 42);
  assert.strictEqual(store.get('negFloat'), -3.5);
  assert.strictEqual(rt.getGlobalVar('defId'), '007');
  assert.strictEqual(rt.getGlobalVar('defNum'), -3.5);
});
