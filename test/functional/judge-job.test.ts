import { strictEqual } from 'node:assert';
import { inject } from 'light-my-request';
import t from 'tap';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { seedJobPage, setJobFlags, testApp } from './helpers.ts';

const jobUrl = 'https://example.com/synthetic';
const prompt: PromptDraft = {
  id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 10, kind: 'score', instructions: 'Rate fit', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
};
const answer = {
  model: 'jev-test', usage: { input_tokens: 100, output_tokens: 7 },
  answers: { 10: { type: 'score', score: 1, confidence: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0, 1: 1 } } },
};

function setup(t: Parameters<typeof testApp>[0], options?: Parameters<typeof testApp>[1]) {
  const app = testApp(t, options);
  const judge = (payload: object = {}, url = jobUrl) => inject(app.handler, {
    method: 'POST', url: `/api/jobs/${encodeJobId(url)}/judge`, payload,
  });
  const intake = async (company = 'Original Company') => {
    const response = await inject(app.handler, {
      method: 'POST', url: '/api/intake', payload: {
        source: 'synthetic', jobs: [{ url: jobUrl, company, locations: ['Test City'], remote: true, hybrid: false,
          salary: { min: 100, currency: 'USD' } }],
      },
    });
    strictEqual(response.statusCode, 200, response.body);
  };
  const fetchPage = (description = 'Synthetic Job description') => seedJobPage(app, jobUrl, description);
  const get = async (url: string) => (await inject(app.handler, url)).json();
  const save = async (draft = prompt) => {
    const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    strictEqual(response.statusCode, 200, response.body);
  };
  const preview = async (promptId: number) => {
    await setJobFlags(app, jobUrl, { starred: true });
    return inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId } });
  };
  const selectFinal = async (finalScorePromptId: number) => {
    const response = await inject(app.handler, { method: 'PUT', url: '/api/pipeline', payload: { finalScorePromptId } });
    strictEqual(response.statusCode, 200, response.body);
  };
  return { judge, intake, fetchPage, get, save, preview, selectFinal };
}

t.test('only Jobs with a usable Job Page can be judged', async t => {
  const { judge, intake, fetchPage } = setup(t);
  t.equal((await judge()).statusCode, 404);
  await intake();
  const notFetched = await judge();
  t.equal(notFetched.statusCode, 409);
  t.match(notFetched.json(), { error: /Not fetched/ });
  fetchPage(' ');
  const invalid = await judge();
  t.equal(invalid.statusCode, 409);
  t.match(invalid.json(), { error: /Invalid/ });
});

t.test('default mode judges valid Not judged Prompts and returns the enriched Job', async t => {
  const { judge, intake, fetchPage, get, save } = setup(t, { jev: async () => answer });
  await intake();
  fetchPage();
  await save();
  await save({ ...prompt, id: 2, context: '<Job> <Profile>' });
  await save({ ...prompt, id: 3, enabled: false });
  const response = await judge();
  t.equal(response.statusCode, 200, response.body);
  const result = response.json();
  t.match(result, { evaluated: 1, reused: 0, failures: [], job: {
    finalScore: 100, finalScoreStale: true, incomplete: true, lastJudged: /Z$/,
    locations: ['Test City'], remote: true, hybrid: false, salary: { min: 100, currency: 'USD' },
    judgments: [{ promptId: 1, state: 'Answered' }, { promptId: 2, state: 'Not judged' }],
  } });
  t.same(result.judgments, result.job.judgments);
  t.same(result.job, (await get('/api/jobs?incomplete=true')).jobs[0]);
  t.match((await get('/api/runs')).runs, [{
    kind: 'single', scope: 'Single Job (missing)', jobs: 1, prompts: 1, answered: 1, reused: 0, failed: 0,
    calls: [{ url: jobUrl, promptId: 1, promptTitle: 'Fit', outcome: 'Answered', inputTokens: 100, outputTokens: 7 }],
  }]);
});

t.test('stale mode without a Final Score Prompt refreshes Stale upstream answers and reports why the Job stays Stale', async t => {
  const { judge, intake, fetchPage, get, save } = setup(t, { jev: async () => answer });
  await intake();
  fetchPage();
  t.equal((await judge()).statusCode, 400);
  await save();
  for (const mode of ['all', null, 1]) {
    const response = await judge({ mode });
    t.equal(response.statusCode, 400);
    t.match(response.json(), { error: /mode/ });
  }
  t.equal((await judge({ mode: 'missing' })).statusCode, 200);
  const freshUpstream = await judge({ mode: 'stale' });
  t.equal(freshUpstream.statusCode, 200, freshUpstream.body);
  t.match(freshUpstream.json(), { evaluated: 0, reused: 0, missingFinalScorePrompt: true, job: { finalScoreStale: true } });
  t.equal((await judge({ mode: 'missing' })).statusCode, 400);
  await save({ ...prompt, context: 'Changed <Job>' });
  await save({ ...prompt, id: 2 });
  t.match((await get('/api/jobs?incomplete=true')).jobs[0], { finalScoreStale: true });
  const response = await judge({ mode: 'stale' });
  t.equal(response.statusCode, 200);
  t.match(response.json(), { evaluated: 1, reused: 0, failures: [], missingFinalScorePrompt: true, job: { finalScoreStale: true, judgments: [
    { promptId: 1, state: 'Answered' }, { promptId: 2, state: 'Not judged' },
  ] } });
  t.match((await get('/api/runs')).runs[0], { scope: 'Single Job (stale)', prompts: 1, answered: 1 });
});

t.test('missing and stale modes run the Final Score Prompt against the newly judged upstream answers', async t => {
  const states: string[] = [];
  const { judge, intake, fetchPage, get, save, selectFinal } = setup(t, { jev: async ({ state }) => {
    states.push(state);
    if (state.endsWith('Synthetic Job description')) {
      return { model: 'jev-test', answers: { 20: { type: 'noul', noul: state.startsWith('Updated') ? 0.2 : 0.8 } } };
    }
    return answer;
  } });
  await intake();
  fetchPage();
  const question = { id: 20, kind: 'noul' as const, instructions: 'Remote', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: true, criteria: [] };
  const upstream = { ...prompt, id: 2, title: 'Eligibility', questions: [question] };
  await save(upstream);
  await save({ ...prompt, title: 'Synthesis', enabled: false, context: 'Synthesize:\n\n<Outlet>' });
  await selectFinal(prompt.id);
  const missing = await judge({ mode: 'missing' });
  t.equal(missing.statusCode, 200, missing.body);
  t.match(missing.json(), { evaluated: 2, job: { finalScore: 100, finalScoreStale: false, incomplete: false }, judgments: [
    { promptId: 2, state: 'Answered' }, { promptId: 1, state: 'Answered', finalScore: true },
  ] });
  t.same(states, ['Synthetic Job description', 'Synthesize:\n\n## Remote\n\nPrompt: Eligibility · Yes / No\n\nResult: yes\nDeal breaker: no\nProbability: 0.80\nThreshold: 0.50']);

  const raised = { ...question, threshold: 0.9 };
  for (const revised of [raised, { ...raised, dealBreaker: false }]) {
    await save({ ...upstream, questions: [revised] });
    const list = await get('/api/jobs');
    t.match(list, { inbox: { stale: 1 }, result: { stale: 1 }, jobs: [{ finalScore: 100, finalScoreStale: true, judgments: [
      { state: 'Answered' }, { state: 'Stale' },
    ] }] });
    const filtered = await get('/api/jobs?hideDealBreakers=true');
    t.equal(filtered.total, revised.dealBreaker ? 0 : 1);
    const refreshed = await judge({ mode: 'stale' });
    t.equal(refreshed.statusCode, 200, refreshed.body);
    t.match(refreshed.json(), { evaluated: 1, job: { finalScoreStale: false } });
  }
  t.match(states[2], /Result: no\nDeal breaker: yes/);
  t.match(states[3], /Result: no\nProbability: 0\.80/);
  await save({ ...upstream, context: 'Updated <Job>', questions: [{ ...raised, dealBreaker: false }] });
  t.match(await get('/api/jobs'), { inbox: { stale: 1 }, result: { stale: 1 }, jobs: [{ finalScoreStale: false, judgments: [
    { state: 'Stale' }, { state: 'Answered' },
  ] }] });
  const stale = await judge({ mode: 'stale' });
  t.equal(stale.statusCode, 200, stale.body);
  t.match(stale.json(), { evaluated: 2, job: { finalScoreStale: false }, judgments: [{ state: 'Answered' }, { state: 'Answered' }] });
  t.same(states.slice(4), ['Updated Synthetic Job description', 'Synthesize:\n\n## Remote\n\nPrompt: Eligibility · Yes / No\n\nResult: no\nProbability: 0.20\nThreshold: 0.90']);
  t.match((await get('/api/runs')).runs[0], { kind: 'single', prompts: 2, answered: 2, calls: [{ promptId: 2 }, { promptId: 1 }] });
});

t.test('stale mode selects and judges against the same Job evidence when Intake changes during Candidate loading', async t => {
  let start!: () => void;
  let finish!: () => void;
  const reading = new Promise<void>(resolve => { start = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  const states: string[] = [];
  const { judge, intake, fetchPage, save } = setup(t, {
    readCandidateFile: async () => { start(); await release; return 'Remote preferred'; },
    jev: async ({ state }) => { states.push(state); return answer; },
  });

  await intake();
  fetchPage();
  await save({ ...prompt, context: '<Job>\n<JobMetadata>' });
  t.equal((await judge()).statusCode, 200);
  await intake('New Company');
  await save({ ...prompt, id: 2, context: '<Job>\n<CandidatePreferences>' });

  const judging = judge({ mode: 'stale' });
  await reading;
  try {
    await intake();
  } finally { finish(); }
  const response = await judging;
  t.equal(response.statusCode, 200, response.body);
  t.match(response.json(), { evaluated: 1, reused: 0, judgments: [
    { promptId: 1, state: 'Answered' }, { promptId: 2, state: 'Not judged' },
  ] });
  t.equal(states.length, 2);
  t.match(states[0], /Company: Original Company\n/);
  t.match(states[1], /Company: New Company\n/);
});

t.test('when every JEV call fails, the run is logged but no Judgment is saved', async t => {
  const errors = t.capture(console, 'error');
  const { judge, intake, fetchPage, get, save } = setup(t, { jev: async () => { throw new Error('stub failure'); } });
  await intake();
  fetchPage();
  await save();
  const response = await judge();
  t.equal(response.statusCode, 502);
  t.match(response.json(), { error: /JEV/, failures: [{ url: jobUrl, promptId: 1, reason: 'Could not complete the JEV request.' }] });
  t.match((await get('/api/jobs?incomplete=true')).jobs[0], { lastJudged: null, judgments: [{ state: 'Not judged', answer: null }] });
  t.match(await get('/api/runs'), { totals: { judgmentRows: 0, failedCalls: 1 }, runs: [{
    kind: 'single', answered: 0, reused: 0, failed: 1,
    calls: [{ outcome: 'Could not complete the JEV request.', inputTokens: null, outputTokens: null }],
  }] });
  t.equal(errors().length, 1);
});

t.test('a partial failure returns the Job with successful answers and each failed Prompt', async t => {
  t.capture(console, 'error');
  const { judge, intake, fetchPage, get, save } = setup(t, { jev: async ({ state }) => {
    if (state.startsWith('Fail')) throw new Error('stub failure');
    return answer;
  } });
  await intake();
  fetchPage();
  await save({ ...prompt, context: 'Fail <Job>' });
  await save({ ...prompt, id: 2 });
  const response = await judge();
  t.equal(response.statusCode, 200);
  t.match(response.json(), { evaluated: 1, reused: 0, failures: [{ promptId: 1 }], job: { judgments: [
    { promptId: 1, state: 'Not judged', answer: null }, { promptId: 2, state: 'Answered' },
  ] } });
  t.match(await get('/api/runs'), { totals: { judgmentRows: 1, failedCalls: 1 }, runs: [{ answered: 1, failed: 1 }] });
});

t.test('an answer saved after selection is reused without another JEV call', async t => {
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const finished = new Promise<void>(resolve => { finish = resolve; });
  let calls = 0;
  const { judge, intake, fetchPage, get, save, preview } = setup(t, { jev: async ({ state }) => {
    calls++;
    if (state.startsWith('First')) {
      start();
      await finished;
    }
    return answer;
  } });
  await intake();
  fetchPage();
  await save({ ...prompt, context: 'First <Job>' });
  await save({ ...prompt, id: 2 });
  const judging = judge();
  await started;
  try {
    const response = await preview(2);
    t.equal(response.statusCode, 200);
    t.match(response.json(), { results: [{ outcome: { status: 'Answered' } }] });
  } finally { finish(); }
  const response = await judging;
  t.equal(response.statusCode, 200);
  t.match(response.json(), { evaluated: 1, reused: 1, failures: [] });
  t.equal(calls, 2);
  const { runs: [single], totals } = await get('/api/runs');
  t.match(single, { kind: 'single', answered: 1, reused: 1, calls: [{ promptId: 1 }] });
  t.equal(single.calls.length, 1);
  t.equal(totals.judgmentRows, 2);
});
