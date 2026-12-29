import { strictEqual } from 'node:assert';
import { inject } from 'light-my-request';
import t from 'tap';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import { inboxAgreement, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = 'https://example.com/jobs/test-engineer';
const body = 'Design reliable test systems and maintain the tools the team uses to verify each release. '.repeat(5).trim();
const page = (text = body, status = 200): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: url, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});
const question = { kind: 'noul', instructions: 'Question?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] };

async function setup(t: Parameters<typeof testApp>[0], initial: FetchedJobPage | Error = page()) {
  const checks: string[] = [], fetches: string[] = [], scored: string[] = [];
  let response = initial;
  let now = '2026-12-29T00:00:00.000Z';
  const app = testApp(t, {
    maxClosedFetches: 2, now: () => new Date(now),
    fetchPage: async target => {
      fetches.push(target);
      if (response instanceof Error) throw response;
      return response;
    },
    jev: async (input: JevInput) => {
      if (input.questions[10]) {
        checks.push(input.state);
        return { model: 'test', answers: { 10: { type: 'noul', noul: input.state.includes('Unusable') ? 0.1 : 0.9 } } };
      }
      scored.push(input.state);
      return { model: 'test', answers: input.questions[20] ? { 20: { type: 'noul', noul: 0.9 } } : { 30: {
        type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9,
      } } };
    },
  });
  for (const [id, context, questions] of [
    [1, '<Job>', [{ ...question, id: 10 }]],
    [2, '<Job>', [{ ...question, id: 20 }]],
    [3, '<Outlet>', [{ ...question, id: 30, kind: 'score', criteria: [
      { id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' },
    ] }]],
  ] as const) {
    const saved = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${id}`, payload: { id, title: `Prompt ${id}`, context, questions, summary: '', enabled: false, archived: false } });
    strictEqual(saved.statusCode, 200, saved.body);
  }
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  return {
    app, checks, fetches, scored, setResponse: (next: FetchedJobPage | Error) => { response = next; }, setNow: (at: string) => { now = at; },
    async submit(description?: string) {
      const intake = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url, description }] } });
      strictEqual(intake.statusCode, 200, intake.body);
      await app.pipeline.idle();
    },
    async detail(view = 'inbox') {
      const result = await inject(app.handler, `/api/jobs/${encodeJobId(url)}?view=${view}`);
      strictEqual(result.statusCode, 200, result.body);
      return result.json();
    },
    flags: (flags: object) => setJobFlags(app, url, flags),
  };
}

t.test('new Intake checks and scores the live Job Page, not the submitted description', async t => {
  const job = await setup(t);
  await job.submit('Sent by the Source');
  t.same(job.fetches, [url]);
  t.same(job.checks, [body]);
  t.equal(job.scored[0], body);
  t.match(await job.detail(), { job: { description: body, closed: false }, debug: { description: 'page' } });
});

t.test('a new 404 becomes Closed and auto-archives without checking the submitted text', async t => {
  const job = await setup(t, page('', 404));
  await job.submit('Sent by a stale Source');
  t.same(job.fetches, [url]);
  t.same(job.checks, []);
  t.same(job.scored, []);
  t.match(await job.detail('archived'), { job: { closed: true, closedReason: 'http-404', archived: true },
    debug: { lastCheck: { outcome: 'closed:http-404', closedFetches: 1 } } });
  t.equal((await inboxAgreement(job.app)).total, 0);
});

for (const first of [page('', 403), page('Unusable short shell. '.repeat(24)), new Error('Timeout')]) {
  t.test(`new Intake falls back to the submitted text after ${first instanceof Error ? 'a timeout' : first.kind === 'page' && first.status}`, async t => {
    const job = await setup(t, first);
    await job.submit('Sent by the Source');
    t.same(job.checks, first instanceof Error || first.kind !== 'page' || first.status === 403
      ? ['Sent by the Source'] : ['Unusable short shell. '.repeat(24).trim(), 'Sent by the Source']);
    t.match(await job.detail(), { job: { description: 'Sent by the Source', closed: false }, debug: { description: 'intake' } });
  });
}

t.test('Closed resubmission retries unchanged Intake below the cap and otherwise only updates last seen', async t => {
  const job = await setup(t, page('', 410));
  await job.submit('Stale feed');
  await job.submit('Stale feed');
  job.setNow('2026-12-30T00:00:00.000Z');
  job.setResponse(page());
  await job.submit('New feed');
  t.same(job.fetches, [url, url]);
  t.same(job.checks, []);
  t.match(await job.detail('archived'), {
    job: { closed: true, lastSeen: '2026-12-30T00:00:00.000Z' },
    debug: { lastCheck: { at: '2026-12-29T00:00:00.000Z', outcome: 'closed:http-410', closedFetches: 2 } },
  });
});

for (const manual of [false, true]) {
  t.test(`a live fetch reopens a Job without clearing ${manual ? 'manual' : 'anything but automatic'} archiving`, async t => {
    const job = await setup(t);
    await job.submit('Old feed');
    if (manual) await job.flags({ archived: true });
    job.setResponse(page('', 404));
    await job.submit('New feed');
    const closed = await job.detail('archived');
    t.match(closed, { job: { closed: true, description: body, archived: true }, debug: { page: { result: 'passed' } } });
    job.setResponse(page(`Posted 3 days ago\n${body}`));
    await job.submit('New feed');
    const reopened = await job.detail(manual ? 'archived' : 'inbox');
    t.match(reopened, { job: { closed: false, description: body, archived: manual }, debug: { lastCheck: { outcome: 'reopened', closedFetches: 0 } } });
    t.same(reopened.judgments, closed.judgments);
    t.same(job.checks, [body]);
  });
}

t.test('an unchanged live page supplies a baseline to an Intake-only Job without changing its Description', async t => {
  const job = await setup(t, page('', 503));
  await job.submit(body);
  const before = await job.detail();
  job.setResponse(page(`**${body}**`));
  await job.submit('An altered feed');
  const after = await job.detail();
  t.match(after, { job: { description: body }, debug: { description: 'intake', jobPage: { status: 200 }, page: { result: null } } });
  t.same(after.judgments, before.judgments);
  t.same(job.checks, [body]);
  const result = await inject(job.app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url)}/judge`, payload: { mode: 'missing' } });
  t.equal(result.statusCode, 200, result.body);
  t.same(job.fetches, [url, url]);
  t.same(job.checks, [body]);
});

t.test('a meaningful update only checks the Job Page and leaves scoring to the Refresh Run caller', async t => {
  const job = await setup(t);
  await job.submit();
  await setCandidateDocument(job.app, 'preferences', 'Kubernetes');
  const changed = `${body} Kubernetes.`;
  job.setResponse(page(changed));
  const firstScoring = [...job.scored];
  t.match(await job.app.pipeline.engine.refreshJob(encodeJobId(url)), { outcome: 'updated', descriptionChanged: true, jevCalls: 1 });
  t.same(job.scored, firstScoring, 'live evaluation does not score inline');
  t.match(await job.detail(), { job: { description: changed }, judgments: [{ state: 'Stale' }, { state: 'Answered' }] });
  job.app.pipeline.enqueue(encodeJobId(url));
  await job.app.pipeline.idle();
  t.same(job.fetches, [url, url], 'queued scoring reuses the checked page');
  t.same(job.checks, [body, changed]);
  t.match(await job.detail(), { judgments: [{ state: 'Answered' }, { state: 'Answered' }] });
});

t.test('an inconclusive check and a changed page rejected by JEV preserve the previous Description and Judgments', async t => {
  const job = await setup(t);
  await job.submit('Old feed');
  const before = await job.detail();
  job.setResponse(page('', 503));
  await job.submit('New feed');
  const inconclusive = await job.detail();
  t.match(inconclusive, { job: { closed: false, description: body }, debug: { lastCheck: { outcome: 'inconclusive:http-5xx', closedFetches: 0 } } });
  t.same(inconclusive.judgments, before.judgments);
  job.setResponse(page('Unusable directory of contacts and terms for the applicant portal web service. '.repeat(12)));
  await job.submit('Another new feed');
  const closed = await job.detail('archived');
  t.match(closed, { job: { closed: true, closedReason: 'description-check-failed', description: body }, debug: { page: { result: 'passed' } } });
  t.same(closed.judgments, before.judgments);
  t.equal(job.checks.length, 2);
});

t.test('Intake runs the Pipeline on a meaningfully updated page, not the changed feed text', async t => {
  const job = await setup(t);
  await setCandidateDocument(job.app, 'profile', 'Kubernetes');
  await job.submit('Old feed');
  const updated = `${body} Kubernetes.`;
  job.setResponse(page(updated));
  await job.submit('New feed');
  t.same(job.checks, [body, updated]);
  t.ok(job.scored.includes(updated));
  t.match(await job.detail(), { job: { description: updated, closed: false }, debug: { lastCheck: { outcome: 'updated' } } });
});

t.test('a live 429 preserves the cache and a later check before Retry-After makes no request', async t => {
  const job = await setup(t);
  await job.submit();
  job.setResponse({ kind: 'rate-limited', status: 429, retryAfter: '60' });
  const id = encodeJobId(url);
  const first = await job.app.pipeline.engine.refreshJob(id);
  t.match(first, { outcome: 'deferred', refreshAfter: '2026-12-29T00:01:00.000Z', jevCalls: 0 });
  job.setResponse(page());
  t.same(await job.app.pipeline.engine.refreshJob(id), first);
  t.same(job.fetches, [url, url]);
  t.same(job.checks, [body]);
  t.match(await job.detail(), { job: { description: body, closed: false },
    debug: { page: { result: 'passed' }, lastCheck: { outcome: 'deferred:http-429' } } });
});
