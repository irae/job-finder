// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { activeRun, connectIfRunning, lastRun, logs, queue, resetRunStream, sidebarRun, startRunWithStream, stopRun, streamState } from '../../../ui/run-stream.ts';

class FakeEventSource extends EventTarget {
  static sources: FakeEventSource[] = [];
  closed = false;

  constructor(readonly url: string) {
    super();
    FakeEventSource.sources.push(this);
  }

  close() { this.closed = true; }

  send(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const run = {
  id: 7, promptId: 0, promptTitle: 'Pipeline', selection: 'not-run,incomplete', status: 'running',
  sessionsCount: 1, processed: 0, total: 1500, answered: 0, reused: 0, failed: 0,
  inputTokens: 0, outputTokens: 0, elapsedMs: 0, waitingRetry: null, workers: 4,
  jobsFinished: 0, jobsStopped: 0, jobsError: 0, jobsDeferred: 0, jobsSuperseded: 0, stopReason: null,
} as const;

const queueFrame = {
  descriptionCounts: { passedFromIntake: 1, passedFromJobPage: 0, invalid: 0, unchecked: 2 },
  intakeQueueDepth: 1, deferred: { count: 0, earliestRefreshAfter: null }, inFlight: [], jev: null,
};

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({})));
});
afterEach(() => {
  resetRunStream();
  FakeEventSource.sources = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('shares one feed and keeps it open when no Run is active', () => {
  connectIfRunning();
  connectIfRunning();
  expect(FakeEventSource.sources).toHaveLength(1);
  const source = FakeEventSource.sources[0]!;
  expect(source.url).toBe('/api/runs/stream');
  expect(streamState.value).toBe('connecting');
  source.send('queue', queueFrame);
  source.send('state', { active: false, run: null });
  expect(source.closed).toBe(false);
  expect(streamState.value).toBe('streaming');
  expect(queue.value).toEqual(queueFrame);
  expect(activeRun.value).toBeNull();
  expect(sidebarRun.value).toBeNull();
  connectIfRunning();
  expect(FakeEventSource.sources).toHaveLength(1);

  resetRunStream();
  expect(source.closed).toBe(true);
  expect(queue.value).toBeNull();
});

test('posts Start on the open feed and keeps that feed after the Run ends', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ run, resumed: false }, { status: 202 }));
  vi.stubGlobal('fetch', fetch);
  connectIfRunning();
  const starting = startRunWithStream({ selections: ['not-run', 'incomplete'], workers: 4 });
  expect(FakeEventSource.sources).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  const waiting = FakeEventSource.sources[0]!;
  waiting.dispatchEvent(new Event('open'));
  await starting;
  expect(fetch).toHaveBeenCalledWith('/api/runs/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: '{"selections":["not-run","incomplete"],"workers":4}',
  });
  waiting.send('state', { active: true, run });
  expect(streamState.value).toBe('streaming');
  expect(sidebarRun.value).toEqual(run);
  const final = { ...run, status: 'completed', processed: 1500 };
  waiting.send('log', { event: { at: '2026-11-22T10:20:30.000Z', kind: 'done', message: 'Run completed.' }, run });
  waiting.send('end', { active: false, run: final });
  waiting.send('state', { active: false, run: null });
  expect(waiting.closed).toBe(false);
  expect(lastRun.value).toEqual(final);
  expect(logs.value).toEqual(['10:20:30 DONE Run completed.']);
  expect(activeRun.value).toBeNull();
  expect(sidebarRun.value).toBeNull();
  expect(streamState.value).toBe('streaming');
});

test('leaves the feed open when Start is rejected', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'The Pipeline is disabled.' }, { status: 400 })));
  const starting = startRunWithStream({ all: true, workers: 4 });
  const waiting = FakeEventSource.sources[0]!;
  waiting.dispatchEvent(new Event('open'));
  await expect(starting).rejects.toThrow('The Pipeline is disabled.');
  expect(waiting.closed).toBe(false);
  expect(streamState.value).toBe('connecting');
});

test('a 409 leaves the Run already on the feed in place', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ error: 'A Pipeline Run is already active' }, { status: 409 }));
  vi.stubGlobal('fetch', fetch);
  connectIfRunning();
  const source = FakeEventSource.sources[0]!;
  source.dispatchEvent(new Event('open'));
  source.send('state', { active: true, run });
  await expect(startRunWithStream({ all: true, workers: 1 })).rejects.toThrow('A Pipeline Run is already active');
  expect(fetch).not.toHaveBeenCalled();
  expect(source.closed).toBe(false);
  expect(activeRun.value).toEqual(run);
});

test('does not post Start when the stream fails to open', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const starting = startRunWithStream({ selections: ['stale'], workers: 4 });
  const waiting = FakeEventSource.sources[0]!;
  waiting.dispatchEvent(new Event('error'));
  await expect(starting).rejects.toThrow('Could not open the Run stream');
  expect(fetch).not.toHaveBeenCalled();
  expect(waiting.closed).toBe(true);
  expect(streamState.value).toBe('error');
});

test('keeps only the newest 1,000 formatted lines and the final snapshot after completion', () => {
  connectIfRunning();
  const source = FakeEventSource.sources[0]!;
  source.send('state', { active: true, run });
  for (let n = 1; n <= 1001; n++) {
    source.send('log', {
      event: { at: '2026-11-22T10:20:30.000Z', kind: 'ok', message: `Job ${n}` },
      run: { ...run, processed: n },
    });
  }
  const final = { ...run, processed: 1001, status: 'completed' };
  source.send('end', { active: false, run: final });
  expect(logs.value).toHaveLength(1000);
  expect(logs.value[0]).toBe('10:20:30 OK Job 2');
  expect(logs.value.at(-1)).toBe('10:20:30 OK Job 1001');
  expect(lastRun.value).toEqual(final);
  expect(activeRun.value).toBeNull();
  expect(sidebarRun.value).toBeNull();
  expect(source.closed).toBe(false);
  expect(streamState.value).toBe('streaming');
});

test('keeps live progress separate from throttled sidebar progress and shows stopping immediately', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-22T10:20:30Z'));
  const fetch = vi.fn().mockResolvedValue(Response.json({ stopping: true, runId: 7 }, { status: 202 }));
  vi.stubGlobal('fetch', fetch);
  connectIfRunning();
  const source = FakeEventSource.sources[0]!;
  source.send('state', { active: true, run });
  const progress = (processed: number, status = 'running') => source.send('log', {
    event: { at: '2026-11-22T10:20:30.000Z', kind: 'prog', message: 'Progress' },
    run: { ...run, processed, status },
  });
  progress(5);
  await vi.advanceTimersByTimeAsync(9999);
  expect(activeRun.value?.processed).toBe(5);
  expect(sidebarRun.value?.processed).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(sidebarRun.value?.processed).toBe(5);
  progress(10);
  expect(sidebarRun.value?.processed).toBe(5);

  await stopRun({ id: run.id, sessionsCount: 2 });
  expect(fetch).toHaveBeenCalledWith('/api/runs/stop', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"runId":7,"sessionsCount":2}',
  });
  progress(10, 'stopping');
  expect(sidebarRun.value).toMatchObject({ status: 'stopping', processed: 10 });
  const final = { ...run, status: 'stopped', processed: 10 };
  source.send('end', { active: false, run: final });
  expect(sidebarRun.value).toBeNull();
  expect(lastRun.value).toEqual(final);
  await vi.advanceTimersByTimeAsync(10000);
  expect(sidebarRun.value).toBeNull();
});
