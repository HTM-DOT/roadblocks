// SFX editor v2 panel: sound settings, layer list, selected-layer controls, effects and variation.
// Mutates the patch in place; the editor owns saving, audition and the wave/pitch/amp canvases.
import { MAX_PATCH_LAYERS, type SoundPatch, type PatchLayer, type Adsr, type Material } from '../engine/audio/patch';
import { addLayer, removeLayer, moveLayer, adsrToCurve, layerTemplate, type LayerKind } from './sfxPatchModel';
import { midiNoteToName } from './sfxSynth';
import { uiIcon } from '../ui/uiIcons';

/** live: slider dragging · commit: value settled (audition) · structure: layers/selection/mode changed (re-render). */
export type LayerPanelEdit = 'live' | 'commit' | 'structure';

interface Ctl { label: string; min: number; max: number; step: number; get: () => number; set: (v: number) => void; fmt: (v: number) => string }

const hz = (v: number) => `${Math.round(v)} Hz`;
const sec = (v: number) => `${v.toFixed(3)}s`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const note = (v: number) => `${Math.round(v)} Hz (${midiNoteToName(Math.round(69 + 12 * Math.log2(Math.max(20, v) / 440)))})`;

function layerSummary(l: PatchLayer): string {
  if (l.kind === 'tone') return `Tone · ${Array.isArray(l.wave) ? 'drawn' : l.wave} ${Math.round(l.baseFreq)} Hz`;
  if (l.kind === 'body') return `Body · ${Array.isArray(l.material) ? 'custom' : l.material} ${Math.round(l.baseFreq)} Hz`;
  return `Noise · ${l.filter} ${Math.round(l.cutoff)} Hz`;
}

function adsrCtls(env: Adsr): Ctl[] {
  return [
    { label: 'Attack', min: 0, max: 2, step: 0.001, get: () => env.attack, set: (v) => { env.attack = v; }, fmt: sec },
    { label: 'Decay', min: 0.001, max: 2, step: 0.001, get: () => env.decay, set: (v) => { env.decay = v; }, fmt: sec },
    { label: 'Sustain', min: 0, max: 1, step: 0.01, get: () => env.sustain, set: (v) => { env.sustain = v; }, fmt: pct },
    { label: 'Release', min: 0, max: 5, step: 0.001, get: () => env.release, set: (v) => { env.release = v; }, fmt: sec },
  ];
}

function sliderHtml(c: Ctl, idx: number): string {
  return `<label class="space-y-0.5 block">
    <div class="flex justify-between font-bold text-rb-sm"><span>${c.label}</span><span data-lp-val="${idx}">${c.fmt(c.get())}</span></div>
    <input data-lp-ctl="${idx}" type="range" min="${c.min}" max="${c.max}" step="${c.step}" value="${c.get()}" class="w-full" />
  </label>`;
}

const GRID = 'grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1.5';
const HEAD = 'font-bold text-rb-blue-dark';
const SMALL_BTN = 'px-1.5 py-0.5 rounded bg-[#f1f5f9] border border-[#cbd5e1] hover:border-rb-blue font-bold text-rb-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

export function renderLayerPanel(
  host: HTMLElement,
  patch: SoundPatch,
  state: { selected: number },
  onEdit: (kind: LayerPanelEdit) => void,
): void {
  state.selected = Math.max(0, Math.min(patch.layers.length - 1, state.selected));
  const layer = patch.layers[state.selected];
  const ctls: Ctl[] = [];
  const add = (list: Ctl[]) => list.map((c) => { ctls.push(c); return sliderHtml(c, ctls.length - 1); }).join('');

  const soundHtml = add([
    { label: 'Duration', min: 0.02, max: 5, step: 0.01, get: () => patch.duration, set: (v) => { patch.duration = v; }, fmt: (v) => `${v.toFixed(2)}s` },
    { label: 'Lowpass', min: 300, max: 18000, step: 50, get: () => patch.lowpass, set: (v) => { patch.lowpass = v; }, fmt: hz },
    { label: 'Volume', min: 0, max: 1, step: 0.01, get: () => patch.volume, set: (v) => { patch.volume = v; }, fmt: pct },
  ]);

  const common: Ctl[] = [
    { label: 'Gain', min: 0, max: 1.5, step: 0.01, get: () => layer.gain, set: (v) => { layer.gain = v; }, fmt: pct },
    { label: 'Start offset', min: 0, max: 2, step: 0.005, get: () => layer.offset, set: (v) => { layer.offset = v; }, fmt: sec },
  ];
  let kindHtml = '';
  if (layer.kind === 'tone') {
    const vib = () => (layer.vibrato ??= { rate: 6, depth: 0 });
    const drawMode = Array.isArray(layer.env);
    kindHtml = `<div class="${GRID}">${add([
      ...common,
      { label: 'Base freq', min: 40, max: 4000, step: 1, get: () => layer.baseFreq, set: (v) => { layer.baseFreq = v; }, fmt: note },
      { label: 'Vibrato rate', min: 0.1, max: 60, step: 0.1, get: () => layer.vibrato?.rate ?? 6, set: (v) => { vib().rate = v; }, fmt: (v) => `${v.toFixed(1)} Hz` },
      { label: 'Vibrato depth', min: 0, max: 2000, step: 1, get: () => layer.vibrato?.depth ?? 0, set: (v) => { vib().depth = v; }, fmt: hz },
    ])}</div>
    <div class="flex items-center gap-2 pt-1">
      <span class="font-bold text-rb-sm">Envelope</span>
      <div class="inline-flex rounded border border-[#aeb7c4] overflow-hidden">
        <button data-lp-env="adsr" type="button" class="px-2 py-0.5 font-bold text-rb-sm ${drawMode ? 'bg-white text-[#243040]' : 'bg-rb-blue text-white'}">ADSR</button>
        <button data-lp-env="draw" type="button" class="px-2 py-0.5 font-bold text-rb-sm border-l border-[#aeb7c4] ${drawMode ? 'bg-rb-blue text-white' : 'bg-white text-[#243040]'}">Draw</button>
      </div>
      ${drawMode ? '<span class="text-rb-sm text-rb-text-3">Draw it on the Volume Envelope canvas below.</span>' : ''}
    </div>
    ${Array.isArray(layer.env) ? '' : `<div class="${GRID}">${add(adsrCtls(layer.env))}</div>`}`;
  } else if (layer.kind === 'body') {
    const mat = Array.isArray(layer.material) ? 'custom' : layer.material;
    kindHtml = `<div class="${GRID}">
      <label class="space-y-0.5 block"><div class="font-bold text-rb-sm">Material</div>
        <select data-lp-material class="w-full bg-white border border-[#aeb7c4] rounded px-1.5 py-0.5 text-[11px] font-bold">
          ${(['plastic', 'rubber', 'wood', 'metal'] as const).map((m) => `<option value="${m}" ${m === mat ? 'selected' : ''}>${m}</option>`).join('')}
          ${mat === 'custom' ? '<option value="custom" selected>custom</option>' : ''}
        </select></label>
      ${add([
        ...common,
        { label: 'Base freq', min: 40, max: 4000, step: 1, get: () => layer.baseFreq, set: (v) => { layer.baseFreq = v; }, fmt: note },
        { label: 'Decay', min: 0.005, max: 2, step: 0.005, get: () => layer.decay, set: (v) => { layer.decay = v; }, fmt: sec },
      ])}</div>`;
  } else {
    const env = Array.isArray(layer.env) ? null : layer.env;
    const drawMode = env === null;
    kindHtml = `<div class="${GRID}">
      <label class="space-y-0.5 block"><div class="font-bold text-rb-sm">Filter</div>
        <select data-lp-filter class="w-full bg-white border border-[#aeb7c4] rounded px-1.5 py-0.5 text-[11px] font-bold">
          ${(['lowpass', 'highpass', 'bandpass'] as const).map((f) => `<option value="${f}" ${f === layer.filter ? 'selected' : ''}>${f}</option>`).join('')}
        </select></label>
      <label class="inline-flex items-center gap-1 font-bold text-rb-sm cursor-pointer select-none self-end pb-1">
        <input data-lp-sweep type="checkbox" ${layer.cutoffEnd !== undefined ? 'checked' : ''} /> Sweep cutoff
      </label>
      ${add([
        ...common,
        { label: 'Cutoff', min: 20, max: 18000, step: 10, get: () => layer.cutoff, set: (v) => { layer.cutoff = v; }, fmt: hz },
        ...(layer.cutoffEnd !== undefined
          ? [{ label: 'Sweep to', min: 20, max: 18000, step: 10, get: () => layer.cutoffEnd ?? layer.cutoff, set: (v: number) => { layer.cutoffEnd = v; }, fmt: hz }]
          : []),
        { label: 'Q', min: 0.1, max: 30, step: 0.1, get: () => layer.q, set: (v) => { layer.q = v; }, fmt: (v) => v.toFixed(1) },
      ])}</div>
      <div class="flex items-center gap-2 pt-1">
        <span class="font-bold text-rb-sm">Envelope</span>
        <div class="inline-flex rounded border border-[#aeb7c4] overflow-hidden">
          <button data-lp-env="adsr" type="button" class="px-2 py-0.5 font-bold text-rb-sm ${drawMode ? 'bg-white text-[#243040]' : 'bg-rb-blue text-white'}">ADSR</button>
          <button data-lp-env="draw" type="button" class="px-2 py-0.5 font-bold text-rb-sm border-l border-[#aeb7c4] ${drawMode ? 'bg-rb-blue text-white' : 'bg-white text-[#243040]'}">Draw</button>
        </div>
        ${drawMode ? '<span class="text-rb-sm text-rb-text-3">Draw it on the Volume Envelope canvas below.</span>' : ''}
      </div>
      ${env ? `<div class="${GRID}">${add(adsrCtls(env))}</div>` : ''}`;
  }

  const fxHtml = add([
    { label: 'Saturation', min: 0, max: 1, step: 0.01, get: () => patch.fx.saturation, set: (v) => { patch.fx.saturation = v; }, fmt: pct },
    { label: 'Chorus mix', min: 0, max: 1, step: 0.01, get: () => patch.fx.chorus.mix, set: (v) => { patch.fx.chorus.mix = v; }, fmt: pct },
    { label: 'Chorus rate', min: 0.1, max: 10, step: 0.1, get: () => patch.fx.chorus.rate, set: (v) => { patch.fx.chorus.rate = v; }, fmt: (v) => `${v.toFixed(1)} Hz` },
    { label: 'Chorus depth', min: 0, max: 0.02, step: 0.0005, get: () => patch.fx.chorus.depth, set: (v) => { patch.fx.chorus.depth = v; }, fmt: (v) => `${(v * 1000).toFixed(1)} ms` },
    { label: 'Reverb', min: 0, max: 1, step: 0.01, get: () => patch.fx.reverb, set: (v) => { patch.fx.reverb = v; }, fmt: pct },
  ]);
  const varHtml = add([
    { label: 'Pitch', min: 0, max: 0.5, step: 0.005, get: () => patch.variation.pitch, set: (v) => { patch.variation.pitch = v; }, fmt: (v) => `±${Math.round(v * 100)}%` },
    { label: 'Gain', min: 0, max: 0.9, step: 0.01, get: () => patch.variation.gain, set: (v) => { patch.variation.gain = v; }, fmt: (v) => `−${Math.round(v * 100)}%` },
    { label: 'Timing', min: 0, max: 0.1, step: 0.001, get: () => patch.variation.time, set: (v) => { patch.variation.time = v; }, fmt: (v) => `${Math.round(v * 1000)} ms` },
  ]);

  const full = patch.layers.length >= MAX_PATCH_LAYERS;
  const single = patch.layers.length <= 1;
  host.innerHTML = `
    <div class="rbx-subpanel p-2.5 bg-white space-y-1.5">
      <span class="${HEAD}">Sound</span>
      <div class="grid grid-cols-3 gap-3">${soundHtml}</div>
    </div>
    <div class="rbx-subpanel p-2.5 bg-white space-y-1.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="${HEAD}">Layers (${patch.layers.length}/${MAX_PATCH_LAYERS})</span>
        <div class="flex gap-1">
          ${(['tone', 'body', 'noise'] as const).map((k) => `<button data-lp-add="${k}" type="button" class="${SMALL_BTN}" ${full ? 'disabled' : ''}>+ ${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}
        </div>
      </div>
      <div class="space-y-1">
        ${patch.layers.map((l, i) => `
          <div class="flex items-center gap-1.5 px-2 py-1 rounded border ${
            i === state.selected ? 'bg-[#dbeafe] border-rb-blue text-[#0f3b70]' : 'bg-white border-[#c8d0db] text-[#243040] hover:bg-[#f8fafc]'
          }">
            <button data-lp-select="${i}" type="button" aria-pressed="${i === state.selected}" class="font-bold flex-1 min-w-0 truncate text-left cursor-pointer bg-transparent border-0 p-0 focus-visible:outline-2 focus-visible:outline-rb-blue rounded">${i + 1}. ${layerSummary(l)}</button>
            <button data-lp-move="${i}:-1" type="button" class="${SMALL_BTN}" title="Move up" aria-label="Move layer up" ${i === 0 ? 'disabled' : ''}>▲</button>
            <button data-lp-move="${i}:1" type="button" class="${SMALL_BTN}" title="Move down" aria-label="Move layer down" ${i === patch.layers.length - 1 ? 'disabled' : ''}>▼</button>
            <button data-lp-remove="${i}" type="button" class="${SMALL_BTN} text-[#b91c1c]" title="Remove" aria-label="Remove layer" ${single ? 'disabled' : ''}>${uiIcon('close', 'w-3 h-3')}</button>
          </div>`).join('')}
      </div>
      <div class="pt-1 border-t border-[#e2e8f0] space-y-1.5">
        <span class="font-bold text-[#243040]">Layer ${state.selected + 1}: ${layer.kind}</span>
        ${kindHtml}
      </div>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div class="rbx-subpanel p-2.5 bg-white space-y-1.5">
        <span class="${HEAD}">Effects</span>
        <div class="grid grid-cols-2 gap-x-3 gap-y-1.5">${fxHtml}</div>
      </div>
      <div class="rbx-subpanel p-2.5 bg-white space-y-1.5">
        <div class="flex items-center justify-between">
          <span class="${HEAD}">Variation (each play)</span>
          <button id="sfx-play5" type="button" class="rbx-btn-play px-2.5 py-0.5 rounded font-bold text-[11px]">Play ×5</button>
        </div>
        <div class="grid grid-cols-3 gap-3">${varHtml}</div>
      </div>
    </div>`;

  host.querySelectorAll<HTMLInputElement>('[data-lp-ctl]').forEach((el) => {
    const c = ctls[Number(el.dataset.lpCtl)];
    const lbl = host.querySelector<HTMLElement>(`[data-lp-val="${el.dataset.lpCtl}"]`);
    el.addEventListener('input', () => {
      c.set(Number(el.value));
      if (lbl) lbl.textContent = c.fmt(c.get());
      onEdit('live');
    });
    el.addEventListener('change', () => onEdit('commit'));
  });

  const structure = () => onEdit('structure');
  host.querySelectorAll<HTMLButtonElement>('[data-lp-select]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.lpSelect);
      if (i === state.selected) return;
      state.selected = i;
      structure();
    });
  });
  host.querySelectorAll<HTMLButtonElement>('[data-lp-add]').forEach((b) => b.addEventListener('click', () => {
    if (addLayer(patch, b.dataset.lpAdd as LayerKind)) { state.selected = patch.layers.length - 1; structure(); }
  }));
  host.querySelectorAll<HTMLButtonElement>('[data-lp-remove]').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.lpRemove);
    if (removeLayer(patch, i)) { if (state.selected >= i && state.selected > 0) state.selected--; structure(); }
  }));
  host.querySelectorAll<HTMLButtonElement>('[data-lp-move]').forEach((b) => b.addEventListener('click', () => {
    const [i, d] = (b.dataset.lpMove || '0:1').split(':').map(Number);
    if (moveLayer(patch, i, d as -1 | 1)) { if (state.selected === i) state.selected = i + d; else if (state.selected === i + d) state.selected = i; structure(); }
  }));
  host.querySelectorAll<HTMLButtonElement>('[data-lp-env]').forEach((b) => b.addEventListener('click', () => {
    if (layer.kind !== 'tone' && layer.kind !== 'noise') return;
    const wantDraw = b.dataset.lpEnv === 'draw';
    if (wantDraw === Array.isArray(layer.env)) return;
    layer.env = wantDraw ? adsrToCurve(layer.env as Adsr, patch.duration) : { ...((layerTemplate(layer.kind) as { env: Adsr }).env) };
    structure();
  }));
  host.querySelector<HTMLSelectElement>('[data-lp-material]')?.addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (layer.kind === 'body' && v !== 'custom') { layer.material = v as Material; structure(); }
  });
  host.querySelector<HTMLSelectElement>('[data-lp-filter]')?.addEventListener('change', (e) => {
    if (layer.kind === 'noise') { layer.filter = (e.target as HTMLSelectElement).value as typeof layer.filter; structure(); }
  });
  host.querySelector<HTMLInputElement>('[data-lp-sweep]')?.addEventListener('change', (e) => {
    if (layer.kind !== 'noise') return;
    if ((e.target as HTMLInputElement).checked) layer.cutoffEnd = Math.min(18000, layer.cutoff * 2);
    else delete layer.cutoffEnd;
    structure();
  });
}
