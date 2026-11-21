// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { encodeJobId } from '../../../ui/job-id.ts';
import { toast } from '../../../ui/triage.ts';
import { mountApp, stubFetch } from './helpers.ts';

const url = 'https://example.com/jobs/1';
const id = encodeJobId(url);
const job = (flags: object = {}) => ({
  id, url, title: 'Engineer', company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z', postedAt: null,
  starred: false, read: false, archived: false, judgments: [], ...flags,
});
const detail = (flags: object = {}) => ({
  job: { ...job(flags), description: 'Text', state: null, locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null },
  previous: null, next: null, hidden: false, judgments: [],
});
const counts = { inbox: 7, unread: 5, starred: 2, archived: 1 };
const puts = (calls: { url: string; init?: RequestInit }[]) =>
  calls.filter(call => call.init?.method === 'PUT').map(call => ({ url: call.url, body: JSON.parse(call.init!.body as string) }));

afterEach(() => { vi.unstubAllGlobals(); toast.value = null; });

test('the sidebar groups Triage with a count per view and Tuning with Runs dimmed and disabled', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  const groups = wrapper.findAll('nav .nav-group');
  expect(groups.map(group => group.find('.nav-label').text())).toEqual(['Triage', 'Tuning']);
  expect(groups[0]!.findAll('a').map(link => link.text())).toEqual(['Inbox 7', 'Unread 5', 'Starred 2', 'Archived 1']);
  expect(groups[1]!.findAll('a').map(link => link.text())).toEqual(['Profile', 'Judgment']);
  const runs = groups[1]!.find('[aria-disabled="true"]');
  expect(runs.text()).toBe('Runs');
  expect(runs.element.tagName).not.toBe('A');
});

test('Archive takes the Job out of the list and an Undo toast puts it back', async () => {
  let archived = false;
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': () => ({ jobs: archived ? [] : [job()] }),
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => { archived = JSON.parse(init!.body as string).archived; return { id, starred: false, read: false, archived }; },
  });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button[aria-label="Archive Engineer"]').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { archived: true } }]);
  expect(wrapper.findAll('a.detail-link')).toHaveLength(0);
  expect(wrapper.find('.toast').text()).toContain('Archived Engineer');
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(puts(calls).at(-1)).toEqual({ url: `/api/jobs/${id}/flags`, body: { archived: false } });
  expect(wrapper.findAll('a.detail-link').map(link => link.text())).toEqual(['Engineer']);
  expect(wrapper.find('.toast').exists()).toBe(false);
});

test('Restore and Undo preserve the star of an unstarred Job', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=archived': { jobs: [job({ archived: true, starred: false })] },
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, read: false, archived: false, ...JSON.parse(init!.body as string) }),
  });
  const { wrapper } = await mountApp('/archived');
  await wrapper.find('button[aria-label="Restore Engineer"]').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { archived: false } }]);
  expect(wrapper.find('.toast').text()).toContain('Restored Engineer');
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(puts(calls).at(-1)).toEqual({ url: `/api/jobs/${id}/flags`, body: { archived: true } });
});

test('Starring and unstarring write the flag; an Invalid Job refused with 409 shows why', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': { jobs: [job()] },
    [`/api/jobs/${id}/flags`]: new Response(JSON.stringify({ error: 'An Invalid Job cannot be Starred' }), { status: 409 }),
  });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button[aria-label="Star Engineer"]').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { starred: true } }]);
  expect(wrapper.find('[role="alert"]').text()).toContain('An Invalid Job cannot be Starred');
  expect(wrapper.find('button[aria-label="Star Engineer"]').attributes('aria-pressed')).toBe('false');
});

test('an unread Job is marked in the list, and Mark read and Mark unread write Read', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': { jobs: [job(), job({ read: true, url: `${url}2`, id: encodeJobId(`${url}2`), title: 'Other' })] },
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, archived: false, read: JSON.parse(init!.body as string).read }),
  });
  const { wrapper } = await mountApp('/inbox');
  const rows = wrapper.findAll('tbody tr');
  expect(rows[0]!.classes()).toContain('is-unread');
  expect(rows[1]!.classes()).not.toContain('is-unread');
  await rows[0]!.find('button.read-toggle').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
  expect(rows[1]!.find('button.read-toggle').text()).toBe('Mark unread');
});

test('opening the posting from the list marks the Job Read', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=unread': { jobs: [job()] },
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: true },
  });
  const { wrapper } = await mountApp('/unread');
  await wrapper.find('a.posting-link').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
});

test('opening the detail page marks an unread Job Read once, and the view reaches the API', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail(),
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: true },
  });
  const { wrapper } = await mountApp(`/starred/${id}`);
  expect(calls.find(call => call.url.startsWith(`/api/jobs/${id}?`))!.url).toBe(`/api/jobs/${id}?view=starred&incomplete=true&sort=rating`);
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
  expect(wrapper.find('button.read-toggle').text()).toBe('Mark unread');
});

test('opening the detail page of a Read Job writes nothing, and Mark unread keeps it unread there', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail({ read: true }),
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: false },
  });
  const { wrapper } = await mountApp(`/inbox/${id}`);
  expect(puts(calls)).toEqual([]);
  await wrapper.find('button.read-toggle').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: false } }]);
  expect(wrapper.find('button.read-toggle').text()).toBe('Mark read');
});

test('opening the posting from the detail page marks it Read', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail({ read: true }),
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: true },
  });
  const { wrapper } = await mountApp(`/inbox/${id}`);
  await wrapper.find('a.detail-primary').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
});

test('the detail page stars, archives and restores with an Undo toast', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail({ read: true }),
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, read: true, archived: false, ...JSON.parse(init!.body as string) }),
  });
  const { wrapper } = await mountApp(`/inbox/${id}`);
  await wrapper.find('button[aria-label="Star Engineer"]').trigger('click');
  await flushPromises();
  expect(wrapper.find('button[aria-label="Unstar Engineer"]').exists()).toBe(true);
  await wrapper.find('button[aria-label="Archive Engineer"]').trigger('click');
  await flushPromises();
  expect(wrapper.find('.toast').text()).toContain('Archived Engineer');
  expect(wrapper.find('button[aria-label="Restore Engineer"]').exists()).toBe(true);
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(puts(calls).map(call => call.body)).toEqual([
    { starred: true }, { archived: true }, { archived: false },
  ]);
  expect(wrapper.find('button[aria-label="Archive Engineer"]').exists()).toBe(true);
});
