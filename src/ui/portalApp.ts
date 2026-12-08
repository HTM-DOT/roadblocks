import { installUiSounds, uiSound, isPortalSoundMuted, setPortalSoundMuted } from './uiSounds';
import { rbConfirm, trapModalFocus } from './rbDialog';
// Roadblocks Platform Web Portal Shell.
// Unmistakable Online Platform Mode (Cobalt Blue) vs. Offline Sandbox Mode (Charcoal + Amber),
// Auth, Official Accounts (Roadblocks, Klautthe, Jemni), Catalog, 12k-Brick Studio + Visual Scripting.

import {
  PLACES,
  PLACE_BY_ID,
  ALL_BADGES,
  type PlaceDef,
  type PlaceGenre,
  type PlaceId,
} from '../platform/places';
import { store } from '../platform/store';
import { MAX_SAVED_OUTFITS } from '../platform/quests';
import { loadOfficialPlaceRecord } from '../platform/officialPlaces/lazy';
import { platformApi } from '../platform/api';
import { ServerDiscovery, type DiscoveredServer } from '../platform/discovery';
import {
  BRICK_PALETTE,
  CLASSIC_AVATAR_PRESETS,
  FACE_DEFS,
  HAT_DEFS,
  defaultAvatar,
  hatPriceLabel,
  formatItemPrice,
  isItemFree,
  TSHIRT_DEFS,
  type AvatarConfig,
} from '../engine/avatar';
import type { AvatarHydrationSpec } from '../engine/thumbnails';
import { drawQRToCanvas } from '../engine/qrcode';
import type { AvatarViewport, AvatarPose } from './avatarViewport';
import type { InPageGameClient, LaunchRequest, SessionSummary } from './gameClient';
import type { CatalogFilterState } from './catalogViews';
import type { StudioMountHandle } from './studioViews';
import {
  renderDailyQuestsCardHtml,
  wireDailyQuestsCard,
  openTradeCurrencyModal,
  renderSavedOutfitsPanelHtml,
  hydrateSavedOutfitsAvatars,
  renderMessagesView,
  renderLeaderboardsView,
} from './platformViews';
import { unpackBricks, type PublishedPlaceRecord, type PublishedPlaceSummary, type LiveWsServerInfo } from '../../server/types';
import { uiIcon } from './uiIcons';

type PortalPage =
  | 'home'
  | 'games'
  | 'game-detail'
  | 'catalog'
  | 'catalog-item'
  | 'create'
  | 'studio'
  | 'tshirt-maker'
  | 'people'
  | 'user-profile'
  | 'avatar'
  | 'servers'
  | 'messages'
  | 'trades'
  | 'leaderboards';

type DetailTab = 'about' | 'servers' | 'gamepasses' | 'leaderboard';
type AvatarTab = 'colors' | 'faces' | 'hats' | 'tshirts';
type BodyPartKey = 'head' | 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

const AVATAR_PLACEHOLDER_SVG =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#98c8f2"/><stop offset="100%" stop-color="#d9ebfa"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="32" cy="24" r="10" fill="#ffffff" fill-opacity="0.45"/><rect x="18" y="37" width="28" height="20" rx="4" fill="#ffffff" fill-opacity="0.45"/></svg>'
  );

let thumbModPromise: Promise<typeof import('../engine/thumbnails')> | null = null;
let thumbModCache: typeof import('../engine/thumbnails') | null = null;

function loadThumbnails(): Promise<typeof import('../engine/thumbnails')> {
  if (!thumbModPromise) {
    thumbModPromise = import('../engine/thumbnails').then((m) => {
      thumbModCache = m;
      return m;
    });
  }
  return thumbModPromise;
}

function getCachedAvatarPortraitSync(
  cfg: AvatarConfig,
  mode: 'bust' | 'full' = 'bust',
  customPixels?: number[] | null,
  cacheKey?: string
): string | null {
  return thumbModCache ? thumbModCache.getCachedAvatarPortrait(cfg, mode, customPixels, cacheKey) : null;
}

function getCachedPlaceThumbSync(placeId: PlaceId, index = 0): string | null {
  return thumbModCache ? thumbModCache.getCachedPlaceThumb(placeId, index) : null;
}

function hydrateAvatarImagesLazy(scope: HTMLElement, specs: Map<string, AvatarHydrationSpec>): () => void {
  if (specs.size === 0) return () => {};
  if (thumbModCache) return thumbModCache.hydrateAvatarImages(scope, specs);
  let cancelled = false;
  let cancelInner: (() => void) | null = null;
  void loadThumbnails().then((m) => {
    if (cancelled || !scope.isConnected) return;
    cancelInner = m.hydrateAvatarImages(scope, specs);
  });
  return () => {
    cancelled = true;
    cancelInner?.();
  };
}

/** Picks dark or light text class with >= 4.5:1 WCAG contrast against a #RRGGBB background. */
export function contrastTextForHex(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 'text-[#111827]';
  const num = parseInt(m[1], 16);
  const channels = [(num >> 16) & 255, (num >> 8) & 255, num & 255].map((c) => {
    const srgb = c / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  const L = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  // Contrast ratio against white (L=1) vs dark #111827 (L~0.008)
  const contrastWhite = (1.0 + 0.05) / (L + 0.05);
  const contrastDark = (L + 0.05) / (0.008 + 0.05);
  return contrastWhite >= contrastDark ? 'text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.65)]' : 'text-[#111827]';
}

function bindKeyActivate(el: HTMLElement, handler: (e: Event) => void): void {
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target !== el && (e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    e.preventDefault();
    handler(e);
  });
}

export class BloxPortalApp {
  private root: HTMLElement;
  private discovery: ServerDiscovery;
  private page: PortalPage = 'home';
  private activePlaceId: string = 'doomspire';
  private activeCatalogItemKey = '';
  private activeProfileUsername = '';
  private messageComposeTo = '';
  private mobileMenuOpen = false;
  private desktopSearchOpen = false;
  private desktopSearchOutsideHandler: ((ev: MouseEvent) => void) | null = null;
  private desktopSearchTimer = 0;
  private unsubSessionExpired: (() => void) | null = null;
  private editingStudioPlace: PublishedPlaceRecord | undefined = undefined;
  private detailTab: DetailTab = 'about';
  private galleryIdx = 0;

  // Games Catalog filters
  private gamesSourceTab: 'all' | 'official' | 'community' | 'favorites' | 'mine' = 'all';
  private searchQuery = '';
  private genreFilter: 'All' | PlaceGenre = 'All';
  private sortBy: 'popular' | 'active' | 'rated' | 'newest' = 'popular';
  private serversPlaceFilter = 'all';
  private serversHideFull = false;

  // Marketplace Catalog filters
  private catalogFilter: CatalogFilterState = {
    category: 'featured',
    search: '',
    sort: 'popular',
    currency: 'all',
  };

  // Avatar Customizer state
  private avatarTab: AvatarTab = 'colors';
  private avatarSearch = '';
  /** Per-visit random picks (3 per item category) so re-renders on Wear don't reshuffle them. */
  private avatarRecommend = new Map<string, number[]>();
  private selectedPart: BodyPartKey = 'torso';
  private avatarPose: AvatarPose = 'idle';

  // Active 3D sub-viewports (strictly disposed on navigation -> zero WebGL leaks!)
  private activeCleanup: (() => void) | null = null;
  private activeModalCleanup: (() => void) | null = null;
  private modalSeq = 0;
  private activeStudioHandle: StudioMountHandle | null = null;
  private activeClient: InPageGameClient | null = null;
  private joiningCancelled = false;
  private launchSeq = 0;
  private renderSeq = 0;
  private detailTabSeq = 0;
  private thumbHydrateSeq = 0;
  private lastRouteKey = '';
  private lastSyncedHash = '';
  private scrollPositions = new Map<string, number>();
  private cancelTopbarAvatars: (() => void) | null = null;
  private cancelPageAvatars: (() => void) | null = null;
  private cancelAvatarTabHydrate: (() => void) | null = null;
  private gamesSearchTimer = 0;
  private topbarSearchTimers: number[] = [];
  private syncFrameId = 0;
  private pendingSync = { modeChooser: false, topbar: false, coldBanner: false, page: false };

  // DOM containers
  private topbarEl!: HTMLElement;
  private coldBannerEl!: HTMLElement;
  private liveNoticesEl!: HTMLElement;
  private mainEl!: HTMLElement;
  private modalHostEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private toastTimer = 0;

  private static readonly MAX_PLACE_GALLERIES = 16;
  private placeGalleries = new Map<string, string[]>();
  private pendingServerAvatarSpecs = new Map<string, AvatarHydrationSpec>();

  constructor(root: HTMLElement) {
    this.root = root;
    // body, not root: rbConfirm dialogs and the game client mount outside the portal root.
    installUiSounds(document.body);
    this.discovery = new ServerDiscovery(store.get().settings.lanSignalUrl);

    this.buildShell();
    this.lastSyncedHash = window.location.hash;
    this.parseHashRoute();
    this.renderTopbar();
    this.renderColdBanner();
    this.renderPage();

    const onHistoryChange = () => this.handleHistoryNavigation();
    window.addEventListener('hashchange', onHistoryChange);
    window.addEventListener('popstate', onHistoryChange);

    store.subscribe(() => {
      if (this.activeClient) return;
      this.scheduleSync({ topbar: true });
    });

    this.discovery.subscribe(() => {
      if (this.activeClient) return;
      const shouldRenderPage =
        !this.isSearchInputFocused() &&
        (this.page === 'home' || this.page === 'games' || this.page === 'servers' || (this.page === 'game-detail' && this.detailTab === 'servers'));
      this.scheduleSync({ topbar: true, page: shouldRenderPage });
    });

    platformApi.subscribe(() => {
      if (this.activeClient) return;
      const shouldRenderPage =
        !this.isSearchInputFocused() &&
        (this.page === 'home' || this.page === 'games' || this.page === 'servers' || this.page === 'create' || (this.page === 'game-detail' && this.detailTab === 'servers'));
      this.scheduleSync({ modeChooser: true, topbar: true, coldBanner: true, page: shouldRenderPage });
    });

    this.unsubSessionExpired = platformApi.onSessionExpired((msg) => {
      this.showToast(msg || 'Your session expired. Please sign in again.', 'error');
      this.renderTopbar();
      if (!this.activeClient && !this.hasUnsavedStudioChanges()) {
        this.renderPage();
      }
    });

    this.exposePlatformAPI();
    this.renderModeChooserIfNeeded();
    if (platformApi.appMode === 'online') {
      platformApi.connect();
    }
  }

  private scheduleSync(opts: { modeChooser?: boolean; topbar?: boolean; coldBanner?: boolean; page?: boolean }): void {
    if (opts.modeChooser) this.pendingSync.modeChooser = true;
    if (opts.topbar) this.pendingSync.topbar = true;
    if (opts.coldBanner) this.pendingSync.coldBanner = true;
    if (opts.page) this.pendingSync.page = true;
    if (this.syncFrameId !== 0) return;
    const flush = () => {
      this.syncFrameId = 0;
      if (this.activeClient) return;
      const todo = { ...this.pendingSync };
      this.pendingSync.modeChooser = false;
      this.pendingSync.topbar = false;
      this.pendingSync.coldBanner = false;
      this.pendingSync.page = false;
      if (todo.modeChooser) this.renderModeChooserIfNeeded();
      if (todo.topbar) this.renderTopbar();
      if (todo.coldBanner) { this.renderColdBanner(); this.renderLiveNotices(); }
      if (todo.page && !this.isSearchInputFocused()) this.renderPage();
    };
    this.syncFrameId = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(flush)
      : window.setTimeout(flush, 0);
  }

  private parseHashRoute(): void {
    const h = window.location.hash.replace(/^#\/?/, '');
    if (!h || h === 'home') { this.page = 'home'; return; }
    if (h === 'games') { this.page = 'games'; return; }
    if (h.startsWith('game/') || h.startsWith('place/')) { this.page = 'game-detail'; this.activePlaceId = decodeURIComponent(h.slice(h.indexOf('/') + 1)); return; }
    if (h === 'catalog') { this.page = 'catalog'; return; }
    if (h.startsWith('catalog/')) { this.page = 'catalog-item'; this.activeCatalogItemKey = decodeURIComponent(h.slice(8)); return; }
    if (h === 'create') { this.page = 'create'; return; }
    if (h === 'studio') { this.page = 'studio'; return; }
    if (h === 'tshirt-maker') { this.page = 'tshirt-maker'; return; }
    if (h === 'people') { this.page = 'people'; return; }
    if (h.startsWith('user/')) { this.page = 'user-profile'; this.activeProfileUsername = decodeURIComponent(h.slice(5)); return; }
    if (h === 'avatar') { this.page = 'avatar'; return; }
    if (h === 'servers') { this.page = 'servers'; return; }
    if (h === 'trades') { this.page = 'trades'; return; }
    if (h === 'leaderboards') { this.page = 'leaderboards'; return; }
    if (h === 'messages' || h.startsWith('messages?')) {
      this.page = 'messages';
      const qIdx = h.indexOf('?');
      if (qIdx >= 0) {
        const sp = new URLSearchParams(h.slice(qIdx + 1));
        this.messageComposeTo = sp.get('to') || '';
      } else {
        this.messageComposeTo = '';
      }
      return;
    }
  }

  private getPlaceGallery(id: string): string[] | undefined {
    const urls = this.placeGalleries.get(id);
    if (!urls) return undefined;
    this.placeGalleries.delete(id);
    this.placeGalleries.set(id, urls);
    return urls;
  }

  private setPlaceGallery(id: string, urls: string[]): void {
    this.placeGalleries.delete(id);
    this.placeGalleries.set(id, urls);
    while (this.placeGalleries.size > BloxPortalApp.MAX_PLACE_GALLERIES) {
      const oldest = this.placeGalleries.keys().next().value;
      if (oldest === undefined) break;
      this.placeGalleries.delete(oldest);
    }
  }

  private buildShell(): void {
    document.body.dataset.appMode = platformApi.isOfflineMode() ? 'offline' : 'online';
    this.root.innerHTML = `
      <div id="portal-shell" class="min-h-screen flex flex-col bg-[var(--color-rb-bg)]">
        <header id="portal-topbar" class="rbx-topbar sticky top-0 z-[45]"></header>
        <div id="portal-cold-banner" class="hidden bg-[#1e5ba8] text-white text-xs border-b border-[#0d3466] px-4 py-1.5"></div>
        <div id="portal-live-notices"></div>
        <main id="portal-main" class="flex-1 w-full max-w-[1180px] mx-auto px-4 py-5"></main>
        <footer id="portal-footer" class="rbx-footer mt-8">
          <nav class="rbx-footer-links" aria-label="Footer">
            ${(['games', 'catalog', 'create', 'avatar', 'leaderboards'] as const).map((p) =>
              `<button type="button" data-foot-nav="${p}" class="rbx-footer-link${p === 'leaderboards' && platformApi.isOfflineMode() ? ' hidden' : ''}">${{ games: 'Games', catalog: 'Catalog', create: 'Create', avatar: 'Avatar', leaderboards: 'Leaderboards' }[p]}</button>`).join('')}
          </nav>
          <p class="rbx-footer-meta">Official accounts: <strong>Roadblocks</strong>, <strong>Klautthe</strong> and <strong>Jemni</strong></p>
          <p class="rbx-footer-meta">ROADBLOCKS · classic bricks, 3D Studio and visual block scripting</p>
        </footer>
        <div id="portal-modal-host"></div>
        <div id="portal-toast" role="status" aria-live="polite" class="rbx-toast hidden"></div>
      </div>
    `;
    this.topbarEl = this.root.querySelector('#portal-topbar') as HTMLElement;
    this.coldBannerEl = this.root.querySelector('#portal-cold-banner') as HTMLElement;
    this.liveNoticesEl = this.root.querySelector('#portal-live-notices') as HTMLElement;
    this.mainEl = this.root.querySelector('#portal-main') as HTMLElement;
    this.modalHostEl = this.root.querySelector('#portal-modal-host') as HTMLElement;
    this.toastEl = this.root.querySelector('#portal-toast') as HTMLElement;
    this.root.querySelectorAll<HTMLButtonElement>('[data-foot-nav]').forEach((b) =>
      b.addEventListener('click', () => { this.navigate(b.dataset.footNav as PortalPage); window.scrollTo(0, 0); }));
  }

  private showToast(msg: string, kind?: 'success' | 'error' | 'info'): void {
    const resolved = kind ?? (/fail|could not|not found|no longer|error|invalid/i.test(msg) ? 'error' : 'success');
    const icon = resolved === 'error' ? 'close' : resolved === 'info' ? 'bell' : (/\+\d/.test(msg) ? 'star' : 'check');
    uiSound(resolved === 'error' ? 'uiError' : 'uiNotify');
    this.toastEl.innerHTML = `${uiIcon(icon, 'w-5 h-5')}<span>${esc(msg)}</span>`;
    this.toastEl.classList.remove('hidden');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.add('hidden'), 3400);
  }

  private isSearchInputFocused(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return false;
    if (active.isContentEditable) return true;
    const tag = active.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const type = ((active as HTMLInputElement).type || 'text').toLowerCase();
      if (!['button', 'submit', 'reset', 'checkbox', 'radio'].includes(type)) return true;
    }
    const id = active.id;
    return id === 'cat-search' || id === 'catm-search' || id === 'av-wardrobe-search' || id === 'home-feed-in' || id === 'gs-room-code-in';
  }

  private consumeDailyStipendBanner(): void {
    if (platformApi.dailyStipendBanner) {
      platformApi.dailyStipendBanner = false;
      this.showToast('Daily login stipend credited!');
    }
  }

  private clearModal(silent = false): void {
    this.modalSeq++;
    const hadModal = this.modalHostEl.innerHTML.trim().length > 0;
    if (this.activeModalCleanup) {
      const fn = this.activeModalCleanup;
      this.activeModalCleanup = null;
      fn();
    }
    this.modalHostEl.innerHTML = '';
    if (hadModal && !silent) uiSound('uiClose');
  }

  private bindDismissibleModal(backdropSelector: string, onClose: () => void, restoreFocusTo?: HTMLElement | null): void {
    uiSound('uiOpen');
    const backdrop = this.modalHostEl.querySelector<HTMLElement>(backdropSelector);
    const dialogEl = backdrop?.querySelector<HTMLElement>('[role="dialog"]') || backdrop;
    if (dialogEl) {
      this.activeModalCleanup = trapModalFocus(dialogEl, {
        onEscape: onClose,
        ...(restoreFocusTo !== undefined ? { restoreFocusTo } : {}),
      });
    }
    backdrop?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) onClose();
    });
  }

  private renderModeChooserIfNeeded(): void {
    if (platformApi.appMode !== 'unset') {
      const existing = this.modalHostEl.querySelector('#rb-mode-chooser');
      if (existing) this.clearModal();
      return;
    }
    this.clearModal();
    this.modalHostEl.innerHTML = `
      <div id="rb-mode-chooser" class="fixed inset-0 z-[70] bg-[#0f172ae6] flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-label="Choose Roadblocks Mode" class="w-full max-w-3xl bg-[#ffffff] border-2 border-[#0f172a] rounded-md shadow-2xl overflow-hidden">
          <div class="bg-rb-blue-dark text-white px-6 py-4 flex items-center justify-between">
            <div class="flex items-center gap-3">
              <span class="bg-rb-brand border border-black/40 px-2.5 py-1 rounded-xs font-bold tracking-wider text-base">ROADBLOCKS</span>
              <span class="text-sm font-bold text-blue-100">Choose Your Mode</span>
            </div>
            <span class="text-xs text-blue-200">Switch anytime from the top bar</span>
          </div>
          <div class="p-6 grid grid-cols-1 md:grid-cols-2 gap-5 bg-[#f1f5f9]">
            <div class="bg-white border-2 border-[#18569c] rounded-md overflow-hidden flex flex-col justify-between shadow-md">
              <div>
                <div class="bg-gradient-to-b from-[#1d64b3] to-[#134a8a] text-white px-4 py-3">
                  <div class="flex items-center justify-between">
                    <span class="font-bold text-base">Roadblocks Online</span>
                    <span class="px-2 py-0.5 rounded-full bg-[#15803d] text-rb-sm font-bold inline-flex items-center gap-1"><span class="rb-dot"></span>ONLINE</span>
                  </div>
                  <div class="text-xs text-blue-100 mt-0.5">Connected Platform &amp; Live Multiplayer</div>
                </div>
                <ul class="p-4 space-y-1.5 text-xs text-[#334155] list-disc pl-8">
                  <li>Real accounts, Friends, Feed &amp; Profiles</li>
                  <li>Online WebSocket multiplayer servers</li>
                  <li>Global Catalog &amp; Cloud Studio publishing</li>
                  <li>Isolated online profile &amp; currency</li>
                </ul>
              </div>
              <div class="p-4 pt-0">
                <button id="mc-online" type="button" class="rbx-btn-blue w-full py-2.5 rounded text-sm font-bold">Enter Roadblocks Online</button>
              </div>
            </div>

            <div class="bg-white border-2 border-[#d97706] rounded-md overflow-hidden flex flex-col justify-between shadow-md">
              <div>
                <div class="bg-gradient-to-b from-[#343d4b] to-[#1d232c] border-t-4 border-[#f59e0b] text-white px-4 py-3">
                  <div class="flex items-center justify-between">
                    <span class="font-bold text-base">Offline Sandbox</span>
                    <span class="px-2 py-0.5 rounded-full bg-rb-warning text-rb-sm font-bold inline-flex items-center gap-1"><span class="rb-dot"></span>LOCAL</span>
                  </div>
                  <div class="text-xs text-amber-200 mt-0.5">Zero Server Required · Local Builds &amp; Bots</div>
                </div>
                <ul class="p-4 space-y-1.5 text-xs text-[#334155] list-disc pl-8">
                  <li>Play all 6 Official Places solo with AI Bots</li>
                  <li>60,000-brick Studio &amp; visual block scripting locally</li>
                  <li>Local Tab &amp; LAN P2P multiplayer</li>
                  <li>Separate local storage (import drafts online later)</li>
                </ul>
              </div>
              <div class="p-4 pt-0">
                <button id="mc-offline" type="button" class="rbx-btn-amber w-full py-2.5 rounded text-sm font-bold">Launch Offline Sandbox</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    const modeDialog = this.modalHostEl.querySelector<HTMLElement>('#rb-mode-chooser [role="dialog"]');
    if (modeDialog) {
      this.activeModalCleanup = trapModalFocus(modeDialog);
    }
    this.modalHostEl.querySelector('#mc-online')?.addEventListener('click', async () => {
      this.clearModal();
      await platformApi.chooseMode('online');
      this.renderTopbar();
      this.renderPage();
    });
    this.modalHostEl.querySelector('#mc-offline')?.addEventListener('click', async () => {
      this.clearModal();
      await platformApi.chooseMode('offline');
      this.redirectIfOnlineOnlyRoute();
      this.renderTopbar();
      this.renderPage();
    });
  }

  private redirectIfOnlineOnlyRoute(): void {
    if (this.page === 'people' || this.page === 'messages' || this.page === 'trades' || this.page === 'leaderboards') {
      this.page = 'games';
      const hash = '#/games';
      if (window.location.hash !== hash) {
        history.pushState(null, '', hash);
      }
      this.lastSyncedHash = hash;
    }
  }

  /** Site banners and the seasonal theme decoration, published from the local admin portal. */
  private renderLiveNotices(): void {
    let dismissed = new Set<string>();
    try {
      const parsed = JSON.parse(localStorage.getItem('rb-dismissed-notices') || '[]');
      if (Array.isArray(parsed)) dismissed = new Set<string>(parsed.filter((x): x is string => typeof x === 'string'));
    } catch {
      dismissed = new Set<string>();
    }
    const now = Date.now();
    const list = platformApi.isOnlineMode()
      ? platformApi.liveNotices.filter((n) => !dismissed.has(n.id) && (n.endsAt === null || n.endsAt > now))
      : [];
    this.liveNoticesEl.innerHTML = list.map((n) => {
      const bg = /^#[0-9a-f]{6}$/i.test(n.color) ? n.color : '#c4281c';
      const left = n.endsAt ? Math.max(0, n.endsAt - now) : 0;
      const ends = n.endsAt ? (left > 86_400_000 ? Math.ceil(left / 86_400_000) + 'd left' : Math.ceil(left / 3_600_000) + 'h left') : '';
      return '<div class="text-white text-xs border-b border-black/20 px-4 py-2" style="background:' + bg + '">'
        + '<div class="max-w-[1180px] mx-auto flex flex-wrap items-center gap-x-3 gap-y-1">'
        + '<strong class="font-bold">' + esc(n.title) + '</strong>'
        + (n.body ? '<span class="opacity-95">' + esc(n.body) + '</span>' : '')
        + (ends ? '<span class="opacity-80 font-bold">' + ends + '</span>' : '')
        + '<span class="ml-auto flex items-center gap-2">'
        + '<button type="button" data-live-dismiss="' + esc(n.id) + '" aria-label="Dismiss" class="opacity-80 hover:opacity-100 font-bold cursor-pointer px-2.5 py-1.5 min-w-[32px] min-h-[32px] inline-flex items-center justify-center">&times;</button></span>'
        + '</div></div>';
    }).join('');
    this.liveNoticesEl.querySelectorAll<HTMLButtonElement>('[data-live-dismiss]').forEach((b) => b.addEventListener('click', () => {
      dismissed.add(b.dataset.liveDismiss!);
      localStorage.setItem('rb-dismissed-notices', JSON.stringify([...dismissed].slice(-50)));
      this.renderLiveNotices();
    }));
    this.renderThemeDeco();
  }

  private decoTheme = '';
  private suppressedOnlineTheme = '';
  /** Light falling decoration for the active seasonal theme (theme colors live in index.css). */
  private renderThemeDeco(): void {
    if (!platformApi.isOnlineMode()) {
      const current = document.documentElement.dataset.theme || '';
      if (current) {
        this.suppressedOnlineTheme = current;
        document.documentElement.dataset.theme = '';
      }
      this.decoTheme = '';
      this.root.querySelector('#portal-theme-deco')?.remove();
      return;
    }
    if (this.suppressedOnlineTheme) {
      if (!document.documentElement.dataset.theme) {
        document.documentElement.dataset.theme = this.suppressedOnlineTheme;
      }
      this.suppressedOnlineTheme = '';
    }
    const theme = document.documentElement.dataset.theme || '';
    if (theme === this.decoTheme) return;
    this.decoTheme = theme;
    this.root.querySelector('#portal-theme-deco')?.remove();
    const snowflakeSvg = '<svg viewBox="0 0 16 16" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M8 1.5v13M2.4 4.75l11.2 6.5M13.6 4.75l-11.2 6.5"/><circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none"/></svg>';
    const batSvg = '<svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true" focusable="false"><path d="M1 8.5L4.5 5l2 2.2L8 5.5l1.5 1.7L11.5 5 15 8.5l-2.8 1.2-1.4-1.2-1.3 2-1.5-.9-1.5.9-1.3-2-1.4 1.2z" fill="#2b192e"/></svg>';
    const pumpkinSvg = '<svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true" focusable="false"><rect x="7" y="1.5" width="2" height="3" rx="0.6" fill="#3f6212"/><ellipse cx="8" cy="9.5" rx="6" ry="5" fill="#d95d08"/><polygon points="5.2,8.5 6.8,7 6.8,9" fill="#2b1202"/><polygon points="10.8,8.5 9.2,7 9.2,9" fill="#2b1202"/><path d="M5.2 11.2l1.4 1 1.4-1 1.4 1 1.4-1" fill="none" stroke="#2b1202" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const eggSvg = '<svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true" focusable="false"><path d="M8 1.5C5.2 1.5 3.5 6 3.5 9.8 3.5 12.8 5.5 14.5 8 14.5s4.5-1.7 4.5-4.7C12.5 6 10.8 1.5 8 1.5z" fill="#f472b6" stroke="#9e2260" stroke-width="1"/><path d="M4.1 8.5h7.8M4.6 11h6.8" stroke="#fef08a" stroke-width="1.4"/></svg>';
    const shapes: Record<string, string[]> = { christmas: [snowflakeSvg], halloween: [batSvg, pumpkinSvg], easter: [eggSvg], newyear: ['', ''] };
    const set = shapes[theme];
    if (!set) return;
    const deco = document.createElement('div');
    deco.id = 'portal-theme-deco';
    deco.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 18; i++) {
      const p = document.createElement('span');
      p.className = 'rb-theme-particle';
      const size = 12 + (i % 4) * 4;
      const svg = set[i % set.length];
      if (svg) {
        p.innerHTML = svg;
        p.style.width = size + 'px';
        p.style.height = size + 'px';
      }
      // Spread deterministically so the page does not reshuffle on every theme poll.
      p.style.left = ((i * 37) % 100) + '%';
      p.style.animationDelay = -((i * 1.7) % 14) + 's';
      p.style.animationDuration = (11 + (i % 5) * 2) + 's';
      if (theme === 'newyear') p.style.background = ['#ffd54a', '#e0e7ff', '#f472b6', '#60a5fa'][i % 4];
      deco.appendChild(p);
    }
    this.root.querySelector('#portal-shell')?.appendChild(deco);
  }

  private renderColdBanner(): void {
    if (platformApi.isOnlineMode() && platformApi.mode === 'connecting') {
      this.coldBannerEl.className = 'bg-[#1e5ba8] text-white text-xs border-b border-[#0d3466] px-4 py-1.5';
      this.coldBannerEl.innerHTML = `
        <div class="max-w-[1180px] mx-auto flex items-center justify-between gap-3">
          <div class="flex items-center gap-2 font-bold">
            <span class="inline-block w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
            <span>Connecting to Roadblocks Online Servers...</span>
          </div>
          <button id="cb-offline" type="button" class="bg-white/15 hover:bg-white/25 border border-white/30 px-2.5 py-0.5 rounded font-bold cursor-pointer">Switch to Offline Sandbox</button>
        </div>
      `;
      this.coldBannerEl.querySelector('#cb-offline')?.addEventListener('click', () => {
        void platformApi.chooseMode('offline').then(() => {
          this.redirectIfOnlineOnlyRoute();
          this.renderTopbar();
          this.renderPage();
        });
      });
    } else if (platformApi.isOnlineMode() && platformApi.mode === 'offline') {
      this.coldBannerEl.className = 'bg-[#991b1b] text-white text-xs border-b border-[#7f1d1d] px-4 py-1.5';
      this.coldBannerEl.innerHTML = `
        <div class="max-w-[1180px] mx-auto flex items-center justify-between gap-3">
          <span class="font-bold">${esc(platformApi.lastConnectError || 'Roadblocks Online server unreachable.')}</span>
          <div class="flex gap-2">
            <button id="cb-retry" type="button" class="bg-white/20 hover:bg-white/30 px-2.5 py-0.5 rounded font-bold cursor-pointer">Retry Online</button>
            <button id="cb-offline" type="button" class="bg-[#f59e0b] text-[#111827] px-2.5 py-0.5 rounded font-bold cursor-pointer">Switch to Offline Sandbox</button>
          </div>
        </div>
      `;
      this.coldBannerEl.querySelector('#cb-retry')?.addEventListener('click', () => platformApi.connect());
      this.coldBannerEl.querySelector('#cb-offline')?.addEventListener('click', () => {
        void platformApi.chooseMode('offline').then(() => {
          this.redirectIfOnlineOnlyRoute();
          this.renderTopbar();
          this.renderPage();
        });
      });
    } else {
      this.coldBannerEl.className = 'hidden';
      this.coldBannerEl.innerHTML = '';
    }
  }

  private clearTopbarSearchTimers(): void {
    for (const timerId of this.topbarSearchTimers) {
      window.clearTimeout(timerId);
    }
    this.topbarSearchTimers = [];
  }

  private cleanupDesktopSearchListeners(): void {
    if (this.desktopSearchTimer) {
      window.clearTimeout(this.desktopSearchTimer);
      this.desktopSearchTimer = 0;
    }
    if (this.desktopSearchOutsideHandler) {
      document.removeEventListener('click', this.desktopSearchOutsideHandler);
      this.desktopSearchOutsideHandler = null;
    }
  }

  private renderTopbar(): void {
    const activeEl = document.activeElement as HTMLInputElement | null;
    if (
      activeEl &&
      (activeEl.id === 'nav-global-search' ||
        activeEl.id === 'nav-mobile-search' ||
        activeEl.id === 'nav-desktop-search')
    ) {
      const tixEl = this.topbarEl.querySelector('#nav-tix');
      const buxEl = this.topbarEl.querySelector('#nav-bux');
      if (tixEl) tixEl.textContent = `Tix: ${fmtNum(platformApi.getActiveTix())}`;
      if (buxEl) buxEl.textContent = `R$: ${fmtNum(platformApi.getActiveRoadbux())}`;
      return;
    }
    this.clearTopbarSearchTimers();
    this.cleanupDesktopSearchListeners();
    const user = platformApi.currentUser;
    const uname = platformApi.getActiveUsername();
    const selfAv = platformApi.getActiveAvatar();
    const selfPx = platformApi.getActiveCustomTShirtPixels();
    const cachedHeadshot = getCachedAvatarPortraitSync(selfAv, 'bust', selfPx);
    const headshot = cachedHeadshot || AVATAR_PLACEHOLDER_SVG;
    const tix = platformApi.getActiveTix();
    const bux = platformApi.getActiveRoadbux();
    const isOffline = platformApi.isOfflineMode();
    this.consumeDailyStipendBanner();
    const pendingFr = isOffline ? 0 : platformApi.friendsData.incoming.length;
    const pendingTrades = isOffline ? 0 : platformApi.pendingInboundTradesCount;
    const unreadNtf = isOffline ? 0 : platformApi.unreadNotifications;
    const unreadMsg = isOffline ? 0 : (user?.unreadMessages || 0);
    const mobilePendingTotal = pendingFr + pendingTrades + unreadNtf + unreadMsg;
    const mobileMenuLabel = mobilePendingTotal > 0 ? `Menu (${mobilePendingTotal} pending)` : 'Menu';

    this.topbarEl.className = isOffline ? 'rbx-topbar-offline sticky top-0 z-[45]' : 'rbx-topbar sticky top-0 z-[45]';
    document.body.dataset.appMode = isOffline ? 'offline' : 'online';
    const lbFootBtn = this.root.querySelector<HTMLElement>('[data-foot-nav="leaderboards"]');
    if (lbFootBtn) lbFootBtn.classList.toggle('hidden', isOffline);
    this.renderThemeDeco();

    const navBtn = (id: PortalPage, label: string, badge = 0) => {
      const active =
        this.page === id ||
        (id === 'games' && this.page === 'game-detail') ||
        (id === 'catalog' && this.page === 'catalog-item') ||
        (id === 'create' && (this.page === 'studio' || this.page === 'tshirt-maker')) ||
        (id === 'people' && this.page === 'user-profile');
      return `<button data-nav="${id}" type="button" class="rbx-nav-tab ${active ? 'rbx-nav-tab-active' : ''} relative">
        ${label}${badge > 0 ? `<span class="ml-1 inline-block px-1.5 py-0.5 rounded-full bg-rb-danger text-white text-rb-sm tabular-nums">${badge}</span>` : ''}
      </button>`;
    };

    const pillBg = isOffline ? 'bg-[#1a2029]' : 'bg-rb-navy';

    this.topbarEl.innerHTML = `
      <div class="max-w-[1440px] mx-auto px-2 sm:px-4 h-12 flex items-center justify-between gap-1.5 sm:gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <button id="nav-brand" type="button" class="flex items-center cursor-pointer shrink-0">
            <span class="inline-flex items-center justify-center bg-rb-brand border border-[#12161c] rounded-xs px-1.5 sm:px-2 py-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]">
              <span class="font-bold text-white text-xs sm:text-sm tracking-wider">ROADBLOCKS</span>
            </span>
          </button>
          <button id="nav-mobile-toggle" type="button" aria-label="${mobileMenuLabel}" aria-expanded="${this.mobileMenuOpen ? 'true' : 'false'}" aria-controls="nav-mobile-drawer" class="xl:hidden relative bg-white/15 hover:bg-white/25 border border-white/25 rounded px-2.5 py-2 min-w-[36px] min-h-[36px] inline-flex items-center justify-center text-white text-xs font-bold cursor-pointer">${uiIcon('menu')}${mobilePendingTotal > 0 ? `<span id="nav-mobile-badge" class="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rb-danger text-white text-[11px] leading-4 font-bold tabular-nums">${mobilePendingTotal > 99 ? '99+' : mobilePendingTotal}</span>` : ''}</button>
          <nav class="hidden xl:flex items-center gap-0.5">
            ${navBtn('home', 'Home')}
            ${navBtn('games', 'Games')}
            ${navBtn('catalog', 'Catalog')}
            ${!isOffline && user ? navBtn('trades', 'Trades', pendingTrades) : ''}
            ${navBtn('create', 'Create')}
            ${!isOffline ? navBtn('people', 'People', pendingFr) : ''}
            ${!isOffline ? navBtn('leaderboards', 'Ranks') : ''}
            ${navBtn('avatar', 'Avatar')}
            ${navBtn('servers', isOffline ? 'LAN' : 'Servers')}
          </nav>
          <div class="relative hidden ${isOffline ? '' : 'xl:inline-block'}">
            <button id="nav-search-toggle" type="button" aria-label="Search" title="Search" aria-expanded="${this.desktopSearchOpen ? 'true' : 'false'}" class="inline-flex bg-white/15 hover:bg-white/25 border border-white/25 rounded px-1.5 py-1 text-white text-xs cursor-pointer">${uiIcon('search')}</button>
            ${!isOffline && this.desktopSearchOpen ? `
              <div id="nav-search-popover" class="absolute right-0 top-full mt-1.5 w-80 bg-[#0f294a] border-2 border-[#1b5fa8] rounded shadow-2xl p-2 z-50">
                <input id="nav-desktop-search" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="nav-desktop-search-results" aria-label="Search places, items, players" placeholder="Search places, items, players..."
                  class="w-full bg-black/30 border border-white/25 rounded px-2.5 py-1.5 text-xs text-white placeholder-white/65 focus-visible:outline-2 focus-visible:outline-rb-tix focus-visible:outline-offset-1 focus:border-[#7dd3fc]" />
                <div id="nav-desktop-search-results" role="listbox" class="hidden mt-1.5 w-full bg-white text-[#16202c] border-2 border-rb-blue-dark rounded shadow-xl max-h-72 overflow-y-auto text-xs"></div>
              </div>
            ` : ''}
          </div>
          ${isOffline ? `<div class="relative hidden xl:block ml-1">
            <input id="nav-global-search" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="nav-search-results" aria-label="Search games and catalog" placeholder="Search games & catalog"
              class="w-36 2xl:w-52 bg-black/25 border border-white/25 rounded px-2.5 py-1 text-[11px] text-white placeholder-white/65 focus-visible:outline-2 focus-visible:outline-[#f59e0b] focus-visible:outline-offset-1 focus:bg-black/40 focus:border-[#f59e0b]" />
            <div id="nav-search-results" role="listbox" class="hidden absolute left-0 top-full mt-1 w-72 bg-white text-[#16202c] border-2 ${isOffline ? 'border-[#343d4b]' : 'border-rb-blue-dark'} rounded shadow-2xl z-50 max-h-80 overflow-y-auto text-xs"></div>
          </div>` : ''}
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          ${isOffline
            ? `<span id="nav-mode-badge" class="hidden 2xl:inline-flex items-center gap-1.5 bg-[#451a03] border border-[#f59e0b] rounded-full px-2.5 py-0.5 text-rb-sm font-bold text-[#fde68a]">
                 <span class="w-2 h-2 rounded-full bg-[#f59e0b]"></span>OFFLINE SANDBOX
               </span>
               <button id="nav-conn-pill" type="button" title="LAN &amp; Server Settings" aria-label="LAN and Server Settings" class="hidden md:inline-flex items-center gap-1 bg-[#1a2029] hover:bg-[#2a3240] border border-white/25 rounded px-2 py-1 text-[11px] font-bold text-amber-200 cursor-pointer">LAN / Server</button>
               <button id="nav-go-online" type="button" class="js-go-online hidden sm:inline-block rbx-btn-blue px-2.5 py-1 rounded text-[11px]">Go Online</button>`
            : `<button id="nav-conn-pill" type="button" title="Mode & Server Settings" aria-label="Mode and Server Settings (${platformApi.mode === 'online' ? 'Online' : 'Connecting'})"
                 class="hidden md:inline-flex items-center gap-1.5 bg-[#0b2a52] hover:bg-[#0e3568] border border-white/25 rounded-full px-2.5 py-0.5 text-rb-sm font-bold text-rb-bux cursor-pointer">
                 <span class="w-2 h-2 rounded-full ${platformApi.mode === 'online' ? 'bg-[#2ecc40]' : 'bg-[#38bdf8]'}"></span>
                 <span class="hidden 2xl:inline">${platformApi.mode === 'online' ? 'ONLINE' : 'CONNECTING'}</span>
               </button>`
          }

          ${!isOffline && user ? `
            <button id="nav-msg-btn" type="button" title="Private Messages" aria-label="Private Messages" class="hidden sm:inline-flex items-center whitespace-nowrap relative ${pillBg} hover:bg-[#11407a] border border-white/20 rounded px-2 py-1 text-xs text-white cursor-pointer">
              ${uiIcon('mail')}${unreadMsg > 0 ? `<span class="ml-1 px-1 rounded-full bg-rb-danger text-rb-sm font-bold tabular-nums">${unreadMsg}</span>` : ''}
            </button>
            <button id="nav-ntf-btn" type="button" title="Notifications" aria-label="Notifications" class="hidden sm:inline-flex items-center whitespace-nowrap relative ${pillBg} hover:bg-[#11407a] border border-white/20 rounded px-2 py-1 text-xs text-white cursor-pointer">
              ${uiIcon('bell')}${unreadNtf > 0 ? `<span class="ml-1 px-1 rounded-full bg-rb-danger text-rb-sm font-bold tabular-nums">${unreadNtf}</span>` : ''}
            </button>
          ` : ''}

          <button id="nav-sound-toggle" type="button" data-no-click-sound aria-pressed="${isPortalSoundMuted()}" title="${isPortalSoundMuted() ? 'Unmute Portal UI Sounds' : 'Mute Portal UI Sounds'}" class="hidden sm:inline-flex items-center gap-1 ${pillBg} ${isOffline ? 'hover:bg-[#2a3240]' : 'hover:bg-[#11407a]'} border border-white/20 rounded px-2 py-1 text-[11px] font-bold text-white cursor-pointer">${isPortalSoundMuted() ? 'SFX Off' : 'SFX On'}</button>

          <button id="nav-currency-btn" type="button" title="Trade Currency (Tix -> R$)" class="flex items-center gap-1 sm:gap-2 ${pillBg} ${isOffline ? 'hover:bg-[#2a3240]' : 'hover:bg-[#11407a]'} border border-white/20 rounded px-1.5 sm:px-2.5 py-1 text-[11px] sm:text-xs font-bold text-white cursor-pointer">
            <span class="text-rb-tix tabular-nums" id="nav-tix">Tix: ${fmtNum(tix)}</span>
            <span class="text-white/30">|</span>
            <span class="text-[#5ee872] tabular-nums" id="nav-bux">R$: ${fmtNum(bux)}</span>
          </button>

          ${isOffline
            ? `<div class="flex items-center gap-1.5 ${pillBg} border border-white/20 rounded pl-1 pr-2 py-0.5">
                 <img id="nav-headshot" ${cachedHeadshot ? '' : 'data-avatar-key="nav-self"'} src="${headshot}" alt="Avatar" role="button" tabindex="0" class="w-7 h-7 rounded-xs bg-[#8ec2f0] border border-white/30 object-cover cursor-pointer" />
                 <button id="nav-user-link" type="button" class="hidden sm:inline-block text-xs font-bold text-amber-200 hover:underline cursor-pointer max-w-[110px] truncate">${esc(uname)}</button>
               </div>`
            : user
              ? `<div class="flex items-center gap-1.5 ${pillBg} border border-white/20 rounded pl-1 pr-2 py-0.5">
                   <img id="nav-headshot" ${cachedHeadshot ? '' : 'data-avatar-key="nav-self"'} src="${headshot}" alt="Avatar" role="button" tabindex="0" class="w-7 h-7 rounded-xs bg-[#8ec2f0] border border-white/30 object-cover cursor-pointer" />
                   <button id="nav-user-link" type="button" class="hidden sm:inline-block text-xs font-bold text-white hover:underline cursor-pointer max-w-[84px] 2xl:max-w-[96px] truncate">${esc(user.username)}</button>
                   <button id="nav-logout" type="button" class="js-logout hidden xl:inline-block shrink-0 whitespace-nowrap text-rb-sm font-bold text-white bg-white/15 hover:bg-white/25 px-1.5 py-0.5 rounded-xs ml-1 cursor-pointer">Log Out</button>
                 </div>`
              : `<div class="flex items-center gap-1.5">
                   <span class="hidden sm:inline text-[11px] text-blue-100 font-bold">${esc(uname)}</span>
                   <button id="nav-auth-btn" type="button" class="rbx-btn-play px-3 py-1 rounded text-xs">Sign In<span class="hidden sm:inline"> / Sign Up</span></button>
                 </div>`
          }
        </div>
      </div>
      ${this.mobileMenuOpen ? `
        <div id="nav-mobile-drawer" class="${isOffline ? '2xl:hidden' : ''} ${isOffline ? 'bg-[#1d232c]' : 'bg-[#0f294a]'} border-t border-white/15 px-4 py-2.5 space-y-2 text-xs">
          <div class="relative">
            <input id="nav-mobile-search" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="nav-mobile-search-results" aria-label="${isOffline ? 'Search games' : 'Search places, items, players'}" placeholder="${isOffline ? 'Search games...' : 'Search places, items, players...'}"
              class="w-full bg-black/30 border border-white/25 rounded px-2.5 py-1.5 text-xs text-white placeholder-white/65 focus-visible:outline-2 focus-visible:outline-offset-1 ${isOffline ? 'focus-visible:outline-[#f59e0b] focus:border-[#f59e0b]' : 'focus-visible:outline-rb-tix focus:border-[#7dd3fc]'}" />
            <div id="nav-mobile-search-results" role="listbox" class="hidden mt-1 w-full bg-white text-[#16202c] border-2 ${isOffline ? 'border-[#343d4b]' : 'border-rb-blue-dark'} rounded shadow-xl max-h-64 overflow-y-auto text-xs"></div>
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${isOffline || user ? `<button type="button" class="js-open-my-profile rbx-nav-tab">My Profile</button>` : ''}
            ${isOffline
              ? `<button type="button" class="js-go-online sm:hidden rbx-btn-blue px-2.5 py-1 rounded text-[11px]">Go Online</button>`
              : `<button type="button" class="js-switch-mode rbx-nav-tab">Switch Mode</button>`}
            <button type="button" class="js-open-conn rbx-nav-tab">Server / LAN Settings</button>
            <button type="button" data-no-click-sound class="js-sound-toggle sm:hidden rbx-nav-tab">${isPortalSoundMuted() ? 'SFX Off' : 'SFX On'}</button>
            ${!isOffline && user ? `<button type="button" class="js-ntf sm:hidden rbx-nav-tab">Notifications${unreadNtf > 0 ? ` (${unreadNtf})` : ''}</button>
            <button type="button" class="js-logout xl:hidden rbx-nav-tab">Log Out</button>` : ''}
          </div>
          <div class="flex flex-wrap gap-1.5 xl:hidden">
            ${navBtn('home', 'Home')}
            ${navBtn('games', 'Games')}
            ${navBtn('catalog', 'Catalog')}
            ${!isOffline && user ? navBtn('trades', 'Trades', pendingTrades) : ''}
            ${navBtn('create', 'Create')}
            ${!isOffline ? navBtn('people', 'People', pendingFr) : ''}
            ${!isOffline && user ? navBtn('messages', 'Messages', unreadMsg) : ''}
            ${!isOffline ? navBtn('leaderboards', 'Ranks') : ''}
            ${navBtn('avatar', 'Avatar')}
            ${navBtn('servers', isOffline ? 'LAN' : 'Servers')}
          </div>
        </div>
      ` : ''}
    `;

    this.topbarEl.querySelector('#nav-brand')?.addEventListener('click', () => this.navigate('home'));
    this.topbarEl.querySelector('#nav-mobile-toggle')?.addEventListener('click', () => {
      this.mobileMenuOpen = !this.mobileMenuOpen;
      this.desktopSearchOpen = false;
      this.renderTopbar();
      if (this.mobileMenuOpen) (this.topbarEl.querySelector('#nav-mobile-search') as HTMLInputElement | null)?.focus();
    });
    this.topbarEl.querySelector('#nav-search-toggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.desktopSearchOpen = !this.desktopSearchOpen;
      this.mobileMenuOpen = false;
      if (!this.desktopSearchOpen) this.cleanupDesktopSearchListeners();
      this.renderTopbar();
      if (this.desktopSearchOpen) (this.topbarEl.querySelector('#nav-desktop-search') as HTMLInputElement | null)?.focus();
    });
    this.topbarEl.querySelector('#nav-msg-btn')?.addEventListener('click', () => {
      this.messageComposeTo = '';
      this.navigate('messages');
    });
    this.topbarEl.querySelector('#nav-currency-btn')?.addEventListener('click', () => {
      if (!isOffline && !user) { this.openAuthModal(); return; }
      this.clearModal();
      this.activeModalCleanup = openTradeCurrencyModal(this.modalHostEl, () => { this.renderTopbar(); if (this.page === 'home') this.renderPage(); }, (m) => this.showToast(m));
    });
    const bindSearchBox = (inputEl: HTMLInputElement | null, resultsEl: HTMLElement | null) => {
      if (!inputEl || !resultsEl) return;
      const container = inputEl.parentElement;
      let reqSeq = 0;
      let boxTimer = 0;
      let activeIdx = -1;
      const getOptions = () => Array.from(resultsEl.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      const setActiveIdx = (nextIdx: number) => {
        const opts = getOptions();
        if (opts.length === 0) {
          activeIdx = -1;
          inputEl.removeAttribute('aria-activedescendant');
          return;
        }
        activeIdx = ((nextIdx % opts.length) + opts.length) % opts.length;
        opts.forEach((opt, i) => {
          const isCur = i === activeIdx;
          opt.setAttribute('aria-selected', String(isCur));
          opt.classList.toggle('bg-[#eff6ff]', isCur);
        });
        const activeOpt = opts[activeIdx];
        if (activeOpt.id) inputEl.setAttribute('aria-activedescendant', activeOpt.id);
        activeOpt.scrollIntoView?.({ block: 'nearest' });
      };
      const hideResults = () => {
        activeIdx = -1;
        resultsEl.classList.add('hidden');
        inputEl.setAttribute('aria-expanded', 'false');
        inputEl.removeAttribute('aria-activedescendant');
      };
      inputEl.addEventListener('input', () => {
        if (boxTimer) {
          window.clearTimeout(boxTimer);
          this.topbarSearchTimers = this.topbarSearchTimers.filter((id) => id !== boxTimer);
          boxTimer = 0;
        }
        const mySeq = ++reqSeq;
        const q = inputEl.value.trim();
        if (!q) { hideResults(); resultsEl.innerHTML = ''; return; }
        const scheduled = window.setTimeout(async () => {
          this.topbarSearchTimers = this.topbarSearchTimers.filter((id) => id !== scheduled);
          if (boxTimer === scheduled) boxTimer = 0;
          try {
            const res = await platformApi.searchGlobal(q);
            if (mySeq !== reqSeq || !inputEl.isConnected || inputEl.value.trim() !== q) return;
            if (container && document.activeElement && !container.contains(document.activeElement)) return;
            const total = res.places.length + res.users.length + res.catalog.length;
            let optSeq = 0;
            const optIdPrefix = `${resultsEl.id || 'gs'}-opt`;
            if (total === 0) {
              resultsEl.innerHTML = `<div class="p-3 text-rb-text-3 text-center">No matches for "${esc(q)}".</div>`;
            } else {
              resultsEl.innerHTML = `
                ${res.places.length ? `<div class="px-2.5 py-1 bg-[#eef2f6] font-bold text-rb-sm uppercase text-rb-blue-dark">Places</div>` + res.places.map((p) => `<button id="${optIdPrefix}-${optSeq++}" role="option" aria-selected="false" data-gs-place="${esc(p.id)}" type="button" class="w-full text-left px-3 py-1.5 hover:bg-[#eff6ff] focus-visible:bg-[#eff6ff] flex justify-between cursor-pointer"><span class="font-bold truncate">${esc(p.title)}</span><span class="text-rb-sm text-rb-text-3 ml-2">${esc(p.genre)}</span></button>`).join('') : ''}
                ${res.users.length ? `<div class="px-2.5 py-1 bg-[#eef2f6] font-bold text-rb-sm uppercase text-rb-blue-dark">Players</div>` + res.users.map((u) => `<button id="${optIdPrefix}-${optSeq++}" role="option" aria-selected="false" data-gs-user="${esc(u.username)}" type="button" class="w-full text-left px-3 py-1.5 hover:bg-[#eff6ff] focus-visible:bg-[#eff6ff] font-bold cursor-pointer">${esc(u.username)}</button>`).join('') : ''}
                ${res.catalog.length ? `<div class="px-2.5 py-1 bg-[#eef2f6] font-bold text-rb-sm uppercase text-rb-blue-dark">Catalog</div>` + res.catalog.map((c) => `<button id="${optIdPrefix}-${optSeq++}" role="option" aria-selected="false" data-gs-item="${esc(c.key)}" type="button" class="w-full text-left px-3 py-1.5 hover:bg-[#eff6ff] focus-visible:bg-[#eff6ff] flex justify-between cursor-pointer"><span class="font-bold truncate">${esc(c.name)}</span><span class="text-rb-sm ${c.currency === 'bux' ? 'text-[#15803d]' : 'text-[#9a6700]'}">${esc(c.priceLabel || (c.price === 0 ? 'Free' : `${c.price} Tix`))}</span></button>`).join('') : ''}
              `;
              const pick = (fn: () => void) => (ev: MouseEvent) => {
                ev.preventDefault();
                reqSeq++;
                hideResults();
                inputEl.value = '';
                this.mobileMenuOpen = false;
                if (this.desktopSearchOpen) {
                  this.desktopSearchOpen = false;
                  this.cleanupDesktopSearchListeners();
                }
                inputEl.blur();
                fn();
              };
              resultsEl.querySelectorAll<HTMLButtonElement>('[data-gs-place]').forEach((b) => b.addEventListener('click', pick(() => this.navigate('game-detail', { placeId: b.dataset.gsPlace! }))));
              resultsEl.querySelectorAll<HTMLButtonElement>('[data-gs-user]').forEach((b) => b.addEventListener('click', pick(() => this.navigate('user-profile', { username: b.dataset.gsUser! }))));
              resultsEl.querySelectorAll<HTMLButtonElement>('[data-gs-item]').forEach((b) => b.addEventListener('click', pick(() => this.navigate('catalog-item', { itemKey: b.dataset.gsItem! }))));
            }
            activeIdx = -1;
            inputEl.removeAttribute('aria-activedescendant');
            resultsEl.classList.remove('hidden');
            inputEl.setAttribute('aria-expanded', 'true');
          } catch {
            if (mySeq === reqSeq) hideResults();
          }
        }, 180);
        boxTimer = scheduled;
        this.topbarSearchTimers.push(scheduled);
      });
      container?.addEventListener('focusout', (ev: FocusEvent) => {
        const next = ev.relatedTarget as Node | null;
        if (next && container.contains(next)) return;
        hideResults();
      });
      container?.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (resultsEl.classList.contains('hidden')) return;
        if (ev.key === 'Escape') {
          ev.preventDefault();
          hideResults();
          inputEl.focus();
          return;
        }
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          setActiveIdx(activeIdx < 0 ? 0 : activeIdx + 1);
          return;
        }
        if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          const opts = getOptions();
          setActiveIdx(activeIdx < 0 ? opts.length - 1 : activeIdx - 1);
          return;
        }
        if (ev.key === 'Enter' && document.activeElement === inputEl) {
          const opts = getOptions();
          const target = activeIdx >= 0 ? opts[activeIdx] : opts[0];
          if (target) {
            ev.preventDefault();
            target.click();
          }
        }
      });
    };
    bindSearchBox(
      this.topbarEl.querySelector('#nav-global-search') as HTMLInputElement | null,
      this.topbarEl.querySelector('#nav-search-results') as HTMLElement | null
    );
    bindSearchBox(
      this.topbarEl.querySelector('#nav-mobile-search') as HTMLInputElement | null,
      this.topbarEl.querySelector('#nav-mobile-search-results') as HTMLElement | null
    );
    const deskInput = this.topbarEl.querySelector('#nav-desktop-search') as HTMLInputElement | null;
    const deskResults = this.topbarEl.querySelector('#nav-desktop-search-results') as HTMLElement | null;
    bindSearchBox(deskInput, deskResults);
    deskInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.desktopSearchOpen) {
        if (deskResults && !deskResults.classList.contains('hidden')) return;
        this.desktopSearchOpen = false;
        this.cleanupDesktopSearchListeners();
        deskInput.blur();
        this.renderTopbar();
      }
    });
    if (this.desktopSearchOpen) {
      const onOutside = (ev: MouseEvent) => {
        const pop = this.topbarEl.querySelector('#nav-search-popover');
        const btn = this.topbarEl.querySelector('#nav-search-toggle');
        const t = ev.target as Node | null;
        if (t && (pop?.contains(t) || btn?.contains(t))) return;
        this.cleanupDesktopSearchListeners();
        if (this.desktopSearchOpen) {
          this.desktopSearchOpen = false;
          this.renderTopbar();
        }
      };
      this.desktopSearchOutsideHandler = onOutside;
      this.desktopSearchTimer = window.setTimeout(() => {
        this.desktopSearchTimer = 0;
        if (this.desktopSearchOutsideHandler === onOutside) {
          document.addEventListener('click', onOutside);
        }
      }, 0);
    }
    this.topbarEl.querySelector('#nav-conn-pill')?.addEventListener('click', () => this.openConnectionModal());
    this.topbarEl.querySelectorAll('.js-open-conn').forEach((b) => b.addEventListener('click', () => {
      this.mobileMenuOpen = false;
      this.renderTopbar();
      this.openConnectionModal();
    }));
    const togglePortalSound = () => {
      const next = !isPortalSoundMuted();
      setPortalSoundMuted(next);
      this.renderTopbar();
      this.showToast(next ? 'Portal UI sounds muted.' : 'Portal UI sounds enabled.', 'info');
    };
    this.topbarEl.querySelector('#nav-sound-toggle')?.addEventListener('click', togglePortalSound);
    this.topbarEl.querySelectorAll('.js-sound-toggle').forEach((b) => b.addEventListener('click', togglePortalSound));
    this.topbarEl.querySelectorAll('.js-switch-mode').forEach((b) => b.addEventListener('click', () => platformApi.openModeChooser()));
    this.topbarEl.querySelectorAll('.js-go-online').forEach((b) => b.addEventListener('click', async () => {
      await platformApi.chooseMode('online');
      this.renderTopbar();
      this.renderPage();
    }));
    const navHeadshot = this.topbarEl.querySelector('#nav-headshot') as HTMLElement | null;
    if (navHeadshot) {
      const openAv = () => this.navigate('avatar');
      navHeadshot.addEventListener('click', openAv);
      bindKeyActivate(navHeadshot, openAv);
    }
    const openMyProfile = () => {
      const targetUser = isOffline ? uname : user?.username;
      if (targetUser) {
        this.mobileMenuOpen = false;
        this.navigate('user-profile', { username: targetUser });
      }
    };
    this.topbarEl.querySelector('#nav-user-link')?.addEventListener('click', openMyProfile);
    this.topbarEl.querySelectorAll('.js-open-my-profile').forEach((b) => b.addEventListener('click', openMyProfile));
    this.topbarEl.querySelectorAll('.js-logout').forEach((b) => b.addEventListener('click', async () => {
      await platformApi.logout();
      this.showToast('Signed out — continuing in Guest Mode.');
    }));
    this.topbarEl.querySelector('#nav-auth-btn')?.addEventListener('click', () => this.openAuthModal());
    this.topbarEl.querySelectorAll('#nav-ntf-btn, .js-ntf').forEach((b) => b.addEventListener('click', () => this.openNotificationsModal()));
    this.topbarEl.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((b) => {
      b.addEventListener('click', () => { this.mobileMenuOpen = false; const p = b.dataset.nav as PortalPage; if (p === 'messages') this.messageComposeTo = ''; this.navigate(p); });
    });
    if (this.cancelTopbarAvatars) { this.cancelTopbarAvatars(); this.cancelTopbarAvatars = null; }
    if (!cachedHeadshot) {
      const specs = new Map<string, AvatarHydrationSpec>([
        ['nav-self', { cfg: selfAv, mode: 'bust', customPixels: selfPx, priority: 'high' }],
      ]);
      this.cancelTopbarAvatars = hydrateAvatarImagesLazy(this.topbarEl, specs);
    }
  }

  private studioExitConfirming = false;

  private hasUnsavedStudioChanges(): boolean {
    if (this.page !== 'studio') return false;
    const handle = this.activeStudioHandle as ({ hasUnsavedChanges?: () => boolean; studio?: { hasUnsavedChanges?: () => boolean } } | null);
    return Boolean(handle?.hasUnsavedChanges?.() || handle?.studio?.hasUnsavedChanges?.());
  }

  private commitNavigate(
    page: PortalPage,
    opts?: { placeId?: string; detailTab?: DetailTab; itemKey?: string; username?: string; studioPlace?: PublishedPlaceRecord }
  ): void {
    this.scrollPositions.set(this.lastSyncedHash || '#/home', window.scrollY || 0);
    this.teardownActiveView();
    this.page = page;
    if (opts?.placeId) { this.activePlaceId = opts.placeId; this.galleryIdx = 0; }
    if (opts?.detailTab) this.detailTab = opts.detailTab;
    if (opts?.itemKey) this.activeCatalogItemKey = opts.itemKey;
    if (opts?.username) this.activeProfileUsername = opts.username;
    if (opts?.studioPlace !== undefined) this.editingStudioPlace = opts.studioPlace;

    // Keep clean hash URL
    const hash =
      page === 'game-detail' ? `#/game/${encodeURIComponent(this.activePlaceId)}`
      : page === 'catalog-item' ? `#/catalog/${encodeURIComponent(this.activeCatalogItemKey)}`
      : page === 'user-profile' ? `#/user/${encodeURIComponent(this.activeProfileUsername)}`
      : page === 'messages' && this.messageComposeTo ? `#/messages?to=${encodeURIComponent(this.messageComposeTo)}`
      : `#/${page}`;
    if (window.location.hash !== hash) {
      history.pushState(null, '', hash);
    }
    this.lastSyncedHash = hash;

    this.renderTopbar();
    this.renderPage();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }

  public navigate(
    page: PortalPage,
    opts?: { placeId?: string; detailTab?: DetailTab; itemKey?: string; username?: string; studioPlace?: PublishedPlaceRecord }
  ): void {
    if (page !== 'studio' && this.hasUnsavedStudioChanges()) {
      if (this.studioExitConfirming) return;
      this.studioExitConfirming = true;
      void rbConfirm(
        'Unsaved Studio Changes',
        'You have unsaved changes in Roadblocks Studio. Leave without saving?',
        'Leave Studio',
        true
      ).then((ok) => {
        this.studioExitConfirming = false;
        if (ok) this.commitNavigate(page, opts);
      });
      return;
    }
    this.commitNavigate(page, opts);
  }

  private handleHistoryNavigation(): void {
    if (this.activeClient) return;
    const currentHash = window.location.hash;
    if (currentHash === this.lastSyncedHash) return;
    if (this.hasUnsavedStudioChanges() && !currentHash.startsWith('#/studio')) {
      if (this.studioExitConfirming) {
        history.forward();
        return;
      }
      this.studioExitConfirming = true;
      void rbConfirm(
        'Unsaved Studio Changes',
        'You have unsaved changes in Roadblocks Studio. Leave without saving?',
        'Leave Studio',
        true
      ).then((ok) => {
        this.studioExitConfirming = false;
        if (!ok) {
          history.forward();
          return;
        }
        this.applyHistoryNavigation(currentHash);
      });
      return;
    }
    this.applyHistoryNavigation(currentHash);
  }

  private applyHistoryNavigation(currentHash: string): void {
    this.scrollPositions.set(this.lastSyncedHash || '#/home', window.scrollY || 0);
    this.lastSyncedHash = currentHash;
    this.teardownActiveView();
    this.parseHashRoute();
    this.renderTopbar();
    this.renderPage();
    const savedY = this.scrollPositions.get(currentHash || '#/home') ?? 0;
    const restoreScroll = () => window.scrollTo({ top: savedY, behavior: 'instant' as ScrollBehavior });
    if (savedY > 0 && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(restoreScroll);
    } else {
      restoreScroll();
    }
  }

  private teardownActiveView(keepModal = false, keepLaunchSeq = false): void {
    this.renderSeq++;
    if (!keepLaunchSeq) this.launchSeq++;
    this.thumbHydrateSeq++;
    if (!keepModal) this.clearModal(true);
    this.cleanupDesktopSearchListeners();
    window.clearTimeout(this.gamesSearchTimer);
    if (this.cancelPageAvatars) {
      this.cancelPageAvatars();
      this.cancelPageAvatars = null;
    }
    if (this.cancelAvatarTabHydrate) {
      this.cancelAvatarTabHydrate();
      this.cancelAvatarTabHydrate = null;
    }
    if (this.activeCleanup) {
      this.activeCleanup();
      this.activeCleanup = null;
    }
    this.activeStudioHandle = null;
  }

  private renderPage(): void {
    const routeKey = `${this.page}:${this.activePlaceId}:${this.activeProfileUsername}:${this.activeCatalogItemKey}:${this.messageComposeTo}`;
    const isRouteChange = routeKey !== this.lastRouteKey;
    this.teardownActiveView(!isRouteChange, !isRouteChange);
    this.lastRouteKey = routeKey;
    const seq = ++this.renderSeq;
    const isStale = () => seq !== this.renderSeq;

    const runAsyncView = (label: string, fn: () => Promise<void>) => {
      if (isRouteChange) {
        this.mainEl.innerHTML = `
          <div class="rbx-panel p-6 space-y-3">
            <div class="h-5 w-48 rounded rbx-shimmer"></div>
            <div class="h-24 w-full rounded rbx-shimmer"></div>
            <div class="text-xs text-rb-text-3">Loading ${esc(label)}...</div>
          </div>
        `;
      }
      fn().catch((err) => {
        if (isStale()) return;
        this.mainEl.innerHTML = `
          <div class="rbx-panel p-6 text-center space-y-3">
            <div class="text-sm font-bold text-[#b91c1c]">Failed to load ${esc(label)}</div>
            <p class="text-xs text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
            <button id="async-retry-btn" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
          </div>
        `;
        this.mainEl.querySelector('#async-retry-btn')?.addEventListener('click', () => this.renderPage());
      });
    };

    (this.root.querySelector('#portal-shell') as HTMLElement).dataset.page = this.page;
    if (this.page === 'home') this.renderHomePage();
    else if (this.page === 'games') this.renderGamesCatalogPage();
    else if (this.page === 'game-detail') this.renderGameDetailPage();
    else if (this.page === 'catalog') {
      runAsyncView('Catalog', async () => {
        const { renderCatalogBrowseView } = await import('./catalogViews');
        if (isStale()) return;
        const h = renderCatalogBrowseView(this.mainEl, this.catalogFilter, () => this.renderPage(), this.catalogCallbacks());
        this.activeCleanup = () => h.dispose();
      });
    } else if (this.page === 'catalog-item') {
      runAsyncView('Catalog Item', async () => {
        const { mountCatalogItemDetailView } = await import('./catalogViews');
        if (isStale()) return;
        const h = mountCatalogItemDetailView(this.mainEl, this.activeCatalogItemKey, this.catalogCallbacks());
        this.activeCleanup = () => h.dispose();
      });
    } else if (this.page === 'create') {
      runAsyncView('Create Hub', async () => {
        const { renderCreateHubView } = await import('./studioViews');
        if (isStale()) return;
        renderCreateHubView(this.mainEl, this.studioCallbacks());
      });
    } else if (this.page === 'studio') {
      runAsyncView('Roadblocks Studio', async () => {
        const { mountBloxStudioView } = await import('./studioViews');
        if (isStale()) return;
        const h = mountBloxStudioView(this.mainEl, this.editingStudioPlace, this.studioCallbacks());
        this.activeStudioHandle = h;
        this.activeCleanup = () => h.dispose();
      });
    } else if (this.page === 'tshirt-maker') {
      runAsyncView('T-Shirt Designer', async () => {
        const { mountTShirtMakerView } = await import('./studioViews');
        if (isStale()) return;
        const h = mountTShirtMakerView(this.mainEl, this.studioCallbacks());
        this.activeCleanup = () => h.dispose();
      });
    } else if (this.page === 'people') {
      runAsyncView('People & Friends', async () => {
        const { renderPeopleDirectoryView } = await import('./socialViews');
        if (isStale()) return;
        const cleanup: unknown = await renderPeopleDirectoryView(this.mainEl, '', this.socialCallbacks(), isStale);
        if (typeof cleanup === 'function') {
          if (isStale()) (cleanup as () => void)();
          else this.activeCleanup = cleanup as () => void;
        }
      });
    } else if (this.page === 'user-profile') {
      runAsyncView('Player Profile', async () => {
        const { renderUserProfileView } = await import('./socialViews');
        if (isStale()) return;
        const cleanup: unknown = await renderUserProfileView(this.mainEl, this.activeProfileUsername, this.socialCallbacks(), isStale);
        if (typeof cleanup === 'function') {
          if (isStale()) (cleanup as () => void)();
          else this.activeCleanup = cleanup as () => void;
        }
      });
    } else if (this.page === 'messages') {
      runAsyncView('Messages', () => renderMessagesView(this.mainEl, this.messageComposeTo, this.platformCallbacks(), isStale));
    } else if (this.page === 'trades') {
      runAsyncView('Limited Trades', async () => {
        const { renderTradesPageView } = await import('./tradeViews');
        if (isStale()) return;
        const cleanup: unknown = await renderTradesPageView(this.mainEl, {
          onOpenItem: (itemKey) => this.navigate('catalog-item', { itemKey }),
          onOpenUser: (username) => this.navigate('user-profile', { username }),
          onToast: (m) => this.showToast(m),
          onChanged: () => this.renderTopbar(),
          onRequireAuth: () => this.openAuthModal(),
          onGoOnline: () => {
            void platformApi.chooseMode('online').then(() => {
              this.renderTopbar();
              this.renderPage();
            });
          },
          onCounterTrade: (toUsername, onCreated, prefill) => {
            this.openTradeModal(toUsername, () => {
              this.renderTopbar();
              if (onCreated) onCreated();
            }, prefill);
          },
        }, isStale);
        if (typeof cleanup === 'function') {
          if (isStale()) (cleanup as () => void)();
          else this.activeCleanup = cleanup as () => void;
        }
      });
    } else if (this.page === 'leaderboards') {
      runAsyncView('Global Leaderboards', async () => {
        const cleanup: unknown = await renderLeaderboardsView(this.mainEl, this.platformCallbacks(), isStale);
        if (typeof cleanup === 'function') {
          if (isStale()) (cleanup as () => void)();
          else this.activeCleanup = cleanup as () => void;
        }
      });
    } else if (this.page === 'avatar') {
      this.renderAvatarPage();
    } else {
      this.renderGlobalServersPage();
    }
  }

  private catalogCallbacks() {
    return {
      onOpenItem: (itemKey: string) => this.navigate('catalog-item', { itemKey }),
      onOpenUser: (username: string) => this.navigate('user-profile', { username }),
      onOpenTShirtMaker: () => this.navigate('tshirt-maker'),
      onToast: (m: string) => this.showToast(m),
      onRequireAuth: () => this.openAuthModal(),
      onBackToCatalog: () => this.navigate('catalog'),
    };
  }

  private studioCallbacks() {
    return {
      onOpenStudio: (place?: PublishedPlaceRecord) => this.navigate('studio', { studioPlace: place }),
      onOpenTShirtMaker: () => this.navigate('tshirt-maker'),
      onOpenPlaceDetail: (placeId: string) => this.navigate('game-detail', { placeId, detailTab: 'about' }),
      onOpenCatalogItem: (itemKey: string) => this.navigate('catalog-item', { itemKey }),
      onTestPlay: (draft: PublishedPlaceRecord) => {
        this.editingStudioPlace = draft;
        this.launchGame({ placeId: draft.id, mode: 'solo', botCount: 3, customPlace: draft, isStudioTest: true });
      },
      onToast: (m: string) => this.showToast(m),
      onRequireAuth: () => this.openAuthModal(),
    };
  }

  private platformCallbacks() {
    return {
      onOpenUser: (username: string) => this.navigate('user-profile', { username }),
      onOpenPlace: (placeId: string) => this.navigate('game-detail', { placeId, detailTab: 'about' }),
      onToast: (m: string) => this.showToast(m),
      onRequireAuth: () => this.openAuthModal(),
      onGoOnline: () => {
        void platformApi.chooseMode('online').then(() => {
          this.renderTopbar();
          this.renderPage();
        });
      },
      onRefreshTopbar: () => this.renderTopbar(),
    };
  }

  private openTradeModal(
    toUsername: string,
    onCreated: () => void,
    prefill?: { offerInstanceIds?: string[]; requestInstanceIds?: string[]; offerBux?: number; requestBux?: number }
  ): void {
    this.clearModal();
    const modalGen = ++this.modalSeq;
    void import('./tradeViews').then(({ openTradeComposerModal }) => {
      if (modalGen !== this.modalSeq) return;
      return openTradeComposerModal(this.modalHostEl, toUsername, {
        onCreated,
        onToast: (m) => this.showToast(m),
      }, () => modalGen !== this.modalSeq, prefill);
    }).then((cleanup) => {
      if (!cleanup) return;
      if (modalGen !== this.modalSeq) { cleanup(); return; }
      this.activeModalCleanup = cleanup;
    });
  }

  private socialCallbacks() {
    return {
      onOpenMessages: (toUsername: string) => {
        this.messageComposeTo = toUsername;
        this.navigate('messages');
      },
      onOpenTrade: (toUsername: string) => {
        this.clearModal();
        const modalGen = ++this.modalSeq;
        return import('./tradeViews').then(({ openTradeComposerModal }) => {
          if (modalGen !== this.modalSeq) return;
          return openTradeComposerModal(this.modalHostEl, toUsername, {
            onCreated: () => this.navigate('trades'),
            onToast: (m) => this.showToast(m),
          }, () => modalGen !== this.modalSeq);
        }).then((cleanup) => {
          if (!cleanup) return;
          if (modalGen !== this.modalSeq) {
            cleanup();
            return;
          }
          this.activeModalCleanup = cleanup;
        });
      },
      onOpenUser: (username: string) => this.navigate('user-profile', { username }),
      onOpenPlace: (placeId: string) => this.navigate('game-detail', { placeId }),
      onOpenCatalogItem: (itemKey: string) => this.navigate('catalog-item', { itemKey }),
      onJoinWsRoom: async (placeId: string, roomId: string) => {
        const myLaunch = ++this.launchSeq;
        const startPage = this.page;
        try {
          const comm = PLACE_BY_ID[placeId as PlaceId] ? null : await platformApi.fetchPlaceFull(placeId);
          if (myLaunch !== this.launchSeq || this.page !== startPage) return;
          this.launchGame({ placeId, mode: 'ws-join', wsServerId: roomId, customPlace: comm || undefined });
        } catch (err) {
          if (myLaunch !== this.launchSeq) return;
          this.showToast((err as Error).message || 'Failed to join room.', 'error');
        }
      },
      onToast: (m: string) => this.showToast(m),
      onRequireAuth: () => this.openAuthModal(),
      onGoOnline: () => {
        void platformApi.chooseMode('online').then(() => {
          this.renderTopbar();
          this.renderPage();
        });
      },
      onRefresh: () => { this.renderTopbar(); this.renderPage(); },
    };
  }

  // ==================== HELPER: UNIFIED LIVE SERVERS ====================
  private getUnifiedServers(placeId?: string): Array<{
    serverId: string;
    placeId: string;
    serverName: string;
    hostName: string;
    transport: 'online' | 'lan' | 'local-tab';
    maxPlayers: number;
    players: Array<{ name: string; avatar: AvatarConfig; customTShirtPixels?: number[] | null }>;
    pingMs: number | null;
    roomCode?: string;
    rawLocal?: DiscoveredServer;
  }> {
    const out: Array<{
      serverId: string;
      placeId: string;
      serverName: string;
      hostName: string;
      transport: 'online' | 'lan' | 'local-tab';
      maxPlayers: number;
      players: Array<{ name: string; avatar: AvatarConfig; customTShirtPixels?: number[] | null }>;
      pingMs: number | null;
      roomCode?: string;
      rawLocal?: DiscoveredServer;
    }> = [];

    if (platformApi.isOnlineMode()) for (const ws of platformApi.wsServers) {
      if (placeId && ws.placeId !== placeId) continue;
      const measured = (ws as { pingMs?: number }).pingMs;
      out.push({
        serverId: ws.serverId,
        placeId: ws.placeId,
        serverName: ws.serverName,
        hostName: ws.hostName,
        transport: 'online',
        maxPlayers: ws.maxPlayers,
        players: ws.players,
        pingMs: typeof measured === 'number' && Number.isFinite(measured) && measured > 0 ? Math.round(measured) : null,
      });
    }
    for (const loc of this.discovery.getAllServers()) {
      if (placeId && loc.placeId !== placeId) continue;
      out.push({
        serverId: loc.serverId,
        placeId: loc.placeId,
        serverName: loc.serverName,
        hostName: loc.hostName,
        transport: loc.transport === 'lan' ? 'lan' : 'local-tab',
        maxPlayers: loc.maxPlayers,
        players: loc.players,
        pingMs: loc.pingMs,
        roomCode: loc.roomCode,
        rawLocal: loc,
      });
    }
    return out;
  }

  private getActivePlayersCount(placeId: string): number {
    return this.getUnifiedServers(placeId).reduce((sum, s) => sum + s.players.length, 0);
  }

  // ==================== 1. HOME PAGE ====================
  private renderHomePage(): void {
    const user = platformApi.currentUser;
    const uname = platformApi.getActiveUsername();
    const homeSpecs = new Map<string, AvatarHydrationSpec>();
    const homeSelfAv = platformApi.getActiveAvatar();
    const homeSelfPx = platformApi.getActiveCustomTShirtPixels();
    const cachedHomePortrait = getCachedAvatarPortraitSync(homeSelfAv, 'full', homeSelfPx);
    if (!cachedHomePortrait) {
      homeSpecs.set('home-self', { cfg: homeSelfAv, mode: 'full', customPixels: homeSelfPx, priority: 'high' });
    }
    const portrait = cachedHomePortrait || AVATAR_PLACEHOLDER_SVG;
    const stats = user ? user.stats : store.get().stats;
    const badgesMap = user ? user.badges : store.get().badges;
    const unlockedBadges = Object.values(badgesMap).filter(Boolean).length;
    this.consumeDailyStipendBanner();
    const friends = platformApi.friendsData.friends;
    const liveServers = this.getUnifiedServers();
    const isOffline = platformApi.isOfflineMode();
    const quests = platformApi.getActiveDailyQuests();
    const streak = platformApi.getActiveLoginStreak();
    const allCommPlaces = platformApi.getVisibleCommunityPlaces();
    const commPlaces = allCommPlaces.slice(0, 3);

    type ResolvedHomePlace = { kind: 'official'; place: PlaceDef } | { kind: 'community'; place: PublishedPlaceSummary };
    const resolveHomePlace = (id: string): ResolvedHomePlace | null => {
      const off = PLACE_BY_ID[id as PlaceId];
      if (off) return { kind: 'official', place: off };
      const comm = allCommPlaces.find((p) => p.id === id);
      if (comm) return { kind: 'community', place: comm };
      return null;
    };
    const recentIds = Array.isArray(stats.recentlyPlayed) ? stats.recentlyPlayed : [];
    const recentPlaces: ResolvedHomePlace[] = [];
    const seenRecent = new Set<string>();
    for (const id of recentIds) {
      if (seenRecent.has(id)) continue;
      const resolved = resolveHomePlace(id);
      if (resolved) {
        seenRecent.add(id);
        recentPlaces.push(resolved);
        if (recentPlaces.length >= 4) break;
      }
    }
    const continuePlaces: ResolvedHomePlace[] = recentPlaces.length > 0
      ? recentPlaces
      : (['crossroads', 'doomspire', 'sfoth'] as const).map((id) => ({ kind: 'official' as const, place: PLACE_BY_ID[id] }));
    const quickPlayId = recentPlaces[0]?.place.id || 'crossroads';
    const quickPlayTitle = recentPlaces[0]?.place.title || PLACE_BY_ID.crossroads.title;

    const activeFavIds = user ? user.favorites : store.get().favorites;
    const favoritePlaces: ResolvedHomePlace[] = [];
    const seenFav = new Set<string>();
    for (const id of activeFavIds || []) {
      if (seenFav.has(id)) continue;
      const resolved = resolveHomePlace(id);
      if (resolved) {
        seenFav.add(id);
        favoritePlaces.push(resolved);
        if (favoritePlaces.length >= 4) break;
      }
    }

    this.mainEl.innerHTML = `
      <div class="space-y-5">

        <!-- Greeting Header + My Feed -->
        <section class="rbx-panel p-4 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div class="lg:col-span-7 flex flex-col sm:flex-row items-center gap-4">
            <div class="w-28 h-28 rounded border border-[#b6bec9] bg-gradient-to-b from-[#98c8f2] to-[#d9ebfa] overflow-hidden shrink-0 cursor-pointer" id="home-avatar-box" role="button" tabindex="0">
              <img ${cachedHomePortrait ? '' : 'data-avatar-key="home-self"'} src="${portrait}" alt="${esc(uname)}" class="w-full h-full object-cover" />
            </div>
            <div class="flex-1 min-w-0 text-center sm:text-left">
              <h1 class="text-2xl font-bold text-[#16202c]">${esc(uname)}</h1>
              <div class="text-xs text-[#4b5a6b] mt-0.5">${isOffline ? 'Offline Sandbox · Local Mode' : 'Roadblocks Home'}</div>
              <div class="mt-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-start">
                <button id="home-play-xr" type="button" class="rbx-btn-play px-4 py-1.5 rounded text-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap col-span-2">${uiIcon('play', 'w-3.5 h-3.5 shrink-0')}<span>Play ${esc(quickPlayTitle)}${isOffline ? ' (Bots)' : ''}</span></button>
                <button id="home-open-studio" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Open Studio 3D</button>
                <button id="home-open-cat" type="button" class="rbx-btn-grey px-3 py-1.5 rounded text-xs">Shop Catalog</button>
              </div>
            </div>
          </div>

          <div class="lg:col-span-5 grid ${isOffline ? 'grid-cols-3' : 'grid-cols-4'} gap-2">
            <div class="rbx-subpanel p-2 text-center"><div class="text-base font-bold text-rb-blue-dark tabular-nums">${stats.totalWins}</div><div class="text-rb-sm font-bold text-[#5a6778]">Wins</div></div>
            <div class="rbx-subpanel p-2 text-center"><div class="text-base font-bold text-[#c4281c] tabular-nums">${stats.totalKos}</div><div class="text-rb-sm font-bold text-[#5a6778]">KOs</div></div>
            <div class="rbx-subpanel p-2 text-center"><div class="text-base font-bold text-rb-warning tabular-nums">${unlockedBadges}/${ALL_BADGES.length}</div><div class="text-rb-sm font-bold text-[#5a6778]">Badges</div></div>
            ${isOffline ? '' : `<div class="rbx-subpanel p-2 text-center"><div class="text-base font-bold text-rb-success tabular-nums">${friends.length}</div><div class="text-rb-sm font-bold text-[#5a6778]">Friends</div></div>`}
          </div>
        </section>

        ${!isOffline ? `<section class="rbx-panel overflow-hidden">
          <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
            <span>Friends (${friends.length})</span>
            <button id="home-see-people" type="button" class="text-xs text-rb-blue hover:underline cursor-pointer">Find People &raquo;</button>
          </div>
          <div class="p-3.5 flex gap-3 overflow-x-auto">
            ${friends.length === 0
              ? `<div class="text-xs text-rb-text-3">${user ? 'No friends added yet — visit the People tab to connect with players.' : 'Sign in to add Friends and Follow them directly into live servers!'}</div>`
              : friends.map((f, fIdx) => {
                  const fKey = `home-friend-${fIdx}`;
                  const fCached = getCachedAvatarPortraitSync(f.avatar, 'bust', f.customTShirtPixels);
                  if (!fCached) homeSpecs.set(fKey, { cfg: f.avatar, mode: 'bust', customPixels: f.customTShirtPixels });
                  return `
                  <div class="rbx-subpanel p-2.5 w-36 shrink-0 flex flex-col items-center text-center gap-1 hover:border-rb-blue">
                    <button type="button" data-open-user="${esc(f.username)}" class="w-full flex flex-col items-center text-center gap-1 cursor-pointer">
                      <img ${fCached ? '' : `data-avatar-key="${fKey}"`} src="${fCached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-12 h-12 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb]" />
                      <div class="text-xs font-bold text-[#143d70] truncate w-full">${esc(f.username)}</div>
                    </button>
                    ${f.presence.status === 'playing' && f.presence.roomId
                      ? `<button data-follow-room="${esc(f.presence.roomId)}" data-follow-place="${esc(f.presence.placeId || 'crossroads')}" type="button" class="rbx-btn-play w-full py-0.5 rounded text-rb-sm">Join ${esc(f.presence.placeTitle || 'Game')}</button>`
                      : `<span class="text-rb-sm font-bold ${f.presence.status === 'online' ? 'text-rb-blue' : 'text-rb-text-3'}">${f.presence.status === 'online' ? 'Online' : 'Offline'}</span>`
                    }
                  </div>
                `;
                }).join('')
            }
          </div>
        </section>` : ''}

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <!-- Left 8 Cols: Continue Playing + Favorites + Official + Community Places -->
          <div class="lg:col-span-8 space-y-5">
            <section class="rbx-panel overflow-hidden">
              <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
                <span>Continue Playing</span>
                <button data-goto-games type="button" class="text-xs text-rb-blue hover:underline cursor-pointer whitespace-nowrap">Browse All &raquo;</button>
              </div>
              <div class="p-3.5 grid grid-cols-1 sm:grid-cols-2 ${continuePlaces.length >= 4 ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-3">
                ${continuePlaces.map((item) => item.kind === 'official' ? this.renderOfficialCardHtml(item.place, true) : this.renderCommunityCardHtml(item.place, true)).join('')}
              </div>
            </section>

            ${favoritePlaces.length > 0 ? `<section class="rbx-panel overflow-hidden">
              <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
                <span>Favorite Places</span>
                <button id="home-see-favorites" type="button" class="text-xs text-rb-blue hover:underline cursor-pointer whitespace-nowrap">See All &raquo;</button>
              </div>
              <div class="p-3.5 grid grid-cols-1 sm:grid-cols-2 ${favoritePlaces.length >= 4 ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-3">
                ${favoritePlaces.map((item) => item.kind === 'official' ? this.renderOfficialCardHtml(item.place, true) : this.renderCommunityCardHtml(item.place, true)).join('')}
              </div>
            </section>` : ''}

            <section class="rbx-panel overflow-hidden">
              <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
                <span>Official Places by Roadblocks</span>
                <button data-goto-games type="button" class="text-xs text-rb-blue hover:underline cursor-pointer whitespace-nowrap">Browse All &raquo;</button>
              </div>
              <div class="p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                ${[PLACE_BY_ID.doomspire, PLACE_BY_ID.crossroads, PLACE_BY_ID.sfoth].map((p) => this.renderOfficialCardHtml(p, true)).join('')}
              </div>
            </section>

            <section class="rbx-panel overflow-hidden">
              <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
                <span>${isOffline ? "My Offline Studio Places" : "Community Places"}</span>
                <button id="home-build-btn" type="button" class="text-xs text-rb-blue hover:underline cursor-pointer whitespace-nowrap">+ Build Your Own</button>
              </div>
              <div class="p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                ${commPlaces.length === 0
                  ? `<div class="col-span-full rbx-subpanel p-4 text-center text-xs text-rb-text-3">No Places published here yet — open <strong>Create → Roadblocks Studio</strong> to build one.</div>`
                  : commPlaces.map((p) => this.renderCommunityCardHtml(p, true)).join('')
                }
              </div>
            </section>
          </div>

          <!-- Right 4 Cols: My Feed + Live Online Servers -->
          <div class="lg:col-span-4 space-y-5">
            ${!isOffline ? `<section class="rbx-panel overflow-hidden">
              <div class="rbx-panel-header px-4 py-2 text-sm">Activity Feed</div>
              <div class="p-3 space-y-2.5">
                <form id="home-feed-form" class="flex gap-1.5">
                  <input id="home-feed-in" type="text" aria-label="Share an activity update" maxlength="160" placeholder="What are you building or playing?"
                    class="flex-1 rb-input px-2 py-1 text-xs" />
                  <button type="submit" class="rbx-btn-blue px-2.5 py-1 rounded text-xs">Share</button>
                </form>
                <div class="space-y-2 max-h-52 overflow-y-auto">
                  ${platformApi.feed.length === 0
                    ? `<div class="rbx-subpanel p-3 text-center text-xs text-rb-text-3">No activity posts yet.</div>`
                    : platformApi.feed.slice(0, 6).map((post, pIdx) => {
                        const pKey = `home-feed-${pIdx}`;
                        const pCached = getCachedAvatarPortraitSync(post.avatar, 'bust');
                        if (!pCached) homeSpecs.set(pKey, { cfg: post.avatar, mode: 'bust' });
                        return `
                        <div class="rbx-subpanel p-2 flex items-start gap-2 text-xs">
                          <img ${pCached ? '' : `data-avatar-key="${pKey}"`} src="${pCached || AVATAR_PLACEHOLDER_SVG}" alt="" tabindex="-1" aria-hidden="true" class="w-8 h-8 rounded-xs border border-[#b6bec9] bg-[#9ec5eb] shrink-0 cursor-pointer" data-open-user="${esc(post.username)}" />
                          <div class="min-w-0 flex-1">
                            <button data-open-user="${esc(post.username)}" type="button" class="font-bold text-rb-blue hover:underline cursor-pointer">${esc(post.username)}</button>
                            <p class="text-[11px] text-[#243040] break-words">${esc(post.text)}</p>
                          </div>
                        </div>
                      `;
                      }).join('')
                  }
                </div>
              </div>
            </section>` : `<section class="rbx-panel overflow-hidden border-[#f59e0b]">
              <div class="rbx-panel-header px-4 py-2 text-sm text-[#92400e]">Offline Sandbox Mode</div>
              <div class="p-3.5 text-xs text-[#334155] space-y-2">
                <p>You are running locally with isolated storage. Build up to <strong>60,000 bricks</strong> with visual block scripts, play with AI Bots, or host LAN/Tab games.</p>
                <button id="home-go-online" type="button" class="rbx-btn-blue w-full py-1.5 rounded text-xs">Switch to Roadblocks Online</button>
              </div>
            </section>`}

            <section class="rbx-panel overflow-hidden">
              <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
                <span>${isOffline ? "Local Tab & LAN Servers" : "Live Servers Right Now"}</span>
                <span class="text-xs font-bold text-rb-success">${liveServers.length} Active</span>
              </div>
              <div class="p-3 space-y-2">
                ${liveServers.length === 0
                  ? `<div class="rbx-subpanel p-3 text-center text-xs text-rb-text-3">No live rooms active right now. Click <strong>Play</strong> on any Place to spin up a live server!</div>`
                  : liveServers.slice(0, 4).map((s) => `
                      <div class="rbx-subpanel p-2 flex items-center justify-between gap-2 text-xs">
                        <div class="min-w-0">
                          <div class="font-bold text-rb-blue-dark truncate">${esc(s.serverName)}</div>
                          <div class="text-[11px] text-rb-text-3">${s.players.length}/${s.maxPlayers} · ${s.transport === 'online' ? 'Online' : s.transport === 'lan' ? 'LAN' : 'Local Tab'}</div>
                        </div>
                        ${s.players.length >= s.maxPlayers
                          ? `<button type="button" disabled class="rbx-btn-grey opacity-60 cursor-not-allowed px-3 py-1 rounded text-xs">Full</button>`
                          : `<button data-join-unified="${esc(s.serverId)}" type="button" class="rbx-btn-play px-3 py-1 rounded text-xs">Join</button>`}
                      </div>
                    `).join('')
                }
              </div>
            </section>

            ${renderDailyQuestsCardHtml(quests, streak, isOffline)}
          </div>
        </div>
      </div>
    `;

    const homeAvatarBox = this.mainEl.querySelector('#home-avatar-box') as HTMLElement | null;
    if (homeAvatarBox) {
      const openAv = () => this.navigate('avatar');
      homeAvatarBox.addEventListener('click', openAv);
      bindKeyActivate(homeAvatarBox, openAv);
    }
    const homeRenderSeq = this.renderSeq;
    wireDailyQuestsCard(
      this.mainEl,
      () => {
        if (!isOffline && !user) { this.openAuthModal(); return; }
        this.clearModal();
        this.activeModalCleanup = openTradeCurrencyModal(this.modalHostEl, () => {
          this.renderTopbar();
          if (this.page === 'home' && homeRenderSeq === this.renderSeq) this.renderHomePage();
        }, (m) => this.showToast(m));
      },
      () => {
        this.renderTopbar();
        if (this.page === 'home' && homeRenderSeq === this.renderSeq) this.renderHomePage();
      },
      (m) => this.showToast(m)
    );
    this.mainEl.querySelector('#home-play-xr')?.addEventListener('click', () => this.playBestServer(quickPlayId));
    this.mainEl.querySelector('#home-open-studio')?.addEventListener('click', () => this.navigate('studio', { studioPlace: undefined }));
    this.mainEl.querySelector('#home-open-cat')?.addEventListener('click', () => this.navigate('catalog'));
    this.mainEl.querySelector('#home-go-online')?.addEventListener('click', () => platformApi.chooseMode('online'));
    this.mainEl.querySelector('#home-see-people')?.addEventListener('click', () => this.navigate('people'));
    this.mainEl.querySelector('#home-see-favorites')?.addEventListener('click', () => {
      this.gamesSourceTab = 'favorites';
      this.navigate('games');
    });
    this.mainEl.querySelector('#home-build-btn')?.addEventListener('click', () => this.navigate('studio', { studioPlace: undefined }));
    this.mainEl.querySelectorAll('[data-goto-games]').forEach((b) => b.addEventListener('click', () => this.navigate('games')));

    const feedForm = this.mainEl.querySelector<HTMLFormElement>('#home-feed-form');
    feedForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!platformApi.isOnline() || !platformApi.currentUser) { this.openAuthModal(); return; }
      const inp = this.mainEl.querySelector('#home-feed-in') as HTMLInputElement;
      if (!inp.value.trim()) return;
      const submitBtn = feedForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn?.disabled) return;
      const origLabel = submitBtn?.textContent || 'Share';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Posting...';
      }
      const mySeq = this.renderSeq;
      try {
        await platformApi.postFeed(inp.value);
        if (this.page !== 'home' || mySeq !== this.renderSeq) return;
        inp.value = '';
        this.renderHomePage();
      } catch (err) {
        this.showToast((err as Error).message || 'Failed to share activity post.');
      } finally {
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = origLabel;
        }
      }
    });

    this.mainEl.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
      const open = (e: Event) => {
        if ((e.target as HTMLElement).closest('button[data-follow-room]')) return;
        this.navigate('user-profile', { username: el.dataset.openUser! });
      };
      el.addEventListener('click', open);
      if (el.tagName !== 'BUTTON' && el.getAttribute('aria-hidden') !== 'true' && el.tabIndex >= 0) bindKeyActivate(el, open);
    });
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-follow-room]').forEach((b) => {
      b.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (b.disabled) return;
        const origLabel = b.textContent || 'Join';
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        b.textContent = 'Joining...';
        const myLaunch = ++this.launchSeq;
        const startPage = this.page;
        try {
          const pid = b.dataset.followPlace!;
          const comm = PLACE_BY_ID[pid as PlaceId] ? null : await platformApi.fetchPlaceFull(pid);
          if (myLaunch !== this.launchSeq || this.page !== startPage) return;
          this.launchGame({ placeId: pid, mode: 'ws-join', wsServerId: b.dataset.followRoom!, customPlace: comm || undefined });
        } catch (err) {
          if (myLaunch !== this.launchSeq) return;
          this.showToast((err as Error).message || 'Failed to join friend.', 'error');
        } finally {
          if (b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
            b.textContent = origLabel;
          }
        }
      });
    });
    this.wireGameCards(this.mainEl);
    this.wireUnifiedJoinButtons(this.mainEl);
    this.hydrateVisibleThumbnails(this.mainEl);
    if (homeSpecs.size > 0) {
      this.cancelPageAvatars = hydrateAvatarImagesLazy(this.mainEl, homeSpecs);
    }
  }

  // ==================== 2. GAMES CATALOG (OFFICIAL + COMMUNITY) ====================
  private renderGamesCatalogPage(): void {
    const genres: Array<'All' | PlaceGenre> = ['All', 'Social', 'Obby', 'Fighting', 'Destruction', 'Survival'];
    const visibleComm = platformApi.getVisibleCommunityPlaces();
    const isOffline = platformApi.isOfflineMode();
    const activeFavIds = isOffline ? store.get().favorites : (platformApi.currentUser?.favorites || []);
    const favCount = PLACES.filter((p) => activeFavIds.includes(p.id)).length + visibleComm.filter((p) => activeFavIds.includes(p.id)).length;
    const mineCount = isOffline
      ? visibleComm.length
      : visibleComm.filter((p) => !!platformApi.currentUser && p.creatorId === platformApi.currentUser.id).length;

    this.mainEl.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h1 class="text-xl font-bold text-[#16202c]">Games Catalog</h1>
            <p class="text-xs text-rb-text-3">Explore official Places by Roadblocks and user-built Studio Places.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <input id="cat-search" type="search" aria-label="Search Places or Creators" value="${esc(this.searchQuery)}" placeholder="Search Places or Creators..."
              class="rb-input px-3 py-1.5 text-xs w-52" />
            <select id="cat-sort" aria-label="Sort games" class="rb-input px-2.5 py-1.5 text-xs font-bold">
              <option value="popular" ${this.sortBy === 'popular' ? 'selected' : ''}>Popular</option>
              <option value="active" ${this.sortBy === 'active' ? 'selected' : ''}>Most Active</option>
              <option value="rated" ${this.sortBy === 'rated' ? 'selected' : ''}>Top Rated</option>
              <option value="newest" ${this.sortBy === 'newest' ? 'selected' : ''}>Newest</option>
            </select>
            <button id="cat-create-btn" type="button" class="rbx-btn-blue px-3 py-1.5 rounded text-xs">+ Create Place</button>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="rbx-tab-strip" role="tablist" aria-label="Game sources">
            ${([
              ['all', 'All Places'],
              ['official', `Official Places (${PLACES.length})`],
              ['community', `${isOffline ? 'Offline Studio Places' : 'Community Places'} (${visibleComm.length})`],
              ['favorites', `Favorites (${favCount})`],
              ['mine', `My Places (${mineCount})`],
            ] as const).map(([id, lbl]) => `
              <button data-gsource="${id}" type="button" role="tab" aria-selected="${this.gamesSourceTab === id}" class="rbx-tab-btn ${this.gamesSourceTab === id ? 'rbx-tab-btn-active' : ''}">${lbl}</button>
            `).join('')}
          </div>
          <div class="flex flex-wrap gap-1">
            ${genres.map((g) => `
              <button data-genre="${g}" type="button" aria-pressed="${this.genreFilter === g}" class="rb-chip ${this.genreFilter === g ? 'rb-chip-active' : ''}">${g}</button>
            `).join('')}
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4" id="catalog-grid"></div>
      </div>
    `;

    const gridEl = this.mainEl.querySelector('#catalog-grid') as HTMLElement;
    const renderGamesGrid = () => {
      const q = this.searchQuery.toLowerCase();
      const favSet = new Set(platformApi.isOfflineMode() ? store.get().favorites : (platformApi.currentUser?.favorites || []));
      const isOffNow = platformApi.isOfflineMode();
      const curUserId = platformApi.currentUser?.id || '';

      const includeOfficial = this.gamesSourceTab === 'all' || this.gamesSourceTab === 'official' || this.gamesSourceTab === 'favorites';
      const officialList = !includeOfficial ? [] : PLACES.filter((p) => {
        if (this.gamesSourceTab === 'favorites' && !favSet.has(p.id)) return false;
        if (this.genreFilter !== 'All' && p.genre !== this.genreFilter) return false;
        if (q && !p.title.toLowerCase().includes(q) && !p.creator.toLowerCase().includes(q)) return false;
        return true;
      });

      const currentComm = platformApi.getVisibleCommunityPlaces();
      const includeComm = this.gamesSourceTab !== 'official';
      const communityList = !includeComm ? [] : currentComm.filter((p) => {
        if (this.gamesSourceTab === 'favorites' && !favSet.has(p.id)) return false;
        if (this.gamesSourceTab === 'mine' && !isOffNow && (!curUserId || p.creatorId !== curUserId)) return false;
        if (this.genreFilter !== 'All' && p.genre !== this.genreFilter) return false;
        if (q && !p.title.toLowerCase().includes(q) && !p.creatorName.toLowerCase().includes(q)) return false;
        return true;
      });

      const activePlayersOf = (pid: string) =>
        this.getUnifiedServers().filter((s) => s.placeId === pid).reduce((acc, s) => acc + s.players.length, 0);
      const visitsOfOfficial = (pid: PlaceId) =>
        platformApi.isOnline() ? (platformApi.officialCounters[pid]?.visits || 0) : store.getPlaceVisits(pid);
      const votesOfOfficial = (pid: PlaceId) => {
        if (platformApi.isOnline()) {
          const c = platformApi.officialCounters[pid];
          const likes = c?.likes || 0;
          const dislikes = c?.dislikes || 0;
          const total = likes + dislikes;
          return { ratio: total > 0 ? likes / total : -1, total };
        }
        const a = store.getApproval(pid);
        const total = a.likes + a.dislikes;
        return { ratio: a.pct === null ? -1 : a.pct / 100, total };
      };
      const votesOfComm = (p: PublishedPlaceSummary) => {
        if (isOffNow) {
          const a = store.getApproval(p.id);
          const total = a.likes + a.dislikes;
          return { ratio: a.pct === null ? -1 : a.pct / 100, total };
        }
        const total = p.likes + p.dislikes;
        return { ratio: total > 0 ? p.likes / total : -1, total };
      };

      type UnifiedEntry =
        | { kind: 'official'; place: PlaceDef; visits: number; active: number; ratio: number; totalVotes: number; createdAt: number }
        | { kind: 'community'; place: PublishedPlaceSummary; visits: number; active: number; ratio: number; totalVotes: number; createdAt: number };

      const unified: UnifiedEntry[] = [
        ...officialList.map((p) => {
          const v = votesOfOfficial(p.id);
          return {
            kind: 'official' as const,
            place: p,
            visits: visitsOfOfficial(p.id),
            active: activePlayersOf(p.id),
            ratio: v.ratio,
            totalVotes: v.total,
            createdAt: 0,
          };
        }),
        ...communityList.map((p) => {
          const v = votesOfComm(p);
          return {
            kind: 'community' as const,
            place: p,
            visits: isOffNow ? store.getPlaceVisits(p.id) : p.visits,
            active: activePlayersOf(p.id),
            ratio: v.ratio,
            totalVotes: v.total,
            createdAt: p.createdAt || p.updatedAt || 0,
          };
        }),
      ];

      if (this.sortBy === 'popular') {
        unified.sort((a, b) => b.visits - a.visits);
      } else if (this.sortBy === 'active') {
        unified.sort((a, b) => (b.active - a.active) || (b.visits - a.visits));
      } else if (this.sortBy === 'rated') {
        unified.sort((a, b) => (b.ratio - a.ratio) || (b.totalVotes - a.totalVotes));
      } else if (this.sortBy === 'newest') {
        unified.sort((a, b) => b.createdAt - a.createdAt);
      }

      gridEl.innerHTML = unified.length === 0
        ? `<div class="col-span-full rbx-panel p-8 text-center text-xs text-rb-text-3">No Places match your filters.</div>`
        : unified.map((e) => e.kind === 'official' ? this.renderOfficialCardHtml(e.place, false) : this.renderCommunityCardHtml(e.place, false)).join('');
      this.wireGameCards(gridEl);
      this.hydrateVisibleThumbnails(gridEl);
    };

    renderGamesGrid();

    this.mainEl.querySelector('#cat-search')?.addEventListener('input', (e) => {
      const inp = e.target as HTMLInputElement;
      this.searchQuery = inp.value;
      window.clearTimeout(this.gamesSearchTimer);
      this.gamesSearchTimer = window.setTimeout(() => {
        renderGamesGrid();
      }, 120);
    });
    this.mainEl.querySelector('#cat-sort')?.addEventListener('change', (e) => {
      this.sortBy = (e.target as HTMLSelectElement).value as typeof this.sortBy;
      renderGamesGrid();
    });
    this.mainEl.querySelector('#cat-create-btn')?.addEventListener('click', () => this.navigate('studio', { studioPlace: undefined }));
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-gsource]').forEach((b) => {
      b.addEventListener('click', () => {
        this.gamesSourceTab = b.dataset.gsource as typeof this.gamesSourceTab;
        this.mainEl.querySelectorAll<HTMLButtonElement>('[data-gsource]').forEach((x) => {
          const active = x.dataset.gsource === this.gamesSourceTab;
          x.classList.toggle('rbx-tab-btn-active', active);
          x.setAttribute('aria-selected', String(active));
        });
        renderGamesGrid();
      });
    });
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-genre]').forEach((b) => {
      b.addEventListener('click', () => {
        this.genreFilter = b.dataset.genre as typeof this.genreFilter;
        this.mainEl.querySelectorAll<HTMLButtonElement>('[data-genre]').forEach((x) => {
          const active = x.dataset.genre === this.genreFilter;
          x.classList.toggle('rb-chip-active', active);
          x.setAttribute('aria-pressed', String(active));
        });
        renderGamesGrid();
      });
    });
  }

  private renderOfficialCardHtml(p: PlaceDef, compact: boolean): string {
    const cached = getCachedPlaceThumbSync(p.id, 0);
    const activePlayers = this.getActivePlayersCount(p.id);
    const localVotes = store.getApprovalPct(p.id);
    const onl = platformApi.isOnlineMode() ? platformApi.officialCounters[p.id] : null;
    const likes = (onl ? onl.likes : localVotes.likes);
    const dislikes = (onl ? onl.dislikes : localVotes.dislikes);
    const totalVotes = likes + dislikes;
    const pct = totalVotes > 0 ? Math.round((likes / totalVotes) * 100) : null;

    return `
      <article class="rbx-card overflow-hidden flex flex-col group cursor-pointer" data-open-place="${p.id}">
        <div class="relative aspect-video bg-[#cdd6e0] overflow-hidden border-b border-[#c4ccd6]">
          <img data-thumb-place="${p.id}" src="${cached || ''}" alt="${esc(p.title)}" class="w-full h-full object-cover ${cached ? '' : 'opacity-0'}" />
          ${cached ? '' : `<div data-shimmer="${p.id}" class="absolute inset-0 rbx-shimmer flex items-center justify-center text-[11px] font-bold text-[#526072]">Rendering 3D Thumbnail...</div>`}
          <span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#142030cc] text-white">${p.genre}</span>
          <div class="rb-quickplay-overlay pointer-events-none group-hover:pointer-events-auto absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center">
            <button data-quick-play="${p.id}" type="button" class="rbx-btn-play px-4 py-1.5 rounded text-xs opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto">${platformApi.isOfflineMode() ? 'Play Offline' : 'Play Online'}</button>
          </div>
        </div>
        <div class="p-3 flex-1 flex flex-col justify-between gap-1.5">
          <div>
            <h3 class="font-bold text-sm text-[#143d70] truncate"><button type="button" data-open-place-btn="${p.id}" class="w-full text-left truncate group-hover:underline cursor-pointer">${esc(p.title)}</button></h3>
            <div class="text-[11px] text-[#5d6b7d] flex items-center gap-1">
              <span>By <button data-creator-link="${esc(p.creator)}" type="button" class="text-rb-blue font-bold hover:underline cursor-pointer">${esc(p.creator)}</button></span>
              <span class="rb-official-pill">OFFICIAL</span>
            </div>
            ${compact ? '' : `<p class="text-[11px] text-[#4b5869] mt-1 line-clamp-2">${esc(p.tagline)}</p>`}
          </div>
          <div class="pt-1.5 border-t border-[#e5e9ef] space-y-1">
            <div class="flex items-center justify-between text-[11px] font-bold">
              <span class="tabular-nums ${activePlayers > 0 ? 'text-[#1c822f]' : 'text-rb-text-3'}">${activePlayers > 0 ? `${activePlayers} Playing` : '0 Playing'}</span>
              <span class="tabular-nums text-rb-text-3 inline-flex items-center gap-1 whitespace-nowrap">${pct === null ? 'No ratings yet' : `${pct}% ${uiIcon('thumbUp', 'w-3.5 h-3.5')}`}</span>
            </div>
            ${pct === null
              ? `<div class="h-1.5 bg-[#cbd5e1] rounded-full overflow-hidden"></div>`
              : `<div class="h-1.5 bg-[#d9483b] rounded-full overflow-hidden"><div class="h-full bg-[#2eb848]" style="width:${pct}%"></div></div>`
            }
            <button data-quick-play="${p.id}" type="button" class="rbx-btn-play hidden [@media(hover:none),(pointer:coarse)]:inline-flex items-center justify-center w-full py-1.5 mt-1 rounded text-xs">${platformApi.isOfflineMode() ? 'Play Offline' : 'Play Online'}</button>
          </div>
        </div>
      </article>
    `;
  }

  private renderCommunityCardHtml(p: PublishedPlaceSummary, compact: boolean): string {
    const activePlayers = this.getActivePlayersCount(p.id);
    const isOff = platformApi.isOfflineMode();
    const likes = isOff ? store.getApproval(p.id).likes : p.likes;
    const dislikes = isOff ? store.getApproval(p.id).dislikes : p.dislikes;
    const totalVotes = likes + dislikes;
    const pct = totalVotes > 0 ? Math.round((likes / totalVotes) * 100) : null;

    return `
      <article class="rbx-card overflow-hidden flex flex-col group cursor-pointer border-[#7aa9e0]" data-open-place="${esc(p.id)}">
        <div class="relative aspect-video bg-[#cdd6e0] overflow-hidden border-b border-[#c4ccd6]">
          ${p.thumbDataUrl ? `<img src="${esc(p.thumbDataUrl)}" alt="${esc(p.title)}" class="w-full h-full object-cover" />` : `<div class="w-full h-full flex items-center justify-center text-xs font-bold text-[#526072]">Studio Place (${p.brickCount} bricks)</div>`}
          <span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-navy text-white">${platformApi.isOfflineMode() ? 'Offline' : 'Community'} · ${esc(p.genre)}</span>
          <div class="rb-quickplay-overlay pointer-events-none group-hover:pointer-events-auto absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center">
            <button data-quick-play="${esc(p.id)}" type="button" class="rbx-btn-play px-4 py-1.5 rounded text-xs opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto">${platformApi.isOfflineMode() ? 'Play Offline' : 'Play Online'}</button>
          </div>
        </div>
        <div class="p-3 flex-1 flex flex-col justify-between gap-1.5">
          <div>
            <h3 class="font-bold text-sm text-[#143d70] truncate"><button type="button" data-open-place-btn="${esc(p.id)}" class="w-full text-left truncate group-hover:underline cursor-pointer">${esc(p.title)}</button></h3>
            <div class="text-[11px] text-[#5d6b7d]">By <button data-creator-link="${esc(p.creatorName)}" type="button" class="text-rb-blue font-bold hover:underline cursor-pointer">${esc(p.creatorName)}</button></div>
            ${compact ? '' : `<p class="text-[11px] text-[#4b5869] mt-1 line-clamp-2">${esc(p.description)}</p>`}
          </div>
          <div class="pt-1.5 border-t border-[#e5e9ef] space-y-1">
            <div class="flex items-center justify-between text-[11px] font-bold">
              <span class="tabular-nums ${activePlayers > 0 ? 'text-[#1c822f]' : 'text-rb-text-3'}">${activePlayers > 0 ? `${activePlayers} Playing` : `${p.brickCount.toLocaleString()} Bricks`}</span>
              <span class="tabular-nums text-rb-text-3 inline-flex items-center gap-1 whitespace-nowrap">${pct === null ? 'No ratings yet' : `${pct}% ${uiIcon('thumbUp', 'w-3.5 h-3.5')}`}</span>
            </div>
            ${pct === null
              ? `<div class="h-1.5 bg-[#cbd5e1] rounded-full overflow-hidden"></div>`
              : `<div class="h-1.5 bg-[#d9483b] rounded-full overflow-hidden"><div class="h-full bg-[#2eb848]" style="width:${pct}%"></div></div>`
            }
            <button data-quick-play="${esc(p.id)}" type="button" class="rbx-btn-play hidden [@media(hover:none),(pointer:coarse)]:inline-flex items-center justify-center w-full py-1.5 mt-1 rounded text-xs">${platformApi.isOfflineMode() ? 'Play Offline' : 'Play Online'}</button>
          </div>
        </div>
      </article>
    `;
  }

  private wireGameCards(scope: HTMLElement): void {
    scope.querySelectorAll<HTMLElement>('[data-open-place]').forEach((card) => {
      card.addEventListener('click', (e: Event) => {
        if ((e.target as HTMLElement).closest('[data-quick-play], [data-creator-link], [data-open-place-btn]')) return;
        this.navigate('game-detail', { placeId: card.dataset.openPlace!, detailTab: 'about' });
      });
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-open-place-btn]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.navigate('game-detail', { placeId: btn.dataset.openPlaceBtn!, detailTab: 'about' });
      });
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-quick-play]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.playBestServer(btn.dataset.quickPlay!);
      });
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-creator-link]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.navigate('user-profile', { username: btn.dataset.creatorLink! });
      });
    });
  }

  private hydrateVisibleThumbnails(scope: HTMLElement): void {
    const seq = ++this.thumbHydrateSeq;
    const imgs = Array.from(scope.querySelectorAll<HTMLImageElement>('img[data-thumb-place]'));
    const needed = Array.from(new Set(imgs.map((el) => el.dataset.thumbPlace as PlaceId).filter((id) => PLACE_BY_ID[id] && !getCachedPlaceThumbSync(id, 0))));
    if (needed.length === 0) return;
    let idx = 0;
    const step = async () => {
      if (seq !== this.thumbHydrateSeq || !scope.isConnected || idx >= needed.length) return;
      const pid = needed[idx++];
      try {
        const thumbMod = await loadThumbnails();
        if (seq !== this.thumbHydrateSeq || !scope.isConnected) return;
        const url = await thumbMod.renderPlaceHeroThumbnail(pid);
        if (seq !== this.thumbHydrateSeq || !scope.isConnected) return;
        if (url) {
          scope.querySelectorAll<HTMLImageElement>(`img[data-thumb-place="${pid}"]`).forEach((img) => {
            img.src = url;
            img.classList.remove('opacity-0');
          });
          scope.querySelectorAll<HTMLElement>(`[data-shimmer="${pid}"]`).forEach((sh) => sh.remove());
        }
      } catch {
        // Ignore single thumbnail error so subsequent cards still hydrate.
      }
      if (seq === this.thumbHydrateSeq && scope.isConnected && idx < needed.length) window.setTimeout(step, 16);
    };
    window.setTimeout(step, 10);
  }

  // ==================== 3. GAME DETAIL PAGE (OFFICIAL + COMMUNITY) ====================
  private renderGameDetailPage(): void {
    const official = PLACE_BY_ID[this.activePlaceId as PlaceId];
    const community = platformApi.getVisibleCommunityPlaces().find((p) => p.id === this.activePlaceId);
    if (!official && !community) {
      this.navigate('games');
      return;
    }

    const title = official ? official.title : community!.title;
    const creator = official ? official.creator : community!.creatorName;
    const genre = official ? official.genre : community!.genre;
    const maxPlayers = official ? official.maxPlayers : community!.maxPlayers;
    const desc = official ? official.description : community!.description;
    const activePlayers = this.getActivePlayersCount(this.activePlaceId);
    const servers = this.getUnifiedServers(this.activePlaceId);

    const gallery = official
      ? (this.getPlaceGallery(official.id) || [getCachedPlaceThumbSync(official.id, 0) || '', getCachedPlaceThumbSync(official.id, 1) || '', getCachedPlaceThumbSync(official.id, 2) || ''])
      : [community!.thumbDataUrl || ''];
    const heroImg = gallery[this.galleryIdx % gallery.length] || '';

    const isOffline = platformApi.isOfflineMode();
    const isOwner = !!community && (isOffline ? community.creatorId === 'offline-local' : (!!platformApi.currentUser && community.creatorId === platformApi.currentUser.id));
    const canFork = !!official || (!!community && !community.copyLocked);
    const visits = official ? (isOffline ? store.getPlaceVisits(official.id) : (platformApi.officialCounters[official.id]?.visits || 0)) : (isOffline ? store.getPlaceVisits(community!.id) : community!.visits);
    const likes = isOffline ? store.getApproval(this.activePlaceId).likes : (official ? (platformApi.officialCounters[official.id]?.likes || 0) : community!.likes);
    const dislikes = isOffline ? store.getApproval(this.activePlaceId).dislikes : (official ? (platformApi.officialCounters[official.id]?.dislikes || 0) : community!.dislikes);
    const totalVotes = likes + dislikes;
    const pct = totalVotes > 0 ? Math.round((likes / totalVotes) * 100) : null;
    const curVote = isOffline ? store.get().votes[this.activePlaceId] : platformApi.currentUser?.votes?.[this.activePlaceId];
    const userFavs = isOffline ? store.get().favorites : (platformApi.currentUser?.favorites || []);
    const isFav = userFavs.includes(this.activePlaceId);
    const favCount = isOffline
      ? store.getPlaceFavorites(this.activePlaceId)
      : (official ? (platformApi.officialCounters[official.id]?.favorites || 0) : (community!.favorites || 0));

    this.mainEl.innerHTML = `
      <div class="space-y-4">
        <div class="text-xs text-rb-text-3 flex items-center gap-1.5">
          <button id="gd-back" type="button" class="text-rb-blue font-bold hover:underline cursor-pointer">Games</button>
          <span>&rsaquo;</span>
          <span class="font-bold text-rb-text">${esc(title)}</span>
        </div>

        <section class="rbx-panel p-4 grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div class="lg:col-span-7 space-y-2.5">
            <div class="relative aspect-video bg-[#cdd6e0] border border-[#b6bec9] rounded-xs overflow-hidden">
              <img id="gd-hero-img" src="${esc(heroImg)}" alt="${esc(title)}" class="w-full h-full object-cover ${heroImg ? '' : 'opacity-0'}" />
              ${official ? `<button id="gd-prev" type="button" aria-label="Previous screenshot" class="absolute left-2 top-1/2 -translate-y-1/2 bg-black/60 text-white w-8 h-8 rounded-full font-bold cursor-pointer">&lsaquo;</button>
              <button id="gd-next" type="button" aria-label="Next screenshot" class="absolute right-2 top-1/2 -translate-y-1/2 bg-black/60 text-white w-8 h-8 rounded-full font-bold cursor-pointer">&rsaquo;</button>` : ''}
            </div>
            ${official ? `<div class="grid grid-cols-3 gap-2">${official.cameraPoses.map((pose, i) => `
              <button data-gidx="${i}" type="button" class="aspect-video rounded-xs overflow-hidden border-2 cursor-pointer ${i === this.galleryIdx ? 'border-rb-blue' : 'border-[#c3cbd6] opacity-80'}">
                <img data-gthumb="${i}" src="${gallery[i] || ''}" alt="${esc(pose.label)}" class="w-full h-full object-cover bg-[#cdd6e0]" />
              </button>`).join('')}</div>` : ''}
          </div>

          <div class="lg:col-span-5 flex flex-col gap-4 self-start">
            <div class="space-y-3">
              <div>
                <h1 class="text-2xl font-bold text-[#16202c]">${esc(title)}</h1>
                <div class="text-xs text-rb-text-3 mt-1">
                  By <button id="gd-creator" type="button" class="text-rb-blue font-bold hover:underline cursor-pointer">${esc(creator)}</button>
                  ${official ? `<span class="rb-official-pill ml-1">OFFICIAL</span>` : `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-rb-navy text-white text-rb-sm font-bold">Studio Place</span>`}
                </div>
              </div>

              <div class="space-y-2">
                <button id="gd-play" type="button" class="rbx-btn-play w-full py-3.5 rounded text-lg flex items-center justify-center gap-2">${uiIcon('play', 'w-5 h-5')}<span>${isOffline ? "Play Offline (Bots)" : "Play Online"}</span></button>
                <button id="gd-host" type="button" class="rbx-btn-blue w-full py-2 rounded text-xs">Host Server (${!isOffline && platformApi.isOnline() ? 'Online WebSocket' : 'Local Tabs / LAN'})</button>
                ${canFork ? `<button id="gd-fork-studio" type="button" class="rbx-btn-grey w-full py-2 rounded text-xs font-bold">Fork in Studio</button>` : ''}
                ${isOwner
                  ? `<div class="grid grid-cols-2 gap-1.5">
                       <button id="gd-edit-studio" type="button" class="rbx-btn-blue py-2 rounded text-xs font-bold">Edit in Studio</button>
                       <button id="gd-manage-ds" type="button" class="rbx-btn-grey py-2 rounded text-xs font-bold">Manage DataStore</button>
                     </div>`
                  : ''}
              </div>

              <div class="rbx-subpanel p-3 space-y-2">
                <div class="flex items-center justify-between text-xs font-bold">
                  <div class="flex gap-1.5">
                    <button id="gd-like" type="button" aria-pressed="${curVote === 'up'}" class="${curVote === 'up' ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2 py-0.5 rounded inline-flex items-center gap-1 tabular-nums" aria-label="Like">${uiIcon('thumbUp')} ${fmtNum(likes)}</button>
                    <button id="gd-dislike" type="button" aria-pressed="${curVote === 'down'}" class="${curVote === 'down' ? 'rbx-btn-red' : 'rbx-btn-grey'} px-2 py-0.5 rounded inline-flex items-center gap-1 tabular-nums" aria-label="Dislike">${uiIcon('thumbDown')} ${fmtNum(dislikes)}</button>
                  </div>
                  <span class="tabular-nums ${pct === null ? 'text-rb-text-3' : 'text-[#1c822f]'}">${pct === null ? 'No ratings yet' : `${pct}% Approval`}</span>
                </div>
                ${pct === null
                  ? `<div class="h-2 bg-[#cbd5e1] rounded-full overflow-hidden"></div>`
                  : `<div class="h-2 bg-[#d9483b] rounded-full overflow-hidden"><div class="h-full bg-[#2eb848]" style="width:${pct}%"></div></div>`
                }
                <div class="flex items-center gap-1.5 pt-1">
                  <button id="gd-favorite" type="button" aria-pressed="${isFav}" class="${isFav ? 'rbx-btn-blue' : 'rbx-btn-grey'} flex-1 px-2.5 py-1 rounded inline-flex items-center justify-center gap-1.5 text-xs font-bold tabular-nums">${uiIcon('star', 'w-3.5 h-3.5 shrink-0')}<span>Favorites (${fmtNum(favCount)})</span></button>
                  <button id="gd-copy-link" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs font-bold whitespace-nowrap">Copy Link</button>
                </div>
              </div>
            </div>

            <div class="grid grid-cols-4 border-t border-b border-[#cfd6e0] py-2.5 text-center">
              <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Active</div><div class="text-xs font-bold text-[#1c822f] tabular-nums">${activePlayers}</div></div>
              <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Visits</div><div class="text-xs font-bold tabular-nums">${fmtNum(visits)}</div></div>
              <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Max</div><div class="text-xs font-bold tabular-nums">${maxPlayers}</div></div>
              <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Genre</div><div class="text-xs font-bold text-rb-blue">${esc(genre)}</div></div>
            </div>
          </div>
        </section>

        <section id="gd-ds-section" class="rbx-panel overflow-hidden hidden">
          <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
            <span>Place DataStore Manager</span>
            <div class="flex items-center gap-1.5">
              <button id="gd-ds-refresh" type="button" class="rbx-btn-blue px-2.5 py-0.5 rounded text-xs">Refresh</button>
              <button id="gd-ds-close" type="button" class="rbx-btn-grey px-2.5 py-0.5 rounded text-xs">Close</button>
            </div>
          </div>
          <div id="gd-ds-content" class="p-4 text-xs space-y-4"></div>
        </section>

        <section class="rbx-panel overflow-hidden">
          <div class="flex flex-wrap border-b border-[#c3cbd6] bg-[#eef2f6]" role="tablist" aria-label="Game details">
            <button data-dtab="about" type="button" role="tab" aria-selected="${this.detailTab === 'about'}" class="rbx-tab-btn ${this.detailTab === 'about' ? 'rbx-tab-btn-active' : ''}">About & Badges</button>
            <button data-dtab="servers" type="button" role="tab" aria-selected="${this.detailTab === 'servers'}" class="rbx-tab-btn ${this.detailTab === 'servers' ? 'rbx-tab-btn-active' : ''}">Servers (${servers.length})</button>
            <button data-dtab="gamepasses" type="button" role="tab" aria-selected="${this.detailTab === 'gamepasses'}" class="rbx-tab-btn ${this.detailTab === 'gamepasses' ? 'rbx-tab-btn-active' : ''}">Gamepasses</button>
            <button data-dtab="leaderboard" type="button" role="tab" aria-selected="${this.detailTab === 'leaderboard'}" class="rbx-tab-btn ${this.detailTab === 'leaderboard' ? 'rbx-tab-btn-active' : ''}">Leaderboard & Guestbook</button>
          </div>
          <div class="p-4" id="gd-tab-body"></div>
        </section>
      </div>
    `;

    this.mainEl.querySelector('#gd-back')?.addEventListener('click', () => this.navigate('games'));
    this.mainEl.querySelector('#gd-creator')?.addEventListener('click', () => this.navigate('user-profile', { username: creator }));
    this.mainEl.querySelector('#gd-play')?.addEventListener('click', () => this.playBestServer(this.activePlaceId));
    this.mainEl.querySelector('#gd-host')?.addEventListener('click', () => this.openHostModal(this.activePlaceId));
    if (canFork) {
      const forkBtn = this.mainEl.querySelector<HTMLButtonElement>('#gd-fork-studio');
      forkBtn?.addEventListener('click', async () => {
        if (forkBtn.disabled) return;
        const mySeq = this.renderSeq;
        const origLabel = forkBtn.textContent || 'Fork in Studio';
        forkBtn.disabled = true;
        forkBtn.setAttribute('aria-busy', 'true');
        forkBtn.textContent = 'Forking...';
        try {
          if (official) {
            const rec = await loadOfficialPlaceRecord(official.id);
            if (this.page !== 'game-detail' || mySeq !== this.renderSeq) return;
            if (!rec) {
              this.showToast('Could not load place data to fork.', 'error');
              return;
            }
            const remixDraft: PublishedPlaceRecord = {
              ...rec,
              id: '',
              title: `${official.title} (Remix)`,
              bricks: unpackBricks(rec.packedBricks),
              packedBricks: undefined,
            };
            this.navigate('studio', { studioPlace: remixDraft });
          } else if (community && !community.copyLocked) {
            const full = await platformApi.fetchPlaceFull(community.id);
            if (this.page !== 'game-detail' || mySeq !== this.renderSeq) return;
            if (!full) {
              this.showToast('Could not load place data to fork.', 'error');
              return;
            }
            const remixDraft: PublishedPlaceRecord = {
              ...full,
              id: '',
              title: `${community.title} (Remix)`,
              bricks: full.bricks || (full.packedBricks ? unpackBricks(full.packedBricks) : []),
              packedBricks: undefined,
            };
            this.navigate('studio', { studioPlace: remixDraft });
          }
        } catch (err) {
          this.showToast((err as Error).message || 'Failed to fork place.', 'error');
        } finally {
          if (forkBtn.isConnected) {
            forkBtn.disabled = false;
            forkBtn.removeAttribute('aria-busy');
            forkBtn.textContent = origLabel;
          }
        }
      });
    }
    if (isOwner && community) {
      const editBtn = this.mainEl.querySelector<HTMLButtonElement>('#gd-edit-studio');
      editBtn?.addEventListener('click', async () => {
        if (editBtn.disabled) return;
        const mySeq = this.renderSeq;
        const origLabel = editBtn.textContent || 'Edit in Studio';
        editBtn.disabled = true;
        editBtn.setAttribute('aria-busy', 'true');
        editBtn.textContent = 'Opening...';
        try {
          const full = await platformApi.fetchPlaceFull(community.id);
          if (this.page !== 'game-detail' || mySeq !== this.renderSeq) return;
          if (!full) {
            this.showToast('Could not load place for editing.', 'error');
            return;
          }
          this.navigate('studio', { studioPlace: full });
        } catch (err) {
          this.showToast((err as Error).message || 'Failed to open place for editing.', 'error');
        } finally {
          if (editBtn.isConnected) {
            editBtn.disabled = false;
            editBtn.removeAttribute('aria-busy');
            editBtn.textContent = origLabel;
          }
        }
      });
    }
    const favBtn = this.mainEl.querySelector<HTMLButtonElement>('#gd-favorite');
    favBtn?.addEventListener('click', async () => {
      if (favBtn.disabled) return;
      if (!isOffline) {
        if (!platformApi.isOnline()) { this.showToast('Connect to Roadblocks Online to favorite places.'); return; }
        if (!platformApi.currentUser) { this.showToast('Sign in to favorite places.'); this.openAuthModal(); return; }
      }
      const placeId = this.activePlaceId;
      favBtn.disabled = true;
      try {
        const nowFav = await platformApi.favoritePlace(this.activePlaceId);
        this.showToast(nowFav ? `Added "${title}" to Favorites.` : `Removed "${title}" from Favorites.`);
        if (this.page !== 'game-detail' || this.activePlaceId !== placeId) return;
        this.renderGameDetailPage();
      } catch (err) {
        if (favBtn.isConnected) favBtn.disabled = false;
        this.showToast((err as Error).message || 'Failed to update favorite.');
      }
    });
    this.mainEl.querySelector('#gd-copy-link')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(window.location.href);
        this.showToast('Place link copied to clipboard.');
      } catch {
        this.showToast('Could not copy link.');
      }
    });
    if (community) {
      const dsSec = this.mainEl.querySelector('#gd-ds-section') as HTMLElement | null;
      const dsContent = this.mainEl.querySelector('#gd-ds-content') as HTMLElement | null;
      const parseDsInputValue = (raw: string): string | number | boolean => {
        const trimmed = raw.trim();
        if (trimmed === 'true') return true;
        if (trimmed === 'false') return false;
        if (trimmed !== '' && !Number.isNaN(Number(trimmed)) && Number.isFinite(Number(trimmed))) return Number(trimmed);
        return raw;
      };
      let dsLoadSeq = 0;
      const loadDataStorePanel = async () => {
        if (!dsContent || !dsContent.isConnected) return;
        const myDsSeq = ++dsLoadSeq;
        dsContent.innerHTML = `<div class="text-rb-text-3">Loading DataStore...</div>`;
        try {
          const snap = await platformApi.fetchPlaceDataStore(community.id);
          if (myDsSeq !== dsLoadSeq || !dsContent.isConnected) return;
          const globalEntries = Object.entries(snap.globals || {});
          const boardEntries = Object.entries(snap.leaderboards || {});
          dsContent.innerHTML = `
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div class="space-y-2">
                <h3 class="font-bold text-rb-blue-dark">Player Data (${snap.players.length})</h3>
                ${snap.players.length === 0
                  ? `<div class="rbx-subpanel p-3 text-rb-text-3">No saved player keys yet.</div>`
                  : `<div class="space-y-2 max-h-72 overflow-y-auto">
                      ${snap.players.map((pl) => `
                        <div class="rbx-subpanel p-2.5 space-y-1.5">
                          <div class="font-bold text-[#16202c]">${esc(pl.username || pl.userId)} <span class="font-normal text-[11px] text-rb-text-3">(${esc(pl.userId)})</span></div>
                          <div class="divide-y divide-[#e2e7ee]">
                            ${Object.entries(pl.data).map(([k, v]) => `
                              <div class="py-1 flex items-center justify-between gap-2">
                                <span class="font-mono text-[11px] truncate"><strong>${esc(k)}</strong> = ${esc(String(v))}</span>
                                <div class="flex items-center gap-1 shrink-0">
                                  <button data-ds-edit-u="${esc(pl.userId)}" data-ds-edit-k="${esc(k)}" data-ds-edit-v="${esc(String(v))}" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px]">Edit</button>
                                  <button data-ds-del-u="${esc(pl.userId)}" data-ds-del-k="${esc(k)}" type="button" class="rbx-btn-red px-2 py-0.5 rounded text-[11px]">Delete</button>
                                </div>
                              </div>
                            `).join('')}
                          </div>
                        </div>
                      `).join('')}
                    </div>`}
                <form id="gd-ds-set-form" class="rbx-subpanel p-2.5 space-y-2">
                  <div class="font-bold text-[#354354]">Set / Update Player Key</div>
                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                    <input id="gd-ds-uid" type="text" required placeholder="User ID" class="rb-input px-2 py-1 text-xs" />
                    <input id="gd-ds-key" type="text" required maxlength="64" placeholder="Key name" class="rb-input px-2 py-1 text-xs" />
                    <input id="gd-ds-val" type="text" required maxlength="256" placeholder="Value (num/bool/str)" class="rb-input px-2 py-1 text-xs" />
                  </div>
                  <button type="submit" class="rbx-btn-blue px-3 py-1 rounded text-xs">Save Key</button>
                </form>
              </div>
              <div class="space-y-4">
                <div class="space-y-2">
                  <h3 class="font-bold text-rb-blue-dark">Global Keys (${globalEntries.length})</h3>
                  ${globalEntries.length === 0
                    ? `<div class="rbx-subpanel p-3 text-rb-text-3">No global keys saved yet.</div>`
                    : `<div class="rbx-subpanel p-2.5 divide-y divide-[#e2e7ee] max-h-40 overflow-y-auto">
                        ${globalEntries.map(([k, v]) => `
                          <div class="py-1 font-mono text-[11px] flex items-center justify-between gap-2">
                            <span class="font-bold truncate">${esc(k)}</span>
                            <span class="truncate text-[#354354]">${esc(String(v))}</span>
                          </div>
                        `).join('')}
                      </div>`}
                </div>
                <div class="space-y-2">
                  <h3 class="font-bold text-rb-blue-dark">Leaderboards (${boardEntries.length})</h3>
                  ${boardEntries.length === 0
                    ? `<div class="rbx-subpanel p-3 text-rb-text-3">No leaderboards recorded yet.</div>`
                    : `<div class="space-y-2 max-h-56 overflow-y-auto">
                        ${boardEntries.map(([boardKey, entries]) => `
                          <div class="rbx-subpanel p-2.5 space-y-1">
                            <div class="flex items-center justify-between gap-2">
                              <span class="font-bold text-[#16202c]">${esc(boardKey)}</span>
                              <button data-ds-clear-board="${esc(boardKey)}" type="button" class="rbx-btn-red px-2 py-0.5 rounded text-[11px]">Clear Board</button>
                            </div>
                            ${entries.length === 0
                              ? `<div class="text-rb-text-3 text-[11px]">Empty</div>`
                              : `<div class="divide-y divide-[#e2e7ee] text-[11px]">
                                  ${entries.map((row) => `
                                    <div class="py-0.5 flex items-center justify-between">
                                      <span>#${row.rank} ${esc(row.username)}</span>
                                      <span class="font-mono font-bold tabular-nums">${row.score}</span>
                                    </div>
                                  `).join('')}
                                </div>`}
                          </div>
                        `).join('')}
                      </div>`}
                </div>
              </div>
            </div>
          `;
          dsContent.querySelectorAll<HTMLButtonElement>('[data-ds-edit-u]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const uidIn = dsContent.querySelector('#gd-ds-uid') as HTMLInputElement | null;
              const keyIn = dsContent.querySelector('#gd-ds-key') as HTMLInputElement | null;
              const valIn = dsContent.querySelector('#gd-ds-val') as HTMLInputElement | null;
              if (uidIn) uidIn.value = btn.dataset.dsEditU || '';
              if (keyIn) keyIn.value = btn.dataset.dsEditK || '';
              if (valIn) {
                valIn.value = btn.dataset.dsEditV || '';
                valIn.focus();
              }
            });
          });
          dsContent.querySelectorAll<HTMLButtonElement>('[data-ds-del-u]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              if (btn.disabled) return;
              const uid = btn.dataset.dsDelU || '';
              const key = btn.dataset.dsDelK || '';
              btn.disabled = true;
              btn.setAttribute('aria-busy', 'true');
              let done = false;
              try {
                if (!(await rbConfirm('Delete Key', `Delete key "${key}" for user "${uid}"?`, 'Delete', true))) return;
                if (!btn.isConnected || !dsContent.isConnected) return;
                await platformApi.deletePlacePlayerDataKey(community.id, uid, key);
                done = true;
                if (!dsContent.isConnected) return;
                this.showToast(`Deleted key "${key}".`);
                void loadDataStorePanel();
              } catch (err) {
                if (dsContent.isConnected) this.showToast((err as Error).message);
              } finally {
                if (!done && btn.isConnected) {
                  btn.disabled = false;
                  btn.removeAttribute('aria-busy');
                }
              }
            });
          });
          dsContent.querySelectorAll<HTMLButtonElement>('[data-ds-clear-board]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              if (btn.disabled) return;
              const bk = btn.dataset.dsClearBoard || '';
              btn.disabled = true;
              btn.setAttribute('aria-busy', 'true');
              let done = false;
              try {
                if (!(await rbConfirm('Clear Leaderboard', `Clear all scores on leaderboard "${bk}"?`, 'Clear', true))) return;
                if (!btn.isConnected || !dsContent.isConnected) return;
                await platformApi.clearPlaceLeaderboard(community.id, bk);
                done = true;
                if (!dsContent.isConnected) return;
                this.showToast(`Cleared leaderboard "${bk}".`);
                void loadDataStorePanel();
              } catch (err) {
                if (dsContent.isConnected) this.showToast((err as Error).message);
              } finally {
                if (!done && btn.isConnected) {
                  btn.disabled = false;
                  btn.removeAttribute('aria-busy');
                }
              }
            });
          });
          const dsForm = dsContent.querySelector<HTMLFormElement>('#gd-ds-set-form');
          dsForm?.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const submitBtn = dsForm.querySelector<HTMLButtonElement>('button[type="submit"]');
            if (submitBtn?.disabled) return;
            const uid = (dsContent.querySelector('#gd-ds-uid') as HTMLInputElement).value.trim();
            const key = (dsContent.querySelector('#gd-ds-key') as HTMLInputElement).value.trim();
            const rawVal = (dsContent.querySelector('#gd-ds-val') as HTMLInputElement).value;
            if (!uid || !key) return;
            if (submitBtn) {
              submitBtn.disabled = true;
              submitBtn.setAttribute('aria-busy', 'true');
            }
            try {
              await platformApi.setPlacePlayerDataKey(community.id, uid, key, parseDsInputValue(rawVal));
              if (!dsContent.isConnected) return;
              this.showToast(`Saved "${key}" for ${uid}.`);
              void loadDataStorePanel();
            } catch (err) {
              if (submitBtn && submitBtn.isConnected) {
                submitBtn.disabled = false;
                submitBtn.removeAttribute('aria-busy');
              }
              if (dsContent.isConnected) this.showToast((err as Error).message);
            }
          });
        } catch (err) {
          if (myDsSeq !== dsLoadSeq || !dsContent.isConnected) return;
          dsContent.innerHTML = `<div class="text-[#b91c1c] font-bold">${esc((err as Error).message || 'Failed to load DataStore.')}</div>`;
        }
      };
      this.mainEl.querySelector('#gd-manage-ds')?.addEventListener('click', () => {
        if (!dsSec) return;
        dsSec.classList.toggle('hidden');
        if (!dsSec.classList.contains('hidden')) void loadDataStorePanel();
      });
      this.mainEl.querySelector('#gd-ds-refresh')?.addEventListener('click', () => void loadDataStorePanel());
      this.mainEl.querySelector('#gd-ds-close')?.addEventListener('click', () => dsSec?.classList.add('hidden'));
    }
    const likeBtn = this.mainEl.querySelector<HTMLButtonElement>('#gd-like');
    const dislikeBtn = this.mainEl.querySelector<HTMLButtonElement>('#gd-dislike');
    const handleVote = async (dir: 'up' | 'down') => {
      if (likeBtn?.disabled || dislikeBtn?.disabled) return;
      const placeId = this.activePlaceId;
      if (platformApi.isOnlineMode()) {
        if (!platformApi.isOnline()) { this.showToast('Connect to Roadblocks Online to vote.'); return; }
        if (!platformApi.currentUser) { this.showToast('Sign in to vote on Places.'); this.openAuthModal(); return; }
        if (likeBtn) likeBtn.disabled = true;
        if (dislikeBtn) dislikeBtn.disabled = true;
        try {
          await platformApi.votePlace(placeId, dir);
          if (this.page !== 'game-detail' || this.activePlaceId !== placeId) return;
          this.renderGameDetailPage();
        } catch (err) {
          if (likeBtn && likeBtn.isConnected) likeBtn.disabled = false;
          if (dislikeBtn && dislikeBtn.isConnected) dislikeBtn.disabled = false;
          if (this.page !== 'game-detail' || this.activePlaceId !== placeId) return;
          this.showToast((err as Error).message || 'Failed to submit vote.');
        }
        return;
      } else {
        await platformApi.votePlace(placeId, dir);
        if (this.page !== 'game-detail' || this.activePlaceId !== placeId) return;
      }
      this.renderGameDetailPage();
    };
    this.mainEl.querySelector('#gd-like')?.addEventListener('click', () => handleVote('up'));
    this.mainEl.querySelector('#gd-dislike')?.addEventListener('click', () => handleVote('down'));
    const updateGalleryView = () => {
      const currentGallery = official
        ? (this.getPlaceGallery(official.id) || gallery)
        : gallery;
      const nextHero = currentGallery[this.galleryIdx % currentGallery.length] || '';
      const hero = this.mainEl.querySelector('#gd-hero-img') as HTMLImageElement | null;
      if (hero && nextHero) {
        hero.src = nextHero;
        hero.classList.remove('opacity-0');
      }
      this.mainEl.querySelectorAll<HTMLButtonElement>('[data-gidx]').forEach((btn) => {
        const active = Number(btn.dataset.gidx) === this.galleryIdx;
        btn.classList.toggle('border-rb-blue', active);
        btn.classList.toggle('border-[#c3cbd6]', !active);
        btn.classList.toggle('opacity-80', !active);
      });
    };
    this.mainEl.querySelector('#gd-prev')?.addEventListener('click', () => { this.galleryIdx = (this.galleryIdx + 2) % 3; updateGalleryView(); });
    this.mainEl.querySelector('#gd-next')?.addEventListener('click', () => { this.galleryIdx = (this.galleryIdx + 1) % 3; updateGalleryView(); });
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-gidx]').forEach((b) => {
      b.addEventListener('click', () => { this.galleryIdx = Number(b.dataset.gidx) || 0; updateGalleryView(); });
    });
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-dtab]').forEach((b) => {
      b.addEventListener('click', () => {
        this.detailTab = b.dataset.dtab as DetailTab;
        this.mainEl.querySelectorAll<HTMLButtonElement>('[data-dtab]').forEach((x) => {
          const active = x.dataset.dtab === this.detailTab;
          x.classList.toggle('rbx-tab-btn-active', active);
          x.setAttribute('aria-selected', String(active));
        });
        this.renderDetailTabBody(official, community, desc);
      });
    });

    this.renderDetailTabBody(official, community, desc);

    if (official && (!gallery[0] || !gallery[1] || !gallery[2])) {
      const detailSeq = this.renderSeq;
      loadThumbnails().then((m) => m.renderPlaceThumbnails(official.id)).then((urls) => {
        this.setPlaceGallery(official.id, urls);
        if (detailSeq === this.renderSeq && this.page === 'game-detail' && this.activePlaceId === official.id) {
          const hero = this.mainEl.querySelector('#gd-hero-img') as HTMLImageElement | null;
          if (hero && urls[this.galleryIdx]) { hero.src = urls[this.galleryIdx]; hero.classList.remove('opacity-0'); }
          urls.forEach((u, i) => {
            const thumb = this.mainEl.querySelector(`img[data-gthumb="${i}"]`) as HTMLImageElement | null;
            if (thumb && u) thumb.src = u;
          });
        }
      });
    }
  }

  private renderDetailTabBody(official: PlaceDef | undefined, community: PublishedPlaceSummary | undefined, desc: string): void {
    const tabSeq = ++this.detailTabSeq;
    const renderSeq = this.renderSeq;
    const body = this.mainEl.querySelector('#gd-tab-body') as HTMLElement;
    const pid = this.activePlaceId;

    if (this.detailTab === 'about') {
      const badges = official ? official.badges : [];
      const userBadges = platformApi.currentUser?.badges || store.get().badges;
      body.innerHTML = `
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-5 text-xs">
          <div class="lg:col-span-2 space-y-3">
            <h2 class="text-sm font-bold text-[#16202c]">Description</h2>
            <p class="text-[#354354] leading-relaxed">${esc(desc)}</p>
            ${official ? `
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div class="rbx-subpanel p-3"><h3 class="font-bold text-rb-blue-dark mb-1">Rules</h3><ul class="list-disc pl-4 space-y-1">${official.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
                <div class="rbx-subpanel p-3"><h3 class="font-bold text-rb-blue-dark mb-1">Controls</h3><ul class="list-disc pl-4 space-y-1">${official.controls.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
              </div>
            ` : `<div class="rbx-subpanel p-3">Built with <strong>${community!.brickCount.toLocaleString()} bricks</strong> and <strong>${community!.scriptCount} script(s)</strong> in Roadblocks Studio.</div>`}
          </div>
          <div class="space-y-2">
            <h2 class="text-sm font-bold text-[#16202c]">Badges</h2>
            ${badges.length === 0 ? `<div class="text-rb-text-3">Community Place — earn Tix & KOs by playing rounds!</div>` : badges.map((b) => {
              const unlocked = !!userBadges[b.id];
              return `
                <div class="rbx-subpanel p-2 flex items-center gap-2.5 ${unlocked ? 'border-[#2eb848] bg-[#f1fbf3]' : ''}">
                  <img data-badge-id="${esc(b.id)}" data-badge-unlocked="${unlocked ? '1' : '0'}" src="${thumbModCache ? thumbModCache.generateBadgeIcon(b, unlocked) : AVATAR_PLACEHOLDER_SVG}" alt="${esc(b.name)}" class="w-11 h-11 ${unlocked ? '' : 'opacity-60 grayscale'}" />
                  <div>
                    <div class="font-bold text-[#16202c]">${esc(b.name)}</div>
                    <div class="text-[11px] text-rb-text-3">${esc(b.desc)}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
      if (badges.length > 0 && !thumbModCache) {
        void loadThumbnails().then((m) => {
          if (tabSeq !== this.detailTabSeq || renderSeq !== this.renderSeq || !body.isConnected) return;
          for (const b of badges) {
            const img = body.querySelector<HTMLImageElement>(`img[data-badge-id="${b.id}"]`);
            if (img) img.src = m.generateBadgeIcon(b, !!userBadges[b.id]);
          }
        });
      }
    } else if (this.detailTab === 'servers') {
      const servers = this.getUnifiedServers(pid);
      body.innerHTML = `
        <div class="space-y-4">
          <div class="flex items-center justify-between">
            <h2 class="text-sm font-bold text-[#16202c]">Running Servers (${servers.length})</h2>
            <button id="srv-host-btn" type="button" class="rbx-btn-blue px-3 py-1 rounded text-xs">+ Host New Server</button>
          </div>
          ${servers.length === 0
            ? `<div class="rbx-subpanel p-4 text-xs text-rb-text-3 flex items-center justify-between gap-3">
                <span>No active servers for this Place yet. Start one now!</span>
                <button id="srv-host-empty" type="button" class="rbx-btn-play px-4 py-1.5 rounded text-xs">Host Server</button>
              </div>`
            : servers.map((s) => this.renderUnifiedServerRowHtml(s)).join('')
          }

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#d4dce6]">
            <div class="rbx-subpanel p-3 space-y-2 text-xs">
              <div class="font-bold text-rb-blue-dark">Offline / LAN / Serverless P2P</div>
              <div class="flex gap-2">
                <input id="srv-room-code" type="text" maxlength="8" placeholder="4-Letter LAN Code" class="flex-1 rb-input px-2 py-1 uppercase font-mono" />
                <button id="srv-join-code" type="button" class="rbx-btn-play px-3 py-1 rounded">Join Code</button>
                <button id="srv-p2p-wiz" type="button" class="rbx-btn-grey px-2.5 py-1 rounded">QR / P2P</button>
              </div>
            </div>
            <div class="rbx-subpanel p-3 flex items-center justify-between text-xs">
              <div>
                <div class="font-bold text-rb-blue-dark">Solo / Practice Mode</div>
                <div class="text-[11px] text-rb-text-3">Play offline with AI Bots immediately.</div>
              </div>
              <button id="srv-launch-solo" type="button" class="rbx-btn-play px-4 py-1.5 rounded">Launch Solo</button>
            </div>
          </div>
        </div>
      `;
      body.querySelector('#srv-host-btn')?.addEventListener('click', () => this.openHostModal(pid));
      body.querySelector('#srv-host-empty')?.addEventListener('click', () => this.openHostModal(pid));
      body.querySelector('#srv-launch-solo')?.addEventListener('click', () => {
        this.playSoloPlace(pid);
      });
      body.querySelector('#srv-p2p-wiz')?.addEventListener('click', () => this.openP2PWizardModal(pid));
      const srvJoinBtn = body.querySelector<HTMLButtonElement>('#srv-join-code');
      srvJoinBtn?.addEventListener('click', async () => {
        if (srvJoinBtn.disabled) return;
        const code = (body.querySelector('#srv-room-code') as HTMLInputElement).value.trim().toUpperCase();
        if (!code) {
          this.showToast('Enter a room code to join.', 'info');
          return;
        }
        const origLabel = srvJoinBtn.textContent || 'Join Code';
        srvJoinBtn.disabled = true;
        srvJoinBtn.setAttribute('aria-busy', 'true');
        try {
          const found = await this.discovery.lookupLanByRoomCode(code);
          if (tabSeq !== this.detailTabSeq || renderSeq !== this.renderSeq || !body.isConnected) return;
          if (found) this.launchGame({ placeId: found.placeId, mode: found.transport === 'local-tab' ? 'join-tab' : 'join-lan', targetServer: found });
          else this.showToast(`Room code "${code}" not found.`);
        } catch (err) {
          if (tabSeq === this.detailTabSeq && renderSeq === this.renderSeq) {
            this.showToast((err as Error).message || 'Failed to look up room code.', 'error');
          }
        } finally {
          if (srvJoinBtn.isConnected) {
            srvJoinBtn.disabled = false;
            srvJoinBtn.removeAttribute('aria-busy');
            srvJoinBtn.textContent = origLabel;
          }
        }
      });
      this.wireUnifiedJoinButtons(body);
    } else if (this.detailTab === 'gamepasses') {
      const isOff = platformApi.isOfflineMode();
      const isOwner = !!community && (isOff ? community.creatorId === 'offline-local' : (!!platformApi.currentUser && community.creatorId === platformApi.currentUser.id));
      body.innerHTML = `<div class="text-xs text-rb-text-3">Loading gamepasses...</div>`;
      const isStale = () => tabSeq !== this.detailTabSeq || renderSeq !== this.renderSeq || this.detailTab !== 'gamepasses' || !body.isConnected;
      const loadPasses = async () => {
        try {
          const passes = await platformApi.listPlaceGamepasses(pid);
          if (isStale()) return;
          const visiblePasses = isOwner ? passes : passes.filter((gp) => gp.active);
          body.innerHTML = `
            <div class="space-y-4 text-xs">
              <div class="flex items-center justify-between">
                <h2 class="text-sm font-bold text-[#16202c]">Place Gamepasses (${visiblePasses.length})</h2>
              </div>
              ${visiblePasses.length === 0
                ? `<div class="rbx-subpanel p-4 text-center text-rb-text-3">${isOwner ? 'No gamepasses created for this place yet.' : 'This place has no active gamepasses right now.'}</div>`
                : `<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                    ${visiblePasses.map((gp) => {
                      const owned = gp.owned || platformApi.ownsGamepass(gp.id, pid);
                      return `
                        <div class="rbx-subpanel p-3 flex flex-col justify-between gap-2 ${gp.active ? '' : 'opacity-70'}">
                          <div class="space-y-1">
                            <div class="flex items-center justify-between gap-2">
                              <span class="font-bold text-[#143d70] text-sm truncate">${esc(gp.name)}</span>
                              <div class="flex items-center gap-1 shrink-0">
                                ${!gp.active ? `<span class="rb-badge rb-badge-slate">Disabled</span>` : ''}
                                ${owned ? `<span class="rb-badge rb-badge-green">Owned</span>` : ''}
                              </div>
                            </div>
                            ${gp.description ? `<p class="text-[#354354] leading-snug">${esc(gp.description)}</p>` : ''}
                          </div>
                          <div class="flex items-center justify-between gap-2 pt-2 border-t border-[#e2e7ee]">
                            <div class="font-bold text-[#15803d] tabular-nums">${fmtNum(gp.priceBux)} R$${isOwner ? ` <span class="text-rb-text-3 font-normal">· ${fmtNum(gp.sales)} sold</span>` : ''}</div>
                            <div class="flex items-center gap-1.5">
                              ${isOwner
                                ? `<button data-gp-toggle="${esc(gp.id)}" data-gp-active="${gp.active ? '1' : '0'}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs font-bold">${gp.active ? 'Disable' : 'Enable'}</button>${gp.sales === 0 ? `<button data-gp-del="${esc(gp.id)}" data-gp-name="${esc(gp.name)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs font-bold text-[#b91c1c]">Delete</button>` : ''}`
                                : (!owned && gp.active
                                    ? `<button data-gp-buy="${esc(gp.id)}" type="button" class="rbx-btn-play px-3 py-1 rounded text-xs">Buy</button>`
                                    : '')}
                            </div>
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>`
              }
              ${isOwner ? `
                <form id="gd-gp-form" class="rbx-subpanel p-3.5 space-y-2.5">
                  <div class="font-bold text-rb-blue-dark">+ Create Gamepass</div>
                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input id="gd-gp-name" type="text" required minlength="2" maxlength="40" placeholder="Gamepass name" class="rb-input px-2 py-1.5 text-xs" />
                    <input id="gd-gp-desc" type="text" maxlength="240" placeholder="Description (optional)" class="rb-input px-2 py-1.5 text-xs" />
                    <div class="flex items-center gap-1.5">
                      <input id="gd-gp-price" type="number" required min="1" max="100000" step="1" value="25" placeholder="Price (R$)" class="flex-1 rb-input px-2 py-1.5 text-xs tabular-nums" />
                      <span class="font-bold text-[#15803d] shrink-0">R$</span>
                    </div>
                  </div>
                  <button type="submit" class="rbx-btn-blue px-3.5 py-1.5 rounded text-xs font-bold">Create Gamepass</button>
                </form>
              ` : ''}
            </div>
          `;

          body.querySelectorAll<HTMLButtonElement>('[data-gp-buy]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              if (btn.disabled) return;
              if (!isOff && !platformApi.currentUser) {
                this.showToast('Sign in to buy gamepasses.');
                this.openAuthModal();
                return;
              }
              const gp = visiblePasses.find((x) => x.id === btn.dataset.gpBuy);
              if (!gp) return;
              btn.disabled = true;
              let bought = false;
              try {
                if (!(await rbConfirm('Buy Gamepass', `Buy "${gp.name}" for ${fmtNum(gp.priceBux)} R$?`, 'Buy'))) return;
                if (isStale()) return;
                btn.textContent = 'Buying...';
                await platformApi.buyPlaceGamepass(gp.id);
                bought = true;
                uiSound('uiPurchase');
                this.showToast(`Purchased "${gp.name}"!`, 'success');
                this.renderTopbar();
                if (isStale()) return;
                void loadPasses();
              } catch (err) {
                this.showToast((err as Error).message || 'Failed to buy gamepass.');
              } finally {
                if (!bought && btn.isConnected) {
                  btn.disabled = false;
                  btn.textContent = 'Buy';
                }
              }
            });
          });

          body.querySelectorAll<HTMLButtonElement>('[data-gp-toggle]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              if (btn.disabled) return;
              const passId = btn.dataset.gpToggle!;
              const wasActive = btn.dataset.gpActive === '1';
              btn.disabled = true;
              try {
                await platformApi.updatePlaceGamepass(passId, { active: !wasActive });
                this.showToast(wasActive ? 'Gamepass disabled.' : 'Gamepass enabled.', 'info');
                if (isStale()) return;
                void loadPasses();
              } catch (err) {
                if (btn.isConnected) btn.disabled = false;
                this.showToast((err as Error).message || 'Failed to update gamepass.', 'error');
              }
            });
          });
          body.querySelectorAll<HTMLButtonElement>('[data-gp-del]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              if (btn.disabled) return;
              const passId = btn.dataset.gpDel!;
              const gpName = btn.dataset.gpName || 'this gamepass';
              btn.disabled = true;
              let deleted = false;
              try {
                if (!(await rbConfirm('Delete Gamepass', `Permanently delete "${gpName}"?`, 'Delete', true))) return;
                if (isStale()) return;
                const apiExt = platformApi as unknown as { deletePlaceGamepass?: (id: string) => Promise<void> };
                if (typeof apiExt.deletePlaceGamepass !== 'function') {
                  this.showToast('Deleting gamepasses is not available on this server right now.', 'error');
                  return;
                }
                await apiExt.deletePlaceGamepass(passId);
                deleted = true;
                this.showToast(`Deleted gamepass "${gpName}".`, 'success');
                if (isStale()) return;
                void loadPasses();
              } catch (err) {
                this.showToast((err as Error).message || 'Failed to delete gamepass.', 'error');
              } finally {
                if (!deleted && btn.isConnected) btn.disabled = false;
              }
            });
          });

          const gpForm = body.querySelector<HTMLFormElement>('#gd-gp-form');
          gpForm?.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const submitBtn = gpForm.querySelector<HTMLButtonElement>('button[type="submit"]');
            if (submitBtn?.disabled) return;
            const name = (gpForm.querySelector('#gd-gp-name') as HTMLInputElement).value.trim();
            const description = (gpForm.querySelector('#gd-gp-desc') as HTMLInputElement).value.trim();
            const priceBux = Math.floor(Number((gpForm.querySelector('#gd-gp-price') as HTMLInputElement).value));
            if (!name || !Number.isInteger(priceBux) || priceBux < 1) {
              this.showToast('Enter a valid name and whole-number R$ price.');
              return;
            }
            if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Creating...'; }
            try {
              const created = await platformApi.createPlaceGamepass(pid, { name, description, priceBux });
              this.showToast(`Created gamepass "${created.name}"!`);
              if (isStale()) return;
              void loadPasses();
            } catch (err) {
              if (submitBtn && submitBtn.isConnected) { submitBtn.disabled = false; submitBtn.textContent = 'Create Gamepass'; }
              this.showToast((err as Error).message || 'Failed to create gamepass.');
            }
          });
        } catch (err) {
          if (isStale()) return;
          body.innerHTML = `
            <div class="rbx-subpanel p-4 text-center space-y-2.5 text-xs">
              <div class="font-bold text-[#b91c1c]">Failed to load gamepasses</div>
              <p class="text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
              <button id="gp-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
            </div>
          `;
          body.querySelector('#gp-retry')?.addEventListener('click', () => {
            body.innerHTML = `<div class="text-xs text-rb-text-3">Loading gamepasses...</div>`;
            void loadPasses();
          });
        }
      };
      void loadPasses();
    } else {
      body.innerHTML = `<div class="text-xs text-rb-text-3">Loading leaderboard & guestbook...</div>`;
      const isStale = () => tabSeq !== this.detailTabSeq || renderSeq !== this.renderSeq || this.detailTab !== 'leaderboard' || !body.isConnected;
      const loadGb = async () => {
        let onlineData: Awaited<ReturnType<typeof platformApi.fetchPlaceGuestbook>> | null = null;
        try {
          onlineData = platformApi.isOnline() ? await platformApi.fetchPlaceGuestbook(pid) : null;
        } catch (err) {
          if (isStale()) return;
          body.innerHTML = `
            <div class="rbx-subpanel p-4 text-center space-y-2.5 text-xs">
              <div class="font-bold text-[#b91c1c]">Failed to load leaderboard &amp; guestbook</div>
              <p class="text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
              <button id="gb-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
            </div>
          `;
          body.querySelector('#gb-retry')?.addEventListener('click', () => {
            body.innerHTML = `<div class="text-xs text-rb-text-3">Loading leaderboard &amp; guestbook...</div>`;
            void loadGb();
          });
          return;
        }
        if (isStale()) return;
        const isOff = platformApi.isOfflineMode();
        const scores = !isOff ? (onlineData?.scores || []) : (official ? store.get().highScores[official.id] || [] : []);
        const comments = !isOff ? (onlineData?.comments || []) : (official ? store.get().guestbook[official.id] || [] : []);

        body.innerHTML = `
          <div class="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
            <div>
              <h2 class="text-sm font-bold text-[#16202c] mb-2">All-Time High Scores</h2>
              <table class="w-full border border-[#c3cbd6]">
                <thead class="bg-[#e8edf3]"><tr><th class="text-left px-2 py-1">#</th><th class="text-left px-2 py-1">Player</th><th class="text-right px-2 py-1">Record</th></tr></thead>
                <tbody class="divide-y divide-[#e2e7ee] bg-white">
                  ${scores.length === 0 ? `<tr><td colspan="3" class="p-3 text-center text-rb-text-3">No records yet.</td></tr>` : scores.map((s, i) => `
                    <tr><td class="px-2 py-1 font-bold">${i + 1}</td><td class="px-2 py-1"><button data-open-user="${esc(s.name)}" class="text-rb-blue font-bold hover:underline cursor-pointer">${esc(s.name)}</button></td><td class="px-2 py-1 text-right font-mono font-bold">${esc(s.scoreLabel)}</td></tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
            <div class="space-y-2.5">
              <h2 class="text-sm font-bold text-[#16202c]">Guestbook Comments</h2>
              ${(!platformApi.isOnlineMode() && !official)
                ? `<div class="rbx-subpanel p-2.5 text-[11px] text-rb-text-3">Guestbook comments are only available for published Online places.</div>`
                : `<form id="gb-form" class="flex gap-2">
                     <input id="gb-input" type="text" maxlength="200" placeholder="Leave a comment..." class="flex-1 rb-input px-2 py-1" />
                     <button type="submit" class="rbx-btn-blue px-3 py-1 rounded">Post</button>
                   </form>`}
              <div class="space-y-2 max-h-56 overflow-y-auto">
                ${(() => {
                  const gbSpecs = new Map<string, AvatarHydrationSpec>();
                  const html = comments.map((c, idx) => {
                    const k = `gb-c-${idx}`;
                    const cached = getCachedAvatarPortraitSync(c.avatar, 'bust');
                    if (!cached) gbSpecs.set(k, { cfg: c.avatar, mode: 'bust' });
                    const tsVal = (c as { ts?: number; createdAt?: number }).ts ?? (c as { createdAt?: number }).createdAt;
                    const dateStr = tsVal ? new Date(tsVal).toLocaleDateString() : '';
                    return `
                  <div class="rbx-subpanel p-2 flex items-start gap-2">
                    <img ${cached ? '' : `data-avatar-key="${k}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-8 h-8 rounded-xs border border-[#b6bec9] bg-[#9ec5eb]" />
                    <div class="min-w-0 flex-1">
                      <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-2">
                          <button data-open-user="${esc(c.author)}" class="font-bold text-rb-blue hover:underline cursor-pointer">${esc(c.author)}</button>
                          ${dateStr ? `<span class="text-[11px] text-rb-text-3">${esc(dateStr)}</span>` : ''}
                        </div>
                        ${(c as { id?: string }).id && platformApi.currentUser && c.author.toLowerCase() === platformApi.currentUser.username.toLowerCase()
                          ? `<button data-del-gb-comment="${esc((c as { id?: string }).id || '')}" type="button" class="text-[11px] font-bold text-[#b91c1c] hover:underline cursor-pointer">Delete</button>`
                          : ''}
                      </div>
                      <p class="text-[#243040] break-words">${esc(c.text)}</p>
                    </div>
                  </div>
                `;
                  }).join('');
                  if (gbSpecs.size > 0) {
                    queueMicrotask(() => {
                      if (isStale()) return;
                      if (this.cancelPageAvatars) this.cancelPageAvatars();
                      this.cancelPageAvatars = hydrateAvatarImagesLazy(body, gbSpecs);
                    });
                  }
                  return html;
                })()}
              </div>
            </div>
          </div>
        `;
        body.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
          el.addEventListener('click', () => this.navigate('user-profile', { username: el.dataset.openUser! }));
        });
        body.querySelectorAll<HTMLButtonElement>('[data-del-gb-comment]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            const cid = btn.dataset.delGbComment!;
            btn.disabled = true;
            btn.setAttribute('aria-busy', 'true');
            let deleted = false;
            try {
              if (!(await rbConfirm('Delete Comment', 'Remove your guestbook comment?', 'Delete', true))) return;
              if (isStale()) return;
              await platformApi.deletePlaceGuestbookComment(pid, cid);
              deleted = true;
              if (!isStale()) void loadGb();
            } catch (err) {
              this.showToast((err as Error).message || 'Failed to delete comment.', 'error');
            } finally {
              if (!deleted && btn.isConnected) {
                btn.disabled = false;
                btn.removeAttribute('aria-busy');
              }
            }
          });
        });
        const gbForm = body.querySelector<HTMLFormElement>('#gb-form');
        gbForm?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const inp = body.querySelector('#gb-input') as HTMLInputElement;
          if (!inp.value.trim()) return;
          const submitBtn = gbForm.querySelector<HTMLButtonElement>('button[type="submit"]');
          if (submitBtn?.disabled) return;
          const origLabel = submitBtn?.textContent || 'Post';
          if (platformApi.isOnlineMode()) {
            if (!platformApi.isOnline()) { this.showToast('Connect to Roadblocks Online to post comments.'); return; }
            if (!platformApi.currentUser) { this.showToast('Sign in to post comments.'); this.openAuthModal(); return; }
            if (submitBtn) {
              submitBtn.disabled = true;
              submitBtn.setAttribute('aria-busy', 'true');
              submitBtn.textContent = 'Posting...';
            }
            try {
              await platformApi.postPlaceGuestbook(pid, inp.value);
              if (isStale()) return;
            } catch (err) {
              this.showToast((err as Error).message || 'Failed to post comment.');
              if (submitBtn && submitBtn.isConnected) {
                submitBtn.disabled = false;
                submitBtn.removeAttribute('aria-busy');
                submitBtn.textContent = origLabel;
              }
              return;
            }
          } else if (official) {
            store.addGuestbookComment(official.id, inp.value);
          } else {
            this.showToast('Guestbook is only available for published Online places.');
            return;
          }
          void loadGb();
        });
      };
      loadGb();
    }
  }

  private renderUnifiedServerRowHtml(s: ReturnType<BloxPortalApp['getUnifiedServers']>[number]): string {
    const badge = s.transport === 'online'
      ? `<span class="px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-success text-white">Online Server</span>`
      : s.transport === 'lan'
        ? `<span class="px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-blue text-white">LAN</span>`
        : `<span class="px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-blue text-white">Local Tab</span>`;
    const portraits = s.players.slice(0, 8).map((pl, idx) => {
      const cached = getCachedAvatarPortraitSync(pl.avatar, 'bust', pl.customTShirtPixels);
      const key = `srv-${s.serverId}-${idx}`;
      if (!cached) this.pendingServerAvatarSpecs.set(key, { cfg: pl.avatar, mode: 'bust', customPixels: pl.customTShirtPixels });
      return `<img ${cached ? '' : `data-avatar-key="${esc(key)}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="${esc(pl.name)}" title="${esc(pl.name)}" class="w-8 h-8 rounded-xs border border-[#b6bec9] bg-[#9ec5eb] object-cover" />`;
    }).join('');
    return `
      <div class="rbx-subpanel p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3" data-server-row="${esc(s.serverId)}">
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            ${badge}
            <span class="text-xs font-bold text-[#16202c]">${esc(s.serverName)}</span>
            <span class="text-[11px] text-rb-text-3">Host: <strong>${esc(s.hostName)}</strong></span>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-[11px] font-bold text-[#243040] tabular-nums">${s.players.length} of ${s.maxPlayers} players</span>
            <span class="text-[11px] text-[#1c822f] font-bold tabular-nums">· ${s.pingMs !== null && s.pingMs > 0 ? `${s.pingMs} ms` : 'Live'}</span>
            <div class="flex items-center gap-1 ml-1">${portraits}</div>
          </div>
        </div>
        ${s.players.length >= s.maxPlayers
          ? `<button type="button" disabled class="rbx-btn-grey opacity-60 cursor-not-allowed px-5 py-2 rounded text-xs shrink-0">Full</button>`
          : `<button data-join-unified="${esc(s.serverId)}" type="button" class="rbx-btn-play px-5 py-2 rounded text-xs shrink-0">Join</button>`}
      </div>
    `;
  }

  private wireUnifiedJoinButtons(scope: HTMLElement): void {
    if (this.pendingServerAvatarSpecs.size > 0) {
      const specs = new Map(this.pendingServerAvatarSpecs);
      this.pendingServerAvatarSpecs.clear();
      const prevCancel = this.cancelPageAvatars;
      const nextCancel = hydrateAvatarImagesLazy(scope, specs);
      this.cancelPageAvatars = () => {
        if (prevCancel) prevCancel();
        nextCancel();
      };
    }
    scope.querySelectorAll<HTMLButtonElement>('[data-join-unified]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const sid = btn.dataset.joinUnified!;
        const srv = this.getUnifiedServers().find((x) => x.serverId === sid);
        if (!srv) { this.showToast('Server is no longer active.', 'error'); return; }
        const origLabel = btn.textContent || 'Join';
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.textContent = 'Joining...';
        const myLaunch = ++this.launchSeq;
        const startPage = this.page;
        try {
          const comm = PLACE_BY_ID[srv.placeId as PlaceId] ? null : await platformApi.fetchPlaceFull(srv.placeId);
          if (myLaunch !== this.launchSeq || this.page !== startPage) return;
          if (srv.transport === 'online') {
            this.launchGame({ placeId: srv.placeId, mode: 'ws-join', wsServerId: srv.serverId, customPlace: comm || undefined });
          } else if (srv.rawLocal) {
            this.launchGame({ placeId: srv.placeId, mode: srv.transport === 'local-tab' ? 'join-tab' : 'join-lan', targetServer: srv.rawLocal, customPlace: comm || undefined });
          }
        } catch (err) {
          if (myLaunch !== this.launchSeq) return;
          this.showToast((err as Error).message || 'Failed to join server.', 'error');
        } finally {
          if (btn.isConnected) {
            btn.disabled = false;
            btn.removeAttribute('aria-busy');
            btn.textContent = origLabel;
          }
        }
      });
    });
  }

  // ==================== 4. AVATAR CUSTOMIZER (15 HATS, 10 FACES, 11+ T-SHIRTS) ====================
  private renderAvatarPage(): void {
    const av = platformApi.getActiveAvatar();
    const customPx = platformApi.getActiveCustomTShirtPixels();
    this.avatarRecommend.clear();

    this.mainEl.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section class="lg:col-span-5 rbx-panel overflow-hidden flex flex-col">
          <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
            <span>3D R6 Character Preview</span>
            <button id="av-shop-btn" type="button" class="text-xs text-rb-blue hover:underline cursor-pointer">Shop Catalog &raquo;</button>
          </div>
          <div class="p-4 flex flex-col items-center gap-3">
            <div class="w-full aspect-square max-w-[360px] rounded border border-[#aeb7c4] overflow-hidden bg-[#7eb8ee] relative">
              <canvas id="avatar-3d-canvas" tabindex="0" aria-label="3D avatar preview. Use Left and Right arrow keys to rotate." class="block w-full h-full cursor-grab active:cursor-grabbing"></canvas>
              <img id="avatar-2d-fallback" src="${AVATAR_PLACEHOLDER_SVG}" alt="Avatar preview" class="hidden w-full h-full object-cover" />
              <div id="avatar-vp-top-controls" class="absolute top-2 right-2 flex items-center gap-1">
                <button id="avatar-vp-spin" type="button" aria-pressed="true" class="rbx-btn-blue px-2 py-0.5 rounded text-[11px]">Spin: On</button>
                <button id="avatar-vp-reset" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px]">Reset</button>
              </div>
              <div id="avatar-pose-controls" class="absolute bottom-2 left-2 right-2 flex justify-center gap-1.5">
                ${(['idle', 'wave', 'sword'] as AvatarPose[]).map((p) => `
                  <button data-pose="${p}" type="button" aria-pressed="${this.avatarPose === p}" class="${this.avatarPose === p ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2.5 py-1 rounded text-[11px]">${p === 'idle' ? 'Idle' : p === 'wave' ? 'Wave' : 'Sword Ready'}</button>
                `).join('')}
              </div>
            </div>
            <div class="w-full">
              <div class="text-xs font-bold text-[#243040] mb-1.5">Quick Presets</div>
              <div class="grid grid-cols-2 gap-1.5">
                ${CLASSIC_AVATAR_PRESETS.slice(0, 6).map((pr, i) => `<button data-preset="${i}" type="button" class="rbx-btn-grey px-2 py-1 rounded text-xs truncate">${esc(pr.name)}</button>`).join('')}
              </div>
            </div>
            <div id="av-outfits-host" class="w-full">${renderSavedOutfitsPanelHtml(platformApi.getActiveOutfits())}</div>
          </div>
        </section>

        <section class="lg:col-span-7 rbx-panel overflow-hidden flex flex-col">
          <div class="flex flex-wrap border-b border-[#c3cbd6] bg-[#eef2f6]" role="tablist" aria-label="Avatar wardrobe categories">
            <button data-atab="colors" type="button" role="tab" aria-selected="${this.avatarTab === 'colors'}" class="rbx-tab-btn ${this.avatarTab === 'colors' ? 'rbx-tab-btn-active' : ''}">Body Colors</button>
            <button data-atab="faces" type="button" role="tab" aria-selected="${this.avatarTab === 'faces'}" class="rbx-tab-btn ${this.avatarTab === 'faces' ? 'rbx-tab-btn-active' : ''}">Faces (${FACE_DEFS.filter((f) => isItemFree(f) || (platformApi.isOfflineMode() ? store.isFaceUnlocked(f.id) : (platformApi.currentUser ? platformApi.currentUser.ownedFaces.includes(f.id) : false))).length})</button>
            <button data-atab="hats" type="button" role="tab" aria-selected="${this.avatarTab === 'hats'}" class="rbx-tab-btn ${this.avatarTab === 'hats' ? 'rbx-tab-btn-active' : ''}">Hats (${HAT_DEFS.filter((h) => isItemFree(h) || (platformApi.isOfflineMode() ? store.isHatUnlocked(h.id) : (platformApi.currentUser ? (platformApi.currentUser.ownedHats.includes(h.id) || (!!h.badgeReq && !!platformApi.currentUser.badges?.[h.badgeReq])) : false))).length})</button>
            <button data-atab="tshirts" type="button" role="tab" aria-selected="${this.avatarTab === 'tshirts'}" class="rbx-tab-btn ${this.avatarTab === 'tshirts' ? 'rbx-tab-btn-active' : ''}">T-Shirts (${platformApi.getVisibleCustomCatalog().filter((c) => platformApi.isOfflineMode() ? true : (!!platformApi.currentUser && (platformApi.currentUser.ownedCustomTShirts.includes(c.id) || c.creatorId === platformApi.currentUser.id))).length + TSHIRT_DEFS.filter((t) => isItemFree(t) || (platformApi.isOfflineMode() ? store.isTShirtUnlocked(t.id) : (platformApi.currentUser ? platformApi.currentUser.ownedTShirts.includes(t.id) : false))).length})</button>
          </div>
          <div id="av-search-bar" class="px-4 pt-3 ${this.avatarTab === 'colors' ? 'hidden' : ''}">
            <input id="av-wardrobe-search" type="search" aria-label="Filter wardrobe items" value="${esc(this.avatarSearch)}" placeholder="Filter wardrobe items..." class="w-full rb-input px-2.5 py-1.5 text-xs" />
          </div>
          <div id="avatar-tab-body" class="p-4 flex-1"></div>
        </section>
      </div>
    `;

    const canvas = this.mainEl.querySelector('#avatar-3d-canvas') as HTMLCanvasElement;
    const fallbackImg = this.mainEl.querySelector<HTMLImageElement>('#avatar-2d-fallback');
    let vp: AvatarViewport | null = null;
    let avatarDisposed = false;
    let cancelOutfitsHydrate: (() => void) | null = null;
    let cancelAvatarFallback: (() => void) | null = null;
    const avSpinBtn = this.mainEl.querySelector<HTMLButtonElement>('#avatar-vp-spin');
    const syncAvSpinBtn = (on: boolean) => {
      if (!avSpinBtn) return;
      avSpinBtn.textContent = on ? 'Spin: On' : 'Spin: Off';
      avSpinBtn.setAttribute('aria-pressed', String(on));
      avSpinBtn.className = `${on ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2 py-0.5 rounded text-[11px]`;
    };
    const showAvatar2dFallback = (cfg: AvatarConfig, px: number[] | null) => {
      canvas.classList.add('hidden');
      this.mainEl.querySelector('#avatar-vp-top-controls')?.classList.add('hidden');
      this.mainEl.querySelector('#avatar-pose-controls')?.classList.add('hidden');
      if (!fallbackImg) return;
      fallbackImg.classList.remove('hidden');
      cancelAvatarFallback?.();
      cancelAvatarFallback = null;
      const cached = getCachedAvatarPortraitSync(cfg, 'full', px);
      if (cached) {
        fallbackImg.src = cached;
        return;
      }
      fallbackImg.setAttribute('data-avatar-key', 'av-2d-fallback');
      cancelAvatarFallback = hydrateAvatarImagesLazy(this.mainEl, new Map([
        ['av-2d-fallback', { cfg, mode: 'full', customPixels: px, priority: 'high' }],
      ]));
    };
    this.activeCleanup = () => {
      avatarDisposed = true;
      cancelOutfitsHydrate?.();
      cancelOutfitsHydrate = null;
      cancelAvatarFallback?.();
      cancelAvatarFallback = null;
      vp?.dispose();
      vp = null;
    };
    void import('./avatarViewport').then(({ AvatarViewport }) => {
      if (avatarDisposed || !canvas.isConnected) return;
      try {
        vp = new AvatarViewport(canvas, platformApi.getActiveAvatar(), platformApi.getActiveCustomTShirtPixels());
        vp.setOnAutoSpinChange(syncAvSpinBtn);
        syncAvSpinBtn(vp.isAutoSpin());
        vp.setPose(this.avatarPose);
      } catch {
        vp = null;
        showAvatar2dFallback(platformApi.getActiveAvatar(), platformApi.getActiveCustomTShirtPixels());
      }
    }).catch(() => {
      if (avatarDisposed || !canvas.isConnected) return;
      vp = null;
      showAvatar2dFallback(platformApi.getActiveAvatar(), platformApi.getActiveCustomTShirtPixels());
    });

    const applyAvatar = async (next: AvatarConfig, customId?: string | null) => {
      if (!platformApi.isOfflineMode() && !platformApi.currentUser) {
        this.showToast('Sign in to customize your avatar.');
        this.openAuthModal();
        return;
      }
      try {
        await platformApi.updateProfile({ avatar: next, ...(customId !== undefined ? { customTShirtId: customId } : {}) });
        if (avatarDisposed) return;
        if (vp) vp.setAvatar(platformApi.getActiveAvatar(), platformApi.getActiveCustomTShirtPixels());
        else if (fallbackImg && !fallbackImg.classList.contains('hidden')) {
          showAvatar2dFallback(platformApi.getActiveAvatar(), platformApi.getActiveCustomTShirtPixels());
        }
        this.renderTopbar();
      } catch (err) {
        this.showToast((err as Error).message || 'Failed to update avatar.');
      }
    };

    this.mainEl.querySelector('#av-shop-btn')?.addEventListener('click', () => this.navigate('catalog'));
    avSpinBtn?.addEventListener('click', () => {
      if (!vp) return;
      vp.setAutoSpin(!vp.isAutoSpin());
      syncAvSpinBtn(vp.isAutoSpin());
    });
    this.mainEl.querySelector('#avatar-vp-reset')?.addEventListener('click', () => {
      if (!vp) return;
      vp.resetView();
      syncAvSpinBtn(vp.isAutoSpin());
    });
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-pose]').forEach((b) => {
      b.addEventListener('click', () => {
        this.avatarPose = b.dataset.pose as AvatarPose;
        vp?.setPose(this.avatarPose);
        this.mainEl.querySelectorAll<HTMLButtonElement>('[data-pose]').forEach((x) => {
          const active = x.dataset.pose === this.avatarPose;
          x.setAttribute('aria-pressed', String(active));
          x.className = `${active ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2.5 py-1 rounded text-[11px]`;
        });
      });
    });
    const isAvatarDisposed = () => avatarDisposed;
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
      b.addEventListener('click', async () => {
        const pr = CLASSIC_AVATAR_PRESETS[Number(b.dataset.preset)];
        if (!pr) return;
        await applyAvatar({ ...pr.config }, null);
        if (avatarDisposed) return;
        this.renderAvatarTabBody(applyAvatar, isAvatarDisposed);
      });
    });
    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-atab]').forEach((b) => {
      b.addEventListener('click', () => {
        this.avatarTab = b.dataset.atab as AvatarTab;
        this.mainEl.querySelectorAll<HTMLButtonElement>('[data-atab]').forEach((x) => {
          const active = x.dataset.atab === this.avatarTab;
          x.setAttribute('aria-selected', String(active));
          x.className = `rbx-tab-btn ${active ? 'rbx-tab-btn-active' : ''}`;
        });
        this.mainEl.querySelector('#av-search-bar')?.classList.toggle('hidden', this.avatarTab === 'colors');
        this.renderAvatarTabBody(applyAvatar, isAvatarDisposed);
      });
    });
    this.mainEl.querySelector('#av-wardrobe-search')?.addEventListener('input', (e) => {
      this.avatarSearch = (e.target as HTMLInputElement).value;
      this.renderAvatarTabBody(applyAvatar, isAvatarDisposed);
    });

    const wireOutfits = () => {
      const host = this.mainEl.querySelector('#av-outfits-host') as HTMLElement | null;
      if (!host) return;
      cancelOutfitsHydrate?.();
      const outfits = platformApi.getActiveOutfits();
      host.innerHTML = renderSavedOutfitsPanelHtml(outfits);
      cancelOutfitsHydrate = hydrateSavedOutfitsAvatars(host, outfits);
      const saveOutfitForm = host.querySelector<HTMLFormElement>('#av-save-outfit-form');
      let savingOutfit = false;
      saveOutfitForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (savingOutfit) return;
        if (!platformApi.isOfflineMode() && !platformApi.currentUser) { this.openAuthModal(); return; }
        const inp = host.querySelector('#av-outfit-name') as HTMLInputElement;
        const submitBtn = saveOutfitForm.querySelector<HTMLButtonElement>('button[type="submit"]');
        savingOutfit = true;
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.setAttribute('aria-busy', 'true');
        }
        try {
          const saved = await platformApi.saveCurrentOutfit(inp.value);
          this.showToast(`Saved outfit "${saved.name}"!`);
          if (avatarDisposed) return;
          wireOutfits();
        } catch (err) {
          this.showToast((err as Error).message);
        } finally {
          savingOutfit = false;
          if (submitBtn && submitBtn.isConnected) {
            submitBtn.disabled = false;
            submitBtn.removeAttribute('aria-busy');
          }
        }
      });
      host.querySelectorAll<HTMLButtonElement>('[data-wear-outfit]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const found = platformApi.getActiveOutfits().find((o) => o.id === btn.dataset.wearOutfit);
          if (!found) return;
          await applyAvatar({ ...found.avatar }, found.customTShirtId ?? null);
          if (avatarDisposed) return;
          this.renderAvatarTabBody(applyAvatar, isAvatarDisposed);
          this.showToast(`Equipped "${found.name}"!`);
        });
      });
      host.querySelectorAll<HTMLButtonElement>('[data-rename-outfit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!platformApi.isOfflineMode() && !platformApi.currentUser) { this.openAuthModal(); return; }
          const found = platformApi.getActiveOutfits().find((o) => o.id === btn.dataset.renameOutfit);
          if (!found) return;
          this.clearModal();
          const myModalSeq = this.modalSeq;
          this.modalHostEl.innerHTML = `
            <div id="ro-backdrop" class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
              <div role="dialog" aria-modal="true" aria-label="Rename Outfit" class="w-full max-w-sm rbx-panel overflow-hidden text-xs">
                <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between font-bold text-sm">
                  <span>Rename Outfit</span>
                  <button id="ro-close" type="button" class="text-xs text-blue-100 cursor-pointer">Close</button>
                </div>
                <form id="ro-form" class="p-4 space-y-3">
                  <div>
                    <label for="ro-name" class="block font-bold mb-1">Outfit Name</label>
                    <input id="ro-name" type="text" required maxlength="28" value="${esc(found.name)}" class="w-full rb-input px-2.5 py-1.5" />
                  </div>
                  <div class="flex justify-end gap-2">
                    <button id="ro-cancel" type="button" class="rbx-btn-grey px-3 py-1.5 rounded">Cancel</button>
                    <button id="ro-submit" type="submit" class="rbx-btn-blue px-4 py-1.5 rounded font-bold">Save</button>
                  </div>
                </form>
              </div>
            </div>
          `;
          const close = () => this.clearModal();
          this.bindDismissibleModal('#ro-backdrop', close);
          this.modalHostEl.querySelector('#ro-close')?.addEventListener('click', close);
          this.modalHostEl.querySelector('#ro-cancel')?.addEventListener('click', close);
          const nameIn = this.modalHostEl.querySelector('#ro-name') as HTMLInputElement | null;
          const submitBtn = this.modalHostEl.querySelector('#ro-submit') as HTMLButtonElement | null;
          nameIn?.select();
          let busy = false;
          this.modalHostEl.querySelector('#ro-form')?.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            if (busy) return;
            const nextName = (nameIn?.value || '').trim().slice(0, 28);
            if (!nextName || nextName === found.name) { close(); return; }
            busy = true;
            if (submitBtn) {
              submitBtn.disabled = true;
              submitBtn.setAttribute('aria-busy', 'true');
            }
            const prevAv = platformApi.getActiveAvatar();
            const prevCustomId = platformApi.isOfflineMode() ? store.get().customTShirtId : (platformApi.currentUser?.customTShirtId ?? null);
            const needSwap = JSON.stringify(prevAv) !== JSON.stringify(found.avatar) || prevCustomId !== (found.customTShirtId ?? null);
            const apiExt = platformApi as unknown as { renameSavedOutfit?: (id: string, name: string) => Promise<void> };
            let swappedAvatar = false;
            try {
              if (typeof apiExt.renameSavedOutfit === 'function') {
                await apiExt.renameSavedOutfit(found.id, nextName);
              } else {
                if (needSwap) {
                  await platformApi.updateProfile({ avatar: { ...found.avatar }, customTShirtId: found.customTShirtId ?? null });
                  swappedAvatar = true;
                }
                const atSlotCap = platformApi.getActiveOutfits().length >= MAX_SAVED_OUTFITS;
                if (atSlotCap) {
                  const rollbackSnapshot = { name: found.name };
                  await platformApi.deleteSavedOutfit(found.id);
                  try {
                    await platformApi.saveCurrentOutfit(nextName);
                  } catch (saveErr) {
                    await platformApi.saveCurrentOutfit(rollbackSnapshot.name).catch(() => {});
                    throw saveErr;
                  }
                } else {
                  const savedNew = await platformApi.saveCurrentOutfit(nextName);
                  try {
                    await platformApi.deleteSavedOutfit(found.id);
                  } catch (delErr) {
                    await platformApi.deleteSavedOutfit(savedNew.id).catch(() => {});
                    throw delErr;
                  }
                }
              }
              this.showToast(`Renamed outfit to "${nextName}".`, 'success');
            } catch (err) {
              this.showToast((err as Error).message || 'Failed to rename outfit.', 'error');
            } finally {
              if (swappedAvatar) {
                await platformApi.updateProfile({ avatar: prevAv, customTShirtId: prevCustomId }).catch(() => {});
              }
              busy = false;
              if (submitBtn && submitBtn.isConnected) {
                submitBtn.disabled = false;
                submitBtn.removeAttribute('aria-busy');
              }
              if (this.modalSeq === myModalSeq) close();
              if (!avatarDisposed) wireOutfits();
            }
          });
        });
      });
      host.querySelectorAll<HTMLButtonElement>('[data-update-outfit]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          if (!platformApi.isOfflineMode() && !platformApi.currentUser) { this.openAuthModal(); return; }
          const found = platformApi.getActiveOutfits().find((o) => o.id === btn.dataset.updateOutfit);
          if (!found) return;
          btn.disabled = true;
          btn.setAttribute('aria-busy', 'true');
          let updated = false;
          try {
            if (!(await rbConfirm('Update Outfit', `Overwrite "${found.name}" with your current avatar?`, 'Update'))) return;
            if (avatarDisposed) return;
            const atSlotCap = platformApi.getActiveOutfits().length >= MAX_SAVED_OUTFITS;
            if (atSlotCap) {
              const prevAv = platformApi.getActiveAvatar();
              const prevCustomId = platformApi.isOfflineMode() ? store.get().customTShirtId : (platformApi.currentUser?.customTShirtId ?? null);
              await platformApi.deleteSavedOutfit(found.id);
              try {
                await platformApi.saveCurrentOutfit(found.name);
              } catch (saveErr) {
                try {
                  await platformApi.updateProfile({ avatar: { ...found.avatar }, customTShirtId: found.customTShirtId ?? null });
                  await platformApi.saveCurrentOutfit(found.name);
                } catch {
                  // Best-effort rollback
                } finally {
                  await platformApi.updateProfile({ avatar: prevAv, customTShirtId: prevCustomId }).catch(() => {});
                }
                throw saveErr;
              }
            } else {
              const savedNew = await platformApi.saveCurrentOutfit(found.name);
              try {
                await platformApi.deleteSavedOutfit(found.id);
              } catch (delErr) {
                await platformApi.deleteSavedOutfit(savedNew.id).catch(() => {});
                throw delErr;
              }
            }
            updated = true;
            this.showToast(`Updated outfit "${found.name}".`);
            if (!avatarDisposed) wireOutfits();
          } catch (err) {
            this.showToast((err as Error).message || 'Failed to update outfit.');
            if (!avatarDisposed) wireOutfits();
          } finally {
            if (!updated && !avatarDisposed && btn.isConnected) {
              btn.disabled = false;
              btn.removeAttribute('aria-busy');
            }
          }
        });
      });
      host.querySelectorAll<HTMLButtonElement>('[data-del-outfit]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          const outfitId = btn.dataset.delOutfit!;
          const found = platformApi.getActiveOutfits().find((o) => o.id === outfitId);
          const outfitName = found?.name || btn.dataset.delOutfitName || 'this outfit';
          btn.disabled = true;
          btn.setAttribute('aria-busy', 'true');
          let deleted = false;
          try {
            if (!(await rbConfirm('Delete Outfit', `Delete saved outfit "${outfitName}"? This cannot be undone.`, 'Delete', true))) return;
            if (avatarDisposed) return;
            await platformApi.deleteSavedOutfit(outfitId);
            deleted = true;
            this.showToast(`Deleted outfit "${outfitName}".`);
            if (!avatarDisposed) wireOutfits();
          } catch (err) {
            this.showToast((err as Error).message);
          } finally {
            if (!deleted && !avatarDisposed && btn.isConnected) {
              btn.disabled = false;
              btn.removeAttribute('aria-busy');
            }
          }
        });
      });
    };
    wireOutfits();
    this.renderAvatarTabBody(applyAvatar, isAvatarDisposed);
  }

  /** One item tile, same pattern as community T-shirts: preview thumbnail with the name beside it. Wear tile when owned, shop tile when not. */
  private avatarItemTile(o: { name: string; preview: string; avatarKey?: string; active?: boolean; wearAttr?: string; shopAttr?: string; price?: string }): string {
    const label = o.wearAttr ? (o.active ? 'Wearing' : 'Wear') : (o.price ?? '');
    const labelCls = o.active ? 'text-rb-blue' : o.wearAttr ? 'text-rb-text-3' : 'text-[#15803d]';
    return `<button ${o.wearAttr ?? o.shopAttr} type="button" class="rbx-subpanel p-2 flex items-center gap-2.5 text-left cursor-pointer ${o.active ? 'border-2 border-rb-blue bg-[#eef5ff]' : ''}">
      <img ${o.avatarKey ? `data-avatar-key="${esc(o.avatarKey)}"` : ''} src="${o.preview}" alt="" class="w-12 h-12 rounded border border-[#aeb7c4] bg-[#9ec5eb] shrink-0" />
      <span class="min-w-0 flex-1">
        <span class="block text-xs font-bold truncate">${esc(o.name)}</span>
        <span class="block text-rb-sm font-bold ${labelCls}">${esc(label)}</span>
      </span>
    </button>`;
  }

  /** Owned items in a scrollable grid, then the 3 recommended (unowned) items at the bottom. */
  private avatarItemsHtml(owned: string[], recommended: string[], emptyMsg: string): string {
    return `<div class="space-y-3">
      ${owned.length > 0
        ? `<div class="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[320px] overflow-y-auto">${owned.join('')}</div>`
        : `<div class="rbx-subpanel p-4 text-center text-xs text-rb-text-3">${esc(emptyMsg)}</div>`}
      ${recommended.length > 0
        ? `<div class="pt-3 border-t border-[#c3cbd6]">
            <div class="text-xs font-bold text-[#243040] mb-1.5">Recommended for you</div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">${recommended.join('')}</div>
          </div>`
        : ''}
    </div>`;
  }

  /** Up to 3 random items from `pool`, fixed for this visit to the avatar page. */
  private pickAvatarRecommended<T extends { id: number }>(category: string, pool: readonly T[]): T[] {
    let ids = this.avatarRecommend.get(category);
    if (!ids) {
      const shuffled = [...pool];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      ids = shuffled.slice(0, 3).map((x) => x.id);
      this.avatarRecommend.set(category, ids);
    }
    return ids.map((id) => pool.find((x) => x.id === id)).filter((x): x is T => !!x);
  }

  private renderAvatarTabBody(
    applyAvatar: (next: AvatarConfig, customId?: string | null) => Promise<void>,
    isDisposed: () => boolean = () => false
  ): void {
    if (this.cancelAvatarTabHydrate) {
      this.cancelAvatarTabHydrate();
      this.cancelAvatarTabHydrate = null;
    }
    const body = this.mainEl.querySelector('#avatar-tab-body') as HTMLElement | null;
    if (!body) return;
    const av = platformApi.getActiveAvatar();
    const u = platformApi.currentUser;
    const baseMannequin = defaultAvatar();
    const tabSpecs = new Map<string, AvatarHydrationSpec>();

    const itemPreview = (
      itemKey: string,
      cfg: AvatarConfig,
      mode: 'bust' | 'full' = 'bust',
      customPixels?: number[] | null
    ): { preview: string; avatarKey?: string } => {
      const cacheKey = `catalog:${itemKey}`;
      const cached = getCachedAvatarPortraitSync(cfg, mode, customPixels, cacheKey);
      if (cached) return { preview: cached };
      tabSpecs.set(itemKey, { cfg, mode, customPixels, cacheKey });
      return { preview: AVATAR_PLACEHOLDER_SVG, avatarKey: itemKey };
    };

    if (this.avatarTab === 'colors') {
      const hex = (k: BodyPartKey) => BRICK_PALETTE[av[k]]?.hex || '#f5cd30';
      const partBtn = (key: BodyPartKey, label: string, cls: string) => {
        const bg = hex(key);
        const textCls = contrastTextForHex(bg);
        return `<button data-part="${key}" type="button" aria-pressed="${this.selectedPart === key}" style="background:${bg}" class="${cls} border-2 rounded-md font-bold text-rb-base ${textCls} cursor-pointer shadow-[inset_0_2px_0_rgba(255,255,255,0.45),inset_0_-3px_0_rgba(0,0,0,0.15)] ${this.selectedPart === key ? 'border-rb-blue ring-2 ring-[#5bb6ff]' : 'border-[#2b3440]'}">${label}</button>`;
      };
      body.innerHTML = `
        <div class="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
          <div class="md:col-span-5 rbx-subpanel p-4 flex flex-col items-center">
            <div class="text-xs font-bold mb-3">Click an R6 Limb</div>
            <div class="flex flex-col items-center gap-1.5">
              ${partBtn('head', 'Head', 'w-20 h-16')}
              <div class="flex gap-1.5">${partBtn('leftArm', 'L Arm', 'w-16 h-32')}${partBtn('torso', 'Torso', 'w-32 h-32')}${partBtn('rightArm', 'R Arm', 'w-16 h-32')}</div>
              <div class="flex gap-1.5">${partBtn('leftLeg', 'L Leg', 'w-[61px] h-32')}${partBtn('rightLeg', 'R Leg', 'w-[61px] h-32')}</div>
            </div>
          </div>
          <div class="md:col-span-7 grid grid-cols-4 gap-2.5">
            ${BRICK_PALETTE.map((sw) => `<button data-swatch="${sw.id}" type="button" title="${esc(sw.name)}" aria-label="${esc(sw.name)}" aria-pressed="${av[this.selectedPart] === sw.id}" style="background:${sw.hex}" class="h-14 rounded-md border-2 cursor-pointer ${av[this.selectedPart] === sw.id ? 'border-black ring-2 ring-[#196ec7]' : 'border-black/25'}"></button>`).join('')}
          </div>
        </div>
      `;
      body.querySelectorAll<HTMLButtonElement>('[data-part]').forEach((b) => b.addEventListener('click', () => { this.selectedPart = b.dataset.part as BodyPartKey; this.renderAvatarTabBody(applyAvatar, isDisposed); }));
      body.querySelectorAll<HTMLButtonElement>('[data-swatch]').forEach((b) => b.addEventListener('click', async () => {
        await applyAvatar({ ...platformApi.getActiveAvatar(), [this.selectedPart]: Number(b.dataset.swatch) });
        if (isDisposed()) return;
        this.renderAvatarTabBody(applyAvatar, isDisposed);
      }));
    } else if (this.avatarTab === 'faces') {
      const q = this.avatarSearch.trim().toLowerCase();
      const allOwned = FACE_DEFS.filter((f) => isItemFree(f) || (platformApi.isOfflineMode() ? store.isFaceUnlocked(f.id) : (u ? u.ownedFaces.includes(f.id) : false)));
      const owned = q ? allOwned.filter((f) => f.name.toLowerCase().includes(q)) : allOwned;
      const pool = FACE_DEFS.filter((f) => !allOwned.includes(f) && !f.bundleOnly);
      body.innerHTML = this.avatarItemsHtml(
        owned.map((f) => {
          const pv = itemPreview(`face:${f.id}`, { ...baseMannequin, face: f.id }, 'bust');
          return this.avatarItemTile({ name: f.name, ...pv, active: av.face === f.id, wearAttr: `data-wear-face="${f.id}"` });
        }),
        this.pickAvatarRecommended('faces', pool).map((f) => {
          const pv = itemPreview(`face:${f.id}`, { ...baseMannequin, face: f.id }, 'bust');
          return this.avatarItemTile({ name: f.name, ...pv, shopAttr: `data-shop-item="face:${f.id}"`, price: formatItemPrice(f) });
        }),
        q ? 'No owned faces match your search.' : "You don't own any faces yet.",
      );
      body.querySelectorAll<HTMLButtonElement>('[data-wear-face]').forEach((b) => b.addEventListener('click', async () => { await applyAvatar({ ...platformApi.getActiveAvatar(), face: Number(b.dataset.wearFace) }); if (isDisposed()) return; this.renderAvatarTabBody(applyAvatar, isDisposed); }));
      body.querySelectorAll<HTMLButtonElement>('[data-shop-item]').forEach((b) => b.addEventListener('click', () => this.navigate('catalog-item', { itemKey: b.dataset.shopItem! })));
    } else if (this.avatarTab === 'hats') {
      const q = this.avatarSearch.trim().toLowerCase();
      const allOwned = HAT_DEFS.filter((h) => isItemFree(h) || (platformApi.isOfflineMode() ? store.isHatUnlocked(h.id) : (u ? (u.ownedHats.includes(h.id) || (!!h.badgeReq && !!u.badges?.[h.badgeReq])) : false)));
      const owned = q ? allOwned.filter((h) => h.name.toLowerCase().includes(q)) : allOwned;
      const pool = HAT_DEFS.filter((h) => !allOwned.includes(h) && !h.bundleOnly);
      body.innerHTML = this.avatarItemsHtml(
        owned.map((h) => {
          const pv = itemPreview(`hat:${h.id}`, { ...baseMannequin, hat: h.id }, h.portraitMode ?? 'bust');
          return this.avatarItemTile({ name: h.name, ...pv, active: av.hat === h.id, wearAttr: `data-wear-hat="${h.id}"` });
        }),
        this.pickAvatarRecommended('hats', pool).map((h) => {
          const pv = itemPreview(`hat:${h.id}`, { ...baseMannequin, hat: h.id }, h.portraitMode ?? 'bust');
          return this.avatarItemTile({ name: h.name, ...pv, shopAttr: `data-shop-item="hat:${h.id}"`, price: hatPriceLabel(h) });
        }),
        q ? 'No owned hats match your search.' : "You don't own any hats yet.",
      );
      body.querySelectorAll<HTMLButtonElement>('[data-wear-hat]').forEach((b) => b.addEventListener('click', async () => { await applyAvatar({ ...platformApi.getActiveAvatar(), hat: Number(b.dataset.wearHat) }); if (isDisposed()) return; this.renderAvatarTabBody(applyAvatar, isDisposed); }));
      body.querySelectorAll<HTMLButtonElement>('[data-shop-item]').forEach((b) => b.addEventListener('click', () => this.navigate('catalog-item', { itemKey: b.dataset.shopItem! })));
    } else {
      const q = this.avatarSearch.trim().toLowerCase();
      const isOff = platformApi.isOfflineMode();
      const activeCustomTShirtId = isOff ? store.get().customTShirtId : (u?.customTShirtId ?? null);
      const allMyCustom = platformApi.getVisibleCustomCatalog().filter((c) => isOff ? true : (!!u && (u.ownedCustomTShirts.includes(c.id) || c.creatorId === u.id)));
      const allOwnedTs = TSHIRT_DEFS.filter((t) => isItemFree(t) || (isOff ? store.isTShirtUnlocked(t.id) : (u ? u.ownedTShirts.includes(t.id) : false)));
      const myCustom = q ? allMyCustom.filter((c) => c.name.toLowerCase().includes(q)) : allMyCustom;
      const ownedTs = q ? allOwnedTs.filter((t) => t.name.toLowerCase().includes(q)) : allOwnedTs;
      const poolTs = TSHIRT_DEFS.filter((t) => !allOwnedTs.includes(t) && !t.bundleOnly);
      body.innerHTML = this.avatarItemsHtml(
        [
          ...myCustom.map((c) => {
            const pv = itemPreview(`custom-tshirt:${c.id}`, { ...baseMannequin, tshirt: 0 }, 'full', c.pixels16);
            return this.avatarItemTile({ name: c.name, ...pv, active: activeCustomTShirtId === c.id, wearAttr: `data-wear-custom="${esc(c.id)}"` });
          }),
          ...ownedTs.map((t) => {
            const pv = itemPreview(`tshirt:${t.id}`, { ...baseMannequin, tshirt: t.id }, 'full');
            return this.avatarItemTile({ name: t.name, ...pv, active: !activeCustomTShirtId && av.tshirt === t.id, wearAttr: `data-wear-tsh="${t.id}"` });
          }),
        ],
        this.pickAvatarRecommended('tshirts', poolTs).map((t) => {
          const pv = itemPreview(`tshirt:${t.id}`, { ...baseMannequin, tshirt: t.id }, 'full');
          return this.avatarItemTile({ name: t.name, ...pv, shopAttr: `data-shop-item="tshirt:${t.id}"`, price: formatItemPrice(t) });
        }),
        q ? 'No owned T-shirts match your search.' : "You don't own any T-shirts yet.",
      );
      body.querySelectorAll<HTMLButtonElement>('[data-wear-custom]').forEach((b) => b.addEventListener('click', async () => { await applyAvatar({ ...platformApi.getActiveAvatar(), tshirt: 0 }, b.dataset.wearCustom!); if (isDisposed()) return; this.renderAvatarTabBody(applyAvatar, isDisposed); }));
      body.querySelectorAll<HTMLButtonElement>('[data-wear-tsh]').forEach((b) => b.addEventListener('click', async () => { await applyAvatar({ ...platformApi.getActiveAvatar(), tshirt: Number(b.dataset.wearTsh) }, null); if (isDisposed()) return; this.renderAvatarTabBody(applyAvatar, isDisposed); }));
      body.querySelectorAll<HTMLButtonElement>('[data-shop-item]').forEach((b) => b.addEventListener('click', () => this.navigate('catalog-item', { itemKey: b.dataset.shopItem! })));
    }

    if (tabSpecs.size > 0) {
      this.cancelAvatarTabHydrate = hydrateAvatarImagesLazy(body, tabSpecs);
    }
  }

  // ==================== 5. GLOBAL SERVERS PAGE ====================
  private renderGlobalServersPage(): void {
    const rawAll = this.getUnifiedServers(this.serversPlaceFilter === 'all' ? undefined : this.serversPlaceFilter);
    const all = this.serversHideFull ? rawAll.filter((s) => s.players.length < s.maxPlayers) : rawAll;
    this.mainEl.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4 space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 class="text-xl font-bold text-[#16202c]">Live Servers Browser</h1>
              <p class="text-xs text-rb-text-3">Shows live Online servers, same-device browser tabs, and local network (LAN) rooms.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <select id="gs-filter" aria-label="Filter servers by place" class="rb-input px-2.5 py-1.5 text-xs font-bold">
                <option value="all" ${this.serversPlaceFilter === 'all' ? 'selected' : ''}>All Places</option>
                ${PLACES.map((p) => `<option value="${p.id}" ${this.serversPlaceFilter === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}
                ${platformApi.getVisibleCommunityPlaces().map((p) => `<option value="${esc(p.id)}" ${this.serversPlaceFilter === p.id ? 'selected' : ''}>[Community] ${esc(p.title)}</option>`).join('')}
              </select>
              <button id="gs-refresh" type="button" class="rbx-btn-grey px-3 py-1.5 rounded text-xs">Refresh</button>
              <button id="gs-host" type="button" class="rbx-btn-play px-3 py-1.5 rounded text-xs">Host Server</button>
              <button id="gs-conn" type="button" class="rbx-btn-grey px-3 py-1.5 rounded text-xs">Server / LAN Config</button>
            </div>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#d8e0eb] text-xs">
            <label class="inline-flex items-center gap-1.5 font-bold text-[#354354] cursor-pointer">
              <input id="gs-hide-full" type="checkbox" ${this.serversHideFull ? 'checked' : ''} />
              <span>Hide Full Servers</span>
            </label>
            <form id="gs-room-code-form" class="flex items-center gap-1.5">
              <input id="gs-room-code-in" type="text" aria-label="Room code or server ID" maxlength="48" placeholder="Enter Room Code or Server ID..." class="rb-input px-2.5 py-1 text-xs w-48 sm:w-56 font-mono" />
              <button type="submit" class="rbx-btn-blue px-3 py-1 rounded text-xs">Join Code</button>
            </form>
          </div>
        </div>
        <div class="rbx-panel p-4 space-y-2.5">
          ${all.length === 0
            ? `<div class="rbx-subpanel p-6 text-center text-xs text-rb-text-3">${this.serversHideFull && rawAll.length > 0 ? 'All active servers are currently full.' : 'No live servers running right now. Click Host Server or Play on any Place to start one.'}</div>`
            : all.map((s) => this.renderUnifiedServerRowHtml(s)).join('')
          }
        </div>
      </div>
    `;
    this.mainEl.querySelector('#gs-filter')?.addEventListener('change', (e) => {
      this.serversPlaceFilter = (e.target as HTMLSelectElement).value;
      this.renderGlobalServersPage();
    });
    this.mainEl.querySelector('#gs-hide-full')?.addEventListener('change', (e) => {
      this.serversHideFull = (e.target as HTMLInputElement).checked;
      this.renderGlobalServersPage();
    });
    this.mainEl.querySelector('#gs-refresh')?.addEventListener('click', async () => {
      const reqSeq = this.renderSeq;
      await platformApi.hydrateOnlineState().catch(() => {});
      if (this.page !== 'servers' || this.renderSeq !== reqSeq) return;
      this.renderGlobalServersPage();
      this.showToast('Server list refreshed.', 'info');
    });
    this.mainEl.querySelector('#gs-host')?.addEventListener('click', () => {
      const targetPlace = this.serversPlaceFilter !== 'all' ? this.serversPlaceFilter : 'crossroads';
      this.openHostModal(targetPlace);
    });
    this.mainEl.querySelector('#gs-room-code-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const reqSeq = this.renderSeq;
      const raw = ((this.mainEl.querySelector('#gs-room-code-in') as HTMLInputElement | null)?.value || '').trim();
      if (!raw) return;
      const needle = raw.toLowerCase();
      const match = this.getUnifiedServers().find(
        (s) => s.serverId.toLowerCase() === needle || (s.roomCode && s.roomCode.toLowerCase() === needle)
      );
      if (match) {
        if (match.players.length >= match.maxPlayers) {
          this.showToast('That server is currently full.', 'error');
          return;
        }
        let comm = null;
        try {
          comm = PLACE_BY_ID[match.placeId as PlaceId] ? null : await platformApi.fetchPlaceFull(match.placeId);
        } catch (err) {
          if (this.page !== 'servers' || this.renderSeq !== reqSeq) return;
          this.showToast((err as Error).message || 'Failed to load place details.', 'error');
          return;
        }
        if (this.page !== 'servers' || this.renderSeq !== reqSeq) return;
        if (match.transport === 'online') {
          this.launchGame({ placeId: match.placeId, mode: 'ws-join', wsServerId: match.serverId, customPlace: comm || undefined });
        } else if (match.rawLocal) {
          this.launchGame({ placeId: match.placeId, mode: match.transport === 'local-tab' ? 'join-tab' : 'join-lan', targetServer: match.rawLocal, customPlace: comm || undefined });
        }
        return;
      }
      if (platformApi.isOnlineMode()) {
        const placeId = this.serversPlaceFilter !== 'all' ? this.serversPlaceFilter : 'crossroads';
        let comm = null;
        try {
          comm = PLACE_BY_ID[placeId as PlaceId] ? null : await platformApi.fetchPlaceFull(placeId);
        } catch (err) {
          if (this.page !== 'servers' || this.renderSeq !== reqSeq) return;
          this.showToast((err as Error).message || 'Failed to load place details.', 'error');
          return;
        }
        if (this.page !== 'servers' || this.renderSeq !== reqSeq) return;
        this.launchGame({ placeId, mode: 'ws-join', wsServerId: raw, customPlace: comm || undefined });
        return;
      }
      this.showToast(`No active room found for code "${raw}".`, 'error');
    });
    this.mainEl.querySelector('#gs-conn')?.addEventListener('click', () => this.openConnectionModal());
    this.wireUnifiedJoinButtons(this.mainEl);
  }

  // ==================== MODALS: AUTH, CONNECTION, NOTIFICATIONS, HOST, P2P, JOINING ====================
  private openAuthModal(defaultTab: 'login' | 'signup' = 'login'): void {
    let tab = defaultTab;
    const triggerEl = document.activeElement as HTMLElement | null;
    const triggerId = triggerEl?.id || null;
    const restoreTriggerFocus = () => {
      if (triggerEl && triggerEl.isConnected) {
        triggerEl.focus?.();
        return;
      }
      if (triggerId) {
        const replacement = document.getElementById(triggerId);
        if (replacement) {
          replacement.focus?.();
          return;
        }
      }
      const fallback = this.topbarEl.querySelector<HTMLElement>('#nav-user-menu, #nav-auth-btn, button');
      fallback?.focus?.();
    };
    const close = () => {
      this.clearModal();
      restoreTriggerFocus();
    };
    const render = () => {
      this.clearModal();
      const myModalSeq = this.modalSeq;
      this.modalHostEl.innerHTML = `
        <div id="am-backdrop" class="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-label="Roadblocks Account" class="w-full max-w-md rbx-panel overflow-hidden">
            <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between font-bold text-sm">
              <span>Roadblocks Account — ${tab === 'login' ? 'Sign In' : 'Create Free Account'}</span>
              <button id="am-close" type="button" class="text-xs text-blue-100 hover:text-white cursor-pointer">Close</button>
            </div>
            <div class="flex bg-[#eef2f6] border-b border-[#c3cbd6] text-xs font-bold" role="tablist" aria-label="Authentication mode">
              <button data-authtab="login" type="button" role="tab" aria-selected="${tab === 'login'}" class="flex-1 py-2 cursor-pointer ${tab === 'login' ? 'bg-white text-rb-blue-dark border-b-2 border-rb-blue' : 'text-rb-text-3'}">Log In</button>
              <button data-authtab="signup" type="button" role="tab" aria-selected="${tab === 'signup'}" class="flex-1 py-2 cursor-pointer ${tab === 'signup' ? 'bg-white text-rb-blue-dark border-b-2 border-rb-blue' : 'text-rb-text-3'}">Sign Up</button>
            </div>
            <form id="am-form" class="p-4 space-y-3 text-xs">
              ${!platformApi.isOnline() ? `<div class="bg-[#fef3c7] border border-[#f59e0b] text-[#92400e] p-2 rounded">Server is currently Offline. You can play as Guest offline or configure your server URL.</div>` : ''}
              <div>
                <label for="am-user" class="block font-bold mb-1">Username (3–18 letters/numbers/_)</label>
                <input id="am-user" type="text" required minlength="3" maxlength="18" class="w-full rb-input px-2.5 py-1.5" />
              </div>
              <div>
                <label for="am-pass" class="block font-bold mb-1">Password</label>
                <input id="am-pass" type="password" required minlength="4" class="w-full rb-input px-2.5 py-1.5" />
              </div>
              ${tab === 'signup' ? `
                <div>
                  <label for="am-preset" class="block font-bold mb-1">Starter Avatar</label>
                  <select id="am-preset" class="w-full rb-input px-2.5 py-1.5">
                    ${CLASSIC_AVATAR_PRESETS.slice(0, 5).map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('')}
                  </select>
                </div>
              ` : ''}
              <div id="am-err" class="text-[#c4281c] font-bold hidden"></div>
              <div class="flex items-center justify-between pt-1">
                <button id="am-guest" type="button" class="rbx-btn-grey px-3 py-1.5 rounded">Continue as Guest</button>
                <button type="submit" class="rbx-btn-play px-5 py-1.5 rounded">${tab === 'login' ? 'Log In' : 'Sign Up'}</button>
              </div>
            </form>
          </div>
        </div>
      `;
      this.bindDismissibleModal('#am-backdrop', close, null);
      this.modalHostEl.querySelector('#am-close')?.addEventListener('click', close);
      this.modalHostEl.querySelector('#am-guest')?.addEventListener('click', close);
      this.modalHostEl.querySelectorAll<HTMLButtonElement>('[data-authtab]').forEach((b) => {
        b.addEventListener('click', () => { tab = b.dataset.authtab as 'login' | 'signup'; render(); });
      });
      const authForm = this.modalHostEl.querySelector<HTMLFormElement>('#am-form');
      authForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const submitBtn = authForm.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (submitBtn?.disabled) return;
        const u = (this.modalHostEl.querySelector('#am-user') as HTMLInputElement).value.trim();
        const p = (this.modalHostEl.querySelector('#am-pass') as HTMLInputElement).value;
        const errEl = this.modalHostEl.querySelector('#am-err') as HTMLElement;
        errEl.classList.add('hidden');
        const origLabel = submitBtn?.textContent || (tab === 'login' ? 'Log In' : 'Sign Up');
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.setAttribute('aria-busy', 'true');
          submitBtn.textContent = tab === 'signup' ? 'Creating...' : 'Signing in...';
        }
        let succeeded = false;
        try {
          if (tab === 'signup') {
            const pr = Number((this.modalHostEl.querySelector('#am-preset') as HTMLSelectElement)?.value || 0);
            await platformApi.signup(u, p, pr);
            this.showToast(`Welcome, ${u}! Play matches and complete Daily Quests to earn Tix and Roadbux.`);
          } else {
            const res = await platformApi.login(u, p);
            this.showToast(`Signed in as ${res.user.username}`);
          }
          succeeded = true;
          if (this.modalSeq === myModalSeq) {
            this.clearModal();
            restoreTriggerFocus();
          }
          this.renderTopbar();
          this.renderPage();
        } catch (err) {
          if (errEl.isConnected) {
            errEl.textContent = (err as Error).message || 'Authentication failed.';
            errEl.classList.remove('hidden');
          }
        } finally {
          if (!succeeded && submitBtn && submitBtn.isConnected) {
            submitBtn.disabled = false;
            submitBtn.removeAttribute('aria-busy');
            submitBtn.textContent = origLabel;
          }
        }
      });
    };
    render();
  }

  private openConnectionModal(): void {
    const lanUrl = this.discovery.getLanUrl() || store.get().settings.lanSignalUrl;
    this.clearModal();
    const myModalSeq = this.modalSeq;
    this.modalHostEl.innerHTML = `
      <div id="cm-backdrop" class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-label="Server and Mode Settings" class="w-full max-w-md rbx-panel overflow-hidden text-xs">
          <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between font-bold text-sm">
            <span>Roadblocks Server & Mode Settings</span>
            <button id="cm-close" type="button" class="text-xs text-blue-100 cursor-pointer">Close</button>
          </div>
          <div class="p-4 space-y-3">
            <div>
              <label for="cm-srv" class="block font-bold mb-1">Roadblocks Online Server URL</label>
              <div class="flex gap-2">
                <input id="cm-srv" type="text" value="${esc(platformApi.serverUrl)}" placeholder="https://your-app.onrender.com" class="flex-1 rb-input px-2 py-1 font-mono" />
                <button id="cm-srv-go" type="button" class="rbx-btn-blue px-3 py-1 rounded">Connect</button>
              </div>
            </div>
            <div class="flex items-center justify-between rbx-subpanel p-2.5">
              <span>Status: <strong>${platformApi.mode.toUpperCase()}</strong></span>
              <button id="cm-offline" type="button" class="rbx-btn-grey px-3 py-1 rounded">${platformApi.isOfflineMode() ? 'Switch to Online' : 'Switch to Offline Sandbox'}</button>
            </div>
            <div class="pt-2 border-t border-[#d0d7e0]">
              <label for="cm-lan" class="block font-bold mb-1">Optional Local LAN Directory Server</label>
              <div class="flex gap-2">
                <input id="cm-lan" type="text" value="${esc(lanUrl)}" class="flex-1 rb-input px-2 py-1 font-mono" />
                <button id="cm-lan-go" type="button" class="rbx-btn-grey px-3 py-1 rounded">Connect LAN</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    const close = () => this.clearModal();
    this.bindDismissibleModal('#cm-backdrop', close);
    this.modalHostEl.querySelector('#cm-close')?.addEventListener('click', close);
    this.modalHostEl.querySelector('#cm-srv-go')?.addEventListener('click', () => {
      const u = (this.modalHostEl.querySelector('#cm-srv') as HTMLInputElement).value;
      platformApi.setServerUrl(u);
      close();
    });
    this.modalHostEl.querySelector('#cm-offline')?.addEventListener('click', () => {
      const nextMode = platformApi.isOfflineMode() ? 'online' : 'offline';
      close();
      void platformApi.chooseMode(nextMode).then(() => {
        if (nextMode === 'offline') this.redirectIfOnlineOnlyRoute();
        this.renderTopbar();
        this.renderPage();
      });
    });
    const lanGoBtn = this.modalHostEl.querySelector<HTMLButtonElement>('#cm-lan-go');
    lanGoBtn?.addEventListener('click', async () => {
      if (lanGoBtn.disabled) return;
      const u = (this.modalHostEl.querySelector('#cm-lan') as HTMLInputElement).value;
      const origLabel = lanGoBtn.textContent || 'Connect LAN';
      lanGoBtn.disabled = true;
      lanGoBtn.setAttribute('aria-busy', 'true');
      lanGoBtn.textContent = 'Connecting...';
      try {
        store.updateSettings({ lanSignalUrl: u });
        const ok = await this.discovery.connectLanDirectory(u);
        this.showToast(ok ? 'LAN Directory Connected!' : 'Could not reach LAN Directory.');
        if (this.modalSeq === myModalSeq) close();
      } catch (err) {
        this.showToast((err as Error).message || 'Could not reach LAN Directory.', 'error');
      } finally {
        if (lanGoBtn.isConnected) {
          lanGoBtn.disabled = false;
          lanGoBtn.removeAttribute('aria-busy');
          lanGoBtn.textContent = origLabel;
        }
      }
    });
  }

  private openNotificationsModal(): void {
    const list = platformApi.notifications;
    this.clearModal();
    this.modalHostEl.innerHTML = `
      <div id="nm-backdrop" class="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-label="Notifications" class="w-full max-w-md rbx-panel overflow-hidden text-xs">
          <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between font-bold text-sm">
            <span>Notifications (${list.length})</span>
            <button id="nm-close" type="button" class="text-xs text-blue-100 cursor-pointer">Close</button>
          </div>
          <div class="p-4 space-y-2 max-h-72 overflow-y-auto">
            ${list.length === 0 ? `<div class="text-rb-text-3">No notifications yet.</div>` : list.map((n) => {
              const unreadCls = n.read ? '' : 'border-rb-blue bg-[#eef5ff]';
              const bodyHtml = `
                <div class="text-[#16202c] font-bold">${esc(n.text)}</div>
                <div class="text-rb-sm text-rb-text-3 mt-0.5 flex justify-between">
                  <span>${new Date(n.createdAt).toLocaleString()}</span>
                  ${n.linkHash ? `<span class="text-rb-blue font-bold">Open &raquo;</span>` : ''}
                </div>
              `;
              return n.linkHash
                ? `<button data-ntf-link="${esc(n.linkHash)}" type="button" class="w-full text-left rbx-subpanel p-2.5 ${unreadCls} hover:border-rb-blue cursor-pointer">${bodyHtml}</button>`
                : `<div class="w-full text-left rbx-subpanel p-2.5 ${unreadCls}">${bodyHtml}</div>`;
            }).join('')}
          </div>
        </div>
      </div>
    `;
    platformApi.markNotificationsRead().catch(() => {});
    const closeModal = () => this.clearModal();
    this.bindDismissibleModal('#nm-backdrop', closeModal);
    this.modalHostEl.querySelector('#nm-close')?.addEventListener('click', closeModal);
    this.modalHostEl.querySelectorAll<HTMLButtonElement>('[data-ntf-link]').forEach((b) => {
      const target = b.dataset.ntfLink;
      if (!target) return;
      b.addEventListener('click', () => {
        closeModal();
        if (window.location.hash === target) {
          this.parseHashRoute();
          this.renderTopbar();
          this.renderPage();
        } else {
          window.location.hash = target;
        }
      });
    });
  }

  private openHostModal(placeId: string): void {
    const official = PLACE_BY_ID[placeId as PlaceId];
    const community = platformApi.getVisibleCommunityPlaces().find((p) => p.id === placeId);
    const title = official?.title || community?.title || placeId;
    const uname = platformApi.getActiveUsername();
    this.clearModal();
    const myModalSeq = this.modalSeq;
    this.modalHostEl.innerHTML = `
      <div id="hm-backdrop" class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-label="Host Server" class="w-full max-w-md rbx-panel overflow-hidden text-xs">
          <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between font-bold text-sm">
            <span>Host Server — ${esc(title)}</span>
            <button id="hm-close" type="button" class="text-xs text-blue-100 cursor-pointer">Close</button>
          </div>
          <form id="hm-form" class="p-4 space-y-3">
            <div><label for="hm-name" class="block font-bold mb-1">Server Name</label><input id="hm-name" type="text" maxlength="42" value="${esc(`${uname}'s ${official?.shortTitle || title}`)}" class="w-full rb-input px-2 py-1.5" /></div>
            <div class="grid grid-cols-2 gap-3">
              <div><label for="hm-max" class="block font-bold mb-1">Max Players</label><input id="hm-max" type="number" min="2" max="8" value="8" class="w-full rb-input px-2 py-1.5 tabular-nums" /></div>
              <div><label for="hm-bots" class="block font-bold mb-1">AI Bots (0–7)</label><input id="hm-bots" type="number" min="0" max="7" value="${official?.defaultBots ?? 3}" class="w-full rb-input px-2 py-1.5 tabular-nums" /></div>
            </div>
            <label class="flex items-center gap-2 font-bold cursor-pointer"><input id="hm-priv" type="checkbox" /><span>Private Server (hidden from public list)</span></label>
            <div class="flex justify-end gap-2 pt-2">
              <button id="hm-cancel" type="button" class="rbx-btn-grey px-4 py-1.5 rounded">Cancel</button>
              <button type="submit" class="rbx-btn-play px-5 py-1.5 rounded">Start Hosting</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const close = () => this.clearModal();
    this.bindDismissibleModal('#hm-backdrop', close);
    this.modalHostEl.querySelector('#hm-close')?.addEventListener('click', close);
    this.modalHostEl.querySelector('#hm-cancel')?.addEventListener('click', close);
    const hostForm = this.modalHostEl.querySelector<HTMLFormElement>('#hm-form');
    let hostSubmitting = false;
    hostForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (hostSubmitting) return;
      const submitBtn = hostForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn?.disabled) return;
      const serverName = (this.modalHostEl.querySelector('#hm-name') as HTMLInputElement).value.trim();
      const maxPlayers = Math.min(8, Math.max(2, Number((this.modalHostEl.querySelector('#hm-max') as HTMLInputElement).value) || 8));
      const botCount = Math.min(7, Math.max(0, Number((this.modalHostEl.querySelector('#hm-bots') as HTMLInputElement).value) || 0));
      const isPrivate = (this.modalHostEl.querySelector('#hm-priv') as HTMLInputElement).checked;
      const origLabel = submitBtn?.textContent || 'Start Hosting';
      hostSubmitting = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Starting...';
      }
      const myLaunch = ++this.launchSeq;
      const startPage = this.page;
      try {
        const fullComm = official ? undefined : (await platformApi.fetchPlaceFull(placeId)) || undefined;
        if (this.modalSeq !== myModalSeq || myLaunch !== this.launchSeq || this.page !== startPage) return;
        close();
        this.launchGame({
          placeId,
          mode: platformApi.isOnline() && platformApi.getWebSocket() ? 'ws-host' : 'host',
          serverName,
          maxPlayers,
          botCount,
          isPrivate,
          customPlace: fullComm,
        });
      } catch (err) {
        if (myLaunch === this.launchSeq) {
          this.showToast((err as Error).message || 'Failed to load place for hosting.', 'error');
        }
      } finally {
        hostSubmitting = false;
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = origLabel;
        }
      }
    });
  }

  private openP2PWizardModal(placeId: string): void {
    const official = PLACE_BY_ID[placeId as PlaceId];
    const community = platformApi.getVisibleCommunityPlaces().find((p) => p.id === placeId);
    this.clearModal();
    this.modalHostEl.innerHTML = `
      <div id="p2p-backdrop" class="fixed inset-0 z-[65] bg-black/55 flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-label="Serverless WebRTC P2P Wizard" class="w-full max-w-lg rbx-panel overflow-hidden text-xs">
          <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between font-bold text-sm">
            <span>Serverless WebRTC P2P / QR Wizard</span>
            <button id="p2p-close" type="button" class="text-xs text-blue-100 cursor-pointer">Close</button>
          </div>
          <div class="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="rbx-subpanel p-3 space-y-2">
              <div class="font-bold text-rb-blue-dark">Host P2P</div>
              <button id="p2p-host-go" type="button" class="rbx-btn-blue w-full py-1.5 rounded">Generate Offer & QR</button>
              <canvas id="p2p-qr" width="128" height="128" class="mx-auto bg-white border hidden"></canvas>
              <textarea id="p2p-offer-out" aria-label="Generated WebRTC host offer" rows="2" readonly class="w-full rb-input p-1 font-mono text-rb-sm"></textarea>
              <textarea id="p2p-ans-in" aria-label="Paste friend WebRTC answer" rows="2" placeholder="Paste Friend Answer..." class="w-full rb-input p-1 font-mono text-rb-sm"></textarea>
              <button id="p2p-accept-ans" type="button" class="rbx-btn-play w-full py-1.5 rounded">Accept Answer</button>
            </div>
            <div class="rbx-subpanel p-3 space-y-2">
              <div class="font-bold text-rb-blue-dark">Join P2P</div>
              <textarea id="p2p-join-in" aria-label="Paste host WebRTC offer" rows="3" placeholder="Paste Host Offer..." class="w-full rb-input p-1 font-mono text-rb-sm"></textarea>
              <button id="p2p-join-go" type="button" class="rbx-btn-play w-full py-1.5 rounded">Join & Get Answer</button>
              <textarea id="p2p-join-out" aria-label="Generated WebRTC join answer" rows="3" readonly class="w-full rb-input p-1 font-mono text-rb-sm"></textarea>
            </div>
          </div>
        </div>
      </div>
    `;
    const close = () => this.clearModal();
    this.bindDismissibleModal('#p2p-backdrop', close);
    this.modalHostEl.querySelector('#p2p-close')?.addEventListener('click', close);
    const p2pHostBtn = this.modalHostEl.querySelector<HTMLButtonElement>('#p2p-host-go');
    p2pHostBtn?.addEventListener('click', async () => {
      if (p2pHostBtn.disabled) return;
      const origLabel = p2pHostBtn.textContent || 'Generate Offer & QR';
      p2pHostBtn.disabled = true;
      p2pHostBtn.setAttribute('aria-busy', 'true');
      p2pHostBtn.textContent = 'Generating...';
      try {
        const fullComm = official ? undefined : (await platformApi.fetchPlaceFull(placeId)) || undefined;
        if (!this.activeClient) await this.launchGame({ placeId, mode: 'solo', botCount: official?.defaultBots ?? 3, customPlace: fullComm }, true);
        if (!this.activeClient) return;
        const offer = await this.activeClient.engine.net.createWebRTCHostOffer();
        const outEl = this.modalHostEl.querySelector('#p2p-offer-out') as HTMLTextAreaElement | null;
        if (outEl) outEl.value = offer;
        const qr = this.modalHostEl.querySelector('#p2p-qr') as HTMLCanvasElement | null;
        if (qr) {
          qr.classList.remove('hidden');
          const roomShareUrl = `${window.location.origin}${window.location.pathname}#/game/${encodeURIComponent(placeId)}`;
          const qrPayload = offer.length <= 420 ? offer : roomShareUrl;
          drawQRToCanvas(qr, qrPayload);
          let note = this.modalHostEl.querySelector('#p2p-qr-note') as HTMLElement | null;
          if (!note) {
            note = document.createElement('div');
            note.id = 'p2p-qr-note';
            note.className = 'text-[11px] text-rb-text-3 mt-1';
            qr.insertAdjacentElement('afterend', note);
          }
          note.textContent = offer.length <= 420
            ? 'Scan QR to import the full invite code.'
            : 'Connection code is too large for a QR code — QR links to this Place; copy the full invite code above to connect.';
        }
      } catch (err) {
        this.showToast((err as Error).message || 'Failed to generate WebRTC offer.');
      } finally {
        if (p2pHostBtn.isConnected) {
          p2pHostBtn.disabled = false;
          p2pHostBtn.removeAttribute('aria-busy');
          p2pHostBtn.textContent = origLabel;
        }
      }
    });
    const p2pAcceptBtn = this.modalHostEl.querySelector<HTMLButtonElement>('#p2p-accept-ans');
    p2pAcceptBtn?.addEventListener('click', async () => {
      if (p2pAcceptBtn.disabled) return;
      const ans = (this.modalHostEl.querySelector('#p2p-ans-in') as HTMLTextAreaElement).value.trim();
      if (!this.activeClient || !ans) return;
      const origLabel = p2pAcceptBtn.textContent || 'Accept Answer';
      p2pAcceptBtn.disabled = true;
      p2pAcceptBtn.setAttribute('aria-busy', 'true');
      p2pAcceptBtn.textContent = 'Connecting...';
      let closed = false;
      try {
        await this.activeClient.engine.net.acceptWebRTCAnswer(ans);
        closed = true;
        close();
      } catch (err) {
        this.showToast((err as Error).message || 'Invalid WebRTC answer.');
      } finally {
        if (!closed && p2pAcceptBtn.isConnected) {
          p2pAcceptBtn.disabled = false;
          p2pAcceptBtn.removeAttribute('aria-busy');
          p2pAcceptBtn.textContent = origLabel;
        }
      }
    });
    const p2pJoinBtn = this.modalHostEl.querySelector<HTMLButtonElement>('#p2p-join-go');
    p2pJoinBtn?.addEventListener('click', async () => {
      if (p2pJoinBtn.disabled) return;
      const offer = (this.modalHostEl.querySelector('#p2p-join-in') as HTMLTextAreaElement).value.trim();
      if (!offer) return;
      const origLabel = p2pJoinBtn.textContent || 'Join & Get Answer';
      p2pJoinBtn.disabled = true;
      p2pJoinBtn.setAttribute('aria-busy', 'true');
      p2pJoinBtn.textContent = 'Joining...';
      try {
        const fullComm = official ? undefined : (await platformApi.fetchPlaceFull(placeId)) || undefined;
        if (!this.activeClient) await this.launchGame({ placeId, mode: 'solo', botCount: 0, customPlace: fullComm }, true);
        if (!this.activeClient) return;
        const ans = await this.activeClient.engine.net.joinWebRTCOffer(offer, platformApi.getActiveUsername(), 0, platformApi.getActiveAvatar());
        const outEl = this.modalHostEl.querySelector('#p2p-join-out') as HTMLTextAreaElement | null;
        if (outEl) outEl.value = ans;
      } catch (err) {
        this.showToast((err as Error).message || 'Failed to join WebRTC offer.');
      } finally {
        if (p2pJoinBtn.isConnected) {
          p2pJoinBtn.disabled = false;
          p2pJoinBtn.removeAttribute('aria-busy');
          p2pJoinBtn.textContent = origLabel;
        }
      }
    });
  }

  private showJoiningModal(title: string, thumb: string, serverLabel: string, onCancel: () => void): (status: string) => void {
    this.clearModal();
    this.modalHostEl.innerHTML = `
      <div id="joining-modal" class="fixed inset-0 z-[60] bg-black/65 flex items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-label="Joining Server" class="w-full max-w-md rbx-panel overflow-hidden text-rb-text">
          <div class="rbx-modal-header px-4 py-2.5 font-bold text-sm flex items-center justify-between">
            <span>ROADBLOCKS — Joining Server...</span>
            <span class="text-[11px] font-normal text-blue-100">Game Client</span>
          </div>
          <div class="p-5 flex flex-col items-center text-center gap-3.5">
            ${thumb ? `<img src="${esc(thumb)}" alt="" class="w-56 aspect-video object-cover rounded-xs border border-[#aeb7c4]" />` : ''}
            <div><div class="text-base font-bold text-[#16202c]">${esc(title)}</div><div class="text-xs text-rb-text-3">${esc(serverLabel)}</div></div>
            <div class="flex items-center gap-2 text-xs font-bold text-rb-blue-dark">
              <span class="inline-block w-4 h-4 border-2 border-rb-blue border-t-transparent rounded-full animate-spin"></span>
              <span id="joining-status">Requesting Place...</span>
            </div>
            <button id="joining-cancel" type="button" class="rbx-btn-grey px-5 py-1.5 rounded text-xs">Cancel</button>
          </div>
        </div>
      </div>
    `;
    const cancelJoin = () => { onCancel(); this.clearModal(); };
    const joinDialog = this.modalHostEl.querySelector<HTMLElement>('#joining-modal [role="dialog"]');
    if (joinDialog) {
      this.activeModalCleanup = trapModalFocus(joinDialog, { onEscape: cancelJoin });
    }
    this.modalHostEl.querySelector('#joining-cancel')?.addEventListener('click', cancelJoin);
    return (s: string) => { const el = this.modalHostEl.querySelector('#joining-status'); if (el) el.textContent = s; };
  }

  // ==================== SEAMLESS LAUNCH / LEAVE / SWITCH ====================
  public async playSoloPlace(placeId: string): Promise<void> {
    const myLaunch = ++this.launchSeq;
    const startPage = this.page;
    const official = PLACE_BY_ID[placeId as PlaceId];
    let fullComm: PublishedPlaceRecord | undefined;
    try {
      fullComm = official ? undefined : (await platformApi.fetchPlaceFull(placeId)) || undefined;
    } catch (err) {
      if (myLaunch !== this.launchSeq) return;
      this.showToast((err as Error).message || 'Failed to load place.', 'error');
      return;
    }
    if (myLaunch !== this.launchSeq || this.page !== startPage) return;
    this.launchGame({ placeId, mode: 'solo', botCount: official?.defaultBots ?? 4, customPlace: fullComm });
  }

  public async playBestServer(placeId: string): Promise<void> {
    const myLaunch = ++this.launchSeq;
    const startPage = this.page;
    const official = PLACE_BY_ID[placeId as PlaceId];
    let community: PublishedPlaceRecord | undefined;
    try {
      community = official ? undefined : (await platformApi.fetchPlaceFull(placeId)) || undefined;
    } catch (err) {
      if (myLaunch !== this.launchSeq) return;
      this.showToast((err as Error).message || 'Failed to load place.', 'error');
      return;
    }
    if (myLaunch !== this.launchSeq || this.page !== startPage) return;
    const open = this.getUnifiedServers(placeId).filter((s) => s.players.length < s.maxPlayers);
    if (open.length > 0) {
      const best = open[0];
      if (best.transport === 'online') {
        this.launchGame({ placeId, mode: 'ws-join', wsServerId: best.serverId, customPlace: community });
        return;
      }
      if (best.rawLocal) {
        this.launchGame({ placeId, mode: best.transport === 'local-tab' ? 'join-tab' : 'join-lan', targetServer: best.rawLocal, customPlace: community });
        return;
      }
    }
    if (platformApi.isOnline() && platformApi.getWebSocket()) {
      this.launchGame({ placeId, mode: 'ws-host', botCount: official?.defaultBots ?? 3, customPlace: community });
    } else {
      this.launchGame({ placeId, mode: 'solo', botCount: official?.defaultBots ?? 3, customPlace: community });
    }
  }

  public async launchGame(req: LaunchRequest, keepModal = false): Promise<void> {
    const myLaunchSeq = ++this.launchSeq;
    this.joiningCancelled = false;

    const official = PLACE_BY_ID[req.placeId as PlaceId];
    let customPlace: PublishedPlaceRecord | undefined;
    try {
      customPlace = req.customPlace || (official ? (await loadOfficialPlaceRecord(official.id)) || undefined : (await platformApi.fetchPlaceFull(req.placeId)) || undefined);
    } catch (err) {
      if (myLaunchSeq !== this.launchSeq) return;
      this.showToast((err as Error).message || 'Failed to load place.', 'error');
      return;
    }
    if (myLaunchSeq !== this.launchSeq) return;
    if (this.joiningCancelled) { this.renderPage(); return; }

    if (this.activeClient) { this.activeClient.dispose(); this.activeClient = null; }
    this.teardownActiveView(keepModal, true);
    thumbModCache?.disposeThumbnailRenderer();

    const title = customPlace?.title || official?.title || req.placeId;
    const thumb = customPlace?.thumbDataUrl || (official ? getCachedPlaceThumbSync(official.id, 0) || '' : '');
    const serverLabel = req.serverName || req.targetServer?.serverName || (req.mode.startsWith('ws') ? 'Roadblocks Online Server' : 'Solo + AI Bots');

    const setStatus = keepModal ? () => {} : this.showJoiningModal(title, thumb, serverLabel, () => {
      this.joiningCancelled = true;
      if (this.activeClient) { this.activeClient.dispose(); this.activeClient = null; }
    });

    await new Promise((r) => window.setTimeout(r, 100));
    if (myLaunchSeq !== this.launchSeq) return;
    if (this.joiningCancelled) { this.renderPage(); return; }
    setStatus(`Connecting to ${serverLabel}...`);

    const wasStudioTest = !!req.isStudioTest;
    const { InPageGameClient } = await import('./gameClient');
    if (myLaunchSeq !== this.launchSeq) return;
    if (this.joiningCancelled) { this.renderPage(); return; }
    const client = new InPageGameClient(
      document.body,
      { ...req, customPlace },
      this.discovery,
      (summary: SessionSummary) => {
        if (this.activeClient === client) this.activeClient = null;
        if (wasStudioTest) {
          this.navigate('studio', { studioPlace: this.editingStudioPlace });
        } else {
          this.navigate('game-detail', { placeId: summary.placeId, detailTab: 'about' });
        }
        if (summary.earnedTix > 0 || summary.earnedBux > 0 || summary.newBadges.length > 0) {
          this.showToast(`Session Complete: +${summary.earnedTix} Tix, +${summary.earnedBux} R$`);
        }
      },
      (targetPlaceId: string) => {
        if (this.activeClient === client) this.activeClient = null;
        this.playBestServer(targetPlaceId);
      },
      (summary: SessionSummary) => {
        if (summary.earnedTix > 0 || summary.earnedBux > 0 || summary.newBadges.length > 0) {
          this.showToast(`Session Complete: +${summary.earnedTix} Tix, +${summary.earnedBux} R$`);
        }
      }
    );

    const prevClient = this.activeClient as InPageGameClient | null;
    if (prevClient) { prevClient.dispose(); this.activeClient = null; }
    this.activeClient = client;
    try {
      await client.start();
    } catch (err) {
      client.dispose();
      if (this.activeClient === client) this.activeClient = null;
      if (myLaunchSeq !== this.launchSeq) return;
      if (!keepModal) this.clearModal();
      this.renderPage();
      this.showToast(`Connection failed: ${(err as Error).message}`);
      return;
    }

    if (myLaunchSeq !== this.launchSeq) { client.dispose(); if (this.activeClient === client) this.activeClient = null; return; }
    if (this.joiningCancelled) { client.dispose(); if (this.activeClient === client) this.activeClient = null; this.renderPage(); return; }
    if (!keepModal) {
      setStatus('Loading 3D Brickworld...');
      await new Promise((r) => window.setTimeout(r, 110));
      if (myLaunchSeq !== this.launchSeq) { client.dispose(); if (this.activeClient === client) this.activeClient = null; return; }
      if (this.joiningCancelled) { client.dispose(); if (this.activeClient === client) this.activeClient = null; this.renderPage(); return; }
      this.clearModal();
    }
  }

  private exposePlatformAPI(): void {
    const api = {
      navigate: (page: PortalPage, opts?: { placeId?: string; detailTab?: DetailTab; itemKey?: string; username?: string }) => this.navigate(page, opts),
      getPage: () => ({ page: this.page, placeId: this.activePlaceId, mode: platformApi.mode, inGame: !!this.activeClient }),
      renderAllThumbnails: async (force = false) => {
        const thumbMod = await loadThumbnails();
        const out: Record<string, string[]> = {};
        const t0 = performance.now();
        for (const p of PLACES) out[p.id] = await thumbMod.renderPlaceThumbnails(p.id, force);
        return { totalMs: +(performance.now() - t0).toFixed(1), lastMs: thumbMod.getLastThumbGenMs(), thumbnails: out };
      },
      launchGame: (req: LaunchRequest) => this.launchGame(req),
      leaveGame: () => this.activeClient?.leaveGame(),
      openEscMenu: () => { if (this.activeClient) this.activeClient.engine.setPhase('paused'); },
      setAvatar: (cfg: Partial<AvatarConfig>) => platformApi.updateProfile({ avatar: { ...platformApi.getActiveAvatar(), ...cfg } }),
      getStudio: () => this.activeStudioHandle?.studio || null,
      setStudioViewMode: (m: '3d' | 'scripts' | 'split') => this.activeStudioHandle?.setViewMode(m),
      chooseMode: (m: 'online' | 'offline') => platformApi.chooseMode(m),
      api: platformApi,
    };
    (window as unknown as { __ROADBLOCKS_PLATFORM__: typeof api; __BLOX_PLATFORM__: typeof api }).__ROADBLOCKS_PLATFORM__ = api;
    (window as unknown as { __BLOX_PLATFORM__: typeof api }).__BLOX_PLATFORM__ = api;
  }
}
