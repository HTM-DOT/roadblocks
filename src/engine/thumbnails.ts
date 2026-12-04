// Procedural Offscreen 3D Thumbnail, R6 Portrait, and Classic Badge Icon Generator.
// Reuses a single offscreen WebGL2 renderer (zero context leaks!) with real maps.ts geometry,
// RenderBatches, and custom R6 avatars. Caches results in memory + localStorage.

import { WebGL2FallbackRenderer } from './rendererWebGL2';
import { RenderBatches, HAT_TOP } from './instanceBuilder';
import { ATMOSPHERE_PRESETS, resolveAtmospherePresetName } from './atmosphere';
import {
  WorldState,
  MODE_HUB,
  MAT_STUDDED,
  MAT_SMOOTH,
  BF_SOLID,
} from './physics';
import { loadCustomPlace } from './maps';
import { unpackBricks, type BlockScriptDoc, type PackedPlaceBricks, type SerializedBrick } from '../../server/types';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply, mat4Invert } from './math';
import {
  type AvatarConfig,
  CLASSIC_AVATAR_PRESETS,
  avatarKey,
} from './avatar';
import { PLACE_BY_ID, type PlaceId, type BadgeDef } from '../platform/places';
import { OFFICIAL_PLACE_JSON_BY_ID, getOfficialPlaceRecord } from '../platform/officialPlaces';
import { buildCorridorRound } from '../platform/obbyCorridor';
import { BRICK_COLOR } from './colors';

const THUMB_VERSION = 'v5';
const THUMB_W = 640;
const THUMB_H = 360;
const PORTRAIT_SIZE = 224;
const IDLE_DISPOSE_MS = 30_000;

// Lazily allocated offscreen rendering resources (auto-disposed after idle!)
let offCanvas: HTMLCanvasElement | null = null;
let offRenderer: WebGL2FallbackRenderer | null = null;
let scratchWorld: WorldState | null = null;
let scratchBatches: RenderBatches | null = null;
let idleDisposeTimer: ReturnType<typeof setTimeout> | null = null;

function getScratchWorld(): WorldState {
  if (!scratchWorld) scratchWorld = new WorldState();
  return scratchWorld;
}

function getScratchBatches(): RenderBatches {
  if (!scratchBatches) scratchBatches = new RenderBatches();
  return scratchBatches;
}

function clearIdleDisposeTimer(): void {
  if (idleDisposeTimer !== null) {
    clearTimeout(idleDisposeTimer);
    idleDisposeTimer = null;
  }
}

function scheduleIdleDispose(): void {
  clearIdleDisposeTimer();
  const timer = setTimeout(() => {
    idleDisposeTimer = null;
    disposeThumbnailRenderer();
  }, IDLE_DISPOSE_MS);
  const maybeNodeTimer = timer as unknown as { unref?: () => void } | null;
  if (maybeNodeTimer && typeof maybeNodeTimer.unref === 'function') {
    maybeNodeTimer.unref();
  }
  idleDisposeTimer = timer;
}

const projMat = new Float32Array(16);
const viewMat = new Float32Array(16);
const viewProjMat = new Float32Array(16);
const invViewProjMat = new Float32Array(16);
const lightViewMat = new Float32Array(16);
const lightProjMat = new Float32Array(16);
const lightViewProjMat = new Float32Array(16);

const memThumbCache = new Map<string, string>();
const memPortraitCache = new Map<string, string>();
const memBadgeCache = new Map<string, string>();
let lastThumbGenMs = 0;

export function getLastThumbGenMs(): number {
  return lastThumbGenMs;
}

function ensureOffscreenRenderer(w: number, h: number): WebGL2FallbackRenderer | null {
  if (!offCanvas) {
    offCanvas = document.createElement('canvas');
    offCanvas.width = w;
    offCanvas.height = h;
    offRenderer = WebGL2FallbackRenderer.create(offCanvas, true);
  }
  if (!offRenderer || !offCanvas) return null;
  if (offCanvas.width !== w || offCanvas.height !== h) {
    offCanvas.width = w;
    offCanvas.height = h;
    offRenderer.resize(w, h);
  }
  return offRenderer;
}

function renderSceneToDataUrl(
  w: number,
  h: number,
  eye: readonly [number, number, number],
  target: readonly [number, number, number],
  fovDeg = 55,
  simTime = 1.5
): string {
  clearIdleDisposeTimer();
  const renderer = ensureOffscreenRenderer(w, h);
  if (!renderer || !offCanvas) return '';

  mat4Perspective(projMat, (fovDeg * Math.PI) / 180, w / h, 0.3, 480.0, renderer.zeroToOneDepth);
  mat4LookAt(viewMat, eye[0], eye[1], eye[2], target[0], target[1], target[2], 0, 1, 0);
  mat4Multiply(viewProjMat, projMat, viewMat);
  mat4Invert(invViewProjMat, viewProjMat);

  const world = getScratchWorld();
  const batches = getScratchBatches();
  const atmosphere = ATMOSPHERE_PRESETS[resolveAtmospherePresetName(world)];
  const sd = atmosphere.sunDir;
  const upX = Math.abs(sd[1]) > 0.96 ? 1 : 0;
  const upY = Math.abs(sd[1]) > 0.96 ? 0 : 1;
  mat4LookAt(
    lightViewMat,
    target[0] + sd[0] * 100,
    4 + sd[1] * 100,
    target[2] + sd[2] * 100,
    target[0],
    4,
    target[2],
    upX,
    upY,
    0
  );
  mat4Ortho(lightProjMat, -64, 64, -64, 64, 4, 200, renderer.zeroToOneDepth);
  mat4Multiply(lightViewProjMat, lightProjMat, lightViewMat);

  batches.buildFromWorld(
    world,
    -1,
    viewProjMat,
    eye[0],
    eye[1],
    eye[2],
    lightViewProjMat,
    renderer.zeroToOneDepth
  );
  renderer.render(
    viewProjMat,
    invViewProjMat,
    lightViewProjMat,
    eye[0], eye[1], eye[2],
    simTime,
    batches,
    atmosphere
  );

  try {
    return offCanvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return '';
  } finally {
    scheduleIdleDispose();
  }
}

function extractInitialAtmosphere(scripts?: readonly BlockScriptDoc[]): string {
  if (!scripts) return '';
  for (let i = 0; i < scripts.length; i++) {
    const doc = scripts[i];
    if (!doc || doc.enabled === false || !doc.stacks) continue;
    for (let s = 0; s < doc.stacks.length; s++) {
      const stack = doc.stacks[s];
      if (!stack || stack.length === 0 || stack[0]?.op !== 'ev_game_start') continue;
      for (let b = 1; b < stack.length; b++) {
        if (stack[b]?.op === 'w_atmosphere') {
          const preset = String(stack[b].fields?.preset ?? '');
          if (preset && preset !== 'auto' && preset in ATMOSPHERE_PRESETS) return preset;
        }
      }
    }
  }
  return '';
}

function placeShowcaseAvatar(
  slot: number,
  x: number, y: number, z: number,
  yaw: number,
  presetIdx: number,
  toolSlot = 1,
  jumping = false
): void {
  const world = getScratchWorld();
  world.pConnected[slot] = 1;
  world.pAlive[slot] = 1;
  world.pPosX[slot] = x;
  world.pPosY[slot] = y;
  world.pPosZ[slot] = z;
  world.pYaw[slot] = yaw;
  world.pGrounded[slot] = jumping ? 0 : 1;
  world.pClimbing[slot] = 0;
  world.pSquashY[slot] = 1;
  world.pHitFlash[slot] = 0;
  world.pToolSlot[slot] = toolSlot;
  world.pAnimPhase[slot] = slot * 1.4;
  world.pVelX[slot] = jumping ? 5 : 4;
  world.pVelZ[slot] = 3;
  world.pSwingTimer[slot] = slot % 2 === 0 ? 0.14 : 0;
  world.setPlayerAvatar(slot, CLASSIC_AVATAR_PRESETS[presetIdx % CLASSIC_AVATAR_PRESETS.length].config);
}

function stagePlaceScene(placeId: PlaceId): void {
  const world = getScratchWorld();
  world.pConnected.fill(0);
  world.pAlive.fill(0);
  const rec = getOfficialPlaceRecord(placeId);
  if (rec) {
    loadCustomPlace(
      world,
      rec.corridor ? buildCorridorRound(unpackBricks(rec.packedBricks), 0) : unpackBricks(rec.packedBricks),
      rec.tools,
      rec.killPlaneY ?? -28,
      rec.joints,
      rec.customTools
    );
    const initAtmos = extractInitialAtmosphere(rec.scripts);
    if (initAtmos) world.atmospherePreset = initAtmos;
  }
  world.pConnected.fill(0);
  world.pAlive.fill(0);
  world.simTime = 2.4;

  // Place up to 3 showcase avatars at the official place's real spawn pads
  const spawnCount = Math.min(3, world.spawnCount);
  for (let i = 0; i < spawnCount; i++) {
    placeShowcaseAvatar(
      i,
      world.spawnX[i],
      world.spawnY[i] - 0.8,
      world.spawnZ[i],
      i * 1.1 + 0.4,
      i,
      world.customTools && world.customTools.length > 0 ? 1 : 0,
      false
    );
  }
}

export function getCachedPlaceThumb(placeId: PlaceId, poseIdx = 0): string | null {
  const key = `roadblocks_thumb_${THUMB_VERSION}_${placeId}_${poseIdx}`;
  const mem = memThumbCache.get(key);
  if (mem) return mem;
  try {
    const ls = localStorage.getItem(key);
    if (ls && ls.startsWith('data:image/')) {
      memThumbCache.set(key, ls);
      return ls;
    }
  } catch { /* ignore */ }
  return null;
}

export async function renderPlaceThumbnails(placeId: PlaceId, force = false): Promise<string[]> {
  const place = PLACE_BY_ID[placeId];
  const urls: string[] = [];
  let needRender = force;
  for (let i = 0; i < 3; i++) {
    const cached = force ? null : getCachedPlaceThumb(placeId, i);
    if (!cached) {
      needRender = true;
      break;
    }
    urls.push(cached);
  }
  if (!needRender && urls.length === 3) return urls;

  const t0 = performance.now();
  stagePlaceScene(placeId);
  const out: string[] = [];
  const poses = OFFICIAL_PLACE_JSON_BY_ID[placeId]?.cameraPoses || place.cameraPoses;
  for (let i = 0; i < 3; i++) {
    const pose = poses[i] || place.cameraPoses[i];
    const dataUrl = renderSceneToDataUrl(THUMB_W, THUMB_H, pose.eye, pose.target, 56, 2.4 + i * 0.5);
    const key = `roadblocks_thumb_${THUMB_VERSION}_${placeId}_${i}`;
    if (dataUrl) {
      memThumbCache.set(key, dataUrl);
      try { localStorage.setItem(key, dataUrl); } catch { /* ignore quota */ }
    }
    out.push(dataUrl);
  }
  lastThumbGenMs = +(performance.now() - t0).toFixed(1);
  return out;
}

export async function renderPlaceHeroThumbnail(placeId: PlaceId): Promise<string> {
  const cached = getCachedPlaceThumb(placeId, 0);
  if (cached) return cached;
  const all = await renderPlaceThumbnails(placeId);
  return all[0] || '';
}

/**
 * Renders a crisp 3D R6 Avatar Bust or Full-Body Portrait using the real engine.
 */
export function renderAvatarPortrait(cfg: AvatarConfig, mode: 'bust' | 'full' = 'bust', customPixels?: number[] | null): string {
  const cKey = customPixels ? customPixels.join(',') : '';
  const key = `${mode}:${avatarKey(cfg, cKey)}`;
  const cached = memPortraitCache.get(key);
  if (cached) return cached;

  const world = getScratchWorld();
  world.resetPools();
  world.pConnected.fill(0);
  world.pAlive.fill(0);
  world.mode = MODE_HUB;
  world.simTime = 1.0;

  // Studio pedestal beneath avatar
  world.addBrick(0, -0.5, 0, 10, 1.0, 10, BRICK_COLOR.LIGHT_STONE_GREY[0], BRICK_COLOR.LIGHT_STONE_GREY[1], BRICK_COLOR.LIGHT_STONE_GREY[2], MAT_STUDDED, BF_SOLID);
  world.addBrick(0, -0.1, 0, 4.6, 0.35, 4.6, BRICK_COLOR.MED_STONE_GREY[0], BRICK_COLOR.MED_STONE_GREY[1], BRICK_COLOR.MED_STONE_GREY[2], MAT_SMOOTH, BF_SOLID);

  world.pConnected[0] = 1;
  world.pAlive[0] = 1;
  world.pPosX[0] = 0;
  world.pPosY[0] = 0.08;
  world.pPosZ[0] = 0;
  world.pYaw[0] = 0.28;
  world.pGrounded[0] = 1;
  world.pClimbing[0] = 0;
  world.pSquashY[0] = 1;
  world.pHitFlash[0] = 0;
  world.pToolSlot[0] = 0;
  world.pVelX[0] = 0;
  world.pVelZ[0] = 0;
  world.pAnimPhase[0] = 0;
  world.setPlayerAvatar(0, cfg);
  world.setPlayerCustomTShirt(0, customPixels || null);

  // Base framing fits accessories up to ~roomTop (head-local y); taller ones (wizard spire, wings) pull the
  // camera back and up just enough that nothing is cropped.
  const bust = mode === 'bust';
  const roomTop = bust ? 1.45 : 1.15;
  const halfH = bust ? 1.6 : 3.0;
  // capped so a future very tall hat can't shrink the face in every headshot on the site
  const extra = Math.min(0.8, Math.max(0, (HAT_TOP[cfg.hat] ?? 0) - roomTop));
  const k = 1 + (extra * 0.5) / halfH;
  const target: [number, number, number] = bust ? [0, 4.72 + extra * 0.5, 0] : [0, 2.75 + extra * 0.5, 0];
  const base: readonly [number, number, number] = bust ? [1.3, 5.0, 4.5] : [2.2, 3.6, 8.2];
  const baseTargetY = bust ? 4.72 : 2.75;
  const eye: [number, number, number] = [base[0] * k, target[1] + (base[1] - baseTargetY) * k, base[2] * k];
  const dataUrl = renderSceneToDataUrl(PORTRAIT_SIZE, PORTRAIT_SIZE, eye, target, 40, 1.2);
  if (dataUrl) memPortraitCache.set(key, dataUrl);
  return dataUrl;
}

/**
 * Procedural Roadblocks Metallic Badge Emblem (96x96 Canvas).
 */
export function generateBadgeIcon(badge: BadgeDef, unlocked: boolean): string {
  const key = `${badge.id}:${unlocked ? '1' : '0'}`;
  const cached = memBadgeCache.get(key);
  if (cached) return cached;

  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 96;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  const base = unlocked ? badge.color : '#6c757d';
  // Outer beveled metallic ring
  ctx.fillStyle = '#1f2937';
  ctx.beginPath();
  ctx.arc(48, 48, 44, 0, Math.PI * 2);
  ctx.fill();

  const ringGrad = ctx.createLinearGradient(0, 6, 0, 90);
  ringGrad.addColorStop(0, unlocked ? '#f8fafc' : '#cbd5e1');
  ringGrad.addColorStop(0.5, unlocked ? '#94a3b8' : '#64748b');
  ringGrad.addColorStop(1, '#334155');
  ctx.fillStyle = ringGrad;
  ctx.beginPath();
  ctx.arc(48, 48, 41, 0, Math.PI * 2);
  ctx.fill();

  // Inner colored disc
  const discGrad = ctx.createLinearGradient(0, 14, 0, 84);
  discGrad.addColorStop(0, base);
  discGrad.addColorStop(1, '#111827');
  ctx.fillStyle = discGrad;
  ctx.beginPath();
  ctx.arc(48, 48, 34, 0, Math.PI * 2);
  ctx.fill();

  // Subtle stud dots around rim
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(48 + Math.cos(a) * 37.5, 48 + Math.sin(a) * 37.5, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Glossy top highlight arc
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath();
  ctx.ellipse(48, 30, 24, 13, 0, 0, Math.PI * 2);
  ctx.fill();

  // Crisp center emblem
  ctx.fillStyle = unlocked ? '#ffffff' : '#cbd5e1';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.5;
  ctx.save();
  ctx.translate(48, 48);

  if (badge.icon === 'star') {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 20 : 9;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (badge.icon === 'crown') {
    ctx.beginPath();
    ctx.moveTo(-18, 12);
    ctx.lineTo(-20, -10);
    ctx.lineTo(-8, 0);
    ctx.lineTo(0, -16);
    ctx.lineTo(8, 0);
    ctx.lineTo(20, -10);
    ctx.lineTo(18, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (badge.icon === 'sword') {
    ctx.rotate(-0.78);
    ctx.fillRect(-3, -22, 6, 30);
    ctx.strokeRect(-3, -22, 6, 30);
    ctx.fillRect(-12, 4, 24, 5);
    ctx.strokeRect(-12, 4, 24, 5);
    ctx.fillRect(-3, 9, 6, 12);
    ctx.strokeRect(-3, 9, 6, 12);
  } else if (badge.icon === 'tower') {
    ctx.fillRect(-14, -12, 28, 30);
    ctx.strokeRect(-14, -12, 28, 30);
    ctx.fillRect(-18, -20, 8, 8);
    ctx.fillRect(-4, -20, 8, 8);
    ctx.fillRect(10, -20, 8, 8);
  } else if (badge.icon === 'trophy') {
    ctx.beginPath();
    ctx.moveTo(-14, -16);
    ctx.lineTo(14, -16);
    ctx.lineTo(10, 4);
    ctx.lineTo(-10, 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillRect(-4, 4, 8, 10);
    ctx.fillRect(-12, 14, 24, 5);
  } else if (badge.icon === 'shield') {
    ctx.beginPath();
    ctx.moveTo(0, -20);
    ctx.lineTo(16, -12);
    ctx.lineTo(14, 6);
    ctx.lineTo(0, 20);
    ctx.lineTo(-14, 6);
    ctx.lineTo(-16, -12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (badge.icon === 'bolt') {
    ctx.beginPath();
    ctx.moveTo(4, -20);
    ctx.lineTo(-12, 2);
    ctx.lineTo(-1, 2);
    ctx.lineTo(-6, 20);
    ctx.lineTo(12, -2);
    ctx.lineTo(1, -2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    // flame
    ctx.beginPath();
    ctx.moveTo(0, -20);
    ctx.quadraticCurveTo(18, -4, 12, 14);
    ctx.quadraticCurveTo(0, 22, -12, 14);
    ctx.quadraticCurveTo(-18, -4, 0, -20);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  const url = c.toDataURL('image/png');
  memBadgeCache.set(key, url);
  return url;
}

export function disposeThumbnailRenderer(): void {
  clearIdleDisposeTimer();
  if (offRenderer) {
    offRenderer.dispose();
    offRenderer = null;
  }
  offCanvas = null;
  scratchWorld = null;
  scratchBatches = null;
}

/**
 * Renders a 16:9 3D thumbnail of a Studio-built custom Place from the captured Studio camera pose.
 */
export function renderCustomPlaceThumb(
  bricks: readonly SerializedBrick[] | PackedPlaceBricks,
  eye: readonly [number, number, number],
  target: readonly [number, number, number],
  atmospherePreset?: string
): string {
  const world = getScratchWorld();
  world.pConnected.fill(0);
  world.pAlive.fill(0);
  const list = Array.isArray(bricks) ? bricks : unpackBricks(bricks as PackedPlaceBricks);
  loadCustomPlace(world, list, [1]);
  if (atmospherePreset && atmospherePreset in ATMOSPHERE_PRESETS) {
    world.atmospherePreset = atmospherePreset;
  }
  world.simTime = 1.5;
  return renderSceneToDataUrl(THUMB_W, THUMB_H, eye, target, 56, 1.5);
}
