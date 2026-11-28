// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { encodeJobId } from '../../../ui/job-id.ts';
import { mountApp, stubFetch } from './helpers.ts';

const jobs = ['https://example.com/a?x=1', 'https://example.com/ü/b', 'https://example.com/c'].map((url, i) => ({
  id: encodeJobId(url), url, title: `Job ${i + 1}`, company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z', postedAt: null, locations: [], remote: null, hybrid: null, salary: null, state: null, incomplete: false, finalScore: null, finalScoreStale: false, lastJudged: null, starred: false, read: true, archived: false, judgments: [],
}));
const detail = (index: number) => ({
  job: { ...jobs[index]!, description: 'Text', state: null, locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null },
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
  for (const view of ['inbox', 'unread', 'starred', 'applied', 'archived']) {
    const { wrapper } = await mountApp(`/${view}`);
    expect(wrapper.findAll('.job-row .job-title a').map(link => link.text())).toEqual(['Job 1', 'Job 2', 'Job 3']);
  }
});

test('the Applied view shows its empty state when no Jobs are Applied', async () => {
  stubFetch({ '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/applied');
  expect(wrapper.find('.panel-message').text()).toContain('No Jobs match these filters.');
  expect(wrapper.find('.panel-message').text()).toContain('Turn on Show jobs with incomplete data in the Filters popup.');
  expect(wrapper.find('.panel-message').text()).toContain('Mark a Job Applied from its detail page to add it here.');
});

test('/help/browser-agent renders the setup guide with skill path, instance URL, pairing code, and apply flow', async () => {
  stubFetch({ '/api/jobs/counts': {} });
  const { wrapper } = await mountApp('/help/browser-agent');
  expect(wrapper.find('h1').text()).toContain('Browser Agent');
  const text = wrapper.text();
  expect(text).toContain('skills/job-finder-apply');
  expect(text).toContain(window.location.origin);
  expect(text).toContain('6-digit');
  expect(text).toContain('Once connected');
  expect(text).toContain('Applied');
  expect(text).not.toContain('playwright-cli');
  expect(text).not.toContain('vercel-labs/agent-browser');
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


test('detail is reached from the list, Next and Previous stay in the view, the breadcrumb returns to it', async () => {
  localStorage.setItem('jobs-starred', JSON.stringify({ incomplete: true, sort: 'rating' }));
  const calls = stubFetch({ '/api/jobs': { jobs }, [`/api/jobs/${jobs[0]!.id}?`]: () => detail(0) });
  const { wrapper, router } = await mountApp('/starred');
  await wrapper.findAll('.job-row .job-title a')[0]!.trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe(`/starred/${jobs[0]!.id}`);
  expect(calls.find(call => call.url.startsWith(`/api/jobs/${jobs[0]!.id}?`))!.url).toBe(`/api/jobs/${jobs[0]!.id}?view=starred&incomplete=true&sort=rating`);
  expect(wrapper.find('h1').text()).toBe('Starred / Job 1');

  const links = wrapper.findAll('.detail-actions a.act');
  expect(links.map(link => link.text())).toEqual(['Next']);
  expect(links[0]!.attributes('href')).toBe(`/starred/${jobs[1]!.id}`);

  await wrapper.find('h1 a.crumb').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/starred');
  expect(wrapper.find('h1').text()).toBe('Starred');
});

test('an unknown jobId says the Job was not found', async () => {
  stubFetch({});
  const { wrapper } = await mountApp('/inbox/AAAA');
  expect(wrapper.text()).toContain('Job not found');
});

test('the sidebar marks the current view', async () => {
  stubFetch({ '/api/jobs': { jobs } });
  const { wrapper } = await mountApp(`/unread/${jobs[0]!.id}`);
  const current = wrapper.findAll('nav a').filter(link => link.attributes('aria-current') === 'page');
  expect(current.map(link => link.text())).toEqual(['Unread']);
});


test('cross-view detail navigation with the same Job ignores the late old view response', async () => {
  const id = jobs[0]!.id;
  let finish!: (value: unknown) => void;
  stubFetch({
    '/api/jobs/counts': {},
    [`/api/jobs/${id}?view=inbox`]: () => new Promise(resolve => { finish = resolve; }),
    [`/api/jobs/${id}?view=starred`]: { ...detail(0), previous: jobs[2]!.id, next: null },
  });
  const { wrapper, router } = await mountApp(`/inbox/${id}`);
  expect(wrapper.text()).toContain('Loading Job');
  await router.push(`/starred/${id}`);
  await flushPromises();
  const previous = () => wrapper.find('.detail-actions a.act').attributes('href');
  expect(previous()).toBe(`/starred/${jobs[2]!.id}`);
  finish({ ...detail(0), hidden: true });
  await flushPromises();
  expect(previous()).toBe(`/starred/${jobs[2]!.id}`);
  expect(wrapper.text()).not.toContain('Opened directly');
});

test('a late list response cannot replace the active view', async () => {
  let finish!: (value: unknown) => void;
  stubFetch({
    '/api/jobs/counts': {},
    '/api/jobs?view=inbox': () => new Promise(resolve => { finish = resolve; }),
    '/api/jobs?view=starred': { jobs: [jobs[1]] },
  });
  const { wrapper, router } = await mountApp('/inbox');
  await router.push('/starred');
  await flushPromises();
  expect(wrapper.find('.job-row .job-title a').text()).toBe('Job 2');
  finish({ jobs: [jobs[0]] });
  await flushPromises();
  expect(wrapper.find('.job-row .job-title a').text()).toBe('Job 2');
});
