import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start } from '../src/server.ts';

test('repeat and changed mixed batches preserve Jobs and schedule only changed data', async () => {
  const data = await mkdtemp(join(tmpdir(), 'job-finder-'));
  const app = await start(data, 0);
  const db = new DatabaseSync(join(data, 'jobs.sqlite'));
  const post = async (body: string) => {
    const response = await fetch(`http://127.0.0.1:${app.port}/intake`, { method: 'POST', body });
    return { status: response.status, body: await response.json() };
  };
  try {
    const batch = '{"source":"example","jobs":[ { "url": "https://example.com/1", "title": "One", "extra": 1 }, {"url":"https://example.com/2"} ]}';
    assert.equal((await post(batch)).status, 200);
    db.exec("UPDATE jobs SET fetch_required = 0, judgment_required = 0, last_seen = '2000-01-01'");
    const before = db.prepare('SELECT * FROM jobs ORDER BY url').all();
    assert.deepEqual((await post(batch)).body, { results: [
      { url: 'https://example.com/1', status: 'already known' },
      { url: 'https://example.com/2', status: 'already known' },
    ] });
    const after = db.prepare('SELECT * FROM jobs ORDER BY url').all();
    assert.equal(after.length, 2);
    for (let i = 0; i < 2; i++) {
      assert.notEqual(after[i].last_seen, before[i].last_seen);
      assert.deepEqual({ ...after[i], last_seen: before[i].last_seen }, { ...before[i] });
    }
    const files = await readdir(join(data, 'intake'));
    assert.equal(files.length, 2);
    const contents = await Promise.all(files.map(f => readFile(join(data, 'intake', f), 'utf8')));
    assert.ok(contents.includes('{ "url": "https://example.com/1", "title": "One", "extra": 1 }'));
    const mixed = await post(JSON.stringify({ source: 'other', jobs: [
      { url: 'https://example.com/1', title: 'Updated', extra: 2 },
      { url: 'https://example.com/2' }, { title: 'No URL' },
      { url: 'https://example.com/3' },
    ] }));
    assert.equal(mixed.status, 200);
    assert.deepEqual((mixed.body as any).results.map((r: any) => r.status), ['updated', 'already known', 'rejected', 'created']);
    const rows = db.prepare('SELECT * FROM jobs ORDER BY url').all();
    assert.equal(rows.length, 3);
    assert.equal(rows[0].title, 'Updated');
    assert.equal(rows[0].fetch_required, 1);
    assert.equal(rows[0].judgment_required, 1);
    assert.equal(rows[1].fetch_required, 0);
    assert.equal((await readdir(join(data, 'intake'))).length, 5);
  } finally {
    db.close();
    await app.close();
    await rm(data, { recursive: true, force: true });
  }
});
