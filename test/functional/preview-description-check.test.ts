import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const check: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: 'Posting: <Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const inUse: PromptDraft = { ...check, id: 2, title: 'Fit', context: '<Job>', enabled: true, questions: [{ ...check.questions[0]!, id: 20 }] };
const url = (name: string) => `https://example.com/${name}`;
const pageText = 'Build reliable services with a friendly team. '.repeat(8).trim();
const fetched = (status = 200) => ({
  kind: 'page' as const, via: 'http', status, finalUrl: url('page'), contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${pageText}</main></body></html>`),
});

function setup(t: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1] = {}) {
  const inputs: string[] = [];
  const fetches: string[] = [];
  const app = testApp(t, {
    jev: async (input: JevInput) => { inputs.push(input.state); return { model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.9 }, 20: { type: 'noul', noul: 0.9 } } }; },
    fetchPage: async target => { fetches.push(target); return fetched(); },
    ...options,
  });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const save = async (prompt: PromptDraft) => strictEqual((await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt })).statusCode, 200);
  const select = async (scoring: number[] = []) => { await setPipeline(app, { descriptionCheck: 1, scoring }); };
  const intake = async (jobs: object[]) => strictEqual((await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } })).statusCode, 200);
  const checks = (name: string, intakeCheck: string | null, pageCheck: string | null, firstSeen?: string) => {
    db.prepare('UPDATE jobs SET intake_check = ?, page_check = ? WHERE url = ?').run(intakeCheck, pageCheck, url(name));
    if (firstSeen) db.prepare('UPDATE jobs SET first_seen = ? WHERE url = ?').run(firstSeen, url(name));
  };
  const stored = (name: string) => db.prepare('SELECT intake_check AS intake, page_check AS page FROM jobs WHERE url = ?').get(url(name));
  const preview = (payload: object, endpoint = '/api/judgment/preview') => inject(app.handler, { method: 'POST', url: endpoint, payload });
  return { app, db, inputs, fetches, save, select, intake, checks, stored, preview };
}

t.test('the Description Check Prompt previews either input without changing per-source results', async t => {
  const { app, inputs, fetches, save, select, intake, checks, stored, preview } = setup(t);
  await intake([{ url: url('page'), description: '  Weak intake text\n' }, { url: url('blank') }]);
  seedJobPage(app, url('page'), pageText);
  checks('page', 'failed', 'failed');
  checks('blank', null, 'failed');
  await save(check);
  await select();

  const intakeAnswer = await preview({ promptId: 1, jobUrl: url('page'), group: 'invalid', input: 'intake' });
  t.match(intakeAnswer.json(), { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });
  t.same(inputs, ['Posting: Weak intake text']);

  t.match((await preview({ promptId: 1, jobUrl: url('page'), group: 'invalid', input: 'page' })).json(), { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });
  t.same(fetches, []);
  t.same(inputs, ['Posting: Weak intake text', `Posting: ${pageText}`]);
  t.match((await preview({ promptId: 1, jobUrl: url('page'), group: 'invalid', input: 'page' })).json(), { results: [{ outcome: { status: 'Answered' } }] });
  t.same(fetches, [], 'a cached Job Page is not fetched again');
  t.equal(inputs.length, 2, 'a matching digest reuses the saved Judgment');
  t.match((await preview({ promptId: 1, jobUrl: url('page'), group: 'invalid', input: 'page' }, '/api/judgment/preview/answer')).json(),
    { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });

  const missing = await preview({ promptId: 1, jobUrl: url('blank'), group: 'invalid', input: 'intake' });
  t.match(missing.json(), { results: [{ promptId: 1, outcome: { status: 'Not judged', reason: /no Intake description/ } }] });
  t.equal(inputs.length, 2);

  t.same(stored('page'), { intake: 'failed', page: 'failed' });
  t.same(stored('blank'), { intake: null, page: 'failed' });
  t.equal((await preview({ promptId: 1, jobUrl: url('page'), group: 'invalid', input: 'other' })).statusCode, 400);
});

t.test('Auto checks the cached Job Page first, falls through to Intake on no, and leaves per-source results untouched', async t => {
  const jevInputs: string[] = [];
  const { app, fetches, save, select, intake, checks, stored, preview } = setup(t, {
    jev: async (input: JevInput) => {
      jevInputs.push(input.state);
      const noul = input.state.includes('Weak page') ? 0.1 : 0.9;
      return { model: 'jev-test', answers: { 10: { type: 'noul', noul }, 20: { type: 'noul', noul } } };
    },
  });
  await intake([{ url: url('auto-pass'), description: 'Accepted intake' }, { url: url('auto-page'), description: 'Fallback intake' }, { url: url('auto-missing') }]);
  await setJobFlags(app, url('auto-pass'), { starred: true });
  await setJobFlags(app, url('auto-page'), { starred: true });
  await setJobFlags(app, url('auto-missing'), { starred: true });
  seedJobPage(app, url('auto-page'), 'Weak page');
  seedJobPage(app, url('auto-missing'), pageText);
  checks('auto-pass', 'passed', null);
  checks('auto-page', 'failed', 'failed');
  checks('auto-missing', null, 'failed');
  await save(check);
  await select();

  const accepted = await preview({ promptId: 1, jobUrl: url('auto-pass'), group: 'starred', input: 'auto' });
  t.match(accepted.json(), { results: [{ outcome: { status: 'Answered' }, reused: false }] });
  const acceptedRun = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.match(acceptedRun, { kind: 'preview', answered: 1, reused: 0 });
  t.equal(acceptedRun.calls.length, 1, 'the Auto Intake call is in Preview telemetry');
  t.same(fetches, [], 'a missing Job Page is not fetched');
  t.same(jevInputs, ['Posting: Accepted intake']);

  const fallback = await preview({ promptId: 1, jobUrl: url('auto-page'), group: 'starred', input: 'auto' });
  t.match(fallback.json(), { results: [{ outcome: { status: 'Answered' }, reused: false }] });
  const fallbackRun = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.match(fallbackRun, { kind: 'preview', answered: 1, reused: 0 });
  t.equal(fallbackRun.calls.length, 2, 'both Auto checks are in Preview telemetry');
  t.same(fetches, []);
  t.same(jevInputs, ['Posting: Accepted intake', 'Posting: Weak page', 'Posting: Fallback intake']);
  t.same(fetches, []);

  const missingIntake = await preview({ promptId: 1, jobUrl: url('auto-missing'), group: 'starred', input: 'auto' });
  t.match(missingIntake.json(), { results: [{ outcome: { status: 'Answered' } }] });
  t.same(fetches, [], 'missing Intake goes directly to the Job Page');
  t.same(jevInputs, ['Posting: Accepted intake', 'Posting: Weak page', 'Posting: Fallback intake', `Posting: ${pageText}`]);
  t.same(stored('auto-pass'), { intake: 'passed', page: null });
  t.same(stored('auto-page'), { intake: 'failed', page: 'failed' });
  t.same(stored('auto-missing'), { intake: null, page: 'failed' });
  t.equal(jevInputs.length, 4);
});

t.test('Auto batch records its Description Check call as answered', async t => {
  const { app, save, select, intake } = setup(t);
  await intake([{ url: url('auto-batch'), description: 'Accepted intake' }]);
  await setJobFlags(app, url('auto-batch'), { starred: true });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare("UPDATE jobs SET intake_check = 'passed' WHERE url = ?").run(url('auto-batch'));
  db.close();
  await save(check);
  await select();

  const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: 'starred', input: 'auto' } });
  t.match(response.json(), { jobs: 1, answered: 1, reused: 0, results: [{ outcome: { status: 'Answered' }, reused: false }] });
  const run = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.match(run, { kind: 'run', scope: 'Starred', answered: 1, reused: 0 });
  t.equal(run.calls.length, 1);
});

t.test('Auto on a real Job uses its cached Job Page even when the URL matches an Example Job', async t => {
  const { app, inputs, fetches, save, select, intake, preview } = setup(t, {
    jev: async (input: JevInput) => {
      inputs.push(input.state);
      return { model: 'jev-test', answers: { 10: { type: 'noul', noul: input.state.includes('Weak intake') ? 0.1 : 0.9 } } };
    },
    exampleJobs: () => [{ url: url('overlap'), title: 'Example', company: 'Co', page: 'Example text must not be used' }],
    pipelineQueue: { enqueue: () => {}, consume: async () => undefined, depth: () => 0 },
  });
  await intake([{ url: url('overlap'), description: 'Weak intake' }]);
  seedJobPage(app, url('overlap'), pageText);
  await setJobFlags(app, url('overlap'), { starred: true });
  await save(check);
  await select();

  const response = await preview({ promptId: 1, jobUrl: url('overlap'), group: 'starred', input: 'auto' });
  t.match(response.json(), { results: [{ outcome: { status: 'Answered' } }] });
  t.same(fetches, []);
  t.same(inputs, [`Posting: ${pageText}`]);
});

t.test('Auto keeps Intake call telemetry when no Job Page is cached', async t => {
  const { app, save, select, intake, preview } = setup(t, {
    jev: async () => ({ model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.1 } } }),
    fetchPage: async () => { throw new Error('network timeout'); },
    pipelineQueue: { enqueue: () => {}, consume: async () => undefined, depth: () => 0 },
  });
  await intake([{ url: url('preview-fetch-error'), description: 'Intake text' }, { url: url('batch-fetch-error'), description: 'Intake text' }]);
  await setJobFlags(app, url('preview-fetch-error'), { starred: true });
  await setJobFlags(app, url('batch-fetch-error'), { starred: true });
  await save(check);
  await select();

  const single = await preview({ promptId: 1, jobUrl: url('preview-fetch-error'), group: 'starred', input: 'auto' });
  t.equal(single.statusCode, 200);
  t.match(single.json(), { results: [{ outcome: { status: 'Answered' } }] });
  const previewRun = (await inject(app.handler, '/api/runs')).json().runs.find((run: { kind: string }) => run.kind === 'preview');
  t.equal(previewRun.calls.length, 1, 'single Preview retains the paid Intake check call');

  const batch = await preview({ promptId: 1, group: 'starred', urls: [url('batch-fetch-error')], input: 'auto' }, '/api/judgment/starred-batch');
  t.equal(batch.statusCode, 200);
  t.match(batch.json(), { answered: 1, results: [{ outcome: { status: 'Answered' } }] });
  const runs = (await inject(app.handler, '/api/runs')).json().runs;
  const batchRun = runs.find((run: { kind: string; scope: string }) => run.kind === 'run' && run.scope === 'Starred');
  t.equal(batchRun.calls.length, 1, 'batch retains the paid Intake check call');
});

t.test('Preview reports a JEV rate limit without retrying', async t => {
  let calls = 0;
  const { app, save, select, intake, preview, fetches } = setup(t, {
    runTiming: { now: () => Date.parse('2026-12-07T12:00:00Z') },
    jev: async () => { calls++; throw new JevError('Rate limited', { httpStatus: 429, retryAfterMs: 10_000 }); },
  });
  await intake([{ url: url('limited'), description: 'Intake text' }]);
  await setJobFlags(app, url('limited'), { starred: true });
  await save(check);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare("UPDATE jobs SET intake_check = 'passed' WHERE url = ?").run(url('limited'));
  db.close();
  await select();
  const response = await preview({ promptId: 1, jobUrl: url('limited'), group: 'starred', input: 'auto' });
  t.equal(calls, 1);
  t.match(response.json(), { results: [{ outcome: { status: 'Rate limited', retryAt: '2026-12-07T12:00:10.000Z' } }] });
  const batch = await preview({ promptId: 1, group: 'starred', input: 'auto' }, '/api/judgment/starred-batch');
  t.equal(calls, 1);
  t.same(fetches, [], 'Auto never falls back to a Job Page on a JEV 429');
  t.match(batch.json(), { failed: 0, unattempted: 1, results: [], rateLimit: { retryAt: '2026-12-07T12:00:10.000Z' } });
  const history = (await inject(app.handler, '/api/runs')).json();
  t.match(history, { totals: { calls: 1, failedCalls: 0 }, runs: [{ calls: [] }, { failed: 0, calls: [{ httpStatus: 429, retryAfterMs: 10_000 }] }] });
});

t.test('passive lookups never fetch a missing Job Page', async t => {
  const { fetches, save, select, intake, checks, preview } = setup(t);
  await intake([{ url: url('uncached'), description: 'Intake' }]);
  checks('uncached', 'failed', 'failed');
  await save(check);
  await select();
  t.same((await preview({ promptId: 1, jobUrl: url('uncached'), group: 'invalid', input: 'page' }, '/api/judgment/preview/answer')).json(), { results: [{ promptId: 1, outcome: null }] });
  t.same((await preview({ promptId: 1, jobUrl: url('uncached'), group: 'invalid', input: 'auto' }, '/api/judgment/preview/answer')).json(), { results: [{ promptId: 1, outcome: null }] });
  t.same(fetches, []);
});

t.test('the Description Check uses the Example Job text for either input and lists Invalid Jobs in their own group', async t => {
  const { app, inputs, fetches, save, select, intake, checks, preview } = setup(t, {
    exampleJobs: () => [{ url: url('example'), title: 'Example', company: 'Co', page: '\nExample text  ' }],
  });
  await save(check);
  await select();
  const picker = async (group: string) => (await inject(app.handler, `/api/judgment/preview-jobs?group=${group}`)).json();
  t.match(await picker('examples'), { group: 'examples', jobs: [{ url: url('example') }] });
  for (const input of ['intake', 'page', 'auto']) {
    t.match((await preview({ promptId: 1, jobUrl: url('example'), group: 'examples', input })).json(), { results: [{ outcome: { status: 'Answered' } }] });
  }
  t.same(inputs, ['Posting: Example text']);
  const exampleBatch = await preview({ promptId: 1, group: 'examples', input: 'page' }, '/api/judgment/starred-batch');
  t.match(exampleBatch.json(), { reused: 1, results: [{ outcome: { status: 'Answered' } }] });
  t.same(fetches, [], 'Example Job Page input uses the checked-in description');
  t.same(inputs, ['Posting: Example text']);

  await intake([{ url: url('starred'), description: 'Good' }, { url: url('old') }, { url: url('new') }, { url: url('overlap'), description: 'Good' }, { url: url('archived') }]);
  await app.pipeline.idle();
  checks('starred', 'passed', null, '2026-02-01T00:00:00.000Z');
  checks('old', 'failed', 'failed', '2026-01-01T00:00:00.000Z');
  checks('new', 'failed', 'failed', '2026-04-01T00:00:00.000Z');
  checks('overlap', 'passed', null, '2026-03-01T00:00:00.000Z');
  checks('archived', 'failed', 'failed');
  await setJobFlags(app, url('starred'), { starred: true });
  await setJobFlags(app, url('overlap'), { starred: true });
  checks('overlap', 'failed', 'failed');
  await setJobFlags(app, url('archived'), { archived: true });
  t.same((await picker('invalid')).jobs.map((job: { url: string }) => job.url), [url('new'), url('overlap'), url('old')]);
  t.same((await picker('starred')).jobs.map((job: { url: string }) => job.url), [url('starred'), url('overlap')]);
  t.same((await picker('starred')).starredUrls, [url('starred'), url('overlap')]);
  const batch = await preview({ promptId: 1, group: 'starred', input: 'intake' }, '/api/judgment/starred-batch');
  t.equal(batch.statusCode, 200);
  t.same(batch.json().results.map((job: { url: string }) => job.url), [url('starred'), url('overlap')]);
  t.match((await preview({ promptId: 1, jobUrl: url('new'), group: 'invalid', input: 'intake' })).json(), { results: [{ outcome: { status: 'Not judged' } }] });
  t.equal((await preview({ promptId: 1, jobUrl: url('example'), group: 'starred', input: 'intake' })).statusCode, 404);
});

t.test('an Intake batch skips missing Intake and judges the remaining Starred Jobs using Intake text only', async t => {
  const { app, inputs, fetches, save, select, intake, checks, preview } = setup(t);
  await intake([{ url: url('missing') }, { url: url('present'), description: 'Intake text' }, { url: url('unstarred'), description: 'Other' }]);
  for (const name of ['missing', 'present', 'unstarred']) {
    seedJobPage(app, url(name), `Cached Job Page for ${name}`);
    checks(name, 'failed', 'passed');
    if (name !== 'unstarred') await setJobFlags(app, url(name), { starred: true });
  }
  await save(check);
  await select();
  await app.pipeline.idle();
  const payload = { promptId: 1, input: 'intake' };
  const run = await preview(payload, '/api/judgment/starred-batch');
  t.equal(run.statusCode, 200);
  t.match(run.json(), { answered: 1, failed: 0, skipped: 1, results: [
    { url: url('missing'), outcome: { status: 'Not judged', reason: /no Intake description/ } },
    { url: url('present'), outcome: { status: 'Answered' } },
  ] });
  t.same(inputs, ['Posting: Intake text']);
  t.same(fetches, []);
  const lookup = await preview(payload, '/api/judgment/starred-batch/answer');
  t.equal(lookup.statusCode, 200);
  t.match(lookup.json(), { results: [{ url: url('missing'), outcome: null }, { url: url('present'), outcome: { status: 'Answered' } }] });
  t.same(inputs, ['Posting: Intake text']);
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(url('present'))}`)).json(), {
    debug: { intake: { result: 'failed' }, page: { result: 'passed' } },
  });
});

t.test('a Job Page batch uses only page text and its passive lookup never fetches', async t => {
  const { app, inputs, fetches, save, select, intake, checks, preview } = setup(t);
  await intake([{ url: url('uncached'), description: 'Different Intake text' }]);
  checks('uncached', 'passed', null);
  await setJobFlags(app, url('uncached'), { starred: true });
  await save(check);
  await select();
  await app.pipeline.idle();
  const payload = { promptId: 1, input: 'page' };
  const lookup = () => preview(payload, '/api/judgment/starred-batch/answer');
  t.match((await lookup()).json(), { results: [{ url: url('uncached'), outcome: null }] });
  t.same(fetches, []);
  seedJobPage(app, url('uncached'), pageText);
  const run = await preview(payload, '/api/judgment/starred-batch');
  t.match(run.json(), { answered: 1, skipped: 0, results: [{ outcome: { status: 'Answered' } }] });
  t.same(fetches, []);
  t.same(inputs, [`Posting: ${pageText}`]);
  t.match((await lookup()).json(), { results: [{ outcome: { status: 'Answered' } }] });
  t.same(fetches, []);
});

t.test('Preview all Prompts in use excludes the Description Check Prompt', async t => {
  const { app, inputs, save, select, intake, checks, preview } = setup(t);
  await intake([{ url: url('starred'), description: 'Good intake' }]);
  checks('starred', 'passed', null);
  await setJobFlags(app, url('starred'), { starred: true });
  await save(check);
  await save(inUse);
  await select([2]);
  t.match((await preview({ promptId: 'all', jobUrl: url('starred') })).json(), { results: [{ promptId: 2 }] });
  t.equal((await preview({ promptId: 'all', jobUrl: url('starred') })).json().results.length, 1);
  t.same(inputs, ['Good intake']);
});

t.test('an Auto batch resolves Intake with the Prompt it is judging when the Pipeline selection changes mid-batch', async t => {
  let deselect = () => Promise.resolve();
  let deselected = false;
  const { app, inputs, save, select, intake, preview } = setup(t, {
    jev: async (input: JevInput) => {
      inputs.push(input.state);
      if (!deselected) { deselected = true; await deselect(); }
      return { model: 'jev-test', answers: { 10: { type: 'noul', noul: input.state.includes('Weak') ? 0.1 : 0.9 } } };
    },
    pipelineQueue: { enqueue: () => {}, consume: async () => undefined, depth: () => 0 },
  });
  deselect = async () => { await setPipeline(app, { descriptionCheck: null }); };
  await intake([{ url: url('first'), description: 'Weak intake' }, { url: url('second'), description: 'Good intake' }]);
  await setJobFlags(app, url('first'), { starred: true });
  await setJobFlags(app, url('second'), { starred: true });
  await save(check);
  await select();
  const response = await preview({ promptId: 1, group: 'starred', input: 'auto' }, '/api/judgment/starred-batch');
  t.equal(response.statusCode, 200);
  t.match(response.json(), { answered: 2, results: [{ url: url('first'), outcome: { status: 'Answered' } }, { url: url('second'), outcome: { status: 'Answered' } }] });
  const run = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.equal(run.calls.length, 2);
});
