// Create / Roadblocks Studio (60,000-Brick 3D Editor + Scratch-Style Visual Block Scripting)
// & 16x16 Pixel-Art T-Shirt Publisher Views.

import { rbConfirm } from './rbDialog';
import { BRICK_PALETTE, shirtRes } from '../engine/avatar';
import {
  TOOL_SWORD,
  TOOL_ROCKET,
  TOOL_SLINGSHOT,
  TOOL_BOMB,
  TOOL_SNOWBALL,
  BF_SOLID,
  BF_KILL,
  BF_BOUNCE,
  BF_DESTRUCTIBLE,
  BF_VANISHING,
  BF_CHECKPOINT,
  BF_FINISH,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  BF_TRUSS,
  BF_TEAM_SPAWN,
  BF_CLICKABLE,
  BF_NPC_SPAWN,
  MAT_WATER,
  MAT_SPAWN,
  MAT_MAX,
  encodeNpcParam,
  decodeNpcParam,
} from '../engine/physics';
import { SKYBOX_PRESETS, type SkyboxPresetName } from '../engine/atmosphere';
import {
  RoadblocksStudioEngine,
  MAX_STUDIO_BRICKS,
  STUDIO_PARTS,
  STUDIO_TOOL_KEYS,
  type StudioTool,
  type StudioPartKind,
  type StudioTemplate,
} from '../studio/studio';
import { VisualBlockEditor } from '../studio/blockEditor';
import { STUDIO_ICONS, STUDIO_ICON_DEFS } from './studioIcons';
import { uiIcon } from './uiIcons';
import { CustomSfxEditor } from '../studio/sfxEditor';
import { CustomToolEditor } from '../studio/toolEditor';
import { GuiEditor } from '../studio/guiEditor';
import { AnimationEditor } from '../studio/animEditor';
import { sanitizeAnimations } from '../engine/charLook';
import { RPG_HUD_GUI } from '../studio/rpgHudTemplate';
import type { GuiElement } from '../engine/gui';
import { AvatarViewport } from './avatarViewport';
import { TS, floodFill, flipH, flipV, shift, quantizeRGBA } from './tshirtTools';
import { platformApi } from '../platform/api';
import { unpackBricks, type PublishedPlaceRecord, type CustomSfxAsset, type CustomToolDef, type JointDef } from '../../server/types';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function sanitizeHexColor(raw: unknown, fallback = '#4b5563'): string {
  return typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : fallback;
}

export interface StudioHostCallbacks {
  onOpenStudio: (place?: PublishedPlaceRecord) => void;
  onOpenTShirtMaker: () => void;
  onOpenPlaceDetail: (placeId: string) => void;
  onOpenCatalogItem: (itemId: string) => void;
  onTestPlay: (place: PublishedPlaceRecord) => void;
  onToast: (msg: string) => void;
  onRequireAuth: () => void;
}

function downloadPlaceJson(place: PublishedPlaceRecord): number {
  const bricks = place.packedBricks ? unpackBricks(place.packedBricks) : (place.bricks || []);
  const payload = {
    format: 'roadblocks-place-v1',
    title: place.title,
    description: place.description,
    genre: place.genre,
    maxPlayers: place.maxPlayers,
    tools: place.tools,
    killPlaneY: place.killPlaneY ?? -28,
    skybox: place.skybox || 'classic',
    persistentWorld: !!place.persistentWorld,
    teams: place.teams || [],
    bricks,
    scripts: place.scripts || [],
    customSfx: place.customSfx || [],
    customTools: place.customTools || [],
    customGui: place.customGui || [],
    customAnimations: place.customAnimations || [],
    joints: place.joints || [],
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(place.title || 'roadblocks-place').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return bricks.length;
}

function parseCreateHubPlaceJson(text: string): PublishedPlaceRecord {
  const parsed = JSON.parse(text);
  const rawBricks =
    parsed && Array.isArray(parsed.bricks) && parsed.bricks.length > 0
      ? parsed.bricks
      : (parsed?.packedBricks && Array.isArray(parsed.packedBricks.rows) && parsed.packedBricks.rows.length > 0
          ? unpackBricks(parsed.packedBricks)
          : null);
  if (!rawBricks || rawBricks.length === 0) {
    throw new Error('Invalid Place JSON: missing non-empty bricks or packedBricks.');
  }
  const slicedRaw = rawBricks.slice(0, MAX_STUDIO_BRICKS);
  const oldToNew = new Map<number, number>();
  const cleanBricks: ReturnType<typeof unpackBricks> = [];
  for (let i = 0; i < slicedRaw.length; i++) {
    const b = slicedRaw[i];
    if (
      !b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z) ||
      !Number.isFinite(b.sx) || !Number.isFinite(b.sy) || !Number.isFinite(b.sz) ||
      b.sx <= 0 || b.sy <= 0 || b.sz <= 0
    ) continue;
    oldToNew.set(i, cleanBricks.length);
    cleanBricks.push({
      x: Math.max(-512, Math.min(512, Number(b.x))),
      y: Math.max(-64, Math.min(512, Number(b.y))),
      z: Math.max(-512, Math.min(512, Number(b.z))),
      sx: Math.max(0.25, Math.min(256, Number(b.sx))),
      sy: Math.max(0.1, Math.min(256, Number(b.sy))),
      sz: Math.max(0.25, Math.min(256, Number(b.sz))),
      colorIdx: Math.max(0, Math.min(23, Math.floor(Number(b.colorIdx) || 0))),
      mat: Math.max(0, Math.min(MAT_MAX, Math.floor(Number(b.mat) || 0))),
      flags: Number.isFinite(Number(b.flags)) ? Math.max(0, Math.floor(Number(b.flags))) : 1,
      alpha: typeof b.alpha === 'number' && Number.isFinite(b.alpha) ? Math.max(0.1, Math.min(1, b.alpha)) : undefined,
      param: typeof b.param === 'number' && Number.isFinite(b.param) ? Math.floor(b.param) : undefined,
      shape: typeof b.shape === 'number' ? Math.max(0, Math.min(4, Math.floor(b.shape))) : 0,
      rotY: ((Math.floor(Number(b.rotY) || 0) % 4) + 4) & 3,
      anchored: b.anchored === false ? false : undefined,
      quat: Array.isArray(b.quat) && b.quat.length === 4 && b.quat.every((n: unknown) => typeof n === 'number' && Number.isFinite(n))
        ? [b.quat[0], b.quat[1], b.quat[2], b.quat[3]] as [number, number, number, number]
        : undefined,
      density: typeof b.density === 'number' && Number.isFinite(b.density) ? Math.max(0.1, b.density) : undefined,
      friction: typeof b.friction === 'number' && Number.isFinite(b.friction) ? Math.max(0.02, b.friction) : undefined,
      restitution: typeof b.restitution === 'number' && Number.isFinite(b.restitution) ? Math.max(0, Math.min(0.95, b.restitution)) : undefined,
      tag: typeof b.tag === 'string' && b.tag.trim() ? b.tag.trim().slice(0, 32) : undefined,
      prompt: typeof b.prompt === 'string' && b.prompt.trim() ? b.prompt.trim().slice(0, 48) : undefined,
      clickDist: typeof b.clickDist === 'number' && Number.isFinite(b.clickDist) ? Math.max(2, Math.min(256, b.clickDist)) : undefined,
      moveAxis: typeof b.moveAxis === 'number' ? Math.max(0, Math.min(3, Math.floor(b.moveAxis))) : undefined,
      moveAmp: typeof b.moveAmp === 'number' && Number.isFinite(b.moveAmp) ? b.moveAmp : undefined,
      moveFreq: typeof b.moveFreq === 'number' && Number.isFinite(b.moveFreq) ? b.moveFreq : undefined,
      movePhase: typeof b.movePhase === 'number' && Number.isFinite(b.movePhase) ? b.movePhase : undefined,
    });
  }
  if (cleanBricks.length === 0) throw new Error('No valid bricks found in JSON.');
  const remappedJoints: JointDef[] = [];
  if (Array.isArray(parsed.joints)) {
    for (const j of parsed.joints.slice(0, 256)) {
      if (!j || typeof j !== 'object') continue;
      const na = oldToNew.get(Number(j.brickA));
      const nb = oldToNew.get(Number(j.brickB));
      if (na !== undefined && nb !== undefined) {
        remappedJoints.push({ ...j, brickA: na, brickB: nb });
      }
    }
  }
  const genre: PublishedPlaceRecord['genre'] =
    typeof parsed.genre === 'string' && ['Social', 'Obby', 'Fighting', 'Destruction', 'Survival'].includes(parsed.genre)
      ? parsed.genre
      : 'Social';
  const now = Date.now();
  return {
    id: '',
    creatorId: platformApi.isOfflineMode() ? 'offline-local' : (platformApi.currentUser?.id || 'offline-local'),
    creatorName: platformApi.getActiveUsername(),
    title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 48) : 'Imported Place',
    description: typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 400) : '',
    genre,
    maxPlayers: typeof parsed.maxPlayers === 'number' && Number.isFinite(parsed.maxPlayers) ? Math.min(8, Math.max(2, Math.floor(parsed.maxPlayers))) : 8,
    tools: Array.isArray(parsed.tools) ? parsed.tools.slice(0, 6).map(Number) : [TOOL_SWORD],
    brickCount: cleanBricks.length,
    bricks: cleanBricks,
    scripts: Array.isArray(parsed.scripts)
      ? parsed.scripts.filter((sc: any) => sc && typeof sc.id === 'string' && typeof sc.name === 'string' && Array.isArray(sc.stacks)).slice(0, 24)
      : [],
    customSfx: Array.isArray(parsed.customSfx) ? parsed.customSfx.slice(0, 32) : [],
    customTools: Array.isArray(parsed.customTools) ? parsed.customTools.slice(0, 16) : [],
    customGui: Array.isArray(parsed.customGui) ? parsed.customGui : [],
    customAnimations: Array.isArray(parsed.customAnimations) ? sanitizeAnimations(parsed.customAnimations) : [],
    joints: remappedJoints,
    teams: Array.isArray(parsed.teams)
      ? parsed.teams.slice(0, 16).map((t: any) => {
          const sw = BRICK_PALETTE[Number(t?.colorIdx)] || BRICK_PALETTE[0];
          return { ...t, hex: sanitizeHexColor(t?.hex, sw.hex) };
        })
      : [],
    killPlaneY: typeof parsed.killPlaneY === 'number' && Number.isFinite(parsed.killPlaneY) ? Math.max(-256, Math.min(256, parsed.killPlaneY)) : -28,
    persistentWorld: typeof parsed.persistentWorld === 'boolean' ? parsed.persistentWorld : false,
    skybox: typeof parsed.skybox === 'string' ? parsed.skybox : 'classic',
    thumbCamera: { eye: [28, 20, 28], target: [0, 4, 0] },
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: now,
    updatedAt: now,
  };
}

let createHubRenderSeq = 0;

export function renderCreateHubView(container: HTMLElement, cb: StudioHostCallbacks): void {
  const renderSeq = String(++createHubRenderSeq);
  container.dataset.createHubSeq = renderSeq;
  const isCreateHubActive = () =>
    container.isConnected &&
    container.dataset.createHubSeq === renderSeq &&
    !!container.querySelector('#cr-new-place');
  const isOffline = platformApi.isOfflineMode();
  const user = platformApi.currentUser;
  const uname = platformApi.getActiveUsername();
  const visiblePlaces = platformApi.getVisibleCommunityPlaces();
  const myPlaces = visiblePlaces.filter((p) => (isOffline ? p.creatorId === 'offline-local' : (user ? p.creatorId === user.id : false)));
  const myTShirts = platformApi.getVisibleCustomCatalog().filter((t) => (isOffline ? t.creatorId === 'offline-local' : (user ? t.creatorId === user.id : false)));
  const offlineDrafts = !isOffline ? platformApi.offlinePlaces : [];
  const offlineTShirts = !isOffline && user ? platformApi.offlineTShirts : [];

  container.innerHTML = `
    <div class="space-y-5">
      <section class="rbx-panel p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-bold text-[#16202c]">Create on Roadblocks ${isOffline ? '<span class="text-xs font-bold px-2 py-0.5 rounded bg-[#fef3c7] text-[#92400e] border border-[#f59e0b] ml-1">Offline Sandbox</span>' : ''}</h1>
          <p class="text-xs text-rb-text-3">Build up to 60,000-brick 3D Places with visual block scripting in Roadblocks Studio, or design 32×32 pixel-art T-Shirts.</p>
        </div>
        <div class="flex flex-col gap-2 sm:w-60 shrink-0">
          <button id="cr-new-place" type="button" class="rbx-btn-play px-4 py-2 rounded text-xs">+ Open Roadblocks Studio</button>
          <button id="cr-new-tshirt" type="button" class="rbx-btn-blue px-4 py-2 rounded text-xs">+ Create 32×32 T-Shirt</button>
          <label class="rbx-btn-grey px-4 py-1.5 rounded text-xs text-center cursor-pointer">Import JSON<input id="cr-import-json" type="file" accept=".json,application/json" class="hidden" /></label>
        </div>
      </section>

      <!-- My Places -->
      <section class="rbx-panel overflow-hidden">
        <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between">
          <span>${isOffline ? 'My Offline Places' : 'My Online Places'} (${myPlaces.length})</span>
          <span class="text-[11px] font-normal text-rb-text-3">${isOffline ? 'Saved locally in Offline Sandbox' : (user ? `Signed in as ${esc(uname)}` : 'Sign in to publish online')}</span>
        </div>
        <div class="p-4">
          ${myPlaces.length === 0
            ? `<div class="rbx-subpanel p-5 text-center text-xs text-rb-text-3">
                <div class="font-bold text-[#243040] mb-1">No Places created here yet</div>
                <p class="mb-3">Launch Roadblocks Studio to build 3D worlds up to 60,000 bricks and add Scratch-style visual block scripts.</p>
                <button id="cr-empty-studio" type="button" class="rbx-btn-play px-4 py-1.5 rounded text-xs">Create Your First Place</button>
              </div>`
            : `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                ${myPlaces.map((p) => `
                  <div class="rbx-subpanel overflow-hidden flex flex-col">
                    <div class="aspect-video bg-[#cdd6e0] border-b border-[#c3cbd6] overflow-hidden">
                      ${p.thumbDataUrl ? `<img src="${esc(p.thumbDataUrl)}" alt="${esc(p.title)}" class="w-full h-full object-cover" />` : `<div class="w-full h-full flex items-center justify-center text-xs text-rb-text-3">3D Place (${p.brickCount} bricks)</div>`}
                    </div>
                    <div class="p-3 space-y-2">
                      <div class="font-bold text-sm text-[#143d70] truncate">${esc(p.title)}</div>
                      <div class="text-[11px] text-rb-text-3 tabular-nums">${esc(p.genre)} · ${p.brickCount} bricks · ${p.scriptCount} scripts · ${p.visits} visits</div>
                      <div class="flex flex-wrap gap-1.5">
                        <button data-edit-place="${esc(p.id)}" type="button" class="rbx-btn-blue flex-1 py-1 rounded text-xs">Edit in Studio</button>
                        <button data-view-place="${esc(p.id)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs">Page</button>
                        <button data-dup-place="${esc(p.id)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs" title="Duplicate Place">Duplicate</button>
                        <button data-exp-place="${esc(p.id)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs" title="Export JSON">Export</button>
                        <button data-del-place="${esc(p.id)}" data-del-title="${esc(p.title)}" type="button" class="rbx-btn-grey px-2.5 py-1 rounded text-xs text-[#b91c1c]" title="Delete Place">Delete</button>
                      </div>
                    </div>
                  </div>
                `).join('')}
              </div>`
          }
        </div>
      </section>

      ${!isOffline && offlineDrafts.length > 0 ? `
        <!-- Explicit Offline-to-Online Bridge -->
        <section class="rbx-panel overflow-hidden border-[#f59e0b]">
          <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between bg-[#fffbeb]">
            <span class="text-[#92400e]">Offline Studio Drafts (${offlineDrafts.length})</span>
            <span class="text-[11px] text-[#92400e]">Import & publish local Offline Sandbox builds to your Online account</span>
          </div>
          <div class="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            ${offlineDrafts.map((d) => `
              <div class="rbx-subpanel p-3 flex flex-col justify-between gap-2">
                <div>
                  <div class="font-bold text-xs text-[#16202c] truncate">${esc(d.title)}</div>
                  <div class="text-[11px] text-rb-text-3 tabular-nums">${(d.bricks || []).length} bricks · ${d.scripts?.length || 0} scripts</div>
                </div>
                <button data-import-draft="${esc(d.id)}" type="button" class="rbx-btn-play w-full py-1.5 rounded text-xs">Import & Publish Online</button>
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}

      <!-- My Custom 32x32 T-Shirts -->
      <section class="rbx-panel overflow-hidden">
        <div class="rbx-panel-header px-4 py-2 text-sm">${isOffline ? 'My Local T-Shirts' : 'My Published T-Shirts'} (${myTShirts.length})</div>
        <div class="p-4">
          ${myTShirts.length === 0
            ? `<div class="rbx-subpanel p-4 text-center text-xs text-rb-text-3">No custom T-Shirts yet. Click <strong>+ Create 32×32 T-Shirt</strong> above to design one.</div>`
            : `<div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                ${myTShirts.map((t) => `
                  <div class="rbx-subpanel p-3 flex flex-col items-center gap-2 hover:border-rb-blue">
                    <button type="button" data-open-tsh="${esc(t.id)}" class="w-full flex flex-col items-center gap-2 cursor-pointer">
                      <canvas data-px-preview="${esc(t.id)}" width="64" height="64" class="w-16 h-16 border border-[#aeb7c4] bg-white rounded-xs" style="image-rendering:pixelated"></canvas>
                      <div class="text-xs font-bold text-[#16202c] truncate w-full text-center">${esc(t.name)}</div>
                      <div class="text-[11px] font-bold text-[#854d0e] tabular-nums">${t.priceTix} Tix · ${t.sales} sales</div>
                    </button>
                    <button data-del-tsh="${esc(t.id)}" data-del-tsh-name="${esc(t.name)}" type="button" class="rbx-btn-grey w-full py-1 rounded text-[11px] text-[#b91c1c]">Delete</button>
                  </div>
                `).join('')}
              </div>`
          }
        </div>
      </section>

      ${offlineTShirts.length > 0 ? `
        <!-- Explicit Offline-to-Online T-Shirt Bridge -->
        <section class="rbx-panel overflow-hidden border-[#f59e0b]">
          <div class="rbx-panel-header px-4 py-2 text-sm flex items-center justify-between bg-[#fffbeb]">
            <span class="text-[#92400e]">Offline Local T-Shirts (${offlineTShirts.length})</span>
            <span class="text-[11px] text-[#92400e]">Publish local Offline Sandbox T-Shirts to your Online account</span>
          </div>
          <div class="p-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            ${offlineTShirts.map((t) => `
              <div class="rbx-subpanel p-3 flex flex-col items-center justify-between gap-2">
                <canvas data-off-px-preview="${esc(t.id)}" width="64" height="64" class="w-16 h-16 border border-[#aeb7c4] bg-white rounded-xs" style="image-rendering:pixelated"></canvas>
                <div class="text-xs font-bold text-[#16202c] truncate w-full text-center">${esc(t.name)}</div>
                <div class="text-[11px] font-bold text-[#854d0e] tabular-nums">${t.priceTix} Tix</div>
                <button data-pub-off-tsh="${esc(t.id)}" type="button" class="rbx-btn-play w-full py-1.5 rounded text-xs">Publish to Online</button>
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
    </div>
  `;

  container.querySelector('#cr-new-place')?.addEventListener('click', () => cb.onOpenStudio());
  container.querySelector('#cr-empty-studio')?.addEventListener('click', () => cb.onOpenStudio());
  container.querySelector('#cr-new-tshirt')?.addEventListener('click', () => cb.onOpenTShirtMaker());
  container.querySelector<HTMLInputElement>('#cr-import-json')?.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const imported = parseCreateHubPlaceJson(await file.text());
      cb.onToast(`Imported "${imported.title}" (${(imported.bricks || []).length} bricks) into Studio!`);
      cb.onOpenStudio(imported);
    } catch (err) {
      cb.onToast((err as Error).message || 'Failed to import JSON.');
    } finally {
      input.value = '';
    }
  });
  container.querySelectorAll<HTMLButtonElement>('[data-edit-place]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      try {
        const full = await platformApi.fetchPlaceFull(b.dataset.editPlace!);
        if (!isCreateHubActive()) return;
        if (full) cb.onOpenStudio(full);
        else cb.onToast('Place not found.');
      } catch (err) {
        if (isCreateHubActive()) cb.onToast((err as Error).message || 'Failed to load Place.');
      } finally {
        if (b.isConnected) {
          b.disabled = false;
          b.removeAttribute('aria-busy');
        }
      }
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-view-place]').forEach((b) => {
    b.addEventListener('click', () => cb.onOpenPlaceDetail(b.dataset.viewPlace!));
  });
  container.querySelectorAll<HTMLButtonElement>('[data-dup-place]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      if (!platformApi.isOfflineMode() && !platformApi.currentUser) { cb.onRequireAuth(); return; }
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      try {
        const full = await platformApi.fetchPlaceFull(b.dataset.dupPlace!);
        if (!full) { cb.onToast('Place not found.'); return; }
        if (!isCreateHubActive()) return;
        const bricks = full.packedBricks ? unpackBricks(full.packedBricks) : (full.bricks || []);
        const copyTitle = `${(full.title || 'Untitled').slice(0, 41)} (Copy)`;
        const saved = await platformApi.publishPlace({
          title: copyTitle,
          description: full.description,
          genre: full.genre,
          maxPlayers: full.maxPlayers,
          tools: full.tools,
          bricks,
          scripts: full.scripts,
          killPlaneY: full.killPlaneY,
          persistentWorld: full.persistentWorld,
          skybox: full.skybox,
          customSfx: full.customSfx,
          customTools: full.customTools,
          customGui: full.customGui,
          customAnimations: full.customAnimations,
          joints: full.joints,
          teams: full.teams,
          thumbCamera: full.thumbCamera,
          thumbDataUrl: full.thumbDataUrl,
        });
        cb.onToast(`Duplicated "${saved.title}"!`);
        if (isCreateHubActive()) renderCreateHubView(container, cb);
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to duplicate Place.');
      } finally {
        if (b.isConnected) {
          b.disabled = false;
          b.removeAttribute('aria-busy');
        }
      }
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-exp-place]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const full = await platformApi.fetchPlaceFull(b.dataset.expPlace!);
        if (!full) { cb.onToast('Place not found.'); return; }
        const count = downloadPlaceJson(full);
        cb.onToast(`Exported "${full.title}" (${count} bricks).`);
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to export Place.');
      }
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-del-place]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      const title = b.dataset.delTitle || 'this Place';
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      try {
        if (!(await rbConfirm('Delete Place', `Permanently delete "${title}"? This cannot be undone.`, 'Delete', true))) return;
        if (!isCreateHubActive()) return;
        await platformApi.deletePlace(b.dataset.delPlace!);
        cb.onToast(`Deleted "${title}".`);
        if (isCreateHubActive()) renderCreateHubView(container, cb);
      } catch (err) {
        cb.onToast((err as Error).message);
      } finally {
        if (b.isConnected) {
          b.disabled = false;
          b.removeAttribute('aria-busy');
        }
      }
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-import-draft]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      try {
        const saved = await platformApi.importOfflinePlaceToOnline(b.dataset.importDraft!);
        cb.onToast(`Imported & published "${saved.title}" online!`);
        if (isCreateHubActive()) renderCreateHubView(container, cb);
      } catch (err) {
        cb.onToast((err as Error).message);
      } finally {
        if (b.isConnected) {
          b.disabled = false;
          b.removeAttribute('aria-busy');
        }
      }
    });
  });
  container.querySelectorAll<HTMLElement>('[data-open-tsh]').forEach((el) => {
    const openItem = () => cb.onOpenCatalogItem(`custom-tshirt:${el.dataset.openTsh}`);
    el.addEventListener('click', openItem);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openItem();
      }
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-del-tsh]').forEach((b) => {
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (b.disabled) return;
      const name = b.dataset.delTshName || 'this T-Shirt';
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      try {
        if (!(await rbConfirm('Delete T-Shirt', `Permanently delete "${name}"? This cannot be undone.`, 'Delete', true))) return;
        if (!isCreateHubActive()) return;
        await platformApi.deleteCustomTShirt(b.dataset.delTsh!);
        cb.onToast(`Deleted "${name}".`);
        if (isCreateHubActive()) renderCreateHubView(container, cb);
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to delete T-Shirt.');
      } finally {
        if (b.isConnected) {
          b.disabled = false;
          b.removeAttribute('aria-busy');
        }
      }
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-pub-off-tsh]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      if (!platformApi.currentUser) { cb.onRequireAuth(); return; }
      const item = offlineTShirts.find((x) => x.id === b.dataset.pubOffTsh);
      if (!item) return;
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      try {
        const saved = await platformApi.publishOfflineTShirt(item);
        cb.onToast(`Published "${saved.name}" online!`);
        if (isCreateHubActive()) renderCreateHubView(container, cb);
      } catch (err) {
        cb.onToast((err as Error).message || 'Failed to publish T-Shirt.');
      } finally {
        if (b.isConnected) {
          b.disabled = false;
          b.removeAttribute('aria-busy');
        }
      }
    });
  });
  container.querySelectorAll<HTMLCanvasElement>('canvas[data-px-preview]').forEach((c) => {
    const item = myTShirts.find((x) => x.id === c.dataset.pxPreview);
    if (item) drawPixels16(c, item.pixels16);
  });
  container.querySelectorAll<HTMLCanvasElement>('canvas[data-off-px-preview]').forEach((c) => {
    const item = offlineTShirts.find((x) => x.id === c.dataset.offPxPreview);
    if (item) drawPixels16(c, item.pixels16);
  });
}

export function drawPixels16(canvas: HTMLCanvasElement, pixels: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const n = shirtRes(pixels.length) || 16;
  const cw = w / n;
  const ch = h / n;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v = pixels[r * n + c] || 0;
      if (v > 0 && v <= BRICK_PALETTE.length) {
        ctx.fillStyle = BRICK_PALETTE[v - 1].hex;
        ctx.fillRect(Math.floor(c * cw), Math.floor(r * ch), Math.ceil(cw), Math.ceil(ch));
      }
    }
  }
}

const TOOL_UI: Record<StudioTool, { label: string; tip: string; hint: string }> = {
  select: { label: 'Select', tip: 'Select — click a part, Shift+click to add more', hint: 'Click a part to select it · Shift+Click adds to the selection · drag a selected part to slide it' },
  move: { label: 'Move', tip: 'Move — drag the colored arrows', hint: 'Drag the red / green / blue arrows to move along X / Y / Z · drag the part itself to slide it on the ground' },
  rotate: { label: 'Rotate 3D', tip: 'Free 3D rotation gizmo (X/Y/Z rings)', hint: 'Drag X/Y/Z rings to rotate in 3D' },
  resize: { label: 'Scale', tip: 'Scale — drag a face handle to resize that side', hint: 'Drag a colored face handle to grow or shrink that side of the part' },
  place: { label: 'Place', tip: 'Place — click the world to build the chosen part', hint: 'Click to place the chosen part · R rotates it · pick another part on the left' },
  paint: { label: 'Paint', tip: 'Paint — click parts to apply the BrickColor', hint: 'Click parts to paint them with the selected BrickColor' },
  boxfill: { label: 'Fill', tip: 'Box Fill — repeat the selected part as a grid or wall', hint: 'Select a part, choose how many copies on the right, then press Generate copies' },
  delete: { label: 'Delete', tip: 'Delete — click a part to remove it', hint: 'Click a part to delete it (Ctrl+Z to undo)' },
};

/** Aero ribbon button: icon first (the global language), short label second, shortcut badge in the corner. */
function aeroBtn(attrs: string, icon: string, label: string, tip: string, kbd = '', extra = ''): string {
  return `<button ${attrs} type="button" class="aero-btn ${extra}" aria-label="${esc(label)}" title="${esc(tip)}${kbd ? ` (${kbd})` : ''}">${kbd.length === 1 ? `<kbd>${kbd}</kbd>` : ''}${STUDIO_ICONS[icon]}<span>${esc(label)}</span></button>`;
}

export interface StudioMountHandle {
  studio: RoadblocksStudioEngine;
  dispose: () => void;
  hasUnsavedChanges: () => boolean;
  getDraftPlace: () => PublishedPlaceRecord;
  setViewMode: (mode: '3d' | 'scripts' | 'tools' | 'sfx' | 'split' | 'gui' | 'anims') => void;
}

export function mountBloxStudioView(
  container: HTMLElement,
  existingPlace: PublishedPlaceRecord | undefined,
  cb: StudioHostCallbacks
): StudioMountHandle {
  const isOffline = platformApi.isOfflineMode();
  let title = existingPlace?.title || `${platformApi.getActiveUsername()}'s Place`;
  let description = existingPlace?.description || 'Built in Roadblocks Studio.';
  let genre: PublishedPlaceRecord['genre'] = existingPlace?.genre || 'Social';
  let maxPlayers = existingPlace?.maxPlayers || 8;
  let tools: number[] = existingPlace?.tools ? [...existingPlace.tools] : [TOOL_SWORD, TOOL_ROCKET];
  let thumbDataUrl = existingPlace?.thumbDataUrl || '';
  let viewMode: '3d' | 'scripts' | 'tools' | 'sfx' | 'split' | 'gui' | 'anims' = '3d';
  let savedPlaceId: string | undefined = existingPlace?.id;
  let customSfxList: CustomSfxAsset[] = existingPlace?.customSfx ? [...existingPlace.customSfx] : [];
  let customToolsList: CustomToolDef[] = existingPlace?.customTools ? existingPlace.customTools.map((t) => ({ ...t })) : [];
  let customGuiList: GuiElement[] = existingPlace?.customGui ? existingPlace.customGui.map((e) => ({ ...e })) : [];
  let customAnimationsList = sanitizeAnimations(existingPlace?.customAnimations);
  let persistentWorld = existingPlace?.persistentWorld ?? false;
  let copyLocked = existingPlace?.copyLocked ?? true;
  let explorerQuery = '';
  let explorerShowAll = false;
  let isDirty = false;
  let dirtyRevision = 0;
  let isSaving = false;
  let disposed = false;
  let autosaveQuotaWarned = false;
  let studioReady = false;
  let markDirtyRef: (() => void) | null = null;
  let lastMutationSig: { world: string; selKey: string; selSig: string } | null = null;
  let autosaveTimer: number | null = null;
  const autosaveKey = `roadblocks_studio_autosave_${existingPlace?.id || 'new'}`;
  const initialSkybox: SkyboxPresetName = (existingPlace?.skybox && existingPlace.skybox in SKYBOX_PRESETS) ? (existingPlace.skybox as SkyboxPresetName) : 'classic';

  container.innerHTML = `
    <div class="st-root flex flex-col gap-2">
      ${STUDIO_ICON_DEFS}
      <!-- Studio Top Toolbar (Aero ribbon: icons are the primary language, labels secondary) -->
      <div class="aero-bar p-1.5 flex flex-wrap items-stretch justify-between gap-y-1.5 text-xs shrink-0">
        <div class="flex flex-wrap items-stretch gap-y-1.5">
          <div class="aero-group items-center gap-1.5" data-cap="View">
            <div class="inline-flex rounded border border-[#8fb0d6] overflow-hidden self-center" role="tablist" aria-label="Studio Mode">
              <button data-vmode="3d" type="button" role="tab" aria-selected="true" class="px-2.5 py-1 font-bold cursor-pointer bg-rb-blue text-white">3D</button>
              <button data-vmode="scripts" type="button" role="tab" aria-selected="false" class="px-2.5 py-1 font-bold cursor-pointer bg-white text-[#243040] border-l border-[#aeb7c4]">Scripts</button>
              <button data-vmode="tools" type="button" role="tab" aria-selected="false" class="px-2.5 py-1 font-bold cursor-pointer bg-white text-[#243040] border-l border-[#aeb7c4]">Tools</button>
              <button data-vmode="gui" type="button" role="tab" aria-selected="false" title="UI Editor: draw the in-game GUI" class="px-2.5 py-1 font-bold cursor-pointer bg-white text-[#243040] border-l border-[#aeb7c4]">UI</button>
              <button data-vmode="anims" type="button" role="tab" aria-selected="false" title="Animation Editor: keyframe avatar animations for scripts" class="px-2.5 py-1 font-bold cursor-pointer bg-white text-[#243040] border-l border-[#aeb7c4]">Anim</button>
              <button data-vmode="sfx" type="button" role="tab" aria-selected="false" class="px-2.5 py-1 font-bold cursor-pointer bg-white text-[#243040] border-l border-[#aeb7c4]">Audio</button>
              <button data-vmode="split" type="button" role="tab" aria-selected="false" class="px-2.5 py-1 font-bold cursor-pointer bg-white text-[#243040] border-l border-[#aeb7c4]">Split</button>
            </div>
          </div>
          <div class="aero-group" data-cap="History">
            ${aeroBtn('id="st-undo"', 'undo', 'Undo', 'Undo', 'Ctrl+Z')}
            ${aeroBtn('id="st-redo"', 'redo', 'Redo', 'Redo', 'Ctrl+Y')}
          </div>
          <div class="aero-group" data-cap="Tools">
            ${STUDIO_TOOL_KEYS.map((t, i) => aeroBtn(`data-stool="${t}"`, t === 'rotate' ? 'rotate3d' : t, TOOL_UI[t].label, TOOL_UI[t].tip, String(i + 1), t === 'place' ? 'is-active' : '')).join('')}
          </div>
          <div class="aero-group" data-cap="Selection">
            ${aeroBtn('id="st-rot"', 'rotate', 'Rotate', 'Rotate 90°', 'R')}
            ${aeroBtn('id="st-mirror"', 'mirror', 'Mirror', 'Mirror across X (Shift+M for Z)', 'M')}
            ${aeroBtn('id="st-drop"', 'drop', 'Drop', 'Drop selection onto surface below', 'G')}
            ${aeroBtn('id="st-dup"', 'clone', 'Clone', 'Clone selection', 'Ctrl+D')}
            ${aeroBtn('id="st-focus"', 'focus', 'Focus', 'Focus camera on selection', 'F')}
          </div>
          <div class="aero-group items-center gap-2" data-cap="World">
            <label class="flex flex-col items-center gap-0.5 text-rb-sm font-bold text-[#1d3554]" title="Grid snap for placing, moving and scaling">
              <span class="flex items-center gap-1"><span class="inline-flex items-center justify-center w-[18px] h-[18px] [&>svg]:w-full [&>svg]:h-full">${STUDIO_ICONS.snap}</span>
                <select id="st-snap" class="aero-select">
                  <option value="0.5">0.5</option>
                  <option value="1" selected>1</option>
                  <option value="2">2</option>
                  <option value="4">4</option>
                </select></span>
              Snap
            </label>
            <label class="flex flex-col items-center gap-0.5 text-rb-sm font-bold text-[#1d3554]" title="Camera view preset">
              <span class="flex items-center gap-1"><span class="inline-flex items-center justify-center w-[18px] h-[18px] [&>svg]:w-full [&>svg]:h-full">${STUDIO_ICONS.camera}</span>
                <select id="st-cam-preset" class="aero-select">
                  <option value="">View…</option>
                  <option value="iso">Isometric</option>
                  <option value="top">Top-Down</option>
                  <option value="front">Front</option>
                  <option value="side">Side</option>
                  <option value="origin">Origin</option>
                </select></span>
              Camera
            </label>
            <label class="flex flex-col items-center gap-0.5 text-rb-sm font-bold text-[#1d3554]" title="Start from a template (replaces the world; Ctrl+Z to undo)">
              <span class="flex items-center gap-1"><span class="inline-flex items-center justify-center w-[18px] h-[18px] [&>svg]:w-full [&>svg]:h-full">${STUDIO_ICONS.template}</span>
                <select id="st-tpl" class="aero-select">
                  <option value="">Pick…</option>
                  <option value="baseplate">Baseplate</option>
                  <option value="island">Island</option>
                  <option value="obby">Obby</option>
                  <option value="arena">Arena</option>
                  <option value="car_demo">Car Demo (Constraints)</option>
                </select></span>
              Template
            </label>
          </div>
        </div>

        <div class="aero-group items-center gap-1.5" data-cap="Place">
          <span id="st-dirty-badge" class="hidden px-2 py-0.5 rounded bg-[#fef3c7] border border-[#f59e0b] text-[#92400e] font-bold text-[11px] self-center whitespace-nowrap" aria-live="polite">• Unsaved</span>
          <details id="st-file-menu" class="aero-menu relative">
            <summary class="aero-btn" title="Export, import and thumbnail">${STUDIO_ICONS.file}<span class="inline-flex items-center">File${uiIcon('caret', 'w-3 h-3')}</span></summary>
            <div class="aero-menu-list">
              <button id="st-export-json" type="button" title="Download a JSON backup of this place">Export JSON</button>
              <label title="Load a place from a JSON backup">Import JSON<input id="st-import-json" type="file" accept=".json,application/json" class="hidden" /></label>
              <button id="st-thumb" type="button" title="Capture the place thumbnail from this camera">Capture Thumbnail</button>
            </div>
          </details>
          ${aeroBtn('id="st-test"', 'play', 'Test', 'Test play this place', '', 'is-go is-cta')}
          ${aeroBtn('id="st-save-stay"', 'save', 'Save', 'Save changes and stay in Studio', '', 'is-cta')}
          ${aeroBtn('id="st-publish"', isOffline ? 'save' : 'publish', isOffline ? 'Save & View' : 'Publish & View', isOffline ? 'Save Offline Place and open details' : 'Publish Online and open details', '', 'is-cta is-primary')}
        </div>
      </div>

      <!-- Autosave Recovery Banner -->
      <div id="st-autosave-banner" class="hidden rbx-subpanel border-[#f59e0b] bg-[#fffbeb] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <span id="st-autosave-msg" class="font-bold text-[#92400e]">Unsaved local draft found.</span>
        <div class="flex items-center gap-1.5">
          <button id="st-autosave-restore" type="button" class="rbx-btn-blue px-2.5 py-0.5 rounded text-[11px] font-bold">Restore Draft</button>
          <button id="st-autosave-discard" type="button" class="rbx-btn-grey px-2.5 py-0.5 rounded text-[11px] font-bold">Discard</button>
        </div>
      </div>

      <!-- Main Studio Body -->
      <div id="st-main-grid" class="grid grid-cols-1 lg:grid-cols-12 gap-2 lg:flex-1 lg:min-h-0 lg:grid-rows-[minmax(0,1fr)]">
        <!-- Left 2 Cols: Part Palette & BrickColor -->
        <aside id="st-left-pane" class="lg:col-span-2 min-w-0 rbx-panel p-2.5 space-y-3 text-xs lg:overflow-y-auto">
          <div>
            <div class="font-bold text-[#16202c] mb-1">Part Palette</div>
            <div class="st-part-cats" role="tablist" aria-label="Part Categories">
              <button data-pcat="all" type="button" role="tab" aria-selected="true" class="st-part-cat is-active">All</button>
              <button data-pcat="basic" type="button" role="tab" aria-selected="false" class="st-part-cat">Basic</button>
              <button data-pcat="gameplay" type="button" role="tab" aria-selected="false" class="st-part-cat">Gameplay</button>
              <button data-pcat="interactive" type="button" role="tab" aria-selected="false" class="st-part-cat">Interactive</button>
              <button data-pcat="prefabs" type="button" role="tab" aria-selected="false" class="st-part-cat">Prefabs</button>
            </div>
            <input id="st-part-search" type="search" autocomplete="off" placeholder="Search parts..." aria-label="Search parts" class="w-full rb-input-sm px-2 py-0.5 text-[11px] mb-1.5" />
            <div class="st-part-grid grid grid-cols-3 lg:grid-cols-2 gap-1">
              ${STUDIO_PARTS.map((p) => `
                <button data-spart="${p.id}" data-spart-cat="${p.category}" data-spart-label="${esc(p.label.toLowerCase())}" type="button" title="${esc(p.label)}" class="aero-part ${p.id === 'brick' ? 'is-active' : ''}">${STUDIO_ICONS[p.id] || ''}<span>${esc(p.label)}</span></button>
              `).join('')}
            </div>
          </div>
          <div>
            <div class="font-bold text-[#16202c] mb-1.5">BrickColor</div>
            <div class="grid grid-cols-6 lg:grid-cols-4 gap-1">
              ${BRICK_PALETTE.map((sw) => `
                <button data-scol="${sw.id}" type="button" aria-label="${esc(sw.name)}" title="${esc(sw.name)}" style="background:${sw.hex}"
                  class="h-6 rounded-xs border cursor-pointer ${sw.id === 3 ? 'border-2 border-black ring-1 ring-[#196ec7]' : 'border-black/30'}"></button>
              `).join('')}
            </div>
          </div>
        </aside>

        <!-- Center 3D Viewport -->
        <section id="st-3d-pane" class="lg:col-span-7 min-w-0 rbx-panel overflow-hidden flex flex-col">
          <div class="aero-hint text-white px-3 py-1.5 text-[11px] flex items-center justify-between gap-2">
            <span class="flex items-center gap-2 min-w-0"><span id="st-drag" class="aero-chip hidden"></span><span id="st-hint" class="line-clamp-2 leading-snug"></span></span>
            <span class="flex items-center gap-2 shrink-0">
              <span id="st-count" class="font-mono font-bold text-rb-tix whitespace-nowrap tabular-nums">0 / 60,000 bricks</span>
              <button id="st-keys-btn" type="button" aria-label="Keyboard and mouse shortcuts" title="Keyboard & mouse shortcuts" class="inline-flex items-center justify-center w-6 h-6 rounded border border-white/25 bg-white/10 hover:bg-white/25 cursor-pointer [&>svg]:w-full [&>svg]:h-full p-0.5">${STUDIO_ICONS.keys}</button>
            </span>
          </div>
          <div class="relative flex-1 min-h-[500px] lg:min-h-0 bg-[#6eb2ee]">
            <canvas id="studio-3d-canvas" class="block w-full h-full cursor-crosshair"></canvas>
            <div id="st-keys" class="aero-keys hidden absolute top-2 right-2 p-3 text-[11px] text-white z-10 w-[250px]">
              <div class="font-bold mb-1.5 text-[#9fd4ff]">Shortcuts</div>
              <div class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 items-center">
                <span><kbd>1</kbd>–<kbd>8</kbd></span><span>Select · Move · Scale · Rotate 3D · Place · Paint · Fill · Delete</span>
                <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span><span>Fly · <kbd>Q</kbd>/<kbd>E</kbd> down / up</span>
                <span>Right-drag</span><span>Look around</span>
                <span>Wheel</span><span>Zoom · Shift+Wheel fly speed</span>
                <span><kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd></span><span>Nudge selection · Shift+↑↓ up / down</span>
                <span><kbd>R</kbd></span><span>Rotate 90°</span>
                <span><kbd>M</kbd> / <kbd>⇧M</kbd></span><span>Mirror X / Mirror Z</span>
                <span><kbd>G</kbd></span><span>Drop to ground</span>
                <span><kbd>F</kbd></span><span>Focus selection</span>
                <span><kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>V</kbd></span><span>Copy / Paste</span>
                <span><kbd>Ctrl</kbd>+<kbd>A</kbd></span><span>Select All</span>
                <span><kbd>Ctrl</kbd>+<kbd>D</kbd></span><span>Clone</span>
                <span><kbd>Ctrl</kbd>+<kbd>K</kbd></span><span>Command Bar</span>
                <span><kbd>Ctrl</kbd>+<kbd>Z</kbd>/<kbd>Y</kbd></span><span>Undo / Redo</span>
                <span><kbd>Del</kbd></span><span>Delete selection</span>
                <span><kbd>Esc</kbd></span><span>Clear selection</span>
              </div>
            </div>
          </div>
          <!-- Studio Command Bar -->
          <div class="bg-[#132236] border-t border-[#2d486b] px-2.5 py-1.5 text-[11px] text-white space-y-1 shrink-0">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-mono font-bold text-rb-tix select-none" title="Studio Command Bar (Ctrl+K or /)">&gt;_</span>
              <input id="st-cmd-input" type="text" autocomplete="off" spellcheck="false" aria-label="Studio command"
                placeholder="Command (Ctrl+K): drop · mirror x · align miny · stack 4 y · select tag door · mat neon · help"
                class="flex-1 min-w-[140px] bg-[#0b1523] border border-[#34547d] rounded px-2 py-1 text-[11px] font-mono text-white placeholder-[#7f9bc0] focus-visible:outline-2 focus-visible:outline-rb-tix focus-visible:outline-offset-1 focus:border-[#4fa3ff]" />
              <button id="st-cmd-run" type="button" class="rbx-btn-blue px-2.5 py-1 rounded text-[11px] font-bold">Run</button>
              <button data-qcmd="drop" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[#cfe4ff] cursor-pointer" title="Drop selection to ground">Drop</button>
              <button data-qcmd="mirror x" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[#cfe4ff] cursor-pointer" title="Mirror X">Mirror</button>
              <button data-qcmd="align miny" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[#cfe4ff] cursor-pointer" title="Align bottoms">Align Y</button>
              <button data-qcmd="select all" type="button" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[#cfe4ff] cursor-pointer" title="Select all bricks">All</button>
              <button data-qcmd="help" type="button" aria-label="List Studio commands" class="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-rb-tix cursor-pointer" title="List commands">?</button>
            </div>
            <div id="st-cmd-out" class="text-rb-sm font-mono text-[#9fd4ff] truncate hidden"></div>
          </div>
        </section>

        <!-- Visual Block Scripting Pane -->
        <section id="st-scripts-pane" class="hidden lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto">
          <div id="st-blocks-host" class="min-h-[520px]"></div>
        </section>

        <!-- Custom Tool Creator Pane -->
        <section id="st-tools-pane" class="hidden lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto">
          <div id="st-tools-host" class="min-h-[540px]"></div>
        </section>

        <!-- UI Editor Pane (in-game GUI) -->
        <section id="st-gui-pane" class="hidden lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto">
          <div id="st-gui-host" class="min-h-[540px]"></div>
        </section>

        <!-- Animation Editor Pane (keyframe avatar animations) -->
        <section id="st-anims-pane" class="hidden lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto">
          <div id="st-anims-host" class="min-h-[540px]"></div>
        </section>

        <!-- Custom Audio / SFX Studio Pane -->
        <section id="st-sfx-pane" class="hidden lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto">
          <div id="st-sfx-host" class="min-h-[540px]"></div>
        </section>

        <!-- Right 3 Cols: Selected Brick Inspector + Place Config -->
        <aside id="st-right-pane" class="lg:col-span-3 min-w-0 rbx-panel p-3 space-y-3 text-xs lg:overflow-y-auto">
          <div id="st-inspector" class="rbx-subpanel p-2.5 space-y-2">
            <div class="font-bold text-rb-blue-dark">Selected Part</div>
            <div class="text-[11px] text-rb-text-3">Click any brick to inspect, tag, or resize.</div>
          </div>

          <!-- Hierarchical Scene Explorer -->
          <div id="st-tags-panel" class="rbx-subpanel p-2.5 space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="font-bold text-rb-blue-dark">Scene Explorer</span>
              <span class="text-rb-sm text-rb-text-3">Workspace tree</span>
            </div>
            <input id="st-explorer-search" type="search" placeholder="Filter parts, tags, #id..." aria-label="Filter scene parts, tags, or IDs"
              class="w-full rb-input-sm px-2 py-1 text-[11px]" />
            <div id="st-tags-list" class="space-y-1.5 text-[11px] max-h-56 overflow-y-auto pr-0.5"></div>
          </div>

          <!-- Box Fill / Wall Extrude -->
          <div id="st-bf-panel" class="rbx-subpanel p-2.5 space-y-1.5 hidden">
            <div class="font-bold text-rb-blue-dark">Fill: copy the selected part</div>
            <p class="text-[11px] text-rb-text-3">How many copies in each direction. 4 × 3 × 1 builds a wall 4 wide and 3 tall.</p>
            <div class="grid grid-cols-3 gap-1">
              ${([['x', 'Across', 4], ['y', 'Up', 3], ['z', 'Deep', 1]] as const).map(([k, lbl, v]) => `
                <label class="flex flex-col gap-0.5 font-bold text-[#354354] text-[11px]">${lbl}
                  <input id="st-bf-${k}" type="number" min="1" max="40" value="${v}" class="rb-input-sm px-1.5 py-0.5 text-xs font-normal tabular-nums" />
                </label>`).join('')}
            </div>
            <button id="st-bf-run" type="button" class="rbx-btn-blue w-full py-1 rounded text-[11px]">Generate copies</button>
          </div>

          <div class="space-y-2 pt-2 border-t border-[#d0d7e0]">
            <div class="font-bold text-[#16202c]">Place Settings</div>
            <div>
              <label class="block font-bold text-[#354354] mb-0.5">Place Title</label>
              <input id="st-title" type="text" maxlength="48" value="${esc(title)}" class="w-full rb-input px-2 py-1" />
            </div>
            <div>
              <label class="block font-bold text-[#354354] mb-0.5">Description</label>
              <textarea id="st-desc" rows="2" maxlength="300" class="w-full rb-input px-2 py-1">${esc(description)}</textarea>
            </div>
            <div class="grid grid-cols-3 gap-2">
              <div>
                <label class="block font-bold text-[#354354] mb-0.5">Genre</label>
                <select id="st-genre" class="w-full rb-input px-1.5 py-1">
                  ${(['Social', 'Obby', 'Fighting', 'Destruction', 'Survival'] as const).map((g) => `<option value="${g}" ${g === genre ? 'selected' : ''}>${g}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="block font-bold text-[#354354] mb-0.5">Max Plrs</label>
                <input id="st-maxp" type="number" min="2" max="8" value="${maxPlayers}" class="w-full rb-input px-2 py-1 tabular-nums" />
              </div>
              <div>
                <label class="block font-bold text-[#354354] mb-0.5" title="Void respawn height">Kill Y</label>
                <input id="st-killplane" type="number" min="-256" max="256" value="${existingPlace?.killPlaneY ?? -28}" class="w-full rb-input px-2 py-1 tabular-nums" />
              </div>
            </div>
            <div>
              <label class="block font-bold text-[#354354] mb-0.5" for="st-skybox">Skybox</label>
              <select id="st-skybox" class="w-full rb-input px-1.5 py-1">
                ${(Object.values(SKYBOX_PRESETS)).map((sk) => `<option value="${sk.name}" ${sk.name === initialSkybox ? 'selected' : ''}>${esc(sk.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <div class="font-bold text-[#354354] mb-1">Default Tools (up to 3)</div>
              <div class="flex flex-wrap gap-1.5">
                ${[
                  [TOOL_SWORD, 'Sword'],
                  [TOOL_ROCKET, 'Rocket'],
                  [TOOL_SLINGSHOT, 'Sling'],
                  [TOOL_BOMB, 'Bomb'],
                  [TOOL_SNOWBALL, 'Snowball'],
                ].map(([tid, lbl]) => `
                  <label class="flex items-center gap-1 bg-[#f4f6f9] border border-[#c4ccd6] rounded px-1.5 py-0.5 cursor-pointer">
                    <input type="checkbox" data-sttool="${tid}" ${tools.includes(Number(tid)) ? 'checked' : ''} />
                    <span>${lbl}</span>
                  </label>
                `).join('')}
              </div>
            </div>
            <div id="st-teams-panel" class="rbx-subpanel p-2 space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="font-bold text-rb-blue-dark">Teams</span>
                <span id="st-teams-count" class="text-[11px] text-rb-text-3 tabular-nums">0 / 16</span>
              </div>
              <div id="st-teams-list" class="space-y-1 text-[11px]"></div>
              <div class="flex flex-wrap items-center gap-1 pt-1 border-t border-[#d8e0eb]">
                <input id="st-team-name" type="text" maxlength="24" placeholder="Team name" class="flex-1 min-w-[80px] rb-input-sm px-1.5 py-0.5 text-[11px]" />
                <select id="st-team-color" class="rb-input-sm px-1 py-0.5 text-[11px]" title="Team color">
                  ${BRICK_PALETTE.map((sw) => `<option value="${sw.id}">${esc(sw.name)}</option>`).join('')}
                </select>
                <label class="flex items-center gap-0.5 text-[11px] font-bold text-[#354354] cursor-pointer" title="Auto-assign joining players to this team">
                  <input id="st-team-auto" type="checkbox" checked /> Auto
                </label>
                <button id="st-team-add" type="button" class="rbx-btn-blue px-2 py-0.5 rounded text-[11px] font-bold">+ Add</button>
              </div>
            </div>
            <div class="space-y-1.5">
              <label class="flex items-center gap-1.5 text-xs font-bold text-[#354354] cursor-pointer">
                <input id="st-persistent-world" type="checkbox" ${persistentWorld ? 'checked' : ''} />
                <span title="Shared world state saved on the server and kept between sessions">Persistent World (Online)</span>
              </label>
              <label class="flex items-center gap-1.5 text-xs font-bold text-[#354354] cursor-pointer">
                <input id="st-uncopylocked" type="checkbox" ${!copyLocked ? 'checked' : ''} />
                <span title="Let other creators open and fork a copy of this Place in Studio">Allow Copying (Uncopylocked)</span>
              </label>
              ${existingPlace?.persistentWorld === true && !isOffline ? `<button id="st-reset-world" type="button" class="rbx-btn-red w-full py-1 rounded text-[11px]">Reset World</button>` : ''}
            </div>
            <div id="st-thumb-preview" class="${thumbDataUrl ? '' : 'hidden'}">
              <div class="text-[11px] font-bold text-[#1c822f] mb-1">Captured 3D Thumbnail:</div>
              <img id="st-thumb-img" src="${esc(thumbDataUrl)}" alt="Captured 3D place thumbnail" class="w-full aspect-video object-cover rounded-xs border border-[#aeb7c4]" />
            </div>
          </div>
        </aside>
      </div>
    </div>
  `;

  const canvas = container.querySelector('#studio-3d-canvas') as HTMLCanvasElement;
  const countEl = container.querySelector('#st-count') as HTMLElement;
  const inspectorEl = container.querySelector('#st-inspector') as HTMLElement;
  const tagsListEl = container.querySelector('#st-tags-list') as HTMLElement;
  const cmdInputEl = container.querySelector('#st-cmd-input') as HTMLInputElement;
  const cmdOutEl = container.querySelector('#st-cmd-out') as HTMLElement;
  let cmdHistPos = 0;
  const leftPane = container.querySelector('#st-left-pane') as HTMLElement;
  const pane3d = container.querySelector('#st-3d-pane') as HTMLElement;
  const paneScripts = container.querySelector('#st-scripts-pane') as HTMLElement;
  const paneTools = container.querySelector('#st-tools-pane') as HTMLElement;
  const paneSfx = container.querySelector('#st-sfx-pane') as HTMLElement;
  const rightPane = container.querySelector('#st-right-pane') as HTMLElement;
  const blocksHost = container.querySelector('#st-blocks-host') as HTMLElement;
  const toolsHost = container.querySelector('#st-tools-host') as HTMLElement;
  const paneGui = container.querySelector('#st-gui-pane') as HTMLElement;
  const guiHost = container.querySelector('#st-gui-host') as HTMLElement;
  const paneAnims = container.querySelector('#st-anims-pane') as HTMLElement;
  const animsHost = container.querySelector('#st-anims-host') as HTMLElement;
  const sfxHost = container.querySelector('#st-sfx-host') as HTMLElement;

  let blockEditor: VisualBlockEditor | null = null;

  const hintEl = container.querySelector('#st-hint') as HTMLElement;
  const dragEl = container.querySelector('#st-drag') as HTMLElement;
  const syncToolUi = () => {
    container.querySelectorAll<HTMLButtonElement>('[data-stool]').forEach((x) => x.classList.toggle('is-active', x.dataset.stool === studio.tool));
    container.querySelectorAll<HTMLButtonElement>('[data-spart]').forEach((x) => x.classList.toggle('is-active', x.dataset.spart === studio.partKind));
    hintEl.textContent = studio.orbitTarget
      ? 'Orbiting the focused part · right-drag to circle it · wheel to zoom · WASD returns to free fly'
      : `${TOOL_UI[studio.tool].hint} · Snap ${studio.snapGrid}`;
    container.querySelector('#st-bf-panel')?.classList.toggle('hidden', studio.tool !== 'boxfill');
    const chip = studio.dragInfo || (studio.orbitTarget ? 'Orbit' : '');
    dragEl.textContent = chip;
    dragEl.classList.toggle('hidden', !chip);
  };

  const updateTagExplorer = () => {
    const q = explorerQuery.trim().toLowerCase();
    const qNum = q.startsWith('#') ? q.slice(1) : q;
    const tags = studio.getTagCounts().filter((t) => !q || t.tag.toLowerCase().includes(q));
    const untagged: number[] = [];
    const specials: Array<{ idx: number; label: string }> = [];
    for (let i = 0; i < studio.bricks.length; i++) {
      const br = studio.bricks[i];
      const partLabel = `part #${i + 1}`;
      const matchPart = !q || partLabel.includes(q) || String(i + 1) === qNum || (br.tag || '').toLowerCase().includes(q);
      if (!br.tag && matchPart) untagged.push(i);
      if (br.flags & BF_SEAT) {
        const lbl = `VehicleSeat #${i + 1}`;
        if (!q || lbl.toLowerCase().includes(q) || String(i + 1) === qNum) specials.push({ idx: i, label: lbl });
      } else if (br.mat === MAT_SPAWN) {
        const lbl = `Spawn #${i + 1}`;
        if (!q || lbl.toLowerCase().includes(q) || String(i + 1) === qNum) specials.push({ idx: i, label: lbl });
      }
    }
    const maxListed = q || explorerShowAll ? untagged.length : 40;
    const shownUntagged = untagged.slice(0, maxListed);
    tagsListEl.innerHTML = `
      <details open class="border border-[#d0d7e0] rounded bg-white/70 px-1.5 py-1">
        <summary class="font-bold text-[#143d70] cursor-pointer select-none">Models &amp; Tags (${tags.length})</summary>
        <div class="flex flex-wrap gap-1 pt-1">
          ${tags.length === 0
            ? `<span class="text-rb-text-3">${q ? 'No matching tags.' : 'No tagged models yet.'}</span>`
            : tags.map((t) => `<button data-seltag="${esc(t.tag)}" type="button" class="px-1.5 py-0.5 rounded bg-[#eef3fa] hover:bg-[#d8e6f8] border border-[#b4c4d8] text-[#143d70] font-bold cursor-pointer">${esc(t.tag)} <span class="text-rb-text-3 font-normal">(${t.count})</span></button>`).join('')}
        </div>
      </details>
      <details ${q ? 'open' : ''} class="border border-[#d0d7e0] rounded bg-white/70 px-1.5 py-1">
        <summary class="font-bold text-[#354354] cursor-pointer select-none">Untagged Parts (${untagged.length})</summary>
        <div class="flex flex-wrap gap-1 pt-1">
          ${shownUntagged.length === 0
            ? `<span class="text-rb-text-3">${q ? 'No matching parts.' : 'No untagged parts.'}</span>`
            : shownUntagged.map((idx) => `<button data-selidx="${idx}" type="button" class="px-1.5 py-0.5 rounded ${studio.selectedIndices.has(idx) ? 'bg-rb-blue-dark text-white' : 'bg-rb-surface-2 hover:bg-[#e2e8f0] text-[#243040]'} border border-[#c5ced9] cursor-pointer tabular-nums">Part #${idx + 1}</button>`).join('')}
          ${untagged.length > maxListed ? `<button id="st-explorer-show-all" type="button" class="px-1.5 py-0.5 rounded bg-[#eef3fa] hover:bg-[#d8e6f8] border border-[#b4c4d8] text-[#143d70] font-bold cursor-pointer">Show all (+${untagged.length - maxListed})</button>` : ''}
        </div>
      </details>
      ${specials.length > 0 ? `
      <details open class="border border-[#d0d7e0] rounded bg-white/70 px-1.5 py-1">
        <summary class="font-bold text-[#15803d] cursor-pointer select-none">Spawns &amp; Seats (${specials.length})</summary>
        <div class="flex flex-wrap gap-1 pt-1">
          ${specials.map((sp) => `<button data-selidx="${sp.idx}" type="button" class="px-1.5 py-0.5 rounded bg-[#ecfdf5] hover:bg-[#d1fae5] border border-[#86efac] text-[#166534] font-bold cursor-pointer">${esc(sp.label)}</button>`).join('')}
        </div>
      </details>` : ''}
      ${studio.joints.length > 0 ? `
      <details class="border border-[#d0d7e0] rounded bg-white/70 px-1.5 py-1">
        <summary class="font-bold text-rb-warning cursor-pointer select-none">Constraints (${studio.joints.length})</summary>
        <div class="space-y-0.5 pt-1">
          ${studio.joints.slice(0, 32).map((j, ji) => `<div class="flex items-center justify-between gap-1 bg-[#fffbeb] border border-[#fde68a] rounded px-1.5 py-0.5"><button data-seljoint="${ji}" type="button" class="text-left font-bold text-[#92400e] hover:underline cursor-pointer truncate">${esc(j.type.toUpperCase())} #${j.brickA + 1} ↔ #${j.brickB + 1}</button><button data-deljoint="${ji}" type="button" class="text-[#b91c1c] font-bold px-1 cursor-pointer" title="Remove constraint" aria-label="Remove constraint">×</button></div>`).join('')}
        </div>
      </details>` : ''}
    `;
    tagsListEl.querySelectorAll<HTMLButtonElement>('[data-seltag]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tag = btn.dataset.seltag || '';
        const n = studio.selectByTag(tag, (e as MouseEvent).shiftKey);
        cb.onToast(`Selected ${n} part(s) tagged "${tag}".`);
      });
      btn.addEventListener('dblclick', () => {
        const tag = btn.dataset.seltag || '';
        studio.selectByTag(tag, false);
        studio.focusSelected();
      });
    });
    tagsListEl.querySelector('#st-explorer-show-all')?.addEventListener('click', () => {
      explorerShowAll = true;
      updateTagExplorer();
    });
    tagsListEl.querySelectorAll<HTMLButtonElement>('[data-selidx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const idx = Number(btn.dataset.selidx);
        studio.selectBrickByIndex(idx, (e as MouseEvent).shiftKey);
      });
      btn.addEventListener('dblclick', () => {
        const idx = Number(btn.dataset.selidx);
        studio.selectBrickByIndex(idx, false);
        studio.focusSelected();
      });
    });
    tagsListEl.querySelectorAll<HTMLButtonElement>('[data-seljoint]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const j = studio.joints[Number(btn.dataset.seljoint)];
        if (!j) return;
        studio.selectBrickByIndex(j.brickA, false);
        studio.selectBrickByIndex(j.brickB, true);
        studio.focusSelected();
      });
    });
    tagsListEl.querySelectorAll<HTMLButtonElement>('[data-deljoint]').forEach((btn) => {
      btn.addEventListener('click', () => {
        studio.removeJointAt(Number(btn.dataset.deljoint));
      });
    });
  };

  const undoBtnEl = container.querySelector('#st-undo') as HTMLButtonElement | null;
  const redoBtnEl = container.querySelector('#st-redo') as HTMLButtonElement | null;
  const dirtyBadgeEl = container.querySelector('#st-dirty-badge') as HTMLElement | null;

  const getHistoryDepths = (): { undo: number; redo: number } => {
    const s = studio as unknown as { undoStack?: unknown[]; redoStack?: unknown[] };
    return {
      undo: Array.isArray(s.undoStack) ? s.undoStack.length : 0,
      redo: Array.isArray(s.redoStack) ? s.redoStack.length : 0,
    };
  };

  const syncHistoryButtons = () => {
    const depths = getHistoryDepths();
    if (undoBtnEl) {
      undoBtnEl.disabled = depths.undo === 0;
      undoBtnEl.style.opacity = depths.undo === 0 ? '0.45' : '';
    }
    if (redoBtnEl) {
      redoBtnEl.disabled = depths.redo === 0;
      redoBtnEl.style.opacity = depths.redo === 0 ? '0.45' : '';
    }
  };

  const computeMutationSig = () => {
    const n = studio.bricks.length;
    const first = n > 0 ? studio.bricks[0] : null;
    const last = n > 0 ? studio.bricks[n - 1] : null;
    const sortedSel = Array.from(studio.selectedIndices).sort((a, b) => a - b);
    const bSig = (b: typeof first) => b
      ? `${b.x},${b.y},${b.z},${b.sx},${b.sy},${b.sz},${b.colorIdx},${b.mat},${b.flags},${b.rotY},${b.tag || ''},${b.prompt || ''},${b.clickDist ?? ''},${b.alpha ?? ''},${b.shape ?? 0},${b.anchored ?? ''},${b.param ?? ''},${b.density ?? ''},${b.friction ?? ''},${b.restitution ?? ''},${b.moveAxis ?? 0},${b.moveAmp ?? ''},${b.moveFreq ?? ''},${b.quat ? b.quat.join(',') : ''}`
      : '';
    const scriptsSig = JSON.stringify(studio.scripts);
    const jointsSig = JSON.stringify(studio.joints);
    const teamsSig = JSON.stringify(studio.teams);
    return {
      world: `${studio.mutationVersion}|${n}|${jointsSig}|${scriptsSig}|${teamsSig}|${studio.skybox}|${studio.killPlaneY}|${bSig(first)}|${bSig(last)}`,
      selKey: sortedSel.join(','),
      selSig: sortedSel.map((idx) => bSig(studio.bricks[idx] ?? null)).join(';'),
    };
  };

  const updateInspector = () => {
    if (studioReady) {
      const nextSig = computeMutationSig();
      // Ignore pure selection changes (only differing in which bricks are selected, not world state)
      if (lastMutationSig && (nextSig.world !== lastMutationSig.world || (nextSig.selKey === lastMutationSig.selKey && nextSig.selSig !== lastMutationSig.selSig))) {
        markDirtyRef?.();
      }
      lastMutationSig = nextSig;
    }
    syncHistoryButtons();
    syncToolUi();
    countEl.textContent = `${studio.bricks.length.toLocaleString()} / ${MAX_STUDIO_BRICKS.toLocaleString()} bricks · ${studio.scripts.length} script${studio.scripts.length === 1 ? '' : 's'}`;
    updateTagExplorer();
    const selCount = studio.selectedIndices.size;
    const b = studio.selectedIdx >= 0 ? studio.bricks[studio.selectedIdx] : null;
    if (!b || selCount === 0) {
      inspectorEl.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="font-bold text-rb-blue-dark">Selected Part</div>
          ${studio.clipboardCount > 0 ? `<button id="st-act-paste" type="button" class="rbx-btn-grey px-2 py-0.5 rounded text-[11px]">Paste (${studio.clipboardCount})</button>` : ''}
        </div>
        <div class="text-[11px] text-rb-text-3">No part selected. Click any brick (Shift+Click for multi-select, Ctrl+A for all).</div>`;
      inspectorEl.querySelector('#st-act-paste')?.addEventListener('click', () => {
        const n = studio.pasteClipboard();
        cb.onToast(`Pasted ${n} part(s).`);
      });
      return;
    }
    const isSolid = !!(b.flags & BF_SOLID);
    const isAnchored = b.anchored !== false && !(b.flags & BF_DYNAMIC);
    const alpha = b.alpha ?? 1.0;
    const moveAxis = b.moveAxis || 0;
    inspectorEl.innerHTML = `
      <div class="flex items-center justify-between gap-1">
        <div class="font-bold text-rb-blue-dark tabular-nums">${selCount > 1 ? `${selCount} Parts Selected` : `Part #${studio.selectedIdx + 1}`}</div>
        <div class="flex items-center gap-1">
          <button id="st-act-copy" type="button" class="rbx-btn-grey px-1.5 py-0.5 rounded text-rb-sm" title="Copy (Ctrl+C)">Copy</button>
          ${studio.clipboardCount > 0 ? `<button id="st-act-paste" type="button" class="rbx-btn-grey px-1.5 py-0.5 rounded text-rb-sm" title="Paste (Ctrl+V)">Paste</button>` : ''}
          <button id="st-act-samecol" type="button" class="rbx-btn-grey px-1.5 py-0.5 rounded text-rb-sm" title="Select all bricks of this color">Same Col</button>
          ${b.tag ? `<button id="st-act-sametag" type="button" class="rbx-btn-grey px-1.5 py-0.5 rounded text-rb-sm" title="Select all bricks with this tag">Same Tag</button>` : ''}
        </div>
      </div>
      ${(['Position', 'Size'] as const).map((row) => `
        <div>
          <div class="text-[11px] font-bold text-[#354354] mb-0.5">${row}${row === 'Size' ? ` · Rot ${((b.rotY || 0) & 3) * 90}°` : ''}</div>
          <div class="grid grid-cols-3 gap-1">
            ${(['x', 'y', 'z'] as const).map((ax, i) => {
              const field = row === 'Position' ? ax : (`s${ax}` as const);
              return `<label class="flex items-center gap-0.5 min-w-0"><span class="aero-axis shrink-0" style="background:${['#e0392b', '#2f9e33', '#2f6fdb'][i]}">${ax.toUpperCase()}</span><input data-field="${field}" type="number" step="${studio.snapGrid}" value="${b[field]}" class="w-full min-w-0 rb-input-sm px-1 py-0.5 text-xs font-mono tabular-nums" /></label>`;
            }).join('')}
          </div>
        </div>`).join('')}
      <div class="grid grid-cols-3 gap-1">
        <button id="st-act-mirrorx" type="button" class="rbx-btn-grey py-0.5 rounded text-[11px]" title="Mirror X (M)">Mirror X</button>
        <button id="st-act-mirrorz" type="button" class="rbx-btn-grey py-0.5 rounded text-[11px]" title="Mirror Z (Shift+M)">Mirror Z</button>
        <button id="st-act-drop" type="button" class="rbx-btn-grey py-0.5 rounded text-[11px]" title="Drop to Ground (G)">Drop Y</button>
      </div>
      <div>
        <label class="block text-[11px] font-bold text-[#354354] mb-0.5">Brick Tag (for Scripts)</label>
        <input id="st-prop-tag" type="text" maxlength="32" value="${esc(b.tag || '')}" placeholder="e.g. button, door, coin" class="w-full rb-input-sm px-2 py-0.5 text-xs" />
      </div>
      <div>
        <label class="block text-[11px] font-bold text-[#354354] mb-0.5">ProximityPrompt [E] Label</label>
        <input id="st-prop-prompt" type="text" maxlength="48" value="${esc(b.prompt || '')}" placeholder="e.g. Open Door, Activate" class="w-full rb-input-sm px-2 py-0.5 text-xs" />
      </div>
      <div class="flex items-center justify-between gap-2 text-[11px]">
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer" title="Trigger When Brick Clicked on mouse click">
          <input id="st-prop-click" type="checkbox" ${b.flags & BF_CLICKABLE ? 'checked' : ''} /> ClickDetector
        </label>
        ${b.flags & BF_CLICKABLE ? `<label class="flex items-center gap-1 font-bold text-[#354354]">Dist<input id="st-prop-clickdist" type="number" min="2" max="256" value="${b.clickDist ?? 32}" class="w-14 rb-input-sm px-1 py-0.5 font-mono tabular-nums" /></label>` : ''}
      </div>
      <div class="flex items-center justify-between gap-2">
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer">
          <input id="st-prop-solid" type="checkbox" ${isSolid ? 'checked' : ''} /> Solid
        </label>
        <label class="flex items-center gap-1 font-bold text-[#354354]">
          Alpha: <input id="st-prop-alpha" type="range" min="0.1" max="1" step="0.1" value="${alpha}" class="w-16" />
        </label>
      </div>
      <div class="grid grid-cols-2 gap-1.5">
        <select id="st-prop-mat" class="rb-input-sm px-1 py-0.5 text-rb-sm font-bold" title="Material">
          <option value="0" ${b.mat === 0 ? 'selected' : ''}>Studded</option>
          <option value="1" ${b.mat === 1 ? 'selected' : ''}>Smooth</option>
          <option value="2" ${b.mat === 2 ? 'selected' : ''}>Neon</option>
          <option value="4" ${b.mat === 4 ? 'selected' : ''}>Truss</option>
          <option value="5" ${b.mat === 5 ? 'selected' : ''}>Spawn</option>
          <option value="7" ${b.mat === 7 ? 'selected' : ''}>Inlet</option>
          <option value="8" ${b.mat === 8 ? 'selected' : ''}>Weld</option>
          <option value="9" ${b.mat === 9 ? 'selected' : ''}>Glue</option>
          <option value="10" ${b.mat === 10 ? 'selected' : ''}>Universal</option>
          <option value="${MAT_WATER}" ${b.mat === MAT_WATER ? 'selected' : ''}>Water</option>
        </select>
        <select id="st-prop-shape" class="rb-input-sm px-1 py-0.5 text-rb-sm font-bold" title="Shape">
          <option value="0" ${(b.shape || 0) === 0 ? 'selected' : ''}>Box</option>
          <option value="1" ${b.shape === 1 ? 'selected' : ''}>Wedge</option>
          <option value="2" ${b.shape === 2 ? 'selected' : ''}>Cylinder</option>
          <option value="3" ${b.shape === 3 ? 'selected' : ''}>Sphere</option>
          <option value="4" ${b.shape === 4 ? 'selected' : ''}>Corner</option>
        </select>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-1.5">
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer" title="Uncheck for real Rapier3D dynamic physics">
          <input id="st-prop-anchored" type="checkbox" ${isAnchored ? 'checked' : ''} /> Anchored
        </label>
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer" title="Fluid volume with Archimedes buoyancy">
          <input id="st-prop-water" type="checkbox" ${b.flags & BF_WATER ? 'checked' : ''} /> Water
        </label>
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer" title="Driveable VehicleSeat (WASD)">
          <input id="st-prop-seat" type="checkbox" ${b.flags & BF_SEAT ? 'checked' : ''} /> Seat
        </label>
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer" title="Climbable truss ladder">
          <input id="st-prop-truss" type="checkbox" ${b.flags & BF_TRUSS ? 'checked' : ''} /> Climbable (Truss)
        </label>
      </div>
      <div class="flex items-center justify-between gap-2 text-[11px]">
        <label class="flex items-center gap-1 font-bold text-[#354354] cursor-pointer" title="Restrict spawn pad to a specific team">
          <input id="st-prop-teamspawn" type="checkbox" ${b.flags & BF_TEAM_SPAWN ? 'checked' : ''} /> Team Spawn
        </label>
        ${b.flags & BF_TEAM_SPAWN ? `<select id="st-prop-teamid" class="flex-1 rb-input-sm px-1 py-0.5 text-[11px] font-bold">
          ${(studio.teams.length > 0
            ? studio.teams
            : [{ id: 0, name: 'Team 1' }, { id: 1, name: 'Team 2' }, { id: 2, name: 'Team 3' }, { id: 3, name: 'Team 4' }]
          ).map((t) => `<option value="${t.id}" ${(b.param ?? 0) === t.id ? 'selected' : ''}>${esc(t.name)} (#${t.id})</option>`).join('')}
        </select>` : ''}
      </div>
      ${b.flags & BF_NPC_SPAWN ? (() => {
        const npc = decodeNpcParam(b.param ?? 0);
        const num = 'w-full rb-input-sm px-1 py-0.5 font-mono tabular-nums';
        return `<div class="grid grid-cols-2 gap-1.5 text-[11px] font-bold text-[#354354]" title="Humanoid spawned here in play; torso uses this part's color">
        <label class="flex flex-col gap-0.5">Behavior<select id="st-npc-mode" class="rb-input-sm px-1 py-0.5">
          <option value="0" ${npc.mode === 0 ? 'selected' : ''}>Idle</option>
          <option value="1" ${npc.mode === 1 ? 'selected' : ''}>Patrol</option>
          <option value="2" ${npc.mode === 2 ? 'selected' : ''}>Enemy</option>
        </select></label>
        <label class="flex flex-col gap-0.5">HP<input id="st-npc-hp" type="number" min="25" max="800" step="25" value="${npc.hp}" class="${num}" /></label>
        <label class="flex flex-col gap-0.5">Damage<input id="st-npc-dmg" type="number" min="0" max="155" step="5" value="${npc.damage}" class="${num}" /></label>
        <label class="flex flex-col gap-0.5">Speed<input id="st-npc-speed" type="number" min="4" max="18" step="2" value="${npc.speed}" class="${num}" /></label>
      </div>`;
      })() : ''}
      <div class="grid grid-cols-3 gap-1 text-[11px]">
        <label class="flex items-center gap-1 cursor-pointer"><input data-sflag="${BF_KILL}" type="checkbox" ${b.flags & BF_KILL ? 'checked' : ''} /> Kill</label>
        <label class="flex items-center gap-1 cursor-pointer"><input data-sflag="${BF_BOUNCE}" type="checkbox" ${b.flags & BF_BOUNCE ? 'checked' : ''} /> Bounce</label>
        <label class="flex items-center gap-1 cursor-pointer"><input data-sflag="${BF_DESTRUCTIBLE}" type="checkbox" ${b.flags & BF_DESTRUCTIBLE ? 'checked' : ''} /> Destruct</label>
        <label class="flex items-center gap-1 cursor-pointer"><input data-sflag="${BF_VANISHING}" type="checkbox" ${b.flags & BF_VANISHING ? 'checked' : ''} /> Vanish</label>
        <label class="flex items-center gap-1 cursor-pointer"><input data-sflag="${BF_CHECKPOINT}" type="checkbox" ${b.flags & BF_CHECKPOINT ? 'checked' : ''} /> Checkpt</label>
        <label class="flex items-center gap-1 cursor-pointer"><input data-sflag="${BF_FINISH}" type="checkbox" ${b.flags & BF_FINISH ? 'checked' : ''} /> Finish</label>
      </div>
      <div class="pt-1 border-t border-[#d8e0eb] space-y-1">
        <div class="flex items-center gap-1.5">
          <span class="text-[11px] font-bold text-[#354354]">Motion</span>
          <select id="st-prop-moveaxis" class="flex-1 rb-input-sm px-1 py-0.5 text-rb-sm font-bold">
            <option value="0" ${moveAxis === 0 ? 'selected' : ''}>Static</option>
            <option value="1" ${moveAxis === 1 ? 'selected' : ''}>Oscillate X</option>
            <option value="2" ${moveAxis === 2 ? 'selected' : ''}>Oscillate Y</option>
            <option value="3" ${moveAxis === 3 ? 'selected' : ''}>Oscillate Z</option>
          </select>
        </div>
        ${moveAxis > 0 ? `
          <div class="grid grid-cols-2 gap-1 text-[11px]">
            <label class="flex items-center gap-1">Amp<input id="st-prop-moveamp" type="number" min="0.5" max="128" step="0.5" value="${b.moveAmp ?? 6}" class="w-full rb-input-sm px-1 py-0.5 font-mono tabular-nums" /></label>
            <label class="flex items-center gap-1">Freq<input id="st-prop-movefreq" type="number" min="0.2" max="15" step="0.2" value="${b.moveFreq ?? 1.6}" class="w-full rb-input-sm px-1 py-0.5 font-mono tabular-nums" /></label>
          </div>
        ` : ''}
      </div>
      ${!isAnchored ? `
        <div class="pt-1 border-t border-[#d8e0eb] grid grid-cols-3 gap-1 text-rb-sm">
          <label class="flex flex-col font-bold text-[#354354]">Density<input id="st-phys-dens" type="number" min="0.1" max="50" step="0.5" value="${b.density ?? 1}" class="rb-input-sm px-1 py-0.5 font-mono font-normal tabular-nums" /></label>
          <label class="flex flex-col font-bold text-[#354354]">Friction<input id="st-phys-fric" type="number" min="0.05" max="2" step="0.05" value="${b.friction ?? 0.5}" class="rb-input-sm px-1 py-0.5 font-mono font-normal tabular-nums" /></label>
          <label class="flex flex-col font-bold text-[#354354]">Bounce<input id="st-phys-rest" type="number" min="0" max="0.95" step="0.05" value="${b.restitution ?? 0.1}" class="rb-input-sm px-1 py-0.5 font-mono font-normal tabular-nums" /></label>
        </div>
      ` : ''}
      ${selCount >= 2 ? `
        <div class="pt-1 border-t border-[#d8e0eb] space-y-1">
          <div class="text-rb-sm font-bold text-[#354354]">Align &amp; Space</div>
          <div class="grid grid-cols-3 gap-1">
            <button data-align="minY" type="button" class="rbx-btn-grey py-0.5 rounded text-rb-sm" title="Align Bottoms">Floor</button>
            <button data-align="centerX" type="button" class="rbx-btn-grey py-0.5 rounded text-rb-sm" title="Align Center X">Ctr X</button>
            <button data-align="centerZ" type="button" class="rbx-btn-grey py-0.5 rounded text-rb-sm" title="Align Center Z">Ctr Z</button>
            <button data-dist="x" type="button" class="rbx-btn-grey py-0.5 rounded text-rb-sm" title="Distribute along X (3+)">Spc X</button>
            <button data-dist="z" type="button" class="rbx-btn-grey py-0.5 rounded text-rb-sm" title="Distribute along Z (3+)">Spc Z</button>
          </div>
          <div class="grid grid-cols-3 gap-1 pt-0.5">
            <button id="st-joint-weld" type="button" class="rbx-btn-blue py-1 rounded text-[11px] font-bold">Weld (${selCount})</button>
            <button id="st-joint-motor" type="button" class="rbx-btn-grey py-1 rounded text-[11px] font-bold">Motor</button>
            <button id="st-joint-hinge" type="button" class="rbx-btn-grey py-1 rounded text-[11px] font-bold">Hinge</button>
            <button id="st-joint-spring" type="button" class="rbx-btn-grey py-1 rounded text-[11px] font-bold">Spring</button>
            <button id="st-joint-rope" type="button" class="rbx-btn-grey py-1 rounded text-[11px] font-bold">Rope</button>
          </div>
          ${studio.joints.length > 0 ? `<button id="st-joint-clear" type="button" class="rbx-btn-grey w-full py-0.5 rounded text-rb-sm text-[#b91c1c]">Remove Joints on Selection</button>` : ''}
        </div>
      ` : ''}
      ${(() => {
        const connected = studio.joints
          .map((j, jIdx) => ({ j, jIdx }))
          .filter(({ j }) => studio.selectedIndices.has(j.brickA) || studio.selectedIndices.has(j.brickB));
        if (connected.length === 0) return '';
        return `
          <div class="pt-1 border-t border-[#d8e0eb] space-y-1">
            <div class="text-rb-sm font-bold text-[#354354]">Constraints (${connected.length})</div>
            <div class="space-y-1 max-h-32 overflow-y-auto">
              ${connected.map(({ j, jIdx }) => {
                const otherIdx = studio.selectedIndices.has(j.brickA) ? j.brickB : j.brickA;
                const other = studio.bricks[otherIdx];
                const otherLabel = other?.tag ? other.tag : `#${otherIdx}`;
                const role = j.driveRole || 'none';
                const showRole = j.type === 'hinge' || j.type === 'motor';
                return `<div class="flex items-center justify-between gap-1 bg-[#f4f7fb] border border-[#cbd5e1] rounded px-1.5 py-0.5 text-[11px]">
                  <span class="truncate font-semibold text-[#16202c]" title="${esc(j.type)} ↔ ${esc(otherLabel)}">${esc(j.type)} → ${esc(otherLabel)}</span>
                  <span class="flex items-center gap-1 shrink-0">
                    ${showRole ? `<select data-joint-role="${jIdx}" class="rb-input-sm px-1 py-0 text-[11px]" title="Drive Role">
                      <option value="none" ${role === 'none' ? 'selected' : ''}>None</option>
                      <option value="drive" ${role === 'drive' ? 'selected' : ''}>Drive</option>
                      <option value="steer" ${role === 'steer' ? 'selected' : ''}>Steer</option>
                      <option value="drive_steer" ${role === 'drive_steer' ? 'selected' : ''}>Drive+Steer</option>
                    </select>` : ''}
                    <button data-joint-rm="${jIdx}" type="button" class="text-[#b91c1c] font-bold px-1 hover:bg-[#fee2e2] rounded cursor-pointer" title="Remove constraint" aria-label="Remove constraint">×</button>
                  </span>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      })()}
      <div class="text-[11px] text-rb-text-3">Tip: Shift+Click 2+ parts to Align or Joint · ${studio.joints.length} joint${studio.joints.length === 1 ? '' : 's'}</div>
    `;
    inspectorEl.querySelector('#st-act-copy')?.addEventListener('click', () => {
      const n = studio.copySelected();
      cb.onToast(`Copied ${n} part(s).`);
      updateInspector();
    });
    inspectorEl.querySelector('#st-act-paste')?.addEventListener('click', () => {
      const n = studio.pasteClipboard();
      cb.onToast(`Pasted ${n} part(s).`);
    });
    inspectorEl.querySelector('#st-act-samecol')?.addEventListener('click', () => {
      const n = studio.selectByColor(b.colorIdx);
      cb.onToast(`Selected ${n} part(s) with color #${b.colorIdx}.`);
    });
    inspectorEl.querySelector('#st-act-sametag')?.addEventListener('click', () => {
      const n = studio.selectByTag(b.tag || '');
      cb.onToast(`Selected ${n} part(s) tagged "${b.tag}".`);
    });
    inspectorEl.querySelector('#st-act-mirrorx')?.addEventListener('click', () => studio.mirrorSelected('x'));
    inspectorEl.querySelector('#st-act-mirrorz')?.addEventListener('click', () => studio.mirrorSelected('z'));
    inspectorEl.querySelector('#st-act-drop')?.addEventListener('click', () => studio.dropSelectedToGround());
    inspectorEl.querySelector('#st-prop-mat')?.addEventListener('change', (e) => {
      studio.setSelectedMaterial(Number((e.target as HTMLSelectElement).value) || 0);
    });
    inspectorEl.querySelector('#st-prop-anchored')?.addEventListener('change', (e) => {
      studio.setSelectedAnchored((e.target as HTMLInputElement).checked);
      updateInspector();
    });
    inspectorEl.querySelector('#st-prop-water')?.addEventListener('change', (e) => {
      studio.setSelectedWater((e.target as HTMLInputElement).checked);
      updateInspector();
    });
    inspectorEl.querySelector('#st-prop-seat')?.addEventListener('change', (e) => {
      studio.setSelectedSeat((e.target as HTMLInputElement).checked);
      updateInspector();
    });
    inspectorEl.querySelector('#st-prop-truss')?.addEventListener('change', (e) => {
      studio.setSelectedTruss((e.target as HTMLInputElement).checked);
      updateInspector();
    });
    const readTeamSpawn = () => {
      const on = !!(inspectorEl.querySelector('#st-prop-teamspawn') as HTMLInputElement | null)?.checked;
      const tidEl = inspectorEl.querySelector('#st-prop-teamid') as HTMLSelectElement | null;
      const defaultTid = studio.teams.length > 0 ? studio.teams[0].id : 0;
      const tid = tidEl ? (Number(tidEl.value) || 0) : (b.param ?? defaultTid);
      studio.setSelectedTeamSpawn(on, tid);
      updateInspector();
    };
    inspectorEl.querySelector('#st-prop-teamspawn')?.addEventListener('change', readTeamSpawn);
    inspectorEl.querySelector('#st-prop-teamid')?.addEventListener('change', readTeamSpawn);
    inspectorEl.querySelector('#st-prop-shape')?.addEventListener('change', (e) => {
      studio.setSelectedShape(Number((e.target as HTMLSelectElement).value) || 0);
      updateInspector();
    });
    inspectorEl.querySelectorAll<HTMLInputElement>('input[data-sflag]').forEach((inp) => {
      inp.addEventListener('change', () => {
        studio.setSelectedFlag(Number(inp.dataset.sflag), inp.checked);
      });
    });
    const readMotion = () => {
      const ax = Number((inspectorEl.querySelector('#st-prop-moveaxis') as HTMLSelectElement | null)?.value) || 0;
      const amp = Number((inspectorEl.querySelector('#st-prop-moveamp') as HTMLInputElement | null)?.value) || 6;
      const freq = Number((inspectorEl.querySelector('#st-prop-movefreq') as HTMLInputElement | null)?.value) || 1.6;
      studio.setSelectedMotion(ax, amp, freq);
    };
    inspectorEl.querySelector('#st-prop-moveaxis')?.addEventListener('change', readMotion);
    inspectorEl.querySelector('#st-prop-moveamp')?.addEventListener('change', readMotion);
    inspectorEl.querySelector('#st-prop-movefreq')?.addEventListener('change', readMotion);
    inspectorEl.querySelector('#st-phys-dens')?.addEventListener('change', (e) => {
      studio.setSelectedPhysics({ density: Number((e.target as HTMLInputElement).value) });
    });
    inspectorEl.querySelector('#st-phys-fric')?.addEventListener('change', (e) => {
      studio.setSelectedPhysics({ friction: Number((e.target as HTMLInputElement).value) });
    });
    inspectorEl.querySelector('#st-phys-rest')?.addEventListener('change', (e) => {
      studio.setSelectedPhysics({ restitution: Number((e.target as HTMLInputElement).value) });
    });
    inspectorEl.querySelectorAll<HTMLButtonElement>('[data-align]').forEach((btn) => {
      btn.addEventListener('click', () => {
        studio.alignSelected(btn.dataset.align as Parameters<RoadblocksStudioEngine['alignSelected']>[0]);
      });
    });
    inspectorEl.querySelectorAll<HTMLButtonElement>('[data-dist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = studio.distributeSelected(btn.dataset.dist as 'x' | 'z');
        if (n === 0) cb.onToast('Select 3+ spaced parts to distribute.');
      });
    });
    inspectorEl.querySelector('#st-joint-weld')?.addEventListener('click', () => {
      const n = studio.addJointBetweenSelected('weld', 250);
      cb.onToast(`Created ${n} breakable Weld joint${n === 1 ? '' : 's'}!`);
      updateInspector();
    });
    inspectorEl.querySelector('#st-joint-motor')?.addEventListener('click', () => {
      const n = studio.addJointBetweenSelected('motor', 22);
      cb.onToast(`Created ${n} Motor joint${n === 1 ? '' : 's'}!`);
      updateInspector();
    });
    inspectorEl.querySelector('#st-joint-hinge')?.addEventListener('click', () => {
      const n = studio.addJointBetweenSelected('hinge', 6);
      cb.onToast(`Created ${n} motorized Hinge joint${n === 1 ? '' : 's'}!`);
      updateInspector();
    });
    inspectorEl.querySelector('#st-joint-spring')?.addEventListener('click', () => {
      const n = studio.addJointBetweenSelected('spring', 120);
      cb.onToast(`Created ${n} Spring joint${n === 1 ? '' : 's'}!`);
      updateInspector();
    });
    inspectorEl.querySelector('#st-joint-rope')?.addEventListener('click', () => {
      const n = studio.addJointBetweenSelected('rope', 0);
      cb.onToast(`Created ${n} Rope joint${n === 1 ? '' : 's'}!`);
      updateInspector();
    });
    inspectorEl.querySelector('#st-joint-clear')?.addEventListener('click', () => {
      const n = studio.removeJointsForSelected();
      cb.onToast(`Removed ${n} joint${n === 1 ? '' : 's'}.`);
      updateInspector();
    });
    inspectorEl.querySelectorAll<HTMLSelectElement>('[data-joint-role]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const jIdx = Number(sel.dataset.jointRole);
        const role = sel.value as NonNullable<JointDef['driveRole']>;
        studio.updateJointAt(jIdx, { driveRole: role });
      });
    });
    inspectorEl.querySelectorAll<HTMLButtonElement>('[data-joint-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jIdx = Number(btn.dataset.jointRm);
        if (studio.removeJointAt(jIdx)) {
          cb.onToast('Removed constraint.');
          updateInspector();
        }
      });
    });
    inspectorEl.querySelector('#st-prop-tag')?.addEventListener('change', (e) => {
      studio.setSelectedTag((e.target as HTMLInputElement).value);
      blockEditor?.render();
    });
    inspectorEl.querySelector('#st-prop-prompt')?.addEventListener('change', (e) => {
      studio.setSelectedPrompt((e.target as HTMLInputElement).value);
    });
    const readNpc = () => {
      const val = (id: string) => Number((inspectorEl.querySelector(id) as HTMLInputElement | HTMLSelectElement | null)?.value) || 0;
      studio.setSelectedParam(encodeNpcParam(val('#st-npc-mode'), val('#st-npc-hp'), val('#st-npc-dmg'), val('#st-npc-speed')));
    };
    for (const id of ['#st-npc-mode', '#st-npc-hp', '#st-npc-dmg', '#st-npc-speed']) {
      inspectorEl.querySelector(id)?.addEventListener('change', readNpc);
    }
    const readClickDetector = () => {
      const en = !!(inspectorEl.querySelector('#st-prop-click') as HTMLInputElement | null)?.checked;
      const dist = Number((inspectorEl.querySelector('#st-prop-clickdist') as HTMLInputElement | null)?.value) || 32;
      studio.setSelectedClickable(en, dist);
    };
    inspectorEl.querySelector('#st-prop-click')?.addEventListener('change', readClickDetector);
    inspectorEl.querySelector('#st-prop-clickdist')?.addEventListener('change', readClickDetector);
    inspectorEl.querySelector('#st-prop-solid')?.addEventListener('change', (e) => {
      studio.setSelectedSolid((e.target as HTMLInputElement).checked);
    });
    inspectorEl.querySelector('#st-prop-alpha')?.addEventListener('change', (e) => {
      studio.setSelectedAlpha(Number((e.target as HTMLInputElement).value));
    });
    inspectorEl.querySelectorAll<HTMLInputElement>('input[data-field]').forEach((inp) => {
      inp.addEventListener('change', () => {
        studio.setSelectedField(inp.dataset.field as 'x' | 'y' | 'z' | 'sx' | 'sy' | 'sz', Number(inp.value));
      });
    });
  };

  const studio = new RoadblocksStudioEngine(
    canvas,
    existingPlace?.bricks || [],
    updateInspector,
    existingPlace?.scripts || []
  );
  if (typeof existingPlace?.killPlaneY === 'number') studio.killPlaneY = existingPlace.killPlaneY;
  if (Array.isArray(existingPlace?.joints)) studio.joints = existingPlace.joints.map((j) => ({ ...j }));
  if (Array.isArray(existingPlace?.teams)) {
    studio.teams = existingPlace.teams.map((t) => {
      const sw = BRICK_PALETTE[t.colorIdx] || BRICK_PALETTE[0];
      return { ...t, hex: sanitizeHexColor(t.hex, sw.hex) };
    });
  }
  studio.setSkybox(existingPlace?.skybox || 'classic');
  container.querySelector('#st-skybox')?.addEventListener('change', (e) => {
    studio.setSkybox((e.target as HTMLSelectElement).value as SkyboxPresetName);
  });

  const teamsListEl = container.querySelector('#st-teams-list') as HTMLElement | null;
  const teamsCountEl = container.querySelector('#st-teams-count') as HTMLElement | null;
  const renderTeamsList = () => {
    if (!teamsListEl) return;
    if (teamsCountEl) teamsCountEl.textContent = `${studio.teams.length} / 16`;
    if (studio.teams.length === 0) {
      teamsListEl.innerHTML = `<div class="text-rb-text-3">No teams yet. Add teams to enable team balancing, team spawns, and grouped leaderboards.</div>`;
      return;
    }
    teamsListEl.innerHTML = studio.teams.map((t) => {
      const sw = BRICK_PALETTE[t.colorIdx] || BRICK_PALETTE[0];
      const hex = sanitizeHexColor(t.hex, sanitizeHexColor(sw.hex));
      return `<div class="flex items-center justify-between gap-1.5 bg-[#f4f7fb] border border-[#cbd5e1] rounded px-1.5 py-0.5">
        <span class="flex items-center gap-1.5 min-w-0">
          <span class="w-3 h-3 rounded-xs border border-black/30 shrink-0" style="background:${hex}"></span>
          <span class="font-bold text-[#16202c] truncate">${esc(t.name)}</span>
          <span class="text-[11px] text-rb-text-3">#${t.id}${t.autoAssign === false ? ' · manual' : ''}</span>
        </span>
        <button data-rm-team="${t.id}" type="button" class="text-[11px] font-bold text-[#b91c1c] hover:underline cursor-pointer shrink-0">Remove</button>
      </div>`;
    }).join('');
    teamsListEl.querySelectorAll<HTMLButtonElement>('[data-rm-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = Number(btn.dataset.rmTeam);
        studio.teams = studio.teams.filter((x) => x.id !== tid);
        renderTeamsList();
        updateInspector();
      });
    });
  };
  container.querySelector('#st-team-add')?.addEventListener('click', () => {
    if (studio.teams.length >= 16) {
      cb.onToast('Maximum 16 teams per Place.');
      return;
    }
    const nameIn = container.querySelector('#st-team-name') as HTMLInputElement | null;
    const colSel = container.querySelector('#st-team-color') as HTMLSelectElement | null;
    const autoIn = container.querySelector('#st-team-auto') as HTMLInputElement | null;
    const usedIds = new Set(studio.teams.map((t) => t.id));
    let nextId = 0;
    while (usedIds.has(nextId) && nextId < 16) nextId++;
    if (nextId >= 16) return;
    const colorIdx = Math.max(0, Math.min(23, Number(colSel?.value) || 0));
    const sw = BRICK_PALETTE[colorIdx] || BRICK_PALETTE[0];
    const teamName = (nameIn?.value || '').trim().slice(0, 24) || `${sw.name} Team`;
    studio.teams.push({
      id: nextId,
      name: teamName,
      colorIdx,
      hex: sw.hex,
      autoAssign: autoIn ? autoIn.checked : true,
    });
    if (nameIn) nameIn.value = '';
    renderTeamsList();
    updateInspector();
  });
  renderTeamsList();

  let activePartCat = 'all';
  const partSearchEl = container.querySelector('#st-part-search') as HTMLInputElement | null;
  const filterPartPalette = () => {
    const q = (partSearchEl?.value || '').trim().toLowerCase();
    container.querySelectorAll<HTMLButtonElement>('[data-spart]').forEach((btn) => {
      const cat = btn.dataset.spartCat || 'basic';
      const lbl = btn.dataset.spartLabel || '';
      const catOk = activePartCat === 'all' || cat === activePartCat;
      const qOk = !q || lbl.includes(q);
      btn.classList.toggle('hidden', !(catOk && qOk));
    });
  };
  container.querySelectorAll<HTMLButtonElement>('[data-pcat]').forEach((tab) => {
    tab.addEventListener('click', () => {
      activePartCat = tab.dataset.pcat || 'all';
      container.querySelectorAll<HTMLButtonElement>('[data-pcat]').forEach((x) => {
        const active = x.dataset.pcat === activePartCat;
        x.classList.toggle('is-active', active);
        x.setAttribute('aria-selected', String(active));
      });
      filterPartPalette();
    });
  });
  partSearchEl?.addEventListener('input', filterPartPalette);

  updateInspector();

  blockEditor = new VisualBlockEditor(blocksHost, {
    getScripts: () => studio.scripts,
    setScripts: (next) => {
      studio.scripts = next;
      updateInspector();
      markDirtyRef?.();
    },
    getBrickTags: () => studio.getNamedTags(),
    onTemplateApplied: (id) => {
      // Starter HUD only fills an empty place; never clobbers a GUI the creator already drew.
      if (id === 'tpl_rpg_hud' && guiEditor.getElements().length === 0) {
        guiEditor.setElements(RPG_HUD_GUI);
        customGuiList = guiEditor.getElements();
        markDirtyRef?.();
      }
    },
    onToast: cb.onToast,
  });

  const sfxEditor = new CustomSfxEditor(
    sfxHost,
    customSfxList,
    (next) => {
      customSfxList = next;
      markDirtyRef?.();
    },
    cb.onToast
  );

  const toolEditor = new CustomToolEditor(
    toolsHost,
    customToolsList,
    (next) => {
      customToolsList = next;
      markDirtyRef?.();
    },
    cb.onToast,
    () => sfxEditor.getAssets()
  );

  const guiEditor = new GuiEditor(
    guiHost,
    customGuiList,
    (next) => {
      customGuiList = next;
      markDirtyRef?.();
    },
    cb.onToast
  );

  const animEditor = new AnimationEditor(
    animsHost,
    customAnimationsList,
    (next) => {
      customAnimationsList = next;
      markDirtyRef?.();
    },
    cb.onToast
  );

  const setViewMode = (mode: '3d' | 'scripts' | 'tools' | 'sfx' | 'split' | 'gui' | 'anims') => {
    if (mode !== 'anims') animEditor.stopPlayback();
    viewMode = mode;
    studio.setViewportActive(viewMode === '3d' || viewMode === 'split');
    const show3dRibbon = viewMode === '3d' || viewMode === 'split';
    blockEditor?.setCompactMode(viewMode === 'split');
    container.querySelectorAll<HTMLElement>('.aero-group[data-cap="History"], .aero-group[data-cap="Tools"], .aero-group[data-cap="Selection"], .aero-group[data-cap="World"]').forEach((grp) => {
      grp.classList.toggle('hidden', !show3dRibbon);
      grp.setAttribute('aria-hidden', String(!show3dRibbon));
    });
    paneGui.classList.add('hidden');
    paneAnims.classList.add('hidden');
    container.querySelectorAll<HTMLButtonElement>('[data-vmode]').forEach((b) => {
      const active = b.dataset.vmode === viewMode;
      b.setAttribute('aria-selected', String(active));
      b.className = `px-2.5 py-1 font-bold cursor-pointer ${b.dataset.vmode !== '3d' ? 'border-l border-[#aeb7c4]' : ''} ${
        active ? 'bg-rb-blue text-white' : 'bg-white text-[#243040]'
      }`;
    });
    if (viewMode === '3d') {
      leftPane.classList.remove('hidden');
      pane3d.classList.remove('hidden');
      pane3d.className = 'lg:col-span-7 rbx-panel overflow-hidden flex flex-col';
      rightPane.classList.remove('hidden');
      paneScripts.classList.add('hidden');
      paneTools.classList.add('hidden');
      paneSfx.classList.add('hidden');
    } else if (viewMode === 'scripts') {
      leftPane.classList.add('hidden');
      pane3d.classList.add('hidden');
      rightPane.classList.add('hidden');
      paneTools.classList.add('hidden');
      paneSfx.classList.add('hidden');
      paneScripts.classList.remove('hidden');
      paneScripts.className = 'lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto';
      blockEditor?.render();
    } else if (viewMode === 'tools') {
      leftPane.classList.add('hidden');
      pane3d.classList.add('hidden');
      rightPane.classList.add('hidden');
      paneScripts.classList.add('hidden');
      paneSfx.classList.add('hidden');
      paneTools.classList.remove('hidden');
      paneTools.className = 'lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto';
      toolEditor.render();
    } else if (viewMode === 'sfx') {
      leftPane.classList.add('hidden');
      pane3d.classList.add('hidden');
      rightPane.classList.add('hidden');
      paneScripts.classList.add('hidden');
      paneTools.classList.add('hidden');
      paneSfx.classList.remove('hidden');
      paneSfx.className = 'lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto';
    } else if (viewMode === 'gui') {
      leftPane.classList.add('hidden');
      pane3d.classList.add('hidden');
      rightPane.classList.add('hidden');
      paneScripts.classList.add('hidden');
      paneTools.classList.add('hidden');
      paneSfx.classList.add('hidden');
      paneGui.classList.remove('hidden');
      paneGui.className = 'lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto';
      guiEditor.render();
    } else if (viewMode === 'anims') {
      leftPane.classList.add('hidden');
      pane3d.classList.add('hidden');
      rightPane.classList.add('hidden');
      paneScripts.classList.add('hidden');
      paneTools.classList.add('hidden');
      paneSfx.classList.add('hidden');
      paneAnims.classList.remove('hidden');
      paneAnims.className = 'lg:col-span-12 rbx-panel overflow-hidden lg:overflow-y-auto';
      animEditor.render();
    } else {
      leftPane.classList.add('hidden');
      rightPane.classList.add('hidden');
      paneTools.classList.add('hidden');
      paneSfx.classList.add('hidden');
      pane3d.classList.remove('hidden');
      pane3d.className = 'lg:col-span-6 rbx-panel overflow-hidden flex flex-col';
      paneScripts.classList.remove('hidden');
      paneScripts.className = 'lg:col-span-6 rbx-panel overflow-hidden lg:overflow-y-auto';
      blockEditor?.render();
    }
    window.dispatchEvent(new Event('resize'));
  };

  container.querySelectorAll<HTMLButtonElement>('[data-vmode]').forEach((b) => {
    b.addEventListener('click', () => setViewMode(b.dataset.vmode as '3d' | 'scripts' | 'tools' | 'sfx' | 'split' | 'gui' | 'anims'));
  });

  const narrowSplitMql = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 1279px)') : null;
  const syncNarrowSplit = () => {
    if (viewMode === 'split' && (narrowSplitMql ? narrowSplitMql.matches : window.innerWidth < 1280)) {
      setViewMode('3d');
    }
  };
  narrowSplitMql?.addEventListener?.('change', syncNarrowSplit);
  window.addEventListener('resize', syncNarrowSplit);

  const readConfig = () => {
    title = (container.querySelector('#st-title') as HTMLInputElement).value.trim() || 'Untitled Place';
    description = (container.querySelector('#st-desc') as HTMLTextAreaElement).value.trim();
    genre = (container.querySelector('#st-genre') as HTMLSelectElement).value as PublishedPlaceRecord['genre'];
    maxPlayers = Math.min(8, Math.max(2, Number((container.querySelector('#st-maxp') as HTMLInputElement).value) || 8));
    const kp = Number((container.querySelector('#st-killplane') as HTMLInputElement | null)?.value);
    if (Number.isFinite(kp)) studio.killPlaneY = Math.max(-256, Math.min(256, kp));
    persistentWorld = (container.querySelector('#st-persistent-world') as HTMLInputElement | null)?.checked ?? persistentWorld;
    const uncopyEl = container.querySelector('#st-uncopylocked') as HTMLInputElement | null;
    if (uncopyEl) copyLocked = !uncopyEl.checked;
    tools = Array.from(container.querySelectorAll<HTMLInputElement>('input[data-sttool]:checked'))
      .map((el) => Number(el.dataset.sttool))
      .slice(0, 3);
  };

  const getDraftPlace = (): PublishedPlaceRecord => {
    readConfig();
    if (!thumbDataUrl) {
      thumbDataUrl = studio.captureThumbnail().dataUrl;
    }
    return {
      id: savedPlaceId || 'draft-studio',
      creatorId: platformApi.isOfflineMode() ? 'offline-local' : (platformApi.currentUser?.id || 'offline-local'),
      creatorName: platformApi.getActiveUsername(),
      title,
      description,
      genre,
      maxPlayers,
      tools,
      bricks: studio.bricks.map((b) => ({ ...b })),
      brickCount: studio.bricks.length,
      scripts: JSON.parse(JSON.stringify(studio.scripts)),
      customSfx: sfxEditor.getAssets(),
      customTools: toolEditor.getTools(),
      customGui: guiEditor.getElements(),
      customAnimations: customAnimationsList.length ? customAnimationsList : animEditor.getAnimations(),
      joints: studio.joints.map((j) => ({ ...j })),
      teams: studio.teams.map((t) => ({ ...t })),
      killPlaneY: studio.killPlaneY,
      skybox: studio.skybox,
      persistentWorld,
      copyLocked,
      thumbCamera: studio.thumbCamera,
      thumbDataUrl,
      visits: existingPlace?.visits || 0,
      likes: existingPlace?.likes || 0,
      dislikes: existingPlace?.dislikes || 0,
      favorites: existingPlace?.favorites || 0,
      createdAt: existingPlace?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
  };

  container.querySelectorAll<HTMLButtonElement>('[data-stool]').forEach((b) => {
    b.addEventListener('click', () => {
      studio.tool = b.dataset.stool as StudioTool;
      syncToolUi();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-spart]').forEach((b) => {
    b.addEventListener('click', () => {
      studio.partKind = b.dataset.spart as StudioPartKind;
      studio.tool = 'place';
      syncToolUi();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-scol]').forEach((b) => {
    b.addEventListener('click', () => {
      const cid = Number(b.dataset.scol);
      studio.paintSelected(cid);
      container.querySelectorAll<HTMLButtonElement>('[data-scol]').forEach((x) => {
        x.className = `h-6 rounded-xs border cursor-pointer ${Number(x.dataset.scol) === cid ? 'border-2 border-black ring-1 ring-[#196ec7]' : 'border-black/30'}`;
      });
    });
  });

  container.querySelector('#st-focus')?.addEventListener('click', () => studio.focusSelected());
  container.querySelector('#st-rot')?.addEventListener('click', () => studio.rotateSelected());
  container.querySelector('#st-mirror')?.addEventListener('click', () => studio.mirrorSelected('x'));
  container.querySelector('#st-drop')?.addEventListener('click', () => studio.dropSelectedToGround());
  container.querySelector('#st-cam-preset')?.addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement;
    if (sel.value) {
      studio.setCameraPreset(sel.value as 'iso' | 'top' | 'front' | 'side' | 'origin');
      sel.value = '';
    }
  });
  const execStudioCmd = (raw: string) => {
    const res = studio.runCommand(raw);
    cmdOutEl.innerHTML = `<span class="inline-flex items-center gap-1">${uiIcon(res.ok ? 'check' : 'close', 'w-3 h-3')}<span>${esc(res.message)}</span></span>`;
    cmdOutEl.className = `text-rb-sm font-mono truncate ${res.ok ? 'text-[#9fd4ff]' : 'text-[#fca5a5]'}`;
    cmdHistPos = studio.commandHistory.length;
    blockEditor?.render();
  };
  container.querySelector('#st-cmd-run')?.addEventListener('click', () => {
    execStudioCmd(cmdInputEl.value);
    cmdInputEl.value = '';
  });
  cmdInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      execStudioCmd(cmdInputEl.value);
      cmdInputEl.value = '';
    } else if (e.key === 'Escape') {
      cmdInputEl.blur();
    } else if (e.key === 'ArrowUp' && studio.commandHistory.length > 0) {
      e.preventDefault();
      cmdHistPos = Math.max(0, cmdHistPos - 1);
      cmdInputEl.value = studio.commandHistory[cmdHistPos] || '';
    } else if (e.key === 'ArrowDown' && studio.commandHistory.length > 0) {
      e.preventDefault();
      cmdHistPos = Math.min(studio.commandHistory.length, cmdHistPos + 1);
      cmdInputEl.value = studio.commandHistory[cmdHistPos] || '';
    }
  });
  container.querySelectorAll<HTMLButtonElement>('[data-qcmd]').forEach((btn) => {
    btn.addEventListener('click', () => execStudioCmd(btn.dataset.qcmd || ''));
  });
  const onGlobalCmdKey = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    const isTextInput =
      tag === 'TEXTAREA' ||
      target?.isContentEditable ||
      (tag === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range', 'color'].includes((target as HTMLInputElement).type));
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
      e.preventDefault();
      void savePlace(false);
      return;
    }
    const activeEl = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    const inScriptsPane =
      viewMode === 'split' &&
      ((!!target && paneScripts.contains(target)) || (!!activeEl && paneScripts.contains(activeEl)));
    const isUndoKey = (e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey && !isTextInput;
    const isRedoKey = (e.ctrlKey || e.metaKey) && ((e.code === 'KeyZ' && e.shiftKey) || e.code === 'KeyY') && !isTextInput;
    if (inScriptsPane && (isUndoKey || isRedoKey)) {
      if (isUndoKey) blockEditor?.undo();
      else (blockEditor as { redo?: () => boolean } | null)?.redo?.();
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (isUndoKey) {
      let handled = false;
      if (viewMode === 'scripts') handled = !!blockEditor?.undo();
      else if (viewMode === 'gui') handled = guiEditor.undo();
      else if (viewMode === 'sfx') handled = sfxEditor.undo();
      else if (viewMode === 'anims') handled = animEditor.undo();
      else if (viewMode === 'tools') handled = toolEditor.undo();
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
    if (isRedoKey) {
      if (viewMode === 'scripts' || viewMode === 'gui' || viewMode === 'sfx' || viewMode === 'anims' || viewMode === 'tools') {
        const subEditor =
          viewMode === 'scripts' ? blockEditor :
          viewMode === 'gui' ? guiEditor :
          viewMode === 'sfx' ? sfxEditor :
          viewMode === 'anims' ? animEditor :
          toolEditor;
        (subEditor as { redo?: () => boolean } | null)?.redo?.();
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') {
      e.preventDefault();
      if (pane3d.classList.contains('hidden')) {
        setViewMode('3d');
      }
      cmdInputEl.focus();
      cmdInputEl.select();
    } else if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && viewMode === '3d') {
      e.preventDefault();
      cmdInputEl.focus();
    }
  };
  window.addEventListener('keydown', onGlobalCmdKey, true);
  // File menu: close after picking an item (deferred so the Import label still opens the file picker) or on outside click
  const fileMenu = container.querySelector('#st-file-menu') as HTMLDetailsElement;
  fileMenu.querySelector('.aero-menu-list')?.addEventListener('click', () => setTimeout(() => { fileMenu.open = false; }, 0));
  const closeFileMenu = (e: PointerEvent) => { if (!fileMenu.contains(e.target as Node)) fileMenu.open = false; };
  document.addEventListener('pointerdown', closeFileMenu);

  container.querySelector('#st-export-json')?.addEventListener('click', () => {
    const draft = getDraftPlace();
    const payload = {
      format: 'roadblocks-place-v1',
      title: draft.title,
      description: draft.description,
      genre: draft.genre,
      maxPlayers: draft.maxPlayers,
      tools: draft.tools,
      killPlaneY: draft.killPlaneY,
      skybox: draft.skybox || 'classic',
      persistentWorld: !!draft.persistentWorld,
      teams: draft.teams || [],
      bricks: draft.bricks || [],
      scripts: draft.scripts || [],
      customSfx: draft.customSfx || [],
      customTools: draft.customTools || [],
      customGui: draft.customGui || [],
      customAnimations: draft.customAnimations || [],
      joints: draft.joints || [],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(draft.title || 'roadblocks-place').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    cb.onToast(`Exported "${draft.title}" (${(draft.bricks || []).length} bricks).`);
  });
  container.querySelector('#st-import-json')?.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (disposed) return;
      const parsed = JSON.parse(text);
      const rawBricks =
        parsed && Array.isArray(parsed.bricks) && parsed.bricks.length > 0
          ? parsed.bricks
          : (parsed?.packedBricks && Array.isArray(parsed.packedBricks.rows) && parsed.packedBricks.rows.length > 0
              ? unpackBricks(parsed.packedBricks)
              : null);
      if (!rawBricks || rawBricks.length === 0) {
        throw new Error('Invalid Place JSON: missing non-empty bricks or packedBricks.');
      }
      const slicedRaw = rawBricks.slice(0, MAX_STUDIO_BRICKS);
      const oldToNew = new Map<number, number>();
      const cleanBricks: ReturnType<typeof unpackBricks> = [];
      for (let i = 0; i < slicedRaw.length; i++) {
        const b = slicedRaw[i];
        if (
          !b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z) ||
          !Number.isFinite(b.sx) || !Number.isFinite(b.sy) || !Number.isFinite(b.sz) ||
          b.sx <= 0 || b.sy <= 0 || b.sz <= 0
        ) continue;
        oldToNew.set(i, cleanBricks.length);
        cleanBricks.push({
          x: Math.max(-512, Math.min(512, Number(b.x))),
          y: Math.max(-64, Math.min(512, Number(b.y))),
          z: Math.max(-512, Math.min(512, Number(b.z))),
          sx: Math.max(0.25, Math.min(256, Number(b.sx))),
          sy: Math.max(0.1, Math.min(256, Number(b.sy))),
          sz: Math.max(0.25, Math.min(256, Number(b.sz))),
          colorIdx: Math.max(0, Math.min(23, Math.floor(Number(b.colorIdx) || 0))),
          mat: Math.max(0, Math.min(MAT_MAX, Math.floor(Number(b.mat) || 0))),
          flags: Number.isFinite(Number(b.flags)) ? Math.max(0, Math.floor(Number(b.flags))) : 1,
          alpha: typeof b.alpha === 'number' && Number.isFinite(b.alpha) ? Math.max(0.1, Math.min(1, b.alpha)) : undefined,
          param: typeof b.param === 'number' && Number.isFinite(b.param) ? Math.floor(b.param) : undefined,
          shape: typeof b.shape === 'number' ? Math.max(0, Math.min(4, Math.floor(b.shape))) : 0,
          rotY: ((Math.floor(Number(b.rotY) || 0) % 4) + 4) & 3,
          anchored: b.anchored === false ? false : undefined,
          quat: Array.isArray(b.quat) && b.quat.length === 4 && b.quat.every((n: unknown) => typeof n === 'number' && Number.isFinite(n))
            ? [b.quat[0], b.quat[1], b.quat[2], b.quat[3]] as [number, number, number, number]
            : undefined,
          density: typeof b.density === 'number' && Number.isFinite(b.density) ? Math.max(0.1, b.density) : undefined,
          friction: typeof b.friction === 'number' && Number.isFinite(b.friction) ? Math.max(0.02, b.friction) : undefined,
          restitution: typeof b.restitution === 'number' && Number.isFinite(b.restitution) ? Math.max(0, Math.min(0.95, b.restitution)) : undefined,
          tag: typeof b.tag === 'string' && b.tag.trim() ? b.tag.trim().slice(0, 32) : undefined,
          prompt: typeof b.prompt === 'string' && b.prompt.trim() ? b.prompt.trim().slice(0, 48) : undefined,
          clickDist: typeof b.clickDist === 'number' && Number.isFinite(b.clickDist) ? Math.max(2, Math.min(256, b.clickDist)) : undefined,
          moveAxis: typeof b.moveAxis === 'number' ? Math.max(0, Math.min(3, Math.floor(b.moveAxis))) : undefined,
          moveAmp: typeof b.moveAmp === 'number' && Number.isFinite(b.moveAmp) ? b.moveAmp : undefined,
          moveFreq: typeof b.moveFreq === 'number' && Number.isFinite(b.moveFreq) ? b.moveFreq : undefined,
          movePhase: typeof b.movePhase === 'number' && Number.isFinite(b.movePhase) ? b.movePhase : undefined,
        });
      }
      if (cleanBricks.length === 0) throw new Error('No valid bricks found in JSON.');
      const remappedJoints: JointDef[] = [];
      if (Array.isArray(parsed.joints)) {
        for (const j of parsed.joints.slice(0, 256)) {
          if (!j || typeof j !== 'object') continue;
          const na = oldToNew.get(Number(j.brickA));
          const nb = oldToNew.get(Number(j.brickB));
          if (na !== undefined && nb !== undefined) {
            remappedJoints.push({ ...j, brickA: na, brickB: nb });
          }
        }
      }
      studio.replaceAllBricks(cleanBricks, remappedJoints);
      studio.scripts = Array.isArray(parsed.scripts)
        ? parsed.scripts.filter((sc: any) => sc && typeof sc.id === 'string' && typeof sc.name === 'string' && Array.isArray(sc.stacks)).slice(0, 24)
        : [];
      blockEditor?.clearUndo();
      if (Array.isArray(parsed.customSfx) && parsed.customSfx.length > 0) sfxEditor.setAssets(parsed.customSfx);
      else sfxEditor.setAssets([]);
      customSfxList = sfxEditor.getAssets();
      toolEditor.setTools(Array.isArray(parsed.customTools) ? parsed.customTools : []);
      customToolsList = toolEditor.getTools();
      guiEditor.setElements(Array.isArray(parsed.customGui) ? parsed.customGui : []);
      customGuiList = guiEditor.getElements();
      animEditor.setAnimations(Array.isArray(parsed.customAnimations) ? sanitizeAnimations(parsed.customAnimations) : []);
      customAnimationsList = animEditor.getAnimations();
      studio.teams = Array.isArray(parsed.teams)
        ? parsed.teams.slice(0, 16).map((t: any) => {
            const sw = BRICK_PALETTE[Number(t?.colorIdx)] || BRICK_PALETTE[0];
            return { ...t, hex: sanitizeHexColor(t?.hex, sw.hex) };
          })
        : [];
      renderTeamsList();
      if (typeof parsed.persistentWorld === 'boolean') {
        persistentWorld = parsed.persistentWorld;
        const pwIn = container.querySelector('#st-persistent-world') as HTMLInputElement | null;
        if (pwIn) pwIn.checked = persistentWorld;
      }
      const nextSky = typeof parsed.skybox === 'string' ? parsed.skybox : 'classic';
      studio.setSkybox(nextSky);
      const skySel = container.querySelector('#st-skybox') as HTMLSelectElement | null;
      if (skySel) skySel.value = studio.skybox;
      if (typeof parsed.killPlaneY === 'number' && Number.isFinite(parsed.killPlaneY)) {
        studio.killPlaneY = Math.max(-256, Math.min(256, parsed.killPlaneY));
        const kpIn = container.querySelector('#st-killplane') as HTMLInputElement | null;
        if (kpIn) kpIn.value = String(studio.killPlaneY);
      }
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        const titleInput = container.querySelector('#st-title') as HTMLInputElement | null;
        if (titleInput) titleInput.value = parsed.title.trim().slice(0, 48);
      }
      if (typeof parsed.description === 'string') {
        const descInput = container.querySelector('#st-desc') as HTMLTextAreaElement | null;
        if (descInput) descInput.value = parsed.description.trim().slice(0, 400);
      }
      if (typeof parsed.genre === 'string' && ['Social', 'Obby', 'Fighting', 'Destruction', 'Survival'].includes(parsed.genre)) {
        const genreSel = container.querySelector('#st-genre') as HTMLSelectElement | null;
        if (genreSel) genreSel.value = parsed.genre;
      }
      if (typeof parsed.maxPlayers === 'number' && Number.isFinite(parsed.maxPlayers)) {
        const maxpIn = container.querySelector('#st-maxp') as HTMLInputElement | null;
        if (maxpIn) maxpIn.value = String(Math.min(8, Math.max(2, Math.floor(parsed.maxPlayers))));
      }
      if (Array.isArray(parsed.tools)) {
        const toolSet = new Set(parsed.tools.slice(0, 6).map(Number));
        container.querySelectorAll<HTMLInputElement>('input[data-sttool]').forEach((el) => {
          el.checked = toolSet.has(Number(el.dataset.sttool));
        });
      }
      updateInspector();
      blockEditor?.render();
      cb.onToast(`Imported ${cleanBricks.length} bricks from JSON!`);
    } catch (err) {
      if (!disposed) cb.onToast((err as Error).message || 'Failed to import JSON.');
    } finally {
      if (!disposed && input.isConnected) input.value = '';
    }
  });
  container.querySelector('#st-dup')?.addEventListener('click', () => studio.duplicateSelected());
  container.querySelector('#st-undo')?.addEventListener('click', () => {
    if (getHistoryDepths().undo === 0) return;
    studio.undo();
    syncHistoryButtons();
    cb.onToast('Undid last 3D change.');
  });
  container.querySelector('#st-redo')?.addEventListener('click', () => {
    if (getHistoryDepths().redo === 0) return;
    studio.redo();
    syncHistoryButtons();
    cb.onToast('Redid 3D change.');
  });
  container.querySelector('#st-bf-run')?.addEventListener('click', () => {
    const nx = Number((container.querySelector('#st-bf-x') as HTMLInputElement).value) || 1;
    const ny = Number((container.querySelector('#st-bf-y') as HTMLInputElement).value) || 1;
    const nz = Number((container.querySelector('#st-bf-z') as HTMLInputElement).value) || 1;
    const n = studio.boxFillGrid(nx, ny, nz);
    cb.onToast(`Added ${n} bricks (${studio.bricks.length.toLocaleString()} / ${MAX_STUDIO_BRICKS.toLocaleString()}).`);
  });
  container.querySelector('#st-snap')?.addEventListener('change', (e) => {
    studio.snapGrid = Number((e.target as HTMLSelectElement).value) || 1;
    updateInspector();
  });
  container.querySelector('#st-keys-btn')?.addEventListener('click', () => {
    container.querySelector('#st-keys')?.classList.toggle('hidden');
  });
  container.querySelector('#st-tpl')?.addEventListener('change', async (e) => {
    const sel = e.target as HTMLSelectElement;
    const tpl = sel.value as StudioTemplate | '';
    if (!tpl) return;
    const label = sel.options[sel.selectedIndex]?.text || tpl;
    const ok = await rbConfirm(
      'Replace Scene with Template',
      `Load "${label}"? This replaces all current bricks in the scene (Ctrl+Z can undo).`,
      'Replace Scene',
      true
    );
    if (disposed) return;
    if (!ok) {
      sel.value = '';
      return;
    }
    studio.loadTemplate(tpl);
    const skySel = container.querySelector('#st-skybox') as HTMLSelectElement | null;
    if (skySel) skySel.value = studio.skybox;
    sel.value = '';
    cb.onToast(`Loaded "${label}" template.`);
  });
  container.querySelector('#st-thumb')?.addEventListener('click', () => {
    const cap = studio.captureThumbnail();
    thumbDataUrl = cap.dataUrl;
    const prev = container.querySelector('#st-thumb-preview') as HTMLElement;
    const img = container.querySelector('#st-thumb-img') as HTMLImageElement;
    prev.classList.remove('hidden');
    img.src = thumbDataUrl;
    markDirtyRef?.();
    cb.onToast('Thumbnail camera captured.');
  });
  container.querySelector('#st-test')?.addEventListener('click', () => {
    cb.onTestPlay(getDraftPlace());
  });
  const resetWorldBtn = container.querySelector<HTMLButtonElement>('#st-reset-world');
  resetWorldBtn?.addEventListener('click', async () => {
    if (!existingPlace || resetWorldBtn.disabled || disposed) return;
    resetWorldBtn.disabled = true;
    resetWorldBtn.setAttribute('aria-busy', 'true');
    try {
      const ok = await rbConfirm('Reset World', `Erase all saved world state for "${existingPlace.title}"? This action cannot be undone.`, 'Reset', true);
      if (!ok || disposed) return;
      await platformApi.resetPlaceWorld(existingPlace.id);
      if (disposed) return;
      cb.onToast('World reset successfully.');
    } catch (err) {
      if (!disposed) cb.onToast((err as Error).message);
    } finally {
      if (resetWorldBtn.isConnected) {
        resetWorldBtn.disabled = false;
        resetWorldBtn.removeAttribute('aria-busy');
      }
    }
  });
  const setDirty = (dirty: boolean) => {
    if (dirty) dirtyRevision += 1;
    isDirty = dirty;
    dirtyBadgeEl?.classList.toggle('hidden', !dirty);
  };

  const saveStayBtn = container.querySelector('#st-save-stay') as HTMLButtonElement | null;
  const publishBtn = container.querySelector('#st-publish') as HTMLButtonElement | null;
  const setSaveButtonsBusy = (busy: boolean) => {
    for (const btn of [saveStayBtn, publishBtn]) {
      if (!btn) continue;
      btn.disabled = busy;
      if (busy) btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
    }
  };

  const savePlace = async (openDetailAfter: boolean) => {
    if (isSaving) return;
    if (disposed) return;
    if (platformApi.isOnlineMode() && !platformApi.currentUser) {
      cb.onRequireAuth();
      return;
    }
    isSaving = true;
    setSaveButtonsBusy(true);
    const saveStartRev = dirtyRevision;
    const draft = getDraftPlace();
    try {
      const saved = await platformApi.publishPlace({
        id: savedPlaceId,
        title: draft.title,
        description: draft.description,
        genre: draft.genre,
        maxPlayers: draft.maxPlayers,
        tools: draft.tools,
        bricks: draft.bricks || [],
        scripts: draft.scripts,
        customSfx: draft.customSfx,
        customTools: draft.customTools,
        customGui: draft.customGui,
        customAnimations: draft.customAnimations,
        joints: draft.joints,
        teams: draft.teams,
        killPlaneY: draft.killPlaneY,
        skybox: draft.skybox,
        persistentWorld: draft.persistentWorld,
        copyLocked: draft.copyLocked,
        thumbCamera: draft.thumbCamera,
        thumbDataUrl: draft.thumbDataUrl,
      } as Parameters<typeof platformApi.publishPlace>[0]);
      savedPlaceId = saved.id;
      if (dirtyRevision === saveStartRev) {
        setDirty(false);
        clearAutosave();
      }
      if (disposed) return;
      if (openDetailAfter) {
        cb.onToast(isOffline ? `Saved "${saved.title}" locally in Offline Sandbox.` : `Published "${saved.title}" online.`);
        cb.onOpenPlaceDetail(saved.id);
      } else {
        cb.onToast(isOffline ? `Saved "${saved.title}" locally.` : `Saved "${saved.title}".`);
      }
    } catch (err) {
      if (!disposed) cb.onToast((err as Error).message);
    } finally {
      isSaving = false;
      if (!disposed) setSaveButtonsBusy(false);
    }
  };

  container.querySelector('#st-save-stay')?.addEventListener('click', () => { void savePlace(false); });
  container.querySelector('#st-publish')?.addEventListener('click', () => { void savePlace(true); });

  const clearAutosave = () => {
    if (autosaveTimer !== null) {
      window.clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
    try { localStorage.removeItem(autosaveKey); } catch { /* ignore */ }
  };

  const writeAutosaveNow = () => {
    try {
      readConfig();
      const payload = {
        savedAt: Date.now(),
        title,
        description,
        genre,
        maxPlayers,
        tools,
        killPlaneY: studio.killPlaneY,
        skybox: studio.skybox,
        persistentWorld,
        copyLocked,
        bricks: studio.bricks,
        scripts: studio.scripts,
        customSfx: sfxEditor.getAssets(),
        customTools: toolEditor.getTools(),
        customGui: guiEditor.getElements(),
        customAnimations: animEditor.getAnimations(),
        joints: studio.joints,
        teams: studio.teams,
      };
      localStorage.setItem(autosaveKey, JSON.stringify(payload));
      autosaveQuotaWarned = false;
    } catch {
      if (!autosaveQuotaWarned) {
        autosaveQuotaWarned = true;
        cb.onToast('Local autosave failed (storage quota full). Save or export JSON to avoid losing work.');
      }
    }
  };

  const markDirty = () => {
    setDirty(true);
    if (autosaveTimer !== null) window.clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(() => {
      autosaveTimer = null;
      if (isDirty) writeAutosaveNow();
    }, 2000);
  };

  markDirtyRef = markDirty;
  lastMutationSig = computeMutationSig();
  studioReady = true;

  ['#st-title', '#st-desc', '#st-genre', '#st-maxp', '#st-killplane', '#st-skybox', '#st-persistent-world', '#st-uncopylocked'].forEach((sel) => {
    container.querySelector(sel)?.addEventListener('change', markDirty);
  });
  container.querySelectorAll<HTMLInputElement>('input[data-sttool]').forEach((el) => {
    el.addEventListener('change', markDirty);
  });
  container.querySelector('#st-explorer-search')?.addEventListener('input', (e) => {
    explorerQuery = (e.target as HTMLInputElement).value;
    updateTagExplorer();
  });

  // Check for existing autosave draft and show recovery banner
  try {
    const rawSaved = localStorage.getItem(autosaveKey);
    if (rawSaved) {
      const parsed = JSON.parse(rawSaved);
      if (parsed && Array.isArray(parsed.bricks) && parsed.bricks.length > 0) {
        const banner = container.querySelector('#st-autosave-banner') as HTMLElement | null;
        const msgEl = container.querySelector('#st-autosave-msg') as HTMLElement | null;
        if (banner && msgEl) {
          const when = parsed.savedAt ? new Date(parsed.savedAt).toLocaleTimeString() : 'earlier';
          msgEl.textContent = `Unsaved local draft found (${parsed.bricks.length} bricks, saved ${when}).`;
          banner.classList.remove('hidden');
          container.querySelector('#st-autosave-restore')?.addEventListener('click', () => {
            studio.replaceAllBricks(parsed.bricks, Array.isArray(parsed.joints) ? parsed.joints : []);
            if (Array.isArray(parsed.scripts)) studio.scripts = parsed.scripts;
            blockEditor?.clearUndo();
            if (Array.isArray(parsed.customSfx)) {
              sfxEditor.setAssets(parsed.customSfx);
              customSfxList = sfxEditor.getAssets();
            }
            if (Array.isArray(parsed.customTools)) {
              toolEditor.setTools(parsed.customTools);
              customToolsList = toolEditor.getTools();
            }
            if (Array.isArray(parsed.customGui)) {
              guiEditor.setElements(parsed.customGui);
              customGuiList = guiEditor.getElements();
            }
            if (Array.isArray(parsed.customAnimations)) {
              animEditor.setAnimations(sanitizeAnimations(parsed.customAnimations));
              customAnimationsList = animEditor.getAnimations();
            }
            if (Array.isArray(parsed.teams)) studio.teams = parsed.teams;
            if (typeof parsed.killPlaneY === 'number') studio.killPlaneY = parsed.killPlaneY;
            if (parsed.skybox && parsed.skybox in SKYBOX_PRESETS) {
              studio.setSkybox(parsed.skybox as SkyboxPresetName);
              const skySel = container.querySelector('#st-skybox') as HTMLSelectElement | null;
              if (skySel) skySel.value = parsed.skybox;
            }
            if (typeof parsed.title === 'string') {
              const el = container.querySelector('#st-title') as HTMLInputElement | null;
              if (el) el.value = parsed.title;
            }
            if (typeof parsed.description === 'string') {
              const el = container.querySelector('#st-desc') as HTMLTextAreaElement | null;
              if (el) el.value = parsed.description;
            }
            if (typeof parsed.genre === 'string') {
              const el = container.querySelector('#st-genre') as HTMLSelectElement | null;
              if (el) el.value = parsed.genre;
            }
            if (typeof parsed.maxPlayers === 'number') {
              const el = container.querySelector('#st-maxp') as HTMLInputElement | null;
              if (el) el.value = String(parsed.maxPlayers);
            }
            if (typeof parsed.killPlaneY === 'number') {
              const el = container.querySelector('#st-killplane') as HTMLInputElement | null;
              if (el) el.value = String(parsed.killPlaneY);
            }
            if (Array.isArray(parsed.tools)) {
              const tSet = new Set(parsed.tools.map(Number));
              container.querySelectorAll<HTMLInputElement>('input[data-sttool]').forEach((el) => {
                el.checked = tSet.has(Number(el.dataset.sttool));
              });
            }
            if (typeof parsed.persistentWorld === 'boolean') {
              persistentWorld = parsed.persistentWorld;
              const el = container.querySelector('#st-persistent-world') as HTMLInputElement | null;
              if (el) el.checked = persistentWorld;
            }
            if (typeof parsed.copyLocked === 'boolean') {
              copyLocked = parsed.copyLocked;
              const el = container.querySelector('#st-uncopylocked') as HTMLInputElement | null;
              if (el) el.checked = !copyLocked;
            }
            renderTeamsList();
            updateInspector();
            blockEditor?.render();
            banner.classList.add('hidden');
            setDirty(true);
            cb.onToast(`Restored autosaved draft (${parsed.bricks.length} bricks).`);
          });
          container.querySelector('#st-autosave-discard')?.addEventListener('click', () => {
            clearAutosave();
            banner.classList.add('hidden');
            cb.onToast('Discarded local autosave draft.');
          });
        }
      }
    }
  } catch { /* ignore invalid autosave */ }

  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!isDirty) return;
    writeAutosaveNow();
    e.preventDefault();
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  return {
    studio,
    dispose: () => {
      disposed = true;
      if (autosaveTimer !== null || isDirty) {
        writeAutosaveNow();
      }
      if (autosaveTimer !== null) {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = null;
      }
      narrowSplitMql?.removeEventListener?.('change', syncNarrowSplit);
      window.removeEventListener('resize', syncNarrowSplit);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('pointerdown', closeFileMenu);
      window.removeEventListener('keydown', onGlobalCmdKey, true);
      blockEditor.dispose();
      toolEditor.dispose();
      guiEditor.destroy();
      animEditor.dispose();
      sfxEditor.dispose();
      studio.dispose();
    },
    hasUnsavedChanges: () => isDirty,
    getDraftPlace,
    setViewMode,
  };
}

export function mountTShirtMakerView(
  container: HTMLElement,
  cb: StudioHostCallbacks
): { dispose: () => void; setPixels: (px: number[]) => void } {
  const N = TS * TS;
  const CELL = 512 / TS;
  const pixels = new Array<number>(N).fill(0);
  for (let i = 4; i < 28; i++) {
    for (const k of [4, 5, 26, 27]) {
      pixels[k * TS + i] = 4;
      pixels[i * TS + k] = 4;
    }
  }
  for (let r = 9; r < 23; r++) {
    for (let c = 9; c < 23; c++) {
      if (Math.abs(r - c) <= 1 || Math.abs(r + c - 31) <= 1) pixels[r * TS + c] = 1;
    }
  }

  type Tool = 'pencil' | 'eraser' | 'fill' | 'picker';
  const TOOLS: { id: Tool; label: string; key: string }[] = [
    { id: 'pencil', label: 'Pencil', key: 'B' },
    { id: 'eraser', label: 'Eraser', key: 'E' },
    { id: 'fill', label: 'Fill', key: 'G' },
    { id: 'picker', label: 'Picker', key: 'I' },
  ];
  let tool: Tool = 'pencil';
  let activeColor = 4;
  let mirror = false;
  let showGrid = true;
  let painting = false;
  let strokeColor = 0;
  let hoverCell = -1;
  const undoStack: number[][] = [];
  const redoStack: number[][] = [];
  const isOffline = platformApi.isOfflineMode();
  const checker = 'repeating-conic-gradient(#cbd5e1 0 25%,#fff 0 50%) 0 0/10px 10px';
  const btn = 'rbx-btn-grey px-2.5 py-1 rounded text-xs font-bold disabled:opacity-40';

  container.innerHTML = `
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <section class="lg:col-span-7 rbx-panel p-4 space-y-3 self-start">
        <div>
          <h1 class="text-lg font-bold text-[#16202c]">32×32 T-Shirt Designer</h1>
          <p class="text-xs text-rb-text-3">Paint pixel art that covers the whole chest and ${isOffline ? 'save it to your Offline Sandbox wardrobe.' : 'publish it to the Roadblocks Catalog (70% Tix creator share).'}</p>
        </div>

        <div class="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Drawing tools">
          ${TOOLS.map((t) => `<button data-tool="${t.id}" type="button" title="${t.label} (${t.key})" aria-pressed="${t.id === tool}" class="${btn}">${t.label}</button>`).join('')}
          <span class="w-px h-5 bg-[#aeb7c4]"></span>
          <button id="tm-mirror" type="button" title="Mirror left/right (M)" aria-pressed="false" class="${btn}">Mirror</button>
          <button id="tm-gridt" type="button" title="Show grid lines" aria-pressed="true" class="${btn}">Grid</button>
          <span class="w-px h-5 bg-[#aeb7c4]"></span>
          <button id="tm-undo" type="button" title="Undo (Ctrl+Z)" class="${btn}" disabled>Undo</button>
          <button id="tm-redo" type="button" title="Redo (Ctrl+Y)" class="${btn}" disabled>Redo</button>
        </div>

        <div class="flex flex-col sm:flex-row gap-4 items-start">
          <canvas id="tm-grid" width="512" height="512" class="w-full max-w-[384px] aspect-square touch-none border-2 border-rb-blue-dark bg-white cursor-crosshair shrink-0" style="image-rendering:pixelated" aria-label="32 by 32 paint canvas. Right-click erases."></canvas>
          <div class="space-y-2.5 flex-1">
            <div class="flex items-center gap-2 text-xs">
              <span id="tm-swatch" class="inline-block w-5 h-5 rounded-xs border border-black/40"></span>
              <span id="tm-colname" class="font-bold text-[#16202c]"></span>
            </div>
            <div class="grid grid-cols-5 gap-1.5">
              <button data-tcol="0" type="button" aria-label="Transparent" title="Transparent" class="h-8 rounded-xs border border-black/25 cursor-pointer" style="background:${checker}"></button>
              ${BRICK_PALETTE.map((sw) => `
                <button data-tcol="${sw.id + 1}" type="button" aria-label="${esc(sw.name)}" title="${esc(sw.name)}" style="background:${sw.hex}"
                  class="h-8 rounded-xs border border-black/25 cursor-pointer"></button>
              `).join('')}
            </div>
            <div class="text-xs font-bold text-[#16202c] pt-1">Transform</div>
            <div class="flex flex-wrap gap-1.5">
              <button data-tx="fliph" type="button" class="${btn}" title="Flip horizontally">Flip ↔</button>
              <button data-tx="flipv" type="button" class="${btn}" title="Flip vertically">Flip ↕</button>
              <button data-tx="left" type="button" class="${btn}" title="Shift left" aria-label="Shift left">←</button>
              <button data-tx="up" type="button" class="${btn}" title="Shift up" aria-label="Shift up">↑</button>
              <button data-tx="down" type="button" class="${btn}" title="Shift down" aria-label="Shift down">↓</button>
              <button data-tx="right" type="button" class="${btn}" title="Shift right" aria-label="Shift right">→</button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <button id="tm-import" type="button" class="${btn}" title="Shrink any picture to 32×32 using the brick palette">Import Image…</button>
              <button id="tm-clear" type="button" class="${btn}">Clear</button>
              <input id="tm-file" type="file" accept="image/*" class="hidden" />
            </div>
            <p class="text-rb-sm text-rb-text-3">Right-click erases. Keys: B E G I switch tools, M mirror, Ctrl+Z / Ctrl+Y.</p>
          </div>
        </div>
      </section>

      <section class="lg:col-span-5 rbx-panel p-4 space-y-3 text-xs">
        <div class="font-bold text-sm text-[#16202c]">Live 3D R6 Preview & Publish</div>
        <div class="w-full aspect-square max-w-[260px] mx-auto rounded border border-[#aeb7c4] overflow-hidden bg-[#7eb8ee]">
          <canvas id="tm-3d" class="block w-full h-full"></canvas>
        </div>
        <div id="tm-3d-fallback-note" class="hidden text-center text-rb-sm text-rb-text-3">WebGL2 unavailable — showing 2D preview</div>
        <div>
          <label for="tm-name" class="block font-bold text-[#243040] mb-1">T-Shirt Name</label>
          <input id="tm-name" type="text" maxlength="36" value="${esc(`${platformApi.getActiveUsername()}'s Pixel Tee`)}" class="w-full rb-input px-2.5 py-1.5" />
        </div>
        <div>
          <label for="tm-price" class="block font-bold text-[#243040] mb-1">Price in Tix (0–100 Tix)</label>
          <input id="tm-price" type="number" min="0" max="100" step="1" value="20" class="w-full rb-input px-2.5 py-1.5 tabular-nums" />
        </div>
        <button id="tm-publish" type="button" class="rbx-btn-play w-full py-2.5 rounded text-sm">${isOffline ? 'Save Local T-Shirt' : 'Publish to Catalog'}</button>
      </section>
    </div>
  `;

  const $ = <T extends HTMLElement>(sel: string) => container.querySelector(sel) as T;
  const grid = $<HTMLCanvasElement>('#tm-grid');
  const gctx = grid.getContext('2d')!;
  const avCanvas = $<HTMLCanvasElement>('#tm-3d');
  const fileInput = $<HTMLInputElement>('#tm-file');
  const previewAv = { ...platformApi.getActiveAvatar(), tshirt: 0 };
  const fallbackNote = container.querySelector<HTMLElement>('#tm-3d-fallback-note');
  let vp: AvatarViewport | null = null;
  const draw2dFallback = () => {
    if (avCanvas.width !== 256 || avCanvas.height !== 256) {
      avCanvas.width = 256;
      avCanvas.height = 256;
    }
    const pctx = avCanvas.getContext('2d');
    if (!pctx) return;
    pctx.fillStyle = '#7eb8ee';
    pctx.fillRect(0, 0, 256, 256);
    const torsoHex = BRICK_PALETTE[previewAv.torso]?.hex || '#196ec7';
    pctx.fillStyle = torsoHex;
    pctx.fillRect(32, 24, 192, 208);
    pctx.strokeStyle = 'rgba(0,0,0,0.28)';
    pctx.lineWidth = 2;
    pctx.strokeRect(33, 25, 190, 206);
    const cell = 160 / TS;
    const ox = 48;
    const oy = 48;
    for (let i = 0; i < N; i++) {
      const v = pixels[i];
      if (v <= 0) continue;
      pctx.fillStyle = BRICK_PALETTE[v - 1].hex;
      pctx.fillRect(ox + (i % TS) * cell, oy + Math.floor(i / TS) * cell, Math.ceil(cell), Math.ceil(cell));
    }
  };
  try {
    vp = new AvatarViewport(avCanvas, previewAv, pixels);
  } catch {
    vp = null;
    fallbackNote?.classList.remove('hidden');
    draw2dFallback();
  }

  const mirrorOf = (i: number) => i - (i % TS) + (TS - 1 - (i % TS));
  const redrawGrid = (syncPreview = true) => {
    for (let i = 0; i < N; i++) {
      const r = Math.floor(i / TS);
      const c = i % TS;
      const v = pixels[i];
      // checkerboard shows transparency
      gctx.fillStyle = v > 0 ? BRICK_PALETTE[v - 1].hex : (r + c) % 2 ? '#e2e8f0' : '#f8fafc';
      gctx.fillRect(c * CELL, r * CELL, CELL, CELL);
      if (showGrid) {
        gctx.strokeStyle = 'rgba(0,0,0,0.10)';
        gctx.strokeRect(c * CELL + 0.5, r * CELL + 0.5, CELL - 1, CELL - 1);
      }
    }
    if (showGrid) {
      gctx.strokeStyle = 'rgba(19,74,138,0.35)';
      gctx.beginPath();
      gctx.moveTo(256, 0); gctx.lineTo(256, 512);
      gctx.moveTo(0, 256); gctx.lineTo(512, 256);
      gctx.stroke();
    }
    if (hoverCell >= 0) {
      gctx.lineWidth = 2;
      gctx.strokeStyle = '#196ec7';
      for (const i of mirror ? [hoverCell, mirrorOf(hoverCell)] : [hoverCell]) {
        gctx.strokeRect((i % TS) * CELL + 1, Math.floor(i / TS) * CELL + 1, CELL - 2, CELL - 2);
      }
      gctx.lineWidth = 1;
    }
    if (syncPreview) {
      if (vp) vp.setAvatar(previewAv, pixels);
      else draw2dFallback();
    }
  };

  const syncUi = () => {
    container.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    $('#tm-mirror').setAttribute('aria-pressed', String(mirror));
    $('#tm-gridt').setAttribute('aria-pressed', String(showGrid));
    $<HTMLButtonElement>('#tm-undo').disabled = undoStack.length === 0;
    $<HTMLButtonElement>('#tm-redo').disabled = redoStack.length === 0;
    container.querySelectorAll<HTMLButtonElement>('[data-tcol]').forEach((x) => {
      const on = Number(x.dataset.tcol) === activeColor;
      x.classList.toggle('ring-2', on);
      x.classList.toggle('ring-[#196ec7]', on);
      x.classList.toggle('border-black', on);
      x.setAttribute('aria-pressed', String(on));
    });
    const sw = activeColor > 0 ? BRICK_PALETTE[activeColor - 1] : null;
    $('#tm-swatch').style.background = sw ? sw.hex : checker;
    $('#tm-colname').textContent = sw ? sw.name : 'Transparent';
  };

  // pixels is mutated in place: AvatarViewport keeps a reference to it
  const replacePixels = (next: number[]) => {
    pixels.splice(0, N, ...next);
    redrawGrid();
    syncUi();
  };
  const pushUndo = () => {
    undoStack.push([...pixels]);
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
  };
  const commit = (next: number[]) => {
    pushUndo();
    replacePixels(next);
  };
  const undo = () => {
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push([...pixels]);
    replacePixels(prev);
  };
  const redo = () => {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push([...pixels]);
    replacePixels(next);
  };

  const cellAt = (e: PointerEvent) => {
    const rect = grid.getBoundingClientRect();
    const c = Math.floor(((e.clientX - rect.left) / rect.width) * TS);
    const r = Math.floor(((e.clientY - rect.top) / rect.height) * TS);
    return c >= 0 && c < TS && r >= 0 && r < TS ? r * TS + c : -1;
  };
  const setCell = (i: number, v: number) => {
    const targets = mirror ? [i, mirrorOf(i)] : [i];
    let changed = false;
    for (const t of targets) {
      if (pixels[t] !== v) { pixels[t] = v; changed = true; }
    }
    return changed;
  };

  const onPointerDown = (e: PointerEvent) => {
    const i = cellAt(e);
    if (i < 0) return;
    const erase = e.button === 2 || tool === 'eraser';
    if (tool === 'picker' && !erase) {
      activeColor = pixels[i];
      tool = activeColor > 0 ? 'pencil' : 'eraser';
      syncUi();
      return;
    }
    if (tool === 'fill' && !erase) {
      const next = [...pixels];
      const a = floodFill(next, i, activeColor);
      const b = mirror && floodFill(next, mirrorOf(i), activeColor);
      if (a || b) commit(next);
      return;
    }
    pushUndo();
    syncUi();
    painting = true;
    strokeColor = erase ? 0 : activeColor;
    try {
      grid.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer
    }
    if (setCell(i, strokeColor)) redrawGrid();
  };
  const onPointerMove = (e: PointerEvent) => {
    const i = cellAt(e);
    const hoverChanged = i !== hoverCell;
    hoverCell = i;
    if (painting && i >= 0 && setCell(i, strokeColor)) redrawGrid();
    else if (hoverChanged) redrawGrid(false);
  };
  const onPointerUp = () => {
    painting = false;
  };
  const onPointerLeave = () => {
    hoverCell = -1;
    redrawGrid(false);
  };
  const onContextMenu = (e: Event) => e.preventDefault();
  grid.addEventListener('pointerdown', onPointerDown);
  grid.addEventListener('pointermove', onPointerMove);
  grid.addEventListener('pointerleave', onPointerLeave);
  grid.addEventListener('pointerup', onPointerUp);
  grid.addEventListener('pointercancel', onPointerUp);
  grid.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  const toolKeys: Record<string, Tool> = { b: 'pencil', e: 'eraser', g: 'fill', i: 'picker' };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const k = e.key.toLowerCase();
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) redo();
      else undo();
    } else if (plain && toolKeys[k]) {
      tool = toolKeys[k];
      syncUi();
    } else if (plain && k === 'm') {
      mirror = !mirror;
      syncUi();
      redrawGrid(false);
    }
  };
  window.addEventListener('keydown', onKey);

  container.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => {
    b.addEventListener('click', () => {
      tool = b.dataset.tool as Tool;
      syncUi();
    });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-tcol]').forEach((b) => {
    b.addEventListener('click', () => {
      activeColor = Number(b.dataset.tcol);
      if (activeColor === 0) tool = 'eraser';
      else if (tool === 'eraser' || tool === 'picker') tool = 'pencil';
      syncUi();
    });
  });
  $('#tm-mirror').addEventListener('click', () => {
    mirror = !mirror;
    syncUi();
  });
  $('#tm-gridt').addEventListener('click', () => {
    showGrid = !showGrid;
    syncUi();
    redrawGrid(false);
  });
  $('#tm-undo').addEventListener('click', undo);
  $('#tm-redo').addEventListener('click', redo);
  const transforms: Record<string, (px: number[]) => number[]> = {
    fliph: flipH,
    flipv: flipV,
    left: (px) => shift(px, -1, 0),
    right: (px) => shift(px, 1, 0),
    up: (px) => shift(px, 0, -1),
    down: (px) => shift(px, 0, 1),
  };
  container.querySelectorAll<HTMLButtonElement>('[data-tx]').forEach((b) => {
    b.addEventListener('click', () => commit(transforms[b.dataset.tx!](pixels)));
  });
  $('#tm-clear').addEventListener('click', () => commit(new Array<number>(N).fill(0)));
  $('#tm-import').addEventListener('click', () => fileInput.click());
  let disposed = false;
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file || disposed) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (disposed) return;
      const off = document.createElement('canvas');
      off.width = TS;
      off.height = TS;
      const octx = off.getContext('2d')!;
      octx.imageSmoothingQuality = 'high';
      // contain-fit so non-square pictures keep their aspect ratio
      const s = Math.min(TS / img.width, TS / img.height);
      const w = img.width * s;
      const h = img.height * s;
      octx.drawImage(img, (TS - w) / 2, (TS - h) / 2, w, h);
      commit(quantizeRGBA(octx.getImageData(0, 0, TS, TS).data));
      cb.onToast('Image imported. Touch it up with the Pencil.');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (disposed) return;
      cb.onToast('Could not read that image.');
    };
    img.src = url;
  });

  let publishing = false;
  const publishBtn = $<HTMLButtonElement>('#tm-publish');
  publishBtn.addEventListener('click', async () => {
    if (publishing || publishBtn.disabled) return;
    if (platformApi.isOnlineMode() && !platformApi.currentUser) {
      cb.onRequireAuth();
      return;
    }
    const name = $<HTMLInputElement>('#tm-name').value.trim() || 'Custom Pixel Tee';
    const price = Math.max(0, Math.min(100, Math.floor(Number($<HTMLInputElement>('#tm-price').value) || 0)));
    publishing = true;
    publishBtn.disabled = true;
    publishBtn.setAttribute('aria-busy', 'true');
    try {
      const item = await platformApi.publishCustomTShirt(name, 'Custom 32×32 pixel-art T-Shirt.', price, [...pixels]);
      if (disposed) return;
      cb.onToast(`Saved "${item.name}"!`);
      cb.onOpenCatalogItem(`custom-tshirt:${item.id}`);
    } catch (err) {
      if (!disposed) cb.onToast((err as Error).message);
    } finally {
      publishing = false;
      if (!disposed && publishBtn.isConnected) {
        publishBtn.disabled = false;
        publishBtn.removeAttribute('aria-busy');
      }
    }
  });

  redrawGrid();
  syncUi();

  return {
    dispose: () => {
      disposed = true;
      grid.removeEventListener('pointerdown', onPointerDown);
      grid.removeEventListener('pointermove', onPointerMove);
      grid.removeEventListener('pointerleave', onPointerLeave);
      grid.removeEventListener('pointerup', onPointerUp);
      grid.removeEventListener('pointercancel', onPointerUp);
      grid.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKey);
      vp?.dispose();
      vp = null;
    },
    setPixels: (px: number[]) => {
      // legacy 16×16 shirts are upscaled 2×
      const src = shirtRes(px.length) === 16 ? 16 : TS;
      for (let i = 0; i < N; i++) pixels[i] = px[Math.floor(Math.floor(i / TS) * src / TS) * src + Math.floor((i % TS) * src / TS)] || 0;
      redrawGrid();
    },
  };
}
