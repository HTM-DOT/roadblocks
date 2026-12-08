// Admin Portal API: local-only guard, live JSON hats, banners, seasonal theme, ban enforcement.

import test from 'node:test';
import assert from 'node:assert/strict';
import { HAT_DEFS, LIVE_HAT_PARTS, sanitizeAvatar, sanitizeLiveHat } from '../src/engine/avatar';
import { isDirectLocalRequest } from './admin';

const HAT = {
  id: 200, name: 'Test Halo', desc: 'A ring.', currency: 'tix', price: 10,
  parts: [{ s: 'torus', p: [0, 0.6, 0], d: [0.8, 0.5, 0.8], c: '#ffd700', m: 'neon' }],
};

test('sanitizeLiveHat validates ids, shapes and ranges', () => {
  assert.equal(typeof sanitizeLiveHat(HAT), 'object');
  assert.match(String(sanitizeLiveHat({ ...HAT, id: 30 })), /id must be/);
  assert.match(String(sanitizeLiveHat({ ...HAT, id: 256 })), /id must be/);
  assert.match(String(sanitizeLiveHat({ ...HAT, parts: [] })), /parts must be/);
  assert.match(String(sanitizeLiveHat({ ...HAT, parts: [{ ...HAT.parts[0], s: 'cube' }] })), /\.s must be/);
  assert.match(String(sanitizeLiveHat({ ...HAT, parts: [{ ...HAT.parts[0], p: [0, 99, 0] }] })), /\.p must be/);
  assert.match(String(sanitizeLiveHat({ ...HAT, parts: [{ ...HAT.parts[0], c: 'red' }] })), /\.c must be/);
  assert.match(String(sanitizeLiveHat({ ...HAT, price: -1 })), /price/);
});

test('isDirectLocalRequest rejects tunnel traffic and remote sockets', () => {
  const req = (addr: string, headers: Record<string, string> = {}) => ({ socket: { remoteAddress: addr }, headers }) as never;
  assert.equal(isDirectLocalRequest(req('127.0.0.1')), true);
  assert.equal(isDirectLocalRequest(req('::1')), true);
  assert.equal(isDirectLocalRequest(req('127.0.0.1', { 'cf-connecting-ip': '1.2.3.4' })), false);
  assert.equal(isDirectLocalRequest(req('127.0.0.1', { 'x-forwarded-for': '1.2.3.4' })), false);
  assert.equal(isDirectLocalRequest(req('203.0.113.9')), false);
});

test('HTTP admin portal: guard, live item launch, banners, theme, limited conversion, ban', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tmpDb = path.join(os.tmpdir(), `roadblocks-admin-test-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevKey = process.env.ROADBLOCKS_ADMIN_KEY;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_ADMIN_KEY = 'test-admin-key';

  const { startServer } = await import('./index');
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const base = `http://127.0.0.1:${srv.port}`;
  const admin = (p: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${base}/api/admin/portal${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-admin-key', ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  try {
    // Guard: wrong key and tunnel-forwarded requests look like a missing route.
    assert.equal((await fetch(`${base}/api/admin/portal/overview`, { headers: { Authorization: 'Bearer nope' } })).status, 404);
    assert.equal((await admin('/overview', 'GET', undefined, { 'CF-Connecting-IP': '1.2.3.4' })).status, 404);

    // Off until the desktop shortcut arms it with the key file written beside the data file.
    assert.equal(fs.readFileSync(`${tmpDb}.admin-key`, 'utf8'), 'test-admin-key');
    assert.equal((await admin('/overview')).status, 423);
    assert.equal((await fetch(`${base}/admin`)).status, 404);
    assert.equal((await admin('/arm', 'POST')).status, 200);
    assert.equal((await admin('/overview')).status, 200);
    assert.equal((await admin('/heartbeat', 'POST')).status, 200);

    // Launch a live JSON hat: it reaches /api/live, HAT_DEFS, render tables and avatar sanitizing.
    const put = await admin('/items', 'PUT', HAT);
    assert.equal(put.status, 200);
    const live = await (await fetch(`${base}/api/live`)).json() as any;
    assert.equal(live.items[0].name, 'Test Halo');
    assert.ok(HAT_DEFS.some((h) => h.id === 200));
    assert.equal(LIVE_HAT_PARTS.get(200)?.length, 1);
    assert.equal(sanitizeAvatar({ hat: 200 }).hat, 200);
    assert.equal((await admin('/items', 'PUT', { ...HAT, parts: 'x' })).status, 400);

    // Same id without "Substituir" moves to the next free id; with it, overwrites in place.
    const moved = await (await admin('/items', 'PUT', { ...HAT, name: 'Copy Halo' })).json() as any;
    assert.equal(moved.item.id, 201);
    await admin('/items?replace=1', 'PUT', { ...HAT, id: 201, name: 'Renamed Halo' });
    const after = ((await (await fetch(`${base}/api/live`)).json()) as any).items;
    assert.deepEqual(after.map((i: any) => `${i.id}:${i.name}`), ['200:Test Halo', '201:Renamed Halo']);
    assert.equal((await admin('/items/201', 'DELETE')).status, 200);

    // Banners: scheduled ones stay hidden until they start.
    const now = await (await admin('/notices', 'POST', { title: 'Double Tix weekend', endsAt: Date.now() + 3_600_000 })).json() as any;
    const later = await (await admin('/notices', 'POST', { title: 'Maintenance at 22h', startsAt: Date.now() + 3_600_000 })).json() as any;
    const liveNow = await (await fetch(`${base}/api/live`)).json() as any;
    assert.deepEqual(liveNow.notices.map((n: any) => n.id), [now.notice.id]);
    assert.ok(later.notice.id);

    // Seasonal theme: off by default, set with an end time, rejects unknown names, turns off.
    assert.equal(liveNow.theme, 'none');
    assert.equal((await admin('/theme', 'PUT', { name: 'disco' })).status, 400);
    assert.equal((await admin('/theme', 'PUT', { name: 'halloween', endsAt: Date.now() + 3_600_000 })).status, 200);
    assert.equal(((await (await fetch(`${base}/api/live`)).json()) as any).theme, 'halloween');
    srv.repo.state.siteTheme!.endsAt = Date.now() - 1; // expired themes fall back to none
    assert.equal(((await (await fetch(`${base}/api/live`)).json()) as any).theme, 'none');
    assert.equal((await admin('/theme', 'PUT', { name: 'none' })).status, 200);
    assert.equal(srv.repo.state.siteTheme, undefined);

    // Player signs up and gets the live hat from an admin grant.
    const sign = await fetch(`${base}/api/auth/signup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'AdminVictim', password: 'password123' }),
    });
    const cookie = sign.headers.get('set-cookie')!.split(';')[0];
    const uid = ((await sign.json()) as any).user.id as string;
    assert.equal((await admin(`/users/${uid}/hats`, 'POST', { hatId: 200 })).status, 200);
    assert.ok(srv.repo.state.users[uid].ownedHats.includes(200));

    // Owned live item cannot be deleted; converting to Limited mints the owner's serial.
    assert.equal((await admin('/items/200', 'DELETE')).status, 409);
    const lim = await (await admin('/items/hat:200/limited', 'POST')).json() as any;
    assert.equal(lim.ok, true);
    assert.equal(lim.mintedOwners, 1);
    assert.equal((await admin(`/users/${uid}/hats`, 'POST', { hatId: 200 })).status, 400);

    // Currency adjust never goes negative.
    const cur = await (await admin(`/users/${uid}/currency`, 'POST', { tix: -1_000_000 })).json() as any;
    assert.equal(cur.tix, 0);

    // Ban: session dies, login is refused with the reason, unban restores login.
    assert.equal((await admin(`/users/${uid}/ban`, 'POST', { reason: 'Exploiting', hours: 2 })).status, 200);
    assert.equal(((await (await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } })).json()) as any).user, null);
    const login = () => fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'AdminVictim', password: 'password123' }),
    });
    const refused = await login();
    assert.equal(refused.status, 403);
    assert.match(((await refused.json()) as any).error, /Exploiting/);
    assert.equal((await admin(`/users/${uid}/unban`, 'POST')).status, 200);
    assert.equal((await login()).status, 200);

    const logEntries = ((await (await admin('/log')).json()) as any).log.map((e: any) => e.action);
    assert.ok(logEntries.includes('ban') && logEntries.includes('launch-item') && logEntries.includes('make-limited'));

    // Closing the tab leaves only a short grace window (a reload heartbeats inside it).
    assert.equal((await admin('/closing', 'POST')).status, 200);
    assert.equal((await admin('/overview')).status, 200);
    await new Promise((r) => setTimeout(r, 5_100));
    assert.equal((await admin('/overview')).status, 423);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    for (const f of [tmpDb, `${tmpDb}.admin-key`]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevKey === undefined) delete process.env.ROADBLOCKS_ADMIN_KEY; else process.env.ROADBLOCKS_ADMIN_KEY = prevKey;
  }
});

test('Live JSON items: hat, face and tshirt share ID 200 without collision, preserve portraitMode and clamp built-ins', async () => {
  const { FACE_DEFS, TSHIRT_DEFS, LIVE_FACE_LAYERS, LIVE_TSHIRT_LAYERS, registerLiveItems, sanitizeLiveItem } = await import('../src/engine/avatar');
  const hat = sanitizeLiveItem({
    kind: 'hat', id: 200, name: 'Test Scarf', desc: 'Warm.', currency: 'tix', price: 20, portraitMode: 'full',
    parts: [{ s: 'torus', p: [0, -0.55, 0], d: [1.4, 0.6, 1.4], c: '#cc2229' }],
  });
  const face = sanitizeLiveItem({
    kind: 'face', id: 200, name: 'Test Face', desc: 'Merry.', currency: 'tix', price: 25,
    layers: [{ s: 'ellipse', p: [0, 0], d: [0.1, 0.1], c: '#111111' }],
  });
  const tshirt = sanitizeLiveItem({
    kind: 'tshirt', id: 200, name: 'Test Knit', desc: 'Cozy.', currency: 'bux', price: 5, limitedUStock: 100,
    layers: [{ s: 'rect', p: [0, 0], d: [0.6, 0.6], c: '#1e6b3a' }],
  });
  assert.equal(typeof hat, 'object');
  assert.equal(typeof face, 'object');
  assert.equal(typeof tshirt, 'object');
  assert.equal((hat as any).portraitMode, 'full');
  assert.equal((face as any).creator, 'Jemni');
  assert.equal((tshirt as any).creator, 'Klautthe');

  try {
    registerLiveItems([hat as any, face as any, tshirt as any]);
    assert.ok(HAT_DEFS.some((h) => h.id === 200));
    assert.ok(FACE_DEFS.some((f) => f.id === 200));
    assert.ok(TSHIRT_DEFS.some((t) => t.id === 200));
    assert.equal(LIVE_FACE_LAYERS.get(200)?.length, 1);
    assert.equal(LIVE_TSHIRT_LAYERS.get(200)?.length, 1);

    // Live IDs pass through; invalid built-in index 30 clamps to 0 (not 30!)
    const av = sanitizeAvatar({ hat: 200, face: 200, tshirt: 200 });
    assert.equal(av.hat, 200);
    assert.equal(av.face, 200);
    assert.equal(av.tshirt, 200);
    assert.equal(sanitizeAvatar({ hat: 30 }).hat, 0);
  } finally {
    registerLiveItems([]);
  }
});

test('Admin portal /api/admin/portal/items reports non-zero sales for purchased live items', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-admin-sales-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevKey = process.env.ROADBLOCKS_ADMIN_KEY;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_ADMIN_KEY = 'sales-test-admin-key-123456';
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const base = `http://127.0.0.1:${srv.port}`;
  const admin = (p: string, method = 'GET', body?: unknown) =>
    fetch(`${base}/api/admin/portal${p}`, {
      method,
      headers: { Authorization: 'Bearer sales-test-admin-key-123456', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  try {
    assert.equal((await admin('/arm', 'POST')).status, 200);
    // Launch a live hat (id 205, 10 Tix)
    const put = await admin('/items', 'PUT', {
      ...HAT, id: 205, name: 'Sales Test Cap', desc: 'Tracks sales.', currency: 'tix', price: 10,
    });
    assert.equal(put.status, 200);

    // Sign up a player and buy the live hat
    const sign = await fetch(`${base}/api/auth/signup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'LiveBuyer1', password: 'password123' }),
    });
    assert.equal(sign.status, 201);
    const cookie = sign.headers.get('set-cookie')!.split(';')[0];

    const buy = await fetch(`${base}/api/catalog/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ kind: 'hat', itemId: 205 }),
    });
    assert.equal(buy.status, 200);

    // Admin portal /items must report sales === 1 and owners === 1
    const itemsRes = await admin('/items');
    assert.equal(itemsRes.status, 200);
    const itemsData = (await itemsRes.json()) as any;
    const cap = itemsData.items.find((x: any) => x.kind === 'hat' && x.id === 205);
    assert.ok(cap, 'Expected live hat 205 in admin /items');
    assert.equal(cap.owners, 1);
    assert.equal(cap.sales, 1);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    for (const f of [tmpDb, `${tmpDb}.admin-key`]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevKey === undefined) delete process.env.ROADBLOCKS_ADMIN_KEY; else process.env.ROADBLOCKS_ADMIN_KEY = prevKey;
  }
});

test('Admin DELETE /items/:id cleans up limitedMeta under withEconomyLock so recreated item does not inherit stale metadata (#16)', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-admin-delmeta-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevKey = process.env.ROADBLOCKS_ADMIN_KEY;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_ADMIN_KEY = 'delmeta-test-admin-key-123456';
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const base = `http://127.0.0.1:${srv.port}`;
  const admin = (p: string, method = 'GET', body?: unknown) =>
    fetch(`${base}/api/admin/portal${p}`, {
      method,
      headers: { Authorization: 'Bearer delmeta-test-admin-key-123456', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  try {
    assert.equal((await admin('/arm', 'POST')).status, 200);

    // 1. Launch a Limited-U live hat on id 210 with stock 10
    const put1 = await admin('/items', 'PUT', {
      ...HAT, id: 210, name: 'Temp Limited Hat', desc: 'Limited-U', currency: 'bux', price: 50, limitedUStock: 10,
    });
    assert.equal(put1.status, 200);
    assert.equal(srv.repo.state.limitedMeta?.['hat:210']?.status, 'limited-u');
    assert.equal(srv.repo.state.limitedMeta?.['hat:210']?.stock, 10);

    // 2. Delete the live hat (0 owners) -> limitedMeta['hat:210'] must be removed
    const del = await admin('/items/210?kind=hat', 'DELETE');
    assert.equal(del.status, 200);
    assert.equal(srv.repo.state.limitedMeta?.['hat:210'], undefined, 'limitedMeta must be deleted when live item is removed');

    // 3. Recreate a normal (non-Limited) live hat on the same id 210 -> must NOT inherit stale limitedMeta
    const put2 = await admin('/items', 'PUT', {
      ...HAT, id: 210, name: 'Fresh Normal Hat', desc: 'Regular hat', currency: 'tix', price: 15,
    });
    assert.equal(put2.status, 200);
    assert.equal(srv.repo.state.limitedMeta?.['hat:210'], undefined, 'recreated non-Limited item must not inherit stale limitedMeta');

    const itemsRes = await admin('/items');
    assert.equal(itemsRes.status, 200);
    const itemsData = (await itemsRes.json()) as any;
    const hat210 = itemsData.items.find((x: any) => x.kind === 'hat' && x.id === 210);
    assert.ok(hat210);
    assert.equal(hat210.name, 'Fresh Normal Hat');
    assert.equal(hat210.limited, null);
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    for (const f of [tmpDb, `${tmpDb}.admin-key`]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevKey === undefined) delete process.env.ROADBLOCKS_ADMIN_KEY; else process.env.ROADBLOCKS_ADMIN_KEY = prevKey;
  }
});

test('Block 2 SUB1 (RB-054, RB-176, RB-177, RB-178): ban delists resales under lock, theme rejects overflow endsAt, delete place clears DataStore', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { startServer } = await import('./index');
  const tmpDb = path.join(os.tmpdir(), `rb-admin-sub1-${Date.now()}.json`);
  const tmpDs = path.join(os.tmpdir(), `rb-admin-sub1-ds-${Date.now()}.json`);
  const prevDb = process.env.ROADBLOCKS_DB_PATH;
  const prevDs = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevKey = process.env.ROADBLOCKS_ADMIN_KEY;
  process.env.ROADBLOCKS_DB_PATH = tmpDb;
  process.env.ROADBLOCKS_DATASTORE_PATH = tmpDs;
  process.env.ROADBLOCKS_ADMIN_KEY = 'sub1-admin-test-key-123456';
  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const base = `http://127.0.0.1:${srv.port}`;
  const admin = (p: string, method = 'GET', body?: unknown) =>
    fetch(`${base}/api/admin/portal${p}`, {
      method,
      headers: { Authorization: 'Bearer sub1-admin-test-key-123456', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  try {
    assert.equal((await admin('/arm', 'POST')).status, 200);

    // RB-178: PUT /theme rejects endsAt > 8.64e15 with 400 and does NOT mutate siteTheme
    const badTheme = await admin('/theme', 'PUT', { name: 'halloween', endsAt: 1e20 });
    assert.equal(badTheme.status, 400);
    assert.equal(srv.repo.state.siteTheme, undefined, 'RB-178: invalid endsAt must not mutate siteTheme');

    // RB-054 + RB-176: Admin ban delists active resale listings
    const seller = srv.repo.createUser('BannedReseller', 'secret123');
    srv.repo.state.limitedInstances!['inst-ban-1'] = {
      id: 'inst-ban-1',
      itemKey: 'hat:15',
      ownerId: seller.id,
      serial: 1,
      resalePriceBux: 500,
      listedAt: Date.now(),
      acquiredAt: Date.now(),
    };
    const banRes = await admin(`/users/${seller.id}/ban`, 'POST', { reason: 'Rule violation' });
    assert.equal(banRes.status, 200);
    assert.equal(srv.repo.state.limitedInstances!['inst-ban-1'].resalePriceBux, null, 'RB-054: ban must delist active resale listings');

    // RB-177: Deleting a place clears its DataStore data
    const reg = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'PlaceDelOwner', password: 'password123' }),
    });
    assert.equal(reg.status, 201);
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
    const pub = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Temp DS Place',
        packedBricks: { v: 1, tags: [], rows: [[0, 0, 0, 4, 2, 4, 0, 0, 1, 1, 0, 0, 0, 0, 0, -1]] },
      }),
    });
    assert.equal(pub.status, 201);
    const placeId = ((await pub.json()) as any).place.id as string;

    const putGlobal = await fetch(`${base}/api/places/${placeId}/datastore/global`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ key: 'secretKey', value: 'hello' }),
    });
    assert.equal(putGlobal.status, 200);

    const delAdmin = await admin(`/places/${placeId}`, 'DELETE');
    assert.equal(delAdmin.status, 200);
    assert.equal(srv.repo.state.places[placeId], undefined);

    // Re-insert same placeId temporarily to verify DataStore was cleared
    srv.repo.state.places[placeId] = {
      id: placeId,
      creatorId: srv.repo.findUserByUsername('PlaceDelOwner')!.id,
      creatorName: 'PlaceDelOwner',
      title: 'Check',
      description: '',
      genre: 'Social',
      maxPlayers: 8,
      tools: [1],
      brickCount: 1,
      packedBricks: { v: 1, tags: [], rows: [[0, 0, 0, 4, 2, 4, 0, 0, 1, 1, 0, 0, 0, 0, 0, -1]] },
      thumbCamera: { eye: [10, 10, 10], target: [0, 0, 0] },
      thumbDataUrl: '',
      visits: 0,
      likes: 0,
      dislikes: 0,
      favorites: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const inspectDs = await fetch(`${base}/api/places/${placeId}/datastore`, { headers: { Cookie: cookie } });
    assert.equal(inspectDs.status, 200);
    const dsBody = (await inspectDs.json()) as any;
    assert.deepEqual(dsBody.globals, {}, 'RB-177: deleted place global DataStore must be cleared');
  } finally {
    srv.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    for (const f of [tmpDb, `${tmpDb}.admin-key`, tmpDs]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    if (prevDb === undefined) delete process.env.ROADBLOCKS_DB_PATH; else process.env.ROADBLOCKS_DB_PATH = prevDb;
    if (prevDs === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH; else process.env.ROADBLOCKS_DATASTORE_PATH = prevDs;
    if (prevKey === undefined) delete process.env.ROADBLOCKS_ADMIN_KEY; else process.env.ROADBLOCKS_ADMIN_KEY = prevKey;
  }
});
