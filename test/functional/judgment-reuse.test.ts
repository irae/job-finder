import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp, type AppOptions } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { testApp } from './helpers.ts';

const jobUrl = 'https://example.com/synthetic';
const prompt: PromptDraft = {
  id: 91, title: 'Remote work', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 71, kind: 'noul', instructions: 'Can this Job be remote?', yes: 'Yes', no: 'No', threshold: 0.7, dealBreaker: true, criteria: [] }],
};
const answer = (noul: number) => ({ model: 'fake-jev', answers: { 71: { type: 'noul', noul } } });

function setup(t: Parameters<typeof testApp>[0], jev: NonNullable<AppOptions['jev']>, judgmentSamples?: AppOptions['judgmentSamples']) {
  const app = testApp(t, { jev, judgmentSamples });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const post = (url: string, payload: object) => inject(app.handler, { method: 'POST', url, payload });
  const preview = (draft = prompt, lookup = false, url = jobUrl) =>
    post(`/api/judgment/preview${lookup ? '/answer' : ''}`, { jobUrl: url, prompt: draft });
  const save = (draft = prompt) => inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
  const intake = async (description = 'Synthetic evidence') => {
    await post('/api/intake', { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Intake text is never read' }] });
    db.prepare(`INSERT OR REPLACE INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector')`).run(jobUrl, jobUrl, description);
  };
  const star = () => inject(app.handler, { method: 'PUT', url: '/api/job/flags', payload: { id: encodeJobId(jobUrl), starred: true } });
  const batch = () => post('/api/judgment/batch', {});
  const judgment = async () => (await inject(app.handler, `/api/job?id=${encodeJobId(jobUrl)}`)).json().judgments;
  const hidden = async () => (await inject(app.handler, '/api/jobs?hideDealBreakers=true')).json().jobs.length === 0;
  const rows = () => db.prepare('SELECT url, prompt_id, input_tokens, output_tokens FROM judgments ORDER BY id').all();
  return { app, preview, save, intake, star, batch, judgment, hidden, rows };
}

t.test('persists answers for checked-in examples and unsaved Prompt IDs, which never list as Jobs', async t => {
  let calls = 0;
  const jev = async () => { calls++; return { ...answer(0.2), usage: { input_tokens: 37, output_tokens: 0 } }; };
  const { app, preview, rows } = setup(t, jev);
  const samples = (await inject(app.handler, '/api/judgment/samples')).json();
  const [first, second] = samples.jobs;
  const draft = { ...prompt, title: '' };
  const result = (await preview(draft, false, first.url)).json();
  t.match(result, { status: 'Answered', model: 'fake-jev' });
  t.same((await preview(draft, false, first.url)).json(), result);
  const reopened = createApp(app.dataDir, { jev });
  t.teardown(reopened.close);
  const find = (candidate: PromptDraft, url = first.url) => inject(reopened.handler, {
    method: 'POST', url: '/api/judgment/preview/answer', payload: { jobUrl: url, prompt: candidate },
  });
  t.same((await find(draft)).json(), result);
  t.equal((await find(draft, second.url)).json(), null);
  t.equal((await find({ ...draft, id: draft.id + 1 })).json(), null);
  t.same((await inject(app.handler, '/api/jobs')).json(), { jobs: [] });
  t.same((await inject(app.handler, '/api/prompts')).json(), []);
  t.equal(calls, 1);
  t.same(rows(), [{ url: first.url, prompt_id: draft.id, input_tokens: 37, output_tokens: 0 }]);
});

t.test('a Preview answer counts like a Run answer, batch answers serve previews, and matching history returns after edits', async t => {
  let calls = 0;
  const { preview, save, intake, star, batch, judgment, hidden, rows } = setup(t, async ({ state }) => {
    calls++;
    return { ...answer(state.startsWith('Changed') ? 0.9 : 0.2), usage: { output_tokens: 11 } };
  });
  await intake();
  await star();
  const original = (await preview({ ...prompt, title: '' })).json();
  await save();
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.2 } } } }]);
  t.equal(await hidden(), true);
  t.match((await batch()).json(), { results: [{ status: 'Answered' }] });
  t.equal(calls, 1);

  const changed = { ...prompt, context: 'Changed <Job>' };
  t.equal((await preview(changed, true)).json(), null);
  t.match((await preview(changed)).json(), { answers: { 71: { noul: 0.9 } } });
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.2 } } } }]);
  await save(changed);
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.9 } } } }]);
  t.equal(await hidden(), false);
  await save();
  t.match(await judgment(), [{ state: 'Answered', answer: { answers: { 71: { noul: 0.2 } } } }]);
  t.same((await preview(prompt, true)).json(), original);
  await batch();
  t.equal(calls, 2);

  await intake('New evidence');
  t.match(await judgment(), [{ state: 'Stale', answer: { answers: { 71: { noul: 0.9 } } } }]);
  t.equal(await hidden(), false);
  t.equal((await preview(prompt, true)).json(), null);
  await batch();
  const fromBatch = (await preview(prompt, true)).json();
  t.match(fromBatch, { status: 'Answered', state: 'New evidence' });
  t.same((await preview()).json(), fromBatch);
  t.equal(calls, 3);
  t.same(rows(), Array.from({ length: 3 }, () => ({ url: jobUrl, prompt_id: prompt.id, input_tokens: null, output_tokens: 11 })));
});

t.test('overlapping preview and batch share an outbound request; a failure saves nothing and is retried', async t => {
  let calls = 0;
  let start!: () => void;
  let finish!: (result: unknown) => void;
  let started = new Promise<void>(resolve => { start = resolve; });
  let sampleRead = () => {};
  const errors = t.capture(console, 'error');
  const { preview, save, intake, batch, judgment, hidden, rows } = setup(t, async () => {
    calls++;
    const response = new Promise(resolve => { finish = resolve; });
    start();
    return response;
  }, () => {
    sampleRead();
    return [{ url: jobUrl, title: 'Synthetic Job', company: 'Synthetic Co', page: 'Synthetic evidence' }];
  });
  await intake();
  await save();
  const failing = preview();
  await started;
  const secondRead = new Promise<void>(resolve => { sampleRead = resolve; });
  const alsoFailing = preview();
  await secondRead;
  t.equal(calls, 1);
  finish({ usage: { input_tokens: 100, output_tokens: 1 } });
  const failed = (await failing).json();
  t.match(failed, { status: 'Failed' });
  t.same((await alsoFailing).json(), failed);
  t.equal(errors().length, 1);
  t.equal((await preview(prompt, true)).json(), null);
  t.match(await judgment(), [{ state: 'Not judged', answer: null }]);
  t.same(rows(), []);

  started = new Promise<void>(resolve => { start = resolve; });
  const retry = batch();
  await started;
  const overlapRead = new Promise<void>(resolve => { sampleRead = resolve; });
  const overlapping = preview();
  await overlapRead;
  t.equal(calls, 2);
  finish(answer(0.2));
  t.match((await retry).json(), { results: [{ status: 'Answered' }] });
  t.same((await overlapping).json(), (await preview(prompt, true)).json());
  t.equal(await hidden(), true);
  t.same(rows(), [{ url: jobUrl, prompt_id: prompt.id, input_tokens: null, output_tokens: null }]);
});
