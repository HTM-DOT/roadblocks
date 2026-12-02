import test from 'node:test';
import assert from 'node:assert/strict';
import { createSfxAsset } from '../../studio/sfxSynth';
import {
  assetToPatch,
  sanitizePatch,
  rollVariation,
  MAX_PATCH_LAYERS,
  WAVE_SAMPLES,
  type ToneLayer,
} from './patch';

// --- Task 1: patch format ---

test('assetToPatch converts a v1 wave asset losslessly', () => {
  const a = createSfxAsset('Coin', 'wave');
  a.noiseMix = 0.3;
  a.filterHz = 4000;
  a.volume = 0.6;
  const p = assetToPatch(a);
  assert.equal(p.v, 2);
  assert.equal(p.duration, a.duration);
  assert.equal(p.lowpass, 4000);
  assert.equal(p.volume, 0.6);
  assert.equal(p.layers.length, 2);
  const tone = p.layers[0] as ToneLayer;
  assert.equal(tone.kind, 'tone');
  assert.deepEqual(tone.wave, a.wave);
  assert.deepEqual(tone.pitchCurve, a.pitchCurve);
  assert.deepEqual(tone.env, a.ampCurve);
  assert.equal(tone.baseFreq, a.baseFreq);
  assert.ok(Math.abs(tone.gain - (1 - 0.3 * 0.85)) < 1e-9); // today's oscGain
  assert.equal(p.layers[1].kind, 'noise');
  assert.ok(Math.abs(p.layers[1].gain - 0.3 * 0.9) < 1e-9); // today's nGain
});

test('assetToPatch omits the noise layer when noiseMix is 0', () => {
  const a = createSfxAsset('Pure', 'wave');
  a.noiseMix = 0;
  assert.equal(assetToPatch(a).layers.length, 1);
});

test('sanitizePatch repairs garbage', () => {
  const p = sanitizePatch({
    duration: NaN,
    volume: 9,
    layers: [
      { kind: 'tone', wave: [1, 2], baseFreq: -5, gain: 'x', env: [] },
      { kind: 'laser' }, {}, {}, {}, {},
    ],
  });
  assert.equal(p.v, 2);
  assert.ok(p.duration > 0 && p.duration <= 5);
  assert.equal(p.volume, 1);
  assert.ok(p.layers.length >= 1 && p.layers.length <= MAX_PATCH_LAYERS);
  const t = p.layers[0] as ToneLayer;
  assert.ok(t.baseFreq >= 20);
  assert.ok(!Array.isArray(t.wave) || t.wave.length === WAVE_SAMPLES);
  assert.deepEqual(sanitizePatch(p), p, 'sanitize is idempotent');
  assert.equal(sanitizePatch(null).layers.length, 1, 'null yields a default audible patch');
});

test('rollVariation stays in range and reuses the out object', () => {
  const p = sanitizePatch({ variation: { pitch: 0.1, gain: 0.2, time: 0.01 } });
  const out = { pitchMul: 0, gainMul: 0, timeOffset: 0 };
  for (const r of [0, 0.5, 0.999]) {
    const res = rollVariation(p, () => r, out);
    assert.equal(res, out);
    assert.ok(out.pitchMul >= 0.9 && out.pitchMul <= 1.1);
    assert.ok(out.gainMul >= 0.8 && out.gainMul <= 1.0);
    assert.ok(out.timeOffset >= 0 && out.timeOffset <= 0.01);
  }
});
