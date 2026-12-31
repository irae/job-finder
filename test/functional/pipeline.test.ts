import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import type { PromptDraft, Question } from '../../src/judgment/prompt.ts';
import { DEFAULT_PIPELINE_YAML } from '../../src/pipeline/definition.ts';
import { testApp } from './helpers.ts';

const rating: Question = {
  id: 1, kind: 'score', instructions: 'How good is this Job overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Poor', description: '' }, { id: 2, name: 'Great', description: '' }],
};
const noul: Question = { ...rating, id: 2, kind: 'noul', instructions: 'Is it remote?', criteria: [] };
const choice: Question = { ...rating, id: 3, kind: 'choice', instructions: 'Which stack?' };
const final: PromptDraft = { id: 10, title: 'Final', summary: '', context: 'Upstream:\n<Outlet>', questions: [rating], archived: false, enabled: false };
const check: PromptDraft = {
  id: 30, title: 'Real posting?', summary: '', context: 'Posting:\n<Job>\n<JobMetadata>',
  questions: [{ ...noul, id: 5, instructions: 'Is this a complete Job description?' }], archived: false, enabled: false,
};
const fit: PromptDraft = { id: 40, title: 'Fit', summary: '', context: 'Role:\n<Job>', questions: [noul], archived: false, enabled: false };
const pay: PromptDraft = { id: 41, title: 'Pay', summary: '', context: 'Role:\n<Job>', questions: [rating], archived: false, enabled: false };

const app = testApp(t);
const savePrompt = (prompt: object) => inject(app.handler, { method: 'PUT', url: `/api/prompts/${(prompt as PromptDraft).id}`, payload: prompt });
const putPipeline = (yaml: string, bindings: object) =>
  inject(app.handler, { method: 'PUT', url: '/api/pipeline', payload: { yaml, bindings } });
const getPipeline = async () => (await inject(app.handler, '/api/pipeline')).json();
const getStatus = async () => (await inject(app.handler, '/api/status')).json();

t.test('starts with default YAML disabled, persists full configuration across restart, and updates /api/status', async t => {
  const initial = await getPipeline();
  t.equal(initial.yaml, DEFAULT_PIPELINE_YAML);
  t.equal(initial.enabled, false);
  t.equal(initial.missingBindings.length, 3);
  t.match(await getStatus(), { promptsInUse: 0, pipelineEnabled: false, pipelineMissingBindings: ['Description Check Prompt', 'scoring', 'Final Score Prompt'] });

  for (const prompt of [check, fit, pay, final]) t.equal((await savePrompt(prompt)).statusCode, 200);
  const saved = await putPipeline(DEFAULT_PIPELINE_YAML, { descriptionCheck: 30, finalScore: 10, steps: { scoring: [41, 40] } });
  t.equal(saved.statusCode, 200);
  t.match(saved.json(), {
    enabled: true,
    missingBindings: [],
    descriptionCheckPromptId: 30,
    finalScorePromptId: 10,
    inUsePromptIds: [40, 41],
    descriptionCounts: Object,
  });
  t.match(await getStatus(), { promptsInUse: 2, pipelineEnabled: true, pipelineMissingBindings: [] });

  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.match((await inject(reopened.handler, '/api/pipeline')).json(), {
    enabled: true,
    descriptionCheckPromptId: 30,
    finalScorePromptId: 10,
    inUsePromptIds: [40, 41],
  });
});

t.test('rejects invalid YAML graphs and invalid/duplicate bindings while retaining the prior configuration', async t => {
  const before = await getPipeline();
  const invalidYamls = [
    'steps: []',
    `steps:
  intake-check: { type: description-check, source: intake, input: prompt }
  fetch-page: { type: fetch-page, requires: [{ step: intake-check, result: false }] }
  page-check: { type: description-check, source: job-page, input: prompt, requires: [{ step: fetch-page, result: true }] }
  a: { type: prompt, input: prompt, requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }] }
  b: { type: prompt, input: prompt, requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }] }
  final-score: { type: final-score, input: prompt, requires-one-of: [a, b] }
`,
    `steps:
  intake-check: { type: description-check, source: intake, input: prompt, prompt-id: 30 }
  fetch-page: { type: fetch-page, requires: [{ step: intake-check, result: false }] }
  page-check: { type: description-check, source: job-page, input: prompt, requires: [{ step: fetch-page, result: true }] }
  scoring: { type: prompt, input: prompt, requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }] }
  final-score: { type: final-score, input: prompt, requires: [scoring] }
`,
  ];
  for (const yaml of invalidYamls) {
    const res = await putPipeline(yaml, { descriptionCheck: 30, finalScore: 10, steps: {} });
    t.equal(res.statusCode, 400);
    t.ok(Array.isArray(res.json().errors) && res.json().errors.length > 0);
  }

  const archived = { ...fit, id: 50, title: 'Old', archived: true };
  const badCheck = { ...check, id: 51, context: '<Job> <Profile>' };
  const badFinal = { ...final, id: 52, questions: [choice] };
  const mixed = { ...fit, id: 53, context: '<Job> <Outlet>' };
  for (const prompt of [archived, badCheck, badFinal, mixed]) t.equal((await savePrompt(prompt)).statusCode, 200);

  const badBindings = [
    { descriptionCheck: 30, finalScore: 10, steps: { scoring: [40, 40] } },
    { descriptionCheck: 30, finalScore: 10, steps: { scoring: [30] } },
    { descriptionCheck: 51, finalScore: 10, steps: { scoring: [40] } },
    { descriptionCheck: 30, finalScore: 52, steps: { scoring: [40] } },
    { descriptionCheck: 30, finalScore: 10, steps: { scoring: [50] } },
    { descriptionCheck: 30, finalScore: 10, steps: { scoring: [53] } },
    { descriptionCheck: 999, finalScore: 10, steps: { scoring: [40] } },
  ];
  for (const bindings of badBindings) {
    const res = await putPipeline(DEFAULT_PIPELINE_YAML, bindings);
    t.equal(res.statusCode, 400);
  }

  t.same((await getPipeline()).bindings, before.bindings);
  t.equal((await getPipeline()).yaml, before.yaml);
});

t.test('guards bound Description Check, ordinary scoring, and Final Score Prompts against breaking edits and archiving', async t => {
  const customYaml = `steps:
  final-score:
    type: final-score
    input: prompt
    requires: [gate, details]
  details:
    type: prompt-array
    input: prompt-list
    requires: [gate]
  gate:
    type: prompt
    input: prompt
    stop-if-deal-breakers: true
    requires-one-of:
      - { step: intake-check, result: true }
      - { step: page-check, result: true }
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - { step: fetch-page, result: true }
  fetch-page:
    type: fetch-page
  intake-check:
    type: description-check
    source: intake
    input: prompt
    requires-one-of:
      - { step: fetch-page, result: false }
      - { step: page-check, result: false }
`;
  const saved = await putPipeline(customYaml, { descriptionCheck: 30, finalScore: 10, steps: { gate: 40, details: [41] } });
  t.equal(saved.statusCode, 200);

  const badCheck = await savePrompt({ ...check, context: '<Job> <Profile>' });
  t.equal(badCheck.statusCode, 400);
  t.match(badCheck.json().error, /Description Check Prompt/);
  t.equal((await savePrompt({ ...check, archived: true })).statusCode, 400);

  const badFinal = await savePrompt({ ...final, context: 'No outlet' });
  t.equal(badFinal.statusCode, 400);
  t.match(badFinal.json().error, /Final Score Prompt/);
  t.equal((await savePrompt({ ...final, archived: true })).statusCode, 400);

  const badOrdinary = await savePrompt({ ...fit, context: '<Job> <Outlet>' });
  t.equal(badOrdinary.statusCode, 400);
  t.match(badOrdinary.json().error, /in use in the Pipeline \(gate\)/);
  t.equal((await savePrompt({ ...fit, archived: true })).statusCode, 400);

  const okEdit = await savePrompt({ ...fit, title: 'Fit v2' });
  t.equal(okEdit.statusCode, 200);

  const unbound = await putPipeline(customYaml, { descriptionCheck: null, finalScore: null, steps: { gate: null, details: [] } });
  t.equal(unbound.statusCode, 200);
  t.equal(unbound.json().enabled, false);
  t.equal((await savePrompt({ ...fit, archived: true })).statusCode, 200);
  t.equal((await savePrompt({ ...check, archived: true })).statusCode, 200);
  t.equal((await savePrompt({ ...final, archived: true })).statusCode, 200);
});

t.test('Use in Inbox is gone: enabled flag on Prompt saves does not grant Pipeline membership; disabled Pipeline makes no calls', async t => {
  let jevCalls = 0;
  let pageFetches = 0;
  const isolated = testApp(t, {
    jev: async () => { jevCalls++; return { model: 'jev-test', answers: {} }; },
    fetchPage: async () => { pageFetches++; throw new Error('Should not fetch while disabled'); },
  });
  const scratch = { ...fit, id: 60, context: 'Candidate only', enabled: true };
  const res = await inject(isolated.handler, { method: 'PUT', url: '/api/prompts/60', payload: scratch });
  t.equal(res.statusCode, 200);
  t.equal(res.json().enabled, false);
  t.match((await inject(isolated.handler, '/api/status')).json(), { promptsInUse: 0, pipelineEnabled: false });

  await inject(isolated.handler, { method: 'PUT', url: '/api/prompts/30', payload: check });
  const partial = await inject(isolated.handler, {
    method: 'PUT',
    url: '/api/pipeline',
    payload: { yaml: DEFAULT_PIPELINE_YAML, bindings: { descriptionCheck: 30, finalScore: null, steps: { scoring: [] } } },
  });
  t.equal(partial.statusCode, 200);
  t.equal(partial.json().enabled, false);

  await inject(isolated.handler, {
    method: 'POST',
    url: '/api/intake',
    payload: { source: 'synthetic', jobs: [{ url: 'https://example.com/disabled-check', description: 'Great role' }] },
  });
  await isolated.pipeline.idle();
  t.equal(jevCalls, 0);
  t.equal(pageFetches, 0);
});
