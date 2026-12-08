// Main Roadblocks Game Engine controller.
// Ties together WebGPU/WebGL2 renderer, zero-alloc physics, maps, bots, audio,
// binary netcode, camera rig, input handling, and perf telemetry.

import {
  mat4Perspective,
  mat4LookAt,
  mat4Ortho,
  mat4Multiply,
  mat4Invert,
  projectWorldToScreen,
  clamp,
} from './math';
import { getSoundEngine } from './audio';
import { detectMovementSounds, MovementAudioState, MOVE_STEP, MOVE_LAND, LAND_MIN_FALL } from './audio/movementAudio';
import {
  WorldState,
  stepWorld,
  stepRoundLogic,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  MODE_NAMES,
  MODE_TOOLS,
  DISASTER_NAMES,
  DISASTER_META,
  DISASTER_EVENT_META,
  DISASTER_PHASE_GRACE,
  DISASTER_PHASE_ACTIVE,
  EVENT_DOUBLE_DISASTER,
  EVENT_NONE,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  BTN_RESET,
  BTN_SHIFTLOCK,
  BTN_INTERACT,
  BTN_AIM,
  BF_FINISH,
  SFX_JUMP,
  SFX_BOUNCE,
  SFX_SLASH,
  SFX_LUNGE,
  SFX_ROCKET,
  SFX_SLINGSHOT,
  SFX_EXPLOSION,
  SFX_CLATTER,
  SFX_OOF,
  SFX_CHIME,
  SFX_CHECKPOINT,
  SFX_TILE_DROP,
  SFX_INTERACT,
  SFX_FALL_THUD,
  MAX_PLAYERS,
  MAX_PROJECTILES,
  GRAVITY,
  PROJ_PELLET,
  PROJ_BOMB,
  PROJ_SNOWBALL,
  PROJ_METEOR,
  PROJ_LAVA,
  BF_SOLID,
  BF_CLICKABLE,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  type RaycastHit,
  SHAPE_WEDGE,
  getWedgeSurfaceY,
  EMOTE_DANCE,
  EMOTE_WAVE,
} from './physics';
import { loadMap, loadCustomPlace, DISASTER_MAPS } from './maps';
import { buildCorridorRound } from '../platform/obbyCorridor';
import type { SerializedBrick, BlockScriptDoc, CustomSfxAsset, CustomToolDef } from '../../server/types';
import { CustomSfxPlayer } from '../studio/sfxSynth';
import { initRapierPhysics, RapierPhysicsBackend } from './physicsBackend';
import { BlockScriptRuntime } from './scriptRuntime';
import { PlaytestDataStore } from './playtestDataStore';
import { BotController } from './bots';
import { NetworkManager, encodeChatPacket, encodeAvatarPacket, encodeScriptHudPacket, encodeTagOpsPacket, encodeGuiOpPacket, encodeCharLookPacket } from './netcode';
import { sanitizeAnimations, type CustomAnimation } from './charLook';
import { GUI_ALL, GuiState, sanitizeGui } from './gui';
import { GameGuiLayer } from '../ui/gameGuiLayer';
import { type AvatarConfig, CLASSIC_AVATAR_PRESETS, defaultAvatar, sanitizeAvatar } from './avatar';
import { RenderBatches } from './instanceBuilder';
import { type IRenderer, type GraphicsTier } from './rendererWebGPU';
import { GraphicsLayer, type RendererPreference } from './rendererLayer';
import { BOT_NAMES } from './colors';
import {
  ATMOSPHERE_PRESETS,
  cloneAtmosphere,
  resolveAtmospherePresetName,
  lerpAtmosphereInPlace,
  type AtmosphereState,
} from './atmosphere';
import { PLACE_BY_MODE } from '../platform/places';

export type AppPhase = 'title' | 'playing' | 'paused' | 'gameover';

export interface SessionEvent {
  type: 'ko' | 'win' | 'round' | 'chat';
  obbySec?: number;
}

export interface EngineOptions {
  initialMode?: number;
  botCount?: number;
  localName?: string;
  localAvatar?: AvatarConfig;
  localCustomTShirt?: number[] | null;
  customPlace?: { title: string; corridor?: boolean; bricks: SerializedBrick[]; tools: number[]; scripts?: BlockScriptDoc[]; customSfx?: CustomSfxAsset[]; customTools?: CustomToolDef[]; customGui?: import('./gui').GuiElement[]; customAnimations?: CustomAnimation[]; joints?: import('../../server/types').JointDef[]; teams?: import('../../server/types').PlaceTeamDef[]; killPlaneY?: number; skybox?: string };
  onScriptLog?: (line: string) => void;
  onAwardTix?: (amount: number) => void;
  onHasGamepass?: (passRef: string) => boolean;
  onAwardBadge?: (badgeId: string) => void;
  qualityScale?: number;
  volume?: number;
  shiftLock?: boolean;
  mouseSensitivity?: number;
  fov?: number;
  invertY?: boolean;
  reducedMotion?: boolean;
  /** Studio playtest only: local in-memory DataStore + ev_world_loaded. Online clients never set this. */
  playtestDataStore?: boolean;
  playtestPersistPlaceId?: string | null;
  onPortalPrompt?: (placeId: any) => void;
  onSessionEvent?: (ev: SessionEvent) => void;
  onPlayersChanged?: () => void;
  onCanvasReplaced?: (newCanvas: HTMLCanvasElement) => void;
  onCrosshairFrame?: (x: number, y: number, freeCursor: boolean, overEnemy: boolean, visible: boolean) => void;
}

export interface ChatMessage {
  id: number;
  sender: string;
  text: string;
  system?: boolean;
}

export interface PerfReport {
  backend: 'WebGPU' | 'WebGL2';
  tier: GraphicsTier;
  msaaSamples: number;
  shadowRes: number;
  hasGpuTimestamps: boolean;
  sampleCount: number;
  avgFrameMs: number;
  p99FrameMs: number;
  maxFrameMs: number;
  avgGpuMs: number;
  p99GpuMs: number;
  maxGpuMs: number;
  peakNetKBpsPerPeer: number;
  heapStartMB: number;
  heapEndMB: number;
  heapDeltaMB: number;
  debrisActive: number;
  brickCount: number;
}

export interface HudBridge {
  onPhaseChange(phase: AppPhase): void;
  onChat(msg: ChatMessage): void;
  onClearChat?(): void;
  onAnnouncement(text: string): void;
  onDisasterAlert?(primary: number, secondary: number, event: number, mapName: string): void;
  onSyncHud(world: WorldState, localSlot: number, shiftLock: boolean, netStatus: string, peerCount: number): void;
  onProjectLabels(
    world: WorldState,
    vp: Float32Array,
    width: number,
    height: number,
    localSlot: number,
    firstPerson: boolean
  ): void;
}

const FIXED_DT = 1 / 30;
const PERF_CAP = 4096;


/** Bricks for one round: a Corridor of Hell place builds its sessions from the round id, others use their bricks as is. */
function corridorBricks(cp: { bricks: SerializedBrick[]; corridor?: boolean }, roundId: number): SerializedBrick[] {
  return cp.corridor ? buildCorridorRound(cp.bricks, roundId) : cp.bricks;
}

export class BloxGameEngine {
  public readonly world = new WorldState();
  public readonly sound = getSoundEngine();
  private readonly customSfxPlayer = new CustomSfxPlayer();
  private readonly moveAudio = new MovementAudioState(MAX_PLAYERS);
  // Bound once: called from the per-frame movement-audio scan, must not allocate.
  private readonly onMoveSound = (kind: number, slot: number, value: number): void => {
    const w = this.world;
    const x = w.pPosX[slot], y = w.pPosY[slot], z = w.pPosZ[slot];
    if (kind === MOVE_STEP) {
      const local = slot === this.net.localSlot;
      // value is the floor material: 4 truss, 2 neon, 1 smooth (MAT_* in physics.ts)
      this.sound.playPreset(value === 4 ? 'stepMetal' : 'step', x, y, z, {
        maxDist: 45,
        gain: local ? 0.8 : 0.6,
        pitchMul: value === 1 ? 1.08 : value === 2 ? 1.15 : 1,
      });
    } else if (kind === MOVE_LAND) {
      this.sound.playPreset('land', x, y, z, { maxDist: 70, gain: Math.max(0.25, Math.min(1, (value - LAND_MIN_FALL) / 30)) });
    } else {
      this.sound.playPreset('respawn', x, y, z, { maxDist: 90 });
    }
  };
  public readonly bots = new BotController();
  public readonly batches = new RenderBatches();
  public readonly atmosphere: AtmosphereState = cloneAtmosphere();
  public readonly net: NetworkManager;
  public readonly scriptRuntime: BlockScriptRuntime;
  private gui: GuiState;
  private guiLayer: GameGuiLayer | null = null;
  private clientWelcomed = false;
  private readonly playtestStore = new PlaytestDataStore();

  public phase: AppPhase = 'title';
  public shiftLock = false;
  /** Camera look multiplier from Settings (1 = default). */
  public mouseSensitivity = 1;
  public baseFovDeg = 65;
  public invertY = false;
  public reducedMotion = false;
  private spectateSlot = -1;
  private shiftHeld = false;
  private shiftUsedAsModifier = false;
  public aiming = false;
  private aimToggled = false;
  public aimOverEnemy = false;
  public hoveredClickBrick = -1;
  private hoverHitScratch: RaycastHit = { brickIdx: -1, dist: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };
  private lastHoverCheckMs = 0;
  private prevLocalSwimming = 0;
  private rapierRequested = false;
  public hoveredClickScreenX = 0;
  public hoveredClickScreenY = 0;
  private currentFovDeg = 65;
  public camYaw = Math.PI; // facing North toward the 5 Hub Portals & Central Tower!
  public camPitch = 0.24;
  public camDist = 14.5;
  public targetCamDist = 14.5;
  public localName = 'Player 10001';
  public localPreset = 0;
  public localAvatar: AvatarConfig = defaultAvatar();
  public qualityScale = 1.0;
  private opts: EngineOptions = {};
  private debugApi: unknown = null;
  private virtualMoveRight = 0;
  private virtualMoveFwd = 0;
  private virtualButtons = 0;
  private pendingInteract = false;
  private prevGamepadLB = false;
  private prevGamepadStart = false;
  private hubWeatherIdx = 0;
  private roundStartMs = performance.now();
  private readonly lastSfxMs = new Float64Array(24);
  private readonly lastLocalSfxMs = new Float64Array(24);
  private smoothShoulderOff = 0;
  private wallFirstPerson = false;

  private canvas: HTMLCanvasElement;
  private renderer: IRenderer | null = null;
  private hud: HudBridge;
  private rafId = 0;
  private disposed = false;
  private canvasRectLeft = 0;
  private canvasRectTop = 0;
  private canvasRectWidth = 0;
  private canvasRectHeight = 0;
  private canvasRectDirty = true;
  private readonly canvasRectScratch = { left: 0, top: 0, width: 0, height: 0 };
  private resizeObserver: ResizeObserver | null = null;

  // Input state
  private readonly keys = new Set<string>();
  private rightDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lastMouseClientX = 0;
  private lastMouseClientY = 0;
  private hasMousePos = false;
  private readonly rayScratch = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0 };
  private readonly crosshairScratch = { x: 0, y: 0, freeCursor: false };
  private mouseLeftDown = false;
  private lastClickMs = 0;
  private pendingJump = false;
  private pendingUse = false;
  private pendingLunge = false;
  private pendingReset = false;
  private chatFocused = false;
  private chatMsgId = 1;
  private lastChatSendMs = -Infinity;
  private portalCooldown = 0;
  private wasPointerLocked = false;
  private pausedNetAccum = 0;

  // Camera & matrix scratch buffers (zero per-frame allocations!)
  private readonly projMat = new Float32Array(16);
  private readonly viewMat = new Float32Array(16);
  private readonly viewProjMat = new Float32Array(16);
  private readonly invViewProjMat = new Float32Array(16);
  private readonly lightViewMat = new Float32Array(16);
  private readonly lightProjMat = new Float32Array(16);
  private readonly lightViewProjMat = new Float32Array(16);
  private lightProjFarMat = new Float32Array(16);
  private lightViewProjFarMat = new Float32Array(16);
  private readonly projScratch = new Float32Array(3);

  private camPosX = 0;
  private camTargetX = 0;
  private camTargetY = 6;
  private camTargetZ = 0;
  private camPosY = 12;
  private camPosZ = 28;
  private smoothCamX = 0;
  private smoothCamY = 12;
  private smoothCamZ = 28;
  private smoothWallDist = 14;

  // Render-time interpolation buffers (eliminates 30 Hz physics stepping on 60/120/144+ Hz displays)
  private readonly prevPosX = new Float32Array(MAX_PLAYERS);
  private readonly prevPosY = new Float32Array(MAX_PLAYERS);
  private readonly prevPosZ = new Float32Array(MAX_PLAYERS);
  private readonly currPosX = new Float32Array(MAX_PLAYERS);
  private readonly currPosY = new Float32Array(MAX_PLAYERS);
  private readonly currPosZ = new Float32Array(MAX_PLAYERS);
  private hasPrevPos = false;
  private readonly soloProjSavedX = new Float32Array(MAX_PROJECTILES);
  private readonly soloProjSavedY = new Float32Array(MAX_PROJECTILES);
  private readonly soloProjSavedZ = new Float32Array(MAX_PROJECTILES);
  private readonly soloProjSavedMask = new Uint8Array(MAX_PROJECTILES);

  // Fixed camera override for visual critic pose verification
  private fixedCamActive = false;
  private fixedCam = new Float32Array(6); // ex, ey, ez, tx, ty, tz

  // Simulation timing & perf ring buffers
  private lastFrameMs = 0;
  private simAccum = 0;
  private hudSyncAccum = 0;
  private readonly frameTimes = new Float32Array(PERF_CAP);
  private readonly gpuTimes = new Float32Array(PERF_CAP);
  private perfCursor = 0;
  private perfSamples = 0;
  private heapStartBytes = 0;

  constructor(canvas: HTMLCanvasElement, hud: HudBridge, opts: EngineOptions = {}) {
    this.canvas = canvas;
    this.hud = hud;
    this.opts = opts;
    const cleanGui = sanitizeGui(opts.customPlace?.customGui);
    this.gui = new GuiState(cleanGui);
    this.world.customAnims = sanitizeAnimations(opts.customPlace?.customAnimations);
    const guiHost = this.canvas.parentElement?.querySelector<HTMLElement>('#gc-gui-layer') ?? null;
    if (guiHost) this.guiLayer = new GameGuiLayer(guiHost, cleanGui, (name, itemId) => this.onGuiClick(name, itemId), () => this.phase === 'playing');
    if (opts.localName) this.localName = opts.localName.trim().slice(0, 16) || 'Player 10001';
    if (opts.localAvatar) this.localAvatar = sanitizeAvatar(opts.localAvatar);
    if (typeof opts.qualityScale === 'number' && Number.isFinite(opts.qualityScale)) this.qualityScale = clamp(opts.qualityScale, 0.5, 2.0);
    if (typeof opts.shiftLock === 'boolean') this.shiftLock = opts.shiftLock;
    if (typeof opts.mouseSensitivity === 'number' && Number.isFinite(opts.mouseSensitivity)) this.mouseSensitivity = clamp(opts.mouseSensitivity, 0.1, 5);
    if (typeof opts.fov === 'number' && Number.isFinite(opts.fov)) {
      this.baseFovDeg = clamp(opts.fov, 50, 100);
      this.currentFovDeg = this.baseFovDeg;
    }
    if (typeof opts.invertY === 'boolean') this.invertY = opts.invertY;
    if (typeof opts.reducedMotion === 'boolean') {
      this.reducedMotion = opts.reducedMotion;
    } else if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    if (typeof opts.volume === 'number') {
      this.sound.applyInitialVolume(opts.volume);
    }
    if (typeof opts.botCount === 'number' && Number.isFinite(opts.botCount)) this.world.botCount = clamp(Math.round(opts.botCount), 0, MAX_PLAYERS - 1);

    if (opts.playtestDataStore && opts.playtestPersistPlaceId) {
      this.playtestStore.enablePersistence(opts.playtestPersistPlaceId);
    }

    this.scriptRuntime = new BlockScriptRuntime({
      ...(opts.playtestDataStore ? this.playtestStore.hooks() : {}),
      onAnnouncement: (text) => {
        this.hud.onAnnouncement(text);
        if (this.net.role === 'host') this.net.broadcastRaw(encodeScriptHudPacket(1, text));
      },
      onSystemChat: (text) => {
        this.hud.onChat({ id: this.chatMsgId++, sender: 'Script', text, system: true });
        if (this.net.role === 'host') this.net.broadcastRaw(encodeScriptHudPacket(2, text));
      },
      onHudStat: (label, value) => {
        this.world.customHudLabel = label;
        this.world.customHudValue = value;
        if (this.net.role === 'host') this.net.broadcastRaw(encodeScriptHudPacket(3, label, value));
        this.syncHudNow();
      },
      onAwardTix: (playerSlot, amount) => {
        if (playerSlot === this.net.localSlot) {
          this.opts.onAwardTix?.(amount);
        }
      },
      onCustomSfx: (name) => {
        if (this.net.role === 'host') this.net.broadcastScriptFx(2, 0, 0, 0, 0, name);
        if (this.sound.isMuted()) return;
        const list = this.opts.customPlace?.customSfx;
        if (!list || list.length === 0) return;
        const key = name.toLowerCase();
        const found = list.find((a) => a.name.toLowerCase() === key || a.id === name);
        if (found) this.customSfxPlayer.playAsset(found, false);
      },
      onAmbientLayer: (kind, vol) => {
        const AMBIENT_KINDS = ['wind', 'rain', 'water', 'neon', 'cave'] as const;
        if (this.net.role === 'host') {
          const idx = AMBIENT_KINDS.indexOf(kind);
          if (idx >= 0) this.net.broadcastScriptFx(3, idx, vol, 0, 0);
        }
        this.sound.setAmbientLayer(kind, vol);
      },
      onPromptSync: (tag, label) => {
        if (this.net.role === 'host') this.net.broadcastRaw(encodeScriptHudPacket(4, tag, label));
      },
      onFireServer: (name, payload) => {
        this.net.sendRemoteEvent(name, payload);
      },
      onFireClient: (targetSlot, name, payload) => {
        if (this.net.role === 'host') {
          this.net.broadcastRemoteEvent(targetSlot, name, payload);
          if (targetSlot === 0xff || targetSlot === this.net.localSlot) {
            this.scriptRuntime.triggerClientEvent(this.net.localSlot, name, payload);
          }
        }
      },
      onLog: (line) => this.opts.onScriptLog?.(line),
      onTagOp: (op, tag, a, b, c) => {
        if (this.net.role !== 'client') {
          this.net.recordTagOp(op, tag, a, b, c);
        }
        if (this.net.role === 'host') {
          this.net.broadcastRaw(encodeTagOpsPacket([{ op, tag, a, b, c }]));
        }
      },
      onGuiOp: (slot, op) => {
        // Client-mode scripts run on this client only; their ops never leave it.
        if (this.net.role === 'client') {
          this.guiLayer?.applyOp(op);
          return;
        }
        const applied = this.gui.apply(slot, op);
        if (!applied) return;
        if (slot === GUI_ALL || slot === this.net.localSlot) this.guiLayer?.applyOp(applied);
        // shortcut: LAN host only replicates GUI_ALL ops; per-player GUI needs the dedicated server
        if (this.net.role === 'host' && slot === GUI_ALL) this.net.broadcastRaw(encodeGuiOpPacket(applied));
      },
      onHasGamepass: (slot, passRef) => (slot === this.net.localSlot ? Boolean(this.opts.onHasGamepass?.(passRef)) : false),
      onResetMap: () => {
        if (!this.opts.customPlace || this.net.role === 'client') return;
        this.net.clearTagOpState();
        this.world.roundId = (this.world.roundId + 1) & 0xff;
        loadCustomPlace(
          this.world,
          corridorBricks(this.opts.customPlace, this.world.roundId),
          this.opts.customPlace.tools,
          this.opts.customPlace.killPlaneY ?? -28,
          this.opts.customPlace.joints,
          this.opts.customPlace.customTools,
          this.opts.customPlace.teams,
          this.opts.customPlace.skybox
        );
        this.world.physicsDirty = true;
        this.ensureRapierIfNeeded();
        this.bots.reset();
        this.gui = new GuiState(sanitizeGui(this.opts.customPlace.customGui));
        this.guiLayer?.reset();
        this.roundStartMs = performance.now();
        this.scriptRuntime.loadScripts(
          this.opts.customPlace.scripts || [],
          this.net.role === 'host' ? 'server' : 'solo'
        );
        this.scriptRuntime.triggerGameStart();
        this.scriptRuntime.triggerRoundStart();
        if (this.net.role === 'host') {
          this.net.broadcastRoundChange(
            this.world.mode,
            this.world.disasterType,
            '',
            this.world.disasterMapId,
            this.world.roundId,
            this.world.disasterType2,
            this.world.disasterEvent
          );
        }
        this.syncHudNow();
      },
      onPortalPlace: (playerSlot, placeId) => {
        if (!placeId) return;
        if (playerSlot === this.net.localSlot) {
          if (this.portalCooldown > 0) return;
          this.portalCooldown = 2.8;
          this.opts.onPortalPrompt?.(placeId);
        } else if (this.net.role === 'host') {
          this.net.sendRawToSlot(playerSlot, encodeScriptHudPacket(5, placeId));
        }
      },
      onCharLook: (slot) => {
        if (this.net.role === 'host') this.net.broadcastRaw(encodeCharLookPacket(slot, this.world.pLook[slot]));
      },
      onAwardBadge: (playerSlot, badgeId) => {
        if (playerSlot === this.net.localSlot && this.net.role !== 'client') {
          this.opts.onAwardBadge?.(badgeId);
        }
      },
    });

    this.net = new NetworkManager(this.world, {
      onGuiOp: (msg) => {
        if (msg.t === 'snapshot') this.guiLayer?.applySnapshot(msg.s);
        else this.guiLayer?.applyOp(msg);
      },
      onWelcome: () => {
        this.guiLayer?.reset();
        this.clientWelcomed = true;
        // Client-mode game-start hats that ran before the welcome reset would lose their GUI ops; re-run them.
        if (this.scriptRuntime.mode === 'client') this.scriptRuntime.triggerGameStart();
      },
      onChat: (slot, text) => {
        const name = this.world.pNames[slot] || `Player ${10000 + slot}`;
        this.world.pSpeech[slot] = text;
        this.world.pSpeechTimer[slot] = 5.0;
        this.hud.onChat({ id: this.chatMsgId++, sender: name, text });
        if (this.net.role !== 'client') this.scriptRuntime.triggerChat(slot, text);
      },
      onPortalPlace: (placeId) => {
        if (this.portalCooldown > 0 || !placeId) return;
        this.portalCooldown = 2.8;
        this.opts.onPortalPrompt?.(placeId);
      },
      onScriptHud: (kind, textA, textB) => {
        if (kind === 1) this.hud.onAnnouncement(textA);
        else if (kind === 2) this.hud.onChat({ id: this.chatMsgId++, sender: textB || 'Script', text: textA, system: true });
        else if (kind === 3) {
          this.world.customHudLabel = textA;
          this.world.customHudValue = textB;
          this.syncHudNow();
        } else if (kind === 4) {
          for (let i = 0; i < this.world.brickCount; i++) {
            if (this.world.getBrickTag(i) === textA) {
              this.world.setBrickPrompt(i, textB);
            }
          }
        }
      },
      onRemoteEvent: (senderSlot, name, payload) => {
        if (name === '__whisper') {
          const nl1 = payload.indexOf('\n');
          if (nl1 <= 0) return;
          const nl2 = payload.indexOf('\n', nl1 + 1);
          if (nl2 < 0) return;
          const toSlot = Number(payload.slice(0, nl1));
          const declaredFrom = Number(payload.slice(nl1 + 1, nl2));
          const msgText = payload.slice(nl2 + 1).trim().slice(0, 120);
          if (!msgText || !Number.isInteger(toSlot) || toSlot < 0 || toSlot >= MAX_PLAYERS || this.world.pConnected[toSlot] !== 1) {
            return;
          }
          if (this.net.role === 'host') {
            if (senderSlot < 0 || senderSlot >= MAX_PLAYERS || toSlot === senderSlot) return;
            const authPayload = `${toSlot}\n${senderSlot}\n${msgText}`;
            if (toSlot === this.net.localSlot) {
              const fromName = this.world.pNames[senderSlot] || `Player ${10000 + senderSlot}`;
              this.hud.onChat({ id: this.chatMsgId++, sender: `From ${fromName}`, text: msgText, system: true });
            } else {
              this.net.broadcastRemoteEvent(toSlot, '__whisper', authPayload);
            }
          } else if (toSlot === this.net.localSlot) {
            const fromSlot = Number.isInteger(declaredFrom) && declaredFrom >= 0 && declaredFrom < MAX_PLAYERS ? declaredFrom : senderSlot;
            const fromName = this.world.pNames[fromSlot] || `Player ${10000 + fromSlot}`;
            this.hud.onChat({ id: this.chatMsgId++, sender: `From ${fromName}`, text: msgText, system: true });
          }
          return;
        }
        if (name === '__emote' && this.net.role === 'host' && senderSlot >= 0 && senderSlot < MAX_PLAYERS) {
          if (payload === 'dance') {
            this.world.pEmote[senderSlot] = EMOTE_DANCE;
            this.world.pEmoteTimer[senderSlot] = 6.0;
          } else if (payload === 'wave') {
            this.world.pEmote[senderSlot] = EMOTE_WAVE;
            this.world.pEmoteTimer[senderSlot] = 3.0;
          }
          return;
        }
        if (this.net.role === 'client') {
          this.scriptRuntime.triggerClientEvent(this.net.localSlot, name, payload);
        } else {
          this.scriptRuntime.triggerServerEvent(senderSlot, name, payload);
        }
      },
      onClickBrick: (slot, brickIdx) => {
        if (
          this.net.role !== 'host' ||
          slot < 0 ||
          slot >= MAX_PLAYERS ||
          this.world.pAlive[slot] !== 1 ||
          brickIdx < 0 ||
          brickIdx >= this.world.brickCount ||
          this.world.bActive[brickIdx] !== 1 ||
          (this.world.bFlags[brickIdx] & BF_CLICKABLE) === 0
        ) {
          return;
        }
        const px = this.world.pPosX[slot];
        const py = this.world.pPosY[slot] + 2.5;
        const pz = this.world.pPosZ[slot];
        const whx = this.world.brickWorldHalfX(brickIdx);
        const hy = this.world.bHalfY[brickIdx];
        const whz = this.world.brickWorldHalfZ(brickIdx);
        const cx = Math.max(this.world.bPosX[brickIdx] - whx, Math.min(this.world.bPosX[brickIdx] + whx, px));
        const cy = Math.max(this.world.bPosY[brickIdx] - hy, Math.min(this.world.bPosY[brickIdx] + hy, py));
        const cz = Math.max(this.world.bPosZ[brickIdx] - whz, Math.min(this.world.bPosZ[brickIdx] + whz, pz));
        const maxD = Math.max(4, this.world.bClickDist[brickIdx] || 32) + 4;
        const dx = cx - px;
        const dy = cy - py;
        const dz = cz - pz;
        if (dx * dx + dy * dy + dz * dz > maxD * maxD) return;
        this.scriptRuntime.triggerBrickClicked(this.world, slot, brickIdx);
        this.simCallbacks.onSfx?.(
          SFX_INTERACT,
          this.world.bPosX[brickIdx],
          this.world.bPosY[brickIdx],
          this.world.bPosZ[brickIdx]
        );
      },
      onGuiClick: (slot, name, itemId) => {
        if (this.net.role !== 'host' || slot < 0 || slot >= MAX_PLAYERS) return;
        if (!this.gui.isClickable(slot, name)) return;
        this.scriptRuntime.triggerGuiClick(slot, name, itemId);
      },
      onScriptFx: (fxKind, a, b, c, d, text) => {
        if (fxKind === 1) {
          this.simCallbacks.onSfx?.(Math.round(a), b, c, d);
        } else if (fxKind === 2 && text) {
          if (this.sound.isMuted()) return;
          const list = this.opts.customPlace?.customSfx;
          const key = text.toLowerCase();
          const found = list?.find((item) => item.name.toLowerCase() === key || item.id === text);
          if (found) this.customSfxPlayer.playAsset(found, false);
        } else if (fxKind === 3) {
          const AMBIENT_KINDS = ['wind', 'rain', 'water', 'neon', 'cave'] as const;
          const k = AMBIENT_KINDS[Math.round(a)];
          if (k) this.sound.setAmbientLayer(k, b);
        }
      },
      onRoundSync: (mode, disaster, winnerText, mapId, roundId, disaster2, event) => {
        if (winnerText) {
          this.world.winnerText = winnerText;
          this.hud.onAnnouncement(winnerText);
        }
        if (this.opts.customPlace) {
          if (roundId !== undefined && roundId !== this.world.roundId) {
            loadCustomPlace(
              this.world,
              corridorBricks(this.opts.customPlace, roundId),
              this.opts.customPlace.tools,
              this.opts.customPlace.killPlaneY ?? -28,
              this.opts.customPlace.joints,
              this.opts.customPlace.customTools,
              this.opts.customPlace.teams,
              this.opts.customPlace.skybox
            );
            this.world.physicsDirty = true;
            this.ensureRapierIfNeeded();
            this.guiLayer?.reset();
            this.world.roundId = roundId;
            if (disaster2 !== undefined) this.world.disasterType2 = disaster2;
            if (event !== undefined) this.world.disasterEvent = event;
            this.roundStartMs = performance.now();
            this.scriptRuntime.triggerRoundStart();
            this.sound.playRoundChime();
          }
          this.syncHudNow();
          return;
        }
        const sameDisasterNewMap =
          mode === MODE_DISASTER &&
          ((mapId !== undefined && mapId !== this.world.disasterMapId) ||
           (roundId !== undefined && roundId !== this.world.roundId));
        if (mode !== this.world.mode || sameDisasterNewMap) {
          loadMap(this.world, mode, mode === MODE_DISASTER ? undefined : disaster, mapId);
          this.ensureRapierIfNeeded();
          if (roundId !== undefined) this.world.roundId = roundId;
          if (disaster2 !== undefined) this.world.disasterType2 = disaster2;
          if (event !== undefined) this.world.disasterEvent = event;
          if (mode === MODE_DISASTER && this.world.roundPhase === 'intermission') {
            this.camYaw = 0;
          }
          this.sound.playRoundChime();
          const mapTitle = mode === MODE_DISASTER ? (DISASTER_MAPS[this.world.disasterMapId]?.name || MODE_NAMES[mode]) : MODE_NAMES[mode];
          this.hud.onAnnouncement(mode === MODE_DISASTER ? `Next Map: ${mapTitle}` : `Loaded ${MODE_NAMES[mode]}`);
        }
        this.syncHudNow();
      },
      onStatusChange: () => this.syncHudNow(),
      onPeerCountChange: () => { this.syncHudNow(); this.opts.onPlayersChanged?.(); },
    });

    this.initPlayersAndHub();
    const rapierBackend = new RapierPhysicsBackend();
    this.world.physicsBackend = rapierBackend;
    this.ensureRapierIfNeeded();
    this.bindEvents();
    this.exposeAutomationAPI();
  }

  private ensureRapierIfNeeded(): void {
    if (this.rapierRequested || this.disposed) return;
    let needsRapier = this.world.joints.length > 0;
    if (!needsRapier) {
      const n = this.world.brickCount;
      for (let i = 0; i < n; i++) {
        if ((this.world.bFlags[i] & (BF_DYNAMIC | BF_WATER | BF_SEAT)) !== 0) {
          needsRapier = true;
          break;
        }
      }
    }
    if (needsRapier) {
      this.rapierRequested = true;
      void initRapierPhysics().then((ok) => {
        if (ok && !this.disposed) this.world.physicsDirty = true;
      });
    }
  }

  private initPlayersAndHub(): void {
    this.world.pConnected.fill(0);
    this.world.pConnected[0] = 1;
    this.world.pIsBot[0] = 0;
    this.world.pNames[0] = this.localName;
    this.world.pPreset[0] = this.localPreset;
    this.world.setPlayerAvatar(0, this.localAvatar);
    this.world.setPlayerCustomTShirt(0, this.opts.localCustomTShirt || null);

    this.setBotCount(this.world.botCount);
    const startMode = typeof this.opts.initialMode === 'number' ? this.opts.initialMode : MODE_HUB;
    if (this.opts.customPlace) {
      loadCustomPlace(
        this.world,
        corridorBricks(this.opts.customPlace, this.world.roundId),
        this.opts.customPlace.tools,
        this.opts.customPlace.killPlaneY ?? -28,
        this.opts.customPlace.joints,
        this.opts.customPlace.customTools,
        this.opts.customPlace.teams,
        this.opts.customPlace.skybox
      );
      this.scriptRuntime.loadScripts(this.opts.customPlace.scripts || []);
      this.scriptRuntime.triggerGameStart();
      this.scriptRuntime.triggerRoundStart();
      if (this.opts.playtestDataStore) this.scriptRuntime.fireWorldLoaded();
    } else {
      loadMap(this.world, startMode);
      this.scriptRuntime.loadScripts([]);
    }
    this.roundStartMs = performance.now();
    this.hud.onChat({
      id: this.chatMsgId++,
      sender: 'System',
      text: `Loaded ${this.opts.customPlace ? this.opts.customPlace.title : MODE_NAMES[startMode]}! Press / to chat, Tab for players, Esc for menu.`,
      system: true,
    });
  }

  public setBotCount(count: number): void {
    if (!Number.isFinite(count)) return;
    const clamped = clamp(Math.round(count), 0, MAX_PLAYERS - 1);
    this.world.botCount = clamped;
    // Only manage bots when solo or host
    if (this.net.role === 'client') return;
    let activeBots = 0;
    for (let i = 1; i < MAX_PLAYERS; i++) {
      if (this.world.pConnected[i] && !this.world.pIsBot[i]) continue; // real peer
      if (activeBots < clamped) {
        this.world.pConnected[i] = 1;
        this.world.pIsBot[i] = 1;
        this.world.pNames[i] = BOT_NAMES[i] || `Bot_${i}`;
        this.world.pPreset[i] = i % 8;
        this.world.setPlayerAvatar(i, CLASSIC_AVATAR_PRESETS[i % CLASSIC_AVATAR_PRESETS.length].config);
        if (!this.world.pAlive[i]) {
          if (this.world.mode === MODE_DISASTER && this.world.roundPhase === 'intermission') {
            this.world.spawnPlayerAtLobby(i);
          } else {
            this.world.spawnPlayerAtMapSpawn(i);
          }
        }
        activeBots++;
      } else {
        this.world.pConnected[i] = 0;
        this.world.pIsBot[i] = 0;
        this.world.pAlive[i] = 0;
        this.world.pSeatedBrick[i] = -1;
      }
    }
    this.syncHudNow();
  }

  public setLocalAvatar(name: string, preset: number): void {
    const clean = name.trim().slice(0, 16) || 'Player 10001';
    this.localName = clean;
    this.localPreset = preset % 8;
    const cfg = CLASSIC_AVATAR_PRESETS[this.localPreset % CLASSIC_AVATAR_PRESETS.length].config;
    this.setLocalCustomAvatar(clean, cfg);
  }

  public setLocalCustomAvatar(name: string, avatar: AvatarConfig): void {
    const clean = name.trim().slice(0, 16) || 'Player 10001';
    this.localName = clean;
    this.localAvatar = sanitizeAvatar(avatar);
    const s = this.net.localSlot;
    this.world.pNames[s] = clean;
    this.world.setPlayerAvatar(s, this.localAvatar);
    if (this.net.role === 'host') {
      this.net.broadcastRaw(encodeAvatarPacket(s, this.localAvatar, clean));
    }
    this.opts.onPlayersChanged?.();
    this.syncHudNow();
  }

  public setQualityScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.qualityScale = clamp(scale, 0.5, 2.0);
    this.resizeCanvas();
  }

  public setFov(deg: number): void {
    if (!Number.isFinite(deg)) return;
    this.baseFovDeg = clamp(deg, 50, 100);
  }

  public getFov(): number {
    return this.baseFovDeg;
  }

  public setInvertY(invert: boolean): void {
    this.invertY = !!invert;
  }

  public getInvertY(): boolean {
    return this.invertY;
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = !!enabled;
  }

  public getReducedMotion(): boolean {
    return this.reducedMotion;
  }

  private isValidSpectateSlot(slot: number, localSlot: number): boolean {
    return (
      slot >= 0 &&
      slot < MAX_PLAYERS &&
      slot !== localSlot &&
      this.world.pConnected[slot] === 1 &&
      this.world.pAlive[slot] === 1 &&
      this.world.pEliminated[slot] === 0
    );
  }

  private resolveSpectateSlot(): number {
    const localSlot = this.net.localSlot;
    if (localSlot < 0 || localSlot >= MAX_PLAYERS || this.world.pEliminated[localSlot] !== 1) {
      this.spectateSlot = -1;
      return localSlot;
    }
    if (this.isValidSpectateSlot(this.spectateSlot, localSlot)) {
      return this.spectateSlot;
    }
    const start = this.spectateSlot >= 0 ? this.spectateSlot : 0;
    for (let step = 0; step < MAX_PLAYERS; step++) {
      const cand = (start + step) % MAX_PLAYERS;
      if (this.isValidSpectateSlot(cand, localSlot)) {
        this.spectateSlot = cand;
        return cand;
      }
    }
    this.spectateSlot = -1;
    return localSlot;
  }

  public cycleSpectateTarget(dir: -1 | 1): void {
    const localSlot = this.net.localSlot;
    if (localSlot < 0 || localSlot >= MAX_PLAYERS || this.world.pEliminated[localSlot] !== 1) {
      this.spectateSlot = -1;
      return;
    }
    const base = this.isValidSpectateSlot(this.spectateSlot, localSlot) ? this.spectateSlot : localSlot;
    for (let step = 1; step <= MAX_PLAYERS; step++) {
      const cand = (base + dir * step + MAX_PLAYERS * 2) % MAX_PLAYERS;
      if (this.isValidSpectateSlot(cand, localSlot)) {
        this.spectateSlot = cand;
        this.syncHudNow();
        return;
      }
    }
    this.spectateSlot = -1;
  }

  public getSpectateTargetName(): string | null {
    const localSlot = this.net.localSlot;
    const target = this.resolveSpectateSlot();
    if (target < 0 || target === localSlot || this.spectateSlot < 0) return null;
    return this.world.pNames[target] || `Player${target + 1}`;
  }

  public getRosterPlayers(): Array<{ name: string; avatar: AvatarConfig; isBot: boolean }> {
    const list: Array<{ name: string; avatar: AvatarConfig; isBot: boolean }> = [];
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!this.world.pConnected[i]) continue;
      list.push({
        name: this.world.pNames[i] || `Player${i + 1}`,
        avatar: this.world.getPlayerAvatar(i),
        isBot: !!this.world.pIsBot[i],
      });
    }
    return list;
  }

  public async initRenderer(): Promise<void> {
    this.resizeCanvas();
    const params = new URLSearchParams(window.location.search);
    const req = params.get('renderer');
    const pref: RendererPreference = req === 'webgpu' || req === 'webgl2' ? req : 'auto';
    const createdRenderer = await GraphicsLayer.create(this.canvas, pref, (nextCanvas) => {
      if (this.disposed) return;
      this.canvas.removeEventListener('mousedown', this.onMouseDown);
      this.canvas.removeEventListener('wheel', this.onWheel);
      this.canvas.removeEventListener('contextmenu', this.onContextMenu);
      this.resizeObserver?.disconnect();
      this.canvas = nextCanvas;
      this.resizeObserver?.observe(nextCanvas);
      this.canvasRectDirty = true;
      this.refreshCanvasRect();
      this.canvas.addEventListener('mousedown', this.onMouseDown);
      this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
      this.canvas.addEventListener('contextmenu', this.onContextMenu);
      this.opts.onCanvasReplaced?.(nextCanvas);
      this.resizeCanvas();
    });
    if (this.disposed) {
      createdRenderer?.dispose();
      return;
    }
    this.renderer = createdRenderer;
    this.resizeCanvas();

    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.heapStartBytes = perfMem ? perfMem.usedJSHeapSize : 0;

    // Check ?autostart=1
    if (params.get('autostart') === '1') {
      this.startGame();
    } else {
      this.setPhase('title');
    }

    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  public setPhase(p: AppPhase): void {
    this.phase = p;
    document.body.dataset.state = p;
    if (p !== 'playing') {
      this.keys.clear();
      this.mouseLeftDown = false;
      this.rightDragging = false;
      this.aiming = false;
      this.aimToggled = false;
      this.shiftHeld = false;
      this.shiftUsedAsModifier = false;
      this.clearVirtualInputs();
      const s = this.net.localSlot;
      if (s >= 0 && s < MAX_PLAYERS) {
        this.world.inMoveX[s] = 0;
        this.world.inMoveZ[s] = 0;
        this.world.inButtons[s] = 0;
      }
      if (p === 'paused') {
        this.pausedNetAccum = FIXED_DT;
      }
      if (typeof document !== 'undefined' && document.pointerLockElement) {
        this.wasPointerLocked = false;
        document.exitPointerLock?.();
      }
    } else {
      this.pausedNetAccum = 0;
      (document.activeElement as HTMLElement | null)?.blur?.();
      this.canvas.focus?.();
    }
    this.hud.onPhaseChange(p);
    this.syncHudNow();
  }

  public startGame(): void {
    this.sound.unlock();
    this.sound.playRoundChime();
    this.setPhase('playing');
  }

  /** Studio playtest: wipes the in-memory DataStore only (never Postgres). */
  public clearPlaytestData(): void {
    this.playtestStore.clear();
  }

  public getPlaytestDataStore(): PlaytestDataStore {
    return this.playtestStore;
  }

  public selectMinigame(mode: number, disasterOverride?: number, mapOverride?: number): void {
    if (this.net.role === 'client') return;
    loadMap(this.world, mode, disasterOverride, mapOverride);
    this.bots.reset();
    this.ensureRapierIfNeeded();
    this.roundStartMs = performance.now();
    this.sound.playRoundChime();
    if (mode === MODE_DISASTER) {
      if (this.world.roundPhase === 'intermission') {
        this.camYaw = 0;
        const mapName = DISASTER_MAPS[this.world.disasterMapId]?.name || 'Classic Island';
        this.hud.onAnnouncement(`Intermission — Next Map: ${mapName}`);
        this.hud.onChat({
          id: this.chatMsgId++,
          sender: 'Disaster',
          text: `Intermission! Next map: ${mapName}. Starting in ${Math.ceil(this.world.roundTimer)}s...`,
          system: true,
        });
      } else {
        const meta = DISASTER_META[this.world.disasterType];
        const mapName = DISASTER_MAPS[this.world.disasterMapId]?.name || 'Classic Island';
        this.hud.onDisasterAlert?.(this.world.disasterType, this.world.disasterType2, this.world.disasterEvent, mapName);
        this.hud.onAnnouncement(`${meta?.name || 'Disaster'}!`);
      }
      this.net.broadcastRoundChange(
        mode,
        this.world.disasterType,
        '',
        this.world.disasterMapId,
        this.world.roundId,
        this.world.disasterType2,
        this.world.disasterEvent
      );
      this.syncHudNow();
      return;
    }
    const label = MODE_NAMES[mode];
    this.hud.onAnnouncement(label);
    this.hud.onChat({
      id: this.chatMsgId++,
      sender: 'System',
      text: `Now playing: ${label}`,
      system: true,
    });
    this.net.broadcastRoundChange(mode, this.world.disasterType, '');
    this.syncHudNow();
  }

  public sendChat(raw: string): void {
    const text = raw.trim().slice(0, 120);
    if (!text) return;
    const s = this.net.localSlot;
    if (text.toLowerCase() === '/clear') {
      if (this.hud.onClearChat) {
        this.hud.onClearChat();
      } else {
        this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: 'Chat cleared.', system: true });
      }
      return;
    }
    const now = performance.now();
    if (this.net.role === 'client' && now - this.lastChatSendMs < 800) {
      this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: 'Slow down — wait a moment before sending another message.', system: true });
      return;
    }
    if (text.startsWith('/')) {
      const lower = text.toLowerCase();
      if (lower === '/e' || lower.startsWith('/e ')) {
        const emoteName = lower.slice(2).trim();
        const playerName = this.world.pNames[s] || this.localName;
        if (emoteName === 'dance') {
          this.lastChatSendMs = now;
          this.world.pEmote[s] = EMOTE_DANCE;
          this.world.pEmoteTimer[s] = 6.0;
          if (this.net.role === 'client') this.net.sendRemoteEvent('__emote', 'dance');
          this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: `${playerName} starts dancing.`, system: true });
        } else if (emoteName === 'wave') {
          this.lastChatSendMs = now;
          this.world.pEmote[s] = EMOTE_WAVE;
          this.world.pEmoteTimer[s] = 3.0;
          if (this.net.role === 'client') this.net.sendRemoteEvent('__emote', 'wave');
          this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: `${playerName} waves.`, system: true });
        } else {
          this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: 'Unknown emote. Try /e dance or /e wave.', system: true });
        }
        return;
      }
      if (lower === '/w' || lower.startsWith('/w ') || lower === '/whisper' || lower.startsWith('/whisper ')) {
        const match = text.match(/^\/(?:w|whisper)\s+(\S+)\s+([\s\S]+)$/i);
        if (!match) {
          this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: 'Usage: /w <player> <message>', system: true });
          return;
        }
        const targetQuery = match[1].toLowerCase();
        const whisperMsg = match[2].trim();
        let targetSlot = -1;
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (!this.world.pConnected[i]) continue;
          const candidateName = (this.world.pNames[i] || '').toLowerCase();
          if (candidateName === targetQuery) {
            targetSlot = i;
            break;
          }
          if (targetSlot < 0 && candidateName.startsWith(targetQuery)) {
            targetSlot = i;
          }
        }
        if (targetSlot < 0) {
          this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: `Player "${match[1]}" not found.`, system: true });
          return;
        }
        if (targetSlot === s) {
          this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: 'You cannot whisper to yourself.', system: true });
          return;
        }
        this.lastChatSendMs = now;
        const targetName = this.world.pNames[targetSlot] || `Player ${10000 + targetSlot}`;
        this.hud.onChat({ id: this.chatMsgId++, sender: `To ${targetName}`, text: whisperMsg, system: true });
        if (this.net.role !== 'solo') {
          const payload = `${targetSlot}\n${s}\n${whisperMsg}`;
          if (this.net.role === 'host') this.net.broadcastRemoteEvent(targetSlot, '__whisper', payload);
          else this.net.sendRemoteEvent('__whisper', payload);
        }
        return;
      }
    }
    this.lastChatSendMs = now;
    if (this.net.role !== 'client') {
      this.world.pSpeech[s] = text;
      this.world.pSpeechTimer[s] = 5.0;
      this.hud.onChat({ id: this.chatMsgId++, sender: this.world.pNames[s], text });
      this.scriptRuntime.triggerChat(s, text);
    }
    this.net.sendChat(text);
    this.opts.onSessionEvent?.({ type: 'chat' });
  }

  public equipToolSlot(slotNum: number): void {
    const s = this.net.localSlot;
    const toolCount = this.world.customTools ? this.world.customTools.length : (MODE_TOOLS[this.world.mode]?.length ?? 0);
    if (slotNum < 1 || slotNum > toolCount) {
      this.world.pToolSlot[s] = 0;
    } else if (this.world.pToolSlot[s] === slotNum) {
      this.world.pToolSlot[s] = 0;
    } else {
      this.world.pToolSlot[s] = slotNum;
    }
    if (this.world.pToolSlot[s] !== 0) this.sound.playPreset('equip', undefined, undefined, undefined, { bus: 'ui' });
    this.net.markLocalToolChanged();
    this.syncHudNow();
  }

  public toggleShiftLock(): void {
    this.shiftLock = !this.shiftLock;
    if (!this.shiftLock && this.camDist >= 1.2 && typeof document !== 'undefined' && document.pointerLockElement) {
      this.wasPointerLocked = false;
      document.exitPointerLock?.();
    }
    this.syncHudNow();
  }

  public clearVirtualInputs(): void {
    this.virtualMoveRight = 0;
    this.virtualMoveFwd = 0;
    this.virtualButtons = 0;
    this.pendingJump = false;
    this.pendingInteract = false;
    this.pendingUse = false;
    this.pendingLunge = false;
    this.pendingReset = false;
  }

  public setVirtualMove(right: number, fwd: number): void {
    this.sound.unlock();
    this.virtualMoveRight = Number.isFinite(right) ? clamp(right, -1, 1) : 0;
    this.virtualMoveFwd = Number.isFinite(fwd) ? clamp(fwd, -1, 1) : 0;
  }

  public setVirtualButton(bit: number, down: boolean): void {
    if (down) {
      this.sound.unlock();
      this.virtualButtons |= bit;
      if (bit & BTN_JUMP) this.pendingJump = true;
      if (bit & BTN_USE) this.pendingUse = true;
      if (bit & BTN_LUNGE) this.pendingLunge = true;
      if (bit & BTN_INTERACT) this.pendingInteract = true;
    } else {
      this.virtualButtons &= ~bit;
    }
  }

  public triggerInteract(): void {
    this.sound.unlock();
    this.pendingInteract = true;
  }

  public applyCameraDelta(dx: number, dy: number): void {
    if (this.phase !== 'playing') return;
    this.sound.unlock();
    const ySign = this.invertY ? -1 : 1;
    this.camYaw -= dx * 0.0065 * this.mouseSensitivity;
    this.camPitch = clamp(this.camPitch + dy * ySign * 0.0052 * this.mouseSensitivity, -1.15, 1.25);
  }

  public triggerResetCharacter(): void {
    this.pendingReset = true;
  }

  public setChatFocused(f: boolean): void {
    this.chatFocused = f;
    if (f) {
      this.keys.clear();
      this.shiftHeld = false;
      this.shiftUsedAsModifier = false;
      this.clearVirtualInputs();
      this.rightDragging = false;
      if (typeof document !== 'undefined' && document.pointerLockElement === this.canvas) {
        this.wasPointerLocked = false;
        document.exitPointerLock?.();
      }
    }
  }

  private refreshCanvasRect(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.canvasRectLeft = rect.left;
    this.canvasRectTop = rect.top;
    this.canvasRectWidth = rect.width;
    this.canvasRectHeight = rect.height;
    this.canvasRectDirty = false;
  }

  private getCanvasRect(): { left: number; top: number; width: number; height: number } {
    if (this.canvasRectDirty) {
      this.refreshCanvasRect();
    }
    const r = this.canvasRectScratch;
    r.left = this.canvasRectLeft;
    r.top = this.canvasRectTop;
    r.width = this.canvasRectWidth;
    r.height = this.canvasRectHeight;
    return r;
  }

  public resizeCanvas(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.qualityScale;
    this.refreshCanvasRect();
    const w = Math.max(1, Math.round((this.canvasRectWidth || window.innerWidth) * dpr));
    const h = Math.max(1, Math.round((this.canvasRectHeight || window.innerHeight) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.renderer?.resize(w, h);
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('scroll', this.onScroll, { passive: true, capture: true });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.canvasRectDirty = true;
      });
      this.resizeObserver.observe(this.canvas);
    }
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisChange);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    this.canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  private onResize = (): void => this.resizeCanvas();
  private onScroll = (): void => { this.canvasRectDirty = true; };
  private onContextMenu = (e: MouseEvent): void => e.preventDefault();

  private onWindowBlur = (): void => {
    this.keys.clear();
    this.shiftHeld = false;
    this.shiftUsedAsModifier = false;
    this.mouseLeftDown = false;
    this.pendingUse = false;
    this.rightDragging = false;
    this.aiming = false;
    this.aimToggled = false;
    this.clearVirtualInputs();
  };

  private onVisChange = (): void => {
    if (document.hidden) this.onWindowBlur();
  };

  private onPointerLockChange = (): void => {
    const locked = typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
    if (this.wasPointerLocked && !locked) {
      if (this.phase === 'playing' && !this.chatFocused && (this.shiftLock || this.camDist < 1.2)) {
        this.setPhase('paused');
      }
    }
    this.wasPointerLocked = locked;
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.chatFocused) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    this.sound.unlock();

    if (this.phase === 'title') {
      if (e.code === 'Enter' || e.code === 'Space') {
        const targetEl = e.target as HTMLElement | null;
        const targetTag = targetEl?.tagName?.toUpperCase();
        if (
          targetTag === 'BUTTON' ||
          targetTag === 'A' ||
          targetTag === 'INPUT' ||
          targetTag === 'SELECT' ||
          targetTag === 'TEXTAREA' ||
          targetEl?.closest?.('[aria-modal="true"], [role="dialog"], [role="alertdialog"]') ||
          document.querySelector('[aria-modal="true"]:not(.hidden)')
        ) {
          return;
        }
        e.preventDefault();
        this.startGame();
      }
      return;
    }

    if (e.code === 'Escape' || e.code === 'KeyP') {
      e.preventDefault();
      if (this.phase === 'playing') this.setPhase('paused');
      else if (this.phase === 'paused') this.setPhase('playing');
      return;
    }

    if (this.phase !== 'playing') return;

    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      e.preventDefault();
    }
    if (e.code === 'Space' && !e.repeat) {
      this.pendingJump = true;
    }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (!e.repeat) {
        this.shiftHeld = true;
        this.shiftUsedAsModifier = false;
      }
      return;
    }
    if (e.code === 'KeyI') {
      this.adjustZoom(-2.0);
      return;
    }
    if (e.code === 'KeyO') {
      this.adjustZoom(2.0);
      return;
    }
    const localSlot = this.net.localSlot;
    if (localSlot >= 0 && this.world.pEliminated[localSlot] === 1 && !e.repeat) {
      if (e.code === 'BracketLeft' || e.code === 'ArrowLeft') {
        this.cycleSpectateTarget(-1);
        return;
      }
      if (e.code === 'BracketRight' || e.code === 'ArrowRight') {
        this.cycleSpectateTarget(1);
        return;
      }
    }
    if (e.code === 'KeyV' && !e.repeat) {
      if (this.world.isRangedTool(this.world.getEquippedToolId(localSlot))) {
        this.aimToggled = !this.aimToggled;
        this.aiming = this.aimToggled || this.rightDragging;
        this.syncHudNow();
      }
      return;
    }
    if (/^Digit[1-6]$/.test(e.code) && !e.repeat) {
      this.equipToolSlot(Number(e.code.slice(5)));
      return;
    }
    if (e.code === 'KeyR' && e.shiftKey && !e.repeat) {
      this.shiftUsedAsModifier = true;
      this.triggerResetCharacter();
      return;
    }
    if (e.code === 'KeyM' && !e.repeat) {
      this.sound.setMuted(!this.sound.isMuted());
      this.syncHudNow();
      return;
    }

    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (this.shiftHeld) {
        const shouldToggle = !this.shiftUsedAsModifier && this.phase === 'playing' && !this.chatFocused;
        this.shiftHeld = false;
        this.shiftUsedAsModifier = false;
        if (shouldToggle) this.toggleShiftLock();
      }
    }
  };

  private onMouseDown = (e: MouseEvent): void => {
    this.sound.unlock();
    if (this.phase !== 'playing') return;
    this.lastMouseClientX = e.clientX;
    this.lastMouseClientY = e.clientY;
    this.hasMousePos = true;
    const s = this.net.localSlot;
    const eqTool = this.world.getEquippedToolId(s);
    if (e.button === 2) {
      this.rightDragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      if (this.world.isRangedTool(eqTool)) {
        this.aiming = true;
        this.syncHudNow();
      }
    } else if (e.button === 0) {
      if (!this.aiming && this.hoveredClickBrick >= 0) {
        this.triggerLocalBrickClick(this.hoveredClickBrick);
        return;
      }
      const needsPointerLock = this.shiftLock || this.camDist < 1.2;
      if (needsPointerLock && typeof this.canvas.requestPointerLock === 'function' && document.pointerLockElement !== this.canvas) {
        const lockRes = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (lockRes && typeof lockRes.catch === 'function') lockRes.catch(() => {});
        return;
      }
      const now = performance.now();
      if (now - this.lastClickMs < 340) {
        this.pendingLunge = true;
      }
      this.lastClickMs = now;
      this.mouseLeftDown = true;
      this.pendingUse = true;
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.rightDragging = false;
      this.aiming = this.aimToggled;
      this.syncHudNow();
    }
    if (e.button === 0) this.mouseLeftDown = false;
  };

  private onMouseMove = (e: MouseEvent): void => {
    this.lastMouseClientX = e.clientX;
    this.lastMouseClientY = e.clientY;
    this.hasMousePos = true;
    if (this.phase !== 'playing' || this.chatFocused) return;
    const locked = document.pointerLockElement === this.canvas;
    if (locked || this.rightDragging) {
      const dx = locked ? e.movementX : e.clientX - this.lastPointerX;
      const dy = locked ? e.movementY : e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      const sens = (this.aiming ? 0.62 : 1.0) * this.mouseSensitivity;
      const ySign = this.invertY ? -1 : 1;
      this.camYaw -= dx * 0.0055 * sens;
      this.camPitch = clamp(this.camPitch + dy * ySign * 0.0045 * sens, -1.15, 1.25);
    }
  };

  private adjustZoom(delta: number): void {
    this.targetCamDist = clamp(this.targetCamDist + delta, 0.4, 28.0);
    if (this.targetCamDist >= 1.2 && !this.shiftLock && typeof document !== 'undefined' && document.pointerLockElement === this.canvas) {
      this.wasPointerLocked = false;
      document.exitPointerLock?.();
    }
  }

  private onWheel = (e: WheelEvent): void => {
    if (this.phase !== 'playing') return;
    e.preventDefault();
    this.adjustZoom(e.deltaY * 0.012);
  };

  private gatherLocalInput(): void {
    const s = this.net.localSlot;
    if (this.phase !== 'playing') {
      this.world.inMoveX[s] = 0;
      this.world.inMoveZ[s] = 0;
      this.world.inButtons[s] = 0;
      return;
    }

    let fwd = this.virtualMoveFwd;
    let right = this.virtualMoveRight;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) fwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) fwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;

    let btns = this.virtualButtons;
    if (this.keys.has('Space') || this.pendingJump) {
      btns |= BTN_JUMP;
      this.pendingJump = false;
    }
    if (this.keys.has('KeyE')) btns |= BTN_INTERACT;
    if (this.mouseLeftDown || this.pendingUse) {
      btns |= BTN_USE;
      this.pendingUse = false;
    }
    if (this.pendingLunge) {
      btns |= BTN_LUNGE;
      this.pendingLunge = false;
    }
    if (this.pendingReset) {
      btns |= BTN_RESET;
      this.pendingReset = false;
    }
    if (this.pendingInteract) {
      btns |= BTN_INTERACT;
      this.pendingInteract = false;
    }
    if (this.shiftLock || this.camDist < 1.2) btns |= BTN_SHIFTLOCK;
    const eqTool = this.world.getEquippedToolId(s);
    const hasRanged = this.world.isRangedTool(eqTool);
    if (!hasRanged) {
      this.aiming = false;
      this.aimToggled = false;
      this.aimOverEnemy = false;
    }
    let gpAim = false;

    // Poll standard Gamepad API (left stick move, right stick camera, A=Jump, RT/X=Use, LT=Aim, RB=Lunge, Y=Interact, LB=Cycle Tool)
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
    if (pads) {
      for (let gi = 0; gi < pads.length; gi++) {
        const gp = pads[gi];
        if (!gp || !gp.connected) continue;
        const dead = 0.15;
        const lx = Math.abs(gp.axes[0] || 0) > dead ? gp.axes[0] : 0;
        const ly = Math.abs(gp.axes[1] || 0) > dead ? gp.axes[1] : 0;
        right += lx;
        fwd -= ly;
        if (gp.buttons[0]?.pressed) btns |= BTN_JUMP;
        if (gp.buttons[2]?.pressed || (gp.buttons[7]?.value ?? 0) > 0.35) btns |= BTN_USE;
        if ((gp.buttons[6]?.value ?? 0) > 0.35 && hasRanged) gpAim = true;
        if (gp.buttons[5]?.pressed) btns |= BTN_LUNGE;
        if (gp.buttons[3]?.pressed) btns |= BTN_INTERACT;
        const lbDown = !!gp.buttons[4]?.pressed;
        if (lbDown && !this.prevGamepadLB) {
          const tools = this.world.customTools ? this.world.customTools : (MODE_TOOLS[this.world.mode] || []);
          const count = tools.length;
          if (count > 0) {
            const cur = this.world.pToolSlot[s];
            const nextSlot = cur >= count ? 0 : cur + 1;
            this.equipToolSlot(nextSlot);
          }
        }
        this.prevGamepadLB = lbDown;
        break;
      }
    }

    if (hasRanged) {
      this.aiming = this.rightDragging || this.aimToggled || gpAim;
    }
    if (this.aiming) btns |= BTN_AIM;

    // Camera forward vector in XZ plane: camera looks along (-sin(camYaw), -cos(camYaw))
    const sinY = Math.sin(this.camYaw);
    const cosY = Math.cos(this.camYaw);
    const fX = -sinY;
    const fZ = -cosY;
    const rX = cosY;
    const rZ = -sinY;

    if (this.world.pSeatedBrick[s] >= 0) {
      // Unrotated local vehicle controls matching physicsBackend.ts (throttle = -inMoveZ, steer = -inMoveX)
      this.world.inMoveZ[s] = clamp(-fwd, -1, 1);
      this.world.inMoveX[s] = clamp(right, -1, 1);
    } else {
      let mx = fX * fwd + rX * right;
      let mz = fZ * fwd + rZ * right;
      const len = Math.hypot(mx, mz);
      if (len > 1) { mx /= len; mz /= len; }

      this.world.inMoveX[s] = mx;
      this.world.inMoveZ[s] = mz;
    }

    if (hasRanged) {
      this.computeCameraMatrices(this.world.pPosX[s], this.world.pPosY[s], this.world.pPosZ[s]);
      this.computeAimTarget(s, fX, fZ);
    } else {
      this.aimOverEnemy = false;
      this.world.inYaw[s] = Math.atan2(fX, fZ);
      this.world.inPitch[s] = -this.camPitch;
    }
    this.world.inButtons[s] = btns;
  }

  public getCrosshairScreenPos(): { x: number; y: number; freeCursor: boolean } {
    const locked = typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
    const center = locked || this.shiftLock || this.aiming || this.camDist < 1.2 || !this.hasMousePos;
    const out = this.crosshairScratch;
    if (center) {
      const rect = this.getCanvasRect();
      out.x = rect.left + rect.width * 0.5;
      out.y = rect.top + rect.height * 0.5;
      out.freeCursor = false;
    } else {
      out.x = this.lastMouseClientX;
      out.y = this.lastMouseClientY;
      out.freeCursor = true;
    }
    return out;
  }

  private screenToWorldRay(clientX: number, clientY: number): typeof this.rayScratch {
    const rect = this.getCanvasRect();
    const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
    const inv = this.invViewProjMat;
    const tx = inv[0] * nx + inv[4] * ny + inv[8] + inv[12];
    const ty = inv[1] * nx + inv[5] * ny + inv[9] + inv[13];
    const tz = inv[2] * nx + inv[6] * ny + inv[10] + inv[14];
    const tw = inv[3] * nx + inv[7] * ny + inv[11] + inv[15] || 1;
    const fx = tx / tw - this.camPosX;
    const fy = ty / tw - this.camPosY;
    const fz = tz / tw - this.camPosZ;
    const len = Math.hypot(fx, fy, fz) || 1;
    this.rayScratch.ox = this.camPosX;
    this.rayScratch.oy = this.camPosY;
    this.rayScratch.oz = this.camPosZ;
    this.rayScratch.dx = fx / len;
    this.rayScratch.dy = fy / len;
    this.rayScratch.dz = fz / len;
    return this.rayScratch;
  }

  private computeAimTarget(s: number, fallbackFx: number, fallbackFz: number): void {
    const pos = this.getCrosshairScreenPos();
    const ray = this.screenToWorldRay(pos.x, pos.y);
    const mx = this.world.pPosX[s];
    const my = this.world.pPosY[s] + 3.0;
    const mz = this.world.pPosZ[s];
    const playerDist = (mx - ray.ox) * ray.dx + (my - ray.oy) * ray.dy + (mz - ray.oz) * ray.dz;
    const tMin = this.camDist < 1.2 ? 0.35 : Math.max(0.5, playerDist + 0.35);
    const bHitIdx = this.world.raycastBrickHit(
      ray.ox + ray.dx * tMin,
      ray.oy + ray.dy * tMin,
      ray.oz + ray.dz * tMin,
      ray.dx,
      ray.dy,
      ray.dz,
      Math.max(1, 400 - tMin),
      false
    );
    const bHitDist = bHitIdx >= 0 ? tMin + this.world.rayHitT : 320;
    let bestD = bHitDist;
    let hitPlayer = -1;
    const filterAllies = this.world.mode === MODE_DOOMSPIRE || this.world.teamDamageDisabled;
    for (let j = 0; j < MAX_PLAYERS; j++) {
      if (j === s || !this.world.pConnected[j] || !this.world.pAlive[j]) continue;
      if (filterAllies && this.world.pTeam[j] === this.world.pTeam[s]) continue;
      const vx = this.world.pPosX[j] - ray.ox;
      const vy = (this.world.pPosY[j] + 2.6) - ray.oy;
      const vz = this.world.pPosZ[j] - ray.oz;
      const t = vx * ray.dx + vy * ray.dy + vz * ray.dz;
      if (t < tMin || t >= bestD) continue;
      const d2 = (vx - ray.dx * t) ** 2 + (vy - ray.dy * t) ** 2 + (vz - ray.dz * t) ** 2;
      if (d2 <= 3.24) {
        bestD = t;
        hitPlayer = j;
      }
    }
    let hitNpc = -1;
    for (let n = 0; n < this.world.npcCount; n++) {
      if (this.world.nActive[n] === 0 || this.world.nHp[n] <= 0) continue;
      const vx = this.world.nPosX[n] - ray.ox;
      const vy = (this.world.nPosY[n] + 2.4) - ray.oy;
      const vz = this.world.nPosZ[n] - ray.oz;
      const t = vx * ray.dx + vy * ray.dy + vz * ray.dz;
      if (t < tMin || t >= bestD) continue;
      const d2 = (vx - ray.dx * t) ** 2 + (vy - ray.dy * t) ** 2 + (vz - ray.dz * t) ** 2;
      if (d2 <= 3.24) {
        bestD = t;
        hitNpc = n;
        hitPlayer = -1;
      }
    }
    this.aimOverEnemy = hitPlayer >= 0 || hitNpc >= 0;

    const tx = hitNpc >= 0 ? this.world.nPosX[hitNpc] : hitPlayer >= 0 ? this.world.pPosX[hitPlayer] : bHitIdx >= 0 ? ray.ox + ray.dx * bHitDist : ray.ox + ray.dx * 260;
    const ty = hitNpc >= 0 ? this.world.nPosY[hitNpc] + 2.4 : hitPlayer >= 0 ? this.world.pPosY[hitPlayer] + 2.6 : bHitIdx >= 0 ? ray.oy + ray.dy * bHitDist : ray.oy + ray.dy * 260;
    const tz = hitNpc >= 0 ? this.world.nPosZ[hitNpc] : hitPlayer >= 0 ? this.world.pPosZ[hitPlayer] : bHitIdx >= 0 ? ray.oz + ray.dz * bHitDist : ray.oz + ray.dz * 260;
    const dx = tx - mx;
    const dy = ty - my;
    const dz = tz - mz;
    const h = Math.hypot(dx, dz);
    if (h > 0.2) {
      this.world.inYaw[s] = Math.atan2(dx, dz);
      this.world.inPitch[s] = clamp(Math.atan2(dy, h), -1.25, 1.25);
    } else {
      this.world.inYaw[s] = Math.atan2(fallbackFx, fallbackFz);
      this.world.inPitch[s] = -this.camPitch;
    }
  }

  private updateHoverClick(): void {
    if (this.phase !== 'playing' || this.aiming || this.world.clickableBrickCount === 0) {
      this.hoveredClickBrick = -1;
      if (this.canvas.style.cursor) this.canvas.style.cursor = '';
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastHoverCheckMs < 50 && this.hoveredClickBrick < 0) return;
    this.lastHoverCheckMs = nowMs;
    const locked = typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
    const rect = this.getCanvasRect();
    const cx = (locked || !this.hasMousePos) ? rect.left + rect.width * 0.5 : this.lastMouseClientX;
    const cy = (locked || !this.hasMousePos) ? rect.top + rect.height * 0.5 : this.lastMouseClientY;
    const ray = this.screenToWorldRay(cx, cy);
    const hasHit = this.world.raycastBricksInto(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, 160, true, this.hoverHitScratch);
    if (hasHit && (this.world.bFlags[this.hoverHitScratch.brickIdx] & BF_CLICKABLE)) {
      const s = this.net.localSlot;
      const b = this.hoverHitScratch.brickIdx;
      const px = this.world.pPosX[s], py = this.world.pPosY[s] + 2.5, pz = this.world.pPosZ[s];
      const whx = this.world.brickWorldHalfX(b), hy = this.world.bHalfY[b], whz = this.world.brickWorldHalfZ(b);
      const sx = clamp(px, this.world.bPosX[b] - whx, this.world.bPosX[b] + whx);
      const sy = clamp(py, this.world.bPosY[b] - hy, this.world.bPosY[b] + hy);
      const sz = clamp(pz, this.world.bPosZ[b] - whz, this.world.bPosZ[b] + whz);
      const maxD = this.world.bClickDist[b] || 32;
      if ((sx - px) ** 2 + (sy - py) ** 2 + (sz - pz) ** 2 <= maxD * maxD) {
        this.hoveredClickBrick = b;
        if (!locked) this.canvas.style.cursor = 'pointer';
        if (projectWorldToScreen(this.projScratch, this.viewProjMat, this.world.bPosX[b], this.world.bPosY[b] + hy + 0.8, this.world.bPosZ[b], rect.width || window.innerWidth, rect.height || window.innerHeight, Boolean(this.renderer?.zeroToOneDepth))) {
          this.hoveredClickScreenX = this.projScratch[0];
          this.hoveredClickScreenY = this.projScratch[1];
        } else {
          this.hoveredClickScreenX = cx - rect.left;
          this.hoveredClickScreenY = cy - rect.top - 24;
        }
        return;
      }
    }
    this.hoveredClickBrick = -1;
    if (this.canvas.style.cursor) this.canvas.style.cursor = '';
  }

  public getHoveredClickInfo(): { brickIdx: number; label: string; x: number; y: number } | null {
    if (this.hoveredClickBrick < 0) return null;
    const b = this.hoveredClickBrick;
    const label = this.world.getBrickPrompt(b) || this.world.getBrickTag(b) || 'Click';
    return { brickIdx: b, label, x: this.hoveredClickScreenX, y: this.hoveredClickScreenY };
  }

  private triggerLocalBrickClick(brickIdx: number): void {
    const b = brickIdx;
    if (b < 0 || b >= this.world.brickCount || !this.world.bActive[b]) return;
    this.sound.playInteract(this.world.bPosX[b], this.world.bPosY[b], this.world.bPosZ[b]);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      this.world.spawnParticle(
        this.world.bPosX[b], this.world.bPosY[b] + this.world.bHalfY[b] + 0.3, this.world.bPosZ[b],
        Math.cos(a) * 5, 5, Math.sin(a) * 5, 0.25, 0.9, 1.0, 0.28, 0.35
      );
    }
    if (this.net.role === 'client') {
      this.net.sendBrickClick(b);
    } else {
      this.scriptRuntime.triggerBrickClicked(this.world, this.net.localSlot, b);
    }
  }

  private simCallbacks = {
    onSfx: (id: number, x: number, y: number, z: number, ownerSlot = -1) => {
      const isLocal = ownerSlot >= 0 && ownerSlot === this.net.localSlot;
      if (!isLocal && id !== SFX_CHIME && (x !== 0 || y !== 0 || z !== 0)) {
        const dx = x - this.camPosX, dy = y - this.camPosY, dz = z - this.camPosZ;
        if (dx * dx + dy * dy + dz * dz > 115 * 115) return;
      }
      if (id >= 0 && id < this.lastSfxMs.length && id !== SFX_CLATTER && id !== SFX_TILE_DROP) {
        const now = performance.now();
        const table = isLocal ? this.lastLocalSfxMs : this.lastSfxMs;
        const minGap = isLocal ? 40 : 65;
        if (now - table[id] < minGap) return;
        table[id] = now;
      }
      switch (id) {
        case SFX_JUMP: this.sound.playJump(x, y, z); break;
        case SFX_BOUNCE: this.sound.playBounce(x, y, z); break;
        case SFX_SLASH: this.sound.playSwordSlash(x, y, z); break;
        case SFX_LUNGE: this.sound.playSwordLunge(x, y, z); break;
        case SFX_ROCKET: this.sound.playRocketLaunch(x, y, z); break;
        case SFX_SLINGSHOT: this.sound.playSlingshot(x, y, z); break;
        case SFX_EXPLOSION: this.sound.playExplosion(1.0, x, y, z); break;
        case SFX_CLATTER: this.sound.playBrickClatter(x, y, z); break;
        case SFX_OOF: this.sound.playOof(x, y, z); break;
        case SFX_CHIME: this.sound.playRoundChime(); break;
        case SFX_CHECKPOINT: this.sound.playCheckpoint(x, y, z); break;
        case SFX_TILE_DROP: this.sound.playTileDrop(x, y, z); break;
        case SFX_INTERACT: this.sound.playInteract(x, y, z); break;
        case SFX_FALL_THUD: this.sound.playFallThud(x, y, z); break;
      }
    },
    onAnnouncement: (text: string) => this.hud.onAnnouncement(text),
    onRoundEnd: (winnerName: string, mode: number) => {
      const msg = this.world.winnerText || `${winnerName} wins ${MODE_NAMES[mode]}!`;
      this.hud.onAnnouncement(msg);
      this.hud.onChat({ id: this.chatMsgId++, sender: 'System', text: msg, system: true });
      this.net.broadcastRoundChange(
        mode,
        this.world.disasterType,
        msg,
        this.world.disasterMapId,
        this.world.roundId,
        this.world.disasterType2,
        this.world.disasterEvent
      );
      const localSlot = this.net.localSlot;
      const localWon = (mode === MODE_DISASTER)
        ? (this.world.pConnected[localSlot] === 1 && this.world.pEliminated[localSlot] === 0 && this.world.winnerSlot >= 0)
        : (this.world.winnerSlot === localSlot);
      if (localWon) {
        const stood = this.world.pStandingBrick[localSlot];
        const finishedByPad = stood >= 0 && (this.world.bFlags[stood] & BF_FINISH) !== 0;
        const obbySec = (mode === MODE_OBBY || (this.world.standalonePlace && (finishedByPad || this.world.cpCount > 0)))
          ? (performance.now() - this.roundStartMs) / 1000
          : undefined;
        this.opts.onSessionEvent?.({ type: 'win', obbySec });
      } else {
        this.opts.onSessionEvent?.({ type: 'round' });
      }
      this.syncHudNow();
    },
    onPortalEnter: (targetMode: number) => {
      if (this.portalCooldown > 0) return;
      this.portalCooldown = 2.8;
      if (this.opts.onPortalPrompt) {
        const placeId = PLACE_BY_MODE[targetMode]?.id;
        if (placeId) this.opts.onPortalPrompt(placeId);
      } else if (this.net.role !== 'client') {
        this.selectMinigame(targetMode);
      }
    },
    onKillFeed: (victimIdx: number, attackerIdx: number) => {
      this.hud.onChat({
        id: this.chatMsgId++,
        sender: 'KO',
        text: `${this.world.pNames[attackerIdx]} KO'd ${this.world.pNames[victimIdx]}!`,
        system: true,
      });
      if (attackerIdx === this.net.localSlot) {
        this.opts.onSessionEvent?.({ type: 'ko' });
      }
    },
    onBrickTouch: (playerSlot: number, brickIdx: number) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerBrickTouched(this.world, playerSlot, brickIdx);
    },
    onBrickInteract: (playerSlot: number, brickIdx: number) => {
      const tag = this.world.getBrickTag(brickIdx);
      if (!this.world.standalonePlace && playerSlot === this.net.localSlot) {
        if (tag === 'hub_weather_board') {
          const cycle = ['', 'sunset', 'night', 'storm', 'blizzard', 'volcano', 'sandstorm', 'acid'];
          this.hubWeatherIdx = (this.hubWeatherIdx + 1) % cycle.length;
          const next = cycle[this.hubWeatherIdx];
          this.world.atmospherePreset = next;
          const label = next ? next.toUpperCase() : 'DAY (AUTO)';
          this.hud.onAnnouncement(`Sky Atmosphere: ${label}`);
        } else if (tag === 'disaster_info_board') {
          const mapMeta = DISASTER_MAPS[this.world.disasterMapId] || DISASTER_MAPS[0];
          const dMeta = DISASTER_META[this.world.disasterType];
          const msg = this.world.disasterPhase === DISASTER_PHASE_ACTIVE && dMeta
            ? `${mapMeta.name}: ${dMeta.name} — ${dMeta.tip}`
            : `Next Map: ${mapMeta.name} — ${mapMeta.tagline}`;
          this.hud.onAnnouncement(msg);
          this.hud.onChat({ id: this.chatMsgId++, sender: 'Briefing', text: msg, system: true });
        }
      }
      if (this.net.role !== 'client') this.scriptRuntime.triggerBrickInteract(this.world, playerSlot, brickIdx);
    },
    onBrickDestroyed: (brickIdx: number, attackerSlot: number) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerBrickDestroyed(this.world, brickIdx, attackerSlot);
    },
    onPlayerSpawn: (playerSlot: number) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerPlayerSpawn(playerSlot);
    },
    onPlayerDied: (playerSlot: number, _attackerSlot: number) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerPlayerDied(playerSlot);
    },
    onPlayerKo: (killerSlot: number, _victimSlot: number) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerPlayerKo(this.world, killerSlot);
    },
    onPlayerToolUse: (playerSlot: number, _toolId: number) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerToolUsed(playerSlot, _toolId);
    },
    onCustomToolUse: (playerSlot: number, toolName: string, scriptEvent?: string) => {
      if (this.net.role !== 'client') this.scriptRuntime.triggerCustomToolUsed(playerSlot, toolName, scriptEvent);
    },
    onBrickImpact: (brickIdx: number, speed: number, x: number, y: number, z: number, mat: number) => {
      this.sound.playImpactFoley(speed, mat, x, y, z);
      if (this.net.role !== 'client') this.scriptRuntime.triggerBrickImpact(this.world, brickIdx, speed);
    },
    onDisasterPhaseChange: (phase: number, mapId: number) => {
      const mapName = DISASTER_MAPS[mapId]?.name || 'Classic Island';
      if (phase === DISASTER_PHASE_GRACE) {
        this.hud.onAnnouncement(`Round Started: ${mapName}! Find shelter or high ground!`);
        this.hud.onChat({
          id: this.chatMsgId++,
          sender: 'Disaster',
          text: `Deployed to ${mapName}! Disaster incoming in ${Math.ceil(this.world.disasterGraceTimer)}s...`,
          system: true,
        });
      }
      this.syncHudNow();
    },
    onDisasterStart: (primary: number, secondary: number, event: number, mapId: number) => {
      const mapName = DISASTER_MAPS[mapId]?.name || 'Classic Island';
      const pMeta = DISASTER_META[primary];
      const sMeta = event === EVENT_DOUBLE_DISASTER && secondary > 0 ? DISASTER_META[secondary] : null;
      const eMeta = event !== EVENT_NONE ? DISASTER_EVENT_META[event] : null;
      this.hud.onDisasterAlert?.(primary, secondary, event, mapName);
      const title = sMeta ? `${pMeta.name} + ${sMeta.name}` : pMeta.name;
      const evStr = eMeta ? ` [Event: ${eMeta.name}]` : '';
      this.hud.onChat({
        id: this.chatMsgId++,
        sender: 'WARNING',
        text: `${title}${evStr} — ${pMeta.warning} Tip: ${pMeta.tip}`,
        system: true,
      });
      this.syncHudNow();
    },
    onLocalProjectilePred: (
      type: number,
      owner: number,
      x: number, y: number, z: number,
      vx: number, vy: number, vz: number
    ) => {
      if (this.net.role === 'client') {
        this.net.projInterp.spawnLocalPredicted(type, owner, x, y, z, vx, vy, vz, performance.now());
      }
    },
  };

  private readonly handleBotChat = (slot: number, txt: string): void => {
    this.world.pSpeech[slot] = txt;
    this.world.pSpeechTimer[slot] = 4.5;
    this.hud.onChat({ id: this.chatMsgId++, sender: this.world.pNames[slot], text: txt });
    this.net.broadcastRaw(encodeChatPacket(slot, txt));
  };

  private stepFixed(dt: number, nowMs: number): void {
    if (this.portalCooldown > 0) this.portalCooldown = Math.max(0, this.portalCooldown - dt);
    this.gatherLocalInput();

    if (this.net.role !== 'client') {
      // Authoritative Solo or Host simulation
      this.bots.update(this.world, dt, this.handleBotChat);
      stepWorld(this.world, dt, this.simCallbacks);

      if (this.phase === 'playing') {
        this.scriptRuntime.tick(this.world, dt, this.simCallbacks);
        if (!this.world.standalonePlace) {
          const next = stepRoundLogic(this.world, dt, this.simCallbacks);
          if (next >= 0) {
            this.selectMinigame(next);
          }
        } else {
          if (this.world.roundTimer > 0) this.world.roundTimer = Math.max(0, this.world.roundTimer - dt);
          if (this.world.roundPhase === 'ended' && this.world.roundTimer <= 0) {
            this.world.roundPhase = 'active';
            this.world.roundTimer = 60;
            this.world.winnerSlot = -1;
            this.world.winnerText = '';
          }
          if (this.world.disasterGraceTimer > 0) this.world.disasterGraceTimer = Math.max(0, this.world.disasterGraceTimer - dt);
        }
      }
    } else {
      // Client-side prediction for local slot ONLY + 100ms snapshot interpolation for remote peers
      if (this.scriptRuntime.mode !== 'client') {
        this.customSfxPlayer.stop();
        this.scriptRuntime.setMode('client');
        // Waits for the welcome, whose GUI reset would otherwise wipe the hats' ops (see onWelcome).
        if (this.clientWelcomed) this.scriptRuntime.triggerGameStart();
      }
      if (this.net.isReadyForPrediction()) {
        stepWorld(this.world, dt, this.simCallbacks, true, this.net.localSlot);
      }
      if (this.phase === 'playing') {
        this.scriptRuntime.tick(this.world, dt, this.simCallbacks);
      }
      this.net.interp.sampleRemotePlayers(nowMs, this.net.localSlot, this.world);
    }

    this.net.tickNetwork(nowMs);
  }

  private advanceCameraState(dt: number): void {
    // Poll gamepad right stick smoothly at display refresh rate for camera orbit
    if (this.phase === 'playing' && typeof navigator !== 'undefined' && navigator.getGamepads) {
      const pads = navigator.getGamepads();
      for (let gi = 0; gi < pads.length; gi++) {
        const gp = pads[gi];
        if (!gp || !gp.connected) continue;
        const rx = Math.abs(gp.axes[2] || 0) > 0.15 ? gp.axes[2] : 0;
        const ry = Math.abs(gp.axes[3] || 0) > 0.15 ? gp.axes[3] : 0;
        if (rx !== 0 || ry !== 0) {
          const ySign = this.invertY ? -1 : 1;
          this.camYaw -= rx * dt * 2.6;
          this.camPitch = clamp(this.camPitch + ry * ySign * dt * 1.9, -1.15, 1.25);
        }
        break;
      }
    }

    const aimFov = Math.max(36, this.baseFovDeg - 19);
    const targetFov = this.aiming && this.phase === 'playing' ? aimFov : this.baseFovDeg;
    this.currentFovDeg += (targetFov - this.currentFovDeg) * Math.min(1, dt * 14);

    if (!this.fixedCamActive && this.phase !== 'title') {
      const s = this.resolveSpectateSlot();
      const isSpectating = s !== this.net.localSlot;
      const px = this.world.pPosX[s];
      const py = this.world.pPosY[s];
      const pz = this.world.pPosZ[s];

      this.camDist += (this.targetCamDist - this.camDist) * Math.min(1, dt * 14);
      const baseCamDist = this.aiming ? Math.min(this.camDist, 9.5) : this.camDist;
      const effectiveCamDist = isSpectating ? Math.max(baseCamDist, 4.0) : baseCamDist;
      const wantShoulder = this.aiming && effectiveCamDist >= 1.2 ? 1.65 : (this.shiftLock && effectiveCamDist >= 1.2 ? 1.5 : 0);
      const cosY = Math.cos(this.camYaw);
      const sinY = Math.sin(this.camYaw);
      const cosP = Math.cos(this.camPitch);
      const sinP = Math.sin(this.camPitch);

      const ty = py + 4.0;
      let resolvedShoulder = wantShoulder;
      if (wantShoulder > 0.05) {
        const sSteps = 8;
        for (let k = 1; k <= sSteps; k++) {
          const sd = (wantShoulder * k) / sSteps;
          if (this.pointHitsSolidBrick(px + cosY * sd, ty, pz - sinY * sd)) {
            resolvedShoulder = (wantShoulder * (k - 1)) / sSteps;
            break;
          }
        }
      }
      const shDamp = resolvedShoulder < this.smoothShoulderOff ? 1 - Math.exp(-28 * dt) : 1 - Math.exp(-16 * dt);
      this.smoothShoulderOff += (resolvedShoulder - this.smoothShoulderOff) * shDamp;

      const tx = px + cosY * this.smoothShoulderOff;
      const tz = pz - sinY * this.smoothShoulderOff;

      let dist = effectiveCamDist;
      const dirX = sinY * cosP;
      const dirY = sinP;
      const dirZ = cosY * cosP;

      if (dist > 1.2) {
        const steps = Math.max(24, Math.ceil(dist / 0.35));
        for (let k = 1; k <= steps; k++) {
          const d = (dist * k) / steps;
          const cx = tx + dirX * d;
          const cy = Math.max(ty - 3.35, ty + dirY * d);
          const cz = tz + dirZ * d;
          if (this.pointHitsSolidBrick(cx, cy, cz)) {
            dist = Math.max(0.5, (dist * (k - 1)) / steps);
            break;
          }
        }
      }

      if (dist < this.smoothWallDist) {
        this.smoothWallDist = dist;
      } else {
        const distDamp = 1 - Math.exp(-14 * dt);
        this.smoothWallDist += (dist - this.smoothWallDist) * distDamp;
      }
      if (this.smoothWallDist < 1.15) this.wallFirstPerson = true;
      else if (this.smoothWallDist > 1.50) this.wallFirstPerson = false;
    } else {
      this.wallFirstPerson = false;
    }
  }

  private computeCameraMatrices(px: number, py: number, pz: number): void {
    const aspect = (this.canvas.width || 1280) / Math.max(1, this.canvas.height || 720);
    const z01 = this.renderer ? this.renderer.zeroToOneDepth : true;
    const nearPlane =
      !this.fixedCamActive && this.phase !== 'title' && (this.camDist < 1.8 || this.smoothWallDist < 2.0)
        ? 0.25
        : 0.45;
    mat4Perspective(this.projMat, (this.currentFovDeg * Math.PI) / 180, aspect, nearPlane, 2400.0, z01);

    let ex = 0, ey = 16, ez = 36;
    let tx = 0, ty = 6, tz = 0;

    if (this.fixedCamActive) {
      ex = this.fixedCam[0]; ey = this.fixedCam[1]; ez = this.fixedCam[2];
      tx = this.fixedCam[3]; ty = this.fixedCam[4]; tz = this.fixedCam[5];
    } else if (this.phase === 'title') {
      // Live World Camera Tour orbiting Crossroads Hub Lobby!
      const a = this.world.simTime * 0.16;
      ex = Math.sin(a) * 44;
      ey = 21 + Math.sin(a * 1.5) * 3.0;
      ez = Math.cos(a) * 44;
      tx = 0;
      ty = 7.5;
      tz = -6;
    } else {
      const s = this.resolveSpectateSlot();
      const isSpectating = s !== this.net.localSlot;
      const baseCamDist = this.aiming ? Math.min(this.camDist, 9.5) : this.camDist;
      const effectiveCamDist = isSpectating ? Math.max(baseCamDist, 4.0) : baseCamDist;
      const shoulderOff = effectiveCamDist >= 1.2 ? this.smoothShoulderOff : 0;
      const cosY = Math.cos(this.camYaw);
      const sinY = Math.sin(this.camYaw);
      const cosP = Math.cos(this.camPitch);
      const sinP = Math.sin(this.camPitch);

      tx = px + cosY * shoulderOff;
      ty = py + 4.0;
      tz = pz - sinY * shoulderOff;

      const dirX = sinY * cosP;
      const dirY = sinP;
      const dirZ = cosY * cosP;
      const effDist = this.smoothWallDist;

      const desiredX = tx + dirX * effDist;
      const desiredY = Math.max(ty - 3.35, ty + dirY * effDist);
      const desiredZ = tz + dirZ * effDist;
      this.smoothCamX = desiredX;
      this.smoothCamY = desiredY;
      this.smoothCamZ = desiredZ;

      // Trauma-squared impact shake (suppressed when reducedMotion is enabled)
      const shake = this.reducedMotion ? 0 : this.world.cameraTrauma * this.world.cameraTrauma * 0.9;
      const sx = shake > 0.002 ? Math.sin(this.world.simTime * 57) * shake : 0;
      const sy = shake > 0.002 ? Math.cos(this.world.simTime * 63) * shake : 0;

      if (effectiveCamDist < 1.2) {
        // First-person view (lower eye height when seated to match seated R6 pose)
        const seatDrop = this.world.pSeatedBrick[s] >= 0 ? 1.35 : 0;
        ex = px;
        ey = py + 4.45 - seatDrop + sy;
        ez = pz;
        tx = ex - sinY * cosP * 10;
        ty = ey - sinP * 10;
        tz = ez - cosY * cosP * 10;
      } else {
        ex = desiredX + sx;
        ey = desiredY + sy;
        ez = desiredZ;
      }
    }

    this.camPosX = ex;
    this.camPosY = ey;
    this.camPosZ = ez;
    this.camTargetX = tx;
    this.camTargetY = ty;
    this.camTargetZ = tz;

    mat4LookAt(this.viewMat, ex, ey, ez, tx, ty, tz, 0, 1, 0);
    mat4Multiply(this.viewProjMat, this.projMat, this.viewMat);
    mat4Invert(this.invViewProjMat, this.viewProjMat);
  }

  private updateCameraForRender(): void {
    const s = this.resolveSpectateSlot();
    this.computeCameraMatrices(this.world.pPosX[s], this.world.pPosY[s], this.world.pPosZ[s]);
    this.sound.setListener(this.camPosX, this.camPosY, this.camPosZ, this.camYaw);
    detectMovementSounds(this.world, this.moveAudio, MAX_PLAYERS, this.onMoveSound);
    this.updateHoverClick();

    // Directional Sun Shadow Matrix snapped in light-space texel increments around the active player
    const z01 = this.renderer ? this.renderer.zeroToOneDepth : true;
    const usePlayerShadowAnchor = !this.fixedCamActive && this.phase !== 'title';
    const tx = usePlayerShadowAnchor ? this.world.pPosX[s] : this.camTargetX;
    const ty = usePlayerShadowAnchor ? (this.world.pPosY[s] + 2.5) : this.camTargetY;
    const tz = usePlayerShadowAnchor ? this.world.pPosZ[s] : this.camTargetZ;
    const sd = this.atmosphere.sunDir;
    const sdx = sd ? sd[0] : 0.45;
    const sdy = sd ? sd[1] : 0.78;
    const sdz = sd ? sd[2] : 0.42;
    const sunLen = Math.hypot(sdx, sdy, sdz) || 1;
    const lx = sdx / sunLen;
    const ly = sdy / sunLen;
    const lz = sdz / sunLen;
    const sunDist = 260;
    const shadowRes = this.renderer ? this.renderer.shadowRes : 2048;
    const cascadeRes = Math.max(512, shadowRes >> 1);
    const focusY = clamp(ty, -500, 1000);
    const upX = Math.abs(ly) > 0.98 ? 1 : 0;
    const upY = Math.abs(ly) > 0.98 ? 0 : 1;
    mat4LookAt(
      this.lightViewMat,
      tx + lx * sunDist,
      focusY + ly * sunDist,
      tz + lz * sunDist,
      tx,
      focusY,
      tz,
      upX,
      upY,
      0
    );
    const baseLv12 = this.lightViewMat[12];
    const baseLv13 = this.lightViewMat[13];
    // Cascade 0 (Near): 42 studs (ultra-sharp close shadows around player)
    const orthoNear = 42;
    const texelNear = (2 * orthoNear) / cascadeRes;
    this.lightViewMat[12] = Math.floor((baseLv12 + 0.5 * texelNear) / texelNear) * texelNear;
    this.lightViewMat[13] = Math.floor((baseLv13 + 0.5 * texelNear) / texelNear) * texelNear;
    mat4Ortho(this.lightProjMat, -orthoNear, orthoNear, -orthoNear, orthoNear, 4, 480, z01);
    mat4Multiply(this.lightViewProjMat, this.lightProjMat, this.lightViewMat);
    // Cascade 1 (Far): 165 studs (extended macro shadows)
    const orthoFar = 165;
    const texelFar = (2 * orthoFar) / cascadeRes;
    this.lightViewMat[12] = Math.floor((baseLv12 + 0.5 * texelFar) / texelFar) * texelFar;
    this.lightViewMat[13] = Math.floor((baseLv13 + 0.5 * texelFar) / texelFar) * texelFar;
    mat4Ortho(this.lightProjFarMat, -orthoFar, orthoFar, -orthoFar, orthoFar, 4, 540, z01);
    mat4Multiply(this.lightViewProjFarMat, this.lightProjFarMat, this.lightViewMat);
  }

  private pointHitsSolidBrick(x: number, y: number, z: number): boolean {
    const w = this.world;
    const count = w.querySpatialAABB(x - 0.5, y - 0.5, z - 0.5, x + 0.5, y + 0.5, z + 0.5);
    for (let c = 0; c < count; c++) {
      const i = w.queryOut[c];
      if (!w.bActive[i] || !(w.bFlags[i] & BF_SOLID)) continue;
      const whx = w.brickWorldHalfX(i);
      const whz = w.brickWorldHalfZ(i);
      if (
        Math.abs(x - w.bPosX[i]) < whx + 0.50 &&
        Math.abs(y - w.bPosY[i]) < w.bHalfY[i] + 0.50 &&
        Math.abs(z - w.bPosZ[i]) < whz + 0.50
      ) {
        if (w.bShape[i] === SHAPE_WEDGE) {
          if (y > getWedgeSurfaceY(w, i, x, z) + 0.50) continue;
        }
        return true;
      }
    }
    return false;
  }

  private syncHudNow(): void {
    this.hud.onSyncHud(
      this.world,
      this.net.localSlot,
      this.shiftLock,
      this.net.statusText,
      this.net.getPeerCount()
    );
  }

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    const rawDtMs = nowMs - this.lastFrameMs;
    this.lastFrameMs = nowMs;
    const dt = Math.min(rawDtMs / 1000, 0.05);

    // Poll Gamepad Start button even while paused so controller players can always unpause
    if ((this.phase === 'playing' || this.phase === 'paused') && typeof navigator !== 'undefined' && navigator.getGamepads) {
      const pads = navigator.getGamepads();
      let startDown = false;
      for (let gi = 0; gi < pads.length; gi++) {
        const gp = pads[gi];
        if (gp && gp.connected) {
          startDown = !!gp.buttons[9]?.pressed;
          break;
        }
      }
      if (startDown && !this.prevGamepadStart) {
        this.setPhase(this.phase === 'paused' ? 'playing' : 'paused');
      }
      this.prevGamepadStart = startDown;
    }

    this.advanceCameraState(dt);

    if (this.phase !== 'paused') {
      this.pausedNetAccum = 0;
      this.simAccum += dt;
      let steps = 0;
      while (this.simAccum >= FIXED_DT && steps < 3) {
        this.prevPosX.set(this.world.pPosX);
        this.prevPosY.set(this.world.pPosY);
        this.prevPosZ.set(this.world.pPosZ);
        this.hasPrevPos = true;
        this.stepFixed(FIXED_DT, nowMs);
        this.simAccum -= FIXED_DT;
        steps++;
      }
    } else if (this.net.role !== 'solo') {
      this.pausedNetAccum += dt;
      let netSteps = 0;
      while (this.pausedNetAccum >= FIXED_DT && netSteps < 3) {
        const s = this.net.localSlot;
        if (s >= 0 && s < MAX_PLAYERS) {
          this.world.inMoveX[s] = 0;
          this.world.inMoveZ[s] = 0;
          this.world.inButtons[s] = 0;
        }
        this.net.tickNetwork(nowMs);
        this.pausedNetAccum -= FIXED_DT;
        netSteps++;
      }
    }

    this.net.decayRenderError(dt);

    // Interpolate player render positions between previous and current fixed physics ticks
    // and fold any visual reconciliation offset in without corrupting physics state.
    const interpActive = this.hasPrevPos && this.phase !== 'paused';
    const applyRenderErr =
      this.net.role === 'client' &&
      this.phase !== 'paused' &&
      (this.net.renderErrX !== 0 || this.net.renderErrY !== 0 || this.net.renderErrZ !== 0);
    if (interpActive || applyRenderErr) {
      this.currPosX.set(this.world.pPosX);
      this.currPosY.set(this.world.pPosY);
      this.currPosZ.set(this.world.pPosZ);
      if (interpActive) {
        const alpha = clamp(this.simAccum / FIXED_DT, 0, 1);
        const isClient = this.net.role === 'client';
        const localSlot = this.net.localSlot;
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (!this.world.pConnected[i]) continue;
          if (isClient && i !== localSlot) continue;
          const dx = this.currPosX[i] - this.prevPosX[i];
          const dy = this.currPosY[i] - this.prevPosY[i];
          const dz = this.currPosZ[i] - this.prevPosZ[i];
          if (dx * dx + dy * dy + dz * dz < 36) {
            this.world.pPosX[i] = this.prevPosX[i] + dx * alpha;
            this.world.pPosY[i] = this.prevPosY[i] + dy * alpha;
            this.world.pPosZ[i] = this.prevPosZ[i] + dz * alpha;
          }
        }
      }
      if (applyRenderErr) {
        const ls = this.net.localSlot;
        this.world.pPosX[ls] += this.net.renderErrX;
        this.world.pPosY[ls] += this.net.renderErrY;
        this.world.pPosZ[ls] += this.net.renderErrZ;
      }
    }

    const dynInterpApplied =
      this.net.role === 'client' &&
      this.phase !== 'paused' &&
      this.net.dynInterp.applyForRender(nowMs, this.world, this.net.localSlot);
    const debrisInterpApplied =
      this.net.role === 'client' &&
      this.phase !== 'paused' &&
      this.net.debrisInterp.applyForRender(nowMs, this.world);
    const projInterpApplied =
      this.net.role === 'client' &&
      this.phase !== 'paused' &&
      this.net.projInterp.applyForRender(nowMs, this.world);
    let soloProjExtrapolated = false;
    if (this.net.role !== 'client' && this.phase !== 'paused' && this.simAccum > 0) {
      const extrapDt = Math.min(this.simAccum, FIXED_DT);
      this.soloProjSavedMask.fill(0);
      for (let i = 0; i < MAX_PROJECTILES; i++) {
        if (!this.world.prActive[i]) continue;
        soloProjExtrapolated = true;
        this.soloProjSavedMask[i] = 1;
        this.soloProjSavedX[i] = this.world.prPosX[i];
        this.soloProjSavedY[i] = this.world.prPosY[i];
        this.soloProjSavedZ[i] = this.world.prPosZ[i];
        const pt = this.world.prType[i];
        const pg = this.world.prGravity[i] >= 0
          ? GRAVITY * this.world.prGravity[i]
          : pt === PROJ_BOMB ? GRAVITY * 0.7
          : (pt === PROJ_PELLET || pt === PROJ_SNOWBALL) ? GRAVITY * 0.45
          : pt === PROJ_METEOR ? 18
          : pt === PROJ_LAVA ? GRAVITY * 0.55
          : 0;
        this.world.prPosX[i] += this.world.prVelX[i] * extrapDt;
        this.world.prPosY[i] += this.world.prVelY[i] * extrapDt - 0.5 * pg * extrapDt * extrapDt;
        this.world.prPosZ[i] += this.world.prVelZ[i] * extrapDt;
      }
    }

    this.updateCameraForRender();
    if (this.opts.onCrosshairFrame) {
      const s = this.net.localSlot;
      const visible = this.phase === 'playing' && (this.shiftLock || this.camDist < 1.2 || this.aiming || this.world.isRangedTool(this.world.getEquippedToolId(s)));
      const cp = this.getCrosshairScreenPos();
      this.opts.onCrosshairFrame(cp.x, cp.y, cp.freeCursor, this.aimOverEnemy, visible);
    }

    const camSlot = this.resolveSpectateSlot();
    const isSpectating = camSlot !== this.net.localSlot;
    const firstPerson = !isSpectating && this.phase !== 'title' && !this.fixedCamActive && (this.camDist < 1.2 || this.wallFirstPerson);
    const z01 = this.renderer ? this.renderer.zeroToOneDepth : true;
    const anchorLightsToPlayer = !this.fixedCamActive && this.phase !== 'title' && camSlot >= 0;
    const lightAnchorX = anchorLightsToPlayer ? this.world.pPosX[camSlot] : this.camPosX;
    const lightAnchorY = anchorLightsToPlayer ? (this.world.pPosY[camSlot] + 2.5) : this.camPosY;
    const lightAnchorZ = anchorLightsToPlayer ? this.world.pPosZ[camSlot] : this.camPosZ;
    this.batches.buildFromWorld(
      this.world,
      firstPerson ? this.net.localSlot : -1,
      this.viewProjMat,
      this.camPosX,
      this.camPosY,
      this.camPosZ,
      this.renderer ? this.lightViewProjFarMat : undefined,
      z01,
      lightAnchorX,
      lightAnchorY,
      lightAnchorZ,
      this.renderer ? this.lightViewProjMat : undefined
    );

    // Smoothly interpolate dynamic sky/fog/lighting atmosphere toward active preset
    const presetName = resolveAtmospherePresetName(this.world);
    const targetAtmos = ATMOSPHERE_PRESETS[presetName];
    const flash = Math.min(1, this.world.lightningStrikeFlash);
    lerpAtmosphereInPlace(this.atmosphere, targetAtmos, Math.min(1, dt * 2.4), flash);

    // Water splash feedback & underwater camera fog tint
    const ls = this.net.localSlot;
    if (ls >= 0) {
      const nowSwim = this.world.pSwimming[ls] || 0;
      if (nowSwim !== this.prevLocalSwimming) {
        this.prevLocalSwimming = nowSwim;
        const px = this.world.pPosX[ls], py = this.world.pWaterSurfaceY[ls] || (this.world.pPosY[ls] + 2.0), pz = this.world.pPosZ[ls];
        this.sound.playSplash(px, py, pz);
        for (let sp = 0; sp < 10; sp++) {
          const ang = (sp / 10) * Math.PI * 2;
          const spd = 2.5 + (sp % 3) * 1.4;
          this.world.spawnParticle(px, py, pz, Math.cos(ang) * spd, 4.5 + (sp % 4) * 1.3, Math.sin(ang) * spd, 0.68, 0.89, 1.0, 0.35, 0.55, 22);
        }
      }
      if (nowSwim && this.camPosY < this.world.pWaterSurfaceY[ls]) {
        this.atmosphere.fogDensity = Math.max(this.atmosphere.fogDensity, 0.84);
        this.atmosphere.fogColor[0] = this.atmosphere.fogColor[0] * 0.25 + 0.05;
        this.atmosphere.fogColor[1] = this.atmosphere.fogColor[1] * 0.25 + 0.26;
        this.atmosphere.fogColor[2] = this.atmosphere.fogColor[2] * 0.25 + 0.44;
      }
    }

    if (this.renderer) {
      this.renderer.render(
        this.viewProjMat,
        this.invViewProjMat,
        this.lightViewProjMat,
        this.camPosX, this.camPosY, this.camPosZ,
        this.world.simTime,
        this.batches,
        this.atmosphere,
        this.lightViewProjFarMat
      );
      // Record perf sample into preallocated ring buffer (zero allocations!)
      const stats = this.renderer.getStats();
      this.frameTimes[this.perfCursor] = rawDtMs;
      this.gpuTimes[this.perfCursor] = stats.gpuTimeMs;
      this.perfCursor = (this.perfCursor + 1) % PERF_CAP;
      if (this.perfSamples < PERF_CAP) this.perfSamples++;
    }

    // Update 3D projected floating nametags & overhead speech bubbles
    const rect = this.getCanvasRect();
    this.hud.onProjectLabels(
      this.world,
      this.viewProjMat,
      rect.width || window.innerWidth,
      rect.height || window.innerHeight,
      this.net.localSlot,
      firstPerson
    );

    if (projInterpApplied) {
      this.net.projInterp.restoreAfterRender(this.world);
    } else if (soloProjExtrapolated) {
      for (let i = 0; i < MAX_PROJECTILES; i++) {
        if (!this.soloProjSavedMask[i]) continue;
        this.world.prPosX[i] = this.soloProjSavedX[i];
        this.world.prPosY[i] = this.soloProjSavedY[i];
        this.world.prPosZ[i] = this.soloProjSavedZ[i];
      }
    }
    if (debrisInterpApplied) {
      this.net.debrisInterp.restoreAfterRender(this.world);
    }
    if (dynInterpApplied) {
      this.net.dynInterp.restoreAfterRender(this.world);
    }

    if (interpActive || applyRenderErr) {
      this.world.pPosX.set(this.currPosX);
      this.world.pPosY.set(this.currPosY);
      this.world.pPosZ.set(this.currPosZ);
    }

    // Throttle discrete HUD DOM text updates to ~8 Hz
    this.hudSyncAccum += dt;
    if (this.hudSyncAccum >= 0.125) {
      this.hudSyncAccum = 0;
      this.syncHudNow();
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  public getPerfReport(): PerfReport {
    const n = this.perfSamples;
    const fArr = new Float32Array(n);
    const gArr = new Float32Array(n);
    let fSum = 0, gSum = 0, fMax = 0, gMax = 0;
    for (let i = 0; i < n; i++) {
      const f = this.frameTimes[i];
      const g = this.gpuTimes[i];
      fArr[i] = f;
      gArr[i] = g;
      fSum += f;
      gSum += g;
      if (f > fMax) fMax = f;
      if (g > gMax) gMax = g;
    }
    fArr.sort();
    gArr.sort();
    const p99Idx = Math.min(n - 1, Math.floor(n * 0.99));
    const stats = this.renderer?.getStats();
    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const heapNow = perfMem ? perfMem.usedJSHeapSize : 0;

    return {
      backend: stats?.backend || 'WebGL2',
      tier: stats?.tier || 'webgl2-compat',
      msaaSamples: stats?.msaaSamples || 1,
      shadowRes: stats?.shadowRes || 0,
      hasGpuTimestamps: stats?.hasTimestampQueries || false,
      sampleCount: n,
      avgFrameMs: n > 0 ? +(fSum / n).toFixed(2) : 0,
      p99FrameMs: n > 0 ? +fArr[p99Idx].toFixed(2) : 0,
      maxFrameMs: +fMax.toFixed(2),
      avgGpuMs: n > 0 ? +(gSum / n).toFixed(2) : 0,
      p99GpuMs: n > 0 ? +gArr[p99Idx].toFixed(2) : 0,
      maxGpuMs: +gMax.toFixed(2),
      peakNetKBpsPerPeer: +this.net.peakKBpsPerPeer.toFixed(2),
      heapStartMB: +(this.heapStartBytes / 1048576).toFixed(2),
      heapEndMB: +(heapNow / 1048576).toFixed(2),
      heapDeltaMB: +((heapNow - this.heapStartBytes) / 1048576).toFixed(2),
      debrisActive: this.world.debrisActiveCount,
      brickCount: this.world.brickCount,
    };
  }

  public resetPerfCounters(): void {
    this.perfCursor = 0;
    this.perfSamples = 0;
    this.net.peakKBpsPerPeer = 0;
    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.heapStartBytes = perfMem ? perfMem.usedJSHeapSize : 0;
  }

  /**
   * Exposes headless verification API on window.__BLOX__ (never visible in DOM UI).
   */
  private exposeAutomationAPI(): void {
    // Security: do not expose teleport/explosion/stepSim cheat handles in production builds
    const isDev = typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true;
    if (!isDev) return;
    const api = {
      startGame: () => this.startGame(),
      setPhase: (p: AppPhase) => this.setPhase(p),
      loadMode: (mode: number, disaster?: number) => this.selectMinigame(mode, disaster),
      setBotCount: (n: number) => this.setBotCount(n),
      setCameraPose: (ex: number, ey: number, ez: number, tx: number, ty: number, tz: number) => {
        this.fixedCamActive = true;
        this.fixedCam[0] = ex; this.fixedCam[1] = ey; this.fixedCam[2] = ez;
        this.fixedCam[3] = tx; this.fixedCam[4] = ty; this.fixedCam[5] = tz;
      },
      clearCameraPose: () => { this.fixedCamActive = false; },
      stepSim: (steps: number) => {
        for (let i = 0; i < steps; i++) this.stepFixed(FIXED_DT, performance.now());
      },
      triggerExplosion: (x: number, y: number, z: number, r = 9) =>
        this.world.triggerExplosion(x, y, z, r, 0, this.simCallbacks),
      hostBroadcast: (room = 'TEST') => this.net.startBroadcastHost(room),
      joinBroadcast: (room = 'TEST', name = 'Peer2') => this.net.joinBroadcastRoom(room, name, 2),
      disconnectNet: () => this.net.disconnectAll(),
      sendChat: (txt: string) => this.sendChat(txt),
      equipTool: (slot: number) => this.equipToolSlot(slot),
      createOffer: () => this.net.createWebRTCHostOffer(),
      joinOffer: (offer: string, name = 'RtcPeer') => this.net.joinWebRTCOffer(offer, name, 3),
      acceptAnswer: (ans: string) => this.net.acceptWebRTCAnswer(ans),
      resetPerf: () => this.resetPerfCounters(),
      getPerf: () => this.getPerfReport(),
      getState: () => {
        const players = [];
        for (let i = 0; i < MAX_PLAYERS; i++) {
          if (!this.world.pConnected[i]) continue;
          players.push({
            slot: i,
            name: this.world.pNames[i],
            isBot: !!this.world.pIsBot[i],
            alive: !!this.world.pAlive[i],
            x: +this.world.pPosX[i].toFixed(2),
            y: +this.world.pPosY[i].toFixed(2),
            z: +this.world.pPosZ[i].toFixed(2),
            hp: Math.round(this.world.pHp[i]),
            kos: this.world.pKos[i],
            wins: this.world.pWins[i],
            speech: this.world.pSpeechTimer[i] > 0 ? this.world.pSpeech[i] : '',
          });
        }
        return {
          phase: this.phase,
          mode: this.world.mode,
          modeName: MODE_NAMES[this.world.mode],
          roundPhase: this.world.roundPhase,
          roundTimer: +this.world.roundTimer.toFixed(1),
          disaster: DISASTER_NAMES[this.world.disasterType],
          role: this.net.role,
          transport: this.net.transport,
          localSlot: this.net.localSlot,
          peerCount: this.net.getPeerCount(),
          brickCount: this.world.brickCount,
          debrisActive: this.world.debrisActiveCount,
          players,
          backend: this.renderer?.backend || 'none',
        };
      },
      projectPoint: (x: number, y: number, z: number) => {
        const ok = projectWorldToScreen(this.projScratch, this.viewProjMat, x, y, z, window.innerWidth, window.innerHeight, Boolean(this.renderer?.zeroToOneDepth));
        return ok ? [this.projScratch[0], this.projScratch[1]] : null;
      },
      getScriptDebug: () => ({
        logs: [...this.scriptRuntime.debugLogs],
        vars: this.scriptRuntime.getVariablesSnapshot(),
        throttledLoops: this.scriptRuntime.throttledLoopCount,
        hudLabel: this.world.customHudLabel,
        hudValue: this.world.customHudValue,
      }),
      getCulledCount: () => this.batches.lastCulledCount,
      teleportLocal: (x: number, y: number, z: number) => {
        const s = this.net.localSlot;
        this.world.pPosX[s] = x;
        this.world.pPosY[s] = y;
        this.world.pPosZ[s] = z;
        this.world.pVelX[s] = 0;
        this.world.pVelY[s] = 0;
        this.world.pVelZ[s] = 0;
      },
      benchmarkPhysicsTick: (iterations = 60) => {
        const t0 = performance.now();
        for (let i = 0; i < iterations; i++) {
          stepWorld(this.world, FIXED_DT, this.simCallbacks);
        }
        return +((performance.now() - t0) / Math.max(1, iterations)).toFixed(3);
      },
    };
    this.debugApi = api;
    (window as unknown as { __ROADBLOCKS__?: typeof api; __BLOX__?: typeof api }).__ROADBLOCKS__ = api;
    (window as unknown as { __BLOX__?: typeof api }).__BLOX__ = api;
  }

  // Clicks on creator GUI: a client sends them to the server and runs its local client scripts too.
  private onGuiClick(name: string, itemId?: string): void {
    if (this.net.role === 'client') {
      this.net.sendGuiClick(name, itemId);
      this.scriptRuntime.triggerGuiClick(this.net.localSlot, name, itemId);
      return;
    }
    if (this.gui.isClickable(this.net.localSlot, name)) this.scriptRuntime.triggerGuiClick(this.net.localSlot, name, itemId);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.debugApi !== null && typeof window !== 'undefined') {
      const win = window as unknown as { __ROADBLOCKS__?: unknown; __BLOX__?: unknown };
      if (win.__ROADBLOCKS__ === this.debugApi) delete win.__ROADBLOCKS__;
      if (win.__BLOX__ === this.debugApi) delete win.__BLOX__;
    }
    this.debugApi = null;
    cancelAnimationFrame(this.rafId);
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock?.();
    }
    this.keys.clear();
    this.guiLayer?.destroy();
    this.guiLayer = null;
    this.net.disconnectAll();
    this.renderer?.dispose();
    this.renderer = null;
    this.sound.stopAll();
    this.customSfxPlayer.dispose();
    this.world.physicsBackend?.dispose();
    this.world.physicsBackend = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisChange);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
  }
}
