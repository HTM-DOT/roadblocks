// Server-Centered Binary WebSocket Room Manager & Online Presence Hub (/ws).
// Supports both single-process in-memory mode and multi-isolate cloud mode
// (PostgreSQL shared room table + LISTEN/NOTIFY binary & control frame bus).

import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import crypto from 'node:crypto';
import { Pool, Client as PgClient } from 'pg';
import type { RoadblocksRepository } from './db';
import type { LiveWsServerInfo } from './types';
import { defaultAvatar, type AvatarConfig } from '../src/engine/avatar';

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

interface SharedRoom {
  serverId: string;
  placeId: string;
  placeTitle: string;
  serverName: string;
  hostClientId: string;
  maxPlayers: number;
  isPrivate: boolean;
  members: Record<string, SharedMember>;
  createdAt: number;
}

type BusMessage =
  | { kind: 'rooms_sync'; from: string; seq?: number }
  | { kind: 'bin'; from: string; seq?: number; toClientId?: string; roomId?: string; excludeClientId?: string; b64: string }
  | { kind: 'json'; from: string; seq?: number; toClientId?: string; toUserId?: string; data: unknown };

export const RELAY_FROM_CLIENT = 0xfe;
export const RELAY_UNICAST_TO_CLIENT = 0xfd;

const BUS_CHANNEL = 'roadblocks_bus';
const ROOM_TTL_MS = 45 * 1000; // Auto-expire ghost rooms if host stops heartbeating for 45s

export class WsRoomHub {
  private wss: WebSocketServer | null = null;
  private repo: RoadblocksRepository;
  private clients = new Map<string, WsClient>();
  private rooms = new Map<string, SharedRoom>();
  private isolateId = 'iso-' + crypto.randomBytes(4).toString('hex');

  private pgPool: Pool | null = null;
  private pgReady = false;
  private pgInitPromise: Promise<void> | null = null;
  private listenerClient: PgClient | null = null;
  private listenerClosingTimer: ReturnType<typeof setTimeout> | null = null;
  private listenerConnecting = false;
  private hostHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private busSeq = 0;
  private lastRxBinSeq = new Map<string, number>();

  constructor(httpServer: HttpServer | null, repo: RoadblocksRepository) {
    this.repo = repo;
    if (httpServer) {
      this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });
      this.wss.on('connection', (ws) => this.handleConnection(ws));
    }
    const dbUrl = process.env.DATABASE_URL?.trim();
    if (dbUrl) {
      this.pgPool = new Pool({
        connectionString: dbUrl,
        max: 5,
        ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
      });
      this.pgPool.on('error', () => {});
      // Periodically touch updated_at for any room whose host is currently connected to THIS isolate
      this.hostHeartbeatTimer = setInterval(() => {
        if (!this.pgPool || !this.pgReady || this.clients.size === 0) return;
        const hostedIds: string[] = [];
        for (const c of this.clients.values()) {
          if (!c.roomId || c.ws.readyState !== WebSocket.OPEN) continue;
          const r = this.rooms.get(c.roomId);
          if (r && r.hostClientId === c.id) hostedIds.push(r.serverId);
        }
        if (hostedIds.length > 0) {
          this.pgPool.query(
            `UPDATE roadblocks_live_rooms SET updated_at = NOW() WHERE server_id = ANY($1::text[])`,
            [hostedIds]
          ).catch(() => {});
        }
      }, 15_000);
      this.hostHeartbeatTimer.unref?.();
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
        ssl: listenUrl.includes('localhost') || listenUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
      });
      client.on('error', () => {
        if (this.listenerClient === client) this.listenerClient = null;
        if (this.clients.size > 0) {
          setTimeout(() => void this.ensureListener(), 1000).unref?.();
        }
      });
      client.on('end', () => {
        if (this.listenerClient === client) this.listenerClient = null;
        if (this.clients.size > 0) {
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
    if (!this.listenerClient || this.clients.size > 0) return;
    if (this.listenerClosingTimer) return;
    this.listenerClosingTimer = setTimeout(() => {
      this.listenerClosingTimer = null;
      if (this.clients.size === 0 && this.listenerClient) {
        const c = this.listenerClient;
        this.listenerClient = null;
        c.end().catch(() => {});
      }
    }, 30_000);
    this.listenerClosingTimer.unref?.();
  }

  private publishBus(msg: BusMessage): void {
    if (!this.pgPool) return;
    msg.seq = ++this.busSeq;
    const payload = JSON.stringify(msg);
    if (payload.length > 7900) return; // Postgres NOTIFY limit is 8000 bytes
    this.pgPool.query(`SELECT pg_notify($1, $2)`, [BUS_CHANNEL, payload]).catch(() => {});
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

    if (msg.kind === 'bin') {
      if (typeof msg.seq === 'number') {
        const key = `${msg.from}:${msg.toClientId || msg.roomId || ''}`;
        const prev = this.lastRxBinSeq.get(key) || 0;
        if (msg.seq < prev && prev - msg.seq < 1000) return; // Drop out-of-order binary frame
        this.lastRxBinSeq.set(key, msg.seq);
      }
      const buf = Buffer.from(msg.b64, 'base64');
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
    if (!(await this.ensurePgSchema())) return;
    try {
      await this.pgPool!.query(`DELETE FROM roadblocks_live_rooms WHERE server_id = $1`, [serverId]);
    } catch {
      // ignore
    }
  }

  private async loadSingleRoomFromDb(serverId: string): Promise<SharedRoom | null> {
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
    } else {
      this.publishBus({ kind: 'bin', from: this.isolateId, toClientId: clientId, b64: buf.toString('base64') });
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

  private async handleControlMessage(client: WsClient, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type || '');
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
          client.avatar = msg.avatar as AvatarConfig;
        }
      }
      await this.refreshRoomsFromDb();
      this.broadcastPresence();
      this.sendJson(client.ws, { type: 'rooms_update', servers: this.getPublicServers() });
      return;
    }

    if (type === 'avatar_update') {
      if (msg.avatar && typeof msg.avatar === 'object') {
        client.avatar = msg.avatar as AvatarConfig;
      }
      if (Array.isArray(msg.customTShirtPixels)) {
        client.customTShirtPixels = msg.customTShirtPixels as number[];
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
      await this.leaveRoom(client);
      const placeId = String(msg.placeId || 'crossroads').slice(0, 48);
      const placeTitle = String(msg.placeTitle || placeId).slice(0, 48);
      const serverName = String(msg.serverName || `${client.username}'s ${placeTitle}`).slice(0, 48);
      const maxPlayers = Math.min(8, Math.max(2, Number(msg.maxPlayers) || 8));
      const isPrivate = Boolean(msg.isPrivate);
      const serverId = 'wsrv-' + crypto.randomBytes(4).toString('hex');

      client.roomId = serverId;
      client.slot = 0;

      const room: SharedRoom = {
        serverId,
        placeId,
        placeTitle,
        serverName,
        hostClientId: client.id,
        maxPlayers,
        isPrivate,
        members: { [client.id]: this.toSharedMember(client) },
        createdAt: Date.now(),
      };
      this.rooms.set(serverId, room);
      await this.saveRoomToDb(room);

      this.sendJson(client.ws, {
        type: 'room_joined',
        serverId,
        placeId,
        isHost: true,
        slot: 0,
        serverName,
      });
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
      for (let s = 1; s < 8; s++) {
        if (!usedSlots.has(s)) { freeSlot = s; break; }
      }
      if (freeSlot < 0) {
        this.sendJson(client.ws, { type: 'room_error', error: 'No free player slots.' });
        return;
      }
      client.roomId = room.serverId;
      client.slot = freeSlot;
      room.members[client.id] = this.toSharedMember(client);
      this.rooms.set(room.serverId, room);
      await this.saveRoomToDb(room);

      this.sendJson(client.ws, {
        type: 'room_joined',
        serverId: room.serverId,
        placeId: room.placeId,
        isHost: false,
        slot: freeSlot,
        serverName: room.serverName,
      });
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

  private handleBinaryFrame(sender: WsClient, raw: RawData): void {
    if (!sender.roomId) return;
    const room = this.rooms.get(sender.roomId);
    if (!room) return;
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
    if (buf.length === 0) return;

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
        if (!found && this.pgPool) {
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
        // Always publish to bus when pgPool is active and room has >1 member (or remote member)
        if (hasRemote) {
          this.publishBus({
            kind: 'bin',
            from: this.isolateId,
            roomId: room.serverId,
            excludeClientId: sender.id,
            b64: buf.toString('base64'),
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

    if (remaining.length === 0) {
      this.rooms.delete(room.serverId);
      await this.deleteRoomFromDb(room.serverId);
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
