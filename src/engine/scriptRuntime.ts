// Deterministic, Sandboxed Scratch-Style Visual Block Script Runtime for Roadblocks.
// Zero eval() / new Function(). Runs inside the authoritative 30 Hz tick with strict
// safety budgets (max 500 ops/thread/tick, max 128 concurrent threads, runaway loop guard).

import type { BlockNode, BlockScriptDoc } from '../../server/types';
import {
  WorldState,
  MAX_PLAYERS,
  BF_SOLID,
  BF_KILL,
  BF_DYNAMIC,
  BF_TEAM_SPAWN,
  MAT_STUDDED,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_TRUSS,
  MAT_SPAWN,
  MAT_INLET,
  MAT_WELD,
  MAT_GLUE,
  MAT_UNIVERSAL,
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
  SFX_JUMP,
  SFX_BOUNCE,
  SFX_SLASH,
  SFX_LUNGE,
  SFX_ROCKET,
  SFX_EXPLOSION,
  SFX_CLATTER,
  SFX_OOF,
  SFX_CHIME,
  SFX_CHECKPOINT,
  SFX_TILE_DROP,
  SFX_INTERACT,
  SFX_FALL_THUD,
  TOOL_SWORD,
  TOOL_ROCKET,
  TOOL_SLINGSHOT,
  TOOL_BOMB,
  TOOL_SNOWBALL,
  TOOL_CUSTOM_BASE,
  DISASTER_NONE,
  DISASTER_METEOR,
  DISASTER_ACID,
  DISASTER_TORNADO,
  DISASTER_EARTHQUAKE,
  DISASTER_TSUNAMI,
  DISASTER_BLIZZARD,
  DISASTER_VOLCANO,
  DISASTER_LIGHTNING,
  DISASTER_SANDSTORM,
  DISASTER_INFERNO,
  EVENT_NONE,
  EVENT_DOUBLE_DISASTER,
  EVENT_LOW_GRAVITY,
  EVENT_TURBO_SPEED,
  EVENT_SUPER_DISASTER,
  EVENT_BLITZ,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_GRACE,
  DISASTER_PHASE_ACTIVE,
  DISASTER_PHASE_RECAP,
  type SimCallbacks,
} from './physics';
import { getBrickRGB, BRICK_PALETTE } from './avatar';
import { defaultLook, MAX_ACCESSORIES, type CharLook, type CharPart } from './charLook';
import { GUI_ALL, GUI_LIMITS, type GuiOp } from './gui';

const MAX_OPS_PER_THREAD_TICK = 500;
const MAX_GLOBAL_OPS_PER_TICK = 4000;
const MAX_THREADS = 128;
const MAX_THREADS_PER_SCRIPT = 24;
const MAX_BROADCASTS_PER_SCRIPT_TICK = 16;
const MAX_EVAL_DEPTH = 32;
const MAX_REMOTE_EVENTS_PER_TICK = 16;
const MAX_SCRIPT_STR_LEN = 1024;
const MAX_GLOBAL_VARS = 256;
const MAX_PLAYER_VARS = 128;
const MAX_WORLD_COORD = 1e5;
const MAX_PLAYER_VEL = 1e4;
const YIELD_THREAD = { _rbYield: 'thread' as const };
const YIELD_GLOBAL = { _rbYield: 'global' as const };

function finiteOrZero(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

function clampCoord(v: number): number {
  return Number.isFinite(v) ? Math.max(-MAX_WORLD_COORD, Math.min(MAX_WORLD_COORD, v)) : 0;
}

function clampVel(v: number): number {
  return Number.isFinite(v) ? Math.max(-MAX_PLAYER_VEL, Math.min(MAX_PLAYER_VEL, v)) : 0;
}

function clampScriptValue(v: number | string | boolean): number | string {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return v.length > MAX_SCRIPT_STR_LEN ? v.slice(0, MAX_SCRIPT_STR_LEN) : v;
  return finiteOrZero(v);
}

interface ExecFrame {
  nodes: BlockNode[];
  ip: number;
  loopKind?: 'repeat' | 'while' | 'players' | 'team';
  loopNode?: BlockNode;
  loopRemaining?: number;
  playerCursor?: number;
  teamFilter?: number;
  savedNoPlayer?: boolean;
  savedPlayerSlot?: number;
}

interface ScriptThread {
  scriptId: string;
  scriptName: string;
  frames: ExecFrame[];
  waitSec: number;
  playerSlot: number;
  brickIdx: number;
  stopped: boolean;
  noPlayer: boolean; // true when playerSlot is a placeholder (game/round start, brick events, timers)
  guiItem?: string; // grid click: the clicked item id, read by s_gui_item
  lastClickedTag?: string; // brick click: per-thread clicked tag, read by s_last_clicked_tag
  lastEventData?: string; // custom tool / server / client event: per-thread payload, read by s_last_event_data
}

export interface ScriptRuntimeHooks {
  onAnnouncement: (text: string) => void;
  onSystemChat: (text: string) => void;
  onHudStat: (label: string, value: string) => void;
  onAwardTix: (playerSlot: number, amount: number) => void;
  onCustomSfx?: (name: string) => void;
  onAmbientLayer?: (kind: 'wind' | 'rain' | 'water' | 'neon' | 'cave', vol: number) => void;
  onPromptSync?: (tag: string, label: string) => void;
  onFireServer?: (name: string, payload: string) => void;
  onFireClient?: (targetSlot: number, name: string, payload: string) => void;
  onLog?: (entry: string) => void;
  onTagOp?: (op: number, tag: string, a: number, b: number, c: number) => void;
  onBrickMove?: (tag: string, dx: number, dy: number, dz: number) => void;
  onDataStoreSave?: (playerSlot: number, key: string, val: number | string | boolean) => void;
  onDataStoreLoad?: (playerSlot: number, key: string) => number | string | boolean | undefined;
  onDataStoreDelete?: (playerSlot: number, key: string) => void;
  onDataStoreHas?: (playerSlot: number, key: string) => boolean;
  onGlobalDataSave?: (key: string, val: number | string | boolean) => void;
  onGlobalDataLoad?: (key: string) => number | string | boolean | undefined;
  onLeaderboardSet?: (playerSlot: number, board: string, score: number) => void;
  onLeaderboardTopName?: (board: string, pos: number) => string;
  onLeaderboardTopScore?: (board: string, pos: number) => number;
  onLeaderboardRank?: (playerSlot: number, board: string) => number;
  onGlobalVarChange?: (name: string, val: number | string | boolean) => void;
  onEnvChange?: (kind: 'atmosphere' | 'gravity' | 'fluidLevel', val: string | number) => void;
  onGuiOp?: (slot: number, op: GuiOp) => void; // slot is GUI_ALL for shared ops
  onHasGamepass?: (playerSlot: number, passRef: string) => boolean;
  onResetMap?: () => void;
  onPortalPlace?: (playerSlot: number, placeId: string) => void;
  onAwardBadge?: (playerSlot: number, badgeId: string) => void;
  onCharLook?: (playerSlot: number) => void; // world.pLook[slot] changed; hosts replicate it
}

export type ScriptRuntimeMode = 'solo' | 'server' | 'client';

// Security sandbox: opcodes that mutate authoritative world, physics, combat, or economy.
// Blocked unconditionally when BlockScriptRuntime runs in 'client' mode (FilteringEnabled).
const SERVER_ONLY_OPS = new Set<string>([
  'w_move_bricks', 'w_set_pos', 'w_set_color', 'w_set_alpha', 'w_set_active',
  'w_set_solid', 'w_set_anchored', 'w_apply_impulse', 'w_break_joints', 'w_set_kill',
  'w_set_material', 'w_scale_bricks', 'w_rotate_bricks',
  'w_spawn_brick', 'w_explosion', 'w_gravity', 'w_fluid_level', 'w_disaster', 'w_set_prompt',
  'p_tp_pos', 'p_tp_tag', 'p_launch', 'p_damage', 'p_heal', 'p_max_hp', 'p_speed',
  'p_jump', 'p_give_tool', 'p_give_custom_tool', 'p_clear_tools', 'p_set_team', 'p_add_score', 'p_award_tix',
  'p_respawn', 'p_eliminate', 'pvar_set', 'ui_round_timer', 'ui_end_round', 'net_fire_client',
  't_add_score', 't_set_score',
  'ds_save_pvar', 'ds_add_pvar', 'ds_load_pvar', 'ds_delete_pvar', 'ds_has_pvar',
  'ds_save_global', 'ds_load_global',
  'ds_lb_set', 'ds_lb_top_name', 'ds_lb_top_score', 'ds_lb_rank',
  'gp_owns_pass',
  'w_reset_map', 'p_portal_place', 'w_disaster_config', 'w_combat_rules', 'p_award_badge',
  'gui_visible', 'gui_grid_add', 'gui_grid_remove', 'gui_grid_clear',
  'p_play_anim', 'p_stop_anim', 'p_body_color', 'p_body_scale', 'p_add_accessory', 'p_clear_accessories',
  'p_avatar_item', 'p_reset_character',
]);

// Body part select -> CharLook.colors indices (head, torso, leftArm, rightArm, leftLeg, rightLeg).
const BODY_PART_MAP: Record<string, readonly number[]> = {
  Head: [0], Torso: [1], 'Left Arm': [2], 'Right Arm': [3], 'Left Leg': [4], 'Right Leg': [5],
  Shirt: [1, 2, 3], Pants: [4, 5], All: [0, 1, 2, 3, 4, 5],
};
const ACC_PART_MAP: Record<string, CharPart> = {
  Head: 'head', Torso: 'torso', 'Left Arm': 'leftArm', 'Right Arm': 'rightArm', 'Left Leg': 'leftLeg', 'Right Leg': 'rightLeg',
};

const CANONICAL_DECIMAL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

// Text sockets yield strings; only plain canonical decimal strings become numbers
// (preserving leading-zero IDs like "007" and hex/binary/octal literals like "0x1F" verbatim).
function coerceNumericText(v: number | string | boolean): number | string | boolean {
  if (typeof v !== 'string') return v;
  const trimmed = v.trim();
  if (!CANONICAL_DECIMAL_RE.test(trimmed)) return v;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : v;
}

const MAT_MAP: Record<string, number> = {
  Studded: MAT_STUDDED,
  Smooth: MAT_SMOOTH,
  Neon: MAT_NEON,
  Truss: MAT_TRUSS,
  Spawn: MAT_SPAWN,
  Inlet: MAT_INLET,
  Weld: MAT_WELD,
  Glue: MAT_GLUE,
  Universal: MAT_UNIVERSAL,
};

const SOUND_MAP: Record<string, number> = {
  Jump: SFX_JUMP, Bounce: SFX_BOUNCE, Slash: SFX_SLASH, Lunge: SFX_LUNGE,
  Rocket: SFX_ROCKET, Explosion: SFX_EXPLOSION, Clatter: SFX_CLATTER,
  Oof: SFX_OOF, Chime: SFX_CHIME, Checkpoint: SFX_CHECKPOINT, TileDrop: SFX_TILE_DROP, Interact: SFX_INTERACT, FallThud: SFX_FALL_THUD,
};

const TOOL_MAP: Record<string, number> = {
  Sword: TOOL_SWORD, Rocket: TOOL_ROCKET, Slingshot: TOOL_SLINGSHOT,
  Bomb: TOOL_BOMB, Snowball: TOOL_SNOWBALL,
};

const DISASTER_MAP: Record<string, number> = {
  None: DISASTER_NONE, 'Meteor Shower': DISASTER_METEOR, 'Rising Acid': DISASTER_ACID,
  Tornado: DISASTER_TORNADO, Earthquake: DISASTER_EARTHQUAKE,
  Tsunami: DISASTER_TSUNAMI, Blizzard: DISASTER_BLIZZARD,
  'Volcanic Eruption': DISASTER_VOLCANO, Thunderstorm: DISASTER_LIGHTNING,
  Sandstorm: DISASTER_SANDSTORM, Inferno: DISASTER_INFERNO,
};

const TEAM_MAP: Record<string, number> = { Red: 0, Blue: 1, Yellow: 2, Green: 3 };
const TOOL_NAMES: readonly string[] = ['', 'Sword', 'Rocket', 'Slingshot', 'Bomb', 'Snowball'];
const EMPTY_BRICK_LIST: readonly number[] = [];

function round2(v: number): number { return Math.round(v * 100) / 100 || 0; }
function round3(v: number): number { return Math.round(v * 1000) / 1000 || 0; }
function round4(v: number): number { return Math.round(v * 10000) / 10000 || 0; }

interface IndexedHat {
  scriptId: string;
  scriptName: string;
  hat: BlockNode;
  body: BlockNode[];
  period: number;
  acc: number;
}

const DISASTER_EVENT_MAP: Record<string, number> = {
  None: EVENT_NONE,
  Double: EVENT_DOUBLE_DISASTER,
  'Double Disaster': EVENT_DOUBLE_DISASTER,
  LowGravity: EVENT_LOW_GRAVITY,
  'Low Gravity': EVENT_LOW_GRAVITY,
  TurboSpeed: EVENT_TURBO_SPEED,
  'Turbo Speed': EVENT_TURBO_SPEED,
  Super: EVENT_SUPER_DISASTER,
  'Super Disaster': EVENT_SUPER_DISASTER,
  Blitz: EVENT_BLITZ,
};

const DISASTER_PHASE_MAP: Record<string, number> = {
  Intermission: DISASTER_PHASE_INTERMISSION,
  Grace: DISASTER_PHASE_GRACE,
  Active: DISASTER_PHASE_ACTIVE,
  Recap: DISASTER_PHASE_RECAP,
};

export class BlockScriptRuntime {
  public mode: ScriptRuntimeMode = 'solo';
  private allScripts: BlockScriptDoc[] = [];
  private scripts: BlockScriptDoc[] = [];
  private threads: ScriptThread[] = [];
  private globals = new Map<string, number | string>();
  private playerVars: Array<Map<string, number | string>> = Array.from({ length: MAX_PLAYERS }, () => new Map());
  private hatsByOp = new Map<string, IndexedHat[]>();
  private everyHats: IndexedHat[] = [];
  private touchCooldowns = new Map<string, number>();
  private tempBricks: Array<{ idx: number; life: number }> = [];
  private freeTempBrickSlots: number[] = [];
  private tixAwardedThisRound = 0;
  private lastClickedTag = '';
  private charDirty = 0; // bitmask of slots whose look changed this tick
  private resetGen = 0; // incremented on reset()/loadScripts() to abort active tick loop cleanly
  private lastEventData = '';
  private curThreadOps = 0;
  private curGlobalOps = 0;
  private stmtStartThreadOps = 1;
  private stmtStartGlobalOps = 1;
  private inTick = false;
  private remoteEventsThisTick = 0;
  private broadcastsThisTick = new Map<string, number>();
  private teamSpawnCache = new WeakMap<WorldState, { brickCount: number; roundId: number; indices: number[] }>();
  private dsWarned = false;

  public readonly debugLogs: string[] = [];
  public throttledLoopCount = 0;

  private hooks: ScriptRuntimeHooks;

  constructor(hooks: ScriptRuntimeHooks) {
    this.hooks = hooks;
  }

  public setMode(mode: ScriptRuntimeMode): void {
    this.mode = mode;
    this.scripts = this.filterScriptsForMode(this.allScripts, mode);
    for (let i = 0; i < this.threads.length; i++) this.threads[i].stopped = true;
    this.threads = [];
    this.resetGen++;
    this.rebuildHatIndex();
  }

  private rebuildHatIndex(): void {
    this.hatsByOp.clear();
    this.everyHats.length = 0;
    for (let di = 0; di < this.scripts.length; di++) {
      const doc = this.scripts[di];
      const scriptId = doc.id || doc.name;
      const stacks = doc.stacks;
      for (let si = 0; si < stacks.length; si++) {
        const stack = stacks[si];
        if (!stack || stack.length < 2) continue;
        const hat = stack[0];
        const entry: IndexedHat = {
          scriptId,
          scriptName: doc.name,
          hat,
          body: stack.slice(1),
          period: hat.op === 'ev_every_sec' ? Math.max(0.1, Number(hat.fields.sec) || 1) : 0,
          acc: 0,
        };
        let bucket = this.hatsByOp.get(hat.op);
        if (!bucket) {
          bucket = [];
          this.hatsByOp.set(hat.op, bucket);
        }
        bucket.push(entry);
        if (hat.op === 'ev_every_sec') {
          this.everyHats.push(entry);
        }
      }
    }
  }

  private filterScriptsForMode(docs: readonly BlockScriptDoc[], mode: ScriptRuntimeMode): BlockScriptDoc[] {
    return docs.filter((d) => {
      if (!d || !d.enabled) return false;
      const ctx = d.runContext === 'client' ? 'client' : 'server';
      if (mode === 'server') return ctx === 'server';
      if (mode === 'client') return ctx === 'client';
      return true; // 'solo' runs both server and client scripts locally
    });
  }

  public loadScripts(docs: readonly BlockScriptDoc[], mode?: ScriptRuntimeMode): void {
    if (mode) this.mode = mode;
    this.allScripts = docs.filter((d) => d && d.enabled);
    this.scripts = this.filterScriptsForMode(this.allScripts, this.mode);
    for (let i = 0; i < this.threads.length; i++) this.threads[i].stopped = true;
    this.threads = [];
    this.resetGen++;
    this.charDirty = 0;
    this.globals.clear();
    for (let i = 0; i < this.playerVars.length; i++) this.playerVars[i].clear();
    this.rebuildHatIndex();
    this.touchCooldowns.clear();
    this.tempBricks = [];
    this.freeTempBrickSlots = [];
    this.tixAwardedThisRound = 0;
    this.lastClickedTag = '';
    this.lastEventData = '';
    if (!this.inTick) {
      this.curThreadOps = 0;
      this.curGlobalOps = 0;
      this.remoteEventsThisTick = 0;
      this.broadcastsThisTick.clear();
    }
    this.teamSpawnCache = new WeakMap();
    this.throttledLoopCount = 0;
    this.dsWarned = false;
    this.debugLogs.length = 0;
  }

  public clearPlayerVars(slot: number): void {
    if (slot >= 0 && slot < this.playerVars.length) {
      this.playerVars[slot].clear();
    }
  }

  public reset(): void {
    for (let i = 0; i < this.threads.length; i++) this.threads[i].stopped = true;
    this.threads = [];
    this.resetGen++;
    for (let i = 0; i < this.everyHats.length; i++) this.everyHats[i].acc = 0;
    this.charDirty = 0;
    this.globals.clear();
    for (let i = 0; i < this.playerVars.length; i++) this.playerVars[i].clear();
    this.touchCooldowns.clear();
    this.tempBricks = [];
    this.freeTempBrickSlots = [];
    this.tixAwardedThisRound = 0;
    this.lastClickedTag = '';
    this.lastEventData = '';
    if (!this.inTick) {
      this.curThreadOps = 0;
      this.curGlobalOps = 0;
      this.remoteEventsThisTick = 0;
      this.broadcastsThisTick.clear();
    }
    this.teamSpawnCache = new WeakMap();
    this.throttledLoopCount = 0;
    this.dsWarned = false;
  }

  private warnMissingDataStore(op: string): void {
    if (this.dsWarned) return;
    this.dsWarned = true;
    this.log(`[DataStore] '${op}' ignored: DataStore is not active in this session.`);
  }

  private resolveTeamIdx(raw: number | string | boolean, world: WorldState): number {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? Math.max(0, Math.min(15, Math.floor(raw))) : 0;
    }
    const str = String(raw ?? '').trim();
    if (!str) return 0;
    const low = str.toLowerCase();
    for (let i = 0; i < world.teamDefs.length; i++) {
      if (world.teamDefs[i].name.trim().toLowerCase() === low) {
        return Math.max(0, Math.min(15, world.teamDefs[i].id | 0));
      }
    }
    if (str in TEAM_MAP) return TEAM_MAP[str];
    if (low === 'red') return 0;
    if (low === 'blue') return 1;
    if (low === 'yellow') return 2;
    if (low === 'green') return 3;
    if (CANONICAL_DECIMAL_RE.test(str)) {
      const n = Number(str);
      if (Number.isFinite(n)) return Math.max(0, Math.min(15, Math.floor(n)));
    }
    return 0;
  }

  public log(msg: string): void {
    this.debugLogs.push(msg);
    if (this.debugLogs.length > 60) this.debugLogs.shift();
    this.hooks.onLog?.(msg);
  }

  public getVariablesSnapshot(): Record<string, number | string> {
    return Object.fromEntries(this.globals.entries());
  }

  private spawnThread(
    scriptId: string,
    scriptName: string,
    nodes: BlockNode[],
    playerSlot = 0,
    brickIdx = -1,
    noPlayer = false,
    guiItem?: string,
    lastClickedTag?: string,
    lastEventData?: string
  ): void {
    if (nodes.length === 0 || this.threads.length >= MAX_THREADS) return;
    let perScript = 0;
    for (let i = 0; i < this.threads.length; i++) {
      if (this.threads[i].scriptId === scriptId && !this.threads[i].stopped) {
        if (++perScript >= MAX_THREADS_PER_SCRIPT) return;
      }
    }
    this.threads.push({
      scriptId,
      scriptName,
      frames: [{ nodes, ip: 0 }],
      waitSec: 0,
      playerSlot,
      brickIdx,
      stopped: false,
      noPlayer,
      guiItem,
      lastClickedTag,
      lastEventData,
    });
  }

  public triggerGameStart(): void {
    this.triggerHat('ev_game_start', () => true, 0, -1, true);
  }

  public triggerRoundStart(): void {
    this.tixAwardedThisRound = 0;
    this.triggerHat('ev_round_start', () => true, 0, -1, true);
  }

  public triggerBrickInteract(world: WorldState, playerSlot: number, brickIdx: number): void {
    const tag = world.getBrickTag(brickIdx);
    this.triggerHat('ev_brick_interact', (hat) => {
      const want = String(hat.fields.tag || '').trim();
      return !want || want === tag;
    }, playerSlot, brickIdx);
  }

  public triggerBrickClicked(world: WorldState, playerSlot: number, brickIdx: number): void {
    const tag = world.getBrickTag(brickIdx);
    this.lastClickedTag = tag;
    this.triggerHat('ev_brick_clicked', (hat) => {
      const want = String(hat.fields.tag || '').trim();
      return !want || want === '*' || want === tag;
    }, playerSlot, brickIdx, false, undefined, tag);
  }

  public triggerBrickTouched(world: WorldState, playerSlot: number, brickIdx: number): void {
    if (this.scripts.length === 0) return;
    const tag = world.getBrickTag(brickIdx);
    if (!tag) return;
    const key = `${playerSlot}:${brickIdx}`;
    const cd = this.touchCooldowns.get(key) || 0;
    if (cd > 0) return;
    this.touchCooldowns.set(key, 0.45);
    this.triggerHat('ev_brick_touched', (hat) => String(hat.fields.tag || '').trim() === tag, playerSlot, brickIdx);
  }

  public triggerBrickDestroyed(world: WorldState, brickIdx: number, attackerSlot = -1): void {
    const tag = world.getBrickTag(brickIdx);
    if (!tag) return;
    const pSlot = attackerSlot >= 0 ? attackerSlot : 0;
    const noPlayer = attackerSlot < 0;
    this.triggerHat('ev_brick_destroyed', (hat) => String(hat.fields.tag || '').trim() === tag, pSlot, brickIdx, noPlayer);
  }

  public triggerBrickImpact(world: WorldState, brickIdx: number, speed: number): void {
    const tag = world.getBrickTag(brickIdx);
    this.triggerHat('ev_brick_impact', (hat) => {
      const reqTag = String(hat.fields.tag || '').trim();
      const minSpd = Number(hat.fields.minSpeed) || 0;
      return speed >= minSpd && (!reqTag || reqTag === tag);
    }, 0, brickIdx, true);
  }

  public triggerPlayerSpawn(slot: number): void {
    this.triggerHat('ev_player_spawn', () => true, slot, -1);
  }

  public fireWorldLoaded(): void {
    this.triggerHat('ev_world_loaded', () => true, -1, -1, true);
  }

  // Restores persisted globals without firing onGlobalVarChange (this is loading, not a script change).
  public hydrateGlobalVars(vars: Record<string, number | string | boolean>): void {
    for (const k of Object.keys(vars)) {
      const key = String(k).slice(0, 64);
      if (!this.globals.has(key) && this.globals.size >= MAX_GLOBAL_VARS) continue;
      this.globals.set(key, clampScriptValue(vars[k]));
    }
  }

  public getGlobalVar(name: string): number | string | undefined {
    return this.globals.get(name);
  }

  public triggerPlayerDied(slot: number): void {
    this.triggerHat('ev_player_died', () => true, slot, -1);
  }

  public triggerPlayerKo(_world: WorldState, killerSlot: number): void {
    if (killerSlot < 0 || killerSlot >= MAX_PLAYERS) return;
    this.triggerHat('ev_player_ko', () => true, killerSlot, -1);
  }

  public triggerToolUsed(slot: number, toolId: number): void {
    this.triggerHat('ev_tool_used', (hat) => {
      const req = String(hat.fields.tool || 'Any');
      return req === 'Any' || TOOL_MAP[req] === toolId;
    }, slot, -1);
  }

  public triggerCustomToolUsed(slot: number, toolName: string, scriptEvent?: string): void {
    const ev = (scriptEvent || '').trim();
    const evData = ev || toolName;
    this.lastEventData = evData;
    const tnLow = toolName.toLowerCase();
    const evLow = ev.toLowerCase();
    this.triggerHat('ev_custom_tool', (hat) => {
      const want = String(hat.fields.name || '').trim().toLowerCase();
      return !want || want === '*' || want === tnLow || (evLow.length > 0 && want === evLow);
    }, slot, -1, false, undefined, undefined, evData);
  }

  public triggerChat(slot: number, text: string): void {
    const low = text.toLowerCase();
    this.triggerHat('ev_player_chat', (hat) => {
      const needle = String(hat.fields.text || '').toLowerCase();
      return needle.length > 0 && low.includes(needle);
    }, slot, -1);
  }

  private triggerBroadcast(
    msg: string,
    playerSlot: number,
    noPlayer = false,
    guiItem?: string,
    lastClickedTag?: string,
    lastEventData?: string
  ): void {
    this.triggerHat('ev_broadcast', (hat) => String(hat.fields.msg || '') === msg, playerSlot, -1, noPlayer, guiItem, lastClickedTag, lastEventData);
  }

  public triggerServerEvent(slot: number, name: string, payload: string): void {
    if (this.mode === 'client') return;
    const s = Math.max(0, Math.min(MAX_PLAYERS - 1, slot));
    const cleanPayload = String(clampScriptValue(String(payload ?? '')));
    this.lastEventData = cleanPayload;
    if (this.globals.has('event_data') || this.globals.size < MAX_GLOBAL_VARS) {
      this.globals.set('event_data', cleanPayload);
      this.hooks.onGlobalVarChange?.('event_data', cleanPayload);
    }
    const pMap = this.playerVars[s];
    if (pMap && (pMap.has('event_data') || pMap.size < MAX_PLAYER_VARS)) {
      pMap.set('event_data', cleanPayload);
    }
    this.triggerHat('ev_server_event', (hat) => String(hat.fields.name || '').trim() === name, s, -1, false, undefined, undefined, cleanPayload);
  }

  public triggerClientEvent(slot: number, name: string, payload: string): void {
    if (this.mode === 'server') return;
    const s = Math.max(0, Math.min(MAX_PLAYERS - 1, slot));
    const cleanPayload = String(clampScriptValue(String(payload ?? '')));
    this.lastEventData = cleanPayload;
    if (this.globals.has('event_data') || this.globals.size < MAX_GLOBAL_VARS) {
      this.globals.set('event_data', cleanPayload);
      this.hooks.onGlobalVarChange?.('event_data', cleanPayload);
    }
    const pMap = this.playerVars[s];
    if (pMap && (pMap.has('event_data') || pMap.size < MAX_PLAYER_VARS)) {
      pMap.set('event_data', cleanPayload);
    }
    this.triggerHat('ev_client_event', (hat) => String(hat.fields.name || '').trim() === name, s, -1, false, undefined, undefined, cleanPayload);
  }

  // Runs in every mode (no client/server guard): GUI clicks are player input, not authoritative ops.
  public triggerGuiClick(slot: number, name: string, itemId?: string): void {
    const s = slot >= 0 ? Math.min(MAX_PLAYERS - 1, slot) : -1;
    if (itemId === undefined) {
      this.triggerHat('ev_gui_click', (hat) => String(hat.fields.name || '').trim() === name, s, -1);
    } else {
      this.triggerHat('ev_gui_grid_click', (hat) => String(hat.fields.grid || '').trim() === name, s, -1, false, itemId);
    }
  }

  // No player context (no-player hats, slot -1) means the op goes to the shared layer for every player.
  private emitGui(th: ScriptThread, op: GuiOp): void {
    const target = th.noPlayer || th.playerSlot < 0 ? GUI_ALL : Math.min(th.playerSlot, MAX_PLAYERS - 1);
    this.hooks.onGuiOp?.(target, op);
  }

  private applyCharOp(node: BlockNode, l: CharLook, world: WorldState, th: ScriptThread): void {
    switch (node.op) {
      case 'p_play_anim':
        l.anim = this.evalStr(node, 'name', world, th).trim().slice(0, 32);
        l.animSeq = (l.animSeq + 1) % 1e9;
        return;
      case 'p_stop_anim':
        l.anim = '';
        return;
      case 'p_body_color': {
        const idx = Math.floor(Number(node.fields.colorIdx));
        if (!(idx >= 0 && idx < BRICK_PALETTE.length)) return;
        for (const p of BODY_PART_MAP[String(node.fields.part)] ?? []) l.colors[p] = idx;
        return;
      }
      case 'p_body_scale': {
        const c = (v: number) => (Number.isFinite(v) ? Math.max(0.5, Math.min(2, v)) : 1);
        l.w = c(this.evalNum(node, 'w', world, th));
        l.h = c(this.evalNum(node, 'h', world, th));
        return;
      }
      case 'p_add_accessory': {
        const tag = this.evalStr(node, 'tag', world, th).trim().slice(0, 32);
        if (!tag || l.acc.length >= MAX_ACCESSORIES) return;
        const c = (v: number) => (Number.isFinite(v) ? Math.max(-20, Math.min(20, v)) : 0);
        l.acc.push({
          tag,
          part: ACC_PART_MAP[String(node.fields.part)] ?? 'head',
          x: c(this.evalNum(node, 'x', world, th)), y: c(this.evalNum(node, 'y', world, th)), z: c(this.evalNum(node, 'z', world, th)),
        });
        return;
      }
      case 'p_clear_accessories':
        l.acc.length = 0;
        return;
      case 'p_avatar_item': {
        const hide = String(node.fields.mode) === 'Hide';
        if (String(node.fields.item) === 'Shirt') l.hideShirt = hide;
        else l.hideHat = hide;
        return;
      }
    }
  }

  private guiName(node: BlockNode, field: string): string {
    return String(node.fields[field] || '').trim().slice(0, GUI_LIMITS.maxName);
  }

  private triggerHat(
    op: string,
    match: (hat: BlockNode) => boolean,
    playerSlot: number,
    brickIdx: number,
    noPlayer = false,
    guiItem?: string,
    lastClickedTag?: string,
    lastEventData?: string
  ): void {
    const list = this.hatsByOp.get(op);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const h = list[i];
      if (match(h.hat)) {
        this.spawnThread(h.scriptId, h.scriptName, h.body, playerSlot, brickIdx, noPlayer, guiItem, lastClickedTag, lastEventData);
      }
    }
  }

  public tick(world: WorldState, dt: number, simCb?: SimCallbacks): void {
    // Cooldowns (decay even when no scripts are loaded to prevent unbounded map growth)
    for (const [k, v] of this.touchCooldowns) {
      if (v <= dt) this.touchCooldowns.delete(k);
      else this.touchCooldowns.set(k, v - dt);
    }
    if (this.scripts.length === 0) return;
    this.curGlobalOps = 0;
    this.remoteEventsThisTick = 0;
    this.broadcastsThisTick.clear();
    this.inTick = true;
    try {
      // Temp spawned bricks expiry (recycle slots via freeTempBrickSlots)
      for (let i = this.tempBricks.length - 1; i >= 0; i--) {
        this.tempBricks[i].life -= dt;
        if (this.tempBricks[i].life <= 0) {
          const idx = this.tempBricks[i].idx;
          if (idx >= 0 && idx < world.brickCount) {
            world.setBrickActive(idx, 0);
            if (!this.freeTempBrickSlots.includes(idx)) this.freeTempBrickSlots.push(idx);
          }
          this.tempBricks.splice(i, 1);
        }
      }

      // Periodic Every [N] Seconds hat blocks (pre-indexed, zero per-tick allocations)
      for (let i = 0; i < this.everyHats.length; i++) {
        const h = this.everyHats[i];
        const acc = h.acc + dt;
        if (acc >= h.period) {
          let nextAcc = acc - h.period;
          if (nextAcc >= h.period) nextAcc = nextAcc % h.period;
          h.acc = nextAcc;
          this.spawnThread(h.scriptId, h.scriptName, h.body, 0, -1, true);
        } else {
          h.acc = acc;
        }
      }

      // Advance active coroutine threads in deterministic FIFO order under per-thread (500) and global (4000) op/tick safety budgets
      let gen = this.resetGen;
      let resetsThisTick = 0;
      let initialCount = this.threads.length;
      for (let ti = 0; ti < initialCount && ti < this.threads.length; ti++) {
        if (this.curGlobalOps >= MAX_GLOBAL_OPS_PER_TICK) break;
        const th = this.threads[ti];
        if (th.stopped || th.frames.length === 0) continue;
        if (th.waitSec > 0) {
          th.waitSec = Math.max(0, th.waitSec - dt);
          continue;
        }
        this.curThreadOps = 0;
        let restarted = false;
        while (!th.stopped && th.waitSec <= 0 && th.frames.length > 0) {
          if (++this.curThreadOps > MAX_OPS_PER_THREAD_TICK) {
            this.throttledLoopCount++;
            this.log(`[Guard] "${th.scriptName}" hit ${MAX_OPS_PER_THREAD_TICK} ops/tick limit — yielding safely.`);
            break;
          }
          if (++this.curGlobalOps > MAX_GLOBAL_OPS_PER_TICK) {
            this.throttledLoopCount++;
            this.log(`[Guard] Global ${MAX_GLOBAL_OPS_PER_TICK} ops/tick limit reached — yielding remaining threads.`);
            break;
          }
          this.stmtStartThreadOps = this.curThreadOps;
          this.stmtStartGlobalOps = this.curGlobalOps;
          const top = th.frames[th.frames.length - 1];
          if (top.ip >= top.nodes.length) {
            // Handle loop continuation
            if (top.loopKind === 'repeat' && top.loopRemaining && top.loopRemaining > 1) {
              top.loopRemaining--;
              top.ip = 0;
              continue;
            }
            if (top.loopKind === 'while' && top.loopNode) {
              let cond = false;
              try {
                cond = this.evalBool(top.loopNode, 'cond', world, th);
              } catch (err) {
                if (err === YIELD_THREAD) {
                  this.throttledLoopCount++;
                  this.log(`[Guard] "${th.scriptName}" hit ${MAX_OPS_PER_THREAD_TICK} ops/tick limit — yielding safely.`);
                  break;
                }
                if (err === YIELD_GLOBAL) {
                  this.throttledLoopCount++;
                  this.log(`[Guard] Global ${MAX_GLOBAL_OPS_PER_TICK} ops/tick limit reached — yielding remaining threads.`);
                  break;
                }
                throw err;
              }
              if (cond) {
                top.ip = 0;
                continue;
              }
            }
            if (top.loopKind === 'players' && top.playerCursor !== undefined) {
              let nextP = top.playerCursor + 1;
              while (nextP < MAX_PLAYERS && !world.pConnected[nextP]) nextP++;
              if (nextP < MAX_PLAYERS) {
                top.playerCursor = nextP;
                th.playerSlot = nextP;
                th.noPlayer = false;
                top.ip = 0;
                continue;
              }
              th.noPlayer = top.savedNoPlayer ?? false;
              if (top.savedPlayerSlot !== undefined) th.playerSlot = top.savedPlayerSlot;
            }
            if (top.loopKind === 'team' && top.playerCursor !== undefined && top.teamFilter !== undefined) {
              let nextP = top.playerCursor + 1;
              while (nextP < MAX_PLAYERS && (!world.pConnected[nextP] || world.pTeam[nextP] !== top.teamFilter)) nextP++;
              if (nextP < MAX_PLAYERS) {
                top.playerCursor = nextP;
                th.playerSlot = nextP;
                th.noPlayer = false;
                top.ip = 0;
                continue;
              }
              th.noPlayer = top.savedNoPlayer ?? false;
              if (top.savedPlayerSlot !== undefined) th.playerSlot = top.savedPlayerSlot;
            }
            th.frames.pop();
            continue;
          }
          const savedIp = top.ip;
          const node = top.nodes[top.ip++];
          try {
            this.execStatement(node, world, th, simCb);
          } catch (err) {
            if (err === YIELD_THREAD || err === YIELD_GLOBAL) {
              if (this.resetGen === gen && th.frames[th.frames.length - 1] === top) {
                top.ip = savedIp;
              }
              this.throttledLoopCount++;
              if (err === YIELD_THREAD) {
                this.log(`[Guard] "${th.scriptName}" hit ${MAX_OPS_PER_THREAD_TICK} ops/tick limit — yielding safely.`);
              } else {
                this.log(`[Guard] Global ${MAX_GLOBAL_OPS_PER_TICK} ops/tick limit reached — yielding remaining threads.`);
              }
              break;
            }
            throw err;
          }
          if (this.resetGen !== gen) {
            th.stopped = true;
            gen = this.resetGen;
            restarted = true;
            break;
          }
        }
        if (restarted) {
          if (++resetsThisTick > 4) {
            this.log('[Guard] Map reset limit reached in a single tick — yielding remaining threads.');
            break;
          }
          initialCount = this.threads.length;
          ti = -1;
        }
      }

      // Compact finished threads in-place while preserving FIFO order and newly spawned threads
      let writeIdx = 0;
      for (let i = 0; i < this.threads.length; i++) {
        const th = this.threads[i];
        if (!th.stopped && th.frames.length > 0) {
          this.threads[writeIdx++] = th;
        }
      }
      this.threads.length = writeIdx;

      // One look broadcast per changed slot per tick (a looping script must not flood the network)
      if (this.charDirty !== 0) {
        const dirty = this.charDirty;
        this.charDirty = 0;
        for (let s = 0; s < MAX_PLAYERS; s++) if (dirty & (1 << s)) this.hooks.onCharLook?.(s);
      }
    } finally {
      this.inTick = false;
    }
  }

  private getTeamSpawnBricks(world: WorldState): number[] {
    const cached = this.teamSpawnCache.get(world);
    if (cached && cached.brickCount === world.brickCount && cached.roundId === world.roundId) {
      return cached.indices;
    }
    const indices: number[] = [];
    for (let i = 0; i < world.brickCount; i++) {
      if (world.bFlags[i] & BF_TEAM_SPAWN) {
        indices.push(i);
      }
    }
    this.teamSpawnCache.set(world, { brickCount: world.brickCount, roundId: world.roundId, indices });
    return indices;
  }

  private evalValue(node: BlockNode, fieldName: string, world: WorldState, th: ScriptThread, depth = 0): number | string | boolean {
    const plugged = node.inputs?.[fieldName];
    if (plugged) return this.evalReporter(plugged, world, th, depth);
    return node.fields[fieldName] ?? '';
  }

  private evalNum(node: BlockNode, fieldName: string, world: WorldState, th: ScriptThread, depth = 0): number {
    const v = this.evalValue(node, fieldName, world, th, depth);
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  private evalStr(node: BlockNode, fieldName: string, world: WorldState, th: ScriptThread, depth = 0): string {
    return String(this.evalValue(node, fieldName, world, th, depth));
  }

  private evalBool(node: BlockNode, fieldName: string, world: WorldState, th: ScriptThread, depth = 0): boolean {
    const v = this.evalValue(node, fieldName, world, th, depth);
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) && v !== 0;
    const s = String(v).toLowerCase();
    return s === 'true' || s === '1';
  }

  private evalReporter(node: BlockNode, world: WorldState, th: ScriptThread, depth = 0): number | string | boolean {
    if (depth >= MAX_EVAL_DEPTH) return '';
    if (++this.curThreadOps > MAX_OPS_PER_THREAD_TICK) {
      if (this.stmtStartThreadOps > 1) throw YIELD_THREAD;
      return '';
    }
    if (++this.curGlobalOps > MAX_GLOBAL_OPS_PER_TICK) {
      if (this.stmtStartGlobalOps > 1) throw YIELD_GLOBAL;
      return '';
    }
    const nextDepth = depth + 1;
    const hasPlayer = (!th.noPlayer || (this.mode === 'solo' && world.pConnected[0] !== 0)) && th.playerSlot >= 0;
    const s = Math.max(0, Math.min(MAX_PLAYERS - 1, th.playerSlot));
    switch (node.op) {
      case 's_player_name': return hasPlayer ? (world.pNames[s] || '') : '';
      case 's_player_hp': return hasPlayer ? Math.round(world.pHp[s]) : 0;
      case 's_player_score': return hasPlayer ? world.pCustomScore[s] : 0;
      case 's_player_alive': return hasPlayer ? !!world.pAlive[s] : false;
      case 's_player_coord': {
        if (!hasPlayer) return 0;
        const ax = String(node.fields.axis || 'Y').toUpperCase();
        if (ax === 'X') return round2(world.pPosX[s]);
        if (ax === 'Z') return round2(world.pPosZ[s]);
        return round2(world.pPosY[s]);
      }
      case 's_dist_to_tag': {
        if (!hasPlayer) return 9999;
        const tag = String(node.fields.tag || '').trim();
        const list = tag ? world.getBricksByTag(tag) : EMPTY_BRICK_LIST;
        if (list.length === 0) return 9999;
        let bestSq = Infinity;
        const px = world.pPosX[s], py = world.pPosY[s], pz = world.pPosZ[s];
        for (let i = 0; i < list.length; i++) {
          const bi = list[i];
          if (!world.bActive[bi]) continue;
          const dx = world.bPosX[bi] - px, dy = world.bPosY[bi] - py, dz = world.bPosZ[bi] - pz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestSq) bestSq = d2;
        }
        return bestSq < Infinity ? round2(Math.sqrt(bestSq)) : 9999;
      }
      case 's_player_speed':
        return hasPlayer ? round2(Math.hypot(world.pVelX[s], world.pVelZ[s])) : 0;
      case 's_player_grounded':
        return hasPlayer ? !!world.pGrounded[s] : false;
      case 's_player_team':
        return hasPlayer ? world.getTeamName(world.pTeam[s]) : '';
      case 't_get_score': {
        const tIdx = this.resolveTeamIdx(this.evalValue(node, 'team', world, th, nextDepth), world);
        return world.teamScores[tIdx] ?? 0;
      }
      case 't_player_count': {
        const tIdx = this.resolveTeamIdx(this.evalValue(node, 'team', world, th, nextDepth), world);
        let c = 0;
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (world.pConnected[i] && world.pTeam[i] === tIdx) c++;
        }
        return c;
      }
      case 's_player_tool': {
        if (!hasPlayer) return 'None';
        const tid = world.getEquippedToolId(s);
        if (tid === 0) return 'None';
        if (tid >= TOOL_CUSTOM_BASE) return world.getCustomToolDef(tid)?.name || 'Custom';
        return TOOL_NAMES[tid] || 'Tool';
      }
      case 's_player_near_tag': {
        if (!hasPlayer) return false;
        const tag = String(node.fields.tag || '').trim();
        const maxD = Math.max(0, this.evalNum(node, 'dist', world, th, nextDepth));
        const list = tag ? world.getBricksByTag(tag) : EMPTY_BRICK_LIST;
        const px = world.pPosX[s], py = world.pPosY[s], pz = world.pPosZ[s];
        const maxD2 = maxD * maxD;
        for (let i = 0; i < list.length; i++) {
          const bi = list[i];
          if (!world.bActive[bi]) continue;
          const dx = world.bPosX[bi] - px, dy = world.bPosY[bi] - py, dz = world.bPosZ[bi] - pz;
          if (dx * dx + dy * dy + dz * dz <= maxD2) return true;
        }
        return false;
      }
      case 's_brick_coord': {
        const tag = String(node.fields.tag || '').trim();
        const list = tag ? world.getBricksByTag(tag) : EMPTY_BRICK_LIST;
        if (list.length === 0) return 0;
        const bi = list[0];
        const ax = String(node.fields.axis || 'Y').toUpperCase();
        if (ax === 'X') return round2(world.bPosX[bi]);
        if (ax === 'Z') return round2(world.bPosZ[bi]);
        return round2(world.bPosY[bi]);
      }
      case 's_tag_count': {
        const tag = String(node.fields.tag || '').trim();
        const list = tag ? world.getBricksByTag(tag) : EMPTY_BRICK_LIST;
        let c = 0;
        for (let i = 0; i < list.length; i++) if (world.bActive[list[i]]) c++;
        return c;
      }
      case 's_player_count': {
        let c = 0;
        for (let i = 0; i < MAX_PLAYERS; i++) if (world.pConnected[i]) c++;
        return c;
      }
      case 's_sim_time':
        return round2(world.simTime);
      case 's_last_clicked_tag':
        return th.lastClickedTag !== undefined ? th.lastClickedTag : this.lastClickedTag;
      case 's_this_brick_idx':
        return th.brickIdx;
      case 's_last_event_data':
        return th.lastEventData !== undefined ? th.lastEventData : this.lastEventData;
      case 's_gui_item':
        return th.guiItem ?? '';
      case 'ds_load_pvar': {
        const def = coerceNumericText(this.evalValue(node, 'def', world, th, nextDepth));
        const key = String(node.fields.key || '').trim();
        if (this.mode === 'client' || !key || th.noPlayer || th.playerSlot < 0) return def;
        if (!this.hooks.onDataStoreLoad) {
          this.warnMissingDataStore('ds_load_pvar');
          return def;
        }
        return this.hooks.onDataStoreLoad(th.playerSlot, key) ?? def;
      }
      case 'ds_has_pvar': {
        const key = String(node.fields.key || '').trim();
        if (this.mode === 'client' || !key || th.noPlayer || th.playerSlot < 0) return false;
        if (!this.hooks.onDataStoreHas) {
          this.warnMissingDataStore('ds_has_pvar');
          return false;
        }
        return Boolean(this.hooks.onDataStoreHas(th.playerSlot, key));
      }
      case 'ds_load_global': {
        const def = coerceNumericText(this.evalValue(node, 'def', world, th, nextDepth));
        const key = String(node.fields.key || '').trim();
        if (this.mode === 'client' || !key) return def;
        if (!this.hooks.onGlobalDataLoad) {
          this.warnMissingDataStore('ds_load_global');
          return def;
        }
        return this.hooks.onGlobalDataLoad(key) ?? def;
      }
      case 'ds_lb_top_name': {
        if (this.mode === 'client') return '';
        const board = String(node.fields.board || '').trim();
        if (!this.hooks.onLeaderboardTopName) {
          this.warnMissingDataStore('ds_lb_top_name');
          return '';
        }
        return this.hooks.onLeaderboardTopName(board, this.evalNum(node, 'pos', world, th, nextDepth)) ?? '';
      }
      case 'ds_lb_top_score': {
        if (this.mode === 'client') return 0;
        const board = String(node.fields.board || '').trim();
        if (!this.hooks.onLeaderboardTopScore) {
          this.warnMissingDataStore('ds_lb_top_score');
          return 0;
        }
        const n = this.hooks.onLeaderboardTopScore(board, this.evalNum(node, 'pos', world, th, nextDepth)) ?? 0;
        return Number.isFinite(n) ? n : 0;
      }
      case 'ds_lb_rank': {
        if (this.mode === 'client' || th.noPlayer || th.playerSlot < 0) return 0;
        const board = String(node.fields.board || '').trim();
        if (!this.hooks.onLeaderboardRank) {
          this.warnMissingDataStore('ds_lb_rank');
          return 0;
        }
        const r = this.hooks.onLeaderboardRank(th.playerSlot, board) ?? 0;
        return Number.isFinite(r) ? r : 0;
      }
      case 'gp_owns_pass': {
        if (this.mode === 'client' || th.noPlayer || th.playerSlot < 0) return false;
        const passRef = String(this.evalValue(node, 'pass', world, th, nextDepth) ?? '').trim();
        if (!passRef) return false;
        return Boolean(this.hooks.onHasGamepass?.(th.playerSlot, passRef));
      }
      case 's_player_touching': {
        if (!hasPlayer) return false;
        const tag = String(node.fields.tag || '').trim();
        if (!tag) return false;
        const standing = world.pStandingBrick[s];
        return standing >= 0 && world.getBrickTag(standing) === tag;
      }
      case 's_alive_count': {
        let c = 0;
        for (let i = 0; i < MAX_PLAYERS; i++) if (world.pConnected[i] && world.pAlive[i]) c++;
        return c;
      }
      case 's_player_kos': return hasPlayer ? (world.pRoundKos[s] || 0) : 0;
      case 's_team_spawn_alive': {
        const teamIdx = this.resolveTeamIdx(this.evalValue(node, 'team', world, th, nextDepth), world);
        const spawns = this.getTeamSpawnBricks(world);
        for (let i = 0; i < spawns.length; i++) {
          const bi = spawns[i];
          if (world.bActive[bi] && (world.bFlags[bi] & BF_TEAM_SPAWN) && world.bParam[bi] === teamIdx) {
            return true;
          }
        }
        return false;
      }
      case 's_round_time': return Math.max(0, Math.ceil(world.roundTimer));
      case 's_brick_active': {
        const tag = String(node.fields.tag || '').trim();
        const list = tag ? world.getBricksByTag(tag) : EMPTY_BRICK_LIST;
        for (let i = 0; i < list.length; i++) {
          if (world.bActive[list[i]]) return true;
        }
        return false;
      }
      case 'var_get': {
        const k = String(node.fields.name || '');
        return this.globals.get(k) ?? 0;
      }
      case 'pvar_get': {
        if (th.noPlayer || th.playerSlot < 0) return 0;
        const k = String(node.fields.name || '');
        return this.playerVars[s]?.get(k) ?? 0;
      }
      case 'op_math': {
        const a = this.evalNum(node, 'a', world, th, nextDepth);
        const b = this.evalNum(node, 'b', world, th, nextDepth);
        const fn = String(node.fields.fn || '+');
        if (fn === '+') return finiteOrZero(a + b);
        if (fn === '-') return finiteOrZero(a - b);
        if (fn === '*') return finiteOrZero(a * b);
        if (fn === '/') return b !== 0 ? finiteOrZero(a / b) : 0;
        if (fn === 'mod') return b !== 0 ? finiteOrZero(a % b) : 0;
        return 0;
      }
      case 'op_random': {
        const mn = this.evalNum(node, 'min', world, th, nextDepth);
        const mx = this.evalNum(node, 'max', world, th, nextDepth);
        const loRaw = Math.min(mn, mx);
        const hiRaw = Math.max(mn, mx);
        const lo = Math.ceil(loRaw);
        const hi = Math.floor(hiRaw);
        if (lo > hi) return finiteOrZero(Math.round((loRaw + hiRaw) * 0.5));
        const span = hi - lo + 1;
        if (!Number.isFinite(span)) return finiteOrZero(lo);
        return finiteOrZero(Math.min(hi, lo + Math.floor(world.rand() * span)));
      }
      case 'op_cmp': {
        const a = this.evalNum(node, 'a', world, th, nextDepth);
        const b = this.evalNum(node, 'b', world, th, nextDepth);
        const fn = String(node.fields.fn || '=');
        if (fn === '=') return a === b;
        if (fn === '!=') return a !== b;
        if (fn === '<') return a < b;
        if (fn === '>') return a > b;
        if (fn === '<=') return a <= b;
        if (fn === '>=') return a >= b;
        return false;
      }
      case 'op_logic': {
        const a = this.evalBool(node, 'a', world, th, nextDepth);
        const b = this.evalBool(node, 'b', world, th, nextDepth);
        return node.fields.fn === 'or' ? (a || b) : (a && b);
      }
      case 'op_not': return !this.evalBool(node, 'a', world, th, nextDepth);
      case 'op_join': {
        const joined = this.evalStr(node, 'a', world, th, nextDepth) + this.evalStr(node, 'b', world, th, nextDepth);
        return joined.length > MAX_SCRIPT_STR_LEN ? joined.slice(0, MAX_SCRIPT_STR_LEN) : joined;
      }
      case 'op_round': {
        const a = this.evalNum(node, 'a', world, th, nextDepth);
        const fn = String(node.fields.fn || 'round');
        if (fn === 'floor') return Math.floor(a);
        if (fn === 'ceil') return Math.ceil(a);
        if (fn === 'abs') return Math.abs(a);
        return Math.round(a);
      }
      case 'op_clamp': {
        const v = this.evalNum(node, 'val', world, th, nextDepth);
        const lo = this.evalNum(node, 'min', world, th, nextDepth);
        const hi = this.evalNum(node, 'max', world, th, nextDepth);
        const minV = Math.min(lo, hi);
        const maxV = Math.max(lo, hi);
        return Math.max(minV, Math.min(maxV, v));
      }
      case 'op_trig': {
        const a = this.evalNum(node, 'a', world, th, nextDepth);
        const fn = String(node.fields.fn || 'sin');
        if (fn === 'cos') return round4(Math.cos((a * Math.PI) / 180));
        if (fn === 'sqrt') return a >= 0 ? Math.sqrt(a) : 0;
        if (fn === 'sign') return Math.sign(a);
        if (fn === 'pow2') return finiteOrZero(a * a);
        return round4(Math.sin((a * Math.PI) / 180));
      }
      case 'op_minmax': {
        const a = this.evalNum(node, 'a', world, th, nextDepth);
        const b = this.evalNum(node, 'b', world, th, nextDepth);
        return node.fields.fn === 'max' ? Math.max(a, b) : Math.min(a, b);
      }
      case 'op_lerp': {
        const a = this.evalNum(node, 'a', world, th, nextDepth);
        const b = this.evalNum(node, 'b', world, th, nextDepth);
        const t = this.evalNum(node, 't', world, th, nextDepth);
        return finiteOrZero(a + (b - a) * t);
      }
      case 'op_str_cmp': {
        const a = this.evalStr(node, 'a', world, th, nextDepth);
        const b = this.evalStr(node, 'b', world, th, nextDepth);
        const fn = String(node.fields.fn || 'equals');
        if (fn === 'contains') return a.includes(b);
        if (fn === 'starts with') return a.startsWith(b);
        return a === b;
      }
      case 'op_str_len':
        return this.evalStr(node, 'a', world, th, nextDepth).length;
      case 'op_random_float': {
        const mn = this.evalNum(node, 'min', world, th, nextDepth);
        const mx = this.evalNum(node, 'max', world, th, nextDepth);
        return finiteOrZero(round3(mn + world.rand() * (mx - mn)));
      }
      default: return 0;
    }
  }

  private isThisTarget(tag: string, brickIdx: number): boolean {
    const clean = tag.trim();
    return clean === '@this' || (!clean && brickIdx >= 0);
  }

  private forTagBricks(world: WorldState, th: ScriptThread, tag: string, fn: (idx: number) => void): void {
    const clean = tag.trim();
    if (clean === '@this' || (!clean && th.brickIdx >= 0)) {
      if (th.brickIdx >= 0 && th.brickIdx < world.brickCount) {
        fn(th.brickIdx);
      }
      return;
    }
    if (!clean) return;
    const list = world.getBricksByTag(clean);
    for (let k = 0; k < list.length; k++) {
      fn(list[k]);
    }
  }

  private execStatement(node: BlockNode, world: WorldState, th: ScriptThread, simCb?: SimCallbacks): void {
    // FilteringEnabled sandbox: client scripts can NEVER run authoritative server-only opcodes
    if (this.mode === 'client' && SERVER_ONLY_OPS.has(node.op)) {
      this.log(`[Sandbox] Blocked server-only op '${node.op}' in client script '${th.scriptName}'`);
      return;
    }
    // Guard all player-targeted statements when thread has no player context (avoid mutating Player 0)
    if ((th.noPlayer || th.playerSlot < 0) && (node.op.startsWith('p_') || node.op.startsWith('pvar_'))) {
      return;
    }
    const s = Math.max(0, Math.min(MAX_PLAYERS - 1, th.playerSlot));

    switch (node.op) {
      case 'ctrl_wait':
        th.waitSec = Math.max(0.03, this.evalNum(node, 'sec', world, th));
        return;
      case 'ctrl_repeat': {
        const times = Math.min(200, Math.max(0, Math.floor(this.evalNum(node, 'times', world, th))));
        if (times > 0 && node.body && node.body.length > 0) {
          th.frames.push({ nodes: node.body, ip: 0, loopKind: 'repeat', loopRemaining: times });
        }
        return;
      }
      case 'ctrl_while': {
        if (node.body && node.body.length > 0 && this.evalBool(node, 'cond', world, th)) {
          th.frames.push({ nodes: node.body, ip: 0, loopKind: 'while', loopNode: node });
        }
        return;
      }
      case 'ctrl_if': {
        if (node.body && node.body.length > 0 && this.evalBool(node, 'cond', world, th)) {
          th.frames.push({ nodes: node.body, ip: 0 });
        }
        return;
      }
      case 'ctrl_if_else': {
        const branch = this.evalBool(node, 'cond', world, th) ? node.body : node.elseBody;
        if (branch && branch.length > 0) th.frames.push({ nodes: branch, ip: 0 });
        return;
      }
      case 'ctrl_for_players': {
        if (!node.body || node.body.length === 0) return;
        let first = 0;
        while (first < MAX_PLAYERS && !world.pConnected[first]) first++;
        if (first < MAX_PLAYERS) {
          const savedNoPlayer = th.noPlayer;
          const savedPlayerSlot = th.playerSlot;
          th.playerSlot = first;
          th.noPlayer = false;
          th.frames.push({ nodes: node.body, ip: 0, loopKind: 'players', playerCursor: first, savedNoPlayer, savedPlayerSlot });
        }
        return;
      }
      case 'ctrl_for_team': {
        if (!node.body || node.body.length === 0) return;
        const tIdx = this.resolveTeamIdx(this.evalValue(node, 'team', world, th), world);
        let first = 0;
        while (first < MAX_PLAYERS && (!world.pConnected[first] || world.pTeam[first] !== tIdx)) first++;
        if (first < MAX_PLAYERS) {
          const savedNoPlayer = th.noPlayer;
          const savedPlayerSlot = th.playerSlot;
          th.playerSlot = first;
          th.noPlayer = false;
          th.frames.push({ nodes: node.body, ip: 0, loopKind: 'team', playerCursor: first, teamFilter: tIdx, savedNoPlayer, savedPlayerSlot });
        }
        return;
      }
      case 'ctrl_broadcast': {
        const bCount = this.broadcastsThisTick.get(th.scriptId) || 0;
        if (bCount >= MAX_BROADCASTS_PER_SCRIPT_TICK) return;
        this.broadcastsThisTick.set(th.scriptId, bCount + 1);
        this.triggerBroadcast(String(node.fields.msg || ''), th.playerSlot, th.noPlayer, th.guiItem, th.lastClickedTag, th.lastEventData);
        return;
      }
      case 'ctrl_break': {
        for (let fi = th.frames.length - 1; fi >= 0; fi--) {
          const frame = th.frames[fi];
          if (frame.loopKind) {
            if (frame.loopKind === 'players' || frame.loopKind === 'team') {
              th.noPlayer = frame.savedNoPlayer ?? false;
              if (frame.savedPlayerSlot !== undefined) th.playerSlot = frame.savedPlayerSlot;
            }
            th.frames.length = fi;
            return;
          }
        }
        return;
      }
      case 'ctrl_continue': {
        for (let fi = th.frames.length - 1; fi >= 0; fi--) {
          const frame = th.frames[fi];
          if (frame.loopKind) {
            th.frames.length = fi + 1;
            frame.ip = frame.nodes.length;
            return;
          }
        }
        return;
      }
      case 'ctrl_stop':
        th.stopped = true;
        return;

      // World & Bricks
      case 'w_move_bricks': {
        const tag = String(node.fields.tag || '').trim();
        const dx = clampCoord(this.evalNum(node, 'dx', world, th));
        const dy = clampCoord(this.evalNum(node, 'dy', world, th));
        const dz = clampCoord(this.evalNum(node, 'dz', world, th));
        const isThis = this.isThisTarget(tag, th.brickIdx);
        if (isThis) {
          const i = th.brickIdx;
          if (i >= 0 && i < world.brickCount) {
            world.bPosX[i] = clampCoord(world.bPosX[i] + dx);
            world.bPosY[i] = clampCoord(world.bPosY[i] + dy);
            world.bPosZ[i] = clampCoord(world.bPosZ[i] + dz);
            world.markBrickChanged(i);
            world.updateBrickInGrid(i);
            world.physicsBackend?.setBrickTransform?.(i, world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
            world.markRenderStaticDirty();
          }
          return;
        }
        if (!tag) return;
        const list = world.getBricksByTag(tag);
        if (list.length === 0) return;
        const useTagOp = !!this.hooks.onTagOp;
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          world.bPosX[i] = clampCoord(world.bPosX[i] + dx);
          world.bPosY[i] = clampCoord(world.bPosY[i] + dy);
          world.bPosZ[i] = clampCoord(world.bPosZ[i] + dz);
          if (!useTagOp) world.markBrickChanged(i);
          world.updateBrickInGrid(i);
          world.physicsBackend?.setBrickTransform?.(i, world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
        }
        world.markRenderStaticDirty();
        if (useTagOp) this.hooks.onTagOp!(TAG_OP_MOVE, tag, dx, dy, dz);
        this.hooks.onBrickMove?.(tag, dx, dy, dz);
        return;
      }
      case 'w_set_pos': {
        const tag = String(node.fields.tag || '').trim();
        const x = clampCoord(this.evalNum(node, 'x', world, th));
        const y = clampCoord(this.evalNum(node, 'y', world, th));
        const z = clampCoord(this.evalNum(node, 'z', world, th));
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let count = 0;
        this.forTagBricks(world, th, tag, (i) => {
          world.bPosX[i] = x; world.bPosY[i] = y; world.bPosZ[i] = z;
          if (!useTagOp) world.markBrickChanged(i);
          world.updateBrickInGrid(i);
          world.physicsBackend?.setBrickTransform?.(i, x, y, z);
          count++;
        });
        if (count > 0) world.markRenderStaticDirty();
        if (useTagOp && count > 0) this.hooks.onTagOp!(TAG_OP_POS, tag, x, y, z);
        return;
      }
      case 'w_set_material': {
        const tag = String(node.fields.tag || '').trim();
        const m = MAT_MAP[String(node.fields.mat || 'Studded')] ?? MAT_STUDDED;
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          if (world.bMat[i] !== m) {
            changed = true;
            world.bMat[i] = m;
            if (!useTagOp) world.markBrickChanged(i);
          }
        });
        if (changed) world.markRenderStaticDirty();
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_MAT, tag, m, 0, 0);
        return;
      }
      case 'w_scale_bricks': {
        const tag = String(node.fields.tag || '').trim();
        const sx = Math.max(0.2, Math.min(256, this.evalNum(node, 'sx', world, th)));
        const sy = Math.max(0.2, Math.min(256, this.evalNum(node, 'sy', world, th)));
        const sz = Math.max(0.2, Math.min(256, this.evalNum(node, 'sz', world, th)));
        const hx = sx * 0.5;
        const hy = sy * 0.5;
        const hz = sz * 0.5;
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let count = 0;
        this.forTagBricks(world, th, tag, (i) => {
          if (world.bHalfX[i] === hx && world.bHalfY[i] === hy && world.bHalfZ[i] === hz) return;
          count++;
          world.bHalfX[i] = hx;
          world.bHalfY[i] = hy;
          world.bHalfZ[i] = hz;
          if (!useTagOp) world.markBrickChanged(i);
          world.updateBrickInGrid(i);
          world.physicsBackend?.updateBrickSize?.(world, i);
          world.physicsBackend?.setBrickTransform?.(i, world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
        });
        if (count > 0) {
          if (!world.physicsBackend?.isReady() || !world.physicsBackend.updateBrickSize || count > 64) {
            world.physicsDirty = true;
          }
          world.markRenderStaticDirty();
        }
        if (useTagOp && count > 0) this.hooks.onTagOp!(TAG_OP_SCALE, tag, sx, sy, sz);
        return;
      }
      case 'w_rotate_bricks': {
        const tag = String(node.fields.tag || '').trim();
        const turns = ((Math.round(this.evalNum(node, 'turns', world, th)) % 4) + 4) & 3;
        if (turns === 0) return;
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          changed = true;
          world.setBrickRotation(i, ((world.bRotY[i] || 0) + turns) & 3);
          if (!useTagOp) world.markBrickChanged(i);
        });
        if (changed) {
          world.markRenderStaticDirty();
        }
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_ROTATE, tag, turns, 0, 0);
        return;
      }
      case 'w_set_color': {
        const tag = String(node.fields.tag || '').trim();
        const rgb = getBrickRGB(Number(node.fields.colorIdx) || 0);
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          if (Math.abs(world.bColR[i] - rgb[0]) > 1e-3 || Math.abs(world.bColG[i] - rgb[1]) > 1e-3 || Math.abs(world.bColB[i] - rgb[2]) > 1e-3) {
            changed = true;
            world.bColR[i] = rgb[0]; world.bColG[i] = rgb[1]; world.bColB[i] = rgb[2];
            if (!useTagOp) world.markBrickChanged(i);
          }
        });
        if (changed) world.markRenderStaticDirty();
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_COLOR, tag, rgb[0], rgb[1], rgb[2]);
        return;
      }
      case 'w_set_alpha': {
        const tag = String(node.fields.tag || '').trim();
        const a = Math.max(0.05, Math.min(1, 1 - this.evalNum(node, 'alpha', world, th)));
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          if (Math.abs(world.bAlpha[i] - a) > 1e-3) {
            changed = true;
            world.bAlpha[i] = a;
            if (!useTagOp) world.markBrickChanged(i);
          }
        });
        if (changed) world.markRenderStaticDirty();
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_ALPHA, tag, a, 0, 0);
        return;
      }
      case 'w_set_active': {
        const tag = String(node.fields.tag || '').trim();
        const on = String(node.fields.val) === 'True' ? 1 : 0;
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          if (world.bActive[i] !== on) {
            changed = true;
            world.setBrickActive(i, on, useTagOp);
          }
        });
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_ACTIVE, tag, on, 0, 0);
        return;
      }
      case 'w_set_solid': {
        const tag = String(node.fields.tag || '').trim();
        const on = String(node.fields.val) === 'True';
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          const was = (world.bFlags[i] & BF_SOLID) !== 0;
          if (was !== on) {
            changed = true;
            if (on) world.bFlags[i] |= BF_SOLID;
            else world.bFlags[i] &= ~BF_SOLID;
            if (!useTagOp) world.markBrickChanged(i);
            world.updateBrickInGrid(i);
            world.physicsBackend?.setBrickSolid?.(i, on);
          }
        });
        if (changed) world.markRenderStaticDirty();
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_SOLID, tag, on ? 1 : 0, 0, 0);
        return;
      }
      case 'w_set_anchored': {
        const tag = String(node.fields.tag || '').trim();
        const anchored = String(node.fields.val) === 'True';
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          const wasAnchored = (world.bFlags[i] & BF_DYNAMIC) === 0;
          if (wasAnchored !== anchored) {
            changed = true;
            world.setBrickAnchored(i, anchored, useTagOp);
          }
        });
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_ANCHORED, tag, anchored ? 1 : 0, 0, 0);
        return;
      }
      case 'w_apply_impulse': {
        const ix = this.evalNum(node, 'ix', world, th);
        const iy = this.evalNum(node, 'iy', world, th);
        const iz = this.evalNum(node, 'iz', world, th);
        this.forTagBricks(world, th, String(node.fields.tag || ''), (i) => {
          world.physicsBackend?.applyImpulse(i, ix, iy, iz);
        });
        return;
      }
      case 'w_break_joints': {
        this.forTagBricks(world, th, String(node.fields.tag || ''), (i) => {
          world.breakJointsForBrick(i);
        });
        return;
      }
      case 'w_set_kill': {
        const tag = String(node.fields.tag || '').trim();
        const on = String(node.fields.val) === 'True';
        const useTagOp = !!this.hooks.onTagOp && tag.length > 0 && tag !== '@this';
        let changed = false;
        this.forTagBricks(world, th, tag, (i) => {
          const was = (world.bFlags[i] & BF_KILL) !== 0;
          if (was !== on) {
            changed = true;
            if (on) world.bFlags[i] |= BF_KILL;
            else world.bFlags[i] &= ~BF_KILL;
            if (!useTagOp) world.markBrickChanged(i);
          }
        });
        if (changed) world.markRenderStaticDirty();
        if (useTagOp && changed) this.hooks.onTagOp!(TAG_OP_KILL, tag, on ? 1 : 0, 0, 0);
        return;
      }
      case 'w_spawn_brick': {
        const x = clampCoord(this.evalNum(node, 'x', world, th));
        const y = clampCoord(this.evalNum(node, 'y', world, th));
        const z = clampCoord(this.evalNum(node, 'z', world, th));
        const rgb = getBrickRGB(Number(node.fields.colorIdx) || 0);
        const life = Math.min(120, Math.max(0.5, Number(node.fields.life) || 5));
        const MAX_TEMP_BRICKS = 256;
        let idx = -1;
        if (this.tempBricks.length >= MAX_TEMP_BRICKS) {
          const oldest = this.tempBricks.shift()!;
          if (oldest.idx >= 0 && oldest.idx < world.brickCount) {
            idx = oldest.idx;
          }
        }
        while (idx < 0 && this.freeTempBrickSlots.length > 0) {
          const candidate = this.freeTempBrickSlots.pop()!;
          if (candidate >= 0 && candidate < world.brickCount) {
            idx = candidate;
            break;
          }
        }
        if (idx >= 0) {
          world.bPosX[idx] = x; world.bPosY[idx] = y; world.bPosZ[idx] = z;
          world.bInitX[idx] = x; world.bInitY[idx] = y; world.bInitZ[idx] = z;
          world.bHalfX[idx] = 2; world.bHalfY[idx] = 1; world.bHalfZ[idx] = 2;
          world.bVelX[idx] = 0; world.bVelY[idx] = 0; world.bVelZ[idx] = 0;
          world.bColR[idx] = rgb[0]; world.bColG[idx] = rgb[1]; world.bColB[idx] = rgb[2];
          world.bAlpha[idx] = 1.0;
          world.bMat[idx] = MAT_STUDDED;
          world.bShape[idx] = 0;
          world.bAwake[idx] = 0;
          world.bParam[idx] = 0;
          world.bTimer[idx] = 0;
          world.bClickDist[idx] = 32;
          world.bFlags[idx] = BF_SOLID;
          world.bRotY[idx] = 0;
          const qo = idx * 4;
          world.bQuat[qo] = 0; world.bQuat[qo + 1] = 0; world.bQuat[qo + 2] = 0; world.bQuat[qo + 3] = 1;
          world.setBrickTag(idx, '');
          world.setBrickPrompt(idx, '');
          world.setBrickAnchored(idx, true);
          world.syncBrickBehaviorLists(idx);
          world.setBrickActive(idx, 1);
          world.updateBrickInGrid(idx);
          world.markBrickChanged(idx);
          world.markRenderStaticDirty();
          if (world.physicsBackend?.isReady() && !world.physicsDirty && world.physicsBackend.updateBrickTransform) {
            world.physicsBackend.updateBrickTransform(world, idx);
            world.physicsBackend.updateBrickSize?.(world, idx);
          } else {
            world.physicsDirty = true;
          }
          this.tempBricks.push({ idx, life });
        } else {
          idx = world.addBrick(x, y, z, 4, 2, 4, rgb[0], rgb[1], rgb[2], MAT_STUDDED, BF_SOLID);
          if (idx >= 0) {
            world.updateBrickInGrid(idx);
            world.markBrickChanged(idx);
            world.markRenderStaticDirty();
            this.tempBricks.push({ idx, life });
          }
        }
        return;
      }
      case 'w_explosion': {
        const x = this.evalNum(node, 'x', world, th);
        const y = this.evalNum(node, 'y', world, th);
        const z = this.evalNum(node, 'z', world, th);
        const r = Math.min(24, Math.max(2, Number(node.fields.r) || 8));
        world.triggerExplosion(x, y, z, r, -1, simCb);
        return;
      }
      case 'w_atmosphere': {
        const preset = String(node.fields.preset || 'day').trim().toLowerCase();
        world.atmospherePreset = preset === 'auto' ? '' : preset;
        this.hooks.onEnvChange?.('atmosphere', preset);
        return;
      }
      case 'w_set_prompt': {
        const tag = String(node.fields.tag || '').trim();
        const label = this.evalStr(node, 'label', world, th);
        this.forTagBricks(world, th, tag, (i) => {
          world.setBrickPrompt(i, label);
        });
        if (tag && tag !== '@this') this.hooks.onPromptSync?.(tag, label);
        return;
      }
      case 'w_gravity':
        world.gravity = Math.max(5, Math.min(180, this.evalNum(node, 'g', world, th)));
        this.hooks.onEnvChange?.('gravity', world.gravity);
        return;
      case 'w_fluid_level': {
        const fluidY = this.evalNum(node, 'y', world, th);
        world.hazardFluidActive = true;
        world.acidLevel = fluidY;
        this.hooks.onEnvChange?.('fluidLevel', world.acidLevel);
        return;
      }
      case 'w_disaster':
        world.disasterType = DISASTER_MAP[String(node.fields.kind || 'None')] ?? DISASTER_NONE;
        if (world.disasterType === DISASTER_NONE && world.disasterType2 === DISASTER_NONE) {
          world.acidLevel = -18.0;
        } else if (world.disasterPhase === DISASTER_PHASE_ACTIVE && world.isActiveDisaster(DISASTER_ACID) && world.acidLevel < -3.0) {
          world.acidLevel = -3.0;
        }
        return;
      case 'w_disaster_config': {
        world.disasterModeEnabled = true;
        if (node.fields.disaster2 !== undefined) {
          const d2Key = String(node.fields.disaster2);
          if (d2Key in DISASTER_MAP) world.disasterType2 = DISASTER_MAP[d2Key];
        }
        if (node.fields.event !== undefined) {
          const rawEv = String(node.fields.event).trim();
          if (rawEv in DISASTER_EVENT_MAP) {
            world.disasterEvent = DISASTER_EVENT_MAP[rawEv];
          } else if (rawEv !== '' && Number.isFinite(Number(rawEv))) {
            world.disasterEvent = Math.max(0, Math.min(5, Math.floor(Number(rawEv))));
          }
        }
        if (node.fields.phase !== undefined) {
          const rawPh = String(node.fields.phase).trim();
          let phaseSet = false;
          if (rawPh in DISASTER_PHASE_MAP) {
            world.disasterPhase = DISASTER_PHASE_MAP[rawPh];
            phaseSet = true;
          } else if (rawPh !== '' && Number.isFinite(Number(rawPh))) {
            world.disasterPhase = Math.max(0, Math.min(3, Math.floor(Number(rawPh))));
            phaseSet = true;
          }
          if (phaseSet) {
            if (world.disasterPhase === DISASTER_PHASE_INTERMISSION) {
              world.roundPhase = 'intermission';
              world.disasterGraceTimer = 0;
            } else if (world.disasterPhase === DISASTER_PHASE_GRACE) {
              world.roundPhase = 'active';
              world.disasterGraceTimer = 6.0;
            } else if (world.disasterPhase === DISASTER_PHASE_ACTIVE) {
              world.roundPhase = 'active';
              world.disasterGraceTimer = 0;
            } else if (world.disasterPhase === DISASTER_PHASE_RECAP) {
              world.roundPhase = 'ended';
              world.disasterGraceTimer = 0;
            }
          }
        }
        if (node.inputs?.mapId !== undefined || (node.fields.mapId !== undefined && String(node.fields.mapId).trim() !== '')) {
          const rawMap = this.evalNum(node, 'mapId', world, th);
          world.disasterMapId = Math.max(0, Math.min(4, Math.floor(rawMap)));
        }
        if (node.fields.fallDamage !== undefined) {
          const fd = String(node.fields.fallDamage);
          if (fd === 'True' || fd === 'False') world.fallDamageEnabled = fd === 'True';
        }
        if (node.fields.debrisDamage !== undefined) {
          const dd = String(node.fields.debrisDamage);
          if (dd === 'True' || dd === 'False') world.debrisDamageEnabled = dd === 'True';
        }
        world.applyDisasterEventModifiers();
        if (world.disasterPhase === DISASTER_PHASE_INTERMISSION || (world.disasterType === DISASTER_NONE && world.disasterType2 === DISASTER_NONE)) {
          world.acidLevel = -18.0;
        } else if (world.disasterPhase === DISASTER_PHASE_ACTIVE && world.isActiveDisaster(DISASTER_ACID) && world.acidLevel < -3.0) {
          world.acidLevel = -3.0;
        }
        return;
      }
      case 'w_combat_rules': {
        if (node.fields.pvp !== undefined) {
          world.pvpDisabled = String(node.fields.pvp) === 'False';
        }
        if (node.fields.friendlyFire !== undefined) {
          world.teamDamageDisabled = String(node.fields.friendlyFire) === 'False';
        }
        return;
      }
      case 'w_reset_map':
        this.hooks.onResetMap?.();
        return;

      // Player & Combat
      case 'p_tp_pos': {
        const tx = clampCoord(this.evalNum(node, 'x', world, th));
        const ty = clampCoord(this.evalNum(node, 'y', world, th));
        const tz = clampCoord(this.evalNum(node, 'z', world, th));
        if (world.pSeatedBrick[s] >= 0) {
          world.pSeatedBrick[s] = -1;
          world.pSeatCooldown[s] = 0.5;
        }
        world.pPosX[s] = tx;
        world.pPosY[s] = ty;
        world.pPosZ[s] = tz;
        world.pVelX[s] = 0; world.pVelY[s] = 0; world.pVelZ[s] = 0;
        return;
      }
      case 'p_tp_tag': {
        const tag = String(node.fields.tag || '').trim();
        const list = tag ? world.getBricksByTag(tag) : EMPTY_BRICK_LIST;
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          if (world.bActive[i]) {
            if (world.pSeatedBrick[s] >= 0) {
              world.pSeatedBrick[s] = -1;
              world.pSeatCooldown[s] = 0.5;
            }
            world.pPosX[s] = world.bPosX[i];
            world.pPosY[s] = world.bPosY[i] + world.bHalfY[i] + 0.6;
            world.pPosZ[s] = world.bPosZ[i];
            world.pVelX[s] = 0; world.pVelY[s] = 0; world.pVelZ[s] = 0;
            break;
          }
        }
        return;
      }
      case 'p_launch': {
        const vx = clampVel(this.evalNum(node, 'vx', world, th));
        const vy = clampVel(this.evalNum(node, 'vy', world, th));
        const vz = clampVel(this.evalNum(node, 'vz', world, th));
        world.pVelX[s] = vx;
        world.pVelY[s] = vy;
        world.pVelZ[s] = vz;
        world.pGrounded[s] = 0;
        return;
      }
      case 'p_damage': {
        const amt = Math.max(0, this.evalNum(node, 'amt', world, th));
        world.pHp[s] = Math.max(0, world.pHp[s] - amt);
        world.pHitFlash[s] = 0.25;
        if (world.pHp[s] <= 0 && world.pAlive[s]) {
          world.pSeatedBrick[s] = -1;
          world.pAlive[s] = 0;
          world.pRespawn[s] = 3.0;
          simCb?.onSfx?.(SFX_OOF, world.pPosX[s], world.pPosY[s], world.pPosZ[s]);
          this.triggerPlayerDied(s);
        }
        return;
      }
      case 'p_heal': {
        const amt = Math.max(0, this.evalNum(node, 'amt', world, th));
        if (!world.pAlive[s]) return;
        world.pHp[s] = Math.min(world.pMaxHp[s], world.pHp[s] + amt);
        return;
      }
      case 'p_max_hp':
        world.pMaxHp[s] = Math.max(10, Math.min(500, this.evalNum(node, 'hp', world, th)));
        world.pHp[s] = Math.min(world.pHp[s], world.pMaxHp[s]);
        return;
      case 'p_speed':
        world.pWalkSpeed[s] = Math.max(4, Math.min(60, this.evalNum(node, 'spd', world, th)));
        return;
      case 'p_jump':
        world.pJumpPower[s] = Math.max(8, Math.min(80, this.evalNum(node, 'jmp', world, th)));
        return;
      case 'p_give_tool': {
        const tid = TOOL_MAP[String(node.fields.tool || 'Sword')] || TOOL_SWORD;
        if (!world.customTools) world.customTools = [];
        if (!world.customTools.includes(tid) && world.customTools.length < 6) world.customTools.push(tid);
        const slotIdx = world.customTools.indexOf(tid);
        if (slotIdx >= 0) world.pToolSlot[s] = slotIdx + 1;
        return;
      }
      case 'p_give_custom_tool': {
        const want = this.evalStr(node, 'name', world, th).trim().toLowerCase();
        if (!want || world.customToolDefs.length === 0) return;
        const cIdx = world.customToolDefs.findIndex((d) => d.name.toLowerCase() === want || d.id.toLowerCase() === want);
        if (cIdx < 0) return;
        const tid = TOOL_CUSTOM_BASE + cIdx;
        if (!world.customTools) world.customTools = [];
        if (!world.customTools.includes(tid) && world.customTools.length < 6) world.customTools.push(tid);
        const slotIdx = world.customTools.indexOf(tid);
        if (slotIdx >= 0) world.pToolSlot[s] = slotIdx + 1;
        return;
      }
      case 'p_clear_tools':
        world.pToolSlot[s] = 0;
        return;
      case 'p_set_team':
        world.pTeam[s] = this.resolveTeamIdx(this.evalValue(node, 'team', world, th), world);
        return;
      case 't_add_score': {
        const tIdx = this.resolveTeamIdx(this.evalValue(node, 'team', world, th), world);
        const by = Math.round(this.evalNum(node, 'by', world, th));
        world.teamScores[tIdx] = (world.teamScores[tIdx] || 0) + by;
        return;
      }
      case 't_set_score': {
        const tIdx = this.resolveTeamIdx(this.evalValue(node, 'team', world, th), world);
        const val = Math.round(this.evalNum(node, 'val', world, th));
        world.teamScores[tIdx] = val;
        return;
      }
      case 'p_add_score':
        world.pCustomScore[s] += Math.round(this.evalNum(node, 'amt', world, th));
        return;
      case 'p_award_tix': {
        const raw = node.fields.amt;
        const parsed = raw === undefined || raw === '' ? 5 : Number(raw);
        const amt = Number.isFinite(parsed) ? Math.min(10, Math.round(parsed)) : 5;
        if (amt <= 0) return;
        if (this.tixAwardedThisRound + amt <= 25) {
          this.tixAwardedThisRound += amt;
          this.hooks.onAwardTix(s, amt);
        }
        return;
      }
      case 'p_respawn':
        world.spawnPlayerAtMapSpawn(s);
        return;
      case 'p_eliminate':
        world.pSeatedBrick[s] = -1;
        world.pAlive[s] = 0;
        world.pEliminated[s] = 1;
        return;
      case 'p_portal_place': {
        const placeId = this.evalStr(node, 'place', world, th).trim();
        if (placeId && !th.noPlayer && th.playerSlot >= 0) {
          this.hooks.onPortalPlace?.(th.playerSlot, placeId);
        }
        return;
      }
      case 'p_award_badge': {
        const badgeId = this.evalStr(node, 'badge', world, th).trim();
        if (badgeId && !th.noPlayer && th.playerSlot >= 0) {
          this.hooks.onAwardBadge?.(th.playerSlot, badgeId);
        }
        return;
      }

      // Character look (runtime only, replicated by the host via onCharLook)
      case 'p_play_anim': case 'p_stop_anim': case 'p_body_color': case 'p_body_scale':
      case 'p_add_accessory': case 'p_clear_accessories': case 'p_avatar_item': case 'p_reset_character': {
        if (th.noPlayer || th.playerSlot < 0) return;
        if (node.op === 'p_reset_character') {
          world.setPlayerLook(s, null);
        } else {
          const cur = world.pLook[s];
          const l: CharLook = cur ? { ...cur, colors: cur.colors.slice(), acc: cur.acc.slice() } : defaultLook();
          this.applyCharOp(node, l, world, th);
          world.setPlayerLook(s, l);
        }
        this.charDirty |= 1 << s;
        return;
      }

      // Variables
      case 'var_set': {
        const k = String(node.fields.name || 'x').slice(0, 64);
        if (!this.globals.has(k) && this.globals.size >= MAX_GLOBAL_VARS) return;
        const v = this.evalValue(node, 'val', world, th);
        const stored = clampScriptValue(v);
        this.globals.set(k, stored);
        this.hooks.onGlobalVarChange?.(k, stored);
        return;
      }
      case 'var_change': {
        const k = String(node.fields.name || 'x').slice(0, 64);
        if (!this.globals.has(k) && this.globals.size >= MAX_GLOBAL_VARS) return;
        const cur = Number(this.globals.get(k) ?? 0) || 0;
        const next = finiteOrZero(cur + this.evalNum(node, 'by', world, th));
        this.globals.set(k, next);
        this.hooks.onGlobalVarChange?.(k, next);
        return;
      }
      case 'pvar_set': {
        const k = String(node.fields.name || 'x').slice(0, 64);
        const map = this.playerVars[s];
        if (!map) return;
        if (!map.has(k) && map.size >= MAX_PLAYER_VARS) return;
        const v = this.evalValue(node, 'val', world, th);
        map.set(k, clampScriptValue(v));
        return;
      }

      // DataStore & leaderboards (server-only; playerSlot is the raw thread slot, -1 = no player)
      case 'ds_save_pvar': {
        if (th.noPlayer || th.playerSlot < 0) return;
        const key = String(node.fields.key || '').trim();
        if (!key) return;
        if (!this.hooks.onDataStoreSave) {
          this.warnMissingDataStore('ds_save_pvar');
          return;
        }
        this.hooks.onDataStoreSave(th.playerSlot, key, coerceNumericText(this.evalValue(node, 'val', world, th)));
        return;
      }
      case 'ds_add_pvar': {
        if (th.noPlayer || th.playerSlot < 0) return;
        const key = String(node.fields.key || '').trim();
        const by = Number(this.evalValue(node, 'by', world, th));
        if (!key || !Number.isFinite(by)) return;
        if (!this.hooks.onDataStoreSave) {
          this.warnMissingDataStore('ds_add_pvar');
          return;
        }
        const cur = this.hooks.onDataStoreLoad?.(th.playerSlot, key);
        const base = typeof cur === 'boolean' || cur === undefined ? NaN : Number(cur);
        this.hooks.onDataStoreSave(th.playerSlot, key, finiteOrZero((Number.isFinite(base) ? base : 0) + by));
        return;
      }
      case 'ds_delete_pvar': {
        if (th.noPlayer || th.playerSlot < 0) return;
        const key = String(node.fields.key || '').trim();
        if (!key) return;
        if (!this.hooks.onDataStoreDelete) {
          this.warnMissingDataStore('ds_delete_pvar');
          return;
        }
        this.hooks.onDataStoreDelete(th.playerSlot, key);
        return;
      }
      case 'ds_save_global': {
        const key = String(node.fields.key || '').trim();
        if (!key) return;
        if (!this.hooks.onGlobalDataSave) {
          this.warnMissingDataStore('ds_save_global');
          return;
        }
        this.hooks.onGlobalDataSave(key, coerceNumericText(this.evalValue(node, 'val', world, th)));
        return;
      }
      case 'ds_lb_set': {
        if (th.noPlayer || th.playerSlot < 0) return;
        const board = String(node.fields.board || '').trim();
        const score = Number(this.evalValue(node, 'score', world, th));
        if (!board || !Number.isFinite(score)) return;
        if (!this.hooks.onLeaderboardSet) {
          this.warnMissingDataStore('ds_lb_set');
          return;
        }
        this.hooks.onLeaderboardSet(th.playerSlot, board, score);
        return;
      }

      // UI, Audio & Rounds
      case 'ui_banner':
        this.hooks.onAnnouncement(this.evalStr(node, 'text', world, th));
        return;
      case 'ui_chat':
        this.hooks.onSystemChat(this.evalStr(node, 'text', world, th));
        return;
      case 'ui_sound': {
        const sid = SOUND_MAP[String(node.fields.sound || 'Chime')] || SFX_CHIME;
        simCb?.onSfx?.(sid, world.pPosX[s], world.pPosY[s], world.pPosZ[s]);
        return;
      }
      case 'ui_sound_at_tag': {
        const sid = SOUND_MAP[String(node.fields.sound || 'Chime')] || SFX_CHIME;
        const list = world.getBricksByTag(String(node.fields.tag || '').trim());
        if (list.length > 0) {
          let sx = 0, sy = 0, sz = 0;
          for (let k = 0; k < list.length; k++) {
            const bi = list[k];
            sx += world.bPosX[bi]; sy += world.bPosY[bi]; sz += world.bPosZ[bi];
          }
          const inv = 1 / list.length;
          simCb?.onSfx?.(sid, sx * inv, sy * inv, sz * inv);
        } else {
          simCb?.onSfx?.(sid, world.pPosX[s], world.pPosY[s], world.pPosZ[s]);
        }
        return;
      }
      case 'ui_custom_sfx': {
        const name = this.evalStr(node, 'name', world, th).trim();
        if (name) this.hooks.onCustomSfx?.(name);
        return;
      }
      case 'ui_ambient': {
        const kind = String(node.fields.kind || 'wind') as 'wind' | 'rain' | 'water' | 'neon' | 'cave';
        const vol = Math.max(0, Math.min(1, this.evalNum(node, 'vol', world, th)));
        this.hooks.onAmbientLayer?.(kind, vol);
        return;
      }
      case 'ui_hud_stat': {
        const lbl = String(node.fields.label || 'Stat').slice(0, 24);
        const val = this.evalStr(node, 'val', world, th).slice(0, 32);
        world.customHudLabel = lbl;
        world.customHudValue = val;
        this.hooks.onHudStat(lbl, val);
        return;
      }
      case 'ui_round_timer': {
        const sec = Math.max(1, this.evalNum(node, 'sec', world, th));
        world.roundTimer = sec;
        if (world.disasterModeEnabled && world.disasterPhase === DISASTER_PHASE_GRACE) {
          world.disasterGraceTimer = sec;
        }
        return;
      }
      case 'ui_end_round': {
        if (world.roundPhase === 'ended') return;
        const txt = this.evalStr(node, 'text', world, th);
        world.roundPhase = 'ended';
        world.roundTimer = 5.0;
        world.winnerText = txt;
        if (th.noPlayer || th.playerSlot < 0) {
          world.winnerSlot = -1;
          simCb?.onRoundEnd?.(txt || 'Round Over', world.mode);
        } else {
          world.winnerSlot = s;
          world.pWins[s]++;
          simCb?.onRoundEnd?.(world.pNames[s] || 'Player', world.mode);
        }
        return;
      }
      // Custom GUI: ops are emitted to the hook; GuiState on the server validates names and sizes.
      case 'gui_set_text': {
        const n = this.guiName(node, 'name');
        if (n) this.emitGui(th, { t: 'text', n, v: this.evalStr(node, 'text', world, th).slice(0, GUI_LIMITS.maxText) });
        return;
      }
      case 'gui_visible': {
        const n = this.guiName(node, 'name');
        const v = String(node.fields.mode || 'show');
        if (n && (v === 'show' || v === 'hide' || v === 'toggle')) this.emitGui(th, { t: 'vis', n, v });
        return;
      }
      case 'gui_set_bar': {
        const n = this.guiName(node, 'name');
        if (n) this.emitGui(th, { t: 'bar', n, v: Math.max(0, Math.min(1, this.evalNum(node, 'val', world, th))) });
        return;
      }
      case 'gui_set_color': {
        const n = this.guiName(node, 'name');
        const part = String(node.fields.part || 'bg');
        if (n && (part === 'bg' || part === 'text' || part === 'border' || part === 'bar')) {
          this.emitGui(th, { t: 'color', n, part, v: String(node.fields.hex || '').slice(0, 16) });
        }
        return;
      }
      case 'gui_set_icon': {
        const n = this.guiName(node, 'name');
        if (n) this.emitGui(th, { t: 'icon', n, v: String(node.fields.icon || '').slice(0, 48) });
        return;
      }
      case 'gui_grid_add': {
        const n = this.guiName(node, 'grid');
        const id = this.evalStr(node, 'id', world, th).trim().slice(0, 48);
        if (n && id) {
          this.emitGui(th, {
            t: 'gridAdd', n, id,
            icon: String(node.fields.icon || '').slice(0, 48),
            text: this.evalStr(node, 'text', world, th).slice(0, GUI_LIMITS.maxText),
          });
        }
        return;
      }
      case 'gui_grid_remove': {
        const n = this.guiName(node, 'grid');
        const id = this.evalStr(node, 'id', world, th).trim().slice(0, 48);
        if (n && id) this.emitGui(th, { t: 'gridRemove', n, id });
        return;
      }
      case 'gui_grid_clear': {
        const n = this.guiName(node, 'grid');
        if (n) this.emitGui(th, { t: 'gridClear', n });
        return;
      }
      case 'net_fire_server': {
        const evName = String(node.fields.name || 'action').trim().slice(0, 48);
        const payload = this.evalStr(node, 'data', world, th).slice(0, 160);
        if (!evName || this.remoteEventsThisTick >= MAX_REMOTE_EVENTS_PER_TICK) return;
        this.remoteEventsThisTick++;
        if (this.mode === 'solo') {
          this.triggerServerEvent(s, evName, payload);
        } else {
          this.hooks.onFireServer?.(evName, payload);
        }
        return;
      }
      case 'net_fire_client': {
        const evName = String(node.fields.name || 'notify').trim().slice(0, 48);
        const payload = this.evalStr(node, 'data', world, th).slice(0, 160);
        const isAll = String(node.fields.target || 'Player') === 'All';
        if (!isAll && (th.noPlayer || th.playerSlot < 0)) return;
        const target = isAll ? 0xff : s;
        if (!evName || this.remoteEventsThisTick >= MAX_REMOTE_EVENTS_PER_TICK) return;
        this.remoteEventsThisTick++;
        if (this.mode === 'solo') {
          this.triggerClientEvent(isAll ? 0 : s, evName, payload);
        } else {
          this.hooks.onFireClient?.(target, evName, payload);
        }
        return;
      }
    }
  }
}
