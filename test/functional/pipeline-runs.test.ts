import { once } from 'node:events';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { inject } from 'light-my-request';
import t from 'tap';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { DEFAULT_PIPELINE_YAML } from '../../src/pipeline/definition.ts';
import { refreshEvidenceDigests } from '../../src/store/description.ts';
import { setPipeline, testApp } from './helpers.ts';

const check: PromptDraft = { id: 1, title: 'Check', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const fit: PromptDraft = { id: 2, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 20, kind: 'noul', instructions: 'Original fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const finalPrompt: PromptDraft = { id: 3, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 30, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }] };
const url = (name: string) => `https://example.com/${name}`;
const pageText = 'Write reliable software and work with teammates to improve it. '.repeat(4).trim();
const page = (finalUrl: string) => ({
  kind: 'page' as const, via: 'http', status: 200, finalUrl, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${pageText}</main></body></html>`),
});

function answerFor(input: JevInput, noul = 0.9) {
  return { model: 'jev-test', answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id,
    question.type === 'noul' ? { type: 'noul', noul } : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 },
  ])), usage: { input_tokens: 100, output_tokens: 5 } };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

async function prompts(app: ReturnType<typeof testApp>, drafts = [check, fit, finalPrompt]) {
  for (const draft of drafts) {
    const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    t.equal(response.statusCode, 200, response.body);
  }
}

async function intake(app: ReturnType<typeof testApp>, jobs: { url: string; description?: string; title?: string }[]) {
  const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } });
  t.equal(response.statusCode, 200, response.body);
}

function rows(app: { dataDir: string }, sql: string, ...params: (string | number)[]) {
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try { return db.prepare(sql).all(...params); }
  finally { db.close(); }
}

function runRows(app: { dataDir: string }, runId: number) {
  return rows(app, 'SELECT url, status, position FROM run_jobs WHERE run_id = ? ORDER BY position', runId) as { url: string; status: string; position: number }[];
}

async function listen(test: Pick<typeof t, 'teardown'>, app: ReturnType<typeof testApp>) {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  test.teardown(() => { app.server.close(); app.server.closeAllConnections(); });
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

async function readFrames(base: string, count: number) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/runs/stream`, { signal: controller.signal });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const found: { event: string; data: Record<string, unknown> }[] = [];
  let pending = '';
  while (found.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += value;
    let end: number;
    while ((end = pending.indexOf('\n\n')) !== -1) {
      const block = pending.slice(0, end);
      pending = pending.slice(end + 2);
      const event = block.split('\n').find(line => line.startsWith('event: '))?.slice(7) ?? '';
      const dataLine = block.split('\n').find(line => line.startsWith('data: '));
      if (event && dataLine) found.push({ event, data: JSON.parse(dataLine.slice(6)) as Record<string, unknown> });
    }
  }
  return { frames: found, close: () => { controller.abort(); void reader.cancel(); } };
}

t.test('selection counts exclude Archived, Closed, Started, and Applied Jobs and estimate an upper bound', async t => {
  const app = testApp(t, { jev: async input => answerFor(input) });
  await prompts(app);
  await intake(app, [
    { url: url('fresh'), description: 'A clear role', title: 'Fresh' },
    { url: url('unchecked'), title: 'Unchecked' },
    { url: url('invalid'), description: 'Broken', title: 'Invalid' },
    { url: url('stopped'), description: 'Stopped role', title: 'Stopped' },
    { url: url('archived'), description: 'Archived role', title: 'Archived' },
    { url: url('applied'), description: 'Applied role', title: 'Applied' },
    { url: url('started'), description: 'Started role', title: 'Started' },
    { url: url('closed'), description: 'Closed role', title: 'Closed' },
  ]);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare(`UPDATE jobs SET intake_check = 'passed' WHERE url = ?`).run(url('fresh'));
  db.prepare(`UPDATE jobs SET page_check = 'failed', intake_check = 'failed' WHERE url = ?`).run(url('invalid'));
  for (const name of ['fresh', 'invalid']) refreshEvidenceDigests(db, url(name));
  db.prepare(`UPDATE jobs SET applied = 'apply-clicked' WHERE url = ?`).run(url('started'));
  db.prepare(`UPDATE jobs SET starred = 1, closed = 1 WHERE url = ?`).run(url('closed'));
  db.prepare(`INSERT INTO pipeline_attempts (url, intake_revision, started_at, finished_at, required_steps, outcomes, stopped)
    VALUES (?, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z', '["scoring","final-score"]', ?, 1)`)
    .run(url('stopped'), JSON.stringify({ scoring: { status: 'stopped' }, 'final-score': { status: 'skipped' } }));
  db.close();
  await inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url('archived'))}/flags`, payload: { archived: true } });
  await inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url('applied'))}/flags`, payload: { applied: 'user-confirmed' } });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });

  const estimate = async (query: string) => (await inject(app.handler, `/api/runs/estimate?${query}`)).json();
  const notRun = await estimate('selections=not-run');
  t.same(notRun.counts, { 'not-run': 2, incomplete: 1, stale: 0, stopped: 1, invalid: 1, all: 4 });
  t.equal(notRun.matchingJobs, 2);
  t.equal(notRun.estimatedCalls, 6);
  t.equal(notRun.estimatedInputTokens, 18000);
  t.equal(notRun.estimatedCostUsd, 18000 * 0.042 / 1_000_000);
  t.equal(notRun.resumableRun, null);
  t.equal((await estimate('selections=incomplete')).matchingJobs, 1);
  t.equal((await estimate('selections=invalid')).matchingJobs, 1);
  t.equal((await estimate('selections=stopped')).matchingJobs, 1);
  t.equal((await estimate('selections=not-run,incomplete')).matchingJobs, 2);
  t.equal((await estimate('all=true')).matchingJobs, 4);
  t.equal((await estimate('selections=nope')).error, 'Expected selections (not-run, incomplete, stale, stopped, invalid) or all');

  await intake(app, [{ url: url('current'), description: 'Current role', title: 'Current' }]);
  await app.pipeline.idle();
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: { ...check, context: 'Edited <Job>' } });
  const afterCheckEdit = await estimate('selections=stale');
  t.equal(afterCheckEdit.matchingJobs, 0);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: check });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fit, context: 'Edited <Job>' } });
  const stale = await estimate('selections=stale');
  t.equal(stale.counts.stale, 1);
  t.equal(stale.matchingJobs, 1);
  t.equal(stale.estimatedCalls, 2);
  await intake(app, [{ url: url('fresh-after'), description: 'After the edit', title: 'After' }]);
  await app.pipeline.idle();
  t.equal((await estimate('selections=stale')).counts.stale, 1);
  t.equal((await estimate('selections=not-run')).counts['not-run'], 2);
});

t.test('restoring original inputs reuses an untouched Judgment, but requires a new call after replacement', async t => {
  let calls = 0;
  const app = testApp(t, { jev: async input => { calls++; return answerFor(input); } });
  const jobUrl = url('reverted');
  const detailUrl = `/api/jobs/${encodeJobId(jobUrl)}`;
  await prompts(app);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await intake(app, [{ url: jobUrl, description: 'A clear role' }]);
  await app.pipeline.idle();
  t.equal(calls, 3);

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fit, context: 'Edited <Job>' } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fit });
  t.match((await inject(app.handler, detailUrl)).json().judgments.find((item: { prompt: { id: number } }) => item.prompt.id === 2), { state: 'Answered' });
  t.match((await inject(app.handler, '/api/runs/estimate?selections=stale')).json(), { counts: { stale: 0 }, matchingJobs: 0, estimatedCalls: 0 });

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fit, context: 'Edited <Job>' } });
  const edited = await inject(app.handler, { method: 'POST', url: `${detailUrl}/judge`, payload: { mode: 'stale' } });
  t.match(edited.json(), { pipelineError: null });
  t.equal(calls, 4, 'version B replaced version A');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fit });

  const detail = (await inject(app.handler, detailUrl)).json();
  t.match(detail.judgments.find((item: { prompt: { id: number } }) => item.prompt.id === 2), { state: 'Stale' });
  const estimate = await inject(app.handler, '/api/runs/estimate?selections=stale');
  t.match(estimate.json(), { counts: { stale: 1 }, matchingJobs: 1, estimatedCalls: 2 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'] } });
  t.equal(started.statusCode, 202, started.body);
  await app.runner.idle();
  t.equal(calls, 5, 'the Run called JEV for the restored ordinary Prompt and reused Final Score');
  t.match((await inject(app.handler, detailUrl)).json().judgments.find((item: { prompt: { id: number } }) => item.prompt.id === 2), { state: 'Answered' });
});

t.test('Run selection and estimates read the retained answer, not other answers saved for the same Job URL', async t => {
  let calls = 0;
  let scoringDown = false;
  const shared = url('shared');
  const exampleOnly = url('example-only');
  const app = testApp(t, {
    exampleJobs: () => [shared, exampleOnly].map(jobUrl => ({ url: jobUrl, title: 'Example', company: 'Co', page: pageText })),
    jev: async input => {
      calls++;
      if (scoringDown && input.questions[20]) throw new JevError('JEV returned HTTP 500.', { httpStatus: 500, errorKind: 'http' });
      return answerFor(input);
    },
  });
  t.capture(console, 'error');
  await prompts(app);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await intake(app, [{ url: shared, description: 'A clear role', title: 'Shared' }]);
  await app.pipeline.idle();
  const examplePreview = async (jobUrl: string) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2, group: 'examples' } });
    t.match(response.json().results, [{ outcome: { status: 'Answered' } }], response.body);
  };
  const estimate = async (query: string) => (await inject(app.handler, `/api/runs/estimate?${query}`)).json();

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fit, context: 'Edited <Job>' } });
  await examplePreview(shared);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fit });
  t.match(await estimate('selections=stale'), { counts: { stale: 0, incomplete: 0 }, matchingJobs: 0, estimatedCalls: 0 },
    'a newer Example answer on the Job URL does not make the retained answer Stale for a Run');

  scoringDown = true;
  await intake(app, [{ url: exampleOnly, description: 'Another clear role', title: 'Example only' }]);
  await app.pipeline.idle();
  scoringDown = false;
  await examplePreview(exampleOnly);
  const incomplete = await estimate('selections=incomplete');
  t.match(incomplete, { counts: { stale: 0, incomplete: 1 }, matchingJobs: 1, estimatedCalls: 2 },
    'an Example answer is not the Job\'s scoring answer, so the Job is Incomplete and needs both scoring calls');
  t.equal(calls, 7);
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['incomplete'] } });
  t.equal(started.statusCode, 202, started.body);
  await app.runner.idle();
  t.equal(calls, 9, 'the Run made the two estimated calls and reused the Description Check');
  t.match(await estimate('all=true'), { counts: { incomplete: 0, stale: 0 }, estimatedCalls: 0 });
});

t.test('a missing Final Score selects Incomplete while the Inbox shows the fallback, and only Outlet changes call the Final Score again', async t => {
  const calls: number[] = [];
  const app = testApp(t, { jev: async input => { calls.push(Number(Object.keys(input.questions)[0])); return answerFor(input); } });
  const replacement: PromptDraft = { ...finalPrompt, id: 4, title: 'Final 2', questions: [{ ...finalPrompt.questions[0]!, id: 40 }] };
  await prompts(app, [check, fit, finalPrompt, replacement]);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await intake(app, [{ url: url('final'), description: 'A clear role', title: 'Final' }]);
  await app.pipeline.idle();
  const estimate = async (query: string) => (await inject(app.handler, `/api/runs/estimate?${query}`)).json();
  const run = async (selections: string[]) => {
    calls.length = 0;
    const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections } });
    t.equal(started.statusCode, 202, started.body);
    await app.runner.idle();
    return calls.toSorted((a, b) => a - b);
  };

  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 4 });
  t.match(await estimate('all=true'), { counts: { 'not-run': 0, incomplete: 1, stale: 0 }, estimatedCalls: 1 });
  t.match((await inject(app.handler, '/api/jobs?view=inbox')).json(), { inbox: { stale: 1 }, jobs: [{ url: url('final') }] },
    'the Inbox shows the Stale fallback score for the same Job');
  t.same(await run(['incomplete']), [40], 'the Run calls only the missing Final Score');

  const threshold = { ...fit, questions: [{ ...fit.questions[0]!, threshold: 0.6 }] };
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: threshold });
  t.match(await estimate('selections=stale'), { counts: { incomplete: 0, stale: 1 }, matchingJobs: 1, estimatedCalls: 1 },
    'an included printed Threshold changes only the Final Score input');
  t.same(await run(['stale']), [40]);
  t.match(await estimate('all=true'), { counts: { incomplete: 0, stale: 0 }, estimatedCalls: 0 });

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...threshold, title: 'Renamed fit' } });
  t.match(await estimate('all=true'), { counts: { stale: 0 }, estimatedCalls: 0 }, 'a Prompt title is not Outlet evidence');
});

t.test('retrying after a stopped Run makes no calls for inputs already answered', async t => {
  const calls: number[] = [];
  const hold = gate();
  const finalStarted = gate();
  let holding = true;
  const app = testApp(t, { jev: async input => {
    const question = Number(Object.keys(input.questions)[0]);
    calls.push(question);
    if (question === 30 && holding) { finalStarted.resolve(); await hold.promise; }
    return answerFor(input);
  } });
  await prompts(app);
  await intake(app, ['first', 'second'].map(name => ({ url: url(name), description: `${name} role`, title: name })));
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  t.match((await inject(app.handler, '/api/runs/estimate?selections=not-run')).json(), { matchingJobs: 2, estimatedCalls: 6 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['not-run'], workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  await finalStarted.promise;
  const { run } = started.json();
  await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId: run.id, sessionsCount: run.sessionsCount } });
  holding = false;
  hold.resolve();
  await app.runner.idle();
  t.same(calls, [10, 20, 30], 'one Job reached its Final Score before the Stop');
  t.match((await inject(app.handler, '/api/runs/estimate?selections=not-run')).json(), {
    counts: { 'not-run': 2, incomplete: 1 }, matchingJobs: 2, estimatedCalls: 4, resumableRun: { id: run.id },
  }, 'the interrupted Job published no attempt and needs only its Final Score');

  calls.length = 0;
  const resumed = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['not-run'], workers: 1 } });
  t.equal(resumed.json().resumed, true, resumed.body);
  await app.runner.idle();
  t.same(calls.toSorted((a, b) => a - b), [10, 20, 30, 30], 'only that Job\'s unanswered Final Score and the other Job are called');
  t.same(runRows(app, run.id).map(row => [row.url, row.status]).toSorted(), [[url('first'), 'finished'], [url('second'), 'finished']],
    'Run membership is unchanged');
  t.match((await inject(app.handler, '/api/runs/estimate?all=true')).json(), { counts: { 'not-run': 0, incomplete: 0, stale: 0 }, estimatedCalls: 0 });
});

t.test('runs N workers, resumes by digest and selection, and abandons a different selection', async t => {
  let open = 0;
  let maxOpen = 0;
  const hold = gate();
  const calls: string[] = [];
  const app = testApp(t, { jev: async input => {
    calls.push(input.state);
    open++;
    maxOpen = Math.max(maxOpen, open);
    await hold.promise;
    open--;
    return answerFor(input);
  } });
  await prompts(app);
  await intake(app, ['older', 'newer'].map(name => ({ url: url(name), description: `${name} role`, title: name })));
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['not-run', 'incomplete'], workers: 2 } });
  t.equal(started.statusCode, 202, started.body);
  const body = started.json();
  t.equal(body.resumed, false);
  t.equal(body.run.workers, 2);
  while (open < 2) await new Promise(resolve => setTimeout(resolve, 0));
  t.equal(maxOpen, 2);
  t.same(runRows(app, body.run.id).map(row => row.url), [url('newer'), url('older')]);
  const parallel = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 2 } });
  t.equal(parallel.statusCode, 409);
  const stopped = await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId: body.run.id, sessionsCount: body.run.sessionsCount } });
  t.equal(stopped.statusCode, 202, stopped.body);
  hold.resolve();
  await app.runner.idle();
  t.equal((await inject(app.handler, '/api/runs')).json().runs[0].stopReason, 'user_stopped');
  t.ok(runRows(app, body.run.id).some(row => row.status === 'pending'));

  const resumed = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['incomplete', 'not-run'], workers: 8 } });
  t.equal(resumed.statusCode, 202, resumed.body);
  t.equal(resumed.json().resumed, true);
  t.equal(resumed.json().run.id, body.run.id);
  t.equal(resumed.json().run.workers, 8);
  await app.runner.idle();
  t.equal((await inject(app.handler, '/api/runs')).json().runs[0].stopReason, 'completed');
  t.equal((await inject(app.handler, '/api/runs/estimate?selections=not-run,incomplete')).json().resumableRun, null);
  open = 0;
  const parked = gate();
  hold.promise = parked.promise;
  hold.resolve = parked.resolve;
  await intake(app, [{ url: url('parked'), description: 'Parked role', title: 'Parked' }]);
  const unfinished = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['not-run'], workers: 1 } });
  t.equal(unfinished.statusCode, 202, unfinished.body);
  while (open < 1) await new Promise(resolve => setTimeout(resolve, 0));
  await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId: unfinished.json().run.id, sessionsCount: unfinished.json().run.sessionsCount } });
  parked.resolve();
  await app.runner.idle();
  const replaced = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(replaced.statusCode, 202, replaced.body);
  t.equal(replaced.json().resumed, false);
  await app.runner.idle();
  const listed = (await inject(app.handler, '/api/runs')).json();
  t.equal(listed.totals.runs, 3, 'Pipeline Runs are counted once each, including resumed Runs');
  t.equal(listed.runs.find((run: { id: number }) => run.id === body.run.id).label, 'Pipeline Run');
  t.equal(listed.runs.find((run: { id: number }) => run.id === unfinished.json().run.id).status, 'abandoned');
});

t.test('workers prefer the least busy Job Page backend and stop at three', async t => {
  const active = new Map<string, number>();
  const max = new Map<string, number>();
  const hold = gate();
  const seen = new Set<string>();
  const app = testApp(t, {
    jev: async input => answerFor(input),
    fetchPage: async jobUrl => {
      const host = new URL(jobUrl).hostname;
      seen.add(host);
      active.set(host, (active.get(host) ?? 0) + 1);
      max.set(host, Math.max(max.get(host) ?? 0, active.get(host)!));
      await hold.promise;
      active.set(host, (active.get(host) ?? 1) - 1);
      return page(jobUrl);
    },
  });
  await prompts(app);
  await intake(app, [
    { url: 'https://b.example/job', title: 'Quiet' },
    ...[1, 2, 3, 4].map(id => ({ url: `https://a.example/${id}`, title: `Busy ${id}` })),
  ]);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 4 } });
  t.equal(started.statusCode, 202, started.body);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && ((max.get('a.example') ?? 0) < 3 || !seen.has('b.example'))) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 30));
  t.equal(max.get('a.example'), 3);
  t.equal(max.get('b.example'), 1);
  hold.resolve();
  await app.runner.idle();
});

t.test('a Run joins an Intake attempt and detaches on Stop without aborting it', async t => {
  const hold = gate();
  let calls = 0;
  const app = testApp(t, { jev: async input => { calls++; if (calls === 1) await hold.promise; return answerFor(input); } });
  await prompts(app);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await intake(app, [{ url: url('shared'), description: 'Shared role', title: 'Shared' }]);
  while (calls < 1) await new Promise(resolve => setTimeout(resolve, 0));
  await inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url('shared'))}/flags`, payload: { starred: true } });
  const preview = inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { jobUrl: url('shared'), group: 'starred' } });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 2 } });
  t.equal(started.statusCode, 202, started.body);
  await new Promise(resolve => setTimeout(resolve, 20));
  t.equal(calls, 1);
  const stopped = await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId: started.json().run.id, sessionsCount: 1 } });
  t.equal(stopped.statusCode, 202, stopped.body);
  hold.resolve();
  await app.runner.idle();
  await preview;
  await app.pipeline.idle();
  t.equal(calls, 3);
  t.same(runRows(app, started.json().run.id), [{ url: url('shared'), status: 'pending', position: 0 }]);
  const detail = (await inject(app.handler, `/api/jobs/${encodeJobId(url('shared'))}`)).json();
  t.equal(detail.job.stopped, false);
  t.equal(detail.job.state, null);
});

t.test('stopping a Run preserves an in-flight Judgment shared with Prompt Preview', async t => {
  const dispatched = gate();
  const hold = gate();
  let editedCalls = 0;
  const app = testApp(t, { jev: async input => {
    if (input.state.startsWith('Edited')) {
      editedCalls++;
      dispatched.resolve();
      await hold.promise;
    }
    return answerFor(input);
  } });
  const jobUrl = url('shared-prompt');
  await prompts(app);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await intake(app, [{ url: jobUrl, description: 'A clear role' }]);
  await app.pipeline.idle();
  await inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(jobUrl)}/flags`, payload: { starred: true } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fit, context: 'Edited <Job>' } });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'], workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  const { id: runId, sessionsCount } = started.json().run;
  await dispatched.promise;

  const payload = { jobUrl, group: 'starred', promptId: 2 };
  const preview = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload });
  try {
    await setImmediate();
    const stopped = await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId, sessionsCount } });
    t.equal(stopped.statusCode, 202, stopped.body);
    await app.runner.idle();
  } finally { hold.resolve(); }
  t.match((await preview).json(), { results: [{ reused: true, outcome: { status: 'Answered' } }] });
  const saved = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview/answer', payload });
  t.match(saved.json(), { results: [{ outcome: { status: 'Answered' } }] });
  t.equal(editedCalls, 1, 'the Run and Prompt Preview shared one outbound call');
});

t.test('an Intake revision supersedes the Run attempt and a Job Page 429 defers it', async t => {
  const hold = gate();
  let calls = 0;
  const app = testApp(t, {
    jev: async input => { calls++; await hold.promise; return answerFor(input); },
    fetchPage: async jobUrl => jobUrl.endsWith('/limited')
      ? { kind: 'rate-limited' as const, status: 429, retryAfter: '60' }
      : page(jobUrl),
  });
  await prompts(app);
  await intake(app, [
    { url: url('limited'), title: 'Limited' },
    { url: url('ready'), description: 'Ready role', title: 'Ready' },
    { url: url('revise'), description: 'First description', title: 'Revise' },
  ]);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare(`UPDATE jobs SET first_seen = '2099-01-01T00:00:00.000Z' WHERE url = ?`).run(url('revise'));
  db.close();
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  while (calls < 1) await new Promise(resolve => setTimeout(resolve, 0));
  await intake(app, [{ url: url('revise'), description: 'Replacement description', title: 'Revise' }]);
  hold.resolve();
  await app.runner.idle();
  await app.pipeline.idle();
  const jobs = runRows(app, started.json().run.id);
  t.equal(jobs.find(job => job.url === url('revise'))?.status, 'superseded');
  t.equal(jobs.find(job => job.url === url('limited'))?.status, 'deferred');
  t.equal(jobs.find(job => job.url === url('ready'))?.status, 'finished');
  const stored = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.equal(stored.jobsError, 0);
  t.equal(stored.jobsSuperseded, 1);
  t.equal(stored.jobsDeferred, 1);
  t.equal(stored.stopReason, 'completed');
});

t.test('mid-run edits keep the snapshotted Pipeline', async t => {
  const hold = gate();
  const inputs: string[] = [];
  const app = testApp(t, { jev: async input => { inputs.push(input.state); await hold.promise; return answerFor(input); } });
  await prompts(app);
  await intake(app, [1, 2].map(id => ({ url: url(`edit-${id}`), description: `Role ${id}`, title: `Edit ${id}` })));
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  while (inputs.length < 1) await new Promise(resolve => setTimeout(resolve, 0));
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fit, context: 'EDITED <Job>' } });
  hold.resolve();
  await app.runner.idle();
  t.equal((await inject(app.handler, '/api/runs')).json().runs[0].stopReason, 'completed');
  t.ok(inputs.length > 2);
  t.ok(inputs.every(state => !state.includes('EDITED')));
});

t.test('disabling the Pipeline stops the Run and leaves it resumable without auto-start', async t => {
  const hold = gate();
  let pass = false;
  const app = testApp(t, { jev: async input => { if (!pass) await hold.promise; return answerFor(input); } });
  await prompts(app);
  await intake(app, [1, 2].map(id => ({ url: url(`pause-${id}`), description: `Role ${id}`, title: `Pause ${id}` })));
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  const disabled = await setPipeline(app, { descriptionCheck: null, scoring: [], finalScore: null });
  t.equal(disabled.enabled, false);
  hold.resolve();
  await app.runner.idle();
  const stopped = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.equal(stopped.stopReason, 'pipeline_disabled');
  t.equal(stopped.sessionsCount, 1);
  await new Promise(resolve => setTimeout(resolve, 30));
  t.equal((await inject(app.handler, '/api/runs')).json().runs[0].sessionsCount, 1);
  pass = true;
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const estimate = (await inject(app.handler, '/api/runs/estimate?all=true')).json();
  t.equal(estimate.resumableRun.id, started.json().run.id);
  const resumed = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(resumed.json().resumed, true);
  await app.runner.idle();
  t.equal((await inject(app.handler, '/api/runs')).json().runs[0].stopReason, 'completed');
});

t.test('ten consecutive Job errors stop the Run and a finished Job resets the streak', async t => {
  const app = testApp(t, { jev: async input => {
    if (input.state.includes('good.example')) return answerFor(input);
    throw new Error('down');
  } });
  t.capture(console, 'error');
  await prompts(app);
  const names = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'e10', 'e11', 'e12'];
  await intake(app, names.map(name => ({ url: url(name), description: `Role ${name}`, title: name })));
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  await app.runner.idle();
  const stored = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.equal(stored.stopReason, 'consecutive_errors');
  t.equal(stored.jobsError, 10);
  t.equal(runRows(app, stored.id).filter(row => row.status === 'pending').length, 2);

  const reset = testApp(t, { jev: async input => input.questions[30] || input.state.includes('good role') ? answerFor(input) : Promise.reject(new Error('down')) });
  t.capture(console, 'error');
  await prompts(reset);
  await intake(reset, ['bad-4', 'bad-3', 'good', 'bad-2', 'bad-1'].map(name => ({
    url: url(name), description: name === 'good' ? 'good role' : `bad ${name}`, title: name,
  })));
  await setPipeline(reset, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const second = await inject(reset.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(second.statusCode, 202, second.body);
  await reset.runner.idle();
  const done = (await inject(reset.handler, '/api/runs')).json().runs[0];
  t.equal(done.stopReason, 'completed');
  t.equal(done.jobsFinished, 1);
  t.equal(done.jobsError, 4);
});

t.test('ten JEV throttle rounds stop the Run as rate_limited and 429 calls are not failures', async t => {
  let now = Date.parse('2026-06-01T00:00:00.000Z');
  const app = testApp(t, {
    runTiming: { now: () => now, sleep: async ms => { now += ms; } },
    jev: async () => { throw new JevError('limited', { httpStatus: 429, errorKind: 'http', retryAfterMs: 1000 }); },
  });
  await prompts(app);
  await intake(app, [{ url: url('throttled'), description: 'Throttled role', title: 'Throttled' }]);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { all: true, workers: 1 } });
  t.equal(started.statusCode, 202, started.body);
  await app.runner.idle();
  const listed = (await inject(app.handler, '/api/runs')).json();
  t.equal(listed.runs[0].stopReason, 'rate_limited');
  t.equal(listed.runs[0].label, 'Pipeline Run');
  t.equal(listed.runs[0].jobsError, 0);
  t.equal(listed.totals.failedCalls, 0);
  t.ok(listed.runs[0].calls.some((call: { httpStatus: number }) => call.httpStatus === 429));
  t.equal(runRows(app, listed.runs[0].id)[0]?.status, 'pending');
  const estimate = (await inject(app.handler, '/api/runs/estimate?all=true')).json();
  t.equal(estimate.resumableRun.id, listed.runs[0].id);
});

t.test('a passing Run moves an Invalid or Stopped Job into the Inbox', async t => {
  const yaml = DEFAULT_PIPELINE_YAML.replace('    input: prompt-list\n', '    input: prompt-list\n    stop-if-deal-breakers: true\n');
  const blocking = { ...fit, questions: [{ ...fit.questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async input => answerFor(input, input.questions[20] ? 0.1 : 0.9) });
  await prompts(app, [check, blocking, finalPrompt]);
  await intake(app, [{ url: url('invalid-job'), description: 'Recover me', title: 'Invalid' }]);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare(`UPDATE jobs SET page_check = 'failed', intake_check = 'failed' WHERE url = ?`).run(url('invalid-job'));
  refreshEvidenceDigests(db, url('invalid-job'));
  db.close();
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 }, yaml);
  await intake(app, [{ url: url('stop-job'), description: 'Stop me please', title: 'Stopped' }]);
  await app.pipeline.idle();
  let inbox = (await inject(app.handler, '/api/jobs?view=inbox&limit=20')).json().jobs as { url: string }[];
  t.notOk(inbox.some(job => job.url === url('stop-job') || job.url === url('invalid-job')));
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fit });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stopped', 'invalid'], workers: 2 } });
  t.equal(started.statusCode, 202, started.body);
  await app.runner.idle();
  inbox = (await inject(app.handler, '/api/jobs?view=inbox&limit=20')).json().jobs;
  t.ok(inbox.some(job => job.url === url('stop-job')));
  t.ok(inbox.some(job => job.url === url('invalid-job')));
});

t.test('the Queue stream stays open while idle and reports live work', async t => {
  const hold = gate();
  let calls = 0;
  const app = testApp(t, { jev: async input => { calls++; await hold.promise; return answerFor(input); } });
  await prompts(app);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const base = await listen(t, app);
  const idle = await readFrames(base, 2);
  t.ok(idle.frames.some(frame => frame.event === 'queue' && frame.data.descriptionCounts));
  t.ok(idle.frames.some(frame => frame.event === 'state' && frame.data.active === false));
  idle.close();
  await intake(app, [{ url: url('queued'), description: 'Queued role', title: 'Queued' }]);
  while (calls < 1) await new Promise(resolve => setTimeout(resolve, 0));
  const live = await readFrames(base, 2);
  const queue = live.frames.filter(frame => frame.event === 'queue').map(frame => frame.data);
  t.ok(queue.some(frame => (frame.inFlight as { origin: string; title: string | null; step: string | null }[])
    .some(job => job.origin === 'intake' && job.title === 'Queued' && job.step)));
  hold.resolve();
  await app.pipeline.idle();
  live.close();
});
