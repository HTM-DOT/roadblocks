// Roadblocks Studio Custom Tool Creator — visual designer for custom weapons, staffs,
// blasters, melee hammers, and utility items with custom 3D shapes, BrickColors, and script hooks.

import type { CustomSfxAsset, CustomToolDef } from '../../server/types';
import { BRICK_PALETTE } from '../engine/avatar';
import { getSoundEngine } from '../engine/audio';
import { rbConfirm } from '../ui/rbDialog';
import { CustomSfxPlayer } from './sfxSynth';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeHex(hex: string | undefined, fallback: string): string {
  return hex && /^#[0-9a-fA-F]{3,8}$/.test(hex) ? hex : fallback;
}

function renderToolPreviewSvg(tool: CustomToolDef): string {
  const primary = safeHex(BRICK_PALETTE[tool.colorIdx]?.hex, '#94a3b8');
  const accent = safeHex(BRICK_PALETTE[tool.accentColorIdx]?.hex, '#38bdf8');
  let body = '';
  switch (tool.shape) {
    case 'launcher':
      body = `
        <rect x="46" y="12" width="26" height="6" rx="1.5" fill="${primary}" stroke="#1e293b" stroke-width="1.5" />
        <rect x="52" y="42" width="12" height="14" rx="2" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="24" y="18" width="84" height="24" rx="3" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="16" y="15" width="10" height="30" rx="2" fill="${accent}" stroke="#1e293b" stroke-width="2" />
        <rect x="104" y="14" width="12" height="32" rx="2" fill="${accent}" stroke="#1e293b" stroke-width="2" />
        <polygon points="116,18 130,30 116,42" fill="${accent}" stroke="#1e293b" stroke-width="2" stroke-linejoin="round" />`;
      break;
    case 'staff':
      body = `
        <rect x="18" y="28" width="86" height="9" rx="2" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="86" y="24" width="8" height="17" rx="1.5" fill="${accent}" stroke="#1e293b" stroke-width="1.5" />
        <rect x="96" y="26" width="6" height="13" rx="1" fill="${primary}" stroke="#1e293b" stroke-width="1.5" />
        <polygon points="114,14 128,32 114,50 100,32" fill="${accent}" stroke="#1e293b" stroke-width="2" stroke-linejoin="round" />
        <polygon points="114,21 121,32 114,43 107,32" fill="#ffffff" fill-opacity="0.35" />`;
      break;
    case 'sword':
      body = `
        <rect x="14" y="26" width="8" height="12" rx="2" fill="${accent}" stroke="#1e293b" stroke-width="2" />
        <rect x="22" y="28" width="20" height="8" rx="1" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <polygon points="51,22 114,22 128,32 114,42 51,42" fill="${primary}" stroke="#1e293b" stroke-width="2" stroke-linejoin="round" />
        <line x1="56" y1="32" x2="112" y2="32" stroke="${accent}" stroke-width="3" stroke-linecap="round" />
        <rect x="42" y="14" width="9" height="36" rx="2" fill="${accent}" stroke="#1e293b" stroke-width="2" />`;
      break;
    case 'hammer':
      body = `
        <rect x="18" y="27" width="68" height="10" rx="2" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="24" y="27" width="14" height="10" fill="${accent}" stroke="#1e293b" stroke-width="1.5" />
        <rect x="82" y="10" width="38" height="44" rx="3" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="82" y="10" width="38" height="9" rx="2" fill="${accent}" stroke="#1e293b" stroke-width="2" />
        <rect x="82" y="45" width="38" height="9" rx="2" fill="${accent}" stroke="#1e293b" stroke-width="2" />`;
      break;
    case 'wand':
      body = `
        <rect x="20" y="29" width="82" height="7" rx="2" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="92" y="26" width="8" height="13" rx="1.5" fill="${accent}" stroke="#1e293b" stroke-width="1.5" />
        <polygon points="114,12 119,27 132,32 119,37 114,52 109,37 96,32 109,27" fill="${accent}" stroke="#1e293b" stroke-width="2" stroke-linejoin="round" />`;
      break;
    case 'blaster':
    default:
      body = `
        <rect x="36" y="34" width="14" height="22" rx="2" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="40" y="12" width="16" height="6" rx="1" fill="${accent}" stroke="#1e293b" stroke-width="1.5" />
        <rect x="28" y="18" width="66" height="20" rx="3" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="94" y="21" width="22" height="12" rx="1.5" fill="${primary}" stroke="#1e293b" stroke-width="2" />
        <rect x="114" y="21" width="8" height="12" rx="1.5" fill="${accent}" stroke="#1e293b" stroke-width="2" />
        <rect x="44" y="23" width="38" height="7" rx="1.5" fill="${accent}" stroke="#1e293b" stroke-width="1.5" />`;
      break;
  }
  return `<svg viewBox="0 0 140 64" class="w-36 h-16 shrink-0" aria-hidden="true" focusable="false">${body}</svg>`;
}

export const CUSTOM_TOOL_PRESETS: ReadonlyArray<{ label: string; make: () => CustomToolDef }> = [
  {
    label: 'Laser Blaster (Beam)',
    make: () => ({
      id: 'tool-' + Math.random().toString(36).slice(2, 7),
      name: 'Laser Blaster',
      kind: 'beam',
      shape: 'blaster',
      colorIdx: 12,
      accentColorIdx: 6,
      damage: 28,
      cooldown: 0.32,
      speed: 90,
      range: 180,
      blastRadius: 0,
      gravityScale: 0,
      sfx: 'Slingshot',
      giveByDefault: true,
      scriptEvent: 'laser_shot',
    }),
  },
  {
    label: 'Fire Staff (Projectile)',
    make: () => ({
      id: 'tool-' + Math.random().toString(36).slice(2, 7),
      name: 'Fire Staff',
      kind: 'projectile',
      shape: 'staff',
      colorIdx: 16,
      accentColorIdx: 5,
      damage: 34,
      cooldown: 0.55,
      speed: 72,
      range: 140,
      blastRadius: 0,
      gravityScale: 0.18,
      sfx: 'Rocket',
      giveByDefault: true,
      scriptEvent: 'fire_cast',
    }),
  },
  {
    label: 'Mega Launcher (Explosive)',
    make: () => ({
      id: 'tool-' + Math.random().toString(36).slice(2, 7),
      name: 'Mega Launcher',
      kind: 'explosive',
      shape: 'launcher',
      colorIdx: 3,
      accentColorIdx: 4,
      damage: 75,
      cooldown: 1.25,
      speed: 60,
      range: 220,
      blastRadius: 10,
      gravityScale: 0.05,
      sfx: 'Rocket',
      giveByDefault: true,
      scriptEvent: 'mega_blast',
    }),
  },
  {
    label: 'Ban Hammer (Melee)',
    make: () => ({
      id: 'tool-' + Math.random().toString(36).slice(2, 7),
      name: 'Ban Hammer',
      kind: 'melee',
      shape: 'hammer',
      colorIdx: 12,
      accentColorIdx: 3,
      damage: 65,
      cooldown: 0.6,
      speed: 40,
      range: 7.5,
      blastRadius: 0,
      gravityScale: 0,
      sfx: 'Lunge',
      giveByDefault: true,
      scriptEvent: 'ban_smash',
    }),
  },
  {
    label: 'Heal Wand (Utility)',
    make: () => ({
      id: 'tool-' + Math.random().toString(36).slice(2, 7),
      name: 'Heal Wand',
      kind: 'utility',
      shape: 'wand',
      colorIdx: 2,
      accentColorIdx: 6,
      damage: 25,
      cooldown: 1.5,
      speed: 50,
      range: 20,
      blastRadius: 0,
      gravityScale: 0,
      sfx: 'Chime',
      giveByDefault: true,
      scriptEvent: 'heal_aura',
    }),
  },
  {
    label: 'Energy Blade (Sword)',
    make: () => ({
      id: 'tool-' + Math.random().toString(36).slice(2, 7),
      name: 'Energy Blade',
      kind: 'melee',
      shape: 'sword',
      colorIdx: 6,
      accentColorIdx: 8,
      damage: 42,
      cooldown: 0.28,
      speed: 50,
      range: 5.5,
      blastRadius: 0,
      gravityScale: 0,
      sfx: 'Slash',
      giveByDefault: true,
      scriptEvent: 'energy_slash',
    }),
  },
];

const BUILTIN_TOOL_SFX = ['Slash', 'Lunge', 'Rocket', 'Slingshot', 'Chime', 'Interact'] as const;

export class CustomToolEditor {
  private host: HTMLElement;
  private tools: CustomToolDef[];
  private onChange: (next: CustomToolDef[]) => void;
  private onToast: (msg: string) => void;
  private getCustomSfx?: () => CustomSfxAsset[];
  private sfxPlayer: CustomSfxPlayer | null = null;
  private static readonly MAX_UNDO = 30;
  private undoStack: Array<{ tools: CustomToolDef[]; selectedId: string | null }> = [];
  private activeIdx = 0;
  private disposed = false;

  constructor(
    host: HTMLElement,
    initial: CustomToolDef[],
    onChange: (next: CustomToolDef[]) => void,
    onToast: (msg: string) => void,
    getCustomSfx?: () => CustomSfxAsset[]
  ) {
    this.host = host;
    this.tools = initial.map((t) => ({ ...t }));
    this.onChange = onChange;
    this.onToast = onToast;
    this.getCustomSfx = getCustomSfx;
    this.render();
  }

  public dispose(): void {
    this.disposed = true;
    this.sfxPlayer?.dispose();
    this.sfxPlayer = null;
  }

  private auditionSfx(sfxName: string): void {
    const customList = this.getCustomSfx?.() || [];
    const custom = customList.find((a) => a.name === sfxName);
    if (custom) {
      if (!this.sfxPlayer) this.sfxPlayer = new CustomSfxPlayer();
      this.sfxPlayer.playAsset(custom);
      return;
    }
    const snd = getSoundEngine();
    switch (sfxName) {
      case 'Slash': snd.playSwordSlash(); break;
      case 'Lunge': snd.playSwordLunge(); break;
      case 'Rocket': snd.playRocketLaunch(); break;
      case 'Slingshot': snd.playSlingshot(); break;
      case 'Chime': snd.playRoundChime(); break;
      case 'Interact': snd.playInteract(); break;
      default: snd.playInteract(); break;
    }
  }

  public getTools(): CustomToolDef[] {
    return this.tools.map((t) => ({ ...t }));
  }

  public setTools(next: CustomToolDef[]): void {
    this.undoStack = [];
    this.tools = next.slice(0, 16).map((t) => ({ ...t }));
    this.activeIdx = 0;
    this.emitAndRender();
  }

  private cloneTools(list: CustomToolDef[]): CustomToolDef[] {
    return list.map((t) => ({ ...t }));
  }

  private pushUndo(): void {
    this.undoStack.push({
      tools: this.cloneTools(this.tools),
      selectedId: this.tools[this.activeIdx]?.id ?? null,
    });
    if (this.undoStack.length > CustomToolEditor.MAX_UNDO) {
      this.undoStack.shift();
    }
    this.syncUndoButton();
  }

  private syncUndoButton(): void {
    const btn = this.host.querySelector<HTMLButtonElement>('#ct-undo');
    if (btn) btn.disabled = this.undoStack.length === 0;
  }

  public undo(): boolean {
    if (!this.undoStack || this.undoStack.length === 0) return false;
    const snap = this.undoStack.pop()!;
    this.tools = this.cloneTools(snap.tools);
    if (snap.selectedId) {
      const idx = this.tools.findIndex((t) => t.id === snap.selectedId);
      this.activeIdx = idx >= 0 ? idx : Math.max(0, Math.min(this.activeIdx, this.tools.length - 1));
    } else {
      this.activeIdx = Math.max(0, Math.min(this.activeIdx, this.tools.length - 1));
    }
    this.emitAndRender();
    return true;
  }

  private formatToolSubtitle(t: CustomToolDef): string {
    return `${t.kind} · ${t.shape} · ${t.damage} dmg · ${t.giveByDefault === false ? 'Shop/Script Only' : 'Starter'}`;
  }

  private updateActiveSidebarSubtitle(active: CustomToolDef): void {
    const sub = this.host.querySelector<HTMLElement>(`[data-ct-sub="${this.activeIdx}"]`);
    if (sub) sub.textContent = this.formatToolSubtitle(active);
  }

  private emitAndRender(): void {
    this.onChange(this.getTools());
    this.render();
  }

  public render(): void {
    if (this.activeIdx >= this.tools.length) this.activeIdx = Math.max(0, this.tools.length - 1);
    const active = this.tools[this.activeIdx] || null;
    const isBallistic = active ? (active.kind !== 'melee' && active.kind !== 'utility') : true;
    const customSfxAssets = this.getCustomSfx?.() || [];

    this.host.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 text-xs h-full">
        <!-- Left Sidebar: Presets & Tool List -->
        <div class="lg:col-span-4 rbx-subpanel p-3 space-y-2.5 flex flex-col">
          <div class="flex items-center justify-between gap-1.5">
            <div class="font-bold text-sm text-rb-blue-dark">Custom Tools (${this.tools.length}/16)</div>
            <div class="flex items-center gap-1">
              <button id="ct-undo" type="button" class="rbx-btn-grey px-2 py-1 rounded text-[11px] font-bold" ${this.undoStack.length > 0 ? '' : 'disabled'} title="Undo (Ctrl+Z)">Undo</button>
              <button id="ct-add-blank" type="button" class="rbx-btn-blue px-2.5 py-1 rounded text-[11px] font-bold">+ New Tool</button>
            </div>
          </div>
          <div>
            <label class="block text-[11px] font-bold text-[#354354] mb-1">Quick Preset</label>
            <select id="ct-preset" class="w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 text-xs">
              <option value="">+ Add from Preset...</option>
              ${CUSTOM_TOOL_PRESETS.map((p, idx) => `<option value="${idx}">${esc(p.label)}</option>`).join('')}
            </select>
          </div>
          <div class="space-y-1 flex-1 overflow-y-auto max-h-[380px]">
            ${this.tools.length === 0
              ? `<div class="p-4 text-center text-rb-text-3 border border-dashed border-[#c3cbd6] rounded">No custom tools yet. Click <strong>+ New Tool</strong> or pick a preset above, then equip it in Test Play!</div>`
              : this.tools.map((t, idx) => {
                  const hex = BRICK_PALETTE[t.colorIdx]?.hex || '#ccc';
                  const isSel = idx === this.activeIdx;
                  return `
                    <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded border ${isSel ? 'bg-[#dbeafe] border-rb-blue' : 'bg-white border-[#c3cbd6] hover:bg-[#f4f7fb]'}">
                      <button data-ct-sel="${idx}" type="button" aria-pressed="${isSel}" class="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer">
                        <span class="w-4 h-4 rounded-xs border border-black/30 shrink-0" style="background:${hex}"></span>
                        <div class="min-w-0">
                          <div class="font-bold text-[#16202c] truncate">${esc(t.name)}</div>
                          <div data-ct-sub="${idx}" class="text-[10px] text-rb-text-3">${esc(this.formatToolSubtitle(t))}</div>
                        </div>
                      </button>
                      <button data-ct-del="${idx}" type="button" class="text-[#b91c1c] font-bold px-1.5 hover:bg-[#fee2e2] rounded shrink-0 cursor-pointer" title="Delete Tool" aria-label="Delete tool">×</button>
                    </div>
                  `;
                }).join('')
            }
          </div>
        </div>

        <!-- Right Editor -->
        <div class="lg:col-span-8 rbx-subpanel p-3.5 space-y-3">
          ${!active
            ? `<div class="h-full flex flex-col items-center justify-center text-center text-rb-text-3 py-12">
                <div class="text-sm font-bold text-rb-blue-dark mb-1">Roadblocks Tool Creator</div>
                <p class="max-w-md">Design custom weapons, blasters, staffs, melee hammers, and heal wands with live 3D models, ballistics, and <code>When Custom Tool Used</code> script triggers.</p>
              </div>`
            : `
              <div class="flex items-center justify-between border-b border-[#d0d7e0] pb-2">
                <div class="font-bold text-sm text-rb-blue-dark">Editing: ${esc(active.name)}</div>
                <label class="flex items-center gap-1.5 font-bold text-[#243040] cursor-pointer" title="Automatically include in players' starter hotbar">
                  <input id="ct-starter" type="checkbox" ${active.giveByDefault !== false ? 'checked' : ''} /> Starter Hotbar
                </label>
              </div>
              <div id="ct-preview" class="flex items-center gap-3 p-2 rounded border border-[#c3cbd6] bg-[#eef3f9]">
                <div class="rounded border border-[#c3cbd6] bg-white px-2 py-1 flex items-center justify-center">
                  ${renderToolPreviewSvg(active)}
                </div>
                <div class="min-w-0 space-y-1 text-[11px] text-[#354354]">
                  <div class="font-bold text-rb-blue-dark capitalize">${esc(active.shape)} · ${esc(active.kind)}</div>
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="inline-flex items-center gap-1"><span class="w-3 h-3 rounded-xs border border-black/30 inline-block" style="background:${safeHex(BRICK_PALETTE[active.colorIdx]?.hex, '#94a3b8')}"></span>Primary</span>
                    <span class="inline-flex items-center gap-1"><span class="w-3 h-3 rounded-xs border border-black/30 inline-block" style="background:${safeHex(BRICK_PALETTE[active.accentColorIdx]?.hex, '#38bdf8')}"></span>Accent</span>
                  </div>
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label class="block font-bold text-[#354354] mb-0.5">Tool Name</label>
                  <input id="ct-name" type="text" maxlength="28" value="${esc(active.name)}" class="w-full bg-white border border-[#aeb7c4] rounded px-2 py-1" />
                </div>
                <div>
                  <label class="block font-bold text-[#354354] mb-0.5">Combat / Behavior Kind</label>
                  <select id="ct-kind" class="w-full bg-white border border-[#aeb7c4] rounded px-2 py-1">
                    ${(['beam', 'projectile', 'explosive', 'melee', 'utility'] as const).map((k) => `<option value="${k}" ${active.kind === k ? 'selected' : ''}>${k}</option>`).join('')}
                  </select>
                </div>
                <div>
                  <label class="block font-bold text-[#354354] mb-0.5">3D Held Model</label>
                  <select id="ct-shape" class="w-full bg-white border border-[#aeb7c4] rounded px-2 py-1">
                    ${(['blaster', 'launcher', 'staff', 'sword', 'hammer', 'wand'] as const).map((s) => `<option value="${s}" ${active.shape === s ? 'selected' : ''}>${s}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div class="font-bold text-[#354354] mb-1">Primary BrickColor (${BRICK_PALETTE[active.colorIdx]?.name || 'Custom'})</div>
                  <div class="grid grid-cols-8 gap-1">
                    ${BRICK_PALETTE.map((sw) => `<button data-ct-c1="${sw.id}" type="button" aria-label="Primary color ${esc(sw.name)}" aria-pressed="${sw.id === active.colorIdx}" title="${esc(sw.name)}" style="background:${sw.hex}" class="h-5 rounded-xs border cursor-pointer ${sw.id === active.colorIdx ? 'border-2 border-black ring-1 ring-[#196ec7]' : 'border-black/25'}"></button>`).join('')}
                  </div>
                </div>
                <div>
                  <div class="font-bold text-[#354354] mb-1">Accent / Glow Color (${BRICK_PALETTE[active.accentColorIdx]?.name || 'Custom'})</div>
                  <div class="grid grid-cols-8 gap-1">
                    ${BRICK_PALETTE.map((sw) => `<button data-ct-c2="${sw.id}" type="button" aria-label="Accent color ${esc(sw.name)}" aria-pressed="${sw.id === active.accentColorIdx}" title="${esc(sw.name)}" style="background:${sw.hex}" class="h-5 rounded-xs border cursor-pointer ${sw.id === active.accentColorIdx ? 'border-2 border-black ring-1 ring-[#196ec7]' : 'border-black/25'}"></button>`).join('')}
                  </div>
                </div>
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <label class="block font-bold text-[#354354]">Damage / Heal<input id="ct-dmg" type="number" min="0" max="200" value="${active.damage}" class="mt-0.5 w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 font-mono" /></label>
                <label class="block font-bold text-[#354354]">Cooldown (s)<input id="ct-cd" type="number" min="0.1" max="10" step="0.05" value="${active.cooldown}" class="mt-0.5 w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 font-mono" /></label>
                <label class="block font-bold text-[#354354]">Range (studs)<input id="ct-rng" type="number" min="2" max="400" value="${active.range}" class="mt-0.5 w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 font-mono" /></label>
                ${isBallistic ? `
                  <label class="block font-bold text-[#354354]">Speed (studs/s)<input id="ct-spd" type="number" min="10" max="140" value="${active.speed}" class="mt-0.5 w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 font-mono" /></label>
                  <label class="block font-bold text-[#354354]">Blast Radius<input id="ct-blast" type="number" min="0" max="24" step="0.5" value="${active.blastRadius}" class="mt-0.5 w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 font-mono" /></label>
                  <label class="block font-bold text-[#354354]">Gravity Arc (0..2)<input id="ct-grav" type="number" min="0" max="2" step="0.05" value="${active.gravityScale}" class="mt-0.5 w-full bg-white border border-[#aeb7c4] rounded px-2 py-1 font-mono" /></label>
                ` : ''}
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label for="ct-sfx" class="block font-bold text-[#354354] mb-0.5">Sound Effect</label>
                  <div class="flex items-center gap-1.5">
                    <select id="ct-sfx" class="flex-1 bg-white border border-[#aeb7c4] rounded px-2 py-1">
                      <optgroup label="Built-in SFX">
                        ${BUILTIN_TOOL_SFX.map((s) => `<option value="${s}" ${active.sfx === s ? 'selected' : ''}>${s}</option>`).join('')}
                      </optgroup>
                      ${customSfxAssets.length > 0 ? `
                        <optgroup label="Custom Map SFX">
                          ${customSfxAssets.map((a) => `<option value="${esc(a.name)}" ${(active.sfx as string) === a.name ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
                        </optgroup>
                      ` : ''}
                    </select>
                    <button id="ct-sfx-play" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-[11px] font-bold shrink-0" title="Preview selected sound effect" aria-label="Preview selected sound effect">Listen</button>
                  </div>
                </div>
                <div>
                  <label class="block font-bold text-[#354354] mb-0.5">Script Event Hook (<code>When Custom Tool Used</code>)</label>
                  <input id="ct-ev" type="text" maxlength="48" value="${esc(active.scriptEvent || '')}" placeholder="e.g. laser_shot" class="w-full bg-white border border-[#aeb7c4] rounded px-2 py-1" />
                </div>
              </div>
            `
          }
        </div>
      </div>
    `;

    this.host.querySelector('#ct-add-blank')?.addEventListener('click', () => {
      if (this.tools.length >= 16) { this.onToast('Max 16 custom tools reached.'); return; }
      this.pushUndo();
      const item = CUSTOM_TOOL_PRESETS[0].make();
      item.name = `Custom Tool ${this.tools.length + 1}`;
      this.tools.push(item);
      this.activeIdx = this.tools.length - 1;
      this.emitAndRender();
    });
    this.host.querySelector('#ct-preset')?.addEventListener('change', (e) => {
      const idx = Number((e.target as HTMLSelectElement).value);
      if (Number.isNaN(idx) || !CUSTOM_TOOL_PRESETS[idx]) return;
      if (this.tools.length >= 16) { this.onToast('Max 16 custom tools reached.'); return; }
      this.pushUndo();
      this.tools.push(CUSTOM_TOOL_PRESETS[idx].make());
      this.activeIdx = this.tools.length - 1;
      this.emitAndRender();
    });
    this.host.querySelector('#ct-undo')?.addEventListener('click', () => {
      if (this.undo()) this.onToast('Undid last tool change.');
    });
    this.host.querySelectorAll<HTMLElement>('[data-ct-sel]').forEach((row) => {
      const selectRow = () => {
        this.activeIdx = Number(row.dataset.ctSel) || 0;
        this.render();
      };
      row.addEventListener('click', selectRow);
      row.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !(e.target as HTMLElement).closest('button')) {
          e.preventDefault();
          selectRow();
        }
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-ct-del]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.ctDel);
        const target = this.tools[idx];
        if (!target) return;
        const targetId = target.id;
        const targetName = target.name;
        const ok = await rbConfirm('Delete Custom Tool', `Delete custom tool "${targetName}"?`, 'Delete', true);
        if (!ok || this.disposed || !this.host.isConnected) return;
        const curIdx = this.tools.findIndex((t) => t.id === targetId);
        if (curIdx < 0) return;
        this.pushUndo();
        this.tools.splice(curIdx, 1);
        if (curIdx < this.activeIdx) {
          this.activeIdx--;
        } else if (this.activeIdx >= this.tools.length) {
          this.activeIdx = Math.max(0, this.tools.length - 1);
        }
        this.emitAndRender();
        this.onToast(`Deleted tool "${targetName}".`);
      });
    });
    if (!active) return;

    this.host.querySelector('#ct-starter')?.addEventListener('change', (e) => {
      this.pushUndo();
      active.giveByDefault = (e.target as HTMLInputElement).checked;
      this.updateActiveSidebarSubtitle(active);
      this.onChange(this.getTools());
    });
    this.host.querySelector('#ct-name')?.addEventListener('change', (e) => {
      const nextName = (e.target as HTMLInputElement).value.trim().slice(0, 28) || 'Custom Tool';
      if (nextName === active.name) return;
      this.pushUndo();
      active.name = nextName;
      this.emitAndRender();
    });
    this.host.querySelector('#ct-kind')?.addEventListener('change', (e) => {
      const nextKind = (e.target as HTMLSelectElement).value as CustomToolDef['kind'];
      if (nextKind === active.kind) return;
      this.pushUndo();
      active.kind = nextKind;
      this.emitAndRender();
    });
    this.host.querySelector('#ct-shape')?.addEventListener('change', (e) => {
      const nextShape = (e.target as HTMLSelectElement).value as CustomToolDef['shape'];
      if (nextShape === active.shape) return;
      this.pushUndo();
      active.shape = nextShape;
      this.emitAndRender();
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-ct-c1]').forEach((b) => {
      b.addEventListener('click', () => {
        const nextIdx = Number(b.dataset.ctC1) || 0;
        if (nextIdx === active.colorIdx) return;
        this.pushUndo();
        active.colorIdx = nextIdx;
        this.emitAndRender();
      });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-ct-c2]').forEach((b) => {
      b.addEventListener('click', () => {
        const nextIdx = Number(b.dataset.ctC2) || 0;
        if (nextIdx === active.accentColorIdx) return;
        this.pushUndo();
        active.accentColorIdx = nextIdx;
        this.emitAndRender();
      });
    });
    const dmgInput = this.host.querySelector<HTMLInputElement>('#ct-dmg');
    let dmgUndoPushed = false;
    dmgInput?.addEventListener('input', (e) => {
      if (!dmgUndoPushed) {
        this.pushUndo();
        dmgUndoPushed = true;
      }
      active.damage = Math.max(0, Math.min(200, Number((e.target as HTMLInputElement).value) || 0));
      this.updateActiveSidebarSubtitle(active);
      this.onChange(this.getTools());
    });
    const clampNumInput = (el: HTMLInputElement, min: number, max: number, fallback: number): number => {
      const raw = el.value.trim();
      const parsed = raw === '' ? fallback : Number(raw);
      const val = Math.max(min, Math.min(max, Number.isFinite(parsed) ? parsed : fallback));
      el.value = String(val);
      return val;
    };
    dmgInput?.addEventListener('change', (e) => {
      if (!dmgUndoPushed) this.pushUndo();
      dmgUndoPushed = false;
      active.damage = clampNumInput(e.target as HTMLInputElement, 0, 200, 0);
      this.updateActiveSidebarSubtitle(active);
      this.onChange(this.getTools());
    });
    this.host.querySelector('#ct-cd')?.addEventListener('change', (e) => { this.pushUndo(); active.cooldown = clampNumInput(e.target as HTMLInputElement, 0.1, 10, 0.5); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-spd')?.addEventListener('change', (e) => { this.pushUndo(); active.speed = clampNumInput(e.target as HTMLInputElement, 10, 140, 60); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-rng')?.addEventListener('change', (e) => { this.pushUndo(); active.range = clampNumInput(e.target as HTMLInputElement, 2, 400, 80); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-blast')?.addEventListener('change', (e) => { this.pushUndo(); active.blastRadius = clampNumInput(e.target as HTMLInputElement, 0, 24, 0); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-grav')?.addEventListener('change', (e) => { this.pushUndo(); active.gravityScale = clampNumInput(e.target as HTMLInputElement, 0, 2, 0); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-sfx')?.addEventListener('change', (e) => { this.pushUndo(); active.sfx = (e.target as HTMLSelectElement).value as CustomToolDef['sfx']; this.onChange(this.getTools()); });
    this.host.querySelector('#ct-sfx-play')?.addEventListener('click', () => {
      this.auditionSfx(String(active.sfx || 'Interact'));
    });
    this.host.querySelector('#ct-ev')?.addEventListener('change', (e) => {
      this.pushUndo();
      const v = (e.target as HTMLInputElement).value.trim().slice(0, 48);
      if (v) active.scriptEvent = v;
      else delete active.scriptEvent;
      this.onChange(this.getTools());
    });
  }
}
