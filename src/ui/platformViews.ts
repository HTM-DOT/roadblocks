// Platform UI Modules: Private Messages (Inbox), Global Leaderboards,
// Classic Trade Currency Modal, Daily Quests Widget, and Avatar Outfits Panel.

import { platformApi } from '../platform/api';
import {
  DAILY_QUEST_DEFS,
  TIX_PER_ROADBUX,
  MAX_SAVED_OUTFITS,
  type DailyQuestState,
} from '../platform/quests';
import { renderAvatarPortrait } from '../engine/thumbnails';
import type { SavedOutfitRecord } from '../../server/types';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface PlatformViewCallbacks {
  onOpenUser: (username: string) => void;
  onOpenPlace: (placeId: string) => void;
  onToast: (msg: string) => void;
  onRequireAuth: () => void;
  onRefreshTopbar: () => void;
}

/**
 * Daily Login Streak + 3 Daily Quests widget for the Home page (Online & Offline).
 */
export function renderDailyQuestsCardHtml(quests: DailyQuestState, streak: number, isOffline: boolean): string {
  const rows = DAILY_QUEST_DEFS.map((q) => {
    const cur = Math.min(q.target, quests.progress[q.id] || 0);
    const pct = Math.round((cur / q.target) * 100);
    const claimed = !!quests.claimed[q.id];
    const done = cur >= q.target;
    return `
      <div class="rbx-subpanel p-2.5 flex items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="font-extrabold text-[#16202c] truncate">${esc(q.title)}</span>
            <span class="font-mono text-[11px] font-bold text-[#134a8a]">${cur}/${q.target}</span>
          </div>
          <div class="text-[11px] text-[#556375]">${esc(q.description)}</div>
          <div class="h-1.5 bg-[#dbe2eb] rounded-full overflow-hidden mt-1.5">
            <div class="h-full ${done ? 'bg-[#16a34a]' : 'bg-[#196ec7]'}" style="width:${pct}%"></div>
          </div>
        </div>
        <div class="shrink-0 text-right">
          <div class="text-[10px] font-bold text-[#9a6700] mb-1">+${q.rewardTix} Tix · +${q.rewardBux} R$</div>
          ${claimed
            ? `<span class="inline-block px-2.5 py-1 rounded bg-[#dcfce7] text-[#15803d] text-[10px] font-extrabold">Claimed &#10003;</span>`
            : done
              ? `<button data-claim-quest="${q.id}" type="button" class="rbx-btn-play px-3 py-1 rounded text-[11px]">Claim</button>`
              : `<span class="inline-block px-2 py-0.5 rounded bg-[#e2e8f0] text-[#475569] text-[10px] font-bold">In Progress</span>`
          }
        </div>
      </div>
    `;
  }).join('');

  return `
    <section class="rbx-panel overflow-hidden">
      <div class="rbx-panel-header px-4 py-2 flex items-center justify-between gap-2 text-sm">
        <span>Daily Quests &amp; Login Streak</span>
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-full bg-[#fef3c7] border border-[#f59e0b] text-[#92400e] text-[10px] font-extrabold">
            &#128293; Day ${streak} Streak
          </span>
          <button id="home-open-trade" type="button" class="rbx-btn-grey px-2.5 py-0.5 rounded text-[11px]">
            Trade Currency
          </button>
        </div>
      </div>
      <div class="p-3.5 space-y-2">
        ${isOffline || platformApi.currentUser
          ? rows
          : `<div class="text-xs text-[#556375] p-2 text-center">Sign in to track Daily Quests and claim bonus Tix &amp; Roadbux!</div>`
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
      try {
        const res = await platformApi.claimDailyQuest(btn.dataset.claimQuest!);
        onToast(`Quest Reward: +${res.rewardTix} Tix, +${res.rewardBux} R$!`);
        onClaimed();
      } catch (err) {
        onToast((err as Error).message);
      }
    });
  });
}

/**
 * Classic Roadblocks Trade Currency Modal (Tix <-> Roadbux, 10 Tix = 1 R$).
 */
export function openTradeCurrencyModal(
  modalHost: HTMLElement,
  onCompleted: () => void,
  onToast: (msg: string) => void
): void {
  const render = () => {
    const tix = platformApi.getActiveTix();
    const bux = platformApi.getActiveRoadbux();
    modalHost.innerHTML = `
      <div class="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4" id="tc-backdrop">
        <div class="w-full max-w-md bg-white border-2 border-[#134a8a] rounded shadow-2xl overflow-hidden text-[#16202c]">
          <div class="bg-[#18569c] text-white px-4 py-2.5 flex items-center justify-between">
            <span class="font-extrabold text-sm">Trade Currency (Tix &harr; Roadbux)</span>
            <button id="tc-close" type="button" class="text-xs font-bold text-blue-100 hover:text-white cursor-pointer">Close</button>
          </div>
          <div class="p-4 space-y-3 text-xs">
            <div class="grid grid-cols-2 gap-2.5">
              <div class="rbx-subpanel p-2.5 text-center">
                <div class="text-[10px] font-bold uppercase text-[#556375]">Your Tix</div>
                <div class="text-lg font-black text-[#9a6700] tabular-nums">${tix.toLocaleString()}</div>
              </div>
              <div class="rbx-subpanel p-2.5 text-center">
                <div class="text-[10px] font-bold uppercase text-[#556375]">Your Roadbux</div>
                <div class="text-lg font-black text-[#15803d] tabular-nums">R$ ${bux.toLocaleString()}</div>
              </div>
            </div>
            <div class="bg-[#eff6ff] border border-[#93c5fd] rounded px-3 py-2 text-[11px] text-[#1e3a8a] font-bold text-center">
              Classic Fixed Rate: ${TIX_PER_ROADBUX} Tix = 1 R$ (zero fees)
            </div>
            <form id="tc-form" class="space-y-2.5">
              <div>
                <label class="block font-bold mb-1">Direction</label>
                <select id="tc-dir" class="w-full bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5 text-xs font-bold">
                  <option value="tix_to_bux">Trade Tix &rarr; Roadbux (${TIX_PER_ROADBUX} Tix per 1 R$)</option>
                  <option value="bux_to_tix">Trade Roadbux &rarr; Tix (1 R$ per ${TIX_PER_ROADBUX} Tix)</option>
                </select>
              </div>
              <div>
                <label class="block font-bold mb-1">Roadbux Units (1 = ${TIX_PER_ROADBUX} Tix)</label>
                <input id="tc-amt" type="number" min="1" max="10000" step="1" value="1"
                  class="w-full bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5 text-xs font-mono font-bold" />
              </div>
              <div id="tc-preview" class="text-[11px] font-bold text-[#354354]"></div>
              <div id="tc-err" class="text-xs font-bold text-[#dc2626] hidden"></div>
              <button type="submit" class="rbx-btn-play w-full py-2 rounded text-xs font-extrabold">Convert Currency</button>
            </form>
          </div>
        </div>
      </div>
    `;

    const close = () => { modalHost.innerHTML = ''; };
    modalHost.querySelector('#tc-close')?.addEventListener('click', close);
    modalHost.querySelector('#tc-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) close();
    });

    const dirEl = modalHost.querySelector('#tc-dir') as HTMLSelectElement;
    const amtEl = modalHost.querySelector('#tc-amt') as HTMLInputElement;
    const prevEl = modalHost.querySelector('#tc-preview') as HTMLElement;
    const errEl = modalHost.querySelector('#tc-err') as HTMLElement;

    const updatePreview = () => {
      const u = Math.max(1, Math.floor(Number(amtEl.value) || 0));
      prevEl.textContent = dirEl.value === 'tix_to_bux'
        ? `Spend ${u * TIX_PER_ROADBUX} Tix -> Receive ${u} R$`
        : `Spend ${u} R$ -> Receive ${u * TIX_PER_ROADBUX} Tix`;
    };
    dirEl.addEventListener('change', updatePreview);
    amtEl.addEventListener('input', updatePreview);
    updatePreview();

    modalHost.querySelector('#tc-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.classList.add('hidden');
      const dir = dirEl.value as 'tix_to_bux' | 'bux_to_tix';
      const u = Math.floor(Number(amtEl.value) || 0);
      try {
        const res = await platformApi.exchangeCurrency(dir, u);
        onToast(`Converted ${res.spentLabel} into ${res.gainedLabel}!`);
        onCompleted();
        render();
      } catch (err) {
        errEl.textContent = (err as Error).message;
        errEl.classList.remove('hidden');
      }
    });
  };
  render();
}

/**
 * Saved Avatar Outfits Panel for Avatar Customizer (Online & Offline).
 */
export function renderSavedOutfitsPanelHtml(outfits: readonly SavedOutfitRecord[]): string {
  return `
    <div class="rbx-panel p-3.5 space-y-2.5 text-xs">
      <div class="flex items-center justify-between">
        <span class="font-extrabold text-[#134a8a]">Saved Outfits (${outfits.length}/${MAX_SAVED_OUTFITS})</span>
      </div>
      <form id="av-save-outfit-form" class="flex gap-1.5">
        <input id="av-outfit-name" type="text" maxlength="28" placeholder="Outfit name (e.g. Knight)"
          class="flex-1 bg-white border border-[#aeb7c4] rounded px-2 py-1 text-xs" />
        <button type="submit" class="rbx-btn-blue px-3 py-1 rounded text-xs" ${outfits.length >= MAX_SAVED_OUTFITS ? 'disabled' : ''}>Save</button>
      </form>
      ${outfits.length === 0
        ? `<div class="text-[11px] text-[#556375]">No saved outfits yet. Customize your avatar and save a look for 1-click switching!</div>`
        : `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
            ${outfits.map((o) => `
              <div class="rbx-subpanel p-2 flex flex-col justify-between gap-1.5">
                <div class="flex items-center gap-2">
                  <img src="${renderAvatarPortrait(o.avatar, 'bust', o.customTShirtId ? (platformApi.getVisibleCustomCatalog().find((c) => c.id === o.customTShirtId)?.pixels16 || null) : null)}" alt="" class="w-9 h-9 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0" />
                  <div class="font-bold text-[#16202c] truncate text-[11px]">${esc(o.name)}</div>
                </div>
                <div class="flex gap-1">
                  <button data-wear-outfit="${esc(o.id)}" type="button" class="rbx-btn-play flex-1 py-0.5 rounded text-[10px]">Wear</button>
                  <button data-del-outfit="${esc(o.id)}" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[10px] text-[#b91c1c]">&times;</button>
                </div>
              </div>
            `).join('')}
          </div>`
      }
    </div>
  `;
}

/**
 * Private Messages / Inbox Page (#/messages).
 */
export async function renderMessagesView(
  container: HTMLElement,
  initialComposeTo: string,
  cb: PlatformViewCallbacks
): Promise<void> {
  if (!platformApi.isOnline()) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-2">
        <h1 class="text-lg font-extrabold text-[#16202c]">Private Messages</h1>
        <p class="text-xs text-[#556375]">Switch to Roadblocks Online and sign in to send and read Private Messages.</p>
      </div>
    `;
    return;
  }
  if (!platformApi.currentUser) {
    container.innerHTML = `
      <div class="rbx-panel p-8 text-center space-y-3">
        <h1 class="text-lg font-extrabold text-[#16202c]">Private Messages</h1>
        <p class="text-xs text-[#556375]">Sign in to access your Inbox and message other Roadblocks players.</p>
        <button id="msg-signin-btn" type="button" class="rbx-btn-play px-5 py-2 rounded text-xs">Sign In</button>
      </div>
    `;
    container.querySelector('#msg-signin-btn')?.addEventListener('click', () => cb.onRequireAuth());
    return;
  }

  let activeTab: 'inbox' | 'sent' | 'compose' = initialComposeTo ? 'compose' : 'inbox';
  let composeTo = initialComposeTo;
  let composeSubject = '';

  const load = async () => {
    const data = await platformApi.fetchMessages();
    container.innerHTML = `
      <div class="space-y-4">
        <div class="rbx-panel p-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 class="text-xl font-extrabold text-[#16202c]">Messages</h1>
            <p class="text-xs text-[#556375]">Private player-to-player Inbox on Roadblocks Online.</p>
          </div>
          <div class="flex gap-1.5 text-xs">
            <button data-mtab="inbox" type="button" class="${activeTab === 'inbox' ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-3 py-1.5 rounded">
              Inbox ${data.unread > 0 ? `(${data.unread})` : ''}
            </button>
            <button data-mtab="sent" type="button" class="${activeTab === 'sent' ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-3 py-1.5 rounded">
              Sent (${data.sent.length})
            </button>
            <button data-mtab="compose" type="button" class="${activeTab === 'compose' ? 'rbx-btn-play' : 'rbx-btn-grey'} px-3 py-1.5 rounded">
              + Compose
            </button>
          </div>
        </div>

        <section class="rbx-panel p-4">
          ${activeTab === 'compose'
            ? `<form id="pm-compose-form" class="space-y-3 max-w-lg text-xs">
                 <div>
                   <label class="block font-bold mb-1">To (Username)</label>
                   <input id="pm-to" type="text" required maxlength="18" value="${esc(composeTo)}" placeholder="Enter username..."
                     class="w-full bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5" />
                 </div>
                 <div>
                   <label class="block font-bold mb-1">Subject</label>
                   <input id="pm-subj" type="text" maxlength="80" value="${esc(composeSubject)}" placeholder="Hello!"
                     class="w-full bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5" />
                 </div>
                 <div>
                   <label class="block font-bold mb-1">Message</label>
                   <textarea id="pm-body" rows="4" required maxlength="600" placeholder="Write your message..."
                     class="w-full bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5"></textarea>
                 </div>
                 <button type="submit" class="rbx-btn-play px-5 py-2 rounded text-xs">Send Message</button>
               </form>`
            : activeTab === 'inbox'
              ? (data.inbox.length === 0
                  ? `<div class="text-xs text-[#556375] text-center py-6">Your inbox is empty.</div>`
                  : `<div class="space-y-2.5">
                      ${data.inbox.map((m) => `
                        <div class="rbx-subpanel p-3 ${m.read ? '' : 'border-[#196ec7] bg-[#eff6ff]'} space-y-1.5" data-msg-row="${esc(m.id)}">
                          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div class="flex items-center gap-2">
                              ${!m.read ? `<span class="px-1.5 py-0.5 rounded bg-[#196ec7] text-white text-[10px] font-bold">NEW</span>` : ''}
                              <span class="font-extrabold text-[#16202c]">${esc(m.subject)}</span>
                              <span class="text-[#556375]">from <button data-open-user="${esc(m.fromUsername)}" type="button" class="font-bold text-[#196ec7] hover:underline cursor-pointer">${esc(m.fromUsername)}</button></span>
                            </div>
                            <span class="text-[11px] text-[#64748b]">${new Date(m.createdAt).toLocaleString()}</span>
                          </div>
                          <p class="text-xs text-[#243040] whitespace-pre-wrap">${esc(m.body)}</p>
                          <div class="flex gap-2 pt-1">
                            ${!m.read ? `<button data-mark-read="${esc(m.id)}" type="button" class="rbx-btn-grey px-2.5 py-0.5 rounded text-[11px]">Mark Read</button>` : ''}
                            <button data-reply-to="${esc(m.fromUsername)}" data-reply-subj="${esc(m.subject)}" type="button" class="rbx-btn-blue px-2.5 py-0.5 rounded text-[11px]">Reply</button>
                          </div>
                        </div>
                      `).join('')}
                    </div>`)
              : (data.sent.length === 0
                  ? `<div class="text-xs text-[#556375] text-center py-6">No sent messages yet.</div>`
                  : `<div class="space-y-2.5">
                      ${data.sent.map((m) => `
                        <div class="rbx-subpanel p-3 space-y-1">
                          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <span class="font-extrabold text-[#16202c]">${esc(m.subject)}</span>
                              <span class="text-[#556375]"> to <button data-open-user="${esc(m.toUsername)}" type="button" class="font-bold text-[#196ec7] hover:underline cursor-pointer">${esc(m.toUsername)}</button></span>
                            </div>
                            <span class="text-[11px] text-[#64748b]">${new Date(m.createdAt).toLocaleString()}</span>
                          </div>
                          <p class="text-xs text-[#243040] whitespace-pre-wrap">${esc(m.body)}</p>
                        </div>
                      `).join('')}
                    </div>`)
          }
        </section>
      </div>
    `;

    container.querySelectorAll<HTMLButtonElement>('[data-mtab]').forEach((b) => {
      b.addEventListener('click', () => {
        activeTab = b.dataset.mtab as 'inbox' | 'sent' | 'compose';
        load();
      });
    });
    container.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
      el.addEventListener('click', () => cb.onOpenUser(el.dataset.openUser!));
    });
    container.querySelectorAll<HTMLButtonElement>('[data-mark-read]').forEach((b) => {
      b.addEventListener('click', async () => {
        await platformApi.markMessageRead(b.dataset.markRead!);
        cb.onRefreshTopbar();
        load();
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-reply-to]').forEach((b) => {
      b.addEventListener('click', () => {
        composeTo = b.dataset.replyTo || '';
        const orig = b.dataset.replySubj || '';
        composeSubject = orig.startsWith('Re:') ? orig : `Re: ${orig}`;
        activeTab = 'compose';
        load();
      });
    });
    container.querySelector('#pm-compose-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const to = (container.querySelector('#pm-to') as HTMLInputElement).value.trim();
      const subj = (container.querySelector('#pm-subj') as HTMLInputElement).value.trim();
      const body = (container.querySelector('#pm-body') as HTMLTextAreaElement).value.trim();
      try {
        await platformApi.sendMessage(to, subj, body);
        cb.onToast(`Message sent to ${to}!`);
        composeTo = '';
        composeSubject = '';
        activeTab = 'sent';
        load();
      } catch (err) {
        cb.onToast((err as Error).message);
      }
    });
  };
  await load();
}

/**
 * Global Leaderboards Page (#/leaderboards) — 100% real server/local stats.
 */
export async function renderLeaderboardsView(
  container: HTMLElement,
  cb: PlatformViewCallbacks
): Promise<void> {
  const data = await platformApi.fetchLeaderboards();

  const renderPlayerList = (
    title: string,
    unit: string,
    rows: Array<{ username: string; value: number; label?: string; avatar: any; customTShirtPixels?: number[] | null }>
  ) => `
    <section class="rbx-panel overflow-hidden">
      <div class="rbx-panel-header px-4 py-2 text-sm">${esc(title)}</div>
      <div class="p-3 divide-y divide-[#e2e8f0] text-xs">
        ${rows.length === 0
          ? `<div class="py-5 text-center text-[#556375]">No records yet. Play rounds to claim the #1 spot!</div>`
          : rows.map((r, i) => `
              <div class="py-2 flex items-center justify-between gap-2">
                <div class="flex items-center gap-2.5 min-w-0 cursor-pointer" data-open-user="${esc(r.username)}">
                  <span class="w-6 text-center font-mono font-black ${i === 0 ? 'text-[#ca8a04]' : i === 1 ? 'text-[#64748b]' : i === 2 ? 'text-[#b45309]' : 'text-[#94a3b8]'}">#${i + 1}</span>
                  <img src="${renderAvatarPortrait(r.avatar, 'bust', r.customTShirtPixels)}" alt="" class="w-8 h-8 rounded-xs border border-[#aeb7c4] bg-[#9ec5eb] shrink-0" />
                  <span class="font-extrabold text-[#196ec7] hover:underline truncate">${esc(r.username)}</span>
                </div>
                <span class="font-mono font-extrabold text-[#16202c] shrink-0">${esc(r.label || `${r.value} ${unit}`)}</span>
              </div>
            `).join('')
        }
      </div>
    </section>
  `;

  container.innerHTML = `
    <div class="space-y-4">
      <div class="rbx-panel p-4">
        <h1 class="text-xl font-extrabold text-[#16202c]">Global Leaderboards</h1>
        <p class="text-xs text-[#556375]">Live rankings computed directly from real player matches and Place visits.</p>
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        ${renderPlayerList('Top Round Winners', 'Wins', data.topWins)}
        ${renderPlayerList('Top Brickbattle KOs', 'KOs', data.topKos)}
        ${renderPlayerList('Fastest Mega Fun Obby', '', data.topObby)}
        <section class="rbx-panel overflow-hidden">
          <div class="rbx-panel-header px-4 py-2 text-sm">Most Visited Places</div>
          <div class="p-3 divide-y divide-[#e2e8f0] text-xs">
            ${data.topPlaces.length === 0
              ? `<div class="py-5 text-center text-[#556375]">No Place visits recorded yet.</div>`
              : data.topPlaces.map((p, i) => `
                  <div class="py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-[#f8fafc] px-1 rounded" data-open-place="${esc(p.id)}">
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="w-6 text-center font-mono font-black text-[#64748b]">#${i + 1}</span>
                      <div class="min-w-0">
                        <div class="font-extrabold text-[#143d70] truncate">${esc(p.title)}</div>
                        <div class="text-[11px] text-[#556375]">by ${esc(p.creatorName)}</div>
                      </div>
                    </div>
                    <span class="font-mono font-extrabold text-[#16202c] shrink-0">${p.visits.toLocaleString()} visits</span>
                  </div>
                `).join('')
            }
          </div>
        </section>
      </div>
    </div>
  `;

  container.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
    el.addEventListener('click', () => cb.onOpenUser(el.dataset.openUser!));
  });
  container.querySelectorAll<HTMLElement>('[data-open-place]').forEach((el) => {
    el.addEventListener('click', () => cb.onOpenPlace(el.dataset.openPlace!));
  });
}
