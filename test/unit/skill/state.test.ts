import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteStoredToken,
  ensureStateDirs,
  listQueueFiles,
  readStoredToken,
  resolveAuthFilePath,
  resolveBaseUrl,
  resolveStateDir,
  slugifyJob,
  toAgentWsUrl,
  writeStoredToken,
} from '../../../skills/job-finder-apply/scripts/state.ts';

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
});
