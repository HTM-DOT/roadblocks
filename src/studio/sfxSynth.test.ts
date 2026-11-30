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
} from './sfxSynth';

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
