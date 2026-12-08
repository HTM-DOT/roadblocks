// Local-only Admin Portal API + public live feed (site banners, seasonal theme, live JSON hats).
// Admin routes answer only to requests made on this PC (not through the Cloudflare/Tailscale tunnel)
// AND carrying the per-process admin key, which the /admin page receives when served locally.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import type { RoadblocksRepository } from './db';
import type { WsRoomHub } from './rooms';
import { activeSiteTheme, isUserBanned, SITE_THEMES, type SiteNotice, type UserRecord } from './types';
import { bootstrapLimitedCatalog, cancelPendingTradesForUser, delistResaleListingsForUser, promoteItemToLimited } from './economy';
import {
  HAT_DEFS,
  LIVE_HAT_MIN_ID,
  LIVE_HAT_MAX_ID,
  registerLiveItems,
  sanitizeLiveItem,
  type LiveItemDef,
  type LiveItemKind,
} from '../src/engine/avatar';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-real-ip', 'forwarded', 'tailscale-user-login'];
const MAX_LOG = 500;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const MAX_VALID_TS = 8_640_000_000_000_000;

/** True only for a direct loopback connection (tunnels connect from loopback but always add proxy headers). */
export function isDirectLocalRequest(req: Pick<Request, 'socket' | 'headers'>): boolean {
  if (!LOOPBACK.has(req.socket.remoteAddress || '')) return false;
  return !PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
}

export function activeNotices(notices: readonly SiteNotice[] | undefined, nowMs = Date.now()): SiteNotice[] {
  return (notices || []).filter((n) => n.startsAt <= nowMs && (n.endsAt === null || n.endsAt > nowMs));
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const liveItemKind = (d: Pick<LiveItemDef, 'kind'>): LiveItemKind => d.kind ?? 'hat';
const isLimitedItem = (repo: RoadblocksRepository, kind: LiveItemKind, id: number): boolean => {
  const st = repo.state.limitedMeta?.[`${kind}:${id}`]?.status;
  return st === 'limited' || st === 'limited-u';
};
const isLimitedHat = (repo: RoadblocksRepository, hatId: number): boolean => isLimitedItem(repo, 'hat', hatId);

function publicUserView(u: UserRecord) {
  const { passwordHash: _ph, salt: _s, ...rest } = u;
  return { ...rest, banned: isUserBanned(u) };
}

export function registerAdminRoutes(app: Express, repo: RoadblocksRepository, hub: WsRoomHub, onPlaceDeleted?: (placeId: string) => Promise<void> | void): void {
  const adminKey = process.env.ROADBLOCKS_ADMIN_KEY?.trim() || crypto.randomBytes(24).toString('hex');
  // The desktop shortcut (local/open-admin.mjs) reads this file to arm the portal; it sits beside the data file.
  const dataPath = process.env.ROADBLOCKS_DB_PATH || path.resolve(process.cwd(), 'data', 'roadblocks.json');
  try {
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    fs.writeFileSync(`${dataPath}.admin-key`, adminKey, { mode: 0o600 });
  } catch (err) {
    console.warn('[admin] could not write admin key file:', (err as Error).message);
  }

  // The portal is off until the shortcut arms it; the open page keeps it alive with heartbeats.
  // ARM_MS stays above Chrome's 1-minute timer throttling for hidden tabs.
  let armedUntil = 0;
  const ARM_MS = 90_000;
  const CLOSE_GRACE_MS = 5_000; // a reload re-arms within this window, a closed tab does not
  const isArmed = (): boolean => Date.now() < armedUntil;

  const log = (action: string, target: string, detail?: string): void => {
    const list = (repo.state.adminLog ||= []);
    list.push({ at: Date.now(), action, target, detail });
    if (list.length > MAX_LOG) list.splice(0, list.length - MAX_LOG);
    repo.scheduleSave();
  };

  // --- Public live feed (polled by the site) ---
  app.get('/api/live', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      notices: activeNotices(repo.state.siteNotices),
      theme: activeSiteTheme(repo.state.siteTheme),
      items: repo.state.liveItems || [],
    });
  });

  // --- The portal page itself (local/admin-portal.html, git-ignored) ---
  app.get('/admin', (req, res) => {
    if (!isDirectLocalRequest(req)) { res.status(404).send('Not found.'); return; }
    if (!isArmed()) {
      res.status(404).type('html').send('<!DOCTYPE html><meta charset="utf-8"><title>Portal desligado</title><body style="font:15px system-ui;background:#0f1318;color:#e6ebf1;display:grid;place-items:center;height:100vh;margin:0"><p>Portal do Admin desligado. Use o atalho <b>Roadblocks Admin</b> na área de trabalho.</p>');
      return;
    }
    const file = path.resolve(process.cwd(), 'local', 'admin-portal.html');
    if (!fs.existsSync(file)) { res.status(404).send('local/admin-portal.html not found on this machine.'); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(fs.readFileSync(file, 'utf8').split('__ADMIN_KEY__').join(adminKey));
  });

  // --- Admin API ---
  const r = express.Router();
  r.use((req: Request, res: Response, next: NextFunction) => {
    const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!isDirectLocalRequest(req) || !safeEqual(supplied, adminKey)) { res.status(404).json({ error: 'Not found.' }); return; }
    next();
  });

  r.post('/arm', (_req, res) => {
    armedUntil = Date.now() + ARM_MS;
    res.json({ ok: true });
  });
  r.use((_req: Request, res: Response, next: NextFunction) => {
    if (!isArmed()) { res.status(423).json({ error: 'Portal desligado. Use o atalho na área de trabalho.', off: true }); return; }
    next();
  });
  r.post('/heartbeat', (_req, res) => {
    armedUntil = Date.now() + ARM_MS;
    res.json({ ok: true });
  });
  r.post('/closing', (_req, res) => {
    armedUntil = Math.min(armedUntil, Date.now() + CLOSE_GRACE_MS);
    res.json({ ok: true });
  });

  const findUser = (req: Request, res: Response): UserRecord | null => {
    const u = repo.findUserById(req.params.id);
    if (!u || u.isOfficial) { res.status(404).json({ error: 'User not found.' }); return null; }
    return u;
  };

  r.get('/overview', (_req, res) => {
    const users = Object.values(repo.state.users).filter((u) => !u.isOfficial);
    const day = Date.now() - 86_400_000;
    const rooms = hub.adminListRooms();
    res.json({
      storage: repo.storageKind,
      users: users.length,
      signups24h: users.filter((u) => u.createdAt > day).length,
      banned: users.filter((u) => isUserBanned(u)).length,
      tixSupply: users.reduce((s, u) => s + u.tix, 0),
      roadbuxSupply: users.reduce((s, u) => s + u.roadbux, 0),
      places: Object.keys(repo.state.places).length,
      rooms: rooms.length,
      playersInGame: rooms.reduce((s, x) => s + x.members.length, 0),
      liveItems: (repo.state.liveItems || []).length,
      activeNotices: activeNotices(repo.state.siteNotices).length,
      limiteds: Object.values(repo.state.limitedMeta || {}).filter((m) => m.status === 'limited' || m.status === 'limited-u').length,
      ...hub.getTransportStats(),
    });
  });

  r.get('/users', (req, res) => {
    const q = str(req.query.q, 40).toLowerCase();
    const list = Object.values(repo.state.users)
      .filter((u) => !u.isOfficial && (!q || u.usernameLower.includes(q) || u.id === q))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100)
      .map((u) => ({ id: u.id, username: u.username, createdAt: u.createdAt, lastLoginDate: u.lastLoginDate, tix: u.tix, roadbux: u.roadbux, banned: isUserBanned(u), presence: hub.getUserPresence(u.id).status }));
    res.json({ users: list });
  });

  r.get('/users/:id', (req, res) => {
    const u = findUser(req, res);
    if (!u) return;
    const sessions = Object.values(repo.state.sessions).filter((s) => s.userId === u.id);
    const st = repo.state;
    res.json({
      user: publicUserView(u),
      presence: hub.getUserPresence(u.id),
      sessions: { count: sessions.length, lastCreatedAt: sessions.reduce((max, s) => (s.createdAt > max ? s.createdAt : max), 0) },
      limiteds: Object.values(st.limitedInstances || {}).filter((i) => i.ownerId === u.id),
      places: Object.values(st.places).filter((p) => p.creatorId === u.id).map((p) => ({ id: p.id, title: p.title, visits: p.visits, brickCount: p.brickCount, updatedAt: p.updatedAt })),
      trades: Object.values(st.trades || {}).filter((t) => t.fromUserId === u.id || t.toUserId === u.id).length,
      friends: st.friendships.filter((f) => f.status === 'accepted' && (f.fromUserId === u.id || f.toUserId === u.id)).length,
      messagesSent: (st.messages || []).filter((m) => m.fromUserId === u.id).length,
      feedPosts: st.feed.filter((p) => p.userId === u.id).slice(-20),
      customItems: Object.values(st.customCatalog).filter((i) => i.creatorId === u.id).map((i) => ({ id: i.id, name: i.name, createdAt: i.createdAt })),
      adminLog: (st.adminLog || []).filter((e) => e.target === u.id).slice(-50),
    });
  });

  r.post('/users/:id/ban', async (req, res) => {
    const reason = str(req.body?.reason, 200) || 'Violation of the Roadblocks rules.';
    const hours = num(req.body?.hours);
    const out = await repo.withEconomyLock(() => {
      const u = repo.findUserById(req.params.id);
      if (!u || u.isOfficial) return null;
      const now = Date.now();
      const until = hours && hours > 0 && now + hours * 3_600_000 <= MAX_VALID_TS ? now + hours * 3_600_000 : null;
      u.ban = { reason, until, at: now };
      for (const [tok, s] of Object.entries(repo.state.sessions)) if (s.userId === u.id) delete repo.state.sessions[tok];
      cancelPendingTradesForUser(repo.state, u.id, now);
      delistResaleListingsForUser(repo.state, u.id);
      log('ban', u.id, `${u.username}: ${reason} (${until ? `${hours}h` : 'permanent'})`);
      return { userId: u.id, ban: u.ban };
    });
    if (!out) { res.status(404).json({ error: 'User not found.' }); return; }
    const kicked = hub.disconnectUser(out.userId, `Your account was banned: ${reason}`);
    res.json({ ok: true, ban: out.ban, kicked });
  });

  r.post('/users/:id/unban', (req, res) => {
    const u = findUser(req, res);
    if (!u) return;
    delete u.ban;
    log('unban', u.id, u.username);
    res.json({ ok: true });
  });

  r.post('/users/:id/kick', (req, res) => {
    const u = findUser(req, res);
    if (!u) return;
    const kicked = hub.disconnectUser(u.id, str(req.body?.reason, 200) || 'You were disconnected by an admin.');
    log('kick', u.id, u.username);
    res.json({ ok: true, kicked });
  });

  r.delete('/users/:id', async (req, res) => {
    const out = await repo.withEconomyLock(() => {
      const u = repo.findUserById(req.params.id);
      if (!u || u.isOfficial) return { status: 404 as const, error: 'User not found.' };
      if (!repo.deleteUser(u.id)) return { status: 409 as const, error: 'Account still owns places; delete those first.' };
      log('delete-user', u.id, u.username);
      return { status: 200 as const, userId: u.id };
    });
    if (out.status !== 200) { res.status(out.status).json({ error: out.error }); return; }
    hub.disconnectUser(out.userId, 'This account was deleted.');
    res.json({ ok: true });
  });

  r.post('/users/:id/logout', (req, res) => {
    const u = findUser(req, res);
    if (!u) return;
    let n = 0;
    for (const [tok, s] of Object.entries(repo.state.sessions)) if (s.userId === u.id) { delete repo.state.sessions[tok]; n++; }
    log('logout-all', u.id, `${u.username}: ${n} sessions`);
    res.json({ ok: true, sessions: n });
  });

  r.post('/users/:id/currency', async (req, res) => {
    const dTix = Math.trunc(num(req.body?.tix) ?? 0);
    const dBux = Math.trunc(num(req.body?.roadbux) ?? 0);
    const out = await repo.withEconomyLock(() => {
      const u = repo.findUserById(req.params.id);
      if (!u || u.isOfficial) return null;
      u.tix = Math.max(0, u.tix + dTix);
      u.roadbux = Math.max(0, u.roadbux + dBux);
      log('currency', u.id, `${u.username}: tix ${dTix >= 0 ? '+' : ''}${dTix}, R$ ${dBux >= 0 ? '+' : ''}${dBux}`);
      return { tix: u.tix, roadbux: u.roadbux };
    });
    if (!out) { res.status(404).json({ error: 'User not found.' }); return; }
    res.json({ ok: true, ...out });
  });

  r.post('/users/:id/hats', async (req, res) => {
    const hatId = Math.trunc(num(req.body?.hatId) ?? -1);
    const revoke = req.body?.action === 'revoke';
    const out = await repo.withEconomyLock(() => {
      const u = repo.findUserById(req.params.id);
      if (!u || u.isOfficial) return { status: 404, error: 'User not found.' };
      if (hatId <= 0 || !HAT_DEFS.some((h) => h.id === hatId)) return { status: 404, error: 'Hat not found.' };
      if (isLimitedHat(repo, hatId)) return { status: 400, error: 'Limited items are serial instances; grant/revoke is disabled for them.' };
      if (revoke) {
        u.ownedHats = u.ownedHats.filter((h) => h !== hatId);
        if (u.avatar.hat === hatId) u.avatar.hat = 0;
      } else if (!u.ownedHats.includes(hatId)) {
        u.ownedHats.push(hatId);
      }
      log(revoke ? 'revoke-hat' : 'grant-hat', u.id, `${u.username}: hat ${hatId}`);
      return { status: 200, ownedHats: u.ownedHats };
    });
    if (out.status !== 200) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, ownedHats: out.ownedHats });
  });

  r.post('/users/:id/moderate', (req, res) => {
    const u = findUser(req, res);
    if (!u) return;
    if (req.body?.clearBio) u.bio = '';
    if (req.body?.clearStatus) u.statusBlurb = '';
    log('moderate-profile', u.id, `${u.username}: ${req.body?.clearBio ? 'bio ' : ''}${req.body?.clearStatus ? 'status' : ''}`);
    res.json({ ok: true });
  });

  r.get('/places', (req, res) => {
    const q = str(req.query.q, 60).toLowerCase();
    const list = Object.values(repo.state.places)
      .filter((p) => !q || p.title.toLowerCase().includes(q) || p.id === q || p.creatorName.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 100)
      .map((p) => ({ id: p.id, title: p.title, creatorName: p.creatorName, genre: p.genre, visits: p.visits, likes: p.likes, brickCount: p.brickCount, updatedAt: p.updatedAt }));
    res.json({ places: list });
  });

  r.get('/places/:id', (req, res) => {
    const p = Object.prototype.hasOwnProperty.call(repo.state.places, req.params.id) ? repo.state.places[req.params.id] : undefined;
    if (!p) { res.status(404).json({ error: 'Place not found.' }); return; }
    const { packedBricks: _pb, bricks: _b, scripts, customSfx, customTools, customGui, customAnimations, joints, teams, ...meta } = p;
    res.json({
      place: meta,
      counts: {
        scripts: scripts?.length ?? 0,
        customSfx: customSfx?.length ?? 0,
        customTools: customTools?.length ?? 0,
        guiElements: customGui?.length ?? 0,
        animations: customAnimations?.length ?? 0,
        joints: joints?.length ?? 0,
        teams: teams?.length ?? 0,
      },
      scripts: (scripts || []).map((s) => ({ name: (s as { name?: string }).name ?? '', size: JSON.stringify(s).length })),
      gamepasses: Object.values(repo.state.gamepasses || {}).filter((g) => g.placeId === p.id),
      rooms: hub.adminListRooms().filter((x) => x.placeId === p.id),
      guestbook: (repo.state.guestbook[p.id] || []).slice(-20),
      highScores: (repo.state.highScores[p.id] || []).slice(0, 20),
    });
  });

  r.delete('/places/:id', async (req, res) => {
    const out = await repo.withEconomyLock(() => {
      const p = Object.prototype.hasOwnProperty.call(repo.state.places, req.params.id) ? repo.state.places[req.params.id] : undefined;
      if (!p) return null;
      repo.deletePlace(p.id, p.creatorId);
      log('delete-place', p.creatorId, `${p.title} (${p.id}) by ${p.creatorName}`);
      return { placeId: p.id };
    });
    if (!out) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (onPlaceDeleted) {
      await Promise.resolve(onPlaceDeleted(out.placeId)).catch((err) =>
        console.error(`[admin] place cleanup failed (${out.placeId}):`, err)
      );
    }
    res.json({ ok: true });
  });

  r.get('/rooms', (_req, res) => res.json({ rooms: hub.adminListRooms() }));

  r.get('/notices', (_req, res) => res.json({
    notices: repo.state.siteNotices || [],
    theme: repo.state.siteTheme || null,
    activeTheme: activeSiteTheme(repo.state.siteTheme),
    now: Date.now(),
  }));

  r.put('/theme', (req, res) => {
    const name = req.body?.name;
    if (!SITE_THEMES.includes(name)) { res.status(400).json({ error: `name must be one of ${SITE_THEMES.join(', ')}.` }); return; }
    const endsAt = num(req.body?.endsAt);
    if (endsAt !== null && (endsAt <= Date.now() || endsAt > MAX_VALID_TS || Number.isNaN(new Date(endsAt).getTime()))) {
      res.status(400).json({ error: 'endsAt must be a valid future timestamp.' });
      return;
    }
    if (name === 'none') delete repo.state.siteTheme;
    else repo.state.siteTheme = { name, endsAt, setAt: Date.now() };
    log('set-theme', name, endsAt ? `until ${new Date(endsAt).toISOString()}` : 'no end');
    res.json({ ok: true, theme: repo.state.siteTheme || null });
  });

  r.post('/notices', (req, res) => {
    const b = req.body || {};
    const title = str(b.title, 80);
    if (!title) { res.status(400).json({ error: 'title is required.' }); return; }
    const startsAt = num(b.startsAt) ?? Date.now();
    const endsAt = num(b.endsAt);
    if (Math.abs(startsAt) > MAX_VALID_TS || (endsAt !== null && (endsAt <= startsAt || endsAt > MAX_VALID_TS))) {
      res.status(400).json({ error: 'startsAt and endsAt must be valid timestamps with endsAt after startsAt.' });
      return;
    }
    const notice: SiteNotice = {
      id: crypto.randomBytes(6).toString('hex'),
      title,
      body: str(b.body, 400),
      color: typeof b.color === 'string' && HEX_RE.test(b.color) ? b.color : '#c4281c',
      startsAt,
      endsAt,
      createdAt: Date.now(),
    };
    (repo.state.siteNotices ||= []).push(notice);
    log('create-banner', notice.id, title);
    res.json({ ok: true, notice });
  });

  r.delete('/notices/:id', (req, res) => {
    const list = repo.state.siteNotices || [];
    const i = list.findIndex((n) => n.id === req.params.id);
    if (i < 0) { res.status(404).json({ error: 'Notice not found.' }); return; }
    const [gone] = list.splice(i, 1);
    log('delete-banner', gone.id, gone.title);
    res.json({ ok: true });
  });

  r.get('/items', (_req, res) => {
    const owners = (kind: LiveItemKind, id: number) => Object.values(repo.state.users).filter((u) =>
      kind === 'face' ? u.ownedFaces.includes(id) : kind === 'tshirt' ? u.ownedTShirts.includes(id) : u.ownedHats.includes(id)
    ).length;
    res.json({
      items: (repo.state.liveItems || []).map((d) => {
        const kind = liveItemKind(d);
        const metaKey = `${kind}:${d.id}`;
        const salesKey = `${kind}-${d.id}`;
        return { ...d, kind, owners: owners(kind, d.id), sales: repo.state.catalogSales[salesKey] || 0, limited: repo.state.limitedMeta?.[metaKey] || null };
      }),
      builtIn: HAT_DEFS.filter((h) => h.id > 0 && h.id < LIVE_HAT_MIN_ID).map((h) => ({ id: h.id, name: h.name, currency: h.currency, price: h.price, limited: repo.state.limitedMeta?.[`hat:${h.id}`] || null })),
    });
  });

  r.put('/items', async (req, res) => {
    const def = sanitizeLiveItem(req.body);
    if (typeof def === 'string') { res.status(400).json({ error: def }); return; }
    const kind = liveItemKind(def);
    const out = await repo.withEconomyLock(() => {
      const list: LiveItemDef[] = (repo.state.liveItems ||= []);
      const taken = (id: number) => list.some((d) => liveItemKind(d) === kind && d.id === id);
      if (req.query.replace !== '1' && taken(def.id)) {
        // Without "Substituir" a clash never overwrites: move to the nearest free id above.
        let free = def.id + 1;
        while (free <= LIVE_HAT_MAX_ID && taken(free)) free++;
        if (free > LIVE_HAT_MAX_ID) {
          return { ok: false as const, status: 409, error: `No free ${kind} id above ${def.id}.` };
        }
        def.id = free;
      }
      const i = list.findIndex((d) => liveItemKind(d) === kind && d.id === def.id);
      if (i >= 0 && isLimitedItem(repo, kind, def.id) && (def.price !== list[i].price || def.currency !== list[i].currency)) {
        return { ok: false as const, status: 400, error: 'Item is already Limited: price and currency are locked.' };
      }
      if (i >= 0) list[i] = def; else list.push(def);
      registerLiveItems(list);
      bootstrapLimitedCatalog(repo.state); // mints Limited-U meta for limitedUStock items
      log(i >= 0 ? 'update-item' : 'launch-item', `${kind}:${def.id}`, def.name);
      return { ok: true as const, item: def };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, item: out.item });
  });

  r.delete('/items/:id', async (req, res) => {
    const id = Number(req.params.id);
    const rawKind = req.query.kind;
    const kind: LiveItemKind = rawKind === 'face' || rawKind === 'tshirt' ? rawKind : 'hat';
    const out = await repo.withEconomyLock(() => {
      const list = repo.state.liveItems || [];
      const i = list.findIndex((d) => liveItemKind(d) === kind && d.id === id);
      if (i < 0) return { ok: false as const, status: 404, error: 'Live item not found.' };
      const key = `${kind}:${id}`;
      const owned = Object.values(repo.state.users).some((u) =>
        kind === 'face' ? u.ownedFaces.includes(id) : kind === 'tshirt' ? u.ownedTShirts.includes(id) : u.ownedHats.includes(id)
      ) || Object.values(repo.state.limitedInstances || {}).some((x) => x.itemKey === key);
      if (owned) return { ok: false as const, status: 409, error: 'Players own this item; it cannot be deleted.' };
      const [gone] = list.splice(i, 1);
      if (repo.state.limitedMeta) delete repo.state.limitedMeta[key];
      registerLiveItems(list);
      log('delete-item', key, gone.name);
      return { ok: true as const };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true });
  });

  r.post('/items/:key/limited', async (req, res) => {
    const key = req.params.key;
    const out = await repo.withEconomyLock(() => promoteItemToLimited(repo.state, key));
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    repo.scheduleSave();
    log('make-limited', key, `${out.mintedOwners} serials minted`);
    res.json({ ok: true, meta: out.meta, mintedOwners: out.mintedOwners });
  });

  r.get('/log', (_req, res) => res.json({ log: (repo.state.adminLog || []).slice(-200).reverse() }));

  // Every successful admin mutation persists.
  app.use('/api/admin/portal', (req, res, next) => {
    const control = req.path === '/arm' || req.path === '/heartbeat' || req.path === '/closing';
    if (req.method !== 'GET' && !control) res.on('finish', () => { if (res.statusCode < 400) repo.scheduleSave(); });
    next();
  }, r);
}
