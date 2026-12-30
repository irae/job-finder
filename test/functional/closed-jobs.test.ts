import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { views } from '../../src/jobs/job.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { inboxAgreement, seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const closedAt = '2026-03-04T05:06:07.000Z';
const app = testApp(t, {
  now: () => new Date(closedAt),
  jev: async input => ({ model: 'jev-test', usage: { input_tokens: 1, output_tokens: 1 },
    answers: Object.fromEntries(Object.keys(input.questions).map(id => [id, { type: 'noul', noul: 0.9 }])) }),
});

const post = (path: string, payload: object = {}, headers = {}) => inject(app.handler, { method: 'POST', url: path, payload, headers });
const { pairingToken } = (await post('/api/agent/pairing-token')).json() as { pairingToken: string };
const { token } = (await post('/api/agent/pair', { pairingToken, name: 'Test' })).json() as { token: string };
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

const jobUrl = (name: string) => `https://example.com/${name}`;
const api = (name: string) => `/api/jobs/${encodeJobId(jobUrl(name))}`;
const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
t.teardown(() => db.close());

async function add(name: string, flags: object = {}, { started = false, page = true } = {}) {
  const response = await post('/api/intake', { source: 'synthetic', jobs: [{ url: jobUrl(name), title: name }] });
  t.equal(response.statusCode, 200, response.body);
  if (page) seedJobPage(app, jobUrl(name), `Description of ${name}`);
  if (started) t.equal((await post(`${api(name)}/apply`)).statusCode, 200);
  await setJobFlags(app, jobUrl(name), flags);
}
async function report(name: string, blocker: string, reason?: string) {
  const response = await post(`/api/agent/jobs/${encodeJobId(jobUrl(name))}/blocker`, { blocker, reason }, headers);
  t.equal(response.statusCode, 200, response.body);
  return response.json();
}
const job = async (name: string) => (await inject(app.handler, api(name))).json().job;
async function viewsOf(name: string) {
  const found: string[] = [];
  for (const view of views) {
    const { jobs } = (await inject(app.handler, `/api/jobs?view=${view}&incomplete=true&limit=1000`)).json();
    if (jobs.some((item: { title: string }) => item.title === name)) found.push(view);
  }
  return found;
}
const tracking = (name: string) => ({ ...db.prepare('SELECT closed, closed_reason, closed_at, closed_since, closed_final, inconclusive_count, inconclusive_since, closed_auto_archived, archived FROM jobs WHERE url = ?').get(jobUrl(name)) });
const cleared = { closed: 0, closed_reason: null, closed_at: null, closed_since: null, closed_final: 0, inconclusive_count: 0, inconclusive_since: null, closed_auto_archived: 0 };

t.test('each closing report keeps its own Apply Blocker and close reason and auto-archives an Inbox Job', async t => {
  for (const blocker of ['job-not-found', 'job-unavailable', 'job-closed']) {
    for (const read of [false, true]) {
      const name = `${blocker}-${read}`;
      await add(name, { read });
      const expected = { applied: null, archived: true, applyBlocker: blocker, applyBlockerReason: 'Gone', applyBlockerAt: closedAt,
        closed: true, closedReason: `agent:${blocker}` };
      t.same(await report(name, blocker, 'Gone'), { id: encodeJobId(jobUrl(name)), ...expected });
      t.match(await job(name), { ...expected, closedAt, read, description: `Description of ${name}`, state: null });
      t.same(await viewsOf(name), ['archived']);
      t.match(tracking(name), { closed_auto_archived: 1, closed_since: null, closed_final: 0 });
    }
  }
});

t.test('closing clears Started, and keeps Starred and Applied Jobs un-archived', async t => {
  await add('started', {}, { started: true });
  t.match(await report('started', 'job-closed'), { applied: null, archived: true });
  t.same(await viewsOf('started'), ['archived']);

  await add('starred', { starred: true });
  t.match(await report('starred', 'job-closed'), { archived: false, closed: true });
  t.same(await viewsOf('starred'), ['starred']);
  t.match(tracking('starred'), { closed_auto_archived: 0 });

  await add('starred-started', { starred: true }, { started: true });
  t.match(await report('starred-started', 'job-closed'), { applied: null, archived: false });
  t.same(await viewsOf('starred-started'), ['starred']);

  await add('applied', { applied: 'user-confirmed' });
  const { appliedAt } = await job('applied');
  t.match(await report('applied', 'job-closed'), { applied: 'user-confirmed', archived: false });
  t.equal((await job('applied')).appliedAt, appliedAt);
  t.same(await viewsOf('applied'), ['applied']);
  t.match(tracking('applied'), { closed_auto_archived: 0 });

  await add('archived', { archived: true });
  await report('archived', 'job-closed');
  t.match(tracking('archived'), { archived: 1, closed_auto_archived: 0 });
});

t.test('other blockers archive the Job without closing it, and make an earlier auto-archive deliberate', async t => {
  for (const blocker of ['candidate-ineligible', 'other']) {
    await add(blocker, { starred: true }, { started: true });
    t.match(await report(blocker, blocker, 'Reason'), { applied: null, archived: true, closed: false, closedReason: null });
    t.same(await viewsOf(blocker), ['archived']);
  }
  await add('closed-then-ineligible');
  await report('closed-then-ineligible', 'job-closed');
  t.match(await report('closed-then-ineligible', 'candidate-ineligible'), { closed: true, closedReason: 'agent:job-closed' });
  t.match(tracking('closed-then-ineligible'), { archived: 1, closed_auto_archived: 0 });
});

t.test('a repeated closing report keeps the auto-archive', async t => {
  await add('repeated');
  await report('repeated', 'job-not-found');
  t.match(await report('repeated', 'job-closed'), { closedReason: 'agent:job-closed' });
  t.match(tracking('repeated'), { archived: 1, closed_auto_archived: 1 });
});

t.test('Apply, Mark Applied, Apply Proof and Restore clear Closed, its streaks and its final result', async t => {
  const proof = { submittedAt: closedAt, url: jobUrl('proof'), fields: { name: 'Candidate' } };
  const actions = {
    apply: { act: () => post(`${api('apply')}/apply`), archived: 0, views: ['started'] },
    'mark-applied': { act: () => inject(app.handler, { method: 'PUT', url: `${api('mark-applied')}/flags`, payload: { applied: 'user-confirmed' } }), archived: 1, views: ['archived'] },
    proof: { act: () => post(`${api('proof')}/apply-proof`, proof, headers), archived: 1, views: ['archived'] },
    restore: { act: () => inject(app.handler, { method: 'PUT', url: `${api('restore')}/flags`, payload: { archived: false } }), archived: 0, views: ['inbox', 'unread'] },
  };
  for (const [name, { act, archived, views }] of Object.entries(actions)) {
    await add(name);
    await report(name, 'job-closed');
    db.prepare('UPDATE jobs SET closed_since = ?, closed_final = 1, inconclusive_count = 2, inconclusive_since = ? WHERE url = ?').run(closedAt, closedAt, jobUrl(name));
    const response = await act();
    t.equal(response.statusCode, 200, response.body);
    t.same(tracking(name), { ...cleared, archived }, name);
    t.match(await job(name), { closed: false, closedReason: null, closedAt: null });
    t.same(await viewsOf(name), views, name);
  }
  t.equal((await job('restore')).applyBlocker, 'job-closed');
});

t.test('only restoring an Archived Job clears Closed; other flags leave it', async t => {
  await add('kept', { starred: true });
  await report('kept', 'job-closed');
  for (const flags of [{ read: true }, { archived: false }, { archived: true }]) {
    await setJobFlags(app, jobUrl('kept'), flags);
    t.equal((await job('kept')).closed, true);
  }
  t.match(tracking('kept'), { archived: 1, closed_auto_archived: 0 });
});

t.test('a Closed Job that stops being Starred or Applied is auto-archived instead of leaving every view', async t => {
  await add('unstarred', { starred: true });
  await add('unmarked', { applied: 'user-confirmed' });
  for (const [name, flags] of [['unstarred', { starred: false }], ['unmarked', { applied: null }]] as const) {
    await report(name, 'job-closed');
    const response = await inject(app.handler, { method: 'PUT', url: `${api(name)}/flags`, payload: flags });
    t.match(response.json(), { ...flags, archived: true, closed: true });
    t.same(await viewsOf(name), ['archived']);
    t.match(tracking(name), { closed_auto_archived: 1 });
  }
});

t.test('Closed Jobs without a Description stay visible, can be Starred, and are not Invalid', async t => {
  await add('no-page', { starred: true }, { page: false });
  await add('failed-page', { applied: 'user-confirmed' }, { page: false });
  await add('archived-failed-page', {}, { page: false });
  for (const name of ['failed-page', 'archived-failed-page']) db.prepare("UPDATE jobs SET page_check = 'failed' WHERE url = ?").run(jobUrl(name));
  for (const name of ['no-page', 'failed-page', 'archived-failed-page']) await report(name, 'job-closed');
  for (const [view, name] of [['starred', 'no-page'], ['applied', 'failed-page'], ['archived', 'archived-failed-page']]) {
    const { jobs } = (await inject(app.handler, `/api/jobs?view=${view}&limit=1000`)).json();
    t.ok(jobs.some((item: { title: string }) => item.title === name), `${name} without the Incomplete toggle`);
  }
  await setJobFlags(app, jobUrl('failed-page'), { starred: true });
  const invalid = (await inject(app.handler, '/api/judgment/preview-jobs?group=invalid')).json();
  t.same(invalid.jobs, []);
});

t.test('lists, counts and detail agree on Closed Jobs in every view', async () => {
  await add('open');
  for (const view of views) for (const incomplete of [true, false]) await inboxAgreement(app, `view=${view}&incomplete=${incomplete}`);
});

t.test('closing keeps the Description, Judgments and cached Job Page', async t => {
  await add('judged', { starred: true });
  const prompt = { id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
    questions: [{ id: 10, kind: 'noul', instructions: 'Fits?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt })).statusCode, 200);
  await setPipeline(app, { scoring: [1] });
  const preview = await post('/api/judgment/preview', { promptId: 1, jobUrl: jobUrl('judged'), group: 'starred' });
  t.equal(preview.statusCode, 200, preview.body);
  const read = async () => {
    const { job: { description }, judgments, debug } = (await inject(app.handler, api('judged'))).json();
    return { description, judgments, jobPage: debug.jobPage };
  };
  const before = await read();
  t.match(before, { description: 'Description of judged', judgments: [{ state: 'Answered' }], jobPage: { status: 200 } });
  await report('judged', 'job-closed');
  t.same(await read(), before);
});
