# Audio Engine + Toy Kit (Phases 1–2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two separate Web Audio setups with one shared engine (buses, limiter, reverb, voice cap) that plays data "patches", and re-voice every built-in game sound — plus new footsteps, landing, respawn, equip and UI sounds — with the toy (plastic/rubber) kit.

**Architecture:** A pure-data `SoundPatch` format (`src/engine/audio/patch.ts`) is scheduled onto Web Audio nodes by `schedulePatch` (`patchVoice.ts`). `SoundEngine` (`src/engine/audio.ts`) becomes an app-wide singleton owning the only `AudioContext`, the bus graph and voice management; its existing `playX` methods become one-line calls into toy-kit presets (`toyKit.ts`). `CustomSfxPlayer` plays through the shared engine; old `wave` assets are converted to patches at play time (storage is unchanged in this plan).

**Tech Stack:** TypeScript, Web Audio API, `node:test` via `tsx`, Vite.

**Spec:** `docs/superpowers/specs/2026-12-02-audio-design.md` (sections 3, 5.1, 5.2, 5.3, 6, 7 phases 1–2). Sound reference: `docs/superpowers/specs/assets/2026-12-02-toy-sounds-spike.html`.

**Out of scope here (later plans):** SFX editor v2 (phase 3), song format / music / MIDI migration / music volume slider (phase 4), positional custom SFX, brick emitters, synced soundtrack (phase 5). The stored `CustomSfxAsset` shape and server validation change in phase 3, when the editor first writes patches.

## Global Constraints

- Files use CRLF (`core.autocrlf`); in patch scripts normalize `\r\n` and never pass a replacement containing `$` to `String.replace`.
- Engine hot paths must not allocate per frame: anything called every frame (`setListener`, movement-audio detection) uses preallocated typed arrays and no closures/objects per call.
- 100% procedural: no audio files, no new dependencies.
- Old maps must keep working: existing `CustomSfxAsset` (`kind: 'wave'` and `'midi'`) must still play, close to today.
- Sounds are our own, in the spirit of classic toy-like Roblox; never a recreation of the Roblox "oof".
- Physics/netcode SFX ids (`SFX_JUMP` … `SFX_FALL_THUD`, `src/engine/physics.ts:222-235`) do not change.
- Never hand-edit `server/inline-html.ts`; exclude it from searches.
- Commits: only if the user authorized commits for this execution; otherwise skip every commit step. `git fetch` before committing (Antigravity edits in parallel); read a file right before editing it.
- Typecheck: `npx tsc --noEmit` (pre-existing noise: `pg` typings in server/, duplicate imports in physics.test.ts).

## Review Focus

1. **Sound triggered before the first user gesture / context suspended or muted**: every `play*` is a silent no-op (no throw, no node creation), and ambient layers requested earlier start after `unlock()`. → Task 3 test `noop before unlock`.
2. **Trigger storms** (explosion near 10 players, brick clatter avalanche): concurrent voices never exceed `MAX_VOICES`; the oldest is stolen. → Task 3 test `voice cap steals oldest`.
3. **Malformed or old custom assets** (missing curves, NaN numbers, wave not 64 samples, unknown waveform name): conversion yields a valid, audible patch instead of throwing. → Task 1 test `sanitizePatch repairs garbage`.
4. **Mute in game, then preview in Studio / mute mid-sound**: one master mute silences built-in and custom sounds alike. → Task 4 test `engine mute silences custom player`.
5. **Leaving a game and launching another** (shared context outlives `Game.dispose`): sounds play in the second session and ambient from the first is gone. → Task 3 test `stopAll keeps context usable`.

---

### Task 1: Patch format, sanitizing and v1 conversion

**Files:**
- Create: `src/engine/audio/patch.ts`
- Test: `src/engine/audio/audio.test.ts` (new; add it to the `test` script in `package.json:18`)

**Interfaces:**
- Consumes: `CustomSfxAsset` (`server/types.ts:122`); `WAVE_SAMPLES`, `CURVE_POINTS` from `src/studio/sfxSynth.ts`.
- Produces:
  - `type Material = 'plastic' | 'rubber' | 'wood' | 'metal'`
  - `const MATERIAL_RATIOS: Record<Material, readonly number[]>` = plastic `[1, 1.59, 2.14, 2.92, 3.6]`, rubber `[1, 1.5, 2.05]`, wood `[1, 2.76, 5.4, 8.93]`, metal `[1, 2.32, 4.25, 6.63]`
  - `interface Adsr { attack: number; decay: number; sustain: number; release: number }` (seconds; sustain 0..1)
  - `type Env = Adsr | number[]` (a `number[]` is the existing 32-point 0..1 curve stretched over `duration`)
  - `interface ToneLayer { kind: 'tone'; wave: 'sine' | 'square' | 'saw' | 'triangle' | number[]; baseFreq: number; pitchCurve?: number[]; vibrato?: { rate: number; depth: number }; gain: number; offset: number; env: Env }` (`pitchCurve`: 32 points, semitones ±24, over `duration`; `vibrato.depth` in Hz, decays to 0 over the layer)
  - `interface BodyLayer { kind: 'body'; material: Material | number[]; baseFreq: number; decay: number; gain: number; offset: number }`
  - `interface NoiseLayer { kind: 'noise'; filter: 'lowpass' | 'highpass' | 'bandpass'; cutoff: number; cutoffEnd?: number; q: number; gain: number; offset: number; env: Env }`
  - `type PatchLayer = ToneLayer | BodyLayer | NoiseLayer`
  - `interface SoundPatch { v: 2; duration: number; lowpass: number; volume: number; layers: PatchLayer[]; fx: { saturation: number; chorus: { mix: number; rate: number; depth: number }; reverb: number }; variation: { pitch: number; gain: number; time: number }; scatter?: { layers: number[]; count: [number, number]; delay: number; interval: [number, number]; pitch: [number, number]; gainFalloff: number } }` (`scatter.layers` are indices repeated N times; other layers play once)
  - `const MAX_PATCH_LAYERS = 4`
  - `function sanitizePatch(input: unknown): SoundPatch`
  - `function assetToPatch(asset: CustomSfxAsset): SoundPatch`
  - `interface VariationRoll { pitchMul: number; gainMul: number; timeOffset: number }`
  - `function rollVariation(p: SoundPatch, rng: () => number, out: VariationRoll): VariationRoll` (writes into `out`, no allocation)

- [ ] **Step 1: Write the failing tests** in `src/engine/audio/audio.test.ts`:

```ts
test('assetToPatch converts a v1 wave asset losslessly', () => {
  const a = createSfxAsset('Coin', 'wave'); a.noiseMix = 0.3; a.filterHz = 4000; a.volume = 0.6;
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
  assert.ok(Math.abs(tone.gain - (1 - 0.3 * 0.85)) < 1e-9);   // today's oscGain
  assert.equal(p.layers[1].kind, 'noise');
  assert.ok(Math.abs(p.layers[1].gain - 0.3 * 0.9) < 1e-9);   // today's nGain
});

test('assetToPatch omits the noise layer when noiseMix is 0', () => {
  const a = createSfxAsset('Pure', 'wave'); a.noiseMix = 0;
  assert.equal(assetToPatch(a).layers.length, 1);
});

test('sanitizePatch repairs garbage', () => {
  const p = sanitizePatch({ duration: NaN, volume: 9, layers: [
    { kind: 'tone', wave: [1, 2], baseFreq: -5, gain: 'x', env: [] },
    { kind: 'laser' }, {}, {}, {}, {},
  ] });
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
```

- [ ] **Step 2: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: FAIL (module `./patch` not found).

- [ ] **Step 3: Implement `src/engine/audio/patch.ts`.** Clamp ranges: `duration` 0.02–5 (default 0.35), `lowpass` 200–18000 (default 12000), `volume` 0–1 (default 0.75), `baseFreq` 20–12000, layer `gain` 0–1.5, `offset` 0–2, body `decay` 0.005–4, noise `cutoff` 20–18000, `q` 0.1–30, fx 0–1 (chorus rate 0.1–10 Hz, depth 0–0.02 s), variation pitch 0–0.5, gain 0–0.9, time 0–0.1, scatter count 1–12. Drawn waves are resampled/padded to `WAVE_SAMPLES`; unknown wave names become `'sine'`; curves are padded/trimmed to `CURVE_POINTS`; layers past 4 and unknown kinds are dropped; an empty result gets one `sine` tone at 440 Hz. `gainMul = 1 - gain * r` (variation only lowers loudness, so peaks stay predictable); `pitchMul = 1 + pitch * (2r - 1)`. `assetToPatch` mirrors today's `playWaveAsset` (`sfxSynth.ts:664-724`): tone gain `1 - noiseMix * 0.85` (layer omitted when `noiseMix >= 0.99`), noise gain `noiseMix * 0.9` with `filter: 'lowpass'`, `cutoff: 18000`, `q: 0.7` and the same `ampCurve` envelope, `lowpass = filterHz`, zero fx, zero variation.

- [ ] **Step 4: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: PASS (4 tests).

- [ ] **Step 5: Commit** `git add src/engine/audio/patch.ts src/engine/audio/audio.test.ts package.json && git commit -m "feat(audio): SoundPatch format with sanitizing and v1 conversion"`

---

### Task 2: Fake AudioContext and the patch scheduler

**Files:**
- Create: `src/engine/audio/fakeAudioContext.ts` (test helper; never imported by app code)
- Create: `src/engine/audio/patchVoice.ts`
- Test: `src/engine/audio/audio.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `MATERIAL_RATIOS`, `rollVariation`; `createPeriodicWaveFromSamples` from `src/studio/sfxSynth.ts`.
- Produces:
  - `class FakeAudioContext` implementing every factory the engine uses (`createGain`, `createOscillator`, `createBufferSource`, `createBiquadFilter`, `createWaveShaper`, `createDelay`, `createConvolver`, `createDynamicsCompressor`, `createStereoPanner`, `createAnalyser`, `createBuffer`, `createPeriodicWave`, `resume`, `close`), with `counts: Record<string, number>` incremented per factory call, `stopped: number`, `closed: boolean`, and settable `currentTime` and `state`. Every fake node records its `connect` targets in `connections: unknown[]`, and every `AudioParam` records ramp calls in `ramps: string[]`.
  - `function installFakeAudio(): { restore: () => void; contexts: FakeAudioContext[] }` — sets `globalThis.window.AudioContext` to a subclass that records each instance.
  - `interface VoiceResources { noise: AudioBuffer; reverbIn: AudioNode | null; waves: Map<string, PeriodicWave>; shapers: Map<number, Float32Array> }`
  - `interface ScheduleOpts { pitchMul?: number; gain?: number; noteFreq?: number; holdSec?: number; rng?: () => number }` (`noteFreq` retunes so the first tone/body layer's `baseFreq` lands on it and other layers keep their ratio — used by music in phase 4; `holdSec` stretches ADSR sustain)
  - `function schedulePatch(ctx: BaseAudioContext, out: AudioNode, patch: SoundPatch, t: number, opts: ScheduleOpts, res: VoiceResources): { end: number; voiceGain: GainNode }`

- [ ] **Step 1: Write the failing tests** (each builds `new FakeAudioContext()` and a `VoiceResources` from it):
  - `body layer creates one oscillator per partial`: a patch with one plastic body → `counts.createOscillator === 5`.
  - `scatter repeats only the listed layers`: layer 0 plastic body, layer 1 plastic body, `scatter { layers: [1], count: [5, 5], delay: 0.04, interval: [0.04, 0.04], pitch: [1, 1], gainFalloff: 0 }` → `counts.createOscillator === 5 + 5 * 5`.
  - `fx wiring`: all fx 0 → `createWaveShaper === 0`, `createDelay === 0`, `res.reverbIn` has no incoming connection; saturation 0.5 + chorus mix 0.3 + reverb 0.4 → one WaveShaper, one Delay, and `reverbIn` received a connection.
  - `end covers duration and release`: `end >= t + patch.duration`; `voiceGain` came from `createGain`.
  - `saturation curves cached per 0.1 step`: two voices at saturation 0.52 and 0.49 → `res.shapers.size === 1`.

- [ ] **Step 2: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: FAIL (`./patchVoice` not found).

- [ ] **Step 3: Implement `schedulePatch`.** Graph per voice: layers → patch lowpass (Biquad) → [WaveShaper if saturation > 0] → [chorus: dry path plus a Delay whose `delayTime` is modulated by an LFO oscillator, blended by `mix`, if mix > 0] → `voiceGain` (volume × roll.gainMul × opts.gain) → `out`; plus a send Gain of `fx.reverb` from `voiceGain` to `res.reverbIn` when > 0. Body partial `i`: frequency `baseFreq × ratio[i] × pitchMul × (1 ± 0.015 random)`, gain `gain / (1 + 0.9 i)`, exponential decay `decay / (1 + 0.7 i)`, 2 ms attack. Tone: built-in `OscillatorType` for named waves (`'saw'` → `'sawtooth'`), cached `PeriodicWave` for drawn waves in `res.waves` (key = joined samples); pitch curve via `setValueCurveAtTime`; vibrato = LFO → `frequency` with depth ramped to 0. Noise: `res.noise` buffer source with random start offset and `playbackRate` 0.8–1.2, Biquad sweeping `cutoff → cutoffEnd`. `Adsr` via ramps (attack linear, decay/release exponential to 0.0001); `number[]` via `setValueCurveAtTime` over `duration` (floor 0.0001). Saturation curve `tanh(k·x)/tanh(k)`, `k = 1 + 9 × amount`, 256 samples, cached by `Math.round(amount × 10)`. All sources `stop()` at `end + 0.05`.

- [ ] **Step 4: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: PASS.

- [ ] **Step 5: Commit** `git add src/engine/audio && git commit -m "feat(audio): patch voice scheduler with body/tone/noise layers and fx"`

---

### Task 3: Shared SoundEngine — buses, limiter, reverb, voice cap

**Files:**
- Modify: `src/engine/audio.ts` (the class internals; keep the public `playX`/ambient/volume API for now)
- Modify: `src/engine/game.ts:162` (`sound = getSoundEngine()`), `src/engine/game.ts:1844-1845` (`this.sound.stopAll()` instead of `stopAllAmbient()` + `dispose()`)
- Test: `src/engine/audio/audio.test.ts`

**Interfaces:**
- Consumes: `schedulePatch`, `VoiceResources`, `SoundPatch`.
- Produces:
  - `type BusName = 'sfx' | 'ui' | 'music' | 'ambient'`
  - `const MAX_VOICES = 40`
  - `function getSoundEngine(): SoundEngine` (module singleton; `new SoundEngine()` stays allowed for tests)
  - `SoundEngine.ensureContext(): AudioContext | null` — creates the context + graph on demand (does not resume)
  - `SoundEngine.getBus(name: BusName): AudioNode | null`
  - `SoundEngine.getVoiceResources(): VoiceResources | null`
  - `SoundEngine.playPatch(patch: SoundPatch, opts?: { bus?: BusName; x?: number; y?: number; z?: number; maxDist?: number; key?: string; cooldownMs?: number; gain?: number; pitchMul?: number }): number` — scheduled duration, 0 when skipped
  - `SoundEngine.setBusVolume(name: BusName, v: number): void`, `getBusVolume(name: BusName): number`
  - `SoundEngine.activeVoiceCount(): number`
  - `SoundEngine.stopAll(): void` — stops voices and ambient, keeps the context
  - unchanged: `unlock`, `setMuted`, `isMuted`, `setVolume`, `getVolume`, `setListener`, `setAmbientLayer`, `reconcileAmbient`, `stopAllAmbient`, `dispose`, every `playX`.

- [ ] **Step 1: Write the failing tests** (each under `installFakeAudio()` with `new SoundEngine()` and a simple one-tone patch `p`):
  - `noop before unlock`: `playPatch(p) === 0` and no oscillator created; `setAmbientLayer('wind', 0.3)` then `unlock()` → a BufferSource connected toward the ambient bus.
  - `one context, buses through a limiter`: after `unlock()`, `contexts.length === 1`, `createDynamicsCompressor === 1`, `createConvolver === 1`, `getBus` returns non-null for all four names.
  - `voice cap steals oldest`: 100 `playPatch(p)` calls at the same `currentTime` → `activeVoiceCount() <= MAX_VOICES`, and the first voice's `voiceGain.gain.ramps` contains a ramp to ~0.
  - `cooldown per key`: two `playPatch(p, { key: 'clatter', cooldownMs: 50 })` at the same time → second returns 0.
  - `spatial culling`: `setListener(0,0,0,0)`; `playPatch(p, { x: 500, y: 0, z: 0, maxDist: 100 }) === 0` and no new oscillator.
  - `stopAll keeps context usable`: `stopAll()`; context not closed; `playPatch(p) > 0`.
  - `mute skips scheduling`: `setMuted(true)` → `playPatch(p) === 0`.

- [ ] **Step 2: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: FAIL (`getSoundEngine` / `playPatch` missing).

- [ ] **Step 3: Implement.** Graph: each bus Gain → `masterGain` → DynamicsCompressor as limiter (threshold −6 dB, knee 0, ratio 20, attack 0.002, release 0.12) → destination. Reverb: Convolver with a procedurally generated 1.6 s stereo impulse (decaying noise, exponent 2.5) → return Gain 0.35 → `masterGain`; `VoiceResources.reverbIn` = the Convolver. Voices live in a preallocated ring of `MAX_VOICES` slots `{ end, voiceGain }`; slots with `end < currentTime` are free; when none is free the oldest is ramped to 0 over 15 ms and replaced. Cooldowns: `Map<string, number>` keyed by `opts.key`. Spatial: keep today's `getOutput` math (`audio.ts:105-153`), routed into the chosen bus. Ambient layers connect to the `ambient` bus instead of `masterGain`. `dispose()` still closes the context (tests only). `playX` methods are untouched in this task apart from outputting to the `sfx` bus.

- [ ] **Step 4: Run** `npx tsx --test src/engine/audio/audio.test.ts` and `npx tsc --noEmit` — Expected: PASS; no new type errors.

- [ ] **Step 5: Commit** `git add src/engine/audio.ts src/engine/audio src/engine/game.ts && git commit -m "feat(audio): shared SoundEngine with buses, limiter, reverb and voice cap"`

---

### Task 4: CustomSfxPlayer on the shared engine

**Files:**
- Modify: `src/studio/sfxSynth.ts:517-864` (`CustomSfxPlayer`)
- Modify: `src/engine/game.ts` — delete `syncCustomAudioState` (`:1123-1129`) and its calls (`:304`, `:376`, `:799`, `:1481`); keep the `isMuted()` early returns; remove `customSfxPlayer.setVolume(opts.volume)` at `:278` (the engine master now applies game volume).
- Modify: `src/studio/sfxSynth.test.ts:93-183` (use `installFakeAudio` and an injected engine)
- Test: `src/studio/sfxSynth.test.ts`, `src/engine/audio/audio.test.ts`

**Interfaces:**
- Consumes: `getSoundEngine`, `SoundEngine.ensureContext/getBus/getVoiceResources/isMuted`, `assetToPatch`, `schedulePatch`.
- Produces: `new CustomSfxPlayer(engine?: SoundEngine)` (default `getSoundEngine()`); public API unchanged (`playAsset`, `playNotePreview`, `stop`, `stopMidi`, `setVolume`, `setMuted`, `getTelemetry`, `dispose`). `dispose()` disconnects its own nodes and never closes the shared context. Its own `setVolume`/`setMuted` remain the Studio preview's local level.

- [ ] **Step 1: Write the failing tests:**
  - `custom player shares the engine context`: `engine.unlock()`; `new CustomSfxPlayer(engine).playAsset(waveAsset)` → `contexts.length === 1`.
  - `wave assets play through assetToPatch`: a wave asset with `noiseMix 0` creates exactly 1 oscillator and 0 buffer sources.
  - `engine mute silences custom player`: `engine.setMuted(true)`; `player.playAsset(waveAsset) === 0`.
  - Existing MIDI test: build the player as `new CustomSfxPlayer(new SoundEngine())` under `installFakeAudio()`; keep its debounce, MIDI-replace and mute assertions.

- [ ] **Step 2: Run** `npx tsx --test src/studio/sfxSynth.test.ts src/engine/audio/audio.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement.** The player's `masterGain → analyser` chain ends in `engine.getBus('sfx')` instead of `ctx.destination`; the noise buffer comes from `engine.getVoiceResources()`. `playAsset` returns 0 when `engine.isMuted()`. `playWaveAsset` becomes `schedulePatch(ctx, this.masterGain, assetToPatch(asset), now, {}, res)` and tracks the returned `voiceGain` in `activeNodes`. MIDI scheduling (`playMidiAsset`, `scheduleMidiDrum`) is unchanged apart from the context source.

- [ ] **Step 4: Run** both test files and `npx tsc --noEmit` — Expected: PASS.

- [ ] **Step 5: Verify in the browser.** `npm run dev` (port 3000 or fallback 3001); Studio → SFX editor: Play a wave preset and a MIDI motif, draw on the wave with Live Audition on, the oscilloscope moves; then play a map that uses `Play Custom SFX`; muting in-game silences it. Expected: all audible, no console errors.

- [ ] **Step 6: Commit** `git add src/studio/sfxSynth.ts src/studio/sfxSynth.test.ts src/engine/game.ts && git commit -m "refactor(audio): custom SFX player uses the shared engine"`

---

### Task 5: Toy kit presets and re-voiced built-in sounds

**Files:**
- Create: `src/engine/audio/toyKit.ts`
- Modify: `src/engine/audio.ts` (every `playX` becomes a preset call; delete the hand-built graphs)
- Modify: `src/main.tsx` (dev-only audition hook)
- Test: `src/engine/audio/audio.test.ts`

**Interfaces:**
- Consumes: `SoundPatch`, `sanitizePatch`, `schedulePatch`, `SoundEngine.playPatch`; `MAT_STUDDED`, `MAT_SMOOTH`, `MAT_NEON`, `MAT_TRUSS` (`physics.ts:44-48`).
- Produces:
  - `type ToyKitId = 'jump' | 'death' | 'step' | 'stepMetal' | 'land' | 'respawn' | 'equip' | 'uiClick' | 'uiOpen' | 'uiClose' | 'uiNotify' | 'uiPurchase' | 'uiError' | 'bounce' | 'slash' | 'lunge' | 'rocket' | 'slingshot' | 'explosion' | 'clatter' | 'tileDrop' | 'checkpoint' | 'roundChime' | 'interact' | 'fallThud' | 'impactPlastic' | 'impactSmooth' | 'impactMetal' | 'impactNeon'`
  - `const TOY_KIT: Record<ToyKitId, SoundPatch>`
  - `SoundEngine.playPreset(id: ToyKitId, x?: number, y?: number, z?: number, opts?: { gain?: number; pitchMul?: number; bus?: BusName; key?: string; cooldownMs?: number }): number`

- [ ] **Step 1: Write the failing tests:**

```ts
const ids = Object.keys(TOY_KIT) as ToyKitId[];
test('every toy preset is already sanitized', () => { for (const id of ids) assert.deepEqual(sanitizePatch(TOY_KIT[id]), TOY_KIT[id], id); });
test('every toy preset schedules', () => { /* for each id: schedulePatch on a FakeAudioContext does not throw and end > t */ });
test('frequent sounds are short, quiet and varied', () => {
  for (const id of ['step', 'stepMetal', 'uiClick', 'clatter'] as const) {
    assert.ok(TOY_KIT[id].duration <= 0.12, id);
    assert.ok(TOY_KIT[id].volume <= 0.6, id);
    assert.ok(TOY_KIT[id].variation.pitch >= 0.04, id);
  }
});
test('every built-in sound varies', () => { for (const id of ids) assert.ok(TOY_KIT[id].variation.pitch > 0 || TOY_KIT[id].scatter, id); });
```

- [ ] **Step 2: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: FAIL.

- [ ] **Step 3: Write `TOY_KIT`.** The four spike-approved recipes are fixed (from `assets/2026-12-02-toy-sounds-spike.html`; "dec" = body decay or ADSR decay with attack 0.002, sustain 0, release 0):
  - `jump` (spike A): noise bandpass 3200 Hz, q 1.3, dec 0.012, gain 0.35 · body plastic 720 Hz, decay 0.07, gain 0.18 · tone triangle 300 Hz, pitch curve 0 → +14.7 st, offset 0.01, dec 0.1, gain 0.07 · variation pitch 0.08.
  - `death` (spike A): body plastic 220 Hz, decay 0.12, gain 0.25 · noise bandpass 1800 Hz, q 0.9, dec 0.03, gain 0.25 · body plastic 1100 Hz, decay 0.04, gain 0.12 as scatter layer: `scatter { layers: [2], count: [5, 7], delay: 0.04, interval: [0.035, 0.07], pitch: [0.6, 1.45], gainFalloff: 0.25 }`.
  - `step` (spike B): tone sine 120 Hz, pitch curve 0 → −8.1 st, dec 0.06, gain 0.2 · noise bandpass 600 → 1500 Hz, q 2, dec 0.04, gain 0.07 · variation pitch 0.1.
  - `uiClick` (spike A): body `[1, 1.59, 2.14]` 2200 Hz, decay 0.015, gain 0.12 · noise bandpass 5000 Hz, q 1, dec 0.004, gain 0.12 · body `[1, 1.59, 2.14]` 1700 Hz, offset 0.035, decay 0.02, gain 0.09 · variation pitch 0.04.

  The rest are the builder's design within the kit rule (plastic for actions and UI, rubber for continuous movement and bounce, metal-toy for truss): `stepMetal` rubber sole on metal, `land` rubber thud, `respawn` short rising plastic chime, `equip` plastic clack, `ui*` plastic family, `bounce` rubber boing (tone with vibrato + saturation 0.3), weapons re-voiced as toys (`slash`/`lunge` plastic whoosh + clack, `rocket` toy-rocket hiss, `slingshot` rubber snap, `explosion` low plastic boom + scatter), `clatter`/`tileDrop`/`impact*` plastic bodies per material, `checkpoint`/`roundChime`/`interact` short plastic-bell chimes.

- [ ] **Step 4: Rewire `SoundEngine.playX`** to `playPreset` with unchanged signatures: `playJump` → `'jump'`, `playOof` → `'death'`, `playFallThud(x, y, z, pitch, gainScale)` → `'fallThud'` with `pitchMul: pitch, gain: gainScale`, `playExplosion(intensity, …)` → `gain: Math.min(1, intensity)`, `playImpactFoley(speed, mat, …)` → `MAT_TRUSS` `'impactMetal'`, `MAT_NEON` `'impactNeon'`, `MAT_SMOOTH` `'impactSmooth'`, else `'impactPlastic'`, with `gain = clamp((speed − 5) / 28, 0.08, 1)`, `key: 'foley', cooldownMs: 45`; `playBrickClatter` → `key: 'clatter', cooldownMs: 50`; `playRoundChime` → 2D, `key: 'chime', cooldownMs: 250`; the others map by name. Delete the old graph code and the `lastClatter`, `lastChimeMs`, `lastFoleyMs` fields.

- [ ] **Step 5: Add the dev-only audition hook** in `src/main.tsx`: under `if (import.meta.env.DEV)`, `(window as unknown as { __rbSound: unknown }).__rbSound = { play: (id: ToyKitId) => getSoundEngine().playPreset(id), ids: Object.keys(TOY_KIT) }`.

- [ ] **Step 6: Run** `npx tsx --test src/engine/audio/audio.test.ts` and `npx tsc --noEmit` — Expected: PASS.

- [ ] **Step 7: Listening check with the user.** `npm run dev`, play a round, and audition every id with `__rbSound.play('<id>')`. Ask the user to approve the sounds that were not in the spike (all except `jump`, `death`, `step`, `uiClick`); adjust values until approved. Expected: the user's approval in chat.

- [ ] **Step 8: Commit** `git add src/engine/audio src/engine/audio.ts src/main.tsx && git commit -m "feat(audio): toy kit presets; re-voice all built-in sounds"`

---

### Task 6: Footsteps, landing, respawn and equip sounds

**Files:**
- Create: `src/engine/audio/movementAudio.ts`
- Modify: `src/engine/game.ts` (call the detector each frame right after `this.sound.setListener` at `:1437`; equip sound in `equipToolSlot` at `:643-654`)
- Test: `src/engine/audio/audio.test.ts`

**Interfaces:**
- Consumes: world arrays `pConnected`, `pAlive`, `pGrounded`, `pVelX`, `pVelY`, `pVelZ`, `pPosX/Y/Z`, `pAnimPhase`, `pStandingBrick`, `bMat` (`src/engine/physics.ts:413, 525-562`); `MAT_SMOOTH`, `MAT_NEON`, `MAT_TRUSS`; `SoundEngine.playPreset`.
- Produces:
  - `const MOVE_STEP = 0, MOVE_LAND = 1, MOVE_RESPAWN = 2`
  - `interface MovementAudioWorld { pConnected: Uint8Array; pAlive: Uint8Array; pGrounded: Uint8Array; pVelX: Float32Array; pVelY: Float32Array; pVelZ: Float32Array; pAnimPhase: Float32Array; pStandingBrick: Int16Array; bMat: Uint8Array }`
  - `class MovementAudioState { constructor(maxPlayers: number) }` — preallocated `prevGrounded: Uint8Array`, `prevAlive: Uint8Array`, `prevVelY: Float32Array`, `stepIndex: Int32Array`
  - `function detectMovementSounds(w: MovementAudioWorld, s: MovementAudioState, count: number, localSlot: number, emit: (kind: number, slot: number, value: number) => void): void` — `value` = floor material for steps (`MAT_STUDDED` when `pStandingBrick < 0`), fall speed for land; allocates nothing.

- [ ] **Step 1: Write the failing tests** (plain typed arrays, `emit` pushes into a test array):
  - `a step fires each time the walk phase crosses a multiple of PI while grounded and moving`: horizontal speed 8, phase 0 → 3.3 → exactly 1 step; 3.3 → 6.4 → 2 steps total.
  - `no steps when airborne or slow`: `pGrounded 0` (local slot) or speed 1 → 0 steps.
  - `remote players step when vertical speed is small`: slot ≠ local, `pGrounded 0`, `|pVelY| 0.5` → steps fire.
  - `landing fires once on grounded 0→1 after falling faster than 14`: previous `pVelY −20` → one land with value 20; `−5` → none.
  - `respawn fires on alive 0→1`.
  - `step value is the standing brick material`: `pStandingBrick 3`, `bMat[3] = MAT_TRUSS` → value `MAT_TRUSS`; `-1` → `MAT_STUDDED`.

- [ ] **Step 2: Run** `npx tsx --test src/engine/audio/audio.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** `detectMovementSounds`: stride index `floor(pAnimPhase / π)`; horizontal speed threshold 2; grounded = `pGrounded` for the local slot, `pGrounded || |pVelY| < 1.5` for remote slots; update `prev*` after emitting. In `game.ts` hold one `MovementAudioState(MAX_PLAYERS)` and an `emit` method bound once in the constructor: step → `'stepMetal'` on `MAT_TRUSS`, else `'step'` with `pitchMul` 1.0 studded, 1.08 smooth, 1.15 neon; gain 0.8 for the local player, 0.6 remote; land → `'land'` with `gain = clamp((speed − 14) / 30, 0.25, 1)`; respawn → `'respawn'`; all positional at the player. `equipToolSlot` plays `'equip'` (2D, `bus: 'ui'`) when the new slot is non-zero.

- [ ] **Step 4: Run** tests and `npx tsc --noEmit` — Expected: PASS.

- [ ] **Step 5: Verify in the browser.** Walk on studded, smooth, truss and neon floors; jump off a tall tower; die and respawn; press 1/2/3. Expected: quiet, varied steps that change with the floor, one land thud, respawn and equip sounds, no console errors. Then run the `engine-perf-reviewer` agent on the diff and fix any per-frame allocation it reports.

- [ ] **Step 6: Commit** `git add src/engine/audio src/engine/game.ts && git commit -m "feat(audio): footsteps by floor material, landing, respawn and equip sounds"`

---

### Task 7: UI sounds in the portal and in-game HUD

**Files:**
- Create: `src/ui/uiSounds.ts`
- Modify: `src/ui/portalApp.ts:138` (install in constructor), `src/ui/portalApp.ts:241-247` (`showToast`), `src/ui/rbDialog.ts:8` (`rbConfirm` open/close), `src/ui/catalogViews.ts:474` (after a successful `buyCatalogItem`)

**Interfaces:**
- Consumes: `getSoundEngine`, `SoundEngine.playPreset`, `SoundEngine.unlock`.
- Produces:
  - `function installUiSounds(root: HTMLElement): void` — one delegated `click` listener: enabled targets matching `button, [role="button"], .rb-chip, a[href]` play `'uiClick'` on the `ui` bus; one `pointerdown` listener calls `getSoundEngine().unlock()`. Calling it twice on the same root is a no-op.
  - `function uiSound(id: 'uiOpen' | 'uiClose' | 'uiNotify' | 'uiPurchase' | 'uiError'): void`

- [ ] **Step 1: Implement** `uiSounds.ts` and the call sites: `installUiSounds(root)` in the `BloxPortalApp` constructor; `showToast` plays `'uiError'` when its icon is `'close'`, else `'uiNotify'`; `rbConfirm` plays `'uiOpen'` when shown and `'uiClose'` when resolved; `catalogViews` plays `'uiPurchase'` after `buyCatalogItem` resolves. If the in-game client root (`src/ui/gameClient.ts`) is not inside the portal root, call `installUiSounds` on it too.

- [ ] **Step 2: Verify in the browser.** Click portal buttons and chips, open a confirm dialog and cancel it, trigger a toast, buy a catalog item in the offline sandbox, click HUD buttons in a game. Expected: soft plastic clicks (one per click), distinct open/close/notify/purchase/error sounds, nothing before the first click, no console errors.

- [ ] **Step 3: Commit** `git add src/ui/uiSounds.ts src/ui/portalApp.ts src/ui/rbDialog.ts src/ui/catalogViews.ts && git commit -m "feat(audio): toy UI sounds in portal and HUD"`

---

### Task 8: Final verification

- [ ] **Step 1:** `npm test` — Expected: all suites pass (physics, netcode, physicsBackend, sfxSynth, audio).
- [ ] **Step 2:** `npx tsc --noEmit` — Expected: only the known pre-existing noise.
- [ ] **Step 3:** `npm run build` — Expected: success. Do not run `build:inline` or deploy unless the user asks.
- [ ] **Step 4:** Multiplayer smoke test with two tabs in one room: a remote jump, death, explosion and a `Play Custom SFX` script each play once per tab (the 00d5e1a duplicate fix still holds); the other player's footsteps are audible and positional.
- [ ] **Step 5:** Run `engine-perf-reviewer` on the whole diff; fix any per-frame allocation it reports.
