import type { ScriptRuntimeHooks } from './scriptRuntime';

// Browser-side, in-memory stand-in for the server DataStore. Only used by Studio playtests
// so creators can exercise ds_* blocks and ev_world_loaded locally. Never touches Postgres.
type DsValue = number | string | boolean;
type DataStoreHooks = Pick<
  ScriptRuntimeHooks,
  'onDataStoreSave' | 'onDataStoreLoad' | 'onLeaderboardSet' | 'onLeaderboardTopName' | 'onLeaderboardTopScore' | 'onLeaderboardRank'
>;

const MAX_STRING = 256;

const clipString = (s: string): string => (s.length > MAX_STRING ? s.slice(0, MAX_STRING) : s);

export class PlaytestDataStore {
  private readonly player = new Map<string, DsValue>(); // `${slot}|${key}`
  private readonly boards = new Map<string, Map<number, number>>(); // board -> slot -> score

  public clear(): void {
    this.player.clear();
    this.boards.clear();
  }

  public hooks(): DataStoreHooks {
    const ranked = (board: string): Array<[number, number]> => {
      const entries = [...(this.boards.get(board)?.entries() ?? [])];
      // Stable sort: equal scores keep the order they were last set (earlier wins), like the server.
      return entries.sort((a, b) => b[1] - a[1]);
    };
    return {
      onDataStoreSave: (slot, key, val) => {
        if (typeof val === 'number' && !Number.isFinite(val)) return;
        this.player.set(`${slot}|${clipString(key)}`, typeof val === 'string' ? clipString(val) : val);
      },
      onDataStoreLoad: (slot, key) => this.player.get(`${slot}|${clipString(key)}`),
      onLeaderboardSet: (slot, board, score) => {
        if (!Number.isFinite(score)) return;
        let scores = this.boards.get(board);
        if (!scores) {
          scores = new Map();
          this.boards.set(board, scores);
        }
        scores.delete(slot); // re-insert so a fresh score sorts after equal earlier ones
        scores.set(slot, score);
      },
      onLeaderboardTopName: (board, pos) => {
        const e = ranked(board)[pos - 1];
        return e ? `Player ${e[0] + 1}` : '';
      },
      onLeaderboardTopScore: (board, pos) => ranked(board)[pos - 1]?.[1] ?? 0,
      onLeaderboardRank: (slot, board) => {
        const i = ranked(board).findIndex(([s]) => s === slot);
        return i < 0 ? 0 : i + 1;
      },
    };
  }
}
