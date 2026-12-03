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
import { HAT_TOP } from '../engine/instanceBuilder';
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

test('HAT_TOP length stays synced with HAT_DEFS length', () => {
  assert.equal(HAT_TOP.length, HAT_DEFS.length);
});

test('Crimson Shogun Samurai catalog defs have contiguous IDs, Limited-U stock, and bundleOnly flags', () => {
  for (let i = 0; i < HAT_DEFS.length; i++) assert.equal(HAT_DEFS[i].id, i);
  for (let i = 0; i < FACE_DEFS.length; i++) assert.equal(FACE_DEFS[i].id, i);
  for (let i = 0; i < TSHIRT_DEFS.length; i++) assert.equal(TSHIRT_DEFS[i].id, i);

  const kabuto = getOfficialItemDef('hat:16');
  assert.ok(kabuto);
  assert.equal(kabuto.name, 'Crimson Kabuto');
  assert.equal(kabuto.currency, 'bux');
  assert.equal(kabuto.price, 250);
  assert.equal(kabuto.limitedUStock, 100);
  assert.equal(kabuto.bundleOnly, 'bundle-samurai');

  const face = getOfficialItemDef('face:10');
  assert.ok(face);
  assert.equal(face.name, 'Scarred Focus');
  assert.equal(face.currency, 'bux');
  assert.equal(face.price, 250);
  assert.equal(face.limitedUStock, 100);
  assert.equal(face.bundleOnly, 'bundle-samurai');

  const armor = getOfficialItemDef('tshirt:11');
  assert.ok(armor);
  assert.equal(armor.name, 'Crimson O-Yoroi');
  assert.equal(armor.currency, 'bux');
  assert.equal(armor.price, 250);
  assert.equal(armor.limitedUStock, undefined);
  assert.equal(armor.bundleOnly, 'bundle-samurai');

  const bundle = BUNDLE_DEFS.find((b) => b.id === 'bundle-samurai');
  assert.ok(bundle);
  assert.equal(bundle.name, 'Crimson Shogun Bundle');
  assert.equal(bundle.currency, 'bux');
  assert.equal(bundle.price, 250);
  assert.equal(bundle.limitedUStock, 100);
  assert.equal(bundle.hatId, 16);
  assert.equal(bundle.faceId, 10);
  assert.equal(bundle.tshirtId, 11);
  assert.deepEqual(bundle.colors, {
    head: 0,
    torso: 23,
    leftArm: 13,
    rightArm: 13,
    leftLeg: 12,
    rightLeg: 12,
  });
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

test('Offline buyCatalogItem rejects standalone bundleOnly items, allows bundle-samurai once without double-charge, and search finds bundle', async () => {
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
  store.get().roadbux = 1000;
  store.get().ownedHats = store.get().ownedHats.filter((id) => id !== 16);
  store.get().ownedFaces = store.get().ownedFaces.filter((id) => id !== 10);
  store.get().ownedTShirts = store.get().ownedTShirts.filter((id) => id !== 11);

  await assert.rejects(() => platformApi.buyCatalogItem('hat', 16));
  await assert.rejects(() => platformApi.buyCatalogItem('face', 10));
  await assert.rejects(() => platformApi.buyCatalogItem('tshirt', 11));
  assert.equal(store.buyHat(16), false);
  assert.equal(store.buyFace(10), false);
  assert.equal(store.buyTShirt(11), false);
  assert.equal(store.get().roadbux, 1000);

  await platformApi.buyCatalogItem('bundle', 'bundle-samurai');
  assert.equal(store.get().roadbux, 750);
  assert.equal(store.isHatUnlocked(16), true);
  assert.equal(store.isFaceUnlocked(10), true);
  assert.equal(store.isTShirtUnlocked(11), true);

  // Second offline buy must NOT double-charge
  await platformApi.buyCatalogItem('bundle', 'bundle-samurai');
  assert.equal(store.get().roadbux, 750);

  // Offline global search finds bundle-samurai
  const searchRes = await platformApi.searchGlobal('Crimson Shogun');
  assert.equal(searchRes.catalog.some((c) => c.key === 'bundle:bundle-samurai'), true);
});
