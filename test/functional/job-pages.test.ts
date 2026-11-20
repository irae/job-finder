import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../src/app.ts';
import type { FetchedJobPage, PageFetcher } from '../../src/jobpages/fetch.ts';
import { testApp } from './helpers.ts';

const page = (body: string, status = 200): FetchedJobPage => ({ kind: 'page', via: 'http', status, finalUrl: 'https://final.example/x', contentType: 'text/html', body: Buffer.from(body) });
const intake = (app: { handler: Parameters<typeof inject>[0] }, count: number) => inject(app.handler, {
  method: 'POST', url: '/api/intake',
  payload: { source: 'synthetic', jobs: Array.from({ length: count }, (_, i) => ({ url: `https://example.com/jobs/${i + 1}` })) },
});
const rows = <T>(dataDir: string, sql: string) => {
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try { return db.prepare(sql).all() as T[]; } finally { db.close(); }
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) { for (let i = 0; i < 200 && !check(); i++) await sleep(10); }
async function listen(app: { server: { listen: Function; address: () => unknown; close: () => void } }, t: { teardown: (f: () => void) => unknown }) {
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.teardown(() => app.server.close());
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/job-pages/backfill`;
}

t.test('reports totals, saves pages including error pages, and counts failures separately', async t => {
  const calls: string[] = [];
  const fetchPage: PageFetcher = async url => {
    calls.push(url);
    if (url.endsWith('/1')) return page('<h1>Job</h1>');
    if (url.endsWith('/2')) return page('Not found', 404);
    if (url.endsWith('/3')) throw new Error('connect ECONNREFUSED');
    return page('ok');
  };
  const app = testApp(t, { fetchPage });
  await intake(app, 4);
  const response = await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.equal(response.statusCode, 200);
  t.match(response.headers['content-type'], /^text\/plain/);
  const lines = response.body.split('\n');
  t.same(lines.slice(0, 4), ['Jobs: 4', 'Cached: 0', 'Deferred: 0', 'Due: 4']);
  t.match(response.body, 'Done, 4 attempts: saved 2, http errors 1, deferred 0, failed 1');
  t.match(response.body, '  404 https://example.com/jobs/2');
  t.match(response.body, '  https://example.com/jobs/3: connect ECONNREFUSED');
  const saved = rows<{ url: string; status: number; final_url: string; body: Uint8Array; fetched_at: string }>(app.dataDir, 'SELECT * FROM job_pages ORDER BY url');
  t.same(saved.map(r => [r.url.slice(-1), r.status]), [['1', 200], ['2', 404], ['4', 200]]);
  t.equal(saved[1]!.final_url, 'https://final.example/x');
  t.equal(Buffer.from(saved[1]!.body).toString(), 'Not found');
  t.ok(Date.parse(saved[0]!.fetched_at));

  calls.length = 0;
  const again = await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(again.body, 'Cached: 3\nDeferred: 0\nDue: 1');
  t.same(calls, ['https://example.com/jobs/3']);
});

t.test('streams totals and progress every 20 fetches before the run finishes', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const fetchPage: PageFetcher = async () => {
    if (++calls === 21) await gate;
    return page('ok');
  };
  const app = testApp(t, { fetchPage });
  await intake(app, 21);
  const response = await fetch(await listen(app, t));
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('[20/21]')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  t.match(text, 'Jobs: 21\nCached: 0\nDeferred: 0\nDue: 21\n[20/21] saved 20, http errors 0, deferred 0, failed 0');
  t.notMatch(text, 'Done');
  release();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  t.match(text, 'Done, 21 attempts: saved 21');
});

t.test('rejects a second run while one is in progress', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const app = testApp(t, { fetchPage: async () => { await gate; return page('ok'); } });
  await intake(app, 1);
  const first = inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  await sleep(50);
  const second = await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.equal(second.statusCode, 409);
  release();
  t.equal((await first).statusCode, 200);
});

t.test('resumes after the client interrupts a run without re-fetching cached Jobs', async t => {
  const first: string[] = [];
  const app = testApp(t, { fetchPage: (url, signal) => {
    first.push(url);
    if (!url.endsWith('/1')) return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return Promise.resolve(page('one'));
  } });
  await intake(app, 3);
  const controller = new AbortController();
  const response = await fetch(await listen(app, t), { signal: controller.signal });
  await response.body!.getReader().read();
  await until(() => first.length === 2);
  controller.abort();
  await sleep(50);
  t.same(rows(app.dataDir, 'SELECT url FROM job_pages'), [{ url: 'https://example.com/jobs/1' }]);

  const second: string[] = [];
  const resumed = createApp(app.dataDir, { fetchPage: async url => { second.push(url); return page('later'); } });
  t.teardown(() => resumed.close());
  const result = await inject(resumed.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(result.body, 'Cached: 1\nDeferred: 0\nDue: 2');
  t.same(second, ['https://example.com/jobs/2', 'https://example.com/jobs/3']);
});

t.test('defers rate-limited Jobs, persists refreshAfter and honors it after restart until due', async t => {
  const hits: string[] = [];
  const limited: PageFetcher = async url => {
    hits.push(url);
    return url.endsWith('/1') ? { kind: 'rate-limited', status: 429, retryAfter: '120' } : page('ok');
  };
  const app = testApp(t, { fetchPage: limited });
  await intake(app, 2);
  const before = Date.now();
  const response = await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(response.body, 'Done, 2 attempts: saved 1, http errors 0, deferred 1, failed 0');
  t.match(response.body, 'Deferrals (rate limited, not cached):\n  https://example.com/jobs/1 until ');
  const [deferral] = rows<{ url: string; status: number; refresh_after: string }>(app.dataDir, 'SELECT * FROM job_page_deferrals');
  t.equal(deferral!.status, 429);
  t.ok(Date.parse(deferral!.refresh_after) >= before + 119_000 && Date.parse(deferral!.refresh_after) <= Date.now() + 121_000);
  t.same(rows(app.dataDir, 'SELECT url FROM job_pages'), [{ url: 'https://example.com/jobs/2' }]);

  hits.length = 0;
  const restarted = createApp(app.dataDir, { fetchPage: limited });
  t.teardown(() => restarted.close());
  const waiting = await inject(restarted.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(waiting.body, 'Jobs: 2\nCached: 1\nDeferred: 1\nDue: 0');
  t.same(hits, []);

  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare('UPDATE job_page_deferrals SET refresh_after = ?').run('2000-01-01T00:00:00.000Z');
  db.close();
  const due = createApp(app.dataDir, { fetchPage: async url => { hits.push(url); return page('now'); } });
  t.teardown(() => due.close());
  const retry = await inject(due.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(retry.body, 'Deferred: 0\nDue: 1');
  t.same(hits, ['https://example.com/jobs/1']);
  t.same(rows(app.dataDir, 'SELECT url FROM job_page_deferrals'), []);
  t.equal(rows(app.dataDir, 'SELECT url FROM job_pages').length, 2);
});
