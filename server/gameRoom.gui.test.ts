import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { packBricks, type PublishedPlaceRecord } from './types';
import { RoadblocksRepository } from './db';
import { ServerGameRoom, type ServerGameRoomTransport } from './gameRoom';
import { BF_SOLID } from '../src/engine/physics';
import { PKT_GUI_OP, PKT_WELCOME, decodeGuiOpPacket, encodeGuiClickPacket, encodeJoinPacket } from '../src/engine/netcode';
import { GUI_ALL } from '../src/engine/gui';
import { defaultAvatar } from '../src/engine/avatar';
import { makeBlock } from '../src/studio/blockScript';

async function withRepo(fn: (repo: RoadblocksRepository) => Promise<void>): Promise<void> {
  const tmpDb = path.join(os.tmpdir(), `rb-gui-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;
  try {
    await fn(await RoadblocksRepository.init());
  } finally {
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
  }
}

const noopTransport: ServerGameRoomTransport = {
  sendBinaryToClient: () => {},
  broadcastBinaryToRoom: () => {},
};

function makePlace(id: string, customGui?: unknown): PublishedPlaceRecord {
  return {
    id,
    creatorId: 'user-creator',
    creatorName: 'Builder',
    title: 'GUI Place',
    description: 'customGui fixture',
    genre: 'Obby',
    maxPlayers: 8,
    tools: [1],
    brickCount: 1,
    packedBricks: packBricks([
      { x: 0, y: 0, z: 0, sx: 20, sy: 2, sz: 20, colorIdx: 1, mat: 0, flags: BF_SOLID, tag: 'floor' },
    ]),
    scripts: [],
    joints: [],
    ...(customGui === undefined ? {} : { customGui: customGui as PublishedPlaceRecord['customGui'] }),
    copyLocked: true,
    thumbCamera: { eye: [20, 15, 20], target: [0, 0, 0] },
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: 1000,
    updatedAt: 2000,
  };
}

const validA = { id: 'g-a', name: 'Hud', kind: 'frame' };
const validB = { id: 'g-b', name: 'Score', kind: 'text', text: '0' };
const invalid = { id: 'g-bad', name: 'Broken', kind: 'not-a-kind' };

test('room loads sanitized customGui from the published place', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('comm-gui-load', [validA, invalid, validB]));
    const room = new ServerGameRoom('gui-srv-load', 'comm-gui-load', repo, noopTransport, false);
    assert.equal(room.guiDefs.length, 2);
    assert.deepEqual(room.guiDefs.map((e) => e.name), ['Hud', 'Score']);
    room.dispose();
  });
});

test('room without customGui has an empty guiDefs', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('comm-gui-none'));
    const room = new ServerGameRoom('gui-srv-none', 'comm-gui-none', repo, noopTransport, false);
    assert.deepEqual(room.guiDefs, []);
    room.dispose();
  });
});

test('publish sanitizes customGui; a republish that omits it keeps the stored value', async () => {
  const tmpDb = path.join(os.tmpdir(), `rb-gui-publish-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevUrl = process.env.DATABASE_URL;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  delete process.env.DATABASE_URL;

  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false });
  const base = `http://127.0.0.1:${srv.port}`;

  try {
    const r = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'GuiOwner', password: 'password123' }),
    });
    assert.equal(r.status, 201);
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const publish = (body: Record<string, unknown>) => fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Gui Test', bricks: [{ x: 0, y: 0, z: 0, sx: 4, sy: 2, sz: 4 }], ...body }),
    });
    const guiOf = (id: string) => srv.repo.state.places[id].customGui;

    const created = await publish({ customGui: [validA, invalid] });
    assert.equal(created.status, 201);
    const { place } = await created.json() as { place: { id: string } };
    assert.deepEqual(guiOf(place.id)?.map((e) => e.name), ['Hud'], 'invalid element must be dropped on publish');

    assert.equal((await publish({ id: place.id })).status, 200);
    assert.deepEqual(guiOf(place.id)?.map((e) => e.name), ['Hud'], 'a republish that omits customGui must keep it');

    await publish({ id: place.id, customGui: [validB] });
    assert.deepEqual(guiOf(place.id)?.map((e) => e.name), ['Score'], 'an array in a republish replaces the stored value');
  } finally {
    srv.hub.dispose();
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    try { fs.unlinkSync(tmpDb); } catch { /* ignore */ }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevUrl !== undefined) process.env.DATABASE_URL = prevUrl;
  }
});

function guiTransport() {
  const unicast: Array<{ cid: string; data: Uint8Array }> = [];
  const broadcast: Uint8Array[] = [];
  return {
    unicast,
    broadcast,
    transport: {
      sendBinaryToClient: (cid: string, data: Uint8Array) => unicast.push({ cid, data: new Uint8Array(data) }),
      broadcastBinaryToRoom: (data: Uint8Array) => broadcast.push(new Uint8Array(data)),
    },
  };
}

// Only GUI ops reaching one client; other packet kinds are filtered out.
function guiOpsTo(out: Array<{ cid: string; data: Uint8Array }>, cid: string) {
  return out.filter((u) => u.cid === cid && u.data[0] === PKT_GUI_OP).map((u) => decodeGuiOpPacket(u.data));
}

const GUI_DEFS = [
  { id: 'g-buy', name: 'Buy', kind: 'button' },
  { id: 'g-hid', name: 'Hidden', kind: 'button', visible: false },
  { id: 'g-lbl', name: 'Label', kind: 'text' },
  { id: 'g-score', name: 'Score', kind: 'text', text: '0' },
];

const GUI_SCRIPTS = [{
  id: 'gs-shop', name: 'Shop', enabled: true, runContext: 'server' as const,
  stacks: [
    [makeBlock('ev_gui_click', { name: 'Buy' }), makeBlock('gui_set_text', { name: 'Score', text: 'bought' })],
    [makeBlock('ev_gui_click', { name: 'Hidden' }), makeBlock('gui_set_text', { name: 'Score', text: 'hidden' })],
    [makeBlock('ev_gui_click', { name: 'Label' }), makeBlock('gui_set_text', { name: 'Score', text: 'label' })],
    [makeBlock('ev_gui_click', { name: 'Nope' }), makeBlock('gui_set_text', { name: 'Score', text: 'nope' })],
    [makeBlock('ev_game_start'), makeBlock('gui_set_text', { name: 'Score', text: 'hello' })],
  ],
}];

function guiPlace(id: string) {
  return { ...makePlace(id, GUI_DEFS), scripts: GUI_SCRIPTS };
}

test('targeted op reaches only that client', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-target'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-target', 'comm-gui-target', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    room.addPlayer('b', 1, null, 'Ben', defaultAvatar());
    room.stepServerTick(); // first tick runs the game-start hat (a shared op), so flush it before the click
    t.unicast.length = 0;
    t.broadcast.length = 0;
    room.handleClientBinary('a', encodeGuiClickPacket('Buy'));
    room.stepServerTick();
    assert.deepEqual(guiOpsTo(t.unicast, 'a'), [{ t: 'text', n: 'Score', v: 'bought' }]);
    assert.deepEqual(guiOpsTo(t.unicast, 'b'), []);
    assert.equal(t.broadcast.filter((d) => d[0] === PKT_GUI_OP).length, 0);
    room.dispose();
  });
});

test("GUI_ALL op is in a late joiner's snapshot", async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-late'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-late', 'comm-gui-late', repo, t.transport, false);
    room.addPlayer('first', 0, null, 'First', defaultAvatar());
    room.stepServerTick(); // game-start hat (needs a player to tick) sets Score for everyone
    room.addPlayer('late', 1, null, 'Late', defaultAvatar());
    const snaps = guiOpsTo(t.unicast, 'late');
    const merged: Record<string, { text?: string }> = {};
    for (const m of snaps) {
      assert.ok(m && m.t === 'snapshot');
      Object.assign(merged, m.s);
    }
    assert.equal(merged.Score?.text, 'hello');
    room.dispose();
  });
});

test('slot reuse starts from defaults', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-reuse'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-reuse', 'comm-gui-reuse', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    t.unicast.length = 0;
    room.handleClientBinary('a', encodeGuiClickPacket('Buy'));
    room.stepServerTick();
    assert.equal(guiOpsTo(t.unicast, 'a').length, 1);
    room.removePlayer('a');
    t.unicast.length = 0;
    room.addPlayer('b', 0, null, 'Ben', defaultAvatar());
    const snap = guiOpsTo(t.unicast, 'b').map((m) => (m && m.t === 'snapshot' ? m.s : {}));
    assert.equal(snap[0].Score?.text, 'hello', 'shared layer still applies');
    assert.notEqual(snap[0].Score?.text, 'bought', 'the previous occupant per-slot override must be gone');
    room.dispose();
  });
});

test('rejects hidden/unknown clicks', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-reject'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-reject', 'comm-gui-reject', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    t.unicast.length = 0;
    for (const name of ['Hidden', 'Label', 'Nope']) room.handleClientBinary('a', encodeGuiClickPacket(name));
    room.stepServerTick();
    assert.deepEqual(guiOpsTo(t.unicast, 'a'), []);
    room.dispose();
  });
});

test('rate limits clicks (25 in one tick → 20 fire)', async (t) => {
  await withRepo(async (repo) => {
    t.mock.method(Date, 'now', () => 1_000_000);
    repo.upsertPlace(guiPlace('comm-gui-rate'));
    const tr = guiTransport();
    const room = new ServerGameRoom('gui-srv-rate', 'comm-gui-rate', repo, tr.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    tr.unicast.length = 0;
    for (let i = 0; i < 25; i++) room.handleClientBinary('a', encodeGuiClickPacket('Buy'));
    room.stepServerTick();
    assert.equal(guiOpsTo(tr.unicast, 'a').length, 20);
    room.dispose();
  });
});

test('join snapshot is sent after the welcome packet', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-order'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-order', 'comm-gui-order', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    const mine = t.unicast.filter((u) => u.cid === 'a').map((u) => u.data[0]);
    const welcome = mine.indexOf(PKT_WELCOME);
    const snap = mine.indexOf(PKT_GUI_OP);
    assert.ok(welcome >= 0 && snap >= 0, 'both packets are sent on join');
    assert.ok(snap > welcome, 'the GUI snapshot must follow the welcome');
    room.dispose();
  });
});

test('world reset resends a fresh GUI snapshot after the welcome', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-reset'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-reset', 'comm-gui-reset', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    room.stepServerTick();
    room.handleClientBinary('a', encodeGuiClickPacket('Buy'));
    room.stepServerTick(); // per-slot override Score=bought now exists
    t.unicast.length = 0;
    room.applyWorldReset(2);
    const mine = t.unicast.filter((u) => u.cid === 'a').map((u) => u.data[0]);
    const welcome = mine.indexOf(PKT_WELCOME);
    const snap = mine.indexOf(PKT_GUI_OP);
    assert.ok(welcome >= 0, 'reset re-welcomes the client');
    assert.ok(snap > welcome, 'a fresh snapshot follows the reset welcome');
    const s = guiOpsTo(t.unicast, 'a').map((m) => (m && m.t === 'snapshot' ? m.s : {}));
    assert.notEqual(s[0].Score?.text, 'bought', 'stale per-slot override must not survive the reset');
    room.dispose();
  });
});

test('a per-slot op emitted after the slot is vacated is not inherited by the next player', async () => {
  await withRepo(async (repo) => {
    // Thread survives the leave: its wait finishes after the slot is empty. A second player keeps ticks running.
    const late = {
      id: 'gs-late', name: 'Late', enabled: true, runContext: 'server' as const,
      stacks: [[
        makeBlock('ev_gui_click', { name: 'Buy' }),
        makeBlock('ctrl_wait', { sec: 0.5 }),
        makeBlock('gui_set_text', { name: 'Score', text: 'ghost' }),
      ]],
    };
    repo.upsertPlace({ ...makePlace('comm-gui-ghost', GUI_DEFS), scripts: [late] });
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-ghost', 'comm-gui-ghost', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    room.addPlayer('keeper', 1, null, 'Kim', defaultAvatar());
    room.handleClientBinary('a', encodeGuiClickPacket('Buy'));
    room.stepServerTick();
    room.removePlayer('a');
    for (let i = 0; i < 60; i++) room.stepServerTick();
    t.unicast.length = 0;
    room.addPlayer('b', 0, null, 'Ben', defaultAvatar());
    const merged: Record<string, { text?: string }> = {};
    for (const m of guiOpsTo(t.unicast, 'b')) if (m && m.t === 'snapshot') Object.assign(merged, m.s);
    assert.equal(merged.Score, undefined, 'the vacated slot must not leak its override');
    room.dispose();
  });
});

const GRID_SCRIPTS = [{
  id: 'gs-grid', name: 'Grid', enabled: true, runContext: 'server' as const,
  stacks: [
    [makeBlock('ev_gui_grid_click', { grid: 'Shop' }), makeBlock('gui_set_text', { name: 'Score', text: 'got' })],
    [makeBlock('ev_gui_click', { name: 'Buy' }), makeBlock('gui_set_text', { name: 'Score', text: 'btn' })],
  ],
}];

test('grid clicks need an item the slot can see; buttons reject an item id', async () => {
  await withRepo(async (repo) => {
    const grid = { id: 'g-shop', name: 'Shop', kind: 'grid' };
    repo.upsertPlace({ ...makePlace('comm-gui-grid', [...GUI_DEFS, grid]), scripts: GRID_SCRIPTS });
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-grid', 'comm-gui-grid', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    room.gui.apply(GUI_ALL, { t: 'gridAdd', n: 'Shop', id: 'sword', icon: 'sword', text: '' });
    const fire = (buf: Uint8Array) => {
      t.unicast.length = 0;
      room.handleClientBinary('a', buf);
      room.stepServerTick();
      return guiOpsTo(t.unicast, 'a');
    };
    assert.deepEqual(fire(encodeGuiClickPacket('Shop', 'forged')), [], 'forged item id is dropped');
    assert.deepEqual(fire(encodeGuiClickPacket('Shop')), [], 'grid click without an item is dropped');
    assert.deepEqual(fire(encodeGuiClickPacket('Buy', 'sword')), [], 'button click carrying an item is dropped');
    assert.deepEqual(fire(encodeGuiClickPacket('Shop', 'sword')), [{ t: 'text', n: 'Score', v: 'got' }], 'real item fires');
    room.dispose();
  });
});

test('join retry re-sends the GUI snapshot after the welcome', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(guiPlace('comm-gui-retry'));
    const t = guiTransport();
    const room = new ServerGameRoom('gui-srv-retry', 'comm-gui-retry', repo, t.transport, false);
    room.addPlayer('a', 0, null, 'Ann', defaultAvatar());
    t.unicast.length = 0;
    room.handleClientBinary('a', encodeJoinPacket('Ann', 0));
    const mine = t.unicast.filter((u) => u.cid === 'a').map((u) => u.data[0]);
    assert.ok(mine.indexOf(PKT_WELCOME) >= 0, 'retry welcome is sent');
    assert.ok(mine.indexOf(PKT_GUI_OP) > mine.indexOf(PKT_WELCOME), 'snapshot follows the retry welcome');
    room.dispose();
  });
});

test('prototype-like GUI element names are rejected on the server', async () => {
  await withRepo(async (repo) => {
    repo.upsertPlace(makePlace('comm-gui-proto', [{ id: 'p', name: '__proto__', kind: 'frame' }]));
    const room = new ServerGameRoom('gui-srv-proto', 'comm-gui-proto', repo, noopTransport, false);
    assert.deepEqual(room.guiDefs, []);
    room.dispose();
  });
});
