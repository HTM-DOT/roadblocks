// Authoritative Server-Side Game Room (FilteringEnabled + Anti-Exploit).
// Runs WorldState + Rapier3D physics + Server-context BlockScripts inside Node,
// validates all client inputs/rate-limits, and broadcasts per-player binary snapshots.

import {
  WorldState,
  stepWorld,
  stepRoundLogic,
  MAX_PLAYERS,
  MODE_HUB,
  MODE_TOOLS,
  BF_DYNAMIC,
  type SimCallbacks,
} from '../src/engine/physics';
import { initRapierPhysics, RapierPhysicsBackend } from '../src/engine/physicsBackend';
import { loadMap, loadCustomPlace } from '../src/engine/maps';
import { BlockScriptRuntime } from '../src/engine/scriptRuntime';
import {
  PKT_INPUT,
  PKT_CHAT,
  PKT_JOIN,
  PKT_LEAVE,
  PKT_AVATAR,
  PKT_CUSTOM_TSHIRT,
  PKT_REMOTE_EVENT,
  PKT_PING,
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
  encodePongPacket,
} from '../src/engine/netcode';
import { AVATAR_BYTES, sanitizeAvatar, unpackAvatarBytes, type AvatarConfig } from '../src/engine/avatar';
import { PLACE_BY_ID, type PlaceId } from '../src/platform/places';
import { unpackBricks } from './types';
import type { RoadblocksRepository } from './db';

const FIXED_DT = 1 / 30;
const TICK_MS = 33;
const TEXT_DEC = new TextDecoder();
const AMBIENT_KINDS = ['wind', 'rain', 'water', 'neon', 'cave'] as const;

interface RoomPlayerState {
  clientId: string;
  slot: number;
  userId: string | null;
  username: string;
  lastSeq: number;
  // Anti-exploit rate limit buckets
  inputWindowStart: number;
  inputCount: number;
  lastChatMs: number;
  remoteWindowStart: number;
  remoteCount: number;
  lastAvatarMs: number;
}

export interface ServerGameRoomTransport {
  sendBinaryToClient: (clientId: string, data: Uint8Array) => void;
  broadcastBinaryToRoom: (data: Uint8Array) => void;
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
  private rapierBackend: RapierPhysicsBackend | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickCounter = 0;
  private disposed = false;
  private allowedToolCount = 3;

  private readonly simCallbacks: SimCallbacks;

  constructor(
    serverId: string,
    placeId: string,
    repo: RoadblocksRepository,
    transport: ServerGameRoomTransport,
    autoStartLoop = true
  ) {
    this.serverId = serverId;
    this.placeId = placeId;
    this.repo = repo;
    this.transport = transport;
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
        const user = this.repo.findUserById(p.userId);
        if (!user) return;
        const safeAmt = Math.max(1, Math.min(10, Math.round(amount)));
        user.tix += safeAmt;
        this.repo.scheduleSave();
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
    });

    this.simCallbacks = {
      onSfx: (id, x, y, z) => {
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeScriptFxPacket(1, id, x, y, z)));
      },
      onBrickTouch: (slot: number, bIdx: number) => this.scriptRuntime.triggerBrickTouched(this.world, slot, bIdx),
      onBrickInteract: (slot: number, bIdx: number) => this.scriptRuntime.triggerBrickInteract(this.world, slot, bIdx),
      onBrickDestroyed: (bIdx: number) => this.scriptRuntime.triggerBrickDestroyed(this.world, bIdx),
      onBrickImpact: (bIdx: number, speed: number) => this.scriptRuntime.triggerBrickImpact(this.world, bIdx, speed),
      onPlayerSpawn: (slot: number) => this.scriptRuntime.triggerPlayerSpawn(slot),
      onPlayerDied: (slot: number) => this.scriptRuntime.triggerPlayerDied(slot),
      onKillFeed: (victim, killer) => {
        const vn = this.world.pNames[victim] || `Player ${victim + 1}`;
        const kn = this.world.pNames[killer] || `Player ${killer + 1}`;
        this.transport.broadcastBinaryToRoom(Buffer.from(encodeChatPacket(killer, `${kn} bloxxed ${vn}!`)));
      },
      onRoundEnd: (winnerName, mode) => {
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

    if (autoStartLoop) {
      this.tickTimer = setInterval(() => this.stepServerTick(), TICK_MS);
      this.tickTimer.unref?.();
    }
  }

  private loadPlaceWorld(): void {
    const official = PLACE_BY_ID[this.placeId as PlaceId];
    const community = this.repo.state.places[this.placeId];
    if (community) {
      const bricks = community.packedBricks ? unpackBricks(community.packedBricks) : (community.bricks || []);
      loadCustomPlace(
        this.world,
        bricks,
        community.tools,
        community.killPlaneY ?? -28,
        community.joints
      );
      this.allowedToolCount = this.world.customTools ? this.world.customTools.length : 1;
      // Load ONLY 'server'-context scripts on the authoritative server
      this.scriptRuntime.loadScripts(community.scripts || [], 'server');
      this.scriptRuntime.triggerGameStart();
      this.maybeInitRapier();
    } else {
      const mode = official ? official.mode : MODE_HUB;
      loadMap(this.world, mode);
      const modeTools = MODE_TOOLS[mode];
      this.allowedToolCount = modeTools ? modeTools.length : 0;
      this.scriptRuntime.loadScripts([], 'server');
    }
    // Clear default slot 0 until real clients join
    this.world.pConnected.fill(0);
    this.world.pAlive.fill(0);
  }

  private maybeInitRapier(): void {
    let needsRapier = this.world.joints.length > 0;
    if (!needsRapier) {
      for (let i = 0; i < this.world.brickCount; i++) {
        if (this.world.bActive[i] && (this.world.bFlags[i] & BF_DYNAMIC)) {
          needsRapier = true;
          break;
        }
      }
    }
    if (!needsRapier) return;
    void initRapierPhysics().then((ok) => {
      if (!ok || this.disposed) return;
      this.rapierBackend = new RapierPhysicsBackend();
      this.world.physicsBackend = this.rapierBackend;
    });
  }

  public addPlayer(
    clientId: string,
    slot: number,
    userId: string | null,
    username: string,
    avatar: AvatarConfig,
    customTShirtPixels?: number[] | null
  ): void {
    if (this.disposed || slot < 0 || slot >= MAX_PLAYERS) return;
    const safeName = (username || `Player ${slot + 1}`).slice(0, 20);
    const safeAv = sanitizeAvatar(avatar);
    const now = Date.now();
    this.players.set(clientId, {
      clientId,
      slot,
      userId,
      username: safeName,
      lastSeq: 0,
      inputWindowStart: now,
      inputCount: 0,
      lastChatMs: 0,
      remoteWindowStart: now,
      remoteCount: 0,
      lastAvatarMs: 0,
    });
    this.slotToClient.set(slot, clientId);

    this.world.pConnected[slot] = 1;
    this.world.pIsBot[slot] = 0;
    this.world.pNames[slot] = safeName;
    this.world.pPreset[slot] = 0;
    this.world.setPlayerAvatar(slot, safeAv);
    if (customTShirtPixels && customTShirtPixels.length === 256) {
      this.world.setPlayerCustomTShirt(slot, customTShirtPixels);
    }
    this.world.spawnPlayerAtMapSpawn(slot, this.simCallbacks);

    this.sendWelcomeToClient(clientId, slot);
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeAvatarPacket(slot, safeAv)));
    if (customTShirtPixels && customTShirtPixels.length === 256) {
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeCustomTShirtPacket(slot, customTShirtPixels)));
    }
    this.transport.broadcastBinaryToRoom(Buffer.from(encodeChatPacket(slot, `${safeName} joined the game!`)));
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
        const tp = Buffer.from(encodeCustomTShirtPacket(i, this.world.pCustomTShirt.subarray(i * 256, (i + 1) * 256)));
        this.transport.sendBinaryToClient(clientId, tp);
      }
    }
  }

  public removePlayer(clientId: string): void {
    const p = this.players.get(clientId);
    if (!p) return;
    this.players.delete(clientId);
    if (this.slotToClient.get(p.slot) === clientId) {
      this.slotToClient.delete(p.slot);
      this.world.pConnected[p.slot] = 0;
      this.world.pAlive[p.slot] = 0;
      this.world.pSeatedBrick[p.slot] = -1;
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeChatPacket(p.slot, `${p.username} left the server.`)));
    }
  }

  /**
   * Handles a binary frame from a connected client with strict server-side validation & anti-exploit caps.
   */
  public handleClientBinary(clientId: string, buf: Uint8Array): void {
    if (this.disposed || buf.byteLength === 0) return;
    const p = this.players.get(clientId);
    if (!p) return;

    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const kind = view.getUint8(0);
    const now = Date.now();
    const s = p.slot;

    if (kind === PKT_INPUT && buf.byteLength >= 24) {
      // Anti-exploit rate limit: max 45 input packets / sec
      if (now - p.inputWindowStart >= 1000) {
        p.inputWindowStart = now;
        p.inputCount = 0;
      }
      if (++p.inputCount > 45) return;

      const inp = decodeInputPacket(view);
      // Reject NaN/Infinity and normalize movement vector to unit disk (blocks speedhack/flyhack!)
      let mx = Number.isFinite(inp.moveX) ? Math.max(-1, Math.min(1, inp.moveX)) : 0;
      let mz = Number.isFinite(inp.moveZ) ? Math.max(-1, Math.min(1, inp.moveZ)) : 0;
      const mag = Math.hypot(mx, mz);
      if (mag > 1.001) {
        mx /= mag;
        mz /= mag;
      }
      const yaw = Number.isFinite(inp.yaw) ? inp.yaw : this.world.inYaw[s];
      const pitch = Number.isFinite(inp.pitch) ? Math.max(-1.55, Math.min(1.55, inp.pitch)) : this.world.inPitch[s];
      const safeTool = Math.max(0, Math.min(this.allowedToolCount, inp.toolSlot));

      p.lastSeq = inp.seq;
      this.world.inMoveX[s] = mx;
      this.world.inMoveZ[s] = mz;
      this.world.inYaw[s] = yaw;
      this.world.inPitch[s] = pitch;
      this.world.inButtons[s] = inp.buttons & 0xff;
      this.world.pToolSlot[s] = safeTool;
      return;
    }

    if (kind === PKT_JOIN) {
      // Re-send welcome on join retry / reconnect
      this.sendWelcomeToClient(clientId, s);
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
      if (o + nLen >= buf.byteLength) return;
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
      const ts = view.getFloat64(1, true);
      this.transport.sendBinaryToClient(clientId, Buffer.from(encodePongPacket(ts)));
      return;
    }

    if (kind === PKT_AVATAR && buf.byteLength >= 2 + AVATAR_BYTES) {
      if (now - p.lastAvatarMs < 1000) return;
      p.lastAvatarMs = now;
      const av = sanitizeAvatar(unpackAvatarBytes(buf, 2));
      this.world.setPlayerAvatar(s, av);
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeAvatarPacket(s, av)));
      return;
    }

    if (kind === PKT_CUSTOM_TSHIRT && buf.byteLength >= 258) {
      if (now - p.lastAvatarMs < 1000) return;
      p.lastAvatarMs = now;
      const px = buf.subarray(2, 258);
      this.world.setPlayerCustomTShirt(s, px);
      this.transport.broadcastBinaryToRoom(Buffer.from(encodeCustomTShirtPacket(s, px)));
      return;
    }

    if (kind === PKT_LEAVE) {
      this.removePlayer(clientId);
    }
  }

  public stepServerTick(): void {
    if (this.disposed || this.players.size === 0) return;

    stepWorld(this.world, FIXED_DT, this.simCallbacks);
    this.scriptRuntime.tick(this.world, FIXED_DT, this.simCallbacks);

    // Run official round logic (Obby/SFOTH/Doomspire/Disaster/Spleef)
    if (!this.repo.state.places[this.placeId]) {
      const next = stepRoundLogic(this.world, FIXED_DT, this.simCallbacks);
      if (next >= 0) {
        loadMap(this.world, next);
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
    }

    // Broadcast snapshots at 20 Hz (2 out of every 3 ticks) with per-player ackSeq!
    this.tickCounter++;
    if (this.tickCounter % 3 !== 0) {
      for (const p of this.players.values()) {
        const snap = encodeSnapshotPacket(this.world, p.lastSeq);
        this.transport.sendBinaryToClient(p.clientId, Buffer.from(snap));
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.rapierBackend?.dispose();
    this.rapierBackend = null;
    this.players.clear();
    this.slotToClient.clear();
  }
}
