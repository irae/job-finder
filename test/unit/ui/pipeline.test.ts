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

test('the Pipeline shows a connection error instead of empty selects and retries loading', async () => {
  let available = false;
  const calls = stubFetch({
    '/api/prompts': () => available ? [final] : Promise.reject(new TypeError('Failed to fetch')),
    '/api/pipeline': () => available ? { finalScorePromptId: 10 } : Promise.reject(new TypeError('Failed to fetch')),
  });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('[role="alert"]').text()).toContain('Couldn’t load Pipeline. Make sure the Job Finder server is running, then try again.');
  expect(wrapper.find('select').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('No Prompts can be the Final Score Prompt yet.');
  available = true;
  await wrapper.findAll('button').find(button => button.text() === 'Try again')!.trigger('click');
  await flushPromises();
  expect(wrapper.find('select').exists()).toBe(true);
  expect(wrapper.find('select').element.value).toBe('10');
  expect(calls.filter(call => call.url === '/api/pipeline')).toHaveLength(2);
});

test('the Pipeline shows a connection error when a successful response has an unreadable body', async () => {
  let readable = false;
  const calls = stubFetch({
    '/api/prompts': [final],
    '/api/pipeline': () => readable ? { finalScorePromptId: 10 } : new Response('{', { status: 200 }),
  });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('[role="alert"]').text()).toContain('Couldn’t load Pipeline. Make sure the Job Finder server is running, then try again.');
  expect(wrapper.find('select').exists()).toBe(false);
  readable = true;
  await wrapper.findAll('button').find(button => button.text() === 'Try again')!.trigger('click');
  await flushPromises();
  expect(wrapper.find('select').element.value).toBe('10');
  expect(calls.filter(call => call.url === '/api/pipeline')).toHaveLength(2);
});

test('the Pipeline explains eligibility and links to Judgment when no Prompt is eligible', async () => {
  stubFetch({ '/api/prompts': ineligible, '/api/pipeline': { finalScorePromptId: null } });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('select').findAll('option').map(option => option.text())).toEqual(['None']);
  expect(wrapper.text()).toContain('No Prompts can be the Final Score Prompt yet.');
  expect(wrapper.get('.summary a').attributes('href')).toBe('/judgment');
});

const yesNo = { id: 2, kind: 'noul' as const, instructions: 'Complete description?', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
const check = { ...base, id: 20, title: 'Real posting', context: '<Job> <JobMetadata>', questions: [yesNo] };
const notCheck = [
  { ...base, id: 21, title: 'Uses Profile', context: '<Job> <Profile>', questions: [yesNo] },
  { ...base, id: 22, title: 'Two questions', context: '<Job>', questions: [yesNo, { ...yesNo, id: 3 }] },
  { ...base, id: 23, title: 'In use check', context: '<Job>', questions: [yesNo], enabled: true },
];

test('the Pipeline lists None plus eligible Description Check Prompts next to the Final Score select and saves the choice', async () => {
  const calls = stubFetch({
    '/api/prompts': [final, check, ...notCheck],
    '/api/pipeline': (init?: RequestInit) => init?.body
      ? { finalScorePromptId: 10, descriptionCheckPromptId: JSON.parse(init.body as string).descriptionCheckPromptId }
      : { finalScorePromptId: 10, descriptionCheckPromptId: null },
  });
  const { wrapper } = await mountApp('/pipeline');
  const select = wrapper.get<HTMLSelectElement>('select[aria-label="Description Check Prompt"]');
  expect(select.findAll('option').map(option => option.text())).toEqual(['None', 'Real posting']);
  expect(select.element.value).toBe('');
  expect(wrapper.text()).not.toContain('No Prompts can be the Description Check Prompt');
  await select.setValue('20');
  await flushPromises();
  expect(JSON.parse(calls.at(-1)!.init!.body as string)).toEqual({ descriptionCheckPromptId: 20 });
  expect(wrapper.find('.toast').text()).toContain('Description Check Prompt set to Real posting.');
  expect(select.element.value).toBe('20');
  expect(wrapper.get<HTMLSelectElement>('select[aria-label="Final Score Prompt"]').element.value).toBe('10');
  await select.setValue('');
  await flushPromises();
  expect(JSON.parse(calls.at(-1)!.init!.body as string)).toEqual({ descriptionCheckPromptId: null });
  expect(wrapper.find('.toast').text()).toContain('Description Check Prompt cleared.');
});

test('the Pipeline explains Description Check eligibility and links to Judgment when no Prompt is eligible', async () => {
  stubFetch({ '/api/prompts': [final, ...notCheck], '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: null } });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('select[aria-label="Description Check Prompt"]').findAll('option').map(option => option.text())).toEqual(['None']);
  const help = wrapper.get('#description-check-empty');
  expect(help.text()).toContain('No Prompts can be the Description Check Prompt yet.');
  expect(help.get('a').attributes('href')).toBe('/judgment');
});

test('the Pipeline shows the four Description Check counts and refreshes them after each change', async () => {
  const counts = (passedFromIntake: number, unchecked: number) => ({ passedFromIntake, passedFromJobPage: 2, invalid: 1, unchecked });
  stubFetch({
    '/api/prompts': [check],
    '/api/pipeline': (init?: RequestInit) => init?.body
      ? { finalScorePromptId: null, descriptionCheckPromptId: 20, descriptionCounts: counts(5, 0) }
      : { finalScorePromptId: null, descriptionCheckPromptId: null, descriptionCounts: counts(0, 5) },
  });
  const { wrapper } = await mountApp('/pipeline');
  const shown = () => wrapper.findAll('.description-counts li').map(item => item.text());
  expect(shown()).toEqual(['0 passed from Intake', '2 passed from Job Page', '1 Invalid', '5 Unchecked']);
  const html = wrapper.html();
  expect(html.indexOf('description-counts')).toBeGreaterThan(html.indexOf('aria-label="Description Check Prompt"'));
  await wrapper.get('select[aria-label="Description Check Prompt"]').setValue('20');
  await flushPromises();
  expect(shown()).toEqual(['5 passed from Intake', '2 passed from Job Page', '1 Invalid', '0 Unchecked']);
});
