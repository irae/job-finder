// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { encodeJobId } from '../../../ui/job-id.ts';
import { mountApp, stubFetch } from './helpers.ts';

const jobs = ['https://example.com/a?x=1', 'https://example.com/ü/b', 'https://example.com/c'].map((url, i) => ({
  id: encodeJobId(url), url, title: `Job ${i + 1}`, company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z', postedAt: null, starred: false,
}));
const detail = (index: number) => ({
  job: { ...jobs[index]!, description: 'Text', descriptionMarkdown: false, locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null },
  previous: jobs[index - 1]?.id ?? null, next: jobs[index + 1]?.id ?? null, hidden: false, judgments: [],
});

afterEach(() => vi.unstubAllGlobals());

test('the root redirects to the Inbox', async () => {
  stubFetch({ '/api/jobs': { jobs } });
  const { router, wrapper } = await mountApp('/');
  expect(router.currentRoute.value.path).toBe('/inbox');
  expect(wrapper.find('h1').text()).toBe('Inbox');
});

test('every list view lists all Jobs', async () => {
  stubFetch({ '/api/jobs': { jobs } });
  for (const view of ['inbox', 'unread', 'starred', 'archived']) {
    const { wrapper } = await mountApp(`/${view}`);
    expect(wrapper.findAll('a.detail-link').map(link => link.text())).toEqual(['Job 1', 'Job 2', 'Job 3']);
  }
});

test('unknown paths, including the old Jobs routes, show Page not found with an Inbox link', async () => {
  stubFetch({});
  for (const path of ['/nope', '/jobs', '/job?url=x']) {
    const { wrapper, router } = await mountApp(path);
    expect(wrapper.find('h1').text()).toBe('Page not found');
    await wrapper.find('a').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/inbox');
  }
});

test('Profile shows a placeholder', async () => {
  stubFetch({});
  const { wrapper } = await mountApp('/profile');
  expect(wrapper.find('h1').text()).toBe('Profile');
});

test('detail is reached from the list, Next and Previous stay in the view, Back returns to it', async () => {
  const calls = stubFetch({ '/api/jobs': { jobs }, '/api/job?id=': () => detail(0) });
  const { wrapper, router } = await mountApp('/starred');
  await wrapper.findAll('a.detail-link')[0]!.trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe(`/starred/${jobs[0]!.id}`);
  expect(calls.at(-1)!.url).toBe(`/api/job?id=${jobs[0]!.id}`);
  expect(wrapper.find('h1').text()).toBe('Job 1');

  const links = wrapper.findAll('.detail-navigation a');
  expect(links.map(link => link.text())).toEqual(['Next']);
  expect(links[0]!.attributes('href')).toBe(`/starred/${jobs[1]!.id}`);

  await wrapper.find('a.back-link').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/starred');
  expect(wrapper.find('h1').text()).toBe('Starred');
});

test('an unknown jobId says the Job was not found', async () => {
  stubFetch({});
  const { wrapper } = await mountApp('/inbox/AAAA');
  expect(wrapper.text()).toContain('Job not found');
});

test('Hide deal breakers stays in the view URL and reaches the API', async () => {
  const calls = stubFetch({ '/api/jobs': { jobs } });
  const { wrapper, router } = await mountApp('/inbox');
  await wrapper.find('.jobs-filter input').setValue(true);
  await flushPromises();
  expect(router.currentRoute.value.fullPath).toBe('/inbox?hideDealBreakers=true');
  expect(calls.at(-1)!.url).toBe('/api/jobs?hideDealBreakers=true');
  expect(wrapper.find('a.detail-link').attributes('href')).toBe(`/inbox/${jobs[0]!.id}?hideDealBreakers=true`);
});

test('the sidebar marks the current view', async () => {
  stubFetch({ '/api/jobs': { jobs } });
  const { wrapper } = await mountApp(`/unread/${jobs[0]!.id}`);
  const current = wrapper.findAll('nav a').filter(link => link.attributes('aria-current') === 'page');
  expect(current.map(link => link.text())).toEqual(['Unread']);
});
