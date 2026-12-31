import { encodeJobId } from '../../src/jobs/job-id.ts';
import { readFileSync, readdirSync } from 'node:fs';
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
  const saved = rows<{ url: string; status: number; final_url: string; raw_file: string; fetched_at: string }>(app.dataDir, 'SELECT * FROM job_pages ORDER BY url');
  t.same(saved.map(r => [r.url.slice(-1), r.status]), [['1', 200], ['2', 404], ['4', 200]]);
  t.equal(saved[1]!.final_url, 'https://final.example/x');
  t.equal(readFileSync(join(app.dataDir, saved[1]!.raw_file), 'utf8'), 'Not found');
  t.ok(Date.parse(saved[0]!.fetched_at));
  const state = async (n: number) => (await inject(app.handler, `/api/jobs/${encodeJobId(`https://example.com/jobs/${n}`)}`)).json().job.state;
  t.same([await state(1), await state(2), await state(3)], ['Unchecked', 'Unchecked', 'Unchecked']);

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

const posting = (name: string) => readFileSync(new URL(`../fixtures/job-pages/${name}`, import.meta.url));

t.test('extracts the description when saving; with None the Job stays Unchecked', async t => {
  const app = testApp(t, { fetchPage: async () => ({ ...page(''), body: posting('json-ld.html') }) });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: 'https://example.com/jobs/1', description: 'Submitted text' }] } });
  t.match((await inject(app.handler, { method: 'GET', url: '/api/jobs/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE' })).json().job, { description: null, state: 'Unchecked' });
  await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  const [saved] = rows<{ method: string; description: string; raw_file: string; metadata: string }>(app.dataDir, 'SELECT * FROM job_pages');
  t.equal(saved!.method, 'json-ld');
  t.match(JSON.parse(saved!.metadata), { posting: { applicantLocation: ['Canada', 'United States'] }, labels: { location: ['Canada only'] }, meta: { title: ['Senior Software Engineer'] } });
  t.match(saved!.description, /^## About the role\n/);
  t.same(readFileSync(join(app.dataDir, saved!.raw_file)), posting('json-ld.html'));
  const detail = await inject(app.handler, { method: 'GET', url: '/api/jobs/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE' });
  t.match(detail.json().job, { description: null, state: 'Unchecked' });
});

t.test('refetches Jobs cached as plain pages once a posting API maps them, keeping the old raw file', async t => {
  const url = 'https://acme.wd5.myworkdayjobs.com/External/job/Remote/Engineer_R1';
  const fetched: string[] = [];
  let api = false;
  const app = testApp(t, { fetchPage: async jobUrl => {
    fetched.push(jobUrl);
    return api
      ? { kind: 'page', via: 'workday', status: 200, finalUrl: 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Remote/Engineer_R1', contentType: 'application/json', body: posting('workday.json') }
      : { kind: 'page', via: 'http', status: 200, finalUrl: jobUrl, contentType: 'application/json', body: posting('workday-redirect.json') };
  } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url }, { url: 'https://example.com/jobs/2' }] } });
  await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.same(rows(app.dataDir, 'SELECT via, method FROM job_pages ORDER BY url'), [{ via: 'http', method: null }, { via: 'http', method: null }]);

  api = true;
  fetched.length = 0;
  const again = await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(again.body, 'Cached: 1\nDeferred: 0\nDue: 1');
  t.same(fetched, [url]);
  t.same(rows(app.dataDir, `SELECT via, method FROM job_pages WHERE url = '${url}'`), [{ via: 'workday', method: 'workday' }]);
  t.equal(readdirSync(join(app.dataDir, 'job-pages')).length, 3);
});

t.test('refetches plain pages whose final URL a posting API maps', async t => {
  const url = 'https://apply.workable.com/j/9A1B2C3D4E';
  const received: (string | undefined)[] = [];
  const app = testApp(t, { fetchPage: async (_url, _signal, finalUrl) => { received.push(finalUrl); return { kind: 'page', via: 'http', status: 200, finalUrl: 'https://apply.workable.com/acme/j/9A1B2C3D4E', contentType: 'text/html', body: posting('shell.html') }; } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url }] } });
  await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match((await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' })).body, 'Cached: 0\nDeferred: 0\nDue: 1');
  t.same(received, [undefined, 'https://apply.workable.com/acme/j/9A1B2C3D4E']);
});

t.test('keeps going past malformed URLs and saves the raw page when extraction throws', async t => {
  const bad = 'https://acme.wd5.myworkdayjobs.com/External/job/%E0%A4%A/Dev_R9';
  const throwing = 'https://jobs.smartrecruiters.com/Acme/744000158320111-title';
  const body = Buffer.from(JSON.stringify({ jobAd: { sections: { jobDescription: { title: 5, text: '<p>Real text</p>' } } } }));
  const app = testApp(t, { fetchPage: async () => ({ kind: 'page', via: 'smartrecruiters', status: 200, finalUrl: throwing, contentType: 'application/json', body }) });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: bad }, { url: throwing }] } });
  const run = await inject(app.handler, { method: 'GET', url: '/api/job-pages/backfill' });
  t.match(run.body, 'Due: 2');
  t.same(rows(app.dataDir, 'SELECT url, method FROM job_pages ORDER BY url'), [{ url: bad, method: null }, { url: throwing, method: null }]);
  t.equal(readdirSync(join(app.dataDir, 'job-pages')).length, 2);
});
