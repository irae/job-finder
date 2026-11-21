// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import AnswerList from '../../../ui/AnswerList.vue';
import AppLayout from '../../../ui/AppLayout.vue';
import JudgmentPage from '../../../ui/JudgmentPage.vue';
import ProfilePage from '../../../ui/ProfilePage.vue';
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

const profile = { files: ['new.md', 'old/profile1.md'], selected: 'new.md', content: '# Jane Doe\n\nEngineer' };

test('ProfilePage shows the selected Profile as rendered Markdown with its path and a note, and no editor', async () => {
  stubFetch({ '/api/profile': profile });
  const { wrapper } = await mountApp('/profile');
  expect(wrapper.find('h1').text()).toBe('Profile');
  expect(wrapper.find('.profile-path').text()).toBe('new.md');
  expect(wrapper.find('.profile-content h1').text()).toBe('Jane Doe');
  expect(wrapper.findAll('select option').map(option => option.text())).toEqual(['new.md', 'old/profile1.md']);
  expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('new.md');
  expect(wrapper.text()).toContain('Stale');
  expect(wrapper.find('textarea').exists()).toBe(false);
  expect(wrapper.find('button').exists()).toBe(false);
});

test('ProfilePage switches Profile on selection without asking', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/profile/selected': () => ({ ...profile, selected: 'old/profile1.md', content: 'Old résumé' }),
    '/api/profile': profile,
  });
  const { wrapper } = await mountApp('/profile');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  const put = calls.find(call => call.init?.method === 'PUT')!;
  expect(put.url).toBe('/api/profile/selected');
  expect(JSON.parse(put.init!.body as string)).toEqual({ path: 'old/profile1.md' });
  expect(wrapper.find('.profile-path').text()).toBe('old/profile1.md');
  expect(wrapper.find('.profile-content').text()).toBe('Old résumé');
  expect(confirm).not.toHaveBeenCalled();
});

test('ProfilePage says when there is no Profile file and when loading fails', async () => {
  stubFetch({ '/api/profile': { files: [], selected: null, content: null } });
  expect((await mountApp('/profile')).wrapper.text()).toContain('No Profile files');
  stubFetch({});
  expect((await mountApp('/profile')).wrapper.text()).toContain('Could not load the Profile');
});

test('ProfilePage keeps the current Profile and reports a refused selection', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method === 'PUT'
    ? new Response(JSON.stringify({ error: 'Choose a Markdown file in the Profile folder' }), { status: 400 })
    : new Response(JSON.stringify(profile), { status: 200 })));
  const { wrapper } = await mountApp('/profile');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  expect(wrapper.text()).toContain('Choose a Markdown file in the Profile folder');
  expect(wrapper.find('.profile-path').text()).toBe('new.md');
});
