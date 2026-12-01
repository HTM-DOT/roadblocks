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
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  BTN_INTERACT,
} from '../engine/physics';
import { projectWorldToScreen } from '../engine/math';
import { DISASTER_MAPS } from '../engine/maps';
import { renderAvatarPortrait } from '../engine/thumbnails';
import { PLACE_BY_ID, PLACE_BY_MODE, type PlaceId } from '../platform/places';
import { platformApi } from '../platform/api';
import type { PublishedPlaceRecord } from '../../server/types';
import { store } from '../platform/store';
import type { DiscoveredServer, ServerDiscovery } from '../platform/discovery';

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

function toolSvg(toolId: number): string {
  switch (toolId) {
    case TOOL_SWORD:
      return `<svg viewBox="0 0 24 24" class="w-7 h-7" fill="none"><path d="M19.5 4.5L10 14M10 14L6.5 10.5M10 14L13.5 17.5M8.2 15.8L4.5 19.5" stroke="#111" stroke-width="3.2" stroke-linecap="round"/><path d="M19.5 4.5L10 14" stroke="#dce6f2" stroke-width="2" stroke-linecap="round"/><path d="M7 11L13 17" stroke="#f5c933" stroke-width="2" stroke-linecap="round"/><path d="M8.2 15.8L4.5 19.5" stroke="#6c4d35" stroke-width="2" stroke-linecap="round"/></svg>`;
    case TOOL_ROCKET:
      return `<svg viewBox="0 0 24 24" class="w-7 h-7" fill="none"><rect x="3" y="8" width="15" height="8" rx="1.5" fill="#4b5563" stroke="#111" stroke-width="1.6"/><rect x="17" y="7" width="4" height="10" rx="1" fill="#e03a2a" stroke="#111" stroke-width="1.5"/><rect x="7" y="15" width="3" height="5" fill="#272c33" stroke="#111" stroke-width="1.4"/></svg>`;
    case TOOL_SLINGSHOT:
      return `<svg viewBox="0 0 24 24" class="w-7 h-7" fill="none"><path d="M7 4L12 12L17 4M12 12V20" stroke="#111" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 4L12 12L17 4M12 12V20" stroke="#f5c933" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 5Q12 8 17 5" stroke="#e03a2a" stroke-width="1.5"/></svg>`;
    case TOOL_BOMB:
      return `<svg viewBox="0 0 24 24" class="w-7 h-7" fill="none"><circle cx="11" cy="14" r="7" fill="#1e2228" stroke="#000" stroke-width="1.8"/><circle cx="9" cy="12" r="2" fill="#e03a2a"/><path d="M15 8L18 4" stroke="#d9a13b" stroke-width="2" stroke-linecap="round"/><circle cx="19" cy="4" r="2" fill="#ffdf33"/></svg>`;
    case TOOL_SNOWBALL:
      return `<svg viewBox="0 0 24 24" class="w-7 h-7" fill="none"><circle cx="12" cy="12" r="7.5" fill="#e6f7ff" stroke="#1c5c8c" stroke-width="1.8"/><circle cx="9.5" cy="9.5" r="2.2" fill="#ffffff"/></svg>`;
    default:
      return '';
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class InPageGameClient implements HudBridge {
  public readonly engine: BloxGameEngine;
  public currentPlaceId: string;

  private container: HTMLElement;
  private discovery: ServerDiscovery;
  private onLeave: (summary: SessionSummary) => void;
  private onSwitchPlace: (targetPlaceId: PlaceId) => void;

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
  private lastClientDisasterKey = '';
  private modeTitleEl!: HTMLElement;
  private timerEl!: HTMLElement;
  private disasterEl!: HTMLElement;
  private scriptHudEl!: HTMLElement;
  private scriptDebugEl: HTMLElement | null = null;
  private perfHudEl!: HTMLElement;
  private shiftBtn!: HTMLButtonElement;
  private audioBtn!: HTMLButtonElement;

  private chatListEl!: HTMLElement;
  private chatForm!: HTMLFormElement;
  private chatInput!: HTMLInputElement;
  private chatMessages: ChatMessage[] = [];

  private lbWrap!: HTMLElement;
  private lbBody!: HTMLElement;
  private lbVisible = true;
  private lastLbKey = '';

  private hotbarEl!: HTMLElement;
  private hpFillEl!: HTMLElement;
  private hpGhostEl!: HTMLElement;
  private hpTextEl!: HTMLElement;
  private lastHotbarKey = '';

  // Classic Esc Platform Menu
  private menuOverlay!: HTMLElement;
  private menuTab: 'main' | 'players' | 'settings' = 'main';
  private menuBodyEl!: HTMLElement;

  // Crossroads Teleport Prompt
  private teleportOverlay!: HTMLElement;
  private teleportTitleEl!: HTMLElement;
  private pendingTeleportPlace: PlaceId | null = null;

  // Pooled 3D labels
  private readonly labelNodes: HTMLElement[] = [];
  private readonly labelNameEls: HTMLElement[] = [];
  private readonly labelSpeechEls: HTMLElement[] = [];
  private readonly portalNodes: HTMLElement[] = [];
  private promptBadgeEl!: HTMLButtonElement;
  private promptBadgeTextEl!: HTMLElement;
  private touchHudEl!: HTMLElement;
  private touchInteractBtn!: HTMLButtonElement;
  private touchEnabled = false;
  private joyTouchId: number | null = null;
  private camTouchId: number | null = null;
  private camTouchLastX = 0;
  private camTouchLastY = 0;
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
    onSwitchPlace: (targetPlaceId: PlaceId) => void
  ) {
    this.req = req;
    this.currentPlaceId = req.placeId;
    this.discovery = discovery;
    this.onLeave = onLeave;
    this.onSwitchPlace = onSwitchPlace;

    this.container = document.createElement('div');
    this.container.id = 'blox-game-client';
    this.container.className = 'fixed inset-0 z-50 bg-[#1b2430] text-white overflow-hidden select-none';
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
      customPlace: req.customPlace ? { title: req.customPlace.title, bricks: req.customPlace.bricks || [], tools: req.customPlace.tools, scripts: req.customPlace.scripts, customSfx: req.customPlace.customSfx, joints: req.customPlace.joints, killPlaneY: req.customPlace.killPlaneY } : undefined,
      onScriptLog: (line) => this.appendScriptLog(line),
      qualityScale: prof.settings.qualityScale,
      volume: prof.settings.volume,
      shiftLock: prof.settings.shiftLock,
      onPortalPrompt: (targetMode) => {
        const target = PLACE_BY_MODE[targetMode];
        if (!target || target.id === this.currentPlaceId) return;
        this.showTeleportPrompt(target.id);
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
      onPlayersChanged: () => this.syncHostBeacon(),
      onCanvasReplaced: (nextCanvas) => this.rebindCanvasTouch(nextCanvas),
    });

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
        this.chatInput.focus();
      } else if (e.code === 'Tab' && this.engine.phase === 'playing') {
        e.preventDefault();
        this.lbVisible = !this.lbVisible;
        this.lbWrap.classList.toggle('hidden', !this.lbVisible);
      }
    };
    window.addEventListener('keydown', this.globalKeyHandler);
    window.addEventListener('blur', this.resetTouchTracking);
    this.wireActions();
  }

  public async start(): Promise<void> {
    await this.engine.initRenderer();
    const prof = store.get();
    const place = PLACE_BY_ID[this.currentPlaceId as PlaceId];
    const placeTitle = this.req.customPlace?.title || place?.title || this.currentPlaceId;
    const uname = platformApi.getActiveUsername();
    const uav = platformApi.getActiveAvatar();
    const uCustom = platformApi.getActiveCustomTShirtPixels();
    if (place) store.recordVisit(place.id);
    platformApi.visitPlace(this.currentPlaceId);

    this.roomCode = (this.req.roomCode || Math.random().toString(36).slice(2, 6)).toUpperCase();
    this.serverId = 'srv-' + this.roomCode + '-' + Math.random().toString(36).slice(2, 6);

    if (this.req.mode === 'ws-host' || this.req.mode === 'ws-join') {
      const ws = await platformApi.waitForWebSocket(5000);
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
            this.onAnnouncement('Connection interrupted — reconnecting...');
          } else if (ev.type === 'ws_reconnected' && ev.ws) {
            this.engine.net.rebindWebSocket(ev.ws as WebSocket, typeof ev.slot === 'number' ? ev.slot : undefined);
            this.onAnnouncement('Reconnected to Online Server!');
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
        placeId: (place?.id || 'crossroads'),
        serverName: this.req.serverName || `${uname}'s ${place?.shortTitle || placeTitle}`,
        hostName: prof.username,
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
      this.serverId = this.req.targetServer.serverId;
      this.roomCode = this.req.targetServer.roomCode;
      await this.engine.net.joinLanDirectoryServer(
        this.serverId,
        this.discovery.getLanUrl(),
        uname,
        uav
      );
    }

    this.engine.startGame();
    this.perfTickTimer = window.setInterval(() => this.updatePerfHud(), 500);
    this.updatePerfHud();
  }

  private syncHostBeacon(): void {
    if (this.req.mode !== 'host' || this.disposed) return;
    this.discovery.updateHostedServer({
      placeId: (PLACE_BY_ID[this.currentPlaceId as PlaceId]?.id || 'crossroads'),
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

        <!-- Shift-Lock Crosshair -->
        <div id="blox-crosshair" class="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-20 hidden">
          <svg width="24" height="24" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="2.2" fill="#fff" stroke="#000" stroke-width="1.2"/>
            <path d="M12 2V7M12 17V22M2 12H7M17 12H22" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>
          </svg>
        </div>

        <!-- Classic In-Game Top Bar -->
        <div class="fixed top-0 left-0 right-0 h-10 bg-[#1e232ae0] border-b border-black/80 px-2.5 flex items-center justify-between gap-3 z-20">
          <div class="flex items-center gap-2.5 min-w-0">
            <button id="gc-btn-menu" type="button" tabindex="-1"
              class="classic-btn-blue text-white text-xs font-extrabold px-2.5 py-1 rounded cursor-pointer flex items-center gap-1.5 whitespace-nowrap">
              <span>&#9776;</span><span>Menu [Esc]</span>
            </button>
            <span class="font-black tracking-wide text-xs bg-[#cc2419] text-white px-1.5 py-0.5 rounded-xs border border-black/40 whitespace-nowrap">ROADBLOCKS</span>
            <span class="text-white/30">|</span>
            <span id="gc-mode" class="text-xs sm:text-sm font-bold text-white truncate">${escapeHtml(displayTitle)}</span>
            <span class="text-white/30">·</span>
            <span id="gc-timer" class="text-xs sm:text-sm font-mono font-bold text-[#ffdf33] tabular-nums whitespace-nowrap">0:00</span>
            <span id="gc-disaster-phase" class="hidden text-[11px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded-xs whitespace-nowrap"></span>
            <span id="gc-disaster" class="hidden text-xs font-bold text-[#ffd180] bg-[#7c2d12]/85 px-1.5 py-0.5 rounded-xs whitespace-nowrap"></span>
            <span id="gc-disaster-event" class="hidden text-[11px] font-extrabold text-[#f3e8ff] bg-[#6b21a8]/90 border border-purple-300/40 px-1.5 py-0.5 rounded-xs whitespace-nowrap"></span>
            <span id="gc-script-hud" class="hidden text-xs font-bold text-[#93c5fd] bg-[#1e3a8a]/80 border border-blue-400/40 px-2 py-0.5 rounded-xs whitespace-nowrap"></span>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <span id="gc-perf" class="hidden text-[11px] font-mono bg-black/50 border border-white/15 px-2 py-0.5 rounded text-[#86efac]"></span>
            <button id="gc-shiftlock" type="button" tabindex="-1" class="classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer">Shift-Lock</button>
            <button id="gc-audio" type="button" tabindex="-1" class="classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer">SFX On</button>
            ${this.req.isStudioTest ? `<button id="gc-stop-test" type="button" tabindex="-1" class="rbx-btn-red text-white text-xs font-extrabold px-2.5 py-1 rounded cursor-pointer">Stop Testing</button>` : ""}<button id="gc-reset" type="button" tabindex="-1" class="classic-btn text-white text-xs font-bold px-2 py-1 rounded cursor-pointer">Reset [R]</button>
          </div>
        </div>

        <!-- Center Top Announcement Banner -->
        <div id="gc-announce" class="fixed top-12 left-1/2 -translate-x-1/2 max-w-md text-center bg-[#1c2026eb] border border-white/25 rounded px-4 py-1.5 text-xs sm:text-sm font-extrabold text-[#ffdf33] hud-text-shadow hidden pointer-events-none z-30"></div>

        <!-- Natural Disaster Alert / Intermission Card -->
        <div id="gc-disaster-card" class="fixed top-[108px] left-1/2 -translate-x-1/2 w-[340px] max-w-[calc(100vw-24px)] bg-[#14181ff0] border-2 border-white/25 rounded-md px-3.5 py-2.5 text-center shadow-2xl hidden pointer-events-none z-30"></div>

        <!-- Spectator in Lobby Pill -->
        <div id="gc-spectator-pill" class="fixed bottom-24 left-1/2 -translate-x-1/2 bg-[#14181fe6] border border-sky-400/50 rounded-full px-4 py-1 text-xs font-extrabold text-sky-200 shadow-lg hidden pointer-events-none z-20"></div>

        <!-- Top-Left Classic Chat Box -->
        <div class="fixed top-12 left-3 w-72 sm:w-80 z-20">
          <div id="gc-chat-list" class="bg-[#1b1f25b8] border border-white/15 rounded-t px-2.5 py-2 h-32 overflow-y-auto text-xs space-y-1"></div>
          <form id="gc-chat-form" class="flex bg-[#14171cd9] border border-t-0 border-white/15 rounded-b">
            <input id="gc-chat-input" type="text" maxlength="140" placeholder="Press / to chat..."
              class="flex-1 bg-transparent px-2.5 py-1.5 text-xs text-white placeholder-slate-400 outline-none" />
            <button type="submit" tabindex="-1" class="px-2.5 py-1 text-xs font-bold text-[#5bb6ff] hover:text-white cursor-pointer">Send</button>
          </form>
        </div>

        <!-- Top-Right Classic Player Leaderboard -->
        <div id="gc-leaderboard" class="fixed top-12 right-3 w-56 bg-[#1b1f25cc] border border-white/20 rounded classic-bevel z-20">
          <div class="px-2.5 py-1.5 bg-[#292f38e0] border-b border-white/15 flex items-center justify-between text-[11px] font-bold text-slate-200">
            <span>Players [Tab]</span>
            <span class="flex gap-3 tabular-nums"><span>Wins</span><span>KOs</span></span>
          </div>
          <div id="gc-lb-body" class="divide-y divide-white/10 text-xs max-h-56 overflow-y-auto"></div>
        </div>

        <!-- Bottom-Left Classic Health Bar -->
        <div class="fixed bottom-4 left-3 w-52 bg-[#1b1f25d4] border border-white/20 rounded-sm px-2.5 py-1.5 classic-bevel pointer-events-none z-20">
          <div class="flex items-center justify-between text-[11px] font-bold text-white hud-text-shadow mb-1">
            <span>Health</span>
            <span id="gc-hp-text" class="font-mono tabular-nums">100</span>
          </div>
          <div class="h-3 bg-[#101318] border border-black/80 rounded-xs overflow-hidden relative">
            <div id="gc-hp-ghost" class="absolute inset-y-0 left-0 bg-[#ff5252] transition-all duration-300" style="width:100%"></div>
            <div id="gc-hp-fill" class="absolute inset-y-0 left-0 bg-[#2ecc40]" style="width:100%"></div>
          </div>
        </div>

        ${this.req.isStudioTest ? `
        <div id="gc-script-debug" class="fixed bottom-4 right-3 w-72 max-h-36 overflow-y-auto bg-[#0f172ae6] border border-cyan-400/40 rounded px-2.5 py-1.5 text-[11px] font-mono text-cyan-200 z-20 hidden">
          <div class="font-bold text-cyan-400 mb-0.5">Script Debug Console</div>
          <div id="gc-script-debug-lines" class="space-y-0.5"></div>
        </div>` : ''}
        <!-- Projected 3D ProximityPrompt [E] Badge -->
        <button id="gc-prompt-badge" type="button" tabindex="-1"
          class="fixed top-0 left-0 z-[25] hidden px-3 py-1.5 rounded-md bg-[#111827eb] border-2 border-[#38bdf8] text-white text-xs font-extrabold shadow-xl flex items-center gap-2 cursor-pointer active:scale-95">
          <span class="px-1.5 py-0.5 rounded bg-[#38bdf8] text-[#0f172a] font-mono text-[11px] font-black">E</span>
          <span id="gc-prompt-text">Interact</span>
        </button>

        <!-- Mobile Touch Controls HUD (auto-enabled on touch screens or via Settings) -->
        <div id="gc-touch-hud" class="fixed inset-0 pointer-events-none z-[25] hidden">
          <!-- Bottom-Left Virtual Analog Joystick -->
          <div id="gc-joy-zone" class="pointer-events-auto fixed bottom-20 left-5 w-32 h-32 rounded-full bg-black/35 border-2 border-white/25 flex items-center justify-center touch-none select-none">
            <div id="gc-joy-knob" class="w-12 h-12 rounded-full bg-white/75 border-2 border-white shadow-lg transition-transform duration-75"></div>
          </div>
          <!-- Bottom-Right Tactile Action Buttons -->
          <div class="pointer-events-auto fixed bottom-20 right-5 flex flex-col items-end gap-2.5 touch-none select-none">
            <button id="gc-t-interact" type="button" class="hidden px-3.5 py-2 rounded-full bg-[#0284c7e6] border-2 border-[#7dd3fc] text-white text-xs font-black shadow-lg active:scale-95">E · INTERACT</button>
            <div class="flex items-center gap-2.5">
              <button id="gc-t-lunge" type="button" class="w-14 h-14 rounded-full bg-[#f59e0bd9] border-2 border-white/50 text-white text-[11px] font-black shadow-lg active:scale-95">LUNGE</button>
              <button id="gc-t-use" type="button" class="w-16 h-16 rounded-full bg-[#ef4444d9] border-2 border-white/50 text-white text-xs font-black shadow-lg active:scale-95">USE</button>
            </div>
            <button id="gc-t-jump" type="button" class="w-20 h-20 rounded-full bg-[#22c55ed9] border-2 border-white/60 text-white text-sm font-black shadow-xl active:scale-95">JUMP</button>
          </div>
        </div>

        <!-- Bottom-Center 1-3 Tool Hotbar -->
        <div id="gc-hotbar" class="fixed bottom-4 left-1/2 -translate-x-1/2 flex items-end gap-2 z-20"></div>

        <!-- ESC / CLASSIC PLATFORM MENU OVERLAY -->
        <div id="gc-menu-overlay" class="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-4 hidden">
          <div class="w-full max-w-lg bg-[#232830] border-2 border-[#475261] rounded-md classic-bevel overflow-hidden text-white">
            <div class="bg-[#184b88] px-4 py-2.5 border-b border-black/60 flex items-center justify-between">
              <div class="flex items-center gap-2">
                <span class="font-black text-sm tracking-wide text-white">ROADBLOCKS MENU</span>
                <span class="text-xs text-blue-200">· ${escapeHtml(displayTitle)}</span>
              </div>
              <button id="gc-menu-x" type="button" class="text-xs text-blue-100 hover:text-white font-bold cursor-pointer">Close [Esc]</button>
            </div>
            <div class="flex bg-[#1b2027] border-b border-white/10 text-xs font-bold">
              <button data-mtab="main" type="button" class="gc-mtab flex-1 py-2.5 cursor-pointer bg-[#232830] text-white border-b-2 border-[#5bb6ff]">Game Menu</button>
              <button data-mtab="players" type="button" class="gc-mtab flex-1 py-2.5 cursor-pointer text-slate-300 hover:text-white">Players</button>
              <button data-mtab="settings" type="button" class="gc-mtab flex-1 py-2.5 cursor-pointer text-slate-300 hover:text-white">Settings</button>
            </div>
            <div id="gc-menu-body" class="p-4 min-h-[250px]"></div>
          </div>
        </div>

        <!-- CROSSROADS TELEPORT PROMPT -->
        <div id="gc-teleport-overlay" class="fixed inset-0 z-40 bg-black/55 flex items-center justify-center p-4 hidden">
          <div class="w-full max-w-sm bg-[#ffffff] text-[#1d2430] border-2 border-[#134a8a] rounded shadow-2xl overflow-hidden">
            <div class="bg-[#18569c] text-white px-4 py-2 font-bold text-sm">Place Teleporter</div>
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
      </div>
    `;

    this.canvas = this.container.querySelector('#blox-canvas') as HTMLCanvasElement;
    this.promptBadgeEl = this.container.querySelector('#gc-prompt-badge') as HTMLButtonElement;
    this.promptBadgeTextEl = this.container.querySelector('#gc-prompt-text') as HTMLElement;
    this.touchHudEl = this.container.querySelector('#gc-touch-hud') as HTMLElement;
    this.touchInteractBtn = this.container.querySelector('#gc-t-interact') as HTMLButtonElement;
    const savedTouch = store.get().settings.touchControls;
    this.touchEnabled = typeof savedTouch === 'boolean'
      ? savedTouch
      : (typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0));
    this.touchHudEl.classList.toggle('hidden', !this.touchEnabled);
    this.crosshairEl = this.container.querySelector('#blox-crosshair') as HTMLElement;
    this.announceEl = this.container.querySelector('#gc-announce') as HTMLElement;
    this.modeTitleEl = this.container.querySelector('#gc-mode') as HTMLElement;
    this.timerEl = this.container.querySelector('#gc-timer') as HTMLElement;
    this.disasterEl = this.container.querySelector('#gc-disaster') as HTMLElement;
    this.disasterPhaseEl = this.container.querySelector('#gc-disaster-phase') as HTMLElement;
    this.disasterEventEl = this.container.querySelector('#gc-disaster-event') as HTMLElement;
    this.disasterCardEl = this.container.querySelector('#gc-disaster-card') as HTMLElement;
    this.spectatorPillEl = this.container.querySelector('#gc-spectator-pill') as HTMLElement;
    this.scriptHudEl = this.container.querySelector('#gc-script-hud') as HTMLElement;
    this.scriptDebugEl = this.container.querySelector('#gc-script-debug');
    this.perfHudEl = this.container.querySelector('#gc-perf') as HTMLElement;
    this.shiftBtn = this.container.querySelector('#gc-shiftlock') as HTMLButtonElement;
    this.audioBtn = this.container.querySelector('#gc-audio') as HTMLButtonElement;

    this.chatListEl = this.container.querySelector('#gc-chat-list') as HTMLElement;
    this.chatForm = this.container.querySelector('#gc-chat-form') as HTMLFormElement;
    this.chatInput = this.container.querySelector('#gc-chat-input') as HTMLInputElement;
    this.lbWrap = this.container.querySelector('#gc-leaderboard') as HTMLElement;
    this.lbBody = this.container.querySelector('#gc-lb-body') as HTMLElement;
    this.hotbarEl = this.container.querySelector('#gc-hotbar') as HTMLElement;
    this.hpFillEl = this.container.querySelector('#gc-hp-fill') as HTMLElement;
    this.hpGhostEl = this.container.querySelector('#gc-hp-ghost') as HTMLElement;
    this.hpTextEl = this.container.querySelector('#gc-hp-text') as HTMLElement;

    this.menuOverlay = this.container.querySelector('#gc-menu-overlay') as HTMLElement;
    this.menuBodyEl = this.container.querySelector('#gc-menu-body') as HTMLElement;
    this.teleportOverlay = this.container.querySelector('#gc-teleport-overlay') as HTMLElement;
    this.teleportTitleEl = this.container.querySelector('#gc-tp-title') as HTMLElement;

    // Pooled 3D floating nametags & speech bubbles
    const labelsHost = this.container.querySelector('#blox-labels') as HTMLElement;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const wrap = document.createElement('div');
      wrap.className = 'nametag-label hidden flex flex-col items-center';
      const speech = document.createElement('div');
      speech.className = 'speech-bubble px-2 py-0.5 text-[11px] font-bold mb-1 max-w-[180px] truncate hidden';
      const name = document.createElement('div');
      name.className = 'px-1.5 py-0.5 rounded bg-black/55 text-[11px] font-bold text-white hud-text-shadow whitespace-nowrap';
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
      sign.className = 'nametag-label hidden px-2 py-0.5 rounded bg-[#14171cd9] border border-white/30 text-[11px] font-extrabold text-white hud-text-shadow whitespace-nowrap';
      sign.textContent = portalTitles[i];
      labelsHost.appendChild(sign);
      this.portalNodes.push(sign);
    }
  }

  private wireActions(): void {
    this.container.querySelector('#gc-btn-menu')?.addEventListener('click', () => {
      this.engine.setPhase(this.engine.phase === 'paused' ? 'playing' : 'paused');
    });
    this.container.querySelector('#gc-menu-x')?.addEventListener('click', () => {
      this.engine.setPhase('playing');
    });
    this.shiftBtn.addEventListener('click', () => this.engine.toggleShiftLock());
    this.audioBtn.addEventListener('click', () => {
      this.engine.sound.setMuted(!this.engine.sound.isMuted());
      this.audioBtn.textContent = this.engine.sound.isMuted() ? 'SFX Off' : 'SFX On';
    });
    this.container.querySelector('#gc-stop-test')?.addEventListener('click', () => this.leaveGame());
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

    // Canvas right-side touch-drag camera orbit (re-bound cleanly if GraphicsLayer swaps canvas)
    this.onCanvasTouchStart = (e: TouchEvent) => {
      if (!this.touchEnabled || this.engine.phase !== 'playing') return;
      this.engine.sound.unlock();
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
      if (this.camTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.camTouchId) {
          e.preventDefault();
          const dx = t.clientX - this.camTouchLastX;
          const dy = t.clientY - this.camTouchLastY;
          this.camTouchLastX = t.clientX;
          this.camTouchLastY = t.clientY;
          this.engine.applyCameraDelta(dx, dy);
          break;
        }
      }
    };
    this.onCanvasTouchEnd = (e: TouchEvent) => {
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

  private showTeleportPrompt(targetPlaceId: PlaceId): void {
    this.pendingTeleportPlace = targetPlaceId;
    const place = PLACE_BY_ID[targetPlaceId];
    this.teleportTitleEl.textContent = `Teleport to ${place.title}?`;
    this.teleportOverlay.classList.remove('hidden');
    this.engine.setPhase('paused');
    this.menuOverlay.classList.add('hidden');
  }

  private hideTeleportPrompt(): void {
    this.pendingTeleportPlace = null;
    this.teleportOverlay.classList.add('hidden');
  }

  private renderMenuBody(): void {
    this.container.querySelectorAll<HTMLButtonElement>('.gc-mtab').forEach((btn) => {
      const active = btn.dataset.mtab === this.menuTab;
      btn.className = active
        ? 'gc-mtab flex-1 py-2.5 cursor-pointer bg-[#232830] text-white border-b-2 border-[#5bb6ff]'
        : 'gc-mtab flex-1 py-2.5 cursor-pointer text-slate-300 hover:text-white';
    });

    if (this.menuTab === 'main') {
      const status = this.engine.net.statusText;
      this.menuBodyEl.innerHTML = `
        <div class="flex flex-col gap-2.5">
          <div class="bg-[#181c22] border border-white/10 rounded px-3 py-2 flex items-center justify-between text-xs">
            <span class="text-slate-300">Server Status: <strong class="text-white">${escapeHtml(status)}</strong></span>
            ${this.roomCode ? `<span class="font-mono text-[#ffdf33] font-bold">Room: ${escapeHtml(this.roomCode)}</span>` : ''}
          </div>
          <button id="m-resume" type="button" class="classic-btn-green text-white font-extrabold py-2.5 rounded cursor-pointer text-sm">Resume Game</button>
          <button id="m-reset" type="button" class="classic-btn text-white font-bold py-2 rounded cursor-pointer text-sm">Reset Character (R)</button>
          <button id="m-leave" type="button" class="rbx-btn-red py-2.5 rounded cursor-pointer text-sm font-extrabold mt-2">Leave Game & Return to Place Page</button>
        </div>
      `;
      this.menuBodyEl.querySelector('#m-resume')?.addEventListener('click', () => this.engine.setPhase('playing'));
      this.menuBodyEl.querySelector('#m-reset')?.addEventListener('click', () => {
        this.engine.triggerResetCharacter();
        this.engine.setPhase('playing');
      });
      this.menuBodyEl.querySelector('#m-leave')?.addEventListener('click', () => this.leaveGame());
    } else if (this.menuTab === 'players') {
      const roster = this.engine.getRosterPlayers();
      const rows = roster.map((p) => {
        const img = renderAvatarPortrait(p.avatar, 'bust');
        return `
          <div class="flex items-center justify-between bg-[#1a1f26] border border-white/10 rounded px-2.5 py-1.5">
            <div class="flex items-center gap-2">
              <img src="${img}" alt="" class="w-7 h-7 rounded border border-white/20 bg-[#9ec5eb] object-cover" />
              <span class="text-xs font-bold text-white">${escapeHtml(p.name)}</span>
              ${p.isBot ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-700 text-slate-300">BOT</span>' : '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-700 text-emerald-100">PLAYER</span>'}
            </div>
          </div>
        `;
      }).join('');
      this.menuBodyEl.innerHTML = `
        <div class="space-y-2 max-h-48 overflow-y-auto mb-3">${rows}</div>
        <div class="flex flex-wrap gap-2 pt-2 border-t border-white/10">
          <button id="m-copy-code" type="button" class="classic-btn-blue text-white text-xs font-bold px-3 py-1.5 rounded cursor-pointer">Copy Room Code (${escapeHtml(this.roomCode || 'SOLO')})</button>
          <button id="m-mute-sfx" type="button" class="classic-btn text-white text-xs font-bold px-3 py-1.5 rounded cursor-pointer">${this.engine.sound.isMuted() ? 'Unmute Audio' : 'Mute Audio'}</button>
          <button id="m-reset2" type="button" class="classic-btn text-white text-xs font-bold px-3 py-1.5 rounded cursor-pointer">Reset Character</button>
        </div>
      `;
      this.menuBodyEl.querySelector('#m-copy-code')?.addEventListener('click', (e) => {
        navigator.clipboard?.writeText(this.roomCode || 'SOLO').catch(() => {});
        (e.currentTarget as HTMLButtonElement).textContent = 'Copied!';
      });
      this.menuBodyEl.querySelector('#m-mute-sfx')?.addEventListener('click', () => {
        this.engine.sound.setMuted(!this.engine.sound.isMuted());
        this.audioBtn.textContent = this.engine.sound.isMuted() ? 'SFX Off' : 'SFX On';
        this.renderMenuBody();
      });
      this.menuBodyEl.querySelector('#m-reset2')?.addEventListener('click', () => {
        this.engine.triggerResetCharacter();
        this.engine.setPhase('playing');
      });
    } else {
      const s = store.get().settings;
      this.menuBodyEl.innerHTML = `
        <div class="space-y-3 text-xs">
          <div class="flex items-center justify-between">
            <label class="font-bold text-slate-200">Graphics Resolution Scale</label>
            <select id="set-quality" class="bg-[#14181e] border border-white/25 rounded px-2 py-1 text-white">
              <option value="0.75" ${s.qualityScale === 0.75 ? 'selected' : ''}>0.75x (Performance)</option>
              <option value="1" ${s.qualityScale === 1 ? 'selected' : ''}>1.0x (Native)</option>
              <option value="1.5" ${s.qualityScale === 1.5 ? 'selected' : ''}>1.5x (High)</option>
              <option value="2" ${s.qualityScale === 2 ? 'selected' : ''}>2.0x (Ultra)</option>
            </select>
          </div>
          <div class="flex items-center justify-between">
            <label class="font-bold text-slate-200">Audio Volume</label>
            <input id="set-vol" type="range" min="0" max="1" step="0.05" value="${s.volume}" class="w-36 accent-[#5bb6ff]" />
          </div>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-slate-200">Shift-Lock Mode</span>
            <input id="set-shift" type="checkbox" ${this.engine.shiftLock ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-slate-200">Show FPS / Perf HUD</span>
            <input id="set-perf" type="checkbox" ${s.showPerfHud ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
          <label class="flex items-center justify-between cursor-pointer">
            <span class="font-bold text-slate-200">On-Screen Touch Controls</span>
            <input id="set-touch" type="checkbox" ${this.touchEnabled ? 'checked' : ''} class="w-4 h-4 accent-[#5bb6ff]" />
          </label>
        </div>
      `;
      this.menuBodyEl.querySelector('#set-quality')?.addEventListener('change', (e) => {
        const val = Number((e.target as HTMLSelectElement).value) || 1;
        store.updateSettings({ qualityScale: val });
        this.engine.setQualityScale(val);
      });
      this.menuBodyEl.querySelector('#set-vol')?.addEventListener('input', (e) => {
        const val = Number((e.target as HTMLInputElement).value);
        store.updateSettings({ volume: val });
        this.engine.sound.setVolume(val);
        this.audioBtn.textContent = this.engine.sound.isMuted() ? 'SFX Off' : 'SFX On';
      });
      this.menuBodyEl.querySelector('#set-shift')?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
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
      });
    }
  }

  private updatePerfHud(): void {
    const show = store.get().settings.showPerfHud;
    this.perfHudEl.classList.toggle('hidden', !show);
    if (!show) return;
    const p = this.engine.getPerfReport();
    const fps = p.avgFrameMs > 0 ? Math.round(1000 / p.avgFrameMs) : 60;
    this.perfHudEl.textContent = `${p.backend} · ${fps} FPS · GPU ${p.avgGpuMs.toFixed(1)}ms`;
  }

  public leaveGame(): void {
    if (this.disposed) return;
    const summary = this.finalizeSession();
    this.dispose();
    this.onLeave(summary);
  }

  private leaveAndSwitch(targetPlaceId: PlaceId): void {
    if (this.disposed) return;
    this.finalizeSession();
    this.dispose();
    this.onSwitchPlace(targetPlaceId);
  }

  private finalizeSession(): SessionSummary {
    const res = store.recordSessionResult(
      (PLACE_BY_ID[this.currentPlaceId as PlaceId]?.id || 'crossroads'),
      this.sessionKos,
      this.sessionWins,
      Math.max(1, this.sessionRounds),
      this.sessionChat,
      this.sessionObbyBest
    );
    if (platformApi.isOnline() && platformApi.currentUser) {
      platformApi.recordSessionResult(this.currentPlaceId, this.sessionKos, this.sessionWins, Math.max(1, this.sessionRounds), this.sessionChat, this.sessionObbyBest).catch(() => {});
    }
    return {
      placeId: this.currentPlaceId,
      earnedTix: res.earnedTix,
      earnedBux: res.earnedBux,
      newBadges: res.newBadges,
    };
  }

  // --- HudBridge Implementation ---
  private resetTouchTracking = (): void => {
    this.joyTouchId = null;
    this.camTouchId = null;
    if (this.joyKnobEl) this.joyKnobEl.style.transform = 'translate3d(0, 0, 0)';
  };

  public onPhaseChange(phase: AppPhase): void {
    if (phase !== 'playing') {
      this.resetTouchTracking();
    }
    if (this.disposed) return;
    const showMenu = phase === 'paused' && !this.pendingTeleportPlace;
    this.menuOverlay.classList.toggle('hidden', !showMenu);
    if (showMenu) this.renderMenuBody();
  }

  public onChat(msg: ChatMessage): void {
    this.chatMessages.push(msg);
    if (this.chatMessages.length > 40) this.chatMessages.shift();
    const row = document.createElement('div');
    if (msg.system) {
      row.className = 'text-[#ffdf33] font-bold';
      row.textContent = `[${msg.sender}] ${msg.text}`;
    } else {
      const s = document.createElement('span');
      s.className = 'font-bold text-[#7cc4ff]';
      s.textContent = `${msg.sender}: `;
      row.appendChild(s);
      row.appendChild(document.createTextNode(msg.text));
    }
    this.chatListEl.appendChild(row);
    this.chatListEl.scrollTop = this.chatListEl.scrollHeight;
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
      <div class="text-[10px] font-black uppercase tracking-widest text-amber-300">DISASTER WARNING · ${escapeHtml(mapName)}</div>
      <div class="text-base font-black text-white mt-0.5">${escapeHtml(title)}</div>
      <div class="text-xs text-slate-200 mt-0.5">${escapeHtml(pMeta.warning)}</div>
      <div class="text-[11px] font-bold text-[#ffdf33] mt-1">Tip: ${escapeHtml(pMeta.tip)}</div>
      ${eMeta ? `<div class="mt-1.5 inline-block px-2 py-0.5 rounded bg-[#6b21a8] border border-purple-300/40 text-[10px] font-black text-purple-100">EVENT: ${escapeHtml(eMeta.name)} — ${escapeHtml(eMeta.desc)}</div>` : ''}
    `;
    this.disasterCardEl.classList.remove('hidden');
    this.disasterAlertActive = true;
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

    if (world.mode === MODE_DISASTER) {
      const mapMeta = DISASTER_MAPS[world.disasterMapId] || DISASTER_MAPS[0];
      this.modeTitleEl.textContent = `Natural Disaster · ${mapMeta.name}`;

      this.disasterPhaseEl.classList.remove('hidden');
      if (world.disasterPhase === DISASTER_PHASE_INTERMISSION) {
        this.disasterPhaseEl.textContent = 'INTERMISSION';
        this.disasterPhaseEl.className = 'text-[11px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded-xs whitespace-nowrap bg-[#1e3a8a] text-sky-200';
      } else if (world.disasterPhase === DISASTER_PHASE_GRACE) {
        this.disasterPhaseEl.textContent = 'EXPLORE';
        this.disasterPhaseEl.className = 'text-[11px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded-xs whitespace-nowrap bg-[#854d0e] text-amber-200';
      } else if (world.disasterPhase === DISASTER_PHASE_ACTIVE) {
        this.disasterPhaseEl.textContent = 'SURVIVE';
        this.disasterPhaseEl.className = 'text-[11px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded-xs whitespace-nowrap bg-[#991b1b] text-red-100';
      } else {
        this.disasterPhaseEl.textContent = 'RECAP';
        this.disasterPhaseEl.className = 'text-[11px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded-xs whitespace-nowrap bg-[#14532d] text-emerald-200';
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
            this.onDisasterAlert(world.disasterType, world.disasterType2, world.disasterEvent, mapMeta.name);
          }
        }
      } else {
        this.disasterEl.classList.add('hidden');
      }

      if (world.disasterPhase === DISASTER_PHASE_ACTIVE && world.disasterEvent !== EVENT_NONE) {
        const evMeta = DISASTER_EVENT_META[world.disasterEvent];
        this.disasterEventEl.textContent = evMeta ? `★ ${evMeta.name}` : '';
        this.disasterEventEl.classList.toggle('hidden', !evMeta);
      } else {
        this.disasterEventEl.classList.add('hidden');
      }

      if (!this.disasterAlertActive) {
        if (world.disasterPhase === DISASTER_PHASE_INTERMISSION) {
          this.disasterCardEl.style.borderColor = '#38bdf8';
          this.disasterCardEl.innerHTML = `
            <div class="text-[10px] font-black uppercase tracking-widest text-sky-300">LOBBY INTERMISSION</div>
            <div class="text-sm font-black text-white mt-0.5">Next Map: ${escapeHtml(mapMeta.name)}</div>
            <div class="text-[11px] text-slate-300 mt-0.5">${escapeHtml(mapMeta.tagline)}</div>
            <div class="text-xs font-mono font-bold text-[#ffdf33] mt-1">Deploying in ${sec}s...</div>
          `;
          this.disasterCardEl.classList.remove('hidden');
        } else if (world.disasterPhase === DISASTER_PHASE_GRACE) {
          this.disasterCardEl.style.borderColor = '#f59e0b';
          this.disasterCardEl.innerHTML = `
            <div class="text-[10px] font-black uppercase tracking-widest text-amber-300">GET READY · ${escapeHtml(mapMeta.name)}</div>
            <div class="text-xs font-bold text-white mt-0.5">Explore the map — disaster hits in ${Math.max(1, Math.ceil(world.disasterGraceTimer))}s!</div>
          `;
          this.disasterCardEl.classList.remove('hidden');
        } else {
          this.disasterCardEl.classList.add('hidden');
        }
      }

      const spectating = world.roundPhase === 'active' && world.pEliminated[localSlot] === 1;
      if (spectating) {
        this.spectatorPillEl.textContent = `Spectating from Lobby · Next round in ${sec}s`;
        this.spectatorPillEl.classList.remove('hidden');
      } else {
        this.spectatorPillEl.classList.add('hidden');
      }
    } else {
      this.disasterPhaseEl.classList.add('hidden');
      this.disasterEl.classList.add('hidden');
      this.disasterEventEl.classList.add('hidden');
      this.spectatorPillEl.classList.add('hidden');
      if (!this.disasterAlertActive) this.disasterCardEl.classList.add('hidden');
    }

    this.shiftBtn.textContent = shiftLock ? 'Shift-Lock: ON' : 'Shift-Lock';
    this.crosshairEl.classList.toggle('hidden', !(this.engine.phase === 'playing' && (shiftLock || this.engine.camDist < 1.2)));

    // Health bar
    const hp = Math.max(0, Math.round(world.pHp[localSlot]));
    const pct = Math.max(0, Math.min(100, hp));
    this.hpTextEl.textContent = `${hp}`;
    this.hpFillEl.style.width = `${pct}%`;
    this.hpGhostEl.style.width = `${pct}%`;
    this.hpFillEl.style.backgroundColor = pct > 50 ? '#2ecc40' : pct > 25 ? '#f5c52b' : '#e03a2a';

    // Hotbar
    const tools = world.customTools ? world.customTools.map((id, idx) => ({ id, name: ['','Sword','Rocket','Sling','Bomb','Snow'][id] || 'Tool', key: idx + 1, role: '' })) : (MODE_TOOLS[world.mode] || []);
    const eq = world.pToolSlot[localSlot];
    const hbKey = `${world.mode}:${eq}`;
    if (hbKey !== this.lastHotbarKey) {
      this.lastHotbarKey = hbKey;
      this.hotbarEl.innerHTML = tools
        .map((t) => {
          const active = eq === t.key;
          return `
            <button data-slot="${t.key}" type="button" tabindex="-1"
              class="${active ? 'classic-slot-active' : 'classic-slot'} w-16 h-16 rounded flex flex-col items-center justify-center relative cursor-pointer">
              <span class="absolute top-0.5 left-1.5 text-[10px] font-mono font-bold text-slate-300">${t.key}</span>
              ${toolSvg(t.id)}
              <span class="text-[9px] font-bold text-white truncate max-w-[58px] mt-0.5">${t.name.split(' ')[0]}</span>
            </button>
          `;
        })
        .join('');
      this.hotbarEl.querySelectorAll<HTMLButtonElement>('button[data-slot]').forEach((b) => {
        b.addEventListener('click', () => this.engine.equipToolSlot(Number(b.dataset.slot)));
      });
    }

    // Leaderboard
    const rows: Array<{ slot: number; name: string; wins: number; kos: number }> = [];
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!world.pConnected[i]) continue;
      rows.push({ slot: i, name: world.pNames[i], wins: world.pWins[i], kos: world.pKos[i] });
    }
    rows.sort((a, b) => b.wins - a.wins || b.kos - a.kos);
    const lbKey = rows.map((r) => `${r.slot}:${r.name}:${r.wins}:${r.kos}`).join('|');
    if (lbKey !== this.lastLbKey) {
      this.lastLbKey = lbKey;
      this.lbBody.innerHTML = rows
        .map((r) => `
          <div class="px-2.5 py-1 flex items-center justify-between ${r.slot === localSlot ? 'bg-[#2163b355] text-white font-bold' : 'text-slate-200'}">
            <span class="truncate max-w-[118px]">${escapeHtml(r.name)}</span>
            <span class="flex gap-4 font-mono tabular-nums"><span>${r.wins}</span><span>${r.kos}</span></span>
          </div>
        `)
        .join('');
    }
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
      if (world.pSpeechTimer[i] > 0 && world.pSpeech[i]) {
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
