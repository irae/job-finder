import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { start } from '../src/server.ts';

test('invalid requests and failed writes give actionable per-item outcomes', async () => {
  const data = await mkdtemp(join(tmpdir(), 'job-finder-'));
  const app = await start(data, 0);
  const post = (body: string) => fetch(`http://127.0.0.1:${app.port}/intake`, { method: 'POST', body });
  try {
    assert.equal((await post('{')).status, 400);
    assert.equal((await post('{"source":"Bad/Source","jobs":[{}]}')).status, 400);
    assert.equal((await post('{"source":"ok","jobs":[]}')).status, 400);
    const url = 'https://example.com/blocked';
    const hash = createHash('sha256').update(url).digest('hex');
    await mkdir(join(data, 'intake', `${hash}-ok.json`));
    const response = await post(JSON.stringify({ source: 'ok', jobs: [{ url }, { url: 'https://example.com/ok' }, {}] }));
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.deepEqual(result.results.map((r: any) => r.status), ['failed-to-write', 'created', 'rejected']);
    assert.ok(result.results[0].error);
    const allFailed = await post(JSON.stringify({ source: 'ok', jobs: [{ url }, {}] }));
    assert.equal(allFailed.status, 400);
    assert.equal((await readdir(join(data, 'intake'))).filter(x => x.endsWith('.tmp')).length, 0);
  } finally { await app.close(); await rm(data, { recursive: true, force: true }); }
});

test('the last duplicate jobs property determines both stored Job and verbatim backup', async () => {
  const data = await mkdtemp(join(tmpdir(), 'job-finder-'));
  const app = await start(data, 0);
  try {
    const body = ' \n  {"source":"ok","jobs":[{"url":"https://example.com/old"}],"jobs":[ { "url":"https://example.com/new" } ]}';
    const response = await fetch(`http://127.0.0.1:${app.port}/intake`, { method: 'POST', body });
    assert.equal(response.status, 200);
    const [file] = await readdir(join(data, 'intake'));
    assert.equal(await readFile(join(data, 'intake', file), 'utf8'), '{ "url":"https://example.com/new" }');
  } finally { await app.close(); await rm(data, { recursive: true, force: true }); }
});
