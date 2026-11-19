import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../src/server.ts';

test('a Source can submit a batch of Jobs over HTTP', async () => {
  const data = await mkdtemp(join(tmpdir(), 'job-finder-'));
  const app = await start(data, 0);
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/intake`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'example', jobs: [{ url: 'https://example.com/jobs/1', title: 'Engineer' }] }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { results: [{ url: 'https://example.com/jobs/1', status: 'created' }] });
  } finally {
    await app.close();
    await rm(data, { recursive: true, force: true });
  }
});
