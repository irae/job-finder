import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';

const temp = mkdtempSync(join(tmpdir(), 'job-finder-vite-'));
let vite: ViteDevServer;
let base: string;

beforeAll(async () => {
  vi.stubEnv('JOB_FINDER_DATA_DIR', join(temp, 'data'));
  vi.stubEnv('JOB_FINDER_PORT', '0');
  vite = await createServer({ root: 'ui', cacheDir: join(temp, 'vite-cache') });
  await vite.listen();
  base = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
});

afterAll(async () => {
  try { await vite?.close(); }
  finally {
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true });
  }
});

test('serves Intake and Jobs on the same listener as the Vue page', async () => {
  const intake = await fetch(`${base}/api/intake`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: readFileSync(new URL('../fixtures/jobs.json', import.meta.url), 'utf8'),
  });
  expect(intake.status).toBe(200);
  const jobs = await fetch(`${base}/api/jobs?incomplete=true`);
  expect(jobs.status).toBe(200);
  expect((await jobs.json()).jobs).toHaveLength(2);
  const missing = await fetch(`${base}/api/unknown`, { headers: { accept: 'text/html' } });
  expect(missing.status).toBe(404);
  expect(missing.headers.get('content-type')).toContain('application/json');
  expect(await missing.json()).toEqual({ error: 'Not found' });
});

test('does not watch nested tracker, Source, or artifact files', async () => {
  const root = join(temp, 'watch-fixture');
  for (const directory of ['.tracker', 'private-sources', 'artifacts', 'app']) {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, 'sample.ts'), '');
  }
  vite.watcher.add(root);
  await vi.waitFor(() => expect(vite.watcher.getWatched()[join(root, 'app')]).toContain('sample.ts'));
  expect(vite.watcher.getWatched()[root]).toEqual(['app']);
});

test('serves the SPA for page URLs', async () => {
  for (const path of ['/', '/inbox', '/unread', '/starred', '/archived', '/inbox/aHR0cHM6Ly9leGFtcGxlLmNvbQ', '/profile', '/judgment', '/unknown']) {
    const response = await fetch(base + path, { headers: { accept: 'text/html' } });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<div id="app"></div>');
  }
});
