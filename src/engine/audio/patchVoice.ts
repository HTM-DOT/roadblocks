// Schedules one SoundPatch onto Web Audio nodes. Called per triggered sound (event-driven), never per frame.

import {
  MATERIAL_RATIOS,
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

/** Applies an envelope to `param` starting at `t`; returns the time the envelope reaches silence. */
function applyEnv(param: AudioParam, env: Env, t: number, gain: number, duration: number, hold: number): number {
  const safeDur = Math.max(0.001, Number.isFinite(duration) ? duration : 0.001);
  if (Array.isArray(env)) {
    if (env.length === 0) return t;
    if (env.length === 1) {
      param.setValueAtTime(Math.max(SILENT, env[0] * gain), t);
      param.setValueAtTime(SILENT, t + safeDur);
      return t + safeDur;
    }
    const vals = new Float32Array(env.length);
    for (let i = 0; i < env.length; i++) vals[i] = Math.max(SILENT, env[i] * gain);
    param.setValueCurveAtTime(vals, t, safeDur);
    param.setValueAtTime(SILENT, t + safeDur);
    return t + safeDur;
  }
  const peak = Math.max(SILENT, gain);
  const attackEnd = t + Math.max(0.001, env.attack);
  param.setValueAtTime(SILENT, t);
  param.linearRampToValueAtTime(peak, attackEnd);
  const decayEnd = attackEnd + Math.max(0.001, Number.isFinite(env.decay) ? env.decay : 0.001);
  if (env.sustain <= 0) {
    param.exponentialRampToValueAtTime(SILENT, decayEnd);
    return decayEnd;
  }
  const sus = Math.max(SILENT, peak * env.sustain);
  param.exponentialRampToValueAtTime(sus, decayEnd);
  const releaseStart = Math.max(decayEnd, t + Math.max(duration, hold));
  param.setValueAtTime(sus, releaseStart);
  const end = releaseStart + Math.max(0.005, env.release);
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
  const start = t + layer.offset;
  const gain = layer.gain * gainMul;

  if (layer.kind === 'body') {
    const ratios = Array.isArray(layer.material) ? layer.material : MATERIAL_RATIOS[layer.material];
    let end = start;
    for (let i = 0; i < ratios.length; i++) {
      if (voiceOscCount >= MAX_OSCILLATORS_PER_VOICE) break;
      voiceOscCount++;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.setValueAtTime(Math.min(20000, layer.baseFreq * ratios[i] * pitchMul * (1 + (rng() * 2 - 1) * 0.015)), start);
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
    const base = layer.baseFreq * pitchMul;
    if (layer.pitchCurve) {
      const vals = new Float32Array(layer.pitchCurve.length);
      for (let i = 0; i < vals.length; i++) vals[i] = Math.max(20, Math.min(12000, base * Math.pow(2, layer.pitchCurve[i] / 12)));
      osc.frequency.setValueCurveAtTime(vals, start, duration);
    } else {
      osc.frequency.setValueAtTime(Math.max(20, Math.min(12000, base)), start);
    }
    const end = applyEnv(g.gain, layer.env, start, gain, duration, hold);
    if (layer.vibrato && layer.vibrato.depth > 0 && voiceOscCount < MAX_OSCILLATORS_PER_VOICE) {
      voiceOscCount++;
      const lfo = ctx.createOscillator();
      const lg = ctx.createGain();
      lfo.frequency.setValueAtTime(layer.vibrato.rate, start);
      lg.gain.setValueAtTime(layer.vibrato.depth * pitchMul, start);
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
  f.Q.setValueAtTime(layer.q, start);
  f.frequency.setValueAtTime(Math.min(18000, layer.cutoff * pitchMul), start);
  const g = ctx.createGain();
  const end = applyEnv(g.gain, layer.env, start, gain, duration, hold);
  if (layer.cutoffEnd !== undefined) {
    f.frequency.exponentialRampToValueAtTime(Math.max(20, Math.min(18000, layer.cutoffEnd * pitchMul)), Math.max(start + 0.005, end));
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
  let pitchMul = roll.pitchMul * (opts.pitchMul ?? 1);
  if (opts.noteFreq) {
    const base = firstPitchedFreq(patch);
    if (base > 0) pitchMul *= opts.noteFreq / base;
  }
  const gainMul = roll.gainMul;
  const t0 = t + roll.timeOffset;
  const hold = opts.holdSec ?? 0;

  const voiceGain = ctx.createGain();
  voiceGain.gain.setValueAtTime(patch.volume * gainMul * (opts.gain ?? 1), t0);
  voiceGain.connect(out);
  let head: AudioNode = voiceGain;
  let lfo: OscillatorNode | null = null;

  const ch = patch.fx.chorus;
  if (ch.mix > 0) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.setValueAtTime(1 - ch.mix * 0.5, t0);
    const delay = ctx.createDelay(0.05);
    delay.delayTime.setValueAtTime(0.012, t0);
    if (voiceOscCount < MAX_OSCILLATORS_PER_VOICE) {
      voiceOscCount++;
      lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.setValueAtTime(ch.rate, t0);
      depth.gain.setValueAtTime(ch.depth, t0);
      lfo.connect(depth);
      depth.connect(delay.delayTime);
      lfo.start(t0);
      sources.push(lfo);
    }
    const wet = ctx.createGain();
    wet.gain.setValueAtTime(ch.mix, t0);
    input.connect(dry);
    dry.connect(head);
    input.connect(delay);
    delay.connect(wet);
    wet.connect(head);
    head = input;
  }
  if (patch.fx.saturation > 0) {
    const ws = ctx.createWaveShaper();
    ws.curve = shaperCurve(res, patch.fx.saturation) as Float32Array<ArrayBuffer>;
    ws.connect(head);
    head = ws;
  }
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(patch.lowpass, t0);
  lp.connect(head);

  if (patch.fx.reverb > 0 && res.reverbIn) {
    const send = ctx.createGain();
    send.gain.setValueAtTime(patch.fx.reverb, t0);
    voiceGain.connect(send);
    send.connect(res.reverbIn);
  }

  let end = t0 + patch.duration;
  const sc = patch.scatter;
  for (let i = 0; i < patch.layers.length; i++) {
    if (sc && sc.layers.includes(i)) continue;
    end = Math.max(end, scheduleLayer(ctx, lp, patch.layers[i], t0, pitchMul, 1, patch.duration, hold, rng, res, sources));
  }
  if (sc) {
    const n = sc.count[0] + Math.floor(rng() * (sc.count[1] - sc.count[0] + 1));
    let tk = t0 + sc.delay;
    for (let k = 0; k < n; k++) {
      const pm = pitchMul * (sc.pitch[0] + rng() * (sc.pitch[1] - sc.pitch[0]));
      const gm = 1 / (1 + sc.gainFalloff * k);
      for (const idx of sc.layers) {
        end = Math.max(end, scheduleLayer(ctx, lp, patch.layers[idx], tk, pm, gm, patch.duration, hold, rng, res, sources));
      }
      tk += sc.interval[0] + rng() * (sc.interval[1] - sc.interval[0]);
    }
  }
  lfo?.stop(end + 0.05);
  return { end, voiceGain, sources };
}
