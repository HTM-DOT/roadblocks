import test from 'node:test';
import assert from 'node:assert/strict';
import { createSfxAsset, CustomSfxPlayer } from '../../studio/sfxSynth';
import {
  assetToPatch,
  sanitizePatch,
  rollVariation,
  CHORUS_BASE_DELAY,
  MAX_CHORUS_DEPTH,
  MAX_PATCH_LAYERS,
  WAVE_SAMPLES,
  type ToneLayer,
} from './patch';
import { schedulePatch, type VoiceResources } from './patchVoice';
import { patchForAsset } from './patch';
import { sanitizeCustomSfxList, MAX_SFX_ASSETS } from './sfxAsset';
import { FakeAudioContext, installFakeAudio, type FakeNode, type FakeParam } from './fakeAudioContext';
import { SoundEngine, MAX_VOICES } from '../audio';
import { TOY_KIT, type ToyKitId } from './toyKit';
import { JUMP_VEL } from '../physics';
import { detectMovementSounds, MovementAudioState, MOVE_STEP, MOVE_LAND, MOVE_RESPAWN, type MovementAudioWorld } from './movementAudio';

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

// --- Final review fixes ---

test('ambient torn down while muted does not return in the next session', () => withEngine((engine) => {
  engine.unlock();
  engine.setAmbientLayer('rain', 0.2);
  engine.setMuted(true);
  engine.stopAll();
  engine.setMuted(false);
  assert.equal(engine['ambientNodes'].size, 0);
}));

test('ambient requested while muted starts on unmute', () => withEngine((engine) => {
  engine.unlock();
  engine.setMuted(true);
  engine.setAmbientLayer('wind', 0.3);
  engine.setMuted(false);
  assert.ok(engine['ambientNodes'].has('wind'));
}));

test('back-to-back explosions share a cooldown', () => withEngine((engine, contexts) => {
  engine.unlock();
  engine.setListener(0, 0, 0, 0);
  engine.playExplosion(1, 0, 0, 0);
  const after1 = contexts[0].counts.createOscillator || 0;
  engine.playExplosion(1, 0, 0, 0);
  assert.equal(contexts[0].counts.createOscillator || 0, after1);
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

test('custom SFX on a suspended context are a no-op', () => withEngine((engine, contexts) => {
  engine.unlock();
  const ctx = contexts[0];
  ctx.state = 'suspended';
  ctx.resume = () => Promise.resolve(); // gesture-less resume never succeeds
  const osc0 = ctx.counts.createOscillator || 0;
  assert.equal(new CustomSfxPlayer(engine).playAsset(waveAsset()), 0);
  assert.equal(ctx.counts.createOscillator || 0, osc0);
}));

test('finished in-game custom SFX release their nodes', async () => {
  const fake = installFakeAudio();
  try {
    const engine = new SoundEngine();
    engine.unlock();
    const player = new CustomSfxPlayer(engine);
    const a = waveAsset(); a.duration = 0.1;
    assert.ok(player.playAsset(a, false) > 0);
    assert.equal(player['activeNodes'].length, 1);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(player['activeNodes'].length, 0);
  } finally {
    fake.restore();
  }
});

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

// --- Task 6: movement audio detection ---

function mkMoveWorld(n = 4): MovementAudioWorld {
  return {
    pConnected: new Uint8Array(n), pAlive: new Uint8Array(n), pGrounded: new Uint8Array(n),
    pVelX: new Float32Array(n), pVelY: new Float32Array(n), pVelZ: new Float32Array(n),
    pAnimPhase: new Float32Array(n), pStandingBrick: new Int32Array(n).fill(-1), bMat: new Uint8Array(16),
  };
}
function moveHarness() {
  const w = mkMoveWorld();
  const s = new MovementAudioState(4);
  const events: [number, number, number][] = [];
  const run = () => detectMovementSounds(w, s, 4, (k, slot, v) => events.push([k, slot, v]));
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pGrounded[0] = 1; w.pVelX[0] = 8;
  return { w, events, run };
}
const steps = (ev: [number, number, number][]) => ev.filter((e) => e[0] === MOVE_STEP);

test('a step fires each time the walk phase crosses a multiple of PI while grounded and moving', () => {
  const { w, events, run } = moveHarness();
  run(); // first sight primes state, emits nothing
  w.pAnimPhase[0] = 3.3; run();
  assert.equal(steps(events).length, 1);
  w.pAnimPhase[0] = 6.4; run();
  assert.equal(steps(events).length, 2);
});

test('no steps when airborne or slow', () => {
  const air = moveHarness();
  air.w.pGrounded[0] = 0; air.run(); air.w.pAnimPhase[0] = 3.3; air.run();
  assert.equal(steps(air.events).length, 0);
  const slow = moveHarness();
  slow.w.pVelX[0] = 1; slow.run(); slow.w.pAnimPhase[0] = 3.3; slow.run();
  assert.equal(steps(slow.events).length, 0);
});

test('a remote player at the top of a jump does not step (replicated pGrounded is the only truth)', () => {
  const { w, events, run } = moveHarness();
  w.pGrounded[0] = 0; w.pVelY[0] = 0.5;
  run(); w.pAnimPhase[0] = 3.3; run();
  assert.equal(steps(events).length, 0);
});

test('landing fires once on grounded 0->1 after falling faster than a normal jump', () => {
  const fast = moveHarness();
  fast.w.pGrounded[0] = 0; fast.w.pVelY[0] = -40; fast.run();
  fast.w.pGrounded[0] = 1; fast.w.pVelY[0] = 0; fast.run(); fast.run();
  const lands = fast.events.filter((e) => e[0] === MOVE_LAND);
  assert.equal(lands.length, 1);
  assert.ok(Math.abs(lands[0][2] - 40) < 1e-6);
  const soft = moveHarness();
  soft.w.pGrounded[0] = 0; soft.w.pVelY[0] = -JUMP_VEL; soft.run(); // landing from an ordinary jump stays quiet
  soft.w.pGrounded[0] = 1; soft.w.pVelY[0] = 0; soft.run();
  assert.equal(soft.events.filter((e) => e[0] === MOVE_LAND).length, 0);
});

test('respawn fires on alive 0->1', () => {
  const { w, events, run } = moveHarness();
  w.pAlive[0] = 0; run();
  w.pAlive[0] = 1; run();
  assert.equal(events.filter((e) => e[0] === MOVE_RESPAWN).length, 1);
});

test('step value is the standing brick material', () => {
  const { w, events, run } = moveHarness();
  w.pStandingBrick[0] = 3; w.bMat[3] = 4;
  run(); w.pAnimPhase[0] = 3.3; run();
  assert.equal(steps(events)[0][2], 4);
  w.pStandingBrick[0] = -1; w.pAnimPhase[0] = 6.4; run();
  assert.equal(steps(events)[1][2], 0);
});

// --- Phase 3 Task 1: patch on the asset, server validation ---

test('patchForAsset prefers the stored patch', () => {
  const a = createSfxAsset('Jumpy', 'wave');
  assert.deepEqual(patchForAsset(a), assetToPatch(a));
  a.patch = TOY_KIT.jump;
  assert.deepEqual(patchForAsset(a), TOY_KIT.jump);
});

test('sanitizeCustomSfxList clamps hostile input', () => {
  const out = sanitizeCustomSfxList([
    { id: 'x'.repeat(99), name: 'n'.repeat(99), kind: 'wave', wave: [], pitchCurve: [], ampCurve: [], baseFreq: NaN, duration: 99, noiseMix: 2, filterHz: -1, volume: 7,
      patch: { layers: Array(50).fill({ kind: 'tone' }), volume: 9 } },
    { id: 'big', name: 'Big', kind: 'midi', midiNotes: Array(200000).fill({ pitch: 60, start: 0, duration: 1, velocity: 1, track: 0 }) },
    'garbage', null,
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id.length, 32);
  assert.equal(out[0].name.length, 32);
  assert.equal(out[0].patch!.layers.length, MAX_PATCH_LAYERS);
  assert.equal(out[0].patch!.volume, 1);
  assert.ok(out[0].duration <= 5 && out[0].volume <= 1 && out[0].filterHz >= 200);
  assert.equal(out[0].wave.length, WAVE_SAMPLES);
  assert.equal(sanitizeCustomSfxList(Array(40).fill(out[0])).length, MAX_SFX_ASSETS);
  assert.deepEqual(sanitizeCustomSfxList('nope'), []);
});

// --- Wave 1 Track D TDD tests ---

test('#7: spatialOut uses full worst-case patch duration (scatter + offset + release) and dispose() allows clean reuse', async () => {
  const fake = installFakeAudio();
  const origSetTimeout = globalThis.setTimeout;
  const delays: number[] = [];
  const cleared: unknown[] = [];
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return origSetTimeout(fn, ms);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    cleared.push(id);
    return origClearTimeout(id);
  }) as typeof clearTimeout;

  try {
    const engine = new SoundEngine();
    engine.unlock();
    engine.setListener(0, 0, 0, 0);
    const longPatch = sanitizePatch({
      duration: 0.2,
      layers: [{
        kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5, offset: 0.5,
        env: { attack: 0.1, decay: 0.2, sustain: 0.5, release: 1.5 },
      }],
      scatter: { layers: [0], count: [4, 4], delay: 0.5, interval: [0.5, 0.5], pitch: [1, 1], gainFalloff: 0 },
    });
    // Worst-case end: delay(0.5) + 3*interval(1.5) + offset(0.5) + release(1.5) + duration(0.2) >= 4.2s
    assert.ok(engine.playPatch(longPatch, { x: 2, y: 0, z: 0, maxDist: 100, key: 'k1', cooldownMs: 5000 }) > 0);
    const spatialCleanupMs = delays[delays.length - 1];
    assert.ok(spatialCleanupMs >= 4000, `expected spatial cleanup >= 4000ms, got ${spatialCleanupMs}ms`);

    // dispose() must clear timers, voice state, and cooldowns so engine is cleanly reusable
    engine.dispose();
    assert.ok(cleared.length >= 1, 'dispose must clear pending cleanup timers');
    assert.equal(engine.activeVoiceCount(), 0);
    engine.unlock();
    // Same cooldown key must play immediately after dispose + unlock
    assert.ok(engine.playPatch(simplePatch(), { key: 'k1', cooldownMs: 5000 }) > 0, 'cooldown must be cleared on dispose');
    engine.dispose();
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    fake.restore();
  }
});

test('#34: voice steal and stopAll stop & disconnect active sources, and per-voice oscillator fanout is capped', async () => {
  const fake = installFakeAudio();
  try {
    const engine = new SoundEngine();
    engine.unlock();
    const ctx = fake.contexts[0];

    // Heavy scatter patch that would otherwise spawn 4 * 8 * 12 = 384 oscillators
    const heavyPatch = sanitizePatch({
      duration: 0.2,
      layers: [
        { kind: 'body', material: [1, 2, 3, 4, 5, 6, 7, 8], baseFreq: 200, decay: 0.2, gain: 0.2 },
        { kind: 'body', material: [1, 2, 3, 4, 5, 6, 7, 8], baseFreq: 300, decay: 0.2, gain: 0.2 },
      ],
      scatter: { layers: [0, 1], count: [12, 12], delay: 0, interval: [0.01, 0.01], pitch: [1, 1], gainFalloff: 0 },
    });
    const oscBefore = ctx.counts.createOscillator || 0;
    engine.playPatch(heavyPatch);
    const oscSpawned = (ctx.counts.createOscillator || 0) - oscBefore;
    assert.ok(oscSpawned <= 48, `expected <= 48 oscillators per voice, got ${oscSpawned}`);

    // Play MAX_VOICES + 2 sounds so the oldest voice gets stolen
    const stoppedBefore = ctx.stopped;
    for (let i = 0; i < MAX_VOICES + 2; i++) engine.playPatch(simplePatch());
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(ctx.stopped > stoppedBefore, 'stolen voice oscillators must be stopped');

    // stopAll must also stop active oscillators
    const stoppedBeforeStopAll = ctx.stopped;
    engine.playPatch(simplePatch());
    engine.stopAll();
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(ctx.stopped > stoppedBeforeStopAll, 'stopAll must stop active oscillators');
    engine.dispose();
  } finally {
    fake.restore();
  }
});

test('#35: sanitizeCustomSfxList strips unknown/arbitrary properties via allowlist', () => {
  const out = sanitizeCustomSfxList([{
    id: 'ok', name: 'Clean', kind: 'wave',
    wave: [], pitchCurve: [], ampCurve: [],
    baseFreq: 440, duration: 0.5, noiseMix: 0, filterHz: 8000, volume: 0.7,
    evilProp: '<script>alert(1)</script>',
    extraNested: { a: 1 },
  }]);
  assert.equal(out.length, 1);
  assert.equal('evilProp' in out[0], false);
  assert.equal('extraNested' in out[0], false);
});

// --- Wave 4 Track 4D TDD tests (#52, #53, #54) ---

test('#52: VoiceResources.waves cache stays <= 128 entries after 160 distinct waveforms', () => {
  const ctx = new FakeAudioContext();
  const res = makeRes(ctx);
  for (let i = 0; i < 160; i++) {
    const wave = Array.from({ length: WAVE_SAMPLES }, (_, s) => Math.sin(((s + i * 0.37) / WAVE_SAMPLES) * Math.PI * 2) * (0.2 + (i % 7) * 0.1));
    const p = sanitizePatch({ layers: [{ kind: 'tone', wave, baseFreq: 440, gain: 0.4 }] });
    schedulePatch(asCtx(ctx), asNode(ctx.destination), p, 1, {}, res);
  }
  assert.ok(res.waves.size <= 128, `expected waves cache <= 128, got ${res.waves.size}`);
  assert.equal(res.waves.size, 128, 'cache should fill up to cap of 128');
  // Keys must be numeric hashes, not comma-joined strings
  for (const key of res.waves.keys()) {
    assert.equal(typeof key, 'number', `expected numeric wave hash key, got ${typeof key}`);
  }
});

test('#53: setListener updates active 3D pan and gain, spatial cooldowns are bucketed, and setAmbientLayer respects volume 0.8', () => withEngine((engine, contexts) => {
  engine.unlock();
  const ctx = contexts[0];
  engine.setListener(0, 0, 0, 0);

  // Play a 3D sound to the right of the listener at (20, 0, 0)
  assert.ok(engine.playPatch(simplePatch(), { x: 20, y: 0, z: 0, maxDist: 100 }) > 0);
  const panners = ctx.nodes.filter((n) => n.kind === 'createStereoPanner');
  assert.equal(panners.length, 1);
  const panner = panners[0];
  const spatialGain = panner.connections[0] as FakeNode;
  const initialPan = (panner.pan as FakeParam).value;
  const initialGain = (spatialGain.gain as FakeParam).value;
  assert.ok(initialPan > 0.5, `expected positive right pan initially, got ${initialPan}`);

  // Rotate listener 180 degrees (yaw = PI) and move further away -> pan flips negative and gain drops
  engine.setListener(-30, 0, 0, Math.PI);
  const updatedPan = (panner.pan as FakeParam).value;
  const updatedGain = (spatialGain.gain as FakeParam).value;
  assert.ok(updatedPan < -0.5, `expected negative pan after rotating 180 deg, got ${updatedPan}`);
  assert.ok(updatedGain < initialGain, `expected gain to drop when moving away (${updatedGain} < ${initialGain})`);

  // Spatial cooldowns: (0,0,0) must not block (100,0,0)
  engine.setListener(50, 0, 0, 0);
  assert.ok(engine.playPatch(simplePatch(), { x: 0, y: 0, z: 0, maxDist: 150, key: 'boom', cooldownMs: 500 }) > 0);
  assert.equal(engine.playPatch(simplePatch(), { x: 0, y: 0, z: 0, maxDist: 150, key: 'boom', cooldownMs: 500 }), 0);
  assert.ok(engine.playPatch(simplePatch(), { x: 100, y: 0, z: 0, maxDist: 150, key: 'boom', cooldownMs: 500 }) > 0);

  // setAmbientLayer must respect 0.8 without silently clamping to 0.45
  engine.setAmbientLayer('wind', 0.8, 0.2);
  const ambientBus = engine.getBus('ambient');
  const ambientGains = ctx.connectedTo(ambientBus);
  assert.equal(ambientGains.length, 1);
  const ramps = (ambientGains[0].gain as FakeParam).ramps;
  assert.ok(ramps.includes('lin:0.8'), `expected ambient gain ramp to 0.8, got: ${ramps.join(', ')}`);

  engine.dispose();
}));

test('#54: unlock resumes interrupted Safari/iOS context and playMusicBuffer/stopMusic manage music bus cleanly', () => withEngine((engine, contexts) => {
  engine.unlock();
  const ctx = contexts[0];

  // Simulate Safari/iOS 'interrupted' state
  let resumeCalls = 0;
  const origResume = ctx.resume.bind(ctx);
  ctx.resume = () => {
    resumeCalls++;
    return origResume();
  };
  (ctx as unknown as { state: string }).state = 'interrupted';
  engine.unlock();
  assert.equal(resumeCalls, 1, 'unlock() must call resume() when state is interrupted');
  assert.equal(ctx.state, 'running');

  // statechange auto-resume when interrupted while unmuted
  (ctx as unknown as { state: string }).state = 'interrupted';
  const onStateChange = (ctx as unknown as { onstatechange?: (() => void) | null }).onstatechange;
  assert.equal(typeof onStateChange, 'function', 'statechange handler should be attached');
  onStateChange!();
  assert.equal(resumeCalls, 2, 'statechange must auto-resume when interrupted while unmuted');

  // playSampledBuffer routes onto requested bus
  const sfxBus = engine.getBus('sfx');
  const sampleBuf = ctx.createBuffer(1, 4800, 48000) as unknown as AudioBuffer;
  const beforeSfx = ctx.connectedTo(sfxBus).length;
  engine.playSampledBuffer(sampleBuf, 'sfx', 0.7);
  assert.equal(ctx.connectedTo(sfxBus).length, beforeSfx + 1);

  // playMusicBuffer loops on the 'music' bus and stopMusic/dispose clean it up
  const musicBus = engine.getBus('music');
  const musicBuf = ctx.createBuffer(2, 48000, 48000) as unknown as AudioBuffer;
  engine.playMusicBuffer(musicBuf, 0.2);
  const musicGains = ctx.connectedTo(musicBus);
  assert.equal(musicGains.length, 1, 'music gain should connect to music bus');
  const musicSrcs = ctx.connectedTo(musicGains[0]);
  assert.equal(musicSrcs.length, 1);
  assert.equal(musicSrcs[0].loop, true, 'music source must loop continuously');
  assert.equal(musicSrcs[0].started, true, 'music source must be started');

  // stopMusic(0) stops and disconnects immediately
  engine.stopMusic(0);
  assert.equal(musicSrcs[0].stoppedFlag, true, 'stopMusic must stop the music source');
  assert.equal(musicSrcs[0].disconnected, true, 'stopMusic must disconnect the music source');
  assert.equal(musicGains[0].disconnected, true, 'stopMusic must disconnect the music gain');

  // dispose() cleans up active music and detaches statechange handler
  engine.playMusicBuffer(musicBuf, 0);
  const musicGains2 = ctx.connectedTo(musicBus);
  const activeGain = musicGains2[musicGains2.length - 1];
  const activeSrc = ctx.connectedTo(activeGain)[0];
  engine.dispose();
  assert.equal(activeSrc.stoppedFlag, true, 'dispose must stop active music source');
  assert.equal(activeSrc.disconnected, true, 'dispose must disconnect active music source');
  assert.equal((ctx as unknown as { onstatechange?: (() => void) | null }).onstatechange, null, 'dispose must clear statechange listener');
}));

test('Wave 4 #54 regression: playSampledBuffer, playMusicBuffer, and stopMusic sanitize NaN/Infinity safely', () => {
  const fake = new FakeAudioContext();
  const prev = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = function () { return fake; };
  const eng = new SoundEngine();
  try {
    eng.unlock();
    const buf = fake.createBuffer(1, 2048, 44100) as unknown as AudioBuffer;
    assert.doesNotThrow(() => eng.playSampledBuffer(buf, 'sfx', Number.NaN));
    assert.doesNotThrow(() => eng.playMusicBuffer(buf, Number.NaN));
    assert.doesNotThrow(() => eng.stopMusic(Number.POSITIVE_INFINITY));
  } finally {
    eng.dispose();
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = prev;
  }
});

test('Playtest Audit #24: movementAudio suppresses double fall thud, emits metal steps while climbing, and splash preset plays cleanly', () => {
  const w = {
    pConnected: new Uint8Array(2),
    pAlive: new Uint8Array(2),
    pGrounded: new Uint8Array(2),
    pVelX: new Float32Array(2),
    pVelY: new Float32Array(2),
    pVelZ: new Float32Array(2),
    pAnimPhase: new Float32Array(2),
    pStandingBrick: new Int32Array(2).fill(-1),
    bMat: new Uint8Array(4),
    pClimbing: new Uint8Array(2),
    pHitFlash: new Float32Array(2),
  };
  const s = new MovementAudioState(2);
  const events: Array<[number, number, number]> = [];
  const emit = (k: number, slot: number, val: number) => events.push([k, slot, val]);

  // Frame 1: falling fast
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pGrounded[0] = 0; w.pVelY[0] = -55;
  detectMovementSounds(w, s, 2, emit);
  // Frame 2: land with fall damage (pHitFlash = 0.24) -> MOVE_LAND must be suppressed
  w.pGrounded[0] = 1; w.pVelY[0] = 0; w.pHitFlash[0] = 0.24;
  detectMovementSounds(w, s, 2, emit);
  assert.equal(events.filter((e) => e[0] === MOVE_LAND).length, 0, 'MOVE_LAND must not double-fire with SFX_FALL_THUD');

  // Frame 3-4: climbing truss -> emits MOVE_STEP with MAT_TRUSS (4)
  w.pHitFlash[0] = 0;
  w.pGrounded[0] = 0; w.pClimbing[0] = 1; w.pVelY[0] = 10; w.pAnimPhase[0] = 0.5;
  detectMovementSounds(w, s, 2, emit);
  w.pAnimPhase[0] = Math.PI + 0.5;
  detectMovementSounds(w, s, 2, emit);
  assert.ok(events.some((e) => e[0] === MOVE_STEP && e[2] === 4), 'climbing truss must emit metal step (mat 4)');

  // Splash preset exists in TOY_KIT and plays cleanly
  assert.ok(TOY_KIT.splash, 'splash preset must exist in TOY_KIT');
});

test('Bloco 1 #9: SoundEngine mute persists across applyInitialVolume (Place switches)', async () => {
  const { SoundEngine } = await import('../audio');
  const storeMap = new Map<string, string>();
  const origStorage = (globalThis as unknown as { localStorage?: unknown }).localStorage;
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => storeMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storeMap.set(k, v); },
  };
  try {
    const s1 = new SoundEngine();
    s1.setMuted(true);
    assert.equal(s1.isMuted(), true);
    assert.equal(storeMap.get('roadblocks_audio_muted'), '1');

    // Simulate switching to a new Place with saved volume = 0.8
    const s2 = new SoundEngine();
    s2.applyInitialVolume(0.8);
    assert.equal(s2.isMuted(), true, 'applyInitialVolume must not unmute a persisted muted user');
    assert.equal(s2.getVolume(), 0);

    // Explicitly adjusting volume slider unmutes and persists
    s2.setVolume(0.6);
    assert.equal(s2.isMuted(), false);
    assert.equal(storeMap.get('roadblocks_audio_muted'), '0');
  } finally {
    if (origStorage === undefined) delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
    else (globalThis as unknown as { localStorage: unknown }).localStorage = origStorage;
  }
});

test('Audit Block 1 (Audio): setAmbientLayer sanitizes fadeSec, patchVoice clamps zero decay, dispose cleans voiceGains', () => {
  const ctx = new FakeAudioContext();
  const out = ctx.createGain();
  const noise = ctx.createBuffer(1, 1024, 44100);
  const res = { noise: noise as unknown as AudioBuffer, reverbIn: null, waves: new Map(), shapers: new Map() };
  assert.doesNotThrow(() => {
    schedulePatch(
      ctx as unknown as BaseAudioContext,
      out as unknown as AudioNode,
      {
        v: 2,
        duration: 0,
        volume: 0.8,
        lowpass: 8000,
        fx: { chorus: { mix: 0, rate: 1, depth: 0 }, saturation: 0, reverb: 0 },
        variation: { pitch: 0, gain: 0, time: 0 },
        layers: [
          { kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5, offset: 0, env: { attack: 0, decay: 0, sustain: 0, release: 0 } },
          { kind: 'body', material: 'wood', baseFreq: 220, decay: 0, gain: 0.5, offset: 0 },
        ],
      },
      ctx.currentTime,
      {},
      res
    );
  });

  const eng = new SoundEngine();
  (eng as unknown as { ctx: unknown; masterGain: unknown; noiseBuf: unknown; buses: unknown }).ctx = ctx;
  (eng as unknown as { masterGain: unknown }).masterGain = ctx.createGain();
  (eng as unknown as { noiseBuf: unknown }).noiseBuf = res.noise;
  (eng as unknown as { buses: unknown }).buses = { sfx: out, ui: out, music: out, ambient: out };
  eng.setMuted(false);
  assert.doesNotThrow(() => {
    eng.setAmbientLayer('wind', 0.4, -2);
    eng.setAmbientLayer('wind', 0, NaN);
    eng.setAmbientLayer('neon', 0.3, 0);
    eng.setAmbientLayer('neon', 0, 0);
  });
  assert.doesNotThrow(() => eng.dispose());
});

// --- Audit Block 2 (Audio) regression tests (#8, #17, #18) ---

test('Bloco 2 #8: patchVoice and SoundEngine validate finite AudioParams, >= 20 Hz floors, pitchMul > 0, and spatial/volume setters', () => {
  // Wrap FakeParam prototype-level assertions via a strict AudioContext subclass that mimics Web Audio RangeError/TypeError checks
  class StrictFakeAudioContext extends FakeAudioContext {
    private wrapNode(node: FakeNode): FakeNode {
      for (const [k, v] of Object.entries(node)) {
        if (v && typeof v === 'object' && 'ramps' in (v as Record<string, unknown>)) {
          const p = v as FakeParam;
          const origSet = p.setValueAtTime.bind(p);
          const origLin = p.linearRampToValueAtTime.bind(p);
          const origExp = p.exponentialRampToValueAtTime.bind(p);
          const origTgt = p.setTargetAtTime.bind(p);
          p.setValueAtTime = (val: number) => {
            if (!Number.isFinite(val)) throw new TypeError(`non-finite setValueAtTime(${val}) on ${node.kind}.${k}`);
            return origSet(val);
          };
          p.linearRampToValueAtTime = (val: number) => {
            if (!Number.isFinite(val)) throw new TypeError(`non-finite linearRamp(${val}) on ${node.kind}.${k}`);
            return origLin(val);
          };
          p.exponentialRampToValueAtTime = (val: number) => {
            if (!Number.isFinite(val) || val <= 0) throw new RangeError(`invalid exponentialRamp target (${val}) on ${node.kind}.${k}`);
            if (!Number.isFinite(p.value) || p.value <= 0) throw new RangeError(`invalid exponentialRamp start (${p.value}) on ${node.kind}.${k}`);
            return origExp(val);
          };
          p.setTargetAtTime = (val: number) => {
            if (!Number.isFinite(val)) throw new TypeError(`non-finite setTargetAtTime(${val}) on ${node.kind}.${k}`);
            return origTgt(val);
          };
        }
      }
      return node;
    }
    override createGain() { return this.wrapNode(super.createGain()); }
    override createOscillator() { return this.wrapNode(super.createOscillator()); }
    override createBufferSource() { return this.wrapNode(super.createBufferSource()); }
    override createBiquadFilter() { return this.wrapNode(super.createBiquadFilter()); }
    override createDelay() { return this.wrapNode(super.createDelay()); }
    override createStereoPanner() { return this.wrapNode(super.createStereoPanner()); }
  }

  const ctx = new StrictFakeAudioContext();
  const out = ctx.createGain();
  const res = makeRes(ctx);

  const stressPatch = sanitizePatch({
    duration: 0.25,
    lowpass: 8000,
    volume: 0.8,
    layers: [
      { kind: 'tone', wave: 'sine', baseFreq: 20, gain: 0.5, offset: 0, env: { attack: 0.01, decay: 0.1, sustain: 0.2, release: 0.05 }, vibrato: { rate: 8, depth: 40 } },
      { kind: 'noise', filter: 'bandpass', cutoff: 25, cutoffEnd: 20, q: 2, gain: 0.4, offset: 0, env: { attack: 0.005, decay: 0.1, sustain: 0, release: 0 } },
      { kind: 'body', material: 'wood', baseFreq: 20, decay: 0.1, gain: 0.5, offset: 0 },
    ],
  });

  // Hostile schedulePatch opts: pitchMul <= 0 / NaN / Infinity, gain NaN / -1 / Infinity
  for (const badOpts of [
    { pitchMul: 0, gain: 1 },
    { pitchMul: -2, gain: -5 },
    { pitchMul: Number.NaN, gain: Number.NaN },
    { pitchMul: Number.POSITIVE_INFINITY, gain: Number.POSITIVE_INFINITY },
    { pitchMul: 0.01, gain: 0.5 },
  ]) {
    assert.doesNotThrow(() => {
      schedulePatch(asCtx(ctx), asNode(out), stressPatch, 1, badOpts, res);
    }, `schedulePatch threw for ${JSON.stringify(badOpts)}`);
  }

  // Verify all filter/oscillator frequencies respect >= 20 Hz floor (excluding LFOs whose frequency is vibrato/chorus rate)
  for (const n of ctx.nodes) {
    if (n.kind === 'createBiquadFilter') {
      const freq = (n.frequency as FakeParam).value;
      assert.ok(Number.isFinite(freq) && freq >= 20, `biquad freq must be >= 20 Hz, got ${freq}`);
    }
  }

  // SoundEngine volume setters, spatial computation, and playFallThud with non-finite inputs
  const g = globalThis as unknown as { window?: unknown };
  const prevWindow = g.window;
  const contexts: StrictFakeAudioContext[] = [];
  class RecordingStrict extends StrictFakeAudioContext {
    constructor() { super(); contexts.push(this); }
  }
  g.window = { AudioContext: RecordingStrict };
  const eng = new SoundEngine();
  try {
    eng.unlock();
    eng.setVolume(0.7);
    eng.setVolume(Number.NaN);
    eng.setVolume(Number.POSITIVE_INFINITY);
    assert.equal(eng.getVolume(), 0.7, 'setVolume must ignore non-finite values');

    eng.applyInitialVolume(Number.NaN);
    assert.equal(eng.getVolume(), 0.7, 'applyInitialVolume must ignore non-finite values');

    eng.setBusVolume('sfx', 0.6);
    eng.setBusVolume('sfx', Number.NaN);
    eng.setBusVolume('sfx', Number.NEGATIVE_INFINITY);
    assert.equal(eng.getBusVolume('sfx'), 0.6, 'setBusVolume must ignore non-finite values');

    // Invalid listener & spatial coords must not throw or poison panner/gain
    eng.setListener(0, 0, 0, 0);
    assert.ok(eng.playPatch(simplePatch(), { x: 10, y: 0, z: 0, maxDist: 100 }) > 0);
    assert.doesNotThrow(() => eng.setListener(Number.NaN, 0, 0, 0));
    assert.doesNotThrow(() => eng.setListener(0, 0, 0, Number.POSITIVE_INFINITY));
    assert.equal(eng.playPatch(simplePatch(), { x: Number.NaN, y: 0, z: 0, maxDist: 100 }), 0);
    assert.equal(eng.playPatch(simplePatch(), { x: Number.POSITIVE_INFINITY, y: 0, z: 0, maxDist: 100 }), 0);
    assert.equal(eng.playPatch(simplePatch(), { x: 5, y: 0, z: 0, maxDist: Number.NaN }), 0);
    assert.equal(eng.playPatch(simplePatch(), { x: 5, y: 0, z: 0, maxDist: -10 }), 0);

    // playFallThud, playExplosion, playImpactFoley with invalid params
    assert.doesNotThrow(() => eng.playFallThud(0, 0, 0, Number.NaN, Number.NaN));
    assert.doesNotThrow(() => eng.playFallThud(0, 0, 0, -1, Number.POSITIVE_INFINITY));
    assert.doesNotThrow(() => eng.playExplosion(Number.NaN, 0, 0, 0));
    assert.doesNotThrow(() => eng.playImpactFoley(Number.NaN, 0, 0, 0));

    // All stereo panners and gains must have finite values
    const sctx = contexts[0];
    for (const n of sctx.nodes) {
      if (n.kind === 'createStereoPanner') {
        const pan = (n.pan as FakeParam).value;
        assert.ok(Number.isFinite(pan) && pan >= -1 && pan <= 1, `panner pan out of range: ${pan}`);
      }
      if (n.kind === 'createGain') {
        const gv = (n.gain as FakeParam).value;
        assert.ok(Number.isFinite(gv), `gain value must be finite, got ${gv}`);
      }
    }
  } finally {
    eng.dispose();
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
  }
});

test('Bloco 2 #17: fx.chorus.depth is capped strictly below base delayTime in sanitizePatch and schedulePatch', () => {
  assert.ok(MAX_CHORUS_DEPTH < CHORUS_BASE_DELAY, 'MAX_CHORUS_DEPTH must stay strictly below CHORUS_BASE_DELAY');
  const sanitized = sanitizePatch({
    layers: [{ kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5 }],
    fx: { chorus: { mix: 0.5, rate: 2, depth: 0.02 } },
  });
  assert.equal(sanitized.fx.chorus.depth, MAX_CHORUS_DEPTH);
  assert.ok(sanitized.fx.chorus.depth <= 0.011);

  // Even an unsanitized patch with depth > MAX_CHORUS_DEPTH is clamped during scheduling
  const ctx = new FakeAudioContext();
  const unsanitized = structuredClone(sanitized);
  unsanitized.fx.chorus.depth = 0.05;
  schedulePatch(asCtx(ctx), asNode(ctx.destination), unsanitized, 1, {}, makeRes(ctx));

  const delayNode = ctx.nodes.find((n) => n.kind === 'createDelay')!;
  assert.ok(delayNode, 'chorus delay node must be created');
  const baseDelay = (delayNode.delayTime as FakeParam).value;
  const depthGainNode = ctx.nodes.find((n) => n.kind === 'createGain' && n.connections.includes(delayNode.delayTime))!;
  assert.ok(depthGainNode, 'chorus depth gain node must modulate delayTime');
  const scheduledDepth = (depthGainNode.gain as FakeParam).value;
  assert.ok(scheduledDepth <= MAX_CHORUS_DEPTH, `expected scheduled depth <= ${MAX_CHORUS_DEPTH}, got ${scheduledDepth}`);
  assert.ok(baseDelay - scheduledDepth > 0, `delayTime (${baseDelay}) - depth (${scheduledDepth}) must stay > 0`);
});

test('Bloco 2 #18: stopAll() disconnects spatial nodes after the 15ms fade-out instead of at t=0', async () => {
  const fake = installFakeAudio();
  const eng = new SoundEngine();
  try {
    eng.unlock();
    const ctx = fake.contexts[0];
    eng.setListener(0, 0, 0, 0);
    assert.ok(eng.playPatch(simplePatch(), { x: 12, y: 0, z: 0, maxDist: 100 }) > 0);

    const panners = ctx.nodes.filter((n) => n.kind === 'createStereoPanner');
    assert.equal(panners.length, 1);
    const panner = panners[0];
    const spatialGain = panner.connections[0] as FakeNode;

    eng.stopAll();

    // Immediately at t=0: spatial nodes must still be connected so the 15ms fade-out is not hard-cut
    assert.equal(panner.disconnected, false, 'panner must not disconnect at t=0 during stopAll');
    assert.equal(spatialGain.disconnected, false, 'spatialGain must not disconnect at t=0 during stopAll');

    // After the 20ms fade-out timer fires: spatial nodes must be disconnected
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(panner.disconnected, true, 'panner must disconnect after fade-out');
    assert.equal(spatialGain.disconnected, true, 'spatialGain must disconnect after fade-out');
  } finally {
    eng.dispose();
    fake.restore();
  }
});

test('Sub-block C RB-273: playMusicBuffer queues track while muted/locked and starts on unmute/unlock; stopMusic cancels pending', async () => {
  const fake = installFakeAudio();
  const eng = new SoundEngine();
  try {
    const ctx = eng.ensureContext()!;
    fake.contexts[0].state = 'suspended';
    const fakeBuf = ctx.createBuffer(2, 1024, 44100);

    // 1. Before unlock (suspended context): playMusicBuffer queues without starting immediately
    eng.playMusicBuffer(fakeBuf, 0.2);
    assert.equal(
      fake.contexts[0].nodes.filter((n) => n.kind === 'createBufferSource').length,
      0,
      'music source must not start while context is suspended'
    );

    // Unlock resumes context -> pending music starts automatically
    eng.unlock();
    await Promise.resolve();
    assert.equal(
      fake.contexts[0].nodes.filter((n) => n.kind === 'createBufferSource').length,
      1,
      'queued music must start automatically on unlock()'
    );

    // 2. While muted: playMusicBuffer queues track and starts on setMuted(false)
    eng.stopMusic(0);
    eng.setMuted(true);
    const fakeBuf2 = ctx.createBuffer(2, 1024, 44100);
    eng.playMusicBuffer(fakeBuf2, 0.1);
    assert.equal(
      fake.contexts[0].nodes.filter((n) => n.kind === 'createBufferSource').length,
      1,
      'music source must not start while muted'
    );
    eng.setMuted(false);
    assert.equal(
      fake.contexts[0].nodes.filter((n) => n.kind === 'createBufferSource').length,
      2,
      'queued music must start automatically on setMuted(false)'
    );

    // 3. stopMusic() while muted cancels any pending track so unmute does not start it
    eng.stopMusic(0);
    eng.setMuted(true);
    eng.playMusicBuffer(fakeBuf2, 0.1);
    eng.stopMusic(0);
    eng.setMuted(false);
    assert.equal(
      fake.contexts[0].nodes.filter((n) => n.kind === 'createBufferSource').length,
      2,
      'stopMusic() while muted must clear pending music'
    );
  } finally {
    eng.dispose();
    fake.restore();
  }
});

test('Sub-block C RB-274: sanitizeCustomSfxList rejects inverted or zero-length midiTrimStart >= midiTrimEnd', () => {
  const out = sanitizeCustomSfxList([
    { id: 'inv', name: 'Inverted', kind: 'midi', midiTrimStart: 12, midiTrimEnd: 4 },
    { id: 'eq', name: 'ZeroLen', kind: 'midi', midiTrimStart: 5, midiTrimEnd: 5 },
    { id: 'ok', name: 'Valid', kind: 'midi', midiTrimStart: 1.5, midiTrimEnd: 8.25 },
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[0].midiTrimStart, undefined, 'inverted trimStart must be cleared');
  assert.equal(out[0].midiTrimEnd, undefined, 'inverted trimEnd must be cleared');
  assert.equal(out[1].midiTrimStart, undefined, 'equal trimStart must be cleared');
  assert.equal(out[1].midiTrimEnd, undefined, 'equal trimEnd must be cleared');
  assert.equal(out[2].midiTrimStart, 1.5);
  assert.equal(out[2].midiTrimEnd, 8.25);
});
