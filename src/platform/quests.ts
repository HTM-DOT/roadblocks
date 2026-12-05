// Shared Daily Quests, Active Play Streak, Daily Economy Caps & Classic Trade Currency (Tix <-> Roadbux) logic.
// Used identically by the Express backend (Online) and OfflineSandboxStore (Offline).

export const STARTER_TIX = 20;
export const STARTER_ROADBUX = 15;
export const TIX_PER_ROADBUX = 20;
export const MAX_DAILY_EXCHANGE_BUX = 25;
export const SESSION_DAILY_TIX_CAP = 120;
export const SESSION_DAILY_BUX_CAP = 50;
export const SCRIPT_TIX_HOURLY_CAP = 15;
export const SCRIPT_TIX_DAILY_CAP = 30;
export const SCRIPT_TIX_MAX_PER_CALL = 3;
export const CREATOR_VISITS_PER_BUX = 5;
export const CREATOR_VISIT_PAYOUT_BUX = 2;
export const CREATOR_DAILY_VISIT_BUX_CAP = 40;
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
    rewardTix: 10,
    rewardBux: 5,
  },
  {
    id: 'score_kos',
    title: 'Brickbattle Contender',
    description: 'Score 3 KOs in combat Places.',
    target: 3,
    rewardTix: 15,
    rewardBux: 7,
  },
  {
    id: 'win_match',
    title: 'Daily Champion',
    description: 'Win 1 round or survive a Natural Disaster.',
    target: 1,
    rewardTix: 20,
    rewardBux: 10,
  },
];

export interface DailyQuestState {
  date: string; // YYYY-MM-DD UTC
  progress: Record<DailyQuestId, number>;
  claimed: Record<string, boolean>;
}

export interface UserDailyEconomyState {
  day: string; // YYYY-MM-DD UTC
  sessionTix: number;
  sessionBux: number;
  exchangedBux: number;
  creatorVisitBux: number;
  scriptTix: number;
  activeStreakClaimed: boolean;
}

export interface ActiveStreakBonusResult {
  awarded: boolean;
  today: string;
  nextStreak: number;
  bonusTix: number;
  bonusBux: number;
  isMilestone: boolean;
}

export function todayUtcStr(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function yesterdayUtcStr(nowMs = Date.now()): string {
  return new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
}

function sanitizeNonNegInt(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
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

export function ensureDailyEconomyState(
  existing: Partial<UserDailyEconomyState> | undefined,
  today = todayUtcStr(),
  legacyLastLoginDate?: string
): UserDailyEconomyState {
  if (!existing || existing.day !== today) {
    return {
      day: today,
      sessionTix: 0,
      sessionBux: 0,
      exchangedBux: 0,
      creatorVisitBux: 0,
      scriptTix: 0,
      activeStreakClaimed: !existing && legacyLastLoginDate === today,
    };
  }
  return {
    day: today,
    sessionTix: sanitizeNonNegInt(existing.sessionTix),
    sessionBux: sanitizeNonNegInt(existing.sessionBux),
    exchangedBux: sanitizeNonNegInt(existing.exchangedBux),
    creatorVisitBux: sanitizeNonNegInt(existing.creatorVisitBux),
    scriptTix: sanitizeNonNegInt(existing.scriptTix),
    activeStreakClaimed: Boolean(existing.activeStreakClaimed),
  };
}

export function computeActivePlayStreakBonus(
  lastActivePlayDate: string | undefined,
  currentStreak: number | undefined,
  nowMs = Date.now()
): ActiveStreakBonusResult {
  const today = todayUtcStr(nowMs);
  const yesterday = yesterdayUtcStr(nowMs);
  const safeStreak = sanitizeNonNegInt(currentStreak);
  if (lastActivePlayDate === today) {
    return { awarded: false, today, nextStreak: safeStreak, bonusTix: 0, bonusBux: 0, isMilestone: false };
  }
  const nextStreak = lastActivePlayDate === yesterday ? safeStreak + 1 : 1;
  const isMilestone = nextStreak % 7 === 0;
  const bonusTix = isMilestone ? 15 : 5 + Math.min((nextStreak - 1) % 7, 5) * 2;
  const bonusBux = isMilestone ? 10 : 2;
  return { awarded: true, today, nextStreak, bonusTix, bonusBux, isMilestone };
}

export function computeSessionRewardRaw(input: {
  placeId?: string;
  kos?: number;
  wins?: number;
  obbySec?: unknown;
}): {
  effectiveKos: number;
  effectiveWins: number;
  obbyFinished: boolean;
  isActivePlay: boolean;
  rawTix: number;
  rawBux: number;
} {
  const isObby = input.placeId === 'obby';
  const obbyFinished =
    isObby &&
    typeof input.obbySec === 'number' &&
    Number.isFinite(input.obbySec) &&
    input.obbySec >= 8 &&
    input.obbySec <= 3600;
  const effectiveKos = isObby ? 0 : Math.max(0, Math.min(12, Math.floor(Number(input.kos) || 0)));
  const effectiveWins = isObby ? 0 : Math.max(0, Math.min(2, Math.floor(Number(input.wins) || 0)));
  const isActivePlay = effectiveKos > 0 || effectiveWins > 0 || obbyFinished;
  const rawTix = effectiveKos * 4 + effectiveWins * 15 + (obbyFinished ? 15 : 0);
  const rawBux = Math.floor(effectiveKos / 2) * 2 + effectiveWins * 8 + (obbyFinished ? 8 : 0);
  return { effectiveKos, effectiveWins, obbyFinished, isActivePlay, rawTix, rawBux };
}

export function computeCurrencyExchange(
  tix: number,
  roadbux: number,
  direction: 'tix_to_bux' | 'bux_to_tix',
  rawUnits: unknown,
  alreadyExchangedTodayBux = 0
):
  | { ok: true; nextTix: number; nextBux: number; units: number; spentLabel: string; gainedLabel: string }
  | { ok: false; error: string } {
  if (typeof rawUnits === 'boolean' || rawUnits === null || rawUnits === undefined || rawUnits === '') {
    return { ok: false, error: `Exchange amount must be a whole number between 1 and ${MAX_DAILY_EXCHANGE_BUX}.` };
  }
  const units = typeof rawUnits === 'number' ? rawUnits : Number(rawUnits);
  if (!Number.isInteger(units) || units < 1 || units > MAX_DAILY_EXCHANGE_BUX) {
    return { ok: false, error: `Exchange amount must be a whole number between 1 and ${MAX_DAILY_EXCHANGE_BUX}.` };
  }
  const already = sanitizeNonNegInt(alreadyExchangedTodayBux);
  const remaining = Math.max(0, MAX_DAILY_EXCHANGE_BUX - already);
  if (units > remaining) {
    return {
      ok: false,
      error:
        remaining === 0
          ? `Daily exchange limit reached (${MAX_DAILY_EXCHANGE_BUX} R$/day). Try again tomorrow.`
          : `Daily exchange limit exceeded (${remaining} of ${MAX_DAILY_EXCHANGE_BUX} R$ remaining today).`,
    };
  }
  if (direction === 'tix_to_bux') {
    const costTix = units * TIX_PER_ROADBUX;
    if (tix < costTix) {
      return { ok: false, error: `Not enough Tix (need ${costTix} Tix for ${units} R$).` };
    }
    return {
      ok: true,
      nextTix: tix - costTix,
      nextBux: roadbux + units,
      units,
      spentLabel: `${costTix} Tix`,
      gainedLabel: `${units} R$`,
    };
  }
  return { ok: false, error: 'Only Tix -> Roadbux conversion is enabled.' };
}
