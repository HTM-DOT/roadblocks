// Validation of a place's custom SFX list at the trust boundary (server save) — pure, shared with the client.
import type { CustomSfxAsset, CustomSfxNote } from '../../../server/types';
import { sanitizePatch, num, resample, WAVE_SAMPLES, CURVE_POINTS } from './patch';

export const MAX_SFX_ASSETS = 32;
export const MAX_SFX_ASSET_BYTES = 65536;
const MAX_MIDI_NOTES = 2048;
const MIDI_TIMBRES: ReadonlySet<string> = new Set(['custom', 'chiptune', 'synth', 'bell', 'piano']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function sanitizeMidiNotes(raw: unknown): CustomSfxNote[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_MIDI_NOTES) return null;
  const notes: CustomSfxNote[] = [];
  for (let i = 0; i < raw.length; i++) {
    const n = raw[i];
    if (!isObj(n)) continue;
    notes.push({
      pitch: Math.round(num(n.pitch, 0, 127, 60)),
      start: num(n.start, 0, 600, 0),
      duration: num(n.duration, 0.01, 60, 0.25),
      velocity: num(n.velocity, 0, 1, 0.8),
      channel: Math.round(num(n.channel, 0, 15, 0)),
      track: Math.round(num(n.track, 0, 63, 0)),
    });
  }
  return notes;
}

export function sanitizeCustomSfxList(raw: unknown): CustomSfxAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomSfxAsset[] = [];
  for (const v of raw) {
    if (out.length >= MAX_SFX_ASSETS) break;
    if (!isObj(v)) continue;
    const a: CustomSfxAsset = {
      id: String(v.id ?? '').slice(0, 32) || 'sfx-' + out.length,
      name: String(v.name ?? '').slice(0, 32),
      kind: v.kind === 'midi' ? 'midi' : 'wave',
      wave: resample(v.wave, WAVE_SAMPLES, -1, 1, 0),
      pitchCurve: resample(v.pitchCurve, CURVE_POINTS, -24, 24, 0),
      ampCurve: resample(v.ampCurve, CURVE_POINTS, 0, 1, 0),
      baseFreq: num(v.baseFreq, 20, 12000, 440),
      duration: num(v.duration, 0.02, 5, 0.35),
      noiseMix: num(v.noiseMix, 0, 1, 0),
      filterHz: num(v.filterHz, 200, 18000, 10000),
      volume: num(v.volume, 0, 1, 0.75),
    };
    if (Array.isArray(v.midiNotes)) {
      const notes = sanitizeMidiNotes(v.midiNotes);
      if (notes === null) continue;
      a.midiNotes = notes;
    }
    if (typeof v.midiBpm === 'number' && Number.isFinite(v.midiBpm)) {
      a.midiBpm = num(v.midiBpm, 20, 400, 120);
    }
    if (typeof v.midiSpeed === 'number' && Number.isFinite(v.midiSpeed)) {
      a.midiSpeed = num(v.midiSpeed, 0.25, 4, 1);
    }
    if (typeof v.midiTrimStart === 'number' && Number.isFinite(v.midiTrimStart)) {
      a.midiTrimStart = num(v.midiTrimStart, 0, 600, 0);
    }
    if (typeof v.midiTrimEnd === 'number' && Number.isFinite(v.midiTrimEnd)) {
      a.midiTrimEnd = num(v.midiTrimEnd, 0, 600, 0);
    }
    if (a.midiTrimStart !== undefined && a.midiTrimEnd !== undefined && a.midiTrimStart >= a.midiTrimEnd) {
      delete a.midiTrimStart;
      delete a.midiTrimEnd;
    }
    if (Array.isArray(v.midiMutedTracks)) {
      a.midiMutedTracks = v.midiMutedTracks
        .filter((t): t is number => typeof t === 'number' && Number.isInteger(t) && t >= 0 && t < 64)
        .slice(0, 64);
    }
    if (typeof v.midiTimbre === 'string' && MIDI_TIMBRES.has(v.midiTimbre)) {
      a.midiTimbre = v.midiTimbre as CustomSfxAsset['midiTimbre'];
    }
    if (isObj(v.patch)) a.patch = sanitizePatch(v.patch);
    if (JSON.stringify(a).length > MAX_SFX_ASSET_BYTES) continue;
    out.push(a);
  }
  return out;
}
