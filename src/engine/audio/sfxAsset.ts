// Validation of a place's custom SFX list at the trust boundary (server save) — pure, shared with the client.
import type { CustomSfxAsset } from '../../../server/types';
import { sanitizePatch, num, resample, WAVE_SAMPLES, CURVE_POINTS } from './patch';

export const MAX_SFX_ASSETS = 32;
export const MAX_SFX_ASSET_BYTES = 65536;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function sanitizeCustomSfxList(raw: unknown): CustomSfxAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomSfxAsset[] = [];
  for (const v of raw) {
    if (out.length >= MAX_SFX_ASSETS) break;
    if (!isObj(v)) continue;
    // midi* fields pass through unchanged until the phase 4 song format replaces them.
    const a = {
      ...v,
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
    } as CustomSfxAsset;
    if (isObj(v.patch)) a.patch = sanitizePatch(v.patch);
    else delete a.patch;
    if (JSON.stringify(a).length > MAX_SFX_ASSET_BYTES) continue;
    out.push(a);
  }
  return out;
}
