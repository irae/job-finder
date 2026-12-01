import { strictEqual } from 'node:assert';
import { inject } from 'light-my-request';
import t from 'tap';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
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
  try {
    const response = await intake(app, 'array', 'A clear job posting');
    t.equal(response.statusCode, 200, 'Intake responds without waiting for worker completion');
    while (started.size < 5) await new Promise(resolve => setTimeout(resolve, 0));
    t.same([...started].sort((a, b) => a - b), [10, 20, 30, 40, 50], 'both scoring branches and both array members ran');
  } finally { release(); }
  await app.pipeline.idle();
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
