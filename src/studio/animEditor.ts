// Roadblocks Studio Animation Editor — keyframe animations for the R6 avatar rig, saved with the place
// and played in-game by the "Play Animation" script block. Preview is a 2D front + side projection.

import {
  ANIM_CHANNELS,
  ANIM_CH_COUNT,
  MAX_ANIMATIONS,
  MAX_ANIM_KEYS,
  ROOT_Y_CH,
  sampleAnimation,
  type CustomAnimation,
} from '../engine/charLook';
import { rbConfirm } from '../ui/rbDialog';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const CH_LABELS: Record<string, string> = {
  headPitch: 'Head nod', headYaw: 'Head turn',
  lArmSwing: 'Left arm swing', lArmRaise: 'Left arm raise', rArmSwing: 'Right arm swing', rArmRaise: 'Right arm raise',
  lLegSwing: 'Left leg swing', lLegRaise: 'Left leg raise', rLegSwing: 'Right leg swing', rLegRaise: 'Right leg raise',
  rootY: 'Body height',
};
const KEY_EPS = 0.02;
const rest = (): number[] => new Array(ANIM_CH_COUNT).fill(0);
const newId = () => 'anim-' + Math.random().toString(36).slice(2, 8);

/** Example: right arm waves overhead (loop). */
function waveExample(): CustomAnimation {
  const p = (raise: number, swing: number) => { const v = rest(); v[5] = raise; v[4] = swing; return v; };
  return { id: newId(), name: 'Wave', duration: 1.2, loop: true, keys: [
    { t: 0, p: p(150, 0) }, { t: 0.3, p: p(120, 10) }, { t: 0.6, p: p(150, 0) }, { t: 0.9, p: p(120, 10) }, { t: 1.2, p: p(150, 0) },
  ] };
}

// --- 2D preview of the posed R6 rig (same Euler convention as the engine: R = Ry·Rx·Rz) ---
type V3 = [number, number, number];
function axes(yaw: number, pitch: number, roll: number): [V3, V3, V3] {
  const cx = Math.cos(pitch), sx = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw), cz = Math.cos(roll), sz = Math.sin(roll);
  return [
    [cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz],
    [-cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz],
    [sy * cx, -sx, cy * cx],
  ];
}

interface PreviewPart { c: V3; ax: [V3, V3, V3]; size: V3; color: string }
function posedParts(p: ArrayLike<number>): PreviewPart[] {
  const D = Math.PI / 180;
  const y0 = p[ROOT_Y_CH];
  const parts: PreviewPart[] = [
    { c: [0, 3 + y0, 0], ax: axes(0, 0, 0), size: [2, 2, 1], color: '#0d69ac' },
    { c: [0, 4.58 + y0, 0], ax: axes(p[1] * D, p[0] * D, 0), size: [1.18, 1.18, 1.18], color: '#f5cd30' },
  ];
  const limb = (lx: number, pivotY: number, half: number, len: number, a: number, r: number, color: string) => {
    const ax = axes(0, a, r);
    const Y = ax[1];
    parts.push({ c: [lx - half * Y[0], pivotY + y0 - half * Y[1], -half * Y[2]], ax, size: [0.98, len, 0.98], color });
  };
  limb(-0.5, 2, 1, 2, -p[6] * D, -p[7] * D, '#4b974b');
  limb(0.5, 2, 1, 2, -p[8] * D, p[9] * D, '#4b974b');
  limb(-1.5, 3.85, 0.92, 1.96, -p[2] * D, -p[3] * D, '#f5cd30');
  limb(1.5, 3.85, 0.92, 1.96, -p[4] * D, p[5] * D, '#f5cd30');
  return parts;
}

const FACES = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
function drawRig(ctx: CanvasRenderingContext2D, pose: ArrayLike<number>, ox: number, oy: number, scale: number, side: boolean): void {
  // Front: we face the avatar (its +x appears on our left). Side: avatar faces right.
  const proj = (v: V3): [number, number, number] => side ? [ox + v[2] * scale, oy - v[1] * scale, -v[0]] : [ox - v[0] * scale, oy - v[1] * scale, v[2]];
  const faces: { pts: [number, number][]; depth: number; color: string; shade: number }[] = [];
  for (const part of posedParts(pose)) {
    const corners: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      const sx = (i & 4 ? 0.5 : -0.5) * part.size[0], sy = (i & 2 ? 0.5 : -0.5) * part.size[1], sz = (i & 1 ? 0.5 : -0.5) * part.size[2];
      const [X, Y, Z] = part.ax;
      corners.push(proj([
        part.c[0] + X[0] * sx + Y[0] * sy + Z[0] * sz,
        part.c[1] + X[1] * sx + Y[1] * sy + Z[1] * sz,
        part.c[2] + X[2] * sx + Y[2] * sy + Z[2] * sz,
      ]));
    }
    for (const f of FACES) {
      const pts = f.map((k) => [corners[k][0], corners[k][1]] as [number, number]);
      const depth = f.reduce((s, k) => s + corners[k][2], 0) / 4;
      // Faces seen edge-on are darker; shade by projected area
      let area = 0;
      for (let k = 0; k < 4; k++) { const a = pts[k], b = pts[(k + 1) % 4]; area += a[0] * b[1] - b[0] * a[1]; }
      faces.push({ pts, depth, color: part.color, shade: Math.min(1, Math.abs(area) / (scale * scale * 1.2)) });
    }
  }
  faces.sort((a, b) => a.depth - b.depth);
  for (const f of faces) {
    ctx.beginPath();
    ctx.moveTo(f.pts[0][0], f.pts[0][1]);
    for (let k = 1; k < 4; k++) ctx.lineTo(f.pts[k][0], f.pts[k][1]);
    ctx.closePath();
    ctx.fillStyle = f.color;
    ctx.globalAlpha = 0.55 + 0.45 * f.shade;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.stroke();
  }
}

export class AnimationEditor {
  private host: HTMLElement;
  private anims: CustomAnimation[];
  private onChange: (next: CustomAnimation[]) => void;
  private onToast?: (msg: string) => void;
  private static readonly MAX_UNDO = 30;
  private undoStack: Array<{ anims: CustomAnimation[]; selId: string | null; time: number }> = [];
  private lastMaxKeyToastAt = 0;
  private activeIdx = 0;
  private time = 0;
  private playing = false;
  private raf = 0;
  private lastTs = 0;
  private readonly pose = new Float32Array(ANIM_CH_COUNT);
  private disposed = false;

  constructor(
    host: HTMLElement,
    initial: CustomAnimation[],
    onChange: (next: CustomAnimation[]) => void,
    onToast?: (msg: string) => void
  ) {
    this.host = host;
    this.anims = initial.map((a) => this.sanitizeAnim(a));
    this.onChange = onChange;
    this.onToast = onToast;
  }

  private sanitizeAnim(a: CustomAnimation): CustomAnimation {
    const duration = Number.isFinite(a.duration) ? Math.max(0.1, Math.min(30, a.duration)) : 1;
    return {
      ...a,
      duration,
      keys: a.keys.map((k) => ({
        t: Number.isFinite(k.t) ? Math.max(0, Math.min(duration, k.t)) : 0,
        p: k.p.slice(),
      })),
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.stopPlayback();
  }

  public getAnimations(): CustomAnimation[] {
    return this.anims.map((a) => ({ ...a, keys: a.keys.map((k) => ({ t: k.t, p: k.p.slice() })) }));
  }

  public setAnimations(next: CustomAnimation[]): void {
    this.stopPlayback();
    this.undoStack = [];
    this.anims = next.slice(0, MAX_ANIMATIONS).map((a) => this.sanitizeAnim(a));
    this.activeIdx = 0;
    this.time = 0;
    this.emit();
    this.render();
  }

  private cloneAnims(list: CustomAnimation[]): CustomAnimation[] {
    return list.map((a) => ({ ...a, keys: a.keys.map((k) => ({ t: k.t, p: k.p.slice() })) }));
  }

  private pushUndo(): void {
    this.undoStack.push({
      anims: this.cloneAnims(this.anims),
      selId: this.active?.id ?? null,
      time: this.time,
    });
    if (this.undoStack.length > AnimationEditor.MAX_UNDO) {
      this.undoStack.shift();
    }
    this.syncUndoButton();
  }

  private syncUndoButton(): void {
    const btn = this.host.querySelector<HTMLButtonElement>('#an-undo');
    if (btn) btn.disabled = this.undoStack.length === 0;
  }

  private notifyMaxKeys(): void {
    const now = Date.now();
    if (now - this.lastMaxKeyToastAt < 1500) return;
    this.lastMaxKeyToastAt = now;
    this.onToast?.(`Maximum ${MAX_ANIM_KEYS} keyframes reached.`);
  }

  public undo(): boolean {
    if (!this.undoStack || this.undoStack.length === 0) return false;
    this.stopPlayback();
    const snap = this.undoStack.pop()!;
    this.anims = this.cloneAnims(snap.anims);
    if (snap.selId) {
      const idx = this.anims.findIndex((x) => x.id === snap.selId);
      this.activeIdx = idx >= 0 ? idx : Math.max(0, Math.min(this.activeIdx, this.anims.length - 1));
    } else {
      this.activeIdx = Math.max(0, Math.min(this.activeIdx, this.anims.length - 1));
    }
    const restored = this.active;
    this.time = restored ? Math.max(0, Math.min(snap.time, restored.duration)) : 0;
    this.emit();
    this.render();
    return true;
  }

  private get active(): CustomAnimation | null {
    return this.anims[this.activeIdx] || null;
  }

  private emit(): void {
    this.onChange(this.getAnimations());
  }

  private keyAtTime(a: CustomAnimation): number {
    return a.keys.findIndex((k) => Math.abs(k.t - this.time) < KEY_EPS);
  }

  /** Current pose: the key at this time, else the sampled in-between (rest when no keys). */
  private currentPose(): ArrayLike<number> {
    const a = this.active;
    if (!a) return rest();
    if (!sampleAnimation({ ...a, loop: false }, Math.min(this.time, a.duration), this.pose)) return rest();
    return this.pose;
  }

  public render(): void {
    if (this.activeIdx >= this.anims.length) this.activeIdx = Math.max(0, this.anims.length - 1);
    const a = this.active;
    const pose = this.currentPose();
    const keyIdx = a ? this.keyAtTime(a) : -1;
    const atAnimCap = this.anims.length >= MAX_ANIMATIONS;
    const atKeyCap = !!a && keyIdx < 0 && a.keys.length >= MAX_ANIM_KEYS;
    this.host.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 text-xs h-full">
        <div class="lg:col-span-3 rbx-subpanel p-3 space-y-2 flex flex-col">
          <div class="flex items-center justify-between gap-1">
            <div class="font-bold text-sm text-rb-blue-dark">Animations (${this.anims.length}/${MAX_ANIMATIONS})</div>
            <button id="an-undo" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px] font-bold" ${this.undoStack.length > 0 ? '' : 'disabled'} title="Undo (Ctrl+Z)">Undo</button>
          </div>
          <div class="flex gap-1.5">
            <button id="an-new" type="button" class="rbx-btn-blue px-2.5 py-1 rounded text-[11px] font-bold" ${atAnimCap ? 'disabled title="Maximum animations reached"' : ''}>+ New</button>
            <button id="an-example" type="button" class="bg-white border border-[#aeb7c4] px-2.5 py-1 rounded text-[11px] font-bold" ${atAnimCap ? 'disabled title="Maximum animations reached"' : ''}>+ Wave example</button>
          </div>
          ${atAnimCap ? `<div class="text-[11px] font-bold text-[#92400e] bg-[#fffbeb] border border-[#f59e0b] rounded px-2 py-1">Limit of ${MAX_ANIMATIONS} animations reached.</div>` : ''}
          <div class="space-y-1 flex-1 overflow-y-auto max-h-[420px]">
            ${this.anims.length === 0
              ? `<div class="p-4 text-center text-rb-text-3 border border-dashed border-[#c3cbd6] rounded">No animations yet. Create one, pose keyframes, then use the <strong>Play Animation</strong> block in a script.</div>`
              : this.anims.map((x, idx) => `
                  <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded border ${idx === this.activeIdx ? 'bg-[#dbeafe] border-rb-blue' : 'bg-white border-[#c3cbd6] hover:bg-[#f4f7fb]'}">
                    <button data-an-sel="${idx}" type="button" aria-pressed="${idx === this.activeIdx}" class="min-w-0 flex-1 text-left cursor-pointer">
                      <div class="font-bold text-[#16202c] truncate">${esc(x.name)}</div>
                      <div class="text-[10px] text-rb-text-3">${x.duration.toFixed(2)}s · ${x.keys.length} keys${x.loop ? ' · loop' : ''}</div>
                    </button>
                    <button data-an-del="${idx}" type="button" class="text-[#b91c1c] font-bold px-1.5 hover:bg-[#fee2e2] rounded shrink-0 cursor-pointer" title="Delete animation" aria-label="Delete animation">×</button>
                  </div>`).join('')}
          </div>
        </div>
        <div class="lg:col-span-9 rbx-subpanel p-3 space-y-3">
          ${!a ? `<div class="py-12 text-center text-rb-text-3"><div class="text-sm font-bold text-rb-blue-dark mb-1">Roadblocks Animation Editor</div><p>Pose the avatar on a timeline. Scripts play it with <code>Play Animation</code>.</p></div>` : `
            <div class="flex flex-wrap items-end gap-2.5 border-b border-[#d0d7e0] pb-2">
              <div><label for="an-name" class="block font-bold text-[#354354] mb-0.5">Name</label>
                <input id="an-name" type="text" maxlength="32" value="${esc(a.name)}" class="bg-white border border-[#aeb7c4] rounded px-2 py-1 w-40" /></div>
              <div><label for="an-dur" class="block font-bold text-[#354354] mb-0.5">Duration (s)</label>
                <input id="an-dur" type="number" min="0.1" max="30" step="0.1" value="${a.duration}" class="bg-white border border-[#aeb7c4] rounded px-2 py-1 w-20" /></div>
              <label class="flex items-center gap-1.5 font-bold text-[#243040] cursor-pointer pb-1"><input id="an-loop" type="checkbox" ${a.loop ? 'checked' : ''} /> Loop</label>
              <button id="an-play" type="button" class="rbx-btn-blue px-3 py-1 rounded font-bold">${this.playing ? 'Pause' : 'Play'}</button>
              <div class="text-[10px] text-rb-text-3 pb-1">Script: <code>Play Animation "${esc(a.name)}"</code></div>
            </div>
            <div class="grid grid-cols-1 xl:grid-cols-2 gap-3">
              <div class="space-y-2">
                <canvas id="an-canvas" width="360" height="240" class="w-full max-w-[360px] bg-[#eef3f9] border border-[#c3cbd6] rounded"></canvas>
                <div class="flex justify-between text-[10px] text-rb-text-3 max-w-[360px] px-6"><span>Front</span><span>Side</span></div>
                <div>
                  <div class="flex items-center justify-between font-bold text-[#354354]"><span>Time <span id="an-time-val">${this.time.toFixed(2)}</span>s</span>
                    <span class="flex gap-1">
                      <button id="an-key" type="button" class="bg-white border border-[#aeb7c4] px-2 py-0.5 rounded font-bold" ${atKeyCap ? `disabled title="Maximum ${MAX_ANIM_KEYS} keyframes reached"` : ''}>${keyIdx >= 0 ? 'Key set' : '+ Key'}</button>
                      <button id="an-unkey" type="button" class="bg-white border border-[#aeb7c4] px-2 py-0.5 rounded font-bold text-[#b91c1c]" ${keyIdx >= 0 ? '' : 'disabled'}>Delete key</button>
                    </span></div>
                  <input id="an-time" type="range" min="0" max="${a.duration}" step="0.01" value="${this.time}" class="w-full" aria-label="Timeline" />
                  <div class="relative h-4 bg-[#dde4ee] rounded">
                    ${a.keys.map((k, i) => `<button data-an-key="${i}" type="button" title="Key at ${k.t.toFixed(2)}s" aria-label="Key at ${k.t.toFixed(2)}s" class="absolute top-0 w-2.5 h-4 -ml-[5px] rounded-sm ${i === keyIdx ? 'bg-[#f59e0b]' : 'bg-rb-blue'}" style="left:${(k.t / a.duration) * 100}%"></button>`).join('')}
                  </div>
                </div>
              </div>
              <div class="space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <div class="text-[10px] text-rb-text-3">Moving a slider keys the pose at the current time${a.keys.length >= MAX_ANIM_KEYS ? ` (limit ${MAX_ANIM_KEYS} keys reached)` : ''}.</div>
                  <button id="an-reset-pose" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px] font-bold shrink-0">Reset Pose</button>
                </div>
                ${ANIM_CHANNELS.map((ch, i) => {
                  const isRoot = i === ROOT_Y_CH;
                  return `<div class="flex items-center gap-2">
                    <label for="an-ch-${i}" class="w-28 font-bold text-[#354354]">${CH_LABELS[ch]}</label>
                    <input id="an-ch-${i}" data-an-ch="${i}" type="range" min="${isRoot ? -3 : -180}" max="${isRoot ? 3 : 180}" step="${isRoot ? 0.05 : 1}" value="${pose[i]}" class="flex-1" />
                    <span data-an-chv="${i}" class="w-10 text-right tabular-nums">${isRoot ? Number(pose[i]).toFixed(2) : Math.round(pose[i])}</span>
                  </div>`;
                }).join('')}
              </div>
            </div>`}
        </div>
      </div>`;
    this.bind();
    this.drawPreview();
  }

  private drawPreview(): void {
    const canvas = this.host.querySelector<HTMLCanvasElement>('#an-canvas');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const pose = this.currentPose();
    ctx.strokeStyle = '#c3cbd6';
    ctx.beginPath(); ctx.moveTo(0, 200); ctx.lineTo(canvas.width, 200); ctx.stroke();
    drawRig(ctx, pose, 95, 200, 28, false);
    drawRig(ctx, pose, 265, 200, 28, true);
  }

  /** Updates time-dependent widgets without rebuilding the DOM (keeps slider drags smooth). */
  private refreshLive(): void {
    const a = this.active;
    if (!a) return;
    const pose = this.currentPose();
    const tv = this.host.querySelector('#an-time-val');
    if (tv) tv.textContent = this.time.toFixed(2);
    const ts = this.host.querySelector<HTMLInputElement>('#an-time');
    if (ts) ts.value = String(this.time);
    this.host.querySelectorAll<HTMLInputElement>('[data-an-ch]').forEach((el) => {
      const i = Number(el.dataset.anCh);
      if (document.activeElement !== el) el.value = String(pose[i]);
      const lab = this.host.querySelector(`[data-an-chv="${i}"]`);
      if (lab) lab.textContent = i === ROOT_Y_CH ? Number(pose[i]).toFixed(2) : String(Math.round(pose[i]));
    });
    this.drawPreview();
  }

  public stopPlayback(): void {
    this.playing = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private tick = (ts: number): void => {
    const a = this.active;
    if (!this.playing || !a || !this.host.isConnected) { this.stopPlayback(); return; }
    const dt = this.lastTs ? (ts - this.lastTs) / 1000 : 0;
    this.lastTs = ts;
    this.time += dt;
    const dur = Math.max(0.1, Number.isFinite(a.duration) ? a.duration : 1);
    if (this.time > dur) {
      if (a.loop) this.time %= dur;
      else { this.time = dur; this.stopPlayback(); this.render(); return; }
    }
    this.refreshLive();
    this.raf = requestAnimationFrame(this.tick);
  };

  private bind(): void {
    const q = <T extends HTMLElement>(sel: string) => this.host.querySelector<T>(sel);
    const add = (anim: CustomAnimation) => {
      if (this.anims.length >= MAX_ANIMATIONS) {
        this.onToast?.(`Maximum ${MAX_ANIMATIONS} animations reached.`);
        return;
      }
      this.stopPlayback();
      this.pushUndo();
      this.anims.push(anim);
      this.activeIdx = this.anims.length - 1;
      this.time = 0;
      this.emit(); this.render();
    };
    q('#an-undo')?.addEventListener('click', () => {
      if (this.undo()) this.onToast?.('Undid last animation change.');
    });
    q('#an-new')?.addEventListener('click', () =>
      add({ id: newId(), name: `Animation ${this.anims.length + 1}`, duration: 1, loop: false, keys: [{ t: 0, p: rest() }, { t: 1, p: rest() }] }));
    q('#an-example')?.addEventListener('click', () => add(waveExample()));
    this.host.querySelectorAll<HTMLElement>('[data-an-sel]').forEach((el) => {
      const selectAnim = () => {
        this.stopPlayback();
        this.activeIdx = Number(el.dataset.anSel);
        this.time = 0;
        this.render();
      };
      el.addEventListener('click', selectAnim);
      el.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !(e.target as HTMLElement).closest('button')) {
          e.preventDefault();
          selectAnim();
        }
      });
    });
    this.host.querySelectorAll<HTMLElement>('[data-an-del]').forEach((el) => el.addEventListener('click', async (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.anDel);
      const target = this.anims[idx];
      if (!target) return;
      const ok = await rbConfirm(
        'Delete Animation',
        `Delete animation "${target.name}" (${target.keys.length} keyframe${target.keys.length === 1 ? '' : 's'})?`,
        'Delete',
        true
      );
      if (!ok || this.disposed || !this.host.isConnected) return;
      const curIdx = this.anims.indexOf(target);
      if (curIdx < 0) return;
      this.pushUndo();
      this.stopPlayback();
      this.anims.splice(curIdx, 1);
      if (curIdx < this.activeIdx) {
        this.activeIdx--;
      } else if (this.activeIdx >= this.anims.length) {
        this.activeIdx = Math.max(0, this.anims.length - 1);
      }
      const nextActive = this.active;
      this.time = nextActive ? Math.max(0, Math.min(this.time, nextActive.duration)) : 0;
      this.emit(); this.render();
      this.onToast?.(`Deleted animation "${target.name}".`);
    }));
    const a = this.active;
    if (!a) return;
    q<HTMLInputElement>('#an-name')?.addEventListener('change', (e) => {
      const nextName = (e.target as HTMLInputElement).value.trim().slice(0, 32) || a.name;
      if (nextName === a.name) return;
      this.pushUndo();
      a.name = nextName;
      this.emit(); this.render();
    });
    q<HTMLInputElement>('#an-dur')?.addEventListener('change', (e) => {
      const d = Number((e.target as HTMLInputElement).value);
      const nextDur = Math.max(0.1, Math.min(30, Number.isFinite(d) ? d : a.duration));
      this.pushUndo();
      a.duration = nextDur;
      a.keys.sort((x, y) => x.t - y.t);
      const deduped: { t: number; p: number[] }[] = [];
      for (const k of a.keys) {
        const t = Math.max(0, Math.min(a.duration, k.t));
        const prev = deduped[deduped.length - 1];
        if (prev && Math.abs(prev.t - t) <= 1e-4) {
          deduped[deduped.length - 1] = { t, p: k.p.slice() };
        } else {
          deduped.push({ t, p: k.p.slice() });
        }
      }
      a.keys = deduped;
      this.time = Math.min(this.time, a.duration);
      this.emit(); this.render();
    });
    q<HTMLInputElement>('#an-loop')?.addEventListener('change', (e) => {
      this.pushUndo();
      a.loop = (e.target as HTMLInputElement).checked;
      this.emit(); this.render();
    });
    q('#an-play')?.addEventListener('click', () => {
      if (this.playing) { this.stopPlayback(); this.render(); return; }
      if (this.time >= a.duration) this.time = 0;
      this.playing = true;
      this.lastTs = 0;
      this.render();
      this.raf = requestAnimationFrame(this.tick);
    });
    q<HTMLInputElement>('#an-time')?.addEventListener('input', (e) => {
      this.stopPlayback();
      this.time = Number((e.target as HTMLInputElement).value);
      this.refreshLive();
    });
    const rerenderPreservingFocus = (focusId?: string) => {
      this.render();
      if (focusId) this.host.querySelector<HTMLElement>(`#${focusId}`)?.focus();
    };
    q<HTMLInputElement>('#an-time')?.addEventListener('change', () => {
      const fid = (document.activeElement as HTMLElement | null)?.id;
      rerenderPreservingFocus(fid === 'an-time' ? 'an-time' : undefined);
    });
    this.host.querySelectorAll<HTMLElement>('[data-an-key]').forEach((el) => el.addEventListener('click', () => {
      this.stopPlayback();
      this.time = a.keys[Number(el.dataset.anKey)]?.t ?? 0;
      this.render();
    }));
    q('#an-key')?.addEventListener('click', () => {
      const willAdd = this.keyAtTime(a) < 0 && a.keys.length < MAX_ANIM_KEYS;
      if (willAdd) this.pushUndo();
      const k = this.ensureKey(a, true);
      if (!k) return;
      this.emit(); this.render();
    });
    q('#an-unkey')?.addEventListener('click', () => {
      const i = this.keyAtTime(a);
      if (i < 0) return;
      this.pushUndo();
      a.keys.splice(i, 1);
      this.emit(); this.render();
    });
    q('#an-reset-pose')?.addEventListener('click', () => {
      this.stopPlayback();
      if (this.keyAtTime(a) < 0 && a.keys.length >= MAX_ANIM_KEYS) {
        this.notifyMaxKeys();
        return;
      }
      this.pushUndo();
      const k = this.ensureKey(a, true);
      if (!k) return;
      k.p = rest();
      this.emit(); this.render();
      this.onToast?.('Pose reset to rest.');
    });
    this.host.querySelectorAll<HTMLInputElement>('[data-an-ch]').forEach((el) => {
      let sliderUndoPushed = false;
      el.addEventListener('input', () => {
        this.stopPlayback();
        const ch = Number(el.dataset.anCh);
        const hasKey = this.keyAtTime(a) >= 0;
        if (!hasKey && a.keys.length >= MAX_ANIM_KEYS) {
          this.notifyMaxKeys();
          const evaluated = this.currentPose();
          el.value = String(evaluated[ch]);
          const lab = this.host.querySelector(`[data-an-chv="${ch}"]`);
          if (lab) lab.textContent = ch === ROOT_Y_CH ? Number(evaluated[ch]).toFixed(2) : String(Math.round(evaluated[ch]));
          return;
        }
        if (!sliderUndoPushed) {
          this.pushUndo();
          sliderUndoPushed = true;
        }
        const k = this.ensureKey(a, false);
        if (!k) {
          this.notifyMaxKeys();
          const evaluated = this.currentPose();
          el.value = String(evaluated[ch]);
          return;
        }
        k.p[ch] = Number(el.value);
        this.refreshLive();
      });
      el.addEventListener('change', () => {
        sliderUndoPushed = false;
        const fid = (document.activeElement as HTMLElement | null)?.id;
        this.emit();
        rerenderPreservingFocus(fid && fid.startsWith('an-ch-') ? fid : undefined);
      });
    });
  }

  /** The key at the current time, created from the in-between pose when missing. Null when the key cap is hit. */
  private ensureKey(a: CustomAnimation, notifyCap = false): { t: number; p: number[] } | null {
    const i = this.keyAtTime(a);
    if (i >= 0) return a.keys[i];
    if (a.keys.length >= MAX_ANIM_KEYS) {
      if (notifyCap) this.notifyMaxKeys();
      return null;
    }
    const k = { t: Math.round(this.time * 100) / 100, p: Array.from(this.currentPose()) };
    a.keys.push(k);
    a.keys.sort((x, y) => x.t - y.t);
    return k;
  }
}
