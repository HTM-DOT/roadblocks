// Server-Centered Binary WebSocket Room Manager & Online Presence Hub (/ws).
// Supports both single-process in-memory mode and multi-isolate cloud mode
// (PostgreSQL shared room table + LISTEN/NOTIFY binary & control frame bus).

import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import crypto from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { Pool, Client as PgClient } from 'pg';
import { pgSslOption, type RoadblocksRepository } from './db';
import type { DataStoreBackend, LiveWsServerInfo, WorldStateDelta } from './types';
import { defaultAvatar, sanitizeAvatar, type AvatarConfig } from '../src/engine/avatar';
import { PLACE_BY_ID, type PlaceId } from '../src/platform/places';
import { ServerGameRoom } from './gameRoom';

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
}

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
  authoritativeIsolateId?: string;
  maxPlayers: number;
  isPrivate: boolean;
  members: Record<string, SharedMember>;
  createdAt: number;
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
}

type BusMessage =
  | { kind: 'rooms_sync'; from: string; seq?: number }
  | { kind: 'world_delta'; from: string; seq?: number; placeId: string; originRoomId: string; delta: WorldStateDelta }
  | { kind: 'world_reset'; from: string; seq?: number; placeId: string; newVersion: number }
  | { kind: 'bin'; from: string; seq?: number; toClientId?: string; roomId?: string; excludeClientId?: string; b64: string; z?: 1 }
  | { kind: 'bin_to_room'; from: string; seq?: number; roomId: string; senderClientId: string; b64: string; z?: 1 }
  | { kind: 'room_join'; from: string; seq?: number; roomId: string; member: SharedMember }
  | { kind: 'room_leave'; from: string; seq?: number; roomId: string; clientId: string }
  | { kind: 'room_dispose'; from: string; seq?: number; roomId: string }
  | { kind: 'json'; from: string; seq?: number; toClientId?: string; toUserId?: string; data: unknown }
  | { kind: 'gamepass_grant'; from: string; seq?: number; userId: string; passId: string };

export const RELAY_FROM_CLIENT = 0xfe;
export const RELAY_UNICAST_TO_CLIENT = 0xfd;

const BUS_CHANNEL = 'roadblocks_bus';
const ROOM_TTL_MS = 45 * 1000; // Auto-expire ghost rooms if host stops heartbeating for 45s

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
  return z === 1 ? inflateRawSync(raw) : raw;
}

export class WsRoomHub {
  private wss: WebSocketServer | null = null;
  private repo: RoadblocksRepository;
  private clients = new Map<string, WsClient>();
  private rooms = new Map<string, SharedRoom>();
  private gameRooms = new Map<string, ServerGameRoom>();
  private sessionTokens = new Map<string, { serverId: string; slot: number; clientId: string; userId: string | null; username: string; avatar: AvatarConfig; customTShirtPixels: number[] | null; expiresAt: number }>();
  private isolateId = 'iso-' + crypto.randomBytes(4).toString('hex');

  private pgPool: Pool | null = null;
  private pgReady = false;
  private pgInitPromise: Promise<void> | null = null;
  private listenerClient: PgClient | null = null;
  private listenerClosingTimer: ReturnType<typeof setTimeout> | null = null;
  private listenerConnecting = false;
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
  private disposed = false;

  constructor(httpServer: HttpServer | null, repo: RoadblocksRepository, opts?: WsRoomHubOptions) {
    this.repo = repo;
    this.busAdapter = opts?.busAdapter ?? null;
    this.sharedRoomsMap = opts?.sharedRoomsMap ?? null;
    this.datastore = opts?.datastore;
    if (httpServer) {
      this.wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 64 * 1024, perMessageDeflate: false });
      this.wss.on('connection', (ws) => this.handleConnection(ws));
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
      // Expire old reconnect session tokens
      for (const [tok, rec] of this.sessionTokens.entries()) {
        if (now > rec.expiresAt) this.sessionTokens.delete(tok);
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
    this.busQueue.length = 0;
    for (const gr of this.gameRooms.values()) {
      gr.dispose();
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
          // Dropped world_delta only matters when isolates sync over pg_notify (multi-isolate mode).
          if (payload.length > 7900) {
            const now = Date.now();
            if (now - this.lastTooBigWarnMs > 5000) {
              this.lastTooBigWarnMs = now;
              console.warn(`[WsRoomHub] Dropped oversized pg_notify payload (${payload.length} bytes)`);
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
    if (this.listenerClient || this.listenerConnecting) return;
    this.listenerConnecting = true;
    try {
      const listenUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '').trim();
      if (!listenUrl) return;
      const client = new PgClient({
        connectionString: listenUrl,
        ssl: pgSslOption(listenUrl),
      });
      client.on('error', () => {
        if (this.listenerClient === client) this.listenerClient = null;
        if (this.clients.size > 0 && !this.disposed) {
          setTimeout(() => void this.ensureListener(), 1000).unref?.();
        }
      });
      client.on('end', () => {
        if (this.listenerClient === client) this.listenerClient = null;
        if (this.clients.size > 0 && !this.disposed) {
          setTimeout(() => void this.ensureListener(), 1000).unref?.();
        }
      });
      client.on('notification', (n) => {
        if (n.channel !== BUS_CHANNEL || !n.payload) return;
        this.handleBusPayload(n.payload);
      });
      await client.connect();
      await client.query(`LISTEN ${BUS_CHANNEL}`);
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
      sendBinaryToClient: (cid, data) => this.deliverBinaryToClient(cid, Buffer.from(data)),
      broadcastBinaryToRoom: (data, excludeClientId) => this.broadcastBinaryToRoom(serverId, Buffer.from(data), excludeClientId),
    }, true, {
      datastore: this.datastore,
      onWorldDelta: (pid, originRoomId, delta) => {
        this.deliverWorldDeltaLocal(pid, originRoomId, delta);
        this.publishBus({ kind: 'world_delta', from: this.isolateId, placeId: pid, originRoomId, delta });
      },
      onNotifyUser: (userId, payload) => this.notifyUser(userId, payload),
    });
    this.gameRooms.set(serverId, gameRoom);
    void gameRoom.initPersistence().catch((e) => console.error('[world] initPersistence failed', placeId, e));
    // Without a listener this isolate would never receive world deltas or resets from its sibling rooms.
    void this.ensureListener();
    return gameRoom;
  }

  // Async so the player's saved data loads before spawn (hat scripts read it on spawn).
  private addLocalPlayer(gameRoom: ServerGameRoom, client: WsClient, slot: number): void {
    gameRoom.addPlayerAsync(client.id, slot, client.userId, client.username, client.avatar, client.customTShirtPixels)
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

  private handleBusPayload(raw: string): void {
    let msg: BusMessage;
    try {
      msg = JSON.parse(raw) as BusMessage;
    } catch {
      return;
    }
    if (msg.from === this.isolateId) return;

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
          target.ws.send(buf, { binary: true });
        }
      } else if (msg.roomId) {
        for (const c of this.clients.values()) {
          if (c.roomId === msg.roomId && c.id !== msg.excludeClientId && c.ws.readyState === WebSocket.OPEN) {
            c.ws.send(buf, { binary: true });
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
      const r = this.rooms.get(msg.roomId);
      if (r) r.members[msg.member.id] = msg.member;
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        const m = msg.member;
        gr.addPlayer(m.id, m.slot, m.userId, m.username, m.avatar, m.customTShirtPixels);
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
      const gr = this.gameRooms.get(msg.roomId);
      if (gr) {
        gr.dispose();
        this.gameRooms.delete(msg.roomId);
      }
      this.rooms.delete(msg.roomId);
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

  public async refreshRoomsFromDb(): Promise<void> {
    if (this.sharedRoomsMap) {
      const next = new Map<string, SharedRoom>();
      for (const [sid, r] of this.sharedRoomsMap.entries()) {
        if (r && r.members && Object.keys(r.members).length > 0) {
          next.set(sid, structuredClone(r));
        }
      }
      this.rooms = next;
      return;
    }
    if (!(await this.ensurePgSchema())) return;
    try {
      const cutoff = new Date(Date.now() - ROOM_TTL_MS).toISOString();
      await this.pgPool!.query(`DELETE FROM roadblocks_live_rooms WHERE updated_at < $1`, [cutoff]);
      const res = await this.pgPool!.query(`SELECT payload FROM roadblocks_live_rooms`);
      const next = new Map<string, SharedRoom>();
      for (const row of res.rows) {
        const r = row.payload as SharedRoom;
        if (r && r.serverId && r.members && Object.keys(r.members).length > 0) {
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

  public handleConnection(ws: WebSocket): void {
    // Disable Nagle's algorithm immediately for minimal input/snapshot latency
    (ws as unknown as { _socket?: { setNoDelay?: (v: boolean) => void } })._socket?.setNoDelay?.(true);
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
        void this.handleControlMessage(client, data.toString());
      }
    });

    ws.on('close', () => {
      void this.leaveRoom(client);
      this.clients.delete(cid);
      this.broadcastPresence();
      this.scheduleCloseListenerIfIdle();
    });

    ws.on('error', () => {
      void this.leaveRoom(client);
      this.clients.delete(cid);
      this.scheduleCloseListenerIfIdle();
    });
  }

  private sendJson(ws: WebSocket, obj: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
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

  private deliverBinaryToClient(clientId: string, buf: Buffer): void {
    const local = this.clients.get(clientId);
    if (local) {
      if (local.ws.readyState === WebSocket.OPEN) {
        local.ws.send(buf, { binary: true });
      }
    } else if (this.pgPool || this.busAdapter) {
      const enc = encodeBusBinary(buf);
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
    return process.env.SESSION_SECRET || process.env.OFFICIAL_ADMIN_PASSWORD || 'roadblocks-room-hmac-v1';
  }

  private signRoomToken(serverId: string, slot: number, userId: string | null): string {
    const exp = Date.now() + 24 * 60 * 60 * 1000;
    const payload = Buffer.from(JSON.stringify({ s: serverId, l: slot, u: userId || '', e: exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', this.getTokenSecret()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifyRoomToken(token: string, expectedServerId: string): { slot: number; userId: string } | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', this.getTokenSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { s: string; l: number; u: string; e: number };
      if (data.s !== expectedServerId || Date.now() > data.e) return null;
      return { slot: data.l, userId: data.u };
    } catch {
      return null;
    }
  }

  private async handleControlMessage(client: WsClient, raw: string): Promise<void> {
    const now = Date.now();
    if (!client.ctrlWindowStart || now - client.ctrlWindowStart >= 1000) {
      client.ctrlWindowStart = now;
      client.ctrlCount = 0;
    }
    if (++(client.ctrlCount!) > 30) return;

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
          client.username = msg.username.trim().slice(0, 18);
        }
        if (msg.avatar && typeof msg.avatar === 'object') {
          client.avatar = sanitizeAvatar(msg.avatar as AvatarConfig);
        }
      }
      await this.refreshRoomsFromDb();
      this.broadcastPresence();
      this.sendJson(client.ws, { type: 'auth_ok', userId: client.userId });
      this.sendJson(client.ws, { type: 'rooms_update', servers: this.getPublicServers() });
      return;
    }

    if (type === 'avatar_update') {
      if (msg.avatar && typeof msg.avatar === 'object') {
        client.avatar = sanitizeAvatar(msg.avatar as AvatarConfig);
      }
      if (Array.isArray(msg.customTShirtPixels) && msg.customTShirtPixels.length === 256) {
        client.customTShirtPixels = msg.customTShirtPixels.map((v) => Math.max(0, Math.min(24, Math.floor(Number(v) || 0))));
      } else if (msg.customTShirtPixels === null) {
        client.customTShirtPixels = null;
      }
      if (client.roomId) {
        const room = await this.loadSingleRoomFromDb(client.roomId);
        if (room && room.members[client.id]) {
          room.members[client.id] = this.toSharedMember(client);
          await this.saveRoomToDb(room);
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
      const placeId = String(msg.placeId || 'crossroads').slice(0, 48);
      if (!PLACE_BY_ID[placeId as PlaceId] && !this.repo.state.places[placeId]) {
        await this.repo.reloadFromBackend();
      }
      const placeTitle = String(msg.placeTitle || placeId).slice(0, 48);
      const serverName = String(msg.serverName || `${client.username}'s ${placeTitle}`).slice(0, 48);
      const maxPlayers = Math.min(8, Math.max(2, Number(msg.maxPlayers) || 8));
      const isPrivate = Boolean(msg.isPrivate);
      const serverId = 'wsrv-' + crypto.randomBytes(4).toString('hex');
      const sessionToken = this.signRoomToken(serverId, 0, client.userId);

      client.roomId = serverId;
      client.slot = 0;

      const room: SharedRoom = {
        serverId,
        placeId,
        placeTitle,
        serverName,
        hostClientId: 'server',
        authoritativeIsolateId: this.isolateId,
        maxPlayers,
        isPrivate,
        members: { [client.id]: this.toSharedMember(client) },
        createdAt: Date.now(),
      };
      this.rooms.set(serverId, room);
      await this.saveRoomToDb(room);

      // Spawn authoritative ServerGameRoom on this isolate (runs physics + server-only scripts!)
      const gameRoom = this.createGameRoom(serverId, placeId);
      this.sessionTokens.set(sessionToken, {
        serverId,
        slot: 0,
        clientId: client.id,
        userId: client.userId,
        username: client.username,
        avatar: client.avatar,
        customTShirtPixels: client.customTShirtPixels,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      });

      this.sendJson(client.ws, {
        type: 'room_joined',
        serverId,
        placeId,
        isHost: false,
        authoritativeServer: true,
        slot: 0,
        serverName,
        sessionToken,
      });
      this.addLocalPlayer(gameRoom, client, 0);
      this.broadcastRooms();
      this.broadcastPresence();
      return;
    }

    if (type === 'join_room') {
      await this.leaveRoom(client);
      const serverId = String(msg.serverId || '');
      const room = await this.loadSingleRoomFromDb(serverId);
      if (!room) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Server is no longer active.' });
        return;
      }
      const memberList = Object.values(room.members);
      if (memberList.length >= room.maxPlayers) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Server is full.' });
        return;
      }
      const usedSlots = new Set(memberList.map((m) => m.slot));
      let freeSlot = -1;
      for (let s = 0; s < 8; s++) {
        if (!usedSlots.has(s)) { freeSlot = s; break; }
      }
      if (freeSlot < 0) {
        this.sendJson(client.ws, { type: 'room_error', error: 'No free player slots.' });
        return;
      }
      const sessionToken = this.signRoomToken(room.serverId, freeSlot, client.userId);
      client.roomId = room.serverId;
      client.slot = freeSlot;
      const member = this.toSharedMember(client);
      room.members[client.id] = member;
      this.rooms.set(room.serverId, room);
      await this.saveRoomToDb(room);

      this.sessionTokens.set(sessionToken, {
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
      });

      const localGameRoom = this.gameRooms.get(room.serverId);
      if (localGameRoom) {
        this.addLocalPlayer(localGameRoom, client, freeSlot);
      } else if (room.hostClientId === 'server') {
        await this.ensureListener();
        this.enqueueBus({ kind: 'room_join', from: this.isolateId, roomId: room.serverId, member });
      }
      this.broadcastRooms();
      this.broadcastPresence();
      return;
    }

    if (type === 'rejoin_room') {
      await this.leaveRoom(client);
      const serverId = String(msg.serverId || '');
      const tok = String(msg.sessionToken || '');
      const verified = this.verifyRoomToken(tok, serverId);
      if (!verified) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Invalid or expired reconnect token.' });
        return;
      }
      const room = await this.loadSingleRoomFromDb(serverId);
      if (!room) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Room ended while disconnected.' });
        return;
      }
      const memberList = Object.values(room.members);
      if (memberList.length >= room.maxPlayers) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Server is full.' });
        return;
      }
      const usedSlots = new Set(memberList.map((m) => m.slot));
      let slot = verified.slot >= 0 && verified.slot < 8 && !usedSlots.has(verified.slot) ? verified.slot : -1;
      if (slot < 0) {
        for (let s = 0; s < 8; s++) {
          if (!usedSlots.has(s)) { slot = s; break; }
        }
      }
      if (slot < 0) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Server is full.' });
        return;
      }
      client.roomId = room.serverId;
      client.slot = slot;
      const member = this.toSharedMember(client);
      room.members[client.id] = member;
      this.rooms.set(room.serverId, room);
      await this.saveRoomToDb(room);

      this.sendJson(client.ws, {
        type: 'room_rejoined',
        serverId: room.serverId,
        placeId: room.placeId,
        isHost: false,
        authoritativeServer: room.hostClientId === 'server',
        slot,
        serverName: room.serverName,
        sessionToken: tok,
      });

      const localGameRoom = this.gameRooms.get(room.serverId);
      if (localGameRoom) {
        this.addLocalPlayer(localGameRoom, client, slot);
      } else if (room.hostClientId === 'server') {
        await this.ensureListener();
        this.enqueueBus({ kind: 'room_join', from: this.isolateId, roomId: room.serverId, member });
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
          local.ws.send(buf, { binary: true });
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
    sender.lastPingMs = Date.now();
    const room = this.rooms.get(sender.roomId);
    if (!room) return;
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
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
              local.ws.send(buf, { binary: true });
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

  private async leaveRoom(client: WsClient): Promise<void> {
    if (!client.roomId) return;
    const oldRoomId = client.roomId;
    const oldSlot = client.slot;
    client.roomId = null;
    client.slot = 0;

    const room = await this.loadSingleRoomFromDb(oldRoomId);
    if (!room) return;

    delete room.members[client.id];
    const remaining = Object.values(room.members);

    const localGameRoom = this.gameRooms.get(room.serverId);
    if (localGameRoom) {
      localGameRoom.removePlayer(client.id);
    } else if (room.hostClientId === 'server') {
      this.publishBus({ kind: 'room_leave', from: this.isolateId, roomId: room.serverId, clientId: client.id });
    }

    if (remaining.length === 0) {
      if (localGameRoom) {
        localGameRoom.dispose();
        this.gameRooms.delete(room.serverId);
      } else if (room.hostClientId === 'server') {
        this.publishBus({ kind: 'room_dispose', from: this.isolateId, roomId: room.serverId });
      }
      this.rooms.delete(room.serverId);
      await this.deleteRoomFromDb(room.serverId);
    } else if (room.hostClientId === 'server') {
      this.rooms.set(room.serverId, room);
      await this.saveRoomToDb(room);
    } else if (room.hostClientId === client.id) {
      const nextHost = remaining[0];
      room.hostClientId = nextHost.id;
      this.rooms.set(room.serverId, room);
      await this.saveRoomToDb(room);
      for (const m of remaining) {
        this.deliverJsonToClient(m.id, {
          type: 'host_migrated',
          serverId: room.serverId,
          newHostSlot: nextHost.slot,
          isHost: m.id === nextHost.id,
        });
      }
    } else {
      this.rooms.set(room.serverId, room);
      await this.saveRoomToDb(room);
      const pkt = Buffer.from([RELAY_FROM_CLIENT, oldSlot, 8]);
      this.deliverBinaryToClient(room.hostClientId, pkt);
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
      const host = r.members[r.hostClientId];
      list.push({
        serverId: r.serverId,
        placeId: r.placeId,
        serverName: r.serverName,
        hostName: host?.username || 'Host',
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

  public getUserPresence(userId: string): { status: 'offline' | 'online' | 'playing'; placeId?: string; placeTitle?: string; roomId?: string } {
    for (const r of this.rooms.values()) {
      for (const m of Object.values(r.members)) {
        if (m.userId === userId) {
          return { status: 'playing', placeId: r.placeId, placeTitle: r.placeTitle, roomId: r.serverId };
        }
      }
    }
    for (const c of this.clients.values()) {
      if (c.userId === userId) return { status: 'online' };
    }
    return { status: 'offline' };
  }

  public notifyUser(userId: string, payload: unknown): void {
    let deliveredLocal = false;
    for (const c of this.clients.values()) {
      if (c.userId === userId) {
        this.sendJson(c.ws, { type: 'notification', data: payload });
        deliveredLocal = true;
      }
    }
    if (!deliveredLocal) {
      this.publishBus({ kind: 'json', from: this.isolateId, toUserId: userId, data: { type: 'notification', data: payload } });
    }
  }

  public notifyGamepassGrant(userId: string, passId: string): void {
    this.publishBus({ kind: 'gamepass_grant', from: this.isolateId, userId, passId });
  }

  private broadcastRoomsLocal(): void {
    const servers = this.getPublicServers();
    for (const c of this.clients.values()) {
      this.sendJson(c.ws, { type: 'rooms_update', servers });
    }
  }

  private broadcastRooms(): void {
    this.broadcastRoomsLocal();
    this.publishBus({ kind: 'rooms_sync', from: this.isolateId });
  }

  private broadcastPresence(): void {
    const onlineIds = new Set<string>();
    for (const c of this.clients.values()) {
      if (c.userId) onlineIds.add(c.userId);
    }
    for (const r of this.rooms.values()) {
      for (const m of Object.values(r.members)) {
        if (m.userId) onlineIds.add(m.userId);
      }
    }
    const online = Array.from(onlineIds);
    for (const c of this.clients.values()) {
      this.sendJson(c.ws, { type: 'presence_list', onlineUsers: online });
    }
  }
}
