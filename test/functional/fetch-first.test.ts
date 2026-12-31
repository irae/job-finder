import { strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp, type AppOptions } from '../../src/app.ts';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import { inProcessPipelineQueue } from '../../src/pipeline/queue.ts';
import { inboxAgreement, seedJobPage, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = 'https://example.com/jobs/test-engineer';
const body = 'Design reliable test systems and maintain the tools the team uses to verify each release. '.repeat(5).trim();
const page = (text = body, status = 200): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: url, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});
const question = { kind: 'noul', instructions: 'Question?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] };

const pipelineBindings = { descriptionCheck: 1, scoring: [2], finalScore: 3 };
const submit = (app: Pick<ReturnType<typeof testApp>, 'handler'>, description?: string) =>
  inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url, description }] } });
const retry = (app: Pick<ReturnType<typeof testApp>, 'handler'>) =>
  inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url)}/judge`, payload: { mode: 'missing' } });
const preview = (app: Pick<ReturnType<typeof testApp>, 'handler'>, group = 'not-run') =>
  inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group, jobUrl: url } });

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function setup(t: Parameters<typeof testApp>[0], initial: FetchedJobPage | Error = page(), overrides: AppOptions = {}) {
  const checks: string[] = [], fetches: string[] = [], scored: string[] = [];
  let response = initial;
  let now = '2026-12-29T00:00:00.000Z';
  const options: AppOptions = {
    now: () => new Date(now),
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
    ...overrides,
  };
  const app = testApp(t, options);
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
  await setPipeline(app, pipelineBindings);
  return {
    app, options, checks, fetches, scored, setResponse: (next: FetchedJobPage | Error) => { response = next; }, setNow: (at: string) => { now = at; },
    async submit(description?: string) {
      const intake = await submit(app, description);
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
    debug: { lastCheck: { outcome: 'closed:http-404', streakStartedAt: '2026-12-29T00:00:00.000Z', final: false } } });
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

for (const action of ['run', 'retry', 'resubmit'] as const) {
  t.test(`${action} fetches a missing Job Page after Intake timed out without a description`, async t => {
    const job = await setup(t, new Error('Timeout'));
    await job.submit();
    job.setResponse(page());
    if (action === 'run') {
      const started = await inject(job.app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true } });
      t.equal(started.statusCode, 202, started.body);
      await job.app.runner.idle();
    } else if (action === 'resubmit') await job.submit();
    else {
      const response = await retry(job.app);
      t.equal(response.statusCode, 200, response.body);
    }
    t.same(job.fetches, [url, url]);
    t.match(await job.detail(), { job: { description: body }, debug: { description: 'page' } });
  });
}

t.test('a Preview fetches the first Job Page after Intake arrived with the Pipeline disabled', async t => {
  const job = await setup(t);
  await setPipeline(job.app, {});
  await job.submit();
  t.same(job.fetches, []);
  await setPipeline(job.app, pipelineBindings);
  const result = await preview(job.app);
  t.equal(result.statusCode, 200, result.body);
  t.same(job.fetches, [url]);
  t.match(await job.detail(), { job: { description: body } });
});

t.test('a retry fetches the first Job Page after restarting mid-fetch', async t => {
  const started = gate();
  let fetches = 0;
  const job = await setup(t, page(), { fetchPage: async (_target, signal) => {
    if (++fetches > 1) return page();
    started.release();
    return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }));
  } });
  t.equal((await submit(job.app)).statusCode, 200);
  await started.promise;
  await job.app.close();
  const reopened = createApp(job.app.dataDir, job.options);
  t.teardown(() => reopened.close());
  t.equal((await retry(reopened)).statusCode, 200);
  t.equal(fetches, 2);
  t.match((await inject(reopened.handler, `/api/jobs/${encodeJobId(url)}`)).json(), { job: { description: body } });
});

t.test('after restart a retry honors a persisted Job Page deferral and fetches after Retry-After', async t => {
  const job = await setup(t, { kind: 'rate-limited', status: 429, retryAfter: '60' });
  await job.submit();
  await job.app.close();
  const reopened = createApp(job.app.dataDir, job.options);
  t.teardown(() => reopened.close());
  job.setResponse(page());
  t.same((await retry(reopened)).json(), { pending: true });
  t.same(job.fetches, [url]);
  job.setNow('2026-12-29T00:01:00.000Z');
  t.equal((await retry(reopened)).statusCode, 200);
  t.same(job.fetches, [url, url]);
  t.match((await inject(reopened.handler, `/api/jobs/${encodeJobId(url)}`)).json(), { job: { description: body } });
});

for (const source of ['cache', 'intake'] as const) {
  t.test(`Pipeline attempts make no live request when there is only a ${source === 'cache' ? 'cached, failed Job Page' : 'passed Intake description'}`, async t => {
    const job = await setup(t, source === 'cache' ? page('Unusable short shell. '.repeat(24)) : page('', 403));
    await job.submit(source === 'intake' ? body : undefined);
    job.setResponse(page());
    if (source === 'intake') await job.flags({ starred: true });
    const previewed = await preview(job.app, source === 'cache' ? 'invalid' : 'starred');
    t.equal(previewed.statusCode, 200, previewed.body);
    t.equal((await retry(job.app)).statusCode, 200);
    const run = await inject(job.app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true } });
    t.equal(run.statusCode, 202, run.body);
    await job.app.runner.idle();
    t.same(job.fetches, [url]);
  });
}

t.test('after a Threshold change, a Run over Invalid Jobs re-checks the cached Job Page without fetching or asking JEV again', async t => {
  const job = await setup(t, page('Unusable short shell. '.repeat(24)));
  await job.submit();
  t.match(await job.detail(), { job: { state: 'Invalid' } });
  const saved = await inject(job.app.handler, { method: 'PUT', url: '/api/prompts/1', payload: { id: 1, title: 'Prompt 1', context: '<Job>', questions: [{ ...question, id: 10, threshold: 0.05 }], summary: '', enabled: false, archived: false } });
  t.equal(saved.statusCode, 200, saved.body);
  const run = await inject(job.app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['invalid'] } });
  t.equal(run.statusCode, 202, run.body);
  await job.app.runner.idle();
  t.match(await job.detail(), { job: { state: null, description: /^Unusable short shell/ }, debug: { page: { result: 'passed' } } });
  t.equal(job.fetches.length, 1);
  t.equal(job.checks.length, 1);
});

t.test('Intake follows an in-flight Preview when a live fetch is still pending', async t => {
  const started = gate(), scoring = gate(), consume = gate();
  const queue = inProcessPipelineQueue();
  const job = await setup(t, page(), {
    pipelineQueue: { ...queue, consume: async () => { await consume.promise; return queue.consume(); } },
    jev: async input => {
      if (input.questions[10]) return { model: 'test', answers: { 10: { type: 'noul', noul: 0.9 } } };
      if (input.questions[20]) {
        started.release();
        await scoring.promise;
        return { model: 'test', answers: { 20: { type: 'noul', noul: 0.9 } } };
      }
      return { model: 'test', answers: { 30: { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' },
        probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 } } };
    },
  });
  await setPipeline(job.app, {});
  await job.submit();
  seedJobPage(job.app, url, body);
  await setPipeline(job.app, pipelineBindings);
  t.equal((await submit(job.app, 'Updated feed')).statusCode, 200);
  const previewing = preview(job.app);
  try {
    await Promise.race([started.promise, previewing.then(result => { throw new Error(`Preview did not start scoring: ${result.body}`); })]);
    consume.release();
    await setImmediate();
    t.same(job.fetches, [], 'Intake waits for Preview');
  } finally { consume.release(); scoring.release(); }
  t.equal((await previewing).statusCode, 200);
  await job.app.pipeline.idle();
  t.same(job.fetches, [url], 'Intake checks the live page after Preview');
  t.match(await job.detail(), { debug: { lastCheck: { outcome: 'open' } } });
});

t.test('Closed resubmission retries unchanged Intake until the result is final, then only updates last seen', async t => {
  const job = await setup(t, page('', 410));
  await job.submit('Stale feed');
  job.setNow('2026-12-31T00:00:00.001Z');
  await job.submit('Stale feed');
  job.setNow('2027-01-01T00:00:00.000Z');
  job.setResponse(page());
  await job.submit('New feed');
  t.same(job.fetches, [url, url]);
  t.same(job.checks, []);
  t.match(await job.detail('archived'), {
    job: { closed: true, lastSeen: '2027-01-01T00:00:00.000Z' },
    debug: { lastCheck: { at: '2026-12-31T00:00:00.001Z', outcome: 'closed:http-410', final: true } },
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
    t.match(reopened, { job: { closed: false, description: body, archived: manual }, debug: { lastCheck: { outcome: 'reopened', streakStartedAt: null } } });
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

async function refresh(app: ReturnType<typeof testApp>) {
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/refresh/start', payload: { skipCheckedWithinDays: 0 } });
  strictEqual(started.statusCode, 202, started.body);
  await app.runner.idle();
  const { runs } = (await inject(app.handler, '/api/runs')).json();
  return runs[0];
}

t.test('a meaningful update found by a Refresh Run is scored without re-fetching or rechecking the page', async t => {
  const job = await setup(t);
  await job.submit();
  await setCandidateDocument(job.app, 'preferences', 'Kubernetes');
  const changed = `${body} Kubernetes.`;
  job.setResponse(page(changed));
  t.match(await refresh(job.app), { kind: 'refresh', status: 'completed', jobsFinished: 1 });
  await job.app.pipeline.idle();
  t.same(job.fetches, [url, url], 'queued scoring reuses the checked page');
  t.same(job.checks, [body, changed]);
  t.match(await job.detail(), { job: { description: changed }, judgments: [{ state: 'Answered' }, { state: 'Answered' }] });
});

t.test('an inconclusive check and a changed page rejected by JEV preserve the previous Description and Judgments', async t => {
  const job = await setup(t);
  await job.submit('Old feed');
  const before = await job.detail();
  job.setResponse(page('', 503));
  await job.submit('New feed');
  const inconclusive = await job.detail();
  t.match(inconclusive, { job: { closed: false, description: body }, debug: { lastCheck: { outcome: 'inconclusive:http-5xx', inconclusiveCount: 1 } } });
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
  await setCandidateDocument(job.app, 'preferences', 'Kubernetes');
  await job.submit('Old feed');
  const updated = `${body} Kubernetes.`;
  job.setResponse(page(updated));
  await job.submit('New feed');
  t.same(job.checks, [body, updated]);
  t.ok(job.scored.includes(updated));
  t.match(await job.detail(), { job: { description: updated, closed: false }, debug: { lastCheck: { outcome: 'updated' } } });
});

t.test('a small edit is meaningful for a term in the Candidate Preferences, never for one in the Profile', async t => {
  const job = await setup(t);
  await setCandidateDocument(job.app, 'profile', 'Kubernetes');
  await setCandidateDocument(job.app, 'preferences', 'Canada');
  await job.submit();
  job.setResponse(page(body + ' Kubernetes experience required.'));
  await job.submit('Changed feed text');
  t.match(await job.detail(), { job: { description: body }, debug: { lastCheck: { outcome: 'open' } } });
  job.setResponse(page(body + ' Located in Canada.'));
  await job.submit('Feed text changed again');
  t.match(await job.detail(), { job: { description: body + ' Located in Canada.' }, debug: { lastCheck: { outcome: 'updated' } } });
});

t.test('a live 429 preserves the cache and a later check before Retry-After makes no request', async t => {
  const job = await setup(t);
  await job.submit();
  job.setResponse({ kind: 'rate-limited', status: 429, retryAfter: '60' });
  t.match(await refresh(job.app), { kind: 'refresh', status: 'completed', jobsDeferred: 1 });
  job.setNow('2026-12-29T00:00:30.000Z');
  job.setResponse(page());
  t.match(await refresh(job.app), { kind: 'refresh', status: 'completed', jobsDeferred: 1 });
  t.same(job.fetches, [url, url]);
  t.same(job.checks, [body]);
  t.match(await job.detail(), { job: { description: body, closed: false },
    debug: { page: { result: 'passed' }, lastCheck: { outcome: 'deferred:http-429', at: '2026-12-29T00:00:00.000Z' } } });
});

const posting = (name: string) => readFileSync(new URL(`../fixtures/job-pages/${name}`, import.meta.url));
const savedPages = (app: { dataDir: string }) => {
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'), { readOnly: true });
  try { return db.prepare('SELECT url, via, method, description, metadata, raw_file AS rawFile FROM job_pages ORDER BY url').all() as { url: string; via: string; method: string; description: string; metadata: string; rawFile: string }[]; }
  finally { db.close(); }
};

t.test('a live check extracts the Description and keeps the raw Job Page', async t => {
  const job = await setup(t, { ...page(), body: posting('json-ld.html') } as FetchedJobPage);
  await job.submit('Submitted text');
  const [saved] = savedPages(job.app);
  t.match(saved, { via: 'http', method: 'json-ld', description: /^## About the role\n/ });
  t.match(JSON.parse(saved!.metadata), { posting: { applicantLocation: ['Canada', 'United States'] }, labels: { location: ['Canada only'] }, meta: { title: ['Senior Software Engineer'] } });
  t.same(readFileSync(join(job.app.dataDir, saved!.rawFile)), posting('json-ld.html'));
  t.match(await job.detail(), { job: { description: /^## About the role\n/ } });
});

t.test('a later live check passes on the cached final URL and keeps the old raw file when a posting API answers', async t => {
  const finalUrls: (string | undefined)[] = [];
  const cachedFinalUrl = 'https://apply.workable.com/acme/j/9A1B2C3D4E';
  const job = await setup(t, page(), { fetchPage: async (_target, _signal, finalUrl) => {
    finalUrls.push(finalUrl);
    return finalUrl
      ? { kind: 'page', via: 'workable', status: 200, finalUrl: 'https://apply.workable.com/api/v2/accounts/acme/jobs/9A1B2C3D4E', contentType: 'application/json', body: posting('workable.json') }
      : { ...page(), finalUrl: cachedFinalUrl } as FetchedJobPage;
  } });
  await job.submit('First text');
  const [first] = savedPages(job.app);
  await job.submit('Second text');
  t.same(finalUrls, [undefined, cachedFinalUrl]);
  const [second] = savedPages(job.app);
  t.match(second, { via: 'workable', method: 'workable' });
  t.not(second!.rawFile, first!.rawFile);
  t.match(readFileSync(join(job.app.dataDir, first!.rawFile), 'utf8'), body);
});

t.test('a malformed posting URL and an unexpected posting shape do not stop the queue', async t => {
  const bad = 'https://acme.wd5.myworkdayjobs.com/External/job/%E0%A4%A/Dev_R9';
  const unexpected = 'https://jobs.smartrecruiters.com/Acme/744000158320111-title';
  const job = await setup(t, page(), { fetchPage: async target => target === url ? page() : {
    kind: 'page', via: 'smartrecruiters', status: 200, finalUrl: unexpected, contentType: 'application/json',
    body: Buffer.from(JSON.stringify({ jobAd: { sections: { jobDescription: { title: 5, text: '<p>Real text</p>' } } } })),
  } });
  const intake = await inject(job.app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: bad }, { url: unexpected }, { url }] } });
  t.equal(intake.statusCode, 200, intake.body);
  await job.app.pipeline.idle();
  for (const target of [bad, unexpected]) {
    const detail = (await inject(job.app.handler, `/api/jobs/${encodeJobId(target)}`)).json();
    t.match(detail, { job: { description: null }, debug: { lastCheck: { outcome: /^inconclusive/ } } });
  }
  t.match(await job.detail(), { job: { description: body } });
});
