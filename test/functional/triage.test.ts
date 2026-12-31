import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { checkPages, testApp } from './helpers.ts';

const app = testApp(t);
const urls = ['https://example.com/a', 'https://example.com/b?x=1&y=ü', 'https://example.com/c', 'https://example.com/d'];
const [a, b, c, d] = urls as [string, string, string, string];

const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
t.teardown(() => db.close());

await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
  { url: a, title: 'A', postedAt: '2026-01-04' }, { url: b, title: 'B', postedAt: '2026-01-03' },
  { url: c, title: 'C', postedAt: '2026-01-02' }, { url: d, title: 'D', postedAt: '2026-01-01' },
] } });
db.prepare(`INSERT INTO job_pages VALUES (?, 'http', 404, ?, 'text/plain', 'job-pages/x', '2026-01-01', NULL, NULL, NULL)`).run(d, d); checkPages(db);
for (const url of [a, b, c]) db.prepare(`INSERT INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', 'Body', 'selector', NULL)`).run(url, url); checkPages(db);

const write = (url: string, flags: object) => inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url)}/flags`, payload: { ...flags } });
const list = async (view: string) => (await inject(app.handler, `/api/jobs?view=${view}`)).json().jobs.map((job: { title: string }) => job.title);
const counts = async () => (await inject(app.handler, '/api/jobs/counts')).json();
const detail = async (url: string, view: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url)}?view=${view}`)).json();

t.test('a new Job is in the Inbox and Unread only; Invalid Jobs stay out', async t => {
  t.same(await list('inbox'), ['A', 'B', 'C']);
  t.same(await list('unread'), ['A', 'B', 'C']);
  t.same(await list('starred'), []);
  t.same(await list('started'), []);
  t.same(await list('applied'), []);
  t.same(await list('archived'), []);
  t.same(await counts(), { inbox: 3, unread: 3, starred: 0, started: 0, applied: 0, archived: 0 });
  t.equal((await inject(app.handler, '/api/jobs?view=nope')).statusCode, 400);
});

t.test('one write sets Starred, Read and Archived by jobId, and answers with the flags', async t => {
  const response = await write(b, { starred: true });
  t.equal(response.statusCode, 200);
  t.same(response.json(), { id: encodeJobId(b), starred: true, read: false, archived: false, applied: null, closed: false });
  t.same(await list('starred'), ['B']);
  t.same((await write(a, { read: true })).json(), { id: encodeJobId(a), starred: false, read: true, archived: false, applied: null, closed: false });
  t.same(await list('unread'), ['B', 'C']);
  t.same(await list('inbox'), ['A', 'B', 'C']);
  t.same(await counts(), { inbox: 3, unread: 2, starred: 1, started: 0, applied: 0, archived: 0 });
  await write(a, { read: false });
  t.same(await list('unread'), ['A', 'B', 'C']);
});

t.test('archiving keeps the star and leaves Inbox, Unread and Starred; restoring returns Starred', async t => {
  await write(b, { archived: true });
  t.same(await list('inbox'), ['A', 'C']);
  t.same(await list('unread'), ['A', 'C']);
  t.same(await list('starred'), []);
  t.same(await list('archived'), ['B']);
  t.same(await counts(), { inbox: 2, unread: 2, starred: 0, started: 0, applied: 0, archived: 1 });
  t.same((await write(b, { archived: false })).json(), { id: encodeJobId(b), starred: true, read: false, archived: false, applied: null, closed: false });
  t.same(await list('starred'), ['B']);
  t.same(await list('archived'), []);
  await write(b, { archived: true });
  await write(b, { archived: false });
});

t.test('undo is the same write with the earlier values', async t => {
  await write(c, { archived: true });
  t.same(await list('archived'), ['C']);
  t.same((await write(c, { archived: false })).json(), { id: encodeJobId(c), starred: false, read: false, archived: false, applied: null, closed: false });
  t.same(await list('archived'), []);
  await write(b, { archived: true });
  await write(b, { archived: false });
  await write(b, { archived: true });
  t.same(await list('archived'), ['B']);
  await write(b, { starred: false });
  t.match((await write(b, { archived: false })).json(), { starred: false, archived: false });
  t.same(await list('starred'), []);
  await write(b, { starred: true });
});

t.test('star, archive, restore and Intake leave Read as it was', async t => {
  await write(a, { read: true });
  await write(a, { starred: true });
  await write(a, { archived: true });
  await write(a, { archived: false });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: a, title: 'A', postedAt: '2026-01-04', description: 'changed' }] } });
  t.same((await write(a, {})).json(), { id: encodeJobId(a), starred: true, read: true, archived: false, applied: null, closed: false });
  await write(a, { starred: false, read: false });
});

t.test('starring an Invalid Job is refused; an unknown id is 404; a bad body is 400', async t => {
  const refused = await write(d, { starred: true });
  t.equal(refused.statusCode, 409);
  t.same(await list('starred'), ['B']);
  t.equal((await write(d, { read: true })).statusCode, 200);
  t.equal((await write('https://example.com/missing', { starred: true })).statusCode, 404);
  t.equal((await write(a, { starred: 'yes' })).statusCode, 400);
  t.equal((await write(a, { archived: 1 })).statusCode, 400);
  t.equal((await write(a, { applied: 'yes' })).statusCode, 400);
  t.equal((await write(a, { applied: false })).statusCode, 400);
  t.equal((await write(a, { applied: 'apply-clicked' })).statusCode, 400);
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/jobs//flags', payload: { starred: true } })).statusCode, 404);
});

t.test('an already Starred Job that became Invalid can still be archived and restored', async t => {
  db.prepare('DELETE FROM job_pages WHERE url = ?').run(d);
  db.prepare('UPDATE jobs SET page_check = NULL WHERE url = ?').run(d);
  t.equal((await write(d, { starred: true })).statusCode, 200);
  db.prepare(`INSERT INTO job_pages VALUES (?, 'http', 404, ?, 'text/plain', 'job-pages/x', '2026-01-01', NULL, NULL, NULL)`).run(d, d); checkPages(db);
  t.equal((await write(d, { archived: true })).statusCode, 200);
  t.equal((await write(d, { archived: false })).statusCode, 200);
  t.equal((await write(d, { starred: false })).statusCode, 200);
  await write(d, { archived: true });
  const restored = await write(d, { archived: false });
  t.equal(restored.statusCode, 200);
  t.match(restored.json(), { archived: false, starred: false });
});

t.test('the old star endpoint is gone', async t => {
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/job/starred', payload: { url: a, starred: true } })).statusCode, 404);
});

t.test('Job detail steps Next and Previous within the view it came from', async t => {
  await write(a, { starred: true });
  await write(c, { starred: true });
  const inbox = await detail(b, 'inbox');
  t.equal(inbox.previous, encodeJobId(a));
  t.equal(inbox.next, encodeJobId(c));
  const starred = await detail(b, 'starred');
  t.equal(starred.previous, encodeJobId(a));
  t.equal(starred.next, encodeJobId(c));
  t.match(await detail(d, 'inbox'), { previous: null, next: null, hidden: true });
  await write(b, { archived: true });
  const archived = await detail(b, 'archived');
  t.equal(archived.job.archived, true);
  t.equal(archived.previous, null);
  t.equal(archived.next, null);
  t.equal((await detail(a, 'starred')).next, encodeJobId(c));
  const outside = await inject(app.handler, `/api/jobs/${encodeJobId(a)}?view=archived`);
  t.equal(outside.statusCode, 200);
  t.equal(outside.json().previous, null);
  t.same(inbox.job.starred, true);
  t.equal(typeof inbox.job.read, 'boolean');
});

t.test('Starred scope for Judgment excludes Archived Jobs', async t => {
  const samples = (await inject(app.handler, '/api/judgment/preview-jobs')).json();
  t.same(samples.jobs.map((job: { url: string }) => job.url), [a, c]);
});

t.test('Applied Jobs leave Inbox and Unread, stay in Starred unless Archived, and populate the Applied view', async t => {
  const marked = await write(a, { applied: 'user-confirmed' });
  t.equal(marked.statusCode, 200);
  t.same(marked.json(), { id: encodeJobId(a), starred: true, read: false, archived: false, applied: 'user-confirmed', closed: false });
  t.same(await list('inbox'), ['C']);
  t.same(await list('unread'), ['C']);
  t.same(await list('starred'), ['A', 'C']);
  t.same(await list('started'), []);
  t.same(await list('applied'), ['A']);
  t.same(await counts(), { inbox: 1, unread: 1, starred: 2, started: 0, applied: 1, archived: 1 });

  const appliedDetail = await detail(a, 'applied');
  t.equal(appliedDetail.job.applied, 'user-confirmed');
  t.match(appliedDetail.job.appliedAt, /^\d{4}-\d{2}-\d{2}T/);
  t.equal(appliedDetail.hidden, false);

  await write(a, { archived: true });
  t.same(await list('applied'), []);
  t.same(await list('starred'), ['C']);
  t.same(await list('archived'), ['A', 'B']);

  await write(a, { archived: false });
  t.same(await list('applied'), ['A']);
  t.same(await list('starred'), ['A', 'C']);

  await write(a, { applied: null });
  t.same(await list('applied'), []);
  t.same(await list('inbox'), ['A', 'C']);
  t.equal((await detail(a, 'inbox')).job.appliedAt, null);
});

t.test('started application states leave Inbox but are not Applied', async t => {
  db.prepare("UPDATE jobs SET applied = 'agent-acknowledged' WHERE url = ?").run(a);
  t.same(await list('inbox'), ['C']);
  t.same(await list('unread'), ['C']);
  t.same(await list('started'), ['A']);
  t.same(await list('starred'), ['A', 'C']);
  t.same(await list('applied'), []);
  t.same(await counts(), { inbox: 1, unread: 1, starred: 2, started: 1, applied: 0, archived: 1 });
  await write(a, { archived: true });
  t.same(await list('started'), []);
  await write(a, { archived: false });
  t.same(await list('started'), ['A']);
});
