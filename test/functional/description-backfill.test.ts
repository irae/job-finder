import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { JevError } from '../../src/judgment/jev.ts';
import { setPipeline, testApp } from './helpers.ts';

const scoringStub: PromptDraft = {
  id: 90, title: 'Scoring stub', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 901, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const finalStub: PromptDraft = {
  id: 91, title: 'Final stub', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 911, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
};

const prompt = (threshold = 0.5): PromptDraft => ({
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Is this a usable job posting?', yes: 'Yes', no: 'No', threshold, dealBreaker: false, criteria: [] }],
});
const answer = (noul: number) => ({ model: 'jev-test', answers: { 10: { type: 'noul', noul } } });
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const url = (name: string) => `https://example.com/${name}`;
const text = (name: string) => `The ${name} role builds reliable software with a friendly team. `.repeat(6).trim();
const page = (name: string, status = 200): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: url(name), contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text(name)}</main></body></html>`),
});

function setup(t: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1]) {
  const app = testApp(t, options);
  const save = async (draft = prompt()) => {
    const response = await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: draft });
    strictEqual(response.statusCode, 200, response.body);
  };
  const select = async (id: number | null) => {
    if (id !== null) {
      strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/90', payload: scoringStub })).statusCode, 200);
      strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/91', payload: finalStub })).statusCode, 200);
      await setPipeline(app, { descriptionCheck: id, scoring: [90], finalScore: 91 });
    } else {
      await setPipeline(app, { descriptionCheck: null, scoring: [], finalScore: null });
    }
  };
  const intake = async (jobs: object[]) => {
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } });
    await app.pipeline.idle();
  };
  const backfill = async () => (await inject(app.handler, '/api/job-pages/backfill')).body;
  const detail = async (name: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}`)).json();
  const sql = (statement: string, ...params: string[]) => {
    const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
    try { db.prepare(statement).run(...params); } finally { db.close(); }
  };
  return { app, save, select, intake, backfill, detail, sql };
}

t.test('a raised Threshold sends a rejected Intake description to the Job Page without asking JEV about the Intake again', async t => {
  const requests: string[] = [];
  const fetches: string[] = [];
  let backfilling = false;
  const { app, save, select, intake, backfill, detail } = setup(t, {
    jev: async input => { if (input.questions[10]) requests.push(input.state); return answer(input.state === text('raised') ? 0.9 : 0.6); },
    fetchPage: async target => { fetches.push(target); return page(target.slice(url('').length), target === url('raised') && !backfilling ? 403 : 200); },
  });
  await save();
  await select(1);
  await intake([{ url: url('raised'), description: 'Intake text' }, { url: url('page-passed') }]);
  t.same(requests, ['Intake text', text('page-passed')]);
  t.same(fetches, [url('raised'), url('page-passed')]);

  const counts = async () => (await inject(app.handler, '/api/pipeline')).json().descriptionCounts;
  const before = { passedFromIntake: 1, passedFromJobPage: 1, invalid: 0, unchecked: 0 };
  t.same(await counts(), before);
  await save(prompt(0.7));
  t.same(await counts(), before, 'editing a Threshold alone does not change counts');
  backfilling = true;
  const log = await backfill();
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 2, invalid: 0, unchecked: 0 });
  t.same(requests, ['Intake text', text('page-passed'), text('raised')]);
  t.same(fetches, [url('raised'), url('page-passed'), url('raised')]);
  t.match(log, 'Selected 1, fetched 1, checked 1, passed 1, Invalid 0, deferred 0, failed 0');
  t.match(await detail('raised'), { job: { state: null, description: text('raised') } });
});

t.test('selects empty and rejected Intake descriptions, skipping accepted, Stale and migrated ones', async t => {
  const requests: string[] = [];
  let backfilling = false;
  const { save, select, intake, backfill, detail, sql } = setup(t, {
    jev: async input => { if (input.questions[10]) requests.push(input.state); return answer(input.state.startsWith('Strong') ? 0.9 : 0.1); },
    fetchPage: async target => page(target.slice(url('').length), backfilling ? 404 : 403),
  });
  await save();
  await select(1);
  await intake([
    { url: url('empty') },
    { url: url('rejected'), description: 'Weak rejected' },
    { url: url('accepted'), description: 'Strong accepted' },
    { url: url('stale'), description: 'Weak stale' },
    { url: url('migrated'), description: 'Weak migrated' },
  ]);
  sql(`UPDATE judgments SET input_digest = 'older' WHERE url = ?`, url('stale'));
  sql(`UPDATE jobs SET intake_check = 'failed', page_check = 'passed' WHERE url = ?`, url('migrated'));
  const calls = requests.length;

  backfilling = true;
  const log = await backfill();
  t.match(log, 'Selected 2, fetched 2, checked 2, passed 0, Invalid 2, deferred 0, failed 0');
  t.equal(requests.length, calls, 'unusable pages need no JEV call');
  t.match(await detail('accepted'), { job: { state: null, description: 'Strong accepted' } });
  t.match(await detail('stale'), { job: { state: 'Unchecked' } });
});

t.test('a configured backfill checks an API-mappable Job from the HTTP cache without refetching', async t => {
  const target = 'https://boards.greenhouse.io/synthetic/jobs/123';
  let fetched = 0;
  const { app, save, select, intake, backfill } = setup(t, {
    jev: async () => answer(0.1),
    fetchPage: async () => { fetched++; return page('cached'); },
  });
  await save();
  await select(1);
  await intake([{ url: target }]);
  t.match(await backfill(), 'Selected 1, fetched 0, checked 1, passed 0, Invalid 1');
  t.equal(fetched, 1);
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(target)}`)).json(), { job: { state: 'Invalid' } });
});

t.test('a pending deferral is counted and skipped; a due one is fetched and checked', async t => {
  let limited = true;
  const fetches: string[] = [];
  const { save, select, intake, backfill, detail, sql } = setup(t, {
    jev: async () => answer(0.9),
    fetchPage: async target => {
      fetches.push(target);
      return limited ? { kind: 'rate-limited', status: 429, retryAfter: '3600' } : page('deferred');
    },
  });
  await save();
  await select(1);
  await intake([{ url: url('deferred') }]);
  t.match(await backfill(), 'Selected 1, fetched 0, checked 0, passed 0, Invalid 0, deferred 1, failed 0');
  t.equal(fetches.length, 1);

  limited = false;
  sql(`UPDATE job_page_deferrals SET refresh_after = '2000-01-01T00:00:00.000Z'`);
  t.match(await backfill(), 'Selected 1, fetched 1, checked 1, passed 1, Invalid 0, deferred 0, failed 0');
  t.match(await detail('deferred'), { job: { state: null, description: text('deferred') } });
});

t.test('an Intake that now passes is not replaced while a backfill fetch is in flight', async t => {
  const started = gate<void>();
  const fetched = gate<FetchedJobPage>();
  const requests: string[] = [];
  let backfilling = false;
  const { save, select, intake, backfill, detail } = setup(t, {
    jev: async input => { if (input.questions[10]) requests.push(input.state); return answer(0.6); },
    fetchPage: async () => { if (!backfilling) return page('unavailable', 403); started.resolve(); return fetched.promise; },
  });
  await save();
  await select(1);
  await intake([{ url: url('became-eligible'), description: 'Original Intake' }]);
  await save(prompt(0.7));
  backfilling = true;
  const running = backfill();
  await started.promise;
  try { await save(); } finally { fetched.resolve(page('became-eligible')); }
  await running;
  t.same(requests, ['Original Intake']);
  t.match(await detail('became-eligible'), { job: { description: 'Original Intake' }, debug: { jobPage: null } });
});

t.test('a backfill resolves an in-flight Page answer at the current Threshold', async t => {
  const started = gate<void>();
  const answered = gate<ReturnType<typeof answer>>();
  let backfilling = false;
  const { save, select, intake, backfill, detail } = setup(t, {
    jev: async input => {
      if (input.state === 'Original Intake') return answer(0.6);
      started.resolve();
      return answered.promise;
    },
    fetchPage: async () => page('threshold', backfilling ? 200 : 403),
  });
  await save();
  await select(1);
  await intake([{ url: url('threshold'), description: 'Original Intake' }]);
  await save(prompt(0.7));
  backfilling = true;
  const running = backfill();
  await started.promise;
  try { await save(prompt(0.9)); } finally { answered.resolve(answer(0.8)); }
  await running;
  t.match(await detail('threshold'), { job: { state: 'Invalid' }, debug: { page: { result: 'failed' } } });
});

t.test('an in-flight Page answer for the old Prompt cannot turn a now-Stale Intake into a failure', async t => {
  const started = gate<void>();
  const answered = gate<ReturnType<typeof answer>>();
  let backfilling = false;
  const { save, select, intake, backfill, detail } = setup(t, {
    jev: async input => {
      if (input.state === 'Original Intake') return answer(0.6);
      started.resolve();
      return answered.promise;
    },
    fetchPage: async () => page('edited-prompt', backfilling ? 200 : 403),
  });
  await save();
  await select(1);
  await intake([{ url: url('edited-prompt'), description: 'Original Intake' }]);
  await save(prompt(0.7));
  backfilling = true;
  const running = backfill();
  await started.promise;
  try { await save({ ...prompt(0.7), context: 'Revised: <Job>' }); } finally { answered.resolve(answer(0.9)); }
  await running;
  t.match(await detail('edited-prompt'), { job: { description: 'Original Intake' }, debug: { page: { result: null, judgment: null } } });
});

t.test('a backfill cannot overwrite a worker pass that used a new Intake and Job Page', async t => {
  const started = gate<void>();
  const fetched = gate<FetchedJobPage>();
  let fetches = 0;
  let backfilling = false;
  const { save, select, intake, backfill, detail } = setup(t, {
    jev: async input => answer(input.state === 'Original Intake' ? 0.6 : input.state === text('worker-page') ? 0.95 : 0.1),
    fetchPage: async () => {
      if (!backfilling) return page('unavailable', 403);
      if (++fetches === 1) { started.resolve(); return fetched.promise; }
      return page('worker-page');
    },
  });
  await save();
  await select(1);
  await intake([{ url: url('worker-wins'), description: 'Original Intake' }]);
  await save(prompt(0.7));
  backfilling = true;
  const running = backfill();
  await started.promise;
  try { await intake([{ url: url('worker-wins'), description: 'Changed Intake' }]); }
  finally { fetched.resolve(page('old-backfill-page')); }
  await running;
  t.equal(fetches, 2);
  t.match(await detail('worker-wins'), { job: { state: null, description: text('worker-page') }, debug: { page: { result: 'passed' } } });
});

t.test('selecting None stops a configured backfill during a JEV deferral', async t => {
  let fail = true;
  const started = gate<void>();
  const requests: string[] = [];
  let backfilling = false;
  const { save, select, intake, backfill, detail } = setup(t, {
    jev: async input => {
      if (!input.questions[10]) {
        const [id, question] = Object.entries(input.questions)[0]!;
        return { model: 'jev-test', answers: { [id]: question.type === 'noul'
          ? { type: 'noul', noul: 0.9 }
          : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 } } };
      }
      requests.push(input.state);
      if (input.state === 'Original Intake') return answer(0.6);
      if (fail) {
        started.resolve();
        throw new JevError('Rate limited', { httpStatus: 429, errorKind: 'http', retryAfterMs: 1_000 });
      }
      return answer(0.95);
    },
    fetchPage: async () => page('stop', backfilling ? 200 : 403),
  });
  await save();
  await select(1);
  await intake([{ url: url('stop'), description: 'Original Intake' }]);
  await save(prompt(0.7));
  backfilling = true;
  const running = backfill();
  await started.promise;
  await select(null);
  fail = false;
  t.match(await running, 'Interrupted');
  t.same(requests, ['Original Intake', text('stop')]);
  t.match(await detail('stop'), { job: { description: 'Original Intake' }, debug: { page: { result: null } } });
});

t.test('an answer arriving after None is not saved by the cancelled backfill', async t => {
  const started = gate<void>();
  const answered = gate<ReturnType<typeof answer>>();
  let backfilling = false;
  const { app, save, select, intake, backfill, detail } = setup(t, {
    jev: async input => {
      if (!input.questions[10]) {
        const [id, question] = Object.entries(input.questions)[0]!;
        return { model: 'jev-test', answers: { [id]: question.type === 'noul'
          ? { type: 'noul', noul: 0.9 }
          : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 } } };
      }
      if (input.state === 'Original Intake') return answer(0.6);
      started.resolve();
      return answered.promise;
    },
    fetchPage: async () => page('cancelled-answer', backfilling ? 200 : 403),
  });
  await save();
  await select(1);
  await intake([{ url: url('cancelled-answer'), description: 'Original Intake' }]);
  await save(prompt(0.7));
  backfilling = true;
  const running = backfill();
  await started.promise;
  try { await select(null); } finally { answered.resolve(answer(0.9)); }
  t.match(await running, 'Interrupted');
  await select(1);
  await app.pipeline.idle();
  t.match(await detail('cancelled-answer'), {
    job: { description: 'Original Intake' }, debug: { page: { result: null, judgment: null } },
  });
});

t.test('with None it only fetches Job Pages for Unchecked Jobs and writes no results', async t => {
  const fetches: string[] = [];
  const { save, select, intake, backfill, detail } = setup(t, {
    jev: async () => answer(0.9),
    fetchPage: async target => { fetches.push(target); return page('paused'); },
  });
  await save();
  await select(1);
  await intake([{ url: url('accepted'), description: 'Strong' }]);
  await select(null);
  await intake([{ url: url('paused') }]);

  t.match(await backfill(), 'Selected 1, fetched 1, checked 0, passed 0, Invalid 0, deferred 0, failed 0');
  t.same(fetches, [url('accepted'), url('paused')]);
  t.match(await detail('paused'), { job: { state: 'Unchecked', description: null } });
});
