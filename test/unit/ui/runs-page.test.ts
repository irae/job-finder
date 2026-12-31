// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { judgmentMode, setJudgmentMode } from '../../../ui/judgment-mode.ts';
import { resetAgentStream } from '../../../ui/agent-stream.ts';
import { resetRunStream, type ActiveRunSnapshot, type QueueSnapshot } from '../../../ui/run-stream.ts';
import { dismissToast } from '../../../ui/triage.ts';
import { mountApp, stubFetch } from './helpers.ts';

const counts = { 'not-run': 4, incomplete: 2, stale: 1, stopped: 3, invalid: 5, all: 15 };
const estimate = {
  pipelineEnabled: true, selection: 'not-run,incomplete,stale', counts, matchingJobs: 7,
  estimatedCalls: 11, estimatedInputTokens: 9000, estimatedCostUsd: 0.000378, issues: [] as string[],
  resumableRun: null as null | { id: number; sessionsCount: number; pending: number; stopReason: string | null; workers: number | null },
};
const defaultEstimate = '/api/runs/estimate?selections=not-run,incomplete,stale';
const refreshEstimate = { scope: 'visible', skipCheckedWithinDays: 7, workers: 4, matchingJobs: 6,
  skippedFinal: 0, pipelineEnabled: true, descriptionCheckAvailable: true } as const;
const refreshQuery = (scope: string, days: number, workers: number) =>
  `/api/runs/refresh/estimate?scope=${scope}&skipCheckedWithinDays=${days}&workers=${workers}`;

class RunFeed extends EventTarget {
  static feeds: RunFeed[] = [];
  constructor(readonly url: string) { super(); if (url.startsWith('/api/runs/')) RunFeed.feeds.push(this); }
  close() {}
  send(type: string, data: unknown) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
}

const running: ActiveRunSnapshot = {
  id: 7, selection: 'not-run,incomplete,stale', status: 'running', sessionsCount: 2,
  processed: 2, total: 5, answered: 1, reused: 1, failed: 0, inputTokens: 3000, outputTokens: 18,
  elapsedMs: 4000, waitingRetry: null, workers: 4,
  jobsFinished: 2, jobsStopped: 0, jobsError: 0, jobsDeferred: 1, jobsSuperseded: 0, stopReason: null,
};

const queueFrame: QueueSnapshot = {
  descriptionCounts: { passedFromIntake: 6, passedFromJobPage: 2, invalid: 1, unchecked: 3 },
  intakeQueueDepth: 4, deferred: { count: 2, earliestRefreshAfter: '2026-12-07T14:32:01.000Z' },
  inFlight: [{ jobId: 'job-1', url: 'https://example.com/a', title: 'Queue Job', origin: 'intake', step: 'description-check' }],
  jev: null,
};

enableAutoUnmount(afterEach);
beforeEach(() => vi.stubGlobal('EventSource', RunFeed));
afterEach(() => {
  resetAgentStream(); resetRunStream(); dismissToast(); setJudgmentMode('inbox'); RunFeed.feeds = []; vi.unstubAllGlobals(); vi.useRealTimers();
});

test('renders Runs / Queue immediately and fills counts and the estimate when they arrive', async () => {
  let release!: (value: unknown) => void;
  const pending = new Promise(resolve => { release = resolve; });
  stubFetch({ '/api/jobs': { jobs: [] }, [defaultEstimate]: () => pending });
  const { wrapper } = await mountApp('/runs');
  expect(wrapper.get('h1').text()).toBe('Runs / Queue');
  expect(wrapper.get('nav a[href="/runs"]').text()).toBe('Runs / Queue');
  expect(wrapper.find('select').exists()).toBe(false);
  expect(wrapper.find('button').text()).not.toContain('Start fresh');
  const boxes = (name: string) => wrapper.get<HTMLInputElement>(`input[name="${name}"]`).element.checked;
  expect(boxes('not-run')).toBe(true);
  expect(boxes('incomplete')).toBe(true);
  expect(boxes('stale')).toBe(true);
  expect(boxes('stopped')).toBe(false);
  expect(boxes('invalid')).toBe(false);
  expect(boxes('all')).toBe(false);
  expect(wrapper.get<HTMLInputElement>('input[name="workers"]').element.value).toBe('4');
  const pipeline = wrapper.get('section[aria-labelledby="new-run-title"]');
  expect(pipeline.find('.judge-loader').exists()).toBe(true);
  expect(pipeline.text()).toContain('Counting Jobs and estimating');
  expect(pipeline.text()).not.toContain('up to');
  expect(wrapper.get('#queue-title').text()).toBe('Queue');
  release({ ...estimate });
  await flushPromises();
  expect(pipeline.find('.judge-loader').exists()).toBe(false);
  expect(wrapper.text()).toContain('Not run 4');
  expect(wrapper.text()).toContain('Incomplete 2');
  expect(wrapper.text()).toContain('Stale 1');
  expect(wrapper.text()).toContain('Stopped 3');
  expect(wrapper.text()).toContain('Invalid 5');
  expect(wrapper.text()).toContain('All 15');
  expect(wrapper.text()).toContain('up to 11 JEV calls · est. $0.0004');
  expect(wrapper.get('button[type="submit"]').attributes()).not.toHaveProperty('disabled');
});

test('All overrides the boxes, a disabled Pipeline blocks Start, and the estimate follows the selection', async () => {
  const calls = stubFetch({
    '/api/jobs': { jobs: [] },
    [defaultEstimate]: estimate,
    '/api/runs/estimate?all=true': { ...estimate, selection: 'all', matchingJobs: 15, estimatedCalls: 40, estimatedCostUsd: 0.001 },
    '/api/runs/estimate?selections=not-run,incomplete': { ...estimate, selection: 'not-run,incomplete', matchingJobs: 6, estimatedCalls: 9 },
    '/api/runs/estimate?selections=stopped': {
      ...estimate, pipelineEnabled: false, selection: 'stopped', matchingJobs: 3, issues: ['The Pipeline is disabled.'],
    },
  });
  const { wrapper } = await mountApp('/runs');
  await flushPromises();
  await wrapper.get('input[name="all"]').setValue(true);
  await flushPromises();
  expect(wrapper.get('input[name="not-run"]').attributes()).toHaveProperty('disabled');
  expect(calls.some(call => call.url === '/api/runs/estimate?all=true')).toBe(true);
  expect(wrapper.text()).toContain('up to 40 JEV calls · est. $0.0010');
  await wrapper.get('input[name="all"]').setValue(false);
  await flushPromises();
  expect(wrapper.get('input[name="not-run"]').attributes()).not.toHaveProperty('disabled');
  expect(wrapper.get<HTMLInputElement>('input[name="stale"]').element.checked).toBe(true);
  await wrapper.get('input[name="stale"]').setValue(false);
  await flushPromises();
  expect(wrapper.text()).toContain('up to 9 JEV calls');
  await wrapper.get('input[name="not-run"]').setValue(false);
  await wrapper.get('input[name="incomplete"]').setValue(false);
  await wrapper.get('input[name="stopped"]').setValue(true);
  await flushPromises();
  expect(wrapper.text()).toContain('The Pipeline is disabled.');
  expect(wrapper.get('.run-monitor a[href="/pipeline"]').text()).toContain('Pipeline');
  expect(wrapper.get('button[type="submit"]').attributes()).toHaveProperty('disabled');
  expect(wrapper.text()).not.toContain('Start fresh');
});

test('Refresh Run defaults to Visible Jobs and explains its scopes and check limits', async () => {
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, [defaultEstimate]: estimate,
    [refreshQuery('visible', 7, 4)]: refreshEstimate,
    [refreshQuery('all', 7, 4)]: { ...refreshEstimate, scope: 'all', pipelineEnabled: false, descriptionCheckAvailable: false },
    [refreshQuery('all', 0, 4)]: { ...refreshEstimate, scope: 'all', skipCheckedWithinDays: 0, matchingJobs: 10 },
  });
  const { wrapper } = await mountApp('/runs');
  const panel = wrapper.get('section[aria-labelledby="refresh-run-title"]');
  expect(panel.get('h2').text()).toBe('Refresh Run');
  expect(panel.findAll<HTMLInputElement>('input[type="radio"]').map(input => input.element.value)).toEqual(['visible', 'closed', 'inconclusive', 'all']);
  expect(panel.get<HTMLInputElement>('input[value="visible"]').element.checked).toBe(true);
  expect(panel.text()).toContain('Inbox, Starred, Started, and Applied');
  expect(panel.text()).toContain('Skips Archived, Closed, Stopped, Invalid, and Unchecked');
  expect(panel.text()).toContain('Closed Jobs whose result is not final');
  expect(panel.text()).toContain('Manually Archived Closed Jobs stay Archived if they reopen.');
  expect(panel.text()).not.toContain('below the cap');
  expect(panel.text()).toMatch(/Skip Jobs checked within the last\s+days/);
  const days = panel.get<HTMLInputElement>('input[name="skipCheckedWithinDays"]');
  expect(days.element.value).toBe('7');
  const workers = wrapper.findAll<HTMLInputElement>('input[name="workers"]');
  expect(workers.map(input => [input.element.value, input.element.min, input.element.max])).toEqual([['4', '1', '8']]);
  await panel.get('input[value="all"]').setValue(true);
  await flushPromises();
  expect(panel.text()).toContain('Meaningful changes will be reported as Inconclusive.');
  expect(panel.text()).toContain('Once the Pipeline is enabled, the next Pipeline Run that includes them scores them.');
  await days.setValue('0');
  await flushPromises();
  expect(panel.text()).toContain('10 matching Jobs');
  const estimateRequests = () => calls.filter(call => call.url.startsWith('/api/runs/refresh/estimate'));
  const before = estimateRequests().length;
  await days.setValue('-1');
  await flushPromises();
  expect(estimateRequests()).toHaveLength(before);
  expect(panel.get('button[type="submit"]').attributes()).toHaveProperty('disabled');
  expect(panel.text()).toContain('Enter 0 or a whole number of days.');
});

test('confirms Refresh Run scope, recency, workers and final Closed Jobs before starting over the shared stream', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, [defaultEstimate]: estimate,
    [refreshQuery('visible', 7, 4)]: refreshEstimate,
    [refreshQuery('closed', 0, 8)]: { ...refreshEstimate, scope: 'closed', skipCheckedWithinDays: 0, workers: 8,
      matchingJobs: 11, skippedFinal: 2, pipelineEnabled: false },
    '/api/runs/refresh/start': { run: { ...running, kind: 'refresh' }, resumed: false },
  });
  const { wrapper } = await mountApp('/runs');
  const form = wrapper.get('section[aria-labelledby="refresh-run-title"] form');
  await form.trigger('submit');
  expect(confirm).toHaveBeenLastCalledWith('Start a Refresh Run?\nVisible Jobs · not checked in 7 days · 4 workers · 6 Jobs');
  const starts = () => calls.filter(call => call.url === '/api/runs/refresh/start');
  expect(starts()).toHaveLength(0);
  await form.get('input[value="closed"]').setValue(true);
  await form.get('input[name="skipCheckedWithinDays"]').setValue('0');
  await wrapper.get('input[name="workers"]').setValue('8');
  await flushPromises();
  await form.trigger('submit');
  expect(confirm).toHaveBeenLastCalledWith('Start a Refresh Run?\nClosed Jobs · not checked in 0 days · 8 workers · 11 Jobs\n2 Closed Jobs skipped: result is final');
  expect(starts()).toHaveLength(0);
  expect(wrapper.findAll('button[type="submit"]').every(button => button.attributes('disabled') !== undefined)).toBe(true);
  RunFeed.feeds[0]!.dispatchEvent(new Event('open'));
  await flushPromises();
  expect(starts()).toHaveLength(1);
  expect(JSON.parse(starts()[0]!.init!.body as string)).toEqual({ scope: 'closed', skipCheckedWithinDays: 0, workers: 8 });
});

test('the days window does not apply to the Inconclusive scope, nor to the Inconclusive part of All', async () => {
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal('confirm', confirm);
  stubFetch({
    '/api/jobs': { jobs: [] }, [defaultEstimate]: estimate,
    [refreshQuery('visible', 7, 4)]: refreshEstimate,
    [refreshQuery('inconclusive', 0, 4)]: { ...refreshEstimate, scope: 'inconclusive', skipCheckedWithinDays: 0, matchingJobs: 23, skippedFinal: 1 },
    [refreshQuery('all', 7, 4)]: { ...refreshEstimate, scope: 'all', matchingJobs: 29 },
  });
  const { wrapper } = await mountApp('/runs');
  const form = wrapper.get('section[aria-labelledby="refresh-run-title"] form');
  const daysInput = () => form.find<HTMLInputElement>('input[name="skipCheckedWithinDays"]');
  await daysInput().setValue('-1');
  await form.get('input[value="inconclusive"]').setValue(true);
  await flushPromises();
  expect(daysInput().exists()).toBe(false);
  expect(form.text()).toContain('The days window does not apply to this scope.');
  expect(form.get('#refresh-inconclusive').text()).toContain('Skips Jobs still waiting for a 429 retry');
  expect(form.text()).toContain('23 matching Jobs');
  await form.trigger('submit');
  expect(confirm).toHaveBeenLastCalledWith('Start a Refresh Run?\nInconclusive · days window does not apply · 4 workers · 23 Jobs\n1 Closed Job skipped: result is final');
  await form.get('input[value="all"]').setValue(true);
  expect(daysInput().element.value).toBe('-1');
  await daysInput().setValue('7');
  await flushPromises();
  expect(form.text()).toContain('The window does not apply to the Inconclusive part of All.');
  await form.trigger('submit');
  expect(confirm).toHaveBeenLastCalledWith('Start a Refresh Run?\nAll · Visible and Closed Jobs not checked in 7 days, plus Inconclusive whenever checked · 4 workers · 29 Jobs');
});

test('confirms the worker count and estimate, then shows the live Run and Queue', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, '/api/jobs/counts': {},
    [defaultEstimate]: { ...estimate, resumableRun: { id: 7, sessionsCount: 1, pending: 5, stopReason: 'user_stopped', workers: 2 } },
    [refreshQuery('visible', 7, 2)]: { ...refreshEstimate, workers: 2 },
    '/api/runs/start': { run: running, resumed: true }, '/api/runs/stop': { stopping: true, runId: 7 },
  });
  const { wrapper, router } = await mountApp('/runs');
  const probe = RunFeed.feeds[0]!;
  expect(probe.url).toBe('/api/runs/stream');
  probe.send('state', { active: false, run: null });
  probe.send('queue', queueFrame);
  await flushPromises();
  expect(wrapper.text()).toContain('passed from Intake');
  expect(wrapper.text()).toContain('6');
  expect(wrapper.text()).toContain('passed from Job Page');
  expect(wrapper.text()).toContain('Intake queue · 4');
  expect(wrapper.text()).toContain('2 deferred Job Pages');
  expect(wrapper.text()).toContain('next retry');
  expect(wrapper.text()).toContain('Queue Job · Intake · description-check');
  const debug = wrapper.get('a[href="/judgment/job-1"]');
  expect(debug.text()).toBe('Debug');
  await debug.trigger('click');
  expect(judgmentMode.value).toBe('debug');
  await router.push('/runs');
  await flushPromises();
  expect(wrapper.text()).toContain('This will resume unfinished Run #7.');
  await wrapper.get('input[name="workers"]').setValue('2');
  const form = wrapper.get('form');
  await form.trigger('submit');
  expect(confirm).toHaveBeenCalledWith([
    'Start a Pipeline Run?',
    'Not run, Incomplete, Stale · 2 workers · 7 Jobs',
    'up to 11 JEV calls · est. $0.0004',
    'This will resume unfinished Run #7.',
  ].join('\n'));
  expect(calls.some(call => call.url === '/api/runs/start')).toBe(false);
  await form.trigger('submit');
  expect(calls.some(call => call.url === '/api/runs/start')).toBe(false);
  probe.dispatchEvent(new Event('open'));
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.url === '/api/runs/start')!.init!.body as string)).toEqual({
    selections: ['not-run', 'incomplete', 'stale'], workers: 2,
  });
  probe.send('state', { active: true, run: { ...running, workers: 2 } });
  await flushPromises();
  expect(wrapper.get('button[type="submit"]').attributes()).toHaveProperty('disabled');
  expect(wrapper.get('section[aria-labelledby="refresh-run-title"] button[type="submit"]').attributes()).toHaveProperty('disabled');
  expect(wrapper.get('input[name="scope"]').attributes()).toHaveProperty('disabled');
  expect(wrapper.get('input[name="skipCheckedWithinDays"]').attributes()).toHaveProperty('disabled');
  const live = wrapper.get('.run-live');
  expect(live.text()).toContain('Run #7 · Not run, Incomplete, Stale');
  expect(live.text()).toContain('Running');
  expect(live.text()).toContain('2 sessions');
  expect(live.text()).toContain('2 workers');
  expect(live.text()).toContain('2 / 5 40%');
  expect(wrapper.findAll('.stat .k').map(stat => stat.text())).toEqual(['Finished', 'Stopped', 'Error', 'Deferred', 'Answered', 'Reused', 'Failed', 'Tokens', 'Est. cost', 'Run time']);
  expect(live.text()).toContain('Deferred');
  const event = { at: '2026-11-22T10:20:30.000Z', kind: 'err', message: 'Example Job at Example Co: timeout' };
  const afterError = { ...running, workers: 2, processed: 3, failed: 1, jobsError: 1 };
  probe.send('log', { event, run: afterError });
  probe.send('log', { event: { ...event, kind: 'wait', message: 'Rate limit' }, run: { ...afterError, waitingRetry: { retryAt: new Date(Date.now() + 60_000).toISOString(), probing: true } } });
  await flushPromises();
  const log = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="Run event and error log"]');
  expect(log.element.value).toBe('10:20:30 ERR Example Job at Example Co: timeout\n10:20:30 WAIT Rate limit');
  expect(wrapper.text()).toContain('checking JEV availability');
  probe.send('state', { active: true, run: { ...afterError, waitingRetry: { retryAt: new Date(Date.now() + 60_000).toISOString(), probing: false } } });
  await flushPromises();
  expect(wrapper.text()).toMatch(/JEV 429 wait · retrying in \d+s/);
  const stop = wrapper.get('.run-stop');
  await stop.trigger('click');
  expect(calls.find(call => call.url === '/api/runs/stop')?.init?.body).toBe('{"runId":7,"sessionsCount":2}');
  probe.send('state', { active: true, run: { ...afterError, status: 'stopping' } });
  await flushPromises();
  expect(stop.text()).toBe('Stopping…');
  const countRequests = () => calls.filter(call => call.url.startsWith('/api/jobs/counts')).length;
  const beforeEnd = countRequests();
  probe.send('end', { active: false, run: { ...afterError, status: 'stopped', stopReason: 'user_stopped' } });
  probe.send('state', { active: false, run: null });
  await flushPromises();
  expect(countRequests()).toBe(beforeEnd + 1);
  expect(wrapper.get('.toast').text()).toContain('Run #7 stopped.');
  expect(wrapper.find('.run-stop').exists()).toBe(false);
  expect(wrapper.get('.run-live').text()).toContain('Stopped');
  expect(probe.url).toBe('/api/runs/stream');
  expect(wrapper.get('#queue-title').text()).toBe('Queue');
  await router.push('/inbox');
  await flushPromises();
  await router.push('/runs');
  await flushPromises();
  expect(wrapper.find('.run-live').exists()).toBe(false);
});

test('streams Refresh outcomes in the shared panel, locks both forms, and retains the summary after Stop', async () => {
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, [defaultEstimate]: estimate, [refreshQuery('visible', 7, 4)]: refreshEstimate,
    '/api/runs/stop': { stopping: true, runId: 8 },
  });
  const { wrapper } = await mountApp('/runs');
  const feed = RunFeed.feeds[0]!;
  const refresh: ActiveRunSnapshot = { ...running, kind: 'refresh', id: 8, selection: 'closed', processed: 0, total: 13, sessionsCount: 1,
    refresh: { ...refreshEstimate, scope: 'closed', matchingJobs: 13, pipelineEnabled: false,
      counters: { open: 0, updated: 0, enqueued: 0, closed: 0, reopened: 0, deferred: 0, inconclusive: 0, jevCalls: 0, skipped: 0, closedReasons: {}, inconclusiveReasons: {} } } };
  feed.send('state', { active: true, run: refresh });
  await flushPromises();
  expect(wrapper.get('a.sidebar-run').text()).toContain('Refresh Run · Closed Jobs');
  expect(wrapper.findAll('.run-monitor input, .run-monitor button[type="submit"]').every(input => input.attributes('disabled') !== undefined)).toBe(true);
  const live = wrapper.get('.run-live');
  expect(live.get('h2').text()).toBe('Refresh Run #8 · Closed Jobs');
  expect(live.text()).toContain('0 / 13 0%');
  const progress = { ...refresh, processed: 11, refresh: { ...refresh.refresh,
    counters: { open: 1, updated: 3, enqueued: 0, closed: 2, reopened: 2, deferred: 1, inconclusive: 1, jevCalls: 4, skipped: 2, closedReasons: { 'http-404': 2 }, inconclusiveReasons: { 'http-5xx': 1 } } } };
  expect(live.text()).not.toContain('by reason');
  feed.send('log', { event: { at: '2026-12-29T10:20:30.000Z', kind: 'prog', message: 'Example Job: reopened and updated' }, run: progress });
  await flushPromises();
  const stats = () => Object.fromEntries(live.findAll('dl .stat').map(stat => [stat.get('dt').text(), stat.get('dd').text()]));
  expect(stats()).toMatchObject({ Open: '1', 'Updated (enqueued)': '3 (0)', Closed: '2', Reopened: '2', 'Deferred (429)': '1',
    Inconclusive: '1', 'Fallback JEV calls': '4', Skipped: '2' });
  expect(stats()).not.toHaveProperty('Answered');
  expect(live.text()).toContain('A Job can count as both Reopened and Updated.');
  expect(live.text()).toContain('Enqueued also counts Jobs that got their Description from Intake, which are not Updated.');
  expect(live.get<HTMLTextAreaElement>('textarea').element.value).toContain('Example Job: reopened and updated');
  await live.get('.run-stop').trigger('click');
  expect(calls.find(call => call.url === '/api/runs/stop')?.init?.body).toBe('{"runId":8,"sessionsCount":1}');
  feed.send('end', { active: false, run: { ...progress, status: 'stopped', stopReason: 'user_stopped' } });
  feed.send('state', { active: false, run: null });
  await flushPromises();
  expect(live.text()).toContain('Stopped');
  expect(stats()['Updated (enqueued)']).toBe('3 (0)');
  expect(live.find('.run-stop').exists()).toBe(false);
  expect(wrapper.findAll('button[type="submit"]').every(button => button.attributes('disabled') === undefined)).toBe(true);
});

test('breaks Closed and Inconclusive down by reason, most frequent first, live and after the Run ends', async () => {
  stubFetch({ '/api/jobs': { jobs: [] }, [defaultEstimate]: estimate, [refreshQuery('visible', 7, 4)]: refreshEstimate });
  const { wrapper } = await mountApp('/runs');
  const feed = RunFeed.feeds[0]!;
  const run: ActiveRunSnapshot = { ...running, kind: 'refresh', id: 8, selection: 'all', refresh: { ...refreshEstimate, scope: 'all',
    counters: { open: 1, updated: 0, enqueued: 0, closed: 46, reopened: 0, deferred: 0, inconclusive: 3, jevCalls: 0, skipped: 0,
      closedReasons: { 'http-404': 2, 'ats-closed': 43, unreachable: 1 }, inconclusiveReasons: { 'bot-wall': 1, 'http-5xx': 2 } } } };
  const reasons = (name: string) => wrapper.findAll(`.run-live ul[aria-label="${name} by reason"] li`).map(item => item.text());
  const expectBreakdown = () => {
    expect(reasons('Closed')).toEqual(['43 ats-closed', '2 http-404', '1 unreachable']);
    expect(reasons('Inconclusive')).toEqual(['2 http-5xx', '1 bot-wall']);
  };
  feed.send('state', { active: true, run });
  await flushPromises();
  expectBreakdown();
  feed.send('end', { active: false, run: { ...run, status: 'completed' } });
  await flushPromises();
  expect(wrapper.get('.run-status').text()).toBe('Completed');
  expectBreakdown();
});

test('the sidebar card tracks Pipeline Runs, not background Intake', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const calls = stubFetch({ '/api/jobs': { jobs: [] }, '/api/jobs/counts': {}, '/api/prompts': [] });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.sidebar-run').exists()).toBe(false);
  const feed = RunFeed.feeds[0]!;
  feed.send('queue', { ...queueFrame, inFlight: [{ ...queueFrame.inFlight[0]!, origin: 'intake', title: 'Background Intake' }] });
  await flushPromises();
  expect(wrapper.find('.sidebar-run').exists()).toBe(false);
  expect(wrapper.get('nav a[href="/runs"]').classes()).not.toContain('nav-run-active');
  feed.send('state', { active: true, run: running });
  await flushPromises();
  const link = wrapper.get('a.sidebar-run');
  expect(link.attributes('href')).toBe('/runs');
  expect(link.text()).toContain('Running · 2 / 5 (40%)');
  expect(link.text()).toContain('Not run, Incomplete, Stale · 4 workers');
  expect(link.text()).not.toContain('Pipeline');
  expect(link.text()).not.toContain('Background Intake');
  expect(wrapper.get('nav a[href="/runs"]').classes()).toContain('nav-run-active');
  feed.send('log', {
    event: { at: '2026-11-22T10:20:30.000Z', kind: 'prog', message: 'Progress' },
    run: { ...running, processed: 3, jobsError: 1, waitingRetry: { retryAt: new Date(Date.now() + 30_000).toISOString(), probing: true } },
  });
  await flushPromises();
  expect(link.text()).toContain('Running · 2 / 5 (40%)');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(link.text()).toContain('checking JEV availability · 3 / 5 (60%)');
  expect(link.text()).toContain('1 error');
  feed.send('end', { active: false, run: { ...running, status: 'completed', processed: 5 } });
  await flushPromises();
  expect(wrapper.find('.sidebar-run').exists()).toBe(false);
  expect(wrapper.get('.toast').text()).toContain('Run #7 completed.');
  expect(calls.some(call => call.url.startsWith('/api/jobs/counts'))).toBe(true);
});
