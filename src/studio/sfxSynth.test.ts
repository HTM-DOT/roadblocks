import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WAVE_SAMPLES,
  makeWavePreset,
  smoothWave,
  normalizeWave,
  mirrorWave,
  parseMidiFile,
  midiNoteToFreq,
  midiNoteToName,
  makeBuiltInMidiNotes,
  createSfxAsset,
  CustomSfxPlayer,
} from './sfxSynth';
import { SoundEngine } from '../engine/audio';
import { installFakeAudio, type FakeParam } from '../engine/audio/fakeAudioContext';
import { TOY_KIT } from '../engine/audio/toyKit';
import { sanitizePatch, assetToPatch, MAX_PATCH_LAYERS, CURVE_POINTS } from '../engine/audio/patch';
import { layerTemplate, addLayer, removeLayer, moveLayer, adsrToCurve, withPatch, SFX_PRESET_GROUPS } from './sfxPatchModel';

function buildTestMidiBuffer(): ArrayBuffer {
  // Minimal valid SMF Format 1 MIDI file:
  // 2 tracks, 480 TPQN, Track 0 = tempo 120 BPM (500000 us/beat) + melody C4 (60) & E4 (64) with running status
  // Track 1 = drum hit on channel 9 (kick 36)
  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // len 6
    0x00, 0x01,             // format 1
    0x00, 0x02,             // 2 tracks
    0x01, 0xe0,             // 480 ticks/beat
  ];

  const trk0Data = [
    0x00, 0xff, 0x03, 0x04, 0x4c, 0x65, 0x61, 0x64, // Track name "Lead"
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,       // Tempo 500000 us = 120 BPM
    0x00, 0x90, 60, 100,                             // Note On C4 vel 100 at tick 0
    0x83, 0x60, 60, 0,                               // Running status Note On vel 0 (Note Off) at tick 480 (0.5s)
    0x00, 64, 110,                                   // Running status Note On E4 at tick 480 (0.5s)
    0x83, 0x60, 0x80, 64, 0,                         // Note Off E4 at tick 960 (1.0s)
    0x00, 0xff, 0x2f, 0x00,                          // End of track
  ];

  const trk1Data = [
    0x00, 0x99, 36, 127,                             // Channel 9 Kick at tick 0
    0x78, 0x89, 36, 0,                               // Off at tick 120 (0.125s)
    0x00, 0xff, 0x2f, 0x00,
  ];

  const chunk = (data: number[]) => [
    0x4d, 0x54, 0x72, 0x6b,
    (data.length >>> 24) & 0xff,
    (data.length >>> 16) & 0xff,
    (data.length >>> 8) & 0xff,
    data.length & 0xff,
    ...data,
  ];

  const all = new Uint8Array([...header, ...chunk(trk0Data), ...chunk(trk1Data)]);
  return all.buffer;
}

test('waveform presets and brushes keep 64 samples bounded in [-1, 1]', () => {
  const wave = makeWavePreset('bell');
  assert.equal(wave.length, WAVE_SAMPLES);
  const smoothed = smoothWave(wave);
  const norm = normalizeWave(smoothed);
  const mirrored = mirrorWave(norm);
  assert.equal(mirrored.length, WAVE_SAMPLES);
  for (const v of mirrored) {
    assert.ok(v >= -1 && v <= 1, `sample out of bounds: ${v}`);
  }
  assert.ok(Math.abs(midiNoteToFreq(69) - 440) < 0.001);
  assert.equal(midiNoteToName(60), 'C4');
  assert.ok(makeBuiltInMidiNotes('fanfare').length >= 6);
});

test('parseMidiFile decodes SMF Format 1 tempo, running status, track names, and drum channel', () => {
  const parsed = parseMidiFile(buildTestMidiBuffer());
  assert.equal(parsed.bpm, 120);
  assert.equal(parsed.trackCount, 2);
  assert.equal(parsed.trackNames[0], 'Lead');
  assert.equal(parsed.notes.length, 3);

  const c4 = parsed.notes.find((n) => n.pitch === 60)!;
  const e4 = parsed.notes.find((n) => n.pitch === 64)!;
  const kick = parsed.notes.find((n) => n.channel === 9)!;
  assert.ok(c4 && Math.abs(c4.start - 0) < 0.001 && Math.abs(c4.duration - 0.5) < 0.001);
  assert.ok(e4 && Math.abs(e4.start - 0.5) < 0.001 && Math.abs(e4.duration - 0.5) < 0.001);
  assert.ok(kick && kick.pitch === 36 && kick.track === 1);
});

test('parseMidiFile rejects non-MIDI binary buffers cleanly', () => {
  const bad = new Uint8Array(32).buffer;
  assert.throws(() => parseMidiFile(bad), /Invalid MIDI header/);
});

test('CustomSfxPlayer stops overlapping MIDI tracks, debounces duplicate triggers, and honors mute', () => {
  const fake = installFakeAudio();
  try {
    const player = new CustomSfxPlayer(new SoundEngine());
    const m1 = createSfxAsset('TrackOne', 'midi');
    m1.id = 'midi-1';
    const m2 = createSfxAsset('TrackTwo', 'midi');
    m2.id = 'midi-2';

    const dur1 = player.playAsset(m1, false);
    assert.ok(dur1 > 0);
    const ctx = fake.contexts[0];
    const createdAfterM1 = ctx.counts.createOscillator || 0;
    assert.ok(createdAfterM1 > 0);

    // Duplicate trigger of same asset within 150ms must debounce cleanly
    const dur1Dup = player.playAsset(m1, false);
    assert.equal(dur1Dup, 0);
    assert.equal(ctx.counts.createOscillator, createdAfterM1, 'Duplicate trigger within 150ms must not spawn duplicate oscillators');

    // Switching to another MIDI track even with stopPrevious=false must stop previous MIDI nodes
    const dur2 = player.playAsset(m2, false);
    assert.ok(dur2 > 0);
    assert.ok(ctx.stopped >= createdAfterM1, `Previous MIDI oscillators (${createdAfterM1}) must be stopped when new MIDI starts (stopped=${ctx.stopped})`);

    player.setMuted(true);
    const analyser = ctx.nodes.find((n) => n.kind === 'createAnalyser');
    const playerGain = ctx.connectedTo(analyser)[0];
    assert.equal((playerGain.gain as FakeParam).value, 0);
    player.dispose();
    assert.equal(ctx.closed, false, 'dispose must not close the shared context');
  } finally {
    fake.restore();
  }
});

// --- Phase 3 Task 1: wave assets carry a patch ---

test('wave asset with a patch plays the patch', () => {
  const fake = installFakeAudio();
  try {
    const engine = new SoundEngine();
    engine.unlock();
    const player = new CustomSfxPlayer(engine);
    const a = createSfxAsset('Click', 'wave');
    a.patch = TOY_KIT.uiClick;
    assert.ok(player.playAsset(a, false) > 0);
    const ctx = fake.contexts[0];
    assert.ok((ctx.counts.createOscillator || 0) >= 3);
    assert.equal(ctx.counts.createBufferSource || 0, 1);
    const plain = createSfxAsset('Plain', 'wave');
    plain.noiseMix = 0;
    const osc0 = ctx.counts.createOscillator || 0;
    const buf0 = ctx.counts.createBufferSource || 0;
    assert.ok(player.playAsset(plain, false) > 0);
    assert.equal((ctx.counts.createOscillator || 0) - osc0, 1);
    assert.equal((ctx.counts.createBufferSource || 0) - buf0, 0);
  } finally {
    fake.restore();
  }
});

test('note preview retunes the patch', () => {
  const fake = installFakeAudio();
  try {
    const engine = new SoundEngine();
    engine.unlock();
    const player = new CustomSfxPlayer(engine);
    const a = createSfxAsset('Sine', 'wave');
    a.patch = sanitizePatch({ layers: [{ kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5, offset: 0, env: { attack: 0.005, decay: 0.2, sustain: 0, release: 0 } }] });
    player.playNotePreview(a, 69 + 12, 0.2);
    const ctx = fake.contexts[0];
    const osc = ctx.nodes.filter((n) => n.kind === 'createOscillator').pop()!;
    assert.ok(Math.abs((osc.frequency as FakeParam).value - 880) < 1, 'freq ' + (osc.frequency as FakeParam).value);
  } finally {
    fake.restore();
  }
});

// --- Phase 3 Task 2: patch editing model and preset catalog ---

test('layer count stays within 1..MAX', () => {
  const p = sanitizePatch({ layers: [layerTemplate('tone')] });
  assert.equal(removeLayer(p, 0), false);
  let last = true;
  for (let i = 0; i < 5; i++) last = addLayer(p, i % 2 ? 'body' : 'noise');
  assert.equal(last, false);
  assert.equal(p.layers.length, MAX_PATCH_LAYERS);
});

test('removeLayer remaps scatter', () => {
  const p = structuredClone(TOY_KIT.death);
  assert.equal(p.layers.length, 3);
  p.scatter!.layers = [1];
  assert.equal(removeLayer(p, 0), true);
  assert.deepEqual(p.scatter!.layers, [0]);
  assert.equal(removeLayer(p, 0), true);
  assert.equal(p.scatter, undefined);
  assert.deepEqual(sanitizePatch(p), p);
});

test('moveLayer remaps scatter', () => {
  const p = structuredClone(TOY_KIT.death);
  p.scatter!.layers = [2];
  const moved = p.layers[2];
  assert.equal(moveLayer(p, 2, -1), true);
  assert.deepEqual(p.scatter!.layers, [1]);
  assert.equal(p.layers[1], moved);
  assert.equal(moveLayer(p, 0, -1), false);
  assert.equal(moveLayer(p, 2, 1), false);
});

test('adsrToCurve shape', () => {
  const c = adsrToCurve({ attack: 0.1, decay: 0.1, sustain: 0.5, release: 0.1 }, 1);
  assert.equal(c.length, CURVE_POINTS);
  const max = Math.max(...c);
  assert.ok(Math.abs(max - 1) < 1e-9);
  assert.ok(Math.abs(c.indexOf(max) - 3) <= 1, 'peak near index 3, got ' + c.indexOf(max));
  assert.ok(Math.abs(c[16] - 0.5) < 0.02);
  assert.ok(c[CURVE_POINTS - 1] < 0.02);
});

test('withPatch migrates wave assets only', () => {
  const v1 = createSfxAsset('Old', 'wave');
  assert.deepEqual(withPatch(v1).patch, assetToPatch(v1));
  const v2 = createSfxAsset('New', 'wave');
  v2.patch = structuredClone(TOY_KIT.jump);
  const copy = withPatch(v2);
  copy.patch!.volume = 0.01;
  assert.notEqual(v2.patch.volume, 0.01);
  const m = createSfxAsset('Song', 'midi');
  assert.equal('patch' in withPatch(m), false);
});

test('preset catalog is complete and valid', () => {
  const game = SFX_PRESET_GROUPS.find((g) => g.title === 'Game sounds')!;
  assert.equal(game.items.length, Object.keys(TOY_KIT).length);
  const ids = new Set<string>();
  for (const g of SFX_PRESET_GROUPS) {
    for (const it of g.items) {
      const p = it.patch();
      assert.deepEqual(sanitizePatch(p), p, it.id);
      assert.notEqual(it.patch(), p);
      assert.ok(!ids.has(it.id), 'duplicate ' + it.id);
      ids.add(it.id);
    }
  }
  assert.deepEqual(SFX_PRESET_GROUPS.map((g) => g.title), ['Game sounds', 'Materials', 'Classic']);
  assert.ok(game.items.some((i) => i.label === 'Step Metal') && game.items.some((i) => i.label === 'UI Click'));
});

test('withPatch sanitizes a hostile imported patch', () => {
  const a = createSfxAsset('Evil', 'wave');
  (a as { patch: unknown }).patch = { layers: [{ kind: 'tone', wave: '<img src=x onerror=alert(1)>' }, { kind: 'body', material: '<b>x</b>' }] };
  const p = withPatch(a).patch!;
  assert.equal((p.layers[0] as { wave: unknown }).wave, 'sine');
  assert.equal((p.layers[1] as { material: unknown }).material, 'plastic');
  (a as { patch: unknown }).patch = {};
  assert.equal(withPatch(a).patch!.layers.length, 1);
});

// --- Sub-block E regression tests (RB-042, RB-043, RB-044, RB-045, RB-167, RB-168) ---

test('RB-042: adsrToCurve preserves decay when sustain is 0 and when release >= duration', () => {
  const c1 = adsrToCurve({ attack: 0.005, decay: 0.25, sustain: 0, release: 0.05 }, 0.25);
  assert.ok(c1[16] > 0.2, `mid-decay sample should remain audible, got ${c1[16]}`);
  assert.ok(c1[26] > 0.05, `release tail should taper instead of cliffing to 0, got ${c1[26]}`);
  const c2 = adsrToCurve({ attack: 0.005, decay: 0.25, sustain: 0, release: 0.5 }, 0.25);
  assert.ok(Math.max(...c2) > 0.5, `release >= duration must not silence the curve, got max=${Math.max(...c2)}`);
});

test('RB-043: parseMidiFile reports tick-0 tempo instead of default 120 BPM', () => {
  // 150 BPM = 400,000 us/beat = 0x061A80
  const header = [
    0x4d, 0x54, 0x68, 0x64,
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x01,
    0x00, 0x01,
    0x01, 0xe0,
  ];
  const trk = [
    0x00, 0xff, 0x51, 0x03, 0x06, 0x1a, 0x80,
    0x00, 0x90, 60, 100,
    0x83, 0x60, 0x80, 60, 0,
    0x00, 0xff, 0x2f, 0x00,
  ];
  const buf = new Uint8Array([
    ...header,
    0x4d, 0x54, 0x72, 0x6b,
    0, 0, 0, trk.length,
    ...trk,
  ]).buffer;
  const parsed = parseMidiFile(buf);
  assert.equal(parsed.bpm, 150);
});

test('RB-044, RB-045, RB-167, RB-168: CustomSfxPlayer sanitizes MIDI notes/drums and tracks/cleans preview and MIDI nodes', () => {
  const fake = installFakeAudio();
  try {
    const engine = new SoundEngine();
    engine.unlock();
    const player = new CustomSfxPlayer(engine);
    const midi = createSfxAsset('EdgeMidi', 'midi');
    midi.midiNotes = [
      { pitch: 36, start: 0, duration: 0.1, velocity: 0, channel: 9, track: 0 },
      { pitch: 42, start: 0.05, duration: 0.1, velocity: -0.5, channel: 9, track: 0 },
      { pitch: Number.NaN, start: 0, duration: 0.1, velocity: 0.8, channel: 0, track: 0 },
      { pitch: 99999, start: 0, duration: 0.1, velocity: 0.8, channel: 0, track: 0 },
      { pitch: 60, start: Number.NaN, duration: 0.1, velocity: 0.8, channel: 0, track: 0 },
      { pitch: 64, start: 0, duration: 0.1, velocity: 0.8, channel: 0, track: 0 },
    ];
    const dur = player.playAsset(midi, true);
    assert.ok(dur > 0);
    // Preview tracking for MIDI and Wave modes
    const ctx = fake.contexts[0];
    const stoppedBefore = ctx.stopped;
    player.playNotePreview(midi, 60, 0.2);
    player.stop();
    assert.ok(ctx.stopped > stoppedBefore, 'stop() must stop active MIDI note preview oscillator');
    const wave = createSfxAsset('PreviewWave', 'wave');
    player.playNotePreview(wave, 69, 0.2);
    assert.ok((player as unknown as { activeNodes: unknown[] }).activeNodes.length > 0, 'wave note preview must be tracked in activeNodes');
    player.dispose();
    assert.equal((player as unknown as { activeNodes: unknown[] }).activeNodes.length, 0);
    assert.equal((player as unknown as { activeMidiNodes: unknown[] }).activeMidiNodes.length, 0);
  } finally {
    fake.restore();
  }
});
