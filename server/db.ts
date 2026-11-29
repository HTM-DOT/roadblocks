// Clean Repository Layer for Roadblocks Backend.
// Supports:
//   1. Zero-config local atomic JSON persistence (./data/roadblocks.json) out of the box
//   2. Cloud PostgreSQL (process.env.DATABASE_URL, e.g. Neon or Supabase) via dynamic 'pg' import
// Seeds ONLY the 3 official non-loginable system accounts (Roadblocks, Klautthe, Jemni)
// with ZERO fake stats, fake comments, fake scores, or fake feed posts.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import type {
  DbStateSnapshot,
  UserRecord,
  PublishedPlaceRecord,
  CustomCatalogItem,
  FriendshipRecord,
  FeedPostRecord,
  NotificationRecord,
  GuestbookRecord,
  ItemCommentRecord,
  HighScoreRecord,
} from './types';
import {
  CLASSIC_AVATAR_PRESETS,
  OFFICIAL_ACCOUNTS,
  defaultAvatar,
  sanitizeAvatar,
  type AvatarConfig,
  type OfficialAccountSpec,
} from '../src/engine/avatar';

export function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(password, s, 64).toString('hex');
  return { salt: s, hash: h };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  if (!salt || !expectedHash) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function makeOfficialSystemUser(spec: OfficialAccountSpec): UserRecord {
  return {
    id: spec.id,
    username: spec.username,
    usernameLower: spec.username.toLowerCase(),
    isOfficial: true,
    passwordHash: '', // non-loginable system account
    salt: '',
    createdAt: Date.now(),
    lastLoginDate: todayUtc(),
    tix: 0,
    roadbux: 0,
    bio: spec.bio,
    statusBlurb: spec.statusBlurb,
    avatar: { ...spec.avatar },
    customTShirtId: null,
    ownedHats: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
    ownedFaces: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    ownedTShirts: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    ownedCustomTShirts: [],
    badges: {},
    favorites: [],
    votes: {},
    stats: {
      totalWins: 0,
      totalKos: 0,
      roundsPlayed: 0,
      obbyBestSec: null,
      visitsByPlace: {},
      recentlyPlayed: [],
    },
  };
}

function createInitialState(): DbStateSnapshot {
  const users: Record<string, UserRecord> = {};
  for (const spec of OFFICIAL_ACCOUNTS) {
    const u = makeOfficialSystemUser(spec);
    users[u.id] = u;
  }
  return {
    users,
    sessions: {},
    places: {},
    customCatalog: {},
    friendships: [],
    feed: [],
    notifications: [],
    highScores: {},
    guestbook: {},
    itemComments: {},
    officialCounters: {},
    catalogSales: {},
  };
}

interface PersistenceBackend {
  load(): Promise<DbStateSnapshot | null>;
  save(state: DbStateSnapshot): Promise<void>;
  readonly kind: 'local-file' | 'postgres';
}

class LocalFileBackend implements PersistenceBackend {
  public readonly kind = 'local-file' as const;
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  public async load(): Promise<DbStateSnapshot | null> {
    try {
      if (!fs.existsSync(this.filePath)) return null;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      return JSON.parse(raw) as DbStateSnapshot;
    } catch {
      return null;
    }
  }

  public async save(state: DbStateSnapshot): Promise<void> {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, this.filePath);
  }
}

class PostgresBackend implements PersistenceBackend {
  public readonly kind = 'postgres' as const;
  private url: string;
  private pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> } | null = null;

  constructor(url: string) {
    this.url = url;
  }

  private async ensurePool() {
    if (this.pool) return this.pool;
    const pool = new Pool({
      connectionString: this.url,
      max: 5,
      ssl: this.url.includes('localhost') || this.url.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
    });
    pool.on('error', () => {});
    this.pool = pool;
    await this.pool!.query(`
      CREATE TABLE IF NOT EXISTS roadblocks_state (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    return this.pool!;
  }

  public async load(): Promise<DbStateSnapshot | null> {
    const p = await this.ensurePool();
    const res = await p.query(`SELECT payload FROM roadblocks_state WHERE id = 'main'`);
    if (!res.rows.length) return null;
    return res.rows[0].payload as DbStateSnapshot;
  }

  public async save(state: DbStateSnapshot): Promise<void> {
    const p = await this.ensurePool();
    await p.query(
      `INSERT INTO roadblocks_state (id, payload, updated_at) VALUES ('main', $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [JSON.stringify(state)]
    );
  }
}

export class RoadblocksRepository {
  public state: DbStateSnapshot;
  private backend: PersistenceBackend;
  private saveTimer: NodeJS.Timeout | null = null;

  private constructor(backend: PersistenceBackend, state: DbStateSnapshot) {
    this.backend = backend;
    this.state = state;
  }

  public get storageKind(): 'local-file' | 'postgres' {
    return this.backend.kind;
  }

  public static async init(): Promise<RoadblocksRepository> {
    const dbUrl = process.env.DATABASE_URL?.trim();
    const dataPath = process.env.ROADBLOCKS_DB_PATH || path.resolve(process.cwd(), 'data', 'roadblocks.json');

    let backend: PersistenceBackend;
    if (dbUrl) {
      try {
        const pgBackend = new PostgresBackend(dbUrl);
        await pgBackend.load();
        backend = pgBackend;
      } catch (err) {
        console.warn('[RoadblocksDB] Postgres init failed, falling back to local file store:', (err as Error).message);
        backend = new LocalFileBackend(dataPath);
      }
    } else {
      backend = new LocalFileBackend(dataPath);
    }

    const loaded = await backend.load();
    const initial = createInitialState();
    const merged: DbStateSnapshot = loaded
      ? {
          ...initial,
          ...loaded,
          // Always ensure official system accounts exist idempotently
          users: { ...(loaded.users || {}), ...initial.users },
          sessions: loaded.sessions || {},
          places: loaded.places || {},
          customCatalog: loaded.customCatalog || {},
          friendships: Array.isArray(loaded.friendships) ? loaded.friendships : [],
          feed: Array.isArray(loaded.feed) ? loaded.feed : [],
          notifications: Array.isArray(loaded.notifications) ? loaded.notifications : [],
          highScores: loaded.highScores || {},
          guestbook: loaded.guestbook || {},
          itemComments: loaded.itemComments || {},
          officialCounters: loaded.officialCounters || {},
          catalogSales: loaded.catalogSales || {},
        }
      : initial;

    const repo = new RoadblocksRepository(backend, merged);
    await repo.flushNow();
    return repo;
  }

  public scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushNow().catch((e) => console.error('[RoadblocksDB] save error:', e));
    }, 150);
  }

  public async flushNow(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.backend.save(this.state);
  }

  public async reloadFromBackend(): Promise<void> {
    if (this.backend.kind !== 'postgres') return;
    try {
      const loaded = await this.backend.load();
      if (loaded) {
        const initial = createInitialState();
        this.state = {
          ...initial,
          ...loaded,
          users: { ...(loaded.users || {}), ...initial.users },
          sessions: loaded.sessions || {},
          places: loaded.places || {},
          customCatalog: loaded.customCatalog || {},
          friendships: Array.isArray(loaded.friendships) ? loaded.friendships : [],
          feed: Array.isArray(loaded.feed) ? loaded.feed : [],
          notifications: Array.isArray(loaded.notifications) ? loaded.notifications : [],
          highScores: loaded.highScores || {},
          guestbook: loaded.guestbook || {},
          itemComments: loaded.itemComments || {},
          officialCounters: loaded.officialCounters || {},
          catalogSales: loaded.catalogSales || {},
        };
      }
    } catch (err) {
      console.warn('[RoadblocksDB] reload failed:', (err as Error).message);
    }
  }

  public findUserByUsername(username: string): UserRecord | undefined {
    const low = username.trim().toLowerCase();
    return Object.values(this.state.users).find((u) => u.usernameLower === low);
  }

  public findUserById(id: string): UserRecord | undefined {
    return this.state.users[id];
  }

  public createUser(username: string, password: string, starterPresetIdx = 0): UserRecord {
    const clean = username.trim();
    if (!/^[A-Za-z0-9_]{3,18}$/.test(clean)) {
      throw new Error('Username must be 3–18 characters (letters, numbers, underscore).');
    }
    if (password.length < 4) {
      throw new Error('Password must be at least 4 characters.');
    }
    if (this.findUserByUsername(clean)) {
      throw new Error('That username is already taken.');
    }
    const { salt, hash } = hashPassword(password);
    const preset = CLASSIC_AVATAR_PRESETS[starterPresetIdx % CLASSIC_AVATAR_PRESETS.length] || { config: defaultAvatar() };
    const id = 'usr-' + crypto.randomBytes(6).toString('hex');
    const user: UserRecord = {
      id,
      username: clean,
      usernameLower: clean.toLowerCase(),
      isOfficial: false,
      passwordHash: hash,
      salt,
      createdAt: Date.now(),
      lastLoginDate: todayUtc(),
      tix: 80,
      roadbux: 15,
      bio: `Hi, I'm ${clean}! Welcome to my Roadblocks profile.`,
      statusBlurb: 'Exploring Roadblocks!',
      avatar: sanitizeAvatar(preset.config),
      customTShirtId: null,
      ownedHats: [0, 1, 2],
      ownedFaces: [0, 1, 2, 3, 4, 5],
      ownedTShirts: [0, 1, 2, 3, 4, 5],
      ownedCustomTShirts: [],
      badges: {},
      favorites: [],
      votes: {},
      stats: {
        totalWins: 0,
        totalKos: 0,
        roundsPlayed: 0,
        obbyBestSec: null,
        visitsByPlace: {},
        recentlyPlayed: [],
      },
    };
    this.state.users[id] = user;
    this.addNotification(id, 'stipend', 'Welcome to Roadblocks! You received +15 Daily Tix.');
    this.scheduleSave();
    return user;
  }

  public createSession(userId: string): string {
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    this.state.sessions[token] = {
      token,
      userId,
      createdAt: now,
      expiresAt: now + 30 * 86400_000,
    };
    this.scheduleSave();
    return token;
  }

  public getUserByToken(token: string | undefined): UserRecord | null {
    if (!token) return null;
    const sess = this.state.sessions[token];
    if (!sess) return null;
    if (sess.expiresAt < Date.now()) {
      delete this.state.sessions[token];
      this.scheduleSave();
      return null;
    }
    const u = this.state.users[sess.userId] || null;
    return u && !u.isOfficial ? u : null;
  }

  public deleteSession(token: string): void {
    if (this.state.sessions[token]) {
      delete this.state.sessions[token];
      this.scheduleSave();
    }
  }

  public claimDailyStipend(user: UserRecord): boolean {
    const today = todayUtc();
    if (user.lastLoginDate !== today) {
      user.lastLoginDate = today;
      user.tix += 15;
      this.addNotification(user.id, 'stipend', 'Daily Login Bonus: +15 Tix awarded!');
      this.scheduleSave();
      return true;
    }
    return false;
  }

  public addNotification(userId: string, type: NotificationRecord['type'], text: string): NotificationRecord {
    const rec: NotificationRecord = {
      id: 'ntf-' + crypto.randomBytes(5).toString('hex'),
      userId,
      type,
      text,
      read: false,
      createdAt: Date.now(),
    };
    this.state.notifications.unshift(rec);
    if (this.state.notifications.length > 500) this.state.notifications.length = 500;
    this.scheduleSave();
    return rec;
  }

  public addFeedPost(user: UserRecord, text: string): FeedPostRecord {
    const post: FeedPostRecord = {
      id: 'feed-' + crypto.randomBytes(5).toString('hex'),
      userId: user.id,
      username: user.username,
      avatar: { ...user.avatar },
      text: text.trim().slice(0, 220),
      createdAt: Date.now(),
    };
    this.state.feed.unshift(post);
    if (this.state.feed.length > 100) this.state.feed.length = 100;
    this.scheduleSave();
    return post;
  }

  public getFriendshipsFor(userId: string): FriendshipRecord[] {
    return this.state.friendships.filter((f) => f.fromUserId === userId || f.toUserId === userId);
  }

  public upsertPlace(place: PublishedPlaceRecord): PublishedPlaceRecord {
    this.state.places[place.id] = place;
    this.scheduleSave();
    return place;
  }

  public addCustomCatalogItem(item: CustomCatalogItem): CustomCatalogItem {
    this.state.customCatalog[item.id] = item;
    this.scheduleSave();
    return item;
  }

  public addGuestbookEntry(placeId: string, author: string, avatar: AvatarConfig, text: string): GuestbookRecord {
    const entry: GuestbookRecord = {
      id: 'gb-' + crypto.randomBytes(5).toString('hex'),
      author,
      avatar: { ...avatar },
      text: text.trim().slice(0, 220),
      ts: Date.now(),
    };
    const list = this.state.guestbook[placeId] || [];
    list.unshift(entry);
    this.state.guestbook[placeId] = list.slice(0, 30);
    this.scheduleSave();
    return entry;
  }

  public addItemComment(itemId: string, author: string, avatar: AvatarConfig, text: string): ItemCommentRecord {
    const entry: ItemCommentRecord = {
      id: 'ic-' + crypto.randomBytes(5).toString('hex'),
      itemId,
      author,
      avatar: { ...avatar },
      text: text.trim().slice(0, 220),
      ts: Date.now(),
    };
    const list = this.state.itemComments[itemId] || [];
    list.unshift(entry);
    this.state.itemComments[itemId] = list.slice(0, 30);
    this.scheduleSave();
    return entry;
  }

  public addHighScore(placeId: string, name: string, scoreLabel: string, value: number, lowerIsBetter: boolean): void {
    const list: HighScoreRecord[] = [...(this.state.highScores[placeId] || [])];
    const now = new Date();
    const date = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
    list.push({ name, scoreLabel, value, date });
    list.sort((a, b) => (lowerIsBetter ? a.value - b.value : b.value - a.value));
    this.state.highScores[placeId] = list.slice(0, 10);
    this.scheduleSave();
  }
}
