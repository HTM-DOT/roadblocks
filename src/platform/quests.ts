// Shared Daily Quests, Login Streak & Classic Trade Currency (Tix <-> Roadbux) logic.
// Used identically by the Express backend (Online) and OfflineSandboxStore (Offline).

export const TIX_PER_ROADBUX = 10;
export const MAX_SAVED_OUTFITS = 6;

export type DailyQuestId = 'play_rounds' | 'score_kos' | 'win_match';

export interface DailyQuestDef {
  id: DailyQuestId;
  title: string;
  description: string;
  target: number;
  rewardTix: number;
  rewardBux: number;
}

export const DAILY_QUEST_DEFS: readonly DailyQuestDef[] = [
  {
    id: 'play_rounds',
    title: 'Active Bloxxer',
    description: 'Play 2 rounds in any Place.',
    target: 2,
    rewardTix: 25,
    rewardBux: 2,
  },
  {
    id: 'score_kos',
    title: 'Brickbattle Contender',
    description: 'Score 3 KOs in combat Places.',
    target: 3,
    rewardTix: 35,
    rewardBux: 3,
  },
  {
    id: 'win_match',
    title: 'Daily Champion',
    description: 'Win 1 round or survive a Natural Disaster.',
    target: 1,
    rewardTix: 40,
    rewardBux: 4,
  },
];

export interface DailyQuestState {
  date: string; // YYYY-MM-DD UTC
  progress: Record<DailyQuestId, number>;
  claimed: Record<string, boolean>;
}

export function todayUtcStr(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function yesterdayUtcStr(nowMs = Date.now()): string {
  return new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
}

export function createDailyQuestState(date = todayUtcStr()): DailyQuestState {
  return {
    date,
    progress: {
      play_rounds: 0,
      score_kos: 0,
      win_match: 0,
    },
    claimed: {},
  };
}

export function ensureDailyQuestState(
  existing: DailyQuestState | undefined,
  today = todayUtcStr()
): DailyQuestState {
  if (!existing || existing.date !== today) {
    return createDailyQuestState(today);
  }
  return {
    date: existing.date,
    progress: {
      play_rounds: Math.max(0, Number(existing.progress?.play_rounds) || 0),
      score_kos: Math.max(0, Number(existing.progress?.score_kos) || 0),
      win_match: Math.max(0, Number(existing.progress?.win_match) || 0),
    },
    claimed: { ...(existing.claimed || {}) },
  };
}

export function advanceDailyQuests(
  existing: DailyQuestState | undefined,
  delta: { rounds?: number; kos?: number; wins?: number },
  today = todayUtcStr()
): DailyQuestState {
  const next = ensureDailyQuestState(existing, today);
  const r = Math.max(0, Math.floor(Number(delta.rounds) || 0));
  const k = Math.max(0, Math.floor(Number(delta.kos) || 0));
  const w = Math.max(0, Math.floor(Number(delta.wins) || 0));
  next.progress.play_rounds = Math.min(2, next.progress.play_rounds + r);
  next.progress.score_kos = Math.min(3, next.progress.score_kos + k);
  next.progress.win_match = Math.min(1, next.progress.win_match + w);
  return next;
}

export function computeDailyLoginBonus(
  lastLoginDate: string | undefined,
  currentStreak: number | undefined,
  nowMs = Date.now()
): { awarded: boolean; today: string; nextStreak: number; bonusTix: number } {
  const today = todayUtcStr(nowMs);
  const yesterday = yesterdayUtcStr(nowMs);
  const safeStreak = Math.max(1, Math.floor(Number(currentStreak) || 1));
  if (lastLoginDate === today) {
    return { awarded: false, today, nextStreak: safeStreak, bonusTix: 0 };
  }
  const nextStreak = lastLoginDate === yesterday ? safeStreak + 1 : 1;
  // Classic 15 Tix base + 5 Tix per streak day (capped at +30 -> 45 Tix/day max)
  const bonusTix = 15 + Math.min(nextStreak - 1, 6) * 5;
  return { awarded: true, today, nextStreak, bonusTix };
}

export function computeCurrencyExchange(
  tix: number,
  roadbux: number,
  direction: 'tix_to_bux' | 'bux_to_tix',
  rawUnits: number
): { ok: true; nextTix: number; nextBux: number; spentLabel: string; gainedLabel: string } | { ok: false; error: string } {
  if (!Number.isInteger(rawUnits) || rawUnits < 1 || rawUnits > 10_000) {
    return { ok: false, error: 'Exchange amount must be a whole number between 1 and 10,000.' };
  }
  if (direction === 'tix_to_bux') {
    const costTix = rawUnits * TIX_PER_ROADBUX;
    if (tix < costTix) {
      return { ok: false, error: `Not enough Tix (need ${costTix} Tix for ${rawUnits} R$).` };
    }
    return {
      ok: true,
      nextTix: tix - costTix,
      nextBux: roadbux + rawUnits,
      spentLabel: `${costTix} Tix`,
      gainedLabel: `${rawUnits} R$`,
    };
  }
  if (direction === 'bux_to_tix') {
    if (roadbux < rawUnits) {
      return { ok: false, error: `Not enough Roadbux (need ${rawUnits} R$).` };
    }
    const gainedTix = rawUnits * TIX_PER_ROADBUX;
    return {
      ok: true,
      nextTix: tix + gainedTix,
      nextBux: roadbux - rawUnits,
      spentLabel: `${rawUnits} R$`,
      gainedLabel: `${gainedTix} Tix`,
    };
  }
  return { ok: false, error: 'Invalid exchange direction.' };
}
