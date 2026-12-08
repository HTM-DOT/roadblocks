// People Directory, Friends System & User Profile Pages (#/user/<username>).
// Supports official verified accounts: Roadblocks (Places), Klautthe (Catalog Hats/T-Shirts/Bundles), Jemni (Catalog Faces).

import { rbConfirm } from './rbDialog';
import {
  AVATAR_PLACEHOLDER_SVG,
  getCachedAvatarPortrait,
  hydrateAvatarImages,
  generateBadgeIcon,
  getCachedPlaceThumb,
  type AvatarHydrationSpec,
} from '../engine/thumbnails';
import { OFFICIAL_ACCOUNTS, HAT_DEFS, formatItemPrice, FACE_DEFS, TSHIRT_DEFS, BUNDLE_DEFS, defaultAvatar } from '../engine/avatar';
import { ALL_BADGES, PLACES, PLACE_BY_ID } from '../platform/places';
import { platformApi } from '../platform/api';
import { store } from '../platform/store';
import { drawPixels16 } from './studioViews';
import type { UserPublicSummary, PublishedPlaceSummary, CustomCatalogItem } from '../../server/types';
import { uiIcon } from './uiIcons';

const OFFICIAL_FOUNDING_TS = Date.UTC(2025, 0, 1);

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function bindKeyActivate(el: HTMLElement, handler: () => void): void {
  if (el.tagName === 'BUTTON' || el.tagName === 'A') return;
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target !== el && (e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    e.preventDefault();
    handler();
  });
}

export interface SocialCallbacks {
  onOpenUser: (username: string) => void;
  onOpenPlace: (placeId: string) => void;
  onOpenCatalogItem: (itemKey: string) => void;
  onJoinWsRoom: (placeId: string, roomId: string) => void;
  onToast: (msg: string) => void;
  onRequireAuth: () => void;
  onGoOnline?: () => void;
  onOpenMessages?: (toUsername: string) => void;
  onOpenTrade?: (toUsername: string) => void | Promise<void>;
  onRefresh?: () => void;
}

export async function renderPeopleDirectoryView(
  container: HTMLElement,
  initialQuery: string,
  cb: SocialCallbacks,
  isStale?: () => boolean
): Promise<(() => void) | void> {
  if (!platformApi.isOnline()) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-3">
        <h1 class="text-lg font-bold text-[#16202c]">People &amp; Friends Directory</h1>
        <p class="text-xs text-rb-text-3">Switch to Roadblocks Online to search players, manage Friend Requests, and join friends in-game.</p>
        <button id="ppl-go-online" type="button" class="rbx-btn-blue px-5 py-2 rounded text-xs">Go Online</button>
      </div>
    `;
    container.querySelector('#ppl-go-online')?.addEventListener('click', () => {
      if (cb.onGoOnline) cb.onGoOnline();
      else void platformApi.chooseMode('online');
    });
    return;
  }

  let query = initialQuery;
  let innerSeq = 0;
  let disposed = false;
  let cancelPeopleHydrate: (() => void) | null = null;
  const load = async () => {
    const mySeq = ++innerSeq;
    let users: UserPublicSummary[];
    let blockedUsers: UserPublicSummary[] = [];
    try {
      const [fetchedUsers, blockedRes] = await Promise.all([
        platformApi.fetchUsers(query),
        platformApi.currentUser
          ? platformApi.fetchBlockedUsers().catch(() => ({ blockedUsers: [] as UserPublicSummary[], blockedUserIds: [] as string[] }))
          : Promise.resolve({ blockedUsers: [] as UserPublicSummary[], blockedUserIds: [] as string[] }),
      ]);
      users = fetchedUsers;
      blockedUsers = blockedRes.blockedUsers || [];
    } catch (err) {
      if (disposed || isStale?.() || mySeq !== innerSeq) return;
      container.innerHTML = `
        <div class="rbx-panel p-6 text-center space-y-3">
          <div class="text-sm font-bold text-[#b91c1c]">Failed to load People directory</div>
          <p class="text-xs text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
          <button id="ppl-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
        </div>
      `;
      container.querySelector('#ppl-retry')?.addEventListener('click', () => { load(); });
      return;
    }
    if (disposed || isStale?.() || mySeq !== innerSeq) return;

    if (cancelPeopleHydrate) {
      cancelPeopleHydrate();
      cancelPeopleHydrate = null;
    }
    const peopleSpecs = new Map<string, AvatarHydrationSpec>();
    let pplAvatarSeq = 0;
    const avatarImgTag = (avatar: UserPublicSummary['avatar'], customPixels: number[] | null | undefined, cls: string) => {
      const cached = getCachedAvatarPortrait(avatar, 'bust', customPixels);
      const key = `ppl-av-${pplAvatarSeq++}`;
      if (!cached) peopleSpecs.set(key, { cfg: avatar, mode: 'bust', customPixels });
      return `<img ${cached ? '' : `data-avatar-key="${key}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="${cls}" />`;
    };

    const { friends, incoming, outgoing } = platformApi.friendsData;
    const friendIds = new Set(friends.map((f) => f.id));
    const selfId = platformApi.currentUser?.id;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 class="text-xl font-bold text-[#16202c]">People &amp; Friends</h1>
            <p class="text-xs text-rb-text-3">Find Roadblocks players, manage Friend Requests, and join friends in live servers.</p>
          </div>
          <form id="ppl-search-form" class="flex gap-2">
            <input id="ppl-search-in" type="search" aria-label="Search username" value="${esc(query)}" placeholder="Search username..."
              class="rb-input px-3 py-1.5 text-xs w-52" />
            <button type="submit" class="rbx-btn-blue px-3.5 py-1.5 rounded text-xs">Search</button>
          </form>
        </div>

        ${incoming.length > 0 ? `
          <section class="rbx-panel overflow-hidden border-rb-blue">
            <div class="rbx-panel-header px-4 py-2 text-sm text-rb-blue-dark">Incoming Friend Requests (${incoming.length})</div>
            <div class="p-3.5 space-y-2">
              ${incoming.map((req) => `
                <div class="rbx-subpanel p-2.5 flex items-center justify-between gap-3">
                  <button type="button" class="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group" data-open-user="${esc(req.user.username)}">
                    ${avatarImgTag(req.user.avatar, req.user.customTShirtPixels, 'w-10 h-10 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0 object-cover')}
                    <div class="min-w-0">
                      <div class="text-xs font-bold text-rb-blue group-hover:underline truncate">${esc(req.user.username)}</div>
                      <div class="text-[11px] text-rb-text-3 truncate">${esc(req.user.statusBlurb)}</div>
                    </div>
                  </button>
                  <div class="flex gap-1.5 shrink-0">
                    <button data-fr-acc="${esc(req.requestId)}" type="button" class="rbx-btn-play px-3 py-1 rounded text-xs">Accept</button>
                    <button data-fr-dec="${esc(req.requestId)}" type="button" class="rbx-btn-grey px-3 py-1 rounded text-xs">Decline</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${outgoing.length > 0 ? `
          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Sent Friend Requests (${outgoing.length})</div>
            <div class="p-3.5 space-y-2">
              ${outgoing.map((req) => `
                <div class="rbx-subpanel p-2.5 flex items-center justify-between gap-3">
                  <button type="button" class="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group" data-open-user="${esc(req.user.username)}">
                    ${avatarImgTag(req.user.avatar, req.user.customTShirtPixels, 'w-9 h-9 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0 object-cover')}
                    <div class="min-w-0">
                      <div class="text-xs font-bold text-rb-blue group-hover:underline truncate">${esc(req.user.username)}</div>
                      ${req.user.statusBlurb ? `<div class="text-[11px] text-rb-text-3 truncate">${esc(req.user.statusBlurb)}</div>` : ''}
                    </div>
                  </button>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <span class="rb-badge rb-badge-slate">Pending</span>
                    <button data-fr-cancel="${esc(req.requestId)}" data-fr-user="${esc(req.user.username)}" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px] text-[#b91c1c]">Cancel</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        <section class="rbx-panel p-4">
          ${users.length === 0
            ? `<div class="rbx-subpanel p-6 text-center text-xs text-rb-text-3">No players found${query ? ` matching "${esc(query)}"` : ''}.</div>`
            : `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                ${users.map((u) => renderPersonCard(u, selfId, friendIds.has(u.id), peopleSpecs, `ppl-card-${pplAvatarSeq++}`)).join('')}
              </div>`}
        </section>

        ${blockedUsers.length > 0 ? `
          <section class="rbx-panel overflow-hidden" id="ppl-blocked-section">
            <div class="rbx-panel-header px-4 py-2 text-sm">Blocked Users (${blockedUsers.length})</div>
            <div class="p-3.5 space-y-2">
              ${blockedUsers.map((bu) => `
                <div class="rbx-subpanel p-2.5 flex items-center justify-between gap-3">
                  <button type="button" class="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group" data-open-user="${esc(bu.username)}">
                    ${avatarImgTag(bu.avatar, bu.customTShirtPixels, 'w-9 h-9 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0 object-cover')}
                    <div class="min-w-0">
                      <div class="text-xs font-bold text-rb-blue group-hover:underline truncate">${esc(bu.username)}</div>
                      <span class="rb-badge rb-badge-slate">Blocked</span>
                    </div>
                  </button>
                  <button data-unblock-user="${esc(bu.username)}" type="button" class="rbx-btn-grey px-3 py-1 rounded text-xs shrink-0">Unblock</button>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}
      </div>
    `;

    if (peopleSpecs.size > 0) {
      cancelPeopleHydrate = hydrateAvatarImages(container, peopleSpecs);
    }

    const searchForm = container.querySelector<HTMLFormElement>('#ppl-search-form');
    searchForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = searchForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn?.disabled) return;
      query = (container.querySelector('#ppl-search-in') as HTMLInputElement).value.trim();
      const origLabel = submitBtn?.textContent || 'Search';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Searching...';
      }
      try {
        await load();
      } finally {
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = origLabel;
        }
      }
    });
    container.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
      const open = () => cb.onOpenUser(el.dataset.openUser!);
      el.addEventListener('click', open);
      bindKeyActivate(el, open);
    });
    container.querySelectorAll<HTMLButtonElement>('[data-add-friend]').forEach((b) => {
      b.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (b.disabled) return;
        if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        try {
          await platformApi.sendFriendRequest(b.dataset.addFriend!);
          if (isStale?.() || mySeq !== innerSeq) return;
          cb.onToast(`Friend Request sent to ${b.dataset.addFriend}!`);
          load();
        } catch (err) {
          cb.onToast((err as Error).message);
        } finally {
          if (b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
          }
        }
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-join-friend]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.onJoinWsRoom(b.dataset.joinPlace!, b.dataset.joinFriend!);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-fr-acc]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        try {
          await platformApi.respondFriendRequest(b.dataset.frAcc!, 'accept');
          if (isStale?.() || mySeq !== innerSeq) return;
          cb.onToast('Friend Request accepted!');
          load();
        } catch (err) {
          cb.onToast((err as Error).message);
        } finally {
          if (b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
          }
        }
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-fr-dec]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        try {
          await platformApi.respondFriendRequest(b.dataset.frDec!, 'decline');
          if (isStale?.() || mySeq !== innerSeq) return;
          load();
        } catch (err) {
          cb.onToast((err as Error).message);
        } finally {
          if (b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
          }
        }
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-fr-cancel]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        const reqId = b.dataset.frCancel!;
        const uname = b.dataset.frUser || 'this player';
        if (!(await rbConfirm('Cancel Friend Request', `Cancel your pending friend request to ${uname}?`, 'Cancel Request', true))) return;
        if (isStale?.() || mySeq !== innerSeq || !b.isConnected) return;
        if (b.disabled) return;
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        const apiExt = platformApi as unknown as { cancelFriendRequest?: (id: string) => Promise<void> };
        try {
          if (typeof apiExt.cancelFriendRequest === 'function') {
            await apiExt.cancelFriendRequest(reqId);
          } else {
            await platformApi.respondFriendRequest(reqId, 'decline');
          }
          if (isStale?.() || mySeq !== innerSeq) return;
          cb.onToast(`Cancelled friend request to ${uname}.`);
          load();
        } catch (err) {
          cb.onToast((err as Error).message || 'Failed to cancel friend request.');
        } finally {
          if (b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
          }
        }
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-unblock-user]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        const uname = b.dataset.unblockUser!;
        const origLabel = b.textContent || 'Unblock';
        b.disabled = true;
        let succeeded = false;
        try {
          if (!(await rbConfirm('Unblock User', `Unblock ${uname}? They will be able to message and send friend requests to you again.`, 'Unblock'))) return;
          if (disposed || isStale?.() || mySeq !== innerSeq) return;
          b.setAttribute('aria-busy', 'true');
          b.textContent = 'Unblocking...';
          await platformApi.unblockUser(uname);
          succeeded = true;
          if (disposed || isStale?.() || mySeq !== innerSeq) return;
          cb.onToast(`Unblocked ${uname}.`);
          load();
        } catch (err) {
          if (!disposed && !isStale?.() && mySeq === innerSeq) {
            cb.onToast((err as Error).message || 'Failed to unblock user.');
          }
        } finally {
          if (!succeeded && b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
            b.textContent = origLabel;
          }
        }
      });
    });
  };
  await load();
  return () => {
    disposed = true;
    cancelPeopleHydrate?.();
    cancelPeopleHydrate = null;
  };
}

function renderPersonCard(
  u: UserPublicSummary,
  selfId: string | undefined,
  isFriend: boolean,
  specs: Map<string, AvatarHydrationSpec>,
  avatarKey: string
): string {
  const cached = getCachedAvatarPortrait(u.avatar, 'bust', u.customTShirtPixels);
  if (!cached) specs.set(avatarKey, { cfg: u.avatar, mode: 'bust', customPixels: u.customTShirtPixels });
  const isOutgoing = platformApi.friendsData.outgoing.some(
    (o) => o.user.username.toLowerCase() === u.username.toLowerCase()
  );
  const badge = u.isOfficial
    ? `<span class="text-rb-sm font-bold text-rb-blue-dark">Official Account</span>`
    : u.presence.status === 'playing'
      ? `<span class="text-rb-sm font-bold text-[#15803d] inline-flex items-center gap-1"><span class="rb-dot"></span>Playing ${esc(u.presence.placeTitle || u.presence.placeId || 'Place')}</span>`
      : u.presence.status === 'online'
        ? `<span class="text-rb-sm font-bold text-rb-blue inline-flex items-center gap-1"><span class="rb-dot"></span>Online</span>`
        : `<span class="text-rb-sm font-bold text-rb-text-3 inline-flex items-center gap-1"><span class="rb-dot rb-dot-hollow"></span>Offline</span>`;

  return `
    <div class="rbx-subpanel p-3 flex items-center justify-between gap-2.5 hover:border-rb-blue">
      <button type="button" data-open-user="${esc(u.username)}" class="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer group">
        <img ${cached ? '' : `data-avatar-key="${esc(avatarKey)}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-12 h-12 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0 object-cover" />
        <div class="min-w-0">
          <div class="text-xs font-bold text-[#143d70] truncate flex items-center gap-1">
            <span class="group-hover:underline truncate">${esc(u.username)}</span>
            ${u.isOfficial ? '<span class="rb-official-pill">OFFICIAL</span>' : ''}
          </div>
          <div>${badge}</div>
          <div class="text-[11px] text-rb-text-3 truncate tabular-nums">${u.isOfficial ? esc(u.statusBlurb) : `${u.stats.totalWins} Wins · ${u.stats.totalKos} KOs`}</div>
        </div>
      </button>
      <div class="flex flex-col gap-1 shrink-0">
        ${u.presence.status === 'playing' && u.presence.roomId
          ? `<button data-join-friend="${esc(u.presence.roomId)}" data-join-place="${esc(u.presence.placeId || 'crossroads')}" type="button" class="rbx-btn-play px-2.5 py-1 rounded text-[11px]">Join</button>`
          : ''
        }
        ${!u.isOfficial && selfId !== u.id && !isFriend
          ? (isOutgoing
              ? `<button type="button" disabled class="rbx-btn-grey px-2.5 py-1 rounded text-[11px] opacity-60 cursor-not-allowed">Request Sent</button>`
              : `<button data-add-friend="${esc(u.username)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-[11px]">+ Friend</button>`)
          : isFriend ? `<span class="text-rb-sm font-bold text-rb-success text-center inline-flex items-center justify-center gap-1">Friends ${uiIcon('check', 'w-3.5 h-3.5')}</span>` : ''
        }
      </div>
    </div>
  `;
}

export async function renderUserProfileView(
  container: HTMLElement,
  username: string,
  cb: SocialCallbacks,
  isStale?: () => boolean
): Promise<(() => void) | void> {
  let disposed = false;
  let cancelProfileHydrate: (() => void) | null = null;
  const checkStale = () => disposed || Boolean(isStale?.());

  const load = async (): Promise<void> => {
  let user: UserPublicSummary | null = null;
  let createdPlaces: PublishedPlaceSummary[] = [];
  let createdItems: CustomCatalogItem[] = [];
  let friends: UserPublicSummary[] = [];
  let favoriteIds: string[] = [];
  let isOfflineSelf = false;

  if (platformApi.isOnline()) {
    try {
      const data = await platformApi.fetchUserProfile(username);
      if (checkStale()) return;
      if (data) {
        user = data.user;
        createdPlaces = data.createdPlaces;
        createdItems = data.createdItems;
        friends = data.friends;
        const profileFavs = (data as { favorites?: string[] }).favorites
          ?? (data.user as { favorites?: string[] }).favorites;
        if (Array.isArray(profileFavs)) {
          favoriteIds = profileFavs;
        } else if (platformApi.currentUser?.id === data.user.id) {
          favoriteIds = platformApi.currentUser.favorites || [];
        }
      }
    } catch (err) {
      if (checkStale()) return;
      container.innerHTML = `
        <div class="rbx-panel p-6 text-center space-y-3">
          <div class="text-sm font-bold text-[#b91c1c]">Failed to load Player Profile</div>
          <p class="text-xs text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
          <button id="up-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
        </div>
      `;
      container.querySelector('#up-retry')?.addEventListener('click', () => { void load(); });
      return;
    }
  }
  if (checkStale()) return;

  // Offline Sandbox self-profile support
  if (!user && platformApi.isOfflineMode()) {
    const local = store.get();
    if (local.username.toLowerCase() === username.toLowerCase()) {
      isOfflineSelf = true;
      const localCreatedAt = (local as { createdAt?: number }).createdAt || OFFICIAL_FOUNDING_TS;
      user = {
        id: 'offline-self',
        username: local.username,
        isOfficial: false,
        createdAt: localCreatedAt,
        bio: 'Local Offline Sandbox profile.',
        statusBlurb: 'Playing in Offline Sandbox',
        avatar: local.avatar,
        customTShirtId: local.customTShirtId,
        customTShirtPixels: local.customTShirtPixels,
        badges: local.badges,
        stats: local.stats,
        presence: { status: 'online' },
      };
      createdPlaces = platformApi.getVisibleCommunityPlaces();
      createdItems = platformApi.getVisibleCustomCatalog();
      favoriteIds = local.favorites || [];
    }
  }

  // Fallback for official accounts (Roadblocks, Klautthe, Jemni) so their profiles work in Offline Sandbox too!
  if (!user) {
    const off = OFFICIAL_ACCOUNTS.find((a) => a.username.toLowerCase() === username.toLowerCase());
    if (off) {
      user = {
        id: off.id,
        username: off.username,
        isOfficial: true,
        createdAt: OFFICIAL_FOUNDING_TS,
        bio: off.bio,
        statusBlurb: off.statusBlurb,
        avatar: off.avatar,
        customTShirtId: null,
        customTShirtPixels: null,
        badges: {},
        stats: { totalWins: 0, totalKos: 0, roundsPlayed: 0, obbyBestSec: null, visitsByPlace: {}, recentlyPlayed: [] },
        presence: { status: 'offline' },
      };
    }
  }

  if (!user) {
    container.innerHTML = `<div class="rbx-panel p-6 text-center text-sm font-bold text-rb-text-3">Player "${esc(username)}" not found.</div>`;
    return;
  }

  const isSelf = isOfflineSelf || platformApi.currentUser?.id === user.id;
  const isFriend = !isOfflineSelf && platformApi.friendsData.friends.some((f) => f.id === user!.id);
  const isOutgoing = !isOfflineSelf && platformApi.friendsData.outgoing.some(
    (o) => o.user.username.toLowerCase() === user!.username.toLowerCase()
  );
  let isBlocked = false;
  if (!isOfflineSelf && !isSelf && !user.isOfficial && platformApi.isOnline() && platformApi.currentUser) {
    try {
      const blockedRes = await platformApi.fetchBlockedUsers();
      if (isStale?.()) return;
      const targetId = user.id;
      const targetLower = user.username.toLowerCase();
      isBlocked = blockedRes.blockedUserIds.includes(targetId)
        || blockedRes.blockedUsers.some((b) => b.id === targetId || b.username.toLowerCase() === targetLower);
    } catch {
      isBlocked = false;
    }
  }
  const profileSpecs = new Map<string, AvatarHydrationSpec>();
  const cachedFullPortrait = getCachedAvatarPortrait(user.avatar, 'full', user.customTShirtPixels);
  if (!cachedFullPortrait) {
    profileSpecs.set('up-main-portrait', { cfg: user.avatar, mode: 'full', customPixels: user.customTShirtPixels, priority: 'high' });
  }
  const totalVisits = Object.values(user.stats.visitsByPlace || {}).reduce((a, b) => a + b, 0);
  const unlockedBadges = ALL_BADGES.filter((b) => user!.badges[b.id]);

  // Resolve Favorite Places against official + visible community/offline places
  const visibleCommunity = platformApi.getVisibleCommunityPlaces();
  const favoritePlaces: Array<{ id: string; title: string; genre: string; thumb: string | null }> = [];
  const seenFav = new Set<string>();
  for (const id of favoriteIds) {
    if (seenFav.has(id)) continue;
    seenFav.add(id);
    const official = (PLACE_BY_ID as Record<string, (typeof PLACES)[number] | undefined>)[id];
    if (official) {
      favoritePlaces.push({ id: official.id, title: official.title, genre: official.genre, thumb: getCachedPlaceThumb(official.id, 0) });
      continue;
    }
    const comm = visibleCommunity.find((p) => p.id === id);
    if (comm) {
      favoritePlaces.push({ id: comm.id, title: comm.title, genre: comm.genre, thumb: comm.thumbDataUrl || null });
    }
  }

  // Official owned catalogs for Roadblocks / Klautthe / Jemni
  const lower = user.username.toLowerCase();
  const officialOwnedPlaces = lower === 'roadblocks' ? PLACES : [];
  const officialCatalogCards: Array<{ key: string; name: string; priceLabel: string; avatar: typeof user.avatar; mode: 'bust' | 'full' }> = [];
  const mannequin = defaultAvatar();
  if (lower === 'klautthe') {
    for (const h of HAT_DEFS) if (h.id > 0) officialCatalogCards.push({ key: `hat:${h.id}`, name: h.name, priceLabel: h.bundleOnly ? 'Bundle Only' : formatItemPrice(h), avatar: { ...mannequin, hat: h.id }, mode: h.portraitMode ?? 'bust' });
    for (const t of TSHIRT_DEFS) if (t.id > 0) officialCatalogCards.push({ key: `tshirt:${t.id}`, name: t.name, priceLabel: t.bundleOnly ? 'Bundle Only' : formatItemPrice(t), avatar: { ...mannequin, tshirt: t.id }, mode: 'full' });
    for (const b of BUNDLE_DEFS) officialCatalogCards.push({ key: `bundle:${b.id}`, name: b.name, priceLabel: formatItemPrice(b), avatar: { ...b.colors, hat: b.hatId, face: b.faceId, tshirt: b.tshirtId }, mode: 'full' });
  } else if (lower === 'jemni') {
    for (const f of FACE_DEFS) if (f.id > 0) officialCatalogCards.push({ key: `face:${f.id}`, name: f.name, priceLabel: f.bundleOnly ? 'Bundle Only' : formatItemPrice(f), avatar: { ...mannequin, face: f.id }, mode: 'bust' });
  }

  const statusHtml = user.isOfficial
    ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#dbeafe] border border-[#2563eb] text-[#1e40af] text-xs font-bold">OFFICIAL ROADBLOCKS ACCOUNT</span>`
    : isOfflineSelf
      ? `<span class="rb-badge rb-badge-slate">Offline Sandbox</span>`
      : user.presence.status === 'playing'
        ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#dcfce7] border border-[#22c55e] text-[#15803d] text-xs font-bold">
             <span class="rb-dot"></span>Playing ${esc(user.presence.placeTitle || user.presence.placeId || 'Place')}
           </span>
           ${user.presence.roomId ? `<button id="up-join-game" type="button" class="rbx-btn-play px-4 py-1 rounded text-xs">Join Game</button>` : ''}`
        : user.presence.status === 'online'
          ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#dbeafe] border border-[#3b82f6] text-[#1d4ed8] text-xs font-bold"><span class="rb-dot"></span>Online</span>`
          : `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#e2e8f0] text-[#475569] text-xs font-bold"><span class="rb-dot rb-dot-hollow"></span>Offline</span>`;

  const obbyPbLabel = user.stats.obbyBestSec != null ? `${user.stats.obbyBestSec.toFixed(1)}s` : '—';

  container.innerHTML = `
    <div class="space-y-4">
      <section class="rbx-panel p-5 grid grid-cols-1 md:grid-cols-12 gap-5">
        <div class="md:col-span-4 flex flex-col items-center gap-3">
          <div class="w-56 h-56 rounded border border-[#aeb7c4] bg-gradient-to-b from-[#98c8f2] to-[#d9ebfa] overflow-hidden">
            <img ${cachedFullPortrait ? '' : 'data-avatar-key="up-main-portrait"'} src="${cachedFullPortrait || AVATAR_PLACEHOLDER_SVG}" alt="${esc(user.username)}" class="w-full h-full object-cover" />
          </div>
          <div class="text-xs italic text-[#475569] text-center">"${esc(user.statusBlurb)}"</div>
        </div>

        <div class="md:col-span-8 flex flex-col justify-between gap-4">
          <div class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <h1 class="text-2xl font-bold text-[#16202c]">${esc(user.username)}</h1>
                ${user.isOfficial ? '<span class="rb-official-pill">OFFICIAL</span>' : ''}
              </div>
              <div class="flex flex-wrap items-center gap-2">
                ${statusHtml}
                ${!user.isOfficial && !isSelf && !isFriend && !isBlocked && platformApi.isOnline()
                  ? (isOutgoing
                      ? `<button id="up-cancel-fr" type="button" class="rbx-btn-grey px-3 py-1 rounded text-xs text-[#b91c1c]">Cancel Request</button>`
                      : `<button id="up-add-fr" type="button" class="rbx-btn-blue px-3.5 py-1 rounded text-xs">+ Add Friend</button>`)
                  : ''}
                ${isFriend ? `<span class="text-xs font-bold text-rb-success px-2 inline-flex items-center gap-1">Friends ${uiIcon('check', 'w-3.5 h-3.5')}</span><button id="up-unfriend" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs text-[#b91c1c]">Unfriend</button>` : ''}
                ${!user.isOfficial && !isSelf && !isBlocked && platformApi.isOnline() ? `<button id="up-msg-user" type="button" class="rbx-btn-grey px-3 py-1 rounded text-xs inline-flex items-center gap-1">${uiIcon('mail')} Message</button>` : ''}
                ${!user.isOfficial && !isSelf && !isBlocked && platformApi.isOnline() ? `<button id="up-trade-user" type="button" class="rbx-btn-play px-3 py-1 rounded text-xs">Trade</button>` : ''}
                ${!user.isOfficial && !isSelf && platformApi.isOnline() && platformApi.currentUser
                  ? (isBlocked
                      ? `<span class="rb-badge rb-badge-slate">Blocked</span><button id="up-unblock-user" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs">Unblock</button>`
                      : `<button id="up-block-user" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs text-[#b91c1c]">Block</button>`)
                  : ''}
              </div>
            </div>

            <div class="rbx-subpanel p-3 text-xs space-y-2">
              <div class="font-bold text-rb-blue-dark">About ${esc(user.username)}</div>
              ${isOfflineSelf
                ? `<form id="prof-offline-rename-form" class="space-y-2">
                     <label for="prof-offline-name-in" class="block text-[11px] font-bold text-[#354354]">Edit Username</label>
                     <div class="flex flex-wrap items-center gap-2">
                       <input id="prof-offline-name-in" type="text" minlength="2" maxlength="20" required value="${esc(user.username)}" placeholder="Enter username..." class="rb-input px-2.5 py-1 text-xs flex-1 min-w-[160px]" />
                       <button type="submit" class="rbx-btn-blue px-3 py-1 rounded text-xs">Save Name</button>
                     </div>
                     <div class="text-[11px] text-rb-text-3">2-20 characters. Saved locally for Offline Sandbox.</div>
                   </form>`
                : isSelf
                  ? `<form id="up-bio-form" class="space-y-2">
                       <input id="up-status-in" type="text" aria-label="Status blurb" maxlength="140" value="${esc(user.statusBlurb)}" placeholder="Status Blurb..." class="w-full rb-input px-2 py-1" />
                       <textarea id="up-bio-in" rows="2" aria-label="About me" maxlength="300" class="w-full rb-input px-2 py-1">${esc(user.bio)}</textarea>
                       <button type="submit" class="rbx-btn-blue px-3 py-1 rounded text-xs">Save Profile</button>
                     </form>
                     <details class="pt-2 border-t border-[#d8e0eb]">
                       <summary class="font-bold text-rb-blue-dark cursor-pointer select-none">Change Password</summary>
                       <form id="up-pass-form" class="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                         <input id="up-pass-cur" type="password" aria-label="Current password" required minlength="4" autocomplete="current-password" placeholder="Current password" class="rb-input px-2 py-1 text-xs" />
                         <input id="up-pass-new" type="password" aria-label="New password" required minlength="6" autocomplete="new-password" placeholder="New password (6+ chars)" class="rb-input px-2 py-1 text-xs" />
                         <button type="submit" class="rbx-btn-grey px-3 py-1 rounded text-xs font-bold">Update Password</button>
                       </form>
                     </details>`
                  : `<p class="text-[#354354] leading-relaxed">${esc(user.bio)}</p>`
              }
            </div>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-y-2.5 border-t border-[#cfd6e0] pt-3 text-center">
            <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Joined</div><div class="text-xs font-bold tabular-nums">${new Date(user.createdAt).toLocaleDateString()}</div></div>
            <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Place Visits</div><div class="text-xs font-bold tabular-nums">${totalVisits}</div></div>
            <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Rounds</div><div class="text-xs font-bold tabular-nums">${user.stats.roundsPlayed}</div></div>
            <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Total Wins</div><div class="text-xs font-bold text-rb-blue-dark tabular-nums">${user.stats.totalWins}</div></div>
            <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Total KOs</div><div class="text-xs font-bold text-[#c4281c] tabular-nums">${user.stats.totalKos}</div></div>
            <div><div class="text-rb-sm font-bold uppercase text-[#5c6a7c]">Obby PB</div><div class="text-xs font-bold text-[#15803d] tabular-nums">${esc(obbyPbLabel)}</div></div>
          </div>
        </div>
      </section>

      ${officialOwnedPlaces.length > 0 ? `
        <section class="rbx-panel overflow-hidden">
          <div class="rbx-panel-header px-4 py-2 text-sm">Official Places (${officialOwnedPlaces.length})</div>
          <div class="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            ${officialOwnedPlaces.map((p) => {
              const thumb = getCachedPlaceThumb(p.id, 0);
              return `
                <div class="rbx-subpanel overflow-hidden cursor-pointer hover:border-rb-blue" role="button" tabindex="0" data-open-place="${esc(p.id)}">
                  <div class="aspect-video bg-[#cdd6e0] border-b border-[#c3cbd6] overflow-hidden">
                    ${thumb ? `<img src="${esc(thumb)}" alt="${esc(p.title)}" class="w-full h-full object-cover" />` : `<div class="w-full h-full flex items-center justify-center text-xs text-rb-text-3">${esc(p.title)}</div>`}
                  </div>
                  <div class="p-2.5">
                    <div class="text-xs font-bold text-[#143d70] truncate">${esc(p.title)}</div>
                    <div class="text-[11px] text-rb-text-3">${esc(p.genre)}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      ` : ''}

      ${officialCatalogCards.length > 0 ? `
        <section class="rbx-panel overflow-hidden">
          <div class="rbx-panel-header px-4 py-2 text-sm">Official Catalog Items (${officialCatalogCards.length})</div>
          <div class="p-4 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            ${officialCatalogCards.map((it, idx) => {
              const cacheKey = `catalog:${it.key}`;
              const cached = getCachedAvatarPortrait(it.avatar, it.mode, null, cacheKey);
              const avKey = `up-cat-${idx}`;
              if (!cached) profileSpecs.set(avKey, { cfg: it.avatar, mode: it.mode, cacheKey });
              return `
              <div class="rbx-subpanel p-2 text-center cursor-pointer hover:border-rb-blue" role="button" tabindex="0" data-open-item="${esc(it.key)}">
                <img ${cached ? '' : `data-avatar-key="${avKey}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="${esc(it.name)}" class="w-16 h-16 mx-auto rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] object-cover" />
                <div class="text-[11px] font-bold text-[#143d70] truncate mt-1">${esc(it.name)}</div>
                <div class="text-rb-sm font-bold text-rb-warning">${esc(it.priceLabel)}</div>
              </div>
            `;
            }).join('')}
          </div>
        </section>
      ` : ''}

      ${!user.isOfficial ? `
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Friends (${friends.length})</div>
            <div class="p-3.5 grid grid-cols-3 sm:grid-cols-4 gap-2.5">
              ${friends.length === 0
                ? `<div class="col-span-full text-xs text-rb-text-3">No friends yet.</div>`
                : friends.map((f, idx) => {
                    const cached = getCachedAvatarPortrait(f.avatar, 'bust', f.customTShirtPixels);
                    const avKey = `up-fr-${idx}`;
                    if (!cached) profileSpecs.set(avKey, { cfg: f.avatar, mode: 'bust', customPixels: f.customTShirtPixels });
                    return `
                    <div class="rbx-subpanel p-2 text-center cursor-pointer hover:border-rb-blue" role="button" tabindex="0" data-open-user="${esc(f.username)}">
                      <img ${cached ? '' : `data-avatar-key="${avKey}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-12 h-12 mx-auto rounded-xs border border-[#aeb7c4] bg-[#9ec5eb]" />
                      <div class="text-[11px] font-bold text-[#143d70] truncate mt-1">${esc(f.username)}</div>
                    </div>
                  `;
                  }).join('')
              }
            </div>
          </section>

          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Badges (${unlockedBadges.length})</div>
            <div class="p-3.5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
              ${unlockedBadges.length === 0
                ? `<div class="col-span-full text-xs text-rb-text-3">No badges unlocked yet.</div>`
                : unlockedBadges.map((b) => (
                    b.placeId
                      ? `<button type="button" data-open-place="${esc(b.placeId)}" title="${esc(b.desc)}" class="rbx-subpanel p-2 text-center cursor-pointer hover:border-rb-blue w-full group">
                           <img src="${generateBadgeIcon(b, true)}" alt="${esc(b.name)}" class="w-11 h-11 mx-auto" />
                           <div class="text-rb-sm font-bold text-[#143d70] group-hover:underline truncate mt-1">${esc(b.name)}</div>
                           <div class="text-[11px] text-rb-text-3 truncate mt-0.5">${esc(b.desc)}</div>
                         </button>`
                      : `<div title="${esc(b.desc)}" class="rbx-subpanel p-2 text-center">
                           <img src="${generateBadgeIcon(b, true)}" alt="${esc(b.name)}" class="w-11 h-11 mx-auto" />
                           <div class="text-rb-sm font-bold text-[#16202c] truncate mt-1">${esc(b.name)}</div>
                           <div class="text-[11px] text-rb-text-3 truncate mt-0.5">${esc(b.desc)}</div>
                         </div>`
                  )).join('')
              }
            </div>
          </section>
        </div>

        ${favoritePlaces.length > 0 ? `
          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Favorite Places (${favoritePlaces.length})</div>
            <div class="p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              ${favoritePlaces.map((p) => `
                <button type="button" data-open-place="${esc(p.id)}" class="rbx-subpanel overflow-hidden text-left cursor-pointer hover:border-rb-blue group">
                  <div class="aspect-video bg-[#cdd6e0] border-b border-[#c3cbd6] overflow-hidden">
                    ${p.thumb ? `<img src="${esc(p.thumb)}" alt="${esc(p.title)}" class="w-full h-full object-cover" />` : `<div class="w-full h-full flex items-center justify-center text-xs text-rb-text-3">${esc(p.title)}</div>`}
                  </div>
                  <div class="p-2.5">
                    <div class="text-xs font-bold text-[#143d70] group-hover:underline truncate">${esc(p.title)}</div>
                    <div class="text-[11px] text-rb-text-3">${esc(p.genre)}</div>
                  </div>
                </button>
              `).join('')}
            </div>
          </section>
        ` : ''}

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Created Places (${createdPlaces.length})</div>
            <div class="p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
              ${createdPlaces.length === 0
                ? `<div class="col-span-full text-xs text-rb-text-3">No Studio Places published yet.</div>`
                : createdPlaces.map((p) => `
                    <div class="rbx-subpanel overflow-hidden cursor-pointer hover:border-rb-blue" role="button" tabindex="0" data-open-place="${esc(p.id)}">
                      ${p.thumbDataUrl ? `<img src="${esc(p.thumbDataUrl)}" alt="${esc(p.title)}" class="w-full aspect-video object-cover border-b border-[#c3cbd6]" />` : ''}
                      <div class="p-2 text-xs font-bold text-[#143d70] truncate">${esc(p.title)}</div>
                    </div>
                  `).join('')
              }
            </div>
          </section>

          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Created Catalog Items (${createdItems.length})</div>
            <div class="p-3.5 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              ${createdItems.length === 0
                ? `<div class="col-span-full text-xs text-rb-text-3">No Catalog items published yet.</div>`
                : createdItems.map((it) => `
                    <div class="rbx-subpanel p-2 text-center cursor-pointer hover:border-rb-blue" role="button" tabindex="0" data-open-item="custom-tshirt:${esc(it.id)}">
                      <canvas data-up-px="${esc(it.id)}" width="56" height="56" class="w-14 h-14 mx-auto border border-[#aeb7c4] bg-white rounded-xs" style="image-rendering:pixelated"></canvas>
                      <div class="text-[11px] font-bold text-[#143d70] truncate mt-1">${esc(it.name)}</div>
                      <div class="text-rb-sm font-bold text-rb-warning tabular-nums">${it.priceTix === 0 ? 'Free' : `${it.priceTix} Tix`}</div>
                    </div>
                  `).join('')
              }
            </div>
          </section>
        </div>
      ` : ''}
    </div>
  `;

  container.querySelector('#up-join-game')?.addEventListener('click', () => {
    if (user?.presence.roomId && user.presence.placeId) {
      cb.onJoinWsRoom(user.presence.placeId, user.presence.roomId);
    }
  });
  const addFrBtn = container.querySelector<HTMLButtonElement>('#up-add-fr');
  addFrBtn?.addEventListener('click', async () => {
    if (addFrBtn.disabled) return;
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    const origText = addFrBtn.textContent || '+ Add Friend';
    addFrBtn.disabled = true;
    addFrBtn.setAttribute('aria-busy', 'true');
    addFrBtn.textContent = 'Sending...';
    try {
      await platformApi.sendFriendRequest(user!.username);
      if (isStale?.()) return;
      addFrBtn.removeAttribute('aria-busy');
      addFrBtn.textContent = 'Request Sent';
      cb.onToast(`Friend Request sent to ${user!.username}!`);
    } catch (err) {
      addFrBtn.disabled = false;
      addFrBtn.removeAttribute('aria-busy');
      addFrBtn.textContent = origText;
      cb.onToast((err as Error).message || 'Failed to send friend request.');
    }
  });
  container.querySelector('#up-unfriend')?.addEventListener('click', async () => {
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    if (!(await rbConfirm('Unfriend', `Remove ${user!.username} from your Friends list?`, 'Unfriend', true))) return;
    if (isStale?.()) return;
    try {
      await platformApi.removeFriend(user!.username);
      if (isStale?.()) return;
      cb.onToast(`Removed ${user!.username} from Friends.`);
      renderUserProfileView(container, username, cb, isStale);
    } catch (err) {
      cb.onToast((err as Error).message);
    }
  });
  container.querySelector('#up-msg-user')?.addEventListener('click', () => {
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    cb.onOpenMessages?.(user!.username);
  });
  const cancelFrBtn = container.querySelector<HTMLButtonElement>('#up-cancel-fr');
  cancelFrBtn?.addEventListener('click', async () => {
    if (cancelFrBtn.disabled) return;
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    const outReq = platformApi.friendsData.outgoing.find((o) => o.user.username.toLowerCase() === user!.username.toLowerCase());
    if (!outReq) return;
    const origLabel = cancelFrBtn.textContent || 'Cancel Request';
    cancelFrBtn.disabled = true;
    let succeeded = false;
    try {
      if (!(await rbConfirm('Cancel Friend Request', `Cancel your pending friend request to ${user!.username}?`, 'Cancel Request', true))) return;
      if (checkStale()) return;
      cancelFrBtn.setAttribute('aria-busy', 'true');
      cancelFrBtn.textContent = 'Cancelling...';
      const apiExt = platformApi as unknown as { cancelFriendRequest?: (id: string) => Promise<void> };
      if (typeof apiExt.cancelFriendRequest === 'function') await apiExt.cancelFriendRequest(outReq.requestId);
      else await platformApi.respondFriendRequest(outReq.requestId, 'decline');
      succeeded = true;
      if (checkStale()) return;
      cb.onToast(`Cancelled friend request to ${user!.username}.`);
      void load();
    } catch (err) {
      if (!checkStale()) cb.onToast((err as Error).message || 'Failed to cancel friend request.');
    } finally {
      if (!succeeded && cancelFrBtn.isConnected) {
        cancelFrBtn.disabled = false;
        cancelFrBtn.removeAttribute('aria-busy');
        cancelFrBtn.textContent = origLabel;
      }
    }
  });
  const blockBtn = container.querySelector<HTMLButtonElement>('#up-block-user');
  blockBtn?.addEventListener('click', async () => {
    if (blockBtn.disabled) return;
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    const origLabel = blockBtn.textContent || 'Block';
    blockBtn.disabled = true;
    let succeeded = false;
    try {
      if (!(await rbConfirm('Block User', `Block ${user!.username}? They will no longer be able to message or send requests to you.`, 'Block', true))) return;
      if (checkStale()) return;
      blockBtn.setAttribute('aria-busy', 'true');
      blockBtn.textContent = 'Blocking...';
      await platformApi.blockUser(user!.username);
      succeeded = true;
      if (checkStale()) return;
      cb.onToast(`Blocked ${user!.username}.`);
      void load();
    } catch (err) {
      if (!checkStale()) cb.onToast((err as Error).message || 'Failed to block user.');
    } finally {
      if (!succeeded && blockBtn.isConnected) {
        blockBtn.disabled = false;
        blockBtn.removeAttribute('aria-busy');
        blockBtn.textContent = origLabel;
      }
    }
  });
  const unblockBtn = container.querySelector<HTMLButtonElement>('#up-unblock-user');
  unblockBtn?.addEventListener('click', async () => {
    if (unblockBtn.disabled) return;
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    const origLabel = unblockBtn.textContent || 'Unblock';
    unblockBtn.disabled = true;
    let succeeded = false;
    try {
      if (!(await rbConfirm('Unblock User', `Unblock ${user!.username}? They will be able to message and send friend requests to you again.`, 'Unblock'))) return;
      if (checkStale()) return;
      unblockBtn.setAttribute('aria-busy', 'true');
      unblockBtn.textContent = 'Unblocking...';
      await platformApi.unblockUser(user!.username);
      succeeded = true;
      if (checkStale()) return;
      cb.onToast(`Unblocked ${user!.username}.`);
      void load();
    } catch (err) {
      if (!checkStale()) cb.onToast((err as Error).message || 'Failed to unblock user.');
    } finally {
      if (!succeeded && unblockBtn.isConnected) {
        unblockBtn.disabled = false;
        unblockBtn.removeAttribute('aria-busy');
        unblockBtn.textContent = origLabel;
      }
    }
  });
  const passForm = container.querySelector<HTMLFormElement>('#up-pass-form');
  passForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = passForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submitBtn?.disabled) return;
    const curEl = container.querySelector('#up-pass-cur') as HTMLInputElement | null;
    const newEl = container.querySelector('#up-pass-new') as HTMLInputElement | null;
    const curPass = curEl?.value || '';
    const newPass = newEl?.value || '';
    if (newPass.length < 6) {
      cb.onToast('New password must be at least 6 characters.');
      return;
    }
    const apiExt = platformApi as unknown as { changePassword?: (cur: string, next: string) => Promise<void> };
    const origLabel = submitBtn?.textContent || 'Update Password';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      submitBtn.textContent = 'Updating...';
    }
    try {
      if (typeof apiExt.changePassword === 'function') {
        await apiExt.changePassword(curPass, newPass);
        if (!container.isConnected) return;
        if (curEl && curEl.isConnected) curEl.value = '';
        if (newEl && newEl.isConnected) newEl.value = '';
        cb.onToast('Password updated successfully.');
      } else {
        cb.onToast('Password changes are not available on this server right now.');
      }
    } catch (err) {
      if (!container.isConnected) return;
      cb.onToast((err as Error).message || 'Failed to update password.');
    } finally {
      if (submitBtn && submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
        submitBtn.textContent = origLabel;
      }
    }
  });
  const tradeUserBtn = container.querySelector<HTMLButtonElement>('#up-trade-user');
  tradeUserBtn?.addEventListener('click', async () => {
    if (tradeUserBtn.disabled) return;
    if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
    const origLabel = tradeUserBtn.textContent || 'Trade';
    tradeUserBtn.disabled = true;
    tradeUserBtn.setAttribute('aria-busy', 'true');
    tradeUserBtn.textContent = 'Opening...';
    try {
      await Promise.resolve(cb.onOpenTrade?.(user!.username));
    } finally {
      if (tradeUserBtn.isConnected) {
        tradeUserBtn.disabled = false;
        tradeUserBtn.removeAttribute('aria-busy');
        tradeUserBtn.textContent = origLabel;
      }
    }
  });
  container.querySelector('#prof-offline-rename-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = (container.querySelector('#prof-offline-name-in') as HTMLInputElement).value.trim();
    if (raw.length < 2 || raw.length > 20) {
      cb.onToast('Username must be 2 to 20 characters.');
      return;
    }
    store.setUsername(raw);
    const updated = store.get().username;
    cb.onToast(`Username updated to ${updated}.`);
    cb.onRefresh?.();
    cb.onOpenUser(updated);
  });
  const bioForm = container.querySelector<HTMLFormElement>('#up-bio-form');
  bioForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = bioForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submitBtn?.disabled) return;
    const statusBlurb = (container.querySelector('#up-status-in') as HTMLInputElement).value;
    const bio = (container.querySelector('#up-bio-in') as HTMLTextAreaElement).value;
    const origLabel = submitBtn?.textContent || 'Save Profile';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      submitBtn.textContent = 'Saving...';
    }
    let succeeded = false;
    try {
      await platformApi.updateProfile({ statusBlurb, bio });
      succeeded = true;
      if (isStale?.()) return;
      cb.onToast('Profile saved!');
      renderUserProfileView(container, username, cb, isStale);
    } catch (err) {
      cb.onToast((err as Error).message);
    } finally {
      if (!succeeded && submitBtn && submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
        submitBtn.textContent = origLabel;
      }
    }
  });
  container.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
    const open = () => cb.onOpenUser(el.dataset.openUser!);
    el.addEventListener('click', open);
    bindKeyActivate(el, open);
  });
  container.querySelectorAll<HTMLElement>('[data-open-place]').forEach((el) => {
    const open = () => cb.onOpenPlace(el.dataset.openPlace!);
    el.addEventListener('click', open);
    bindKeyActivate(el, open);
  });
  container.querySelectorAll<HTMLElement>('[data-open-item]').forEach((el) => {
    const open = () => cb.onOpenCatalogItem(el.dataset.openItem!);
    el.addEventListener('click', open);
    bindKeyActivate(el, open);
  });
  container.querySelectorAll<HTMLCanvasElement>('canvas[data-up-px]').forEach((c) => {
    const it = createdItems.find((x) => x.id === c.dataset.upPx);
    if (it) drawPixels16(c, it.pixels16);
  });
  if (cancelProfileHydrate) {
    cancelProfileHydrate();
    cancelProfileHydrate = null;
  }
  if (profileSpecs.size > 0 && !checkStale()) {
    cancelProfileHydrate = hydrateAvatarImages(container, profileSpecs);
  }
  };

  await load();
  return () => {
    disposed = true;
    cancelProfileHydrate?.();
    cancelProfileHydrate = null;
  };
}
