// Authoritative Server-Side Game Room (FilteringEnabled + Anti-Exploit).
// Runs WorldState + Rapier3D physics + Server-context BlockScripts inside Node,
// validates all client inputs/rate-limits, and broadcasts per-player binary snapshots.

import {
  WorldState,
  stepSinglePlayer,
  stepWorld,
  stepRoundLogic,
  MAX_PLAYERS,
  MODE_HUB,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_ACTIVE,
  MODE_TOOLS,
  BF_DESTRUCTIBLE,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  BF_CLICKABLE,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  BTN_SHIFTLOCK,
  BTN_AIM,
  SFX_INTERACT,
  type SimCallbacks,
} from '../src/engine/physics';
import { initRapierPhysics, RapierPhysicsBackend } from '../src/engine/physicsBackend';
import { loadMap, loadCustomPlace } from '../src/engine/maps';
import { BlockScriptRuntime } from '../src/engine/scriptRuntime';
import {
  SCRIPT_TIX_HOURLY_CAP,
  SCRIPT_TIX_DAILY_CAP,
  SCRIPT_TIX_MAX_PER_CALL,
  ensureDailyEconomyState,
  todayUtcStr,
} from '../src/platform/quests';
import {
  PKT_INPUT,
  PKT_CHAT,
  PKT_JOIN,
  PKT_LEAVE,
  PKT_AVATAR,
  PKT_CUSTOM_TSHIRT,
  PKT_REMOTE_EVENT,
  PKT_PING,
  PKT_PONG,
  PKT_CLICK_BRICK,
  decodeInputPacket,
  encodeSnapshotPacket,
  encodeWelcomePacket,
  encodeChatPacket,
  encodeAvatarPacket,
  encodeCustomTShirtPacket,
  encodeRoundPacket,
  encodeScriptHudPacket,
  encodeRemoteEventPacket,
  encodeScriptFxPacket,
  encodePingPacket,
  encodePongPacket,
  encodeTagOpsPackets,
  TAG_OP_ACTIVE,
  TAG_OP_COLOR,
  TAG_OP_ALPHA,
  TAG_OP_SOLID,
  TAG_OP_ANCHORED,
  TAG_OP_KILL,
  TAG_OP_POS,
  TAG_OP_MAT,
  TAG_OP_SCALE,
  TAG_OP_ROTATE,
  TAG_OP_MOVE,
  applyTagOpsPacket,
  type TagOpEntry,
  PKT_GUI_CLICK,
  INTERP_DELAY_MS,
  decodeGuiClickPacket,
  encodeGuiOpPacket,
  encodeCharLookPacket,
  encodeGuiSnapshotPackets,
} from '../src/engine/netcode';
import {
  AVATAR_BYTES,
  HAT_DEFS,
  FACE_DEFS,
  isItemFree,
  TSHIRT_DEFS,
  sanitizeAvatar,
  unpackAvatarBytes,
  shirtRes,
  type AvatarConfig,
} from '../src/engine/avatar';
import { ALL_BADGES, PLACE_BY_ID, type PlaceId } from '../src/platform/places';
import { getOfficialPlaceRecord } from '../src/platform/officialPlaces';
import { buildCorridorRound } from '../src/platform/obbyCorridor';
import { isUserBanned, unpackBricks } from './types';
import type {
  DataStoreBackend,
  DataStorePrimitive,
  LeaderboardEntry,
  PersistedEnvState,
  PersistedTagEntry,
  PlayerDataMap,
  WorldStateDelta,
} from './types';
import { DataStoreLimitError, fitGlobalData, fitPlayerData, sanitizeDataStoreKey, sanitizeDataStoreValue } from './datastore';
import { userOwnsGamepass } from './economy';
import { GUI_ALL, GUI_LIMITS, GuiState, sanitizeGui, type GuiElement } from '../src/engine/gui';
import type { RoadblocksRepository } from './db';

const FIXED_DT = 1 / 30;
const TICK_MS = 33;
const TEXT_DEC = new TextDecoder();
const AMBIENT_KINDS = ['wind', 'rain', 'water', 'neon', 'cave'] as const;
const POSE_HISTORY_LEN = 16;
const INPUT_RING_CAP = 16;
const INPUT_RING_MASK = INPUT_RING_CAP - 1;
const SNAP_BUF_INIT_BYTES = 8192;

function asBufferView(u8: Uint8Array): Buffer {
  return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
}

function createInputRing(): QueuedInput[] {
  const ring: QueuedInput[] = new Array(INPUT_RING_CAP);
  for (let i = 0; i < INPUT_RING_CAP; i++) {
    ring[i] = { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, btns: 0, tool: 0 };
  }
  return ring;
}
const MAX_LAG_COMP_MS = 250;
const SCRIPT_TIX_PRUNE_THRESHOLD = 256;
export const userHourlyScriptTix = new Map<string, { windowStart: number; earned: number }>();

export function pruneExpiredScriptTix(now = Date.now()): void {
  if (userHourlyScriptTix.size <= SCRIPT_TIX_PRUNE_THRESHOLD) return;
  for (const [uid, entry] of userHourlyScriptTix.entries()) {
    if (now - entry.windowStart >= 3600_000) {
      userHourlyScriptTix.delete(uid);
    }
  }
}
const PLAYER_FLUSH_MS = 10_000;
const WORLD_FLUSH_MS = 3_000;
const LEADERBOARD_REFRESH_MS = 15_000;
const LEADERBOARD_WRITE_GAP_MS = 1_000;
interface LeaderboardWrite {
  board: string;
  userId: string;
  username: string;
  score: number;
  written: number;
  lastAt: number;
  timer?: ReturnType<typeof setTimeout>;
}
const DATA_LOAD_TIMEOUT_MS = 5_000;
const DATA_LOAD_FAILED_TEXT = 'Your saved data could not be loaded, so progress will not be saved this session.';
// Flush barrier: a rejoin for the same (place, user) waits for the previous room's save before reading.
const pendingPlayerFlushes = new Map<string, Promise<void>>();

interface TagStateRecord {
  active?: number;
  color?: [number, number, number];
  alpha?: number;
  solid?: number;
  anchored?: number;
  kill?: number;
  pos?: [number, number, number];
  mat?: number;
  scale?: [number, number, number];
  rotDelta?: number;
  moveOffset?: [number, number, number];
}

interface PlayerDataSlot {
  userId: string | null;
  data: PlayerDataMap;
  dirty: boolean;
  // Only a successful load may write back; otherwise a partial cache would clobber saved data.
  persistable: boolean;
}

export interface PlayerRoomSessionSummary {
  placeId: string;
  kos: number;
  wins: number;
  rounds: number;
  sentChat: boolean;
  obbyBestSec: number | null;
}

export interface ServerGameRoomOptions {
  datastore?: DataStoreBackend;
  onWorldDelta?: (placeId: string, roomId: string, delta: WorldStateDelta) => void;
  onNotifyUser?: (userId: string, payload: unknown) => void;
  onPlayerSessionEnd?: (userId: string, summary: PlayerRoomSessionSummary) => void;
  onPlayerLeave?: (clientId: string) => void;
  onPlayerAvatarUpdate?: (clientId: string, avatar: AvatarConfig | null, customTShirtPixels?: number[] | null) => void;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('datastore load timed out')), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

interface QueuedInput {
  seq: number;
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  btns: number;
  tool: number;
}

interface RoomPlayerState {
  clientId: string;
  slot: number;
  userId: string | null;
  username: string;
  lastSeq: number;        // last SIMULATED seq (stamped as ackSeq on snapshots)
  lastQueuedSeq: number;  // highest RECEIVED seq (monotonic dedup)
  lastInputMs: number;
  joinedAtMs: number;
  lastActiveInputMs: number;
  lastInputSig: string;
  inputRing: QueuedInput[];
  inputHead: number;
  inputLen: number;
  snapBufs: [Buffer, Buffer];
  snapBufIdx: number;
  // Anti-exploit rate limit buckets
  inputWindowStart: number;
  inputCount: number;
  lastChatMs: number;
  lastJoinResendMs: number;
  remoteWindowStart: number;
  remoteCount: number;
  pingWindowStart: number;
  pingCount: number;
  avatarWindowStart: number;
  avatarCount: number;
  lastAvatarMs: number;
  lastCustomTShirtMs: number;
  guiTokens: number; // click token bucket; capacity and refill are GUI_LIMITS.maxClicksPerSec
  guiRefillMs: number;
  stepCredit: number; // token bucket (max 2): +1/tick, allows 1 catch-up step ONLY after a grounded jitter skip
  consecutiveEmptyTicks: number;
  airborneEmptySteps: number;
  jitterSkipWindowStart: number;
  jitterSkipCount: number;
  rttMs: number;
  pendingPingToken: number | null;
  pendingPingSentMs: number;
  lastServerPingMs: number;
  reportedKos: number;
  reportedWins: number;
  sessionRounds: number;
  sessionSentChat: boolean;
  sessionObbyBestSec: number | null;
  obbyRunStartMs: number;
}

const REJOIN_GRACE_MS = 60_000;

interface DisconnectedSlotState {
  userId: string | null;
  username: string;
  disconnectedAt: number;
  posX: number;
  posY: number;
  posZ: number;
  hp: number;
  kos: number;
  roundKos: number;
  wins: number;
  checkpoint: number;
  eliminated: number;
}

export function enforceOwnedAvatar(
  repo: RoadblocksRepository,
  userId: string | null,
  raw: AvatarConfig
): AvatarConfig {
  const av = sanitizeAvatar(raw);
  const hatDef = HAT_DEFS.find((h) => h.id === av.hat);
  const faceDef = FACE_DEFS.find((f) => f.id === av.face);
  const tshirtDef = TSHIRT_DEFS.find((t) => t.id === av.tshirt);
  if (!userId) {
    if (av.hat !== 0 && (!hatDef || !isItemFree(hatDef))) av.hat = 0;
    if (av.face !== 0 && (!faceDef || !isItemFree(faceDef))) av.face = 0;
    if (av.tshirt !== 0 && (!tshirtDef || !isItemFree(tshirtDef))) av.tshirt = 0;
    return av;
  }
  const user = repo.findUserById(userId);
  if (!user) {
    if (av.hat !== 0 && (!hatDef || !isItemFree(hatDef))) av.hat = 0;
    if (av.face !== 0 && (!faceDef || !isItemFree(faceDef))) av.face = 0;
    if (av.tshirt !== 0 && (!tshirtDef || !isItemFree(tshirtDef))) av.tshirt = 0;
    return av;
  }
  if (!user.ownedHats.includes(av.hat) && av.hat !== 0 && (!hatDef || !isItemFree(hatDef))) av.hat = user.avatar.hat;
  if (!user.ownedFaces.includes(av.face) && av.face !== 0 && (!faceDef || !isItemFree(faceDef))) av.face = user.avatar.face;
  if (!user.ownedTShirts.includes(av.tshirt) && av.tshirt !== 0 && (!tshirtDef || !isItemFree(tshirtDef))) av.tshirt = user.avatar.tshirt;
  return av;
}

export function resolveOwnedCustomTShirt(
  repo: RoadblocksRepository,
  userId: string | null,
  requestedPixels?: number[] | null
): number[] | null {
  if (!userId || !Array.isArray(requestedPixels) || !shirtRes(requestedPixels.length)) return null;
  const user = repo.findUserById(userId);
  if (!user) return null;
  const candidateIds = new Set<string>();
  if (user.customTShirtId) candidateIds.add(user.customTShirtId);
  if (Array.isArray(user.ownedCustomTShirts)) {
    for (const id of user.ownedCustomTShirts) candidateIds.add(id);
  }
  for (const id of candidateIds) {
    const item = repo.state.customCatalog[id];
    if (!item || !Array.isArray(item.pixels16) || item.pixels16.length !== requestedPixels.length) continue;
    let match = true;
    for (let i = 0; i < requestedPixels.length; i++) {
      if (item.pixels16[i] !== Math.max(0, Math.min(24, Math.floor(Number(requestedPixels[i]) || 0)))) {
        match = false;
        break;
      }
    }
    if (match) return item.pixels16;
  }
  return null;
}

export interface ServerGameRoomTransport {
  sendBinaryToClient: (clientId: string, data: Uint8Array) => void;
  broadcastBinaryToRoom: (data: Uint8Array, excludeClientId?: string) => void;
}

export class ServerGameRoom {
  public readonly serverId: string;
  public readonly placeId: string;
  public readonly world: WorldState;
  public readonly scriptRuntime: BlockScriptRuntime;

  private readonly repo: RoadblocksRepository;
  private readonly transport: ServerGameRoomTransport;
  private readonly players = new Map<string, RoomPlayerState>(); // clientId -> state
  private readonly slotToClient = new Map<number, string>();
  private readonly disconnectedSlots = new Map<number, DisconnectedSlotState>();
  private rapierBackend: RapierPhysicsBackend | null = null;
  private rapierGen = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickCounter = 0;
  private lastWallMs = 0;
  private simAccum = 0;
  private disposed = false;
  private disposeFlushPromise: Promise<void> | null = null;
  private allowedToolCount = 3;
  public guiDefs: GuiElement[] = [];
  public gui = new GuiState([]);
  private pendingTagOps: TagOpEntry[] = [];
  private readonly latestTagState = new Map<string, TagStateRecord>();

  private readonly datastore: DataStoreBackend | undefined;
  private readonly onWorldDelta: ServerGameRoomOptions['onWorldDelta'];
  private readonly onNotifyUser: ServerGameRoomOptions['onNotifyUser'];
  private readonly onPlayerSessionEnd: ServerGameRoomOptions['onPlayerSessionEnd'];
  private readonly onPlayerLeave: ServerGameRoomOptions['onPlayerLeave'];
  private readonly onPlayerAvatarUpdate: ServerGameRoomOptions['onPlayerAvatarUpdate'];
  private readonly persistentWorld: boolean;
  private persistenceReadyPromise: Promise<void> | null = null;
  private readonly playerData = new Map<number, PlayerDataSlot>(); // slot -> cache
  private readonly guestDsWarned = new Set<number>();
  private globalDataCache: PlayerDataMap = {};
  private readonly dirtyGlobalKeys = new Set<string>();
  private readonly leaderboardTop = new Map<string, LeaderboardEntry[]>(); // board -> top 10
  private readonly leaderboardRank = new Map<string, number>(); // JSON[board, userId] -> rank
  private readonly leaderboardBoards = new Set<string>();
  private readonly leaderboardRefreshing = new Set<string>();
  private readonly leaderboardRefreshQueued = new Set<string>();
  private readonly leaderboardWrites = new Map<string, LeaderboardWrite>(); // JSON[board, userId] -> throttle state
  private readonly pendingJoins = new Set<string>(); // clientIds still loading their save data
  private readonly inflightWrites = new Set<Promise<void>>();
  private readonly persistTimers: Array<ReturnType<typeof setInterval>> = [];
  private worldVersion = 1;
  private pendingWorld: Omit<WorldStateDelta, 'version'> | null = null;

  // Preallocated server-side lag compensation pose history ring buffer (zero per-tick allocations)
  private readonly histTimeMs = new Float64Array(POSE_HISTORY_LEN);
  private readonly histPosX = new Float32Array(POSE_HISTORY_LEN * MAX_PLAYERS);
  private readonly histPosY = new Float32Array(POSE_HISTORY_LEN * MAX_PLAYERS);
  private readonly histPosZ = new Float32Array(POSE_HISTORY_LEN * MAX_PLAYERS);
  private readonly histAlive = new Uint8Array(POSE_HISTORY_LEN * MAX_PLAYERS);
  private histHead = 0;
  private histCount = 0;
  private readonly lagSavedX = new Float32Array(MAX_PLAYERS);
  private readonly lagSavedY = new Float32Array(MAX_PLAYERS);
  private readonly lagSavedZ = new Float32Array(MAX_PLAYERS);
  private readonly lagRewoundX = new Float32Array(MAX_PLAYERS);
  private readonly lagRewoundY = new Float32Array(MAX_PLAYERS);
  private readonly lagRewoundZ = new Float32Array(MAX_PLAYERS);
  private readonly lagSavedMask = new Uint8Array(MAX_PLAYERS);
  private lagCompActive = false;

  private readonly simCallbacks: SimCallbacks;

  constructor(
    serverId: string,
    placeId: string,
    repo: RoadblocksRepository,
    transport: ServerGameRoomTransport,
    autoStartLoop = true,
    options: ServerGameRoomOptions = {}
  ) {
    this.serverId = serverId;
    this.placeId = placeId;
    this.repo = repo;
    this.transport = transport;
    this.datastore = options.datastore;
    this.onWorldDelta = options.onWorldDelta;
    this.onNotifyUser = options.onNotifyUser;
    this.onPlayerSessionEnd = options.onPlayerSessionEnd;
    this.onPlayerLeave = options.onPlayerLeave;
    this.onPlayerAvatarUpdate = options.onPlayerAvatarUpdate;
    this.persistentWorld = Boolean(this.repo.state.places[placeId]?.persistentWorld);
    this.world = new WorldState();
    this.world.botCount = 0;

    this.scriptRuntime = new BlockScriptRuntime({
      onAnnouncement: (text) => {
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(1, text)));
      },
      onSystemChat: (text) => {
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(2, text)));
      },
      onHudStat: (label, value) => {
        this.world.customHudLabel = label;
        this.world.customHudValue = value;
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(3, label, value)));
      },
      onAwardTix: (playerSlot, amount) => {
        const cid = this.slotToClient.get(playerSlot);
        if (!cid) return;
        const p = this.players.get(cid);
        if (!p || !p.userId) return;
        const now = Date.now();
        if (now - p.joinedAtMs < 20_000 || now - p.lastActiveInputMs > 15_000) return;
        const rawAmt = Number(amount);
        if (!Number.isFinite(rawAmt) || rawAmt <= 0) return;
        const rounded = Math.round(rawAmt);
        if (rounded <= 0) return;
        const safeAmt = Math.min(SCRIPT_TIX_MAX_PER_CALL, rounded);
        const preUser = this.repo.findUserById(p.userId);
        if (!preUser || preUser.isOfficial || isUserBanned(preUser, now)) return;
        if (userHourlyScriptTix.size > SCRIPT_TIX_PRUNE_THRESHOLD) {
          pruneExpiredScriptTix(now);
        }
        let rec = userHourlyScriptTix.get(p.userId);
        if (!rec || now - rec.windowStart >= 3600_000) {
          rec = { windowStart: now, earned: 0 };
          userHourlyScriptTix.set(p.userId, rec);
        }
        if (rec.earned + safeAmt > SCRIPT_TIX_HOURLY_CAP) return;
        const userId = p.userId;
        const reservedRec = rec;
        reservedRec.earned += safeAmt;
        void this.repo.withEconomyLock(() => {
          const user = this.repo.findUserById(userId);
          if (!user || user.isOfficial || isUserBanned(user, now)) {
            reservedRec.earned = Math.max(0, reservedRec.earned - safeAmt);
            return;
          }
          const legacyLoginDate = user.lastActivePlayDate === undefined ? user.lastLoginDate : undefined;
          user.dailyEconomy = ensureDailyEconomyState(user.dailyEconomy, todayUtcStr(now), legacyLoginDate);
          const remaining = Math.max(0, SCRIPT_TIX_DAILY_CAP - user.dailyEconomy.scriptTix);
          const granted = Math.min(safeAmt, remaining);
          if (granted < safeAmt) {
            reservedRec.earned = Math.max(0, reservedRec.earned - (safeAmt - granted));
          }
          if (granted <= 0) return;
          user.tix += granted;
          user.dailyEconomy.scriptTix += granted;
        }).catch((err) => {
          reservedRec.earned = Math.max(0, reservedRec.earned - safeAmt);
          console.error('[GameRoom] onAwardTix economy lock failed:', err);
        });
      },
      onCustomSfx: (name) => {
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptFxPacket(2, 0, 0, 0, 0, name)));
      },
      onAmbientLayer: (kind, vol) => {
        const idx = AMBIENT_KINDS.indexOf(kind);
        if (idx >= 0) {
          this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptFxPacket(3, idx, vol, 0, 0)));
        }
      },
      onPromptSync: (tag, label) => {
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(4, tag, label)));
      },
      onFireClient: (targetSlot, name, payload) => {
        const pkt = Buffer.from(encodeRemoteEventPacket(targetSlot, name, payload));
        if (targetSlot === 0xff) {
          this.transport.broadcastBinaryToRoom(pkt);
        } else {
          const cid = this.slotToClient.get(targetSlot);
          if (cid) this.transport.sendBinaryToClient(cid, pkt);
        }
      },
      onGuiOp: (slot, op) => {
        // A per-slot op for a slot with no client would be inherited by the next player who takes it.
        if (slot !== GUI_ALL && !this.slotToClient.has(slot)) return;
        const applied = this.gui.apply(slot, op);
        if (!applied) return;
        const pkt = asBufferView(encodeGuiOpPacket(applied));
        if (slot === GUI_ALL) {
          this.transport.broadcastBinaryToRoom(pkt);
        } else {
          const cid = this.slotToClient.get(slot);
          if (cid) this.transport.sendBinaryToClient(cid, pkt);
        }
      },
      onTagOp: (op, tag, a, b, c) => {
        if (
          op === TAG_OP_ACTIVE ||
          op === TAG_OP_COLOR ||
          op === TAG_OP_ALPHA ||
          op === TAG_OP_SOLID ||
          op === TAG_OP_ANCHORED ||
          op === TAG_OP_KILL ||
          op === TAG_OP_POS ||
          op === TAG_OP_MAT ||
          op === TAG_OP_SCALE ||
          op === TAG_OP_ROTATE
        ) {
          let rec = this.latestTagState.get(tag);
          if (!rec) {
            rec = {};
            this.latestTagState.set(tag, rec);
          }
          if (op === TAG_OP_ACTIVE) rec.active = a ? 1 : 0;
          else if (op === TAG_OP_COLOR) rec.color = [a, b, c];
          else if (op === TAG_OP_ALPHA) rec.alpha = a;
          else if (op === TAG_OP_SOLID) rec.solid = a ? 1 : 0;
          else if (op === TAG_OP_ANCHORED) rec.anchored = a ? 1 : 0;
          else if (op === TAG_OP_KILL) rec.kill = a ? 1 : 0;
          else if (op === TAG_OP_POS) {
            rec.pos = [a, b, c];
            rec.moveOffset = undefined; // absolute position supersedes earlier relative moves
          }
          else if (op === TAG_OP_MAT) rec.mat = a;
          else if (op === TAG_OP_SCALE) rec.scale = [a, b, c];
          else if (op === TAG_OP_ROTATE) rec.rotDelta = ((rec.rotDelta || 0) + a) & 3;
          if (this.persistentWorld) this.markWorldTag(tag);

          // Rotate is cumulative: coalescing would drop earlier deltas.
          if (op !== TAG_OP_ROTATE) {
            for (let i = 0; i < this.pendingTagOps.length; i++) {
              const p = this.pendingTagOps[i];
              if (p.op === op && p.tag === tag) {
                p.a = a; p.b = b; p.c = c;
                return;
              }
            }
          }
        }
        this.pendingTagOps.push({ op, tag, a, b, c });
      },
      // Fires for every w_move_bricks (tagOp path or per-brick path), so moves are recorded once.
      onBrickMove: (tag, dx, dy, dz) => {
        let rec = this.latestTagState.get(tag);
        if (!rec) {
          rec = {};
          this.latestTagState.set(tag, rec);
        }
        const m = rec.moveOffset ?? [0, 0, 0];
        rec.moveOffset = [m[0] + dx, m[1] + dy, m[2] + dz];
        if (this.persistentWorld) this.markWorldTag(tag);
      },
      onDataStoreSave: (slot, key, val) => {
        const cleanKey = sanitizeDataStoreKey(key);
        const rec = this.playerData.get(slot);
        const clean = sanitizeDataStoreValue(val);
        if (!cleanKey || !rec || clean === null) return;
        if (!rec.userId) this.warnGuestDataStoreOnce(slot);
        if (Object.prototype.hasOwnProperty.call(rec.data, cleanKey) && rec.data[cleanKey] === clean) return;
        Object.defineProperty(rec.data, cleanKey, { value: clean, enumerable: true, writable: true, configurable: true });
        rec.data = fitPlayerData(rec.data);
        rec.dirty = true;
      },
      onDataStoreLoad: (slot, key) => {
        const cleanKey = sanitizeDataStoreKey(key);
        if (!cleanKey) return undefined;
        const data = this.playerData.get(slot)?.data;
        return data && Object.prototype.hasOwnProperty.call(data, cleanKey) ? data[cleanKey] : undefined;
      },
      onDataStoreDelete: (slot, key) => {
        const cleanKey = sanitizeDataStoreKey(key);
        const rec = this.playerData.get(slot);
        if (!cleanKey || !rec) return;
        if (!rec.userId) this.warnGuestDataStoreOnce(slot);
        if (!Object.prototype.hasOwnProperty.call(rec.data, cleanKey)) return;
        delete rec.data[cleanKey];
        rec.dirty = true;
      },
      onDataStoreHas: (slot, key) => {
        const cleanKey = sanitizeDataStoreKey(key);
        if (!cleanKey) return false;
        const data = this.playerData.get(slot)?.data;
        return Boolean(data && Object.prototype.hasOwnProperty.call(data, cleanKey));
      },
      onGlobalDataSave: (key, val) => {
        const cleanKey = sanitizeDataStoreKey(key);
        const clean = sanitizeDataStoreValue(val);
        if (!cleanKey || clean === null) return;
        const hadPrev = Object.prototype.hasOwnProperty.call(this.globalDataCache, cleanKey);
        const prevVal = hadPrev ? this.globalDataCache[cleanKey] : undefined;
        if (hadPrev && prevVal === clean) return;
        const candidate: Record<string, DataStorePrimitive> = Object.assign(Object.create(null), this.globalDataCache);
        Object.defineProperty(candidate, cleanKey, { value: clean, enumerable: true, writable: true, configurable: true });
        const fitted = fitGlobalData(candidate);
        if (!Object.prototype.hasOwnProperty.call(fitted, cleanKey) || fitted[cleanKey] !== clean) {
          return;
        }
        this.globalDataCache = fitted;
        this.dirtyGlobalKeys.add(cleanKey);
      },
      onGlobalDataLoad: (key) => {
        const cleanKey = sanitizeDataStoreKey(key);
        if (!cleanKey) return undefined;
        return Object.prototype.hasOwnProperty.call(this.globalDataCache, cleanKey)
          ? this.globalDataCache[cleanKey]
          : undefined;
      },
      onLeaderboardSet: (slot, board, score) => {
        const rec = this.playerData.get(slot);
        if (!rec?.userId) {
          this.warnGuestDataStoreOnce(slot);
          return;
        }
        const cleanBoard = sanitizeDataStoreKey(board);
        if (!this.datastore || !cleanBoard || typeof score !== 'number' || !Number.isFinite(score)) return; // guests never write leaderboards
        this.leaderboardBoards.add(cleanBoard);
        this.queueLeaderboardWrite(cleanBoard, rec.userId, this.world.pNames[slot] ?? '', score);
      },
      onLeaderboardTopName: (board, pos) => this.leaderboardEntry(board, pos)?.username ?? '',
      onLeaderboardTopScore: (board, pos) => this.leaderboardEntry(board, pos)?.score ?? 0,
      onLeaderboardRank: (slot, board) => {
        const userId = this.playerData.get(slot)?.userId;
        const cleanBoard = sanitizeDataStoreKey(board);
        if (!this.datastore || !userId || !cleanBoard) return 0;
        this.touchLeaderboardBoard(cleanBoard);
        return this.leaderboardRank.get(`${cleanBoard}\0${userId}`) ?? 0;
      },
      onGlobalVarChange: (name, val) => this.recordWorldChange((d) => { (d.globalVars ??= {})[name] = val; }),
      onEnvChange: (kind, val) => this.recordWorldChange((d) => {
        const env: PersistedEnvState = (d.envState ??= {});
        if (kind === 'atmosphere') env.atmosphere = String(val);
        else env[kind] = Number(val);
      }),
      onHasGamepass: (slot, passRef) => {
        const userId = this.playerData.get(slot)?.userId;
        return userOwnsGamepass(this.repo.state, userId, this.placeId, passRef);
      },
      onResetMap: () => this.resetMapForNewRound(),
      onPortalPlace: (playerSlot, placeId) => {
        const cid = this.slotToClient.get(playerSlot);
        if (!cid || !placeId) return;
        this.transport.sendBinaryToClient(cid, Buffer.from(encodeScriptHudPacket(5, String(placeId).slice(0, 64))));
      },
      onCharLook: (slot) => {
        this.transport.broadcastBinaryToRoom(asBufferView(encodeCharLookPacket(slot, this.world.pLook[slot])));
      },
      onAwardBadge: (playerSlot, badgeId) => {
        const def = ALL_BADGES.find((b) => b.id === badgeId);
        if (!def || def.placeId !== this.placeId) return;
        const cid = this.slotToClient.get(playerSlot);
        if (!cid) return;
        const p = this.players.get(cid);
        if (!p || !p.userId) return;
        const userId = p.userId;
        const deliverBadgeNotif = (notif: ReturnType<RoadblocksRepository['addNotification']>) => {
          if (this.onNotifyUser) {
            this.onNotifyUser(userId, notif);
          } else {
            this.transport.sendBinaryToClient(
              cid,
              Buffer.from(encodeScriptHudPacket(2, `Badge Unlocked: ${def.name} (+${def.rewardTix} Tix, +${def.rewardBux} R$)`))
            );
          }
        };
        const applyBadge = (): ReturnType<RoadblocksRepository['addNotification']> | null => {
          const user = this.repo.state.users[userId];
          if (!user || user.isOfficial) return null;
          if (user.badges[def.id]) return null;
          user.badges[def.id] = true;
          user.tix += def.rewardTix;
          user.roadbux += def.rewardBux;
          return this.repo.addNotification(
            user.id,
            'badge',
            `Badge Unlocked: ${def.name} (+${def.rewardTix} Tix, +${def.rewardBux} R$)`
          );
        };
        if (this.repo.storageKind === 'postgres') {
          void this.repo.withEconomyLock(() => applyBadge()).then((notif) => {
            if (notif) deliverBadgeNotif(notif);
          }).catch((err) => {
            console.error('[GameRoom] onAwardBadge economy lock failed:', err);
          });
        } else {
          const notif = applyBadge();
          if (notif) {
            deliverBadgeNotif(notif);
            void this.repo.withEconomyLock(() => {
              // Serialized flush under economy lock
            }).catch((err) => {
              console.error('[GameRoom] onAwardBadge economy lock failed:', err);
            });
          }
        }
      },
    });

    this.simCallbacks = {
      onSfx: (id, x, y, z, sourceSlot) => {
        const excludeCid = typeof sourceSlot === 'number' && sourceSlot >= 0
          ? this.slotToClient.get(sourceSlot)
          : undefined;
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptFxPacket(1, id, x, y, z)), excludeCid);
      },
      onBrickTouch: (slot: number, bIdx: number) => this.scriptRuntime.triggerBrickTouched(this.world, slot, bIdx),
      onBrickInteract: (slot: number, bIdx: number) => this.scriptRuntime.triggerBrickInteract(this.world, slot, bIdx),
      onBrickClick: (slot: number, bIdx: number) => this.scriptRuntime.triggerBrickClicked(this.world, slot, bIdx),
      onCustomToolUse: (slot: number, name: string, ev?: string) => this.scriptRuntime.triggerCustomToolUsed(slot, name, ev),
      onBrickDestroyed: (bIdx: number, attackerSlot?: number) => this.scriptRuntime.triggerBrickDestroyed(this.world, bIdx, attackerSlot ?? -1),
      onBrickImpact: (bIdx: number, speed: number) => this.scriptRuntime.triggerBrickImpact(this.world, bIdx, speed),
      onPlayerSpawn: (slot: number) => this.scriptRuntime.triggerPlayerSpawn(slot),
      onPlayerDied: (slot: number) => this.scriptRuntime.triggerPlayerDied(slot),
      onPlayerKo: (killerSlot: number) => this.scriptRuntime.triggerPlayerKo(this.world, killerSlot),
      onKillFeed: (victim, killer) => {
        const vn = this.world.pNames[victim] || `Player ${victim + 1}`;
        const kn = this.world.pNames[killer] || `Player ${killer + 1}`;
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(2, `${kn} bloxxed ${vn}!`, 'System')));
      },
      onRoundEnd: (winnerName, mode) => {
        const now = Date.now();
        for (const p of this.players.values()) {
          p.sessionRounds++;
          if (this.placeId === 'obby' && this.world.winnerSlot === p.slot) {
            const sec = Math.max(8, (now - p.obbyRunStartMs) / 1000);
            if (p.sessionObbyBestSec === null || sec < p.sessionObbyBestSec) {
              p.sessionObbyBestSec = sec;
            }
          }
        }
        this.transport.broadcastBinaryToRoom(
          Buffer.from(
            encodeRoundPacket(
              mode,
              this.world.disasterType,
              `${winnerName} wins the round!`,
              this.world.disasterMapId,
              this.world.roundId,
              this.world.disasterType2,
              this.world.disasterEvent
            )
          )
        );
      },
      onDisasterStart: () => {
        this.transport.broadcastBinaryToRoom(
          Buffer.from(
            encodeRoundPacket(
              this.world.mode,
              this.world.disasterType,
              '',
              this.world.disasterMapId,
              this.world.roundId,
              this.world.disasterType2,
              this.world.disasterEvent
            )
          )
        );
      },
    };

    this.loadPlaceWorld();

    if (this.datastore) {
      const timers: Array<[() => void, number]> = [
        [() => { for (const rec of this.playerData.values()) this.flushPlayer(rec); }, PLAYER_FLUSH_MS],
        [() => { void this.track(this.flushWorld()); void this.track(this.flushGlobalData()); }, WORLD_FLUSH_MS],
        [() => { for (const board of this.leaderboardBoards) void this.refreshLeaderboardBoard(board); }, LEADERBOARD_REFRESH_MS],
      ];
      for (const [fn, ms] of timers) {
        const t = setInterval(fn, ms);
        t.unref?.();
        this.persistTimers.push(t);
      }
    }

    if (autoStartLoop) {
      this.lastWallMs = performance.now();
      this.tickTimer = setInterval(() => this.stepWallClock(), 16);
      this.tickTimer.unref?.();
    }
  }

  private loadPlaceWorld(roundId: number = this.world.roundId): void {
    const official = PLACE_BY_ID[this.placeId as PlaceId];
    const place = this.repo.state.places[this.placeId] || getOfficialPlaceRecord(this.placeId as PlaceId);
    if (place) {
      const base = place.packedBricks ? unpackBricks(place.packedBricks) : (place.bricks || []);
      const bricks = place.corridor ? buildCorridorRound(base, roundId) : base;
      loadCustomPlace(
        this.world,
        bricks,
        place.tools,
        place.killPlaneY ?? -28,
        place.joints,
        place.customTools,
        place.teams,
        place.skybox
      );
      this.allowedToolCount = Math.min(6, this.world.customTools ? this.world.customTools.length : 0);
      this.guiDefs = sanitizeGui(place.customGui);
      this.gui = new GuiState(this.guiDefs); // before loadScripts: start-hat GUI ops must land in it
      // Load ONLY 'server'-context scripts on the authoritative server
      this.scriptRuntime.loadScripts(place.scripts || [], 'server');
      this.scriptRuntime.triggerGameStart();
      this.maybeInitRapier();
    } else {
      const mode = official ? official.mode : MODE_HUB;
      loadMap(this.world, mode);
      const modeTools = MODE_TOOLS[mode];
      this.allowedToolCount = modeTools ? modeTools.length : 0;
      this.scriptRuntime.loadScripts([], 'server');
      this.maybeInitRapier();
    }
    // Clear default slot 0 until real clients join
    this.world.pConnected.fill(0);
    this.world.pAlive.fill(0);
  }

  private resetMapForNewRound(): void {
    if (this.disposed) return;
    const nextRoundId = (this.world.roundId + 1) & 0xff;
    this.pendingWorld = null;
    this.latestTagState.clear();
    this.pendingTagOps.length = 0;
    this.clearPoseHistory();
    this.rapierGen++;
    this.rapierBackend?.dispose();
    this.rapierBackend = null;
    this.world.physicsBackend = null;
    this.loadPlaceWorld(nextRoundId);
    this.world.roundId = nextRoundId;
    const roundResetMs = Date.now();
    for (const p of this.players.values()) {
      p.sessionRounds++;
      p.obbyRunStartMs = roundResetMs;
      this.world.pConnected[p.slot] = 1;
      this.world.pEliminated[p.slot] = 0;
      this.world.pRoundKos[p.slot] = 0;
      this.world.pCheckpoint[p.slot] = -1;
      this.world.spawnPlayerAtMapSpawn(p.slot, this.simCallbacks);
      this.sendWelcomeToClient(p.clientId, p.slot);
      this.sendGuiSnapshot(p.clientId, p.slot);
    }
    this.world.bSyncAllDynTicks = 6;
    this.world.bSyncAllBricksTicks = 30;
  }

  private maybeInitRapier(): void {
    let needsRapier = this.world.joints.length > 0;
    if (!needsRapier) {
      for (let i = 0; i < this.world.brickCount; i++) {
        if (this.world.bActive[i] && (this.world.bFlags[i] & (BF_DYNAMIC | BF_DESTRUCTIBLE | BF_WATER | BF_SEAT))) {
          needsRapier = true;
          break;
        }
      }
    }
    if (!needsRapier) return;
    const gen = ++this.rapierGen;
    void initRapierPhysics().then((ok) => {
      if (!ok || this.disposed || this.rapierGen !== gen) return;
      this.rapierBackend?.dispose();
      this.rapierBackend = new RapierPhysicsBackend();
      this.world.physicsBackend = this.rapierBackend;
    });
  }

  private resetPlayerSlot(slot: number): void {
    this.world.inMoveX[slot] = 0;
    this.world.inMoveZ[slot] = 0;
    this.world.inButtons[slot] = 0;
    this.world.inPrevButtons[slot] = 0;
    this.world.pVelX[slot] = 0;
    this.world.pVelY[slot] = 0;
    this.world.pVelZ[slot] = 0;
    this.world.pKos[slot] = 0;
    this.world.pRoundKos[slot] = 0;
    this.world.pWins[slot] = 0;
    this.world.pEliminated[slot] = 0;
    this.world.pCheckpoint[slot] = -1;
    this.world.pSeatedBrick[slot] = -1;
    this.world.pHasCustomTShirt[slot] = 0;
    this.world.pToolSlot[slot] = 0;
    this.world.resetPlayerSlotDefaults(slot);
    this.scriptRuntime.clearPlayerVars(slot);
  }

  private enforceOwnedAvatar(userId: string | null, raw: AvatarConfig): AvatarConfig {
    return enforceOwnedAvatar(this.repo, userId, raw);
  }

  /** Loads the player's saved data first so the spawn hat's ds_load_pvar reads real values. */
  public async addPlayerAsync(
    clientId: string,
    slot: number,
    userId: string | null,
    username: string,
    avatar: AvatarConfig,
    customTShirtPixels?: number[] | null,
    isRejoin = false
  ): Promise<void> {
    this.pendingJoins.add(clientId);
    const [load] = await Promise.all([
      this.fetchPlayerData(userId),
      this.persistenceReadyPromise ?? Promise.resolve(),
    ]);
    // removePlayer cancels loading joins; adding now would leave a ghost player occupying the slot.
    if (!this.pendingJoins.delete(clientId) || this.disposed) return;
    this.addPlayer(clientId, slot, userId, username, avatar, customTShirtPixels, load, isRejoin);
    if (load.failed) {
      this.transport.sendBinaryToClient(clientId, Buffer.from(encodeScriptHudPacket(2, DATA_LOAD_FAILED_TEXT)));
    }
  }

  private async fetchPlayerData(userId: string | null): Promise<{ data: PlayerDataMap; failed: boolean }> {
    if (!userId || !this.datastore) return { data: {}, failed: false };
    const datastore = this.datastore;
    const key = `${this.placeId}:${userId}`;
    try {
      // Barrier and load share one timeout so a hung previous save cannot block the spawn forever.
      const load = (async () => {
        await pendingPlayerFlushes.get(key);
        return datastore.loadPlayerData(this.placeId, userId);
      })();
      return { data: await withTimeout(load, DATA_LOAD_TIMEOUT_MS), failed: false };
    } catch (err) {
      console.error(`[datastore] player load failed (${this.placeId}):`, err);
      return { data: {}, failed: true };
    }
  }

  /**
   * Sync entry point for callers that do not need saved data (guests, tests).
   * Without `load`, authenticated data stays in-session only and is never written back.
   */
  public addPlayer(
    clientId: string,
    slot: number,
    userId: string | null,
    username: string,
    avatar: AvatarConfig,
    customTShirtPixels?: number[] | null,
    load?: { data: PlayerDataMap; failed: boolean },
    isRejoin = false
  ): void {
    if (this.disposed || slot < 0 || slot >= MAX_PLAYERS) return;
    const safeName = (username || `Player ${slot + 1}`).slice(0, 20);
    const safeAv = this.enforceOwnedAvatar(userId, avatar);
    const verifiedTShirt = resolveOwnedCustomTShirt(this.repo, userId, customTShirtPixels);
    const now = Date.now();

    // Preserve in-round slot state when a player rejoins their existing slot within the grace window
    let restoredState: DisconnectedSlotState | null = null;
    const saved = this.disconnectedSlots.get(slot);
    if (
      saved &&
      now - saved.disconnectedAt <= REJOIN_GRACE_MS &&
      (isRejoin || (saved.userId !== null && saved.userId === userId))
    ) {
      if ((saved.userId ?? '') === (userId ?? '') && (saved.userId !== null || saved.username === safeName)) {
        restoredState = saved;
      }
    }
    this.disconnectedSlots.delete(slot);

    const existingCid = this.slotToClient.get(slot);
    const existingPlayer = existingCid ? this.players.get(existingCid) : undefined;
    let preservedPlayerData: PlayerDataSlot | null = null;
    if (
      !restoredState &&
      isRejoin &&
      existingPlayer &&
      (existingPlayer.userId ?? '') === (userId ?? '') &&
      (existingPlayer.userId !== null || existingPlayer.username === safeName)
    ) {
      if (existingPlayer.userId && this.onPlayerSessionEnd) {
        this.onPlayerSessionEnd(existingPlayer.userId, this.extractSessionSummary(existingPlayer));
      }
      const existingData = this.playerData.get(slot);
      if (existingData && existingData.userId === existingPlayer.userId) {
        preservedPlayerData = existingData;
        this.flushPlayer(existingData);
      }
      restoredState = {
        userId: existingPlayer.userId,
        username: existingPlayer.username,
        disconnectedAt: now,
        posX: this.world.pPosX[slot],
        posY: this.world.pPosY[slot],
        posZ: this.world.pPosZ[slot],
        hp: this.world.pHp[slot],
        kos: this.world.pKos[slot],
        roundKos: this.world.pRoundKos[slot],
        wins: this.world.pWins[slot],
        checkpoint: this.world.pCheckpoint[slot],
        eliminated: this.world.pEliminated[slot],
      };
      this.players.delete(existingCid!);
    }

    this.resetPlayerSlot(slot);
    const mergedPlayerData = preservedPlayerData
      ? { ...(load?.data ?? {}), ...preservedPlayerData.data }
      : (load?.data ?? {});
    this.playerData.set(slot, {
      userId,
      data: mergedPlayerData,
      dirty: preservedPlayerData ? preservedPlayerData.dirty : false,
      persistable: Boolean(
        (preservedPlayerData && preservedPlayerData.persistable) ||
        (this.datastore && userId && load && !load.failed)
      ),
    });
    this.players.set(clientId, {
      clientId,
      slot,
      userId,
      username: safeName,
      lastSeq: 0,
      lastQueuedSeq: 0,
      lastInputMs: now,
      joinedAtMs: now,
      lastActiveInputMs: 0,
      lastInputSig: '',
      inputRing: createInputRing(),
      inputHead: 0,
      inputLen: 0,
      snapBufs: [Buffer.allocUnsafe(SNAP_BUF_INIT_BYTES), Buffer.allocUnsafe(SNAP_BUF_INIT_BYTES)],
      snapBufIdx: 0,
      inputWindowStart: now,
      inputCount: 0,
      lastChatMs: 0,
      lastJoinResendMs: 0,
      remoteWindowStart: now,
      remoteCount: 0,
      pingWindowStart: now,
      pingCount: 0,
      avatarWindowStart: now,
      avatarCount: 0,
      lastAvatarMs: 0,
      lastCustomTShirtMs: 0,
      guiTokens: GUI_LIMITS.maxClicksPerSec,
      guiRefillMs: now,
      stepCredit: 0,
      consecutiveEmptyTicks: 0,
      airborneEmptySteps: 0,
      jitterSkipWindowStart: now,
      jitterSkipCount: 0,
      rttMs: 0,
      pendingPingToken: null,
      pendingPingSentMs: 0,
      lastServerPingMs: 0,
      reportedKos: restoredState ? restoredState.kos : 0,
      reportedWins: restoredState ? restoredState.wins : 0,
      sessionRounds: 0,
      sessionSentChat: false,
      sessionObbyBestSec: null,
      obbyRunStartMs: now,
    });
    this.slotToClient.set(slot, clientId);

    this.guestDsWarned.delete(slot);
    this.world.pConnected[slot] = 1;
    this.world.pIsBot[slot] = 0;
    this.world.pNames[slot] = safeName;
    this.world.pPreset[slot] = 0;
    this.world.setPlayerAvatar(slot, safeAv);
    if (verifiedTShirt) {
      this.world.setPlayerCustomTShirt(slot, verifiedTShirt);
    }
    if (!restoredState && this.world.teamDefs.length > 0) {
      this.assignBalancedTeam(slot);
    }

    if (restoredState) {
      this.world.pKos[slot] = restoredState.kos;
      this.world.pRoundKos[slot] = restoredState.roundKos;
      this.world.pWins[slot] = restoredState.wins;
      this.world.pCheckpoint[slot] = restoredState.checkpoint;
      this.world.pEliminated[slot] = restoredState.eliminated;
      this.world.pHp[slot] = restoredState.hp;
      this.world.pPosX[slot] = restoredState.posX;
      this.world.pPosY[slot] = restoredState.posY;
      this.world.pPosZ[slot] = restoredState.posZ;
      this.world.pAlive[slot] = restoredState.eliminated ? 0 : (restoredState.hp > 0 ? 1 : 0);
    } else if (
      this.world.mode === MODE_DISASTER &&
      this.world.lobbySpawnCount > 0 &&
      (this.world.roundPhase !== 'active' || this.world.disasterPhase === DISASTER_PHASE_ACTIVE)
    ) {
      // Natural Disaster mode: spawn in elevated Lobby during intermission/recap or mid-disaster join
      this.world.spawnPlayerAtLobby(slot, this.simCallbacks);
      if (this.world.roundPhase === 'active' && this.world.disasterPhase === DISASTER_PHASE_ACTIVE) {
        this.world.pEliminated[slot] = 1;
      }
    } else if (
      this.world.standalonePlace &&
      this.world.disasterModeEnabled &&
      this.world.disasterPhase === DISASTER_PHASE_INTERMISSION
    ) {
      this.world.spawnPlayerAtMapSpawn(slot, this.simCallbacks);
      const lobbyBricks = this.world.getBricksByTag('lobby_spawn');
      if (lobbyBricks.length > 0) {
        let chosen = -1;
        for (let k = 0; k < lobbyBricks.length; k++) {
          const bi = lobbyBricks[(slot + k) % lobbyBricks.length];
          if (this.world.bActive[bi]) {
            chosen = bi;
            break;
          }
        }
        if (chosen >= 0) {
          this.world.pPosX[slot] = this.world.bPosX[chosen];
          this.world.pPosY[slot] = this.world.bPosY[chosen] + this.world.bHalfY[chosen] + 0.6;
          this.world.pPosZ[slot] = this.world.bPosZ[chosen];
          this.world.pVelX[slot] = 0;
          this.world.pVelY[slot] = 0;
          this.world.pVelZ[slot] = 0;
        }
      }
    } else {
      this.world.spawnPlayerAtMapSpawn(slot, this.simCallbacks);
      const officialMode = PLACE_BY_ID[this.placeId as PlaceId]?.mode;
      if (
        this.world.pToolSlot[slot] === 0 &&
        this.allowedToolCount > 0 &&
        (officialMode === MODE_SFOTH || officialMode === MODE_DOOMSPIRE || officialMode === MODE_SPLEEF)
      ) {
        this.world.pToolSlot[slot] = 1;
      }
    }

    this.world.bSyncAllDynTicks = 6;
    this.world.bSyncAllBricksTicks = Math.min(30, Math.ceil(this.world.bChangedCount / 160) + 2);
    if (!restoredState) {
      this.gui.dropPlayer(slot); // a new player must not inherit the previous occupant's GUI overrides
      this.world.setPlayerLook(slot, null); // nor their scripted character look
    }
    this.sendWelcomeToClient(clientId, slot);
    this.sendGuiSnapshot(clientId, slot); // after welcome: the client resets GUI state on welcome
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeAvatarPacket(slot, safeAv, safeName)));
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeCharLookPacket(slot, this.world.pLook[slot])));
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const look = this.world.pLook[i];
      if (i !== slot && look && this.world.pConnected[i]) this.transport.sendBinaryToClient(clientId, Buffer.from(encodeCharLookPacket(i, look)));
    }
    if (verifiedTShirt) {
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeCustomTShirtPacket(slot, verifiedTShirt)));
    }
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(2, `${safeName} joined the game!`, 'System')));
  }

  /** Resolved GUI state for one slot (shared layer plus its overrides), split into packets of at most 16 KB. */
  private sendGuiSnapshot(clientId: string, slot: number): void {
    for (const pkt of encodeGuiSnapshotPackets(this.gui.snapshot(slot))) {
      this.transport.sendBinaryToClient(clientId, Buffer.from(pkt));
    }
  }

  public sendWelcomeToClient(clientId: string, slot: number): void {
    const welcome = Buffer.from(
      encodeWelcomePacket(
        slot,
        this.world.mode,
        this.world.disasterType,
        this.world.pNames,
        this.world.pAvatar,
        this.world.disasterMapId,
        this.world.roundId
      )
    );
    this.transport.sendBinaryToClient(clientId, welcome);
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (this.world.pConnected[i] && this.world.pHasCustomTShirt[i]) {
        const tp = Buffer.from(encodeCustomTShirtPacket(i, this.world.getPlayerCustomTShirt(i)));
        this.transport.sendBinaryToClient(clientId, tp);
      }
    }
    if (this.latestTagState.size > 0) {
      const syncOps: TagOpEntry[] = [];
      // Moves are excluded: replay marks moved bricks changed, so the join brick sync already carries their positions.
      for (const [tag, st] of this.latestTagState.entries()) syncOps.push(...this.tagRecordOps(tag, st));
      for (const chunk of encodeTagOpsPackets(syncOps)) {
        this.transport.sendBinaryToClient(clientId, Buffer.from(chunk));
      }
    }
  }

  /** Ops that reproduce one tag's absolute state. Moves are cumulative and applied separately. */
  private tagRecordOps(tag: string, st: TagStateRecord): TagOpEntry[] {
    const ops: TagOpEntry[] = [];
    if (st.active !== undefined) ops.push({ op: TAG_OP_ACTIVE, tag, a: st.active, b: 0, c: 0 });
    if (st.color !== undefined) ops.push({ op: TAG_OP_COLOR, tag, a: st.color[0], b: st.color[1], c: st.color[2] });
    if (st.alpha !== undefined) ops.push({ op: TAG_OP_ALPHA, tag, a: st.alpha, b: 0, c: 0 });
    if (st.solid !== undefined) ops.push({ op: TAG_OP_SOLID, tag, a: st.solid, b: 0, c: 0 });
    if (st.anchored !== undefined) ops.push({ op: TAG_OP_ANCHORED, tag, a: st.anchored, b: 0, c: 0 });
    if (st.kill !== undefined) ops.push({ op: TAG_OP_KILL, tag, a: st.kill, b: 0, c: 0 });
    if (st.pos !== undefined) ops.push({ op: TAG_OP_POS, tag, a: st.pos[0], b: st.pos[1], c: st.pos[2] });
    if (st.mat !== undefined) ops.push({ op: TAG_OP_MAT, tag, a: st.mat, b: 0, c: 0 });
    if (st.scale !== undefined) ops.push({ op: TAG_OP_SCALE, tag, a: st.scale[0], b: st.scale[1], c: st.scale[2] });
    if (st.rotDelta) ops.push({ op: TAG_OP_ROTATE, tag, a: st.rotDelta, b: 0, c: 0 });
    return ops;
  }

  private track(p: Promise<void>): Promise<void> {
    this.inflightWrites.add(p);
    void p.finally(() => this.inflightWrites.delete(p));
    return p;
  }

  private flushPlayer(rec: PlayerDataSlot): void {
    const userId = rec.userId;
    if (!this.datastore || !rec.persistable || !rec.dirty || userId === null) return;
    rec.dirty = false;
    const key = `${this.placeId}:${userId}`;
    const write = this.track(
      this.datastore.savePlayerData(this.placeId, userId, rec.data).catch((err) => {
        rec.dirty = true; // retried on the next player flush
        console.error(`[datastore] player save failed (${this.placeId}):`, err);
      })
    );
    pendingPlayerFlushes.set(key, write);
    void write.then(() => {
      if (pendingPlayerFlushes.get(key) === write) pendingPlayerFlushes.delete(key);
    });
  }

  private recordWorldChange(apply: (d: Omit<WorldStateDelta, 'version'>) => void): void {
    if (!this.persistentWorld || !this.datastore) return;
    this.pendingWorld ??= {};
    apply(this.pendingWorld);
  }

  private markWorldTag(tag: string): void {
    this.recordWorldChange((d) => {
      (d.tagState ??= {})[tag] = this.persistedTagEntry(tag);
    });
  }

  private persistedTagEntry(tag: string): PersistedTagEntry {
    const { rotDelta, ...rest } = this.latestTagState.get(tag) ?? {};
    return rotDelta ? { ...rest, rot: rotDelta } : rest;
  }

  private async flushWorld(): Promise<void> {
    if (!this.datastore || !this.pendingWorld) return;
    const pending = this.pendingWorld;
    this.pendingWorld = null;
    const version = this.worldVersion;
    const delta: WorldStateDelta = { ...pending, version };
    let res: { applied: boolean; currentVersion: number };
    try {
      res = await this.datastore.mergeWorldDelta(this.placeId, delta);
    } catch (err) {
      console.error(`[datastore] world flush failed (${this.placeId}):`, err);
      // A reset during the write makes this pre-reset data stale: re-queuing it would write it into the new world.
      if (this.worldVersion !== version) return;
      // Re-queue; edits made while the write was in flight win on conflicts.
      const newer: Omit<WorldStateDelta, 'version'> = this.pendingWorld ?? {};
      this.pendingWorld = {
        globalVars: { ...pending.globalVars, ...newer.globalVars },
        tagState: { ...pending.tagState, ...newer.tagState },
        envState: { ...pending.envState, ...newer.envState },
      };
      return;
    }
    // The write may have landed just before a reset; its result belongs to the old world, so drop it.
    if (this.worldVersion !== version) return;
    this.worldVersion = res.currentVersion;
    if (res.applied) this.onWorldDelta?.(this.placeId, this.serverId, delta);
  }

  private touchLeaderboardBoard(board: string): void {
    if (this.leaderboardBoards.has(board)) return;
    this.leaderboardBoards.add(board);
    void this.refreshLeaderboardBoard(board);
  }

  // Throttle: the first score writes at once; later scores within the gap collapse into one trailing write of the latest.
  private queueLeaderboardWrite(board: string, userId: string, username: string, score: number): void {
    const key = `${board}\0${userId}`;
    let w = this.leaderboardWrites.get(key);
    if (!w) {
      w = { board, userId, username, score, written: Number.NaN, lastAt: 0 };
      this.leaderboardWrites.set(key, w);
    }
    w.username = username;
    w.score = score;
    if (w.timer || score === w.written) return; // a trailing write already holds the latest score, or nothing changed
    const wait = w.lastAt + LEADERBOARD_WRITE_GAP_MS - Date.now();
    if (wait > 0) {
      w.timer = setTimeout(() => {
        w.timer = undefined;
        this.flushLeaderboardWrite(w);
      }, wait);
      return;
    }
    this.flushLeaderboardWrite(w);
  }

  private flushLeaderboardWrite(w: LeaderboardWrite): void {
    if (!this.datastore || w.score === w.written) return;
    const targetScore = w.score;
    const prevWritten = w.written;
    w.written = targetScore;
    w.lastAt = Date.now();
    const write = this.track(
      this.datastore
        .setLeaderboardScore(this.placeId, w.board, w.userId, w.username, targetScore)
        .catch((err) => {
          if (w.written === targetScore) w.written = prevWritten;
          console.error(`[datastore] leaderboard write failed (${this.placeId}):`, err);
        })
    );
    void write.then(() => this.refreshLeaderboardBoard(w.board));
  }

  private leaderboardEntry(board: string, pos: number): LeaderboardEntry | undefined {
    const cleanBoard = sanitizeDataStoreKey(board);
    if (!this.datastore || !cleanBoard) return undefined;
    this.touchLeaderboardBoard(cleanBoard);
    const rank = Number.isFinite(pos) ? Math.max(1, Math.min(10, Math.floor(pos))) : 1;
    return this.leaderboardTop.get(cleanBoard)?.[rank - 1];
  }

  // One refresh per board in flight; requests that arrive meanwhile collapse into one follow-up refresh.
  private async refreshLeaderboardBoard(board: string): Promise<void> {
    const datastore = this.datastore;
    if (!datastore) return;
    if (this.leaderboardRefreshing.has(board)) {
      this.leaderboardRefreshQueued.add(board);
      return;
    }
    this.leaderboardRefreshing.add(board);
    try {
      const userIds: string[] = [];
      for (const p of this.players.values()) {
        if (p.userId) userIds.push(p.userId);
      }
      const [top, ranks] = await Promise.all([
        datastore.getLeaderboardTop(this.placeId, board, 10),
        Promise.all(userIds.map((uid) => datastore.getLeaderboardRank(this.placeId, board, uid))),
      ]);
      this.leaderboardTop.set(board, top);
      for (let i = 0; i < userIds.length; i++) {
        this.leaderboardRank.set(`${board}\0${userIds[i]}`, ranks[i]);
      }
    } catch (err) {
      console.error(`[datastore] leaderboard refresh failed (${this.placeId}/${board}):`, err);
    } finally {
      this.leaderboardRefreshing.delete(board);
      if (this.leaderboardRefreshQueued.delete(board)) void this.refreshLeaderboardBoard(board);
    }
  }

  /** Restores persisted global DataStore keys and (for persistent worlds) world state. */
  public initPersistence(): Promise<void> {
    if (this.persistenceReadyPromise) return this.persistenceReadyPromise;
    this.persistenceReadyPromise = this.runInitPersistence();
    return this.persistenceReadyPromise;
  }

  private async runInitPersistence(): Promise<void> {
    if (!this.datastore) return;
    if (this.datastore.loadGlobalData) {
      const savedGlobals = await this.datastore.loadGlobalData(this.placeId).catch((err) => {
        console.error(`[datastore] global load failed (${this.placeId}):`, err);
        return null;
      });
      if (savedGlobals && !this.disposed) {
        const merged: PlayerDataMap = { ...savedGlobals };
        for (const k of this.dirtyGlobalKeys) {
          if (Object.prototype.hasOwnProperty.call(this.globalDataCache, k)) {
            merged[k] = this.globalDataCache[k];
          }
        }
        this.globalDataCache = fitGlobalData(merged);
      }
    }
    if (!this.persistentWorld) return;
    const saved = await this.datastore.loadWorldState(this.placeId).catch((err) => {
      console.error(`[datastore] world load failed (${this.placeId}):`, err);
      return null;
    });
    // Stale-version flushes are rejected by mergeWorldDelta, so an unloaded room cannot clobber saved state.
    // A reset that landed during the load makes this snapshot older than the room's version: skip it.
    if (!saved || this.disposed || saved.version < this.worldVersion) return;
    this.worldVersion = saved.version;
    // Start-script writes queued during the load are superseded by the saved values; flushing them would overwrite those.
    this.pendingWorld = null;
    this.scriptRuntime.hydrateGlobalVars(saved.globalVars);
    const restoredOps = this.replayPersistedTagState(saved.tagState);
    if (restoredOps.length > 0) this.pendingTagOps.push(...restoredOps);
    this.applyEnvState(saved.envState);
    this.scriptRuntime.fireWorldLoaded();
  }

  /** Applies a delta another room of this place flushed. The origin already wrote it, so nothing is recorded here. */
  public applyRemoteWorldDelta(delta: WorldStateDelta): void {
    if (this.disposed || delta.version !== this.worldVersion) return;
    if (delta.globalVars) this.scriptRuntime.hydrateGlobalVars(delta.globalVars);
    if (delta.envState) this.applyEnvState(delta.envState);
    if (delta.tagState) this.pendingTagOps.push(...this.replayPersistedTagState(delta.tagState));
  }

  /** Reloads the base place after a creator reset. The new version makes stale in-flight deltas no-ops. */
  public applyWorldReset(newVersion: number): void {
    if (this.disposed) return;
    this.worldVersion = newVersion;
    this.pendingWorld = null;
    this.latestTagState.clear();
    this.pendingTagOps.length = 0;
    this.clearPoseHistory();
    // The Rapier world still holds the old bricks; loadPlaceWorld rebuilds one if the new map needs it.
    this.rapierGen++;
    this.rapierBackend?.dispose();
    this.rapierBackend = null;
    this.world.physicsBackend = null;
    // loadPlaceWorld also clears runtime globals and clears pConnected, so connected players are re-added below.
    this.loadPlaceWorld();
    for (const p of this.players.values()) {
      this.world.pConnected[p.slot] = 1;
      this.world.spawnPlayerAtMapSpawn(p.slot, this.simCallbacks);
      this.sendWelcomeToClient(p.clientId, p.slot);
      this.sendGuiSnapshot(p.clientId, p.slot); // loadPlaceWorld rebuilt GuiState, so re-sync every client
    }
    this.world.bSyncAllDynTicks = 6;
    this.world.bSyncAllBricksTicks = 30;
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(1, 'Mundo resetado pelo criador')));
    this.scriptRuntime.fireWorldLoaded();
  }

  private applyEnvState(env: PersistedEnvState): void {
    if (env.atmosphere !== undefined) this.world.atmospherePreset = env.atmosphere === 'auto' ? '' : env.atmosphere;
    if (env.gravity !== undefined) this.world.gravity = Math.max(5, Math.min(180, env.gravity));
    if (env.fluidLevel !== undefined) {
      this.world.hazardFluidActive = true;
      this.world.acidLevel = env.fluidLevel;
    }
  }

  /**
   * Applies persisted tag state to the world and returns the ops clients need.
   * Rotation and moves are cumulative, so only the step since this room last applied the tag is replayed.
   */
  private replayPersistedTagState(tagState: Record<string, PersistedTagEntry>): TagOpEntry[] {
    const ops: TagOpEntry[] = [];
    for (const [tag, e] of Object.entries(tagState)) {
      const prev = this.latestTagState.get(tag);
      const st: TagStateRecord = {
        active: e.active !== undefined ? e.active : prev?.active,
        color: e.color !== undefined ? e.color : prev?.color,
        alpha: e.alpha !== undefined ? e.alpha : prev?.alpha,
        solid: e.solid !== undefined ? e.solid : prev?.solid,
        anchored: e.anchored !== undefined ? e.anchored : prev?.anchored,
        kill: e.kill !== undefined ? e.kill : prev?.kill,
        pos: e.pos !== undefined ? e.pos : prev?.pos,
        mat: e.mat !== undefined ? e.mat : prev?.mat,
        scale: e.scale !== undefined ? e.scale : prev?.scale,
        rotDelta: e.rot !== undefined ? e.rot : prev?.rotDelta,
        moveOffset: e.moveOffset !== undefined ? e.moveOffset : (e.pos !== undefined ? undefined : prev?.moveOffset),
      };
      this.latestTagState.set(tag, st);
      const deltaRec: TagStateRecord = {
        active: e.active,
        color: e.color,
        alpha: e.alpha,
        solid: e.solid,
        anchored: e.anchored,
        kill: e.kill,
        pos: e.pos,
        mat: e.mat,
        scale: e.scale,
        rotDelta: e.rot !== undefined ? ((e.rot - (prev?.rotDelta ?? 0)) & 3) : 0,
      };
      ops.push(...this.tagRecordOps(tag, deltaRec));
      // A saved position resets the brick first, so its full saved offset is applied on top of it.
      const from = e.pos !== undefined ? [0, 0, 0] : (prev?.moveOffset ?? [0, 0, 0]);
      const cur = e.moveOffset !== undefined ? e.moveOffset : (e.pos !== undefined ? [0, 0, 0] : from);
      const step = [cur[0] - from[0], cur[1] - from[1], cur[2] - from[2]];
      if (step.some((v) => v !== 0)) ops.push({ op: TAG_OP_MOVE, tag, a: step[0], b: step[1], c: step[2] });
    }
    // Reuse the client's wire decoder so server brick state matches what clients apply.
    for (const chunk of encodeTagOpsPackets(ops)) {
      applyTagOpsPacket(new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength), chunk, this.world);
    }
    // applyTagOpsPacket does not mark bricks, so mark the restored tags' bricks for clients and late joiners.
    for (const tag of Object.keys(tagState)) {
      for (const i of this.world.getBricksByTag(tag)) this.world.markBrickChanged(i);
    }
    return ops;
  }

  /** Awaitable: flushes dirty players, pending leaderboard writes, and the pending world delta, then waits for every write in flight. */
  public async flushAllPersistence(): Promise<void> {
    if (this.datastore) {
      for (const w of this.leaderboardWrites.values()) {
        if (w.timer) {
          clearTimeout(w.timer);
          w.timer = undefined;
        }
        this.flushLeaderboardWrite(w);
      }
      for (const rec of this.playerData.values()) this.flushPlayer(rec);
      void this.track(this.flushGlobalData());
      void this.track(this.flushWorld());
    }
    await Promise.allSettled([...this.inflightWrites]);
  }

  private warnGuestDataStoreOnce(slot: number): void {
    if (this.guestDsWarned.has(slot)) return;
    this.guestDsWarned.add(slot);
    const cid = this.slotToClient.get(slot);
    if (cid) {
      this.transport.sendBinaryToClient(
        cid,
        Buffer.from(encodeScriptHudPacket(2, 'Guest progress is not saved between sessions. Sign in to save DataStore progress.'))
      );
    }
  }

  private assignBalancedTeam(slot: number): void {
    const autoTeams = this.world.teamDefs.filter((t) => t.autoAssign !== false);
    if (autoTeams.length === 0) return;
    autoTeams.sort((a, b) => a.id - b.id);
    const counts = new Map<number, number>();
    for (const t of autoTeams) counts.set(t.id, 0);
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (i === slot || !this.world.pConnected[i]) continue;
      const tid = this.world.pTeam[i];
      if (counts.has(tid)) counts.set(tid, (counts.get(tid) ?? 0) + 1);
    }
    let bestTeam = autoTeams[0].id;
    let bestCount = counts.get(bestTeam) ?? 0;
    for (let i = 1; i < autoTeams.length; i++) {
      const tid = autoTeams[i].id;
      const c = counts.get(tid) ?? 0;
      if (c < bestCount) {
        bestCount = c;
        bestTeam = tid;
      }
    }
    this.world.pTeam[slot] = bestTeam;
  }

  private async flushGlobalData(): Promise<void> {
    if (!this.datastore?.saveGlobalKey || this.dirtyGlobalKeys.size === 0) return;
    const keys = [...this.dirtyGlobalKeys];
    this.dirtyGlobalKeys.clear();
    for (const k of keys) {
      if (!Object.prototype.hasOwnProperty.call(this.globalDataCache, k)) continue;
      const val = this.globalDataCache[k];
      try {
        await this.datastore.saveGlobalKey(this.placeId, k, val);
      } catch (err) {
        if (!(err instanceof DataStoreLimitError)) {
          this.dirtyGlobalKeys.add(k);
        }
        console.error(`[datastore] global save failed (${this.placeId}/${k}):`, err);
      }
    }
  }

  public invalidateDataStore(opts: {
    userId?: string;
    key?: string;
    val?: DataStorePrimitive | null;
    clearBoard?: string;
    globalKey?: string;
    globalVal?: DataStorePrimitive | null;
  }): void {
    if (this.disposed) return;
    if (opts.userId && opts.key) {
      const cleanKey = sanitizeDataStoreKey(opts.key);
      if (cleanKey) {
        for (const rec of this.playerData.values()) {
          if (rec.userId !== opts.userId) continue;
          if (opts.val === null || opts.val === undefined) {
            delete rec.data[cleanKey];
          } else {
            const cleanVal = sanitizeDataStoreValue(opts.val);
            if (cleanVal !== null) {
              Object.defineProperty(rec.data, cleanKey, { value: cleanVal, enumerable: true, writable: true, configurable: true });
              rec.data = fitPlayerData(rec.data);
            }
          }
        }
      }
    }
    if (opts.clearBoard) {
      const board = opts.clearBoard;
      this.leaderboardTop.delete(board);
      const prefix = `${board}\0`;
      for (const k of [...this.leaderboardRank.keys()]) {
        if (k.startsWith(prefix)) this.leaderboardRank.delete(k);
      }
      for (const [k, w] of [...this.leaderboardWrites.entries()]) {
        if (w.board !== board) continue;
        if (w.timer) {
          clearTimeout(w.timer);
          w.timer = undefined;
        }
        this.leaderboardWrites.delete(k);
      }
    }
    if (opts.globalKey) {
      const cleanKey = sanitizeDataStoreKey(opts.globalKey);
      if (cleanKey) {
        this.dirtyGlobalKeys.delete(cleanKey);
        if (opts.globalVal === null || opts.globalVal === undefined) {
          delete this.globalDataCache[cleanKey];
        } else {
          const cleanVal = sanitizeDataStoreValue(opts.globalVal);
          if (cleanVal !== null) {
            Object.defineProperty(this.globalDataCache, cleanKey, { value: cleanVal, enumerable: true, writable: true, configurable: true });
            this.globalDataCache = fitGlobalData(this.globalDataCache);
          }
        }
      }
    }
  }

  private extractSessionSummary(p: RoomPlayerState): PlayerRoomSessionSummary {
    const s = p.slot;
    const curKos = this.world.pKos[s] || 0;
    const curWins = this.world.pWins[s] || 0;
    const kos = Math.max(0, curKos - p.reportedKos);
    const wins = Math.max(0, curWins - p.reportedWins);
    p.reportedKos = curKos;
    p.reportedWins = curWins;
    const rounds = p.sessionRounds;
    const sentChat = p.sessionSentChat;
    const obbyBestSec = p.sessionObbyBestSec;
    p.sessionRounds = 0;
    p.sessionSentChat = false;
    p.sessionObbyBestSec = null;
    return {
      placeId: this.placeId,
      kos,
      wins,
      rounds,
      sentChat,
      obbyBestSec,
    };
  }

  public consumePlayerSessionSummary(userId: string): PlayerRoomSessionSummary | null {
    if (!userId) return null;
    for (const p of this.players.values()) {
      if (p.userId === userId) {
        return this.extractSessionSummary(p);
      }
    }
    return null;
  }

  public removePlayer(clientId: string): void {
    this.pendingJoins.delete(clientId);
    const p = this.players.get(clientId);
    if (!p) return;
    if (p.userId && this.onPlayerSessionEnd) {
      this.onPlayerSessionEnd(p.userId, this.extractSessionSummary(p));
    }
    this.players.delete(clientId);
    if (this.slotToClient.get(p.slot) === clientId) {
      this.slotToClient.delete(p.slot);
      this.disconnectedSlots.set(p.slot, {
        userId: p.userId,
        username: p.username,
        disconnectedAt: Date.now(),
        posX: this.world.pPosX[p.slot],
        posY: this.world.pPosY[p.slot],
        posZ: this.world.pPosZ[p.slot],
        hp: this.world.pHp[p.slot],
        kos: this.world.pKos[p.slot],
        roundKos: this.world.pRoundKos[p.slot],
        wins: this.world.pWins[p.slot],
        checkpoint: this.world.pCheckpoint[p.slot],
        eliminated: this.world.pEliminated[p.slot],
      });
      this.world.pConnected[p.slot] = 0;
      this.world.pAlive[p.slot] = 0;
      this.resetPlayerSlot(p.slot);
      this.gui.dropPlayer(p.slot);
      this.guestDsWarned.delete(p.slot);
      const rec = this.playerData.get(p.slot);
      this.playerData.delete(p.slot);
      if (rec) this.flushPlayer(rec);
      if (p.userId) {
        for (const [k, w] of this.leaderboardWrites.entries()) {
          if (w.userId !== p.userId) continue;
          if (w.timer) {
            clearTimeout(w.timer);
            w.timer = undefined;
          }
          this.flushLeaderboardWrite(w);
          this.leaderboardWrites.delete(k);
        }
      }
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptHudPacket(2, `${p.username} left the server.`, 'System')));
    }
  }

  /**
   * Handles a binary frame from a connected client with strict server-side validation & anti-exploit caps.
   */
  public handleClientBinary(clientId: string, buf: Uint8Array): void {
    if (this.disposed || buf.byteLength === 0) return;
    const p = this.players.get(clientId);
    if (!p) return;

    const kind = buf[0];
    const now = Date.now();
    const s = p.slot;

    if (kind === PKT_INPUT && buf.byteLength >= 24) {
      let inpButtons: number;
      let inpToolSlot: number;
      let inpSeq: number;
      let inpMoveX: number;
      let inpMoveZ: number;
      let inpYaw: number;
      let inpPitch: number;
      if (Buffer.isBuffer(buf)) {
        inpButtons = buf[1];
        inpToolSlot = buf[2];
        inpSeq = buf.readUInt32LE(4);
        inpMoveX = buf.readFloatLE(8);
        inpMoveZ = buf.readFloatLE(12);
        inpYaw = buf.readFloatLE(16);
        inpPitch = buf.readFloatLE(20);
      } else {
        const inp = decodeInputPacket(new DataView(buf.buffer, buf.byteOffset, buf.byteLength));
        inpButtons = inp.buttons;
        inpToolSlot = inp.toolSlot;
        inpSeq = inp.seq;
        inpMoveX = inp.moveX;
        inpMoveZ = inp.moveZ;
        inpYaw = inp.yaw;
        inpPitch = inp.pitch;
      }
      // Drop stale out-of-order input packets (prevents pg_notify reordering from resurrecting old movement!)
      if (p.lastQueuedSeq > 0 && inpSeq <= p.lastQueuedSeq && (p.lastQueuedSeq - inpSeq) < 0x80000000) return;

      // Reject NaN/Infinity and normalize movement vector to unit disk (blocks speedhack/flyhack!)
      let mx = Number.isFinite(inpMoveX) ? Math.max(-1, Math.min(1, inpMoveX)) : 0;
      let mz = Number.isFinite(inpMoveZ) ? Math.max(-1, Math.min(1, inpMoveZ)) : 0;
      const mag = Math.hypot(mx, mz);
      if (mag > 1.001) {
        mx /= mag;
        mz /= mag;
      }
      const btns = inpButtons & 0xff;
      const isRelease = mx === 0 && mz === 0 && btns === 0;

      // Anti-exploit rate limit: max 35 input packets/sec, allow bounded genuine key-release transitions
      if (now - p.inputWindowStart >= 1000) {
        p.inputWindowStart = now;
        p.inputCount = 0;
      }
      if (++p.inputCount > 35 && !isRelease) return;

      const yaw = Number.isFinite(inpYaw) ? inpYaw : this.world.inYaw[s];
      const pitch = Number.isFinite(inpPitch) ? Math.max(-1.55, Math.min(1.55, inpPitch)) : this.world.inPitch[s];
      const maxTools = Math.max(this.allowedToolCount, this.world.customTools ? this.world.customTools.length : 0);
      const safeTool = Math.max(0, Math.min(maxTools, inpToolSlot));

      p.lastQueuedSeq = inpSeq;
      p.lastInputMs = now;
      const sig = `${Math.round(mx * 10)},${Math.round(mz * 10)},${btns & ~BTN_SHIFTLOCK}`;
      if (sig !== p.lastInputSig) {
        p.lastInputSig = sig;
        p.lastActiveInputMs = now;
      }
      // Push into per-player fixed-size ring buffer (O(1), zero heap allocation)
      if (p.inputLen >= INPUT_RING_CAP) {
        p.inputHead = (p.inputHead + 1) & INPUT_RING_MASK;
        p.inputLen--;
      }
      const slotCmd = p.inputRing[(p.inputHead + p.inputLen) & INPUT_RING_MASK];
      slotCmd.seq = inpSeq;
      slotCmd.mx = mx;
      slotCmd.mz = mz;
      slotCmd.yaw = yaw;
      slotCmd.pitch = pitch;
      slotCmd.btns = btns;
      slotCmd.tool = safeTool;
      p.inputLen++;
      // Also mirror latest clamped input on world for immediate inspection/tests before tick
      this.world.inMoveX[s] = mx;
      this.world.inMoveZ[s] = mz;
      this.world.inYaw[s] = yaw;
      this.world.inPitch[s] = pitch;
      this.world.inButtons[s] = btns;
      this.world.pToolSlot[s] = safeTool;
      return;
    }

    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

    if (kind === PKT_JOIN) {
      // Re-send welcome on join retry / reconnect (only if client hasn't simulated inputs yet, max 1/sec)
      if (p.lastSeq === 0 && now - p.lastJoinResendMs >= 1000) {
        p.lastJoinResendMs = now;
        this.sendWelcomeToClient(clientId, s);
        this.sendGuiSnapshot(clientId, s);
      }
      return;
    }

    if (kind === PKT_CHAT && buf.byteLength >= 3) {
      // Anti-spam: 1 chat message per 800ms, max 120 chars
      if (now - p.lastChatMs < 800) return;
      p.lastChatMs = now;
      const len = Math.min(120, view.getUint8(2));
      if (3 + len > buf.byteLength) return;
      const txt = TEXT_DEC.decode(buf.subarray(3, 3 + len)).replace(/[\r\n\t\x00-\x1f]/g, ' ').trim().slice(0, 120);
      if (!txt) return;
      p.sessionSentChat = true;
      this.world.pSpeech[s] = txt;
      this.world.pSpeechTimer[s] = 5.0;
      this.scriptRuntime.triggerChat(s, txt);
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeChatPacket(s, txt)));
      return;
    }

    if (kind === PKT_REMOTE_EVENT && buf.byteLength >= 4) {
      // Anti-exploit rate limit: max 15 RemoteEvents / sec per player
      if (now - p.remoteWindowStart >= 1000) {
        p.remoteWindowStart = now;
        p.remoteCount = 0;
      }
      if (++p.remoteCount > 15) return;

      let o = 2; // byte 1 is senderSlot (ignored — server uses authoritative p.slot!)
      const nLen = Math.min(48, view.getUint8(o++));
      if (o + nLen > buf.byteLength) return;
      const evName = TEXT_DEC.decode(buf.subarray(o, o + nLen)).trim();
      o += nLen;
      const pLen = o < buf.byteLength ? Math.min(160, view.getUint8(o++)) : 0;
      if (o + pLen > buf.byteLength) return;
      const payload = pLen > 0 ? TEXT_DEC.decode(buf.subarray(o, o + pLen)) : '';
      if (evName) {
        this.scriptRuntime.triggerServerEvent(s, evName, payload);
      }
      return;
    }

    if (kind === PKT_PING && buf.byteLength >= 9) {
      // Anti-spam rate limit: max 5 pings/sec per player
      if (now - p.pingWindowStart >= 1000) {
        p.pingWindowStart = now;
        p.pingCount = 0;
      }
      if (++p.pingCount > 5) return;
      // Never trust client-reported RTT or client wall-clock timestamps for lag compensation.
      const ts = view.getFloat64(1, true);
      this.transport.sendBinaryToClient(clientId, Buffer.from(encodePongPacket(ts)));
      if (now - p.lastServerPingMs >= 2000) {
        this.sendServerPing(p, now);
      }
      return;
    }

    if (kind === PKT_PONG && buf.byteLength >= 9) {
      const echoed = view.getFloat64(1, true);
      if (p.pendingPingToken !== null && echoed === p.pendingPingToken) {
        const measuredRtt = Math.max(0, performance.now() - p.pendingPingSentMs);
        p.pendingPingToken = null;
        this.updatePlayerRtt(p, measuredRtt);
      }
      return;
    }

    if (kind === PKT_CLICK_BRICK && buf.byteLength >= 3) {
      if (!this.world.pAlive[s]) return;
      if (now - p.remoteWindowStart >= 1000) {
        p.remoteWindowStart = now;
        p.remoteCount = 0;
      }
      if (++p.remoteCount > 15) return;
      const bIdx = view.getUint16(1, true);
      if (bIdx < this.world.brickCount && this.world.bActive[bIdx] && (this.world.bFlags[bIdx] & BF_CLICKABLE)) {
        const px = this.world.pPosX[s];
        const py = this.world.pPosY[s] + 2.5;
        const pz = this.world.pPosZ[s];
        const whx = this.world.brickWorldHalfX(bIdx);
        const hy = this.world.bHalfY[bIdx];
        const whz = this.world.brickWorldHalfZ(bIdx);
        const cx = Math.max(this.world.bPosX[bIdx] - whx, Math.min(this.world.bPosX[bIdx] + whx, px));
        const cy = Math.max(this.world.bPosY[bIdx] - hy, Math.min(this.world.bPosY[bIdx] + hy, py));
        const cz = Math.max(this.world.bPosZ[bIdx] - whz, Math.min(this.world.bPosZ[bIdx] + whz, pz));
        const maxD = (this.world.bClickDist[bIdx] || 32) + 4.0;
        const dx = cx - px, dy = cy - py, dz = cz - pz;
        if (dx * dx + dy * dy + dz * dz <= maxD * maxD) {
          this.scriptRuntime.triggerBrickClicked(this.world, s, bIdx);
          this.transport.broadcastBinaryToRoom(
            Buffer.from(encodeScriptFxPacket(1, SFX_INTERACT, this.world.bPosX[bIdx], this.world.bPosY[bIdx], this.world.bPosZ[bIdx])),
            clientId
          );
        }
      }
      return;
    }

    if (kind === PKT_GUI_CLICK) {
      const click = decodeGuiClickPacket(buf);
      if (!click) return;
      const cap = GUI_LIMITS.maxClicksPerSec;
      p.guiTokens = Math.min(cap, p.guiTokens + (Math.max(0, now - p.guiRefillMs) * cap) / 1000);
      p.guiRefillMs = now;
      if (p.guiTokens < 1) return;
      p.guiTokens -= 1;
      // Click targets come from the server's own GUI state; the slot is the room's, never the packet's.
      if (!this.gui.isClickable(s, click.name)) return;
      // Grid clicks must name an item this slot can see; button clicks carry no item.
      const isGrid = this.guiDefs.find((g) => g.name === click.name)?.kind === 'grid';
      const itemOk = isGrid
        ? click.itemId !== undefined && this.gui.hasItem(s, click.name, click.itemId)
        : click.itemId === undefined;
      if (!itemOk) return;
      this.scriptRuntime.triggerGuiClick(s, click.name, click.itemId);
      return;
    }

    if (kind === PKT_AVATAR && buf.byteLength >= 2 + AVATAR_BYTES) {
      // Anti-spam rate limit: max 2 avatar updates/sec per player
      if (now - p.avatarWindowStart >= 1000) {
        p.avatarWindowStart = now;
        p.avatarCount = 0;
      }
      if (++p.avatarCount > 2) return;
      p.lastAvatarMs = now;
      const av = this.enforceOwnedAvatar(p.userId, unpackAvatarBytes(buf, 2));
      this.world.setPlayerAvatar(s, av);
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeAvatarPacket(s, av, p.username)));
      this.onPlayerAvatarUpdate?.(clientId, av);
      return;
    }

    if (kind === PKT_CUSTOM_TSHIRT && buf.byteLength >= 258) {
      if (now - p.lastCustomTShirtMs < 1000) return;
      p.lastCustomTShirtMs = now;
      // Only allow custom T-shirt pixels from verified user's equipped custom catalog item
      if (p.userId) {
        const user = this.repo.findUserById(p.userId);
        const item = user?.customTShirtId ? this.repo.state.customCatalog[user.customTShirtId] : null;
        if (!item || !Array.isArray(item.pixels16) || !shirtRes(item.pixels16.length)) return;
        this.world.setPlayerCustomTShirt(s, item.pixels16);
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeCustomTShirtPacket(s, item.pixels16)));
        this.onPlayerAvatarUpdate?.(clientId, null, item.pixels16);
      }
      return;
    }

    if (kind === PKT_LEAVE) {
      if (this.onPlayerLeave) {
        this.onPlayerLeave(clientId);
      } else {
        this.removePlayer(clientId);
      }
    }
  }

  public updatePlayerAvatar(clientId: string, avatar: AvatarConfig, customTShirtPixels?: number[] | null): void {
    if (this.disposed) return;
    const p = this.players.get(clientId);
    if (!p) return;
    const s = p.slot;
    const safeAv = this.enforceOwnedAvatar(p.userId, avatar);
    this.world.setPlayerAvatar(s, safeAv);
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeAvatarPacket(s, safeAv, p.username)));
    if (customTShirtPixels !== undefined) {
      const verified = customTShirtPixels
        ? resolveOwnedCustomTShirt(this.repo, p.userId, customTShirtPixels)
        : null;
      if (verified) {
        this.world.setPlayerCustomTShirt(s, verified);
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeCustomTShirtPacket(s, verified)));
      } else {
        this.world.pHasCustomTShirt[s] = 0;
      }
    }
  }

  private stepWallClock(): void {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - this.lastWallMs) / 1000));
    this.lastWallMs = now;
    if (this.players.size === 0) {
      this.simAccum = 0;
      return;
    }
    this.simAccum += dt;
    let steps = 0;
    while (this.simAccum >= FIXED_DT && steps < 3) {
      this.stepServerTick();
      this.simAccum -= FIXED_DT;
      steps++;
    }
  }

  public stepServerTick(): void {
    if (this.disposed || this.players.size === 0) return;

    // Pop one queued input per player using a strict 1-step/tick token bucket (burst 2 only after a grounded jitter skip)
    const now = Date.now();
    for (const p of this.players.values()) {
      const s = p.slot;
      p.stepCredit = Math.min(2, p.stepCredit + 1);
      if (this.world.pGrounded[s] === 1) {
        p.airborneEmptySteps = 0;
      }
      if (p.inputLen > 0) {
        p.consecutiveEmptyTicks = 0;
        let cmd = p.inputRing[p.inputHead];
        p.inputHead = (p.inputHead + 1) & INPUT_RING_MASK;
        p.inputLen--;
        let btns = cmd.btns;
        if (p.inputLen > 3) {
          while (p.inputLen > 3) {
            cmd = p.inputRing[p.inputHead];
            p.inputHead = (p.inputHead + 1) & INPUT_RING_MASK;
            p.inputLen--;
            btns |= cmd.btns;
          }
        }
        this.world.inMoveX[s] = cmd.mx;
        this.world.inMoveZ[s] = cmd.mz;
        this.world.inYaw[s] = cmd.yaw;
        this.world.inPitch[s] = cmd.pitch;
        this.world.inButtons[s] = btns;
        this.world.pToolSlot[s] = cmd.tool;
        p.lastSeq = cmd.seq;
        // If an airborne jitter tick already stepped gravity once without an input,
        // skip double-stepping this delayed packet so physics stays 1:1 with ackSeq.
        if (p.airborneEmptySteps > 0 && (btns & (BTN_JUMP | BTN_USE | BTN_LUNGE)) === 0) {
          p.airborneEmptySteps--;
          this.world.pSkipStep[s] = 1;
        } else {
          this.world.pSkipStep[s] = 0;
        }
        p.stepCredit = Math.max(0, p.stepCredit - 1);
      } else {
        if (now - p.jitterSkipWindowStart >= 1000) {
          p.jitterSkipWindowStart = now;
          p.jitterSkipCount = 0;
        }
        if (p.lastSeq > 0 && now - p.lastInputMs < 250 && this.world.pGrounded[s] === 1 && p.consecutiveEmptyTicks === 0 && p.jitterSkipCount < 4) {
          // Absorb at most 1 consecutive jitter tick (capped at 4/sec) so normal 28-30Hz clients stay 1:1 with ackSeq
          // while consecutive empty ticks or low-rate packet-throttling ALWAYS step gravity normally.
          p.consecutiveEmptyTicks = 1;
          p.jitterSkipCount++;
          this.world.pSkipStep[s] = 1;
        } else {
          // Late input: pause this player's physics for up to 2 consecutive empty ticks, so each input maps to one
          // physics step (what the client's replay predicts). Longer gaps step normally so the player still falls.
          // shortcut: gaps over 2 ticks step gravity without input, which the client replay cannot predict; upgrade = input-timed sim.
          const pause = p.consecutiveEmptyTicks < 2;
          p.consecutiveEmptyTicks++;
          this.world.inButtons[s] = 0;
          if (!pause) {
            this.world.inMoveX[s] = 0;
            this.world.inMoveZ[s] = 0;
          }
          this.world.pSkipStep[s] = pause ? 1 : 0;
          if (!pause && p.lastSeq > 0 && now - p.lastInputMs < 250 && this.world.pGrounded[s] === 0) {
            p.airborneEmptySteps = Math.min(2, p.airborneEmptySteps + 1);
          }
          p.stepCredit = Math.max(0, p.stepCredit - 1);
        }
      }
    }

    // Lag-compensated melee/weapon attacks for players with observed RTT > 0
    if (this.histCount > 0) {
      for (const p of this.players.values()) {
        if (p.rttMs <= 0) continue;
        const s = p.slot;
        const btns = this.world.inButtons[s];
        if (
          (btns & (BTN_USE | BTN_LUNGE)) !== 0 &&
          this.world.pConnected[s] &&
          this.world.pAlive[s] &&
          this.world.pCooldown[s] <= 0 &&
          this.world.pHitstopTimer[s] <= 0 &&
          !this.world.pSkipStep[s]
        ) {
          if ((btns & (BTN_SHIFTLOCK | BTN_AIM)) || this.world.isRangedTool(this.world.getEquippedToolId(s))) {
            this.world.pYaw[s] = this.world.inYaw[s];
          }
          this.world.pPitch[s] = this.world.inPitch[s];
          const isLunge = (btns & BTN_LUNGE) !== 0;
          this.withLagCompensatedTargets(s, p.rttMs * 0.5 + INTERP_DELAY_MS, () => {
            this.world.usePlayerTool(s, isLunge, this.simCallbacks, false);
          });
        }
      }
    }

    stepWorld(this.world, FIXED_DT, this.simCallbacks);
    this.recordPoseHistory(now);

    // Spend banked stepCredit (only available after a grounded jitter skip) to catch up 1 delayed packet without exceeding 30 steps/s
    for (const p of this.players.values()) {
      const s = p.slot;
      if (p.inputLen >= 2 && p.stepCredit >= 1 && this.world.pConnected[s] && this.world.pAlive[s]) {
        const cmd = p.inputRing[p.inputHead];
        p.inputHead = (p.inputHead + 1) & INPUT_RING_MASK;
        p.inputLen--;
        this.world.inMoveX[s] = cmd.mx;
        this.world.inMoveZ[s] = cmd.mz;
        this.world.inYaw[s] = cmd.yaw;
        this.world.inPitch[s] = cmd.pitch;
        this.world.inButtons[s] = cmd.btns;
        this.world.pToolSlot[s] = cmd.tool;
        p.lastSeq = cmd.seq;
        this.world.pSkipStep[s] = 0;
        p.stepCredit -= 1;
        if (this.world.pCooldown[s] > 0) this.world.pCooldown[s] = Math.max(0, this.world.pCooldown[s] - FIXED_DT);
        if (this.world.pSwingTimer[s] > 0) this.world.pSwingTimer[s] = Math.max(0, this.world.pSwingTimer[s] - FIXED_DT);
        if (this.world.pLungeTimer[s] > 0) this.world.pLungeTimer[s] = Math.max(0, this.world.pLungeTimer[s] - FIXED_DT);
        if (this.world.pHitFlash[s] > 0) this.world.pHitFlash[s] = Math.max(0, this.world.pHitFlash[s] - FIXED_DT);
        stepSinglePlayer(this.world, s, FIXED_DT, this.simCallbacks);
      }
    }

    try {
      this.scriptRuntime.tick(this.world, FIXED_DT, this.simCallbacks);
    } catch (err) {
      console.error(`[GameRoom:${this.serverId}] scriptRuntime.tick error:`, err);
    }
    if (this.pendingTagOps.length > 0) {
      const chunks = encodeTagOpsPackets(this.pendingTagOps);
      this.pendingTagOps.length = 0;
      for (const chunk of chunks) {
        this.transport.broadcastBinaryToRoom(asBufferView(chunk));
      }
    }

    // Run official round logic (Obby/SFOTH/Doomspire/Disaster/Spleef)
    if (!this.world.standalonePlace) {
      const next = stepRoundLogic(this.world, FIXED_DT, this.simCallbacks);
      if (next >= 0) {
        const nextRoundMs = Date.now();
        for (const p of this.players.values()) {
          p.obbyRunStartMs = nextRoundMs;
        }
        this.clearPoseHistory();
        this.rapierGen++;
        this.rapierBackend?.dispose();
        this.rapierBackend = null;
        this.world.physicsBackend = null;
        loadMap(this.world, next);
        this.maybeInitRapier();
        this.world.bSyncAllDynTicks = 6;
        this.world.bSyncAllBricksTicks = 30;
        this.transport.broadcastBinaryToRoom(
          Buffer.from(
            encodeRoundPacket(
              this.world.mode,
              this.world.disasterType,
              '',
              this.world.disasterMapId,
              this.world.roundId,
              this.world.disasterType2,
              this.world.disasterEvent
            )
          )
        );
      }
    } else {
      if (this.world.roundTimer > 0) {
        this.world.roundTimer = Math.max(0, this.world.roundTimer - FIXED_DT);
      }
      if (this.world.disasterGraceTimer > 0) {
        this.world.disasterGraceTimer = Math.max(0, this.world.disasterGraceTimer - FIXED_DT);
      }
    }

    // Broadcast snapshots at steady 30 Hz (every fixed tick):
    // Encode ONCE per tick (so bChangedCursor / bDynCursor never split across players),
    // then patch only the 4-byte ackSeq at byte offset 8 per player!
    this.tickCounter++;
    const baseSnap = encodeSnapshotPacket(this.world, 0);
    const snapLen = baseSnap.byteLength;
    for (const p of this.players.values()) {
      const slotIdx = p.snapBufIdx;
      p.snapBufIdx = slotIdx ^ 1;
      let buf = p.snapBufs[slotIdx];
      if (buf.byteLength < snapLen) {
        let nextCap = buf.byteLength;
        while (nextCap < snapLen) nextCap <<= 1;
        buf = Buffer.allocUnsafe(nextCap);
        p.snapBufs[slotIdx] = buf;
      }
      buf.set(baseSnap, 0);
      buf.writeUInt32LE(p.lastSeq >>> 0, 8);
      this.transport.sendBinaryToClient(p.clientId, buf.subarray(0, snapLen));
    }
  }

  private clearPoseHistory(): void {
    this.histHead = 0;
    this.histCount = 0;
    this.histAlive.fill(0);
  }

  private updatePlayerRtt(p: RoomPlayerState, sampleMs: number): void {
    if (!Number.isFinite(sampleMs)) return;
    const clamped = Math.max(0, Math.min(MAX_LAG_COMP_MS, sampleMs));
    p.rttMs = p.rttMs > 0 ? p.rttMs * 0.7 + clamped * 0.3 : clamped;
  }

  private sendServerPing(p: RoomPlayerState, nowMs = Date.now()): number {
    const token = Math.floor(Math.random() * 0x7fffffff) + 1;
    p.pendingPingToken = token;
    p.pendingPingSentMs = performance.now();
    p.lastServerPingMs = nowMs;
    this.transport.sendBinaryToClient(p.clientId, Buffer.from(encodePingPacket(token)));
    return token;
  }

  public probePlayerRtt(clientId: string): number | null {
    const p = this.players.get(clientId);
    if (!p) return null;
    return this.sendServerPing(p);
  }

  public setPlayerRtt(clientId: string, rttMs: number): void {
    const p = this.players.get(clientId);
    if (p) this.updatePlayerRtt(p, rttMs);
  }

  private recordPoseHistory(rawNowMs: number): void {
    let ts = rawNowMs;
    if (this.histCount > 0) {
      const prevSlot = (this.histHead - 1 + POSE_HISTORY_LEN) % POSE_HISTORY_LEN;
      const minNext = this.histTimeMs[prevSlot] + 1000 / 30;
      if (ts < minNext) ts = minNext;
    }
    const slot = this.histHead;
    this.histHead = (this.histHead + 1) % POSE_HISTORY_LEN;
    if (this.histCount < POSE_HISTORY_LEN) this.histCount++;
    this.histTimeMs[slot] = ts;
    const base = slot * MAX_PLAYERS;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.histAlive[base + i] = this.world.pConnected[i] && this.world.pAlive[i] ? 1 : 0;
      this.histPosX[base + i] = this.world.pPosX[i];
      this.histPosY[base + i] = this.world.pPosY[i];
      this.histPosZ[base + i] = this.world.pPosZ[i];
    }
  }

  /**
   * Rewinds other live players' positions to (now - clamp(rewindMs, 0, 250)) using the
   * preallocated pose history ring buffer (interpolated between bracketing ticks), runs `fn`,
   * and restores exact current positions in `finally`. Zero allocations.
   */
  public withLagCompensatedTargets<T>(attackerSlot: number, rewindMs: number, fn: () => T): T {
    if (this.lagCompActive || this.histCount === 0 || !Number.isFinite(rewindMs) || rewindMs <= 0) {
      return fn();
    }
    const clampedRewind = Math.max(0, Math.min(MAX_LAG_COMP_MS, rewindMs));
    const latestSlot = (this.histHead - 1 + POSE_HISTORY_LEN) % POSE_HISTORY_LEN;
    const latestMs = this.histTimeMs[latestSlot];
    const nowMs = Math.max(Date.now(), latestMs);
    const targetMs = nowMs - clampedRewind;

    let idxA = -1;
    let idxB = -1;
    let tA = -1e18;
    let tB = 1e18;
    let oldestIdx = latestSlot;
    let oldestMs = latestMs;

    for (let k = 0; k < this.histCount; k++) {
      const s = (this.histHead - 1 - k + POSE_HISTORY_LEN) % POSE_HISTORY_LEN;
      const t = this.histTimeMs[s];
      if (t < oldestMs) {
        oldestMs = t;
        oldestIdx = s;
      }
      if (t <= targetMs && t > tA) {
        tA = t;
        idxA = s;
      }
      if (t > targetMs && t < tB) {
        tB = t;
        idxB = s;
      }
    }

    let alpha = 0;
    if (idxA < 0) {
      idxA = oldestIdx;
      idxB = oldestIdx;
    } else if (idxB < 0 || idxA === idxB) {
      idxB = idxA;
    } else {
      alpha = Math.max(0, Math.min(1, (targetMs - tA) / Math.max(1e-6, tB - tA)));
    }

    const baseA = idxA * MAX_PLAYERS;
    const baseB = idxB * MAX_PLAYERS;
    this.lagCompActive = true;
    this.lagSavedMask.fill(0);

    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (i === attackerSlot || !this.world.pConnected[i] || !this.world.pAlive[i]) continue;
      if (!this.histAlive[baseA + i]) continue;
      this.lagSavedX[i] = this.world.pPosX[i];
      this.lagSavedY[i] = this.world.pPosY[i];
      this.lagSavedZ[i] = this.world.pPosZ[i];
      this.lagSavedMask[i] = 1;
      if (alpha > 0 && this.histAlive[baseB + i]) {
        this.world.pPosX[i] = this.histPosX[baseA + i] + (this.histPosX[baseB + i] - this.histPosX[baseA + i]) * alpha;
        this.world.pPosY[i] = this.histPosY[baseA + i] + (this.histPosY[baseB + i] - this.histPosY[baseA + i]) * alpha;
        this.world.pPosZ[i] = this.histPosZ[baseA + i] + (this.histPosZ[baseB + i] - this.histPosZ[baseA + i]) * alpha;
      } else {
        this.world.pPosX[i] = this.histPosX[baseA + i];
        this.world.pPosY[i] = this.histPosY[baseA + i];
        this.world.pPosZ[i] = this.histPosZ[baseA + i];
      }
      this.lagRewoundX[i] = this.world.pPosX[i];
      this.lagRewoundY[i] = this.world.pPosY[i];
      this.lagRewoundZ[i] = this.world.pPosZ[i];
    }

    try {
      return fn();
    } finally {
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (!this.lagSavedMask[i]) continue;
        // Only restore if the callback did not explicitly teleport/reposition this player
        if (
          this.world.pPosX[i] === this.lagRewoundX[i] &&
          this.world.pPosY[i] === this.lagRewoundY[i] &&
          this.world.pPosZ[i] === this.lagRewoundZ[i]
        ) {
          this.world.pPosX[i] = this.lagSavedX[i];
          this.world.pPosY[i] = this.lagSavedY[i];
          this.world.pPosZ[i] = this.lagSavedZ[i];
        }
        this.lagSavedMask[i] = 0;
      }
      this.lagCompActive = false;
    }
  }

  public dispose(): Promise<void> {
    if (this.disposed) return this.disposeFlushPromise ?? Promise.resolve();
    this.disposed = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const t of this.persistTimers) clearInterval(t);
    this.persistTimers.length = 0;
    // Send trailing leaderboard scores still waiting out their throttle window instead of dropping them.
    for (const w of this.leaderboardWrites.values()) {
      if (w.timer) {
        clearTimeout(w.timer);
        w.timer = undefined;
      }
      this.flushLeaderboardWrite(w);
    }
    this.leaderboardWrites.clear();
    // Runs its synchronous part (snapshots of the caches) before the maps are cleared below.
    const flushPromise = this.flushAllPersistence();
    this.disposeFlushPromise = flushPromise;
    this.rapierGen++;
    this.rapierBackend?.dispose();
    this.rapierBackend = null;
    this.players.clear();
    this.slotToClient.clear();
    this.disconnectedSlots.clear();
    this.playerData.clear();
    this.pendingTagOps.length = 0;
    this.latestTagState.clear();
    this.clearPoseHistory();
    return flushPromise;
  }
}
