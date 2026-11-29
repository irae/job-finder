import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import type { PromptDraft, Question } from '../../src/judgment/prompt.ts';
import { testApp } from './helpers.ts';

const rating: Question = {
  id: 1, kind: 'score', instructions: 'How good is this Job overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Poor', description: '' }, { id: 2, name: 'Great', description: '' }],
};
const noul: Question = { ...rating, id: 2, kind: 'noul', instructions: 'Is it remote?', criteria: [] };
const choice: Question = { ...rating, id: 3, kind: 'choice', instructions: 'Which stack?' };
const final: PromptDraft = { id: 10, title: 'Final', summary: '', context: 'Upstream:\n<Outlet>', questions: [rating], archived: false, enabled: false };

const app = testApp(t);
const savePrompt = (prompt: object) => inject(app.handler, { method: 'PUT', url: `/api/prompts/${(prompt as PromptDraft).id}`, payload: prompt });
const select = (finalScorePromptId: unknown) => inject(app.handler, { method: 'PUT', url: '/api/pipeline', payload: { finalScorePromptId } });

t.test('selects, persists across restart, and clears the Final Score Prompt', async t => {
  t.match((await inject(app.handler, '/api/pipeline')).json(), { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: Object });
  t.equal((await savePrompt(final)).statusCode, 200);
  const selected = await select(10);
  t.equal(selected.statusCode, 200);
  t.match(selected.json(), { finalScorePromptId: 10, descriptionCheckPromptId: null, descriptionCounts: Object });
  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.match((await inject(reopened.handler, '/api/pipeline')).json(), { finalScorePromptId: 10, descriptionCheckPromptId: null, descriptionCounts: Object });
  t.match((await select(null)).json(), { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: Object });
  t.match((await inject(app.handler, '/api/pipeline')).json(), { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: Object });
});

t.test('rejects ineligible Final Score Prompts with a reason', async t => {
  const cases: [PromptDraft, string][] = [
    [{ ...final, id: 11, archived: true }, 'Restore the Prompt.'],
    [{ ...final, id: 12, context: '<Job>', enabled: true }, 'Turn off Use in Inbox. Insert the Outlet pill.'],
    [{ ...final, id: 13, context: '<Job>' }, 'Insert the Outlet pill.'],
    [{ ...final, id: 14, questions: [] }, 'Add a Rating question.'],
    [{ ...final, id: 15, questions: [rating, noul] }, 'Use only Rating questions.'],
    [{ ...final, id: 16, questions: [choice] }, 'Use only Rating questions.'],
  ];
  for (const [prompt, reason] of cases) {
    t.equal((await savePrompt(prompt)).statusCode, 200);
    const response = await select(prompt.id);
    t.equal(response.statusCode, 400);
    t.same(response.json(), { error: `This Prompt cannot be the Final Score Prompt: ${reason}` });
  }
  t.equal((await select(999)).statusCode, 400);
  t.equal((await select('10')).statusCode, 400);
  t.match((await inject(app.handler, '/api/pipeline')).json(), { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: Object });
});

t.test('saves and previews Prompts without Job or Outlet, but requires Job for Use in Inbox', async t => {
  const scratch = { ...final, id: 20, context: 'Candidate only', questions: [noul] };
  t.equal((await savePrompt(scratch)).statusCode, 200);
  const refused = await savePrompt({ ...scratch, enabled: true });
  t.equal(refused.statusCode, 400);
  t.same(refused.json(), { error: 'Fix these issues before using this Prompt in the Inbox: Insert the Job pill.' });
  const calls: string[] = [];
  const previewing = testApp(t, {
    exampleJobs: () => [{ url: 'https://example.com/a', title: 'A', company: 'Co', page: 'Job text' }],
    jev: async input => {
      calls.push(input.state);
      return { model: 'jev-test', answers: { 2: { type: 'noul', noul: 0.9 } } };
    },
  });
  await inject(previewing.handler, { method: 'PUT', url: '/api/prompts/20', payload: scratch });
  const preview = await inject(previewing.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 20, jobUrl: 'https://example.com/a' } });
  t.equal(preview.statusCode, 200);
  t.equal(preview.json().results[0].outcome.status, 'Answered');
  t.same(calls, ['Candidate only']);
});

t.test('a saved Prompt with Job and Outlet cannot be turned on for Use in Inbox', async t => {
  const prompt = { ...final, id: 21, context: '<Job> <Outlet>' };
  t.equal((await savePrompt(prompt)).statusCode, 200);
  const refused = await savePrompt({ ...prompt, enabled: true });
  t.equal(refused.statusCode, 400);
  t.same(refused.json(), { error: 'Fix these issues before using this Prompt in the Inbox: Remove the Outlet pill to use in Inbox.' });
});

t.test('guards the selected Final Score Prompt against breaking edits, Use in Inbox, and archiving', async t => {
  t.equal((await savePrompt(final)).statusCode, 200);
  t.equal((await select(10)).statusCode, 200);
  const guard = 'This Prompt is the Final Score Prompt. Deselect it in Pipeline first, or fix these issues:';
  const cases: [object, string][] = [
    [{ ...final, context: 'No outlet' }, 'Insert the Outlet pill.'],
    [{ ...final, questions: [] }, 'Add a Rating question.'],
    [{ ...final, questions: [rating, noul] }, 'Use only Rating questions.'],
    [{ ...final, questions: [{ ...rating, kind: 'choice' }] }, 'Use only Rating questions.'],
    [{ ...final, context: '<Job> <Outlet>', enabled: true }, 'Turn off Use in Inbox.'],
    [{ ...final, archived: true }, 'Restore the Prompt.'],
  ];
  for (const [prompt, reason] of cases) {
    const response = await savePrompt(prompt);
    t.equal(response.statusCode, 400);
    t.same(response.json(), { error: `${guard} ${reason}` });
  }
  const edited = await savePrompt({ ...final, title: 'Final v2', summary: 'Weighted', context: 'Weigh:\n<Outlet>',
    questions: [rating, { ...rating, id: 4, instructions: 'Pay?' }] });
  t.equal(edited.statusCode, 200);
  t.equal(edited.json().title, 'Final v2');
  t.equal((await select(null)).statusCode, 200);
  t.equal((await savePrompt({ ...final, archived: true })).statusCode, 200);
});

const check: PromptDraft = { id: 30, title: 'Real posting?', summary: '', context: 'Posting:\n<Job>\n<JobMetadata>',
  questions: [{ ...noul, id: 5, instructions: 'Is this a complete Job description?' }], archived: false, enabled: false };
const selectCheck = (descriptionCheckPromptId: unknown) =>
  inject(app.handler, { method: 'PUT', url: '/api/pipeline', payload: { descriptionCheckPromptId } });
const pipeline = async () => (await inject(app.handler, '/api/pipeline')).json();

t.test('selects, persists across restart, and clears the Description Check Prompt without touching the Final Score Prompt', async t => {
  t.equal((await savePrompt(final)).statusCode, 200);
  t.equal((await savePrompt(check)).statusCode, 200);
  t.equal((await select(10)).statusCode, 200);
  const selected = await selectCheck(30);
  t.equal(selected.statusCode, 200);
  t.match(selected.json(), { finalScorePromptId: 10, descriptionCheckPromptId: 30, descriptionCounts: Object });
  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.match((await inject(reopened.handler, '/api/pipeline')).json(), { finalScorePromptId: 10, descriptionCheckPromptId: 30, descriptionCounts: Object });
  t.match((await select(null)).json(), { finalScorePromptId: null, descriptionCheckPromptId: 30, descriptionCounts: Object });
  t.match((await selectCheck(null)).json(), { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: Object });
  t.match(await pipeline(), { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: Object });
});

t.test('rejects ineligible Description Check Prompts with a reason', async t => {
  t.equal((await savePrompt(final)).statusCode, 200);
  t.equal((await select(10)).statusCode, 200);
  const cases: [PromptDraft, string][] = [
    [{ ...check, id: 31, archived: true }, 'Restore the Prompt.'],
    [{ ...check, id: 32, enabled: true }, 'Turn off Use in Inbox.'],
    [{ ...check, id: 33, questions: [] }, 'Use exactly one Yes / No question.'],
    [{ ...check, id: 34, questions: [check.questions[0]!, { ...noul, id: 6 }] }, 'Use exactly one Yes / No question.'],
    [{ ...check, id: 35, questions: [rating] }, 'Use exactly one Yes / No question.'],
    [{ ...check, id: 36, questions: [choice] }, 'Use exactly one Yes / No question.'],
    [{ ...check, id: 37, context: 'Only <JobMetadata>' }, 'Insert the Job pill.'],
    [{ ...check, id: 38, context: '<Job> <Profile>' }, 'Use only the Job and Job Metadata pills.'],
    [{ ...check, id: 39, context: '<Job> <CandidatePreferences>' }, 'Use only the Job and Job Metadata pills.'],
    [{ ...check, id: 40, context: '<Job> <Outlet>' }, 'Use only the Job and Job Metadata pills.'],
  ];
  for (const [prompt, reason] of cases) {
    t.equal((await savePrompt(prompt)).statusCode, 200, prompt.title);
    const response = await selectCheck(prompt.id);
    t.equal(response.statusCode, 400);
    t.same(response.json(), { error: `This Prompt cannot be the Description Check Prompt: ${reason}` });
  }
  const final2 = await selectCheck(10);
  t.equal(final2.statusCode, 400);
  t.match(final2.json().error, /^This Prompt cannot be the Description Check Prompt: .*It is the Final Score Prompt\./);
  t.same((await selectCheck(999)).json(), { error: 'Prompt not found. Save it on Judgment first.' });
  t.equal((await selectCheck('30')).statusCode, 400);
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/pipeline', payload: {} })).statusCode, 400);
  t.match(await pipeline(), { finalScorePromptId: 10, descriptionCheckPromptId: null, descriptionCounts: Object });
});

t.test('guards the selected Description Check Prompt against breaking edits, Use in Inbox, archiving and Final Score selection', async t => {
  t.equal((await savePrompt(check)).statusCode, 200);
  t.equal((await selectCheck(30)).statusCode, 200);
  const guard = 'This Prompt is the Description Check Prompt. Deselect it in Pipeline first, or fix these issues:';
  const cases: [object, string][] = [
    [{ ...check, context: 'No job' }, 'Insert the Job pill.'],
    [{ ...check, context: '<Job> <Profile>' }, 'Use only the Job and Job Metadata pills.'],
    [{ ...check, questions: [] }, 'Use exactly one Yes / No question.'],
    [{ ...check, questions: [check.questions[0]!, { ...noul, id: 6 }] }, 'Use exactly one Yes / No question.'],
    [{ ...check, questions: [{ ...check.questions[0]!, kind: 'score', criteria: rating.criteria }] }, 'Use exactly one Yes / No question.'],
    [{ ...check, enabled: true }, 'Turn off Use in Inbox.'],
    [{ ...check, archived: true }, 'Restore the Prompt.'],
  ];
  for (const [prompt, reason] of cases) {
    const response = await savePrompt(prompt);
    t.equal(response.statusCode, 400);
    t.same(response.json(), { error: `${guard} ${reason}` });
  }
  const edited = await savePrompt({ ...check, title: 'Complete posting?', summary: 'Gate', context: '<Job>',
    questions: [{ ...check.questions[0]!, instructions: 'Is it complete?', threshold: 0.4 }] });
  t.equal(edited.statusCode, 200);
  t.equal(edited.json().questions[0].threshold, 0.4);

  const asFinal = { ...check, context: '<Outlet>', questions: [rating] };
  t.equal((await selectCheck(null)).statusCode, 200);
  t.equal((await savePrompt(asFinal)).statusCode, 200);
  t.equal((await select(30)).statusCode, 200);
  const both = await selectCheck(30);
  t.equal(both.statusCode, 400);
  t.equal((await select(null)).statusCode, 200);
  t.equal((await savePrompt(check)).statusCode, 200);
  t.equal((await selectCheck(30)).statusCode, 200);
  const refused = await select(30);
  t.equal(refused.statusCode, 400);
  t.match(refused.json().error, /It is the Description Check Prompt\. Deselect it in Pipeline first\./);
  t.match(await pipeline(), { finalScorePromptId: null, descriptionCheckPromptId: 30, descriptionCounts: Object });
  t.equal((await selectCheck(null)).statusCode, 200);
  t.equal((await savePrompt({ ...check, archived: true })).statusCode, 200);
});
