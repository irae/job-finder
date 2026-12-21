import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const starredUrl = 'https://example.com/starred';
const exampleUrl = 'https://example.com/example';
const noul = (id: number) => ({ id, kind: 'noul' as const, instructions: `Q${id}`, yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] });
const rating = { id: 30, kind: 'score' as const, instructions: 'Overall', yes: '', no: '', threshold: 0.5, dealBreaker: false,
  criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] };
const first: PromptDraft = { id: 1, title: 'First', summary: '', context: '<Job>', archived: false, enabled: true, questions: [noul(10)] };
const second: PromptDraft = { ...first, id: 2, title: 'Second', questions: [noul(20)] };
const outlet: PromptDraft = { id: 3, title: 'Synthesis', summary: '', context: 'Weigh:\n<Outlet>', archived: false, enabled: false, questions: [rating] };
const scoreAnswer = { type: 'score', score: 1, confidence: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0, 1: 1 } };

function setup(t: Parameters<typeof testApp>[0], fail: (input: JevInput) => boolean = () => false) {
  const states: string[] = [];
  const app = testApp(t, {
    exampleJobs: () => [{ url: exampleUrl, title: 'Example', company: 'Example Co', page: 'Example description' }],
    jev: async input => {
      states.push(input.state);
      if (fail(input)) throw new Error('stub failure');
      const id = Number(Object.keys(input.questions)[0]);
      return { model: 'test', answers: { [id]: id === rating.id ? scoreAnswer : { type: 'noul', noul: 0.8 } } };
    },
  });
  const post = (url: string, payload: object) => inject(app.handler, { method: 'POST', url, payload });
  const scoring = new Set<number>();
  let finalScore: number | null = null;
  const save = async (draft: PromptDraft) => {
    const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    strictEqual(response.statusCode, 200, response.body);
    if (draft.enabled) scoring.add(draft.id);
    else scoring.delete(draft.id);
    await setPipeline(app, { scoring: [...scoring], finalScore });
  };
  const setFinal = async (id: number | null) => {
    finalScore = id;
    await setPipeline(app, { scoring: [...scoring], finalScore });
  };
  const star = async () => {
    await post('/api/intake', { source: 'synthetic', jobs: [{ url: starredUrl }] });
    seedJobPage(app, starredUrl, 'Starred description');
    await setJobFlags(app, starredUrl, { starred: true });
  };
  return { app, states, post, save, setFinal, star };
}

t.test('passive Preview and batch lookups for an Outlet Prompt need fresh Answered rows for every In use Prompt', async t => {
  const { states, post, save, star } = setup(t);
  await save(outlet);
  await star();
  const lookups = async () => [
    (await post('/api/judgment/preview/answer', { jobUrl: starredUrl, promptId: 3 })).json().results[0].outcome,
    (await post('/api/judgment/starred-batch/answer', { promptId: 3 })).json().results[0].outcome,
  ];
  t.same(await lookups(), [null, null], 'zero Prompts in use');

  await save(first);
  await save(second);
  t.equal((await post('/api/judgment/preview', { jobUrl: starredUrl, promptId: 3 })).statusCode, 200);
  const answered = await lookups();
  t.match(answered, [{ status: 'Answered', state: /^Weigh:\n## Q10[\s\S]*## Q20/ }, { status: 'Answered' }]);

  await save({ ...second, context: 'Changed <Job>' });
  t.same(await lookups(), [null, null], 'one In use Prompt is Stale');
  await save({ ...second, id: 4 });
  t.same(await lookups(), [null, null], 'one In use Prompt is Not judged');
  t.equal(states.length, 3);
});

for (const source of ['starred', 'examples'] as const) {
  t.test(`active Preview of an Outlet Prompt on ${source} Jobs refreshes In use Prompts first`, async t => {
    const { states, post, save, star } = setup(t);
    const jobUrl = source === 'starred' ? starredUrl : exampleUrl;
    if (source === 'starred') await star();
    await save(outlet);
    const blocked = await post('/api/judgment/preview', { jobUrl, promptId: 3 });
    t.equal(blocked.statusCode, 200);
    t.match(blocked.json().results, [{ promptId: 3, outcome: { status: 'Not judged', reason: /No Prompts are in use/ } }]);
    t.equal(states.length, 0);

    await save(first);
    await save(second);
    t.equal((await post('/api/judgment/preview', { jobUrl, promptId: 1 })).statusCode, 200);
    await save({ ...first, context: 'Changed <Job>' });
    const response = await post('/api/judgment/preview', { jobUrl, promptId: 3 });
    t.equal(response.statusCode, 200, response.body);
    t.match(response.json().results, [{ promptId: 3, reused: false, outcome: { status: 'Answered' } }]);
    const description = source === 'starred' ? 'Starred description' : 'Example description';
    t.same(states.slice(1, 3), [`Changed ${description}`, description]);
    t.match(states[3], /^Weigh:\n## Q10\n\nResult: yes[\s\S]*## Q20\n\nResult:/);
    t.equal(states.length, 4);
  });
}

t.test('active Preview and batch skip the Outlet Prompt when an In use Prompt fails', async t => {
  const errors = t.capture(console, 'error');
  const { states, post, save, star } = setup(t, input => Number(Object.keys(input.questions)[0]) === 20);
  await star();
  await save(first);
  await save(second);
  await save(outlet);
  const preview = await post('/api/judgment/preview', { jobUrl: starredUrl, promptId: 3 });
  t.match(preview.json().results, [{ promptId: 3, outcome: { status: 'Not judged', reason: /Second/ } }]);
  const batch = await post('/api/judgment/starred-batch', { promptId: 3 });
  t.equal(batch.statusCode, 200, batch.body);
  t.match(batch.json(), { failed: 1, failures: [{ url: starredUrl, promptId: 3, reason: /Second/ }],
    results: [{ url: starredUrl, promptId: 3, outcome: { status: 'Not judged' } }] });
  t.notOk(states.some(state => state.startsWith('Weigh')));
  t.ok(errors().length);

  await save({ ...first, id: 1, enabled: false });
  await save({ ...second, enabled: false });
  const none = await post('/api/judgment/starred-batch', { promptId: 3 });
  t.match(none.json(), { problems: [{ promptId: 3, reason: /No Prompts are in use/ }], results: [] });
});

t.test('a Starred batch of an Outlet Prompt judges In use Prompts first and sends the fresh Outlet', async t => {
  const { states, post, save, star } = setup(t);
  await star();
  await save(first);
  await save(outlet);
  const batch = await post('/api/judgment/starred-batch', { promptId: 3 });
  t.equal(batch.statusCode, 200, batch.body);
  t.match(batch.json(), { failed: 0, results: [{ url: starredUrl, promptId: 3, outcome: { status: 'Answered' } }] });
  t.same(states[0], 'Starred description');
  t.match(states[1], /^Weigh:\n## Q10/);
});

t.test('excluding a Question reuses its Judgment and changes only the Final Score input', async t => {
  const { states, post, save, setFinal } = setup(t);
  await save({ ...first, questions: [{ ...noul(10), instructions: 'Filter only', excludeFromFinalScore: false }] });
  await save(outlet);
  await setFinal(3);
  const run = () => post('/api/judgment/preview', { jobUrl: exampleUrl, promptId: 'all' });
  t.equal((await run()).statusCode, 200);
  t.match(states[1], /## Filter only\n\nResult: yes/);

  await save({ ...first, questions: [{ ...noul(10), instructions: 'Filter only', excludeFromFinalScore: true }] });
  t.equal(states.length, 2, 'changing the setting does not request new upstream answers');

  t.equal((await run()).statusCode, 200);
  t.equal(states.length, 3, 'only Final Score is judged again');
  t.notMatch(states[2], /Filter only|Result: yes/);
});

t.test('Preview all Prompts in use runs the configured Final Score Prompt last', async t => {
  const { app, states, post, save, setFinal, star } = setup(t);
  await save(first);
  await save(outlet);
  await setFinal(3);
  const response = await post('/api/judgment/preview', { jobUrl: exampleUrl, promptId: 'all' });
  t.match(response.json().results, [{ promptId: 1, outcome: { status: 'Answered' } }, { promptId: 3, outcome: { status: 'Answered' } }]);
  t.equal(states.length, 2);
  const saved = await post('/api/judgment/preview/answer', { jobUrl: exampleUrl, promptId: 'all' });
  t.match(saved.json().results, [{ promptId: 1, outcome: { status: 'Answered' } }, { promptId: 3, outcome: { status: 'Answered' } }]);
});

t.test('refreshing a Stale In use Prompt that renders identical Outlet text reuses the Final Score Judgment without a call', async t => {
  const { app, states, post, save, setFinal, star } = setup(t);
  await save(first);
  await save(outlet);
  await setFinal(3);
  const run = () => post('/api/judgment/preview', { jobUrl: exampleUrl, promptId: 'all' });
  t.equal((await run()).statusCode, 200);
  t.equal(states.length, 2);

  await save({ ...first, title: 'Renamed', context: 'Changed <Job>' });
  const refreshed = await run();
  t.equal(refreshed.statusCode, 200, refreshed.body);
  t.equal(states.length, 3, 'only the Stale In use Prompt is judged again');
  t.equal(states[2], 'Changed Example description');
  t.match(refreshed.json().results.find((item: { promptId: number }) => item.promptId === 3), { reused: true, outcome: { status: 'Answered' } });

  await star();
  t.equal((await post('/api/judgment/preview', { jobUrl: starredUrl, promptId: 'all' })).statusCode, 200);
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  t.match(db.prepare('SELECT outlet_digest, outlet_recipe FROM judgment_facts WHERE url = ? AND prompt_id = 3').get(starredUrl),
    { outlet_digest: /^[0-9a-f]{64}$/, outlet_recipe: /^[0-9a-f]{64}( [0-9a-f]{64}){2}$/ }, 'a real Job keeps the Outlet evidence the Final Score read');
});
