import test from 'node:test';
import assert from 'node:assert/strict';
import { floodFill, flipH, flipV, shift, quantizeRGBA, TS } from './tshirtTools';
import { BRICK_PALETTE } from '../engine/avatar';

test('floodFill stays inside a closed outline', () => {
  const px = new Array<number>(TS * TS).fill(0);
  for (let i = 2; i < 6; i++) { px[2 * TS + i] = 4; px[5 * TS + i] = 4; px[i * TS + 2] = 4; px[i * TS + 5] = 4; }
  assert.equal(floodFill(px, 3 * TS + 3, 2), true);
  assert.equal(px[3 * TS + 3], 2);
  assert.equal(px[4 * TS + 4], 2);
  assert.equal(px[0], 0, 'outside untouched');
  assert.equal(px[2 * TS + 2], 4, 'outline untouched');
  assert.equal(floodFill(px, 3 * TS + 3, 2), false, 'same color is a no-op');
});

test('flips and wrap shift move pixels to the right cells', () => {
  const px = new Array<number>(TS * TS).fill(0);
  px[0] = 7;
  assert.equal(flipH(px)[TS - 1], 7);
  assert.equal(flipV(px)[(TS - 1) * TS], 7);
  assert.equal(shift(px, -1, 0)[TS - 1], 7, 'wraps left to right edge');
  assert.equal(shift(px, 0, 1)[TS], 7);
  assert.deepEqual(flipH(flipH(px)), px);
});

test('quantizeRGBA picks exact palette colors and keeps transparency', () => {
  const data = new Uint8ClampedArray(TS * TS * 4);
  const red = BRICK_PALETTE[3].rgb.map((v) => Math.round(v * 255));
  data.set([...red, 255], 0);
  data.set([255, 255, 255, 10], 4);
  const out = quantizeRGBA(data);
  assert.equal(out[0], 4);
  assert.equal(out[1], 0);
});
