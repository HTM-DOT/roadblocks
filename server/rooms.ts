// Server-Centered Binary WebSocket Room Manager & Online Presence Hub (/ws).
// Supports both single-process in-memory mode and multi-isolate cloud mode
// (PostgreSQL shared room table + LISTEN/NOTIFY binary & control frame bus).

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import crypto from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { Pool, Client as PgClient } from 'pg';
import { pgSslOption, type RoadblocksRepository } from './db';
import type { DataStoreBackend, DataStorePrimitive, LiveWsServerInfo, WorldStateDelta } from './types';
import { defaultAvatar, shirtRes, type AvatarConfig } from '../src/engine/avatar';
import { MAX_PLAYERS } from '../src/engine/physics';
import { PLACE_BY_ID, type PlaceId } from '../src/platform/places';
import { ServerGameRoom, enforceOwnedAvatar, resolveOwnedCustomTShirt, type PlayerRoomSessionSummary } from './gameRoom';

interface WsClient {
  id: string;
  ws: WebSocket;
  userId: string | null;
  username: string;
  avatar: AvatarConfig;
  customTShirtPixels: number[] | null;
  roomId: string | null;
  slot: number;
  lastPingMs: number;
  lastCreateRoomMs?: number;
  ctrlWindowStart?: number;
  ctrlCount?: number;
  binWindowStart?: number;
  binCount?: number;
  roomJoined?: boolean;
  kicked?: boolean;
  voluntaryLeave?: boolean;
  controlQueue?: Promise<void>;
  ctrlPending?: number;
  leaveRoomQueued?: boolean;
  ip?: string;
}

const MAX_BUS_QUEUE = 512;
const BIN_MAX_FRAMES_PER_SEC = 120;
const MAX_CTRL_QUEUE_DEPTH = 32;
const MAX_SESSION_TOKENS = 4096;

interface SharedMember {
  id: string;
  userId: string | null;
  username: string;
  avatar: AvatarConfig;
  customTShirtPixels: number[] | null;
  slot: number;
  isolateId: string;
}

export interface SharedRoom {
  serverId: string;
  placeId: string;
  placeTitle: string;
  serverName: string;
  hostClientId: string;
  creatorUserId?: string | null;
  creatorClientId?: string;
  creatorUsername?: string;
  authoritativeIsolateId?: string;
  maxPlayers: number;
  isPrivate: boolean;
  inviteCode?: string;
  members: Record<string, SharedMember>;
  createdAt: number;
  emptySince?: number;
}

export interface BusAdapter {
  publish: (payloads: string[]) => Promise<void>;
  subscribe: (onPayload: (raw: string) => void) => Promise<void>;
  close?: () => void;
}

export interface WsRoomHubOptions {
  busAdapter?: BusAdapter;
  sharedRoomsMap?: Map<string, SharedRoom>;
  datastore?: DataStoreBackend;
  emptyRoomGraceMs?: number;
}

type BusMessage =
  | { kind: 'rooms_sync'; from: string; seq?: number }
  | { kind: 'world_delta'; from: string; seq?: number; placeId: string; originRoomId: string; delta: WorldStateDelta }
  | { kind: 'world_reset'; from: string; seq?: number; placeId: string; newVersion: number }
  | {
      kind: 'datastore_invalidate';
      from: string;
      seq?: number;
      placeId: string;
      opts: {
        userId?: string;
        key?: string;
        val?: DataStorePrimitive | null;
        clearBoard?: string;
        globalKey?: string;
        globalVal?: DataStorePrimitive | null;
      };
    }
  | { kind: 'bin'; from: string; seq?: number; toClientId?: string; roomId?: string; excludeClientId?: string; b64: string; z?: 1 }
  | { kind: 'bin_to_room'; from: string; seq?: number; roomId: string; senderClientId: string; b64: string; z?: 1 }
  | { kind: 'room_join'; from: string; seq?: number; roomId: string; member: SharedMember; isRejoin?: boolean }
  | { kind: 'room_leave'; from: string; seq?: number; roomId: string; clientId: string }
  | { kind: 'room_dispose'; from: string; seq?: number; roomId: string }
  | { kind: 'json'; from: string; seq?: number; toClientId?: string; toUserId?: string; data: unknown }
  | { kind: 'gamepass_grant'; from: string; seq?: number; userId: string; passId: string }
  | { kind: 'verified_session'; from: string; seq?: number; userId: string; summary: PlayerRoomSessionSummary }
  | { kind: 'verified_session_consumed'; from: string; seq?: number; userId: string; placeId: string }
  | { kind: 'consume_active_session_req'; from: string; seq?: number; reqId: string; userId: string; placeId: string }
  | { kind: 'consume_active_session_res'; from: string; seq?: number; reqId: string; toIsolateId: string; summary: PlayerRoomSessionSummary }
  | { kind: 'disconnect_user'; from: string; seq?: number; userId: string; reason: string; revokedAt: number; revokedTokens?: Array<{ tok: string; expiresAt: number }> }
  | { kind: 'room_avatar_update'; from: string; seq?: number; roomId: string; clientId: string; avatar: AvatarConfig; customTShirtPixels?: number[] | null }
  | { kind: 'client_left_room'; from: string; seq?: number; roomId: string; clientId: string }
  | { kind: 'chunk'; from: string; seq?: number; id: string; idx: number; total: number; data: string };

let ephemeralHmacSecret: string | null = null;
let warnedEphemeralSecret = false;

export const RELAY_FROM_CLIENT = 0xfe;
export const RELAY_UNICAST_TO_CLIENT = 0xfd;

const BUS_CHANNEL = 'roadblocks_bus';
const ROOM_TTL_MS = 45 * 1000; // Auto-expire ghost rooms if host stops heartbeating for 45s
export const MAX_ACTIVE_ROOMS = 64;
export const MAX_GUEST_ROOMS = 8;
const MAX_GUEST_ROOMS_PER_IP = 4;
export const MAX_WS_PER_IP = 24;
export const MAX_BUS_BINARY_BYTES = 256 * 1024;
const MAX_RX_BIN_SEQ = 4096;
const BROADCAST_COALESCE_MS = 150;
const DEFAULT_EMPTY_ROOM_GRACE_MS = 12_000;
const ACTIVE_SESSION_QUERY_TIMEOUT_MS = 350;

export function isAllowedWsOrigin(origin: string | undefined, hostHeader?: string): boolean {
  if (!origin) return true; // Non-browser clients omit Origin; browsers always send Origin on WS handshakes
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
    const allowed = new Set<string>(['https://htm-dot.github.io']);
    for (const o of (process.env.ALLOWED_ORIGINS || '').split(',')) {
      const clean = o.trim().toLowerCase().replace(/\/$/, '');
      if (clean) allowed.add(clean);
    }
    if (allowed.has(u.origin.toLowerCase())) return true;
    if (process.env.ALLOW_TRYCLOUDFLARE === '1' && h.endsWith('.trycloudflare.com')) return true;
    if (hostHeader && u.host.toLowerCase() === hostHeader.toLowerCase()) return true;
    return false;
  } catch {
    return false;
  }
}

export function encodeBusBinary(buf: Buffer): { b64: string; z?: 1 } {
  if (buf.length >= 192) {
    const comp = deflateRawSync(buf, { level: 1 });
    if (comp.length < buf.length) {
      return { b64: comp.toString('base64'), z: 1 };
    }
  }
  return { b64: buf.toString('base64') };
}

export function decodeBusBinary(b64: string, z?: number): Buffer {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length > MAX_BUS_BINARY_BYTES) {
    throw new Error(`Bus binary payload exceeds max size (${MAX_BUS_BINARY_BYTES} bytes)`);
  }
  return z === 1 ? inflateRawSync(raw, { maxOutputLength: MAX_BUS_BINARY_BYTES }) : raw;
}

export class WsRoomHub {
  private wss: WebSocketServer | null = null;
  private repo: RoadblocksRepository;
  private clients = new Map<string, WsClient>();
  private rooms = new Map<string, SharedRoom>();
  private gameRooms = new Map<string, ServerGameRoom>();
  private recentEndedSessions = new Map<string, PlayerRoomSessionSummary & { endedAt: number; persistedToPg?: boolean }>();
  private pendingPgSessionWrites = new Map<string, Promise<boolean>>();
  private sessionTokens = new Map<string, { serverId: string; slot: number; clientId: string; userId: string | null; username: string; avatar: AvatarConfig; customTShirtPixels: number[] | null; expiresAt: number }>();
  private revokedSessionTokens = new Map<string, number>();
  private revokedUserBefore = new Map<string, number>();
  private pendingActiveSessionReqs = new Map<string, { resolve: (s: PlayerRoomSessionSummary | null) => void; timer: ReturnType<typeof setTimeout> }>();
  private lastBroadcastPresenceKey: string | null = null;
  private isolateId = 'iso-' + crypto.randomBytes(4).toString('hex');

  private pgPool: Pool | null = null;
  private pgReady = false;
  private pgInitPromise: Promise<void> | null = null;
  private listenerClient: PgClient | null = null;
  private listenerClosingTimer: ReturnType<typeof setTimeout> | null = null;
  private listenerReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private listenerConnecting = false;
  private wsCountByIp = new Map<string, number>();
  private busAdapter: BusAdapter | null = null;
  private busAdapterSubscribed = false;
  private busAdapterSubPromise: Promise<void> | null = null;
  private sharedRoomsMap: Map<string, SharedRoom> | null = null;
  private datastore: DataStoreBackend | undefined;
  private busPubClient: PgClient | null = null;
  private pubConnectingPromise: Promise<PgClient | null> | null = null;
  private hostHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private busSeq = 0;
  private lastRxBinSeq = new Map<string, number>();
  private statefulOnly = process.env.ROADBLOCKS_STATEFUL === '1';
  private busQueue: Array<{ coalesceKey: string | null; msg: BusMessage }> = [];
  private busInFlight = false;
  private lastTooBigWarnMs = 0;
  private rxChunks = new Map<string, { parts: (string | undefined)[]; received: number; total: number; createdAt: number }>();
  private roomLocks = new Map<string, Promise<void>>();
  private roomsBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private emptyRoomGraceMs: number;
  private emptyRoomGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(httpServer: HttpServer | null, repo: RoadblocksRepository, opts?: WsRoomHubOptions) {
    this.repo = repo;
    this.busAdapter = opts?.busAdapter ?? null;
    this.sharedRoomsMap = opts?.sharedRoomsMap ?? null;
    this.datastore = opts?.datastore;
    this.emptyRoomGraceMs = typeof opts?.emptyRoomGraceMs === 'number' && opts.emptyRoomGraceMs >= 0
      ? opts.emptyRoomGraceMs
      : DEFAULT_EMPTY_ROOM_GRACE_MS;
    if (httpServer) {
      this.wss = new WebSocketServer({
        server: httpServer,
        path: '/ws',
        maxPayload: 64 * 1024,
        perMessageDeflate: false,
        verifyClient: (info: { origin: string; req: IncomingMessage }) => isAllowedWsOrigin(info.origin || info.req.headers.origin, info.req.headers.host),
      });
      this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));
    }
    const dbUrl = process.env.DATABASE_URL?.trim();
    const singleInstance = process.env.ROADBLOCKS_SINGLE_INSTANCE === '1';
    if (dbUrl && !singleInstance && !this.statefulOnly && !this.busAdapter) {
      this.pgPool = new Pool({
        connectionString: dbUrl,
        max: 5,
        ssl: pgSslOption(dbUrl),
      });
      this.pgPool.on('error', () => {});
    }
    // Periodically touch updated_at for any room hosted or simulated by THIS isolate, and prune dead WS clients
    this.hostHeartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const c of this.clients.values()) {
        if (now - c.lastPingMs > 40_000 && c.ws.readyState === WebSocket.OPEN) {
          try { c.ws.terminate(); } catch { /* ignore */ }
        }
      }
      // Expire old reconnect session tokens and stale incomplete bus chunks
      for (const [tok, rec] of this.sessionTokens.entries()) {
        if (now > rec.expiresAt) this.sessionTokens.delete(tok);
      }
      for (const [tok, exp] of this.revokedSessionTokens.entries()) {
        if (now > exp) this.revokedSessionTokens.delete(tok);
      }
      for (const [uid, revokedAt] of this.revokedUserBefore.entries()) {
        if (now - revokedAt > 24 * 60 * 60 * 1000) this.revokedUserBefore.delete(uid);
      }
      for (const [ck, c] of this.rxChunks.entries()) {
        if (now - c.createdAt > 15_000) this.rxChunks.delete(ck);
      }
      for (const [sk, sess] of this.recentEndedSessions.entries()) {
        if (now - sess.endedAt > 60_000) this.recentEndedSessions.delete(sk);
      }
      if (!this.pgPool || !this.pgReady) return;
      const hostedIds = new Set<string>();
      for (const sid of this.gameRooms.keys()) hostedIds.add(sid);
      for (const c of this.clients.values()) {
        if (!c.roomId || c.ws.readyState !== WebSocket.OPEN) continue;
        const r = this.rooms.get(c.roomId);
        if (r && r.hostClientId === c.id) hostedIds.add(r.serverId);
      }
      if (hostedIds.size > 0) {
        this.pgPool.query(
          `UPDATE roadblocks_live_rooms SET updated_at = NOW() WHERE server_id = ANY($1::text[])`,
          [Array.from(hostedIds)]
        ).catch(() => {});
      }
    }, 15_000);
    this.hostHeartbeatTimer.unref?.();
  }

  public getTransportStats(): {
    isolateId: string;
    transportMode: 'stateful' | 'multi-isolate';
    tcpNoDelay: boolean;
    activeGameRooms: number;
  } {
    return {
      isolateId: this.isolateId,
      transportMode: (this.pgPool || this.busAdapter) ? 'multi-isolate' : 'stateful',
      tcpNoDelay: true,
      activeGameRooms: this.gameRooms.size,
    };
  }

  /** Awaitable: pushes every room's dirty player/world/leaderboard data into the datastore (call before shutdown). */
  public async flushPersistence(): Promise<void> {
    await Promise.allSettled([...this.gameRooms.values()].map((gr) => gr.flushAllPersistence()));
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.hostHeartbeatTimer) {
      clearInterval(this.hostHeartbeatTimer);
      this.hostHeartbeatTimer = null;
    }
    if (this.listenerClosingTimer) {
      clearTimeout(this.listenerClosingTimer);
      this.listenerClosingTimer = null;
    }
    if (this.listenerReconnectTimer) {
      clearTimeout(this.listenerReconnectTimer);
      this.listenerReconnectTimer = null;
    }
    if (this.roomsBroadcastTimer) {
      clearTimeout(this.roomsBroadcastTimer);
      this.roomsBroadcastTimer = null;
    }
    if (this.presenceBroadcastTimer) {
      clearTimeout(this.presenceBroadcastTimer);
      this.presenceBroadcastTimer = null;
    }
    for (const timer of this.emptyRoomGraceTimers.values()) {
      clearTimeout(timer);
    }
    this.emptyRoomGraceTimers.clear();
    this.busQueue.length = 0;
    this.rxChunks.clear();
    this.lastRxBinSeq.clear();
    this.recentEndedSessions.clear();
    this.sessionTokens.clear();
    this.revokedSessionTokens.clear();
    this.revokedUserBefore.clear();
    for (const pending of this.pendingActiveSessionReqs.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingActiveSessionReqs.clear();
    this.pendingPgSessionWrites.clear();
    for (const gr of this.gameRooms.values()) {
      void gr.dispose();
    }
    this.gameRooms.clear();
    if (this.listenerClient) {
      const c = this.listenerClient;
      this.listenerClient = null;
      c.end().catch(() => {});
    }
    if (this.busPubClient) {
      const p = this.busPubClient;
      this.busPubClient = null;
      p.end().catch(() => {});
    }
    this.busAdapter?.close?.();
    if (this.pgPool) {
      this.pgPool.end().catch(() => {});
    }
  }

  private async ensurePubClient(): Promise<PgClient | null> {
    if (this.busPubClient) return this.busPubClient;
    if (!this.pgPool || this.disposed) return null;
    if (!this.pubConnectingPromise) {
      this.pubConnectingPromise = (async () => {
        const pubUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '').trim();
        if (!pubUrl) return null;
        const client = new PgClient({
          connectionString: pubUrl,
          ssl: pgSslOption(pubUrl),
        });
        client.on('error', () => {
          if (this.busPubClient === client) this.busPubClient = null;
        });
        client.on('end', () => {
          if (this.busPubClient === client) this.busPubClient = null;
        });
        await client.connect();
        if (this.disposed) {
          client.end().catch(() => {});
          return null;
        }
        this.busPubClient = client;
        return client;
      })()
        .catch(() => null)
        .finally(() => {
          this.pubConnectingPromise = null;
        });
    }
    return this.pubConnectingPromise;
  }

  private enqueueBus(msg: BusMessage, coalesceKey: string | null = null): void {
    if (this.disposed || (!this.pgPool && !this.busAdapter)) return;
    if (coalesceKey !== null) {
      for (let i = 0; i < this.busQueue.length; i++) {
        if (this.busQueue[i].coalesceKey === coalesceKey) {
          this.busQueue[i].msg = msg;
          void this.drainBusQueue();
          return;
        }
      }
    }
    if (this.busQueue.length >= MAX_BUS_QUEUE) {
      const dropIdx = this.busQueue.findIndex(
        (e) => e.coalesceKey !== null || e.msg.kind === 'bin' || e.msg.kind === 'bin_to_room'
      );
      if (dropIdx >= 0) {
        this.busQueue.splice(dropIdx, 1);
      } else {
        return;
      }
    }
    this.busQueue.push({ coalesceKey, msg });
    void this.drainBusQueue();
  }

  private async drainBusQueue(): Promise<void> {
    if (this.busInFlight || this.disposed || this.busQueue.length === 0) return;
    this.busInFlight = true;
    try {
      while (!this.disposed && this.busQueue.length > 0) {
        const batch = this.busQueue.splice(0, 64);
        const payloads: string[] = [];
        for (let i = 0; i < batch.length; i++) {
          const m = batch[i].msg;
          m.seq = ++this.busSeq;
          const payload = JSON.stringify(m);
          // Chunk oversized payloads (>7900 bytes) into numbered bus fragments instead of silently dropping!
          if (payload.length > 7900) {
            const b64 = Buffer.from(payload, 'utf8').toString('base64');
            const chunkSize = 7000;
            const total = Math.ceil(b64.length / chunkSize);
            if (total > 64) {
              const now = Date.now();
              if (now - this.lastTooBigWarnMs > 5000) {
                this.lastTooBigWarnMs = now;
                console.warn(`[WsRoomHub] Dropped excessively large pg_notify payload (${payload.length} bytes, ${total} chunks)`);
              }
              continue;
            }
            const chunkId = `${m.seq}`;
            for (let ci = 0; ci < total; ci++) {
              const chunkMsg: BusMessage = {
                kind: 'chunk',
                from: this.isolateId,
                seq: ++this.busSeq,
                id: chunkId,
                idx: ci,
                total,
                data: b64.slice(ci * chunkSize, (ci + 1) * chunkSize),
              };
              payloads.push(JSON.stringify(chunkMsg));
            }
            continue;
          }
          payloads.push(payload);
        }
        if (payloads.length === 0) continue;

        if (this.busAdapter) {
          await this.busAdapter.publish(payloads);
        } else {
          const pub = (await this.ensurePubClient()) || this.pgPool;
          if (!pub) continue;
          if (payloads.length === 1) {
            await pub.query(`SELECT pg_notify($1, $2)`, [BUS_CHANNEL, payloads[0]]);
          } else {
            await pub.query(`SELECT pg_notify($1, m) FROM unnest($2::text[]) AS m`, [BUS_CHANNEL, payloads]);
          }
        }
      }
    } catch {
      // swallow transient DB disconnect errors; busPubClient error handler clears client for reconnect
    } finally {
      this.busInFlight = false;
      if (!this.disposed && this.busQueue.length > 0) {
        void this.drainBusQueue();
      }
    }
  }

  private async ensurePgSchema(): Promise<boolean> {
    if (!this.pgPool) return false;
    if (this.pgReady) return true;
    if (!this.pgInitPromise) {
      this.pgInitPromise = (async () => {
        await this.pgPool!.query(`
          CREATE TABLE IF NOT EXISTS roadblocks_live_rooms (
            server_id TEXT PRIMARY KEY,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE TABLE IF NOT EXISTS roadblocks_verified_sessions (
            session_key TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            place_id TEXT NOT NULL,
            summary JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);
        this.pgReady = true;
      })().catch((err) => {
        console.warn('[WsRoomHub] PG schema init failed:', (err as Error).message);
        this.pgInitPromise = null;
      });
    }
    await this.pgInitPromise;
    return this.pgReady;
  }

  private async ensureListener(): Promise<void> {
    if (this.busAdapter) {
      if (this.busAdapterSubscribed) return;
      if (!this.busAdapterSubPromise) {
        this.busAdapterSubPromise = this.busAdapter.subscribe((raw) => this.handleBusPayload(raw))
          .then(() => { this.busAdapterSubscribed = true; })
          .finally(() => { this.busAdapterSubPromise = null; });
      }
      await this.busAdapterSubPromise;
      return;
    }
    if (!this.pgPool) return;
    if (this.listenerClosingTimer) {
      clearTimeout(this.listenerClosingTimer);
      this.listenerClosingTimer = null;
    }
    if (this.listenerReconnectTimer) {
      clearTimeout(this.listenerReconnectTimer);
      this.listenerReconnectTimer = null;
    }
    if (this.listenerClient || this.listenerConnecting) return;
    this.listenerConnecting = true;
    try {
      const listenUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '').trim();
      if (!listenUrl) return;
      const client = new PgClient({
        connectionString: listenUrl,
        ssl: pgSslOption(listenUrl),
      });
      const scheduleListenerReconnect = () => {
        if (this.clients.size > 0 && !this.disposed && !this.listenerReconnectTimer) {
          this.listenerReconnectTimer = setTimeout(() => {
            this.listenerReconnectTimer = null;
            void this.ensureListener();
          }, 1000);
          this.listenerReconnectTimer.unref?.();
        }
      };
      client.on('error', () => {
        if (this.listenerClient === client) this.listenerClient = null;
        scheduleListenerReconnect();
      });
      client.on('end', () => {
        if (this.listenerClient === client) this.listenerClient = null;
        scheduleListenerReconnect();
      });
      client.on('notification', (n) => {
        if (n.channel !== BUS_CHANNEL || !n.payload) return;
        this.handleBusPayload(n.payload);
      });
      await client.connect();
      if (this.disposed) {
        client.end().catch(() => {});
        return;
      }
      await client.query(`LISTEN ${BUS_CHANNEL}`);
      if (this.disposed) {
        client.end().catch(() => {});
        return;
      }
      this.listenerClient = client;
    } catch (err) {
      console.warn('[WsRoomHub] LISTEN connect failed:', (err as Error).message);
    } finally {
      this.listenerConnecting = false;
    }
  }

  private scheduleCloseListenerIfIdle(): void {
    if ((!this.listenerClient && !this.busPubClient) || this.clients.size > 0) return;
    if (this.listenerClosingTimer) return;
    this.listenerClosingTimer = setTimeout(() => {
      this.listenerClosingTimer = null;
      if (this.clients.size === 0) {
        if (this.listenerClient) {
          const c = this.listenerClient;
          this.listenerClient = null;
          c.end().catch(() => {});
        }
        if (this.busPubClient) {
          const p = this.busPubClient;
          this.busPubClient = null;
          p.end().catch(() => {});
        }
      }
    }, 30_000);
    this.listenerClosingTimer.unref?.();
  }

  private publishBus(msg: BusMessage): void {
    this.enqueueBus(msg, null);
  }

  private createGameRoom(serverId: string, placeId: string): ServerGameRoom {
    const gameRoom = new ServerGameRoom(serverId, placeId, this.repo, {
      sendBinaryToClient: (cid, data) => this.deliverBinaryToClient(cid, Buffer.isBuffer(data) ? data : Buffer.from(data)),
      broadcastBinaryToRoom: (data, excludeClientId) => this.broadcastBinaryToRoom(serverId, Buffer.isBuffer(data) ? data : Buffer.from(data), excludeClientId),
    }, true, {
      datastore: this.datastore,
      onWorldDelta: (pid, originRoomId, delta) => {
        this.deliverWorldDeltaLocal(pid, originRoomId, delta);
        this.publishBus({ kind: 'world_delta', from: this.isolateId, placeId: pid, originRoomId, delta });
      },
      onNotifyUser: (userId, payload) => this.notifyUser(userId, payload),
      onPlayerSessionEnd: (userId, summary) => this.recordEndedSession(userId, summary),
      onPlayerLeave: (clientId) => {
        const localClient = this.clients.get(clientId);
        if (localClient) {
          localClient.voluntaryLeave = true;
          void this.leaveRoom(localClient);
        } else {
          gameRoom.removePlayer(clientId);
          void this.removeRemoteMemberFromRoom(serverId, clientId);
        }
      },
      onPlayerAvatarUpdate: (clientId, avatar, customTShirtPixels) => {
        const localClient = this.clients.get(clientId);
        if (localClient) {
          if (avatar) localClient.avatar = { ...avatar };
          if (customTShirtPixels !== undefined) localClient.customTShirtPixels = customTShirtPixels;
        }
        void this.mutateRoomAtomically(serverId, (room) => {
          if (!room || !room.members[clientId]) return { action: 'noop', result: false };
          room.members[clientId] = {
            ...room.members[clientId],
            ...(avatar ? { avatar: { ...avatar } } : {}),
            ...(customTShirtPixels !== undefined ? { customTShirtPixels } : {}),
          };
          return { action: 'save', room, result: true };
        }).then((updated) => {
          if (updated) this.broadcastRooms();
        });
      },
    });
    this.gameRooms.set(serverId, gameRoom);
    void gameRoom.initPersistence().catch((e) => console.error('[world] initPersistence failed', placeId, e));
    // Without a listener this isolate would never receive world deltas or resets from its sibling rooms.
    void this.ensureListener();
    return gameRoom;
  }

  // Async so the player's saved data loads before spawn (hat scripts read it on spawn).
  private addLocalPlayer(gameRoom: ServerGameRoom, client: WsClient, slot: number, isRejoin = false): void {
    gameRoom.addPlayerAsync(client.id, slot, client.userId, client.username, client.avatar, client.customTShirtPixels, isRejoin)
      .catch((err) => console.error('[WsRoomHub] addPlayer failed:', err));
  }

  /** Other rooms of the same place on this isolate. The origin room already applied its own delta. */
  private deliverWorldDeltaLocal(placeId: string, originRoomId: string, delta: WorldStateDelta): void {
    for (const [sid, gr] of this.gameRooms) {
      if (sid !== originRoomId && gr.placeId === placeId) gr.applyRemoteWorldDelta(delta);
    }
  }

  private applyWorldResetLocal(placeId: string, newVersion: number): void {
    for (const gr of this.gameRooms.values()) {
      if (gr.placeId === placeId) gr.applyWorldReset(newVersion);
    }
  }

  public broadcastWorldReset(placeId: string, newVersion: number): void {
    this.applyWorldResetLocal(placeId, newVersion);
    this.publishBus({ kind: 'world_reset', from: this.isolateId, placeId, newVersion });
  }

  private invalidatePlaceDataStoreLocal(
    placeId: string,
    opts: {
      userId?: string;
      key?: string;
      val?: DataStorePrimitive | null;
      clearBoard?: string;
      globalKey?: string;
      globalVal?: DataStorePrimitive | null;
    }
  ): void {
    for (const gr of this.gameRooms.values()) {
      if (gr.placeId === placeId) gr.invalidateDataStore(opts);
    }
  }

  public invalidatePlaceDataStore(
    placeId: string,
    opts: {
      userId?: string;
      key?: string;
      val?: DataStorePrimitive | null;
      clearBoard?: string;
      globalKey?: string;
      globalVal?: DataStorePrimitive | null;
    }
  ): void {
    this.invalidatePlaceDataStoreLocal(placeId, opts);
    this.publishBus({ kind: 'datastore_invalidate', from: this.isolateId, placeId, opts });
  }

  private handleBusPayload(raw: string): void {
    let msg: BusMessage;
    try {
      msg = JSON.parse(raw) as BusMessage;
    } catch {
      return;
    }
    if (msg.from === this.isolateId) return;

    if (msg.kind === 'chunk') {
      const { id, idx, total, data } = msg;
      if (typeof id !== 'string' || typeof data !== 'string' || !Number.isInteger(total) || total < 1 || total > 64 || !Number.isInteger(idx) || idx < 0 || idx >= total) {
        return;
      }
      const key = `${msg.from}:${id}`;
      let entry = this.rxChunks.get(key);
      if (!entry) {
        if (this.rxChunks.size >= 128) {
          const now = Date.now();
          for (const [k, v] of this.rxChunks.entries()) {
            if (now - v.createdAt > 15_000) this.rxChunks.delete(k);
          }
          while (this.rxChunks.size >= 128) {
            const oldestKey = this.rxChunks.keys().next().value;
            if (oldestKey === undefined) break;
            this.rxChunks.delete(oldestKey);
          }
        }
        entry = { parts: new Array<string | undefined>(total), received: 0, total, createdAt: Date.now() };
        this.rxChunks.set(key, entry);
      }
      if (entry.total !== total) return;
      if (entry.parts[idx] === undefined) {
        entry.parts[idx] = data;
        entry.received++;
      }
      if (entry.received === entry.total) {
        this.rxChunks.delete(key);
        try {
          const reassembled = Buffer.from(entry.parts.join(''), 'base64').toString('utf8');
          const parsedInner = JSON.parse(reassembled) as { kind?: string };
          if (parsedInner && parsedInner.kind === 'chunk') return;
          this.handleBusPayload(reassembled);
        } catch {
          // ignore malformed chunk payload
        }
      }
      return;
    }

    if (msg.kind === 'rooms_sync') {
      void this.refreshRoomsFromDb().then(() => {
        this.broadcastRoomsLocal();
        this.broadcastPresence();
      });
      return;
    }

    if (msg.kind === 'world_delta') {
      this.deliverWorldDeltaLocal(msg.placeId, msg.originRoomId, msg.delta);
      return;
    }

    if (msg.kind === 'world_reset') {
      this.applyWorldResetLocal(msg.placeId, msg.newVersion);
      return;
    }

    if (msg.kind === 'datastore_invalidate') {
      this.invalidatePlaceDataStoreLocal(msg.placeId, msg.opts);
      return;
    }

    if (msg.kind === 'verified_session') {
      this.mergeEndedSessionLocal(msg.userId, msg.summary);
      return;
    }

    if (msg.kind === 'verified_session_consumed') {
      this.recentEndedSessions.delete(`${msg.userId}:${msg.placeId}`);
      return;
    }

    if (msg.kind === 'consume_active_session_req') {
      const summary = this.consumeActiveRoomSessionLocal(msg.userId, msg.placeId);
      if (summary) {
        this.publishBus({
          kind: 'consume_active_session_res',
          from: this.isolateId,
          reqId: msg.reqId,
          toIsolateId: msg.from,
          summary,
        });
      }
      return;
    }

    if (msg.kind === 'consume_active_session_res') {
      if (msg.toIsolateId === this.isolateId) {
        const pending = this.pendingActiveSessionReqs.get(msg.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingActiveSessionReqs.delete(msg.reqId);
          pending.resolve(msg.summary);
        }
      }
      return;
    }

    if (msg.kind === 'disconnect_user') {
      this.disconnectUserLocal(msg.userId, msg.reason, msg.revokedAt, msg.revokedTokens);
      return;
    }

    if (msg.kind === 'room_avatar_update') {
      const r = this.rooms.get(msg.roomId);
      if (r && r.members[msg.clientId]) {
        r.members[msg.clientId] = {
          ...r.members[msg.clientId],
          avatar: { ...msg.avatar },
          ...(msg.customTShirtPixels !== undefined ? { customTShirtPixels: msg.customTShirtPixels } : {}),
        };
      }
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        gr.updatePlayerAvatar(msg.clientId, msg.avatar, msg.customTShirtPixels);
      }
      return;
    }

    if (msg.kind === 'client_left_room') {
      const localClient = this.clients.get(msg.clientId);
      if (localClient && localClient.roomId === msg.roomId) {
        localClient.roomId = null;
        localClient.slot = 0;
        localClient.roomJoined = false;
        localClient.voluntaryLeave = true;
        this.deleteSessionTokensForClient(localClient.id, msg.roomId);
      }
      return;
    }

    if (msg.kind === 'gamepass_grant') {
      const user = this.repo.findUserById(msg.userId);
      if (user) {
        if (!Array.isArray(user.ownedGamepasses)) user.ownedGamepasses = [];
        if (!user.ownedGamepasses.includes(msg.passId)) {
          user.ownedGamepasses.push(msg.passId);
        }
        if (!this.repo.state.gamepasses?.[msg.passId]) {
          void this.repo.reloadFromBackend().catch(() => {});
        }
      } else {
        void this.repo.reloadFromBackend().catch(() => {});
      }
      return;
    }

    if (msg.kind === 'bin') {
      if (typeof msg.seq === 'number') {
        const key = `${msg.from}:${msg.toClientId || msg.roomId || ''}`;
        const prev = this.lastRxBinSeq.get(key) || 0;
        if (msg.seq < prev && prev - msg.seq < 1000) return; // Drop out-of-order binary frame
        if (!this.lastRxBinSeq.has(key) && this.lastRxBinSeq.size >= MAX_RX_BIN_SEQ) {
          const oldest = this.lastRxBinSeq.keys().next().value;
          if (oldest !== undefined) this.lastRxBinSeq.delete(oldest);
        }
        this.lastRxBinSeq.set(key, msg.seq);
      }
      let buf: Buffer;
      try {
        buf = decodeBusBinary(msg.b64, msg.z);
      } catch {
        return;
      }
      if (msg.toClientId) {
        const target = this.clients.get(msg.toClientId);
        if (target && target.ws.readyState === WebSocket.OPEN) {
          try { target.ws.send(buf, { binary: true }); } catch { /* ignore */ }
        }
      } else if (msg.roomId) {
        for (const c of this.clients.values()) {
          if (c.roomId === msg.roomId && c.id !== msg.excludeClientId && c.ws.readyState === WebSocket.OPEN) {
            try { c.ws.send(buf, { binary: true }); } catch { /* ignore */ }
          }
        }
      }
      return;
    }

    if (msg.kind === 'bin_to_room') {
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        let buf: Buffer;
        try {
          buf = decodeBusBinary(msg.b64, msg.z);
        } catch {
          return;
        }
        gr.handleClientBinary(msg.senderClientId, buf);
      }
      return;
    }

    if (msg.kind === 'room_join') {
      this.cancelEmptyRoomGraceTimer(msg.roomId);
      const r = this.rooms.get(msg.roomId);
      if (r) r.members[msg.member.id] = msg.member;
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        const m = msg.member;
        void gr
          .addPlayerAsync(m.id, m.slot, m.userId, m.username, m.avatar, m.customTShirtPixels, Boolean(msg.isRejoin))
          .catch((err) => console.error('[WsRoomHub] remote addPlayerAsync failed:', err));
      }
      return;
    }

    if (msg.kind === 'room_leave') {
      const r = this.rooms.get(msg.roomId);
      if (r) delete r.members[msg.clientId];
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        gr.removePlayer(msg.clientId);
      }
      return;
    }

    if (msg.kind === 'room_dispose') {
      this.cancelEmptyRoomGraceTimer(msg.roomId);
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        void gr.dispose();
        this.gameRooms.delete(msg.roomId);
      }
      this.rooms.delete(msg.roomId);
      this.pruneRxBinSeqForTarget(msg.roomId);
      return;
    }

    if (msg.kind === 'json') {
      if (msg.toClientId) {
        const target = this.clients.get(msg.toClientId);
        if (target) this.sendJson(target.ws, msg.data);
      } else if (msg.toUserId) {
        for (const c of this.clients.values()) {
          if (c.userId === msg.toUserId) this.sendJson(c.ws, msg.data);
        }
      }
    }
  }

  private isRoomAliveInCache(r: SharedRoom | null | undefined, now: number): boolean {
    if (!r || !r.serverId || !r.members) return false;
    if (Object.keys(r.members).length > 0) return true;
    if (this.emptyRoomGraceTimers.has(r.serverId)) return true;
    if (typeof r.emptySince === 'number' && now - r.emptySince <= this.emptyRoomGraceMs + 5000) return true;
    return false;
  }

  public async refreshRoomsFromDb(): Promise<void> {
    const now = Date.now();
    if (this.sharedRoomsMap) {
      const next = new Map<string, SharedRoom>();
      for (const [sid, r] of this.sharedRoomsMap.entries()) {
        if (this.isRoomAliveInCache(r, now)) {
          next.set(sid, structuredClone(r));
        }
      }
      this.rooms = next;
      return;
    }
    if (!(await this.ensurePgSchema())) return;
    try {
      const cutoff = new Date(now - ROOM_TTL_MS).toISOString();
      await this.pgPool!.query(`DELETE FROM roadblocks_live_rooms WHERE updated_at < $1`, [cutoff]);
      const res = await this.pgPool!.query(`SELECT payload FROM roadblocks_live_rooms`);
      const next = new Map<string, SharedRoom>();
      for (const row of res.rows) {
        const r = row.payload as SharedRoom;
        if (this.isRoomAliveInCache(r, now)) {
          next.set(r.serverId, r);
        }
      }
      this.rooms = next;
    } catch (err) {
      console.warn('[WsRoomHub] refreshRoomsFromDb failed:', (err as Error).message);
    }
  }

  private async saveRoomToDb(room: SharedRoom): Promise<void> {
    if (this.sharedRoomsMap) {
      this.sharedRoomsMap.set(room.serverId, structuredClone(room));
      return;
    }
    if (!(await this.ensurePgSchema())) return;
    try {
      await this.pgPool!.query(
        `INSERT INTO roadblocks_live_rooms (server_id, payload, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (server_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [room.serverId, JSON.stringify(room)]
      );
    } catch (err) {
      console.warn('[WsRoomHub] saveRoomToDb failed:', (err as Error).message);
    }
  }

  private async deleteRoomFromDb(serverId: string): Promise<void> {
    if (this.sharedRoomsMap) {
      this.sharedRoomsMap.delete(serverId);
      return;
    }
    if (!(await this.ensurePgSchema())) return;
    try {
      await this.pgPool!.query(`DELETE FROM roadblocks_live_rooms WHERE server_id = $1`, [serverId]);
    } catch {
      // ignore
    }
  }

  private async loadSingleRoomFromDb(serverId: string): Promise<SharedRoom | null> {
    if (this.sharedRoomsMap) {
      const found = this.sharedRoomsMap.get(serverId);
      if (!found) {
        this.rooms.delete(serverId);
        return null;
      }
      const copy = structuredClone(found);
      this.rooms.set(serverId, copy);
      return copy;
    }
    if (!(await this.ensurePgSchema())) return this.rooms.get(serverId) || null;
    try {
      const res = await this.pgPool!.query(`SELECT payload FROM roadblocks_live_rooms WHERE server_id = $1`, [serverId]);
      if (!res.rows.length) {
        this.rooms.delete(serverId);
        return null;
      }
      const room = res.rows[0].payload as SharedRoom;
      this.rooms.set(serverId, room);
      return room;
    } catch {
      return this.rooms.get(serverId) || null;
    }
  }

  private async withRoomLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.roomLocks.get(serverId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    const chain = prev.then(() => next);
    this.roomLocks.set(serverId, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.roomLocks.get(serverId) === chain) {
        this.roomLocks.delete(serverId);
      }
    }
  }

  private async mutateRoomAtomically<T>(
    serverId: string,
    mutator: (room: SharedRoom | null) =>
      | { action: 'save'; room: SharedRoom; result: T }
      | { action: 'delete'; result: T }
      | { action: 'noop'; result: T }
  ): Promise<T> {
    return this.withRoomLock(serverId, async () => {
      if (this.sharedRoomsMap) {
        const found = this.sharedRoomsMap.get(serverId);
        const current = found ? structuredClone(found) : null;
        const decision = mutator(current);
        if (decision.action === 'save') {
          this.sharedRoomsMap.set(serverId, structuredClone(decision.room));
          this.rooms.set(serverId, decision.room);
        } else if (decision.action === 'delete') {
          this.sharedRoomsMap.delete(serverId);
          this.rooms.delete(serverId);
        } else if (!current) {
          this.rooms.delete(serverId);
        }
        return decision.result;
      }

      if (this.pgPool && (await this.ensurePgSchema())) {
        const poolWithConnect = this.pgPool as unknown as {
          connect?: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>; release: () => void }>;
        };
        if (typeof poolWithConnect.connect !== 'function') {
          const current = this.rooms.get(serverId) || null;
          const decision = mutator(current);
          if (decision.action === 'save') {
            this.rooms.set(serverId, decision.room);
            await this.saveRoomToDb(decision.room);
          } else if (decision.action === 'delete') {
            this.rooms.delete(serverId);
            await this.deleteRoomFromDb(serverId);
          }
          return decision.result;
        }
        const pgClient = await poolWithConnect.connect();
        try {
          await pgClient.query('BEGIN');
          const res = await pgClient.query(
            `SELECT payload FROM roadblocks_live_rooms WHERE server_id = $1 FOR UPDATE`,
            [serverId]
          );
          const current = res.rows.length ? (res.rows[0].payload as SharedRoom) : null;
          const decision = mutator(current);
          if (decision.action === 'save') {
            await pgClient.query(
              `INSERT INTO roadblocks_live_rooms (server_id, payload, updated_at)
               VALUES ($1, $2::jsonb, NOW())
               ON CONFLICT (server_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
              [serverId, JSON.stringify(decision.room)]
            );
            this.rooms.set(serverId, decision.room);
          } else if (decision.action === 'delete') {
            await pgClient.query(`DELETE FROM roadblocks_live_rooms WHERE server_id = $1`, [serverId]);
            this.rooms.delete(serverId);
          } else if (!current) {
            this.rooms.delete(serverId);
          }
          await pgClient.query('COMMIT');
          return decision.result;
        } catch (err) {
          try { await pgClient.query('ROLLBACK'); } catch { /* ignore */ }
          console.warn('[WsRoomHub] mutateRoomAtomically failed:', (err as Error).message);
          // Fall back to local cache state on transient DB error
          const fallback = this.rooms.get(serverId) || null;
          const decision = mutator(fallback);
          if (decision.action === 'save') this.rooms.set(serverId, decision.room);
          else if (decision.action === 'delete') this.rooms.delete(serverId);
          return decision.result;
        } finally {
          pgClient.release();
        }
      }

      const current = this.rooms.get(serverId) || null;
      const decision = mutator(current);
      if (decision.action === 'save') {
        this.rooms.set(serverId, decision.room);
      } else if (decision.action === 'delete') {
        this.rooms.delete(serverId);
      }
      return decision.result;
    });
  }

  public handleConnection(ws: WebSocket, req?: IncomingMessage): void {
    const rawSocket = (ws as unknown as { _socket?: { setNoDelay?: (v: boolean) => void; remoteAddress?: string } })._socket;
    let forwardedIp = '';
    if (process.env.TRUST_PROXY === '1' && req?.headers) {
      const cfHeader = req.headers['cf-connecting-ip'];
      const cfIp = (Array.isArray(cfHeader) ? cfHeader[0] : cfHeader)?.trim() || '';
      if (cfIp) {
        forwardedIp = cfIp;
      } else {
        const xff = req.headers['x-forwarded-for'];
        const xffStr = Array.isArray(xff) ? xff.join(',') : (typeof xff === 'string' ? xff : '');
        if (xffStr) {
          const parts = xffStr.split(',').map((s) => s.trim()).filter(Boolean);
          forwardedIp = parts[parts.length - 1] || '';
        }
        if (!forwardedIp) {
          const realIp = req.headers['x-real-ip'];
          forwardedIp = (Array.isArray(realIp) ? realIp[0] : realIp)?.trim() || '';
        }
      }
    }
    const clientIp = forwardedIp || req?.socket?.remoteAddress || rawSocket?.remoteAddress || '';
    if (clientIp) {
      const curCount = this.wsCountByIp.get(clientIp) || 0;
      if (curCount >= MAX_WS_PER_IP) {
        try { ws.close(1008, 'Too many connections from this IP'); } catch { /* ignore */ }
        return;
      }
      this.wsCountByIp.set(clientIp, curCount + 1);
    }
    let ipReleased = false;
    const releaseIp = () => {
      if (ipReleased || !clientIp) return;
      ipReleased = true;
      const next = (this.wsCountByIp.get(clientIp) || 1) - 1;
      if (next <= 0) this.wsCountByIp.delete(clientIp);
      else this.wsCountByIp.set(clientIp, next);
    };
    // Disable Nagle's algorithm immediately for minimal input/snapshot latency
    rawSocket?.setNoDelay?.(true);
    const cid = 'ws-' + crypto.randomBytes(5).toString('hex');
    const client: WsClient = {
      id: cid,
      ws,
      userId: null,
      username: `Player ${Math.floor(10000 + Math.random() * 90000)}`,
      avatar: defaultAvatar(),
      customTShirtPixels: null,
      roomId: null,
      slot: 0,
      lastPingMs: Date.now(),
      ip: clientIp || undefined,
    };
    this.clients.set(cid, client);
    void this.ensureListener();

    void this.refreshRoomsFromDb().then(() => {
      this.sendJson(ws, {
        type: 'hello',
        clientId: cid,
        isolateId: this.isolateId,
        transportMode: (this.pgPool || this.busAdapter) ? 'multi-isolate' : 'stateful',
        servers: this.getPublicServers(),
      });
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        this.handleBinaryFrame(client, data);
      } else {
        const raw = data.toString();
        let isLeaveRoom = false;
        try {
          const peek = JSON.parse(raw) as { type?: unknown };
          if (peek && peek.type === 'leave_room') {
            isLeaveRoom = true;
            if (client.roomId !== null) client.voluntaryLeave = true;
          }
        } catch { /* ignore */ }
        const now = Date.now();
        if (!client.ctrlWindowStart || now - client.ctrlWindowStart >= 1000) {
          client.ctrlWindowStart = now;
          client.ctrlCount = 0;
        }
        const pending = client.ctrlPending || 0;
        const allowLeaveBypass = isLeaveRoom && client.roomId !== null && !client.leaveRoomQueued;
        if (!allowLeaveBypass) {
          if (++(client.ctrlCount!) > 30) return;
          if (pending >= MAX_CTRL_QUEUE_DEPTH) return;
        } else {
          client.leaveRoomQueued = true;
        }
        client.ctrlPending = pending + 1;
        client.controlQueue = (client.controlQueue ?? Promise.resolve())
          .then(() => this.handleControlMessage(client, raw))
          .catch(() => { /* isolate per-message errors so client queue never stalls */ })
          .finally(() => {
            if (allowLeaveBypass) client.leaveRoomQueued = false;
            client.ctrlPending = Math.max(0, (client.ctrlPending || 1) - 1);
          });
      }
    });

    ws.on('close', () => {
      releaseIp();
      const allowGracePeriod = Boolean(client.roomJoined && !client.kicked && !client.voluntaryLeave);
      void this.leaveRoom(client, { allowGracePeriod });
      this.clients.delete(cid);
      this.pruneRxBinSeqForTarget(cid);
      this.broadcastPresence();
      this.scheduleCloseListenerIfIdle();
    });

    ws.on('error', () => {
      releaseIp();
      const allowGracePeriod = Boolean(client.roomJoined && !client.kicked && !client.voluntaryLeave);
      void this.leaveRoom(client, { allowGracePeriod });
      this.clients.delete(cid);
      this.pruneRxBinSeqForTarget(cid);
      this.scheduleCloseListenerIfIdle();
    });
  }

  private isClientConnected(client: WsClient): boolean {
    return this.clients.has(client.id) && client.ws.readyState === WebSocket.OPEN;
  }

  private sendJson(ws: WebSocket, obj: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
    }
  }

  private deliverJsonToClient(clientId: string, obj: unknown): void {
    const local = this.clients.get(clientId);
    if (local) {
      this.sendJson(local.ws, obj);
    } else {
      this.publishBus({ kind: 'json', from: this.isolateId, toClientId: clientId, data: obj });
    }
  }

  private pruneRxBinSeqForTarget(targetId: string): void {
    const suffix = `:${targetId}`;
    for (const k of this.lastRxBinSeq.keys()) {
      if (k.endsWith(suffix)) this.lastRxBinSeq.delete(k);
    }
  }

  private deliverBinaryToClient(clientId: string, buf: Buffer, preEncoded?: { b64: string; z?: 1 }): void {
    const local = this.clients.get(clientId);
    if (local) {
      if (local.ws.readyState === WebSocket.OPEN) {
        try { local.ws.send(buf, { binary: true }); } catch { /* ignore */ }
      }
    } else if (this.pgPool || this.busAdapter) {
      const enc = preEncoded ?? encodeBusBinary(buf);
      const msg: BusMessage = { kind: 'bin', from: this.isolateId, toClientId: clientId, b64: enc.b64, ...(enc.z ? { z: 1 } : {}) };
      this.enqueueBus(msg, buf[0] === 2 ? `c:${clientId}` : null);
    }
  }


  private toSharedMember(client: WsClient): SharedMember {
    return {
      id: client.id,
      userId: client.userId,
      username: client.username,
      avatar: client.avatar,
      customTShirtPixels: client.customTShirtPixels,
      slot: client.slot,
      isolateId: this.isolateId,
    };
  }

  private getTokenSecret(): string {
    const configured = process.env.SESSION_SECRET || process.env.OFFICIAL_ADMIN_PASSWORD;
    if (configured) return configured;
    if (!ephemeralHmacSecret) {
      ephemeralHmacSecret = crypto.randomBytes(32).toString('hex');
      if (!warnedEphemeralSecret) {
        warnedEphemeralSecret = true;
        console.warn('[WsRoomHub] SESSION_SECRET/OFFICIAL_ADMIN_PASSWORD not set; using ephemeral per-process HMAC secret.');
      }
    }
    return ephemeralHmacSecret;
  }

  private signRoomToken(serverId: string, slot: number, userId: string | null): string {
    const iat = Date.now();
    const exp = iat + 24 * 60 * 60 * 1000;
    const payload = Buffer.from(JSON.stringify({ s: serverId, l: slot, u: userId || '', i: iat, e: exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', this.getTokenSecret()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifyRoomToken(token: string, expectedServerId: string): { slot: number; userId: string; iat: number } | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', this.getTokenSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { s: string; l: number; u: string; i?: number; e: number };
      if (data.s !== expectedServerId || Date.now() > data.e) return null;
      const iat = typeof data.i === 'number' ? data.i : (data.e - 24 * 60 * 60 * 1000);
      return { slot: data.l, userId: data.u, iat };
    } catch {
      return null;
    }
  }

  private async handleControlMessage(client: WsClient, raw: string): Promise<void> {
    if (!this.isClientConnected(client)) return;
    const now = Date.now();

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type || '');
    client.lastPingMs = now;
    if (type === 'ping') {
      this.sendJson(client.ws, { type: 'pong', ts: msg.ts });
      return;
    }
    if (type === 'auth') {
      const token = typeof msg.token === 'string' ? msg.token : undefined;
      if (token && !this.repo.getUserByToken(token)) {
        await this.repo.reloadFromBackend();
      }
      const user = this.repo.getUserByToken(token);
      if (user) {
        client.userId = user.id;
        client.username = user.username;
        client.avatar = { ...user.avatar };
        client.customTShirtPixels = user.customTShirtId
          ? this.repo.state.customCatalog[user.customTShirtId]?.pixels16 || null
          : null;
      } else {
        client.userId = null;
        if (typeof msg.username === 'string' && msg.username.trim()) {
          const requested = msg.username.trim().slice(0, 18);
          client.username = this.repo.findUserByUsername(requested)
            ? `Guest_${requested}`.slice(0, 18)
            : requested;
        }
        if (msg.avatar && typeof msg.avatar === 'object') {
          client.avatar = enforceOwnedAvatar(this.repo, null, msg.avatar as AvatarConfig);
        }
        client.customTShirtPixels = null;
      }
      await this.refreshRoomsFromDb();
      this.broadcastPresence();
      this.sendJson(client.ws, { type: 'auth_ok', userId: client.userId });
      this.sendJson(client.ws, { type: 'rooms_update', servers: this.getPublicServers() });
      return;
    }

    if (type === 'avatar_update') {
      if (msg.avatar && typeof msg.avatar === 'object') {
        client.avatar = enforceOwnedAvatar(this.repo, client.userId, msg.avatar as AvatarConfig);
      }
      if (Array.isArray(msg.customTShirtPixels) && shirtRes(msg.customTShirtPixels.length)) {
        client.customTShirtPixels = resolveOwnedCustomTShirt(this.repo, client.userId, msg.customTShirtPixels as number[]);
      } else if (msg.customTShirtPixels === null) {
        client.customTShirtPixels = null;
      }
      if (client.roomId) {
        const roomId = client.roomId;
        const updated = await this.mutateRoomAtomically(roomId, (room) => {
          if (!room || !room.members[client.id]) return { action: 'noop', result: false };
          room.members[client.id] = this.toSharedMember(client);
          return { action: 'save', room, result: true };
        });
        if (updated) {
          const localGameRoom = this.gameRooms.get(roomId);
          if (localGameRoom) {
            localGameRoom.updatePlayerAvatar(client.id, client.avatar, client.customTShirtPixels);
          } else if (this.pgPool || this.busAdapter) {
            this.publishBus({
              kind: 'room_avatar_update',
              from: this.isolateId,
              roomId,
              clientId: client.id,
              avatar: client.avatar,
              customTShirtPixels: client.customTShirtPixels,
            });
          }
          this.broadcastRooms();
        }
      }
      return;
    }

    if (type === 'create_room') {
      if (client.lastCreateRoomMs && now - client.lastCreateRoomMs < 4000) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Please wait a few seconds before creating another server.' });
        return;
      }
      client.lastCreateRoomMs = now;
      await this.leaveRoom(client);
      if (!this.isClientConnected(client)) return;
      if (this.sharedRoomsMap || this.pgPool) {
        await this.refreshRoomsFromDb();
        if (!this.isClientConnected(client)) return;
      }
      if (this.rooms.size >= MAX_ACTIVE_ROOMS) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Maximum active servers reached. Please try again later.' });
        return;
      }
      if (!client.userId) {
        let guestRooms = 0;
        let guestIpRooms = 0;
        for (const r of this.rooms.values()) {
          if (!r.creatorUserId) {
            guestRooms++;
            if (client.ip && r.creatorClientId && this.clients.get(r.creatorClientId)?.ip === client.ip) {
              guestIpRooms++;
            }
          }
        }
        if (guestRooms >= MAX_GUEST_ROOMS || (client.ip && guestIpRooms >= MAX_GUEST_ROOMS_PER_IP)) {
          this.sendJson(client.ws, { type: 'room_error', error: 'Guest server limit reached. Sign in to create more servers.' });
          return;
        }
      }
      const placeId = String(msg.placeId || 'crossroads').slice(0, 48);
      const hasValidPlace = (pid: string): boolean =>
        Object.hasOwn(PLACE_BY_ID, pid) || Object.hasOwn(this.repo.state.places, pid);
      if (!hasValidPlace(placeId)) {
        await this.repo.reloadFromBackend();
        if (!this.isClientConnected(client)) return;
      }
      if (!hasValidPlace(placeId)) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Place not found.' });
        return;
      }
      const placeTitle = String(msg.placeTitle || placeId).slice(0, 48);
      const serverName = String(msg.serverName || `${client.username}'s ${placeTitle}`).slice(0, 48);
      const maxPlayers = Math.min(MAX_PLAYERS, Math.max(2, Math.trunc(Number(msg.maxPlayers)) || MAX_PLAYERS));
      const isPrivate = Boolean(msg.isPrivate);
      const inviteCode = isPrivate ? crypto.randomBytes(6).toString('hex') : undefined;
      const serverId = 'wsrv-' + crypto.randomBytes(6).toString('hex');
      const sessionToken = this.signRoomToken(serverId, 0, client.userId);

      client.roomId = serverId;
      client.slot = 0;

      const room: SharedRoom = {
        serverId,
        placeId,
        placeTitle,
        serverName,
        hostClientId: 'server',
        creatorUserId: client.userId,
        creatorClientId: client.id,
        creatorUsername: client.username,
        authoritativeIsolateId: this.isolateId,
        maxPlayers,
        isPrivate,
        ...(inviteCode ? { inviteCode } : {}),
        members: { [client.id]: this.toSharedMember(client) },
        createdAt: Date.now(),
      };
      this.rooms.set(serverId, room);
      await this.saveRoomToDb(room);
      if (!this.isClientConnected(client)) {
        await this.leaveRoom(client);
        return;
      }

      // Spawn authoritative ServerGameRoom on this isolate (runs physics + server-only scripts!)
      const gameRoom = this.createGameRoom(serverId, placeId);
      this.storeSessionToken(sessionToken, {
        serverId,
        slot: 0,
        clientId: client.id,
        userId: client.userId,
        username: client.username,
        avatar: client.avatar,
        customTShirtPixels: client.customTShirtPixels,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      });

      client.roomJoined = true;
      client.voluntaryLeave = false;
      this.sendJson(client.ws, {
        type: 'room_joined',
        serverId,
        placeId,
        isHost: false,
        authoritativeServer: true,
        slot: 0,
        serverName,
        sessionToken,
        ...(inviteCode ? { inviteCode } : {}),
      });
      this.addLocalPlayer(gameRoom, client, 0);
      this.broadcastRooms();
      this.broadcastPresence();
      return;
    }

    if (type === 'join_room') {
      await this.leaveRoom(client);
      if (!this.isClientConnected(client)) return;
      const serverId = String(msg.serverId || '');
      const suppliedInviteCode = typeof msg.inviteCode === 'string' ? msg.inviteCode.trim() : '';
      const joinRes = await this.mutateRoomAtomically<
        | { ok: true; room: SharedRoom; freeSlot: number; member: SharedMember; sessionToken: string }
        | { ok: false; error: string }
      >(serverId, (room) => {
        if (!this.isClientConnected(client)) return { action: 'noop', result: { ok: false, error: 'Client disconnected.' } };
        if (!room) return { action: 'noop', result: { ok: false, error: 'Server is no longer active.' } };
        if (room.isPrivate) {
          const isCreator =
            (room.creatorUserId !== null && room.creatorUserId !== undefined && client.userId === room.creatorUserId) ||
            ((room.creatorUserId === null || room.creatorUserId === undefined) && Boolean(room.creatorClientId) && client.id === room.creatorClientId);
          const isExistingMember =
            Boolean(room.members[client.id]) ||
            (client.userId !== null && Object.values(room.members).some((m) => m.userId !== null && m.userId === client.userId));
          let isAcceptedFriend = false;
          if (client.userId && room.creatorUserId) {
            const creatorRec = this.repo.findUserById(room.creatorUserId);
            const clientRec = this.repo.findUserById(client.userId);
            if (!this.repo.isBlockedBetween(creatorRec, clientRec)) {
              isAcceptedFriend = this.repo.state.friendships.some(
                (f) =>
                  f.status === 'accepted' &&
                  ((f.fromUserId === room.creatorUserId && f.toUserId === client.userId) ||
                    (f.fromUserId === client.userId && f.toUserId === room.creatorUserId))
              );
            }
          }
          let hasValidInviteCode = false;
          if (room.inviteCode && suppliedInviteCode) {
            const a = Buffer.from(suppliedInviteCode, 'utf8');
            const b = Buffer.from(room.inviteCode, 'utf8');
            if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
              hasValidInviteCode = true;
            }
          }
          if (!isCreator && !isExistingMember && !isAcceptedFriend && !hasValidInviteCode) {
            return { action: 'noop', result: { ok: false, error: 'This server is private.' } };
          }
        }
        const memberList = Object.values(room.members);
        if (memberList.length >= room.maxPlayers) {
          return { action: 'noop', result: { ok: false, error: 'Server is full.' } };
        }
        const usedSlots = new Set(memberList.map((m) => m.slot));
        let freeSlot = -1;
        for (let s = 0; s < MAX_PLAYERS; s++) {
          if (!usedSlots.has(s)) { freeSlot = s; break; }
        }
        if (freeSlot < 0) {
          return { action: 'noop', result: { ok: false, error: 'No free player slots.' } };
        }
        const sessionToken = this.signRoomToken(room.serverId, freeSlot, client.userId);
        client.roomId = room.serverId;
        client.slot = freeSlot;
        const member = this.toSharedMember(client);
        room.members[client.id] = member;
        delete room.emptySince;
        return { action: 'save', room, result: { ok: true, room, freeSlot, member, sessionToken } };
      });
      if (!this.isClientConnected(client)) {
        if (joinRes.ok) await this.leaveRoom(client);
        return;
      }
      if (!joinRes.ok) {
        this.sendJson(client.ws, { type: 'room_error', error: joinRes.error });
        return;
      }
      const { room, freeSlot, member, sessionToken } = joinRes;
      this.cancelEmptyRoomGraceTimer(room.serverId);
      client.roomJoined = true;
      client.voluntaryLeave = false;

      this.storeSessionToken(sessionToken, {
        serverId: room.serverId,
        slot: freeSlot,
        clientId: client.id,
        userId: client.userId,
        username: client.username,
        avatar: client.avatar,
        customTShirtPixels: client.customTShirtPixels,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      });

      this.sendJson(client.ws, {
        type: 'room_joined',
        serverId: room.serverId,
        placeId: room.placeId,
        isHost: false,
        authoritativeServer: room.hostClientId === 'server',
        slot: freeSlot,
        serverName: room.serverName,
        sessionToken,
        ...(room.isPrivate && room.inviteCode ? { inviteCode: room.inviteCode } : {}),
      });

      const localGameRoom = this.gameRooms.get(room.serverId);
      if (localGameRoom) {
        this.addLocalPlayer(localGameRoom, client, freeSlot);
      } else if (room.hostClientId === 'server') {
        await this.ensureListener();
        if (!this.isClientConnected(client)) {
          await this.leaveRoom(client);
          return;
        }
        this.enqueueBus({ kind: 'room_join', from: this.isolateId, roomId: room.serverId, member });
      }
      this.broadcastRooms();
      this.broadcastPresence();
      return;
    }

    if (type === 'rejoin_room') {
      await this.leaveRoom(client);
      if (!this.isClientConnected(client)) return;
      const serverId = String(msg.serverId || '');
      const tok = String(msg.sessionToken || '');
      const verified = this.verifyRoomToken(tok, serverId);
      if (!verified) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Invalid or expired reconnect token.' });
        return;
      }
      const clientUserId = client.userId ?? '';
      if (verified.userId !== clientUserId) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Reconnect token does not match current account.' });
        return;
      }
      const revokedExp = this.revokedSessionTokens.get(tok);
      const revokedBefore = clientUserId ? this.revokedUserBefore.get(clientUserId) : undefined;
      if ((revokedExp && Date.now() <= revokedExp) || (revokedBefore !== undefined && verified.iat <= revokedBefore)) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Reconnect token has been revoked.' });
        return;
      }
      const tokenRec = this.sessionTokens.get(tok);
      if (
        tokenRec &&
        (tokenRec.serverId !== serverId || Date.now() > tokenRec.expiresAt || (tokenRec.userId ?? '') !== clientUserId)
      ) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Invalid or expired reconnect token.' });
        return;
      }
      const rejoinRes = await this.mutateRoomAtomically<
        | { ok: true; room: SharedRoom; slot: number; member: SharedMember }
        | { ok: false; error: string }
      >(serverId, (room) => {
        if (!this.isClientConnected(client)) return { action: 'noop', result: { ok: false, error: 'Client disconnected.' } };
        if (!room) return { action: 'noop', result: { ok: false, error: 'Room ended while disconnected.' } };
        const memberList = Object.values(room.members);
        if (room.isPrivate) {
          const isCreator =
            (room.creatorUserId !== null && room.creatorUserId !== undefined && client.userId === room.creatorUserId) ||
            ((room.creatorUserId === null || room.creatorUserId === undefined) && Boolean(room.creatorClientId) && client.id === room.creatorClientId);
          const creatorRec = room.creatorUserId ? this.repo.findUserById(room.creatorUserId) : undefined;
          const clientRec = client.userId ? this.repo.findUserById(client.userId) : undefined;
          if (!isCreator && creatorRec && clientRec && this.repo.isBlockedBetween(creatorRec, clientRec)) {
            return { action: 'noop', result: { ok: false, error: 'Cannot rejoin private server without valid membership.' } };
          }
          const hasValidSessionToken = Boolean(
            tokenRec && tokenRec.serverId === room.serverId && (tokenRec.userId ?? '') === clientUserId
          );
          const isExistingMember = memberList.some(
            (m) => (m.userId !== null && m.userId === client.userId) || m.id === client.id
          );
          let isCrossIsolateAuthorized = false;
          if (!tokenRec && (this.pgPool || this.busAdapter) && client.userId) {
            if (isCreator) {
              isCrossIsolateAuthorized = true;
            } else if (room.creatorUserId && !this.repo.isBlockedBetween(creatorRec, clientRec)) {
              isCrossIsolateAuthorized = this.repo.state.friendships.some(
                (f) =>
                  f.status === 'accepted' &&
                  ((f.fromUserId === room.creatorUserId && f.toUserId === client.userId) ||
                    (f.fromUserId === client.userId && f.toUserId === room.creatorUserId))
              );
            }
          }
          if (!hasValidSessionToken && !isExistingMember && !isCrossIsolateAuthorized) {
            return { action: 'noop', result: { ok: false, error: 'Cannot rejoin private server without valid membership.' } };
          }
        }
        if (memberList.length >= room.maxPlayers) {
          return { action: 'noop', result: { ok: false, error: 'Server is full.' } };
        }
        const usedSlots = new Set(memberList.map((m) => m.slot));
        let slot = verified.slot >= 0 && verified.slot < MAX_PLAYERS && !usedSlots.has(verified.slot) ? verified.slot : -1;
        if (slot < 0) {
          for (let s = 0; s < MAX_PLAYERS; s++) {
            if (!usedSlots.has(s)) { slot = s; break; }
          }
        }
        if (slot < 0) {
          return { action: 'noop', result: { ok: false, error: 'Server is full.' } };
        }
        client.roomId = room.serverId;
        client.slot = slot;
        const member = this.toSharedMember(client);
        room.members[client.id] = member;
        delete room.emptySince;
        return { action: 'save', room, result: { ok: true, room, slot, member } };
      });
      if (!this.isClientConnected(client)) {
        if (rejoinRes.ok) await this.leaveRoom(client);
        return;
      }
      if (!rejoinRes.ok) {
        this.sendJson(client.ws, { type: 'room_error', error: rejoinRes.error });
        return;
      }
      const { room, slot, member } = rejoinRes;
      this.cancelEmptyRoomGraceTimer(room.serverId);
      client.roomJoined = true;
      client.voluntaryLeave = false;

      this.sendJson(client.ws, {
        type: 'room_rejoined',
        serverId: room.serverId,
        placeId: room.placeId,
        isHost: false,
        authoritativeServer: room.hostClientId === 'server',
        slot,
        serverName: room.serverName,
        sessionToken: tok,
        ...(room.isPrivate && room.inviteCode ? { inviteCode: room.inviteCode } : {}),
      });

      const localGameRoom = this.gameRooms.get(room.serverId);
      if (localGameRoom) {
        this.addLocalPlayer(localGameRoom, client, slot, true);
      } else if (room.hostClientId === 'server') {
        await this.ensureListener();
        if (!this.isClientConnected(client)) {
          await this.leaveRoom(client);
          return;
        }
        this.enqueueBus({ kind: 'room_join', from: this.isolateId, roomId: room.serverId, member, isRejoin: true });
      }
      this.broadcastRooms();
      this.broadcastPresence();
      return;
    }

    if (type === 'leave_room') {
      await this.leaveRoom(client);
      return;
    }

    if (type === 'list_rooms') {
      await this.refreshRoomsFromDb();
      this.sendJson(client.ws, { type: 'rooms_update', servers: this.getPublicServers() });
    }
  }

  private broadcastBinaryToRoom(serverId: string, buf: Buffer, excludeClientId?: string): void {
    const room = this.rooms.get(serverId);
    if (!room) return;
    let hasRemote = false;
    for (const m of Object.values(room.members)) {
      if (excludeClientId && m.id === excludeClientId) continue;
      const local = this.clients.get(m.id);
      if (local) {
        if (local.ws.readyState === WebSocket.OPEN) {
          try { local.ws.send(buf, { binary: true }); } catch { /* ignore */ }
        }
      } else {
        hasRemote = true;
      }
    }
    if (hasRemote && (this.pgPool || this.busAdapter)) {
      const enc = encodeBusBinary(buf);
      const msg: BusMessage = {
        kind: 'bin',
        from: this.isolateId,
        roomId: serverId,
        ...(excludeClientId ? { excludeClientId } : {}),
        b64: enc.b64,
        ...(enc.z ? { z: 1 } : {}),
      };
      this.enqueueBus(msg, buf[0] === 2 ? `r:${serverId}` : null);
    }
  }

  private handleBinaryFrame(sender: WsClient, raw: RawData): void {
    if (!sender.roomId) return;
    const now = Date.now();
    sender.lastPingMs = now;
    if (now - (sender.binWindowStart ?? 0) >= 1000) {
      sender.binWindowStart = now;
      sender.binCount = 0;
    }
    sender.binCount = (sender.binCount ?? 0) + 1;
    if (sender.binCount > BIN_MAX_FRAMES_PER_SEC) return;
    const room = this.rooms.get(sender.roomId);
    if (!room) return;
    let buf: Buffer;
    if (Buffer.isBuffer(raw)) {
      buf = raw;
    } else if (Array.isArray(raw)) {
      buf = Buffer.concat(raw);
    } else if (raw instanceof ArrayBuffer) {
      buf = Buffer.from(raw);
    } else if (ArrayBuffer.isView(raw as unknown)) {
      const view = raw as unknown as ArrayBufferView;
      buf = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
    } else {
      return;
    }
    if (buf.length === 0 || buf.length > 8192) return;

    // Authoritative ServerGameRoom path (no browser host!)
    if (room.hostClientId === 'server') {
      const localGameRoom = this.gameRooms.get(room.serverId);
      if (localGameRoom) {
        localGameRoom.handleClientBinary(sender.id, buf);
      } else if (this.pgPool || this.busAdapter) {
        const enc = encodeBusBinary(buf);
        this.enqueueBus({
          kind: 'bin_to_room',
          from: this.isolateId,
          roomId: room.serverId,
          senderClientId: sender.id,
          b64: enc.b64,
          ...(enc.z ? { z: 1 } : {}),
        }, null);
      }
      return;
    }

    if (room.hostClientId === sender.id) {
      // Host -> Clients
      if (buf[0] === RELAY_UNICAST_TO_CLIENT && buf.length >= 3) {
        const targetSlot = buf[1];
        const inner = buf.subarray(2);
        let found = false;
        for (const m of Object.values(room.members)) {
          if (m.slot === targetSlot) {
            this.deliverBinaryToClient(m.id, inner);
            found = true;
            break;
          }
        }
        if (!found && (this.pgPool || this.busAdapter)) {
          // Race guard: joining client may have just been written to DB by another isolate
          const innerCopy = Buffer.from(inner);
          void this.loadSingleRoomFromDb(room.serverId).then((fresh) => {
            if (!fresh) return;
            for (const m of Object.values(fresh.members)) {
              if (m.slot === targetSlot) {
                this.deliverBinaryToClient(m.id, innerCopy);
                break;
              }
            }
          });
        }
      } else {
        let hasRemote = false;
        for (const m of Object.values(room.members)) {
          if (m.id === sender.id) continue;
          const local = this.clients.get(m.id);
          if (local) {
            if (local.ws.readyState === WebSocket.OPEN) {
              try { local.ws.send(buf, { binary: true }); } catch { /* ignore */ }
            }
          } else {
            hasRemote = true;
          }
        }
        // Always publish to bus when multi-isolate bus is active and room has >1 member (or remote member)
        if (hasRemote && (this.pgPool || this.busAdapter)) {
          const enc = encodeBusBinary(buf);
          this.publishBus({
            kind: 'bin',
            from: this.isolateId,
            roomId: room.serverId,
            excludeClientId: sender.id,
            b64: enc.b64,
            ...(enc.z ? { z: 1 } : {}),
          });
        }
      }
    } else {
      // Client -> Host (prepend [RELAY_FROM_CLIENT, sender.slot])
      const wrapped = Buffer.allocUnsafe(buf.length + 2);
      wrapped[0] = RELAY_FROM_CLIENT;
      wrapped[1] = sender.slot;
      buf.copy(wrapped, 2);
      this.deliverBinaryToClient(room.hostClientId, wrapped);
    }
  }

  private cancelEmptyRoomGraceTimer(serverId: string): void {
    const existing = this.emptyRoomGraceTimers.get(serverId);
    if (existing) {
      clearTimeout(existing);
      this.emptyRoomGraceTimers.delete(serverId);
    }
  }

  private scheduleEmptyRoomDisposal(serverId: string, wasServerHost: boolean): void {
    this.cancelEmptyRoomGraceTimer(serverId);
    const timer = setTimeout(() => {
      this.emptyRoomGraceTimers.delete(serverId);
      void this.disposeRoomIfStillEmpty(serverId, wasServerHost);
    }, this.emptyRoomGraceMs);
    timer.unref?.();
    this.emptyRoomGraceTimers.set(serverId, timer);
  }

  private async disposeRoomIfStillEmpty(serverId: string, wasServerHost: boolean): Promise<void> {
    if (this.disposed) return;
    const deleted = await this.mutateRoomAtomically<boolean>(serverId, (room) => {
      if (!room) return { action: 'noop', result: false };
      if (Object.keys(room.members).length > 0) return { action: 'noop', result: false };
      return { action: 'delete', result: true };
    });
    if (!deleted) return;
    this.deleteSessionTokensForRoom(serverId);
    const localGameRoom = this.gameRooms.get(serverId);
    if (localGameRoom) {
      this.gameRooms.delete(serverId);
      await localGameRoom.dispose();
    } else if (wasServerHost) {
      this.publishBus({ kind: 'room_dispose', from: this.isolateId, roomId: serverId });
    }
    this.broadcastRooms();
    this.broadcastPresence();
  }

  private async leaveRoom(client: WsClient, opts?: { allowGracePeriod?: boolean }): Promise<void> {
    if (!client.roomId) return;
    const oldRoomId = client.roomId;
    const oldSlot = client.slot;
    client.roomId = null;
    client.slot = 0;
    client.roomJoined = false;
    const useGrace = Boolean(opts?.allowGracePeriod && this.emptyRoomGraceMs > 0 && !this.disposed);

    const leaveRes = await this.mutateRoomAtomically<{
      found: boolean;
      serverId: string;
      wasServerHost: boolean;
      wasP2pHost: boolean;
      empty: boolean;
      deferredDelete: boolean;
      remaining: SharedMember[];
      nextHost?: SharedMember;
      hostClientId: string;
    }>(oldRoomId, (room) => {
      if (!room) {
        return {
          action: 'noop',
          result: { found: false, serverId: oldRoomId, wasServerHost: false, wasP2pHost: false, empty: false, deferredDelete: false, remaining: [], hostClientId: '' },
        };
      }
      delete room.members[client.id];
      const remaining = Object.values(room.members);
      const wasServerHost = room.hostClientId === 'server';
      const wasP2pHost = room.hostClientId === client.id;
      if (remaining.length === 0) {
        if (useGrace) {
          room.emptySince = Date.now();
          return {
            action: 'save',
            room,
            result: { found: true, serverId: room.serverId, wasServerHost, wasP2pHost, empty: true, deferredDelete: true, remaining, hostClientId: room.hostClientId },
          };
        }
        return {
          action: 'delete',
          result: { found: true, serverId: room.serverId, wasServerHost, wasP2pHost, empty: true, deferredDelete: false, remaining, hostClientId: room.hostClientId },
        };
      }
      if (wasP2pHost) {
        const nextHost = remaining[0];
        room.hostClientId = nextHost.id;
        return {
          action: 'save',
          room,
          result: { found: true, serverId: room.serverId, wasServerHost, wasP2pHost, empty: false, deferredDelete: false, remaining, nextHost, hostClientId: room.hostClientId },
        };
      }
      return {
        action: 'save',
        room,
        result: { found: true, serverId: room.serverId, wasServerHost, wasP2pHost, empty: false, deferredDelete: false, remaining, hostClientId: room.hostClientId },
      };
    });
    if (!leaveRes.found) return;
    if (!useGrace) {
      this.deleteSessionTokensForClient(client.id, leaveRes.serverId);
    }

    const localGameRoom = this.gameRooms.get(leaveRes.serverId);
    if (localGameRoom) {
      localGameRoom.removePlayer(client.id);
    } else if (leaveRes.wasServerHost) {
      this.publishBus({ kind: 'room_leave', from: this.isolateId, roomId: leaveRes.serverId, clientId: client.id });
    }

    if (leaveRes.empty) {
      if (leaveRes.deferredDelete) {
        this.scheduleEmptyRoomDisposal(leaveRes.serverId, leaveRes.wasServerHost);
      } else {
        this.cancelEmptyRoomGraceTimer(leaveRes.serverId);
        this.deleteSessionTokensForRoom(leaveRes.serverId);
        if (localGameRoom) {
          this.gameRooms.delete(leaveRes.serverId);
          await localGameRoom.dispose();
        } else if (leaveRes.wasServerHost) {
          this.publishBus({ kind: 'room_dispose', from: this.isolateId, roomId: leaveRes.serverId });
        }
      }
    } else if (leaveRes.wasP2pHost && leaveRes.nextHost) {
      for (const m of leaveRes.remaining) {
        this.deliverJsonToClient(m.id, {
          type: 'host_migrated',
          serverId: leaveRes.serverId,
          newHostSlot: leaveRes.nextHost.slot,
          isHost: m.id === leaveRes.nextHost.id,
        });
      }
    } else if (!leaveRes.wasServerHost) {
      const pkt = Buffer.from([RELAY_FROM_CLIENT, oldSlot, 8]);
      this.deliverBinaryToClient(leaveRes.hostClientId, pkt);
    }
    this.broadcastRooms();
    this.broadcastPresence();
  }

  private async removeRemoteMemberFromRoom(serverId: string, clientId: string): Promise<void> {
    const leaveRes = await this.mutateRoomAtomically<{ found: boolean; empty: boolean }>(serverId, (room) => {
      if (!room || !room.members[clientId]) return { action: 'noop', result: { found: false, empty: false } };
      delete room.members[clientId];
      const remaining = Object.values(room.members);
      if (remaining.length === 0) {
        return { action: 'delete', result: { found: true, empty: true } };
      }
      return { action: 'save', room, result: { found: true, empty: false } };
    });
    if (!leaveRes.found) return;
    this.deleteSessionTokensForClient(clientId, serverId);
    if (leaveRes.empty) {
      this.cancelEmptyRoomGraceTimer(serverId);
      this.deleteSessionTokensForRoom(serverId);
      const localGameRoom = this.gameRooms.get(serverId);
      if (localGameRoom) {
        this.gameRooms.delete(serverId);
        await localGameRoom.dispose();
      }
    }
    if (this.pgPool || this.busAdapter) {
      this.publishBus({ kind: 'client_left_room', from: this.isolateId, roomId: serverId, clientId });
    }
    this.broadcastRooms();
    this.broadcastPresence();
  }

  public async getPublicServersAsync(): Promise<LiveWsServerInfo[]> {
    await this.refreshRoomsFromDb();
    return this.getPublicServers();
  }

  public getPublicServers(): LiveWsServerInfo[] {
    const list: LiveWsServerInfo[] = [];
    for (const r of this.rooms.values()) {
      if (r.isPrivate) continue;
      if (Object.keys(r.members).length === 0) continue;
      const host =
        (r.hostClientId && r.hostClientId !== 'server' ? r.members[r.hostClientId] : undefined) ??
        (r.creatorClientId ? r.members[r.creatorClientId] : undefined) ??
        (r.creatorUserId ? Object.values(r.members).find((m) => m.userId === r.creatorUserId) : undefined);
      const creatorFromRepo = !host && r.creatorUserId ? this.repo.findUserById(r.creatorUserId)?.username : undefined;
      const hostName = host?.username || r.creatorUsername || creatorFromRepo || Object.values(r.members)[0]?.username || 'Host';
      list.push({
        serverId: r.serverId,
        placeId: r.placeId,
        serverName: r.serverName,
        hostName,
        maxPlayers: r.maxPlayers,
        isPrivate: r.isPrivate,
        players: Object.values(r.members).map((m) => ({
          name: m.username,
          avatar: m.avatar,
          customTShirtPixels: m.customTShirtPixels,
          isBot: false,
        })),
        state: 'In Game',
      });
    }
    return list;
  }

  private storeSessionToken(
    token: string,
    entry: { serverId: string; slot: number; clientId: string; userId: string | null; username: string; avatar: AvatarConfig; customTShirtPixels: number[] | null; expiresAt: number }
  ): void {
    const now = Date.now();
    if (this.sessionTokens.size >= MAX_SESSION_TOKENS) {
      for (const [k, v] of this.sessionTokens.entries()) {
        if (now > v.expiresAt) this.sessionTokens.delete(k);
      }
      while (this.sessionTokens.size >= MAX_SESSION_TOKENS) {
        const oldest = this.sessionTokens.keys().next().value;
        if (oldest === undefined) break;
        this.sessionTokens.delete(oldest);
      }
    }
    this.sessionTokens.delete(token);
    this.sessionTokens.set(token, entry);
  }

  private markTokenRevoked(tok: string, expiresAt: number): void {
    if (this.revokedSessionTokens.size >= MAX_SESSION_TOKENS) {
      const now = Date.now();
      for (const [k, exp] of this.revokedSessionTokens.entries()) {
        if (now > exp) this.revokedSessionTokens.delete(k);
      }
      while (this.revokedSessionTokens.size >= MAX_SESSION_TOKENS) {
        const oldest = this.revokedSessionTokens.keys().next().value;
        if (oldest === undefined) break;
        this.revokedSessionTokens.delete(oldest);
      }
    }
    this.revokedSessionTokens.set(tok, expiresAt);
  }

  private deleteSessionTokensForRoom(serverId: string): void {
    for (const [tok, rec] of this.sessionTokens.entries()) {
      if (rec.serverId === serverId) {
        this.sessionTokens.delete(tok);
        this.markTokenRevoked(tok, rec.expiresAt);
      }
    }
  }

  private deleteSessionTokensForClient(clientId: string, serverId?: string): void {
    for (const [tok, rec] of this.sessionTokens.entries()) {
      if (rec.clientId === clientId && (!serverId || rec.serverId === serverId)) {
        this.sessionTokens.delete(tok);
        this.markTokenRevoked(tok, rec.expiresAt);
      }
    }
  }

  private deleteSessionTokensForUser(userId: string, serverId?: string): Array<{ tok: string; expiresAt: number }> {
    const revoked: Array<{ tok: string; expiresAt: number }> = [];
    for (const [tok, rec] of this.sessionTokens.entries()) {
      if (rec.userId === userId && (!serverId || rec.serverId === serverId)) {
        this.sessionTokens.delete(tok);
        this.markTokenRevoked(tok, rec.expiresAt);
        revoked.push({ tok, expiresAt: rec.expiresAt });
      }
    }
    return revoked;
  }

  private mergeSessionSummaries(a: PlayerRoomSessionSummary, b: PlayerRoomSessionSummary): PlayerRoomSessionSummary {
    return {
      placeId: a.placeId,
      kos: a.kos + b.kos,
      wins: a.wins + b.wins,
      rounds: a.rounds + b.rounds,
      sentChat: a.sentChat || b.sentChat,
      obbyBestSec:
        a.obbyBestSec === null
          ? b.obbyBestSec
          : b.obbyBestSec === null
            ? a.obbyBestSec
            : Math.min(a.obbyBestSec, b.obbyBestSec),
    };
  }

  private mergeEndedSessionLocal(userId: string, summary: PlayerRoomSessionSummary): void {
    const now = Date.now();
    const key = `${userId}:${summary.placeId}`;
    const existing = this.recentEndedSessions.get(key);
    if (existing && now - existing.endedAt <= 60_000) {
      const merged = this.mergeSessionSummaries(existing, summary);
      this.recentEndedSessions.set(key, { ...merged, endedAt: now });
      return;
    }
    if (this.recentEndedSessions.size >= 512) {
      for (const [k, v] of this.recentEndedSessions.entries()) {
        if (now - v.endedAt > 60_000) this.recentEndedSessions.delete(k);
      }
      while (this.recentEndedSessions.size >= 512) {
        const oldest = this.recentEndedSessions.keys().next().value;
        if (oldest === undefined) break;
        this.recentEndedSessions.delete(oldest);
      }
    }
    this.recentEndedSessions.set(key, { ...summary, endedAt: now });
  }

  private async persistEndedSessionToPg(userId: string, summary: PlayerRoomSessionSummary): Promise<boolean> {
    if (!(await this.ensurePgSchema())) return false;
    const key = `${userId}:${summary.placeId}`;
    try {
      await this.pgPool!.query(
        `INSERT INTO roadblocks_verified_sessions (session_key, user_id, place_id, summary, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, NOW())
         ON CONFLICT (session_key) DO UPDATE SET
           summary = CASE
             WHEN roadblocks_verified_sessions.updated_at > NOW() - INTERVAL '60 seconds' THEN
               jsonb_build_object(
                 'placeId', EXCLUDED.summary->>'placeId',
                 'kos', COALESCE((roadblocks_verified_sessions.summary->>'kos')::int, 0) + COALESCE((EXCLUDED.summary->>'kos')::int, 0),
                 'wins', COALESCE((roadblocks_verified_sessions.summary->>'wins')::int, 0) + COALESCE((EXCLUDED.summary->>'wins')::int, 0),
                 'rounds', COALESCE((roadblocks_verified_sessions.summary->>'rounds')::int, 0) + COALESCE((EXCLUDED.summary->>'rounds')::int, 0),
                 'sentChat', COALESCE((roadblocks_verified_sessions.summary->>'sentChat')::boolean, false) OR COALESCE((EXCLUDED.summary->>'sentChat')::boolean, false),
                 'obbyBestSec', CASE
                   WHEN roadblocks_verified_sessions.summary->>'obbyBestSec' IS NULL THEN EXCLUDED.summary->'obbyBestSec'
                   WHEN EXCLUDED.summary->>'obbyBestSec' IS NULL THEN roadblocks_verified_sessions.summary->'obbyBestSec'
                   ELSE to_jsonb(LEAST((roadblocks_verified_sessions.summary->>'obbyBestSec')::double precision, (EXCLUDED.summary->>'obbyBestSec')::double precision))
                 END
               )
             ELSE EXCLUDED.summary
           END,
           updated_at = NOW()`,
        [key, userId, summary.placeId, JSON.stringify(summary)]
      );
      const localRec = this.recentEndedSessions.get(key);
      if (localRec) localRec.persistedToPg = true;
      return true;
    } catch (err) {
      console.warn('[WsRoomHub] persistEndedSessionToPg failed:', (err as Error).message);
      return false;
    }
  }

  private recordEndedSession(userId: string, summary: PlayerRoomSessionSummary): void {
    this.mergeEndedSessionLocal(userId, summary);
    const key = `${userId}:${summary.placeId}`;
    if (this.pgPool) {
      const prev = this.pendingPgSessionWrites.get(key) ?? Promise.resolve(true);
      const writePromise = prev
        .catch(() => false)
        .then(() => this.persistEndedSessionToPg(userId, summary))
        .then((persisted) => {
          this.publishBus({ kind: 'verified_session', from: this.isolateId, userId, summary });
          return persisted;
        })
        .finally(() => {
          if (this.pendingPgSessionWrites.get(key) === writePromise) {
            this.pendingPgSessionWrites.delete(key);
          }
        });
      this.pendingPgSessionWrites.set(key, writePromise);
    } else if (this.busAdapter) {
      this.publishBus({ kind: 'verified_session', from: this.isolateId, userId, summary });
    }
  }

  private consumeActiveRoomSessionLocal(userId: string, placeId: string): PlayerRoomSessionSummary | null {
    for (const gr of this.gameRooms.values()) {
      if (gr.placeId !== placeId) continue;
      const active = gr.consumePlayerSessionSummary(userId);
      if (active) return active;
    }
    return null;
  }

  private consumeEndedSessionLocal(userId: string, placeId: string): PlayerRoomSessionSummary | null {
    const now = Date.now();
    const key = `${userId}:${placeId}`;
    const recentRaw = this.recentEndedSessions.get(key);
    if (recentRaw) this.recentEndedSessions.delete(key);
    if (!recentRaw || now - recentRaw.endedAt > 60_000) return null;
    return {
      placeId: recentRaw.placeId,
      kos: recentRaw.kos,
      wins: recentRaw.wins,
      rounds: recentRaw.rounds,
      sentChat: recentRaw.sentChat,
      obbyBestSec: recentRaw.obbyBestSec,
    };
  }

  private async consumeActiveRoomSessionRemote(userId: string, placeId: string): Promise<PlayerRoomSessionSummary | null> {
    if (this.disposed || (!this.busAdapter && !this.pgPool)) return null;
    await this.ensureListener();
    if (this.disposed) return null;
    const reqId = `${this.isolateId}-${crypto.randomBytes(6).toString('hex')}`;
    return new Promise<PlayerRoomSessionSummary | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingActiveSessionReqs.delete(reqId);
        resolve(null);
      }, ACTIVE_SESSION_QUERY_TIMEOUT_MS);
      timer.unref?.();
      this.pendingActiveSessionReqs.set(reqId, { resolve, timer });
      this.publishBus({ kind: 'consume_active_session_req', from: this.isolateId, reqId, userId, placeId });
    });
  }

  public async consumeVerifiedSessionAsync(userId: string, placeId: string): Promise<PlayerRoomSessionSummary | null> {
    if (!userId || !placeId) return null;
    const key = `${userId}:${placeId}`;
    const pendingWrite = this.pendingPgSessionWrites.get(key);
    if (pendingWrite) {
      await pendingWrite.catch(() => false);
    }
    let active = this.consumeActiveRoomSessionLocal(userId, placeId);
    const localRecBefore = this.recentEndedSessions.get(key);
    const wasPersistedToPg = Boolean(localRecBefore?.persistedToPg);
    const localEnded = this.consumeEndedSessionLocal(userId, placeId);
    let pgEnded: PlayerRoomSessionSummary | null = null;
    let pgQueriedOk = false;
    if (this.pgPool && (await this.ensurePgSchema())) {
      try {
        const res = await this.pgPool.query(
          `DELETE FROM roadblocks_verified_sessions
           WHERE session_key = $1 AND updated_at > NOW() - INTERVAL '60 seconds'
           RETURNING summary`,
          [key]
        );
        pgQueriedOk = true;
        if (res.rows[0]?.summary) {
          pgEnded = res.rows[0].summary as PlayerRoomSessionSummary;
        }
      } catch (err) {
        console.warn('[WsRoomHub] consumeVerifiedSessionAsync PG query failed:', (err as Error).message);
      }
    }
    // Postgres is authoritative once persisted; never fall back to localEnded after a successful PG write + query
    // (otherwise an already-consumed PG session could be double-claimed locally).
    const ended = pgEnded ?? (pgQueriedOk && wasPersistedToPg ? null : localEnded);
    if (!active && (this.busAdapter || this.pgPool)) {
      let inRemoteRoom = false;
      for (const r of this.rooms.values()) {
        if (r.placeId !== placeId) continue;
        if (Object.values(r.members).some((m) => m.userId === userId)) {
          inRemoteRoom = true;
          break;
        }
      }
      if (inRemoteRoom || !ended) {
        active = await this.consumeActiveRoomSessionRemote(userId, placeId);
      }
    }
    const result = active && ended ? this.mergeSessionSummaries(active, ended) : (active ?? ended);
    if (result && (this.busAdapter || this.pgPool)) {
      this.publishBus({ kind: 'verified_session_consumed', from: this.isolateId, userId, placeId });
    }
    return result;
  }

  public async restoreVerifiedSessionAsync(userId: string, summary: PlayerRoomSessionSummary): Promise<void> {
    if (!userId || !summary?.placeId) return;
    this.mergeEndedSessionLocal(userId, summary);
    if (this.pgPool) {
      await this.persistEndedSessionToPg(userId, summary);
    }
    if (this.busAdapter || this.pgPool) {
      this.publishBus({ kind: 'verified_session', from: this.isolateId, userId, summary });
    }
  }

  public consumeVerifiedSession(userId: string, placeId: string): PlayerRoomSessionSummary | null {
    if (!userId || !placeId) return null;
    const now = Date.now();
    const key = `${userId}:${placeId}`;
    const recentRaw = this.recentEndedSessions.get(key);
    const recent = recentRaw && now - recentRaw.endedAt <= 60_000 ? recentRaw : null;
    if (recentRaw) this.recentEndedSessions.delete(key);

    for (const gr of this.gameRooms.values()) {
      if (gr.placeId !== placeId) continue;
      const active = gr.consumePlayerSessionSummary(userId);
      if (active) {
        if (recent) {
          active.kos += recent.kos;
          active.wins += recent.wins;
          active.rounds += recent.rounds;
          active.sentChat = active.sentChat || recent.sentChat;
          if (recent.obbyBestSec !== null) {
            active.obbyBestSec = active.obbyBestSec === null
              ? recent.obbyBestSec
              : Math.min(active.obbyBestSec, recent.obbyBestSec);
          }
        }
        return active;
      }
    }

    if (recent) {
      return {
        placeId: recent.placeId,
        kos: recent.kos,
        wins: recent.wins,
        rounds: recent.rounds,
        sentChat: recent.sentChat,
        obbyBestSec: recent.obbyBestSec,
      };
    }
    return null;
  }

  public getUserPresence(userId: string): { status: 'offline' | 'online' | 'playing'; placeId?: string; placeTitle?: string; roomId?: string } {
    for (const r of this.rooms.values()) {
      for (const m of Object.values(r.members)) {
        if (m.userId === userId) {
          return r.isPrivate
            ? { status: 'playing', placeId: r.placeId, placeTitle: r.placeTitle }
            : { status: 'playing', placeId: r.placeId, placeTitle: r.placeTitle, roomId: r.serverId };
        }
      }
    }
    for (const c of this.clients.values()) {
      if (c.userId === userId) return { status: 'online' };
    }
    return { status: 'offline' };
  }

  public notifyUser(userId: string, payload: unknown): void {
    for (const c of this.clients.values()) {
      if (c.userId === userId) {
        this.sendJson(c.ws, { type: 'notification', data: payload });
      }
    }
    if (this.pgPool || this.busAdapter) {
      this.publishBus({ kind: 'json', from: this.isolateId, toUserId: userId, data: { type: 'notification', data: payload } });
    }
  }

  /** Admin portal: every room on this isolate, private ones included. */
  public closeRoomsForPlace(placeId: string, reason = 'This Place was deleted.'): void {
    const affectedRoomIds = new Set<string>();
    for (const [sid, rm] of Array.from(this.rooms.entries())) {
      if (rm.placeId === placeId) affectedRoomIds.add(sid);
    }
    for (const [sid, gr] of Array.from(this.gameRooms.entries())) {
      if (gr.placeId === placeId) affectedRoomIds.add(sid);
    }
    for (const sid of affectedRoomIds) {
      const rm = this.rooms.get(sid);
      if (rm) {
        const timer = this.emptyRoomGraceTimers.get(sid);
        if (timer) {
          clearTimeout(timer);
          this.emptyRoomGraceTimers.delete(sid);
        }
        for (const mem of Object.values(rm.members || {})) {
          const client = this.clients.get(mem.id);
          if (client) {
            client.kicked = true;
            client.roomId = null;
            client.slot = -1;
            try { client.ws.close(4003, reason); } catch { /* ignore */ }
          }
        }
        this.rooms.delete(sid);
      }
      const gr = this.gameRooms.get(sid);
      if (gr) {
        try { gr.dispose(); } catch { /* ignore */ }
        this.gameRooms.delete(sid);
      }
      void this.deleteRoomFromDb(sid);
      this.publishBus({ kind: 'room_dispose', from: this.isolateId, roomId: sid });
    }
    if (affectedRoomIds.size > 0) {
      this.broadcastRooms();
      this.broadcastPresence();
    }
  }

  public adminListRooms(): Array<{ serverId: string; placeId: string; placeTitle: string; serverName: string; isPrivate: boolean; maxPlayers: number; createdAt: number; members: Array<{ userId: string | null; username: string }> }> {
    return [...this.rooms.values()].map((r) => ({
      serverId: r.serverId,
      placeId: r.placeId,
      placeTitle: r.placeTitle,
      serverName: r.serverName,
      isPrivate: r.isPrivate,
      maxPlayers: r.maxPlayers,
      createdAt: r.createdAt,
      members: Object.values(r.members).map((m) => ({ userId: m.userId, username: m.username })),
    }));
  }

  private disconnectUserLocal(
    userId: string,
    reason: string,
    revokedAt: number,
    revokedTokens?: Array<{ tok: string; expiresAt: number }>
  ): { closed: number; revoked: Array<{ tok: string; expiresAt: number }> } {
    const prevRevokedAt = this.revokedUserBefore.get(userId) ?? 0;
    this.revokedUserBefore.set(userId, Math.max(prevRevokedAt, revokedAt));
    const revoked = this.deleteSessionTokensForUser(userId);
    if (revokedTokens) {
      for (const rt of revokedTokens) {
        this.sessionTokens.delete(rt.tok);
        this.markTokenRevoked(rt.tok, rt.expiresAt);
      }
    }
    let closed = 0;
    for (const c of this.clients.values()) {
      if (c.userId === userId) {
        c.kicked = true;
        this.sendJson(c.ws, { type: 'notification', data: { kind: 'system', text: reason } });
        c.ws.close(4003, reason.slice(0, 100));
        closed++;
      }
    }
    return { closed, revoked };
  }

  /** Admin portal: closes every socket of a user across all isolates (the close handler removes them from rooms). */
  public disconnectUser(userId: string, reason: string): number {
    const revokedAt = Date.now();
    const { closed, revoked } = this.disconnectUserLocal(userId, reason, revokedAt);
    if (this.pgPool || this.busAdapter) {
      this.publishBus({
        kind: 'disconnect_user',
        from: this.isolateId,
        userId,
        reason,
        revokedAt,
        ...(revoked.length > 0 ? { revokedTokens: revoked } : {}),
      });
    }
    return closed;
  }

  public notifyGamepassGrant(userId: string, passId: string): void {
    this.publishBus({ kind: 'gamepass_grant', from: this.isolateId, userId, passId });
  }

  private flushBroadcastRoomsLocal(): void {
    if (this.disposed || this.clients.size === 0) return;
    const payload = JSON.stringify({ type: 'rooms_update', servers: this.getPublicServers() });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        try { c.ws.send(payload); } catch { /* ignore */ }
      }
    }
  }

  private broadcastRoomsLocal(): void {
    if (this.disposed || this.roomsBroadcastTimer) return;
    this.roomsBroadcastTimer = setTimeout(() => {
      this.roomsBroadcastTimer = null;
      this.flushBroadcastRoomsLocal();
    }, BROADCAST_COALESCE_MS);
    this.roomsBroadcastTimer.unref?.();
  }

  private broadcastRooms(): void {
    this.broadcastRoomsLocal();
    this.enqueueBus({ kind: 'rooms_sync', from: this.isolateId }, 'rooms_sync');
  }

  private flushBroadcastPresence(): void {
    if (this.disposed || this.clients.size === 0) return;
    const onlineIds = new Set<string>();
    for (const c of this.clients.values()) {
      if (c.userId) onlineIds.add(c.userId);
    }
    for (const r of this.rooms.values()) {
      for (const m of Object.values(r.members)) {
        if (m.userId) onlineIds.add(m.userId);
      }
    }
    const sortedIds = Array.from(onlineIds).sort();
    const key = sortedIds.join(',');
    if (key === this.lastBroadcastPresenceKey) return;
    this.lastBroadcastPresenceKey = key;
    const payload = JSON.stringify({ type: 'presence_list', onlineUsers: sortedIds });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        try { c.ws.send(payload); } catch { /* ignore */ }
      }
    }
  }

  private broadcastPresence(): void {
    if (this.disposed || this.presenceBroadcastTimer) return;
    this.presenceBroadcastTimer = setTimeout(() => {
      this.presenceBroadcastTimer = null;
      this.flushBroadcastPresence();
    }, BROADCAST_COALESCE_MS);
    this.presenceBroadcastTimer.unref?.();
  }
}
