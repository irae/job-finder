import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../src/server.ts';

test('Jobs survive restart; exact URLs differ and a Source backup is replaced', async () => {
  const data = await mkdtemp(join(tmpdir(), 'job-finder-'));
  let app = await start(data, 0);
  const send = (jobs: unknown[]) => fetch(`http://127.0.0.1:${app.port}/intake`, { method: 'POST', body: JSON.stringify({ source: 'one', jobs }) });
  try {
    await send([{ url: 'https://example.com/job', title: 'First' }, { url: 'https://example.com/job?ref=1' }]);
    await app.close();
    app = await start(data, 0);
    const response = await send([{ url: 'https://example.com/job', title: 'Second' }, { url: 'https://example.com/job?ref=1' }]);
    assert.deepEqual((await response.json() as any).results.map((r: any) => r.status), ['updated', 'already known']);
    const files = await readdir(join(data, 'intake'));
    assert.equal(files.length, 2);
    const content = await Promise.all(files.map(file => readFile(join(data, 'intake', file), 'utf8')));
    assert.ok(content.includes('{"url":"https://example.com/job","title":"Second"}'));
  } finally { await app.close(); await rm(data, { recursive: true, force: true }); }
});
