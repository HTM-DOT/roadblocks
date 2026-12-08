import { EventEmitter } from 'node:events';
import { upgradeWebSocket } from '@neon/functions';
import type { WebSocket as WsSocket } from 'ws';
import { startServer } from './index';
import { isAllowedWsOrigin } from './rooms';
import { INDEX_HTML } from './inline-html';

type Booted = Awaited<ReturnType<typeof startServer>>;
let bootPromise: Promise<Booted> | null = null;

export const MAX_PROXY_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const MAX_BUFFERED_EARLY_MESSAGES = 64;

export function extractClientIpFromRequest(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost) return rightmost;
  }
  return request.headers.get('x-real-ip')?.trim() || '';
}

export async function readBoundedBody(
  request: Request,
  maxBytes = MAX_PROXY_BODY_BYTES
): Promise<{ ok: true; body: Uint8Array<ArrayBuffer> } | { ok: false }> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false };
    }
  }
  if (!request.body) {
    return { ok: true, body: new Uint8Array(new ArrayBuffer(0)) };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          return { ok: false };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, body: out };
}

function ensureBooted(): Promise<Booted> {
  if (!bootPromise) {
    bootPromise = startServer(0, {
      host: '127.0.0.1',
      attachWs: false,
      requireVerifiedSession: true,
      trustProxy: true,
      inlineHtml: INDEX_HTML,
    }).catch((err) => {
      bootPromise = null;
      throw err;
    });
  }
  return bootPromise;
}

export class NeonWsAdapter extends EventEmitter {
  private sock: globalThis.WebSocket;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private maxPayloadBytes: number;
  private pendingMessages: Array<[string | Buffer, boolean]> = [];

  constructor(sock: globalThis.WebSocket, maxPayloadBytes = MAX_WS_PAYLOAD_BYTES) {
    super();
    // Prevent uncaught EventEmitter 'error' crash if socket errors before 'open' attaches hub listeners
    this.on('error', () => {});
    this.sock = sock;
    this.maxPayloadBytes = maxPayloadBytes;

    const dispatchMessage = (payload: string | Buffer, isBinary: boolean): void => {
      if (this.listenerCount('message') === 0) {
        if (this.pendingMessages.length < MAX_BUFFERED_EARLY_MESSAGES) {
          this.pendingMessages.push([payload, isBinary]);
        }
        return;
      }
      this.emit('message', payload, isBinary);
    };

    sock.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        if (Buffer.byteLength(event.data, 'utf8') > this.maxPayloadBytes) {
          this.close(1009, 'Message too big');
          return;
        }
        dispatchMessage(event.data, false);
      } else if (event.data instanceof ArrayBuffer) {
        if (event.data.byteLength > this.maxPayloadBytes) {
          this.close(1009, 'Message too big');
          return;
        }
        dispatchMessage(Buffer.from(event.data), true);
      } else if (ArrayBuffer.isView(event.data)) {
        if (event.data.byteLength > this.maxPayloadBytes) {
          this.close(1009, 'Message too big');
          return;
        }
        dispatchMessage(Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength), true);
      }
    });

    sock.addEventListener('close', () => {
      this.stopKeepalive();
      this.pendingMessages.length = 0;
      this.emit('close');
    });

    sock.addEventListener('error', (err) => {
      this.stopKeepalive();
      this.pendingMessages.length = 0;
      this.emit('error', err);
    });

    // Keepalive every 25s so intermediary proxies never drop idle sockets
    if (this.sock.readyState <= 1) {
      this.keepalive = setInterval(() => {
        if (this.sock.readyState >= 2) {
          this.stopKeepalive();
          return;
        }
        if (this.sock.readyState === 1) {
          try { this.sock.send('{"type":"ping"}'); } catch { /* ignore */ }
        }
      }, 25_000);
      this.keepalive.unref?.();
    }
  }

  private stopKeepalive(): void {
    if (this.keepalive !== null) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
  }

  flushBufferedMessages(): void {
    if (this.pendingMessages.length === 0 || this.listenerCount('message') === 0) return;
    const queued = this.pendingMessages.splice(0, this.pendingMessages.length);
    for (const [payload, isBinary] of queued) {
      if (this.sock.readyState >= 2) break;
      this.emit('message', payload, isBinary);
    }
  }

  get readyState(): number {
    return this.sock.readyState;
  }

  send(data: string | Buffer | Uint8Array | ArrayBuffer, _opts?: unknown): void {
    if (this.sock.readyState !== 1) return;
    try {
      if (typeof data === 'string') {
        this.sock.send(data);
      } else if (data instanceof ArrayBuffer) {
        this.sock.send(data);
      } else if (Buffer.isBuffer(data) || ArrayBuffer.isView(data)) {
        const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        this.sock.send(view.slice().buffer);
      }
    } catch {
      // Never let a broken client socket abort hub/room broadcast loops.
    }
  }

  close(code?: number, reason?: string): void {
    this.stopKeepalive();
    this.pendingMessages.length = 0;
    try { this.sock.close(code, reason); } catch { /* ignore */ }
  }

  terminate(): void {
    this.close(1001, 'Idle timeout');
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const booted = await ensureBooted();

    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      const origin = request.headers.get('origin') ?? undefined;
      const hostHeader = request.headers.get('host') ?? new URL(request.url).host;
      if (!isAllowedWsOrigin(origin, hostHeader)) {
        return new Response('Forbidden', { status: 403 });
      }
      const { socket, response } = upgradeWebSocket(request);
      const adapter = new NeonWsAdapter(socket);
      const clientIp = extractClientIpFromRequest(request);
      const syntheticReq = clientIp
        ? ({ headers: { 'x-forwarded-for': clientIp }, socket: { remoteAddress: clientIp } } as unknown as import('node:http').IncomingMessage)
        : undefined;
      let attached = false;
      const attachHub = () => {
        if (attached) return;
        attached = true;
        booted.hub.handleConnection(adapter as unknown as WsSocket, syntheticReq);
        adapter.flushBufferedMessages();
      };
      if (socket.readyState === 1) {
        attachHub();
      } else if (socket.readyState >= 2) {
        adapter.close();
      } else {
        socket.addEventListener('open', attachHub, { once: true });
      }
      return response;
    }

    const url = new URL(request.url);
    const targetUrl = `http://127.0.0.1:${booted.port}${url.pathname}${url.search}`;
    const headers = new Headers(request.headers);
    headers.delete('host');
    // Always overwrite forwarding headers with the authoritative edge-derived client IP
    // (or 'unknown' when absent) so clients cannot spoof X-Forwarded-For to bypass IP rate limits
    // and remote requests proxied via loopback can never pass isDirectLocalRequest().
    const clientIp = extractClientIpFromRequest(request);
    headers.delete('forwarded');
    headers.delete('x-real-ip');
    headers.set('x-forwarded-for', clientIp || 'unknown');

    const init: RequestInit = {
      method: request.method,
      headers,
      redirect: 'manual',
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const bodyResult = await readBoundedBody(request, MAX_PROXY_BODY_BYTES);
      if (!bodyResult.ok) {
        return new Response(JSON.stringify({ error: 'Payload too large.' }), {
          status: 413,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      init.body = bodyResult.body;
    }

    const upstream = await fetch(targetUrl, init);
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: upstream.headers,
    });
  },
};
