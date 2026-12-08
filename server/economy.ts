// Authoritative server-side economy state machine:
// Single-currency purchases, 24h scheduled Limiteds, Limited-U serials, R$ resale (30% fee + RAP), Trades & runtime promote.

import crypto from 'node:crypto';
import type {
  DbStateSnapshot,
  LimitedInstanceRecord,
  LimitedItemMeta,
  PlaceDailyVisitorsRecord,
  PlaceGamepassRecord,
  TradeRecord,
  UserRecord,
} from './types';
import {
  isUserBanned,
  MAX_GAMEPASSES_PER_PLACE,
  MIN_GAMEPASS_PRICE_BUX,
  MAX_GAMEPASS_PRICE_BUX,
} from './types';
import {
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  getOfficialItemDef,
  isItemFree,
} from '../src/engine/avatar';
import {
  computeSellerPayout,
  validateResalePrice,
  MIN_TRADE_BUX,
  MAX_TRADE_ITEMS_PER_SIDE,
  TRADE_EXPIRY_MS,
  RAP_WINDOW,
} from '../src/platform/economy';
import {
  MAX_DAILY_EXCHANGE_BUX,
  SESSION_DAILY_TIX_CAP,
  SESSION_DAILY_BUX_CAP,
  CREATOR_VISITS_PER_BUX,
  CREATOR_VISIT_PAYOUT_BUX,
  CREATOR_DAILY_VISIT_BUX_CAP,
  todayUtcStr,
  ensureDailyEconomyState,
  computeActivePlayStreakBonus,
  computeSessionRewardRaw,
  computeCurrencyExchange,
} from '../src/platform/quests';

function ensureMaps(state: DbStateSnapshot) {
  if (!state.limitedMeta) state.limitedMeta = {};
  if (!state.limitedInstances) state.limitedInstances = {};
  if (!state.trades) state.trades = {};
  return {
    limitedMeta: state.limitedMeta,
    limitedInstances: state.limitedInstances,
    trades: state.trades,
  };
}

function makeInstanceId(): string {
  return 'linst-' + crypto.randomBytes(6).toString('hex');
}

function makeTradeId(): string {
  return 'trd-' + crypto.randomBytes(6).toString('hex');
}

function userHasLegacyOwnership(user: UserRecord, itemKey: string): boolean {
  const def = getOfficialItemDef(itemKey);
  if (!def) return false;
  if (def.kind === 'hat') return user.ownedHats.includes(def.id);
  if (def.kind === 'face') return user.ownedFaces.includes(def.id);
  if (def.kind === 'tshirt') return user.ownedTShirts.includes(def.id);
  return false;
}

function grantLegacyOwnership(user: UserRecord, itemKey: string): void {
  const def = getOfficialItemDef(itemKey);
  if (!def) return;
  if (def.kind === 'hat' && !user.ownedHats.includes(def.id)) user.ownedHats.push(def.id);
  else if (def.kind === 'face' && !user.ownedFaces.includes(def.id)) user.ownedFaces.push(def.id);
  else if (def.kind === 'tshirt' && !user.ownedTShirts.includes(def.id)) user.ownedTShirts.push(def.id);
}

export function syncUserLimitedOwnership(state: DbStateSnapshot, user: UserRecord, itemKey: string): void {
  if (user.isOfficial) return;
  const def = getOfficialItemDef(itemKey);
  if (!def) return;
  const { limitedInstances } = ensureMaps(state);
  const stillOwns = Object.values(limitedInstances).some(
    (inst) => inst.ownerId === user.id && inst.itemKey === itemKey
  );
  if (stillOwns) {
    grantLegacyOwnership(user, itemKey);
    return;
  }
  if (def.kind === 'hat') {
    user.ownedHats = user.ownedHats.filter((id) => id !== def.id);
    if (user.avatar.hat === def.id) user.avatar.hat = 0;
    for (const o of user.savedOutfits || []) { if (o.avatar.hat === def.id) o.avatar.hat = 0; }
  } else if (def.kind === 'face') {
    user.ownedFaces = user.ownedFaces.filter((id) => id !== def.id);
    if (user.avatar.face === def.id) user.avatar.face = 0;
    for (const o of user.savedOutfits || []) { if (o.avatar.face === def.id) o.avatar.face = 0; }
  } else if (def.kind === 'tshirt') {
    user.ownedTShirts = user.ownedTShirts.filter((id) => id !== def.id);
    if (user.avatar.tshirt === def.id) user.avatar.tshirt = 0;
    for (const o of user.savedOutfits || []) { if (o.avatar.tshirt === def.id) o.avatar.tshirt = 0; }
  }
}

function mintInstancesForExistingOwners(
  state: DbStateSnapshot,
  meta: LimitedItemMeta,
  withSerial: boolean,
  nowMs: number
): number {
  const { limitedInstances } = ensureMaps(state);
  const existingOwners = new Set(
    Object.values(limitedInstances)
      .filter((inst) => inst.itemKey === meta.itemKey)
      .map((inst) => inst.ownerId)
  );
  let mintedNow = 0;
  const realUsers = Object.values(state.users)
    .filter((u) => !u.isOfficial && userHasLegacyOwnership(u, meta.itemKey) && !existingOwners.has(u.id))
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const u of realUsers) {
    const serial = withSerial ? meta.minted + 1 : null;
    meta.minted += 1;
    const inst: LimitedInstanceRecord = {
      id: makeInstanceId(),
      itemKey: meta.itemKey,
      ownerId: u.id,
      serial,
      resalePriceBux: null,
      listedAt: null,
      acquiredAt: nowMs,
    };
    limitedInstances[inst.id] = inst;
    mintedNow += 1;
  }
  return mintedNow;
}

export function bootstrapLimitedCatalog(state: DbStateSnapshot, nowMs = Date.now()): boolean {
  const { limitedMeta } = ensureMaps(state);
  let changed = false;

  for (const h of HAT_DEFS) {
    if (h.id <= 0) continue;
    const key = `hat:${h.id}`;
    if (h.limitedUStock && h.limitedUStock > 0 && !limitedMeta[key]) {
      const meta: LimitedItemMeta = {
        itemKey: key,
        status: 'limited-u',
        stock: h.limitedUStock,
        minted: 0,
        recentSales: [],
      };
      limitedMeta[key] = meta;
      mintInstancesForExistingOwners(state, meta, true, nowMs);
      if (meta.stock !== undefined && meta.minted > meta.stock) {
        meta.stock = meta.minted;
      }
      changed = true;
    } else if (h.limitedScheduleHours && h.limitedScheduleHours > 0 && !limitedMeta[key]) {
      limitedMeta[key] = {
        itemKey: key,
        status: 'scheduled',
        scheduledLimitedAt: nowMs + h.limitedScheduleHours * 3_600_000,
        minted: 0,
        recentSales: [],
      };
      changed = true;
    }
  }

  for (const f of FACE_DEFS) {
    if (f.id <= 0) continue;
    const key = `face:${f.id}`;
    if (f.limitedUStock && f.limitedUStock > 0 && !limitedMeta[key]) {
      const meta: LimitedItemMeta = {
        itemKey: key,
        status: 'limited-u',
        stock: f.limitedUStock,
        minted: 0,
        recentSales: [],
      };
      limitedMeta[key] = meta;
      mintInstancesForExistingOwners(state, meta, true, nowMs);
      if (meta.stock !== undefined && meta.minted > meta.stock) {
        meta.stock = meta.minted;
      }
      changed = true;
    } else if (f.limitedScheduleHours && f.limitedScheduleHours > 0 && !limitedMeta[key]) {
      limitedMeta[key] = {
        itemKey: key,
        status: 'scheduled',
        scheduledLimitedAt: nowMs + f.limitedScheduleHours * 3_600_000,
        minted: 0,
        recentSales: [],
      };
      changed = true;
    }
  }

  for (const t of TSHIRT_DEFS) {
    if (t.id <= 0) continue;
    const key = `tshirt:${t.id}`;
    if (t.limitedUStock && t.limitedUStock > 0 && !limitedMeta[key]) {
      const meta: LimitedItemMeta = {
        itemKey: key,
        status: 'limited-u',
        stock: t.limitedUStock,
        minted: 0,
        recentSales: [],
      };
      limitedMeta[key] = meta;
      mintInstancesForExistingOwners(state, meta, true, nowMs);
      if (meta.stock !== undefined && meta.minted > meta.stock) {
        meta.stock = meta.minted;
      }
      changed = true;
    } else if (t.limitedScheduleHours && t.limitedScheduleHours > 0 && !limitedMeta[key]) {
      limitedMeta[key] = {
        itemKey: key,
        status: 'scheduled',
        scheduledLimitedAt: nowMs + t.limitedScheduleHours * 3_600_000,
        minted: 0,
        recentSales: [],
      };
      changed = true;
    }
  }

  return changed;
}

export function finalizeDueLimiteds(state: DbStateSnapshot, nowMs = Date.now()): boolean {
  const { limitedMeta } = ensureMaps(state);
  let changed = false;
  for (const meta of Object.values(limitedMeta)) {
    if (meta.status === 'scheduled' && meta.scheduledLimitedAt !== undefined && nowMs >= meta.scheduledLimitedAt) {
      meta.status = 'limited';
      meta.offSaleAt = nowMs;
      mintInstancesForExistingOwners(state, meta, false, nowMs);
      changed = true;
    }
  }
  return changed;
}

export function isBundleOffSale(state: DbStateSnapshot, bundleId: string): boolean {
  const b = BUNDLE_DEFS.find((x) => x.id === bundleId);
  if (!b) return true;
  const { limitedMeta } = ensureMaps(state);
  const keys = [`hat:${b.hatId}`, `face:${b.faceId}`, `tshirt:${b.tshirtId}`];
  if (b.limitedUStock && b.limitedUStock > 0) {
    if (keys.some((k) => limitedMeta[k]?.status === 'limited')) return true;
    const hatMeta = limitedMeta[`hat:${b.hatId}`];
    const faceMeta = limitedMeta[`face:${b.faceId}`];
    if (hatMeta && hatMeta.status === 'limited-u' && hatMeta.minted >= (hatMeta.stock ?? b.limitedUStock)) return true;
    if (faceMeta && faceMeta.status === 'limited-u' && faceMeta.minted >= (faceMeta.stock ?? b.limitedUStock)) return true;
    return false;
  }
  return keys.some((k) => {
    const m = limitedMeta[k];
    return m && (m.status === 'limited' || m.status === 'limited-u');
  });
}

export const MAX_TERMINAL_TRADES = 200;
export const MAX_PENDING_TRADES_PER_USER = 25;
export const MAX_PENDING_TRADES_GLOBAL = 2000;

export function pruneTerminalTrades(state: DbStateSnapshot, maxTerminal = MAX_TERMINAL_TRADES): number {
  const { trades } = ensureMaps(state);
  const limit = Math.max(0, Math.floor(maxTerminal));
  const terminal = Object.values(trades).filter((tr) => tr && tr.status !== 'pending');
  if (terminal.length <= limit) return 0;
  terminal.sort((a, b) => (a.updatedAt ?? a.createdAt) - (b.updatedAt ?? b.createdAt));
  const removeCount = terminal.length - limit;
  for (let i = 0; i < removeCount; i++) {
    delete trades[terminal[i].id];
  }
  return removeCount;
}

export function expireTrades(state: DbStateSnapshot, nowMs = Date.now(), maxTerminal = MAX_TERMINAL_TRADES): number {
  const { trades } = ensureMaps(state);
  let expired = 0;
  for (const tr of Object.values(trades)) {
    if (tr && tr.status === 'pending' && nowMs >= tr.expiresAt) {
      tr.status = 'expired';
      tr.updatedAt = nowMs;
      expired++;
    }
  }
  pruneTerminalTrades(state, maxTerminal);
  return expired;
}

function cancelTradesReferencing(state: DbStateSnapshot, instanceIds: ReadonlySet<string>, exceptTradeId?: string, nowMs = Date.now()): void {
  const { trades } = ensureMaps(state);
  let changed = false;
  for (const tr of Object.values(trades)) {
    if (tr.status !== 'pending' || tr.id === exceptTradeId) continue;
    const hit = tr.offerInstanceIds.some((id) => instanceIds.has(id)) || tr.requestInstanceIds.some((id) => instanceIds.has(id));
    if (hit) {
      tr.status = 'cancelled';
      tr.updatedAt = nowMs;
      changed = true;
    }
  }
  if (changed) pruneTerminalTrades(state);
}

export function buyOfficialCatalogItem(
  state: DbStateSnapshot,
  user: UserRecord,
  kind: 'hat' | 'face' | 'tshirt' | 'bundle' | 'custom-tshirt',
  itemId: number | string,
  nowMs = Date.now()
): { ok: true; instance?: LimitedInstanceRecord; instances?: LimitedInstanceRecord[]; creatorPayout?: { creatorId: string; payoutTix: number; itemName: string } } | { ok: false; status: number; error: string } {
  finalizeDueLimiteds(state, nowMs);
  const { limitedMeta, limitedInstances } = ensureMaps(state);

  if (kind === 'hat' || kind === 'face' || kind === 'tshirt') {
    const id = Number(itemId);
    const itemKey = `${kind}:${id}`;
    const def = getOfficialItemDef(itemKey);
    if (!def) return { ok: false, status: 404, error: 'Item not found.' };

    const meta = limitedMeta[itemKey];
    if (def.bundleOnly) {
      const msg = (meta?.status === 'limited-u' || meta?.status === 'limited' || def.limitedUStock)
        ? 'This item is only sold as part of a bundle. Buy the bundle while in stock, or buy from a reseller / trade.'
        : 'This item is exclusive to its bundle and cannot be purchased separately.';
      return { ok: false, status: 400, error: msg };
    }
    if (meta?.status === 'limited') {
      return { ok: false, status: 400, error: 'This Limited item is off-sale. Buy it from a reseller or trade for it.' };
    }

    if (meta?.status === 'limited-u') {
      const stock = meta.stock ?? 0;
      if (meta.minted >= stock) {
        return { ok: false, status: 400, error: 'Sold out! Buy this Limited-U from a reseller or trade for it.' };
      }
      if (def.currency === 'bux') {
        if (user.roadbux < def.price) return { ok: false, status: 400, error: 'Not enough Roadbux.' };
        user.roadbux -= def.price;
      } else if (def.currency === 'tix') {
        if (user.tix < def.price) return { ok: false, status: 400, error: 'Not enough Tix.' };
        user.tix -= def.price;
      }
      meta.minted += 1;
      const inst: LimitedInstanceRecord = {
        id: makeInstanceId(),
        itemKey,
        ownerId: user.id,
        serial: meta.minted,
        resalePriceBux: null,
        listedAt: null,
        acquiredAt: nowMs,
      };
      limitedInstances[inst.id] = inst;
      grantLegacyOwnership(user, itemKey);
      if (kind === 'hat') user.avatar.hat = id;
      else if (kind === 'face') user.avatar.face = id;
      else { user.avatar.tshirt = id; user.customTShirtId = null; }
      state.catalogSales[`${kind}-${id}`] = (state.catalogSales[`${kind}-${id}`] || 0) + 1;
      return { ok: true, instance: inst };
    }

    const alreadyOwned = userHasLegacyOwnership(user, itemKey);
    if (!alreadyOwned) {
      if (!isItemFree(def)) {
        const hasBadge = def.badgeReq ? !!user.badges[def.badgeReq] : false;
        if (!hasBadge) {
          if (def.currency === 'bux') {
            if (user.roadbux < def.price) return { ok: false, status: 400, error: 'Not enough Roadbux.' };
            user.roadbux -= def.price;
          } else {
            if (user.tix < def.price) return { ok: false, status: 400, error: 'Not enough Tix.' };
            user.tix -= def.price;
          }
        }
      }
      grantLegacyOwnership(user, itemKey);
      state.catalogSales[`${kind}-${id}`] = (state.catalogSales[`${kind}-${id}`] || 0) + 1;
    }
    if (kind === 'hat') user.avatar.hat = id;
    else if (kind === 'face') user.avatar.face = id;
    else { user.avatar.tshirt = id; user.customTShirtId = null; }
    return { ok: true };
  }

  if (kind === 'bundle') {
    const def = BUNDLE_DEFS.find((b) => b.id === String(itemId));
    if (!def) return { ok: false, status: 404, error: 'Bundle not found.' };

    if (def.limitedUStock && def.limitedUStock > 0) {
      const hatKey = `hat:${def.hatId}`;
      const faceKey = `face:${def.faceId}`;
      const tshirtKey = `tshirt:${def.tshirtId}`;
      if (!limitedMeta[hatKey] || !limitedMeta[faceKey]) {
        bootstrapLimitedCatalog(state, nowMs);
      }
      const hatMeta = limitedMeta[hatKey];
      const faceMeta = limitedMeta[faceKey];
      const tshirtMeta = limitedMeta[tshirtKey];
      const hatStock = hatMeta?.stock ?? def.limitedUStock;
      const faceStock = faceMeta?.stock ?? def.limitedUStock;
      const tshirtIsLimitedU = Boolean(tshirtMeta && tshirtMeta.status === 'limited-u');
      const tshirtStock = tshirtMeta?.stock ?? def.limitedUStock;
      if (
        !hatMeta ||
        !faceMeta ||
        hatMeta.minted >= hatStock ||
        faceMeta.minted >= faceStock ||
        (tshirtIsLimitedU && tshirtMeta!.minted >= tshirtStock)
      ) {
        return { ok: false, status: 400, error: 'Sold out! This Limited-U bundle is off-sale.' };
      }
      if (isBundleOffSale(state, def.id)) {
        return { ok: false, status: 400, error: 'This bundle is off-sale because it contains a Limited item.' };
      }
      if (!isItemFree(def)) {
        if (def.currency === 'bux') {
          if (user.roadbux < def.price) return { ok: false, status: 400, error: 'Not enough Roadbux.' };
          user.roadbux -= def.price;
        } else {
          if (user.tix < def.price) return { ok: false, status: 400, error: 'Not enough Tix.' };
          user.tix -= def.price;
        }
      }
      hatMeta.minted += 1;
      faceMeta.minted += 1;
      const hatInst: LimitedInstanceRecord = {
        id: makeInstanceId(),
        itemKey: hatKey,
        ownerId: user.id,
        serial: hatMeta.minted,
        resalePriceBux: null,
        listedAt: null,
        acquiredAt: nowMs,
      };
      const faceInst: LimitedInstanceRecord = {
        id: makeInstanceId(),
        itemKey: faceKey,
        ownerId: user.id,
        serial: faceMeta.minted,
        resalePriceBux: null,
        listedAt: null,
        acquiredAt: nowMs,
      };
      limitedInstances[hatInst.id] = hatInst;
      limitedInstances[faceInst.id] = faceInst;
      const mintedInstances: LimitedInstanceRecord[] = [hatInst, faceInst];
      if (tshirtIsLimitedU && tshirtMeta) {
        tshirtMeta.minted += 1;
        const tshirtInst: LimitedInstanceRecord = {
          id: makeInstanceId(),
          itemKey: tshirtKey,
          ownerId: user.id,
          serial: tshirtMeta.minted,
          resalePriceBux: null,
          listedAt: null,
          acquiredAt: nowMs,
        };
        limitedInstances[tshirtInst.id] = tshirtInst;
        mintedInstances.push(tshirtInst);
      }
      grantLegacyOwnership(user, hatKey);
      grantLegacyOwnership(user, faceKey);
      grantLegacyOwnership(user, tshirtKey);
      user.avatar = { ...user.avatar, ...def.colors, hat: def.hatId, face: def.faceId, tshirt: def.tshirtId };
      user.customTShirtId = null;
      state.catalogSales[def.id] = (state.catalogSales[def.id] || 0) + 1;
      state.catalogSales[`hat-${def.hatId}`] = (state.catalogSales[`hat-${def.hatId}`] || 0) + 1;
      state.catalogSales[`face-${def.faceId}`] = (state.catalogSales[`face-${def.faceId}`] || 0) + 1;
      state.catalogSales[`tshirt-${def.tshirtId}`] = (state.catalogSales[`tshirt-${def.tshirtId}`] || 0) + 1;
      return { ok: true, instance: hatInst, instances: mintedInstances };
    }

    if (isBundleOffSale(state, def.id)) {
      return { ok: false, status: 400, error: 'This bundle is off-sale because it contains a Limited item.' };
    }
    if (
      user.ownedHats.includes(def.hatId) &&
      user.ownedFaces.includes(def.faceId) &&
      user.ownedTShirts.includes(def.tshirtId)
    ) {
      return { ok: false, status: 409, error: 'Already owned.' };
    }
    if (!isItemFree(def)) {
      if (def.currency === 'bux') {
        if (user.roadbux < def.price) return { ok: false, status: 400, error: 'Not enough Roadbux.' };
        user.roadbux -= def.price;
      } else {
        if (user.tix < def.price) return { ok: false, status: 400, error: 'Not enough Tix.' };
        user.tix -= def.price;
      }
    }
    if (!user.ownedHats.includes(def.hatId)) user.ownedHats.push(def.hatId);
    if (!user.ownedFaces.includes(def.faceId)) user.ownedFaces.push(def.faceId);
    if (!user.ownedTShirts.includes(def.tshirtId)) user.ownedTShirts.push(def.tshirtId);
    user.avatar = { ...user.avatar, ...def.colors, hat: def.hatId, face: def.faceId, tshirt: def.tshirtId };
    user.customTShirtId = null;
    state.catalogSales[def.id] = (state.catalogSales[def.id] || 0) + 1;
    return { ok: true };
  }

  if (kind === 'custom-tshirt') {
    const item = state.customCatalog[String(itemId)];
    if (!item) return { ok: false, status: 404, error: 'Community T-Shirt not found.' };
    let creatorPayout: { creatorId: string; payoutTix: number; itemName: string } | undefined;
    if (!user.ownedCustomTShirts.includes(item.id)) {
      if (user.tix < item.priceTix) return { ok: false, status: 400, error: 'Not enough Tix.' };
      user.tix -= item.priceTix;
      user.ownedCustomTShirts.push(item.id);
      item.sales++;
      const creator = state.users[item.creatorId];
      if (creator && !creator.isOfficial && !isUserBanned(creator) && creator.id !== user.id && item.priceTix > 0) {
        const { net: payout } = computeSellerPayout(item.priceTix);
        if (payout > 0) {
          creator.tix += payout;
          creatorPayout = { creatorId: creator.id, payoutTix: payout, itemName: item.name };
        }
      }
    }
    user.customTShirtId = item.id;
    user.avatar.tshirt = 0;
    return { ok: true, creatorPayout };
  }

  return { ok: false, status: 400, error: 'Unknown item kind.' };
}

export function listInstanceForResale(
  state: DbStateSnapshot,
  user: UserRecord,
  instanceId: string,
  rawPrice: unknown,
  nowMs = Date.now()
): { ok: true; instance: LimitedInstanceRecord } | { ok: false; status: number; error: string } {
  const { limitedInstances } = ensureMaps(state);
  const inst = limitedInstances[instanceId];
  if (!inst || inst.ownerId !== user.id) return { ok: false, status: 404, error: 'Limited copy not found in your inventory.' };
  const check = validateResalePrice(rawPrice);
  if (!check.ok) return { ok: false, status: 400, error: check.error };
  inst.resalePriceBux = check.price;
  inst.listedAt = nowMs;
  return { ok: true, instance: inst };
}

export function cancelResaleListing(
  state: DbStateSnapshot,
  user: UserRecord,
  instanceId: string
): { ok: true; instance: LimitedInstanceRecord } | { ok: false; status: number; error: string } {
  const { limitedInstances } = ensureMaps(state);
  const inst = limitedInstances[instanceId];
  if (!inst || inst.ownerId !== user.id) return { ok: false, status: 404, error: 'Limited copy not found in your inventory.' };
  inst.resalePriceBux = null;
  inst.listedAt = null;
  return { ok: true, instance: inst };
}

export function buyResaleInstance(
  state: DbStateSnapshot,
  buyer: UserRecord,
  instanceId: string,
  nowMs = Date.now()
): { ok: true; instance: LimitedInstanceRecord; sellerId: string; priceBux: number; sellerNet: number } | { ok: false; status: number; error: string } {
  const { limitedMeta, limitedInstances } = ensureMaps(state);
  const inst = limitedInstances[instanceId];
  if (!inst || inst.resalePriceBux === null) return { ok: false, status: 404, error: 'Resale listing is no longer available.' };
  if (inst.ownerId === buyer.id) return { ok: false, status: 400, error: 'You cannot buy your own listing.' };
  const seller = state.users[inst.ownerId];
  if (!seller || seller.isOfficial || isUserBanned(seller)) return { ok: false, status: 400, error: 'Seller account unavailable.' };

  const priceBux = inst.resalePriceBux;
  if (buyer.roadbux < priceBux) return { ok: false, status: 400, error: 'Not enough Roadbux.' };

  const { net } = computeSellerPayout(priceBux);
  buyer.roadbux -= priceBux;
  seller.roadbux += net;

  inst.ownerId = buyer.id;
  inst.resalePriceBux = null;
  inst.listedAt = null;
  inst.acquiredAt = nowMs;

  const meta = limitedMeta[inst.itemKey];
  if (meta) {
    meta.recentSales.push(priceBux);
    if (meta.recentSales.length > RAP_WINDOW) {
      meta.recentSales = meta.recentSales.slice(-RAP_WINDOW);
    }
  }

  syncUserLimitedOwnership(state, seller, inst.itemKey);
  syncUserLimitedOwnership(state, buyer, inst.itemKey);
  cancelTradesReferencing(state, new Set([inst.id]), undefined, nowMs);

  return { ok: true, instance: inst, sellerId: seller.id, priceBux, sellerNet: net };
}

export function createTradeOffer(
  state: DbStateSnapshot,
  fromUser: UserRecord,
  toUser: UserRecord,
  input: { offerInstanceIds: string[]; offerBux: number; requestInstanceIds: string[]; requestBux: number },
  nowMs = Date.now()
): { ok: true; trade: TradeRecord } | { ok: false; status: number; error: string } {
  const { limitedInstances, trades } = ensureMaps(state);
  if (fromUser.id === toUser.id) return { ok: false, status: 400, error: 'Cannot trade with yourself.' };
  if (fromUser.isOfficial || toUser.isOfficial) return { ok: false, status: 400, error: 'Official accounts cannot trade.' };
  if (
    (Array.isArray(fromUser.blockedUsers) && fromUser.blockedUsers.includes(toUser.id)) ||
    (Array.isArray(toUser.blockedUsers) && toUser.blockedUsers.includes(fromUser.id))
  ) {
    return { ok: false, status: 403, error: 'Cannot send a trade offer to this player.' };
  }

  expireTrades(state, nowMs);
  let userPendingOutgoing = 0;
  let totalPending = 0;
  for (const tr of Object.values(trades)) {
    if (tr && tr.status === 'pending') {
      totalPending++;
      if (tr.fromUserId === fromUser.id) userPendingOutgoing++;
    }
  }
  if (userPendingOutgoing >= MAX_PENDING_TRADES_PER_USER) {
    return { ok: false, status: 429, error: `You already have ${MAX_PENDING_TRADES_PER_USER} pending outgoing trades. Cancel or wait for existing offers to resolve.` };
  }
  if (totalPending >= MAX_PENDING_TRADES_GLOBAL) {
    return { ok: false, status: 503, error: 'Too many active trade offers right now. Please try again shortly.' };
  }

  if (input.offerInstanceIds !== undefined && !Array.isArray(input.offerInstanceIds)) {
    return { ok: false, status: 400, error: 'offerInstanceIds must be an array.' };
  }
  if (input.requestInstanceIds !== undefined && !Array.isArray(input.requestInstanceIds)) {
    return { ok: false, status: 400, error: 'requestInstanceIds must be an array.' };
  }
  const offerIds = Array.from(new Set((input.offerInstanceIds ?? []).map(String)));
  const requestIds = Array.from(new Set((input.requestInstanceIds ?? []).map(String)));
  if (offerIds.length > MAX_TRADE_ITEMS_PER_SIDE || requestIds.length > MAX_TRADE_ITEMS_PER_SIDE) {
    return { ok: false, status: 400, error: `Maximum ${MAX_TRADE_ITEMS_PER_SIDE} items per side.` };
  }
  if (offerIds.length + requestIds.length === 0) {
    return { ok: false, status: 400, error: 'A trade must include at least one Limited item.' };
  }

  const rawOfferBux = (input.offerBux as unknown) === undefined || (input.offerBux as unknown) === null || (input.offerBux as unknown) === '' ? 0 : Number(input.offerBux);
  const rawRequestBux = (input.requestBux as unknown) === undefined || (input.requestBux as unknown) === null || (input.requestBux as unknown) === '' ? 0 : Number(input.requestBux);
  if (!Number.isInteger(rawOfferBux) || rawOfferBux < 0 || !Number.isInteger(rawRequestBux) || rawRequestBux < 0) {
    return { ok: false, status: 400, error: 'Roadbux amounts must be non-negative whole numbers.' };
  }
  const offerBux = rawOfferBux;
  const requestBux = rawRequestBux;
  if ((offerBux > 0 && offerBux < MIN_TRADE_BUX) || (requestBux > 0 && requestBux < MIN_TRADE_BUX)) {
    return { ok: false, status: 400, error: `Roadbux sweetener must be 0 or at least ${MIN_TRADE_BUX} R$.` };
  }
  if (offerBux > 0 && requestBux > 0) {
    return { ok: false, status: 400, error: 'Include Roadbux on at most one side of a trade.' };
  }
  if (isUserBanned(fromUser) || isUserBanned(toUser)) {
    return { ok: false, status: 403, error: 'Cannot create a trade with a banned account.' };
  }
  if (isBlockedBetweenUsers(fromUser, toUser)) {
    return { ok: false, status: 403, error: 'Cannot send a trade offer to this player.' };
  }
  if (offerBux > fromUser.roadbux) return { ok: false, status: 400, error: 'Not enough Roadbux to offer.' };

  for (const id of offerIds) {
    const inst = limitedInstances[id];
    if (!inst || inst.ownerId !== fromUser.id) return { ok: false, status: 400, error: 'You do not own one of the offered items.' };
    if (inst.resalePriceBux !== null) return { ok: false, status: 400, error: 'Unlist your item from resale before trading it.' };
  }
  for (const id of requestIds) {
    const inst = limitedInstances[id];
    if (!inst || inst.ownerId !== toUser.id) return { ok: false, status: 400, error: 'Target user no longer owns one of the requested items.' };
    if (inst.resalePriceBux !== null) return { ok: false, status: 400, error: 'One of the requested items is currently listed for resale.' };
  }

  const trade: TradeRecord = {
    id: makeTradeId(),
    fromUserId: fromUser.id,
    toUserId: toUser.id,
    offerInstanceIds: offerIds,
    offerBux,
    requestInstanceIds: requestIds,
    requestBux,
    status: 'pending',
    createdAt: nowMs,
    updatedAt: nowMs,
    expiresAt: nowMs + TRADE_EXPIRY_MS,
  };
  trades[trade.id] = trade;
  pruneTerminalTrades(state);
  return { ok: true, trade };
}

function isBlockedBetweenUsers(userA: UserRecord | undefined, userB: UserRecord | undefined): boolean {
  if (!userA || !userB) return false;
  return Boolean(
    (Array.isArray(userA.blockedUsers) && userA.blockedUsers.includes(userB.id)) ||
    (Array.isArray(userB.blockedUsers) && userB.blockedUsers.includes(userA.id))
  );
}

export function delistResaleListingsForUser(state: DbStateSnapshot, userId: string): number {
  const { limitedInstances } = ensureMaps(state);
  let delisted = 0;
  for (const inst of Object.values(limitedInstances)) {
    if (inst && inst.ownerId === userId && inst.resalePriceBux !== null) {
      inst.resalePriceBux = null;
      inst.listedAt = null;
      delisted++;
    }
  }
  return delisted;
}

export function cancelPendingTradesForUser(state: DbStateSnapshot, userId: string, nowMs = Date.now()): number {
  const { trades } = ensureMaps(state);
  let cancelled = 0;
  for (const t of Object.values(trades)) {
    if (t.status === 'pending' && (t.fromUserId === userId || t.toUserId === userId)) {
      t.status = 'cancelled';
      t.updatedAt = nowMs;
      cancelled++;
    }
  }
  if (cancelled > 0) pruneTerminalTrades(state);
  return cancelled;
}

export function respondToTrade(
  state: DbStateSnapshot,
  actor: UserRecord,
  tradeId: string,
  action: 'accept' | 'decline' | 'cancel',
  nowMs = Date.now()
): { ok: true; trade: TradeRecord } | { ok: false; status: number; error: string } {
  const { limitedInstances, trades } = ensureMaps(state);
  const trade = trades[tradeId];
  if (!trade) return { ok: false, status: 404, error: 'Trade not found.' };
  if (trade.status !== 'pending') return { ok: false, status: 400, error: `Trade is already ${trade.status}.` };

  if (nowMs >= trade.expiresAt) {
    trade.status = 'expired';
    trade.updatedAt = nowMs;
    pruneTerminalTrades(state);
    return { ok: false, status: 400, error: 'This trade offer has expired.' };
  }

  if (action === 'cancel') {
    if (actor.id !== trade.fromUserId) return { ok: false, status: 403, error: 'Only the sender can cancel this trade.' };
    trade.status = 'cancelled';
    trade.updatedAt = nowMs;
    pruneTerminalTrades(state);
    return { ok: true, trade };
  }

  if (actor.id !== trade.toUserId) {
    return { ok: false, status: 403, error: 'Only the recipient can accept or decline this trade.' };
  }

  if (action === 'decline') {
    trade.status = 'declined';
    trade.updatedAt = nowMs;
    pruneTerminalTrades(state);
    return { ok: true, trade };
  }

  const fromUser = state.users[trade.fromUserId];
  const toUser = state.users[trade.toUserId];
  if (!fromUser || !toUser) {
    trade.status = 'cancelled';
    trade.updatedAt = nowMs;
    pruneTerminalTrades(state);
    return { ok: false, status: 400, error: 'Trade participant no longer exists.' };
  }
  if (isUserBanned(fromUser, nowMs) || isUserBanned(toUser, nowMs)) {
    trade.status = 'cancelled';
    trade.updatedAt = nowMs;
    pruneTerminalTrades(state);
    return { ok: false, status: 403, error: 'Cannot complete trade with a banned account.' };
  }
  if (isBlockedBetweenUsers(fromUser, toUser)) {
    return { ok: false, status: 403, error: 'Cannot complete trade between blocked users.' };
  }
  if ((trade.offerBux > 0 && trade.offerBux < MIN_TRADE_BUX) || (trade.requestBux > 0 && trade.requestBux < MIN_TRADE_BUX)) {
    return { ok: false, status: 400, error: `Roadbux sweetener must be 0 or at least ${MIN_TRADE_BUX} R$.` };
  }

  // Atomic pre-validation before any mutation
  if (trade.offerBux > fromUser.roadbux) return { ok: false, status: 400, error: 'Sender no longer has enough Roadbux.' };
  if (trade.requestBux > toUser.roadbux) return { ok: false, status: 400, error: 'You do not have enough Roadbux.' };

  for (const id of trade.offerInstanceIds) {
    const inst = limitedInstances[id];
    if (!inst || inst.ownerId !== fromUser.id || inst.resalePriceBux !== null) {
      return { ok: false, status: 400, error: 'One of the offered items is no longer available.' };
    }
  }
  for (const id of trade.requestInstanceIds) {
    const inst = limitedInstances[id];
    if (!inst || inst.ownerId !== toUser.id || inst.resalePriceBux !== null) {
      return { ok: false, status: 400, error: 'One of the requested items is no longer available.' };
    }
  }

  // Commit balances (30% fee on R$ sweetener)
  if (trade.offerBux > 0) {
    fromUser.roadbux -= trade.offerBux;
    toUser.roadbux += computeSellerPayout(trade.offerBux).net;
  }
  if (trade.requestBux > 0) {
    toUser.roadbux -= trade.requestBux;
    fromUser.roadbux += computeSellerPayout(trade.requestBux).net;
  }

  // Commit ownership swaps
  const touchedKeys = new Set<string>();
  const movedIds = new Set<string>();
  for (const id of trade.offerInstanceIds) {
    const inst = limitedInstances[id];
    inst.ownerId = toUser.id;
    inst.acquiredAt = nowMs;
    touchedKeys.add(inst.itemKey);
    movedIds.add(id);
  }
  for (const id of trade.requestInstanceIds) {
    const inst = limitedInstances[id];
    inst.ownerId = fromUser.id;
    inst.acquiredAt = nowMs;
    touchedKeys.add(inst.itemKey);
    movedIds.add(id);
  }

  for (const key of touchedKeys) {
    syncUserLimitedOwnership(state, fromUser, key);
    syncUserLimitedOwnership(state, toUser, key);
  }

  trade.status = 'accepted';
  trade.updatedAt = nowMs;
  cancelTradesReferencing(state, movedIds, trade.id, nowMs);
  pruneTerminalTrades(state);
  return { ok: true, trade };
}

export function promoteItemToLimited(
  state: DbStateSnapshot,
  itemKey: string,
  nowMs = Date.now()
): { ok: true; meta: LimitedItemMeta; mintedOwners: number } | { ok: false; status: number; error: string } {
  const def = getOfficialItemDef(itemKey);
  if (!def) return { ok: false, status: 404, error: 'Official item not found.' };
  if (isItemFree(def)) return { ok: false, status: 400, error: 'Free items cannot be promoted to Limited.' };
  if (def.bundleOnly) return { ok: false, status: 400, error: 'Bundle-exclusive items cannot be promoted to Limited.' };

  const { limitedMeta } = ensureMaps(state);
  const existing = limitedMeta[itemKey];
  if (existing && (existing.status === 'limited' || existing.status === 'limited-u')) {
    return { ok: false, status: 400, error: 'Item is already Limited.' };
  }

  const meta: LimitedItemMeta = existing
    ? { ...existing, status: 'limited', offSaleAt: nowMs }
    : { itemKey, status: 'limited', offSaleAt: nowMs, minted: 0, recentSales: [] };
  limitedMeta[itemKey] = meta;
  const mintedOwners = mintInstancesForExistingOwners(state, meta, false, nowMs);
  return { ok: true, meta, mintedOwners };
}

export function ensureGamepasses(state: DbStateSnapshot): Record<string, PlaceGamepassRecord> {
  if (!state.gamepasses || typeof state.gamepasses !== 'object' || Array.isArray(state.gamepasses)) {
    state.gamepasses = {};
  }
  return state.gamepasses;
}

export function ensureOwnedGamepasses(user: UserRecord): string[] {
  if (!Array.isArray(user.ownedGamepasses)) {
    user.ownedGamepasses = [];
  }
  return user.ownedGamepasses;
}

function parseGamepassPrice(raw: unknown): { ok: true; price: number } | { ok: false; error: string } {
  if (typeof raw === 'boolean' || raw === null || raw === undefined || raw === '') {
    return { ok: false, error: `Price must be a whole number between ${MIN_GAMEPASS_PRICE_BUX} and ${MAX_GAMEPASS_PRICE_BUX} R$.` };
  }
  const price = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(price) || price < MIN_GAMEPASS_PRICE_BUX || price > MAX_GAMEPASS_PRICE_BUX) {
    return { ok: false, error: `Price must be a whole number between ${MIN_GAMEPASS_PRICE_BUX} and ${MAX_GAMEPASS_PRICE_BUX} R$.` };
  }
  return { ok: true, price };
}

function clampGamepassIconColorIdx(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(23, Math.trunc(n)));
}

function sanitizeGamepassDescription(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  const s = typeof raw === 'string' ? raw : String(raw);
  return s.trim().slice(0, 240);
}

export function listPlaceGamepasses(
  state: DbStateSnapshot,
  placeId: string,
  viewerUserId?: string | null
): Array<PlaceGamepassRecord & { owned: boolean }> {
  const gamepasses = ensureGamepasses(state);
  const place = state.places[placeId];
  const viewer = viewerUserId ? state.users[viewerUserId] : undefined;
  const ownedSet = new Set(Array.isArray(viewer?.ownedGamepasses) ? viewer.ownedGamepasses : []);
  return Object.values(gamepasses)
    .filter((gp): gp is PlaceGamepassRecord => Boolean(gp && gp.placeId === placeId))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((gp) => ({
      ...gp,
      owned: Boolean(
        viewerUserId &&
          ((place && place.creatorId === viewerUserId) || gp.creatorId === viewerUserId || ownedSet.has(gp.id))
      ),
    }));
}

export function createPlaceGamepass(
  state: DbStateSnapshot,
  user: UserRecord,
  placeId: string,
  input: { name?: unknown; description?: unknown; priceBux?: unknown; iconColorIdx?: unknown },
  nowMs = Date.now()
): { ok: true; gamepass: PlaceGamepassRecord } | { ok: false; status: number; error: string } {
  if (user.isOfficial) {
    return { ok: false, status: 403, error: 'Official accounts cannot manage or purchase gamepasses.' };
  }
  const place = state.places[placeId];
  if (!place) return { ok: false, status: 404, error: 'Place not found.' };
  if (place.creatorId !== user.id) {
    return { ok: false, status: 403, error: 'Only the place creator can create gamepasses.' };
  }

  const gamepasses = ensureGamepasses(state);
  const existingForPlace = Object.values(gamepasses).filter((gp) => gp && gp.placeId === placeId);
  if (existingForPlace.length >= MAX_GAMEPASSES_PER_PLACE) {
    return { ok: false, status: 400, error: `Maximum ${MAX_GAMEPASSES_PER_PLACE} gamepasses per place.` };
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2 || name.length > 40) {
    return { ok: false, status: 400, error: 'Gamepass name must be 2–40 characters.' };
  }
  const nameLower = name.toLowerCase();
  if (existingForPlace.some((gp) => gp.name.toLowerCase() === nameLower)) {
    return { ok: false, status: 409, error: 'A gamepass with that name already exists in this place.' };
  }

  const priceCheck = parseGamepassPrice(input.priceBux);
  if (!priceCheck.ok) {
    return { ok: false, status: 400, error: priceCheck.error };
  }

  const description = sanitizeGamepassDescription(input.description);
  const iconColorIdx = clampGamepassIconColorIdx(input.iconColorIdx);
  const id = 'gp-' + crypto.randomBytes(5).toString('hex');
  const gamepass: PlaceGamepassRecord = {
    id,
    placeId,
    creatorId: user.id,
    creatorName: user.username,
    name,
    description,
    priceBux: priceCheck.price,
    iconColorIdx,
    active: true,
    sales: 0,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  gamepasses[id] = gamepass;
  return { ok: true, gamepass };
}

export function updatePlaceGamepass(
  state: DbStateSnapshot,
  user: UserRecord,
  passId: string,
  patch: { name?: unknown; description?: unknown; priceBux?: unknown; iconColorIdx?: unknown; active?: unknown },
  nowMs = Date.now()
): { ok: true; gamepass: PlaceGamepassRecord } | { ok: false; status: number; error: string } {
  if (user.isOfficial) {
    return { ok: false, status: 403, error: 'Official accounts cannot manage or purchase gamepasses.' };
  }
  const gamepasses = ensureGamepasses(state);
  const pass = gamepasses[passId];
  if (!pass) return { ok: false, status: 404, error: 'Gamepass not found.' };
  const place = state.places[pass.placeId];
  if (!place) return { ok: false, status: 404, error: 'Place not found.' };
  if (place.creatorId !== user.id) {
    return { ok: false, status: 403, error: 'Only the place creator can update gamepasses.' };
  }

  let nextName = pass.name;
  if (patch.name !== undefined) {
    nextName = typeof patch.name === 'string' ? patch.name.trim() : '';
    if (nextName.length < 2 || nextName.length > 40) {
      return { ok: false, status: 400, error: 'Gamepass name must be 2–40 characters.' };
    }
    const nextLower = nextName.toLowerCase();
    const duplicate = Object.values(gamepasses).some(
      (gp) => gp && gp.id !== pass.id && gp.placeId === pass.placeId && gp.name.toLowerCase() === nextLower
    );
    if (duplicate) {
      return { ok: false, status: 409, error: 'A gamepass with that name already exists in this place.' };
    }
  }

  let nextPrice = pass.priceBux;
  if (patch.priceBux !== undefined) {
    const priceCheck = parseGamepassPrice(patch.priceBux);
    if (!priceCheck.ok) {
      return { ok: false, status: 400, error: priceCheck.error };
    }
    nextPrice = priceCheck.price;
  }

  let nextActive = pass.active;
  if (patch.active !== undefined) {
    if (typeof patch.active !== 'boolean') {
      return { ok: false, status: 400, error: 'Active flag must be a boolean.' };
    }
    nextActive = patch.active;
  }

  const nextDescription = patch.description !== undefined ? sanitizeGamepassDescription(patch.description) : pass.description;
  const nextIconColorIdx = patch.iconColorIdx !== undefined ? clampGamepassIconColorIdx(patch.iconColorIdx) : pass.iconColorIdx;

  pass.name = nextName;
  pass.description = nextDescription;
  pass.priceBux = nextPrice;
  pass.iconColorIdx = nextIconColorIdx;
  pass.active = nextActive;
  pass.updatedAt = nowMs;
  return { ok: true, gamepass: pass };
}

export function deletePlaceGamepass(
  state: DbStateSnapshot,
  user: UserRecord,
  passId: string
): { ok: true; deletedId: string; placeId: string } | { ok: false; status: number; error: string } {
  if (user.isOfficial) {
    return { ok: false, status: 403, error: 'Official accounts cannot manage or purchase gamepasses.' };
  }
  const gamepasses = ensureGamepasses(state);
  const pass = gamepasses[passId];
  if (!pass) return { ok: false, status: 404, error: 'Gamepass not found.' };
  const place = state.places[pass.placeId];
  if (!place) return { ok: false, status: 404, error: 'Place not found.' };
  if (place.creatorId !== user.id) {
    return { ok: false, status: 403, error: 'Only the place creator can delete gamepasses.' };
  }
  if (pass.sales !== 0) {
    return { ok: false, status: 409, error: 'Cannot delete a gamepass that already has sales. Set it off-sale instead.' };
  }
  const placeId = pass.placeId;
  delete gamepasses[passId];
  for (const u of Object.values(state.users)) {
    if (Array.isArray(u.ownedGamepasses) && u.ownedGamepasses.includes(passId)) {
      u.ownedGamepasses = u.ownedGamepasses.filter((id) => id !== passId);
    }
  }
  return { ok: true, deletedId: passId, placeId };
}

export function buyPlaceGamepass(
  state: DbStateSnapshot,
  buyer: UserRecord,
  passId: string,
  _nowMs = Date.now()
): {
  ok: true;
  gamepass: PlaceGamepassRecord;
  payout: { gross: number; net: number; fee: number };
  creatorPayout: { creatorId: string; payoutBux: number; passName: string; placeTitle: string };
} | { ok: false; status: number; error: string } {
  if (buyer.isOfficial) {
    return { ok: false, status: 403, error: 'Official accounts cannot manage or purchase gamepasses.' };
  }
  const gamepasses = ensureGamepasses(state);
  const pass = gamepasses[passId];
  if (!pass) return { ok: false, status: 404, error: 'Gamepass not found.' };
  const place = state.places[pass.placeId];
  if (!place) return { ok: false, status: 404, error: 'Place not found.' };
  if (!pass.active) return { ok: false, status: 409, error: 'This gamepass is currently off-sale.' };
  if (pass.creatorId === buyer.id || place.creatorId === buyer.id) {
    return { ok: false, status: 400, error: 'You cannot buy your own gamepass.' };
  }
  const creator = state.users[pass.creatorId];
  if (!creator || creator.isOfficial || isUserBanned(creator)) {
    return { ok: false, status: 400, error: 'Creator account unavailable.' };
  }
  const owned = ensureOwnedGamepasses(buyer);
  if (owned.includes(pass.id)) {
    return { ok: false, status: 409, error: 'You already own this gamepass.' };
  }
  if (buyer.roadbux < pass.priceBux) {
    return { ok: false, status: 400, error: 'Not enough Roadbux.' };
  }

  const { net, fee } = computeSellerPayout(pass.priceBux);
  buyer.roadbux -= pass.priceBux;
  creator.roadbux += net;
  pass.sales += 1;
  owned.push(pass.id);

  return {
    ok: true,
    gamepass: pass,
    payout: { gross: pass.priceBux, net, fee },
    creatorPayout: {
      creatorId: creator.id,
      payoutBux: net,
      passName: pass.name,
      placeTitle: place.title,
    },
  };
}

export function userOwnsGamepass(
  state: DbStateSnapshot,
  userId: string | null | undefined,
  placeId: string,
  passRef: string
): boolean {
  if (!userId || !placeId) return false;
  const ref = typeof passRef === 'string' ? passRef.trim() : '';
  if (!ref) return false;
  const gamepasses =
    state.gamepasses && typeof state.gamepasses === 'object' && !Array.isArray(state.gamepasses)
      ? state.gamepasses
      : null;
  if (!gamepasses) return false;

  let gp: PlaceGamepassRecord | undefined = gamepasses[ref];
  if (gp && gp.placeId !== placeId) gp = undefined;
  if (!gp) {
    const refLower = ref.toLowerCase();
    gp = Object.values(gamepasses).find(
      (item) => item && item.placeId === placeId && item.name.toLowerCase() === refLower
    );
  }
  if (!gp) return false;

  const place = state.places[placeId];
  if ((place && place.creatorId === userId) || gp.creatorId === userId) return true;

  const user = state.users[userId];
  return Boolean(user && Array.isArray(user.ownedGamepasses) && user.ownedGamepasses.includes(gp.id));
}

const MAX_PLACE_DAILY_VISITOR_IDS = 100;

export function ensurePlaceDailyVisitors(
  state: DbStateSnapshot,
  utcDay: string
): Record<string, PlaceDailyVisitorsRecord> {
  if (!state.placeDailyVisitors || typeof state.placeDailyVisitors !== 'object' || Array.isArray(state.placeDailyVisitors)) {
    state.placeDailyVisitors = {};
  }
  const map = state.placeDailyVisitors;
  for (const key of Object.keys(map)) {
    const rec = map[key];
    if (!rec || rec.day !== utcDay || !Array.isArray(rec.userIds)) {
      delete map[key];
    }
  }
  return map;
}

export function applySessionRewards(
  user: UserRecord,
  input: { placeId: string; kos: number; wins: number; obbySec?: unknown },
  nowMs = Date.now()
):
  | {
      ok: true;
      earnedTix: number;
      earnedBux: number;
      obbyFinished: boolean;
      isActivePlay: boolean;
      streakBonus?: { awarded: boolean; streak: number; bonusTix: number; bonusBux: number; isMilestone: boolean };
    }
  | { ok: false; status: number; error: string } {
  if (user.isOfficial) {
    return { ok: false, status: 403, error: 'Official accounts cannot earn session rewards.' };
  }
  const utcDay = todayUtcStr(nowMs);
  const legacyLoginDate = user.lastActivePlayDate === undefined ? user.lastLoginDate : undefined;
  const daily = ensureDailyEconomyState(user.dailyEconomy, utcDay, legacyLoginDate);
  user.dailyEconomy = daily;

  const raw = computeSessionRewardRaw(input);
  const remainingTix = Math.max(0, SESSION_DAILY_TIX_CAP - daily.sessionTix);
  const remainingBux = Math.max(0, SESSION_DAILY_BUX_CAP - daily.sessionBux);
  const earnedTix = Math.min(raw.rawTix, remainingTix);
  const earnedBux = Math.min(raw.rawBux, remainingBux);

  daily.sessionTix += earnedTix;
  daily.sessionBux += earnedBux;
  user.tix += earnedTix;
  user.roadbux += earnedBux;

  let streakBonus:
    | { awarded: boolean; streak: number; bonusTix: number; bonusBux: number; isMilestone: boolean }
    | undefined;
  if (raw.isActivePlay && !daily.activeStreakClaimed) {
    const effectiveLastPlay = user.lastActivePlayDate ?? user.lastLoginDate;
    const sb = computeActivePlayStreakBonus(effectiveLastPlay, user.loginStreak, nowMs);
    if (sb.awarded) {
      user.tix += sb.bonusTix;
      user.roadbux += sb.bonusBux;
      user.lastActivePlayDate = sb.today;
      user.loginStreak = sb.nextStreak;
      daily.activeStreakClaimed = true;
      streakBonus = {
        awarded: true,
        streak: sb.nextStreak,
        bonusTix: sb.bonusTix,
        bonusBux: sb.bonusBux,
        isMilestone: sb.isMilestone,
      };
    }
  }

  return {
    ok: true,
    earnedTix,
    earnedBux,
    obbyFinished: raw.obbyFinished,
    isActivePlay: raw.isActivePlay,
    streakBonus,
  };
}

export function applyCurrencyExchange(
  user: UserRecord,
  direction: 'tix_to_bux' | 'bux_to_tix',
  rawUnits: unknown,
  nowMs = Date.now()
):
  | { ok: true; spentLabel: string; gainedLabel: string; remainingDailyBux: number }
  | { ok: false; status: number; error: string } {
  if (user.isOfficial) {
    return { ok: false, status: 403, error: 'Official accounts cannot exchange currency.' };
  }
  const utcDay = todayUtcStr(nowMs);
  const legacyLoginDate = user.lastActivePlayDate === undefined ? user.lastLoginDate : undefined;
  const daily = ensureDailyEconomyState(user.dailyEconomy, utcDay, legacyLoginDate);
  user.dailyEconomy = daily;

  const res = computeCurrencyExchange(user.tix, user.roadbux, direction, rawUnits, daily.exchangedBux);
  if (!res.ok) {
    return { ok: false, status: 400, error: res.error };
  }
  user.tix = res.nextTix;
  user.roadbux = res.nextBux;
  daily.exchangedBux += res.units;
  return {
    ok: true,
    spentLabel: res.spentLabel,
    gainedLabel: res.gainedLabel,
    remainingDailyBux: Math.max(0, MAX_DAILY_EXCHANGE_BUX - daily.exchangedBux),
  };
}

export function recordCreatorPlaceVisit(
  state: DbStateSnapshot,
  placeId: string,
  visitor: UserRecord | null,
  nowMs = Date.now()
): { uniqueToday: boolean; creatorId: string; creatorPayoutBux: number; placeTitle: string } {
  const utcDay = todayUtcStr(nowMs);
  const visitorsMap = ensurePlaceDailyVisitors(state, utcDay);

  const place = state.places[placeId];
  if (!place || !visitor || visitor.isOfficial || visitor.id === place.creatorId) {
    return {
      uniqueToday: false,
      creatorId: place?.creatorId || '',
      creatorPayoutBux: 0,
      placeTitle: place?.title || '',
    };
  }

  const isActiveVisitor =
    (visitor.stats?.roundsPlayed || 0) >= 1 ||
    (visitor.stats?.totalKos || 0) >= 1 ||
    (visitor.stats?.totalWins || 0) >= 1;
  if (!isActiveVisitor) {
    return { uniqueToday: false, creatorId: place.creatorId, creatorPayoutBux: 0, placeTitle: place.title };
  }

  const creator = state.users[place.creatorId];
  if (!creator || creator.isOfficial) {
    return { uniqueToday: false, creatorId: place.creatorId, creatorPayoutBux: 0, placeTitle: place.title };
  }

  const creatorLegacyLogin = creator.lastActivePlayDate === undefined ? creator.lastLoginDate : undefined;
  const creatorDaily = ensureDailyEconomyState(creator.dailyEconomy, utcDay, creatorLegacyLogin);
  creator.dailyEconomy = creatorDaily;

  if (creatorDaily.creatorVisitBux >= CREATOR_DAILY_VISIT_BUX_CAP) {
    return { uniqueToday: false, creatorId: creator.id, creatorPayoutBux: 0, placeTitle: place.title };
  }

  let rec = visitorsMap[placeId];
  if (!rec) {
    rec = { day: utcDay, userIds: [] };
    visitorsMap[placeId] = rec;
  }
  if (rec.userIds.includes(visitor.id) || rec.userIds.length >= MAX_PLACE_DAILY_VISITOR_IDS) {
    return { uniqueToday: false, creatorId: creator.id, creatorPayoutBux: 0, placeTitle: place.title };
  }

  rec.userIds.push(visitor.id);
  place.qualifiedVisits = (place.qualifiedVisits || 0) + 1;

  let creatorPayoutBux = 0;
  if (place.qualifiedVisits % CREATOR_VISITS_PER_BUX === 0) {
    const remainingCap = Math.max(0, CREATOR_DAILY_VISIT_BUX_CAP - creatorDaily.creatorVisitBux);
    creatorPayoutBux = Math.min(CREATOR_VISIT_PAYOUT_BUX, remainingCap);
    if (creatorPayoutBux > 0) {
      creator.roadbux += creatorPayoutBux;
      creatorDaily.creatorVisitBux += creatorPayoutBux;
    }
  }

  return {
    uniqueToday: true,
    creatorId: creator.id,
    creatorPayoutBux,
    placeTitle: place.title,
  };
}
