// Shared full-stack domain types for Roadblocks Game Platform.
// Supports 60,000-brick compact packed serialization, Scratch-style visual block scripts,
// official accounts (Roadblocks, Klautthe, Jemni), and zero fake seeded data.

import type { AvatarConfig } from '../src/engine/avatar';
import type { GuiElement } from '../src/engine/gui';
import type { CustomAnimation } from '../src/engine/charLook';
import type { SoundPatch } from '../src/engine/audio/patch';
import type { DailyQuestState } from '../src/platform/quests';
import type { PlaceGenre, PlaceId } from '../src/platform/places';

export const MAX_STUDIO_BRICKS = 60_000;
export const MAX_GAMEPASSES_PER_PLACE = 10;
export const MIN_GAMEPASS_PRICE_BUX = 2;
export const MAX_GAMEPASS_PRICE_BUX = 1_000_000;

export interface SerializedBrick {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  colorIdx: number;
  mat: number;
  flags: number;
  alpha?: number;
  param?: number;
  moveAxis?: number;
  moveAmp?: number;
  moveFreq?: number;
  movePhase?: number;
  tag?: string;
  shape?: number; // 0 = box, 1 = wedge, 2 = cylinder, 3 = sphere, 4 = corner wedge
  rotY?: number;  // 0..3 (0/90/180/270 deg around Y)
  quat?: [number, number, number, number]; // v2 full quaternion [x, y, z, w]
  anchored?: boolean; // v2: default true; false => BF_DYNAMIC rigid body
  density?: number;
  friction?: number;
  restitution?: number;
  prompt?: string; // ProximityPrompt [E] label
  clickDist?: number; // ClickDetector max activation distance (studs)
}

export interface CustomToolDef {
  id: string;
  name: string;
  kind: 'melee' | 'projectile' | 'explosive' | 'beam' | 'utility';
  shape: 'sword' | 'blaster' | 'staff' | 'hammer' | 'wand' | 'launcher';
  colorIdx: number;
  accentColorIdx: number;
  damage: number;
  cooldown: number;
  speed: number;
  range: number;
  blastRadius: number;
  gravityScale: number;
  sfx: 'Slash' | 'Lunge' | 'Rocket' | 'Slingshot' | 'Chime' | 'Interact';
  giveByDefault?: boolean;
  scriptEvent?: string;
}

export interface JointDef {
  id?: string;
  type: 'weld' | 'hinge' | 'spring' | 'rope';
  brickA: number;
  brickB: number;
  anchorA?: [number, number, number];
  anchorB?: [number, number, number];
  axis?: [number, number, number];
  breakForce?: number;
  motorSpeed?: number;
  stiffness?: number;
  damping?: number;
  restLength?: number;
}

// Compact packed tuple format for fast storage & transmission of up to 12,000 bricks:
// Tuple: [x, y, z, sx, sy, sz, colorIdx, mat, flags, alpha, param, moveAxis, moveAmp, moveFreq, movePhase, tagIdx]
export type PackedBrickTuple = [
  number, number, number,
  number, number, number,
  number, number, number,
  number, number,
  number, number, number, number,
  number,
  number?, number?, number?
];

export interface PackedPlaceBricks {
  v: 1;
  tags: string[];
  prompts?: string[];
  rows: PackedBrickTuple[];
  phys?: Record<number, { a?: boolean; q?: [number, number, number, number]; d?: number; f?: number; r?: number; cd?: number }>;
}

export interface StudioCameraPose {
  eye: [number, number, number];
  target: [number, number, number];
}

// Scratch-style visual block script AST node
export interface BlockNode {
  id: string;
  op: string;
  fields: Record<string, string | number | boolean>;
  inputs?: Record<string, BlockNode | null>;
  body?: BlockNode[];
  elseBody?: BlockNode[];
}

export interface BlockScriptDoc {
  id: string;
  name: string;
  enabled: boolean;
  runContext?: 'server' | 'client'; // default 'server' (hidden from non-creator clients; runs only on authoritative server)
  targetTag?: string; // optional brick tag filter or empty for global
  stacks: BlockNode[][];
}

export interface CustomSfxNote {
  pitch: number;    // MIDI note 0..127
  start: number;    // seconds
  duration: number; // seconds
  velocity: number; // 0..1
  channel: number;  // 0..15 (9 = percussion)
  track: number;
}

export interface CustomSfxAsset {
  id: string;
  name: string;
  kind: 'wave' | 'midi';
  wave: number[];         // 64 samples in [-1, 1]
  pitchCurve: number[];   // 32 points in [-24, +24] semitones
  ampCurve: number[];     // 32 points in [0, 1]
  baseFreq: number;       // Hz
  duration: number;       // seconds
  noiseMix: number;       // 0..1
  filterHz: number;       // lowpass Hz
  volume: number;         // 0..1
  midiNotes?: CustomSfxNote[];
  midiBpm?: number;
  midiSpeed?: number;
  midiTrimStart?: number;
  midiTrimEnd?: number;
  midiMutedTracks?: number[];
  midiTimbre?: 'custom' | 'chiptune' | 'synth' | 'bell' | 'piano';
  patch?: SoundPatch;     // v2 layered sound (wave kind); absent on assets made before the SFX editor v2
}

export interface PublishedPlaceSummary {
  id: string;
  creatorId: string;
  creatorName: string;
  title: string;
  description: string;
  genre: 'Social' | 'Obby' | 'Fighting' | 'Destruction' | 'Survival';
  maxPlayers: number;
  tools: number[];
  brickCount: number;
  scriptCount: number;
  copyLocked?: boolean;
  persistentWorld?: boolean;
  thumbDataUrl: string;
  visits: number;
  likes: number;
  dislikes: number;
  favorites: number;
  createdAt: number;
  updatedAt: number;
}

export interface OfficialPlaceJson {
  format: 'roadblocks-place-v1';
  id: PlaceId;
  title: string;
  description: string;
  genre: PlaceGenre;
  maxPlayers: number;
  tools: number[];
  killPlaneY: number;
  copyLocked: false;
  packedBricks: PackedPlaceBricks;
  scripts: BlockScriptDoc[];
  customSfx: CustomSfxAsset[];
  customTools: CustomToolDef[];
  customGui: GuiElement[];
  customAnimations?: CustomAnimation[];
  joints: JointDef[];
  thumbCamera: StudioCameraPose;
  cameraPoses: [StudioCameraPose, StudioCameraPose, StudioCameraPose];
  corridor?: { sessionsPerRound: number };
}

export interface PublishedPlaceRecord {
  corridor?: { sessionsPerRound: number };
  id: string;
  creatorId: string;
  creatorName: string;
  title: string;
  description: string;
  genre: 'Social' | 'Obby' | 'Fighting' | 'Destruction' | 'Survival';
  maxPlayers: number;
  tools: number[];
  brickCount: number;
  packedBricks?: PackedPlaceBricks;
  bricks?: SerializedBrick[]; // legacy compatibility when small
  scripts?: BlockScriptDoc[];
  customSfx?: CustomSfxAsset[];
  customTools?: CustomToolDef[];
  customGui?: GuiElement[];
  customAnimations?: CustomAnimation[];
  joints?: JointDef[];
  killPlaneY?: number;
  copyLocked?: boolean; // default true: prevents other users from opening/copying in Studio or viewing server scripts
  persistentWorld?: boolean;
  thumbCamera: StudioCameraPose;
  thumbDataUrl: string;
  visits: number;
  likes: number;
  dislikes: number;
  favorites: number;
  createdAt: number;
  updatedAt: number;
}

export type DataStorePrimitive = number | string | boolean;
export type PlayerDataMap = Record<string, DataStorePrimitive>;

export interface LeaderboardEntry { userId: string; username: string; score: number; rank: number }

export interface PersistedTagEntry {
  active?: number;
  color?: [number, number, number];
  alpha?: number;
  solid?: number;
  pos?: [number, number, number];
  moveOffset?: [number, number, number];
  anchored?: number;
  kill?: number;
  mat?: number;
  scale?: [number, number, number];
  rot?: number;
  prompt?: string;
}

export interface PersistedEnvState { atmosphere?: string; gravity?: number; fluidLevel?: number }

export interface PersistedWorldState {
  version: number;
  globalVars: Record<string, DataStorePrimitive>;
  tagState: Record<string, PersistedTagEntry>;
  envState: PersistedEnvState;
}

export interface WorldStateDelta {
  version: number;
  globalVars?: Record<string, DataStorePrimitive>;
  tagState?: Record<string, PersistedTagEntry>;
  envState?: PersistedEnvState;
}

export interface DataStoreBackend {
  loadPlayerData(placeId: string, userId: string): Promise<PlayerDataMap>;
  savePlayerData(placeId: string, userId: string, data: PlayerDataMap): Promise<void>;
  setLeaderboardScore(placeId: string, boardKey: string, userId: string, username: string, score: number): Promise<void>;
  getLeaderboardTop(placeId: string, boardKey: string, limit?: number): Promise<LeaderboardEntry[]>;
  getLeaderboardRank(placeId: string, boardKey: string, userId: string): Promise<number>;
  loadWorldState(placeId: string): Promise<PersistedWorldState>;
  mergeWorldDelta(placeId: string, delta: WorldStateDelta): Promise<{ applied: boolean; currentVersion: number }>;
  resetWorldState(placeId: string): Promise<number>;
}

export interface PlaceGamepassRecord {
  id: string;
  placeId: string;
  creatorId: string;
  creatorName: string;
  name: string;
  description: string;
  priceBux: number;
  iconColorIdx: number;
  active: boolean;
  sales: number;
  createdAt: number;
  updatedAt: number;
}

export interface CustomCatalogItem {
  id: string;
  kind: 'tshirt';
  creatorId: string;
  creatorName: string;
  name: string;
  description: string;
  priceTix: number;
  pixels16: number[]; // 256 ints: 0 = transparent, 1..24 = BRICK_PALETTE[idx - 1]
  sales: number;
  createdAt: number;
}

export interface UserStats {
  totalWins: number;
  totalKos: number;
  roundsPlayed: number;
  obbyBestSec: number | null;
  visitsByPlace: Record<string, number>;
  recentlyPlayed: string[];
}

export interface SavedOutfitRecord {
  id: string;
  name: string;
  avatar: AvatarConfig;
  customTShirtId: string | null;
  createdAt: number;
}

export interface PrivateMessageRecord {
  id: string;
  fromUserId: string;
  fromUsername: string;
  toUserId: string;
  toUsername: string;
  subject: string;
  body: string;
  read: boolean;
  createdAt: number;
}

export interface GlobalLeaderboardsResponse {
  topWins: Array<{ username: string; value: number; avatar: AvatarConfig; customTShirtPixels?: number[] | null }>;
  topKos: Array<{ username: string; value: number; avatar: AvatarConfig; customTShirtPixels?: number[] | null }>;
  topObby: Array<{ username: string; value: number; label: string; avatar: AvatarConfig; customTShirtPixels?: number[] | null }>;
  topPlaces: Array<{ id: string; title: string; creatorName: string; visits: number; isOfficial: boolean }>;
}

export interface UserRecord {
  id: string;
  username: string;
  usernameLower: string;
  isOfficial?: boolean;
  passwordHash: string;
  salt: string;
  createdAt: number;
  lastLoginDate: string; // YYYY-MM-DD UTC
  loginStreak?: number;
  dailyQuests?: DailyQuestState;
  savedOutfits?: SavedOutfitRecord[];
  tix: number;
  roadbux: number;
  bio: string;
  statusBlurb: string;
  avatar: AvatarConfig;
  customTShirtId: string | null;
  ownedHats: number[];
  ownedFaces: number[];
  ownedTShirts: number[];
  ownedCustomTShirts: string[];
  ownedGamepasses?: string[];
  badges: Record<string, boolean>;
  favorites: string[];
  votes: Record<string, 'up' | 'down'>;
  stats: UserStats;
}

export interface UserPublicSummary {
  id: string;
  username: string;
  isOfficial?: boolean;
  createdAt: number;
  bio: string;
  statusBlurb: string;
  avatar: AvatarConfig;
  customTShirtId: string | null;
  customTShirtPixels?: number[] | null;
  badges: Record<string, boolean>;
  stats: UserStats;
  presence: {
    status: 'offline' | 'online' | 'playing';
    placeId?: string;
    placeTitle?: string;
    roomId?: string;
  };
}

export interface FriendshipRecord {
  id: string;
  fromUserId: string;
  toUserId: string;
  status: 'pending' | 'accepted';
  createdAt: number;
}

export interface FeedPostRecord {
  id: string;
  userId: string;
  username: string;
  avatar: AvatarConfig;
  text: string;
  createdAt: number;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  type: 'friend_request' | 'friend_accept' | 'sale' | 'badge' | 'stipend' | 'message' | 'quest' | 'trade';
  text: string;
  read: boolean;
  createdAt: number;
  actorUsername?: string;
  linkHash?: string;
}

export type LimitedStatus = 'scheduled' | 'limited' | 'limited-u';

export interface LimitedItemMeta {
  itemKey: string;
  status: LimitedStatus;
  scheduledLimitedAt?: number;
  offSaleAt?: number;
  stock?: number;
  minted: number;
  recentSales: number[];
}

export interface LimitedInstanceRecord {
  id: string;
  itemKey: string;
  ownerId: string;
  serial: number | null;
  resalePriceBux: number | null;
  listedAt: number | null;
  acquiredAt: number;
}

export type TradeStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';

export interface TradeRecord {
  id: string;
  fromUserId: string;
  toUserId: string;
  offerInstanceIds: string[];
  offerBux: number;
  requestInstanceIds: string[];
  requestBux: number;
  status: TradeStatus;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export interface HighScoreRecord {
  name: string;
  scoreLabel: string;
  value: number;
  date: string;
}

export interface GuestbookRecord {
  id: string;
  author: string;
  avatar: AvatarConfig;
  text: string;
  ts: number;
}

export interface ItemCommentRecord {
  id: string;
  itemId: string;
  author: string;
  avatar: AvatarConfig;
  text: string;
  ts: number;
}

export interface LiveWsServerInfo {
  serverId: string;
  placeId: string;
  serverName: string;
  hostName: string;
  maxPlayers: number;
  isPrivate: boolean;
  players: Array<{ name: string; avatar: AvatarConfig; customTShirtPixels?: number[] | null; isBot?: boolean }>;
  state: string;
}

export interface DbStateSnapshot {
  users: Record<string, UserRecord>;
  sessions: Record<string, { token: string; userId: string; createdAt: number; expiresAt: number }>;
  places: Record<string, PublishedPlaceRecord>;
  customCatalog: Record<string, CustomCatalogItem>;
  friendships: FriendshipRecord[];
  feed: FeedPostRecord[];
  notifications: NotificationRecord[];
  highScores: Record<string, HighScoreRecord[]>;
  guestbook: Record<string, GuestbookRecord[]>;
  itemComments: Record<string, ItemCommentRecord[]>;
  officialCounters: Record<string, { visits: number; likes: number; dislikes: number; favorites: number }>;
  catalogSales: Record<string, number>;
  messages?: PrivateMessageRecord[];
  limitedMeta?: Record<string, LimitedItemMeta>;
  limitedInstances?: Record<string, LimitedInstanceRecord>;
  trades?: Record<string, TradeRecord>;
  gamepasses?: Record<string, PlaceGamepassRecord>;
}

export function packBricks(bricks: readonly SerializedBrick[]): PackedPlaceBricks {
  const tagMap = new Map<string, number>();
  const tags: string[] = [];
  const promptMap = new Map<string, number>();
  const prompts: string[] = [];
  const rows: PackedBrickTuple[] = new Array(bricks.length);
  const phys: Record<number, { a?: boolean; q?: [number, number, number, number]; d?: number; f?: number; r?: number; cd?: number }> = {};
  let hasPhys = false;
  for (let i = 0; i < bricks.length; i++) {
    const b = bricks[i];
    let tagIdx = -1;
    if (b.tag && b.tag.trim()) {
      const clean = b.tag.trim().slice(0, 32);
      const existing = tagMap.get(clean);
      if (existing !== undefined) tagIdx = existing;
      else {
        tagIdx = tags.length;
        tags.push(clean);
        tagMap.set(clean, tagIdx);
      }
    }
    let promptIdx = -1;
    if (b.prompt && b.prompt.trim()) {
      const cleanP = b.prompt.trim().slice(0, 48);
      const existingP = promptMap.get(cleanP);
      if (existingP !== undefined) promptIdx = existingP;
      else {
        promptIdx = prompts.length;
        prompts.push(cleanP);
        promptMap.set(cleanP, promptIdx);
      }
    }
    const shape = (b.shape ?? 0) | 0;
    const rotY = ((b.rotY ?? 0) & 3);
    const flags = (b.flags | 0) | (b.anchored === false ? (1 << 15) : 0);
    const row: PackedBrickTuple = [
      +b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2),
      +b.sx.toFixed(2), +b.sy.toFixed(2), +b.sz.toFixed(2),
      b.colorIdx | 0, b.mat | 0, flags,
      b.alpha !== undefined ? +b.alpha.toFixed(2) : 1,
      (b.param ?? 0) | 0,
      (b.moveAxis ?? 0) | 0,
      b.moveAmp ? +b.moveAmp.toFixed(2) : 0,
      b.moveFreq ? +b.moveFreq.toFixed(2) : 0,
      b.movePhase ? +b.movePhase.toFixed(2) : 0,
      tagIdx,
    ];
    if (shape !== 0 || rotY !== 0 || promptIdx >= 0) {
      row.push(shape, rotY, promptIdx);
    }
    rows[i] = row;
    if (b.anchored === false || b.quat || b.density !== undefined || b.friction !== undefined || b.restitution !== undefined || b.clickDist !== undefined) {
      hasPhys = true;
      const entry: { a?: boolean; q?: [number, number, number, number]; d?: number; f?: number; r?: number; cd?: number } = {};
      if (b.anchored === false) entry.a = false;
      if (b.quat) entry.q = b.quat;
      if (b.density !== undefined) entry.d = b.density;
      if (b.friction !== undefined) entry.f = b.friction;
      if (b.restitution !== undefined) entry.r = b.restitution;
      if (b.clickDist !== undefined) entry.cd = b.clickDist;
      phys[i] = entry;
    }
  }
  const out: PackedPlaceBricks = prompts.length > 0 ? { v: 1, tags, prompts, rows } : { v: 1, tags, rows };
  if (hasPhys) out.phys = phys;
  return out;
}

export function unpackBricks(packed: PackedPlaceBricks | undefined, fallback?: SerializedBrick[]): SerializedBrick[] {
  if (!packed || !Array.isArray(packed.rows)) {
    return Array.isArray(fallback) ? fallback : [];
  }
  const tags = Array.isArray(packed.tags) ? packed.tags : [];
  const prompts = Array.isArray(packed.prompts) ? packed.prompts : [];
  const phys = packed.phys || {};
  const out: SerializedBrick[] = new Array(packed.rows.length);
  for (let i = 0; i < packed.rows.length; i++) {
    const r = packed.rows[i];
    const pIdx = r[18] ?? -1;
    const pm = phys[i];
    const flags = r[8];
    const anchored = pm?.a === false || ((flags & (1 << 15)) !== 0) ? false : undefined;
    out[i] = {
      x: r[0], y: r[1], z: r[2],
      sx: r[3], sy: r[4], sz: r[5],
      colorIdx: r[6], mat: r[7], flags,
      alpha: r[9], param: r[10],
      moveAxis: r[11] || undefined,
      moveAmp: r[12] || undefined,
      moveFreq: r[13] || undefined,
      movePhase: r[14] || undefined,
      tag: r[15] >= 0 && r[15] < tags.length ? tags[r[15]] : undefined,
      shape: r[16] || undefined,
      rotY: r[17] || undefined,
      prompt: pIdx >= 0 && pIdx < prompts.length ? prompts[pIdx] : undefined,
      anchored,
      quat: pm?.q,
      density: pm?.d,
      friction: pm?.f,
      restitution: pm?.r,
      clickDist: pm?.cd,
    };
  }
  return out;
}

/**
 * Strips bricks, scripts, joints, and customSfx so public catalog & profile endpoints
 * NEVER leak a creator's game assets or server logic.
 */
export function sanitizePlaceForPublicSummary(p: PublishedPlaceRecord): PublishedPlaceSummary {
  return {
    id: p.id,
    creatorId: p.creatorId,
    creatorName: p.creatorName,
    title: p.title,
    description: p.description,
    genre: p.genre,
    maxPlayers: p.maxPlayers,
    tools: p.tools,
    brickCount: p.brickCount ?? p.packedBricks?.rows?.length ?? p.bricks?.length ?? 0,
    scriptCount: p.scripts?.length ?? 0,
    copyLocked: p.copyLocked !== false,
    persistentWorld: Boolean(p.persistentWorld),
    thumbDataUrl: p.thumbDataUrl,
    visits: p.visits,
    likes: p.likes,
    dislikes: p.dislikes,
    favorites: p.favorites,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

/**
 * Protects creator IP on GET /api/places/:id:
 * - Creator or Official Admin receives the full place (server + client scripts, joints).
 * - Non-creators NEVER receive server-context scripts (only `runContext === 'client'`),
 *   and if `copyLocked !== false` (the default), joints are also omitted because physics
 *   joints run authoritatively on the server.
 */
export function sanitizePlaceForPlay(
  p: PublishedPlaceRecord,
  viewerUserId: string | null | undefined,
  isAdmin = false
): PublishedPlaceRecord {
  const isOwner = !!viewerUserId && viewerUserId === p.creatorId;
  const isCopyLocked = p.copyLocked !== false;
  if (isOwner || isAdmin || !isCopyLocked) {
    return { ...p, copyLocked: isCopyLocked, persistentWorld: Boolean(p.persistentWorld) };
  }
  return {
    ...p,
    copyLocked: true,
    persistentWorld: Boolean(p.persistentWorld),
    scripts: (p.scripts || []).filter((s) => s && s.runContext === 'client'),
    joints: [],
  };
}
