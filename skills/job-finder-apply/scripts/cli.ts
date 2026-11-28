import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  watch,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bridgeLogPath,
  bridgeMetaPath,
  browserProfileDir,
  candidateDir,
  candidateListChanged,
  ensurePrivateDir,
  ensureStateDirs,
  listQueueFiles,
  normalizeBaseUrl,
  parseCandidateList,
  planCandidateFiles,
  pruneCandidateDir,
  readBridgeMeta,
  readStoredToken,
  resolveAuthFilePath,
  resolveBaseUrl,
  resolveStateDir,
  writeCandidateManifest,
  writeFileAtomic,
  type BridgeMeta,
} from './state.ts';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const bridgeScriptPath = join(scriptsDir, 'bridge.ts');

function parseCli(argv: string[]) {
  const positionals: string[] = [];
  let url: string | undefined;
  let name: string | undefined;
  let stateDir: string | undefined;
  let timeoutMs: number | undefined;
  let offset: number | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--url' && argv[i + 1]) url = argv[++i];
    else if (arg === '--name' && argv[i + 1]) name = argv[++i];
    else if (arg === '--state-dir' && argv[i + 1]) stateDir = argv[++i];
    else if (arg === '--timeout' && argv[i + 1]) timeoutMs = Number(argv[++i]);
    else if (arg === '--offset' && argv[i + 1]) offset = Number(argv[++i]);
    else positionals.push(arg);
  }
  return { command: positionals[0], args: positionals.slice(1), url, name, stateDir, timeoutMs, offset };
}

function controlRequest(
  meta: BridgeMeta,
  method: 'GET' | 'POST',
  path: string,
  payload?: unknown,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  return new Promise((resolveReq, rejectReq) => {
    const data = payload !== undefined ? JSON.stringify(payload) : undefined;
    const req = httpRequest(
      meta.control.kind === 'unix'
        ? {
            socketPath: meta.control.path,
            path,
            method,
            agent: false,
            headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : undefined,
          }
        : {
            hostname: meta.control.host,
            port: meta.control.port,
            path,
            method,
            agent: false,
            headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : undefined,
          },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          try {
            const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
            resolveReq({ statusCode: res.statusCode ?? 500, body });
          } catch {
            resolveReq({ statusCode: res.statusCode ?? 500, body: { raw: text } });
          }
        });
      },
    );
    req.setTimeout(15_000, () => req.destroy(new Error('Bridge control request timed out')));
    req.on('error', rejectReq);
    if (data) req.write(data);
    req.end();
  });
}

async function queryRunningBridge(stateDir: string): Promise<{ meta: BridgeMeta; status: Record<string, unknown> } | null> {
  const meta = readBridgeMeta(stateDir);
  if (!meta) return null;
  try {
    const res = await controlRequest(meta, 'GET', '/status');
    if (res.statusCode === 200) return { meta, status: res.body };
  } catch {}
  return null;
}

function printJson(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function requireValidToken(authPath: string, baseUrl: string): string {
  const stored = readStoredToken(authPath);
  if (!stored) {
    throw new Error(`No saved auth token at ${authPath}. Run "start" and complete OTP pairing first.`);
  }
  const targetUrl = normalizeBaseUrl(baseUrl);
  let storedUrl: string | null = null;
  if (stored.url) {
    try { storedUrl = normalizeBaseUrl(stored.url); } catch { storedUrl = null; }
  }
  if (!storedUrl || storedUrl !== targetUrl) {
    throw new Error(`Saved auth token is paired with ${stored.url ?? 'an unknown URL'}, not ${targetUrl}. Pair with ${targetUrl} first.`);
  }
  const expiresAtMs = Date.parse(stored.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new Error('Saved auth token is expired. Restart the bridge and complete OTP pairing.');
  }
  return stored.token;
}

async function cmdStart(stateDir: string, baseUrl: string, name?: string) {
  ensureStateDirs(stateDir);
  const existing = await queryRunningBridge(stateDir);
  if (existing) {
    printJson(existing.status);
    return;
  }
  rmSync(bridgeMetaPath(stateDir), { force: true });

  const childArgs = [bridgeScriptPath, '--url', baseUrl, '--state-dir', stateDir];
  if (name) childArgs.push('--name', name);
  const child = spawn(process.execPath, childArgs, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, JOB_FINDER_APPLY_DIR: stateDir, JOB_FINDER_URL: baseUrl },
  });
  let childExited = false;
  child.once('exit', () => { childExited = true; });
  child.unref();

  const deadline = Date.now() + 10_000;
  let lastStatus: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    const running = await queryRunningBridge(stateDir);
    if (running) {
      lastStatus = running.status;
      if (running.status.status !== 'connecting') {
        printJson(running.status);
        if (running.status.status === 'disconnected') process.exitCode = 1;
        return;
      }
    } else if (childExited) {
      break;
    }
    await new Promise(r => setTimeout(r, 50));
  }
  if (lastStatus) {
    printJson(lastStatus);
    process.exitCode = 1;
    return;
  }
  throw new Error(childExited ? 'Bridge exited before becoming ready' : 'Bridge did not become ready within 10 seconds');
}

async function cmdStatus(stateDir: string, baseUrl: string) {
  const running = await queryRunningBridge(stateDir);
  if (running) {
    printJson(running.status);
    return;
  }
  printJson({
    status: 'stopped',
    url: baseUrl,
    stateDir,
    browserProfileDir: browserProfileDir(stateDir),
    queue: listQueueFiles(stateDir),
  });
}

async function cmdStop(stateDir: string) {
  const running = await queryRunningBridge(stateDir);
  if (running) {
    try { await controlRequest(running.meta, 'POST', '/stop'); } catch {}
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline && existsSync(bridgeMetaPath(stateDir))) {
      await new Promise(r => setTimeout(r, 40));
    }
  } else {
    rmSync(bridgeMetaPath(stateDir), { force: true });
  }
  printJson({ ok: true });
}

async function cmdOtp(stateDir: string, code?: string) {
  if (!code || !code.trim()) throw new Error('Usage: cli.ts otp <6-digit-code>');
  const running = await queryRunningBridge(stateDir);
  if (!running) throw new Error('Bridge is not running. Run "start" first.');
  const res = await controlRequest(running.meta, 'POST', '/otp', { otp: code.trim() });
  printJson(res.body);
  if (res.statusCode < 200 || res.statusCode >= 300 || res.body.ok !== true) {
    process.exitCode = 1;
  }
}

async function cmdWait(stateDir: string, timeoutMs?: number, initialOffset?: number) {
  ensureStateDirs(stateDir);
  const logPath = bridgeLogPath(stateDir);
  appendFileSync(logPath, '', { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(logPath, 0o600);
  const currentSize = statSync(logPath).size;
  let offset = initialOffset !== undefined && Number.isFinite(initialOffset) && initialOffset >= 0
    ? Math.min(initialOffset, currentSize)
    : currentSize;
  let remainder = '';

  await new Promise<void>((resolveWait, rejectWait) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const watcher = watch(logPath, () => {
      drain();
    });
    const poll = setInterval(() => {
      drain();
    }, 100);

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      watcher.close();
      if (err) rejectWait(err);
      else resolveWait();
    };

    const drain = () => {
      if (settled) return;
      let size: number;
      try { size = statSync(logPath).size; } catch { return; }
      if (size < offset) offset = 0;
      if (size === offset) return;
      const length = size - offset;
      const buf = Buffer.alloc(length);
      const fd = openSync(logPath, 'r');
      try { readSync(fd, buf, 0, length, offset); } finally { closeSync(fd); }
      offset = size;

      const text = remainder + buf.toString('utf8');
      const lines = text.split('\n');
      remainder = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as { event?: unknown };
          if (parsed.event === 'apply') {
            process.stdout.write(`${trimmed}\n`);
            finish();
            return;
          }
        } catch {}
      }
    };

    watcher.on('error', err => finish(err instanceof Error ? err : new Error(String(err))));
    if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => finish(new Error('Timed out waiting for Apply payload')), timeoutMs);
    }
    drain();
  });
}

function cmdClaim(stateDir: string, fileArg?: string) {
  if (!fileArg || !fileArg.trim()) throw new Error('Usage: cli.ts claim <filename>');
  ensureStateDirs(stateDir);
  const queueDir = resolve(stateDir, 'queue');
  const candidate = fileArg.includes('/') || fileArg.includes('\\')
    ? resolve(fileArg)
    : resolve(queueDir, fileArg);
  if (dirname(candidate) !== queueDir || !basename(candidate).endsWith('.json')) {
    throw new Error(`File must be a .json file inside ${queueDir}`);
  }
  if (!existsSync(candidate)) {
    throw new Error(`Queued file not found: ${basename(candidate)}`);
  }
  const filename = basename(candidate);
  const tabId = randomBytes(6).toString('hex');
  const tabDir = join(stateDir, 'tabs', tabId);
  ensurePrivateDir(tabDir);
  const destPath = join(tabDir, filename);
  renameSync(candidate, destPath);
  let list: unknown;
  try { list = (JSON.parse(readFileSync(destPath, 'utf8')) as { candidate?: unknown }).candidate; } catch {}
  printJson({ tabId, file: filename, path: destPath, candidateChanged: candidateListChanged(stateDir, list) });
}

async function cmdSync(stateDir: string, baseUrl: string, authPath: string) {
  ensureStateDirs(stateDir);
  const token = requireValidToken(authPath, baseUrl);
  const headers = { authorization: `Bearer ${token}` };
  const listRes = await fetch(`${baseUrl}/api/agent/candidate-files`, { headers });
  if (!listRes.ok) {
    const body = await listRes.text();
    throw new Error(`Failed to list Candidate files (${listRes.status}): ${body}`);
  }
  const list = parseCandidateList(((await listRes.json()) as { files?: unknown }).files);
  if (!list) throw new Error('Job Finder returned an invalid Candidate list');
  const planned = planCandidateFiles(stateDir, list);
  const downloads: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const entry of planned) {
    const dlRes = await fetch(`${baseUrl}${entry.url}`, { headers });
    if (!dlRes.ok) {
      const body = await dlRes.text();
      throw new Error(`Failed to download ${entry.name} (${dlRes.status}): ${body}`);
    }
    downloads.push({ path: entry.path, bytes: new Uint8Array(await dlRes.arrayBuffer()) });
  }
  for (const { path, bytes } of downloads) {
    ensurePrivateDir(dirname(path));
    writeFileAtomic(path, bytes, 0o600);
  }
  pruneCandidateDir(stateDir, planned.map(entry => entry.path));
  writeCandidateManifest(stateDir, planned);
  const inUse = (kind: 'profile' | 'preferences') => planned.find(entry => entry.kind === kind && entry.inUse)?.path ?? null;
  printJson({
    dir: candidateDir(stateDir),
    inUse: { profile: inUse('profile'), preferences: inUse('preferences') },
    files: planned.map(({ type, kind, name, inUse: used, path }) => ({ type, kind, name, inUse: used, path })),
  });
}

async function cmdProof(baseUrl: string, authPath: string, jobId?: string, proofFile?: string) {
  if (!jobId || !proofFile) throw new Error('Usage: cli.ts proof <jobId> <proof.json>');
  const token = requireValidToken(authPath, baseUrl);
  const raw = readFileSync(proofFile, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Proof file must contain a JSON object');
  }
  const res = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(jobId)}/apply-proof`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(parsed),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Apply Proof failed (${res.status}): ${text}`);
  }
  process.stdout.write(`${text.trim()}\n`);
}

async function main() {
  const cli = parseCli(process.argv.slice(2));
  const env = cli.stateDir ? { ...process.env, JOB_FINDER_APPLY_DIR: cli.stateDir } : process.env;
  const stateDir = resolveStateDir(env);
  const baseUrl = resolveBaseUrl(cli.url, env, stateDir);
  const authPath = resolveAuthFilePath(stateDir, env);

  switch (cli.command) {
    case 'start':
      await cmdStart(stateDir, baseUrl, cli.name);
      return;
    case 'status':
      await cmdStatus(stateDir, baseUrl);
      return;
    case 'stop':
      await cmdStop(stateDir);
      return;
    case 'otp':
      await cmdOtp(stateDir, cli.args[0]);
      return;
    case 'wait':
      await cmdWait(stateDir, cli.timeoutMs, cli.offset);
      return;
    case 'claim':
      cmdClaim(stateDir, cli.args[0]);
      return;
    case 'sync':
      await cmdSync(stateDir, baseUrl, authPath);
      return;
    case 'proof':
      await cmdProof(baseUrl, authPath, cli.args[0], cli.args[1]);
      return;
    default:
      process.stderr.write(
        'Usage: node cli.ts <start|status|stop|otp <code>|wait|claim <file>|sync|proof <jobId> <json>> [--url <url>] [--name <name>] [--state-dir <dir>]\n',
      );
      process.exit(1);
  }
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
