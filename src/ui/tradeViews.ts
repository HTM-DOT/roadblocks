// Roadblocks Limited Trades Page (#/trades) & Trade Composer Modal.
// Supports up to 4 Limited/Limited-U instances per side + optional R$ sweetener (30% platform fee).

import { defaultAvatar, getOfficialItemDef, type AvatarConfig } from '../engine/avatar';
import {
  AVATAR_PLACEHOLDER_SVG,
  getCachedAvatarPortrait,
  hydrateAvatarImages,
  type AvatarHydrationSpec,
} from '../engine/thumbnails';
import { computeSellerPayout, MAX_RESALE_PRICE_BUX, MAX_TRADE_ITEMS_PER_SIDE } from '../platform/economy';
import { platformApi } from '../platform/api';
import type { LimitedInstanceRecord, TradeRecord } from '../../server/types';
import { rbConfirm, trapModalFocus } from './rbDialog';

let savedTradesTab: 'inbound' | 'outbound' | 'completed' = 'inbound';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function bindKeyActivate(el: HTMLElement, handler: () => void): void {
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target !== el && (e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    e.preventDefault();
    handler();
  });
}

function itemAvatarFor(itemKey: string): AvatarConfig {
  const base = defaultAvatar();
  const def = getOfficialItemDef(itemKey);
  if (!def) return base;
  if (def.kind === 'hat') base.hat = def.id;
  else if (def.kind === 'face') base.face = def.id;
  else if (def.kind === 'tshirt') base.tshirt = def.id;
  return base;
}

function renderInstanceChip(
  inst: LimitedInstanceRecord | undefined,
  idFallback: string,
  specs: Map<string, AvatarHydrationSpec>,
  avatarKey: string
): string {
  if (!inst) {
    return `<div class="rbx-subpanel p-1.5 text-[11px] text-rb-text-3">Item (${esc(idFallback.slice(0, 8))})</div>`;
  }
  const def = getOfficialItemDef(inst.itemKey);
  const name = def?.name || inst.itemKey;
  const rap = platformApi.rapByItem[inst.itemKey];
  const mode: 'bust' | 'full' = def?.kind === 'tshirt' ? 'full' : 'bust';
  const cfg = itemAvatarFor(inst.itemKey);
  const cacheKey = `catalog:${inst.itemKey}`;
  const cached = getCachedAvatarPortrait(cfg, mode, null, cacheKey);
  if (!cached) specs.set(avatarKey, { cfg, mode, cacheKey });
  return `
    <div class="rbx-subpanel p-1.5 flex items-center gap-2 cursor-pointer hover:border-rb-blue" role="button" tabindex="0" data-trade-item="${esc(inst.itemKey)}">
      <img ${cached ? '' : `data-avatar-key="${esc(avatarKey)}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="${esc(name)}" class="w-9 h-9 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0 object-cover" />
      <div class="min-w-0">
        <div class="text-[11px] font-bold text-[#143d70] truncate">${esc(name)}</div>
        <div class="text-rb-sm text-rb-text-3 flex items-center gap-1 tabular-nums">
          ${inst.serial !== null ? `<span class="font-bold text-rb-warning">#${inst.serial}</span>` : `<span>Limited</span>`}
          ${rap !== null && rap !== undefined ? `<span>· RAP ${rap} R$</span>` : ''}
        </div>
      </div>
    </div>
  `;
}

function sumRap(ids: readonly string[], byId: Record<string, LimitedInstanceRecord>): number {
  let total = 0;
  for (const id of ids) {
    const inst = byId[id];
    if (!inst) continue;
    total += platformApi.rapByItem[inst.itemKey] ?? 0;
  }
  return total;
}

function formatTradeExpiry(expiresAt: number): { label: string; expired: boolean } {
  const rem = expiresAt - Date.now();
  if (rem <= 0) return { label: 'Expired', expired: true };
  const mins = Math.floor(rem / 60000);
  const hrs = Math.floor(mins / 60);
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return { label: remHrs > 0 ? `Expires in ${days}d ${remHrs}h` : `Expires in ${days}d`, expired: false };
  }
  if (hrs >= 1) return { label: `Expires in ${hrs}h`, expired: false };
  return { label: `Expires in ${Math.max(1, mins)}m`, expired: false };
}

export async function renderTradesPageView(
  container: HTMLElement,
  cb: {
    onOpenItem: (itemKey: string) => void;
    onOpenUser: (username: string) => void;
    onToast: (msg: string) => void;
    onChanged: () => void;
    onRequireAuth?: () => void;
    onGoOnline?: () => void;
    onCounterTrade?: (
    username: string,
    onCreated?: () => void,
    prefill?: { offerInstanceIds: string[]; requestInstanceIds: string[]; offerBux: number; requestBux: number }
  ) => void;
  },
  isStale?: () => boolean
): Promise<(() => void) | void> {
  if (!platformApi.isOnline()) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-3">
        <h1 class="text-lg font-bold text-[#16202c]">Limited Trades</h1>
        <p class="text-xs text-rb-text-3">Switch to Roadblocks Online to trade Limited &amp; Limited-U items with other players.</p>
        <button id="tr-go-online" type="button" class="rbx-btn-blue px-5 py-2 rounded text-xs">Go Online</button>
      </div>
    `;
    container.querySelector('#tr-go-online')?.addEventListener('click', () => {
      if (cb.onGoOnline) cb.onGoOnline();
      else void platformApi.chooseMode('online');
    });
    return;
  }
  if (!platformApi.currentUser) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-3">
        <h1 class="text-lg font-bold text-[#16202c]">Limited Trades</h1>
        <p class="text-xs text-rb-text-3">Sign in to Roadblocks Online to trade Limited &amp; Limited-U items with other players.</p>
        <button id="tr-signin-btn" type="button" class="rbx-btn-play px-5 py-2 rounded text-xs">Sign In</button>
      </div>
    `;
    container.querySelector('#tr-signin-btn')?.addEventListener('click', () => cb.onRequireAuth?.());
    return;
  }

  let activeTab: 'inbound' | 'outbound' | 'completed' = savedTradesTab;
  const myId = platformApi.currentUser.id;
  let innerSeq = 0;
  let disposed = false;
  let cachedData: Awaited<ReturnType<typeof platformApi.fetchTrades>> | null = null;
  let cancelTradesHydrate: (() => void) | null = null;
  let activeCounterCleanup: (() => void) | null = null;

  const renderView = (data: Awaited<ReturnType<typeof platformApi.fetchTrades>>, mySeq: number) => {
    if (activeCounterCleanup) {
      activeCounterCleanup();
      activeCounterCleanup = null;
    }
    if (cancelTradesHydrate) {
      cancelTradesHydrate();
      cancelTradesHydrate = null;
    }
    const tradeSpecs = new Map<string, AvatarHydrationSpec>();
    let chipSeq = 0;
    const inbound = data.trades.filter((t) => t.status === 'pending' && t.toUserId === myId);
    const outbound = data.trades.filter((t) => t.status === 'pending' && t.fromUserId === myId);
    const completed = data.trades.filter((t) => t.status !== 'pending');
    const list: TradeRecord[] = activeTab === 'inbound' ? inbound : activeTab === 'outbound' ? outbound : completed;

    const statusBadge = (s: TradeRecord['status']) => {
      const cls =
        s === 'accepted' ? 'bg-[#dcfce7] text-[#15803d]'
        : s === 'pending' ? 'bg-[#dbeafe] text-[#1d4ed8]'
        : 'bg-[#f1f5f9] text-[#475569]';
      return `<span class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase ${cls}">${esc(s)}</span>`;
    };

    container.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 class="text-xl font-bold text-[#16202c]">Limited Trades</h1>
            <p class="text-xs text-rb-text-3">Swap up to ${MAX_TRADE_ITEMS_PER_SIDE} Limited items per side + optional R$ sweetener (30% fee on R$). Visit any player's profile to start a new trade.</p>
          </div>
          <button id="tr-refresh" type="button" class="rbx-btn-grey px-3 py-1.5 rounded text-xs">Refresh</button>
        </div>

        <div class="rbx-tab-strip" role="tablist" aria-label="Trade categories">
          <button data-ttab="inbound" type="button" role="tab" aria-selected="${activeTab === 'inbound'}" class="rbx-tab-btn ${activeTab === 'inbound' ? 'rbx-tab-btn-active' : ''}">Inbound (${inbound.length})</button>
          <button data-ttab="outbound" type="button" role="tab" aria-selected="${activeTab === 'outbound'}" class="rbx-tab-btn ${activeTab === 'outbound' ? 'rbx-tab-btn-active' : ''}">Outbound (${outbound.length})</button>
          <button data-ttab="completed" type="button" role="tab" aria-selected="${activeTab === 'completed'}" class="rbx-tab-btn ${activeTab === 'completed' ? 'rbx-tab-btn-active' : ''}">History (${completed.length})</button>
        </div>

        ${list.length === 0
          ? `<div class="rbx-panel p-8 text-center text-xs text-rb-text-3">No trades in this tab yet.</div>`
          : `<div class="space-y-3">
              ${list.map((tr) => {
                const fromName = data.usersById[tr.fromUserId]?.username || 'Player';
                const toName = data.usersById[tr.toUserId]?.username || 'Player';
                const isInbound = tr.toUserId === myId;
                const offerRap = sumRap(tr.offerInstanceIds, data.instancesById);
                const reqRap = sumRap(tr.requestInstanceIds, data.instancesById);
                const expiry = tr.status === 'pending' && typeof tr.expiresAt === 'number' ? formatTradeExpiry(tr.expiresAt) : null;
                return `
                  <article class="rbx-panel p-4 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#d0d7e0] pb-2">
                      <div class="text-xs font-bold text-[#334155]">
                        <button type="button" data-trade-user="${esc(fromName)}" class="text-rb-blue hover:underline cursor-pointer">${esc(fromName)}</button>
                        <span class="mx-1">&rarr;</span>
                        <button type="button" data-trade-user="${esc(toName)}" class="text-rb-blue hover:underline cursor-pointer">${esc(toName)}</button>
                        <span class="text-rb-text-3 font-normal ml-2">${new Date(tr.createdAt).toLocaleString()}</span>
                        ${expiry ? `<span class="ml-2 text-rb-sm font-bold tabular-nums ${expiry.expired ? 'text-[#b91c1c]' : 'text-rb-text-3'}">${esc(expiry.label)}</span>` : ''}
                      </div>
                      <div class="flex items-center gap-2" data-tr-actions="${esc(tr.id)}">
                        ${statusBadge(tr.status)}
                        ${tr.status === 'pending' && isInbound ? `
                          <button type="button" data-tr-act="accept" data-tr-id="${esc(tr.id)}" class="rbx-btn-play px-3 py-1 rounded text-xs">Accept</button>
                          <button type="button" data-tr-counter="${esc(fromName)}" data-tr-counter-id="${esc(tr.id)}" class="rbx-btn-blue px-3 py-1 rounded text-xs">Counter</button>
                          <button type="button" data-tr-act="decline" data-tr-id="${esc(tr.id)}" class="rbx-btn-grey px-3 py-1 rounded text-xs text-[#b91c1c]">Decline</button>
                        ` : ''}
                        ${tr.status === 'pending' && !isInbound ? `
                          <button type="button" data-tr-act="cancel" data-tr-id="${esc(tr.id)}" class="rbx-btn-grey px-3 py-1 rounded text-xs text-[#b91c1c]">Cancel</button>
                        ` : ''}
                      </div>
                    </div>

                    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div class="space-y-1.5">
                        <div class="text-[11px] font-bold uppercase text-[#475569] tabular-nums">${esc(fromName)} Gives (RAP ${offerRap} R$)</div>
                        <div class="grid grid-cols-2 gap-1.5">
                          ${tr.offerInstanceIds.length
                            ? tr.offerInstanceIds.map((id) => renderInstanceChip(data.instancesById[id], id, tradeSpecs, `tr-chip-${chipSeq++}`)).join('')
                            : `<div class="text-[11px] text-rb-text-3 italic col-span-2">No items</div>`}
                        </div>
                        ${tr.offerBux > 0 ? `<div class="text-xs font-bold text-[#15803d] tabular-nums">+ ${tr.offerBux} R$ <span class="text-[11px] font-normal text-rb-text-3">(Recipient gets ${computeSellerPayout(tr.offerBux).net} R$ after 30% fee)</span></div>` : ''}
                      </div>
                      <div class="space-y-1.5">
                        <div class="text-[11px] font-bold uppercase text-[#475569] tabular-nums">${esc(toName)} Gives (RAP ${reqRap} R$)</div>
                        <div class="grid grid-cols-2 gap-1.5">
                          ${tr.requestInstanceIds.length
                            ? tr.requestInstanceIds.map((id) => renderInstanceChip(data.instancesById[id], id, tradeSpecs, `tr-chip-${chipSeq++}`)).join('')
                            : `<div class="text-[11px] text-rb-text-3 italic col-span-2">No items</div>`}
                        </div>
                        ${tr.requestBux > 0 ? `<div class="text-xs font-bold text-[#15803d] tabular-nums">+ ${tr.requestBux} R$ <span class="text-[11px] font-normal text-rb-text-3">(Recipient gets ${computeSellerPayout(tr.requestBux).net} R$ after 30% fee)</span></div>` : ''}
                      </div>
                    </div>
                  </article>
                `;
              }).join('')}
            </div>`
        }
      </div>
      <div id="tr-modal-host"></div>
    `;

    if (tradeSpecs.size > 0) {
      cancelTradesHydrate = hydrateAvatarImages(container, tradeSpecs);
    }

    const refreshBtn = container.querySelector<HTMLButtonElement>('#tr-refresh');
    refreshBtn?.addEventListener('click', async () => {
      if (refreshBtn.disabled) return;
      const origLabel = refreshBtn.textContent || 'Refresh';
      refreshBtn.disabled = true;
      refreshBtn.setAttribute('aria-busy', 'true');
      refreshBtn.textContent = 'Refreshing...';
      try {
        await fetchAndDraw();
      } finally {
        if (refreshBtn.isConnected) {
          refreshBtn.disabled = false;
          refreshBtn.removeAttribute('aria-busy');
          refreshBtn.textContent = origLabel;
        }
      }
    });
    container.querySelectorAll<HTMLButtonElement>('[data-ttab]').forEach((b) => {
      b.addEventListener('click', () => {
        activeTab = b.dataset.ttab as typeof activeTab;
        savedTradesTab = activeTab;
        if (cachedData) renderView(cachedData, mySeq);
        else void fetchAndDraw();
      });
    });
    container.querySelectorAll<HTMLElement>('[data-trade-item]').forEach((el) => {
      const open = () => cb.onOpenItem(el.dataset.tradeItem!);
      el.addEventListener('click', open);
      bindKeyActivate(el, open);
    });
    container.querySelectorAll<HTMLElement>('[data-trade-user]').forEach((el) => {
      el.addEventListener('click', () => cb.onOpenUser(el.dataset.tradeUser!));
    });
    const modalHost = container.querySelector<HTMLElement>('#tr-modal-host');
    container.querySelectorAll<HTMLButtonElement>('[data-tr-counter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const target = btn.dataset.trCounter;
        if (!target) return;
        const origTrade = data.trades.find((x) => x.id === btn.dataset.trCounterId);
        const prefill = origTrade
          ? {
              offerInstanceIds: [...origTrade.requestInstanceIds],
              requestInstanceIds: [...origTrade.offerInstanceIds],
              offerBux: origTrade.requestBux,
              requestBux: origTrade.offerBux,
            }
          : undefined;
        if (cb.onCounterTrade) {
          cb.onCounterTrade(target, () => {
            cb.onChanged();
            void fetchAndDraw();
          }, prefill);
          return;
        }
        if (!modalHost) return;
        if (activeCounterCleanup) { activeCounterCleanup(); activeCounterCleanup = null; }
        btn.disabled = true;
        void openTradeComposerModal(modalHost, target, {
          onCreated: () => {
            cb.onChanged();
            void fetchAndDraw();
          },
          onToast: cb.onToast,
        }, isStale, prefill).then((cleanup) => {
          btn.disabled = false;
          if (!cleanup) return;
          if (disposed || (isStale && isStale())) { cleanup(); return; }
          activeCounterCleanup = cleanup;
        });
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-tr-act]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        const trId = b.dataset.trId!;
        const act = b.dataset.trAct as 'accept' | 'decline' | 'cancel';
        if (act === 'accept') {
          const tr = data.trades.find((x) => x.id === trId);
          if (tr) {
            const fromName = data.usersById[tr.fromUserId]?.username || 'Player';
            const formatSide = (ids: readonly string[], bux: number, isReceiving: boolean) => {
              const parts: string[] = [];
              for (const id of ids) {
                const inst = data.instancesById[id];
                if (!inst) { parts.push(`Item (${id.slice(0, 8)})`); continue; }
                const def = getOfficialItemDef(inst.itemKey);
                const label = def?.name || inst.itemKey;
                parts.push(inst.serial !== null ? `${label} (#${inst.serial})` : label);
              }
              if (bux > 0) {
                parts.push(isReceiving
                  ? `${bux.toLocaleString('en-US')} R$ (${computeSellerPayout(bux).net.toLocaleString('en-US')} R$ after 30% fee)`
                  : `${bux.toLocaleString('en-US')} R$`);
              }
              return parts.length > 0 ? parts.join(', ') : 'nothing';
            };
            const sendRap = sumRap(tr.requestInstanceIds, data.instancesById);
            const recvRap = sumRap(tr.offerInstanceIds, data.instancesById);
            const sendSummary = formatSide(tr.requestInstanceIds, tr.requestBux, false);
            const recvSummary = formatSide(tr.offerInstanceIds, tr.offerBux, true);
            const rapDiff = sendRap - recvRap;
            const warning = rapDiff > 0
              ? ` Warning: You are giving ${rapDiff.toLocaleString('en-US')} R$ more in RAP than you receive (${sendRap.toLocaleString('en-US')} vs. ${recvRap.toLocaleString('en-US')} R$).`
              : '';
            const ok = await rbConfirm(
              'Confirm Trade Acceptance',
              `Accept trade with ${fromName}? You send: ${sendSummary} (RAP ${sendRap.toLocaleString('en-US')} R$). You receive: ${recvSummary} (RAP ${recvRap.toLocaleString('en-US')} R$).${warning}`,
              'Accept Trade',
              rapDiff > 0
            );
            if (!ok || isStale?.() || mySeq !== innerSeq) return;
          }
        }
        const escId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(trId) : trId.replace(/["\\]/g, '\\$&');
        const group = Array.from(container.querySelectorAll<HTMLButtonElement>(`[data-tr-act][data-tr-id="${escId}"], [data-tr-counter-id="${escId}"]`));
        const origLabel = b.textContent || '';
        const loadingLabel = act === 'accept' ? 'Accepting...' : act === 'decline' ? 'Declining...' : 'Cancelling...';
        group.forEach((btn) => { btn.disabled = true; });
        b.setAttribute('aria-busy', 'true');
        b.textContent = loadingLabel;
        let succeeded = false;
        try {
          await platformApi.respondToTrade(trId, act);
          succeeded = true;
          if (isStale?.() || mySeq !== innerSeq) return;
          cb.onToast(`Trade ${act === 'accept' ? 'accepted' : act === 'decline' ? 'declined' : 'cancelled'}!`);
          cb.onChanged();
          void fetchAndDraw();
        } catch (err) {
          cb.onToast((err as Error).message || 'Trade action failed.');
        } finally {
          if (!succeeded && b.isConnected) {
            group.forEach((btn) => { btn.disabled = false; });
            b.removeAttribute('aria-busy');
            b.textContent = origLabel;
          }
        }
      });
    });
  };

  const fetchAndDraw = async () => {
    const mySeq = ++innerSeq;
    let data: Awaited<ReturnType<typeof platformApi.fetchTrades>>;
    try {
      data = await platformApi.fetchTrades();
    } catch (err) {
      if (isStale?.() || mySeq !== innerSeq) return;
      container.innerHTML = `
        <div class="rbx-panel p-6 text-center space-y-3">
          <div class="text-sm font-bold text-[#b91c1c]">Failed to load Trades</div>
          <p class="text-xs text-rb-text-3">${esc((err as Error)?.message || 'Unexpected error.')}</p>
          <button id="tr-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs">Retry</button>
        </div>
      `;
      container.querySelector('#tr-retry')?.addEventListener('click', () => { void fetchAndDraw(); });
      return;
    }
    if (isStale?.() || mySeq !== innerSeq) return;
    cachedData = data;
    renderView(data, mySeq);
  };

  await fetchAndDraw();
  return () => {
    disposed = true;
    activeCounterCleanup?.();
    activeCounterCleanup = null;
    cancelTradesHydrate?.();
    cancelTradesHydrate = null;
  };
}

export async function openTradeComposerModal(
  host: HTMLElement,
  targetUsername: string,
  cb: { onCreated: () => void; onToast: (msg: string) => void },
  isStale?: () => boolean,
  prefill?: { offerInstanceIds?: string[]; requestInstanceIds?: string[]; offerBux?: number; requestBux?: number }
): Promise<(() => void) | void> {
  if (!platformApi.isOnline() || !platformApi.currentUser) {
    cb.onToast('Sign in to Roadblocks Online to trade.');
    return;
  }

  let loadCancelled = false;
  let releaseLoadingTrap: (() => void) | null = null;
  const dismissLoading = () => {
    loadCancelled = true;
    if (releaseLoadingTrap) {
      releaseLoadingTrap();
      releaseLoadingTrap = null;
    }
    if (!isStale?.()) host.innerHTML = '';
  };
  const canRenderLoading = typeof host.querySelector === 'function' && !host.innerHTML;
  if (canRenderLoading) {
    host.innerHTML = `
      <div class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4" id="trc-loading-backdrop">
        <div class="rbx-panel w-full max-w-md overflow-hidden" role="dialog" aria-modal="true" aria-busy="true" aria-label="Loading trade with ${esc(targetUsername)}">
          <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between">
            <h2 class="text-sm font-bold">Trade with ${esc(targetUsername)}</h2>
            <button id="trc-loading-close" type="button" class="text-xs font-bold text-blue-100 hover:text-white cursor-pointer">Close</button>
          </div>
          <div class="p-6 text-center text-xs text-rb-text-3">Loading Limited inventories...</div>
        </div>
      </div>
    `;
    const loadingDialog = host.querySelector<HTMLElement>('[role="dialog"]');
    if (loadingDialog) {
      releaseLoadingTrap = trapModalFocus(loadingDialog, { onEscape: dismissLoading });
    }
    host.querySelector('#trc-loading-close')?.addEventListener('click', dismissLoading);
    host.querySelector('#trc-loading-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) dismissLoading();
    });
  }

  const myAll = platformApi.currentUser.limitedInstances || [];
  const myTradable = myAll.filter((i) => i.resalePriceBux === null);
  let theirTradable: LimitedInstanceRecord[] = [];
  let theirAllCount = 0;
  try {
    const res = await platformApi.fetchUserLimiteds(targetUsername);
    if (loadCancelled || isStale?.()) {
      if (releaseLoadingTrap) { releaseLoadingTrap(); releaseLoadingTrap = null; }
      return;
    }
    theirAllCount = res.instances.length;
    theirTradable = res.instances.filter((i) => i.resalePriceBux === null);
  } catch (err) {
    if (releaseLoadingTrap) { releaseLoadingTrap(); releaseLoadingTrap = null; }
    if (canRenderLoading && !loadCancelled && !isStale?.()) host.innerHTML = '';
    if (loadCancelled || isStale?.()) return;
    cb.onToast((err as Error).message);
    return;
  }
  if (releaseLoadingTrap) { releaseLoadingTrap(); releaseLoadingTrap = null; }
  if (loadCancelled || isStale?.() || !platformApi.currentUser) return;

  const hasHiddenListed = myTradable.length < myAll.length || theirTradable.length < theirAllCount;
  const instById: Record<string, LimitedInstanceRecord> = {};
  for (const inst of myTradable) instById[inst.id] = inst;
  for (const inst of theirTradable) instById[inst.id] = inst;

  const myTradableIds = new Set(myTradable.map((i) => i.id));
  const theirTradableIds = new Set(theirTradable.map((i) => i.id));
  const selectedMine = new Set<string>((prefill?.offerInstanceIds || []).filter((id) => myTradableIds.has(id)));
  const selectedTheirs = new Set<string>((prefill?.requestInstanceIds || []).filter((id) => theirTradableIds.has(id)));
  let offerBux = Math.max(0, Math.floor(prefill?.offerBux || 0));
  let requestBux = Math.min(MAX_RESALE_PRICE_BUX, Math.max(0, Math.floor(prefill?.requestBux || 0)));

  let closed = false;
  let releaseFocusTrap: (() => void) | null = null;
  let cancelModalHydrate: (() => void) | null = null;
  const cleanup = () => {
    closed = true;
    if (cancelModalHydrate) {
      cancelModalHydrate();
      cancelModalHydrate = null;
    }
    if (releaseFocusTrap) {
      releaseFocusTrap();
      releaseFocusTrap = null;
    }
  };
  const close = () => {
    cleanup();
    host.innerHTML = '';
  };

  const modalSpecs = new Map<string, AvatarHydrationSpec>();
  let modalChipSeq = 0;
  const pickGrid = (list: LimitedInstanceRecord[], selected: Set<string>, side: 'mine' | 'theirs') => {
    if (list.length === 0) {
      return `<div class="text-xs text-rb-text-3 italic py-4 text-center">No unlisted Limited items available.</div>`;
    }
    return `<div class="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
      ${list.map((inst) => {
        const def = getOfficialItemDef(inst.itemKey);
        const name = def?.name || inst.itemKey;
        const mode: 'bust' | 'full' = def?.kind === 'tshirt' ? 'full' : 'bust';
        const cfg = itemAvatarFor(inst.itemKey);
        const cacheKey = `catalog:${inst.itemKey}`;
        const cached = getCachedAvatarPortrait(cfg, mode, null, cacheKey);
        const key = `trc-item-${modalChipSeq++}`;
        if (!cached) modalSpecs.set(key, { cfg, mode, cacheKey });
        const active = selected.has(inst.id);
        return `
          <button type="button" data-pick-side="${side}" data-pick-id="${esc(inst.id)}" aria-pressed="${active}"
            class="rbx-subpanel p-2 flex items-center gap-2 text-left cursor-pointer ${active ? 'border-2 border-rb-blue bg-[#eef5ff]' : ''}">
            <img ${cached ? '' : `data-avatar-key="${esc(key)}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="${esc(name)}" class="w-9 h-9 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0 object-cover" />
            <div class="min-w-0">
              <div class="text-[11px] font-bold text-[#143d70] truncate">${esc(name)}</div>
              <div class="text-rb-sm text-rb-text-3 tabular-nums">${inst.serial !== null ? `#${inst.serial}` : 'Limited'}</div>
            </div>
          </button>`;
      }).join('')}
    </div>`;
  };

  host.innerHTML = `
    <div class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4" id="trc-backdrop">
      <div class="rbx-panel w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col" role="dialog" aria-modal="true" aria-label="Trade with ${esc(targetUsername)}">
        <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between shrink-0">
          <h2 class="text-sm font-bold">Trade with ${esc(targetUsername)}</h2>
          <button id="trc-close" type="button" class="text-xs font-bold text-blue-100 hover:text-white cursor-pointer">Close</button>
        </div>
        <div class="p-5 space-y-4 overflow-y-auto">

        ${hasHiddenListed ? `<p class="text-[11px] text-rb-text-3">Items currently listed for sale are hidden until unlisted.</p>` : ''}

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div id="trc-mine-count" class="text-xs font-bold text-rb-blue-dark tabular-nums">Your Offer (${selectedMine.size}/${MAX_TRADE_ITEMS_PER_SIDE})</div>
              <div id="trc-mine-rap" class="text-[11px] font-bold text-[#0f766e] tabular-nums">RAP: ${sumRap(Array.from(selectedMine), instById).toLocaleString('en-US')} R$</div>
            </div>
            ${pickGrid(myTradable, selectedMine, 'mine')}
            <label class="block text-xs font-bold text-[#334155]">
              Add R$ (you have ${platformApi.currentUser!.roadbux} R$):
              <input id="trc-offer-bux" type="number" min="0" max="${platformApi.currentUser!.roadbux}" step="1" value="${offerBux}"
                class="mt-1 w-full rb-input px-2 py-1 text-xs tabular-nums" />
            </label>
            <div id="trc-offer-net" class="text-[11px] text-[#15803d] min-h-[16px] tabular-nums"></div>
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div id="trc-theirs-count" class="text-xs font-bold text-rb-blue-dark tabular-nums">Requesting (${selectedTheirs.size}/${MAX_TRADE_ITEMS_PER_SIDE})</div>
              <div id="trc-theirs-rap" class="text-[11px] font-bold text-[#0f766e] tabular-nums">RAP: ${sumRap(Array.from(selectedTheirs), instById).toLocaleString('en-US')} R$</div>
            </div>
            ${pickGrid(theirTradable, selectedTheirs, 'theirs')}
            <label class="block text-xs font-bold text-[#334155]">
              Request R$:
              <input id="trc-req-bux" type="number" min="0" max="1000000" step="1" value="${requestBux}"
                class="mt-1 w-full rb-input px-2 py-1 text-xs tabular-nums" />
            </label>
            <div id="trc-req-net" class="text-[11px] text-[#15803d] min-h-[16px] tabular-nums"></div>
          </div>
        </div>

        <p id="trc-bux-hint" class="text-[11px] text-rb-text-3">Only one side of a trade can include R$; entering R$ on one side resets the other side to 0.</p>

        <div class="flex items-center justify-end gap-2 pt-2 border-t border-[#cfd6e0]">
          <button id="trc-cancel" type="button" class="rbx-btn-grey px-4 py-2 rounded text-xs">Cancel</button>
          <button id="trc-send" type="button" class="rbx-btn-play px-5 py-2 rounded text-xs">Send Trade Offer</button>
        </div>
        </div>
      </div>
    </div>
  `;

  if (modalSpecs.size > 0) {
    cancelModalHydrate = hydrateAvatarImages(host, modalSpecs);
  }
  const dialogEl = host.querySelector<HTMLElement>('[role="dialog"]');
  if (dialogEl) {
    releaseFocusTrap = trapModalFocus(dialogEl, { onEscape: close });
  }
  host.querySelector('#trc-close')?.addEventListener('click', close);
  host.querySelector('#trc-cancel')?.addEventListener('click', close);
  host.querySelector('#trc-backdrop')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) close(); });

  const mineCountEl = host.querySelector('#trc-mine-count');
  const theirsCountEl = host.querySelector('#trc-theirs-count');
  const mineRapEl = host.querySelector('#trc-mine-rap');
  const theirsRapEl = host.querySelector('#trc-theirs-rap');
  host.querySelectorAll<HTMLButtonElement>('[data-pick-id]').forEach((b) => {
    b.addEventListener('click', () => {
      const isMine = b.dataset.pickSide === 'mine';
      const set = isMine ? selectedMine : selectedTheirs;
      const id = b.dataset.pickId!;
      if (set.has(id)) {
        set.delete(id);
      } else if (set.size < MAX_TRADE_ITEMS_PER_SIDE) {
        set.add(id);
      } else {
        cb.onToast(`Max ${MAX_TRADE_ITEMS_PER_SIDE} items per side.`);
        return;
      }
      const active = set.has(id);
      b.setAttribute('aria-pressed', String(active));
      b.classList.toggle('border-2', active);
      b.classList.toggle('border-rb-blue', active);
      b.classList.toggle('bg-[#eef5ff]', active);
      if (isMine) {
        if (mineCountEl) mineCountEl.textContent = `Your Offer (${selectedMine.size}/${MAX_TRADE_ITEMS_PER_SIDE})`;
        if (mineRapEl) mineRapEl.textContent = `RAP: ${sumRap(Array.from(selectedMine), instById).toLocaleString('en-US')} R$`;
      } else {
        if (theirsCountEl) theirsCountEl.textContent = `Requesting (${selectedTheirs.size}/${MAX_TRADE_ITEMS_PER_SIDE})`;
        if (theirsRapEl) theirsRapEl.textContent = `RAP: ${sumRap(Array.from(selectedTheirs), instById).toLocaleString('en-US')} R$`;
      }
    });
  });

  const offerInp = host.querySelector<HTMLInputElement>('#trc-offer-bux');
  const reqInp = host.querySelector<HTMLInputElement>('#trc-req-bux');
  const updateFeePreviews = () => {
    const oNet = host.querySelector('#trc-offer-net');
    const rNet = host.querySelector('#trc-req-net');
    if (oNet) oNet.textContent = offerBux > 0 ? `${targetUsername} receives ${computeSellerPayout(offerBux).net} R$ (30% fee)` : '';
    if (rNet) rNet.textContent = requestBux > 0 ? `You receive ${computeSellerPayout(requestBux).net} R$ (30% fee)` : '';
  };
  updateFeePreviews();
  offerInp?.addEventListener('input', () => {
    offerBux = Math.max(0, Math.floor(Number(offerInp.value) || 0));
    if (offerBux > 0 && requestBux > 0) { requestBux = 0; if (reqInp) reqInp.value = '0'; }
    updateFeePreviews();
  });
  reqInp?.addEventListener('input', () => {
    const raw = Number(reqInp.value);
    requestBux = Number.isFinite(raw) ? Math.min(MAX_RESALE_PRICE_BUX, Math.max(0, Math.floor(raw))) : 0;
    if (requestBux > 0 && offerBux > 0) { offerBux = 0; if (offerInp) offerInp.value = '0'; }
    updateFeePreviews();
  });

  const sendBtn = host.querySelector<HTMLButtonElement>('#trc-send');
  sendBtn?.addEventListener('click', async () => {
    if (sendBtn.disabled) return;
    const rawReqStr = reqInp ? reqInp.value.trim() : String(requestBux);
    const rawReq = rawReqStr === '' ? 0 : Number(rawReqStr);
    if (!Number.isFinite(rawReq) || !Number.isInteger(rawReq) || rawReq < 0 || rawReq > MAX_RESALE_PRICE_BUX) {
      cb.onToast(`Requested R$ must be a whole number between 0 and ${MAX_RESALE_PRICE_BUX.toLocaleString('en-US')}.`);
      return;
    }
    requestBux = rawReq;
    if (selectedMine.size === 0 && offerBux <= 0) {
      cb.onToast('Offer at least 1 item or some R$.');
      return;
    }
    if (selectedTheirs.size === 0 && requestBux <= 0) {
      cb.onToast('Request at least 1 item or some R$.');
      return;
    }
    const myRoadbux = platformApi.currentUser?.roadbux ?? 0;
    if (offerBux > myRoadbux) {
      cb.onToast(`You only have ${myRoadbux.toLocaleString('en-US')} R$ available.`);
      return;
    }
    const origLabel = sendBtn.textContent || 'Send Trade Offer';
    sendBtn.disabled = true;
    sendBtn.setAttribute('aria-busy', 'true');
    sendBtn.textContent = 'Sending...';
    let succeeded = false;
    try {
      await platformApi.createTrade({
        toUsername: targetUsername,
        offerInstanceIds: Array.from(selectedMine),
        offerBux,
        requestInstanceIds: Array.from(selectedTheirs),
        requestBux,
      });
      succeeded = true;
      if (closed || isStale?.()) return;
      close();
      cb.onToast(`Trade offer sent to ${targetUsername}!`);
      cb.onCreated();
    } catch (err) {
      if (!closed && !isStale?.()) {
        cb.onToast((err as Error).message || 'Failed to send trade offer.');
      }
    } finally {
      if (!succeeded && !closed && sendBtn.isConnected) {
        sendBtn.disabled = false;
        sendBtn.removeAttribute('aria-busy');
        sendBtn.textContent = origLabel;
      }
    }
  });

  return cleanup;
}
