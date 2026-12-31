import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  candidateDir, ensurePrivateDir, ensureStateDirs, normalizeBaseUrl, parseCandidateList,
  planCandidateFiles, pruneCandidateDir, readStoredToken, resolveAuthFilePath,
  resolveBaseUrl, resolveStateDir, toAgentWsUrl, writeCandidateManifest,
  writeConfig, writeFileAtomic, writeStoredToken,
} from './state.ts';

const cli = process.argv.slice(2);
const command = cli.shift();
const valueAfter = (flag: string) => { const i = cli.indexOf(flag); return i >= 0 ? cli[i + 1] : undefined; };
const stateDir = resolveStateDir(process.env);
const baseUrl = resolveBaseUrl(valueAfter('--url'), process.env, stateDir);
const authPath = resolveAuthFilePath(stateDir);
const scriptsDir = dirname(fileURLToPath(import.meta.url));

function output(value: unknown) { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }
function token() {
  const stored = readStoredToken(authPath);
  if (!stored || Date.parse(stored.expiresAt) <= Date.now()) throw new Error(`No valid saved Bearer token at ${authPath}. Pair first.`);
  if (!stored.url || normalizeBaseUrl(stored.url) !== normalizeBaseUrl(baseUrl)) throw new Error(`Saved token is paired with ${stored.url ?? 'an unknown URL'}, not ${baseUrl}.`);
  return stored;
}
async function request(path: string, options: RequestInit = {}) {
  const saved = token();
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers: { authorization: `Bearer ${saved.token}`, ...(options.headers ?? {}) } });
  const text = await response.text();
  if (!response.ok) throw new Error(`Job Finder request failed (${response.status}): ${text}`);
  return text;
}
function jsonFile(path: string) {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
  return value;
}
async function pair(pairingToken: string) {
  if (!pairingToken) throw new Error('Usage: pair <pairingToken> [--url <url>] [--name <name>]');
  ensureStateDirs(stateDir);
  const url = normalizeBaseUrl(baseUrl);
  const name = valueAfter('--name') ?? process.env.JOB_FINDER_AGENT_NAME;
  const response = await fetch(`${url}/api/agent/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pairingToken, ...(name ? { name } : {}) }) });
  const body = await response.json() as { token?: string; expiresAt?: string; error?: string };
  if (!response.ok || !body.token || !body.expiresAt) throw new Error(body.error ?? `Pairing failed (${response.status})`);
  writeConfig(stateDir, { url });
  writeStoredToken(authPath, { token: body.token, expiresAt: body.expiresAt, url, name: name ?? null });
  output({ ok: true, expiresAt: body.expiresAt, url });
}
const restReference = `# Browser Agent REST API

Use Authorization: Bearer <token> on every protected endpoint. JSON request bodies require Content-Type: application/json. Pair once with the five-minute token; the returned Bearer token lasts 12 hours.

- POST /api/agent/pair — { pairingToken, name? } → { token, expiresAt } (pairing is public).
- GET /api/agent/pending[?includeAcknowledged=1] → { jobs: JobDetail[], candidate: CandidateEntry[] }; default includes apply-clicked, option also includes agent-acknowledged.
- WebSocket authentication prints one JSON line {"type":"connected","expiresAt":"…","url":"…"} before any apply lines.
- POST /api/agent/jobs/:id/ack → { id, applied: agent-acknowledged }.
- POST /api/agent/jobs/:id/blocker body { blocker, reason? } → Job with applyBlocker, archived and closed state. Values: job-not-found, job-unavailable, job-closed, candidate-ineligible, other (other requires reason). The first three also mark the Job Closed; Starred and Applied Closed Jobs stay un-archived.
- GET /api/agent/answers?limit=50&skip=0 → { answers, total, hasMore } (limit 1–200, skip ≥0).
- POST /api/agent/jobs/:id/answers body { host?, answers: [{ question, answer, field? }] } → { id, saved, capturedAt }.
- GET /api/agent/candidate-files[?archived=1] → { files: CandidateEntry[] }.
- GET /api/agent/candidate-documents/:id → Markdown document.
- GET /api/agent/candidate-files/download?path=<name> → PDF download; never inspect its contents.
- POST /api/jobs/:id/apply-proof body { submittedAt, url, fields: { [fieldName]: submittedValue }, ... } → { id, applied: agent-confirmed, appliedAt, proofPath }. Include every non-sensitive form field in fields; blank strings are valid.
`;
type SkillManifest = { name: string; version: string; files: { path: string; sha256: string; size: number }[] };

function safeSkillPath(path: string) {
  return path.length > 0 && !path.includes('\\') && !path.includes('\0')
    && !path.split('/').some(part => !part || part === '.' || part === '..');
}

function existingFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? existingFiles(path) : entry.isFile() ? [path] : [];
  });
}

function hasGitAncestor(directory: string) {
  for (let current = realpathSync(directory); ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
  }
}

function assertSafeInstallPath(installDir: string, target: string) {
  const root = realpathSync(installDir);
  const relative = target.slice(resolve(installDir).length + 1).split(sep);
  let current = root;
  for (const part of relative.slice(0, -1)) {
    current = join(current, part);
    if (!existsSync(current)) continue;
    if (lstatSync(current).isSymbolicLink() || !realpathSync(current).startsWith(`${root}${sep}`)) {
      throw new Error('Skill install path traverses a symlink');
    }
  }
}

function pruneEmptyDirectories(directory: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) pruneEmptyDirectories(join(directory, entry.name));
  }
  if (directory !== dirname(scriptsDir) && readdirSync(directory).length === 0) rmdirSync(directory);
}

async function update() {
  ensurePrivateDir(stateDir);
  const statePath = join(stateDir, 'skill-update.json');
  let previous: { lastCheckedAt?: string; version?: string; url?: string } = {};
  try { previous = jsonFile(statePath) as typeof previous; } catch {}
  const previousVersion = typeof previous.version === 'string' ? previous.version : null;
  const url = normalizeBaseUrl(baseUrl);
  const installDir = dirname(scriptsDir);
  if (!cli.includes('--force') && hasGitAncestor(installDir)) {
    if (cli.includes('--if-stale')) {
      writeFileAtomic(statePath, `${JSON.stringify({ ...previous, lastCheckedAt: new Date().toISOString(), url }, null, 2)}\n`, 0o600);
      output({ updated: false, reason: 'git-checkout' });
      return;
    }
    throw new Error(`Refusing to update a skill inside a git checkout (${realpathSync(installDir)}). Pass --force to override.`);
  }
  if (cli.includes('--if-stale') && previous.url === url && previous.lastCheckedAt && Date.now() - Date.parse(previous.lastCheckedAt) < 24 * 60 * 60 * 1000) {
    output({ updated: false, version: previousVersion, previousVersion });
    return;
  }
  const response = await fetch(`${url}/api/agent/skill`);
  if (!response.ok) throw new Error(`Failed to fetch skill manifest (${response.status}): ${await response.text()}`);
  const manifest = await response.json() as SkillManifest;
  if (manifest.name !== 'job-finder-apply' || typeof manifest.version !== 'string' || !Array.isArray(manifest.files)) {
    throw new Error('Job Finder returned an invalid skill manifest');
  }
  const listed = new Map<string, SkillManifest['files'][number]>();
  for (const file of manifest.files) {
    if (!file || !safeSkillPath(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0 || listed.has(file.path)) {
      throw new Error('Job Finder returned an invalid skill manifest');
    }
    listed.set(file.path, file);
  }
  if (!listed.has('SKILL.md') || !listed.has('scripts/cli.ts')) throw new Error('Job Finder returned an invalid skill manifest');
  let changed = false;
  const stageDir = mkdtempSync(join(stateDir, 'skill-update-'));
  const staged = new Map<string, string>();
  try {
  for (const file of listed.values()) {
    const target = resolve(installDir, file.path);
    if (!target.startsWith(`${resolve(installDir)}${sep}`)) throw new Error('Skill manifest contains an unsafe path');
    assertSafeInstallPath(installDir, target);
    let current: Buffer | undefined;
    try { current = readFileSync(target); } catch {}
    if (current && current.length === file.size && createHash('sha256').update(current).digest('hex') === file.sha256) continue;
    const download = await fetch(`${url}/api/agent/skill/files/${file.path.split('/').map(encodeURIComponent).join('/')}`);
    if (!download.ok) throw new Error(`Failed to download skill file ${file.path} (${download.status})`);
    const content = Buffer.from(await download.arrayBuffer());
    if (content.length !== file.size || createHash('sha256').update(content).digest('hex') !== file.sha256) {
      throw new Error(`Downloaded skill file did not match its manifest: ${file.path}`);
    }
    const stagedPath = join(stageDir, file.path);
    mkdirSync(dirname(stagedPath), { recursive: true });
    writeFileSync(stagedPath, content, { mode: 0o600 });
    staged.set(file.path, stagedPath);
    changed = true;
  }
  for (const [path, stagedPath] of staged) {
    const target = resolve(installDir, path);
    assertSafeInstallPath(installDir, target);
    mkdirSync(dirname(target), { recursive: true });
    renameSync(stagedPath, target);
  }
  const wanted = new Set([...listed.keys()].map(path => resolve(installDir, path)));
  for (const existing of existingFiles(installDir)) {
    if (!wanted.has(resolve(existing))) { rmSync(existing); changed = true; }
  }
  pruneEmptyDirectories(installDir);
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
  writeFileAtomic(statePath, `${JSON.stringify({ lastCheckedAt: new Date().toISOString(), version: manifest.version, url }, null, 2)}\n`, 0o600);
  output({ updated: changed || previousVersion !== manifest.version, version: manifest.version, previousVersion });
}

async function sync() {
  ensureStateDirs(stateDir);
  const headers = { authorization: `Bearer ${token().token}` };
  const response = await fetch(`${baseUrl}/api/agent/candidate-files`, { headers });
  if (!response.ok) throw new Error(`Failed to list Candidate files (${response.status}): ${await response.text()}`);
  const entries = parseCandidateList(((await response.json()) as { files?: unknown }).files);
  if (!entries) throw new Error('Job Finder returned an invalid Candidate list');
  const planned = planCandidateFiles(stateDir, entries);
  for (const entry of planned) {
    const download = await fetch(`${baseUrl}${entry.url}`, { headers });
    if (!download.ok) throw new Error(`Failed to download ${entry.name} (${download.status}): ${await download.text()}`);
    ensurePrivateDir(dirname(entry.path));
    writeFileAtomic(entry.path, new Uint8Array(await download.arrayBuffer()), 0o600);
  }
  pruneCandidateDir(stateDir, planned.map(entry => entry.path));
  writeCandidateManifest(stateDir, planned);
  output({ dir: candidateDir(stateDir), inUse: { profile: planned.find(e => e.kind === 'profile' && e.inUse)?.path ?? null, preferences: planned.find(e => e.kind === 'preferences' && e.inUse)?.path ?? null }, files: planned.map(({ type, kind, name, inUse, path }) => ({ type, kind, name, inUse, path })) });
}
async function connectOnce(timeoutMs?: number): Promise<void> {
  const saved = token();
  const ws = new WebSocket(toAgentWsUrl(baseUrl));
  let done = false;
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => { if (done) return; done = true; if (timer) clearTimeout(timer); ws.close(); error ? reject(error) : resolve(); };
    if (timeoutMs && timeoutMs > 0) timer = setTimeout(() => finish(), timeoutMs);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token: saved.token, name: valueAfter('--name') ?? process.env.JOB_FINDER_AGENT_NAME ?? saved.name ?? undefined })));
    ws.addEventListener('message', event => {
      let message: { type?: string; expiresAt?: string };
      try { message = JSON.parse(String(event.data)) as { type?: string; expiresAt?: string }; } catch { return; }
      if (message.type === 'auth:error') { finish(new Error('WebSocket authentication failed')); return; }
      if (message.type === 'auth:ok') {
        process.stdout.write(`${JSON.stringify({ type: 'connected', expiresAt: message.expiresAt, url: baseUrl })}\n`);
        return;
      }
      if (message.type === 'apply') {
        process.stdout.write(`${JSON.stringify(message)}\n`);
        if (command === 'wait') finish();
      }
    });
    ws.addEventListener('error', () => finish(new Error('WebSocket connection failed')));
    ws.addEventListener('close', () => { if (!done && command === 'watch') finish(new Error('WebSocket disconnected')); else if (!done && !timeoutMs) finish(new Error('WebSocket disconnected')); });
  });
}
async function watch() {
  while (Date.parse(token().expiresAt) > Date.now()) {
    try { await connectOnce(); } catch (error) {
      if (Date.parse(token().expiresAt) <= Date.now()) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  throw new Error('Saved Bearer token expired; pair again');
}
async function idle() {
  let idleSeconds: number | null = null;
  let locked: boolean | null = null;
  if (process.platform === 'darwin') {
    const result = await run('ioreg', ['-c', 'IOHIDSystem']);
    const match = result.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    if (match) idleSeconds = Number(match[1]) / 1_000_000_000;
  } else if (process.platform === 'linux') {
    const idle = await run('xprintidle', []);
    if (/^\d+$/.test(idle.trim())) idleSeconds = Number(idle.trim()) / 1000;
    const lockedHint = await run('loginctl', ['show-session', 'self', '--property=LockedHint', '--value']);
    if (/^(yes|no)$/i.test(lockedHint.trim())) locked = lockedHint.trim().toLowerCase() === 'yes';
    if (idleSeconds === null) {
      const since = await run('loginctl', ['show-session', 'self', '--property=IdleSinceHintMonotonic', '--value']);
      const uptime = await run('cat', ['/proc/uptime']);
      const sinceMicros = Number(since.trim());
      const uptimeSeconds = Number(uptime.trim().split(/\s+/)[0]);
      if (Number.isFinite(sinceMicros) && sinceMicros > 0 && Number.isFinite(uptimeSeconds)) {
        idleSeconds = Math.max(0, uptimeSeconds - sinceMicros / 1_000_000);
      }
    }
  } else if (process.platform === 'win32') {
    const script = 'Add-Type @"\nusing System; using System.Runtime.InteropServices; public class Idle { [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; } [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO p); }\n"@\n$i=New-Object Idle+LASTINPUTINFO; $i.cbSize=8; [Idle]::GetLastInputInfo([ref]$i) | Out-Null; [int](([Environment]::TickCount - $i.dwTime)/1000)';
    const result = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]);
    if (/^\d+$/.test(result.trim())) idleSeconds = Number(result.trim());
  }
  output({ idleSeconds, locked, platform: process.platform });
}
function run(program: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    const child = spawn(program, args);
    let text = '';
    child.stdout?.on('data', chunk => { text += String(chunk); });
    child.on('close', () => resolve(text));
    child.on('error', () => resolve(''));
  });
}
async function main() {
  switch (command) {
    case 'pair': await pair(cli[0] ?? ''); return;
    case 'update': await update(); return;
    case 'rest': process.stdout.write(restReference); return;
    case 'pending': process.stdout.write(`${await request(`/api/agent/pending${cli.includes('--include-acknowledged') ? '?includeAcknowledged=1' : ''}`)}\n`); return;
    case 'ack': if (!cli[0]) throw new Error('Usage: ack <jobId>'); process.stdout.write(`${await request(`/api/agent/jobs/${encodeURIComponent(cli[0])}/ack`, { method: 'POST' })}\n`); return;
    case 'blocker': {
      const id = cli[0], blocker = cli[1], reason = valueAfter('--reason');
      if (!id || !blocker) throw new Error('Usage: blocker <jobId> <value> [--reason "…"]');
      process.stdout.write(`${await request(`/api/agent/jobs/${encodeURIComponent(id)}/blocker`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ blocker, ...(reason !== undefined ? { reason } : {}) })})}\n`);
      return;
    }
    case 'answers': {
      if (cli[0] === 'get') process.stdout.write(`${await request(`/api/agent/answers?limit=${encodeURIComponent(valueAfter('--limit') ?? '50')}&skip=${encodeURIComponent(valueAfter('--skip') ?? '0')}`)}\n`);
      else if (cli[0] === 'save' && cli[1] && cli[2]) process.stdout.write(`${await request(`/api/agent/jobs/${encodeURIComponent(cli[1])}/answers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(jsonFile(cli[2])) })}\n`);
      else throw new Error('Usage: answers get [--limit N] [--skip M] | answers save <jobId> <jsonFile>');
      return;
    }
    case 'sync': await sync(); return;
    case 'proof': if (!cli[0] || !cli[1]) throw new Error('Usage: proof <jobId> <proof.json>'); process.stdout.write(`${await request(`/api/jobs/${encodeURIComponent(cli[0])}/apply-proof`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(jsonFile(cli[1])) })}\n`); return;
    case 'watch': await watch(); return;
    case 'wait': await connectOnce(Number(valueAfter('--timeout')) || undefined); return;
    case 'idle': await idle(); return;
    default: throw new Error('Usage: node scripts/cli.ts <update|pair|rest|pending|ack|blocker|answers|sync|proof|watch|wait|idle>');
  }
}
main().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exit(1); });
