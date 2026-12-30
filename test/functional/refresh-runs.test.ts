import { strictEqual } from 'node:assert';
import { once } from 'node:events';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { inboxAgreement, openSse, seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const now = '2026-01-10T12:00:00.000Z';
const url = (name: string) => `https://example.test/${name}`;
const jobApi = (name: string) => `/api/jobs/${encodeJobId(url(name))}`;
const appFor = (test: Pick<typeof t, 'teardown'>, options: Parameters<typeof testApp>[1] = {}) =>
  testApp(test, { now: () => new Date(now), ...options });
const post = (app: ReturnType<typeof testApp>, url: string, payload: object) => inject(app.handler, { method: 'POST', url, payload });
const estimate = (app: ReturnType<typeof testApp>, query = '') => inject(app.handler, `/api/runs/refresh/estimate${query}`);
const start = (app: ReturnType<typeof testApp>, options: object = {}) => post(app, '/api/runs/refresh/start', options);
const detail = async (app: ReturnType<typeof testApp>, name: string) => (await inject(app.handler, jobApi(name))).json();
const pageText = 'Write reliable software and work with teammates to improve it. '.repeat(6).trim();
const changedText = 'Lead geological surveys across remote mountain ranges and analyze collected mineral samples. '.repeat(4).trim();
const page = (finalUrl: string, status = 200, text = pageText) => ({
  kind: 'page' as const, via: 'http', status, finalUrl, contentType: 'text/html', body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});

async function stream(test: Pick<typeof t, 'teardown'>, app: ReturnType<typeof testApp>) {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const sse = openSse(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/runs/stream`);
  test.teardown(() => sse.close());
  await sse.next();
  await sse.next();
  return sse;
}

async function nextRun(sse: ReturnType<typeof openSse>, when: (frame: Record<string, unknown>) => boolean) {
  while (true) {
    const frame = await sse.next();
    if (when(frame)) return frame;
  }
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function answer(input: JevInput) {
  return { model: 'jev-test', answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id,
    question.type === 'noul' ? { type: 'noul', noul: 0.9 }
      : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 },
  ])) };
}

async function configure(app: ReturnType<typeof testApp>) {
  const check: PromptDraft = { id: 1, title: 'Check', summary: '', context: '<Job>', archived: false, enabled: false,
    questions: [{ id: 10, kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
  const final: PromptDraft = { id: 3, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
    questions: [{ id: 30, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
      criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }] };
  for (const prompt of [check, { ...check, id: 2, title: 'Fit', questions: [{ ...check.questions[0]!, id: 20 }] }, final]) {
    const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
    strictEqual(response.statusCode, 200, response.body);
  }
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
}

async function addJobs(app: ReturnType<typeof testApp>, ...names: string[]) {
  const result = await post(app, '/api/intake', { source: 'synthetic', jobs: names.map(name => ({ url: url(name), title: name })) });
  if (result.statusCode !== 200) throw new Error(result.body);
}

function seed(app: ReturnType<typeof testApp>, setup: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try { setup(db); } finally { db.close(); }
}

t.test('estimates each Refresh Run scope, excluding recent checks before counting final Closed Jobs', async t => {
  const app = appFor(t);
  await addJobs(app, 'inbox', 'starred', 'started', 'applied', 'at-cutoff', 'recent-check', 'recent-page', 'archived', 'stopped',
    'unchecked', 'invalid', 'auto-closed', 'manual-closed', 'closed-applied', 'closed-starred', 'closed-without-description', 'final', 'recent-final');
  for (const name of ['inbox', 'starred', 'started', 'applied', 'at-cutoff', 'recent-check', 'recent-page', 'archived', 'stopped',
    'auto-closed', 'manual-closed', 'closed-applied', 'closed-starred', 'final', 'recent-final']) seedJobPage(app, url(name), 'A clear role');
  for (const [name, flags] of [
    ['starred', { starred: true }], ['applied', { applied: 'user-confirmed' }], ['closed-applied', { applied: 'user-confirmed' }],
    ['closed-starred', { starred: true }], ['archived', { archived: true }], ['manual-closed', { archived: true }],
  ] as const) await setJobFlags(app, url(name), flags);
  t.equal((await post(app, `${jobApi('started')}/apply`, {})).statusCode, 200);
  seed(app, db => {
    const checkAt = db.prepare('UPDATE jobs SET last_conclusive_check_at = ? WHERE url = ?');
    checkAt.run('2026-01-03T12:00:00.000Z', url('at-cutoff'));
    for (const name of ['recent-check', 'recent-final']) checkAt.run('2026-01-09T12:00:00.000Z', url(name));
    db.prepare('UPDATE job_pages SET fetched_at = ? WHERE url = ?').run('2026-01-09', url('recent-page'));
    db.prepare("UPDATE jobs SET page_check = 'failed' WHERE url = ?").run(url('invalid'));
    db.prepare(`INSERT INTO pipeline_attempts (url, intake_revision, started_at, finished_at, required_steps, outcomes, stopped)
      VALUES (?, 1, ?, ?, '[]', '{}', 1)`).run(url('stopped'), now, now);
    const close = db.prepare('UPDATE jobs SET closed = 1, closed_final = ? WHERE url = ?');
    for (const name of ['auto-closed', 'manual-closed', 'closed-applied', 'closed-starred', 'closed-without-description']) close.run(0, url(name));
    for (const name of ['final', 'recent-final']) close.run(1, url(name));
    db.prepare('UPDATE jobs SET archived = 1, closed_auto_archived = 1 WHERE url = ?').run(url('auto-closed'));
  });

  const defaults = await estimate(app);
  t.equal(defaults.statusCode, 200, defaults.body);
  t.match(defaults.json(), { scope: 'visible', skipCheckedWithinDays: 7, workers: 4, matchingJobs: 5, skippedFinal: 0 });
  t.match((await estimate(app, '?scope=visible&skipCheckedWithinDays=0')).json(), { matchingJobs: 7, skippedFinal: 0 });
  t.match((await estimate(app, '?scope=closed&workers=8')).json(), { scope: 'closed', workers: 8, matchingJobs: 5, skippedFinal: 1 });
  t.match((await estimate(app, '?scope=closed&skipCheckedWithinDays=0')).json(), { matchingJobs: 5, skippedFinal: 2 });
  t.match((await estimate(app, '?scope=all')).json(), { matchingJobs: 11, skippedFinal: 1 }, 'Visible, Closed and Unchecked Jobs');
  for (const query of ['?scope=archived', '?skipCheckedWithinDays=-1', '?skipCheckedWithinDays=0.5', '?skipCheckedWithinDays=', '?workers=9']) {
    t.equal((await estimate(app, query)).statusCode, 400, query);
  }
});

t.test('a Refresh Run closes a Job and streams a completion snapshot even with the Pipeline disabled', async t => {
  const app = appFor(t, { fetchPage: async target => page(target, 410) });
  await addJobs(app, 'gone');
  seedJobPage(app, url('gone'), pageText);
  const sse = await stream(t, app);
  const started = await start(app);
  t.equal(started.statusCode, 202, started.body);
  if (started.statusCode !== 202) return;
  const { run } = started.json();
  t.match(run, { kind: 'refresh', sessionsCount: 1, status: 'running', total: 1, workers: 4,
    refresh: { scope: 'visible', skipCheckedWithinDays: 7, matchingJobs: 1, skippedFinal: 0,
      pipelineEnabled: false, descriptionCheckAvailable: false } });
  t.match(await nextRun(sse, frame => frame.active === true), { run: { id: run.id, processed: 0 } });
  t.match(await nextRun(sse, frame => frame.active === false && !!frame.run), { run: { id: run.id, status: 'completed', processed: 1,
    refresh: { counters: { open: 0, updated: 0, enqueued: 0, closed: 1, reopened: 0, deferred: 0, inconclusive: 0, jevCalls: 0, skipped: 0 } } } });
  t.match(await detail(app, 'gone'), {
    job: { closed: true, closedReason: 'http-410', archived: true, description: pageText },
    debug: { lastCheck: { at: now, outcome: 'closed:http-410', streakStartedAt: now, final: false }, jobPage: { status: 200 } },
  });
  t.same((await inboxAgreement(app)).jobs, []);
  t.same((await inboxAgreement(app, 'view=archived&incomplete=true')).jobs.map(job => job.url), [url('gone')]);
  t.match((await inject(app.handler, '/api/runs')).json().runs[0], { id: run.id, kind: 'refresh', label: 'Refresh Run', status: 'completed' });
  t.equal((await start(app)).statusCode, 400, 'no Jobs match the default scope after closing');
  for (const payload of [{ workers: '2' }, { scope: 'inbox' }, { skipCheckedWithinDays: null }]) {
    t.equal((await start(app, payload)).statusCode, 400);
  }
});

t.test('a Workday 403 closes the Job only with the error code S22', async t => {
  const app = appFor(t, { fetchPage: async target => ({
    kind: 'page', via: 'workday', status: 403, finalUrl: target, contentType: 'application/json',
    body: Buffer.from(JSON.stringify({ errorCode: target.endsWith('/gone') ? 'S22' : 'S21' })),
  }) });
  await addJobs(app, 'gone', 'blocked');
  for (const name of ['gone', 'blocked']) seedJobPage(app, url(name), pageText);
  t.equal((await start(app, { scope: 'visible', skipCheckedWithinDays: 0 })).statusCode, 202);
  await app.runner.idle();
  t.match(await detail(app, 'gone'), { job: { closed: true, closedReason: 'ats-closed', description: pageText }, debug: { lastCheck: { outcome: 'closed:ats-closed' } } });
  t.match(await detail(app, 'blocked'), { job: { closed: false, description: pageText }, debug: { lastCheck: { outcome: 'inconclusive:http-403' } } });
});

t.test('Refresh Runs reopen Closed Jobs, leave manual archives intact, and preserve cached pages on deferral and inconclusive fetches', async t => {
  const fetched: string[] = [];
  const app = appFor(t, { fetchPage: async target => {
    fetched.push(target);
    if (target === url('defers')) return { kind: 'rate-limited', status: 429, retryAfter: '3600' };
    return page(target, target === url('inconclusive') ? 503 : 200);
  } });
  await addJobs(app, 'auto', 'manual', 'final', 'defers', 'inconclusive', 'open');
  for (const name of ['auto', 'manual', 'final', 'defers', 'inconclusive', 'open']) seedJobPage(app, url(name), pageText);
  seed(app, db => {
    const close = db.prepare('UPDATE jobs SET closed = 1, archived = 1, closed_final = ?, closed_auto_archived = ? WHERE url = ?');
    close.run(0, 1, url('auto'));
    close.run(0, 0, url('manual'));
    close.run(1, 1, url('final'));
  });
  const sse = await stream(t, app);
  const closed = await start(app, { scope: 'closed', skipCheckedWithinDays: 0 });
  t.equal(closed.statusCode, 202, closed.body);
  if (closed.statusCode !== 202) return;
  t.match(closed.json().run.refresh, { matchingJobs: 2, skippedFinal: 1 });
  t.match(await nextRun(sse, frame => frame.active === false && !!frame.run), { run: { processed: 2, refresh: { counters: { reopened: 2, updated: 0 } } } });
  t.same(fetched.toSorted(), [url('auto'), url('manual')]);
  for (const name of ['auto', 'manual']) {
    t.match(await detail(app, name), { job: { closed: false, closedReason: null, archived: name === 'manual' },
      debug: { lastCheck: { at: now, outcome: 'reopened', streakStartedAt: null, final: false } } });
  }
  t.match(await detail(app, 'final'), { job: { closed: true }, debug: { lastCheck: { at: null, final: true } } });

  fetched.length = 0;
  const all = await start(app, { scope: 'all' });
  t.equal(all.statusCode, 202, all.body);
  if (all.statusCode !== 202) return;
  t.match(await nextRun(sse, frame => frame.active === false && !!frame.run), { run: { processed: 3, refresh: { counters: { open: 1, deferred: 1, inconclusive: 1, jevCalls: 0 } } } });
  t.same(fetched.toSorted(), ['defers', 'inconclusive', 'open'].map(url), 'recently Reopened, manually Archived non-Closed and final Closed Jobs stay out');
  for (const [name, outcome, status] of [['defers', 'deferred:http-429', 429], ['inconclusive', 'inconclusive:http-5xx', 200]] as const) {
    t.match(await detail(app, name), { job: { description: pageText, closed: false },
      debug: { lastCheck: { at: now, outcome }, jobPage: { status } } });
  }
  const queue = await nextRun(sse, frame => (frame.deferred as { count?: number } | undefined)?.count === 1);
  t.match(queue, { deferred: { count: 1, earliestRefreshAfter: '2026-01-10T13:00:00.000Z' } });
});

for (const enabled of [true, false]) {
  t.test(`a reopened, changed Description counts as both Reopened and Updated with the Pipeline ${enabled ? 'enabled' : 'disabled'}`, async t => {
    const scoring = gate();
    const checkStarted = gate();
    const check = gate();
    let checks = 0;
    let scores = 0;
    let refreshing = false;
    const app = appFor(t, {
      fetchPage: async target => page(target, 200, changedText),
      jev: async input => {
        if (!refreshing) return answer(input);
        if (input.questions[10]) { checks++; checkStarted.release(); await check.promise; }
        if (input.questions[20]) { scores++; await scoring.promise; }
        return answer(input);
      },
    });
    t.teardown(() => { check.release(); scoring.release(); });
    await addJobs(app, 'changed');
    seedJobPage(app, url('changed'), pageText);
    await configure(app);
    t.equal((await post(app, `${jobApi('changed')}/judge`, { mode: 'stale' })).statusCode, 200);
    t.match((await detail(app, 'changed')).judgments[0], { state: 'Answered' });
    seed(app, db => db.prepare('UPDATE jobs SET closed = 1, archived = 1, closed_auto_archived = 1 WHERE url = ?').run(url('changed')));
    if (!enabled) await setPipeline(app, { descriptionCheck: 1, scoring: [2] });
    refreshing = true;
    const sse = await stream(t, app);
    const started = await start(app, { scope: 'all', workers: 1 });
    t.equal(started.statusCode, 202, started.body);
    if (started.statusCode !== 202) return;
    const { run } = started.json();
    t.match(run.refresh, { pipelineEnabled: enabled, descriptionCheckAvailable: true });
    await checkStarted.promise;
    t.match(await nextRun(sse, frame => frame.active === true &&
      (frame.run as { refresh: { counters: { jevCalls: number } } }).refresh.counters.jevCalls === 1), { run: { processed: 0 } });
    check.release();
    try {
      const finalCounters = { reopened: 1, updated: 1, enqueued: Number(enabled), open: 0, jevCalls: 1 };
      t.match(await nextRun(sse, frame => !!frame.event && (frame.run as { processed: number }).processed === 1),
        { run: { processed: 1, refresh: { counters: finalCounters } } }, 'progress is streamed before completion');
      t.match(await nextRun(sse, frame => frame.active === false && !!frame.run),
        { run: { processed: 1, status: 'completed', refresh: { counters: finalCounters } } });
      t.match(await detail(app, 'changed'), { job: { closed: false, archived: false, description: changedText },
        debug: { lastCheck: { at: now, outcome: 'reopened', streakStartedAt: null, final: false } }, judgments: [{ state: 'Stale' }] });
    } finally { scoring.release(); }
    await app.pipeline.idle();
    t.equal(checks, 1, 'scoring reused the successful Description Check');
    t.equal(scores, Number(enabled));
    t.match((await detail(app, 'changed')).judgments[0], { state: enabled ? 'Answered' : 'Stale' });
  });
}

t.test('a reopened Job with a rejected Job Page falls back to Intake without counting as Updated', async t => {
  const name = 'reopened-with-intake';
  const submitted = 'A clear Intake description';
  const fetched: string[] = [], checks: string[] = [];
  let available = false;
  const app = appFor(t, {
    fetchPage: async target => { fetched.push(target); return page(target, available ? 200 : 404); },
    jev: async input => {
      if (!input.questions[10]) return answer(input);
      checks.push(input.state);
      return { model: 'test', answers: { 10: { type: 'noul', noul: input.state === submitted ? 0.9 : 0.1 } } };
    },
  });
  await configure(app);
  t.equal((await post(app, '/api/intake', { source: 'synthetic', jobs: [{ url: url(name), description: submitted }] })).statusCode, 200);
  await app.pipeline.idle();
  t.match(await detail(app, name), { job: { closed: true, archived: true, description: null } });
  t.same(checks, []);
  available = true;
  const sse = await stream(t, app);
  const started = await start(app, { scope: 'closed', skipCheckedWithinDays: 0 });
  t.equal(started.statusCode, 202, started.body);
  if (started.statusCode !== 202) return;
  t.match(await nextRun(sse, frame => frame.active === false && !!frame.run), { run: { processed: 1, status: 'completed',
    refresh: { counters: { reopened: 1, updated: 0, enqueued: 1, jevCalls: 2 } } } });
  await app.pipeline.idle();
  t.same(fetched, [url(name), url(name)]);
  t.same(checks, [pageText, submitted]);
  t.match(await detail(app, name), { job: { closed: false, archived: false, description: submitted, finalScore: 100 },
    debug: { description: 'intake', intake: { result: 'passed' }, page: { result: 'failed' } } });
});

t.test('a Refresh update is scored even when a Preview of the previous Description is in flight', async t => {
  const previewStarted = gate();
  const releasePreview = gate();
  const scored: string[] = [];
  const app = appFor(t, {
    fetchPage: async target => page(target, 200, changedText),
    jev: async input => {
      if (input.questions[20]) {
        scored.push(input.state);
        if (input.state.includes(pageText)) { previewStarted.release(); await releasePreview.promise; }
      }
      return answer(input);
    },
  });
  await addJobs(app, 'previewed');
  seedJobPage(app, url('previewed'), pageText);
  await configure(app);
  const preview = post(app, `${jobApi('previewed')}/judge`, { mode: 'stale' });
  try {
    await previewStarted.promise;
    const started = await start(app);
    t.equal(started.statusCode, 202, started.body);
    await app.runner.idle();
    t.match(await detail(app, 'previewed'), { job: { description: changedText }, debug: { lastCheck: { outcome: 'updated' } } });
    await setImmediate();
  } finally { releasePreview.release(); }
  await preview;
  await app.pipeline.idle();
  t.equal(scored.length, 2);
  t.ok(scored[1]?.includes(changedText));
  t.match((await detail(app, 'previewed')).judgments[0], { state: 'Answered' });
});

t.test('Refresh and Pipeline Runs share one slot, while Refresh uses parallel workers capped at three fetches per backend', async t => {
  const releaseFetches = gate();
  const concurrent = gate();
  const scoringStarted = gate();
  const releaseScoring = gate();
  let active = 0;
  let peak = 0;
  const fetched: string[] = [];
  const app = appFor(t, {
    fetchPage: async target => {
      fetched.push(target);
      peak = Math.max(peak, ++active);
      if (active === 3) concurrent.release();
      await releaseFetches.promise;
      active--;
      return page(target);
    },
    jev: async input => { scoringStarted.release(); await releaseScoring.promise; return answer(input); },
  });
  const names = ['one', 'two', 'three', 'four', 'five'];
  await addJobs(app, ...names);
  for (const name of names) seedJobPage(app, url(name), pageText);
  await configure(app);
  const sse = await stream(t, app);
  try {
    const started = await start(app, { workers: 8 });
    t.equal(started.statusCode, 202, started.body);
    if (started.statusCode !== 202) return;
    await concurrent.promise;
    t.equal((await start(app)).statusCode, 409);
    t.equal((await post(app, '/api/runs/start', { all: true })).statusCode, 409);
    t.match(await nextRun(sse, frame => !!(frame.inFlight as { origin: string }[] | undefined)?.some(job => job.origin === 'refresh')),
      { inFlight: [{ origin: 'refresh', step: 'fetch-page' }] });
    t.equal(fetched.length, 3, 'the other Jobs are waiting for backend capacity');
    releaseFetches.release();
    t.match(await nextRun(sse, frame => frame.active === false && !!frame.run), { run: { status: 'completed', processed: 5,
      refresh: { counters: { open: 5, jevCalls: 0 } } } });
    t.equal(peak, 3);
    t.same(fetched.toSorted(), names.map(url).toSorted());
    const pipeline = await post(app, '/api/runs/start', { all: true, workers: 1 });
    t.equal(pipeline.statusCode, 202, pipeline.body);
    if (pipeline.statusCode !== 202) return;
    await scoringStarted.promise;
    t.equal((await start(app, { skipCheckedWithinDays: 0 })).statusCode, 409);
  } finally { releaseFetches.release(); releaseScoring.release(); }
  await app.runner.idle();
});

for (const shutdown of [false, true]) {
  t.test(`${shutdown ? 'app shutdown' : 'Stop'} does not publish an unfinished Description Check or stamp unstarted Jobs`, async t => {
    const previousCheck = '2026-01-01T12:00:00.000Z';
    const checkStarted = gate();
    const check = gate();
    const fetched: string[] = [];
    const app = appFor(t, {
      fetchPage: async target => { fetched.push(target); return page(target, 200, changedText); },
      jev: async input => { checkStarted.release(); await check.promise; return answer(input); },
    });
    await addJobs(app, 'a-first', 'b-waiting');
    for (const name of ['a-first', 'b-waiting']) seedJobPage(app, url(name), pageText);
    seed(app, db => db.prepare("UPDATE jobs SET last_checked_at = ?, last_check_outcome = 'open'").run(previousCheck));
    await configure(app);
    const sse = await stream(t, app);
    try {
      const started = await start(app, { workers: 1 });
      t.equal(started.statusCode, 202, started.body);
      if (started.statusCode !== 202) return;
      const { id: runId, sessionsCount } = started.json().run;
      await checkStarted.promise;
      if (shutdown) {
        const closed = app.close();
        sse.close();
        check.release();
        await closed;
      } else {
        t.equal((await post(app, '/api/runs/stop', { runId, sessionsCount: sessionsCount + 1 })).statusCode, 409);
        t.equal((await post(app, '/api/runs/stop', { runId, sessionsCount })).statusCode, 202);
        t.match(await nextRun(sse, frame => frame.active === true && (frame.run as { status: string }).status === 'stopping'), { run: { id: runId } });
        check.release();
        t.match(await nextRun(sse, frame => frame.active === false && !!frame.run), { run: { status: 'stopped', stopReason: 'user_stopped',
          processed: 0, refresh: { counters: { jevCalls: 1, updated: 0, enqueued: 0 } } } });
      }
      const reopened = shutdown ? { ...createApp(app.dataDir, {
        jev: async () => { throw new Error('Unexpected JEV call after shutdown'); },
        fetchPage: async () => { throw new Error('Unexpected Job Page fetch after shutdown'); },
      }), dataDir: app.dataDir } : app;
      try {
        t.same(fetched, [url('a-first')], 'the second Job was not fetched');
        for (const name of ['a-first', 'b-waiting']) t.match(await detail(reopened, name), { job: { description: pageText, closed: false },
          debug: { lastCheck: { at: previousCheck, outcome: 'open' } } }, name);
        t.match((await inject(reopened.handler, '/api/runs')).json().runs[0], { id: runId, status: 'stopped' });
      } finally { if (shutdown) await reopened.close(); }
    } finally { check.release(); }
  });
}

t.test('a Refresh Run stored with the old Closed fetch cap still loads', async t => {
  const app = appFor(t);
  seed(app, db => {
    const { lastInsertRowid: run } = db.prepare(`INSERT INTO runs (kind, scope, status, started_at, ended_at, jobs_count, prompts_count,
      answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens, sessions_count, workers, stop_reason, elapsed_ms)
      VALUES ('refresh', 'visible', 'completed', ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 4, 'completed', 0)`).run(now, now);
    const { lastInsertRowid: session } = db.prepare("INSERT INTO run_sessions (run_id, session_number, selection, started_at, workers) VALUES (?, 1, 'visible', ?, 4)").run(run, now);
    db.prepare("INSERT INTO run_events (run_id, session_id, at, level, kind, message, meta_json) VALUES (?, ?, ?, 'info', 'start', 'Started Refresh Run', ?)")
      .run(run, session, now, JSON.stringify({ skipCheckedWithinDays: 7, maxClosedFetches: 3, skippedAtMaxClosed: 2 }));
    for (const [position, [name, status, outcome, reason]] of ([['gone', 'finished', 'closed', 'http-404'], ['down', 'error', 'inconclusive', null]] as const).entries()) {
      db.prepare('INSERT INTO run_jobs (run_id, url, position, status, finished_at, reason) VALUES (?, ?, ?, ?, ?, ?)').run(run, url(name), position, status, now, reason);
      db.prepare("INSERT INTO run_events (run_id, session_id, at, level, kind, url, message, meta_json) VALUES (?, ?, ?, 'info', 'prog', ?, 'Old', ?)")
        .run(run, session, now, url(name), JSON.stringify({ outcome, updated: false, enqueued: false, jevCalls: 0 }));
    }
  });
  const history = await inject(app.handler, '/api/runs');
  t.equal(history.statusCode, 200, history.body);
  t.match(history.json().runs[0], { kind: 'refresh', label: 'Refresh Run', status: 'completed',
    refresh: { closed: 1, inconclusive: 1, closedReasons: { 'http-404': 1 }, inconclusiveReasons: {} } }, 'a reason that was never stored only counts in the total');
});
