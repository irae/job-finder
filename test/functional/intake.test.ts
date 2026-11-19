import t from 'tap';
import { inject } from 'light-my-request';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/app.ts';

t.test('a Source posts a fixture of Jobs', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  const app = createApp(dataDir);
  t.teardown(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const payload = readFileSync(new URL('../fixtures/jobs.json', import.meta.url), 'utf8');
  const response = await inject(app.handler, { method: 'POST', url: '/intake', payload });
  t.equal(response.statusCode, 200);
  t.same(response.json(), { results: [
    { url: 'https://example.com/jobs/1', status: 'created' },
    { url: 'https://example.com/jobs/2', status: 'created' },
  ] });
  const repeated = await inject(app.handler, { method: 'POST', url: '/intake', payload });
  t.same(repeated.json().results.map((result: { status: string }) => result.status), ['already known', 'already known']);
  const mixed = await inject(app.handler, { method: 'POST', url: '/intake', payload: {
    source: 'example', jobs: [
      { url: 'https://example.com/jobs/1', title: 'Updated' },
      { url: 'https://example.com/jobs/2', remote: true },
      {},
      { url: 'https://example.com/jobs/3' },
    ],
  } });
  t.equal(mixed.statusCode, 200);
  t.same(mixed.json().results.map((result: { status: string }) => result.status), ['updated', 'already known', 'rejected', 'created']);
});

t.test('a Source gets an error when no Job can be accepted', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  const app = createApp(dataDir);
  t.teardown(() => { app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const response = await inject(app.handler, { method: 'POST', url: '/intake', payload: { source: 'example', jobs: [{ title: 'Missing URL' }] } });
  t.equal(response.statusCode, 400);
  t.same(response.json(), { results: [{ index: 0, status: 'rejected', error: 'Expected an HTTP(S) url and optional string title and company' }] });
});
