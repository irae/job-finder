import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = (name: string) => `https://example.com/${name}`;
const noul = (id: number, instructions: string): PromptDraft['questions'][number] => ({
  id, kind: 'noul', instructions, yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [],
});
const check: PromptDraft = { id: 1, title: 'Check', summary: '', context: '<Job>', archived: false, enabled: false, questions: [noul(10, 'Usable?')] };
const scoring: PromptDraft = { id: 2, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: false, questions: [noul(20, 'Fit?')] };
const outlet: PromptDraft = { id: 3, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 30, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }] };
const answer = (input: JevInput, noulValue = 0.9) => ({
  model: 'jev-test',
  answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id, question.type === 'noul'
    ? { type: 'noul', noul: noulValue }
    : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }])),
});
const page = (target: string): FetchedJobPage => ({
  kind: 'page', via: 'http', status: 200, finalUrl: target, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${'A clear job page description with enough detail to judge. '.repeat(8)}</main></body></html>`),
});
const limited = (retryAfterMs = 10_000) => new JevError('JEV returned HTTP 429.', { httpStatus: 429, errorKind: 'http', retryAfterMs });

async function save(app: ReturnType<typeof testApp>, draft: PromptDraft) {
  const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
  strictEqual(response.statusCode, 200, response.body);
}

function passIntake(app: ReturnType<typeof testApp>, name: string) {
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try { db.prepare(`UPDATE jobs SET intake_check = 'passed' WHERE url = ?`).run(url(name)); }
  finally { db.close(); }
}

t.test('Prompt Preview, Description Check Auto, Outlet Preview, and a JEV batch share the gate', async t => {
  const calls: number[] = [];
  const fetches: string[] = [];
  let now = Date.parse('2026-12-07T12:00:00Z');
  let limitAt = Infinity;
  const app = testApp(t, {
    runTiming: { now: () => now, sleep: async ms => { now += ms; } },
    fetchPage: async target => { fetches.push(target); return page(target); },
    jev: async input => {
      calls.push(Number(Object.keys(input.questions)[0]));
      if (calls.length >= limitAt) throw limited();
      return answer(input);
    },
  });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: url('one'), description: 'First posting' },
    { url: url('two'), description: 'Second posting' },
    { url: url('three'), description: 'Third posting' },
  ] } });
  for (const name of ['one', 'two', 'three']) passIntake(app, name);
  await save(app, check);
  await save(app, scoring);
  await save(app, outlet);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  for (const name of ['one', 'two', 'three']) await setJobFlags(app, url(name), { starred: true });

  limitAt = 1;
  const preview = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: url('one'), group: 'starred', input: 'auto' } });
  t.equal(preview.statusCode, 200, preview.body);
  t.match(preview.json(), { results: [{ outcome: { status: 'Rate limited', retryAt: '2026-12-07T12:00:10.000Z', probing: false } }] });
  t.same(fetches, [], 'Auto Description Check does not fetch a Job Page on a JEV 429');
  t.same(calls, [10]);

  const blocked = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 2, group: 'starred', urls: [url('one'), url('two'), url('three')] } });
  t.match(blocked.json(), { answered: 0, failed: 0, unattempted: 3, results: [], rateLimit: { retryAt: '2026-12-07T12:00:10.000Z' } });
  t.same(calls, [10], 'a closed gate does not dispatch the rest of a batch');

  now += 60_000;
  calls.length = 0;
  limitAt = 1;
  const outletPreview = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 3, jobUrl: url('two'), group: 'starred' } });
  t.match(outletPreview.json(), { results: [{ promptId: 3, outcome: { status: 'Rate limited', retryAt: String } }] });
  t.same(calls, [20], 'an upstream 429 blocks the Outlet Preview');

  now += 60_000;
  calls.length = 0;
  limitAt = 2;
  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 2, group: 'starred', urls: [url('one'), url('two'), url('three')] } });
  t.equal(batch.statusCode, 200, batch.body);
  const body = batch.json();
  t.match(body, { answered: 1, failed: 0, unattempted: 1, rateLimit: { retryAt: String } });
  t.equal(body.results.length, 2);
  t.equal(body.results[0].outcome.status, 'Answered');
  t.equal(body.results[1].outcome.status, 'Rate limited');
  t.same(calls, [20, 20]);
  const history = (await inject(app.handler, '/api/runs')).json();
  t.equal(history.totals.failedCalls, 0);
  t.ok(history.runs.some((run: { calls: { httpStatus: number | null; retryAfterMs: number | null }[] }) =>
    run.calls.some(call => call.httpStatus === 429 && call.retryAfterMs === 10_000)));
});

t.test('Intake, Pipeline Preview, and per-Job retry wait together while a Job Page fetch does not', async t => {
  let now = Date.parse('2026-12-07T12:00:00Z');
  let release: (() => void) | undefined;
  let waiting!: () => void;
  const started = new Promise<void>(resolve => { waiting = resolve; });
  const fetches: string[] = [];
  let calls = 0;
  let hold = true;
  const app = testApp(t, {
    runTiming: {
      now: () => now,
      sleep: (ms, signal) => new Promise<void>(resolve => {
        waiting();
        release = () => { now += ms; resolve(); };
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    },
    fetchPage: async target => { fetches.push(target); return page(target); },
    jev: async input => {
      calls++;
      if (hold) throw limited(5_000);
      return answer(input);
    },
  });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: url('ready'), description: 'A clear job posting' }] } });
  passIntake(app, 'ready');
  await save(app, check);
  await save(app, scoring);
  await save(app, outlet);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await setJobFlags(app, url('ready'), { starred: true });
  const closing = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 2, jobUrl: url('ready'), group: 'starred' } });
  t.match(closing.json(), { results: [{ outcome: { status: 'Rate limited', retryAt: '2026-12-07T12:00:05.000Z' } }] });
  t.equal(calls, 1);

  const blank = inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: url('blank'), description: '' }] } });
  await started;
  t.ok(fetches.includes(url('blank')), 'a Job Page fetch is not held by the JEV gate');
  t.equal(calls, 1, 'the page check waits instead of sending another JEV call');
  const preview = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'incomplete', jobUrl: url('blank') } });
  t.equal(preview.statusCode, 200, preview.body);
  t.match(preview.json(), { pending: true, pendingReason: 'jev', retryAt: '2026-12-07T12:00:05.000Z', probing: false });
  const retry = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url('blank'))}/judge`, payload: { mode: 'missing' } });
  t.match(retry.json(), { pending: true, pendingReason: 'jev' });
  t.equal(calls, 1, 'repeat retries join the in-flight attempt');
  hold = false;
  release?.();
  await blank;
  await app.pipeline.idle();
  t.ok(calls > 1);
});

t.test('a non-429 failure is kept as diagnostics, shown for Description Check, and cleared by the next answer', async t => {
  let failPage = true;
  let livePage = false;
  const fetches: string[] = [];
  const app = testApp(t, {
    fetchPage: async target => { fetches.push(target); return livePage ? page(target) : { ...page(target), status: 403 }; },
    jev: async input => {
      if (input.state === 'Short intake') return answer(input, 0.1);
      if (failPage) throw new JevError('JEV returned HTTP 500.', { httpStatus: 500, errorKind: 'http' });
      return answer(input);
    },
  });
  await save(app, check);
  await save(app, scoring);
  await save(app, outlet);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: url('broken'), description: 'Short intake' }] } });
  await app.pipeline.idle();
  livePage = true;
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: url('broken') }] } });
  await app.pipeline.idle();
  const detail = (await inject(app.handler, `/api/jobs/${encodeJobId(url('broken'))}`)).json();
  t.match(detail.debug.pipelineAttempt.outcomes['page-check'], { status: 'error', reason: 'JEV returned HTTP 500.' });
  t.match(detail.debug.page.failure, { errorKind: 'http', httpStatus: 500, reason: 'JEV returned HTTP 500.', failedAt: String });
  t.equal(detail.debug.page.judgment, null);
  t.equal((await inject(app.handler, '/api/runs')).json().totals.judgmentRows > 0, true);
  const judgments = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'), { readOnly: true });
  try {
    t.equal((judgments.prepare(`SELECT COUNT(*) AS n FROM judgments WHERE prompt_id = 1 AND json_extract(outcome, '$.status') = 'Answered'`).get() as { n: number }).n, 1);
    t.equal((judgments.prepare('SELECT COUNT(*) AS n FROM jev_failures').get() as { n: number }).n, 1);
  } finally { judgments.close(); }

  const passive = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview/answer', payload: { promptId: 1, jobUrl: url('broken'), group: 'incomplete', input: 'page' } });
  t.match(passive.json(), { results: [{ outcome: null, lastFailure: { reason: 'JEV returned HTTP 500.', httpStatus: 500 } }] });
  const fetched = [...fetches];
  const failing = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url('broken'))}/judge`, payload: { mode: 'missing' } });
  t.match(failing.json(), { pipelineError: 'JEV returned HTTP 500.' });
  t.same(fetches, fetched, 'a retry checks the cached Job Page without fetching it again');

  failPage = false;
  const retry = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url('broken'))}/judge`, payload: { mode: 'missing' } });
  t.equal(retry.statusCode, 200, retry.body);
  t.equal(retry.json().pipelineError, null);
  const after = (await inject(app.handler, `/api/jobs/${encodeJobId(url('broken'))}`)).json();
  t.equal(after.debug.page.failure, undefined);
  t.equal(after.job.incomplete, false);
  t.ok(fetches.length > 0);
});

t.test('passive Judgment reads show the Final Score failure only with fresh Outlet inputs', async t => {
  const jobUrl = url('failed-final');
  let calls = 0;
  const app = testApp(t, { jev: async input => {
    calls++;
    if (input.questions[30]) throw new JevError('JEV returned HTTP 500.', { httpStatus: 500, errorKind: 'http' });
    return answer(input);
  } });
  await save(app, check);
  await save(app, scoring);
  await save(app, outlet);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'A clear job posting' }] } });
  await app.pipeline.idle();
  await setJobFlags(app, jobUrl, { starred: true });
  const preview = () => inject(app.handler, { method: 'POST', url: '/api/judgment/preview/answer', payload: { jobUrl, group: 'starred', promptId: 3 } });
  const failed = { promptId: 3, outcome: null, lastFailure: { reason: 'JEV returned HTTP 500.', httpStatus: 500, failedAt: String } };
  t.match((await preview()).json(), { results: [failed] });
  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch/answer', payload: { urls: [jobUrl], group: 'starred', promptId: 3 } });
  t.match(batch.json(), { results: [{ url: jobUrl, ...failed }] });

  await save(app, { ...scoring, context: 'Edited <Job>' });
  t.same((await preview()).json(), { results: [{ promptId: 3, outcome: null }] });
  t.equal(calls, 3, 'looking up saved failures did not call JEV');
});

t.test('a terminal Pipeline step error is reported separately from completion', async t => {
  const app = testApp(t, { jev: async input => {
    if (Number(Object.keys(input.questions)[0]) === 20) throw new Error('scoring unavailable');
    return answer(input);
  } });
  await save(app, check);
  await save(app, scoring);
  await save(app, outlet);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: url('errored'), description: 'A clear job posting' }] } });
  await app.pipeline.idle();
  const retry = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url('errored'))}/judge`, payload: { mode: 'missing' } });
  t.equal(retry.statusCode, 200, retry.body);
  t.match(retry.json(), { pipelineError: 'Could not complete the JEV request.' });
  t.notMatch(JSON.stringify(retry.json()), /Pipeline completed/);
});
