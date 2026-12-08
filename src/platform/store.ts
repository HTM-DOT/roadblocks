// Offline Sandbox isolated localStorage store for Roadblocks (strictly roadblocks_offline_* keys).
// Zero fake/seeded high scores, comments, visits, or ratings. Generates persistent 'Player [randomID]'.

import {
  type AvatarConfig,
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  defaultAvatar,
  sanitizeAvatar,
  isItemFree,
} from '../engine/avatar';
import { ALL_BADGES, type BadgeDef, type PlaceId } from './places';
import {
  STARTER_TIX,
  STARTER_ROADBUX,
  MAX_DAILY_EXCHANGE_BUX,
  SESSION_DAILY_TIX_CAP,
  SESSION_DAILY_BUX_CAP,
  DAILY_QUEST_DEFS,
  MAX_SAVED_OUTFITS,
  createDailyQuestState,
  ensureDailyQuestState,
  ensureDailyEconomyState,
  advanceDailyQuests,
  computeActivePlayStreakBonus,
  computeSessionRewardRaw,
  computeCurrencyExchange,
  todayUtcStr,
  type DailyQuestState,
  type UserDailyEconomyState,
  type ActiveStreakBonusResult,
} from './quests';
import type { SavedOutfitRecord } from '../../server/types';

export interface HighScoreEntry {
  name: string;
  scoreLabel: string;
  value: number;
  date: string;
}

export interface GuestbookEntry {
  id: string;
  author: string;
  avatar: AvatarConfig;
  text: string;
  ts: number;
}

export interface OfflineProfile {
  username: string;
  tix: number;
  roadbux: number;
  avatar: AvatarConfig;
  ownedHats: number[];
  ownedFaces: number[];
  ownedTShirts: number[];
  ownedCustomTShirts: string[];
  customTShirtId: string | null;
  customTShirtPixels: number[] | null;
  stats: {
    totalWins: number;
    totalKos: number;
    roundsPlayed: number;
    obbyBestSec: number | null;
    visitsByPlace: Record<string, number>;
    recentlyPlayed: string[];
  };
  lastLoginDate?: string;
  lastActivePlayDate?: string;
  loginStreak?: number;
  dailyQuests?: DailyQuestState;
  dailyEconomy?: UserDailyEconomyState;
  savedOutfits?: SavedOutfitRecord[];
  favorites: string[];
  votes: Record<string, 'up' | 'down'>;
  badges: Record<string, boolean>;
  highScores: Record<string, HighScoreEntry[]>;
  guestbook: Record<string, GuestbookEntry[]>;
  settings: {
    qualityScale: number;
    volume: number;
    shiftLock: boolean;
    /** Camera look multiplier (1 = default). Optional so saved profiles without it still load. */
    mouseSensitivity?: number;
    showPerfHud: boolean;
    lanSignalUrl: string;
    touchControls?: boolean;
    muted?: boolean;
  };
}

const OFFLINE_STORAGE_KEY = 'roadblocks_offline_profile_v1';
const PLAYER_ID_KEY = 'roadblocks_default_player_id_v1';

export function sanitizeOfflineUsername(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  let cleaned = '';
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += name[i];
  }
  const trimmed = cleaned.trim().slice(0, 18);
  return trimmed.length > 0 ? trimmed : null;
}

export function getOrCreateDefaultPlayerName(): string {
  try {
    const existing = localStorage.getItem(PLAYER_ID_KEY);
    if (existing && /^Player \d{5}$/.test(existing)) return existing;
    const id = Math.floor(10000 + Math.random() * 90000);
    const name = `Player ${id}`;
    localStorage.setItem(PLAYER_ID_KEY, name);
    return name;
  } catch {
    return `Player ${Math.floor(10000 + Math.random() * 90000)}`;
  }
}

function createDefaultOfflineProfile(): OfflineProfile {
  const host = typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';
  const proto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'https:' : 'http:';
  const today = todayUtcStr();
  return {
    username: getOrCreateDefaultPlayerName(),
    tix: STARTER_TIX,
    roadbux: STARTER_ROADBUX,
    avatar: defaultAvatar(),
    ownedHats: [0, 1, 2],
    ownedFaces: [0, 1, 2, 3, 4, 5],
    ownedTShirts: [0, 1, 2, 3, 4, 5],
    ownedCustomTShirts: [],
    customTShirtId: null,
    customTShirtPixels: null,
    stats: {
      totalWins: 0,
      totalKos: 0,
      roundsPlayed: 0,
      obbyBestSec: null,
      visitsByPlace: {},
      recentlyPlayed: [],
    },
    lastLoginDate: today,
    lastActivePlayDate: '',
    loginStreak: 0,
    dailyQuests: createDailyQuestState(today),
    dailyEconomy: ensureDailyEconomyState(undefined, today),
    savedOutfits: [],
    favorites: [],
    votes: {},
    badges: {},
    highScores: {},
    guestbook: {},
    settings: {
      qualityScale: 1.0,
      volume: 0.8,
      shiftLock: false,
      showPerfHud: false,
      lanSignalUrl: `${proto}//${host}:3001`,
    },
  };
}

type Listener = () => void;

export class OfflineSandboxStore {
  private profile: OfflineProfile;
  private listeners = new Set<Listener>();

  constructor() {
    this.profile = this.load();
  }

  private load(): OfflineProfile {
    const def = createDefaultOfflineProfile();
    try {
      const raw = localStorage.getItem(OFFLINE_STORAGE_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw) as Partial<OfflineProfile>;
      const safeNonNegInt = (v: unknown, fallback: number): number =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
      const rawVisits = parsed.stats?.visitsByPlace;
      const visitsByPlace: Record<string, number> = {};
      if (rawVisits && typeof rawVisits === 'object') {
        for (const [k, v] of Object.entries(rawVisits)) {
          const n = safeNonNegInt(v, -1);
          if (n >= 0) visitsByPlace[k] = n;
        }
      }
      const rawObbyBest = parsed.stats?.obbyBestSec;
      const obbyBestSec =
        typeof rawObbyBest === 'number' && Number.isFinite(rawObbyBest) && rawObbyBest > 0 ? rawObbyBest : null;
      return {
        ...def,
        ...parsed,
        username: sanitizeOfflineUsername(parsed.username) ?? def.username,
        tix: safeNonNegInt(parsed.tix, def.tix),
        roadbux: safeNonNegInt(parsed.roadbux, def.roadbux),
        avatar: sanitizeAvatar(parsed.avatar),
        ownedHats: Array.isArray(parsed.ownedHats) ? Array.from(new Set([0, 1, 2, ...parsed.ownedHats])) : def.ownedHats,
        ownedFaces: Array.isArray(parsed.ownedFaces) ? Array.from(new Set([0, 1, 2, 3, 4, 5, ...parsed.ownedFaces])) : def.ownedFaces,
        ownedTShirts: Array.isArray(parsed.ownedTShirts) ? Array.from(new Set([0, 1, 2, 3, 4, 5, ...parsed.ownedTShirts])) : def.ownedTShirts,
        ownedCustomTShirts: Array.isArray(parsed.ownedCustomTShirts) ? parsed.ownedCustomTShirts : [],
        customTShirtId: parsed.customTShirtId ?? null,
        customTShirtPixels: Array.isArray(parsed.customTShirtPixels) ? parsed.customTShirtPixels : null,
        stats: {
          ...def.stats,
          ...(parsed.stats || {}),
          totalWins: safeNonNegInt(parsed.stats?.totalWins, 0),
          totalKos: safeNonNegInt(parsed.stats?.totalKos, 0),
          roundsPlayed: safeNonNegInt(parsed.stats?.roundsPlayed, 0),
          obbyBestSec,
          visitsByPlace,
          recentlyPlayed: Array.isArray(parsed.stats?.recentlyPlayed) ? parsed.stats.recentlyPlayed : [],
        },
        lastLoginDate: parsed.lastLoginDate || def.lastLoginDate,
        lastActivePlayDate: typeof parsed.lastActivePlayDate === 'string' ? parsed.lastActivePlayDate : undefined,
        loginStreak: Math.max(0, Math.floor(Number(parsed.loginStreak) || 0)),
        dailyQuests: ensureDailyQuestState(parsed.dailyQuests, todayUtcStr()),
        dailyEconomy: ensureDailyEconomyState(
          parsed.dailyEconomy,
          todayUtcStr(),
          parsed.lastActivePlayDate === undefined ? parsed.lastLoginDate : undefined
        ),
        savedOutfits: Array.isArray(parsed.savedOutfits) ? parsed.savedOutfits.slice(0, MAX_SAVED_OUTFITS) : [],
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
        votes: { ...(parsed.votes || {}) },
        badges: { ...(parsed.badges || {}) },
        highScores: { ...(parsed.highScores || {}) },
        guestbook: { ...(parsed.guestbook || {}) },
        settings: { ...def.settings, ...(parsed.settings || {}) },
      };
    } catch {
      return def;
    }
  }

  private save(): void {
    try {
      localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(this.profile));
    } catch { /* ignore */ }
    for (const fn of this.listeners) fn();
  }

  public subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public get(): OfflineProfile {
    return this.profile;
  }

  public setUsername(name: string): void {
    const clean = sanitizeOfflineUsername(name) ?? getOrCreateDefaultPlayerName();
    if (clean === this.profile.username) return;
    this.profile.username = clean;
    this.save();
  }

  public setAvatar(cfg: AvatarConfig): void {
    this.profile.avatar = sanitizeAvatar(cfg);
    this.save();
  }

  public buyHat(hatId: number): boolean {
    const def = HAT_DEFS.find((h) => h.id === hatId);
    if (!def || def.bundleOnly) return false;
    if (this.profile.ownedHats.includes(hatId)) return true;
    const hasBadge = def.badgeReq ? !!this.profile.badges[def.badgeReq] : false;
    if (!hasBadge && !isItemFree(def)) {
      if (def.currency === 'bux') {
        if (this.profile.roadbux < def.price) return false;
        this.profile.roadbux -= def.price;
      } else {
        if (this.profile.tix < def.price) return false;
        this.profile.tix -= def.price;
      }
    }
    this.profile.ownedHats.push(hatId);
    this.profile.avatar.hat = hatId;
    this.save();
    return true;
  }

  public buyFace(faceId: number): boolean {
    const def = FACE_DEFS.find((f) => f.id === faceId);
    if (!def || def.bundleOnly) return false;
    if (this.profile.ownedFaces.includes(faceId)) return true;
    if (!isItemFree(def)) {
      if (def.currency === 'bux') {
        if (this.profile.roadbux < def.price) return false;
        this.profile.roadbux -= def.price;
      } else {
        if (this.profile.tix < def.price) return false;
        this.profile.tix -= def.price;
      }
    }
    this.profile.ownedFaces.push(faceId);
    this.profile.avatar.face = faceId;
    this.save();
    return true;
  }

  public buyTShirt(tshirtId: number): boolean {
    const def = TSHIRT_DEFS.find((t) => t.id === tshirtId);
    if (!def || def.bundleOnly) return false;
    if (this.profile.ownedTShirts.includes(tshirtId)) return true;
    if (!isItemFree(def)) {
      if (def.currency === 'bux') {
        if (this.profile.roadbux < def.price) return false;
        this.profile.roadbux -= def.price;
      } else {
        if (this.profile.tix < def.price) return false;
        this.profile.tix -= def.price;
      }
    }
    this.profile.ownedTShirts.push(tshirtId);
    this.profile.avatar.tshirt = tshirtId;
    this.save();
    return true;
  }


  public setCustomTShirt(id: string | null, pixels: number[] | null): void {
    this.profile.customTShirtId = id;
    this.profile.customTShirtPixels = pixels ? [...pixels] : null;
    this.save();
  }

  public removeOwnedCustomTShirt(id: string): void {
    this.profile.ownedCustomTShirts = this.profile.ownedCustomTShirts.filter((tid) => tid !== id);
    if (this.profile.customTShirtId === id) {
      this.profile.customTShirtId = null;
      this.profile.customTShirtPixels = null;
    }
    if (Array.isArray(this.profile.savedOutfits)) {
      for (const outfit of this.profile.savedOutfits) {
        if (outfit.customTShirtId === id) outfit.customTShirtId = null;
      }
    }
    this.save();
  }

  public isFaceUnlocked(faceId: number): boolean {
    const def = FACE_DEFS.find((f) => f.id === faceId);
    if (!def) return false;
    if (isItemFree(def)) return true;
    return this.profile.ownedFaces.includes(faceId);
  }

  public isTShirtUnlocked(tshirtId: number): boolean {
    const def = TSHIRT_DEFS.find((t) => t.id === tshirtId);
    if (!def) return false;
    if (isItemFree(def)) return true;
    return this.profile.ownedTShirts.includes(tshirtId);
  }

  public spendCurrency(tix: number, roadbux: number): boolean {
    if (!Number.isFinite(tix) || !Number.isFinite(roadbux) || tix < 0 || roadbux < 0) return false;
    if (this.profile.tix < tix || this.profile.roadbux < roadbux) return false;
    this.profile.tix -= tix;
    this.profile.roadbux -= roadbux;
    this.save();
    return true;
  }

  public grantOwnedItem(kind: 'hat' | 'face' | 'tshirt' | 'custom-tshirt', id: number | string): void {
    if (kind === 'hat' && !this.profile.ownedHats.includes(Number(id))) this.profile.ownedHats.push(Number(id));
    else if (kind === 'face' && !this.profile.ownedFaces.includes(Number(id))) this.profile.ownedFaces.push(Number(id));
    else if (kind === 'tshirt' && !this.profile.ownedTShirts.includes(Number(id))) this.profile.ownedTShirts.push(Number(id));
    else if (kind === 'custom-tshirt' && !this.profile.ownedCustomTShirts.includes(String(id))) this.profile.ownedCustomTShirts.push(String(id));
    this.save();
  }

  public getApprovalPct(placeId: PlaceId) {
    return this.getApproval(placeId);
  }

  public isHatUnlocked(hatId: number): boolean {
    const def = HAT_DEFS.find((h) => h.id === hatId);
    if (!def) return false;
    if (isItemFree(def) || this.profile.ownedHats.includes(hatId)) return true;
    if (def.badgeReq && this.profile.badges[def.badgeReq]) return true;
    return false;
  }

  public toggleFavorite(placeId: string): boolean {
    const idx = this.profile.favorites.indexOf(placeId);
    if (idx >= 0) {
      this.profile.favorites.splice(idx, 1);
      this.save();
      return false;
    }
    this.profile.favorites.push(placeId);
    this.save();
    return true;
  }

  public setVote(placeId: string, vote: 'up' | 'down'): void {
    if (this.profile.votes[placeId] === vote) delete this.profile.votes[placeId];
    else this.profile.votes[placeId] = vote;
    this.save();
  }

  public recordVisit(placeId: string): void {
    this.profile.stats.visitsByPlace[placeId] = (this.profile.stats.visitsByPlace[placeId] || 0) + 1;
    const rec = this.profile.stats.recentlyPlayed.filter((p) => p !== placeId);
    rec.unshift(placeId);
    this.profile.stats.recentlyPlayed = rec.slice(0, 6);
    if (placeId === 'crossroads') this.unlockBadge('crossroads_welcome');
    else this.save();
  }

  public unlockBadge(badgeId: string): boolean {
    if (this.profile.badges[badgeId]) return false;
    const def = ALL_BADGES.find((b) => b.id === badgeId);
    if (!def) return false;
    this.profile.badges[badgeId] = true;
    this.profile.tix += def.rewardTix;
    this.profile.roadbux += def.rewardBux;
    this.save();
    return true;
  }

  public awardBadge(placeId: PlaceId, badgeId: string): BadgeDef | null {
    const def = ALL_BADGES.find((b) => b.id === badgeId);
    if (!def || def.placeId !== placeId) return null;
    if (this.profile.badges[def.id]) return null;
    this.profile.badges[def.id] = true;
    this.profile.tix += def.rewardTix;
    this.profile.roadbux += def.rewardBux;
    this.save();
    return def;
  }

  public recordSessionResult(
    placeId: string,
    deltaKos: number,
    deltaWins: number,
    roundsPlayed: number,
    sentChat: boolean,
    obbySec?: number
  ): { earnedTix: number; earnedBux: number; newBadges: string[]; streakBonus?: ActiveStreakBonusResult } {
    const safeRounds = Math.max(0, Math.min(2, Math.floor(Number(roundsPlayed) || 0)));
    const today = todayUtcStr();
    const legacyLoginDate = this.profile.lastActivePlayDate === undefined ? this.profile.lastLoginDate : undefined;
    const daily = ensureDailyEconomyState(this.profile.dailyEconomy, today, legacyLoginDate);
    this.profile.dailyEconomy = daily;

    const raw = computeSessionRewardRaw({ placeId, kos: deltaKos, wins: deltaWins, obbySec });
    const remainingTix = Math.max(0, SESSION_DAILY_TIX_CAP - daily.sessionTix);
    const remainingBux = Math.max(0, SESSION_DAILY_BUX_CAP - daily.sessionBux);
    const earnedTix = Math.min(raw.rawTix, remainingTix);
    const earnedBux = Math.min(raw.rawBux, remainingBux);

    daily.sessionTix += earnedTix;
    daily.sessionBux += earnedBux;
    this.profile.tix += earnedTix;
    this.profile.roadbux += earnedBux;

    let streakBonus: ActiveStreakBonusResult | undefined;
    if (raw.isActivePlay && !daily.activeStreakClaimed) {
      const effectiveLastPlay = this.profile.lastActivePlayDate ?? this.profile.lastLoginDate;
      const sb = computeActivePlayStreakBonus(effectiveLastPlay, this.profile.loginStreak);
      if (sb.awarded) {
        this.profile.tix += sb.bonusTix;
        this.profile.roadbux += sb.bonusBux;
        this.profile.lastActivePlayDate = sb.today;
        this.profile.loginStreak = sb.nextStreak;
        daily.activeStreakClaimed = true;
        streakBonus = sb;
      }
    }

    const effectiveKos = raw.effectiveKos;
    const effectiveWins = raw.effectiveWins;
    this.profile.stats.totalKos += effectiveKos;
    this.profile.stats.totalWins += effectiveWins;
    this.profile.stats.roundsPlayed += safeRounds;

    const newBadges: string[] = [];
    const tryUnlock = (id: string) => {
      if (!this.profile.badges[id]) {
        const def = ALL_BADGES.find((b) => b.id === id);
        if (def) {
          this.profile.badges[id] = true;
          this.profile.tix += def.rewardTix;
          this.profile.roadbux += def.rewardBux;
          newBadges.push(def.name);
        }
      }
    };

    if (this.profile.stats.totalKos >= 10) tryUnlock('crossroads_bloxxer');
    if (sentChat) tryUnlock('crossroads_social');
    if (placeId === 'sfoth' && effectiveKos >= 1) tryUnlock('sfoth_firstko');
    if (placeId === 'sfoth' && effectiveKos >= 5) tryUnlock('sfoth_streak');
    if (placeId === 'sfoth' && effectiveWins >= 1) tryUnlock('sfoth_champion');
    if (placeId === 'doomspire' && effectiveWins >= 1) tryUnlock('doom_victor');
    if (placeId === 'doomspire' && effectiveKos >= 3) tryUnlock('doom_demo');
    if (placeId === 'disaster' && effectiveWins >= 1) tryUnlock('dis_survivor');
    if (placeId === 'spleef' && effectiveWins >= 1) tryUnlock('spleef_win');
    if (this.profile.stats.totalWins >= 3) tryUnlock('spleef_champ');
    if (raw.obbyFinished && typeof obbySec === 'number') {
      tryUnlock('obby_finisher');
      if (obbySec < 45) tryUnlock('obby_speed');
      if (this.profile.stats.obbyBestSec === null || obbySec < this.profile.stats.obbyBestSec) {
        this.profile.stats.obbyBestSec = +obbySec.toFixed(1);
      }
      this.addHighScore('obby', `${obbySec.toFixed(1)}s`, obbySec, true);
    }
    if (effectiveKos > 0 && (placeId === 'crossroads' || placeId === 'sfoth')) {
      this.addHighScore(placeId, `${effectiveKos} KOs`, effectiveKos, false);
    }
    if (effectiveWins > 0) {
      const label = placeId === 'disaster' ? `${effectiveWins} Survivals` : `${effectiveWins} Wins`;
      this.addHighScore(placeId, label, effectiveWins, false);
    }

    this.profile.dailyQuests = advanceDailyQuests(this.profile.dailyQuests, {
      rounds: safeRounds,
      kos: effectiveKos,
      wins: effectiveWins,
    });
    this.save();
    return { earnedTix, earnedBux, newBadges, streakBonus };
  }

  private addHighScore(placeId: string, scoreLabel: string, value: number, lowerIsBetter: boolean): void {
    const list = [...(this.profile.highScores[placeId] || [])];
    const now = new Date();
    const date = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
    list.push({ name: this.profile.username, scoreLabel, value, date });
    list.sort((a, b) => (lowerIsBetter ? a.value - b.value : b.value - a.value));
    this.profile.highScores[placeId] = list.slice(0, 8);
  }

  public addGuestbookComment(placeId: string, text: string): void {
    const clean = text.trim().slice(0, 220);
    if (!clean) return;
    const list = [...(this.profile.guestbook[placeId] || [])];
    list.unshift({
      id: 'gb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      author: this.profile.username,
      avatar: { ...this.profile.avatar },
      text: clean,
      ts: Date.now(),
    });
    this.profile.guestbook[placeId] = list.slice(0, 20);
    this.save();
  }

  public deleteGuestbookComment(placeId: string, commentId: string): boolean {
    const list = this.profile.guestbook[placeId];
    if (!Array.isArray(list)) return false;
    const next = list.filter((c) => c.id !== commentId);
    if (next.length === list.length) return false;
    this.profile.guestbook[placeId] = next;
    this.save();
    return true;
  }

  public updateSettings(patch: Partial<OfflineProfile['settings']>): void {
    this.profile.settings = { ...this.profile.settings, ...patch };
    this.save();
  }

  public getApproval(placeId: string): { pct: number | null; likes: number; dislikes: number } {
    const v = this.profile.votes[placeId];
    const likes = v === 'up' ? 1 : 0;
    const dislikes = v === 'down' ? 1 : 0;
    const total = likes + dislikes;
    return { pct: total > 0 ? Math.round((likes / total) * 100) : null, likes, dislikes };
  }

  public getPlaceVisits(placeId: string): number {
    return this.profile.stats.visitsByPlace[placeId] || 0;
  }

  public getPlaceFavorites(placeId: string): number {
    return this.profile.favorites.includes(placeId) ? 1 : 0;
  }

  public claimOfflineDailyBonus(): { awarded: boolean; streak: number; bonusTix: number } {
    const next = ensureDailyQuestState(this.profile.dailyQuests, todayUtcStr());
    if (next.date !== this.profile.dailyQuests?.date) {
      this.profile.dailyQuests = next;
      this.save();
    }
    return { awarded: false, streak: Math.max(0, Math.floor(Number(this.profile.loginStreak) || 0)), bonusTix: 0 };
  }

  public getDailyQuests(): DailyQuestState {
    const q = ensureDailyQuestState(this.profile.dailyQuests, todayUtcStr());
    if (q.date !== this.profile.dailyQuests?.date) {
      this.profile.dailyQuests = q;
      this.save();
    }
    return q;
  }

  public claimDailyQuest(questId: string): { ok: true; rewardTix: number; rewardBux: number } | { ok: false; error: string } {
    const def = DAILY_QUEST_DEFS.find((x) => x.id === questId);
    if (!def) return { ok: false, error: 'Quest not found.' };
    const q = this.getDailyQuests();
    if (q.claimed[def.id]) return { ok: false, error: 'Quest already claimed today.' };
    if ((q.progress[def.id] || 0) < def.target) return { ok: false, error: 'Quest not completed yet.' };
    q.claimed[def.id] = true;
    this.profile.dailyQuests = q;
    this.profile.tix += def.rewardTix;
    this.profile.roadbux += def.rewardBux;
    this.save();
    return { ok: true, rewardTix: def.rewardTix, rewardBux: def.rewardBux };
  }

  public exchangeCurrency(direction: 'tix_to_bux' | 'bux_to_tix', units: number) {
    const today = todayUtcStr();
    const legacyLoginDate = this.profile.lastActivePlayDate === undefined ? this.profile.lastLoginDate : undefined;
    const daily = ensureDailyEconomyState(this.profile.dailyEconomy, today, legacyLoginDate);
    this.profile.dailyEconomy = daily;
    const res = computeCurrencyExchange(this.profile.tix, this.profile.roadbux, direction, units, daily.exchangedBux);
    if (!res.ok) return res;
    this.profile.tix = res.nextTix;
    this.profile.roadbux = res.nextBux;
    daily.exchangedBux += res.units;
    this.save();
    return res;
  }

  public getRemainingDailyExchangeBux(): number {
    const today = todayUtcStr();
    const legacyLoginDate = this.profile.lastActivePlayDate === undefined ? this.profile.lastLoginDate : undefined;
    const daily = ensureDailyEconomyState(this.profile.dailyEconomy, today, legacyLoginDate);
    return Math.max(0, MAX_DAILY_EXCHANGE_BUX - daily.exchangedBux);
  }

  public saveOutfit(name: string): { ok: true; outfit: SavedOutfitRecord } | { ok: false; error: string } {
    const list = this.profile.savedOutfits || [];
    if (list.length >= MAX_SAVED_OUTFITS) {
      return { ok: false, error: `Maximum of ${MAX_SAVED_OUTFITS} saved outfits reached. Delete one first.` };
    }
    const outfit: SavedOutfitRecord = {
      id: 'out-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      name: name.trim().slice(0, 28) || `Outfit #${list.length + 1}`,
      avatar: sanitizeAvatar(this.profile.avatar),
      customTShirtId: this.profile.customTShirtId,
      createdAt: Date.now(),
    };
    this.profile.savedOutfits = [outfit, ...list];
    this.save();
    return { ok: true, outfit };
  }

  public deleteOutfit(id: string): void {
    this.profile.savedOutfits = (this.profile.savedOutfits || []).filter((o) => o.id !== id);
    this.save();
  }

  public cleanupDeletedPlace(placeId: string): void {
    this.profile.favorites = this.profile.favorites.filter((id) => id !== placeId);
    delete this.profile.votes[placeId];
    this.profile.stats.recentlyPlayed = this.profile.stats.recentlyPlayed.filter((id) => id !== placeId);
    delete this.profile.stats.visitsByPlace[placeId];
    delete this.profile.highScores[placeId];
    delete this.profile.guestbook[placeId];
    this.save();
  }
}

export const store = new OfflineSandboxStore();
