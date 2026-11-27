// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const rating = { id: 1, kind: 'score' as const, instructions: 'Overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Poor', description: '' }, { id: 2, name: 'Great', description: '' }] };
const base = { summary: '', archived: false, enabled: false, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z' };
const final = { ...base, id: 10, title: 'Final', context: '<Outlet>', questions: [rating] };
const other = { ...base, id: 11, title: 'Weighted', context: 'Weigh <Outlet>', questions: [rating] };
const ineligible = [
  { ...base, id: 12, title: 'Archived', context: '<Outlet>', questions: [rating], archived: true },
  { ...base, id: 13, title: 'In use', context: '<Job> <Outlet>', questions: [rating], enabled: true },
  { ...base, id: 14, title: 'No outlet', context: '<Job>', questions: [rating] },
  { ...base, id: 15, title: 'Empty', context: '<Outlet>', questions: [] },
  { ...base, id: 16, title: 'Yes / No', context: '<Outlet>', questions: [{ ...rating, kind: 'noul' as const }] },
];

test('the Pipeline sits under Tuning between Judgment and Runs and lists None plus eligible Prompts only', async () => {
  stubFetch({ '/api/prompts': [final, other, ...ineligible], '/api/pipeline': { finalScorePromptId: 10 } });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.find('h1').text()).toBe('Pipeline');
  const current = wrapper.get('nav a[aria-current="page"]');
  expect(current.text()).toBe('Pipeline');
  expect(current.attributes('href')).toBe('/pipeline');
  const select = wrapper.get<HTMLSelectElement>('select');
  expect(select.findAll('option').map(option => option.text())).toEqual(['None', 'Final', 'Weighted']);
  expect(select.element.value).toBe('10');
  expect(wrapper.text()).not.toContain('No Prompts can be the Final Score Prompt');
});

test('the Pipeline saves and clears the selection and shows server errors', async () => {
  const calls = stubFetch({
    '/api/prompts': [final, other],
    '/api/pipeline': (init?: RequestInit) => {
      if (!init?.body) return { finalScorePromptId: null };
      const { finalScorePromptId } = JSON.parse(init.body as string);
      return finalScorePromptId === 11 ? new Response(JSON.stringify({ error: 'This Prompt cannot be the Final Score Prompt: Insert the Outlet pill.' }), { status: 400 })
        : { finalScorePromptId };
    },
  });
  const { wrapper } = await mountApp('/pipeline');
  const select = wrapper.get<HTMLSelectElement>('select');
  await select.setValue('10');
  await flushPromises();
  expect(JSON.parse(calls.at(-1)!.init!.body as string)).toEqual({ finalScorePromptId: 10 });
  expect(wrapper.find('.toast').text()).toContain('Final Score Prompt set to Final.');
  await select.setValue('');
  await flushPromises();
  expect(JSON.parse(calls.at(-1)!.init!.body as string)).toEqual({ finalScorePromptId: null });
  expect(wrapper.find('.toast').text()).toContain('Final Score Prompt cleared.');
  await select.setValue('11');
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toBe('This Prompt cannot be the Final Score Prompt: Insert the Outlet pill.');
  expect(select.element.value).toBe('');
});

test('the Pipeline explains eligibility and links to Judgment when no Prompt is eligible', async () => {
  stubFetch({ '/api/prompts': ineligible, '/api/pipeline': { finalScorePromptId: null } });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('select').findAll('option').map(option => option.text())).toEqual(['None']);
  expect(wrapper.text()).toContain('No Prompts can be the Final Score Prompt yet.');
  expect(wrapper.get('.summary a').attributes('href')).toBe('/judgment');
});
