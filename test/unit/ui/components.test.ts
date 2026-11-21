// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import AnswerList from '../../../ui/AnswerList.vue';
import AppLayout from '../../../ui/AppLayout.vue';
import JudgmentPage from '../../../ui/JudgmentPage.vue';
import PageHeader from '../../../ui/PageHeader.vue';
import { createAppRouter } from '../../../ui/router.ts';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', yes: '', no: '', dealBreaker: true, threshold: 0.5, criteria: [] };
const prompt = {
  id: 7, title: 'Remote check', summary: 'Only remote', context: '<Job>', questions: [question],
  archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
};

test('PageHeader shows its title and summary', () => {
  const wrapper = mount(PageHeader, { props: { title: 'Inbox' }, slots: { default: '3 Jobs' } });
  expect(wrapper.find('h1').text()).toBe('Inbox');
  expect(wrapper.text()).toContain('3 Jobs');
});

test('AppLayout shows navigation, the page content, and the count on the current view', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const wrapper = mount(AppLayout, { props: { count: 4 }, slots: { default: '<p>Page body</p>' }, global: { plugins: [router] } });
  expect(wrapper.text()).toContain('Page body');
  expect(wrapper.findAll('nav a').map(link => link.text().replace(/\s*\d+$/, ''))).toEqual(['Inbox', 'Unread', 'Starred', 'Archived', 'Profile', 'Judgment']);
  expect(wrapper.find('nav a[aria-current="page"]').text()).toContain('4');
});

test('AnswerList shows each answer, its detail and the deal breaker flag', () => {
  const wrapper = mount(AnswerList, { props: { rows: [
    { question, result: { kind: 'noul', yes: false }, dealBreaker: true, detail: '0.12' },
    { question: { ...question, id: 2, instructions: 'Is it fun?', dealBreaker: false }, result: { kind: 'noul', yes: true }, dealBreaker: false, detail: '0.90' },
  ] as never } });
  const items = wrapper.findAll('li');
  expect(items).toHaveLength(2);
  expect(items[0]!.text()).toContain('Is it remote?');
  expect(items[0]!.text()).toContain('no · 0.12');
  expect(items[0]!.text()).toContain('Deal breaker');
  expect(items[1]!.text()).toContain('yes · 0.90');
  expect(items[1]!.text()).not.toContain('Deal breaker');
});

test('JudgmentPage lists the Prompt library and opens a Prompt in the editor', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/samples': { source: 'examples', jobs: [{ url: 'https://example.com/a', title: 'Sample', company: 'Example' }] },
    '/api/judgment/preview/answer': null,
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.find('h1').text()).toBe('Judgment');
  expect(wrapper.find('.jpx2-record-title').text()).toBe('Remote check');
  expect(wrapper.text()).toContain('1 Prompt in use in the Inbox');
  expect((wrapper.find('input[placeholder="Name this Prompt"]').element as HTMLInputElement).value).toBe('Remote check');
});

test('JudgmentPage says when the Prompt library cannot load', async () => {
  stubFetch({});
  const router = createAppRouter(createMemoryHistory());
  await router.push('/judgment');
  const wrapper = mount(JudgmentPage, { global: { plugins: [router] } });
  await flushPromises();
  expect(wrapper.text()).toContain('Could not load the Prompt library');
});

const jobUrl = 'https://example.com/jobs/1';
const detail = (job: object, judgments: object[]) => ({
  job: {
    id: 'aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE', url: jobUrl, title: 'Engineer', company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z',
    postedAt: null, starred: false, description: '## About\n\nBuild things', state: null, locations: [], remote: null, hybrid: null,
    salary: null, minYearsExp: null, maxYearsExp: null, ...job,
  },
  previous: null, next: null, hidden: false, judgments,
});
const answered = (answers: object) => ({ status: 'Answered', model: 'jev-test', answers });
const second = { ...prompt, id: 8, title: 'Seniority', questions: [
  { ...question, id: 3, instructions: 'Is it senior?', dealBreaker: false },
  { ...question, id: 4, instructions: 'Is it lead?', dealBreaker: false },
] };
const third = { ...prompt, id: 9, title: 'Fresh', questions: [{ ...question, id: 5, instructions: 'Is it new?' }] };

test('JobDetailPage leads with the Job Judgment as one flat Question list, Stale answers dimmed', async () => {
  stubFetch({ '/api/job?id=': detail({}, [
    { prompt, state: 'Answered', answer: answered({ 1: { type: 'noul', noul: 0.1 } }), evaluatedAt: '2026-01-02T00:00:00.000Z' },
    { prompt: second, state: 'Stale', answer: answered({ 3: { type: 'noul', noul: 0.9 } }), evaluatedAt: '2026-01-01T00:00:00.000Z' },
    { prompt: third, state: 'Not judged', answer: null, evaluatedAt: null },
  ]) });
  const { wrapper } = await mountApp('/inbox/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE');
  const panels = wrapper.findAll('section.panel h2').map(heading => heading.text());
  expect(panels[0]).toBe('judgment');
  expect(panels.indexOf('description')).toBeGreaterThan(0);
  expect(wrapper.text()).not.toContain('Remote check');
  expect(wrapper.text()).not.toContain('Seniority');
  const lines = wrapper.findAll('.judgment-lines li');
  expect(lines.map(line => line.find('.judgment-question').text())).toEqual(['Is it remote?', 'Is it senior?', 'Is it lead?', 'Is it new?']);
  expect(lines[0]!.text()).toContain('no · 0.10');
  expect(lines[0]!.text()).toContain('Deal breaker');
  expect(lines[0]!.classes()).not.toContain('is-stale');
  expect(lines[1]!.classes()).toContain('is-stale');
  expect(lines[1]!.text()).toContain('yes · 0.90');
  expect(lines[1]!.text()).toContain('Stale');
  expect(lines[2]!.classes()).toContain('is-stale');
  expect(lines[2]!.text()).toContain('not asked in this version');
  expect(lines[3]!.text()).toContain('Not judged');
  expect(wrapper.find('.description-text h2').text()).toBe('About');
});

test('JobDetailPage says in one line when a Job is Not fetched or Invalid', async () => {
  for (const [state, text] of [['Not fetched', 'Not fetched · '], ['Invalid', 'Invalid · ']] as const) {
    stubFetch({ '/api/job?id=': detail({ state, description: null }, [{ prompt, state, answer: null, evaluatedAt: null }]) });
    const { wrapper } = await mountApp('/starred/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE');
    expect(wrapper.find('.judgment-lines').exists()).toBe(false);
    expect(wrapper.find('.judgment-unusable').text()).toContain(text);
    expect(wrapper.text()).not.toContain('Is it remote?');
  }
});

test('JudgmentPage shows why the server refused Use in Inbox and leaves the switch off', async () => {
  const unused = { ...prompt, enabled: false, context: 'No pill' };
  stubFetch({
    '/api/prompts/7': new Response(JSON.stringify({ error: 'Fix these issues before using this Prompt in the Inbox: Insert the Job pill.' }), { status: 400 }),
    '/api/prompts': [unused],
    '/api/judgment/samples': { source: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const toggle = wrapper.find('input[role="switch"]');
  await toggle.setValue(true);
  await flushPromises();
  expect(wrapper.find('.jpx2-notice').text()).toBe('Fix these issues before using this Prompt in the Inbox: Insert the Job pill.');
  expect((toggle.element as HTMLInputElement).checked).toBe(false);
  expect(wrapper.text()).toContain('No Prompts enabled in the Inbox');
});

test('JudgmentPage shows a failed JEV call loudly', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/samples': { source: 'examples', jobs: [{ url: 'https://example.com/a', title: 'Sample', company: 'Example' }] },
    '/api/judgment/preview/answer': null,
    '/api/judgment/preview': { status: 'Failed', reason: 'JEV timed out.' },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.find('.jpx2-result [role="alert"]').text()).toBe('JEV call failed · JEV timed out. Nothing was saved; run the preview again to retry.');
});
