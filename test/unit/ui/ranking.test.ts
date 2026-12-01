// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { encodeJobId } from '../../../ui/job-id.ts';
import { viewSettings, saveViewSettings } from '../../../ui/triage.ts';
import { mountApp, stubFetch } from './helpers.ts';

const job = (name: string, fields: object = {}) => ({
  id: encodeJobId(`https://example.com/${name}`), url: `https://example.com/${name}`, title: name, company: 'Example',
  lastSeen: '2026-01-01T00:00:00.000Z', postedAt: null, starred: false, read: true, archived: false,
  locations: [], remote: null, hybrid: null, salary: null,
  state: null, incomplete: false, finalScore: null, finalScoreStale: false, lastJudged: null, judgments: [], ...fields,
});
const lastCall = (calls: { url: string }[], prefix: string) => calls.filter(call => call.url.startsWith(prefix)).at(-1)!.url;
const page = '&limit=50&offset=0';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); localStorage.clear(); });

test('views share Hide deal breakers while keeping incomplete-data and sort preferences separate', async () => {
  vi.stubEnv('PROD', true);
  const calls = stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('a')] } });
  const first = await mountApp('/inbox');
  expect(lastCall(calls, '/api/jobs?')).toBe(`/api/jobs?view=inbox&sort=rating${page}`);
  expect((first.wrapper.find('select.jobs-sort').element as HTMLSelectElement).value).toBe('rating');
  expect(first.wrapper.find('.jobs-filter-options input.show-incomplete').exists()).toBe(true);
  expect(first.wrapper.find('.jobs-filter > label input.show-incomplete').exists()).toBe(false);
  await first.wrapper.find('input.hide-deal-breakers').setValue(true);
  await flushPromises();
  expect(first.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  await first.wrapper.find('input.show-incomplete').setValue(true);
  await flushPromises();
  expect(first.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (2)');
  expect(JSON.parse(localStorage.getItem('jobs-inbox')!).incomplete).toBe(true);
  await first.wrapper.find('select.jobs-sort').setValue('lastSeen');
  await flushPromises();
  expect(lastCall(calls, '/api/jobs?')).toBe(`/api/jobs?view=inbox&hideDealBreakers=true&incomplete=true&sort=lastSeen${page}`);
  expect(lastCall(calls, '/api/jobs/counts')).toBe('/api/jobs/counts?hideDealBreakers=inbox,unread,starred,started,applied,archived&incomplete=inbox');
  expect(first.wrapper.find('.job-title a').attributes('href')).toBe(`/inbox/${job('a').id}`);
  first.wrapper.unmount();

  const starred = await mountApp('/starred');
  expect(lastCall(calls, '/api/jobs?')).toBe(`/api/jobs?view=starred&hideDealBreakers=true&sort=rating${page}`);
  expect((starred.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(false);
  starred.wrapper.unmount();

  const again = await mountApp('/inbox');
  expect(lastCall(calls, '/api/jobs?')).toBe(`/api/jobs?view=inbox&hideDealBreakers=true&incomplete=true&sort=lastSeen${page}`);
  expect((again.wrapper.find('input.hide-deal-breakers').element as HTMLInputElement).checked).toBe(true);
  expect((again.wrapper.find('select.jobs-sort').element as HTMLSelectElement).value).toBe('lastSeen');
});

test('Filters refresh Questions when opened, count current in-use filters, and retain leftovers', async () => {
  vi.stubEnv('PROD', true);
  const prompt = { id: 4, title: 'Fit', questions: [
    { id: 8, kind: 'noul', instructions: 'Remote?', displayName: 'Remote', dealBreaker: false },
  ] };
  const current = { id: 7, title: 'Current', enabled: false, archived: false, questions: [
    { id: 10, kind: 'noul', instructions: 'Eligible?', displayName: 'Eligible', dealBreaker: false },
  ] };
  let jobsPrompts = [prompt];
  let currentPrompts = [current];
  const calls = stubFetch({ '/api/jobs/counts': {}, '/api/jobs?': () => ({ prompts: jobsPrompts, jobs: [job('a')] }), '/api/prompts': () => currentPrompts,
    '/api/pipeline': () => ({ inUsePromptIds: currentPrompts.map(prompt => prompt.id) }) });
  localStorage.setItem('jobs-question-filters', JSON.stringify({ '4:8': 'no', '9:2': 'yes', '7:10': 'yes' }));
  const { wrapper } = await mountApp('/inbox');
  (wrapper.find('details.jobs-filter-popup').element as HTMLDetailsElement).open = true;
  await wrapper.find('details.jobs-filter-popup').trigger('toggle');
  await flushPromises();
  expect(calls.some(call => call.url === '/api/prompts')).toBe(true);
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  expect(wrapper.find('select[aria-label="Filter Remote"]').exists()).toBe(false);
  expect((wrapper.find('select[aria-label="Filter Eligible"]').element as HTMLSelectElement).value).toBe('yes');
  expect(lastCall(calls, '/api/jobs?')).toContain(encodeURIComponent(JSON.stringify({ '4:8': 'no', '9:2': 'yes', '7:10': 'yes' })));
  await wrapper.find('select[aria-label="Filter Eligible"]').setValue('no');
  await flushPromises();
  expect(JSON.parse(localStorage.getItem('jobs-question-filters')!)).toEqual({ '4:8': 'no', '9:2': 'yes', '7:10': 'no' });
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  jobsPrompts = [];
  currentPrompts = [];
  await wrapper.find('select.jobs-sort').setValue('lastSeen');
  await flushPromises();
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  await wrapper.find('.jobs-filter-popup summary').trigger('click');
  await wrapper.find('.jobs-filter-popup summary').trigger('click');
  await flushPromises();
  expect(wrapper.find('select[aria-label="Filter Eligible"]').exists()).toBe(false);
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  wrapper.unmount();
  const again = await mountApp('/starred');
  (again.wrapper.find('details.jobs-filter-popup').element as HTMLDetailsElement).open = true;
  await again.wrapper.find('details.jobs-filter-popup').trigger('toggle');
  await flushPromises();
  expect(again.wrapper.find('select[aria-label="Filter Eligible"]').exists()).toBe(false);
  expect(again.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  expect(JSON.parse(localStorage.getItem('jobs-question-filters')!)).toHaveProperty('7:10', 'no');
});

test('reopening the same Filters popup refreshes Prompts without a Jobs reload', async () => {
  vi.stubEnv('PROD', true);
  const inUse = { id: 7, title: 'Current', enabled: true, archived: false, questions: [
    { id: 10, kind: 'noul', instructions: 'Eligible?', displayName: 'Eligible', dealBreaker: false },
  ] };
  let prompts = [inUse];
  const calls = stubFetch({ '/api/jobs/counts': {}, '/api/jobs?': { prompts: [], jobs: [job('a')] }, '/api/prompts': () => prompts,
    '/api/pipeline': () => ({ inUsePromptIds: prompts.map(prompt => prompt.id) }) });
  localStorage.setItem('jobs-question-filters', JSON.stringify({ '7:10': 'yes' }));
  const { wrapper } = await mountApp('/inbox');
  const popup = wrapper.find('details.jobs-filter-popup');
  (popup.element as HTMLDetailsElement).open = true;
  await popup.trigger('toggle');
  await flushPromises();
  expect(wrapper.find('select[aria-label="Filter Eligible"]').exists()).toBe(true);
  await popup.find('summary').trigger('click');
  prompts = [];
  await popup.find('summary').trigger('click');
  await flushPromises();
  expect(calls.filter(call => call.url.startsWith('/api/jobs?'))).toHaveLength(1);
  expect(wrapper.find('select[aria-label="Filter Eligible"]').exists()).toBe(false);
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
});

test('a deterministic legacy Hide deal breakers fallback survives per-view setting changes', async () => {
  localStorage.setItem('jobs-inbox', JSON.stringify({ hideDealBreakers: true, incomplete: false, sort: 'rating' }));
  localStorage.setItem('jobs-starred', JSON.stringify({ hideDealBreakers: false, incomplete: true, sort: 'rating' }));
  const calls = stubFetch({ '/api/jobs/counts': {} });
  const starred = viewSettings('starred');
  expect(starred.hideDealBreakers).toBe(true);
  saveViewSettings('starred', { ...starred, sort: 'posted' });
  expect(localStorage.getItem('jobs-hide-deal-breakers')).toBe('true');
  expect(viewSettings('inbox').hideDealBreakers).toBe(true);
  const inbox = viewSettings('inbox');
  saveViewSettings('inbox', { ...inbox, sort: 'posted' });
  await flushPromises();
  expect(viewSettings('inbox').hideDealBreakers).toBe(true);
  expect(lastCall(calls, '/api/jobs/counts')).toContain('hideDealBreakers=inbox,unread,starred,started,applied,archived');
});

test('an empty list points to Filters for the incomplete-data toggle', async () => {
  vi.stubEnv('PROD', true);
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs?': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.panel-message').text()).toContain('Turn on Show jobs with incomplete data in the Filters popup.');
  expect(wrapper.find('.jobs-filter-options input.show-incomplete').exists()).toBe(true);
});

test('an empty filtered list points to the active Question filters', async () => {
  vi.stubEnv('PROD', true);
  localStorage.setItem('jobs-inbox', JSON.stringify({ incomplete: true, sort: 'rating' }));
  localStorage.setItem('jobs-question-filters', JSON.stringify({ '4:8': 'yes' }));
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs?': { prompts: [{ id: 4, title: 'Fit', questions: [
    { id: 8, kind: 'noul', instructions: 'Remote?', displayName: 'Remote' },
  ] }], jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.panel-message').text()).toContain('Turn off the active Question filters in Filters.');
});

test('Show jobs with incomplete data defaults off, counts in Filters, and keeps per-view saved values', async () => {
  vi.stubEnv('PROD', false);
  localStorage.setItem('jobs-starred', JSON.stringify({ incomplete: true, sort: 'rating' }));
  const calls = stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('a')] } });
  const inbox = await mountApp('/inbox');
  expect((inbox.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(false);
  expect(inbox.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  expect(lastCall(calls, '/api/jobs?')).toBe(`/api/jobs?view=inbox&sort=rating${page}`);
  await inbox.wrapper.find('input.show-incomplete').setValue(true);
  await flushPromises();
  expect(inbox.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  expect(JSON.parse(localStorage.getItem('jobs-inbox')!).incomplete).toBe(true);
  expect(lastCall(calls, '/api/jobs?')).toBe(`/api/jobs?view=inbox&incomplete=true&sort=rating${page}`);
  inbox.wrapper.unmount();

  const starred = await mountApp('/starred');
  expect((starred.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(true);
  expect(starred.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  await starred.wrapper.find('input.show-incomplete').setValue(false);
  await flushPromises();
  expect(starred.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  expect(JSON.parse(localStorage.getItem('jobs-starred')!).incomplete).toBe(false);
  starred.wrapper.unmount();

  const again = await mountApp('/inbox');
  expect((again.wrapper.find('input.show-incomplete').element as HTMLInputElement).checked).toBe(true);
  expect(again.wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
});

test('filter settings count per-view incomplete data and shared Hide deal breakers', async () => {
  vi.stubEnv('PROD', true);
  const calls = stubFetch({ '/api/jobs/counts': { inbox: 1, unread: 0, starred: 2, archived: 0 }, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('input.show-incomplete').setValue(true);
  await wrapper.find('a[href="/starred"]').trigger('click');
  await flushPromises();
  await wrapper.find('input.hide-deal-breakers').setValue(true);
  await flushPromises();
  expect(lastCall(calls, '/api/jobs/counts')).toBe('/api/jobs/counts?hideDealBreakers=inbox,unread,starred,started,applied,archived&incomplete=inbox');
});

test('rows show the Final Score, dimmed when Stale, and label Jobs with incomplete data', async () => {
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [
    job('top', { finalScore: 88 }), job('old', { finalScore: 61, finalScoreStale: true }),
    job('waiting', { incomplete: true }), job('broken', { state: 'Invalid', incomplete: true, starred: true }),
  ] } });
  const { wrapper } = await mountApp('/starred');
  const rows = wrapper.findAll('.job-list .job-row');
  expect(rows[0]!.find('.score-num').text()).toBe('Final Score 88');
  expect(rows[0]!.find('.score').classes()).not.toContain('is-stale');
  expect(rows[1]!.find('.score').classes()).toContain('is-stale');
  expect(rows[2]!.find('.score').classes()).toContain('none');
  expect(rows[3]!.find('.state-chip').text()).toBe('Invalid · its Job Page has no usable description');
  expect(rows[0]!.find('.state-chip').exists()).toBe(false);
});

test('Inbox shows Final Score only in its primary gauge and refreshes a fallback Stale row', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const question = (id: number, name: string) => ({ id, kind: 'score', instructions: name, displayName: name,
    yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: [{ id: 1, name: 'Low' }, { id: 2, name: 'High' }] });
  const yesNo = { id: 30, kind: 'noul', instructions: 'Remote?', displayName: 'Remote', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] };
  const prompts = [{ id: 1, title: 'Upstream', questions: [question(10, 'Role fit'), yesNo] }, { id: 2, title: 'Synthesis', questions: [question(20, 'Overall fit')] }];
  const answered = (promptId: number, answerId: number) => ({ promptId, state: 'Answered', evaluatedAt: null,
    answer: { status: 'Answered', model: 'jev-test', answers: { [answerId]: { type: 'score', score: 1,
      legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0, 1: 1 } } } } });
  const fallback = job('fallback', { finalScore: 100, finalScoreStale: true, judgments: [answered(1, 10)] });
  localStorage.setItem('jobs-question-filters', JSON.stringify({ '1:30': 'yes' }));
  let jobRequests = 0;
  const jobs = [job('scored', { finalScore: 100, judgments: [answered(1, 10), { ...answered(2, 20), finalScore: true }] }), fallback];
  const calls = stubFetch({
    '/api/jobs/counts': {}, '/api/jobs?': () => ({ prompts: ++jobRequests === 1 ? prompts : [], jobs }),
    [`/api/jobs/${fallback.id}/judge`]: { missingFinalScorePrompt: true, evaluated: 0 },
  });
  const { wrapper } = await mountApp('/inbox');
  const [scored, stale] = wrapper.findAll('.job-row');
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  expect(scored!.get('.score-num').text()).toBe('Final Score 100');
  expect(scored!.get('.score-bar > span').attributes('style')).toBe('width: 100%;');
  expect(scored!.findAll('.gauge')).toHaveLength(1);
  expect(scored!.text()).not.toContain('Overall fit');
  await stale!.get('button.score-refresh').trigger('click');
  await flushPromises();
  expect(calls.find(call => call.url.endsWith('/judge'))?.init?.body).toBe(JSON.stringify({ mode: 'stale' }));
  expect(wrapper.get('[role=status].toast .msg').text()).toBe('Pipeline did not finish for fallback; see its Debug details');
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  expect(wrapper.findAll('.job-row')[1]!.find('button.score-refresh').exists()).toBe(true);
});

test('Stale Jobs stay ranked in the mix in the order the server sorted them', async () => {
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [
    job('fresh-high', { finalScore: 90 }), job('stale-mid', { finalScore: 75, finalScoreStale: true }), job('fresh-low', { finalScore: 40 }),
  ] } });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.findAll('.job-row .job-title a').map(link => link.text())).toEqual(['fresh-high', 'stale-mid', 'fresh-low']);
  expect(wrapper.findAll('.job-row')[1]!.find('button.score-refresh').exists()).toBe(true);
});

test('the debug Archived list labels Jobs that are not Archived', async () => {
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('kept', { archived: true }), job('live'), job('new', { state: 'Unchecked', incomplete: true })] } });
  const { wrapper } = await mountApp('/archived');
  expect(wrapper.findAll('.job-row').map(row => row.findAll('.state-chip').map(chip => chip.text())))
    .toEqual([[], ['Not archived'], ['Unchecked · no description yet', 'Not archived']]);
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
  expect(wrapper.find('.detail-actions a.act').attributes('href')).toBe(`/starred/${job('b').id}`);
  const score = wrapper.find('.judgment-head .final');
  expect(score.find('.n').text()).toBe('73');
  expect(score.classes()).toContain('is-stale');
});

test('lists Jobs as rows with the true totals in the header summary and panel title', async () => {
  stubFetch({ '/api/jobs/counts': {}, '/api/jobs': { jobs: [job('a', { read: false }), job('b')], total: 120, hasMore: true, nextOffset: 2, inbox: { total: 2400, unread: 37, stale: 12, notScored: 6 }, result: { stale: 4, notScored: 2 } } });
  const { wrapper } = await mountApp('/unread');
  expect(wrapper.find('table').exists()).toBe(false);
  expect(wrapper.findAll('ol.job-list > li > article.job-row').map(row => row.find('.job-title a').text())).toEqual(['a', 'b']);
  expect(wrapper.find('.page-header .summary').text()).toBe('37 unread of 2400 in Inbox · 12 stale · 6 not scored');
  expect(wrapper.find('.page-header .summary strong').text()).toBe('37 unread');
  expect(wrapper.find('#list-title').text()).toBe('unread · 120 · by rating');
  expect(wrapper.find('.jobs-filter .sort-control select.jobs-sort').exists()).toBe(true);
  expect(wrapper.findAll('select.jobs-sort option').map(option => option.text())).toEqual(['Rating', 'Last seen', 'Posted date', 'Last judged']);
});

const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => job(`job-${from + i}`));
const pageOf = (offset: number, limit: number, total: number) => {
  const jobs = many(offset, Math.max(0, Math.min(limit, total - offset)));
  const hasMore = offset + jobs.length < total;
  return { jobs, total, hasMore, nextOffset: hasMore ? offset + jobs.length : null, inbox: { total, unread: 0, stale: 3, notScored: 2 }, result: { stale: 3, notScored: 2 } };
};
const paged = (total: number, fail?: () => boolean) => (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  if (fail?.()) return new Response('{}', { status: 500 });
  return pageOf(Number(params.get('offset')), Number(params.get('limit')), total);
};
function stubPagedFetch(total: number, fail?: () => boolean) {
  const calls = stubFetch({ '/api/jobs/counts': {} });
  const counts = fetch;
  const handler = paged(total, fail);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.startsWith('/api/jobs?')) return counts(url, init);
    calls.push({ url, init });
    const body = handler(url);
    return body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}
const pageCalls = (calls: { url: string }[]) => calls.filter(call => call.url.startsWith('/api/jobs?'))
  .map(call => { const params = new URL(call.url, 'http://localhost').searchParams; return `${params.get('offset')}+${params.get('limit')}`; });

class FakeObserver {
  static last: FakeObserver;
  observed = new Set<Element>();
  constructor(public callback: IntersectionObserverCallback, public options?: IntersectionObserverInit) { FakeObserver.last = this; }
  observe(element: Element) { this.observed.add(element); }
  unobserve(element: Element) { this.observed.delete(element); }
  disconnect() { this.observed.clear(); }
  intersect() { this.callback([...this.observed].map(target => ({ target, isIntersecting: true }) as IntersectionObserverEntry), this as never); }
}

test('a long view loads 50 Jobs at a time as the bottom of the list scrolls near, keeping the true total', async () => {
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  const calls = stubPagedFetch(120);
  const { wrapper } = await mountApp('/inbox');
  expect(pageCalls(calls)).toEqual(['0+50']);
  expect(wrapper.findAll('.job-row')).toHaveLength(50);
  expect(wrapper.find('#list-title').text()).toBe('inbox · 120 · by rating · (3/2 stale/not scored)');
  expect(FakeObserver.last.options?.rootMargin).toContain('400px');
  expect([...FakeObserver.last.observed]).toEqual([wrapper.find('.load-more').element]);

  FakeObserver.last.intersect();
  FakeObserver.last.intersect();
  await wrapper.vm.$nextTick();
  expect(wrapper.find('.load-more [role="status"]').text()).toBe('Loading more Jobs…');
  await flushPromises();
  expect(pageCalls(calls)).toEqual(['0+50', '50+50']);
  expect(wrapper.findAll('.job-row')).toHaveLength(100);
  expect(wrapper.find('.load-more').text()).toContain('Showing 100 of 120');

  FakeObserver.last.intersect();
  await flushPromises();
  expect(pageCalls(calls)).toEqual(['0+50', '50+50', '100+50']);
  expect(wrapper.findAll('.job-row .job-title a').at(-1)!.text()).toBe('job-119');
  expect(wrapper.find('.load-more').exists()).toBe(false);
  expect(wrapper.find('#list-title').text()).toBe('inbox · 120 · by rating · (3/2 stale/not scored)');
});

test('Load more refreshes the Question list from its Jobs response', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubEnv('PROD', true);
  const prompt = { id: 3, title: 'Fit', enabled: true, archived: false, questions: [
    { id: 8, kind: 'noul', instructions: 'Remote?', displayName: 'Remote', dealBreaker: false },
  ] };
  const calls = stubFetch({
    '/api/jobs/counts': {}, '/api/prompts': [prompt], '/api/pipeline': { inUsePromptIds: [prompt.id] },
    '/api/jobs?': () => {
      const request = calls.filter(call => call.url.startsWith('/api/jobs?')).length;
      return request === 1
        ? { prompts: [prompt], jobs: [job('first')], total: 2, hasMore: true, nextOffset: 1 }
        : { prompts: [], jobs: [job('second')], total: 2, hasMore: false, nextOffset: null };
    },
  });
  localStorage.setItem('jobs-question-filters', JSON.stringify({ '3:8': 'yes' }));
  const { wrapper } = await mountApp('/inbox');
  (wrapper.find('details.jobs-filter-popup').element as HTMLDetailsElement).open = true;
  await wrapper.find('details.jobs-filter-popup').trigger('toggle');
  await flushPromises();
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (1)');
  await wrapper.find('button.load-more-button').trigger('click');
  await flushPromises();
  expect(wrapper.find('.jobs-filter-popup summary').text()).toBe('Filters (0)');
  expect(wrapper.find('select[aria-label="Filter Remote"]').exists()).toBe(false);
});

test('Load more fetches the next page, a failed page keeps the loaded rows with an inline retry, and changing sort starts over', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  let failing = false;
  const calls = stubPagedFetch(120, () => failing);
  const { wrapper } = await mountApp('/inbox');
  failing = true;
  await wrapper.find('button.load-more-button').trigger('click');
  await flushPromises();
  expect(wrapper.findAll('.job-row')).toHaveLength(50);
  expect(wrapper.find('.load-more [role="alert"]').text()).toBe('Couldn’t load more Jobs.');
  failing = false;
  await wrapper.find('.load-more button.retry').trigger('click');
  await flushPromises();
  expect(pageCalls(calls)).toEqual(['0+50', '50+50', '50+50']);
  expect(wrapper.findAll('.job-row')).toHaveLength(100);

  await wrapper.find('select.jobs-sort').setValue('posted');
  await flushPromises();
  expect(lastCall(calls, '/api/jobs?')).toBe('/api/jobs?view=inbox&sort=posted&limit=100&offset=0');
  expect(wrapper.findAll('.job-row')).toHaveLength(100);
});
