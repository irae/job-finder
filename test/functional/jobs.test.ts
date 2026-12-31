import { encodeJobId } from '../../src/jobs/job-id.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const app = testApp(t);
const noMetadata = { locations: [], remote: null, hybrid: null, salary: null, applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, closed: false, closedReason: null, closedAt: null, descriptionUpdatedAt: null };
const unchecked = { state: 'Unchecked', incomplete: false, stopped: false, finalScore: null, finalScoreStale: false, lastJudged: null, judgments: [] };
const getJobs = (query = '') => inject(app.handler, { method: 'GET', url: `/api/jobs${query}` });

t.test('GET /api/jobs returns an empty collection before Intake', async t => {
  const response = await getJobs();
  t.equal(response.statusCode, 200);
  t.equal(response.headers['content-type'], 'application/json');
  t.same(response.json(), { jobs: [], total: 0, hasMore: false, nextOffset: null, inbox: { total: 0, unread: 0, stale: 0, notScored: 0 }, result: { stale: 0, notScored: 0 } });
});

t.test('inherited object names are not accepted as sorts', async t => {
  for (const sort of ['constructor', 'toString', '__proto__']) {
    const response = await getJobs(`?sort=${sort}`);
    t.equal(response.statusCode, 400, sort);
  }
});

t.test('GET /api/jobs sorts by date posted and puts unknown dates last', async t => {
  const older = 'https://example.com/jobs/a';
  const newer = 'https://example.com/jobs/z';
  const seen = '2026-01-04T12:00:00.000Z';
  const seenLater = '2026-01-05T12:00:00.000Z';
  const unknownDates = [undefined, 'not a date', '2026-02-31T00:00:00Z', 2461042]
    .map((postedAt, i) => ({ url: `https://example.com/jobs/unknown-${i}`, postedAt }));
  const response = await inject(app.handler, {
    method: 'POST', url: '/api/intake', payload: {
      source: 'example',
      jobs: [
        { id: encodeJobId(older), url: older, title: 'Engineer', company: 'Example', remote: true, postedAt: '2026-01-03' },
        { url: newer, postedAt: '2026-01-02T22:00:00-05:00' },
        ...unknownDates,
      ],
    },
  });
  t.equal(response.statusCode, 200);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.prepare('UPDATE jobs SET first_seen = ?, last_seen = ?').run(seen, seen);
    db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run(seenLater, older);
    const before = (await getJobs()).json();

    const response = await getJobs('?incomplete=true&sort=posted');
    t.equal(response.statusCode, 200);
    t.equal(response.headers['cache-control'], 'no-store');
    t.same(response.json(), { total: 6, hasMore: false, nextOffset: null, inbox: { total: 6, unread: 6, stale: 0, notScored: 6 }, result: { stale: 0, notScored: 6 }, jobs: [
      { id: encodeJobId(newer), url: newer, title: null, company: null, lastSeen: seen, postedAt: '2026-01-03T03:00:00.000Z', starred: false, read: false, archived: false, applied: null, appliedAt: null, ...noMetadata, ...unchecked },
      { id: encodeJobId(older), url: older, title: 'Engineer', company: 'Example', lastSeen: seenLater, postedAt: '2026-01-03T00:00:00.000Z', starred: false, read: false, archived: false, applied: null, appliedAt: null, ...noMetadata, remote: true, ...unchecked },
      ...unknownDates.map(({ url }) => ({ id: encodeJobId(url), url, title: null, company: null, lastSeen: seen, postedAt: null, starred: false, read: false, archived: false, applied: null, appliedAt: null, ...noMetadata, ...unchecked })),
    ] });
    t.same((await getJobs()).json(), before);
  } finally { db.close(); }
});

t.test('GET /api/jobs pages the sorted view and reports independent Inbox totals', async t => {
  const app = testApp(t);
  const urls = Array.from({ length: 53 }, (_, i) => `https://example.com/paged/${String(i).padStart(2, '0')}`);
  const request = (url: string) => inject(app.handler, url);
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/intake', payload: {
    source: 'synthetic', jobs: urls.map(url => ({ url })),
  } })).statusCode, 200);
  await setJobFlags(app, urls[51]!, { read: true });
  await setJobFlags(app, urls[52]!, { archived: true });

  const first = (await request('/api/jobs?view=unread&incomplete=true')).json();
  t.match(first, { total: 51, hasMore: true, nextOffset: 50, inbox: { total: 52, unread: 51 }, result: { stale: 0, notScored: 51 } });
  t.same(first.jobs.map(({ url }: { url: string }) => url), urls.slice(0, 50));
  const last = (await request('/api/jobs?view=unread&incomplete=true&offset=50&limit=2')).json();
  t.match(last, { total: 51, hasMore: false, nextOffset: null, inbox: { total: 52, unread: 51 }, result: { stale: 0, notScored: 51 } });
  t.same(last.jobs.map(({ url }: { url: string }) => url), [urls[50]]);
  const middle = (await request('/api/jobs?incomplete=true&offset=1&limit=2')).json();
  t.match(middle, { total: 52, hasMore: true, nextOffset: 3 });
  t.same(middle.jobs.map(({ url }: { url: string }) => url), urls.slice(1, 3));
  t.same((await request('/api/jobs?incomplete=true&offset=99')).json(), {
    jobs: [], total: 52, hasMore: false, nextOffset: null, inbox: { total: 52, unread: 51, stale: 0, notScored: 52 }, result: { stale: 0, notScored: 52 },
  });
  for (const query of ['limit=0', 'limit=-1', 'limit=1.5', 'limit=1e2', 'limit=', 'offset=-1', 'offset=1.5', 'offset=abc', 'offset=9007199254740992']) {
    t.equal((await request(`/api/jobs?${query}`)).statusCode, 400, query);
  }
});

t.test('GET /api/jobs/:id projects stored fields and follows list order', async t => {
  const isolated = testApp(t);
  const urls = ['https://example.com/a?x=1&y=2', 'https://example.com/b', 'https://example.com/c', 'https://example.com/d'];
  await inject(isolated.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: urls[0], title: 'Engineer', company: 'Example', postedAt: '2026-01-01', description: '<b>Plain</b>\n\nSecond paragraph', locations: ['Region', 42], remote: true, hybrid: true, salary: { min: 100, max: 200, currency: 'USD', period: 'year', estimated: true, secret: 'hidden' }, minYearsExp: 0, maxYearsExp: 5, secret: 'hidden' },
    { url: urls[1], postedAt: '2026-01-01', description: { html: 'ignored' }, locations: [false, {}], remote: 'yes', salary: { min: '100', estimated: true }, minYearsExp: '3' }, { url: urls[2] }, { url: urls[3] },
  ] } });
  const lookup = (url: string) => inject(isolated.handler, { method: 'GET', url: `/api/jobs/${encodeJobId(url)}?incomplete=true` });
  const list = (await inject(isolated.handler, { method: 'GET', url: '/api/jobs?incomplete=true' })).json().jobs.map(({ judgments, ...row }: { judgments: unknown }) => row);
  t.match(list[0], { locations: ['Region'], remote: true, hybrid: true, salary: { min: 100, max: 200, currency: 'USD', period: 'year', estimated: true } });
  t.match(list[1], { locations: [], remote: null, hybrid: null, salary: null });
  const first = await lookup(urls[0]!);
  t.equal(first.statusCode, 200);
  t.equal(first.headers['cache-control'], 'no-store');
  t.same(first.json(), { job: { ...list[0], description: null, state: 'Unchecked', locations: ['Region'], remote: true, hybrid: true, salary: { min: 100, max: 200, currency: 'USD', period: 'year', estimated: true }, minYearsExp: 0, maxYearsExp: 5 }, previous: null, next: encodeJobId(urls[1]!), hidden: false, position: 1, total: 4, judgments: [], debug: { description: null, intake: { result: null, judgment: null }, page: { result: null, judgment: null }, jobPage: null, lastCheck: { at: null, outcome: null, inconclusiveCount: 0, streakStartedAt: null, final: false }, finalScore: null } });
  for (let i = 1; i < urls.length; i++) {
    const result = (await lookup(urls[i]!)).json();
    t.same(result, { job: { ...list[i], description: null, state: 'Unchecked', locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null }, previous: encodeJobId(urls[i - 1]!), next: urls[i + 1] ? encodeJobId(urls[i + 1]!) : null, hidden: false, position: i + 1, total: 4, judgments: [], debug: { description: null, intake: { result: null, judgment: null }, page: { result: null, judgment: null }, jobPage: null, lastCheck: { at: null, outcome: null, inconclusiveCount: 0, streakStartedAt: null, final: false }, finalScore: null } });
  }
  const hidden = await inject(isolated.handler, `/api/jobs/${encodeJobId(urls[0]!)}?view=starred&incomplete=true`);
  t.match(hidden.json(), { hidden: true, position: null, total: 0, previous: null, next: null });
  t.equal((await lookup('https://example.com/missing')).statusCode, 404);
  t.same((await inject(isolated.handler, { method: 'GET', url: '/api/job' })).statusCode, 404);
});

t.test('GET /api/status reports the environment from JOB_FINDER_ENV', async t => {
  process.env.JOB_FINDER_ENV = 'prod';
  t.teardown(() => { delete process.env.JOB_FINDER_ENV; });
  const app = testApp(t);
  t.match((await inject(app.handler, '/api/status')).json(), { environment: 'prod' });
});

t.test('GET /api/status reports the in-use Profile, Prompts in use and all stored Jobs', async t => {
  const app = testApp(t);
  const status = () => inject(app.handler, '/api/status');
  const empty = await status();
  t.equal(empty.statusCode, 200);
  t.same(empty.json(), {
    environment: 'local', promptsInUse: 0, profileInUse: null, totalJobs: 0,
    pipelineEnabled: false, pipelineMissingBindings: ['Description Check Prompt', 'scoring', 'Final Score Prompt'],
  });

  await setCandidateDocument(app, 'profile', '# Synthetic Profile');
  const draft = {
    title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: false,
    questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
  };
  for (const id of [1, 2]) {
    t.equal((await inject(app.handler, { method: 'PUT', url: `/api/prompts/${id}`, payload: { ...draft, id } })).statusCode, 200);
  }
  await setPipeline(app, { scoring: [1] });
  const url = 'https://example.com/archived';
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url }] } })).statusCode, 200);
  await setJobFlags(app, url, { archived: true });
  t.same((await status()).json(), {
    environment: 'local', promptsInUse: 1, profileInUse: 'Profile', totalJobs: 1,
    pipelineEnabled: false, pipelineMissingBindings: ['Description Check Prompt', 'Final Score Prompt'],
  });
  t.same((await inject(app.handler, '/api/jobs/counts?incomplete=archived')).json(), { inbox: 0, unread: 0, starred: 0, started: 0, applied: 0, archived: 1 });
});

t.test('GET /api/jobs reports a storage error without exposing database details', async t => {
  const broken = testApp(t);
  const db = new DatabaseSync(join(broken.dataDir, 'jobs.sqlite'));
  try { db.exec('DROP TABLE jobs'); }
  finally { db.close(); }
  const response = await inject(broken.handler, { method: 'GET', url: '/api/jobs' });
  t.equal(response.statusCode, 500);
  t.same(response.json(), { error: 'Could not load Jobs' });
  const detail = await inject(broken.handler, { method: 'GET', url: '/api/jobs/aHR0cHM6Ly9leGFtcGxlLmNvbQ' });
  t.equal(detail.statusCode, 500);
  t.same(detail.json(), { error: 'Could not load Job' });
});

t.test('stars default to false after migration, persist across restarts, and survive re-Intake', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-star-'));
  t.teardown(() => rmSync(dataDir, { recursive: true, force: true }));
  const legacy = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  for (const name of ['001_jobs.sql', '002_job_pages.sql', '003_judgment.sql']) {
    legacy.exec(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'));
  }
  legacy.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of ['001_jobs.sql', '002_job_pages.sql', '003_judgment.sql']) legacy.prepare('INSERT INTO migrations VALUES (?)').run(name);
  legacy.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES ('https://example.com/old', '{}', 'a', 'a')").run();
  legacy.close();

  const first = createApp(dataDir);
  const star = (app: typeof first, url: string, starred: unknown) =>
    inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url)}/flags`, payload: { starred } });
  const list = async (app: typeof first) => (await inject(app.handler, '/api/jobs?incomplete=true')).json().jobs as { url: string; starred: boolean }[];
  t.same((await list(first)).map(job => job.starred), [false]);
  t.same((await star(first, 'https://example.com/old', true)).json(), { id: encodeJobId('https://example.com/old'), starred: true, read: false, archived: false, applied: null, closed: false });
  t.equal((await star(first, 'https://example.com/missing', true)).statusCode, 404);
  t.equal((await star(first, 'https://example.com/old', 'yes')).statusCode, 400);
  await inject(first.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: 'https://example.com/old', title: 'Changed' }] } });
  first.close();
  const second = createApp(dataDir);
  t.teardown(second.close);
  t.same((await list(second)).map(job => job.starred), [true]);
  await star(second, 'https://example.com/old', false);
  t.same((await list(second)).map(job => job.starred), [false]);
});
