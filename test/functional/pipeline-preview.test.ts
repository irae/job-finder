import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { JevInput } from '../../src/judgment/jev.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { DEFAULT_PIPELINE_YAML } from '../../src/pipeline/definition.ts';
import { setPipeline, testApp } from './helpers.ts';

const jobUrl = 'https://example.com/pipeline-preview';
const check = { id: 1, title: 'Check', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Posting?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const scoring = { id: 2, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 20, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const final = { id: 3, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 30, kind: 'score', instructions: 'Score?', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: [
    { id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' },
  ] }] };

const answer = (input: JevInput) => ({ model: 'test', answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id,
  question.type === 'noul' ? { type: 'noul', noul: 0.9 } : { type: 'score', score: 1,
    legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 },
])) });

async function setup(app: ReturnType<typeof testApp>) {
  for (const prompt of [check, scoring, final]) {
    const saved = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
    t.equal(saved.statusCode, 200, saved.body);
  }
  await setPipeline(app, { descriptionCheck: 1, finalScore: 3, scoring: [2] });
}

const urls = async (app: ReturnType<typeof testApp>, group: string) => (await inject(app.handler, `/api/judgment/preview-jobs?group=${group}`)).json().jobs.map((job: { url: string }) => job.url);

t.test('single-Job Pipeline Preview persists results, moves groups and reuses exact Judgments', async t => {
  const calls: string[] = [];
  const app = testApp(t, { jev: async (input: JevInput) => { calls.push(input.state); return answer(input); } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'A clear job posting' }] } });
  await setup(app);
  t.same(await urls(app, 'not-run'), [jobUrl]);

  const preview = () => inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'not-run', jobUrl } });
  const first = await preview();
  t.equal(first.statusCode, 200, first.body);
  t.match(first.json(), { pipelineAttempt: { finishedAt: String, outcomes: { 'final-score': { status: 'finished' } } }, job: { incomplete: false, finalScore: 100 } });
  t.same(await urls(app, 'not-run'), []);
  t.same(await urls(app, 'incomplete'), []);
  t.same(await urls(app, 'best'), [jobUrl]);

  const second = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(jobUrl)}/judge`, payload: { mode: 'stale' } });
  t.equal(second.statusCode, 200, second.body);
  t.equal(calls.length, 3, 'the Intake check, scoring Judgment and Final Score were reused');
  t.equal((await inject(app.handler, '/api/runs')).json().runs.length, 0, 'single-Job Pipeline attempts are not JEV batches or Runs');
});

t.test('Preview Pipeline retries Incomplete and Stopped Jobs into the Inbox', async t => {
  let fail = true;
  let stopAnswer = false;
  const app = testApp(t, { jev: async input => {
    if (fail && Number(Object.keys(input.questions)[0]) === 20) throw new Error('temporary JEV error');
    if (stopAnswer && Number(Object.keys(input.questions)[0]) === 20) return { model: 'test', answers: { 20: { type: 'noul', noul: 0.1 } } };
    return answer(input);
  } });
  await setup(app);
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'A clear job posting' }] } });
  await app.pipeline.idle();
  t.same(await urls(app, 'incomplete'), [jobUrl]);
  fail = false;
  const retry = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'incomplete', jobUrl } });
  t.equal(retry.statusCode, 200, retry.body);
  t.match(retry.json(), { job: { incomplete: false, finalScore: 100 } });

  const stoppedUrl = `${jobUrl}-stopped`;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...scoring,
    questions: [{ ...scoring.questions[0], dealBreaker: true }] } });
  const stoppingYaml = DEFAULT_PIPELINE_YAML.replace('    input: prompt-list\n    requires-one-of:', '    input: prompt-list\n    stop-if-deal-breakers: true\n    requires-one-of:');
  await setPipeline(app, { descriptionCheck: 1, finalScore: 3, scoring: [2] }, stoppingYaml);
  stopAnswer = true;
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: stoppedUrl, description: 'A clear job posting' }] } });
  await app.pipeline.idle();
  t.same(await urls(app, 'stopped'), [stoppedUrl]);
  const stoppedDetail = await inject(app.handler, `/api/jobs/${encodeJobId(stoppedUrl)}?view=inbox&incomplete=true`);
  t.equal(stoppedDetail.statusCode, 200, stoppedDetail.body);
  t.match(stoppedDetail.json(), { hidden: true, job: { stopped: true }, debug: { pipelineAttempt: { outcomes: { scoring: { status: 'stopped' } } } } });
  await setPipeline(app, { descriptionCheck: 1, finalScore: 3, scoring: [2] });
  const unstopped = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'stopped', jobUrl: stoppedUrl } });
  t.equal(unstopped.statusCode, 200, unstopped.body);
  t.match(unstopped.json(), { job: { stopped: false, incomplete: false, finalScore: 100 } });
});

t.test('Not run is based on published outcomes, not staged progress', async t => {
  const app = testApp(t, { jev: async input => answer(input) });
  await setup(app);
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'A clear job posting' }] } });
  await app.pipeline.idle();
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare('DELETE FROM pipeline_attempts WHERE url = ?').run(jobUrl);
  db.prepare(`INSERT INTO pipeline_progress (url, intake_revision, started_at, required_steps, outcomes)
    SELECT url, intake_revision, '2026-01-01T00:00:00.000Z', ?, ? FROM jobs WHERE url = ?`)
    .run(JSON.stringify(['scoring', 'final-score']), JSON.stringify({ 'intake-check': { status: 'queued' }, 'fetch-page': { status: 'queued' }, 'page-check': { status: 'queued' },
      scoring: { status: 'queued' }, 'final-score': { status: 'queued' } }), jobUrl);
  db.close();
  t.same(await urls(app, 'not-run'), [jobUrl]);
});

t.test('single-Job Pipeline Preview can retry Invalid Jobs and refuses a disabled Pipeline', async t => {
  let accept = false;
  const app = testApp(t, { fetchPage: async url => ({ kind: 'page', via: 'generic', status: 404, finalUrl: url, contentType: 'text/plain', body: Buffer.from('') }), jev: async input => {
    const id = Number(Object.keys(input.questions)[0]);
    return id === 10 ? { model: 'test', answers: { 10: { type: 'noul', noul: accept ? 0.9 : 0.1 } } } : answer(input);
  } });
  await setup(app);
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'A clear job posting' }] } });
  await app.pipeline.idle();
  t.same(await urls(app, 'invalid'), [jobUrl]);
  accept = true;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: { ...check, context: 'Updated: <Job>' } });
  const retry = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'invalid', jobUrl } });
  t.equal(retry.statusCode, 200, retry.body);
  t.match(retry.json(), { job: { state: null, incomplete: false, finalScore: 100 } });
  await setPipeline(app, { descriptionCheck: null, finalScore: null, scoring: [] });
  const disabled = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(jobUrl)}/judge`, payload: { mode: 'missing' } });
  t.equal(disabled.statusCode, 409);
  t.match(disabled.json(), { error: /Pipeline is disabled/ });
});
