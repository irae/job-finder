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
