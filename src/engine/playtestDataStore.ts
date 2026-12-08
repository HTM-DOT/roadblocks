import type { DataStorePrimitive } from '../../server/types';
import type { ScriptRuntimeHooks } from './scriptRuntime';

// Browser-side, in-memory stand-in for the server DataStore. Used by Studio playtests
// and offline/solo play so creators can exercise ds_* blocks and ev_world_loaded locally.
// Never touches Postgres.
type DataStoreHooks = Pick<
  ScriptRuntimeHooks,
  | 'onDataStoreSave'
  | 'onDataStoreLoad'
  | 'onDataStoreDelete'
  | 'onDataStoreHas'
  | 'onGlobalDataSave'
  | 'onGlobalDataLoad'
  | 'onLeaderboardSet'
  | 'onLeaderboardTopName'
  | 'onLeaderboardTopScore'
  | 'onLeaderboardRank'
>;

export const PLAYER_MAX_KEYS = 64;
export const GLOBAL_MAX_KEYS = 128;
export const BOARDS_MAX_PER_PLACE = 8;
export const BOARD_MAX_ENTRIES = 100;
const MAX_STRING = 256;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const clipString = (s: string): string => (s.length > MAX_STRING ? s.slice(0, MAX_STRING) : s);

const sanitizeKey = (raw: string): string | null => {
  const k = clipString(String(raw ?? '').trim());
  if (!k || RESERVED_KEYS.has(k)) return null;
  return k;
};

const sanitizeValue = (val: DataStorePrimitive): DataStorePrimitive | null => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') return clipString(val);
  if (typeof val === 'boolean') return val;
  return null;
};

export interface PlaytestDataStoreSnapshot {
  players: Record<string, Record<string, DataStorePrimitive>>;
  globals: Record<string, DataStorePrimitive>;
  boards: Record<string, Array<{ slot: number; name: string; score: number }>>;
}

export class PlaytestDataStore {
  private readonly players = new Map<number, Map<string, DataStorePrimitive>>();
  private readonly globals = new Map<string, DataStorePrimitive>();
  private readonly boards = new Map<string, Map<number, number>>(); // board -> slot -> score
  private persistPlaceId: string | null = null;
  private persistEnabled = false;

  public clear(): void {
    this.players.clear();
    this.globals.clear();
    this.boards.clear();
    this.persist();
  }

  public enablePersistence(placeId: string | null): void {
    const clean = placeId ? placeId.trim() : '';
    this.persistPlaceId = clean || null;
    if (this.persistPlaceId) {
      this.persistEnabled = true;
      this.loadFromStorage();
    } else {
      this.persistEnabled = false;
    }
  }

  public setPersist(on: boolean): void {
    this.persistEnabled = Boolean(on);
    if (this.persistEnabled && this.persistPlaceId) {
      if (this.players.size === 0 && this.globals.size === 0 && this.boards.size === 0) {
        this.loadFromStorage();
      } else {
        this.persist();
      }
    }
  }

  public isPersistEnabled(): boolean {
    return this.persistEnabled && this.persistPlaceId !== null;
  }

  public deletePlayerKey(slot: number, key: string): void {
    const k = sanitizeKey(key);
    if (!k) return;
    const pmap = this.players.get(slot);
    if (!pmap || !pmap.delete(k)) return;
    if (pmap.size === 0) this.players.delete(slot);
    this.persist();
  }

  public hasPlayerKey(slot: number, key: string): boolean {
    const k = sanitizeKey(key);
    if (!k) return false;
    return this.players.get(slot)?.has(k) ?? false;
  }

  public setPlayerKeyDirect(slot: number, key: string, val: DataStorePrimitive | null): void {
    if (val === null) {
      this.deletePlayerKey(slot, key);
      return;
    }
    const k = sanitizeKey(key);
    if (!k) return;
    const cleanVal = sanitizeValue(val);
    if (cleanVal === null) return;
    let pmap = this.players.get(slot);
    if (!pmap) {
      pmap = new Map();
      this.players.set(slot, pmap);
    }
    if (!pmap.has(k) && pmap.size >= PLAYER_MAX_KEYS) return;
    pmap.set(k, cleanVal);
    this.persist();
  }

  public saveGlobal(key: string, val: DataStorePrimitive | null): void {
    const k = sanitizeKey(key);
    if (!k) return;
    if (val === null) {
      if (this.globals.delete(k)) this.persist();
      return;
    }
    const cleanVal = sanitizeValue(val);
    if (cleanVal === null) return;
    if (!this.globals.has(k) && this.globals.size >= GLOBAL_MAX_KEYS) return;
    this.globals.set(k, cleanVal);
    this.persist();
  }

  public loadGlobal(key: string): DataStorePrimitive | undefined {
    const k = sanitizeKey(key);
    if (!k) return undefined;
    return this.globals.get(k);
  }

  public clearBoard(board: string): void {
    const b = sanitizeKey(board);
    if (!b) return;
    if (this.boards.delete(b)) this.persist();
  }

  private ranked(board: string): Array<[number, number]> {
    const entries = [...(this.boards.get(board)?.entries() ?? [])];
    // Stable sort: equal scores keep the order they were last set (earlier wins), like the server.
    return entries.sort((a, b) => b[1] - a[1]);
  }

  public snapshot(): PlaytestDataStoreSnapshot {
    const players: Record<string, Record<string, DataStorePrimitive>> = {};
    for (const [slot, pmap] of this.players.entries()) {
      const rec: Record<string, DataStorePrimitive> = {};
      for (const [k, v] of pmap.entries()) rec[k] = v;
      players[String(slot)] = rec;
    }
    const globals: Record<string, DataStorePrimitive> = {};
    for (const [k, v] of this.globals.entries()) globals[k] = v;
    const boards: Record<string, Array<{ slot: number; name: string; score: number }>> = {};
    for (const board of this.boards.keys()) {
      boards[board] = this.ranked(board).map(([slot, score]) => ({
        slot,
        name: `Player ${slot + 1}`,
        score,
      }));
    }
    return { players, globals, boards };
  }

  private storageKey(): string | null {
    return this.persistPlaceId ? `rb_ds_offline_${this.persistPlaceId}` : null;
  }

  private persist(): void {
    if (!this.persistEnabled) return;
    const key = this.storageKey();
    if (!key) return;
    try {
      if (typeof localStorage === 'undefined') return;
      const players: Record<string, Record<string, DataStorePrimitive>> = {};
      for (const [slot, pmap] of this.players.entries()) {
        const rec: Record<string, DataStorePrimitive> = {};
        for (const [k, v] of pmap.entries()) rec[k] = v;
        players[String(slot)] = rec;
      }
      const globals: Record<string, DataStorePrimitive> = {};
      for (const [k, v] of this.globals.entries()) globals[k] = v;
      const boards: Record<string, Array<[number, number]>> = {};
      for (const [board, scores] of this.boards.entries()) {
        boards[board] = [...scores.entries()];
      }
      localStorage.setItem(key, JSON.stringify({ players, globals, boards }));
    } catch {
      // Defensive against QuotaExceededError or restricted/unavailable localStorage
    }
  }

  private loadFromStorage(): void {
    const key = this.storageKey();
    if (!key) return;
    try {
      if (typeof localStorage === 'undefined') return;
      this.players.clear();
      this.globals.clear();
      this.boards.clear();
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        players?: Record<string, Record<string, unknown>>;
        globals?: Record<string, unknown>;
        boards?: Record<string, unknown>;
      };
      if (!parsed || typeof parsed !== 'object') return;

      if (parsed.players && typeof parsed.players === 'object') {
        for (const [slotStr, rec] of Object.entries(parsed.players)) {
          const slot = Number(slotStr);
          if (!Number.isInteger(slot) || slot < 0 || !rec || typeof rec !== 'object') continue;
          const pmap = new Map<string, DataStorePrimitive>();
          for (const [k, v] of Object.entries(rec)) {
            if (pmap.size >= PLAYER_MAX_KEYS) break;
            const ck = sanitizeKey(k);
            const cv = sanitizeValue(v as DataStorePrimitive);
            if (ck && cv !== null) pmap.set(ck, cv);
          }
          if (pmap.size > 0) this.players.set(slot, pmap);
        }
      }

      if (parsed.globals && typeof parsed.globals === 'object') {
        for (const [k, v] of Object.entries(parsed.globals)) {
          if (this.globals.size >= GLOBAL_MAX_KEYS) break;
          const ck = sanitizeKey(k);
          const cv = sanitizeValue(v as DataStorePrimitive);
          if (ck && cv !== null) this.globals.set(ck, cv);
        }
      }

      if (parsed.boards && typeof parsed.boards === 'object') {
        for (const [bName, entries] of Object.entries(parsed.boards)) {
          if (this.boards.size >= BOARDS_MAX_PER_PLACE) break;
          const cb = sanitizeKey(bName);
          if (!cb || !Array.isArray(entries)) continue;
          const smap = new Map<number, number>();
          for (const item of entries) {
            if (smap.size >= BOARD_MAX_ENTRIES) break;
            if (Array.isArray(item) && item.length >= 2) {
              const slot = Number(item[0]);
              const score = Number(item[1]);
              if (Number.isInteger(slot) && slot >= 0 && Number.isFinite(score)) {
                smap.set(slot, score);
              }
            }
          }
          if (smap.size > 0) this.boards.set(cb, smap);
        }
      }
    } catch {
      // Ignore malformed storage or restricted localStorage
    }
  }

  public hooks(): DataStoreHooks {
    return {
      onDataStoreSave: (slot, key, val) => {
        this.setPlayerKeyDirect(slot, key, val);
      },
      onDataStoreLoad: (slot, key) => {
        const k = sanitizeKey(key);
        if (!k) return undefined;
        return this.players.get(slot)?.get(k);
      },
      onDataStoreDelete: (slot, key) => {
        this.deletePlayerKey(slot, key);
      },
      onDataStoreHas: (slot, key) => this.hasPlayerKey(slot, key),
      onGlobalDataSave: (key, val) => {
        this.saveGlobal(key, val);
      },
      onGlobalDataLoad: (key) => this.loadGlobal(key),
      onLeaderboardSet: (slot, board, score) => {
        if (!Number.isInteger(slot) || slot < 0 || !Number.isFinite(score)) return;
        const b = sanitizeKey(board);
        if (!b) return;
        let scores = this.boards.get(b);
        if (!scores) {
          if (this.boards.size >= BOARDS_MAX_PER_PLACE) return;
          scores = new Map();
          this.boards.set(b, scores);
        }
        if (!scores.has(slot) && scores.size >= BOARD_MAX_ENTRIES) return;
        scores.delete(slot); // re-insert so a fresh score sorts after equal earlier ones
        scores.set(slot, score);
        this.persist();
      },
      onLeaderboardTopName: (board, pos) => {
        const b = sanitizeKey(board);
        const rank = Math.floor(pos);
        if (!b || !Number.isFinite(rank) || rank < 1) return '';
        const e = this.ranked(b)[rank - 1];
        return e ? `Player ${e[0] + 1}` : '';
      },
      onLeaderboardTopScore: (board, pos) => {
        const b = sanitizeKey(board);
        const rank = Math.floor(pos);
        if (!b || !Number.isFinite(rank) || rank < 1) return 0;
        return this.ranked(b)[rank - 1]?.[1] ?? 0;
      },
      onLeaderboardRank: (slot, board) => {
        const b = sanitizeKey(board);
        if (!b) return 0;
        const i = this.ranked(b).findIndex(([s]) => s === slot);
        return i < 0 ? 0 : i + 1;
      },
    };
  }
}
