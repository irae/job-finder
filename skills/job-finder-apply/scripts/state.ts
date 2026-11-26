import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';

export type StoredToken = {
  token: string;
  expiresAt: string;
  url?: string;
  name?: string | null;
};

export type ControlEndpoint =
  | { kind: 'unix'; path: string }
  | { kind: 'tcp'; host: string; port: number };

export type BridgeMeta = {
  pid: number;
  control: ControlEndpoint;
  url: string;
  startedAt: string;
};

export type SkillConfig = {
  url?: string;
};

export function resolveStateDir(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir = homedir(),
): string {
  const override = env.JOB_FINDER_APPLY_DIR?.trim();
  if (override) return override;
  if (platform === 'darwin') {
    return posix.join(homeDir, 'Library', 'Application Support', 'job-finder-apply');
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    return localAppData
      ? win32.join(localAppData, 'job-finder-apply')
      : win32.join(homeDir, 'AppData', 'Local', 'job-finder-apply');
  }
  const xdg = env.XDG_DATA_HOME?.trim();
  return xdg
    ? posix.join(xdg, 'job-finder-apply')
    : posix.join(homeDir, '.local', 'share', 'job-finder-apply');
}

export function normalizeBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported Job Finder URL protocol: ${parsed.protocol}`);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function configPath(stateDir: string): string {
  return join(stateDir, 'config.json');
}

export function browserProfileDir(stateDir: string): string {
  return join(stateDir, 'browser-profile');
}

export function readConfig(stateDir: string): SkillConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath(stateDir), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    if (typeof record.url === 'string' && record.url.trim()) {
      try {
        return { url: normalizeBaseUrl(record.url) };
      } catch {
        return {};
      }
    }
    return {};
  } catch {
    return {};
  }
}

export function writeConfig(stateDir: string, config: SkillConfig) {
  const next: SkillConfig = {};
  if (typeof config.url === 'string' && config.url.trim()) {
    next.url = normalizeBaseUrl(config.url);
  }
  writeFileAtomic(configPath(stateDir), `${JSON.stringify(next, null, 2)}\n`, 0o600);
}

export function resolveBaseUrl(
  cliUrl?: string,
  env: Record<string, string | undefined> = process.env,
  stateDir?: string,
): string {
  const explicit = cliUrl?.trim() || env.JOB_FINDER_URL?.trim();
  if (explicit) return normalizeBaseUrl(explicit);
  if (stateDir) {
    const saved = readConfig(stateDir).url;
    if (saved) return saved;
  }
  return normalizeBaseUrl('http://127.0.0.1:3000');
}

export function toAgentWsUrl(baseUrl: string): string {
  const parsed = new URL(resolveBaseUrl(baseUrl));
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const basePath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${basePath}/api/agent/ws`;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function resolveAuthFilePath(
  stateDir: string,
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
): string {
  const explicit = env.JOB_FINDER_AUTH_FILE?.trim();
  if (explicit) return explicit;
  const localAuth = join(cwd, '.auth');
  if (existsSync(localAuth)) return localAuth;
  return join(stateDir, 'token.json');
}

export function ensurePrivateDir(dirPath: string) {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(dirPath, 0o700);
}

export function writeFileAtomic(targetPath: string, content: string | Uint8Array, mode = 0o600) {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tempPath = `${targetPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tempPath, content, { mode });
  if (process.platform !== 'win32') chmodSync(tempPath, mode);
  renameSync(tempPath, targetPath);
}

export function readStoredToken(authPath: string, expectedUrl?: string): StoredToken | null {
  try {
    const parsed = JSON.parse(readFileSync(authPath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.token !== 'string' || !record.token || typeof record.expiresAt !== 'string') {
      return null;
    }
    const stored: StoredToken = {
      token: record.token,
      expiresAt: record.expiresAt,
      ...(typeof record.url === 'string' ? { url: record.url } : {}),
      ...(record.name === null || typeof record.name === 'string' ? { name: record.name } : {}),
    };
    if (expectedUrl !== undefined) {
      if (!stored.url) return null;
      if (normalizeBaseUrl(stored.url) !== normalizeBaseUrl(expectedUrl)) return null;
    }
    return stored;
  } catch {
    return null;
  }
}

export function writeStoredToken(authPath: string, data: StoredToken) {
  writeFileAtomic(authPath, `${JSON.stringify(data, null, 2)}\n`, 0o600);
}

export function deleteStoredToken(authPath: string) {
  rmSync(authPath, { force: true });
}

export function ensureStateDirs(stateDir: string) {
  ensurePrivateDir(stateDir);
  ensurePrivateDir(join(stateDir, 'queue'));
  ensurePrivateDir(join(stateDir, 'tabs'));
  ensurePrivateDir(join(stateDir, 'candidate'));
  ensurePrivateDir(browserProfileDir(stateDir));
}

export function listQueueFiles(stateDir: string): string[] {
  const queueDir = join(stateDir, 'queue');
  if (!existsSync(queueDir)) return [];
  return readdirSync(queueDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => entry.name)
    .sort();
}

export function slugifyJob(job: Record<string, unknown>): string {
  const raw = [job.company, job.title]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join(' ') || (typeof job.id === 'string' ? job.id : '');
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return slug || 'job';
}

export function bridgeMetaPath(stateDir: string): string {
  return join(stateDir, 'bridge.json');
}

export function bridgeLogPath(stateDir: string): string {
  return join(stateDir, 'bridge.log');
}

export function readBridgeMeta(stateDir: string): BridgeMeta | null {
  try {
    const parsed = JSON.parse(readFileSync(bridgeMetaPath(stateDir), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.pid !== 'number' || typeof rec.url !== 'string' || !rec.control || typeof rec.control !== 'object') {
      return null;
    }
    return rec as BridgeMeta;
  } catch {
    return null;
  }
}
