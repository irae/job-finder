import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { CandidateStore } from '../../src/store/candidate.ts';
import { openDatabase } from '../../src/store/database.ts';
import { JudgmentStore } from '../../src/store/judgments.ts';
import { RunStore } from '../../src/store/runs.ts';
import { setCandidateDocument, setPipeline, testApp } from './helpers.ts';

const url = (name: string) => `https://example.com/${name}`;
const check: PromptDraft = { id: 1, title: 'Check', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const prompt = (id: number, questionId: number): PromptDraft => ({ id, title: `Prompt ${id}`, summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: questionId, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] });
const final: PromptDraft = { id: 5, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 60, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }] };
const yaml = `steps:
  intake-check:
    type: description-check
    source: intake
    input: prompt
  fetch-page:
    type: fetch-page
    requires:
      - step: intake-check
        result: false
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - step: fetch-page
        result: true
  branch-a:
    type: prompt
    input: prompt
    requires-one-of:
      - step: intake-check
        result: true
      - step: page-check
        result: true
  branch-b:
    type: prompt
    input: prompt
    requires-one-of:
      - step: intake-check
        result: true
      - step: page-check
        result: true
  fanout:
    type: prompt-array
    input: prompt-list
    requires-one-of:
      - branch-a
      - branch-b
  final-score:
    type: final-score
    input: prompt
    requires:
      - branch-a
      - branch-b
      - fanout
`;
const answerFor = (input: JevInput, noul = 0.9) => ({ model: 'jev-test', answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id,
  question.type === 'noul' ? { type: 'noul', noul } : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 },
])) });
const readFinalFacts = (dataDir: string) => {
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try { return db.prepare('SELECT judgment_id, outlet_digest, outlet_recipe FROM judgment_facts WHERE prompt_id = 5').get() as Record<string, unknown>; }
  finally { db.close(); }
};
const result = async (app: ReturnType<typeof testApp>, name: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}`)).json();

async function configure(app: ReturnType<typeof testApp>, extra: PromptDraft[] = []) {
  for (const draft of [check, prompt(2, 20), prompt(3, 30), prompt(4, 40), prompt(6, 50), final, ...extra]) {
    const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    strictEqual(response.statusCode, 200, response.body);
  }
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, yaml);
}

const intake = (app: ReturnType<typeof testApp>, name: string, description: string) => inject(app.handler, {
  method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: url(name), description }] },
});

t.test('Pipeline waits for every parallel member, keeps successful Judgments, and reports an error as Incomplete in Debug', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Set<number>();
  const app = testApp(t, { jev: async input => {
    const questionId = Number(Object.keys(input.questions)[0]);
    started.add(questionId);
    if (questionId === 50) await gate;
    if (questionId === 40) throw new Error('one member failed');
    return answerFor(input);
  } });
  await configure(app);
  const allBranchesYaml = yaml.replace('requires-one-of:\n      - branch-a\n      - branch-b', 'requires:\n      - branch-a\n      - branch-b');
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, allBranchesYaml);
  try {
    const response = await intake(app, 'array', 'A clear job posting');
    t.equal(response.statusCode, 200, 'Intake responds without waiting for worker completion');
    while (!started.has(50)) await new Promise(resolve => setTimeout(resolve, 0));
    t.notOk(started.has(60), 'Final Score cannot start while an array member is still in flight');
  } finally { release(); }
  await app.pipeline.idle();
  t.same([...started].sort((a, b) => a - b), [10, 20, 30, 40, 50], 'both scoring branches and both array members ran');
  const detail = await result(app, 'array');
  t.equal(detail.job.incomplete, true);
  t.match(detail.debug.pipelineAttempt, {
    finishedAt: String,
    outcomes: {
      'branch-a': { status: 'finished' },
      'branch-b': { status: 'finished' },
      fanout: { status: 'error', members: [
        { promptId: 4, status: 'error', reason: 'Could not complete the JEV request.' },
        { promptId: 6, status: 'finished' },
      ] },
      'final-score': { status: 'skipped' },
    },
  });
});

t.test('a flagged Prompt step stops on its own Deal breaker answer and remains hidden from every triage view', async t => {
  const dealBreaker = { ...prompt(2, 20), questions: [{ ...prompt(2, 20).questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async input => answerFor(input, Number(Object.keys(input.questions)[0]) === 20 ? 0.1 : 0.9) });
  await configure(app, [dealBreaker]);
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, yaml.replace('type: prompt\n    input: prompt', 'type: prompt\n    input: prompt\n    stop-if-deal-breakers: true'));
  await intake(app, 'stopped', 'A clear description');
  await app.pipeline.idle();

  const detail = await result(app, 'stopped');
  t.equal((await inject(app.handler, { method: 'PUT', url: `/api/jobs/${detail.job.id}/flags`, payload: { starred: true, read: false, applied: 'user-confirmed' } })).statusCode, 200);
  t.match(detail.debug.pipelineAttempt, { stopped: true, outcomes: {
    'branch-a': { status: 'stopped' }, 'branch-b': { status: 'skipped' }, fanout: { status: 'skipped' }, 'final-score': { status: 'skipped' },
  } });
  const inbox = (await inject(app.handler, '/api/jobs?view=inbox&hideDealBreakers=false&incomplete=true')).json();
  t.equal(inbox.total, 0);
  t.same(inbox.inbox, { total: 0, unread: 0, stale: 0, notScored: 0 });
  t.equal((await inject(app.handler, '/api/jobs?view=starred&incomplete=true')).json().total, 0);
  t.same((await inject(app.handler, '/api/jobs/counts?incomplete=inbox,unread,starred,started,applied,archived')).json(), {
    inbox: 0, unread: 0, starred: 0, started: 0, applied: 0, archived: 0,
  });
  const flagged = await result(app, 'stopped');
  t.equal(flagged.job.archived, false);
  t.equal(flagged.job.starred, true);
  t.equal(flagged.job.applied, 'user-confirmed');
});

t.test('a published stop survives Intake changes while the Pipeline is disabled', async t => {
  const dealBreaker = { ...prompt(2, 20), questions: [{ ...prompt(2, 20).questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async input => answerFor(input, Number(Object.keys(input.questions)[0]) === 20 ? 0.1 : 0.9) });
  await configure(app, [dealBreaker]);
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, yaml.replace('type: prompt\n    input: prompt', 'type: prompt\n    input: prompt\n    stop-if-deal-breakers: true'));
  await intake(app, 'sticky-disabled', 'First revision');
  await app.pipeline.idle();
  const original = (await result(app, 'sticky-disabled')).debug.pipelineAttempt;
  t.equal(original.stopped, true);

  await setPipeline(app, { descriptionCheck: null, finalScore: null, steps: { 'branch-a': null, 'branch-b': null, fanout: [] } }, yaml);
  await intake(app, 'sticky-disabled', 'Changed while disabled');
  await app.pipeline.idle();
  const changed = await result(app, 'sticky-disabled');
  t.equal(changed.debug.pipelineAttempt.stopped, true);
  t.equal(changed.debug.pipelineAttempt.intakeRevision, original.intakeRevision, 'Debug retains the last published revision');
  t.same((await inject(app.handler, '/api/judgment/preview-jobs?group=stopped')).json().jobs.map((job: { url: string }) => job.url), [url('sticky-disabled')]);
  t.equal((await inject(app.handler, '/api/jobs?view=inbox&incomplete=true')).json().total, 0);
});

t.test('any-of joins run as soon as a parent matches, before a still-runnable alternative; logs use execution order', async t => {
  const parallelYaml = `steps:
  intake-check:
    type: description-check
    source: intake
    input: prompt
  fetch-page:
    type: fetch-page
    requires: [{ step: intake-check, result: false }]
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires: [{ step: fetch-page, result: true }]
  fast:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  slow:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  join:
    type: prompt
    input: prompt
    requires-one-of: [fast, slow]
  final-score:
    type: final-score
    input: prompt
    requires: [fast, slow, join]
`;
  const calls: number[] = [];
  const logs: string[] = [];
  const original = console.info;
  console.info = (...args) => { logs.push(String(args[0])); };
  const app = testApp(t, { jev: async input => {
    const id = Number(Object.keys(input.questions)[0]);
    calls.push(id);
    if (id === 30) throw new Error('slow alternative failed');
    return answerFor(input);
  } });
  try {
    for (const draft of [check, prompt(2, 20), prompt(3, 30), prompt(4, 40), final, prompt(6, 50)]) {
      strictEqual((await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft })).statusCode, 200);
    }
    await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { fast: 2, slow: 3, join: 4 } }, parallelYaml);
    await intake(app, 'short-circuit', 'A clear posting');
    await app.pipeline.idle();
  } finally { console.info = original; }
  t.same(calls, [10, 20, 40, 30], 'the ready join finishes before the unmatched runnable parent is attempted');
  t.match((await result(app, 'short-circuit')).debug.pipelineAttempt, { finishedAt: String, outcomes: {
    fast: { status: 'finished' }, join: { status: 'finished' }, slow: { status: 'error' }, 'final-score': { status: 'skipped' },
  } });
  t.match(logs.join('\n'), /fast=finished join=finished slow=error/);
});

t.test('a prior stop survives configuration edits and failed retries until a full non-stop completion', async t => {
  let fail = false;
  const dealBreaker = { ...prompt(2, 20), questions: [{ ...prompt(2, 20).questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async input => {
    if (fail && Number(Object.keys(input.questions)[0]) === 20) throw new Error('retry failed');
    return answerFor(input, Number(Object.keys(input.questions)[0]) === 20 ? 0.1 : 0.9);
  } });
  await configure(app, [dealBreaker]);
  const flaggedYaml = yaml.replace('type: prompt\n    input: prompt', 'type: prompt\n    input: prompt\n    stop-if-deal-breakers: true');
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, flaggedYaml);
  await intake(app, 'sticky', 'First description');
  await app.pipeline.idle();
  t.equal((await result(app, 'sticky')).debug.pipelineAttempt.stopped, true);

  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, yaml);
  t.equal((await inject(app.handler, '/api/jobs/counts')).json().starred, 0, 'configuration edits do not clear exclusion');
  fail = true;
  await intake(app, 'sticky', 'Second description');
  await app.pipeline.idle();
  t.equal((await result(app, 'sticky')).debug.pipelineAttempt.stopped, true, 'a failed attempt retains the earlier stop');
  t.equal((await inject(app.handler, '/api/jobs?view=inbox&incomplete=true')).json().total, 0);

  fail = false;
  await intake(app, 'sticky', 'Third description');
  await app.pipeline.idle();
  t.equal((await result(app, 'sticky')).debug.pipelineAttempt.stopped, false, 'only completed non-stop execution clears the exclusion');
  t.equal((await inject(app.handler, '/api/jobs?view=inbox&incomplete=true')).json().total, 1);
});

t.test('flagged and unflagged Prompt arrays preserve member outcomes and only flagged Deal breaker answers stop', async t => {
  let failOne = true;
  const arrayPrompt = { ...prompt(6, 50), questions: [{ ...prompt(6, 50).questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async input => {
    const qid = Number(Object.keys(input.questions)[0]);
    if (failOne && qid === 40) throw new Error('array member failed');
    return answerFor(input, qid === 50 ? 0.1 : 0.9);
  } });
  await configure(app, [arrayPrompt]);
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, yaml.replace('type: prompt-array\n    input: prompt-list', 'type: prompt-array\n    input: prompt-list\n    stop-if-deal-breakers: true'));
  await intake(app, 'array-stop', 'A clear description');
  await app.pipeline.idle();
  t.match((await result(app, 'array-stop')).debug.pipelineAttempt, { stopped: true, outcomes: {
    fanout: { status: 'stopped', reason: 'Could not complete the JEV request.', members: [
      { promptId: 4, status: 'error' }, { promptId: 6, status: 'finished', result: true },
    ] }, 'final-score': { status: 'skipped' },
  } });

  failOne = false;
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, yaml);
  await intake(app, 'array-continue', 'Another clear description');
  await app.pipeline.idle();
  t.match((await result(app, 'array-continue')).debug.pipelineAttempt, { stopped: false, outcomes: {
    fanout: { status: 'finished', members: [{ promptId: 4, status: 'finished' }, { promptId: 6, status: 'finished', result: true }] },
    'final-score': { status: 'finished' },
  } });
});

t.test('a Description Check step accepts the stop flag and blank input is not a Deal breaker No', async t => {
  const checkDealBreaker = { ...check, questions: [{ ...check.questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async input => answerFor(input, 0.1), fetchPage: async () => ({ kind: 'page', via: 'generic', status: 404, finalUrl: url('description-stop'), contentType: 'text/html', body: Buffer.from('') }) });
  await configure(app, [checkDealBreaker]);
  const flaggedYaml = yaml.replace('type: description-check\n    source: intake\n    input: prompt', 'type: description-check\n    source: intake\n    input: prompt\n    stop-if-deal-breakers: true');
  await setPipeline(app, { descriptionCheck: 1, finalScore: 5, steps: { 'branch-a': 2, 'branch-b': 3, fanout: [4, 6] } }, flaggedYaml);
  await intake(app, 'description-stop', '');
  await app.pipeline.idle();
  const blank = await result(app, 'description-stop');
  t.equal(blank.debug.pipelineAttempt.stopped, false);
  t.equal(blank.debug.pipelineAttempt.outcomes['intake-check'].status, 'finished');
  await intake(app, 'description-stop', 'A rejected posting');
  await app.pipeline.idle();
  const rejected = await result(app, 'description-stop');
  t.equal(rejected.debug.pipelineAttempt.stopped, true);
  t.equal(rejected.debug.pipelineAttempt.outcomes['intake-check'].status, 'stopped');
});

t.test('an attempt keeps its Prompt and Candidate input snapshot through all steps', async t => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const checking = new Promise<void>(resolve => { started = resolve; });
  const scoringStates: string[] = [];
  const app = testApp(t, { jev: async input => {
    const questionId = Number(Object.keys(input.questions)[0]);
    if (questionId === 10) { started(); await gate; }
    if (questionId === 20) scoringStates.push(input.state);
    return answerFor(input);
  } });
  await setCandidateDocument(app, 'profile', 'Candidate version one');
  const scoring = { ...prompt(2, 20), context: '<Profile>\n<Job>' };
  await configure(app, [scoring]);
  try {
    await intake(app, 'snapshot', 'A clear posting');
    await checking;
    const changed = { ...scoring, context: 'New: <Profile>\n<Job>' };
    strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: changed })).statusCode, 200);
    await setCandidateDocument(app, 'profile', 'Candidate version two');
  } finally { release(); }
  await app.pipeline.idle();
  t.same(scoringStates, ['Candidate version one\nA clear posting']);
  t.match(await result(app, 'snapshot'), { job: { incomplete: false }, debug: { pipelineAttempt: { outcomes: { 'final-score': { status: 'finished' } } } } });
});

t.test('ordinary scoring waits and retries a JEV HTTP 429 without ending the step', async t => {
  const attempts: number[] = [];
  const app = testApp(t, { jev: async input => {
    const questionId = Number(Object.keys(input.questions)[0]);
    if (questionId === 20) {
      attempts.push(Date.now());
      if (attempts.length === 1) throw new JevError('Rate limited', { httpStatus: 429, errorKind: 'http', retryAfterMs: 1 });
    }
    return answerFor(input);
  } });
  await configure(app);
  await intake(app, 'rate-limited', 'A clear synthetic posting');
  await app.pipeline.idle();
  t.equal(attempts.length, 2);
  t.ok(attempts[1]! - attempts[0]! >= 1_000);
  t.match(await result(app, 'rate-limited'), { job: { incomplete: false }, debug: { pipelineAttempt: { outcomes: { 'branch-a': { status: 'finished' }, 'final-score': { status: 'finished' } } } } });
});

t.test('an A → B → A Intake race cannot publish the old attempt and reuses its exact cached Judgment', async t => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const checking = new Promise<void>(resolve => { started = resolve; });
  const checkCalls: string[] = [];
  const app = testApp(t, { jev: async input => {
    const qid = Number(Object.keys(input.questions)[0]);
    if (qid === 10) {
      checkCalls.push(input.state);
      if (checkCalls.length === 1) { started(); await gate; }
    }
    return answerFor(input);
  } });
  await configure(app);
  const a = 'A stable description';
  try {
    await intake(app, 'overlap', a);
    await checking;
    await intake(app, 'overlap', 'B supersedes A');
    await intake(app, 'overlap', a);
    t.notOk((await result(app, 'overlap')).debug.pipelineAttempt, 'the old attempt is not exposed for newer Intake evidence');
  } finally { release(); }
  await app.pipeline.idle();
  const detail = await result(app, 'overlap');
  t.same(checkCalls, [a], 'the old in-flight answer is reused by the latest A attempt');
  t.equal(detail.job.description, a);
  t.match(detail.debug, { intake: { result: 'passed' }, pipelineAttempt: { finishedAt: String, outcomes: { 'final-score': { status: 'finished' } } } });
});

t.test('refreshing a Stale ordinary Judgment that renders identical Outlet text reuses the Final Score Judgment and its Outlet evidence', async t => {
  const calls: number[] = [];
  const app = testApp(t, { jev: async input => {
    calls.push(Number(Object.keys(input.questions)[0]));
    return answerFor(input, calls.filter(id => id === 20).length > 1 ? 0.901 : 0.9);
  } });
  await configure(app);
  await intake(app, 'outlet', 'A clear job posting');
  await app.pipeline.idle();
  t.same(calls.toSorted((a, b) => a - b), [10, 20, 30, 40, 50, 60]);
  const store = () => {
    const db = openDatabase(app.dataDir);
    t.teardown(() => db.close());
    return new JudgmentStore(db, new CandidateStore(db), new RunStore(db));
  };
  const before = readFinalFacts(app.dataDir);
  t.match(before, { outlet_digest: /^[0-9a-f]{64}$/, outlet_recipe: /^[0-9a-f]{64}( [0-9a-f]{64}){2}$/ });
  t.equal(await store().finalScoreOutletMatches(url('outlet')), true);

  strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...prompt(2, 20), context: 'Fit:\n<Job>' } })).statusCode, 200);
  t.equal(await store().finalScoreOutletMatches(url('outlet')), true, 'a Stale badge alone does not change the Outlet');
  calls.length = 0;
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'] } });
  t.equal(started.statusCode, 202, started.body);
  await app.runner.idle();
  t.same(calls, [20], 'only the Stale ordinary Prompt is judged; Final Score is reused without a call');
  t.match(readFinalFacts(app.dataDir), { judgment_id: before.judgment_id, outlet_digest: before.outlet_digest },
    'the retained Final Score Judgment and the Outlet text it read stay in place');
  t.not(readFinalFacts(app.dataDir).outlet_recipe, before.outlet_recipe, 'the reuse records the recipe of the newer upstream answer');
  t.equal(await store().finalScoreOutletMatches(url('outlet')), true, 'a different upstream answer with identical Outlet text still matches');

  strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...prompt(2, 20), context: 'Fit:\n<Job>', title: 'Renamed' } })).statusCode, 200);
  t.equal(await store().finalScoreOutletMatches(url('outlet')), true, 'a Prompt title is not Outlet evidence');
  const threshold = { ...prompt(2, 20), context: 'Fit:\n<Job>', questions: [{ ...prompt(2, 20).questions[0]!, threshold: 0.6 }] };
  strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: threshold })).statusCode, 200);
  t.equal(await store().finalScoreOutletMatches(url('outlet')), false, 'an included printed Threshold is Outlet evidence');
  t.equal(await store().finalScoreOutletMatches(url('missing')), null, 'a Job without a Final Score Judgment has no Outlet evidence');
});
