import { strictEqual } from 'node:assert';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import { DEFAULT_PIPELINE_YAML } from '../../src/pipeline/definition.ts';
import { openSse, seedJobPage, setPipeline, testApp } from './helpers.ts';

const url = (name: string) => `https://example.test/jobs/${name}`;
const clear = 'Design reliable test systems and maintain the tools the team uses to verify each release. '.repeat(5).trim();
const unusable = 'Unusable directory of contacts and terms for the applicant portal web service. '.repeat(6).trim();
const page = (target: string, status = 200, text = clear): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: target, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});
const limited: FetchedJobPage = { kind: 'rate-limited', status: 429, retryAfter: '3600' };
const start = Date.parse('2026-12-01T00:00:00.000Z');
const time = (hours: number) => new Date(start + hours * 3_600_000).toISOString();

async function setup(t: Parameters<typeof testApp>[0], { yaml = DEFAULT_PIPELINE_YAML, dealBreaker = false, failIntakeCheck = false } = {}) {
  let now = time(0);
  let jevDown = false;
  let respond = (target: string): FetchedJobPage => page(target);
  const fetched: string[] = [];
  const checks: string[] = [];
  const scored: string[] = [];
  const app = testApp(t, {
    now: () => new Date(now),
    fetchPage: async target => { fetched.push(target); return respond(target); },
    jev: async (input: JevInput) => {
      if (jevDown) throw new Error('JEV is down');
      const [id] = Object.keys(input.questions);
      if (failIntakeCheck && id === '10' && input.state.includes('feed')) throw new Error('JEV is down');
      if (id === '10') checks.push(input.state);
      if (id === '20') scored.push(input.state);
      return { model: 'test', answers: { [id!]: id === '30'
        ? { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }
        : { type: 'noul', noul: input.state.includes('Unusable') ? 0.1 : 0.9 } } };
    },
  });
  const noul = { kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] };
  for (const [id, context, question] of [
    [1, '<Job>', { ...noul, id: 10, dealBreaker }], [2, '<Job>', { ...noul, id: 20 }],
    [3, '<Outlet>', { ...noul, id: 30, kind: 'score', criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
  ] as const) {
    const saved = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${id}`,
      payload: { id, title: `Prompt ${id}`, context, questions: [question], summary: '', enabled: false, archived: false } });
    strictEqual(saved.statusCode, 200, saved.body);
  }
  const enable = () => setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 }, yaml);
  const disable = () => setPipeline(app, { descriptionCheck: 1, scoring: [2] }, yaml);
  await enable();
  return {
    app, fetched, checks, scored, enable, disable,
    at(when: string, next = respond) { now = when; respond = next; },
    jevDown(down: boolean) { jevDown = down; },
    clear() { for (const list of [fetched, checks, scored]) list.length = 0; },
    async submit(jobs: Record<string, string | undefined>) {
      const intake = await inject(app.handler, { method: 'POST', url: '/api/intake',
        payload: { source: 'synthetic', jobs: Object.entries(jobs).map(([name, description]) => ({ url: url(name), title: name, description })) } });
      strictEqual(intake.statusCode, 200, intake.body);
      await app.pipeline.idle();
    },
    async estimate(scope: string, days = 0) {
      const { matchingJobs, skippedFinal } = (await inject(app.handler, `/api/runs/refresh/estimate?scope=${scope}&skipCheckedWithinDays=${days}`)).json();
      return { matchingJobs, skippedFinal };
    },
    async refresh(scope: string, skipCheckedWithinDays = 0) {
      const started = await inject(app.handler, { method: 'POST', url: '/api/runs/refresh/start', payload: { scope, skipCheckedWithinDays, workers: 1 } });
      strictEqual(started.statusCode, 202, started.body);
      await app.runner.idle();
      await app.pipeline.idle();
    },
    async latest() { return (await inject(app.handler, '/api/runs')).json().runs[0]; },
    log(name: string) {
      return this.sql(db => (db.prepare("SELECT message FROM run_events WHERE url = ? AND kind = 'prog' ORDER BY id DESC LIMIT 1").get(url(name)) as { message: string }).message);
    },
    async read(name: string) {
      const { job, debug } = (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}?view=archived`)).json();
      return { job, debug, check: debug.lastCheck };
    },
    sql<T>(work: (db: DatabaseSync) => T) {
      const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
      try { return work(db); } finally { db.close(); }
    },
  };
}

t.test('Inconclusive and All select by Job state, and only the visible and closed parts of All use the recency window', async t => {
  const runs = await setup(t);
  const described = ['open', 'open-recent', 'inconclusive', 'inconclusive-recent', 'challenge', 'check-error', 'deferral-expired', 'deferral-pending',
    'archived-inconclusive', 'stopped-inconclusive', 'closed', 'closed-recent', 'closed-inconclusive', 'closed-inconclusive-recent', 'closed-final', 'closed-final-inconclusive'];
  const bare = ['unchecked', 'unchecked-recent', 'unchecked-textless', 'unchecked-expired', 'unchecked-pending', 'unchecked-archived', 'unchecked-stopped',
    'invalid', 'invalid-inconclusive', 'closed-bare'];
  await runs.disable();
  await runs.submit(Object.fromEntries([...described, ...bare].map(name => [name, undefined])));
  for (const name of described) seedJobPage(runs.app, url(name), clear);
  const now = time(24 * 60);
  runs.sql(db => {
    const set = (assignment: string, ...names: string[]) => {
      for (const name of names) strictEqual(db.prepare(`UPDATE jobs SET ${assignment} WHERE url = ?`).run(url(name)).changes, 1, name);
    };
    set("last_check_outcome = 'inconclusive:http-5xx'", ...[...described, ...bare].filter(name => name.includes('inconclusive')));
    set("last_check_outcome = 'inconclusive:bot-wall'", 'challenge');
    set("last_check_outcome = 'inconclusive:description-check-error'", 'check-error');
    set(`last_conclusive_check_at = '${time(24 * 59)}'`, ...[...described, ...bare].filter(name => name.includes('recent')));
    set('archived = 1', 'archived-inconclusive', 'unchecked-archived', 'closed');
    set('closed = 1', ...[...described, ...bare].filter(name => name.startsWith('closed')));
    set('closed_final = 1', 'closed-final', 'closed-final-inconclusive');
    set("page_check = 'failed'", 'invalid', 'invalid-inconclusive');
    for (const name of ['stopped-inconclusive', 'unchecked-stopped']) {
      db.prepare(`INSERT INTO pipeline_attempts (url, intake_revision, started_at, finished_at, required_steps, outcomes, stopped)
        VALUES (?, 1, ?, ?, '[]', '{}', 1)`).run(url(name), now, now);
    }
    db.prepare("INSERT INTO job_pages VALUES (?, 'http', 200, ?, 'text/html', 'job-pages/x', '2026-11-01', NULL, NULL, NULL)").run(url('unchecked-textless'), url('unchecked-textless'));
    const defer = db.prepare('INSERT INTO job_page_deferrals (url, status, refresh_after, deferred_at) VALUES (?, 429, ?, ?)');
    for (const name of ['deferral-expired', 'unchecked-expired']) defer.run(url(name), now, time(0));
    for (const name of ['deferral-pending', 'unchecked-pending']) defer.run(url(name), new Date(Date.parse(now) + 1).toISOString(), time(0));
  });
  runs.at(now, () => { throw new Error('Offline'); });
  const inconclusive = ['inconclusive', 'inconclusive-recent', 'challenge', 'check-error', 'deferral-expired', 'closed-inconclusive', 'closed-inconclusive-recent',
    'unchecked', 'unchecked-recent', 'unchecked-textless', 'unchecked-expired'];
  t.same(await runs.estimate('inconclusive'), { matchingJobs: 11, skippedFinal: 1 });
  t.same(await runs.estimate('inconclusive', 7), { matchingJobs: 11, skippedFinal: 1 }, 'the window is ignored');
  t.same(await runs.estimate('all'), { matchingJobs: 17, skippedFinal: 2 });
  t.same(await runs.estimate('all', 7), { matchingJobs: 15, skippedFinal: 2 }, 'only open-recent and closed-recent are inside the window');
  t.same(await runs.estimate('visible'), { matchingJobs: 8, skippedFinal: 0 }, 'Visible is unchanged');
  t.same(await runs.estimate('closed'), { matchingJobs: 5, skippedFinal: 2 }, 'Closed is unchanged');
  const selected = () => runs.sql(db => (db.prepare('SELECT url FROM run_jobs WHERE run_id = (SELECT max(id) FROM runs) ORDER BY url').all() as { url: string }[]).map(row => row.url));
  await runs.refresh('inconclusive', 7);
  t.same(selected(), inconclusive.map(url).toSorted());
});

for (const scope of ['inconclusive', 'all']) {
  t.test(`${scope} clears an Unchecked Job whose 429 deferral expired`, async t => {
    const runs = await setup(t);
    runs.at(time(0), () => limited);
    await runs.submit({ waiting: undefined });
    t.match(await runs.read('waiting'), { job: { state: 'Unchecked' }, check: { outcome: 'deferred:http-429' } });
    runs.at(time(0.5));
    t.equal((await runs.estimate(scope)).matchingJobs, 0, 'the deferral is still pending');
    runs.at(time(1), page);
    runs.clear();
    await runs.refresh(scope, 7);
    t.match(await runs.read('waiting'), { job: { state: null, description: clear, finalScore: 100 }, check: { outcome: 'open' } });
    t.same([runs.fetched.length, runs.checks.length, runs.scored.length], [1, 1, 1], 'scoring neither fetches nor checks again');
    t.equal((await runs.estimate('inconclusive')).matchingJobs, 0);
  });
}

const unreadable = [['http-5xx', (target: string) => page(target, 503)], ['unextractable', (target: string) => page(target, 200, '')],
  ['bot-wall', (): FetchedJobPage => ({ kind: 'page', via: 'http', status: 403, finalUrl: url('x'), contentType: 'text/html',
    body: Buffer.from('<html><head><title>Just a moment...</title></head><body></body></html>') })]] as const;

for (const enabled of [true, false]) {
  t.test(`with the Pipeline ${enabled ? 'enabled' : 'disabled'}, an unreadable page falls back to a passing Intake description`, async t => {
    for (const [reason, response] of unreadable) {
      const runs = await setup(t);
      await runs.disable();
      await runs.submit({ job: 'Clear feed text' });
      if (enabled) await runs.enable();
      runs.at(time(1), response);
      await runs.refresh('inconclusive');
      t.match(await runs.read('job'), { job: { state: null, description: 'Clear feed text', closed: false, finalScore: enabled ? 100 : null },
        check: { outcome: `inconclusive:${reason}`, final: false }, debug: { description: 'intake' } }, reason);
      t.same([runs.fetched.length, runs.checks.length, runs.scored.length], [1, 1, Number(enabled)], 'one fetch and one Description Check');
      t.equal(runs.log('job'), `job: inconclusive · ${reason} · Description from Intake · ${enabled ? 'enqueued' : 'not enqueued (Pipeline disabled)'}`);
    }
  });

  t.test(`with the Pipeline ${enabled ? 'enabled' : 'disabled'}, a missing or failing Intake description ends at Invalid by the give-up rule`, async t => {
    for (const description of [undefined, 'Unusable feed text']) {
      const runs = await setup(t);
      await runs.disable();
      await runs.submit({ job: description });
      if (enabled) await runs.enable();
      runs.at(time(1), target => page(target, 503));
      await runs.refresh('inconclusive');
      t.match(await runs.read('job'), { job: { state: 'Unchecked' }, check: { inconclusiveCount: 1, final: false } });
      t.equal(runs.log('job'), 'job: inconclusive · http-5xx');
      runs.at(time(49));
      await runs.refresh('all', 7);
      t.match(await runs.read('job'), { job: { state: 'Unchecked' }, check: { inconclusiveCount: 2, final: false } }, 'exactly 48 hours is not enough');
      runs.at(time(49.01));
      await runs.refresh('inconclusive');
      t.match(await runs.read('job'), { job: { state: 'Invalid', closed: false }, check: { inconclusiveCount: 3, final: true } });
      t.equal(runs.log('job'), 'job: inconclusive · http-5xx · became Invalid');
      t.same([runs.fetched.length, runs.checks.length, runs.scored.length], [3, description ? 1 : 0, 0]);
      for (const scope of ['inconclusive', 'all']) t.same(await runs.estimate(scope), { matchingJobs: 0, skippedFinal: 0 });
    }
  });

  t.test(`with the Pipeline ${enabled ? 'enabled' : 'disabled'}, a rejected page falls back to Intake and is Invalid at once without it`, async t => {
    const runs = await setup(t);
    await runs.disable();
    await runs.submit({ passing: 'Clear feed text', failing: 'Unusable feed text', missing: undefined });
    if (enabled) await runs.enable();
    runs.at(time(1), target => page(target, 200, unusable));
    await runs.refresh('all');
    t.match(await runs.read('passing'), { job: { state: null, description: 'Clear feed text', finalScore: enabled ? 100 : null } });
    for (const name of ['failing', 'missing']) {
      t.match(await runs.read(name), { job: { state: 'Invalid' }, check: { outcome: 'open', final: true } });
      t.equal(runs.log(name), `${name}: open · became Invalid`);
    }
    t.equal(runs.fetched.length, 3);
    t.equal(runs.checks.length, 5, 'three pages and two Intake descriptions, none repeated');
  });
}

t.test('an Intake check that cannot run leaves an unreadable Job Unchecked, even past the give-up time', async t => {
  const runs = await setup(t);
  await runs.disable();
  await runs.submit({ job: 'Unusable feed text' });
  runs.jevDown(true);
  runs.at(time(1), target => page(target, 503));
  await runs.refresh('inconclusive');
  runs.at(time(100));
  await runs.refresh('inconclusive');
  t.match(await runs.read('job'), { job: { state: 'Unchecked' }, check: { outcome: 'inconclusive:http-5xx', inconclusiveCount: 2, final: false } });
  t.match(runs.log('job'), /^job: inconclusive · http-5xx · Description Check failed: /);
  runs.jevDown(false);
  await runs.refresh('inconclusive');
  t.match(await runs.read('job'), { job: { state: 'Invalid' } });
});

for (const refresh of [true, false]) {
  t.test(`a rejected page whose Intake description cannot be checked stays Unchecked and due, through ${refresh ? 'a Refresh Run' : 'Intake'}`, async t => {
    const runs = await setup(t, { failIntakeCheck: true });
    if (refresh) await runs.disable();
    runs.at(time(1), target => page(target, 200, unusable));
    await runs.submit({ job: 'Clear feed text' });
    if (refresh) {
      await runs.refresh('inconclusive');
      t.match((await runs.read('job')).check, { outcome: 'inconclusive:description-check-error' });
    }
    t.match(await runs.read('job'), { job: { state: 'Unchecked' }, check: { final: false } });
    t.equal((await runs.estimate('inconclusive')).matchingJobs, 1);
  });
}

const stopping = (source: string) => DEFAULT_PIPELINE_YAML.replace(`source: ${source}\n    input: prompt`, `source: ${source}\n    input: prompt\n    stop-if-deal-breakers: true`);
for (const [name, source, description, response] of [
  ['a rejected page', 'job-page', 'Clear feed text', (target: string) => page(target, 200, unusable)],
  ['a rejected Intake description after a rejected page', 'intake', 'Unusable feed text', (target: string) => page(target, 200, unusable)],
  ['a rejected Intake description after an unreadable page', 'intake', 'Unusable feed text', (target: string) => page(target, 503)],
] as const) {
  t.test(`${name} that stops the Pipeline ends the Job the same way through Intake and a Refresh Run`, async t => {
    const ends = [];
    for (const refresh of [false, true]) {
      const runs = await setup(t, { yaml: stopping(source), dealBreaker: true });
      runs.at(time(1), response);
      if (refresh) await runs.disable();
      await runs.submit({ job: description });
      if (refresh) {
        await runs.enable();
        await runs.refresh('inconclusive');
        t.match(runs.log('job'), / · Stopped$/);
      }
      const { job, debug } = await runs.read('job');
      ends.push({ state: job.state, closed: job.closed, intake: debug.intake.result, page: debug.page.result, steps: debug.pipelineAttempt.outcomes, stopped: debug.pipelineAttempt.stopped,
        fetched: runs.fetched.length, checks: runs.checks });
      t.equal((await runs.estimate('all')).matchingJobs, 0, 'a Stopped Job is in no scope');
    }
    t.equal(ends[0]!.stopped, true);
    t.same(ends[1], ends[0]);
  });
}

t.test('without a Description Check Prompt, Unchecked Jobs stay due unless there is no text left to check', async t => {
  const runs = await setup(t);
  await setPipeline(runs.app, { scoring: [2] });
  await runs.submit({ described: 'Clear feed text', bare: undefined });
  runs.at(time(1), target => page(target, 503));
  await runs.refresh('all');
  runs.at(time(100));
  await runs.refresh('all');
  t.match(await runs.read('described'), { job: { state: 'Unchecked' }, check: { inconclusiveCount: 2, final: false } });
  t.match(await runs.read('bare'), { job: { state: 'Invalid' }, check: { final: true } });
});

t.test('counts Closed and Inconclusive checks by reason in the live and stored summaries', async t => {
  const runs = await setup(t);
  await runs.submit({ 'gone-1': undefined, 'gone-2': undefined, removed: undefined, 'down-1': undefined, 'down-2': undefined, blank: undefined, open: undefined, late: undefined, unreachable: undefined });
  runs.at(time(0), target => page(target, 503));
  await runs.refresh('visible');
  runs.sql(db => db.prepare('UPDATE jobs SET inconclusive_since = NULL WHERE url <> ?').run(url('unreachable')));
  runs.at(time(49), target => {
    if (target.includes('gone')) return page(target, 404);
    if (target.includes('removed')) return page(target, 410);
    if (target.includes('down') || target.includes('unreachable')) return page(target, 503);
    if (target.includes('blank')) return page(target, 200, '');
    return target.includes('late') ? limited : page(target);
  });
  runs.app.server.listen(0, '127.0.0.1');
  await once(runs.app.server, 'listening');
  const sse = openSse(`http://127.0.0.1:${(runs.app.server.address() as AddressInfo).port}/api/runs/stream`);
  t.teardown(() => sse.close());
  await sse.next();
  await sse.next();
  await runs.refresh('visible');
  let last;
  do last = await sse.next(); while (!(last.active === false && last.run));
  const counts = { closed: 4, inconclusive: 3, closedReasons: { 'http-404': 2, 'http-410': 1, unreachable: 1 }, inconclusiveReasons: { 'http-5xx': 2, unextractable: 1 } };
  t.match(last, { run: { refresh: { counters: { ...counts, open: 1, deferred: 1 } } } });
  t.same((await runs.latest()).refresh, counts);
  t.equal(runs.log('unreachable'), 'unreachable: closed · unreachable');
});
