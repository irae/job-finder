// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import JobRow from '../../../ui/JobRow.vue';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const rating = { id: 1, kind: 'score' as const, instructions: 'Overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Poor', description: '' }, { id: 2, name: 'Great', description: '' }] };
const base = { summary: '', archived: false, enabled: false, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z' };
const final = { ...base, id: 10, title: 'Final', context: 'Weigh <Outlet>', questions: [rating] };
const scratch = { ...base, id: 11, title: 'Scratch', context: 'Candidate only', questions: [{ ...rating, id: 2 }] };
const button = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper'], text: string) =>
  wrapper.findAll('button').find(item => item.text() === text)!;

function stub(finalScorePromptId: number | null) {
  return stubFetch({
    '/api/prompts/': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [final, scratch],
    '/api/pipeline': { finalScorePromptId },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
}

test('JudgmentPage tags the Final Score Prompt and guards Archive and non-Rating questions', async () => {
  stub(10);
  const { wrapper } = await mountApp('/judgment');
  const records = wrapper.findAll('.jpx2-record');
  expect(records[0]!.get('.jpx2-record-tag').text()).toBe('Final Score');
  expect(records[1]!.find('.jpx2-record-tag').exists()).toBe(false);
  await records[0]!.trigger('click');
  expect(wrapper.get('.jpx2-final-help').text()).toContain('unbind it in Pipeline');
  expect(wrapper.find('input[role="switch"]').exists()).toBe(false);
  expect(button(wrapper, 'Archive Prompt').attributes('disabled')).toBeDefined();
  const kinds = wrapper.get<HTMLSelectElement>('#jpx2-add-kind');
  expect(kinds.element.value).toBe('score');
  expect(kinds.findAll('option').filter(option => (option.element as HTMLOptionElement).disabled).map(option => option.text()))
    .toEqual(['Yes / No', 'Single choice']);
  await button(wrapper, 'Edit Markdown').trigger('click');
  await wrapper.get('[aria-label="Context template Markdown"]').setValue('No outlet');
  expect(wrapper.get('.jpx2-run-issues').text()).toContain('Insert the Outlet pill.');
  expect(button(wrapper, 'Save Prompt').attributes('disabled')).toBeDefined();
  await wrapper.get('[aria-label="Context template Markdown"]').setValue('Still <Outlet>');
  await wrapper.get('input[placeholder="Name this Prompt"]').setValue('Final v2');
  expect(button(wrapper, 'Save Prompt').attributes('disabled')).toBeUndefined();
});

test('JudgmentPage lets a Prompt without Job or Outlet be ready to try while not in use', async () => {
  stub(null);
  const { wrapper } = await mountApp('/judgment');
  await wrapper.findAll('.jpx2-record')[1]!.trigger('click');
  expect(wrapper.find('.jpx2-final-tag').exists()).toBe(false);
  expect(wrapper.get('.jpx2-state').text()).toBe('Ready to try');
  expect(wrapper.text()).not.toContain('Insert the Job pill.');
  expect(wrapper.get('.jpx2-context-tools').text()).toContain('+ Outlet');
  expect(wrapper.text()).toContain('Job is required to use a Prompt in the Pipeline.');
  expect(button(wrapper, 'Archive Prompt').attributes('disabled')).toBeUndefined();
  await flushPromises();
});

test('JudgmentPage blocks breaking edits on a saved Prompt bound in the Pipeline', async () => {
  stubFetch({
    '/api/prompts/': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [{ ...scratch, context: '<Job>' }],
    '/api/pipeline': { finalScorePromptId: null, inUsePromptIds: [11] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  await button(wrapper, 'Edit Markdown').trigger('click');
  await wrapper.get('[aria-label="Context template Markdown"]').setValue('<Job> <Outlet>');
  expect(wrapper.get('.jpx2-run-issues').text()).toContain('Remove the Outlet pill to use in the Pipeline.');
  expect(button(wrapper, 'Save Prompt').attributes('disabled')).toBeDefined();
});

const previewJob = { url: 'https://example.com/e', title: 'E', company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null };
const score = (id: number, score: number) => ({ status: 'Answered', model: 'jev-test', state: 'Expanded', questions: {},
  evaluatedAt: '2026-01-02T00:00:00.000Z', answers: { [id]: { type: 'score', score, confidence: 1, legend: { 0: 'Poor', 1: 'Great' }, probabilities: { 0: 1 - score, 1: score } } } });
const detail = (job: object, outcomes: Record<string, { status: string }>) => ({
  job: { ...job, description: null, minYearsExp: null, maxYearsExp: null }, previous: null, next: null, hidden: false, position: 1, total: 1, judgments: [],
  debug: { description: null, intake: { result: null, migrated: false, judgment: null }, page: { result: null, migrated: false, judgment: null }, jobPage: null, finalScore: null,
    pipelineAttempt: { startedAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T00:01:00.000Z', stopped: false, outcomes } },
});

test.each([10, null])('Preview Pipeline shows stored score and stale fallback state (Final Score Prompt: %s)', async finalScorePromptId => {
  const source = { ...scratch, context: '<Job>', enabled: false };
  const job = { ...previewJob, id: 'id-e', read: true, starred: false, archived: false, applied: null, appliedAt: null,
    applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, lastSeen: '', state: null, incomplete: false, stopped: false,
    finalScore: 100, finalScoreStale: true, lastJudged: null, judgments: [{ promptId: source.id, state: 'Answered',
      answer: score(2, 1), evaluatedAt: '2026-01-02T00:00:00.000Z' }] };
  stubFetch({
    '/api/prompts': [final, source],
    '/api/pipeline': { finalScorePromptId, inUsePromptIds: [source.id] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'not-run', jobs: [previewJob] },
    '/api/judgment/preview-pipeline': { job, pipelineAttempt: { outcomes: { scoring: { status: 'finished' } } } },
    '/api/jobs/id-e?view=judgment&incomplete=true': detail(job, { scoring: { status: 'finished' } }),
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!.setValue(true);
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  const row = wrapper.getComponent(JobRow);
  expect(row.props('job').incomplete).toBe(false);
  expect(row.get('.score-num').text()).toBe('Final Score 100');
  expect(row.get('.score-label').text()).toBe('stale');
});

test('Preview Pipeline shows the Final Score and each persisted graph outcome', async () => {
  const upstream = { ...base, id: 12, title: 'Upstream', context: '<Job>', enabled: false, questions: [{ ...rating, id: 3, instructions: 'Pay?' }] };
  const job = { ...previewJob, id: 'id-e', read: true, starred: false, archived: false, applied: null, appliedAt: null,
    applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, lastSeen: '', state: null, incomplete: false, stopped: false,
    finalScore: 100, finalScoreStale: false, lastJudged: null,
    judgments: [{ promptId: 12, state: 'Answered', answer: score(3, 1), evaluatedAt: '2026-01-02T00:00:00.000Z' },
      { promptId: 10, state: 'Answered', answer: score(1, 1), evaluatedAt: '2026-01-02T00:00:00.000Z' }] };
  const calls = stubFetch({
    '/api/prompts': [final, scratch, upstream],
    '/api/pipeline': { finalScorePromptId: 10, inUsePromptIds: [12] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'not-run', jobs: [previewJob] },
    '/api/judgment/preview-pipeline': { job, pipelineAttempt: { outcomes: { scoring: { status: 'finished' }, 'final-score': { status: 'finished' } } } },
    '/api/jobs/id-e?view=judgment&incomplete=true': detail(job, { scoring: { status: 'finished' }, 'final-score': { status: 'finished' } }),
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!.setValue(true);
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.url === '/api/judgment/preview-pipeline')!.init!.body as string)).toEqual({ group: 'not-run', jobUrl: job.url });
  expect(wrapper.get('.jpx2-result .score-num').text()).toBe('Final Score 100');
  await wrapper.get('.jpx2-result [data-mode="debug"]').trigger('click');
  expect(wrapper.get('.jpx2-result').text()).toContain('final-score · finished');
});
