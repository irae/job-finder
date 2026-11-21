import { encodeJobId } from '../../src/jobs/job-id.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { testApp } from './helpers.ts';

const app = testApp(t);
const notFetched = { state: 'Not fetched', incomplete: false, finalScore: null, finalScoreStale: false, lastJudged: null, judgments: [] };
const getJobs = (query = '') => inject(app.handler, { method: 'GET', url: `/api/jobs${query}` });

t.test('GET /api/jobs returns an empty collection before Intake', async t => {
  const response = await getJobs();
  t.equal(response.statusCode, 200);
  t.equal(response.headers['content-type'], 'application/json');
  t.same(response.json(), { jobs: [] });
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
    t.same(response.json(), { jobs: [
      { id: encodeJobId(newer), url: newer, title: null, company: null, lastSeen: seen, postedAt: '2026-01-03T03:00:00.000Z', starred: false, read: false, archived: false, ...notFetched },
      { id: encodeJobId(older), url: older, title: 'Engineer', company: 'Example', lastSeen: seenLater, postedAt: '2026-01-03T00:00:00.000Z', starred: false, read: false, archived: false, ...notFetched },
      ...unknownDates.map(({ url }) => ({ id: encodeJobId(url), url, title: null, company: null, lastSeen: seen, postedAt: null, starred: false, read: false, archived: false, ...notFetched })),
    ] });
    t.same((await getJobs()).json(), before);
  } finally { db.close(); }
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
  const first = await lookup(urls[0]!);
  t.equal(first.statusCode, 200);
  t.equal(first.headers['cache-control'], 'no-store');
  t.same(first.json(), { job: { ...list[0], description: null, state: 'Not fetched', locations: ['Region'], remote: true, hybrid: true, salary: { min: 100, max: 200, currency: 'USD', period: 'year', estimated: true }, minYearsExp: 0, maxYearsExp: 5 }, previous: null, next: encodeJobId(urls[1]!), hidden: false, judgments: [] });
  for (let i = 1; i < urls.length; i++) {
    const result = (await lookup(urls[i]!)).json();
    t.same(result, { job: { ...list[i], description: null, state: 'Not fetched', locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null }, previous: encodeJobId(urls[i - 1]!), next: urls[i + 1] ? encodeJobId(urls[i + 1]!) : null, hidden: false, judgments: [] });
  }
  t.equal((await lookup('https://example.com/missing')).statusCode, 404);
  t.same((await inject(isolated.handler, { method: 'GET', url: '/api/job' })).statusCode, 404);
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
  t.same((await star(first, 'https://example.com/old', true)).json(), { id: encodeJobId('https://example.com/old'), starred: true, read: false, archived: false });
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
