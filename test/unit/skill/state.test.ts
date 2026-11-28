import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  browserProfileDir,
  configPath,
  deleteStoredToken,
  ensurePrivateDir,
  ensureStateDirs,
  listQueueFiles,
  normalizeCandidateName,
  normalizeBaseUrl,
  planCandidateFiles,
  readConfig,
  readStoredToken,
  resolveAuthFilePath,
  resolveBaseUrl,
  resolveStateDir,
  slugifyJob,
  toAgentWsUrl,
  writeConfig,
  writeFileAtomic,
  writeStoredToken,
} from '../../../skills/job-finder-apply/scripts/state.ts';
import { normalizeCandidateFileName } from '../../../src/store/candidate-files.ts';

const dirs: string[] = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'jf-skill-state-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('resolveStateDir', () => {
  it('uses JOB_FINDER_APPLY_DIR override on any platform', () => {
    expect(resolveStateDir({ JOB_FINDER_APPLY_DIR: '/custom/state' }, 'linux', '/srv/user')).toBe('/custom/state');
    expect(resolveStateDir({ JOB_FINDER_APPLY_DIR: 'C:\\custom\\state' }, 'win32', 'C:\\Users\\alex')).toBe('C:\\custom\\state');
  });

  it('resolves Linux XDG_DATA_HOME and default ~/.local/share', () => {
    expect(resolveStateDir({}, 'linux', '/srv/user')).toBe('/srv/user/.local/share/job-finder-apply');
    expect(resolveStateDir({ XDG_DATA_HOME: '/srv/user/.xdg' }, 'linux', '/srv/user')).toBe('/srv/user/.xdg/job-finder-apply');
  });

  it('resolves macOS Application Support path', () => {
    expect(resolveStateDir({}, 'darwin', '/Users/alex')).toBe('/Users/alex/Library/Application Support/job-finder-apply');
  });

  it('resolves Windows LOCALAPPDATA and fallback AppData/Local path', () => {
    expect(resolveStateDir({ LOCALAPPDATA: 'C:\\Users\\alex\\Local' }, 'win32', 'C:\\Users\\alex'))
      .toBe('C:\\Users\\alex\\Local\\job-finder-apply');
    expect(resolveStateDir({}, 'win32', 'C:\\Users\\alex'))
      .toBe('C:\\Users\\alex\\AppData\\Local\\job-finder-apply');
  });
});

describe('URL resolution', () => {
  it('defaults to http://127.0.0.1:3000 and strips trailing slashes', () => {
    expect(resolveBaseUrl(undefined, {})).toBe('http://127.0.0.1:3000');
    expect(resolveBaseUrl(undefined, { JOB_FINDER_URL: 'https://jobs.example.com/' })).toBe('https://jobs.example.com');
    expect(resolveBaseUrl('http://127.0.0.1:4100///', { JOB_FINDER_URL: 'https://ignored.example.com' })).toBe('http://127.0.0.1:4100');
  });

  it('persists saved URL in stateDir/config.json with precedence --url > JOB_FINDER_URL > config.json > default', () => {
    const stateDir = makeTempDir();
    expect(readConfig(stateDir)).toEqual({});
    expect(resolveBaseUrl(undefined, {}, stateDir)).toBe('http://127.0.0.1:3000');

    writeConfig(stateDir, { url: 'https://saved.example.com:443///' });
    expect(readConfig(stateDir)).toEqual({ url: 'https://saved.example.com' });
    expect(resolveBaseUrl(undefined, {}, stateDir)).toBe('https://saved.example.com');
    expect(resolveBaseUrl(undefined, { JOB_FINDER_URL: 'https://env.example.com/' }, stateDir)).toBe('https://env.example.com');
    expect(resolveBaseUrl('http://127.0.0.1:4200/', { JOB_FINDER_URL: 'https://env.example.com/' }, stateDir)).toBe('http://127.0.0.1:4200');
  });

  it('converts http/https base URLs to ws/wss /api/agent/ws URLs', () => {
    expect(toAgentWsUrl('http://127.0.0.1:3000')).toBe('ws://127.0.0.1:3000/api/agent/ws');
    expect(toAgentWsUrl('https://jobs.example.com')).toBe('wss://jobs.example.com/api/agent/ws');
    expect(toAgentWsUrl('https://jobs.example.com/app')).toBe('wss://jobs.example.com/app/api/agent/ws');
  });
});

describe('auth token and queue helpers', () => {
  it('resolves auth file precedence: JOB_FINDER_AUTH_FILE > cwd/.auth > stateDir/token.json', () => {
    const stateDir = makeTempDir();
    const cwd = makeTempDir();
    expect(resolveAuthFilePath(stateDir, {}, cwd)).toBe(join(stateDir, 'token.json'));
    writeFileSync(join(cwd, '.auth'), '{}');
    expect(resolveAuthFilePath(stateDir, {}, cwd)).toBe(join(cwd, '.auth'));
    expect(resolveAuthFilePath(stateDir, { JOB_FINDER_AUTH_FILE: '/tmp/custom.auth' }, cwd)).toBe('/tmp/custom.auth');
  });

  it('writes, reads, and deletes stored tokens atomically', () => {
    const stateDir = makeTempDir();
    const authPath = join(stateDir, 'token.json');
    expect(readStoredToken(authPath)).toBeNull();

    writeStoredToken(authPath, {
      token: 'abc123',
      expiresAt: '2026-11-25T08:00:00.000Z',
      url: 'http://127.0.0.1:3000',
      name: 'Test Agent',
    });
    expect(readStoredToken(authPath)).toEqual({
      token: 'abc123',
      expiresAt: '2026-11-25T08:00:00.000Z',
      url: 'http://127.0.0.1:3000',
      name: 'Test Agent',
    });

    deleteStoredToken(authPath);
    expect(readStoredToken(authPath)).toBeNull();
  });

  it('creates state directories, lists sorted queue JSON files, and slugifies jobs', () => {
    const stateDir = makeTempDir();
    ensureStateDirs(stateDir);
    writeFileSync(join(stateDir, 'queue', 'b.json'), '{}');
    writeFileSync(join(stateDir, 'queue', 'a.json'), '{}');
    writeFileSync(join(stateDir, 'queue', 'ignore.txt'), 'nope');
    expect(listQueueFiles(stateDir)).toEqual(['a.json', 'b.json']);
    expect(slugifyJob({ company: 'Acme Corp', title: 'Senior Backend Engineer (Go/TS)' })).toBe('acme-corp-senior-backend-engineer-go-ts');
    expect(slugifyJob({})).toBe('job');
  });

  it('binds stored tokens to the normalized Job Finder instance URL', () => {
    const stateDir = makeTempDir();
    const authPath = join(stateDir, 'token.json');
    expect(normalizeBaseUrl('HTTPS://Jobs.Example.COM:443/app///')).toBe('https://jobs.example.com/app');

    writeStoredToken(authPath, {
      token: 'tok-1',
      expiresAt: '2026-11-25T08:00:00.000Z',
      url: 'https://jobs.example.com:443/app/',
      name: 'Agent',
    });

    expect(readStoredToken(authPath, 'https://JOBS.example.com/app')?.token).toBe('tok-1');
    expect(readStoredToken(authPath, 'https://jobs.example.com/other')).toBeNull();
    expect(readStoredToken(authPath, 'http://127.0.0.1:3000')).toBeNull();

    writeStoredToken(authPath, {
      token: 'tok-no-url',
      expiresAt: '2026-11-25T08:00:00.000Z',
    });
    expect(readStoredToken(authPath, 'http://127.0.0.1:3000')).toBeNull();
    expect(readStoredToken(authPath)?.token).toBe('tok-no-url');
  });

  it.skipIf(process.platform === 'win32')('enforces 0o700 on private directories and 0o600 on private files on POSIX', () => {
    const stateDir = makeTempDir();
    ensureStateDirs(stateDir);
    for (const dir of [stateDir, join(stateDir, 'queue'), join(stateDir, 'tabs'), join(stateDir, 'candidate'), browserProfileDir(stateDir)]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }

    writeConfig(stateDir, { url: 'http://127.0.0.1:3000' });
    expect(statSync(configPath(stateDir)).mode & 0o777).toBe(0o600);

    const nested = join(stateDir, 'tabs', 'abc123');
    ensurePrivateDir(nested);
    expect(statSync(nested).mode & 0o777).toBe(0o700);

    const authPath = join(stateDir, 'token.json');
    writeStoredToken(authPath, {
      token: 'secret',
      expiresAt: '2026-11-25T08:00:00.000Z',
      url: 'http://127.0.0.1:3000',
    });
    expect(statSync(authPath).mode & 0o777).toBe(0o600);

    const payloadPath = join(stateDir, 'queue', 'job.json');
    writeFileAtomic(payloadPath, '{"type":"apply"}\n');
    expect(statSync(payloadPath).mode & 0o777).toBe(0o600);
  });
});

describe('normalizeCandidateName', () => {
  it('normalizes PDF names with the same rule as Job Finder', () => {
    for (const name of [
      'Jane Doe – Résumé (2026).PDF', 'a<b>c:d"e/f\\g|h?i*j.pdf', 'tab\there\u0001\u007f.pdf', '  .cv. . .pdf', '..pdf',
      'CON.pdf', 'CON.notes.pdf', 'COM¹.pdf', 'CON .notes.pdf', 'lpt9.pdf', 'com0.pdf', '.pdf', 'Re\u0301sume\u0301.pdf', `${'a'.repeat(300)}.pdf`,
      `${'é'.repeat(150)}.pdf`, `a${'😀'.repeat(60)}.pdf`, `${'a'.repeat(194)}. b.pdf`,
    ]) {
      expect(normalizeCandidateName(name, '.pdf')).toBe(normalizeCandidateFileName(name));
    }
  });

  it('turns a Candidate document title into a Markdown file name', () => {
    expect(normalizeCandidateName('Backend roles', '.md')).toBe('Backend roles.md');
    expect(normalizeCandidateName('Staff / Principal: 2026?', '.md')).toBe('Staff - Principal- 2026-.md');
    expect(normalizeCandidateName('notes.MD', '.md')).toBe('notes.md');
    expect(normalizeCandidateName('aux', '.md')).toBe('aux-.md');
    expect(normalizeCandidateName('NUL.notes', '.md')).toBe('NUL-.notes.md');
    expect(normalizeCandidateName('Aux.v2.md', '.md')).toBe('Aux-.v2.md');
    expect(normalizeCandidateName('LPT² .notes', '.md')).toBe('LPT²- .notes.md');
    expect(normalizeCandidateName('com³', '.md')).toBe('com³-.md');
    expect(normalizeCandidateName(' . ', '.md')).toBe('candidate-file.md');
    expect(normalizeCandidateName('é'.repeat(150), '.md')).toBe(`${'é'.repeat(98)}.md`);
  });
});

describe('planCandidateFiles', () => {
  const entry = (name: string) => ({
    type: 'markdown' as const, kind: 'profile' as const, name, inUse: false,
    date: '2026-11-20T10:00:00.000Z', modifiedAt: '2026-11-20T10:00:00.000Z', size: 1, url: `/api/agent/x/${name.length}`,
  });

  it('keeps the collision suffix when distinct long titles share a capped prefix', () => {
    const prefix = 'a'.repeat(197);
    const planned = planCandidateFiles('/state', [entry(`${prefix}one`), entry(`${prefix}two`), entry(`${prefix}three`)]);
    const names = planned.map(file => file.path.split('/').pop()!);
    expect(names).toEqual([`${'a'.repeat(197)}.md`, `${'a'.repeat(193)} (2).md`, `${'a'.repeat(193)} (3).md`]);
    for (const name of names) expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
  });
});
