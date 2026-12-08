import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JevError } from '../../src/judgment/jev.ts';
import type { AppOptions } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { inject } from 'light-my-request';
import t from 'tap';
import { fixture, seedJobPage, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const prompt = {
  id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 10, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const url = (label: string) => `https://example.com/${label}`;
const answer = { model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: 100, output_tokens: 7 } };

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

async function setup(test: Pick<typeof t, 'teardown'>, labels: string[], options: AppOptions) {
  const app = testApp(test, options);
  const request = (options: Parameters<typeof inject>[1]) => inject(app.handler, options);
  const batch = JSON.parse(fixture('run-queue-jobs')) as { source: string; jobs: { url: string }[] };
  const urls = new Set(labels.map(url));
  await request({ method: 'POST', url: '/api/intake', payload: { ...batch, jobs: batch.jobs.filter(job => urls.has(job.url)) } });
  for (const label of labels) seedJobPage(app, url(label), label);
  await request({ method: 'PUT', url: '/api/prompts/1', payload: prompt });
  await setPipeline(app, { scoring: [1] });
  const start = (selection = 'all', startKey?: string) => request({ method: 'POST', url: '/api/runs/start',
    headers: startKey ? { 'x-run-start-key': startKey } : undefined, payload: { promptId: 1, selection } });
  const stop = (run?: { id: number; sessionsCount: number }) => request({ method: 'POST', url: '/api/runs/stop',
    payload: run && { runId: run.id, sessionsCount: run.sessionsCount } });
  return { ...app, request, start, stop };
}

async function listen(test: Pick<typeof t, 'teardown'>, app: Awaited<ReturnType<typeof setup>>) {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  test.teardown(() => { app.server.close(); app.server.closeAllConnections(); });
  return (wait = false, startKey?: string) => fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/runs/stream${wait ? '?wait=true' : ''}${startKey ? `&startKey=${startKey}` : ''}`,
    { signal: AbortSignal.timeout(5000) });
}

async function* frames(response: Response) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      pending += value;
      let end: number;
      while ((end = pending.indexOf('\n\n')) !== -1) {
        const [event, data] = pending.slice(0, end).split('\n');
        pending = pending.slice(end + 2);
        yield { event, data: data ? JSON.parse(data.slice(6)) : null };
      }
    }
  } finally { await reader.cancel(); }
}

t.test('estimates eligible Inbox Jobs and distinguishes Not judged and Stale Judgments', async t => {
  const app = testApp(t, { jev: async () => answer });
  const request = (options: Parameters<typeof inject>[1]) => inject(app.handler, options);
  const labels = ['fresh', 'stale', 'missing', 'invalid', 'archived'];
  await request({ method: 'POST', url: '/api/intake', payload: fixture('run-estimate-jobs') });
  for (const label of labels.filter(label => label !== 'missing')) seedJobPage(app, url(label), label === 'invalid' ? ' ' : label);
  await setJobFlags(app, url('archived'), { archived: true });
  await request({ method: 'PUT', url: '/api/prompts/1', payload: prompt });
  await setPipeline(app, { scoring: [1] });
  const estimate = (selection: string) => request(`/api/runs/estimate?promptId=1&selection=${selection}`);
  const first = await estimate('all');
  t.equal(first.statusCode, 200);
  if (first.statusCode !== 200) return;
  t.match(first.json(), { eligibleJobs: 2, matchingJobs: 2, unchecked: 1, invalid: 1, avgInputTokens: 3000,
    estimatedInputTokens: 6000, issues: [], resumableRun: null });
  t.ok(Math.abs(first.json().estimatedCostUsd - 0.000252) < 1e-12);
  await setJobFlags(app, url('stale'), { starred: true });
  await request({ method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } });
  seedJobPage(app, url('stale'), 'updated');
  t.match((await estimate('not-judged')).json(), { matchingJobs: 1, avgInputTokens: 100 });
  t.match((await estimate('stale')).json(), { matchingJobs: 1, avgInputTokens: 100 });
  await setJobFlags(app, url('fresh'), { applied: 'user-confirmed' });
  t.match((await estimate('all')).json(), { eligibleJobs: 1, matchingJobs: 1 });
  t.match((await estimate('not-judged')).json(), { eligibleJobs: 1, matchingJobs: 0 });
  await setJobFlags(app, url('fresh'), { applied: null });
  const started = await request({ method: 'POST', url: `/api/jobs/${encodeJobId(url('fresh'))}/apply` });
  t.equal(started.statusCode, 200);
  t.match((await estimate('all')).json(), { eligibleJobs: 1, matchingJobs: 1 });
  await setJobFlags(app, url('fresh'), { applied: null });
  t.equal((await estimate('wrong')).statusCode, 400);
  await request({ method: 'PUT', url: '/api/prompts/1', payload: { ...prompt, context: '<Job>\n<Profile>' } });
  t.match((await estimate('all')).json(), { issues: ['Missing Profile content. Save a Profile on Candidate and put it in use.'] });
  const start = (promptId: unknown) => request({ method: 'POST', url: '/api/runs/start', payload: { promptId, selection: 'all' } });
  t.equal((await start(1)).statusCode, 400);
  t.equal((await start('1')).statusCode, 400);
  t.equal((await start(999)).statusCode, 404);
  await setPipeline(app, { scoring: [] });
  await request({ method: 'PUT', url: '/api/prompts/1', payload: { ...prompt, archived: true } });
  t.equal((await estimate('all')).statusCode, 400);
});

t.test('Stale Run selection uses the newest digest but restored inputs are Answered in the Inbox', async t => {
  const calls: string[] = [];
  const app = await setup(t, ['a'], { jev: async ({ state }) => { calls.push(state); return answer; } });
  await setJobFlags(app, url('a'), { starred: true });
  const preview = () => app.request({ method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: url('a') } });
  t.equal((await preview()).statusCode, 200);
  seedJobPage(app, url('a'), 'b');
  t.equal((await preview()).statusCode, 200);
  seedJobPage(app, url('a'), 'a');
  t.match((await app.request(`/api/jobs/${encodeJobId(url('a'))}?view=inbox`)).json(), { judgments: [{ state: 'Answered' }] });
  t.match((await app.request('/api/runs/estimate?promptId=1&selection=stale')).json(), { matchingJobs: 1 });
  const stream = await listen(t, app);
  const feed = frames(await stream(true));
  t.equal((await app.start('stale')).statusCode, 202);
  t.match((await collect(feed)).at(-1), { data: { run: { status: 'completed', reused: 1 } } });
  t.same(calls, ['a', 'b']);
});

for (const stopOnFinalCall of [false, true]) {
  t.test(`a drained Run is not resumable after ${stopOnFinalCall ? 'Stop on the final call' : 'the tenth consecutive error'}`, async t => {
    t.capture(console, 'error');
    const entered = gate();
    const release = gate();
    let failing = true;
    const app = await setup(t, stopOnFinalCall ? ['a'] : Array.from({ length: 10 }, (_, i) => String(i).padStart(2, '0')), {
      jev: async () => {
        if (!failing) return answer;
        if (stopOnFinalCall) { entered.resolve(); await release.promise; }
        throw new Error('Synthetic JEV failure');
      },
    });
    const stream = await listen(t, app);
    const feed = frames(await stream(true));
    const { run } = (await app.start()).json();
    if (stopOnFinalCall) {
      await entered.promise;
      try { t.equal((await app.stop(run)).statusCode, 202); }
      finally { release.resolve(); }
    }
    t.match((await collect(feed)).at(-1), { event: 'event: end', data: { run: { processed: run.total, failed: run.total } } });
    t.match((await app.request('/api/runs/estimate?promptId=1&selection=not-judged')).json(), { matchingJobs: run.total, resumableRun: null });
    failing = false;
    const next = frames(await stream(true));
    const started = await app.start('not-judged');
    t.equal(started.statusCode, 202);
    if (started.statusCode !== 202) { await next.next(); await next.return(undefined); return; }
    t.match(started.json(), { resumed: false });
    t.not(started.json().run.id, run.id);
    t.match((await collect(next)).at(-1), { data: { run: { answered: run.total } } });
  });
}

t.test('streams from start, locks only Runs, drains on Stop, and resumes without retrying finished calls', async t => {
  const release = gate();
  const entered = gate();
  const enteredAgain = gate();
  const releaseAgain = gate();
  const called: string[] = [];
  const app = await setup(t, ['a', 'b', 'c'], { jev: async input => {
    called.push(input.state);
    if (input.state === 'a') { entered.resolve(); await release.promise; }
    if (input.state === 'c') { enteredAgain.resolve(); await releaseAgain.promise; }
    return answer;
  } });
  const stream = await listen(t, app);
  const idle = await stream();
  t.match(idle.headers.get('content-type'), /text\/event-stream/);
  t.equal(await idle.text(), 'event: state\ndata: {"active":false,"run":null}\n\n');
  const pending = await stream(true);
  if (!pending.ok) { t.fail('Expected a waiting stream'); await pending.body?.cancel(); return; }
  const first = frames(pending);
  t.match((await first.next()).value, { event: ': waiting' });
  try {
    const started = await app.start();
    t.equal(started.statusCode, 202);
    if (started.statusCode !== 202) return;
    const { run } = started.json();
    t.match((await first.next()).value, { event: 'event: state', data: { active: true, run: { id: run.id, total: 3 } } });
    t.match((await first.next()).value, { event: 'event: log', data: { event: { kind: 'start' } } });
    await entered.promise;
    const locked = await app.start();
    t.equal(locked.statusCode, 409);
    t.same(locked.json(), { error: 'Parallel runs are disabled for now' });
    await setJobFlags(app, url('b'), { starred: true });
    t.equal((await app.request({ method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('b'), promptId: 1, group: 'starred' } })).statusCode, 200);
    t.equal((await app.request({ method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: url('b') } })).statusCode, 200);
    t.equal((await app.request({ method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } })).statusCode, 200);
    const reconnect = frames(await stream());
    t.match((await reconnect.next()).value, { event: 'event: state', data: { active: true, run: { id: run.id } } });
    t.equal((await app.stop()).statusCode, 415);
    t.equal((await app.stop({ ...run, id: run.id + 1 })).statusCode, 409);
    t.match((await app.stop(run)).json(), { stopping: true, runId: run.id });
    t.match((await reconnect.next()).value, { event: 'event: state', data: { run: { status: 'stopping' } } });
    release.resolve();
    t.match((await reconnect.next()).value, { event: 'event: log', data: { event: { kind: 'ok' }, run: { answered: 1 } } });
    t.match((await reconnect.next()).value, { event: 'event: log', data: { event: { kind: 'stop' } } });
    t.match((await reconnect.next()).value, { event: 'event: end', data: { active: false, run: { status: 'stopped', processed: 1 } } });
    t.equal((await reconnect.next()).done, true);
    t.equal((await app.stop(run)).statusCode, 409);
    t.match((await app.request('/api/runs/estimate?promptId=1&selection=all')).json(), { matchingJobs: 2, resumableRun: { id: run.id } });
    const second = frames(await stream(true));
    t.match((await app.start()).json(), { resumed: true, run: { id: run.id, sessionsCount: 2, processed: 1, total: 3 } });
    await enteredAgain.promise;
    t.equal((await app.stop(run)).statusCode, 409, 'a delayed Stop cannot stop a newer session of the same Run');
    t.match((await second.next()).value, { event: ': waiting' });
    t.match((await second.next()).value, { event: 'event: state' });
    t.match((await second.next()).value, { data: { event: { kind: 'resume' } } });
    t.match((await second.next()).value, { data: { event: { kind: 'prog' }, run: { processed: 2, reused: 1 } } });
    releaseAgain.resolve();
    const resumedPackets = await collect(second);
    t.match(resumedPackets.at(-1), { event: 'event: end', data: { run: { status: 'completed', answered: 2, reused: 1, failed: 0 } } });
    t.same(called, ['a', 'b', 'c']);
    const history = (await app.request('/api/runs')).json();
    const result = history.runs.find((item: { id: number }) => item.id === run.id);
    t.match(result, { sessionsCount: 2, status: 'completed', stopReason: 'completed', inputTokens: 200, outputTokens: 14 });
    t.equal(result.calls.length, 2);
    t.match(result.calls[0], { url: url('a'), outcome: 'Answered', model: 'jev-test', requestBytes: /^[1-9]\d*$/ });
    t.not(result.calls[0].sessionId, result.calls[1].sessionId);
  } finally { release.resolve(); releaseAgain.resolve(); await first.return(undefined); }
});

async function collect(feed: ReturnType<typeof frames>) {
  const packets = [];
  for await (const packet of feed) packets.push(packet);
  return packets;
}

t.test('concurrent waiting feeds follow only the Run decided by their Start POST', async t => {
  const release = gate();
  t.teardown(release.resolve);
  const app = await setup(t, ['a'], { jev: async () => { await release.promise; return answer; } });
  const stream = await listen(t, app);
  const winner = frames(await stream(true));
  const started = await app.start();
  t.equal(started.statusCode, 202);
  const { run } = started.json();
  const waiting = frames(await stream(true, 'next'));
  const loser = frames(await stream(true, 'loser'));
  try {
    t.match((await waiting.next()).value, { event: ': waiting' });
    t.match((await loser.next()).value, { event: ': waiting' });
    t.equal((await app.start('all', 'loser')).statusCode, 409);
    release.resolve();
    t.match((await collect(winner)).at(-1), { event: 'event: end', data: { run: { id: run.id, status: 'completed' } } });
    const lost = await collect(loser);
    t.match(lost[0], { event: 'event: state', data: { active: true, run: { id: run.id } } });
    t.match(lost.at(-2), { event: 'event: log', data: { event: { kind: 'done' } } });
    t.match(lost.at(-1), { event: 'event: end', data: { run: { id: run.id, status: 'completed', answered: 1 } } });
    t.equal((await app.start('all', 'not-connected')).statusCode, 503);
    const next = await app.start('all', 'next');
    t.equal(next.statusCode, 202);
    if (next.statusCode !== 202) return;
    const id = next.json().run.id;
    t.not(id, run.id);
    const packets = await collect(waiting);
    t.match(packets[0], { event: 'event: state', data: { active: true, run: { id } } });
    t.match(packets[1], { event: 'event: log', data: { event: { kind: 'start' } } });
    t.match(packets.at(-1), { event: 'event: end', data: { run: { id, status: 'completed', reused: 1 } } });
  } finally { release.resolve(); await waiting.return(undefined); await loser.return(undefined); }
});

t.test('a stale zero-match Start leaves the stopped Run resumable in another Selection', async t => {
  let waiting = true;
  let now = Date.parse('2026-11-22T01:00:00Z');
  const app = await setup(t, ['a'], {
    jev: async () => {
      if (waiting) throw new JevError('HTTP 429', { requestBytes: 123, errorKind: 'http', httpStatus: 429 });
      return answer;
    },
    runTiming: {
      now: () => now,
      sleep: async (_ms, signal) => {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      },
    },
  });
  const stream = await listen(t, app);
  const feed = frames(await stream(true));
  const { run } = (await app.start()).json();
  for await (const packet of feed) {
    if (packet.data?.event?.kind === 'wait') t.equal((await app.stop(run)).statusCode, 202);
    if (packet.event === 'event: end') t.match(packet.data.run, { status: 'stopped', processed: 0 });
  }
  const estimate = (selection: string) => app.request(`/api/runs/estimate?promptId=1&selection=${selection}`);
  t.match((await estimate('not-judged')).json(), { matchingJobs: 1, resumableRun: { id: run.id } });
  await setJobFlags(app, url('a'), { starred: true });
  waiting = false;
  now += 60_000;
  t.equal((await app.request({ method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('a'), promptId: 1, group: 'starred' } })).statusCode, 200);
  t.equal((await app.start('not-judged')).statusCode, 400);
  t.match((await estimate('all')).json(), { matchingJobs: 1, resumableRun: { id: run.id, sessionsCount: 1 } });
});

t.test('oversized Retry-After falls back to backoff, normal Retry-After is honored, and Stop preserves 429-only Jobs', async t => {
  t.capture(console, 'error');
  const delays: number[] = [];
  const calls: string[] = [];
  const app = await setup(t, ['a', 'b'], {
    jev: async input => {
      calls.push(input.state);
      if (calls.length <= 2) throw new JevError('HTTP 429', { requestBytes: 123, errorKind: 'http', httpStatus: 429,
        retryAfterMs: calls.length === 2 ? 120_000 : 8_640_000_000_000_000 });
      return answer;
    },
    runTiming: { now: () => Date.parse('2026-11-22T01:00:00Z'), sleep: async (ms, signal) => {
      delays.push(ms);
      if (delays.length === 2) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    } },
  });
  const stream = await listen(t, app);
  const feed = frames(await stream(true));
  const { run } = (await app.start()).json();
  const { id } = run;
  let waits = 0;
  for await (const packet of feed) {
    if (packet.data?.event?.kind === 'wait') {
      if (++waits === 1) t.equal(packet.data.event.meta.delayMs, 2000);
      if (waits === 2) {
        t.equal(packet.data.event.meta.delayMs, 120_000);
        t.match(packet.data.run, { processed: 0, failed: 0, waitingRetry: { retryAt: '2026-11-22T01:02:00.000Z' } });
        t.equal((await app.stop(run)).statusCode, 202);
      }
    }
    if (packet.event === 'event: end') t.match(packet.data.run, { status: 'stopped', processed: 0, waitingRetry: null });
  }
  t.same(delays, [2000, 120_000]);
  const resumed = frames(await stream(true));
  t.match((await app.start()).json(), { resumed: true, run: { id, total: 2 } });
  const packets = await collect(resumed);
  t.match(packets.at(-1), { event: 'event: end', data: { run: { status: 'completed', answered: 2, failed: 0 } } });
  t.same(calls, ['a', 'a', 'a', 'b']);

  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'), { readOnly: true });
  try {
    t.same(db.prepare('SELECT selection, answered, failed, stop_reason FROM run_sessions ORDER BY id').all().map(row => ({ ...row })), [
      { selection: 'all', answered: 0, failed: 0, stop_reason: 'user_stopped' },
      { selection: 'all', answered: 2, failed: 0, stop_reason: 'completed' },
    ]);
    t.same(db.prepare('SELECT kind FROM run_events ORDER BY id').all().map(row => row.kind),
      ['start', 'wait', 'wait', 'stop', 'resume', 'ok', 'ok', 'done']);
    t.same(db.prepare('SELECT http_status, error_kind, request_bytes FROM run_calls ORDER BY id LIMIT 2').all().map(row => ({ ...row })),
      Array.from({ length: 2 }, () => ({ http_status: 429, error_kind: 'http', request_bytes: 123 })));
    t.equal(db.prepare('SELECT COUNT(*) AS n FROM judgments').get()?.n, 2);
  } finally { db.close(); }
});

t.test('Resume skips already counted reuse and records the inputs of each session', async t => {
  t.capture(console, 'error');
  let shouldWait = true;
  const calls: string[] = [];
  let now = Date.parse('2026-11-22T01:00:00Z');
  const app = await setup(t, ['a', 'b'], {
    jev: async input => {
      calls.push(input.state);
      if (shouldWait && input.state.startsWith('b')) throw new JevError('HTTP 429', { requestBytes: 123, errorKind: 'http', httpStatus: 429 });
      return answer;
    },
    runTiming: {
      now: () => now,
      sleep: async (_ms, signal) => {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      },
    },
  });
  const ids: Record<string, number> = {};
  for (const title of ['First', 'Second']) {
    ids[title] = (await app.request({ method: 'POST', url: '/api/candidate/documents',
      payload: { kind: 'profile', title, markdown: 'Same Profile' } })).json().id;
  }
  const select = (title: string) => app.request({ method: 'POST', url: `/api/candidate/documents/${ids[title]}/use`, payload: {} });
  const save = (threshold: number) => app.request({ method: 'PUT', url: '/api/prompts/1',
    payload: { ...prompt, context: '<Job>\n<Profile>', questions: [{ ...prompt.questions[0], threshold }] } });
  t.equal((await select('First')).statusCode, 200);
  t.equal((await save(0.5)).statusCode, 200);
  await setJobFlags(app, url('a'), { starred: true });
  t.equal((await app.request({ method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('a'), promptId: 1, group: 'starred' } })).statusCode, 200);

  const stream = await listen(t, app);
  const first = frames(await stream(true));
  const { run } = (await app.start()).json();
  for await (const packet of first) {
    if (packet.data?.event?.kind === 'wait') t.equal((await app.stop(run)).statusCode, 202);
    if (packet.event === 'event: end') t.match(packet.data.run, { status: 'stopped', processed: 1, total: 2, reused: 1 });
  }

  t.equal((await select('Second')).statusCode, 200);
  t.equal((await save(0.8)).statusCode, 200);
  t.match((await app.request('/api/runs/estimate?promptId=1&selection=all')).json(),
    { matchingJobs: 1, resumableRun: { id: run.id, processed: 1 } });
  shouldWait = false;
  now += 60_000;
  const second = frames(await stream(true));
  t.match((await app.start()).json(), { resumed: true, run: { id: run.id, processed: 1, total: 2 } });
  const packets = await collect(second);
  t.match(packets.at(-1), { event: 'event: end', data: { run: { status: 'completed', processed: 2, total: 2, reused: 1, answered: 1 } } });
  t.same(calls, ['a\nSame Profile', 'b\nSame Profile', 'b\nSame Profile']);
  const stored = (await app.request('/api/runs')).json().runs.find((item: { id: number }) => item.id === run.id);
  t.match(stored, { jobs: 2, reused: 1, answered: 1 });
  t.same(stored.calls.map((call: { url: string }) => call.url), [url('b'), url('b')]);

  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'), { readOnly: true });
  try {
    t.same(db.prepare(`SELECT profile_path, json_extract(prompt_snapshot, '$.questions[0].threshold') AS threshold
      FROM run_sessions WHERE run_id = ? ORDER BY session_number`).all(run.id).map(row => ({ ...row })), [
      { profile_path: null, threshold: 0.5 }, { profile_path: null, threshold: 0.8 },
    ]);
  } finally { db.close(); }
});

t.test('a Job Metadata change keeps the Run resume identity and does not reopen a processed Job', async t => {
  const release = gate();
  const entered = gate();
  t.teardown(release.resolve);
  const states: string[] = [];
  const app = await setup(t, ['a', 'b', 'c'], { jev: async ({ state }) => {
    states.push(state);
    if (state.startsWith('a')) { entered.resolve(); await release.promise; }
    return answer;
  } });
  const intake = (label: string, skills: string[]) => app.request({ method: 'POST', url: '/api/intake',
    payload: { source: 'synthetic', jobs: [{ url: url(label), skills }] } });
  for (const label of ['a', 'b', 'c']) await intake(label, ['Vue']);
  t.equal((await app.request({ method: 'PUT', url: '/api/prompts/1', payload: { ...prompt, context: '<Job>\n<JobMetadata>' } })).statusCode, 200);
  const stream = await listen(t, app);
  const first = frames(await stream(true));
  const { run } = (await app.start()).json();
  await entered.promise;
  t.equal((await app.stop(run)).statusCode, 202);
  release.resolve();
  t.match((await collect(first)).at(-1), { data: { run: { status: 'stopped', processed: 1 } } });

  await intake('a', ['TypeScript']);
  await intake('b', ['TypeScript']);
  const estimate = (selection: string) => app.request(`/api/runs/estimate?promptId=1&selection=${selection}`);
  t.match((await estimate('all')).json(), { matchingJobs: 2, resumableRun: { id: run.id, processed: 1 } });
  const second = frames(await stream(true));
  t.match((await app.start()).json(), { resumed: true, run: { id: run.id, processed: 1, total: 3 } });
  t.match((await collect(second)).at(-1), { data: { run: { status: 'completed', answered: 3 } } });
  const metadata = (skills: string) => `Skills: ${skills}`;
  t.same(states, [`a\n${metadata('Vue')}`, `b\n${metadata('TypeScript')}`, `c\n${metadata('Vue')}`]);

  t.match((await app.request(`/api/jobs/${encodeJobId(url('a'))}?view=inbox`)).json(), { judgments: [{ state: 'Stale' }] });
  t.match((await estimate('stale')).json(), { matchingJobs: 1, resumableRun: null });
});

t.test('saving Candidate Preferences leaves a running Run on its original preferences and changes resume identity for the next Run', async t => {
  const enteredFirst = gate();
  const enteredSecond = gate();
  const releaseFirst = gate();
  const releaseSecond = gate();
  t.teardown(releaseFirst.resolve);
  t.teardown(releaseSecond.resolve);
  const states: string[] = [];
  const app = await setup(t, ['a', 'b', 'c'], { jev: async ({ state }) => {
    states.push(state);
    if (states.length === 1) { enteredFirst.resolve(); await releaseFirst.promise; }
    if (states.length === 2) { enteredSecond.resolve(); await releaseSecond.promise; }
    return answer;
  } });
  const write = (markdown: string) => setCandidateDocument(app, 'preferences', markdown);
  await write('First');
  t.equal((await app.request({ method: 'PUT', url: '/api/prompts/1', payload: { ...prompt, context: '<Job>\n<CandidatePreferences>' } })).statusCode, 200);
  const stream = await listen(t, app);
  const first = frames(await stream(true));
  const { run } = (await app.start()).json();
  await enteredFirst.promise;
  await write('Second');
  releaseFirst.resolve();
  await enteredSecond.promise;
  t.equal((await app.stop(run)).statusCode, 202);
  releaseSecond.resolve();
  t.match((await collect(first)).at(-1), { data: { run: { status: 'stopped', processed: 2 } } });
  t.same(states, ['a\nFirst', 'b\nFirst']);

  const estimate = () => app.request('/api/runs/estimate?promptId=1&selection=all');
  t.match((await estimate()).json(), { matchingJobs: 3, resumableRun: null });
  const second = frames(await stream(true));
  t.match((await app.start()).json(), { resumed: false, run: { processed: 0, total: 3 } });
  t.match((await collect(second)).at(-1), { data: { run: { status: 'completed', answered: 3 } } });
  t.same(states.slice(2), ['a\nSecond', 'b\nSecond', 'c\nSecond']);

  await write('First');
  t.match((await estimate()).json(), { matchingJobs: 1, resumableRun: { id: run.id, processed: 2 } });
  const restored = frames(await stream(true));
  t.match((await app.start()).json(), { resumed: true, run: { id: run.id, processed: 2, total: 3 } });
  t.match((await collect(restored)).at(-1), { data: { run: { status: 'completed', answered: 3 } } });
  t.same(states.slice(5), ['c\nFirst']);
});

t.test('failed finalization persists an internal stop so Start resumes without repeated attempts', async t => {
  t.capture(console, 'error');
  const entered = gate();
  const release = gate();
  const calls: string[] = [];
  const app = await setup(t, ['a', 'b'], { jev: async input => {
    calls.push(input.state);
    if (input.state === 'a') {
      entered.resolve();
      await release.promise;
      throw new Error('Synthetic JEV failure');
    }
    return answer;
  } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_user_stop BEFORE UPDATE ON runs WHEN NEW.stop_reason = 'user_stopped'
      BEGIN SELECT RAISE(ABORT, 'synthetic finalization failure'); END`);
    const stream = await listen(t, app);
    const feed = frames(await stream(true));
    const { run } = (await app.start()).json();
    await entered.promise;
    t.equal((await app.stop(run)).statusCode, 202);
    release.resolve();
    t.match((await collect(feed)).at(-1), { event: 'event: end', data: { run: { status: 'stopped', failed: 1 } } });
    t.match((await app.request('/api/runs')).json().runs[0], { status: 'stopped', stopReason: 'internal_error' });
    const resumed = frames(await stream(true));
    t.match((await app.start()).json(), { resumed: true, run: { id: run.id, processed: 1 } });
    t.match((await collect(resumed)).at(-1), { event: 'event: end', data: { run: { status: 'completed', answered: 1, failed: 1 } } });
    t.same(calls, ['a', 'b']);
  } finally { release.resolve(); db.close(); }
});

t.test('an unwritable final status is not published as terminal and keeps Start locked', async t => {
  t.capture(console, 'error');
  const app = await setup(t, ['a'], { jev: async () => answer });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_finalization BEFORE UPDATE ON runs WHEN NEW.ended_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'synthetic finalization failure'); END`);
    const stream = await listen(t, app);
    const feed = frames(await stream(true));
    const { run } = (await app.start()).json();
    let failure;
    for await (const packet of feed) {
      if (packet.event === 'event: end') break;
      if (packet.data?.run?.status === 'finalization-failed') { failure = packet; break; }
    }
    t.match(failure, { event: 'event: state', data: { active: true, run: { id: run.id, answered: 1 } } });
    t.match((await app.request('/api/runs')).json().runs[0], { status: 'running', answered: 1 });
    t.equal((await app.start()).statusCode, 409);
    t.equal((await app.stop(run)).statusCode, 503);
  } finally { db.close(); }
});

t.test('closing the app ends an idle waiting stream', async t => {
  const app = await setup(t, ['a'], {});
  const stream = await listen(t, app);
  const feed = frames(await stream(true));
  t.match((await feed.next()).value, { event: ': waiting' });
  await app.close();
  t.equal((await feed.next()).done, true);
});

t.test('an Answered Job resets the error streak; a Prompt edit starts a new Run after the circuit breaker', async t => {
  t.capture(console, 'error');
  const labels = Array.from({ length: 27 }, (_, i) => String(i).padStart(2, '0'));
  let failing = true;
  const app = await setup(t, labels, { jev: async input => {
    if (failing && input.state !== '09') throw new Error('Synthetic network failure');
    return answer;
  } });
  const stream = await listen(t, app);
  const first = frames(await stream(true));
  const { run } = (await app.start()).json();
  const packets = await collect(first);
  t.match(packets.at(-1), { event: 'event: end', data: { run: { status: 'stopped', processed: 20, answered: 1, failed: 19 } } });
  t.match((await app.request('/api/runs')).json().runs[0], { stopReason: 'consecutive_errors' });
  t.match((await app.request('/api/runs/estimate?promptId=1&selection=all')).json(), { matchingJobs: 7, resumableRun: { id: run.id } });
  await app.request({ method: 'PUT', url: '/api/prompts/1', payload: { ...prompt, context: 'Updated: <Job>' } });
  t.match((await app.request('/api/runs/estimate?promptId=1&selection=all')).json(), { matchingJobs: 27, resumableRun: null });
  failing = false;
  const second = frames(await stream(true));
  const next = (await app.start()).json();
  t.match(next, { resumed: false, run: { sessionsCount: 1, total: 27 } });
  t.not(next.run.id, run.id);
  const freshPackets = await collect(second);
  t.match(freshPackets.filter(packet => packet.data?.event?.kind === 'prog'), [
    { data: { event: { message: /^25\/27 · 25 answered · 0 reused · 0 failed · .*\/s · ETA/ }, run: { processed: 25 } } },
  ]);
  t.match(freshPackets.at(-1), { data: { run: { status: 'completed', answered: 27, failed: 0 } } });
});

t.test('a telemetry write failure rolls back the corresponding Judgment', async t => {
  t.capture(console, 'error');
  const app = await setup(t, ['a'], { jev: async () => answer });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_call BEFORE INSERT ON run_calls BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`);
    const stream = await listen(t, app);
    const feed = frames(await stream(true));
    t.equal((await app.start()).statusCode, 202);
    t.match((await collect(feed)).at(-1), { event: 'event: end', data: { run: { status: 'stopped', answered: 0 } } });
    const history = (await app.request('/api/runs')).json();
    t.match(history, { totals: { judgmentRows: 0, calls: 0 }, runs: [{ calls: [], answered: 0 }] });
    t.same(db.prepare('SELECT kind FROM run_events ORDER BY id').all().map(row => row.kind), ['start', 'stop']);
  } finally { db.close(); }
});
