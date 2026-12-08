// Live Server Discovery Layer for Roadblocks Platform.
// Combines:
//  1. Same-machine BroadcastChannel ('roadblocks-directory-v1') for instant 1-click tab discovery
//  2. Optional LAN Directory (lan-signal.mjs HTTP + SSE) for local Wi-Fi/LAN discovery
// Completely functional offline without lan-signal.mjs!

import { defaultAvatar, type AvatarConfig } from '../engine/avatar';

export interface ServerPlayerInfo {
  name: string;
  avatar: AvatarConfig;
  isBot?: boolean;
}

export interface DiscoveredServer {
  serverId: string;
  placeId: string;
  serverName: string;
  hostName: string;
  roomCode: string;
  transport: 'local-tab' | 'lan';
  maxPlayers: number;
  players: ServerPlayerInfo[];
  state: string;
  isPrivate?: boolean;
  pingMs: number;
  lastSeenMs: number;
}

export type LanStatusKind = 'offline' | 'local-tabs' | 'lan-connected';

function sanitizeAvatarConfig(raw: unknown): AvatarConfig {
  const base = defaultAvatar();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Record<string, unknown>;
  const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
  };
  return {
    head: clampInt(src.head, 0, 23, base.head),
    torso: clampInt(src.torso, 0, 23, base.torso),
    leftArm: clampInt(src.leftArm, 0, 23, base.leftArm),
    rightArm: clampInt(src.rightArm, 0, 23, base.rightArm),
    leftLeg: clampInt(src.leftLeg, 0, 23, base.leftLeg),
    rightLeg: clampInt(src.rightLeg, 0, 23, base.rightLeg),
    face: clampInt(src.face, 0, 255, base.face),
    hat: clampInt(src.hat, 0, 255, base.hat),
    tshirt: clampInt(src.tshirt, 0, 255, base.tshirt),
  };
}

export function normalizeServerPlayers(raw: unknown): ServerPlayerInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: ServerPlayerInfo[] = [];
  for (const item of raw.slice(0, 8)) {
    if (typeof item === 'string') {
      const name = item.trim().slice(0, 24);
      if (name) out.push({ name, avatar: defaultAvatar() });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = (typeof rec.name === 'string' ? rec.name.trim() : '').slice(0, 24) || 'Player';
    const info: ServerPlayerInfo = {
      name,
      avatar: sanitizeAvatarConfig(rec.avatar),
    };
    if (rec.isBot === true) info.isBot = true;
    out.push(info);
  }
  return out;
}

interface DirectoryBeacon {
  kind: 'BEACON' | 'CLOSED' | 'QUERY';
  server?: Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>;
  serverId?: string;
  tabId: string;
}

type ChangeListener = () => void;

export class ServerDiscovery {
  public readonly tabId = 'tab-' + Math.random().toString(36).slice(2, 9);
  private bc: BroadcastChannel | null = null;
  private localServers = new Map<string, DiscoveredServer>();
  private lanServers = new Map<string, DiscoveredServer>();
  private lanUrl = '';
  private lanConnected = false;
  private lanConnectGen = 0;
  private sse: EventSource | null = null;
  private sweepTimer = 0;
  private lanPollTimer = 0;
  private lanPollTimeoutMs = 2500;
  private listeners = new Set<ChangeListener>();

  // Currently hosted server by THIS tab (if any)
  private hostedServer: Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'> | null = null;
  private hostToken: string | null = null;
  private hostRegisterInFlight: Promise<string | null> | null = null;
  private hostBeaconTimer = 0;

  public getHostToken(): string | null {
    return this.hostToken;
  }

  constructor(initialLanUrl: string) {
    this.lanUrl = initialLanUrl.replace(/\/$/, '');
    this.initBroadcastChannel();
    this.sweepTimer = window.setInterval(() => this.sweepStale(), 2000);
    if (this.lanUrl) {
      this.connectLanDirectory(this.lanUrl);
    }
  }

  private initBroadcastChannel(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      const ch = new BroadcastChannel('roadblocks-directory-v1');
      this.bc = ch;
      ch.onmessage = (ev) => {
        const msg = ev.data as DirectoryBeacon;
        if (!msg || msg.tabId === this.tabId) return;
        if (msg.kind === 'QUERY') {
          if (this.hostedServer && !this.hostedServer.isPrivate) {
            ch.postMessage({ kind: 'BEACON', server: this.hostedServer, tabId: this.tabId } satisfies DirectoryBeacon);
          }
        } else if (msg.kind === 'BEACON' && msg.server) {
          if (!msg.server.isPrivate) {
            this.localServers.set(msg.server.serverId, {
              ...msg.server,
              players: normalizeServerPlayers(msg.server.players),
              transport: 'local-tab',
              pingMs: 1,
              lastSeenMs: Date.now(),
            });
            this.emit();
          }
        } else if (msg.kind === 'CLOSED' && msg.serverId) {
          if (this.localServers.delete(msg.serverId)) {
            this.emit();
          }
        }
      };
      // Ask any already-hosting tabs to respond immediately
      ch.postMessage({ kind: 'QUERY', tabId: this.tabId } satisfies DirectoryBeacon);
    } catch {
      this.bc = null;
    }
  }

  public async connectLanDirectory(rawUrl: string): Promise<boolean> {
    const clean = rawUrl.trim().replace(/\/$/, '').replace(/^ws(s?):\/\//i, 'http$1://');
    const gen = ++this.lanConnectGen;
    this.lanUrl = clean;
    this.closeLanConnection();
    if (!clean) {
      this.emit();
      return false;
    }

    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 1600);
    try {
      const res = await fetch(`${clean}/servers`, { signal: ctrl.signal });
      if (!res.ok) throw new Error('LAN health failed');
      const data = (await res.json()) as { servers?: Array<Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>> };
      if (gen !== this.lanConnectGen || this.lanUrl !== clean) return false;
      this.lanConnected = true;
      this.applyLanList(data.servers || []);
      this.openLanSse();
      this.emit();
      return true;
    } catch {
      if (gen !== this.lanConnectGen || this.lanUrl !== clean) return false;
      this.lanConnected = false;
      this.lanServers.clear();
      this.emit();
      return false;
    } finally {
      window.clearTimeout(t);
    }
  }

  private openLanSse(): void {
    if (!this.lanUrl || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource(`${this.lanUrl}/servers/events`);
      this.sse = es;
      es.onmessage = (ev) => {
        try {
          const list = JSON.parse(ev.data) as Array<Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>>;
          this.lanConnected = true;
          this.applyLanList(list);
          this.emit();
        } catch { /* ignore */ }
      };
      es.onerror = () => {
        // Fallback to periodic poll if SSE drops
        es.close();
        this.sse = null;
        if (!this.lanPollTimer) {
          this.lanPollTimer = window.setInterval(() => this.pollLanOnce(), 3500);
        }
      };
    } catch {
      if (!this.lanPollTimer) {
        this.lanPollTimer = window.setInterval(() => this.pollLanOnce(), 3500);
      }
    }
  }

  private async pollLanOnce(): Promise<void> {
    const targetUrl = this.lanUrl;
    if (!targetUrl) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), this.lanPollTimeoutMs);
    try {
      const res = await fetch(`${targetUrl}/servers`, { signal: ctrl.signal });
      if (!res.ok) throw new Error('poll fail');
      const data = (await res.json()) as { servers?: Array<Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>> };
      if (this.lanUrl !== targetUrl) return;
      this.lanConnected = true;
      this.applyLanList(data.servers || []);
      this.emit();
    } catch {
      if (this.lanUrl !== targetUrl) return;
      if (this.lanConnected) {
        this.lanConnected = false;
        this.lanServers.clear();
        this.emit();
      }
    } finally {
      window.clearTimeout(timer);
    }
  }

  private applyLanList(list: Array<Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>>): void {
    this.lanServers.clear();
    const now = Date.now();
    for (const s of list) {
      if (this.hostedServer && s.serverId === this.hostedServer.serverId) continue;
      this.lanServers.set(s.serverId, {
        ...s,
        players: normalizeServerPlayers(s.players),
        transport: 'lan',
        pingMs: 8,
        lastSeenMs: now,
      });
    }
  }

  private closeLanConnection(): void {
    if (this.sse) {
      this.sse.close();
      this.sse = null;
    }
    if (this.lanPollTimer) {
      window.clearInterval(this.lanPollTimer);
      this.lanPollTimer = 0;
    }
    this.lanConnected = false;
  }

  public getLanUrl(): string {
    return this.lanUrl;
  }

  public isLanConnected(): boolean {
    return this.lanConnected;
  }

  public getStatusKind(): LanStatusKind {
    if (this.lanConnected) return 'lan-connected';
    if (this.localServers.size > 0 || this.hostedServer) return 'local-tabs';
    return 'offline';
  }

  public getAllServers(): DiscoveredServer[] {
    const out = new Map<string, DiscoveredServer>();
    for (const s of this.lanServers.values()) out.set(s.serverId, s);
    // Prefer local-tab transport if same server is visible on both (instant 1ms join!)
    for (const s of this.localServers.values()) out.set(s.serverId, s);
    return Array.from(out.values()).sort((a, b) => b.players.length - a.players.length);
  }

  public getServersForPlace(placeId: string): DiscoveredServer[] {
    return this.getAllServers().filter((s) => s.placeId === placeId);
  }

  public getActivePlayersForPlace(placeId: string): number {
    let sum = 0;
    for (const s of this.getServersForPlace(placeId)) {
      sum += s.players.length;
    }
    if (this.hostedServer && this.hostedServer.placeId === placeId) {
      sum += this.hostedServer.players.length;
    }
    return sum;
  }

  private postLanRegister(server: Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>): void {
    if (!this.lanConnected || !this.lanUrl) return;
    const targetUrl = this.lanUrl;
    const serverId = server.serverId;
    const run = async (): Promise<string | null> => {
      if (this.hostRegisterInFlight) {
        await this.hostRegisterInFlight.catch(() => null);
      }
      if (!this.hostedServer || this.hostedServer.serverId !== serverId) return this.hostToken;
      const tok = this.hostToken;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (tok) headers['X-Host-Token'] = tok;
      const payload = tok ? { ...this.hostedServer, hostToken: tok } : { ...this.hostedServer };
      try {
        const res = await fetch(`${targetUrl}/servers/register`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        if (res && res.ok && typeof res.json === 'function') {
          const data = (await res.json()) as { hostToken?: unknown };
          if (typeof data?.hostToken === 'string' && data.hostToken && this.hostedServer?.serverId === serverId) {
            this.hostToken = data.hostToken;
          }
        }
      } catch { /* ignore */ }
      return this.hostToken;
    };
    const p = run().finally(() => {
      if (this.hostRegisterInFlight === p) this.hostRegisterInFlight = null;
    });
    this.hostRegisterInFlight = p;
  }

  public startHostingBeacon(meta: Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>): void {
    this.stopHostingBeacon();
    this.hostedServer = meta;
    this.hostToken = null;
    const send = () => {
      if (!this.hostedServer) return;
      if (this.bc && !this.hostedServer.isPrivate) {
        try {
          this.bc.postMessage({ kind: 'BEACON', server: this.hostedServer, tabId: this.tabId } satisfies DirectoryBeacon);
        } catch { /* ignore */ }
      }
      this.postLanRegister(this.hostedServer);
    };
    send();
    this.hostBeaconTimer = window.setInterval(send, 1800);
    this.emit();
  }

  public updateHostedServer(patch: Partial<Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'>>): void {
    if (!this.hostedServer) return;
    const wasPrivate = Boolean(this.hostedServer.isPrivate);
    this.hostedServer = { ...this.hostedServer, ...patch };
    if (this.bc) {
      try {
        if (!this.hostedServer.isPrivate) {
          this.bc.postMessage({ kind: 'BEACON', server: this.hostedServer, tabId: this.tabId } satisfies DirectoryBeacon);
        } else if (!wasPrivate) {
          this.bc.postMessage({ kind: 'CLOSED', serverId: this.hostedServer.serverId, tabId: this.tabId } satisfies DirectoryBeacon);
        }
      } catch { /* ignore */ }
    }
    this.postLanRegister(this.hostedServer);
  }

  public stopHostingBeacon(): void {
    if (this.hostBeaconTimer) {
      window.clearInterval(this.hostBeaconTimer);
      this.hostBeaconTimer = 0;
    }
    if (this.hostedServer) {
      const sid = this.hostedServer.serverId;
      const tok = this.hostToken;
      const pendingReg = this.hostRegisterInFlight;
      const targetUrl = this.lanUrl;
      this.hostedServer = null;
      this.hostToken = null;
      this.hostRegisterInFlight = null;
      if (this.bc) {
        try {
          this.bc.postMessage({ kind: 'CLOSED', serverId: sid, tabId: this.tabId } satisfies DirectoryBeacon);
        } catch { /* ignore */ }
      }
      if (targetUrl && (this.lanConnected || tok || pendingReg)) {
        const sendUnregister = (resolvedTok: string | null) => {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (resolvedTok) headers['X-Host-Token'] = resolvedTok;
          fetch(`${targetUrl}/servers/unregister`, {
            method: 'POST',
            headers,
            body: JSON.stringify(resolvedTok ? { serverId: sid, hostToken: resolvedTok } : { serverId: sid }),
          }).catch(() => {});
        };
        if (tok) {
          sendUnregister(tok);
        } else if (pendingReg) {
          void pendingReg.then((t) => sendUnregister(t)).catch(() => sendUnregister(null));
        } else {
          sendUnregister(null);
        }
      }
      this.emit();
    }
  }

  public async lookupLanByRoomCode(code: string): Promise<DiscoveredServer | null> {
    const clean = code.trim().toUpperCase();
    for (const s of this.getAllServers()) {
      if (s.roomCode === clean) return s;
    }
    if (!this.lanUrl) return null;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), this.lanPollTimeoutMs);
    try {
      const res = await fetch(`${this.lanUrl}/servers/code/${encodeURIComponent(clean)}`, { signal: ctrl.signal });
      if (!res.ok) return null;
      const data = (await res.json()) as { server?: Omit<DiscoveredServer, 'transport' | 'pingMs' | 'lastSeenMs'> };
      if (!data.server) return null;
      return { ...data.server, players: normalizeServerPlayers(data.server.players), transport: 'lan', pingMs: 8, lastSeenMs: Date.now() };
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private sweepStale(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, s] of this.localServers) {
      if (now - s.lastSeenMs > 5500) {
        this.localServers.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  public subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  public dispose(): void {
    this.stopHostingBeacon();
    this.closeLanConnection();
    if (this.sweepTimer) {
      window.clearInterval(this.sweepTimer);
      this.sweepTimer = 0;
    }
    if (this.bc) {
      this.bc.close();
      this.bc = null;
    }
  }
}
