// Server-Centered Binary WebSocket Room Manager & Online Presence Hub (/ws).
// Supports:
//  - Live online presence (website / playing [Place] + roomId) for Friend Follow & Profiles
//  - Server-managed game rooms (up to 8 players per instance) for official & community Places
//  - Zero-copy binary DataView frame relay at 20-30 Hz + seamless Host Migration on host leave
//  - Real-time push notifications (friend requests, item sales, server browser updates)

import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import crypto from 'node:crypto';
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

interface GameRoom {
  serverId: string;
  placeId: string;
  placeTitle: string;
  serverName: string;
  hostClientId: string;
  maxPlayers: number;
  isPrivate: boolean;
  clients: Map<string, WsClient>; // clientId -> WsClient
  createdAt: number;
}

// Binary relay framing:
// Client -> Host (non-host sends binary packet): server forwards [0xFE, senderSlot, ...payload] to Host
// Host -> Clients (host sends binary packet):
//   If payload[0] === 0xFD (unicast to targetSlot): [0xFD, targetSlot, ...innerPayload] -> server sends innerPayload to targetSlot
//   Otherwise: server broadcasts payload directly to all other clients in the room!
export const RELAY_FROM_CLIENT = 0xfe;
export const RELAY_UNICAST_TO_CLIENT = 0xfd;

export class WsRoomHub {
  private wss: WebSocketServer;
  private repo: RoadblocksRepository;
  private clients = new Map<string, WsClient>();
  private rooms = new Map<string, GameRoom>();

  constructor(httpServer: HttpServer, repo: RoadblocksRepository) {
    this.repo = repo;
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    this.wss.on('connection', (ws) => this.handleConnection(ws));
  }

  private handleConnection(ws: WebSocket): void {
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

    this.sendJson(ws, {
      type: 'hello',
      clientId: cid,
      servers: this.getPublicServers(),
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        this.handleBinaryFrame(client, data);
      } else {
        this.handleControlMessage(client, data.toString());
      }
    });

    ws.on('close', () => {
      this.leaveRoom(client);
      this.clients.delete(cid);
      this.broadcastPresence();
    });

    ws.on('error', () => {
      this.leaveRoom(client);
      this.clients.delete(cid);
    });
  }

  private sendJson(ws: WebSocket, obj: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  private handleControlMessage(client: WsClient, raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type || '');
    if (type === 'auth') {
      const token = typeof msg.token === 'string' ? msg.token : undefined;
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
      if (client.roomId) this.broadcastRooms();
      return;
    }

    if (type === 'create_room') {
      this.leaveRoom(client);
      const placeId = String(msg.placeId || 'crossroads').slice(0, 48);
      const placeTitle = String(msg.placeTitle || placeId).slice(0, 48);
      const serverName = String(msg.serverName || `${client.username}'s ${placeTitle}`).slice(0, 48);
      const maxPlayers = Math.min(8, Math.max(2, Number(msg.maxPlayers) || 8));
      const isPrivate = Boolean(msg.isPrivate);
      const serverId = 'wsrv-' + crypto.randomBytes(4).toString('hex');

      const room: GameRoom = {
        serverId,
        placeId,
        placeTitle,
        serverName,
        hostClientId: client.id,
        maxPlayers,
        isPrivate,
        clients: new Map([[client.id, client]]),
        createdAt: Date.now(),
      };
      this.rooms.set(serverId, room);
      client.roomId = serverId;
      client.slot = 0;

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
      this.leaveRoom(client);
      const serverId = String(msg.serverId || '');
      const room = this.rooms.get(serverId);
      if (!room) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Server is no longer active.' });
        return;
      }
      if (room.clients.size >= room.maxPlayers) {
        this.sendJson(client.ws, { type: 'room_error', error: 'Server is full.' });
        return;
      }
      // Allocate first free slot 1..7
      const usedSlots = new Set(Array.from(room.clients.values()).map((c) => c.slot));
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
      room.clients.set(client.id, client);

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
      this.leaveRoom(client);
      return;
    }

    if (type === 'list_rooms') {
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
        for (const c of room.clients.values()) {
          if (c.slot === targetSlot && c.ws.readyState === WebSocket.OPEN) {
            c.ws.send(inner, { binary: true });
            break;
          }
        }
      } else {
        for (const c of room.clients.values()) {
          if (c.id !== sender.id && c.ws.readyState === WebSocket.OPEN) {
            c.ws.send(buf, { binary: true });
          }
        }
      }
    } else {
      // Client -> Host (prepend [RELAY_FROM_CLIENT, sender.slot] so host knows which peer sent it!)
      const host = room.clients.get(room.hostClientId);
      if (host && host.ws.readyState === WebSocket.OPEN) {
        const wrapped = Buffer.allocUnsafe(buf.length + 2);
        wrapped[0] = RELAY_FROM_CLIENT;
        wrapped[1] = sender.slot;
        buf.copy(wrapped, 2);
        host.ws.send(wrapped, { binary: true });
      }
    }
  }

  private leaveRoom(client: WsClient): void {
    if (!client.roomId) return;
    const room = this.rooms.get(client.roomId);
    const oldSlot = client.slot;
    client.roomId = null;
    client.slot = 0;
    if (!room) return;

    room.clients.delete(client.id);
    if (room.clients.size === 0) {
      this.rooms.delete(room.serverId);
    } else if (room.hostClientId === client.id) {
      // Seamless Host Migration to next remaining player!
      const nextHost = room.clients.values().next().value as WsClient | undefined;
      if (nextHost) {
        room.hostClientId = nextHost.id;
        for (const c of room.clients.values()) {
          this.sendJson(c.ws, {
            type: 'host_migrated',
            serverId: room.serverId,
            newHostSlot: nextHost.slot,
            isHost: c.id === nextHost.id,
          });
        }
      }
    } else {
      // Notify host that client slot left via binary PKT_LEAVE (8)
      const host = room.clients.get(room.hostClientId);
      if (host && host.ws.readyState === WebSocket.OPEN) {
        const pkt = Buffer.from([RELAY_FROM_CLIENT, oldSlot, 8]);
        host.ws.send(pkt, { binary: true });
      }
    }
    this.broadcastRooms();
    this.broadcastPresence();
  }

  public getPublicServers(): LiveWsServerInfo[] {
    const list: LiveWsServerInfo[] = [];
    for (const r of this.rooms.values()) {
      if (r.isPrivate) continue;
      const host = r.clients.get(r.hostClientId);
      list.push({
        serverId: r.serverId,
        placeId: r.placeId,
        serverName: r.serverName,
        hostName: host?.username || 'Host',
        maxPlayers: r.maxPlayers,
        isPrivate: r.isPrivate,
        players: Array.from(r.clients.values()).map((c) => ({
          name: c.username,
          avatar: c.avatar,
          customTShirtPixels: c.customTShirtPixels,
          isBot: false,
        })),
        state: 'In Game',
      });
    }
    return list;
  }

  public getUserPresence(userId: string): { status: 'offline' | 'online' | 'playing'; placeId?: string; placeTitle?: string; roomId?: string } {
    for (const c of this.clients.values()) {
      if (c.userId !== userId) continue;
      if (c.roomId) {
        const r = this.rooms.get(c.roomId);
        if (r) {
          return { status: 'playing', placeId: r.placeId, placeTitle: r.placeTitle, roomId: r.serverId };
        }
      }
      return { status: 'online' };
    }
    return { status: 'offline' };
  }

  public notifyUser(userId: string, payload: unknown): void {
    for (const c of this.clients.values()) {
      if (c.userId === userId) {
        this.sendJson(c.ws, { type: 'notification', data: payload });
      }
    }
  }

  private broadcastRooms(): void {
    const servers = this.getPublicServers();
    const msg = JSON.stringify({ type: 'rooms_update', servers });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) c.ws.send(msg);
    }
  }

  private broadcastPresence(): void {
    const onlineUsers: Array<{ userId: string; username: string; status: 'online' | 'playing'; placeId?: string; placeTitle?: string; roomId?: string }> = [];
    const seen = new Set<string>();
    for (const c of this.clients.values()) {
      if (!c.userId || seen.has(c.userId)) continue;
      seen.add(c.userId);
      const p = this.getUserPresence(c.userId);
      if (p.status === 'online' || p.status === 'playing') {
        onlineUsers.push({ userId: c.userId, username: c.username, status: p.status, placeId: p.placeId, placeTitle: p.placeTitle, roomId: p.roomId });
      }
    }
    const msg = JSON.stringify({ type: 'presence_list', onlineUsers });
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) c.ws.send(msg);
    }
  }

  public close(): void {
    this.wss.close();
  }
}
