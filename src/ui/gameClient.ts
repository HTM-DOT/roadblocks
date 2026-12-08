// Seamless In-Page 3D Game Client & Classic Esc Platform Menu.
// Mounts BloxGameEngine cleanly into a full-screen overlay, manages classic HUD chrome,
// Esc Menu (Resume / Players / Settings / Reset / Leave Game), Crossroads Teleport Prompt,
// host server beaconing, and guaranteed zero-leak teardown on Leave Game.

import { BloxGameEngine, type AppPhase, type ChatMessage, type HudBridge } from '../engine/game';
import {
  WorldState,
  MAX_PLAYERS,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  MODE_TOOLS,
  DISASTER_NAMES,
  DISASTER_META,
  DISASTER_EVENT_META,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_GRACE,
  DISASTER_PHASE_ACTIVE,
  EVENT_NONE,
  EVENT_DOUBLE_DISASTER,
  TOOL_SWORD,
  TOOL_ROCKET,
  TOOL_SLINGSHOT,
  TOOL_BOMB,
  TOOL_SNOWBALL,
  TOOL_CUSTOM_BASE,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  BTN_INTERACT,
} from '../engine/physics';
import { projectWorldToScreen } from '../engine/math';
import { DISASTER_MAPS } from '../engine/maps';
import { PLACE_BY_ID, PLACE_BY_MODE, type PlaceId } from '../platform/places';
import { platformApi } from '../platform/api';
import { unpackBricks, type PublishedPlaceRecord } from '../../server/types';
import { store } from '../platform/store';
import type { DiscoveredServer, ServerDiscovery } from '../platform/discovery';
import { BRICK_PALETTE } from '../engine/avatar';
import { uiIcon, type UiIconName } from './uiIcons';
import { rbConfirm, trapModalFocus } from './rbDialog';
import type { BusName } from '../engine/audio';

interface HudAdvancedPrefs {
  fov: number;
  invertY: boolean;
  shadowQuality: 'off' | 'low' | 'medium' | 'high';
  busVolumes: Record<BusName, number>;
}

const HUD_PREFS_KEY = 'roadblocks_hud_advanced_prefs_v1';

function readHudPrefs(): HudAdvancedPrefs {
  const def: HudAdvancedPrefs = {
    fov: 70,
    invertY: false,
    shadowQuality: 'high',
    busVolumes: { sfx: 1, ui: 1, music: 1, ambient: 1 },
  };
  try {
    const raw = localStorage.getItem(HUD_PREFS_KEY);
    if (!raw) return def;
    const p = JSON.parse(raw);
    return {
      fov: typeof p.fov === 'number' && Number.isFinite(p.fov) ? Math.max(55, Math.min(100, Math.round(p.fov))) : 70,
      invertY: !!p.invertY,
      shadowQuality: p.shadowQuality === 'off' || p.shadowQuality === 'low' || p.shadowQuality === 'medium' || p.shadowQuality === 'high' ? p.shadowQuality : 'high',
      busVolumes: {
        sfx: typeof p.busVolumes?.sfx === 'number' ? Math.max(0, Math.min(1, p.busVolumes.sfx)) : 1,
        ui: typeof p.busVolumes?.ui === 'number' ? Math.max(0, Math.min(1, p.busVolumes.ui)) : 1,
        music: typeof p.busVolumes?.music === 'number' ? Math.max(0, Math.min(1, p.busVolumes.music)) : 1,
        ambient: typeof p.busVolumes?.ambient === 'number' ? Math.max(0, Math.min(1, p.busVolumes.ambient)) : 1,
      },
    };
  } catch {
    return def;
  }
}

function writeHudPrefs(prefs: HudAdvancedPrefs): void {
  try { localStorage.setItem(HUD_PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

type Bloco1EngineHooks = {
  setFov?: (deg: number) => void;
  fov?: number;
  setInvertY?: (inv: boolean) => void;
  invertY?: boolean;
  setShadowQuality?: (q: 'off' | 'low' | 'medium' | 'high') => void;
  shadowQuality?: 'off' | 'low' | 'medium' | 'high';
  adjustCameraZoom?: (delta: number) => void;
  cycleSpectateTarget?: (dir: -1 | 1) => void;
  getSpectateTargetName?: () => string | null;
  spectateSlot?: number;
  kickPlayer?: (slot: number, name: string) => void;
  isHost?: boolean;
};

export interface LaunchRequest {
  placeId: string;
  mode: 'solo' | 'host' | 'join-tab' | 'join-lan' | 'join-webrtc' | 'ws-host' | 'ws-join';
  serverName?: string;
  maxPlayers?: number;
  botCount?: number;
  isPrivate?: boolean;
  roomCode?: string;
  targetServer?: DiscoveredServer;
  wsServerId?: string;
  webrtcOffer?: string;
  customPlace?: PublishedPlaceRecord;
  isStudioTest?: boolean;
}

export interface SessionSummary {
  placeId: string;
  earnedTix: number;
  earnedBux: number;
  newBadges: string[];
}

const TOOL_ICON: Record<number, UiIconName> = {
  [TOOL_SWORD]: 'sword',
  [TOOL_ROCKET]: 'rocket',
  [TOOL_SLINGSHOT]: 'slingshot',
  [TOOL_BOMB]: 'bomb',
  [TOOL_SNOWBALL]: 'snowball',
};

function toolSvg(toolId: number): string {
  const name = TOOL_ICON[toolId];
  return name ? uiIcon(name, 'w-6 h-6 sm:w-8 sm:h-8') : '';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function contrastTextForHex(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#ffffff';
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.5 ? '#111827' : '#ffffff';
}

export class InPageGameClient implements HudBridge {
  public readonly engine: BloxGameEngine;
  public currentPlaceId: string;

  private container: HTMLElement;
  private discovery: ServerDiscovery;
  private onLeave: (summary: SessionSummary) => void;
  private onSwitchPlace: (targetPlaceId: string) => void;
  private onAsyncSessionReward?: (summary: SessionSummary) => void;

  private req: LaunchRequest;
  private serverId = '';
  private roomCode = '';
  private disposed = false;

  // Session counters for Tix/Roadbux/Badge awards
  private sessionKos = 0;
  private sessionWins = 0;
  private sessionRounds = 0;
  private sessionChat = false;
  private sessionObbyBest: number | undefined = undefined;

  // DOM refs
  private canvas!: HTMLCanvasElement;
  private crosshairEl!: HTMLElement;
  private announceEl!: HTMLElement;
  private announceTimer = 0;
  private disasterAlertTimer = 0;
  private disasterAlertActive = false;
  private disasterPhaseEl!: HTMLElement;
  private disasterEventEl!: HTMLElement;
  private disasterCardEl!: HTMLElement;
  private spectatorPillEl!: HTMLElement;
  private netBannerEl!: HTMLElement;
  private damageVignetteEl!: HTMLElement;
  private readonly reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
  private localDeathStartMs = 0;
  private lastLocalAlive = 1;
  private lastClientDisasterKey = '';
  private lastDisasterKey = '';
  private modeTitleEl!: HTMLElement;
  private timerEl!: HTMLElement;
  private disasterEl!: HTMLElement;
  private scriptHudEl!: HTMLElement;
  private scriptDebugEl: HTMLElement | null = null;
  private perfHudEl!: HTMLElement;
  private shiftBtn!: HTMLButtonElement;
  private audioBtn!: HTMLButtonElement;

  private chatWrap!: HTMLElement;
  private chatListEl!: HTMLElement;
  private chatForm!: HTMLFormElement;
  private chatInput!: HTMLInputElement;
  private chatMessages: ChatMessage[] = [];

  private lbWrap!: HTMLElement;
  private lbBody!: HTMLElement;
  private lbVisible = typeof window !== 'undefined' ? window.innerWidth >= 640 : true;
  private lastLbKey = '';

  private hotbarEl!: HTMLElement;
  private hpFillEl!: HTMLElement;
  private hpGhostEl!: HTMLElement;
  private hpTextEl!: HTMLElement;
  private lastHotbarKey = '';
  private lastDsKey = '';
  private lastCrosshairVisible = false;
  private dsPanelEl: HTMLElement | null = null;
  private dsBodyEl: HTMLElement | null = null;

  // Classic Esc Platform Menu
  private menuOverlay!: HTMLElement;
  private menuTab: 'main' | 'players' | 'settings' = 'main';
  private menuBodyEl!: HTMLElement;

  // Crossroads Teleport Prompt
  private teleportOverlay!: HTMLElement;
  private teleportTitleEl!: HTMLElement;
  private pendingTeleportPlace: string | null = null;

  // Loading / Connection Error Overlay & Desktop Camera Hint
  private loadingOverlayEl!: HTMLElement;
  private loadingHeadingEl!: HTMLElement;
  private loadingStatusEl!: HTMLElement;
  private loadingErrorEl!: HTMLElement;
  private loadingActionsEl!: HTMLElement;
  private camHintEl!: HTMLElement;
  private camHintTimer = 0;
  private copyCodeTimer = 0;
  private rendererInitialized = false;
  private releaseMenuFocusTrap: (() => void) | null = null;
  private releaseTeleportFocusTrap: (() => void) | null = null;
  private releaseLoadingFocusTrap: (() => void) | null = null;
  private chatToggleBtn: HTMLButtonElement | null = null;
  private chatBodyEl: HTMLElement | null = null;

  // Pooled 3D labels
  private readonly labelNodes: HTMLElement[] = [];
  private readonly labelNameEls: HTMLElement[] = [];
  private readonly labelSpeechEls: HTMLElement[] = [];
  private readonly portalNodes: HTMLElement[] = [];
  private promptBadgeEl!: HTMLButtonElement;
  private promptBadgeTextEl!: HTMLElement;
  private clickBadgeEl!: HTMLElement;
  private clickBadgeTextEl!: HTMLElement;
  private touchHudEl!: HTMLElement;
  private touchInteractBtn!: HTMLButtonElement;
  private touchShiftBtn: HTMLButtonElement | null = null;
  private touchAimBtn: HTMLButtonElement | null = null;
  private touchEnabled = false;
  private lastPersistedShiftLock = false;
  private lastPersistedMuted = false;
  private joyTouchId: number | null = null;
  private camTouchId: number | null = null;
  private camTouchLastX = 0;
  private camTouchLastY = 0;
  private pinchDist = 0;
  private chatCollapsed = false;
  private mutedChatPlayers = new Set<string>();
  private hudPrefs: HudAdvancedPrefs = readHudPrefs();
  private lastCooldownRatio = 0;
  private lastCooldownPeak = 0;
  private joyCenterX = 0;
  private joyCenterY = 0;
  private joyKnobEl: HTMLElement | null = null;
  private onCanvasTouchStart!: (e: TouchEvent) => void;
  private onCanvasTouchMove!: (e: TouchEvent) => void;
  private onCanvasTouchEnd!: (e: TouchEvent) => void;
  private readonly projScratch = new Float32Array(3);

  private perfTickTimer = 0;
  private globalKeyHandler: (e: KeyboardEvent) => void;

  constructor(
    mountParent: HTMLElement,
    req: LaunchRequest,
    discovery: ServerDiscovery,
    onLeave: (summary: SessionSummary) => void,
    onSwitchPlace: (targetPlaceId: string) => void,
    onAsyncSessionReward?: (summary: SessionSummary) => void
  ) {
    this.req = req;
    this.currentPlaceId = req.placeId;
    this.discovery = discovery;
    this.onLeave = onLeave;
    this.onSwitchPlace = onSwitchPlace;
    this.onAsyncSessionReward = onAsyncSessionReward;

    this.container = document.createElement('div');
    this.container.id = 'blox-game-client';
    this.container.className = 'fixed inset-0 z-[55] bg-[#1b2430] text-white overflow-hidden select-none';
    mountParent.appendChild(this.container);
    document.body.dataset.mode = 'game';

    this.buildDOM();

    const prof = store.get();
    const officialPlace = PLACE_BY_ID[req.placeId as PlaceId];
    const botCount = (req.mode.startsWith('join') || req.mode === 'ws-join' || req.mode === 'ws-host') ? 0 : (req.botCount ?? officialPlace?.defaultBots ?? 3);

    this.engine = new BloxGameEngine(this.canvas, this, {
      initialMode: officialPlace ? officialPlace.mode : 0,
      botCount,
      localName: platformApi.getActiveUsername(),
      localAvatar: platformApi.getActiveAvatar(),
      localCustomTShirt: platformApi.getActiveCustomTShirtPixels(),
      customPlace: req.customPlace ? { title: req.customPlace.title, bricks: req.customPlace.packedBricks ? unpackBricks(req.customPlace.packedBricks) : (req.customPlace.bricks || []), tools: req.customPlace.tools, scripts: req.customPlace.scripts, customSfx: req.customPlace.customSfx, customTools: req.customPlace.customTools, customGui: req.customPlace.customGui, customAnimations: req.customPlace.customAnimations, joints: req.customPlace.joints, teams: req.customPlace.teams, killPlaneY: req.customPlace.killPlaneY, corridor: !!req.customPlace.corridor } : undefined,
      onScriptLog: (line) => this.appendScriptLog(line),
      playtestDataStore: !!req.isStudioTest || (!(req.mode === 'ws-join' || req.mode === 'ws-host') && !!req.customPlace),
      playtestPersistPlaceId: !(req.mode === 'ws-join' || req.mode === 'ws-host') && !!req.customPlace && !req.isStudioTest ? req.placeId : null,
      onCrosshairFrame: (x, y, _freeCursor, overEnemy, visible) => this.updateCrosshairFrame(x, y, overEnemy, visible),
      qualityScale: prof.settings.qualityScale,
      volume: prof.settings.volume,
      shiftLock: prof.settings.shiftLock,
      mouseSensitivity: prof.settings.mouseSensitivity ?? 1,
      onPortalPrompt: (target: string | number) => {
        const targetId = typeof target === 'number' ? PLACE_BY_MODE[target]?.id : String(target || '').trim();
        if (!targetId || targetId === this.currentPlaceId) return;
        this.showTeleportPrompt(targetId);
      },
      onAwardBadge: (badgeId: string) => {
        if (platformApi.isOnlineMode()) return;
        const official = PLACE_BY_ID[this.currentPlaceId as PlaceId];
        if (!official) return;
        const awarded = store.awardBadge(official.id, badgeId);
        if (awarded) {
          this.onAnnouncement(`Badge Unlocked: ${awarded.name} (+${awarded.rewardTix} Tix, +${awarded.rewardBux} R$)`);
        }
      },
      onSessionEvent: (ev) => {
        if (ev.type === 'ko') this.sessionKos++;
        else if (ev.type === 'win') {
          this.sessionWins++;
          this.sessionRounds++;
          if (ev.obbySec && (!this.sessionObbyBest || ev.obbySec < this.sessionObbyBest)) {
            this.sessionObbyBest = ev.obbySec;
          }
        } else if (ev.type === 'round') this.sessionRounds++;
        else if (ev.type === 'chat') this.sessionChat = true;
      },
      onHasGamepass: (passId: string) => platformApi.ownsGamepass(passId, this.currentPlaceId),
      onPlayersChanged: () => this.syncHostBeacon(),
      onCanvasReplaced: (nextCanvas) => this.rebindCanvasTouch(nextCanvas),
    });

    if (prof.settings.muted === true) {
      this.engine.sound.setMuted(true);
      this.audioBtn.textContent = 'SFX Off';
    }
    this.lastPersistedShiftLock = this.engine.shiftLock;
    this.lastPersistedMuted = this.engine.sound.isMuted();
    this.applyAdvancedPrefs();

    this.globalKeyHandler = (e: KeyboardEvent) => {
      if (this.disposed) return;
      const active = document.activeElement;
      if (active === this.chatInput) {
        if (e.code === 'Escape') {
          this.chatInput.blur();
          this.engine.setChatFocused(false);
        }
        return;
      }
      if (e.key === '/' && this.engine.phase === 'playing') {
        e.preventDefault();
        if (this.chatCollapsed) this.setChatCollapsed(false);
        this.chatInput.focus();
      } else if (e.code === 'Tab' && this.engine.phase === 'playing') {
        e.preventDefault();
        this.lbVisible = !this.lbVisible;
        this.syncLeaderboardVisibility();
      }
    };
    window.addEventListener('keydown', this.globalKeyHandler);
    window.addEventListener('blur', this.resetTouchTracking);
    this.wireActions();
  }

  private releaseLoadingErrorFocusTrap(): void {
    this.releaseLoadingFocusTrap?.();
    this.releaseLoadingFocusTrap = null;
  }

  private showLoadingOverlay(heading: string, status: string): void {
    if (this.disposed || !this.loadingOverlayEl) return;
    this.releaseLoadingErrorFocusTrap();
    this.loadingOverlayEl.setAttribute('role', 'status');
    this.loadingOverlayEl.removeAttribute('aria-modal');
    this.loadingHeadingEl.textContent = heading;
    this.loadingStatusEl.textContent = status;
    this.loadingErrorEl.classList.add('hidden');
    this.loadingErrorEl.textContent = '';
    this.loadingActionsEl.classList.add('hidden');
    this.loadingOverlayEl.classList.remove('hidden');
  }

  private showLoadingError(message: string): void {
    if (this.disposed || !this.loadingOverlayEl) return;
    this.loadingOverlayEl.setAttribute('role', 'alertdialog');
    this.loadingOverlayEl.setAttribute('aria-modal', 'true');
    this.loadingHeadingEl.textContent = 'Connection Failed';
    this.loadingStatusEl.textContent = 'Could not launch this game session.';
    this.loadingErrorEl.textContent = message || 'Unexpected error while connecting.';
    this.loadingErrorEl.classList.remove('hidden');
    this.loadingActionsEl.classList.remove('hidden');
    this.loadingOverlayEl.classList.remove('hidden');
    this.releaseLoadingErrorFocusTrap();
    this.releaseLoadingFocusTrap = trapModalFocus(this.loadingOverlayEl, {
      onEscape: () => this.leaveGame(),
      restoreFocusTo: this.canvas,
      blockBackgroundKeys: true,
    });
  }

  private hideLoadingOverlay(): void {
    this.releaseLoadingErrorFocusTrap();
    if (this.loadingOverlayEl) {
      this.loadingOverlayEl.setAttribute('role', 'status');
      this.loadingOverlayEl.removeAttribute('aria-modal');
      this.loadingOverlayEl.classList.add('hidden');
    }
  }

  private showDesktopCameraHint(): void {
    if (this.disposed || this.touchEnabled || !this.camHintEl) return;
    this.camHintEl.classList.remove('hidden');
    window.clearTimeout(this.camHintTimer);
    this.camHintTimer = window.setTimeout(() => {
      this.camHintEl?.classList.add('hidden');
    }, 6500);
  }

  public async start(): Promise<void> {
    this.showLoadingOverlay('Loading Place', 'Loading world...');
    try {
      if (!this.rendererInitialized) {
        await this.engine.initRenderer();
        if (this.disposed) return;
        this.rendererInitialized = true;
      }
      const prof = store.get();
      const place = PLACE_BY_ID[this.currentPlaceId as PlaceId];
      const placeTitle = this.req.customPlace?.title || place?.title || this.currentPlaceId;
      const uname = platformApi.getActiveUsername();
      const uav = platformApi.getActiveAvatar();
      const uCustom = platformApi.getActiveCustomTShirtPixels();
      if (place || platformApi.isOfflineMode()) store.recordVisit(this.currentPlaceId);
      platformApi.visitPlace(this.currentPlaceId);

      this.roomCode = (this.req.roomCode || Math.random().toString(36).slice(2, 6)).toUpperCase();
      this.serverId = 'srv-' + this.roomCode + '-' + Math.random().toString(36).slice(2, 6);

      if (this.req.mode === 'ws-host' || this.req.mode === 'ws-join') {
        this.showLoadingOverlay('Connecting', 'Connecting to server...');
        const ws = await platformApi.waitForWebSocket(5000);
        if (this.disposed) return;
        const roomRes = this.req.mode === 'ws-host'
          ? await platformApi.createOrJoinWsRoom('create_room', {
              placeId: this.currentPlaceId,
              placeTitle,
              serverName: this.req.serverName || `${uname}'s ${place?.shortTitle || placeTitle}`,
              maxPlayers: this.req.maxPlayers || 8,
              isPrivate: !!this.req.isPrivate,
            })
          : await platformApi.createOrJoinWsRoom('join_room', {
              serverId: this.req.wsServerId,
            });
        if (this.disposed) {
          platformApi.clearActiveRoomSession();
          platformApi.setRoomHandlers(null, null);
          platformApi.sendWsJson({ type: 'leave_room' });
          return;
        }
        this.serverId = roomRes.serverId;
        this.roomCode = roomRes.serverId.slice(-4).toUpperCase();
        this.engine.net.attachWebSocketRoom(ws, roomRes.isHost, roomRes.slot, uname, uav, uCustom);
        platformApi.setRoomHandlers(
          (ab) => this.engine.net.handleWebSocketBinary(ab),
          (ev) => {
            if (ev.type === 'host_migrated' && ev.isHost) {
              this.engine.net.promoteToWebSocketHost();
              this.onAnnouncement('Host migrated — you are now the room host!');
            } else if (ev.type === 'ws_disconnected') {
              this.engine.net.statusText = 'Reconnecting...';
              this.showNetBanner('disconnected', 'Connection interrupted — reconnecting...');
              if (this.engine.phase === 'paused') this.renderMenuBody();
            } else if (ev.type === 'ws_reconnected' && ev.ws) {
              this.hideNetBanner();
              this.engine.net.rebindWebSocket(ev.ws as WebSocket, typeof ev.slot === 'number' ? ev.slot : undefined);
              this.onAnnouncement('Reconnected to Online Server!');
              if (this.engine.phase === 'paused') this.renderMenuBody();
            } else if (ev.type === 'room_error' || ev.type === 'kicked') {
              const rawMsg = typeof ev.message === 'string' && ev.message.trim()
                ? ev.message.trim()
                : (typeof ev.error === 'string' && ev.error.trim()
                  ? ev.error.trim()
                  : (ev.type === 'kicked' ? 'You were removed from this server.' : 'Connection to this room was lost.'));
              this.engine.net.statusText = ev.type === 'kicked' ? 'Disconnected (Removed)' : 'Disconnected (Room Error)';
              this.showNetBanner(ev.type === 'kicked' ? 'kicked' : 'error', rawMsg);
              if (this.engine.phase === 'paused') this.renderMenuBody();
            }
          }
        );
      } else if (this.req.mode === 'host') {
        this.engine.net.startBroadcastHost(this.serverId);
        if (this.discovery.isLanConnected()) {
          this.engine.net.startLanDirectorySignaling(this.serverId, this.discovery.getLanUrl());
        }
        this.discovery.startHostingBeacon({
          serverId: this.serverId,
          placeId: this.currentPlaceId,
          serverName: this.req.serverName || `${uname}'s ${place?.shortTitle || placeTitle}`,
          hostName: uname,
          roomCode: this.roomCode,
          maxPlayers: this.req.maxPlayers || 8,
          players: this.engine.getRosterPlayers(),
          state: 'In Game',
          isPrivate: !!this.req.isPrivate,
        });
      } else if (this.req.mode === 'join-tab' && this.req.targetServer) {
        this.serverId = this.req.targetServer.serverId;
        this.roomCode = this.req.targetServer.roomCode;
        this.engine.net.joinBroadcastRoom(this.serverId, uname, 0, uav);
      } else if (this.req.mode === 'join-lan' && this.req.targetServer) {
        this.showLoadingOverlay('Connecting', 'Connecting to server...');
        this.serverId = this.req.targetServer.serverId;
        this.roomCode = this.req.targetServer.roomCode;
        await this.engine.net.joinLanDirectoryServer(
          this.serverId,
          this.discovery.getLanUrl(),
          uname,
          uav
        );
        if (this.disposed) return;
      }

      window.clearInterval(this.perfTickTimer);
      if (this.disposed) return;
      this.engine.startGame();
      this.perfTickTimer = window.setInterval(() => this.updatePerfHud(), 500);
      this.hideLoadingOverlay();
      this.updatePerfHud();
      this.showDesktopCameraHint();
    } catch (err) {
      if (this.disposed) return;
      this.showLoadingError((err as Error)?.message || 'Could not connect to the game server.');
    }
  }

  private syncHostBeacon(): void {
    if (this.req.mode !== 'host' || this.disposed) return;
    this.discovery.updateHostedServer({
      placeId: this.currentPlaceId,
      players: this.engine.getRosterPlayers(),
    });
  }

  private buildDOM(): void {
    const place = PLACE_BY_ID[this.currentPlaceId as PlaceId];
    const displayTitle = this.req.customPlace?.title || place?.title || this.currentPlaceId;
    this.container.innerHTML = `
      <div class="relative w-full h-full overflow-hidden">
        <canvas id="blox-canvas" data-testid="game-canvas" tabindex="0" class="block w-full h-full outline-none"></canvas>
        <div id="blox-labels" class="fixed inset-0 pointer-events-none z-10 overflow-hidden"></div>
        <div id="gc-gui-layer" class="fixed inset-0 pointer-events-none z-[15]"></div>
        <div id="gc-damage-vignette" class="fixed inset-0 pointer-events-none z-[18]" style="opacity:0;box-shadow:inset 0 0 64px 18px rgba(220,38,38,0.85);"></div>

        <!-- Shift-Lock / Weapon Aim Crosshair -->
        <div id="blox-crosshair" class="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-20 hidden transition-transform duration-75">
          <svg width="26" height="26" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="#000" stroke-width="1.2"/>
            <path d="M12 2V7M12 17V22M2 12H7M17 12H22" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
          </svg>
        </div>

        <!-- ClickDetector Hover Badge -->
        <div id="gc-click-hint" class="fixed top-0 left-0 z-[25] hidden px-2.5 py-1 hud-card text-[11px] font-bold flex items-center gap-1.5 pointer-events-none">
          <span class="px-1 py-0.5 rounded bg-rb-blue-dark border border-[#09264a] text-rb-tix font-mono text-rb-sm font-bold">CLICK</span>
          <span id="gc-click-text">Interact</span>
        </div>

        <!-- Classic In-Game Top Bar -->
        <div class="fixed top-0 left-0 right-0 h-10 hud-topbar px-2 sm:px-2.5 flex items-center justify-between gap-2 sm:gap-3 z-20">
          <div class="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 overflow-hidden">
            <button id="gc-btn-menu" type="button" tabindex="-1"
              class="rbx-btn-blue text-white text-xs font-bold px-2.5 py-1 rounded cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0">
              ${uiIcon('menu')}<span>Menu<span class="hidden min-[860px]:inline"> [Esc]</span></span>
            </button>
            <span class="hidden lg:inline-block font-bold tracking-wide text-xs bg-rb-brand text-white px-1.5 py-0.5 hud-tag whitespace-nowrap shrink-0">ROADBLOCKS</span>
            <span class="hidden lg:inline-block text-white/50 shrink-0">|</span>
            <span id="gc-mode" class="text-xs sm:text-sm font-bold text-white truncate min-w-[4rem]">${escapeHtml(displayTitle)}</span>
            <span class="hidden sm:inline-block text-white/50 shrink-0">·</span>
            <span id="gc-timer" class="text-xs sm:text-sm font-mono font-bold text-rb-tix tabular-nums whitespace-nowrap shrink-0">0:00</span>
            <span id="gc-disaster-phase" class="hidden text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 hud-tag whitespace-nowrap shrink-0"></span>
            <span id="gc-disaster" class="hidden text-xs font-bold text-white bg-rb-warning hud-tag px-1.5 py-0.5 truncate max-w-[110px] sm:max-w-[180px] min-w-0"></span>
            <span id="gc-disaster-event" class="hidden text-[11px] font-bold text-white bg-rb-warning hud-tag px-1.5 py-0.5 truncate max-w-[110px] sm:max-w-[180px] min-w-0">${uiIcon('star', 'w-3.5 h-3.5 mr-1')}<span></span></span>
            <span id="gc-script-hud" class="hidden text-xs font-bold text-white bg-rb-navy hud-tag px-2 py-0.5 truncate max-w-[110px] sm:max-w-[180px] min-w-0"></span>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <span id="gc-perf" class="hidden text-[11px] font-mono bg-rb-navy hud-tag px-2 py-0.5 text-[#bbf7d0] whitespace-nowrap max-w-[120px] min-[860px]:max-w-none truncate"></span>
            <button id="gc-lb-toggle" type="button" tabindex="-1" class="sm:hidden classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer whitespace-nowrap" aria-label="Toggle Players">Players</button>
            <button id="gc-shiftlock" type="button" tabindex="-1" class="hidden min-[860px]:inline-flex items-center classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer whitespace-nowrap">Shift-Lock</button>
            <button id="gc-audio" type="button" tabindex="-1" class="hidden min-[860px]:inline-flex items-center classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer whitespace-nowrap">SFX On</button>
            ${this.req.isStudioTest ? `<button id="gc-stop-test" type="button" tabindex="-1" class="rbx-btn-red text-white text-xs font-bold px-2.5 py-1 rounded cursor-pointer whitespace-nowrap">Stop<span class="hidden min-[860px]:inline"> Testing</span></button><button id="gc-ds-toggle" type="button" tabindex="-1" class="hidden lg:inline-flex items-center classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer whitespace-nowrap">DataStore</button><button id="gc-clear-test-data" type="button" tabindex="-1" class="hidden lg:inline-flex items-center classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer whitespace-nowrap">Clear Test Data</button>` : ""}<button id="gc-reset" type="button" tabindex="-1" class="classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer whitespace-nowrap">Reset<span class="hidden min-[860px]:inline"> [Shift+R]</span></button>
          </div>
        </div>

        <!-- Persistent Network Disconnect / Room Error Banner -->
        <div id="gc-net-banner" role="alert" class="fixed top-12 left-1/2 -translate-x-1/2 max-w-lg w-[calc(100vw-24px)] sm:w-auto hud-card px-3.5 py-2 text-xs font-bold hidden z-[35] flex flex-wrap items-center justify-center gap-2.5"></div>

        <!-- Center Top Announcement Banner -->
        <div id="gc-announce" role="status" aria-live="polite" class="fixed top-12 left-1/2 -translate-x-1/2 max-w-md text-center hud-card px-4 py-1.5 text-xs sm:text-sm font-bold hidden pointer-events-none z-30"></div>

        <!-- Natural Disaster Alert / Intermission Card -->
        <div id="gc-disaster-card" class="fixed top-[108px] left-1/2 -translate-x-1/2 w-[340px] max-w-[calc(100vw-24px)] hud-card px-3.5 py-2.5 text-center hidden pointer-events-none z-30"></div>

        <!-- Spectator in Lobby Pill -->
        <div id="gc-spectator-pill" class="fixed bottom-24 left-1/2 -translate-x-1/2 max-w-[calc(100vw-24px)] hud-card px-3 py-1 text-xs font-bold hidden pointer-events-auto z-20 flex items-center gap-2">
          <button id="gc-spec-prev" type="button" tabindex="-1" aria-label="Previous spectator target" class="hidden px-2 py-0.5 rounded bg-rb-navy hover:bg-rb-blue-dark border border-[#09264a] text-white cursor-pointer">&larr;</button>
          <span id="gc-spec-text" class="truncate"></span>
          <button id="gc-spec-next" type="button" tabindex="-1" aria-label="Next spectator target" class="hidden px-2 py-0.5 rounded bg-rb-navy hover:bg-rb-blue-dark border border-[#09264a] text-white cursor-pointer">&rarr;</button>
        </div>

        <!-- Brief Desktop Camera Hint -->
        <div id="gc-cam-hint" class="fixed bottom-24 left-1/2 -translate-x-1/2 max-w-[calc(100vw-24px)] hud-panel px-3 py-1 text-[11px] font-bold text-white/95 text-center leading-snug hidden pointer-events-none z-20 whitespace-normal sm:whitespace-nowrap">Hold RMB to orbit camera · Scroll to zoom · Shift for Shift-Lock</div>

        <!-- Top-Left Classic Chat Box -->
        <div id="gc-chat-wrap" class="fixed top-12 left-3 w-[min(210px,54vw)] sm:w-80 z-20">
          <div class="hud-panel overflow-hidden">
          <div class="px-2.5 py-1 hud-panel-cap flex items-center justify-between text-[11px] font-bold text-white hud-text-shadow">
            <span>Chat</span>
            <button id="gc-chat-toggle" type="button" tabindex="-1" aria-expanded="true" title="Collapse or expand chat" class="px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-white text-[10px] font-bold cursor-pointer">Hide</button>
          </div>
          <div id="gc-chat-body">
          <div id="gc-chat-list" role="log" aria-live="polite" aria-label="Chat messages" class="px-2.5 py-2 h-24 sm:h-32 overflow-y-auto text-xs space-y-1 hud-text-shadow"></div>
          <form id="gc-chat-form" class="flex bg-[#09264a]/70 border-t border-[#09264a]">
            <input id="gc-chat-input" type="text" maxlength="120" aria-label="Chat message" placeholder="Press / to chat..."
              class="flex-1 min-w-0 bg-transparent px-2.5 py-1.5 text-xs text-white placeholder-white/60 focus-visible:ring-2 focus-visible:ring-rb-tix focus-visible:ring-inset outline-none" />
            <button type="submit" tabindex="-1" class="px-2.5 py-1 text-xs font-bold text-rb-tix hover:text-white cursor-pointer">Send</button>
          </form>
          </div>
          </div>
        </div>

        <!-- Top-Right Classic Player Leaderboard -->
        <div id="gc-leaderboard" class="fixed top-[104px] sm:top-12 right-3 w-52 sm:w-56 hud-panel z-20">
          <div class="px-2.5 py-1.5 hud-panel-cap flex items-center justify-between text-[11px] font-bold text-white hud-text-shadow">
            <span>Players [Tab]</span>
            <span class="flex gap-3 tabular-nums"><span>Wins</span><span>KOs</span></span>
          </div>
          <div id="gc-lb-body" class="divide-y divide-white/15 text-xs max-h-56 overflow-y-auto"></div>
        </div>

        <!-- Bottom-Left Classic Health Bar -->
        <div id="gc-health-panel" class="fixed top-12 right-3 w-32 sm:top-auto sm:right-auto sm:bottom-4 sm:left-3 sm:w-52 hud-panel px-2.5 py-1.5 pointer-events-none z-20">
          <div class="flex items-center justify-between text-[11px] font-bold text-white hud-text-shadow mb-1">
            <span>Health</span>
            <span id="gc-hp-text" class="font-mono tabular-nums">100</span>
          </div>
          <div class="hud-hp-track">
            <div id="gc-hp-ghost" class="absolute inset-y-0 left-0 bg-[#ff5252] transition-[width] duration-300" style="width:100%"></div>
            <div id="gc-hp-fill" class="absolute inset-y-0 left-0 bg-[#2ecc40]" style="width:100%"></div>
            <div class="hud-hp-gloss"></div>
          </div>
        </div>

        ${this.req.isStudioTest ? `
        <div id="gc-ds-panel" class="fixed top-12 right-3 sm:right-60 w-72 max-w-[calc(100vw-24px)] max-h-72 overflow-y-auto hud-panel px-2.5 py-2 text-[11px] text-white z-[25] hidden">
          <div class="flex items-center justify-between gap-2 pb-1 mb-1.5 border-b border-white/20">
            <span class="font-bold text-rb-tix">Playtest DataStore</span>
            <label class="flex items-center gap-1 text-[11px] font-bold cursor-pointer">
              <input id="gc-ds-persist" type="checkbox" /> Persist
            </label>
          </div>
          <div id="gc-ds-body" class="space-y-2 font-mono text-[11px]"></div>
          <div class="pt-1.5 mt-1.5 border-t border-white/20 flex justify-end">
            <button id="gc-ds-clear-all" type="button" tabindex="-1" class="rbx-btn-red text-white text-[11px] font-bold px-2 py-0.5 rounded cursor-pointer">Clear All</button>
          </div>
        </div>
        <div id="gc-script-debug" class="fixed bottom-4 right-3 w-72 max-h-36 overflow-y-auto hud-panel px-2.5 py-1.5 text-[11px] font-mono text-[#dbeafe] z-20 hidden">
          <div class="font-bold text-rb-tix mb-0.5">Script Debug Console</div>
          <div id="gc-script-debug-lines" class="space-y-0.5"></div>
        </div>` : ''}
        <!-- Projected 3D ProximityPrompt [E] Badge -->
        <button id="gc-prompt-badge" type="button" tabindex="-1"
          class="fixed top-0 left-0 z-[25] hidden px-3 py-1.5 hud-card text-xs font-bold flex items-center gap-2 cursor-pointer active:translate-y-px">
          <span class="px-1.5 py-0.5 rounded bg-[#ffd426] border-2 border-[#7a4b00] text-[#3d2600] font-mono text-[11px] font-bold">E</span>
          <span id="gc-prompt-text">Interact</span>
        </button>

        <!-- Mobile Touch Controls HUD (auto-enabled on touch screens or via Settings) -->
        <div id="gc-touch-hud" class="fixed inset-0 pointer-events-none z-[25] hidden">
          <!-- Bottom-Left Virtual Analog Joystick -->
          <div id="gc-joy-zone" class="pointer-events-auto fixed bottom-20 left-5 w-32 h-32 rounded-full bg-black/35 border-2 border-white/25 flex items-center justify-center touch-none select-none">
            <div id="gc-joy-knob" class="w-12 h-12 rounded-full bg-white/75 border-2 border-white shadow-lg transition-transform duration-75"></div>
          </div>
          <!-- Bottom-Right Tactile Action Buttons -->
          <div id="gc-touch-actions" class="pointer-events-auto fixed bottom-20 right-5 flex flex-col items-end gap-2.5 touch-none select-none">
            <div class="flex items-center gap-1.5">
              <button id="gc-touch-zoom-out" type="button" aria-label="Zoom out" class="min-w-11 min-h-11 w-11 h-11 rounded-full bg-black/50 border-2 border-white/50 text-white text-sm font-bold shadow-lg active:translate-y-px flex items-center justify-center">&minus;</button>
              <button id="gc-touch-zoom-in" type="button" aria-label="Zoom in" class="min-w-11 min-h-11 w-11 h-11 rounded-full bg-black/50 border-2 border-white/50 text-white text-sm font-bold shadow-lg active:translate-y-px flex items-center justify-center">+</button>
              <button id="gc-touch-shiftlock" type="button" class="min-w-11 min-h-11 px-3 rounded-full bg-black/50 border-2 border-white/50 text-white text-[11px] font-bold shadow-lg active:translate-y-px flex items-center justify-center">SHIFT</button>
              <button id="gc-touch-aim" type="button" class="min-w-11 min-h-11 px-3 rounded-full bg-black/50 border-2 border-white/50 text-white text-[11px] font-bold shadow-lg active:translate-y-px flex items-center justify-center">AIM</button>
            </div>
            <button id="gc-t-interact" type="button" class="hidden px-3.5 py-2 rounded-full bg-[#ffd426] border-2 border-[#7a4b00] text-[#3d2600] text-xs font-bold shadow-lg active:translate-y-px">E · INTERACT</button>
            <div class="flex items-center gap-2.5">
              <button id="gc-t-lunge" type="button" class="w-14 h-14 rounded-full bg-[#853d04e6] border-2 border-white/50 text-white text-[11px] font-bold shadow-lg active:translate-y-px">LUNGE</button>
              <button id="gc-t-use" type="button" class="w-16 h-16 rounded-full bg-[#a31d14e6] border-2 border-white/50 text-white text-xs font-bold shadow-lg active:translate-y-px">USE</button>
            </div>
            <button id="gc-t-jump" type="button" class="w-20 h-20 rounded-full bg-[#125e22e6] border-2 border-white/60 text-white text-sm font-bold shadow-xl active:translate-y-px">JUMP</button>
          </div>
        </div>

        <!-- Bottom-Center 1-3 Tool Hotbar -->
        <div id="gc-hotbar" data-no-click-sound role="toolbar" aria-label="Tool hotbar" class="fixed bottom-4 left-1/2 -translate-x-1/2 max-w-[calc(100vw-16px)] overflow-x-auto flex items-end gap-2 px-1 z-[26] touch-manipulation select-none"></div>

        <!-- ESC / CLASSIC PLATFORM MENU OVERLAY -->
        <div id="gc-menu-overlay" role="dialog" aria-modal="true" aria-label="Game menu" class="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-4 hidden">
          <div class="w-full max-w-lg max-h-[90vh] flex flex-col rbx-panel overflow-hidden text-rb-text shadow-2xl">
            <div class="rbx-modal-header px-4 py-2.5 flex items-center justify-between shrink-0">
              <div class="flex items-center gap-2 min-w-0">
                <span class="font-bold text-sm tracking-wide text-white shrink-0">ROADBLOCKS MENU</span>
                <span class="text-xs text-blue-200 truncate">· ${escapeHtml(displayTitle)}</span>
              </div>
              <button id="gc-menu-x" type="button" class="text-xs text-blue-100 hover:text-white font-bold cursor-pointer shrink-0">Close [Esc]</button>
            </div>
            <div class="rbx-tab-strip bg-rb-surface-2 shrink-0" role="tablist" aria-label="Game menu sections">
              <button data-mtab="main" type="button" role="tab" aria-selected="true" class="gc-mtab rbx-tab-btn rbx-tab-btn-active flex-1">Game Menu</button>
              <button data-mtab="players" type="button" role="tab" aria-selected="false" class="gc-mtab rbx-tab-btn flex-1">Players</button>
              <button data-mtab="settings" type="button" role="tab" aria-selected="false" class="gc-mtab rbx-tab-btn flex-1">Settings</button>
            </div>
            <div id="gc-menu-body" role="tabpanel" class="p-4 overflow-y-auto flex-1 min-h-0"></div>
          </div>
        </div>

        <!-- CROSSROADS TELEPORT PROMPT -->
        <div id="gc-teleport-overlay" role="dialog" aria-modal="true" aria-label="Place teleporter" class="fixed inset-0 z-40 bg-black/55 flex items-center justify-center p-4 hidden">
          <div class="w-full max-w-sm rbx-panel text-rb-text shadow-2xl overflow-hidden">
            <div class="rbx-modal-header text-white px-4 py-2 font-bold text-sm">Place Teleporter</div>
            <div class="p-5 text-center">
              <div id="gc-tp-title" class="font-bold text-base mb-2">Teleport to Doomspire Brickbattle?</div>
              <p class="text-xs text-[#526072] mb-4">You will leave Crossroads and launch directly into the selected Place.</p>
              <div class="flex justify-center gap-2.5">
                <button id="gc-tp-confirm" type="button" class="rbx-btn-play px-5 py-2 rounded text-sm">Teleport</button>
                <button id="gc-tp-cancel" type="button" class="rbx-btn-grey px-5 py-2 rounded text-sm">Cancel</button>
              </div>
            </div>
          </div>
        </div>

        <!-- LOADING / CONNECTION STATUS OVERLAY -->
        <div id="gc-loading-overlay" role="status" aria-live="polite" class="fixed inset-0 z-[45] bg-[#132238]/90 flex items-center justify-center p-4 hidden">
          <div class="w-full max-w-sm rbx-panel text-rb-text shadow-2xl overflow-hidden">
            <div class="rbx-modal-header text-white px-4 py-2 font-bold text-sm flex items-center justify-between gap-2">
              <span id="gc-loading-heading">Loading Place</span>
              <span class="text-xs text-blue-200 truncate max-w-[160px]">${escapeHtml(displayTitle)}</span>
            </div>
            <div class="p-5 text-center space-y-3">
              <p id="gc-loading-status" class="text-sm font-bold text-rb-text">Loading world...</p>
              <p id="gc-loading-error" class="hidden text-xs font-bold text-[#991b1b] bg-[#fef2f2] border border-[#fecaca] rounded px-3 py-2"></p>
              <div id="gc-loading-actions" class="hidden flex justify-center gap-2.5 pt-1">
                <button id="gc-loading-retry" type="button" class="rbx-btn-blue px-4 py-1.5 rounded text-xs font-bold cursor-pointer">Retry</button>
                <button id="gc-loading-leave" type="button" class="rbx-btn-red px-4 py-1.5 rounded text-xs font-bold cursor-pointer">Return to Portal</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.canvas = this.container.querySelector('#blox-canvas') as HTMLCanvasElement;
    this.promptBadgeEl = this.container.querySelector('#gc-prompt-badge') as HTMLButtonElement;
    this.promptBadgeTextEl = this.container.querySelector('#gc-prompt-text') as HTMLElement;
    this.clickBadgeEl = this.container.querySelector('#gc-click-hint') as HTMLElement;
    this.clickBadgeTextEl = this.container.querySelector('#gc-click-text') as HTMLElement;
    this.touchHudEl = this.container.querySelector('#gc-touch-hud') as HTMLElement;
    this.touchInteractBtn = this.container.querySelector('#gc-t-interact') as HTMLButtonElement;
    this.touchShiftBtn = this.container.querySelector('#gc-touch-shiftlock');
    this.touchAimBtn = this.container.querySelector('#gc-touch-aim');
    const savedTouch = store.get().settings.touchControls;
    this.touchEnabled = typeof savedTouch === 'boolean'
      ? savedTouch
      : (typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0));
    this.touchHudEl.classList.toggle('hidden', !this.touchEnabled);
    this.container.classList.toggle('is-touch-hud', this.touchEnabled);
    this.crosshairEl = this.container.querySelector('#blox-crosshair') as HTMLElement;
    this.announceEl = this.container.querySelector('#gc-announce') as HTMLElement;
    this.modeTitleEl = this.container.querySelector('#gc-mode') as HTMLElement;
    this.timerEl = this.container.querySelector('#gc-timer') as HTMLElement;
    this.disasterEl = this.container.querySelector('#gc-disaster') as HTMLElement;
    this.disasterPhaseEl = this.container.querySelector('#gc-disaster-phase') as HTMLElement;
    this.disasterEventEl = this.container.querySelector('#gc-disaster-event') as HTMLElement;
    this.disasterCardEl = this.container.querySelector('#gc-disaster-card') as HTMLElement;
    this.spectatorPillEl = this.container.querySelector('#gc-spectator-pill') as HTMLElement;
    this.netBannerEl = this.container.querySelector('#gc-net-banner') as HTMLElement;
    this.damageVignetteEl = this.container.querySelector('#gc-damage-vignette') as HTMLElement;
    this.scriptHudEl = this.container.querySelector('#gc-script-hud') as HTMLElement;
    this.scriptDebugEl = this.container.querySelector('#gc-script-debug');
    this.perfHudEl = this.container.querySelector('#gc-perf') as HTMLElement;
    this.shiftBtn = this.container.querySelector('#gc-shiftlock') as HTMLButtonElement;
    this.audioBtn = this.container.querySelector('#gc-audio') as HTMLButtonElement;

    this.chatWrap = this.container.querySelector('#gc-chat-wrap') as HTMLElement;
    this.chatListEl = this.container.querySelector('#gc-chat-list') as HTMLElement;
    this.chatForm = this.container.querySelector('#gc-chat-form') as HTMLFormElement;
    this.chatInput = this.container.querySelector('#gc-chat-input') as HTMLInputElement;
    this.chatToggleBtn = this.container.querySelector('#gc-chat-toggle') as HTMLButtonElement | null;
    this.chatBodyEl = this.container.querySelector('#gc-chat-body') as HTMLElement | null;
    const isCompactViewport = typeof window !== 'undefined' && (window.innerHeight <= 500 || window.innerWidth <= 400);
    if (this.touchEnabled && isCompactViewport) {
      this.setChatCollapsed(true);
      this.lbVisible = false;
    }
    this.lbWrap = this.container.querySelector('#gc-leaderboard') as HTMLElement;
    this.syncLeaderboardVisibility();
    this.lbBody = this.container.querySelector('#gc-lb-body') as HTMLElement;
    this.hotbarEl = this.container.querySelector('#gc-hotbar') as HTMLElement;
    this.hpFillEl = this.container.querySelector('#gc-hp-fill') as HTMLElement;
    this.hpGhostEl = this.container.querySelector('#gc-hp-ghost') as HTMLElement;
    this.hpTextEl = this.container.querySelector('#gc-hp-text') as HTMLElement;

    this.menuOverlay = this.container.querySelector('#gc-menu-overlay') as HTMLElement;
    this.menuBodyEl = this.container.querySelector('#gc-menu-body') as HTMLElement;
    this.teleportOverlay = this.container.querySelector('#gc-teleport-overlay') as HTMLElement;
    this.teleportTitleEl = this.container.querySelector('#gc-tp-title') as HTMLElement;
    this.loadingOverlayEl = this.container.querySelector('#gc-loading-overlay') as HTMLElement;
    this.loadingHeadingEl = this.container.querySelector('#gc-loading-heading') as HTMLElement;
    this.loadingStatusEl = this.container.querySelector('#gc-loading-status') as HTMLElement;
    this.loadingErrorEl = this.container.querySelector('#gc-loading-error') as HTMLElement;
    this.loadingActionsEl = this.container.querySelector('#gc-loading-actions') as HTMLElement;
    this.camHintEl = this.container.querySelector('#gc-cam-hint') as HTMLElement;

    // Pooled 3D floating nametags & speech bubbles
    const labelsHost = this.container.querySelector('#blox-labels') as HTMLElement;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const wrap = document.createElement('div');
      wrap.className = 'nametag-label hidden flex flex-col items-center';
      const speech = document.createElement('div');
      speech.className = 'speech-bubble px-2 py-0.5 text-[11px] font-bold mb-1 max-w-[180px] truncate hidden';
      const name = document.createElement('div');
      name.className = 'px-1 text-[12px] font-bold text-white hud-text-shadow whitespace-nowrap';
      wrap.appendChild(speech);
      wrap.appendChild(name);
      labelsHost.appendChild(wrap);
      this.labelNodes.push(wrap);
      this.labelSpeechEls.push(speech);
      this.labelNameEls.push(name);
    }

    // 5 Crossroads Teleporter Signs
    const portalTitles = ['Mega Fun Obby', 'SFOTH', 'Doomspire', 'Disaster Island', 'Spleef Arena'];
    for (let i = 0; i < 5; i++) {
      const sign = document.createElement('div');
      sign.className = 'nametag-label hidden px-2 py-0.5 hud-card text-[11px] font-bold whitespace-nowrap';
      sign.textContent = portalTitles[i];
      labelsHost.appendChild(sign);
      this.portalNodes.push(sign);
    }
  }

  private setChatCollapsed(collapsed: boolean): void {
    this.chatCollapsed = collapsed;
    this.chatBodyEl?.classList.toggle('hidden', collapsed);
    if (this.chatToggleBtn) {
      this.chatToggleBtn.textContent = collapsed ? 'Show' : 'Hide';
      this.chatToggleBtn.setAttribute('aria-expanded', String(!collapsed));
    }
  }

  private syncLeaderboardVisibility(): void {
    this.lbWrap.classList.toggle('hidden', !this.lbVisible);
    this.chatWrap?.classList.toggle('max-sm:hidden', this.lbVisible);
  }

  private wireActions(): void {
    this.container.querySelector('#gc-btn-menu')?.addEventListener('click', () => {
      this.engine.setPhase(this.engine.phase === 'paused' ? 'playing' : 'paused');
    });
    this.container.querySelector('#gc-menu-x')?.addEventListener('click', () => {
      this.engine.setPhase('playing');
    });
    this.container.querySelector('#gc-lb-toggle')?.addEventListener('click', () => {
      this.lbVisible = !this.lbVisible;
      this.syncLeaderboardVisibility();
    });
    this.shiftBtn.addEventListener('click', () => {
      this.engine.toggleShiftLock();
      this.persistShiftLock(this.engine.shiftLock);
    });
    this.audioBtn.addEventListener('click', () => {
      const nextMuted = !this.engine.sound.isMuted();
      this.engine.sound.setMuted(nextMuted);
      this.persistMuted(nextMuted);
      this.audioBtn.textContent = nextMuted ? 'SFX Off' : 'SFX On';
    });
    this.container.querySelector('#gc-stop-test')?.addEventListener('click', () => this.leaveGame());
    this.dsPanelEl = this.container.querySelector('#gc-ds-panel');
    this.dsBodyEl = this.container.querySelector('#gc-ds-body');
    this.container.querySelector('#gc-ds-toggle')?.addEventListener('click', () => {
      if (!this.dsPanelEl) return;
      this.dsPanelEl.classList.toggle('hidden');
      if (!this.dsPanelEl.classList.contains('hidden')) {
        this.lastDsKey = '';
        this.renderPlaytestDataStorePanel();
      }
    });
    this.container.querySelector('#gc-ds-persist')?.addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      const ds = this.engine.getPlaytestDataStore();
      if (checked) {
        ds.enablePersistence(this.req.placeId || 'draft-studio');
      } else {
        ds.setPersist(false);
      }
      this.lastDsKey = '';
      this.renderPlaytestDataStorePanel();
    });
    const clearDs = () => {
      this.engine.clearPlaytestData();
      this.lastDsKey = '';
      this.renderPlaytestDataStorePanel();
    };
    this.container.querySelector('#gc-clear-test-data')?.addEventListener('click', clearDs);
    this.container.querySelector('#gc-ds-clear-all')?.addEventListener('click', clearDs);
    this.container.querySelector('#gc-reset')?.addEventListener('click', () => {
      this.engine.triggerResetCharacter();
    });

    this.chatInput.addEventListener('focus', () => {
      this.resetTouchTracking();
      this.engine.setChatFocused(true);
    });
    this.chatInput.addEventListener('blur', () => this.engine.setChatFocused(false));
    this.chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = this.chatInput.value.trim();
      if (v) this.engine.sendChat(v);
      this.chatInput.value = '';
      this.chatInput.blur();
      this.engine.setChatFocused(false);
    });

    this.container.querySelectorAll<HTMLButtonElement>('.gc-mtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.menuTab = (btn.dataset.mtab as 'main' | 'players' | 'settings') || 'main';
        this.renderMenuBody();
      });
    });

    this.container.querySelector('#gc-tp-confirm')?.addEventListener('click', () => {
      const target = this.pendingTeleportPlace;
      this.hideTeleportPrompt();
      if (target) {
        this.leaveAndSwitch(target);
      }
    });
    this.container.querySelector('#gc-tp-cancel')?.addEventListener('click', () => {
      this.hideTeleportPrompt();
      this.engine.setPhase('playing');
    });
    this.menuOverlay.addEventListener('click', (e) => {
      if (e.target === this.menuOverlay) this.engine.setPhase('playing');
    });
    this.teleportOverlay.addEventListener('click', (e) => {
      if (e.target === this.teleportOverlay) {
        this.hideTeleportPrompt();
        this.engine.setPhase('playing');
      }
    });
    this.container.querySelector('#gc-loading-retry')?.addEventListener('click', () => {
      this.releaseLoadingErrorFocusTrap();
      void this.start();
    });
    this.container.querySelector('#gc-loading-leave')?.addEventListener('click', () => {
      this.leaveGame();
    });
    this.canvas.addEventListener('pointerdown', () => {
      this.camHintEl?.classList.add('hidden');
      window.clearTimeout(this.camHintTimer);
    });

    // Clickable ProximityPrompt [E] badge (latched 1-tick trigger, never drops on slow frames)
    this.promptBadgeEl.addEventListener('click', () => {
      this.engine.triggerInteract();
    });

    // Mobile Touch Controls wiring (multi-touch safe via Touch.identifier)
    const joyZone = this.container.querySelector('#gc-joy-zone') as HTMLElement;
    const joyKnob = this.container.querySelector('#gc-joy-knob') as HTMLElement;
    this.joyKnobEl = joyKnob;
    const maxR = 42;
    const updateJoy = (clientX: number, clientY: number) => {
      let dx = clientX - this.joyCenterX;
      let dy = clientY - this.joyCenterY;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      joyKnob.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
      this.engine.setVirtualMove(dx / maxR, -dy / maxR);
    };
    joyZone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.joyTouchId !== null) return;
      const t = e.changedTouches[0];
      if (!t) return;
      const rect = joyZone.getBoundingClientRect();
      this.joyCenterX = rect.left + rect.width * 0.5;
      this.joyCenterY = rect.top + rect.height * 0.5;
      this.joyTouchId = t.identifier;
      updateJoy(t.clientX, t.clientY);
    }, { passive: false });
    joyZone.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.joyTouchId) {
          updateJoy(t.clientX, t.clientY);
          break;
        }
      }
    }, { passive: false });
    const endJoy = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.joyTouchId) {
          this.joyTouchId = null;
          joyKnob.style.transform = 'translate3d(0, 0, 0)';
          this.engine.setVirtualMove(0, 0);
          break;
        }
      }
    };
    joyZone.addEventListener('touchend', endJoy);
    joyZone.addEventListener('touchcancel', endJoy);

    // Desktop & mobile chat collapse toggle
    this.chatToggleBtn?.addEventListener('click', () => {
      this.setChatCollapsed(!this.chatCollapsed);
    });

    // Spectator prev/next target buttons
    this.container.querySelector('#gc-spec-prev')?.addEventListener('click', () => this.cycleSpectator(-1));
    this.container.querySelector('#gc-spec-next')?.addEventListener('click', () => this.cycleSpectator(1));

    // Canvas right-side touch-drag camera orbit + two-finger pinch zoom (re-bound cleanly if GraphicsLayer swaps canvas)
    const getCamTouches = (list: TouchList) => {
      const out: Touch[] = [];
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier !== this.joyTouchId) out.push(list[i]);
      }
      return out;
    };
    this.onCanvasTouchStart = (e: TouchEvent) => {
      if (!this.touchEnabled || this.engine.phase !== 'playing') return;
      this.engine.sound.unlock();
      const cams = getCamTouches(e.targetTouches);
      if (cams.length >= 2) {
        this.pinchDist = Math.hypot(cams[1].clientX - cams[0].clientX, cams[1].clientY - cams[0].clientY);
        this.camTouchId = null;
        return;
      }
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (this.camTouchId === null && t.identifier !== this.joyTouchId) {
          this.camTouchId = t.identifier;
          this.camTouchLastX = t.clientX;
          this.camTouchLastY = t.clientY;
          break;
        }
      }
    };
    this.onCanvasTouchMove = (e: TouchEvent) => {
      const cams = getCamTouches(e.targetTouches);
      if (cams.length >= 2) {
        e.preventDefault();
        const dist = Math.hypot(cams[1].clientX - cams[0].clientX, cams[1].clientY - cams[0].clientY);
        if (this.pinchDist > 0) {
          const delta = this.pinchDist - dist;
          if (Math.abs(delta) > 2) {
            this.nudgeTouchZoom(delta * 2.2);
            this.pinchDist = dist;
          }
        } else {
          this.pinchDist = dist;
        }
        return;
      }
      if (this.camTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.camTouchId) {
          e.preventDefault();
          const dx = t.clientX - this.camTouchLastX;
          const dy = t.clientY - this.camTouchLastY;
          this.camTouchLastX = t.clientX;
          this.camTouchLastY = t.clientY;
          const engHooks = this.engine as unknown as Bloco1EngineHooks;
          const engineHandlesInvertY = typeof engHooks.setInvertY === 'function' || 'invertY' in engHooks;
          this.engine.applyCameraDelta(dx, !engineHandlesInvertY && this.hudPrefs.invertY ? -dy : dy);
          break;
        }
      }
    };
    this.onCanvasTouchEnd = (e: TouchEvent) => {
      const cams = getCamTouches(e.targetTouches);
      if (cams.length < 2) this.pinchDist = 0;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.camTouchId) {
          this.camTouchId = null;
          break;
        }
      }
    };
    this.bindCanvasTouch(this.canvas);

    const bindTouchHold = (sel: string, bit: number) => {
      const btn = this.container.querySelector(sel) as HTMLButtonElement | null;
      if (!btn) return;
      btn.addEventListener('touchstart', (e) => { e.preventDefault(); this.engine.setVirtualButton(bit, true); }, { passive: false });
      btn.addEventListener('touchend', (e) => { e.preventDefault(); this.engine.setVirtualButton(bit, false); }, { passive: false });
      btn.addEventListener('touchcancel', () => this.engine.setVirtualButton(bit, false));
      btn.addEventListener('mousedown', () => this.engine.setVirtualButton(bit, true));
      btn.addEventListener('mouseup', () => this.engine.setVirtualButton(bit, false));
      btn.addEventListener('mouseleave', () => this.engine.setVirtualButton(bit, false));
    };
    bindTouchHold('#gc-t-jump', BTN_JUMP);
    bindTouchHold('#gc-t-use', BTN_USE);
    bindTouchHold('#gc-t-lunge', BTN_LUNGE);
    bindTouchHold('#gc-t-interact', BTN_INTERACT);
    this.touchShiftBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.toggleShiftLock();
      this.persistShiftLock(this.engine.shiftLock);
    });
    this.touchAimBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.touchAimBtn?.disabled) return;
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', key: 'v', bubbles: true }));
    });
    this.container.querySelector('#gc-touch-zoom-in')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.nudgeTouchZoom(-120);
    });
    this.container.querySelector('#gc-touch-zoom-out')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.nudgeTouchZoom(120);
    });
  }

  private applyAdvancedPrefs(): void {
    const p = this.hudPrefs;
    const hooks = this.engine as unknown as Bloco1EngineHooks;
    if (typeof hooks.setFov === 'function') hooks.setFov(p.fov);
    else if ('fov' in hooks) hooks.fov = p.fov;
    if (typeof hooks.setInvertY === 'function') hooks.setInvertY(p.invertY);
    else if ('invertY' in hooks) hooks.invertY = p.invertY;
    if (typeof hooks.setShadowQuality === 'function') hooks.setShadowQuality(p.shadowQuality);
    else if ('shadowQuality' in hooks) hooks.shadowQuality = p.shadowQuality;
    (['sfx', 'ui', 'music', 'ambient'] as const).forEach((bus) => {
      this.engine.sound.setBusVolume(bus, p.busVolumes[bus]);
    });
  }

  private nudgeTouchZoom(deltaY: number): void {
    const hooks = this.engine as unknown as Bloco1EngineHooks;
    if (typeof hooks.adjustCameraZoom === 'function') {
      hooks.adjustCameraZoom(deltaY);
      return;
    }
    this.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
  }

  private hasShadowQualityHook(): boolean {
    const hooks = this.engine as unknown as Bloco1EngineHooks;
    return typeof hooks.setShadowQuality === 'function' || 'shadowQuality' in hooks;
  }

  private hasSpectatorCycleHook(): boolean {
    const hooks = this.engine as unknown as Bloco1EngineHooks;
    return typeof hooks.cycleSpectateTarget === 'function';
  }

  private hasKickPlayerHook(): boolean {
    const engHooks = this.engine as unknown as Bloco1EngineHooks;
    const netHooks = this.engine.net as unknown as { kickPlayer?: (slot: number, name: string) => void };
    return typeof engHooks.kickPlayer === 'function' || typeof netHooks.kickPlayer === 'function';
  }

  private getPingText(): string {
    if (this.req.mode === 'solo') return '';
    const ping = this.engine.net.pingMs;
    if (typeof ping === 'number' && Number.isFinite(ping) && ping > 0) {
      return `${Math.round(ping)} ms`;
    }
    return '';
  }

  private cycleSpectator(dir: -1 | 1): void {
    const hooks = this.engine as unknown as Bloco1EngineHooks;
    if (typeof hooks.cycleSpectateTarget === 'function') {
      hooks.cycleSpectateTarget(dir);
    }
  }

  private persistShiftLock(next: boolean): void {
    if (next === this.lastPersistedShiftLock) return;
    this.lastPersistedShiftLock = next;
    store.updateSettings({ shiftLock: next });
  }

  private persistMuted(next: boolean): void {
    if (next === this.lastPersistedMuted) return;
    this.lastPersistedMuted = next;
    store.updateSettings({ muted: next });
  }

  private bindCanvasTouch(c: HTMLCanvasElement): void {
    c.addEventListener('touchstart', this.onCanvasTouchStart, { passive: true });
    c.addEventListener('touchmove', this.onCanvasTouchMove, { passive: false });
    c.addEventListener('touchend', this.onCanvasTouchEnd);
    c.addEventListener('touchcancel', this.onCanvasTouchEnd);
  }

  private unbindCanvasTouch(c: HTMLCanvasElement): void {
    c.removeEventListener('touchstart', this.onCanvasTouchStart);
    c.removeEventListener('touchmove', this.onCanvasTouchMove);
    c.removeEventListener('touchend', this.onCanvasTouchEnd);
    c.removeEventListener('touchcancel', this.onCanvasTouchEnd);
  }

  private rebindCanvasTouch(nextCanvas: HTMLCanvasElement): void {
    this.unbindCanvasTouch(this.canvas);
    this.canvas = nextCanvas;
    this.bindCanvasTouch(this.canvas);
  }

  private showTeleportPrompt(targetPlaceId: string): void {
    this.pendingTeleportPlace = targetPlaceId;
    const place = PLACE_BY_ID[targetPlaceId as PlaceId];
    const comm = !place ? platformApi.communityPlaces.find((p) => p.id === targetPlaceId) : null;
    this.teleportTitleEl.textContent = `Teleport to ${place?.title || comm?.title || targetPlaceId}?`;
    this.releaseMenuFocusTrap?.();
    this.releaseMenuFocusTrap = null;
    this.teleportOverlay.classList.remove('hidden');
    this.engine.setPhase('paused');
    this.menuOverlay.classList.add('hidden');
    this.releaseTeleportFocusTrap?.();
    this.releaseTeleportFocusTrap = trapModalFocus(this.teleportOverlay, {
      onEscape: () => {
        this.hideTeleportPrompt();
        this.engine.setPhase('playing');
      },
      restoreFocusTo: this.canvas,
    });
  }

  private hideTeleportPrompt(): void {
    this.pendingTeleportPlace = null;
    this.teleportOverlay.classList.add('hidden');
    this.releaseTeleportFocusTrap?.();
    this.releaseTeleportFocusTrap = null;
  }

  private showNetBanner(kind: 'disconnected' | 'error' | 'kicked', message: string): void {
    if (this.disposed || !this.netBannerEl) return;
    const isErr = kind === 'error' || kind === 'kicked';
    this.netBannerEl.style.borderColor = isErr ? '#b91c1c' : '#b45309';
    this.netBannerEl.innerHTML = `
      <span class="font-bold ${isErr ? 'text-[#991b1b]' : 'text-[#92400e]'}">${escapeHtml(message)}</span>
      <span class="flex items-center gap-1.5">
        ${kind === 'error' ? '<button id="gc-net-retry" type="button" tabindex="-1" class="rbx-btn-blue text-white text-[11px] font-bold px-2.5 py-1 rounded cursor-pointer">Reconnect</button>' : ''}
        <button id="gc-net-leave" type="button" tabindex="-1" class="rbx-btn-red text-white text-[11px] font-bold px-2.5 py-1 rounded cursor-pointer">Return to Portal</button>
      </span>
    `;
    this.netBannerEl.classList.remove('hidden');
    this.netBannerEl.querySelector('#gc-net-leave')?.addEventListener('click', () => this.leaveGame());
    this.netBannerEl.querySelector('#gc-net-retry')?.addEventListener('click', () => {
      this.hideNetBanner();
      const targetWsServerId = this.req.wsServerId || ((this.req.mode === 'ws-host' || this.req.mode === 'ws-join') ? this.serverId : undefined);
      const platformBridge = (window as unknown as {
        __ROADBLOCKS_PLATFORM__?: { launchGame?: (req: LaunchRequest) => void };
      }).__ROADBLOCKS_PLATFORM__;
      if (targetWsServerId && typeof platformBridge?.launchGame === 'function') {
        const reconnectReq: LaunchRequest = {
          ...this.req,
          mode: 'ws-join',
          wsServerId: targetWsServerId,
        };
        this.finalizeSession();
        this.dispose();
        platformBridge.launchGame(reconnectReq);
        return;
      }
      this.leaveAndSwitch(this.currentPlaceId);
    });
  }

  private hideNetBanner(): void {
    if (!this.netBannerEl) return;
    this.netBannerEl.classList.add('hidden');
    this.netBannerEl.innerHTML = '';
  }

  private renderMenuBody(): void {
    this.container.querySelectorAll<HTMLButtonElement>('.gc-mtab').forEach((btn) => {
      const active = btn.dataset.mtab === this.menuTab;
      btn.setAttribute('aria-selected', String(active));
      btn.className = active
        ? 'gc-mtab rbx-tab-btn rbx-tab-btn-active flex-1'
        : 'gc-mtab rbx-tab-btn flex-1';
    });

    if (this.menuTab === 'main') {
      const status = this.engine.net.statusText;
      const isOffline = platformApi.isOfflineMode();
      const myVote = isOffline ? store.get().votes[this.currentPlaceId] : platformApi.currentUser?.votes[this.currentPlaceId];
      const isLiked = myVote === 'up';
      const isFav = isOffline
        ? store.get().favorites.includes(this.currentPlaceId)
        : Boolean(platformApi.currentUser?.favorites.includes(this.currentPlaceId));
      this.menuBodyEl.innerHTML = `
        <div class="flex flex-col gap-2.5">
          <div class="rbx-subpanel px-3 py-2 flex items-center justify-between gap-2 text-xs">
            <span class="text-rb-text-2">Server Status: <strong class="text-rb-text">${escapeHtml(status)}</strong>${this.getPingText() ? ` · <span class="font-mono tabular-nums font-bold text-rb-blue">${escapeHtml(this.getPingText())}</span>` : ''}</span>
            ${this.req.mode !== 'solo' && this.roomCode ? `<span class="font-mono text-rb-warning font-bold shrink-0">Room: ${escapeHtml(this.roomCode)}</span>` : ''}
          </div>
          <button id="m-resume" type="button" class="rbx-btn-play font-bold py-2.5 rounded cursor-pointer text-sm">Resume Game</button>
          <div class="grid grid-cols-2 gap-2">
            <button id="m-reset" type="button" class="rbx-btn-grey font-bold py-2 rounded cursor-pointer text-xs">Reset Character (Shift+R)</button>
            <button id="m-rejoin" type="button" class="rbx-btn-blue font-bold py-2 rounded cursor-pointer text-xs">Rejoin / Switch Server</button>
          </div>
          <div class="grid grid-cols-2 gap-2">
            <button id="m-like" type="button" class="${isLiked ? 'rbx-btn-blue' : 'rbx-btn-grey'} font-bold py-1.5 rounded cursor-pointer text-xs inline-flex items-center justify-center gap-1.5">${uiIcon('thumbUp', 'w-3.5 h-3.5')}<span>${isLiked ? 'Liked' : 'Like Place'}</span></button>
            <button id="m-fav" type="button" class="${isFav ? 'rbx-btn-blue' : 'rbx-btn-grey'} font-bold py-1.5 rounded cursor-pointer text-xs inline-flex items-center justify-center gap-1.5">${uiIcon('star', 'w-3.5 h-3.5')}<span>${isFav ? 'Favorited' : 'Favorite'}</span></button>
          </div>
          <div class="rbx-subpanel px-3 py-2 text-[11px]">
            <div class="font-bold text-rb-text mb-1 text-[10px]">Controls</div>
            <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-rb-text-2">
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">WASD</kbd> Move</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">Space</kbd> Jump</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">RMB drag</kbd> Camera Orbit</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">LMB</kbd> Use Tool</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">RMB / R</kbd> Lunge</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">Shift</kbd> Shift-Lock</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">1–6</kbd> Tools</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">E</kbd> Interact</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">V</kbd> Aim</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">Tab</kbd> Leaderboard</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">/</kbd> Chat</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">M</kbd> Mute</div>
              <div><kbd class="px-1 py-0.5 rounded bg-[#e2e8f0] text-[#16202c] font-mono font-bold text-[10px]">Esc</kbd> Menu</div>
            </div>
          </div>
          <button id="m-leave" type="button" class="rbx-btn-red py-2.5 rounded cursor-pointer text-sm font-bold mt-1">Leave Game & Return to Place Page</button>
        </div>
      `;
      this.menuBodyEl.querySelector('#m-resume')?.addEventListener('click', () => this.engine.setPhase('playing'));
      this.menuBodyEl.querySelector('#m-reset')?.addEventListener('click', () => {
        this.engine.triggerResetCharacter();
        this.engine.setPhase('playing');
      });
      this.menuBodyEl.querySelector('#m-rejoin')?.addEventListener('click', () => {
        this.leaveAndSwitch(this.currentPlaceId);
      });
      const likeBtn = this.menuBodyEl.querySelector<HTMLButtonElement>('#m-like');
      likeBtn?.addEventListener('click', async () => {
        if (likeBtn.disabled || this.disposed) return;
        if (!platformApi.isOfflineMode() && !platformApi.currentUser) {
          this.onAnnouncement('Sign in to like places.');
          return;
        }
        const placeId = this.currentPlaceId;
        likeBtn.disabled = true;
        try {
          await platformApi.votePlace(placeId, 'up');
          if (this.disposed || this.currentPlaceId !== placeId) return;
          const nowLiked = platformApi.isOfflineMode()
            ? store.get().votes[placeId] === 'up'
            : platformApi.currentUser?.votes[placeId] === 'up';
          this.onAnnouncement(nowLiked ? 'Liked this Place!' : 'Removed like.');
          if (this.disposed || this.menuOverlay.classList.contains('hidden') || this.menuTab !== 'main') return;
          this.renderMenuBody();
          if (!this.disposed && !this.menuOverlay.classList.contains('hidden') && this.menuTab === 'main') {
            (this.menuBodyEl.querySelector('#m-like') as HTMLElement | null)?.focus();
          }
        } catch (err) {
          if (this.disposed) return;
          if (likeBtn.isConnected) likeBtn.disabled = false;
          this.onAnnouncement((err as Error).message || 'Could not update vote.');
        }
      });
      const favBtn = this.menuBodyEl.querySelector<HTMLButtonElement>('#m-fav');
      favBtn?.addEventListener('click', async () => {
        if (favBtn.disabled || this.disposed) return;
        if (!platformApi.isOfflineMode() && !platformApi.currentUser) {
          this.onAnnouncement('Sign in to favorite places.');
          return;
        }
        const placeId = this.currentPlaceId;
        favBtn.disabled = true;
        try {
          const fav = await platformApi.favoritePlace(placeId);
          if (this.disposed || this.currentPlaceId !== placeId) return;
          this.onAnnouncement(fav ? 'Added to Favorites!' : 'Removed from Favorites.');
          if (this.disposed || this.menuOverlay.classList.contains('hidden') || this.menuTab !== 'main') return;
          this.renderMenuBody();
          if (!this.disposed && !this.menuOverlay.classList.contains('hidden') && this.menuTab === 'main') {
            (this.menuBodyEl.querySelector('#m-fav') as HTMLElement | null)?.focus();
          }
        } catch (err) {
          if (this.disposed) return;
          if (favBtn.isConnected) favBtn.disabled = false;
          this.onAnnouncement((err as Error).message || 'Could not update favorite.');
        }
      });
      this.menuBodyEl.querySelector('#m-leave')?.addEventListener('click', () => this.leaveGame());
    } else if (this.menuTab === 'players') {
      const roster = this.engine.getRosterPlayers();
      const localName = platformApi.getActiveUsername().toLowerCase();
      const hooks = this.engine as unknown as Bloco1EngineHooks;
      const isHost = this.req.mode === 'host' || this.req.mode === 'ws-host' || !!hooks.isHost;
      const world = this.engine.world;
      const localSlot = this.engine.net?.localSlot ?? 0;
      const connectedSlots: number[] = [];
      for (let s = 0; s < MAX_PLAYERS; s++) {
        if (world.pConnected[s]) connectedSlots.push(s);
      }
      const usedKickSlots = new Set<number>();
      const rows = roster.map((p, idx) => {
        const headHex = BRICK_PALETTE[p.avatar?.head]?.hex || '#f5cd30';
        const torsoHex = BRICK_PALETTE[p.avatar?.torso]?.hex || '#1d6ce0';
        const initial = (p.name.trim()[0] || '?').toUpperCase();
        const isSelfRow = !p.isBot && p.name.toLowerCase() === localName;
        const muted = this.mutedChatPlayers.has(p.name.toLowerCase());
        let worldSlot = -1;
        if (!p.isBot && !isSelfRow) {
          const indexedSlot = idx < connectedSlots.length ? connectedSlots[idx] : -1;
          if (
            indexedSlot >= 0 &&
            indexedSlot !== localSlot &&
            world.pConnected[indexedSlot] &&
            !world.pIsBot[indexedSlot] &&
            !usedKickSlots.has(indexedSlot) &&
            (world.pNames[indexedSlot] || `Player${indexedSlot + 1}`) === p.name
          ) {
            worldSlot = indexedSlot;
          } else {
            for (let s = 0; s < MAX_PLAYERS; s++) {
              if (
                s !== localSlot &&
                world.pConnected[s] &&
                !world.pIsBot[s] &&
                !usedKickSlots.has(s) &&
                (world.pNames[s] || `Player${s + 1}`) === p.name
              ) {
                worldSlot = s;
                break;
              }
            }
          }
          if (worldSlot >= 0) usedKickSlots.add(worldSlot);
        }
        return `
          <div class="flex items-center justify-between gap-2 rbx-subpanel px-2.5 py-1.5">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-7 h-7 rounded border border-rb-border flex items-center justify-center text-[11px] font-bold text-white shrink-0" style="background:linear-gradient(180deg, ${headHex} 0% 48%, ${torsoHex} 48% 100%);text-shadow:0 1px 2px rgba(0,0,0,0.75);">${escapeHtml(initial)}</span>
              <span class="text-xs font-bold text-rb-text truncate">${escapeHtml(p.name)}</span>
              ${p.isBot ? '<span class="text-rb-sm px-1.5 py-0.5 rounded bg-[#e2e8f0] text-rb-text-2 font-bold">BOT</span>' : '<span class="text-rb-sm px-1.5 py-0.5 rounded bg-[#dcfce7] text-rb-success font-bold">PLAYER</span>'}
            </div>
            ${!p.isBot && !isSelfRow ? `
              <div class="flex items-center gap-1 shrink-0">
                <button data-pl-mute="${escapeHtml(p.name)}" type="button" class="rbx-btn-grey text-[11px] font-bold px-2 py-0.5 rounded cursor-pointer">${muted ? 'Unmute' : 'Mute Chat'}</button>
                <button data-pl-profile="${escapeHtml(p.name)}" type="button" class="rbx-btn-blue text-[11px] font-bold px-2 py-0.5 rounded cursor-pointer">Profile</button>
                ${isHost && worldSlot >= 0 && this.hasKickPlayerHook() ? `<button data-pl-kick="${worldSlot}" data-pl-name="${escapeHtml(p.name)}" type="button" class="rbx-btn-red text-[11px] font-bold px-2 py-0.5 rounded cursor-pointer">Kick</button>` : ''}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
      const showRoomInvite = this.req.mode !== 'solo' && Boolean(this.roomCode);
      const copyBtnLabel = `Copy Room Link (${this.roomCode})`;
      this.menuBodyEl.innerHTML = `
        <div class="space-y-2 max-h-[min(60vh,420px)] overflow-y-auto mb-3">${rows}</div>
        <div class="flex flex-wrap gap-2 pt-2 border-t border-rb-border-soft">
          ${showRoomInvite ? `<button id="m-copy-code" type="button" class="rbx-btn-blue text-xs font-bold px-3 py-1.5 rounded cursor-pointer">${escapeHtml(copyBtnLabel)}</button>` : ''}
          <button id="m-mute-sfx" type="button" class="rbx-btn-grey text-xs font-bold px-3 py-1.5 rounded cursor-pointer">${this.engine.sound.isMuted() ? 'Unmute Audio' : 'Mute Audio'}</button>
          <button id="m-reset2" type="button" class="rbx-btn-grey text-xs font-bold px-3 py-1.5 rounded cursor-pointer">Reset Character</button>
        </div>
      `;
      this.menuBodyEl.querySelectorAll<HTMLButtonElement>('[data-pl-mute]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = (btn.dataset.plMute || '').toLowerCase();
          if (!key) return;
          if (this.mutedChatPlayers.has(key)) this.mutedChatPlayers.delete(key);
          else this.mutedChatPlayers.add(key);
          this.renderMenuBody();
          if (!this.disposed && !this.menuOverlay.classList.contains('hidden')) {
            const target = Array.from(this.menuBodyEl.querySelectorAll<HTMLButtonElement>('[data-pl-mute]'))
              .find((b) => (b.dataset.plMute || '').toLowerCase() === key);
            target?.focus();
          }
        });
      });
      this.menuBodyEl.querySelectorAll<HTMLButtonElement>('[data-pl-profile]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const uname = btn.dataset.plProfile;
          if (!uname) return;
          window.open(`#/user/${encodeURIComponent(uname)}`, '_blank', 'noopener');
        });
      });
      this.menuBodyEl.querySelectorAll<HTMLButtonElement>('[data-pl-kick]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.disabled || this.disposed) return;
          const targetSlot = Number(btn.dataset.plKick);
          const uname = btn.dataset.plName || 'Player';
          if (!Number.isInteger(targetSlot) || targetSlot < 0 || targetSlot >= MAX_PLAYERS) return;
          btn.disabled = true;
          try {
            if (!(await rbConfirm('Kick Player', `Remove ${uname} from this server?`, 'Kick', true))) return;
            if (this.disposed) return;
            const curWorld = this.engine.world;
            const curName = curWorld.pNames[targetSlot] || `Player${targetSlot + 1}`;
            if (
              !curWorld.pConnected[targetSlot] ||
              curWorld.pIsBot[targetSlot] ||
              targetSlot === (this.engine.net?.localSlot ?? 0) ||
              curName !== uname
            ) {
              this.onAnnouncement(`${uname} is no longer in this room.`);
              if (!this.menuOverlay.classList.contains('hidden') && this.menuTab === 'players') {
                this.renderMenuBody();
              }
              return;
            }
            const engHooks = this.engine as unknown as Bloco1EngineHooks;
            const netHooks = this.engine.net as unknown as { kickPlayer?: (slot: number, name: string) => void };
            if (typeof engHooks.kickPlayer === 'function') {
              engHooks.kickPlayer(targetSlot, uname);
              this.onAnnouncement(`Kicked ${uname} from the room.`);
            } else if (typeof netHooks.kickPlayer === 'function') {
              netHooks.kickPlayer(targetSlot, uname);
              this.onAnnouncement(`Kicked ${uname} from the room.`);
            } else {
              this.onAnnouncement('Kick is not available on this server.');
            }
            if (!this.menuOverlay.classList.contains('hidden') && this.menuTab === 'players') {
              this.renderMenuBody();
            }
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });
      });
      this.menuBodyEl.querySelector('#m-copy-code')?.addEventListener('click', (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        const roomRef = this.serverId || this.roomCode;
        const baseHref = typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null'
          ? `${window.location.origin}${window.location.pathname}`
          : '';
        const shareText = baseHref
          ? `${baseHref}?room=${encodeURIComponent(roomRef)}#/game/${encodeURIComponent(this.currentPlaceId)}`
          : roomRef;
        const setTempLabel = (lbl: string) => {
          btn.textContent = lbl;
          window.clearTimeout(this.copyCodeTimer);
          this.copyCodeTimer = window.setTimeout(() => {
            if (btn.isConnected) btn.textContent = copyBtnLabel;
          }, 2000);
        };
        if (!navigator.clipboard?.writeText) {
          setTempLabel('Copy Failed');
          return;
        }
        navigator.clipboard.writeText(shareText).then(
          () => setTempLabel('Copied!'),
          () => setTempLabel('Copy Failed')
        );
      });
      this.menuBodyEl.querySelector('#m-mute-sfx')?.addEventListener('click', () => {
        const nextMuted = !this.engine.sound.isMuted();
        this.engine.sound.setMuted(nextMuted);
        this.persistMuted(nextMuted);
        this.audioBtn.textContent = nextMuted ? 'SFX Off' : 'SFX On';
        this.renderMenuBody();
        if (!this.disposed && !this.menuOverlay.classList.contains('hidden')) {
          (this.menuBodyEl.querySelector('#m-mute-sfx') as HTMLElement | null)?.focus();
        }
      });
      this.menuBodyEl.querySelector('#m-reset2')?.addEventListener('click', () => {
        this.engine.triggerResetCharacter();
        this.engine.setPhase('playing');
      });
    } else {
      const s = store.get().settings;
      const p = this.hudPrefs;
      const busRows: Array<[BusName, string]> = [
        ['sfx', 'SFX'],
        ['ui', 'UI'],
        ['music', 'Music'],
        ['ambient', 'Ambient'],
      ];
      this.menuBodyEl.innerHTML = `
        <div class="space-y-3 text-xs max-h-[min(65vh,460px)] overflow-y-auto pr-1">
          <div class="flex items-center justify-between">
            <label for="set-quality" class="font-bold text-rb-text">Graphics Resolution Scale</label>
            <select id="set-quality" class="rb-input font-bold">
              <option value="0.75" ${s.qualityScale === 0.75 ? 'selected' : ''}>0.75x (Performance)</option>
              <option value="1" ${s.qualityScale === 1 ? 'selected' : ''}>1.0x (Native)</option>
              <option value="1.5" ${s.qualityScale === 1.5 ? 'selected' : ''}>1.5x (High)</option>
              <option value="2" ${s.qualityScale === 2 ? 'selected' : ''}>2.0x (Ultra)</option>
            </select>
          </div>
          ${this.hasShadowQualityHook() ? `
          <div class="flex items-center justify-between">
            <label for="set-shadows" class="font-bold text-rb-text">Shadows / Renderer Quality</label>
            <select id="set-shadows" class="rb-input font-bold">
              <option value="off" ${p.shadowQuality === 'off' ? 'selected' : ''}>Off</option>
              <option value="low" ${p.shadowQuality === 'low' ? 'selected' : ''}>Low</option>
              <option value="medium" ${p.shadowQuality === 'medium' ? 'selected' : ''}>Medium</option>
              <option value="high" ${p.shadowQuality === 'high' ? 'selected' : ''}>High</option>
            </select>
          </div>` : ''}
          <div class="flex items-center justify-between">
            <label for="set-fov" class="font-bold text-rb-text">Field of View (FOV)</label>
            <div class="flex items-center gap-2">
              <input id="set-fov" type="range" min="55" max="100" step="1" value="${p.fov}" class="w-36 accent-[#5bb6ff]" />
              <span id="set-fov-val" class="font-bold tabular-nums w-10 text-right">${p.fov}&deg;</span>
            </div>
          </div>
          <div class="flex items-center justify-between">
            <label id="set-vol-label" for="set-vol" class="font-bold text-rb-text">Master Volume${this.engine.sound.isMuted() ? ' (Muted)' : ''}</label>
            <input id="set-vol" type="range" min="0" max="1" step="0.05" value="${this.engine.sound.isMuted() ? 0 : s.volume}" class="w-36 accent-[#5bb6ff]" />
          </div>
          <div class="rbx-subpanel p-2.5 space-y-1.5">
            <div class="text-[11px] font-bold text-rb-navy">Audio Mixer Channels</div>
            ${busRows.map(([bus, lbl]) => {
              const cur = Math.round((this.engine.sound.getBusVolume(bus) ?? p.busVolumes[bus]) * 100);
              return `
                <div class="flex items-center justify-between gap-2">
                  <label for="set-bus-${bus}" class="font-bold text-rb-text-2 w-16">${lbl}</label>
                  <input id="set-bus-${bus}" data-bus-vol="${bus}" type="range" min="0" max="1" step="0.05" value="${(cur / 100).toFixed(2)}" class="flex-1 accent-[#5bb6ff]" />
                  <span data-bus-val="${bus}" class="font-mono font-bold tabular-nums w-10 text-right">${cur}%</span>
                </div>
              `;
            }).join('')}
          </div>
          <div class="flex items-center justify-between">
            <label for="set-sens" class="font-bold text-rb-text">Mouse Sensitivity</label>
            <div class="flex items-center gap-2">
              <input id="set-sens" type="range" min="0.25" max="3" step="0.05" value="${s.mouseSensitivity ?? 1}" class="w-36 accent-[#5bb6ff]" />
              <span id="set-sens-val" class="font-bold tabular-nums w-10 text-right">${(s.mouseSensitivity ?? 1).toFixed(2)}x</span>
            </div>
          </div>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-rb-text">Invert Y-Axis</span>
            <input id="set-inverty" type="checkbox" ${p.invertY ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-rb-text">Shift-Lock Mode</span>
            <input id="set-shift" type="checkbox" ${this.engine.shiftLock ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-rb-text">Show FPS / Perf HUD</span>
            <input id="set-perf" type="checkbox" ${s.showPerfHud ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-rb-text">On-Screen Touch Controls</span>
            <input id="set-touch" type="checkbox" ${this.touchEnabled ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
        </div>
      `;
      this.menuBodyEl.querySelector('#set-quality')?.addEventListener('change', (e) => {
        const val = Number((e.target as HTMLSelectElement).value) || 1;
        store.updateSettings({ qualityScale: val });
        this.engine.setQualityScale(val);
      });
      this.menuBodyEl.querySelector('#set-shadows')?.addEventListener('change', (e) => {
        const val = (e.target as HTMLSelectElement).value as HudAdvancedPrefs['shadowQuality'];
        this.hudPrefs.shadowQuality = val;
        writeHudPrefs(this.hudPrefs);
        this.applyAdvancedPrefs();
      });
      this.menuBodyEl.querySelector('#set-fov')?.addEventListener('input', (e) => {
        const val = Math.max(55, Math.min(100, Math.round(Number((e.target as HTMLInputElement).value) || 70)));
        this.hudPrefs.fov = val;
        writeHudPrefs(this.hudPrefs);
        this.applyAdvancedPrefs();
        const lbl = this.menuBodyEl.querySelector('#set-fov-val');
        if (lbl) lbl.textContent = `${val}°`;
      });
      this.menuBodyEl.querySelector('#set-vol')?.addEventListener('input', (e) => {
        const val = Number((e.target as HTMLInputElement).value);
        store.updateSettings({ volume: val });
        this.engine.sound.setVolume(val);
        const mutedNow = this.engine.sound.isMuted();
        this.persistMuted(mutedNow);
        this.audioBtn.textContent = mutedNow ? 'SFX Off' : 'SFX On';
        const volLbl = this.menuBodyEl.querySelector('#set-vol-label');
        if (volLbl) volLbl.textContent = mutedNow ? 'Master Volume (Muted)' : 'Master Volume';
      });
      this.menuBodyEl.querySelectorAll<HTMLInputElement>('[data-bus-vol]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const bus = inp.dataset.busVol as BusName;
          const val = Math.max(0, Math.min(1, Number(inp.value) || 0));
          this.hudPrefs.busVolumes[bus] = val;
          writeHudPrefs(this.hudPrefs);
          this.engine.sound.setBusVolume(bus, val);
          const lbl = this.menuBodyEl.querySelector(`[data-bus-val="${bus}"]`);
          if (lbl) lbl.textContent = `${Math.round(val * 100)}%`;
        });
      });
      this.menuBodyEl.querySelector('#set-sens')?.addEventListener('input', (e) => {
        const val = Number((e.target as HTMLInputElement).value);
        store.updateSettings({ mouseSensitivity: val });
        this.engine.mouseSensitivity = val;
        const label = this.menuBodyEl.querySelector('#set-sens-val');
        if (label) label.textContent = `${val.toFixed(2)}x`;
      });
      this.menuBodyEl.querySelector('#set-inverty')?.addEventListener('change', (e) => {
        this.hudPrefs.invertY = (e.target as HTMLInputElement).checked;
        writeHudPrefs(this.hudPrefs);
        this.applyAdvancedPrefs();
      });
      this.menuBodyEl.querySelector('#set-shift')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        this.lastPersistedShiftLock = checked;
        store.updateSettings({ shiftLock: checked });
        if (this.engine.shiftLock !== checked) this.engine.toggleShiftLock();
      });
      this.menuBodyEl.querySelector('#set-perf')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        store.updateSettings({ showPerfHud: checked });
        this.updatePerfHud();
      });
      this.menuBodyEl.querySelector('#set-touch')?.addEventListener('change', (e) => {
        this.touchEnabled = (e.target as HTMLInputElement).checked;
        store.updateSettings({ touchControls: this.touchEnabled });
        this.touchHudEl.classList.toggle('hidden', !this.touchEnabled);
        this.container.classList.toggle('is-touch-hud', this.touchEnabled);
      });
    }
  }

  private updatePerfHud(): void {
    const show = store.get().settings.showPerfHud;
    this.perfHudEl.classList.toggle('hidden', !show);
    if (!show) return;
    const p = this.engine.getPerfReport();
    const fps = p.avgFrameMs > 0 ? Math.round(1000 / p.avgFrameMs) : 60;
    const pingText = this.getPingText();
    this.perfHudEl.textContent = `${p.backend} · ${fps} FPS · GPU ${p.avgGpuMs.toFixed(1)}ms${pingText ? ` · ${pingText}` : ''}`;
  }

  public leaveGame(): void {
    if (this.disposed) return;
    const summary = this.finalizeSession();
    this.dispose();
    this.onLeave(summary);
  }

  private leaveAndSwitch(targetPlaceId: string): void {
    if (this.disposed) return;
    this.finalizeSession();
    this.dispose();
    this.onSwitchPlace(targetPlaceId);
  }

  private finalizeSession(): SessionSummary {
    const placeId = this.currentPlaceId;
    const rounds = Math.max(0, this.sessionRounds);
    if (platformApi.isOnlineMode()) {
      if (platformApi.isOnline() && platformApi.currentUser) {
        platformApi
          .recordSessionResult(placeId, this.sessionKos, this.sessionWins, rounds, this.sessionChat, this.sessionObbyBest)
          .then((res) => {
            const totalTix = res.earnedTix + (res.streakBonus?.awarded ? res.streakBonus.bonusTix : 0);
            const totalBux = res.earnedBux + (res.streakBonus?.awarded ? res.streakBonus.bonusBux : 0);
            if (totalTix > 0 || totalBux > 0 || res.newBadges.length > 0) {
              this.onAsyncSessionReward?.({
                placeId,
                earnedTix: totalTix,
                earnedBux: totalBux,
                newBadges: res.newBadges,
              });
            }
          })
          .catch(() => {});
      }
      return { placeId, earnedTix: 0, earnedBux: 0, newBadges: [] };
    }
    const official = PLACE_BY_ID[placeId as PlaceId];
    if (!official) {
      return { placeId, earnedTix: 0, earnedBux: 0, newBadges: [] };
    }
    const res = store.recordSessionResult(
      official.id,
      this.sessionKos,
      this.sessionWins,
      rounds,
      this.sessionChat,
      this.sessionObbyBest
    );
    const totalTix = res.earnedTix + (res.streakBonus?.awarded ? res.streakBonus.bonusTix : 0);
    const totalBux = res.earnedBux + (res.streakBonus?.awarded ? res.streakBonus.bonusBux : 0);
    return {
      placeId,
      earnedTix: totalTix,
      earnedBux: totalBux,
      newBadges: res.newBadges,
    };
  }

  // --- HudBridge Implementation ---
  private resetTouchTracking = (): void => {
    this.joyTouchId = null;
    this.camTouchId = null;
    this.pinchDist = 0;
    if (this.joyKnobEl) this.joyKnobEl.style.transform = 'translate3d(0, 0, 0)';
    this.engine?.setVirtualMove(0, 0);
    this.engine?.setVirtualButton(BTN_JUMP, false);
    this.engine?.setVirtualButton(BTN_USE, false);
    this.engine?.setVirtualButton(BTN_LUNGE, false);
    this.engine?.setVirtualButton(BTN_INTERACT, false);
    this.container?.querySelectorAll('#gc-t-jump, #gc-t-use, #gc-t-lunge, #gc-t-interact').forEach((el) => {
      el.classList.remove('is-pressed');
    });
  };

  public onPhaseChange(phase: AppPhase): void {
    if (phase !== 'playing') {
      this.resetTouchTracking();
      this.camHintEl?.classList.add('hidden');
      window.clearTimeout(this.camHintTimer);
    }
    if (this.disposed) return;
    if (phase === 'playing' && this.pendingTeleportPlace) {
      this.hideTeleportPrompt();
    }
    const showMenu = phase === 'paused' && !this.pendingTeleportPlace;
    this.menuOverlay.classList.toggle('hidden', !showMenu);
    if (showMenu) {
      this.renderMenuBody();
      if (!this.releaseMenuFocusTrap) {
        this.releaseMenuFocusTrap = trapModalFocus(this.menuOverlay, {
          onEscape: () => this.engine.setPhase('playing'),
          restoreFocusTo: this.canvas,
        });
      }
    } else if (this.releaseMenuFocusTrap) {
      this.releaseMenuFocusTrap();
      this.releaseMenuFocusTrap = null;
    }
  }

  public onChat(msg: ChatMessage): void {
    if (!msg.system && this.mutedChatPlayers.has(msg.sender.toLowerCase())) return;
    this.chatMessages.push(msg);
    if (this.chatMessages.length > 40) this.chatMessages.shift();
    const row = document.createElement('div');
    if (msg.system) {
      row.className = 'text-rb-tix font-bold';
      row.textContent = `[${msg.sender}] ${msg.text}`;
    } else {
      const s = document.createElement('span');
      s.className = 'font-bold text-[#9fd8ff]';
      s.textContent = `${msg.sender}: `;
      row.appendChild(s);
      row.appendChild(document.createTextNode(msg.text));
    }
    this.chatListEl.appendChild(row);
    while (this.chatListEl.childElementCount > 40) {
      this.chatListEl.firstElementChild?.remove();
    }
    this.chatListEl.scrollTop = this.chatListEl.scrollHeight;
  }

  public onClearChat(): void {
    this.chatMessages = [];
    if (this.chatListEl) this.chatListEl.innerHTML = '';
  }

  public onAnnouncement(text: string): void {
    this.announceEl.textContent = text;
    this.announceEl.classList.remove('hidden');
    window.clearTimeout(this.announceTimer);
    this.announceTimer = window.setTimeout(() => {
      this.announceEl.classList.add('hidden');
    }, 3800);
  }

  public onDisasterAlert(primary: number, secondary: number, event: number, mapName: string): void {
    const pMeta = DISASTER_META[primary] || DISASTER_META[0];
    const sMeta = event === EVENT_DOUBLE_DISASTER && secondary > 0 ? DISASTER_META[secondary] : null;
    const eMeta = event !== EVENT_NONE ? DISASTER_EVENT_META[event] : null;
    const title = sMeta ? `${pMeta.name} + ${sMeta.name}` : pMeta.name;
    this.disasterCardEl.style.borderColor = pMeta.accentColor;
    this.disasterCardEl.innerHTML = `
      <div class="text-rb-sm font-bold uppercase text-rb-danger">DISASTER WARNING · ${escapeHtml(mapName)}</div>
      <div class="text-base font-bold text-rb-text mt-0.5">${escapeHtml(title)}</div>
      <div class="text-xs text-rb-text-2 mt-0.5">${escapeHtml(pMeta.warning)}</div>
      <div class="text-[11px] font-bold text-rb-warning mt-1">Tip: ${escapeHtml(pMeta.tip)}</div>
      ${eMeta ? `<div class="mt-1.5 inline-block px-2 py-0.5 bg-rb-warning hud-tag text-rb-sm font-bold text-white">EVENT: ${escapeHtml(eMeta.name)} — ${escapeHtml(eMeta.desc)}</div>` : ''}
    `;
    this.disasterCardEl.classList.remove('hidden');
    this.disasterAlertActive = true;
    this.lastDisasterKey = '';
    window.clearTimeout(this.disasterAlertTimer);
    this.disasterAlertTimer = window.setTimeout(() => {
      this.disasterAlertActive = false;
      this.disasterCardEl.classList.add('hidden');
    }, 4800);
  }

  private appendScriptLog(line: string): void {
    if (!this.scriptDebugEl) return;
    this.scriptDebugEl.classList.remove('hidden');
    const host = this.scriptDebugEl.querySelector('#gc-script-debug-lines');
    if (!host) return;
    const row = document.createElement('div');
    row.textContent = line;
    host.appendChild(row);
    while (host.children.length > 20) host.firstChild?.remove();
    this.scriptDebugEl.scrollTop = this.scriptDebugEl.scrollHeight;
  }

  public onSyncHud(world: WorldState, localSlot: number, shiftLock: boolean): void {
    if (this.disposed || !this.engine) return;
    if (this.req.customPlace) {
      this.modeTitleEl.textContent = this.req.customPlace.title;
    } else {
      const place = PLACE_BY_MODE[world.mode];
      if (place) {
        this.currentPlaceId = place.id;
        this.modeTitleEl.textContent = place.title;
      }
    }
    const sec = Math.max(0, Math.ceil(world.roundTimer));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    this.timerEl.textContent = `${m}:${s < 10 ? '0' : ''}${s}`;

    if (world.mode === MODE_DISASTER || world.disasterModeEnabled) {
      const mapMeta = DISASTER_MAPS[world.disasterMapId] || DISASTER_MAPS[0];
      if (world.mode === MODE_DISASTER && mapMeta?.name) {
        this.modeTitleEl.textContent = `Natural Disaster · ${mapMeta.name}`;
      }

      this.disasterPhaseEl.classList.remove('hidden');
      if (world.disasterPhase === DISASTER_PHASE_INTERMISSION) {
        this.disasterPhaseEl.textContent = 'INTERMISSION';
        this.disasterPhaseEl.className = 'text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 hud-tag whitespace-nowrap bg-rb-navy text-white';
      } else if (world.disasterPhase === DISASTER_PHASE_GRACE) {
        this.disasterPhaseEl.textContent = 'EXPLORE';
        this.disasterPhaseEl.className = 'text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 hud-tag whitespace-nowrap bg-rb-warning text-white';
      } else if (world.disasterPhase === DISASTER_PHASE_ACTIVE) {
        this.disasterPhaseEl.textContent = 'SURVIVE';
        this.disasterPhaseEl.className = 'text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 hud-tag whitespace-nowrap bg-[#c0281c] text-white';
      } else {
        this.disasterPhaseEl.textContent = 'RECAP';
        this.disasterPhaseEl.className = 'text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 hud-tag whitespace-nowrap bg-[#1a7f2e] text-white';
      }

      if (world.disasterPhase === DISASTER_PHASE_ACTIVE && world.disasterType > 0) {
        const d1 = DISASTER_NAMES[world.disasterType] || 'Disaster';
        const d2 = world.disasterEvent === EVENT_DOUBLE_DISASTER && world.disasterType2 > 0 ? ` + ${DISASTER_NAMES[world.disasterType2]}` : '';
        this.disasterEl.textContent = `· ${d1}${d2}`;
        this.disasterEl.classList.remove('hidden');

        const alertKey = `${world.roundId}:${world.disasterMapId}:${world.disasterType}:${world.disasterType2}:${world.disasterEvent}`;
        if (alertKey !== this.lastClientDisasterKey) {
          this.lastClientDisasterKey = alertKey;
          if (!this.disasterAlertActive) {
            this.onDisasterAlert(world.disasterType, world.disasterType2, world.disasterEvent, mapMeta?.name ?? '');
          }
        }
      } else {
        this.disasterEl.classList.add('hidden');
      }

      if (world.disasterPhase === DISASTER_PHASE_ACTIVE && world.disasterEvent !== EVENT_NONE) {
        const evMeta = DISASTER_EVENT_META[world.disasterEvent];
        (this.disasterEventEl.lastElementChild as HTMLElement).textContent = evMeta ? evMeta.name : '';
        this.disasterEventEl.classList.toggle('hidden', !evMeta);
      } else {
        this.disasterEventEl.classList.add('hidden');
      }

      if (!this.disasterAlertActive) {
        if (world.disasterPhase === DISASTER_PHASE_INTERMISSION) {
          const dKey = `intermission:${mapMeta.name}:${mapMeta.tagline}:${sec}`;
          if (dKey !== this.lastDisasterKey) {
            this.lastDisasterKey = dKey;
            this.disasterCardEl.style.borderColor = '#134a8a';
            this.disasterCardEl.innerHTML = `
              <div class="text-rb-sm font-bold uppercase text-rb-blue">LOBBY INTERMISSION</div>
              <div class="text-sm font-bold text-rb-text mt-0.5">Next Map: ${escapeHtml(mapMeta.name)}</div>
              <div class="text-[11px] text-rb-text-2 mt-0.5">${escapeHtml(mapMeta.tagline)}</div>
              <div class="text-xs font-mono font-bold text-rb-success mt-1">Deploying in ${sec}s...</div>
            `;
          }
          this.disasterCardEl.classList.remove('hidden');
        } else if (world.disasterPhase === DISASTER_PHASE_GRACE) {
          const graceSec = Math.max(1, Math.ceil(world.disasterGraceTimer));
          const dKey = `grace:${mapMeta.name}:${graceSec}`;
          if (dKey !== this.lastDisasterKey) {
            this.lastDisasterKey = dKey;
            this.disasterCardEl.style.borderColor = '#b45309';
            this.disasterCardEl.innerHTML = `
              <div class="text-rb-sm font-bold uppercase text-rb-warning">GET READY · ${escapeHtml(mapMeta.name)}</div>
              <div class="text-xs font-bold text-rb-text mt-0.5">Explore the map — disaster hits in ${graceSec}s!</div>
            `;
          }
          this.disasterCardEl.classList.remove('hidden');
        } else {
          this.lastDisasterKey = '';
          this.disasterCardEl.classList.add('hidden');
        }
      }

    } else {
      this.disasterPhaseEl.classList.add('hidden');
      this.disasterEl.classList.add('hidden');
      this.disasterEventEl.classList.add('hidden');
      if (!this.disasterAlertActive) {
        this.lastDisasterKey = '';
        this.disasterCardEl.classList.add('hidden');
      }
    }

    // Unified death / respawn / elimination indicator across ALL game modes
    const localAlive = world.pAlive[localSlot] === 1;
    const localElim = world.pEliminated[localSlot] === 1;
    if (!localAlive && this.lastLocalAlive === 1) {
      this.localDeathStartMs = performance.now();
    } else if (localAlive) {
      this.localDeathStartMs = 0;
    }
    this.lastLocalAlive = localAlive ? 1 : 0;

    const specTextEl = this.spectatorPillEl.querySelector('#gc-spec-text') as HTMLElement | null;
    const specPrevEl = this.spectatorPillEl.querySelector('#gc-spec-prev') as HTMLElement | null;
    const specNextEl = this.spectatorPillEl.querySelector('#gc-spec-next') as HTMLElement | null;
    const hooks = this.engine as unknown as Bloco1EngineHooks;
    const getSpecTargetName = (): string | null => {
      if (typeof hooks.getSpectateTargetName === 'function') return hooks.getSpectateTargetName();
      if (typeof hooks.spectateSlot === 'number' && hooks.spectateSlot >= 0 && world.pConnected[hooks.spectateSlot]) {
        return world.pNames[hooks.spectateSlot] || null;
      }
      return null;
    };
    const isSpectating = localElim;
    const canCycleSpectator = isSpectating && this.hasSpectatorCycleHook();
    const specTarget = isSpectating ? getSpecTargetName() : null;
    specPrevEl?.classList.toggle('hidden', !canCycleSpectator);
    specNextEl?.classList.toggle('hidden', !canCycleSpectator);

    if ((world.mode === MODE_DISASTER || world.disasterModeEnabled) && world.roundPhase === 'active' && localElim) {
      const label = specTarget
        ? `Spectating: ${specTarget} · Next round in ${sec}s`
        : `Spectating from Lobby · Next round in ${sec}s`;
      if (specTextEl) specTextEl.textContent = label;
      this.spectatorPillEl.classList.remove('hidden');
    } else if (localElim) {
      const base = specTarget ? `Spectating: ${specTarget}` : 'Eliminated — Spectating';
      const label = sec > 0 ? `${base} · Next round in ${sec}s` : base;
      if (specTextEl) specTextEl.textContent = label;
      this.spectatorPillEl.classList.remove('hidden');
    } else if (!localAlive) {
      const respawnLeft = world.pRespawn[localSlot] > 0
        ? Math.max(1, Math.ceil(world.pRespawn[localSlot]))
        : Math.max(1, Math.ceil(3 - (performance.now() - this.localDeathStartMs) / 1000));
      if (specTextEl) specTextEl.textContent = `Respawning in ${respawnLeft}s`;
      this.spectatorPillEl.classList.remove('hidden');
    } else {
      this.spectatorPillEl.classList.add('hidden');
    }

    // Subtle damage vignette driven by pHitFlash (respects prefers-reduced-motion)
    const hitFlash = Math.max(0, Math.min(1, world.pHitFlash[localSlot] || 0));
    if (this.damageVignetteEl) {
      const maxAlpha = this.reducedMotion ? 0.22 : 0.6;
      const alpha = hitFlash > 0.01 ? (hitFlash * maxAlpha).toFixed(3) : '0';
      if (this.damageVignetteEl.style.opacity !== alpha) {
        this.damageVignetteEl.style.opacity = alpha;
      }
    }

    // Creator Script HUD Stat pill (#gc-script-hud)
    const hudLabel = world.customHudLabel ? world.customHudLabel.trim() : '';
    if (hudLabel) {
      const hudVal = world.customHudValue ? world.customHudValue.trim() : '';
      this.scriptHudEl.textContent = hudVal ? `${hudLabel}: ${hudVal}` : hudLabel;
      this.scriptHudEl.classList.remove('hidden');
    } else {
      this.scriptHudEl.classList.add('hidden');
    }

    this.persistShiftLock(shiftLock);
    this.persistMuted(this.engine.sound.isMuted());
    this.shiftBtn.textContent = shiftLock ? 'Shift-Lock: ON' : 'Shift-Lock';
    const audioOff = this.engine.sound.isMuted() || this.engine.sound.getVolume() <= 0.001;
    this.audioBtn.textContent = audioOff ? 'SFX Off' : 'SFX On';
    if (this.touchShiftBtn) {
      this.touchShiftBtn.classList.toggle('bg-[#134a8ae6]', shiftLock);
      this.touchShiftBtn.classList.toggle('border-[#ffdf33]', shiftLock);
      this.touchShiftBtn.classList.toggle('bg-black/50', !shiftLock);
      this.touchShiftBtn.classList.toggle('border-white/50', !shiftLock);
    }
    const eqNow = world.pToolSlot[localSlot];
    const activeToolId = eqNow > 0
      ? (world.customTools ? world.customTools[eqNow - 1] : (MODE_TOOLS[world.mode]?.[eqNow - 1]?.id ?? 0))
      : 0;
    const isRangedTool = activeToolId === TOOL_ROCKET || activeToolId === TOOL_SLINGSHOT || activeToolId === TOOL_SNOWBALL ||
      (activeToolId >= TOOL_CUSTOM_BASE && ['blaster', 'launcher', 'wand', 'staff'].includes(world.getCustomToolDef(activeToolId)?.shape || 'blaster'));
    if (this.touchAimBtn) {
      this.touchAimBtn.disabled = !isRangedTool;
      this.touchAimBtn.classList.toggle('hidden', !isRangedTool);
      const aimOn = isRangedTool && this.engine.aiming;
      this.touchAimBtn.classList.toggle('bg-[#134a8ae6]', aimOn);
      this.touchAimBtn.classList.toggle('border-[#ffdf33]', aimOn);
      this.touchAimBtn.classList.toggle('bg-black/50', !aimOn);
      this.touchAimBtn.classList.toggle('border-white/50', !aimOn);
    }

    // Health bar (respects world.pMaxHp)
    const maxHp = Math.max(1, Math.round(world.pMaxHp[localSlot] || 100));
    const hp = Math.max(0, Math.round(world.pHp[localSlot]));
    const pct = Math.max(0, Math.min(100, (hp / maxHp) * 100));
    this.hpTextEl.textContent = maxHp !== 100 ? `${hp}/${maxHp}` : `${hp}`;
    this.hpFillEl.style.width = `${pct}%`;
    this.hpGhostEl.style.width = `${pct}%`;
    this.hpFillEl.style.backgroundColor = pct > 50 ? '#2ecc40' : pct > 25 ? '#f5c52b' : '#e03a2a';

    // Hotbar (up to 6 slots including Creator Custom Tools)
    const tools = world.customTools
      ? world.customTools.map((id, idx) => {
          if (id >= TOOL_CUSTOM_BASE) {
            const cdef = world.getCustomToolDef(id);
            return { id, name: cdef?.name || 'Custom', key: idx + 1, shape: cdef?.shape || 'blaster', colorIdx: cdef?.colorIdx ?? 6 };
          }
          return { id, name: ['', 'Sword', 'Rocket', 'Sling', 'Bomb', 'Snow'][id] || 'Tool', key: idx + 1, shape: '', colorIdx: 0 };
        })
      : (MODE_TOOLS[world.mode] || []).map((t) => ({ id: t.id, name: t.name, key: t.key, shape: '', colorIdx: 0 }));
    const eq = world.pToolSlot[localSlot];
    const hbKey = `${world.mode}:${tools.map((t) => `${t.id}:${t.name}`).join(',')}:${eq}`;
    if (hbKey !== this.lastHotbarKey) {
      this.lastHotbarKey = hbKey;
      this.hotbarEl.innerHTML = tools
        .map((t) => {
          const active = eq === t.key;
          let iconHtml = toolSvg(t.id);
          if (!iconHtml && t.id >= TOOL_CUSTOM_BASE) {
            const shapeToUi: Record<string, UiIconName> = {
              sword: 'sword', hammer: 'sword', blaster: 'slingshot', launcher: 'rocket', staff: 'bomb', wand: 'star',
            };
            const hex = BRICK_PALETTE[t.colorIdx]?.hex || '#38bdf8';
            iconHtml = `<span class="w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center border border-white/40" style="background:${hex}">${uiIcon(shapeToUi[t.shape] || 'sword', 'w-4 h-4 sm:w-5 sm:h-5')}</span>`;
          }
          return `
            <button data-slot="${t.key}" type="button" tabindex="-1"
              class="${active ? 'classic-slot-active' : 'classic-slot'} w-12 h-12 sm:w-16 sm:h-16 rounded flex flex-col items-center justify-center relative overflow-hidden cursor-pointer touch-manipulation select-none">
              <span class="hud-slot-key absolute top-0.5 left-1.5 text-rb-sm font-mono font-bold text-white/80 z-[2]">${t.key}</span>
              ${iconHtml}
              <span class="hud-slot-label text-rb-sm font-bold text-white hud-text-shadow truncate max-w-[44px] sm:max-w-[58px] mt-0.5 z-[2]">${escapeHtml(t.name.split(' ')[0])}</span>
              <span data-cd-overlay="${t.key}" class="pointer-events-none absolute inset-x-0 bottom-0 bg-black/55 border-t border-[#ffdf33]/80 z-[1]" style="height:0%;opacity:0"></span>
            </button>
          `;
        })
        .join('');
      this.hotbarEl.querySelectorAll<HTMLButtonElement>('button[data-slot]').forEach((b) => {
        let lastPointerEquipMs = 0;
        const slotNum = Number(b.dataset.slot);
        b.addEventListener('pointerdown', (e) => {
          if (e.pointerType !== 'touch' && (!e.isPrimary || e.button !== 0)) return;
          e.preventDefault();
          e.stopPropagation();
          lastPointerEquipMs = performance.now();
          this.engine.equipToolSlot(slotNum);
        });
        b.addEventListener('click', () => {
          if (performance.now() - lastPointerEquipMs < 400) return;
          this.engine.equipToolSlot(slotNum);
        });
      });
    }

    // Update hotbar cooldown overlay from world.pCooldown
    const cd = Math.max(0, world.pCooldown[localSlot] || 0);
    if (cd <= 0.01) {
      this.lastCooldownPeak = 0;
      this.lastCooldownRatio = 0;
    } else {
      if (cd > this.lastCooldownPeak) this.lastCooldownPeak = cd;
      this.lastCooldownRatio = Math.max(0, Math.min(1, cd / Math.max(0.1, this.lastCooldownPeak)));
    }
    this.hotbarEl.querySelectorAll<HTMLElement>('[data-cd-overlay]').forEach((ov) => {
      const slot = Number(ov.dataset.cdOverlay);
      if (slot === eq && this.lastCooldownRatio > 0.01) {
        ov.style.height = `${Math.round(this.lastCooldownRatio * 100)}%`;
        ov.style.opacity = '1';
      } else if (ov.style.opacity !== '0') {
        ov.style.height = '0%';
        ov.style.opacity = '0';
      }
    });

    // Leaderboard (grouped by team when world.teamDefs.length > 0)
    const rows: Array<{ slot: number; name: string; wins: number; kos: number; team: number }> = [];
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!world.pConnected[i]) continue;
      rows.push({ slot: i, name: world.pNames[i], wins: world.pWins[i], kos: world.pKos[i], team: world.pTeam[i] });
    }
    if (world.teamDefs.length > 0) {
      const teamScoresSig = world.teamDefs.map((t) => `${t.id}:${t.name}:${world.teamScores[t.id] || 0}`).join(',');
      const lbKey = `T|${teamScoresSig}|${rows.map((r) => `${r.slot}:${r.team}:${r.name}:${r.wins}:${r.kos}`).join('|')}`;
      if (lbKey !== this.lastLbKey) {
        this.lastLbKey = lbKey;
        const knownIds = new Set(world.teamDefs.map((t) => t.id));
        const groups = world.teamDefs.map((t) => {
          const members = rows.filter((r) => r.team === t.id).sort((a, b) => b.wins - a.wins || b.kos - a.kos);
          const sumWins = members.reduce((acc, m) => acc + m.wins, 0);
          const score = world.teamScores[t.id] !== 0 ? world.teamScores[t.id] : sumWins;
          const hex = t.hex || BRICK_PALETTE[t.colorIdx]?.hex || '#2563eb';
          return { id: t.id, name: t.name, hex, score, members };
        });
        groups.sort((a, b) => b.score - a.score || a.id - b.id);
        const unassigned = rows.filter((r) => !knownIds.has(r.team)).sort((a, b) => b.wins - a.wins || b.kos - a.kos);
        const parts: string[] = [];
        for (const g of groups) {
          const safeHex = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(g.hex) ? g.hex : '#3b82f6';
          const fg = contrastTextForHex(safeHex);
          parts.push(`
            <div class="px-2.5 py-0.5 flex items-center justify-between text-[11px] font-bold" style="background:${safeHex};color:${fg}">
              <span class="truncate max-w-[140px]">${escapeHtml(g.name)}</span>
              <span class="font-mono tabular-nums">${g.score}</span>
            </div>
          `);
          for (const r of g.members) {
            parts.push(`
              <div class="px-2.5 py-1 flex items-center justify-between ${r.slot === localSlot ? 'bg-[#ffd426] text-[#3d2600] font-bold' : 'text-white hud-text-shadow'}">
                <span class="truncate max-w-[118px]">${escapeHtml(r.name)}</span>
                <span class="flex gap-4 font-mono tabular-nums"><span>${r.wins}</span><span>${r.kos}</span></span>
              </div>
            `);
          }
        }
        if (unassigned.length > 0) {
          parts.push(`<div class="px-2.5 py-0.5 text-[11px] font-bold bg-[#334155] text-white">Neutral</div>`);
          for (const r of unassigned) {
            parts.push(`
              <div class="px-2.5 py-1 flex items-center justify-between ${r.slot === localSlot ? 'bg-[#ffd426] text-[#3d2600] font-bold' : 'text-white hud-text-shadow'}">
                <span class="truncate max-w-[118px]">${escapeHtml(r.name)}</span>
                <span class="flex gap-4 font-mono tabular-nums"><span>${r.wins}</span><span>${r.kos}</span></span>
              </div>
            `);
          }
        }
        this.lbBody.innerHTML = parts.join('');
      }
    } else {
      rows.sort((a, b) => b.wins - a.wins || b.kos - a.kos);
      const lbKey = rows.map((r) => `${r.slot}:${r.name}:${r.wins}:${r.kos}`).join('|');
      if (lbKey !== this.lastLbKey) {
        this.lastLbKey = lbKey;
        this.lbBody.innerHTML = rows
          .map((r) => `
            <div class="px-2.5 py-1 flex items-center justify-between ${r.slot === localSlot ? 'bg-[#ffd426] text-[#3d2600] font-bold' : 'text-white hud-text-shadow'}">
              <span class="truncate max-w-[118px]">${escapeHtml(r.name)}</span>
              <span class="flex gap-4 font-mono tabular-nums"><span>${r.wins}</span><span>${r.kos}</span></span>
            </div>
          `)
          .join('');
      }
    }

    if (this.dsPanelEl && !this.dsPanelEl.classList.contains('hidden')) {
      this.renderPlaytestDataStorePanel();
    }
  }

  private updateCrosshairFrame(x: number, y: number, overEnemy: boolean, visible: boolean): void {
    if (this.disposed) return;
    if (visible !== this.lastCrosshairVisible) {
      this.lastCrosshairVisible = visible;
      this.crosshairEl.classList.toggle('hidden', !visible);
    }
    if (visible) {
      this.crosshairEl.style.left = `${Math.round(x)}px`;
      this.crosshairEl.style.top = `${Math.round(y)}px`;
      const onCd = this.lastCooldownRatio > 0.02;
      this.crosshairEl.style.color = onCd ? '#f59e0b' : (overEnemy ? '#ff4757' : (this.engine.aiming ? '#ffdf33' : '#ffffff'));
      this.crosshairEl.style.opacity = onCd ? '0.55' : '1';
      this.crosshairEl.style.transform = `translate(-50%, -50%) scale(${this.engine.aiming ? 0.8 : (onCd ? 1.12 : 1.0)})`;
    }
  }

  private renderPlaytestDataStorePanel(): void {
    if (!this.dsBodyEl) return;
    const ds = this.engine.getPlaytestDataStore();
    const snap = ds.snapshot();
    const sig = JSON.stringify(snap);
    if (sig === this.lastDsKey) return;
    this.lastDsKey = sig;

    const playerEntries = Object.entries(snap.players);
    const globalEntries = Object.entries(snap.globals);
    const boardEntries = Object.entries(snap.boards);
    const parts: string[] = [];

    parts.push(`<div class="font-bold text-[#93c5fd]">Players (${playerEntries.length})</div>`);
    if (playerEntries.length === 0) {
      parts.push(`<div class="text-white/60">No player keys saved yet.</div>`);
    } else {
      for (const [slotStr, rec] of playerEntries) {
        parts.push(`<div class="text-[#fde68a] font-bold mt-1">Player ${Number(slotStr) + 1}</div>`);
        for (const [k, v] of Object.entries(rec)) {
          parts.push(`<div class="flex items-center justify-between gap-1 pl-1">
            <span class="truncate">${escapeHtml(k)} = ${escapeHtml(String(v))}</span>
            <button data-ds-del-p="${escapeHtml(slotStr)}" data-ds-key="${escapeHtml(k)}" type="button" tabindex="-1" class="text-[#fca5a5] hover:underline cursor-pointer shrink-0">del</button>
          </div>`);
        }
      }
    }

    parts.push(`<div class="font-bold text-[#93c5fd] mt-2">Globals (${globalEntries.length})</div>`);
    if (globalEntries.length === 0) {
      parts.push(`<div class="text-white/60">No global keys saved yet.</div>`);
    } else {
      for (const [k, v] of globalEntries) {
        parts.push(`<div class="flex items-center justify-between gap-1 pl-1">
          <span class="truncate">${escapeHtml(k)} = ${escapeHtml(String(v))}</span>
          <button data-ds-del-g="${escapeHtml(k)}" type="button" tabindex="-1" class="text-[#fca5a5] hover:underline cursor-pointer shrink-0">del</button>
        </div>`);
      }
    }

    parts.push(`<div class="font-bold text-[#93c5fd] mt-2">Leaderboards (${boardEntries.length})</div>`);
    if (boardEntries.length === 0) {
      parts.push(`<div class="text-white/60">No leaderboards yet.</div>`);
    } else {
      for (const [board, list] of boardEntries) {
        parts.push(`<div class="flex items-center justify-between gap-1 mt-1">
          <span class="text-[#fde68a] font-bold truncate">${escapeHtml(board)}</span>
          <button data-ds-clr-b="${escapeHtml(board)}" type="button" tabindex="-1" class="text-[#fca5a5] hover:underline cursor-pointer shrink-0">clear</button>
        </div>`);
        for (const row of list.slice(0, 5)) {
          parts.push(`<div class="pl-1 text-white/85 truncate">${escapeHtml(row.name)}: ${row.score}</div>`);
        }
      }
    }

    this.dsBodyEl.innerHTML = parts.join('');
    this.dsBodyEl.querySelectorAll<HTMLButtonElement>('[data-ds-del-p]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ds.deletePlayerKey(Number(btn.dataset.dsDelP), btn.dataset.dsKey || '');
        this.lastDsKey = '';
        this.renderPlaytestDataStorePanel();
      });
    });
    this.dsBodyEl.querySelectorAll<HTMLButtonElement>('[data-ds-del-g]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ds.saveGlobal(btn.dataset.dsDelG || '', null);
        this.lastDsKey = '';
        this.renderPlaytestDataStorePanel();
      });
    });
    this.dsBodyEl.querySelectorAll<HTMLButtonElement>('[data-ds-clr-b]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ds.clearBoard(btn.dataset.dsClrB || '');
        this.lastDsKey = '';
        this.renderPlaytestDataStorePanel();
      });
    });
  }

  public onProjectLabels(
    world: WorldState,
    vp: Float32Array,
    width: number,
    height: number,
    localSlot: number,
    firstPerson: boolean
  ): void {
    if (this.disposed) return;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const node = this.labelNodes[i];
      if (!world.pConnected[i] || !world.pAlive[i] || (i === localSlot && firstPerson)) {
        node.classList.add('hidden');
        continue;
      }
      const ok = projectWorldToScreen(this.projScratch, vp, world.pPosX[i], world.pPosY[i] + 6.25, world.pPosZ[i], width, height);
      if (!ok || this.projScratch[2] > 1.0) {
        node.classList.add('hidden');
        continue;
      }
      node.classList.remove('hidden');
      node.style.transform = `translate3d(${Math.round(this.projScratch[0])}px, ${Math.round(this.projScratch[1])}px, 0) translate(-50%, -100%)`;
      this.labelNameEls[i].textContent = world.pNames[i];
      const sp = this.labelSpeechEls[i];
      const hasSpeech = world.pSpeechTimer[i] > 0 && !!world.pSpeech[i];
      if (hasSpeech && !this.mutedChatPlayers.has((world.pNames[i] || '').toLowerCase())) {
        sp.textContent = world.pSpeech[i];
        sp.classList.remove('hidden');
      } else {
        sp.classList.add('hidden');
      }
    }

    const portalCoords: ReadonlyArray<[number, number]> = [
      [-32, -26], [-16, -32], [0, -35], [16, -32], [32, -26],
    ];
    for (let i = 0; i < 5; i++) {
      const node = this.portalNodes[i];
      if (world.mode !== MODE_HUB || this.req.customPlace) {
        node.classList.add('hidden');
        continue;
      }
      const ok = projectWorldToScreen(this.projScratch, vp, portalCoords[i][0], 11.8, portalCoords[i][1], width, height);
      if (!ok) {
        node.classList.add('hidden');
        continue;
      }
      node.classList.remove('hidden');
      node.style.transform = `translate3d(${Math.round(this.projScratch[0])}px, ${Math.round(this.projScratch[1])}px, 0) translate(-50%, -100%)`;
    }

    // Update ClickDetector floating hover pill
    const clickInfo = this.engine.getHoveredClickInfo();
    if (clickInfo) {
      this.clickBadgeTextEl.textContent = clickInfo.label;
      this.clickBadgeEl.classList.remove('hidden');
      this.clickBadgeEl.style.transform = `translate3d(${Math.round(clickInfo.x)}px, ${Math.round(clickInfo.y)}px, 0) translate(-50%, -100%)`;
    } else {
      this.clickBadgeEl.classList.add('hidden');
    }

    // Project nearest ProximityPrompt [E] brick above its top surface
    if (this.engine.phase === 'playing' && world.pAlive[localSlot]) {
      const pb = world.findNearestPromptBrick(
        world.pPosX[localSlot],
        world.pPosY[localSlot] + 2.2,
        world.pPosZ[localSlot],
        9.0
      );
      if (pb >= 0) {
        const label = world.getBrickPrompt(pb);
        if (label) {
          this.touchInteractBtn.classList.remove('hidden');
          const ok = projectWorldToScreen(
            this.projScratch,
            vp,
            world.bPosX[pb],
            world.bPosY[pb] + world.bHalfY[pb] + 1.4,
            world.bPosZ[pb],
            width,
            height
          );
          if (ok) {
            this.promptBadgeTextEl.textContent = label;
            this.promptBadgeEl.classList.remove('hidden');
            this.promptBadgeEl.style.transform = `translate3d(${Math.round(this.projScratch[0])}px, ${Math.round(this.projScratch[1])}px, 0) translate(-50%, -100%)`;
          } else {
            this.promptBadgeEl.classList.add('hidden');
          }
          return;
        }
      }
    }
    this.promptBadgeEl.classList.add('hidden');
    this.touchInteractBtn.classList.add('hidden');
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.clearInterval(this.perfTickTimer);
    window.clearTimeout(this.announceTimer);
    window.clearTimeout(this.disasterAlertTimer);
    window.clearTimeout(this.camHintTimer);
    window.clearTimeout(this.copyCodeTimer);
    this.releaseMenuFocusTrap?.();
    this.releaseMenuFocusTrap = null;
    this.releaseTeleportFocusTrap?.();
    this.releaseTeleportFocusTrap = null;
    this.releaseLoadingErrorFocusTrap();
    this.unbindCanvasTouch(this.canvas);
    window.removeEventListener('keydown', this.globalKeyHandler);
    window.removeEventListener('blur', this.resetTouchTracking);
    if (this.req.mode === 'ws-host' || this.req.mode === 'ws-join') {
      platformApi.clearActiveRoomSession();
      platformApi.setRoomHandlers(null, null);
      platformApi.sendWsJson({ type: 'leave_room' });
    } else if (this.req.mode === 'host') {
      this.discovery.stopHostingBeacon();
    }
    this.engine.dispose();
    this.container.remove();
    document.body.dataset.mode = 'portal';
    document.body.dataset.state = 'portal';
  }
}
