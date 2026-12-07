#!/usr/bin/env node
// Optional zero-dependency local LAN Server Directory & WebRTC Signaling Relay for Roadblocks.
// Supports: live LAN server list (HTTP + SSE), multi-client WebRTC SDP handshake per server,
// and legacy 4-letter room code relay. Runs completely offline on local Wi-Fi/LAN.
// Usage: node lan-signal.mjs [port=3001]

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.argv[2] || process.env.PORT || 3001);
const MAX_SERVERS = 64;
const MAX_SIGNAL_SERVERS = Math.max(1, Number(process.env.MAX_SIGNAL_SERVERS) || MAX_SERVERS);
const MAX_SIGNALS_PER_SERVER = 32;
const MAX_ROOMS = 128;
const MAX_SSE_CLIENTS = 64;
const MAX_BODY_BYTES = 65536;
const ID_RE = /^[A-Za-z0-9_-]{2,32}$/;

const rooms = new Map();       // legacy 4-letter rooms: code -> { offer, answer, ts }
const servers = new Map();     // live servers: serverId -> { ...meta, hostToken, hostIp, ts }
const signals = new Map();     // serverId -> Map(clientId -> { offer, answer, ts })
const sseClients = new Set();  // connected EventSource responses

function sweep() {
  const now = Date.now(); let changed = false;
  for (const [k, v] of rooms) if (now - v.ts > 600_000) rooms.delete(k);
  for (const [id, srv] of servers) {
    if (now - srv.ts > 15_000) { servers.delete(id); signals.delete(id); changed = true; }
  }
  for (const [sid, map] of signals) {
    for (const [cid, entry] of map) if (now - entry.ts > 60_000) map.delete(cid);
    if (map.size === 0 || !servers.has(sid)) signals.delete(sid);
  }
  if (changed) broadcastServers();
}

const DEFAULT_AVATAR = { head: 0, torso: 1, leftArm: 0, rightArm: 0, leftLeg: 2, rightLeg: 2, face: 0, hat: 0, tshirt: 0 };

function sanitizeAvatar(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clampInt = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
  };
  return {
    head: clampInt(src.head, 0, 23, DEFAULT_AVATAR.head),
    torso: clampInt(src.torso, 0, 23, DEFAULT_AVATAR.torso),
    leftArm: clampInt(src.leftArm, 0, 23, DEFAULT_AVATAR.leftArm),
    rightArm: clampInt(src.rightArm, 0, 23, DEFAULT_AVATAR.rightArm),
    leftLeg: clampInt(src.leftLeg, 0, 23, DEFAULT_AVATAR.leftLeg),
    rightLeg: clampInt(src.rightLeg, 0, 23, DEFAULT_AVATAR.rightLeg),
    face: clampInt(src.face, 0, 255, DEFAULT_AVATAR.face),
    hat: clampInt(src.hat, 0, 255, DEFAULT_AVATAR.hat),
    tshirt: clampInt(src.tshirt, 0, 255, DEFAULT_AVATAR.tshirt),
  };
}

function sanitizePlayer(p) {
  if (typeof p === 'string') {
    const name = p.trim().slice(0, 24);
    if (!name) return null;
    return { name, avatar: { ...DEFAULT_AVATAR } };
  }
  if (!p || typeof p !== 'object') return null;
  const name = (typeof p.name === 'string' ? p.name.trim() : '').slice(0, 24) || 'Player';
  const info = { name, avatar: sanitizeAvatar(p.avatar) };
  if (p.isBot === true) info.isBot = true;
  return info;
}

const toPublicServer = (s) => ({
  serverId: s.serverId,
  placeId: s.placeId,
  serverName: s.serverName,
  hostName: s.hostName,
  roomCode: s.roomCode,
  maxPlayers: s.maxPlayers,
  players: s.players,
  state: s.state,
  isPrivate: s.isPrivate,
  ts: s.ts,
});
const getPublicServers = () => [...servers.values()].filter((s) => !s.isPrivate).map(toPublicServer);
const isAuthorizedHost = (req, srv, bodyToken) => {
  const tok = typeof bodyToken === 'string' && bodyToken
    ? bodyToken
    : String(req.headers['x-host-token'] || '');
  if (!tok || !srv?.hostToken) return false;
  const a = Buffer.from(tok, 'utf8');
  const b = Buffer.from(srv.hostToken, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

function broadcastServers() {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify(getPublicServers())}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      if (bytes > limit) {
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.status = 413;
        req.destroy();
        finish(err);
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
    req.on('error', (err) => finish(err));
    req.on('aborted', () => {
      const err = new Error('REQUEST_ABORTED');
      err.status = 400;
      finish(err);
    });
  });
}

const sendJson = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Host-Token');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  sweep();
  const url = (req.url || '/').split('?')[0];

  // Health & status
  if (url === '/' || url === '/health') return sendJson(res, 200, { ok: true, servers: servers.size, rooms: rooms.size });
  if (url === '/servers' && req.method === 'GET') return sendJson(res, 200, { servers: getPublicServers() });

  if (url === '/servers/events' && req.method === 'GET') {
    if (sseClients.size >= MAX_SSE_CLIENTS) return sendJson(res, 503, { error: 'too many listeners' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(getPublicServers())}\n\n`);
    sseClients.add(res);
    const cleanup = () => sseClients.delete(res);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return;
  }

  // Register / Heartbeat a hosted server
  if (url === '/servers/register' && req.method === 'POST') {
    let raw;
    try { raw = await readBody(req); } catch (e) { return sendJson(res, e?.status || 400, { error: 'body read failed' }); }
    try {
      const data = JSON.parse(raw);
      const serverId = typeof data?.serverId === 'string' ? data.serverId.trim().slice(0, 32) : '';
      const placeId = typeof data?.placeId === 'string' ? data.placeId.trim().slice(0, 24) : '';
      if (!serverId || !placeId || !ID_RE.test(serverId)) return sendJson(res, 400, { error: 'invalid serverId/placeId' });
      const existing = servers.get(serverId);
      if (existing) {
        if (!isAuthorizedHost(req, existing, data.hostToken)) {
          return sendJson(res, 403, { error: 'forbidden' });
        }
      } else if (servers.size >= MAX_SERVERS) {
        return sendJson(res, 429, { error: 'server directory full' });
      }
      const hostToken = existing?.hostToken || crypto.randomBytes(16).toString('hex');
      servers.set(serverId, {
        serverId,
        placeId,
        serverName: String(data.serverName || 'Roadblocks Server').slice(0, 48),
        hostName: String(data.hostName || 'Host').slice(0, 20),
        roomCode: String(data.roomCode || '').toUpperCase().slice(0, 8),
        maxPlayers: Math.min(8, Math.max(2, Number(data.maxPlayers) || 8)),
        players: Array.isArray(data.players) ? data.players.slice(0, 8).map(sanitizePlayer).filter(Boolean) : [],
        state: String(data.state || 'In Game').slice(0, 24),
        isPrivate: Boolean(data.isPrivate),
        hostToken,
        ts: Date.now(),
      });
      broadcastServers();
      return sendJson(res, 200, { ok: true, hostToken });
    } catch {
      return sendJson(res, 400, { error: 'invalid json' });
    }
  }

  // Unregister a server cleanly on Leave Game
  if (url === '/servers/unregister' && req.method === 'POST') {
    let raw;
    try { raw = await readBody(req); } catch (e) { return sendJson(res, e?.status || 400, { error: 'body read failed' }); }
    try {
      const { serverId, hostToken } = JSON.parse(raw);
      if (serverId) {
        const existing = servers.get(serverId);
        if (existing && !isAuthorizedHost(req, existing, hostToken)) {
          return sendJson(res, 403, { error: 'forbidden' });
        }
        servers.delete(serverId);
        signals.delete(serverId);
        broadcastServers();
      }
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'invalid json' });
    }
  }

  // Lookup private/public server by 4-letter roomCode
  const byCode = /^\/servers\/code\/([A-Z0-9]{1,8})$/i.exec(url);
  if (byCode && req.method === 'GET') {
    const code = byCode[1].toUpperCase();
    for (const s of servers.values()) {
      if (s.roomCode === code) return sendJson(res, 200, { server: toPublicServer(s) });
    }
    return sendJson(res, 404, { error: 'not found' });
  }

  // Multi-client per-server WebRTC signaling:
  // 1) Client requests join: POST /signal/:serverId/join { clientId }
  const joinMatch = /^\/signal\/([A-Za-z0-9_-]{2,32})\/joins?$/i.exec(url);
  if (joinMatch) {
    const sid = joinMatch[1];
    const srv = servers.get(sid);
    if (!srv) return sendJson(res, 404, { error: 'server not found' });
    const map = signals.get(sid) || new Map();
    if (req.method === 'POST') {
      let raw;
      try { raw = await readBody(req); } catch (e) { return sendJson(res, e?.status || 400, { error: 'body read failed' }); }
      try {
        const { clientId } = JSON.parse(raw);
        if (typeof clientId !== 'string' || !ID_RE.test(clientId)) return sendJson(res, 400, { error: 'invalid clientId' });
        if (!signals.has(sid) && signals.size >= MAX_SIGNAL_SERVERS) {
          return sendJson(res, 429, { error: 'too many signal queues' });
        }
        if (!map.has(clientId)) {
          if (map.size >= MAX_SIGNALS_PER_SERVER) return sendJson(res, 429, { error: 'too many pending joins' });
          map.set(clientId, { offer: '', answer: '', ts: Date.now() });
        }
        signals.set(sid, map);
        return sendJson(res, 200, { ok: true });
      } catch {
        return sendJson(res, 400, { error: 'invalid json' });
      }
    }
    if (req.method === 'GET') {
      if (!isAuthorizedHost(req, srv)) return sendJson(res, 403, { error: 'forbidden' });
      const pending = [];
      for (const [cid, entry] of map) {
        pending.push({ clientId: cid, hasOffer: !!entry.offer, hasAnswer: !!entry.answer, answer: entry.answer });
      }
      return sendJson(res, 200, { pending });
    }
  }

  // 2) Host posts offer & Client posts answer: /signal/:serverId/:clientId/(offer|answer)
  const sigMatch = /^\/signal\/([A-Za-z0-9_-]{2,32})\/([A-Za-z0-9_-]{2,32})\/(offer|answer)$/i.exec(url);
  if (sigMatch) {
    const [, sid, cid, kind] = sigMatch;
    const srv = servers.get(sid);
    if (!srv) return sendJson(res, 404, { error: 'server not found' });
    const map = signals.get(sid) || new Map();
    if (req.method === 'POST') {
      if (kind.toLowerCase() === 'offer') {
        if (!isAuthorizedHost(req, srv)) return sendJson(res, 403, { error: 'forbidden' });
      }
      let body;
      try { body = (await readBody(req)).trim(); } catch (e) { return sendJson(res, e?.status || 400, { error: 'body read failed' }); }
      if (!signals.has(sid) && signals.size >= MAX_SIGNAL_SERVERS) {
        return sendJson(res, 429, { error: 'too many signal queues' });
      }
      if (!map.has(cid) && map.size >= MAX_SIGNALS_PER_SERVER) return sendJson(res, 429, { error: 'too many signals' });
      const entry = map.get(cid) || { offer: '', answer: '', ts: Date.now() };
      entry[kind.toLowerCase()] = body;
      entry.ts = Date.now();
      map.set(cid, entry);
      signals.set(sid, map);
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('OK'); return;
    }
    if (req.method === 'GET') {
      const entry = map.get(cid);
      if (!entry || !entry[kind.toLowerCase()]) { res.writeHead(404); res.end('NOT_FOUND'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(entry[kind.toLowerCase()]); return;
    }
  }

  // Legacy 4-letter room code relay: /room/:code/(offer|answer)
  const roomMatch = /^\/room\/([A-Z0-9]{1,8})\/(offer|answer)$/i.exec(url);
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    const kind = roomMatch[2].toLowerCase();
    if (req.method === 'POST') {
      let body;
      try { body = (await readBody(req)).trim(); } catch (e) { return sendJson(res, e?.status || 400, { error: 'body read failed' }); }
      if (!rooms.has(code) && rooms.size >= MAX_ROOMS) return sendJson(res, 429, { error: 'rooms full' });
      const entry = rooms.get(code) || { offer: '', answer: '', ts: Date.now() };
      entry[kind] = body;
      entry.ts = Date.now();
      rooms.set(code, entry);
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('OK'); return;
    }
    if (req.method === 'GET') {
      const entry = rooms.get(code);
      if (!entry || !entry[kind]) { res.writeHead(404); res.end('NOT_FOUND'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(entry[kind]); return;
    }
  }

  res.writeHead(404);
  res.end('NOT_FOUND');
});

setInterval(sweep, 5000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Roadblocks LAN Directory & Signal] Listening on http://0.0.0.0:${PORT}`);
});
