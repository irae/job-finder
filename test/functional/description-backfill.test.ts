import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { testApp } from './helpers.ts';

const prompt = (threshold = 0.5): PromptDraft => ({
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Is this a usable job posting?', yes: 'Yes', no: 'No', threshold, dealBreaker: false, criteria: [] }],
});
const answer = (noul: number) => ({ model: 'jev-test', answers: { 10: { type: 'noul', noul } } });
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
    const response = await inject(app.handler, { method: 'PUT', url: '/api/pipeline', payload: { descriptionCheckPromptId: id } });
    strictEqual(response.statusCode, 200, response.body);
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
  const { app, save, select, intake, backfill, detail } = setup(t, {
    jev: async input => { requests.push(input.state); return answer(input.state === text('raised') ? 0.9 : 0.6); },
    fetchPage: async target => { fetches.push(target); return page(target.slice(url('').length)); },
  });
  await save();
  await select(1);
  await intake([{ url: url('raised'), description: 'Intake text' }, { url: url('page-passed') }]);
  t.same(requests, ['Intake text', text('page-passed')]);
  t.same(fetches, [url('page-passed')]);

  const counts = async () => (await inject(app.handler, '/api/pipeline')).json().descriptionCounts;
  const before = { passedFromIntake: 1, passedFromJobPage: 1, invalid: 0, unchecked: 0 };
  t.same(await counts(), before);
  await save(prompt(0.7));
  t.same(await counts(), before, 'editing a Threshold alone does not change counts');
  const log = await backfill();
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 2, invalid: 0, unchecked: 0 });
  t.same(requests, ['Intake text', text('page-passed'), text('raised')]);
  t.same(fetches, [url('page-passed'), url('raised')]);
  t.match(log, 'Selected 1, fetched 1, checked 1, passed 1, Invalid 0, deferred 0, failed 0');
  t.match(await detail('raised'), { job: { state: null, description: text('raised') } });
});

t.test('selects empty and rejected Intake descriptions, skipping accepted, Stale and migrated ones', async t => {
  const requests: string[] = [];
  const { save, select, intake, backfill, detail, sql } = setup(t, {
    jev: async input => { requests.push(input.state); return answer(input.state.startsWith('Strong') ? 0.9 : 0.1); },
    fetchPage: async target => page(target.slice(url('').length), 404),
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
  sql(`UPDATE jobs SET intake_check = 'failed', intake_check_migrated = 1, page_check = 'passed', page_check_migrated = 1 WHERE url = ?`, url('migrated'));
  const calls = requests.length;

  const log = await backfill();
  t.match(log, 'Selected 2, fetched 0, checked 2, passed 0, Invalid 2, deferred 0, failed 0');
  t.equal(requests.length, calls, 'unusable cached pages need no JEV call');
  t.match(await detail('accepted'), { job: { state: null, description: 'Strong accepted' } });
  t.match(await detail('stale'), { job: { state: 'Invalid' } });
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
  t.same(fetches, [url('paused')]);
  t.match(await detail('paused'), { job: { state: 'Unchecked', description: null } });
});
