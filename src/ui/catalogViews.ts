import { uiSound } from './uiSounds';
// Roadblocks Catalog (Marketplace) Browse Page & Item Detail Page.
// Zero fake sales counters; Klautthe owns Hats/T-Shirts/Bundles, Jemni owns Faces.

import {
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  defaultAvatar,
  type AvatarConfig,
} from '../engine/avatar';
import { renderAvatarPortrait } from '../engine/thumbnails';
import { AvatarViewport } from './avatarViewport';
import { platformApi } from '../platform/api';
import { store } from '../platform/store';
import { drawPixels16 } from './studioViews';
import { uiIcon } from './uiIcons';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export type CatalogCategory = 'featured' | 'hats' | 'faces' | 'tshirts' | 'bundles' | 'community';

export interface UnifiedCatalogItem {
  key: string;
  kind: 'hat' | 'face' | 'tshirt' | 'bundle' | 'custom-tshirt';
  rawId: number | string;
  name: string;
  creator: string;
  isOfficialCreator?: boolean;
  category: CatalogCategory;
  desc: string;
  priceTix: number;
  priceBux?: number;
  buxOnly?: boolean;
  featured: boolean;
  sales: number;
  createdAt: number;
  previewAvatar: AvatarConfig;
  customPixels?: number[] | null;
}

export function getAllCatalogItems(): UnifiedCatalogItem[] {
  const salesMap = platformApi.isOnlineMode() ? platformApi.catalogSales : {};
  const items: UnifiedCatalogItem[] = [];
  const baseMannequin = defaultAvatar();

  for (const h of HAT_DEFS) {
    if (h.id === 0) continue;
    items.push({
      key: `hat:${h.id}`,
      kind: 'hat',
      rawId: h.id,
      name: h.name,
      creator: h.creator, // Klautthe
      isOfficialCreator: true,
      category: 'hats',
      desc: h.desc,
      priceTix: h.costTix,
      priceBux: h.costBux,
      buxOnly: h.buxOnly,
      featured: !!h.featured,
      sales: salesMap[`hat-${h.id}`] || 0,
      createdAt: 1000 + h.id,
      previewAvatar: { ...baseMannequin, hat: h.id },
    });
  }

  for (const f of FACE_DEFS) {
    if (f.id === 0) continue;
    items.push({
      key: `face:${f.id}`,
      kind: 'face',
      rawId: f.id,
      name: f.name,
      creator: f.creator, // Jemni
      isOfficialCreator: true,
      category: 'faces',
      desc: f.desc,
      priceTix: f.costTix,
      priceBux: f.costBux,
      featured: !!f.featured,
      sales: salesMap[`face-${f.id}`] || 0,
      createdAt: 2000 + f.id,
      previewAvatar: { ...baseMannequin, face: f.id },
    });
  }

  for (const t of TSHIRT_DEFS) {
    if (t.id === 0) continue;
    items.push({
      key: `tshirt:${t.id}`,
      kind: 'tshirt',
      rawId: t.id,
      name: t.name,
      creator: t.creator, // Klautthe
      isOfficialCreator: true,
      category: 'tshirts',
      desc: t.desc,
      priceTix: t.costTix,
      priceBux: t.costBux,
      featured: !!t.featured,
      sales: salesMap[`tshirt-${t.id}`] || 0,
      createdAt: 3000 + t.id,
      previewAvatar: { ...baseMannequin, tshirt: t.id },
    });
  }

  for (const b of BUNDLE_DEFS) {
    items.push({
      key: `bundle:${b.id}`,
      kind: 'bundle',
      rawId: b.id,
      name: b.name,
      creator: b.creator, // Klautthe
      isOfficialCreator: true,
      category: 'bundles',
      desc: b.desc,
      priceTix: b.costTix,
      priceBux: b.costBux,
      featured: true,
      sales: salesMap[b.id] || 0,
      createdAt: 4000,
      previewAvatar: { ...b.colors, hat: b.hatId, face: b.faceId, tshirt: b.tshirtId },
    });
  }

  for (const c of platformApi.getVisibleCustomCatalog()) {
    items.push({
      key: `custom-tshirt:${c.id}`,
      kind: 'custom-tshirt',
      rawId: c.id,
      name: c.name,
      creator: c.creatorName,
      category: 'community',
      desc: c.description,
      priceTix: c.priceTix,
      featured: true,
      sales: c.sales || 0,
      createdAt: c.createdAt,
      previewAvatar: { ...baseMannequin, tshirt: 0 },
      customPixels: c.pixels16,
    });
  }

  return items;
}

export function isItemOwned(item: UnifiedCatalogItem): boolean {
  if (platformApi.isOnlineMode()) {
    const u = platformApi.currentUser;
    if (!u) return item.priceTix === 0;
    if (item.kind === 'hat') return item.priceTix === 0 || u.ownedHats.includes(Number(item.rawId));
    if (item.kind === 'face') return item.priceTix === 0 || u.ownedFaces.includes(Number(item.rawId));
    if (item.kind === 'tshirt') return item.priceTix === 0 || u.ownedTShirts.includes(Number(item.rawId));
    if (item.kind === 'custom-tshirt') return u.ownedCustomTShirts.includes(String(item.rawId)) || item.creator === u.username;
    return false;
  }
  if (item.kind === 'hat') return item.priceTix === 0 || store.isHatUnlocked(Number(item.rawId));
  if (item.kind === 'face') return item.priceTix === 0 || store.isFaceUnlocked(Number(item.rawId));
  if (item.kind === 'tshirt') return item.priceTix === 0 || store.isTShirtUnlocked(Number(item.rawId));
  if (item.kind === 'custom-tshirt') return store.get().ownedCustomTShirts.includes(String(item.rawId));
  return false;
}

export interface CatalogCallbacks {
  onOpenItem: (itemKey: string) => void;
  onOpenUser: (username: string) => void;
  onOpenTShirtMaker: () => void;
  onToast: (msg: string) => void;
  onRequireAuth: () => void;
  onBackToCatalog: () => void;
}

export interface CatalogFilterState {
  category: CatalogCategory;
  search: string;
  sort: 'popular' | 'price-asc' | 'price-desc' | 'newest';
  currency: 'all' | 'free' | 'tix' | 'bux';
}

export function renderCatalogBrowseView(
  container: HTMLElement,
  state: CatalogFilterState,
  onStateChange: () => void,
  cb: CatalogCallbacks
): void {
  const isOffline = platformApi.isOfflineMode();
  const all = getAllCatalogItems();
  const filtered = all.filter((item) => {
    if (state.category === 'featured' && !item.featured) return false;
    if (state.category !== 'featured' && item.category !== state.category) return false;
    if (state.currency === 'free' && item.priceTix > 0) return false;
    if (state.currency === 'tix' && (item.priceTix === 0 || item.buxOnly)) return false;
    if (state.currency === 'free' && item.buxOnly) return false;
    if (state.currency === 'bux' && !item.priceBux) return false;
    if (state.search) {
      const q = state.search.toLowerCase();
      if (!item.name.toLowerCase().includes(q) && !item.creator.toLowerCase().includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    if (state.sort === 'price-asc') return a.priceTix - b.priceTix;
    if (state.sort === 'price-desc') return b.priceTix - a.priceTix;
    if (state.sort === 'newest') return b.createdAt - a.createdAt;
    return b.sales - a.sales;
  });

  const cats: Array<[CatalogCategory, string]> = [
    ['featured', 'Featured'],
    ['hats', 'Hats & Gear'],
    ['faces', 'Faces'],
    ['tshirts', 'T-Shirts'],
    ['bundles', 'Bundles'],
    ['community', isOffline ? 'My Local T-Shirts' : 'Community Created'],
  ];

  container.innerHTML = `
    <div class="space-y-4">
      <div class="rbx-panel p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-extrabold text-[#16202c]">Roadblocks Catalog ${isOffline ? '<span class="text-xs font-bold px-2 py-0.5 rounded bg-[#fef3c7] text-[#92400e] border border-[#f59e0b] ml-1">Local</span>' : ''}</h1>
          <p class="text-xs text-[#556375]">Hats, T-Shirts &amp; Bundles by <strong>Klautthe</strong> · Faces by <strong>Jemni</strong> · Community 16×16 T-Shirts.</p>
        </div>
        <div class="flex flex-wrap lg:flex-nowrap items-center gap-1.5 shrink-0">
          <input id="catm-search" type="search" value="${esc(state.search)}" placeholder="Search Catalog..."
            class="bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5 text-xs w-36 outline-none focus:border-[#196ec7]" />
          <select id="catm-cur" class="bg-white border border-[#aeb7c4] rounded px-2 py-1.5 text-xs font-bold">
            <option value="all" ${state.currency === 'all' ? 'selected' : ''}>All Currencies</option>
            <option value="free" ${state.currency === 'free' ? 'selected' : ''}>Free</option>
            <option value="tix" ${state.currency === 'tix' ? 'selected' : ''}>Tix</option>
            <option value="bux" ${state.currency === 'bux' ? 'selected' : ''}>R$ (Roadbux)</option>
          </select>
          <select id="catm-sort" class="bg-white border border-[#aeb7c4] rounded px-2 py-1.5 text-xs font-bold">
            <option value="popular" ${state.sort === 'popular' ? 'selected' : ''}>Popular</option>
            <option value="price-asc" ${state.sort === 'price-asc' ? 'selected' : ''}>Price: Low to High</option>
            <option value="price-desc" ${state.sort === 'price-desc' ? 'selected' : ''}>Price: High to Low</option>
            <option value="newest" ${state.sort === 'newest' ? 'selected' : ''}>Newest</option>
          </select>
          <button id="catm-make-tsh" type="button" class="rbx-btn-blue px-3 py-1.5 rounded text-xs">+ Design T-Shirt</button>
        </div>
      </div>

      <div class="rbx-tab-strip">
        ${cats.map(([cid, label]) => `
          <button data-ccat="${cid}" type="button" class="rbx-tab-btn ${state.category === cid ? 'rbx-tab-btn-active' : ''}">${label}</button>
        `).join('')}
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
        ${filtered.length === 0
          ? `<div class="col-span-full rbx-panel p-8 text-center text-xs text-[#556375]">No Catalog items match your filter.</div>`
          : filtered.map((item) => {
              const owned = isItemOwned(item);
              const img = renderAvatarPortrait(item.previewAvatar, item.kind === 'bundle' || item.kind === 'tshirt' || item.kind === 'custom-tshirt' ? 'full' : 'bust', item.customPixels);
              return `
                <article class="rbx-card overflow-hidden flex flex-col cursor-pointer" data-open-item="${esc(item.key)}">
                  <div class="relative aspect-square bg-gradient-to-b from-[#98c8f2] to-[#d9ebfa] border-b border-[#c4ccd6] overflow-hidden">
                    <img src="${img}" alt="${esc(item.name)}" class="w-full h-full object-cover" />
                    ${owned ? `<span class="absolute top-2 right-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#1d8a34] text-white">Owned</span>` : ''}
                    ${item.buxOnly ? `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#2563eb] text-white inline-flex items-center gap-1">${uiIcon('sparkle', 'w-3 h-3')}SPECIAL</span>` : ''}
                    ${item.kind === 'custom-tshirt' ? `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#6b327c] text-white">Community</span>` : ''}
                  </div>
                  <div class="p-2.5 flex-1 flex flex-col justify-between gap-1">
                    <div>
                      <div class="text-xs font-extrabold text-[#143d70] truncate">${esc(item.name)}</div>
                      <div class="text-[11px] text-[#5d6b7d] flex items-center gap-1">
                        <span>By <span class="text-[#196ec7] font-bold">${esc(item.creator)}</span></span>
                        ${item.isOfficialCreator ? '<span class="rb-official-pill">OFFICIAL</span>' : ''}
                      </div>
                    </div>
                    <div class="flex items-center justify-between text-[11px] font-bold pt-1 border-t border-[#e5e9ef]">
                      ${item.buxOnly ? `<span class="text-[#2563eb]">Special</span>` : `<span class="text-[#b45309]">${item.priceTix === 0 ? 'Free' : `${item.priceTix} Tix`}</span>`}
                      ${item.priceBux ? `<span class="text-[#15803d]">${item.priceBux} R$</span>` : `<span class="text-[#64748b] font-normal">${item.sales} sold</span>`}
                    </div>
                  </div>
                </article>
              `;
            }).join('')
        }
      </div>
    </div>
  `;

  container.querySelector('#catm-search')?.addEventListener('input', (e) => {
    state.search = (e.target as HTMLInputElement).value;
    onStateChange();
  });
  container.querySelector('#catm-cur')?.addEventListener('change', (e) => {
    state.currency = (e.target as HTMLSelectElement).value as CatalogFilterState['currency'];
    onStateChange();
  });
  container.querySelector('#catm-sort')?.addEventListener('change', (e) => {
    state.sort = (e.target as HTMLSelectElement).value as CatalogFilterState['sort'];
    onStateChange();
  });
  container.querySelector('#catm-make-tsh')?.addEventListener('click', () => cb.onOpenTShirtMaker());
  container.querySelectorAll<HTMLButtonElement>('[data-ccat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.category = b.dataset.ccat as CatalogCategory;
      onStateChange();
    });
  });
  container.querySelectorAll<HTMLElement>('[data-open-item]').forEach((el) => {
    el.addEventListener('click', () => cb.onOpenItem(el.dataset.openItem!));
  });
}

export function mountCatalogItemDetailView(
  container: HTMLElement,
  itemKey: string,
  cb: CatalogCallbacks
): { dispose: () => void } {
  const item = getAllCatalogItems().find((x) => x.key === itemKey);
  if (!item) {
    container.innerHTML = `<div class="rbx-panel p-6 text-center text-sm">Catalog item not found. <button id="cid-back" class="text-[#196ec7] underline font-bold cursor-pointer">Back to Catalog</button></div>`;
    container.querySelector('#cid-back')?.addEventListener('click', cb.onBackToCatalog);
    return { dispose: () => {} };
  }

  let tryOnMine = false;
  const owned = isItemOwned(item);
  const moreItems = getAllCatalogItems().filter((x) => x.creator === item.creator && x.key !== item.key).slice(0, 6);
  const isOffline = platformApi.isOfflineMode();

  const getPreviewConfig = (): { cfg: AvatarConfig; px: number[] | null } => {
    const base = tryOnMine ? { ...platformApi.getActiveAvatar() } : { ...item.previewAvatar };
    if (item.kind === 'hat') base.hat = Number(item.rawId);
    if (item.kind === 'face') base.face = Number(item.rawId);
    if (item.kind === 'tshirt') base.tshirt = Number(item.rawId);
    if (item.kind === 'bundle') return { cfg: item.previewAvatar, px: null };
    if (item.kind === 'custom-tshirt') {
      base.tshirt = 0;
      return { cfg: base, px: item.customPixels || null };
    }
    return { cfg: base, px: tryOnMine ? platformApi.getActiveCustomTShirtPixels() : null };
  };

  container.innerHTML = `
    <div class="space-y-4">
      <div class="text-xs text-[#556375] flex items-center gap-1.5">
        <button id="cid-back" type="button" class="text-[#196ec7] font-bold hover:underline cursor-pointer">Catalog</button>
        <span>&rsaquo;</span>
        <span class="font-bold text-[#1d2430]">${esc(item.name)}</span>
      </div>

      <section class="rbx-panel p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div class="lg:col-span-5 flex flex-col items-center gap-3">
          <div class="w-full aspect-square max-w-[360px] rounded border border-[#aeb7c4] overflow-hidden bg-[#7eb8ee] relative">
            <canvas id="cid-3d-canvas" class="block w-full h-full cursor-grab active:cursor-grabbing"></canvas>
            <button id="cid-tryon" type="button" class="absolute bottom-2.5 right-2.5 rbx-btn-blue px-3 py-1 rounded text-xs">
              Try On My Avatar
            </button>
          </div>
          ${item.customPixels ? `<div class="flex items-center gap-2 text-xs text-[#556375]"><span>16×16 Pixel Art Decal:</span><canvas id="cid-px" width="48" height="48" class="border border-[#aeb7c4] bg-white rounded-xs" style="image-rendering:pixelated"></canvas></div>` : ''}
        </div>

        <div class="lg:col-span-7 flex flex-col gap-4">
          <div class="space-y-3">
            <div>
              <span class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase bg-[#e2e8f0] text-[#334155]">${esc(item.kind.replace('-', ' '))}</span>
              <h1 class="text-2xl font-extrabold text-[#16202c] mt-1">${esc(item.name)}</h1>
              <div class="text-xs text-[#556375] mt-0.5 flex items-center gap-1.5 flex-wrap">
                <span>By <button id="cid-creator" type="button" class="text-[#196ec7] font-bold hover:underline cursor-pointer">${esc(item.creator)}</button></span>
                ${item.isOfficialCreator ? '<span class="rb-official-pill">OFFICIAL</span>' : ''}
                <span>· <strong>${item.sales}</strong> Sales</span>
              </div>
            </div>
            <p class="text-xs leading-relaxed text-[#354354] rbx-subpanel p-3">${esc(item.desc)}</p>

            <div class="rbx-subpanel p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div class="text-[11px] font-bold uppercase text-[#5c6a7c]">Price</div>
                <div class="flex items-center gap-3 mt-0.5">
                  ${item.buxOnly
                    ? `<span class="text-xl font-extrabold text-[#15803d]">${item.priceBux} R$</span><span class="text-[11px] font-bold text-[#2563eb]">Special item · R$ only</span>`
                    : `<span class="text-xl font-extrabold text-[#b45309]">${item.priceTix === 0 ? 'FREE' : `${item.priceTix} Tix`}</span>
                  ${item.priceBux ? `<span class="text-base font-extrabold text-[#15803d]">or ${item.priceBux} R$</span>` : ''}`}
                </div>
              </div>
              <div class="flex flex-wrap gap-2">
                ${owned
                  ? `<button id="cid-wear" type="button" class="rbx-btn-blue px-6 py-2.5 rounded text-sm">Owned — Wear Now</button>`
                  : `${item.buxOnly ? '' : `<button id="cid-buy-tix" type="button" class="rbx-btn-play px-6 py-2.5 rounded text-sm">${item.priceTix === 0 ? 'Get Free & Wear' : `Buy with ${item.priceTix} Tix`}</button>`}
                     ${item.priceBux ? `<button id="cid-buy-bux" type="button" class="rbx-btn-blue px-4 py-2.5 rounded text-sm">Buy (${item.priceBux} R$)</button>` : ''}`
                }
              </div>
            </div>
          </div>

          ${!isOffline ? `
            <div class="pt-3 border-t border-[#d0d7e0] space-y-2.5">
              <h2 class="text-sm font-extrabold text-[#16202c]">Item Comments</h2>
              <form id="cid-comment-form" class="flex gap-2">
                <input id="cid-comment-in" type="text" maxlength="200" placeholder="Leave a comment about this item..."
                  class="flex-1 bg-white border border-[#aeb7c4] rounded px-2.5 py-1.5 text-xs" />
                <button type="submit" class="rbx-btn-blue px-3.5 py-1.5 rounded text-xs">Post</button>
              </form>
              <div id="cid-comments-list" class="space-y-2 max-h-44 overflow-y-auto text-xs text-[#556375]">Loading comments...</div>
            </div>
          ` : `<div class="pt-3 border-t border-[#d0d7e0] text-xs text-[#556375]">Item purchases in Offline Sandbox save locally to your browser profile.</div>`}
        </div>
      </section>

      ${moreItems.length ? `
      <section class="rbx-panel overflow-hidden">
        <div class="rbx-panel-header px-4 py-2 text-sm">More from ${esc(item.creator)}</div>
        <div class="p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          ${moreItems.map((m) => `
            <article class="rbx-card overflow-hidden cursor-pointer" data-open-item="${esc(m.key)}">
              <div class="aspect-square bg-gradient-to-b from-[#98c8f2] to-[#d9ebfa] border-b border-[#c4ccd6]">
                <img src="${renderAvatarPortrait(m.previewAvatar, m.kind === 'bundle' || m.kind === 'tshirt' || m.kind === 'custom-tshirt' ? 'full' : 'bust', m.customPixels)}" alt="${esc(m.name)}" class="w-full h-full object-cover" />
              </div>
              <div class="p-2">
                <div class="text-xs font-extrabold text-[#143d70] truncate">${esc(m.name)}</div>
                <div class="text-[11px] font-bold ${m.buxOnly ? 'text-[#2563eb]' : 'text-[#b45309]'}">${m.buxOnly ? `${m.priceBux} R$` : m.priceTix === 0 ? 'Free' : `${m.priceTix} Tix`}</div>
              </div>
            </article>`).join('')}
        </div>
      </section>` : ''}
    </div>
  `;
  container.querySelectorAll<HTMLElement>('[data-open-item]').forEach((el) => {
    el.addEventListener('click', () => cb.onOpenItem(el.dataset.openItem!));
  });

  const canvas = container.querySelector('#cid-3d-canvas') as HTMLCanvasElement;
  const initPv = getPreviewConfig();
  const vp = new AvatarViewport(canvas, initPv.cfg, initPv.px);

  if (item.customPixels) {
    const pxc = container.querySelector('#cid-px') as HTMLCanvasElement | null;
    if (pxc) drawPixels16(pxc, item.customPixels);
  }

  container.querySelector('#cid-back')?.addEventListener('click', cb.onBackToCatalog);
  container.querySelector('#cid-creator')?.addEventListener('click', () => cb.onOpenUser(item.creator));
  container.querySelector('#cid-tryon')?.addEventListener('click', (e) => {
    tryOnMine = !tryOnMine;
    (e.currentTarget as HTMLButtonElement).textContent = tryOnMine ? 'Show Mannequin' : 'Try On My Avatar';
    const next = getPreviewConfig();
    vp.setAvatar(next.cfg, next.px);
  });

  const equipItem = async () => {
    const av = { ...platformApi.getActiveAvatar() };
    if (item.kind === 'hat') av.hat = Number(item.rawId);
    if (item.kind === 'face') av.face = Number(item.rawId);
    if (item.kind === 'tshirt') av.tshirt = Number(item.rawId);
    if (item.kind === 'bundle') {
      const b = BUNDLE_DEFS.find((x) => x.id === item.rawId);
      if (b) Object.assign(av, b.colors, { hat: b.hatId, face: b.faceId, tshirt: b.tshirtId });
    }
    if (item.kind === 'custom-tshirt') {
      av.tshirt = 0;
      await platformApi.updateProfile({ avatar: av, customTShirtId: String(item.rawId), customTShirtPixels: item.customPixels || null });
    } else {
      await platformApi.updateProfile({ avatar: av });
    }
    cb.onToast(`Equipped "${item.name}"!`);
  };

  const doBuy = async (currency: 'tix' | 'bux') => {
    if (owned) {
      await equipItem();
      return;
    }
    if (platformApi.isOnlineMode() && !platformApi.currentUser) {
      cb.onRequireAuth();
      return;
    }
    try {
      await platformApi.buyCatalogItem(item.kind, item.rawId, currency);
      uiSound('uiPurchase');
      await equipItem();
      cb.onOpenItem(item.key);
    } catch (err) {
      cb.onToast((err as Error).message);
    }
  };

  container.querySelector('#cid-buy-tix')?.addEventListener('click', () => doBuy('tix'));
  container.querySelector('#cid-buy-bux')?.addEventListener('click', () => doBuy('bux'));
  container.querySelector('#cid-wear')?.addEventListener('click', () => equipItem());

  if (!isOffline) {
    const listEl = container.querySelector('#cid-comments-list') as HTMLElement;
    const renderComments = async () => {
      const comments = await platformApi.fetchItemComments(item.key);
      if (comments.length === 0) {
        listEl.innerHTML = `<div class="text-[#64748b]">No comments yet.</div>`;
        return;
      }
      listEl.innerHTML = comments.map((c) => `
        <div class="rbx-subpanel p-2 flex items-start gap-2">
          <img src="${renderAvatarPortrait(c.avatar, 'bust')}" class="w-7 h-7 rounded-xs border border-[#b6bec9] bg-[#9ec5eb]" />
          <div>
            <strong class="text-[#196ec7]">${esc(c.author)}</strong>
            <p class="text-[#243040]">${esc(c.text)}</p>
          </div>
        </div>
      `).join('');
    };
    renderComments();

    container.querySelector('#cid-comment-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!platformApi.isOnline() || !platformApi.currentUser) { cb.onRequireAuth(); return; }
      const inp = container.querySelector('#cid-comment-in') as HTMLInputElement;
      if (!inp.value.trim()) return;
      await platformApi.postItemComment(item.key, inp.value);
      inp.value = '';
      renderComments();
    });
  }

  return { dispose: () => vp.dispose() };
}
