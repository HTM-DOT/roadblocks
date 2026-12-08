// Zero-allocation binary multiplayer netcode (30 Hz Host-Authoritative Star Topology).
// Transports:
//   1. WebRTC DataChannel (Serverless offline LAN via compact compressed SDP + optional STUN)
//   2. Same-Machine BroadcastChannel (1-click instant tab-to-tab test)
//   3. Optional local LAN signaling helper (lan-signal.mjs, 4-letter room codes)
// Features: Binary ArrayBuffer/DataView packets (no JSON per tick), client-side prediction
// + host reconciliation, 100ms snapshot interpolation ring buffer, bandwidth telemetry.

import {
  WorldState,
  stepSinglePlayer,
  MAX_BRICKS,
  MAX_PLAYERS,
  MAX_NPCS,
  MAT_MAX,
  MAX_PROJECTILES,
  MAX_DEBRIS,
  MODE_HUB,
  MODE_DISASTER,
  BF_DYNAMIC,
  BF_MOVING,
  BF_VANISHING,
  BF_SPLEEF,
  BF_BURNING,
  BF_SOLID,
  BF_KILL,
  BF_START_HIDDEN,
  BF_CLICKABLE,
  TAG_OP_ACTIVE,
  TAG_OP_COLOR,
  TAG_OP_ALPHA,
  TAG_OP_SOLID,
  TAG_OP_MOVE,
  TAG_OP_POS,
  TAG_OP_ANCHORED,
  TAG_OP_KILL,
  TAG_OP_MAT,
  TAG_OP_SCALE,
  TAG_OP_ROTATE,
  GRAVITY,
  PROJ_PELLET,
  PROJ_BOMB,
  PROJ_SNOWBALL,
  PROJ_METEOR,
  PROJ_LAVA,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  BTN_RESET,
  BTN_INTERACT,
} from './physics';

const EDGE_BTN_MASK = BTN_JUMP | BTN_USE | BTN_LUNGE | BTN_RESET | BTN_INTERACT;
export {
  TAG_OP_ACTIVE,
  TAG_OP_COLOR,
  TAG_OP_ALPHA,
  TAG_OP_SOLID,
  TAG_OP_MOVE,
  TAG_OP_POS,
  TAG_OP_ANCHORED,
  TAG_OP_KILL,
  TAG_OP_MAT,
  TAG_OP_SCALE,
  TAG_OP_ROTATE,
};
import { lerpAngle } from './math';
import { AVATAR_BYTES, type AvatarConfig, defaultAvatar, packAvatarBytes, unpackAvatarBytes, SHIRT_MAX_PX, shirtRes } from './avatar';
import { GUI_LIMITS, type GuiOp, type GuiResolved } from './gui';
import { sanitizeLook, type CharLook } from './charLook';

export const PKT_INPUT = 1;
export const PKT_SNAPSHOT = 2;
export const PKT_CHAT = 3;
export const PKT_JOIN = 4;
export const PKT_WELCOME = 5;
export const PKT_ROUND = 6;
export const PKT_SFX = 7;
export const PKT_LEAVE = 8;
export const PKT_AVATAR = 9;
export const PKT_CUSTOM_TSHIRT = 10;
export const PKT_SCRIPT_HUD = 11;
export const PKT_REMOTE_EVENT = 12;
export const PKT_SCRIPT_FX = 13;
export const PKT_PING = 14;
export const PKT_PONG = 15;
export const PKT_TAG_OP = 16;
export const PKT_CLICK_BRICK = 17;
export const PKT_GUI_OP = 18;
export const PKT_GUI_CLICK = 19;
export const PKT_CHAR_LOOK = 20;

export const INTERP_DELAY_MS = 100;
export const MAX_EXTRAP_MS = 150;
const TWO_PI = Math.PI * 2;

function packYawInt16(yaw: number): number {
  if (!Number.isFinite(yaw)) return 0;
  let w = ((yaw + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
  if (w < -Math.PI) w += TWO_PI;
  return Math.max(-32767, Math.min(32767, Math.round(w * 1000)));
}

function packVelInt16(vel: number): number {
  if (!Number.isFinite(vel)) return 0;
  return Math.max(-32767, Math.min(32767, Math.round(vel * 100)));
}

/**
 * Piecewise int16 coordinate codec:
 * - |v| <= 512 studs: 1/32 stud precision (enc in [-16384, +16384])
 * - 512 < |v| <= 4607.75 studs: 1/4 stud precision (enc in ±[16385, 32767])
 */
function packCoordInt16(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const av = Math.abs(v);
  if (av <= 512) return Math.round(v * 32);
  const mag = 16384 + Math.min(16383, Math.round((av - 512) * 4));
  return v < 0 ? -mag : mag;
}

function unpackCoordInt16(raw: number): number {
  const ar = Math.abs(raw);
  if (ar <= 16384) return raw / 32;
  const mag = 512 + (ar - 16384) / 4;
  return raw < 0 ? -mag : mag;
}

const DIRTY_RETRY_SCRATCH = new Uint16Array(MAX_BRICKS);
const SEEN_NPCS_SCRATCH = new Uint8Array(MAX_NPCS);
const SNAP_RING_SIZE = 16;
const MAX_SNAP_PROJ = 24;
const MAX_SNAP_DEBRIS = 64;
const MAX_BRICK_DELTAS = 160; // scalable delta list for up to 12,000 bricks!

// Preallocated reusable wire buffers (zero per-tick allocations!)
const TX_INPUT_BUF = new ArrayBuffer(28);
const TX_INPUT_VIEW = new DataView(TX_INPUT_BUF);
const TX_INPUT_U8 = new Uint8Array(TX_INPUT_BUF);

const TX_SNAP_BUF = new ArrayBuffer(8192);
const TX_SNAP_VIEW = new DataView(TX_SNAP_BUF);
const TX_SNAP_U8 = new Uint8Array(TX_SNAP_BUF);

const TX_EVENT_BUF = new ArrayBuffer(1024);
const TX_UNICAST_RAW = new ArrayBuffer(TX_SNAP_BUF.byteLength + 2);
const TX_UNICAST_BUF = new Uint8Array(TX_UNICAST_RAW);
const TX_UNICAST_VIEW = new DataView(TX_UNICAST_RAW);
const TX_PEER_SNAP_U8: Uint8Array<ArrayBuffer>[] = Array.from({ length: MAX_PLAYERS }, () => new Uint8Array(new ArrayBuffer(8192)));
const TX_PEER_SNAP_VIEW: DataView[] = TX_PEER_SNAP_U8.map((u) => new DataView(u.buffer));
const TX_EVENT_VIEW = new DataView(TX_EVENT_BUF);
const TX_EVENT_U8 = new Uint8Array(TX_EVENT_BUF);

const WELCOME_BUF_CAP = Math.max(1024, 16 + MAX_PLAYERS * (25 + AVATAR_BYTES));
let txWelcomeBuf = new ArrayBuffer(WELCOME_BUF_CAP);
let txWelcomeView = new DataView(txWelcomeBuf);
let txWelcomeU8 = new Uint8Array(txWelcomeBuf);

// Per-WorldState round-robin cursors for fair projectile & debris snapshot replication
// plus a 1024-bit mask avoiding permanent 30 Hz re-broadcast of unchanged inactive bricks
const SNAP_CURSORS = new WeakMap<WorldState, { proj: number; debris: number; fallbackSentMask: Uint32Array; projSnapMisses: Uint8Array }>();
function getSnapCursors(world: WorldState): { proj: number; debris: number; fallbackSentMask: Uint32Array; projSnapMisses: Uint8Array } {
  let c = SNAP_CURSORS.get(world);
  if (!c) {
    c = { proj: 0, debris: 0, fallbackSentMask: new Uint32Array(32), projSnapMisses: new Uint8Array(MAX_PROJECTILES) };
    SNAP_CURSORS.set(world, c);
  }
  return c;
}

const TX_TAG_OP_BUF = new ArrayBuffer(4096);
const TX_TAG_OP_VIEW = new DataView(TX_TAG_OP_BUF);
const TX_TAG_OP_U8 = new Uint8Array(TX_TAG_OP_BUF);

const TEXT_ENC = new TextEncoder();
const STATIC_EXCL_FLAGS = BF_DYNAMIC | BF_MOVING | BF_VANISHING | BF_SPLEEF | BF_BURNING;
const TX_TAG_NAME_BUF = new Uint8Array(96);
const ATMOS_NET_LIST: readonly string[] = ['', 'day', 'sunset', 'night', 'storm', 'blizzard', 'volcano', 'sandstorm', 'acid'];
const TEXT_DEC = new TextDecoder();

function sliceSafeChars(text: string, maxChars: number): string {
  let limit = Math.min(text.length, maxChars);
  if (limit > 0 && limit < text.length) {
    const code = text.charCodeAt(limit - 1);
    if (code >= 0xd800 && code <= 0xdbff) limit--;
  }
  return limit < text.length ? text.slice(0, limit) : text;
}

function encodeUtf8Max(text: string, maxChars: number, maxBytes = 255): Uint8Array {
  let limit = Math.min(text.length, maxChars);
  if (limit > 0 && limit < text.length) {
    const code = text.charCodeAt(limit - 1);
    if (code >= 0xd800 && code <= 0xdbff) limit--;
  }
  const encoded = TEXT_ENC.encode(limit < text.length ? text.slice(0, limit) : text);
  const cap = Math.max(0, Math.min(255, maxBytes));
  if (encoded.length <= cap) return encoded;
  let end = cap;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) {
    end--;
  }
  return encoded.subarray(0, end);
}

export function encodeInputPacket(
  seq: number,
  moveX: number,
  moveZ: number,
  yaw: number,
  pitch: number,
  buttons: number,
  toolSlot: number
): Uint8Array<ArrayBuffer> {
  TX_INPUT_VIEW.setUint8(0, PKT_INPUT);
  TX_INPUT_VIEW.setUint8(1, buttons);
  TX_INPUT_VIEW.setUint8(2, toolSlot);
  TX_INPUT_VIEW.setUint8(3, 0);
  TX_INPUT_VIEW.setUint32(4, seq, true);
  TX_INPUT_VIEW.setFloat32(8, moveX, true);
  TX_INPUT_VIEW.setFloat32(12, moveZ, true);
  TX_INPUT_VIEW.setFloat32(16, yaw, true);
  TX_INPUT_VIEW.setFloat32(20, pitch, true);
  return TX_INPUT_U8.subarray(0, 24);
}

export interface DecodedInput {
  seq: number;
  moveX: number;
  moveZ: number;
  yaw: number;
  pitch: number;
  buttons: number;
  toolSlot: number;
}

const DECODED_INPUT_SCRATCH: DecodedInput = {
  seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, buttons: 0, toolSlot: 0,
};

export function decodeInputPacket(view: DataView): DecodedInput {
  DECODED_INPUT_SCRATCH.buttons = view.getUint8(1);
  DECODED_INPUT_SCRATCH.toolSlot = view.getUint8(2);
  DECODED_INPUT_SCRATCH.seq = view.getUint32(4, true);
  DECODED_INPUT_SCRATCH.moveX = view.getFloat32(8, true);
  DECODED_INPUT_SCRATCH.moveZ = view.getFloat32(12, true);
  DECODED_INPUT_SCRATCH.yaw = view.getFloat32(16, true);
  DECODED_INPUT_SCRATCH.pitch = view.getFloat32(20, true);
  return DECODED_INPUT_SCRATCH;
}

/**
 * Encodes an authoritative WorldState snapshot into preallocated TX_SNAP_BUF.
 * Returns a zero-copy Uint8Array subarray ready for DataChannel/BroadcastChannel send.
 */
function writeDebrisEntry(v: DataView, o: number, world: WorldState, i: number): number {
  v.setUint8(o++, i & 255);
  const ownerEnc = (world.dOwnerSlot[i] + 1) & 15;
  v.setUint8(o++, ((i >>> 8) & 3) | (ownerEnc << 2) | (world.dRagdollMask[i] ? 64 : 0));
  v.setInt16(o, packCoordInt16(world.dPosX[i]), true); o += 2;
  v.setInt16(o, packCoordInt16(world.dPosY[i]), true); o += 2;
  v.setInt16(o, packCoordInt16(world.dPosZ[i]), true); o += 2;
  v.setUint8(o++, Math.min(255, Math.round(world.dHalfX[i] * 24)));
  v.setUint8(o++, Math.min(255, Math.round(world.dHalfY[i] * 24)));
  v.setUint8(o++, Math.min(255, Math.round(world.dHalfZ[i] * 24)));
  v.setUint8(o++, Math.min(255, Math.round(world.dColR[i] * 255)));
  v.setUint8(o++, Math.min(255, Math.round(world.dColG[i] * 255)));
  v.setUint8(o++, Math.min(255, Math.round(world.dColB[i] * 255)));
  const qo = i * 4;
  const qx = world.dQuat[qo], qy = world.dQuat[qo + 1], qz = world.dQuat[qo + 2];
  const qw = (qx === 0 && qy === 0 && qz === 0 && world.dQuat[qo + 3] === 0) ? 1 : world.dQuat[qo + 3];
  o = packSmallestThreeQuat(v, o, qx, qy, qz, qw);
  v.setUint8(o++, world.dMat[i] & 255);
  v.setUint8(o++, world.dParam[i] & 255);
  return o;
}

export function encodeSnapshotPacket(world: WorldState, ackSeq: number): Uint8Array<ArrayBuffer> {
  const v = TX_SNAP_VIEW;
  let o = 0;

  // Header (62 bytes)
  v.setUint8(o++, PKT_SNAPSHOT);
  v.setUint8(o++, world.mode);
  v.setUint8(o++, world.roundPhase === 'intermission' ? 0 : world.roundPhase === 'active' ? 1 : 2);
  v.setUint8(o++, world.disasterType);
  v.setUint32(o, world.tick, true); o += 4;
  v.setUint32(o, ackSeq, true); o += 4;
  v.setFloat32(o, world.roundTimer, true); o += 4;
  v.setFloat32(o, world.acidLevel, true); o += 4;
  v.setFloat32(o, world.tornadoX, true); o += 4;
  v.setFloat32(o, world.tornadoZ, true); o += 4;
  v.setUint8(o++, world.disasterMapId);
  v.setUint8(o++, world.disasterType2);
  v.setUint8(o++, world.disasterEvent);
  v.setUint8(o++, world.disasterPhase);
  v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.disasterGraceTimer * 10))));
  v.setUint8(o++, world.roundId & 0xff);
  v.setUint8(o++, (world.tsunamiActive ? 1 : 0) | (world.tsunamiDir < 0 ? 2 : 0) | (world.disasterModeEnabled ? 4 : 0));
  v.setFloat32(o, world.tsunamiX, true); o += 4;
  v.setFloat32(o, world.windAngle, true); o += 4;
  v.setFloat32(o, world.lightningX, true); o += 4;
  v.setFloat32(o, world.lightningY, true); o += 4;
  v.setFloat32(o, world.lightningZ, true); o += 4;
  v.setFloat32(o, world.lightningWarnTimer, true); o += 4;
  v.setFloat32(o, world.lightningStrikeFlash, true); o += 4;
  const atmosIdx = ATMOS_NET_LIST.indexOf(world.atmospherePreset);
  v.setUint8(o++, atmosIdx >= 0 ? atmosIdx : 0);

  // Count active players
  let pCount = 0;
  for (let i = 0; i < MAX_PLAYERS; i++) if (world.pConnected[i]) pCount++;
  v.setUint8(o++, pCount);

  // Players (33 bytes each)
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (!world.pConnected[i]) continue;
    v.setUint8(o++, i);
    const flags =
      (world.pAlive[i] ? 1 : 0) |
      (world.pIsBot[i] ? 2 : 0) |
      (world.pEliminated[i] ? 4 : 0) |
      ((world.pToolSlot[i] & 3) << 3) |
      ((world.pTeam[i] & 3) << 5) |
      (world.pGrounded[i] ? 128 : 0);
    v.setUint8(o++, flags);
    v.setUint8(o++, (world.pPreset[i] & 15) | ((world.pToolSlot[i] & 15) << 4));
    v.setUint16(o, Math.max(0, Math.min(65535, Math.round(world.pHp[i]))), true); o += 2;
    v.setUint16(o, Math.max(1, Math.min(65535, Math.round(world.pMaxHp[i] || 100))), true); o += 2;
    v.setFloat32(o, world.pPosX[i], true); o += 4;
    v.setFloat32(o, world.pPosY[i], true); o += 4;
    v.setFloat32(o, world.pPosZ[i], true); o += 4;
    v.setInt16(o, packYawInt16(world.pYaw[i]), true); o += 2;
    v.setInt16(o, packVelInt16(world.pVelX[i]), true); o += 2;
    v.setInt16(o, packVelInt16(world.pVelY[i]), true); o += 2;
    v.setInt16(o, packVelInt16(world.pVelZ[i]), true); o += 2;
    v.setUint16(o, world.pKos[i], true); o += 2;
    v.setUint16(o, world.pWins[i], true); o += 2;
    v.setUint8(o++, Math.min(255, Math.round(world.pSwingTimer[i] * 200)));
    v.setUint8(o++, Math.min(255, Math.round(world.pLungeTimer[i] * 200)));
    const flags2 =
      (world.pClimbing[i] ? 1 : 0) |
      (world.pSwimming[i] ? 2 : 0) |
      (world.pHitFlash[i] > 0.01 ? 4 : 0) |
      (world.pSpawnProtect[i] > 0.01 ? 8 : 0) |
      ((world.pEmote[i] & 3) << 4);
    v.setUint8(o++, flags2);
    v.setInt8(o++, Math.max(-127, Math.min(127, Math.round(world.pPitch[i] * 80))));
  }

  // Active projectiles (up to MAX_SNAP_PROJ, 21 bytes each: id + type + owner + pos + vel)
  const cursors = getSnapCursors(world);
  const projCountOffset = o++;
  let prCount = 0;
  const projStart = cursors.proj % MAX_PROJECTILES;
  let projNext = projStart;
  for (let step = 0; step < MAX_PROJECTILES && prCount < MAX_SNAP_PROJ && o + 21 <= TX_SNAP_BUF.byteLength; step++) {
    const i = (projStart + step) % MAX_PROJECTILES;
    projNext = (i + 1) % MAX_PROJECTILES;
    if (!world.prActive[i]) continue;
    v.setUint8(o++, i);
    v.setUint8(o++, world.prType[i]);
    v.setUint8(o++, world.prOwner[i] & 0xff);
    v.setFloat32(o, world.prPosX[i], true); o += 4;
    v.setFloat32(o, world.prPosY[i], true); o += 4;
    v.setFloat32(o, world.prPosZ[i], true); o += 4;
    v.setInt16(o, Math.max(-32767, Math.min(32767, Math.round(world.prVelX[i] * 32))), true); o += 2;
    v.setInt16(o, Math.max(-32767, Math.min(32767, Math.round(world.prVelY[i] * 32))), true); o += 2;
    v.setInt16(o, Math.max(-32767, Math.min(32767, Math.round(world.prVelZ[i] * 32))), true); o += 2;
    prCount++;
  }
  cursors.proj = projNext;
  v.setUint8(projCountOffset, prCount);

  // Active debris (up to MAX_SNAP_DEBRIS, 24 bytes each: id/owner/ragdoll + pos + half + rgb + smallest-three quat + mat + param)
  const debCountOffset = o++;
  let dCount = 0;
  // Pass 1: prioritize ragdoll parts so dying avatars never flicker
  for (let i = 0; i < MAX_DEBRIS && dCount < MAX_SNAP_DEBRIS && o + 24 <= TX_SNAP_BUF.byteLength; i++) {
    if (world.dActive[i] && world.dRagdollMask[i]) {
      o = writeDebrisEntry(v, o, world, i);
      dCount++;
    }
  }
  // Pass 2: round-robin remaining non-ragdoll debris
  const debStart = cursors.debris % MAX_DEBRIS;
  let debNext = debStart;
  for (let step = 0; step < MAX_DEBRIS && dCount < MAX_SNAP_DEBRIS && o + 24 <= TX_SNAP_BUF.byteLength; step++) {
    const i = (debStart + step) % MAX_DEBRIS;
    debNext = (i + 1) % MAX_DEBRIS;
    if (!world.dActive[i] || world.dRagdollMask[i]) continue;
    o = writeDebrisEntry(v, o, world, i);
    dCount++;
  }
  cursors.debris = debNext;
  v.setUint8(debCountOffset, dCount);

  // Scalable changed/destroyed brick delta sync (uint32 flags + RGBA visual + int16*32 position, 17 bytes each)
  const deltaCountOffset = o;
  o += 2;
  let dSent = 0;
  // Priority 1: Freshly mutated bricks this tick (3x loss-resilient transmission: state 1 -> 3 -> 2 -> 0)
  if (world.bDirtyCount > 0) {
    const cap = Math.min(world.bDirtyCount, MAX_BRICK_DELTAS);
    let taken = 0;
    let keepCount = 0;
    for (; taken < cap && o + 17 <= TX_SNAP_BUF.byteLength; taken++) {
      const idx = world.bDirtyList[taken];
      const st = world.bDirtyFlag[idx];
      const nextSt = st === 1 ? 3 : st === 3 ? 2 : 0;
      world.bDirtyFlag[idx] = nextSt;
      v.setUint16(o, idx, true); o += 2;
      v.setUint8(o++, world.bActive[idx]);
      v.setUint32(o, world.bFlags[idx], true); o += 4;
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColR[idx] * 255))));
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColG[idx] * 255))));
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColB[idx] * 255))));
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bAlpha[idx] * 255))));
      v.setInt16(o, packCoordInt16(world.bPosX[idx]), true); o += 2;
      v.setInt16(o, packCoordInt16(world.bPosY[idx]), true); o += 2;
      v.setInt16(o, packCoordInt16(world.bPosZ[idx]), true); o += 2;
      if (nextSt !== 0) {
        DIRTY_RETRY_SCRATCH[keepCount++] = idx;
      }
      dSent++;
    }
    const rem = world.bDirtyCount - taken;
    if (rem > 0) {
      world.bDirtyList.copyWithin(0, taken, world.bDirtyCount);
    }
    for (let k = 0; k < keepCount; k++) {
      world.bDirtyList[rem + k] = DIRTY_RETRY_SCRATCH[k];
    }
    world.bDirtyCount = rem + keepCount;
  }
  // Priority 2: Late-joiner / reset catch-up only (avoids permanent 30 Hz idle re-broadcast of unchanged bricks)
  if (world.bSyncAllBricksTicks > 0 && world.bChangedCount > 0 && dSent < MAX_BRICK_DELTAS) {
    const total = world.bChangedCount;
    const bgBudget = MAX_BRICK_DELTAS - dSent;
    const cap = Math.min(total, bgBudget);
    const start = total > cap ? (world.bChangedCursor % total) : 0;
    let bgSent = 0;
    for (let k = 0; k < cap && o + 17 <= TX_SNAP_BUF.byteLength; k++) {
      const idx = world.bChangedList[(start + k) % total];
      v.setUint16(o, idx, true); o += 2;
      v.setUint8(o++, world.bActive[idx]);
      v.setUint32(o, world.bFlags[idx], true); o += 4;
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColR[idx] * 255))));
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColG[idx] * 255))));
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColB[idx] * 255))));
      v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bAlpha[idx] * 255))));
      v.setInt16(o, packCoordInt16(world.bPosX[idx]), true); o += 2;
      v.setInt16(o, packCoordInt16(world.bPosY[idx]), true); o += 2;
      v.setInt16(o, packCoordInt16(world.bPosZ[idx]), true); o += 2;
      dSent++;
      bgSent++;
    }
    if (total > bgBudget) {
      world.bChangedCursor = (start + bgSent) % total;
    }
  } else if (world.bChangedCount === 0 && dSent === 0) {
    const scanCap = Math.min(world.brickCount, 1024);
    const mask = cursors.fallbackSentMask;
    const forceSync = world.bSyncAllBricksTicks > 0;
    for (let idx = 0; idx < scanCap; idx++) {
      const word = idx >>> 5;
      const bit = 1 << (idx & 31);
      if (!world.bActive[idx] && world.bTagIdx[idx] === 0 && (world.bFlags[idx] & BF_START_HIDDEN) === 0) {
        if (forceSync || (mask[word] & bit) === 0) {
          if (dSent < MAX_BRICK_DELTAS && o + 17 <= TX_SNAP_BUF.byteLength) {
            v.setUint16(o, idx, true); o += 2;
            v.setUint8(o++, 0);
            v.setUint32(o, world.bFlags[idx], true); o += 4;
            v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColR[idx] * 255))));
            v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColG[idx] * 255))));
            v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bColB[idx] * 255))));
            v.setUint8(o++, Math.max(0, Math.min(255, Math.round(world.bAlpha[idx] * 255))));
            v.setInt16(o, packCoordInt16(world.bPosX[idx]), true); o += 2;
            v.setInt16(o, packCoordInt16(world.bPosY[idx]), true); o += 2;
            v.setInt16(o, packCoordInt16(world.bPosZ[idx]), true); o += 2;
            mask[word] |= bit;
            dSent++;
          }
        }
      } else if ((mask[word] & bit) !== 0) {
        mask[word] &= ~bit;
      }
    }
  }
  v.setUint16(deltaCountOffset, dSent, true);

  // Awake Dynamic Rigid-Body replication (O(D) via dynamicBrickList when available, fallback to O(N))
  const dynCountOffset = o;
  if (o + 2 <= TX_SNAP_BUF.byteLength) {
    o += 2;
    let dynSent = 0;
    const maxDyn = 128;
    const dynWorld = world as WorldState & { dynamicBrickList?: Uint16Array; dynamicBrickCount?: number };
    const dynList = dynWorld.dynamicBrickList;
    if (dynList !== undefined) {
      const nDyn = dynWorld.dynamicBrickCount ?? 0;
      if (nDyn > 0) {
        const start = world.bDynCursor % nDyn;
        let scanned = 0;
        for (; scanned < nDyn && dynSent < maxDyn && o + 14 <= TX_SNAP_BUF.byteLength; scanned++) {
          const idx = dynList[(start + scanned) % nDyn];
          if (!world.bActive[idx] || !(world.bFlags[idx] & BF_DYNAMIC)) continue;
          if (!world.bAwake[idx] && world.bSleepSync[idx] === 0 && world.bSyncAllDynTicks === 0) continue;
          v.setUint16(o, idx, true); o += 2;
          v.setInt16(o, packCoordInt16(world.bPosX[idx]), true); o += 2;
          v.setInt16(o, packCoordInt16(world.bPosY[idx]), true); o += 2;
          v.setInt16(o, packCoordInt16(world.bPosZ[idx]), true); o += 2;
          const qo = idx * 4;
          o = packSmallestThreeQuat(v, o, world.bQuat[qo], world.bQuat[qo + 1], world.bQuat[qo + 2], world.bQuat[qo + 3]);
          dynSent++;
        }
        world.bDynCursor = (start + scanned) % nDyn;
      }
    } else {
      const nBricks = world.brickCount;
      if (nBricks > 0) {
        const start = world.bDynCursor % nBricks;
        let scanned = 0;
        for (; scanned < nBricks && dynSent < maxDyn && o + 14 <= TX_SNAP_BUF.byteLength; scanned++) {
          const idx = (start + scanned) % nBricks;
          if (!world.bActive[idx] || !(world.bFlags[idx] & BF_DYNAMIC)) continue;
          if (!world.bAwake[idx] && world.bSleepSync[idx] === 0 && world.bSyncAllDynTicks === 0) continue;
          v.setUint16(o, idx, true); o += 2;
          v.setInt16(o, packCoordInt16(world.bPosX[idx]), true); o += 2;
          v.setInt16(o, packCoordInt16(world.bPosY[idx]), true); o += 2;
          v.setInt16(o, packCoordInt16(world.bPosZ[idx]), true); o += 2;
          const qo = idx * 4;
          o = packSmallestThreeQuat(v, o, world.bQuat[qo], world.bQuat[qo + 1], world.bQuat[qo + 2], world.bQuat[qo + 3]);
          dynSent++;
        }
        world.bDynCursor = (start + scanned) % nBricks;
      }
    }
    v.setUint16(dynCountOffset, dynSent, true);
  }

  // Optional seated-player sync (1 byte count + 3 bytes per seated player)
  if (o + 1 <= TX_SNAP_BUF.byteLength) {
    const seatCountOffset = o++;
    let seatSent = 0;
    for (let i = 0; i < MAX_PLAYERS && o + 3 <= TX_SNAP_BUF.byteLength; i++) {
      if (world.pConnected[i] && world.pSeatedBrick[i] >= 0) {
        v.setUint8(o++, i);
        v.setUint16(o, world.pSeatedBrick[i], true); o += 2;
        seatSent++;
      }
    }
    v.setUint8(seatCountOffset, seatSent);
  }

  // Optional physics modifiers sync (gravity + per-player walkSpeed/jumpPower)
  if (o + 4 + MAX_PLAYERS * 2 <= TX_SNAP_BUF.byteLength) {
    v.setFloat32(o, world.gravity, true); o += 4;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      v.setUint8(o++, Math.max(1, Math.min(255, Math.round(world.pWalkSpeed[i] * 2))));
      v.setUint8(o++, Math.max(1, Math.min(255, Math.round(world.pJumpPower[i] * 2))));
    }

    // Optional humanoid NPC sync (1 byte count + 16 bytes per active NPC); only after modifiers so decoders stay aligned
    if (o + 1 <= TX_SNAP_BUF.byteLength) {
      const npcCountOffset = o++;
      let nSent = 0;
      for (let n = 0; n < world.npcCount && o + 16 <= TX_SNAP_BUF.byteLength; n++) {
        if (!world.nActive[n]) continue;
        v.setUint8(o++, n);
        v.setUint8(o++, (world.nHp[n] > 0 ? 1 : 0) | (world.nGrounded[n] ? 2 : 0) | ((world.nMode[n] & 3) << 2));
        v.setUint8(o++, world.nMaxHp[n] > 0 ? Math.max(0, Math.min(255, Math.round((world.nHp[n] / world.nMaxHp[n]) * 255))) : 0);
        v.setInt16(o, packCoordInt16(world.nPosX[n]), true); o += 2;
        v.setInt16(o, packCoordInt16(world.nPosY[n]), true); o += 2;
        v.setInt16(o, packCoordInt16(world.nPosZ[n]), true); o += 2;
        v.setInt16(o, packYawInt16(world.nYaw[n]), true); o += 2;
        v.setInt8(o++, Math.max(-127, Math.min(127, Math.round(world.nVelX[n] * 4))));
        v.setInt8(o++, Math.max(-127, Math.min(127, Math.round(world.nVelZ[n] * 4))));
        v.setUint8(o++, Math.min(255, Math.round(world.nSwing[n] * 200)) | 0);
        v.setUint8(o++, Math.min(255, Math.round(world.nHitFlash[n] * 200)) | 0);
        v.setUint8(o++, world.nColor[n]);
        nSent++;
      }
      v.setUint8(npcCountOffset, nSent);

      // Optional teams trailer (teamScores + extended player team IDs when > 4 teams or pTeam >= 4)
      let teamCount = Math.min(16, world.teamDefs.length);
      for (let d = 0; d < world.teamDefs.length; d++) {
        const tid = world.teamDefs[d].id;
        if (tid >= 0 && tid < 16 && tid + 1 > teamCount) teamCount = tid + 1;
      }
      for (let t = 15; t >= teamCount; t--) {
        if (world.teamScores[t] !== 0) { teamCount = t + 1; break; }
      }
      let needExtTeams = teamCount > 4;
      let connectedCount = 0;
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (!world.pConnected[i]) continue;
        connectedCount++;
        if (world.pTeam[i] >= 4) needExtTeams = true;
      }
      const extCount = needExtTeams ? connectedCount : 0;
      if (teamCount > 0 || extCount > 0) {
        const neededBytes = 1 + teamCount * 4 + 1 + extCount * 2;
        if (o + neededBytes <= TX_SNAP_BUF.byteLength) {
          v.setUint8(o++, teamCount);
          for (let t = 0; t < teamCount; t++) {
            v.setInt32(o, world.teamScores[t], true);
            o += 4;
          }
          v.setUint8(o++, extCount);
          if (extCount > 0) {
            for (let i = 0; i < MAX_PLAYERS; i++) {
              if (!world.pConnected[i]) continue;
              v.setUint8(o++, i);
              v.setUint8(o++, world.pTeam[i] & 0xff);
            }
          }
        }
      }
    }
  }

  return TX_SNAP_U8.subarray(0, o);
}

// Smallest-three quaternion compression (6 bytes: 2-bit largest index + three signed 15-bit components in [-1/sqrt2, +1/sqrt2])
const INV_SQRT2 = Math.SQRT1_2;
const QUAT_PACK_SCRATCH = new Float32Array(4);
export function packSmallestThreeQuat(
  view: DataView,
  offset: number,
  qx: number, qy: number, qz: number, qw: number
): number {
  const invLen = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
  QUAT_PACK_SCRATCH[0] = qx * invLen;
  QUAT_PACK_SCRATCH[1] = qy * invLen;
  QUAT_PACK_SCRATCH[2] = qz * invLen;
  QUAT_PACK_SCRATCH[3] = qw * invLen;
  let maxIdx = 0;
  let maxAbs = Math.abs(QUAT_PACK_SCRATCH[0]);
  for (let i = 1; i < 4; i++) {
    const a = Math.abs(QUAT_PACK_SCRATCH[i]);
    if (a > maxAbs) { maxAbs = a; maxIdx = i; }
  }
  const sign = QUAT_PACK_SCRATCH[maxIdx] < 0 ? -1 : 1;
  let c0 = 0, c1 = 0, c2 = 0;
  let k = 0;
  for (let i = 0; i < 4; i++) {
    if (i === maxIdx) continue;
    const v = Math.max(-INV_SQRT2, Math.min(INV_SQRT2, QUAT_PACK_SCRATCH[i] * sign));
    const q15 = Math.round(((v / INV_SQRT2) * 0.5 + 0.5) * 16383); // 14-bit unsigned [0..16383]
    if (k === 0) c0 = q15;
    else if (k === 1) c1 = q15;
    else c2 = q15;
    k++;
  }
  // Pack 2-bit maxIdx + 14-bit c0 into uint16, c1 into uint16, c2 into uint16 (6 bytes total)
  view.setUint16(offset, ((maxIdx & 3) << 14) | (c0 & 0x3fff), true);
  view.setUint16(offset + 2, c1 & 0x3fff, true);
  view.setUint16(offset + 4, c2 & 0x3fff, true);
  return offset + 6;
}

export function unpackSmallestThreeQuat(
  view: DataView,
  offset: number,
  out: Float32Array,
  outOffset: number
): number {
  const w0 = view.getUint16(offset, true);
  const w1 = view.getUint16(offset + 2, true);
  const w2 = view.getUint16(offset + 4, true);
  const maxIdx = (w0 >>> 14) & 3;
  const v0 = (((w0 & 0x3fff) / 16383) * 2 - 1) * INV_SQRT2;
  const v1 = (((w1 & 0x3fff) / 16383) * 2 - 1) * INV_SQRT2;
  const v2 = (((w2 & 0x3fff) / 16383) * 2 - 1) * INV_SQRT2;
  const sumSq = v0 * v0 + v1 * v1 + v2 * v2;
  const largest = Math.sqrt(Math.max(0, 1 - sumSq));
  if (maxIdx === 0) {
    out[outOffset] = largest; out[outOffset + 1] = v0; out[outOffset + 2] = v1; out[outOffset + 3] = v2;
  } else if (maxIdx === 1) {
    out[outOffset] = v0; out[outOffset + 1] = largest; out[outOffset + 2] = v1; out[outOffset + 3] = v2;
  } else if (maxIdx === 2) {
    out[outOffset] = v0; out[outOffset + 1] = v1; out[outOffset + 2] = largest; out[outOffset + 3] = v2;
  } else {
    out[outOffset] = v0; out[outOffset + 1] = v1; out[outOffset + 2] = v2; out[outOffset + 3] = largest;
  }
  return offset + 6;
}

export function encodeChatPacket(slot: number, text: string): Uint8Array<ArrayBuffer> {
  const bytes = encodeUtf8Max(text, 180, 255);
  TX_EVENT_VIEW.setUint8(0, PKT_CHAT);
  TX_EVENT_VIEW.setUint8(1, slot);
  TX_EVENT_VIEW.setUint8(2, bytes.length);
  TX_EVENT_U8.set(bytes, 3);
  return TX_EVENT_U8.subarray(0, 3 + bytes.length);
}

export function encodeJoinPacket(name: string, preset: number, avatar?: AvatarConfig): Uint8Array<ArrayBuffer> {
  const bytes = encodeUtf8Max(name, 20, 255);
  TX_EVENT_VIEW.setUint8(0, PKT_JOIN);
  TX_EVENT_VIEW.setUint8(1, preset);
  TX_EVENT_VIEW.setUint8(2, bytes.length);
  TX_EVENT_U8.set(bytes, 3);
  let o = 3 + bytes.length;
  if (avatar) {
    TX_EVENT_VIEW.setUint8(o++, 1);
    packAvatarBytes(avatar, TX_EVENT_U8, o);
    o += AVATAR_BYTES;
  } else {
    TX_EVENT_VIEW.setUint8(o++, 0);
  }
  return TX_EVENT_U8.subarray(0, o);
}

const TX_TSHIRT_BUF = new ArrayBuffer(2 + SHIRT_MAX_PX);
const TX_TSHIRT_U8 = new Uint8Array(TX_TSHIRT_BUF);
// [0xFD, slot, ...reply]: must fit the largest reply (a 32×32 shirt packet)
const TX_WS_UNICAST_BUF = new ArrayBuffer(Math.max(520, 4 + SHIRT_MAX_PX));
const TX_WS_UNICAST_U8 = new Uint8Array(TX_WS_UNICAST_BUF);

export function encodeCustomTShirtPacket(slot: number, pixels: ArrayLike<number> | null): Uint8Array<ArrayBuffer> {
  TX_TSHIRT_U8[0] = PKT_CUSTOM_TSHIRT;
  TX_TSHIRT_U8[1] = slot;
  const res = pixels ? shirtRes(pixels.length) : 0;
  if (pixels && res) {
    for (let i = 0; i < res * res; i++) TX_TSHIRT_U8[2 + i] = pixels[i] | 0;
    return TX_TSHIRT_U8.subarray(0, 2 + res * res);
  }
  TX_TSHIRT_U8.fill(0, 2, 258);
  return TX_TSHIRT_U8.subarray(0, 258);
}

export function encodeAvatarPacket(slot: number, avatar: AvatarConfig, name?: string): Uint8Array<ArrayBuffer> {
  TX_EVENT_VIEW.setUint8(0, PKT_AVATAR);
  TX_EVENT_VIEW.setUint8(1, slot);
  packAvatarBytes(avatar, TX_EVENT_U8, 2);
  let o = 2 + AVATAR_BYTES;
  if (name) {
    const nb = encodeUtf8Max(name, 24, 24);
    TX_EVENT_VIEW.setUint8(o++, nb.length);
    TX_EVENT_U8.set(nb, o);
    o += nb.length;
  }
  return TX_EVENT_U8.subarray(0, o);
}

export function encodeWelcomePacket(
  assignedSlot: number,
  mode: number,
  disaster: number,
  names: string[],
  avatars?: Uint8Array,
  disasterMapId = 0,
  roundId = 0
): Uint8Array<ArrayBuffer> {
  const hasAvatars = Boolean(avatars && avatars.length >= MAX_PLAYERS * AVATAR_BYTES);
  const encodedNames: Uint8Array[] = new Array(MAX_PLAYERS);
  let needed = 6 + (hasAvatars ? 1 + MAX_PLAYERS * AVATAR_BYTES : 0);
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const nb = encodeUtf8Max(names[i] || `P${i + 1}`, 24, 24);
    encodedNames[i] = nb;
    needed += 1 + nb.length;
  }
  if (needed > txWelcomeBuf.byteLength) {
    txWelcomeBuf = new ArrayBuffer(needed);
    txWelcomeView = new DataView(txWelcomeBuf);
    txWelcomeU8 = new Uint8Array(txWelcomeBuf);
  }
  let o = 0;
  txWelcomeView.setUint8(o++, PKT_WELCOME);
  txWelcomeView.setUint8(o++, assignedSlot);
  txWelcomeView.setUint8(o++, mode);
  txWelcomeView.setUint8(o++, disaster);
  txWelcomeView.setUint8(o++, disasterMapId);
  txWelcomeView.setUint8(o++, roundId & 0xff);
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const nb = encodedNames[i];
    txWelcomeView.setUint8(o++, nb.length);
    txWelcomeU8.set(nb, o);
    o += nb.length;
  }
  if (hasAvatars && avatars) {
    txWelcomeView.setUint8(o++, 1);
    txWelcomeU8.set(avatars.subarray(0, MAX_PLAYERS * AVATAR_BYTES), o);
    o += MAX_PLAYERS * AVATAR_BYTES;
  }
  return txWelcomeU8.subarray(0, o);
}

export function encodeRoundPacket(
  mode: number,
  disaster: number,
  winnerText: string,
  disasterMapId = 0,
  roundId = 0,
  disasterType2 = 0,
  disasterEvent = 0
): Uint8Array<ArrayBuffer> {
  const bytes = encodeUtf8Max(winnerText, 96, 255);
  TX_EVENT_VIEW.setUint8(0, PKT_ROUND);
  TX_EVENT_VIEW.setUint8(1, mode);
  TX_EVENT_VIEW.setUint8(2, disaster);
  TX_EVENT_VIEW.setUint8(3, disasterMapId);
  TX_EVENT_VIEW.setUint8(4, roundId & 0xff);
  TX_EVENT_VIEW.setUint8(5, disasterType2);
  TX_EVENT_VIEW.setUint8(6, disasterEvent);
  TX_EVENT_VIEW.setUint8(7, bytes.length);
  TX_EVENT_U8.set(bytes, 8);
  return TX_EVENT_U8.subarray(0, 8 + bytes.length);
}

export function encodeLeavePacket(): Uint8Array<ArrayBuffer> {
  TX_EVENT_VIEW.setUint8(0, PKT_LEAVE);
  return TX_EVENT_U8.subarray(0, 1);
}

export function encodeScriptHudPacket(kind: number, textA: string, textB = ''): Uint8Array<ArrayBuffer> {
  const bA = encodeUtf8Max(textA, 120, 255);
  const bB = encodeUtf8Max(textB, 64, 255);
  let o = 0;
  TX_EVENT_VIEW.setUint8(o++, PKT_SCRIPT_HUD);
  TX_EVENT_VIEW.setUint8(o++, kind);
  TX_EVENT_VIEW.setUint8(o++, bA.length);
  TX_EVENT_U8.set(bA, o); o += bA.length;
  TX_EVENT_VIEW.setUint8(o++, bB.length);
  TX_EVENT_U8.set(bB, o); o += bB.length;
  return TX_EVENT_U8.subarray(0, o);
}

/**
 * Bidirectional RemoteEvent packet (Client -> Server or Server -> Client).
 * targetSlot: 0xff = broadcast to all clients; 0..7 = specific player slot.
 */
export function encodeRemoteEventPacket(targetSlot: number, name: string, payload: string): Uint8Array<ArrayBuffer> {
  const bName = encodeUtf8Max(name, 48, 255);
  const bPay = encodeUtf8Max(payload, 160, 255);
  let o = 0;
  TX_EVENT_VIEW.setUint8(o++, PKT_REMOTE_EVENT);
  TX_EVENT_VIEW.setUint8(o++, targetSlot & 0xff);
  TX_EVENT_VIEW.setUint8(o++, bName.length);
  TX_EVENT_U8.set(bName, o); o += bName.length;
  TX_EVENT_VIEW.setUint8(o++, bPay.length);
  TX_EVENT_U8.set(bPay, o); o += bPay.length;
  return TX_EVENT_U8.subarray(0, o);
}

/** Server -> Client GUI state: a single op, or a snapshot of resolved elements (kind byte + UTF-8 JSON). */
export interface GuiSnapshotMsg { t: 'snapshot'; s: Record<string, GuiResolved> }
export type GuiWireMsg = GuiOp | GuiSnapshotMsg;

const GUI_PKT_MAX = 16 * 1024;
const GUI_ITEM_ID_MAX = 48;
const GUI_WIRE_TYPES: ReadonlySet<string> = new Set(['text', 'vis', 'bar', 'color', 'icon', 'move', 'gridAdd', 'gridRemove', 'gridClear', 'snapshot']);
const TEXT_DEC_STRICT = new TextDecoder('utf-8', { fatal: true });

export function encodeGuiOpPacket(msg: GuiWireMsg): Uint8Array<ArrayBuffer> {
  const body = TEXT_ENC.encode(JSON.stringify(msg));
  const out = new Uint8Array(body.length + 1);
  out[0] = PKT_GUI_OP;
  out.set(body, 1);
  return out;
}

// Splits a snapshot by element name so each packet stays under 16 KB. The client merges packets by name.
// A single element whose JSON alone exceeds 16 KB is sent as its own (oversized) packet.
export function encodeGuiSnapshotPackets(s: Record<string, GuiResolved>): Uint8Array<ArrayBuffer>[] {
  const out: Uint8Array<ArrayBuffer>[] = [];
  const parts: string[] = [];
  let partBytes = 0;
  const flush = () => {
    const body = TEXT_ENC.encode(`{"t":"snapshot","s":{${parts.join(',')}}}`);
    const pkt = new Uint8Array(body.length + 1);
    pkt[0] = PKT_GUI_OP;
    pkt.set(body, 1);
    out.push(pkt);
    parts.length = 0;
    partBytes = 0;
  };
  for (const name of Object.keys(s)) {
    const entryStr = `${JSON.stringify(name)}:${JSON.stringify(s[name])}`;
    // Upper-bound UTF-8 byte estimate for ASCII/BMP without re-encoding each entry
    const bytes = entryStr.length * 3 + 1;
    if (partBytes > 0 && partBytes + bytes > GUI_PKT_MAX - 64) {
      flush();
    }
    parts.push(entryStr);
    partBytes += bytes;
  }
  flush();
  return out;
}

// Returns null (never throws) for short buffers, bad UTF-8/JSON, non-objects and unknown `t`.
export function decodeGuiOpPacket(buf: Uint8Array): GuiWireMsg | null {
  try {
    if (buf.length < 2 || buf[0] !== PKT_GUI_OP) return null;
    const msg: unknown = JSON.parse(TEXT_DEC_STRICT.decode(buf.subarray(1)));
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
    const { t, s } = msg as { t?: unknown; s?: unknown };
    if (typeof t !== 'string' || !GUI_WIRE_TYPES.has(t)) return null;
    if (t === 'snapshot' && (typeof s !== 'object' || s === null || Array.isArray(s))) return null;
    return msg as GuiWireMsg;
  } catch {
    return null;
  }
}

// Server -> Client: [kind, slot, JSON(CharLook | null)]. The whole look of one slot, so packets are idempotent.
export function encodeCharLookPacket(slot: number, look: CharLook | null): Uint8Array<ArrayBuffer> {
  const body = TEXT_ENC.encode(JSON.stringify(look));
  const out = new Uint8Array(body.length + 2);
  out[0] = PKT_CHAR_LOOK;
  out[1] = slot;
  out.set(body, 2);
  return out;
}

// Never throws; sanitizes the look (wire data is a trust boundary).
export function decodeCharLookPacket(buf: Uint8Array): { slot: number; look: CharLook | null } | null {
  try {
    if (buf.length < 3 || buf[0] !== PKT_CHAR_LOOK || buf[1] >= MAX_PLAYERS) return null;
    const raw: unknown = JSON.parse(TEXT_DEC_STRICT.decode(buf.subarray(2)));
    if (raw === null) return { slot: buf[1], look: null };
    const look = sanitizeLook(raw);
    return look ? { slot: buf[1], look } : null;
  } catch {
    return null;
  }
}

// Client -> Server: kind, u16 name length, name, then an optional u16 item length + item id (absent = no item bytes).
export function encodeGuiClickPacket(name: string, itemId?: string): Uint8Array<ArrayBuffer> {
  const bName = TEXT_ENC.encode(name);
  const bItem = itemId === undefined ? null : TEXT_ENC.encode(itemId);
  const out = new Uint8Array(3 + bName.length + (bItem ? 2 + bItem.length : 0));
  const view = new DataView(out.buffer);
  let o = 0;
  out[o++] = PKT_GUI_CLICK;
  view.setUint16(o, bName.length, true); o += 2;
  out.set(bName, o); o += bName.length;
  if (bItem) {
    view.setUint16(o, bItem.length, true); o += 2;
    out.set(bItem, o);
  }
  return out;
}

export function decodeGuiClickPacket(buf: Uint8Array): { name: string; itemId?: string } | null {
  try {
    if (buf.length < 3 || buf[0] !== PKT_GUI_CLICK) return null;
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let o = 1;
    const nLen = view.getUint16(o, true); o += 2;
    if (o + nLen > buf.length) return null;
    const name = TEXT_DEC_STRICT.decode(buf.subarray(o, o + nLen)); o += nLen;
    if (name.length === 0 || name.length > GUI_LIMITS.maxName) return null;
    if (o === buf.length) return { name };
    if (o + 2 > buf.length) return null;
    const iLen = view.getUint16(o, true); o += 2;
    if (o + iLen !== buf.length) return null;
    const itemId = TEXT_DEC_STRICT.decode(buf.subarray(o, o + iLen));
    if (itemId.length > GUI_ITEM_ID_MAX) return null;
    return { name, itemId };
  } catch {
    return null;
  }
}

/**
 * Server -> Client replicated audio/fx packet:
 * fxKind: 1 = 3D built-in SFX (id, x, y, z), 2 = custom SFX (name), 3 = ambient layer (kindIdx, vol)
 */
export function encodeScriptFxPacket(
  fxKind: number,
  a: number,
  b: number,
  c: number,
  d: number,
  text = ''
): Uint8Array<ArrayBuffer> {
  const bText = encodeUtf8Max(text, 48, 255);
  let o = 0;
  TX_EVENT_VIEW.setUint8(o++, PKT_SCRIPT_FX);
  TX_EVENT_VIEW.setUint8(o++, fxKind & 0xff);
  TX_EVENT_VIEW.setFloat32(o, a, true); o += 4;
  TX_EVENT_VIEW.setFloat32(o, b, true); o += 4;
  TX_EVENT_VIEW.setFloat32(o, c, true); o += 4;
  TX_EVENT_VIEW.setFloat32(o, d, true); o += 4;
  TX_EVENT_VIEW.setUint8(o++, bText.length);
  TX_EVENT_U8.set(bText, o); o += bText.length;
  return TX_EVENT_U8.subarray(0, o);
}

export function encodePingPacket(tsMs: number, rttMs = 0): Uint8Array<ArrayBuffer> {
  TX_EVENT_VIEW.setUint8(0, PKT_PING);
  TX_EVENT_VIEW.setFloat64(1, tsMs, true);
  if (rttMs > 0) {
    TX_EVENT_VIEW.setUint16(9, Math.max(0, Math.min(65535, Math.round(rttMs))), true);
    return TX_EVENT_U8.subarray(0, 11);
  }
  return TX_EVENT_U8.subarray(0, 9);
}

export function encodePongPacket(tsMs: number): Uint8Array<ArrayBuffer> {
  TX_EVENT_VIEW.setUint8(0, PKT_PONG);
  TX_EVENT_VIEW.setFloat64(1, tsMs, true);
  return TX_EVENT_U8.subarray(0, 9);
}

export function encodeClickBrickPacket(brickIdx: number): Uint8Array<ArrayBuffer> {
  TX_EVENT_VIEW.setUint8(0, PKT_CLICK_BRICK);
  TX_EVENT_VIEW.setUint16(1, Math.max(0, Math.min(65535, brickIdx | 0)), true);
  return TX_EVENT_U8.subarray(0, 3);
}

export interface TagOpEntry {
  op: number;
  tag: string;
  a: number;
  b: number;
  c: number;
}

/**
 * Encodes batched atomic tag operations (e.g. toggling 360+ GIF/video frame bricks in ~10 bytes)
 * into <= 4096-byte PKT_TAG_OP packets so multi-thousand-brick animations run at full script FPS online.
 */
export function encodeTagOpsPackets(ops: readonly TagOpEntry[]): Uint8Array<ArrayBuffer>[] {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  if (ops.length === 0) return chunks;
  let o = 3;
  let count = 0;
  TX_TAG_OP_VIEW.setUint8(0, PKT_TAG_OP);

  for (let i = 0; i < ops.length; i++) {
    const e = ops[i];
    const tagStr = e.tag.length > 32 ? e.tag.slice(0, 32) : e.tag;
    const tbLen = TEXT_ENC.encodeInto(tagStr, TX_TAG_NAME_BUF).written;
    const payloadLen = e.op === TAG_OP_COLOR ? 3 : (e.op === TAG_OP_MOVE || e.op === TAG_OP_POS || e.op === TAG_OP_SCALE) ? 12 : 1;
    const entryLen = 2 + tbLen + payloadLen;
    if (count > 0 && o + entryLen > TX_TAG_OP_BUF.byteLength) {
      TX_TAG_OP_VIEW.setUint16(1, count, true);
      chunks.push(TX_TAG_OP_U8.slice(0, o));
      o = 3;
      count = 0;
      TX_TAG_OP_VIEW.setUint8(0, PKT_TAG_OP);
    }
    TX_TAG_OP_VIEW.setUint8(o++, e.op & 0xff);
    TX_TAG_OP_VIEW.setUint8(o++, tbLen);
    TX_TAG_OP_U8.set(TX_TAG_NAME_BUF.subarray(0, tbLen), o);
    o += tbLen;
    if (e.op === TAG_OP_COLOR) {
      TX_TAG_OP_VIEW.setUint8(o++, Math.max(0, Math.min(255, Math.round(e.a * 255))));
      TX_TAG_OP_VIEW.setUint8(o++, Math.max(0, Math.min(255, Math.round(e.b * 255))));
      TX_TAG_OP_VIEW.setUint8(o++, Math.max(0, Math.min(255, Math.round(e.c * 255))));
    } else if (e.op === TAG_OP_MOVE || e.op === TAG_OP_POS || e.op === TAG_OP_SCALE) {
      TX_TAG_OP_VIEW.setFloat32(o, e.a, true); o += 4;
      TX_TAG_OP_VIEW.setFloat32(o, e.b, true); o += 4;
      TX_TAG_OP_VIEW.setFloat32(o, e.c, true); o += 4;
    } else if (e.op === TAG_OP_ALPHA) {
      TX_TAG_OP_VIEW.setUint8(o++, Math.max(0, Math.min(255, Math.round(e.a * 255))));
    } else if (e.op === TAG_OP_MAT) {
      TX_TAG_OP_VIEW.setUint8(o++, Math.max(0, Math.min(MAT_MAX, Math.round(e.a))));
    } else if (e.op === TAG_OP_ROTATE) {
      TX_TAG_OP_VIEW.setUint8(o++, ((Math.round(e.a) % 4) + 4) & 3);
    } else {
      TX_TAG_OP_VIEW.setUint8(o++, e.a ? 1 : 0);
    }
    count++;
  }

  if (count > 0) {
    TX_TAG_OP_VIEW.setUint16(1, count, true);
    chunks.push(TX_TAG_OP_U8.slice(0, o));
  }
  return chunks;
}

export function encodeTagOpsPacket(ops: readonly TagOpEntry[]): Uint8Array<ArrayBuffer> {
  const chunks = encodeTagOpsPackets(ops);
  return chunks.length > 0 ? chunks[0] : TX_TAG_OP_U8.subarray(0, 0);
}

export function applyTagOpsPacket(view: DataView, u8: Uint8Array, world: WorldState): number {
  if (u8.length < 3 || view.getUint8(0) !== PKT_TAG_OP) return 0;
  const count = view.getUint16(1, true);
  let o = 3;
  let applied = 0;

  for (let k = 0; k < count && o + 2 <= u8.length; k++) {
    const op = view.getUint8(o++);
    const tagLen = view.getUint8(o++);
    if (o + tagLen > u8.length) break;
    const tag = TEXT_DEC.decode(u8.subarray(o, o + tagLen));
    o += tagLen;

    let a = 0, b = 0, c = 0;
    if (op === TAG_OP_COLOR) {
      if (o + 3 > u8.length) break;
      a = view.getUint8(o++) / 255;
      b = view.getUint8(o++) / 255;
      c = view.getUint8(o++) / 255;
    } else if (op === TAG_OP_MOVE || op === TAG_OP_POS || op === TAG_OP_SCALE) {
      if (o + 12 > u8.length) break;
      a = view.getFloat32(o, true); o += 4;
      b = view.getFloat32(o, true); o += 4;
      c = view.getFloat32(o, true); o += 4;
      if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) continue;
    } else if (op === TAG_OP_ALPHA) {
      if (o + 1 > u8.length) break;
      a = view.getUint8(o++) / 255;
    } else if (op === TAG_OP_MAT || op === TAG_OP_ROTATE) {
      if (o + 1 > u8.length) break;
      a = view.getUint8(o++);
    } else {
      if (o + 1 > u8.length) break;
      a = view.getUint8(o++) ? 1 : 0;
    }

    const list = world.getBricksByTag(tag);
    for (let i = 0; i < list.length; i++) {
      const idx = list[i];
      if (op === TAG_OP_ACTIVE) {
        world.setBrickActive(idx, a ? 1 : 0, true);
      } else if (op === TAG_OP_COLOR) {
        world.bColR[idx] = a; world.bColG[idx] = b; world.bColB[idx] = c;
      } else if (op === TAG_OP_ALPHA) {
        world.bAlpha[idx] = a;
      } else if (op === TAG_OP_SOLID) {
        if (a) world.bFlags[idx] |= BF_SOLID;
        else world.bFlags[idx] &= ~BF_SOLID;
        world.updateBrickInGrid(idx);
        world.physicsBackend?.setBrickSolid?.(idx, !!a);
      } else if (op === TAG_OP_MOVE) {
        world.bPosX[idx] += a; world.bPosY[idx] += b; world.bPosZ[idx] += c;
        world.updateBrickInGrid(idx);
        world.physicsBackend?.updateBrickTransform?.(world, idx);
      } else if (op === TAG_OP_POS) {
        world.bPosX[idx] = a; world.bPosY[idx] = b; world.bPosZ[idx] = c;
        world.updateBrickInGrid(idx);
        world.physicsBackend?.updateBrickTransform?.(world, idx);
      } else if (op === TAG_OP_ANCHORED) {
        if (a) {
          world.bFlags[idx] &= ~BF_DYNAMIC;
          world.bAwake[idx] = 0;
          world.bVelX[idx] = 0; world.bVelY[idx] = 0; world.bVelZ[idx] = 0;
        } else {
          world.bFlags[idx] |= BF_DYNAMIC | BF_SOLID;
          world.updateBrickInGrid(idx);
        }
        world.syncBrickBehaviorLists(idx);
        world.physicsBackend?.setBrickAnchored(world, idx, !!a);
      } else if (op === TAG_OP_KILL) {
        if (a) world.bFlags[idx] |= BF_KILL;
        else world.bFlags[idx] &= ~BF_KILL;
      } else if (op === TAG_OP_MAT) {
        world.bMat[idx] = Math.max(0, Math.min(MAT_MAX, a | 0));
      } else if (op === TAG_OP_SCALE) {
        world.bHalfX[idx] = Math.max(0.1, a * 0.5);
        world.bHalfY[idx] = Math.max(0.1, b * 0.5);
        world.bHalfZ[idx] = Math.max(0.1, c * 0.5);
        world.updateBrickInGrid(idx);
        world.physicsBackend?.updateBrickSize?.(world, idx);
      } else if (op === TAG_OP_ROTATE) {
        world.setBrickRotation(idx, ((world.bRotY[idx] || 0) + a) & 3);
        world.updateBrickInGrid(idx);
      }
    }
    if (list.length > 0) world.markRenderStaticDirty();
    applied++;
  }
  return applied;
}

/**
 * Preallocated Snapshot Interpolation Ring Buffer (100 ms interpolation window).
 */
export class SnapshotInterpolator {
  private readonly times = new Float64Array(SNAP_RING_SIZE);
  private readonly pX = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pY = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pZ = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pVx = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pVy = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pVz = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pYaw = new Float32Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pPresent = new Uint8Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private readonly pAliveSnap = new Uint8Array(SNAP_RING_SIZE * MAX_PLAYERS);
  private head = 0;
  private count = 0;
  private lastArrivalMs = -1;
  private emaIntervalMs = 0;
  public emaJitterMs = (INTERP_DELAY_MS - 50) / 2.5;
  public adaptiveDelayMs = INTERP_DELAY_MS;

  public getInterpDelayMs(): number {
    return this.adaptiveDelayMs;
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
    this.pPresent.fill(0);
    this.lastArrivalMs = -1;
    this.emaIntervalMs = 0;
    this.emaJitterMs = (INTERP_DELAY_MS - 50) / 2.5;
    this.adaptiveDelayMs = INTERP_DELAY_MS;
  }

  public pushSnapshot(nowMs: number, world: WorldState): void {
    if (this.lastArrivalMs >= 0) {
      const dt = nowMs - this.lastArrivalMs;
      if (dt > 0 && dt < 1000) {
        if (this.emaIntervalMs <= 0) {
          this.emaIntervalMs = dt;
        } else {
          const instJitter = Math.abs(dt - this.emaIntervalMs);
          this.emaIntervalMs += (dt - this.emaIntervalMs) * 0.15;
          const alpha = instJitter > this.emaJitterMs ? 0.25 : 0.15;
          this.emaJitterMs += (instJitter - this.emaJitterMs) * alpha;
          const target = 50 + 2.5 * this.emaJitterMs;
          this.adaptiveDelayMs = target < 48 ? 48 : target > 160 ? 160 : target;
        }
      }
    }
    this.lastArrivalMs = nowMs;
    const slot = this.head;
    this.head = (this.head + 1) % SNAP_RING_SIZE;
    if (this.count < SNAP_RING_SIZE) this.count++;
    this.times[slot] = nowMs;
    const base = slot * MAX_PLAYERS;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.pPresent[base + i] = world.pConnected[i];
      this.pAliveSnap[base + i] = world.pAlive[i];
      this.pX[base + i] = world.pPosX[i];
      this.pY[base + i] = world.pPosY[i];
      this.pZ[base + i] = world.pPosZ[i];
      this.pVx[base + i] = world.pVelX[i];
      this.pVy[base + i] = world.pVelY[i];
      this.pVz[base + i] = world.pVelZ[i];
      this.pYaw[base + i] = world.pYaw[i];
    }
  }

  /**
   * Smoothly interpolates remote players at (nowMs - INTERP_DELAY_MS) in-place,
   * with bounded damped velocity extrapolation (up to MAX_EXTRAP_MS = 150 ms) during snapshot jitter.
   */
  public sampleRemotePlayers(nowMs: number, localSlot: number, world: WorldState): void {
    if (this.count < 1) return;
    const renderTime = nowMs - this.adaptiveDelayMs;

    // Find newest snapshot <= renderTime and oldest > renderTime
    let idxA = -1;
    let idxB = -1;
    let tA = -1e18;
    let tB = 1e18;
    for (let k = 0; k < this.count; k++) {
      const s = (this.head - 1 - k + SNAP_RING_SIZE) % SNAP_RING_SIZE;
      const t = this.times[s];
      if (t <= renderTime && t > tA) {
        tA = t;
        idxA = s;
      }
      if (t > renderTime && t < tB) {
        tB = t;
        idxB = s;
      }
    }

    if (idxA >= 0 && idxB >= 0 && idxA !== idxB) {
      const span = Math.max(1, tB - tA);
      const alpha = Math.max(0, Math.min(1, (renderTime - tA) / span));
      const baseA = idxA * MAX_PLAYERS;
      const baseB = idxB * MAX_PLAYERS;
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (i === localSlot || !this.pPresent[baseA + i] || !this.pPresent[baseB + i]) continue;
        const dxT = this.pX[baseB + i] - this.pX[baseA + i];
        const dyT = this.pY[baseB + i] - this.pY[baseA + i];
        const dzT = this.pZ[baseB + i] - this.pZ[baseA + i];
        const respawned = this.pAliveSnap[baseA + i] === 0 && this.pAliveSnap[baseB + i] === 1;
        if (respawned || dxT * dxT + dyT * dyT + dzT * dzT > 196) {
          world.pPosX[i] = this.pX[baseB + i];
          world.pPosY[i] = this.pY[baseB + i];
          world.pPosZ[i] = this.pZ[baseB + i];
          world.pVelX[i] = this.pVx[baseB + i];
          world.pVelY[i] = this.pVy[baseB + i];
          world.pVelZ[i] = this.pVz[baseB + i];
          world.pYaw[i] = this.pYaw[baseB + i];
          continue;
        }
        world.pPosX[i] = this.pX[baseA + i] + dxT * alpha;
        world.pPosY[i] = this.pY[baseA + i] + dyT * alpha;
        world.pPosZ[i] = this.pZ[baseA + i] + dzT * alpha;
        world.pYaw[i] = lerpAngle(this.pYaw[baseA + i], this.pYaw[baseB + i], alpha);
      }
      return;
    }

    // Bounded damped extrapolation when renderTime runs past the newest snapshot (jitter > INTERP_DELAY_MS)
    if (idxA >= 0 && idxB < 0) {
      const rawExtrapMs = renderTime - tA;
      if (rawExtrapMs <= 0) return;
      const extrapMs = Math.min(MAX_EXTRAP_MS, rawExtrapMs);
      const damping = 1 - 0.5 * (extrapMs / MAX_EXTRAP_MS);
      const dtEff = (extrapMs * 0.001) * damping;
      const baseA = idxA * MAX_PLAYERS;

      // Find second-newest snapshot for finite-difference velocity fallback
      let idxPrev = -1;
      let tPrev = -1e18;
      for (let k = 0; k < this.count; k++) {
        const s = (this.head - 1 - k + SNAP_RING_SIZE) % SNAP_RING_SIZE;
        if (s === idxA) continue;
        const t = this.times[s];
        if (t < tA && t > tPrev) {
          tPrev = t;
          idxPrev = s;
        }
      }
      const basePrev = idxPrev >= 0 ? idxPrev * MAX_PLAYERS : -1;
      const invDtPrev = idxPrev >= 0 && tA - tPrev >= 1 ? 1000 / (tA - tPrev) : 0;

      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (i === localSlot || !this.pPresent[baseA + i]) continue;
        let vx = this.pVx[baseA + i];
        let vy = this.pVy[baseA + i];
        let vz = this.pVz[baseA + i];
        if (vx === 0 && vy === 0 && vz === 0 && basePrev >= 0 && invDtPrev > 0 && this.pPresent[basePrev + i]) {
          const fvx = (this.pX[baseA + i] - this.pX[basePrev + i]) * invDtPrev;
          const fvy = (this.pY[baseA + i] - this.pY[basePrev + i]) * invDtPrev;
          const fvz = (this.pZ[baseA + i] - this.pZ[basePrev + i]) * invDtPrev;
          if (fvx * fvx + fvy * fvy + fvz * fvz <= 10000) {
            vx = fvx; vy = fvy; vz = fvz;
          }
        }
        world.pPosX[i] = this.pX[baseA + i] + vx * dtEff;
        world.pPosY[i] = this.pY[baseA + i] + vy * dtEff;
        world.pPosZ[i] = this.pZ[baseA + i] + vz * dtEff;
        world.pYaw[i] = this.pYaw[baseA + i];
      }
    }
  }
}

const MAX_INTERP_DYN = 256;

/**
 * Zero-allocation client-side interpolator for BF_DYNAMIC rigid bodies and VehicleSeat chassis.
 * Smooths 20 Hz server physics snapshots to 60–144+ Hz monitor refresh rates using shortest-path
 * quaternion nlerp, and restores authoritative state immediately after rendering.
 */
export class DynamicBodyInterpolator {
  private readonly lookup = new Int16Array(MAX_BRICKS).fill(-1);
  private readonly brickIdx = new Uint16Array(MAX_INTERP_DYN);
  private readonly tPrev = new Float64Array(MAX_INTERP_DYN);
  private readonly tCurr = new Float64Array(MAX_INTERP_DYN);
  private readonly prevPos = new Float32Array(MAX_INTERP_DYN * 3);
  private readonly currPos = new Float32Array(MAX_INTERP_DYN * 3);
  private readonly prevQuat = new Float32Array(MAX_INTERP_DYN * 4);
  private readonly currQuat = new Float32Array(MAX_INTERP_DYN * 4);
  private readonly savedPos = new Float32Array(MAX_INTERP_DYN * 3);
  private readonly savedQuat = new Float32Array(MAX_INTERP_DYN * 4);
  private readonly savedValid = new Uint8Array(MAX_INTERP_DYN);
  private readonly spanMs = new Float32Array(MAX_INTERP_DYN);
  public count = 0;
  private applied = false;
  private readonly seatedSlots = new Int8Array(MAX_PLAYERS);
  private readonly savedSeatX = new Float32Array(MAX_PLAYERS);
  private readonly savedSeatY = new Float32Array(MAX_PLAYERS);
  private readonly savedSeatZ = new Float32Array(MAX_PLAYERS);
  private seatedCount = 0;
  private lastRenderMs = 0;

  private evictSlot(slot: number): void {
    const evictedIdx = this.brickIdx[slot];
    this.lookup[evictedIdx] = -1;
    const last = --this.count;
    if (slot === last) return;
    const movedIdx = this.brickIdx[last];
    this.brickIdx[slot] = movedIdx;
    this.lookup[movedIdx] = slot;
    this.tPrev[slot] = this.tPrev[last];
    this.tCurr[slot] = this.tCurr[last];
    this.spanMs[slot] = this.spanMs[last];
    this.savedValid[slot] = this.savedValid[last];
    const sp3 = slot * 3, lp3 = last * 3;
    this.prevPos[sp3] = this.prevPos[lp3];
    this.prevPos[sp3 + 1] = this.prevPos[lp3 + 1];
    this.prevPos[sp3 + 2] = this.prevPos[lp3 + 2];
    this.currPos[sp3] = this.currPos[lp3];
    this.currPos[sp3 + 1] = this.currPos[lp3 + 1];
    this.currPos[sp3 + 2] = this.currPos[lp3 + 2];
    this.savedPos[sp3] = this.savedPos[lp3];
    this.savedPos[sp3 + 1] = this.savedPos[lp3 + 1];
    this.savedPos[sp3 + 2] = this.savedPos[lp3 + 2];
    const sq4 = slot * 4, lq4 = last * 4;
    this.prevQuat[sq4] = this.prevQuat[lq4];
    this.prevQuat[sq4 + 1] = this.prevQuat[lq4 + 1];
    this.prevQuat[sq4 + 2] = this.prevQuat[lq4 + 2];
    this.prevQuat[sq4 + 3] = this.prevQuat[lq4 + 3];
    this.currQuat[sq4] = this.currQuat[lq4];
    this.currQuat[sq4 + 1] = this.currQuat[lq4 + 1];
    this.currQuat[sq4 + 2] = this.currQuat[lq4 + 2];
    this.currQuat[sq4 + 3] = this.currQuat[lq4 + 3];
    this.savedQuat[sq4] = this.savedQuat[lq4];
    this.savedQuat[sq4 + 1] = this.savedQuat[lq4 + 1];
    this.savedQuat[sq4 + 2] = this.savedQuat[lq4 + 2];
    this.savedQuat[sq4 + 3] = this.savedQuat[lq4 + 3];
  }

  public clear(): void {
    for (let k = 0; k < this.count; k++) {
      this.lookup[this.brickIdx[k]] = -1;
    }
    this.count = 0;
    this.applied = false;
    this.seatedCount = 0;
  }

  public pushDynamicBody(
    idx: number,
    nowMs: number,
    x: number, y: number, z: number,
    qx: number, qy: number, qz: number, qw: number
  ): void {
    if (idx < 0 || idx >= MAX_BRICKS) return;
    let slot = this.lookup[idx];
    if (slot < 0) {
      if (this.count >= MAX_INTERP_DYN) {
        // Evict stalest entry (oldest tCurr) so the 256-slot table never saturates permanently
        let victim = 0;
        let oldest = this.tCurr[0];
        for (let k = 1; k < this.count; k++) {
          if (this.tCurr[k] < oldest) {
            oldest = this.tCurr[k];
            victim = k;
          }
        }
        this.lookup[this.brickIdx[victim]] = -1;
        slot = victim;
      } else {
        slot = this.count++;
      }
      this.lookup[idx] = slot;
      this.brickIdx[slot] = idx;
      const p3 = slot * 3;
      const q4 = slot * 4;
      this.prevPos[p3] = x; this.prevPos[p3 + 1] = y; this.prevPos[p3 + 2] = z;
      this.currPos[p3] = x; this.currPos[p3 + 1] = y; this.currPos[p3 + 2] = z;
      this.prevQuat[q4] = qx; this.prevQuat[q4 + 1] = qy; this.prevQuat[q4 + 2] = qz; this.prevQuat[q4 + 3] = qw;
      this.currQuat[q4] = qx; this.currQuat[q4 + 1] = qy; this.currQuat[q4 + 2] = qz; this.currQuat[q4 + 3] = qw;
      this.tPrev[slot] = nowMs;
      this.tCurr[slot] = nowMs;
      this.spanMs[slot] = 0;
      return;
    }

    const p3 = slot * 3;
    const q4 = slot * 4;
    const dx = x - this.currPos[p3];
    const dy = y - this.currPos[p3 + 1];
    const dz = z - this.currPos[p3 + 2];
    if (dx * dx + dy * dy + dz * dz > 400) {
      this.prevPos[p3] = x; this.prevPos[p3 + 1] = y; this.prevPos[p3 + 2] = z;
      this.currPos[p3] = x; this.currPos[p3 + 1] = y; this.currPos[p3 + 2] = z;
      this.prevQuat[q4] = qx; this.prevQuat[q4 + 1] = qy; this.prevQuat[q4 + 2] = qz; this.prevQuat[q4 + 3] = qw;
      this.currQuat[q4] = qx; this.currQuat[q4 + 1] = qy; this.currQuat[q4 + 2] = qz; this.currQuat[q4 + 3] = qw;
      this.tPrev[slot] = nowMs;
      this.tCurr[slot] = nowMs;
      this.spanMs[slot] = 0;
      return;
    }

    // TCP burst coalescing guard: never collapse prev -> curr into a zero-length snap when two snapshots arrive in <8ms
    const dtMs = nowMs - this.tCurr[slot];
    if (dtMs < 8) {
      this.currPos[p3] = x;
      this.currPos[p3 + 1] = y;
      this.currPos[p3 + 2] = z;
      this.currQuat[q4] = qx;
      this.currQuat[q4 + 1] = qy;
      this.currQuat[q4 + 2] = qz;
      this.currQuat[q4 + 3] = qw;
      this.tCurr[slot] = Math.max(nowMs, this.tPrev[slot] + 16);
      return;
    }

    this.prevPos[p3] = this.currPos[p3];
    this.prevPos[p3 + 1] = this.currPos[p3 + 1];
    this.prevPos[p3 + 2] = this.currPos[p3 + 2];
    this.prevQuat[q4] = this.currQuat[q4];
    this.prevQuat[q4 + 1] = this.currQuat[q4 + 1];
    this.prevQuat[q4 + 2] = this.currQuat[q4 + 2];
    this.prevQuat[q4 + 3] = this.currQuat[q4 + 3];
    this.tPrev[slot] = this.tCurr[slot];

    this.currPos[p3] = x;
    this.currPos[p3 + 1] = y;
    this.currPos[p3 + 2] = z;
    this.currQuat[q4] = qx;
    this.currQuat[q4 + 1] = qy;
    this.currQuat[q4 + 2] = qz;
    this.currQuat[q4 + 3] = qw;
    this.tCurr[slot] = nowMs;
    const clampedDt = Math.max(20, Math.min(120, dtMs));
    this.spanMs[slot] = this.spanMs[slot] > 0 ? this.spanMs[slot] * 0.7 + clampedDt * 0.3 : clampedDt;
  }

  public applyForRender(nowMs: number, world: WorldState, _localSlot = -1): boolean {
    this.lastRenderMs = nowMs;
    if (this.count === 0) return false;
    this.applied = true;
    this.seatedCount = 0;

    for (let k = 0; k < this.count; k++) {
      const idx = this.brickIdx[k];
      if (idx >= world.brickCount || !world.bActive[idx]) {
        this.savedValid[k] = 0;
        continue;
      }
      this.savedValid[k] = 1;
      const p3 = k * 3;
      const q4 = k * 4;
      const qo = idx * 4;

      const authX = world.bPosX[idx];
      const authY = world.bPosY[idx];
      const authZ = world.bPosZ[idx];
      this.savedPos[p3] = authX;
      this.savedPos[p3 + 1] = authY;
      this.savedPos[p3 + 2] = authZ;
      this.savedQuat[q4] = world.bQuat[qo];
      this.savedQuat[q4 + 1] = world.bQuat[qo + 1];
      this.savedQuat[q4 + 2] = world.bQuat[qo + 2];
      this.savedQuat[q4 + 3] = world.bQuat[qo + 3];

      const span = Math.max(20, Math.min(140, this.spanMs[k] || 34));
      if (nowMs - this.tCurr[k] > span + 50) {
        // Sleeping body: if moved via brick delta / script while asleep, yield to authoritative pose
        if (
          Math.abs(authX - this.currPos[p3]) > 0.05 ||
          Math.abs(authY - this.currPos[p3 + 1]) > 0.05 ||
          Math.abs(authZ - this.currPos[p3 + 2]) > 0.05
        ) {
          this.prevPos[p3] = authX; this.prevPos[p3 + 1] = authY; this.prevPos[p3 + 2] = authZ;
          this.currPos[p3] = authX; this.currPos[p3 + 1] = authY; this.currPos[p3 + 2] = authZ;
          this.prevQuat[q4] = this.savedQuat[q4]; this.prevQuat[q4 + 1] = this.savedQuat[q4 + 1];
          this.prevQuat[q4 + 2] = this.savedQuat[q4 + 2]; this.prevQuat[q4 + 3] = this.savedQuat[q4 + 3];
          this.currQuat[q4] = this.savedQuat[q4]; this.currQuat[q4 + 1] = this.savedQuat[q4 + 1];
          this.currQuat[q4 + 2] = this.savedQuat[q4 + 2]; this.currQuat[q4 + 3] = this.savedQuat[q4 + 3];
        }
      }

      const alpha = Math.max(0, Math.min(1, (nowMs - this.tCurr[k]) / span));

      const ix = this.prevPos[p3] + (this.currPos[p3] - this.prevPos[p3]) * alpha;
      const iy = this.prevPos[p3 + 1] + (this.currPos[p3 + 1] - this.prevPos[p3 + 1]) * alpha;
      const iz = this.prevPos[p3 + 2] + (this.currPos[p3 + 2] - this.prevPos[p3 + 2]) * alpha;

      const ax = this.prevQuat[q4];
      const ay = this.prevQuat[q4 + 1];
      const az = this.prevQuat[q4 + 2];
      const aw = this.prevQuat[q4 + 3];
      let bx = this.currQuat[q4];
      let by = this.currQuat[q4 + 1];
      let bz = this.currQuat[q4 + 2];
      let bw = this.currQuat[q4 + 3];
      if (ax * bx + ay * by + az * bz + aw * bw < 0) {
        bx = -bx; by = -by; bz = -bz; bw = -bw;
      }
      const rx = ax + (bx - ax) * alpha;
      const ry = ay + (by - ay) * alpha;
      const rz = az + (bz - az) * alpha;
      const rw = aw + (bw - aw) * alpha;
      const invLen = 1 / (Math.hypot(rx, ry, rz, rw) || 1);

      const nqx = rx * invLen;
      const nqy = ry * invLen;
      const nqz = rz * invLen;
      const nqw = rw * invLen;
      world.bPosX[idx] = ix;
      world.bPosY[idx] = iy;
      world.bPosZ[idx] = iz;
      world.bQuat[qo] = nqx;
      world.bQuat[qo + 1] = nqy;
      world.bQuat[qo + 2] = nqz;
      world.bQuat[qo + 3] = nqw;

      // Position every connected player seated on this interpolated brick directly on rotated up offset
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (!world.pConnected[p] || world.pSeatedBrick[p] !== idx) continue;
        const sc = this.seatedCount;
        if (sc < MAX_PLAYERS) {
          this.seatedSlots[sc] = p;
          this.savedSeatX[sc] = world.pPosX[p];
          this.savedSeatY[sc] = world.pPosY[p];
          this.savedSeatZ[sc] = world.pPosZ[p];
          this.seatedCount = sc + 1;
        }
        const upX = 2 * (nqx * nqy - nqw * nqz);
        const upY = 1 - 2 * (nqx * nqx + nqz * nqz);
        const upZ = 2 * (nqy * nqz + nqw * nqx);
        const upOff = world.bHalfY[idx] + 0.05;
        world.pPosX[p] = ix + upX * upOff;
        world.pPosY[p] = iy + upY * upOff;
        world.pPosZ[p] = iz + upZ * upOff;
      }
    }
    return true;
  }

  public restoreAfterRender(world: WorldState): void {
    if (!this.applied) return;
    this.applied = false;
    for (let k = 0; k < this.count; k++) {
      if (!this.savedValid[k]) continue;
      const idx = this.brickIdx[k];
      const p3 = k * 3;
      const q4 = k * 4;
      const qo = idx * 4;
      world.bPosX[idx] = this.savedPos[p3];
      world.bPosY[idx] = this.savedPos[p3 + 1];
      world.bPosZ[idx] = this.savedPos[p3 + 2];
      world.bQuat[qo] = this.savedQuat[q4];
      world.bQuat[qo + 1] = this.savedQuat[q4 + 1];
      world.bQuat[qo + 2] = this.savedQuat[q4 + 2];
      world.bQuat[qo + 3] = this.savedQuat[q4 + 3];
    }
    for (let k = 0; k < this.seatedCount; k++) {
      const p = this.seatedSlots[k];
      world.pPosX[p] = this.savedSeatX[k];
      world.pPosY[p] = this.savedSeatY[k];
      world.pPosZ[p] = this.savedSeatZ[k];
    }
    this.seatedCount = 0;
    // Evict inactive/destroyed or stale (>2s without snapshot update) bodies
    for (let k = this.count - 1; k >= 0; k--) {
      const idx = this.brickIdx[k];
      if (idx >= world.brickCount || !world.bActive[idx] || (this.lastRenderMs > 0 && this.lastRenderMs - this.tCurr[k] > 2000)) {
        this.evictSlot(k);
      }
    }
  }
}

/**
 * Zero-allocation client-side interpolator for rigid-body debris & ragdoll limbs (30 Hz -> 60-144+ Hz).
 */
export class DebrisInterpolator {
  private readonly active = new Uint8Array(MAX_DEBRIS);
  private readonly seen = new Uint8Array(MAX_DEBRIS);
  private readonly misses = new Uint8Array(MAX_DEBRIS);
  private readonly tPrev = new Float64Array(MAX_DEBRIS);
  private readonly tCurr = new Float64Array(MAX_DEBRIS);
  private readonly spanMs = new Float32Array(MAX_DEBRIS);
  private readonly prevPos = new Float32Array(MAX_DEBRIS * 3);
  private readonly currPos = new Float32Array(MAX_DEBRIS * 3);
  private readonly prevQuat = new Float32Array(MAX_DEBRIS * 4);
  private readonly currQuat = new Float32Array(MAX_DEBRIS * 4);
  private readonly savedPos = new Float32Array(MAX_DEBRIS * 3);
  private readonly savedQuat = new Float32Array(MAX_DEBRIS * 4);
  private readonly savedValid = new Uint8Array(MAX_DEBRIS);
  private applied = false;

  public clear(): void {
    this.active.fill(0);
    this.seen.fill(0);
    this.savedValid.fill(0);
    this.applied = false;
  }

  public beginSnapshot(): void {
    this.seen.fill(0);
  }

  public pushDebris(
    id: number,
    nowMs: number,
    x: number, y: number, z: number,
    qx: number, qy: number, qz: number, qw: number
  ): void {
    if (id < 0 || id >= MAX_DEBRIS) return;
    this.seen[id] = 1;
    const p3 = id * 3;
    const q4 = id * 4;
    if (!this.active[id]) {
      this.active[id] = 1;
      this.prevPos[p3] = x; this.prevPos[p3 + 1] = y; this.prevPos[p3 + 2] = z;
      this.currPos[p3] = x; this.currPos[p3 + 1] = y; this.currPos[p3 + 2] = z;
      this.prevQuat[q4] = qx; this.prevQuat[q4 + 1] = qy; this.prevQuat[q4 + 2] = qz; this.prevQuat[q4 + 3] = qw;
      this.currQuat[q4] = qx; this.currQuat[q4 + 1] = qy; this.currQuat[q4 + 2] = qz; this.currQuat[q4 + 3] = qw;
      this.tPrev[id] = nowMs;
      this.tCurr[id] = nowMs;
      this.spanMs[id] = 0;
      return;
    }

    const dx = x - this.currPos[p3];
    const dy = y - this.currPos[p3 + 1];
    const dz = z - this.currPos[p3 + 2];
    if (dx * dx + dy * dy + dz * dz > 400) {
      this.prevPos[p3] = x; this.prevPos[p3 + 1] = y; this.prevPos[p3 + 2] = z;
      this.currPos[p3] = x; this.currPos[p3 + 1] = y; this.currPos[p3 + 2] = z;
      this.prevQuat[q4] = qx; this.prevQuat[q4 + 1] = qy; this.prevQuat[q4 + 2] = qz; this.prevQuat[q4 + 3] = qw;
      this.currQuat[q4] = qx; this.currQuat[q4 + 1] = qy; this.currQuat[q4 + 2] = qz; this.currQuat[q4 + 3] = qw;
      this.tPrev[id] = nowMs;
      this.tCurr[id] = nowMs;
      this.spanMs[id] = 0;
      return;
    }

    const dtMs = nowMs - this.tCurr[id];
    if (dtMs < 8) {
      this.currPos[p3] = x;
      this.currPos[p3 + 1] = y;
      this.currPos[p3 + 2] = z;
      this.currQuat[q4] = qx;
      this.currQuat[q4 + 1] = qy;
      this.currQuat[q4 + 2] = qz;
      this.currQuat[q4 + 3] = qw;
      this.tCurr[id] = Math.max(nowMs, this.tPrev[id] + 16);
      return;
    }

    this.prevPos[p3] = this.currPos[p3];
    this.prevPos[p3 + 1] = this.currPos[p3 + 1];
    this.prevPos[p3 + 2] = this.currPos[p3 + 2];
    this.prevQuat[q4] = this.currQuat[q4];
    this.prevQuat[q4 + 1] = this.currQuat[q4 + 1];
    this.prevQuat[q4 + 2] = this.currQuat[q4 + 2];
    this.prevQuat[q4 + 3] = this.currQuat[q4 + 3];
    this.tPrev[id] = this.tCurr[id];

    this.currPos[p3] = x;
    this.currPos[p3 + 1] = y;
    this.currPos[p3 + 2] = z;
    this.currQuat[q4] = qx;
    this.currQuat[q4 + 1] = qy;
    this.currQuat[q4 + 2] = qz;
    this.currQuat[q4 + 3] = qw;
    this.tCurr[id] = nowMs;
    const clampedDt = Math.max(20, Math.min(120, dtMs));
    this.spanMs[id] = this.spanMs[id] > 0 ? this.spanMs[id] * 0.7 + clampedDt * 0.3 : clampedDt;
  }

  public endSnapshot(isPartial = false): void {
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!this.active[i]) continue;
      if (this.seen[i]) {
        this.misses[i] = 0;
      } else if (!isPartial || ++this.misses[i] >= 4) {
        this.active[i] = 0;
        this.misses[i] = 0;
      }
    }
  }

  public applyForRender(nowMs: number, world: WorldState): boolean {
    let any = false;
    this.savedValid.fill(0);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!world.dActive[i] || !this.active[i]) continue;
      any = true;
      this.applied = true;
      this.savedValid[i] = 1;
      const p3 = i * 3;
      const q4 = i * 4;
      this.savedPos[p3] = world.dPosX[i];
      this.savedPos[p3 + 1] = world.dPosY[i];
      this.savedPos[p3 + 2] = world.dPosZ[i];
      this.savedQuat[q4] = world.dQuat[q4];
      this.savedQuat[q4 + 1] = world.dQuat[q4 + 1];
      this.savedQuat[q4 + 2] = world.dQuat[q4 + 2];
      this.savedQuat[q4 + 3] = world.dQuat[q4 + 3];

      const span = Math.max(20, Math.min(140, this.spanMs[i] || 34));
      const alpha = Math.max(0, Math.min(1, (nowMs - this.tCurr[i]) / span));
      world.dPosX[i] = this.prevPos[p3] + (this.currPos[p3] - this.prevPos[p3]) * alpha;
      world.dPosY[i] = this.prevPos[p3 + 1] + (this.currPos[p3 + 1] - this.prevPos[p3 + 1]) * alpha;
      world.dPosZ[i] = this.prevPos[p3 + 2] + (this.currPos[p3 + 2] - this.prevPos[p3 + 2]) * alpha;

      const ax = this.prevQuat[q4];
      const ay = this.prevQuat[q4 + 1];
      const az = this.prevQuat[q4 + 2];
      const aw = this.prevQuat[q4 + 3];
      let bx = this.currQuat[q4];
      let by = this.currQuat[q4 + 1];
      let bz = this.currQuat[q4 + 2];
      let bw = this.currQuat[q4 + 3];
      if (ax * bx + ay * by + az * bz + aw * bw < 0) {
        bx = -bx; by = -by; bz = -bz; bw = -bw;
      }
      const rx = ax + (bx - ax) * alpha;
      const ry = ay + (by - ay) * alpha;
      const rz = az + (bz - az) * alpha;
      const rw = aw + (bw - aw) * alpha;
      const invLen = 1 / (Math.hypot(rx, ry, rz, rw) || 1);
      world.dQuat[q4] = rx * invLen;
      world.dQuat[q4 + 1] = ry * invLen;
      world.dQuat[q4 + 2] = rz * invLen;
      world.dQuat[q4 + 3] = rw * invLen;
    }
    return any;
  }

  public restoreAfterRender(world: WorldState): void {
    if (!this.applied) return;
    this.applied = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!this.savedValid[i]) continue;
      const p3 = i * 3;
      const q4 = i * 4;
      world.dPosX[i] = this.savedPos[p3];
      world.dPosY[i] = this.savedPos[p3 + 1];
      world.dPosZ[i] = this.savedPos[p3 + 2];
      world.dQuat[q4] = this.savedQuat[q4];
      world.dQuat[q4 + 1] = this.savedQuat[q4 + 1];
      world.dQuat[q4 + 2] = this.savedQuat[q4 + 2];
      world.dQuat[q4 + 3] = this.savedQuat[q4 + 3];
    }
    this.savedValid.fill(0);
  }
}

function projGravity(type: number): number {
  if (type === PROJ_BOMB) return GRAVITY * 0.7;
  if (type === PROJ_PELLET || type === PROJ_SNOWBALL) return GRAVITY * 0.45;
  if (type === PROJ_METEOR) return 18;
  if (type === PROJ_LAVA) return GRAVITY * 0.55;
  return 0;
}

const MAX_LOCAL_PRED_PROJ = 16;

/**
 * Zero-allocation 60-144+ Hz dead-reckoning & local-shot prediction handoff for projectiles.
 * Renders instant local tracer bullets on click without fighting snapshots, then smoothly hands off
 * to the authoritative server projectile once it arrives in PKT_SNAPSHOT.
 */
export class ProjectileInterpolator {
  private readonly srvActive = new Uint8Array(MAX_PROJECTILES);
  private readonly srvType = new Uint8Array(MAX_PROJECTILES);
  private readonly srvPos = new Float32Array(MAX_PROJECTILES * 3);
  private readonly srvVel = new Float32Array(MAX_PROJECTILES * 3);
  private readonly srvTimeMs = new Float64Array(MAX_PROJECTILES);
  private readonly srvErr = new Float32Array(MAX_PROJECTILES * 3);
  private readonly savedPos = new Float32Array(MAX_PROJECTILES * 3);
  private readonly savedValid = new Uint8Array(MAX_PROJECTILES);

  private readonly predActive = new Uint8Array(MAX_LOCAL_PRED_PROJ);
  private readonly predType = new Uint8Array(MAX_LOCAL_PRED_PROJ);
  private readonly predPos = new Float32Array(MAX_LOCAL_PRED_PROJ * 3);
  private readonly predVel = new Float32Array(MAX_LOCAL_PRED_PROJ * 3);
  private readonly predSpawnMs = new Float64Array(MAX_LOCAL_PRED_PROJ);
  private predCursor = 0;

  private readonly tempSlots = new Uint8Array(MAX_LOCAL_PRED_PROJ);
  private tempSlotCount = 0;
  private applied = false;

  public clear(): void {
    this.srvActive.fill(0);
    this.srvErr.fill(0);
    this.savedValid.fill(0);
    this.predActive.fill(0);
    this.predCursor = 0;
    this.tempSlotCount = 0;
    this.applied = false;
  }

  public spawnLocalPredicted(
    type: number,
    _owner: number,
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    nowMs: number
  ): void {
    const k = this.predCursor;
    this.predCursor = (k + 1) % MAX_LOCAL_PRED_PROJ;
    this.predActive[k] = 1;
    this.predType[k] = type;
    const p3 = k * 3;
    this.predPos[p3] = x; this.predPos[p3 + 1] = y; this.predPos[p3 + 2] = z;
    this.predVel[p3] = vx; this.predVel[p3 + 1] = vy; this.predVel[p3 + 2] = vz;
    this.predSpawnMs[k] = nowMs;
  }

  public onSnapshot(nowMs: number, world: WorldState, localSlot = -1): void {
    const projMisses = getSnapCursors(world).projSnapMisses;
    for (let id = 0; id < MAX_PROJECTILES; id++) {
      if (!world.prActive[id]) {
        this.srvActive[id] = 0;
        continue;
      }
      if (projMisses[id] > 0 && this.srvActive[id]) {
        continue;
      }
      const p3 = id * 3;
      const type = world.prType[id];
      const nx = world.prPosX[id];
      const ny = world.prPosY[id];
      const nz = world.prPosZ[id];
      const g = projGravity(type);

      if (this.srvActive[id] && this.srvType[id] === type) {
        const dtPrev = Math.max(0, Math.min(0.14, (nowMs - this.srvTimeMs[id]) / 1000));
        const decay = Math.exp(-18 * dtPrev);
        const vxOld = this.srvPos[p3] + this.srvVel[p3] * dtPrev + this.srvErr[p3] * decay;
        const vyOld = this.srvPos[p3 + 1] + this.srvVel[p3 + 1] * dtPrev - 0.5 * g * dtPrev * dtPrev + this.srvErr[p3 + 1] * decay;
        const vzOld = this.srvPos[p3 + 2] + this.srvVel[p3 + 2] * dtPrev + this.srvErr[p3 + 2] * decay;
        let ex = vxOld - nx;
        let ey = vyOld - ny;
        let ez = vzOld - nz;
        const mag = Math.hypot(ex, ey, ez);
        if (mag > 15) {
          ex = 0; ey = 0; ez = 0;
        } else if (mag > 12) {
          const s = 12 / mag;
          ex *= s; ey *= s; ez *= s;
        }
        this.srvErr[p3] = ex;
        this.srvErr[p3 + 1] = ey;
        this.srvErr[p3 + 2] = ez;
      } else {
        let ex = 0, ey = 0, ez = 0;
        if (localSlot >= 0 && world.prOwner[id] === localSlot) {
          // Match oldest local predicted projectile of the same type within 450ms for zero-blink handoff
          let bestK = -1;
          let bestSpawn = Infinity;
          for (let k = 0; k < MAX_LOCAL_PRED_PROJ; k++) {
            if (!this.predActive[k] || this.predType[k] !== type) continue;
            const ageMs = nowMs - this.predSpawnMs[k];
            if (ageMs < 0 || ageMs >= 450) continue;
            if (this.predSpawnMs[k] < bestSpawn) {
              bestSpawn = this.predSpawnMs[k];
              bestK = k;
            }
          }
          if (bestK >= 0) {
            const kp3 = bestK * 3;
            const pdt = Math.max(0, (nowMs - this.predSpawnMs[bestK]) / 1000);
            const px = this.predPos[kp3] + this.predVel[kp3] * pdt;
            const py = this.predPos[kp3 + 1] + this.predVel[kp3 + 1] * pdt - 0.5 * g * pdt * pdt;
            const pz = this.predPos[kp3 + 2] + this.predVel[kp3 + 2] * pdt;
            const dx = px - nx;
            const dy = py - ny;
            const dz = pz - nz;
            const dist = Math.hypot(dx, dy, dz);
            if (dist <= 20) {
              const scale = dist > 12 ? 12 / dist : 1;
              ex = dx * scale;
              ey = dy * scale;
              ez = dz * scale;
            }
            this.predActive[bestK] = 0;
          }
        }
        this.srvErr[p3] = ex;
        this.srvErr[p3 + 1] = ey;
        this.srvErr[p3 + 2] = ez;
      }

      this.srvActive[id] = 1;
      this.srvType[id] = type;
      this.srvPos[p3] = nx;
      this.srvPos[p3 + 1] = ny;
      this.srvPos[p3 + 2] = nz;
      this.srvVel[p3] = world.prVelX[id];
      this.srvVel[p3 + 1] = world.prVelY[id];
      this.srvVel[p3 + 2] = world.prVelZ[id];
      this.srvTimeMs[id] = nowMs;
    }
  }

  public applyForRender(nowMs: number, world: WorldState): boolean {
    let any = false;
    this.savedValid.fill(0);
    this.tempSlotCount = 0;

    for (let id = 0; id < MAX_PROJECTILES; id++) {
      if (!world.prActive[id] || !this.srvActive[id]) continue;
      any = true;
      this.applied = true;
      this.savedValid[id] = 1;
      const p3 = id * 3;
      this.savedPos[p3] = world.prPosX[id];
      this.savedPos[p3 + 1] = world.prPosY[id];
      this.savedPos[p3 + 2] = world.prPosZ[id];

      const dt = Math.max(0, Math.min(0.14, (nowMs - this.srvTimeMs[id]) / 1000));
      const decay = Math.exp(-18 * dt);
      const g = projGravity(world.prType[id]);
      world.prPosX[id] = this.srvPos[p3] + this.srvVel[p3] * dt + this.srvErr[p3] * decay;
      world.prPosY[id] = this.srvPos[p3 + 1] + this.srvVel[p3 + 1] * dt - 0.5 * g * dt * dt + this.srvErr[p3 + 1] * decay;
      world.prPosZ[id] = this.srvPos[p3 + 2] + this.srvVel[p3 + 2] * dt + this.srvErr[p3 + 2] * decay;
    }

    for (let k = 0; k < MAX_LOCAL_PRED_PROJ; k++) {
      if (!this.predActive[k]) continue;
      const pdt = (nowMs - this.predSpawnMs[k]) / 1000;
      if (pdt < 0 || pdt >= 0.45) {
        this.predActive[k] = 0;
        continue;
      }
      let freeSlot = -1;
      for (let s = MAX_PROJECTILES - 1; s >= 0; s--) {
        if (!world.prActive[s]) {
          freeSlot = s;
          break;
        }
      }
      if (freeSlot < 0) continue;
      any = true;
      this.applied = true;
      const kp3 = k * 3;
      const type = this.predType[k];
      const g = projGravity(type);
      world.prActive[freeSlot] = 1;
      world.prType[freeSlot] = type;
      world.prPosX[freeSlot] = this.predPos[kp3] + this.predVel[kp3] * pdt;
      world.prPosY[freeSlot] = this.predPos[kp3 + 1] + this.predVel[kp3 + 1] * pdt - 0.5 * g * pdt * pdt;
      world.prPosZ[freeSlot] = this.predPos[kp3 + 2] + this.predVel[kp3 + 2] * pdt;
      this.tempSlots[this.tempSlotCount++] = freeSlot;
    }

    return any;
  }

  public restoreAfterRender(world: WorldState): void {
    if (!this.applied) return;
    this.applied = false;
    for (let id = 0; id < MAX_PROJECTILES; id++) {
      if (!this.savedValid[id]) continue;
      const p3 = id * 3;
      world.prPosX[id] = this.savedPos[p3];
      world.prPosY[id] = this.savedPos[p3 + 1];
      world.prPosZ[id] = this.savedPos[p3 + 2];
    }
    this.savedValid.fill(0);
    for (let t = 0; t < this.tempSlotCount; t++) {
      world.prActive[this.tempSlots[t]] = 0;
    }
    this.tempSlotCount = 0;
  }
}

/**
 * Applies a received binary snapshot to a client WorldState (zero allocations).
 */
export function applySnapshotPacket(
  view: DataView,
  world: WorldState,
  localSlot: number,
  onModeChange?: (newMode: number, disaster: number, mapId: number, roundId: number) => void,
  forceSnapLocal = false,
  preserveLocalTool = false,
  histPos?: readonly [number, number, number] | null,
  appliedCorrOut?: [number, number, number],
  serverLocalStateOut?: Float32Array,
  onDynBody?: (idx: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number) => void,
  onDebris?: (id: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number) => void
): number {
  if (view.byteLength < 65) return 0;
  let o = 1;
  const mode = view.getUint8(o++);
  const phaseCode = view.getUint8(o++);
  const disaster = view.getUint8(o++);
  const tick = view.getUint32(o, true); o += 4;
  const ackSeq = view.getUint32(o, true); o += 4;
  world.roundTimer = view.getFloat32(o, true); o += 4;
  world.acidLevel = view.getFloat32(o, true); o += 4;
  world.tornadoX = view.getFloat32(o, true); o += 4;
  world.tornadoZ = view.getFloat32(o, true); o += 4;
  const mapId = view.getUint8(o++);
  const disaster2 = view.getUint8(o++);
  const disasterEvent = view.getUint8(o++);
  const disasterPhase = view.getUint8(o++);
  const graceTenths = view.getUint8(o++);
  const roundId = view.getUint8(o++);
  const tsFlags = view.getUint8(o++);
  const tsunamiX = view.getFloat32(o, true); o += 4;
  const windAngle = view.getFloat32(o, true); o += 4;
  const lx = view.getFloat32(o, true); o += 4;
  const ly = view.getFloat32(o, true); o += 4;
  const lz = view.getFloat32(o, true); o += 4;
  const lWarn = view.getFloat32(o, true); o += 4;
  const lFlash = view.getFloat32(o, true); o += 4;
  const atmosIdx = view.getUint8(o++);

  const needsReload = mode !== world.mode || (mode === MODE_DISASTER && (mapId !== world.disasterMapId || roundId !== world.roundId)) || (mode === MODE_HUB && world.standalonePlace && roundId !== world.roundId);
  if (needsReload && onModeChange) {
    onModeChange(mode, disaster, mapId, roundId);
    forceSnapLocal = true;
    getSnapCursors(world).projSnapMisses.fill(0);
  }

  world.tick = tick;
  if (tick > 0) {
    const srvSimTime = tick * (1 / 30);
    const dtSim = srvSimTime - world.simTime;
    if (forceSnapLocal || Math.abs(dtSim) > 0.5) {
      world.simTime = srvSimTime;
    } else if (Math.abs(dtSim) > 0.04) {
      world.simTime += dtSim * 0.25;
    }
  }
  world.roundPhase = phaseCode === 0 ? 'intermission' : phaseCode === 1 ? 'active' : 'ended';
  world.disasterType = disaster;
  world.disasterMapId = mapId;
  world.disasterType2 = disaster2;
  world.disasterEvent = disasterEvent;
  world.disasterPhase = disasterPhase;
  world.disasterGraceTimer = graceTenths / 10;
  world.roundId = roundId;
  world.tsunamiActive = tsFlags & 1;
  world.tsunamiDir = (tsFlags & 2) ? -1 : 1;
  world.disasterModeEnabled = (tsFlags & 4) !== 0;
  world.tsunamiX = tsunamiX;
  world.windAngle = windAngle;
  world.lightningX = lx;
  world.lightningY = ly;
  world.lightningZ = lz;
  world.lightningWarnTimer = lWarn;
  world.lightningStrikeFlash = lFlash;
  world.atmospherePreset = ATMOS_NET_LIST[atmosIdx] ?? '';
  if (mode === MODE_DISASTER || world.disasterModeEnabled) {
    world.applyDisasterEventModifiers();
  }

  const pCount = view.getUint8(o++);
  world.pConnected.fill(0);
  for (let k = 0; k < pCount && o + 33 <= view.byteLength; k++) {
    const slot = view.getUint8(o++);
    const flags = view.getUint8(o++);
    const preset = view.getUint8(o++);
    const hp = view.getUint16(o, true); o += 2;
    const maxHp = view.getUint16(o, true); o += 2;
    const px = view.getFloat32(o, true); o += 4;
    const py = view.getFloat32(o, true); o += 4;
    const pz = view.getFloat32(o, true); o += 4;
    const yaw = view.getInt16(o, true) / 1000; o += 2;
    const vx = view.getInt16(o, true) / 100; o += 2;
    const vy = view.getInt16(o, true) / 100; o += 2;
    const vz = view.getInt16(o, true) / 100; o += 2;
    const kos = view.getUint16(o, true); o += 2;
    const wins = view.getUint16(o, true); o += 2;
    const swing = view.getUint8(o++) / 200;
    const lunge = view.getUint8(o++) / 200;
    const flags2 = view.getUint8(o++);
    const pitch = view.getInt8(o++) / 80;

    if (slot >= MAX_PLAYERS) continue;
    const wasAlive = world.pAlive[slot];
    const prevHp = world.pHp[slot];
    world.pConnected[slot] = 1;
    world.pAlive[slot] = (flags & 1) ? 1 : 0;
    world.pIsBot[slot] = (flags & 2) ? 1 : 0;
    world.pEliminated[slot] = (flags & 4) ? 1 : 0;
    if (!(slot === localSlot && preserveLocalTool)) {
      world.pToolSlot[slot] = (preset >>> 4) & 15 || ((flags >>> 3) & 3);
    }
    world.pTeam[slot] = (flags >>> 5) & 3;
    world.pPreset[slot] = preset & 15;
    world.pHp[slot] = hp;
    world.pMaxHp[slot] = maxHp;
    world.pKos[slot] = kos;
    world.pWins[slot] = wins;
    world.pSwingTimer[slot] = swing;
    world.pLungeTimer[slot] = lunge;
    if (slot !== localSlot) {
      world.pClimbing[slot] = (flags2 & 1) ? 1 : 0;
      world.pSwimming[slot] = (flags2 & 2) ? 1 : 0;
      world.pPitch[slot] = pitch;
      const remoteEmote = (flags2 >>> 4) & 3;
      world.pEmote[slot] = remoteEmote;
      if (remoteEmote !== 0) {
        if (world.pEmoteTimer[slot] < 0.25) world.pEmoteTimer[slot] = 0.25;
      } else {
        world.pEmoteTimer[slot] = 0;
      }
    }
    if (flags2 & 8) {
      if (world.pSpawnProtect[slot] < 0.6) world.pSpawnProtect[slot] = 0.6;
    } else {
      world.pSpawnProtect[slot] = 0;
    }
    if ((wasAlive && world.pAlive[slot] && hp < prevHp) || (flags2 & 4)) {
      if (world.pHitFlash[slot] < 0.18) world.pHitFlash[slot] = 0.18;
    }

    if (slot === localSlot) {
      const srvGrounded = (flags & 128) ? 1 : 0;
      if (serverLocalStateOut) {
        serverLocalStateOut[0] = px;
        serverLocalStateOut[1] = py;
        serverLocalStateOut[2] = pz;
        serverLocalStateOut[3] = vx;
        serverLocalStateOut[4] = vy;
        serverLocalStateOut[5] = vz;
        serverLocalStateOut[6] = srvGrounded;
      }
      if (appliedCorrOut) { appliedCorrOut[0] = 0; appliedCorrOut[1] = 0; appliedCorrOut[2] = 0; }
      if (forceSnapLocal || !wasAlive || !world.pAlive[slot]) {
        world.pPosX[slot] = px;
        world.pPosY[slot] = py;
        world.pPosZ[slot] = pz;
        world.pVelX[slot] = vx;
        world.pVelY[slot] = vy;
        world.pVelZ[slot] = vz;
        world.pGrounded[slot] = srvGrounded;
        if (appliedCorrOut) { appliedCorrOut[0] = NaN; }
      } else if (serverLocalStateOut) {
        // Full Input Replay will reconcile from serverLocalStateOut in NetworkManager
      } else if (histPos) {
        // Exact ackSeq historical comparison (Valve/Roblox style):
        // Compare server(ackSeq) against client's OWN predicted position at ackSeq.
        // Zero jump yanking & zero post-stop skating even at 250ms+ RTT!
        const dx = px - histPos[0];
        const dy = py - histPos[1];
        const dz = pz - histPos[2];
        const errXZ = Math.hypot(dx, dz);
        const errY = Math.abs(dy);
        const err = Math.hypot(errXZ, errY);
        if (err > 8.0) {
          world.pPosX[slot] = px;
          world.pPosY[slot] = py;
          world.pPosZ[slot] = pz;
          world.pVelX[slot] = vx;
          world.pVelY[slot] = vy;
          world.pVelZ[slot] = vz;
          if (appliedCorrOut) { appliedCorrOut[0] = NaN; } // signal hard snap to clear history
        } else {
          let cx = 0, cy = 0, cz = 0;
          if (errXZ > 0.35) {
            cx = dx * 0.22;
            cz = dz * 0.22;
            world.pPosX[slot] += cx;
            world.pPosZ[slot] += cz;
          }
          if (errY > 0.45) {
            cy = dy * 0.22;
            world.pPosY[slot] += cy;
          }
          if (appliedCorrOut) { appliedCorrOut[0] = cx; appliedCorrOut[1] = cy; appliedCorrOut[2] = cz; }
        }
      } else {
        // Fallback when no ackSeq history entry exists (e.g., direct unit test or very high latency >2s)
        const isMovingLocal = Math.hypot(world.inMoveX[slot], world.inMoveZ[slot]) > 0.05;
        const targetPx = isMovingLocal ? px + vx * 0.14 : px;
        const targetPz = isMovingLocal ? pz + vz * 0.14 : pz;
        const errXZ = Math.hypot(targetPx - world.pPosX[slot], targetPz - world.pPosZ[slot]);
        const errY = Math.abs(py - world.pPosY[slot]);
        const err = Math.hypot(errXZ, errY);
        if (err > 12.0) {
          world.pPosX[slot] = px;
          world.pPosY[slot] = py;
          world.pPosZ[slot] = pz;
          world.pVelX[slot] = vx;
          world.pVelY[slot] = vy;
          world.pVelZ[slot] = vz;
        } else {
          const deadbandXZ = isMovingLocal ? 0.5 : 0.15;
          if (errXZ > deadbandXZ) {
            const blend = isMovingLocal ? 0.08 : 0.18;
            world.pPosX[slot] += (targetPx - world.pPosX[slot]) * blend;
            world.pPosZ[slot] += (targetPz - world.pPosZ[slot]) * blend;
          }
          if (errY > 0.55) {
            world.pPosY[slot] += (py - world.pPosY[slot]) * 0.14;
          }
        }
      }
    } else {
      world.pPosX[slot] = px;
      world.pPosY[slot] = py;
      world.pPosZ[slot] = pz;
      world.pYaw[slot] = yaw;
      world.pVelX[slot] = vx;
      world.pVelY[slot] = vy;
      world.pVelZ[slot] = vz;
      world.pGrounded[slot] = (flags & 128) ? 1 : 0;
    }
  }

  // Projectiles (preserve unseen slots for up to 4 snapshots when partial/capped to avoid 30 Hz flicker)
  if (o + 1 > view.byteLength) return ackSeq;
  const prCount = view.getUint8(o++);
  const projMisses = getSnapCursors(world).projSnapMisses;
  const isPartialProj = prCount >= MAX_SNAP_PROJ;
  if (!isPartialProj) {
    world.prActive.fill(0);
    projMisses.fill(0);
  } else {
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      if (world.prActive[i]) projMisses[i]++;
    }
  }
  for (let k = 0; k < prCount && o + 21 <= view.byteLength; k++) {
    const id = view.getUint8(o++);
    const type = view.getUint8(o++);
    const owner = view.getInt8(o++);
    const x = view.getFloat32(o, true); o += 4;
    const y = view.getFloat32(o, true); o += 4;
    const z = view.getFloat32(o, true); o += 4;
    const vx = view.getInt16(o, true) / 32; o += 2;
    const vy = view.getInt16(o, true) / 32; o += 2;
    const vz = view.getInt16(o, true) / 32; o += 2;
    if (id < MAX_PROJECTILES) {
      world.prActive[id] = 1;
      projMisses[id] = 0;
      world.prType[id] = type;
      world.prOwner[id] = owner;
      world.prPosX[id] = x;
      world.prPosY[id] = y;
      world.prPosZ[id] = z;
      world.prVelX[id] = vx;
      world.prVelY[id] = vy;
      world.prVelZ[id] = vz;
    }
  }
  if (isPartialProj) {
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      if (world.prActive[i] && projMisses[i] >= 4) {
        world.prActive[i] = 0;
        projMisses[i] = 0;
      }
    }
  }

  // Debris (24 bytes each; preserve unseen slots for up to 4 snapshots when partial/capped to avoid 30 Hz flicker)
  if (o + 1 > view.byteLength) return ackSeq;
  const dCount = view.getUint8(o++);
  const isPartialDebris = dCount >= MAX_SNAP_DEBRIS;
  if (!isPartialDebris) {
    world.dActive.fill(0);
    world.dSnapMisses.fill(0);
  } else {
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (world.dActive[i]) world.dSnapMisses[i]++;
    }
  }
  for (let k = 0; k < dCount && o + 24 <= view.byteLength; k++) {
    const lo = view.getUint8(o++);
    const hi = view.getUint8(o++);
    const id = lo | ((hi & 3) << 8);
    const ownerSlot = ((hi >>> 2) & 15) - 1;
    const isRagdoll = (hi & 64) ? 1 : 0;
    const x = unpackCoordInt16(view.getInt16(o, true)); o += 2;
    const y = unpackCoordInt16(view.getInt16(o, true)); o += 2;
    const z = unpackCoordInt16(view.getInt16(o, true)); o += 2;
    const hx = view.getUint8(o++) / 24;
    const hy = view.getUint8(o++) / 24;
    const hz = view.getUint8(o++) / 24;
    const r = view.getUint8(o++) / 255;
    const g = view.getUint8(o++) / 255;
    const b = view.getUint8(o++) / 255;
    if (id < MAX_DEBRIS) {
      world.dActive[id] = 1;
      world.dSnapMisses[id] = 0;
      world.dLife[id] = 2.0;
      world.dPosX[id] = x;
      world.dPosY[id] = y;
      world.dPosZ[id] = z;
      world.dHalfX[id] = hx;
      world.dHalfY[id] = hy;
      world.dHalfZ[id] = hz;
      world.dColR[id] = r;
      world.dColG[id] = g;
      world.dColB[id] = b;
      const qo = id * 4;
      o = unpackSmallestThreeQuat(view, o, world.dQuat, qo);
      world.dMat[id] = view.getUint8(o++);
      world.dParam[id] = view.getUint8(o++);
      world.dOwnerSlot[id] = ownerSlot;
      world.dRagdollMask[id] = isRagdoll;
      onDebris?.(id, x, y, z, world.dQuat[qo], world.dQuat[qo + 1], world.dQuat[qo + 2], world.dQuat[qo + 3]);
    } else {
      o += 8;
    }
  }
  if (isPartialDebris) {
    let activeTotal = 0;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!world.dActive[i]) continue;
      if (world.dSnapMisses[i] >= 4) {
        world.dActive[i] = 0;
        world.dSnapMisses[i] = 0;
      } else {
        activeTotal++;
      }
    }
    world.debrisActiveCount = activeTotal;
  } else {
    world.debrisActiveCount = dCount;
  }

  // Scalable changed/destroyed brick delta sync (uint32 flags + RGBA visual + int16*32 position, 17 bytes each)
  if (o + 2 <= view.byteLength) {
    const dCount = view.getUint16(o, true); o += 2;
    for (let k = 0; k < dCount && o + 17 <= view.byteLength; k++) {
      const idx = view.getUint16(o, true); o += 2;
      const active = view.getUint8(o++);
      const flagsFull = view.getUint32(o, true); o += 4;
      const cr = view.getUint8(o++) / 255;
      const cg = view.getUint8(o++) / 255;
      const cb = view.getUint8(o++) / 255;
      const ca = view.getUint8(o++) / 255;
      const bx = unpackCoordInt16(view.getInt16(o, true)); o += 2;
      const by = unpackCoordInt16(view.getInt16(o, true)); o += 2;
      const bz = unpackCoordInt16(view.getInt16(o, true)); o += 2;
      if (idx < world.brickCount) {
        const prevActive = world.bActive[idx];
        const prevFlags = world.bFlags[idx];
        const activeChanged = prevActive !== active;
        const flagsChanged = prevFlags !== flagsFull;
        const colorChanged =
          Math.abs(world.bColR[idx] - cr) > 0.002 ||
          Math.abs(world.bColG[idx] - cg) > 0.002 ||
          Math.abs(world.bColB[idx] - cb) > 0.002 ||
          Math.abs(world.bAlpha[idx] - ca) > 0.002;
        const moved =
          Math.abs(world.bPosX[idx] - bx) > 0.04 ||
          Math.abs(world.bPosY[idx] - by) > 0.04 ||
          Math.abs(world.bPosZ[idx] - bz) > 0.04;
        if (activeChanged || flagsChanged || colorChanged || moved) {
          const dynChanged = (prevFlags & BF_DYNAMIC) !== (flagsFull & BF_DYNAMIC);
          if (activeChanged) world.setBrickActive(idx, active, true);
          if (flagsChanged) {
            const clickBefore = (prevFlags & BF_CLICKABLE) !== 0;
            const clickAfter = (flagsFull & BF_CLICKABLE) !== 0;
            world.bFlags[idx] = flagsFull;
            if (world.bActive[idx] && clickBefore !== clickAfter) {
              if (clickAfter) world.clickableBrickCount++;
              else if (world.clickableBrickCount > 0) world.clickableBrickCount--;
            }
            world.syncBrickBehaviorLists(idx);
          }
          if (colorChanged) {
            world.bColR[idx] = cr;
            world.bColG[idx] = cg;
            world.bColB[idx] = cb;
            world.bAlpha[idx] = ca;
          }
          if (moved) {
            world.bPosX[idx] = bx;
            world.bPosY[idx] = by;
            world.bPosZ[idx] = bz;
          }
          if (moved || dynChanged) {
            world.updateBrickInGrid(idx);
          }
          const wasExcl = (prevFlags & STATIC_EXCL_FLAGS) !== 0;
          const isExcl = (flagsFull & STATIC_EXCL_FLAGS) !== 0;
          if (!wasExcl || !isExcl) {
            world.markRenderStaticDirty();
          }
        }
      }
    }
  }

  // Awake Dynamic Rigid-Body replication (smallest-three 6-byte quaternion)
  if (o + 2 <= view.byteLength) {
    const dynCount = view.getUint16(o, true); o += 2;
    for (let k = 0; k < dynCount && o + 14 <= view.byteLength; k++) {
      const idx = view.getUint16(o, true); o += 2;
      const dx = unpackCoordInt16(view.getInt16(o, true)); o += 2;
      const dy = unpackCoordInt16(view.getInt16(o, true)); o += 2;
      const dz = unpackCoordInt16(view.getInt16(o, true)); o += 2;
      if (idx < world.brickCount) {
        world.bPosX[idx] = dx;
        world.bPosY[idx] = dy;
        world.bPosZ[idx] = dz;
        if ((world.bFlags[idx] & BF_DYNAMIC) === 0) {
          world.bFlags[idx] |= BF_DYNAMIC;
          world.syncBrickBehaviorLists(idx);
          world.markRenderStaticDirty();
        }
        world.updateBrickInGrid(idx);
        const qo = idx * 4;
        o = unpackSmallestThreeQuat(view, o, world.bQuat, qo);
        onDynBody?.(idx, dx, dy, dz, world.bQuat[qo], world.bQuat[qo + 1], world.bQuat[qo + 2], world.bQuat[qo + 3]);
      } else {
        o += 6;
      }
    }
  }

  // Optional seated-player sync
  if (o + 1 <= view.byteLength) {
    world.pSeatedBrick.fill(-1);
    const seatCount = view.getUint8(o++);
    for (let k = 0; k < seatCount && o + 3 <= view.byteLength; k++) {
      const slot = view.getUint8(o++);
      const bIdx = view.getUint16(o, true); o += 2;
      if (slot < MAX_PLAYERS && bIdx < world.brickCount) world.pSeatedBrick[slot] = bIdx;
    }
  }

  // NPCs not refreshed by this packet stop dead-reckoning (no client collision to keep them out of walls)
  world.nVelX.fill(0);
  world.nVelZ.fill(0);

  // Optional physics modifiers sync (gravity + per-player walkSpeed/jumpPower)
  if (o + 4 + MAX_PLAYERS * 2 <= view.byteLength) {
    const g = view.getFloat32(o, true); o += 4;
    if (mode !== MODE_DISASTER && !world.disasterModeEnabled && Number.isFinite(g) && g > 0 && g < 300) world.gravity = g;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const ws = view.getUint8(o++) * 0.5;
      const jp = view.getUint8(o++) * 0.5;
      if (ws > 0) world.pWalkSpeed[i] = ws;
      if (jp > 0) world.pJumpPower[i] = jp;
    }

    // Optional humanoid NPC sync
    if (o + 1 <= view.byteLength) {
      const nCount = view.getUint8(o++);
      SEEN_NPCS_SCRATCH.fill(0);
      for (let k = 0; k < nCount && o + 16 <= view.byteLength; k++) {
        const n = view.getUint8(o++);
        const fl = view.getUint8(o++);
        const hpFrac = view.getUint8(o++) / 255;
        const x = unpackCoordInt16(view.getInt16(o, true)); o += 2;
        const y = unpackCoordInt16(view.getInt16(o, true)); o += 2;
        const z = unpackCoordInt16(view.getInt16(o, true)); o += 2;
        const yaw = view.getInt16(o, true) / 1000; o += 2;
        const vx = view.getInt8(o++) / 4;
        const vz = view.getInt8(o++) / 4;
        const swing = view.getUint8(o++) / 200;
        const flash = view.getUint8(o++) / 200;
        const color = view.getUint8(o++);
        if (n >= MAX_NPCS) continue;
        if (n >= world.npcCount) world.npcCount = n + 1;
        if (world.nMaxHp[n] <= 0) world.nMaxHp[n] = 100;
        const fresh = !world.nActive[n] || world.nHp[n] <= 0;
        SEEN_NPCS_SCRATCH[n] = 1;
        world.nActive[n] = 1;
        world.nColor[n] = color;
        world.nMode[n] = (fl >> 2) & 3;
        world.nGrounded[n] = fl & 2 ? 1 : 0;
        world.nHp[n] = fl & 1 ? Math.max(1, hpFrac * world.nMaxHp[n]) : 0;
        // Blend only X/Z (dead-reckoned); Y is not predicted on clients, so take it as-is to keep feet on the floor
        const ex = x - world.nPosX[n], ez = z - world.nPosZ[n];
        const k2 = fresh || ex * ex + ez * ez > 16 ? 1 : 0.35;
        world.nPosX[n] += ex * k2; world.nPosY[n] = y; world.nPosZ[n] += ez * k2;
        world.nYaw[n] = yaw;
        world.nVelX[n] = vx; world.nVelZ[n] = vz;
        world.nSwing[n] = swing;
        world.nHitFlash[n] = flash;
      }
      for (let n = 0; n < world.npcCount; n++) {
        if (!SEEN_NPCS_SCRATCH[n]) {
          world.nActive[n] = 0;
          world.nHp[n] = 0;
        }
      }

      // Optional teams trailer (teamScores + extended player team IDs)
      if (o + 1 <= view.byteLength) {
        const teamCount = view.getUint8(o++);
        const clampedTeams = Math.min(16, teamCount);
        if (o + teamCount * 4 <= view.byteLength) {
          for (let t = 0; t < teamCount; t++) {
            const sc = view.getInt32(o, true);
            o += 4;
            if (t < clampedTeams) world.teamScores[t] = sc;
          }
          if (o + 1 <= view.byteLength) {
            const extCount = view.getUint8(o++);
            for (let k = 0; k < extCount && o + 2 <= view.byteLength; k++) {
              const slot = view.getUint8(o++);
              const tm = view.getUint8(o++);
              if (slot < MAX_PLAYERS) world.pTeam[slot] = tm;
            }
          }
        }
      }
    }
  }

  return ackSeq;
}

// Compact base64-url deflate helper for WebRTC SDP Invite / Answer strings
export async function compressSDP(desc: RTCSessionDescriptionInit): Promise<string> {
  const raw = JSON.stringify({ t: desc.type === 'offer' ? 'o' : 'a', s: desc.sdp || '' });
  const bytes = TEXT_ENC.encode(raw);
  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('deflate-raw');
    const w = cs.writable.getWriter();
    w.write(bytes);
    w.close();
    const out = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    return 'Z' + toBase64Url(out);
  }
  return 'R' + toBase64Url(bytes);
}

export async function decompressSDP(code: string): Promise<RTCSessionDescriptionInit> {
  const clean = code.trim();
  const mode = clean[0];
  const bytes = fromBase64Url(clean.slice(1));
  let jsonStr: string;
  if (mode === 'Z' && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter();
    w.write(bytes as Uint8Array<ArrayBuffer>);
    w.close();
    const out = new Uint8Array(await new Response(ds.readable).arrayBuffer());
    jsonStr = TEXT_DEC.decode(out);
  } else {
    jsonStr = TEXT_DEC.decode(bytes);
  }
  const obj = JSON.parse(jsonStr) as { t: string; s: string };
  return { type: obj.t === 'o' ? 'offer' : 'answer', sdp: obj.s };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type NetRole = 'solo' | 'host' | 'client';
export type TransportKind = 'none' | 'broadcast' | 'webrtc' | 'lan' | 'ws';

export interface ReplayBuffer {
  predSeq: Uint32Array;
  predX: Float32Array;
  predY: Float32Array;
  predZ: Float32Array;
  predMoveX: Float32Array;
  predMoveZ: Float32Array;
  predYaw: Float32Array;
  predPitch: Float32Array;
  predButtons: Uint8Array;
  predPrevButtons: Uint8Array;
  predCoyote?: Float32Array;
  predJumpBuf?: Float32Array;
  predToolSlot?: Uint8Array;
  predSeatedBrick?: Int32Array;
}

/**
 * Full Input Replay reconciliation (Source/Roblox style):
 * Compares authoritative server state at ackSeq against client history at ackSeq,
 * replays unacknowledged inputs (ackSeq+1..headSeq) cleanly without corrupting velocity/grounded,
 * and folds any positional correction into purely visual renderErrOut[0..2].
 * Returns true if a hard teleport/snap occurred (caller should clear history).
 */
export function reconcileLocalPlayerWithReplay(
  world: WorldState,
  localSlot: number,
  ackSeq: number,
  headSeq: number,
  srvState: Float32Array,
  buf: ReplayBuffer,
  renderErrOut: [number, number, number],
  preserveLiveTool = false
): boolean {
  const s = localSlot;
  if (s < 0 || s >= MAX_PLAYERS) return false;
  const srvPx = srvState[0];
  const srvPy = srvState[1];
  const srvPz = srvState[2];
  const srvVx = srvState[3];
  const srvVy = srvState[4];
  const srvVz = srvState[5];
  const srvGrounded = srvState[6] ? 1 : 0;

  const hi = ackSeq & 63;
  if (ackSeq === 0 || buf.predSeq[hi] !== ackSeq) {
    const err = Math.hypot(srvPx - world.pPosX[s], srvPy - world.pPosY[s], srvPz - world.pPosZ[s]);
    if (err > 12.0) {
      world.pPosX[s] = srvPx;
      world.pPosY[s] = srvPy;
      world.pPosZ[s] = srvPz;
      world.pVelX[s] = srvVx;
      world.pVelY[s] = srvVy;
      world.pVelZ[s] = srvVz;
      world.pGrounded[s] = srvGrounded;
      renderErrOut[0] = 0;
      renderErrOut[1] = 0;
      renderErrOut[2] = 0;
      return true;
    }
    if (ackSeq > 0 && err > 0.5) {
      const oldX = world.pPosX[s];
      const oldY = world.pPosY[s];
      const oldZ = world.pPosZ[s];
      const blend = err > 4.0 ? 1.0 : 0.35;
      world.pPosX[s] = oldX + (srvPx - oldX) * blend;
      world.pPosY[s] = oldY + (srvPy - oldY) * blend;
      world.pPosZ[s] = oldZ + (srvPz - oldZ) * blend;
      world.pVelX[s] += (srvVx - world.pVelX[s]) * blend;
      world.pVelY[s] += (srvVy - world.pVelY[s]) * blend;
      world.pVelZ[s] += (srvVz - world.pVelZ[s]) * blend;
      if (blend >= 0.5) world.pGrounded[s] = srvGrounded;
      renderErrOut[0] += oldX - world.pPosX[s];
      renderErrOut[1] += oldY - world.pPosY[s];
      renderErrOut[2] += oldZ - world.pPosZ[s];
      const mag = Math.hypot(renderErrOut[0], renderErrOut[1], renderErrOut[2]);
      if (mag > 6.0) {
        const scale = 6.0 / mag;
        renderErrOut[0] *= scale;
        renderErrOut[1] *= scale;
        renderErrOut[2] *= scale;
      }
      return false;
    }
    return false;
  }

  const errXZ = Math.hypot(srvPx - buf.predX[hi], srvPz - buf.predZ[hi]);
  const errY = Math.abs(srvPy - buf.predY[hi]);
  const seatMismatch = buf.predSeatedBrick !== undefined && world.pSeatedBrick[s] !== buf.predSeatedBrick[hi];
  if (!seatMismatch && errXZ <= 0.25 && errY <= 0.30) {
    return false; // Exact match with prediction history: zero replay needed
  }

  const oldX = world.pPosX[s];
  const oldY = world.pPosY[s];
  const oldZ = world.pPosZ[s];
  const liveMx = world.inMoveX[s];
  const liveMz = world.inMoveZ[s];
  const liveYaw = world.inYaw[s];
  const livePitch = world.inPitch[s];
  const liveBtns = world.inButtons[s];
  const livePrevBtns = world.inPrevButtons[s];
  const liveToolSlot = world.pToolSlot[s];
  const liveSeatCooldown = world.pSeatCooldown[s];
  const liveDebrisHitCooldown = world.pDebrisHitCooldown[s];
  const liveAnimPhase = world.pAnimPhase[s];
  const liveSquashY = world.pSquashY[s];
  const liveClimbing = world.pClimbing[s];
  const liveSwimming = world.pSwimming[s];
  const liveClimbBrick = world.pClimbBrick[s];
  const liveStandingBrick = world.pStandingBrick[s];

  // Restore authoritative server state at ackSeq
  world.pPosX[s] = srvPx;
  world.pPosY[s] = srvPy;
  world.pPosZ[s] = srvPz;
  world.pVelX[s] = srvVx;
  world.pVelY[s] = srvVy;
  world.pVelZ[s] = srvVz;
  const prevCoyote = world.pCoyote[s];
  const prevJumpBuf = world.pJumpBuf[s];
  world.pGrounded[s] = srvGrounded;
  world.pCoyote[s] = srvGrounded ? 0.11 : (buf.predCoyote ? Math.max(0, Math.min(0.11, buf.predCoyote[hi])) : Math.max(0, Math.min(0.11, prevCoyote)));
  world.pJumpBuf[s] = buf.predJumpBuf ? Math.max(0, Math.min(0.15, buf.predJumpBuf[hi])) : Math.max(0, Math.min(0.15, prevJumpBuf));
  if (buf.predToolSlot) world.pToolSlot[s] = buf.predToolSlot[hi];
  // Keep authoritative server world.pSeatedBrick[s] as replay starting state and sync history at hi
  if (buf.predSeatedBrick) buf.predSeatedBrick[hi] = world.pSeatedBrick[s];
  buf.predX[hi] = srvPx;
  buf.predY[hi] = srvPy;
  buf.predZ[hi] = srvPz;

  // Replay unacknowledged inputs (ackSeq + 1 .. headSeq, up to 48 ticks)
  const pending = Math.min(48, (headSeq - ackSeq) >>> 0);
  for (let k = 1; k <= pending; k++) {
    const stepSeq = (ackSeq + k) >>> 0;
    const ki = stepSeq & 63;
    if (buf.predSeq[ki] !== stepSeq) break;
    world.inMoveX[s] = buf.predMoveX[ki];
    world.inMoveZ[s] = buf.predMoveZ[ki];
    world.inYaw[s] = buf.predYaw[ki];
    world.inPitch[s] = buf.predPitch[ki];
    world.inButtons[s] = buf.predButtons[ki];
    world.inPrevButtons[s] = buf.predPrevButtons[ki];
    if (buf.predToolSlot) world.pToolSlot[s] = buf.predToolSlot[ki];
    stepSinglePlayer(world, s, 1 / 30, undefined, true);
    buf.predX[ki] = world.pPosX[s];
    buf.predY[ki] = world.pPosY[s];
    buf.predZ[ki] = world.pPosZ[s];
    if (buf.predSeatedBrick) buf.predSeatedBrick[ki] = world.pSeatedBrick[s];
  }

  // Restore live inputs and non-replicated player timers/movement state
  world.inMoveX[s] = liveMx;
  world.inMoveZ[s] = liveMz;
  world.inYaw[s] = liveYaw;
  world.inPitch[s] = livePitch;
  world.inButtons[s] = liveBtns;
  world.inPrevButtons[s] = livePrevBtns;
  world.pSeatCooldown[s] = liveSeatCooldown;
  world.pDebrisHitCooldown[s] = liveDebrisHitCooldown;
  world.pAnimPhase[s] = liveAnimPhase;
  world.pSquashY[s] = liveSquashY;
  world.pClimbing[s] = liveClimbing;
  world.pSwimming[s] = liveSwimming;
  world.pClimbBrick[s] = liveClimbBrick;
  world.pStandingBrick[s] = liveStandingBrick;
  if (preserveLiveTool) world.pToolSlot[s] = liveToolSlot;

  const vdx = oldX - world.pPosX[s];
  const vdy = oldY - world.pPosY[s];
  const vdz = oldZ - world.pPosZ[s];
  if (Math.hypot(vdx, vdy, vdz) < 8.0) {
    renderErrOut[0] += vdx;
    renderErrOut[1] += vdy;
    renderErrOut[2] += vdz;
    const mag = Math.hypot(renderErrOut[0], renderErrOut[1], renderErrOut[2]);
    if (mag > 6.0) {
      const scale = 6.0 / mag;
      renderErrOut[0] *= scale;
      renderErrOut[1] *= scale;
      renderErrOut[2] *= scale;
    }
  } else {
    renderErrOut[0] = 0;
    renderErrOut[1] = 0;
    renderErrOut[2] = 0;
  }
  return false;
}

function isSeqNewer(seq: number, prevSeq: number): boolean {
  const diff = ((seq >>> 0) - (prevSeq >>> 0)) >>> 0;
  return diff > 0 && diff < 0x80000000;
}

interface PeerConn {
  id: string;
  slot: number;
  pc?: RTCPeerConnection;
  dc?: RTCDataChannel;
  lastSeq: number;
  hasInput?: boolean;
  lastSeenMs: number;
}

export interface NetCallbacks {
  onChat: (slot: number, text: string) => void;
  onRoundSync: (mode: number, disaster: number, winnerText: string, mapId?: number, roundId?: number, disaster2?: number, event?: number) => void;
  onStatusChange: (status: string) => void;
  onPeerCountChange: (count: number) => void;
  onScriptHud?: (kind: number, textA: string, textB: string) => void;
  onPortalPlace?: (placeId: string) => void;
  onRemoteEvent?: (senderSlot: number, name: string, payload: string) => void;
  onClickBrick?: (senderSlot: number, brickIdx: number) => void;
  onGuiClick?: (senderSlot: number, name: string, itemId?: string) => void;
  onScriptFx?: (fxKind: number, a: number, b: number, c: number, d: number, text: string) => void;
  onGuiOp?: (msg: GuiWireMsg) => void;
  onWelcome?: () => void;
}

export class NetworkManager {
  public role: NetRole = 'solo';
  public transport: TransportKind = 'none';
  public localSlot = 0;
  public roomCode = 'RBLK';
  public useStun = false;
  public statusText = 'Offline / Solo';
  public txBytesPerSec = 0;
  public rxBytesPerSec = 0;
  public peakKBpsPerPeer = 0;
  public inputSeq = 0;
  public pingMs = 0;
  private lastPingSendMs = 0;

  private peers: PeerConn[] = [];
  private bc: BroadcastChannel | null = null;
  private wsRoom: WebSocket | null = null;
  private clientCustomPixels: number[] | null = null;
  private clientPC: RTCPeerConnection | null = null;
  private clientDC: RTCDataChannel | null = null;
  private pendingHostPC: RTCPeerConnection | null = null;
  private hostPendingPCs: Set<RTCPeerConnection> = new Set();
  private hostPendingDCs: Set<RTCDataChannel> = new Set();
  private clientWelcomed = false;
  private localNeedsSnap = false;
  private localHasFirstSnap = false;
  private lastToolChangeSeq = 0;
  private lastSnapSimTime = -1;
  private lastReconciledAckSeq = 0;
  private dupAckCount = 0;
  private lastSentButtons = 0;
  private readonly hostInputTick = new Int32Array(MAX_PLAYERS).fill(-1);
  // 64-entry zero-allocation prediction history ring buffer keyed by inputSeq
  private readonly predSeq = new Uint32Array(64);
  private readonly predX = new Float32Array(64);
  private readonly predY = new Float32Array(64);
  private readonly predZ = new Float32Array(64);
  private readonly predMoveX = new Float32Array(64);
  private readonly predMoveZ = new Float32Array(64);
  private readonly predYaw = new Float32Array(64);
  private readonly predPitch = new Float32Array(64);
  private readonly predButtons = new Uint8Array(64);
  private readonly predPrevButtons = new Uint8Array(64);
  private readonly predCoyote = new Float32Array(64);
  private readonly predJumpBuf = new Float32Array(64);
  private readonly predToolSlot = new Uint8Array(64);
  private readonly predSeatedBrick = new Int32Array(64).fill(-1);
  private readonly replayBuf: ReplayBuffer = {
    predSeq: this.predSeq,
    predX: this.predX,
    predY: this.predY,
    predZ: this.predZ,
    predMoveX: this.predMoveX,
    predMoveZ: this.predMoveZ,
    predYaw: this.predYaw,
    predPitch: this.predPitch,
    predButtons: this.predButtons,
    predPrevButtons: this.predPrevButtons,
    predCoyote: this.predCoyote,
    predJumpBuf: this.predJumpBuf,
    predToolSlot: this.predToolSlot,
    predSeatedBrick: this.predSeatedBrick,
  };
  private readonly srvLocalStateScratch = new Float32Array(7);
  private readonly appliedCorrScratch: [number, number, number] = [0, 0, 0];
  private readonly renderErrScratch: [number, number, number] = [0, 0, 0];
  private snapNowMs = 0;
  private cachedRxBuf: ArrayBufferLike | null = null;
  private cachedRxOff = -1;
  private cachedRxLen = -1;
  private cachedRxView: DataView | null = null;
  private readonly onSnapRoundChange = (m: number, d: number, mapId: number, roundId: number): void => {
    this.localNeedsSnap = true;
    this.localHasFirstSnap = false;
    this.predSeq.fill(0);
    this.renderErrX = 0;
    this.renderErrY = 0;
    this.renderErrZ = 0;
    this.dynInterp.clear();
    this.debrisInterp.clear();
    this.projInterp.clear();
    this.cb.onRoundSync(m, d, '', mapId, roundId);
  };
  private readonly onSnapDynBody = (idx: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number): void => {
    this.dynInterp.pushDynamicBody(idx, this.snapNowMs, x, y, z, qx, qy, qz, qw);
  };
  private readonly onSnapDebris = (id: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number): void => {
    this.debrisInterp.pushDebris(id, this.snapNowMs, x, y, z, qx, qy, qz, qw);
  };
  public renderErrX = 0;
  public renderErrY = 0;
  public renderErrZ = 0;
  // Snapshot arrival time source; tests replace it with simulated time for deterministic interpolation.
  public clock: () => number = () => performance.now();
  private clientJoinName = 'Player2';
  private clientJoinPreset = 1;
  private clientJoinAvatar: AvatarConfig = defaultAvatar();
  private lanDirTimer = 0;
  private lanDirServerId = '';
  private lanPendingClients = new Map<string, RTCPeerConnection>();
  private lastJoinSendMs = 0;
  private lanPollTimer = 0;
  private lanUrl = 'http://localhost:3001';
  private connGen = 0;
  private readonly hostTagState = new Map<string, {
    active?: number;
    color?: [number, number, number];
    alpha?: number;
    solid?: number;
    anchored?: number;
    kill?: number;
    pos?: [number, number, number];
    moveOffset?: [number, number, number];
    mat?: number;
    scale?: [number, number, number];
    rotDelta?: number;
  }>();

  private txBytesWindow = 0;
  private rxBytesWindow = 0;
  private lastStatTime = performance.now();

  public readonly interp = new SnapshotInterpolator();
  public readonly dynInterp = new DynamicBodyInterpolator();
  public readonly debrisInterp = new DebrisInterpolator();
  public readonly projInterp = new ProjectileInterpolator();
  private cb: NetCallbacks;
  private world: WorldState;

  constructor(world: WorldState, cb: NetCallbacks) {
    this.world = world;
    this.cb = cb;
  }

  public getPeerCount(): number {
    return this.peers.length;
  }

  public recordTagOp(op: number, tag: string, a: number, b: number, c: number): void {
    if (!tag) return;
    let rec = this.hostTagState.get(tag);
    if (!rec) {
      rec = {};
      this.hostTagState.set(tag, rec);
    }
    if (op === TAG_OP_ACTIVE) rec.active = a ? 1 : 0;
    else if (op === TAG_OP_COLOR) rec.color = [a, b, c];
    else if (op === TAG_OP_ALPHA) rec.alpha = a;
    else if (op === TAG_OP_SOLID) rec.solid = a ? 1 : 0;
    else if (op === TAG_OP_ANCHORED) rec.anchored = a ? 1 : 0;
    else if (op === TAG_OP_KILL) rec.kill = a ? 1 : 0;
    else if (op === TAG_OP_POS) {
      rec.pos = [a, b, c];
      rec.moveOffset = undefined;
    } else if (op === TAG_OP_MOVE) {
      if (rec.pos) {
        rec.pos[0] += a;
        rec.pos[1] += b;
        rec.pos[2] += c;
      } else if (rec.moveOffset) {
        rec.moveOffset[0] += a;
        rec.moveOffset[1] += b;
        rec.moveOffset[2] += c;
      } else {
        rec.moveOffset = [a, b, c];
      }
    } else if (op === TAG_OP_MAT) rec.mat = a;
    else if (op === TAG_OP_SCALE) rec.scale = [a, b, c];
    else if (op === TAG_OP_ROTATE) rec.rotDelta = ((rec.rotDelta ?? 0) + (((Math.round(a) % 4) + 4) & 3)) & 3;
  }

  public clearTagOpState(): void {
    this.hostTagState.clear();
  }

  public getLateJoinTagOps(): TagOpEntry[] {
    if (this.hostTagState.size === 0) return [];
    const ops: TagOpEntry[] = [];
    for (const [tag, st] of this.hostTagState.entries()) {
      if (st.active !== undefined) ops.push({ op: TAG_OP_ACTIVE, tag, a: st.active, b: 0, c: 0 });
      if (st.color !== undefined) ops.push({ op: TAG_OP_COLOR, tag, a: st.color[0], b: st.color[1], c: st.color[2] });
      if (st.alpha !== undefined) ops.push({ op: TAG_OP_ALPHA, tag, a: st.alpha, b: 0, c: 0 });
      if (st.solid !== undefined) ops.push({ op: TAG_OP_SOLID, tag, a: st.solid, b: 0, c: 0 });
      if (st.anchored !== undefined) ops.push({ op: TAG_OP_ANCHORED, tag, a: st.anchored, b: 0, c: 0 });
      if (st.kill !== undefined) ops.push({ op: TAG_OP_KILL, tag, a: st.kill, b: 0, c: 0 });
      if (st.pos !== undefined) ops.push({ op: TAG_OP_POS, tag, a: st.pos[0], b: st.pos[1], c: st.pos[2] });
      if (st.moveOffset !== undefined && (st.moveOffset[0] !== 0 || st.moveOffset[1] !== 0 || st.moveOffset[2] !== 0)) {
        ops.push({ op: TAG_OP_MOVE, tag, a: st.moveOffset[0], b: st.moveOffset[1], c: st.moveOffset[2] });
      }
      if (st.mat !== undefined) ops.push({ op: TAG_OP_MAT, tag, a: st.mat, b: 0, c: 0 });
      if (st.scale !== undefined) ops.push({ op: TAG_OP_SCALE, tag, a: st.scale[0], b: st.scale[1], c: st.scale[2] });
      if (st.rotDelta) ops.push({ op: TAG_OP_ROTATE, tag, a: st.rotDelta, b: 0, c: 0 });
    }
    return ops;
  }

  public isReadyForPrediction(): boolean {
    return this.role !== 'client' || (this.clientWelcomed && this.localHasFirstSnap);
  }

  public decayRenderError(dt: number): void {
    const k = Math.exp(-16 * dt);
    this.renderErrX = Math.abs(this.renderErrX * k) < 0.002 ? 0 : this.renderErrX * k;
    this.renderErrY = Math.abs(this.renderErrY * k) < 0.002 ? 0 : this.renderErrY * k;
    this.renderErrZ = Math.abs(this.renderErrZ * k) < 0.002 ? 0 : this.renderErrZ * k;
  }

  public setStatus(msg: string): void {
    this.statusText = msg;
    this.cb.onStatusChange(msg);
  }

  public disconnectAll(): void {
    this.connGen++;
    this.hostTagState.clear();
    if (this.lanPollTimer) {
      window.clearInterval(this.lanPollTimer);
      this.lanPollTimer = 0;
    }
    if (this.lanDirTimer) {
      window.clearInterval(this.lanDirTimer);
      this.lanDirTimer = 0;
    }
    this.lanDirServerId = '';
    for (const pc of this.lanPendingClients.values()) {
      try { pc.close(); } catch { /* ignore */ }
    }
    this.lanPendingClients.clear();
    // Notify host immediately on clean client disconnect
    if (this.role === 'client') {
      const leavePkt = encodeLeavePacket();
      if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
        try {
          this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: leavePkt.slice() });
        } catch { /* ignore */ }
      } else if (this.clientDC && this.clientDC.readyState === 'open') {
        try {
          this.clientDC.send(leavePkt);
        } catch { /* ignore */ }
      }
    }
    if (this.wsRoom) {
      if (this.role === 'client' && this.wsRoom.readyState === WebSocket.OPEN) {
        try { this.wsRoom.send(encodeLeavePacket()); } catch { /* ignore */ }
      }
      this.wsRoom = null;
    }
    if (this.bc) {
      this.bc.close();
      this.bc = null;
    }
    for (const p of this.peers) {
      try { p.dc?.close(); } catch { /* ignore */ }
      try { p.pc?.close(); } catch { /* ignore */ }
      if (p.slot > 0 && p.slot < MAX_PLAYERS) {
        this.world.pConnected[p.slot] = 0;
      }
    }
    this.peers = [];
    for (const dc of this.hostPendingDCs) {
      try { dc.close(); } catch { /* ignore */ }
    }
    this.hostPendingDCs.clear();
    for (const pc of this.hostPendingPCs) {
      try { pc.close(); } catch { /* ignore */ }
    }
    this.hostPendingPCs.clear();
    if (this.pendingHostPC) {
      try { this.pendingHostPC.close(); } catch { /* ignore */ }
      this.pendingHostPC = null;
    }
    if (this.clientDC) {
      try { this.clientDC.close(); } catch { /* ignore */ }
      this.clientDC = null;
    }
    if (this.clientPC) {
      try { this.clientPC.close(); } catch { /* ignore */ }
      this.clientPC = null;
    }
    this.role = 'solo';
    this.transport = 'none';
    this.localSlot = 0;
    this.clientWelcomed = false;
    this.localNeedsSnap = false;
    this.localHasFirstSnap = false;
    this.lastSentButtons = 0;
    this.hostInputTick.fill(-1);
    this.predSeq.fill(0);
    this.renderErrX = 0;
    this.renderErrY = 0;
    this.renderErrZ = 0;
    this.interp.clear();
    this.dynInterp.clear();
    this.debrisInterp.clear();
    this.projInterp.clear();
    this.cb.onPeerCountChange(0);
    this.setStatus('Offline / Solo');
  }

  // --- 1. Same-Machine BroadcastChannel (1-click instant tab-to-tab multiplayer) ---
  public startBroadcastHost(room = 'RBLK'): void {
    this.disconnectAll();
    this.role = 'host';
    this.transport = 'broadcast';
    this.roomCode = room.toUpperCase();
    this.localSlot = 0;
    const ch = new BroadcastChannel(`roadblocks-${this.roomCode}`);
    this.bc = ch;
    ch.onmessage = (ev) => {
      const msg = ev.data as { from: string; to: string; data: Uint8Array };
      if (!msg || msg.to !== 'host') return;
      this.rxBytesWindow += msg.data.byteLength;
      this.handleHostPacket(msg.from, msg.data, (reply) => {
        this.txBytesWindow += reply.byteLength;
        ch.postMessage({ from: 'host', to: msg.from, data: reply.slice() });
      });
    };
    this.setStatus(`Hosting Tab Room "${this.roomCode}"`);
  }

  public joinBroadcastRoom(room = 'RBLK', playerName = 'Player2', preset = 1, avatar?: AvatarConfig): void {
    this.disconnectAll();
    this.role = 'client';
    this.transport = 'broadcast';
    this.roomCode = room.toUpperCase();
    this.clientWelcomed = false;
    this.clientJoinName = playerName;
    this.clientJoinPreset = preset;
    this.clientJoinAvatar = avatar ? { ...avatar } : this.world.getPlayerAvatar(0);
    this.lastJoinSendMs = performance.now();
    const myId = 'tab-' + Math.random().toString(36).slice(2, 8);
    const ch = new BroadcastChannel(`roadblocks-${this.roomCode}`);
    this.bc = ch;
    ch.onmessage = (ev) => {
      const msg = ev.data as { from: string; to: string; data: Uint8Array };
      if (!msg || (msg.to !== myId && msg.to !== 'all')) return;
      this.rxBytesWindow += msg.data.byteLength;
      this.handleClientPacket(msg.data);
    };
    const joinPkt = encodeJoinPacket(playerName, preset, this.clientJoinAvatar);
    this.txBytesWindow += joinPkt.byteLength;
    ch.postMessage({ from: myId, to: 'host', data: joinPkt.slice() });
    // Store virtual peer handle for sending inputs
    this.peers = [{ id: myId, slot: 0, lastSeq: 0, lastSeenMs: performance.now() }];
    this.setStatus(`Joining Tab Room "${this.roomCode}"...`);
  }

  // --- 2. Serverless WebRTC DataChannel (Manual Invite / QR Code) ---
  private makeRtcConfig(): RTCConfiguration {
    return {
      iceServers: this.useStun ? [{ urls: 'stun:stun.l.google.com:19302' }] : [],
    };
  }

  private waitIceComplete(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        pc.removeEventListener('icecandidate', onCand);
        resolve();
      };
      const timer = window.setTimeout(finish, timeoutMs);
      const onState = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const onCand = (ev: RTCPeerConnectionIceEvent) => {
        if (!ev.candidate) finish();
      };
      pc.addEventListener('icegatheringstatechange', onState);
      pc.addEventListener('icecandidate', onCand);
    });
  }

  public async createWebRTCHostOffer(): Promise<string> {
    if (this.role !== 'host' || this.transport !== 'webrtc') {
      this.disconnectAll();
      this.role = 'host';
      this.transport = 'webrtc';
      this.localSlot = 0;
    }
    const gen = this.connGen;
    const pc = new RTCPeerConnection(this.makeRtcConfig());
    const dc = pc.createDataChannel('roadblocks', { ordered: false, maxRetransmits: 0 });
    dc.binaryType = 'arraybuffer';
    this.pendingHostPC = pc;
    this.hostPendingPCs.add(pc);
    this.hostPendingDCs.add(dc);

    const peerId = 'rtc-' + Math.random().toString(36).slice(2, 8);
    dc.onopen = () => {
      this.setStatus(`WebRTC Host (${this.peers.length + 1} peers)`);
    };
    dc.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const u8 = new Uint8Array(ev.data);
      this.rxBytesWindow += u8.byteLength;
      this.handleHostPacket(peerId, u8, (reply) => {
        if (dc.readyState === 'open') {
          this.txBytesWindow += reply.byteLength;
          dc.send(reply as Uint8Array<ArrayBuffer>);
        }
      }, pc, dc);
    };
    dc.onclose = () => {
      this.hostPendingDCs.delete(dc);
      this.hostPendingPCs.delete(pc);
      this.removePeer(peerId);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.hostPendingDCs.delete(dc);
        this.hostPendingPCs.delete(pc);
        this.removePeer(peerId);
      }
    };

    const abortHostOffer = (): string => {
      this.hostPendingDCs.delete(dc);
      this.hostPendingPCs.delete(pc);
      if (this.pendingHostPC === pc) this.pendingHostPC = null;
      try { dc.close(); } catch { /* ignore */ }
      try { pc.close(); } catch { /* ignore */ }
      return '';
    };
    const offer = await pc.createOffer();
    if (this.connGen !== gen) return abortHostOffer();
    await pc.setLocalDescription(offer);
    if (this.connGen !== gen) return abortHostOffer();
    await this.waitIceComplete(pc);
    if (this.connGen !== gen) return abortHostOffer();
    this.setStatus('Offer Ready — Share Invite / QR');
    return compressSDP(pc.localDescription!);
  }

  public async acceptWebRTCAnswer(answerCode: string): Promise<void> {
    if (!this.pendingHostPC) throw new Error('Create a Host Offer first.');
    const gen = this.connGen;
    const pc = this.pendingHostPC;
    const desc = await decompressSDP(answerCode);
    if (this.connGen !== gen || this.pendingHostPC !== pc) return;
    await pc.setRemoteDescription(desc);
    if (this.connGen !== gen || this.pendingHostPC !== pc) return;
    this.pendingHostPC = null;
    this.setStatus('WebRTC Handshake Accepted');
  }

  public async joinWebRTCOffer(offerCode: string, playerName: string, preset: number, avatar?: AvatarConfig): Promise<string> {
    this.disconnectAll();
    const gen = this.connGen;
    this.role = 'client';
    this.transport = 'webrtc';
    this.clientWelcomed = false;
    this.clientJoinName = playerName;
    this.clientJoinPreset = preset;
    this.clientJoinAvatar = avatar ? { ...avatar } : this.world.getPlayerAvatar(0);
    this.lastJoinSendMs = 0;
    const pc = new RTCPeerConnection(this.makeRtcConfig());
    this.clientPC = pc;

    const attachChannel = (dc: RTCDataChannel) => {
      dc.binaryType = 'arraybuffer';
      this.clientDC = dc;
      const sendJoinNow = () => {
        if (dc.readyState !== 'open') return;
        const pkt = encodeJoinPacket(this.clientJoinName, this.clientJoinPreset, this.clientJoinAvatar);
        this.txBytesWindow += pkt.byteLength;
        this.lastJoinSendMs = performance.now();
        dc.send(pkt);
        this.setStatus('Connected via WebRTC P2P');
      };
      dc.onmessage = (msg) => {
        if (!(msg.data instanceof ArrayBuffer)) return;
        const u8 = new Uint8Array(msg.data);
        this.rxBytesWindow += u8.byteLength;
        this.handleClientPacket(u8);
      };
      dc.onclose = () => {
        if (this.role === 'client') {
          this.setStatus('Disconnected from Host');
          this.disconnectAll();
        }
      };
      if (dc.readyState === 'open') {
        sendJoinNow();
      } else {
        dc.onopen = sendJoinNow;
      }
    };

    pc.ondatachannel = (ev) => attachChannel(ev.channel);

    const abortClientJoin = (): string => {
      if (this.clientPC === pc) this.clientPC = null;
      try { pc.close(); } catch { /* ignore */ }
      return '';
    };
    const remoteDesc = await decompressSDP(offerCode);
    if (this.connGen !== gen) return abortClientJoin();
    await pc.setRemoteDescription(remoteDesc);
    if (this.connGen !== gen) return abortClientJoin();
    const answer = await pc.createAnswer();
    if (this.connGen !== gen) return abortClientJoin();
    await pc.setLocalDescription(answer);
    if (this.connGen !== gen) return abortClientJoin();
    await this.waitIceComplete(pc);
    if (this.connGen !== gen) return abortClientJoin();
    this.setStatus('Answer Ready — Send to Host');
    return compressSDP(pc.localDescription!);
  }

  // --- 3. Optional LAN Signaling Helper (lan-signal.mjs, automatic 4-letter room codes) ---
  public async hostLanRoom(roomCode: string, signalUrl = 'http://localhost:3001'): Promise<void> {
    this.lanUrl = signalUrl.replace(/\/$/, '');
    this.roomCode = roomCode.toUpperCase().slice(0, 4);
    if (this.lanPollTimer) {
      window.clearInterval(this.lanPollTimer);
      this.lanPollTimer = 0;
    }
    const offerCode = await this.createWebRTCHostOffer();
    if (this.role !== 'host' || !this.pendingHostPC) return;
    const gen = this.connGen;
    const pendingPc = this.pendingHostPC;
    const room = this.roomCode;
    this.transport = 'lan';
    await fetch(`${this.lanUrl}/room/${room}/offer`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: offerCode,
    });
    if (this.connGen !== gen || this.role !== 'host' || this.transport !== 'lan' || this.pendingHostPC !== pendingPc) return;
    if (this.lanPollTimer) {
      window.clearInterval(this.lanPollTimer);
      this.lanPollTimer = 0;
    }
    this.setStatus(`LAN Room ${room} Ready`);
    const timerId = window.setInterval(async () => {
      if (this.connGen !== gen || this.role !== 'host' || this.transport !== 'lan' || this.pendingHostPC !== pendingPc) {
        window.clearInterval(timerId);
        if (this.lanPollTimer === timerId) this.lanPollTimer = 0;
        return;
      }
      try {
        const res = await fetch(`${this.lanUrl}/room/${room}/answer`);
        if (this.connGen !== gen || this.role !== 'host' || this.transport !== 'lan' || this.pendingHostPC !== pendingPc) return;
        if (res.status === 200) {
          const ans = await res.text();
          if (this.connGen !== gen || this.role !== 'host' || this.transport !== 'lan' || this.pendingHostPC !== pendingPc) return;
          if (ans.length > 10) {
            await this.acceptWebRTCAnswer(ans);
            window.clearInterval(timerId);
            if (this.lanPollTimer === timerId) this.lanPollTimer = 0;
          }
        }
      } catch { /* ignore poll errors */ }
    }, 1000);
    this.lanPollTimer = timerId;
  }

  public async joinLanRoom(roomCode: string, playerName: string, preset: number, signalUrl = 'http://localhost:3001', avatar?: AvatarConfig): Promise<void> {
    const startGen = this.connGen;
    this.lanUrl = signalUrl.replace(/\/$/, '');
    this.roomCode = roomCode.toUpperCase().slice(0, 4);
    const room = this.roomCode;
    const res = await fetch(`${this.lanUrl}/room/${room}/offer`);
    if (this.connGen !== startGen) return;
    if (!res.ok) throw new Error(`LAN room ${room} not found`);
    const offerCode = await res.text();
    if (this.connGen !== startGen) return;
    const answerCode = await this.joinWebRTCOffer(offerCode, playerName, preset, avatar);
    if (!answerCode || this.role !== 'client' || this.transport !== 'webrtc') return;
    const gen = this.connGen;
    this.transport = 'lan';
    await fetch(`${this.lanUrl}/room/${room}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: answerCode,
    });
    if (this.connGen !== gen || this.role !== 'client' || this.transport !== 'lan') return;
    this.setStatus(`Joined LAN Room ${room}`);
  }


  // --- 4. Multi-Client LAN Directory Auto-Signaling (via lan-signal.mjs /signal/:serverId) ---
  public startLanDirectorySignaling(serverId: string, signalUrl: string): void {
    this.lanUrl = signalUrl.replace(/\/$/, '');
    this.lanDirServerId = serverId;
    if (this.lanDirTimer) {
      window.clearInterval(this.lanDirTimer);
      this.lanDirTimer = 0;
    }
    if (this.role !== 'host' || !this.lanDirServerId) return;
    const gen = this.connGen;
    const handled = new Set<string>();
    const answered = new Set<string>();
    const timerId = window.setInterval(async () => {
      if (this.connGen !== gen || this.role !== 'host' || this.lanDirServerId !== serverId) {
        window.clearInterval(timerId);
        if (this.lanDirTimer === timerId) this.lanDirTimer = 0;
        return;
      }
      try {
        const res = await fetch(`${this.lanUrl}/signal/${encodeURIComponent(serverId)}/joins`);
        if (this.connGen !== gen || this.role !== 'host' || this.lanDirServerId !== serverId) return;
        if (!res.ok) return;
        const data = (await res.json()) as { pending?: Array<{ clientId: string; hasOffer: boolean; hasAnswer: boolean; answer: string }> };
        if (this.connGen !== gen || this.role !== 'host' || this.lanDirServerId !== serverId) return;
        for (const item of data.pending || []) {
          if (this.connGen !== gen || this.role !== 'host' || this.lanDirServerId !== serverId) return;
          if (!item.hasOffer && !handled.has(item.clientId)) {
            handled.add(item.clientId);
            const offer = await this.createLanClientOffer(item.clientId);
            if (this.connGen !== gen || this.role !== 'host' || this.lanDirServerId !== serverId) return;
            await fetch(`${this.lanUrl}/signal/${encodeURIComponent(serverId)}/${encodeURIComponent(item.clientId)}/offer`, {
              method: 'POST',
              headers: { 'Content-Type': 'text/plain' },
              body: offer,
            });
          } else if (item.hasAnswer && !answered.has(item.clientId)) {
            const pc = this.lanPendingClients.get(item.clientId);
            if (pc) {
              answered.add(item.clientId);
              const desc = await decompressSDP(item.answer);
              if (this.connGen !== gen || this.role !== 'host' || this.lanDirServerId !== serverId) return;
              await pc.setRemoteDescription(desc);
              this.lanPendingClients.delete(item.clientId);
            }
          }
        }
      } catch { /* ignore transient poll errors */ }
    }, 450);
    this.lanDirTimer = timerId;
  }

  private async createLanClientOffer(clientId: string): Promise<string> {
    const gen = this.connGen;
    const pc = new RTCPeerConnection(this.makeRtcConfig());
    const dc = pc.createDataChannel('roadblocks', { ordered: false, maxRetransmits: 0 });
    dc.binaryType = 'arraybuffer';
    this.lanPendingClients.set(clientId, pc);
    this.hostPendingPCs.add(pc);
    this.hostPendingDCs.add(dc);
    const peerId = 'lan-' + clientId;
    dc.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const u8 = new Uint8Array(ev.data);
      this.rxBytesWindow += u8.byteLength;
      this.handleHostPacket(peerId, u8, (reply) => {
        if (dc.readyState === 'open') {
          this.txBytesWindow += reply.byteLength;
          dc.send(reply as Uint8Array<ArrayBuffer>);
        }
      }, pc, dc);
    };
    dc.onclose = () => {
      this.hostPendingDCs.delete(dc);
      this.hostPendingPCs.delete(pc);
      this.removePeer(peerId);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.hostPendingDCs.delete(dc);
        this.hostPendingPCs.delete(pc);
        this.removePeer(peerId);
      }
    };
    const abortLanOffer = (): string => {
      this.lanPendingClients.delete(clientId);
      this.hostPendingDCs.delete(dc);
      this.hostPendingPCs.delete(pc);
      try { dc.close(); } catch { /* ignore */ }
      try { pc.close(); } catch { /* ignore */ }
      return '';
    };
    const offer = await pc.createOffer();
    if (this.connGen !== gen) return abortLanOffer();
    await pc.setLocalDescription(offer);
    if (this.connGen !== gen) return abortLanOffer();
    await this.waitIceComplete(pc, 2000);
    if (this.connGen !== gen) return abortLanOffer();
    return compressSDP(pc.localDescription!);
  }

  public async joinLanDirectoryServer(
    serverId: string,
    signalUrl: string,
    playerName: string,
    avatar: AvatarConfig
  ): Promise<void> {
    const startGen = this.connGen;
    this.lanUrl = signalUrl.replace(/\/$/, '');
    const clientId = 'c-' + Math.random().toString(36).slice(2, 9);
    await fetch(`${this.lanUrl}/signal/${encodeURIComponent(serverId)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId }),
    });
    if (this.connGen !== startGen) return;
    // Poll for host's offer (up to 6s)
    let offerCode = '';
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (this.connGen !== startGen) return;
      const res = await fetch(`${this.lanUrl}/signal/${encodeURIComponent(serverId)}/${encodeURIComponent(clientId)}/offer`);
      if (this.connGen !== startGen) return;
      if (res.status === 200) {
        offerCode = await res.text();
        if (this.connGen !== startGen) return;
        if (offerCode.length > 10) break;
      }
      await new Promise((r) => setTimeout(r, 250));
      if (this.connGen !== startGen) return;
    }
    if (!offerCode) throw new Error('Timed out waiting for LAN host offer');
    const answerCode = await this.joinWebRTCOffer(offerCode, playerName, 0, avatar);
    if (!answerCode || this.role !== 'client' || this.transport !== 'webrtc') return;
    const gen = this.connGen;
    this.transport = 'lan';
    await fetch(`${this.lanUrl}/signal/${encodeURIComponent(serverId)}/${encodeURIComponent(clientId)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: answerCode,
    });
    if (this.connGen !== gen || this.role !== 'client' || this.transport !== 'lan') return;
    this.setStatus('Connected via LAN WebRTC');
  }


  // --- 5. Server-Centered Binary WebSocket Room Transport (with Host Migration) ---
  public attachWebSocketRoom(
    ws: WebSocket,
    isHost: boolean,
    slot: number,
    playerName: string,
    avatar: AvatarConfig,
    customPixels?: number[] | null
  ): void {
    this.disconnectAll();
    this.wsRoom = ws;
    this.transport = 'ws';
    this.role = isHost ? 'host' : 'client';
    this.localSlot = slot;
    this.clientJoinName = playerName;
    this.clientJoinAvatar = { ...avatar };
    this.clientCustomPixels = customPixels ? [...customPixels] : null;
    this.clientWelcomed = isHost;
    this.localNeedsSnap = !isHost;
    this.localHasFirstSnap = isHost;
    this.lastToolChangeSeq = 0;
    this.lastSentButtons = 0;
    this.predSeq.fill(0);
    this.renderErrX = 0;
    this.renderErrY = 0;
    this.renderErrZ = 0;
    // Clear any stale solo/bot inputs & flags so local/remote players never walk on their own!
    this.world.inMoveX.fill(0);
    this.world.inMoveZ.fill(0);
    this.world.inButtons.fill(0);
    this.world.inPrevButtons.fill(0);
    this.world.pIsBot.fill(0);
    this.world.pNames[slot] = playerName;
    this.world.setPlayerAvatar(slot, avatar);
    this.world.setPlayerCustomTShirt(slot, this.clientCustomPixels);
    this.setStatus(isHost ? 'Online Server (Host)' : 'Online Server (Joining...)');

    if (!isHost && ws.readyState === WebSocket.OPEN) {
      // Room control create_room/join_room already emits PKT_WELCOME; only send custom T-shirt here.
      // If PKT_WELCOME hasn't arrived within 250ms, tickNetwork will automatically send PKT_JOIN retry.
      if (this.clientCustomPixels) {
        const tp = encodeCustomTShirtPacket(slot, this.clientCustomPixels);
        this.txBytesWindow += tp.byteLength;
        ws.send(tp);
      }
      this.lastJoinSendMs = performance.now();
    }
  }

  /**
   * Seamlessly rebinds the active WebSocket after an automatic mid-game reconnect
   * without tearing down the local WorldState or kicking the player back to the lobby.
   */
  public rebindWebSocket(ws: WebSocket, slot?: number): void {
    if (this.transport !== 'ws') return;
    this.wsRoom = ws;
    if (typeof slot === 'number' && slot >= 0 && slot < MAX_PLAYERS) {
      this.localSlot = slot;
    }
    this.clientWelcomed = this.role === 'host';
    this.localNeedsSnap = this.role === 'client';
    this.localHasFirstSnap = this.role === 'host';
    this.lastSentButtons = 0;
    this.predSeq.fill(0);
    this.renderErrX = 0;
    this.renderErrY = 0;
    this.renderErrZ = 0;
    this.lastSnapSimTime = -1;
    if (this.role === 'client' && ws.readyState === WebSocket.OPEN) {
      const joinPkt = encodeJoinPacket(this.clientJoinName, 0, this.clientJoinAvatar);
      this.txBytesWindow += joinPkt.byteLength;
      ws.send(joinPkt);
      if (this.clientCustomPixels) {
        const tp = encodeCustomTShirtPacket(this.localSlot, this.clientCustomPixels);
        this.txBytesWindow += tp.byteLength;
        ws.send(tp);
      }
      this.lastJoinSendMs = performance.now();
    }
    this.setStatus(this.role === 'host' ? 'Online Server (Host)' : `Reconnected (Slot #${this.localSlot + 1})`);
  }

  public markLocalToolChanged(): void {
    this.lastToolChangeSeq = this.inputSeq + 1;
  }

  public sendRemoteEvent(name: string, payload: string): void {
    if (this.role === 'solo') return;
    const pkt = encodeRemoteEventPacket(this.localSlot, name, payload);
    if (this.role === 'host') {
      this.cb.onRemoteEvent?.(this.localSlot, name, payload);
    } else if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
      this.txBytesWindow += pkt.byteLength;
      this.wsRoom.send(pkt);
    } else if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
      this.txBytesWindow += pkt.byteLength;
      this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: pkt.slice() });
    } else if (this.clientDC && this.clientDC.readyState === 'open') {
      this.txBytesWindow += pkt.byteLength;
      this.clientDC.send(pkt);
    }
  }

  public sendBrickClick(brickIdx: number): void {
    if (this.role !== 'client') return;
    const pkt = encodeClickBrickPacket(brickIdx);
    if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
      this.txBytesWindow += pkt.byteLength;
      this.wsRoom.send(pkt);
    } else if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
      this.txBytesWindow += pkt.byteLength;
      this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: pkt.slice() });
    } else if (this.clientDC && this.clientDC.readyState === 'open') {
      this.txBytesWindow += pkt.byteLength;
      this.clientDC.send(pkt);
    }
  }

  public sendGuiClick(name: string, itemId?: string): void {
    if (this.role !== 'client') return;
    const pkt = encodeGuiClickPacket(name, itemId);
    if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
      this.txBytesWindow += pkt.byteLength;
      this.wsRoom.send(pkt);
    } else if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
      this.txBytesWindow += pkt.byteLength;
      this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: pkt.slice() });
    } else if (this.clientDC && this.clientDC.readyState === 'open') {
      this.txBytesWindow += pkt.byteLength;
      this.clientDC.send(pkt);
    }
  }

  public broadcastRemoteEvent(targetSlot: number, name: string, payload: string): void {
    if (this.role !== 'host') return;
    this.broadcastRaw(encodeRemoteEventPacket(targetSlot, name, payload));
  }

  public broadcastScriptFx(fxKind: number, a: number, b: number, c: number, d: number, text = ''): void {
    if (this.role !== 'host') return;
    this.broadcastRaw(encodeScriptFxPacket(fxKind, a, b, c, d, text));
  }

  public promoteToWebSocketHost(): void {
    if (this.transport !== 'ws') return;
    this.role = 'host';
    this.clientWelcomed = true;
    this.setStatus('Online Server (Host Migrated)');
  }

  public handleWebSocketBinary(ab: ArrayBuffer): void {
    if (this.transport !== 'ws') return;
    const u8 = new Uint8Array(ab);
    this.rxBytesWindow += u8.byteLength;
    if (this.role === 'host') {
      // Server wraps client->host packets as [0xFE, senderSlot, ...payload]
      if (u8.length < 3 || u8[0] !== 0xfe) return;
      const senderSlot = u8[1];
      const inner = u8.subarray(2);
      const peerId = `ws-slot-${senderSlot}`;
      this.handleHostPacket(peerId, inner, (reply) => {
        if (this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
          // Prefix [0xFD, senderSlot, ...reply] for server unicast
          if (2 + reply.byteLength <= TX_WS_UNICAST_U8.byteLength) {
            TX_WS_UNICAST_U8[0] = 0xfd;
            TX_WS_UNICAST_U8[1] = senderSlot & 0xff;
            TX_WS_UNICAST_U8.set(reply, 2);
            const out = TX_WS_UNICAST_U8.subarray(0, 2 + reply.byteLength);
            this.txBytesWindow += out.byteLength;
            this.wsRoom.send(out);
          } else {
            const out = new Uint8Array(2 + reply.byteLength);
            out[0] = 0xfd;
            out[1] = senderSlot & 0xff;
            out.set(reply, 2);
            this.txBytesWindow += out.byteLength;
            this.wsRoom.send(out);
          }
        }
      }, undefined, undefined, senderSlot);
    } else {
      this.handleClientPacket(u8);
    }
  }

  // --- Packet Handling & 30 Hz Tick ---
  private allocateSlot(peerId: string, name: string, preset: number, pc?: RTCPeerConnection, dc?: RTCDataChannel, preferredSlot?: number): PeerConn | null {
    const existing = this.peers.find((p) => p.id === peerId);
    if (existing) return existing;

    // Honor server-assigned WebSocket slot when provided; else prefer empty slot or replace a bot (never slot 0 host)
    let slot = -1;
    if (preferredSlot !== undefined && preferredSlot > 0 && preferredSlot < MAX_PLAYERS) {
      const stale = this.peers.find((p) => p.slot === preferredSlot && p.id !== peerId);
      if (stale) this.removePeer(stale.id);
      slot = preferredSlot;
    }
    if (slot < 0) {
      for (let i = 1; i < MAX_PLAYERS; i++) {
        if (!this.world.pConnected[i]) { slot = i; break; }
      }
    }
    if (slot < 0) {
      for (let i = MAX_PLAYERS - 1; i >= 1; i--) {
        if (this.world.pIsBot[i]) { slot = i; break; }
      }
    }
    if (slot < 0) return null;

    this.world.pConnected[slot] = 1;
    this.world.pIsBot[slot] = 0;
    this.world.pNames[slot] = name || `Player${slot + 1}`;
    this.world.pPreset[slot] = preset % 8;
    this.world.pKos[slot] = 0;
    this.world.pWins[slot] = 0;
    if (this.world.mode === MODE_DISASTER && this.world.lobbySpawnCount > 0) {
      this.world.pEliminated[slot] = this.world.roundPhase === 'active' ? 1 : 0;
      this.world.spawnPlayerAtLobby(slot);
    } else {
      this.world.spawnPlayerAtMapSpawn(slot);
    }

    const peer: PeerConn = { id: peerId, slot, pc, dc, lastSeq: 0, hasInput: false, lastSeenMs: performance.now() };
    this.peers.push(peer);
    this.cb.onPeerCountChange(this.peers.length);
    return peer;
  }

  public removePeer(peerId: string): void {
    const idx = this.peers.findIndex((p) => p.id === peerId);
    if (idx < 0) return;
    const [p] = this.peers.splice(idx, 1);
    try { p.dc?.close(); } catch { /* ignore */ }
    try { p.pc?.close(); } catch { /* ignore */ }
    if (p.slot > 0 && p.slot < MAX_PLAYERS) {
      this.world.pConnected[p.slot] = 0;
      this.world.pAlive[p.slot] = 0;
      this.world.pSeatedBrick[p.slot] = -1;
      this.hostInputTick[p.slot] = -1;
      this.cb.onChat(p.slot, `${this.world.pNames[p.slot]} left the server.`);
    }
    this.cb.onPeerCountChange(this.peers.length);
    if (this.role === 'host') {
      this.setStatus(`Host (${this.peers.length} peer${this.peers.length === 1 ? '' : 's'})`);
    }
  }

  private handleHostPacket(
    peerId: string,
    u8: Uint8Array,
    reply: (pkt: Uint8Array) => void,
    pc?: RTCPeerConnection,
    dc?: RTCDataChannel,
    preferredSlot?: number
  ): void {
    if (u8.length < 1) return;
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const kind = view.getUint8(0);
    if (kind === PKT_JOIN) {
      if (u8.length < 3) return;
      const preset = view.getUint8(1);
      const len = view.getUint8(2);
      if (3 + len > u8.length) return;
      const name = TEXT_DEC.decode(u8.subarray(3, 3 + len));
      const avOff = 3 + len;
      const hasAv = avOff < u8.length && u8[avOff] === 1 && avOff + 1 + AVATAR_BYTES <= u8.length;
      const joinAvatar = hasAv ? unpackAvatarBytes(u8, avOff + 1) : null;
      const already = this.peers.some((p) => p.id === peerId);
      const peer = this.allocateSlot(peerId, name, preset, pc, dc, preferredSlot);
      if (peer) {
        if (joinAvatar) {
          this.world.setPlayerAvatar(peer.slot, joinAvatar);
        }
        reply(encodeWelcomePacket(peer.slot, this.world.mode, this.world.disasterType, this.world.pNames, this.world.pAvatar, this.world.disasterMapId, this.world.roundId));
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (this.world.pConnected[i] && this.world.pHasCustomTShirt[i]) {
            reply(encodeCustomTShirtPacket(i, this.world.getPlayerCustomTShirt(i)));
          }
        }
        if (!already) {
          if (this.hostTagState.size > 0) {
            const syncOps = this.getLateJoinTagOps();
            if (syncOps.length > 0) {
              const chunks = encodeTagOpsPackets(syncOps);
              for (let ci = 0; ci < chunks.length; ci++) {
                reply(chunks[ci]);
              }
            }
          }
          this.world.bSyncAllDynTicks = 6;
          this.world.bSyncAllBricksTicks = Math.min(30, Math.ceil(this.world.bChangedCount / 160) + 2);
          this.broadcastRaw(encodeAvatarPacket(peer.slot, joinAvatar || this.world.getPlayerAvatar(peer.slot), this.world.pNames[peer.slot]));
          this.broadcastRaw(encodeChatPacket(peer.slot, `${name} joined the game!`));
          // Scripted looks: clear the reused slot, then re-send every look (broadcast: idempotent, and the WS unicast buffer is only 520 B)
          this.world.setPlayerLook(peer.slot, null);
          for (let i = 0; i < MAX_PLAYERS; i++) {
            if (i === peer.slot || (this.world.pConnected[i] && this.world.pLook[i])) this.broadcastRaw(encodeCharLookPacket(i, this.world.pLook[i]));
          }
          this.cb.onChat(peer.slot, `${name} joined the game!`);
        }
      }
    } else if (kind === PKT_AVATAR) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer) return;
      const slot = peer.slot;
      if (slot >= 0 && slot < MAX_PLAYERS && u8.length >= 2 + AVATAR_BYTES) {
        const av = unpackAvatarBytes(u8, 2);
        this.world.setPlayerAvatar(slot, av);
        this.broadcastRaw(encodeAvatarPacket(slot, av, this.world.pNames[slot]));
      }
    } else if (kind === PKT_CUSTOM_TSHIRT) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer) return;
      const slot = peer.slot;
      if (slot >= 0 && slot < MAX_PLAYERS && shirtRes(u8.length - 2)) {
        const px = u8.subarray(2);
        this.world.setPlayerCustomTShirt(slot, px);
        this.broadcastRaw(encodeCustomTShirtPacket(slot, px));
      }
    } else if (kind === PKT_LEAVE) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer) return;
      this.removePeer(peerId);
    } else if (kind === PKT_INPUT && u8.length >= 24) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer) return;
      peer.lastSeenMs = performance.now();
      const inp = decodeInputPacket(view);
      const seq = inp.seq >>> 0;
      const hasInput = peer.hasInput ?? (peer.lastSeq !== 0);
      if (hasInput && !isSeqNewer(seq, peer.lastSeq)) return;
      peer.hasInput = true;
      peer.lastSeq = seq;
      const s = peer.slot;
      let mx = Number.isFinite(inp.moveX) ? Math.max(-1, Math.min(1, inp.moveX)) : 0;
      let mz = Number.isFinite(inp.moveZ) ? Math.max(-1, Math.min(1, inp.moveZ)) : 0;
      const mag = Math.hypot(mx, mz);
      if (mag > 1.001) {
        mx /= mag;
        mz /= mag;
      }
      this.world.inMoveX[s] = mx;
      this.world.inMoveZ[s] = mz;
      this.world.inYaw[s] = Number.isFinite(inp.yaw) ? inp.yaw : this.world.inYaw[s];
      this.world.inPitch[s] = Number.isFinite(inp.pitch) ? Math.max(-1.55, Math.min(1.55, inp.pitch)) : this.world.inPitch[s];
      const btns = inp.buttons & 0xff;
      if (this.hostInputTick[s] === this.world.tick) {
        this.world.inButtons[s] = btns | (this.world.inButtons[s] & EDGE_BTN_MASK);
      } else {
        this.world.inButtons[s] = btns;
        this.hostInputTick[s] = this.world.tick;
      }
      this.world.pToolSlot[s] = Math.max(0, Math.min(15, inp.toolSlot | 0));
    } else if (kind === PKT_CHAT) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer || u8.length < 3) return;
      const slot = peer.slot;
      const len = view.getUint8(2);
      if (3 + len > u8.length) return;
      const txt = sliceSafeChars(TEXT_DEC.decode(u8.subarray(3, 3 + len)), 120);
      this.cb.onChat(slot, txt);
      this.broadcastRaw(encodeChatPacket(slot, txt));
    } else if (kind === PKT_REMOTE_EVENT) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer || u8.length < 4) return;
      const slot = peer.slot;
      let o = 2;
      const nLen = view.getUint8(o++);
      if (o + nLen > u8.length) return;
      const evName = nLen > 0 ? sliceSafeChars(TEXT_DEC.decode(u8.subarray(o, o + nLen)), 48) : '';
      o += nLen;
      const pLen = o < u8.length ? view.getUint8(o++) : 0;
      if (o + pLen > u8.length) return;
      const payload = pLen > 0 ? sliceSafeChars(TEXT_DEC.decode(u8.subarray(o, o + pLen)), 160) : '';
      if (evName) this.cb.onRemoteEvent?.(slot, evName, payload);
    } else if (kind === PKT_CLICK_BRICK) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer || u8.length < 3) return;
      const bIdx = view.getUint16(1, true);
      this.cb.onClickBrick?.(peer.slot, bIdx);
    } else if (kind === PKT_GUI_CLICK) {
      const peer = this.peers.find((p) => p.id === peerId);
      if (!peer) return;
      const click = decodeGuiClickPacket(u8);
      if (!click) return;
      this.cb.onGuiClick?.(peer.slot, click.name, click.itemId);
    } else if (kind === PKT_PING && u8.length >= 9) {
      reply(encodePongPacket(view.getFloat64(1, true)));
    }
  }

  private getRxView(u8: Uint8Array): DataView {
    if (
      this.cachedRxView !== null &&
      this.cachedRxBuf === u8.buffer &&
      this.cachedRxOff === u8.byteOffset &&
      this.cachedRxLen === u8.byteLength
    ) {
      return this.cachedRxView;
    }
    const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    this.cachedRxBuf = u8.buffer;
    this.cachedRxOff = u8.byteOffset;
    this.cachedRxLen = u8.byteLength;
    this.cachedRxView = v;
    return v;
  }

  private handleClientPacket(u8: Uint8Array): void {
    if (u8.byteLength === 0) return;
    const kind = u8[0];
    const view = this.getRxView(u8);
    if (kind === PKT_WELCOME) {
      if (u8.length < 6) return;
      let o = 1;
      const nextSlot = view.getUint8(o++);
      if (nextSlot >= MAX_PLAYERS) return;
      const mode = view.getUint8(o++);
      const disaster = view.getUint8(o++);
      const mapId = view.getUint8(o++);
      const roundId = view.getUint8(o++);
      const alreadyActive =
        this.clientWelcomed &&
        this.localHasFirstSnap &&
        this.localSlot === nextSlot &&
        mode === this.world.mode;
      this.localSlot = nextSlot;
      for (let i = 0; i < MAX_PLAYERS && o < u8.length; i++) {
        const len = view.getUint8(o++);
        if (o + len > u8.length) break;
        this.world.pNames[i] = TEXT_DEC.decode(u8.subarray(o, o + len));
        o += len;
      }
      if (o < u8.length && u8[o] === 1 && o + 1 + MAX_PLAYERS * AVATAR_BYTES <= u8.length) {
        this.world.pAvatar.set(u8.subarray(o + 1, o + 1 + MAX_PLAYERS * AVATAR_BYTES), 0);
      }
      if (alreadyActive) {
        return;
      }
      this.clientWelcomed = true;
      this.localNeedsSnap = true;
      this.localHasFirstSnap = false;
      this.lastSentButtons = 0;
      this.predSeq.fill(0);
      this.renderErrX = 0;
      this.renderErrY = 0;
      this.renderErrZ = 0;
      this.lastSnapSimTime = -1;
      this.lastReconciledAckSeq = 0;
      this.dupAckCount = 0;
      this.dynInterp.clear();
      this.debrisInterp.clear();
      this.projInterp.clear();
      this.setStatus(`Connected (Slot #${this.localSlot + 1})`);
      this.cb.onRoundSync(mode, disaster, '', mapId, roundId);
      this.cb.onWelcome?.();
    } else if (kind === PKT_SNAPSHOT) {
      if (view.byteLength < 65) return;
      const snapTick = view.getUint32(4, true);
      if (this.lastSnapSimTime >= 0 && snapTick < this.lastSnapSimTime && this.lastSnapSimTime - snapTick < 300) {
        return; // Drop out-of-order snapshot by monotonic tick
      }
      this.lastSnapSimTime = snapTick;
      const ackSeq = view.byteLength >= 12 ? view.getUint32(8, true) : 0;
      const preserveTool = this.lastToolChangeSeq > 0 && ackSeq < this.lastToolChangeSeq;
      this.appliedCorrScratch[0] = 0;
      this.appliedCorrScratch[1] = 0;
      this.appliedCorrScratch[2] = 0;
      const now = this.clock();
      this.snapNowMs = now;
      this.debrisInterp.beginSnapshot();
      applySnapshotPacket(
        view,
        this.world,
        this.localSlot,
        this.onSnapRoundChange,
        this.localNeedsSnap,
        preserveTool,
        null,
        this.appliedCorrScratch,
        this.srvLocalStateScratch,
        this.onSnapDynBody,
        this.onSnapDebris
      );
      this.debrisInterp.endSnapshot(this.world.debrisActiveCount >= MAX_SNAP_DEBRIS);
      this.projInterp.onSnapshot(now, this.world, this.localSlot);
      if (this.localNeedsSnap || Number.isNaN(this.appliedCorrScratch[0])) {
        this.predSeq.fill(0);
        this.renderErrX = 0;
        this.renderErrY = 0;
        this.renderErrZ = 0;
        this.lastReconciledAckSeq = ackSeq;
        this.dupAckCount = 0;
      } else if (ackSeq > 0 && ackSeq === this.lastReconciledAckSeq && this.inputSeq > ackSeq && ++this.dupAckCount === 1) {
        // Single-tick server empty jitter while newer inputs are in flight: wait 1 tick for ackSeq+1 instead of false-snapping
      } else {
        if (ackSeq !== this.lastReconciledAckSeq) {
          this.lastReconciledAckSeq = ackSeq;
          this.dupAckCount = 0;
        }
        this.renderErrScratch[0] = this.renderErrX;
        this.renderErrScratch[1] = this.renderErrY;
        this.renderErrScratch[2] = this.renderErrZ;
        const hardSnapped = reconcileLocalPlayerWithReplay(
          this.world,
          this.localSlot,
          ackSeq,
          this.inputSeq,
          this.srvLocalStateScratch,
          this.replayBuf,
          this.renderErrScratch,
          true
        );
        if (hardSnapped) {
          this.predSeq.fill(0);
        }
        this.renderErrX = this.renderErrScratch[0];
        this.renderErrY = this.renderErrScratch[1];
        this.renderErrZ = this.renderErrScratch[2];
      }
      this.localNeedsSnap = false;
      this.localHasFirstSnap = true;
      this.interp.pushSnapshot(now, this.world);
      this.interp.sampleRemotePlayers(now, this.localSlot, this.world);
    } else if (kind === PKT_CHAT) {
      if (u8.length < 3) return;
      const slot = view.getUint8(1);
      if (slot >= MAX_PLAYERS) return;
      const len = view.getUint8(2);
      if (3 + len > u8.length) return;
      const txt = TEXT_DEC.decode(u8.subarray(3, 3 + len));
      this.cb.onChat(slot, txt);
    } else if (kind === PKT_AVATAR) {
      if (u8.length < 2) return;
      const slot = view.getUint8(1);
      if (slot >= 0 && slot < MAX_PLAYERS && u8.length >= 2 + AVATAR_BYTES) {
        this.world.setPlayerAvatar(slot, unpackAvatarBytes(u8, 2));
        const nameOff = 2 + AVATAR_BYTES;
        if (u8.length > nameOff) {
          const nameLen = view.getUint8(nameOff);
          if (nameLen > 0 && nameOff + 1 + nameLen <= u8.length) {
            this.world.pNames[slot] = TEXT_DEC.decode(u8.subarray(nameOff + 1, nameOff + 1 + nameLen));
          }
        }
      }
    } else if (kind === PKT_CUSTOM_TSHIRT) {
      if (u8.length < 2) return;
      const slot = view.getUint8(1);
      if (slot >= 0 && slot < MAX_PLAYERS && shirtRes(u8.length - 2)) {
        this.world.setPlayerCustomTShirt(slot, u8.subarray(2));
      }
    } else if (kind === PKT_ROUND) {
      if (u8.length < 8) return;
      const mode = view.getUint8(1);
      const disaster = view.getUint8(2);
      const mapId = view.getUint8(3);
      const roundId = view.getUint8(4);
      const d2 = view.getUint8(5);
      const ev = view.getUint8(6);
      const len = view.getUint8(7);
      if (8 + len > u8.length) return;
      const txt = TEXT_DEC.decode(u8.subarray(8, 8 + len));
      this.cb.onRoundSync(mode, disaster, txt, mapId, roundId, d2, ev);
    } else if (kind === PKT_SCRIPT_HUD) {
      if (u8.length < 3) return;
      let o = 1;
      const hudKind = view.getUint8(o++);
      const lenA = view.getUint8(o++);
      if (o + lenA > u8.length) return;
      const textA = TEXT_DEC.decode(u8.subarray(o, o + lenA)); o += lenA;
      const lenB = o < u8.length ? view.getUint8(o++) : 0;
      if (o + lenB > u8.length) return;
      const textB = lenB > 0 ? TEXT_DEC.decode(u8.subarray(o, o + lenB)) : '';
      if (hudKind === 5 && textA) this.cb.onPortalPlace?.(textA);
      this.cb.onScriptHud?.(hudKind, textA, textB);
    } else if (kind === PKT_REMOTE_EVENT) {
      if (u8.length < 2) return;
      let o = 1;
      const targetSlot = view.getUint8(o++);
      if (targetSlot !== 0xff && targetSlot !== this.localSlot) return;
      const nLen = o < u8.length ? view.getUint8(o++) : 0;
      if (o + nLen > u8.length) return;
      const evName = nLen > 0 ? TEXT_DEC.decode(u8.subarray(o, o + nLen)) : ''; o += nLen;
      const pLen = o < u8.length ? view.getUint8(o++) : 0;
      if (o + pLen > u8.length) return;
      const payload = pLen > 0 ? TEXT_DEC.decode(u8.subarray(o, o + pLen)) : '';
      if (evName) this.cb.onRemoteEvent?.(targetSlot, evName, payload);
    } else if (kind === PKT_SCRIPT_FX && u8.length >= 19) {
      let o = 1;
      const fxKind = view.getUint8(o++);
      const a = view.getFloat32(o, true); o += 4;
      const b = view.getFloat32(o, true); o += 4;
      const c = view.getFloat32(o, true); o += 4;
      const d = view.getFloat32(o, true); o += 4;
      const tLen = o < u8.length ? view.getUint8(o++) : 0;
      if (o + tLen > u8.length) return;
      const text = tLen > 0 ? TEXT_DEC.decode(u8.subarray(o, o + tLen)) : '';
      this.cb.onScriptFx?.(fxKind, a, b, c, d, text);
    } else if (kind === PKT_CHAR_LOOK) {
      const m = decodeCharLookPacket(u8);
      if (m) this.world.setPlayerLook(m.slot, m.look);
    } else if (kind === PKT_GUI_OP) {
      const msg = decodeGuiOpPacket(u8);
      if (msg) this.cb.onGuiOp?.(msg);
    } else if (kind === PKT_PONG && u8.length >= 9) {
      const sentTs = view.getFloat64(1, true);
      const rtt = Math.max(1, Math.min(9999, performance.now() - sentTs));
      this.pingMs = this.pingMs > 0 ? this.pingMs * 0.7 + rtt * 0.3 : rtt;
    } else if (kind === PKT_TAG_OP && u8.length >= 3) {
      applyTagOpsPacket(view, u8, this.world);
    }
  }

  public broadcastRaw(pkt: Uint8Array<ArrayBuffer>): void {
    if (this.role !== 'host') return;
    if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
      this.txBytesWindow += pkt.byteLength;
      this.wsRoom.send(pkt);
      return;
    }
    if (this.bc) {
      this.txBytesWindow += pkt.byteLength;
      this.bc.postMessage({ from: 'host', to: 'all', data: pkt.slice() });
    }
    for (let i = 0; i < this.peers.length; i++) {
      const dc = this.peers[i].dc;
      if (dc && dc.readyState === 'open') {
        this.txBytesWindow += pkt.byteLength;
        dc.send(pkt);
      }
    }
  }

  public sendRawToSlot(slot: number, pkt: Uint8Array<ArrayBuffer>): void {
    if (this.role !== 'host') return;
    if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
      if (2 + pkt.byteLength <= TX_WS_UNICAST_U8.byteLength) {
        TX_WS_UNICAST_U8[0] = 0xfd;
        TX_WS_UNICAST_U8[1] = slot & 0xff;
        TX_WS_UNICAST_U8.set(pkt, 2);
        const out = TX_WS_UNICAST_U8.subarray(0, 2 + pkt.byteLength);
        this.txBytesWindow += out.byteLength;
        this.wsRoom.send(out);
      } else {
        const out = new Uint8Array(2 + pkt.byteLength);
        out[0] = 0xfd;
        out[1] = slot & 0xff;
        out.set(pkt, 2);
        this.txBytesWindow += out.byteLength;
        this.wsRoom.send(out);
      }
      return;
    }
    const peer = this.peers.find((p) => p.slot === slot);
    if (!peer) return;
    if (this.bc) {
      this.txBytesWindow += pkt.byteLength;
      this.bc.postMessage({ from: 'host', to: peer.id, data: pkt.slice() });
    }
    const dc = peer.dc;
    if (dc && dc.readyState === 'open') {
      this.txBytesWindow += pkt.byteLength;
      dc.send(pkt);
    }
  }

  public sendChat(text: string): void {
    if (this.role === 'solo') return;
    const pkt = encodeChatPacket(this.localSlot, text);
    if (this.role === 'host') {
      this.broadcastRaw(pkt);
    } else if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
      this.txBytesWindow += pkt.byteLength;
      this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: pkt.slice() });
    } else if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
      this.txBytesWindow += pkt.byteLength;
      this.wsRoom.send(pkt);
    } else if (this.clientDC && this.clientDC.readyState === 'open') {
      this.txBytesWindow += pkt.byteLength;
      this.clientDC.send(pkt);
    }
  }

  public broadcastRoundChange(
    mode: number,
    disaster: number,
    winnerText: string,
    mapId = 0,
    roundId = 0,
    disaster2 = 0,
    event = 0
  ): void {
    this.hostTagState.clear();
    if (this.role !== 'host') return;
    this.broadcastRaw(encodeRoundPacket(mode, disaster, winnerText, mapId, roundId, disaster2, event));
  }

  /**
   * Called at 30 Hz from the simulation loop (zero allocations on WebRTC path).
   */
  public tickNetwork(nowMs: number): void {
    if (this.role === 'host') {
      // Timeout stale BroadcastChannel peers after 8 seconds
      if (this.transport === 'broadcast') {
        for (let i = this.peers.length - 1; i >= 0; i--) {
          if (nowMs - this.peers[i].lastSeenMs > 8000) {
            this.removePeer(this.peers[i].id);
          }
        }
      }
      if (this.peers.length > 0) {
        const baseSnap = encodeSnapshotPacket(this.world, 0);
        if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
          const snapLen = baseSnap.byteLength;
          if (snapLen + 2 <= TX_UNICAST_BUF.byteLength) {
            TX_UNICAST_BUF[0] = 0xfd;
            TX_UNICAST_BUF.set(baseSnap, 2);
            for (let i = 0; i < this.peers.length; i++) {
              const p = this.peers[i];
              TX_UNICAST_BUF[1] = p.slot & 0xff;
              TX_UNICAST_VIEW.setUint32(10, p.lastSeq >>> 0, true);
              const slice = TX_UNICAST_BUF.subarray(0, snapLen + 2);
              this.txBytesWindow += slice.byteLength;
              this.wsRoom.send(slice);
            }
          } else {
            const dynOut = new Uint8Array(snapLen + 2);
            const dynView = new DataView(dynOut.buffer);
            dynOut[0] = 0xfd;
            dynOut.set(baseSnap, 2);
            for (let i = 0; i < this.peers.length; i++) {
              const p = this.peers[i];
              dynOut[1] = p.slot & 0xff;
              dynView.setUint32(10, p.lastSeq >>> 0, true);
              this.txBytesWindow += dynOut.byteLength;
              this.wsRoom.send(dynOut);
            }
          }
        } else {
          const snapLen = baseSnap.byteLength;
          for (let i = 0; i < this.peers.length; i++) {
            const p = this.peers[i];
            const slotIdx = (p.slot >= 0 && p.slot < MAX_PLAYERS) ? p.slot : (i % MAX_PLAYERS);
            const peerU8 = TX_PEER_SNAP_U8[slotIdx];
            const peerView = TX_PEER_SNAP_VIEW[slotIdx];
            let peerSlice: Uint8Array<ArrayBuffer>;
            if (snapLen <= peerU8.byteLength) {
              peerU8.set(baseSnap, 0);
              peerView.setUint32(8, p.lastSeq >>> 0, true);
              peerSlice = peerU8.subarray(0, snapLen);
            } else {
              TX_SNAP_VIEW.setUint32(8, p.lastSeq >>> 0, true);
              peerSlice = baseSnap;
            }
            if (this.bc) {
              this.txBytesWindow += peerSlice.byteLength;
              this.bc.postMessage({ from: 'host', to: p.id, data: peerSlice });
            }
            const dc = p.dc;
            if (dc && dc.readyState === 'open') {
              this.txBytesWindow += peerSlice.byteLength;
              dc.send(peerSlice);
            }
          }
        }
      }
    } else if (this.role === 'client') {
      // Retry PKT_JOIN until host sends PKT_WELCOME (prevents lost handshake on UDP DataChannel)
      if (!this.clientWelcomed && nowMs - this.lastJoinSendMs >= 250) {
        if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
          const joinPkt = encodeJoinPacket(this.clientJoinName, this.clientJoinPreset, this.clientJoinAvatar);
          this.txBytesWindow += joinPkt.byteLength;
          this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: joinPkt.slice() });
          this.lastJoinSendMs = nowMs;
        } else if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
          const joinPkt = encodeJoinPacket(this.clientJoinName, this.clientJoinPreset, this.clientJoinAvatar);
          this.txBytesWindow += joinPkt.byteLength;
          this.wsRoom.send(joinPkt);
          if (this.clientCustomPixels) {
            const tp = encodeCustomTShirtPacket(this.localSlot, this.clientCustomPixels);
            this.txBytesWindow += tp.byteLength;
            this.wsRoom.send(tp);
          }
          this.lastJoinSendMs = nowMs;
        } else if (this.clientDC && this.clientDC.readyState === 'open') {
          const joinPkt = encodeJoinPacket(this.clientJoinName, this.clientJoinPreset, this.clientJoinAvatar);
          this.txBytesWindow += joinPkt.byteLength;
          this.clientDC.send(joinPkt);
          this.lastJoinSendMs = nowMs;
        }
      }
      if (!this.clientWelcomed || !this.localHasFirstSnap) {
        // Do NOT send PKT_INPUT before PKT_WELCOME + first spawn snapshot arrive!
      } else {
        const s = this.localSlot;
        const btns = this.world.inButtons[s];
        const isCritical = btns !== 0 || (this.world.inMoveX[s] === 0 && this.world.inMoveZ[s] === 0);
        const wsBackpressured = this.transport === 'ws' && this.wsRoom !== null && this.wsRoom.readyState === WebSocket.OPEN && this.wsRoom.bufferedAmount > 4096 && !isCritical;
        if (!wsBackpressured) {
          const seq = ++this.inputSeq;
          // Record predicted local state & exact inputs for this seq (Full Input Replay)
          const hi = seq & 63;
          this.predSeq[hi] = seq;
          this.predX[hi] = this.world.pPosX[s];
          this.predY[hi] = this.world.pPosY[s];
          this.predZ[hi] = this.world.pPosZ[s];
          this.predMoveX[hi] = this.world.inMoveX[s];
          this.predMoveZ[hi] = this.world.inMoveZ[s];
          this.predYaw[hi] = this.world.inYaw[s];
          this.predPitch[hi] = this.world.inPitch[s];
          this.predButtons[hi] = btns;
          this.predPrevButtons[hi] = this.lastSentButtons;
          this.predCoyote[hi] = this.world.pCoyote[s];
          this.predJumpBuf[hi] = this.world.pJumpBuf[s];
          this.predToolSlot[hi] = this.world.pToolSlot[s];
          this.predSeatedBrick[hi] = this.world.pSeatedBrick[s];
          this.lastSentButtons = btns;
          const pkt = encodeInputPacket(
            seq,
            this.world.inMoveX[s],
            this.world.inMoveZ[s],
            this.world.inYaw[s],
            this.world.inPitch[s],
            btns,
            this.world.pToolSlot[s]
          );
          if (this.transport === 'broadcast' && this.bc && this.peers[0]) {
            this.txBytesWindow += pkt.byteLength;
            this.bc.postMessage({ from: this.peers[0].id, to: 'host', data: pkt.slice() });
          } else if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
            this.txBytesWindow += pkt.byteLength;
            this.wsRoom.send(pkt);
          } else if (this.clientDC && this.clientDC.readyState === 'open') {
            this.txBytesWindow += pkt.byteLength;
            this.clientDC.send(pkt);
          }
        }
      }

      // Send binary RTT ping every 2 seconds
      if (this.clientWelcomed && nowMs - this.lastPingSendMs >= 2000) {
        this.lastPingSendMs = nowMs;
        const pingPkt = encodePingPacket(nowMs, this.pingMs);
        if (this.transport === 'ws' && this.wsRoom && this.wsRoom.readyState === WebSocket.OPEN) {
          this.wsRoom.send(pingPkt);
        } else if (this.clientDC && this.clientDC.readyState === 'open') {
          this.clientDC.send(pingPkt);
        }
      }
    }

    // Update bandwidth telemetry every 0.5s
    const elapsed = nowMs - this.lastStatTime;
    if (elapsed >= 500) {
      const sec = elapsed / 1000;
      this.txBytesPerSec = this.txBytesWindow / sec;
      this.rxBytesPerSec = this.rxBytesWindow / sec;
      const peers = Math.max(1, this.peers.length);
      const kbps = (this.txBytesPerSec + this.rxBytesPerSec) / 1024 / peers;
      if (kbps > this.peakKBpsPerPeer) this.peakKBpsPerPeer = kbps;
      this.txBytesWindow = 0;
      this.rxBytesWindow = 0;
      this.lastStatTime = nowMs;
    }
  }
}
