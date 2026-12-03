// Authoritative server-side economy state machine:
// Single-currency purchases, 24h scheduled Limiteds, Limited-U serials, R$ resale (30% fee + RAP), Trades & runtime promote.

import crypto from 'node:crypto';
import type {
  DbStateSnapshot,
  LimitedInstanceRecord,
  LimitedItemMeta,
  TradeRecord,
  UserRecord,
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
  MAX_TRADE_ITEMS_PER_SIDE,
  TRADE_EXPIRY_MS,
  RAP_WINDOW,
} from '../src/platform/economy';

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

function cancelTradesReferencing(state: DbStateSnapshot, instanceIds: ReadonlySet<string>, exceptTradeId?: string, nowMs = Date.now()): void {
  const { trades } = ensureMaps(state);
  for (const tr of Object.values(trades)) {
    if (tr.status !== 'pending' || tr.id === exceptTradeId) continue;
    const hit = tr.offerInstanceIds.some((id) => instanceIds.has(id)) || tr.requestInstanceIds.some((id) => instanceIds.has(id));
    if (hit) {
      tr.status = 'cancelled';
      tr.updatedAt = nowMs;
    }
  }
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
    if (!alreadyOwned && !isItemFree(def)) {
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
      if (!limitedMeta[hatKey] || !limitedMeta[faceKey]) {
        bootstrapLimitedCatalog(state, nowMs);
      }
      const hatMeta = limitedMeta[hatKey];
      const faceMeta = limitedMeta[faceKey];
      if (!hatMeta || !faceMeta || Math.max(hatMeta.minted, faceMeta.minted) >= def.limitedUStock) {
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
      const nextSerial = Math.max(hatMeta.minted, faceMeta.minted) + 1;
      hatMeta.minted = nextSerial;
      faceMeta.minted = nextSerial;
      const hatInst: LimitedInstanceRecord = {
        id: makeInstanceId(),
        itemKey: hatKey,
        ownerId: user.id,
        serial: nextSerial,
        resalePriceBux: null,
        listedAt: null,
        acquiredAt: nowMs,
      };
      const faceInst: LimitedInstanceRecord = {
        id: makeInstanceId(),
        itemKey: faceKey,
        ownerId: user.id,
        serial: nextSerial,
        resalePriceBux: null,
        listedAt: null,
        acquiredAt: nowMs,
      };
      limitedInstances[hatInst.id] = hatInst;
      limitedInstances[faceInst.id] = faceInst;
      grantLegacyOwnership(user, hatKey);
      grantLegacyOwnership(user, faceKey);
      grantLegacyOwnership(user, `tshirt:${def.tshirtId}`);
      user.avatar = { ...user.avatar, ...def.colors, hat: def.hatId, face: def.faceId, tshirt: def.tshirtId };
      user.customTShirtId = null;
      state.catalogSales[def.id] = (state.catalogSales[def.id] || 0) + 1;
      state.catalogSales[`hat-${def.hatId}`] = (state.catalogSales[`hat-${def.hatId}`] || 0) + 1;
      state.catalogSales[`face-${def.faceId}`] = (state.catalogSales[`face-${def.faceId}`] || 0) + 1;
      state.catalogSales[`tshirt-${def.tshirtId}`] = (state.catalogSales[`tshirt-${def.tshirtId}`] || 0) + 1;
      return { ok: true, instance: hatInst, instances: [hatInst, faceInst] };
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
      if (creator && creator.id !== user.id && item.priceTix > 0) {
        const payout = Math.max(1, Math.floor(item.priceTix * 0.7));
        creator.tix += payout;
        creatorPayout = { creatorId: creator.id, payoutTix: payout, itemName: item.name };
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
  if (!seller || seller.isOfficial) return { ok: false, status: 400, error: 'Seller account unavailable.' };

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

  const offerIds = Array.from(new Set((input.offerInstanceIds || []).map(String)));
  const requestIds = Array.from(new Set((input.requestInstanceIds || []).map(String)));
  if (offerIds.length > MAX_TRADE_ITEMS_PER_SIDE || requestIds.length > MAX_TRADE_ITEMS_PER_SIDE) {
    return { ok: false, status: 400, error: `Maximum ${MAX_TRADE_ITEMS_PER_SIDE} items per side.` };
  }
  if (offerIds.length + requestIds.length === 0) {
    return { ok: false, status: 400, error: 'A trade must include at least one Limited item.' };
  }

  const offerBux = Math.floor(Number(input.offerBux) || 0);
  const requestBux = Math.floor(Number(input.requestBux) || 0);
  if (!Number.isInteger(offerBux) || offerBux < 0 || !Number.isInteger(requestBux) || requestBux < 0) {
    return { ok: false, status: 400, error: 'Roadbux amounts must be non-negative whole numbers.' };
  }
  if (offerBux > 0 && requestBux > 0) {
    return { ok: false, status: 400, error: 'Include Roadbux on at most one side of a trade.' };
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
  return { ok: true, trade };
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
    return { ok: false, status: 400, error: 'This trade offer has expired.' };
  }

  if (action === 'cancel') {
    if (actor.id !== trade.fromUserId) return { ok: false, status: 403, error: 'Only the sender can cancel this trade.' };
    trade.status = 'cancelled';
    trade.updatedAt = nowMs;
    return { ok: true, trade };
  }

  if (actor.id !== trade.toUserId) {
    return { ok: false, status: 403, error: 'Only the recipient can accept or decline this trade.' };
  }

  if (action === 'decline') {
    trade.status = 'declined';
    trade.updatedAt = nowMs;
    return { ok: true, trade };
  }

  const fromUser = state.users[trade.fromUserId];
  const toUser = state.users[trade.toUserId];
  if (!fromUser || !toUser) {
    trade.status = 'cancelled';
    trade.updatedAt = nowMs;
    return { ok: false, status: 400, error: 'Trade participant no longer exists.' };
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
