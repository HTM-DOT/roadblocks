import test from 'node:test';
import assert from 'node:assert/strict';
import { createSfxAsset, CustomSfxPlayer } from '../../studio/sfxSynth';
import {
  assetToPatch,
  sanitizePatch,
  rollVariation,
  MAX_PATCH_LAYERS,
  WAVE_SAMPLES,
  type ToneLayer,
} from './patch';
import { schedulePatch, type VoiceResources } from './patchVoice';
import { FakeAudioContext, installFakeAudio, type FakeNode, type FakeParam } from './fakeAudioContext';
import { SoundEngine, MAX_VOICES } from '../audio';
import { TOY_KIT, type ToyKitId } from './toyKit';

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

// --- Task 2: patch scheduler ---

function makeRes(ctx: FakeAudioContext): VoiceResources {
  return {
    noise: ctx.createBuffer(1, 48000, 48000) as unknown as AudioBuffer,
    reverbIn: ctx.createConvolver() as unknown as AudioNode,
    waves: new Map(),
    shapers: new Map(),
  };
}
const asCtx = (c: FakeAudioContext) => c as unknown as BaseAudioContext;
const asNode = (n: unknown) => n as AudioNode;

test('body layer creates one oscillator per partial', () => {
  const ctx = new FakeAudioContext();
  const p = sanitizePatch({ layers: [{ kind: 'body', material: 'plastic', baseFreq: 700, decay: 0.07, gain: 0.2 }] });
  schedulePatch(asCtx(ctx), asNode(ctx.destination), p, 1, {}, makeRes(ctx));
  assert.equal(ctx.counts.createOscillator, 5);
});

test('scatter repeats only the listed layers', () => {
  const ctx = new FakeAudioContext();
  const p = sanitizePatch({
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 220, decay: 0.12, gain: 0.25 },
      { kind: 'body', material: 'plastic', baseFreq: 1100, decay: 0.04, gain: 0.12 },
    ],
    scatter: { layers: [1], count: [5, 5], delay: 0.04, interval: [0.04, 0.04], pitch: [1, 1], gainFalloff: 0 },
  });
  schedulePatch(asCtx(ctx), asNode(ctx.destination), p, 1, {}, makeRes(ctx));
  assert.equal(ctx.counts.createOscillator, 5 + 5 * 5);
});

test('fx wiring adds shaper, delay and reverb send only when enabled', () => {
  const tone = { kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5 };
  const dry = new FakeAudioContext();
  const resDry = makeRes(dry);
  schedulePatch(asCtx(dry), asNode(dry.destination), sanitizePatch({ layers: [tone] }), 1, {}, resDry);
  assert.equal(dry.counts.createWaveShaper || 0, 0);
  assert.equal(dry.counts.createDelay || 0, 0);
  assert.equal(dry.connectedTo(resDry.reverbIn).length, 0);

  const wet = new FakeAudioContext();
  const resWet = makeRes(wet);
  const p = sanitizePatch({ layers: [tone], fx: { saturation: 0.5, chorus: { mix: 0.3 }, reverb: 0.4 } });
  schedulePatch(asCtx(wet), asNode(wet.destination), p, 1, {}, resWet);
  assert.equal(wet.counts.createWaveShaper, 1);
  assert.equal(wet.counts.createDelay, 1);
  assert.equal(wet.connectedTo(resWet.reverbIn).length, 1);
});

test('end covers duration and the voice gain comes from createGain', () => {
  const ctx = new FakeAudioContext();
  const p = sanitizePatch({ duration: 0.3, layers: [{ kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5, env: { attack: 0.01, decay: 0.1, sustain: 0.5, release: 0.2 } }] });
  const { end, voiceGain } = schedulePatch(asCtx(ctx), asNode(ctx.destination), p, 1, {}, makeRes(ctx));
  assert.ok(end >= 1 + 0.3 + 0.2 - 1e-9, `end=${end}`);
  assert.equal((voiceGain as unknown as FakeNode).kind, 'createGain');
});

test('saturation curves cached per 0.1 step', () => {
  const ctx = new FakeAudioContext();
  const res = makeRes(ctx);
  const mk = (s: number) => sanitizePatch({ layers: [{ kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5 }], fx: { saturation: s } });
  schedulePatch(asCtx(ctx), asNode(ctx.destination), mk(0.52), 1, {}, res);
  schedulePatch(asCtx(ctx), asNode(ctx.destination), mk(0.49), 1, {}, res);
  assert.equal(res.shapers.size, 1);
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

// --- Task 3: shared SoundEngine ---

function withEngine(fn: (engine: SoundEngine, contexts: FakeAudioContext[]) => void): void {
  const fake = installFakeAudio();
  try {
    fn(new SoundEngine(), fake.contexts);
  } finally {
    fake.restore();
  }
}
const simplePatch = () => sanitizePatch({ duration: 0.3, layers: [{ kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5 }] });

test('noop before unlock', () => withEngine((engine, contexts) => {
  assert.equal(engine.playPatch(simplePatch()), 0);
  assert.equal(contexts.length, 0);
  engine.setAmbientLayer('wind', 0.3);
  engine.unlock();
  const ctx = contexts[0];
  const ambientBus = engine.getBus('ambient');
  assert.ok(ambientBus);
  assert.ok(ctx.counts.createBufferSource >= 1);
  assert.equal(ctx.connectedTo(ambientBus).length, 1, 'ambient layer feeds the ambient bus');
}));

test('one context, buses through a limiter', () => withEngine((engine, contexts) => {
  engine.unlock();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].counts.createDynamicsCompressor, 1);
  assert.equal(contexts[0].counts.createConvolver, 1);
  for (const b of ['sfx', 'ui', 'music', 'ambient'] as const) assert.ok(engine.getBus(b), b);
}));

test('voice cap steals oldest', () => withEngine((engine, contexts) => {
  engine.unlock();
  const sfx = engine.getBus('sfx');
  for (let i = 0; i < 100; i++) engine.playPatch(simplePatch());
  assert.ok(engine.activeVoiceCount() <= MAX_VOICES);
  const first = contexts[0].connectedTo(sfx)[0];
  const ramps = (first.gain as FakeParam).ramps;
  assert.ok(ramps.some((r) => r === 'lin:0.0001'), `first voice faded out: ${ramps.join(' ')}`);
}));

test('cooldown per key', () => withEngine((engine) => {
  engine.unlock();
  assert.ok(engine.playPatch(simplePatch(), { key: 'clatter', cooldownMs: 50 }) > 0);
  assert.equal(engine.playPatch(simplePatch(), { key: 'clatter', cooldownMs: 50 }), 0);
}));

test('spatial culling', () => withEngine((engine, contexts) => {
  engine.unlock();
  engine.setListener(0, 0, 0, 0);
  const before = contexts[0].counts.createOscillator || 0;
  assert.equal(engine.playPatch(simplePatch(), { x: 500, y: 0, z: 0, maxDist: 100 }), 0);
  assert.equal(contexts[0].counts.createOscillator || 0, before);
}));

test('stopAll keeps context usable', () => withEngine((engine, contexts) => {
  engine.unlock();
  engine.setAmbientLayer('rain', 0.2);
  engine.stopAll();
  assert.equal(contexts[0].closed, false);
  assert.ok(engine.playPatch(simplePatch()) > 0);
}));

test('mute skips scheduling', () => withEngine((engine) => {
  engine.unlock();
  engine.setMuted(true);
  assert.equal(engine.playPatch(simplePatch()), 0);
}));

// --- Task 4: CustomSfxPlayer on the shared engine ---

function waveAsset() {
  const a = createSfxAsset('Blip', 'wave');
  a.noiseMix = 0;
  return a;
}

test('custom player shares the engine context', () => withEngine((engine, contexts) => {
  engine.unlock();
  const player = new CustomSfxPlayer(engine);
  assert.ok(player.playAsset(waveAsset()) > 0);
  assert.equal(contexts.length, 1);
}));

test('wave assets play through assetToPatch', () => withEngine((engine, contexts) => {
  engine.unlock();
  const ctx = contexts[0];
  const osc0 = ctx.counts.createOscillator || 0;
  const src0 = ctx.counts.createBufferSource || 0;
  new CustomSfxPlayer(engine).playAsset(waveAsset());
  assert.equal((ctx.counts.createOscillator || 0) - osc0, 1);
  assert.equal((ctx.counts.createBufferSource || 0) - src0, 0);
}));

test('engine mute silences custom player', () => withEngine((engine) => {
  engine.unlock();
  engine.setMuted(true);
  assert.equal(new CustomSfxPlayer(engine).playAsset(waveAsset()), 0);
}));

// --- Task 5: toy kit ---

const toyIds = Object.keys(TOY_KIT) as ToyKitId[];

test('every toy preset is already sanitized', () => {
  for (const id of toyIds) assert.deepEqual(sanitizePatch(TOY_KIT[id]), TOY_KIT[id], id);
});

test('every toy preset schedules', () => {
  for (const id of toyIds) {
    const ctx = new FakeAudioContext();
    const { end } = schedulePatch(asCtx(ctx), asNode(ctx.destination), TOY_KIT[id], 1, {}, makeRes(ctx));
    assert.ok(end > 1, id);
  }
});

test('frequent sounds are short, quiet and varied', () => {
  for (const id of ['step', 'stepMetal', 'uiClick', 'clatter'] as const) {
    assert.ok(TOY_KIT[id].duration <= 0.12, id);
    assert.ok(TOY_KIT[id].volume <= 0.6, id);
    assert.ok(TOY_KIT[id].variation.pitch >= 0.04, id);
  }
});

test('every built-in sound varies', () => {
  for (const id of toyIds) assert.ok(TOY_KIT[id].variation.pitch > 0 || TOY_KIT[id].scatter, id);
});

test('playPreset routes through the engine', () => withEngine((engine) => {
  engine.unlock();
  assert.ok(engine.playPreset('jump', 0, 0, 0) > 0);
  assert.ok(engine.playPreset('uiClick', undefined, undefined, undefined, { bus: 'ui' }) > 0);
}));
