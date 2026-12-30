import { strictEqual } from 'node:assert';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp, type AppOptions } from '../../src/app.ts';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import { setPipeline, testApp } from './helpers.ts';

const url = 'https://example.com/jobs/test-engineer';
const unusable = 'Unusable directory of contacts and terms for the applicant portal web service. '.repeat(6).trim();
const clear = 'Design reliable test systems and maintain the tools the team uses to verify each release. '.repeat(5).trim();
const page = (text: string, status = 200): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: url, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});
type App = Pick<ReturnType<typeof testApp>, 'handler' | 'runner' | 'pipeline'>;

async function waitUntil(ready: () => boolean) {
  for (let turn = 0; turn < 10_000; turn++) {
    if (ready()) return;
    await setImmediate();
  }
  throw new Error('The expected state was not reached.');
}

async function setup(t: Parameters<typeof testApp>[0], dealBreaker = false) {
  let held: Promise<void> | undefined;
  let release = () => {};
  let waiting = 0;
  let response: FetchedJobPage | Promise<FetchedJobPage> = page(unusable);
  let fetches = 0;
  const checks: string[] = [];
  const options: AppOptions = {
    fetchPage: async () => { fetches++; return response; },
    jev: async (input: JevInput) => {
      const [id] = Object.keys(input.questions);
      if (id === '10') {
        checks.push(input.state.includes('feed') ? 'intake' : 'page');
        if (held && input.state.includes('feed')) { waiting++; await held; }
      }
      return { model: 'test', answers: { [id!]: id === '30'
        ? { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }
        : { type: 'noul', noul: input.state.includes('Unusable') ? 0.1 : 0.9 } } };
    },
  };
  const app = testApp(t, options);
  const noul = { kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker, criteria: [] };
  for (const [id, context, question] of [
    [1, '<Job>', { ...noul, id: 10 }], [2, '<Job>', { ...noul, id: 20 }],
    [3, '<Outlet>', { ...noul, id: 30, kind: 'score', criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
  ] as const) {
    const saved = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${id}`,
      payload: { id, title: `Prompt ${id}`, context, questions: [question], summary: '', enabled: false, archived: false } });
    strictEqual(saved.statusCode, 200, saved.body);
  }
  const enable = () => setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  return {
    app, options, checks, enable,
    fetches: () => fetches,
    respond(next: FetchedJobPage | Promise<FetchedJobPage>) { response = next; },
    hold() {
      waiting = 0;
      held = new Promise<void>(resolve => { release = () => { held = undefined; resolve(); }; });
    },
    release() { release(); },
    waiting: () => waitUntil(() => waiting > 0),
    submit: (description: string) => post(app, '/api/intake', { source: 'synthetic', jobs: [{ url, description }] }, 200),
  };
}

async function post(app: App, path: string, payload: object, status = 202) {
  const result = await inject(app.handler, { method: 'POST', url: path, payload });
  strictEqual(result.statusCode, status, result.body);
  return result.json();
}

async function read(app: App) {
  const { job, debug } = (await inject(app.handler, `/api/jobs/${encodeJobId(url)}?view=archived`)).json();
  return { job, debug };
}

const settle = {
  'a Pipeline Run': async (app: App) => { await post(app, '/api/runs/start', { selections: ['not-run'] }); await app.runner.idle(); },
  'the Inconclusive scope': async (app: App) => {
    await post(app, '/api/runs/refresh/start', { scope: 'inconclusive', skipCheckedWithinDays: 0 });
    await app.runner.idle();
    await app.pipeline.idle();
  },
};

const unchecked = { job: { state: 'Unchecked', description: null, closed: false },
  debug: { page: { result: null }, intake: { result: null }, jobPage: { status: 200 }, lastCheck: { final: false } } };

for (const [name, settleWith] of Object.entries(settle)) {
  t.test(`stopping a Pipeline Run while the Intake check waits leaves the Job Unchecked, and ${name} settles it`, async t => {
    const job = await setup(t);
    await job.submit('Clear feed text');
    await job.app.pipeline.idle();
    await job.enable();
    for (const from of ['a live fetch', 'the cached page']) {
      job.hold();
      const { run } = await post(job.app, '/api/runs/start', { selections: ['not-run'] });
      await job.waiting();
      t.match(await read(job.app), unchecked, `while the check waits after ${from}`);
      await post(job.app, '/api/runs/stop', { runId: run.id, sessionsCount: run.sessionsCount });
      job.release();
      await job.app.runner.idle();
      await job.app.pipeline.idle();
      t.match(await read(job.app), unchecked, `after ${from}`);
    }
    await settleWith(job.app);
    t.match(await read(job.app), { job: { state: null, description: 'Clear feed text' }, debug: { page: { result: 'failed' }, intake: { result: 'passed' } } });
    t.equal(job.checks.filter(check => check === 'page').length, 1, 'the saved page answer is reused');
  });

  for (const how of ['closing', 'crashing'] as const) {
    t.test(`${how} the app while the Intake check waits leaves the Job Unchecked, and ${name} settles it`, async t => {
      const job = await setup(t);
      await job.enable();
      job.hold();
      await job.submit('Unusable feed text');
      await job.waiting();
      let dataDir = job.app.dataDir;
      if (how === 'crashing') {
        dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
        t.teardown(() => rmSync(dataDir, { recursive: true, force: true }));
        cpSync(job.app.dataDir, dataDir, { recursive: true });
        job.release();
      } else {
        const closed = job.app.close();
        job.release();
        await closed;
      }
      await job.app.pipeline.idle();
      job.checks.length = 0;
      const reopened = createApp(dataDir, job.options);
      try {
        t.match(await read(reopened), unchecked);
        await settleWith(reopened);
        t.match(await read(reopened), { job: { state: 'Invalid' }, debug: { page: { result: 'failed' }, intake: { result: 'failed' }, lastCheck: { final: true } } });
        t.same(job.checks, ['intake'], 'the saved page answer is reused');
      } finally { await reopened.close(); }
    });
  }
}

t.test('a page that a Refresh Run accepts while the Intake check waits is not overwritten by the earlier rejection', async t => {
  const job = await setup(t);
  await job.enable();
  job.hold();
  await job.submit('Unusable feed text');
  await job.waiting();
  await setPipeline(job.app, { descriptionCheck: 1, scoring: [2] });
  job.respond(page(clear));
  await post(job.app, '/api/runs/refresh/start', { scope: 'inconclusive', skipCheckedWithinDays: 0 });
  await job.app.runner.idle();
  job.release();
  await job.app.pipeline.idle();
  t.match(await read(job.app), { job: { state: null, description: clear }, debug: { page: { result: 'passed' } } });
});

t.test('a Refresh Run that joins an Intake fetch does not stop the Job on a deal-breaker the Pipeline ignores', async t => {
  const job = await setup(t, true);
  await job.enable();
  let answer = (_page: FetchedJobPage) => {};
  job.respond(new Promise(resolve => { answer = resolve; }));
  job.hold();
  await job.submit('Clear feed text');
  await waitUntil(() => job.fetches() === 1);
  await post(job.app, '/api/runs/refresh/start', { scope: 'inconclusive', skipCheckedWithinDays: 0 });
  for (let turn = 0; turn < 100; turn++) await setImmediate();
  answer(page(unusable));
  await job.waiting();
  await job.app.runner.idle();
  t.equal(job.fetches(), 1, 'the Refresh Run joined the Intake fetch');
  t.match(await read(job.app), unchecked);
  const estimate = (await inject(job.app.handler, '/api/runs/refresh/estimate?scope=inconclusive&skipCheckedWithinDays=0')).json();
  t.equal(estimate.matchingJobs, 1, 'a Refresh Run still selects the Job');
  job.release();
  await job.app.pipeline.idle();
  t.match(await read(job.app), { job: { state: null, description: 'Clear feed text' } });
});
