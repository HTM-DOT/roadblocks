// Platform UI Modules: Private Messages (Inbox), Global Leaderboards,
// Classic Trade Currency Modal, Daily Quests Widget, and Avatar Outfits Panel.

import { platformApi } from '../platform/api';
import { store } from '../platform/store';
import {
  DAILY_QUEST_DEFS,
  TIX_PER_ROADBUX,
  MAX_DAILY_EXCHANGE_BUX,
  MAX_SAVED_OUTFITS,
  SESSION_DAILY_TIX_CAP,
  SESSION_DAILY_BUX_CAP,
  CREATOR_DAILY_VISIT_BUX_CAP,
  SCRIPT_TIX_DAILY_CAP,
  ensureDailyEconomyState,
  todayUtcStr,
  type DailyQuestState,
  type UserDailyEconomyState,
} from '../platform/quests';
import type { AvatarHydrationSpec } from '../engine/thumbnails';
import type { SavedOutfitRecord } from '../../server/types';
import { uiIcon } from './uiIcons';
import { rbConfirm, trapModalFocus } from './rbDialog';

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

function getActiveDailyEconomy(): UserDailyEconomyState {
  const raw = platformApi.isOfflineMode()
    ? store.get().dailyEconomy
    : platformApi.currentUser?.dailyEconomy;
  return ensureDailyEconomyState(raw, todayUtcStr());
}

function renderDailyCapsStripHtml(econ: UserDailyEconomyState): string {
  const items: Array<{ label: string; value: string; capped: boolean }> = [
    {
      label: 'Session Tix',
      value: `${econ.sessionTix}/${SESSION_DAILY_TIX_CAP}`,
      capped: econ.sessionTix >= SESSION_DAILY_TIX_CAP,
    },
    {
      label: 'Session R$',
      value: `${econ.sessionBux}/${SESSION_DAILY_BUX_CAP}`,
      capped: econ.sessionBux >= SESSION_DAILY_BUX_CAP,
    },
    {
      label: 'Creator Visits',
      value: `${econ.creatorVisitBux}/${CREATOR_DAILY_VISIT_BUX_CAP} R$`,
      capped: econ.creatorVisitBux >= CREATOR_DAILY_VISIT_BUX_CAP,
    },
    {
      label: 'Script Tix',
      value: `${econ.scriptTix}/${SCRIPT_TIX_DAILY_CAP}`,
      capped: econ.scriptTix >= SCRIPT_TIX_DAILY_CAP,
    },
  ];
  return `
    <div class="rbx-subpanel px-2.5 py-2 space-y-1.5">
      <div class="text-rb-sm font-bold uppercase text-rb-text-3">Daily Earning Caps</div>
      <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        ${items.map((it) => `
          <div class="flex items-center justify-between gap-1.5">
            <span class="text-rb-text-3 truncate">${esc(it.label)}</span>
            <span class="font-mono font-bold tabular-nums shrink-0 ${it.capped ? 'text-rb-warning' : 'text-[#16202c]'}">${esc(it.value)}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

export interface PlatformViewCallbacks {
  onOpenUser: (username: string) => void;
  onOpenPlace: (placeId: string) => void;
  onToast: (msg: string) => void;
  onRequireAuth: () => void;
  onGoOnline?: () => void;
  onRefreshTopbar: () => void;
}

/**
 * Daily Login Streak + 3 Daily Quests widget for the Home page (Online & Offline).
 */
export function renderDailyQuestsCardHtml(quests: DailyQuestState, streak: number, isOffline: boolean): string {
  const showTracker = isOffline || Boolean(platformApi.currentUser);
  const dailyEcon = showTracker ? getActiveDailyEconomy() : null;
  const rows = DAILY_QUEST_DEFS.map((q) => {
    const cur = Math.min(q.target, quests.progress[q.id] || 0);
    const pct = Math.round((cur / q.target) * 100);
    const claimed = !!quests.claimed[q.id];
    const done = cur >= q.target;
    return `
      <div class="rbx-subpanel px-2 py-1.5 space-y-1">
        <div class="flex items-center justify-between gap-2 text-[11px]">
          <span class="font-bold text-[#16202c] truncate" title="${esc(q.description)}">${esc(q.title)}</span>
          <span class="font-mono text-rb-sm font-bold text-rb-blue-dark shrink-0 tabular-nums">${cur}/${q.target}</span>
        </div>
        <div class="flex items-center gap-2">
          <div class="h-1 flex-1 bg-[#dbe2eb] rounded-full overflow-hidden">
            <div class="h-full ${done ? 'bg-[#16a34a]' : 'bg-rb-blue'}" style="width:${pct}%"></div>
          </div>
          <span class="text-rb-sm font-bold text-[#854d0e] shrink-0 tabular-nums">+${q.rewardTix}T · +${q.rewardBux}R$</span>
          ${claimed
            ? `<span class="px-1.5 py-0.5 rounded bg-[#dcfce7] text-[#15803d] text-rb-sm font-bold shrink-0 inline-flex items-center" aria-label="Done">${uiIcon('check', 'w-3.5 h-3.5')}</span>`
            : done
              ? `<button data-claim-quest="${q.id}" type="button" class="rbx-btn-play px-2 py-0.5 rounded text-rb-sm shrink-0">Claim</button>`
              : ``
          }
        </div>
      </div>
    `;
  }).join('');

  return `
    <section class="rbx-panel overflow-hidden">
      <div class="rbx-panel-header px-3 py-1.5 flex items-center justify-between gap-1.5 text-xs">
        <span>Daily Quests</span>
        <div class="flex items-center gap-1.5">
          <span class="px-1.5 py-0.5 rounded-full bg-[#fef3c7] border border-[#f59e0b] text-[#92400e] text-rb-sm font-bold inline-flex items-center gap-1 whitespace-nowrap">
            ${uiIcon('flame', 'w-3.5 h-3.5')} Day ${streak}
          </span>
          <button id="home-open-trade" type="button" title="Exchange Tix for Roadbux" class="rbx-btn-grey px-1.5 py-0.5 rounded text-rb-sm">
            Tix &rarr; R$
          </button>
        </div>
      </div>
      <div class="p-2.5 space-y-1.5">
        ${showTracker
          ? `${rows}${dailyEcon ? renderDailyCapsStripHtml(dailyEcon) : ''}`
          : `<div class="text-[11px] text-rb-text-3 p-1.5 text-center">Sign in to track Daily Quests &amp; earn bonus Tix/R$.</div>`
        }
      </div>
    </section>
  `;
}

export function wireDailyQuestsCard(
  container: HTMLElement,
  onOpenTrade: () => void,
  onClaimed: () => void,
  onToast: (msg: string) => void
): void {
  container.querySelector('#home-open-trade')?.addEventListener('click', onOpenTrade);
  container.querySelectorAll<HTMLButtonElement>('[data-claim-quest]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const origLabel = btn.textContent || 'Claim';
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.textContent = 'Claiming...';
      let succeeded = false;
      try {
        const res = await platformApi.claimDailyQuest(btn.dataset.claimQuest!);
        succeeded = true;
        onToast(`Quest Reward: +${res.rewardTix} Tix, +${res.rewardBux} R$!`);
        onClaimed();
      } catch (err) {
        onToast((err as Error).message || 'Failed to claim quest reward.');
      } finally {
        if (!succeeded && btn.isConnected) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
          btn.textContent = origLabel;
        }
      }
    });
  });
}

/**
 * Classic Roadblocks Trade Currency Modal (Tix -> Roadbux, 20 Tix = 1 R$, capped at 25 R$/day).
 */
export function openTradeCurrencyModal(
  modalHost: HTMLElement,
  onCompleted: () => void,
  onToast: (msg: string) => void
): () => void {
  const prevFocus = document.activeElement as HTMLElement | null;
  const prevFocusId = prevFocus?.id || null;
  let releaseFocusTrap: (() => void) | null = null;
  let closed = false;
  const cleanup = () => {
    closed = true;
    if (releaseFocusTrap) {
      releaseFocusTrap();
      releaseFocusTrap = null;
    }
    if (prevFocus && prevFocus.isConnected) {
      prevFocus.focus?.();
    } else if (prevFocusId) {
      const replacement = document.getElementById(prevFocusId);
      replacement?.focus?.();
    }
  };
  const close = () => {
    cleanup();
    modalHost.innerHTML = '';
  };

  const render = () => {
    if (closed) return;
    if (releaseFocusTrap) {
      releaseFocusTrap();
      releaseFocusTrap = null;
    }
    const tix = platformApi.getActiveTix();
    const bux = platformApi.getActiveRoadbux();
    const remaining = platformApi.getRemainingDailyExchangeBux();
    const limitReached = remaining <= 0;
    const dailyEcon = getActiveDailyEconomy();
    modalHost.innerHTML = `
      <div class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4" id="tc-backdrop">
        <div role="dialog" aria-modal="true" aria-label="Trade Currency" class="w-full max-w-md rbx-panel overflow-hidden text-[#16202c]">
          <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between">
            <span class="font-bold text-sm">Trade Currency (Tix &rarr; Roadbux)</span>
            <button id="tc-close" type="button" class="text-xs font-bold text-blue-100 hover:text-white cursor-pointer">Close</button>
          </div>
          <div class="p-4 space-y-3 text-xs">
            <div class="grid grid-cols-2 gap-2.5">
              <div class="rbx-subpanel p-2.5 text-center">
                <div class="text-rb-sm font-bold uppercase text-rb-text-3">Your Tix</div>
                <div class="text-lg font-bold text-[#854d0e] tabular-nums">${tix.toLocaleString()}</div>
              </div>
              <div class="rbx-subpanel p-2.5 text-center">
                <div class="text-rb-sm font-bold uppercase text-rb-text-3">Your Roadbux</div>
                <div class="text-lg font-bold text-[#15803d] tabular-nums">R$ ${bux.toLocaleString()}</div>
              </div>
            </div>
            <div class="bg-[#eff6ff] border border-[#93c5fd] rounded px-3 py-2 text-[11px] text-[#1e3a8a] font-bold text-center space-y-0.5">
              <div>Fixed Rate: ${TIX_PER_ROADBUX} Tix &rarr; 1 R$ (zero fees)</div>
              <div class="text-[#354354] font-semibold tabular-nums">Daily Limit: ${remaining} / ${MAX_DAILY_EXCHANGE_BUX} R$ left today</div>
            </div>
            <form id="tc-form" class="space-y-2.5">
              <div>
                <label for="tc-amt" class="block font-bold mb-1">Roadbux to Receive (1 R$ = ${TIX_PER_ROADBUX} Tix)</label>
                <input id="tc-amt" type="number" min="1" max="${Math.max(1, remaining)}" step="1" value="1" ${limitReached ? 'disabled' : ''}
                  class="w-full rb-input px-2.5 py-1.5 text-xs font-mono font-bold tabular-nums" />
              </div>
              <div id="tc-preview" class="text-[11px] font-bold text-[#354354]"></div>
              <div id="tc-err" class="text-xs font-bold text-[#dc2626] hidden"></div>
              <button type="submit" ${limitReached ? 'disabled' : ''} class="rbx-btn-play w-full py-2 rounded text-xs font-bold ${limitReached ? 'opacity-50 cursor-not-allowed' : ''}">Convert Tix to Roadbux</button>
            </form>
            ${renderDailyCapsStripHtml(dailyEcon)}
          </div>
        </div>
      </div>
    `;

    const dialogEl = modalHost.querySelector<HTMLElement>('[role="dialog"]');
    if (dialogEl) {
      releaseFocusTrap = trapModalFocus(dialogEl, { onEscape: close, restoreFocusTo: null });
    }
    modalHost.querySelector('#tc-close')?.addEventListener('click', close);
    modalHost.querySelector('#tc-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) close();
    });

    const amtEl = modalHost.querySelector('#tc-amt') as HTMLInputElement;
    const prevEl = modalHost.querySelector('#tc-preview') as HTMLElement;
    const errEl = modalHost.querySelector('#tc-err') as HTMLElement;

    const updatePreview = () => {
      if (limitReached) {
        prevEl.textContent = `Daily exchange limit reached (${MAX_DAILY_EXCHANGE_BUX} R$/day). Try again tomorrow.`;
        return;
      }
      const u = Math.max(1, Math.floor(Number(amtEl.value) || 0));
      prevEl.textContent = `Spend ${u * TIX_PER_ROADBUX} Tix -> Receive ${u} R$`;
    };
    amtEl.addEventListener('input', updatePreview);
    updatePreview();

    const formEl = modalHost.querySelector<HTMLFormElement>('#tc-form');
    formEl?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = formEl.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn?.disabled) return;
      errEl.classList.add('hidden');
      const u = Math.floor(Number(amtEl.value) || 0);
      const origLabel = submitBtn?.textContent || 'Convert Tix to Roadbux';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Converting...';
      }
      let succeeded = false;
      try {
        const res = await platformApi.exchangeCurrency('tix_to_bux', u);
        succeeded = true;
        onToast(`Converted ${res.spentLabel} into ${res.gainedLabel}.`);
        if (closed) return;
        onCompleted();
        if (!closed) render();
      } catch (err) {
        if (!closed) {
          errEl.textContent = (err as Error).message || 'Currency conversion failed.';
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
  return cleanup;
}

/**
 * Saved Avatar Outfits Panel for Avatar Customizer (Online & Offline).
 */
export function renderSavedOutfitsPanelHtml(outfits: readonly SavedOutfitRecord[]): string {
  const customCatalog = platformApi.getVisibleCustomCatalog();
  return `
    <div class="rbx-panel p-3.5 space-y-2.5 text-xs">
      <div class="flex items-center justify-between">
        <span class="font-bold text-rb-blue-dark">Saved Outfits (${outfits.length}/${MAX_SAVED_OUTFITS})</span>
      </div>
      <form id="av-save-outfit-form" class="flex gap-1.5">
        <input id="av-outfit-name" type="text" aria-label="Outfit name" maxlength="28" placeholder="Outfit name (e.g. Knight)"
          class="flex-1 rb-input px-2 py-1 text-xs" />
        <button type="submit" class="rbx-btn-blue px-3 py-1 rounded text-xs" ${outfits.length >= MAX_SAVED_OUTFITS ? 'disabled' : ''}>Save</button>
      </form>
      ${outfits.length === 0
        ? `<div class="text-[11px] text-rb-text-3">No saved outfits yet. Customize your avatar and save a look for 1-click switching!</div>`
        : `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
            ${outfits.map((o) => {
              const px = o.customTShirtId ? (customCatalog.find((c) => c.id === o.customTShirtId)?.pixels16 || null) : null;
              const cached = thumbModCache?.getCachedAvatarPortrait(o.avatar, 'bust', px) || null;
              const key = `outfit-${o.id}`;
              return `
              <div class="rbx-subpanel p-2 flex flex-col justify-between gap-1.5">
                <div class="flex items-center gap-2 min-w-0">
                  <img ${cached ? '' : `data-avatar-key="${esc(key)}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-9 h-9 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0" />
                  <div class="font-bold text-[#16202c] truncate text-[11px]">${esc(o.name)}</div>
                </div>
                <div class="space-y-1">
                  <div class="flex gap-1">
                    <button data-wear-outfit="${esc(o.id)}" type="button" class="rbx-btn-play flex-1 py-1 rounded text-rb-sm">Wear</button>
                    <button data-del-outfit="${esc(o.id)}" data-del-outfit-name="${esc(o.name)}" type="button" aria-label="Delete outfit ${esc(o.name)}" class="rbx-btn-grey px-2 py-1 min-w-[28px] rounded text-rb-sm text-[#b91c1c]">&times;</button>
                  </div>
                  <div class="flex gap-1">
                    <button data-update-outfit="${esc(o.id)}" type="button" title="Overwrite slot with current avatar" class="rbx-btn-grey flex-1 py-1 rounded text-rb-sm">Update</button>
                    <button data-rename-outfit="${esc(o.id)}" type="button" title="Rename outfit" class="rbx-btn-grey flex-1 py-1 rounded text-rb-sm">Rename</button>
                  </div>
                </div>
              </div>
            `;
            }).join('')}
          </div>`
      }
    </div>
  `;
}

/** Asynchronously hydrates Saved Outfit portraits using the time-sliced avatar queue. */
export function hydrateSavedOutfitsAvatars(host: HTMLElement, outfits: readonly SavedOutfitRecord[]): () => void {
  if (outfits.length === 0) return () => {};
  const customCatalog = platformApi.getVisibleCustomCatalog();
  const specs = new Map<string, AvatarHydrationSpec>();
  for (const o of outfits) {
    const px = o.customTShirtId ? (customCatalog.find((c) => c.id === o.customTShirtId)?.pixels16 || null) : null;
    if (thumbModCache?.getCachedAvatarPortrait(o.avatar, 'bust', px)) continue;
    specs.set(`outfit-${o.id}`, { cfg: o.avatar, mode: 'bust', customPixels: px });
  }
  if (specs.size === 0) return () => {};
  let cancelled = false;
  let cancelInner: (() => void) | null = null;
  void loadThumbnails().then((m) => {
    if (cancelled || !host.isConnected) return;
    cancelInner = m.hydrateAvatarImages(host, specs);
  });
  return () => {
    cancelled = true;
    cancelInner?.();
  };
}

/**
 * Private Messages / Inbox Page (#/messages).
 */
const savedMessageDraft = { to: '', subject: '', body: '' };
let savedMessageDraftUserId: string | null = null;

export function clearSavedMessageDraft(): void {
  savedMessageDraft.to = '';
  savedMessageDraft.subject = '';
  savedMessageDraft.body = '';
  savedMessageDraftUserId = platformApi.currentUser?.id ?? null;
}

function syncDraftOwner(): void {
  const uid = platformApi.currentUser?.id ?? null;
  if (uid !== savedMessageDraftUserId) {
    savedMessageDraft.to = '';
    savedMessageDraft.subject = '';
    savedMessageDraft.body = '';
    savedMessageDraftUserId = uid;
  }
}

if (typeof platformApi.subscribe === 'function') {
  platformApi.subscribe(() => {
    syncDraftOwner();
  });
}

export async function renderMessagesView(
  container: HTMLElement,
  initialComposeTo: string,
  cb: PlatformViewCallbacks,
  isStale?: () => boolean
): Promise<void> {
  syncDraftOwner();
  if (!platformApi.isOnline()) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-3">
        <h1 class="text-lg font-bold text-[#16202c]">Private Messages</h1>
        <p class="text-xs text-rb-text-3">Switch to Roadblocks Online and sign in to send and read Private Messages.</p>
        <button id="msg-go-online" type="button" class="rbx-btn-blue px-5 py-2 rounded text-xs">Go Online</button>
      </div>
    `;
    container.querySelector('#msg-go-online')?.addEventListener('click', () => {
      if (cb.onGoOnline) cb.onGoOnline();
      else void platformApi.chooseMode('online');
    });
    return;
  }
  if (!platformApi.currentUser) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-3">
        <h1 class="text-lg font-bold text-[#16202c]">Private Messages</h1>
        <p class="text-xs text-rb-text-3">Sign in to access your Inbox and message other Roadblocks players.</p>
        <button id="msg-signin-btn" type="button" class="rbx-btn-play px-5 py-2 rounded text-xs">Sign In</button>
      </div>
    `;
    container.querySelector('#msg-signin-btn')?.addEventListener('click', () => cb.onRequireAuth());
    return;
  }

  syncDraftOwner();
  let activeTab: 'inbox' | 'sent' | 'compose' = initialComposeTo ? 'compose' : 'inbox';
  let composeTo = initialComposeTo || savedMessageDraft.to;
  let composeSubject = savedMessageDraft.subject;
  let composeBody = savedMessageDraft.body;
  let innerSeq = 0;
  let cachedData: Awaited<ReturnType<typeof platformApi.fetchMessages>> | null = null;
  const syncComposeDraftFromDom = () => {
    syncDraftOwner();
    const toEl = container.querySelector<HTMLInputElement>('#pm-to');
    const subjEl = container.querySelector<HTMLInputElement>('#pm-subj');
    const bodyEl = container.querySelector<HTMLTextAreaElement>('#pm-body');
    if (toEl) { composeTo = toEl.value; savedMessageDraft.to = composeTo; }
    if (subjEl) { composeSubject = subjEl.value; savedMessageDraft.subject = composeSubject; }
    if (bodyEl) { composeBody = bodyEl.value; savedMessageDraft.body = composeBody; }
  };

  const renderView = (data: Awaited<ReturnType<typeof platformApi.fetchMessages>>, mySeq: number) => {
    const unreadCount = data.inbox.filter((m) => !m.read).length;
    container.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 class="text-xl font-bold text-[#16202c]">Messages</h1>
            <p class="text-xs text-rb-text-3">Private player-to-player Inbox on Roadblocks Online.</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <div class="flex flex-wrap gap-1.5" role="tablist" aria-label="Message folders">
              <button data-mtab="inbox" type="button" role="tab" aria-selected="${activeTab === 'inbox'}" class="${activeTab === 'inbox' ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-3 py-1.5 rounded">
                Inbox ${data.unread > 0 ? `(${data.unread})` : ''}
              </button>
              <button data-mtab="sent" type="button" role="tab" aria-selected="${activeTab === 'sent'}" class="${activeTab === 'sent' ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-3 py-1.5 rounded">
                Sent (${data.sent.length})
              </button>
              <button data-mtab="compose" type="button" role="tab" aria-selected="${activeTab === 'compose'}" class="${activeTab === 'compose' ? 'rbx-btn-play' : 'rbx-btn-grey'} px-3 py-1.5 rounded">
                + Compose
              </button>
            </div>
            ${activeTab === 'inbox' && unreadCount > 0
              ? `<button id="msg-mark-all-read" type="button" class="rbx-btn-grey px-3 py-1.5 rounded">Mark All Read</button>`
              : ''}
            <button id="pm-refresh" type="button" class="rbx-btn-grey px-3 py-1.5 rounded">Refresh</button>
          </div>
        </div>

        <section class="rbx-panel p-4">
          ${activeTab === 'compose'
            ? `<form id="pm-compose-form" class="space-y-3 max-w-lg text-xs">
                 <div>
                   <label for="pm-to" class="block font-bold mb-1">To (Username)</label>
                   <input id="pm-to" type="text" required maxlength="18" value="${esc(composeTo)}" placeholder="Enter username..."
                     class="w-full rb-input px-2.5 py-1.5" />
                 </div>
                 <div>
                   <label for="pm-subj" class="block font-bold mb-1">Subject</label>
                   <input id="pm-subj" type="text" maxlength="80" value="${esc(composeSubject)}" placeholder="Hello!"
                     class="w-full rb-input px-2.5 py-1.5" />
                 </div>
                 <div>
                   <label for="pm-body" class="block font-bold mb-1">Message</label>
                   <textarea id="pm-body" rows="4" required maxlength="600" placeholder="Write your message..."
                     class="w-full rb-input px-2.5 py-1.5">${esc(composeBody)}</textarea>
                 </div>
                 <button type="submit" class="rbx-btn-play px-5 py-2 rounded text-xs">Send Message</button>
               </form>`
            : activeTab === 'inbox'
              ? (data.inbox.length === 0
                  ? `<div class="text-xs text-rb-text-3 text-center py-6">Your inbox is empty.</div>`
                  : `<div class="space-y-2.5">
                      ${data.inbox.map((m) => `
                        <div class="rbx-subpanel p-3 ${m.read ? '' : 'border-rb-blue bg-[#eff6ff]'} space-y-1.5" data-msg-row="${esc(m.id)}">
                          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div class="flex items-center gap-2">
                              ${!m.read ? `<span class="px-1.5 py-0.5 rounded bg-rb-blue text-white text-rb-sm font-bold">NEW</span>` : ''}
                              <span class="font-bold text-[#16202c]">${esc(m.subject)}</span>
                              <span class="text-rb-text-3">from <button data-open-user="${esc(m.fromUsername)}" type="button" class="font-bold text-rb-blue hover:underline cursor-pointer">${esc(m.fromUsername)}</button></span>
                            </div>
                            <span class="text-[11px] text-rb-text-3">${new Date(m.createdAt).toLocaleString()}</span>
                          </div>
                          <p class="text-xs text-[#243040] whitespace-pre-wrap">${esc(m.body)}</p>
                          <div class="flex gap-2 pt-1">
                            ${!m.read ? `<button data-mark-read="${esc(m.id)}" type="button" class="rbx-btn-grey px-3 py-1.5 rounded text-[11px]">Mark Read</button>` : ''}
                            <button data-reply-to="${esc(m.fromUsername)}" data-reply-subj="${esc(m.subject)}" type="button" class="rbx-btn-blue px-3 py-1.5 rounded text-[11px]">Reply</button>
                            <button data-del-msg="${esc(m.id)}" type="button" class="rbx-btn-grey px-3 py-1.5 rounded text-[11px] text-[#b91c1c]">Delete</button>
                          </div>
                        </div>
                      `).join('')}
                    </div>`)
              : (data.sent.length === 0
                  ? `<div class="text-xs text-rb-text-3 text-center py-6">No sent messages yet.</div>`
                  : `<div class="space-y-2.5">
                      ${data.sent.map((m) => `
                        <div class="rbx-subpanel p-3 space-y-1">
                          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <span class="font-bold text-[#16202c]">${esc(m.subject)}</span>
                              <span class="text-rb-text-3"> to <button data-open-user="${esc(m.toUsername)}" type="button" class="font-bold text-rb-blue hover:underline cursor-pointer">${esc(m.toUsername)}</button></span>
                            </div>
                            <div class="flex items-center gap-2">
                              <span class="rb-badge ${m.read ? 'rb-badge-green' : 'rb-badge-slate'}">${m.read ? 'Read' : 'Unread'}</span>
                              <span class="text-[11px] text-rb-text-3">${new Date(m.createdAt).toLocaleString()}</span>
                            </div>
                          </div>
                          <p class="text-xs text-[#243040] whitespace-pre-wrap">${esc(m.body)}</p>
                          <div class="flex justify-end pt-1">
                            <button data-del-msg="${esc(m.id)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-[11px] text-[#b91c1c]">Delete</button>
                          </div>
                        </div>
                      `).join('')}
                    </div>`)
          }
        </section>
      </div>
    `;

    container.querySelector('#pm-to')?.addEventListener('input', syncComposeDraftFromDom);
    container.querySelector('#pm-subj')?.addEventListener('input', syncComposeDraftFromDom);
    container.querySelector('#pm-body')?.addEventListener('input', syncComposeDraftFromDom);

    const refreshBtn = container.querySelector<HTMLButtonElement>('#pm-refresh');
    refreshBtn?.addEventListener('click', async () => {
      if (refreshBtn.disabled) return;
      syncComposeDraftFromDom();
      const origLabel = refreshBtn.textContent || 'Refresh';
      refreshBtn.disabled = true;
      refreshBtn.setAttribute('aria-busy', 'true');
      refreshBtn.textContent = 'Refreshing...';
      try {
        await load();
      } finally {
        if (refreshBtn.isConnected) {
          refreshBtn.disabled = false;
          refreshBtn.removeAttribute('aria-busy');
          refreshBtn.textContent = origLabel;
        }
      }
    });
    const markAllBtn = container.querySelector<HTMLButtonElement>('#msg-mark-all-read');
    markAllBtn?.addEventListener('click', async () => {
      if (markAllBtn.disabled) return;
      const unreadMsgs = data.inbox.filter((m) => !m.read);
      if (unreadMsgs.length === 0) return;
      const origLabel = markAllBtn.textContent || 'Mark All Read';
      markAllBtn.disabled = true;
      markAllBtn.setAttribute('aria-busy', 'true');
      markAllBtn.textContent = 'Marking...';
      let succeeded = false;
      try {
        await Promise.all(unreadMsgs.map((m) => platformApi.markMessageRead(m.id)));
        succeeded = true;
        if (isStale?.() || mySeq !== innerSeq) return;
        cb.onRefreshTopbar();
        cb.onToast(`Marked ${unreadMsgs.length} message${unreadMsgs.length === 1 ? '' : 's'} as read.`);
        void load();
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to mark messages read.');
      } finally {
        if (!succeeded && markAllBtn.isConnected) {
          markAllBtn.disabled = false;
          markAllBtn.removeAttribute('aria-busy');
          markAllBtn.textContent = origLabel;
        }
      }
    });
    container.querySelectorAll<HTMLButtonElement>('[data-mtab]').forEach((b) => {
      b.addEventListener('click', () => {
        syncComposeDraftFromDom();
        activeTab = b.dataset.mtab as 'inbox' | 'sent' | 'compose';
        if (cachedData) renderView(cachedData, mySeq);
        else void load();
      });
    });
    container.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
      el.addEventListener('click', () => cb.onOpenUser(el.dataset.openUser!));
    });
    container.querySelectorAll<HTMLButtonElement>('[data-del-msg]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        const msgId = b.dataset.delMsg!;
        b.disabled = true;
        let succeeded = false;
        try {
          if (!(await rbConfirm('Delete Message', 'Permanently delete this private message?', 'Delete', true))) return;
          if (isStale?.() || mySeq !== innerSeq) return;
          const apiExt = platformApi as unknown as { deleteMessage?: (id: string) => Promise<void> };
          if (typeof apiExt.deleteMessage !== 'function') {
            cb.onToast('Deleting messages is not available on this server right now.');
            return;
          }
          await apiExt.deleteMessage(msgId);
          succeeded = true;
          if (isStale?.() || mySeq !== innerSeq) return;
          cb.onRefreshTopbar();
          cb.onToast('Message deleted.');
          void load();
        } catch (err) {
          if (!isStale?.() && mySeq === innerSeq) {
            cb.onToast((err as Error).message || 'Failed to delete message.');
          }
        } finally {
          if (!succeeded && b.isConnected) b.disabled = false;
        }
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-mark-read]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        const origLabel = b.textContent || 'Mark Read';
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        b.textContent = 'Saving...';
        let succeeded = false;
        try {
          await platformApi.markMessageRead(b.dataset.markRead!);
          succeeded = true;
          if (isStale?.() || mySeq !== innerSeq) return;
          cb.onRefreshTopbar();
          void load();
        } catch (err) {
          cb.onToast((err as Error).message || 'Failed to mark message read.');
        } finally {
          if (!succeeded && b.isConnected) {
            b.disabled = false;
            b.removeAttribute('aria-busy');
            b.textContent = origLabel;
          }
        }
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-reply-to]').forEach((b) => {
      b.addEventListener('click', () => {
        syncDraftOwner();
        const nextTo = b.dataset.replyTo || '';
        if (savedMessageDraft.to && savedMessageDraft.to.toLowerCase() !== nextTo.toLowerCase()) {
          composeBody = '';
          savedMessageDraft.body = '';
        }
        composeTo = nextTo;
        const orig = b.dataset.replySubj || '';
        composeSubject = orig.startsWith('Re:') ? orig : `Re: ${orig}`;
        savedMessageDraft.to = composeTo;
        savedMessageDraft.subject = composeSubject;
        activeTab = 'compose';
        if (cachedData) renderView(cachedData, mySeq);
        else void load();
      });
    });
    const composeForm = container.querySelector<HTMLFormElement>('#pm-compose-form');
    composeForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = composeForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn?.disabled) return;
      const to = (container.querySelector('#pm-to') as HTMLInputElement).value.trim();
      const subj = (container.querySelector('#pm-subj') as HTMLInputElement).value.trim();
      const body = (container.querySelector('#pm-body') as HTMLTextAreaElement).value.trim();
      const origLabel = submitBtn?.textContent || 'Send Message';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Sending...';
      }
      let succeeded = false;
      try {
        await platformApi.sendMessage(to, subj, body);
        succeeded = true;
        if (isStale?.() || mySeq !== innerSeq) return;
        cb.onToast(`Message sent to ${to}!`);
        composeTo = '';
        composeSubject = '';
        composeBody = '';
        savedMessageDraft.to = '';
        savedMessageDraft.subject = '';
        savedMessageDraft.body = '';
        activeTab = 'sent';
        void load();
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to send message.');
      } finally {
        if (!succeeded && submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = origLabel;
        }
      }
    });
  };

  const load = async () => {
    const mySeq = ++innerSeq;
    let data: Awaited<ReturnType<typeof platformApi.fetchMessages>>;
    try {
      data = await platformApi.fetchMessages();
    } catch (err) {
      if (isStale?.() || mySeq !== innerSeq) return;
      container.innerHTML = `
        <div class="rbx-panel p-6 text-center space-y-3">
          <div class="text-sm font-bold text-[#b91c1c]">Failed to load Messages</div>
          <p class="text-xs text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
          <button id="pm-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
        </div>
      `;
      container.querySelector('#pm-retry')?.addEventListener('click', () => { void load(); });
      return;
    }
    if (isStale?.() || mySeq !== innerSeq) return;
    cachedData = data;
    renderView(data, mySeq);
  };
  await load();
}

/**
 * Global Leaderboards Page (#/leaderboards) — 100% real server/local stats.
 */
export async function renderLeaderboardsView(
  container: HTMLElement,
  cb: PlatformViewCallbacks,
  isStale?: () => boolean
): Promise<(() => void) | void> {
  let disposed = false;
  let innerSeq = 0;
  let cancelLb: (() => void) | null = null;

  const load = async () => {
    const mySeq = ++innerSeq;
    let data: Awaited<ReturnType<typeof platformApi.fetchLeaderboards>>;
    try {
      data = await platformApi.fetchLeaderboards();
    } catch (err) {
      if (disposed || isStale?.() || mySeq !== innerSeq) return;
      container.innerHTML = `
        <div class="rbx-panel p-6 text-center space-y-3">
          <div class="text-sm font-bold text-[#b91c1c]">Failed to load Leaderboards</div>
          <p class="text-xs text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
          <button id="lb-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
        </div>
      `;
      container.querySelector('#lb-retry')?.addEventListener('click', () => { void load(); });
      return;
    }
    if (disposed || isStale?.() || mySeq !== innerSeq) return;

    if (cancelLb) {
      cancelLb();
      cancelLb = null;
    }
    const lbSpecs = new Map<string, AvatarHydrationSpec>();
    let lbSeq = 0;
    const renderPlayerList = (
      title: string,
      unit: string,
      rows: Array<{ username: string; value: number; label?: string; avatar: any; customTShirtPixels?: number[] | null }>
    ) => `
      <section class="rbx-panel overflow-hidden">
        <div class="rbx-panel-header px-4 py-2 text-sm">${esc(title)}</div>
        <div class="p-3 divide-y divide-[#e2e8f0] text-xs">
          ${rows.length === 0
            ? `<div class="py-5 text-center text-rb-text-3">No records yet. Play rounds to claim the #1 spot!</div>`
            : rows.map((r, i) => {
                const key = `lb-${lbSeq++}`;
                const cached = thumbModCache?.getCachedAvatarPortrait(r.avatar, 'bust', r.customTShirtPixels) || null;
                if (!cached) lbSpecs.set(key, { cfg: r.avatar, mode: 'bust', customPixels: r.customTShirtPixels });
                return `
                <div class="py-2 flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2.5 min-w-0 cursor-pointer" role="button" tabindex="0" data-open-user="${esc(r.username)}">
                    <span class="w-6 text-center font-mono font-bold tabular-nums ${i === 0 ? 'text-[#854d0e]' : i === 1 ? 'text-rb-text-3' : i === 2 ? 'text-rb-warning' : 'text-rb-text-3'}">#${i + 1}</span>
                    <img ${cached ? '' : `data-avatar-key="${key}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-8 h-8 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0" />
                    <span class="font-bold text-rb-blue hover:underline truncate">${esc(r.username)}</span>
                  </div>
                  <span class="font-mono font-bold text-[#16202c] shrink-0 tabular-nums">${esc(r.label || `${r.value} ${unit}`)}</span>
                </div>
              `;
              }).join('')
          }
        </div>
      </section>
    `;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4">
          <h1 class="text-xl font-bold text-[#16202c]">Global Leaderboards</h1>
          <p class="text-xs text-rb-text-3">Live rankings computed directly from real player matches and Place visits.</p>
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          ${renderPlayerList('Top Round Winners', 'Wins', data.topWins)}
          ${renderPlayerList('Top Brickbattle KOs', 'KOs', data.topKos)}
          ${renderPlayerList('Fastest Mega Fun Obby', '', data.topObby)}
          <section class="rbx-panel overflow-hidden">
            <div class="rbx-panel-header px-4 py-2 text-sm">Most Visited Places</div>
            <div class="p-3 divide-y divide-[#e2e8f0] text-xs">
              ${data.topPlaces.length === 0
                ? `<div class="py-5 text-center text-rb-text-3">No Place visits recorded yet.</div>`
                : data.topPlaces.map((p, i) => `
                    <div class="py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-[#f8fafc] px-1 rounded" role="button" tabindex="0" data-open-place="${esc(p.id)}">
                      <div class="flex items-center gap-2 min-w-0">
                        <span class="w-6 text-center font-mono font-bold text-rb-text-3 tabular-nums">#${i + 1}</span>
                        <div class="min-w-0">
                          <div class="font-bold text-[#143d70] truncate">${esc(p.title)}</div>
                          <div class="text-[11px] text-rb-text-3">by ${esc(p.creatorName)}</div>
                        </div>
                      </div>
                      <span class="font-mono font-bold text-[#16202c] shrink-0 tabular-nums">${p.visits.toLocaleString()} visits</span>
                    </div>
                  `).join('')
              }
            </div>
          </section>
        </div>
      </div>
    `;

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
    if (lbSpecs.size > 0) {
      void loadThumbnails().then((m) => {
        if (disposed || isStale?.() || mySeq !== innerSeq || !container.isConnected) return;
        const handle = m.hydrateAvatarImages(container, lbSpecs);
        if (disposed || isStale?.() || mySeq !== innerSeq) {
          handle();
          return;
        }
        cancelLb = handle;
      });
    }
  };

  await load();
  return () => {
    disposed = true;
    cancelLb?.();
    cancelLb = null;
  };
}
