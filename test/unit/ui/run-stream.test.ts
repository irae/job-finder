// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { activeRun, connectIfRunning, lastRun, logs, resetRunStream, sidebarRun, startRunWithStream, stopRun, streamState } from '../../../ui/run-stream.ts';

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
  id: 7, promptId: 2, promptTitle: 'Example Prompt', selection: 'all', status: 'running',
  sessionsCount: 1, processed: 0, total: 1500, answered: 0, reused: 0, failed: 0,
  inputTokens: 0, outputTokens: 0, elapsedMs: 0, waitingRetry: null,
} as const;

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

test('shares one feed across callers and closes an idle probe', () => {
  connectIfRunning();
  connectIfRunning();
  expect(FakeEventSource.sources).toHaveLength(1);
  const source = FakeEventSource.sources[0]!;
  expect(source.url).toBe('/api/runs/stream');
  expect(streamState.value).toBe('connecting');
  source.send('state', { active: true, run });
  expect(streamState.value).toBe('streaming');
  expect(activeRun.value).toEqual(run);
  expect(sidebarRun.value).toEqual(run);
  connectIfRunning();
  expect(FakeEventSource.sources).toHaveLength(1);

  resetRunStream();
  expect(source.closed).toBe(true);
  connectIfRunning();
  const idle = FakeEventSource.sources[1]!;
  idle.send('state', { active: false, run: null });
  expect(idle.closed).toBe(true);
  expect(streamState.value).toBe('idle');
  expect(activeRun.value).toBeNull();
});

test('opens the waiting feed before posting Start, replacing any pending idle probe', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ run, resumed: false }, { status: 202 }));
  vi.stubGlobal('fetch', fetch);
  connectIfRunning();
  const starting = startRunWithStream(2, 'all');
  const [probe, waiting] = FakeEventSource.sources;
  expect(probe!.closed).toBe(true);
  const url = new URL(waiting!.url, 'http://localhost');
  expect(url.pathname).toBe('/api/runs/stream');
  expect(url.searchParams.get('wait')).toBe('true');
  const startKey = url.searchParams.get('startKey');
  expect(startKey).toBeTruthy();
  connectIfRunning();
  expect(FakeEventSource.sources).toHaveLength(2);
  expect(fetch).not.toHaveBeenCalled();

  waiting!.dispatchEvent(new Event('open'));
  await starting;
  expect(streamState.value).toBe('waiting');
  expect(fetch).toHaveBeenCalledWith('/api/runs/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Run-Start-Key': startKey }, body: '{"promptId":2,"selection":"all"}',
  });
  waiting!.send('state', { active: true, run });
  expect(streamState.value).toBe('streaming');
  expect(sidebarRun.value).toEqual(run);
});

test('closes the waiting feed and surfaces a validation error without reconnecting', async () => {
  const error = 'The Prompt requires a Profile';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error }, { status: 400 })));
  const starting = startRunWithStream(2, 'stale');
  const waiting = FakeEventSource.sources[0]!;
  waiting.dispatchEvent(new Event('open'));
  await expect(starting).rejects.toThrow(error);
  expect(waiting.closed).toBe(true);
  expect(streamState.value).toBe('error');
});

test.each([true, false])('retains the winner final stats and log when 409 arrives before end: %s', async responseFirst => {
  let respond!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { respond = resolve; });
  const fetch = vi.fn().mockReturnValue(response);
  vi.stubGlobal('fetch', fetch);
  const starting = startRunWithStream(2, 'all');
  const waiting = FakeEventSource.sources[0]!;
  waiting.dispatchEvent(new Event('open'));
  await Promise.resolve();
  expect(fetch).toHaveBeenCalledOnce();
  const conflict = async () => {
    respond(Response.json({ error: 'Parallel runs are disabled for now' }, { status: 409 }));
    await expect(starting).rejects.toThrow('Parallel runs are disabled for now');
  };
  if (responseFirst) await conflict();
  waiting.send('state', { active: true, run });
  const final = { ...run, status: 'completed', processed: 1500 };
  waiting.send('log', { event: { at: '2026-11-22T10:20:30.000Z', kind: 'done', message: 'Run completed.' }, run });
  waiting.send('end', { active: false, run: final });
  if (!responseFirst) await conflict();
  expect(FakeEventSource.sources).toHaveLength(1);
  expect(waiting.closed).toBe(true);
  expect(lastRun.value).toEqual(final);
  expect(logs.value).toEqual(['10:20:30 DONE Run completed.']);
  expect(activeRun.value).toBeNull();
});

test('does not post Start when the stream fails to open', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const starting = startRunWithStream(2, 'not-judged');
  const waiting = FakeEventSource.sources[0]!;
  waiting.dispatchEvent(new Event('error'));
  await expect(starting).rejects.toThrow('Could not open the Run stream');
  expect(fetch).not.toHaveBeenCalled();
  expect(waiting.closed).toBe(true);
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
  expect(source.closed).toBe(true);
  expect(streamState.value).toBe('idle');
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
