// 100% Procedural Web Audio SFX Synthesizer (zero external audio files).
// Procedural Roadblocks soundscape with master volume scaling and 3D spatial panning/attenuation:
// jump whoosh, sword slash/lunge, rocket blast, brick clatter, reset "oof" thud,
// round chime, bounce pad boing, tile crumble, proximity interact chime, and impact thud.

import { schedulePatch, makeNoiseBuffer, type VoiceResources } from './audio/patchVoice';
import { estimatePatchDuration, type SoundPatch } from './audio/patch';
import { TOY_KIT, impactPresetForMaterial, type ToyKitId } from './audio/toyKit';

export type BusName = 'sfx' | 'ui' | 'music' | 'ambient';
export const MAX_VOICES = 40;
const BUS_NAMES: readonly BusName[] = ['sfx', 'ui', 'music', 'ambient'];

export interface PlayPatchOpts {
  bus?: BusName;
  x?: number;
  y?: number;
  z?: number;
  maxDist?: number;
  key?: string;
  cooldownMs?: number;
  gain?: number;
  pitchMul?: number;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private buses: Record<BusName, GainNode> | null = null;
  private busVolume: Record<BusName, number> = { sfx: 1, ui: 1, music: 1, ambient: 1 };
  private res: VoiceResources | null = null;
  private muted = false;
  private volume = 0.8;

  // Voice ring (preallocated): a slot is free once its end time has passed.
  private voiceEnd = new Float64Array(MAX_VOICES);
  private voiceStart = new Float64Array(MAX_VOICES);
  private voiceGains: (GainNode | null)[] = new Array<GainNode | null>(MAX_VOICES).fill(null);
  private voiceSources: (AudioScheduledSourceNode[] | null)[] = new Array<AudioScheduledSourceNode[] | null>(MAX_VOICES).fill(null);
  private cooldowns = new Map<string, number>();
  private cleanupTimers = new Set<ReturnType<typeof setTimeout>>();

  // 3D spatial listener state (updated each frame from active camera)
  private listenerX = 0;
  private listenerY = 0;
  private listenerZ = 0;
  private listenerYaw = 0;

  private scheduleTimer(fn: () => void, ms: number): void {
    const handle = setTimeout(() => {
      this.cleanupTimers.delete(handle);
      fn();
    }, ms);
    this.cleanupTimers.add(handle);
  }

  /** Creates the shared context and bus graph on demand (does not resume it). */
  public ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const w = (typeof window !== 'undefined' ? window : undefined) as
      | (typeof globalThis & { webkitAudioContext?: typeof AudioContext })
      | undefined;
    const AC = w?.AudioContext || w?.webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    this.ctx = ctx;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    limiter.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : this.volume;
    master.connect(limiter);
    this.masterGain = master;

    const buses = {} as Record<BusName, GainNode>;
    for (const name of BUS_NAMES) {
      const g = ctx.createGain();
      g.gain.value = this.busVolume[name];
      g.connect(master);
      buses[name] = g;
    }
    this.buses = buses;

    const reverb = ctx.createConvolver();
    reverb.buffer = this.makeImpulse(ctx, 1.6, 2.5);
    const reverbReturn = ctx.createGain();
    reverbReturn.gain.value = 0.35;
    reverb.connect(reverbReturn);
    reverbReturn.connect(master);

    this.noiseBuf = makeNoiseBuffer(ctx);
    this.res = { noise: this.noiseBuf, reverbIn: reverb, waves: new Map(), shapers: new Map() };
    return ctx;
  }

  public unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => this.reconcileAmbient()).catch(() => {});
    } else if (ctx.state === 'running') {
      this.reconcileAmbient();
    }
  }

  public getBus(name: BusName): AudioNode | null {
    return this.buses ? this.buses[name] : null;
  }

  public getVoiceResources(): VoiceResources | null {
    return this.res;
  }

  public setBusVolume(name: BusName, v: number): void {
    this.busVolume[name] = Math.max(0, Math.min(1, v));
    if (this.buses) this.buses[name].gain.value = this.busVolume[name];
  }

  public getBusVolume(name: BusName): number {
    return this.busVolume[name];
  }

  public activeVoiceCount(): number {
    if (!this.ctx) return 0;
    const now = this.ctx.currentTime;
    let n = 0;
    for (let i = 0; i < MAX_VOICES; i++) if (this.voiceEnd[i] > now) n++;
    return n;
  }

  /** Plays a patch; returns its scheduled duration, or 0 when skipped (muted, locked, culled, cooling down). */
  public playPatch(patch: SoundPatch, opts: PlayPatchOpts = {}): number {
    const ctx = this.ready();
    if (!ctx || !this.buses || !this.res) return 0;
    const now = ctx.currentTime;
    if (opts.key && opts.cooldownMs) {
      const last = this.cooldowns.get(opts.key);
      if (last !== undefined && (now - last) * 1000 < opts.cooldownMs) return 0;
    }
    const bus = this.buses[opts.bus ?? 'sfx'];
    const estDuration = estimatePatchDuration(patch);
    const out = opts.x === undefined || opts.y === undefined || opts.z === undefined
      ? bus
      : this.spatialOut(ctx, bus, opts.x, opts.y, opts.z, opts.maxDist ?? 115, estDuration + 0.6);
    if (!out) return 0;
    if (opts.key && opts.cooldownMs) this.cooldowns.set(opts.key, now);

    const slot = this.claimVoice(now);
    const { end, voiceGain, sources } = schedulePatch(ctx, out, patch, now + 0.005, { gain: opts.gain, pitchMul: opts.pitchMul }, this.res);
    this.voiceStart[slot] = now;
    this.voiceEnd[slot] = end;
    this.voiceGains[slot] = voiceGain;
    this.voiceSources[slot] = sources;
    return end - now;
  }

  /** Stops every voice and ambient layer but keeps the shared context alive. */
  public stopAll(): void {
    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (let i = 0; i < MAX_VOICES; i++) {
        if ((this.voiceGains[i] || this.voiceSources[i]) && this.voiceEnd[i] > now) {
          this.releaseVoice(i, now);
        } else {
          this.voiceGains[i] = null;
          this.voiceSources[i] = null;
          this.voiceEnd[i] = 0;
        }
      }
    }
    this.cooldowns.clear();
    this.stopAllAmbient();
  }

  private claimVoice(now: number): number {
    let oldest = 0;
    for (let i = 0; i < MAX_VOICES; i++) {
      if (this.voiceEnd[i] <= now) {
        this.voiceGains[i] = null;
        this.voiceSources[i] = null;
        return i;
      }
      if (this.voiceStart[i] < this.voiceStart[oldest]) oldest = i;
    }
    this.releaseVoice(oldest, now);
    return oldest;
  }

  private releaseVoice(slot: number, now: number): void {
    const g = this.voiceGains[slot];
    const srcs = this.voiceSources[slot];
    this.voiceGains[slot] = null;
    this.voiceSources[slot] = null;
    this.voiceEnd[slot] = 0;
    if (g) this.fadeOut(g, now);
    if (g || (srcs && srcs.length > 0)) {
      this.scheduleTimer(() => {
        if (srcs) {
          for (let i = 0; i < srcs.length; i++) {
            try { srcs[i].stop(); } catch { /* ignore */ }
            try { srcs[i].disconnect(); } catch { /* ignore */ }
          }
        }
        try { g?.disconnect(); } catch { /* ignore */ }
      }, 20);
    }
  }

  private fadeOut(g: GainNode, now: number): void {
    g.gain.cancelScheduledValues(now);
    g.gain.setValueAtTime(g.gain.value, now);
    g.gain.linearRampToValueAtTime(0.0001, now + 0.015);
  }

  private makeImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (!m && this.volume <= 0.001) {
      this.volume = 0.5;
    }
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
    if (!this.muted) this.reconcileAmbient();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.muted = this.volume <= 0.001;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
    if (!this.muted) this.reconcileAmbient();
  }

  public getVolume(): number {
    return this.muted ? 0 : this.volume;
  }

  public setListener(x: number, y: number, z: number, yaw: number): void {
    this.listenerX = x;
    this.listenerY = y;
    this.listenerZ = z;
    this.listenerYaw = yaw;
  }

  public dispose(): void {
    for (const handle of this.cleanupTimers) clearTimeout(handle);
    this.cleanupTimers.clear();
    this.voiceEnd.fill(0);
    this.voiceStart.fill(0);
    this.voiceGains.fill(null);
    for (let i = 0; i < MAX_VOICES; i++) {
      const srcs = this.voiceSources[i];
      if (srcs) {
        for (let j = 0; j < srcs.length; j++) {
          try { srcs[j].stop(); } catch { /* ignore */ }
          try { srcs[j].disconnect(); } catch { /* ignore */ }
        }
        this.voiceSources[i] = null;
      }
    }
    this.cooldowns.clear();
    for (const entry of this.ambientNodes.values()) {
      try { entry.src.stop(); entry.src.disconnect(); entry.filter.disconnect(); entry.gain.disconnect(); } catch { /* ignore */ }
    }
    this.ambientNodes.clear();
    this.desiredAmbient.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuf = null;
      this.buses = null;
      this.res = null;
    }
  }

  private ready(): AudioContext | null {
    if (this.muted || this.volume <= 0.001) return null;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  /**
   * Routes a positional sound into dest with 3D distance attenuation and stereo panning relative to the camera listener.
   * Returns null when the source is beyond maxDist so caller skips allocating nodes.
   */
  private spatialOut(ctx: AudioContext, dest: AudioNode, x: number, y: number, z: number, maxDist: number, durationSec: number): AudioNode | null {
    const dx = x - this.listenerX;
    const dy = y - this.listenerY;
    const dz = z - this.listenerZ;
    const dist = Math.hypot(dx, dy, dz);
    if (dist >= maxDist) return null;

    const norm = dist <= 12 ? 1.0 : Math.max(0, 1 - (dist - 12) / (maxDist - 12));
    const atten = norm * norm;
    if (atten <= 0.01) return null;

    const spatialGain = ctx.createGain();
    spatialGain.gain.value = atten;

    const horiz = Math.hypot(dx, dz);
    let pan = 0;
    if (horiz > 0.5) {
      const rx = Math.cos(this.listenerYaw);
      const rz = -Math.sin(this.listenerYaw);
      pan = Math.max(-0.92, Math.min(0.92, (dx * rx + dz * rz) / Math.max(horiz, 6)));
    }

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      panner.connect(spatialGain);
    }
    spatialGain.connect(dest);

    const cleanupMs = Math.max(120, Math.ceil((durationSec + 0.08) * 1000));
    this.scheduleTimer(() => {
      try { panner?.disconnect(); } catch { /* ignore */ }
      try { spatialGain.disconnect(); } catch { /* ignore */ }
    }, cleanupMs);

    return panner ?? spatialGain;
  }

  /** Plays a toy-kit preset; positional when x/y/z are given. */
  public playPreset(id: ToyKitId, x?: number, y?: number, z?: number, opts: Omit<PlayPatchOpts, 'x' | 'y' | 'z'> = {}): number {
    return this.playPatch(TOY_KIT[id], { ...opts, x, y, z });
  }

  public playJump(x?: number, y?: number, z?: number): void { this.playPreset('jump', x, y, z, { maxDist: 75 }); }
  public playBounce(x?: number, y?: number, z?: number): void { this.playPreset('bounce', x, y, z, { maxDist: 90 }); }
  public playSwordSlash(x?: number, y?: number, z?: number): void { this.playPreset('slash', x, y, z, { maxDist: 80 }); }
  public playSwordLunge(x?: number, y?: number, z?: number): void { this.playPreset('lunge', x, y, z, { maxDist: 85 }); }
  public playRocketLaunch(x?: number, y?: number, z?: number): void { this.playPreset('rocket', x, y, z, { maxDist: 110 }); }
  public playSlingshot(x?: number, y?: number, z?: number): void { this.playPreset('slingshot', x, y, z, { maxDist: 80 }); }
  public playExplosion(intensity = 1.0, x?: number, y?: number, z?: number): void {
    this.playPreset('explosion', x, y, z, { maxDist: 165, gain: Math.min(1, intensity), key: 'explosion', cooldownMs: 40 });
  }
  public playBrickClatter(x?: number, y?: number, z?: number): void {
    this.playPreset('clatter', x, y, z, { maxDist: 85, key: 'clatter', cooldownMs: 50 });
  }
  public playOof(x?: number, y?: number, z?: number): void { this.playPreset('death', x, y, z, { maxDist: 95 }); }
  public playTileDrop(x?: number, y?: number, z?: number): void { this.playPreset('tileDrop', x, y, z, { maxDist: 75 }); }
  public playCheckpoint(x?: number, y?: number, z?: number): void { this.playPreset('checkpoint', x, y, z, { maxDist: 110 }); }
  public playRoundChime(): void { this.playPreset('roundChime', undefined, undefined, undefined, { key: 'chime', cooldownMs: 250 }); }
  public playInteract(x?: number, y?: number, z?: number): void { this.playPreset('interact', x, y, z, { maxDist: 90 }); }

  private ambientNodes = new Map<string, { src: AudioScheduledSourceNode; gain: GainNode; filter: BiquadFilterNode }>();
  private desiredAmbient = new Map<'wind' | 'rain' | 'water' | 'neon' | 'cave', number>();

  public playFallThud(x?: number, y?: number, z?: number, pitch = 1, gainScale = 1): void {
    this.playPreset('fallThud', x, y, z, { maxDist: 90, pitchMul: pitch, gain: gainScale });
  }

  /** Velocity-proportional physical foley; the floor material picks the toy body. */
  public playImpactFoley(speed: number, mat: number, x?: number, y?: number, z?: number): void {
    const gain = Math.max(0.08, Math.min(1.0, (speed - 5) / 28));
    this.playPreset(impactPresetForMaterial(mat), x, y, z, { maxDist: 110, gain, key: 'foley', cooldownMs: 45 });
  }

  /**
   * Continuous crossfaded procedural ambient soundscape loops ('wind' | 'rain' | 'water' | 'neon' | 'cave').
   */
  public setAmbientLayer(kind: 'wind' | 'rain' | 'water' | 'neon' | 'cave', targetGain: number, fadeSec = 0.6): void {
    const clamped = Math.max(0, Math.min(0.45, targetGain));
    if (clamped <= 0.002) this.desiredAmbient.delete(kind);
    else this.desiredAmbient.set(kind, clamped);

    // Teardown must run even while muted, or a stopped layer survives into the next session.
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    let entry = this.ambientNodes.get(kind);

    if (clamped <= 0.002) {
      if (entry) {
        entry.gain.gain.cancelScheduledValues(now);
        entry.gain.gain.setValueAtTime(Math.max(0.0001, entry.gain.gain.value), now);
        entry.gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
        const old = entry;
        this.ambientNodes.delete(kind);
        this.scheduleTimer(() => {
          try { old.src.stop(); old.src.disconnect(); old.filter.disconnect(); old.gain.disconnect(); } catch { /* ignore */ }
        }, Math.ceil((fadeSec + 0.1) * 1000));
      }
      return;
    }
    if (!this.ready()) return; // creation waits; reconcileAmbient replays desiredAmbient on unlock/unmute

    if (!entry) {
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      let src: AudioScheduledSourceNode;
      if (kind === 'neon') {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(118, now);
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(260, now);
        src = osc;
      } else {
        if (!this.noiseBuf) return;
        const nsrc = ctx.createBufferSource();
        nsrc.buffer = this.noiseBuf;
        nsrc.loop = true;
        filter.type = kind === 'rain' ? 'highpass' : 'bandpass';
        filter.frequency.setValueAtTime(
          kind === 'wind' ? 380 : kind === 'rain' ? 2400 : kind === 'water' ? 680 : 190,
          now
        );
        filter.Q.value = kind === 'wind' ? 2.4 : kind === 'cave' ? 3.5 : 1.0;
        src = nsrc;
      }
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.buses ? this.buses.ambient : ctx.destination);
      src.start(now);
      entry = { src, gain, filter };
      this.ambientNodes.set(kind, entry);
    }

    entry.gain.gain.cancelScheduledValues(now);
    entry.gain.gain.setValueAtTime(Math.max(0.0001, entry.gain.gain.value), now);
    entry.gain.gain.linearRampToValueAtTime(clamped, now + fadeSec);
  }

  public reconcileAmbient(): void {
    for (const [k, g] of this.desiredAmbient.entries()) {
      this.setAmbientLayer(k, g, 0.35);
    }
  }

  public stopAllAmbient(): void {
    this.desiredAmbient.clear();
    for (const k of Array.from(this.ambientNodes.keys())) {
      this.setAmbientLayer(k as 'wind' | 'rain' | 'water' | 'neon' | 'cave', 0, 0.15);
    }
  }
}

let sharedEngine: SoundEngine | null = null;

/** The app-wide engine: one AudioContext for game, Studio and portal. */
export function getSoundEngine(): SoundEngine {
  if (!sharedEngine) sharedEngine = new SoundEngine();
  return sharedEngine;
}
