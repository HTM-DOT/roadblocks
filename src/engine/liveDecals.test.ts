import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_DECAL_ATLAS_W,
  LIVE_DECAL_FACE_RANGE,
  LIVE_DECAL_TILE,
  LIVE_DECAL_TSHIRT_OFFSET,
  LIVE_DECAL_TSHIRT_RANGE,
  getLiveDecalAtlasPixels,
  getLiveDecalAtlasVersion,
  rasterizeLiveDecal,
  rebuildLiveDecalAtlas,
  sanitizeLiveDecalLayers,
  type LiveDecalLayer,
} from './liveDecals';
import { encodeQR } from './qrcode';

test('sanitizeLiveDecalLayers validates all 5 shapes and rejects invalid inputs', () => {
  const valid: LiveDecalLayer[] = [
    { s: 'ellipse', p: [0, 0.1], d: [0.08, 0.06], c: '#ff0000', a: 0.8 },
    { s: 'rect', p: [0, -0.1], d: [0.3, 0.1], rad: 0.02, r: 0.2, c: '#00ff00' },
    { s: 'line', p: [-0.2, 0], p2: [0.2, 0], t: 0.04, c: '#0000ff' },
    { s: 'arc', p: [-0.15, -0.1], c2: [0, -0.2], p2: [0.15, -0.1], t: 0.03, c: '#111111' },
    { s: 'tri', p: [0, 0.25], p2: [-0.2, -0.1], p3: [0.2, -0.1], c: '#1e6b3a' },
  ];
  const res = sanitizeLiveDecalLayers(valid);
  assert.ok(Array.isArray(res));
  assert.equal(res.length, 5);

  assert.match(String(sanitizeLiveDecalLayers([])), /layers must be/);
  assert.match(String(sanitizeLiveDecalLayers([{ s: 'polygon', p: [0, 0], c: '#ffffff' }])), /\.s must be/);
  assert.match(String(sanitizeLiveDecalLayers([{ s: 'ellipse', p: [0.9, 0], d: [0.1, 0.1], c: '#ffffff' }])), /\.p must be/);
  assert.match(String(sanitizeLiveDecalLayers([{ s: 'line', p: [0, 0], p2: [0.1, 0], c: '#ffffff' }])), /\.t is required/);
  assert.match(String(sanitizeLiveDecalLayers([{ s: 'arc', p: [0, 0], p2: [0.1, 0], t: 0.03, c: '#ffffff' }])), /\.c2 must be/);
  assert.match(String(sanitizeLiveDecalLayers([{ s: 'tri', p: [0, 0], p2: [0.1, 0], c: '#ffffff' }])), /\.p3 must be/);
  assert.match(String(sanitizeLiveDecalLayers([{ s: 'ellipse', p: [0, 0], d: [0.1, 0.1], c: 'red' }])), /\.c must be/);
});

test('rasterizeLiveDecal uses Y-up row mapping (py=0 -> -range) and premultiplied alpha', () => {
  // Bright red dot in upper half (+y = +0.20) at 50% opacity
  const tile = rasterizeLiveDecal(
    [{ s: 'ellipse', p: [0, 0.20], d: [0.08, 0.08], c: '#ff0000', a: 0.5 }],
    LIVE_DECAL_FACE_RANGE,
    LIVE_DECAL_TILE,
  );
  // py for y = +0.20 in [-0.35, 0.35]: ((0.20 + 0.35) / 0.70) * 128 ≈ 100
  const px = 64;
  const pyTop = Math.floor(((0.20 + LIVE_DECAL_FACE_RANGE) / (2 * LIVE_DECAL_FACE_RANGE)) * LIVE_DECAL_TILE);
  const pyBot = LIVE_DECAL_TILE - 1 - pyTop;

  const topIdx = (pyTop * LIVE_DECAL_TILE + px) * 4;
  const botIdx = (pyBot * LIVE_DECAL_TILE + px) * 4;

  // Premultiplied: r ≈ 128, g = 0, b = 0, a ≈ 128
  assert.ok(tile[topIdx] >= 120 && tile[topIdx] <= 135, `expected premul R ~128, got ${tile[topIdx]}`);
  assert.equal(tile[topIdx + 1], 0);
  assert.equal(tile[topIdx + 2], 0);
  assert.ok(tile[topIdx + 3] >= 120 && tile[topIdx + 3] <= 135, `expected A ~128, got ${tile[topIdx + 3]}`);
  // Mirror Y in lower half must be transparent
  assert.equal(tile[botIdx + 3], 0);
});

test('rebuildLiveDecalAtlas writes face slot 0 and tshirt slot 56 and increments version', () => {
  const v0 = getLiveDecalAtlasVersion();
  const faces = new Map<number, LiveDecalLayer[]>([
    [200, [{ s: 'ellipse', p: [0, 0], d: [0.12, 0.12], c: '#00ff00' }]],
  ]);
  const tshirts = new Map<number, LiveDecalLayer[]>([
    [200, [{ s: 'rect', p: [0, 0], d: [0.4, 0.4], c: '#0000ff' }]],
  ]);
  try {
    rebuildLiveDecalAtlas(faces, tshirts);
    assert.ok(getLiveDecalAtlasVersion() > v0);
    const atlas = getLiveDecalAtlasPixels();
    assert.ok(atlas !== null);

    // Face 200 -> slot 0 (col 0, row 0), center pixel (64, 64) should be green
    const fIdx = (64 * LIVE_DECAL_ATLAS_W + 64) * 4;
    assert.equal(atlas[fIdx], 0);
    assert.equal(atlas[fIdx + 1], 255);
    assert.equal(atlas[fIdx + 2], 0);
    assert.equal(atlas[fIdx + 3], 255);

    // T-Shirt 200 -> slot 56 (col 8, row 3), center pixel should be blue
    const col = LIVE_DECAL_TSHIRT_OFFSET % 16;
    const row = Math.floor(LIVE_DECAL_TSHIRT_OFFSET / 16);
    const tIdx = ((row * LIVE_DECAL_TILE + 64) * LIVE_DECAL_ATLAS_W + (col * LIVE_DECAL_TILE + 64)) * 4;
    assert.equal(atlas[tIdx], 0);
    assert.equal(atlas[tIdx + 1], 0);
    assert.equal(atlas[tIdx + 2], 255);
    assert.equal(atlas[tIdx + 3], 255);
  } finally {
    rebuildLiveDecalAtlas(new Map(), new Map());
  }
});

test('rasterizeLiveDecal renders arc and triangle cleanly inside bounds', () => {
  const tile = rasterizeLiveDecal(
    [
      { s: 'tri', p: [0, 0.3], p2: [-0.3, -0.2], p3: [0.3, -0.2], c: '#1e6b3a' },
      { s: 'arc', p: [-0.2, 0], c2: [0, -0.15], p2: [0.2, 0], t: 0.04, c: '#ffffff' },
    ],
    LIVE_DECAL_TSHIRT_RANGE,
    LIVE_DECAL_TILE,
  );
  // Center (0, 0) is inside the triangle
  const cIdx = (64 * LIVE_DECAL_TILE + 64) * 4;
  assert.equal(tile[cIdx + 3], 255);
  assert.ok(tile[cIdx + 1] > tile[cIdx], 'expected green triangle pixel at center');
  // Bottom of arc at (0, -0.075): py ≈ (( -0.075 + 0.5 ) / 1.0) * 128 = 54
  const aPy = Math.floor(((-0.075 + LIVE_DECAL_TSHIRT_RANGE) / (2 * LIVE_DECAL_TSHIRT_RANGE)) * LIVE_DECAL_TILE);
  const aIdx = (aPy * LIVE_DECAL_TILE + 64) * 4;
  assert.ok(tile[aIdx] > 200 && tile[aIdx + 1] > 200 && tile[aIdx + 2] > 200, 'expected white arc pixel');
});

test('Block 2: rebuildLiveDecalAtlas frees atlasPixels=null when empty and rasterizes incrementally per slot', () => {
  const faceA: LiveDecalLayer[] = [{ s: 'ellipse', p: [0, 0], d: [0.12, 0.12], c: '#ff0000' }];
  const faceB: LiveDecalLayer[] = [{ s: 'ellipse', p: [0, 0], d: [0.12, 0.12], c: '#00ff00' }];
  const faceA2: LiveDecalLayer[] = [{ s: 'ellipse', p: [0, 0], d: [0.12, 0.12], c: '#0000ff' }];
  try {
    rebuildLiveDecalAtlas(new Map([[200, faceA], [201, faceB]]), new Map());
    const v1 = getLiveDecalAtlasVersion();
    assert.ok(getLiveDecalAtlasPixels() !== null);

    // Identical rebuild must be a no-op (no version bump)
    rebuildLiveDecalAtlas(new Map([[200, faceA], [201, faceB]]), new Map());
    assert.equal(getLiveDecalAtlasVersion(), v1, 'identical rebuild must not bump atlasVersion');

    // Updating slot 0 only preserves slot 1 and bumps version
    rebuildLiveDecalAtlas(new Map([[200, faceA2], [201, faceB]]), new Map());
    const v2 = getLiveDecalAtlasVersion();
    assert.ok(v2 > v1, 'slot update must bump atlasVersion');
    const atlas = getLiveDecalAtlasPixels()!;
    const idx0 = (64 * LIVE_DECAL_ATLAS_W + 64) * 4;
    const idx1 = (64 * LIVE_DECAL_ATLAS_W + LIVE_DECAL_TILE + 64) * 4;
    assert.equal(atlas[idx0 + 2], 255, 'slot 0 updated to blue');
    assert.equal(atlas[idx1 + 1], 255, 'slot 1 preserved as green');

    // Removing slot 1 clears slot 1 while keeping slot 0
    rebuildLiveDecalAtlas(new Map([[200, faceA2]]), new Map());
    assert.equal(atlas[idx0 + 2], 255, 'slot 0 still blue');
    assert.equal(atlas[idx1 + 3], 0, 'removed slot 1 cleared to transparent');

    // Clearing all frees atlasPixels back to null
    rebuildLiveDecalAtlas(new Map(), new Map());
    assert.equal(getLiveDecalAtlasPixels(), null, 'empty atlas must release atlasPixels to null');
  } finally {
    rebuildLiveDecalAtlas(new Map(), new Map());
  }
});

test('Block 2 #19: degenerate triangles in sdTriangle do not fill the tile', () => {
  const cases: { name: string; layer: LiveDecalLayer }[] = [
    { name: 'all vertices coincident', layer: { s: 'tri', p: [0, 0], p2: [0, 0], p3: [0, 0], c: '#ff0000' } },
    { name: 'two vertices coincident', layer: { s: 'tri', p: [-0.2, 0], p2: [-0.2, 0], p3: [0.2, 0], c: '#00ff00' } },
    { name: 'collinear zero-area vertices', layer: { s: 'tri', p: [-0.25, 0], p2: [0, 0], p3: [0.25, 0], c: '#0000ff' } },
  ];
  for (const tc of cases) {
    const tile = rasterizeLiveDecal([tc.layer], LIVE_DECAL_TSHIRT_RANGE, LIVE_DECAL_TILE);
    let nonZeroAlpha = 0;
    for (let i = 3; i < tile.length; i += 4) {
      if (tile[i] > 0) nonZeroAlpha++;
    }
    assert.equal(nonZeroAlpha, 0, `${tc.name} must not fill any pixels (got ${nonZeroAlpha})`);
  }
});

test('Block 2 #1 & #9: QR encoder preserves timing pattern at (8,6)/(6,8) and rejects payloads > 458 bytes', () => {
  // #1: Verify timing pattern modules (8, 6) and (6, 8) and full timing rows/cols across versions
  for (const payload of ['HI', 'Z_TEST_WEBRTC_SDP_INVITE_CODE_12345', 'X'.repeat(200), 'A'.repeat(458)]) {
    const qr = encodeQR(payload);
    assert.equal(qr.modules[6 * qr.size + 8], 1, `timing module (8,6) must be dark for len=${payload.length}`);
    assert.equal(qr.modules[8 * qr.size + 6], 1, `timing module (6,8) must be dark for len=${payload.length}`);
    for (let i = 8; i < qr.size - 8; i++) {
      const expected = i % 2 === 0 ? 1 : 0;
      assert.equal(qr.modules[6 * qr.size + i], expected, `horizontal timing (${i},6) mismatch for len=${payload.length}`);
      assert.equal(qr.modules[i * qr.size + 6], expected, `vertical timing (6,${i}) mismatch for len=${payload.length}`);
    }
  }

  // #9: Exact max capacity (458 bytes) succeeds; >458 bytes throws explicit RangeError
  assert.doesNotThrow(() => encodeQR('A'.repeat(458)));
  assert.throws(
    () => encodeQR('A'.repeat(459)),
    (err: unknown) => err instanceof RangeError && /459 bytes exceeds maximum capacity of 458 bytes/.test(err.message),
    '459-byte ASCII payload must throw RangeError instead of silently truncating'
  );
  // Multi-byte UTF-8: 230 x 'é' = 460 UTF-8 bytes > 458
  assert.throws(
    () => encodeQR('é'.repeat(230)),
    (err: unknown) => err instanceof RangeError && /460 bytes exceeds maximum capacity of 458 bytes/.test(err.message),
    'multi-byte UTF-8 payload exceeding 458 bytes must throw RangeError'
  );
});
