// Clean Repository Layer for Roadblocks Backend.
// Supports:
//   1. Zero-config local atomic JSON persistence (./data/roadblocks.json) out of the box
//   2. Cloud PostgreSQL (process.env.DATABASE_URL, e.g. Neon or Supabase) via dynamic 'pg' import
// Seeds ONLY the 3 official non-loginable system accounts (Roadblocks, Klautthe, Jemni)
// with ZERO fake stats, fake comments, fake scores, or fake feed posts.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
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
  PrivateMessageRecord,
} from './types';
import { isUserBanned } from './types';
import {
  STARTER_TIX,
  STARTER_ROADBUX,
  createDailyQuestState,
  ensureDailyQuestState,
  ensureDailyEconomyState,
} from '../src/platform/quests';
import {
  CLASSIC_AVATAR_PRESETS,
  OFFICIAL_ACCOUNTS,
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  isItemFree,
  defaultAvatar,
  sanitizeAvatar,
  registerLiveItems,
  type AvatarConfig,
  type OfficialAccountSpec,
} from '../src/engine/avatar';
import { bootstrapLimitedCatalog, finalizeDueLimiteds } from './economy';

export function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(password, s, 64).toString('hex');
  return { salt: s, hash: h };
}

export const MAX_PASSWORD_LENGTH = 128;
export const MAX_BLOCKED_USERS = 200;
export const MAX_GLOBAL_NOTIFICATIONS = 2000;
export const MAX_GLOBAL_MESSAGES = 2000;
export const MAX_SESSIONS_PER_USER = 10;
export const MAX_SESSIONS_GLOBAL = 2000;

function mergeUsersWithOfficials(
  loadedUsers: Record<string, UserRecord> | undefined,
  initialUsers: Record<string, UserRecord>
): { users: Record<string, UserRecord>; seededMissing: boolean } {
  const users: Record<string, UserRecord> = { ...(loadedUsers || {}) };
  let seededMissing = false;
  for (const [id, specUser] of Object.entries(initialUsers)) {
    if (!Object.prototype.hasOwnProperty.call(users, id) || !users[id]) {
      users[id] = specUser;
      seededMissing = true;
    } else {
      users[id] = {
        ...specUser,
        ...users[id],
        id: specUser.id,
        isOfficial: true,
        passwordHash: '',
        salt: '',
      };
    }
  }
  return { users, seededMissing };
}

function serializeStateWithoutPlaces(state: DbStateSnapshot): string {
  return JSON.stringify({ ...state, places: {} });
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  if (!salt || !expectedHash || password.length > MAX_PASSWORD_LENGTH) return false;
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
    ownedGamepasses: [],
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
    messages: [],
    limitedMeta: {},
    limitedInstances: {},
    trades: {},
    gamepasses: {},
    placeDailyVisitors: {},
  };
}

export interface PlacePersistenceOps {
  dirtyIds: ReadonlySet<string>;
  deletedIds: ReadonlySet<string>;
}

export interface PersistenceBackend {
  load(): Promise<DbStateSnapshot | null>;
  save(state: DbStateSnapshot, placeOps?: PlacePersistenceOps): Promise<void>;
  readonly kind: 'local-file' | 'postgres';
}

export class LocalFileBackend implements PersistenceBackend {
  public readonly kind = 'local-file' as const;
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  public async load(): Promise<DbStateSnapshot | null> {
    if (!fs.existsSync(this.filePath)) return null;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      return JSON.parse(raw) as DbStateSnapshot;
    } catch (err) {
      throw new Error(`Failed to load Roadblocks database file "${this.filePath}": ${(err as Error).message}`);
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

export type PgQueryable = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  connect?: () => Promise<{
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
    release: () => void;
  }>;
};

export function pgSslOption(url: string): boolean | { rejectUnauthorized: boolean } {
  let hostname = '';
  let sslModeDisable = false;
  try {
    const parsed = new URL(url);
    hostname = parsed.hostname.toLowerCase();
    const sslmode = parsed.searchParams.get('sslmode');
    sslModeDisable = typeof sslmode === 'string' && sslmode.toLowerCase() === 'disable';
  } catch {
    sslModeDisable = /[?&]sslmode=disable(?:&|$)/i.test(url);
  }
  if (
    sslModeDisable ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.flycast')
  ) {
    return false;
  }
  return { rejectUnauthorized: process.env.PGSSL_INSECURE !== '1' };
}

export interface PgStateLockHandle {
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}

export class PostgresBackend implements PersistenceBackend {
  public readonly kind = 'postgres' as const;
  private static readonly STATE_LOCK_KEY = 726266757365;
  private url: string;
  private pool: PgQueryable | null = null;
  private tablesReady = false;
  private pendingLegacyMigrationIds = new Set<string>();
  private activeTx: {
    q: Pick<PgQueryable, 'query'>;
    client: { query: PgQueryable['query']; release: () => void } | null;
    ended: boolean;
  } | null = null;

  constructor(url: string, injectedPool?: PgQueryable) {
    this.url = url;
    if (injectedPool) this.pool = injectedPool;
  }

  private async ensurePool(): Promise<PgQueryable> {
    if (!this.pool) {
      const pool = new Pool({
        connectionString: this.url,
        max: 5,
        ssl: pgSslOption(this.url),
      });
      pool.on('error', () => {});
      this.pool = pool;
    }
    if (!this.tablesReady) {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS roadblocks_state (
          id TEXT PRIMARY KEY,
          payload JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS roadblocks_places (
          id TEXT PRIMARY KEY,
          payload JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      this.tablesReady = true;
    }
    return this.pool;
  }

  public hasPendingLegacyMigration(): boolean {
    return this.pendingLegacyMigrationIds.size > 0;
  }

  /** Shared pool for sibling stores (DataStore); creates it and the base tables on first call. */
  public async getPool(): Promise<PgQueryable> {
    return this.ensurePool();
  }

  public async beginStateLock(): Promise<PgStateLockHandle> {
    const p = await this.ensurePool();
    if (this.activeTx && !this.activeTx.ended) {
      return {
        commit: async () => {},
        rollback: async () => {},
      };
    }
    const client = typeof p.connect === 'function' ? await p.connect() : null;
    const q = client || p;
    try {
      await q.query('BEGIN');
      await q.query('SELECT pg_advisory_xact_lock($1)', [PostgresBackend.STATE_LOCK_KEY]);
    } catch (err) {
      try { await q.query('ROLLBACK'); } catch { /* ignore */ }
      client?.release();
      throw err;
    }
    const tx = { q, client, ended: false };
    this.activeTx = tx;
    const finish = async (cmd: 'COMMIT' | 'ROLLBACK') => {
      if (tx.ended) return;
      tx.ended = true;
      if (this.activeTx === tx) this.activeTx = null;
      try {
        await tx.q.query(cmd);
      } finally {
        tx.client?.release();
      }
    };
    return {
      commit: () => finish('COMMIT'),
      rollback: async () => {
        try { await finish('ROLLBACK'); } catch { /* ignore rollback error */ }
      },
    };
  }

  public async load(): Promise<DbStateSnapshot | null> {
    const q = this.activeTx && !this.activeTx.ended ? this.activeTx.q : await this.ensurePool();
    const res = await q.query(`SELECT payload FROM roadblocks_state WHERE id = 'main'`);
    const placesRes = await q.query(`SELECT id, payload FROM roadblocks_places`);
    if (!res.rows.length && !placesRes.rows.length) return null;

    const base = (res.rows[0]?.payload || {}) as DbStateSnapshot;
    const legacyPlaces = base.places && typeof base.places === 'object' ? base.places : {};
    const mergedPlaces: Record<string, PublishedPlaceRecord> = { ...legacyPlaces };
    for (const id of Object.keys(legacyPlaces)) {
      this.pendingLegacyMigrationIds.add(id);
    }
    for (const row of placesRes.rows) {
      const id = String(row.id);
      if (row.payload && typeof row.payload === 'object') {
        mergedPlaces[id] = row.payload as PublishedPlaceRecord;
      }
    }
    return { ...base, places: mergedPlaces };
  }

  public async save(state: DbStateSnapshot, placeOps?: PlacePersistenceOps): Promise<void> {
    const p = await this.ensurePool();
    const deleted = placeOps?.deletedIds;
    const toUpsert = new Set<string>(this.pendingLegacyMigrationIds);
    if (placeOps?.dirtyIds) {
      for (const id of placeOps.dirtyIds) toUpsert.add(id);
    }
    if (deleted) {
      for (const id of deleted) toUpsert.delete(id);
    }

    const writeAll = async (q: Pick<PgQueryable, 'query'>) => {
      for (const id of toUpsert) {
        const rec = state.places[id];
        if (!rec) continue;
        await q.query(
          `INSERT INTO roadblocks_places (id, payload, updated_at) VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
          [id, JSON.stringify(rec)]
        );
      }
      if (deleted) {
        for (const id of deleted) {
          await q.query(`DELETE FROM roadblocks_places WHERE id = $1`, [id]);
        }
      }

      const stateWithoutPlaces: DbStateSnapshot = { ...state, places: {} };
      await q.query(
        `INSERT INTO roadblocks_state (id, payload, updated_at) VALUES ('main', $1::jsonb, NOW())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [JSON.stringify(stateWithoutPlaces)]
      );
      this.pendingLegacyMigrationIds.clear();
    };

    if (this.activeTx && !this.activeTx.ended) {
      await writeAll(this.activeTx.q);
      return;
    }

    const client = typeof p.connect === 'function' ? await p.connect() : null;
    const q = client || p;
    try {
      await q.query('BEGIN');
      await q.query('SELECT pg_advisory_xact_lock($1)', [PostgresBackend.STATE_LOCK_KEY]);
      await writeAll(q);
      await q.query('COMMIT');
    } catch (err) {
      try { await q.query('ROLLBACK'); } catch { /* ignore rollback error */ }
      throw err;
    } finally {
      client?.release();
    }
  }
}

export class RoadblocksRepository {
  public state: DbStateSnapshot;
  private backend: PersistenceBackend;
  private saveTimer: NodeJS.Timeout | null = null;
  private dirtyState = false;
  private flushChain: Promise<void> = Promise.resolve();
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private mutationLockContext = new AsyncLocalStorage<'middleware' | 'economy' | 'reload'>();
  private dirtyPlaceRev = new Map<string, number>();
  private deletedPlaceRev = new Map<string, number>();
  private placeRevSeq = 0;
  private lastSyncedStateJson: string | null = null;

  private constructor(backend: PersistenceBackend, state: DbStateSnapshot) {
    this.backend = backend;
    this.state = state;
  }

  public takeStateSnapshot(): {
    state: DbStateSnapshot;
    dirtyState: boolean;
    dirtyPlaceRev: Map<string, number>;
    deletedPlaceRev: Map<string, number>;
  } {
    return {
      state: structuredClone(this.state),
      dirtyState: this.dirtyState,
      dirtyPlaceRev: new Map(this.dirtyPlaceRev),
      deletedPlaceRev: new Map(this.deletedPlaceRev),
    };
  }

  public restoreStateSnapshot(snap: {
    state: DbStateSnapshot;
    dirtyState: boolean;
    dirtyPlaceRev: Map<string, number>;
    deletedPlaceRev: Map<string, number>;
  }): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.state = snap.state;
    this.dirtyState = snap.dirtyState;
    this.dirtyPlaceRev = new Map(snap.dirtyPlaceRev);
    this.deletedPlaceRev = new Map(snap.deletedPlaceRev);
    registerLiveItems(this.state.liveItems || []);
  }

  public isDirty(): boolean {
    return this.dirtyState || this.saveTimer !== null || this.dirtyPlaceRev.size > 0 || this.deletedPlaceRev.size > 0;
  }

  public isSingleInstance(): boolean {
    return process.env.ROADBLOCKS_SINGLE_INSTANCE === '1';
  }

  public async waitForMutationQueue(): Promise<void> {
    await this.mutationQueue;
  }

  public async acquireMutationLock(): Promise<() => void> {
    let release!: () => void;
    const prev = this.mutationQueue;
    this.mutationQueue = new Promise<void>((r) => { release = r; });
    await prev;
    return release;
  }

  public runWithMutationLockContext<T>(fn: () => T): T {
    return this.mutationLockContext.run('middleware', fn);
  }

  public async beginPgStateLock(): Promise<PgStateLockHandle | null> {
    if (!(this.backend instanceof PostgresBackend) || this.isSingleInstance()) return null;
    return this.backend.beginStateLock();
  }

  /**
   * Serializes economy mutations and flushes immediately.
   * In multi-instance Postgres mode, wraps read-modify-write in a pg_advisory_xact_lock transaction.
   */
  public async withEconomyLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const ctx = this.mutationLockContext.getStore();
    const execute = async () => {
      if (this.isDirty()) {
        await this.flushNow();
      }
      const needTx = !this.isSingleInstance() && ctx !== 'middleware';
      const tx = needTx ? await this.beginPgStateLock() : null;
      let rollbackSnap: ReturnType<RoadblocksRepository['takeStateSnapshot']> | null = null;
      try {
        // In single-instance mode, in-memory state is authoritative; reloading would race with concurrent mutations.
        // When already inside the serverless /api middleware lock, reloadFromBackend() has already run for this request.
        if (needTx) {
          await this.reloadFromBackend({ throwOnError: true });
        }
        rollbackSnap = this.takeStateSnapshot();
        finalizeDueLimiteds(this.state);
        const result = await fn();
        await this.flushNow();
        if (tx) await tx.commit();
        return result;
      } catch (err) {
        if (rollbackSnap) {
          this.restoreStateSnapshot(rollbackSnap);
        }
        if (tx) await tx.rollback();
        throw err;
      }
    };
    if (ctx) {
      return execute();
    }
    const run = this.mutationQueue.then(() => this.mutationLockContext.run('economy', execute));
    this.mutationQueue = run.catch(() => {});
    return run;
  }

  public get storageKind(): 'local-file' | 'postgres' {
    return this.backend.kind;
  }

  /** Returns the Postgres pool when the active backend is Postgres, else null (file/memory mode). */
  public async getPgPool(): Promise<PgQueryable | null> {
    return this.backend instanceof PostgresBackend ? this.backend.getPool() : null;
  }

  private static normalizeLoadedState(loaded: DbStateSnapshot): { state: DbStateSnapshot; seededMissingOfficials: boolean } {
    const initial = createInitialState();
    const { users, seededMissing } = mergeUsersWithOfficials(loaded.users, initial.users);
    const state: DbStateSnapshot = {
      ...initial,
      ...loaded,
      users,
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
      messages: Array.isArray(loaded.messages) ? loaded.messages : [],
      limitedMeta: loaded.limitedMeta || {},
      limitedInstances: loaded.limitedInstances || {},
      trades: loaded.trades || {},
      gamepasses: loaded.gamepasses && typeof loaded.gamepasses === 'object' && !Array.isArray(loaded.gamepasses) ? loaded.gamepasses : {},
      placeDailyVisitors: loaded.placeDailyVisitors && typeof loaded.placeDailyVisitors === 'object' && !Array.isArray(loaded.placeDailyVisitors) ? loaded.placeDailyVisitors : {},
    };
    return { state, seededMissingOfficials: seededMissing };
  }

  public static async initWithBackend(backend: PersistenceBackend): Promise<RoadblocksRepository> {
    const tx = backend instanceof PostgresBackend ? await backend.beginStateLock() : null;
    try {
      const loaded = await backend.load();
      let mutated = !loaded;
      let merged: DbStateSnapshot;
      if (loaded) {
        const norm = RoadblocksRepository.normalizeLoadedState(loaded);
        merged = norm.state;
        if (norm.seededMissingOfficials) mutated = true;
      } else {
        merged = createInitialState();
      }

      const repo = new RoadblocksRepository(backend, merged);
      if (loaded) {
        repo.lastSyncedStateJson = serializeStateWithoutPlaces(loaded);
      }
      if (backend instanceof PostgresBackend && backend.hasPendingLegacyMigration()) {
        mutated = true;
      }
      registerLiveItems(repo.state.liveItems || []);
      if (bootstrapLimitedCatalog(repo.state)) mutated = true;
      if (finalizeDueLimiteds(repo.state)) mutated = true;
      if (repo.pruneExpiredSessions() > 0) mutated = true;
      if (mutated || repo.isDirty()) {
        await repo.flushNow();
      }
      if (tx) await tx.commit();
      return repo;
    } catch (err) {
      if (tx) await tx.rollback();
      throw err;
    }
  }

  public static async init(): Promise<RoadblocksRepository> {
    const dbUrl = process.env.DATABASE_URL?.trim();
    const dataPath = process.env.ROADBLOCKS_DB_PATH || path.resolve(process.cwd(), 'data', 'roadblocks.json');

    if (dbUrl) {
      try {
        return await RoadblocksRepository.initWithBackend(new PostgresBackend(dbUrl));
      } catch (err) {
        console.warn('[RoadblocksDB] Postgres init failed, falling back to local file store:', (err as Error).message);
      }
    }
    return RoadblocksRepository.initWithBackend(new LocalFileBackend(dataPath));
  }

  public markPlaceDirty(placeId: string): void {
    this.deletedPlaceRev.delete(placeId);
    this.dirtyPlaceRev.set(placeId, ++this.placeRevSeq);
  }

  public scheduleSave(): void {
    this.dirtyState = true;
    // Inside an active middleware or economy lock in multi-instance Postgres mode,
    // the caller flushes synchronously before committing; do not arm a background timer.
    if (this.backend.kind === 'postgres' && !this.isSingleInstance() && this.mutationLockContext.getStore()) {
      return;
    }
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.backend.kind === 'postgres' && !this.isSingleInstance()) {
        this.acquireMutationLock()
          .then(async (release) => {
            try {
              await this.mutationLockContext.run('economy', async () => {
                if (!this.isDirty()) return;
                const tx = await this.beginPgStateLock();
                try {
                  const remote = await this.backend.load();
                  const remoteJson = remote ? serializeStateWithoutPlaces(remote) : null;
                  if (remote && this.lastSyncedStateJson !== null && remoteJson !== this.lastSyncedStateJson) {
                    // Another isolate committed newer state; avoid overwriting newer commits with stale snapshot.
                    console.warn('[RoadblocksDB] skipped stale debounced save; reloaded fresher Postgres state');
                    this.applyLoadedSnapshot(remote);
                    if (tx) await tx.commit();
                    return;
                  }
                  await this.flushNow();
                  if (tx) await tx.commit();
                } catch (err) {
                  if (tx) await tx.rollback();
                  throw err;
                }
              });
            } finally {
              release();
            }
          })
          .catch((e) => console.error('[RoadblocksDB] save error:', e));
        return;
      }
      this.flushNow().catch((e) => console.error('[RoadblocksDB] save error:', e));
    }, 150);
  }

  public async flushNow(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const run = this.flushChain.then(async () => {
      if (this.saveTimer) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      const dirtySnapshot = new Map(this.dirtyPlaceRev);
      const deletedSnapshot = new Map(this.deletedPlaceRev);
      this.dirtyState = false;
      try {
        await this.backend.save(this.state, {
          dirtyIds: new Set(dirtySnapshot.keys()),
          deletedIds: new Set(deletedSnapshot.keys()),
        });
        this.lastSyncedStateJson = serializeStateWithoutPlaces(this.state);
      } catch (err) {
        this.dirtyState = true;
        throw err;
      }
      for (const [id, rev] of dirtySnapshot) {
        if (this.dirtyPlaceRev.get(id) === rev) this.dirtyPlaceRev.delete(id);
      }
      for (const [id, rev] of deletedSnapshot) {
        if (this.deletedPlaceRev.get(id) === rev) this.deletedPlaceRev.delete(id);
      }
    });
    this.flushChain = run.catch(() => {});
    return run;
  }

  private applyLoadedSnapshot(loaded: DbStateSnapshot): void {
    this.dirtyPlaceRev.clear();
    this.deletedPlaceRev.clear();
    this.dirtyState = false;
    const norm = RoadblocksRepository.normalizeLoadedState(loaded);
    this.state = norm.state;
    this.lastSyncedStateJson = serializeStateWithoutPlaces(loaded);
    registerLiveItems(this.state.liveItems || []);
    bootstrapLimitedCatalog(this.state);
    finalizeDueLimiteds(this.state);
  }

  private async reloadFromBackendLocked(opts?: { throwOnError?: boolean }): Promise<void> {
    if (this.isDirty()) {
      await this.flushNow();
    }
    try {
      const loaded = await this.backend.load();
      if (loaded) {
        this.applyLoadedSnapshot(loaded);
      }
    } catch (err) {
      console.warn('[RoadblocksDB] reload failed:', (err as Error).message);
      if (opts?.throwOnError) throw err;
    }
  }

  public async reloadFromBackend(opts?: { throwOnError?: boolean }): Promise<void> {
    if (this.backend.kind !== 'postgres') return;
    if (this.mutationLockContext.getStore()) {
      await this.reloadFromBackendLocked(opts);
      return;
    }
    const release = await this.acquireMutationLock();
    try {
      await this.mutationLockContext.run('reload', () => this.reloadFromBackendLocked(opts));
    } finally {
      release();
    }
  }

  public findUserByUsername(username: string): UserRecord | undefined {
    const low = username.trim().toLowerCase();
    return Object.values(this.state.users).find((u) => u.usernameLower === low);
  }

  public findUserById(id: string): UserRecord | undefined {
    return Object.prototype.hasOwnProperty.call(this.state.users, id) ? this.state.users[id] : undefined;
  }

  public createUser(username: string, password: string, starterPresetIdx = 0): UserRecord {
    const clean = username.trim();
    if (!/^[A-Za-z0-9_]{3,18}$/.test(clean)) {
      throw new Error('Username must be 3–18 characters (letters, numbers, underscore).');
    }
    if (password.length < 4) {
      throw new Error('Password must be at least 4 characters.');
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
    }
    if (this.findUserByUsername(clean)) {
      throw new Error('That username is already taken.');
    }
    const { salt, hash } = hashPassword(password);
    const preset = CLASSIC_AVATAR_PRESETS[starterPresetIdx % CLASSIC_AVATAR_PRESETS.length] || { config: defaultAvatar() };
    const startAv = sanitizeAvatar(preset.config);
    const startHat = HAT_DEFS.find((h) => h.id === startAv.hat);
    const startFace = FACE_DEFS.find((f) => f.id === startAv.face);
    const startTShirt = TSHIRT_DEFS.find((t) => t.id === startAv.tshirt);
    if (!startHat || !isItemFree(startHat)) startAv.hat = 0;
    if (!startFace || !isItemFree(startFace)) startAv.face = 0;
    if (!startTShirt || !isItemFree(startTShirt)) startAv.tshirt = 0;
    const id = 'usr-' + crypto.randomBytes(6).toString('hex');
    const today = todayUtc();
    const user: UserRecord = {
      id,
      username: clean,
      usernameLower: clean.toLowerCase(),
      isOfficial: false,
      passwordHash: hash,
      salt,
      createdAt: Date.now(),
      lastLoginDate: today,
      lastActivePlayDate: '',
      loginStreak: 0,
      dailyQuests: createDailyQuestState(today),
      dailyEconomy: ensureDailyEconomyState(undefined, today),
      savedOutfits: [],
      tix: STARTER_TIX,
      roadbux: STARTER_ROADBUX,
      bio: `Hi, I'm ${clean}! Welcome to my Roadblocks profile.`,
      statusBlurb: 'Exploring Roadblocks!',
      avatar: startAv,
      customTShirtId: null,
      ownedHats: [0, 1, 2],
      ownedFaces: [0, 1, 2, 3, 4, 5],
      ownedTShirts: [0, 1, 2, 3, 4, 5],
      ownedCustomTShirts: [],
      ownedGamepasses: [],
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
      blockedUsers: [],
    };
    this.state.users[id] = user;
    this.addNotification(id, 'stipend', 'Welcome to Roadblocks! Play matches and complete Daily Quests to earn Tix and Roadbux.');
    this.scheduleSave();
    return user;
  }

  public pruneExpiredSessions(now = Date.now()): number {
    let removed = 0;
    for (const [tok, sess] of Object.entries(this.state.sessions)) {
      if (!sess || sess.expiresAt < now || !this.state.users[sess.userId]) {
        delete this.state.sessions[tok];
        removed++;
      }
    }
    if (removed > 0) this.scheduleSave();
    return removed;
  }

  public createSession(userId: string): string {
    const now = Date.now();
    this.pruneExpiredSessions(now);
    const token = crypto.randomBytes(24).toString('hex');
    this.state.sessions[token] = {
      token,
      userId,
      createdAt: now,
      expiresAt: now + 30 * 86400_000,
    };
    const userSessions = Object.entries(this.state.sessions)
      .filter(([, s]) => s && s.userId === userId)
      .sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (userSessions.length > MAX_SESSIONS_PER_USER) {
      const oldest = userSessions.shift();
      if (oldest) delete this.state.sessions[oldest[0]];
    }
    const allSessions = Object.entries(this.state.sessions);
    if (allSessions.length > MAX_SESSIONS_GLOBAL) {
      allSessions.sort((a, b) => (a[1]?.createdAt || 0) - (b[1]?.createdAt || 0));
      const overflow = allSessions.length - MAX_SESSIONS_GLOBAL;
      for (let i = 0; i < overflow; i++) {
        delete this.state.sessions[allSessions[i][0]];
      }
    }
    this.scheduleSave();
    return token;
  }

  public getUserByToken(token: string | undefined): UserRecord | null {
    if (!token || !Object.prototype.hasOwnProperty.call(this.state.sessions, token)) return null;
    const sess = this.state.sessions[token];
    if (!sess) return null;
    if (sess.expiresAt < Date.now()) {
      if (this.backend.kind !== 'postgres' || this.isSingleInstance() || this.mutationLockContext.getStore()) {
        delete this.state.sessions[token];
        this.scheduleSave();
      }
      return null;
    }
    const u = this.state.users[sess.userId] || null;
    if (!u || isUserBanned(u)) return null;
    if (u.isOfficial && !process.env.OFFICIAL_ADMIN_PASSWORD) return null;
    return u;
  }

  public deleteSession(token: string): void {
    if (this.state.sessions[token]) {
      delete this.state.sessions[token];
      this.scheduleSave();
    }
  }

  public changeUserPassword(
    user: UserRecord,
    currentPassword: string,
    newPassword: string,
    currentToken?: string,
    revokeOtherSessions = false
  ): { ok: true; revokedSessions: number } | { ok: false; status: number; error: string } {
    if (user.isOfficial) {
      return { ok: false, status: 403, error: 'Official system accounts cannot change password via API.' };
    }
    if (currentPassword.length > MAX_PASSWORD_LENGTH || !verifyPassword(currentPassword, user.salt, user.passwordHash)) {
      return { ok: false, status: 403, error: 'Current password is incorrect.' };
    }
    if (newPassword.length < 4) {
      return { ok: false, status: 400, error: 'New password must be at least 4 characters.' };
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      return { ok: false, status: 400, error: `New password must be at most ${MAX_PASSWORD_LENGTH} characters.` };
    }
    if (newPassword === currentPassword) {
      return { ok: false, status: 400, error: 'New password must be different from current password.' };
    }
    const { salt, hash } = hashPassword(newPassword);
    user.salt = salt;
    user.passwordHash = hash;
    let revokedSessions = 0;
    if (revokeOtherSessions) {
      for (const [tok, sess] of Object.entries(this.state.sessions)) {
        if (sess && sess.userId === user.id && tok !== currentToken) {
          delete this.state.sessions[tok];
          revokedSessions++;
        }
      }
    }
    this.scheduleSave();
    return { ok: true, revokedSessions };
  }

  public ensureBlockedUsers(user: UserRecord): string[] {
    if (!Array.isArray(user.blockedUsers)) {
      user.blockedUsers = [];
    }
    return user.blockedUsers;
  }

  public isBlockedBetween(userA: UserRecord | undefined, userB: UserRecord | undefined): boolean {
    if (!userA || !userB) return false;
    const aBlocked = Array.isArray(userA.blockedUsers) ? userA.blockedUsers : [];
    const bBlocked = Array.isArray(userB.blockedUsers) ? userB.blockedUsers : [];
    return aBlocked.includes(userB.id) || bBlocked.includes(userA.id);
  }

  public blockUser(user: UserRecord, targetUserId: string): { ok: true; blockedUsers: string[] } | { ok: false; status: number; error: string } {
    const list = this.ensureBlockedUsers(user);
    if (!list.includes(targetUserId)) {
      if (list.length >= MAX_BLOCKED_USERS) {
        return { ok: false, status: 400, error: `Maximum of ${MAX_BLOCKED_USERS} blocked users reached.` };
      }
      list.push(targetUserId);
    }
    this.removeFriendship(user.id, targetUserId);
    this.scheduleSave();
    return { ok: true, blockedUsers: [...list] };
  }

  public unblockUser(user: UserRecord, targetUserId: string): string[] {
    const list = this.ensureBlockedUsers(user);
    const next = list.filter((id) => id !== targetUserId);
    if (next.length !== list.length) {
      user.blockedUsers = next;
      this.scheduleSave();
    }
    return [...user.blockedUsers!];
  }

  public ensureUserQuests(user: UserRecord) {
    user.dailyQuests = ensureDailyQuestState(user.dailyQuests, todayUtc());
    if (!Array.isArray(user.savedOutfits)) user.savedOutfits = [];
    if (typeof user.loginStreak !== 'number' || !Number.isFinite(user.loginStreak) || user.loginStreak < 0) {
      user.loginStreak = 0;
    }
    return user.dailyQuests;
  }

  public claimDailyStipend(user: UserRecord): boolean {
    this.ensureUserQuests(user);
    const today = todayUtc();
    let dirty = false;
    if (user.lastActivePlayDate === undefined) {
      const priorLoginDate = user.lastLoginDate || '';
      user.lastActivePlayDate = priorLoginDate;
      if (priorLoginDate === today && !user.dailyEconomy) {
        user.dailyEconomy = ensureDailyEconomyState(undefined, today, today);
      }
      dirty = true;
    }
    if (user.lastLoginDate !== today) {
      user.lastLoginDate = today;
      dirty = true;
    }
    if (dirty) {
      this.scheduleSave();
    }
    return false;
  }

  public addNotification(
    userId: string,
    type: NotificationRecord['type'],
    text: string,
    actorUsername?: string,
    linkHash?: string
  ): NotificationRecord {
    const rec: NotificationRecord = {
      id: 'ntf-' + crypto.randomBytes(5).toString('hex'),
      userId,
      type,
      text,
      read: false,
      createdAt: Date.now(),
      actorUsername,
      linkHash,
    };
    this.state.notifications.unshift(rec);
    let userCount = 0;
    this.state.notifications = this.state.notifications.filter((n) => {
      if (n.userId !== userId) return true;
      userCount++;
      return userCount <= 100;
    });
    if (this.state.notifications.length > MAX_GLOBAL_NOTIFICATIONS) {
      this.state.notifications.length = MAX_GLOBAL_NOTIFICATIONS;
    }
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

  public deleteFeedPost(postId: string, user: UserRecord): { ok: true } | { ok: false; status: number; error: string } {
    const idx = this.state.feed.findIndex((p) => p.id === postId);
    if (idx < 0) return { ok: false, status: 404, error: 'Feed post not found.' };
    if (this.state.feed[idx].userId !== user.id) {
      return { ok: false, status: 403, error: 'You can only delete your own feed posts.' };
    }
    this.state.feed.splice(idx, 1);
    this.scheduleSave();
    return { ok: true };
  }

  public getFriendshipsFor(userId: string): FriendshipRecord[] {
    return this.state.friendships.filter((f) => f.fromUserId === userId || f.toUserId === userId);
  }

  public upsertPlace(place: PublishedPlaceRecord): PublishedPlaceRecord {
    this.state.places[place.id] = place;
    this.markPlaceDirty(place.id);
    this.scheduleSave();
    return place;
  }

  /** Hard-deletes an account with its sessions, friendships, notifications and messages. Refuses if it still owns places. */
  public deleteUser(userId: string): boolean {
    const u = this.state.users[userId];
    if (!u || u.isOfficial) return false;
    if (Object.values(this.state.places).some((p) => p.creatorId === userId)) return false;
    delete this.state.users[userId];
    for (const [tok, s] of Object.entries(this.state.sessions)) if (s.userId === userId) delete this.state.sessions[tok];
    this.state.friendships = this.state.friendships.filter((f) => f.fromUserId !== userId && f.toUserId !== userId);
    this.state.notifications = this.state.notifications.filter((n) => n.userId !== userId);
    if (this.state.messages) this.state.messages = this.state.messages.filter((m) => m.fromUserId !== userId && m.toUserId !== userId);
    const reclaimOwnerId = OFFICIAL_ACCOUNTS[0]?.id || 'usr-roadblocks';
    if (this.state.limitedInstances) {
      for (const inst of Object.values(this.state.limitedInstances)) {
        if (inst && inst.ownerId === userId) {
          inst.ownerId = reclaimOwnerId;
          inst.resalePriceBux = null;
          inst.listedAt = null;
        }
      }
    }
    if (this.state.customCatalog) {
      for (const [cid, item] of Object.entries(this.state.customCatalog)) {
        if (!item || item.creatorId !== userId) continue;
        const ownedByOthers = Object.values(this.state.users).some(
          (other) => other && Array.isArray(other.ownedCustomTShirts) && other.ownedCustomTShirts.includes(cid)
        );
        if (ownedByOthers || (item.sales || 0) > 0) {
          item.creatorId = reclaimOwnerId;
        } else {
          delete this.state.customCatalog[cid];
        }
      }
    }
    this.state.feed = this.state.feed.filter((p) => p.userId !== userId);
    if (this.state.guestbook) {
      for (const [pid, list] of Object.entries(this.state.guestbook)) {
        if (!Array.isArray(list)) continue;
        this.state.guestbook[pid] = list.filter(
          (c) => c.authorId !== userId && !(!c.authorId && c.author.toLowerCase() === u.usernameLower)
        );
      }
    }
    if (this.state.itemComments) {
      for (const [iid, list] of Object.entries(this.state.itemComments)) {
        if (!Array.isArray(list)) continue;
        this.state.itemComments[iid] = list.filter(
          (c) => c.authorId !== userId && !(!c.authorId && c.author.toLowerCase() === u.usernameLower)
        );
      }
    }
    if (this.state.trades) {
      const now = Date.now();
      for (const tr of Object.values(this.state.trades)) {
        if (tr && tr.status === 'pending' && (tr.fromUserId === userId || tr.toUserId === userId)) {
          tr.status = 'cancelled';
          tr.updatedAt = now;
        }
      }
    }
    for (const other of Object.values(this.state.users)) {
      if (Array.isArray(other.blockedUsers) && other.blockedUsers.includes(userId)) {
        other.blockedUsers = other.blockedUsers.filter((id) => id !== userId);
      }
    }
    this.scheduleSave();
    return true;
  }

  public deletePlace(placeId: string, userId: string): boolean {
    const existing = Object.prototype.hasOwnProperty.call(this.state.places, placeId) ? this.state.places[placeId] : undefined;
    if (!existing || existing.creatorId !== userId) return false;
    delete this.state.places[placeId];
    this.dirtyPlaceRev.delete(placeId);
    this.deletedPlaceRev.set(placeId, ++this.placeRevSeq);
    delete this.state.guestbook[placeId];
    delete this.state.highScores[placeId];
    if (this.state.placeDailyVisitors && typeof this.state.placeDailyVisitors === 'object' && !Array.isArray(this.state.placeDailyVisitors)) {
      delete this.state.placeDailyVisitors[placeId];
    }
    const deletedPassIds = new Set<string>();
    if (this.state.gamepasses && typeof this.state.gamepasses === 'object' && !Array.isArray(this.state.gamepasses)) {
      for (const [gpId, gp] of Object.entries(this.state.gamepasses)) {
        if (gp && gp.placeId === placeId) {
          deletedPassIds.add(gpId);
          delete this.state.gamepasses[gpId];
        }
      }
    }
    for (const u of Object.values(this.state.users)) {
      if (u.favorites.includes(placeId)) {
        u.favorites = u.favorites.filter((x) => x !== placeId);
      }
      if (u.votes[placeId]) delete u.votes[placeId];
      if (Array.isArray(u.stats.recentlyPlayed) && u.stats.recentlyPlayed.includes(placeId)) {
        u.stats.recentlyPlayed = u.stats.recentlyPlayed.filter((x) => x !== placeId);
      }
      if (u.stats.visitsByPlace && u.stats.visitsByPlace[placeId] !== undefined) {
        delete u.stats.visitsByPlace[placeId];
      }
      if (deletedPassIds.size > 0 && Array.isArray(u.ownedGamepasses)) {
        u.ownedGamepasses = u.ownedGamepasses.filter((id) => !deletedPassIds.has(id));
      }
    }
    this.scheduleSave();
    return true;
  }

  public removeFriendship(userId: string, otherUserId: string): boolean {
    const before = this.state.friendships.length;
    this.state.friendships = this.state.friendships.filter(
      (f) => !((f.fromUserId === userId && f.toUserId === otherUserId) || (f.fromUserId === otherUserId && f.toUserId === userId))
    );
    if (this.state.friendships.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  public cancelOutgoingFriendRequest(userId: string, targetOrRequestId: string): boolean {
    const idx = this.state.friendships.findIndex(
      (f) => f.status === 'pending' && f.fromUserId === userId && (f.toUserId === targetOrRequestId || f.id === targetOrRequestId)
    );
    if (idx < 0) return false;
    this.state.friendships.splice(idx, 1);
    this.scheduleSave();
    return true;
  }

  public addMessage(fromUser: UserRecord, toUser: UserRecord, subject: string, body: string): PrivateMessageRecord {
    if (!Array.isArray(this.state.messages)) this.state.messages = [];
    const msg: PrivateMessageRecord = {
      id: 'pm-' + crypto.randomBytes(6).toString('hex'),
      fromUserId: fromUser.id,
      fromUsername: fromUser.username,
      toUserId: toUser.id,
      toUsername: toUser.username,
      subject: subject.trim().slice(0, 80) || '(No Subject)',
      body: body.trim().slice(0, 600),
      read: false,
      createdAt: Date.now(),
    };
    this.state.messages.unshift(msg);
    let toCount = 0;
    this.state.messages = this.state.messages.filter((m) => {
      if (m.toUserId !== toUser.id) return true;
      toCount++;
      return toCount <= 100;
    });
    if (this.state.messages.length > MAX_GLOBAL_MESSAGES) {
      this.state.messages.length = MAX_GLOBAL_MESSAGES;
    }
    this.scheduleSave();
    return msg;
  }

  public getMessagesFor(userId: string): { inbox: PrivateMessageRecord[]; sent: PrivateMessageRecord[]; unread: number } {
    const all = Array.isArray(this.state.messages) ? this.state.messages : [];
    const user = this.state.users[userId];
    const blocked = new Set(Array.isArray(user?.blockedUsers) ? user.blockedUsers : []);
    const inbox = all.filter((m) => m.toUserId === userId && !blocked.has(m.fromUserId)).slice(0, 50);
    const sent = all.filter((m) => m.fromUserId === userId).slice(0, 50);
    const unread = inbox.filter((m) => !m.read).length;
    return { inbox, sent, unread };
  }

  public deleteMessage(userId: string, msgId: string): { ok: true } | { ok: false; status: number; error: string } {
    if (!Array.isArray(this.state.messages)) {
      return { ok: false, status: 404, error: 'Message not found.' };
    }
    const idx = this.state.messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return { ok: false, status: 404, error: 'Message not found.' };
    const msg = this.state.messages[idx];
    if (msg.fromUserId !== userId && msg.toUserId !== userId) {
      return { ok: false, status: 403, error: 'You can only delete your own messages.' };
    }
    this.state.messages.splice(idx, 1);
    this.scheduleSave();
    return { ok: true };
  }

  public markMessageRead(userId: string, msgId: string): boolean {
    const all = Array.isArray(this.state.messages) ? this.state.messages : [];
    const found = all.find((m) => m.id === msgId && m.toUserId === userId);
    if (!found) return false;
    if (!found.read) {
      found.read = true;
      this.scheduleSave();
    }
    return true;
  }

  public addCustomCatalogItem(item: CustomCatalogItem): CustomCatalogItem {
    this.state.customCatalog[item.id] = item;
    this.scheduleSave();
    return item;
  }

  public addGuestbookEntry(placeId: string, author: string, avatar: AvatarConfig, text: string, authorId?: string): GuestbookRecord {
    const entry: GuestbookRecord = {
      id: 'gb-' + crypto.randomBytes(5).toString('hex'),
      ...(authorId ? { authorId } : {}),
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

  public deleteGuestbookEntry(placeId: string, commentId: string, user: UserRecord): { ok: true } | { ok: false; status: number; error: string } {
    const list = Object.prototype.hasOwnProperty.call(this.state.guestbook, placeId) ? this.state.guestbook[placeId] : undefined;
    if (!Array.isArray(list)) return { ok: false, status: 404, error: 'Comment not found.' };
    const idx = list.findIndex((c) => c.id === commentId);
    if (idx < 0) return { ok: false, status: 404, error: 'Comment not found.' };
    const entry = list[idx];
    const isAuthor = entry.authorId ? entry.authorId === user.id : entry.author.toLowerCase() === user.usernameLower;
    if (!isAuthor) return { ok: false, status: 403, error: 'You can only delete your own comments.' };
    list.splice(idx, 1);
    this.scheduleSave();
    return { ok: true };
  }

  public addItemComment(itemId: string, author: string, avatar: AvatarConfig, text: string, authorId?: string): ItemCommentRecord {
    const entry: ItemCommentRecord = {
      id: 'ic-' + crypto.randomBytes(5).toString('hex'),
      itemId,
      ...(authorId ? { authorId } : {}),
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

  public deleteItemComment(itemId: string, commentId: string, user: UserRecord): { ok: true } | { ok: false; status: number; error: string } {
    const list = Object.prototype.hasOwnProperty.call(this.state.itemComments, itemId) ? this.state.itemComments[itemId] : undefined;
    if (!Array.isArray(list)) return { ok: false, status: 404, error: 'Comment not found.' };
    const idx = list.findIndex((c) => c.id === commentId);
    if (idx < 0) return { ok: false, status: 404, error: 'Comment not found.' };
    const entry = list[idx];
    const isAuthor = entry.authorId ? entry.authorId === user.id : entry.author.toLowerCase() === user.usernameLower;
    if (!isAuthor) return { ok: false, status: 403, error: 'You can only delete your own comments.' };
    list.splice(idx, 1);
    this.scheduleSave();
    return { ok: true };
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
