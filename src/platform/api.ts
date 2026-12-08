// Unified Online Platform / Offline Sandbox Client for Roadblocks.
// Enforces crystal-clear Online vs. Offline mode separation, isolated storage namespaces,
// packed 12,000-brick Place publishing, and 1-click Offline-to-Online Studio draft import.

import {
  MAX_STUDIO_BRICKS,
  MAX_GAMEPASSES_PER_PLACE,
  MIN_GAMEPASS_PRICE_BUX,
  MAX_GAMEPASS_PRICE_BUX,
  packBricks,
  unpackBricks,
  type PublishedPlaceRecord,
  type PublishedPlaceSummary,
  type CustomCatalogItem,
  type UserPublicSummary,
  type FeedPostRecord,
  type NotificationRecord,
  type GuestbookRecord,
  type HighScoreRecord,
  type ItemCommentRecord,
  type LiveWsServerInfo,
  type SerializedBrick,
  type BlockScriptDoc,
  type CustomSfxAsset,
  type CustomToolDef,
  type JointDef,
  type StudioCameraPose,
  type SavedOutfitRecord,
  type PrivateMessageRecord,
  type GlobalLeaderboardsResponse,
  type LimitedItemMeta,
  type LimitedInstanceRecord,
  type TradeRecord,
  type PlaceGamepassRecord,
  type PlaceTeamDef,
  type DataStorePrimitive,
  type PlayerDataMap,
  type LeaderboardEntry,
  type SiteNotice,
  type SiteThemeName,
} from '../../server/types';
import { computeSellerPayout } from './economy';
import {
  MAX_DAILY_EXCHANGE_BUX,
  createDailyQuestState,
  ensureDailyQuestState,
  ensureDailyEconomyState,
  todayUtcStr,
  type DailyQuestState,
  type UserDailyEconomyState,
  type ActiveStreakBonusResult,
} from './quests';
import { PLACE_BY_ID, PLACES, type PlaceId } from './places';
import { loadOfficialPlaceRecord } from './officialPlaces/lazy';
import {
  type AvatarConfig,
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  formatItemPrice,
  isItemFree,
  registerLiveItems,
  type LiveItemDef,
} from '../engine/avatar';
import { store, getOrCreateDefaultPlayerName } from './store';
import { sanitizeGui, type GuiElement } from '../engine/gui';
import { sanitizeAnimations, type CustomAnimation } from '../engine/charLook';

export type PlaceGamepassView = PlaceGamepassRecord & { owned: boolean };

export interface PlaceDataStoreSnapshot {
  globals: PlayerDataMap;
  players: Array<{ userId: string; username?: string; data: PlayerDataMap }>;
  leaderboards: Record<string, LeaderboardEntry[]>;
}

export interface ResaleListingView {
  instanceId: string;
  itemKey: string;
  sellerId: string;
  sellerName: string;
  serial: number | null;
  priceBux: number;
  listedAt: number;
}

export interface TradesResponse {
  trades: TradeRecord[];
  usersById: Record<string, { id: string; username: string; avatar: AvatarConfig }>;
  instancesById: Record<string, LimitedInstanceRecord>;
}

export type AppMode = 'unset' | 'online' | 'offline';
export type ConnectionMode = 'connecting' | 'online' | 'offline';

export interface OnlineUserSelf {
  id: string;
  username: string;
  isOfficial?: boolean;
  createdAt: number;
  loginStreak?: number;
  dailyQuests?: DailyQuestState;
  dailyEconomy?: UserDailyEconomyState;
  savedOutfits?: SavedOutfitRecord[];
  unreadMessages?: number;
  tix: number;
  roadbux: number;
  bio: string;
  statusBlurb: string;
  avatar: AvatarConfig;
  customTShirtId: string | null;
  customTShirtPixels: number[] | null;
  ownedHats: number[];
  ownedFaces: number[];
  ownedTShirts: number[];
  ownedCustomTShirts: string[];
  ownedGamepasses?: string[];
  limitedInstances?: LimitedInstanceRecord[];
  badges: Record<string, boolean>;
  favorites: string[];
  votes: Record<string, 'up' | 'down'>;
  blockedUsers?: string[];
  stats: {
    totalWins: number;
    totalKos: number;
    roundsPlayed: number;
    obbyBestSec: number | null;
    visitsByPlace: Record<string, number>;
    recentlyPlayed: string[];
  };
}

export interface FriendsData {
  friends: UserPublicSummary[];
  incoming: Array<{ requestId: string; user: UserPublicSummary }>;
  outgoing: Array<{ requestId: string; user: UserPublicSummary }>;
}

const DISCOVERY_RAW_URL = 'https://raw.githubusercontent.com/HTM-DOT/roadblocks/server-endpoint/server.json';
const DISCOVERY_API_URL = 'https://api.github.com/repos/HTM-DOT/roadblocks/contents/server.json?ref=server-endpoint';
const DISCOVERY_CACHE_MS = 60_000;
const API_FETCH_TIMEOUT_MS = 15_000;
const WS_RECONNECT_BASE_MS = 1200;
const WS_RECONNECT_MAX_MS = 20_000;
const WS_HEALTH_REPROBE_AFTER = 3;

function isStaticFrontendHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h.endsWith('.github.io') || h.endsWith('.hf.space') || h.endsWith('.pages.dev') || h.endsWith('.vercel.app');
}

function isEphemeralOrLegacyServerUrl(url: string): boolean {
  const u = url.trim().toLowerCase();
  if (!u) return true;
  return u.includes('.trycloudflare.com') || u.includes('br-little-butterfly-bc9r41rt-roadblocks.compute');
}

export function parseDiscoveryPayload(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const raw = (data as { url?: unknown }).url;
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/\/$/, '');
  if (!/^https?:\/\/[^/\s]+$/i.test(clean)) return null;
  return clean;
}

function safeStorageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    /* ignore storage quota/security errors */
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    /* ignore storage security errors */
  }
}

const APP_MODE_KEY = 'roadblocks_app_mode_v1';
const ONLINE_TOKEN_KEY = 'roadblocks_online_token_v1';
const ONLINE_SERVER_URL_KEY = 'roadblocks_online_server_url_v1';
const OFFLINE_PLACES_KEY = 'roadblocks_offline_places_v1';
const OFFLINE_TSHIRTS_KEY = 'roadblocks_offline_tshirts_v1';
const OFFLINE_GAMEPASSES_KEY = 'roadblocks_offline_gamepasses_v1';
const OFFLINE_OWNED_GAMEPASSES_KEY = 'roadblocks_offline_owned_gamepasses_v1';

type Listener = () => void;
type BinaryHandler = (ab: ArrayBuffer) => void;
type RoomEventHandler = (ev: Record<string, unknown>) => void;

export class PlatformClient {
  public appMode: AppMode = 'unset';
  public mode: ConnectionMode = 'offline';
  public serverUrl = '';
  public token: string | null = null;
  public currentUser: OnlineUserSelf | null = null;
  public guestName: string;
  public dailyStipendBanner = false;
  /** Active site banners / live events from the admin portal (GET /api/live). */
  public liveNotices: SiteNotice[] = [];
  private liveSig = '';
  private liveTimer = 0;
  public lastConnectError = '';
  public sessionExpiredMessage = '';

  // Online-only synced state
  public wsServers: LiveWsServerInfo[] = [];
  public communityPlaces: PublishedPlaceSummary[] = [];
  public officialCounters: Record<string, { visits: number; likes: number; dislikes: number; favorites: number }> = {};
  public customCatalog: CustomCatalogItem[] = [];
  public catalogSales: Record<string, number> = {};
  public limitedMeta: Record<string, LimitedItemMeta> = {};
  public resaleListings: ResaleListingView[] = [];
  public rapByItem: Record<string, number | null> = {};
  public feed: FeedPostRecord[] = [];
  public friendsData: FriendsData = { friends: [], incoming: [], outgoing: [] };
  public notifications: NotificationRecord[] = [];
  public unreadNotifications = 0;
  public pendingInboundTradesCount = 0;

  // Offline-only isolated state (never mixed into Online state unless explicitly imported!)
  public offlinePlaces: PublishedPlaceRecord[] = [];
  public offlineTShirts: CustomCatalogItem[] = [];

  // Cache of full unpacked online places
  private fullPlaceCache = new Map<string, PublishedPlaceRecord>();
  // Cache of known online gamepass IDs per placeId (used for cleanup on deletePlace)
  private placeGamepassIdsCache = new Map<string, string[]>();
  // Cache of known online gamepass records per placeId (used for name/creator lookup in ownsGamepass)
  private placeGamepassesCache = new Map<string, PlaceGamepassRecord[]>();

  private ws: WebSocket | null = null;
  private wsAuthReady = false;
  private wsReconnectAttempts = 0;
  private wsBlockedByKick = false;
  private wsLastPongAt = 0;
  private wsAwaitingPong = false;
  private connectGen = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | number = 0;
  private wsHeartbeatTimer: ReturnType<typeof setInterval> | number = 0;
  // Friends/presence are re-fetched on a timer: presence_list events can be missed (WS drop, hidden tab).
  private socialPollTimer: ReturnType<typeof setInterval> | number = 0;
  private socialRefreshInFlight: Promise<void> | null = null;
  private presenceRefreshTimer: ReturnType<typeof setTimeout> | number = 0;
  private presenceRefreshInFlight: Promise<void> | null = null;
  private activeRoomSession: { serverId: string; sessionToken: string } | null = null;
  private listeners = new Set<Listener>();
  private sessionExpiredListeners = new Set<(reason: string) => void>();
  private binaryHandler: BinaryHandler | null = null;
  private pendingBinaryFrames: ArrayBuffer[] = [];
  private roomEventHandler: RoomEventHandler | null = null;
  private roomJoinListeners = new Set<RoomEventHandler>();
  private hasCustomServerUrl = false;
  private discoveredCache: { url: string; fetchedAt: number } | null = null;

  constructor() {
    this.token = safeStorageGet(ONLINE_TOKEN_KEY);
    this.guestName = getOrCreateDefaultPlayerName();

    const params = new URLSearchParams(window.location.search);
    const qpServer = params.get('server')?.trim().replace(/\/$/, '');
    const savedUrl = safeStorageGet(ONLINE_SERVER_URL_KEY)?.trim().replace(/\/$/, '') || '';
    if (qpServer && /^https?:\/\//i.test(qpServer)) {
      this.serverUrl = qpServer;
      this.hasCustomServerUrl = true;
    } else if (savedUrl && !isEphemeralOrLegacyServerUrl(savedUrl)) {
      this.serverUrl = savedUrl;
      this.hasCustomServerUrl = true;
    } else if (isStaticFrontendHost(window.location.hostname)) {
      this.serverUrl = '';
      if (savedUrl) {
        try { localStorage.removeItem(ONLINE_SERVER_URL_KEY); } catch { /* ignore */ }
      }
    } else if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      this.serverUrl = window.location.origin;
    } else {
      this.serverUrl = '';
    }

    const qpMode = params.get('mode');
    if (qpMode === 'online' || qpMode === 'offline') {
      this.appMode = qpMode;
      try { localStorage.setItem(APP_MODE_KEY, qpMode); } catch { /* ignore */ }
    } else {
      const savedMode = safeStorageGet(APP_MODE_KEY);
      if (savedMode === 'online' || savedMode === 'offline') {
        this.appMode = savedMode;
      } else {
        this.appMode = 'unset';
      }
    }

    this.loadOfflineStorage();
  }

  private loadOfflineStorage(): void {
    try {
      const lp = safeStorageGet(OFFLINE_PLACES_KEY);
      if (lp) {
        const parsed = JSON.parse(lp) as PublishedPlaceRecord[];
        if (Array.isArray(parsed)) this.offlinePlaces = parsed;
      }
    } catch { /* ignore */ }
    try {
      const lt = safeStorageGet(OFFLINE_TSHIRTS_KEY);
      if (lt) {
        const parsed = JSON.parse(lt) as CustomCatalogItem[];
        if (Array.isArray(parsed)) this.offlineTShirts = parsed;
      }
    } catch { /* ignore */ }
  }

  private saveOfflinePlaces(): void {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(OFFLINE_PLACES_KEY, JSON.stringify(this.offlinePlaces));
    } catch {
      throw new Error('Offline storage full (browser ~5 MB limit). Publish online or reduce brick count.');
    }
  }

  private saveOfflineTShirts(): void {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(OFFLINE_TSHIRTS_KEY, JSON.stringify(this.offlineTShirts));
    } catch {
      throw new Error('Offline storage full (browser ~5 MB limit).');
    }
  }

  public subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public onSessionExpired(fn: (reason: string) => void): () => void {
    this.sessionExpiredListeners.add(fn);
    return () => this.sessionExpiredListeners.delete(fn);
  }

  private handleExpiredSession(reason: string): void {
    if (!this.token && !this.currentUser) return;
    this.token = null;
    this.currentUser = null;
    try { safeStorageRemove(ONLINE_TOKEN_KEY); } catch { /* ignore */ }
    this.friendsData = { friends: [], incoming: [], outgoing: [] };
    this.notifications = [];
    this.unreadNotifications = 0;
    this.pendingInboundTradesCount = 0;
    this.activeRoomSession = null;
    this.dailyStipendBanner = false;
    this.fullPlaceCache.clear();
    this.placeGamepassIdsCache.clear();
    this.placeGamepassesCache.clear();
    this.sessionExpiredMessage = reason;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.wsAuthReady = false;
      this.sendWsJson({ type: 'auth', token: null, username: this.guestName, avatar: store.get().avatar });
    }
    for (const fn of this.sessionExpiredListeners) {
      try { fn(reason); } catch { /* ignore */ }
    }
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  public isOnlineMode(): boolean {
    return this.appMode === 'online';
  }

  public isOfflineMode(): boolean {
    return this.appMode === 'offline';
  }

  public isOnline(): boolean {
    return this.appMode === 'online' && this.mode === 'online';
  }

  public async chooseMode(target: 'online' | 'offline'): Promise<boolean> {
    this.appMode = target;
    try { localStorage.setItem(APP_MODE_KEY, target); } catch { /* ignore */ }
    if (target === 'offline') {
      this.connectGen++;
      this.mode = 'offline';
      this.lastConnectError = '';
      this.pendingInboundTradesCount = 0;
      this.stopLivePolling();
      this.liveNotices = [];
      this.liveSig = '';
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.dataset.theme = '';
      }
      this.closeWebSocket();
      this.emit();
      return true;
    }
    return this.connect();
  }

  public openModeChooser(): void {
    this.appMode = 'unset';
    this.emit();
  }

  public getActiveUsername(): string {
    if (this.isOnlineMode()) {
      return this.currentUser ? this.currentUser.username : this.guestName;
    }
    return store.get().username || this.guestName;
  }

  public getActiveAvatar(): AvatarConfig {
    if (this.isOnlineMode() && this.currentUser) return this.currentUser.avatar;
    return store.get().avatar;
  }

  public getActiveCustomTShirtPixels(): number[] | null {
    if (this.isOnlineMode() && this.currentUser) return this.currentUser.customTShirtPixels;
    return store.get().customTShirtPixels || null;
  }

  public getActiveTix(): number {
    if (this.isOnlineMode()) return this.currentUser ? this.currentUser.tix : 0;
    return store.get().tix;
  }

  public getActiveRoadbux(): number {
    if (this.isOnlineMode()) return this.currentUser ? this.currentUser.roadbux : 0;
    return store.get().roadbux;
  }

  public getVisibleCommunityPlaces(): PublishedPlaceSummary[] {
    if (this.isOfflineMode()) {
      return this.offlinePlaces.map((p) => ({
        id: p.id,
        creatorId: p.creatorId,
        creatorName: p.creatorName,
        title: p.title,
        description: p.description,
        genre: p.genre,
        maxPlayers: p.maxPlayers,
        tools: p.tools,
        brickCount: p.brickCount ?? p.bricks?.length ?? 0,
        scriptCount: p.scripts?.length ?? 0,
        thumbDataUrl: p.thumbDataUrl,
        visits: p.visits,
        likes: p.likes,
        dislikes: p.dislikes,
        favorites: p.favorites,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      }));
    }
    return this.communityPlaces;
  }

  public getVisibleCustomCatalog(): CustomCatalogItem[] {
    return this.isOfflineMode() ? this.offlineTShirts : this.customCatalog;
  }

  public setServerUrl(url: string): void {
    const clean = url.trim().replace(/\/$/, '');
    if (clean) {
      let valid = /^https?:\/\//i.test(clean);
      if (valid) {
        try {
          const parsed = new URL(clean);
          valid = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
        } catch {
          valid = false;
        }
      }
      if (!valid) {
        this.lastConnectError = 'Invalid server URL (must start with http:// or https://).';
        this.emit();
        return;
      }
      this.serverUrl = clean;
      this.hasCustomServerUrl = true;
      safeStorageSet(ONLINE_SERVER_URL_KEY, clean);
    } else {
      this.hasCustomServerUrl = false;
      safeStorageRemove(ONLINE_SERVER_URL_KEY);
      if (typeof window !== 'undefined' && isStaticFrontendHost(window.location.hostname)) {
        this.serverUrl = '';
      } else if (typeof window !== 'undefined' && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
        this.serverUrl = window.location.origin;
      } else {
        this.serverUrl = '';
      }
    }
    if (this.appMode === 'online') {
      void this.connect();
    }
  }

  private async fetchDiscoveryJson(url: string, headers?: Record<string, string>): Promise<string | null> {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 4500);
    try {
      const res = await fetch(url, { cache: 'no-store', headers, signal: ctrl.signal });
      if (!res.ok) return null;
      return parseDiscoveryPayload(await res.json());
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async resolveDiscoveredServerUrl(forceFresh = false): Promise<string | null> {
    if (!forceFresh && this.discoveredCache && Date.now() - this.discoveredCache.fetchedAt < DISCOVERY_CACHE_MS) {
      return this.discoveredCache.url;
    }
    const url = forceFresh
      ? (await this.fetchDiscoveryJson(DISCOVERY_API_URL, { Accept: 'application/vnd.github.raw+json' }))
        || (await this.fetchDiscoveryJson(`${DISCOVERY_RAW_URL}?t=${Date.now()}`))
      : (await this.fetchDiscoveryJson(`${DISCOVERY_RAW_URL}?t=${Date.now()}`))
        || (await this.fetchDiscoveryJson(DISCOVERY_API_URL, { Accept: 'application/vnd.github.raw+json' }));
    if (url) {
      this.discoveredCache = { url, fetchedAt: Date.now() };
    }
    return url;
  }

  private async probeHealth(baseUrl: string): Promise<boolean> {
    if (!baseUrl) return false;
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: ctrl.signal });
      if (!res.ok) return false;
      const data = (await res.json()) as { ok?: boolean };
      return Boolean(data.ok);
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  private stopLivePolling(): void {
    if (this.liveTimer) {
      globalThis.clearInterval(this.liveTimer);
      this.liveTimer = 0;
    }
  }

  public async connect(): Promise<boolean> {
    const gen = ++this.connectGen;
    const isStale = () => gen !== this.connectGen || this.appMode !== 'online';
    if (this.appMode !== 'online') {
      this.mode = 'offline';
      this.emit();
      return false;
    }
    this.mode = 'connecting';
    this.lastConnectError = '';
    this.wsBlockedByKick = false;
    this.wsReconnectAttempts = 0;
    this.emit();

    const useDiscovery = !this.hasCustomServerUrl && isStaticFrontendHost(window.location.hostname);
    if (useDiscovery) {
      const discovered = await this.resolveDiscoveredServerUrl(false);
      if (isStale()) return false;
      if (discovered) this.serverUrl = discovered;
    }

    let healthy = await this.probeHealth(this.serverUrl);
    if (isStale()) return false;
    if (!healthy && useDiscovery) {
      // Bypass raw.githubusercontent.com CDN cache if the host PC just restarted with a new tunnel URL.
      const fresh = await this.resolveDiscoveredServerUrl(true);
      if (isStale()) return false;
      if (fresh && fresh !== this.serverUrl) {
        this.serverUrl = fresh;
        healthy = await this.probeHealth(this.serverUrl);
        if (isStale()) return false;
      }
    }

    if (healthy) {
      this.mode = 'online';
      await this.hydrateOnlineState();
      if (isStale() || this.mode !== 'online') return false;
      this.openWebSocket();
      // shortcut: 60 s polling for banners/live items; push over the WebSocket if it must be instant.
      if (!this.liveTimer) this.liveTimer = window.setInterval(() => { if (this.isOnline()) void this.refreshLive(); }, 60_000);
      this.emit();
      return true;
    }

    this.mode = 'offline';
    this.lastConnectError = 'Roadblocks Online server is currently offline (host PC unreachable). Retry later or switch to Offline Sandbox.';
    this.closeWebSocket();
    this.emit();
    return false;
  }

  private async apiFetch<T>(path: string, opts: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
    if (!this.serverUrl) throw new Error('Offline mode');
    const { timeoutMs = API_FETCH_TIMEOUT_MS, signal: externalSignal, ...fetchOpts } = opts;
    const headers: Record<string, string> = {
      ...(fetchOpts.headers as Record<string, string> | undefined),
    };
    if (fetchOpts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const hadSession = Boolean(this.token || this.currentUser);
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;

    const ctrl = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => ctrl.abort();
    if (externalSignal) {
      if (externalSignal.aborted) ctrl.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          ctrl.abort();
        }, timeoutMs)
      : null;

    let res: Response;
    let text: string;
    try {
      res = await fetch(`${this.serverUrl}${path}`, {
        ...fetchOpts,
        headers,
        credentials: 'include',
        signal: ctrl.signal,
      });
      text = await res.text();
    } catch (err) {
      if (timedOut) {
        throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      throw err;
    } finally {
      if (timer !== null) globalThis.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }

    let json: Record<string, unknown> = {};
    let jsonParseFailed = false;
    if (text) {
      try {
        const parsed = JSON.parse(text);
        json = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        jsonParseFailed = true;
      }
    }
    if (!res.ok) {
      const errMsg = String(json.error || `Request failed (${res.status})`);
      if (
        res.status === 401 &&
        hadSession &&
        !path.startsWith('/api/auth/login') &&
        !path.startsWith('/api/auth/signup')
      ) {
        this.handleExpiredSession(errMsg);
      }
      const err = new Error(errMsg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    if (jsonParseFailed) {
      throw new Error('Server returned invalid JSON response.');
    }
    return json as T;
  }

  /** Pulls banners, the seasonal theme and live JSON hats; re-registers hats only when the payload changed. */
  public async refreshLive(emit = true): Promise<void> {
    try {
      const res = await this.apiFetch<{ notices: SiteNotice[]; theme?: SiteThemeName; items: LiveItemDef[] }>('/api/live');
      const sig = JSON.stringify(res);
      if (sig === this.liveSig) return;
      this.liveSig = sig;
      registerLiveItems(res.items || []);
      this.liveNotices = res.notices || [];
      // On <html> so both the portal and the in-game HUD (index.css) follow it, even mid-game.
      document.documentElement.dataset.theme = res.theme && res.theme !== 'none' ? res.theme : '';
      if (emit) this.emit();
    } catch { /* older server without /api/live: keep built-in catalog */ }
  }

  public async hydrateOnlineState(): Promise<void> {
    if (!this.isOnline()) return;
    try {
      const [meRes, placesRes, catRes, feedRes, srvRes] = await Promise.all([
        this.apiFetch<{ user: OnlineUserSelf | null; dailyStipendAwarded: boolean }>('/api/auth/me'),
        this.apiFetch<{ communityPlaces: PublishedPlaceSummary[]; officialCounters: Record<string, { visits: number; likes: number; dislikes: number; favorites: number }> }>('/api/places'),
        this.apiFetch<{
          customItems: CustomCatalogItem[];
          sales: Record<string, number>;
          limitedMeta?: Record<string, LimitedItemMeta>;
          resaleListings?: ResaleListingView[];
          rapByItem?: Record<string, number | null>;
        }>('/api/catalog'),
        this.apiFetch<{ feed: FeedPostRecord[] }>('/api/feed'),
        this.apiFetch<{ servers: LiveWsServerInfo[] }>('/api/servers'),
      ]);
      await this.refreshLive(false);

      const prevUserId = this.currentUser?.id ?? null;
      this.currentUser = meRes.user;
      if (!meRes.user || (prevUserId && prevUserId !== meRes.user.id)) {
        this.activeRoomSession = null;
      }
      this.dailyStipendBanner = Boolean(meRes.dailyStipendAwarded);
      if (this.currentUser) {
        await this.refreshSocial();
      }
      this.fullPlaceCache.clear();
      this.placeGamepassIdsCache.clear();
      this.placeGamepassesCache.clear();
      this.communityPlaces = placesRes.communityPlaces || [];
      this.officialCounters = placesRes.officialCounters || {};
      this.customCatalog = catRes.customItems || [];
      this.catalogSales = catRes.sales || {};
      this.limitedMeta = catRes.limitedMeta || {};
      this.resaleListings = catRes.resaleListings || [];
      this.rapByItem = catRes.rapByItem || {};
      this.feed = feedRes.feed || [];
      this.wsServers = srvRes.servers || [];
      this.emit();
    } catch {
      this.mode = 'offline';
      this.lastConnectError = 'Lost connection to Roadblocks Online server.';
      this.closeWebSocket();
      this.emit();
    }
  }

  private countPendingInboundTrades(trades: TradeRecord[] | undefined): number {
    const myId = this.currentUser?.id;
    if (!myId || !Array.isArray(trades)) return 0;
    return trades.filter((t) => t.status === 'pending' && t.toUserId === myId).length;
  }

  public async refreshSocial(): Promise<void> {
    if (!this.isOnline() || !this.currentUser) return;
    if (this.socialRefreshInFlight) return this.socialRefreshInFlight;
    const run = (async () => {
      try {
        const [fr, ntf, tr] = await Promise.all([
          this.apiFetch<FriendsData>('/api/friends'),
          this.apiFetch<{ notifications: NotificationRecord[]; unread: number }>('/api/notifications'),
          this.apiFetch<TradesResponse>('/api/trades').catch(() => null),
        ]);
        this.friendsData = fr;
        this.notifications = ntf.notifications || [];
        this.unreadNotifications = ntf.unread || 0;
        if (tr) {
          this.pendingInboundTradesCount = this.countPendingInboundTrades(tr.trades);
        }
        this.emit();
      } catch { /* ignore */ }
    })().finally(() => {
      if (this.socialRefreshInFlight === run) this.socialRefreshInFlight = null;
    });
    this.socialRefreshInFlight = run;
    return run;
  }

  private schedulePresenceRefresh(): void {
    if (!this.isOnline() || !this.currentUser) return;
    if (this.presenceRefreshTimer) return;
    this.presenceRefreshTimer = globalThis.setTimeout(() => {
      this.presenceRefreshTimer = 0;
      if (!this.isOnline() || !this.currentUser) return;
      if (this.presenceRefreshInFlight) return;
      const run = (async () => {
        try {
          const fr = await this.apiFetch<FriendsData>('/api/friends');
          this.friendsData = fr;
          this.emit();
        } catch { /* ignore */ }
      })().finally(() => {
        if (this.presenceRefreshInFlight === run) this.presenceRefreshInFlight = null;
      });
      this.presenceRefreshInFlight = run;
    }, 1500);
  }

  // --- Persistent WebSocket (/ws) ---
  private computeNextWsReconnectDelayMs(): number {
    const attempt = this.wsReconnectAttempts++;
    const expDelay = Math.min(WS_RECONNECT_MAX_MS, Math.round(WS_RECONNECT_BASE_MS * Math.pow(2, attempt)));
    const jitterFactor = 0.85 + Math.random() * 0.3;
    return Math.min(WS_RECONNECT_MAX_MS, Math.max(WS_RECONNECT_BASE_MS, Math.round(expDelay * jitterFactor)));
  }

  private async attemptWsReconnect(): Promise<void> {
    if (this.appMode !== 'online' || this.mode !== 'online' || this.wsBlockedByKick) return;
    let serverChanged = false;
    if (this.wsReconnectAttempts >= WS_HEALTH_REPROBE_AFTER) {
      let healthy = await this.probeHealth(this.serverUrl);
      if (!healthy && !this.hasCustomServerUrl && isStaticFrontendHost(window.location.hostname)) {
        const fresh = await this.resolveDiscoveredServerUrl(true);
        if (fresh && fresh !== this.serverUrl) {
          this.serverUrl = fresh;
          serverChanged = true;
          healthy = await this.probeHealth(this.serverUrl);
        }
      }
      if (!healthy) {
        this.mode = 'offline';
        this.lastConnectError = 'Lost connection to Roadblocks Online server.';
        this.closeWebSocket();
        this.emit();
        return;
      }
      if (serverChanged && this.appMode === 'online' && this.mode === 'online') {
        await this.hydrateOnlineState();
      }
    }
    if (this.appMode === 'online' && this.mode === 'online' && !this.wsBlockedByKick) {
      this.openWebSocket();
    }
  }

  private openWebSocket(): void {
    this.closeWebSocket(false);
    if (!this.isOnline() || !this.serverUrl || this.wsBlockedByKick) return;
    const wsUrl = this.serverUrl.replace(/^http/i, 'ws') + '/ws';
    try {
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.wsAuthReady = false;
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.wsReconnectAttempts = 0;
        this.wsLastPongAt = Date.now();
        this.wsAwaitingPong = false;
        this.sendWsJson({
          type: 'auth',
          token: this.token,
          username: this.getActiveUsername(),
          avatar: this.getActiveAvatar(),
        });
        globalThis.clearInterval(this.wsHeartbeatTimer);
        this.wsHeartbeatTimer = globalThis.setInterval(() => {
          if (this.ws !== ws) return;
          if (this.wsAwaitingPong && Date.now() - this.wsLastPongAt > 20_000) {
            try { ws.close(); } catch { /* ignore */ }
            return;
          }
          this.wsAwaitingPong = true;
          this.sendWsJson({ type: 'ping', ts: Date.now() });
        }, 10_000);
        globalThis.clearInterval(this.socialPollTimer);
        this.socialPollTimer = globalThis.setInterval(() => { void this.refreshSocial(); }, 20_000);
      };
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        this.wsLastPongAt = Date.now();
        this.wsAwaitingPong = false;
        if (ev.data instanceof ArrayBuffer) {
          if (this.binaryHandler) {
            this.binaryHandler(ev.data);
          } else if (this.pendingBinaryFrames.length < 32) {
            this.pendingBinaryFrames.push(ev.data);
          }
          return;
        }
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'auth_ok') {
            this.wsAuthReady = true;
            void this.refreshSocial();
            // Rejoin ONLY after server confirms auth so player rejoins authenticated (not as guest!)
            if (this.activeRoomSession) {
              this.sendWsJson({
                type: 'rejoin_room',
                serverId: this.activeRoomSession.serverId,
                sessionToken: this.activeRoomSession.sessionToken,
              });
            }
          } else if (msg.type === 'hello' || msg.type === 'rooms_update') {
            if (Array.isArray(msg.servers)) {
              this.wsServers = msg.servers as LiveWsServerInfo[];
              this.emit();
            }
          } else if (msg.type === 'notification' && msg.data) {
            const ntf = msg.data as NotificationRecord;
            this.notifications.unshift(ntf);
            this.unreadNotifications++;
            if (ntf.type === 'message' && this.currentUser) {
              this.currentUser.unreadMessages = (this.currentUser.unreadMessages || 0) + 1;
            }
            this.refreshSocial();
            this.emit();
          } else if (msg.type === 'presence_list') {
            if (this.currentUser) this.schedulePresenceRefresh();
          } else if (msg.type === 'room_joined' || msg.type === 'room_error' || msg.type === 'host_migrated' || msg.type === 'room_rejoined') {
            if ((msg.type === 'room_joined' || msg.type === 'room_rejoined') && typeof msg.serverId === 'string' && typeof msg.sessionToken === 'string') {
              this.activeRoomSession = { serverId: msg.serverId, sessionToken: msg.sessionToken };
            } else if (msg.type === 'room_error') {
              this.activeRoomSession = null;
            }
            if ((msg.type === 'room_joined' || msg.type === 'room_error') && this.roomJoinListeners.size > 0) {
              for (const listener of Array.from(this.roomJoinListeners)) {
                listener(msg);
              }
            } else if (msg.type === 'room_rejoined' && this.ws) {
              this.roomEventHandler?.({ ...msg, type: 'ws_reconnected', ws: this.ws });
            } else {
              this.roomEventHandler?.(msg);
            }
          }
        } catch { /* ignore */ }
      };
      ws.onclose = (ev) => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.wsAuthReady = false;
        this.wsAwaitingPong = false;
        globalThis.clearInterval(this.wsHeartbeatTimer);
        this.wsHeartbeatTimer = 0;
        globalThis.clearInterval(this.socialPollTimer);
        this.socialPollTimer = 0;
        if (ev && ev.code === 4003) {
          this.wsBlockedByKick = true;
          this.activeRoomSession = null;
          globalThis.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = 0;
          const kickMsg = {
            type: 'room_error',
            error: ev.reason || 'Disconnected by server.',
          };
          for (const listener of Array.from(this.roomJoinListeners)) {
            listener(kickMsg);
          }
          this.roomEventHandler?.(kickMsg);
          this.emit();
          return;
        }
        if (this.roomJoinListeners.size > 0) {
          for (const listener of Array.from(this.roomJoinListeners)) {
            listener({ type: 'ws_disconnected' });
          }
        }
        if (this.activeRoomSession) {
          this.roomEventHandler?.({ type: 'ws_disconnected' });
        }
        if (this.appMode === 'online' && this.mode === 'online') {
          const delay = this.computeNextWsReconnectDelayMs();
          globalThis.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = globalThis.setTimeout(() => {
            this.reconnectTimer = 0;
            void this.attemptWsReconnect();
          }, delay);
        }
      };
    } catch {
      this.ws = null;
      this.wsAuthReady = false;
    }
  }

  private closeWebSocket(resetBackoff = true): void {
    globalThis.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = 0;
    globalThis.clearInterval(this.wsHeartbeatTimer);
    this.wsHeartbeatTimer = 0;
    globalThis.clearInterval(this.socialPollTimer);
    this.socialPollTimer = 0;
    globalThis.clearTimeout(this.presenceRefreshTimer);
    this.presenceRefreshTimer = 0;
    this.wsAuthReady = false;
    this.wsAwaitingPong = false;
    if (resetBackoff) {
      this.wsReconnectAttempts = 0;
      this.stopLivePolling();
    }
    if (this.ws) {
      try { this.ws.onclose = null; this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
  }

  public clearActiveRoomSession(): void {
    this.activeRoomSession = null;
  }

  public getWebSocket(): WebSocket | null {
    return this.ws && this.ws.readyState === WebSocket.OPEN ? this.ws : null;
  }

  public async waitForWebSocket(timeoutMs = 5000): Promise<WebSocket> {
    if (this.wsBlockedByKick) {
      throw new Error('Disconnected by server.');
    }
    const existing = this.getWebSocket();
    if (existing && this.wsAuthReady) return existing;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.openWebSocket();
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.wsBlockedByKick) {
        throw new Error('Disconnected by server.');
      }
      const open = this.getWebSocket();
      if (open && this.wsAuthReady) return open;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('Timed out connecting to Roadblocks Online WebSocket.');
  }

  public sendWsJson(obj: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  public setRoomHandlers(onBinary: BinaryHandler | null, onEvent: RoomEventHandler | null): void {
    this.binaryHandler = onBinary;
    this.roomEventHandler = onEvent;
    if (onBinary && this.pendingBinaryFrames.length > 0) {
      const queued = this.pendingBinaryFrames.splice(0, this.pendingBinaryFrames.length);
      for (const frame of queued) onBinary(frame);
    } else if (!onBinary) {
      this.pendingBinaryFrames.length = 0;
    }
  }

  public async createOrJoinWsRoom(
    action: 'create_room' | 'join_room',
    params: Record<string, unknown>,
    timeoutMs = 6000
  ): Promise<{ serverId: string; placeId: string; isHost: boolean; authoritativeServer?: boolean; slot: number; serverName: string; sessionToken?: string; inviteCode?: string }> {
    await this.waitForWebSocket(5000);
    return new Promise((resolve, reject) => {
      const ws = this.getWebSocket();
      if (!ws) { reject(new Error('WebSocket not connected')); return; }
      let settled = false;
      const cleanup = () => {
        globalThis.clearTimeout(timer);
        this.roomJoinListeners.delete(joinListener);
      };
      const joinListener: RoomEventHandler = (ev) => {
        if (settled) return;
        if (ev.type === 'room_joined') {
          settled = true;
          cleanup();
          resolve(ev as unknown as { serverId: string; placeId: string; isHost: boolean; authoritativeServer?: boolean; slot: number; serverName: string; sessionToken?: string; inviteCode?: string });
        } else if (ev.type === 'room_error') {
          settled = true;
          cleanup();
          reject(new Error(String(ev.error || 'Failed to join room')));
        } else if (ev.type === 'ws_disconnected') {
          settled = true;
          cleanup();
          reject(new Error('WebSocket disconnected while joining Online Server'));
        }
      };
      const timer = globalThis.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Timed out joining Online Server'));
      }, timeoutMs);
      this.roomJoinListeners.add(joinListener);
      this.sendWsJson({ type: action, ...params });
    });
  }

  // --- Auth API (Online Mode only) ---
  public async signup(username: string, password: string, starterPreset = 0): Promise<OnlineUserSelf> {
    const res = await this.apiFetch<{ token: string; user: OnlineUserSelf; dailyStipendAwarded: boolean }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ username, password, starterPreset }),
    });
    this.token = res.token;
    safeStorageSet(ONLINE_TOKEN_KEY, res.token);
    this.currentUser = res.user;
    this.activeRoomSession = null;
    this.fullPlaceCache.clear();
    this.placeGamepassIdsCache.clear();
    this.placeGamepassesCache.clear();
    this.sessionExpiredMessage = '';
    this.wsBlockedByKick = false;
    this.dailyStipendBanner = res.dailyStipendAwarded;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.wsAuthReady = false;
      this.sendWsJson({ type: 'auth', token: this.token });
    } else if (this.isOnline() && (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING)) {
      this.openWebSocket();
    }
    await this.refreshSocial();
    this.emit();
    return res.user;
  }

  public async login(username: string, password: string): Promise<{ user: OnlineUserSelf; dailyStipendAwarded: boolean }> {
    const res = await this.apiFetch<{ token: string; user: OnlineUserSelf; dailyStipendAwarded: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    this.token = res.token;
    safeStorageSet(ONLINE_TOKEN_KEY, res.token);
    this.currentUser = res.user;
    this.activeRoomSession = null;
    this.fullPlaceCache.clear();
    this.placeGamepassIdsCache.clear();
    this.placeGamepassesCache.clear();
    this.sessionExpiredMessage = '';
    this.wsBlockedByKick = false;
    this.dailyStipendBanner = res.dailyStipendAwarded;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.wsAuthReady = false;
      this.sendWsJson({ type: 'auth', token: this.token });
    } else if (this.isOnline() && (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING)) {
      this.openWebSocket();
    }
    await this.refreshSocial();
    this.emit();
    return { user: res.user, dailyStipendAwarded: res.dailyStipendAwarded };
  }

  public async logout(): Promise<void> {
    if (this.isOnline()) {
      try { await this.apiFetch('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    }
    this.token = null;
    this.currentUser = null;
    safeStorageRemove(ONLINE_TOKEN_KEY);
    this.friendsData = { friends: [], incoming: [], outgoing: [] };
    this.notifications = [];
    this.unreadNotifications = 0;
    this.pendingInboundTradesCount = 0;
    this.activeRoomSession = null;
    this.dailyStipendBanner = false;
    this.fullPlaceCache.clear();
    this.placeGamepassIdsCache.clear();
    this.placeGamepassesCache.clear();
    this.sessionExpiredMessage = '';
    this.wsBlockedByKick = false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.wsAuthReady = false;
      this.sendWsJson({ type: 'auth', token: null, username: this.guestName, avatar: store.get().avatar });
    }
    this.emit();
  }

  public async changePassword(
    currentPassword: string,
    newPassword: string,
    revokeOtherSessions = false
  ): Promise<{ ok: boolean; revokedSessions: number }> {
    if (this.isOfflineMode() || !this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to Roadblocks Online to change your password.');
    }
    return this.apiFetch<{ ok: boolean; revokedSessions: number }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions }),
    });
  }

  // --- Profile, Friends, Feed, Notifications ---
  public async updateProfile(patch: { bio?: string; statusBlurb?: string; avatar?: AvatarConfig; customTShirtId?: string | null; customTShirtPixels?: number[] | null }): Promise<void> {
    if (this.isOfflineMode()) {
      if (patch.avatar) store.setAvatar(patch.avatar);
      if (patch.customTShirtId !== undefined) {
        let px = patch.customTShirtPixels;
        if (px === undefined && patch.customTShirtId) {
          const found = this.getVisibleCustomCatalog().find((c) => c.id === patch.customTShirtId);
          px = found ? found.pixels16 : null;
        }
        store.setCustomTShirt(patch.customTShirtId, px ?? null);
      }
      this.emit();
      return;
    }
    if (!this.isOnline() || !this.currentUser) return;
    const res = await this.apiFetch<{ user: OnlineUserSelf }>('/api/me/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    this.currentUser = res.user;
    this.sendWsJson({
      type: 'avatar_update',
      avatar: res.user.avatar,
      customTShirtPixels: res.user.customTShirtPixels,
    });
    this.emit();
  }

  public async recordSessionResult(
    placeId: string,
    deltaKos: number,
    deltaWins: number,
    roundsPlayed: number,
    sentChat: boolean,
    obbySec?: number
  ): Promise<{ earnedTix: number; earnedBux: number; newBadges: string[]; streakBonus?: ActiveStreakBonusResult }> {
    if (this.isOnlineMode()) {
      if (this.isOnline() && this.currentUser) {
        try {
          const res = await this.apiFetch<{
            user: OnlineUserSelf;
            earnedTix: number;
            earnedBux: number;
            newBadges: string[];
            streakBonus?: { awarded: boolean; streak?: number; nextStreak?: number; today?: string; bonusTix: number; bonusBux: number; isMilestone: boolean };
          }>('/api/me/session-result', {
            method: 'POST',
            body: JSON.stringify({ placeId, deltaKos, deltaWins, roundsPlayed, sentChat, obbySec }),
          });
          this.currentUser = res.user;
          this.emit();
          const streakBonus: ActiveStreakBonusResult | undefined = res.streakBonus
            ? {
                awarded: Boolean(res.streakBonus.awarded),
                today: res.streakBonus.today ?? todayUtcStr(),
                nextStreak: res.streakBonus.nextStreak ?? res.streakBonus.streak ?? 0,
                bonusTix: res.streakBonus.bonusTix ?? 0,
                bonusBux: res.streakBonus.bonusBux ?? 0,
                isMilestone: Boolean(res.streakBonus.isMilestone),
              }
            : undefined;
          return { earnedTix: res.earnedTix, earnedBux: res.earnedBux, newBadges: res.newBadges, streakBonus };
        } catch (err) {
          console.warn('[PlatformClient] Failed to record session result:', err);
        }
      }
      return { earnedTix: 0, earnedBux: 0, newBadges: [] };
    }
    return store.recordSessionResult(placeId as 'crossroads', deltaKos, deltaWins, roundsPlayed, sentChat, obbySec);
  }

  public async fetchUsers(q = ''): Promise<UserPublicSummary[]> {
    if (!this.isOnline()) return [];
    const res = await this.apiFetch<{ users: UserPublicSummary[] }>(`/api/users?q=${encodeURIComponent(q)}`);
    return res.users || [];
  }

  public async fetchUserProfile(username: string): Promise<{
    user: UserPublicSummary;
    createdPlaces: PublishedPlaceSummary[];
    createdItems: CustomCatalogItem[];
    friends: UserPublicSummary[];
  } | null> {
    if (!this.isOnline()) return null;
    try {
      return await this.apiFetch(`/api/users/${encodeURIComponent(username)}`);
    } catch {
      return null;
    }
  }

  public async sendFriendRequest(username: string): Promise<void> {
    await this.apiFetch('/api/friends/request', { method: 'POST', body: JSON.stringify({ username }) });
    await this.refreshSocial();
  }

  public async respondFriendRequest(requestId: string, action: 'accept' | 'decline'): Promise<void> {
    await this.apiFetch('/api/friends/respond', { method: 'POST', body: JSON.stringify({ requestId, action }) });
    await this.refreshSocial();
  }

  public async cancelFriendRequest(targetUserId: string): Promise<void> {
    if (this.isOfflineMode() || !this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to Roadblocks Online to cancel friend requests.');
    }
    await this.apiFetch(`/api/friends/requests/${encodeURIComponent(targetUserId)}`, { method: 'DELETE' });
    await this.refreshSocial();
  }

  public async fetchBlockedUsers(): Promise<{ blockedUsers: UserPublicSummary[]; blockedUserIds: string[] }> {
    if (this.isOfflineMode() || !this.isOnline() || !this.currentUser) {
      return { blockedUsers: [], blockedUserIds: [] };
    }
    return this.apiFetch<{ blockedUsers: UserPublicSummary[]; blockedUserIds: string[] }>('/api/me/blocked');
  }

  public async blockUser(usernameOrId: string): Promise<string[]> {
    if (this.isOfflineMode() || !this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to Roadblocks Online to block users.');
    }
    const target = usernameOrId.trim();
    const body = target.startsWith('usr-') ? { userId: target } : { username: target };
    const res = await this.apiFetch<{ blockedUserIds: string[]; user: OnlineUserSelf }>('/api/me/blocked', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    this.currentUser = res.user;
    await this.refreshSocial();
    this.emit();
    return res.blockedUserIds;
  }

  public async unblockUser(userIdOrUsername: string): Promise<string[]> {
    if (this.isOfflineMode() || !this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to Roadblocks Online to unblock users.');
    }
    const res = await this.apiFetch<{ blockedUserIds: string[]; user: OnlineUserSelf }>(
      `/api/me/blocked/${encodeURIComponent(userIdOrUsername.trim())}`,
      { method: 'DELETE' }
    );
    this.currentUser = res.user;
    this.emit();
    return res.blockedUserIds;
  }

  public async postFeed(text: string): Promise<void> {
    const res = await this.apiFetch<{ post: FeedPostRecord }>('/api/feed', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    this.feed.unshift(res.post);
    if (this.currentUser) this.currentUser.statusBlurb = text.slice(0, 140);
    this.emit();
  }

  public async deleteFeedPost(postId: string): Promise<void> {
    if (this.isOfflineMode() || !this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to Roadblocks Online to delete feed posts.');
    }
    await this.apiFetch(`/api/feed/${encodeURIComponent(postId)}`, { method: 'DELETE' });
    this.feed = this.feed.filter((p) => p.id !== postId);
    this.emit();
  }

  public async markNotificationsRead(): Promise<void> {
    if (!this.isOnline() || !this.currentUser) return;
    await this.apiFetch('/api/notifications/read', { method: 'POST' });
    this.unreadNotifications = 0;
    for (const n of this.notifications) n.read = true;
    this.emit();
  }

  // --- Places & Studio Publishing (up to 12,000 bricks + Scratch scripts) ---
  public async fetchPlaceFull(placeId: string): Promise<PublishedPlaceRecord | null> {
    if (PLACE_BY_ID[placeId as PlaceId]) {
      const official = await loadOfficialPlaceRecord(placeId as PlaceId);
      if (official) {
        const c = this.officialCounters[placeId];
        return {
          ...official,
          bricks: unpackBricks(official.packedBricks),
          visits: c?.visits ?? official.visits,
          likes: c?.likes ?? official.likes,
          dislikes: c?.dislikes ?? official.dislikes,
          favorites: c?.favorites ?? official.favorites,
        };
      }
    }
    if (this.isOfflineMode()) {
      return this.offlinePlaces.find((p) => p.id === placeId) || null;
    }
    const cached = this.fullPlaceCache.get(placeId);
    if (cached) {
      const summary = this.communityPlaces.find((p) => p.id === placeId);
      if (summary && summary.updatedAt === cached.updatedAt) return cached;
      this.fullPlaceCache.delete(placeId);
    }
    if (!this.isOnline()) return null;
    try {
      const res = await this.apiFetch<{ place: PublishedPlaceRecord }>(`/api/places/${encodeURIComponent(placeId)}`);
      if (res.place) {
        const bricks = res.place.packedBricks ? unpackBricks(res.place.packedBricks) : (res.place.bricks || []);
        const full: PublishedPlaceRecord = { ...res.place, bricks };
        this.fullPlaceCache.set(placeId, full);
        return full;
      }
    } catch { /* ignore */ }
    return null;
  }

  public async publishPlace(payload: {
    id?: string;
    title: string;
    description: string;
    genre: PublishedPlaceRecord['genre'];
    maxPlayers: number;
    tools: number[];
    bricks: SerializedBrick[];
    scripts?: BlockScriptDoc[];
    killPlaneY?: number;
    copyLocked?: boolean;
    persistentWorld?: boolean;
    skybox?: string;
    customSfx?: CustomSfxAsset[];
    customTools?: CustomToolDef[];
    customGui?: GuiElement[];
    customAnimations?: CustomAnimation[];
    joints?: JointDef[];
    teams?: PlaceTeamDef[];
    thumbCamera: StudioCameraPose;
    thumbDataUrl: string;
  }): Promise<PublishedPlaceRecord> {
    const cleanBricks = payload.bricks.slice(0, MAX_STUDIO_BRICKS);
    const cleanScripts = payload.scripts || [];
    const cleanSfx = (payload.customSfx || []).slice(0, 32);
    const cleanCustomTools = (payload.customTools || []).slice(0, 16);
    // undefined = not supplied, so the server keeps the stored GUI on republish.
    const cleanGui = payload.customGui === undefined ? undefined : sanitizeGui(payload.customGui);
    const cleanJoints = (payload.joints || []).slice(0, 256);
    // undefined = not supplied, so the server keeps the stored animations on republish (like customGui).
    const cleanAnims = payload.customAnimations === undefined ? undefined : sanitizeAnimations(payload.customAnimations);
    const cleanTeams = payload.teams === undefined ? undefined : payload.teams.slice(0, 16);

    if (this.isOnlineMode()) {
      if (!this.isOnline() || !this.currentUser) {
        throw new Error('Sign in to Roadblocks Online to publish places.');
      }
      const packedBricks = packBricks(cleanBricks);
      const res = await this.apiFetch<{ place: PublishedPlaceRecord }>('/api/places', {
        method: 'POST',
        body: JSON.stringify({
          id: payload.id,
          title: payload.title,
          description: payload.description,
          genre: payload.genre,
          maxPlayers: payload.maxPlayers,
          tools: payload.tools,
          packedBricks,
          scripts: cleanScripts,
          customSfx: cleanSfx,
          customTools: cleanCustomTools,
          customGui: cleanGui,
          customAnimations: cleanAnims,
          joints: cleanJoints,
          teams: cleanTeams,
          killPlaneY: payload.killPlaneY ?? -28,
          copyLocked: payload.copyLocked === false ? false : true,
          persistentWorld: payload.persistentWorld,
          skybox: payload.skybox,
          thumbCamera: payload.thumbCamera,
          thumbDataUrl: payload.thumbDataUrl,
        }),
      });
      const full: PublishedPlaceRecord = { ...res.place, bricks: cleanBricks, scripts: cleanScripts, customSfx: cleanSfx, customTools: cleanCustomTools, customGui: cleanGui ?? res.place.customGui, customAnimations: cleanAnims ?? res.place.customAnimations, joints: cleanJoints, teams: cleanTeams ?? res.place.teams };
      this.fullPlaceCache.set(full.id, full);
      const summary: PublishedPlaceSummary = {
        id: full.id,
        creatorId: full.creatorId,
        creatorName: full.creatorName,
        title: full.title,
        description: full.description,
        genre: full.genre,
        maxPlayers: full.maxPlayers,
        tools: full.tools,
        brickCount: cleanBricks.length,
        scriptCount: cleanScripts.length,
        copyLocked: full.copyLocked !== false,
        persistentWorld: Boolean(full.persistentWorld),
        thumbDataUrl: full.thumbDataUrl,
        visits: full.visits,
        likes: full.likes,
        dislikes: full.dislikes,
        favorites: full.favorites,
        createdAt: full.createdAt,
        updatedAt: full.updatedAt,
      };
      const idx = this.communityPlaces.findIndex((p) => p.id === summary.id);
      if (idx >= 0) this.communityPlaces[idx] = summary;
      else this.communityPlaces.unshift(summary);
      this.emit();
      return full;
    }

    // Offline Sandbox isolated local save
    const now = Date.now();
    const existing = payload.id ? this.offlinePlaces.find((p) => p.id === payload.id) : undefined;
    const rec: PublishedPlaceRecord = {
      id: payload.id || 'offline-' + Math.random().toString(36).slice(2, 9),
      creatorId: 'offline-local',
      creatorName: this.getActiveUsername(),
      title: payload.title,
      description: payload.description,
      genre: payload.genre,
      maxPlayers: payload.maxPlayers,
      tools: payload.tools,
      bricks: cleanBricks,
      brickCount: cleanBricks.length,
      scripts: cleanScripts,
      customSfx: cleanSfx,
      customTools: cleanCustomTools,
      customGui: cleanGui !== undefined ? cleanGui : (existing?.customGui ?? []),
      customAnimations: cleanAnims !== undefined ? cleanAnims : (existing?.customAnimations ?? []),
      joints: cleanJoints,
      teams: cleanTeams !== undefined ? cleanTeams : existing?.teams,
      killPlaneY: payload.killPlaneY ?? existing?.killPlaneY ?? -28,
      copyLocked: payload.copyLocked === false ? false : true,
      persistentWorld: payload.persistentWorld !== undefined ? payload.persistentWorld : (existing?.persistentWorld ?? false),
      skybox: payload.skybox ?? existing?.skybox ?? 'classic',
      thumbCamera: payload.thumbCamera,
      thumbDataUrl: payload.thumbDataUrl,
      visits: existing?.visits ?? 0,
      likes: existing?.likes ?? 0,
      dislikes: existing?.dislikes ?? 0,
      favorites: existing?.favorites ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const prevOffline = this.offlinePlaces.slice();
    const idx = this.offlinePlaces.findIndex((p) => p.id === rec.id);
    if (idx >= 0) this.offlinePlaces[idx] = rec;
    else this.offlinePlaces.unshift(rec);
    try {
      this.saveOfflinePlaces();
    } catch (err) {
      this.offlinePlaces = prevOffline;
      throw err;
    }
    this.emit();
    return rec;
  }

  /**
   * Explicit Offline-to-Online bridge: imports a locally saved Offline Studio draft
   * and publishes it to the authenticated Online account.
   */
  public async importOfflinePlaceToOnline(offlinePlaceId: string): Promise<PublishedPlaceRecord> {
    if (!this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to Roadblocks Online to import and publish offline drafts.');
    }
    const draft = this.offlinePlaces.find((p) => p.id === offlinePlaceId);
    if (!draft) throw new Error('Offline draft not found');
    const published = await this.publishPlace({
      title: draft.title,
      description: draft.description,
      genre: draft.genre,
      maxPlayers: draft.maxPlayers,
      tools: draft.tools,
      bricks: draft.bricks || [],
      scripts: draft.scripts || [],
      customSfx: draft.customSfx || [],
      customTools: draft.customTools || [],
      customGui: draft.customGui,
      customAnimations: draft.customAnimations,
      joints: draft.joints || [],
      teams: draft.teams,
      killPlaneY: draft.killPlaneY ?? -28,
      copyLocked: draft.copyLocked,
      persistentWorld: draft.persistentWorld,
      skybox: draft.skybox,
      thumbCamera: draft.thumbCamera,
      thumbDataUrl: draft.thumbDataUrl,
    });
    const offlinePasses = this.readOfflineGamepasses()
      .filter((gp) => gp && gp.placeId === offlinePlaceId)
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const gp of offlinePasses) {
      try {
        const created = await this.createPlaceGamepass(published.id, {
          name: gp.name,
          description: gp.description,
          priceBux: gp.priceBux,
          iconColorIdx: gp.iconColorIdx,
        });
        if (gp.active === false) {
          await this.updatePlaceGamepass(created.id, { active: false });
        }
      } catch (err) {
        console.warn(`[PlatformClient] Failed to import offline gamepass "${gp.name}":`, err);
      }
    }
    return published;
  }

  public async resetPlaceWorld(placeId: string): Promise<{ ok: boolean; version: number }> {
    if (this.isOfflineMode()) {
      try {
        safeStorageRemove(this.offlineDataStoreKey(placeId));
        safeStorageRemove(`rb_world_offline_${placeId}`);
      } catch { /* ignore */ }
      this.emit();
      return { ok: true, version: 1 };
    }
    return this.apiFetch<{ ok: boolean; version: number }>(`/api/places/${encodeURIComponent(placeId)}/world/reset`, { method: 'POST' });
  }

  private offlineDataStoreKey(placeId: string): string {
    return `rb_ds_offline_${placeId}`;
  }

  private readOfflineDataStoreRaw(placeId: string): {
    players: Record<string, Record<string, DataStorePrimitive>>;
    globals: Record<string, DataStorePrimitive>;
    boards: Record<string, Array<[number, number]>>;
  } {
    const empty = { players: {}, globals: {}, boards: {} };
    try {
      const raw = safeStorageGet(this.offlineDataStoreKey(placeId));
      if (!raw) return empty;
      const parsed = JSON.parse(raw) as {
        players?: Record<string, Record<string, DataStorePrimitive>>;
        globals?: Record<string, DataStorePrimitive>;
        boards?: Record<string, Array<[number, number]>>;
      };
      return {
        players: parsed && typeof parsed.players === 'object' && parsed.players ? parsed.players : {},
        globals: parsed && typeof parsed.globals === 'object' && parsed.globals ? parsed.globals : {},
        boards: parsed && typeof parsed.boards === 'object' && parsed.boards ? parsed.boards : {},
      };
    } catch {
      return empty;
    }
  }

  private writeOfflineDataStoreRaw(
    placeId: string,
    payload: {
      players: Record<string, Record<string, DataStorePrimitive>>;
      globals: Record<string, DataStorePrimitive>;
      boards: Record<string, Array<[number, number]>>;
    }
  ): void {
    try {
      safeStorageSet(this.offlineDataStoreKey(placeId), JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }

  public async fetchPlaceDataStore(placeId: string): Promise<PlaceDataStoreSnapshot> {
    if (this.isOnlineMode()) {
      return this.apiFetch<PlaceDataStoreSnapshot>(`/api/places/${encodeURIComponent(placeId)}/datastore`);
    }
    const raw = this.readOfflineDataStoreRaw(placeId);
    const players = Object.entries(raw.players).map(([uid, data]) => {
      const slotNum = Number(uid);
      const username = Number.isInteger(slotNum) && slotNum >= 0 ? `Player ${slotNum + 1}` : uid;
      return { userId: uid, username, data: { ...data } };
    });
    const leaderboards: Record<string, LeaderboardEntry[]> = {};
    for (const [boardKey, rows] of Object.entries(raw.boards)) {
      if (!Array.isArray(rows)) continue;
      const sorted = rows
        .filter((r): r is [number, number] => Array.isArray(r) && r.length >= 2 && Number.isFinite(Number(r[1])))
        .sort((a, b) => Number(b[1]) - Number(a[1]));
      leaderboards[boardKey] = sorted.map(([slot, score], idx) => {
        const uid = String(slot);
        const slotNum = Number(slot);
        const username = Number.isInteger(slotNum) && slotNum >= 0 ? `Player ${slotNum + 1}` : uid;
        return {
          userId: uid,
          username,
          score: Number(score),
          rank: idx + 1,
        };
      });
    }
    return { globals: { ...raw.globals }, players, leaderboards };
  }

  public async setPlacePlayerDataKey(
    placeId: string,
    userId: string,
    key: string,
    value: DataStorePrimitive
  ): Promise<void> {
    const k = key.trim();
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') {
      throw new Error('Invalid DataStore key.');
    }
    if (this.isOnlineMode()) {
      await this.apiFetch<{ ok: boolean }>(
        `/api/places/${encodeURIComponent(placeId)}/datastore/player/${encodeURIComponent(userId)}`,
        { method: 'PUT', body: JSON.stringify({ key: k, value }) }
      );
      return;
    }
    const raw = this.readOfflineDataStoreRaw(placeId);
    const rec = raw.players[userId] ? { ...raw.players[userId] } : {};
    Object.defineProperty(rec, k, { value, enumerable: true, writable: true, configurable: true });
    raw.players[userId] = rec;
    this.writeOfflineDataStoreRaw(placeId, raw);
  }

  public async deletePlacePlayerDataKey(placeId: string, userId: string, key: string): Promise<void> {
    const k = key.trim();
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    if (this.isOnlineMode()) {
      await this.apiFetch<{ ok: boolean }>(
        `/api/places/${encodeURIComponent(placeId)}/datastore/player/${encodeURIComponent(userId)}/${encodeURIComponent(k)}`,
        { method: 'DELETE' }
      );
      return;
    }
    const raw = this.readOfflineDataStoreRaw(placeId);
    if (raw.players[userId]) {
      delete raw.players[userId][k];
      if (Object.keys(raw.players[userId]).length === 0) delete raw.players[userId];
      this.writeOfflineDataStoreRaw(placeId, raw);
    }
  }

  public async clearPlaceLeaderboard(placeId: string, boardKey: string): Promise<void> {
    const bk = boardKey.trim();
    if (!bk || bk === '__proto__' || bk === 'constructor' || bk === 'prototype') return;
    if (this.isOnlineMode()) {
      await this.apiFetch<{ ok: boolean }>(
        `/api/places/${encodeURIComponent(placeId)}/datastore/leaderboard/${encodeURIComponent(bk)}`,
        { method: 'DELETE' }
      );
      return;
    }
    const raw = this.readOfflineDataStoreRaw(placeId);
    if (Object.prototype.hasOwnProperty.call(raw.boards, bk)) {
      delete raw.boards[bk];
      this.writeOfflineDataStoreRaw(placeId, raw);
    }
  }

  public async setPlaceGlobalDataKey(
    placeId: string,
    key: string,
    value: DataStorePrimitive
  ): Promise<void> {
    const k = key.trim();
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') {
      throw new Error('Invalid DataStore key.');
    }
    if (this.isOnlineMode()) {
      await this.apiFetch<{ ok: boolean }>(
        `/api/places/${encodeURIComponent(placeId)}/datastore/global`,
        { method: 'PUT', body: JSON.stringify({ key: k, value }) }
      );
      return;
    }
    const raw = this.readOfflineDataStoreRaw(placeId);
    Object.defineProperty(raw.globals, k, { value, enumerable: true, writable: true, configurable: true });
    this.writeOfflineDataStoreRaw(placeId, raw);
  }

  public async deletePlaceGlobalDataKey(placeId: string, key: string): Promise<void> {
    const k = key.trim();
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    if (this.isOnlineMode()) {
      await this.apiFetch<{ ok: boolean }>(
        `/api/places/${encodeURIComponent(placeId)}/datastore/global/${encodeURIComponent(k)}`,
        { method: 'DELETE' }
      );
      return;
    }
    const raw = this.readOfflineDataStoreRaw(placeId);
    if (Object.prototype.hasOwnProperty.call(raw.globals, k)) {
      delete raw.globals[k];
      this.writeOfflineDataStoreRaw(placeId, raw);
    }
  }

  public async visitPlace(placeId: string): Promise<void> {
    if (this.isOnline()) {
      this.apiFetch(`/api/places/${encodeURIComponent(placeId)}/visit`, { method: 'POST' }).catch(() => {});
    }
  }

  public async votePlace(placeId: string, vote: 'up' | 'down'): Promise<void> {
    if (this.isOfflineMode()) {
      store.setVote(placeId, vote);
      this.emit();
      return;
    }
    if (this.isOnline() && this.currentUser) {
      const res = await this.apiFetch<{ vote: 'up' | 'down' | null; likes: number; dislikes: number }>(
        `/api/places/${encodeURIComponent(placeId)}/vote`,
        { method: 'POST', body: JSON.stringify({ vote }) }
      );
      if (res.vote) this.currentUser.votes[placeId] = res.vote;
      else delete this.currentUser.votes[placeId];
      const comm = this.communityPlaces.find((p) => p.id === placeId);
      if (comm) {
        comm.likes = res.likes;
        comm.dislikes = res.dislikes;
      } else if (PLACE_BY_ID[placeId as PlaceId]) {
        this.officialCounters[placeId] = {
          ...(this.officialCounters[placeId] || { visits: 0, likes: 0, dislikes: 0, favorites: 0 }),
          likes: res.likes,
          dislikes: res.dislikes,
        };
      }
      this.emit();
    }
  }

  public async favoritePlace(placeId: string): Promise<boolean> {
    if (this.isOfflineMode()) {
      const favorited = store.toggleFavorite(placeId);
      this.emit();
      return favorited;
    }
    if (this.isOnline() && this.currentUser) {
      const res = await this.apiFetch<{ favorited: boolean; favorites: number }>(
        `/api/places/${encodeURIComponent(placeId)}/favorite`,
        { method: 'POST' }
      );
      if (res.favorited && !this.currentUser.favorites.includes(placeId)) this.currentUser.favorites.push(placeId);
      if (!res.favorited) this.currentUser.favorites = this.currentUser.favorites.filter((x) => x !== placeId);
      const comm = this.communityPlaces.find((p) => p.id === placeId);
      if (comm) comm.favorites = res.favorites;
      else if (PLACE_BY_ID[placeId as PlaceId]) {
        this.officialCounters[placeId] = {
          ...(this.officialCounters[placeId] || { visits: 0, likes: 0, dislikes: 0, favorites: 0 }),
          favorites: res.favorites,
        };
      }
      this.emit();
      return res.favorited;
    }
    return false;
  }

  public async fetchPlaceGuestbook(placeId: string): Promise<{ comments: GuestbookRecord[]; scores: HighScoreRecord[] }> {
    if (!this.isOnline()) return { comments: [], scores: [] };
    return this.apiFetch(`/api/places/${encodeURIComponent(placeId)}/guestbook`);
  }

  public async postPlaceGuestbook(placeId: string, text: string): Promise<GuestbookRecord> {
    const res = await this.apiFetch<{ comment: GuestbookRecord }>(`/api/places/${encodeURIComponent(placeId)}/guestbook`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    return res.comment;
  }

  public async deletePlaceGuestbookComment(placeId: string, commentId: string): Promise<void> {
    if (this.isOfflineMode()) {
      store.deleteGuestbookComment(placeId, commentId);
      this.emit();
      return;
    }
    await this.apiFetch(`/api/places/${encodeURIComponent(placeId)}/guestbook/${encodeURIComponent(commentId)}`, {
      method: 'DELETE',
    });
  }

  // --- Place Gamepasses (Online & Offline Sandbox) ---
  private readOfflineGamepasses(): PlaceGamepassRecord[] {
    try {
      const raw = safeStorageGet(OFFLINE_GAMEPASSES_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as PlaceGamepassRecord[]) : [];
    } catch {
      return [];
    }
  }

  private writeOfflineGamepasses(list: PlaceGamepassRecord[]): void {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(OFFLINE_GAMEPASSES_KEY, JSON.stringify(list));
    } catch {
      throw new Error('Offline storage full (browser ~5 MB limit).');
    }
  }

  private readOfflineOwnedGamepasses(): string[] {
    try {
      const raw = safeStorageGet(OFFLINE_OWNED_GAMEPASSES_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  private writeOfflineOwnedGamepasses(ids: string[]): void {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(OFFLINE_OWNED_GAMEPASSES_KEY, JSON.stringify(ids));
    } catch {
      throw new Error('Offline storage full (browser ~5 MB limit).');
    }
  }

  private cacheOnlinePlaceGamepassId(placeId: string, passId: string): void {
    const cur = this.placeGamepassIdsCache.get(placeId) ?? [];
    if (!cur.includes(passId)) {
      this.placeGamepassIdsCache.set(placeId, [...cur, passId]);
    }
  }

  private cacheOnlinePlaceGamepass(gamepass: PlaceGamepassRecord): void {
    this.cacheOnlinePlaceGamepassId(gamepass.placeId, gamepass.id);
    const cur = this.placeGamepassesCache.get(gamepass.placeId) ?? [];
    const idx = cur.findIndex((gp) => gp.id === gamepass.id);
    if (idx >= 0) {
      const next = cur.slice();
      next[idx] = gamepass;
      this.placeGamepassesCache.set(gamepass.placeId, next);
    } else {
      this.placeGamepassesCache.set(gamepass.placeId, [...cur, gamepass]);
    }
  }

  public async listPlaceGamepasses(placeId: string): Promise<PlaceGamepassView[]> {
    if (this.isOfflineMode()) {
      const ownedSet = new Set(this.readOfflineOwnedGamepasses());
      return this.readOfflineGamepasses()
        .filter((gp) => gp && gp.placeId === placeId)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((gp) => ({ ...gp, owned: ownedSet.has(gp.id) }));
    }
    if (!this.isOnline() || !this.serverUrl) return [];
    let json: { gamepasses?: PlaceGamepassView[] };
    try {
      json = await this.apiFetch<{ gamepasses?: PlaceGamepassView[] }>(`/api/places/${encodeURIComponent(placeId)}/gamepasses`);
    } catch (err) {
      if ((err as { status?: number })?.status === 404) return [];
      throw err;
    }
    const list = Array.isArray(json.gamepasses) ? json.gamepasses : [];
    this.placeGamepassIdsCache.set(placeId, list.map((gp) => gp.id));
    this.placeGamepassesCache.set(placeId, list);
    return list;
  }

  public async createPlaceGamepass(
    placeId: string,
    input: { name: string; description?: string; priceBux: number; iconColorIdx?: number }
  ): Promise<PlaceGamepassRecord> {
    if (this.isOfflineMode()) {
      const all = this.readOfflineGamepasses();
      const existingForPlace = all.filter((gp) => gp && gp.placeId === placeId);
      if (existingForPlace.length >= MAX_GAMEPASSES_PER_PLACE) {
        throw new Error(`Maximum ${MAX_GAMEPASSES_PER_PLACE} gamepasses per place.`);
      }
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < 2 || name.length > 40) {
        throw new Error('Gamepass name must be 2–40 characters.');
      }
      const nameLower = name.toLowerCase();
      if (existingForPlace.some((gp) => gp.name.toLowerCase() === nameLower)) {
        throw new Error('A gamepass with that name already exists in this place.');
      }
      const price = Number(input.priceBux);
      if (!Number.isInteger(price) || price < MIN_GAMEPASS_PRICE_BUX || price > MAX_GAMEPASS_PRICE_BUX) {
        throw new Error(`Price must be a whole number between ${MIN_GAMEPASS_PRICE_BUX} and ${MAX_GAMEPASS_PRICE_BUX} R$.`);
      }
      const description = typeof input.description === 'string' ? input.description.trim().slice(0, 240) : '';
      const rawColor = input.iconColorIdx === undefined ? 0 : Number(input.iconColorIdx);
      const iconColorIdx = Number.isFinite(rawColor) ? Math.max(0, Math.min(23, Math.trunc(rawColor))) : 0;
      const now = Date.now();
      const hex = Array.from({ length: 10 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
      const gamepass: PlaceGamepassRecord = {
        id: 'gp-' + hex,
        placeId,
        creatorId: 'offline-local',
        creatorName: this.getActiveUsername(),
        name,
        description,
        priceBux: price,
        iconColorIdx,
        active: true,
        sales: 0,
        createdAt: now,
        updatedAt: now,
      };
      all.push(gamepass);
      this.writeOfflineGamepasses(all);
      this.emit();
      return gamepass;
    }

    const res = await this.apiFetch<{ gamepass: PlaceGamepassRecord }>(
      `/api/places/${encodeURIComponent(placeId)}/gamepasses`,
      { method: 'POST', body: JSON.stringify(input) }
    );
    this.cacheOnlinePlaceGamepass(res.gamepass);
    this.emit();
    return res.gamepass;
  }

  public async updatePlaceGamepass(
    passId: string,
    patch: { name?: string; description?: string; priceBux?: number; iconColorIdx?: number; active?: boolean }
  ): Promise<PlaceGamepassRecord> {
    if (this.isOfflineMode()) {
      const all = this.readOfflineGamepasses();
      const pass = all.find((gp) => gp && gp.id === passId);
      if (!pass) throw new Error('Gamepass not found.');
      if (patch.name !== undefined) {
        const nextName = typeof patch.name === 'string' ? patch.name.trim() : '';
        if (nextName.length < 2 || nextName.length > 40) {
          throw new Error('Gamepass name must be 2–40 characters.');
        }
        const nextLower = nextName.toLowerCase();
        if (all.some((gp) => gp && gp.id !== pass.id && gp.placeId === pass.placeId && gp.name.toLowerCase() === nextLower)) {
          throw new Error('A gamepass with that name already exists in this place.');
        }
        pass.name = nextName;
      }
      if (patch.priceBux !== undefined) {
        const price = Number(patch.priceBux);
        if (!Number.isInteger(price) || price < MIN_GAMEPASS_PRICE_BUX || price > MAX_GAMEPASS_PRICE_BUX) {
          throw new Error(`Price must be a whole number between ${MIN_GAMEPASS_PRICE_BUX} and ${MAX_GAMEPASS_PRICE_BUX} R$.`);
        }
        pass.priceBux = price;
      }
      if (patch.description !== undefined) {
        pass.description = typeof patch.description === 'string' ? patch.description.trim().slice(0, 240) : '';
      }
      if (patch.iconColorIdx !== undefined) {
        const rawColor = Number(patch.iconColorIdx);
        pass.iconColorIdx = Number.isFinite(rawColor) ? Math.max(0, Math.min(23, Math.trunc(rawColor))) : 0;
      }
      if (patch.active !== undefined) {
        if (typeof patch.active !== 'boolean') throw new Error('Active flag must be a boolean.');
        pass.active = patch.active;
      }
      pass.updatedAt = Date.now();
      this.writeOfflineGamepasses(all);
      this.emit();
      return pass;
    }

    const res = await this.apiFetch<{ gamepass: PlaceGamepassRecord }>(
      `/api/gamepasses/${encodeURIComponent(passId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) }
    );
    this.cacheOnlinePlaceGamepass(res.gamepass);
    this.emit();
    return res.gamepass;
  }

  public async deletePlaceGamepass(passId: string): Promise<void> {
    if (this.isOfflineMode()) {
      const all = this.readOfflineGamepasses();
      const idx = all.findIndex((gp) => gp && gp.id === passId);
      if (idx < 0) throw new Error('Gamepass not found.');
      if (all[idx].sales !== 0) {
        throw new Error('Cannot delete a gamepass that already has sales. Set it off-sale instead.');
      }
      all.splice(idx, 1);
      this.writeOfflineGamepasses(all);
      const owned = this.readOfflineOwnedGamepasses();
      if (owned.includes(passId)) {
        this.writeOfflineOwnedGamepasses(owned.filter((id) => id !== passId));
      }
      this.emit();
      return;
    }
    await this.apiFetch<{ ok: boolean; deletedId: string }>(`/api/gamepasses/${encodeURIComponent(passId)}`, {
      method: 'DELETE',
    });
    for (const [pid, ids] of this.placeGamepassIdsCache.entries()) {
      if (ids.includes(passId)) {
        this.placeGamepassIdsCache.set(pid, ids.filter((id) => id !== passId));
      }
    }
    for (const [pid, passes] of this.placeGamepassesCache.entries()) {
      if (passes.some((gp) => gp.id === passId)) {
        this.placeGamepassesCache.set(pid, passes.filter((gp) => gp.id !== passId));
      }
    }
    this.emit();
  }

  public async buyPlaceGamepass(
    passId: string
  ): Promise<{ gamepass: PlaceGamepassRecord; payout: { gross: number; net: number; fee: number } }> {
    if (this.isOfflineMode()) {
      const all = this.readOfflineGamepasses();
      const pass = all.find((gp) => gp && gp.id === passId);
      if (!pass) throw new Error('Gamepass not found.');
      if (!pass.active) throw new Error('This gamepass is currently off-sale.');
      const owned = this.readOfflineOwnedGamepasses();
      if (owned.includes(pass.id)) throw new Error('You already own this gamepass.');
      if (store.get().roadbux < pass.priceBux) {
        throw new Error('Not enough R$ (Roadbux).');
      }
      const { net, fee } = computeSellerPayout(pass.priceBux);
      const prevSales = pass.sales;
      const nextOwned = [...owned, pass.id];
      pass.sales += 1;
      try {
        this.writeOfflineOwnedGamepasses(nextOwned);
        this.writeOfflineGamepasses(all);
      } catch (err) {
        pass.sales = prevSales;
        try { this.writeOfflineOwnedGamepasses(owned); } catch { /* ignore rollback error */ }
        throw err;
      }
      if (!store.spendCurrency(0, pass.priceBux)) {
        pass.sales = prevSales;
        try {
          this.writeOfflineOwnedGamepasses(owned);
          this.writeOfflineGamepasses(all);
        } catch { /* ignore rollback error */ }
        throw new Error('Not enough R$ (Roadbux).');
      }
      this.emit();
      return { gamepass: pass, payout: { gross: pass.priceBux, net, fee } };
    }

    const res = await this.apiFetch<{
      ok: true;
      gamepass: PlaceGamepassRecord;
      payout: { gross: number; net: number; fee: number };
      user: OnlineUserSelf;
    }>(`/api/gamepasses/${encodeURIComponent(passId)}/buy`, { method: 'POST', body: JSON.stringify({}) });
    this.currentUser = res.user;
    this.cacheOnlinePlaceGamepass(res.gamepass);
    this.emit();
    return { gamepass: res.gamepass, payout: res.payout };
  }

  public ownsGamepass(passIdOrName: string, placeId?: string): boolean {
    const ref = typeof passIdOrName === 'string' ? passIdOrName.trim() : '';
    if (!ref) return false;
    if (this.isOfflineMode()) {
      const owned = this.readOfflineOwnedGamepasses();
      if (placeId) {
        const refLower = ref.toLowerCase();
        const match = this.readOfflineGamepasses().find(
          (gp) => gp && gp.placeId === placeId && (gp.id === ref || gp.name.toLowerCase() === refLower)
        );
        return Boolean(match && owned.includes(match.id));
      }
      return owned.includes(ref);
    }
    const user = this.currentUser;
    if (!user) return false;
    const owned = user.ownedGamepasses ?? [];
    if (placeId) {
      const place = this.communityPlaces.find((p) => p.id === placeId) ?? this.fullPlaceCache.get(placeId);
      const cachedPasses = this.placeGamepassesCache.get(placeId);
      if (cachedPasses) {
        const refLower = ref.toLowerCase();
        const match = cachedPasses.find((gp) => gp && (gp.id === ref || gp.name.toLowerCase() === refLower));
        if (!match) return false;
        if ((place && place.creatorId === user.id) || match.creatorId === user.id) return true;
        return owned.includes(match.id);
      }
      // Cold cache: never return true for unknown pass names/IDs even for the place creator
      // (aligns with server userOwnsGamepass, which requires a matching pass definition).
    }
    return owned.includes(ref);
  }

  // --- Marketplace / Catalog ---
  public async publishCustomTShirt(name: string, description: string, priceTix: number, pixels16: number[]): Promise<CustomCatalogItem> {
    if (this.isOnlineMode()) {
      if (!this.isOnline() || !this.currentUser) throw new Error('Sign in to publish T-Shirts online.');
      const res = await this.apiFetch<{ item: CustomCatalogItem; user: OnlineUserSelf }>('/api/catalog/tshirt', {
        method: 'POST',
        body: JSON.stringify({ name, description, priceTix, pixels16 }),
      });
      this.currentUser = res.user;
      this.customCatalog.unshift(res.item);
      this.emit();
      return res.item;
    }
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 40) : '';
    if (!cleanName) throw new Error('T-Shirt name is required.');
    const cleanPrice = Number(priceTix);
    if (!Number.isFinite(cleanPrice) || !Number.isInteger(cleanPrice) || cleanPrice < 0) {
      throw new Error('Price must be a non-negative whole number of Tix.');
    }
    const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 240) : '';
    const localItem: CustomCatalogItem = {
      id: 'offline-tsh-' + Math.random().toString(36).slice(2, 8),
      kind: 'tshirt',
      creatorId: 'offline-local',
      creatorName: this.getActiveUsername(),
      name: cleanName,
      description: cleanDesc,
      priceTix: cleanPrice,
      pixels16,
      sales: 0,
      createdAt: Date.now(),
    };
    const prevTShirts = this.offlineTShirts.slice();
    this.offlineTShirts.unshift(localItem);
    try {
      this.saveOfflineTShirts();
    } catch (err) {
      this.offlineTShirts = prevTShirts;
      throw err;
    }
    store.grantOwnedItem('custom-tshirt', localItem.id);
    store.setCustomTShirt(localItem.id, pixels16);
    this.emit();
    return localItem;
  }

  public async deleteCustomTShirt(id: string): Promise<void> {
    if (this.isOfflineMode()) {
      this.offlineTShirts = this.offlineTShirts.filter((c) => c.id !== id);
      try { this.saveOfflineTShirts(); } catch { /* ignore on delete */ }
      store.removeOwnedCustomTShirt(id);
      this.emit();
      return;
    }
    await this.apiFetch(`/api/catalog/tshirt/${encodeURIComponent(id)}`, { method: 'DELETE' });
    this.customCatalog = this.customCatalog.filter((c) => c.id !== id);
    if (this.currentUser) {
      this.currentUser.ownedCustomTShirts = this.currentUser.ownedCustomTShirts.filter((tid) => tid !== id);
      if (this.currentUser.customTShirtId === id) {
        this.currentUser.customTShirtId = null;
        this.currentUser.customTShirtPixels = null;
        this.sendWsJson({
          type: 'avatar_update',
          avatar: this.currentUser.avatar,
          customTShirtPixels: null,
        });
      }
    }
    this.emit();
  }

  public async publishOfflineTShirt(item: CustomCatalogItem): Promise<CustomCatalogItem> {
    if (!this.isOnline() || !this.currentUser) {
      throw new Error('Sign in to publish T-Shirts online.');
    }
    const res = await this.apiFetch<{ item: CustomCatalogItem; user: OnlineUserSelf }>('/api/catalog/tshirt', {
      method: 'POST',
      body: JSON.stringify({
        name: item.name,
        description: item.description,
        priceTix: item.priceTix,
        pixels16: item.pixels16,
      }),
    });
    this.currentUser = res.user;
    this.customCatalog.unshift(res.item);
    this.emit();
    return res.item;
  }

  public async refreshCatalog(): Promise<void> {
    if (!this.isOnline()) return;
    const c = await this.apiFetch<{
      customItems: CustomCatalogItem[];
      sales: Record<string, number>;
      limitedMeta?: Record<string, LimitedItemMeta>;
      resaleListings?: ResaleListingView[];
      rapByItem?: Record<string, number | null>;
    }>('/api/catalog');
    this.customCatalog = c.customItems || [];
    this.catalogSales = c.sales || {};
    this.limitedMeta = c.limitedMeta || {};
    this.resaleListings = c.resaleListings || [];
    this.rapByItem = c.rapByItem || {};
    this.emit();
  }

  public async buyCatalogItem(
    kind: 'hat' | 'face' | 'tshirt' | 'bundle' | 'custom-tshirt',
    itemId: number | string
  ): Promise<OnlineUserSelf | null> {
    if (this.isOfflineMode()) {
      const profile = store.get();
      if (kind === 'hat') {
        const d = HAT_DEFS.find((x) => x.id === Number(itemId));
        if (!d) throw new Error('Item not found');
        if (d.bundleOnly) throw new Error('This item is only sold as part of a bundle.');
        const alreadyOwned = store.isHatUnlocked(d.id);
        if (!alreadyOwned && !isItemFree(d)) {
          const ok = d.currency === 'bux' ? store.spendCurrency(0, d.price) : store.spendCurrency(d.price, 0);
          if (!ok) throw new Error(d.currency === 'bux' ? 'Not enough R$ (Roadbux)' : 'Not enough Tix');
        }
        store.grantOwnedItem('hat', d.id);
        store.setAvatar({ ...store.get().avatar, hat: d.id });
      } else if (kind === 'face') {
        const d = FACE_DEFS.find((x) => x.id === Number(itemId));
        if (!d) throw new Error('Item not found');
        if (d.bundleOnly) throw new Error('This item is only sold as part of a bundle.');
        const alreadyOwned = store.isFaceUnlocked(d.id);
        if (!alreadyOwned && !isItemFree(d)) {
          const ok = d.currency === 'bux' ? store.spendCurrency(0, d.price) : store.spendCurrency(d.price, 0);
          if (!ok) throw new Error(d.currency === 'bux' ? 'Not enough R$ (Roadbux)' : 'Not enough Tix');
        }
        store.grantOwnedItem('face', d.id);
        store.setAvatar({ ...store.get().avatar, face: d.id });
      } else if (kind === 'tshirt') {
        const d = TSHIRT_DEFS.find((x) => x.id === Number(itemId));
        if (!d) throw new Error('Item not found');
        if (d.bundleOnly) throw new Error('This item is exclusive to its bundle and cannot be purchased separately.');
        const alreadyOwned = store.isTShirtUnlocked(d.id);
        if (!alreadyOwned && !isItemFree(d)) {
          const ok = d.currency === 'bux' ? store.spendCurrency(0, d.price) : store.spendCurrency(d.price, 0);
          if (!ok) throw new Error(d.currency === 'bux' ? 'Not enough R$ (Roadbux)' : 'Not enough Tix');
        }
        store.grantOwnedItem('tshirt', d.id);
        store.setAvatar({ ...store.get().avatar, tshirt: d.id });
        store.setCustomTShirt(null, null);
      } else if (kind === 'bundle') {
        const d = BUNDLE_DEFS.find((x) => x.id === String(itemId));
        if (!d) throw new Error('Bundle not found');
        const alreadyOwned = store.isHatUnlocked(d.hatId) && store.isFaceUnlocked(d.faceId) && store.isTShirtUnlocked(d.tshirtId);
        if (!alreadyOwned && !isItemFree(d)) {
          const ok = d.currency === 'bux' ? store.spendCurrency(0, d.price) : store.spendCurrency(d.price, 0);
          if (!ok) throw new Error(d.currency === 'bux' ? 'Not enough R$ (Roadbux)' : 'Not enough Tix');
        }
        store.grantOwnedItem('hat', d.hatId);
        store.grantOwnedItem('face', d.faceId);
        store.grantOwnedItem('tshirt', d.tshirtId);
        store.setAvatar({ ...store.get().avatar, ...d.colors, hat: d.hatId, face: d.faceId, tshirt: d.tshirtId });
        store.setCustomTShirt(null, null);
      } else if (kind === 'custom-tshirt') {
        const item = this.offlineTShirts.find((c) => c.id === String(itemId));
        if (!item) throw new Error('Community T-Shirt not found');
        const alreadyOwned = profile.ownedCustomTShirts.includes(item.id);
        if (!alreadyOwned && item.priceTix > 0) {
          if (!store.spendCurrency(item.priceTix, 0)) throw new Error('Not enough Tix');
        }
        store.grantOwnedItem('custom-tshirt', item.id);
        store.setCustomTShirt(item.id, item.pixels16);
        store.setAvatar({ ...store.get().avatar, tshirt: 0 });
      }
      this.emit();
      return null;
    }

    const res = await this.apiFetch<{ user: OnlineUserSelf }>('/api/catalog/buy', {
      method: 'POST',
      body: JSON.stringify({ kind, itemId }),
    });
    this.currentUser = res.user;
    this.sendWsJson({
      type: 'avatar_update',
      avatar: res.user.avatar,
      customTShirtPixels: res.user.customTShirtPixels,
    });
    await this.refreshCatalog().catch(() => {});
    this.emit();
    return res.user;
  }

  public async listForResale(instanceId: string, priceBux: number): Promise<void> {
    const res = await this.apiFetch<{ user: OnlineUserSelf }>('/api/catalog/resale', {
      method: 'POST',
      body: JSON.stringify({ instanceId, priceBux }),
    });
    this.currentUser = res.user;
    await this.refreshCatalog();
  }

  public async cancelResale(instanceId: string): Promise<void> {
    const res = await this.apiFetch<{ user: OnlineUserSelf }>(`/api/catalog/resale/${encodeURIComponent(instanceId)}`, {
      method: 'DELETE',
    });
    this.currentUser = res.user;
    await this.refreshCatalog();
  }

  public async buyResale(instanceId: string): Promise<OnlineUserSelf> {
    const res = await this.apiFetch<{ user: OnlineUserSelf }>(`/api/catalog/resale/${encodeURIComponent(instanceId)}/buy`, {
      method: 'POST',
    });
    this.currentUser = res.user;
    await this.refreshCatalog();
    return res.user;
  }

  public async fetchTrades(): Promise<TradesResponse> {
    if (!this.isOnline() || !this.currentUser) {
      this.pendingInboundTradesCount = 0;
      return { trades: [], usersById: {}, instancesById: {} };
    }
    const res = await this.apiFetch<TradesResponse>('/api/trades');
    const nextCount = this.countPendingInboundTrades(res.trades);
    if (nextCount !== this.pendingInboundTradesCount) {
      this.pendingInboundTradesCount = nextCount;
      this.emit();
    }
    return res;
  }

  public async fetchUserLimiteds(username: string): Promise<{ userId: string; username: string; instances: LimitedInstanceRecord[] }> {
    return this.apiFetch(`/api/users/${encodeURIComponent(username)}/limiteds`);
  }

  public async createTrade(payload: {
    toUsername: string;
    offerInstanceIds: string[];
    offerBux: number;
    requestInstanceIds: string[];
    requestBux: number;
  }): Promise<TradeRecord> {
    const res = await this.apiFetch<{ trade: TradeRecord }>('/api/trades', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.trade;
  }

  public async respondToTrade(tradeId: string, action: 'accept' | 'decline' | 'cancel'): Promise<TradeRecord> {
    const res = await this.apiFetch<{ trade: TradeRecord; user: OnlineUserSelf }>(
      `/api/trades/${encodeURIComponent(tradeId)}/${action}`,
      { method: 'POST' }
    );
    this.currentUser = res.user;
    this.sendWsJson({
      type: 'avatar_update',
      avatar: res.user.avatar,
      customTShirtPixels: res.user.customTShirtPixels,
    });
    await Promise.all([
      this.refreshCatalog().catch(() => {}),
      this.apiFetch<TradesResponse>('/api/trades')
        .then((tr) => { this.pendingInboundTradesCount = this.countPendingInboundTrades(tr.trades); })
        .catch(() => {
          if (action === 'accept' || action === 'decline') {
            this.pendingInboundTradesCount = Math.max(0, this.pendingInboundTradesCount - 1);
          }
        }),
    ]);
    this.emit();
    return res.trade;
  }

  public async fetchItemComments(itemId: string): Promise<ItemCommentRecord[]> {
    if (!this.isOnline()) return [];
    try {
      const res = await this.apiFetch<{ comments: ItemCommentRecord[] }>(`/api/catalog/${encodeURIComponent(itemId)}/comments`);
      return res.comments || [];
    } catch { return []; }
  }

  public async postItemComment(itemId: string, text: string): Promise<ItemCommentRecord> {
    const res = await this.apiFetch<{ comment: ItemCommentRecord }>(`/api/catalog/${encodeURIComponent(itemId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    return res.comment;
  }

  public async deleteItemComment(itemId: string, commentId: string): Promise<void> {
    await this.apiFetch(`/api/catalog/${encodeURIComponent(itemId)}/comments/${encodeURIComponent(commentId)}`, {
      method: 'DELETE',
    });
  }

  // --- Trade Currency (Online & Offline) ---
  public async exchangeCurrency(
    direction: 'tix_to_bux' | 'bux_to_tix',
    amount: number
  ): Promise<{ spentLabel: string; gainedLabel: string }> {
    if (this.isOfflineMode()) {
      const r = store.exchangeCurrency(direction, amount);
      if (!r.ok) throw new Error(r.error);
      this.emit();
      return { spentLabel: r.spentLabel, gainedLabel: r.gainedLabel };
    }
    const res = await this.apiFetch<{ spentLabel: string; gainedLabel: string; user: OnlineUserSelf }>('/api/economy/exchange', {
      method: 'POST',
      body: JSON.stringify({ direction, amount }),
    });
    this.currentUser = res.user;
    this.emit();
    return { spentLabel: res.spentLabel, gainedLabel: res.gainedLabel };
  }

  public getRemainingDailyExchangeBux(): number {
    if (this.isOfflineMode()) return store.getRemainingDailyExchangeBux();
    if (!this.currentUser) return 0;
    const daily = ensureDailyEconomyState(this.currentUser.dailyEconomy, todayUtcStr());
    return Math.max(0, MAX_DAILY_EXCHANGE_BUX - daily.exchangedBux);
  }

  // --- Daily Quests (Online & Offline) ---
  public getActiveDailyQuests(): DailyQuestState {
    if (this.isOfflineMode()) return store.getDailyQuests();
    if (!this.currentUser) return createDailyQuestState(todayUtcStr());
    return ensureDailyQuestState(this.currentUser.dailyQuests, todayUtcStr());
  }

  public getActiveLoginStreak(): number {
    if (this.isOfflineMode()) return Math.max(0, Math.floor(Number(store.get().loginStreak) || 0));
    return Math.max(0, Math.floor(Number(this.currentUser?.loginStreak) || 0));
  }

  public async claimDailyQuest(questId: string): Promise<{ rewardTix: number; rewardBux: number }> {
    if (this.isOfflineMode()) {
      const r = store.claimDailyQuest(questId);
      if (!r.ok) throw new Error(r.error);
      this.emit();
      return { rewardTix: r.rewardTix, rewardBux: r.rewardBux };
    }
    const res = await this.apiFetch<{ rewardTix: number; rewardBux: number; user: OnlineUserSelf }>('/api/me/quests/claim', {
      method: 'POST',
      body: JSON.stringify({ questId }),
    });
    this.currentUser = res.user;
    this.emit();
    return { rewardTix: res.rewardTix, rewardBux: res.rewardBux };
  }

  // --- Saved Avatar Outfits (Online & Offline) ---
  public getActiveOutfits(): SavedOutfitRecord[] {
    if (this.isOfflineMode()) return store.get().savedOutfits || [];
    return this.currentUser?.savedOutfits || [];
  }

  public async saveCurrentOutfit(name: string): Promise<SavedOutfitRecord> {
    if (this.isOfflineMode()) {
      const r = store.saveOutfit(name);
      if (!r.ok) throw new Error(r.error);
      this.emit();
      return r.outfit;
    }
    const res = await this.apiFetch<{ outfit: SavedOutfitRecord; user: OnlineUserSelf }>('/api/me/outfits', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    this.currentUser = res.user;
    this.emit();
    return res.outfit;
  }

  public async deleteSavedOutfit(id: string): Promise<void> {
    if (this.isOfflineMode()) {
      store.deleteOutfit(id);
      this.emit();
      return;
    }
    const res = await this.apiFetch<{ user: OnlineUserSelf }>(`/api/me/outfits/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    this.currentUser = res.user;
    this.emit();
  }

  // --- Delete Published Place (Online & Offline) ---
  public async deletePlace(placeId: string): Promise<void> {
    if (this.isOfflineMode()) {
      this.offlinePlaces = this.offlinePlaces.filter((p) => p.id !== placeId);
      try { this.saveOfflinePlaces(); } catch { /* ignore on delete */ }
      const allPasses = this.readOfflineGamepasses();
      const removedIds = new Set(allPasses.filter((gp) => gp && gp.placeId === placeId).map((gp) => gp.id));
      if (removedIds.size > 0) {
        try {
          this.writeOfflineGamepasses(allPasses.filter((gp) => gp && gp.placeId !== placeId));
          const owned = this.readOfflineOwnedGamepasses();
          this.writeOfflineOwnedGamepasses(owned.filter((id) => !removedIds.has(id)));
        } catch { /* ignore on delete */ }
      }
      safeStorageRemove(this.offlineDataStoreKey(placeId));
      safeStorageRemove(`rb_world_offline_${placeId}`);
      store.cleanupDeletedPlace(placeId);
      this.emit();
      return;
    }
    await this.apiFetch('/api/places/' + encodeURIComponent(placeId), { method: 'DELETE' });
    this.communityPlaces = this.communityPlaces.filter((p) => p.id !== placeId);
    this.fullPlaceCache.delete(placeId);
    const cachedPassIds = this.placeGamepassIdsCache.get(placeId);
    this.placeGamepassIdsCache.delete(placeId);
    this.placeGamepassesCache.delete(placeId);
    if (this.currentUser) {
      this.currentUser.favorites = this.currentUser.favorites.filter((x) => x !== placeId);
      delete this.currentUser.votes[placeId];
      this.currentUser.stats.recentlyPlayed = this.currentUser.stats.recentlyPlayed.filter((x) => x !== placeId);
      delete this.currentUser.stats.visitsByPlace[placeId];
      if (cachedPassIds && cachedPassIds.length > 0 && Array.isArray(this.currentUser.ownedGamepasses)) {
        const drop = new Set(cachedPassIds);
        this.currentUser.ownedGamepasses = this.currentUser.ownedGamepasses.filter((id) => !drop.has(id));
      }
    }
    this.emit();
  }

  // --- Unfriend ---
  public async removeFriend(username: string): Promise<void> {
    await this.apiFetch('/api/friends/remove', {
      method: 'POST',
      body: JSON.stringify({ username }),
    });
    await this.refreshSocial();
  }

  // --- Private Messages (Inbox) ---
  public async fetchMessages(): Promise<{ inbox: PrivateMessageRecord[]; sent: PrivateMessageRecord[]; unread: number }> {
    if (!this.isOnline() || !this.currentUser) return { inbox: [], sent: [], unread: 0 };
    const res = await this.apiFetch<{ inbox: PrivateMessageRecord[]; sent: PrivateMessageRecord[]; unread: number }>('/api/messages');
    if (this.currentUser) this.currentUser.unreadMessages = res.unread;
    this.emit();
    return res;
  }

  public async sendMessage(toUsername: string, subject: string, body: string): Promise<PrivateMessageRecord> {
    const res = await this.apiFetch<{ message: PrivateMessageRecord }>('/api/messages', {
      method: 'POST',
      body: JSON.stringify({ toUsername, subject, body }),
    });
    return res.message;
  }

  public async markMessageRead(msgId: string): Promise<void> {
    const res = await this.apiFetch<{ ok?: boolean; changed?: boolean }>(`/api/messages/${encodeURIComponent(msgId)}/read`, { method: 'POST' });
    if (res.changed !== false && this.currentUser && (this.currentUser.unreadMessages || 0) > 0) {
      this.currentUser.unreadMessages = Math.max(0, (this.currentUser.unreadMessages || 0) - 1);
      this.emit();
    }
  }

  public async deleteMessage(msgId: string): Promise<void> {
    await this.apiFetch(`/api/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE' });
  }

  // --- Global Leaderboards ---
  public async fetchLeaderboards(): Promise<GlobalLeaderboardsResponse> {
    if (this.isOfflineMode()) {
      const p = store.get();
      const topPlaces: GlobalLeaderboardsResponse['topPlaces'] = [];
      for (const [id, rawVisits] of Object.entries(p.stats.visitsByPlace || {})) {
        const visits = Number(rawVisits) || 0;
        if (visits <= 0) continue;
        const official = PLACE_BY_ID[id as PlaceId];
        if (official) {
          topPlaces.push({
            id: official.id,
            title: official.title,
            creatorName: 'Roadblocks',
            visits,
            isOfficial: true,
          });
          continue;
        }
        const local = this.offlinePlaces.find((pl) => pl.id === id);
        if (local) {
          topPlaces.push({
            id: local.id,
            title: local.title,
            creatorName: p.username,
            visits,
            isOfficial: false,
          });
        }
      }
      topPlaces.sort((a, b) => b.visits - a.visits);
      return {
        topWins: p.stats.totalWins > 0 ? [{ username: p.username, value: p.stats.totalWins, avatar: p.avatar, customTShirtPixels: p.customTShirtPixels }] : [],
        topKos: p.stats.totalKos > 0 ? [{ username: p.username, value: p.stats.totalKos, avatar: p.avatar, customTShirtPixels: p.customTShirtPixels }] : [],
        topObby: p.stats.obbyBestSec ? [{ username: p.username, value: p.stats.obbyBestSec, label: `${p.stats.obbyBestSec.toFixed(1)}s`, avatar: p.avatar, customTShirtPixels: p.customTShirtPixels }] : [],
        topPlaces: topPlaces.slice(0, 10),
      };
    }
    if (!this.isOnline()) {
      return { topWins: [], topKos: [], topObby: [], topPlaces: [] };
    }
    return this.apiFetch<GlobalLeaderboardsResponse>('/api/leaderboards');
  }

  // --- Global Unified Search ---
  public async searchGlobal(query: string): Promise<{
    places: Array<{ id: string; title: string; creatorName: string; genre: string; isOfficial: boolean }>;
    users: UserPublicSummary[];
    catalog: Array<{ key: string; name: string; kind: string; price: number; currency?: string; priceLabel?: string }>;
  }> {
    const q = query.trim();
    if (!q) return { places: [], users: [], catalog: [] };
    if (this.isOfflineMode()) {
      const low = q.toLowerCase();
      const offPlaces = PLACES.filter((p) =>
        p.title.toLowerCase().includes(low) || p.genre.toLowerCase().includes(low) || p.creator.toLowerCase().includes(low)
      ).map((p) => ({ id: p.id, title: p.title, creatorName: p.creator, genre: p.genre, isOfficial: true }));
      const localPlaces = this.offlinePlaces.filter((p) =>
        p.title.toLowerCase().includes(low) || p.genre.toLowerCase().includes(low)
      ).map((p) => ({ id: p.id, title: p.title, creatorName: p.creatorName, genre: p.genre, isOfficial: false }));
      const catalog = [
        ...BUNDLE_DEFS.filter((b) => b.name.toLowerCase().includes(low) || b.id.toLowerCase().includes(low)).map((b) => ({ key: `bundle:${b.id}`, name: b.name, kind: 'Bundle', price: b.price, currency: b.currency, priceLabel: formatItemPrice(b) })),
        ...HAT_DEFS.filter((h) => h.id > 0 && h.name.toLowerCase().includes(low)).map((h) => ({ key: `hat:${h.id}`, name: h.name, kind: 'Hat', price: h.price, currency: h.currency, priceLabel: h.bundleOnly ? 'Bundle Only' : formatItemPrice(h) })),
        ...FACE_DEFS.filter((fa) => fa.name.toLowerCase().includes(low)).map((fa) => ({ key: `face:${fa.id}`, name: fa.name, kind: 'Face', price: fa.price, currency: fa.currency, priceLabel: fa.bundleOnly ? 'Bundle Only' : formatItemPrice(fa) })),
        ...TSHIRT_DEFS.filter((t) => t.id > 0 && t.name.toLowerCase().includes(low)).map((t) => ({ key: `tshirt:${t.id}`, name: t.name, kind: 'T-Shirt', price: t.price, currency: t.currency, priceLabel: t.bundleOnly ? 'Bundle Only' : formatItemPrice(t) })),
        ...this.offlineTShirts.filter((c) => c.name.toLowerCase().includes(low)).map((c) => ({ key: `custom-tshirt:${c.id}`, name: c.name, kind: 'Local T-Shirt', price: c.priceTix, currency: c.priceTix === 0 ? 'free' : 'tix', priceLabel: c.priceTix === 0 ? 'Free' : `${c.priceTix} Tix` })),
      ].slice(0, 8);
      return { places: [...offPlaces, ...localPlaces].slice(0, 8), users: [], catalog };
    }
    if (!this.isOnline()) {
      return { places: [], users: [], catalog: [] };
    }
    return this.apiFetch(`/api/search?q=${encodeURIComponent(q)}`);
  }
}

export const platformApi = new PlatformClient();
