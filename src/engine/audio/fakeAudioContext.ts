// Test helper: a minimal fake Web Audio context that records node creation, connections and param ramps.
// Never imported by app code.

export class FakeParam {
  value: number;
  ramps: string[] = [];
  connections: unknown[] = [];
  constructor(v = 0) { this.value = v; }
  setValueAtTime(v: number) { this.value = v; this.ramps.push(`set:${v}`); return this; }
  linearRampToValueAtTime(v: number) { this.value = v; this.ramps.push(`lin:${v}`); return this; }
  exponentialRampToValueAtTime(v: number) { this.value = v; this.ramps.push(`exp:${v}`); return this; }
  setTargetAtTime(v: number) { this.value = v; this.ramps.push(`target:${v}`); return this; }
  setValueCurveAtTime() { this.ramps.push('curve'); return this; }
  cancelScheduledValues() { this.ramps.push('cancel'); return this; }
}

export class FakeNode {
  connections: unknown[] = [];
  disconnected = false;
  [key: string]: unknown;
  constructor(public kind: string, private ctx: FakeAudioContext) { ctx.nodes.push(this); }
  connect(target: unknown) { this.connections.push(target); return target; }
  disconnect() { this.disconnected = true; }
  start() { this.started = true; }
  stop() { this.ctx.stopped++; this.stoppedFlag = true; }
}

export class FakeAudioContext {
  sampleRate = 48000;
  currentTime = 1;
  state: 'running' | 'suspended' | 'closed' = 'running';
  closed = false;
  stopped = 0;
  counts: Record<string, number> = {};
  nodes: FakeNode[] = [];
  destination = { kind: 'destination' };

  private make(kind: string, params: Record<string, number>, extra: Record<string, unknown> = {}): FakeNode {
    this.counts[kind] = (this.counts[kind] || 0) + 1;
    const n = new FakeNode(kind, this);
    for (const [k, v] of Object.entries(params)) n[k] = new FakeParam(v);
    Object.assign(n, extra);
    return n;
  }

  /** Nodes that have `target` among their connections. */
  connectedTo(target: unknown): FakeNode[] {
    return this.nodes.filter((n) => n.connections.includes(target));
  }

  createGain() { return this.make('createGain', { gain: 1 }); }
  createOscillator() { return this.make('createOscillator', { frequency: 440, detune: 0 }, { type: 'sine', setPeriodicWave() {} }); }
  createBufferSource() { return this.make('createBufferSource', { playbackRate: 1 }, { buffer: null, loop: false }); }
  createBiquadFilter() { return this.make('createBiquadFilter', { frequency: 350, Q: 1, gain: 0 }, { type: 'lowpass' }); }
  createWaveShaper() { return this.make('createWaveShaper', {}, { curve: null, oversample: 'none' }); }
  createDelay() { return this.make('createDelay', { delayTime: 0 }); }
  createConvolver() { return this.make('createConvolver', {}, { buffer: null, normalize: true }); }
  createDynamicsCompressor() { return this.make('createDynamicsCompressor', { threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }); }
  createStereoPanner() { return this.make('createStereoPanner', { pan: 0 }); }
  createAnalyser() {
    return this.make('createAnalyser', {}, {
      fftSize: 256, smoothingTimeConstant: 0.8, getFloatTimeDomainData() {}, getByteFrequencyData() {},
    });
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    this.counts.createBuffer = (this.counts.createBuffer || 0) + 1;
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: (i: number) => data[i] };
  }
  createPeriodicWave() { this.counts.createPeriodicWave = (this.counts.createPeriodicWave || 0) + 1; return {}; }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
}

/** Installs a recording FakeAudioContext as window.AudioContext. Call restore() in finally. */
export function installFakeAudio(): { restore: () => void; contexts: FakeAudioContext[] } {
  const contexts: FakeAudioContext[] = [];
  class Recording extends FakeAudioContext {
    constructor() { super(); contexts.push(this); }
  }
  const g = globalThis as unknown as { window?: unknown };
  const prev = g.window;
  g.window = { AudioContext: Recording };
  return {
    contexts,
    restore: () => {
      if (prev === undefined) delete g.window;
      else g.window = prev;
    },
  };
}
