// Zero-Dependency Custom Waveform Synthesizer & Standard MIDI File (.mid) Parser for Roadblocks Studio.
// Converts hand-drawn 64-sample waveforms into bandlimited Web Audio PeriodicWaves via DFT,
// parses SMF Format 0/1 .mid files with tempo maps, and exposes live AnalyserNode telemetry
// so creators never design audio "in the dark".

import type { CustomSfxAsset, CustomSfxNote } from '../../server/types';

import { WAVE_SAMPLES, CURVE_POINTS } from '../engine/audio/patch';
import { createPeriodicWaveFromSamples, schedulePatch } from '../engine/audio/patchVoice';
import { patchForAsset } from '../engine/audio/patch';
import { getSoundEngine, type SoundEngine } from '../engine/audio';
export { createPeriodicWaveFromSamples };
export { WAVE_SAMPLES, CURVE_POINTS };
export const MAX_MIDI_NOTES = 800;

export function midiNoteToFreq(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export function midiNoteToName(note: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const oct = Math.floor(note / 12) - 1;
  return `${names[((note % 12) + 12) % 12]}${oct}`;
}

// --- Waveform Generators & Brushes ---

export function makeWavePreset(shape: 'sine' | 'square' | 'saw' | 'triangle' | 'organ' | 'bell' | 'bass' | 'noise'): number[] {
  const out = new Array<number>(WAVE_SAMPLES);
  for (let i = 0; i < WAVE_SAMPLES; i++) {
    const t = i / WAVE_SAMPLES;
    const p = t * Math.PI * 2;
    let v = 0;
    if (shape === 'sine') {
      v = Math.sin(p);
    } else if (shape === 'square') {
      v = t < 0.5 ? 0.85 : -0.85;
    } else if (shape === 'saw') {
      v = 1 - 2 * t;
    } else if (shape === 'triangle') {
      v = t < 0.25 ? t * 4 : t < 0.75 ? 2 - t * 4 : t * 4 - 4;
    } else if (shape === 'organ') {
      v = 0.55 * Math.sin(p) + 0.32 * Math.sin(2 * p) + 0.22 * Math.sin(3 * p) + 0.14 * Math.sin(4 * p);
    } else if (shape === 'bell') {
      v = 0.6 * Math.sin(p) + 0.35 * Math.sin(3 * p) + 0.25 * Math.sin(5 * p) - 0.15 * Math.sin(7 * p);
    } else if (shape === 'bass') {
      v = 0.7 * Math.sin(p) + 0.45 * Math.sin(2 * p + 0.4) - 0.2 * Math.sin(4 * p);
    } else {
      // Deterministic pseudo-random wave
      const s = Math.sin((i + 1) * 12.9898) * 43758.5453;
      v = (s - Math.floor(s)) * 2 - 1;
    }
    out[i] = Math.max(-1, Math.min(1, +v.toFixed(3)));
  }
  return out;
}

export function smoothWave(wave: number[]): number[] {
  const n = wave.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const prev = wave[(i - 1 + n) % n];
    const curr = wave[i];
    const next = wave[(i + 1) % n];
    out[i] = +((prev + curr * 2 + next) * 0.25).toFixed(3);
  }
  return out;
}

export function normalizeWave(wave: number[]): number[] {
  let peak = 0;
  let mean = 0;
  for (let i = 0; i < wave.length; i++) mean += wave[i];
  mean /= Math.max(1, wave.length);
  for (let i = 0; i < wave.length; i++) {
    peak = Math.max(peak, Math.abs(wave[i] - mean));
  }
  if (peak < 0.01) return wave.slice();
  return wave.map((v) => +Math.max(-1, Math.min(1, ((v - mean) / peak) * 0.92)).toFixed(3));
}

export function mirrorWave(wave: number[]): number[] {
  const n = wave.length;
  const half = Math.floor(n / 2);
  const out = wave.slice();
  for (let i = 0; i < half; i++) {
    out[half + i] = +(-wave[i]).toFixed(3);
  }
  return out;
}

export function makeDefaultPitchCurve(preset: 'flat' | 'rise' | 'drop' | 'laser' | 'coin' | 'wobble' = 'flat'): number[] {
  const out = new Array<number>(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const t = i / (CURVE_POINTS - 1);
    let st = 0;
    if (preset === 'rise') st = -5 + t * 17;
    else if (preset === 'drop') st = 10 - t * 24;
    else if (preset === 'laser') st = 18 * Math.pow(1 - t, 1.8) - 10;
    else if (preset === 'coin') st = t < 0.28 ? 0 : 7;
    else if (preset === 'wobble') st = Math.sin(t * Math.PI * 6) * 5;
    out[i] = +Math.max(-24, Math.min(24, st)).toFixed(2);
  }
  return out;
}

export function makeDefaultAmpCurve(preset: 'pluck' | 'punch' | 'pad' | 'coin' | 'boom' = 'pluck'): number[] {
  const out = new Array<number>(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const t = i / (CURVE_POINTS - 1);
    let v = 0;
    if (preset === 'pluck') v = t < 0.05 ? t / 0.05 : Math.pow(1 - (t - 0.05) / 0.95, 1.7);
    else if (preset === 'punch') v = t < 0.04 ? t / 0.04 : t < 0.35 ? 1 - (t - 0.04) * 0.6 : Math.max(0, 0.8 * (1 - (t - 0.35) / 0.65));
    else if (preset === 'pad') v = Math.sin(t * Math.PI);
    else if (preset === 'coin') v = t < 0.03 ? t / 0.03 : Math.pow(1 - t, 1.1);
    else if (preset === 'boom') v = t < 0.02 ? 1 : Math.pow(1 - t, 2.2);
    out[i] = +Math.max(0, Math.min(1, v)).toFixed(3);
  }
  return out;
}

export interface SfxPresetDef {
  id: string;
  label: string;
  create: () => CustomSfxAsset;
}

export function createSfxAsset(name: string, kind: 'wave' | 'midi' = 'wave'): CustomSfxAsset {
  return {
    id: 'sfx-' + Math.random().toString(36).slice(2, 9),
    name,
    kind,
    wave: makeWavePreset('bell'),
    pitchCurve: makeDefaultPitchCurve('coin'),
    ampCurve: makeDefaultAmpCurve('coin'),
    baseFreq: 523.25, // C5
    duration: 0.38,
    noiseMix: 0,
    filterHz: 10000,
    volume: 0.75,
    midiNotes: kind === 'midi' ? makeBuiltInMidiNotes('fanfare') : undefined,
    midiBpm: 132,
    midiSpeed: 1,
    midiTrimStart: 0,
    midiTrimEnd: kind === 'midi' ? 2.2 : undefined,
    midiMutedTracks: [],
    midiTimbre: 'custom',
  };
}

export const WAVE_SFX_PRESETS: SfxPresetDef[] = [
  {
    id: 'coin',
    label: 'Coin / Pickup',
    create: () => ({
      ...createSfxAsset('Coin Pickup', 'wave'),
      wave: makeWavePreset('square'),
      pitchCurve: makeDefaultPitchCurve('coin'),
      ampCurve: makeDefaultAmpCurve('coin'),
      baseFreq: 987.77, // B5 -> F#6
      duration: 0.32,
      noiseMix: 0,
      filterHz: 7500,
      volume: 0.65,
    }),
  },
  {
    id: 'laser',
    label: 'Laser Zap',
    create: () => ({
      ...createSfxAsset('Laser Zap', 'wave'),
      wave: makeWavePreset('saw'),
      pitchCurve: makeDefaultPitchCurve('laser'),
      ampCurve: makeDefaultAmpCurve('pluck'),
      baseFreq: 640,
      duration: 0.28,
      noiseMix: 0.08,
      filterHz: 6000,
      volume: 0.72,
    }),
  },
  {
    id: 'jump',
    label: 'Power Jump',
    create: () => ({
      ...createSfxAsset('Power Jump', 'wave'),
      wave: makeWavePreset('triangle'),
      pitchCurve: makeDefaultPitchCurve('rise'),
      ampCurve: makeDefaultAmpCurve('punch'),
      baseFreq: 260,
      duration: 0.24,
      noiseMix: 0.04,
      filterHz: 9000,
      volume: 0.8,
    }),
  },
  {
    id: 'boom',
    label: 'Retro Boom',
    create: () => ({
      ...createSfxAsset('Retro Boom', 'wave'),
      wave: makeWavePreset('bass'),
      pitchCurve: makeDefaultPitchCurve('drop'),
      ampCurve: makeDefaultAmpCurve('boom'),
      baseFreq: 135,
      duration: 0.65,
      noiseMix: 0.55,
      filterHz: 1400,
      volume: 0.85,
    }),
  },
  {
    id: 'alarm',
    label: 'Sci-Fi Alarm',
    create: () => ({
      ...createSfxAsset('Sci-Fi Alarm', 'wave'),
      wave: makeWavePreset('organ'),
      pitchCurve: makeDefaultPitchCurve('wobble'),
      ampCurve: makeDefaultAmpCurve('pad'),
      baseFreq: 440,
      duration: 0.8,
      noiseMix: 0,
      filterHz: 5500,
      volume: 0.7,
    }),
  },
];

// --- Built-in MIDI Starter Motifs (for instant testing without needing a local .mid file) ---

export function makeBuiltInMidiNotes(kind: 'fanfare' | 'boss' | 'chime' | 'arp'): CustomSfxNote[] {
  const mk = (pitch: number, start: number, duration: number, velocity = 0.8, channel = 0, track = 0): CustomSfxNote => ({
    pitch, start, duration, velocity, channel, track,
  });
  if (kind === 'fanfare') {
    return [
      mk(60, 0.00, 0.14, 0.85, 0, 0),
      mk(64, 0.14, 0.14, 0.85, 0, 0),
      mk(67, 0.28, 0.14, 0.90, 0, 0),
      mk(72, 0.44, 0.46, 0.95, 0, 0),
      mk(67, 0.92, 0.16, 0.80, 0, 0),
      mk(72, 1.10, 0.72, 1.00, 0, 0),
      // Harmony track
      mk(48, 0.00, 0.42, 0.65, 1, 1),
      mk(55, 0.44, 0.46, 0.65, 1, 1),
      mk(48, 1.10, 0.72, 0.75, 1, 1),
    ];
  }
  if (kind === 'boss') {
    return [
      mk(45, 0.00, 0.24, 0.95, 0, 0),
      mk(46, 0.26, 0.24, 0.95, 0, 0),
      mk(45, 0.52, 0.24, 0.95, 0, 0),
      mk(41, 0.78, 0.45, 1.00, 0, 0),
      mk(33, 0.00, 1.20, 0.70, 1, 1),
      mk(36, 0.00, 0.12, 0.9, 9, 2),
      mk(38, 0.26, 0.12, 0.85, 9, 2),
      mk(36, 0.52, 0.12, 0.9, 9, 2),
      mk(38, 0.78, 0.15, 0.95, 9, 2),
    ];
  }
  if (kind === 'chime') {
    return [
      mk(72, 0.00, 0.28, 0.8, 0, 0),
      mk(76, 0.09, 0.28, 0.8, 0, 0),
      mk(79, 0.18, 0.34, 0.85, 0, 0),
      mk(84, 0.28, 0.55, 0.9, 0, 0),
    ];
  }
  // Retro arpeggio
  const seq = [60, 64, 67, 72, 67, 64, 62, 65, 69, 74, 69, 65, 67, 71, 74, 79];
  return seq.map((p, idx) => mk(p, idx * 0.09, 0.11, 0.8, 0, 0));
}

// --- Pure TypeScript Standard MIDI File (SMF Format 0 & 1) Parser ---

export interface ParsedMidiResult {
  notes: CustomSfxNote[];
  bpm: number;
  duration: number;
  trackNames: string[];
  trackCount: number;
}

export function parseMidiFile(buffer: ArrayBuffer): ParsedMidiResult {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 14) {
    throw new Error('File is too small to be a valid MIDI (.mid) file.');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'MThd') {
    throw new Error('Invalid MIDI header (expected "MThd").');
  }
  const headerLen = view.getUint32(4, false);
  const trackCount = view.getUint16(10, false);
  const division = view.getUint16(12, false);
  if (division & 0x8000) {
    throw new Error('SMPTE timecode MIDI files are not supported (use standard TPQN MIDI).');
  }
  const ticksPerBeat = Math.max(1, division);

  interface RawTempo { tick: number; usPerBeat: number }
  interface RawNote { pitch: number; startTick: number; endTick: number; velocity: number; channel: number; track: number }

  const tempos: RawTempo[] = [{ tick: 0, usPerBeat: 500_000 }]; // default 120 BPM
  const rawNotes: RawNote[] = [];
  const trackNames: string[] = [];

  let offset = 8 + headerLen;
  for (let tr = 0; tr < trackCount && offset + 8 <= bytes.length; tr++) {
    const trMagic = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const trLen = view.getUint32(offset + 4, false);
    offset += 8;
    const trEnd = Math.min(bytes.length, offset + trLen);
    if (trMagic !== 'MTrk') {
      offset = trEnd;
      continue;
    }

    let pos = offset;
    let absTick = 0;
    let runningStatus = 0;
    let trackName = `Track ${tr + 1}`;
    const active = new Map<string, { startTick: number; velocity: number; channel: number }>();

    const readVLQ = (): number => {
      let val = 0;
      for (let k = 0; k < 4 && pos < trEnd; k++) {
        const b = bytes[pos++];
        val = (val << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      return val;
    };

    while (pos < trEnd) {
      absTick += readVLQ();
      if (pos >= trEnd) break;
      let status = bytes[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        // Meta event
        if (pos >= trEnd) break;
        const metaType = bytes[pos++];
        const len = readVLQ();
        const dataStart = pos;
        pos = Math.min(trEnd, pos + len);
        if (metaType === 0x51 && len === 3 && dataStart + 3 <= trEnd) {
          const usPerBeat = (bytes[dataStart] << 16) | (bytes[dataStart + 1] << 8) | bytes[dataStart + 2];
          if (usPerBeat > 0) tempos.push({ tick: absTick, usPerBeat });
        } else if (metaType === 0x03 && len > 0) {
          let s = '';
          for (let i = dataStart; i < Math.min(trEnd, dataStart + len); i++) {
            const c = bytes[i];
            if (c >= 32 && c < 127) s += String.fromCharCode(c);
          }
          if (s.trim()) trackName = s.trim().slice(0, 28);
        } else if (metaType === 0x2f) {
          break;
        }
      } else if (status === 0xf0 || status === 0xf7) {
        const len = readVLQ();
        pos = Math.min(trEnd, pos + len);
      } else {
        const kind = status & 0xf0;
        const channel = status & 0x0f;
        if (kind === 0xc0 || kind === 0xd0) {
          pos += 1;
        } else if (kind === 0x80 || kind === 0x90 || kind === 0xa0 || kind === 0xb0 || kind === 0xe0) {
          if (pos + 2 > trEnd) break;
          const d1 = bytes[pos++];
          const d2 = bytes[pos++];
          if (kind === 0x90 && d2 > 0) {
            const key = `${channel}:${d1}`;
            const prev = active.get(key);
            if (prev) {
              rawNotes.push({
                pitch: d1,
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 1, absTick),
                velocity: prev.velocity,
                channel,
                track: tr,
              });
            }
            active.set(key, { startTick: absTick, velocity: Math.max(0.05, d2 / 127), channel });
          } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
            const key = `${channel}:${d1}`;
            const prev = active.get(key);
            if (prev) {
              rawNotes.push({
                pitch: d1,
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 1, absTick),
                velocity: prev.velocity,
                channel,
                track: tr,
              });
              active.delete(key);
            }
          }
        } else {
          break;
        }
      }
    }

    // Close any hanging notes
    for (const [key, prev] of active.entries()) {
      const pitch = Number(key.split(':')[1]) || 60;
      rawNotes.push({
        pitch,
        startTick: prev.startTick,
        endTick: Math.max(prev.startTick + Math.floor(ticksPerBeat / 4), absTick),
        velocity: prev.velocity,
        channel: prev.channel,
        track: tr,
      });
    }

    trackNames.push(trackName);
    offset = trEnd;
  }

  // Sort tempo events and build tick -> seconds converter
  tempos.sort((a, b) => a.tick - b.tick);
  const tickToSec = (targetTick: number): number => {
    let sec = 0;
    let lastTick = 0;
    let curUs = 500_000;
    for (let i = 0; i < tempos.length; i++) {
      const ev = tempos[i];
      if (ev.tick >= targetTick) break;
      sec += ((ev.tick - lastTick) / ticksPerBeat) * (curUs / 1_000_000);
      lastTick = ev.tick;
      curUs = ev.usPerBeat;
    }
    sec += ((targetTick - lastTick) / ticksPerBeat) * (curUs / 1_000_000);
    return sec;
  };

  rawNotes.sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch);
  const notes: CustomSfxNote[] = [];
  let maxEnd = 0;
  for (let i = 0; i < Math.min(rawNotes.length, MAX_MIDI_NOTES); i++) {
    const rn = rawNotes[i];
    const start = +tickToSec(rn.startTick).toFixed(4);
    const end = +tickToSec(rn.endTick).toFixed(4);
    const duration = Math.max(0.03, Math.min(6, +(end - start).toFixed(4)));
    notes.push({
      pitch: rn.pitch,
      start,
      duration,
      velocity: +rn.velocity.toFixed(3),
      channel: rn.channel,
      track: rn.track,
    });
    if (start + duration > maxEnd) maxEnd = start + duration;
  }

  let primaryUs = tempos[0]?.usPerBeat || 500_000;
  for (let i = 0; i < tempos.length; i++) {
    if (tempos[i].tick === 0) primaryUs = tempos[i].usPerBeat;
    else break;
  }
  const bpm = Math.round(60_000_000 / primaryUs);

  return {
    notes,
    bpm: Math.max(30, Math.min(300, bpm)),
    duration: Math.max(0.2, +maxEnd.toFixed(3)),
    trackNames,
    trackCount: trackNames.length,
  };
}

// --- Real-Time Custom SFX Player with Live Analyser Telemetry ---

export interface PlaybackTelemetry {
  playing: boolean;
  elapsed: number;
  duration: number;
  progress: number;
  peak: number;
  clipping: boolean;
}

export class CustomSfxPlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private activeNodes: AudioNode[] = [];
  private activeMidiNodes: AudioNode[] = [];
  private midiCleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAssetPlayMs = new Map<string, number>();
  private muted = false;
  private volume = 0.85;
  private playStartCtxTime = 0;
  private playDuration = 0;
  private isPlayingFlag = false;
  private timeBuf = new Float32Array(256);
  private freqBuf = new Uint8Array(128);

  constructor(private readonly engine: SoundEngine = getSoundEngine()) {}

  private ensureAudio(): AudioContext | null {
    const ctx = this.engine.ensureContext();
    const bus = this.engine.getBus('sfx');
    if (!ctx || !bus) return null;
    if (this.ctx !== ctx || !this.masterGain) {
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.72;
      this.masterGain.connect(this.analyser);
      this.analyser.connect(bus);
      this.noiseBuf = this.engine.getVoiceResources()?.noise ?? null;
    }
    if (ctx.state === 'suspended') this.engine.unlock();
    return ctx;
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.muted = this.volume <= 0.001;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (!m && this.volume <= 0.001) {
      this.volume = 0.5;
    }
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
  }

  public stopMidi(): void {
    if (this.midiCleanupTimer !== null) {
      clearTimeout(this.midiCleanupTimer);
      this.midiCleanupTimer = null;
    }
    for (const node of this.activeMidiNodes) {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
        node.disconnect();
      } catch { /* ignore */ }
    }
    this.activeMidiNodes = [];
  }

  public stop(): void {
    for (const node of this.activeNodes) {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
        node.disconnect();
      } catch { /* ignore */ }
    }
    this.activeNodes = [];
    this.stopMidi();
    this.lastAssetPlayMs.clear();
    this.isPlayingFlag = false;
    this.playDuration = 0;
  }

  public dispose(): void {
    this.stop();
    if (this.ctx) {
      // The context is shared with the whole app: disconnect our chain, never close it.
      try { this.masterGain?.disconnect(); this.analyser?.disconnect(); } catch { /* ignore */ }
      this.ctx = null;
      this.analyser = null;
      this.masterGain = null;
      this.noiseBuf = null;
    }
  }

  /** Plays a short single-note audition using the asset's drawn waveform (for piano keys & live drawing). */
  public playNotePreview(asset: CustomSfxAsset, midiNote: number, duration = 0.22): void {
    const ctx = this.ensureAudio();
    if (!ctx || !this.masterGain) return;
    const safeNote = Number.isFinite(midiNote) ? Math.max(0, Math.min(127, midiNote)) : 60;
    const safeDur = Number.isFinite(duration) ? Math.max(0.02, duration) : 0.22;
    const now = ctx.currentTime;
    if (asset.kind === 'wave') {
      // Layered patch retuned to the key.
      const res = this.engine.getVoiceResources();
      if (!res) return;
      const { end, voiceGain } = schedulePatch(ctx, this.masterGain, patchForAsset(asset), now, { gain: 0.5, noteFreq: midiNoteToFreq(safeNote), holdSec: safeDur }, res);
      this.activeNodes.push(voiceGain);
      setTimeout(() => {
        const idx = this.activeNodes.indexOf(voiceGain);
        if (idx < 0) return;
        this.activeNodes.splice(idx, 1);
        try { voiceGain.disconnect(); } catch { /* ignore */ }
      }, Math.max(0, Math.ceil((end - ctx.currentTime) * 1000)) + 100);
      return;
    }
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.setPeriodicWave(createPeriodicWaveFromSamples(ctx, asset.wave));
    osc.frequency.setValueAtTime(midiNoteToFreq(safeNote), now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.max(200, Math.min(18000, asset.filterHz || 10000)), now);

    const vol = Math.max(0.05, Math.min(1, asset.volume ?? 0.75)) * 0.36;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + safeDur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + safeDur + 0.02);

    const previewNodes: AudioNode[] = [osc, filter, gain];
    this.activeNodes.push(...previewNodes);
    setTimeout(() => {
      for (const node of previewNodes) {
        const idx = this.activeNodes.indexOf(node);
        if (idx >= 0) this.activeNodes.splice(idx, 1);
        try { node.disconnect(); } catch { /* ignore */ }
      }
    }, Math.ceil((safeDur + 0.02) * 1000) + 100);
  }

  /** Plays a full CustomSfxAsset (either hand-drawn 'wave' SFX or imported 'midi' sequence). */
  public playAsset(asset: CustomSfxAsset, stopPrevious = true): number {
    if (this.engine.isMuted()) return 0;
    const ctx = this.ensureAudio();
    if (!ctx || !this.masterGain) return 0;
    // Before a gesture the context stays suspended: drop, like built-in sounds, instead of queueing a burst.
    if (ctx.state !== 'running') return 0;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const key = asset.id || asset.name.toLowerCase();
    const prevMs = this.lastAssetPlayMs.get(key);
    if (prevMs !== undefined && nowMs - prevMs < 150) return 0;
    if (stopPrevious) {
      this.stop();
    } else if (asset.kind === 'midi') {
      this.stopMidi();
    }
    this.lastAssetPlayMs.set(key, nowMs);

    const now = ctx.currentTime + 0.01;
    if (asset.kind === 'midi') {
      return this.playMidiAsset(ctx, asset, now);
    }
    return this.playWaveAsset(ctx, asset, now);
  }

  private playWaveAsset(ctx: AudioContext, asset: CustomSfxAsset, now: number): number {
    const res = this.engine.getVoiceResources();
    if (!res || !this.masterGain) return 0;
    // gain 0.5 keeps the loudness of the old hand-built wave graph
    const { end, voiceGain } = schedulePatch(ctx, this.masterGain, patchForAsset(asset), now, { gain: 0.5 }, res);
    this.activeNodes.push(voiceGain);
    // In-game plays never call stop(): release the voice once it has finished.
    setTimeout(() => {
      const i = this.activeNodes.indexOf(voiceGain);
      if (i < 0) return;
      this.activeNodes.splice(i, 1);
      voiceGain.disconnect();
    }, Math.ceil((end - ctx.currentTime) * 1000) + 100);
    this.playStartCtxTime = now;
    this.playDuration = end - now;
    this.isPlayingFlag = true;
    return this.playDuration;
  }

  private playMidiAsset(ctx: AudioContext, asset: CustomSfxAsset, now: number): number {
    const notes = asset.midiNotes || [];
    const speed = Math.max(0.25, Math.min(4, asset.midiSpeed || 1));
    const trimStart = Math.max(0, asset.midiTrimStart || 0);
    const rawMax = notes.reduce(
      (m, n) => (Number.isFinite(n.start) && Number.isFinite(n.duration) && n.duration > 0 ? Math.max(m, n.start + n.duration) : m),
      0.5
    );
    const trimEnd = Math.max(trimStart + 0.1, Number.isFinite(asset.midiTrimEnd) ? asset.midiTrimEnd! : rawMax);
    const muted = new Set(asset.midiMutedTracks || []);
    const timbre = asset.midiTimbre || 'custom';
    const vol = Math.max(0.05, Math.min(1, asset.volume ?? 0.75)) * 0.26;

    const scheduled: AudioNode[] = [];
    this.activeMidiNodes = scheduled;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.max(300, Math.min(18000, asset.filterHz || 11000)), now);
    filter.connect(this.masterGain!);
    scheduled.push(filter);

    const customWave = timbre === 'custom' ? createPeriodicWaveFromSamples(ctx, asset.wave) : null;
    let maxPlayEnd = 0;
    let maxNodeEnd = 0.15;

    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (muted.has(n.track)) continue;
      if (!Number.isFinite(n.start) || !Number.isFinite(n.duration) || !Number.isFinite(n.pitch)) continue;
      if (n.duration <= 0) continue;
      if (n.start + n.duration < trimStart || n.start > trimEnd) continue;

      const clampedPitch = Math.max(0, Math.min(127, n.pitch));
      const vel = Number.isFinite(n.velocity) ? Math.max(0, n.velocity) : 0;
      const relStart = Math.max(0, n.start - trimStart) / speed;
      const relDur = Math.max(0.03, Math.min(n.duration, trimEnd - Math.max(n.start, trimStart)) / speed);
      const t0 = now + relStart;
      const t1 = t0 + relDur;
      if (relStart + relDur > maxPlayEnd) maxPlayEnd = relStart + relDur;

      if (n.channel === 9) {
        // Synthesize GM percussion hit (kick / snare / hihat)
        this.scheduleMidiDrum(ctx, filter, clampedPitch, t0, vel * vol * 1.4);
        if (relStart + 0.16 > maxNodeEnd) maxNodeEnd = relStart + 0.16;
        continue;
      }

      const freq = midiNoteToFreq(clampedPitch);
      if (!Number.isFinite(freq) || freq <= 0) continue;

      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      if (customWave) {
        osc.setPeriodicWave(customWave);
      } else if (timbre === 'chiptune') {
        osc.type = n.channel % 2 === 0 ? 'square' : 'triangle';
      } else if (timbre === 'bell') {
        osc.type = 'sine';
      } else if (timbre === 'piano') {
        osc.type = 'triangle';
      } else {
        osc.type = 'sawtooth';
      }

      osc.frequency.setValueAtTime(freq, t0);
      const amp = Math.max(0.01, vel * vol);
      const release = timbre === 'bell' ? 0.16 : timbre === 'piano' ? 0.1 : 0.04;
      g.gain.setValueAtTime(0.0005, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.008);
      if (timbre === 'bell' || timbre === 'piano') {
        g.gain.exponentialRampToValueAtTime(Math.max(0.001, amp * 0.25), t1);
      } else {
        g.gain.setValueAtTime(amp * 0.85, t1);
      }
      g.gain.exponentialRampToValueAtTime(0.0005, t1 + release);

      osc.connect(g);
      g.connect(filter);
      osc.start(t0);
      osc.stop(t1 + release + 0.02);
      scheduled.push(osc, g);
      if (relStart + relDur + release + 0.02 > maxNodeEnd) maxNodeEnd = relStart + relDur + release + 0.02;
    }

    const totalDur = Math.max(0.15, maxPlayEnd + 0.08);
    if (this.midiCleanupTimer !== null) clearTimeout(this.midiCleanupTimer);
    const cleanupDelayMs = Math.max(50, Math.ceil((now + Math.max(totalDur, maxNodeEnd) - ctx.currentTime) * 1000) + 100);
    this.midiCleanupTimer = setTimeout(() => {
      this.midiCleanupTimer = null;
      if (this.activeMidiNodes !== scheduled) return;
      for (const node of scheduled) {
        try { node.disconnect(); } catch { /* ignore */ }
      }
      this.activeMidiNodes = [];
    }, cleanupDelayMs);

    this.playStartCtxTime = now;
    this.playDuration = totalDur;
    this.isPlayingFlag = true;
    return totalDur;
  }

  private scheduleMidiDrum(ctx: AudioContext, dest: AudioNode, pitch: number, t0: number, amp: number): void {
    const safeAmp = Math.max(0.01, Number.isFinite(amp) ? amp : 0.01);
    if (pitch <= 36) {
      // Kick drum
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, t0);
      osc.frequency.exponentialRampToValueAtTime(42, t0 + 0.11);
      g.gain.setValueAtTime(safeAmp, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.13);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + 0.14);
      this.activeMidiNodes.push(osc, g);
    } else if (this.noiseBuf) {
      // Snare / Hi-hat
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = pitch >= 42 ? 'highpass' : 'bandpass';
      bp.frequency.setValueAtTime(pitch >= 42 ? 6000 : 1800, t0);
      const g = ctx.createGain();
      const dur = pitch >= 42 ? 0.055 : 0.12;
      g.gain.setValueAtTime(safeAmp * 0.85, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(dest);
      src.start(t0);
      src.stop(t0 + dur + 0.02);
      this.activeMidiNodes.push(src, bp, g);
    }
  }

  public getTelemetry(): { state: PlaybackTelemetry; timeDomain: Float32Array; freqBins: Uint8Array } {
    let peak = 0;
    if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.timeBuf);
      this.analyser.getByteFrequencyData(this.freqBuf);
      for (let i = 0; i < this.timeBuf.length; i++) {
        const a = Math.abs(this.timeBuf[i]);
        if (a > peak) peak = a;
      }
    }
    let elapsed = 0;
    let playing = this.isPlayingFlag;
    if (playing && this.ctx) {
      elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
      if (elapsed >= this.playDuration + 0.05) {
        this.isPlayingFlag = false;
        playing = false;
        elapsed = this.playDuration;
      }
    }
    const progress = this.playDuration > 0 ? Math.max(0, Math.min(1, elapsed / this.playDuration)) : 0;
    return {
      state: { playing, elapsed, duration: this.playDuration, progress, peak, clipping: peak > 0.96 },
      timeDomain: this.timeBuf,
      freqBins: this.freqBuf,
    };
  }
}
