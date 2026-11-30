import t from 'tap';
import { inject } from 'light-my-request';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { openDatabase } from '../../src/store/database.ts';
import { fixture, testApp } from './helpers.ts';

const app = testApp(t);
const jobUrl = 'https://example.com/jobs/1';
const jobId = encodeJobId(jobUrl);

async function bearer() {
  const minted = await inject(app.handler, { method: 'POST', url: '/api/agent/pairing-token' });
  const { pairingToken } = minted.json() as { pairingToken: string };
  const paired = await inject(app.handler, { method: 'POST', url: '/api/agent/pair', payload: { pairingToken } });
  return { authorization: `Bearer ${(paired.json() as { token: string }).token}` };
}

async function seedJob() {
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: fixture('jobs') });
}

t.test('captures answers, validates input, paginates newest first, and retains snapshots after Job deletion', async t => {
  await seedJob();
  const existingDb = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    existingDb.exec("DROP TABLE apply_answers; DELETE FROM migrations WHERE name = '017_apply_answers.sql'");
  } finally { existingDb.close(); }
  const migrated = openDatabase(app.dataDir);
  try {
    t.equal((migrated.prepare('SELECT title FROM jobs WHERE url = ?').get(jobUrl) as { title: string }).title, 'Engineer');
    t.same(migrated.prepare('PRAGMA foreign_key_list(apply_answers)').all(), []);
    t.ok(migrated.prepare("SELECT name FROM migrations WHERE name = '017_apply_answers.sql'").get());
  } finally { migrated.close(); }
  const headers = await bearer();
  t.equal((await inject(app.handler, { method: 'GET', url: '/api/agent/answers', headers })).statusCode, 200);
  const saved = await inject(app.handler, {
    method: 'POST', url: `/api/agent/jobs/${jobId}/answers`, headers,
    payload: { answers: [{ question: '  Why here? ', answer: '  Because  ', field: 'q1' }] },
  });
  t.equal(saved.statusCode, 200, saved.body);
  t.same(Object.keys(saved.json()).sort(), ['capturedAt', 'id', 'saved']);
  t.equal(saved.json().saved, 1);

  const withHost = await inject(app.handler, {
    method: 'POST', url: `/api/agent/jobs/${jobId}/answers`, headers,
    payload: { host: 'jobs.ats.test', answers: [{ question: 'Role?', answer: 'Engineer', field: '' }, { question: 'Start?', answer: 'Soon' }] },
  });
  t.equal(withHost.json().saved, 2);
  const page = await inject(app.handler, { method: 'GET', url: '/api/agent/answers?limit=2&skip=1', headers });
  t.equal(page.statusCode, 200, page.body);
  t.equal(page.json().total, 3);
  t.equal(page.json().hasMore, false);
  t.same((page.json().answers as { question: string; host: string | null; company: string; title: string; answer: string; field: string | null }[]).map(row => [row.question, row.host, row.company, row.title, row.answer, row.field]), [
    ['Role?', 'jobs.ats.test', 'Example', 'Engineer', 'Engineer', null],
    ['Why here?', 'example.com', 'Example', 'Engineer', 'Because', 'q1'],
  ]);
  const newest = await inject(app.handler, { method: 'GET', url: '/api/agent/answers?limit=2', headers });
  const newestAnswers = newest.json().answers as { capturedAt: string }[];
  t.equal(newestAnswers[0]!.capturedAt, newestAnswers[1]!.capturedAt);
  for (const payload of [{ answers: [] }, { answers: [{ question: ' ', answer: 'a' }] }, { answers: [{ question: 'q', answer: ' ' }] }, {}]) {
    t.equal((await inject(app.handler, { method: 'POST', url: `/api/agent/jobs/${jobId}/answers`, headers, payload })).statusCode, 400);
  }
  t.equal((await inject(app.handler, { method: 'POST', url: `/api/agent/jobs/${encodeJobId('https://example.com/missing')}/answers`, headers, payload: { answers: [{ question: 'q', answer: 'a' }] } })).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'GET', url: '/api/agent/answers' })).statusCode, 401);
  t.equal((await inject(app.handler, { method: 'GET', url: '/api/agent/answers?limit=0', headers })).statusCode, 400);
  t.equal((await inject(app.handler, { method: 'GET', url: '/api/agent/answers?skip=-1', headers })).statusCode, 400);

  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try { db.prepare('DELETE FROM jobs WHERE url = ?').run(jobUrl); } finally { db.close(); }
  const afterDelete = await inject(app.handler, { method: 'GET', url: '/api/agent/answers?limit=1', headers });
  t.equal(afterDelete.json().total, 3);
  t.equal((afterDelete.json().answers as { company: string }[])[0]!.company, 'Example');
});

t.test('answers endpoints return 401 without a bearer token', async t => {
  t.equal((await inject(app.handler, { method: 'POST', url: `/api/agent/jobs/${jobId}/answers`, payload: { answers: [{ question: 'q', answer: 'a' }] } })).statusCode, 401);
});
