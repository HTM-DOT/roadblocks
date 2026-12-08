// DataStore: per-player data, per-place leaderboards and shared persistent world state.
// InMemoryDataStore serves tests and non-Postgres mode; PostgresDataStore serves production.
// Only type imports here: this module must never load 'pg' at runtime.
import fs from 'node:fs';
import path from 'node:path';
import type { PgQueryable } from './db';
import type {
  DataStoreBackend,
  DataStorePrimitive,
  LeaderboardEntry,
  PersistedEnvState,
  PersistedTagEntry,
  PersistedWorldState,
  PlayerDataMap,
  WorldStateDelta,
} from './types';

const PLAYER_MAX_KEYS = 64;
const PLAYER_MAX_BYTES = 16 * 1024;
const BOARDS_MAX_PER_PLACE = 8;
const LEADERBOARD_USERNAME_MAX_LEN = 32;
const GLOBAL_MAX_KEYS = 128;
const GLOBAL_MAX_BYTES = 16 * 1024;
const TAG_MAX_KEYS = 512;
const TAG_MAX_BYTES = 64 * 1024;
const RESERVED_DATASTORE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class DataStoreLimitError extends Error {
  public readonly status = 413;
  constructor(message = 'Global DataStore limit exceeded.') {
    super(message);
    this.name = 'DataStoreLimitError';
  }
}

export function sanitizeDataStoreKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const k = raw.trim();
  if (!k || k.length > 64 || RESERVED_DATASTORE_KEYS.has(k)) return null;
  return k;
}

export function sanitizeDataStoreValue(val: unknown): DataStorePrimitive | null {
  if (typeof val === 'string') return val.slice(0, 256);
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val;
  return null;
}

function sanitizeLeaderboardUsername(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, LEADERBOARD_USERNAME_MAX_LEN);
  return cleaned || 'Player';
}

// Shared with the in-session player cache so live writes obey the same caps as persisted saves.
export function fitPlayerData(data: PlayerDataMap): PlayerDataMap {
  return fitRecord(primitiveEntries(data), PLAYER_MAX_KEYS, PLAYER_MAX_BYTES);
}

export function fitGlobalData(data: PlayerDataMap): PlayerDataMap {
  return fitRecord(primitiveEntries(data), GLOBAL_MAX_KEYS, GLOBAL_MAX_BYTES);
}

function primitiveEntries(src: Record<string, unknown> | undefined): Array<[string, DataStorePrimitive]> {
  const out: Array<[string, DataStorePrimitive]> = [];
  for (const [k, v] of Object.entries(src ?? {})) {
    if (!k || RESERVED_DATASTORE_KEYS.has(k)) continue;
    const s = sanitizeDataStoreValue(v);
    if (s !== null) out.push([k, s]);
  }
  return out;
}

// Keeps entries in insertion order until the key or JSON byte budget would be exceeded; later keys are dropped.
function fitRecord<T>(entries: Array<[string, T]>, maxKeys: number, maxBytes: number): Record<string, T> {
  const out: Record<string, T> = {};
  let count = 0;
  for (const [k, v] of entries) {
    if (!k || RESERVED_DATASTORE_KEYS.has(k)) continue;
    if (count >= maxKeys) break;
    Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    if (Buffer.byteLength(JSON.stringify(out)) > maxBytes) {
      delete out[k];
      break;
    }
    count++;
  }
  return out;
}

function sanitizeEnvState(e: PersistedEnvState | undefined): PersistedEnvState {
  const out: PersistedEnvState = {};
  if (typeof e?.atmosphere === 'string') out.atmosphere = e.atmosphere.slice(0, 256);
  if (typeof e?.gravity === 'number' && Number.isFinite(e.gravity)) out.gravity = e.gravity;
  if (typeof e?.fluidLevel === 'number' && Number.isFinite(e.fluidLevel)) out.fluidLevel = e.fluidLevel;
  return out;
}

function sanitizeVec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const [x, y, z] = v;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function sanitizeTagEntry(raw: unknown): PersistedTagEntry | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: PersistedTagEntry = {};
  let hasField = false;

  const copyFinite = (k: 'active' | 'alpha' | 'solid' | 'anchored' | 'kill' | 'mat' | 'rot'): void => {
    if (Object.prototype.hasOwnProperty.call(src, k)) {
      const v = src[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        out[k] = v;
        hasField = true;
      }
    }
  };
  const copyVec3 = (k: 'color' | 'pos' | 'moveOffset' | 'scale'): void => {
    if (Object.prototype.hasOwnProperty.call(src, k)) {
      const vec = sanitizeVec3(src[k]);
      if (vec) {
        out[k] = vec;
        hasField = true;
      }
    }
  };

  copyFinite('active');
  copyVec3('color');
  copyFinite('alpha');
  copyFinite('solid');
  copyVec3('pos');
  copyVec3('moveOffset');
  copyFinite('anchored');
  copyFinite('kill');
  copyFinite('mat');
  copyVec3('scale');
  copyFinite('rot');
  if (Object.prototype.hasOwnProperty.call(src, 'prompt') && typeof src.prompt === 'string') {
    out.prompt = src.prompt.slice(0, 256);
    hasField = true;
  }

  return hasField ? out : null;
}

function sanitizeWorldDelta(delta: WorldStateDelta) {
  const tagEntries: Array<[string, PersistedTagEntry]> = [];
  for (const [k, v] of Object.entries(delta.tagState ?? {})) {
    const cleanKey = sanitizeDataStoreKey(k);
    if (!cleanKey) continue;
    const cleanEntry = sanitizeTagEntry(v);
    if (cleanEntry) tagEntries.push([cleanKey, cleanEntry]);
  }
  return {
    globalVars: fitRecord(primitiveEntries(delta.globalVars), GLOBAL_MAX_KEYS, GLOBAL_MAX_BYTES),
    tagState: fitRecord(tagEntries, TAG_MAX_KEYS, TAG_MAX_BYTES),
    envState: sanitizeEnvState(delta.envState),
  };
}

function clampLimit(limit: number | undefined): number {
  const n = Number.isFinite(limit) ? Math.floor(limit as number) : 10;
  return Math.max(1, Math.min(100, n));
}

function playerKey(placeId: string, userId: string): string {
  return JSON.stringify([placeId, userId]);
}

interface BoardEntry { username: string; score: number; seq: number }

// Maps are stored as entry arrays so the snapshot survives JSON.
interface DataStoreSnapshot {
  seq: number;
  players: Array<[string, PlayerDataMap]>;
  boards: Array<[string, Array<[string, Array<[string, BoardEntry]>]>]>;
  worlds: Array<[string, PersistedWorldState]>;
}

const SNAPSHOT_SAVE_DELAY_MS = 2_000;

export class InMemoryDataStore implements DataStoreBackend {
  private players = new Map<string, PlayerDataMap>();
  private boards = new Map<string, Map<string, Map<string, BoardEntry>>>(); // place -> board -> user
  private worlds = new Map<string, PersistedWorldState>();
  private seq = 0;
  private readonly snapshotPath: string | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  // With a snapshot path the state is restored from that file and debounce-saved after mutations (the fallback
  // store when no Postgres is configured). Without one it stays in memory, as tests expect.
  constructor(snapshotPath?: string) {
    this.snapshotPath = snapshotPath;
    if (snapshotPath) this.restore(snapshotPath);
  }

  private restore(file: string): void {
    if (!fs.existsSync(file)) return;
    // A corrupt file throws instead of starting empty: the next save would otherwise overwrite the real data.
    const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as DataStoreSnapshot;
    this.seq = snap.seq;
    this.players = new Map(snap.players);
    this.boards = new Map(snap.boards.map(([place, bs]): [string, Map<string, Map<string, BoardEntry>>] => [
      place,
      new Map(bs.map(([b, users]): [string, Map<string, BoardEntry>] => [b, new Map(users)])),
    ]));
    this.worlds = new Map(snap.worlds);
  }

  private snapshot(): DataStoreSnapshot {
    return {
      seq: this.seq,
      players: [...this.players],
      boards: [...this.boards].map(([place, bs]): DataStoreSnapshot['boards'][number] => [
        place,
        [...bs].map(([b, users]): [string, Array<[string, BoardEntry]>] => [b, [...users]]),
      ]),
      worlds: [...this.worlds],
    };
  }

  private scheduleSave(): void {
    if (!this.snapshotPath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush().catch((err) => console.error('[datastore] snapshot write failed:', err));
    }, SNAPSHOT_SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  /** Writes the pending snapshot now (call on shutdown). Resolves at once when there is no snapshot path. */
  public flush(): Promise<void> {
    if (!this.snapshotPath) return Promise.resolve();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const file = this.snapshotPath;
    // Chained so concurrent flushes never share the tmp file; a failed write does not break later ones.
    const run = this.writing.then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(this.snapshot()));
      await fs.promises.rename(tmp, file);
    });
    this.writing = run.catch(() => undefined);
    return run;
  }

  private world(placeId: string): PersistedWorldState {
    let w = this.worlds.get(placeId);
    if (!w) {
      w = { version: 1, globalVars: {}, tagState: {}, envState: {} };
      this.worlds.set(placeId, w);
    }
    return w;
  }

  private ranked(placeId: string, boardKey: string): Array<[string, BoardEntry]> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard) return [];
    const board = this.boards.get(placeId)?.get(cleanBoard);
    if (!board) return [];
    return [...board.entries()].sort((a, b) => b[1].score - a[1].score || a[1].seq - b[1].seq);
  }

  public async loadPlayerData(placeId: string, userId: string): Promise<PlayerDataMap> {
    return { ...(this.players.get(playerKey(placeId, userId)) ?? {}) };
  }

  public async savePlayerData(placeId: string, userId: string, data: PlayerDataMap): Promise<void> {
    this.players.set(playerKey(placeId, userId), fitRecord(primitiveEntries(data), PLAYER_MAX_KEYS, PLAYER_MAX_BYTES));
    this.scheduleSave();
  }

  public async setLeaderboardScore(placeId: string, boardKey: string, userId: string, username: string, score: number): Promise<void> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard || !Number.isFinite(score)) return;
    const cleanUsername = sanitizeLeaderboardUsername(username);
    let places = this.boards.get(placeId);
    if (!places) {
      places = new Map();
      this.boards.set(placeId, places);
    }
    let board = places.get(cleanBoard);
    if (!board) {
      if (places.size >= BOARDS_MAX_PER_PLACE) return;
      board = new Map();
      places.set(cleanBoard, board);
    }
    board.set(userId, { username: cleanUsername, score, seq: ++this.seq });
    this.scheduleSave();
  }

  public async getLeaderboardTop(placeId: string, boardKey: string, limit = 10): Promise<LeaderboardEntry[]> {
    return this.ranked(placeId, boardKey)
      .slice(0, clampLimit(limit))
      .map(([userId, e], i) => ({ userId, username: e.username, score: e.score, rank: i + 1 }));
  }

  public async getLeaderboardRank(placeId: string, boardKey: string, userId: string): Promise<number> {
    const i = this.ranked(placeId, boardKey).findIndex(([id]) => id === userId);
    return i < 0 ? 0 : i + 1;
  }

  public async loadWorldState(placeId: string): Promise<PersistedWorldState> {
    return structuredClone(this.world(placeId));
  }

  public async mergeWorldDelta(placeId: string, delta: WorldStateDelta): Promise<{ applied: boolean; currentVersion: number; quotaExceeded?: boolean }> {
    const w = this.world(placeId);
    if (delta.version !== w.version) return { applied: false, currentVersion: w.version };
    const d = sanitizeWorldDelta(delta);
    w.globalVars = fitRecord(Object.entries({ ...w.globalVars, ...d.globalVars }), GLOBAL_MAX_KEYS, GLOBAL_MAX_BYTES);
    w.tagState = fitRecord(Object.entries({ ...w.tagState, ...d.tagState }), TAG_MAX_KEYS, TAG_MAX_BYTES);
    w.envState = { ...w.envState, ...d.envState };
    this.scheduleSave();
    return { applied: true, currentVersion: w.version };
  }

  public async resetWorldState(placeId: string): Promise<number> {
    const w = this.world(placeId);
    w.version += 1;
    w.globalVars = {};
    w.tagState = {};
    w.envState = {};
    this.scheduleSave();
    return w.version;
  }

  public async deletePlayerKey(placeId: string, userId: string, key: string): Promise<void> {
    const cleanKey = sanitizeDataStoreKey(key);
    if (!cleanKey) return;
    const pk = playerKey(placeId, userId);
    const cur = this.players.get(pk);
    if (!cur || !Object.prototype.hasOwnProperty.call(cur, cleanKey)) return;
    const next = { ...cur };
    delete next[cleanKey];
    if (Object.keys(next).length === 0) this.players.delete(pk);
    else this.players.set(pk, next);
    this.scheduleSave();
  }

  public async listPlacePlayerData(placeId: string, limit = 100): Promise<Array<{ userId: string; data: PlayerDataMap }>> {
    const max = Math.max(1, Math.min(200, Number.isFinite(limit) ? Math.floor(limit) : 100));
    const out: Array<{ userId: string; data: PlayerDataMap }> = [];
    for (const [k, data] of this.players.entries()) {
      if (out.length >= max) break;
      try {
        const parsed = JSON.parse(k) as [string, string];
        if (Array.isArray(parsed) && parsed[0] === placeId && typeof parsed[1] === 'string') {
          out.push({ userId: parsed[1], data: { ...data } });
        }
      } catch {
        // ignore malformed key
      }
    }
    return out;
  }

  public async clearLeaderboard(placeId: string, boardKey: string): Promise<void> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard) return;
    const places = this.boards.get(placeId);
    if (!places || !places.delete(cleanBoard)) return;
    if (places.size === 0) this.boards.delete(placeId);
    this.scheduleSave();
  }

  public async listPlaceLeaderboards(placeId: string, topLimit = 10): Promise<Record<string, LeaderboardEntry[]>> {
    const places = this.boards.get(placeId);
    const out: Record<string, LeaderboardEntry[]> = {};
    if (!places) return out;
    for (const boardKey of places.keys()) {
      const cleanBoard = sanitizeDataStoreKey(boardKey);
      if (!cleanBoard) continue;
      Object.defineProperty(out, cleanBoard, {
        value: await this.getLeaderboardTop(placeId, cleanBoard, topLimit),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }

  public async loadGlobalData(placeId: string): Promise<PlayerDataMap> {
    return { ...this.world(placeId).globalVars };
  }

  public async saveGlobalKey(placeId: string, key: string, val: DataStorePrimitive | null): Promise<void> {
    const cleanKey = sanitizeDataStoreKey(key);
    if (!cleanKey) return;
    const w = this.world(placeId);
    const next: PlayerDataMap = { ...w.globalVars };
    if (val === null) {
      if (!Object.prototype.hasOwnProperty.call(next, cleanKey)) return;
      delete next[cleanKey];
      w.globalVars = next;
      this.scheduleSave();
      return;
    }
    const cleanVal = sanitizeDataStoreValue(val);
    if (cleanVal === null) return;
    Object.defineProperty(next, cleanKey, { value: cleanVal, enumerable: true, writable: true, configurable: true });
    if (Object.keys(next).length > GLOBAL_MAX_KEYS || Buffer.byteLength(JSON.stringify(next), 'utf8') > GLOBAL_MAX_BYTES) {
      throw new DataStoreLimitError(`Global DataStore limit exceeded (max ${GLOBAL_MAX_KEYS} keys / ${GLOBAL_MAX_BYTES} bytes).`);
    }
    w.globalVars = next;
    this.scheduleSave();
  }
}

export class PostgresDataStore implements DataStoreBackend {
  private pool: PgQueryable;
  private ready: Promise<void> | null = null;

  constructor(pool: PgQueryable) {
    this.pool = pool;
  }

  // Lazy and retryable: a failed attempt clears the cache so the next call tries again.
  private ensureTables(): Promise<void> {
    if (!this.ready) {
      this.ready = this.createTables().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  private async createTables(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS roadblocks_player_data (
        place_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (place_id, user_id)
      );
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS roadblocks_place_leaderboard (
        place_id TEXT NOT NULL,
        board_key TEXT NOT NULL,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        score DOUBLE PRECISION NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (place_id, board_key, user_id)
      );
    `);
    await this.pool.query(`
      CREATE INDEX IF NOT EXISTS roadblocks_place_leaderboard_rank_idx
        ON roadblocks_place_leaderboard (place_id, board_key, score DESC, updated_at ASC, user_id ASC);
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS roadblocks_world_state (
        place_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 1,
        global_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
        tag_state JSONB NOT NULL DEFAULT '{}'::jsonb,
        env_state JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  public async loadPlayerData(placeId: string, userId: string): Promise<PlayerDataMap> {
    await this.ensureTables();
    const res = await this.pool.query(
      `SELECT data FROM roadblocks_player_data WHERE place_id = $1 AND user_id = $2`,
      [placeId, userId]
    );
    return (res.rows[0]?.data as PlayerDataMap | undefined) ?? {};
  }

  public async savePlayerData(placeId: string, userId: string, data: PlayerDataMap): Promise<void> {
    await this.ensureTables();
    const clean = fitRecord(primitiveEntries(data), PLAYER_MAX_KEYS, PLAYER_MAX_BYTES);
    await this.pool.query(
      `INSERT INTO roadblocks_player_data (place_id, user_id, data, updated_at) VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (place_id, user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [placeId, userId, JSON.stringify(clean)]
    );
  }

  // shortcut: board-count check and insert are not one transaction, so two racing first-writes can exceed 8 boards; upgrade to a CTE/advisory lock if that matters.
  public async setLeaderboardScore(placeId: string, boardKey: string, userId: string, username: string, score: number): Promise<void> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard || !Number.isFinite(score)) return;
    const cleanUsername = sanitizeLeaderboardUsername(username);
    await this.ensureTables();
    const boards = await this.pool.query(
      `SELECT DISTINCT board_key FROM roadblocks_place_leaderboard WHERE place_id = $1`,
      [placeId]
    );
    const known = boards.rows.some((r) => r.board_key === cleanBoard);
    if (!known && boards.rows.length >= BOARDS_MAX_PER_PLACE) return;
    await this.pool.query(
      `INSERT INTO roadblocks_place_leaderboard (place_id, board_key, user_id, username, score, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (place_id, board_key, user_id)
       DO UPDATE SET username = EXCLUDED.username, score = EXCLUDED.score, updated_at = NOW()`,
      [placeId, cleanBoard, userId, cleanUsername, score]
    );
  }

  public async getLeaderboardTop(placeId: string, boardKey: string, limit = 10): Promise<LeaderboardEntry[]> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard) return [];
    await this.ensureTables();
    const res = await this.pool.query(
      `SELECT user_id, username, score FROM roadblocks_place_leaderboard
       WHERE place_id = $1 AND board_key = $2
       ORDER BY score DESC, updated_at ASC, user_id ASC LIMIT $3`,
      [placeId, cleanBoard, clampLimit(limit)]
    );
    return res.rows.map((r, i) => ({
      userId: String(r.user_id),
      username: String(r.username),
      score: Number(r.score),
      rank: i + 1,
    }));
  }

  public async getLeaderboardRank(placeId: string, boardKey: string, userId: string): Promise<number> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard) return 0;
    await this.ensureTables();
    const res = await this.pool.query(
      `SELECT (
         SELECT COUNT(*) FROM roadblocks_place_leaderboard o
         WHERE o.place_id = me.place_id AND o.board_key = me.board_key
           AND (
             o.score > me.score
             OR (o.score = me.score AND o.updated_at < me.updated_at)
             OR (o.score = me.score AND o.updated_at = me.updated_at AND o.user_id < me.user_id)
           )
       ) + 1 AS rank
       FROM roadblocks_place_leaderboard me
       WHERE me.place_id = $1 AND me.board_key = $2 AND me.user_id = $3`,
      [placeId, cleanBoard, userId]
    );
    return res.rows[0] ? Number(res.rows[0].rank) : 0;
  }

  public async loadWorldState(placeId: string): Promise<PersistedWorldState> {
    await this.ensureTables();
    const res = await this.pool.query(
      `SELECT version, global_vars, tag_state, env_state FROM roadblocks_world_state WHERE place_id = $1`,
      [placeId]
    );
    const row = res.rows[0];
    if (!row) return { version: 1, globalVars: {}, tagState: {}, envState: {} };
    return {
      version: Number(row.version),
      globalVars: row.global_vars as PersistedWorldState['globalVars'],
      tagState: row.tag_state as PersistedWorldState['tagState'],
      envState: row.env_state as PersistedWorldState['envState'],
    };
  }

  public async mergeWorldDelta(placeId: string, delta: WorldStateDelta): Promise<{ applied: boolean; currentVersion: number; quotaExceeded?: boolean }> {
    await this.ensureTables();
    await this.pool.query(
      `INSERT INTO roadblocks_world_state (place_id) VALUES ($1) ON CONFLICT (place_id) DO NOTHING`,
      [placeId]
    );
    const d = sanitizeWorldDelta(delta);
    const res = Number.isInteger(delta.version)
      ? await this.pool.query(
          `UPDATE roadblocks_world_state
           SET global_vars = global_vars || $2::jsonb,
               tag_state = tag_state || $3::jsonb,
               env_state = env_state || $4::jsonb,
               updated_at = NOW()
           WHERE place_id = $1 AND version = $5
             AND (SELECT COUNT(*) FROM jsonb_object_keys(global_vars || $2::jsonb)) <= ${GLOBAL_MAX_KEYS}
             AND (SELECT COUNT(*) FROM jsonb_object_keys(tag_state || $3::jsonb)) <= ${TAG_MAX_KEYS}
             AND octet_length((global_vars || $2::jsonb)::text) <= ${GLOBAL_MAX_BYTES}
             AND octet_length((tag_state || $3::jsonb)::text) <= ${TAG_MAX_BYTES}
           RETURNING version`,
          [placeId, JSON.stringify(d.globalVars), JSON.stringify(d.tagState), JSON.stringify(d.envState), delta.version]
        )
      : { rows: [] as Array<Record<string, unknown>> };
    if (res.rows[0]) return { applied: true, currentVersion: Number(res.rows[0].version) };

    const cur = await this.pool.query(
      `SELECT version, global_vars, tag_state FROM roadblocks_world_state WHERE place_id = $1`,
      [placeId]
    );
    const curRow = cur.rows[0];
    const currentVersion = Number(curRow?.version ?? 1);
    if (!Number.isInteger(delta.version) || currentVersion !== delta.version) {
      return { applied: false, currentVersion };
    }

    // Version matched, so the fast-path UPDATE hit a key/byte cap. Trim overflow keys just like
    // InMemoryDataStore when current row state is available; otherwise surface quotaExceeded explicitly.
    if (curRow && curRow.global_vars !== undefined && curRow.tag_state !== undefined) {
      const mergedGlobal = fitRecord(
        Object.entries({ ...(curRow.global_vars as Record<string, DataStorePrimitive>), ...d.globalVars }),
        GLOBAL_MAX_KEYS,
        GLOBAL_MAX_BYTES
      );
      const mergedTag = fitRecord(
        Object.entries({ ...(curRow.tag_state as Record<string, PersistedTagEntry>), ...d.tagState }),
        TAG_MAX_KEYS,
        TAG_MAX_BYTES
      );
      const trimmedRes = await this.pool.query(
        `UPDATE roadblocks_world_state
         SET global_vars = $2::jsonb,
             tag_state = $3::jsonb,
             env_state = env_state || $4::jsonb,
             updated_at = NOW()
         WHERE place_id = $1 AND version = $5
         RETURNING version`,
        [placeId, JSON.stringify(mergedGlobal), JSON.stringify(mergedTag), JSON.stringify(d.envState), delta.version]
      );
      if (trimmedRes.rows[0]) {
        return { applied: true, currentVersion: Number(trimmedRes.rows[0].version) };
      }
      const after = await this.pool.query(`SELECT version FROM roadblocks_world_state WHERE place_id = $1`, [placeId]);
      const latestVersion = Number(after.rows[0]?.version ?? currentVersion);
      if (latestVersion !== delta.version) {
        return { applied: false, currentVersion: latestVersion };
      }
    }

    return { applied: false, currentVersion, quotaExceeded: true };
  }

  public async resetWorldState(placeId: string): Promise<number> {
    await this.ensureTables();
    const res = await this.pool.query(
      `INSERT INTO roadblocks_world_state (place_id, version) VALUES ($1, 2)
       ON CONFLICT (place_id) DO UPDATE
         SET version = roadblocks_world_state.version + 1,
             global_vars = '{}'::jsonb,
             tag_state = '{}'::jsonb,
             env_state = '{}'::jsonb,
             updated_at = NOW()
       RETURNING version`,
      [placeId]
    );
    return Number(res.rows[0].version);
  }

  public async deletePlayerKey(placeId: string, userId: string, key: string): Promise<void> {
    const cleanKey = sanitizeDataStoreKey(key);
    if (!cleanKey) return;
    await this.ensureTables();
    await this.pool.query(
      `UPDATE roadblocks_player_data SET data = data - $3, updated_at = NOW() WHERE place_id = $1 AND user_id = $2`,
      [placeId, userId, cleanKey]
    );
  }

  public async listPlacePlayerData(placeId: string, limit = 100): Promise<Array<{ userId: string; data: PlayerDataMap }>> {
    await this.ensureTables();
    const max = Math.max(1, Math.min(200, Number.isFinite(limit) ? Math.floor(limit) : 100));
    const res = await this.pool.query(
      `SELECT user_id, data FROM roadblocks_player_data WHERE place_id = $1 ORDER BY updated_at DESC LIMIT $2`,
      [placeId, max]
    );
    return res.rows.map((r) => ({
      userId: String(r.user_id),
      data: (r.data as PlayerDataMap | undefined) ?? {},
    }));
  }

  public async clearLeaderboard(placeId: string, boardKey: string): Promise<void> {
    const cleanBoard = sanitizeDataStoreKey(boardKey);
    if (!cleanBoard) return;
    await this.ensureTables();
    await this.pool.query(
      `DELETE FROM roadblocks_place_leaderboard WHERE place_id = $1 AND board_key = $2`,
      [placeId, cleanBoard]
    );
  }

  public async listPlaceLeaderboards(placeId: string, topLimit = 10): Promise<Record<string, LeaderboardEntry[]>> {
    await this.ensureTables();
    const res = await this.pool.query(
      `SELECT DISTINCT board_key FROM roadblocks_place_leaderboard WHERE place_id = $1 ORDER BY board_key ASC LIMIT $2`,
      [placeId, BOARDS_MAX_PER_PLACE]
    );
    const out: Record<string, LeaderboardEntry[]> = {};
    for (const r of res.rows) {
      const bk = sanitizeDataStoreKey(String(r.board_key));
      if (!bk) continue;
      Object.defineProperty(out, bk, {
        value: await this.getLeaderboardTop(placeId, bk, topLimit),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }

  public async loadGlobalData(placeId: string): Promise<PlayerDataMap> {
    const w = await this.loadWorldState(placeId);
    return { ...(w.globalVars ?? {}) };
  }

  public async saveGlobalKey(placeId: string, key: string, val: DataStorePrimitive | null): Promise<void> {
    const cleanKey = sanitizeDataStoreKey(key);
    if (!cleanKey) return;
    await this.ensureTables();
    await this.pool.query(
      `INSERT INTO roadblocks_world_state (place_id) VALUES ($1) ON CONFLICT (place_id) DO NOTHING`,
      [placeId]
    );
    if (val === null) {
      await this.pool.query(
        `UPDATE roadblocks_world_state SET global_vars = global_vars - $2, updated_at = NOW() WHERE place_id = $1`,
        [placeId, cleanKey]
      );
      return;
    }
    const cleanVal = sanitizeDataStoreValue(val);
    if (cleanVal === null) return;
    const patch = JSON.stringify({ [cleanKey]: cleanVal });
    const res = await this.pool.query(
      `UPDATE roadblocks_world_state
       SET global_vars = global_vars || $2::jsonb,
           updated_at = NOW()
       WHERE place_id = $1
         AND (SELECT COUNT(*) FROM jsonb_object_keys(global_vars || $2::jsonb)) <= ${GLOBAL_MAX_KEYS}
         AND octet_length((global_vars || $2::jsonb)::text) <= ${GLOBAL_MAX_BYTES}
       RETURNING place_id`,
      [placeId, patch]
    );
    if (!res.rows || res.rows.length === 0) {
      throw new DataStoreLimitError(`Global DataStore limit exceeded (max ${GLOBAL_MAX_KEYS} keys / ${GLOBAL_MAX_BYTES} bytes).`);
    }
  }
}
