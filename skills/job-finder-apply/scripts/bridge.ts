import { appendFileSync, chmodSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  bridgeLogPath,
  bridgeMetaPath,
  browserProfileDir,
  deleteStoredToken,
  ensureStateDirs,
  listQueueFiles,
  readBridgeMeta,
  readStoredToken,
  resolveAuthFilePath,
  resolveBaseUrl,
  resolveStateDir,
  slugifyJob,
  toAgentWsUrl,
  writeConfig,
  writeFileAtomic,
  writeStoredToken,
  type ControlEndpoint,
} from './state.ts';

type BridgeStatus = 'connecting' | 'handshake' | 'connected' | 'disconnected';
type OtpResult =
  | { ok: true; status: 'connected'; expiresAt: string; profile: string | null; preferences: string | null }
  | { ok: false; error: string; attemptsRemaining: number | null };

function parseArgs(argv: string[]) {
  let url: string | undefined;
  let name: string | undefined;
  let stateDir: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) url = argv[++i];
    else if (arg === '--name' && argv[i + 1]) name = argv[++i];
    else if (arg === '--state-dir' && argv[i + 1]) stateDir = argv[++i];
  }
  return { url, name, stateDir };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object');
  }
  return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown) {
  res.writeHead(statusCode, { 'content-type': 'application/json', connection: 'close' });
  res.end(`${JSON.stringify(body)}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = args.stateDir ? { ...process.env, JOB_FINDER_APPLY_DIR: args.stateDir } : process.env;
  const stateDir = resolveStateDir(env);
  const baseUrl = resolveBaseUrl(args.url, env, stateDir);
  const wsUrl = toAgentWsUrl(baseUrl);
  const authPath = resolveAuthFilePath(stateDir, env);
  const profileDir = browserProfileDir(stateDir);
  const name = (args.name ?? env.JOB_FINDER_AGENT_NAME ?? '').trim() || null;

  ensureStateDirs(stateDir);
  const logPath = bridgeLogPath(stateDir);
  const metaPath = bridgeMetaPath(stateDir);

  let status: BridgeStatus = 'connecting';
  let ws: WebSocket | null = null;
  let authMode: 'token' | 'handshake' | null = null;
  let expiresAt: string | null = null;
  let connectedAt: string | null = null;
  let profile: string | null = null;
  let preferences: string | null = null;
  let lastError: string | null = null;
  let attemptsRemaining: number | null = null;
  let retryWithHandshake = false;
  let wasConnected = false;
  let reconnectDelayMs = 500;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let stopping = false;
  let controlEndpoint: ControlEndpoint | null = null;
  let pendingOtp: ((result: OtpResult) => void) | null = null;

  const appendLog = (entry: Record<string, unknown>) => {
    appendFileSync(logPath, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(logPath, 0o600);
  };

  const resolvePendingOtp = (result: OtpResult) => {
    const resolve = pendingOtp;
    pendingOtp = null;
    if (resolve) resolve(result);
  };

  const connect = () => {
    if (stopping) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    status = 'connecting';
    lastError = null;
    const socket = new WebSocket(wsUrl);
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws !== socket) return;
      const stored = readStoredToken(authPath, baseUrl);
      const validStored = stored && Number.isFinite(Date.parse(stored.expiresAt)) && Date.parse(stored.expiresAt) > Date.now();
      if (validStored) {
        authMode = 'token';
        socket.send(JSON.stringify({ type: 'auth', token: stored.token, ...(name ? { name } : {}) }));
      } else if (wasConnected) {
        if (stored) deleteStoredToken(authPath);
        wasConnected = false;
        lastError = 'Saved auth token expired or no longer matches target URL';
        socket.close();
      } else {
        authMode = 'handshake';
        socket.send(JSON.stringify({ type: 'auth:request', ...(name ? { name } : {}) }));
      }
    });

    socket.addEventListener('message', event => {
      if (ws !== socket) return;
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(String(event.data)) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === 'auth:otp_required') {
        status = 'handshake';
        expiresAt = typeof msg.expiresAt === 'string' ? msg.expiresAt : null;
        attemptsRemaining = 5;
        lastError = null;
        appendLog({ event: 'handshake', expiresAt });
        return;
      }

      if (msg.type === 'auth:ok') {
        expiresAt = typeof msg.expiresAt === 'string' ? msg.expiresAt : null;
        profile = typeof msg.profile === 'string' ? msg.profile : null;
        preferences = typeof msg.preferences === 'string' ? msg.preferences : null;
        writeConfig(stateDir, { url: baseUrl });
        if (typeof msg.token === 'string' && msg.token && expiresAt) {
          writeStoredToken(authPath, { token: msg.token, expiresAt, url: baseUrl, name });
        }
        status = 'connected';
        wasConnected = true;
        reconnectDelayMs = 500;
        connectedAt = new Date().toISOString();
        lastError = null;
        attemptsRemaining = null;
        appendLog({ event: 'connected', expiresAt });
        resolvePendingOtp({ ok: true, status: 'connected', expiresAt: expiresAt ?? '', profile, preferences });
        return;
      }

      if (msg.type === 'auth:error') {
        const reason = typeof msg.reason === 'string' ? msg.reason : 'Authentication failed';
        attemptsRemaining = typeof msg.attemptsRemaining === 'number' ? msg.attemptsRemaining : null;
        lastError = reason;
        if (authMode === 'token') {
          deleteStoredToken(authPath);
          if (wasConnected) {
            wasConnected = false;
          } else {
            retryWithHandshake = true;
          }
        }
        appendLog({ event: 'auth_error', reason, attemptsRemaining });
        resolvePendingOtp({ ok: false, error: reason, attemptsRemaining });
        return;
      }

      if (msg.type === 'apply') {
        const job = msg.job && typeof msg.job === 'object' && !Array.isArray(msg.job)
          ? (msg.job as Record<string, unknown>)
          : {};
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `${stamp}-${slugifyJob(job)}.json`;
        writeFileAtomic(join(stateDir, 'queue', filename), `${JSON.stringify(msg, null, 2)}\n`);
        const queue = listQueueFiles(stateDir);
        appendLog({
          event: 'apply',
          file: filename,
          jobId: typeof job.id === 'string' ? job.id : null,
          title: typeof job.title === 'string' ? job.title : null,
          queue,
        });
      }
    });

    socket.addEventListener('error', () => {
      if (ws !== socket) return;
      lastError = lastError ?? 'WebSocket connection error';
    });

    socket.addEventListener('close', () => {
      if (ws !== socket) return;
      ws = null;
      resolvePendingOtp({ ok: false, error: lastError ?? 'WebSocket closed', attemptsRemaining: 0 });
      if (stopping) return;
      if (retryWithHandshake) {
        retryWithHandshake = false;
        connect();
        return;
      }
      if (wasConnected) {
        status = 'connecting';
        const delay = reconnectDelayMs;
        reconnectDelayMs = Math.min(reconnectDelayMs * 2, 5000);
        reconnectTimer = setTimeout(connect, delay);
        return;
      }
      status = 'disconnected';
      appendLog({ event: 'disconnected', reason: lastError });
      void shutdown();
    });
  };

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = reqUrl.pathname;
    if (req.method === 'GET' && pathname === '/status') {
      const includeContext = reqUrl.searchParams.get('context') === '1' && status === 'connected';
      sendJson(res, 200, {
        status,
        url: baseUrl,
        stateDir,
        browserProfileDir: profileDir,
        name,
        pid: process.pid,
        expiresAt,
        connectedAt,
        lastError,
        attemptsRemaining,
        queue: listQueueFiles(stateDir),
        ...(includeContext ? { profile, preferences } : {}),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/otp') {
      try {
        const body = await readJsonBody(req);
        const otp = typeof body.otp === 'string' ? body.otp.trim() : '';
        if (!otp) {
          sendJson(res, 400, { ok: false, error: 'Missing otp' });
          return;
        }
        if (status !== 'handshake' || !ws || ws.readyState !== WebSocket.OPEN) {
          sendJson(res, 409, { ok: false, error: `Bridge is not in handshake state (current: ${status})` });
          return;
        }
        if (pendingOtp) {
          sendJson(res, 409, { ok: false, error: 'OTP verification already in progress' });
          return;
        }
        const result = await new Promise<OtpResult>(resolve => {
          const timer = setTimeout(() => {
            if (pendingOtp === onResult) {
              pendingOtp = null;
              resolve({ ok: false, error: 'Timed out waiting for OTP verification', attemptsRemaining });
            }
          }, 10_000);
          const onResult = (outcome: OtpResult) => {
            clearTimeout(timer);
            resolve(outcome);
          };
          pendingOtp = onResult;
          ws!.send(JSON.stringify({ type: 'auth:verify', otp }));
        });
        sendJson(res, result.ok ? 200 : 400, result);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/stop') {
      sendJson(res, 200, { ok: true });
      void shutdown();
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  const cleanup = () => {
    const current = readBridgeMeta(stateDir);
    if (!current || current.pid === process.pid) {
      rmSync(metaPath, { force: true });
      if (controlEndpoint?.kind === 'unix') rmSync(controlEndpoint.path, { force: true });
    }
  };

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
    }
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    cleanup();
    process.exit(0);
  };

  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });

  const sockPath = join(stateDir, 'bridge.sock');
  const useUnix = process.platform !== 'win32' && Buffer.byteLength(sockPath) < 100;
  if (useUnix) {
    rmSync(sockPath, { force: true });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(sockPath, () => resolve());
    });
    try { chmodSync(sockPath, 0o600); } catch {}
    controlEndpoint = { kind: 'unix', path: sockPath };
  } else {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    controlEndpoint = { kind: 'tcp', host: '127.0.0.1', port: addr.port };
  }

  writeFileAtomic(metaPath, `${JSON.stringify({
    pid: process.pid,
    control: controlEndpoint,
    url: baseUrl,
    startedAt: new Date().toISOString(),
  }, null, 2)}\n`, 0o600);

  connect();
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
