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

t.test('GET /api/jobs projects Jobs from Intake in last-seen order', async t => {
  const older = 'https://example.com/jobs/a';
  const newer = 'https://example.com/jobs/z';
  const seenFirst = '2026-01-03T12:00:00.000Z';
  const seenLast = '2026-01-04T12:00:00.000Z';
  const response = await inject(app.handler, {
    method: 'POST', url: '/api/intake', payload: {
      source: 'example',
      jobs: [
        { url: older, title: 'Engineer', company: 'Example', remote: true },
        { url: newer },
      ],
    },
  });
  t.equal(response.statusCode, 200);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    const setSeen = db.prepare('UPDATE jobs SET first_seen = ?, last_seen = ? WHERE url = ?');
    setSeen.run('2026-01-02T12:00:00.000Z', seenFirst, older);
    setSeen.run('2026-01-01T12:00:00.000Z', seenLast, newer);
    const before = db.prepare('SELECT * FROM jobs').all();

    const response = await getJobs();
    t.equal(response.statusCode, 200);
    t.equal(response.headers['cache-control'], 'no-store');
    t.same(response.json(), { jobs: [
      { url: newer, title: null, company: null, lastSeen: seenLast },
      { url: older, title: 'Engineer', company: 'Example', lastSeen: seenFirst },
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
