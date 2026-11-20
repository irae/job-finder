import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { testApp } from './helpers.ts';

const app = testApp(t);
const getJobs = () => inject(app.handler, { method: 'GET', url: '/api/jobs' });

t.test('GET /api/jobs returns an empty collection before Intake', async t => {
  const response = await getJobs();
  t.equal(response.statusCode, 200);
  t.equal(response.headers['content-type'], 'application/json');
  t.same(response.json(), { jobs: [] });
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
        { url: older, title: 'Engineer', company: 'Example', remote: true, postedAt: '2026-01-03' },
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
    const before = db.prepare('SELECT * FROM jobs').all();

    const response = await getJobs();
    t.equal(response.statusCode, 200);
    t.equal(response.headers['cache-control'], 'no-store');
    t.same(response.json(), { jobs: [
      { url: newer, title: null, company: null, lastSeen: seen, postedAt: '2026-01-03T03:00:00.000Z' },
      { url: older, title: 'Engineer', company: 'Example', lastSeen: seenLater, postedAt: '2026-01-03T00:00:00.000Z' },
      ...unknownDates.map(({ url }) => ({ url, title: null, company: null, lastSeen: seen, postedAt: null })),
    ] });
    t.same(db.prepare('SELECT * FROM jobs').all(), before);
  } finally { db.close(); }
});

t.test('GET /api/jobs reports a storage error without exposing database details', async t => {
  const broken = testApp(t);
  const db = new DatabaseSync(join(broken.dataDir, 'jobs.sqlite'));
  try { db.exec('DROP TABLE jobs'); }
  finally { db.close(); }
  const response = await inject(broken.handler, { method: 'GET', url: '/api/jobs' });
  t.equal(response.statusCode, 500);
  t.same(response.json(), { error: 'Could not load Jobs' });
});
