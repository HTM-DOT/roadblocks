// Procedural Offscreen 3D Thumbnail, R6 Portrait, and Classic Badge Icon Generator.
// Reuses a single offscreen WebGL2 renderer (zero context leaks!) with real maps.ts geometry,
// RenderBatches, and custom R6 avatars. Caches results in memory + localStorage.

import { WebGL2FallbackRenderer } from './rendererWebGL2';
import { RenderBatches, HAT_TOP } from './instanceBuilder';
import {
  WorldState,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  MAT_STUDDED,
  MAT_SMOOTH,
  BF_SOLID,
  PROJ_ROCKET,
  PROJ_METEOR,
  PROJ_SNOWBALL,
  DISASTER_METEOR,
} from './physics';
import { loadMap, loadCustomPlace } from './maps';
import type { SerializedBrick } from '../../server/types';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply, mat4Invert } from './math';
import {
  type AvatarConfig,
  CLASSIC_AVATAR_PRESETS,
  avatarKey,
} from './avatar';
import { PLACE_BY_ID, type PlaceId, type BadgeDef } from '../platform/places';
import { BRICK_COLOR } from './colors';

const THUMB_VERSION = 'v4';
const THUMB_W = 640;
const THUMB_H = 360;
const PORTRAIT_SIZE = 224;

// Singleton offscreen rendering resources (never leaks contexts!)
let offCanvas: HTMLCanvasElement | null = null;
let offRenderer: WebGL2FallbackRenderer | null = null;
const scratchWorld = new WorldState();
const scratchBatches = new RenderBatches();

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
  const renderer = ensureOffscreenRenderer(w, h);
  if (!renderer || !offCanvas) return '';

  mat4Perspective(projMat, (fovDeg * Math.PI) / 180, w / h, 0.3, 480.0, renderer.zeroToOneDepth);
  mat4LookAt(viewMat, eye[0], eye[1], eye[2], target[0], target[1], target[2], 0, 1, 0);
  mat4Multiply(viewProjMat, projMat, viewMat);
  mat4Invert(invViewProjMat, viewProjMat);

  mat4LookAt(lightViewMat, target[0] + 45, 85, target[2] + 40, target[0], 4, target[2], 0, 1, 0);
  mat4Ortho(lightProjMat, -64, 64, -64, 64, 4, 180, renderer.zeroToOneDepth);
  mat4Multiply(lightViewProjMat, lightProjMat, lightViewMat);

  scratchBatches.buildFromWorld(scratchWorld, -1);
  renderer.render(
    viewProjMat,
    invViewProjMat,
    lightViewProjMat,
    eye[0], eye[1], eye[2],
    simTime,
    scratchBatches
  );

  try {
    return offCanvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return '';
  }
}

function placeShowcaseAvatar(
  slot: number,
  x: number, y: number, z: number,
  yaw: number,
  presetIdx: number,
  toolSlot = 1,
  jumping = false
): void {
  scratchWorld.pConnected[slot] = 1;
  scratchWorld.pAlive[slot] = 1;
  scratchWorld.pPosX[slot] = x;
  scratchWorld.pPosY[slot] = y;
  scratchWorld.pPosZ[slot] = z;
  scratchWorld.pYaw[slot] = yaw;
  scratchWorld.pGrounded[slot] = jumping ? 0 : 1;
  scratchWorld.pClimbing[slot] = 0;
  scratchWorld.pSquashY[slot] = 1;
  scratchWorld.pHitFlash[slot] = 0;
  scratchWorld.pToolSlot[slot] = toolSlot;
  scratchWorld.pAnimPhase[slot] = slot * 1.4;
  scratchWorld.pVelX[slot] = jumping ? 5 : 4;
  scratchWorld.pVelZ[slot] = 3;
  scratchWorld.pSwingTimer[slot] = slot % 2 === 0 ? 0.14 : 0;
  scratchWorld.setPlayerAvatar(slot, CLASSIC_AVATAR_PRESETS[presetIdx % CLASSIC_AVATAR_PRESETS.length].config);
}

function stagePlaceScene(placeId: PlaceId): void {
  const place = PLACE_BY_ID[placeId];
  scratchWorld.pConnected.fill(0);
  scratchWorld.pAlive.fill(0);
  loadMap(scratchWorld, place.mode, place.thumbDisaster, 0, true);
  scratchWorld.simTime = 2.4;

  if (place.mode === MODE_HUB) {
    placeShowcaseAvatar(0, -6, 0.2, 12, 0.4, 3, 1, false);
    placeShowcaseAvatar(1, 8, 0.2, 8, -0.8, 0, 2, false);
    placeShowcaseAvatar(2, 0, 19.6, 0, 0.2, 4, 1, false);
    placeShowcaseAvatar(3, 16, 4.2, 16, -0.5, 2, 1, true);
  } else if (place.mode === MODE_OBBY) {
    placeShowcaseAvatar(0, -3.5, 1.3, -13, Math.PI, 0, 1, false);
    placeShowcaseAvatar(1, 3.5, 3.4, -21.5, Math.PI, 3, 0, true);
    placeShowcaseAvatar(2, 0, 5.1, -58, Math.PI, 2, 1, false);
    placeShowcaseAvatar(3, 0, 24.0, -170, 0.2, 4, 1, false);
  } else if (place.mode === MODE_SFOTH) {
    placeShowcaseAvatar(0, -5, 1.7, 4, 0.9, 4, 1, false);
    placeShowcaseAvatar(1, 5, 1.7, -3, -2.2, 2, 1, false);
    placeShowcaseAvatar(2, 0, 13.7, 0, 0.4, 3, 1, false);
    placeShowcaseAvatar(3, 12, 5.5, 12, -2.4, 0, 1, true);
  } else if (place.mode === MODE_DOOMSPIRE) {
    placeShowcaseAvatar(0, 0, 22.4, 28, Math.PI, 2, 1, false);
    placeShowcaseAvatar(1, 0, 1.2, 3, 0.4, 3, 1, false);
    placeShowcaseAvatar(2, -28, 22.4, 0, 1.5, 4, 2, false);
    // Stage an iconic mid-battle explosion on the Red Tower!
    scratchWorld.triggerExplosion(0, 11, -24, 9.5, 0);
    // Add an active glowing rocket mid-flight
    scratchWorld.prActive[0] = 1;
    scratchWorld.prType[0] = PROJ_ROCKET;
    scratchWorld.prPosX[0] = 2;
    scratchWorld.prPosY[0] = 14;
    scratchWorld.prPosZ[0] = -8;
  } else if (place.mode === MODE_DISASTER) {
    scratchWorld.disasterType = DISASTER_METEOR;
    placeShowcaseAvatar(0, 2, 0.8, -6, 0.8, 0, 1, false);
    placeShowcaseAvatar(1, 18, 19.1, -6, -1.2, 3, 0, false);
    placeShowcaseAvatar(2, -18, 7.8, -14, 0.5, 5, 1, false);
    // Stage glowing meteors descending & partial house blast
    scratchWorld.triggerExplosion(-10, 6, 8, 6.5, -1);
    scratchWorld.prActive[0] = 1;
    scratchWorld.prType[0] = PROJ_METEOR;
    scratchWorld.prPosX[0] = 6;
    scratchWorld.prPosY[0] = 20;
    scratchWorld.prPosZ[0] = 4;
    scratchWorld.prActive[1] = 1;
    scratchWorld.prType[1] = PROJ_METEOR;
    scratchWorld.prPosX[1] = -8;
    scratchWorld.prPosY[1] = 25;
    scratchWorld.prPosZ[1] = -6;
  } else if (place.mode === MODE_SPLEEF) {
    placeShowcaseAvatar(0, -6, 16.6, 5, 0.8, 6, 1, false);
    placeShowcaseAvatar(1, 7, 16.6, -4, -2.1, 2, 1, false);
    placeShowcaseAvatar(2, 0, 7.2, 2, 0.3, 0, 1, true);
    // Mark a few tiles flashing/dropped for action!
    for (const bi of [12, 19, 27, 28, 35]) {
      if (bi < scratchWorld.brickCount) scratchWorld.bActive[bi] = 0;
    }
    if (20 < scratchWorld.brickCount) scratchWorld.bTimer[20] = 0.25;
    scratchWorld.prActive[0] = 1;
    scratchWorld.prType[0] = PROJ_SNOWBALL;
    scratchWorld.prPosX[0] = 1;
    scratchWorld.prPosY[0] = 19.2;
    scratchWorld.prPosZ[0] = 1;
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
  for (let i = 0; i < 3; i++) {
    const pose = place.cameraPoses[i];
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

  scratchWorld.resetPools();
  scratchWorld.pConnected.fill(0);
  scratchWorld.pAlive.fill(0);
  scratchWorld.mode = MODE_HUB;
  scratchWorld.simTime = 1.0;

  // Studio pedestal beneath avatar
  scratchWorld.addBrick(0, -0.5, 0, 10, 1.0, 10, BRICK_COLOR.LIGHT_STONE_GREY[0], BRICK_COLOR.LIGHT_STONE_GREY[1], BRICK_COLOR.LIGHT_STONE_GREY[2], MAT_STUDDED, BF_SOLID);
  scratchWorld.addBrick(0, -0.1, 0, 4.6, 0.35, 4.6, BRICK_COLOR.MED_STONE_GREY[0], BRICK_COLOR.MED_STONE_GREY[1], BRICK_COLOR.MED_STONE_GREY[2], MAT_SMOOTH, BF_SOLID);

  scratchWorld.pConnected[0] = 1;
  scratchWorld.pAlive[0] = 1;
  scratchWorld.pPosX[0] = 0;
  scratchWorld.pPosY[0] = 0.08;
  scratchWorld.pPosZ[0] = 0;
  scratchWorld.pYaw[0] = 0.28;
  scratchWorld.pGrounded[0] = 1;
  scratchWorld.pClimbing[0] = 0;
  scratchWorld.pSquashY[0] = 1;
  scratchWorld.pHitFlash[0] = 0;
  scratchWorld.pToolSlot[0] = 0;
  scratchWorld.pVelX[0] = 0;
  scratchWorld.pVelZ[0] = 0;
  scratchWorld.pAnimPhase[0] = 0;
  scratchWorld.setPlayerAvatar(0, cfg);
  scratchWorld.setPlayerCustomTShirt(0, customPixels || null);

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
  if (offRenderer) {
    offRenderer.dispose();
    offRenderer = null;
  }
  offCanvas = null;
}

/**
 * Renders a 16:9 3D thumbnail of a Studio-built custom Place from the captured Studio camera pose.
 */
export function renderCustomPlaceThumb(
  bricks: readonly SerializedBrick[],
  eye: readonly [number, number, number],
  target: readonly [number, number, number]
): string {
  scratchWorld.pConnected.fill(0);
  scratchWorld.pAlive.fill(0);
  loadCustomPlace(scratchWorld, bricks, [1]);
  scratchWorld.simTime = 1.5;
  return renderSceneToDataUrl(THUMB_W, THUMB_H, eye, target, 56, 1.5);
}
