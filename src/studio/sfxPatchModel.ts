// Pure editing operations on a SoundPatch and the SFX editor's preset catalog (no DOM, no Web Audio).
import type { CustomSfxAsset } from '../../server/types';
import {
  sanitizePatch, assetToPatch, patchForAsset, MAX_PATCH_LAYERS, CURVE_POINTS,
  type SoundPatch, type PatchLayer, type ToneLayer, type Adsr, type Material,
} from '../engine/audio/patch';
import { TOY_KIT, type ToyKitId } from '../engine/audio/toyKit';
import { WAVE_SFX_PRESETS, makeWavePreset } from './sfxSynth';

export type LayerKind = 'tone' | 'body' | 'noise';

export function layerTemplate(kind: LayerKind): PatchLayer {
  if (kind === 'tone') {
    return { kind: 'tone', wave: makeWavePreset('sine'), baseFreq: 440, gain: 0.5, offset: 0, env: { attack: 0.005, decay: 0.25, sustain: 0, release: 0.05 } };
  }
  if (kind === 'body') return { kind: 'body', material: 'plastic', baseFreq: 600, decay: 0.12, gain: 0.5, offset: 0 };
  return { kind: 'noise', filter: 'bandpass', cutoff: 3000, q: 1.2, gain: 0.3, offset: 0, env: { attack: 0.001, decay: 0.03, sustain: 0, release: 0 } };
}

export function addLayer(p: SoundPatch, kind: LayerKind): boolean {
  if (p.layers.length >= MAX_PATCH_LAYERS) return false;
  p.layers.push(layerTemplate(kind));
  return true;
}

export function removeLayer(p: SoundPatch, i: number): boolean {
  if (p.layers.length <= 1 || i < 0 || i >= p.layers.length) return false;
  p.layers.splice(i, 1);
  if (p.scatter) {
    p.scatter.layers = p.scatter.layers.filter((j) => j !== i).map((j) => (j > i ? j - 1 : j));
    if (p.scatter.layers.length === 0) delete p.scatter;
  }
  return true;
}

export function moveLayer(p: SoundPatch, i: number, dir: -1 | 1): boolean {
  const j = i + dir;
  if (i < 0 || i >= p.layers.length || j < 0 || j >= p.layers.length) return false;
  const tmp = p.layers[i];
  p.layers[i] = p.layers[j];
  p.layers[j] = tmp;
  if (p.scatter) p.scatter.layers = p.scatter.layers.map((k) => (k === i ? j : k === j ? i : k));
  return true;
}

/** Samples an ADSR into the 32-point amp curve format (the peak lands exactly on a sample). */
export function adsrToCurve(env: Adsr, duration: number): number[] {
  const dur = Math.max(0.001, duration);
  const peak = Math.round((Math.min(env.attack, dur) / dur) * (CURVE_POINTS - 1));
  const relStart = dur - Math.min(env.release, dur);
  const out = new Array<number>(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const t = (i / (CURVE_POINTS - 1)) * dur;
    let v: number;
    if (i <= peak) v = peak === 0 ? 1 : i / peak;
    else if (t < env.attack + env.decay) v = 1 - (1 - env.sustain) * ((t - env.attack) / Math.max(1e-6, env.decay));
    else v = env.sustain;
    if (t > relStart && env.release > 0) v = Math.min(v, env.sustain * (1 - (t - relStart) / env.release));
    out[i] = Math.max(0, Math.min(1, v));
  }
  return out;
}

export function toneWaveSamples(wave: ToneLayer['wave']): number[] {
  return Array.isArray(wave) ? [...wave] : makeWavePreset(wave);
}

/** Editor copy of an asset; v1 wave assets get the patch they already play as (same sound). */
export function withPatch(asset: CustomSfxAsset): CustomSfxAsset {
  const copy: CustomSfxAsset = {
    ...asset,
    wave: [...(asset.wave || [])],
    pitchCurve: [...(asset.pitchCurve || [])],
    ampCurve: [...(asset.ampCurve || [])],
    midiNotes: asset.midiNotes ? asset.midiNotes.map((n) => ({ ...n })) : undefined,
    midiMutedTracks: asset.midiMutedTracks ? [...asset.midiMutedTracks] : [],
  };
  // patchForAsset sanitizes (imported place JSON is untrusted) and always returns fresh arrays/objects.
  if (asset.kind === 'wave') copy.patch = patchForAsset(asset);
  return copy;
}

export interface SfxPresetItem { id: string; label: string; patch: () => SoundPatch }

const toyLabel = (id: string) => id
  .replace(/([a-z])([A-Z])/g, '$1 $2')
  .split(' ')
  .map((w) => (w.toLowerCase() === 'ui' ? 'UI' : w[0].toUpperCase() + w.slice(1)))
  .join(' ');

const MATERIAL_FREQ: Record<Material, number> = { plastic: 600, rubber: 180, wood: 500, metal: 900 };

function materialHit(material: Material): SoundPatch {
  return sanitizePatch({
    duration: 0.3,
    layers: [
      { kind: 'body', material, baseFreq: MATERIAL_FREQ[material], decay: 0.12, gain: 0.5, offset: 0 },
      { kind: 'noise', filter: 'bandpass', cutoff: 3000, q: 1.2, gain: 0.25, offset: 0, env: { attack: 0.001, decay: 0.012, sustain: 0, release: 0 } },
    ],
    variation: { pitch: 0.06, gain: 0.15, time: 0 },
  });
}

export const SFX_PRESET_GROUPS: { title: string; items: SfxPresetItem[] }[] = [
  {
    title: 'Game sounds',
    items: (Object.keys(TOY_KIT) as ToyKitId[]).map((id) => ({ id: 'toy-' + id, label: toyLabel(id), patch: () => structuredClone(TOY_KIT[id]) })),
  },
  {
    title: 'Materials',
    items: (['plastic', 'rubber', 'wood', 'metal'] as Material[]).map((m) => ({
      id: 'mat-' + m, label: m[0].toUpperCase() + m.slice(1) + ' Hit', patch: () => materialHit(m),
    })),
  },
  {
    title: 'Classic',
    items: WAVE_SFX_PRESETS.map((p) => ({
      id: 'classic-' + p.id,
      label: p.label,
      patch: () => sanitizePatch({ ...assetToPatch(p.create()), variation: { pitch: 0.03, gain: 0.1, time: 0 } }),
    })),
  },
];
