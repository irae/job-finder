import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { isObject } from '../judgment/prompt.ts';
import { RequestError } from '../routes/http.ts';
import type { CandidateEntry } from './candidate-list.ts';

export type AgentStatus =
  | { status: 'disconnected' }
  | { status: 'connected'; name: string | null; connectedAt: string };

export type AgentTiming = {
  now?: () => number;
  pairingTokenTtlMs?: number;
  tokenTtlMs?: number;
  cooldownMs?: number;
  pingIntervalMs?: number;
};

type UpgradeListener = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
export type UpgradeServer = {
  on(event: 'upgrade', listener: UpgradeListener): unknown;
  off?(event: 'upgrade', listener: UpgradeListener): unknown;
};

type StoredAuth = { tokenHash: string; expiresAt: string; name: string | null };

type PendingPairingToken = {
  tokenHash: string;
  expiresAtMs: number;
};

type Connected = {
  ws: WebSocket;
  name: string | null;
  connectedAt: string;
  isAlive: boolean;
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function sendWs(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function normalizeName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export class AgentHub {
  private db: DatabaseSync;
  private wss = new WebSocketServer({ noServer: true });
  private streams = new Set<ServerResponse>();
  private pairingToken: PendingPairingToken | null = null;
  private connected: Connected | null = null;
  private cooldowns = new Map<string, number>();
  private attached: Array<{ server: UpgradeServer; listener: UpgradeListener }> = [];
  private heartbeat: NodeJS.Timeout;
  private closed = false;
  private now: () => number;
  private pairingTokenTtlMs: number;
  private tokenTtlMs: number;
  private cooldownMs: number;
  private loadCandidateList: () => CandidateEntry[];

  constructor(
    db: DatabaseSync,
    timing: AgentTiming = {},
    loadCandidateList: () => CandidateEntry[] = () => [],
  ) {
    this.db = db;
    this.now = timing.now ?? Date.now;
    this.pairingTokenTtlMs = timing.pairingTokenTtlMs ?? 5 * 60 * 1000;
    this.tokenTtlMs = timing.tokenTtlMs ?? 12 * 60 * 60 * 1000;
    this.cooldownMs = timing.cooldownMs ?? 15 * 1000;
    this.loadCandidateList = loadCandidateList;
    const pingIntervalMs = timing.pingIntervalMs ?? 30 * 1000;
    this.heartbeat = setInterval(() => this.ping(), pingIntervalMs);
    this.heartbeat.unref();
  }

  attachWebSocket(server: UpgradeServer) {
    const listener: UpgradeListener = (req, socket, head) => {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (pathname !== '/api/agent/ws') return;
      this.wss.handleUpgrade(req, socket, head, ws => this.onConnection(ws));
    };
    server.on('upgrade', listener);
    this.attached.push({ server, listener });
  }

  candidateList() {
    return this.loadCandidateList();
  }

  status(): AgentStatus {
    if (this.connected) {
      return { status: 'connected', name: this.connected.name, connectedAt: this.connected.connectedAt };
    }
    return { status: 'disconnected' };
  }

  mintPairingToken() {
    const pairingToken = randomBytes(32).toString('hex');
    const expiresAtMs = this.now() + this.pairingTokenTtlMs;
    const expiresAt = new Date(expiresAtMs).toISOString();
    this.pairingToken = { tokenHash: sha256(pairingToken), expiresAtMs };
    return { pairingToken, expiresAt };
  }

  pair(pairingToken: string, name?: unknown) {
    const pending = this.pairingToken;
    if (!pending || !pairingToken) throw new RequestError(401, 'Invalid or expired pairing token');
    const matches = safeEqual(sha256(pairingToken), pending.tokenHash);
    const expired = pending.expiresAtMs <= this.now();
    if (expired) this.pairingToken = null;
    if (!matches || expired) throw new RequestError(401, 'Invalid or expired pairing token');

    this.pairingToken = null;
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(this.now() + this.tokenTtlMs).toISOString();
    const stored: StoredAuth = { tokenHash: sha256(token), expiresAt, name: normalizeName(name) };
    this.db.prepare(`INSERT INTO system_settings (key, value) VALUES ('agentAuth', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(stored));
    if (this.connected) {
      const ws = this.connected.ws;
      this.connected = null;
      ws.close();
      this.broadcast();
    }
    return { token, expiresAt };
  }

  subscribe(res: ServerResponse) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });
    if (this.closed) {
      res.write(`data: ${JSON.stringify({ status: 'disconnected' })}\n\n`);
      res.end();
      return;
    }
    this.streams.add(res);
    res.once('close', () => { this.streams.delete(res); });
    res.write(`data: ${JSON.stringify(this.status())}\n\n`);
  }

  disconnect() {
    this.db.prepare("DELETE FROM system_settings WHERE key = 'agentAuth'").run();
    this.pairingToken = null;
    if (this.connected) {
      const ws = this.connected.ws;
      this.connected = null;
      ws.close();
      this.broadcast();
    }
  }

  verifyBearer(req: IncomingMessage): boolean {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return false;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match) return false;
    return this.verifyToken(match[1]!) !== null;
  }

  isConnected() {
    this.expireConnectedToken();
    return Boolean(this.connected && this.connected.ws.readyState === WebSocket.OPEN);
  }

  assertCanApply(url: string) {
    if (!this.isConnected()) return;
    const last = this.cooldowns.get(url);
    if (last !== undefined && this.now() - last < this.cooldownMs) {
      throw new RequestError(429, 'Wait 15 seconds before sending this Job again');
    }
  }

  sendApply(url: string, payload: { job: Record<string, unknown>; pending: Record<string, unknown>[] }) {
    this.assertCanApply(url);
    const now = this.now();
    const sentAt = new Date(now).toISOString();
    const candidate = this.loadCandidateList();
    this.connected!.ws.send(JSON.stringify({ type: 'apply', sentAt, job: payload.job, pending: payload.pending, candidate }));
    this.cooldowns.set(url, now);
    return { ok: true as const, sentAt };
  }

  close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    for (const { server, listener } of this.attached) server.off?.('upgrade', listener);
    this.attached = [];
    for (const res of this.streams) res.end();
    this.streams.clear();
    this.pairingToken = null;
    if (this.connected) {
      const ws = this.connected.ws;
      this.connected = null;
      ws.terminate();
    }
    this.wss.close();
  }

  private broadcast() {
    const frame = `data: ${JSON.stringify(this.status())}\n\n`;
    for (const res of this.streams) res.write(frame);
  }

  private ping() {
    this.expireConnectedToken();
    if (!this.connected) return;
    if (!this.connected.isAlive) {
      this.connected.ws.terminate();
      return;
    }
    this.connected.isAlive = false;
    this.connected.ws.ping();
  }

  private expireConnectedToken() {
    if (!this.connected) return;
    const stored = this.readStoredAuth();
    if (stored && Date.parse(stored.expiresAt) > this.now()) return;
    const ws = this.connected.ws;
    this.connected = null;
    ws.close();
    this.broadcast();
  }

  private readStoredAuth(): StoredAuth | null {
    const row = this.db.prepare("SELECT value FROM system_settings WHERE key = 'agentAuth'").get() as { value: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as unknown;
      if (!isObject(parsed) || typeof parsed.tokenHash !== 'string' || typeof parsed.expiresAt !== 'string') return null;
      return { tokenHash: parsed.tokenHash, expiresAt: parsed.expiresAt, name: normalizeName(parsed.name) };
    } catch {
      return null;
    }
  }

  private verifyToken(token: string): StoredAuth | null {
    if (!token) return null;
    const stored = this.readStoredAuth();
    if (!stored) return null;
    const expiresAtMs = Date.parse(stored.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= this.now()) return null;
    if (!safeEqual(sha256(token), stored.tokenHash)) return null;
    return stored;
  }

  private onConnection(ws: WebSocket) {
    ws.on('error', () => {
      if (this.connected?.ws === ws) {
        this.connected = null;
        this.broadcast();
      }
      ws.terminate();
    });

    ws.on('pong', () => {
      if (this.connected?.ws === ws) this.connected.isAlive = true;
    });

    ws.on('close', () => {
      if (this.connected?.ws === ws) {
        this.connected = null;
        this.broadcast();
      }
    });

    ws.on('message', raw => {
      if (this.connected?.ws === ws) return;

      let msg: unknown;
      try { msg = JSON.parse(String(raw)); }
      catch {
        sendWs(ws, { type: 'auth:error', reason: 'Invalid JSON' });
        ws.close();
        return;
      }
      if (!isObject(msg) || typeof msg.type !== 'string') {
        sendWs(ws, { type: 'auth:error', reason: 'Invalid message' });
        ws.close();
        return;
      }

      if (msg.type === 'auth') {
        try {
          this.handleTokenAuth(ws, msg);
        } catch {
          sendWs(ws, { type: 'auth:error', reason: 'Could not list Candidate files' });
          ws.close();
        }
      } else {
        sendWs(ws, { type: 'auth:error', reason: 'Authentication required' });
        ws.close();
      }
    });
  }

  private handleTokenAuth(ws: WebSocket, msg: Record<string, unknown>) {
    const token = typeof msg.token === 'string' ? msg.token : '';
    const stored = this.verifyToken(token);
    if (!stored) {
      sendWs(ws, { type: 'auth:error', reason: 'Invalid or expired token' });
      ws.close();
      return;
    }
    const candidate = this.loadCandidateList();
    if (this.connected && this.connected.ws !== ws) {
      const oldConnected = this.connected.ws;
      this.connected = null;
      oldConnected.close();
    }
    const name = normalizeName(msg.name) ?? stored.name;
    this.connected = { ws, name, connectedAt: new Date(this.now()).toISOString(), isAlive: true };
    sendWs(ws, { type: 'auth:ok', expiresAt: stored.expiresAt, candidate });
    this.broadcast();
  }
}
