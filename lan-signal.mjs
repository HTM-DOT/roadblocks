#!/usr/bin/env node
// Optional zero-dependency local LAN Server Directory & WebRTC Signaling Relay for Roadblocks.
// Supports: live LAN server list (HTTP + SSE), multi-client WebRTC SDP handshake per server,
// and legacy 4-letter room code relay. Runs completely offline on local Wi-Fi/LAN.
// Usage: node lan-signal.mjs [port=3001]

import http from 'node:http';

const PORT = Number(process.argv[2] || process.env.PORT || 3001);
const rooms = new Map();       // legacy 4-letter rooms: code -> { offer, answer, ts }
const servers = new Map();     // live servers: serverId -> { ...meta, ts }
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
    if (map.size === 0 && !servers.has(sid)) signals.delete(sid);
  }
  if (changed) broadcastServers();
}

const getPublicServers = () => [...servers.values()].filter((s) => !s.isPrivate);

function broadcastServers() {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify(getPublicServers())}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function readBody(req, limit = 65536) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => { if (body.length < limit) body += chunk; });
    req.on('end', () => resolve(body));
  });
}

const sendJson = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  sweep();
  const url = (req.url || '/').split('?')[0];

  // Health & status
  if (url === '/' || url === '/health') return sendJson(res, 200, { ok: true, servers: servers.size, rooms: rooms.size });
  if (url === '/servers' && req.method === 'GET') return sendJson(res, 200, { servers: getPublicServers() });

  if (url === '/servers/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(getPublicServers())}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // Register / Heartbeat a hosted server
  if (url === '/servers/register' && req.method === 'POST') {
    const raw = await readBody(req);
    try {
      const data = JSON.parse(raw);
      if (!data.serverId || !data.placeId) return sendJson(res, 400, { error: 'missing serverId/placeId' });
      servers.set(data.serverId, {
        serverId: String(data.serverId).slice(0, 32),
        placeId: String(data.placeId).slice(0, 24),
        serverName: String(data.serverName || 'Roadblocks Server').slice(0, 48),
        hostName: String(data.hostName || 'Host').slice(0, 20),
        roomCode: String(data.roomCode || '').toUpperCase().slice(0, 8),
        maxPlayers: Math.min(8, Math.max(2, Number(data.maxPlayers) || 8)),
        players: Array.isArray(data.players) ? data.players.slice(0, 8) : [],
        state: String(data.state || 'In Game').slice(0, 24),
        isPrivate: Boolean(data.isPrivate),
        ts: Date.now(),
      });
      broadcastServers();
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'invalid json' });
    }
  }

  // Unregister a server cleanly on Leave Game
  if (url === '/servers/unregister' && req.method === 'POST') {
    const raw = await readBody(req);
    try {
      const { serverId } = JSON.parse(raw);
      if (serverId) { servers.delete(serverId); signals.delete(serverId); broadcastServers(); }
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
      if (s.roomCode === code) return sendJson(res, 200, { server: s });
    }
    return sendJson(res, 404, { error: 'not found' });
  }

  // Multi-client per-server WebRTC signaling:
  // 1) Client requests join: POST /signal/:serverId/join { clientId }
  const joinMatch = /^\/signal\/([A-Za-z0-9_-]{2,32})\/joins?$/i.exec(url);
  if (joinMatch) {
    const sid = joinMatch[1];
    const map = signals.get(sid) || new Map();
    if (req.method === 'POST') {
      const raw = await readBody(req);
      try {
        const { clientId } = JSON.parse(raw);
        if (!clientId) return sendJson(res, 400, { error: 'missing clientId' });
        if (!map.has(clientId)) map.set(clientId, { offer: '', answer: '', ts: Date.now() });
        signals.set(sid, map);
        return sendJson(res, 200, { ok: true });
      } catch {
        return sendJson(res, 400, { error: 'invalid json' });
      }
    }
    if (req.method === 'GET') {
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
    const map = signals.get(sid) || new Map();
    if (req.method === 'POST') {
      const body = (await readBody(req)).trim();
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
      const body = (await readBody(req)).trim();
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
