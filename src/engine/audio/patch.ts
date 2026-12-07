// SoundPatch: the one data format for every sound (built-in toy kit, creator SFX, music instruments).
// Pure data + pure helpers; no Web Audio here so it runs in Node tests and on the server.

import type { CustomSfxAsset } from '../../../server/types';

export const WAVE_SAMPLES = 64;
export const CURVE_POINTS = 32;
export const MAX_PATCH_LAYERS = 4;
export const CHORUS_BASE_DELAY = 0.012;
export const MAX_CHORUS_DEPTH = 0.011;

export type Material = 'plastic' | 'rubber' | 'wood' | 'metal';

export const MATERIAL_RATIOS: Record<Material, readonly number[]> = {
  plastic: [1, 1.59, 2.14, 2.92, 3.6],
  rubber: [1, 1.5, 2.05],
  wood: [1, 2.76, 5.4, 8.93],
  metal: [1, 2.32, 4.25, 6.63],
};

export interface Adsr { attack: number; decay: number; sustain: number; release: number }
export type Env = Adsr | number[];
export type NamedWave = 'sine' | 'square' | 'saw' | 'triangle';

export interface ToneLayer {
  kind: 'tone';
  wave: NamedWave | number[];
  baseFreq: number;
  pitchCurve?: number[];
  vibrato?: { rate: number; depth: number };
  gain: number;
  offset: number;
  env: Env;
}

export interface BodyLayer {
  kind: 'body';
  material: Material | number[];
  baseFreq: number;
  decay: number;
  gain: number;
  offset: number;
}

export interface NoiseLayer {
  kind: 'noise';
  filter: 'lowpass' | 'highpass' | 'bandpass';
  cutoff: number;
  cutoffEnd?: number;
  q: number;
  gain: number;
  offset: number;
  env: Env;
}

export type PatchLayer = ToneLayer | BodyLayer | NoiseLayer;

export interface PatchScatter {
  layers: number[];
  count: [number, number];
  delay: number;
  interval: [number, number];
  pitch: [number, number];
  gainFalloff: number;
}

export interface SoundPatch {
  v: 2;
  duration: number;
  lowpass: number;
  volume: number;
  layers: PatchLayer[];
  fx: { saturation: number; chorus: { mix: number; rate: number; depth: number }; reverb: number };
  variation: { pitch: number; gain: number; time: number };
  scatter?: PatchScatter;
}

export interface VariationRoll { pitchMul: number; gainMul: number; timeOffset: number }

// --- sanitizing ---

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function num(v: unknown, min: number, max: number, def: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : def;
  return Math.max(min, Math.min(max, n));
}

export function resample(src: unknown, len: number, min: number, max: number, def: number): number[] {
  const arr = Array.isArray(src) ? src : [];
  const out = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    const v = arr.length === 0 ? def : arr[Math.min(arr.length - 1, Math.floor((i * arr.length) / len))];
    out[i] = num(v, min, max, def);
  }
  return out;
}

const NAMED_WAVES: readonly string[] = ['sine', 'square', 'saw', 'triangle'];
const FILTERS: readonly string[] = ['lowpass', 'highpass', 'bandpass'];

function sanitizeEnv(v: unknown, def: Adsr): Env {
  if (Array.isArray(v)) return v.length === 0 ? { ...def } : resample(v, CURVE_POINTS, 0, 1, 0);
  const o = isObj(v) ? v : {};
  return {
    attack: num(o.attack, 0, 2, def.attack),
    decay: num(o.decay, 0.001, 5, def.decay),
    sustain: num(o.sustain, 0, 1, def.sustain),
    release: num(o.release, 0, 5, def.release),
  };
}

const DEFAULT_ENV: Adsr = { attack: 0.002, decay: 0.25, sustain: 0, release: 0 };

function sanitizeLayer(v: unknown): PatchLayer | null {
  if (!isObj(v)) return null;
  const gain = num(v.gain, 0, 1.5, 0.5);
  const offset = num(v.offset, 0, 2, 0);
  if (v.kind === 'tone') {
    const wave: NamedWave | number[] = Array.isArray(v.wave)
      ? resample(v.wave, WAVE_SAMPLES, -1, 1, 0)
      : (NAMED_WAVES.includes(v.wave as string) ? (v.wave as NamedWave) : 'sine');
    const layer: ToneLayer = { kind: 'tone', wave, baseFreq: num(v.baseFreq, 20, 12000, 440), gain, offset, env: sanitizeEnv(v.env, DEFAULT_ENV) };
    if (Array.isArray(v.pitchCurve)) layer.pitchCurve = resample(v.pitchCurve, CURVE_POINTS, -24, 24, 0);
    if (isObj(v.vibrato)) layer.vibrato = { rate: num(v.vibrato.rate, 0.1, 60, 6), depth: num(v.vibrato.depth, 0, 2000, 0) };
    return layer;
  }
  if (v.kind === 'body') {
    const material: Material | number[] = Array.isArray(v.material)
      ? v.material.slice(0, 8).map((r) => num(r, 0.1, 32, 1))
      : ((v.material as string) in MATERIAL_RATIOS ? (v.material as Material) : 'plastic');
    return { kind: 'body', material, baseFreq: num(v.baseFreq, 20, 12000, 440), decay: num(v.decay, 0.005, 4, 0.1), gain, offset };
  }
  if (v.kind === 'noise') {
    const layer: NoiseLayer = {
      kind: 'noise',
      filter: FILTERS.includes(v.filter as string) ? (v.filter as NoiseLayer['filter']) : 'bandpass',
      cutoff: num(v.cutoff, 20, 18000, 2000),
      q: num(v.q, 0.1, 30, 1),
      gain,
      offset,
      env: sanitizeEnv(v.env, DEFAULT_ENV),
    };
    if (typeof v.cutoffEnd === 'number') layer.cutoffEnd = num(v.cutoffEnd, 20, 18000, layer.cutoff);
    return layer;
  }
  return null;
}

function pair(v: unknown, min: number, max: number, def: [number, number]): [number, number] {
  const a = Array.isArray(v) ? v : [];
  const lo = num(a[0], min, max, def[0]);
  const hi = num(a[1], min, max, def[1]);
  return lo <= hi ? [lo, hi] : [hi, lo];
}

export function sanitizePatch(input: unknown): SoundPatch {
  const o = isObj(input) ? input : {};
  const layers: PatchLayer[] = [];
  const rawLayers = Array.isArray(o.layers) ? o.layers : [];
  for (let i = 0; i < rawLayers.length && layers.length < MAX_PATCH_LAYERS; i++) {
    const l = sanitizeLayer(rawLayers[i]);
    if (l) layers.push(l);
  }
  if (layers.length === 0) {
    layers.push({ kind: 'tone', wave: 'sine', baseFreq: 440, gain: 0.5, offset: 0, env: { ...DEFAULT_ENV } });
  }
  const fx = isObj(o.fx) ? o.fx : {};
  const chorus = isObj(fx.chorus) ? fx.chorus : {};
  const variation = isObj(o.variation) ? o.variation : {};
  const patch: SoundPatch = {
    v: 2,
    duration: num(o.duration, 0.02, 5, 0.35),
    lowpass: num(o.lowpass, 200, 18000, 12000),
    volume: num(o.volume, 0, 1, 0.75),
    layers,
    fx: {
      saturation: num(fx.saturation, 0, 1, 0),
      chorus: { mix: num(chorus.mix, 0, 1, 0), rate: num(chorus.rate, 0.1, 10, 1.5), depth: num(chorus.depth, 0, MAX_CHORUS_DEPTH, 0.004) },
      reverb: num(fx.reverb, 0, 1, 0),
    },
    variation: {
      pitch: num(variation.pitch, 0, 0.5, 0),
      gain: num(variation.gain, 0, 0.9, 0),
      time: num(variation.time, 0, 0.1, 0),
    },
  };
  if (isObj(o.scatter)) {
    const s = o.scatter;
    const idx = (Array.isArray(s.layers) ? s.layers : [])
      .filter((i): i is number => typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < layers.length);
    if (idx.length > 0) {
      const count = pair(s.count, 1, 12, [3, 5]);
      patch.scatter = {
        layers: idx,
        count: [Math.round(count[0]), Math.round(count[1])],
        delay: num(s.delay, 0, 2, 0),
        interval: pair(s.interval, 0.005, 1, [0.04, 0.08]),
        pitch: pair(s.pitch, 0.1, 4, [0.8, 1.25]),
        gainFalloff: num(s.gainFalloff, 0, 2, 0.25),
      };
    }
  }
  return patch;
}

/** Converts a v1 'wave' CustomSfxAsset into a patch that sounds like today's playWaveAsset. */
export function assetToPatch(asset: CustomSfxAsset): SoundPatch {
  const noiseMix = Math.max(0, Math.min(1, asset.noiseMix || 0));
  const env = Array.isArray(asset.ampCurve) && asset.ampCurve.length ? asset.ampCurve : undefined;
  const layers: unknown[] = [];
  if (noiseMix < 0.99) {
    layers.push({
      kind: 'tone',
      wave: asset.wave,
      baseFreq: asset.baseFreq,
      pitchCurve: asset.pitchCurve,
      gain: 1 - noiseMix * 0.85,
      offset: 0,
      env,
    });
  }
  if (noiseMix > 0.01) {
    layers.push({ kind: 'noise', filter: 'lowpass', cutoff: 18000, q: 0.7, gain: noiseMix * 0.9, offset: 0, env });
  }
  return sanitizePatch({
    duration: asset.duration,
    lowpass: asset.filterHz,
    volume: asset.volume,
    layers,
  });
}

/** The patch a creator asset plays: its stored v2 patch, or the v1 fields converted. */
export function patchForAsset(asset: CustomSfxAsset): SoundPatch {
  return asset.patch ? sanitizePatch(asset.patch) : assetToPatch(asset);
}

/** Rolls per-trigger variation into `out` (no allocation). Variation only lowers loudness. */
export function rollVariation(p: SoundPatch, rng: () => number, out: VariationRoll): VariationRoll {
  out.pitchMul = 1 + p.variation.pitch * (2 * rng() - 1);
  out.gainMul = 1 - p.variation.gain * rng();
  out.timeOffset = p.variation.time * rng();
  return out;
}

function estimateLayerDuration(layer: PatchLayer, duration: number, holdSec: number): number {
  const start = layer.offset;
  if (layer.kind === 'body') {
    return start + 0.002 + layer.decay + 0.05;
  }
  const env = layer.env;
  if (Array.isArray(env)) {
    return start + duration + 0.05;
  }
  const attackEnd = start + Math.max(0.001, env.attack);
  const decayEnd = attackEnd + env.decay;
  if (env.sustain <= 0) {
    return decayEnd + 0.05;
  }
  const releaseStart = Math.max(decayEnd, start + Math.max(duration, holdSec));
  return releaseStart + Math.max(0.005, env.release) + 0.05;
}

/** Computes the worst-case end duration (in seconds) of a patch, including offsets, ADSR tails, variation, and scatter. */
export function estimatePatchDuration(patch: SoundPatch, holdSec = 0): number {
  const t0 = patch.variation.time;
  let maxEnd = t0 + patch.duration;
  const sc = patch.scatter;
  for (let i = 0; i < patch.layers.length; i++) {
    if (sc && sc.layers.includes(i)) continue;
    maxEnd = Math.max(maxEnd, t0 + estimateLayerDuration(patch.layers[i], patch.duration, holdSec));
  }
  if (sc && sc.layers.length > 0 && sc.count[1] > 0) {
    const lastGrainStart = t0 + sc.delay + Math.max(0, sc.count[1] - 1) * sc.interval[1];
    for (let k = 0; k < sc.layers.length; k++) {
      const idx = sc.layers[k];
      if (idx >= 0 && idx < patch.layers.length) {
        maxEnd = Math.max(maxEnd, lastGrainStart + estimateLayerDuration(patch.layers[idx], patch.duration, holdSec));
      }
    }
  }
  return maxEnd;
}
