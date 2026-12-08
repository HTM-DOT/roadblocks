// Visual Custom SFX Studio for Roadblocks Studio.
// Designed specifically to eliminate "blind audio production":
//  - Drawable 64-sample waveform with Live Audition while drawing
//  - Interactive 2-octave Mini Piano (C4-C6) to test any drawn timbre
//  - Drawable Pitch & Volume Envelope curves with live playhead sweep
//  - Standard MIDI (.mid) importer + drag-and-drop + interactive Piano Roll with playhead & track mute
//  - Real-time Oscilloscope + FFT Harmonic Spectrum + Peak/Clip Meter at 60 FPS

import type { CustomSfxAsset } from '../../server/types';
import {
  WAVE_SAMPLES,
  CURVE_POINTS,
  WAVE_SFX_PRESETS,
  createSfxAsset,
  makeWavePreset,
  smoothWave,
  normalizeWave,
  mirrorWave,
  makeDefaultPitchCurve,
  makeDefaultAmpCurve,
  makeBuiltInMidiNotes,
  parseMidiFile,
  midiNoteToName,
  CustomSfxPlayer,
} from './sfxSynth';
import { uiIcon } from '../ui/uiIcons';
import { rbConfirm } from '../ui/rbDialog';
import { patchForAsset, type ToneLayer, type NoiseLayer } from '../engine/audio/patch';
import { withPatch, toneWaveSamples, SFX_PRESET_GROUPS } from './sfxPatchModel';
import { renderLayerPanel, type LayerPanelEdit } from './sfxLayerPanel';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TRACK_COLORS = ['#2563eb', '#16a34a', '#9333ea', '#0891b2', '#dc2626', '#ca8a04', '#db2777', '#4f46e5'];

export class CustomSfxEditor {
  private host: HTMLElement;
  private assets: CustomSfxAsset[];
  private selectedId: string;
  private onChange: (assets: CustomSfxAsset[]) => void;
  private onToast: (msg: string) => void;
  private player = new CustomSfxPlayer();
  private liveAudition = true;
  private lastDrawAuditionMs = 0;
  private layerState = { selected: 0 };
  private layerStateFor = '';
  private rafId = 0;
  private disposed = false;

  // Live canvas refs updated on render()
  private scopeCanvas: HTMLCanvasElement | null = null;
  private fftCanvas: HTMLCanvasElement | null = null;
  private peakFillEl: HTMLElement | null = null;
  private peakDbEl: HTMLElement | null = null;
  private clipBadgeEl: HTMLElement | null = null;
  private static readonly MAX_UNDO = 30;
  private undoStack: Array<{ assets: CustomSfxAsset[]; selectedId: string | null }> = [];
  private play5Timers: ReturnType<typeof setTimeout>[] = [];
  private timeLabelEl: HTMLElement | null = null;
  private waveCanvas: HTMLCanvasElement | null = null;
  private pitchCanvas: HTMLCanvasElement | null = null;
  private ampCanvas: HTMLCanvasElement | null = null;
  private pianoRollCanvas: HTMLCanvasElement | null = null;

  constructor(
    host: HTMLElement,
    initialAssets: CustomSfxAsset[] | undefined,
    onChange: (assets: CustomSfxAsset[]) => void,
    onToast: (msg: string) => void
  ) {
    this.host = host;
    this.onChange = onChange;
    this.onToast = onToast;
    this.assets = initialAssets && initialAssets.length > 0
      ? initialAssets.map((a) => ({
          ...a,
          wave: a.wave?.length === WAVE_SAMPLES ? [...a.wave] : makeWavePreset('bell'),
          pitchCurve: a.pitchCurve?.length === CURVE_POINTS ? [...a.pitchCurve] : makeDefaultPitchCurve('flat'),
          ampCurve: a.ampCurve?.length === CURVE_POINTS ? [...a.ampCurve] : makeDefaultAmpCurve('pluck'),
          midiNotes: a.midiNotes ? a.midiNotes.map((n) => ({ ...n })) : undefined,
          midiMutedTracks: a.midiMutedTracks ? [...a.midiMutedTracks] : [],
        })).map(withPatch)
      : [withPatch(WAVE_SFX_PRESETS[0].create())];
    this.selectedId = this.assets[0].id;
    this.render();
    this.startMeterLoop();
  }

  public getAssets(): CustomSfxAsset[] {
    return this.assets.map(withPatch);
  }

  public setAssets(next: CustomSfxAsset[]): void {
    this.clearPlay5Timers();
    this.undoStack = [];
    if (!Array.isArray(next) || next.length === 0) {
      this.assets = [withPatch(WAVE_SFX_PRESETS[0].create())];
      this.selectedId = this.assets[0].id;
      this.emitChange();
      this.render();
      return;
    }
    this.assets = next.slice(0, 32).map((a) => ({
      ...a,
      wave: a.wave?.length === WAVE_SAMPLES ? [...a.wave] : makeWavePreset('bell'),
      pitchCurve: a.pitchCurve?.length === CURVE_POINTS ? [...a.pitchCurve] : makeDefaultPitchCurve('flat'),
      ampCurve: a.ampCurve?.length === CURVE_POINTS ? [...a.ampCurve] : makeDefaultAmpCurve('pluck'),
      midiNotes: a.midiNotes ? a.midiNotes.map((n) => ({ ...n })) : undefined,
      midiMutedTracks: a.midiMutedTracks ? [...a.midiMutedTracks] : [],
    })).map(withPatch);
    this.selectedId = this.assets[0].id;
    this.emitChange();
    this.render();
  }

  public dispose(): void {
    this.disposed = true;
    this.clearPlay5Timers();
    cancelAnimationFrame(this.rafId);
    this.player.dispose();
  }

  private cloneAssets(list: CustomSfxAsset[]): CustomSfxAsset[] {
    return JSON.parse(JSON.stringify(list.map(withPatch))) as CustomSfxAsset[];
  }

  private pushUndoSnapshot(assets: CustomSfxAsset[], selectedId: string | null): void {
    this.undoStack.push({
      assets: this.cloneAssets(assets),
      selectedId,
    });
    if (this.undoStack.length > CustomSfxEditor.MAX_UNDO) {
      this.undoStack.shift();
    }
    this.syncUndoButton();
  }

  private pushUndo(): void {
    this.pushUndoSnapshot(this.assets, this.selectedId);
  }

  private syncUndoButton(): void {
    const btn = this.host.querySelector<HTMLButtonElement>('#sfx-undo');
    if (btn) btn.disabled = this.undoStack.length === 0;
  }

  private clearPlay5Timers(): void {
    if (!this.play5Timers) return;
    for (const id of this.play5Timers) clearTimeout(id);
    this.play5Timers.length = 0;
  }

  public undo(): boolean {
    if (!this.undoStack || this.undoStack.length === 0) return false;
    this.clearPlay5Timers();
    this.player.stop();
    const snap = this.undoStack.pop()!;
    this.assets = this.cloneAssets(snap.assets);
    this.selectedId = snap.selectedId && this.assets.some((a) => a.id === snap.selectedId)
      ? snap.selectedId
      : this.assets[0].id;
    this.emitChange();
    this.render();
    return true;
  }

  private current(): CustomSfxAsset {
    return this.assets.find((a) => a.id === this.selectedId) || this.assets[0];
  }

  /** Selected layer when it is a tone layer of a Wave-mode patch, else null. */
  private tone(): ToneLayer | null {
    const a = this.current();
    const l = a.kind === 'wave' ? a.patch?.layers[this.layerState.selected] : undefined;
    return l && l.kind === 'tone' ? l : null;
  }

  /** Selected layer when it supports a drawable amplitude envelope (tone or noise), else null. */
  private envLayer(): ToneLayer | NoiseLayer | null {
    const a = this.current();
    const l = a.kind === 'wave' ? a.patch?.layers[this.layerState.selected] : undefined;
    return l && (l.kind === 'tone' || l.kind === 'noise') ? l : null;
  }

  // Setters copy in place so arrays already bound to the drawable canvases stay valid.
  private getWave(): number[] { const t = this.tone(); return t ? (t.wave as number[]) : this.current().wave; }
  private setWave(next: number[]): void { const w = this.getWave(); w.splice(0, w.length, ...next); }
  private getPitch(): number[] { return this.tone()?.pitchCurve ?? this.current().pitchCurve; }
  private setPitch(next: number[]): void { const p = this.getPitch(); p.splice(0, p.length, ...next); }
  private getAmp(): number[] { const env = this.envLayer()?.env; return Array.isArray(env) ? env : this.current().ampCurve; }
  private setAmp(next: number[]): void { const a = this.getAmp(); a.splice(0, a.length, ...next); }

  private emitChange(): void {
    this.onChange(this.getAssets());
  }

  private ensureMeterLoop(): void {
    if (this.disposed || this.rafId !== 0) return;
    if (!this.host.offsetParent) return;
    this.rafId = requestAnimationFrame(this.meterTick);
  }

  private playAssetWithMeter(asset: CustomSfxAsset, loop?: boolean): void {
    this.player.playAsset(asset, loop);
    this.ensureMeterLoop();
  }

  private playNoteWithMeter(asset: CustomSfxAsset, note: number, duration: number): void {
    this.player.playNotePreview(asset, note, duration);
    this.ensureMeterLoop();
  }

  private startMeterLoop(): void {
    this.ensureMeterLoop();
  }

  private meterTick = (): void => {
    this.rafId = 0;
    if (this.disposed) return;
    if (!this.host.offsetParent) {
      return;
    }
      const { state, timeDomain, freqBins } = this.player.getTelemetry();

      // Draw real-time oscilloscope
      if (this.scopeCanvas) {
        const ctx = this.scopeCanvas.getContext('2d');
        if (ctx) {
          const w = this.scopeCanvas.width;
          const h = this.scopeCanvas.height;
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = 'rgba(148,163,184,0.25)';
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();

          ctx.strokeStyle = state.clipping ? '#ef4444' : '#38bdf8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let i = 0; i < timeDomain.length; i++) {
            const x = (i / (timeDomain.length - 1)) * w;
            const y = h / 2 - timeDomain[i] * (h * 0.44);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      // Draw real-time FFT harmonic spectrum
      if (this.fftCanvas) {
        const ctx = this.fftCanvas.getContext('2d');
        if (ctx) {
          const w = this.fftCanvas.width;
          const h = this.fftCanvas.height;
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, w, h);
          const bins = 48;
          const barW = w / bins;
          for (let i = 0; i < bins; i++) {
            const v = freqBins[i] / 255;
            const bh = v * (h - 4);
            ctx.fillStyle = v > 0.85 ? '#f59e0b' : '#22c55e';
            ctx.fillRect(i * barW + 1, h - bh, Math.max(1, barW - 2), bh);
          }
        }
      }

      if (this.peakFillEl) {
        const pct = Math.min(100, Math.round(state.peak * 100));
        this.peakFillEl.style.width = `${pct}%`;
        this.peakFillEl.style.background = state.clipping ? '#ef4444' : pct > 75 ? '#f59e0b' : '#22c55e';
      }
      if (this.peakDbEl) {
        const db = state.peak > 0.0001 ? (20 * Math.log10(state.peak)).toFixed(1) : '-∞';
        this.peakDbEl.textContent = `Peak: ${db} dB`;
      }
      if (this.clipBadgeEl) {
        this.clipBadgeEl.classList.toggle('hidden', !state.clipping);
      }
      if (this.timeLabelEl) {
        const a = this.current();
        const dur = a.patch?.duration ?? a.duration;
        this.timeLabelEl.textContent = state.playing
          ? `${state.elapsed.toFixed(2)}s / ${state.duration.toFixed(2)}s`
          : `Ready · ${a.kind === 'midi' ? `${a.midiNotes?.length || 0} notes` : `${dur.toFixed(2)}s`}`;
      }

      // Redraw playhead overlays while playing
      if (state.playing) {
        const cur = this.current();
        if (cur.kind === 'wave') {
          this.drawPitchCurve(state.progress);
          this.drawAmpCurve(state.progress);
        } else {
          this.drawMidiPianoRoll(state.progress);
        }
      }

      // Pause RAF when idle (not playing and meter settled to silence)
      if (state.playing || state.peak > 0.001) {
        this.rafId = requestAnimationFrame(this.meterTick);
      }
  };

  private render(): void {
    const asset = this.current();
    this.ensureMeterLoop();
    if (this.layerStateFor !== asset.id) { this.layerStateFor = asset.id; this.layerState.selected = 0; }
    if (asset.kind === 'wave' && !asset.patch) asset.patch = patchForAsset(asset);
    const tone = this.tone();
    if (tone) {
      // Drawing needs sample arrays: a named wave becomes its 64 samples, an absent pitch curve becomes flat.
      tone.wave = toneWaveSamples(tone.wave);
      tone.pitchCurve ??= new Array(CURVE_POINTS).fill(0);
    }
    const hideWave = asset.kind === 'wave' && !tone;
    const envLayer = this.envLayer();
    const ampDraw = !!envLayer && Array.isArray(envLayer.env);
    const midiTracks = asset.kind === 'midi'
      ? Array.from(new Set((asset.midiNotes || []).map((n) => n.track))).sort((a, b) => a - b)
      : [];
    const midiTotalDur = asset.kind === 'midi'
      ? Math.max(0.2, (asset.midiNotes || []).reduce((m, n) => Math.max(m, n.start + n.duration), 0.5))
      : 1;

    this.host.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 min-h-[540px] text-xs bg-[#f4f6f9]">
        <!-- Left 3 Cols: SFX Asset Library -->
        <aside class="lg:col-span-3 border-r border-[#c8d0db] bg-[#eef2f7] p-3 space-y-3 flex flex-col">
          <div class="flex items-center justify-between gap-1">
            <span class="font-bold text-rb-blue-dark">SFX Library (${this.assets.length}/32)</span>
            <button id="sfx-undo" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px] font-bold" ${this.undoStack.length > 0 ? '' : 'disabled'} title="Undo (Ctrl+Z)">Undo</button>
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <button id="sfx-add-wave" type="button" class="rbx-btn-blue py-1.5 rounded font-bold text-[11px]">+ Wave SFX</button>
            <button id="sfx-add-midi" type="button" class="rbx-btn-play py-1.5 rounded font-bold text-[11px]">+ Import MIDI</button>
          </div>
          <input id="sfx-midi-file" type="file" accept=".mid,.midi" class="hidden" />

          <div class="space-y-1 overflow-y-auto max-h-[260px]">
            ${this.assets.map((a) => `
              <div class="flex items-center gap-1.5 px-2 py-1.5 rounded border ${
                a.id === asset.id
                  ? 'bg-[#dbeafe] border-rb-blue text-[#0f3b70]'
                  : 'bg-white border-[#c8d0db] text-[#243040] hover:bg-[#f8fafc]'
              }">
                <button data-sfx-quickplay="${esc(a.id)}" type="button" class="px-1.5 py-0.5 rounded bg-rb-blue text-white font-bold text-rb-sm" title="Audition" aria-label="Audition ${esc(a.name)}">${uiIcon('play', 'w-3 h-3')}</button>
                <button data-sfx-select="${esc(a.id)}" type="button" aria-pressed="${a.id === asset.id}" class="min-w-0 flex-1 text-left cursor-pointer bg-transparent border-0 p-0 focus-visible:outline-2 focus-visible:outline-rb-blue rounded">
                  <div data-sfx-item-name="${esc(a.id)}" class="font-bold truncate">${esc(a.name)}</div>
                  <div class="text-rb-sm text-rb-text-3">${a.kind === 'midi' ? `MIDI · ${a.midiNotes?.length || 0} notes` : `WAVE · ${(a.patch?.duration ?? a.duration).toFixed(2)}s`}</div>
                </button>
                ${this.assets.length > 1 ? `<button data-sfx-del="${esc(a.id)}" type="button" class="text-[#b91c1c] font-bold px-1 hover:bg-[#fee2e2] rounded" title="Delete" aria-label="Delete">${uiIcon('close', 'w-3.5 h-3.5')}</button>` : ''}
              </div>
            `).join('')}
          </div>

          <!-- Quick Starter Presets -->
          <div class="pt-2 border-t border-[#c8d0db] space-y-1.5">
            <div class="font-bold text-[#16202c] text-[11px]">Presets</div>
            ${SFX_PRESET_GROUPS.map((g, gi) => `
              <details ${gi === 0 ? 'open' : ''} class="rounded border border-[#c8d0db] bg-white">
                <summary class="px-2 py-1 font-bold text-[11px] text-rb-blue-dark cursor-pointer select-none">${esc(g.title)} (${g.items.length})</summary>
                <div class="flex flex-wrap gap-1 p-1.5 max-h-[140px] overflow-y-auto">
                  ${g.items.map((it) => `<button data-sfx-preset="${esc(it.id)}" type="button" class="rb-chip">${esc(it.label)}</button>`).join('')}
                </div>
              </details>
            `).join('')}
            <div class="font-bold text-[#16202c] text-[11px] pt-1">Built-in MIDI Motifs</div>
            <div class="flex flex-wrap gap-1">
              <button data-midi-motif="fanfare" type="button" class="rb-chip">Victory Fanfare</button>
              <button data-midi-motif="boss" type="button" class="rb-chip">Boss Alert</button>
              <button data-midi-motif="chime" type="button" class="rb-chip">Level Chime</button>
              <button data-midi-motif="arp" type="button" class="rb-chip">Retro Arp</button>
            </div>
          </div>

          <div class="rbx-subpanel p-2 text-rb-sm text-[#354354] bg-white">
            <strong class="text-rb-blue-dark">Use in Scripts:</strong><br/>
            Open <strong>Scripts</strong> → add <code>Play Custom SFX</code> and type <code id="sfx-script-name">${esc(asset.name)}</code>.
          </div>
        </aside>

        <!-- Right 9 Cols: Visual Editor + Real-Time Telemetry -->
        <section class="lg:col-span-9 p-3 space-y-3" id="sfx-dropzone">
          <!-- Top Controls Bar -->
          <div class="rbx-subpanel p-2.5 bg-white flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <input id="sfx-name" type="text" maxlength="32" value="${esc(asset.name)}" aria-label="SFX asset name"
                class="bg-white border border-[#aeb7c4] rounded px-2 py-1 font-bold text-[#16202c] w-44" />
              <div class="inline-flex rounded border border-[#aeb7c4] overflow-hidden">
                <button data-sfx-kind="wave" type="button" aria-pressed="${asset.kind === 'wave'}" class="px-2.5 py-1 font-bold cursor-pointer ${asset.kind === 'wave' ? 'bg-rb-blue text-white' : 'bg-white text-[#243040]'}">Wave Synth</button>
                <button data-sfx-kind="midi" type="button" aria-pressed="${asset.kind === 'midi'}" class="px-2.5 py-1 font-bold cursor-pointer border-l border-[#aeb7c4] ${asset.kind === 'midi' ? 'bg-rb-blue text-white' : 'bg-white text-[#243040]'}">MIDI Sequence</button>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <label class="inline-flex items-center gap-1 font-bold text-[#243040] cursor-pointer select-none" title="Preview sound live as you draw or adjust sliders">
                <input id="sfx-live-aud" type="checkbox" ${this.liveAudition ? 'checked' : ''} />
                <span>Live Audition</span>
              </label>
              <button id="sfx-play" type="button" class="rbx-btn-play px-3.5 py-1 rounded font-bold inline-flex items-center gap-1">${uiIcon('play', 'w-3.5 h-3.5')} Play</button>
              <button id="sfx-stop" type="button" class="rbx-btn-grey px-2.5 py-1 rounded font-bold inline-flex items-center gap-1">${uiIcon('stop', 'w-3.5 h-3.5')} Stop</button>
            </div>
          </div>

          <!-- Real-Time Audio Monitor (Oscilloscope + FFT Spectrum + Clip Meter) -->
          <div class="grid grid-cols-1 md:grid-cols-12 gap-2 rounded-md border-2 border-[#334155] p-2.5 bg-[#0f172a] text-white">
            <div class="md:col-span-5 space-y-1">
              <div class="flex justify-between text-rb-sm text-[#94a3b8] font-bold">
                <span>LIVE OSCILLOSCOPE</span>
                <span id="sfx-time-lbl" class="font-mono text-[#38bdf8]">Ready</span>
              </div>
              <canvas id="sfx-scope" width="320" height="64" class="w-full h-16 rounded border border-[#334155] block"></canvas>
            </div>
            <div class="md:col-span-5 space-y-1">
              <div class="flex justify-between text-rb-sm text-[#94a3b8] font-bold">
                <span>HARMONIC SPECTRUM (FFT)</span>
                <span class="text-[#86efac]">Bass → Treble</span>
              </div>
              <canvas id="sfx-fft" width="320" height="64" class="w-full h-16 rounded border border-[#334155] block"></canvas>
            </div>
            <div class="md:col-span-2 flex flex-col justify-between">
              <div class="flex items-center justify-between text-rb-sm font-bold text-[#94a3b8]">
                <span>OUTPUT</span>
                <span id="sfx-clip" class="hidden px-1 rounded bg-[#ef4444] text-white text-rb-sm">CLIP!</span>
              </div>
              <div class="h-4 bg-[#1e293b] rounded overflow-hidden border border-[#334155]">
                <div id="sfx-peak-fill" class="h-full transition-[width] duration-75" style="width:0%;background:#22c55e"></div>
              </div>
              <div id="sfx-peak-db" class="text-rb-sm font-mono tabular-nums text-[#cbd5e1] leading-tight">
                Peak: -∞ dB
              </div>
            </div>
          </div>

          <!-- Hand-Drawn Custom Waveform Designer (used in BOTH Wave mode & Custom MIDI Timbre!) -->
          <div class="rbx-subpanel p-2.5 bg-white space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2 ${hideWave ? 'hidden' : ''}">
              <span class="font-bold text-rb-blue-dark">
                ${tone ? `Layer ${this.layerState.selected + 1} ` : ''}Draw Waveform (64-sample cycle)${asset.kind === 'midi' ? ' — Used when MIDI Timbre = "My Drawn Wave"' : ''}
              </span>
              <div class="flex flex-wrap gap-1">
                ${(['sine', 'square', 'saw', 'triangle', 'organ', 'bell', 'bass'] as const).map((sh) => `
                  <button data-wshape="${sh}" type="button" class="px-1.5 py-0.5 rounded bg-[#f1f5f9] border border-[#cbd5e1] hover:border-rb-blue font-bold text-rb-sm capitalize cursor-pointer">${sh}</button>
                `).join('')}
                <button id="sfx-w-smooth" type="button" class="px-1.5 py-0.5 rounded bg-[#eff6ff] border border-[#93c5fd] text-[#1d4ed8] font-bold text-rb-sm cursor-pointer">Smooth</button>
                <button id="sfx-w-norm" type="button" class="px-1.5 py-0.5 rounded bg-[#eff6ff] border border-[#93c5fd] text-[#1d4ed8] font-bold text-rb-sm cursor-pointer">Normalize</button>
                <button id="sfx-w-mirror" type="button" class="px-1.5 py-0.5 rounded bg-[#eff6ff] border border-[#93c5fd] text-[#1d4ed8] font-bold text-rb-sm cursor-pointer">Mirror</button>
              </div>
            </div>
            ${hideWave ? '' : `<canvas id="sfx-wave-canvas" width="640" height="128" class="w-full h-32 rounded border border-[#94a3b8] bg-[#0b1220] cursor-crosshair block touch-none"></canvas>`}

            <!-- Interactive 2-Octave Mini Piano (C4 - B5) -->
            <div class="space-y-1">
              <div class="text-rb-sm font-bold text-rb-text-3">${asset.kind === 'wave' ? 'Play the sound on the Mini Piano (click keys):' : 'Test Drawn Wave on Mini Piano (click keys):'}</div>
              <div id="sfx-piano" class="flex gap-0.5 h-10 select-none">
                ${[60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84].map((midi) => {
                  const name = midiNoteToName(midi);
                  const isBlack = name.includes('#');
                  return `<button data-piano-note="${midi}" type="button" title="${name}" aria-label="Play note ${name}"
                    class="flex-1 rounded-b border text-rb-sm font-bold flex items-end justify-center pb-0.5 cursor-pointer active:translate-y-0.5 ${
                      isBlack
                        ? 'bg-[#1e293b] text-[#94a3b8] border-[#0f172a] h-7'
                        : 'bg-white text-[#334155] border-[#94a3b8] h-10 hover:bg-[#e0f2fe]'
                    }">${isBlack ? '' : name.replace(/\d/, '')}</button>`;
                }).join('')}
              </div>
            </div>
          </div>

          ${asset.kind === 'wave' ? `
            <!-- WAVE MODE: layer panel + the selected tone layer's Pitch Curve / Volume Envelope -->
            <div id="sfx-layer-panel" class="space-y-3"></div>
            ${tone || ampDraw ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              ${tone ? `<div class="rbx-subpanel p-2.5 bg-white space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-rb-blue-dark">Pitch (±24 st)</span>
                  <div class="flex gap-1">
                    ${(['flat', 'rise', 'drop', 'laser', 'coin', 'wobble'] as const).map((p) => `
                      <button data-pcurve="${p}" type="button" class="px-1.5 py-0.5 rounded bg-[#f1f5f9] border border-[#cbd5e1] font-bold text-rb-sm capitalize cursor-pointer">${p}</button>
                    `).join('')}
                  </div>
                </div>
                <canvas id="sfx-pitch-canvas" width="320" height="96" class="w-full h-24 rounded border border-[#94a3b8] bg-[#0b1220] cursor-crosshair block touch-none"></canvas>
              </div>` : ''}
              ${ampDraw ? `<div class="rbx-subpanel p-2.5 bg-white space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-rb-blue-dark">Volume Envelope (0–100%)</span>
                  <div class="flex gap-1">
                    ${(['pluck', 'punch', 'pad', 'coin', 'boom'] as const).map((p) => `
                      <button data-acurve="${p}" type="button" class="px-1.5 py-0.5 rounded bg-[#f1f5f9] border border-[#cbd5e1] font-bold text-rb-sm capitalize cursor-pointer">${p}</button>
                    `).join('')}
                  </div>
                </div>
                <canvas id="sfx-amp-canvas" width="320" height="96" class="w-full h-24 rounded border border-[#94a3b8] bg-[#0b1220] cursor-crosshair block touch-none"></canvas>
              </div>` : ''}
            </div>` : ''}
          ` : `
            <!-- MIDI MODE: Drag-and-drop + Piano Roll Visualizer + Trim + Track Toggles -->
            <div class="rbx-subpanel p-2.5 bg-white space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span class="font-bold text-rb-blue-dark">MIDI Piano Roll</span>
                  <span class="text-[11px] text-rb-text-3 ml-2">${asset.midiNotes?.length || 0} notes · ${asset.midiBpm || 120} BPM · Drop a <code>.mid</code> file here anytime</span>
                </div>
                <button id="sfx-browse-midi" type="button" class="rbx-btn-blue px-2.5 py-1 rounded text-[11px] font-bold">Choose .mid File</button>
              </div>
              <canvas id="sfx-pianoroll" width="640" height="150" class="w-full h-36 rounded border border-[#94a3b8] bg-[#0b1220] block"></canvas>

              ${midiTracks.length > 0 ? `
                <div class="flex flex-wrap items-center gap-2 pt-1">
                  <span class="font-bold text-rb-sm text-rb-text-3">Tracks:</span>
                  ${midiTracks.map((tr) => {
                    const muted = (asset.midiMutedTracks || []).includes(tr);
                    const color = TRACK_COLORS[tr % TRACK_COLORS.length];
                    return `<label class="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#cbd5e1] bg-[#f8fafc] cursor-pointer text-rb-sm font-bold">
                      <input type="checkbox" data-midi-track="${tr}" ${muted ? '' : 'checked'} />
                      <span class="inline-block w-2 h-2 rounded-full" style="background:${color}"></span>
                      <span>Track ${tr + 1}</span>
                    </label>`;
                  }).join('')}
                </div>
              ` : ''}

              <div class="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1">
                <label class="space-y-0.5">
                  <div class="font-bold text-rb-sm">Timbre</div>
                  <select id="sfx-m-timbre" class="w-full bg-white border border-[#aeb7c4] rounded px-1.5 py-0.5 text-[11px] font-bold">
                    <option value="custom" ${(asset.midiTimbre || 'custom') === 'custom' ? 'selected' : ''}>My Drawn Wave</option>
                    <option value="chiptune" ${asset.midiTimbre === 'chiptune' ? 'selected' : ''}>Chiptune 8-bit</option>
                    <option value="synth" ${asset.midiTimbre === 'synth' ? 'selected' : ''}>Retro Synth</option>
                    <option value="bell" ${asset.midiTimbre === 'bell' ? 'selected' : ''}>Bell / Chime</option>
                    <option value="piano" ${asset.midiTimbre === 'piano' ? 'selected' : ''}>Soft Piano</option>
                  </select>
                </label>
                <label class="space-y-0.5">
                  <div class="flex justify-between font-bold text-rb-sm"><span>Speed</span><span id="sfx-v-spd">${(asset.midiSpeed || 1).toFixed(2)}x</span></div>
                  <input id="sfx-m-spd" type="range" min="0.25" max="3.0" step="0.05" value="${(asset.midiSpeed || 1).toFixed(2)}" class="w-full" />
                </label>
                <label class="space-y-0.5">
                  <div class="flex justify-between font-bold text-rb-sm"><span>Trim Start</span><span id="sfx-v-t0">${(asset.midiTrimStart || 0).toFixed(2)}s</span></div>
                  <input id="sfx-m-t0" type="range" min="0" max="${Math.max(0.2, midiTotalDur - 0.1).toFixed(2)}" step="0.05" value="${(asset.midiTrimStart || 0).toFixed(2)}" class="w-full" />
                </label>
                <label class="space-y-0.5">
                  <div class="flex justify-between font-bold text-rb-sm"><span>Trim End</span><span id="sfx-v-t1">${(asset.midiTrimEnd ?? midiTotalDur).toFixed(2)}s</span></div>
                  <input id="sfx-m-t1" type="range" min="0.1" max="${midiTotalDur.toFixed(2)}" step="0.05" value="${(asset.midiTrimEnd ?? midiTotalDur).toFixed(2)}" class="w-full" />
                </label>
                <label class="space-y-0.5">
                  <div class="flex justify-between font-bold text-rb-sm"><span>Volume</span><span id="sfx-v-mvol">${Math.round(asset.volume * 100)}%</span></div>
                  <input id="sfx-m-vol" type="range" min="0.05" max="1" step="0.05" value="${asset.volume.toFixed(2)}" class="w-full" />
                </label>
              </div>
            </div>
          `}
        </section>
      </div>
    `;

    this.scopeCanvas = this.host.querySelector('#sfx-scope');
    this.fftCanvas = this.host.querySelector('#sfx-fft');
    this.peakFillEl = this.host.querySelector('#sfx-peak-fill');
    this.peakDbEl = this.host.querySelector('#sfx-peak-db');
    this.clipBadgeEl = this.host.querySelector('#sfx-clip');
    this.timeLabelEl = this.host.querySelector('#sfx-time-lbl');
    this.waveCanvas = this.host.querySelector('#sfx-wave-canvas');
    this.pitchCanvas = this.host.querySelector('#sfx-pitch-canvas');
    this.ampCanvas = this.host.querySelector('#sfx-amp-canvas');
    this.pianoRollCanvas = this.host.querySelector('#sfx-pianoroll');

    this.drawWaveCanvas();
    if (asset.kind === 'wave') {
      this.drawPitchCurve(-1);
      this.drawAmpCurve(-1);
    } else {
      this.drawMidiPianoRoll(-1);
    }

    this.wireEvents(midiTotalDur);
  }

  private drawWaveCanvas(): void {
    const canvas = this.waveCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const wave = this.getWave();

    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, w, h);

    // Subtle grid
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    for (let gx = 1; gx < 8; gx++) {
      ctx.beginPath();
      ctx.moveTo((w * gx) / 8, 0);
      ctx.lineTo((w * gx) / 8, h);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148,163,184,0.38)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    // Filled area
    ctx.fillStyle = 'rgba(56,189,248,0.18)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    for (let i = 0; i < wave.length; i++) {
      const x = (i / (wave.length - 1)) * w;
      const y = h / 2 - wave[i] * (h * 0.44);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h / 2);
    ctx.closePath();
    ctx.fill();

    // Waveform stroke
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < wave.length; i++) {
      const x = (i / (wave.length - 1)) * w;
      const y = h / 2 - wave[i] * (h * 0.44);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private drawPitchCurve(playhead: number): void {
    const canvas = this.pitchCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const curve = this.getPitch();

    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148,163,184,0.3)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * w;
      const y = h / 2 - (curve[i] / 24) * (h * 0.44);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (playhead >= 0 && playhead <= 1) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playhead * w, 0);
      ctx.lineTo(playhead * w, h);
      ctx.stroke();
    }
  }

  private drawAmpCurve(playhead: number): void {
    const canvas = this.ampCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const curve = this.getAmp();

    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(34,197,94,0.22)';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * w;
      const y = h - 6 - curve[i] * (h - 12);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * w;
      const y = h - 6 - curve[i] * (h - 12);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (playhead >= 0 && playhead <= 1) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playhead * w, 0);
      ctx.lineTo(playhead * w, h);
      ctx.stroke();
    }
  }

  private drawMidiPianoRoll(playhead: number): void {
    const canvas = this.pianoRollCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const asset = this.current();
    const notes = asset.midiNotes || [];
    const muted = new Set(asset.midiMutedTracks || []);

    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, w, h);

    if (notes.length === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Drop a .mid file here or pick a built-in MIDI motif on the left', w / 2, h / 2);
      return;
    }

    let minP = 127;
    let maxP = 0;
    let maxT = 0.2;
    for (const n of notes) {
      if (n.pitch < minP) minP = n.pitch;
      if (n.pitch > maxP) maxP = n.pitch;
      if (n.start + n.duration > maxT) maxT = n.start + n.duration;
    }
    minP = Math.max(0, minP - 2);
    maxP = Math.min(127, maxP + 2);
    const pSpan = Math.max(12, maxP - minP);

    const trimStart = Math.max(0, Math.min(maxT, asset.midiTrimStart || 0));
    const trimEnd = Math.max(trimStart, Math.min(maxT, asset.midiTrimEnd ?? maxT));

    // Highlight active trim window
    const x0 = (trimStart / maxT) * w;
    const x1 = (trimEnd / maxT) * w;
    ctx.fillStyle = 'rgba(34,197,94,0.10)';
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), h);
    ctx.strokeStyle = 'rgba(34,197,94,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, 0, Math.max(2, x1 - x0), h);

    const curSongTime = playhead >= 0 ? trimStart + playhead * (trimEnd - trimStart) : -1;

    for (const n of notes) {
      const isMuted = muted.has(n.track);
      const nx = (n.start / maxT) * w;
      const nw = Math.max(3, (n.duration / maxT) * w);
      const ny = h - 8 - ((n.pitch - minP) / pSpan) * (h - 16);
      const nh = Math.max(4, Math.min(10, (h - 16) / pSpan));
      const isLit = !isMuted && curSongTime >= n.start && curSongTime <= n.start + n.duration;

      ctx.fillStyle = isMuted
        ? 'rgba(148,163,184,0.22)'
        : isLit
        ? '#fef08a'
        : n.channel === 9
        ? '#f97316'
        : TRACK_COLORS[n.track % TRACK_COLORS.length];
      ctx.fillRect(nx, ny - nh / 2, nw, nh);
    }

    if (playhead >= 0 && playhead <= 1) {
      const px = x0 + playhead * (x1 - x0);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }

  private async importMidiFromFile(file: File): Promise<void> {
    try {
      const ab = await file.arrayBuffer();
      if (this.disposed || !this.host.isConnected) return;
      const parsed = parseMidiFile(ab);
      if (parsed.notes.length === 0) {
        this.onToast('That MIDI file contains no playable notes.');
        return;
      }
      const cleanName = file.name.replace(/\.(mid|midi)$/i, '').slice(0, 28) || 'Imported MIDI';
      const asset = createSfxAsset(cleanName, 'midi');
      asset.midiNotes = parsed.notes;
      asset.midiBpm = parsed.bpm;
      asset.midiTrimStart = 0;
      asset.midiTrimEnd = parsed.duration;
      asset.duration = parsed.duration;
      asset.midiMutedTracks = [];
      asset.midiTimbre = 'chiptune';
      if (this.assets.length >= 32) {
        this.onToast('Max 32 custom SFX per Place.');
        return;
      }
      this.clearPlay5Timers();
      this.pushUndo();
      this.assets.push(asset);
      this.selectedId = asset.id;
      this.emitChange();
      this.render();
      this.onToast(`Imported "${cleanName}" (${parsed.notes.length} notes, ${parsed.bpm} BPM).`);
      if (this.liveAudition) this.playAssetWithMeter(asset);
    } catch (err) {
      if (this.disposed || !this.host.isConnected) return;
      this.onToast(`MIDI import failed: ${(err as Error).message}`);
    }
  }

  private wireEvents(midiTotalDur: number): void {
    const asset = this.current();
    const midiFileInput = this.host.querySelector<HTMLInputElement>('#sfx-midi-file');

    this.host.querySelector('#sfx-add-wave')?.addEventListener('click', () => {
      if (this.assets.length >= 32) { this.onToast('Max 32 custom SFX per Place.'); return; }
      const next = createSfxAsset(`SFX ${this.assets.length + 1}`, 'wave');
      this.clearPlay5Timers();
      this.pushUndo();
      this.assets.push(next);
      this.selectedId = next.id;
      this.emitChange();
      this.render();
    });

    this.host.querySelector('#sfx-add-midi')?.addEventListener('click', () => midiFileInput?.click());
    this.host.querySelector('#sfx-browse-midi')?.addEventListener('click', () => midiFileInput?.click());
    midiFileInput?.addEventListener('change', () => {
      const f = midiFileInput.files?.[0];
      if (f) void this.importMidiFromFile(f);
      midiFileInput.value = '';
    });

    // Drag-and-drop .mid support
    const dropzone = this.host.querySelector<HTMLElement>('#sfx-dropzone');
    dropzone?.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('ring-2', 'ring-[#196ec7]'); });
    dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('ring-2', 'ring-[#196ec7]'));
    dropzone?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('ring-2', 'ring-[#196ec7]');
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.importMidiFromFile(f);
    });

    this.host.querySelector('#sfx-undo')?.addEventListener('click', () => {
      if (this.undo()) this.onToast('Undid last SFX change.');
    });

    // Library select / quick-play / delete
    this.host.querySelectorAll<HTMLButtonElement>('[data-sfx-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.clearPlay5Timers();
        this.selectedId = btn.dataset.sfxSelect!;
        this.render();
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-sfx-quickplay]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const found = this.assets.find((a) => a.id === btn.dataset.sfxQuickplay);
        if (found) this.playAssetWithMeter(found);
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-sfx-del]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (this.assets.length <= 1) return;
        const delId = btn.dataset.sfxDel!;
        const target = this.assets.find((a) => a.id === delId);
        if (!target) return;
        const ok = await rbConfirm('Delete Custom SFX', `Delete audio asset "${target.name}"?`, 'Delete', true);
        if (!ok || this.disposed || !this.host.isConnected || this.assets.length <= 1) return;
        const liveTarget = this.assets.find((a) => a.id === delId);
        if (!liveTarget) return;
        this.clearPlay5Timers();
        this.player.stop();
        this.pushUndo();
        this.assets = this.assets.filter((a) => a.id !== delId);
        if (this.assets.length > 0 && !this.assets.some((a) => a.id === this.selectedId)) {
          this.selectedId = this.assets[0]?.id ?? this.selectedId;
        }
        this.emitChange();
        this.render();
        this.onToast(`Deleted SFX "${liveTarget.name}".`);
      });
    });

    // Presets & MIDI motifs
    this.host.querySelectorAll<HTMLButtonElement>('[data-sfx-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = SFX_PRESET_GROUPS.flatMap((g) => g.items).find((p) => p.id === btn.dataset.sfxPreset);
        if (!item) return;
        const created = createSfxAsset(item.label, 'wave');
        created.patch = item.patch();
        if (this.assets.length >= 32) {
          this.onToast('Max 32 custom SFX per Place.');
          return;
        }
        this.clearPlay5Timers();
        this.pushUndo();
        this.assets.push(created);
        this.selectedId = created.id;
        this.emitChange();
        this.render();
        if (this.liveAudition) this.playAssetWithMeter(created);
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-midi-motif]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.midiMotif as 'fanfare' | 'boss' | 'chime' | 'arp';
        const notes = makeBuiltInMidiNotes(kind);
        const dur = notes.reduce((m, n) => Math.max(m, n.start + n.duration), 1);
        const created = createSfxAsset(`MIDI ${btn.textContent?.trim() || kind}`, 'midi');
        created.midiNotes = notes;
        created.midiTrimStart = 0;
        created.midiTrimEnd = +dur.toFixed(2);
        created.duration = +dur.toFixed(2);
        created.midiTimbre = 'chiptune';
        if (this.assets.length >= 32) {
          this.onToast('Max 32 custom SFX per Place.');
          return;
        }
        this.clearPlay5Timers();
        this.pushUndo();
        this.assets.push(created);
        this.selectedId = created.id;
        this.emitChange();
        this.render();
        if (this.liveAudition) this.playAssetWithMeter(created);
      });
    });

    let syncPanelBaseline = (): void => {};

    // Top bar controls
    const nameInput = this.host.querySelector<HTMLInputElement>('#sfx-name');
    let nameUndoPushed = false;
    nameInput?.addEventListener('input', (e) => {
      if (!nameUndoPushed) {
        this.pushUndo();
        nameUndoPushed = true;
      }
      asset.name = (e.target as HTMLInputElement).value.slice(0, 32) || 'SFX';
      this.host.querySelectorAll<HTMLElement>('[data-sfx-item-name]').forEach((el) => {
        if (el.dataset.sfxItemName === asset.id) el.textContent = asset.name;
      });
      const snippetEl = this.host.querySelector<HTMLElement>('#sfx-script-name');
      if (snippetEl) snippetEl.textContent = asset.name;
      syncPanelBaseline();
      this.emitChange();
    });
    nameInput?.addEventListener('blur', () => { nameUndoPushed = false; });
    this.host.querySelectorAll<HTMLButtonElement>('[data-sfx-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.sfxKind as 'wave' | 'midi';
        if (asset.kind === k) return;
        this.clearPlay5Timers();
        this.pushUndo();
        asset.kind = k;
        if (k === 'midi' && (!asset.midiNotes || asset.midiNotes.length === 0)) {
          asset.midiNotes = makeBuiltInMidiNotes('fanfare');
          asset.midiTrimStart = 0;
          asset.midiTrimEnd = 1.9;
        }
        this.emitChange();
        this.render();
      });
    });
    this.host.querySelector<HTMLInputElement>('#sfx-live-aud')?.addEventListener('change', (e) => {
      this.liveAudition = (e.target as HTMLInputElement).checked;
    });
    this.host.querySelector('#sfx-play')?.addEventListener('click', () => {
      this.clearPlay5Timers();
      this.playAssetWithMeter(asset);
    });
    this.host.querySelector('#sfx-stop')?.addEventListener('click', () => {
      this.clearPlay5Timers();
      this.player.stop();
    });

    // Waveform shape presets & brushes
    this.host.querySelectorAll<HTMLButtonElement>('[data-wshape]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pushUndo();
        this.setWave(makeWavePreset(btn.dataset.wshape as Parameters<typeof makeWavePreset>[0]));
        this.drawWaveCanvas();
        syncPanelBaseline();
        this.emitChange();
        if (this.liveAudition) this.auditionWave(asset, 0.24);
      });
    });
    this.host.querySelector('#sfx-w-smooth')?.addEventListener('click', () => {
      this.pushUndo();
      this.setWave(smoothWave(this.getWave()));
      this.drawWaveCanvas();
      syncPanelBaseline();
      this.emitChange();
      if (this.liveAudition) this.auditionWave(asset, 0.22);
    });
    this.host.querySelector('#sfx-w-norm')?.addEventListener('click', () => {
      this.pushUndo();
      this.setWave(normalizeWave(this.getWave()));
      this.drawWaveCanvas();
      syncPanelBaseline();
      this.emitChange();
      if (this.liveAudition) this.auditionWave(asset, 0.22);
    });
    this.host.querySelector('#sfx-w-mirror')?.addEventListener('click', () => {
      this.pushUndo();
      this.setWave(mirrorWave(this.getWave()));
      this.drawWaveCanvas();
      syncPanelBaseline();
      this.emitChange();
      if (this.liveAudition) this.auditionWave(asset, 0.22);
    });

    // Mini Piano keys (pointer + keyboard accessible)
    this.host.querySelectorAll<HTMLButtonElement>('[data-piano-note]').forEach((btn) => {
      const playKey = () => {
        const note = Number(btn.dataset.pianoNote) || 60;
        this.playNoteWithMeter(asset, note, 0.32);
      };
      btn.addEventListener('pointerdown', playKey);
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          playKey();
        }
      });
    });

    // Drawable canvases (with smooth interpolation between pointer samples!)
    this.wireDrawableCanvas(this.waveCanvas, this.getWave(), -1, 1, () => {
      this.drawWaveCanvas();
      const now = performance.now();
      if (this.liveAudition && now - this.lastDrawAuditionMs > 160) {
        this.lastDrawAuditionMs = now;
        this.auditionWave(asset, 0.14);
      }
    }, () => {
      syncPanelBaseline();
      this.emitChange();
      if (this.liveAudition) this.auditionWave(asset, 0.24);
    }, () => this.pushUndo());

    if (asset.kind === 'wave') {
      this.wireDrawableCanvas(this.pitchCanvas, this.getPitch(), -24, 24, () => {
        this.drawPitchCurve(-1);
      }, () => {
        syncPanelBaseline();
        this.emitChange();
        if (this.liveAudition) this.playAssetWithMeter(asset);
      }, () => this.pushUndo());
      this.wireDrawableCanvas(this.ampCanvas, this.getAmp(), 0, 1, () => {
        this.drawAmpCurve(-1);
      }, () => {
        syncPanelBaseline();
        this.emitChange();
        if (this.liveAudition) this.playAssetWithMeter(asset);
      }, () => this.pushUndo());

      this.host.querySelectorAll<HTMLButtonElement>('[data-pcurve]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.pushUndo();
          this.setPitch(makeDefaultPitchCurve(btn.dataset.pcurve as Parameters<typeof makeDefaultPitchCurve>[0]));
          this.drawPitchCurve(-1);
          syncPanelBaseline();
          this.emitChange();
          if (this.liveAudition) this.playAssetWithMeter(asset);
        });
      });
      this.host.querySelectorAll<HTMLButtonElement>('[data-acurve]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.pushUndo();
          this.setAmp(makeDefaultAmpCurve(btn.dataset.acurve as Parameters<typeof makeDefaultAmpCurve>[0]));
          this.drawAmpCurve(-1);
          syncPanelBaseline();
          this.emitChange();
          if (this.liveAudition) this.playAssetWithMeter(asset);
        });
      });

      const panelHost = this.host.querySelector<HTMLElement>('#sfx-layer-panel');
      if (panelHost && asset.patch) {
        let panelBaseline = this.cloneAssets(this.assets);
        let panelBaselineJson = JSON.stringify(panelBaseline);
        let panelLiveDirty = false;
        syncPanelBaseline = () => {
          panelLiveDirty = false;
          panelBaseline = this.cloneAssets(this.assets);
          panelBaselineJson = JSON.stringify(panelBaseline);
        };
        const onEdit = (kind: LayerPanelEdit) => {
          if (kind === 'live') {
            if (!panelLiveDirty) {
              this.pushUndoSnapshot(panelBaseline, this.selectedId);
              panelLiveDirty = true;
            }
            this.emitChange();
            return;
          }
          if (kind === 'structure') {
            const currentJson = JSON.stringify(this.cloneAssets(this.assets));
            if (currentJson !== panelBaselineJson) {
              this.pushUndoSnapshot(panelBaseline, this.selectedId);
            }
            this.emitChange();
            this.render();
            return;
          }
          if (kind === 'commit') {
            if (!panelLiveDirty) {
              const currentJson = JSON.stringify(this.cloneAssets(this.assets));
              if (currentJson !== panelBaselineJson) {
                this.pushUndoSnapshot(panelBaseline, this.selectedId);
              }
            }
            panelLiveDirty = false;
            panelBaseline = this.cloneAssets(this.assets);
            panelBaselineJson = JSON.stringify(panelBaseline);
            this.emitChange();
            if (this.liveAudition) this.playAssetWithMeter(asset);
            renderLayerPanel(panelHost, asset.patch!, this.layerState, onEdit); // refresh layer summaries
            this.wirePlay5(panelHost, asset);
          }
        };
        renderLayerPanel(panelHost, asset.patch, this.layerState, onEdit);
        this.wirePlay5(panelHost, asset);
      }
    } else {
      // MIDI controls
      this.host.querySelectorAll<HTMLInputElement>('[data-midi-track]').forEach((cb) => {
        cb.addEventListener('change', () => {
          this.pushUndo();
          const tr = Number(cb.dataset.midiTrack);
          const muted = new Set(asset.midiMutedTracks || []);
          if (cb.checked) muted.delete(tr);
          else muted.add(tr);
          asset.midiMutedTracks = Array.from(muted);
          this.drawMidiPianoRoll(-1);
          this.emitChange();
          if (this.liveAudition) this.playAssetWithMeter(asset);
        });
      });
      this.host.querySelector<HTMLSelectElement>('#sfx-m-timbre')?.addEventListener('change', (e) => {
        this.pushUndo();
        asset.midiTimbre = (e.target as HTMLSelectElement).value as CustomSfxAsset['midiTimbre'];
        this.emitChange();
        if (this.liveAudition) this.playAssetWithMeter(asset);
      });
      const bindMidiSlider = (id: string, lblId: string, apply: (v: number) => string) => {
        const el = this.host.querySelector<HTMLInputElement>(id);
        const lbl = this.host.querySelector<HTMLElement>(lblId);
        let sliderUndoPushed = false;
        el?.addEventListener('input', () => {
          if (!sliderUndoPushed) {
            this.pushUndo();
            sliderUndoPushed = true;
          }
          const text = apply(Number(el.value));
          if (lbl) lbl.textContent = text;
          this.drawMidiPianoRoll(-1);
          this.emitChange();
        });
        el?.addEventListener('change', () => {
          sliderUndoPushed = false;
          if (this.liveAudition) this.playAssetWithMeter(asset);
        });
      };
      bindMidiSlider('#sfx-m-spd', '#sfx-v-spd', (v) => { asset.midiSpeed = v; return `${v.toFixed(2)}x`; });
      bindMidiSlider('#sfx-m-t0', '#sfx-v-t0', (v) => {
        asset.midiTrimStart = Math.min(v, (asset.midiTrimEnd ?? midiTotalDur) - 0.1);
        return `${asset.midiTrimStart.toFixed(2)}s`;
      });
      bindMidiSlider('#sfx-m-t1', '#sfx-v-t1', (v) => {
        asset.midiTrimEnd = Math.max(v, (asset.midiTrimStart || 0) + 0.1);
        return `${asset.midiTrimEnd.toFixed(2)}s`;
      });
      bindMidiSlider('#sfx-m-vol', '#sfx-v-mvol', (v) => { asset.volume = v; return `${Math.round(v * 100)}%`; });
    }
  }

  /** Wave edits audition the whole patch as it plays in game; MIDI mode previews the drawn timbre at C4. */
  private auditionWave(asset: CustomSfxAsset, duration: number): void {
    if (asset.kind === 'wave') this.playAssetWithMeter(asset);
    else this.playNoteWithMeter(asset, 60, duration);
  }

  private wirePlay5(panelHost: HTMLElement, asset: CustomSfxAsset): void {
    panelHost.querySelector('#sfx-play5')?.addEventListener('click', () => {
      this.clearPlay5Timers();
      for (let i = 0; i < 5; i++) {
        const timer = setTimeout(() => {
          const idx = this.play5Timers.indexOf(timer);
          if (idx >= 0) this.play5Timers.splice(idx, 1);
          if (!this.disposed) this.playAssetWithMeter(asset, false);
        }, i * 450);
        this.play5Timers.push(timer);
      }
    });
  }

  private wireDrawableCanvas(
    canvas: HTMLCanvasElement | null,
    targetArr: number[],
    minVal: number,
    maxVal: number,
    onStroke: () => void,
    onEnd: () => void,
    onStart?: () => void
  ): void {
    if (!canvas) return;
    let drawing = false;
    let lastIdx = -1;
    let lastVal = 0;

    const applyPointer = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      const idx = Math.round(nx * (targetArr.length - 1));
      const val = +(maxVal - ny * (maxVal - minVal)).toFixed(3);
      if (lastIdx >= 0 && lastIdx !== idx) {
        const step = idx > lastIdx ? 1 : -1;
        const span = Math.abs(idx - lastIdx);
        for (let i = lastIdx; i !== idx + step; i += step) {
          const t = Math.abs(i - lastIdx) / span;
          targetArr[i] = +(lastVal + (val - lastVal) * t).toFixed(3);
        }
      } else {
        targetArr[idx] = val;
      }
      lastIdx = idx;
      lastVal = val;
      onStroke();
    };

    canvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      lastIdx = -1;
      onStart?.();
      canvas.setPointerCapture(e.pointerId);
      applyPointer(e.clientX, e.clientY);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      applyPointer(e.clientX, e.clientY);
    });
    const finish = () => {
      if (!drawing) return;
      drawing = false;
      lastIdx = -1;
      onEnd();
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
  }
}
