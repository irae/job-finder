import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { DEFAULT_PIPELINE_YAML } from '../../src/pipeline/definition.ts';
import { setJobFlags, setPipeline, testApp } from './helpers.ts';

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
  const app = testApp(t, { fetchPage: async url => ({ kind: 'page', via: 'generic', status: 200, finalUrl: url, contentType: 'text/html',
    body: Buffer.from(`<main>${'Write reliable software with a friendly team. '.repeat(10)}</main>`) }), jev: async input => {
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

const groupPreview = (app: ReturnType<typeof testApp>, group: string, urls: string[]) =>
  inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group, urls } });

t.test('Pipeline preview runs every Job in the group and still previews one Job by URL', async t => {
  const calls: string[] = [];
  const app = testApp(t, { jev: async (input: JevInput) => { calls.push(input.state); return answer(input); } });
  const second = `${jobUrl}-2`;
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: jobUrl, description: 'A clear job posting' },
    { url: second, description: 'Another clear job posting' },
  ] } });
  await setup(app);
  t.same(await urls(app, 'not-run'), [jobUrl, second]);

  const preview = await groupPreview(app, 'not-run', [jobUrl, second]);
  t.equal(preview.statusCode, 200, preview.body);
  const body = preview.json();
  t.equal(body.rateLimit, undefined);
  t.match(body.results[0], { url: jobUrl, pipelineError: null, job: { incomplete: false, finalScore: 100 } });
  t.match(body.results[1], { url: second, pipelineError: null, job: { incomplete: false, finalScore: 100 } });
  t.same(await urls(app, 'not-run'), []);
  t.same((await urls(app, 'best')).sort(), [second, jobUrl].sort());
  t.equal(calls.length, 6, 'each Job is checked, scored and given a Final Score');
  t.equal((await inject(app.handler, '/api/runs')).json().runs.length, 0, 'a group Pipeline preview is not a JEV batch or a Run');

  const examples = await groupPreview(app, 'examples', [jobUrl]);
  t.equal(examples.statusCode, 400);
  t.match(examples.json(), { error: /Example Jobs/ });
  const stale = await groupPreview(app, 'not-run', [jobUrl]);
  t.equal(stale.statusCode, 409);
  const single = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'best', jobUrl } });
  t.equal(single.statusCode, 200, single.body);
  t.equal(single.json().results, undefined);
  t.match(single.json(), { job: { finalScore: 100 } });
});

t.test('Starred Pipeline Preview skips Closed Jobs, and individual attempts explain why they cannot run', async t => {
  const closedUrl = `${jobUrl}-closed`;
  const calls: string[] = [];
  const app = testApp(t, {
    fetchPage: async target => ({ kind: 'page', via: 'http', status: target === closedUrl ? 404 : 403,
      finalUrl: target, contentType: 'text/plain', body: Buffer.from('') }),
    jev: async input => { calls.push(input.state); return answer(input); },
  });
  const submit = (url: string, description: string) => inject(app.handler, { method: 'POST', url: '/api/intake',
    payload: { source: 'synthetic', jobs: [{ url, description }] } });
  await submit(closedUrl, 'Closed role');
  await submit(jobUrl, 'Open role');
  await setJobFlags(app, closedUrl, { starred: true });
  await setJobFlags(app, jobUrl, { starred: true });
  await setup(app);
  await submit(closedUrl, 'Closed role, resubmitted');
  await app.pipeline.idle();
  t.same((await urls(app, 'starred')).sort(), [jobUrl, closedUrl].sort());

  const group = await groupPreview(app, 'starred', [closedUrl, jobUrl]);
  t.equal(group.statusCode, 200, group.body);
  t.same(group.json().results?.map((row: { url: string }) => row.url), [jobUrl]);
  t.match(group.json().results?.[0], { job: { finalScore: 100 } });
  t.equal(calls.some(text => text.includes('Closed role')), false);

  const single = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'starred', jobUrl: closedUrl } });
  const retry = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(closedUrl)}/judge`, payload: { mode: 'missing' } });
  for (const result of [single, retry]) {
    t.equal(result.statusCode, 409);
    t.match(result.json(), { error: /Job is Closed/ });
  }
});

t.test('a group Pipeline preview keeps going after a Stop or a Job Page deferral', async t => {
  const stoppedUrl = `${jobUrl}-stop`;
  const deferredUrl = `${jobUrl}-defer`;
  const doneUrl = `${jobUrl}-done`;
  const fetches: string[] = [];
  const app = testApp(t, {
    fetchPage: async target => {
      fetches.push(target);
      if (target !== deferredUrl) throw new Error('Posting site unavailable');
      return { kind: 'rate-limited', status: 429, retryAfter: '60' };
    },
    jev: async input => {
      const id = Number(Object.keys(input.questions)[0]);
      if (input.state.includes('Deal breaker posting') && id === 20) return { model: 'test', answers: { 20: { type: 'noul', noul: 0.1 } } };
      return answer(input);
    },
  });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: stoppedUrl, description: 'Deal breaker posting' },
    { url: deferredUrl, description: '' },
    { url: doneUrl, description: 'A clear job posting' },
  ] } });
  await setup(app);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...scoring, questions: [{ ...scoring.questions[0], dealBreaker: true }] } });
  const stoppingYaml = DEFAULT_PIPELINE_YAML.replace('    input: prompt-list\n    requires-one-of:', '    input: prompt-list\n    stop-if-deal-breakers: true\n    requires-one-of:');
  await setPipeline(app, { descriptionCheck: 1, finalScore: 3, scoring: [2] }, stoppingYaml);

  const preview = await groupPreview(app, 'not-run', [stoppedUrl, deferredUrl, doneUrl]);
  t.equal(preview.statusCode, 200, preview.body);
  const body = preview.json();
  t.equal(body.rateLimit, undefined);
  t.equal(body.results.length, 3);
  t.match(body.results[0], { url: stoppedUrl, pipelineError: null, job: { stopped: true } });
  t.match(body.results[1], { url: deferredUrl, pending: true });
  t.match(body.results[2], { url: doneUrl, pipelineError: null, job: { stopped: false, incomplete: false, finalScore: 100 } });
  t.same(fetches, [stoppedUrl, deferredUrl, doneUrl]);
  t.same(await urls(app, 'stopped'), [stoppedUrl]);
  t.same(await urls(app, 'best'), [doneUrl]);
});

t.test('a group Pipeline preview stops on the first JEV 429 or a closed gate', async t => {
  let now = Date.parse('2026-12-07T12:00:00Z');
  let release: (() => void) | undefined;
  let limitScore = true;
  const calls: string[] = [];
  const one = `${jobUrl}-1`;
  const two = `${jobUrl}-2`;
  const three = `${jobUrl}-3`;
  const app = testApp(t, {
    runTiming: {
      now: () => now,
      sleep: (ms, signal) => new Promise<void>(resolve => {
        release = () => { now += ms; resolve(); };
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    },
    jev: async input => {
      calls.push(input.state);
      const id = Number(Object.keys(input.questions)[0]);
      if (input.state.includes('Second posting') && id === 20 && limitScore) {
        limitScore = false;
        throw new JevError('JEV returned HTTP 429.', { httpStatus: 429, errorKind: 'http', retryAfterMs: 5_000 });
      }
      return answer(input);
    },
  });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: one, description: 'First posting' },
    { url: two, description: 'Second posting' },
    { url: three, description: 'Third posting' },
  ] } });
  await setup(app);
  for (const url of [one, two, three]) await setJobFlags(app, url, { starred: true });

  const preview = await groupPreview(app, 'starred', [one, two, three]);
  t.equal(preview.statusCode, 200, preview.body);
  const body = preview.json();
  t.match(body.results[0], { url: one, pipelineError: null, job: { finalScore: 100 } });
  t.match(body.results[1], { url: two, pending: true, pendingReason: 'jev', retryAt: '2026-12-07T12:00:05.000Z', probing: false });
  t.equal(body.results.length, 2);
  t.match(body, { unattempted: 1, rateLimit: { retryAt: '2026-12-07T12:00:05.000Z', probing: false } });
  t.equal(calls.some(state => state.includes('Third posting')), false, 'Jobs after the 429 are not started');

  const callsBefore = calls.length;
  const blocked = await groupPreview(app, 'starred', [one, two, three]);
  t.equal(blocked.statusCode, 200, blocked.body);
  t.match(blocked.json(), { results: [], unattempted: 3, rateLimit: { retryAt: '2026-12-07T12:00:05.000Z', probing: false } });
  t.equal(calls.length, callsBefore, 'a closed gate does not start another Job');

  release?.();
  for (let attempt = 0; attempt < 20 && calls.filter(state => state.includes('Second posting')).length < 3; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  t.equal(calls.some(state => state.includes('Third posting')), false, 'the Job that hit the gate can finish without starting the rest');
});
