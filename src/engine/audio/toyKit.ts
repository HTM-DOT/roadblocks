// The Roadblocks toy kit: every built-in sound as a SoundPatch preset.
// Rule (spec §3): plastic for actions and UI, rubber for continuous movement and bounce, metal-toy for truss.
// jump / death / step / uiClick are the spike-approved recipes (docs/superpowers/specs/assets/2026-12-02-toy-sounds-spike.html).

import { sanitizePatch, CURVE_POINTS, type SoundPatch } from './patch';

export type ToyKitId =
  | 'jump' | 'death' | 'step' | 'stepMetal' | 'land' | 'respawn' | 'equip'
  | 'uiClick' | 'uiOpen' | 'uiClose' | 'uiNotify' | 'uiPurchase' | 'uiError'
  | 'bounce' | 'slash' | 'lunge' | 'rocket' | 'slingshot' | 'explosion'
  | 'clatter' | 'tileDrop' | 'checkpoint' | 'roundChime' | 'interact' | 'fallThud'
  | 'impactPlastic' | 'impactSmooth' | 'impactMetal' | 'impactNeon' | 'splash';

const env = (decay: number, attack = 0.002) => ({ attack, decay, sustain: 0, release: 0 });
/** Pitch curve gliding linearly in semitones from `a` to `b`. */
const glide = (a: number, b: number) => Array.from({ length: CURVE_POINTS }, (_, i) => +(a + ((b - a) * i) / (CURVE_POINTS - 1)).toFixed(2));
const SMALL_PLASTIC = [1, 1.59, 2.14];
const chime = (freqs: number[], step: number, decay: number, gain: number) =>
  freqs.map((f, i) => ({ kind: 'body', material: 'plastic', baseFreq: f, decay, gain, offset: +(i * step).toFixed(3) }));

const RAW: Record<ToyKitId, unknown> = {
  // --- spike-approved ---
  jump: {
    duration: 0.11, volume: 0.9, variation: { pitch: 0.08, gain: 0.15 },
    layers: [
      { kind: 'noise', filter: 'bandpass', cutoff: 3200, q: 1.3, gain: 0.35, env: env(0.012) },
      { kind: 'body', material: 'plastic', baseFreq: 720, decay: 0.07, gain: 0.18 },
      { kind: 'tone', wave: 'triangle', baseFreq: 300, pitchCurve: glide(0, 14.7), offset: 0.01, gain: 0.07, env: env(0.1) },
    ],
  },
  death: {
    duration: 0.45, volume: 0.9, variation: { pitch: 0.05, gain: 0.1 },
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 220, decay: 0.12, gain: 0.25 },
      { kind: 'noise', filter: 'bandpass', cutoff: 1800, q: 0.9, gain: 0.25, env: env(0.03) },
      { kind: 'body', material: 'plastic', baseFreq: 1100, decay: 0.04, gain: 0.12 },
    ],
    scatter: { layers: [2], count: [5, 7], delay: 0.04, interval: [0.035, 0.07], pitch: [0.6, 1.45], gainFalloff: 0.25 },
  },
  step: {
    duration: 0.08, volume: 0.55, variation: { pitch: 0.1, gain: 0.25, time: 0.005 },
    layers: [
      { kind: 'tone', wave: 'sine', baseFreq: 120, pitchCurve: glide(0, -8.1), gain: 0.2, env: env(0.06) },
      { kind: 'noise', filter: 'bandpass', cutoff: 600, cutoffEnd: 1500, q: 2, gain: 0.07, env: env(0.04) },
    ],
  },
  uiClick: {
    duration: 0.08, volume: 0.55, variation: { pitch: 0.04, gain: 0.1 },
    layers: [
      { kind: 'body', material: SMALL_PLASTIC, baseFreq: 2200, decay: 0.015, gain: 0.12 },
      { kind: 'noise', filter: 'bandpass', cutoff: 5000, q: 1, gain: 0.12, env: env(0.004) },
      { kind: 'body', material: SMALL_PLASTIC, baseFreq: 1700, decay: 0.02, gain: 0.09, offset: 0.035 },
    ],
  },

  // --- movement & player ---
  stepMetal: {
    duration: 0.1, volume: 0.5, variation: { pitch: 0.08, gain: 0.25, time: 0.005 },
    layers: [
      { kind: 'tone', wave: 'sine', baseFreq: 140, pitchCurve: glide(0, -6), gain: 0.14, env: env(0.05) },
      { kind: 'body', material: 'metal', baseFreq: 900, decay: 0.05, gain: 0.05 },
      { kind: 'noise', filter: 'bandpass', cutoff: 2500, q: 3, gain: 0.05, env: env(0.02) },
    ],
  },
  land: {
    duration: 0.22, volume: 0.8, variation: { pitch: 0.08, gain: 0.1 },
    layers: [
      { kind: 'tone', wave: 'sine', baseFreq: 110, pitchCurve: glide(0, -10), gain: 0.3, env: env(0.12) },
      { kind: 'noise', filter: 'lowpass', cutoff: 900, q: 0.7, gain: 0.2, env: env(0.05) },
      { kind: 'body', material: 'rubber', baseFreq: 160, decay: 0.08, gain: 0.12 },
    ],
  },
  // A soft breathy "shh": sibilant-band noise that swells in and fades (user-tuned 2026-12-02).
  respawn: {
    duration: 0.55, volume: 0.6, variation: { pitch: 0.05, gain: 0.1 }, fx: { reverb: 0.2 },
    layers: [
      { kind: 'noise', filter: 'bandpass', cutoff: 2600, cutoffEnd: 5200, q: 0.8, gain: 0.32, offset: 0, env: env(0.36, 0.13) },
      { kind: 'noise', filter: 'highpass', cutoff: 6500, q: 0.7, gain: 0.08, offset: 0.02, env: env(0.25, 0.1) },
    ],
  },
  equip: {
    duration: 0.1, volume: 0.6, variation: { pitch: 0.06, gain: 0.1 },
    layers: [
      { kind: 'noise', filter: 'bandpass', cutoff: 3000, q: 1.2, gain: 0.25, env: env(0.01) },
      { kind: 'body', material: 'plastic', baseFreq: 600, decay: 0.04, gain: 0.16 },
      { kind: 'body', material: 'plastic', baseFreq: 900, decay: 0.03, gain: 0.1, offset: 0.04 },
    ],
  },

  // --- UI ---
  uiOpen: {
    duration: 0.18, volume: 0.5, variation: { pitch: 0.03 },
    layers: [
      { kind: 'body', material: SMALL_PLASTIC, baseFreq: 1200, decay: 0.04, gain: 0.1 },
      { kind: 'tone', wave: 'sine', baseFreq: 520, pitchCurve: glide(0, 7), offset: 0.01, gain: 0.08, env: env(0.1) },
    ],
  },
  uiClose: {
    duration: 0.18, volume: 0.5, variation: { pitch: 0.03 },
    layers: [
      { kind: 'body', material: SMALL_PLASTIC, baseFreq: 900, decay: 0.04, gain: 0.1 },
      { kind: 'tone', wave: 'sine', baseFreq: 520, pitchCurve: glide(0, -7), offset: 0.01, gain: 0.08, env: env(0.1) },
    ],
  },
  uiNotify: {
    duration: 0.4, volume: 0.55, variation: { pitch: 0.02 }, fx: { reverb: 0.2 },
    layers: chime([1047, 1568], 0.09, 0.22, 0.11),
  },
  uiPurchase: {
    duration: 0.55, volume: 0.6, variation: { pitch: 0.02 }, fx: { reverb: 0.25 },
    layers: chime([1047, 1319, 1568, 2093], 0.07, 0.25, 0.1),
  },
  uiError: {
    duration: 0.25, volume: 0.5, lowpass: 2500, variation: { pitch: 0.03 },
    layers: [
      { kind: 'tone', wave: 'square', baseFreq: 220, pitchCurve: glide(0, -3), gain: 0.06, env: env(0.18) },
      { kind: 'body', material: 'rubber', baseFreq: 180, decay: 0.1, gain: 0.15 },
    ],
  },

  // --- tools & world ---
  bounce: {
    duration: 0.3, volume: 0.8, variation: { pitch: 0.07, gain: 0.1 }, fx: { saturation: 0.3 },
    layers: [
      { kind: 'tone', wave: 'sine', baseFreq: 170, pitchCurve: glide(0, 20.6), vibrato: { rate: 27, depth: 60 }, gain: 0.22, env: env(0.28, 0.004) },
      { kind: 'tone', wave: 'sine', baseFreq: 110, gain: 0.12, env: env(0.05) },
    ],
  },
  slash: {
    duration: 0.16, volume: 0.75, variation: { pitch: 0.08, gain: 0.1 },
    layers: [
      { kind: 'noise', filter: 'bandpass', cutoff: 2600, cutoffEnd: 800, q: 2, gain: 0.22, env: env(0.14) },
      { kind: 'body', material: 'plastic', baseFreq: 1400, decay: 0.03, gain: 0.08, offset: 0.1 },
    ],
  },
  lunge: {
    duration: 0.24, volume: 0.75, variation: { pitch: 0.07, gain: 0.1 },
    layers: [
      { kind: 'noise', filter: 'bandpass', cutoff: 3000, cutoffEnd: 700, q: 2, gain: 0.22, env: env(0.2) },
      { kind: 'tone', wave: 'triangle', baseFreq: 900, pitchCurve: glide(0, -18), gain: 0.05, env: env(0.18) },
      { kind: 'body', material: 'plastic', baseFreq: 1200, decay: 0.04, gain: 0.1, offset: 0.17 },
    ],
  },
  rocket: {
    duration: 0.4, volume: 0.8, variation: { pitch: 0.06, gain: 0.1 },
    layers: [
      { kind: 'noise', filter: 'lowpass', cutoff: 1600, cutoffEnd: 350, q: 0.8, gain: 0.3, env: env(0.35, 0.01) },
      { kind: 'tone', wave: 'triangle', baseFreq: 220, pitchCurve: glide(0, -12), gain: 0.06, env: env(0.3) },
      { kind: 'body', material: 'plastic', baseFreq: 300, decay: 0.06, gain: 0.12 },
    ],
  },
  slingshot: {
    duration: 0.12, volume: 0.7, variation: { pitch: 0.08, gain: 0.1 },
    layers: [
      { kind: 'tone', wave: 'triangle', baseFreq: 640, pitchCurve: glide(0, -17), gain: 0.14, env: env(0.09) },
      { kind: 'body', material: 'rubber', baseFreq: 260, decay: 0.05, gain: 0.12 },
      { kind: 'noise', filter: 'bandpass', cutoff: 1800, q: 1, gain: 0.1, env: env(0.01) },
    ],
  },
  explosion: {
    duration: 0.7, volume: 1, variation: { pitch: 0.05, gain: 0.1 }, fx: { saturation: 0.2, reverb: 0.2 },
    layers: [
      { kind: 'noise', filter: 'lowpass', cutoff: 900, cutoffEnd: 90, q: 0.7, gain: 0.45, env: env(0.6) },
      { kind: 'tone', wave: 'sine', baseFreq: 118, pitchCurve: glide(0, -21), gain: 0.4, env: env(0.42) },
      { kind: 'body', material: 'plastic', baseFreq: 700, decay: 0.05, gain: 0.1 },
    ],
    scatter: { layers: [2], count: [4, 6], delay: 0.05, interval: [0.03, 0.07], pitch: [0.6, 1.6], gainFalloff: 0.3 },
  },
  clatter: {
    duration: 0.06, volume: 0.4, variation: { pitch: 0.25, gain: 0.3 },
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 900, decay: 0.03, gain: 0.2 },
      { kind: 'noise', filter: 'bandpass', cutoff: 3500, q: 1.5, gain: 0.12, env: env(0.006) },
    ],
  },
  tileDrop: {
    duration: 0.14, volume: 0.55, variation: { pitch: 0.1, gain: 0.1 },
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 520, decay: 0.08, gain: 0.18 },
      { kind: 'noise', filter: 'bandpass', cutoff: 1500, q: 1, gain: 0.12, env: env(0.02) },
    ],
  },
  checkpoint: {
    duration: 0.45, volume: 0.6, variation: { pitch: 0.02 }, fx: { reverb: 0.2 },
    layers: chime([523, 659, 784], 0.065, 0.22, 0.12),
  },
  roundChime: {
    duration: 0.6, volume: 0.6, variation: { pitch: 0.02 }, fx: { reverb: 0.3 },
    layers: chime([440, 554, 659, 880], 0.08, 0.3, 0.11),
  },
  interact: {
    duration: 0.22, volume: 0.55, variation: { pitch: 0.03 },
    layers: chime([587, 880], 0.055, 0.14, 0.12),
  },
  fallThud: {
    duration: 0.2, volume: 0.85, variation: { pitch: 0.06, gain: 0.1 },
    layers: [
      { kind: 'tone', wave: 'sine', baseFreq: 140, pitchCurve: glide(0, -19), gain: 0.3, env: env(0.16) },
      { kind: 'noise', filter: 'lowpass', cutoff: 700, q: 0.7, gain: 0.18, env: env(0.04) },
      { kind: 'body', material: 'plastic', baseFreq: 180, decay: 0.06, gain: 0.12 },
    ],
  },
  impactPlastic: {
    duration: 0.12, volume: 0.7, variation: { pitch: 0.12, gain: 0.15 },
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 320, decay: 0.09, gain: 0.2 },
      { kind: 'noise', filter: 'bandpass', cutoff: 1850, q: 1.5, gain: 0.14, env: env(0.06) },
    ],
  },
  impactSmooth: {
    duration: 0.12, volume: 0.7, variation: { pitch: 0.1, gain: 0.15 },
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 180, decay: 0.1, gain: 0.22 },
      { kind: 'noise', filter: 'bandpass', cutoff: 900, q: 1.5, gain: 0.14, env: env(0.06) },
    ],
  },
  impactMetal: {
    duration: 0.28, volume: 0.65, variation: { pitch: 0.08, gain: 0.15 },
    layers: [
      { kind: 'body', material: 'metal', baseFreq: 520, decay: 0.24, gain: 0.14 },
      { kind: 'noise', filter: 'bandpass', cutoff: 3400, q: 4, gain: 0.12, env: env(0.06) },
    ],
  },
  impactNeon: {
    duration: 0.14, volume: 0.65, variation: { pitch: 0.1, gain: 0.15 },
    layers: [
      { kind: 'body', material: 'plastic', baseFreq: 420, decay: 0.1, gain: 0.18 },
      { kind: 'tone', wave: 'sine', baseFreq: 1200, pitchCurve: glide(0, -5), gain: 0.04, env: env(0.08) },
      { kind: 'noise', filter: 'bandpass', cutoff: 2500, q: 2, gain: 0.1, env: env(0.04) },
    ],
  },
  splash: {
    duration: 0.34, volume: 0.72, variation: { pitch: 0.1, gain: 0.12 },
    layers: [
      { kind: 'noise', filter: 'bandpass', cutoff: 950, q: 1.3, gain: 0.24, env: env(0.28, 0.01) },
      { kind: 'noise', filter: 'highpass', cutoff: 2400, q: 0.9, gain: 0.12, env: env(0.18, 0.006) },
      { kind: 'tone', wave: 'sine', baseFreq: 340, pitchCurve: glide(-5, 9), gain: 0.10, env: env(0.16, 0.008) },
    ],
  },
};

export const TOY_KIT = Object.fromEntries(
  (Object.keys(RAW) as ToyKitId[]).map((id) => [id, sanitizePatch(RAW[id])]),
) as Record<ToyKitId, SoundPatch>;

// Brick material ids, matching MAT_SMOOTH / MAT_NEON / MAT_TRUSS in physics.ts (not imported to keep this module pure data).
const MAT_SMOOTH = 1;
const MAT_NEON = 2;
const MAT_TRUSS = 4;

export function impactPresetForMaterial(mat: number): ToyKitId {
  if (mat === MAT_TRUSS) return 'impactMetal';
  if (mat === MAT_NEON) return 'impactNeon';
  if (mat === MAT_SMOOTH) return 'impactSmooth';
  return 'impactPlastic';
}
