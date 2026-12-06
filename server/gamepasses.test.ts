import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startServer } from './index';
import { LocalFileBackend, RoadblocksRepository } from './db';
import { WsRoomHub, type BusAdapter } from './rooms';

interface TestServerCtx {
  baseUrl: string;
  close: () => Promise<void>;
  repo: RoadblocksRepository;
}

async function createTestServer(): Promise<TestServerCtx> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roadblocks-gp-test-'));
  const dbPath = path.join(tmpDir, 'roadblocks.json');
  const dsPath = path.join(tmpDir, 'datastore.json');

  const prevDbPath = process.env.ROADBLOCKS_DB_PATH;
  const prevDsPath = process.env.ROADBLOCKS_DATASTORE_PATH;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevOfficialPw = process.env.OFFICIAL_ADMIN_PASSWORD;

  process.env.ROADBLOCKS_DB_PATH = dbPath;
  process.env.ROADBLOCKS_DATASTORE_PATH = dsPath;
  process.env.OFFICIAL_ADMIN_PASSWORD = 'test-official-admin-pass';
  delete process.env.DATABASE_URL;

  const srv = await startServer(0, { host: '127.0.0.1', attachWs: false, disableRateLimit: true });
  const baseUrl = `http://127.0.0.1:${srv.port}`;

  const close = async () => {
    srv.hub.dispose();
    await new Promise<void>((resolve) => srv.httpServer.close(() => resolve()));
    if (prevDbPath === undefined) delete process.env.ROADBLOCKS_DB_PATH;
    else process.env.ROADBLOCKS_DB_PATH = prevDbPath;
    if (prevDsPath === undefined) delete process.env.ROADBLOCKS_DATASTORE_PATH;
    else process.env.ROADBLOCKS_DATASTORE_PATH = prevDsPath;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevOfficialPw === undefined) delete process.env.OFFICIAL_ADMIN_PASSWORD;
    else process.env.OFFICIAL_ADMIN_PASSWORD = prevOfficialPw;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { baseUrl, close, repo: srv.repo };
}

async function apiJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts?: { token?: string; body?: unknown }
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function signup(baseUrl: string, username: string, password = 'password123') {
  const res = await apiJson(baseUrl, 'POST', '/api/auth/signup', {
    body: { username, password },
  });
  assert.equal(res.status, 201, `signup failed: ${JSON.stringify(res.data)}`);
  return res.data as { token: string; user: any };
}

async function publishPlace(baseUrl: string, token: string, title = 'VIP Park') {
  const res = await apiJson(baseUrl, 'POST', '/api/places', {
    token,
    body: {
      title,
      description: 'Test place for gamepasses',
      genre: 'Social',
      bricks: [{ x: 0, y: 0, z: 0, sx: 8, sy: 1, sz: 8, c: 0 }],
    },
  });
  assert.equal(res.status, 201, `publishPlace failed: ${JSON.stringify(res.data)}`);
  return res.data.place as { id: string; title: string; creatorId: string };
}

test('HTTP Gamepasses API: auth, ownership, CRUD, purchase, notifications, and public leak checks', async () => {
  const srv = await createTestServer();
  try {
    const owner = await signup(srv.baseUrl, 'gpOwner');
    const buyer = await signup(srv.baseUrl, 'gpBuyer');
    const other = await signup(srv.baseUrl, 'gpOther');

    // Give buyer enough R$ for purchases
    const buyerRec = srv.repo.findUserById(buyer.user.id)!;
    buyerRec.roadbux = 500;
    await srv.repo.flushNow();

    // Check sanitizeUserForSelf includes ownedGamepasses array
    const meRes = await apiJson(srv.baseUrl, 'GET', '/api/auth/me', { token: buyer.token });
    assert.equal(meRes.status, 200);
    assert.deepEqual(meRes.data.user.ownedGamepasses, []);

    // Publish place
    const place = await publishPlace(srv.baseUrl, owner.token, 'VIP Arena');

    // 404 for unknown place
    const notFoundList = await apiJson(srv.baseUrl, 'GET', '/api/places/comm-doesnotexist/gamepasses');
    assert.equal(notFoundList.status, 404);

    // 401 without token
    const noTokCreate = await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      body: { name: 'VIP Sword', priceBux: 100 },
    });
    assert.equal(noTokCreate.status, 401);

    // 403 for official account token ('Roadblocks'): official accounts cannot manage gamepasses
    const officialUser = srv.repo.findUserByUsername('Roadblocks');
    assert.ok(officialUser, 'Official Roadblocks account should exist');
    const officialToken = srv.repo.createSession(officialUser.id);
    const officialCreate = await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      token: officialToken,
      body: { name: 'Official Pass', priceBux: 100 },
    });
    assert.equal(officialCreate.status, 403);

    // 403 for non-owner creating a gamepass
    const nonOwnerCreate = await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      token: other.token,
      body: { name: 'Hijack Pass', priceBux: 50 },
    });
    assert.equal(nonOwnerCreate.status, 403);

    // 201 creation by owner
    const createRes = await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      token: owner.token,
      body: { name: 'VIP Crown', description: 'Shiny golden crown', priceBux: 100, iconColorIdx: 5 },
    });
    assert.equal(createRes.status, 201);
    const pass = createRes.data.gamepass;
    assert.ok(pass.id.startsWith('gp-'));
    assert.equal(pass.name, 'VIP Crown');
    assert.equal(pass.priceBux, 100);
    assert.equal(pass.active, true);
    assert.equal(pass.sales, 0);

    // 401 without token; 403 for official token on PATCH and BUY
    assert.equal(
      (await apiJson(srv.baseUrl, 'PATCH', `/api/gamepasses/${pass.id}`, { body: { priceBux: 120 } })).status,
      401
    );
    assert.equal(
      (await apiJson(srv.baseUrl, 'PATCH', `/api/gamepasses/${pass.id}`, { token: officialToken, body: { priceBux: 120 } })).status,
      403
    );
    assert.equal(
      (await apiJson(srv.baseUrl, 'POST', `/api/gamepasses/${pass.id}/buy`, { body: {} })).status,
      401
    );
    assert.equal(
      (await apiJson(srv.baseUrl, 'POST', `/api/gamepasses/${pass.id}/buy`, { token: officialToken, body: {} })).status,
      403
    );

    // 403 for non-owner editing gamepass
    const nonOwnerPatch = await apiJson(srv.baseUrl, 'PATCH', `/api/gamepasses/${pass.id}`, {
      token: other.token,
      body: { priceBux: 10 },
    });
    assert.equal(nonOwnerPatch.status, 403);

    // GET /api/places/:id/gamepasses owned flags before purchase
    const anonList = await apiJson(srv.baseUrl, 'GET', `/api/places/${place.id}/gamepasses`);
    assert.equal(anonList.status, 200);
    assert.equal(anonList.data.gamepasses.length, 1);
    assert.equal(anonList.data.gamepasses[0].owned, false);

    const ownerList = await apiJson(srv.baseUrl, 'GET', `/api/places/${place.id}/gamepasses`, { token: owner.token });
    assert.equal(ownerList.status, 200);
    assert.equal(ownerList.data.gamepasses[0].owned, true);

    const otherList = await apiJson(srv.baseUrl, 'GET', `/api/places/${place.id}/gamepasses`, { token: other.token });
    assert.equal(otherList.status, 200);
    assert.equal(otherList.data.gamepasses[0].owned, false);

    // PATCH by owner: update name, priceBux, active
    const patchRes = await apiJson(srv.baseUrl, 'PATCH', `/api/gamepasses/${pass.id}`, {
      token: owner.token,
      body: { name: 'Super VIP', priceBux: 200, active: false },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.gamepass.name, 'Super VIP');
    assert.equal(patchRes.data.gamepass.priceBux, 200);
    assert.equal(patchRes.data.gamepass.active, false);

    // Re-enable for purchase
    const reactivateRes = await apiJson(srv.baseUrl, 'PATCH', `/api/gamepasses/${pass.id}`, {
      token: owner.token,
      body: { active: true },
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.data.gamepass.active, true);

    const ownerBuxBefore = srv.repo.findUserById(owner.user.id)!.roadbux;
    const buyerBuxBefore = srv.repo.findUserById(buyer.user.id)!.roadbux;

    // POST /api/gamepasses/:passId/buy
    const buyRes = await apiJson(srv.baseUrl, 'POST', `/api/gamepasses/${pass.id}/buy`, {
      token: buyer.token,
      body: {},
    });
    assert.equal(buyRes.status, 200);
    assert.equal(buyRes.data.ok, true);
    assert.equal(buyRes.data.gamepass.sales, 1);
    assert.deepEqual(buyRes.data.payout, { gross: 200, net: 140, fee: 60 });
    assert.equal(buyRes.data.user.roadbux, buyerBuxBefore - 200);
    assert.ok(buyRes.data.user.ownedGamepasses.includes(pass.id));

    // Owner credited 70% (140 R$) and received 'sale' notification
    const ownerAfter = srv.repo.findUserById(owner.user.id)!;
    assert.equal(ownerAfter.roadbux, ownerBuxBefore + 140);

    const notifRes = await apiJson(srv.baseUrl, 'GET', '/api/notifications', { token: owner.token });
    assert.equal(notifRes.status, 200);
    const saleNotif = notifRes.data.notifications.find((n: any) => n.type === 'sale' && String(n.text).includes('Super VIP'));
    assert.ok(saleNotif, 'Expected sale notification for creator');
    assert.ok(saleNotif.text.includes('+140 R$ (70% creator share)'));
    assert.ok(saleNotif.text.includes('VIP Arena'));

    // GET /api/places/:id/gamepasses now returns owned: true for buyer
    const buyerList = await apiJson(srv.baseUrl, 'GET', `/api/places/${place.id}/gamepasses`, { token: buyer.token });
    assert.equal(buyerList.status, 200);
    assert.equal(buyerList.data.gamepasses[0].owned, true);

    // Public endpoints must never leak passwordHash, salt, tokens, or ownedGamepasses
    const pubUserRes = await apiJson(srv.baseUrl, 'GET', `/api/users/${buyer.user.username}`);
    assert.equal(pubUserRes.status, 200);
    const pubUserStr = JSON.stringify(pubUserRes.data);
    assert.equal('passwordHash' in pubUserRes.data.user, false);
    assert.equal('salt' in pubUserRes.data.user, false);
    assert.equal('ownedGamepasses' in pubUserRes.data.user, false);
    assert.equal(pubUserStr.includes(buyer.token), false);
    assert.equal(pubUserStr.includes('passwordHash'), false);

    const pubGpStr = JSON.stringify(anonList.data);
    assert.equal(pubGpStr.includes('passwordHash'), false);
    assert.equal(pubGpStr.includes('salt'), false);
    assert.equal(pubGpStr.includes(owner.token), false);

    // DELETE /api/places/:id removes gamepasses and cleans ownedGamepasses
    const delRes = await apiJson(srv.baseUrl, 'DELETE', `/api/places/${place.id}`, { token: owner.token });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.ok, true);

    assert.equal((await apiJson(srv.baseUrl, 'GET', `/api/places/${place.id}/gamepasses`)).status, 404);
    assert.equal(srv.repo.state.gamepasses?.[pass.id], undefined);
    const buyerMeAfterDelete = await apiJson(srv.baseUrl, 'GET', '/api/auth/me', { token: buyer.token });
    assert.deepEqual(buyerMeAfterDelete.data.user.ownedGamepasses, []);
  } finally {
    await srv.close();
  }
});

test('HTTP Gamepasses API: concurrent POST /api/gamepasses/:passId/buy results in 1x 200 and 1x 409 without double debit/payout', async () => {
  const srv = await createTestServer();
  try {
    const owner = await signup(srv.baseUrl, 'concOwner');
    const buyer = await signup(srv.baseUrl, 'concBuyer');

    const buyerRec = srv.repo.findUserById(buyer.user.id)!;
    buyerRec.roadbux = 300;
    const ownerBuxBefore = srv.repo.findUserById(owner.user.id)!.roadbux;
    await srv.repo.flushNow();

    const place = await publishPlace(srv.baseUrl, owner.token, 'Race Place');
    const createRes = await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      token: owner.token,
      body: { name: 'Speed Boots', priceBux: 100 },
    });
    assert.equal(createRes.status, 201);
    const passId = createRes.data.gamepass.id;

    const [r1, r2] = await Promise.all([
      apiJson(srv.baseUrl, 'POST', `/api/gamepasses/${passId}/buy`, { token: buyer.token, body: {} }),
      apiJson(srv.baseUrl, 'POST', `/api/gamepasses/${passId}/buy`, { token: buyer.token, body: {} }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const buyerAfter = srv.repo.findUserById(buyer.user.id)!;
    const ownerAfter = srv.repo.findUserById(owner.user.id)!;
    assert.equal(buyerAfter.roadbux, 200, 'Buyer should be debited exactly once');
    assert.equal(ownerAfter.roadbux, ownerBuxBefore + 70, 'Creator should be credited exactly once');
    assert.equal(srv.repo.state.gamepasses?.[passId]?.sales, 1);
    assert.deepEqual(buyerAfter.ownedGamepasses, [passId]);
  } finally {
    await srv.close();
  }
});

test('WsRoomHub multi-instance sync: notifyGamepassGrant updates in-memory user on peer isolate or reloads if missing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roadblocks-bus-gp-'));
  const dbPath = path.join(tmpDir, 'roadblocks.json');
  try {
    const repoA = await RoadblocksRepository.initWithBackend(new LocalFileBackend(dbPath));
    const userA = repoA.createUser('syncPlayer', 'password123', 0);
    await repoA.flushNow();

    const repoB = await RoadblocksRepository.initWithBackend(new LocalFileBackend(dbPath));

    const listeners: Array<(raw: string) => void> = [];
    const makeBus = (): BusAdapter => ({
      publish: async (payloads) => {
        for (const raw of payloads) {
          for (const fn of listeners) fn(raw);
        }
      },
      subscribe: async (onPayload) => {
        listeners.push(onPayload);
      },
    });

    const hubA = new WsRoomHub(null, repoA, { busAdapter: makeBus() });
    const hubB = new WsRoomHub(null, repoB, { busAdapter: makeBus() });
    try {
      // Ensure hubB is subscribed to the bus
      await (hubB as any).ensureListener();

      let reloadCalls = 0;
      const origReload = repoB.reloadFromBackend.bind(repoB);
      repoB.reloadFromBackend = async () => {
        reloadCalls += 1;
        await origReload();
      };

      // Case 1a: user AND gamepass exist in repoB memory -> passId is appended without reload
      repoB.state.gamepasses = {
        'gp-abc1234567': {
          id: 'gp-abc1234567',
          placeId: 'plc-sync',
          creatorId: userA.id,
          creatorName: userA.username,
          name: 'VIP Sync',
          description: '',
          priceBux: 10,
          iconColorIdx: 0,
          active: true,
          sales: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      };
      const userB = repoB.findUserById(userA.id)!;
      delete userB.ownedGamepasses;
      hubA.notifyGamepassGrant(userA.id, 'gp-abc1234567');
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(userB.ownedGamepasses, ['gp-abc1234567']);
      assert.equal(reloadCalls, 0, 'No reload needed when both user and gamepass are in memory');

      // Sending duplicate grant is idempotent
      hubA.notifyGamepassGrant(userA.id, 'gp-abc1234567');
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(userB.ownedGamepasses, ['gp-abc1234567']);
      assert.equal(reloadCalls, 0);

      // Case 1b: user exists in repoB memory, but newly-created gamepass definition is missing -> triggers reload
      hubA.notifyGamepassGrant(userA.id, 'gp-newpass999');
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(((userB.ownedGamepasses as string[] | undefined) || []).includes('gp-newpass999'));
      assert.equal(reloadCalls, 1, 'Peer isolate should reload when gamepass definition is missing in memory');

      // Case 2: user does NOT exist yet in repoB memory -> triggers reloadFromBackend()
      const userNew = repoA.createUser('latePlayer', 'password123', 0);
      assert.equal(repoB.findUserById(userNew.id), undefined);

      hubA.notifyGamepassGrant(userNew.id, 'gp-9999999999');
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(reloadCalls, 2, 'Peer isolate should invoke reloadFromBackend() when user is missing');
    } finally {
      hubA.dispose();
      hubB.dispose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Bloco 2 #10: DELETE /api/gamepasses/:passId enforces auth, official guard, ownership, and sales === 0', async () => {
  const srv = await createTestServer();
  try {
    const owner = await signup(srv.baseUrl, 'gpDelOwner');
    const buyer = await signup(srv.baseUrl, 'gpDelBuyer');
    const other = await signup(srv.baseUrl, 'gpDelOther');
    srv.repo.findUserById(buyer.user.id)!.roadbux = 200;
    await srv.repo.flushNow();

    const place = await publishPlace(srv.baseUrl, owner.token, 'Delete Pass Park');
    const gpZero = (await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      token: owner.token,
      body: { name: 'Unsold Pass', priceBux: 25 },
    })).data.gamepass;
    const gpSold = (await apiJson(srv.baseUrl, 'POST', `/api/places/${place.id}/gamepasses`, {
      token: owner.token,
      body: { name: 'Sold Pass', priceBux: 25 },
    })).data.gamepass;

    // 401 unauthenticated
    assert.equal((await apiJson(srv.baseUrl, 'DELETE', `/api/gamepasses/${gpZero.id}`)).status, 401);

    // 403 official account
    const officialUser = srv.repo.findUserByUsername('Roadblocks')!;
    const officialToken = srv.repo.createSession(officialUser.id);
    assert.equal(
      (await apiJson(srv.baseUrl, 'DELETE', `/api/gamepasses/${gpZero.id}`, { token: officialToken })).status,
      403
    );

    // 403 non-owner
    assert.equal(
      (await apiJson(srv.baseUrl, 'DELETE', `/api/gamepasses/${gpZero.id}`, { token: other.token })).status,
      403
    );

    // 200 owner deletes unsold pass
    const delOk = await apiJson(srv.baseUrl, 'DELETE', `/api/gamepasses/${gpZero.id}`, { token: owner.token });
    assert.equal(delOk.status, 200);
    assert.equal(delOk.data.deletedId, gpZero.id);

    // 404 deleting again
    assert.equal(
      (await apiJson(srv.baseUrl, 'DELETE', `/api/gamepasses/${gpZero.id}`, { token: owner.token })).status,
      404
    );

    // Buy gpSold -> sales becomes 1 -> DELETE must return 409
    assert.equal(
      (await apiJson(srv.baseUrl, 'POST', `/api/gamepasses/${gpSold.id}/buy`, { token: buyer.token })).status,
      200
    );
    const delSold = await apiJson(srv.baseUrl, 'DELETE', `/api/gamepasses/${gpSold.id}`, { token: owner.token });
    assert.equal(delSold.status, 409);
  } finally {
    await srv.close();
  }
});
