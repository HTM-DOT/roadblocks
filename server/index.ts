// Roadblocks Full-Stack Server (Express REST API + Binary WebSocket Rooms + Static SPA).
// Runs on a single PORT (process.env.PORT || 3000) with 12,000-brick Studio Place & Block Script support.

import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { MAX_PASSWORD_LENGTH, RoadblocksRepository, hashPassword, verifyPassword } from './db';
import { WsRoomHub } from './rooms';
import { isDirectLocalRequest, registerAdminRoutes } from './admin';
import { DataStoreLimitError, InMemoryDataStore, PostgresDataStore, fitPlayerData, sanitizeDataStoreKey, sanitizeDataStoreValue } from './datastore';
import {
  MAX_STUDIO_BRICKS,
  packBricks,
  sanitizePlaceForPublicSummary,
  sanitizePlaceForPlay,
  isUserBanned,
  type UserRecord,
  type UserPublicSummary,
  type JointDef,
  type PlaceTeamDef,
  type PublishedPlaceRecord,
  type CustomCatalogItem,
  type SavedOutfitRecord,
} from './types';
import {
  DAILY_QUEST_DEFS,
  MAX_SAVED_OUTFITS,
  advanceDailyQuests,
  ensureDailyEconomyState,
  todayUtcStr,
} from '../src/platform/quests';
import {
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  sanitizeAvatar,
  isItemFree,
  formatItemPrice,
  getOfficialItemDef,
  shirtRes,
} from '../src/engine/avatar';
import { computeRap } from '../src/platform/economy';
import {
  finalizeDueLimiteds,
  buyOfficialCatalogItem,
  listInstanceForResale,
  cancelResaleListing,
  buyResaleInstance,
  createTradeOffer,
  respondToTrade,
  expireTrades,
  promoteItemToLimited,
  listPlaceGamepasses,
  createPlaceGamepass,
  updatePlaceGamepass,
  deletePlaceGamepass,
  buyPlaceGamepass,
  applySessionRewards,
  applyCurrencyExchange,
  recordCreatorPlaceVisit,
} from './economy';
import { ALL_BADGES, PLACE_BY_ID, PLACES, type PlaceId } from '../src/platform/places';
import { getOfficialPlaceRecord } from '../src/platform/officialPlaces';
import { sanitizeCustomSfxList } from '../src/engine/audio/sfxAsset';
import { sanitizeGui } from '../src/engine/gui';
import { sanitizeAnimations } from '../src/engine/charLook';

const PORT = Number(process.env.PORT || 3000);

function extractToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const m = /(?:^|;\s*)roadblocks_session=([a-f0-9]+)/i.exec(cookie);
  return m ? m[1] : undefined;
}

const hasOwn = <T extends object>(obj: T | null | undefined, key: string): boolean =>
  Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);

const getOwn = <T>(obj: Record<string, T> | null | undefined, key: string): T | undefined =>
  hasOwn(obj, key) ? obj![key] : undefined;

const RESERVED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PLACES_PER_USER = 25;
const MAX_PLACES_GLOBAL = 1000;
const DUMMY_PASSWORD_HASH = hashPassword('roadblocks-dummy-timing-guard');

function parsePagination(query: Request['query'], defaultLimit = 50, maxLimit = 100): { limit: number; offset: number } {
  const rawLimit = Number(query.limit);
  const rawOffset = Number(query.offset);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(maxLimit, Math.max(1, Math.trunc(rawLimit))) : defaultLimit;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;
  return { limit, offset };
}

function isHttpsRequest(req: Request, trustProxy: boolean): boolean {
  if (req.secure) return true;
  if (!trustProxy) return false;
  const xfp = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(xfp) ? xfp[0] : String(xfp || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string, trustProxy: boolean): void {
  const secureAttr = isHttpsRequest(req, trustProxy) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `roadblocks_session=${token}; Path=/; HttpOnly; SameSite=Lax${secureAttr}; Max-Age=${30 * 86400}`);
}

function clearSessionCookie(req: Request, res: Response, trustProxy: boolean): void {
  const secureAttr = isHttpsRequest(req, trustProxy) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `roadblocks_session=; Path=/; HttpOnly; SameSite=Lax${secureAttr}; Max-Age=0`);
}

function sanitizeUserForSelf(user: UserRecord, repo: RoadblocksRepository) {
  const customPixels = user.customTShirtId
    ? repo.state.customCatalog[user.customTShirtId]?.pixels16 || null
    : null;
  const dailyQuests = repo.ensureUserQuests(user);
  const { unread: unreadMessages } = repo.getMessagesFor(user.id);
  const dailyEconomy = ensureDailyEconomyState(
    user.dailyEconomy,
    todayUtcStr(),
    user.lastActivePlayDate === undefined ? user.lastLoginDate : undefined
  );
  return {
    id: user.id,
    username: user.username,
    isOfficial: !!user.isOfficial,
    createdAt: user.createdAt,
    loginStreak: typeof user.loginStreak === 'number' && Number.isFinite(user.loginStreak) && user.loginStreak >= 0 ? user.loginStreak : 0,
    dailyQuests,
    dailyEconomy,
    savedOutfits: user.savedOutfits || [],
    unreadMessages,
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
    ownedGamepasses: Array.isArray(user.ownedGamepasses) ? user.ownedGamepasses : [],
    limitedInstances: Object.values(repo.state.limitedInstances || {}).filter((i) => i.ownerId === user.id),
    badges: user.badges,
    favorites: user.favorites,
    votes: user.votes,
    stats: user.stats,
    blockedUsers: Array.isArray(user.blockedUsers) ? [...user.blockedUsers] : [],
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
  options?: {
    host?: string;
    attachWs?: boolean;
    requireVerifiedSession?: boolean;
    trustProxy?: boolean;
    inlineHtml?: string;
    disableRateLimit?: boolean;
    repo?: RoadblocksRepository;
  }
) {
  const repo = options?.repo ?? await RoadblocksRepository.init();
  const app = express();
  const largeJsonParser = express.json({ limit: '16mb' });
  const defaultJsonParser = express.json({ limit: '512kb' });
  app.use((req, res, next) => {
    const p = req.path;
    if (
      p === '/api/places' ||
      p.startsWith('/api/places/') ||
      p === '/api/catalog/tshirt' ||
      p.startsWith('/api/admin/')
    ) {
      largeJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });

  const defaultAllowedOrigins = new Set<string>([
    'https://htm-dot.github.io',
  ]);
  for (const o of (process.env.ALLOWED_ORIGINS || '').split(',')) {
    const clean = o.trim().toLowerCase().replace(/\/$/, '');
    if (clean) defaultAllowedOrigins.add(clean);
  }

  const isAllowedOrigin = (origin: string | undefined): boolean => {
    if (!origin) return false;
    try {
      const u = new URL(origin);
      const h = u.hostname.toLowerCase();
      if (defaultAllowedOrigins.has(u.origin.toLowerCase())) return true;
      if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
      if (process.env.ALLOW_TRYCLOUDFLARE === '1' && h.endsWith('.trycloudflare.com')) return true;
      return false;
    } catch {
      return false;
    }
  };

  const trustProxy = process.env.TRUST_PROXY === '1' || !!options?.trustProxy;
  if (trustProxy) {
    app.set('trust proxy', 1);
  }

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  });

  // Non-spoofable sliding-window rate limiter keyed by remote IP + authenticated userId (or IP-only for auth)
  const MAX_RATE_BUCKETS = 8000;
  const rateBuckets = new Map<string, { count: number; resetAt: number; maxReq: number }>();
  let lastRateSweepAt = 0;
  const evictRateBuckets = (now: number) => {
    for (const [k, b] of rateBuckets) {
      if (b.resetAt <= now) rateBuckets.delete(k);
    }
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      // First pass: evict oldest non-saturated buckets so active rate-limited abusers cannot be flushed out
      for (const [k, b] of rateBuckets) {
        if (b.count < b.maxReq) {
          rateBuckets.delete(k);
          if (rateBuckets.size < MAX_RATE_BUCKETS) return;
        }
      }
      // Second pass: if all buckets are saturated, evict oldest
      for (const k of rateBuckets.keys()) {
        rateBuckets.delete(k);
        if (rateBuckets.size < MAX_RATE_BUCKETS) return;
      }
    }
  };
  const rateLimit = (group: string, maxReq: number, windowMs: number, opts?: { keyByIpOnly?: boolean }) => {
    return (req: Request, res: Response, next: () => void) => {
      if (options?.disableRateLimit) { next(); return; }
      const now = Date.now();
      if (rateBuckets.size > 4000 && now - lastRateSweepAt >= 30_000) {
        lastRateSweepAt = now;
        evictRateBuckets(now);
      }
      const ip = (trustProxy ? req.ip : req.socket.remoteAddress) || 'local';
      const u = opts?.keyByIpOnly ? null : repo.getUserByToken(extractToken(req));
      const key = u ? `${group}:u:${u.id}` : `${group}:ip:${ip}`;
      const cur = rateBuckets.get(key);
      if (!cur || cur.resetAt <= now) {
        rateBuckets.delete(key);
        if (rateBuckets.size >= MAX_RATE_BUCKETS) {
          evictRateBuckets(now);
        }
        rateBuckets.set(key, { count: 1, resetAt: now + windowMs, maxReq });
        next();
        return;
      }
      if (cur.count >= maxReq) {
        res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
        return;
      }
      cur.count++;
      next();
    };
  };

  const httpServer = http.createServer(app);
  const pg = await repo.getPgPool().catch(() => null);
  // Without Postgres the in-memory store is file-backed beside the repo data file, so player data and worlds survive restarts.
  const datastoreFile = process.env.ROADBLOCKS_DATASTORE_PATH || path.resolve(process.cwd(), 'data', 'roadblocks-datastore.json');
  const datastore = pg ? new PostgresDataStore(pg) : new InMemoryDataStore(datastoreFile);
  console.log(pg ? '[datastore] using Postgres' : `[datastore] using file-backed in-memory store: ${datastoreFile}`);
  const hub = new WsRoomHub(options?.attachWs === false ? null : httpServer, repo, { datastore });
  const authUser = (req: Request): UserRecord | null => repo.getUserByToken(extractToken(req));

  // Keep state synchronized across serverless isolates when backed by Postgres (serialized mutations).
  // In single-instance persistent hosting (ROADBLOCKS_SINGLE_INSTANCE=1), in-memory state is authoritative
  // and we skip redundant per-request full reloads while still flushing mutations to Postgres.
  app.use('/api', async (req, res, next) => {
    if (repo.storageKind !== 'postgres' || repo.isSingleInstance()) { next(); return; }
    const isMutatingGet =
      req.method === 'GET' &&
      (req.path === '/auth/me' ||
        req.path === '/catalog' ||
        /^\/users\/[^/]+\/limiteds$/.test(req.path));
    const isMut = (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') || isMutatingGet;
    if (!isMut) {
      await repo.reloadFromBackend();
      next();
      return;
    }
    const release = await repo.acquireMutationLock();
    let released = false;
    let endIntercepted = false;
    let reloading = true;
    let abortedDuringReload = false;
    let clientAborted = false;
    let pgTx: Awaited<ReturnType<typeof repo.beginPgStateLock>> = null;
    const releaseOnce = async (mode: 'commit' | 'rollback' = 'rollback') => {
      if (released) return;
      released = true;
      const tx = pgTx;
      pgTx = null;
      try {
        if (tx) {
          if (mode === 'commit') await tx.commit();
          else await tx.rollback();
        }
      } catch (err) {
        if (mode === 'commit' && tx) await tx.rollback();
        throw err;
      } finally {
        release();
      }
    };
    res.once('close', () => {
      if (reloading) {
        abortedDuringReload = true;
        return;
      }
      if (!endIntercepted) {
        // Do NOT release mutationQueue or roll back pgTx while the async route handler is still running.
        // Mark aborted so res.end rolls back cleanly once the handler completes.
        clientAborted = true;
      }
    });

    await repo.runWithMutationLockContext(async () => {
      try {
        pgTx = await repo.beginPgStateLock();
        await repo.reloadFromBackend({ throwOnError: true });
      } catch (err) {
        reloading = false;
        await releaseOnce('rollback').catch(() => {});
        next(err);
        return;
      }
      reloading = false;
      if (abortedDuringReload) {
        await releaseOnce('rollback').catch(() => {});
        return;
      }

      const preRequestSnap = repo.takeStateSnapshot();

      // Intercept res.end so Postgres COMMIT completes before the HTTP response is sent to the client.
      const origEnd = res.end.bind(res);
      res.end = ((...args: unknown[]) => {
        if (endIntercepted) {
          return (origEnd as (...a: unknown[]) => Response)(...args);
        }
        endIntercepted = true;
        if (clientAborted || res.statusCode >= 400) {
          repo.restoreStateSnapshot(preRequestSnap);
          releaseOnce('rollback').then(
            () => { (origEnd as (...a: unknown[]) => Response)(...args); },
            () => { (origEnd as (...a: unknown[]) => Response)(...args); }
          );
          return res;
        }
        if (!repo.isDirty()) {
          releaseOnce('commit').then(
            () => { (origEnd as (...a: unknown[]) => Response)(...args); },
            () => { (origEnd as (...a: unknown[]) => Response)(...args); }
          );
          return res;
        }
        repo.flushNow()
          .then(() => releaseOnce('commit'))
          .then(
            () => {
              (origEnd as (...a: unknown[]) => Response)(...args);
            },
            (err) => {
              console.error('[RoadblocksDB] flush failed before response:', (err as Error).message);
              repo.restoreStateSnapshot(preRequestSnap);
              releaseOnce('rollback').catch(() => {}).finally(() => {
                if (!res.headersSent) {
                  res.statusCode = 500;
                  const body = JSON.stringify({ error: 'Database persistence failed. Please try again.' });
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.setHeader('Content-Length', Buffer.byteLength(body));
                  (origEnd as (chunk: string, enc: BufferEncoding) => Response)(body, 'utf8');
                } else {
                  (origEnd as (...a: unknown[]) => Response)(...args);
                }
              });
            }
          );
        return res;
      }) as typeof res.end;

      next();
    });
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
      ...hub.getTransportStats(),
    });
  });

  // --- Auth ---
  app.post('/api/auth/signup', rateLimit('auth', 15, 60_000, { keyByIpOnly: true }), (req, res) => {
    try {
      const { username, password, starterPreset } = req.body || {};
      const user = repo.createUser(String(username || ''), String(password || ''), Number(starterPreset) || 0);
      const token = repo.createSession(user.id);
      setSessionCookie(req, res, token, trustProxy);
      res.status(201).json({ token, user: sanitizeUserForSelf(user, repo), dailyStipendAwarded: false });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/login', rateLimit('auth', 25, 60_000, { keyByIpOnly: true }), (req, res) => {
    const { username, password } = req.body || {};
    const pw = String(password || '');
    if (pw.length > MAX_PASSWORD_LENGTH) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    const user = repo.findUserByUsername(String(username || ''));
    if (!user) {
      verifyPassword(pw, DUMMY_PASSWORD_HASH.salt, DUMMY_PASSWORD_HASH.hash);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    if (user.isOfficial) {
      const adminPw = process.env.OFFICIAL_ADMIN_PASSWORD || '';
      const a = Buffer.from(pw, 'utf8');
      const b = Buffer.from(adminPw, 'utf8');
      if (!adminPw || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        verifyPassword(pw, DUMMY_PASSWORD_HASH.salt, DUMMY_PASSWORD_HASH.hash);
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }
    } else if (!verifyPassword(pw, user.salt, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    if (isUserBanned(user)) {
      const until = user.ban!.until ? ` until ${new Date(user.ban!.until).toUTCString()}` : ' permanently';
      res.status(403).json({ error: `This account is banned${until}. Reason: ${user.ban!.reason}`, ban: user.ban });
      return;
    }
    const dailyStipendAwarded = repo.claimDailyStipend(user);
    const token = repo.createSession(user.id);
    setSessionCookie(req, res, token, trustProxy);
    res.json({ token, user: sanitizeUserForSelf(user, repo), dailyStipendAwarded });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractToken(req);
    if (token) repo.deleteSession(token);
    clearSessionCookie(req, res, trustProxy);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    if (finalizeDueLimiteds(repo.state)) repo.scheduleSave();
    const user = authUser(req);
    if (!user) { res.json({ user: null, dailyStipendAwarded: false }); return; }
    const dailyStipendAwarded = repo.claimDailyStipend(user);
    res.json({ user: sanitizeUserForSelf(user, repo), dailyStipendAwarded });
  });

  app.post('/api/auth/password', rateLimit('auth', 10, 60_000), (req, res) => {
    const token = extractToken(req);
    const user = repo.getUserByToken(token);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { currentPassword, newPassword, revokeOtherSessions } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: 'Current password and new password are required.' });
      return;
    }
    const out = repo.changeUserPassword(
      user,
      currentPassword,
      newPassword,
      token,
      revokeOtherSessions === true
    );
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, revokedSessions: out.revokedSessions });
  });

  // --- Profile & Session Results ---
  app.patch('/api/me/profile', rateLimit('profile', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { bio, statusBlurb, avatar, customTShirtId } = req.body || {};
    if (typeof bio === 'string') user.bio = bio.trim().slice(0, 300);
    if (typeof statusBlurb === 'string') user.statusBlurb = statusBlurb.trim().slice(0, 140);
    if (avatar && typeof avatar === 'object') {
      const next = sanitizeAvatar(avatar);
      const hatDef = HAT_DEFS.find((h) => h.id === next.hat);
      const faceDef = FACE_DEFS.find((f) => f.id === next.face);
      const tshirtDef = TSHIRT_DEFS.find((t) => t.id === next.tshirt);
      if (!hatDef || (!user.ownedHats.includes(next.hat) && !isItemFree(hatDef))) next.hat = user.avatar.hat;
      if (!faceDef || (!user.ownedFaces.includes(next.face) && !isItemFree(faceDef))) next.face = user.avatar.face;
      if (!tshirtDef || (!user.ownedTShirts.includes(next.tshirt) && !isItemFree(tshirtDef))) next.tshirt = user.avatar.tshirt;
      user.avatar = next;
    }
    if (customTShirtId === null) {
      user.customTShirtId = null;
    } else if (typeof customTShirtId === 'string') {
      const item = getOwn(repo.state.customCatalog, customTShirtId);
      if (item && (user.ownedCustomTShirts.includes(customTShirtId) || item.creatorId === user.id || item.priceTix === 0)) {
        user.customTShirtId = customTShirtId;
        user.avatar.tshirt = 0;
      }
    }
    repo.scheduleSave();
    res.json({ user: sanitizeUserForSelf(user, repo) });
  });

  const lastSessionSubmit = new Map<string, number>();

  app.post('/api/me/session-result', rateLimit('session', 4, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const nowMs = Date.now();
    const prevSubmit = lastSessionSubmit.get(auth.id) || 0;
    if (!options?.disableRateLimit && nowMs - prevSubmit < 12_000) {
      res.status(429).json({ error: 'Session results can only be submitted once every 12 seconds.' });
      return;
    }
    if (lastSessionSubmit.size > 256) {
      for (const [uid, ts] of lastSessionSubmit.entries()) {
        if (nowMs - ts > 60_000) lastSessionSubmit.delete(uid);
      }
    }
    const { placeId, deltaKos = 0, deltaWins = 0, roundsPlayed = 0, sentChat = false, obbySec } = req.body || {};
    const pid = String(placeId || '').trim();
    const isOfficialPlace = hasOwn(PLACE_BY_ID, pid);
    if (!pid || (!isOfficialPlace && !hasOwn(repo.state.places, pid))) {
      res.status(404).json({ error: 'Place not found.' });
      return;
    }

    const requireVerifiedSession = options?.requireVerifiedSession ?? (options?.attachWs !== false);

    let out:
      | { ok: false; status: number; error: string }
      | {
          ok: true;
          userId: string;
          user: ReturnType<typeof sanitizeUserForSelf>;
          earnedTix: number;
          earnedBux: number;
          newBadges: string[];
          streakBonus: Extract<ReturnType<typeof applySessionRewards>, { ok: true }>['streakBonus'];
          pendingNotifs: Array<ReturnType<RoadblocksRepository['addNotification']>>;
        };
    try {
      out = await repo.withEconomyLock(async () => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };

      let kos: number;
      let wins: number;
      let rounds: number;
      let effectiveObbySec: number | undefined;
      let effectiveSentChat: boolean;
      let consumedVerified: Awaited<ReturnType<typeof hub.consumeVerifiedSessionAsync>> = null;

      if (requireVerifiedSession) {
        consumedVerified = await hub.consumeVerifiedSessionAsync(auth.id, pid);
        if (!consumedVerified) {
          return { ok: false as const, status: 403, error: 'No verified game session found for this place.' };
        }
        kos = Math.max(0, Math.min(12, Math.floor(consumedVerified.kos)));
        wins = Math.max(0, Math.min(2, Math.floor(consumedVerified.wins)));
        rounds = Math.max(0, Math.min(2, Math.floor(consumedVerified.rounds)));
        effectiveSentChat = consumedVerified.sentChat;
        effectiveObbySec = consumedVerified.obbyBestSec ?? undefined;
      } else {
        kos = Math.max(0, Math.min(12, Math.floor(Number(deltaKos) || 0)));
        wins = Math.max(0, Math.min(2, Math.floor(Number(deltaWins) || 0)));
        rounds = Math.max(0, Math.min(2, Math.floor(Number(roundsPlayed) || 0)));
        effectiveSentChat = sentChat === true;
        effectiveObbySec = typeof obbySec === 'number' ? obbySec : undefined;
      }

      try {
        const reward = applySessionRewards(user, { placeId: pid, kos, wins, obbySec: effectiveObbySec }, nowMs);
        if (!reward.ok) {
          if (consumedVerified) await hub.restoreVerifiedSessionAsync(auth.id, consumedVerified);
          return { ok: false as const, status: reward.status, error: reward.error };
        }

      const isObby = pid === 'obby';
      const effectiveKos = isObby ? 0 : kos;
      const effectiveWins = isObby ? 0 : wins;

      user.stats.totalKos += effectiveKos;
      user.stats.totalWins += effectiveWins;
      user.stats.roundsPlayed += rounds;
      user.dailyQuests = advanceDailyQuests(user.dailyQuests, { rounds, kos: effectiveKos, wins: effectiveWins });

      const newBadges: string[] = [];
      const pendingNotifs: Array<ReturnType<RoadblocksRepository['addNotification']>> = [];
      const unlock = (bid: string) => {
        if (user.badges[bid]) return;
        const def = ALL_BADGES.find((b) => b.id === bid);
        if (!def) return;
        user.badges[bid] = true;
        user.tix += def.rewardTix;
        user.roadbux += def.rewardBux;
        newBadges.push(def.name);
        pendingNotifs.push(
          repo.addNotification(user.id, 'badge', `Badge Unlocked: ${def.name} (+${def.rewardTix} Tix, +${def.rewardBux} R$)`)
        );
      };

      if (pid === 'crossroads') unlock('crossroads_welcome');
      if (user.stats.totalKos >= 10) unlock('crossroads_bloxxer');
      if (effectiveSentChat) unlock('crossroads_social');
      if (pid === 'sfoth' && effectiveKos >= 1) unlock('sfoth_firstko');
      if (pid === 'sfoth' && effectiveKos >= 5) unlock('sfoth_streak');
      if (pid === 'sfoth' && effectiveWins >= 1) unlock('sfoth_champion');
      if (pid === 'doomspire' && effectiveWins >= 1) unlock('doom_victor');
      if (pid === 'doomspire' && effectiveKos >= 3) unlock('doom_demo');
      if (pid === 'disaster' && effectiveWins >= 1) unlock('dis_survivor');
      if (pid === 'spleef' && effectiveWins >= 1) unlock('spleef_win');
      if (user.stats.totalWins >= 3) unlock('spleef_champ');
      if (reward.obbyFinished && typeof effectiveObbySec === 'number') {
        unlock('obby_finisher');
        if (effectiveObbySec < 45) unlock('obby_speed');
        if (user.stats.obbyBestSec === null || effectiveObbySec < user.stats.obbyBestSec) {
          user.stats.obbyBestSec = +effectiveObbySec.toFixed(1);
        }
        repo.addHighScore('obby', user.username, `${effectiveObbySec.toFixed(1)}s`, effectiveObbySec, true);
      }
      if (effectiveKos > 0 && (pid === 'crossroads' || pid === 'sfoth')) {
        repo.addHighScore(pid, user.username, `${effectiveKos} KOs`, effectiveKos, false);
      }
      if (effectiveWins > 0 && pid) {
        const label = pid === 'disaster' ? `${effectiveWins} Survivals` : `${effectiveWins} Wins`;
        repo.addHighScore(pid, user.username, label, effectiveWins, false);
      }

      if (reward.streakBonus?.awarded) {
        const sb = reward.streakBonus;
        pendingNotifs.push(
          repo.addNotification(
            user.id,
            'stipend',
            `Day ${sb.streak} Active Play Bonus: +${sb.bonusTix} Tix, +${sb.bonusBux} R$`,
            undefined,
            '#/home'
          )
        );
      }

        return {
          ok: true as const,
          userId: user.id,
          user: sanitizeUserForSelf(user, repo),
          earnedTix: reward.earnedTix,
          earnedBux: reward.earnedBux,
          newBadges,
          streakBonus: reward.streakBonus,
          pendingNotifs,
        };
      } catch (err) {
        if (consumedVerified) {
          await hub.restoreVerifiedSessionAsync(auth.id, consumedVerified).catch(() => {});
        }
        throw err;
      }
    });
    } catch (err) {
      console.error('[session-result] failed inside economy lock:', err);
      res.status(500).json({ error: 'Could not record session result.' });
      return;
    }

    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    lastSessionSubmit.set(auth.id, nowMs);
    for (const n of out.pendingNotifs) hub.notifyUser(out.userId, n);
    res.json({
      user: out.user,
      earnedTix: out.earnedTix,
      earnedBux: out.earnedBux,
      newBadges: out.newBadges,
      streakBonus: out.streakBonus,
    });
  });

  // --- People & Profiles ---
  app.get('/api/users', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const { limit, offset } = parsePagination(req.query);
    const list = Object.values(repo.state.users)
      .filter((u) => !q || u.usernameLower.includes(q))
      .map((u) => toPublicSummary(u, repo, hub))
      .sort((a, b) => {
        const rank = (s: string) => (s === 'playing' ? 2 : s === 'online' ? 1 : 0);
        return rank(b.presence.status) - rank(a.presence.status) || Number(!!b.isOfficial) - Number(!!a.isOfficial);
      });
    const page = list.slice(offset, offset + limit);
    res.json({ users: page, total: list.length, limit, offset, hasMore: offset + limit < list.length });
  });

  app.get('/api/users/:username', (req, res) => {
    const target = repo.findUserByUsername(req.params.username);
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    const summary = toPublicSummary(target, repo, hub);
    const createdPlaces = Object.values(repo.state.places)
      .filter((p) => p.creatorId === target.id)
      .map((p) => sanitizePlaceForPublicSummary(p));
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
    const blockedSet = new Set(Array.isArray(user.blockedUsers) ? user.blockedUsers : []);
    for (const f of frs) {
      const otherId = f.fromUserId === user.id ? f.toUserId : f.fromUserId;
      const other = repo.findUserById(otherId);
      if (!other) continue;
      if (f.status === 'pending' && f.toUserId === user.id && blockedSet.has(otherId)) continue;
      const pub = toPublicSummary(other, repo, hub);
      if (f.status === 'accepted') friends.push(pub);
      else if (f.toUserId === user.id) incoming.push({ requestId: f.id, user: pub });
      else outgoing.push({ requestId: f.id, user: pub });
    }
    res.json({ friends, incoming, outgoing });
  });

  app.post('/api/friends/request', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const target = repo.findUserByUsername(String(req.body?.username || ''));
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    if (target.id === user.id || target.isOfficial) {
      res.status(400).json({ error: target.isOfficial ? 'Official system accounts do not accept friend requests.' : 'Cannot friend yourself.' });
      return;
    }
    if (repo.isBlockedBetween(user, target)) {
      res.status(403).json({ error: 'Cannot send a friend request to this user.' });
      return;
    }
    const existing = repo.state.friendships.find(
      (f) => (f.fromUserId === user.id && f.toUserId === target.id) || (f.fromUserId === target.id && f.toUserId === user.id)
    );
    if (existing) { res.json({ ok: true, status: existing.status, requestId: existing.id }); return; }
    const fr = { id: 'fr-' + crypto.randomBytes(5).toString('hex'), fromUserId: user.id, toUserId: target.id, status: 'pending' as const, createdAt: Date.now() };
    repo.state.friendships.push(fr);
    const n = repo.addNotification(target.id, 'friend_request', `${user.username} sent you a Friend Request!`, user.username, '#/people');
    hub.notifyUser(target.id, n);
    repo.scheduleSave();
    res.status(201).json({ ok: true, requestId: fr.id, status: 'pending' });
  });

  app.post('/api/friends/respond', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { requestId, action } = req.body || {};
    const idx = repo.state.friendships.findIndex((f) => f.id === requestId && f.toUserId === user.id && f.status === 'pending');
    if (idx < 0) { res.status(404).json({ error: 'Friend request not found.' }); return; }
    const fr = repo.state.friendships[idx];
    if (action === 'accept') {
      const sender = repo.findUserById(fr.fromUserId);
      if (repo.isBlockedBetween(user, sender)) {
        repo.state.friendships.splice(idx, 1);
        repo.scheduleSave();
        res.status(403).json({ error: 'Cannot accept friend request from a blocked user.' });
        return;
      }
      fr.status = 'accepted';
      const n = repo.addNotification(fr.fromUserId, 'friend_accept', `${user.username} accepted your Friend Request!`, user.username, `#/user/${encodeURIComponent(user.username)}`);
      hub.notifyUser(fr.fromUserId, n);
    } else {
      repo.state.friendships.splice(idx, 1);
    }
    repo.scheduleSave();
    res.json({ ok: true });
  });

  app.delete('/api/friends/requests/:targetUserId', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const targetParam = String(req.params.targetUserId || '').trim();
    if (!targetParam) { res.status(400).json({ error: 'Invalid target user ID.' }); return; }
    const cancelled = repo.cancelOutgoingFriendRequest(user.id, targetParam);
    if (!cancelled) { res.status(404).json({ error: 'Outgoing friend request not found.' }); return; }
    res.json({ ok: true });
  });

  // --- Blocked Users ---
  app.get('/api/me/blocked', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const ids = Array.isArray(user.blockedUsers) ? user.blockedUsers : [];
    const blockedUsers = ids
      .map((id) => repo.findUserById(id))
      .filter((u): u is UserRecord => !!u)
      .map((u) => toPublicSummary(u, repo, hub));
    res.json({ blockedUsers, blockedUserIds: [...ids] });
  });

  app.post('/api/me/blocked', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const rawUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const target = (rawUserId ? (repo.findUserById(rawUserId) ?? repo.findUserByUsername(rawUserId)) : undefined) ?? repo.findUserByUsername(rawUsername);
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    if (target.id === user.id || target.isOfficial) {
      res.status(400).json({ error: target.isOfficial ? 'Cannot block official system accounts.' : 'Cannot block yourself.' });
      return;
    }
    const out = repo.blockUser(user, target.id);
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, blockedUserIds: out.blockedUsers, user: sanitizeUserForSelf(user, repo) });
  });

  app.delete('/api/me/blocked/:target', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const rawTarget = String(req.params.target || '').trim();
    if (!rawTarget) { res.status(400).json({ error: 'Invalid user.' }); return; }
    const resolved = repo.findUserById(rawTarget) ?? repo.findUserByUsername(rawTarget);
    const targetId = resolved ? resolved.id : rawTarget;
    const blockedUserIds = repo.unblockUser(user, targetId);
    res.json({ ok: true, blockedUserIds, user: sanitizeUserForSelf(user, repo) });
  });

  // --- Feed & Notifications ---
  app.get('/api/feed', (_req, res) => res.json({ feed: repo.state.feed.slice(0, 30) }));

  app.post('/api/feed', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const text = String(req.body?.text || '').trim();
    if (!text) { res.status(400).json({ error: 'Status cannot be empty.' }); return; }
    user.statusBlurb = text.slice(0, 140);
    const post = repo.addFeedPost(user, text);
    res.status(201).json({ post });
  });

  app.delete('/api/feed/:postId', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = repo.deleteFeedPost(req.params.postId, user);
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true });
  });

  app.get('/api/notifications', (req, res) => {
    const user = authUser(req);
    if (!user) { res.json({ notifications: [], unread: 0 }); return; }
    const list = repo.state.notifications.filter((n) => n.userId === user.id).slice(0, 30);
    res.json({ notifications: list, unread: list.filter((n) => !n.read).length });
  });

  app.post('/api/notifications/read', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    for (const n of repo.state.notifications) if (n.userId === user.id) n.read = true;
    repo.scheduleSave();
    res.json({ ok: true });
  });

  // --- Places (12,000-brick Compact Packed Storage + Scripts) ---
  app.get('/api/places', (req, res) => {
    // Return lightweight catalog summaries (without sending 12,000 brick rows in list view!)
    const { limit, offset } = parsePagination(req.query);
    const allCommunity = Object.values(repo.state.places)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => sanitizePlaceForPublicSummary(p));
    const page = allCommunity.slice(offset, offset + limit);
    res.json({
      communityPlaces: page,
      officialCounters: repo.state.officialCounters,
      total: allCommunity.length,
      limit,
      offset,
      hasMore: offset + limit < allCommunity.length,
    });
  });

  app.get('/api/places/:id', (req, res) => {
    const id = req.params.id;
    let p = getOwn(repo.state.places, id);
    if (!p) {
      const official = hasOwn(PLACE_BY_ID, id) ? getOfficialPlaceRecord(id as PlaceId) : undefined;
      if (official) {
        const c = getOwn(repo.state.officialCounters, id) || { visits: 0, likes: 0, dislikes: 0, favorites: 0 };
        p = { ...official, visits: c.visits, likes: c.likes, dislikes: c.dislikes, favorites: c.favorites };
      }
    }
    if (!p) { res.status(404).json({ error: 'Place not found.' }); return; }
    const user = authUser(req);
    res.json({ place: sanitizePlaceForPlay(p, user?.id, !!user?.isOfficial) });
  });

  app.post('/api/places', rateLimit('publish', 15, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to publish Places.' }); return; }
    const body = req.body || {};

    let packed = body.packedBricks && Array.isArray(body.packedBricks.rows) ? body.packedBricks : null;
    if (packed) {
      const cleanTags = Array.isArray(packed.tags)
        ? packed.tags.slice(0, 1024).map((t: unknown) => String(t || '').trim().slice(0, 32))
        : [];
      const cleanPrompts = Array.isArray(packed.prompts)
        ? packed.prompts.slice(0, 1024).map((p: unknown) => String(p || '').trim().slice(0, 48))
        : undefined;
      const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      const cleanRows = packed.rows
        .slice(0, MAX_STUDIO_BRICKS)
        .filter((r: unknown): r is number[] =>
          Array.isArray(r) &&
          r.length >= 16 && r.length <= 19 &&
          r.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
          r[3] > 0 && r[4] > 0 && r[5] > 0
        )
        .map((r: number[]) => {
          const row = r.slice(0, 19);
          row[0] = clampNum(row[0], -4096, 4096);
          row[1] = clampNum(row[1], -4096, 4096);
          row[2] = clampNum(row[2], -4096, 4096);
          row[3] = clampNum(row[3], 0.05, 1024);
          row[4] = clampNum(row[4], 0.05, 1024);
          row[5] = clampNum(row[5], 0.05, 1024);
          row[6] = clampNum(Math.trunc(row[6]), 0, 63);
          row[7] = clampNum(Math.trunc(row[7]), 0, 31);
          row[8] = row[8] | 0;
          row[9] = clampNum(row[9], 0, 1);
          row[10] = clampNum(Math.trunc(row[10]), -10000, 10000);
          row[11] = clampNum(Math.trunc(row[11]), 0, 7);
          row[12] = clampNum(row[12], -512, 512);
          row[13] = clampNum(row[13], -32, 32);
          row[14] = clampNum(row[14], -100, 100);
          row[15] = Number.isInteger(row[15]) && row[15] >= 0 && row[15] < cleanTags.length ? row[15] : -1;
          if (row.length > 16) row[16] = clampNum(Math.trunc(row[16]), 0, 16);
          if (row.length > 17) row[17] = ((Math.trunc(row[17]) % 4) + 4) % 4;
          if (row.length > 18) {
            row[18] = cleanPrompts && Number.isInteger(row[18]) && row[18] >= 0 && row[18] < cleanPrompts.length ? row[18] : -1;
          }
          return row;
        });
      const cleanPhys: NonNullable<typeof packed.phys> = {};
      if (packed.phys && typeof packed.phys === 'object') {
        for (const [kStr, val] of Object.entries(packed.phys)) {
          const idx = Number(kStr);
          if (!Number.isInteger(idx) || idx < 0 || idx >= cleanRows.length || !val || typeof val !== 'object') continue;
          const v = val as Record<string, unknown>;
          const entry: NonNullable<typeof packed.phys>[number] = {};
          if (v.a === false) entry.a = false;
          if (Array.isArray(v.q) && v.q.length === 4 && v.q.every((n) => typeof n === 'number' && Number.isFinite(n))) {
            entry.q = [v.q[0], v.q[1], v.q[2], v.q[3]];
          }
          if (typeof v.d === 'number' && Number.isFinite(v.d)) entry.d = Math.max(0.05, Math.min(50, v.d));
          if (typeof v.f === 'number' && Number.isFinite(v.f)) entry.f = Math.max(0, Math.min(2, v.f));
          if (typeof v.r === 'number' && Number.isFinite(v.r)) entry.r = Math.max(0, Math.min(1.5, v.r));
          if (typeof v.cd === 'number' && Number.isFinite(v.cd)) entry.cd = Math.max(2, Math.min(256, v.cd));
          if (Object.keys(entry).length > 0) cleanPhys[idx] = entry;
        }
      }
      packed = {
        v: 1 as const,
        tags: cleanTags,
        ...(cleanPrompts ? { prompts: cleanPrompts } : {}),
        rows: cleanRows,
        ...(Object.keys(cleanPhys).length > 0 ? { phys: cleanPhys } : {}),
      };
    } else if (Array.isArray(body.bricks)) {
      const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      const cleanBricks = body.bricks
        .slice(0, MAX_STUDIO_BRICKS)
        .filter((b: any) =>
          b && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z) &&
          Number.isFinite(b.sx) && Number.isFinite(b.sy) && Number.isFinite(b.sz) &&
          b.sx > 0 && b.sy > 0 && b.sz > 0
        )
        .map((b: any) => ({
          ...b,
          x: clampNum(b.x, -4096, 4096),
          y: clampNum(b.y, -4096, 4096),
          z: clampNum(b.z, -4096, 4096),
          sx: clampNum(b.sx, 0.05, 1024),
          sy: clampNum(b.sy, 0.05, 1024),
          sz: clampNum(b.sz, 0.05, 1024),
          colorIdx: clampNum(Math.trunc(Number(b.colorIdx) || 0), 0, 63),
          mat: clampNum(Math.trunc(Number(b.mat) || 0), 0, 31),
        }));
      packed = packBricks(cleanBricks);
    }
    if (!packed || packed.rows.length === 0) {
      res.status(400).json({ error: 'Place must contain at least 1 valid brick.' });
      return;
    }

    const existingId = typeof body.id === 'string' && body.id.startsWith('comm-') ? body.id : null;
    const existing = existingId ? getOwn(repo.state.places, existingId) ?? null : null;
    if (existing && existing.creatorId !== user.id) {
      res.status(403).json({ error: 'You can only update your own Place.' });
      return;
    }
    if (!existing) {
      const userPlaceCount = Object.values(repo.state.places).filter((p) => p.creatorId === user.id).length;
      if (!user.isOfficial && userPlaceCount >= MAX_PLACES_PER_USER) {
        res.status(400).json({ error: `Maximum of ${MAX_PLACES_PER_USER} published Places per account reached. Delete an existing Place first.` });
        return;
      }
      if (Object.keys(repo.state.places).length >= MAX_PLACES_GLOBAL) {
        res.status(503).json({ error: 'Community Place storage limit reached. Please try again later.' });
        return;
      }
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
      maxPlayers: Math.min(8, Math.max(2, Math.trunc(Number(body.maxPlayers)) || 8)),
      tools: Array.isArray(body.tools)
        ? body.tools
            .filter((v: unknown) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== ''))
            .map(Number)
            .filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 32)
            .slice(0, 3)
        : [1],
      brickCount: packed.rows.length,
      packedBricks: packed,
      scripts: (() => {
        if (!Array.isArray(body.scripts)) return [];
        const MAX_NODES = 500;
        const MAX_DEPTH = 12;
        const sanitizeNode = (n: any, depth: number, counter: { count: number }): any => {
          if (!n || typeof n !== 'object' || depth > MAX_DEPTH || counter.count >= MAX_NODES) return null;
          if (typeof n.op !== 'string' || n.op.length > 48) return null;
          counter.count++;
          const fields: Record<string, string | number | boolean> = {};
          if (n.fields && typeof n.fields === 'object') {
            for (const [fk, fv] of Object.entries(n.fields).slice(0, 12)) {
              const key = fk.slice(0, 24);
              if (!key || RESERVED_PROTO_KEYS.has(key)) continue;
              if (typeof fv === 'number' && Number.isFinite(fv)) fields[key] = fv;
              else if (typeof fv === 'boolean') fields[key] = fv;
              else if (typeof fv === 'string') fields[key] = fv.slice(0, 160);
            }
          }
          const out: Record<string, unknown> = {
            id: typeof n.id === 'string' ? n.id.slice(0, 32) : `n-${counter.count}`,
            op: n.op,
            fields,
          };
          if (n.inputs && typeof n.inputs === 'object') {
            const inputs: Record<string, unknown> = {};
            for (const [ik, iv] of Object.entries(n.inputs).slice(0, 6)) {
              const key = ik.slice(0, 24);
              if (!key || RESERVED_PROTO_KEYS.has(key)) continue;
              const cn = sanitizeNode(iv, depth + 1, counter);
              if (cn) inputs[key] = cn;
            }
            if (Object.keys(inputs).length > 0) out.inputs = inputs;
          }
          if (Array.isArray(n.body)) {
            out.body = n.body.slice(0, 64).map((c: any) => sanitizeNode(c, depth + 1, counter)).filter(Boolean);
          }
          if (Array.isArray(n.elseBody)) {
            out.elseBody = n.elseBody.slice(0, 64).map((c: any) => sanitizeNode(c, depth + 1, counter)).filter(Boolean);
          }
          return out;
        };
        return body.scripts
          .slice(0, 24)
          .filter((sc: any) => sc && typeof sc.id === 'string' && typeof sc.name === 'string' && Array.isArray(sc.stacks))
          .map((sc: any) => {
            const counter = { count: 0 };
            return {
              id: String(sc.id).slice(0, 32),
              name: String(sc.name).slice(0, 48),
              enabled: sc.enabled !== false,
              runContext: sc.runContext === 'client' ? 'client' as const : 'server' as const,
              ...(typeof sc.targetTag === 'string' ? { targetTag: sc.targetTag.slice(0, 32) } : {}),
              stacks: sc.stacks
                .slice(0, 16)
                .filter((st: unknown) => Array.isArray(st))
                .map((st: any[]) => st.slice(0, 64).map((n) => sanitizeNode(n, 0, counter)).filter(Boolean))
                .filter((st: any[]) => st.length > 0),
            };
          });
      })(),
      customSfx: sanitizeCustomSfxList(body.customSfx),
      customTools: (() => {
        if (!Array.isArray(body.customTools)) return [];
        const validKinds = new Set(['melee', 'projectile', 'explosive', 'beam', 'utility']);
        const validShapes = new Set(['sword', 'blaster', 'staff', 'hammer', 'wand', 'launcher']);
        const validSfx = new Set(['Slash', 'Lunge', 'Rocket', 'Slingshot', 'Chime', 'Interact']);
        return body.customTools.slice(0, 16).filter((t: any) => t && typeof t.name === 'string').map((t: any, idx: number) => ({
          id: typeof t.id === 'string' ? t.id.slice(0, 32) : `tool-${idx + 1}`,
          name: String(t.name).trim().slice(0, 28) || `Tool ${idx + 1}`,
          kind: validKinds.has(t.kind) ? t.kind : 'projectile',
          shape: validShapes.has(t.shape) ? t.shape : 'blaster',
          colorIdx: Math.max(0, Math.min(23, Math.floor(Number(t.colorIdx) || 0))),
          accentColorIdx: Math.max(0, Math.min(23, Math.floor(Number(t.accentColorIdx) || 6))),
          damage: Math.max(0, Math.min(200, Number(t.damage) || 0)),
          cooldown: Math.max(0.1, Math.min(10, Number(t.cooldown) || 0.5)),
          speed: Math.max(10, Math.min(140, Number(t.speed) || 60)),
          range: Math.max(2, Math.min(400, Number(t.range) || 80)),
          blastRadius: Math.max(0, Math.min(24, Number(t.blastRadius) || 0)),
          gravityScale: (() => {
            const rawG = (typeof t.gravityScale === 'number' || (typeof t.gravityScale === 'string' && t.gravityScale.trim() !== ''))
              ? Number(t.gravityScale)
              : Number.NaN;
            return Math.max(0, Math.min(2, Number.isFinite(rawG) ? rawG : 0.3));
          })(),
          sfx: validSfx.has(t.sfx) ? t.sfx : 'Slingshot',
          giveByDefault: t.giveByDefault !== false,
          ...(typeof t.scriptEvent === 'string' && t.scriptEvent.trim() ? { scriptEvent: t.scriptEvent.trim().slice(0, 48) } : {}),
        }));
      })(),
      // A republish that omits the array keeps the stored GUI, like persistentWorld.
      customGui: Array.isArray(body.customGui) ? sanitizeGui(body.customGui) : (existing?.customGui ?? []),
      customAnimations: Array.isArray(body.customAnimations) ? sanitizeAnimations(body.customAnimations) : (existing?.customAnimations ?? []),
      joints: (() => {
        if (!Array.isArray(body.joints)) return [];
        const maxB = packed.rows.length;
        const validTypes = new Set(['weld', 'hinge', 'spring', 'rope', 'motor']);
        const validDriveRoles = new Set(['none', 'drive', 'steer', 'drive_steer']);
        const vec3 = (v: unknown): [number, number, number] | undefined =>
          Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
            ? [Math.max(-500, Math.min(500, v[0])), Math.max(-500, Math.min(500, v[1])), Math.max(-500, Math.min(500, v[2]))]
            : undefined;
        return body.joints
          .slice(0, 256)
          .filter((j: any) => j && validTypes.has(j.type) && Number.isInteger(j.brickA) && Number.isInteger(j.brickB) && j.brickA >= 0 && j.brickA < maxB && j.brickB >= 0 && j.brickB < maxB)
          .map((j: any): JointDef => ({
            ...(typeof j.id === 'string' && j.id.trim() ? { id: j.id.trim().slice(0, 32) } : {}),
            type: j.type as JointDef['type'],
            brickA: j.brickA as number,
            brickB: j.brickB as number,
            ...(vec3(j.anchorA) ? { anchorA: vec3(j.anchorA) } : {}),
            ...(vec3(j.anchorB) ? { anchorB: vec3(j.anchorB) } : {}),
            ...(vec3(j.axis) ? { axis: vec3(j.axis) } : {}),
            ...(typeof j.breakForce === 'number' && Number.isFinite(j.breakForce) ? { breakForce: Math.max(0, Math.min(100000, j.breakForce)) } : {}),
            ...(typeof j.motorSpeed === 'number' && Number.isFinite(j.motorSpeed) ? { motorSpeed: Math.max(-50, Math.min(50, j.motorSpeed)) } : {}),
            ...(typeof j.motorMaxTorque === 'number' && Number.isFinite(j.motorMaxTorque) ? { motorMaxTorque: Math.max(0, Math.min(100000, j.motorMaxTorque)) } : {}),
            ...(typeof j.driveRole === 'string' && validDriveRoles.has(j.driveRole) ? { driveRole: j.driveRole as JointDef['driveRole'] } : {}),
            ...(typeof j.invertDrive === 'boolean' ? { invertDrive: j.invertDrive } : {}),
            ...(typeof j.maxSteerAngle === 'number' && Number.isFinite(j.maxSteerAngle) ? { maxSteerAngle: Math.max(0, Math.min(Math.PI, j.maxSteerAngle)) } : {}),
            ...(typeof j.stiffness === 'number' && Number.isFinite(j.stiffness) ? { stiffness: Math.max(0, Math.min(5000, j.stiffness)) } : {}),
            ...(typeof j.damping === 'number' && Number.isFinite(j.damping) ? { damping: Math.max(0, Math.min(500, j.damping)) } : {}),
            ...(typeof j.restLength === 'number' && Number.isFinite(j.restLength) ? { restLength: Math.max(0.1, Math.min(200, j.restLength)) } : {}),
          }));
      })(),
      teams: (() => {
        if (!Array.isArray(body.teams)) return existing?.teams;
        const usedIds = new Set<number>();
        const out: PlaceTeamDef[] = [];
        for (const raw of body.teams) {
          if (out.length >= 16) break;
          if (!raw || typeof raw !== 'object') continue;
          const id = Number.isInteger(raw.id) && raw.id >= 0 && raw.id <= 15 ? raw.id : -1;
          if (id < 0 || usedIds.has(id)) continue;
          usedIds.add(id);
          const name = String(raw.name ?? '').trim().slice(0, 24) || `Team ${id + 1}`;
          const colorIdx = Math.max(0, Math.min(23, Math.floor(Number(raw.colorIdx) || 0)));
          const hex = typeof raw.hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.hex) ? raw.hex : undefined;
          const autoAssign = raw.autoAssign !== false;
          out.push(hex ? { id, name, colorIdx, hex, autoAssign } : { id, name, colorIdx, autoAssign });
        }
        return out;
      })(),
      killPlaneY: typeof body.killPlaneY === 'number' && Number.isFinite(body.killPlaneY) ? Math.max(-256, Math.min(256, body.killPlaneY)) : -28,
      copyLocked: body.copyLocked === false ? false : true,
      // A republish that omits the flag must not silently turn persistence off.
      persistentWorld: typeof body.persistentWorld === 'boolean' ? body.persistentWorld : (existing?.persistentWorld ?? false),
      skybox: typeof body.skybox === 'string' && body.skybox.trim() ? body.skybox.trim().slice(0, 32) : (existing?.skybox ?? 'classic'),
      thumbCamera: body.thumbCamera &&
        Array.isArray(body.thumbCamera.eye) && body.thumbCamera.eye.length === 3 && body.thumbCamera.eye.every((v: unknown) => typeof v === 'number' && Number.isFinite(v)) &&
        Array.isArray(body.thumbCamera.target) && body.thumbCamera.target.length === 3 && body.thumbCamera.target.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))
        ? { eye: [body.thumbCamera.eye[0], body.thumbCamera.eye[1], body.thumbCamera.eye[2]], target: [body.thumbCamera.target[0], body.thumbCamera.target[1], body.thumbCamera.target[2]] }
        : { eye: [28, 18, 28], target: [0, 4, 0] },
      thumbDataUrl: (() => {
        const re = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
        if (typeof body.thumbDataUrl === 'string' && body.thumbDataUrl.length <= 240_000 && re.test(body.thumbDataUrl)) return body.thumbDataUrl;
        if (typeof existing?.thumbDataUrl === 'string' && existing.thumbDataUrl.length <= 240_000 && re.test(existing.thumbDataUrl)) return existing.thumbDataUrl;
        return '';
      })(),
      visits: existing?.visits || 0,
      qualifiedVisits: existing?.qualifiedVisits || 0,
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

  const dsPlayerLocks = new Map<string, Promise<unknown>>();
  const withDsPlayerLock = async <T>(lockKey: string, fn: () => Promise<T>): Promise<T> => {
    const prev = dsPlayerLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const tail = prev.then(() => gate);
    dsPlayerLocks.set(lockKey, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (dsPlayerLocks.get(lockKey) === tail) dsPlayerLocks.delete(lockKey);
    }
  };

  app.post('/api/places/:id/world/reset', rateLimit('worldreset', 5, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to reset a world.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can reset this world.' }); return; }
    try {
      const version = await datastore.resetWorldState(place.id);
      hub.broadcastWorldReset(place.id, version);
      res.json({ ok: true, version });
    } catch (err) {
      console.error(`[datastore] world reset failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not reset the world. Try again.' });
    }
  });

  app.get('/api/places/:id/datastore', rateLimit('dsread', 30, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to inspect DataStore.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can inspect this Place DataStore.' }); return; }
    try {
      const [globals, rawPlayers, leaderboards] = await Promise.all([
        datastore.loadGlobalData(place.id),
        datastore.listPlacePlayerData(place.id, 100),
        datastore.listPlaceLeaderboards(place.id, 10),
      ]);
      const players = rawPlayers.map((entry) => ({
        userId: entry.userId,
        username: repo.findUserById(entry.userId)?.username || entry.userId,
        data: entry.data,
      }));
      res.json({ globals, players, leaderboards });
    } catch (err) {
      console.error(`[datastore] inspect failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not load DataStore.' });
    }
  });

  app.put('/api/places/:id/datastore/player/:userId', rateLimit('dswrite', 30, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to edit DataStore.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can edit this Place DataStore.' }); return; }
    const targetUserId = String(req.params.userId || '').trim().slice(0, 64);
    const key = sanitizeDataStoreKey(req.body?.key);
    const val = sanitizeDataStoreValue(req.body?.value);
    if (!targetUserId || !key) { res.status(400).json({ error: 'Invalid userId or key.' }); return; }
    if (val === null) { res.status(400).json({ error: 'Value must be a string, finite number, or boolean.' }); return; }
    try {
      const outcome = await withDsPlayerLock(`${place.id}:${targetUserId}`, async () => {
        const cur = await datastore.loadPlayerData(place.id, targetUserId);
        Object.defineProperty(cur, key, { value: val, enumerable: true, writable: true, configurable: true });
        const fitted = fitPlayerData(cur);
        if (!hasOwn(fitted, key) || fitted[key] !== val) {
          return { ok: false as const, status: 413, error: 'Player DataStore limit exceeded (max 64 keys / 16 KB).' };
        }
        await datastore.savePlayerData(place.id, targetUserId, fitted);
        hub.invalidatePlaceDataStore(place.id, { userId: targetUserId, key, val });
        return { ok: true as const };
      });
      if (!outcome.ok) { res.status(outcome.status).json({ error: outcome.error }); return; }
      res.json({ ok: true, key, value: val });
    } catch (err) {
      console.error(`[datastore] update key failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not update DataStore key.' });
    }
  });

  app.delete('/api/places/:id/datastore/player/:userId/:key', rateLimit('dswrite', 30, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to edit DataStore.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can edit this Place DataStore.' }); return; }
    const targetUserId = String(req.params.userId || '').trim().slice(0, 64);
    const key = sanitizeDataStoreKey(req.params.key);
    if (!targetUserId || !key) { res.status(400).json({ error: 'Invalid userId or key.' }); return; }
    try {
      await withDsPlayerLock(`${place.id}:${targetUserId}`, async () => {
        await datastore.deletePlayerKey(place.id, targetUserId, key);
        hub.invalidatePlaceDataStore(place.id, { userId: targetUserId, key, val: null });
      });
      res.json({ ok: true });
    } catch (err) {
      console.error(`[datastore] delete key failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not delete DataStore key.' });
    }
  });

  app.delete('/api/places/:id/datastore/leaderboard/:boardKey', rateLimit('dswrite', 20, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to edit DataStore.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can edit this Place DataStore.' }); return; }
    const boardKey = sanitizeDataStoreKey(req.params.boardKey);
    if (!boardKey) { res.status(400).json({ error: 'Invalid leaderboard key.' }); return; }
    try {
      await datastore.clearLeaderboard(place.id, boardKey);
      hub.invalidatePlaceDataStore(place.id, { clearBoard: boardKey });
      res.json({ ok: true });
    } catch (err) {
      console.error(`[datastore] clear leaderboard failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not clear leaderboard.' });
    }
  });

  app.put('/api/places/:id/datastore/global', rateLimit('dswrite', 30, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to edit DataStore.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can edit this Place DataStore.' }); return; }
    const key = sanitizeDataStoreKey(req.body?.key);
    const val = sanitizeDataStoreValue(req.body?.value);
    if (!key) { res.status(400).json({ error: 'Invalid key.' }); return; }
    if (val === null) { res.status(400).json({ error: 'Value must be a string, finite number, or boolean.' }); return; }
    try {
      await datastore.saveGlobalKey(place.id, key, val);
      hub.invalidatePlaceDataStore(place.id, { globalKey: key, globalVal: val });
      res.json({ ok: true, key, value: val });
    } catch (err) {
      if (err instanceof DataStoreLimitError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error(`[datastore] update global key failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not update global DataStore key.' });
    }
  });

  app.delete('/api/places/:id/datastore/global/:key', rateLimit('dswrite', 30, 60_000), async (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to edit DataStore.' }); return; }
    const place = getOwn(repo.state.places, req.params.id);
    if (!place) { res.status(404).json({ error: 'Place not found.' }); return; }
    if (place.creatorId !== user.id) { res.status(403).json({ error: 'Only the creator can edit this Place DataStore.' }); return; }
    const key = sanitizeDataStoreKey(req.params.key);
    if (!key) { res.status(400).json({ error: 'Invalid key.' }); return; }
    try {
      await datastore.saveGlobalKey(place.id, key, null);
      hub.invalidatePlaceDataStore(place.id, { globalKey: key, globalVal: null });
      res.json({ ok: true });
    } catch (err) {
      console.error(`[datastore] delete global key failed (${place.id}):`, err);
      res.status(500).json({ error: 'Could not delete global DataStore key.' });
    }
  });

  app.post('/api/places/:id/visit', rateLimit('visit', 20, 60_000), async (req, res) => {
    const pid = req.params.id;
    const auth = authUser(req);
    if (hasOwn(repo.state.places, pid) && auth) {
      const out = await repo.withEconomyLock(() => {
        const place = getOwn(repo.state.places, pid);
        if (!place) return { found: false as const };
        place.visits++;
        const user = repo.findUserById(auth.id);
        if (user) {
          user.stats.visitsByPlace[pid] = (user.stats.visitsByPlace[pid] || 0) + 1;
          user.stats.recentlyPlayed = [pid, ...user.stats.recentlyPlayed.filter((x) => x !== pid)].slice(0, 6);
        }
        const payout = recordCreatorPlaceVisit(repo.state, pid, user ?? null);
        repo.markPlaceDirty(pid);
        let notif: ReturnType<RoadblocksRepository['addNotification']> | null = null;
        if (payout.creatorPayoutBux > 0 && payout.creatorId) {
          notif = repo.addNotification(
            payout.creatorId,
            'stipend',
            `Place Visit Payout: +${payout.creatorPayoutBux} R$ from "${payout.placeTitle}"`,
            undefined,
            `#/game/${encodeURIComponent(pid)}`
          );
        }
        return { found: true as const, creatorId: payout.creatorId, notif };
      });
      if (!out.found) { res.status(404).json({ error: 'Place not found.' }); return; }
      if (out.notif && out.creatorId) hub.notifyUser(out.creatorId, out.notif);
      res.json({ ok: true });
      return;
    }
    const comm = getOwn(repo.state.places, pid);
    if (comm) {
      comm.visits++;
      repo.markPlaceDirty(pid);
    } else if (hasOwn(PLACE_BY_ID, pid)) {
      const c = getOwn(repo.state.officialCounters, pid) || { visits: 0, likes: 0, dislikes: 0, favorites: 0 };
      c.visits++;
      repo.state.officialCounters[pid] = c;
    } else {
      res.status(404).json({ error: 'Place not found.' });
      return;
    }
    if (auth) {
      auth.stats.visitsByPlace[pid] = (auth.stats.visitsByPlace[pid] || 0) + 1;
      auth.stats.recentlyPlayed = [pid, ...auth.stats.recentlyPlayed.filter((x) => x !== pid)].slice(0, 6);
    }
    repo.scheduleSave();
    res.json({ ok: true });
  });

  app.post('/api/places/:id/vote', rateLimit('vote', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to vote.' }); return; }
    const pid = req.params.id;
    const comm = getOwn(repo.state.places, pid);
    if (!comm && !hasOwn(PLACE_BY_ID, pid)) {
      res.status(404).json({ error: 'Place not found.' });
      return;
    }
    const vote = req.body?.vote === 'down' ? 'down' : 'up';
    const prev = getOwn(user.votes, pid);
    const counter = comm || (hasOwn(repo.state.officialCounters, pid)
      ? repo.state.officialCounters[pid]
      : (repo.state.officialCounters[pid] = { visits: 0, likes: 0, dislikes: 0, favorites: 0 }));
    if (prev === 'up') counter.likes = Math.max(0, counter.likes - 1);
    if (prev === 'down') counter.dislikes = Math.max(0, counter.dislikes - 1);
    if (prev === vote) delete user.votes[pid];
    else {
      user.votes[pid] = vote;
      if (vote === 'up') counter.likes++;
      else counter.dislikes++;
    }
    if (comm) repo.markPlaceDirty(pid);
    repo.scheduleSave();
    res.json({ ok: true, vote: user.votes[pid] || null, likes: counter.likes, dislikes: counter.dislikes });
  });

  app.post('/api/places/:id/favorite', rateLimit('fav', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to favorite.' }); return; }
    const pid = req.params.id;
    const comm = getOwn(repo.state.places, pid);
    if (!comm && !hasOwn(PLACE_BY_ID, pid)) {
      res.status(404).json({ error: 'Place not found.' });
      return;
    }
    const counter = comm || (hasOwn(repo.state.officialCounters, pid)
      ? repo.state.officialCounters[pid]
      : (repo.state.officialCounters[pid] = { visits: 0, likes: 0, dislikes: 0, favorites: 0 }));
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
    if (comm) repo.markPlaceDirty(pid);
    repo.scheduleSave();
    res.json({ ok: true, favorited, favorites: counter.favorites });
  });

  app.get('/api/places/:id/guestbook', (req, res) => {
    res.json({
      comments: getOwn(repo.state.guestbook, req.params.id) || [],
      scores: getOwn(repo.state.highScores, req.params.id) || [],
    });
  });

  app.post('/api/places/:id/guestbook', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to post comments.' }); return; }
    const pid = String(req.params.id || '').trim();
    if (!pid || pid.length > 64) { res.status(400).json({ error: 'Invalid place ID.' }); return; }
    if (!hasOwn(repo.state.places, pid) && !hasOwn(PLACE_BY_ID, pid)) {
      res.status(404).json({ error: 'Place not found.' });
      return;
    }
    const text = String(req.body?.text || '').trim();
    if (!text) { res.status(400).json({ error: 'Comment cannot be empty.' }); return; }
    const entry = repo.addGuestbookEntry(pid, user.username, user.avatar, text, user.id);
    res.status(201).json({ comment: entry });
  });

  app.delete('/api/places/:id/guestbook/:commentId', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = repo.deleteGuestbookEntry(req.params.id, req.params.commentId, user);
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true });
  });

  // --- Place Gamepasses ---
  app.get('/api/places/:id/gamepasses', (req, res) => {
    if (!hasOwn(repo.state.places, req.params.id)) {
      res.status(404).json({ error: 'Place not found.' });
      return;
    }
    const viewer = authUser(req);
    res.json({ gamepasses: listPlaceGamepasses(repo.state, req.params.id, viewer?.id) });
  });

  app.post('/api/places/:id/gamepasses', rateLimit('gamepass', 15, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      return createPlaceGamepass(repo.state, user, req.params.id, req.body || {});
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.status(201).json({ gamepass: out.gamepass });
  });

  app.patch('/api/gamepasses/:passId', rateLimit('gamepass', 20, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      return updatePlaceGamepass(repo.state, user, req.params.passId, req.body || {});
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ gamepass: out.gamepass });
  });

  app.delete('/api/gamepasses/:passId', rateLimit('gamepass', 20, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      return deletePlaceGamepass(repo.state, user, req.params.passId);
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, deletedId: out.deletedId });
  });

  app.post('/api/gamepasses/:passId/buy', rateLimit('economy', 30, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in to purchase gamepasses.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in to purchase gamepasses.' };
      const r = buyPlaceGamepass(repo.state, user, req.params.passId);
      if (!r.ok) return r;
      let saleNotification: { creatorId: string; notification: ReturnType<RoadblocksRepository['addNotification']> } | undefined;
      if (r.creatorPayout) {
        const n = repo.addNotification(
          r.creatorPayout.creatorId,
          'sale',
          `${user.username} bought your Gamepass "${r.creatorPayout.passName}" for "${r.creatorPayout.placeTitle}"! You earned +${r.creatorPayout.payoutBux} R$ (70% creator share).`
        );
        saleNotification = { creatorId: r.creatorPayout.creatorId, notification: n };
      }
      return {
        ok: true as const,
        gamepass: r.gamepass,
        payout: r.payout,
        user: sanitizeUserForSelf(user, repo),
        buyerId: user.id,
        saleNotification,
      };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    if (out.saleNotification) {
      hub.notifyUser(out.saleNotification.creatorId, out.saleNotification.notification);
    }
    hub.notifyGamepassGrant(out.buyerId, out.gamepass.id);
    res.json({ ok: true, gamepass: out.gamepass, payout: out.payout, user: out.user });
  });

  // --- Catalog & Custom 16x16 T-Shirts ---
  app.get('/api/catalog', (req, res) => {
    if (finalizeDueLimiteds(repo.state)) repo.scheduleSave();
    const { limit, offset } = parsePagination(req.query);
    const limitedMeta = repo.state.limitedMeta || {};
    const instances = Object.values(repo.state.limitedInstances || {});
    const allResaleListings = instances
      .filter((i) => i.resalePriceBux !== null)
      .map((i) => ({
        instanceId: i.id,
        itemKey: i.itemKey,
        sellerId: i.ownerId,
        sellerName: repo.state.users[i.ownerId]?.username || 'Unknown',
        serial: i.serial,
        priceBux: i.resalePriceBux!,
        listedAt: i.listedAt || i.acquiredAt,
      }))
      .sort((a, b) => a.priceBux - b.priceBux || a.listedAt - b.listedAt);
    const rapByItem: Record<string, number | null> = {};
    for (const [k, m] of Object.entries(limitedMeta)) {
      rapByItem[k] = computeRap(m.recentSales);
    }
    const allCustomItems = Object.values(repo.state.customCatalog).sort((a, b) => b.createdAt - a.createdAt);
    res.json({
      customItems: allCustomItems.slice(offset, offset + limit),
      sales: repo.state.catalogSales,
      limitedMeta,
      resaleListings: allResaleListings.slice(offset, offset + limit),
      rapByItem,
      totalCustomItems: allCustomItems.length,
      totalResaleListings: allResaleListings.length,
      limit,
      offset,
    });
  });

  app.post('/api/catalog/tshirt', rateLimit('publish', 10, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to publish T-Shirts.' }); return; }
    const { name, description, priceTix, pixels16 } = req.body || {};
    if (!Array.isArray(pixels16) || !shirtRes(pixels16.length)) {
      res.status(400).json({ error: 'T-Shirt must be a 16x16 (256) or 32x32 (1024 pixel) palette array.' });
      return;
    }
    const cleanPixels = pixels16.map((v: unknown) => {
      const n = Math.floor(Number(v) || 0);
      return n >= 0 && n <= 24 ? n : 0;
    });
    const rawPrice = Math.floor(Number(priceTix) || 0);
    if (rawPrice === 1) {
      res.status(400).json({ error: 'Paid T-Shirts must be priced at least 2 Tix (or 0 for free).' });
      return;
    }
    const price = Math.max(0, Math.min(100, rawPrice));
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

  app.delete('/api/catalog/tshirt/:id', rateLimit('delete', 20, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const id = req.params.id;
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      const item = repo.state.customCatalog[id];
      if (!item) return { ok: false as const, status: 404, error: 'Custom T-Shirt not found.' };
      if (item.creatorId !== user.id) {
        return { ok: false as const, status: 403, error: 'You can only delete your own T-Shirt.' };
      }
      const hasBuyers =
        (item.sales || 0) > 0 ||
        Object.values(repo.state.users).some(
          (u) => u.id !== user.id && Array.isArray(u.ownedCustomTShirts) && u.ownedCustomTShirts.includes(id)
        );
      if (hasBuyers) {
        return { ok: false as const, status: 409, error: 'Cannot delete a T-Shirt that has already been purchased by players.' };
      }
      delete repo.state.customCatalog[id];
      for (const u of Object.values(repo.state.users)) {
        if (Array.isArray(u.ownedCustomTShirts)) {
          u.ownedCustomTShirts = u.ownedCustomTShirts.filter((tid) => tid !== id);
        }
        if (u.customTShirtId === id) {
          u.customTShirtId = null;
        }
        if (Array.isArray(u.savedOutfits)) {
          for (const outfit of u.savedOutfits) {
            if (outfit.customTShirtId === id) outfit.customTShirtId = null;
          }
        }
      }
      return { ok: true as const, id };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, id: out.id });
  });

  app.post('/api/catalog/buy', rateLimit('economy', 30, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in to purchase items.' }); return; }
    const { kind, itemId } = req.body || {};

    try {
      const out = await repo.withEconomyLock(() => {
        const user = repo.findUserById(auth.id);
        if (!user) return { ok: false as const, status: 401, error: 'Sign in to purchase items.' };
        const r = buyOfficialCatalogItem(repo.state, user, kind, itemId);
        if (!r.ok) return r;
        let saleNotification: { creatorId: string; notification: ReturnType<RoadblocksRepository['addNotification']> } | undefined;
        if (r.creatorPayout) {
          const n = repo.addNotification(
            r.creatorPayout.creatorId,
            'sale',
            `${user.username} bought your T-Shirt "${r.creatorPayout.itemName}"! You earned +${r.creatorPayout.payoutTix} Tix (70% creator share).`
          );
          saleNotification = { creatorId: r.creatorPayout.creatorId, notification: n };
        }
        return { ok: true as const, user: sanitizeUserForSelf(user, repo), instance: r.instance, instances: r.instances, saleNotification };
      });

      if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
      if (out.saleNotification) {
        hub.notifyUser(out.saleNotification.creatorId, out.saleNotification.notification);
      }
      res.json({ ok: true, user: out.user, instance: out.instance, instances: out.instances });
    } catch (err) {
      console.error('[catalog/buy] persistence failed:', (err as Error).message);
      res.status(500).json({ error: 'Database persistence failed. Please try again.' });
    }
  });

  app.post('/api/catalog/resale', rateLimit('economy', 30, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { instanceId, priceBux } = req.body || {};
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      const r = listInstanceForResale(repo.state, user, String(instanceId || ''), priceBux);
      if (!r.ok) return r;
      return { ok: true as const, instance: r.instance, user: sanitizeUserForSelf(user, repo) };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, instance: out.instance, user: out.user });
  });

  app.delete('/api/catalog/resale/:instanceId', rateLimit('economy', 30, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      const r = cancelResaleListing(repo.state, user, req.params.instanceId);
      if (!r.ok) return r;
      return { ok: true as const, instance: r.instance, user: sanitizeUserForSelf(user, repo) };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, instance: out.instance, user: out.user });
  });

  app.post('/api/catalog/resale/:instanceId/buy', rateLimit('economy', 30, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in to buy resale items.' }); return; }
    try {
      const out = await repo.withEconomyLock(() => {
        const buyer = repo.findUserById(auth.id);
        if (!buyer) return { ok: false as const, status: 401, error: 'Sign in required.' };
        const r = buyResaleInstance(repo.state, buyer, req.params.instanceId);
        if (!r.ok) return r;
        const itemName = getOfficialItemDef(r.instance.itemKey)?.name || r.instance.itemKey;
        const serialTag = r.instance.serial !== null ? ` (#${r.instance.serial})` : '';
        const n = repo.addNotification(
          r.sellerId,
          'sale',
          `${buyer.username} bought your Limited ${itemName}${serialTag} for ${r.priceBux} R$! You received +${r.sellerNet} R$ (after 30% fee).`,
          buyer.username,
          `#catalog/${encodeURIComponent(r.instance.itemKey)}`
        );
        return {
          ok: true as const,
          instance: r.instance,
          user: sanitizeUserForSelf(buyer, repo),
          saleNotification: { sellerId: r.sellerId, notification: n },
        };
      });
      if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
      hub.notifyUser(out.saleNotification.sellerId, out.saleNotification.notification);
      res.json({ ok: true, instance: out.instance, user: out.user });
    } catch (err) {
      console.error('[catalog/resale/buy] persistence failed:', (err as Error).message);
      res.status(500).json({ error: 'Database persistence failed. Please try again.' });
    }
  });

  app.get('/api/users/:username/limiteds', (req, res) => {
    if (finalizeDueLimiteds(repo.state)) repo.scheduleSave();
    const target = repo.findUserByUsername(req.params.username);
    if (!target || target.isOfficial) { res.status(404).json({ error: 'Player not found.' }); return; }
    const instances = Object.values(repo.state.limitedInstances || {})
      .filter((i) => i.ownerId === target.id)
      .sort((a, b) => a.itemKey.localeCompare(b.itemKey) || (a.serial ?? 0) - (b.serial ?? 0));
    res.json({ userId: target.id, username: target.username, instances });
  });

  app.get('/api/trades', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const now = Date.now();
    const allTrades = Object.values(repo.state.trades || {})
      .filter((t) => t.fromUserId === user.id || t.toUserId === user.id)
      .map((t) => (t.status === 'pending' && now >= t.expiresAt ? { ...t, status: 'expired' as const } : t))
      .sort((a, b) => b.createdAt - a.createdAt);
    const usersById: Record<string, { id: string; username: string; avatar: UserRecord['avatar'] }> = {};
    const instancesById: Record<string, NonNullable<typeof repo.state.limitedInstances>[string]> = {};
    for (const tr of allTrades) {
      for (const uid of [tr.fromUserId, tr.toUserId]) {
        const u = repo.state.users[uid];
        if (u && !usersById[uid]) usersById[uid] = { id: u.id, username: u.username, avatar: u.avatar };
      }
      for (const iid of [...tr.offerInstanceIds, ...tr.requestInstanceIds]) {
        const inst = repo.state.limitedInstances?.[iid];
        if (inst) instancesById[iid] = inst;
      }
    }
    res.json({ trades: allTrades, usersById, instancesById });
  });

  app.post('/api/trades', rateLimit('economy', 20, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { toUsername, offerInstanceIds, offerBux, requestInstanceIds, requestBux } = req.body || {};
    try {
      const out = await repo.withEconomyLock(() => {
        const fromUser = repo.findUserById(auth.id);
        if (!fromUser) return { ok: false as const, status: 401, error: 'Sign in required.' };
        const toUser = repo.findUserByUsername(String(toUsername || ''));
        if (!toUser) return { ok: false as const, status: 404, error: 'Recipient not found.' };
        if (repo.isBlockedBetween(fromUser, toUser)) {
          return { ok: false as const, status: 403, error: 'Cannot send a trade offer to this player.' };
        }
        const r = createTradeOffer(repo.state, fromUser, toUser, {
          offerInstanceIds: offerInstanceIds as string[],
          offerBux: offerBux as number,
          requestInstanceIds: requestInstanceIds as string[],
          requestBux: requestBux as number,
        });
        if (!r.ok) return r;
        const n = repo.addNotification(
          toUser.id,
          'trade',
          `${fromUser.username} sent you a Limited trade offer.`,
          fromUser.username,
          '#trades'
        );
        return { ok: true as const, trade: r.trade, tradeNotification: { toUserId: toUser.id, notification: n } };
      });
      if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
      hub.notifyUser(out.tradeNotification.toUserId, out.tradeNotification.notification);
      res.status(201).json({ ok: true, trade: out.trade });
    } catch (err) {
      console.error('[trades/create] persistence failed:', (err as Error).message);
      res.status(500).json({ error: 'Database persistence failed. Please try again.' });
    }
  });

  for (const action of ['accept', 'decline', 'cancel'] as const) {
    app.post(`/api/trades/:id/${action}`, rateLimit('economy', 30, 60_000), async (req, res) => {
      const auth = authUser(req);
      if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
      try {
        const out = await repo.withEconomyLock(() => {
          const actor = repo.findUserById(auth.id);
          if (!actor) return { ok: false as const, status: 401, error: 'Sign in required.' };
          const r = respondToTrade(repo.state, actor, req.params.id, action);
          if (!r.ok) return r;
          const otherId = actor.id === r.trade.fromUserId ? r.trade.toUserId : r.trade.fromUserId;
          const verb = action === 'accept' ? 'accepted' : action === 'decline' ? 'declined' : 'cancelled';
          const n = repo.addNotification(
            otherId,
            'trade',
            `${actor.username} ${verb} your Limited trade.`,
            actor.username,
            '#trades'
          );
          return {
            ok: true as const,
            trade: r.trade,
            user: sanitizeUserForSelf(actor, repo),
            tradeNotification: { otherId, notification: n },
          };
        });
        if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
        hub.notifyUser(out.tradeNotification.otherId, out.tradeNotification.notification);
        res.json({ ok: true, trade: out.trade, user: out.user });
      } catch (err) {
        console.error(`[trades/${action}] persistence failed:`, (err as Error).message);
        res.status(500).json({ error: 'Database persistence failed. Please try again.' });
      }
    });
  }

  app.post('/api/admin/catalog/promote', rateLimit('economy', 10, 60_000), async (req, res) => {
    if (!isDirectLocalRequest(req)) { res.status(404).json({ error: 'Not found.' }); return; }
    const adminKey = process.env.ROADBLOCKS_ADMIN_KEY?.trim();
    if (!adminKey) { res.status(404).json({ error: 'Not found.' }); return; }
    const header = String(req.headers.authorization || '');
    const supplied = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const a = Buffer.from(supplied);
    const b = Buffer.from(adminKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const itemKey = String(req.body?.itemKey || '').trim();
    const out = await repo.withEconomyLock(() => promoteItemToLimited(repo.state, itemKey));
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true, meta: out.meta, mintedOwners: out.mintedOwners });
  });

  app.get('/api/catalog/:id/comments', (req, res) => {
    res.json({ comments: getOwn(repo.state.itemComments, req.params.id) || [] });
  });

  const isValidCatalogItemId = (rawId: string): boolean => {
    if (!rawId || rawId.length > 64) return false;
    if (getOfficialItemDef(rawId)) return true;
    if (/^(hat|face|tshirt)-\d+$/.test(rawId) && getOfficialItemDef(rawId.replace('-', ':'))) return true;
    if (rawId.startsWith('bundle:')) return BUNDLE_DEFS.some((b) => b.id === rawId.slice(7));
    if (BUNDLE_DEFS.some((b) => b.id === rawId)) return true;
    if (rawId.startsWith('custom-tshirt:')) return hasOwn(repo.state.customCatalog, rawId.slice(14));
    if (hasOwn(repo.state.customCatalog, rawId)) return true;
    return false;
  };

  app.post('/api/catalog/:id/comments', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in to comment.' }); return; }
    const itemId = String(req.params.id || '').trim();
    if (!itemId || itemId.length > 64) { res.status(400).json({ error: 'Invalid item ID.' }); return; }
    if (!isValidCatalogItemId(itemId)) { res.status(404).json({ error: 'Catalog item not found.' }); return; }
    const text = String(req.body?.text || '').trim();
    if (!text) { res.status(400).json({ error: 'Comment cannot be empty.' }); return; }
    const comment = repo.addItemComment(itemId, user.username, user.avatar, text, user.id);
    res.status(201).json({ comment });
  });

  app.delete('/api/catalog/:id/comments/:commentId', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = repo.deleteItemComment(req.params.id, req.params.commentId, user);
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true });
  });

  // --- Live Servers ---
  // --- Economy: Classic Trade Currency (Tix <-> Roadbux) ---
  app.post('/api/economy/exchange', rateLimit('economy', 30, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const { direction, amount } = req.body || {};
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      const result = applyCurrencyExchange(user, direction, amount);
      if (!result.ok) return { ok: false as const, status: result.status, error: result.error };
      return {
        ok: true as const,
        spentLabel: result.spentLabel,
        gainedLabel: result.gainedLabel,
        user: sanitizeUserForSelf(user, repo),
      };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({
      ok: true,
      spentLabel: out.spentLabel,
      gainedLabel: out.gainedLabel,
      user: out.user,
    });
  });

  // --- Daily Quests Claim ---
  app.post('/api/me/quests/claim', rateLimit('economy', 20, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const questId = String(req.body?.questId || '');
    const def = DAILY_QUEST_DEFS.find((q) => q.id === questId);
    if (!def) { res.status(404).json({ error: 'Quest not found.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      const state = repo.ensureUserQuests(user);
      if (state.claimed[def.id]) return { ok: false as const, status: 400, error: 'Quest already claimed today.' };
      if ((state.progress[def.id] || 0) < def.target) {
        return { ok: false as const, status: 400, error: 'Quest objective is not completed yet.' };
      }
      state.claimed[def.id] = true;
      user.tix += def.rewardTix;
      user.roadbux += def.rewardBux;
      const n = repo.addNotification(
        user.id,
        'quest',
        `Daily Quest Claimed: ${def.title} (+${def.rewardTix} Tix, +${def.rewardBux} R$)`,
        undefined,
        '#/home'
      );
      return {
        ok: true as const,
        userId: user.id,
        notification: n,
        rewardTix: def.rewardTix,
        rewardBux: def.rewardBux,
        user: sanitizeUserForSelf(user, repo),
      };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    hub.notifyUser(out.userId, out.notification);
    res.json({ ok: true, rewardTix: out.rewardTix, rewardBux: out.rewardBux, user: out.user });
  });

  // --- Avatar Saved Outfits ---
  app.post('/api/me/outfits', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    repo.ensureUserQuests(user);
    const outfits = user.savedOutfits!;
    if (outfits.length >= MAX_SAVED_OUTFITS) {
      res.status(400).json({ error: `Maximum of ${MAX_SAVED_OUTFITS} saved outfits reached. Delete one first.` });
      return;
    }
    const name = String(req.body?.name || '').trim().slice(0, 28) || `Outfit #${outfits.length + 1}`;
    let validCustomId: string | null = null;
    if (user.customTShirtId) {
      const ci = repo.state.customCatalog[user.customTShirtId];
      if (ci && (user.ownedCustomTShirts.includes(ci.id) || ci.creatorId === user.id || ci.priceTix === 0)) {
        validCustomId = ci.id;
      }
    }
    const rec: SavedOutfitRecord = {
      id: 'out-' + crypto.randomBytes(5).toString('hex'),
      name,
      avatar: sanitizeAvatar(user.avatar),
      customTShirtId: validCustomId,
      createdAt: Date.now(),
    };
    outfits.unshift(rec);
    repo.scheduleSave();
    res.status(201).json({ outfit: rec, user: sanitizeUserForSelf(user, repo) });
  });

  app.delete('/api/me/outfits/:id', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    repo.ensureUserQuests(user);
    const before = user.savedOutfits!.length;
    user.savedOutfits = user.savedOutfits!.filter((o) => o.id !== req.params.id);
    if (user.savedOutfits.length === before) { res.status(404).json({ error: 'Outfit not found.' }); return; }
    repo.scheduleSave();
    res.json({ ok: true, user: sanitizeUserForSelf(user, repo) });
  });

  // --- Unfriend / Cancel Friend Request ---
  app.post('/api/friends/remove', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const target = repo.findUserByUsername(String(req.body?.username || ''));
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    const removed = repo.removeFriendship(user.id, target.id);
    res.json({ ok: true, removed });
  });

  const cleanupDeletedPlace = async (placeId: string): Promise<void> => {
    // 1. Close active game rooms for the deleted place (disposes ServerGameRooms, kicks clients, clears PG & peer isolates)
    hub.closeRoomsForPlace(placeId, 'This Place was deleted.');

    // 2. Clear DataStore world state, globals, leaderboards, and player data for the deleted place
    try {
      const version = await datastore.resetWorldState(placeId);
      hub.broadcastWorldReset(placeId, version);
    } catch { /* ignore */ }
    try {
      const globals = await datastore.loadGlobalData(placeId);
      for (const k of Object.keys(globals)) {
        await datastore.saveGlobalKey(placeId, k, null);
      }
    } catch { /* ignore */ }
    try {
      const boards = await datastore.listPlaceLeaderboards(placeId, 1);
      for (const bk of Object.keys(boards)) {
        await datastore.clearLeaderboard(placeId, bk);
      }
    } catch { /* ignore */ }
    try {
      const players = await datastore.listPlacePlayerData(placeId, 1000);
      for (const entry of players) {
        for (const k of Object.keys(entry.data)) {
          await datastore.deletePlayerKey(placeId, entry.userId, k);
        }
      }
    } catch { /* ignore */ }
  };

  // --- Delete Published Place (creator only) ---
  app.delete('/api/places/:id', rateLimit('publish', 15, 60_000), async (req, res) => {
    const auth = authUser(req);
    if (!auth) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = await repo.withEconomyLock(() => {
      const user = repo.findUserById(auth.id);
      if (!user) return { ok: false as const, status: 401, error: 'Sign in required.' };
      const existing = getOwn(repo.state.places, req.params.id);
      if (!existing) return { ok: false as const, status: 404, error: 'Place not found.' };
      if (existing.creatorId !== user.id) {
        return { ok: false as const, status: 403, error: 'You can only delete your own Place.' };
      }
      repo.deletePlace(req.params.id, user.id);
      return { ok: true as const, placeId: existing.id };
    });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    await cleanupDeletedPlace(out.placeId);
    res.json({ ok: true });
  });

  // --- Private Messages (Inbox) ---
  app.get('/api/messages', (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    res.json(repo.getMessagesFor(user.id));
  });

  app.post('/api/messages', rateLimit('social', 20, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const toUsername = String(req.body?.toUsername || '').trim();
    const subject = String(req.body?.subject || '').trim();
    const body = String(req.body?.body || '').trim();
    if (!body) { res.status(400).json({ error: 'Message body cannot be empty.' }); return; }
    if (subject.length > 80) { res.status(400).json({ error: 'Subject must be 80 characters or fewer.' }); return; }
    if (body.length > 600) { res.status(400).json({ error: 'Message body must be 600 characters or fewer.' }); return; }
    const target = repo.findUserByUsername(toUsername);
    if (!target) { res.status(404).json({ error: 'Recipient not found.' }); return; }
    if (target.id === user.id || target.isOfficial) {
      res.status(400).json({ error: target.isOfficial ? 'Cannot message official system accounts.' : 'Cannot message yourself.' });
      return;
    }
    if (repo.isBlockedBetween(user, target)) {
      res.status(403).json({ error: 'Cannot send a message to this user.' });
      return;
    }
    const msg = repo.addMessage(user, target, subject, body);
    const n = repo.addNotification(
      target.id,
      'message',
      `New Message from ${user.username}: "${msg.subject}"`,
      user.username,
      '#/messages'
    );
    hub.notifyUser(target.id, n);
    res.status(201).json({ message: msg });
  });

  app.post('/api/messages/:id/read', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const existing = (Array.isArray(repo.state.messages) ? repo.state.messages : []).find(
      (m) => m.id === req.params.id && m.toUserId === user.id
    );
    if (!existing) { res.status(404).json({ error: 'Message not found.' }); return; }
    const changed = !existing.read;
    repo.markMessageRead(user.id, req.params.id);
    res.json({ ok: true, changed });
  });

  app.delete('/api/messages/:id', rateLimit('social', 30, 60_000), (req, res) => {
    const user = authUser(req);
    if (!user) { res.status(401).json({ error: 'Sign in required.' }); return; }
    const out = repo.deleteMessage(user.id, req.params.id);
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.json({ ok: true });
  });

  // --- Global Leaderboards (100% real data, zero fake/seeded scores) ---
  app.get('/api/leaderboards', (_req, res) => {
    const players = Object.values(repo.state.users).filter((u) => !u.isOfficial);
    const pixelsOf = (u: UserRecord) => u.customTShirtId ? (repo.state.customCatalog[u.customTShirtId]?.pixels16 || null) : null;

    const topWins = players
      .filter((u) => u.stats.totalWins > 0)
      .sort((a, b) => b.stats.totalWins - a.stats.totalWins || b.stats.totalKos - a.stats.totalKos)
      .slice(0, 15)
      .map((u) => ({ username: u.username, value: u.stats.totalWins, avatar: u.avatar, customTShirtPixels: pixelsOf(u) }));

    const topKos = players
      .filter((u) => u.stats.totalKos > 0)
      .sort((a, b) => b.stats.totalKos - a.stats.totalKos || b.stats.totalWins - a.stats.totalWins)
      .slice(0, 15)
      .map((u) => ({ username: u.username, value: u.stats.totalKos, avatar: u.avatar, customTShirtPixels: pixelsOf(u) }));

    const topObby = players
      .filter((u) => typeof u.stats.obbyBestSec === 'number' && u.stats.obbyBestSec > 0)
      .sort((a, b) => (a.stats.obbyBestSec as number) - (b.stats.obbyBestSec as number))
      .slice(0, 15)
      .map((u) => ({
        username: u.username,
        value: u.stats.obbyBestSec as number,
        label: `${(u.stats.obbyBestSec as number).toFixed(1)}s`,
        avatar: u.avatar,
        customTShirtPixels: pixelsOf(u),
      }));

    const officialPlaces = PLACES.map((p) => ({
      id: p.id,
      title: p.title,
      creatorName: p.creator,
      visits: repo.state.officialCounters[p.id]?.visits || 0,
      isOfficial: true,
    }));
    const commPlaces = Object.values(repo.state.places).map((p) => ({
      id: p.id,
      title: p.title,
      creatorName: p.creatorName,
      visits: p.visits,
      isOfficial: false,
    }));
    const topPlaces = [...officialPlaces, ...commPlaces]
      .sort((a, b) => b.visits - a.visits)
      .slice(0, 15);

    res.json({ topWins, topKos, topObby, topPlaces });
  });

  // --- Global Unified Search ---
  app.get('/api/search', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q) { res.json({ places: [], users: [], catalog: [] }); return; }

    const officialMatches = PLACES.filter((p) =>
      p.title.toLowerCase().includes(q) || p.genre.toLowerCase().includes(q)
    ).map((p) => ({ id: p.id, title: p.title, creatorName: p.creator, genre: p.genre, isOfficial: true }));

    const commMatches = Object.values(repo.state.places)
      .filter((p) => p.title.toLowerCase().includes(q) || p.creatorName.toLowerCase().includes(q) || p.genre.toLowerCase().includes(q))
      .map((p) => ({ id: p.id, title: p.title, creatorName: p.creatorName, genre: p.genre, isOfficial: false }));

    const users = Object.values(repo.state.users)
      .filter((u) => u.usernameLower.includes(q))
      .slice(0, 8)
      .map((u) => toPublicSummary(u, repo, hub));

    const catalog = [
      ...BUNDLE_DEFS.filter((b) => b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q)).map((b) => ({ key: `bundle:${b.id}`, name: b.name, kind: 'Bundle', price: b.price, currency: b.currency, priceLabel: formatItemPrice(b) })),
      ...HAT_DEFS.filter((h) => h.id > 0 && h.name.toLowerCase().includes(q)).map((h) => ({ key: `hat:${h.id}`, name: h.name, kind: 'Hat', price: h.price, currency: h.currency, priceLabel: h.bundleOnly ? 'Bundle Only' : formatItemPrice(h) })),
      ...FACE_DEFS.filter((fa) => fa.name.toLowerCase().includes(q)).map((fa) => ({ key: `face:${fa.id}`, name: fa.name, kind: 'Face', price: fa.price, currency: fa.currency, priceLabel: fa.bundleOnly ? 'Bundle Only' : formatItemPrice(fa) })),
      ...TSHIRT_DEFS.filter((t) => t.id > 0 && t.name.toLowerCase().includes(q)).map((t) => ({ key: `tshirt:${t.id}`, name: t.name, kind: 'T-Shirt', price: t.price, currency: t.currency, priceLabel: t.bundleOnly ? 'Bundle Only' : formatItemPrice(t) })),
      ...Object.values(repo.state.customCatalog)
        .filter((c) => c.name.toLowerCase().includes(q) || c.creatorName.toLowerCase().includes(q))
        .map((c) => ({ key: `custom-tshirt:${c.id}`, name: c.name, kind: 'Custom T-Shirt', price: c.priceTix, currency: c.priceTix === 0 ? 'free' : 'tix', priceLabel: c.priceTix === 0 ? 'Free' : `${c.priceTix} Tix` })),
    ].slice(0, 8);

    res.json({
      places: [...officialMatches, ...commMatches].slice(0, 8),
      users,
      catalog,
    });
  });

  app.get('/api/servers', async (_req, res) => res.json({ servers: await hub.getPublicServersAsync() }));

  registerAdminRoutes(app, repo, hub, cleanupDeletedPlace);

  // --- Static Built Frontend (dist/) ---
  if (options?.inlineHtml) {
    const html = options.inlineHtml;
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') { next(); return; }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(html);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, {
        index: 'index.html',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path === '/ws') { next(); return; }
        const idx = path.join(distDir, 'index.html');
        if (fs.existsSync(idx)) {
          res.setHeader('Cache-Control', 'no-cache');
          res.sendFile(idx);
        } else {
          res.status(404).send('Run npm run build first.');
        }
      });
    }
  }

  const host = options?.host || '0.0.0.0';
  await new Promise<void>((resolve) => httpServer.listen(port, host, resolve));
  const addr = httpServer.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(`[Roadblocks Server] Listening on http://${host}:${boundPort} (storage=${repo.storageKind})`);
  // Rooms first (their dirty caches flow into the datastore), then the datastore's file snapshot, then the repo.
  const flushPersistence = async (): Promise<void> => {
    await hub.flushPersistence();
    if (datastore instanceof InMemoryDataStore) await datastore.flush();
    await repo.flushNow();
  };
  return { httpServer, hub, repo, port: boundPort, flushPersistence };
}

if (process.argv[1] && (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.mjs') || process.argv[1].endsWith('index.js'))) {
  startServer().then((srv) => {
    let stopping = false;
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      const force = setTimeout(() => process.exit(0), 5000);
      srv.flushPersistence()
        .catch((err) => console.error('[Roadblocks Server] Shutdown flush failed:', err))
        .finally(() => { clearTimeout(force); process.exit(0); });
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    // host-pc.mjs asks over IPC because child.kill() on Windows terminates without running signal handlers.
    process.on('message', (m) => { if (m === 'shutdown') stop(); });
  }).catch((err) => {
    console.error('[Roadblocks Server] Fatal startup error:', err);
    process.exit(1);
  });
}
