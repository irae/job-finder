// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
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

class RunFeed extends EventTarget {
  static feeds: RunFeed[] = [];
  constructor(readonly url: string) { super(); if (url.startsWith('/api/runs/')) RunFeed.feeds.push(this); }
  close() {}
  send(type: string, data: unknown) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
}

const running: ActiveRunSnapshot = {
  id: 7, promptId: 0, promptTitle: 'Pipeline', selection: 'not-run,incomplete,stale', status: 'running', sessionsCount: 2,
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
  expect(wrapper.find('.judge-loader').exists()).toBe(true);
  expect(wrapper.text()).toContain('Counting Jobs and estimating');
  expect(wrapper.text()).not.toContain('up to');
  expect(wrapper.get('#queue-title').text()).toBe('Queue');
  release({ ...estimate });
  await flushPromises();
  expect(wrapper.find('.judge-loader').exists()).toBe(false);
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

test('confirms the worker count and estimate, then shows the live Run and Queue', async () => {
  vi.stubGlobal('EventSource', RunFeed);
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/jobs': { jobs: [] }, '/api/jobs/counts': {},
    [defaultEstimate]: { ...estimate, resumableRun: { id: 7, sessionsCount: 1, pending: 5, stopReason: 'user_stopped', workers: 2 } },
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

test('the sidebar card tracks only an active Pipeline Run', async () => {
  vi.stubGlobal('EventSource', RunFeed);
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
