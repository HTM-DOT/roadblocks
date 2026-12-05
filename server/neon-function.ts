import { EventEmitter } from 'node:events';
import { upgradeWebSocket } from '@neon/functions';
import type { WebSocket as WsSocket } from 'ws';
import { startServer } from './index';
import { INDEX_HTML } from './inline-html';

type Booted = Awaited<ReturnType<typeof startServer>>;
let bootPromise: Promise<Booted> | null = null;

function ensureBooted(): Promise<Booted> {
  if (!bootPromise) {
    bootPromise = startServer(0, {
      host: '127.0.0.1',
      attachWs: false,
      inlineHtml: INDEX_HTML,
    });
  }
  return bootPromise;
}

class NeonWsAdapter extends EventEmitter {
  private sock: globalThis.WebSocket;
  private keepalive: ReturnType<typeof setInterval>;

  constructor(sock: globalThis.WebSocket) {
    super();
    this.sock = sock;

    sock.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        this.emit('message', event.data, false);
      } else if (event.data instanceof ArrayBuffer) {
        this.emit('message', Buffer.from(event.data), true);
      } else if (ArrayBuffer.isView(event.data)) {
        this.emit('message', Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength), true);
      }
    });

    sock.addEventListener('close', () => {
      clearInterval(this.keepalive);
      this.emit('close');
    });

    sock.addEventListener('error', (err) => {
      clearInterval(this.keepalive);
      this.emit('error', err);
    });

    // Keepalive every 25s so intermediary proxies never drop idle sockets
    this.keepalive = setInterval(() => {
      if (this.sock.readyState === 1) {
        try { this.sock.send('{"type":"ping"}'); } catch { /* ignore */ }
      }
    }, 25_000);
    this.keepalive.unref?.();
  }

  get readyState(): number {
    return this.sock.readyState;
  }

  send(data: string | Buffer | Uint8Array | ArrayBuffer, _opts?: unknown): void {
    if (this.sock.readyState !== 1) return;
    if (typeof data === 'string') {
      this.sock.send(data);
    } else if (data instanceof ArrayBuffer) {
      this.sock.send(data);
    } else if (Buffer.isBuffer(data) || ArrayBuffer.isView(data)) {
      const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      this.sock.send(view.slice().buffer);
    }
  }

  close(code?: number, reason?: string): void {
    clearInterval(this.keepalive);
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
      const { socket, response } = upgradeWebSocket(request);
      const adapter = new NeonWsAdapter(socket);
      socket.addEventListener('open', () => {
        booted.hub.handleConnection(adapter as unknown as WsSocket);
      });
      return response;
    }

    const url = new URL(request.url);
    const targetUrl = `http://127.0.0.1:${booted.port}${url.pathname}${url.search}`;
    const headers = new Headers(request.headers);
    headers.delete('host');

    const init: RequestInit = {
      method: request.method,
      headers,
      redirect: 'manual',
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = await request.arrayBuffer();
    }

    const upstream = await fetch(targetUrl, init);
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: upstream.headers,
    });
  },
};
