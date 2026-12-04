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

test('Wild West Gold Rush & Saloon catalog defs have contiguous IDs, exact metadata, and zero Limited flags', () => {
  assert.ok(HAT_DEFS.length >= 20);
  assert.ok(FACE_DEFS.length >= 13);
  assert.ok(TSHIRT_DEFS.length >= 17);
  for (let i = 0; i < HAT_DEFS.length; i++) assert.equal(HAT_DEFS[i].id, i);
  for (let i = 0; i < FACE_DEFS.length; i++) assert.equal(FACE_DEFS[i].id, i);
  for (let i = 0; i < TSHIRT_DEFS.length; i++) assert.equal(TSHIRT_DEFS[i].id, i);

  const expectedHats = [
    { id: 17, name: "Gambler's Stovepipe",      currency: 'bux', price: 8,  previewHex: '#4a1420', featured: true },
    { id: 18, name: "Prospector's Lantern Hat", currency: 'bux', price: 6,  previewHex: '#694028', featured: true },
    { id: 19, name: "Rancher's Cream Hat",      currency: 'tix', price: 45, previewHex: '#e6d6b5', featured: undefined },
  ] as const;

  for (const exp of expectedHats) {
    const def = HAT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal(def.badgeReq, undefined);

    const ref = getOfficialItemDef(`hat:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
  }

  const expectedFaces = [
    { id: 11, name: 'Poker Face',      currency: 'tix', price: 30, featured: undefined },
    { id: 12, name: 'Gold Tooth Grin', currency: 'bux', price: 5,  featured: true },
  ] as const;

  for (const exp of expectedFaces) {
    const def = FACE_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal(def.creator, 'Jemni');
    assert.equal(def.featured, exp.featured);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);

    const ref = getOfficialItemDef(`face:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
  }

  const expectedTShirts = [
    { id: 12, name: 'Saloon Dealer Vest',    currency: 'bux', price: 4,  previewHex: '#6e1828', featured: true },
    { id: 13, name: 'Golden Horseshoe',      currency: 'tix', price: 20, previewHex: '#d4a024', featured: undefined },
    { id: 14, name: 'Gold Rush Nugget',      currency: 'tix', price: 25, previewHex: '#eab308', featured: undefined },
    { id: 15, name: 'Saloon Swinging Doors', currency: 'tix', price: 30, previewHex: '#8b5a2b', featured: undefined },
    { id: 16, name: 'TNT Dynamite Bundle',   currency: 'tix', price: 35, previewHex: '#c4281c', featured: true },
  ] as const;

  for (const exp of expectedTShirts) {
    const def = TSHIRT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    assert.equal((def as { limitedUStock?: number }).limitedUStock, undefined);
    assert.equal((def as { limitedScheduleHours?: number }).limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);

    const ref = getOfficialItemDef(`tshirt:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
  }
});

test('Offline buyCatalogItem supports Wild West bux and tix items without double-charge', async () => {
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
  store.get().roadbux = 100;
  store.get().tix = 200;
  store.get().ownedHats = store.get().ownedHats.filter((id) => id < 17);
  store.get().ownedFaces = store.get().ownedFaces.filter((id) => id < 11);
  store.get().ownedTShirts = store.get().ownedTShirts.filter((id) => id < 12);

  await platformApi.buyCatalogItem('hat', 17);
  assert.equal(store.get().roadbux, 92);
  assert.equal(store.isHatUnlocked(17), true);
  await platformApi.buyCatalogItem('hat', 17);
  assert.equal(store.get().roadbux, 92);

  await platformApi.buyCatalogItem('face', 11);
  assert.equal(store.get().tix, 170);
  assert.equal(store.isFaceUnlocked(11), true);
  await platformApi.buyCatalogItem('face', 11);
  assert.equal(store.get().tix, 170);

  await platformApi.buyCatalogItem('tshirt', 16);
  assert.equal(store.get().tix, 135);
  assert.equal(store.isTShirtUnlocked(16), true);
  await platformApi.buyCatalogItem('tshirt', 16);
  assert.equal(store.get().tix, 135);
});

test('Sci-Fi Orbital Explorer catalog defs have contiguous IDs, exact metadata, and zero Limited flags', () => {
  assert.ok(HAT_DEFS.length >= 23);
  assert.ok(FACE_DEFS.length >= 15);
  assert.ok(TSHIRT_DEFS.length >= 22);
  for (let i = 0; i < HAT_DEFS.length; i++) assert.equal(HAT_DEFS[i].id, i);
  for (let i = 0; i < FACE_DEFS.length; i++) assert.equal(FACE_DEFS[i].id, i);
  for (let i = 0; i < TSHIRT_DEFS.length; i++) assert.equal(TSHIRT_DEFS[i].id, i);

  const expectedHats = [
    { id: 20, name: 'Orbital Astro Helmet', currency: 'bux', price: 8,  previewHex: '#e8edf5', featured: true },
    { id: 21, name: 'Holo-Scouter Headset', currency: 'bux', price: 6,  previewHex: '#10d8f5', featured: true },
    { id: 22, name: 'Plasma Halo',          currency: 'tix', price: 55, previewHex: '#22d3ee', featured: true },
  ] as const;

  for (const exp of expectedHats) {
    const def = HAT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal(def.badgeReq, undefined);

    const ref = getOfficialItemDef(`hat:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }

  const expectedFaces = [
    { id: 13, name: 'Cyber HUD Eyes',  currency: 'bux', price: 5,  featured: true },
    { id: 14, name: 'Alien Starlight', currency: 'tix', price: 30, featured: undefined },
  ] as const;

  for (const exp of expectedFaces) {
    const def = FACE_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Jemni');
    assert.equal(def.featured, exp.featured);
    if (exp.featured === undefined) assert.equal('featured' in def, false);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal((def as { badgeReq?: string }).badgeReq, undefined);

    const ref = getOfficialItemDef(`face:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }

  const expectedTShirts = [
    { id: 17, name: 'EVA Spacesuit Chest', currency: 'bux', price: 4,  previewHex: '#e2e8f0', featured: true },
    { id: 18, name: 'Arc Reactor Core',    currency: 'tix', price: 35, previewHex: '#06b6d4', featured: true },
    { id: 19, name: 'Quantum Circuit',     currency: 'tix', price: 25, previewHex: '#3b82f6', featured: undefined },
    { id: 20, name: 'Galactic Star Map',   currency: 'tix', price: 20, previewHex: '#1e3a8a', featured: undefined },
    { id: 21, name: 'Bio-Core Hazard',     currency: 'tix', price: 30, previewHex: '#84cc16', featured: undefined },
  ] as const;

  for (const exp of expectedTShirts) {
    const def = TSHIRT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    if (exp.featured === undefined) assert.equal('featured' in def, false);
    assert.equal((def as { limitedUStock?: number }).limitedUStock, undefined);
    assert.equal((def as { limitedScheduleHours?: number }).limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal((def as { badgeReq?: string }).badgeReq, undefined);

    const ref = getOfficialItemDef(`tshirt:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }
});

test('Offline buyCatalogItem supports Sci-Fi bux and tix items without double-charge', async () => {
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
  store.get().roadbux = 100;
  store.get().tix = 200;
  store.get().ownedHats = store.get().ownedHats.filter((id) => id < 20);
  store.get().ownedFaces = store.get().ownedFaces.filter((id) => id < 13);
  store.get().ownedTShirts = store.get().ownedTShirts.filter((id) => id < 17);

  // Bux items: hat:20 (8 R$), face:13 (5 R$), tshirt:17 (4 R$)
  await platformApi.buyCatalogItem('hat', 20);
  assert.equal(store.get().roadbux, 92);
  assert.equal(store.isHatUnlocked(20), true);
  await platformApi.buyCatalogItem('hat', 20);
  assert.equal(store.get().roadbux, 92);

  await platformApi.buyCatalogItem('face', 13);
  assert.equal(store.get().roadbux, 87);
  assert.equal(store.isFaceUnlocked(13), true);
  await platformApi.buyCatalogItem('face', 13);
  assert.equal(store.get().roadbux, 87);

  await platformApi.buyCatalogItem('tshirt', 17);
  assert.equal(store.get().roadbux, 83);
  assert.equal(store.isTShirtUnlocked(17), true);
  await platformApi.buyCatalogItem('tshirt', 17);
  assert.equal(store.get().roadbux, 83);

  // Tix items: hat:22 (55 Tix), face:14 (30 Tix), tshirt:21 (30 Tix)
  await platformApi.buyCatalogItem('hat', 22);
  assert.equal(store.get().tix, 145);
  assert.equal(store.isHatUnlocked(22), true);
  await platformApi.buyCatalogItem('hat', 22);
  assert.equal(store.get().tix, 145);

  await platformApi.buyCatalogItem('face', 14);
  assert.equal(store.get().tix, 115);
  assert.equal(store.isFaceUnlocked(14), true);
  await platformApi.buyCatalogItem('face', 14);
  assert.equal(store.get().tix, 115);

  await platformApi.buyCatalogItem('tshirt', 21);
  assert.equal(store.get().tix, 85);
  assert.equal(store.isTShirtUnlocked(21), true);
  await platformApi.buyCatalogItem('tshirt', 21);
  assert.equal(store.get().tix, 85);
});

test('Fantasy Arcane Kingdom & Knights catalog defs have contiguous IDs, exact metadata, and zero Limited flags', () => {
  assert.ok(HAT_DEFS.length >= 26);
  assert.equal(FACE_DEFS.length, 17);
  assert.equal(TSHIRT_DEFS.length, 27);
  for (let i = 0; i < HAT_DEFS.length; i++) assert.equal(HAT_DEFS[i].id, i);
  for (let i = 0; i < FACE_DEFS.length; i++) assert.equal(FACE_DEFS[i].id, i);
  for (let i = 0; i < TSHIRT_DEFS.length; i++) assert.equal(TSHIRT_DEFS[i].id, i);

  const expectedHats = [
    { id: 23, name: 'Paladin Plume Helm',  currency: 'bux', price: 8,  previewHex: '#9aa4b2', featured: true },
    { id: 24, name: 'Elven Leaf Circlet',  currency: 'bux', price: 6,  previewHex: '#d4af37', featured: true },
    { id: 25, name: "Jester's Twin Bells", currency: 'tix', price: 50, previewHex: '#6b327c', featured: true },
  ] as const;

  for (const exp of expectedHats) {
    const def = HAT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal(def.badgeReq, undefined);

    const ref = getOfficialItemDef(`hat:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }

  const expectedFaces = [
    { id: 15, name: 'Arcane Runic Eyes', currency: 'bux', price: 5,  featured: true },
    { id: 16, name: 'Goblin Mischief',   currency: 'tix', price: 30, featured: undefined },
  ] as const;

  for (const exp of expectedFaces) {
    const def = FACE_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Jemni');
    assert.equal(def.featured, exp.featured);
    if (exp.featured === undefined) assert.equal('featured' in def, false);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal((def as { badgeReq?: string }).badgeReq, undefined);

    const ref = getOfficialItemDef(`face:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }

  const expectedTShirts = [
    { id: 22, name: 'Royal Paladin Tabard',   currency: 'bux', price: 4,  previewHex: '#1d4ed8', featured: true },
    { id: 23, name: 'Dragon Scale Mail',      currency: 'tix', price: 35, previewHex: '#15803d', featured: true },
    { id: 24, name: 'Arcane Spellbook',       currency: 'tix', price: 25, previewHex: '#6b21a8', featured: undefined },
    { id: 25, name: 'Health Potion Flask',    currency: 'tix', price: 20, previewHex: '#dc2626', featured: undefined },
    { id: 26, name: 'Enchanted Shield Crest', currency: 'tix', price: 30, previewHex: '#2563eb', featured: undefined },
  ] as const;

  for (const exp of expectedTShirts) {
    const def = TSHIRT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    if (exp.featured === undefined) assert.equal('featured' in def, false);
    assert.equal((def as { limitedUStock?: number }).limitedUStock, undefined);
    assert.equal((def as { limitedScheduleHours?: number }).limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal((def as { badgeReq?: string }).badgeReq, undefined);

    const ref = getOfficialItemDef(`tshirt:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }
});

test('Offline buyCatalogItem supports Fantasy bux and tix items without double-charge', async () => {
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
  store.get().roadbux = 100;
  store.get().tix = 200;
  store.get().ownedHats = store.get().ownedHats.filter((id) => id < 23);
  store.get().ownedFaces = store.get().ownedFaces.filter((id) => id < 15);
  store.get().ownedTShirts = store.get().ownedTShirts.filter((id) => id < 22);

  // Bux items: hat:23 (8 R$), face:15 (5 R$), tshirt:22 (4 R$)
  await platformApi.buyCatalogItem('hat', 23);
  assert.equal(store.get().roadbux, 92);
  assert.equal(store.isHatUnlocked(23), true);
  await platformApi.buyCatalogItem('hat', 23);
  assert.equal(store.get().roadbux, 92);

  await platformApi.buyCatalogItem('face', 15);
  assert.equal(store.get().roadbux, 87);
  assert.equal(store.isFaceUnlocked(15), true);
  await platformApi.buyCatalogItem('face', 15);
  assert.equal(store.get().roadbux, 87);

  await platformApi.buyCatalogItem('tshirt', 22);
  assert.equal(store.get().roadbux, 83);
  assert.equal(store.isTShirtUnlocked(22), true);
  await platformApi.buyCatalogItem('tshirt', 22);
  assert.equal(store.get().roadbux, 83);

  // Tix items: hat:25 (50 Tix), face:16 (30 Tix), tshirt:26 (30 Tix)
  await platformApi.buyCatalogItem('hat', 25);
  assert.equal(store.get().tix, 150);
  assert.equal(store.isHatUnlocked(25), true);
  await platformApi.buyCatalogItem('hat', 25);
  assert.equal(store.get().tix, 150);

  await platformApi.buyCatalogItem('face', 16);
  assert.equal(store.get().tix, 120);
  assert.equal(store.isFaceUnlocked(16), true);
  await platformApi.buyCatalogItem('face', 16);
  assert.equal(store.get().tix, 120);

  await platformApi.buyCatalogItem('tshirt', 26);
  assert.equal(store.get().tix, 90);
  assert.equal(store.isTShirtUnlocked(26), true);
  await platformApi.buyCatalogItem('tshirt', 26);
  assert.equal(store.get().tix, 90);
});

test('Special Accessories Pack catalog defs have contiguous IDs, exact metadata, portraitMode, and zero Limited flags', () => {
  assert.equal(HAT_DEFS.length, 30);
  for (let i = 0; i < HAT_DEFS.length; i++) assert.equal(HAT_DEFS[i].id, i);

  const expectedHats = [
    { id: 26, name: 'Platinum Roadblocks Chain', currency: 'bux', price: 12, previewHex: '#dbe4f0', featured: true,      portraitMode: 'full' as const },
    { id: 27, name: 'Impaled Chest Sword',       currency: 'bux', price: 8,  previewHex: '#9aa4b2', featured: true,      portraitMode: 'full' as const },
    { id: 28, name: 'G. Glasses',                currency: 'tix', price: 45, previewHex: '#111114', featured: true,      portraitMode: undefined },
    { id: 29, name: 'Realistic Sculpted Ears',   currency: 'tix', price: 40, previewHex: '#eab892', featured: undefined, portraitMode: undefined },
  ] as const;

  for (const exp of expectedHats) {
    const def = HAT_DEFS[exp.id];
    assert.ok(def);
    assert.equal(def.id, exp.id);
    assert.equal(def.name, exp.name);
    assert.equal(def.currency, exp.currency);
    assert.equal(def.price, exp.price);
    assert.equal('costTix' in def, false);
    assert.equal('costBux' in def, false);
    assert.equal(def.creator, 'Klautthe');
    assert.equal(def.previewHex, exp.previewHex);
    assert.equal(def.featured, exp.featured);
    if (exp.featured === undefined) assert.equal('featured' in def, false);
    assert.equal(def.portraitMode, exp.portraitMode);
    if (exp.portraitMode === undefined) assert.equal('portraitMode' in def, false);
    assert.equal(def.limitedUStock, undefined);
    assert.equal(def.limitedScheduleHours, undefined);
    assert.equal(def.bundleOnly, undefined);
    assert.equal(def.badgeReq, undefined);

    const ref = getOfficialItemDef(`hat:${exp.id}`);
    assert.ok(ref);
    assert.equal(ref.name, exp.name);
    assert.equal(ref.currency, exp.currency);
    assert.equal(ref.price, exp.price);
    assert.equal(ref.portraitMode, exp.portraitMode);
    assert.equal(ref.limitedUStock, undefined);
    assert.equal(ref.limitedScheduleHours, undefined);
    assert.equal(ref.bundleOnly, undefined);
    assert.equal(ref.badgeReq, undefined);
  }
});

test('Offline buyCatalogItem supports Special Accessories Pack bux and tix items without double-charge', async () => {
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
  store.get().roadbux = 100;
  store.get().tix = 200;
  store.get().ownedHats = store.get().ownedHats.filter((id) => id < 26);

  // Bux items: hat:26 (12 R$), hat:27 (8 R$)
  await platformApi.buyCatalogItem('hat', 26);
  assert.equal(store.get().roadbux, 88);
  assert.equal(store.isHatUnlocked(26), true);
  await platformApi.buyCatalogItem('hat', 26);
  assert.equal(store.get().roadbux, 88);

  await platformApi.buyCatalogItem('hat', 27);
  assert.equal(store.get().roadbux, 80);
  assert.equal(store.isHatUnlocked(27), true);
  await platformApi.buyCatalogItem('hat', 27);
  assert.equal(store.get().roadbux, 80);

  // Tix items: hat:28 (45 Tix), hat:29 (40 Tix)
  await platformApi.buyCatalogItem('hat', 28);
  assert.equal(store.get().tix, 155);
  assert.equal(store.isHatUnlocked(28), true);
  await platformApi.buyCatalogItem('hat', 28);
  assert.equal(store.get().tix, 155);

  await platformApi.buyCatalogItem('hat', 29);
  assert.equal(store.get().tix, 115);
  assert.equal(store.isHatUnlocked(29), true);
  await platformApi.buyCatalogItem('hat', 29);
  assert.equal(store.get().tix, 115);
});
