import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { isObject } from '../judgment/prompt.ts';
import { RequestError } from '../routes/http.ts';

export type AgentStatus =
  | { status: 'disconnected' }
  | { status: 'handshake'; otp: string; name: string | null; expiresAt: string }
  | { status: 'connected'; name: string | null; connectedAt: string };

export type AgentTiming = {
  now?: () => number;
  otpTtlMs?: number;
  tokenTtlMs?: number;
  cooldownMs?: number;
  pingIntervalMs?: number;
};

export type CandidateContext = {
  profile: string | null;
  preferences: string | null;
};

type UpgradeListener = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
export type UpgradeServer = {
  on(event: 'upgrade', listener: UpgradeListener): unknown;
  off?(event: 'upgrade', listener: UpgradeListener): unknown;
};

type StoredAuth = { tokenHash: string; expiresAt: string; name: string | null };

type Handshake = {
  ws: WebSocket;
  otp: string;
  name: string | null;
  expiresAt: string;
  expiresAtMs: number;
  attemptsRemaining: number;
  timer: NodeJS.Timeout;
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
  private handshake: Handshake | null = null;
  private connected: Connected | null = null;
  private cooldowns = new Map<string, number>();
  private attached: Array<{ server: UpgradeServer; listener: UpgradeListener }> = [];
  private heartbeat: NodeJS.Timeout;
  private closed = false;
  private now: () => number;
  private otpTtlMs: number;
  private tokenTtlMs: number;
  private cooldownMs: number;
  private loadCandidateContext: () => Promise<CandidateContext>;

  constructor(
    db: DatabaseSync,
    timing: AgentTiming = {},
    loadCandidateContext: () => Promise<CandidateContext> = async () => ({ profile: null, preferences: null }),
  ) {
    this.db = db;
    this.now = timing.now ?? Date.now;
    this.otpTtlMs = timing.otpTtlMs ?? 3 * 60 * 1000;
    this.tokenTtlMs = timing.tokenTtlMs ?? 12 * 60 * 60 * 1000;
    this.cooldownMs = timing.cooldownMs ?? 15 * 1000;
    this.loadCandidateContext = loadCandidateContext;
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

  status(): AgentStatus {
    if (this.connected) {
      return { status: 'connected', name: this.connected.name, connectedAt: this.connected.connectedAt };
    }
    if (this.handshake && this.handshake.expiresAtMs > this.now()) {
      return {
        status: 'handshake',
        otp: this.handshake.otp,
        name: this.handshake.name,
        expiresAt: this.handshake.expiresAt,
      };
    }
    return { status: 'disconnected' };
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
    const hadState = this.handshake !== null || this.connected !== null;
    if (this.handshake) {
      const ws = this.handshake.ws;
      clearTimeout(this.handshake.timer);
      this.handshake = null;
      ws.close();
    }
    if (this.connected) {
      const ws = this.connected.ws;
      this.connected = null;
      ws.close();
    }
    if (hadState) this.broadcast();
  }

  verifyBearer(req: IncomingMessage): boolean {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return false;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match) return false;
    return this.verifyToken(match[1]!) !== null;
  }

  assertCanApply(url: string) {
    if (!this.connected || this.connected.ws.readyState !== WebSocket.OPEN) {
      throw new RequestError(409, 'No Browser Agent connected');
    }
    const last = this.cooldowns.get(url);
    if (last !== undefined && this.now() - last < this.cooldownMs) {
      throw new RequestError(429, 'Wait 15 seconds before sending this Job again');
    }
  }

  sendApply(url: string, payload: { job: Record<string, unknown> }) {
    this.assertCanApply(url);
    const now = this.now();
    const sentAt = new Date(now).toISOString();
    this.connected!.ws.send(JSON.stringify({ type: 'apply', sentAt, job: payload.job }));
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
    if (this.handshake) {
      clearTimeout(this.handshake.timer);
      const ws = this.handshake.ws;
      this.handshake = null;
      ws.terminate();
    }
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
    if (!this.connected) return;
    if (!this.connected.isAlive) {
      this.connected.ws.terminate();
      return;
    }
    this.connected.isAlive = false;
    this.connected.ws.ping();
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

  private clearHandshake(ws?: WebSocket) {
    if (!this.handshake || (ws && this.handshake.ws !== ws)) return;
    clearTimeout(this.handshake.timer);
    this.handshake = null;
  }

  private onConnection(ws: WebSocket) {
    ws.on('error', () => {
      if (this.handshake?.ws === ws) {
        this.clearHandshake(ws);
        this.broadcast();
      } else if (this.connected?.ws === ws) {
        this.connected = null;
        this.broadcast();
      }
      ws.terminate();
    });

    ws.on('pong', () => {
      if (this.connected?.ws === ws) this.connected.isAlive = true;
    });

    ws.on('close', () => {
      if (this.handshake?.ws === ws) {
        this.clearHandshake(ws);
        this.broadcast();
      } else if (this.connected?.ws === ws) {
        this.connected = null;
        this.broadcast();
      }
    });

    ws.on('message', raw => {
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
      if (this.connected?.ws === ws) return;

      if (msg.type === 'auth') {
        void this.handleTokenAuth(ws, msg).catch(() => {
          sendWs(ws, { type: 'auth:error', reason: 'Could not load candidate context' });
          ws.close();
        });
      } else if (msg.type === 'auth:request') {
        this.handleAuthRequest(ws, msg);
      } else if (msg.type === 'auth:verify') {
        void this.handleAuthVerify(ws, msg).catch(() => {
          sendWs(ws, { type: 'auth:error', reason: 'Could not load candidate context' });
          ws.close();
        });
      } else {
        sendWs(ws, { type: 'auth:error', reason: 'Authentication required' });
        ws.close();
      }
    });
  }

  private async handleTokenAuth(ws: WebSocket, msg: Record<string, unknown>) {
    const token = typeof msg.token === 'string' ? msg.token : '';
    const stored = this.verifyToken(token);
    if (!stored) {
      sendWs(ws, { type: 'auth:error', reason: 'Invalid or expired token' });
      ws.close();
      return;
    }
    const { profile, preferences } = await this.loadCandidateContext();
    if (this.closed || ws.readyState !== WebSocket.OPEN) return;
    const stillValid = this.verifyToken(token);
    if (!stillValid) {
      sendWs(ws, { type: 'auth:error', reason: 'Invalid or expired token' });
      ws.close();
      return;
    }
    if (this.handshake) {
      const oldHandshake = this.handshake.ws;
      this.clearHandshake();
      oldHandshake.close();
    }
    if (this.connected && this.connected.ws !== ws) {
      const oldConnected = this.connected.ws;
      this.connected = null;
      oldConnected.close();
    }
    const name = normalizeName(msg.name) ?? stillValid.name;
    this.connected = { ws, name, connectedAt: new Date(this.now()).toISOString(), isAlive: true };
    sendWs(ws, { type: 'auth:ok', expiresAt: stillValid.expiresAt, profile, preferences });
    this.broadcast();
  }

  private handleAuthRequest(ws: WebSocket, msg: Record<string, unknown>) {
    if (this.connected && this.connected.ws.readyState === WebSocket.OPEN) {
      sendWs(ws, { type: 'auth:error', reason: 'An agent is already connected' });
      ws.close();
      return;
    }
    if (this.handshake) {
      const stale = this.handshake.ws.readyState !== WebSocket.OPEN || this.handshake.expiresAtMs <= this.now();
      if (!stale && this.handshake.ws !== ws) {
        sendWs(ws, { type: 'auth:error', reason: 'Handshake already in progress' });
        ws.close();
        return;
      }
      const oldWs = this.handshake.ws;
      this.clearHandshake();
      if (oldWs !== ws) oldWs.close();
    }
    const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAtMs = this.now() + this.otpTtlMs;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const name = normalizeName(msg.name);
    const timer = setTimeout(() => {
      if (this.handshake?.ws !== ws) return;
      this.clearHandshake(ws);
      sendWs(ws, { type: 'auth:error', reason: 'OTP expired', attemptsRemaining: 0 });
      ws.close();
      this.broadcast();
    }, this.otpTtlMs);
    timer.unref();
    this.handshake = { ws, otp, name, expiresAt, expiresAtMs, attemptsRemaining: 5, timer };
    sendWs(ws, { type: 'auth:otp_required', expiresAt });
    this.broadcast();
  }

  private async handleAuthVerify(ws: WebSocket, msg: Record<string, unknown>) {
    if (!this.handshake || this.handshake.ws !== ws) {
      sendWs(ws, { type: 'auth:error', reason: 'No active handshake on this connection' });
      ws.close();
      return;
    }
    if (this.now() >= this.handshake.expiresAtMs) {
      this.clearHandshake(ws);
      sendWs(ws, { type: 'auth:error', reason: 'OTP expired', attemptsRemaining: 0 });
      ws.close();
      this.broadcast();
      return;
    }
    const otp = typeof msg.otp === 'string' ? msg.otp.trim() : '';
    if (!safeEqual(otp, this.handshake.otp)) {
      this.handshake.attemptsRemaining -= 1;
      const attemptsRemaining = this.handshake.attemptsRemaining;
      if (attemptsRemaining <= 0) {
        this.clearHandshake(ws);
        sendWs(ws, { type: 'auth:error', reason: 'Too many failed attempts', attemptsRemaining: 0 });
        ws.close();
        this.broadcast();
      } else {
        sendWs(ws, { type: 'auth:error', reason: 'Invalid OTP', attemptsRemaining });
      }
      return;
    }
    const name = this.handshake.name;
    this.clearHandshake(ws);
    const { profile, preferences } = await this.loadCandidateContext();
    if (this.closed || ws.readyState !== WebSocket.OPEN) {
      this.broadcast();
      return;
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(this.now() + this.tokenTtlMs).toISOString();
    const stored: StoredAuth = { tokenHash: sha256(token), expiresAt, name };
    this.db.prepare(`INSERT INTO system_settings (key, value) VALUES ('agentAuth', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(stored));
    this.connected = { ws, name, connectedAt: new Date(this.now()).toISOString(), isAlive: true };
    sendWs(ws, { type: 'auth:ok', token, expiresAt, profile, preferences });
    this.broadcast();
  }
}
