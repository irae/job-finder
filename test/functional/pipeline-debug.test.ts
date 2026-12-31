import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { setJobFlags, setPipeline, testApp } from './helpers.ts';

const scoringStub: PromptDraft = {
  id: 90, title: 'Scoring stub', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 901, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const finalStub: PromptDraft = {
  id: 91, title: 'Final stub', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 911, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
};

const check: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Is this a usable job posting?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const answer = (noul: number) => ({ model: 'jev-test', answers: { 10: { type: 'noul', noul } } });
const url = (name: string) => `https://example.com/${name}`;
const pageText = 'Write reliable software and work with teammates to improve it. '.repeat(5).trim();
const page = (status = 200, text = pageText) => ({
  kind: 'page' as const, via: 'http', status, finalUrl: url('posting'), contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});

function setup(t: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1] = {}) {
  const app = testApp(t, {
    jev: async input => ({ model: 'jev-test', answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id,
      question.type === 'noul' ? { type: 'noul', noul: input.state.startsWith('Strong') || input.state === pageText ? 0.9 : 0.1 }
        : question.type === 'score' ? { type: 'score', score: 1, legend: { 0: question.criteria[0], 1: question.criteria[1] }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }
          : { type: 'choice', choice: Object.keys(question.criteria)[0]!, probabilities: { [Object.keys(question.criteria)[0]!]: 1 }, confidence: 1 },
    ])) }),
    fetchPage: async () => page(),
    ...options,
  });
  const put = async (path: string, payload: object) => {
    const response = await inject(app.handler, { method: 'PUT', url: path, payload });
    strictEqual(response.statusCode, 200, response.body);
    return response.json();
  };
  const enablePipeline = async (descriptionCheck: number | null, finalScore = 91) => {
    await put('/api/prompts/90', scoringStub);
    if (finalScore === 91) await put('/api/prompts/91', finalStub);
    return setPipeline(app, { descriptionCheck, scoring: [90], finalScore });
  };
  const intake = async (jobs: object[]) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } });
    strictEqual(response.statusCode, 200, response.body);
    await app.pipeline.idle();
  };
  const debug = async (name: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}`)).json().debug;
  const counts = async () => (await inject(app.handler, '/api/pipeline')).json().descriptionCounts;
  return { app, put, enablePipeline, intake, debug, counts };
}

t.test('Debug shows a Description passed from Intake with its Judgment and no Job Page', async t => {
  const { put, enablePipeline, intake, debug } = setup(t, { fetchPage: async () => page(403) });
  await put('/api/prompts/1', check);
  await enablePipeline(1);
  await intake([{ url: url('intake'), description: 'Strong role' }]);
  t.match(await debug('intake'), {
    description: 'intake',
    intake: { result: 'passed', judgment: { prompt: { id: 1 }, state: 'Answered', answer: { answers: { 10: { noul: 0.9 } } } } },
    page: { result: null, judgment: null },
    jobPage: null,
    finalScore: { prompt: { id: 91 }, state: 'Answered', finalScore: true },
  });
});

t.test('Debug shows a Description passed from the Job Page without an Intake check', async t => {
  const { put, enablePipeline, intake, debug } = setup(t);
  await put('/api/prompts/1', check);
  await enablePipeline(1);
  await intake([{ url: url('page'), description: 'Weak' }]);
  const result = await debug('page');
  t.match(result, {
    description: 'page',
    intake: { result: null, judgment: null },
    page: { result: 'passed', judgment: { state: 'Answered', answer: { answers: { 10: { noul: 0.9 } } } } },
    jobPage: { status: 200, fetchedAt: String },
  });
  t.ok(!Number.isNaN(Date.parse(result.jobPage.fetchedAt)));
});

t.test('Debug records the Closed check without a cached Job Page', async t => {
  const { put, enablePipeline, intake, debug } = setup(t, { fetchPage: async () => page(404) });
  await put('/api/prompts/1', check);
  await enablePipeline(1);
  await intake([{ url: url('invalid'), description: 'Weak' }]);
  t.match(await debug('invalid'), {
    description: null,
    intake: { result: null, judgment: null },
    page: { result: null, judgment: null },
    jobPage: null,
    lastCheck: { outcome: 'closed:http-404', inconclusiveCount: 0, streakStartedAt: String, final: false },
  });
});

t.test('Debug shows the Final Score Prompt Judgment', async t => {
  const final: PromptDraft = {
    id: 2, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
    questions: [{ id: 20, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
      criteria: [{ id: 1, name: 'Poor', description: '' }, { id: 2, name: 'Great', description: '' }] }],
  };
  const { put, enablePipeline, intake, debug } = setup(t);
  await put('/api/prompts/1', check);
  await put('/api/prompts/2', final);
  await enablePipeline(1, 2);
  await intake([{ url: url('scored'), description: 'Strong role' }]);
  t.match(await debug('scored'), { finalScore: { prompt: { id: 2 }, state: 'Answered', finalScore: true } });
});

t.test('descriptionCounts follow the flow and include Archived and Applied Jobs', async t => {
  const { app, put, enablePipeline, intake, counts } = setup(t, {
    fetchPage: async target => target === url('invalid') ? page(200, 'A directory of contacts and terms for the applicant portal. '.repeat(8)) : target === url('applied') ? page(403) : page(),
  });
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 0, invalid: 0, unchecked: 0 });
  await put('/api/prompts/1', check);
  await intake([{ url: url('waiting'), description: 'Strong role' }]);
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 0, invalid: 0, unchecked: 1 });
  const selected = await enablePipeline(1);
  t.ok('descriptionCounts' in selected, 'PUT returns the counts too');
  await app.pipeline.idle();
  await intake([
    { url: url('applied'), description: 'Strong applied' },
    { url: url('page'), description: 'Weak' },
    { url: url('invalid') },
  ]);
  await setJobFlags(app, url('waiting'), { archived: true });
  await setJobFlags(app, url('applied'), { applied: 'user-confirmed' });
  t.same(await counts(), { passedFromIntake: 1, passedFromJobPage: 1, invalid: 1, unchecked: 1 }, 'enabling Pipeline does not catch up the earlier Job');
});

t.test('Closed Jobs count only if they have a Description', async t => {
  let closing = false;
  const { put, enablePipeline, intake, counts } = setup(t, { fetchPage: async target =>
    closing ? page(404) : target === url('invalid') ? page(200, 'A directory of contacts and terms for the applicant portal. '.repeat(8)) : page(),
  });
  await put('/api/prompts/1', check);
  await enablePipeline(1);
  await intake([{ url: url('invalid') }, { url: url('passed') }]);
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 1, invalid: 1, unchecked: 0 });
  closing = true;
  await intake([{ url: url('unchecked') }, { url: url('invalid'), description: 'New feed' }, { url: url('passed'), description: 'New feed' }]);
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 1, invalid: 0, unchecked: 0 });
});

t.test('Debug and descriptionCounts after the migration keep results without migration flags', async t => {
  const { app } = setup(t);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: url('kept'), description: 'Old intake' }, { url: url('broken') }, { url: url('never') },
  ] } });
  strictEqual(response.statusCode, 200, response.body);
  const insertPage = db.prepare(`INSERT OR REPLACE INTO job_pages VALUES (?, 'http', ?, ?, 'text/plain', 'job-pages/x', '2026-01-01T00:00:00.000Z', ?, 'selector', NULL)`);
  insertPage.run(url('kept'), 200, url('kept'), 'Kept page');
  insertPage.run(url('broken'), 500, url('broken'), '');
  await app.close();
  db.exec(`ALTER TABLE jobs DROP COLUMN intake_check;
    ALTER TABLE jobs DROP COLUMN page_check;
    ALTER TABLE jobs ADD COLUMN fetch_required INTEGER NOT NULL DEFAULT 1; ALTER TABLE jobs ADD COLUMN judgment_required INTEGER NOT NULL DEFAULT 1;
    DELETE FROM migrations WHERE name = '015_description_checks.ts'`);
  const migrated = createApp(app.dataDir, {
    jev: async () => { throw new Error('Unexpected JEV call'); },
    fetchPage: async () => { throw new Error('Unexpected fetch'); },
  });
  t.teardown(() => migrated.close());
  const debug = async (name: string) => (await inject(migrated.handler, `/api/jobs/${encodeJobId(url(name))}`)).json().debug;
  const kept = await debug('kept');
  t.match(kept, {
    description: 'page',
    intake: { result: 'failed', judgment: null },
    page: { result: 'passed', judgment: null },
    jobPage: { status: 200, fetchedAt: '2026-01-01T00:00:00.000Z' },
  });
  t.notOk('migrated' in kept.intake || 'migrated' in kept.page);
  t.match(await debug('never'), { description: null, intake: { result: null }, page: { result: null }, jobPage: null });
  t.same((await inject(migrated.handler, '/api/pipeline')).json().descriptionCounts,
    { passedFromIntake: 0, passedFromJobPage: 1, invalid: 1, unchecked: 1 });
});
