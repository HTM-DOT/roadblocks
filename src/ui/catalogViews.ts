import { uiSound } from './uiSounds';
// Roadblocks Catalog (Marketplace) Browse Page & Item Detail Page.
// Single-currency pricing, Limited / Limited-U / 24h countdown, RAP, and R$ Resale market.

import {
  BRICK_PALETTE,
  shirtRes,
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  defaultAvatar,
  formatItemPrice,
  isItemFree,
  type AvatarConfig,
  type ItemCurrency,
} from '../engine/avatar';
import { computeSellerPayout, formatCountdown, MAX_RESALE_PRICE_BUX, MIN_RESALE_PRICE_BUX, validateResalePrice } from '../platform/economy';
import {
  AVATAR_PLACEHOLDER_SVG,
  getCachedAvatarPortrait,
  hydrateAvatarImages,
  type AvatarHydrationSpec,
} from '../engine/thumbnails';
import { AvatarViewport } from './avatarViewport';
import { platformApi } from '../platform/api';
import { store } from '../platform/store';
import { ALL_BADGES } from '../platform/places';

function drawPixels16(canvas: HTMLCanvasElement, pixels: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const n = shirtRes(pixels.length) || 16;
  const cw = w / n;
  const ch = h / n;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v = pixels[r * n + c] || 0;
      if (v > 0 && v <= BRICK_PALETTE.length) {
        ctx.fillStyle = BRICK_PALETTE[v - 1].hex;
        ctx.fillRect(Math.floor(c * cw), Math.floor(r * ch), Math.ceil(cw), Math.ceil(ch));
      }
    }
  }
}
import { uiIcon } from './uiIcons';
import { rbConfirm } from './rbDialog';
import type { AvatarPose } from './avatarViewport';
import type { LimitedItemMeta } from '../../server/types';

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

export type CatalogCategory = 'featured' | 'limiteds' | 'hats' | 'faces' | 'tshirts' | 'bundles' | 'community';

export interface UnifiedCatalogItem {
  key: string;
  kind: 'hat' | 'face' | 'tshirt' | 'bundle' | 'custom-tshirt';
  rawId: number | string;
  name: string;
  creator: string;
  isOfficialCreator?: boolean;
  category: CatalogCategory;
  desc: string;
  currency: ItemCurrency;
  price: number;
  featured: boolean;
  sales: number;
  createdAt: number;
  previewAvatar: AvatarConfig;
  portraitMode?: 'bust' | 'full';
  customPixels?: number[] | null;
  limitedMeta?: LimitedItemMeta;
  badgeReq?: string;
  bundleOnly?: string;
  bundleStockMeta?: { minted: number; stock: number };
  bestResaleBux: number | null;
  rapBux: number | null;
  offSale: boolean;
}

function getEffectiveLimitedMeta(key: string): LimitedItemMeta | undefined {
  if (platformApi.isOnlineMode()) {
    return platformApi.limitedMeta[key];
  }
  // Offline fallback: reflect static Limited-U stock for visual consistency
  if (key.startsWith('hat:')) {
    const h = HAT_DEFS.find((x) => x.id === Number(key.slice(4)));
    if (h?.limitedUStock) {
      return { itemKey: key, status: 'limited-u', stock: h.limitedUStock, minted: 0, recentSales: [] };
    }
  }
  if (key.startsWith('face:')) {
    const f = FACE_DEFS.find((x) => x.id === Number(key.slice(5)));
    if (f?.limitedUStock) {
      return { itemKey: key, status: 'limited-u', stock: f.limitedUStock, minted: 0, recentSales: [] };
    }
  }
  return undefined;
}

function isItemLimitedOrScheduled(m?: LimitedItemMeta): boolean {
  return !!m && (m.status === 'limited' || m.status === 'limited-u' || m.status === 'scheduled');
}

function isItemOffSale(m?: LimitedItemMeta): boolean {
  if (!m) return false;
  if (m.status === 'limited') return true;
  if (m.status === 'limited-u') return m.minted >= (m.stock ?? 0);
  if (m.status === 'scheduled' && m.scheduledLimitedAt !== undefined) return Date.now() >= m.scheduledLimitedAt;
  return false;
}

export function getAllCatalogItems(): UnifiedCatalogItem[] {
  const salesMap = platformApi.isOnlineMode() ? platformApi.catalogSales : {};
  const listings = platformApi.isOnlineMode() ? platformApi.resaleListings : [];
  const rapMap = platformApi.isOnlineMode() ? platformApi.rapByItem : {};
  const bestByKey: Record<string, number> = {};
  for (const l of listings) {
    if (bestByKey[l.itemKey] === undefined || l.priceBux < bestByKey[l.itemKey]) {
      bestByKey[l.itemKey] = l.priceBux;
    }
  }

  const items: UnifiedCatalogItem[] = [];
  const baseMannequin = defaultAvatar();

  for (const h of HAT_DEFS) {
    if (h.id === 0) continue;
    const key = `hat:${h.id}`;
    const limitedMeta = getEffectiveLimitedMeta(key);
    items.push({
      key,
      kind: 'hat',
      rawId: h.id,
      name: h.name,
      creator: h.creator,
      isOfficialCreator: true,
      category: 'hats',
      desc: h.desc,
      currency: h.currency,
      price: h.price,
      featured: !!h.featured,
      sales: salesMap[`hat-${h.id}`] || 0,
      createdAt: 1000 + h.id,
      previewAvatar: { ...baseMannequin, hat: h.id },
      portraitMode: h.portraitMode,
      limitedMeta,
      badgeReq: h.badgeReq,
      bundleOnly: h.bundleOnly,
      bestResaleBux: bestByKey[key] ?? null,
      rapBux: rapMap[key] ?? null,
      offSale: isItemOffSale(limitedMeta),
    });
  }

  for (const f of FACE_DEFS) {
    if (f.id === 0) continue;
    const key = `face:${f.id}`;
    const limitedMeta = getEffectiveLimitedMeta(key);
    items.push({
      key,
      kind: 'face',
      rawId: f.id,
      name: f.name,
      creator: f.creator,
      isOfficialCreator: true,
      category: 'faces',
      desc: f.desc,
      currency: f.currency,
      price: f.price,
      featured: !!f.featured,
      sales: salesMap[`face-${f.id}`] || 0,
      createdAt: 2000 + f.id,
      previewAvatar: { ...baseMannequin, face: f.id },
      limitedMeta,
      bundleOnly: f.bundleOnly,
      bestResaleBux: bestByKey[key] ?? null,
      rapBux: rapMap[key] ?? null,
      offSale: isItemOffSale(limitedMeta),
    });
  }

  for (const t of TSHIRT_DEFS) {
    if (t.id === 0) continue;
    const key = `tshirt:${t.id}`;
    const limitedMeta = getEffectiveLimitedMeta(key);
    let parentSoldOut = false;
    if (t.bundleOnly) {
      const parentBundle = BUNDLE_DEFS.find((b) => b.id === t.bundleOnly);
      if (parentBundle?.limitedUStock && parentBundle.limitedUStock > 0) {
        const pHatMeta = getEffectiveLimitedMeta(`hat:${parentBundle.hatId}`);
        const pFaceMeta = getEffectiveLimitedMeta(`face:${parentBundle.faceId}`);
        parentSoldOut = Math.max(pHatMeta?.minted ?? 0, pFaceMeta?.minted ?? 0) >= parentBundle.limitedUStock;
      }
    }
    items.push({
      key,
      kind: 'tshirt',
      rawId: t.id,
      name: t.name,
      creator: t.creator,
      isOfficialCreator: true,
      category: 'tshirts',
      desc: t.desc,
      currency: t.currency,
      price: t.price,
      featured: !!t.featured,
      sales: salesMap[`tshirt-${t.id}`] || 0,
      createdAt: 3000 + t.id,
      previewAvatar: { ...baseMannequin, tshirt: t.id },
      limitedMeta,
      bundleOnly: t.bundleOnly,
      bestResaleBux: bestByKey[key] ?? null,
      rapBux: rapMap[key] ?? null,
      offSale: isItemOffSale(limitedMeta) || parentSoldOut,
    });
  }

  for (const b of BUNDLE_DEFS) {
    const hatMeta = getEffectiveLimitedMeta(`hat:${b.hatId}`);
    const faceMeta = getEffectiveLimitedMeta(`face:${b.faceId}`);
    const shirtMeta = getEffectiveLimitedMeta(`tshirt:${b.tshirtId}`);
    let bundleStockMeta: { minted: number; stock: number } | undefined;
    let offSale: boolean;
    if (b.limitedUStock && b.limitedUStock > 0) {
      const minted = Math.max(hatMeta?.minted ?? 0, faceMeta?.minted ?? 0);
      bundleStockMeta = { minted, stock: b.limitedUStock };
      offSale = minted >= b.limitedUStock || [hatMeta, faceMeta, shirtMeta].some(
        (m) => m && (m.status === 'limited' || (m.status === 'scheduled' && m.scheduledLimitedAt !== undefined && Date.now() >= m.scheduledLimitedAt))
      );
    } else {
      offSale = [hatMeta, faceMeta, shirtMeta].some(
        (m) => m && (m.status === 'limited' || m.status === 'limited-u' || (m.status === 'scheduled' && m.scheduledLimitedAt !== undefined && Date.now() >= m.scheduledLimitedAt))
      );
    }
    items.push({
      key: `bundle:${b.id}`,
      kind: 'bundle',
      rawId: b.id,
      name: b.name,
      creator: b.creator,
      isOfficialCreator: true,
      category: 'bundles',
      desc: b.desc,
      currency: b.currency,
      price: b.price,
      featured: true,
      sales: salesMap[b.id] || 0,
      createdAt: 4000,
      previewAvatar: { ...b.colors, hat: b.hatId, face: b.faceId, tshirt: b.tshirtId },
      bundleStockMeta,
      bestResaleBux: null,
      rapBux: null,
      offSale,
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
      currency: c.priceTix === 0 ? 'free' : 'tix',
      price: c.priceTix,
      featured: true,
      sales: c.sales || 0,
      createdAt: c.createdAt,
      previewAvatar: { ...baseMannequin, tshirt: 0 },
      customPixels: c.pixels16,
      bestResaleBux: null,
      rapBux: null,
      offSale: false,
    });
  }

  return items;
}

export function isItemOwned(item: UnifiedCatalogItem): boolean {
  if (platformApi.isOnlineMode()) {
    const u = platformApi.currentUser;
    if (!u) return isItemFree(item);
    if (item.kind === 'hat') {
      const def = HAT_DEFS.find((x) => x.id === Number(item.rawId));
      const hasBadge = def?.badgeReq ? Boolean(u.badges?.[def.badgeReq]) : false;
      return isItemFree(item) || u.ownedHats.includes(Number(item.rawId)) || hasBadge;
    }
    if (item.kind === 'face') return isItemFree(item) || u.ownedFaces.includes(Number(item.rawId));
    if (item.kind === 'tshirt') return isItemFree(item) || u.ownedTShirts.includes(Number(item.rawId));
    if (item.kind === 'bundle') {
      const b = BUNDLE_DEFS.find((x) => x.id === String(item.rawId));
      if (!b) return false;
      return isItemFree(item) || (
        (b.hatId === 0 || u.ownedHats.includes(b.hatId)) &&
        (b.faceId === 0 || u.ownedFaces.includes(b.faceId)) &&
        (b.tshirtId === 0 || u.ownedTShirts.includes(b.tshirtId))
      );
    }
    if (item.kind === 'custom-tshirt') return u.ownedCustomTShirts.includes(String(item.rawId)) || item.creator === u.username;
    return false;
  }
  if (item.kind === 'hat') return isItemFree(item) || store.isHatUnlocked(Number(item.rawId));
  if (item.kind === 'face') return isItemFree(item) || store.isFaceUnlocked(Number(item.rawId));
  if (item.kind === 'tshirt') return isItemFree(item) || store.isTShirtUnlocked(Number(item.rawId));
  if (item.kind === 'bundle') {
    const b = BUNDLE_DEFS.find((x) => x.id === String(item.rawId));
    if (!b) return false;
    return isItemFree(item) || (
      store.isHatUnlocked(b.hatId) &&
      store.isFaceUnlocked(b.faceId) &&
      store.isTShirtUnlocked(b.tshirtId)
    );
  }
  if (item.kind === 'custom-tshirt') return store.get().ownedCustomTShirts.includes(String(item.rawId));
  return false;
}

export function isItemEquipped(item: UnifiedCatalogItem): boolean {
  if (!platformApi.isOfflineMode() && !platformApi.currentUser) return false;
  const av = platformApi.getActiveAvatar();
  const activeCustomId = platformApi.isOnlineMode()
    ? (platformApi.currentUser?.customTShirtId ?? null)
    : store.get().customTShirtId;
  if (item.kind === 'hat') return av.hat === Number(item.rawId);
  if (item.kind === 'face') return av.face === Number(item.rawId);
  if (item.kind === 'tshirt') return !activeCustomId && av.tshirt === Number(item.rawId);
  if (item.kind === 'custom-tshirt') return activeCustomId === String(item.rawId);
  if (item.kind === 'bundle') {
    const b = BUNDLE_DEFS.find((x) => x.id === String(item.rawId));
    if (!b) return false;
    return av.hat === b.hatId && av.face === b.faceId && av.tshirt === b.tshirtId && !activeCustomId;
  }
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
  sort: 'popular' | 'price-asc' | 'price-desc' | 'rap-desc' | 'newest';
  currency: 'all' | 'free' | 'tix' | 'bux';
  ownership?: 'all' | 'owned' | 'unowned';
}

function renderLimitedBadge(item: UnifiedCatalogItem): string {
  const m = item.limitedMeta;
  if (!m) {
    if (item.bundleStockMeta) {
      const left = Math.max(0, item.bundleStockMeta.stock - item.bundleStockMeta.minted);
      return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-warning text-white inline-flex items-center gap-1 tabular-nums">LIMITED U · ${left > 0 ? `${left}/${item.bundleStockMeta.stock}` : 'SOLD OUT'}</span>`;
    }
    if (item.offSale) return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#475569] text-white">OFF SALE</span>`;
    if (item.kind === 'custom-tshirt') return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-navy text-white">Community</span>`;
    return '';
  }
  if (m.status === 'limited-u') {
    const left = Math.max(0, (m.stock ?? 0) - m.minted);
    return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-warning text-white inline-flex items-center gap-1 tabular-nums">LIMITED U · ${left > 0 ? `${left}/${m.stock}` : 'SOLD OUT'}</span>`;
  }
  if (m.status === 'limited') {
    return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#15803d] text-white inline-flex items-center gap-1">LIMITED</span>`;
  }
  if (m.status === 'scheduled' && m.scheduledLimitedAt !== undefined) {
    const rem = m.scheduledLimitedAt - Date.now();
    if (rem <= 0) {
      return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#15803d] text-white">LIMITED</span>`;
    }
    return `<span class="absolute top-2 left-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-[#b91c1c] text-white tabular-nums">LIMITED IN ${formatCountdown(rem)}</span>`;
  }
  return '';
}

function sortPriceValue(item: UnifiedCatalogItem): number {
  if (item.offSale && item.bestResaleBux !== null) return item.bestResaleBux * 20;
  if (item.currency === 'bux') return item.price * 20;
  return item.price;
}

export function renderCatalogBrowseView(
  container: HTMLElement,
  state: CatalogFilterState,
  _onStateChange: () => void,
  cb: CatalogCallbacks
): { dispose: () => void } {
  const isOffline = platformApi.isOfflineMode();
  const all = getAllCatalogItems();

  const cats: Array<[CatalogCategory, string]> = [
    ['featured', 'Featured'],
    ['limiteds', 'Limiteds'],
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
          <h1 class="text-xl font-bold text-[#16202c]">Roadblocks Catalog ${isOffline ? '<span class="text-xs font-bold px-2 py-0.5 rounded bg-[#fef3c7] text-[#92400e] border border-[#f59e0b] ml-1">Local</span>' : ''}</h1>
          <p class="text-xs text-rb-text-3">Single-currency economy · Limited &amp; Limited-U collectibles · Hats/T-Shirts/Bundles by <strong>Klautthe</strong> · Faces by <strong>Jemni</strong>.</p>
        </div>
        <div class="flex flex-wrap lg:flex-nowrap items-center gap-1.5 shrink-0">
          <input id="catm-search" type="search" aria-label="Search catalog" value="${esc(state.search)}" placeholder="Search Catalog..."
            class="rb-input px-2.5 py-1.5 text-xs w-36" />
          <select id="catm-cur" aria-label="Filter by currency" class="rb-input px-2 py-1.5 text-xs font-bold">
            <option value="all" ${state.currency === 'all' ? 'selected' : ''}>All Currencies</option>
            <option value="free" ${state.currency === 'free' ? 'selected' : ''}>Free</option>
            <option value="tix" ${state.currency === 'tix' ? 'selected' : ''}>Tix</option>
            <option value="bux" ${state.currency === 'bux' ? 'selected' : ''}>R$ (Roadbux)</option>
          </select>
          <select id="catm-own" aria-label="Filter by ownership" class="rb-input px-2 py-1.5 text-xs font-bold">
            <option value="all" ${(state.ownership ?? 'all') === 'all' ? 'selected' : ''}>All Items</option>
            <option value="owned" ${state.ownership === 'owned' ? 'selected' : ''}>Owned</option>
            <option value="unowned" ${state.ownership === 'unowned' ? 'selected' : ''}>Unowned</option>
          </select>
          <select id="catm-sort" aria-label="Sort catalog items" class="rb-input px-2 py-1.5 text-xs font-bold">
            <option value="popular" ${state.sort === 'popular' ? 'selected' : ''}>Popular</option>
            <option value="price-asc" ${state.sort === 'price-asc' ? 'selected' : ''}>Price: Low to High</option>
            <option value="price-desc" ${state.sort === 'price-desc' ? 'selected' : ''}>Price: High to Low</option>
            <option value="rap-desc" ${state.sort === 'rap-desc' ? 'selected' : ''}>RAP: High to Low</option>
            <option value="newest" ${state.sort === 'newest' ? 'selected' : ''}>Newest</option>
          </select>
          <button id="catm-make-tsh" type="button" class="rbx-btn-blue px-3 py-1.5 rounded text-xs">+ Design T-Shirt</button>
        </div>
      </div>

      <div class="rbx-tab-strip" role="tablist" aria-label="Catalog categories">
        ${cats.map(([cid, label]) => `
          <button data-ccat="${cid}" type="button" role="tab" aria-selected="${state.category === cid}" class="rbx-tab-btn ${state.category === cid ? 'rbx-tab-btn-active' : ''}">${label}</button>
        `).join('')}
      </div>

      <div id="catm-grid" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5"></div>
    </div>
  `;

  const gridEl = container.querySelector('#catm-grid') as HTMLElement;
  let cancelHydrate: (() => void) | null = null;
  let searchDebounce = 0;

  const renderGrid = () => {
    if (cancelHydrate) {
      cancelHydrate();
      cancelHydrate = null;
    }

    const filtered = all.filter((item) => {
      if (state.category === 'featured' && !item.featured) return false;
      if (state.category === 'limiteds' && !isItemLimitedOrScheduled(item.limitedMeta) && !item.bundleStockMeta) return false;
      if (state.category !== 'featured' && state.category !== 'limiteds' && item.category !== state.category) return false;
      if (state.currency === 'free' && !isItemFree(item)) return false;
      if (state.currency === 'tix' && item.currency !== 'tix') return false;
      if (state.currency === 'bux' && item.currency !== 'bux') return false;
      const ownFilter = state.ownership ?? 'all';
      if (ownFilter === 'owned' && !isItemOwned(item)) return false;
      if (ownFilter === 'unowned' && isItemOwned(item)) return false;
      if (state.search) {
        const q = state.search.toLowerCase();
        if (!item.name.toLowerCase().includes(q) && !item.creator.toLowerCase().includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      if (state.sort === 'price-asc') return sortPriceValue(a) - sortPriceValue(b);
      if (state.sort === 'price-desc') return sortPriceValue(b) - sortPriceValue(a);
      if (state.sort === 'rap-desc') return (b.rapBux ?? -1) - (a.rapBux ?? -1) || sortPriceValue(b) - sortPriceValue(a);
      if (state.sort === 'newest') return b.createdAt - a.createdAt;
      return b.sales - a.sales;
    });

    const hydrationSpecs = new Map<string, AvatarHydrationSpec>();
    gridEl.innerHTML = filtered.length === 0
      ? `<div class="col-span-full rbx-panel p-8 text-center text-xs text-rb-text-3">No Catalog items match your filter.</div>`
      : filtered.map((item) => {
          const owned = isItemOwned(item);
          const equipped = isItemEquipped(item);
          const mode: 'bust' | 'full' = item.portraitMode ?? (item.kind === 'bundle' || item.kind === 'tshirt' || item.kind === 'custom-tshirt' ? 'full' : 'bust');
          const cacheKey = `catalog:${item.key}`;
          const cached = getCachedAvatarPortrait(item.previewAvatar, mode, item.customPixels, cacheKey);
          if (!cached) {
            hydrationSpecs.set(item.key, {
              cfg: item.previewAvatar,
              mode,
              customPixels: item.customPixels,
              cacheKey,
            });
          }
          const priceColor = item.currency === 'bux' ? 'text-[#15803d]' : 'text-rb-warning';
          const footerLeft = item.offSale
            ? (item.bestResaleBux !== null
                ? `<span class="text-[#15803d] tabular-nums">From ${item.bestResaleBux.toLocaleString('en-US')} R$</span>`
                : `<span class="text-rb-text-3">Off Sale</span>`)
            : (item.bundleOnly
                ? `<span class="text-rb-blue-dark">Bundle Only</span>`
                : `<span class="${priceColor} tabular-nums">${formatItemPrice(item)}</span>`);
          const footerRight = item.rapBux !== null
            ? `<span class="text-[#0f766e] tabular-nums">RAP ${item.rapBux.toLocaleString('en-US')} R$</span>`
            : `<span class="text-rb-text-3 font-normal tabular-nums">${item.sales} sold</span>`;
          return `
            <article class="rbx-card overflow-hidden flex flex-col cursor-pointer" role="button" tabindex="0" data-open-item="${esc(item.key)}">
              <div class="relative aspect-square bg-gradient-to-b from-[#98c8f2] to-[#d9ebfa] border-b border-[#c4ccd6] overflow-hidden">
                <img ${cached ? '' : `data-avatar-key="${esc(item.key)}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="${esc(item.name)}" class="w-full h-full object-cover" />
                ${equipped ? `<span class="absolute top-2 right-2 rb-badge rb-badge-green">Equipped</span>` : (owned ? `<span class="absolute top-2 right-2 px-1.5 py-0.5 rounded-xs text-rb-sm font-bold bg-rb-success text-white">Owned</span>` : '')}
                ${renderLimitedBadge(item)}
              </div>
              <div class="p-2.5 flex-1 flex flex-col justify-between gap-1">
                <div>
                  <div class="text-xs font-bold text-[#143d70] truncate">${esc(item.name)}</div>
                  <div class="text-[11px] text-[#5d6b7d] flex items-center gap-1">
                    <span>By <span class="text-rb-blue font-bold">${esc(item.creator)}</span></span>
                    ${item.isOfficialCreator ? '<span class="rb-official-pill">OFFICIAL</span>' : ''}
                  </div>
                </div>
                <div class="flex items-center justify-between text-[11px] font-bold pt-1 border-t border-[#e5e9ef]">
                  ${footerLeft}
                  ${footerRight}
                </div>
              </div>
            </article>
          `;
        }).join('');

    gridEl.querySelectorAll<HTMLElement>('[data-open-item]').forEach((el) => {
      const open = () => cb.onOpenItem(el.dataset.openItem!);
      el.addEventListener('click', open);
      bindKeyActivate(el, open);
    });
    if (hydrationSpecs.size > 0) {
      cancelHydrate = hydrateAvatarImages(gridEl, hydrationSpecs);
    }
  };

  renderGrid();

  container.querySelector('#catm-search')?.addEventListener('input', (e) => {
    const inp = e.target as HTMLInputElement;
    state.search = inp.value;
    window.clearTimeout(searchDebounce);
    searchDebounce = window.setTimeout(() => {
      renderGrid();
    }, 120);
  });
  container.querySelector('#catm-cur')?.addEventListener('change', (e) => {
    state.currency = (e.target as HTMLSelectElement).value as CatalogFilterState['currency'];
    renderGrid();
  });
  container.querySelector('#catm-own')?.addEventListener('change', (e) => {
    state.ownership = (e.target as HTMLSelectElement).value as NonNullable<CatalogFilterState['ownership']>;
    renderGrid();
  });
  container.querySelector('#catm-sort')?.addEventListener('change', (e) => {
    state.sort = (e.target as HTMLSelectElement).value as CatalogFilterState['sort'];
    renderGrid();
  });
  container.querySelector('#catm-make-tsh')?.addEventListener('click', () => cb.onOpenTShirtMaker());
  container.querySelectorAll<HTMLButtonElement>('[data-ccat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.category = b.dataset.ccat as CatalogCategory;
      container.querySelectorAll<HTMLButtonElement>('[data-ccat]').forEach((x) => {
        const active = x.dataset.ccat === state.category;
        x.classList.toggle('rbx-tab-btn-active', active);
        x.setAttribute('aria-selected', String(active));
      });
      renderGrid();
    });
  });

  return {
    dispose: () => {
      window.clearTimeout(searchDebounce);
      if (cancelHydrate) {
        cancelHydrate();
        cancelHydrate = null;
      }
    },
  };
}

export function mountCatalogItemDetailView(
  container: HTMLElement,
  itemKey: string,
  cb: CatalogCallbacks
): { dispose: () => void } {
  const item = getAllCatalogItems().find((x) => x.key === itemKey);
  if (!item) {
    container.innerHTML = `<div class="rbx-panel p-6 text-center text-sm">Catalog item not found. <button id="cid-back" class="text-rb-blue underline font-bold cursor-pointer">Back to Catalog</button></div>`;
    container.querySelector('#cid-back')?.addEventListener('click', cb.onBackToCatalog);
    return { dispose: () => {} };
  }

  let tryOnMine = false;
  const owned = isItemOwned(item);
  let equipped = isItemEquipped(item);
  const badgeReq = item.badgeReq;
  const badgeName = badgeReq ? (ALL_BADGES.find((b) => b.id === badgeReq)?.name || badgeReq) : null;
  const hasReqBadge = badgeReq
    ? (platformApi.isOnlineMode() ? Boolean(platformApi.currentUser?.badges?.[badgeReq]) : Boolean(store.get().badges?.[badgeReq]))
    : false;
  const moreItems = getAllCatalogItems().filter((x) => x.creator === item.creator && x.key !== item.key).slice(0, 6);
  const isOffline = platformApi.isOfflineMode();
  const meta = item.limitedMeta;
  const isLimitedActive = meta?.status === 'limited' || meta?.status === 'limited-u';
  const isLimitedU = meta?.status === 'limited-u';
  const remainingStock = isLimitedU ? Math.max(0, (meta.stock ?? 0) - meta.minted) : 0;
  const isBundleLimitedU = !!item.bundleStockMeta;
  const bundleRemaining = item.bundleStockMeta ? Math.max(0, item.bundleStockMeta.stock - item.bundleStockMeta.minted) : 0;
  const canBuyOfficial = !item.bundleOnly && !item.offSale && (!owned || (!isOffline && ((isLimitedU && remainingStock > 0) || (isBundleLimitedU && bundleRemaining > 0))));
  const itemListings = platformApi.isOnlineMode()
    ? platformApi.resaleListings.filter((l) => l.itemKey === item.key)
    : [];
  const myInstances = platformApi.isOnlineMode() && platformApi.currentUser?.limitedInstances
    ? platformApi.currentUser.limitedInstances.filter((i) => i.itemKey === item.key)
    : [];

  const getPreviewConfig = (): { cfg: AvatarConfig; px: number[] | null } => {
    const base = tryOnMine ? { ...platformApi.getActiveAvatar() } : { ...item.previewAvatar };
    if (item.kind === 'hat') base.hat = Number(item.rawId);
    if (item.kind === 'face') base.face = Number(item.rawId);
    if (item.kind === 'tshirt') {
      base.tshirt = Number(item.rawId);
      return { cfg: base, px: null };
    }
    if (item.kind === 'bundle') {
      if (!tryOnMine) return { cfg: { ...item.previewAvatar }, px: null };
      const b = BUNDLE_DEFS.find((x) => x.id === String(item.rawId));
      if (b) {
        base.hat = b.hatId;
        base.face = b.faceId;
        base.tshirt = b.tshirtId;
      }
      return { cfg: base, px: null };
    }
    if (item.kind === 'custom-tshirt') {
      base.tshirt = 0;
      return { cfg: base, px: item.customPixels || null };
    }
    return { cfg: base, px: tryOnMine ? platformApi.getActiveCustomTShirtPixels() : null };
  };

  const statusPillHtml = meta?.status === 'limited-u'
    ? `<span class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase bg-rb-warning text-white tabular-nums">LIMITED U · ${remainingStock > 0 ? `${remainingStock} / ${meta.stock} LEFT` : 'SOLD OUT'}</span>`
    : item.bundleStockMeta
      ? `<span class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase bg-rb-warning text-white tabular-nums">LIMITED U · ${bundleRemaining > 0 ? `${bundleRemaining} / ${item.bundleStockMeta.stock} LEFT` : 'SOLD OUT'}</span>`
      : meta?.status === 'limited'
        ? `<span class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase bg-[#15803d] text-white">LIMITED</span>`
        : meta?.status === 'scheduled' && meta.scheduledLimitedAt !== undefined
          ? `<span id="cid-countdown-pill" class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase bg-[#b91c1c] text-white tabular-nums">GOING LIMITED IN ${formatCountdown(meta.scheduledLimitedAt - Date.now())}</span>`
          : '';

  const priceBlockHtml = item.offSale
    ? (item.bundleOnly && !isLimitedActive && item.bestResaleBux === null
        ? `<span class="text-xl font-bold text-rb-text-3">Off Sale (Bundle Sold Out)</span>`
        : `<span class="text-xl font-bold text-[#15803d] tabular-nums">${item.bestResaleBux !== null ? `${item.bestResaleBux.toLocaleString('en-US')} R$` : 'Off Sale'}</span>
           ${item.bestResaleBux !== null ? `<span class="text-[11px] font-bold text-rb-text-3">Best Reseller Price</span>` : ''}
           ${item.rapBux !== null ? `<span class="text-xs font-bold text-[#0f766e] tabular-nums">· RAP: ${item.rapBux.toLocaleString('en-US')} R$</span>` : ''}`)
    : (item.bundleOnly
        ? `<span class="text-xl font-bold text-rb-blue-dark">Bundle Only</span>
           ${item.rapBux !== null ? `<span class="text-xs font-bold text-[#0f766e] tabular-nums">· RAP: ${item.rapBux.toLocaleString('en-US')} R$</span>` : ''}`
        : `<span class="text-xl font-bold tabular-nums ${item.currency === 'bux' ? 'text-[#15803d]' : 'text-rb-warning'}">${formatItemPrice(item)}</span>
           ${item.rapBux !== null ? `<span class="text-xs font-bold text-[#0f766e] tabular-nums">· RAP: ${item.rapBux.toLocaleString('en-US')} R$</span>` : ''}`);

  container.innerHTML = `
    <div class="space-y-4">
      <div class="text-xs text-rb-text-3 flex items-center gap-1.5">
        <button id="cid-back" type="button" class="text-rb-blue font-bold hover:underline cursor-pointer">Catalog</button>
        <span>&rsaquo;</span>
        <span class="font-bold text-rb-text">${esc(item.name)}</span>
      </div>

      <section class="rbx-panel p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div class="lg:col-span-5 flex flex-col items-center gap-3">
          <div id="cid-vp-wrap" class="w-full aspect-square max-w-[360px] rounded border border-[#aeb7c4] overflow-hidden bg-[#7eb8ee] relative">
            <canvas id="cid-3d-canvas" tabindex="0" aria-label="3D item preview. Use Left and Right arrow keys to rotate." class="block w-full h-full cursor-grab active:cursor-grabbing"></canvas>
            <img id="cid-2d-fallback" src="${AVATAR_PLACEHOLDER_SVG}" alt="${esc(item.name)}" class="hidden w-full h-full object-cover" />
            <div id="cid-vp-top-controls" class="absolute top-2 right-2 flex items-center gap-1">
              <button id="cid-vp-spin" type="button" aria-pressed="true" class="rbx-btn-blue px-2 py-0.5 rounded text-[11px]">Spin: On</button>
              <button id="cid-vp-reset" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px]">Reset</button>
            </div>
            <div class="absolute bottom-2 left-2 right-2 flex flex-wrap items-center justify-between gap-1">
              <div id="cid-vp-pose-controls" class="flex items-center gap-1">
                ${(['idle', 'wave', 'sword'] as AvatarPose[]).map((p) => `
                  <button data-cid-pose="${p}" type="button" aria-pressed="${p === 'idle'}" class="${p === 'idle' ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2 py-0.5 rounded text-[11px]">${p === 'idle' ? 'Idle' : p === 'wave' ? 'Wave' : 'Sword'}</button>
                `).join('')}
              </div>
              <button id="cid-tryon" type="button" aria-pressed="false" class="rbx-btn-blue px-2.5 py-0.5 rounded text-[11px]">
                Try On My Avatar
              </button>
            </div>
          </div>
          ${item.customPixels ? (() => { const pxSide = Math.round(Math.sqrt(item.customPixels.length)); const decalDim = pxSide > 0 && pxSide * pxSide === item.customPixels.length ? pxSide : 32; return `<div class="flex items-center gap-2 text-xs text-rb-text-3"><span>${decalDim}×${decalDim} Pixel Art Decal:</span><canvas id="cid-px" width="48" height="48" class="border border-[#aeb7c4] bg-white rounded-xs" style="image-rendering:pixelated"></canvas></div>`; })() : ''}
        </div>

        <div class="lg:col-span-7 flex flex-col gap-4">
          <div class="space-y-3">
            <div>
              <div id="cid-badge-strip" class="flex flex-wrap items-center gap-1.5">
                <span class="px-2 py-0.5 rounded-xs text-rb-sm font-bold uppercase bg-[#e2e8f0] text-[#334155]">${esc(item.kind.replace('-', ' '))}</span>
                ${equipped ? `<span id="cid-equipped-pill" class="rb-badge rb-badge-green">Equipped</span>` : ''}
                ${statusPillHtml}
              </div>
              <h1 class="text-2xl font-bold text-[#16202c] mt-1">${esc(item.name)}</h1>
              <div class="text-xs text-rb-text-3 mt-0.5 flex items-center gap-1.5 flex-wrap">
                <span>By <button id="cid-creator" type="button" class="text-rb-blue font-bold hover:underline cursor-pointer">${esc(item.creator)}</button></span>
                ${item.isOfficialCreator ? '<span class="rb-official-pill">OFFICIAL</span>' : ''}
                <span class="tabular-nums">· <strong>${item.sales}</strong> Sales</span>
                ${myInstances.length > 0 ? `<span class="tabular-nums">· <strong>${myInstances.length}</strong> Owned ${myInstances.length === 1 ? 'Copy' : 'Copies'}</span>` : ''}
              </div>
            </div>
            <p class="text-xs leading-relaxed text-[#354354] rbx-subpanel p-3">${esc(item.desc)}</p>
            ${badgeName ? `<div class="rbx-subpanel px-3 py-2 text-xs font-bold flex items-center gap-1.5 ${hasReqBadge ? 'text-[#15803d]' : 'text-[#143d70]'}">${uiIcon(hasReqBadge ? 'check' : 'star', 'w-3.5 h-3.5')}${hasReqBadge ? `Unlocked via badge (${esc(badgeName)})` : `Unlocks free with the ${esc(badgeName)} badge`}</div>` : ''}

            <div class="rbx-subpanel p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div class="text-[11px] font-bold uppercase text-[#5c6a7c]">Price</div>
                <div class="flex flex-wrap items-center gap-2 mt-0.5">${priceBlockHtml}</div>
              </div>
              <div class="flex flex-wrap gap-2">
                ${owned ? `<button id="cid-wear" type="button" ${equipped ? 'disabled' : ''} class="${equipped ? 'rbx-btn-grey opacity-75 cursor-default' : 'rbx-btn-blue'} px-5 py-2 rounded text-sm">${equipped ? 'Equipped' : 'Wear Now'}</button>` : ''}
                ${item.bundleOnly
                  ? (!item.offSale
                      ? `<button id="cid-view-bundle" type="button" class="rbx-btn-play px-5 py-2 rounded text-sm">View Bundle</button>`
                      : (!owned ? `<span class="text-xs font-bold text-rb-text-3 py-2">${isLimitedActive ? 'Buy from Resellers below or Trade' : 'Off Sale (Bundle Sold Out)'}</span>` : ''))
                  : (canBuyOfficial
                      ? `<button id="cid-buy" type="button" class="rbx-btn-play px-6 py-2.5 rounded text-sm">${isItemFree(item) ? 'Get Free & Wear' : `Buy (${formatItemPrice(item)})`}</button>`
                      : (!owned ? `<span class="text-xs font-bold text-rb-text-3 py-2">${item.offSale ? (isBundleLimitedU ? 'Off Sale (Sold Out)' : 'Buy from Resellers below or Trade') : ''}</span>` : ''))
                }
              </div>
            </div>
          </div>

          ${isLimitedActive && !isOffline ? `
            <div class="pt-3 border-t border-[#d0d7e0] space-y-3">
              <div class="flex items-center justify-between">
                <h2 class="text-sm font-bold text-[#16202c]">Resellers (${itemListings.length})</h2>
                <span class="text-[11px] text-rb-text-3">30% marketplace fee · R$ only</span>
              </div>
              ${itemListings.length === 0
                ? `<div class="rbx-subpanel p-3 text-xs text-rb-text-3">No copies currently listed for resale.</div>`
                : `<div class="space-y-1.5 max-h-52 overflow-y-auto">
                    ${itemListings.map((l) => {
                      const isMine = platformApi.currentUser?.id === l.sellerId;
                      return `
                        <div class="rbx-subpanel p-2.5 flex items-center justify-between gap-2 text-xs">
                          <div class="flex items-center gap-2 min-w-0">
                            ${l.serial !== null ? `<span class="px-1.5 py-0.5 rounded-xs bg-[#fef3c7] text-[#92400e] font-bold text-[11px] tabular-nums">#${l.serial}</span>` : ''}
                            <button type="button" data-open-user="${esc(l.sellerName)}" class="font-bold text-rb-blue hover:underline truncate cursor-pointer">${esc(l.sellerName)}</button>
                          </div>
                          <div class="flex items-center gap-2 shrink-0">
                            <span class="font-bold text-[#15803d] tabular-nums">${l.priceBux.toLocaleString('en-US')} R$</span>
                            ${isMine
                              ? `<button type="button" data-cancel-resale="${esc(l.instanceId)}" class="rbx-btn-grey px-2.5 py-1 rounded text-[11px]">Unlist</button>`
                              : `<button type="button" data-buy-resale="${esc(l.instanceId)}" data-resale-price="${l.priceBux}" data-resale-seller="${esc(l.sellerName)}" ${l.serial !== null ? `data-resale-serial="${l.serial}"` : ''} class="rbx-btn-play px-3 py-1 rounded text-[11px]">Buy</button>`
                            }
                          </div>
                        </div>`;
                    }).join('')}
                  </div>`
              }

              ${myInstances.length > 0 ? `
                <div class="space-y-2 pt-2 border-t border-[#e2e8f0]">
                  <h3 class="text-xs font-bold uppercase text-[#334155]">My Copies (${myInstances.length})</h3>
                  <div class="space-y-2">
                    ${myInstances.map((inst) => {
                      const curVal = inst.resalePriceBux ?? Math.max(MIN_RESALE_PRICE_BUX, item.rapBux ?? item.price);
                      const netPreview = computeSellerPayout(curVal).net;
                      return `
                        <div class="rbx-subpanel p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs" data-inst-row="${esc(inst.id)}">
                          <div class="font-bold text-[#1e293b]">
                            ${inst.serial !== null ? `Serial <span class="text-rb-warning tabular-nums">#${inst.serial}</span>` : 'Limited Copy'}
                            ${inst.resalePriceBux !== null ? `<span class="ml-1.5 text-[11px] text-[#15803d] tabular-nums">(Listed: ${inst.resalePriceBux.toLocaleString('en-US')} R$)</span>` : ''}
                          </div>
                          <div class="flex items-center gap-1.5">
                            <input type="number" aria-label="Resale price in Roadbux" min="${MIN_RESALE_PRICE_BUX}" max="1000000" step="1" value="${curVal}" data-resale-input="${esc(inst.id)}"
                              class="w-24 rb-input px-2 py-1 text-xs font-bold tabular-nums" />
                            <span class="text-[11px] text-rb-text-3 tabular-nums" data-resale-net="${esc(inst.id)}">Net: ${netPreview} R$</span>
                            <button type="button" data-list-resale="${esc(inst.id)}" class="rbx-btn-blue px-2.5 py-1 rounded text-[11px]">${inst.resalePriceBux !== null ? 'Update' : 'Sell'}</button>
                            ${inst.resalePriceBux !== null ? `<button type="button" data-cancel-resale="${esc(inst.id)}" class="rbx-btn-grey px-2 py-1 rounded text-[11px]">Unlist</button>` : ''}
                          </div>
                        </div>`;
                    }).join('')}
                  </div>
                </div>
              ` : ''}
            </div>
          ` : (isLimitedActive && isOffline ? `<div class="pt-3 border-t border-[#d0d7e0] text-xs text-rb-text-3">Resale &amp; Trading for Limited items are available in <strong>Online Mode</strong>.</div>` : '')}

          ${!isOffline ? `
            <div class="pt-3 border-t border-[#d0d7e0] space-y-2.5">
              <h2 class="text-sm font-bold text-[#16202c]">Item Comments</h2>
              <form id="cid-comment-form" class="flex gap-2">
                <input id="cid-comment-in" type="text" aria-label="Leave a comment about this item" maxlength="200" placeholder="Leave a comment about this item..."
                  class="flex-1 rb-input px-2.5 py-1.5 text-xs" />
                <button type="submit" class="rbx-btn-blue px-3.5 py-1.5 rounded text-xs">Post</button>
              </form>
              <div id="cid-comments-list" class="space-y-2 max-h-44 overflow-y-auto text-xs text-rb-text-3">Loading comments...</div>
            </div>
          ` : `<div class="pt-3 border-t border-[#d0d7e0] text-xs text-rb-text-3">Item purchases in Offline Sandbox save locally to your browser profile.</div>`}
        </div>
      </section>

      ${moreItems.length ? `
      <section class="rbx-panel overflow-hidden">
        <div class="rbx-panel-header px-4 py-2 text-sm">More from ${esc(item.creator)}</div>
        <div class="p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          ${moreItems.map((m) => `
            <article class="rbx-card overflow-hidden cursor-pointer" role="button" tabindex="0" data-open-item="${esc(m.key)}">
              <div class="aspect-square bg-gradient-to-b from-[#98c8f2] to-[#d9ebfa] border-b border-[#c4ccd6]">
                ${(() => {
                  const mMode: 'bust' | 'full' = m.portraitMode ?? (m.kind === 'bundle' || m.kind === 'tshirt' || m.kind === 'custom-tshirt' ? 'full' : 'bust');
                  const mCacheKey = `catalog:${m.key}`;
                  const mCached = getCachedAvatarPortrait(m.previewAvatar, mMode, m.customPixels, mCacheKey);
                  return `<img ${mCached ? '' : `data-avatar-key="${esc(m.key)}"`} src="${mCached || AVATAR_PLACEHOLDER_SVG}" alt="${esc(m.name)}" class="w-full h-full object-cover" />`;
                })()}
              </div>
              <div class="p-2">
                <div class="text-xs font-bold text-[#143d70] truncate">${esc(m.name)}</div>
                <div class="text-[11px] font-bold tabular-nums ${m.bundleOnly && !m.offSale ? 'text-rb-blue-dark' : (m.currency === 'bux' ? 'text-[#15803d]' : 'text-rb-warning')}">${m.offSale ? (m.bestResaleBux ? `${m.bestResaleBux} R$` : 'Off Sale') : (m.bundleOnly ? 'Bundle Only' : formatItemPrice(m))}</div>
              </div>
            </article>`).join('')}
        </div>
      </section>` : ''}
    </div>
  `;

  container.querySelectorAll<HTMLElement>('[data-open-item]').forEach((el) => {
    const open = () => cb.onOpenItem(el.dataset.openItem!);
    el.addEventListener('click', open);
    bindKeyActivate(el, open);
  });
  container.querySelectorAll<HTMLElement>('[data-open-user]').forEach((el) => {
    el.addEventListener('click', () => cb.onOpenUser(el.dataset.openUser!));
  });

  const canvas = container.querySelector('#cid-3d-canvas') as HTMLCanvasElement;
  const fallbackImg = container.querySelector<HTMLImageElement>('#cid-2d-fallback');
  const initPv = getPreviewConfig();
  let vp: AvatarViewport | null = null;
  let cancelFallbackHydrate: (() => void) | null = null;
  const updateFallbackPortrait = (cfg: AvatarConfig, px: number[] | null) => {
    if (!fallbackImg) return;
    if (cancelFallbackHydrate) { cancelFallbackHydrate(); cancelFallbackHydrate = null; }
    const mode: 'bust' | 'full' = item.portraitMode ?? (item.kind === 'bundle' || item.kind === 'tshirt' || item.kind === 'custom-tshirt' ? 'full' : 'bust');
    const cached = getCachedAvatarPortrait(cfg, mode, px);
    if (cached) {
      fallbackImg.src = cached;
      return;
    }
    fallbackImg.setAttribute('data-avatar-key', 'cid-fallback');
    cancelFallbackHydrate = hydrateAvatarImages(container, new Map([
      ['cid-fallback', { cfg, mode, customPixels: px, priority: 'high' }],
    ]));
  };
  const spinBtn = container.querySelector<HTMLButtonElement>('#cid-vp-spin');
  const syncSpinBtn = (on: boolean) => {
    if (!spinBtn) return;
    spinBtn.textContent = on ? 'Spin: On' : 'Spin: Off';
    spinBtn.setAttribute('aria-pressed', String(on));
    spinBtn.className = `${on ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2 py-0.5 rounded text-[11px]`;
  };
  try {
    vp = new AvatarViewport(canvas, initPv.cfg, initPv.px);
  } catch {
    vp = null;
    canvas.classList.add('hidden');
    container.querySelector('#cid-vp-top-controls')?.classList.add('hidden');
    container.querySelector('#cid-vp-pose-controls')?.classList.add('hidden');
    if (fallbackImg) {
      fallbackImg.classList.remove('hidden');
      updateFallbackPortrait(initPv.cfg, initPv.px);
    }
  }
  if (vp) {
    vp.setOnAutoSpinChange(syncSpinBtn);
    syncSpinBtn(vp.isAutoSpin());
  }
  const moreSpecs = new Map<string, AvatarHydrationSpec>();
  for (const m of moreItems) {
    const mMode: 'bust' | 'full' = m.portraitMode ?? (m.kind === 'bundle' || m.kind === 'tshirt' || m.kind === 'custom-tshirt' ? 'full' : 'bust');
    moreSpecs.set(m.key, { cfg: m.previewAvatar, mode: mMode, customPixels: m.customPixels, cacheKey: `catalog:${m.key}` });
  }
  const cancelMoreHydrate = hydrateAvatarImages(container, moreSpecs);
  let cancelCommentsHydrate: (() => void) | null = null;

  let countdownTimer: number | null = null;
  if (meta?.status === 'scheduled' && meta.scheduledLimitedAt !== undefined) {
    const targetAt = meta.scheduledLimitedAt;
    countdownTimer = window.setInterval(() => {
      if (disposed || !container.isConnected) {
        if (countdownTimer !== null) { clearInterval(countdownTimer); countdownTimer = null; }
        return;
      }
      const pill = container.querySelector('#cid-countdown-pill');
      if (!pill) return;
      const rem = targetAt - Date.now();
      if (rem <= 0) {
        if (countdownTimer !== null) { clearInterval(countdownTimer); countdownTimer = null; }
        platformApi.hydrateOnlineState().then(() => {
          if (disposed || !container.isConnected) return;
          cb.onOpenItem(item.key);
        }).catch(() => {});
        return;
      }
      pill.textContent = `GOING LIMITED IN ${formatCountdown(rem)}`;
    }, 1000);
  }

  if (item.customPixels) {
    const pxc = container.querySelector('#cid-px') as HTMLCanvasElement | null;
    if (pxc) drawPixels16(pxc, item.customPixels);
  }

  container.querySelector('#cid-back')?.addEventListener('click', cb.onBackToCatalog);
  container.querySelector('#cid-creator')?.addEventListener('click', () => cb.onOpenUser(item.creator));
  container.querySelector('#cid-tryon')?.addEventListener('click', (e) => {
    tryOnMine = !tryOnMine;
    const btn = e.currentTarget as HTMLButtonElement;
    btn.textContent = tryOnMine ? 'Show Mannequin' : 'Try On My Avatar';
    btn.setAttribute('aria-pressed', String(tryOnMine));
    const next = getPreviewConfig();
    if (vp) vp.setAvatar(next.cfg, next.px);
    else updateFallbackPortrait(next.cfg, next.px);
  });
  spinBtn?.addEventListener('click', () => {
    if (!vp) return;
    const next = !vp.isAutoSpin();
    vp.setAutoSpin(next);
    syncSpinBtn(vp.isAutoSpin());
  });
  container.querySelector('#cid-vp-reset')?.addEventListener('click', () => {
    if (!vp) return;
    vp.resetView();
    syncSpinBtn(vp.isAutoSpin());
  });
  container.querySelectorAll<HTMLButtonElement>('[data-cid-pose]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!vp) return;
      const pose = b.dataset.cidPose as AvatarPose;
      vp.setPose(pose);
      container.querySelectorAll<HTMLButtonElement>('[data-cid-pose]').forEach((x) => {
        const active = x.dataset.cidPose === pose;
        x.setAttribute('aria-pressed', String(active));
        x.className = `${active ? 'rbx-btn-blue' : 'rbx-btn-grey'} px-2 py-0.5 rounded text-[11px]`;
      });
    });
  });

  let disposed = false;

  const equipItem = async (): Promise<boolean> => {
    if (!platformApi.isOfflineMode() && !platformApi.currentUser) {
      cb.onRequireAuth();
      return false;
    }
    try {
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
      } else if (item.kind === 'tshirt' || item.kind === 'bundle') {
        await platformApi.updateProfile({ avatar: av, customTShirtId: null, customTShirtPixels: null });
      } else {
        await platformApi.updateProfile({ avatar: av });
      }
      if (!disposed) cb.onToast(`Equipped "${item.name}"!`);
      return true;
    } catch (err) {
      if (!disposed) cb.onToast((err as Error).message || 'Failed to equip item.');
      return false;
    }
  };

  const buyBtn = container.querySelector<HTMLButtonElement>('#cid-buy');
  buyBtn?.addEventListener('click', async () => {
    if (buyBtn.disabled) return;
    if (platformApi.isOnlineMode() && !platformApi.currentUser) {
      cb.onRequireAuth();
      return;
    }
    const origLabel = buyBtn.textContent || 'Buy Now';
    const priceDesc = isItemFree(item) ? 'Free' : (item.currency === 'bux' ? `${item.price.toLocaleString('en-US')} R$` : `${item.price.toLocaleString('en-US')} Tix`);
    buyBtn.disabled = true;
    let succeeded = false;
    try {
      if (!(await rbConfirm('Confirm Purchase', `Buy "${item.name}" for ${priceDesc}?`, 'Buy'))) return;
      if (disposed) return;
      buyBtn.setAttribute('aria-busy', 'true');
      buyBtn.textContent = 'Buying...';
      await platformApi.buyCatalogItem(item.kind, item.rawId);
      succeeded = true;
      uiSound('uiPurchase');
      if (disposed) return;
      await equipItem();
      if (disposed) return;
      cb.onOpenItem(item.key);
    } catch (err) {
      if (!disposed) cb.onToast((err as Error).message || 'Purchase failed.');
    } finally {
      if (!succeeded && !disposed && buyBtn.isConnected) {
        buyBtn.disabled = false;
        buyBtn.removeAttribute('aria-busy');
        buyBtn.textContent = origLabel;
      }
    }
  });

  const wearBtn = container.querySelector<HTMLButtonElement>('#cid-wear');
  wearBtn?.addEventListener('click', async () => {
    if (wearBtn.disabled) return;
    if (!platformApi.isOfflineMode() && !platformApi.currentUser) {
      cb.onRequireAuth();
      return;
    }
    const origLabel = wearBtn.textContent || 'Wear Now';
    wearBtn.disabled = true;
    wearBtn.setAttribute('aria-busy', 'true');
    wearBtn.textContent = 'Equipping...';
    let ok = false;
    try {
      ok = await equipItem();
    } finally {
      if (wearBtn.isConnected) {
        wearBtn.removeAttribute('aria-busy');
        if (ok) {
          equipped = true;
          wearBtn.disabled = true;
          wearBtn.className = 'rbx-btn-grey opacity-75 cursor-default px-5 py-2 rounded text-sm';
          wearBtn.textContent = 'Equipped';
          const strip = container.querySelector('#cid-badge-strip');
          if (strip && !container.querySelector('#cid-equipped-pill')) {
            const pill = document.createElement('span');
            pill.id = 'cid-equipped-pill';
            pill.className = 'rb-badge rb-badge-green';
            pill.textContent = 'Equipped';
            strip.insertBefore(pill, strip.children[1] || null);
          }
        } else {
          wearBtn.disabled = false;
          wearBtn.textContent = origLabel;
        }
      }
    }
  });
  container.querySelector('#cid-view-bundle')?.addEventListener('click', () => {
    if (item.bundleOnly) cb.onOpenItem(`bundle:${item.bundleOnly}`);
  });

  // Resale controls
  const escapeAttr = (val: string) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(val) : val.replace(/["\\]/g, '\\$&');

  container.querySelectorAll<HTMLInputElement>('[data-resale-input]').forEach((inp) => {
    const id = inp.dataset.resaleInput!;
    const escId = escapeAttr(id);
    inp.addEventListener('input', () => {
      const netEl = container.querySelector(`[data-resale-net="${escId}"]`);
      if (netEl) netEl.textContent = `Net: ${computeSellerPayout(Number(inp.value) || 0).net} R$`;
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-list-resale]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const id = btn.dataset.listResale!;
      const inp = container.querySelector<HTMLInputElement>(`[data-resale-input="${escapeAttr(id)}"]`);
      const rawVal = inp?.value?.trim() ?? '';
      const check = validateResalePrice(rawVal === '' ? NaN : Number(rawVal));
      if (!check.ok) {
        cb.onToast(check.error);
        return;
      }
      const minAttr = inp?.min ? Number(inp.min) : MIN_RESALE_PRICE_BUX;
      const maxAttr = inp?.max ? Number(inp.max) : MAX_RESALE_PRICE_BUX;
      const minBound = Number.isFinite(minAttr) ? minAttr : MIN_RESALE_PRICE_BUX;
      const maxBound = Number.isFinite(maxAttr) ? maxAttr : MAX_RESALE_PRICE_BUX;
      if (check.price < minBound || check.price > maxBound) {
        cb.onToast(`Resale price must be a whole number between ${minBound} and ${maxBound.toLocaleString('en-US')} R$.`);
        return;
      }
      const price = check.price;
      const origLabel = btn.textContent || 'Sell';
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.textContent = 'Listing...';
      let succeeded = false;
      try {
        await platformApi.listForResale(id, price);
        succeeded = true;
        cb.onToast(`Listed for ${price} R$ (you receive ${computeSellerPayout(price).net} R$ after 30% fee).`);
        if (!disposed) cb.onOpenItem(item.key);
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to list item for resale.');
      } finally {
        if (!succeeded && btn.isConnected) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
          btn.textContent = origLabel;
        }
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-cancel-resale]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const origLabel = btn.textContent || 'Unlist';
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.textContent = 'Cancelling...';
      let succeeded = false;
      try {
        await platformApi.cancelResale(btn.dataset.cancelResale!);
        succeeded = true;
        cb.onToast('Resale listing cancelled.');
        if (!disposed) cb.onOpenItem(item.key);
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to cancel resale listing.');
      } finally {
        if (!succeeded && btn.isConnected) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
          btn.textContent = origLabel;
        }
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-buy-resale]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
      const origLabel = btn.textContent || 'Buy';
      const listing = itemListings.find((x) => x.instanceId === btn.dataset.buyResale);
      const priceBux = listing?.priceBux ?? Number(btn.dataset.resalePrice || 0);
      const sellerName = listing?.sellerName || btn.dataset.resaleSeller || 'reseller';
      const serial = listing ? listing.serial : (btn.dataset.resaleSerial !== undefined ? Number(btn.dataset.resaleSerial) : null);
      const serialPart = serial !== null && !Number.isNaN(serial) ? ` #${serial}` : '';
      const pricePart = `${priceBux.toLocaleString('en-US')} R$`;
      btn.disabled = true;
      let succeeded = false;
      try {
        if (!(await rbConfirm('Confirm Resale Purchase', `Buy Limited "${item.name}"${serialPart} for ${pricePart} from ${sellerName}?`, 'Buy'))) return;
        if (disposed) return;
        btn.setAttribute('aria-busy', 'true');
        btn.textContent = 'Buying...';
        await platformApi.buyResale(btn.dataset.buyResale!);
        succeeded = true;
        uiSound('uiPurchase');
        if (disposed) return;
        cb.onToast(`Purchased Limited "${item.name}"!`);
        cb.onOpenItem(item.key);
      } catch (err) {
        if (!disposed) cb.onToast((err as Error).message || 'Resale purchase failed.');
      } finally {
        if (!succeeded && !disposed && btn.isConnected) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
          btn.textContent = origLabel;
        }
      }
    });
  });

  if (!isOffline) {
    const listEl = container.querySelector('#cid-comments-list') as HTMLElement;
    let commentsSeq = 0;
    const renderComments = async () => {
      const mySeq = ++commentsSeq;
      let comments: Awaited<ReturnType<typeof platformApi.fetchItemComments>>;
      try {
        comments = await platformApi.fetchItemComments(item.key);
      } catch (err) {
        if (disposed || !listEl.isConnected) return;
      if (mySeq !== commentsSeq) return;
        listEl.innerHTML = `
          <div class="rbx-subpanel p-3 flex items-center justify-between gap-2 text-xs">
            <span class="text-[#b91c1c] font-bold">${esc((err as Error)?.message || 'Failed to load comments.')}</span>
            <button id="cid-comments-retry" type="button" class="rbx-btn-blue px-3 py-1 rounded text-xs shrink-0">Retry</button>
          </div>
        `;
        listEl.querySelector('#cid-comments-retry')?.addEventListener('click', () => {
          listEl.innerHTML = `<div class="text-rb-text-3">Loading comments...</div>`;
          void renderComments();
        });
        return;
      }
      if (disposed || !listEl.isConnected) return;
      if (mySeq !== commentsSeq) return;
      if (comments.length === 0) {
        listEl.innerHTML = `<div class="text-rb-text-3">No comments yet.</div>`;
        return;
      }
      if (cancelCommentsHydrate) { cancelCommentsHydrate(); cancelCommentsHydrate = null; }
      const commentSpecs = new Map<string, AvatarHydrationSpec>();
      const selfName = platformApi.currentUser?.username?.toLowerCase() || '';
      const delHook = (platformApi as unknown as { deleteItemComment?: (key: string, commentId: string) => Promise<void> }).deleteItemComment;
      listEl.innerHTML = comments.map((c, idx) => {
        const cKey = `comment-${idx}`;
        const cached = getCachedAvatarPortrait(c.avatar, 'bust');
        if (!cached) commentSpecs.set(cKey, { cfg: c.avatar, mode: 'bust' });
        const cid = (c as { id?: string }).id || '';
        const canDel = !!cid && !!selfName && c.author.toLowerCase() === selfName && typeof delHook === 'function';
        return `
        <div class="rbx-subpanel p-2 flex items-start justify-between gap-2">
          <div class="flex items-start gap-2 min-w-0">
            <img ${cached ? '' : `data-avatar-key="${cKey}"`} src="${cached || AVATAR_PLACEHOLDER_SVG}" alt="" class="w-7 h-7 rounded-xs border border-[#b6bec9] bg-[#9ec5eb] shrink-0" />
            <div class="min-w-0">
              <button type="button" data-open-user="${esc(c.author)}" class="font-bold text-rb-blue hover:underline cursor-pointer">${esc(c.author)}</button>
              <p class="text-[#243040] break-words">${esc(c.text)}</p>
            </div>
          </div>
          ${canDel ? `<button data-del-item-comment="${esc(cid)}" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px] text-[#b91c1c] shrink-0">Delete</button>` : ''}
        </div>
      `;
      }).join('');
      listEl.querySelectorAll<HTMLButtonElement>('[data-open-user]').forEach((btn) => {
        btn.addEventListener('click', () => cb.onOpenUser(btn.dataset.openUser!));
      });
      listEl.querySelectorAll<HTMLButtonElement>('[data-del-item-comment]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          const cid = btn.dataset.delItemComment!;
          const origLabel = btn.textContent || 'Delete';
          btn.disabled = true;
          let succeeded = false;
          try {
            if (!(await rbConfirm('Delete Comment', 'Remove your comment from this item?', 'Delete', true))) return;
            if (disposed) return;
            btn.setAttribute('aria-busy', 'true');
            btn.textContent = 'Deleting...';
            await delHook?.call(platformApi, item.key, cid);
            succeeded = true;
            if (disposed) return;
            void renderComments();
          } catch (err) {
            if (!disposed) cb.onToast((err as Error).message || 'Failed to delete comment.');
          } finally {
            if (!succeeded && !disposed && btn.isConnected) {
              btn.disabled = false;
              btn.removeAttribute('aria-busy');
              btn.textContent = origLabel;
            }
          }
        });
      });
      if (commentSpecs.size > 0 && !disposed) {
        cancelCommentsHydrate = hydrateAvatarImages(listEl, commentSpecs);
      }
    };
    void renderComments();

    const commentForm = container.querySelector<HTMLFormElement>('#cid-comment-form');
    commentForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!platformApi.isOnline() || !platformApi.currentUser) { cb.onRequireAuth(); return; }
      const inp = container.querySelector('#cid-comment-in') as HTMLInputElement;
      if (!inp.value.trim()) return;
      const submitBtn = commentForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (submitBtn?.disabled) return;
      const origLabel = submitBtn?.textContent || 'Post';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Posting...';
      }
      try {
        await platformApi.postItemComment(item.key, inp.value);
        if (disposed) return;
        inp.value = '';
        void renderComments();
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to post comment.');
      } finally {
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = origLabel;
        }
      }
    });
  }

  return {
    dispose: () => {
      disposed = true;
      if (countdownTimer !== null) clearInterval(countdownTimer);
      cancelMoreHydrate();
      if (cancelFallbackHydrate) { cancelFallbackHydrate(); cancelFallbackHydrate = null; }
      if (cancelCommentsHydrate) { cancelCommentsHydrate(); cancelCommentsHydrate = null; }
      vp?.dispose();
    },
  };
}
