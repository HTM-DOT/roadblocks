// Schedules one SoundPatch onto Web Audio nodes. Called per triggered sound (event-driven), never per frame.

import {
  CHORUS_BASE_DELAY,
  MATERIAL_RATIOS,
  MAX_CHORUS_DEPTH,
  rollVariation,
  type Env,
  type PatchLayer,
  type SoundPatch,
  type VariationRoll,
} from './patch';

export interface VoiceResources {
  noise: AudioBuffer;
  reverbIn: AudioNode | null;
  waves: Map<number, PeriodicWave>;
  shapers: Map<number, Float32Array>;
}

export interface ScheduleOpts {
  pitchMul?: number;
  gain?: number;
  noteFreq?: number;
  holdSec?: number;
  rng?: () => number;
}

export const MAX_OSCILLATORS_PER_VOICE = 48;
export const MAX_WAVE_CACHE = 128;

const SILENT = 0.0001;
const roll: VariationRoll = { pitchMul: 1, gainMul: 1, timeOffset: 0 };
let voiceOscCount = 0;

/** Zero-allocation FNV-1a 32-bit hash for single-cycle waveform sample arrays. */
function hashWaveSamples(samples: readonly number[]): number {
  let h = 0x811c9dc5;
  const len = samples.length;
  h ^= len;
  h = Math.imul(h, 0x01000193);
  for (let i = 0; i < len; i++) {
    const q = Math.round((samples[i] || 0) * 32767) | 0;
    h ^= q & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (q >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Converts a drawn single-cycle waveform into a bandlimited PeriodicWave via DFT. */
export function createPeriodicWaveFromSamples(ctx: BaseAudioContext, samples: number[]): PeriodicWave {
  const n = Math.max(8, samples.length);
  const harmonics = Math.min(32, Math.floor(n / 2));
  const real = new Float32Array(harmonics + 1);
  const imag = new Float32Array(harmonics + 1);
  let energy = 0;
  for (let k = 1; k <= harmonics; k++) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const angle = (2 * Math.PI * k * i) / n;
      const v = samples[i] || 0;
      re += v * Math.cos(angle);
      im -= v * Math.sin(angle);
    }
    real[k] = (2 / n) * re;
    imag[k] = (2 / n) * im;
    energy += real[k] * real[k] + imag[k] * imag[k];
  }
  if (energy < 1e-6) imag[1] = 1; // fallback sine if the wave was erased
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

/** One second of white noise, shared by every noise layer. */
export function makeNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, sr, sr);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function shaperCurve(res: VoiceResources, amount: number): Float32Array {
  const key = Math.round(amount * 10);
  let c = res.shapers.get(key);
  if (!c) {
    const k = 1 + 9 * (key / 10);
    c = new Float32Array(256);
    const norm = Math.tanh(k);
    for (let i = 0; i < 256; i++) c[i] = Math.tanh(k * (i / 127.5 - 1)) / norm;
    res.shapers.set(key, c);
  }
  return c;
}

function clampFinite(v: number, lo: number, hi: number, def: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def;
}

/** Applies an envelope to `param` starting at `t`; returns the time the envelope reaches silence. */
function applyEnv(param: AudioParam, env: Env, t: number, gain: number, duration: number, hold: number): number {
  const safeT = Number.isFinite(t) ? t : 0;
  const safeDur = Math.max(0.001, Number.isFinite(duration) ? duration : 0.001);
  const safeGain = Number.isFinite(gain) ? Math.max(0, gain) : 0;
  const safeHold = Number.isFinite(hold) ? Math.max(0, hold) : 0;
  if (Array.isArray(env)) {
    if (env.length === 0) return safeT;
    if (env.length === 1) {
      const v0 = Number.isFinite(env[0]) ? env[0] : 0;
      param.setValueAtTime(Math.max(SILENT, v0 * safeGain), safeT);
      param.setValueAtTime(SILENT, safeT + safeDur);
      return safeT + safeDur;
    }
    const vals = new Float32Array(env.length);
    for (let i = 0; i < env.length; i++) {
      const ev = Number.isFinite(env[i]) ? env[i] : 0;
      vals[i] = Math.max(SILENT, ev * safeGain);
    }
    param.setValueCurveAtTime(vals, safeT, safeDur);
    param.setValueAtTime(SILENT, safeT + safeDur);
    return safeT + safeDur;
  }
  const peak = Math.max(SILENT, safeGain);
  const attackEnd = safeT + Math.max(0.001, Number.isFinite(env.attack) ? env.attack : 0.001);
  param.setValueAtTime(SILENT, safeT);
  param.linearRampToValueAtTime(peak, attackEnd);
  const decayEnd = attackEnd + Math.max(0.001, Number.isFinite(env.decay) ? env.decay : 0.001);
  const sustain = clampFinite(env.sustain, 0, 1, 0);
  if (sustain <= 0) {
    param.exponentialRampToValueAtTime(SILENT, decayEnd);
    return decayEnd;
  }
  const sus = Math.max(SILENT, peak * sustain);
  param.exponentialRampToValueAtTime(sus, decayEnd);
  const releaseStart = Math.max(decayEnd, safeT + Math.max(safeDur, safeHold));
  param.setValueAtTime(sus, releaseStart);
  const end = releaseStart + Math.max(0.005, Number.isFinite(env.release) ? env.release : 0.005);
  param.exponentialRampToValueAtTime(SILENT, end);
  return end;
}

function scheduleLayer(
  ctx: BaseAudioContext,
  dest: AudioNode,
  layer: PatchLayer,
  t: number,
  pitchMul: number,
  gainMul: number,
  duration: number,
  hold: number,
  rng: () => number,
  res: VoiceResources,
  sources: AudioScheduledSourceNode[],
): number {
  const start = (Number.isFinite(t) ? t : 0) + (Number.isFinite(layer.offset) ? Math.max(0, layer.offset) : 0);
  const safePitchMul = Number.isFinite(pitchMul) && pitchMul > 0 ? pitchMul : 1;
  const rawGain = (Number.isFinite(layer.gain) ? layer.gain : 0) * (Number.isFinite(gainMul) ? gainMul : 1);
  const gain = Number.isFinite(rawGain) ? Math.max(0, rawGain) : 0;
  const safeDur = Math.max(0.001, Number.isFinite(duration) ? duration : 0.001);
  const safeHold = Number.isFinite(hold) ? Math.max(0, hold) : 0;

  if (layer.kind === 'body') {
    const ratios = Array.isArray(layer.material) ? layer.material : MATERIAL_RATIOS[layer.material];
    let end = start;
    for (let i = 0; i < ratios.length; i++) {
      if (voiceOscCount >= MAX_OSCILLATORS_PER_VOICE) break;
      voiceOscCount++;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const freq = clampFinite(layer.baseFreq * ratios[i] * safePitchMul * (1 + (rng() * 2 - 1) * 0.015), 20, 20000, 440);
      osc.frequency.setValueAtTime(freq, start);
      const dec = Math.max(0.001, (Number.isFinite(layer.decay) ? layer.decay : 0.001) / (1 + 0.7 * i));
      g.gain.setValueAtTime(SILENT, start);
      g.gain.linearRampToValueAtTime(Math.max(SILENT, gain / (1 + 0.9 * i)), start + 0.002);
      g.gain.exponentialRampToValueAtTime(SILENT, start + 0.002 + dec);
      osc.connect(g);
      g.connect(dest);
      osc.start(start);
      osc.stop(start + 0.002 + dec + 0.05);
      sources.push(osc);
      end = Math.max(end, start + 0.002 + dec);
    }
    return end;
  }

  if (layer.kind === 'tone') {
    if (voiceOscCount >= MAX_OSCILLATORS_PER_VOICE) return start;
    voiceOscCount++;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    if (Array.isArray(layer.wave)) {
      const key = hashWaveSamples(layer.wave);
      let w = res.waves.get(key);
      if (!w) {
        w = createPeriodicWaveFromSamples(ctx, layer.wave);
        if (res.waves.size >= MAX_WAVE_CACHE) {
          const oldest = res.waves.keys().next().value;
          if (oldest !== undefined) res.waves.delete(oldest);
        }
        res.waves.set(key, w);
      }
      osc.setPeriodicWave(w);
    } else {
      osc.type = layer.wave === 'saw' ? 'sawtooth' : layer.wave;
    }
    const base = clampFinite(layer.baseFreq * safePitchMul, 20, 12000, 440);
    if (layer.pitchCurve && layer.pitchCurve.length >= 2) {
      const vals = new Float32Array(layer.pitchCurve.length);
      for (let i = 0; i < vals.length; i++) {
        const semi = Number.isFinite(layer.pitchCurve[i]) ? layer.pitchCurve[i] : 0;
        vals[i] = clampFinite(base * Math.pow(2, semi / 12), 20, 12000, base);
      }
      osc.frequency.setValueCurveAtTime(vals, start, safeDur);
    } else if (layer.pitchCurve && layer.pitchCurve.length === 1) {
      const semi = Number.isFinite(layer.pitchCurve[0]) ? layer.pitchCurve[0] : 0;
      osc.frequency.setValueAtTime(clampFinite(base * Math.pow(2, semi / 12), 20, 12000, base), start);
    } else {
      osc.frequency.setValueAtTime(base, start);
    }
    const end = applyEnv(g.gain, layer.env, start, gain, safeDur, safeHold);
    if (layer.vibrato && Number.isFinite(layer.vibrato.depth) && layer.vibrato.depth > 0 && voiceOscCount < MAX_OSCILLATORS_PER_VOICE) {
      voiceOscCount++;
      const lfo = ctx.createOscillator();
      const lg = ctx.createGain();
      const vibRate = clampFinite(layer.vibrato.rate, 0.1, 60, 6);
      const vibDepth = clampFinite(layer.vibrato.depth * safePitchMul, SILENT, 20000, SILENT);
      lfo.frequency.setValueAtTime(vibRate, start);
      lg.gain.setValueAtTime(vibDepth, start);
      lg.gain.exponentialRampToValueAtTime(SILENT, Math.max(start + 0.01, end));
      lfo.connect(lg);
      lg.connect(osc.frequency);
      lfo.start(start);
      lfo.stop(end + 0.05);
      sources.push(lfo);
    }
    osc.connect(g);
    g.connect(dest);
    osc.start(start);
    osc.stop(end + 0.05);
    sources.push(osc);
    return end;
  }

  // noise
  const src = ctx.createBufferSource();
  src.buffer = res.noise;
  src.loop = true;
  src.playbackRate.setValueAtTime(0.8 + rng() * 0.4, start);
  const f = ctx.createBiquadFilter();
  f.type = layer.filter;
  f.Q.setValueAtTime(clampFinite(layer.q, 0.0001, 30, 1), start);
  const safeCutoff = clampFinite(layer.cutoff * safePitchMul, 20, 18000, 2000);
  f.frequency.setValueAtTime(safeCutoff, start);
  const g = ctx.createGain();
  const end = applyEnv(g.gain, layer.env, start, gain, safeDur, safeHold);
  if (layer.cutoffEnd !== undefined && Number.isFinite(layer.cutoffEnd)) {
    const safeCutoffEnd = clampFinite(layer.cutoffEnd * safePitchMul, 20, 18000, safeCutoff);
    f.frequency.exponentialRampToValueAtTime(safeCutoffEnd, Math.max(start + 0.005, end));
  }
  src.connect(f);
  f.connect(g);
  g.connect(dest);
  src.start(start, rng() * 0.5);
  src.stop(end + 0.05);
  sources.push(src);
  return end;
}

function firstPitchedFreq(patch: SoundPatch): number {
  for (const l of patch.layers) if (l.kind !== 'noise') return l.baseFreq;
  return 0;
}

export function schedulePatch(
  ctx: BaseAudioContext,
  out: AudioNode,
  patch: SoundPatch,
  t: number,
  opts: ScheduleOpts,
  res: VoiceResources,
): { end: number; voiceGain: GainNode; sources: AudioScheduledSourceNode[] } {
  voiceOscCount = 0;
  const sources: AudioScheduledSourceNode[] = [];
  const rng = opts.rng ?? Math.random;
  rollVariation(patch, rng, roll);
  const optPitch = typeof opts.pitchMul === 'number' && Number.isFinite(opts.pitchMul) && opts.pitchMul > 0 ? opts.pitchMul : 1;
  const rollPitch = Number.isFinite(roll.pitchMul) && roll.pitchMul > 0 ? roll.pitchMul : 1;
  let pitchMul = rollPitch * optPitch;
  if (typeof opts.noteFreq === 'number' && Number.isFinite(opts.noteFreq) && opts.noteFreq > 0) {
    const base = firstPitchedFreq(patch);
    if (Number.isFinite(base) && base > 0) pitchMul *= opts.noteFreq / base;
  }
  if (!Number.isFinite(pitchMul) || pitchMul <= 0) pitchMul = 1;

  const gainMul = clampFinite(roll.gainMul, 0, 2, 1);
  const safeT = Number.isFinite(t) ? t : 0;
  const t0 = safeT + (Number.isFinite(roll.timeOffset) ? Math.max(0, roll.timeOffset) : 0);
  const hold = typeof opts.holdSec === 'number' && Number.isFinite(opts.holdSec) ? Math.max(0, opts.holdSec) : 0;
  const safeDuration = Math.max(0.001, Number.isFinite(patch.duration) ? patch.duration : 0.35);

  const patchVol = clampFinite(patch.volume, 0, 1, 0.75);
  const optGain = typeof opts.gain === 'number' && Number.isFinite(opts.gain) ? Math.max(0, opts.gain) : 1;
  const voiceGain = ctx.createGain();
  voiceGain.gain.setValueAtTime(clampFinite(patchVol * gainMul * optGain, 0, 4, 0), t0);
  voiceGain.connect(out);
  let head: AudioNode = voiceGain;
  let lfo: OscillatorNode | null = null;

  const ch = patch.fx.chorus;
  const chorusMix = clampFinite(ch.mix, 0, 1, 0);
  if (chorusMix > 0) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.setValueAtTime(1 - chorusMix * 0.5, t0);
    const delay = ctx.createDelay(0.05);
    delay.delayTime.setValueAtTime(CHORUS_BASE_DELAY, t0);
    if (voiceOscCount < MAX_OSCILLATORS_PER_VOICE) {
      voiceOscCount++;
      lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.setValueAtTime(clampFinite(ch.rate, 0.1, 10, 1.5), t0);
      depth.gain.setValueAtTime(clampFinite(ch.depth, 0, MAX_CHORUS_DEPTH, 0.004), t0);
      lfo.connect(depth);
      depth.connect(delay.delayTime);
      lfo.start(t0);
      sources.push(lfo);
    }
    const wet = ctx.createGain();
    wet.gain.setValueAtTime(chorusMix, t0);
    input.connect(dry);
    dry.connect(head);
    input.connect(delay);
    delay.connect(wet);
    wet.connect(head);
    head = input;
  }
  const saturation = clampFinite(patch.fx.saturation, 0, 1, 0);
  if (saturation > 0) {
    const ws = ctx.createWaveShaper();
    ws.curve = shaperCurve(res, saturation) as Float32Array<ArrayBuffer>;
    ws.connect(head);
    head = ws;
  }
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(clampFinite(patch.lowpass, 20, 20000, 12000), t0);
  lp.connect(head);

  const reverb = clampFinite(patch.fx.reverb, 0, 1, 0);
  if (reverb > 0 && res.reverbIn) {
    const send = ctx.createGain();
    send.gain.setValueAtTime(reverb, t0);
    voiceGain.connect(send);
    send.connect(res.reverbIn);
  }

  let end = t0 + safeDuration;
  const sc = patch.scatter;
  for (let i = 0; i < patch.layers.length; i++) {
    if (sc && sc.layers.includes(i)) continue;
    end = Math.max(end, scheduleLayer(ctx, lp, patch.layers[i], t0, pitchMul, 1, safeDuration, hold, rng, res, sources));
  }
  if (sc) {
    const n = sc.count[0] + Math.floor(rng() * (sc.count[1] - sc.count[0] + 1));
    let tk = t0 + (Number.isFinite(sc.delay) ? Math.max(0, sc.delay) : 0);
    for (let k = 0; k < n; k++) {
      const rawPm = pitchMul * (sc.pitch[0] + rng() * (sc.pitch[1] - sc.pitch[0]));
      const pm = Number.isFinite(rawPm) && rawPm > 0 ? rawPm : pitchMul;
      const rawGm = 1 / (1 + (Number.isFinite(sc.gainFalloff) ? Math.max(0, sc.gainFalloff) : 0) * k);
      const gm = Number.isFinite(rawGm) ? Math.max(0, rawGm) : 1;
      for (const idx of sc.layers) {
        end = Math.max(end, scheduleLayer(ctx, lp, patch.layers[idx], tk, pm, gm, safeDuration, hold, rng, res, sources));
      }
      const step = sc.interval[0] + rng() * (sc.interval[1] - sc.interval[0]);
      tk += Number.isFinite(step) ? Math.max(0, step) : 0.04;
    }
  }
  lfo?.stop(end + 0.05);
  return { end, voiceGain, sources };
}
