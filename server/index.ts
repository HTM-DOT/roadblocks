// Roadblocks Full-Stack Server (Express REST API + Binary WebSocket Rooms + Static SPA).
// Runs on a single PORT (process.env.PORT || 3000) with 12,000-brick Studio Place & Block Script support.

import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { RoadblocksRepository, verifyPassword } from './db';
import { WsRoomHub } from './rooms';
import {
  packBricks,
  type UserRecord,
  type UserPublicSummary,
  type PublishedPlaceRecord,
  type CustomCatalogItem,
} from './types';
import {
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  sanitizeAvatar,
} from '../src/engine/avatar';
import { ALL_BADGES, PLACE_BY_ID } from '../src/platform/places';

const PORT = Number(process.env.PORT || 3000);
const MAX_STUDIO_BRICKS = 12_000;

function extractToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const m = /(?:^|;\s*)roadblocks_session=([a-f0-9]+)/i.exec(cookie);
  return m ? m[1] : undefined;
}

function setSessionCookie(res: Response, token: string): void {
  res.setHeader('Set-Cookie', `roadblocks_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}`);
}

function clearSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', `roadblocks_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function sanitizeUserForSelf(user: UserRecord, repo: RoadblocksRepository) {
  const customPixels = user.customTShirtId
    ? repo.state.customCatalog[user.customTShirtId]?.pixels16 || null
    : null;
  return {
    id: user.id,
    username: user.username,
    isOfficial: !!user.isOfficial,
    createdAt: user.createdAt,
    tix: user.tix,
    roadbux: user.roadbux,
    bio: user.bio,
    statusBlurb: user.statusBlurb,
    avatar: user.avatar,
    customTShirtId: user.customTShirtId,
    customTShirtPixels: customPixels,
    ownedHats: user.ownedHats,
    ownedFaces: user.ownedFaces,
    ownedTShirts: user.ownedTShirts,
    ownedCustomTShirts: user.ownedCustomTShirts,
    badges: user.badges,
    favorites: user.favorites,
    votes: user.votes,
    stats: user.stats,
  };
}

function toPublicSummary(user: UserRecord, repo: RoadblocksRepository, hub: WsRoomHub): UserPublicSummary {
  const customPixels = user.customTShirtId
    ? repo.state.customCatalog[user.customTShirtId]?.pixels16 || null
    : null;
  return {
    id: user.id,
    username: user.username,
    isOfficial: !!user.isOfficial,
    createdAt: user.createdAt,
    bio: user.bio,
    statusBlurb: user.statusBlurb,
    avatar: user.avatar,
    customTShirtId: user.customTShirtId,
    customTShirtPixels: customPixels,
    badges: user.badges,
    stats: user.stats,
    presence: hub.getUserPresence(user.id),
  };
}

export async function startServer(
  port = PORT,
  options?: { host?: string; attachWs?: boolean; inlineHtml?: string }
) {
  const repo = await RoadblocksRepository.init();
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  });

  const httpServer = http.createServer(app);
  const hub = new WsRoomHub(options?.attachWs === false ? null : httpServer, repo);
  const authUser = (req: Request): UserRecord | null => repo.getUserByToken(extractToken(req));

  // Keep state synchronized across serverless isolates when backed by Postgres
  app.use('/api', async (req, res, next) => {
    if (repo.storageKind === 'postgres') {
      await repo.reloadFromBackend();
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
        const origEnd = res.end.bind(res);
        (res as any).end = (...args: any[]) => {
          void repo.flushNow();
          return origEnd(...args);
        };
      }
    }
    next();
  });

  // --- Health ---
  app.get('/api/health', async (_req, res) => {
    const servers = await hub.getPublicServersAsync();
    res.json({
      ok: true,
      platform: 'Roadblocks',
      storage: repo.storageKind,
      users: Object.keys(repo.state.users).length,
      communityPlaces: Object.keys(repo.state.places).length,
      liveServers: servers.length,
    });
  });

  // --- Auth ---
  app.post('/api/auth/signup', (req, res) => {
    try {
      const { username, password, starterPreset } = req.body || {};
      const user = repo.createUser(String(username || ''), String(password || ''), Number(starterPreset) || 0);
      const token = repo.createSession(user.id);
      setSessionCookie(res, token);
      res.status(201).json({ token, user: sanitizeUserForSelf(user, repo), dailyStipendAwarded: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    const pw = String(password || '');
    const user = repo.findUserByUsername(String(username || ''));
    if (!user) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    if (user.isOfficial) {
      const adminPw = process.env.OFFICIAL_ADMIN_PASSWORD || '';
      const a = Buffer.from(pw, 'utf8');
      const b = Buffer.from(adminPw, 'utf8');
      if (!adminPw || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }
    } else if (!verifyPassword(pw, user.salt, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    const dailyStipendAwarded = repo.claimDailyStipend(user);
    const token = repo.createSession(user.id);
    setSessionCookie(res, token);
    res.json({ token, user: sanitizeUserForSelf(user, repo), dailyStipendAwarded });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractToken(req);
    if (token) repo.deleteSession(token);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const user = authUser(req);
    if (!user) { res.json({ user: null, dailyStipendAwarded: false }); return; }
    const dailyStipendAwarded = repo.claimDailyStipend(user);
    res.json({ user: sanitizeUserForSelf(user, repo), dailyStipendAwarded });
  });

  // --- Profile & Session Results ---
  app.patch('/api/me/profile', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { bio, statusBlurb, avatar, customTShirtId } = req.body || {};
    if (typeof bio === 'string') user.bio = bio.trim().slice(0, 300);
    if (typeof statusBlurb === 'string') user.statusBlurb = statusBlurb.trim().slice(0, 140);
    if (avatar && typeof avatar === 'object') {
      const next = sanitizeAvatar(avatar);
      if (!user.ownedHats.includes(next.hat) && (HAT_DEFS[next.hat]?.costTix || 0) > 0) next.hat = user.avatar.hat;
      if (!user.ownedFaces.includes(next.face) && (FACE_DEFS[next.face]?.costTix || 0) > 0) next.face = user.avatar.face;
      if (!user.ownedTShirts.includes(next.tshirt) && (TSHIRT_DEFS[next.tshirt]?.costTix || 0) > 0) next.tshirt = user.avatar.tshirt;
      user.avatar = next;
    }
    if (customTShirtId === null) {
      user.customTShirtId = null;
    } else if (typeof customTShirtId === 'string') {
      const item = repo.state.customCatalog[customTShirtId];
      if (item && (user.ownedCustomTShirts.includes(customTShirtId) || item.creatorId === user.id || item.priceTix === 0)) {
        user.customTShirtId = customTShirtId;
        user.avatar.tshirt = 0;
      }
    }
    repo.scheduleSave();
    res.json({ user: sanitizeUserForSelf(user, repo) });
  });

  app.post('/api/me/session-result', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { placeId, deltaKos = 0, deltaWins = 0, roundsPlayed = 1, sentChat = false, obbySec } = req.body || {};
    const kos = Math.max(0, Math.min(50, Number(deltaKos) || 0));
    const wins = Math.max(0, Math.min(10, Number(deltaWins) || 0));
    const rounds = Math.max(0, Math.min(10, Number(roundsPlayed) || 0));

    const earnedTix = kos * 5 + wins * 20 + rounds * 10;
    const earnedBux = wins * 5;
    user.tix += earnedTix;
    user.roadbux += earnedBux;
    user.stats.totalKos += kos;
    user.stats.totalWins += wins;
    user.stats.roundsPlayed += rounds;

    const newBadges: string[] = [];
    const unlock = (bid: string) => {
      if (user.badges[bid]) return;
      const def = ALL_BADGES.find((b) => b.id === bid);
      if (!def) return;
      user.badges[bid] = true;
      user.tix += def.rewardTix;
      user.roadbux += def.rewardBux;
      newBadges.push(def.name);
      const n = repo.addNotification(user.id, 'badge', `Badge Unlocked: ${def.name} (+${def.rewardTix} Tix, +${def.rewardBux} R$)`);
      hub.notifyUser(user.id, n);
    };

    if (placeId === 'crossroads') unlock('crossroads_welcome');
    if (user.stats.totalKos >= 10) unlock('crossroads_bloxxer');
    if (sentChat) unlock('crossroads_social');
    if (placeId === 'sfoth' && kos >= 1) unlock('sfoth_firstko');
    if (placeId === 'sfoth' && kos >= 5) unlock('sfoth_streak');
    if (placeId === 'sfoth' && wins >= 1) unlock('sfoth_champion');
    if (placeId === 'doomspire' && wins >= 1) unlock('doom_victor');
    if (placeId === 'doomspire' && kos >= 3) unlock('doom_demo');
    if (placeId === 'disaster' && wins >= 1) unlock('dis_survivor');
    if (placeId === 'spleef' && wins >= 1) unlock('spleef_win');
    if (user.stats.totalWins >= 3) unlock('spleef_champ');
    if (placeId === 'obby' && typeof obbySec === 'number' && obbySec > 1) {
      unlock('obby_finisher');
      if (obbySec < 45) unlock('obby_speed');
      if (user.stats.obbyBestSec === null || obbySec < user.stats.obbyBestSec) {
        user.stats.obbyBestSec = +obbySec.toFixed(1);
      }
      repo.addHighScore('obby', user.username, `${obbySec.toFixed(1)}s`, obbySec, true);
    }
    if (kos > 0 && (placeId === 'crossroads' || placeId === 'sfoth')) {
      repo.addHighScore(placeId, user.username, `${kos} KOs`, kos, false);
    }
    if (wins > 0 && typeof placeId === 'string') {
      const label = placeId === 'disaster' ? `${wins} Survivals` : `${wins} Wins`;
      repo.addHighScore(placeId, user.username, label, wins, false);
    }

    repo.scheduleSave();
    res.json({ user: sanitizeUserForSelf(user, repo), earnedTix, earnedBux, newBadges });
  });

  // --- People & Profiles ---
  app.get('/api/users', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const list = Object.values(repo.state.users)
      .filter((u) => !q || u.usernameLower.includes(q))
      .map((u) => toPublicSummary(u, repo, hub))
      .sort((a, b) => {
        const rank = (s: string) => (s === 'playing' ? 2 : s === 'online' ? 1 : 0);
        return rank(b.presence.status) - rank(a.presence.status) || Number(!!b.isOfficial) - Number(!!a.isOfficial);
      });
    res.json({ users: list });
  });

  app.get('/api/users/:username', (req, res) => {
    const target = repo.findUserByUsername(req.params.username);
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    const summary = toPublicSummary(target, repo, hub);
    const createdPlaces = Object.values(repo.state.places).filter((p) => p.creatorId === target.id);
    const createdItems = Object.values(repo.state.customCatalog).filter((i) => i.creatorId === target.id);
    const frs = repo.getFriendshipsFor(target.id).filter((f) => f.status === 'accepted');
    const friends = frs
      .map((f) => repo.findUserById(f.fromUserId === target.id ? f.toUserId : f.fromUserId))
      .filter((u): u is UserRecord => !!u)
      .map((u) => toPublicSummary(u, repo, hub));
    res.json({ user: summary, createdPlaces, createdItems, friends });
  });

  // --- Friends ---
  app.get('/api/friends', (req, res) => {
    const user = authUser(req);
    if (!user) { res.json({ friends: [], incoming: [], outgoing: [] }); return; }
    const frs = repo.getFriendshipsFor(user.id);
    const friends: UserPublicSummary[] = [];
    const incoming: Array<{ requestId: string; user: UserPublicSummary }> = [];
    const outgoing: Array<{ requestId: string; user: UserPublicSummary }> = [];
    for (const f of frs) {
      const otherId = f.fromUserId === user.id ? f.toUserId : f.fromUserId;
      const other = repo.findUserById(otherId);
      if (!other) continue;
      const pub = toPublicSummary(other, repo, hub);
      if (f.status === 'accepted') friends.push(pub);
      else if (f.toUserId === user.id) incoming.push({ requestId: f.id, user: pub });
      else outgoing.push({ requestId: f.id, user: pub });
    }
    res.json({ friends, incoming, outgoing });
  });

  app.post('/api/friends/request', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const target = repo.findUserByUsername(String(req.body?.username || ''));
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    if (target.id === user.id || target.isOfficial) {
      res.status(400).json({ error: target.isOfficial ? 'Official system accounts do not accept friend requests.' : 'Cannot friend yourself.' });
      return;
    }
    const existing = repo.state.friendships.find(
      (f) => (f.fromUserId === user.id && f.toUserId === target.id) || (f.fromUserId === target.id && f.toUserId === user.id)
    );
    if (existing) { res.json({ ok: true, status: existing.status, requestId: existing.id }); return; }
    const fr = { id: 'fr-' + crypto.randomBytes(5).toString('hex'), fromUserId: user.id, toUserId: target.id, status: 'pending' as const, createdAt: Date.now() };
    repo.state.friendships.push(fr);
    const n = repo.addNotification(target.id, 'friend_request', `${user.username} sent you a Friend Request!`);
    hub.notifyUser(target.id, n);
    repo.scheduleSave();
    res.status(201).json({ ok: true, requestId: fr.id, status: 'pending' });
  });

  app.post('/api/friends/respond', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { requestId, action } = req.body || {};
    const idx = repo.state.friendships.findIndex((f) => f.id === requestId && f.toUserId === user.id);
    if (idx < 0) { res.status(404).json({ error: 'Friend request not found.' }); return; }
    const fr = repo.state.friendships[idx];
    if (action === 'accept') {
      fr.status = 'accepted';
      const n = repo.addNotification(fr.fromUserId, 'friend_accept', `${user.username} accepted your Friend Request!`);
      hub.notifyUser(fr.fromUserId, n);
    } else {
      repo.state.friendships.splice(idx, 1);
    }
    repo.scheduleSave();
    res.json({ ok: true });
  });

  // --- Feed & Notifications ---
  app.get('/api/feed', (_req, res) => res.json({ feed: repo.state.feed.slice(0, 30) }));

  app.post('/api/feed', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const text = String(req.body?.text || '').trim();
    if (!text) { res.status(400).json({ error: 'Status cannot be empty.' }); return; }
    user.statusBlurb = text.slice(0, 140);
    const post = repo.addFeedPost(user, text);
    res.status(201).json({ post });
  });

  app.get('/api/notifications', (req, res) => {
    const user = authUser(req);
    if (!user) { res.json({ notifications: [], unread: 0 }); return; }
    const list = repo.state.notifications.filter((n) => n.userId === user.id).slice(0, 30);
    res.json({ notifications: list, unread: list.filter((n) => !n.read).length });
  });

  app.post('/api/notifications/read', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    for (const n of repo.state.notifications) if (n.userId === user.id) n.read = true;
    repo.scheduleSave();
    res.json({ ok: true });
  });

  // --- Places (12,000-brick Compact Packed Storage + Scripts) ---
  app.get('/api/places', (_req, res) => {
    // Return lightweight catalog summaries (without sending 12,000 brick rows in list view!)
    const community = Object.values(repo.state.places)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => ({
        ...p,
        packedBricks: undefined,
        bricks: undefined,
      }));
    res.json({ communityPlaces: community, officialCounters: repo.state.officialCounters });
  });

  app.get('/api/places/:id', (req, res) => {
    const p = repo.state.places[req.params.id];
    if (!p) { res.status(404).json({ error: 'Place not found.' }); return; }
    res.json({ place: p });
  });

  app.post('/api/places', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to publish Places.' }); return; }
    const body = req.body || {};

    let packed = body.packedBricks && Array.isArray(body.packedBricks.rows) ? body.packedBricks : null;
    if (!packed && Array.isArray(body.bricks)) {
      packed = packBricks(body.bricks.slice(0, MAX_STUDIO_BRICKS));
    }
    if (!packed || packed.rows.length === 0) {
      res.status(400).json({ error: 'Place must contain at least 1 brick.' });
      return;
    }
    if (packed.rows.length > MAX_STUDIO_BRICKS) {
      packed.rows = packed.rows.slice(0, MAX_STUDIO_BRICKS);
    }

    const existingId = typeof body.id === 'string' && body.id.startsWith('comm-') ? body.id : null;
    const existing = existingId ? repo.state.places[existingId] : null;
    if (existing && existing.creatorId !== user.id) {
      res.status(403).json({ error: 'You can only update your own Place.' });
      return;
    }

    const id = existing ? existing.id : 'comm-' + crypto.randomBytes(5).toString('hex');
    const now = Date.now();
    const rec: PublishedPlaceRecord = {
      id,
      creatorId: user.id,
      creatorName: user.username,
      title: String(body.title || `${user.username}'s Place`).trim().slice(0, 48),
      description: String(body.description || 'Built in Roadblocks Studio.').trim().slice(0, 400),
      genre: (['Social', 'Obby', 'Fighting', 'Destruction', 'Survival'].includes(body.genre) ? body.genre : 'Social'),
      maxPlayers: Math.min(8, Math.max(2, Number(body.maxPlayers) || 8)),
      tools: Array.isArray(body.tools) ? body.tools.slice(0, 3).map(Number) : [1],
      brickCount: packed.rows.length,
      packedBricks: packed,
      scripts: Array.isArray(body.scripts) ? body.scripts.slice(0, 24) : [],
      customSfx: Array.isArray(body.customSfx) ? body.customSfx.slice(0, 32) : [],
      killPlaneY: typeof body.killPlaneY === 'number' ? body.killPlaneY : -28,
      thumbCamera: body.thumbCamera && Array.isArray(body.thumbCamera.eye)
        ? body.thumbCamera
        : { eye: [28, 18, 28], target: [0, 4, 0] },
      thumbDataUrl: typeof body.thumbDataUrl === 'string' && body.thumbDataUrl.startsWith('data:image/')
        ? body.thumbDataUrl.slice(0, 240_000)
        : (existing?.thumbDataUrl || ''),
      visits: existing?.visits || 0,
      likes: existing?.likes || 0,
      dislikes: existing?.dislikes || 0,
      favorites: existing?.favorites || 0,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    repo.upsertPlace(rec);
    repo.addFeedPost(user, `Published a new Place in Roadblocks Studio: "${rec.title}"!`);
    res.status(existing ? 200 : 201).json({ place: rec });
  });

  app.post('/api/places/:id/visit', (req, res) => {
    const pid = req.params.id;
    const comm = repo.state.places[pid];
    if (comm) comm.visits++;
    else if (PLACE_BY_ID[pid as keyof typeof PLACE_BY_ID]) {
      const c = repo.state.officialCounters[pid] || { visits: 0, likes: 0, dislikes: 0, favorites: 0 };
      c.visits++;
      repo.state.officialCounters[pid] = c;
    }
    const user = authUser(req);
    if (user) {
      user.stats.visitsByPlace[pid] = (user.stats.visitsByPlace[pid] || 0) + 1;
      user.stats.recentlyPlayed = [pid, ...user.stats.recentlyPlayed.filter((x) => x !== pid)].slice(0, 6);
    }
    repo.scheduleSave();
    res.json({ ok: true });
  });

  app.post('/api/places/:id/vote', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to vote.' }); return; }
    const pid = req.params.id;
    const vote = req.body?.vote === 'down' ? 'down' : 'up';
    const prev = user.votes[pid];
    const comm = repo.state.places[pid];
    const counter = comm || (repo.state.officialCounters[pid] ||= { visits: 0, likes: 0, dislikes: 0, favorites: 0 });
    if (prev === 'up') counter.likes = Math.max(0, counter.likes - 1);
    if (prev === 'down') counter.dislikes = Math.max(0, counter.dislikes - 1);
    if (prev === vote) delete user.votes[pid];
    else {
      user.votes[pid] = vote;
      if (vote === 'up') counter.likes++;
      else counter.dislikes++;
    }
    repo.scheduleSave();
    res.json({ ok: true, vote: user.votes[pid] || null, likes: counter.likes, dislikes: counter.dislikes });
  });

  app.post('/api/places/:id/favorite', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to favorite.' }); return; }
    const pid = req.params.id;
    const comm = repo.state.places[pid];
    const counter = comm || (repo.state.officialCounters[pid] ||= { visits: 0, likes: 0, dislikes: 0, favorites: 0 });
    const idx = user.favorites.indexOf(pid);
    let favorited = false;
    if (idx >= 0) {
      user.favorites.splice(idx, 1);
      counter.favorites = Math.max(0, counter.favorites - 1);
    } else {
      user.favorites.push(pid);
      counter.favorites++;
      favorited = true;
    }
    repo.scheduleSave();
    res.json({ ok: true, favorited, favorites: counter.favorites });
  });

  app.get('/api/places/:id/guestbook', (req, res) => {
    res.json({
      comments: repo.state.guestbook[req.params.id] || [],
      scores: repo.state.highScores[req.params.id] || [],
    });
  });

  app.post('/api/places/:id/guestbook', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to post comments.' }); return; }
    const text = String(req.body?.text || '').trim();
    if (!text) { res.status(400).json({ error: 'Comment cannot be empty.' }); return; }
    const entry = repo.addGuestbookEntry(req.params.id, user.username, user.avatar, text);
    res.status(201).json({ comment: entry });
  });

  // --- Catalog & Custom 16x16 T-Shirts ---
  app.get('/api/catalog', (_req, res) => {
    res.json({
      customItems: Object.values(repo.state.customCatalog).sort((a, b) => b.createdAt - a.createdAt),
      sales: repo.state.catalogSales,
    });
  });

  app.post('/api/catalog/tshirt', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to publish T-Shirts.' }); return; }
    const { name, description, priceTix, pixels16 } = req.body || {};
    if (!Array.isArray(pixels16) || pixels16.length !== 256) {
      res.status(400).json({ error: 'T-Shirt must be a 16x16 (256 pixel) palette array.' });
      return;
    }
    const cleanPixels = pixels16.map((v: unknown) => {
      const n = Math.floor(Number(v) || 0);
      return n >= 0 && n <= 24 ? n : 0;
    });
    const price = Math.max(0, Math.min(100, Math.floor(Number(priceTix) || 0)));
    const item: CustomCatalogItem = {
      id: 'ctsh-' + crypto.randomBytes(5).toString('hex'),
      kind: 'tshirt',
      creatorId: user.id,
      creatorName: user.username,
      name: String(name || `${user.username}'s T-Shirt`).trim().slice(0, 36),
      description: String(description || 'Custom 16x16 pixel-art T-Shirt created on Roadblocks.').trim().slice(0, 200),
      priceTix: price,
      pixels16: cleanPixels,
      sales: 0,
      createdAt: Date.now(),
    };
    repo.addCustomCatalogItem(item);
    if (!user.ownedCustomTShirts.includes(item.id)) user.ownedCustomTShirts.push(item.id);
    repo.addFeedPost(user, `Published a new T-Shirt in the Catalog: "${item.name}" (${price} Tix)!`);
    repo.scheduleSave();
    res.status(201).json({ item, user: sanitizeUserForSelf(user, repo) });
  });

  app.post('/api/catalog/buy', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to purchase items.' }); return; }
    const { kind, itemId, currency = 'tix' } = req.body || {};

    if (kind === 'hat') {
      const id = Number(itemId);
      const def = HAT_DEFS.find((h) => h.id === id);
      if (!def) { res.status(404).json({ error: 'Hat not found.' }); return; }
      if (def.buxOnly && currency !== 'bux' && !user.ownedHats.includes(id)) { res.status(400).json({ error: 'This special item can only be bought with R$ (Roadbux).' }); return; }
      if (!user.ownedHats.includes(id)) {
        const useBux = currency === 'bux' && def.costBux;
        if (useBux) {
          if (user.roadbux < def.costBux!) { res.status(400).json({ error: 'Not enough Roadbux.' }); return; }
          user.roadbux -= def.costBux!;
        } else {
          if (user.tix < def.costTix) { res.status(400).json({ error: 'Not enough Tix.' }); return; }
          user.tix -= def.costTix;
        }
        user.ownedHats.push(id);
        repo.state.catalogSales[`hat-${id}`] = (repo.state.catalogSales[`hat-${id}`] || 0) + 1;
      }
      user.avatar.hat = id;
    } else if (kind === 'face') {
      const id = Number(itemId);
      const def = FACE_DEFS.find((f) => f.id === id);
      if (!def) { res.status(404).json({ error: 'Face not found.' }); return; }
      if (!user.ownedFaces.includes(id)) {
        if (user.tix < def.costTix) { res.status(400).json({ error: 'Not enough Tix.' }); return; }
        user.tix -= def.costTix;
        user.ownedFaces.push(id);
        repo.state.catalogSales[`face-${id}`] = (repo.state.catalogSales[`face-${id}`] || 0) + 1;
      }
      user.avatar.face = id;
    } else if (kind === 'tshirt') {
      const id = Number(itemId);
      const def = TSHIRT_DEFS.find((t) => t.id === id);
      if (!def) { res.status(404).json({ error: 'T-Shirt not found.' }); return; }
      if (!user.ownedTShirts.includes(id)) {
        if (user.tix < def.costTix) { res.status(400).json({ error: 'Not enough Tix.' }); return; }
        user.tix -= def.costTix;
        user.ownedTShirts.push(id);
        repo.state.catalogSales[`tshirt-${id}`] = (repo.state.catalogSales[`tshirt-${id}`] || 0) + 1;
      }
      user.avatar.tshirt = id;
      user.customTShirtId = null;
    } else if (kind === 'bundle') {
      const def = BUNDLE_DEFS.find((b) => b.id === String(itemId));
      if (!def) { res.status(404).json({ error: 'Bundle not found.' }); return; }
      const useBux = currency === 'bux' && def.costBux;
      if (useBux) {
        if (user.roadbux < def.costBux!) { res.status(400).json({ error: 'Not enough Roadbux.' }); return; }
        user.roadbux -= def.costBux!;
      } else {
        if (user.tix < def.costTix) { res.status(400).json({ error: 'Not enough Tix.' }); return; }
        user.tix -= def.costTix;
      }
      if (!user.ownedHats.includes(def.hatId)) user.ownedHats.push(def.hatId);
      if (!user.ownedFaces.includes(def.faceId)) user.ownedFaces.push(def.faceId);
      if (!user.ownedTShirts.includes(def.tshirtId)) user.ownedTShirts.push(def.tshirtId);
      user.avatar = { ...user.avatar, ...def.colors, hat: def.hatId, face: def.faceId, tshirt: def.tshirtId };
      user.customTShirtId = null;
      repo.state.catalogSales[def.id] = (repo.state.catalogSales[def.id] || 0) + 1;
    } else if (kind === 'custom-tshirt') {
      const item = repo.state.customCatalog[String(itemId)];
      if (!item) { res.status(404).json({ error: 'Community T-Shirt not found.' }); return; }
      if (!user.ownedCustomTShirts.includes(item.id)) {
        if (user.tix < item.priceTix) { res.status(400).json({ error: 'Not enough Tix.' }); return; }
        user.tix -= item.priceTix;
        user.ownedCustomTShirts.push(item.id);
        item.sales++;
        const creator = repo.findUserById(item.creatorId);
        if (creator && creator.id !== user.id && item.priceTix > 0) {
          const payout = Math.max(1, Math.floor(item.priceTix * 0.7));
          creator.tix += payout;
          const n = repo.addNotification(creator.id, 'sale', `${user.username} bought your T-Shirt "${item.name}"! You earned +${payout} Tix (70% creator share).`);
          hub.notifyUser(creator.id, n);
        }
      }
      user.customTShirtId = item.id;
      user.avatar.tshirt = 0;
    } else {
      res.status(400).json({ error: 'Unknown item kind.' });
      return;
    }

    repo.scheduleSave();
    res.json({ ok: true, user: sanitizeUserForSelf(user, repo) });
  });

  app.get('/api/catalog/:id/comments', (req, res) => {
    res.json({ comments: repo.state.itemComments[req.params.id] || [] });
  });

  app.post('/api/catalog/:id/comments', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to comment.' }); return; }
    const text = String(req.body?.text || '').trim();
    if (!text) { res.status(400).json({ error: 'Comment cannot be empty.' }); return; }
    const comment = repo.addItemComment(req.params.id, user.username, user.avatar, text);
    res.status(201).json({ comment });
  });

  // --- Live Servers ---
  app.get('/api/servers', async (_req, res) => res.json({ servers: await hub.getPublicServersAsync() }));

  // --- Static Built Frontend (dist/) ---
  if (options?.inlineHtml) {
    const html = options.inlineHtml;
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') { next(); return; }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: 'index.html' }));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path === '/ws') { next(); return; }
        const idx = path.join(distDir, 'index.html');
        if (fs.existsSync(idx)) res.sendFile(idx);
        else res.status(404).send('Run npm run build first.');
      });
    }
  }

  const host = options?.host || '0.0.0.0';
  await new Promise<void>((resolve) => httpServer.listen(port, host, resolve));
  const addr = httpServer.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(`[Roadblocks Server] Listening on http://${host}:${boundPort} (storage=${repo.storageKind})`);
  return { httpServer, hub, repo, port: boundPort };
}

if (process.argv[1] && (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.mjs') || process.argv[1].endsWith('index.js'))) {
  startServer().catch((err) => {
    console.error('[Roadblocks Server] Fatal startup error:', err);
    process.exit(1);
  });
}
