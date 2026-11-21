// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { encodeJobId } from '../../../ui/job-id.ts';
import { mountApp, stubFetch } from './helpers.ts';

const job = (name: string, fields: object = {}) => ({
  id: encodeJobId(`https://example.com/${name}`), url: `https://example.com/${name}`, title: name, company: 'Example',
  lastSeen: '2026-01-01T00:00:00.000Z', postedAt: null, starred: false, read: true, archived: false,
  state: null, incomplete: false, finalScore: null, finalScoreStale: false, lastJudged: null, judgments: [], ...fields,
});
const lastCall = (calls: { url: string }[], prefix: string) => calls.filter(call => call.url.startsWith(prefix)).at(-1)!.url;

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); localStorage.clear(); });

test('each view keeps its own toggles and sort, defaulting to off and Rating in production, and sends them to the API', async () => {
  vi.stubEnv('PROD', true);
  const calls = stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('a')] } });
  const first = await mountApp('/inbox');
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=inbox&sort=rating');
  expect((first.wrapper.find('select.jobs-sort').element as HTMLSelectElement).value).toBe('rating');
  await first.wrapper.find('input.hide-deal-breakers').setValue(true);
  await flushPromises();
  await first.wrapper.find('input.show-incomplete').setValue(true);
  await flushPromises();
  await first.wrapper.find('select.jobs-sort').setValue('lastSeen');
  await flushPromises();
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=inbox&hideDealBreakers=true&incomplete=true&sort=lastSeen');
  expect(lastCall(calls, '/api/jobs/counts')).toBe('/api/jobs/counts?hideDealBreakers=inbox&incomplete=inbox');
  expect(first.wrapper.find('a.detail-link').attributes('href')).toBe(`/inbox/${job('a').id}`);
  first.wrapper.unmount();

  const starred = await mountApp('/starred');
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=starred&sort=rating');
  expect((starred.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(false);
  starred.wrapper.unmount();

  const again = await mountApp('/inbox');
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=inbox&hideDealBreakers=true&incomplete=true&sort=lastSeen');
  expect((again.wrapper.find('input.hide-deal-breakers').element as HTMLInputElement).checked).toBe(true);
  expect((again.wrapper.find('select.jobs-sort').element as HTMLSelectElement).value).toBe('lastSeen');
});

test('outside production, Show jobs with incomplete data starts on in each view unless that view saved it off', async () => {
  localStorage.setItem('jobs-starred', JSON.stringify({ hideDealBreakers: false, incomplete: false, sort: 'rating' }));
  const calls = stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('a')] } });
  const inbox = await mountApp('/inbox');
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=inbox&incomplete=true&sort=rating');
  expect((inbox.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(true);
  expect(lastCall(calls, '/api/jobs/counts')).toBe('/api/jobs/counts?incomplete=inbox,unread,archived');
  inbox.wrapper.unmount();
  const starred = await mountApp('/starred');
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=starred&sort=rating');
  expect((starred.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(false);
});

test('the sidebar counts each view with its saved toggles', async () => {
  vi.stubEnv('PROD', true);
  const calls = stubFetch({ '/api/jobs/counts': { inbox: 1, unread: 0, starred: 2, archived: 0 }, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('input.show-incomplete').setValue(true);
  await wrapper.find('a[href="/starred"]').trigger('click');
  await flushPromises();
  await wrapper.find('input.hide-deal-breakers').setValue(true);
  await flushPromises();
  expect(lastCall(calls, '/api/jobs/counts')).toBe('/api/jobs/counts?hideDealBreakers=starred&incomplete=inbox');
});

test('rows show the Final Score, dimmed when Stale, and label Jobs with incomplete data', async () => {
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [
    job('top', { finalScore: 88 }), job('old', { finalScore: 61, finalScoreStale: true }),
    job('waiting', { incomplete: true }), job('broken', { state: 'Invalid', incomplete: true, starred: true }),
  ] } });
  const { wrapper } = await mountApp('/starred');
  const rows = wrapper.findAll('tbody tr');
  expect(rows[0]!.find('.final-score').text()).toBe('88');
  expect(rows[0]!.find('.final-score').classes()).not.toContain('is-stale');
  expect(rows[1]!.find('.final-score').classes()).toContain('is-stale');
  expect(rows[2]!.find('.final-score').exists()).toBe(false);
  expect(rows[2]!.find('.job-state').text()).toBe('Not judged');
  expect(rows[3]!.find('.job-state').text()).toBe('Invalid · its Job Page has no usable description');
  expect(rows[0]!.find('.job-state').exists()).toBe(false);
});

test('the debug Archived list labels Jobs that are not Archived', async () => {
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('kept', { archived: true }), job('live'), job('new', { state: 'Not fetched', incomplete: true })] } });
  const { wrapper } = await mountApp('/archived');
  expect(wrapper.findAll('tbody tr').map(row => row.find('.job-state').exists() ? row.find('.job-state').text() : null))
    .toEqual([null, 'Not archived', 'Not fetched · no Job Page yet · Not archived']);
});

test('detail asks for the view\'s saved toggles and sort, and shows the Final Score in its Judgment', async () => {
  localStorage.setItem('jobs-starred', JSON.stringify({ hideDealBreakers: false, incomplete: true, sort: 'posted' }));
  const shown = job('a', { finalScore: 73, finalScoreStale: true });
  const calls = stubFetch({ '/api/jobs/counts': {}, [`/api/jobs/${shown.id}?`]: {
    job: { ...shown, description: 'Text', locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null },
    previous: null, next: job('b').id, hidden: false, judgments: [],
  } });
  const { wrapper } = await mountApp(`/starred/${shown.id}`);
  expect(lastCall(calls, '/api/jobs/')).toBe(`/api/jobs/${shown.id}?view=starred&incomplete=true&sort=posted`);
  expect(wrapper.find('.detail-navigation a').attributes('href')).toBe(`/starred/${job('b').id}`);
  const score = wrapper.find('.detail-judgment .final-score');
  expect(score.text()).toContain('73');
  expect(score.classes()).toContain('is-stale');
});
