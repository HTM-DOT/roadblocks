import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { packBricks, type PublishedPlaceRecord } from './types';
import { RoadblocksRepository } from './db';
import { ServerGameRoom, type ServerGameRoomTransport } from './gameRoom';
import { BF_SOLID } from '../src/engine/physics';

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
