// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { resetAgentStream } from '../../../ui/agent-stream.ts';
import { resetRunStream, type ActiveRunSnapshot } from '../../../ui/run-stream.ts';
import { dismissToast } from '../../../ui/triage.ts';
import { mountApp, stubFetch } from './helpers.ts';

const prompts = [
  { id: 2, title: 'Example Prompt', archived: false, enabled: false },
  { id: 3, title: 'Archived Prompt', archived: true },
  { id: 4, title: 'Needs a Profile', archived: false },
];
const estimate = {
  promptId: 2, promptTitle: 'Example Prompt', selection: 'stale', eligibleJobs: 8, matchingJobs: 3,
  unchecked: 2, invalid: 1, avgInputTokens: 3000, estimatedInputTokens: 9000, estimatedCostUsd: 0.000378,
  issues: [], resumableRun: { id: 7, sessionsCount: 1, processed: 2, stopReason: 'user_stopped' },
};

const estimateUrl = (prompt: number, selection: string) => `/api/runs/estimate?promptId=${prompt}&selection=${selection}`;

class RunFeed extends EventTarget {
  static feeds: RunFeed[] = [];
  constructor(readonly url: string) { super(); if (url.startsWith('/api/runs/')) RunFeed.feeds.push(this); }
  close() {}
  send(type: string, data: unknown) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
}

const running: ActiveRunSnapshot = {
  id: 7, promptId: 2, promptTitle: 'Example Prompt', selection: 'stale', status: 'running', sessionsCount: 2,
  processed: 2, total: 5, answered: 1, reused: 1, failed: 0, inputTokens: 3000, outputTokens: 18,
  elapsedMs: 4000, waitingRetry: null, workers: 4,
  jobsFinished: 2, jobsStopped: 0, jobsError: 0, jobsDeferred: 0, jobsSuperseded: 0, stopReason: null,
};

enableAutoUnmount(afterEach);
afterEach(() => {
  resetAgentStream(); resetRunStream(); dismissToast(); RunFeed.feeds = []; vi.unstubAllGlobals(); vi.useRealTimers();
});

test('opens Runs from the sidebar and estimates the selected saved Prompt and Selection', async () => {
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, '/api/prompts': prompts,
    [estimateUrl(2, 'not-judged')]: { ...estimate, selection: 'not-judged', matchingJobs: 0, resumableRun: null },
    [estimateUrl(2, 'stale')]: estimate,
    [estimateUrl(4, 'stale')]: { ...estimate, promptId: 4, issues: ['Missing Profile content.'], matchingJobs: 0, resumableRun: null },
  });
  const { wrapper, router } = await mountApp('/inbox');
  await wrapper.get('nav a[href="/runs"]').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/runs');
  expect(wrapper.get('nav a[href="/runs"]').attributes('aria-current')).toBe('page');
  expect(wrapper.get('h1').text()).toBe('Runs');
  const prompt = wrapper.get('select[name="prompt"]');
  const selection = wrapper.get('select[name="selection"]');
  const start = wrapper.get('button[type="submit"]');
  expect(prompt.findAll('option').map(option => option.text())).toEqual(['Example Prompt', 'Needs a Profile']);
  expect(selection.findAll('option').map(option => option.text())).toEqual(['Not judged', 'Stale', 'All']);
  expect(wrapper.text()).toContain('No matching Jobs');
  expect(start.attributes()).toHaveProperty('disabled');
  await selection.setValue('stale');
  await flushPromises();
  expect(wrapper.text()).toContain('3 Jobs · ~9,000 tokens · est. $0.0004');
  expect(wrapper.text()).toContain('resume unfinished Run #7');
  expect(start.attributes()).not.toHaveProperty('disabled');
  await prompt.setValue('4');
  await flushPromises();
  expect(calls.some(call => call.url === estimateUrl(4, 'stale'))).toBe(true);
  expect(wrapper.text()).toContain('Missing Profile content.');
  expect(start.attributes()).toHaveProperty('disabled');
});

test('confirms the estimate, starts through the waiting feed, and keeps the terminal monitor until leaving Runs', async () => {
  vi.stubGlobal('EventSource', RunFeed);
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, '/api/jobs/counts': {}, '/api/prompts': prompts,
    [estimateUrl(2, 'not-judged')]: { ...estimate, selection: 'not-judged' },
    [estimateUrl(2, 'stale')]: estimate,
    '/api/runs/start': { run: running, resumed: true }, '/api/runs/stop': { stopping: true, runId: 7 },
  });
  const { wrapper, router } = await mountApp('/runs');
  const probe = RunFeed.feeds[0]!;
  expect(probe.url).toBe('/api/runs/stream');
  probe.send('state', { active: false, run: null });
  await wrapper.get('select[name="selection"]').setValue('stale');
  await flushPromises();
  const form = wrapper.get('form');
  await form.trigger('submit');
  expect(confirm).toHaveBeenCalledWith('Start Run with Example Prompt?\nStale · 3 Jobs · est. $0.0004\nThis will resume unfinished Run #7.');
  expect(RunFeed.feeds).toHaveLength(1);
  await form.trigger('submit');
  const feed = RunFeed.feeds[1]!;
  expect(feed.url).toMatch(/^\/api\/runs\/stream\?wait=true&startKey=.+$/);
  expect(calls.some(call => call.url === '/api/runs/start')).toBe(false);
  feed.dispatchEvent(new Event('open'));
  await flushPromises();
  expect(calls.find(call => call.url === '/api/runs/start')?.init).toMatchObject({ method: 'POST', body: '{"promptId":2,"selection":"stale"}' });
  feed.send('state', { active: true, run: running });
  await flushPromises();
  expect(wrapper.get('button[type="submit"]').attributes()).toMatchObject({ disabled: '', title: 'Parallel runs are disabled for now' });
  expect(wrapper.findAll('select').every(select => select.attributes('disabled') === '')).toBe(true);
  expect(wrapper.get('.run-live').text()).toContain('Run #7 · Example Prompt · Stale');
  expect(wrapper.get('.run-live').text()).toContain('2 sessions');
  expect(wrapper.findAll('.stat .k').map(stat => stat.text())).toEqual(['Progress', 'Answered', 'Reused', 'Errors', 'Tokens', 'Est. cost', 'Run time']);
  expect(wrapper.get('.stat-strip').text()).toContain('2 / 5 40%');
  const event = { at: '2026-11-22T10:20:30.000Z', kind: 'err', message: 'Example Job at Example Co: timeout' };
  const afterError = { ...running, processed: 3, failed: 1 };
  feed.send('log', { event, run: afterError });
  feed.send('log', { event: { ...event, kind: 'wait', message: 'Rate limit' }, run: { ...afterError, waitingRetry: { retryAt: new Date(Date.now() + 60_000).toISOString() } } });
  await flushPromises();
  const log = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="Run event and error log"]');
  expect(log.attributes()).toMatchObject({ readonly: '', wrap: 'off' });
  expect(log.element.value).toBe('10:20:30 ERR Example Job at Example Co: timeout\n10:20:30 WAIT Rate limit');
  expect(wrapper.get('.stat.is-error .v').text()).toBe('1');
  expect(wrapper.text()).toMatch(/429 wait · Retrying in \d+s/);
  Object.defineProperties(log.element, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } });
  log.element.scrollTop = 10;
  feed.send('log', { event: { ...event, kind: 'prog', message: 'Progress' }, run: afterError });
  await flushPromises();
  expect(log.element.scrollTop).toBe(10);
  log.element.scrollTop = 390;
  feed.send('log', { event: { ...event, kind: 'ok', message: 'Another Example Job' }, run: afterError });
  await flushPromises();
  expect(log.element.scrollTop).toBeGreaterThan(390);
  const stop = wrapper.get('.run-stop');
  await stop.trigger('click');
  expect(calls.find(call => call.url === '/api/runs/stop')?.init?.method).toBe('POST');
  expect(stop.attributes()).toHaveProperty('disabled');
  feed.send('state', { active: true, run: { ...afterError, status: 'stopping' } });
  await flushPromises();
  expect(stop.text()).toBe('Stopping…');
  expect(stop.attributes()).toHaveProperty('disabled');
  const countRequests = () => calls.filter(call => call.url.startsWith('/api/jobs/counts')).length;
  const beforeEnd = countRequests();
  feed.send('end', { active: false, run: { ...afterError, status: 'stopped' } });
  await flushPromises();
  expect(countRequests()).toBe(beforeEnd + 1);
  expect(wrapper.get('.toast').text()).toContain('Run #7 stopped.');
  expect(wrapper.find('.run-stop').exists()).toBe(false);
  expect(wrapper.get('.run-live').text()).toContain('Stopped');
  expect(log.element.value).toContain('10:20:30 ERR');
  await router.push('/inbox');
  await flushPromises();
  await router.push('/runs');
  await flushPromises();
  expect(wrapper.find('.run-live').exists()).toBe(false);
});

test('an active Run on Inbox updates only the throttled sidebar and shares its feed when navigating to Runs', async () => {
  vi.stubGlobal('EventSource', RunFeed);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const calls = stubFetch({ '/api/jobs': { jobs: [] }, '/api/jobs/counts': {}, '/api/prompts': [] });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.sidebar-run').exists()).toBe(false);
  const feed = RunFeed.feeds[0]!;
  const inbox = wrapper.get('main').html();
  const requestCount = calls.length;
  feed.send('state', { active: true, run: running });
  await flushPromises();
  const link = wrapper.get('a.sidebar-run');
  expect(link.attributes('href')).toBe('/runs');
  expect(link.text()).toContain('Running · 2 / 5 (40%)');
  expect(link.text()).toContain('Example Prompt');
  expect(wrapper.get('nav a[href="/runs"]').classes()).toContain('nav-run-active');
  const event = { at: '2026-11-22T10:20:30.000Z', kind: 'wait', message: 'Rate limit' };
  feed.send('log', { event, run: { ...running, processed: 3, failed: 1, waitingRetry: { retryAt: new Date(Date.now() + 30_000).toISOString() } } });
  await flushPromises();
  expect(link.text()).toContain('Running · 2 / 5 (40%)');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(link.text()).toContain('429 wait · 3 / 5 (60%)');
  expect(link.text()).toContain('1 error');
  expect(wrapper.get('main').html()).toBe(inbox);
  expect(calls).toHaveLength(requestCount);
  await link.trigger('click');
  await flushPromises();
  expect(wrapper.get('h1').text()).toBe('Runs');
  expect(wrapper.get('.run-live').text()).toContain('3 / 5 60%');
  expect(RunFeed.feeds).toHaveLength(1);
  await wrapper.get('nav a[href="/inbox"]').trigger('click');
  await flushPromises();
  expect(wrapper.find('.run-live').exists()).toBe(false);
  const beforeCompletion = calls.length;
  feed.send('end', { active: false, run: { ...running, status: 'completed', processed: 5 } });
  await flushPromises();
  expect(calls.slice(beforeCompletion).map(call => call.url.split('?')[0])).toEqual(['/api/jobs/counts']);
  expect(wrapper.find('.sidebar-run').exists()).toBe(false);
  expect(wrapper.get('nav a[href="/runs"]').classes()).not.toContain('nav-run-active');
  expect(wrapper.get('.toast').text()).toContain('Run #7 completed.');
});

test('notes Jobs skipped for missing In use Judgments and blocks Job-less or In use-less Prompts', async () => {
  stubFetch({
    '/api/jobs': { jobs: [] }, '/api/prompts': prompts,
    [estimateUrl(2, 'not-judged')]: { ...estimate, selection: 'not-judged', skippedMissingInUse: 4, resumableRun: null },
    [estimateUrl(4, 'not-judged')]: { ...estimate, promptId: 4, matchingJobs: 0, skippedMissingInUse: 0, resumableRun: null,
      issues: ['Put at least one Prompt In use (Use in Inbox) to run the Outlet pill.'] },
  });
  const { wrapper } = await mountApp('/runs');
  await flushPromises();
  const start = wrapper.get('button[type="submit"]');
  expect(wrapper.text()).toContain('Skipping 4 Jobs with Not judged In use Prompts.');
  expect(start.attributes()).not.toHaveProperty('disabled');
  await wrapper.get('select[name="prompt"]').setValue('4');
  await flushPromises();
  expect(wrapper.text()).toContain('Put at least one Prompt In use');
  expect(wrapper.text()).not.toContain('Skipping');
  expect(start.attributes()).toHaveProperty('disabled');
});
