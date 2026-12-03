// Unit tests for single-currency catalog definitions and pure economy helpers.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HAT_DEFS,
  FACE_DEFS,
  TSHIRT_DEFS,
  BUNDLE_DEFS,
  isItemFree,
  formatItemPrice,
  getOfficialItemDef,
} from '../engine/avatar';
import {
  computeSellerPayout,
  computeRap,
  validateResalePrice,
  formatCountdown,
} from './economy';

test('Catalog defs enforce single currency and exact remapped prices', () => {
  for (const list of [HAT_DEFS, FACE_DEFS, TSHIRT_DEFS, BUNDLE_DEFS]) {
    for (const item of list) {
      assert.ok(item.currency === 'free' || item.currency === 'tix' || item.currency === 'bux');
      assert.equal('costTix' in item, false);
      assert.equal('costBux' in item, false);
      if (item.currency === 'free') assert.equal(item.price, 0);
      else assert.ok(item.price > 0);
    }
  }

  const domino = getOfficialItemDef('hat:7');
  assert.ok(domino);
  assert.equal(domino.currency, 'bux');
  assert.equal(domino.price, 15);
  assert.equal(domino.limitedScheduleHours, 24);

  const valk = getOfficialItemDef('hat:9');
  assert.ok(valk);
  assert.equal(valk.currency, 'bux');
  assert.equal(valk.price, 12);
  assert.equal(valk.limitedScheduleHours, 24);

  const ice = getOfficialItemDef('hat:15');
  assert.ok(ice);
  assert.equal(ice.currency, 'bux');
  assert.equal(ice.price, 1000);
  assert.equal(ice.limitedUStock, 25);

  const golden = getOfficialItemDef('hat:6');
  assert.ok(golden);
  assert.equal(golden.currency, 'tix');
  assert.equal(golden.price, 60);

  const starry = getOfficialItemDef('face:8');
  assert.ok(starry);
  assert.equal(starry.currency, 'bux');
  assert.equal(starry.price, 4);

  assert.equal(isItemFree(ice), false);
  assert.equal(formatItemPrice(ice), '1,000 R$');
  assert.equal(formatItemPrice(golden), '60 Tix');
  assert.equal(formatItemPrice(HAT_DEFS[1]), 'Free');
});

test('Economy pure helpers: 30% fee, RAP window, resale validation, countdown', () => {
  assert.deepEqual(computeSellerPayout(100), { net: 70, fee: 30 });
  assert.deepEqual(computeSellerPayout(2), { net: 1, fee: 1 });
  assert.deepEqual(computeSellerPayout(0), { net: 0, fee: 0 });
  assert.equal(computeRap([]), null);
  assert.equal(computeRap([100, 150, 200]), 150);
  assert.equal(validateResalePrice(1).ok, false);
  assert.equal(validateResalePrice(1.5).ok, false);
  assert.equal(validateResalePrice(1_000_001).ok, false);
  assert.deepEqual(validateResalePrice(250), { ok: true, price: 250 });
  assert.equal(formatCountdown(3_661_000), '01:01:01');
  assert.equal(formatCountdown(0), '00:00:00');
});

test('Offline buyCatalogItem does not re-charge for an already-owned R$-only hat', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).window = { location: { hostname: 'localhost', origin: 'http://localhost', protocol: 'http:' } };
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  const { store } = await import('./store');
  const { platformApi } = await import('./api');
  platformApi.appMode = 'offline';
  platformApi.mode = 'offline';
  store.get().roadbux = 2500;

  await platformApi.buyCatalogItem('hat', 15);
  assert.equal(store.get().roadbux, 1500);
  // Buying again offline must be a no-op (not charge another 1,000 R$)
  await platformApi.buyCatalogItem('hat', 15);
  assert.equal(store.get().roadbux, 1500);
});
