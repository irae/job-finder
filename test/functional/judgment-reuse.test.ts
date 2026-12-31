import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp, type AppOptions } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { checkPages, setPipeline, testApp } from './helpers.ts';

const jobUrl = 'https://example.com/synthetic';
const prompt: PromptDraft = {
  id: 91, title: 'Remote work', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 71, kind: 'noul', instructions: 'Can this Job be remote?', yes: 'Yes', no: 'No', threshold: 0.7, dealBreaker: true, criteria: [] }],
};
const answer = (noul: number) => ({ model: 'fake-jev', answers: { 71: { type: 'noul', noul } } });

function setup(t: Parameters<typeof testApp>[0], jev: NonNullable<AppOptions['jev']>, exampleJobs?: AppOptions['exampleJobs']) {
  const app = testApp(t, { jev, exampleJobs });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const post = (url: string, payload: object) => inject(app.handler, { method: 'POST', url, payload });
  const preview = async (lookup = false, url = jobUrl, promptId: number | 'all' = prompt.id) => {
    const response = await post(`/api/judgment/preview${lookup ? '/answer' : ''}`, { jobUrl: url, promptId });
    return { statusCode: response.statusCode, json: () => response.statusCode === 200 ? response.json().results[0].outcome : response.json() };
  };
  const save = async (draft = prompt) => {
    const res = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    if (res.statusCode === 200) await setPipeline(app, { scoring: draft.enabled ? [draft.id] : [] });
    return res;
  };
  const intake = async (description = 'Synthetic evidence') => {
    await post('/api/intake', { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Intake text is never read' }] });
    db.prepare(`INSERT OR REPLACE INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector', NULL)`).run(jobUrl, jobUrl, description); checkPages(db);
  };
  const star = () => inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(jobUrl)}/flags`, payload: { starred: true } });
  const run = () => post('/api/judgment/starred-batch', { promptId: 'all' });
  const judgment = async () => (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json().judgments;
  const hidden = async () => (await inject(app.handler, '/api/jobs?incomplete=true&hideDealBreakers=true')).json().jobs.length === 0;
  return { app, preview, save, intake, star, run, judgment, hidden };
}

t.test('persists answers for checked-in examples, which never list as Jobs', async t => {
  let calls = 0;
  const jev = async () => { calls++; return { ...answer(0.2), usage: { input_tokens: 37, output_tokens: 0 } }; };
  const { app, preview, save } = setup(t, jev);
  await save();
  const samples = (await inject(app.handler, '/api/judgment/preview-jobs')).json();
  const [first, second] = samples.jobs;
  const result = (await preview(false, first.url)).json();
  t.match(result, { status: 'Answered', model: 'fake-jev' });
  t.same((await preview(false, first.url)).json(), result);
  const reopened = createApp(app.dataDir, { jev });
  t.teardown(reopened.close);
  const find = async (url = first.url) => (await inject(reopened.handler, {
    method: 'POST', url: '/api/judgment/preview/answer', payload: { jobUrl: url, promptId: 'all' },
  })).json().results[0].outcome;
  t.same(await find(), result);
  t.equal(await find(second.url), null);
  t.same((await inject(app.handler, '/api/jobs')).json().jobs, []);
  t.equal(calls, 1);
});

t.test('a Preview answer counts like a Run answer, run answers serve previews, and restoring after replacement calls JEV again', async t => {
  let calls = 0;
  const { preview, save, intake, star, run, judgment, hidden } = setup(t, async ({ state }) => {
    calls++;
    return { ...answer(state.startsWith('Changed') ? 0.9 : 0.2), usage: { output_tokens: 11 } };
  });
  await intake();
  await star();
  await save();
  const original = (await preview()).json();
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.2 } } } }]);
  t.equal(await hidden(), true);
  t.match((await run()).json(), { answered: 0, reused: 1 });
  t.equal(calls, 1);

  const changed = { ...prompt, context: 'Changed <Job>' };
  await save(changed);
  t.equal((await preview(true)).json(), null);
  t.match(await judgment(), [{ state: 'Stale', answer: { answers: { 71: { noul: 0.2 } } } }]);
  await save();
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.2 } } } }]);
  t.same((await preview(true)).json(), original, 'restoring A before any replacement still reuses A');
  t.match((await run()).json(), { answered: 0, reused: 1 });
  t.equal(calls, 1);

  await save(changed);
  t.match((await preview()).json(), { answers: { 71: { noul: 0.9 } } });
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.9 } } } }]);
  t.equal(await hidden(), false);
  await save();
  t.match(await judgment(), [{ state: 'Stale', answer: { answers: { 71: { noul: 0.9 } } } }]);
  t.equal((await preview(true)).json(), null, 'restoring A after B replaced it no longer reuses A');
  t.match((await run()).json(), { answered: 1, reused: 0 });
  t.equal(calls, 3);
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.2 } } } }]);
  t.equal(await hidden(), true);

  await intake('New evidence');
  t.match(await judgment(), [{ state: 'Stale', answer: { answers: { 71: { noul: 0.2 } } } }]);
  t.equal(await hidden(), true);
  t.equal((await preview(true)).json(), null);
  await run();
  const fromRun = (await preview(true)).json();
  t.match(fromRun, { status: 'Answered', state: 'New evidence' });
  t.same((await preview()).json(), fromRun);
  t.equal(calls, 4);
});

t.test('overlapping preview and run share an outbound request; a failure saves nothing and is retried', async t => {
  let calls = 0;
  let start!: () => void;
  let finish!: (result: unknown) => void;
  let started = new Promise<void>(resolve => { start = resolve; });
  let examplesRead = () => {};
  const errors = t.capture(console, 'error');
  const { preview, save, intake, star, run, judgment, hidden } = setup(t, async () => {
    calls++;
    const response = new Promise(resolve => { finish = resolve; });
    start();
    return response;
  }, () => {
    examplesRead();
    return [{ url: jobUrl, title: 'Synthetic Job', company: 'Synthetic Co', page: 'Synthetic evidence' }];
  });
  await intake();
  await save();
  const failing = preview();
  await started;
  const secondRead = new Promise<void>(resolve => { examplesRead = resolve; });
  const alsoFailing = preview();
  await secondRead;
  await new Promise(resolve => setImmediate(resolve));
  t.equal(calls, 1);
  finish({ usage: { input_tokens: 100, output_tokens: 1 } });
  const failed = (await failing).json();
  t.match(failed, { status: 'Failed' });
  t.same((await alsoFailing).json(), failed);
  t.equal(errors().length, 1);
  t.equal((await preview(true)).json(), null);
  t.match(await judgment(), [{ state: 'Not judged', answer: null }]);

  await star();
  started = new Promise<void>(resolve => { start = resolve; });
  const retry = run();
  await started;
  const overlapping = preview();
  await new Promise(resolve => setImmediate(resolve));
  t.equal(calls, 2);
  finish(answer(0.2));
  t.match((await retry).json(), { answered: 1, failed: 0 });
  t.same((await overlapping).json(), (await preview(true)).json());
  t.equal(await hidden(), true);
});
