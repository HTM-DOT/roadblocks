// 100% Procedural Web Audio SFX Synthesizer (zero external audio files).
// Procedural Roadblocks soundscape with master volume scaling and 3D spatial panning/attenuation:
// jump whoosh, sword slash/lunge, rocket blast, brick clatter, reset "oof" thud,
// round chime, bounce pad boing, tile crumble, proximity interact chime, and impact thud.

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private muted = false;
  private volume = 0.8;
  private lastClatter = 0;
  private lastChimeMs = 0;

  // 3D spatial listener state (updated each frame from active camera)
  private listenerX = 0;
  private listenerY = 0;
  private listenerZ = 0;
  private listenerYaw = 0;

  public unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
      this.createNoiseBuffer();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().then(() => this.reconcileAmbient()).catch(() => {});
    } else if (this.ctx.state === 'running') {
      this.reconcileAmbient();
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

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.muted = this.volume <= 0.001;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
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
    this.ambientNodes.clear();
    this.desiredAmbient.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuf = null;
    }
  }

  private createNoiseBuffer(): void {
    if (!this.ctx) return;
    const sampleRate = this.ctx.sampleRate;
    const len = sampleRate;
    const buf = this.ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuf = buf;
  }

  private ready(): AudioContext | null {
    if (this.muted || this.volume <= 0.001) return null;
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  /**
   * Returns a destination AudioNode routed through masterGain, with optional
   * 3D distance attenuation and stereo panning relative to the camera listener.
   * Returns null when the source is beyond maxDist so caller skips allocating nodes.
   */
  private getOutput(
    ctx: AudioContext,
    x?: number,
    y?: number,
    z?: number,
    maxDist = 115,
    durationSec = 0.7
  ): AudioNode | null {
    if (!this.masterGain) return null;
    if (x === undefined || y === undefined || z === undefined) {
      return this.masterGain;
    }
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
    spatialGain.connect(this.masterGain);

    const cleanupMs = Math.max(120, Math.ceil((durationSec + 0.08) * 1000));
    setTimeout(() => {
      try { panner?.disconnect(); } catch { /* ignore */ }
      try { spatialGain.disconnect(); } catch { /* ignore */ }
    }, cleanupMs);

    return panner ?? spatialGain;
  }

  public playJump(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 75);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const pitch = 0.94 + Math.random() * 0.12;
    osc.frequency.setValueAtTime(190 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(520 * pitch, now + 0.13);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playBounce(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 90);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(740, now + 0.22);
    gain.gain.setValueAtTime(0.20, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.29);
  }

  public playSwordSlash(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuf) return;
    const out = this.getOutput(ctx, x, y, z, 80);
    if (!out) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2600, now);
    filter.frequency.exponentialRampToValueAtTime(750, now + 0.14);
    filter.Q.value = 2.4;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(now);
    src.stop(now + 0.16);
  }

  public playSwordLunge(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 85);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.19);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.22);
    this.playSwordSlash(x, y, z);
  }

  public playRocketLaunch(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuf) return;
    const out = this.getOutput(ctx, x, y, z, 110);
    if (!out) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(300, now + 0.28);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(now);
    src.stop(now + 0.31);
  }

  public playSlingshot(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 80);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.08);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.10);
  }

  public playExplosion(intensity = 1.0, x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuf) return;
    const out = this.getOutput(ctx, x, y, z, 165);
    if (!out) return;
    const now = ctx.currentTime;
    const vol = Math.min(1.0, intensity) * 0.34;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(920, now);
    lp.frequency.exponentialRampToValueAtTime(95, now + 0.55);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
    src.connect(lp);
    lp.connect(g);
    g.connect(out);
    src.start(now);
    src.stop(now + 0.60);

    const sub = ctx.createOscillator();
    const sg = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(118, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + 0.38);
    sg.gain.setValueAtTime(vol * 0.85, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    sub.connect(sg);
    sg.connect(out);
    sub.start(now);
    sub.stop(now + 0.43);
  }

  public playBrickClatter(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastClatter < 0.05) return;
    const out = this.getOutput(ctx, x, y, z, 85);
    if (!out) return;
    this.lastClatter = now;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    const base = 320 + Math.random() * 440;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.55, now + 0.045);
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  public playOof(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 95);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(245, now);
    osc.frequency.exponentialRampToValueAtTime(112, now + 0.24);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.30);
  }

  public playTileDrop(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 75);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.11);
    g.gain.setValueAtTime(0.10, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  public playCheckpoint(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 110);
    if (!out) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      const t = now + i * 0.065;
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.24);
    });
  }

  public playRoundChime(): void {
    const ctx = this.ready();
    if (!ctx || !this.masterGain) return;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastChimeMs < 250) return;
    this.lastChimeMs = nowMs;
    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const t = now + i * 0.08;
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.13, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.30);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + 0.32);
    });
  }

  public playInteract(x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 90);
    if (!out) return;
    const now = ctx.currentTime;
    const notes = [587.33, 880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      const t = now + i * 0.055;
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.13, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.17);
    });
  }

  private lastFoleyMs = 0;
  private ambientNodes = new Map<string, { src: AudioScheduledSourceNode; gain: GainNode; filter: BiquadFilterNode }>();
  private desiredAmbient = new Map<'wind' | 'rain' | 'water' | 'neon' | 'cave', number>();

  public playFallThud(x?: number, y?: number, z?: number, pitch = 1, gainScale = 1): void {
    const ctx = this.ready();
    if (!ctx) return;
    const out = this.getOutput(ctx, x, y, z, 90);
    if (!out) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(48 * pitch, now + 0.16);
    g.gain.setValueAtTime(0.24 * gainScale, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  /**
   * Velocity-proportional dynamic physical foley (plastic, concrete/stone, metal truss, neon).
   */
  public playImpactFoley(speed: number, mat: number, x?: number, y?: number, z?: number): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuf) return;
    const nowMs = performance.now();
    if (nowMs - this.lastFoleyMs < 45) return;
    this.lastFoleyMs = nowMs;

    const out = this.getOutput(ctx, x, y, z, 110);
    if (!out) return;
    const intensity = Math.max(0.08, Math.min(1.0, (speed - 5) / 28));
    const now = ctx.currentTime;

    // Material-dependent resonant body hit
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    const isMetal = mat === 4;
    const isStone = mat === 1;
    osc.type = isMetal ? 'triangle' : isStone ? 'sine' : 'square';
    const baseFreq = isMetal ? 520 : isStone ? 145 : 280;
    const jitter = 0.9 + Math.random() * 0.22;
    osc.frequency.setValueAtTime(baseFreq * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * (isMetal ? 0.85 : 0.45) * jitter, now + (isMetal ? 0.22 : 0.11));
    og.gain.setValueAtTime(intensity * (isMetal ? 0.14 : 0.18), now);
    og.gain.exponentialRampToValueAtTime(0.001, now + (isMetal ? 0.24 : 0.12));
    osc.connect(og);
    og.connect(out);
    osc.start(now);
    osc.stop(now + (isMetal ? 0.26 : 0.13));

    // Short filtered noise transient
    const nsrc = ctx.createBufferSource();
    nsrc.buffer = this.noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(isMetal ? 3400 : isStone ? 900 : 1850, now);
    flt.Q.value = isMetal ? 4.0 : 1.5;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(intensity * 0.16, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    nsrc.connect(flt);
    flt.connect(ng);
    ng.connect(out);
    nsrc.start(now);
    nsrc.stop(now + 0.09);
  }

  /**
   * Continuous crossfaded procedural ambient soundscape loops ('wind' | 'rain' | 'water' | 'neon' | 'cave').
   */
  public setAmbientLayer(kind: 'wind' | 'rain' | 'water' | 'neon' | 'cave', targetGain: number, fadeSec = 0.6): void {
    const clamped = Math.max(0, Math.min(0.45, targetGain));
    if (clamped <= 0.002) this.desiredAmbient.delete(kind);
    else this.desiredAmbient.set(kind, clamped);

    const ctx = this.ready();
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
        setTimeout(() => {
          try { old.src.stop(); old.src.disconnect(); old.filter.disconnect(); old.gain.disconnect(); } catch { /* ignore */ }
        }, Math.ceil((fadeSec + 0.1) * 1000));
      }
      return;
    }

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
      gain.connect(this.masterGain || ctx.destination);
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
