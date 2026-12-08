// Zero-allocation SoA physics, entity pools, combat, disasters, and round state machine.
// Every array is preallocated once at startup; tickWorld() performs zero heap allocations.

import { clamp, quatIntegrate } from './math';
import { BRICK_COLOR, BOT_NAMES } from './colors';
import { AVATAR_BYTES, BRICK_PALETTE, CLASSIC_AVATAR_PRESETS, packAvatarBytes, unpackAvatarBytes, getBrickRGB, SHIRT_MAX_PX, shirtRes, type AvatarConfig } from './avatar';
import type { CustomToolDef, PlaceTeamDef } from '../../server/types';
import type { CharLook, CustomAnimation } from './charLook';

const EMPTY_IDS: readonly number[] = Object.freeze([]) as readonly number[];
const SINGLE_BRICK_LIST = new Int32Array(1);
function clampFinite(v: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

export const MAX_BRICKS = 65_535;
export const MAX_SPAWNS = 64;
export const MAX_CHECKPOINTS = 64;
export const MAX_DEBRIS = 512;
export const MAX_PROJECTILES = 128;
export const MAX_PARTICLES = 1024;
export const MAX_PLAYERS = 8;

// Game Modes
export const MODE_HUB = 0;
export const MODE_OBBY = 1;
export const MODE_SFOTH = 2;
export const MODE_DOOMSPIRE = 3;
export const MODE_DISASTER = 4;
export const MODE_SPLEEF = 5;

export const MODE_NAMES: readonly string[] = [
  'Crossroads',
  'Mega Fun Obby',
  'Sword Fights on the Heights',
  'Doomspire Brickbattle',
  'Natural Disaster Island',
  'Spleef Arena',
];

export const MODE_SHORT_NAMES: readonly string[] = [
  'Hub',
  'Obby Race',
  'SFOTH',
  'Doomspire',
  'Disaster Island',
  'Spleef',
];

// Material types rendered by WGSL/GLSL shaders
export const MAT_STUDDED = 0;
export const MAT_SMOOTH = 1;
export const MAT_NEON = 2;
export const MAT_HEAD = 3;
export const MAT_TRUSS = 4;
export const MAT_SPAWN = 5;
export const MAT_TSHIRT = 6;
// Classic surface textures (visual only, top/bottom faces)
export const MAT_INLET = 7;
export const MAT_WELD = 8;
export const MAT_GLUE = 9;
export const MAT_UNIVERSAL = 10;
export const MAT_WATER = 11;
export const MAT_CONTACT_SHADOW = 12;
export const MAT_MAX = 11;

export const SPAWN_PROTECT_DURATION = 3.0;
export const EMOTE_NONE = 0;
export const EMOTE_DANCE = 1;
export const EMOTE_WAVE = 2;

// Brick flags (bitmask)
export const BF_SOLID = 1 << 0;
export const BF_KILL = 1 << 1;
export const BF_BOUNCE = 1 << 2;
export const BF_TRUSS = 1 << 3;
export const BF_DESTRUCTIBLE = 1 << 4;
export const BF_MOVING = 1 << 5;
export const BF_VANISHING = 1 << 6;
export const BF_SPLEEF = 1 << 7;
export const BF_PORTAL = 1 << 8;
export const BF_CHECKPOINT = 1 << 9;
export const BF_FINISH = 1 << 10;
export const BF_TEAM_SPAWN = 1 << 11;
export const BF_BURNING = 1 << 12;
export const BF_FOLIAGE = 1 << 13;
export const BF_INTERACT = 1 << 14;
export const BF_DYNAMIC = 1 << 15; // Unanchored rigid body simulated by Rapier3D
export const BF_WATER = 1 << 16;   // Buoyancy / fluid volume
export const BF_SEAT = 1 << 17;    // Driveable VehicleSeat
export const BF_CLICKABLE = 1 << 18; // ClickDetector interactive brick
export const BF_NPC_SPAWN = 1 << 19; // NPC Spawner marker (not built in play; spawns a humanoid)
export const BF_START_HIDDEN = 1 << 20; // Brick loads inactive (bActive = 0) until activated by script

// Humanoid NPC pool (separate from the 8 player slots)
export const MAX_NPCS = 32;
export const NPC_IDLE = 0;
export const NPC_PATROL = 1;
export const NPC_ENEMY = 2;
const NPC_RESPAWN_SEC = 5;
const NPC_PATROL_RADIUS = 14;
const NPC_AGGRO_RANGE = 60;
const NPC_ATTACK_RANGE = 3.4;

export interface NpcConfig { mode: number; hp: number; damage: number; speed: number; }

/** NPC Spawner config packed in a brick's Int16 param: mode bits 0-1, hp 2-6 (25 steps), damage 7-11 (5 steps), speed 12-14 (2 steps from 4). */
export function encodeNpcParam(mode: number, hp: number, damage: number, speed: number): number {
  const m = clamp(Math.round(mode), 0, 2);
  const h = clamp(Math.round(hp / 25) - 1, 0, 31);
  const d = clamp(Math.round(damage / 5), 0, 31);
  const sp = clamp(Math.round((speed - 4) / 2), 0, 7);
  return m | (h << 2) | (d << 7) | (sp << 12);
}

export function decodeNpcParam(param: number): NpcConfig {
  const p = param & 0x7fff;
  return {
    mode: Math.min(2, p & 3),
    hp: (((p >> 2) & 31) + 1) * 25,
    damage: ((p >> 7) & 31) * 5,
    speed: 4 + ((p >> 12) & 7) * 2,
  };
}

export const NPC_DEFAULT_PARAM = encodeNpcParam(NPC_ENEMY, 100, 15, 12);

// Atomic tag-level script replication opcodes (used by BlockScriptRuntime & netcode)
export const TAG_OP_ACTIVE = 1;
export const TAG_OP_COLOR = 2;
export const TAG_OP_ALPHA = 3;
export const TAG_OP_SOLID = 4;
export const TAG_OP_MOVE = 5;
export const TAG_OP_POS = 6;
export const TAG_OP_ANCHORED = 7;
export const TAG_OP_KILL = 8;
export const TAG_OP_MAT = 9;
export const TAG_OP_SCALE = 10;
export const TAG_OP_ROTATE = 11;

// Brick geometric shapes
export const SHAPE_BOX = 0;
export const SHAPE_WEDGE = 1;
export const SHAPE_CYLINDER = 2;
export const SHAPE_SPHERE = 3;
export const SHAPE_CORNER_WEDGE = 4;

export type JointType = 'weld' | 'hinge' | 'spring' | 'rope' | 'motor';

export interface JointRecord {
  id: string;
  type: JointType;
  brickA: number;
  brickB: number;
  anchorA?: [number, number, number];
  anchorB?: [number, number, number];
  axis?: [number, number, number];
  breakForce?: number;
  motorSpeed?: number;
  motorMaxTorque?: number;
  driveRole?: 'none' | 'drive' | 'steer' | 'drive_steer';
  invertDrive?: boolean;
  maxSteerAngle?: number;
  stiffness?: number;
  damping?: number;
  restLength?: number;
  broken?: boolean;
}

export interface RaycastHit {
  brickIdx: number;
  dist: number;
  hx: number;
  hy: number;
  hz: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface PhysicsBackendLike {
  isReady(): boolean;
  syncWorld(world: WorldState): void;
  step(world: WorldState, dt: number, cb?: SimCallbacks, isClient?: boolean): void;
  setBrickAnchored(world: WorldState, idx: number, anchored: boolean): void;
  setBrickTransform?(idx: number, x: number, y: number, z: number): void;
  updateBrickTransform?(world: WorldState, idx: number): void;
  updateBrickSize?(world: WorldState, idx: number): void;
  setBrickActive?(idx: number, active: boolean): void;
  setBrickKinematic?(idx: number, isKinematic: boolean): void;
  setBrickSolid?(idx: number, solid: boolean): void;
  addBrickToBackend?(world: WorldState, idx: number): void;
  addJointToBackend?(world: WorldState, rec: JointRecord): void;
  applyImpulse(brickIdx: number, ix: number, iy: number, iz: number): void;
  applyTorqueImpulse?(brickIdx: number, tx: number, ty: number, tz: number): void;
  ensureSynced?(world: WorldState): void;
  breakJointsForBrick(world: WorldState, brickIdx: number): number;
  applyExplosion(world: WorldState, ex: number, ey: number, ez: number, radius: number, force: number, cb?: SimCallbacks): number;
  spawnPlayerRagdoll?(world: WorldState, slot: number): boolean;
  dispose(): void;
}

// Projectile types
export const PROJ_ROCKET = 1;
export const PROJ_PELLET = 2;
export const PROJ_BOMB = 3;
export const PROJ_SNOWBALL = 4;
export const PROJ_METEOR = 5;
export const PROJ_LAVA = 6;

// Disasters (10 total)
export const DISASTER_NONE = 0;
export const DISASTER_METEOR = 1;
export const DISASTER_ACID = 2;
export const DISASTER_TORNADO = 3;
export const DISASTER_EARTHQUAKE = 4;
export const DISASTER_TSUNAMI = 5;
export const DISASTER_BLIZZARD = 6;
export const DISASTER_VOLCANO = 7;
export const DISASTER_LIGHTNING = 8;
export const DISASTER_SANDSTORM = 9;
export const DISASTER_INFERNO = 10;
export const DISASTER_COUNT = 10;

export interface DisasterMeta {
  id: number;
  name: string;
  warning: string;
  tip: string;
  accentColor: string;
}

export const DISASTER_META: readonly DisasterMeta[] = [
  { id: DISASTER_NONE, name: 'Calm Skies', warning: 'Clear skies ahead.', tip: 'Explore the map and find high ground or shelter.', accentColor: '#38bdf8' },
  { id: DISASTER_METEOR, name: 'Meteor Shower', warning: 'Flaming meteors are raining from the sky!', tip: 'Keep moving or take cover inside sturdy structures.', accentColor: '#f97316' },
  { id: DISASTER_ACID, name: 'Rising Acid Flood', warning: 'Toxic acid is flooding the island!', tip: 'Climb to the highest ground or tower roof immediately.', accentColor: '#84cc16' },
  { id: DISASTER_TORNADO, name: 'Tornado Vortex', warning: 'A massive tornado has touched down!', tip: 'Run away from the funnel and stay clear of flying debris.', accentColor: '#94a3b8' },
  { id: DISASTER_EARTHQUAKE, name: 'Earthquake', warning: 'Violent tremors are tearing buildings apart!', tip: 'Stay in open ground away from collapsing walls.', accentColor: '#d97706' },
  { id: DISASTER_TSUNAMI, name: 'Tsunami Wave', warning: 'A towering tsunami wave is surging across the island!', tip: 'Climb above 12 studs high before the wave hits!', accentColor: '#0284c7' },
  { id: DISASTER_BLIZZARD, name: 'Blizzard', warning: 'A freezing blizzard is sweeping the area!', tip: 'Get under a solid building roof — trees will not protect you!', accentColor: '#7dd3fc' },
  { id: DISASTER_VOLCANO, name: 'Volcanic Eruption', warning: 'An offshore volcano is erupting with lava bombs!', tip: 'Watch the sky and take cover on the far side of the map.', accentColor: '#ef4444' },
  { id: DISASTER_LIGHTNING, name: 'Thunderstorm', warning: 'Severe lightning is striking the island!', tip: 'Dodge glowing yellow target rings and avoid exposed peaks.', accentColor: '#facc15' },
  { id: DISASTER_SANDSTORM, name: 'Sandstorm', warning: 'Ferocious desert gusts are blasting across the arena!', tip: 'Brace behind solid walls to block the wind.', accentColor: '#eab308' },
  { id: DISASTER_INFERNO, name: 'Inferno', warning: 'Wildfire is spreading rapidly through structures!', tip: 'Stay away from glowing burning bricks before they collapse.', accentColor: '#dc2626' },
];

export const DISASTER_NAMES: readonly string[] = DISASTER_META.map((d) => d.name);

// Disaster Sub-Phases
export const DISASTER_PHASE_INTERMISSION = 0;
export const DISASTER_PHASE_GRACE = 1;
export const DISASTER_PHASE_ACTIVE = 2;
export const DISASTER_PHASE_RECAP = 3;

// Random Round Events
export const EVENT_NONE = 0;
export const EVENT_DOUBLE_DISASTER = 1;
export const EVENT_LOW_GRAVITY = 2;
export const EVENT_TURBO_SPEED = 3;
export const EVENT_SUPER_DISASTER = 4;
export const EVENT_BLITZ = 5;
export const DISASTER_EVENT_COUNT = 5;

export interface DisasterEventMeta {
  id: number;
  name: string;
  desc: string;
  accentColor: string;
}

export const DISASTER_EVENT_META: readonly DisasterEventMeta[] = [
  { id: EVENT_NONE, name: 'Standard Round', desc: 'Classic survival rules.', accentColor: '#64748b' },
  { id: EVENT_DOUBLE_DISASTER, name: 'Double Disaster', desc: 'Two disasters strike at the same time!', accentColor: '#dc2626' },
  { id: EVENT_LOW_GRAVITY, name: 'Low Gravity', desc: 'Half gravity — huge moon jumps and wild knockback!', accentColor: '#a855f7' },
  { id: EVENT_TURBO_SPEED, name: 'Turbo Speed', desc: 'Everyone moves and jumps faster!', accentColor: '#06b6d4' },
  { id: EVENT_SUPER_DISASTER, name: 'Super Disaster', desc: 'Disaster intensity cranked up to 145%!', accentColor: '#ea580c' },
  { id: EVENT_BLITZ, name: 'Blitz Round', desc: 'Fast 35-second intense survival sprint!', accentColor: '#eab308' },
];

export function areDisastersCompatible(a: number, b: number): boolean {
  if (a === b || a <= DISASTER_NONE || b <= DISASTER_NONE) return false;
  const pair = (x: number, y: number) => (a === x && b === y) || (a === y && b === x);
  if (pair(DISASTER_ACID, DISASTER_TSUNAMI)) return false;
  if (pair(DISASTER_ACID, DISASTER_BLIZZARD)) return false;
  if (pair(DISASTER_TSUNAMI, DISASTER_BLIZZARD)) return false;
  return true;
}

// Player input button bitmask
export const BTN_JUMP = 1 << 0;
export const BTN_USE = 1 << 1;
export const BTN_LUNGE = 1 << 2;
export const BTN_RESET = 1 << 3;
export const BTN_SHIFTLOCK = 1 << 4;
export const BTN_INTERACT = 1 << 5;
export const BTN_AIM = 1 << 6;

// Sound / VFX callback events emitted without allocating event objects
export const SFX_JUMP = 1;
export const SFX_BOUNCE = 2;
export const SFX_SLASH = 3;
export const SFX_LUNGE = 4;
export const SFX_ROCKET = 5;
export const SFX_SLINGSHOT = 6;
export const SFX_EXPLOSION = 7;
export const SFX_CLATTER = 8;
export const SFX_OOF = 9;
export const SFX_CHIME = 10;
export const SFX_CHECKPOINT = 11;
export const SFX_TILE_DROP = 12;
export const SFX_INTERACT = 13;
export const SFX_FALL_THUD = 14;

export interface ToolDef {
  id: number;
  name: string;
  key: number;
  role: string;
}

export const TOOL_NONE = 0;
export const TOOL_SWORD = 1;
export const TOOL_ROCKET = 2;
export const TOOL_SLINGSHOT = 3;
export const TOOL_BOMB = 4;
export const TOOL_SNOWBALL = 5;
export const TOOL_CUSTOM_BASE = 100;

export const MODE_TOOLS: readonly (readonly ToolDef[])[] = [
  // Hub
  [
    { id: TOOL_SWORD, name: 'Linked Sword', key: 1, role: 'Slash / Dbl-Click Lunge' },
    { id: TOOL_ROCKET, name: 'Rocket Launcher', key: 2, role: 'Blast Brick Debris' },
    { id: TOOL_SLINGSHOT, name: 'Slingshot', key: 3, role: 'Rapid Pellet Shot' },
  ],
  // Obby Race
  [
    { id: TOOL_SWORD, name: 'Linked Sword', key: 1, role: 'Speed Lunge' },
  ],
  // SFOTH
  [
    { id: TOOL_SWORD, name: 'Linked Sword', key: 1, role: 'Slash / Dbl-Click Lunge' },
  ],
  // Doomspire
  [
    { id: TOOL_ROCKET, name: 'Rocket Launcher', key: 1, role: 'Demolish Towers' },
    { id: TOOL_SLINGSHOT, name: 'Slingshot', key: 2, role: 'Fast Pellets' },
    { id: TOOL_BOMB, name: 'Timebomb', key: 3, role: 'Heavy Blast' },
  ],
  // Disaster Island
  [
    { id: TOOL_SWORD, name: 'Linked Sword', key: 1, role: 'Parkour Lunge' },
  ],
  // Spleef
  [
    { id: TOOL_SNOWBALL, name: 'Snowball Blaster', key: 1, role: 'Break Tiles' },
  ],
];

// Player AABB dimensions (classic R6 is ~2x5x1 studs; collision box 1.5 wide x 4.8 tall)
export const PLAYER_HALF_W = 0.72;
export const PLAYER_HEIGHT = 4.8;
export const GRAVITY = 56.0;
export const MOVE_SPEED = 16.5;
export const JUMP_VEL = 25.5;
export const BOUNCE_VEL = 44.0;
export const VOID_Y = -28.0;

export interface SimCallbacks {
  onSfx?: (sfxId: number, x: number, y: number, z: number, sourceSlot?: number) => void;
  onAnnouncement?: (text: string) => void;
  onRoundEnd?: (winnerName: string, mode: number) => void;
  onPortalEnter?: (targetMode: number, playerId: number) => void;
  onKillFeed?: (victimIdx: number, attackerIdx: number) => void;
  onBrickTouch?: (playerSlot: number, brickIdx: number) => void;
  onBrickInteract?: (playerSlot: number, brickIdx: number) => void;
  onBrickClick?: (playerSlot: number, brickIdx: number) => void;
  onBrickImpact?: (brickIdx: number, speed: number, x: number, y: number, z: number, mat: number) => void;
  onBrickDestroyed?: (brickIdx: number, attackerSlot: number) => void;
  onPlayerSpawn?: (playerSlot: number) => void;
  onPlayerDied?: (playerSlot: number, attackerSlot: number) => void;
  onPlayerKo?: (killerSlot: number, victimSlot: number) => void;
  onPlayerToolUse?: (playerSlot: number, toolId: number) => void;
  onCustomToolUse?: (playerSlot: number, toolName: string, scriptEvent?: string) => void;
  onDisasterStart?: (primary: number, secondary: number, event: number, mapId: number) => void;
  onDisasterPhaseChange?: (phase: number, mapId: number) => void;
  onLocalProjectilePred?: (
    type: number,
    owner: number,
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number
  ) => void;
}

const GRID_CELL = 8.0;
const GRID_INV_CELL = 1.0 / GRID_CELL;
const GRID_BUCKETS = 16384;
const GRID_MASK = GRID_BUCKETS - 1;
const GRID_INIT_NODES = 262144;
const GRID_HARD_MAX_NODES = 2097152;

// Two-level spatial grid: Level 1 handles large bricks (cell = 32 studs) before dynamic fallback
const GRID_CELL_LARGE = 32.0;
const GRID_INV_CELL_LARGE = 1.0 / GRID_CELL_LARGE;
const GRID_LARGE_BUCKETS = 4096;
const GRID_LARGE_MASK = GRID_LARGE_BUCKETS - 1;
const GRID_LARGE_INIT_NODES = 98304;
const GRID_LARGE_HARD_MAX_NODES = 1048576;

const STATIC_EXCL_FLAGS = BF_DYNAMIC | BF_MOVING | BF_VANISHING | BF_SPLEEF | BF_BURNING;

const CUSTOM_SFX_MAP: Record<string, number> = {
  Slash: SFX_SLASH, Lunge: SFX_LUNGE, Rocket: SFX_ROCKET,
  Slingshot: SFX_SLINGSHOT, Chime: SFX_CHIME, Interact: SFX_INTERACT,
};

const GRID_INTERACT_MASK =
  BF_SOLID | BF_KILL | BF_BOUNCE | BF_TRUSS | BF_PORTAL | BF_CHECKPOINT |
  BF_FINISH | BF_INTERACT | BF_SPLEEF | BF_VANISHING | BF_DESTRUCTIBLE | BF_MOVING |
  BF_DYNAMIC | BF_WATER | BF_SEAT | BF_CLICKABLE;

export class WorldState {
  public mode = MODE_HUB;
  public simTime = 0;
  public tick = 0;
  public roundTimer = 20;
  public roundPhase: 'intermission' | 'active' | 'ended' = 'intermission';
  public nextMode = MODE_OBBY;
  public winnerSlot = -1;
  public winnerText = '';
  public disasterType = DISASTER_NONE;
  public disasterType2 = DISASTER_NONE;
  public disasterMapId = 0;
  public disasterEvent = EVENT_NONE;
  public disasterPhase = DISASTER_PHASE_INTERMISSION;
  public pvpDisabled = false;
  public teamDamageDisabled = false;
  public disasterModeEnabled = false;
  public disasterGraceTimer = 0;
  public roundId = 0;
  public disasterTimer = 0;
  public meteorTimer = 0;
  public tornadoBrickTimer = 0;
  public quakeTimer = 0;
  public tsunamiTimer = 0;
  public tsunamiX = -90;
  public tsunamiDir = 1;
  public tsunamiActive = 0;
  public blizzardTimer = 0;
  public volcanoTimer = 0;
  public lightningTimer = 0;
  public lightningX = 0;
  public lightningY = 0;
  public lightningZ = 0;
  public lightningWarnTimer = 0;
  public lightningStrikeFlash = 0;
  public windAngle = 0;
  public windGustTimer = 0;
  public sandstormBrickTimer = 0;
  public fireSpreadTimer = 0;
  public fireIgnited = 0;
  public acidLevel = -18;
  public tornadoX = 0;
  public tornadoZ = 0;
  public quakeIntensity = 0;
  public bChangedCursor = 0;
  public bDynCursor = 0;
  public cameraTrauma = 0;
  public hitstopTimer = 0;
  public roundCycleIndex = 0;
  public botCount = 5;
  public standalonePlace = true;
  public customTools: number[] | null = null;
  public customToolDefs: CustomToolDef[] = [];
  public gravity = GRAVITY;
  public killPlaneY = VOID_Y;
  public hazardFluidActive = false;
  public customHudLabel = '';
  public customHudValue = '';
  public atmospherePreset = '';
  public skyboxPreset: string = 'classic';
  public clickableBrickCount = 0;
  public fallDamageEnabled = false;
  public debrisDamageEnabled = false;

  // Bricks SoA (static/kinematic/destructible world blocks)
  public brickCount = 0;
  public renderStaticVersion = 0;

  public markRenderStaticDirty(): void {
    this.renderStaticVersion = (this.renderStaticVersion + 1) | 0;
  }
  public bPosX = new Float32Array(MAX_BRICKS);
  public bPosY = new Float32Array(MAX_BRICKS);
  public bPosZ = new Float32Array(MAX_BRICKS);
  public bInitX = new Float32Array(MAX_BRICKS);
  public bInitY = new Float32Array(MAX_BRICKS);
  public bInitZ = new Float32Array(MAX_BRICKS);
  public bHalfX = new Float32Array(MAX_BRICKS);
  public bHalfY = new Float32Array(MAX_BRICKS);
  public bHalfZ = new Float32Array(MAX_BRICKS);
  public bVelX = new Float32Array(MAX_BRICKS);
  public bVelY = new Float32Array(MAX_BRICKS);
  public bVelZ = new Float32Array(MAX_BRICKS);
  public bColR = new Float32Array(MAX_BRICKS);
  public bColG = new Float32Array(MAX_BRICKS);
  public bColB = new Float32Array(MAX_BRICKS);
  public bAlpha = new Float32Array(MAX_BRICKS);
  public bMat = new Uint8Array(MAX_BRICKS);
  public bFlags = new Uint32Array(MAX_BRICKS);
  public bActive = new Uint8Array(MAX_BRICKS);
  public bParam = new Int16Array(MAX_BRICKS); // portal target, checkpoint id, team id (0..3)
  public bMoveAxis = new Uint8Array(MAX_BRICKS); // 0=none, 1=X, 2=Y, 3=Z
  public bMoveAmp = new Float32Array(MAX_BRICKS);
  public bMoveFreq = new Float32Array(MAX_BRICKS);
  public bMovePhase = new Float32Array(MAX_BRICKS);
  public bTimer = new Float32Array(MAX_BRICKS); // vanish / spleef countdown
  public bClickDist = new Float32Array(MAX_BRICKS); // ClickDetector max distance (studs)
  public bShape = new Uint8Array(MAX_BRICKS); // SHAPE_BOX=0, WEDGE=1, CYLINDER=2, SPHERE=3, CORNER_WEDGE=4
  public bRotY = new Uint8Array(MAX_BRICKS); // legacy 0..3 quarter-turns (kept in sync with bQuat)
  public bQuat = new Float32Array(MAX_BRICKS * 4); // Full 3D orientation quaternion (x,y,z,w)
  public bDensity = new Float32Array(MAX_BRICKS);
  public bFriction = new Float32Array(MAX_BRICKS);
  public bRestitution = new Float32Array(MAX_BRICKS);
  public bAwake = new Uint8Array(MAX_BRICKS);
  public readonly bSleepSync = new Uint8Array(MAX_BRICKS);
  public bSyncAllDynTicks = 0;
  public joints: JointRecord[] = [];
  public physicsBackend: PhysicsBackendLike | null = null;
  public physicsDirty = true;
  public bTagIdx = new Uint16Array(MAX_BRICKS);
  public bTags: string[] = [''];
  private bTagMap = new Map<string, number>();
  public bPromptIdx = new Uint16Array(MAX_BRICKS);
  public bPrompts: string[] = [''];
  private bPromptMap = new Map<string, number>();
  private tagToBricks = new Map<string, number[]>();

  // Scalable changed-brick delta tracking for netcode (zero allocations)
  public bChangedFlag = new Uint8Array(MAX_BRICKS);
  public bChangedList = new Uint16Array(MAX_BRICKS);
  public bChangedCount = 0;
  public readonly bDirtyFlag = new Uint8Array(MAX_BRICKS);
  public readonly bDirtyList = new Uint16Array(MAX_BRICKS);
  public bDirtyCount = 0;
  public bSyncAllBricksTicks = 0;

  // Compact dynamic-brick index list (Shared Contract with netcode O(D) snapshot encoding)
  public dynamicBrickList = new Uint16Array(MAX_BRICKS);
  public dynamicBrickCount = 0;
  public dynamicBrickFlag = new Uint8Array(MAX_BRICKS);
  private dynamicBrickPos = new Int32Array(MAX_BRICKS).fill(-1);

  // Two-level 3D Spatial Hash Grid broadphase (Level 0: 8 studs, Level 1: 32 studs, + dynamic fallback)
  private gridHead = new Int32Array(GRID_BUCKETS);
  private gridNext = new Int32Array(GRID_INIT_NODES);
  private gridBrick = new Uint16Array(GRID_INIT_NODES);
  private gridNodeCount = 0;
  private gridLargeHead = new Int32Array(GRID_LARGE_BUCKETS);
  private gridLargeNext = new Int32Array(GRID_LARGE_INIT_NODES);
  private gridLargeBrick = new Uint16Array(GRID_LARGE_INIT_NODES);
  private gridLargeNodeCount = 0;
  private largeBricks: number[] = [];
  private inLargeBricks = new Uint8Array(MAX_BRICKS);
  private largeBrickPos = new Int32Array(MAX_BRICKS).fill(-1);
  private brickGridTier = new Uint8Array(MAX_BRICKS); // 0=none, 1=small, 2=large, 3=dynamic list
  private staleGridNodes = 0;
  public gridBuilt = false;
  private queryStamp = new Uint32Array(MAX_BRICKS);
  private queryToken = 0;
  public queryOut = new Uint16Array(2048);
  public rayHitT = 0;

  public get largeBrickCount(): number {
    return this.largeBricks.length;
  }

  // Compact active brick lists (eliminates per-tick O(brickCount) scans)
  public movingBricks: number[] = [];
  public vanishingBricks: number[] = [];
  public spleefBricks: number[] = [];
  public finishBricks: number[] = [];
  private inMovingBricks = new Uint8Array(MAX_BRICKS);
  private inVanishingBricks = new Uint8Array(MAX_BRICKS);
  private inSpleefBricks = new Uint8Array(MAX_BRICKS);
  private inFinishBricks = new Uint8Array(MAX_BRICKS);

  // Compact burning bricks list for DISASTER_INFERNO (zero per-tick O(N) scans)
  public burningBricks = new Uint16Array(MAX_BRICKS);
  public burningBrickCount = 0;
  public inBurningBricks = new Uint8Array(MAX_BRICKS);

  // Dynamic rigid-body debris pool (ring buffer)
  public debrisCursor = 0;
  public debrisActiveCount = 0;
  public dActive = new Uint8Array(MAX_DEBRIS);
  public dSleeping = new Uint8Array(MAX_DEBRIS);
  public dRagdollMask = new Uint8Array(MAX_DEBRIS);
  public dOwnerSlot = new Int8Array(MAX_DEBRIS).fill(-1);
  public dSnapMisses = new Uint8Array(MAX_DEBRIS);
  public dPosX = new Float32Array(MAX_DEBRIS);
  public dPosY = new Float32Array(MAX_DEBRIS);
  public dPosZ = new Float32Array(MAX_DEBRIS);
  public dVelX = new Float32Array(MAX_DEBRIS);
  public dVelY = new Float32Array(MAX_DEBRIS);
  public dVelZ = new Float32Array(MAX_DEBRIS);
  public dQuat = new Float32Array(MAX_DEBRIS * 4);
  public dAngX = new Float32Array(MAX_DEBRIS);
  public dAngY = new Float32Array(MAX_DEBRIS);
  public dAngZ = new Float32Array(MAX_DEBRIS);
  public dHalfX = new Float32Array(MAX_DEBRIS);
  public dHalfY = new Float32Array(MAX_DEBRIS);
  public dHalfZ = new Float32Array(MAX_DEBRIS);
  public dColR = new Float32Array(MAX_DEBRIS);
  public dColG = new Float32Array(MAX_DEBRIS);
  public dColB = new Float32Array(MAX_DEBRIS);
  public dMat = new Uint8Array(MAX_DEBRIS);
  public dParam = new Uint8Array(MAX_DEBRIS);
  public dLife = new Float32Array(MAX_DEBRIS);

  // Projectiles pool
  public projCursor = 0;
  public prActive = new Uint8Array(MAX_PROJECTILES);
  public prType = new Uint8Array(MAX_PROJECTILES);
  public prOwner = new Int8Array(MAX_PROJECTILES);
  public prPosX = new Float32Array(MAX_PROJECTILES);
  public prPosY = new Float32Array(MAX_PROJECTILES);
  public prPosZ = new Float32Array(MAX_PROJECTILES);
  public prVelX = new Float32Array(MAX_PROJECTILES);
  public prVelY = new Float32Array(MAX_PROJECTILES);
  public prVelZ = new Float32Array(MAX_PROJECTILES);
  public prTimer = new Float32Array(MAX_PROJECTILES);
  public prDamage = new Float32Array(MAX_PROJECTILES);
  public prGravity = new Float32Array(MAX_PROJECTILES);
  public prBlastRadius = new Float32Array(MAX_PROJECTILES);
  public prColorIdx = new Uint8Array(MAX_PROJECTILES);

  // Particles ring buffer
  public partCursor = 0;
  public ptActive = new Uint8Array(MAX_PARTICLES);
  public ptPosX = new Float32Array(MAX_PARTICLES);
  public ptPosY = new Float32Array(MAX_PARTICLES);
  public ptPosZ = new Float32Array(MAX_PARTICLES);
  public ptVelX = new Float32Array(MAX_PARTICLES);
  public ptVelY = new Float32Array(MAX_PARTICLES);
  public ptVelZ = new Float32Array(MAX_PARTICLES);
  public ptColR = new Float32Array(MAX_PARTICLES);
  public ptColG = new Float32Array(MAX_PARTICLES);
  public ptColB = new Float32Array(MAX_PARTICLES);
  public ptSize = new Float32Array(MAX_PARTICLES);
  public ptLife = new Float32Array(MAX_PARTICLES);
  public ptMaxLife = new Float32Array(MAX_PARTICLES);
  public ptGravity = new Float32Array(MAX_PARTICLES);

  // Players SoA (slots 0..7)
  public pConnected = new Uint8Array(MAX_PLAYERS);
  public pIsBot = new Uint8Array(MAX_PLAYERS);
  public pAlive = new Uint8Array(MAX_PLAYERS);
  public pPosX = new Float32Array(MAX_PLAYERS);
  public pPosY = new Float32Array(MAX_PLAYERS);
  public pPosZ = new Float32Array(MAX_PLAYERS);
  public pVelX = new Float32Array(MAX_PLAYERS);
  public pVelY = new Float32Array(MAX_PLAYERS);
  public pVelZ = new Float32Array(MAX_PLAYERS);
  public pYaw = new Float32Array(MAX_PLAYERS);
  public pPitch = new Float32Array(MAX_PLAYERS);
  public pHp = new Float32Array(MAX_PLAYERS);
  public pMaxHp = new Float32Array(MAX_PLAYERS);
  public pGrounded = new Uint8Array(MAX_PLAYERS);
  public pClimbing = new Uint8Array(MAX_PLAYERS);
  public pSwimming = new Uint8Array(MAX_PLAYERS);
  public pWaterSurfaceY = new Float32Array(MAX_PLAYERS);
  pSwimLeapCd = new Float32Array(MAX_PLAYERS);
  public pCoyote = new Float32Array(MAX_PLAYERS);
  public pJumpBuf = new Float32Array(MAX_PLAYERS);
  public pRespawn = new Float32Array(MAX_PLAYERS);
  public pAnimPhase = new Float32Array(MAX_PLAYERS);
  public pSwingTimer = new Float32Array(MAX_PLAYERS);
  public pLungeTimer = new Float32Array(MAX_PLAYERS);
  public pCooldown = new Float32Array(MAX_PLAYERS);
  public pHitstopTimer = new Float32Array(MAX_PLAYERS);
  public pToolSlot = new Uint8Array(MAX_PLAYERS); // 0=none, 1..3=hotbar slot
  public pCheckpoint = new Int8Array(MAX_PLAYERS);
  public pTeam = new Int8Array(MAX_PLAYERS);
  public pKos = new Uint16Array(MAX_PLAYERS);
  public pRoundKos = new Uint16Array(MAX_PLAYERS);
  public pWins = new Uint16Array(MAX_PLAYERS);
  public pPreset = new Uint8Array(MAX_PLAYERS);
  public pAvatar = new Uint8Array(MAX_PLAYERS * AVATAR_BYTES);
  public pHasCustomTShirt = new Uint8Array(MAX_PLAYERS);
  public pCustomTShirt = new Uint8Array(MAX_PLAYERS * SHIRT_MAX_PX);
  public pShirtRes = new Uint8Array(MAX_PLAYERS).fill(16);
  public pHitFlash = new Float32Array(MAX_PLAYERS);
  public pSpawnProtect = new Float32Array(MAX_PLAYERS);
  public pEmote = new Uint8Array(MAX_PLAYERS);
  public pEmoteTimer = new Float32Array(MAX_PLAYERS);
  // Place-scripted character look (runtime only; null = the player's own avatar untouched)
  public pLook: (CharLook | null)[] = new Array(MAX_PLAYERS).fill(null);
  public pLookAnimStart = new Float32Array(MAX_PLAYERS);
  public customAnims: CustomAnimation[] = [];

  // Humanoid NPC pool (server-authoritative; clients receive snapshots)
  public npcCount = 0;
  public nActive = new Uint8Array(MAX_NPCS);
  public nMode = new Uint8Array(MAX_NPCS);
  public nColor = new Uint8Array(MAX_NPCS); // torso brick color index
  public nGrounded = new Uint8Array(MAX_NPCS);
  public nPosX = new Float32Array(MAX_NPCS);
  public nPosY = new Float32Array(MAX_NPCS);
  public nPosZ = new Float32Array(MAX_NPCS);
  public nVelX = new Float32Array(MAX_NPCS);
  public nVelY = new Float32Array(MAX_NPCS);
  public nVelZ = new Float32Array(MAX_NPCS);
  public nYaw = new Float32Array(MAX_NPCS);
  public nHp = new Float32Array(MAX_NPCS);
  public nMaxHp = new Float32Array(MAX_NPCS);
  public nDamage = new Float32Array(MAX_NPCS);
  public nSpeed = new Float32Array(MAX_NPCS);
  public nHomeX = new Float32Array(MAX_NPCS);
  public nHomeY = new Float32Array(MAX_NPCS);
  public nHomeZ = new Float32Array(MAX_NPCS);
  public nGoalX = new Float32Array(MAX_NPCS);
  public nGoalZ = new Float32Array(MAX_NPCS);
  public nRetarget = new Float32Array(MAX_NPCS);
  public nSwing = new Float32Array(MAX_NPCS);
  public nCooldown = new Float32Array(MAX_NPCS);
  public nRespawn = new Float32Array(MAX_NPCS);
  public nAnimPhase = new Float32Array(MAX_NPCS);
  public nHitFlash = new Float32Array(MAX_NPCS);
  public nSteerX = new Float32Array(MAX_NPCS);
  public nSteerZ = new Float32Array(MAX_NPCS);
  public nSteerTick = new Int32Array(MAX_NPCS).fill(-100);
  public nSteerMode = new Uint8Array(MAX_NPCS);
  public pSquashY = new Float32Array(MAX_PLAYERS);
  public pLastAttacker = new Int8Array(MAX_PLAYERS);
  public pLastHitTime = new Float32Array(MAX_PLAYERS);
  public pEliminated = new Uint8Array(MAX_PLAYERS); // for last-player-standing rounds
  public pStandingBrick = new Int32Array(MAX_PLAYERS).fill(-1); // brick index stood on last tick (-1 if airborne)
  public pSeatedBrick = new Int32Array(MAX_PLAYERS).fill(-1);
  public pClimbBrick = new Int32Array(MAX_PLAYERS).fill(-1);
  public pClimbNormX = new Float32Array(MAX_PLAYERS);
  public pClimbNormZ = new Float32Array(MAX_PLAYERS);
  public pSkipStep = new Uint8Array(MAX_PLAYERS);
  public pSeatCooldown = new Float32Array(MAX_PLAYERS);

  // Custom & classic teams (up to 16 teams)
  public teamDefs: PlaceTeamDef[] = [];
  public teamScores = new Int32Array(16);
  public pWalkSpeed = new Float32Array(MAX_PLAYERS);
  public pJumpPower = new Float32Array(MAX_PLAYERS);
  public pCustomScore = new Int32Array(MAX_PLAYERS);
  public pDebrisHitCooldown = new Float32Array(MAX_PLAYERS);

  // Per-player latest input state (filled by local controls, bots, or netcode)
  public inMoveX = new Float32Array(MAX_PLAYERS);
  public inMoveZ = new Float32Array(MAX_PLAYERS);
  public inYaw = new Float32Array(MAX_PLAYERS);
  public inPitch = new Float32Array(MAX_PLAYERS);
  public inButtons = new Uint8Array(MAX_PLAYERS);
  public inPrevButtons = new Uint8Array(MAX_PLAYERS);
  public inSeq = new Uint32Array(MAX_PLAYERS);

  // Names & overhead speech bubbles (allocated once per slot)
  public pNames: string[] = [];
  public pSpeech: string[] = [];
  public pSpeechTimer = new Float32Array(MAX_PLAYERS);

  // Lobby Spawns (Natural Disaster elevated waiting tower)
  public lobbySpawnCount = 0;
  public lobbySpawnX = new Float32Array(MAX_SPAWNS);
  public lobbySpawnY = new Float32Array(MAX_SPAWNS);
  public lobbySpawnZ = new Float32Array(MAX_SPAWNS);

  // Spawn points for current map (up to 64)
  public spawnCount = 0;
  public spawnX = new Float32Array(MAX_SPAWNS);
  public spawnY = new Float32Array(MAX_SPAWNS);
  public spawnZ = new Float32Array(MAX_SPAWNS);
  public spawnTeam = new Int8Array(MAX_SPAWNS);

  // Checkpoints for Obby / Studio Places (up to 64)
  public cpCount = 0;
  public cpX = new Float32Array(MAX_CHECKPOINTS);
  public cpY = new Float32Array(MAX_CHECKPOINTS);
  public cpZ = new Float32Array(MAX_CHECKPOINTS);

  // Doomspire team spawn intact flags (4 teams)
  public teamSpawnAlive = new Uint8Array(4);
  // Zero-allocation scratch buffers for generic structural-support collapse BFS
  private supportStamp = new Uint32Array(MAX_BRICKS);
  private supportToken = 0;
  private supportSeedStamp = new Uint32Array(MAX_BRICKS);
  private supportSeedToken = 0;
  private supportQueue = new Int32Array(512);
  private supportSeeds = new Int32Array(1024);
  private explodedUnanchored = new Int32Array(1024);
  private explosionQueryScratch = new Uint16Array(2048);

  // Deterministic PRNG state for zero-allocation randomness
  private rng = 0x12345678;

  constructor() {
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.pNames.push(BOT_NAMES[i] || `Player${i + 1}`);
      this.pSpeech.push('');
      this.pMaxHp[i] = 100;
      this.pHp[i] = 100;
      this.pSquashY[i] = 1;
      this.pPreset[i] = i % 8;
      packAvatarBytes(CLASSIC_AVATAR_PRESETS[i % CLASSIC_AVATAR_PRESETS.length].config, this.pAvatar, i * AVATAR_BYTES);
      this.pLastAttacker[i] = -1;
      this.pStandingBrick[i] = -1;
      this.pWalkSpeed[i] = MOVE_SPEED;
      this.pJumpPower[i] = JUMP_VEL;
      this.pCustomScore[i] = 0;
    }
    this.resetPools();
  }

  /** Sets a slot's scripted look; a new animSeq restarts its animation clock. */
  public setPlayerLook(slot: number, look: CharLook | null): void {
    if (slot < 0 || slot >= MAX_PLAYERS) return;
    const prev = this.pLook[slot];
    if (look && look.anim && (!prev || prev.animSeq !== look.animSeq || prev.anim !== look.anim)) this.pLookAnimStart[slot] = this.simTime;
    this.pLook[slot] = look;
  }

  public setPlayerAvatar(slot: number, cfg: AvatarConfig): void {
    if (slot < 0 || slot >= MAX_PLAYERS) return;
    packAvatarBytes(cfg, this.pAvatar, slot * AVATAR_BYTES);
  }

  public setPlayerCustomTShirt(slot: number, pixels: ArrayLike<number> | null): void {
    if (slot < 0 || slot >= MAX_PLAYERS) return;
    const res = pixels ? shirtRes(pixels.length) : 0;
    if (!pixels || !res) {
      this.pHasCustomTShirt[slot] = 0;
      return;
    }
    const base = slot * SHIRT_MAX_PX;
    let hasAny = 0;
    this.pShirtRes[slot] = res;
    for (let i = 0; i < res * res; i++) {
      const v = pixels[i] | 0;
      this.pCustomTShirt[base + i] = v;
      if (v > 0) hasAny = 1;
    }
    this.pHasCustomTShirt[slot] = hasAny;
  }

  /** View of the slot's shirt pixels at its native resolution (256 or 1024 entries). */
  public getPlayerCustomTShirt(slot: number): Uint8Array {
    const base = slot * SHIRT_MAX_PX;
    return this.pCustomTShirt.subarray(base, base + this.pShirtRes[slot] * this.pShirtRes[slot]);
  }

  public getPlayerAvatar(slot: number): AvatarConfig {
    const safe = Math.max(0, Math.min(MAX_PLAYERS - 1, slot));
    return unpackAvatarBytes(this.pAvatar, safe * AVATAR_BYTES);
  }

  public rand(): number {
    let x = this.rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x >>> 0;
    return (this.rng & 0x7fffffff) / 0x7fffffff;
  }

  public resetPools(): void {
    this.brickCount = 0;
    this.markRenderStaticDirty();
    this.npcCount = 0;
    this.nActive.fill(0);
    this.nSteerX.fill(0);
    this.nSteerZ.fill(0);
    this.nSteerTick.fill(-100);
    this.nSteerMode.fill(0);
    this.dynamicBrickCount = 0;
    this.dynamicBrickFlag.fill(0);
    this.dynamicBrickPos.fill(-1);
    this.burningBrickCount = 0;
    this.inBurningBricks.fill(0);
    this.customToolDefs = [];
    this.bActive.fill(0);
    this.bTimer.fill(0);
    this.bClickDist.fill(32);
    this.bMoveAxis.fill(0);
    this.bShape.fill(SHAPE_BOX);
    this.bRotY.fill(0);
    this.bQuat.fill(0);
    for (let i = 0; i < MAX_BRICKS; i++) this.bQuat[i * 4 + 3] = 1;
    this.bDensity.fill(1.0);
    this.bFriction.fill(0.5);
    this.bRestitution.fill(0.15);
    this.bAwake.fill(0);
    this.bSleepSync.fill(0);
    this.bSyncAllDynTicks = 0;
    this.joints = [];
    this.physicsDirty = true;
    this.bTagIdx.fill(0);
    this.bTags = [''];
    this.bTagMap.clear();
    this.tagToBricks.clear();
    this.bPromptIdx.fill(0);
    this.bPrompts = [''];
    this.bPromptMap.clear();
    this.atmospherePreset = '';
    this.skyboxPreset = 'classic';
    this.clickableBrickCount = 0;
    this.fallDamageEnabled = false;
    this.debrisDamageEnabled = false;
    this.pvpDisabled = false;
    this.teamDamageDisabled = false;
    this.disasterModeEnabled = false;
    this.pDebrisHitCooldown.fill(0);
    this.bChangedFlag.fill(0);
    this.bChangedCount = 0;
    this.bDirtyFlag.fill(0);
    this.bDirtyCount = 0;
    this.bSyncAllBricksTicks = 0;
    this.gridHead.fill(-1);
    this.gridNodeCount = 0;
    this.gridLargeHead.fill(-1);
    this.gridLargeNodeCount = 0;
    this.largeBricks.length = 0;
    this.inLargeBricks.fill(0);
    this.largeBrickPos.fill(-1);
    this.brickGridTier.fill(0);
    this.staleGridNodes = 0;
    this.gridBuilt = false;
    this.movingBricks.length = 0;
    this.vanishingBricks.length = 0;
    this.spleefBricks.length = 0;
    this.finishBricks.length = 0;
    this.inMovingBricks.fill(0);
    this.inVanishingBricks.fill(0);
    this.inSpleefBricks.fill(0);
    this.inFinishBricks.fill(0);
    this.pHitstopTimer.fill(0);
    this.gravity = GRAVITY;
    this.killPlaneY = VOID_Y;
    this.hazardFluidActive = false;
    this.customHudLabel = '';
    this.customHudValue = '';
    this.pMaxHp.fill(100);
    this.pWalkSpeed.fill(MOVE_SPEED);
    this.pJumpPower.fill(JUMP_VEL);
    this.pCustomScore.fill(0);

    this.debrisCursor = 0;
    this.debrisActiveCount = 0;
    this.dActive.fill(0);
    this.dParam.fill(0);
    this.dSleeping.fill(0);
    this.dRagdollMask.fill(0);
    this.dOwnerSlot.fill(-1);
    this.dSnapMisses.fill(0);

    this.projCursor = 0;
    this.prActive.fill(0);

    this.partCursor = 0;
    this.ptActive.fill(0);

    this.spawnCount = 0;
    this.lobbySpawnCount = 0;
    this.cpCount = 0;
    this.teamSpawnAlive.fill(1);
    this.disasterType = DISASTER_NONE;
    this.disasterType2 = DISASTER_NONE;
    this.disasterEvent = EVENT_NONE;
    this.disasterPhase = DISASTER_PHASE_INTERMISSION;
    this.disasterGraceTimer = 0;
    this.disasterTimer = 0;
    this.meteorTimer = 0;
    this.tornadoBrickTimer = 0;
    this.quakeTimer = 0;
    this.tsunamiTimer = 0;
    this.tsunamiX = -90;
    this.tsunamiDir = 1;
    this.tsunamiActive = 0;
    this.blizzardTimer = 0;
    this.volcanoTimer = 0;
    this.lightningTimer = 0;
    this.lightningX = 0;
    this.lightningY = 0;
    this.lightningZ = 0;
    this.lightningWarnTimer = 0;
    this.lightningStrikeFlash = 0;
    this.windAngle = 0;
    this.windGustTimer = 0;
    this.sandstormBrickTimer = 0;
    this.fireSpreadTimer = 0;
    this.fireIgnited = 0;
    this.acidLevel = -18;
    this.tornadoX = 0;
    this.tornadoZ = 0;
    this.quakeIntensity = 0;
    this.bChangedCursor = 0;
    this.pStandingBrick.fill(-1);
    this.pSeatedBrick.fill(-1);
    this.pClimbBrick.fill(-1);
    this.pClimbNormX.fill(0);
    this.pClimbNormZ.fill(0);
    this.pSeatCooldown.fill(0);
    this.pSwimming.fill(0);
    this.pWaterSurfaceY.fill(0);
    this.pSwimLeapCd.fill(0);
    this.resetTeams();
  }

  public resetTeams(): void {
    this.teamDefs = [];
    this.teamScores.fill(0);
  }

  public getTeamName(t: number): string {
    for (let i = 0; i < this.teamDefs.length; i++) {
      if (this.teamDefs[i].id === t) return this.teamDefs[i].name;
    }
    if (t === 0) return 'Red';
    if (t === 1) return 'Blue';
    if (t === 2) return 'Yellow';
    if (t === 3) return 'Green';
    return `Team ${t + 1}`;
  }

  public getTeamHex(t: number): string {
    for (let i = 0; i < this.teamDefs.length; i++) {
      const d = this.teamDefs[i];
      if (d.id === t) {
        if (d.hex) return d.hex;
        const sw = BRICK_PALETTE[d.colorIdx];
        if (sw) return sw.hex;
      }
    }
    if (t === 0) return '#c4281c';
    if (t === 1) return '#0d69ac';
    if (t === 2) return '#f5cd30';
    if (t === 3) return '#4b974b';
    return '#888888';
  }

  public addBrick(
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number,
    mat: number = MAT_STUDDED,
    flags: number = BF_SOLID,
    alpha = 1.0,
    param = 0
  ): number {
    const idx = this.brickCount;
    if (idx >= MAX_BRICKS) return -1;
    this.brickCount = idx + 1;
    this.bPosX[idx] = x;
    this.bPosY[idx] = y;
    this.bPosZ[idx] = z;
    this.bInitX[idx] = x;
    this.bInitY[idx] = y;
    this.bInitZ[idx] = z;
    this.bHalfX[idx] = sx * 0.5;
    this.bHalfY[idx] = sy * 0.5;
    this.bHalfZ[idx] = sz * 0.5;
    this.bVelX[idx] = 0;
    this.bVelY[idx] = 0;
    this.bVelZ[idx] = 0;
    this.bColR[idx] = r;
    this.bColG[idx] = g;
    this.bColB[idx] = b;
    this.bAlpha[idx] = alpha;
    this.bMat[idx] = mat;
    this.bFlags[idx] = flags;
    this.bActive[idx] = 1;
    this.bParam[idx] = param;
    this.bMoveAxis[idx] = 0;
    this.bMoveAmp[idx] = 0;
    this.bMoveFreq[idx] = 0;
    this.bMovePhase[idx] = 0;
    this.bTimer[idx] = 0;
    this.bClickDist[idx] = 32;
    this.bShape[idx] = SHAPE_BOX;
    this.bRotY[idx] = 0;
    const qo = idx * 4;
    this.bQuat[qo] = 0;
    this.bQuat[qo + 1] = 0;
    this.bQuat[qo + 2] = 0;
    this.bQuat[qo + 3] = 1;
    this.bDensity[idx] = mat === MAT_TRUSS ? 2.4 : mat === MAT_SMOOTH ? 1.8 : 1.0;
    this.bFriction[idx] = mat === MAT_SMOOTH ? 0.45 : 0.55;
    this.bRestitution[idx] = 0.15;
    this.bAwake[idx] = (flags & BF_DYNAMIC) ? 1 : 0;
    this.bTagIdx[idx] = 0;
    this.bPromptIdx[idx] = 0;
    if (flags & BF_MOVING) {
      if (!this.inMovingBricks[idx]) {
        this.inMovingBricks[idx] = 1;
        this.movingBricks.push(idx);
      }
    }
    if (flags & BF_VANISHING) {
      if (!this.inVanishingBricks[idx]) {
        this.inVanishingBricks[idx] = 1;
        this.vanishingBricks.push(idx);
      }
    }
    if (flags & BF_SPLEEF) {
      if (!this.inSpleefBricks[idx]) {
        this.inSpleefBricks[idx] = 1;
        this.spleefBricks.push(idx);
      }
    }
    if (flags & BF_FINISH) {
      if (!this.inFinishBricks[idx]) {
        this.inFinishBricks[idx] = 1;
        this.finishBricks.push(idx);
      }
    }
    if (flags & BF_DYNAMIC) {
      this.addDynamicBrickTrack(idx);
    }
    if (flags & BF_CLICKABLE) {
      this.clickableBrickCount++;
    }
    if (this.gridBuilt) {
      this.insertBrickIntoGrid(idx);
    }
    if (this.physicsBackend?.isReady() && !this.physicsDirty && this.physicsBackend.addBrickToBackend) {
      this.physicsBackend.addBrickToBackend(this, idx);
    } else {
      this.physicsDirty = true;
    }
    if (!(flags & STATIC_EXCL_FLAGS)) {
      this.markRenderStaticDirty();
    }
    return idx;
  }

  public addWedge(
    x: number, y: number, z: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number,
    rotY = 0,
    mat: number = MAT_STUDDED,
    flags: number = BF_SOLID,
    alpha = 1.0,
    param = 0
  ): number {
    const idx = this.addBrick(x, y, z, sx, sy, sz, r, g, b, mat, flags, alpha, param);
    if (idx >= 0) {
      this.bShape[idx] = SHAPE_WEDGE;
      this.setBrickRotation(idx, rotY);
      if (!(flags & STATIC_EXCL_FLAGS)) this.markRenderStaticDirty();
    }
    return idx;
  }

  public setBrickRotation(idx: number, rotY: number): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const r = ((rotY % 4) + 4) & 3;
    this.bRotY[idx] = r;
    const half = (r * Math.PI * 0.5) * 0.5;
    const qo = idx * 4;
    this.bQuat[qo] = 0;
    this.bQuat[qo + 1] = Math.sin(half);
    this.bQuat[qo + 2] = 0;
    this.bQuat[qo + 3] = Math.cos(half);
    if (this.gridBuilt) {
      this.updateBrickInGrid(idx);
    }
    if (this.physicsBackend?.isReady() && !this.physicsDirty && this.physicsBackend.updateBrickTransform) {
      this.physicsBackend.updateBrickTransform(this, idx);
    } else {
      this.physicsDirty = true;
    }
    if (!(this.bFlags[idx] & STATIC_EXCL_FLAGS)) this.markRenderStaticDirty();
  }

  public setBrickQuat(idx: number, qx: number, qy: number, qz: number, qw: number): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const len = Math.hypot(qx, qy, qz, qw);
    const qo = idx * 4;
    if (!Number.isFinite(len) || len < 1e-8) {
      this.bQuat[qo] = 0;
      this.bQuat[qo + 1] = 0;
      this.bQuat[qo + 2] = 0;
      this.bQuat[qo + 3] = 1;
    } else {
      this.bQuat[qo] = qx / len;
      this.bQuat[qo + 1] = qy / len;
      this.bQuat[qo + 2] = qz / len;
      this.bQuat[qo + 3] = qw / len;
    }
    if (this.gridBuilt) {
      this.updateBrickInGrid(idx);
    }
    if (this.physicsBackend?.isReady() && !this.physicsDirty && this.physicsBackend.updateBrickTransform) {
      this.physicsBackend.updateBrickTransform(this, idx);
    } else {
      this.physicsDirty = true;
    }
    if (!(this.bFlags[idx] & STATIC_EXCL_FLAGS)) this.markRenderStaticDirty();
  }

  public addDynamicBrickTrack(idx: number): void {
    if (idx < 0 || idx >= MAX_BRICKS || this.dynamicBrickFlag[idx]) return;
    this.dynamicBrickFlag[idx] = 1;
    this.dynamicBrickPos[idx] = this.dynamicBrickCount;
    this.dynamicBrickList[this.dynamicBrickCount++] = idx;
  }

  public removeDynamicBrickTrack(idx: number): void {
    if (idx < 0 || idx >= MAX_BRICKS || !this.dynamicBrickFlag[idx]) return;
    const pos = this.dynamicBrickPos[idx];
    const lastIdx = this.dynamicBrickList[--this.dynamicBrickCount];
    if (pos >= 0 && pos < this.dynamicBrickCount) {
      this.dynamicBrickList[pos] = lastIdx;
      this.dynamicBrickPos[lastIdx] = pos;
    }
    this.dynamicBrickFlag[idx] = 0;
    this.dynamicBrickPos[idx] = -1;
  }

  public addBurningBrick(idx: number): void {
    if (idx < 0 || idx >= MAX_BRICKS || this.inBurningBricks[idx]) return;
    this.inBurningBricks[idx] = 1;
    this.burningBricks[this.burningBrickCount++] = idx;
  }

  public setBrickAnchored(idx: number, anchored: boolean, skipNetMark = false): void {
    if (idx < 0 || idx >= this.brickCount) return;
    if (anchored) {
      this.bFlags[idx] &= ~BF_DYNAMIC;
      this.bAwake[idx] = 0;
      this.bVelX[idx] = 0;
      this.bVelY[idx] = 0;
      this.bVelZ[idx] = 0;
      this.removeDynamicBrickTrack(idx);
      if (this.inLargeBricks[idx]) {
        this.removeFromDynamicGridList(idx);
        this.brickGridTier[idx] = 0;
        if (this.gridBuilt) {
          this.insertBrickIntoGrid(idx);
        }
      }
    } else {
      this.bFlags[idx] |= BF_DYNAMIC | BF_SOLID;
      this.bAwake[idx] = 1;
      this.addDynamicBrickTrack(idx);
      this.updateBrickInGrid(idx);
    }
    if (!skipNetMark) this.markBrickChanged(idx);
    this.markRenderStaticDirty();
    this.physicsBackend?.setBrickAnchored(this, idx, anchored);
  }

  public addJoint(def: Omit<JointRecord, 'id'> & { id?: string }): JointRecord {
    const rec: JointRecord = {
      ...def,
      id: def.id || `jnt-${this.joints.length + 1}`,
      broken: false,
    };
    this.joints.push(rec);
    if (this.physicsBackend?.isReady() && !this.physicsDirty && this.physicsBackend.addJointToBackend) {
      this.physicsBackend.addJointToBackend(this, rec);
    } else {
      this.physicsDirty = true;
    }
    return rec;
  }

  public breakJointsForBrick(idx: number): number {
    if (this.physicsBackend?.isReady()) {
      return this.physicsBackend.breakJointsForBrick(this, idx);
    }
    let broken = 0;
    for (let i = 0; i < this.joints.length; i++) {
      const j = this.joints[i];
      if (!j.broken && (j.brickA === idx || j.brickB === idx)) {
        j.broken = true;
        broken++;
      }
    }
    return broken;
  }

  public brickWorldHalfX(idx: number): number {
    return (this.bRotY[idx] & 1) ? this.bHalfZ[idx] : this.bHalfX[idx];
  }

  public brickWorldHalfZ(idx: number): number {
    return (this.bRotY[idx] & 1) ? this.bHalfX[idx] : this.bHalfZ[idx];
  }

  public setBrickPrompt(idx: number, label: string): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const clean = label.trim().slice(0, 48);
    if (!clean) {
      this.bPromptIdx[idx] = 0;
      this.bFlags[idx] &= ~BF_INTERACT;
      return;
    }
    let id = this.bPromptMap.get(clean);
    if (id === undefined) {
      id = this.bPrompts.length;
      this.bPrompts.push(clean);
      this.bPromptMap.set(clean, id);
    }
    this.bPromptIdx[idx] = id;
    this.bFlags[idx] |= BF_INTERACT;
  }

  public getBrickPrompt(idx: number): string {
    if (idx < 0 || idx >= this.brickCount) return '';
    return this.bPrompts[this.bPromptIdx[idx]] || '';
  }

  public findNearestPromptBrick(px: number, py: number, pz: number, maxRange = 9.0): number {
    const count = this.querySpatialAABB(
      px - maxRange, py - maxRange, pz - maxRange,
      px + maxRange, py + maxRange, pz + maxRange
    );
    let best = -1;
    let bestD2 = maxRange * maxRange;
    for (let q = 0; q < count; q++) {
      const b = this.queryOut[q];
      if (!this.bActive[b] || !(this.bFlags[b] & BF_INTERACT)) continue;
      if (this.bPromptIdx[b] === 0) continue;
      const whx = this.brickWorldHalfX(b);
      const hy = this.bHalfY[b];
      const whz = this.brickWorldHalfZ(b);
      const cx = clamp(px, this.bPosX[b] - whx, this.bPosX[b] + whx);
      const cy = clamp(py, this.bPosY[b] - hy, this.bPosY[b] + hy);
      const cz = clamp(pz, this.bPosZ[b] - whz, this.bPosZ[b] + whz);
      const dx = cx - px;
      const dy = cy - py;
      const dz = cz - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = b;
      }
    }
    return best;
  }

  public setBrickClickable(idx: number, enabled: boolean, maxDist = 32): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const wasClickable = (this.bFlags[idx] & BF_CLICKABLE) !== 0;
    if (enabled && !wasClickable) {
      this.bFlags[idx] |= BF_CLICKABLE;
      if (this.bActive[idx]) this.clickableBrickCount++;
    } else if (!enabled && wasClickable) {
      this.bFlags[idx] &= ~BF_CLICKABLE;
      if (this.bActive[idx] && this.clickableBrickCount > 0) this.clickableBrickCount--;
    }
    this.bClickDist[idx] = clamp(maxDist, 2, 256);
    this.updateBrickInGrid(idx);
  }

  public rayIntersectBrick(
    i: number,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    invX: number, invY: number, invZ: number
  ): number {
    const bx = this.bPosX[i];
    const by = this.bPosY[i];
    const bz = this.bPosZ[i];

    if (isRotatedBrick(this, i)) {
      const qo = i * 4;
      const qx = this.bQuat[qo];
      const qy = this.bQuat[qo + 1];
      const qz = this.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && this.bQuat[qo + 3] === 0) ? 1 : this.bQuat[qo + 3];
      // Transform ray origin and direction into brick local space via inv(quat) = (-qx, -qy, -qz, qw)
      const rx = ox - bx, ry = oy - by, rz = oz - bz;
      const tOx = 2 * (-qy * rz + qz * ry);
      const tOy = 2 * (-qz * rx + qx * rz);
      const tOz = 2 * (-qx * ry + qy * rx);
      const lox = rx + qw * tOx + (-qy * tOz + qz * tOy);
      const loy = ry + qw * tOy + (-qz * tOx + qx * tOz);
      const loz = rz + qw * tOz + (-qx * tOy + qy * tOx);

      const tDx = 2 * (-qy * dz + qz * dy);
      const tDy = 2 * (-qz * dx + qx * dz);
      const tDz = 2 * (-qx * dy + qy * dx);
      const ldx = dx + qw * tDx + (-qy * tDz + qz * tDy);
      const ldy = dy + qw * tDy + (-qz * tDx + qx * tDz);
      const ldz = dz + qw * tDz + (-qx * tDy + qy * tDx);

      const lInvX = ldx !== 0 ? 1 / ldx : 1e9;
      const lInvY = ldy !== 0 ? 1 / ldy : 1e9;
      const lInvZ = ldz !== 0 ? 1 / ldz : 1e9;
      const hx = this.bHalfX[i], hy = this.bHalfY[i], hz = this.bHalfZ[i];
      const t1 = (-hx - lox) * lInvX;
      const t2 = (hx - lox) * lInvX;
      const t3 = (-hy - loy) * lInvY;
      const t4 = (hy - loy) * lInvY;
      const t5 = (-hz - loz) * lInvZ;
      const t6 = (hz - loz) * lInvZ;
      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
      if (tmax < 0 || tmin > tmax || tmin <= 0) return -1;
      const rShape = this.bShape[i];
      if (rShape === SHAPE_SPHERE) {
        const ix = 1 / Math.max(0.001, hx), iy = 1 / Math.max(0.001, hy), iz = 1 / Math.max(0.001, hz);
        const rox = lox * ix, roy = loy * iy, roz = loz * iz;
        const rdx = ldx * ix, rdy = ldy * iy, rdz = ldz * iz;
        const a = rdx * rdx + rdy * rdy + rdz * rdz;
        if (a <= 1e-12) return -1;
        const b = rox * rdx + roy * rdy + roz * rdz;
        const c = rox * rox + roy * roy + roz * roz - 1;
        const disc = b * b - a * c;
        if (disc < 0) return -1;
        const sq = Math.sqrt(disc);
        const ta = (-b - sq) / a;
        if (ta > 0) return ta;
        const tb = (-b + sq) / a;
        return tb > 0 ? tb : -1;
      }
      if (rShape === SHAPE_CYLINDER) {
        const ix = 1 / Math.max(0.001, hx), iz = 1 / Math.max(0.001, hz);
        const rox = lox * ix, roz = loz * iz;
        const rdx = ldx * ix, rdz = ldz * iz;
        const tYMin = Math.min(t3, t4), tYMax = Math.max(t3, t4);
        const a = rdx * rdx + rdz * rdz;
        if (a <= 1e-12) return rox * rox + roz * roz > 1 ? -1 : (tYMin > 0 ? tYMin : -1);
        const b = rox * rdx + roz * rdz;
        const c = rox * rox + roz * roz - 1;
        const disc = b * b - a * c;
        if (disc < 0) return -1;
        const sq = Math.sqrt(disc);
        const tEnter = Math.max(tYMin, (-b - sq) / a);
        const tExit = Math.min(tYMax, (-b + sq) / a);
        return (tExit < 0 || tEnter > tExit || tEnter <= 0) ? -1 : tEnter;
      }
      if (rShape === SHAPE_WEDGE) {
        const slope = hy / Math.max(0.001, hz);
        const g0 = (loy + hy) - slope * (loz + hz);
        const dg = ldy - slope * ldz;
        let tEnter = tmin, tExit = tmax;
        if (Math.abs(dg) < 1e-9) {
          if (g0 > 0) return -1;
        } else {
          const tp = -g0 / dg;
          if (dg > 0) tExit = Math.min(tExit, tp);
          else tEnter = Math.max(tEnter, tp);
        }
        return (tExit < 0 || tEnter > tExit || tEnter <= 0) ? -1 : tEnter;
      }
      if (rShape === SHAPE_CORNER_WEDGE) {
        let tEnter = tmin, tExit = tmax;
        const sZ = hy / Math.max(0.001, hz);
        const g0z = (loy + hy) - sZ * (loz + hz);
        const dgz = ldy - sZ * ldz;
        if (Math.abs(dgz) < 1e-9) { if (g0z > 0) return -1; }
        else { const tp = -g0z / dgz; if (dgz > 0) tExit = Math.min(tExit, tp); else tEnter = Math.max(tEnter, tp); }
        const sX = hy / Math.max(0.001, hx);
        const g0x = (loy + hy) - sX * (hx - lox);
        const dgx = ldy + sX * ldx;
        if (Math.abs(dgx) < 1e-9) { if (g0x > 0) return -1; }
        else { const tp = -g0x / dgx; if (dgx > 0) tExit = Math.min(tExit, tp); else tEnter = Math.max(tEnter, tp); }
        return (tExit < 0 || tEnter > tExit || tEnter <= 0) ? -1 : tEnter;
      }
      return tmin;
    }

    const whx = this.brickWorldHalfX(i);
    const hy = this.bHalfY[i];
    const whz = this.brickWorldHalfZ(i);

    const t1 = (bx - whx - ox) * invX;
    const t2 = (bx + whx - ox) * invX;
    const t3 = (by - hy - oy) * invY;
    const t4 = (by + hy - oy) * invY;
    const t5 = (bz - whz - oz) * invZ;
    const t6 = (bz + whz - oz) * invZ;

    const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
    const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
    if (tmax < 0 || tmin > tmax || tmin <= 0) return -1;

    const shape = this.bShape[i];
    if (shape === SHAPE_SPHERE) {
      const ix = 1 / Math.max(0.001, whx);
      const iy = 1 / Math.max(0.001, hy);
      const iz = 1 / Math.max(0.001, whz);
      const rox = (ox - bx) * ix, roy = (oy - by) * iy, roz = (oz - bz) * iz;
      const rdx = dx * ix, rdy = dy * iy, rdz = dz * iz;
      const a = rdx * rdx + rdy * rdy + rdz * rdz;
      if (a <= 1e-12) return -1;
      const b = rox * rdx + roy * rdy + roz * rdz;
      const c = rox * rox + roy * roy + roz * roz - 1;
      const disc = b * b - a * c;
      if (disc < 0) return -1;
      const sq = Math.sqrt(disc);
      const ta = (-b - sq) / a;
      if (ta > 0) return ta;
      const tb = (-b + sq) / a;
      return tb > 0 ? tb : -1;
    }
    if (shape === SHAPE_CYLINDER) {
      const ix = 1 / Math.max(0.001, whx);
      const iz = 1 / Math.max(0.001, whz);
      const rox = (ox - bx) * ix, roz = (oz - bz) * iz;
      const rdx = dx * ix, rdz = dz * iz;
      const tYMin = Math.min(t3, t4);
      const tYMax = Math.max(t3, t4);
      const a = rdx * rdx + rdz * rdz;
      if (a <= 1e-12) {
        if (rox * rox + roz * roz > 1) return -1;
        return tYMin > 0 ? tYMin : -1;
      }
      const b = rox * rdx + roz * rdz;
      const c = rox * rox + roz * roz - 1;
      const disc = b * b - a * c;
      if (disc < 0) return -1;
      const sq = Math.sqrt(disc);
      const tCMin = (-b - sq) / a;
      const tCMax = (-b + sq) / a;
      const tEnter = Math.max(tYMin, tCMin);
      const tExit = Math.min(tYMax, tCMax);
      if (tExit < 0 || tEnter > tExit || tEnter <= 0) return -1;
      return tEnter;
    }
    if (shape === SHAPE_WEDGE) {
      const rot = this.bRotY[i] & 3;
      let u0 = 0, du = 0;
      if (rot === 0) { const inv = 1 / Math.max(0.001, whz * 2); u0 = (oz - (bz - whz)) * inv; du = dz * inv; }
      else if (rot === 1) { const inv = 1 / Math.max(0.001, whx * 2); u0 = (ox - (bx - whx)) * inv; du = dx * inv; }
      else if (rot === 2) { const inv = 1 / Math.max(0.001, whz * 2); u0 = ((bz + whz) - oz) * inv; du = -dz * inv; }
      else { const inv = 1 / Math.max(0.001, whx * 2); u0 = ((bx + whx) - ox) * inv; du = -dx * inv; }
      const g0 = (oy - (by - hy)) - 2 * hy * u0;
      const dg = dy - 2 * hy * du;
      let tEnter = tmin, tExit = tmax;
      if (Math.abs(dg) < 1e-9) {
        if (g0 > 0) return -1;
      } else {
        const tp = -g0 / dg;
        if (dg > 0) tExit = Math.min(tExit, tp);
        else tEnter = Math.max(tEnter, tp);
      }
      return (tExit < 0 || tEnter > tExit || tEnter <= 0) ? -1 : tEnter;
    }
    if (shape === SHAPE_CORNER_WEDGE) {
      const rot = this.bRotY[i] & 3;
      const inv2X = 1 / Math.max(0.001, whx * 2);
      const inv2Z = 1 / Math.max(0.001, whz * 2);
      let u10 = 0, du1 = 0, u20 = 0, du2 = 0;
      if (rot === 0) {
        u10 = (oz - (bz - whz)) * inv2Z; du1 = dz * inv2Z;
        u20 = ((bx + whx) - ox) * inv2X; du2 = -dx * inv2X;
      } else if (rot === 1) {
        u10 = (ox - (bx - whx)) * inv2X; du1 = dx * inv2X;
        u20 = (oz - (bz - whz)) * inv2Z; du2 = dz * inv2Z;
      } else if (rot === 2) {
        u10 = ((bz + whz) - oz) * inv2Z; du1 = -dz * inv2Z;
        u20 = (ox - (bx - whx)) * inv2X; du2 = dx * inv2X;
      } else {
        u10 = ((bx + whx) - ox) * inv2X; du1 = -dx * inv2X;
        u20 = ((bz + whz) - oz) * inv2Z; du2 = -dz * inv2Z;
      }
      const h2 = 2 * hy;
      let tEnter = tmin, tExit = tmax;
      const g10 = (oy - (by - hy)) - h2 * u10;
      const dg1 = dy - h2 * du1;
      if (Math.abs(dg1) < 1e-9) { if (g10 > 0) return -1; }
      else { const tp = -g10 / dg1; if (dg1 > 0) tExit = Math.min(tExit, tp); else tEnter = Math.max(tEnter, tp); }
      const g20 = (oy - (by - hy)) - h2 * u20;
      const dg2 = dy - h2 * du2;
      if (Math.abs(dg2) < 1e-9) { if (g20 > 0) return -1; }
      else { const tp = -g20 / dg2; if (dg2 > 0) tExit = Math.min(tExit, tp); else tEnter = Math.max(tEnter, tp); }
      return (tExit < 0 || tEnter > tExit || tEnter <= 0) ? -1 : tEnter;
    }
    return tmin;
  }

  /** Zero-allocation raycast returning brick index (-1 on miss) and storing hit distance in this.rayHitT. */
  public raycastBrickHit(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist = 400,
    solidOrClickable = false
  ): number {
    this.rayHitT = maxDist;
    if (maxDist <= 0 || (dx === 0 && dy === 0 && dz === 0)) return -1;
    const invX = dx !== 0 ? 1 / dx : 1e9;
    const invY = dy !== 0 ? 1 / dy : 1e9;
    const invZ = dz !== 0 ? 1 / dz : 1e9;
    const mask = solidOrClickable ? (BF_SOLID | BF_CLICKABLE) : BF_SOLID;
    let bestT = maxDist;
    let bestIdx = -1;

    // Fallback to linear scan if spatial grid has not been built yet or ray length is unbounded
    if (!this.gridBuilt || !Number.isFinite(maxDist) || maxDist > 8192) {
      for (let i = 0; i < this.brickCount; i++) {
        if (!this.bActive[i] || !(this.bFlags[i] & mask)) continue;
        const tmin = this.rayIntersectBrick(i, ox, oy, oz, dx, dy, dz, invX, invY, invZ);
        if (tmin > 0 && tmin < bestT) {
          bestT = tmin;
          bestIdx = i;
        }
      }
    } else {
      let token = ++this.queryToken;
      if (token >= 0x7ffffff0) {
        this.queryStamp.fill(0);
        this.queryToken = 1;
        token = 1;
      }

      // 1. Dynamic / moving / ultra-large bricks list
      const dynLen = this.largeBricks.length;
      for (let k = 0; k < dynLen; k++) {
        const i = this.largeBricks[k];
        if (!this.bActive[i] || !(this.bFlags[i] & mask) || this.queryStamp[i] === token) continue;
        this.queryStamp[i] = token;
        const tmin = this.rayIntersectBrick(i, ox, oy, oz, dx, dy, dz, invX, invY, invZ);
        if (tmin > 0 && (tmin < bestT || (tmin === bestT && (bestIdx < 0 || i < bestIdx)))) {
          bestT = tmin;
          bestIdx = i;
        }
      }

      // 2. Level 0: 3D DDA traversal across 8-stud fine spatial hash grid
      if (this.gridNodeCount > 0) {
        let cx = Math.floor(ox * GRID_INV_CELL);
        let cy = Math.floor(oy * GRID_INV_CELL);
        let cz = Math.floor(oz * GRID_INV_CELL);
        const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
        const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
        const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
        let tMaxX = dx > 0 ? ((cx + 1) * GRID_CELL - ox) / dx : dx < 0 ? (cx * GRID_CELL - ox) / dx : Infinity;
        let tMaxY = dy > 0 ? ((cy + 1) * GRID_CELL - oy) / dy : dy < 0 ? (cy * GRID_CELL - oy) / dy : Infinity;
        let tMaxZ = dz > 0 ? ((cz + 1) * GRID_CELL - oz) / dz : dz < 0 ? (cz * GRID_CELL - oz) / dz : Infinity;
        const tDeltaX = dx !== 0 ? Math.abs(GRID_CELL / dx) : Infinity;
        const tDeltaY = dy !== 0 ? Math.abs(GRID_CELL / dy) : Infinity;
        const tDeltaZ = dz !== 0 ? Math.abs(GRID_CELL / dz) : Infinity;

        for (;;) {
          let node = this.gridHead[this.hashCell(cx, cy, cz)];
          while (node !== -1) {
            const i = this.gridBrick[node];
            if (this.bActive[i] && this.brickGridTier[i] === 1 && (this.bFlags[i] & mask) && this.queryStamp[i] !== token) {
              this.queryStamp[i] = token;
              const tmin = this.rayIntersectBrick(i, ox, oy, oz, dx, dy, dz, invX, invY, invZ);
              if (tmin > 0 && (tmin < bestT || (tmin === bestT && (bestIdx < 0 || i < bestIdx)))) {
                bestT = tmin;
                bestIdx = i;
              }
            }
            node = this.gridNext[node];
          }

          if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
            if (tMaxX > bestT || !Number.isFinite(tMaxX)) break;
            cx += stepX;
            tMaxX += tDeltaX;
          } else if (tMaxY <= tMaxZ) {
            if (tMaxY > bestT || !Number.isFinite(tMaxY)) break;
            cy += stepY;
            tMaxY += tDeltaY;
          } else {
            if (tMaxZ > bestT || !Number.isFinite(tMaxZ)) break;
            cz += stepZ;
            tMaxZ += tDeltaZ;
          }
        }
      }

      // 3. Level 1: 3D DDA traversal across 32-stud coarse spatial hash grid
      if (this.gridLargeNodeCount > 0) {
        let cx = Math.floor(ox * GRID_INV_CELL_LARGE);
        let cy = Math.floor(oy * GRID_INV_CELL_LARGE);
        let cz = Math.floor(oz * GRID_INV_CELL_LARGE);
        const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
        const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
        const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
        let tMaxX = dx > 0 ? ((cx + 1) * GRID_CELL_LARGE - ox) / dx : dx < 0 ? (cx * GRID_CELL_LARGE - ox) / dx : Infinity;
        let tMaxY = dy > 0 ? ((cy + 1) * GRID_CELL_LARGE - oy) / dy : dy < 0 ? (cy * GRID_CELL_LARGE - oy) / dy : Infinity;
        let tMaxZ = dz > 0 ? ((cz + 1) * GRID_CELL_LARGE - oz) / dz : dz < 0 ? (cz * GRID_CELL_LARGE - oz) / dz : Infinity;
        const tDeltaX = dx !== 0 ? Math.abs(GRID_CELL_LARGE / dx) : Infinity;
        const tDeltaY = dy !== 0 ? Math.abs(GRID_CELL_LARGE / dy) : Infinity;
        const tDeltaZ = dz !== 0 ? Math.abs(GRID_CELL_LARGE / dz) : Infinity;

        for (;;) {
          let node = this.gridLargeHead[this.hashLargeCell(cx, cy, cz)];
          while (node !== -1) {
            const i = this.gridLargeBrick[node];
            if (this.bActive[i] && this.brickGridTier[i] === 2 && (this.bFlags[i] & mask) && this.queryStamp[i] !== token) {
              this.queryStamp[i] = token;
              const tmin = this.rayIntersectBrick(i, ox, oy, oz, dx, dy, dz, invX, invY, invZ);
              if (tmin > 0 && (tmin < bestT || (tmin === bestT && (bestIdx < 0 || i < bestIdx)))) {
                bestT = tmin;
                bestIdx = i;
              }
            }
            node = this.gridLargeNext[node];
          }

          if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
            if (tMaxX > bestT || !Number.isFinite(tMaxX)) break;
            cx += stepX;
            tMaxX += tDeltaX;
          } else if (tMaxY <= tMaxZ) {
            if (tMaxY > bestT || !Number.isFinite(tMaxY)) break;
            cy += stepY;
            tMaxY += tDeltaY;
          } else {
            if (tMaxZ > bestT || !Number.isFinite(tMaxZ)) break;
            cz += stepZ;
            tMaxZ += tDeltaZ;
          }
        }
      }
    }

    this.rayHitT = bestT;
    return bestIdx;
  }

  public raycastBricksInto(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
    onlyClickable: boolean,
    out: RaycastHit
  ): boolean {
    const bestIdx = this.raycastBrickHit(ox, oy, oz, dx, dy, dz, maxDist, onlyClickable);
    if (bestIdx < 0) return false;
    const bestT = this.rayHitT;
    const hx = ox + dx * bestT;
    const hyP = oy + dy * bestT;
    const hz = oz + dz * bestT;
    const bx = this.bPosX[bestIdx];
    const by = this.bPosY[bestIdx];
    const bz = this.bPosZ[bestIdx];
    let bnx = 0, bny = 1, bnz = 0;
    if (isRotatedBrick(this, bestIdx)) {
      const qo = bestIdx * 4;
      const qx = this.bQuat[qo], qy = this.bQuat[qo + 1], qz = this.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && this.bQuat[qo + 3] === 0) ? 1 : this.bQuat[qo + 3];
      const relX = hx - bx, relY = hyP - by, relZ = hz - bz;
      // Rotate hit offset into brick local space via conjugate quaternion (-qx, -qy, -qz, qw)
      const tX = 2 * (-qy * relZ + qz * relY);
      const tY = 2 * (-qz * relX + qx * relZ);
      const tZ = 2 * (-qx * relY + qy * relX);
      const lx = relX + qw * tX + (-qy * tZ + qz * tY);
      const ly = relY + qw * tY + (-qz * tX + qx * tZ);
      const lz = relZ + qw * tZ + (-qx * tY + qy * tX);
      const rx = Math.abs(lx / Math.max(0.01, this.bHalfX[bestIdx]));
      const ry = Math.abs(ly / Math.max(0.01, this.bHalfY[bestIdx]));
      const rz = Math.abs(lz / Math.max(0.01, this.bHalfZ[bestIdx]));
      let lnx = 0, lny = 0, lnz = 0;
      if (ry >= rx && ry >= rz) { lny = ly >= 0 ? 1 : -1; }
      else if (rx >= rz) { lnx = lx >= 0 ? 1 : -1; }
      else { lnz = lz >= 0 ? 1 : -1; }
      // Rotate local face normal back to world space via quaternion (qx, qy, qz, qw)
      const nX = 2 * (qy * lnz - qz * lny);
      const nY = 2 * (qz * lnx - qx * lnz);
      const nZ = 2 * (qx * lny - qy * lnx);
      bnx = lnx + qw * nX + (qy * nZ - qz * nY);
      bny = lny + qw * nY + (qz * nX - qx * nZ);
      bnz = lnz + qw * nZ + (qx * nY - qy * nX);
    } else {
      const whx = this.brickWorldHalfX(bestIdx);
      const hy = this.bHalfY[bestIdx];
      const whz = this.brickWorldHalfZ(bestIdx);
      const rx = Math.abs((hx - bx) / Math.max(0.01, whx));
      const ry = Math.abs((hyP - by) / Math.max(0.01, hy));
      const rz = Math.abs((hz - bz) / Math.max(0.01, whz));
      if (ry >= rx && ry >= rz) { bnx = 0; bny = hyP > by ? 1 : -1; bnz = 0; }
      else if (rx >= rz) { bnx = hx > bx ? 1 : -1; bny = 0; bnz = 0; }
      else { bnx = 0; bny = 0; bnz = hz > bz ? 1 : -1; }
    }

    out.brickIdx = bestIdx;
    out.dist = bestT;
    out.hx = hx;
    out.hy = hyP;
    out.hz = hz;
    out.nx = bnx;
    out.ny = bny;
    out.nz = bnz;
    return true;
  }

  public raycastBricks(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist = 400,
    solidOrClickable = false
  ): RaycastHit | null {
    const out: RaycastHit = { brickIdx: -1, dist: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 1, nz: 0 };
    return this.raycastBricksInto(ox, oy, oz, dx, dy, dz, maxDist, solidOrClickable, out) ? out : null;
  }

  public setBrickTag(idx: number, tag: string): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const prevTag = this.bTags[this.bTagIdx[idx]] || '';
    const clean = tag.trim().slice(0, 32);
    if (prevTag === clean) return;
    if (prevTag) {
      const prevList = this.tagToBricks.get(prevTag);
      if (prevList) {
        const pos = prevList.indexOf(idx);
        if (pos >= 0) prevList.splice(pos, 1);
      }
    }
    if (!clean) {
      this.bTagIdx[idx] = 0;
      return;
    }
    let id = this.bTagMap.get(clean);
    if (id === undefined) {
      id = this.bTags.length;
      this.bTags.push(clean);
      this.bTagMap.set(clean, id);
    }
    this.bTagIdx[idx] = id;
    let list = this.tagToBricks.get(clean);
    if (!list) {
      list = [];
      this.tagToBricks.set(clean, list);
    }
    list.push(idx);
  }

  public getBricksByTag(tag: string): readonly number[] {
    if (!tag) return EMPTY_IDS;
    return this.tagToBricks.get(tag) || EMPTY_IDS; // shared empty: called per frame by avatar accessories
  }

  public getBrickTag(idx: number): string {
    if (idx < 0 || idx >= this.brickCount) return '';
    return this.bTags[this.bTagIdx[idx]] || '';
  }

  public markBrickChanged(idx: number): void {
    if (idx < 0 || idx >= this.brickCount) return;
    if (!this.bChangedFlag[idx]) {
      this.bChangedFlag[idx] = 1;
      if (this.bChangedCount < MAX_BRICKS) {
        this.bChangedList[this.bChangedCount++] = idx;
      }
    }
    if (!this.bDirtyFlag[idx]) {
      this.bDirtyFlag[idx] = 1;
      if (this.bDirtyCount < MAX_BRICKS) {
        this.bDirtyList[this.bDirtyCount++] = idx;
      }
    } else {
      this.bDirtyFlag[idx] = 1;
    }
    if (!(this.bFlags[idx] & STATIC_EXCL_FLAGS)) {
      this.markRenderStaticDirty();
    }
  }

  public setBrickActive(idx: number, active: number, skipNetMark = false): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const v = active ? 1 : 0;
    if (this.bActive[idx] !== v) {
      this.bActive[idx] = v;
      if (this.bFlags[idx] & BF_CLICKABLE) {
        if (v === 1) this.clickableBrickCount++;
        else if (this.clickableBrickCount > 0) this.clickableBrickCount--;
      }
      if (v === 0) {
        this.removeFromDynamicGridList(idx);
      } else if (this.gridBuilt) {
        if (this.brickGridTier[idx] === 3) this.addToDynamicGridList(idx);
        else if (this.brickGridTier[idx] === 0) this.insertBrickIntoGrid(idx);
      }
      this.physicsBackend?.setBrickActive?.(idx, v === 1);
      if (!skipNetMark) this.markBrickChanged(idx);
      if (!(this.bFlags[idx] & STATIC_EXCL_FLAGS)) {
        this.markRenderStaticDirty();
      }
    }
  }

  private hashCell(cx: number, cy: number, cz: number): number {
    return ((Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) >>> 0) & GRID_MASK;
  }

  private hashLargeCell(cx: number, cy: number, cz: number): number {
    return ((Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) >>> 0) & GRID_LARGE_MASK;
  }

  private addToDynamicGridList(b: number): void {
    this.brickGridTier[b] = 3;
    if (this.inLargeBricks[b]) return;
    this.inLargeBricks[b] = 1;
    this.largeBrickPos[b] = this.largeBricks.length;
    this.largeBricks.push(b);
  }

  private removeFromDynamicGridList(b: number): void {
    if (!this.inLargeBricks[b]) return;
    const pos = this.largeBrickPos[b];
    const last = this.largeBricks.pop()!;
    if (pos >= 0 && pos < this.largeBricks.length) {
      this.largeBricks[pos] = last;
      this.largeBrickPos[last] = pos;
    }
    this.inLargeBricks[b] = 0;
    this.largeBrickPos[b] = -1;
  }

  private ensureGridNodes(needed: number): boolean {
    if (needed <= this.gridBrick.length) return true;
    let nextCap = this.gridBrick.length;
    while (nextCap < needed && nextCap < GRID_HARD_MAX_NODES) {
      nextCap = Math.min(GRID_HARD_MAX_NODES, nextCap * 2);
    }
    if (nextCap < needed) return false;
    const nextBrick = new Uint16Array(nextCap);
    nextBrick.set(this.gridBrick);
    this.gridBrick = nextBrick;
    const nextPtr = new Int32Array(nextCap);
    nextPtr.set(this.gridNext);
    this.gridNext = nextPtr;
    return true;
  }

  private ensureGridLargeNodes(needed: number): boolean {
    if (needed <= this.gridLargeBrick.length) return true;
    let nextCap = this.gridLargeBrick.length;
    while (nextCap < needed && nextCap < GRID_LARGE_HARD_MAX_NODES) {
      nextCap = Math.min(GRID_LARGE_HARD_MAX_NODES, nextCap * 2);
    }
    if (nextCap < needed) return false;
    const nextBrick = new Uint16Array(nextCap);
    nextBrick.set(this.gridLargeBrick);
    this.gridLargeBrick = nextBrick;
    const nextPtr = new Int32Array(nextCap);
    nextPtr.set(this.gridLargeNext);
    this.gridLargeNext = nextPtr;
    return true;
  }

  private pushQueryOut(outCount: number, b: number): number {
    if (outCount >= this.queryOut.length) {
      const nextLen = Math.min(MAX_BRICKS, this.queryOut.length * 2);
      if (nextLen <= this.queryOut.length) return outCount;
      const grown = new Uint16Array(nextLen);
      grown.set(this.queryOut);
      this.queryOut = grown;
    }
    this.queryOut[outCount] = b;
    return outCount + 1;
  }

  public insertBrickIntoGrid(b: number): void {
    if (b < 0 || b >= this.brickCount) return;
    if (!this.bActive[b]) {
      this.removeFromDynamicGridList(b);
      return;
    }
    const flags = this.bFlags[b];
    // Skip purely decorative bricks (no collision/interaction flags and no script tag)
    if (!(flags & GRID_INTERACT_MASK) && this.bTagIdx[b] === 0) {
      this.brickGridTier[b] = 0;
      this.removeFromDynamicGridList(b);
      return;
    }
    if (flags & (BF_MOVING | BF_DYNAMIC)) {
      this.addToDynamicGridList(b);
      return;
    }
    let whx = this.brickWorldHalfX(b);
    let why = this.bHalfY[b];
    let whz = this.brickWorldHalfZ(b);
    if (isRotatedBrick(this, b)) {
      const qo = b * 4;
      const qx = this.bQuat[qo], qy = this.bQuat[qo + 1], qz = this.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && this.bQuat[qo + 3] === 0) ? 1 : this.bQuat[qo + 3];
      const xx = qx * qx, yy = qy * qy, zz = qz * qz;
      const xy = qx * qy, xz = qx * qz, yz = qy * qz;
      const wx = qw * qx, wy = qw * qy, wz = qw * qz;
      const hx = this.bHalfX[b], hy = this.bHalfY[b], hz = this.bHalfZ[b];
      whx = Math.abs(1 - 2 * (yy + zz)) * hx + Math.abs(2 * (xy - wz)) * hy + Math.abs(2 * (xz + wy)) * hz;
      why = Math.abs(2 * (xy + wz)) * hx + Math.abs(1 - 2 * (xx + zz)) * hy + Math.abs(2 * (yz - wx)) * hz;
      whz = Math.abs(2 * (xz - wy)) * hx + Math.abs(2 * (yz + wx)) * hy + Math.abs(1 - 2 * (xx + yy)) * hz;
    }
    const minX = Math.floor((this.bPosX[b] - whx) * GRID_INV_CELL);
    const maxX = Math.floor((this.bPosX[b] + whx) * GRID_INV_CELL);
    const minY = Math.floor((this.bPosY[b] - why) * GRID_INV_CELL);
    const maxY = Math.floor((this.bPosY[b] + why) * GRID_INV_CELL);
    const minZ = Math.floor((this.bPosZ[b] - whz) * GRID_INV_CELL);
    const maxZ = Math.floor((this.bPosZ[b] + whz) * GRID_INV_CELL);
    const cellCount = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);

    if (cellCount <= 24 && this.ensureGridNodes(this.gridNodeCount + cellCount)) {
      this.brickGridTier[b] = 1;
      for (let cx = minX; cx <= maxX; cx++) {
        for (let cy = minY; cy <= maxY; cy++) {
          for (let cz = minZ; cz <= maxZ; cz++) {
            const h = this.hashCell(cx, cy, cz);
            const node = this.gridNodeCount++;
            this.gridBrick[node] = b;
            this.gridNext[node] = this.gridHead[h];
            this.gridHead[h] = node;
          }
        }
      }
      return;
    }

    // Level 1: Coarse 32-stud grid for large terrain/building bricks (eliminates 512 silent drop)
    const lMinX = Math.floor((this.bPosX[b] - whx) * GRID_INV_CELL_LARGE);
    const lMaxX = Math.floor((this.bPosX[b] + whx) * GRID_INV_CELL_LARGE);
    const lMinY = Math.floor((this.bPosY[b] - why) * GRID_INV_CELL_LARGE);
    const lMaxY = Math.floor((this.bPosY[b] + why) * GRID_INV_CELL_LARGE);
    const lMinZ = Math.floor((this.bPosZ[b] - whz) * GRID_INV_CELL_LARGE);
    const lMaxZ = Math.floor((this.bPosZ[b] + whz) * GRID_INV_CELL_LARGE);
    const lCount = (lMaxX - lMinX + 1) * (lMaxY - lMinY + 1) * (lMaxZ - lMinZ + 1);

    if (lCount <= 24 && this.ensureGridLargeNodes(this.gridLargeNodeCount + lCount)) {
      this.brickGridTier[b] = 2;
      for (let cx = lMinX; cx <= lMaxX; cx++) {
        for (let cy = lMinY; cy <= lMaxY; cy++) {
          for (let cz = lMinZ; cz <= lMaxZ; cz++) {
            const h = this.hashLargeCell(cx, cy, cz);
            const node = this.gridLargeNodeCount++;
            this.gridLargeBrick[node] = b;
            this.gridLargeNext[node] = this.gridLargeHead[h];
            this.gridLargeHead[h] = node;
          }
        }
      }
      return;
    }

    // Unbounded dynamic fallback (never silently drops a brick)
    this.addToDynamicGridList(b);
  }

  /**
   * O(1) incremental spatial grid update when a brick moves or changes flags via scripts/physics.
   * Promotes moved static bricks to the dynamic list without rebuilding the full O(N) grid.
   */
  public updateBrickInGrid(b: number): void {
    if (b < 0 || b >= this.brickCount) return;
    if (!this.bActive[b]) {
      this.removeFromDynamicGridList(b);
      return;
    }
    const flags = this.bFlags[b];
    if (!(flags & GRID_INTERACT_MASK) && this.bTagIdx[b] === 0) {
      const prevTier = this.brickGridTier[b];
      this.removeFromDynamicGridList(b);
      this.brickGridTier[b] = 0;
      if (prevTier === 1 || prevTier === 2) {
        this.staleGridNodes++;
      }
      return;
    }
    const prevTier = this.brickGridTier[b];
    if (prevTier === 1 || prevTier === 2) {
      this.staleGridNodes++;
    }
    this.addToDynamicGridList(b);
    if (this.gridBuilt && this.staleGridNodes > 512) {
      this.rebuildSpatialGrid();
    }
  }

  public rebuildSpatialGrid(): void {
    this.gridHead.fill(-1);
    this.gridNodeCount = 0;
    this.gridLargeHead.fill(-1);
    this.gridLargeNodeCount = 0;
    this.largeBricks.length = 0;
    this.inLargeBricks.fill(0);
    this.largeBrickPos.fill(-1);
    this.brickGridTier.fill(0);
    this.staleGridNodes = 0;
    for (let b = 0; b < this.brickCount; b++) {
      this.insertBrickIntoGrid(b);
    }
    this.gridBuilt = true;
  }

  public querySpatialAABB(
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number
  ): number {
    // Fallback if grid was not built yet (e.g. direct unit tests calling addBrick without rebuildSpatialGrid)
    if (!this.gridBuilt && this.brickCount > 0) {
      this.rebuildSpatialGrid();
    }
    let token = ++this.queryToken;
    if (token >= 0x7ffffff0) {
      this.queryStamp.fill(0);
      this.queryToken = 1;
      token = 1;
    }
    let outCount = 0;

    // 1. Dynamic / moving / ultra-large bricks (use bounding radius for dynamic or rotated bodies)
    const dynLen = this.largeBricks.length;
    for (let i = 0; i < dynLen; i++) {
      const b = this.largeBricks[i];
      if (!this.bActive[b]) continue;
      let ex = this.brickWorldHalfX(b);
      let ey = this.bHalfY[b];
      let ez = this.brickWorldHalfZ(b);
      if ((this.bFlags[b] & BF_DYNAMIC) || isRotatedBrick(this, b)) {
        const rad = Math.hypot(this.bHalfX[b], ey, this.bHalfZ[b]);
        ex = rad; ey = rad; ez = rad;
      }
      if (
        this.bPosX[b] + ex < minX || this.bPosX[b] - ex > maxX ||
        this.bPosY[b] + ey < minY || this.bPosY[b] - ey > maxY ||
        this.bPosZ[b] + ez < minZ || this.bPosZ[b] - ez > maxZ
      ) continue;
      if (this.queryStamp[b] !== token) {
        this.queryStamp[b] = token;
        outCount = this.pushQueryOut(outCount, b);
      }
    }

    // 2. Level 0: Fine 8-stud grid
    const cMinX = Math.floor(minX * GRID_INV_CELL);
    const cMaxX = Math.floor(maxX * GRID_INV_CELL);
    const cMinY = Math.floor(minY * GRID_INV_CELL);
    const cMaxY = Math.floor(maxY * GRID_INV_CELL);
    const cMinZ = Math.floor(minZ * GRID_INV_CELL);
    const cMaxZ = Math.floor(maxZ * GRID_INV_CELL);

    for (let cx = cMinX; cx <= cMaxX; cx++) {
      for (let cy = cMinY; cy <= cMaxY; cy++) {
        for (let cz = cMinZ; cz <= cMaxZ; cz++) {
          let node = this.gridHead[this.hashCell(cx, cy, cz)];
          while (node !== -1) {
            const b = this.gridBrick[node];
            if (this.bActive[b] && this.brickGridTier[b] === 1 && this.queryStamp[b] !== token) {
              this.queryStamp[b] = token;
              let ex = this.brickWorldHalfX(b);
              let ey = this.bHalfY[b];
              let ez = this.brickWorldHalfZ(b);
              if (isRotatedBrick(this, b)) {
                const rad = Math.hypot(this.bHalfX[b], ey, this.bHalfZ[b]);
                ex = rad; ey = rad; ez = rad;
              }
              if (
                this.bPosX[b] + ex >= minX && this.bPosX[b] - ex <= maxX &&
                this.bPosY[b] + ey >= minY && this.bPosY[b] - ey <= maxY &&
                this.bPosZ[b] + ez >= minZ && this.bPosZ[b] - ez <= maxZ
              ) {
                outCount = this.pushQueryOut(outCount, b);
              }
            }
            node = this.gridNext[node];
          }
        }
      }
    }

    // 3. Level 1: Coarse 32-stud grid
    if (this.gridLargeNodeCount > 0) {
      const lMinX = Math.floor(minX * GRID_INV_CELL_LARGE);
      const lMaxX = Math.floor(maxX * GRID_INV_CELL_LARGE);
      const lMinY = Math.floor(minY * GRID_INV_CELL_LARGE);
      const lMaxY = Math.floor(maxY * GRID_INV_CELL_LARGE);
      const lMinZ = Math.floor(minZ * GRID_INV_CELL_LARGE);
      const lMaxZ = Math.floor(maxZ * GRID_INV_CELL_LARGE);

      for (let cx = lMinX; cx <= lMaxX; cx++) {
        for (let cy = lMinY; cy <= lMaxY; cy++) {
          for (let cz = lMinZ; cz <= lMaxZ; cz++) {
            let node = this.gridLargeHead[this.hashLargeCell(cx, cy, cz)];
            while (node !== -1) {
              const b = this.gridLargeBrick[node];
              if (this.bActive[b] && this.brickGridTier[b] === 2 && this.queryStamp[b] !== token) {
                this.queryStamp[b] = token;
                let ex = this.brickWorldHalfX(b);
                let ey = this.bHalfY[b];
                let ez = this.brickWorldHalfZ(b);
                if (isRotatedBrick(this, b)) {
                  const rad = Math.hypot(this.bHalfX[b], ey, this.bHalfZ[b]);
                  ex = rad; ey = rad; ez = rad;
                }
                if (
                  this.bPosX[b] + ex >= minX && this.bPosX[b] - ex <= maxX &&
                  this.bPosY[b] + ey >= minY && this.bPosY[b] - ey <= maxY &&
                  this.bPosZ[b] + ez >= minZ && this.bPosZ[b] - ez <= maxZ
                ) {
                  outCount = this.pushQueryOut(outCount, b);
                }
              }
              node = this.gridLargeNext[node];
            }
          }
        }
      }
    }
    return outCount;
  }

  public syncBrickBehaviorLists(idx: number): void {
    if (idx < 0 || idx >= this.brickCount) return;
    const f = this.bFlags[idx];
    if ((f & BF_MOVING) && !this.inMovingBricks[idx]) {
      this.inMovingBricks[idx] = 1;
      this.movingBricks.push(idx);
    }
    if ((f & BF_VANISHING) && !this.inVanishingBricks[idx]) {
      this.inVanishingBricks[idx] = 1;
      this.vanishingBricks.push(idx);
    }
    if ((f & BF_SPLEEF) && !this.inSpleefBricks[idx]) {
      this.inSpleefBricks[idx] = 1;
      this.spleefBricks.push(idx);
    }
    if ((f & BF_FINISH) && !this.inFinishBricks[idx]) {
      this.inFinishBricks[idx] = 1;
      this.finishBricks.push(idx);
    }
    if (f & BF_DYNAMIC) {
      this.addDynamicBrickTrack(idx);
    } else {
      this.removeDynamicBrickTrack(idx);
    }
  }

  public markBrickMoving(idx: number): void {
    if (idx < 0 || idx >= this.brickCount) return;
    this.bFlags[idx] |= BF_MOVING;
    if (!this.inMovingBricks[idx]) {
      this.inMovingBricks[idx] = 1;
      this.movingBricks.push(idx);
    }
  }

  public setBrickMotion(idx: number, axis: number, amp: number, freq: number, phase = 0): void {
    if (idx < 0 || idx >= this.brickCount) return;
    this.markBrickMoving(idx);
    this.bMoveAxis[idx] = axis;
    this.bMoveAmp[idx] = amp;
    this.bMoveFreq[idx] = freq;
    this.bMovePhase[idx] = phase;
    if (this.gridBuilt) {
      this.updateBrickInGrid(idx);
    }
    this.physicsBackend?.setBrickKinematic?.(idx, true);
    this.markRenderStaticDirty();
  }

  public addSpawn(x: number, y: number, z: number, team = -1): void {
    if (this.spawnCount >= MAX_SPAWNS) return;
    const i = this.spawnCount++;
    this.spawnX[i] = x;
    this.spawnY[i] = y;
    this.spawnZ[i] = z;
    this.spawnTeam[i] = team;
  }

  public addCheckpoint(x: number, y: number, z: number): number {
    if (this.cpCount >= MAX_CHECKPOINTS) return -1;
    const i = this.cpCount++;
    this.cpX[i] = x;
    this.cpY[i] = y;
    this.cpZ[i] = z;
    return i;
  }

  public setCheckpointAt(idx: number, x: number, y: number, z: number): void {
    if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_CHECKPOINTS) return;
    this.cpX[idx] = x;
    this.cpY[idx] = y;
    this.cpZ[idx] = z;
    this.cpCount = Math.max(this.cpCount, idx + 1);
  }

  public spawnDebris(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    hx: number, hy: number, hz: number,
    r: number, g: number, b: number,
    mat: number = MAT_STUDDED,
    life = 7.5,
    param = 0
  ): number {
    let i = this.debrisCursor;
    for (let tries = 0; tries < MAX_DEBRIS; tries++) {
      const cand = (this.debrisCursor + tries) % MAX_DEBRIS;
      if (!this.dRagdollMask[cand] || !this.dActive[cand]) {
        i = cand;
        break;
      }
    }
    this.debrisCursor = (i + 1) % MAX_DEBRIS;
    if (!this.dActive[i]) this.debrisActiveCount++;
    this.dActive[i] = 1;
    this.dSleeping[i] = 0;
    this.dRagdollMask[i] = 0;
    this.dOwnerSlot[i] = -1;
    this.dSnapMisses[i] = 0;
    this.dPosX[i] = x;
    this.dPosY[i] = y;
    this.dPosZ[i] = z;
    this.dVelX[i] = vx;
    this.dVelY[i] = vy;
    this.dVelZ[i] = vz;
    const qo = i * 4;
    this.dQuat[qo] = 0;
    this.dQuat[qo + 1] = 0;
    this.dQuat[qo + 2] = 0;
    this.dQuat[qo + 3] = 1;
    this.dAngX[i] = (this.rand() - 0.5) * 10;
    this.dAngY[i] = (this.rand() - 0.5) * 10;
    this.dAngZ[i] = (this.rand() - 0.5) * 10;
    this.dHalfX[i] = hx;
    this.dHalfY[i] = hy;
    this.dHalfZ[i] = hz;
    this.dColR[i] = r;
    this.dColG[i] = g;
    this.dColB[i] = b;
    this.dMat[i] = mat;
    this.dParam[i] = param;
    this.dLife[i] = life;
    return i;
  }

  public addLobbySpawn(x: number, y: number, z: number): void {
    if (this.lobbySpawnCount >= MAX_SPAWNS) return;
    const i = this.lobbySpawnCount++;
    this.lobbySpawnX[i] = x;
    this.lobbySpawnY[i] = y;
    this.lobbySpawnZ[i] = z;
  }

  public isInDisasterLobby(x: number, y: number, z: number): boolean {
    return z >= 48 && y >= 22 && Math.abs(x) <= 16;
  }

  public isActiveDisaster(d: number): boolean {
    if (d <= DISASTER_NONE) return false;
    if (this.disasterType === d) return true;
    return this.disasterEvent === EVENT_DOUBLE_DISASTER && this.disasterType2 === d;
  }

  public isPlayerDisasterImmune(slot: number): boolean {
    if (this.mode !== MODE_DISASTER && !this.disasterModeEnabled) return false;
    if (this.mode === MODE_DISASTER && this.roundPhase !== 'active') return true;
    if (this.disasterPhase !== DISASTER_PHASE_ACTIVE) return true;
    if (this.pEliminated[slot] === 1) return true;
    return this.isInDisasterLobby(this.pPosX[slot], this.pPosY[slot], this.pPosZ[slot]);
  }

  public applyDisasterEventModifiers(): void {
    if (this.mode !== MODE_DISASTER && !this.disasterModeEnabled) return;
    const active = (this.mode === MODE_DISASTER ? this.roundPhase === 'active' : true) && this.disasterPhase === DISASTER_PHASE_ACTIVE;
    this.gravity = active && this.disasterEvent === EVENT_LOW_GRAVITY ? 27.0 : GRAVITY;
    const spd = active && this.disasterEvent === EVENT_TURBO_SPEED ? 26.0 : MOVE_SPEED;
    const jmp = active && this.disasterEvent === EVENT_TURBO_SPEED ? 31.0 : JUMP_VEL;
    this.pWalkSpeed.fill(spd);
    this.pJumpPower.fill(jmp);
  }

  public resetPlayerSlotDefaults(slot: number): void {
    if (slot < 0 || slot >= MAX_PLAYERS) return;
    this.pCustomScore[slot] = 0;
    this.pMaxHp[slot] = 100;
    this.pWalkSpeed[slot] = MOVE_SPEED;
    this.pJumpPower[slot] = JUMP_VEL;
  }

  public spawnPlayerAtLobby(slot: number, cb?: SimCallbacks): void {
    let sx = 0, sy = 27.6, sz = 60;
    if (this.lobbySpawnCount > 0) {
      const pick = slot % this.lobbySpawnCount;
      sx = this.lobbySpawnX[pick];
      sy = this.lobbySpawnY[pick];
      sz = this.lobbySpawnZ[pick];
    } else if (this.spawnCount > 0) {
      this.spawnPlayerAtMapSpawn(slot, cb);
      return;
    }
    this.pPosX[slot] = sx;
    this.pPosY[slot] = sy;
    this.pPosZ[slot] = sz;
    this.pVelX[slot] = 0;
    this.pVelY[slot] = 0;
    this.pVelZ[slot] = 0;
    this.pYaw[slot] = Math.PI;
    this.pHp[slot] = this.pMaxHp[slot];
    this.pAlive[slot] = 1;
    this.pGrounded[slot] = 0;
    this.pClimbing[slot] = 0;
    this.pSwimming[slot] = 0;
    this.pWaterSurfaceY[slot] = 0;
    this.pSwimLeapCd[slot] = 0;
    this.pCoyote[slot] = 0;
    this.pJumpBuf[slot] = 0;
    this.pRespawn[slot] = 0;
    this.pHitFlash[slot] = 0;
    this.pSpawnProtect[slot] = 0;
    this.pEmote[slot] = EMOTE_NONE;
    this.pEmoteTimer[slot] = 0;
    this.pSquashY[slot] = 1;
    this.pSwingTimer[slot] = 0;
    this.pLungeTimer[slot] = 0;
    this.pLastAttacker[slot] = -1;
    this.pStandingBrick[slot] = -1;
    this.pSeatedBrick[slot] = -1;
    this.pClimbBrick[slot] = -1;
    this.pClimbNormX[slot] = 0;
    this.pClimbNormZ[slot] = 0;
    this.pDebrisHitCooldown[slot] = 0;
    cb?.onPlayerSpawn?.(slot);
  }

  public spawnParticle(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    r: number, g: number, b: number,
    size: number, life: number,
    grav = 12.0
  ): void {
    const i = this.partCursor;
    this.partCursor = (i + 1) % MAX_PARTICLES;
    this.ptActive[i] = 1;
    this.ptPosX[i] = x;
    this.ptPosY[i] = y;
    this.ptPosZ[i] = z;
    this.ptVelX[i] = vx;
    this.ptVelY[i] = vy;
    this.ptVelZ[i] = vz;
    this.ptColR[i] = r;
    this.ptColG[i] = g;
    this.ptColB[i] = b;
    this.ptSize[i] = size;
    this.ptLife[i] = life;
    this.ptMaxLife[i] = life;
    this.ptGravity[i] = grav;
  }

  public spawnProjectile(
    type: number,
    owner: number,
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    timer: number
  ): number {
    const i = this.projCursor;
    this.projCursor = (i + 1) % MAX_PROJECTILES;
    this.prActive[i] = 1;
    this.prType[i] = type;
    this.prOwner[i] = owner;
    this.prPosX[i] = x;
    this.prPosY[i] = y;
    this.prPosZ[i] = z;
    this.prVelX[i] = vx;
    this.prVelY[i] = vy;
    this.prVelZ[i] = vz;
    this.prTimer[i] = timer;
    this.prDamage[i] = 0;
    this.prGravity[i] = -1;
    this.prBlastRadius[i] = 0;
    this.prColorIdx[i] = 0;
    return i;
  }

  public getCustomToolDef(toolId: number): CustomToolDef | null {
    if (toolId < TOOL_CUSTOM_BASE) return null;
    return this.customToolDefs[toolId - TOOL_CUSTOM_BASE] || null;
  }

  public isRangedTool(toolId: number): boolean {
    if (toolId === TOOL_ROCKET || toolId === TOOL_SLINGSHOT || toolId === TOOL_BOMB || toolId === TOOL_SNOWBALL) {
      return true;
    }
    const cdef = this.getCustomToolDef(toolId);
    return !!cdef && (cdef.kind === 'projectile' || cdef.kind === 'explosive' || cdef.kind === 'beam');
  }

  public getEquippedToolId(slotIdx: number): number {
    const tSlot = this.pToolSlot[slotIdx];
    if (tSlot <= 0) return TOOL_NONE;
    if (this.customTools) {
      return tSlot - 1 < this.customTools.length ? this.customTools[tSlot - 1] : TOOL_NONE;
    }
    const tools = MODE_TOOLS[this.mode];
    if (!tools || tSlot - 1 >= tools.length) return TOOL_NONE;
    return tools[tSlot - 1].id;
  }

  public spawnPlayerAtMapSpawn(slot: number, cb?: SimCallbacks): void {
    let sx = 0, sy = 4, sz = 0;
    if ((this.mode === MODE_OBBY || this.standalonePlace) && this.pCheckpoint[slot] >= 0 && this.pCheckpoint[slot] < this.cpCount) {
      const cp = this.pCheckpoint[slot];
      sx = this.cpX[cp];
      sy = this.cpY[cp] + 1.5;
      sz = this.cpZ[cp];
    } else if (this.spawnCount > 0) {
      // Match player team to spawnTeam in Doomspire or standalone places with team spawns
      let pick = slot % this.spawnCount;
      let useTeamSpawns = this.mode === MODE_DOOMSPIRE;
      if (!useTeamSpawns && this.mode === MODE_HUB && this.standalonePlace) {
        for (let k = 0; k < this.spawnCount; k++) {
          if (this.spawnTeam[k] >= 0) { useTeamSpawns = true; break; }
        }
      }
      if (useTeamSpawns) {
        const tm = this.pTeam[slot];
        for (let k = 0; k < this.spawnCount; k++) {
          if (this.spawnTeam[k] === tm) {
            pick = k;
            break;
          }
        }
      }
      sx = this.spawnX[pick] + (slot % 3 - 1) * 1.6;
      sy = this.spawnY[pick] + 1.2;
      sz = this.spawnZ[pick] + (Math.floor(slot / 3) - 0.5) * 1.6;
    }
    this.pPosX[slot] = sx;
    this.pPosY[slot] = sy;
    this.pPosZ[slot] = sz;
    this.pVelX[slot] = 0;
    this.pVelY[slot] = 0;
    this.pVelZ[slot] = 0;
    this.pHp[slot] = this.pMaxHp[slot];
    this.pAlive[slot] = 1;
    this.pGrounded[slot] = 0;
    this.pClimbing[slot] = 0;
    this.pSwimming[slot] = 0;
    this.pWaterSurfaceY[slot] = 0;
    this.pSwimLeapCd[slot] = 0;
    this.pCoyote[slot] = 0;
    this.pJumpBuf[slot] = 0;
    this.pRespawn[slot] = 0;
    this.pHitFlash[slot] = 0;
    this.pSpawnProtect[slot] = (this.mode === MODE_SFOTH || this.mode === MODE_DOOMSPIRE) ? SPAWN_PROTECT_DURATION : 0;
    this.pEmote[slot] = EMOTE_NONE;
    this.pEmoteTimer[slot] = 0;
    this.pSquashY[slot] = 1;
    this.pSwingTimer[slot] = 0;
    this.pLungeTimer[slot] = 0;
    this.pLastAttacker[slot] = -1;
    this.pStandingBrick[slot] = -1;
    this.pSeatedBrick[slot] = -1;
    this.pClimbBrick[slot] = -1;
    this.pClimbNormX[slot] = 0;
    this.pClimbNormZ[slot] = 0;
    this.pSeatCooldown[slot] = 0;
    // Auto-equip slot 1 in combat/spleef modes
    if (this.mode === MODE_SFOTH || this.mode === MODE_DOOMSPIRE || this.mode === MODE_SPLEEF) {
      this.pToolSlot[slot] = 1;
    }
    cb?.onPlayerSpawn?.(slot);
  }

  public killPlayer(slot: number, attacker: number, cb?: SimCallbacks, isClient = false): void {
    if (!this.pAlive[slot]) return;
    this.pAlive[slot] = 0;
    this.pHp[slot] = 0;
    this.pRespawn[slot] = 3.0;
    this.pStandingBrick[slot] = -1;
    this.pSeatedBrick[slot] = -1;
    this.pClimbBrick[slot] = -1;
    this.pClimbNormX[slot] = 0;
    this.pClimbNormZ[slot] = 0;
    this.pSeatCooldown[slot] = 0.5;
    this.pSwimming[slot] = 0;
    this.pWaterSurfaceY[slot] = 0;
    this.pSwimLeapCd[slot] = 0;
    this.pSpawnProtect[slot] = 0;
    this.pEmote[slot] = EMOTE_NONE;
    this.pEmoteTimer[slot] = 0;

    const killer = attacker >= 0 ? attacker : (this.simTime - this.pLastHitTime[slot] < 5.0 ? this.pLastAttacker[slot] : -1);
    if (!isClient) {
      // Credit KO if recent attacker
      if (killer >= 0 && killer !== slot && killer < MAX_PLAYERS) {
        this.pKos[killer]++;
        this.pRoundKos[killer]++;
        cb?.onKillFeed?.(slot, killer);
        cb?.onPlayerKo?.(killer, slot);
      }

      // Elimination rules for survival modes
      if (this.mode === MODE_SPLEEF || (this.mode === MODE_DISASTER && this.roundPhase === 'active' && this.disasterPhase === DISASTER_PHASE_ACTIVE)) {
        this.pEliminated[slot] = 1;
      } else if (this.mode === MODE_DOOMSPIRE) {
        const tm = this.pTeam[slot];
        if (tm >= 0 && tm < 4 && !this.teamSpawnAlive[tm]) {
          this.pEliminated[slot] = 1;
        }
      }
    }

    const px = this.pPosX[slot];
    const py = this.pPosY[slot];
    const pz = this.pPosZ[slot];
    // On online clients, do NOT spawn local Rapier bodies or mutate debris slots; the authoritative server replicates the ragdoll.
    if (!isClient) {
      // 6-part R6 ragdoll (when Rapier backend is active) or classic brick-scatter death burst
      const usedRagdoll = this.physicsBackend?.spawnPlayerRagdoll?.(this, slot) ?? false;
      if (!usedRagdoll) {
        const look = this.pLook[slot];
        const lc = look ? look.colors : null;
        const ws = look ? look.w : 1;
        const hs = look ? look.h : 1;
        const parts: Array<[number, number, number, number, number, number]> = [
          [0, 4.2 * hs, 0, 0.55 * ws, 0.55 * hs, 0.55 * ws], // head
          [0, 2.7 * hs, 0, 0.95 * ws, 0.95 * hs, 0.48 * ws], // torso
          [-1.3 * ws, 2.7 * hs, 0, 0.45 * ws, 0.95 * hs, 0.45 * ws], // L arm
          [1.3 * ws, 2.7 * hs, 0, 0.45 * ws, 0.95 * hs, 0.45 * ws], // R arm
          [-0.48 * ws, 0.95 * hs, 0, 0.45 * ws, 0.95 * hs, 0.45 * ws], // L leg
          [0.48 * ws, 0.95 * hs, 0, 0.45 * ws, 0.95 * hs, 0.45 * ws], // R leg
        ];
        const avOff = slot * AVATAR_BYTES;
        const limbCols = [
          getBrickRGB(lc && lc[0] >= 0 ? lc[0] : this.pAvatar[avOff + 0]),
          getBrickRGB(lc && lc[1] >= 0 ? lc[1] : this.pAvatar[avOff + 1]),
          getBrickRGB(lc && lc[2] >= 0 ? lc[2] : this.pAvatar[avOff + 2]),
          getBrickRGB(lc && lc[3] >= 0 ? lc[3] : this.pAvatar[avOff + 3]),
          getBrickRGB(lc && lc[4] >= 0 ? lc[4] : this.pAvatar[avOff + 4]),
          getBrickRGB(lc && lc[5] >= 0 ? lc[5] : this.pAvatar[avOff + 5]),
        ];
        const faceId = this.pAvatar[avOff + 6] || 0;
        const showCustomShirt = this.pHasCustomTShirt[slot] && !(look && look.hideShirt);
        const tshirtId = this.pHasCustomTShirt[slot] || (look && look.hideShirt) ? 0 : (this.pAvatar[avOff + 8] || 0);
        const yaw = this.pYaw[slot] || 0;
        const cy = Math.cos(yaw), sy = Math.sin(yaw);
        const qy = Math.sin(yaw * 0.5), qw = Math.cos(yaw * 0.5);
        for (let k = 0; k < 6; k++) {
          const p = parts[k];
          const ang = this.rand() * Math.PI * 2;
          const spd = 6 + this.rand() * 10;
          const col = limbCols[k];
          const rx = p[0] * cy + p[2] * sy;
          const rz = -p[0] * sy + p[2] * cy;
          const mat = k === 0 ? MAT_HEAD : (k === 1 && (showCustomShirt || tshirtId > 0) ? MAT_TSHIRT : MAT_SMOOTH);
          const prm = k === 0 ? faceId : (k === 1 ? (showCustomShirt ? 255 : tshirtId) : 0);
          const dIdx = this.spawnDebris(
            px + rx, py + p[1], pz + rz,
            Math.cos(ang) * spd, 8 + this.rand() * 10, Math.sin(ang) * spd,
            p[3], p[4], p[5],
            col[0], col[1], col[2],
            mat, 5.5, prm
          );
          const qo = dIdx * 4;
          this.dQuat[qo] = 0; this.dQuat[qo + 1] = qy; this.dQuat[qo + 2] = 0; this.dQuat[qo + 3] = qw;
          if (k === 0 || k === 1) this.dOwnerSlot[dIdx] = slot;
        }
      }
    }
    for (let p = 0; p < 14; p++) {
      const ang = this.rand() * Math.PI * 2;
      const spd = 4 + this.rand() * 12;
      this.spawnParticle(
        px, py + 2.5, pz,
        Math.cos(ang) * spd, 4 + this.rand() * 10, Math.sin(ang) * spd,
        1.0, 0.35, 0.15, 0.45, 0.65
      );
    }
    cb?.onSfx?.(SFX_OOF, px, py, pz);
    cb?.onPlayerDied?.(slot, killer);
  }

  public spawnNpc(x: number, y: number, z: number, param: number, colorIdx: number): number {
    if (this.npcCount >= MAX_NPCS) return -1;
    const n = this.npcCount++;
    const cfg = decodeNpcParam(param);
    this.nActive[n] = 1;
    this.nMode[n] = cfg.mode;
    this.nColor[n] = colorIdx;
    this.nMaxHp[n] = cfg.hp;
    this.nDamage[n] = cfg.damage;
    this.nSpeed[n] = cfg.speed;
    this.nHomeX[n] = x; this.nHomeY[n] = y; this.nHomeZ[n] = z;
    this.respawnNpc(n);
    return n;
  }

  public respawnNpc(n: number): void {
    this.nPosX[n] = this.nHomeX[n]; this.nPosY[n] = this.nHomeY[n]; this.nPosZ[n] = this.nHomeZ[n];
    this.nVelX[n] = 0; this.nVelY[n] = 0; this.nVelZ[n] = 0;
    this.nGoalX[n] = this.nHomeX[n]; this.nGoalZ[n] = this.nHomeZ[n];
    this.nHp[n] = this.nMaxHp[n];
    this.nRespawn[n] = 0; this.nSwing[n] = 0; this.nCooldown[n] = 0; this.nHitFlash[n] = 0;
    this.nRetarget[n] = 1 + n * 0.37;
  }

  /** Server-side NPC damage + knockback (kx/kz horizontal impulse). */
  public damageNpc(n: number, dmg: number, kx: number, ky: number, kz: number, cb?: SimCallbacks): void {
    if (!this.nActive[n] || this.nHp[n] <= 0) return;
    this.nHp[n] -= dmg;
    this.nHitFlash[n] = 0.18;
    this.nVelX[n] += kx; this.nVelY[n] += ky; this.nVelZ[n] += kz;
    this.nGrounded[n] = 0;
    if (this.nHp[n] <= 0) {
      this.nHp[n] = 0;
      this.nRespawn[n] = NPC_RESPAWN_SEC;
      cb?.onSfx?.(SFX_OOF, this.nPosX[n], this.nPosY[n] + 2.5, this.nPosZ[n]);
      for (let k = 0; k < 10; k++) {
        this.spawnParticle(
          this.nPosX[n], this.nPosY[n] + 2.6, this.nPosZ[n],
          (this.rand() - 0.5) * 16, 6 + this.rand() * 10, (this.rand() - 0.5) * 16,
          0.85, 0.85, 0.88, 0.45, 0.5
        );
      }
    }
  }

  /** Melee sphere vs NPCs (sword / custom melee). Knockback along yaw. */
  public hitNpcsInSphere(hx: number, hy: number, hz: number, reach: number, dmg: number, yaw: number, push: number, cb?: SimCallbacks): void {
    const r2 = reach * reach;
    for (let n = 0; n < this.npcCount; n++) {
      if (!this.nActive[n] || this.nHp[n] <= 0) continue;
      const dx = this.nPosX[n] - hx, dy = (this.nPosY[n] + 2.2) - hy, dz = this.nPosZ[n] - hz;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        this.damageNpc(n, dmg, Math.sin(yaw) * push, push * 0.55, Math.cos(yaw) * push, cb);
      }
    }
  }

  public markTeamSpawnDestroyed(brickIdx: number, cb?: SimCallbacks): void {
    if (brickIdx < 0 || brickIdx >= this.brickCount) return;
    if (!(this.bFlags[brickIdx] & BF_TEAM_SPAWN)) return;
    const tm = this.bParam[brickIdx];
    if (tm >= 0 && tm < 4 && this.teamSpawnAlive[tm]) {
      this.teamSpawnAlive[tm] = 0;
      const teamNames = ['Red', 'Blue', 'Yellow', 'Green'];
      cb?.onAnnouncement?.(`${teamNames[tm]} Tower Spawn Destroyed!`);
    }
  }

  /**
   * Generic, zero-allocation structural connectivity BFS.
   * Given bricks that were just unanchored, finds any neighboring anchored BF_DESTRUCTIBLE
   * components that no longer have a path to an indestructible BF_SOLID foundation and
   * unanchors them so upper floors/structures collapse naturally under Rapier3D gravity.
   */
  public collapseUnsupportedBricks(unanchoredList: Int32Array, unanchoredCount: number): number {
    if (unanchoredCount <= 0) return 0;
    const SUPPORT_EPS = 0.45;
    const MAX_COMP = this.supportQueue.length;

    let seedTok = ++this.supportSeedToken;
    if (seedTok >= 0x7ffffff0) {
      this.supportSeedStamp.fill(0);
      this.supportSeedToken = 1;
      seedTok = 1;
    }

    // 1. Gather unique still-anchored BF_DESTRUCTIBLE neighbors of every newly unanchored brick
    let seedCount = 0;
    const seeds = this.supportSeeds;
    for (let u = 0; u < unanchoredCount; u++) {
      const bi = unanchoredList[u];
      const bx = this.bPosX[bi];
      const by = this.bPosY[bi];
      const bz = this.bPosZ[bi];
      const bhx = this.brickWorldHalfX(bi) + SUPPORT_EPS;
      const bhy = this.bHalfY[bi] + SUPPORT_EPS;
      const bhz = this.brickWorldHalfZ(bi) + SUPPORT_EPS;
      const cnt = this.querySpatialAABB(bx - bhx, by - bhy, bz - bhz, bx + bhx, by + bhy, bz + bhz);
      for (let q = 0; q < cnt; q++) {
        const nb = this.queryOut[q];
        if (!this.bActive[nb]) continue;
        const nfl = this.bFlags[nb];
        if (!(nfl & BF_SOLID) || !(nfl & BF_DESTRUCTIBLE) || (nfl & BF_DYNAMIC)) continue;
        if (this.supportSeedStamp[nb] === seedTok) continue;
        if (
          Math.abs(this.bPosX[nb] - bx) > bhx + this.brickWorldHalfX(nb) ||
          Math.abs(this.bPosY[nb] - by) > bhy + this.bHalfY[nb] ||
          Math.abs(this.bPosZ[nb] - bz) > bhz + this.brickWorldHalfZ(nb)
        ) continue;
        this.supportSeedStamp[nb] = seedTok;
        if (seedCount < seeds.length) {
          seeds[seedCount++] = nb;
        }
      }
    }

    if (seedCount === 0) return 0;

    // 2. For each unverified seed, BFS over anchored solid bricks to check foundation reachability
    let collapsed = 0;
    const queue = this.supportQueue;
    let checkedTok = ++this.supportSeedToken;
    if (checkedTok >= 0x7ffffff0) {
      this.supportSeedStamp.fill(0);
      this.supportSeedToken = 1;
      checkedTok = 1;
    }

    for (let s = 0; s < seedCount; s++) {
      const start = seeds[s];
      if (!this.bActive[start]) continue;
      const sfl = this.bFlags[start];
      if (!(sfl & BF_DESTRUCTIBLE) || (sfl & BF_DYNAMIC)) continue;
      if (this.supportSeedStamp[start] === checkedTok) continue;

      let compTok = ++this.supportToken;
      if (compTok >= 0x7ffffff0) {
        this.supportStamp.fill(0);
        this.supportToken = 1;
        compTok = 1;
      }

      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = start;
      this.supportStamp[start] = compTok;
      let supported = false;

      while (qHead < qTail && !supported) {
        const cur = queue[qHead++];
        const cx = this.bPosX[cur];
        const cy = this.bPosY[cur];
        const cz = this.bPosZ[cur];
        const chx = this.brickWorldHalfX(cur) + SUPPORT_EPS;
        const chy = this.bHalfY[cur] + SUPPORT_EPS;
        const chz = this.brickWorldHalfZ(cur) + SUPPORT_EPS;
        const cnt = this.querySpatialAABB(cx - chx, cy - chy, cz - chz, cx + chx, cy + chy, cz + chz);
        for (let q = 0; q < cnt; q++) {
          const nb = this.queryOut[q];
          if (nb === cur || !this.bActive[nb]) continue;
          const nfl = this.bFlags[nb];
          if (!(nfl & BF_SOLID) || (nfl & BF_DYNAMIC)) continue;
          if (
            Math.abs(this.bPosX[nb] - cx) > chx + this.brickWorldHalfX(nb) ||
            Math.abs(this.bPosY[nb] - cy) > chy + this.bHalfY[nb] ||
            Math.abs(this.bPosZ[nb] - cz) > chz + this.brickWorldHalfZ(nb)
          ) continue;
          // Any indestructible anchored solid brick grounds the entire component
          if (!(nfl & BF_DESTRUCTIBLE)) {
            supported = true;
            break;
          }
          if (this.supportStamp[nb] !== compTok) {
            this.supportStamp[nb] = compTok;
            if (qTail >= MAX_COMP) {
              // Huge mega-structure safety cap: treat as supported to bound CPU time
              supported = true;
              break;
            }
            queue[qTail++] = nb;
          }
        }
      }

      if (supported) {
        for (let k = 0; k < qTail; k++) {
          this.supportSeedStamp[queue[k]] = checkedTok;
        }
      } else {
        for (let k = 0; k < qTail; k++) {
          const b = queue[k];
          this.supportSeedStamp[b] = checkedTok;
          this.breakJointsForBrick(b);
          this.setBrickAnchored(b, false);
          collapsed++;
        }
      }
    }

    return collapsed;
  }

  public triggerExplosion(
    ex: number, ey: number, ez: number,
    radius: number,
    owner: number,
    cb?: SimCallbacks
  ): number {
    let detached = 0;
    const r2 = radius * radius;
    this.cameraTrauma = Math.min(1.0, this.cameraTrauma + 0.45);
    cb?.onSfx?.(SFX_EXPLOSION, ex, ey, ez);

    // Bright orange/yellow classic explosion burst particles
    for (let i = 0; i < 24; i++) {
      const a1 = this.rand() * Math.PI * 2;
      const a2 = (this.rand() - 0.3) * Math.PI;
      const spd = 8 + this.rand() * 20;
      const isCore = i < 10;
      this.spawnParticle(
        ex, ey, ez,
        Math.cos(a1) * Math.cos(a2) * spd,
        Math.abs(Math.sin(a2)) * spd + 5,
        Math.sin(a1) * Math.cos(a2) * spd,
        1.0, isCore ? 0.85 : 0.35, isCore ? 0.2 : 0.08,
        isCore ? 1.15 : 0.75, 0.55 + this.rand() * 0.35
      );
    }

    // Blast destructible bricks: unanchor BF_DESTRUCTIBLE into real Rapier3D dynamic bodies;
    // keep BF_SPLEEF-only tiles using quick disappearing debris.
    const pad = radius + 6.0;
    const hitCount = this.querySpatialAABB(ex - pad, ey - pad, ez - pad, ex + pad, ey + pad, ez + pad);
    // Copy hit indices into a dedicated pre-allocated scratch buffer before iterating:
    // setBrickAnchored() -> physicsBackend.streamStaticCollidersInAABB() and cb?.onBrickDestroyed
    // can reentrantly invoke querySpatialAABB() and overwrite this.queryOut mid-loop.
    if (hitCount > this.explosionQueryScratch.length) {
      let nextLen = this.explosionQueryScratch.length;
      while (nextLen < hitCount && nextLen < MAX_BRICKS) nextLen = Math.min(MAX_BRICKS, nextLen * 2);
      this.explosionQueryScratch = new Uint16Array(nextLen);
    }
    const explosionHits = this.explosionQueryScratch;
    for (let q = 0; q < hitCount; q++) {
      explosionHits[q] = this.queryOut[q];
    }
    const rapierReady = !!this.physicsBackend?.isReady();
    let unanchoredCount = 0;
    for (let q = 0; q < hitCount; q++) {
      const i = explosionHits[q];
      if (!this.bActive[i]) continue;
      const flags = this.bFlags[i];
      if (!(flags & (BF_DESTRUCTIBLE | BF_SPLEEF))) continue;
      const bx = this.bPosX[i];
      const by = this.bPosY[i];
      const bz = this.bPosZ[i];
      const whx = this.brickWorldHalfX(i);
      const why = this.bHalfY[i];
      const whz = this.brickWorldHalfZ(i);
      const nearX = clamp(ex, bx - whx, bx + whx);
      const nearY = clamp(ey, by - why, by + why);
      const nearZ = clamp(ez, bz - whz, bz + whz);
      const ndx = ex - nearX;
      const ndy = ey - nearY;
      const ndz = ez - nearZ;
      if (ndx * ndx + ndy * ndy + ndz * ndz <= r2) {
        const dx = bx - ex;
        const dy = by - ey;
        const dz = bz - ez;
        const d2 = dx * dx + dy * dy + dz * dz;
        const reach = radius + Math.max(whx, why, whz);
        // Spleef-only tiles or environments without Rapier3D WASM fall back to lightweight debris
        if (((flags & BF_SPLEEF) && !(flags & BF_DESTRUCTIBLE)) || !rapierReady) {
          this.setBrickActive(i, 0);
          cb?.onBrickDestroyed?.(i, owner);
          detached++;
          const dist = Math.sqrt(d2) || 0.5;
          const imp = (1 - Math.min(1, dist / (reach + 1))) * 32 + 9;
          this.spawnDebris(
            this.bPosX[i], this.bPosY[i], this.bPosZ[i],
            (dx / dist) * imp + (this.rand() - 0.5) * 6,
            Math.max(5, (dy / dist) * imp + 12),
            (dz / dist) * imp + (this.rand() - 0.5) * 6,
            whx, this.bHalfY[i], whz,
            this.bColR[i], this.bColG[i], this.bColB[i],
            this.bMat[i], 8.0
          );
          if (flags & BF_TEAM_SPAWN) {
            this.markTeamSpawnDestroyed(i, cb);
          }
          continue;
        }
        // Real-physics unanchoring for BF_DESTRUCTIBLE bricks (never vanish into fake 8s debris)
        if (!(flags & BF_DYNAMIC)) {
          this.breakJointsForBrick(i);
          this.setBrickAnchored(i, false);
          cb?.onBrickDestroyed?.(i, owner);
          detached++;
          if (unanchoredCount < this.explodedUnanchored.length) {
            this.explodedUnanchored[unanchoredCount++] = i;
          }
        }
        // Direct blast on a team spawn destroys it even if it was already unanchored by collapse
        if (flags & BF_TEAM_SPAWN) {
          this.markTeamSpawnDestroyed(i, cb);
        }
      }
    }

    // Structural-support collapse: unanchor any disconnected upper floors/islands
    if (unanchoredCount > 0) {
      detached += this.collapseUnsupportedBricks(this.explodedUnanchored, unanchoredCount);
    }

    // Ensure Rapier3D world is synced with newly unanchored bodies, then apply radial blast impulse & torque
    if (rapierReady && this.physicsBackend) {
      this.physicsBackend.ensureSynced?.(this);
      this.physicsBackend.applyExplosion(this, ex, ey, ez, radius, 650, cb);
    }

    // Blast nearby NPCs
    for (let n = 0; n < this.npcCount; n++) {
      if (!this.nActive[n] || this.nHp[n] <= 0) continue;
      const dx = this.nPosX[n] - ex, dy = (this.nPosY[n] + 2.2) - ey, dz = this.nPosZ[n] - ez;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2 * 1.15) {
        const dist = Math.sqrt(d2) || 0.5;
        const falloff = 1 - Math.min(1, dist / (radius * 1.1));
        this.damageNpc(n, falloff * 78, (dx / dist) * falloff * 28, Math.max(10, falloff * 24), (dz / dist) * falloff * 28, cb);
      }
    }

    // Blast nearby players
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!this.pConnected[i] || !this.pAlive[i]) continue;
      if (this.isPlayerDisasterImmune(i) || this.pSpawnProtect[i] > 0) continue;
      const dx = this.pPosX[i] - ex;
      const dy = (this.pPosY[i] + 2.2) - ey;
      const dz = this.pPosZ[i] - ez;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2 * 1.15) {
        const dist = Math.sqrt(d2) || 0.5;
        const falloff = 1 - Math.min(1, dist / (radius * 1.1));
        const dmg = i === owner ? falloff * 24 : falloff * 78;
        const friendlyFireBlocked =
          owner >= 0 &&
          i !== owner &&
          (this.mode === MODE_DOOMSPIRE || this.teamDamageDisabled) &&
          this.pTeam[i] === this.pTeam[owner];
        const pvpBlocked = owner >= 0 && this.pvpDisabled;
        if (!friendlyFireBlocked && !pvpBlocked) {
          this.pVelX[i] += (dx / dist) * falloff * 28;
          this.pVelY[i] += Math.max(10, falloff * 24);
          this.pVelZ[i] += (dz / dist) * falloff * 28;
          this.pHitFlash[i] = 0.2;
          if (i !== owner && owner >= 0) {
            this.pLastAttacker[i] = owner;
            this.pLastHitTime[i] = this.simTime;
          }
          if (this.mode !== MODE_HUB || this.standalonePlace) {
            this.pHp[i] -= dmg;
            if (this.pHp[i] <= 0) {
              this.killPlayer(i, owner, cb);
            }
          }
        }
      }
    }
    return detached;
  }

  public usePlayerTool(slot: number, isLunge: boolean, cb?: SimCallbacks, isClient = false): void {
    if (!this.pAlive[slot] || this.pCooldown[slot] > 0) return;
    const tool = this.getEquippedToolId(slot);
    if (tool === TOOL_NONE) return;
    if (this.pSpawnProtect[slot] > 0) this.pSpawnProtect[slot] = 0;
    if (this.pEmote[slot] !== EMOTE_NONE) {
      this.pEmote[slot] = EMOTE_NONE;
      this.pEmoteTimer[slot] = 0;
    }
    cb?.onPlayerToolUse?.(slot, tool);

    const px = this.pPosX[slot];
    const py = this.pPosY[slot];
    const pz = this.pPosZ[slot];
    const yaw = this.pYaw[slot];
    const pitch = clamp(this.pPitch[slot], -1.25, 1.25);
    const cosP = Math.cos(pitch);
    const fx = Math.sin(yaw) * cosP;
    const fy = Math.sin(pitch);
    const fz = Math.cos(yaw) * cosP;

    if (tool === TOOL_SWORD) {
      this.pSwingTimer[slot] = 0.28;
      if (isLunge && this.pLungeTimer[slot] <= 0) {
        this.pLungeTimer[slot] = 0.55;
        this.pCooldown[slot] = 0.42;
        // Classic Linked Sword upward+forward lunge boost!
        this.pVelX[slot] += Math.sin(yaw) * 20;
        this.pVelZ[slot] += Math.cos(yaw) * 20;
        if (!this.pGrounded[slot]) {
          this.pVelY[slot] = Math.max(this.pVelY[slot], 11);
        }
        cb?.onSfx?.(SFX_LUNGE, px, py + 2.5, pz, slot);
      } else {
        this.pCooldown[slot] = 0.24;
        cb?.onSfx?.(SFX_SLASH, px, py + 2.5, pz, slot);
      }
      // Melee hitbox check in front of player (authoritative server/solo only)
      if (!isClient) {
        const reach = isLunge ? 5.6 : 4.4;
        const dmg = isLunge ? 48 : 26;
        const hx = px + Math.sin(yaw) * 2.1;
        const hy = py + 2.4;
        const hz = pz + Math.cos(yaw) * 2.1;
        this.hitNpcsInSphere(hx, hy, hz, reach, dmg, yaw, isLunge ? 18 : 11, cb);
        for (let j = 0; j < MAX_PLAYERS; j++) {
          if (this.mode === MODE_DISASTER || this.pvpDisabled) break;
          if (j === slot || !this.pConnected[j] || !this.pAlive[j] || this.pSpawnProtect[j] > 0) continue;
          if ((this.mode === MODE_DOOMSPIRE || this.teamDamageDisabled) && this.pTeam[j] === this.pTeam[slot]) continue;
          const dx = this.pPosX[j] - hx;
          const dy = (this.pPosY[j] + 2.2) - hy;
          const dz = this.pPosZ[j] - hz;
          if (dx * dx + dy * dy + dz * dz <= reach * reach) {
            this.pHitFlash[j] = 0.18;
            this.pLastAttacker[j] = slot;
            this.pLastHitTime[j] = this.simTime;
            this.pVelX[j] += Math.sin(yaw) * (isLunge ? 18 : 11);
            this.pVelY[j] += isLunge ? 11 : 6;
            this.pVelZ[j] += Math.cos(yaw) * (isLunge ? 18 : 11);
            const hitstop = isLunge ? 0.045 : 0.025;
            this.hitstopTimer = Math.max(this.hitstopTimer, hitstop);
            this.pHitstopTimer[slot] = Math.max(this.pHitstopTimer[slot], hitstop);
            this.pHitstopTimer[j] = Math.max(this.pHitstopTimer[j], hitstop);
            for (let k = 0; k < 6; k++) {
              this.spawnParticle(
                this.pPosX[j], this.pPosY[j] + 2.6, this.pPosZ[j],
                (this.rand() - 0.5) * 14, 4 + this.rand() * 8, (this.rand() - 0.5) * 14,
                1.0, 0.92, 0.35, 0.32, 0.32
              );
            }
            if ((this.mode !== MODE_HUB || this.standalonePlace) && !this.pvpDisabled) {
              this.pHp[j] -= dmg;
              if (this.pHp[j] <= 0) {
                this.killPlayer(j, slot, cb);
              }
            }
          }
        }
      }
    } else if (tool === TOOL_ROCKET) {
      this.pCooldown[slot] = 1.15;
      this.pSwingTimer[slot] = 0.2;
      const spd = 56;
      const sx = px + fx * 1.55, sy = py + 3.0 + fy * 1.55, sz = pz + fz * 1.55;
      const vx = fx * spd, vy = fy * spd, vz = fz * spd;
      if (isClient) {
        cb?.onLocalProjectilePred?.(PROJ_ROCKET, slot, sx, sy, sz, vx, vy, vz, 4.0);
      } else {
        this.spawnProjectile(PROJ_ROCKET, slot, sx, sy, sz, vx, vy, vz, 4.0);
      }
      cb?.onSfx?.(SFX_ROCKET, px, py + 2.8, pz, slot);
    } else if (tool === TOOL_SLINGSHOT) {
      this.pCooldown[slot] = 0.28;
      this.pSwingTimer[slot] = 0.15;
      const spd = 62;
      const sx = px + fx * 1.45, sy = py + 3.0 + fy * 1.45, sz = pz + fz * 1.45;
      const vx = fx * spd, vy = fy * spd + 5.0 * cosP, vz = fz * spd;
      if (isClient) {
        cb?.onLocalProjectilePred?.(PROJ_PELLET, slot, sx, sy, sz, vx, vy, vz, 3.0);
      } else {
        this.spawnProjectile(PROJ_PELLET, slot, sx, sy, sz, vx, vy, vz, 3.0);
      }
      cb?.onSfx?.(SFX_SLINGSHOT, px, py + 2.8, pz, slot);
    } else if (tool === TOOL_BOMB) {
      this.pCooldown[slot] = 2.0;
      this.pSwingTimer[slot] = 0.2;
      const sx = px + fx * 1.8, sy = py + 2.4, sz = pz + fz * 1.8;
      const vx = fx * 16, vy = 11, vz = fz * 16;
      if (isClient) {
        cb?.onLocalProjectilePred?.(PROJ_BOMB, slot, sx, sy, sz, vx, vy, vz, 2.1);
      } else {
        this.spawnProjectile(PROJ_BOMB, slot, sx, sy, sz, vx, vy, vz, 2.1);
      }
      cb?.onSfx?.(SFX_SLINGSHOT, px, py + 2.4, pz, slot);
    } else if (tool === TOOL_SNOWBALL) {
      this.pCooldown[slot] = 0.25;
      this.pSwingTimer[slot] = 0.16;
      const spd = 68;
      const sx = px + fx * 1.45, sy = py + 3.0 + fy * 1.45, sz = pz + fz * 1.45;
      const vx = fx * spd, vy = fy * spd + 3.2 * cosP, vz = fz * spd;
      if (isClient) {
        cb?.onLocalProjectilePred?.(PROJ_SNOWBALL, slot, sx, sy, sz, vx, vy, vz, 2.6);
      } else {
        this.spawnProjectile(PROJ_SNOWBALL, slot, sx, sy, sz, vx, vy, vz, 2.6);
      }
      cb?.onSfx?.(SFX_SLINGSHOT, px, py + 2.8, pz, slot);
    } else if (tool >= TOOL_CUSTOM_BASE) {
      const def = this.getCustomToolDef(tool);
      if (!def) return;
      const sfxId = CUSTOM_SFX_MAP[def.sfx] ?? SFX_SLASH;
      const col = getBrickRGB(def.colorIdx);
      const dmg = clampFinite(def.damage, 0, 200, 0);
      this.pCooldown[slot] = clampFinite(def.cooldown, 0.1, 10, 0.5);
      this.pSwingTimer[slot] = def.kind === 'melee' ? 0.28 : 0.16;

      if (def.kind === 'melee') {
        if (isLunge && this.pLungeTimer[slot] <= 0) {
          this.pLungeTimer[slot] = 0.5;
          this.pVelX[slot] += Math.sin(yaw) * 18;
          this.pVelZ[slot] += Math.cos(yaw) * 18;
        }
        cb?.onSfx?.(sfxId, px, py + 2.5, pz, slot);
        if (!isClient && dmg > 0) {
          const reach = clampFinite(def.range, 2, 16, 6);
          const hx = px + Math.sin(yaw) * 2.2;
          const hy = py + 2.4;
          const hz = pz + Math.cos(yaw) * 2.2;
          this.hitNpcsInSphere(hx, hy, hz, reach, dmg, yaw, 14, cb);
          for (let j = 0; j < MAX_PLAYERS; j++) {
            if (this.mode === MODE_DISASTER || this.pvpDisabled) break;
            if (j === slot || !this.pConnected[j] || !this.pAlive[j] || this.pSpawnProtect[j] > 0) continue;
            if ((this.mode === MODE_DOOMSPIRE || this.teamDamageDisabled) && this.pTeam[j] === this.pTeam[slot]) continue;
            const dx = this.pPosX[j] - hx, dy = (this.pPosY[j] + 2.2) - hy, dz = this.pPosZ[j] - hz;
            if (dx * dx + dy * dy + dz * dz <= reach * reach) {
              this.pHitFlash[j] = 0.18;
              this.pLastAttacker[j] = slot;
              this.pLastHitTime[j] = this.simTime;
              this.pVelX[j] += Math.sin(yaw) * 14;
              this.pVelY[j] += 7;
              this.pVelZ[j] += Math.cos(yaw) * 14;
              if ((this.mode !== MODE_HUB || this.standalonePlace) && !this.pvpDisabled) {
                this.pHp[j] -= dmg;
                if (this.pHp[j] <= 0) this.killPlayer(j, slot, cb);
              }
            }
          }
        }
      } else if (def.kind === 'beam') {
        const range = clampFinite(def.range, 10, 400, 100);
        const mx0 = px + fx * 1.5, my0 = py + 3.0 + fy * 1.5, mz0 = pz + fz * 1.5;
        const bHitIdx = this.raycastBrickHit(mx0, my0, mz0, fx, fy, fz, range, false);
        let bestD = bHitIdx >= 0 ? this.rayHitT : range;
        let hitP = -1;
        if (!this.pvpDisabled && this.mode !== MODE_DISASTER) {
          for (let j = 0; j < MAX_PLAYERS; j++) {
            if (j === slot || !this.pConnected[j] || !this.pAlive[j]) continue;
            if ((this.mode === MODE_DOOMSPIRE || this.teamDamageDisabled) && this.pTeam[j] === this.pTeam[slot]) continue;
            const vx = this.pPosX[j] - mx0, vy = (this.pPosY[j] + 2.4) - my0, vz = this.pPosZ[j] - mz0;
            const t = vx * fx + vy * fy + vz * fz;
            if (t <= 0 || t >= bestD) continue;
            const d2 = (vx - fx * t) ** 2 + (vy - fy * t) ** 2 + (vz - fz * t) ** 2;
            if (d2 <= 2.25) {
              bestD = t;
              hitP = j;
            }
          }
        }
        let hitN = -1;
        for (let n = 0; n < this.npcCount; n++) {
          if (!this.nActive[n] || this.nHp[n] <= 0) continue;
          const vx = this.nPosX[n] - mx0, vy = (this.nPosY[n] + 2.4) - my0, vz = this.nPosZ[n] - mz0;
          const t = vx * fx + vy * fy + vz * fz;
          if (t <= 0 || t >= bestD) continue;
          if ((vx - fx * t) ** 2 + (vy - fy * t) ** 2 + (vz - fz * t) ** 2 <= 2.25) { bestD = t; hitN = n; hitP = -1; }
        }
        const beamSteps = Math.max(4, Math.min(20, Math.floor(bestD / 4)));
        for (let sIdx = 1; sIdx <= beamSteps; sIdx++) {
          const dist = (bestD * sIdx) / beamSteps;
          this.spawnParticle(
            mx0 + fx * dist, my0 + fy * dist, mz0 + fz * dist,
            0, 0, 0, col[0], col[1], col[2], 0.36, 0.2, 0
          );
        }
        if (!isClient) {
          if (hitN >= 0) {
            if (dmg > 0) this.damageNpc(hitN, dmg, fx * 8, 4, fz * 8, cb);
          } else if (hitP >= 0 && this.pSpawnProtect[hitP] <= 0 && dmg > 0 && (this.mode !== MODE_HUB || this.standalonePlace) && !this.pvpDisabled) {
            this.pHitFlash[hitP] = 0.2;
            this.pLastAttacker[hitP] = slot;
            this.pLastHitTime[hitP] = this.simTime;
            this.pHp[hitP] -= dmg;
            if (this.pHp[hitP] <= 0) this.killPlayer(hitP, slot, cb);
          }
          const beamBlast = Number.isFinite(def.blastRadius) ? def.blastRadius : 0;
          if (beamBlast > 0 && (hitN >= 0 || hitP >= 0 || bHitIdx >= 0)) {
            this.triggerExplosion(
              mx0 + fx * bestD, my0 + fy * bestD, mz0 + fz * bestD,
              clamp(beamBlast, 2, 24), slot, cb
            );
          }
        }
        cb?.onSfx?.(sfxId, mx0, my0, mz0, slot);
      } else if (def.kind === 'utility') {
        cb?.onSfx?.(sfxId, px, py + 2.6, pz, slot);
        for (let p = 0; p < 10; p++) {
          const a = (p / 10) * Math.PI * 2;
          this.spawnParticle(px + Math.cos(a) * 1.5, py + 2.6, pz + Math.sin(a) * 1.5, Math.cos(a) * 4, 4, Math.sin(a) * 4, col[0], col[1], col[2], 0.36, 0.45, 0);
        }
        if (!isClient && dmg > 0) {
          this.pHp[slot] = Math.min(this.pMaxHp[slot], this.pHp[slot] + dmg);
        }
      } else {
        // projectile or explosive
        const spd = clampFinite(def.speed, 10, 140, 60);
        const gravScale = clampFinite(def.gravityScale, 0, 2, 0);
        const projRange = clampFinite(def.range, 10, 400, 120);
        const sx = px + fx * 1.55, sy = py + 3.0 + fy * 1.55, sz = pz + fz * 1.55;
        const vx = fx * spd, vy = fy * spd + (gravScale > 0 ? 4.0 * gravScale * cosP : 0), vz = fz * spd;
        const pType = def.kind === 'explosive' ? PROJ_ROCKET : PROJ_PELLET;
        const life = clamp(projRange / Math.max(10, spd), 0.5, 6.0);
        if (isClient) {
          cb?.onLocalProjectilePred?.(pType, slot, sx, sy, sz, vx, vy, vz, life);
        } else {
          const pi = this.spawnProjectile(pType, slot, sx, sy, sz, vx, vy, vz, life);
          this.prDamage[pi] = dmg;
          this.prGravity[pi] = gravScale;
          this.prBlastRadius[pi] = def.kind === 'explosive' ? clampFinite(def.blastRadius, 2, 24, 8) : 0;
          this.prColorIdx[pi] = def.colorIdx + 1;
        }
        cb?.onSfx?.(sfxId, px, py + 2.8, pz, slot);
      }
      cb?.onCustomToolUse?.(slot, def.name, def.scriptEvent);
    }
  }
}

/**
 * Advances the entire authoritative simulation by fixed dt (e.g., 1/30s).
 * Strictly zero heap allocations inside this function.
 */
export function stepWorld(world: WorldState, dt: number, cb?: SimCallbacks, isClient = false, localSlot = -1): void {
  world.simTime += dt;
  world.tick++;
  world.cameraTrauma = Math.max(0, world.cameraTrauma - dt * 1.8);
  if (!isClient && world.bSyncAllDynTicks > 0) {
    world.bSyncAllDynTicks--;
  }
  if (!isClient && world.bSyncAllBricksTicks > 0) {
    world.bSyncAllBricksTicks--;
  }

  if (world.hitstopTimer > 0) {
    world.hitstopTimer = Math.max(0, world.hitstopTimer - dt);
  }

  // 1. Update kinematic/moving, vanishing, and spleef bricks via compact active lists BEFORE Rapier step
  const t = world.simTime;
  const movingList = world.movingBricks;
  for (let k = 0; k < movingList.length; k++) {
    const i = movingList[k];
    if (!world.bActive[i] || !(world.bFlags[i] & BF_MOVING)) continue;
    const oldX = world.bPosX[i];
    const oldY = world.bPosY[i];
    const oldZ = world.bPosZ[i];
    const off = Math.sin(t * world.bMoveFreq[i] + world.bMovePhase[i]) * world.bMoveAmp[i];
    const axis = world.bMoveAxis[i];
    if (axis === 1) world.bPosX[i] = world.bInitX[i] + off;
    else if (axis === 2) world.bPosY[i] = world.bInitY[i] + off;
    else if (axis === 3) world.bPosZ[i] = world.bInitZ[i] + off;
    world.bVelX[i] = (world.bPosX[i] - oldX) / dt;
    world.bVelY[i] = (world.bPosY[i] - oldY) / dt;
    world.bVelZ[i] = (world.bPosZ[i] - oldZ) / dt;
  }

  const vanishingList = world.vanishingBricks;
  for (let k = 0; k < vanishingList.length; k++) {
    const i = vanishingList[k];
    const flags = world.bFlags[i];
    if (!(flags & BF_VANISHING)) continue;
    if (!world.bActive[i]) {
      // Vanishing platforms respawn after 2.6s only when armed (bTimer > 0), preserving BF_START_HIDDEN / script hides
      if (!isClient) {
        if (world.bTimer[i] > 0) {
          world.bTimer[i] -= dt;
          if (world.bTimer[i] <= 0) {
            world.setBrickActive(i, 1);
            world.bTimer[i] = 0;
          }
        }
      } else {
        world.bTimer[i] = 0;
      }
      continue;
    }
    if (world.bTimer[i] > 0) {
      world.bTimer[i] -= dt;
      if (!isClient && world.bTimer[i] <= 0) {
        world.setBrickActive(i, 0);
        world.bTimer[i] = 2.6; // respawn timer
        if (flags & BF_SPLEEF) {
          world.spawnDebris(
            world.bPosX[i], world.bPosY[i] - 0.1, world.bPosZ[i],
            (world.rand() - 0.5) * 2.5, -2.5, (world.rand() - 0.5) * 2.5,
            world.brickWorldHalfX(i), world.bHalfY[i], world.brickWorldHalfZ(i),
            world.bColR[i], world.bColG[i], world.bColB[i],
            MAT_STUDDED, 2.5
          );
          cb?.onSfx?.(SFX_TILE_DROP, world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
        }
      }
    }
  }

  const spleefList = world.spleefBricks;
  for (let k = 0; k < spleefList.length; k++) {
    const i = spleefList[k];
    const flags = world.bFlags[i];
    if (!world.bActive[i] || !(flags & BF_SPLEEF) || (flags & BF_VANISHING)) continue;
    if (world.bTimer[i] > 0) {
      world.bTimer[i] -= dt;
      if (!isClient && world.bTimer[i] <= 0) {
        world.setBrickActive(i, 0);
        world.spawnDebris(
          world.bPosX[i], world.bPosY[i] - 0.1, world.bPosZ[i],
          (world.rand() - 0.5) * 2.5, -2.5, (world.rand() - 0.5) * 2.5,
          world.brickWorldHalfX(i), world.bHalfY[i], world.brickWorldHalfZ(i),
          world.bColR[i], world.bColG[i], world.bColB[i],
          MAT_STUDDED, 2.5
        );
        cb?.onSfx?.(SFX_TILE_DROP, world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
      }
    }
  }

  // 1b. Step Rapier3D WASM rigid-body & constraint simulation (dynamic blocks, welds, hinges, buoyancy)
  if (!isClient && world.physicsBackend?.isReady()) {
    world.physicsBackend.step(world, dt, cb, isClient);
  }

  // 2. Natural Disaster active physics (host/solo authoritative; clients receive snapshots)
  if (
    !isClient &&
    ((((world.mode === MODE_DISASTER && world.roundPhase === 'active') || world.disasterModeEnabled) && world.disasterPhase === DISASTER_PHASE_ACTIVE) ||
    (world.mode !== MODE_DISASTER && !world.disasterModeEnabled && world.disasterType !== DISASTER_NONE))
  ) {
    stepDisasters(world, dt, cb);
  } else {
    world.quakeIntensity = 0;
    if (!isClient) {
      world.lightningWarnTimer = 0;
      world.lightningStrikeFlash = Math.max(0, world.lightningStrikeFlash - dt * 3);
    }
  }

  // 3. Step all connected players
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (!world.pConnected[i]) continue;
    if (world.pSkipStep[i]) {
      world.pSkipStep[i] = 0;
      continue;
    }
    if (world.pSpeechTimer[i] > 0) {
      world.pSpeechTimer[i] = Math.max(0, world.pSpeechTimer[i] - dt);
    }
    if (world.pHitFlash[i] > 0) world.pHitFlash[i] = Math.max(0, world.pHitFlash[i] - dt);
    if (world.pSpawnProtect[i] > 0) world.pSpawnProtect[i] = Math.max(0, world.pSpawnProtect[i] - dt);
    if (world.pEmoteTimer[i] > 0) {
      world.pEmoteTimer[i] = Math.max(0, world.pEmoteTimer[i] - dt);
      if (world.pEmoteTimer[i] <= 0) world.pEmote[i] = EMOTE_NONE;
    }
    if (world.pEmote[i] !== EMOTE_NONE && (Math.abs(world.inMoveX[i]) > 0.1 || Math.abs(world.inMoveZ[i]) > 0.1 || (world.inButtons[i] & BTN_JUMP) !== 0)) {
      world.pEmote[i] = EMOTE_NONE;
      world.pEmoteTimer[i] = 0;
    }
    if (world.pCooldown[i] > 0) world.pCooldown[i] = Math.max(0, world.pCooldown[i] - dt);
    if (world.pSwingTimer[i] > 0) world.pSwingTimer[i] = Math.max(0, world.pSwingTimer[i] - dt);
    if (world.pLungeTimer[i] > 0) world.pLungeTimer[i] = Math.max(0, world.pLungeTimer[i] - dt);
    world.pSquashY[i] += (1.0 - world.pSquashY[i]) * Math.min(1, dt * 14);

    // On online clients, ONLY predict the local player; remote players are driven strictly by SnapshotInterpolator!
    if (isClient && localSlot >= 0 && i !== localSlot) {
      if (world.pAlive[i]) {
        const rHoriz = Math.hypot(world.pVelX[i], world.pVelZ[i]);
        if (world.pGrounded[i] && rHoriz > 0.6) {
          world.pAnimPhase[i] += rHoriz * dt * 0.58;
        } else if (world.pClimbing[i] && Math.abs(world.pVelY[i]) > 0.5) {
          world.pAnimPhase[i] += Math.abs(world.pVelY[i]) * dt * 0.75;
        } else if (world.pSwimming[i] && (rHoriz > 0.4 || Math.abs(world.pVelY[i]) > 0.4)) {
          world.pAnimPhase[i] += Math.max(rHoriz, Math.abs(world.pVelY[i])) * dt * 0.55;
        }
      }
      continue;
    }

    if (!world.pAlive[i]) {
      if (isClient) continue;
      if (world.mode === MODE_DISASTER) {
        world.pRespawn[i] -= dt;
        if (world.pRespawn[i] <= 0) {
          if (world.roundPhase === 'active' && world.disasterPhase === DISASTER_PHASE_GRACE && !world.pEliminated[i]) {
            world.spawnPlayerAtMapSpawn(i, cb);
          } else if (world.lobbySpawnCount > 0) {
            world.spawnPlayerAtLobby(i, cb);
          } else if (!world.pEliminated[i]) {
            world.spawnPlayerAtMapSpawn(i, cb);
          }
        }
      } else if (!world.pEliminated[i]) {
        world.pRespawn[i] -= dt;
        if (world.pRespawn[i] <= 0) {
          world.spawnPlayerAtMapSpawn(i, cb);
        }
      }
      continue;
    }

    // Regenerate HP slowly in Hub/SFOTH or while safely in Disaster Lobby
    if (world.pHp[i] < world.pMaxHp[i] && ((world.mode !== MODE_DISASTER && !world.disasterModeEnabled) || world.isPlayerDisasterImmune(i))) {
      world.pHp[i] = Math.min(world.pMaxHp[i], world.pHp[i] + dt * 2.5);
    }

    if (world.pHitstopTimer[i] > 0) {
      world.pHitstopTimer[i] = Math.max(0, world.pHitstopTimer[i] - dt);
      continue;
    }

    stepSinglePlayer(world, i, dt, cb, isClient);

    // Hard Lobby containment: players in Intermission/Recap or Eliminated cannot jump onto the arena
    if (
      world.mode === MODE_DISASTER &&
      world.lobbySpawnCount > 0 &&
      world.pAlive[i] &&
      (world.roundPhase !== 'active' || world.pEliminated[i] === 1) &&
      !world.isInDisasterLobby(world.pPosX[i], world.pPosY[i], world.pPosZ[i])
    ) {
      world.spawnPlayerAtLobby(i);
    }
  }

  // 3b. Step humanoid NPCs (AI + collision authoritative; clients only animate snapshot state)
  stepNpcs(world, dt, cb, isClient);

  // 4. Step projectiles (authoritative server/solo; clients spawn purely visual smoke/fire trails)
  if (!isClient) {
    stepProjectiles(world, dt, cb);
  } else {
    stepClientProjectileTrails(world);
  }

  // 5. Step rigid-body debris pool (authoritative server/solo only; client debris lives via snapshots)
  if (!isClient) {
    stepDebris(world, dt, cb, false);
  }

  // 6. Step particle ring buffer
  stepParticles(world, dt);
}

function hasStepHeadroom(
  world: WorldState,
  cands: Uint16Array,
  candCount: number,
  tx: number,
  ty: number,
  tz: number,
  skipB: number
): boolean {
  for (let k = 0; k < candCount; k++) {
    const ob = cands[k];
    if (ob === skipB || !world.bActive[ob] || !(world.bFlags[ob] & BF_SOLID)) continue;
    if (isRotatedBrick(world, ob)) {
      if (resolvePlayerOBB(tx, ty, tz, world, ob)) return false;
    } else if (overlapPlayerBrick(tx, ty, tz, world, ob)) {
      return false;
    }
  }
  return true;
}

export function trySeatPlayerOnBrick(world: WorldState, i: number, b: number): boolean {
  if (!(world.bFlags[b] & BF_SEAT)) return false;
  if (world.pSeatCooldown[i] > 0 || world.pSeatedBrick[i] >= 0) return false;
  for (let j = 0; j < MAX_PLAYERS; j++) {
    if (j !== i && world.pConnected[j] && world.pSeatedBrick[j] === b) return false;
  }
  world.pSeatedBrick[i] = b;
  return true;
}

export function stepSinglePlayer(world: WorldState, i: number, dt: number, cb?: SimCallbacks, isClient = false): void {
  const btns = world.inButtons[i];
  const prevBtns = world.inPrevButtons[i];
  world.inPrevButtons[i] = btns;

  // Reset character (R)
  if ((btns & BTN_RESET) && !(prevBtns & BTN_RESET)) {
    if (world.mode === MODE_DISASTER && world.lobbySpawnCount > 0 && (world.roundPhase !== 'active' || world.pEliminated[i] === 1)) {
      world.spawnPlayerAtLobby(i);
    } else if (!isClient) {
      world.killPlayer(i, -1, cb);
    }
    return;
  }

  if (world.pSeatCooldown[i] > 0) world.pSeatCooldown[i] = Math.max(0, world.pSeatCooldown[i] - dt);
  if (world.pDebrisHitCooldown[i] > 0) {
    world.pDebrisHitCooldown[i] = Math.max(0, world.pDebrisHitCooldown[i] - dt);
  }

  // VehicleSeat coupling: runs BEFORE pYaw rotation & normal BTN_JUMP so Space doesn't double-jump and WASD doesn't spin avatar
  const seatB = world.pSeatedBrick[i];
  if (seatB >= 0) {
    if (seatB >= world.brickCount || !world.bActive[seatB] || !(world.bFlags[seatB] & BF_SEAT)) {
      world.pSeatedBrick[i] = -1;
    } else {
      const qo = seatB * 4;
      const qx = world.bQuat[qo];
      const qy = world.bQuat[qo + 1];
      const qz = world.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
      // Rotated up vector (0, 1, 0) and forward vector (0, 0, -1)
      const upX = 2 * (qx * qy - qw * qz);
      const upY = 1 - 2 * (qx * qx + qz * qz);
      const upZ = 2 * (qy * qz + qw * qx);
      const fwdX = -2 * (qx * qz + qw * qy);
      const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
      const upOff = world.bHalfY[seatB] + 0.05;
      const spx = world.bPosX[seatB] + upX * upOff;
      const spy = world.bPosY[seatB] + upY * upOff;
      const spz = world.bPosZ[seatB] + upZ * upOff;

      if (btns & BTN_JUMP) {
        // Eject cleanly along rotated up, or straight up above the seat if the vehicle is overturned
        world.pSeatedBrick[i] = -1;
        world.pSeatCooldown[i] = 0.75;
        if (upY >= 0.25) {
          world.pPosX[i] = spx + upX * 1.2;
          world.pPosY[i] = spy + upY * 1.2;
          world.pPosZ[i] = spz + upZ * 1.2;
        } else {
          const clearY = Math.max(world.bHalfX[seatB], world.bHalfY[seatB], world.bHalfZ[seatB]) + 1.2;
          world.pPosX[i] = world.bPosX[seatB];
          world.pPosY[i] = world.bPosY[seatB] + clearY;
          world.pPosZ[i] = world.bPosZ[seatB];
        }
        world.pVelX[i] = world.bVelX[seatB];
        world.pVelY[i] = 15.0;
        world.pVelZ[i] = world.bVelZ[seatB];
        world.pGrounded[i] = 0;
        world.pStandingBrick[i] = -1;
        return;
      }

      world.pPosX[i] = spx;
      world.pPosY[i] = spy;
      world.pPosZ[i] = spz;
      world.pVelX[i] = world.bVelX[seatB];
      world.pVelY[i] = world.bVelY[seatB];
      world.pVelZ[i] = world.bVelZ[seatB];
      world.pGrounded[i] = 1;
      world.pClimbing[i] = 0;
      world.pSwimming[i] = 0;
      world.pClimbBrick[i] = -1;
      world.pStandingBrick[i] = seatB;
      if (fwdX * fwdX + fwdZ * fwdZ > 1e-6) {
        world.pYaw[i] = Math.atan2(fwdX, fwdZ);
      }
      world.pPitch[i] = world.inPitch[i];

      // Lightweight trigger check while seated (supports both AABB & OBB bricks)
      const sCandCount = world.querySpatialAABB(
        spx - PLAYER_HALF_W - 0.5, spy - 0.5, spz - PLAYER_HALF_W - 0.5,
        spx + PLAYER_HALF_W + 0.5, spy + PLAYER_HEIGHT + 0.5, spz + PLAYER_HALF_W + 0.5
      );
      const sCands = world.queryOut;
      for (let c = 0; c < sCandCount; c++) {
        const b = sCands[c];
        if (b === seatB || !world.bActive[b]) continue;
        const flags = world.bFlags[b];
        const hasTag = world.bTagIdx[b] !== 0;
        if (!(flags & (BF_KILL | BF_PORTAL | BF_FINISH | BF_WATER)) && !hasTag) continue;
        const hit = isRotatedBrick(world, b)
          ? resolvePlayerOBB(spx, spy, spz, world, b)
          : overlapPlayerBrickExpanded(spx, spy, spz, world, b, 0.22);
        if (!hit) continue;
        if (hasTag) cb?.onBrickTouch?.(i, b);
        if (flags & BF_KILL) {
          world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
          return;
        }
        if ((flags & BF_PORTAL) && world.mode === MODE_HUB && !world.pIsBot[i]) {
          const target = world.bParam[b];
          if (target >= 1 && target <= 5) cb?.onPortalEnter?.(target, i);
        }
        if (!isClient && (flags & BF_FINISH) && (world.mode === MODE_OBBY || world.standalonePlace) && world.roundPhase === 'active') {
          world.winnerSlot = i;
          world.pWins[i]++;
          world.roundPhase = 'ended';
          world.roundTimer = 5.5;
          world.winnerText = `${world.pNames[i]} finished the Obby first!`;
          cb?.onSfx?.(SFX_CHIME, spx, spy, spz, i);
          cb?.onRoundEnd?.(world.pNames[i], world.mode);
        }
      }
      if (
        (world.hazardFluidActive || ((world.mode === MODE_DISASTER || world.disasterModeEnabled) && world.disasterPhase === DISASTER_PHASE_ACTIVE && world.isActiveDisaster(DISASTER_ACID))) &&
        !world.isPlayerDisasterImmune(i) &&
        spy < world.acidLevel - 0.3
      ) {
        world.pHp[i] -= dt * 55;
        world.pHitFlash[i] = 0.15;
        if (world.pHp[i] <= 0) {
          world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
          return;
        }
      }
      if (spy < world.killPlaneY) {
        world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
      }
      return;
    }
  }

  const mx = world.inMoveX[i];
  const mz = world.inMoveZ[i];
  const inputLen = Math.hypot(mx, mz);
  const normX = inputLen > 1 ? mx / inputLen : mx;
  const normZ = inputLen > 1 ? mz / inputLen : mz;

  // Update player facing yaw & pitch BEFORE tool firing so aiming/shooting is exact on the same tick!
  // Clicking only snaps facing to the camera for ranged tools; melee swings keep the character's own facing.
  if ((btns & (BTN_SHIFTLOCK | BTN_AIM)) || ((btns & (BTN_USE | BTN_LUNGE)) && world.isRangedTool(world.getEquippedToolId(i)))) {
    world.pYaw[i] = world.inYaw[i];
  } else if (inputLen > 0.08) {
    const targetYaw = Math.atan2(normX, normZ);
    let diff = ((targetYaw - world.pYaw[i] + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    world.pYaw[i] += diff * Math.min(1, dt * 16);
  }
  world.pPitch[i] = world.inPitch[i];

  // Tool use / lunge
  if (btns & BTN_LUNGE) {
    world.usePlayerTool(i, true, cb, isClient);
  } else if (btns & BTN_USE) {
    world.usePlayerTool(i, false, cb, isClient);
  }

  // ProximityPrompt [E] rising-edge interaction trigger
  if ((btns & BTN_INTERACT) && !(prevBtns & BTN_INTERACT)) {
    const promptBrick = world.findNearestPromptBrick(world.pPosX[i], world.pPosY[i] + 2.2, world.pPosZ[i], 9.0);
    if (promptBrick >= 0) {
      cb?.onSfx?.(SFX_INTERACT, world.bPosX[promptBrick], world.bPosY[promptBrick], world.bPosZ[promptBrick], i);
      cb?.onBrickInteract?.(i, promptBrick);
    }
  }

  // 3D Swimming in BF_WATER volumes (only when not seated)
  let inWater = false;
  let waterTop = -Infinity;
  {
    const wpx = world.pPosX[i];
    const wpy = world.pPosY[i];
    const wpz = world.pPosZ[i];
    const wCount = world.querySpatialAABB(
      wpx - 0.9, wpy, wpz - 0.9,
      wpx + 0.9, wpy + 4.4, wpz + 0.9
    );
    const wOut = world.queryOut;
    for (let wc = 0; wc < wCount; wc++) {
      const wb = wOut[wc];
      if (!world.bActive[wb] || !(world.bFlags[wb] & BF_WATER)) continue;
      const whx = world.brickWorldHalfX(wb);
      const why = world.bHalfY[wb];
      const whz = world.brickWorldHalfZ(wb);
      const wbx = world.bPosX[wb];
      const wby = world.bPosY[wb];
      const wbz = world.bPosZ[wb];
      if (
        wpx + 0.9 > wbx - whx && wpx - 0.9 < wbx + whx &&
        wpz + 0.9 > wbz - whz && wpz - 0.9 < wbz + whz &&
        wpy + 4.4 > wby - why && wpy < wby + why
      ) {
        const top = wby + why;
        if (top > waterTop) waterTop = top;
      }
    }
    if (waterTop > -Infinity && wpy + 2.4 < waterTop) {
      inWater = true;
    }
  }

  if (world.pSwimLeapCd[i] > 0) world.pSwimLeapCd[i] = Math.max(0, world.pSwimLeapCd[i] - dt);
  let wasClimbing = false;
  if (inWater) {
    world.pSwimming[i] = 1;
    world.pWaterSurfaceY[i] = waterTop;
    world.pGrounded[i] = 0;
    world.pClimbing[i] = 0;
    world.pClimbBrick[i] = -1;
    world.pCoyote[i] = 0;
    world.pJumpBuf[i] = 0;

    const swimDrag = 4.2;
    const swimBlend = Math.min(1, dt * swimDrag);
    const swimSpeed = 11.5;
    world.pVelX[i] += (normX * swimSpeed - world.pVelX[i]) * swimBlend;
    world.pVelZ[i] += (normZ * swimSpeed - world.pVelZ[i]) * swimBlend;

    const curPy = world.pPosY[i];
    if (btns & BTN_JUMP) {
      if (curPy + 2.6 >= waterTop - 0.5) {
        if (world.pSwimLeapCd[i] <= 0) {
          // Surface water-exit leap with cooldown so holding Jump to swim up exits smoothly without 30 Hz SFX_JUMP spam under a low ceiling
          world.pVelY[i] = 23.5;
          world.pSwimming[i] = 0;
          world.pSwimLeapCd[i] = 0.45;
          world.pSquashY[i] = 1.18;
          cb?.onSfx?.(SFX_JUMP, world.pPosX[i], curPy, world.pPosZ[i], i);
        } else {
          const targetY = waterTop - 2.6;
          const buoyVel = clamp((targetY - curPy) * 3.5, -4.5, 5.5);
          world.pVelY[i] += (buoyVel - world.pVelY[i]) * swimBlend;
        }
      } else {
        // Swim upward
        world.pVelY[i] += (10.5 - world.pVelY[i]) * Math.min(1, dt * 6.0);
      }
    } else if (inputLen > 0.1 && world.inPitch[i] < -0.25) {
      // Dive downward proportional to negative pitch
      const diveTarget = Math.sin(world.inPitch[i]) * 10.5;
      world.pVelY[i] += (diveTarget - world.pVelY[i]) * swimBlend;
    } else {
      // Gentle stabilizing buoyancy near surface (waterTop - 2.6)
      const targetY = waterTop - 2.6;
      const buoyVel = clamp((targetY - curPy) * 3.5, -4.5, 5.5);
      world.pVelY[i] += (buoyVel - world.pVelY[i]) * swimBlend;
    }
  } else {
    world.pSwimming[i] = 0;

    // Horizontal acceleration
    const speed = world.pWalkSpeed[i] > 0 ? world.pWalkSpeed[i] : MOVE_SPEED;
    const targetVx = normX * speed;
    const targetVz = normZ * speed;
    const accel = world.pGrounded[i] ? 22.0 : 10.5;
    const blend = Math.min(1, dt * accel);
    world.pVelX[i] += (targetVx - world.pVelX[i]) * blend;
    world.pVelZ[i] += (targetVz - world.pVelZ[i]) * blend;

    // Coyote time & Jump buffer + Hold Space auto-hop
    if (world.pGrounded[i] || world.pClimbing[i]) {
      world.pCoyote[i] = 0.11;
    } else if (world.pCoyote[i] > 0) {
      world.pCoyote[i] = Math.max(0, world.pCoyote[i] - dt);
    }

    if (btns & BTN_JUMP) {
      world.pJumpBuf[i] = 0.12;
    } else if (world.pJumpBuf[i] > 0) {
      world.pJumpBuf[i] = Math.max(0, world.pJumpBuf[i] - dt);
    }

    if (world.pJumpBuf[i] > 0 && world.pCoyote[i] > 0) {
      world.pVelY[i] = world.pJumpPower[i] > 0 ? world.pJumpPower[i] : JUMP_VEL;
      world.pGrounded[i] = 0;
      world.pClimbing[i] = 0;
      world.pClimbBrick[i] = -1;
      world.pCoyote[i] = 0;
      world.pJumpBuf[i] = 0;
      world.pSquashY[i] = 1.18;
      cb?.onSfx?.(SFX_JUMP, world.pPosX[i], world.pPosY[i], world.pPosZ[i], i);
    }

    // Gravity (suspended while climbing truss; supports climb up, hold, and climb down)
    wasClimbing = world.pClimbing[i] !== 0;
    if (wasClimbing) {
      const cnx = world.pClimbNormX[i];
      const cnz = world.pClimbNormZ[i];
      if (cnx !== 0 || cnz !== 0) {
        const push = -(mx * cnx + mz * cnz);
        if (push > 0.1) world.pVelY[i] = 13.0;
        else if (push < -0.1) world.pVelY[i] = -10.0;
        else world.pVelY[i] = 0.0;
      } else {
        world.pVelY[i] = inputLen > 0.1 ? 13.0 : 0.0;
      }
    } else {
      world.pVelY[i] -= world.gravity * dt;
      if (world.pVelY[i] < -80) world.pVelY[i] = -80;
    }
  }

  // Integrate & resolve axis-separated AABB collisions
  let px = world.pPosX[i];
  let py = world.pPosY[i];
  let pz = world.pPosZ[i];
  const wasGrounded = world.pGrounded[i] !== 0;

  // Carry by moving or dynamic platform BEFORE horizontal/vertical collision (using brick stood on last tick)
  const prevStand = world.pStandingBrick[i];
  if (prevStand >= 0 && prevStand < world.brickCount && world.bActive[prevStand] && (world.bFlags[prevStand] & (BF_MOVING | BF_DYNAMIC))) {
    px += world.bVelX[prevStand] * dt;
    py += world.bVelY[prevStand] * dt;
    pz += world.bVelZ[prevStand] * dt;
  }

  const prevClimbBrick = wasClimbing ? world.pClimbBrick[i] : -1;
  world.pGrounded[i] = 0;
  world.pClimbing[i] = 0;
  world.pStandingBrick[i] = -1;

  // Maintain truss adherence (+0.08 stud horizontal margin) when releasing keys on a solid truss
  if (wasClimbing && world.pClimbBrick[i] >= 0) {
    const cbIdx = world.pClimbBrick[i];
    if (cbIdx < world.brickCount && world.bActive[cbIdx] && (world.bFlags[cbIdx] & BF_TRUSS)) {
      const cwhx = world.brickWorldHalfX(cbIdx) + 0.08;
      const cwhz = world.brickWorldHalfZ(cbIdx) + 0.08;
      const chy = world.bHalfY[cbIdx];
      if (
        px + PLAYER_HALF_W > world.bPosX[cbIdx] - cwhx &&
        px - PLAYER_HALF_W < world.bPosX[cbIdx] + cwhx &&
        pz + PLAYER_HALF_W > world.bPosZ[cbIdx] - cwhz &&
        pz - PLAYER_HALF_W < world.bPosZ[cbIdx] + cwhz &&
        py + PLAYER_HEIGHT > world.bPosY[cbIdx] - chy &&
        py < world.bPosY[cbIdx] + chy + 0.05
      ) {
        world.pClimbing[i] = 1;
      } else {
        world.pClimbBrick[i] = -1;
      }
    } else {
      world.pClimbBrick[i] = -1;
    }
  } else {
    world.pClimbBrick[i] = -1;
  }

  // Query spatial hash broadphase once for swept player AABB (zero allocations!)
  const dxStep = world.pVelX[i] * dt;
  const dyStep = world.pVelY[i] * dt;
  const dzStep = world.pVelZ[i] * dt;
  const qMinX = Math.min(px, px + dxStep) - PLAYER_HALF_W - 1.0;
  const qMaxX = Math.max(px, px + dxStep) + PLAYER_HALF_W + 1.0;
  const qMinY = Math.min(py, py + dyStep) - 3.0;
  const qMaxY = Math.max(py, py + dyStep) + PLAYER_HEIGHT + 1.8;
  const qMinZ = Math.min(pz, pz + dzStep) - PLAYER_HALF_W - 1.0;
  const qMaxZ = Math.max(pz, pz + dzStep) + PLAYER_HALF_W + 1.0;
  const candCount = world.querySpatialAABB(qMinX, qMinY, qMinZ, qMaxX, qMaxY, qMaxZ);
  const cands = world.queryOut;

  // 0. Pre-sweep 3-pass MTV depenetration so occluded/overlapping players exit along the shallowest axis
  for (let pass = 0; pass < 3; pass++) {
    let fixedOverlap = false;
    for (let c = 0; c < candCount; c++) {
      const b = cands[c];
      if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID) || isRotatedBrick(world, b)) continue;
      if (world.bShape[b] === SHAPE_WEDGE || world.bShape[b] === SHAPE_CORNER_WEDGE) continue;
      if (!overlapPlayerBrick(px, py, pz, world, b)) continue;
      fixedOverlap = true;
      const whx = world.brickWorldHalfX(b);
      const whz = world.brickWorldHalfZ(b);
      const bx = world.bPosX[b];
      const by = world.bPosY[b];
      const bz = world.bPosZ[b];
      const hy = world.bHalfY[b];
      const penLeft = (px + PLAYER_HALF_W) - (bx - whx);
      const penRight = (bx + whx) - (px - PLAYER_HALF_W);
      const penX = Math.min(penLeft, penRight);
      const penBack = (pz + PLAYER_HALF_W) - (bz - whz);
      const penFront = (bz + whz) - (pz - PLAYER_HALF_W);
      const penZ = Math.min(penBack, penFront);
      const penUp = (by + hy) - py;
      const penDown = (py + PLAYER_HEIGHT) - (by - hy);
      const penY = Math.min(penUp, penDown);

      if ((penUp <= 0.25 && penUp <= penDown) || (penY <= penX && penY <= penZ)) {
        if (penUp <= penDown) {
          py = by + hy + 0.002;
          if (world.pVelY[i] < 0) world.pVelY[i] = 0;
        } else {
          py = by - hy - PLAYER_HEIGHT - 0.002;
          if (world.pVelY[i] > 0) world.pVelY[i] = 0;
        }
      } else if (penX <= penZ) {
        if (penLeft < penRight) {
          px = bx - whx - PLAYER_HALF_W - 0.002;
          if (world.pVelX[i] > 0) world.pVelX[i] = 0;
        } else {
          px = bx + whx + PLAYER_HALF_W + 0.002;
          if (world.pVelX[i] < 0) world.pVelX[i] = 0;
        }
      } else {
        if (penBack < penFront) {
          pz = bz - whz - PLAYER_HALF_W - 0.002;
          if (world.pVelZ[i] > 0) world.pVelZ[i] = 0;
        } else {
          pz = bz + whz + PLAYER_HALF_W + 0.002;
          if (world.pVelZ[i] < 0) world.pVelZ[i] = 0;
        }
      }
    }
    if (!fixedOverlap) break;
  }

  // hasStepHeadroom hoisted to module scope (zero per-tick closure allocation)

  // X Axis
  const prevPx = px;
  px += dxStep;
  let stoodBrick = -1;
  for (let c = 0; c < candCount; c++) {
    const b = cands[c];
    if (!world.bActive[b]) continue;
    const flags = world.bFlags[b];
    if (!(flags & (BF_SOLID | BF_TRUSS))) continue;
    if (!overlapPlayerBrick(px, py, pz, world, b)) continue;
    if (flags & BF_TRUSS) {
      const keepNorm = (flags & BF_SOLID) === 0 && prevClimbBrick === b && (world.pClimbNormX[i] !== 0 || world.pClimbNormZ[i] !== 0);
      world.pClimbing[i] = 1;
      world.pClimbBrick[i] = b;
      if (!keepNorm) {
        const tRx = (prevPx - world.bPosX[b]) / Math.max(0.05, world.brickWorldHalfX(b));
        const tRz = (pz - world.bPosZ[b]) / Math.max(0.05, world.brickWorldHalfZ(b));
        if (Math.abs(tRx) >= Math.abs(tRz)) {
          world.pClimbNormX[i] = tRx <= 0 ? -1 : 1;
          world.pClimbNormZ[i] = 0;
        } else {
          world.pClimbNormX[i] = 0;
          world.pClimbNormZ[i] = tRz <= 0 ? -1 : 1;
        }
      }
      if (!(flags & BF_SOLID)) continue;
    }
    const shape = world.bShape[b];
    const isWedge = shape === SHAPE_WEDGE || shape === SHAPE_CORNER_WEDGE;
    const topY = shape === SHAPE_WEDGE
      ? getWedgeSurfaceY(world, b, px, pz)
      : shape === SHAPE_CORNER_WEDGE
        ? getCornerWedgeSurfaceY(world, b, px, pz)
        : world.bPosY[b] + world.bHalfY[b];
    if (topY <= py + 0.04) continue;
    const maxStep = isWedge ? 1.55 : 1.15;
    if (topY - py <= maxStep) {
      if (world.pVelY[i] <= 4 && (isWedge || hasStepHeadroom(world, cands, candCount, px, topY + 0.002, pz, b))) {
        py = topY + 0.002;
        if (isWedge) {
          world.pGrounded[i] = 1;
          stoodBrick = b;
        }
        continue;
      }
      if (isWedge && py + dyStep >= topY - 0.04) {
        // Jumping while running uphill: let vertical jump clear the slope without horizontal push-out
        continue;
      }
    }
    const whx = world.brickWorldHalfX(b);
    const whz = world.brickWorldHalfZ(b);
    const bx = world.bPosX[b];
    const by = world.bPosY[b];
    const bz = world.bPosZ[b];
    const hy = world.bHalfY[b];
    const penLeft = (px + PLAYER_HALF_W) - (bx - whx);
    const penRight = (bx + whx) - (px - PLAYER_HALF_W);
    const penX = Math.min(penLeft, penRight);
    const penBack = (pz + PLAYER_HALF_W) - (bz - whz);
    const penFront = (bz + whz) - (pz - PLAYER_HALF_W);
    const penZ = Math.min(penBack, penFront);
    const penUp = (by + hy) - py;
    const penDown = (py + PLAYER_HEIGHT) - (by - hy);
    const penY = Math.min(penUp, penDown);

    const wasOutsideX = (prevPx + PLAYER_HALF_W <= bx - whx + 0.02) || (prevPx - PLAYER_HALF_W >= bx + whx - 0.02);
    if (wasOutsideX) {
      if (prevPx <= bx) {
        px = bx - whx - PLAYER_HALF_W - 0.002;
        if (world.pVelX[i] > 0) world.pVelX[i] = 0;
      } else {
        px = bx + whx + PLAYER_HALF_W + 0.002;
        if (world.pVelX[i] < 0) world.pVelX[i] = 0;
      }
    } else if (penX <= penZ && penX <= penY) {
      if (penLeft < penRight) {
        px = bx - whx - PLAYER_HALF_W - 0.002;
        if (world.pVelX[i] > 0) world.pVelX[i] = 0;
      } else {
        px = bx + whx + PLAYER_HALF_W + 0.002;
        if (world.pVelX[i] < 0) world.pVelX[i] = 0;
      }
    }
  }

  // Z Axis
  const prevPz = pz;
  pz += dzStep;
  for (let c = 0; c < candCount; c++) {
    const b = cands[c];
    if (!world.bActive[b]) continue;
    const flags = world.bFlags[b];
    if (!(flags & (BF_SOLID | BF_TRUSS))) continue;
    if (!overlapPlayerBrick(px, py, pz, world, b)) continue;
    if (flags & BF_TRUSS) {
      const keepNorm = (flags & BF_SOLID) === 0 && prevClimbBrick === b && (world.pClimbNormX[i] !== 0 || world.pClimbNormZ[i] !== 0);
      world.pClimbing[i] = 1;
      world.pClimbBrick[i] = b;
      if (!keepNorm) {
        const tRx = (prevPx - world.bPosX[b]) / Math.max(0.05, world.brickWorldHalfX(b));
        const tRz = (prevPz - world.bPosZ[b]) / Math.max(0.05, world.brickWorldHalfZ(b));
        if (Math.abs(tRx) >= Math.abs(tRz)) {
          world.pClimbNormX[i] = tRx <= 0 ? -1 : 1;
          world.pClimbNormZ[i] = 0;
        } else {
          world.pClimbNormX[i] = 0;
          world.pClimbNormZ[i] = tRz <= 0 ? -1 : 1;
        }
      }
      if (!(flags & BF_SOLID)) continue;
    }
    const shape = world.bShape[b];
    const isWedge = shape === SHAPE_WEDGE || shape === SHAPE_CORNER_WEDGE;
    const topY = shape === SHAPE_WEDGE
      ? getWedgeSurfaceY(world, b, px, pz)
      : shape === SHAPE_CORNER_WEDGE
        ? getCornerWedgeSurfaceY(world, b, px, pz)
        : world.bPosY[b] + world.bHalfY[b];
    if (topY <= py + 0.04) continue;
    const maxStep = isWedge ? 1.55 : 1.15;
    if (topY - py <= maxStep) {
      if (world.pVelY[i] <= 4 && (isWedge || hasStepHeadroom(world, cands, candCount, px, topY + 0.002, pz, b))) {
        py = topY + 0.002;
        if (isWedge) {
          world.pGrounded[i] = 1;
          stoodBrick = b;
        }
        continue;
      }
      if (isWedge && py + dyStep >= topY - 0.04) {
        // Jumping while running uphill: let vertical jump clear the slope without horizontal push-out
        continue;
      }
    }
    const whx = world.brickWorldHalfX(b);
    const whz = world.brickWorldHalfZ(b);
    const bx = world.bPosX[b];
    const by = world.bPosY[b];
    const bz = world.bPosZ[b];
    const hy = world.bHalfY[b];
    const penLeft = (px + PLAYER_HALF_W) - (bx - whx);
    const penRight = (bx + whx) - (px - PLAYER_HALF_W);
    const penX = Math.min(penLeft, penRight);
    const penBack = (pz + PLAYER_HALF_W) - (bz - whz);
    const penFront = (bz + whz) - (pz - PLAYER_HALF_W);
    const penZ = Math.min(penBack, penFront);
    const penUp = (by + hy) - py;
    const penDown = (py + PLAYER_HEIGHT) - (by - hy);
    const penY = Math.min(penUp, penDown);

    const wasOutsideZ = (prevPz + PLAYER_HALF_W <= bz - whz + 0.02) || (prevPz - PLAYER_HALF_W >= bz + whz - 0.02);
    if (wasOutsideZ) {
      if (prevPz <= bz) {
        pz = bz - whz - PLAYER_HALF_W - 0.002;
        if (world.pVelZ[i] > 0) world.pVelZ[i] = 0;
      } else {
        pz = bz + whz + PLAYER_HALF_W + 0.002;
        if (world.pVelZ[i] < 0) world.pVelZ[i] = 0;
      }
    } else if (penZ <= penX && penZ <= penY) {
      if (penBack < penFront) {
        pz = bz - whz - PLAYER_HALF_W - 0.002;
        if (world.pVelZ[i] > 0) world.pVelZ[i] = 0;
      } else {
        pz = bz + whz + PLAYER_HALF_W + 0.002;
        if (world.pVelZ[i] < 0) world.pVelZ[i] = 0;
      }
    }
  }

  // Y Axis (substepped when |dyStep| > 0.5 to prevent tunneling through thin 0.1-0.5 stud floors)
  const preLandVelY = world.pVelY[i];
  const ySubsteps = Math.abs(dyStep) > 0.5 ? Math.min(16, Math.ceil(Math.abs(dyStep) / 0.5)) : 1;
  const subDy = dyStep / ySubsteps;
  let landedThisTick = false;
  let landedBounce = false;
  for (let sub = 0; sub < ySubsteps; sub++) {
    const prevPy = py;
    py += subDy;
    let hitVerticalStop = false;
    for (let c = 0; c < candCount; c++) {
      const b = cands[c];
      if (!world.bActive[b]) continue;
      const flags = world.bFlags[b];
      if (!(flags & BF_SOLID)) continue;
      if (!overlapPlayerBrick(px, py, pz, world, b)) continue;
      const shape = world.bShape[b];
      const isWedge = shape === SHAPE_WEDGE || shape === SHAPE_CORNER_WEDGE;
      const bx = world.bPosX[b];
      const by = world.bPosY[b];
      const bz = world.bPosZ[b];
      const hy = world.bHalfY[b];
      const whx = world.brickWorldHalfX(b);
      const whz = world.brickWorldHalfZ(b);
      const penLeft = (px + PLAYER_HALF_W) - (bx - whx);
      const penRight = (bx + whx) - (px - PLAYER_HALF_W);
      const penX = Math.min(penLeft, penRight);
      const penBack = (pz + PLAYER_HALF_W) - (bz - whz);
      const penFront = (bz + whz) - (pz - PLAYER_HALF_W);
      const penZ = Math.min(penBack, penFront);

      if (world.pVelY[i] <= 0) {
        const surfY = shape === SHAPE_WEDGE
          ? getWedgeSurfaceY(world, b, px, pz)
          : shape === SHAPE_CORNER_WEDGE
            ? getCornerWedgeSurfaceY(world, b, px, pz)
            : by + hy;
        const penUp = surfY - py;
        if (isWedge) {
          // Snap smoothly when walking DOWN a ramp (wasGrounded & didn't jump), or landing onto slope
          const downSnap = wasGrounded && py >= surfY - 0.12 && py - surfY <= 1.25;
          if (py > surfY + 0.004 && !downSnap) continue;
        } else if (prevPy < surfY - 0.9 && !(penUp <= penX && penUp <= penZ)) {
          // Side-wall occlusion while falling: resolve horizontally along min(penX, penZ) instead of roof-teleporting
          if (penX <= penZ) {
            if (penLeft < penRight) {
              px = bx - whx - PLAYER_HALF_W - 0.002;
              if (world.pVelX[i] > 0) world.pVelX[i] = 0;
            } else {
              px = bx + whx + PLAYER_HALF_W + 0.002;
              if (world.pVelX[i] < 0) world.pVelX[i] = 0;
            }
          } else {
            if (penBack < penFront) {
              pz = bz - whz - PLAYER_HALF_W - 0.002;
              if (world.pVelZ[i] > 0) world.pVelZ[i] = 0;
            } else {
              pz = bz + whz + PLAYER_HALF_W + 0.002;
              if (world.pVelZ[i] < 0) world.pVelZ[i] = 0;
            }
          }
          continue;
        }
        if (py < surfY + 0.004 || (isWedge && wasGrounded && py - surfY <= 1.25)) {
          py = surfY + 0.002;
          if (!wasGrounded && preLandVelY < -14) {
            world.pSquashY[i] = 0.80;
          }
          world.pVelY[i] = 0;
          world.pGrounded[i] = 1;
          stoodBrick = b;
          landedThisTick = true;
          hitVerticalStop = true;
          if (flags & BF_BOUNCE) landedBounce = true;
          if (flags & BF_SEAT) {
            trySeatPlayerOnBrick(world, i, b);
          }
        }
      } else {
        const botY = by - hy;
        // Moving upward: for wedges, ONLY collide with flat bottom if head was actually below wedge bottom
        if (isWedge) {
          if (prevPy + PLAYER_HEIGHT > botY + 0.08) continue;
        } else {
          const penDown = (py + PLAYER_HEIGHT) - botY;
          if (prevPy + PLAYER_HEIGHT > botY + 0.9 && !(penDown <= penX && penDown <= penZ)) {
            // Brushing a floor/ledge below while jumping upward: never teleport beneath the floor
            if (py < by && Math.min(penX, penZ) < 1.5) {
              if (penX <= penZ) {
                if (penLeft < penRight) {
                  px = bx - whx - PLAYER_HALF_W - 0.002;
                  if (world.pVelX[i] > 0) world.pVelX[i] = 0;
                } else {
                  px = bx + whx + PLAYER_HALF_W + 0.002;
                  if (world.pVelX[i] < 0) world.pVelX[i] = 0;
                }
              } else {
                if (penBack < penFront) {
                  pz = bz - whz - PLAYER_HALF_W - 0.002;
                  if (world.pVelZ[i] > 0) world.pVelZ[i] = 0;
                } else {
                  pz = bz + whz + PLAYER_HALF_W + 0.002;
                  if (world.pVelZ[i] < 0) world.pVelZ[i] = 0;
                }
              }
            }
            continue;
          }
        }
        py = botY - PLAYER_HEIGHT - 0.002;
        world.pVelY[i] = 0;
        hitVerticalStop = true;
      }
    }
    // Resolve OBB collisions against rotated solid bricks inside each Y substep to prevent thin-slab tunneling
    for (let c = 0; c < candCount; c++) {
      const b = cands[c];
      if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID) || !isRotatedBrick(world, b)) continue;
      if (resolvePlayerOBB(px, py, pz, world, b)) {
        px += obbOut[0];
        py += obbOut[1];
        pz += obbOut[2];
        const wnx = obbOut[3], wny = obbOut[4], wnz = obbOut[5];
        if (wny > 0.5 && world.pVelY[i] <= 0) {
          if (!wasGrounded && preLandVelY < -14) {
            world.pSquashY[i] = 0.80;
          }
          world.pVelY[i] = 0;
          world.pGrounded[i] = 1;
          stoodBrick = b;
          landedThisTick = true;
          hitVerticalStop = true;
          if (world.bFlags[b] & BF_BOUNCE) landedBounce = true;
        } else if (wny < -0.5 && world.pVelY[i] > 0) {
          world.pVelY[i] = 0;
          hitVerticalStop = true;
        }
        if ((world.bFlags[b] & BF_SEAT) && (wny > 0.5 || world.bPosY[b] + world.bHalfY[b] <= py + 1.5)) {
          trySeatPlayerOnBrick(world, i, b);
        }
        const vn = world.pVelX[i] * wnx + world.pVelZ[i] * wnz;
        if (vn < 0) {
          world.pVelX[i] -= vn * wnx;
          world.pVelZ[i] -= vn * wnz;
        }
      }
    }
    if (hitVerticalStop) break;
  }

  // Downward slope snap fallback when stepping off the edge of a wedge or corner wedge onto lower part of the same slope
  if (
    !world.pGrounded[i] && wasGrounded && preLandVelY <= 0 && prevStand >= 0 &&
    world.bActive[prevStand] &&
    (world.bShape[prevStand] === SHAPE_WEDGE || world.bShape[prevStand] === SHAPE_CORNER_WEDGE)
  ) {
    const whx = world.brickWorldHalfX(prevStand);
    const whz = world.brickWorldHalfZ(prevStand);
    if (
      px + PLAYER_HALF_W > world.bPosX[prevStand] - whx &&
      px - PLAYER_HALF_W < world.bPosX[prevStand] + whx &&
      pz + PLAYER_HALF_W > world.bPosZ[prevStand] - whz &&
      pz - PLAYER_HALF_W < world.bPosZ[prevStand] + whz
    ) {
      const surfY = world.bShape[prevStand] === SHAPE_CORNER_WEDGE
        ? getCornerWedgeSurfaceY(world, prevStand, px, pz)
        : getWedgeSurfaceY(world, prevStand, px, pz);
      if (py >= surfY - 0.12 && py - surfY <= 1.25) {
        py = surfY + 0.002;
        world.pVelY[i] = 0;
        world.pGrounded[i] = 1;
        stoodBrick = prevStand;
      }
    }
  }

  // High-velocity fall damage (authoritative only, enabled in Natural Disaster Active phase; Lobby is immune)
  if (
    !isClient &&
    landedThisTick &&
    !wasGrounded &&
    !landedBounce &&
    world.fallDamageEnabled &&
    !world.isPlayerDisasterImmune(i) &&
    (world.mode !== MODE_DISASTER || world.disasterPhase === DISASTER_PHASE_ACTIVE)
  ) {
    const impact = -preLandVelY;
    if (impact > 46) {
      const dmg = Math.min(85, Math.round((impact - 46) * 1.8));
      world.pHp[i] -= dmg;
      world.pHitFlash[i] = 0.24;
      cb?.onSfx?.(SFX_FALL_THUD, px, py, pz, i);
      if (world.pHp[i] <= 0) {
        world.pPosX[i] = px; world.pPosY[i] = py; world.pPosZ[i] = pz;
        world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
        return;
      }
    }
  }

  // Record stood brick & trigger special brick interactions
  world.pStandingBrick[i] = stoodBrick;
  if (stoodBrick >= 0) {
    const sf = world.bFlags[stoodBrick];
    if (sf & BF_BOUNCE) {
      world.pVelY[i] = BOUNCE_VEL;
      world.pGrounded[i] = 0;
      world.pStandingBrick[i] = -1;
      world.pSquashY[i] = 1.28;
      cb?.onSfx?.(SFX_BOUNCE, px, py, pz, i);
    }
    if ((sf & BF_VANISHING) && world.bTimer[stoodBrick] <= 0) {
      world.bTimer[stoodBrick] = 0.65;
    }
    if ((sf & BF_SPLEEF) && world.bTimer[stoodBrick] <= 0 && world.roundPhase === 'active') {
      world.bTimer[stoodBrick] = 0.36;
    }
    if (sf & BF_CHECKPOINT) {
      const cp = world.bParam[stoodBrick];
      if (cp > world.pCheckpoint[i]) {
        world.pCheckpoint[i] = cp;
        cb?.onSfx?.(SFX_CHECKPOINT, px, py, pz, i);
      }
    }
    if (!isClient && (sf & BF_FINISH) && (world.mode === MODE_OBBY || world.standalonePlace) && world.roundPhase === 'active') {
      world.winnerSlot = i;
      world.pWins[i]++;
      world.roundPhase = 'ended';
      world.roundTimer = 5.5;
      world.winnerText = `${world.pNames[i]} finished the Obby first!`;
      cb?.onSfx?.(SFX_CHIME, px, py, pz, i);
      cb?.onRoundEnd?.(world.pNames[i], world.mode);
    }
  }

  // Check trigger volumes (kill bricks, portals, truss proximity, and scripted tagged brick touches)
  for (let c = 0; c < candCount; c++) {
    const b = cands[c];
    if (!world.bActive[b]) continue;
    const flags = world.bFlags[b];
    const hasTag = world.bTagIdx[b] !== 0;
    if (!(flags & (BF_KILL | BF_PORTAL | BF_TRUSS)) && !hasTag) continue;
    const hitTrigger = isRotatedBrick(world, b)
      ? resolvePlayerOBB(px, py, pz, world, b)
      : overlapPlayerBrickExpanded(px, py, pz, world, b, 0.22);
    if (!hitTrigger) continue;
    if (hasTag) {
      cb?.onBrickTouch?.(i, b);
    }
    if ((flags & BF_TRUSS) && (!(flags & BF_SOLID) || py < world.bPosY[b] + world.bHalfY[b] - 0.05)) {
      world.pClimbing[i] = 1;
      if (world.pClimbBrick[i] !== b) {
        world.pClimbBrick[i] = b;
        const dxC = px - world.bPosX[b];
        const dzC = pz - world.bPosZ[b];
        const whxC = Math.max(0.01, world.brickWorldHalfX(b));
        const whzC = Math.max(0.01, world.brickWorldHalfZ(b));
        if (Math.abs(dxC) / whxC >= Math.abs(dzC) / whzC) {
          world.pClimbNormX[i] = dxC < 0 ? -1 : 1;
          world.pClimbNormZ[i] = 0;
        } else {
          world.pClimbNormX[i] = 0;
          world.pClimbNormZ[i] = dzC < 0 ? -1 : 1;
        }
      }
    }
    if (flags & BF_KILL) {
      world.pPosX[i] = px; world.pPosY[i] = py; world.pPosZ[i] = pz;
      world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
      return;
    }
    if ((flags & BF_PORTAL) && world.mode === MODE_HUB && !world.pIsBot[i]) {
      const target = world.bParam[b];
      if (target >= 1 && target <= 5) {
        cb?.onPortalEnter?.(target, i);
      }
    }
  }

  // Acid flood / scripted hazard fluid
  if (
    (world.hazardFluidActive || ((world.mode === MODE_DISASTER || world.disasterModeEnabled) && world.disasterPhase === DISASTER_PHASE_ACTIVE && world.isActiveDisaster(DISASTER_ACID))) &&
    !world.isPlayerDisasterImmune(i) &&
    py < world.acidLevel - 0.3
  ) {
    world.pHp[i] -= dt * 55;
    world.pHitFlash[i] = 0.15;
    if (world.pHp[i] <= 0) {
      world.pPosX[i] = px; world.pPosY[i] = py; world.pPosZ[i] = pz;
      world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
      return;
    }
  }

  // Void fall death
  if (py < world.killPlaneY) {
    world.pPosX[i] = px; world.pPosY[i] = py; world.pPosZ[i] = pz;
    world.killPlayer(i, -1, isClient ? undefined : cb, isClient);
    return;
  }

  // Gait-synced walk / climb / swim cycle animation phase
  const horizSpd = Math.hypot(world.pVelX[i], world.pVelZ[i]);
  if (world.pSwimming[i]) {
    world.pAnimPhase[i] += Math.max(2.2, Math.hypot(horizSpd, world.pVelY[i])) * dt * 0.65;
  } else if (world.pGrounded[i] && horizSpd > 0.6) {
    world.pAnimPhase[i] += horizSpd * dt * 0.58;
  } else if (world.pClimbing[i] && Math.abs(world.pVelY[i]) > 0.5) {
    world.pAnimPhase[i] += Math.abs(world.pVelY[i]) * dt * 0.75;
  }

  world.pPosX[i] = px;
  world.pPosY[i] = py;
  world.pPosZ[i] = pz;
}

export function getWedgeSurfaceY(w: WorldState, b: number, px: number, pz: number): number {
  const bx = w.bPosX[b], by = w.bPosY[b], bz = w.bPosZ[b];
  const hy = w.bHalfY[b];
  const rot = w.bRotY[b] & 3;
  const whx = (rot & 1) ? w.bHalfZ[b] : w.bHalfX[b];
  const whz = (rot & 1) ? w.bHalfX[b] : w.bHalfZ[b];
  let t = 0;
  if (rot === 0) {
    // Rises toward +Z
    t = (pz - (bz - whz)) / Math.max(0.001, whz * 2);
  } else if (rot === 1) {
    // Rises toward +X
    t = (px - (bx - whx)) / Math.max(0.001, whx * 2);
  } else if (rot === 2) {
    // Rises toward -Z
    t = ((bz + whz) - pz) / Math.max(0.001, whz * 2);
  } else {
    // Rises toward -X
    t = ((bx + whx) - px) / Math.max(0.001, whx * 2);
  }
  return (by - hy) + clamp(t, 0, 1) * (hy * 2);
}

export function getCornerWedgeSurfaceY(w: WorldState, b: number, px: number, pz: number): number {
  const bx = w.bPosX[b], by = w.bPosY[b], bz = w.bPosZ[b];
  const hy = w.bHalfY[b];
  const rot = w.bRotY[b] & 3;
  const whx = (rot & 1) ? w.bHalfZ[b] : w.bHalfX[b];
  const whz = (rot & 1) ? w.bHalfX[b] : w.bHalfZ[b];
  const invX = 1 / Math.max(0.001, whx * 2);
  const invZ = 1 / Math.max(0.001, whz * 2);
  let t = 0;
  if (rot === 0) {
    // Apex at (-X, +Z)
    t = Math.min((pz - (bz - whz)) * invZ, ((bx + whx) - px) * invX);
  } else if (rot === 1) {
    // Apex at (+X, +Z)
    t = Math.min((px - (bx - whx)) * invX, (pz - (bz - whz)) * invZ);
  } else if (rot === 2) {
    // Apex at (+X, -Z)
    t = Math.min(((bz + whz) - pz) * invZ, (px - (bx - whx)) * invX);
  } else {
    // Apex at (-X, -Z)
    t = Math.min(((bx + whx) - px) * invX, ((bz + whz) - pz) * invZ);
  }
  return (by - hy) + clamp(t, 0, 1) * (hy * 2);
}

function isRotatedBrick(world: WorldState, b: number): boolean {
  const qo = b * 4;
  const qx = world.bQuat[qo];
  const qy = world.bQuat[qo + 1];
  const qz = world.bQuat[qo + 2];
  const qw = world.bQuat[qo + 3];
  if (qx === 0 && qy === 0 && qz === 0) return false;
  if (Math.abs(qx) > 0.01 || Math.abs(qz) > 0.01) return true;
  const aqy = Math.abs(qy);
  const aqw = Math.abs(qw);
  if (aqy <= 0.01 || aqw <= 0.01) return false;
  if (Math.abs(aqy - aqw) <= 0.01) return false;
  return true;
}

const obbOut = new Float32Array(7); // dx, dy, dz, nx, ny, nz, hit
function resolvePlayerOBB(px: number, py: number, pz: number, world: WorldState, b: number): boolean {
  const qo = b * 4;
  const qx = world.bQuat[qo];
  const qy = world.bQuat[qo + 1];
  const qz = world.bQuat[qo + 2];
  const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];

  // Build 3x3 rotation matrix columns (brick local X, Y, Z axes in world space)
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz;
  const wx = qw * qx, wy = qw * qy, wz = qw * qz;
  const m00 = 1 - 2 * (yy + zz), m01 = 2 * (xy - wz),     m02 = 2 * (xz + wy);
  const m10 = 2 * (xy + wz),     m11 = 1 - 2 * (xx + zz), m12 = 2 * (yz - wx);
  const m20 = 2 * (xz - wy),     m21 = 2 * (yz + wx),     m22 = 1 - 2 * (xx + yy);

  const rx = px - world.bPosX[b];
  const ry = (py + PLAYER_HEIGHT * 0.5) - world.bPosY[b];
  const rz = pz - world.bPosZ[b];

  const pw = PLAYER_HALF_W;
  const ph = PLAYER_HEIGHT * 0.5;
  const hx = world.bHalfX[b];
  const hy = world.bHalfY[b];
  const hz = world.bHalfZ[b];

  // Project player center offset onto brick local axes (R^T * r)
  const lx = m00 * rx + m10 * ry + m20 * rz;
  const ly = m01 * rx + m11 * ry + m21 * rz;
  const lz = m02 * rx + m12 * ry + m22 * rz;

  // Accurately project upright player AABB half-extents (pw, ph, pw) onto brick local axes
  const pProjX = Math.abs(m00) * pw + Math.abs(m10) * ph + Math.abs(m20) * pw;
  const pProjY = Math.abs(m01) * pw + Math.abs(m11) * ph + Math.abs(m21) * pw;
  const pProjZ = Math.abs(m02) * pw + Math.abs(m12) * ph + Math.abs(m22) * pw;

  const penLX = (hx + pProjX) - Math.abs(lx);
  if (penLX <= 0) return false;
  const penLY = (hy + pProjY) - Math.abs(ly);
  if (penLY <= 0) return false;
  const penLZ = (hz + pProjZ) - Math.abs(lz);
  if (penLZ <= 0) return false;

  // Also test the 3 world axes (exact SAT for OBB vs upright AABB faces)
  const bProjX = Math.abs(m00) * hx + Math.abs(m01) * hy + Math.abs(m02) * hz;
  const penWX = (bProjX + pw) - Math.abs(rx);
  if (penWX <= 0) return false;
  const bProjY = Math.abs(m10) * hx + Math.abs(m11) * hy + Math.abs(m12) * hz;
  const penWY = (bProjY + ph) - Math.abs(ry);
  if (penWY <= 0) return false;
  const bProjZ = Math.abs(m20) * hx + Math.abs(m21) * hy + Math.abs(m22) * hz;
  const penWZ = (bProjZ + pw) - Math.abs(rz);
  if (penWZ <= 0) return false;

  // Pick minimum-penetration axis among the 3 brick local axes and 3 world axes
  let pen = penLY;
  let s = ly >= 0 ? 1 : -1;
  let wnx = m01 * s, wny = m11 * s, wnz = m21 * s;

  if (penLX < pen) {
    pen = penLX;
    s = lx >= 0 ? 1 : -1;
    wnx = m00 * s; wny = m10 * s; wnz = m20 * s;
  }
  if (penLZ < pen) {
    pen = penLZ;
    s = lz >= 0 ? 1 : -1;
    wnx = m02 * s; wny = m12 * s; wnz = m22 * s;
  }
  if (penWY < pen) {
    pen = penWY;
    wnx = 0; wny = ry >= 0 ? 1 : -1; wnz = 0;
  }
  if (penWX < pen) {
    pen = penWX;
    wnx = rx >= 0 ? 1 : -1; wny = 0; wnz = 0;
  }
  if (penWZ < pen) {
    pen = penWZ;
    wnx = 0; wny = 0; wnz = rz >= 0 ? 1 : -1;
  }

  obbOut[0] = wnx * (pen + 0.002);
  obbOut[1] = wny * (pen + 0.002);
  obbOut[2] = wnz * (pen + 0.002);
  obbOut[3] = wnx;
  obbOut[4] = wny;
  obbOut[5] = wnz;
  obbOut[6] = 1;
  return true;
}

function overlapPlayerBrick(px: number, py: number, pz: number, w: WorldState, b: number): boolean {
  if (isRotatedBrick(w, b)) return false;
  const bx = w.bPosX[b], by = w.bPosY[b], bz = w.bPosZ[b];
  const hx = w.brickWorldHalfX(b), hy = w.bHalfY[b], hz = w.brickWorldHalfZ(b);
  if (
    px + PLAYER_HALF_W <= bx - hx ||
    px - PLAYER_HALF_W >= bx + hx ||
    pz + PLAYER_HALF_W <= bz - hz ||
    pz - PLAYER_HALF_W >= bz + hz ||
    py + PLAYER_HEIGHT <= by - hy ||
    py >= by + hy
  ) {
    return false;
  }
  const shape = w.bShape[b];
  if (shape === SHAPE_SPHERE) {
    const cx = clamp(bx, px - PLAYER_HALF_W, px + PLAYER_HALF_W);
    const cy = clamp(by, py, py + PLAYER_HEIGHT);
    const cz = clamp(bz, pz - PLAYER_HALF_W, pz + PLAYER_HALF_W);
    const nx = (cx - bx) / Math.max(0.001, hx);
    const ny = (cy - by) / Math.max(0.001, hy);
    const nz = (cz - bz) / Math.max(0.001, hz);
    return nx * nx + ny * ny + nz * nz < 1.0;
  }
  if (shape === SHAPE_CYLINDER) {
    const cx = clamp(bx, px - PLAYER_HALF_W, px + PLAYER_HALF_W);
    const cz = clamp(bz, pz - PLAYER_HALF_W, pz + PLAYER_HALF_W);
    const nx = (cx - bx) / Math.max(0.001, hx);
    const nz = (cz - bz) / Math.max(0.001, hz);
    return nx * nx + nz * nz < 1.0;
  }
  if (shape === SHAPE_CORNER_WEDGE) {
    const rot = w.bRotY[b] & 3;
    const sx = (rot === 0 || rot === 3) ? px - PLAYER_HALF_W : px + PLAYER_HALF_W;
    const sz = (rot === 0 || rot === 1) ? pz + PLAYER_HALF_W : pz - PLAYER_HALF_W;
    if (py >= getCornerWedgeSurfaceY(w, b, sx, sz)) return false;
  }
  return true;
}

function overlapPlayerBrickExpanded(
  px: number, py: number, pz: number,
  w: WorldState, b: number, pad: number
): boolean {
  const bx = w.bPosX[b], by = w.bPosY[b], bz = w.bPosZ[b];
  const hx = w.brickWorldHalfX(b) + pad, hy = w.bHalfY[b] + pad, hz = w.brickWorldHalfZ(b) + pad;
  return (
    px + PLAYER_HALF_W > bx - hx &&
    px - PLAYER_HALF_W < bx + hx &&
    pz + PLAYER_HALF_W > bz - hz &&
    pz - PLAYER_HALF_W < bz + hz &&
    py + PLAYER_HEIGHT > by - hy &&
    py < by + hy
  );
}

/** Axis-separated AABB move for an NPC (player-sized box). Returns true when blocked horizontally. */
function moveNpc(world: WorldState, n: number, dt: number): boolean {
  // shortcut: wedges/rotated bricks collide as their AABB and NPCs ignore truss/seats; upgrade if creators need ramps.
  let px = world.nPosX[n], py = world.nPosY[n], pz = world.nPosZ[n];
  const dx = world.nVelX[n] * dt, dy = world.nVelY[n] * dt, dz = world.nVelZ[n] * dt;
  const cnt = world.querySpatialAABB(
    Math.min(px, px + dx) - PLAYER_HALF_W - 1, Math.min(py, py + dy) - 1, Math.min(pz, pz + dz) - PLAYER_HALF_W - 1,
    Math.max(px, px + dx) + PLAYER_HALF_W + 1, Math.max(py, py + dy) + PLAYER_HEIGHT + 1.8, Math.max(pz, pz + dz) + PLAYER_HALF_W + 1
  );
  const c = world.queryOut;
  let blocked = false;
  for (let axis = 0; axis < 2; axis++) {
    const prevAxisPos = axis === 0 ? px : pz;
    if (axis === 0) px += dx; else pz += dz;
    for (let k = 0; k < cnt; k++) {
      const b = c[k];
      if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID)) continue;
      if (!overlapPlayerBrick(px, py, pz, world, b)) continue;
      const top = world.bPosY[b] + world.bHalfY[b];
      if (top > py && top - py <= 1.15 && world.nVelY[n] <= 4) {
        let headroom = true;
        for (let k2 = 0; k2 < cnt && headroom; k2++) {
          const ob = c[k2];
          if (ob !== b && world.bActive[ob] && (world.bFlags[ob] & BF_SOLID) && overlapPlayerBrick(px, top + 0.002, pz, world, ob)) headroom = false;
        }
        if (headroom) { py = top + 0.002; continue; }
      }
      blocked = true;
      if (axis === 0) {
        const whx = world.brickWorldHalfX(b);
        px = prevAxisPos <= world.bPosX[b] ? world.bPosX[b] - whx - PLAYER_HALF_W - 0.002 : world.bPosX[b] + whx + PLAYER_HALF_W + 0.002;
        world.nVelX[n] = 0;
      } else {
        const whz = world.brickWorldHalfZ(b);
        pz = prevAxisPos <= world.bPosZ[b] ? world.bPosZ[b] - whz - PLAYER_HALF_W - 0.002 : world.bPosZ[b] + whz + PLAYER_HALF_W + 0.002;
        world.nVelZ[n] = 0;
      }
    }
  }
  world.nGrounded[n] = 0;
  const ySubsteps = Math.abs(dy) > 0.5 ? Math.min(16, Math.ceil(Math.abs(dy) / 0.5)) : 1;
  const subDy = dy / ySubsteps;
  for (let sub = 0; sub < ySubsteps; sub++) {
    const prevPy = py;
    py += subDy;
    let hitVerticalStop = false;
    for (let k = 0; k < cnt; k++) {
      const b = c[k];
      if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID)) continue;
      if (!overlapPlayerBrick(px, py, pz, world, b)) continue;
      const bx = world.bPosX[b], by = world.bPosY[b], bz = world.bPosZ[b];
      const hy = world.bHalfY[b];
      const whx = world.brickWorldHalfX(b), whz = world.brickWorldHalfZ(b);
      const penLeft = (px + PLAYER_HALF_W) - (bx - whx);
      const penRight = (bx + whx) - (px - PLAYER_HALF_W);
      const penX = Math.min(penLeft, penRight);
      const penBack = (pz + PLAYER_HALF_W) - (bz - whz);
      const penFront = (bz + whz) - (pz - PLAYER_HALF_W);
      const penZ = Math.min(penBack, penFront);
      if (world.nVelY[n] <= 0) {
        const surfY = by + hy;
        const penUp = surfY - py;
        if (prevPy < surfY - 0.9 && !(penUp <= penX && penUp <= penZ)) {
          blocked = true;
          if (penX <= penZ) {
            if (penLeft < penRight) {
              px = bx - whx - PLAYER_HALF_W - 0.002;
              if (world.nVelX[n] > 0) world.nVelX[n] = 0;
            } else {
              px = bx + whx + PLAYER_HALF_W + 0.002;
              if (world.nVelX[n] < 0) world.nVelX[n] = 0;
            }
          } else {
            if (penBack < penFront) {
              pz = bz - whz - PLAYER_HALF_W - 0.002;
              if (world.nVelZ[n] > 0) world.nVelZ[n] = 0;
            } else {
              pz = bz + whz + PLAYER_HALF_W + 0.002;
              if (world.nVelZ[n] < 0) world.nVelZ[n] = 0;
            }
          }
          continue;
        }
        py = surfY + 0.002;
        world.nGrounded[n] = 1;
        world.nVelY[n] = 0;
        hitVerticalStop = true;
      } else {
        const botY = by - hy;
        const penDown = (py + PLAYER_HEIGHT) - botY;
        if (prevPy + PLAYER_HEIGHT > botY + 0.9 && !(penDown <= penX && penDown <= penZ)) {
          if (py < by && Math.min(penX, penZ) < 1.5) {
            blocked = true;
            if (penX <= penZ) {
              if (penLeft < penRight) {
                px = bx - whx - PLAYER_HALF_W - 0.002;
                if (world.nVelX[n] > 0) world.nVelX[n] = 0;
              } else {
                px = bx + whx + PLAYER_HALF_W + 0.002;
                if (world.nVelX[n] < 0) world.nVelX[n] = 0;
              }
            } else {
              if (penBack < penFront) {
                pz = bz - whz - PLAYER_HALF_W - 0.002;
                if (world.nVelZ[n] > 0) world.nVelZ[n] = 0;
              } else {
                pz = bz + whz + PLAYER_HALF_W + 0.002;
                if (world.nVelZ[n] < 0) world.nVelZ[n] = 0;
              }
            }
          }
          continue;
        }
        py = botY - PLAYER_HEIGHT - 0.002;
        world.nVelY[n] = 0;
        hitVerticalStop = true;
      }
    }
    for (let k = 0; k < cnt; k++) {
      const b = c[k];
      if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID) || !isRotatedBrick(world, b)) continue;
      if (resolvePlayerOBB(px, py, pz, world, b)) {
        px += obbOut[0];
        py += obbOut[1];
        pz += obbOut[2];
        const wnx = obbOut[3], wny = obbOut[4], wnz = obbOut[5];
        if (wny > 0.5 && world.nVelY[n] <= 0) {
          world.nVelY[n] = 0;
          world.nGrounded[n] = 1;
          hitVerticalStop = true;
        } else if (wny < -0.5 && world.nVelY[n] > 0) {
          world.nVelY[n] = 0;
          hitVerticalStop = true;
        }
        if (Math.abs(wnx) > 0.35 || Math.abs(wnz) > 0.35) {
          blocked = true;
          const vn = world.nVelX[n] * wnx + world.nVelZ[n] * wnz;
          if (vn < 0) {
            world.nVelX[n] -= vn * wnx;
            world.nVelZ[n] -= vn * wnz;
          }
        }
      }
    }
    if (hitVerticalStop) break;
  }
  world.nPosX[n] = px; world.nPosY[n] = py; world.nPosZ[n] = pz;
  return blocked;
}

const NPC_COS45 = 0.70710678;
const NPC_SIN45 = 0.70710678;

/** Zero-allocation safety check for NPC step probes: detects cliff drops (>8 studs), BF_KILL bricks, and crumbling tiles. */
function isNpcStepSafe(world: WorldState, x: number, y: number, z: number): boolean {
  const count = world.querySpatialAABB(x - 0.7, y - 8.0, z - 0.7, x + 0.7, y + 2.5, z + 0.7);
  let hasSafeFloor = false;
  let highestFloorTop = -1e9;
  let highestKillTop = -1e9;
  for (let c = 0; c < count; c++) {
    const b = world.queryOut[c];
    if (!world.bActive[b]) continue;
    const fl = world.bFlags[b];
    const hx = world.brickWorldHalfX(b);
    const hz = world.brickWorldHalfZ(b);
    const dxB = Math.abs(x - world.bPosX[b]);
    const dzB = Math.abs(z - world.bPosZ[b]);
    const top = world.bPosY[b] + world.bHalfY[b];
    const bot = world.bPosY[b] - world.bHalfY[b];
    if (fl & BF_KILL) {
      if (dxB <= hx + 0.75 && dzB <= hz + 0.75 && top >= y - 8.0 && bot <= y + 2.5 && top > highestKillTop) {
        highestKillTop = top;
      }
      continue;
    }
    if (dxB > hx + 0.15 || dzB > hz + 0.15) continue;
    if (!(fl & BF_SOLID)) continue;
    if ((fl & (BF_SPLEEF | BF_VANISHING)) && world.bTimer[b] > 0) continue;
    if (top <= y + 2.0 && top >= y - 8.0) {
      hasSafeFloor = true;
      if (top > highestFloorTop) highestFloorTop = top;
    }
  }
  if (!hasSafeFloor) return false;
  if (highestKillTop >= highestFloorTop - 0.5) return false;
  return true;
}

export function stepNpcs(world: WorldState, dt: number, cb?: SimCallbacks, isClient = false): void {
  const canHurtPlayers = world.mode !== MODE_HUB || world.standalonePlace;
  for (let n = 0; n < world.npcCount; n++) {
    if (!world.nActive[n]) continue;
    if (world.nHitFlash[n] > 0) world.nHitFlash[n] = Math.max(0, world.nHitFlash[n] - dt);
    if (world.nSwing[n] > 0) world.nSwing[n] = Math.max(0, world.nSwing[n] - dt);
    if (isClient) {
      // Dead-reckon between snapshots (server is authoritative)
      world.nPosX[n] += world.nVelX[n] * dt;
      world.nPosZ[n] += world.nVelZ[n] * dt;
      world.nAnimPhase[n] += Math.hypot(world.nVelX[n], world.nVelZ[n]) * dt * 0.55;
      continue;
    }
    if (world.nHp[n] <= 0) {
      world.nRespawn[n] -= dt;
      if (world.nRespawn[n] <= 0) world.respawnNpc(n);
      continue;
    }
    if (world.nCooldown[n] > 0) world.nCooldown[n] = Math.max(0, world.nCooldown[n] - dt);
    world.nRetarget[n] -= dt;

    const px = world.nPosX[n], py = world.nPosY[n], pz = world.nPosZ[n];
    const mode = world.nMode[n];
    let target = -1;
    let bestD2 = (mode === NPC_ENEMY ? NPC_AGGRO_RANGE : 12) ** 2;
    if (mode !== NPC_PATROL) {
      for (let j = 0; j < MAX_PLAYERS; j++) {
        if (!world.pConnected[j] || !world.pAlive[j] || world.pEliminated[j]) continue;
        const ddx = world.pPosX[j] - px, ddz = world.pPosZ[j] - pz;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < bestD2 && Math.abs(world.pPosY[j] - py) < 24) { bestD2 = d2; target = j; }
      }
    }

    let wantX = 0, wantZ = 0;
    if (target >= 0) {
      const ddx = world.pPosX[target] - px, ddz = world.pPosZ[target] - pz;
      const d = Math.sqrt(bestD2) || 1;
      world.nYaw[n] = Math.atan2(ddx, ddz);
      if (mode === NPC_ENEMY) {
        if (d > NPC_ATTACK_RANGE * 0.8) { wantX = ddx / d; wantZ = ddz / d; }
        if (
          d <= NPC_ATTACK_RANGE && world.nCooldown[n] <= 0 && world.pSpawnProtect[target] <= 0 &&
          Math.abs(world.pPosY[target] - py) < 4 &&
          world.raycastBrickHit(px, py + 2.4, pz, ddx / d, 0, ddz / d, d, false) < 0
        ) {
          world.nSwing[n] = 0.28;
          world.nCooldown[n] = 0.9;
          cb?.onSfx?.(SFX_SLASH, px, py + 2.5, pz);
          world.pHitFlash[target] = 0.18;
          world.pVelX[target] += (ddx / d) * 11;
          world.pVelY[target] += 6;
          world.pVelZ[target] += (ddz / d) * 11;
          if (canHurtPlayers && world.nDamage[n] > 0) {
            world.pHp[target] -= world.nDamage[n];
            if (world.pHp[target] <= 0) {
              world.pLastHitTime[target] = -1e9; // NPC kill: don't credit a player who hit earlier
              world.killPlayer(target, -1, cb);
            }
          }
        }
      }
    } else if (mode !== NPC_IDLE) {
      if (world.nRetarget[n] <= 0) {
        world.nRetarget[n] = 2.5 + world.rand() * 3.5;
        const a = world.rand() * Math.PI * 2;
        const r = world.rand() * NPC_PATROL_RADIUS;
        world.nGoalX[n] = world.nHomeX[n] + Math.cos(a) * r;
        world.nGoalZ[n] = world.nHomeZ[n] + Math.sin(a) * r;
      }
      const gx = world.nGoalX[n] - px, gz = world.nGoalZ[n] - pz;
      const gd = Math.hypot(gx, gz);
      if (gd > 1.0) { wantX = gx / gd; wantZ = gz / gd; world.nYaw[n] = Math.atan2(gx, gz); }
    }

    // Hazard, cliff-edge, and tall-wall lateral steering probe (~1.8 studs ahead, staggered every 2 ticks)
    if (wantX !== 0 || wantZ !== 0) {
      const needProbe =
        world.nSteerTick[n] < 0 ||
        world.tick - world.nSteerTick[n] >= 2 ||
        ((world.tick + n) & 1) === 0 ||
        world.nSteerMode[n] === 2;
      if (needProbe) {
        world.nSteerTick[n] = world.tick;
        const probeDist = 1.8;
        const fwdSafe = isNpcStepSafe(world, px + wantX * probeDist, py, pz + wantZ * probeDist);
        const fwdWall = world.raycastBrickHit(px, py + 1.4, pz, wantX, 0, wantZ, probeDist, false);
        const tallWall = fwdWall >= 0 && (
          (world.bFlags[fwdWall] & BF_KILL) !== 0 ||
          world.raycastBrickHit(px, py + 4.2, pz, wantX, 0, wantZ, 2.2, false) >= 0
        );
        if (!fwdSafe || tallWall) {
          const preferRight = (n & 1) !== 0;
          let steered = false;
          for (let pass = 0; pass < 4; pass++) {
            const right = preferRight ? (pass & 1) === 0 : (pass & 1) !== 0;
            const wide = pass >= 2;
            let cx: number;
            let cz: number;
            if (wide) {
              cx = right ? wantZ : -wantZ;
              cz = right ? -wantX : wantX;
            } else if (right) {
              cx = wantX * NPC_COS45 + wantZ * NPC_SIN45;
              cz = -wantX * NPC_SIN45 + wantZ * NPC_COS45;
            } else {
              cx = wantX * NPC_COS45 - wantZ * NPC_SIN45;
              cz = wantX * NPC_SIN45 + wantZ * NPC_COS45;
            }
            if (
              world.raycastBrickHit(px, py + 1.4, pz, cx, 0, cz, probeDist, false) < 0 &&
              isNpcStepSafe(world, px + cx * probeDist, py, pz + cz * probeDist)
            ) {
              wantX = cx;
              wantZ = cz;
              world.nYaw[n] = Math.atan2(wantX, wantZ);
              world.nSteerX[n] = cx;
              world.nSteerZ[n] = cz;
              world.nSteerMode[n] = 1;
              steered = true;
              break;
            }
          }
          if (!steered) {
            wantX = 0;
            wantZ = 0;
            world.nSteerX[n] = 0;
            world.nSteerZ[n] = 0;
            world.nSteerMode[n] = 2;
            world.nVelX[n] *= 0.25;
            world.nVelZ[n] *= 0.25;
            if (target < 0) world.nRetarget[n] = 0;
          }
        } else {
          world.nSteerMode[n] = 0;
        }
      } else if (world.nSteerMode[n] === 1) {
        wantX = world.nSteerX[n];
        wantZ = world.nSteerZ[n];
        world.nYaw[n] = Math.atan2(wantX, wantZ);
      }
    }

    const speed = mode === NPC_PATROL ? world.nSpeed[n] * 0.55 : world.nSpeed[n];
    const blend = Math.min(1, dt * (world.nGrounded[n] ? 18 : 6));
    world.nVelX[n] += (wantX * speed - world.nVelX[n]) * blend;
    world.nVelZ[n] += (wantZ * speed - world.nVelZ[n]) * blend;
    world.nVelY[n] = Math.max(-80, world.nVelY[n] - world.gravity * dt);
    const blocked = moveNpc(world, n, dt);
    if (blocked && world.nGrounded[n] && (wantX !== 0 || wantZ !== 0)) {
      const nx = world.nPosX[n], ny = world.nPosY[n], nz = world.nPosZ[n];
      const climbable =
        world.raycastBrickHit(nx, ny + 4.2, nz, wantX, 0, wantZ, 2.2, false) < 0 &&
        isNpcStepSafe(world, nx + wantX * 2.2, ny + 2.0, nz + wantZ * 2.2);
      if (climbable) {
        world.nVelY[n] = JUMP_VEL;
        world.nGrounded[n] = 0;
      } else {
        // Wall-slide lateral nudge when blocked by a non-climbable wall
        const sign = (n & 1) ? 1 : -1;
        const sx1 = -wantZ * sign, sz1 = wantX * sign;
        const sx2 = -sx1, sz2 = -sz1;
        if (
          world.raycastBrickHit(nx, ny + 1.4, nz, sx1, 0, sz1, 1.8, false) < 0 &&
          isNpcStepSafe(world, nx + sx1 * 1.8, ny, nz + sz1 * 1.8)
        ) {
          world.nVelX[n] = sx1 * speed;
          world.nVelZ[n] = sz1 * speed;
        } else if (
          world.raycastBrickHit(nx, ny + 1.4, nz, sx2, 0, sz2, 1.8, false) < 0 &&
          isNpcStepSafe(world, nx + sx2 * 1.8, ny, nz + sz2 * 1.8)
        ) {
          world.nVelX[n] = sx2 * speed;
          world.nVelZ[n] = sz2 * speed;
        }
      }
    }
    world.nAnimPhase[n] += Math.hypot(world.nVelX[n], world.nVelZ[n]) * dt * 0.55;
    if (world.nPosY[n] < world.killPlaneY) {
      world.nHp[n] = 0;
      world.nRespawn[n] = NPC_RESPAWN_SEC;
    }
  }
}

function stepClientProjectileTrails(world: WorldState): void {
  if ((world.tick & 1) !== 0) return;
  for (let i = 0; i < MAX_PROJECTILES; i++) {
    if (!world.prActive[i]) continue;
    const type = world.prType[i];
    if (type !== PROJ_ROCKET && type !== PROJ_METEOR && type !== PROJ_LAVA) continue;
    const fiery = type === PROJ_METEOR || type === PROJ_LAVA;
    world.spawnParticle(
      world.prPosX[i], world.prPosY[i], world.prPosZ[i],
      (world.rand() - 0.5) * 2, 1.8, (world.rand() - 0.5) * 2,
      fiery ? 1.0 : 0.85,
      type === PROJ_LAVA ? 0.25 : fiery ? 0.45 : 0.85,
      fiery ? 0.08 : 0.85,
      fiery ? 0.85 : 0.42, 0.35, fiery ? -3.0 : 6.0
    );
  }
}

function stepProjectiles(world: WorldState, dt: number, cb?: SimCallbacks): void {
  for (let i = 0; i < MAX_PROJECTILES; i++) {
    if (!world.prActive[i]) continue;
    const type = world.prType[i];
    world.prTimer[i] -= dt;
    if (world.prTimer[i] <= 0) {
      if (type === PROJ_BOMB || type === PROJ_ROCKET) {
        const rad = world.prBlastRadius[i] > 0
          ? world.prBlastRadius[i]
          : (type === PROJ_BOMB ? 10.5 : 7.5);
        world.triggerExplosion(
          world.prPosX[i], world.prPosY[i], world.prPosZ[i],
          rad,
          world.prOwner[i], cb
        );
      }
      world.prActive[i] = 0;
      continue;
    }

    // Gravity for ballistic / custom projectiles
    if (world.prGravity[i] >= 0) {
      world.prVelY[i] -= GRAVITY * world.prGravity[i] * dt;
    } else if (type === PROJ_PELLET || type === PROJ_BOMB || type === PROJ_SNOWBALL) {
      world.prVelY[i] -= GRAVITY * (type === PROJ_BOMB ? 0.7 : 0.45) * dt;
    } else if (type === PROJ_METEOR) {
      world.prVelY[i] -= 18 * dt;
    } else if (type === PROJ_LAVA) {
      world.prVelY[i] -= GRAVITY * 0.55 * dt;
    }

    const ox = world.prPosX[i];
    const oy = world.prPosY[i];
    const oz = world.prPosZ[i];
    const nx = ox + world.prVelX[i] * dt;
    const ny = oy + world.prVelY[i] * dt;
    const nz = oz + world.prVelZ[i] * dt;

    // Rocket, meteor & lava smoke trail
    if ((type === PROJ_ROCKET || type === PROJ_METEOR || type === PROJ_LAVA) && (world.tick & 1) === 0) {
      const fiery = type === PROJ_METEOR || type === PROJ_LAVA;
      world.spawnParticle(
        nx, ny, nz,
        (world.rand() - 0.5) * 2, 1.8, (world.rand() - 0.5) * 2,
        fiery ? 1.0 : 0.85,
        type === PROJ_LAVA ? 0.25 : fiery ? 0.45 : 0.85,
        fiery ? 0.08 : 0.85,
        fiery ? 0.85 : 0.42, 0.35, fiery ? -3.0 : 6.0
      );
    }

    // 1. Swept CCD segment/ray check BEFORE discrete endpoint check (prevents tunneling through thin walls & players)
    let hitBrick = -1;
    let hitPlayer = -1;
    let hitNpc = -1;
    let hitX = nx, hitY = ny, hitZ = nz;
    const owner = world.prOwner[i];

    const sdx = nx - ox;
    const sdy = ny - oy;
    const sdz = nz - oz;
    const segLen = Math.hypot(sdx, sdy, sdz);
    let sweptCands = -1;
    if (segLen > 1e-4) {
      const dirX = sdx / segLen;
      const dirY = sdy / segLen;
      const dirZ = sdz / segLen;
      let bestHitT = segLen;

      if (segLen <= 24) {
        const qMinX = (ox < nx ? ox : nx) - 0.8;
        const qMaxX = (ox > nx ? ox : nx) + 0.8;
        const qMinY = (oy < ny ? oy : ny) - 0.8;
        const qMaxY = (oy > ny ? oy : ny) + 0.8;
        const qMinZ = (oz < nz ? oz : nz) - 0.8;
        const qMaxZ = (oz > nz ? oz : nz) + 0.8;
        sweptCands = world.querySpatialAABB(qMinX, qMinY, qMinZ, qMaxX, qMaxY, qMaxZ);
        if (sweptCands > 0) {
          const invX = dirX !== 0 ? 1 / dirX : 1e9;
          const invY = dirY !== 0 ? 1 / dirY : 1e9;
          const invZ = dirZ !== 0 ? 1 / dirZ : 1e9;
          for (let c = 0; c < sweptCands; c++) {
            const b = world.queryOut[c];
            if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID)) continue;
            const tmin = world.rayIntersectBrick(b, ox, oy, oz, dirX, dirY, dirZ, invX, invY, invZ);
            if (tmin > 0 && tmin < bestHitT) {
              bestHitT = tmin;
              hitBrick = b;
            }
          }
        }
      } else {
        const sweptB = world.raycastBrickHit(ox, oy, oz, dirX, dirY, dirZ, segLen, false);
        if (sweptB >= 0) {
          hitBrick = sweptB;
          bestHitT = world.rayHitT;
        }
      }

      const dxz2 = dirX * dirX + dirZ * dirZ;
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (p === owner || !world.pConnected[p] || !world.pAlive[p]) continue;
        const py0 = world.pPosY[p];
        const py1 = py0 + PLAYER_HEIGHT;
        let t0 = 0, t1 = bestHitT;
        if (Math.abs(dirY) > 1e-6) {
          const tyA = (py0 - oy) / dirY;
          const tyB = (py1 - oy) / dirY;
          const tyMin = tyA < tyB ? tyA : tyB;
          const tyMax = tyA < tyB ? tyB : tyA;
          if (tyMin > t0) t0 = tyMin;
          if (tyMax < t1) t1 = tyMax;
        } else if (oy < py0 || oy > py1) {
          continue;
        }
        if (t0 > t1) continue;
        const tx = world.pPosX[p];
        const tz = world.pPosZ[p];
        const tC = dxz2 > 1e-8 ? clamp(((tx - ox) * dirX + (tz - oz) * dirZ) / dxz2, t0, t1) : t0;
        const cx = ox + dirX * tC - tx;
        const cz = oz + dirZ * tC - tz;
        if (cx * cx + cz * cz <= 1.25 * 1.25) {
          hitPlayer = p;
          hitBrick = -1;
          bestHitT = tC;
        }
      }

      if (hitPlayer < 0) {
        for (let n = 0; n < world.npcCount; n++) {
          if (!world.nActive[n] || world.nHp[n] <= 0) continue;
          const ny0 = world.nPosY[n];
          const ny1 = ny0 + PLAYER_HEIGHT;
          let t0 = 0, t1 = bestHitT;
          if (Math.abs(dirY) > 1e-6) {
            const tyA = (ny0 - oy) / dirY;
            const tyB = (ny1 - oy) / dirY;
            const tyMin = tyA < tyB ? tyA : tyB;
            const tyMax = tyA < tyB ? tyB : tyA;
            if (tyMin > t0) t0 = tyMin;
            if (tyMax < t1) t1 = tyMax;
          } else if (oy < ny0 || oy > ny1) {
            continue;
          }
          if (t0 > t1) continue;
          const tx = world.nPosX[n];
          const tz = world.nPosZ[n];
          const tC = dxz2 > 1e-8 ? clamp(((tx - ox) * dirX + (tz - oz) * dirZ) / dxz2, t0, t1) : t0;
          const cx = ox + dirX * tC - tx;
          const cz = oz + dirZ * tC - tz;
          if (cx * cx + cz * cz <= 1.25 * 1.25) {
            hitNpc = n;
            hitBrick = -1;
            bestHitT = tC;
          }
        }
      }

      if (hitBrick >= 0 || hitPlayer >= 0 || hitNpc >= 0) {
        hitX = ox + dirX * bestHitT;
        hitY = oy + dirY * bestHitT;
        hitZ = oz + dirZ * bestHitT;
      }
    }

    // 2. Discrete endpoint fallback check (reuses swept AABB candidates when available)
    if (hitBrick < 0 && hitPlayer < 0 && hitNpc < 0) {
      const pCands = sweptCands >= 0
        ? sweptCands
        : world.querySpatialAABB(nx - 0.8, ny - 0.8, nz - 0.8, nx + 0.8, ny + 0.8, nz + 0.8);
      for (let c = 0; c < pCands; c++) {
        const b = world.queryOut[c];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID)) continue;
        const bx = world.bPosX[b], by = world.bPosY[b], bz = world.bPosZ[b];
        const shape = world.bShape[b];
        if (isRotatedBrick(world, b)) {
          const qo = b * 4;
          const qx = world.bQuat[qo], qy = world.bQuat[qo + 1], qz = world.bQuat[qo + 2];
          const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
          const rx = nx - bx, ry = ny - by, rz = nz - bz;
          const tx = 2 * (-qy * rz + qz * ry);
          const ty = 2 * (-qz * rx + qx * rz);
          const tz = 2 * (-qx * ry + qy * rx);
          const lx = rx + qw * tx + (-qy * tz + qz * ty);
          const ly = ry + qw * ty + (-qz * tx + qx * tz);
          const lz = rz + qw * tz + (-qx * ty + qy * tx);
          const hx = world.bHalfX[b] + 0.55, hy = world.bHalfY[b] + 0.55, hz = world.bHalfZ[b] + 0.55;
          if (Math.abs(lx) <= hx && Math.abs(ly) <= hy && Math.abs(lz) <= hz) {
            if (shape === SHAPE_WEDGE) {
              const surfLy = -world.bHalfY[b] + 2 * world.bHalfY[b] * clamp((lz + world.bHalfZ[b]) / Math.max(0.001, world.bHalfZ[b] * 2), 0, 1);
              if (ly > surfLy + 0.55) continue;
            } else if (shape === SHAPE_CORNER_WEDGE) {
              const tC = Math.min((lz + world.bHalfZ[b]) / Math.max(0.001, world.bHalfZ[b] * 2), (world.bHalfX[b] - lx) / Math.max(0.001, world.bHalfX[b] * 2));
              const surfLy = -world.bHalfY[b] + 2 * world.bHalfY[b] * clamp(tC, 0, 1);
              if (ly > surfLy + 0.55) continue;
            }
            hitBrick = b;
            break;
          }
          continue;
        }
        const hx = world.brickWorldHalfX(b) + 0.55;
        const hy = world.bHalfY[b] + 0.55;
        const hz = world.brickWorldHalfZ(b) + 0.55;
        if (Math.abs(nx - bx) <= hx && Math.abs(ny - by) <= hy && Math.abs(nz - bz) <= hz) {
          if (shape === SHAPE_SPHERE) {
            const ex = (nx - bx) / Math.max(0.001, hx);
            const ey = (ny - by) / Math.max(0.001, hy);
            const ez = (nz - bz) / Math.max(0.001, hz);
            if (ex * ex + ey * ey + ez * ez > 1.0) continue;
          } else if (shape === SHAPE_CYLINDER) {
            const ex = (nx - bx) / Math.max(0.001, hx);
            const ez = (nz - bz) / Math.max(0.001, hz);
            if (ex * ex + ez * ez > 1.0) continue;
          } else if (shape === SHAPE_WEDGE) {
            if (ny > getWedgeSurfaceY(world, b, nx, nz) + 0.55) continue;
          } else if (shape === SHAPE_CORNER_WEDGE) {
            if (ny > getCornerWedgeSurfaceY(world, b, nx, nz) + 0.55) continue;
          }
          hitBrick = b;
          break;
        }
      }

      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (p === owner || !world.pConnected[p] || !world.pAlive[p]) continue;
        if (
          Math.abs(nx - world.pPosX[p]) <= 1.25 &&
          ny >= world.pPosY[p] && ny <= world.pPosY[p] + PLAYER_HEIGHT &&
          Math.abs(nz - world.pPosZ[p]) <= 1.25
        ) {
          hitPlayer = p;
          break;
        }
      }

      if (hitPlayer < 0) {
        for (let n = 0; n < world.npcCount; n++) {
          if (!world.nActive[n] || world.nHp[n] <= 0) continue;
          if (hitBrick >= 0 && world.bPosY[hitBrick] + world.bHalfY[hitBrick] > world.nPosY[n] + 0.5) continue;
          if (
            Math.abs(nx - world.nPosX[n]) <= 1.25 &&
            ny >= world.nPosY[n] && ny <= world.nPosY[n] + PLAYER_HEIGHT &&
            Math.abs(nz - world.nPosZ[n]) <= 1.25
          ) {
            hitNpc = n;
            break;
          }
        }
      }
    }
    if (hitNpc >= 0 && type !== PROJ_BOMB && type !== PROJ_ROCKET && type !== PROJ_METEOR && type !== PROJ_LAVA) {
      const dmg = type === PROJ_PELLET ? (world.prDamage[i] > 0 ? world.prDamage[i] : 18) : 0;
      world.damageNpc(hitNpc, dmg, world.prVelX[i] * 0.25, 6, world.prVelZ[i] * 0.25, cb);
      world.prActive[i] = 0;
      continue;
    }

    if (hitBrick >= 0 || hitPlayer >= 0 || hitNpc >= 0) {
      if (type === PROJ_BOMB) {
        // Timebomb bounces along surface normal & stays ticking (never climbs vertical walls)
        const vx = world.prVelX[i];
        const vy = world.prVelY[i];
        const vz = world.prVelZ[i];
        if (hitBrick >= 0) {
          const bx = world.bPosX[hitBrick], by = world.bPosY[hitBrick], bz = world.bPosZ[hitBrick];
          let bnx = 0, bny = 1, bnz = 0;
          if (isRotatedBrick(world, hitBrick)) {
            const qo = hitBrick * 4;
            const qx = world.bQuat[qo], qy = world.bQuat[qo + 1], qz = world.bQuat[qo + 2];
            const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
            const relX = hitX - bx, relY = hitY - by, relZ = hitZ - bz;
            const tX = 2 * (-qy * relZ + qz * relY);
            const tY = 2 * (-qz * relX + qx * relZ);
            const tZ = 2 * (-qx * relY + qy * relX);
            const lx = relX + qw * tX + (-qy * tZ + qz * tY);
            const ly = relY + qw * tY + (-qz * tX + qx * tZ);
            const lz = relZ + qw * tZ + (-qx * tY + qy * tX);
            const rx = Math.abs(lx / Math.max(0.01, world.bHalfX[hitBrick]));
            const ry = Math.abs(ly / Math.max(0.01, world.bHalfY[hitBrick]));
            const rz = Math.abs(lz / Math.max(0.01, world.bHalfZ[hitBrick]));
            let lnx = 0, lny = 0, lnz = 0;
            if (ry >= rx && ry >= rz) { lny = ly >= 0 ? 1 : -1; }
            else if (rx >= rz) { lnx = lx >= 0 ? 1 : -1; }
            else { lnz = lz >= 0 ? 1 : -1; }
            const nX = 2 * (qy * lnz - qz * lny);
            const nY = 2 * (qz * lnx - qx * lnz);
            const nZ = 2 * (qx * lny - qy * lnx);
            bnx = lnx + qw * nX + (qy * nZ - qz * nY);
            bny = lny + qw * nY + (qz * nX - qx * nZ);
            bnz = lnz + qw * nZ + (qx * nY - qy * nX);
          } else {
            const whx = world.brickWorldHalfX(hitBrick);
            const hy = world.bHalfY[hitBrick];
            const whz = world.brickWorldHalfZ(hitBrick);
            const rx = Math.abs((hitX - bx) / Math.max(0.01, whx));
            const ry = Math.abs((hitY - by) / Math.max(0.01, hy));
            const rz = Math.abs((hitZ - bz) / Math.max(0.01, whz));
            if (ry >= rx && ry >= rz) { bnx = 0; bny = hitY >= by ? 1 : -1; bnz = 0; }
            else if (rx >= rz) { bnx = hitX >= bx ? 1 : -1; bny = 0; bnz = 0; }
            else { bnx = 0; bny = 0; bnz = hitZ >= bz ? 1 : -1; }
          }
          const vn = vx * bnx + vy * bny + vz * bnz;
          if (vn < 0) {
            const rest = Math.abs(bny) > 0.5 ? 0.45 : 0.55;
            const refX = vx - (1 + rest) * vn * bnx;
            const refY = vy - (1 + rest) * vn * bny;
            const refZ = vz - (1 + rest) * vn * bnz;
            world.prVelX[i] = refX * (Math.abs(bnx) > 0.5 ? 1.0 : 0.72);
            world.prVelY[i] = refY * (Math.abs(bny) > 0.5 ? 1.0 : 0.85);
            world.prVelZ[i] = refZ * (Math.abs(bnz) > 0.5 ? 1.0 : 0.72);
          } else {
            world.prVelX[i] = vx * 0.6;
            world.prVelY[i] = vy * 0.6;
            world.prVelZ[i] = vz * 0.6;
          }
          world.prPosX[i] = ox + bnx * 0.08;
          world.prPosY[i] = oy + bny * 0.08;
          world.prPosZ[i] = oz + bnz * 0.08;
        } else {
          world.prVelX[i] = -vx * 0.5;
          world.prVelY[i] = Math.max(vy * 0.5, 2.0);
          world.prVelZ[i] = -vz * 0.5;
        }
        continue;
      }
      if (type === PROJ_ROCKET || type === PROJ_METEOR || type === PROJ_LAVA) {
        const rad = world.prBlastRadius[i] > 0
          ? world.prBlastRadius[i]
          : (type === PROJ_METEOR ? 9.0 : type === PROJ_LAVA ? 7.5 : 8.0);
        world.triggerExplosion(hitX, hitY, hitZ, rad, owner, cb);
      } else if (type === PROJ_SNOWBALL) {
        if (hitBrick >= 0 && (world.bFlags[hitBrick] & BF_SPLEEF)) {
          world.bTimer[hitBrick] = 0.05; // break tile almost immediately!
        }
        if (hitPlayer >= 0) {
          const ffBlocked =
            owner >= 0 &&
            owner !== hitPlayer &&
            (world.mode === MODE_DOOMSPIRE || world.teamDamageDisabled) &&
            world.pTeam[hitPlayer] === world.pTeam[owner];
          if (!ffBlocked && !world.pvpDisabled && world.mode !== MODE_DISASTER && world.pSpawnProtect[hitPlayer] <= 0) {
            world.pVelX[hitPlayer] += world.prVelX[i] * 0.25;
            world.pVelY[hitPlayer] += 6.0;
            world.pVelZ[hitPlayer] += world.prVelZ[i] * 0.25;
            world.pHitFlash[hitPlayer] = 0.14;
            if (owner >= 0 && owner !== hitPlayer) {
              world.pLastAttacker[hitPlayer] = owner;
              world.pLastHitTime[hitPlayer] = world.simTime;
            }
          }
        }
      } else if (type === PROJ_PELLET) {
        if (hitPlayer >= 0) {
          const ffBlocked =
            owner >= 0 &&
            owner !== hitPlayer &&
            (world.mode === MODE_DOOMSPIRE || world.teamDamageDisabled) &&
            world.pTeam[hitPlayer] === world.pTeam[owner];
          if (!ffBlocked && !world.pvpDisabled && world.mode !== MODE_DISASTER && world.pSpawnProtect[hitPlayer] <= 0) {
            world.pHitFlash[hitPlayer] = 0.14;
            world.pLastAttacker[hitPlayer] = owner;
            world.pLastHitTime[hitPlayer] = world.simTime;
            if (world.mode !== MODE_HUB || world.standalonePlace) {
              const dmg = world.prDamage[i] > 0 ? world.prDamage[i] : 18;
              world.pHp[hitPlayer] -= dmg;
              if (world.pHp[hitPlayer] <= 0) world.killPlayer(hitPlayer, owner, cb);
            }
          }
        } else if (hitBrick >= 0 && (world.bFlags[hitBrick] & BF_DESTRUCTIBLE)) {
          // Slingshot chips single destructible brick loose
          world.breakJointsForBrick(hitBrick);
          world.setBrickActive(hitBrick, 0);
          world.markTeamSpawnDestroyed(hitBrick, cb);
          cb?.onBrickDestroyed?.(hitBrick, owner);
          SINGLE_BRICK_LIST[0] = hitBrick;
          world.collapseUnsupportedBricks(SINGLE_BRICK_LIST, 1);
          world.spawnDebris(
            world.bPosX[hitBrick], world.bPosY[hitBrick], world.bPosZ[hitBrick],
            world.prVelX[i] * 0.2, 6, world.prVelZ[i] * 0.2,
            world.brickWorldHalfX(hitBrick), world.bHalfY[hitBrick], world.brickWorldHalfZ(hitBrick),
            world.bColR[hitBrick], world.bColG[hitBrick], world.bColB[hitBrick],
            world.bMat[hitBrick], 6.0
          );
        }
      }
      world.prActive[i] = 0;
      continue;
    }

    world.prPosX[i] = nx;
    world.prPosY[i] = ny;
    world.prPosZ[i] = nz;
    if (ny < world.killPlaneY - 10) world.prActive[i] = 0;
  }
}

function stepDebris(world: WorldState, dt: number, cb?: SimCallbacks, isClient = false): void {
  let active = 0;
  for (let i = 0; i < MAX_DEBRIS; i++) {
    if (!world.dActive[i]) continue;
    if (world.dRagdollMask[i]) {
      active++;
      continue;
    }
    world.dLife[i] -= dt;
    const despawnY = world.standalonePlace ? world.killPlaneY - 4 : VOID_Y - 12;
    if (world.dLife[i] <= 0 || world.dPosY[i] < despawnY) {
      world.dActive[i] = 0;
      world.dSleeping[i] = 0;
      world.dRagdollMask[i] = 0;
      continue;
    }
    active++;
    if (world.dSleeping[i]) continue;

    world.dVelY[i] -= GRAVITY * 0.92 * dt;
    const nx = world.dPosX[i] + world.dVelX[i] * dt;
    let ny = world.dPosY[i] + world.dVelY[i] * dt;
    const nz = world.dPosZ[i] + world.dVelZ[i] * dt;

    // Spatial-grid floor collision across ALL modes (supports elevated floors in Obby, SFOTH, Spleef, Doomspire, Disaster, Hub)
    const minExtent = world.dHalfY[i];
    let landed = false;
    if (world.dVelY[i] <= 0) {
      const cCount = world.querySpatialAABB(
        nx - world.dHalfX[i], ny - minExtent - 0.5, nz - world.dHalfZ[i],
        nx + world.dHalfX[i], world.dPosY[i] - minExtent + 0.5, nz + world.dHalfZ[i]
      );
      let bestTop = -1e9;
      for (let c = 0; c < cCount; c++) {
        const b = world.queryOut[c];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID)) continue;
        const hx = world.brickWorldHalfX(b);
        const hz = world.brickWorldHalfZ(b);
        if (Math.abs(nx - world.bPosX[b]) > hx + world.dHalfX[i]) continue;
        if (Math.abs(nz - world.bPosZ[b]) > hz + world.dHalfZ[i]) continue;
        const top = world.bPosY[b] + world.bHalfY[b];
        if (ny - minExtent < top && world.dPosY[i] - minExtent >= top - 2.0 && top > bestTop) {
          bestTop = top;
        }
      }
      if (bestTop > -1e8) {
        landed = true;
        ny = bestTop + minExtent;
        if (world.dVelY[i] < -5) {
          cb?.onSfx?.(SFX_CLATTER, nx, ny, nz);
        }
        world.dVelY[i] = -world.dVelY[i] * 0.35;
        world.dVelX[i] *= 0.78;
        world.dVelZ[i] *= 0.78;
        world.dAngX[i] *= 0.75;
        world.dAngY[i] *= 0.75;
        world.dAngZ[i] *= 0.75;
        if (Math.abs(world.dVelY[i]) < 0.8 && Math.abs(world.dVelX[i]) < 0.35 && Math.abs(world.dVelZ[i]) < 0.35) {
          world.dVelX[i] = 0;
          world.dVelY[i] = 0;
          world.dVelZ[i] = 0;
          world.dAngX[i] = 0;
          world.dAngY[i] = 0;
          world.dAngZ[i] = 0;
          world.dSleeping[i] = 1;
        }
      }
    }
    // Mode ground planes: fallback when no brick supports the body (standalone Hub is brick-only)
    if (!landed && !(world.mode === MODE_HUB && world.standalonePlace)) {
      if (world.mode === MODE_HUB && ny - minExtent < 0 && Math.abs(nx) < 70 && Math.abs(nz) < 70) {
        ny = minExtent;
        if (world.dVelY[i] < -5) {
          cb?.onSfx?.(SFX_CLATTER, nx, ny, nz);
        }
        world.dVelY[i] = -world.dVelY[i] * 0.36;
        world.dVelX[i] *= 0.78;
        world.dVelZ[i] *= 0.78;
        world.dAngX[i] *= 0.75;
        world.dAngY[i] *= 0.75;
        world.dAngZ[i] *= 0.75;
      } else if (world.mode === MODE_DISASTER && ny - minExtent < 0 && Math.hypot(nx, nz) < 34) {
        ny = minExtent;
        if (world.dVelY[i] < -6) cb?.onSfx?.(SFX_CLATTER, nx, ny, nz);
        world.dVelY[i] = -world.dVelY[i] * 0.34;
        world.dVelX[i] *= 0.76;
        world.dVelZ[i] *= 0.76;
      } else if (world.mode === MODE_DOOMSPIRE && ny - minExtent < 0 && Math.abs(nx) < 12 && Math.abs(nz) < 12) {
        ny = minExtent;
        world.dVelY[i] = -world.dVelY[i] * 0.35;
        world.dVelX[i] *= 0.78;
        world.dVelZ[i] *= 0.78;
      }
    }

    // Falling debris impact damage (authoritative only, active in Natural Disaster when falling fast & large enough)
    if (
      !isClient &&
      world.debrisDamageEnabled &&
      ((world.mode !== MODE_DISASTER && !world.disasterModeEnabled) || world.disasterPhase === DISASTER_PHASE_ACTIVE) &&
      world.dVelY[i] < -14 &&
      world.dHalfX[i] + world.dHalfY[i] + world.dHalfZ[i] >= 2.4
    ) {
      const dhx = world.dHalfX[i] + PLAYER_HALF_W;
      const dhy = world.dHalfY[i];
      const dhz = world.dHalfZ[i] + PLAYER_HALF_W;
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (!world.pConnected[p] || !world.pAlive[p] || world.pDebrisHitCooldown[p] > 0) continue;
        if (world.isPlayerDisasterImmune(p)) continue;
        if (
          Math.abs(nx - world.pPosX[p]) <= dhx &&
          Math.abs(nz - world.pPosZ[p]) <= dhz &&
          ny + dhy >= world.pPosY[p] &&
          ny - dhy <= world.pPosY[p] + PLAYER_HEIGHT
        ) {
          world.pDebrisHitCooldown[p] = 0.6;
          world.pHp[p] -= 16;
          world.pHitFlash[p] = 0.22;
          world.dVelY[i] *= -0.25;
          cb?.onSfx?.(SFX_FALL_THUD, nx, ny, nz);
          if (world.pHp[p] <= 0) {
            world.killPlayer(p, -1, cb);
          }
          break;
        }
      }
    }

    world.dPosX[i] = nx;
    world.dPosY[i] = ny;
    world.dPosZ[i] = nz;
    quatIntegrate(world.dQuat, i * 4, world.dAngX[i], world.dAngY[i], world.dAngZ[i], dt);
  }
  world.debrisActiveCount = active;
}

function stepParticles(world: WorldState, dt: number): void {
  for (let i = 0; i < MAX_PARTICLES; i++) {
    if (!world.ptActive[i]) continue;
    world.ptLife[i] -= dt;
    if (world.ptLife[i] <= 0) {
      world.ptActive[i] = 0;
      continue;
    }
    world.ptVelY[i] -= world.ptGravity[i] * dt;
    world.ptPosX[i] += world.ptVelX[i] * dt;
    world.ptPosY[i] += world.ptVelY[i] * dt;
    world.ptPosZ[i] += world.ptVelZ[i] * dt;
  }
}

function hasStructuralRoofOverhead(world: WorldState, px: number, py: number, pz: number): boolean {
  const headY = py + PLAYER_HEIGHT;
  const cCount = world.querySpatialAABB(px - 0.6, headY - 0.2, pz - 0.6, px + 0.6, headY + 24, pz + 0.6);
  for (let c = 0; c < cCount; c++) {
    const b = world.queryOut[c];
    if (!world.bActive[b]) continue;
    const fl = world.bFlags[b];
    if (!(fl & BF_SOLID) || (fl & BF_FOLIAGE)) continue;
    const by = world.bPosY[b] - world.bHalfY[b];
    if (by < headY - 0.2 || by > headY + 24) continue;
    if (Math.abs(px - world.bPosX[b]) <= world.brickWorldHalfX(b) + 0.6 && Math.abs(pz - world.bPosZ[b]) <= world.brickWorldHalfZ(b) + 0.6) {
      return true;
    }
  }
  return false;
}

function isShelteredUpwind(world: WorldState, px: number, py: number, pz: number, wx: number, wz: number): boolean {
  const ty = py + 2.2;
  const x1 = px - wx * 2.1, z1 = pz - wz * 2.1;
  const x2 = px - wx * 4.2, z2 = pz - wz * 4.2;
  const x3 = px - wx * 6.3, z3 = pz - wz * 6.3;
  const minX = (x1 < x3 ? x1 : x3) - 0.5;
  const maxX = (x1 > x3 ? x1 : x3) + 0.5;
  const minZ = (z1 < z3 ? z1 : z3) - 0.5;
  const maxZ = (z1 > z3 ? z1 : z3) + 0.5;
  const cCount = world.querySpatialAABB(minX, ty - 0.5, minZ, maxX, ty + 0.5, maxZ);
  for (let c = 0; c < cCount; c++) {
    const b = world.queryOut[c];
    if (!world.bActive[b]) continue;
    const fl = world.bFlags[b];
    if (!(fl & BF_SOLID) || (fl & BF_FOLIAGE)) continue;
    if (Math.abs(ty - world.bPosY[b]) > world.bHalfY[b] + 0.5) continue;
    const bx = world.bPosX[b];
    const bz = world.bPosZ[b];
    const ex = world.brickWorldHalfX(b) + 0.5;
    const ez = world.brickWorldHalfZ(b) + 0.5;
    if (
      (Math.abs(x1 - bx) <= ex && Math.abs(z1 - bz) <= ez) ||
      (Math.abs(x2 - bx) <= ex && Math.abs(z2 - bz) <= ez) ||
      (Math.abs(x3 - bx) <= ex && Math.abs(z3 - bz) <= ez)
    ) {
      return true;
    }
  }
  return false;
}

function stepSingleDisaster(world: WorldState, d: number, dt: number, mult: number, cb?: SimCallbacks): void {
  if (d === DISASTER_METEOR) {
    world.meteorTimer += dt * mult;
    if (world.meteorTimer >= 0.75) {
      world.meteorTimer = 0;
      const tx = (world.rand() - 0.5) * 48;
      const tz = (world.rand() - 0.5) * 48;
      world.spawnProjectile(
        PROJ_METEOR, -1,
        tx + 18, 56, tz - 12,
        -12, -32, 8,
        5.0
      );
    }
  } else if (d === DISASTER_ACID) {
    world.acidLevel = Math.min(12.5, world.acidLevel + dt * 0.52 * mult);
  } else if (d === DISASTER_TORNADO) {
    const a = world.simTime * 0.65 * (mult > 1 ? 1.2 : 1.0);
    const rad = 14 + Math.sin(world.simTime * 0.4) * 9;
    world.tornadoX = Math.cos(a) * rad;
    world.tornadoZ = Math.sin(a) * rad;
    for (let k = 0; k < 2; k++) {
      const h = world.rand() * 28;
      const r = 2.0 + h * 0.25;
      const pa = world.simTime * 8 + h * 0.6 + k * 3.14;
      world.spawnParticle(
        world.tornadoX + Math.cos(pa) * r,
        h + 0.5,
        world.tornadoZ + Math.sin(pa) * r,
        -Math.sin(pa) * 8, 6, Math.cos(pa) * 8,
        0.58, 0.64, 0.70, 0.9 + h * 0.04, 0.45, 0
      );
    }
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p] || world.isPlayerDisasterImmune(p)) continue;
      const dx = world.tornadoX - world.pPosX[p];
      const dz = world.tornadoZ - world.pPosZ[p];
      const dist = Math.hypot(dx, dz);
      if (dist < 16.5) {
        const str = (1 - dist / 16.5) * 44 * mult;
        world.pVelX[p] += ((dx / (dist || 1)) * str * 1.4 - (dz / (dist || 1)) * str * 0.9) * dt;
        world.pVelZ[p] += ((dz / (dist || 1)) * str * 1.4 + (dx / (dist || 1)) * str * 0.9) * dt;
        world.pVelY[p] += str * 2.2 * dt;
        if (dist < 5.5) {
          world.pHp[p] -= 18 * mult * dt;
          world.pHitFlash[p] = Math.max(world.pHitFlash[p], 0.12);
          if (world.pHp[p] <= 0) world.killPlayer(p, -1, cb);
        }
      }
    }
    world.tornadoBrickTimer += dt * mult;
    if (world.tornadoBrickTimer > 0.35) {
      world.tornadoBrickTimer = 0;
      const cCount = world.querySpatialAABB(
        world.tornadoX - 9.5, -100, world.tornadoZ - 9.5,
        world.tornadoX + 9.5, 100, world.tornadoZ + 9.5
      );
      for (let c = 0; c < cCount; c++) {
        const b = world.queryOut[c];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_DESTRUCTIBLE)) continue;
        const dist = Math.hypot(world.bPosX[b] - world.tornadoX, world.bPosZ[b] - world.tornadoZ);
        if (dist < 9.5) {
          world.breakJointsForBrick(b);
          world.setBrickActive(b, 0);
          world.markTeamSpawnDestroyed(b, cb);
          cb?.onBrickDestroyed?.(b, -1);
          world.spawnDebris(
            world.bPosX[b], world.bPosY[b], world.bPosZ[b],
            (world.rand() - 0.5) * 14, 18 + world.rand() * 14, (world.rand() - 0.5) * 14,
            world.brickWorldHalfX(b), world.bHalfY[b], world.brickWorldHalfZ(b),
            world.bColR[b], world.bColG[b], world.bColB[b],
            world.bMat[b], 6.5
          );
          break;
        }
      }
    }
  } else if (d === DISASTER_EARTHQUAKE) {
    world.quakeIntensity = Math.max(world.quakeIntensity, 0.35 * mult);
    world.cameraTrauma = Math.max(world.cameraTrauma, 0.25);
    world.quakeTimer += dt * mult;
    if (world.quakeTimer > 0.45) {
      world.quakeTimer = 0;
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (!world.pConnected[p] || !world.pAlive[p] || !world.pGrounded[p] || world.isPlayerDisasterImmune(p)) continue;
        world.pVelX[p] += (world.rand() - 0.5) * 24 * mult;
        world.pVelZ[p] += (world.rand() - 0.5) * 24 * mult;
        world.pVelY[p] += 6.5 * mult;
        if (hasStructuralRoofOverhead(world, world.pPosX[p], world.pPosY[p], world.pPosZ[p])) {
          world.pHp[p] -= 7 * mult;
          world.pHitFlash[p] = Math.max(world.pHitFlash[p], 0.12);
          if (world.pHp[p] <= 0) world.killPlayer(p, -1, cb);
        }
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        const b = Math.floor(world.rand() * world.brickCount);
        if (world.bActive[b] && (world.bFlags[b] & BF_DESTRUCTIBLE)) {
          world.breakJointsForBrick(b);
          world.setBrickActive(b, 0);
          world.markTeamSpawnDestroyed(b, cb);
          cb?.onBrickDestroyed?.(b, -1);
          world.spawnDebris(
            world.bPosX[b], world.bPosY[b], world.bPosZ[b],
            (world.rand() - 0.5) * 8, 4, (world.rand() - 0.5) * 8,
            world.brickWorldHalfX(b), world.bHalfY[b], world.brickWorldHalfZ(b),
            world.bColR[b], world.bColG[b], world.bColB[b],
            world.bMat[b], 6.0
          );
          cb?.onSfx?.(SFX_CLATTER, world.bPosX[b], world.bPosY[b], world.bPosZ[b]);
          break;
        }
      }
    }
  } else if (d === DISASTER_TSUNAMI) {
    world.tsunamiTimer += dt;
    if (!world.tsunamiActive) {
      world.tsunamiActive = 1;
      world.tsunamiDir = 1;
      world.tsunamiX = -76;
    }
    const waveSpeed = 16.5 * mult;
    world.tsunamiX += world.tsunamiDir * waveSpeed * dt;
    if (world.tsunamiDir > 0 && world.tsunamiX > 78) {
      world.tsunamiDir = -1;
      world.tsunamiX = 76;
    } else if (world.tsunamiDir < 0 && world.tsunamiX < -78) {
      world.tsunamiDir = 1;
      world.tsunamiX = -76;
    }
    if ((world.tick & 1) === 0) {
      const pz = (world.rand() - 0.5) * 68;
      world.spawnParticle(
        world.tsunamiX + world.tsunamiDir * 6, 11.5 + world.rand() * 2.5, pz,
        world.tsunamiDir * 10, 4 + world.rand() * 4, (world.rand() - 0.5) * 4,
        0.85, 0.95, 1.0, 1.1, 0.6, 10
      );
    }
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p] || world.isPlayerDisasterImmune(p)) continue;
      if (
        Math.abs(world.pPosX[p] - world.tsunamiX) < 7.2 &&
        Math.abs(world.pPosZ[p]) < 38 &&
        world.pPosY[p] < 12.0
      ) {
        world.pVelX[p] += world.tsunamiDir * 44 * mult * dt;
        world.pVelY[p] = Math.max(world.pVelY[p], 6.5);
        world.pHp[p] -= 42 * mult * dt;
        world.pHitFlash[p] = 0.15;
        if (world.pHp[p] <= 0) world.killPlayer(p, -1, cb);
      }
    }
    if ((world.tick % 3) === 0) {
      let smashed = 0;
      const cCount = world.querySpatialAABB(
        world.tsunamiX - 6.5, -40, -38,
        world.tsunamiX + 6.5, 11.0, 38
      );
      for (let c = 0; c < cCount && smashed < 2; c++) {
        const b = world.queryOut[c];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_DESTRUCTIBLE)) continue;
        if (
          world.bPosY[b] < 11.0 &&
          Math.abs(world.bPosX[b] - world.tsunamiX) < 6.5 &&
          Math.abs(world.bPosZ[b]) < 38
        ) {
          world.breakJointsForBrick(b);
          world.setBrickActive(b, 0);
          world.markTeamSpawnDestroyed(b, cb);
          cb?.onBrickDestroyed?.(b, -1);
          world.spawnDebris(
            world.bPosX[b], world.bPosY[b], world.bPosZ[b],
            world.tsunamiDir * (14 + world.rand() * 10), 7 + world.rand() * 6, (world.rand() - 0.5) * 8,
            world.brickWorldHalfX(b), world.bHalfY[b], world.brickWorldHalfZ(b),
            world.bColR[b], world.bColG[b], world.bColB[b],
            world.bMat[b], 5.5
          );
          smashed++;
        }
      }
    }
  } else if (d === DISASTER_BLIZZARD) {
    for (let k = 0; k < 3; k++) {
      world.spawnParticle(
        (world.rand() - 0.5) * 68, 22 + world.rand() * 14, (world.rand() - 0.5) * 68,
        8 + world.rand() * 4, -7 - world.rand() * 4, 4 + world.rand() * 3,
        0.92, 0.97, 1.0, 0.42, 1.6, 1.5
      );
    }
    world.blizzardTimer += dt;
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p] || world.isPlayerDisasterImmune(p)) continue;
      const sheltered = hasStructuralRoofOverhead(world, world.pPosX[p], world.pPosY[p], world.pPosZ[p]);
      if (!sheltered) {
        world.pVelX[p] += 11 * mult * dt;
        world.pVelZ[p] += 5 * mult * dt;
        world.pHp[p] -= 9.5 * mult * dt;
        world.pHitFlash[p] = Math.max(world.pHitFlash[p], 0.08);
        if (world.pHp[p] <= 0) world.killPlayer(p, -1, cb);
      }
    }
  } else if (d === DISASTER_VOLCANO) {
    const vx = -44, vy = 16, vz = -42;
    if ((world.tick & 1) === 0) {
      world.spawnParticle(
        vx + (world.rand() - 0.5) * 5, vy + 1, vz + (world.rand() - 0.5) * 5,
        (world.rand() - 0.5) * 5, 10 + world.rand() * 8, (world.rand() - 0.5) * 5,
        0.28, 0.24, 0.24, 1.6, 1.6, -4.0
      );
    }
    world.volcanoTimer += dt * mult;
    if (world.volcanoTimer >= 0.85) {
      world.volcanoTimer = 0;
      const tx = (world.rand() - 0.5) * 48;
      const tz = (world.rand() - 0.5) * 48;
      const flightT = 2.0 + world.rand() * 0.5;
      const gLava = GRAVITY * 0.55;
      const pvx = (tx - vx) / flightT;
      const pvz = (tz - vz) / flightT;
      const pvy = (2 - vy + 0.5 * gLava * flightT * flightT) / flightT;
      world.spawnProjectile(PROJ_LAVA, -1, vx, vy, vz, pvx, pvy, pvz, 4.5);
      cb?.onSfx?.(SFX_ROCKET, vx, vy, vz);
    }
  } else if (d === DISASTER_LIGHTNING) {
    world.lightningStrikeFlash = Math.max(0, world.lightningStrikeFlash - dt * 3.5);
    if (world.lightningWarnTimer > 0) {
      world.lightningWarnTimer -= dt;
      if (world.lightningWarnTimer <= 0) {
        world.lightningWarnTimer = 0;
        world.lightningStrikeFlash = 1.0;
        world.cameraTrauma = Math.max(world.cameraTrauma, 0.45);
        world.triggerExplosion(world.lightningX, world.lightningY, world.lightningZ, 7.5, -1, cb);
        for (let k = 0; k < 14; k++) {
          world.spawnParticle(
            world.lightningX + (world.rand() - 0.5) * 3,
            world.lightningY + world.rand() * 14,
            world.lightningZ + (world.rand() - 0.5) * 3,
            (world.rand() - 0.5) * 14, 4 + world.rand() * 10, (world.rand() - 0.5) * 14,
            1.0, 0.96, 0.35, 0.55, 0.45, 4.0
          );
        }
      }
    } else {
      world.lightningTimer += dt * mult;
      if (world.lightningTimer >= 1.5) {
        world.lightningTimer = 0;
        let tx = (world.rand() - 0.5) * 44;
        let ty = 2.0;
        let tz = (world.rand() - 0.5) * 44;
        if (world.rand() < 0.75) {
          let chosen = -1;
          let bestScore = -1e9;
          for (let p = 0; p < MAX_PLAYERS; p++) {
            if (!world.pConnected[p] || !world.pAlive[p] || world.isPlayerDisasterImmune(p)) continue;
            const exposed = hasStructuralRoofOverhead(world, world.pPosX[p], world.pPosY[p], world.pPosZ[p]) ? 0 : 8;
            const score = world.pPosY[p] + exposed + world.rand() * 12;
            if (score > bestScore) { bestScore = score; chosen = p; }
          }
          if (chosen >= 0) {
            tx = world.pPosX[chosen] + (world.rand() - 0.5) * 3.5;
            ty = world.pPosY[chosen] + 1.0;
            tz = world.pPosZ[chosen] + (world.rand() - 0.5) * 3.5;
          }
        }
        // Snap lightning strike Y to highest solid surface above (tx, tz) so roofs absorb strikes first!
        let roofY = ty;
        const lCount = world.querySpatialAABB(tx - 0.5, ty, tz - 0.5, tx + 0.5, 32, tz + 0.5);
        for (let c = 0; c < lCount; c++) {
          const b = world.queryOut[c];
          if (!world.bActive[b] || !(world.bFlags[b] & BF_SOLID)) continue;
          if (Math.abs(tx - world.bPosX[b]) <= world.brickWorldHalfX(b) + 0.5 && Math.abs(tz - world.bPosZ[b]) <= world.brickWorldHalfZ(b) + 0.5) {
            const topY = world.bShape[b] === SHAPE_WEDGE ? getWedgeSurfaceY(world, b, tx, tz) : world.bPosY[b] + world.bHalfY[b];
            if (topY > roofY && topY < 32) roofY = topY;
          }
        }
        world.lightningX = tx;
        world.lightningY = roofY;
        world.lightningZ = tz;
        world.lightningWarnTimer = 1.1;
        cb?.onSfx?.(SFX_CHIME, tx, ty, tz);
      }
    }
  } else if (d === DISASTER_SANDSTORM) {
    world.windGustTimer += dt;
    if (world.windGustTimer >= 7.5) {
      world.windGustTimer = 0;
      world.windAngle += Math.PI * 0.5 + (world.rand() - 0.5) * 0.8;
    }
    const wx = Math.cos(world.windAngle);
    const wz = Math.sin(world.windAngle);
    for (let k = 0; k < 3; k++) {
      world.spawnParticle(
        (world.rand() - 0.5) * 66 - wx * 12, 1 + world.rand() * 18, (world.rand() - 0.5) * 66 - wz * 12,
        wx * 26, (world.rand() - 0.5) * 2, wz * 26,
        0.86, 0.72, 0.45, 0.75, 0.9, 0.5
      );
    }
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p] || world.isPlayerDisasterImmune(p)) continue;
      const blocked = isShelteredUpwind(world, world.pPosX[p], world.pPosY[p], world.pPosZ[p], wx, wz);
      const push = (blocked ? 16.0 : 195.0) * mult;
      world.pVelX[p] += wx * push * dt;
      world.pVelZ[p] += wz * push * dt;
      if (!blocked) {
        world.pHp[p] -= 4.5 * mult * dt;
        if (world.pHp[p] <= 0) world.killPlayer(p, -1, cb);
      }
    }
    world.sandstormBrickTimer += dt * mult;
    if (world.sandstormBrickTimer >= 0.7) {
      world.sandstormBrickTimer = 0;
      for (let attempt = 0; attempt < 8; attempt++) {
        const b = Math.floor(world.rand() * world.brickCount);
        if (world.bActive[b] && (world.bFlags[b] & BF_DESTRUCTIBLE)) {
          world.breakJointsForBrick(b);
          world.setBrickActive(b, 0);
          world.markTeamSpawnDestroyed(b, cb);
          cb?.onBrickDestroyed?.(b, -1);
          world.spawnDebris(
            world.bPosX[b], world.bPosY[b], world.bPosZ[b],
            wx * 18, 6 + world.rand() * 6, wz * 18,
            world.brickWorldHalfX(b), world.bHalfY[b], world.brickWorldHalfZ(b),
            world.bColR[b], world.bColG[b], world.bColB[b],
            world.bMat[b], 5.5
          );
          break;
        }
      }
    }
  } else if (d === DISASTER_INFERNO) {
    if (!world.fireIgnited) {
      world.fireIgnited = 1;
      let lit = 0;
      for (let attempt = 0; attempt < 60 && lit < 3; attempt++) {
        const b = Math.floor(world.rand() * world.brickCount);
        if (world.bActive[b] && (world.bFlags[b] & BF_DESTRUCTIBLE) && !(world.bFlags[b] & BF_BURNING)) {
          const wasStatic = (world.bFlags[b] & STATIC_EXCL_FLAGS) === 0;
          world.bFlags[b] |= BF_BURNING;
          world.bTimer[b] = 5.0;
          world.addBurningBrick(b);
          world.markBrickChanged(b);
          if (wasStatic) world.markRenderStaticDirty();
          lit++;
        }
      }
    }
    for (let k = world.burningBrickCount - 1; k >= 0; k--) {
      const b = world.burningBricks[k];
      if (!world.bActive[b] || !(world.bFlags[b] & BF_BURNING)) {
        world.inBurningBricks[b] = 0;
        world.burningBricks[k] = world.burningBricks[--world.burningBrickCount];
        continue;
      }
      world.bTimer[b] -= dt * mult;
      if ((world.tick + b) % 8 === 0) {
        world.spawnParticle(
          world.bPosX[b] + (world.rand() - 0.5) * world.brickWorldHalfX(b) * 1.6,
          world.bPosY[b] + world.bHalfY[b],
          world.bPosZ[b] + (world.rand() - 0.5) * world.brickWorldHalfZ(b) * 1.6,
          (world.rand() - 0.5) * 3, 6 + world.rand() * 5, (world.rand() - 0.5) * 3,
          1.0, 0.35 + world.rand() * 0.35, 0.05, 0.85, 0.55, -6.0
        );
      }
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (!world.pConnected[p] || !world.pAlive[p] || world.isPlayerDisasterImmune(p)) continue;
        const dx = Math.abs(world.pPosX[p] - world.bPosX[b]) - world.brickWorldHalfX(b);
        const dy = Math.abs((world.pPosY[p] + 2.0) - world.bPosY[b]) - world.bHalfY[b];
        const dz = Math.abs(world.pPosZ[p] - world.bPosZ[b]) - world.brickWorldHalfZ(b);
        if (dx < 3.5 && dy < 3.5 && dz < 3.5) {
          world.pHp[p] -= 14 * mult * dt;
          world.pHitFlash[p] = Math.max(world.pHitFlash[p], 0.12);
          if (world.pHp[p] <= 0) world.killPlayer(p, -1, cb);
        }
      }
      if (world.bTimer[b] <= 0) {
        world.bFlags[b] &= ~BF_BURNING;
        world.inBurningBricks[b] = 0;
        world.burningBricks[k] = world.burningBricks[--world.burningBrickCount];
        world.breakJointsForBrick(b);
        world.setBrickActive(b, 0);
        world.markTeamSpawnDestroyed(b, cb);
        cb?.onBrickDestroyed?.(b, -1);
        world.spawnDebris(
          world.bPosX[b], world.bPosY[b], world.bPosZ[b],
          (world.rand() - 0.5) * 6, 4, (world.rand() - 0.5) * 6,
          world.brickWorldHalfX(b), world.bHalfY[b], world.brickWorldHalfZ(b),
          0.18, 0.14, 0.12, world.bMat[b], 5.0
        );
      }
    }
    if (world.burningBrickCount === 0) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const b = Math.floor(world.rand() * world.brickCount);
        if (world.bActive[b] && (world.bFlags[b] & BF_DESTRUCTIBLE) && !(world.bFlags[b] & BF_BURNING)) {
          const wasStatic = (world.bFlags[b] & STATIC_EXCL_FLAGS) === 0;
          world.bFlags[b] |= BF_BURNING;
          world.bTimer[b] = 5.0;
          world.addBurningBrick(b);
          world.markBrickChanged(b);
          if (wasStatic) world.markRenderStaticDirty();
          break;
        }
      }
    }
    world.fireSpreadTimer += dt * mult;
    if (world.fireSpreadTimer >= 1.15) {
      world.fireSpreadTimer = 0;
      let spread = 0;
      const curBurning = world.burningBrickCount;
      for (let k = 0; k < curBurning && spread < 2; k++) {
        const b = world.burningBricks[k];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_BURNING)) continue;
        const bx = world.bPosX[b], by = world.bPosY[b], bz = world.bPosZ[b];
        const cCount = world.querySpatialAABB(bx - 12, by - 12, bz - 12, bx + 12, by + 12, bz + 12);
        for (let c = 0; c < cCount && spread < 2; c++) {
          const nb = world.queryOut[c];
          if (nb === b || !world.bActive[nb]) continue;
          const fl = world.bFlags[nb];
          if (!(fl & BF_DESTRUCTIBLE) || (fl & BF_BURNING)) continue;
          const d2 = (world.bPosX[nb] - bx) ** 2 + (world.bPosY[nb] - by) ** 2 + (world.bPosZ[nb] - bz) ** 2;
          if (d2 < 144) {
            const wasStatic = (fl & STATIC_EXCL_FLAGS) === 0;
            world.bFlags[nb] |= BF_BURNING;
            world.bTimer[nb] = 5.0;
            world.addBurningBrick(nb);
            world.markBrickChanged(nb);
            if (wasStatic) world.markRenderStaticDirty();
            spread++;
          }
        }
      }
    }
  }
}

function stepDisasters(world: WorldState, dt: number, cb?: SimCallbacks): void {
  world.disasterTimer += dt;
  world.quakeIntensity = 0;
  const mult = world.disasterEvent === EVENT_SUPER_DISASTER ? 1.45 : 1.0;

  if (world.disasterType > DISASTER_NONE) {
    stepSingleDisaster(world, world.disasterType, dt, mult, cb);
  }
  if (world.disasterEvent === EVENT_DOUBLE_DISASTER && world.disasterType2 > DISASTER_NONE && world.disasterType2 !== world.disasterType) {
    stepSingleDisaster(world, world.disasterType2, dt, mult, cb);
  }
}

/**
 * Evaluates win conditions and round timers (Host-authoritative).
 * Returns next mode ID (> -1) when a transition should occur, or -1 otherwise.
 */
export function stepRoundLogic(world: WorldState, dt: number, cb?: SimCallbacks): number {
  world.roundTimer -= dt;

  if (world.mode === MODE_HUB) {
    if (world.standalonePlace) {
      if (world.roundPhase === 'ended' && world.roundTimer <= 0) {
        world.roundPhase = 'active';
        world.roundTimer = 60;
        world.winnerSlot = -1;
        world.winnerText = '';
      } else if (world.roundTimer <= 0) {
        world.roundTimer = 60;
      }
      return -1;
    }
    if (world.roundTimer <= 0) {
      const m = world.nextMode;
      world.roundCycleIndex = (world.roundCycleIndex + 1) % 5;
      world.nextMode = 1 + world.roundCycleIndex;
      return m;
    }
    return -1;
  }

  // Dedicated 4-stage Natural Disaster Survival loop (stays inside MODE_DISASTER)
  if (world.mode === MODE_DISASTER) {
    if (world.roundPhase === 'intermission') {
      world.disasterPhase = DISASTER_PHASE_INTERMISSION;
      if (world.roundTimer <= 0) {
        world.roundPhase = 'active';
        world.disasterPhase = DISASTER_PHASE_GRACE;
        const isBlitz = world.disasterEvent === EVENT_BLITZ;
        world.roundTimer = isBlitz ? 35 : 55;
        world.disasterGraceTimer = isBlitz ? 3 : 6;
        world.applyDisasterEventModifiers();
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (!world.pConnected[i]) continue;
          world.pEliminated[i] = 0;
          world.spawnPlayerAtMapSpawn(i, cb);
        }
        cb?.onSfx?.(SFX_CHIME, 0, 10, 0);
        cb?.onDisasterPhaseChange?.(DISASTER_PHASE_GRACE, world.disasterMapId);
      }
      return -1;
    }

    if (world.roundPhase === 'ended') {
      world.disasterPhase = DISASTER_PHASE_RECAP;
      if (world.roundTimer <= 0) {
        return MODE_DISASTER;
      }
      return -1;
    }

    if (world.disasterPhase === DISASTER_PHASE_GRACE) {
      world.disasterGraceTimer -= dt;
      if (world.disasterGraceTimer <= 0) {
        world.disasterPhase = DISASTER_PHASE_ACTIVE;
        world.disasterGraceTimer = 0;
        world.acidLevel = world.isActiveDisaster(DISASTER_ACID) ? -3.0 : -18.0;
        world.tsunamiActive = 0;
        world.tsunamiX = -76;
        world.fireIgnited = 0;
        world.applyDisasterEventModifiers();
        cb?.onSfx?.(SFX_CHIME, 0, 12, 0);
        cb?.onDisasterStart?.(world.disasterType, world.disasterType2, world.disasterEvent, world.disasterMapId);
      }
      return -1;
    }

    let aliveCount = 0;
    let totalConnected = 0;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!world.pConnected[i]) continue;
      totalConnected++;
      if (!world.pEliminated[i]) aliveCount++;
    }

    if ((totalConnected > 0 && aliveCount === 0) || world.roundTimer <= 0) {
      world.roundPhase = 'ended';
      world.disasterPhase = DISASTER_PHASE_RECAP;
      world.roundTimer = 6.0;
      world.lightningWarnTimer = 0;
      world.lightningStrikeFlash = 0;
      world.tsunamiActive = 0;
      world.applyDisasterEventModifiers();
      const survivorNames: string[] = [];
      let firstWin = -1;
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (!world.pConnected[i]) continue;
        if (!world.pEliminated[i]) {
          world.pWins[i]++;
          if (firstWin < 0) firstWin = i;
          survivorNames.push(world.pNames[i] || `Player ${i + 1}`);
        }
        if (world.lobbySpawnCount > 0) {
          world.spawnPlayerAtLobby(i);
        }
      }
      world.winnerSlot = firstWin;
      world.winnerText = survivorNames.length > 0
        ? `Survivors (${survivorNames.length}): ${survivorNames.slice(0, 4).join(', ')}${survivorNames.length > 4 ? '...' : ''}`
        : 'No survivors! Everyone was wiped out!';
      cb?.onRoundEnd?.(firstWin >= 0 ? world.pNames[firstWin] : 'Nobody', world.mode);
      cb?.onSfx?.(SFX_CHIME, 0, 10, 0);
    }
    return -1;
  }

  if (world.roundPhase === 'ended') {
    if (world.roundTimer <= 0) {
      return world.standalonePlace ? world.mode : MODE_HUB;
    }
    return -1;
  }

  // Active minigame checks
  let aliveCount = 0;
  let lastAlive = -1;
  let totalConnected = 0;
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (!world.pConnected[i]) continue;
    totalConnected++;
    if (!world.pEliminated[i]) {
      aliveCount++;
      lastAlive = i;
    }
  }

  if (world.mode === MODE_SPLEEF && ((totalConnected > 1 && aliveCount <= 1) || (totalConnected === 1 && aliveCount === 0))) {
    world.roundPhase = 'ended';
    world.roundTimer = 5.0;
    if (lastAlive >= 0) {
      world.winnerSlot = lastAlive;
      world.pWins[lastAlive]++;
      world.winnerText = `${world.pNames[lastAlive]} survived and won!`;
      cb?.onRoundEnd?.(world.pNames[lastAlive], world.mode);
    } else {
      world.winnerSlot = -1;
      world.winnerText = 'No survivors this round!';
      cb?.onRoundEnd?.('Nobody', world.mode);
    }
    cb?.onSfx?.(SFX_CHIME, 0, 10, 0);
    return -1;
  }

  if (world.mode === MODE_DOOMSPIRE) {
    let aliveTeams = 0;
    let winningTeam = -1;
    for (let t = 0; t < 4; t++) {
      if (world.teamSpawnAlive[t]) {
        aliveTeams++;
        winningTeam = t;
      }
    }
    if (aliveTeams <= 1) {
      const tNames = ['Red', 'Blue', 'Yellow', 'Green'];
      world.roundPhase = 'ended';
      world.roundTimer = 5.5;
      if (winningTeam >= 0) {
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (world.pConnected[i] && world.pTeam[i] === winningTeam) {
            world.pWins[i]++;
            world.winnerSlot = i;
          }
        }
        world.winnerText = `${tNames[winningTeam]} Team conquered Doomspire!`;
        cb?.onRoundEnd?.(`${tNames[winningTeam]} Team`, world.mode);
      } else {
        world.winnerText = 'All towers collapsed!';
        cb?.onRoundEnd?.('Draw', world.mode);
      }
      cb?.onSfx?.(SFX_CHIME, 0, 10, 0);
      return -1;
    }
  }

  if (world.roundTimer <= 0) {
    world.roundPhase = 'ended';
    world.roundTimer = 5.0;
    if (world.mode === MODE_SFOTH) {
      let best = -1;
      let bestK = -1;
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (!world.pConnected[i]) continue;
        if (world.pRoundKos[i] > bestK) {
          bestK = world.pRoundKos[i];
          best = i;
        }
      }
      if (best >= 0) {
        world.winnerSlot = best;
        world.pWins[best]++;
        world.winnerText = `${world.pNames[best]} rules SFOTH (${bestK} KOs)!`;
        cb?.onRoundEnd?.(world.pNames[best], world.mode);
      } else {
        world.winnerSlot = -1;
        world.winnerText = 'Round Over — No winner!';
        cb?.onRoundEnd?.('No one', world.mode);
      }
    } else if (world.mode === MODE_DOOMSPIRE) {
      const tNames = ['Red', 'Blue', 'Yellow', 'Green'];
      let bestTeam = -1;
      let bestScore = -1;
      let isTie = false;
      for (let t = 0; t < 4; t++) {
        let teamAlive = 0;
        let teamKos = 0;
        let teamConnected = 0;
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (!world.pConnected[i] || world.pTeam[i] !== t) continue;
          teamConnected++;
          if (!world.pEliminated[i]) teamAlive++;
          teamKos += world.pRoundKos[i];
        }
        if (teamConnected === 0 && !world.teamSpawnAlive[t]) continue;
        const score = (world.teamSpawnAlive[t] ? 10000 : 0) + teamAlive * 100 + teamKos;
        if (score > bestScore) {
          bestScore = score;
          bestTeam = t;
          isTie = false;
        } else if (score === bestScore) {
          isTie = true;
        }
      }
      if (bestTeam >= 0 && !isTie) {
        let leadSlot = -1;
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (world.pConnected[i] && world.pTeam[i] === bestTeam) {
            world.pWins[i]++;
            if (leadSlot < 0) leadSlot = i;
          }
        }
        world.winnerSlot = leadSlot;
        world.winnerText = `${tNames[bestTeam]} Team wins Doomspire!`;
        cb?.onRoundEnd?.(`${tNames[bestTeam]} Team`, world.mode);
      } else {
        world.winnerSlot = -1;
        world.winnerText = 'Time up — Doomspire Draw!';
        cb?.onRoundEnd?.('Draw', world.mode);
      }
    } else {
      let best = lastAlive >= 0 ? lastAlive : 0;
      if (world.mode === MODE_OBBY) {
        let bestCp = -2;
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (world.pConnected[i] && world.pCheckpoint[i] > bestCp) {
            bestCp = world.pCheckpoint[i];
            best = i;
          }
        }
      }
      world.winnerSlot = best;
      world.pWins[best]++;
      world.winnerText = `${world.pNames[best]} wins the round!`;
      cb?.onRoundEnd?.(world.pNames[best], world.mode);
    }
    cb?.onSfx?.(SFX_CHIME, 0, 10, 0);
  }

  return -1;
}
