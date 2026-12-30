import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { inboxAgreement, setPipeline, testApp } from './helpers.ts';
import { createApp } from '../../src/app.ts';

const finalStub: PromptDraft = {
  id: 91, title: 'Final stub', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 911, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
};

const check: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Is this a usable job posting?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const fit: PromptDraft = {
  id: 2, title: 'Fit', summary: '', context: 'Job:\n<Job>', archived: false, enabled: true,
  questions: [{ id: 20, kind: 'noul', instructions: 'Good fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const url = (name: string) => `https://example.com/${name}`;
const pageText = 'Write reliable software and work with teammates to improve it. '.repeat(5).trim();
const page = () => ({
  kind: 'page' as const, via: 'http', status: 200, finalUrl: url('posting'), contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${pageText}</main></body></html>`),
});
const passing = (text: string) => !/weak/i.test(text);

function setup(t: Parameters<typeof testApp>[0], options: { gate?: Promise<void> } = {}) {
  const checks: string[] = [];
  const fetches: string[] = [];
  const app = testApp(t, {
    jev: async (input: JevInput) => {
      if (!input.questions[10]) {
        const [questionId, question] = Object.entries(input.questions)[0]!;
        return { model: 'jev-test', answers: { [questionId]: question.type === 'noul'
          ? { type: 'noul', noul: 0.8 }
          : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 } } };
      }
      checks.push(input.state);
      if (checks.length === 1) await options.gate;
      return { model: 'jev-test', answers: { 10: { type: 'noul', noul: passing(input.state) ? 0.9 : 0.1 } } };
    },
    fetchPage: async jobUrl => { fetches.push(jobUrl); return page(); },
  });
  const put = async (path: string, payload: object) => {
    const response = await inject(app.handler, { method: 'PUT', url: path, payload });
    strictEqual(response.statusCode, 200, response.body);
  };
  const ready = async (scoring: number[] = [2]) => {
    await put('/api/prompts/1', check);
    await put('/api/prompts/2', fit);
    await put('/api/prompts/91', finalStub);
    await setPipeline(app, { descriptionCheck: 1, scoring, finalScore: 91 });
  };
  const intake = async (job: object) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [job] } });
    strictEqual(response.statusCode, 200, response.body);
    return response.json().results[0].status as string;
  };
  const detail = async (name: string, view = '') => {
    await inboxAgreement(app);
    return (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}${view}`)).json();
  };
  const reset = () => { checks.length = 0; fetches.length = 0; };
  return { app, checks, fetches, put, ready, intake, detail, reset };
}

t.test('a byte-identical trimmed Intake description enqueues nothing', async t => {
  const { app, checks, fetches, ready, intake, detail, reset } = setup(t);
  await ready();
  await intake({ url: url('same'), description: 'Strong posting' });
  await app.pipeline.idle();
  reset();
  t.equal(await intake({ url: url('same'), description: '  Strong posting\n', title: 'New title' }), 'updated');
  await app.pipeline.idle();
  t.same(checks, []);
  t.same(fetches, []);
  t.match(await detail('same'), { job: { state: null, description: 'Strong posting' } });
});

t.test('a changed passing description becomes the Description and reruns In use scoring', async t => {
  const { app, checks, fetches, put, ready, intake, detail, reset } = setup(t);
  await ready();
  await put('/api/prompts/2', fit);
  await intake({ url: url('switch') });
  await app.pipeline.idle();
  t.match(await detail('switch'), { job: { description: pageText } });
  const counts = async () => (await inject(app.handler, '/api/pipeline')).json().descriptionCounts;
  t.same(await counts(), { passedFromIntake: 0, passedFromJobPage: 1, invalid: 0, unchecked: 0 });
  const ordinaryStates = async () => (await detail('switch', '?view=inbox')).judgments
    .filter((judgment: { finalScore?: boolean }) => !judgment.finalScore)
    .map((judgment: { state: string }) => judgment.state);
  t.same(await ordinaryStates(), ['Answered']);
  reset();
  await intake({ url: url('switch'), description: 'Strong new posting' });
  await app.pipeline.idle();
  t.same(checks, ['Strong new posting']);
  t.same(fetches, []);
  t.match(await detail('switch'), { job: { state: null, description: 'Strong new posting' } });
  t.same(await counts(), { passedFromIntake: 1, passedFromJobPage: 0, invalid: 0, unchecked: 0 });
  t.same(await ordinaryStates(), ['Answered'], 'the current Pipeline scores the new description automatically');
});

for (const restart of [false, true]) {
  t.test(`pending Intake with a passed Job Page is not replayed ${restart ? 'on restart' : 'after None'}`, async t => {
    const { app, put, ready, intake, detail, checks, fetches, reset } = setup(t);
    await ready();
    await intake({ url: url('recover') });
    await app.pipeline.idle();
    await setPipeline(app, { descriptionCheck: null, scoring: [2], finalScore: 91 });
    await intake({ url: url('recover'), description: 'Strong new' });
    t.match(await detail('recover'), { job: { description: pageText } });
    reset();

    let resumed = app;
    if (restart) {
      await app.close();
      const first = createApp(app.dataDir, { pipelineQueue: { enqueue() {}, consume: async () => undefined, depth: () => 0 } });
      await setPipeline(first, { descriptionCheck: 1, scoring: [2], finalScore: 91 });
      await first.close();
      resumed = { ...createApp(app.dataDir, {
        jev: async input => { checks.push(input.state); return { model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.9 } } }; },
        fetchPage: async target => { fetches.push(target); return page(); },
      }), dataDir: app.dataDir };
      t.teardown(() => resumed.close());
    } else await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 91 });

    await resumed.pipeline.idle();
    t.same(checks, [], 'enabling or restarting does not catch up pending Intake');
    t.same(fetches, []);
    t.match((await inject(resumed.handler, `/api/jobs/${encodeJobId(url('recover'))}`)).json(), { job: { description: pageText } });
  });
}

t.test('a changed failing description keeps a passed Job Page without fetching', async t => {
  const { app, checks, fetches, ready, intake, detail, reset } = setup(t);
  await ready();
  await intake({ url: url('keep'), description: 'Weak first' });
  await app.pipeline.idle();
  t.match(await detail('keep'), { job: { description: pageText } });
  reset();
  await intake({ url: url('keep'), description: 'Weak second' });
  await app.pipeline.idle();
  t.same(checks, ['Weak second']);
  t.same(fetches, []);
  t.match(await detail('keep'), { job: { state: null, description: pageText } });
});

t.test('a changed failing description without a passed Job Page runs the fetch path', async t => {
  const { app, checks, fetches, ready, intake, detail, reset } = setup(t);
  await ready();
  await intake({ url: url('fetch'), description: 'Strong first' });
  await app.pipeline.idle();
  reset();
  await intake({ url: url('fetch'), description: 'Weak second' });
  await app.pipeline.idle();
  t.same(checks, ['Weak second', pageText]);
  t.same(fetches, [url('fetch')]);
  t.match(await detail('fetch'), { job: { state: null, description: pageText } });
});

t.test('a removed description keeps a passed Job Page, or otherwise runs the fetch path', async t => {
  const { app, checks, fetches, ready, intake, detail, reset } = setup(t);
  await ready();
  await intake({ url: url('kept'), description: 'Weak first' });
  await intake({ url: url('removed'), description: 'Strong first' });
  await app.pipeline.idle();
  reset();
  t.equal(await intake({ url: url('kept'), description: '   ' }), 'updated');
  await intake({ url: url('removed') });
  await app.pipeline.idle();
  t.same(checks, [pageText]);
  t.same(fetches, [url('removed')]);
  t.match(await detail('kept'), { job: { state: null, description: pageText } });
  t.match(await detail('removed'), { job: { state: null, description: pageText } });
});

t.test('a migrated Job follows the same resubmission rules', async t => {
  const { app, checks, fetches, put, intake, detail } = setup(t);
  await intake({ url: url('migrated'), description: 'Strong old' });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.prepare(`INSERT INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector', NULL)`)
      .run(url('migrated'), url('migrated'), pageText);
    db.prepare(`UPDATE jobs SET intake_check = 'failed', page_check = 'passed' WHERE url = ?`)
      .run(url('migrated'));
  } finally { db.close(); }
  await put('/api/prompts/1', check);
  await put('/api/prompts/2', fit);
  await put('/api/prompts/91', finalStub);
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 91 });
  await app.pipeline.idle();
  t.same(checks, []);
  t.equal(await intake({ url: url('migrated'), description: 'Strong old ' }), 'updated');
  await app.pipeline.idle();
  t.same(checks, []);
  await intake({ url: url('migrated'), description: 'Strong new' });
  await app.pipeline.idle();
  t.same(checks, ['Strong new']);
  t.same(fetches, []);
  t.match(await detail('migrated'), { job: { state: null, description: 'Strong new' } });
});

t.test('a check of the previous description cannot record its result over a changed one', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { app, checks, fetches, ready, intake, detail } = setup(t, { gate });
  await ready();
  await intake({ url: url('overlap'), description: 'Strong old' });
  while (checks.length === 0) await new Promise(resolve => setImmediate(resolve));
  await intake({ url: url('overlap'), description: 'Weak new' });
  release();
  await app.pipeline.idle();
  t.same(checks, ['Strong old', 'Weak new', pageText]);
  t.same(fetches, [url('overlap')]);
  t.match(await detail('overlap'), { job: { state: null, description: pageText } });
});
