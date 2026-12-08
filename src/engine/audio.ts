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

interface SpatialVoice {
  panner: StereoPannerNode | null;
  gain: GainNode;
  x: number;
  y: number;
  z: number;
  refDist: number;
  maxDist: number;
  baseGain: number;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private buses: Record<BusName, GainNode> | null = null;
  private busVolume: Record<BusName, number> = { sfx: 1, ui: 1, music: 1, ambient: 1 };
  private res: VoiceResources | null = null;
  private muted = SoundEngine.readPersistedMuted();
  private volume = 0.8;

  private static readPersistedMuted(): boolean {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('roadblocks_audio_muted') === '1';
    } catch {
      return false;
    }
  }

  private static writePersistedMuted(m: boolean): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('roadblocks_audio_muted', m ? '1' : '0');
      }
    } catch {
      /* ignore storage errors */
    }
  }

  // Voice ring (preallocated): a slot is free once its end time has passed.
  private voiceEnd = new Float64Array(MAX_VOICES);
  private voiceStart = new Float64Array(MAX_VOICES);
  private voiceGains: (GainNode | null)[] = new Array<GainNode | null>(MAX_VOICES).fill(null);
  private voiceSources: (AudioScheduledSourceNode[] | null)[] = new Array<AudioScheduledSourceNode[] | null>(MAX_VOICES).fill(null);
  private cooldowns = new Map<string, number>();
  private cleanupTimers = new Set<ReturnType<typeof setTimeout>>();
  private activeSpatialVoices: SpatialVoice[] = [];
  private musicNode: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private pendingMusic: { buf: AudioBuffer; fadeSec: number } | null = null;

  // 3D spatial listener state (updated each frame from active camera)
  private listenerX = 0;
  private listenerY = 0;
  private listenerZ = 0;
  private listenerYaw = 0;
  private spatialAtten = 0;
  private spatialPan = 0;

  private readonly handleStateChange = (): void => {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const state = ctx.state as string;
    if (state === 'interrupted') {
      ctx.resume().then(() => this.reconcileAmbient()).catch(() => {});
    } else if (state === 'running') {
      this.reconcileAmbient();
    }
  };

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

    if (typeof ctx.addEventListener === 'function') {
      ctx.addEventListener('statechange', this.handleStateChange);
    } else {
      ctx.onstatechange = this.handleStateChange;
    }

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
    const state = ctx.state as string;
    if (state === 'suspended' || state === 'interrupted') {
      ctx.resume().then(() => this.reconcileAmbient()).catch(() => {});
    } else if (state === 'running') {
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
    if (!Number.isFinite(v)) return;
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
    const hasPos = opts.x !== undefined && opts.y !== undefined && opts.z !== undefined;
    const cooldownKey = opts.key
      ? (hasPos ? `${opts.key}@${Math.round(opts.x! / 24)},${Math.round(opts.z! / 24)}` : opts.key)
      : undefined;
    const cooldownMs = typeof opts.cooldownMs === 'number' && Number.isFinite(opts.cooldownMs) && opts.cooldownMs > 0 ? opts.cooldownMs : 0;
    if (cooldownKey && cooldownMs) {
      const until = this.cooldowns.get(cooldownKey);
      if (until !== undefined && now < until) return 0;
    }
    const bus = this.buses[opts.bus ?? 'sfx'];
    const estDuration = estimatePatchDuration(patch);
    const out = !hasPos
      ? bus
      : this.spatialOut(ctx, bus, opts.x!, opts.y!, opts.z!, opts.maxDist ?? 115, estDuration + 0.6);
    if (!out) return 0;
    if (cooldownKey && cooldownMs) {
      this.cooldowns.set(cooldownKey, now + cooldownMs / 1000);
      if (this.cooldowns.size > 64) {
        for (const [k, until] of this.cooldowns) {
          if (until <= now) this.cooldowns.delete(k);
        }
      }
    }

    const slot = this.claimVoice(now);
    const { end, voiceGain, sources } = schedulePatch(ctx, out, patch, now + 0.005, { gain: opts.gain, pitchMul: opts.pitchMul }, this.res);
    this.voiceStart[slot] = now;
    this.voiceEnd[slot] = end;
    this.voiceGains[slot] = voiceGain;
    this.voiceSources[slot] = sources;
    return end - now;
  }

  /** Plays a one-shot decoded AudioBuffer on the specified bus, with optional 3D positioning. */
  public playSampledBuffer(buf: AudioBuffer, bus: BusName = 'sfx', volume = 1, pos?: [number, number, number]): void {
    const ctx = this.ready();
    if (!ctx || !this.buses) return;
    const destBus = this.buses[bus];
    const duration = Number.isFinite(buf.duration) && buf.duration > 0 ? Math.max(0.05, buf.duration) : 0.5;
    const out = pos
      ? this.spatialOut(ctx, destBus, pos[0], pos[1], pos[2], 115, duration + 0.1)
      : destBus;
    if (!out) return;

    const now = ctx.currentTime;
    const slot = this.claimVoice(now);
    const gain = ctx.createGain();
    const vol = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    gain.gain.setValueAtTime(vol, now);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(gain);
    gain.connect(out);
    src.start(now);

    this.voiceStart[slot] = now;
    this.voiceEnd[slot] = now + duration;
    this.voiceGains[slot] = gain;
    this.voiceSources[slot] = [src];
  }

  /** Plays a looping music buffer on the 'music' bus, crossfading cleanly from any active music track. */
  public playMusicBuffer(buf: AudioBuffer, fadeSec = 0.5): void {
    const fade = Number.isFinite(fadeSec) ? Math.max(0, fadeSec) : 0;
    const ctx = this.ready();
    if (!ctx || !this.buses) {
      this.pendingMusic = { buf, fadeSec: fade };
      return;
    }
    this.pendingMusic = null;
    if (this.musicNode) {
      this.stopMusic(fade);
    }

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    if (fade > 0.001) {
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(1, now + fade);
    } else {
      gain.gain.setValueAtTime(1, now);
    }
    src.connect(gain);
    gain.connect(this.buses.music);
    src.start(now);
    this.musicNode = { src, gain };
  }

  /** Stops and disconnects the active looping music track, optionally fading out over fadeSec. */
  public stopMusic(fadeSec = 0.3): void {
    this.pendingMusic = null;
    const current = this.musicNode;
    if (!current) return;
    this.musicNode = null;
    const ctx = this.ctx;
    const fade = Number.isFinite(fadeSec) ? Math.max(0, fadeSec) : 0;
    if (!ctx || fade <= 0.001) {
      try { current.src.stop(); } catch { /* ignore */ }
      try { current.src.disconnect(); } catch { /* ignore */ }
      try { current.gain.disconnect(); } catch { /* ignore */ }
      return;
    }
    const now = ctx.currentTime;
    current.gain.gain.cancelScheduledValues(now);
    const curMusicGain = Number.isFinite(current.gain.gain.value) ? current.gain.gain.value : 0.0001;
    current.gain.gain.setValueAtTime(Math.max(0.0001, curMusicGain), now);
    current.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
    this.scheduleTimer(() => {
      try { current.src.stop(); } catch { /* ignore */ }
      try { current.src.disconnect(); } catch { /* ignore */ }
      try { current.gain.disconnect(); } catch { /* ignore */ }
    }, Math.ceil((fade + 0.05) * 1000));
  }

  /** Stops every voice, music track, and ambient layer but keeps the shared context alive. */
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
    const spatialToDisconnect = this.activeSpatialVoices.slice();
    this.activeSpatialVoices.length = 0;
    if (spatialToDisconnect.length > 0) {
      const disconnectSpatial = () => {
        for (let i = 0; i < spatialToDisconnect.length; i++) {
          const v = spatialToDisconnect[i];
          try { v.panner?.disconnect(); } catch { /* ignore */ }
          try { v.gain.disconnect(); } catch { /* ignore */ }
        }
      };
      if (this.ctx) {
        this.scheduleTimer(disconnectSpatial, 20);
      } else {
        disconnectSpatial();
      }
    }
    this.cooldowns.clear();
    this.stopMusic(0.15);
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
    const cur = Number.isFinite(g.gain.value) ? Math.max(0, g.gain.value) : 0;
    g.gain.cancelScheduledValues(now);
    g.gain.setValueAtTime(cur, now);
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
    SoundEngine.writePersistedMuted(m);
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

  /** Applies initial Place/settings volume without unmuting a user who explicitly muted audio. */
  public applyInitialVolume(v: number): void {
    if (Number.isFinite(v)) {
      this.volume = Math.max(0, Math.min(1, v));
    }
    if (this.volume <= 0.001) {
      this.muted = true;
    } else if (SoundEngine.readPersistedMuted()) {
      this.muted = true;
    }
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
    if (!this.muted) this.reconcileAmbient();
  }

  public setVolume(v: number): void {
    if (!Number.isFinite(v)) return;
    this.volume = Math.max(0, Math.min(1, v));
    this.muted = this.volume <= 0.001;
    SoundEngine.writePersistedMuted(this.muted);
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
    if (!this.muted) this.reconcileAmbient();
  }

  public getVolume(): number {
    return this.muted ? 0 : this.volume;
  }

  public setListener(x: number, y: number, z: number, yaw: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(yaw)) return;
    this.listenerX = x;
    this.listenerY = y;
    this.listenerZ = z;
    this.listenerYaw = yaw;
    if (!this.ctx || this.activeSpatialVoices.length === 0) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < this.activeSpatialVoices.length; i++) {
      const v = this.activeSpatialVoices[i];
      this.computeSpatial(v.x, v.y, v.z, v.refDist, v.maxDist);
      const targetGain = Number.isFinite(this.spatialAtten * v.baseGain) ? Math.max(0, this.spatialAtten * v.baseGain) : 0;
      v.gain.gain.setTargetAtTime(targetGain, now, 0.015);
      if (v.panner) {
        const targetPan = Number.isFinite(this.spatialPan) ? Math.max(-1, Math.min(1, this.spatialPan)) : 0;
        v.panner.pan.setTargetAtTime(targetPan, now, 0.015);
      }
    }
  }

  public dispose(): void {
    for (const handle of this.cleanupTimers) clearTimeout(handle);
    this.cleanupTimers.clear();
    for (let i = 0; i < this.activeSpatialVoices.length; i++) {
      const v = this.activeSpatialVoices[i];
      try { v.panner?.disconnect(); } catch { /* ignore */ }
      try { v.gain.disconnect(); } catch { /* ignore */ }
    }
    this.activeSpatialVoices.length = 0;
    this.voiceEnd.fill(0);
    this.voiceStart.fill(0);
    for (let i = 0; i < MAX_VOICES; i++) {
      try { this.voiceGains[i]?.disconnect(); } catch { /* ignore */ }
      this.voiceGains[i] = null;
    }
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
    this.stopMusic(0);
    for (const entry of this.ambientNodes.values()) {
      try { entry.src.stop(); entry.src.disconnect(); entry.filter.disconnect(); entry.gain.disconnect(); } catch { /* ignore */ }
    }
    this.ambientNodes.clear();
    this.desiredAmbient.clear();
    if (this.ctx) {
      if (typeof this.ctx.removeEventListener === 'function') {
        this.ctx.removeEventListener('statechange', this.handleStateChange);
      } else {
        this.ctx.onstatechange = null;
      }
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuf = null;
      this.buses = null;
      this.res = null;
    }
    if (sharedEngine === this) sharedEngine = null;
  }

  private ready(): AudioContext | null {
    if (this.muted || this.volume <= 0.001) return null;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  private computeSpatial(x: number, y: number, z: number, refDist: number, maxDist: number): void {
    if (
      !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
      !Number.isFinite(refDist) || !Number.isFinite(maxDist) || maxDist <= 0
    ) {
      this.spatialAtten = 0;
      this.spatialPan = 0;
      return;
    }
    const dx = x - this.listenerX;
    const dy = y - this.listenerY;
    const dz = z - this.listenerZ;
    const dist = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dist) || dist >= maxDist) {
      this.spatialAtten = 0;
      this.spatialPan = 0;
      return;
    }

    const safeRef = Math.max(0, refDist);
    const span = Math.max(0.001, maxDist - safeRef);
    const norm = dist <= safeRef ? 1.0 : Math.max(0, 1 - (dist - safeRef) / span);
    this.spatialAtten = Number.isFinite(norm) ? norm * norm : 0;

    const horiz = Math.hypot(dx, dz);
    let pan = 0;
    if (Number.isFinite(horiz) && horiz > 0.5) {
      const rx = Math.cos(this.listenerYaw);
      const rz = -Math.sin(this.listenerYaw);
      const rawPan = (dx * rx + dz * rz) / Math.max(horiz, 6);
      pan = Number.isFinite(rawPan) ? Math.max(-0.92, Math.min(0.92, rawPan)) : 0;
    }
    this.spatialPan = pan;
  }

  /**
   * Routes a positional sound into dest with 3D distance attenuation and stereo panning relative to the camera listener.
   * Returns null when the source is beyond maxDist so caller skips allocating nodes.
   */
  private spatialOut(
    ctx: AudioContext,
    dest: AudioNode,
    x: number,
    y: number,
    z: number,
    maxDist: number,
    durationSec: number,
    baseGain = 1,
    refDist = 12,
  ): AudioNode | null {
    const safeBaseGain = Number.isFinite(baseGain) ? Math.max(0, baseGain) : 1;
    this.computeSpatial(x, y, z, refDist, maxDist);
    if (!Number.isFinite(this.spatialAtten) || this.spatialAtten <= 0.01) return null;

    const spatialGain = ctx.createGain();
    const initGain = this.spatialAtten * safeBaseGain;
    spatialGain.gain.value = Number.isFinite(initGain) ? Math.max(0, initGain) : 0;

    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = Number.isFinite(this.spatialPan) ? Math.max(-1, Math.min(1, this.spatialPan)) : 0;
      panner.connect(spatialGain);
    }
    spatialGain.connect(dest);

    const entry: SpatialVoice = { panner, gain: spatialGain, x, y, z, refDist, maxDist, baseGain: safeBaseGain };
    this.activeSpatialVoices.push(entry);

    const safeDur = Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0.5;
    const cleanupMs = Math.max(120, Math.ceil((safeDur + 0.08) * 1000));
    this.scheduleTimer(() => {
      const idx = this.activeSpatialVoices.indexOf(entry);
      if (idx !== -1) this.activeSpatialVoices.splice(idx, 1);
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
    const safeIntensity = Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : 1.0;
    this.playPreset('explosion', x, y, z, { maxDist: 165, gain: safeIntensity, key: 'explosion', cooldownMs: 40 });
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

  public playSplash(x?: number, y?: number, z?: number): void { this.playPreset('splash', x, y, z, { maxDist: 70 }); }

  public playFallThud(x?: number, y?: number, z?: number, pitch = 1, gainScale = 1): void {
    const safePitch = Number.isFinite(pitch) && pitch > 0 ? Math.max(0.25, Math.min(4, pitch)) : 1;
    const safeGain = Number.isFinite(gainScale) ? Math.max(0, Math.min(2, gainScale)) : 1;
    this.playPreset('fallThud', x, y, z, { maxDist: 90, pitchMul: safePitch, gain: safeGain });
  }

  /** Velocity-proportional physical foley; the floor material picks the toy body. */
  public playImpactFoley(speed: number, mat: number, x?: number, y?: number, z?: number): void {
    const safeSpeed = Number.isFinite(speed) ? speed : 5;
    const gain = Math.max(0.08, Math.min(1.0, (safeSpeed - 5) / 28));
    this.playPreset(impactPresetForMaterial(mat), x, y, z, { maxDist: 110, gain, key: 'foley', cooldownMs: 45 });
  }

  /**
   * Continuous crossfaded procedural ambient soundscape loops ('wind' | 'rain' | 'water' | 'neon' | 'cave').
   */
  public setAmbientLayer(kind: 'wind' | 'rain' | 'water' | 'neon' | 'cave', targetGain: number, fadeSec = 0.6): void {
    const clamped = Number.isFinite(targetGain) ? Math.max(0, Math.min(1, targetGain)) : 0;
    const fade = Number.isFinite(fadeSec) ? Math.max(0, fadeSec) : 0;
    if (clamped <= 0.002) this.desiredAmbient.delete(kind);
    else this.desiredAmbient.set(kind, clamped);

    // Teardown must run even while muted, or a stopped layer survives into the next session.
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    let entry = this.ambientNodes.get(kind);

    if (clamped <= 0.002) {
      if (entry) {
        const old = entry;
        this.ambientNodes.delete(kind);
        if (fade <= 0.001) {
          try { old.src.stop(); old.src.disconnect(); old.filter.disconnect(); old.gain.disconnect(); } catch { /* ignore */ }
        } else {
          old.gain.gain.cancelScheduledValues(now);
          const oldGainVal = Number.isFinite(old.gain.gain.value) ? old.gain.gain.value : 0.0001;
          old.gain.gain.setValueAtTime(Math.max(0.0001, oldGainVal), now);
          old.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
          this.scheduleTimer(() => {
            try { old.src.stop(); old.src.disconnect(); old.filter.disconnect(); old.gain.disconnect(); } catch { /* ignore */ }
          }, Math.ceil((fade + 0.1) * 1000));
        }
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
    if (fade <= 0.001) {
      entry.gain.gain.setValueAtTime(clamped, now);
    } else {
      const curAmbientVal = Number.isFinite(entry.gain.gain.value) ? entry.gain.gain.value : 0.0001;
      entry.gain.gain.setValueAtTime(Math.max(0.0001, curAmbientVal), now);
      entry.gain.gain.linearRampToValueAtTime(clamped, now + fade);
    }
  }

  public reconcileAmbient(): void {
    for (const [k, g] of this.desiredAmbient.entries()) {
      this.setAmbientLayer(k, g, 0.35);
    }
    if (this.pendingMusic && this.ready()) {
      const pending = this.pendingMusic;
      this.pendingMusic = null;
      this.playMusicBuffer(pending.buf, pending.fadeSec);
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
