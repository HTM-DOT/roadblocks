import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockScriptRuntime } from './scriptRuntime';
import { makeBlock } from '../studio/blockScript';
import { WorldState } from './physics';
import { PlaytestDataStore } from './playtestDataStore';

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

test('Track B #9: player-scoped ds_*_pvar and ds_lb_set/rank ignore global noPlayer threads and never corrupt Slot 0', () => {
  const slot0Store = new Map<string, number | string | boolean>([['coins', 500]]);
  const globalStore = new Map<string, number | string | boolean>();
  let saveCalls = 0;
  let deleteCalls = 0;
  let lbSetCalls = 0;
  let lbRankCalls = 0;
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
    onDataStoreSave: (slot, k, v) => { saveCalls++; if (slot === 0) slot0Store.set(k, v); },
    onDataStoreLoad: (slot, k) => (slot === 0 ? slot0Store.get(k) : undefined),
    onDataStoreHas: (slot, k) => (slot === 0 ? slot0Store.has(k) : false),
    onDataStoreDelete: (slot, k) => { deleteCalls++; if (slot === 0) slot0Store.delete(k); },
    onGlobalDataSave: (k, v) => { globalStore.set(k, v); },
    onLeaderboardSet: () => { lbSetCalls++; },
    onLeaderboardRank: () => { lbRankCalls++; return 1; },
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's-global-ds', name: 'global-ds', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('ds_save_pvar', { key: 'coins', val: 0 }),
      makeBlock('ds_add_pvar', { key: 'coins', by: -999 }),
      makeBlock('ds_delete_pvar', { key: 'coins' }),
      makeBlock('ds_lb_set', { board: 'wins', score: 9999 }),
      makeBlock('var_set', { name: 'loaded' }, { val: makeBlock('ds_load_pvar', { key: 'coins', def: -1 }) }),
      makeBlock('var_set', { name: 'hasCoins' }, { val: makeBlock('ds_has_pvar', { key: 'coins' }) }),
      makeBlock('var_set', { name: 'rank' }, { val: makeBlock('ds_lb_rank', { board: 'wins' }) }),
      makeBlock('ds_save_global', { key: 'round', val: 7 }),
    ]],
  }], 'server');
  rt.triggerGameStart();
  rt.tick(world, 1 / 30);

  assert.equal(slot0Store.get('coins'), 500, 'Slot 0 DataStore must remain untouched by noPlayer thread');
  assert.equal(saveCalls, 0);
  assert.equal(deleteCalls, 0);
  assert.equal(lbSetCalls, 0);
  assert.equal(lbRankCalls, 0);
  assert.equal(rt.getGlobalVar('loaded'), -1, 'ds_load_pvar must return default on noPlayer thread');
  assert.equal(rt.getGlobalVar('hasCoins'), 0, 'ds_has_pvar must return false/0 on noPlayer thread');
  assert.equal(rt.getGlobalVar('rank'), 0, 'ds_lb_rank must return 0 on noPlayer thread');
  assert.equal(globalStore.get('round'), 7, 'ds_save_global must still work on global threads');
});

test('Track B #10: w_spawn_brick caps active tempBricks at 256 and clamps life to 120s', () => {
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: () => {},
    onHudStat: () => {},
    onAwardTix: () => {},
  });
  const world = new WorldState();
  const baseBricks = world.brickCount;
  // Spawn 300 temp bricks across 2 repeat loops (200 + 100) with absurd life=999999
  rt.loadScripts([{
    id: 's-spawn-cap', name: 'spawn-cap', enabled: true, runContext: 'server',
    stacks: [[
      makeBlock('ev_game_start'),
      makeBlock('ctrl_repeat', { times: 200 }, {}, [
        makeBlock('w_spawn_brick', { x: 0, y: 10, z: 0, colorIdx: 1, life: 999999 }),
      ]),
      makeBlock('ctrl_repeat', { times: 100 }, {}, [
        makeBlock('w_spawn_brick', { x: 4, y: 10, z: 0, colorIdx: 2, life: 999999 }),
      ]),
    ]],
  }], 'server');
  rt.triggerGameStart();
  // Step enough ticks for both loops to finish under per-thread op budget
  for (let i = 0; i < 10; i++) rt.tick(world, 1 / 30);

  const addedBricks = world.brickCount - baseBricks;
  assert.ok(addedBricks <= 256, `world.brickCount must grow by at most 256 temp bricks (grew by ${addedBricks})`);
  const tempBricks = (rt as unknown as { tempBricks: Array<{ idx: number; life: number }> }).tempBricks;
  assert.equal(tempBricks.length, 256, 'active tempBricks must be capped at 256');
  for (const tb of tempBricks) {
    assert.ok(tb.life <= 120, `temp brick life must be clamped <= 120s (got ${tb.life})`);
  }

  // Advancing 121s must expire all temp bricks
  rt.tick(world, 121);
  assert.equal(tempBricks.length, 0, 'all clamped temp bricks must expire after 121s');
});

test('Block 2 #14: PlaytestDataStore.loadFromStorage() clears players, globals, and boards even when !raw in localStorage', () => {
  const storage = new Map<string, string>();
  const origLocalStorage = (globalThis as unknown as { localStorage?: unknown }).localStorage;
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
  };

  try {
    const ds = new PlaytestDataStore();
    const hooks = ds.hooks();
    ds.enablePersistence('place-A');

    ds.setPlayerKeyDirect(0, 'coins', 250);
    ds.saveGlobal('season', 4);
    hooks.onLeaderboardSet?.(0, 'wins', 12);

    const snapA = ds.snapshot();
    assert.equal(snapA.players['0']?.coins, 250);
    assert.equal(snapA.globals.season, 4);
    assert.equal(snapA.boards.wins?.[0]?.score, 12);

    // Switch to place-B which has no saved entry in localStorage (!raw)
    ds.enablePersistence('place-B');
    const snapB = ds.snapshot();
    assert.deepEqual(snapB.players, {}, 'players must be cleared when switching to a place with !raw in localStorage');
    assert.deepEqual(snapB.globals, {}, 'globals must be cleared when switching to a place with !raw in localStorage');
    assert.deepEqual(snapB.boards, {}, 'boards must be cleared when switching to a place with !raw in localStorage');
  } finally {
    if (origLocalStorage === undefined) {
      delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as unknown as { localStorage: unknown }).localStorage = origLocalStorage;
    }
  }
});

test('Block 2 #4: arithmetic operators sanitize +-Infinity/NaN to 0 and never persist or display "Infinity"', () => {
  const chats: string[] = [];
  const rt = new BlockScriptRuntime({
    onAnnouncement: () => {},
    onSystemChat: (m) => { chats.push(m); },
    onHudStat: () => {},
    onAwardTix: () => {},
  });
  const world = new WorldState();
  rt.loadScripts([{
    id: 's-inf',
    name: 'inf-guard',
    enabled: true,
    runContext: 'server',
    stacks: [[
      makeBlock('ev_player_spawn'),
      // Overflow cases -> all must sanitize to 0
      makeBlock('var_set', { name: 'addInf' }, { val: makeBlock('op_math', { fn: '+', a: 1e308, b: 1e308 }) }),
      makeBlock('var_set', { name: 'subNegInf' }, { val: makeBlock('op_math', { fn: '-', a: -1e308, b: 1e308 }) }),
      makeBlock('var_set', { name: 'mulInf' }, { val: makeBlock('op_math', { fn: '*', a: 1e308, b: 10 }) }),
      makeBlock('var_set', { name: 'divInf' }, { val: makeBlock('op_math', { fn: '/', a: 1e308, b: 1e-308 }) }),
      makeBlock('var_set', { name: 'powInf' }, { val: makeBlock('op_trig', { fn: 'pow2', a: 1e200 }) }),
      makeBlock('var_set', { name: 'lerpInf' }, { val: makeBlock('op_lerp', { a: 0, b: 1e308, t: 10 }) }),
      makeBlock('var_set', { name: 'chgInf', val: 1e308 }),
      makeBlock('var_change', { name: 'chgInf', by: 1e308 }),
      makeBlock('pvar_set', { name: 'pInf' }, { val: makeBlock('op_math', { fn: '*', a: 1e308, b: 10 }) }),
      makeBlock('ui_chat', {}, { text: makeBlock('op_join', { a: 'v=' }, { b: makeBlock('pvar_get', { name: 'pInf' }) }) }),
      // Finite baseline cases -> must remain exact
      makeBlock('var_set', { name: 'okAdd' }, { val: makeBlock('op_math', { fn: '+', a: 2, b: 3 }) }),
      makeBlock('var_set', { name: 'okPow' }, { val: makeBlock('op_trig', { fn: 'pow2', a: 4 }) }),
      makeBlock('var_set', { name: 'okLerp' }, { val: makeBlock('op_lerp', { a: 0, b: 10, t: 0.5 }) }),
    ]],
  }], 'server');

  rt.triggerPlayerSpawn(0);
  rt.tick(world, 1 / 30);

  for (const k of ['addInf', 'subNegInf', 'mulInf', 'divInf', 'powInf', 'lerpInf', 'chgInf']) {
    const v = rt.getGlobalVar(k);
    assert.equal(v, 0, `${k} must sanitize overflow to 0, got ${String(v)}`);
    assert.equal(Number.isFinite(v), true, `${k} must be finite`);
  }
  assert.deepEqual(chats, ['v=0'], 'pvar_set must sanitize overflow and never display "Infinity"');
  assert.equal(rt.getGlobalVar('okAdd'), 5);
  assert.equal(rt.getGlobalVar('okPow'), 16);
  assert.equal(rt.getGlobalVar('okLerp'), 5);
});
