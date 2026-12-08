#!/usr/bin/env node
// Optional zero-dependency local LAN Server Directory & WebRTC Signaling Relay for Roadblocks.
// Supports: live LAN server list (HTTP + SSE), multi-client WebRTC SDP handshake per server,
// and legacy 4-letter room code relay. Runs completely offline on local Wi-Fi/LAN.
// Usage: node lan-signal.mjs [port=3001]

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.argv[2] || process.env.PORT || 3001);
const MAX_SERVERS = 64;
const MAX_SERVERS_PER_IP = Math.max(1, Number(process.env.MAX_SERVERS_PER_IP) || 8);
const MAX_SIGNAL_SERVERS = Math.max(1, Number(process.env.MAX_SIGNAL_SERVERS) || MAX_SERVERS);
const MAX_SIGNALS_PER_SERVER = 32;
const MAX_SIGNALS_PER_IP = Math.max(1, Number(process.env.MAX_SIGNALS_PER_IP) || 4);
const MAX_ROOMS = 128;
const MAX_ROOMS_PER_IP = Math.max(1, Number(process.env.MAX_ROOMS_PER_IP) || 8);
const MAX_SSE_CLIENTS = 64;
const MAX_SSE_PER_IP = Math.max(1, Number(process.env.MAX_SSE_PER_IP) || 4);
const MAX_BODY_BYTES = 65536;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_REQ = Math.max(10, Number(process.env.RATE_LIMIT_MAX_REQ) || 120);
const ID_RE = /^[A-Za-z0-9_-]{2,32}$/;

const ALLOWED_ORIGINS_ENV = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const rooms = new Map();       // legacy 4-letter rooms: code -> { offer, answer, roomToken, offerIp, ts }
const servers = new Map();     // live servers: serverId -> { ...meta, hostToken, hostIp, ts }
const signals = new Map();     // serverId -> Map(clientId -> { offer, answer, clientToken, clientIp, ts })
const sseClients = new Set();  // connected EventSource responses
const sseByIp = new Map();     // ip -> count of active SSE connections
const rateBuckets = new Map(); // ip -> { count, resetAt }

function getClientIp(req) {
  const raw = req.socket?.remoteAddress || 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function isPrivateLanHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.local')) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS_ENV.length > 0) {
    return ALLOWED_ORIGINS_ENV.includes(origin);
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return isPrivateLanHost(parsed.hostname);
  } catch {
    return false;
  }
}

function checkRateLimit(ip) {
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count <= RATE_LIMIT_MAX_REQ;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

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
  for (const [ip, bucket] of rateBuckets) {
    if (now >= bucket.resetAt) rateBuckets.delete(ip);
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
  return safeEqual(tok, srv?.hostToken);
};
const isAuthorizedClient = (req, entry, bodyToken) => {
  const tok = typeof bodyToken === 'string' && bodyToken
    ? bodyToken
    : String(req.headers['x-client-token'] || '');
  return safeEqual(tok, entry?.clientToken);
};
const isAuthorizedRoomHost = (req, entry) => {
  const tok = String(req.headers['x-room-token'] || req.headers['x-host-token'] || '');
  return safeEqual(tok, entry?.roomToken);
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
        chunks.length = 0;
        // Drain without destroying the socket so the caller can deliver a clean HTTP 413 JSON response.
        req.resume();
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

const sendJson = (res, status, obj, extraHeaders) => {
  const headers = { 'Content-Type': 'application/json', ...(status === 413 ? { Connection: 'close' } : {}), ...extraHeaders };
  res.writeHead(status, headers);
  res.end(JSON.stringify(obj));
};

const server = http.createServer(async (req, res) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (origin) {
    if (!isAllowedOrigin(origin)) {
      return sendJson(res, 403, { error: 'origin not allowed' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Host-Token, X-Client-Token, X-Room-Token, X-Room-Code');
  res.setHeader('Access-Control-Expose-Headers', 'X-Room-Token');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const clientIp = getClientIp(req);
  if (!checkRateLimit(clientIp)) {
    return sendJson(res, 429, { error: 'rate limit exceeded' });
  }

  sweep();
  const url = (req.url || '/').split('?')[0];

  // Health & status
  if (url === '/' || url === '/health') return sendJson(res, 200, { ok: true, servers: servers.size, rooms: rooms.size });
  if (url === '/servers' && req.method === 'GET') return sendJson(res, 200, { servers: getPublicServers() });

  if (url === '/servers/events' && req.method === 'GET') {
    if (sseClients.size >= MAX_SSE_CLIENTS) return sendJson(res, 503, { error: 'too many listeners' });
    const ipSseCount = sseByIp.get(clientIp) || 0;
    if (ipSseCount >= MAX_SSE_PER_IP) return sendJson(res, 429, { error: 'too many listeners for ip' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(getPublicServers())}\n\n`);
    sseClients.add(res);
    sseByIp.set(clientIp, ipSseCount + 1);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      sseClients.delete(res);
      const next = (sseByIp.get(clientIp) || 1) - 1;
      if (next <= 0) sseByIp.delete(clientIp);
      else sseByIp.set(clientIp, next);
    };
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
      } else {
        if (servers.size >= MAX_SERVERS) {
          return sendJson(res, 429, { error: 'server directory full' });
        }
        let ipServers = 0;
        for (const s of servers.values()) {
          if (s.hostIp === clientIp) ipServers++;
        }
        if (ipServers >= MAX_SERVERS_PER_IP) {
          return sendJson(res, 429, { error: 'too many servers for ip' });
        }
      }
      const hostToken = existing?.hostToken || crypto.randomBytes(16).toString('hex');
      servers.set(serverId, {
        serverId,
        placeId,
        serverName: String(data.serverName || 'Roadblocks Server').slice(0, 48),
        hostName: String(data.hostName || 'Host').slice(0, 20),
        roomCode: String(data.roomCode || '').toUpperCase().slice(0, 8),
        maxPlayers: Math.min(8, Math.max(2, Math.trunc(Number(data.maxPlayers)) || 8)),
        players: Array.isArray(data.players) ? data.players.slice(0, 8).map(sanitizePlayer).filter(Boolean) : [],
        state: String(data.state || 'In Game').slice(0, 24),
        isPrivate: Boolean(data.isPrivate),
        hostToken,
        hostIp: existing?.hostIp || clientIp,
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
  // 1) Client requests join: POST /signal/:serverId/join { clientId, roomCode? }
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
        const data = JSON.parse(raw);
        const clientId = data?.clientId;
        if (typeof clientId !== 'string' || !ID_RE.test(clientId)) return sendJson(res, 400, { error: 'invalid clientId' });
        if (srv.isPrivate && srv.roomCode && !isAuthorizedHost(req, srv)) {
          const suppliedCode = String(data?.roomCode || req.headers['x-room-code'] || '').trim().toUpperCase();
          if (!safeEqual(suppliedCode, srv.roomCode)) {
            return sendJson(res, 403, { error: 'room code required' });
          }
        }
        if (!signals.has(sid) && signals.size >= MAX_SIGNAL_SERVERS) {
          return sendJson(res, 429, { error: 'too many signal queues' });
        }
        const existingEntry = map.get(clientId);
        if (existingEntry) {
          if (!isAuthorizedClient(req, existingEntry, data?.clientToken)) {
            return sendJson(res, 409, { error: 'clientId already joined' });
          }
          existingEntry.ts = Date.now();
          return sendJson(res, 200, { ok: true, clientToken: existingEntry.clientToken });
        }
        if (map.size >= MAX_SIGNALS_PER_SERVER) return sendJson(res, 429, { error: 'too many pending joins' });
        let ipJoins = 0;
        for (const entry of map.values()) {
          if (entry.clientIp === clientIp) ipJoins++;
        }
        if (ipJoins >= MAX_SIGNALS_PER_IP) return sendJson(res, 429, { error: 'too many pending joins for ip' });
        const clientToken = crypto.randomBytes(16).toString('hex');
        map.set(clientId, { offer: '', answer: '', clientToken, clientIp, ts: Date.now() });
        signals.set(sid, map);
        return sendJson(res, 200, { ok: true, clientToken });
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
    const [, sid, cid, rawKind] = sigMatch;
    const kind = rawKind.toLowerCase();
    const srv = servers.get(sid);
    if (!srv) return sendJson(res, 404, { error: 'server not found' });
    const map = signals.get(sid);
    if (req.method === 'POST') {
      if (!signals.has(sid) && signals.size >= MAX_SIGNAL_SERVERS) {
        return sendJson(res, 429, { error: 'too many signal queues' });
      }
      if (kind === 'offer') {
        if (!isAuthorizedHost(req, srv)) return sendJson(res, 403, { error: 'forbidden' });
      }
      const entry = map?.get(cid);
      if (!entry) return sendJson(res, 404, { error: 'client not joined' });
      if (kind === 'answer') {
        if (!isAuthorizedClient(req, entry)) return sendJson(res, 403, { error: 'forbidden' });
        if (entry.answer) return sendJson(res, 409, { error: 'answer already set' });
      }
      let body;
      try { body = (await readBody(req)).trim(); } catch (e) { return sendJson(res, e?.status || 400, { error: 'body read failed' }); }
      entry[kind] = body;
      entry.ts = Date.now();
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('OK'); return;
    }
    if (req.method === 'GET') {
      const entry = map?.get(cid);
      if (!entry) { res.writeHead(404); res.end('NOT_FOUND'); return; }
      if (!isAuthorizedClient(req, entry) && !isAuthorizedHost(req, srv)) {
        return sendJson(res, 403, { error: 'forbidden' });
      }
      if (!entry[kind]) { res.writeHead(404); res.end('NOT_FOUND'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(entry[kind]); return;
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
      const existing = rooms.get(code);
      if (kind === 'offer') {
        if (existing) {
          if (!isAuthorizedRoomHost(req, existing)) {
            return sendJson(res, 403, { error: 'room already exists' });
          }
          existing.offer = body;
          existing.ts = Date.now();
          res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Room-Token': existing.roomToken });
          res.end('OK');
          return;
        }
        if (rooms.size >= MAX_ROOMS) return sendJson(res, 429, { error: 'rooms full' });
        let ipRooms = 0;
        for (const r of rooms.values()) {
          if (r.offerIp === clientIp) ipRooms++;
        }
        if (ipRooms >= MAX_ROOMS_PER_IP) return sendJson(res, 429, { error: 'too many rooms for ip' });
        const roomToken = crypto.randomBytes(16).toString('hex');
        rooms.set(code, { offer: body, answer: '', roomToken, offerIp: clientIp, ts: Date.now() });
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Room-Token': roomToken });
        res.end('OK');
        return;
      }
      // kind === 'answer'
      if (!existing || !existing.offer) {
        return sendJson(res, 404, { error: 'room offer not found' });
      }
      if (existing.answer && !isAuthorizedRoomHost(req, existing)) {
        return sendJson(res, 409, { error: 'answer already set' });
      }
      existing.answer = body;
      existing.ts = Date.now();
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('OK'); return;
    }
    if (req.method === 'GET') {
      const entry = rooms.get(code);
      if (!entry || !entry[kind]) { res.writeHead(404); res.end('NOT_FOUND'); return; }
      if (kind === 'answer' && !isAuthorizedRoomHost(req, entry) && entry.offerIp !== clientIp) {
        return sendJson(res, 403, { error: 'forbidden' });
      }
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
