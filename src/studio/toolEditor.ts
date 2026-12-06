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
  private undoSnapshot: CustomToolDef[] | null = null;
  private activeIdx = 0;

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
    this.tools = next.slice(0, 16).map((t) => ({ ...t }));
    this.activeIdx = 0;
    this.emitAndRender();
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
            <div class="font-extrabold text-sm text-[#134a8a]">Custom Tools (${this.tools.length}/16)</div>
            <div class="flex items-center gap-1">
              <button id="ct-undo" type="button" class="rbx-btn-grey px-2 py-1 rounded text-[11px] font-bold" ${this.undoSnapshot ? '' : 'disabled'} title="Undo last tool deletion">Undo</button>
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
              ? `<div class="p-4 text-center text-[#556375] border border-dashed border-[#c3cbd6] rounded">No custom tools yet. Click <strong>+ New Tool</strong> or pick a preset above, then equip it in Test Play!</div>`
              : this.tools.map((t, idx) => {
                  const hex = BRICK_PALETTE[t.colorIdx]?.hex || '#ccc';
                  const isSel = idx === this.activeIdx;
                  return `
                    <div data-ct-sel="${idx}" role="button" tabindex="0" aria-pressed="${isSel}" class="flex items-center justify-between gap-2 px-2 py-1.5 rounded border cursor-pointer ${isSel ? 'bg-[#dbeafe] border-[#196ec7]' : 'bg-white border-[#c3cbd6] hover:bg-[#f4f7fb]'}">
                      <div class="flex items-center gap-2 min-w-0">
                        <span class="w-4 h-4 rounded-xs border border-black/30 shrink-0" style="background:${hex}"></span>
                        <div class="min-w-0">
                          <div class="font-bold text-[#16202c] truncate">${esc(t.name)}</div>
                          <div class="text-[10px] text-[#556375]">${t.kind} · ${t.shape} · ${t.damage} dmg${t.giveByDefault === false ? ' · Shop/Script Only' : ''}</div>
                        </div>
                      </div>
                      <button data-ct-del="${idx}" type="button" class="text-[#b91c1c] font-bold px-1.5 hover:bg-[#fee2e2] rounded" title="Delete Tool" aria-label="Delete tool">×</button>
                    </div>
                  `;
                }).join('')
            }
          </div>
        </div>

        <!-- Right Editor -->
        <div class="lg:col-span-8 rbx-subpanel p-3.5 space-y-3">
          ${!active
            ? `<div class="h-full flex flex-col items-center justify-center text-center text-[#556375] py-12">
                <div class="text-sm font-extrabold text-[#134a8a] mb-1">Roadblocks Tool Creator</div>
                <p class="max-w-md">Design custom weapons, blasters, staffs, melee hammers, and heal wands with live 3D models, ballistics, and <code>When Custom Tool Used</code> script triggers.</p>
              </div>`
            : `
              <div class="flex items-center justify-between border-b border-[#d0d7e0] pb-2">
                <div class="font-extrabold text-sm text-[#134a8a]">Editing: ${esc(active.name)}</div>
                <label class="flex items-center gap-1.5 font-bold text-[#243040] cursor-pointer" title="Automatically include in players' starter hotbar">
                  <input id="ct-starter" type="checkbox" ${active.giveByDefault !== false ? 'checked' : ''} /> Starter Hotbar
                </label>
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
      this.tools.push(CUSTOM_TOOL_PRESETS[idx].make());
      this.activeIdx = this.tools.length - 1;
      this.emitAndRender();
    });
    this.host.querySelector('#ct-undo')?.addEventListener('click', () => {
      if (!this.undoSnapshot) return;
      this.tools = this.undoSnapshot.map((t) => ({ ...t }));
      this.undoSnapshot = null;
      this.activeIdx = Math.min(this.activeIdx, Math.max(0, this.tools.length - 1));
      this.emitAndRender();
      this.onToast('Restored previous tools.');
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
        const ok = await rbConfirm('Delete Custom Tool', `Delete custom tool "${target.name}"?`, 'Delete', true);
        if (!ok) return;
        this.undoSnapshot = this.getTools();
        this.tools.splice(idx, 1);
        this.activeIdx = Math.max(0, idx - 1);
        this.emitAndRender();
        this.onToast(`Deleted tool "${target.name}".`);
      });
    });
    if (!active) return;

    this.host.querySelector('#ct-starter')?.addEventListener('change', (e) => {
      active.giveByDefault = (e.target as HTMLInputElement).checked;
      this.onChange(this.getTools());
    });
    this.host.querySelector('#ct-name')?.addEventListener('change', (e) => {
      active.name = (e.target as HTMLInputElement).value.trim().slice(0, 28) || 'Custom Tool';
      this.emitAndRender();
    });
    this.host.querySelector('#ct-kind')?.addEventListener('change', (e) => {
      active.kind = (e.target as HTMLSelectElement).value as CustomToolDef['kind'];
      this.emitAndRender();
    });
    this.host.querySelector('#ct-shape')?.addEventListener('change', (e) => {
      active.shape = (e.target as HTMLSelectElement).value as CustomToolDef['shape'];
      this.emitAndRender();
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-ct-c1]').forEach((b) => {
      b.addEventListener('click', () => { active.colorIdx = Number(b.dataset.ctC1) || 0; this.emitAndRender(); });
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-ct-c2]').forEach((b) => {
      b.addEventListener('click', () => { active.accentColorIdx = Number(b.dataset.ctC2) || 0; this.emitAndRender(); });
    });
    this.host.querySelector('#ct-dmg')?.addEventListener('change', (e) => { active.damage = Math.max(0, Math.min(200, Number((e.target as HTMLInputElement).value) || 0)); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-cd')?.addEventListener('change', (e) => { active.cooldown = Math.max(0.1, Math.min(10, Number((e.target as HTMLInputElement).value) || 0.5)); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-spd')?.addEventListener('change', (e) => { active.speed = Math.max(10, Math.min(140, Number((e.target as HTMLInputElement).value) || 60)); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-rng')?.addEventListener('change', (e) => { active.range = Math.max(2, Math.min(400, Number((e.target as HTMLInputElement).value) || 80)); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-blast')?.addEventListener('change', (e) => { active.blastRadius = Math.max(0, Math.min(24, Number((e.target as HTMLInputElement).value) || 0)); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-grav')?.addEventListener('change', (e) => { active.gravityScale = Math.max(0, Math.min(2, Number((e.target as HTMLInputElement).value) || 0)); this.onChange(this.getTools()); });
    this.host.querySelector('#ct-sfx')?.addEventListener('change', (e) => { active.sfx = (e.target as HTMLSelectElement).value as CustomToolDef['sfx']; this.onChange(this.getTools()); });
    this.host.querySelector('#ct-sfx-play')?.addEventListener('click', () => {
      this.auditionSfx(String(active.sfx || 'Interact'));
    });
    this.host.querySelector('#ct-ev')?.addEventListener('change', (e) => {
      const v = (e.target as HTMLInputElement).value.trim().slice(0, 48);
      if (v) active.scriptEvent = v;
      else delete active.scriptEvent;
      this.onChange(this.getTools());
    });
  }
}
