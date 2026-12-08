import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi, type TestContext } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { CandidateStore } from '../../../src/store/candidate.ts';
import { JobPageStore } from '../../../src/store/job-pages.ts';
import { JobStore } from '../../../src/store/jobs.ts';
import { JudgmentStore } from '../../../src/store/judgments.ts';
import { RunStore } from '../../../src/store/runs.ts';
import { encodeJobId } from '../../../src/jobs/job-id.ts';
import { DEFAULT_PIPELINE_YAML } from '../../../src/pipeline/definition.ts';
import { createPipelineEngine } from '../../../src/pipeline/engine.ts';
import type { Jev, JevInput } from '../../../src/judgment/jev.ts';
import type { PageFetcher } from '../../../src/jobpages/fetch.ts';

const answer = (input: JevInput, noul = 0.9) => ({ model: 'test', answers: Object.fromEntries(Object.entries(input.questions).map(([id, question]) => [id,
  question.type === 'noul' ? { type: 'noul', noul } : { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 },
])) });

function setup(t: TestContext, jev: Jev = async input => answer(input), fetchPage: PageFetcher = async () => { throw new Error('Unexpected fetch'); }) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-engine-'));
  const db = openDatabase(dir);
  const judgments = new JudgmentStore(db, new CandidateStore(db), new RunStore(db));
  const pages = new JobPageStore(db, dir);
  const jobs = new JobStore(db, dir);
  for (const id of [1, 2, 3]) judgments.savePrompt({ id, title: `Prompt ${id}`, summary: '', context: id === 3 ? '<Outlet>' : '<Job>', archived: false, enabled: false,
    questions: [{ id, instructions: `Question ${id}`, kind: id === 3 ? 'score' : 'noul', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false,
      criteria: id === 3 ? [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] : [] }] });
  judgments.savePipeline(DEFAULT_PIPELINE_YAML, { descriptionCheck: 1, finalScore: 3, steps: { scoring: [2] } });
  const engine = createPipelineEngine(db, pages, judgments, jev, fetchPage);
  t.onTestFinished(async () => { await engine.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const intake = (url: string, description?: string) => {
    const job = description === undefined ? { url } : { url, description };
    jobs.save('test', job, JSON.stringify(job));
    return encodeJobId(url);
  };
  return { engine, intake, jobs, judgments, pages };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

test('a Run can detach from an Intake lease while Preview shares the original outcome', async t => {
  const began = deferred();
  const release = deferred();
  let checked = 0;
  const { engine, intake } = setup(t, async input => {
    if (input.questions[1]) { checked++; began.resolve(); await release.promise; }
    return answer(input);
  });
  const id = intake('https://example.org/lease', 'A clear description');
  const steps: [string, string | null][] = [];
  const unsubscribe = engine.subscribe(() => {
    for (const job of engine.inspect().inFlight) steps.push([job.origin, job.step]);
  });
  const owner = engine.runAttempt(id, { origin: 'intake' });
  try {
    await began.promise;
    const stop = new AbortController();
    const run = engine.runAttempt(id, { origin: 'run', signal: stop.signal });
    const preview = engine.runAttempt(id, { origin: 'preview' });
    stop.abort();
    expect(await run).toEqual({ status: 'interrupted' });
    release.resolve();
    const result = await owner;
    expect(result).toEqual({ status: 'finished' });
    expect(await preview).toBe(result);
    expect(checked).toBe(1);
    expect(steps).toContainEqual(['intake', 'intake-check']);
    expect(steps.every(([origin]) => origin === 'intake')).toBe(true);
    expect(engine.inspect().inFlight).toEqual([]);
  } finally { unsubscribe(); release.resolve(); }
});

test('backend picking balances resolved hosts, caps shared capacity, and wakes when a slot releases', async t => {
  const releases = new Map<string, ReturnType<typeof deferred>>();
  const fetched = new Set<string>();
  const { engine, intake, pages } = setup(t, undefined, async url => {
    fetched.add(url);
    await releases.get(url)?.promise;
    return { kind: 'page', via: 'http', status: 404, finalUrl: url, contentType: null, body: Buffer.alloc(0) };
  });
  const greenhouse = (id: number) => `https://${id % 2 ? 'boards' : 'job-boards'}.greenhouse.io/org/jobs/${id}`;
  const urls = [1, 2, 3, 4, 5].map(greenhouse);
  const ids = urls.map(url => intake(url));
  const other = intake('https://example.org/other');
  const cached = intake(greenhouse(6));
  const passed = intake(greenhouse(7), 'A passed Intake description');
  pages.recordCheck(greenhouse(7), 'intake', 'passed');
  pages.save(greenhouse(6), { via: 'http', status: 404, finalUrl: greenhouse(6), contentType: null, body: Buffer.alloc(0), fetchedAt: '2026-01-01' }, null);
  for (const url of urls) releases.set(url, deferred());
  const working = ids.slice(0, 3);
  try {
    const first = engine.runAttempt(working[0]!, { origin: 'intake' });
    expect(engine.pickNext([ids[1]!, other])).toBe(other);
    expect(engine.pickNext([ids[1]!, ids[2]!])).toBe(ids[1]);
    const second = engine.runAttempt(working[1]!, { origin: 'run' });
    expect(engine.pickNext([ids[2]!, other])).toBe(other);
    const third = engine.runAttempt(working[2]!, { origin: 'run' });
    expect(engine.pickNext(ids.slice(3))).toBeUndefined();
    expect(engine.pickNext([ids[3]!, cached])).toBe(cached);
    expect(engine.pickNext([ids[3]!, passed])).toBe(passed);
    expect(engine.pickNext([ids[3]!, working[0]!])).toBe(working[0]);
    const waiting = engine.runAttempt(ids[4]!, { origin: 'preview' });
    await new Promise(resolve => setImmediate(resolve));
    expect(fetched).toEqual(new Set(urls.slice(0, 3)));
    const ready = engine.waitForChange();
    releases.get(urls[0]!)!.resolve();
    await ready;
    await first;
    expect(fetched).toContain(urls[4]);
    expect(engine.pickNext([ids[3]!])).toBeUndefined();
    releases.get(urls[1]!)!.resolve();
    releases.get(urls[2]!)!.resolve();
    releases.get(urls[4]!)!.resolve();
    await Promise.all([second, third, waiting]);
    expect(engine.pickNext([ids[3]!])).toBe(ids[3]);
  } finally { for (const release of releases.values()) release.resolve(); }
});

test('a new Intake revision supersedes the Run lease and publishes only the new attempt', async t => {
  const began = deferred();
  const release = deferred();
  const url = 'https://example.org/new-revision';
  const { engine, intake, judgments, jobs } = setup(t, async input => {
    if (input.state === 'Old description') { began.resolve(); await release.promise; }
    return answer(input);
  });
  const id = intake(url, 'Old description');
  const run = engine.runAttempt(id, { origin: 'run' });
  try {
    await began.promise;
    intake(url, 'New description');
    engine.supersede(id);
    const next = engine.runAttempt(id, { origin: 'intake' });
    expect(jobs.pipelineAttempt(url)).toBeNull();
    release.resolve();
    expect(await run).toEqual({ status: 'superseded' });
    expect(await next).toEqual({ status: 'finished' });
    expect(judgments.evidence(url)?.description.text).toBe('New description');
    expect(jobs.pipelineAttempt(url)?.intakeRevision).toBe(2);
  } finally { release.resolve(); }
});

test('stopping an owned Run attempt preserves the last published attempt', async t => {
  const began = deferred();
  const release = deferred();
  const url = 'https://example.org/stopped-run';
  const { engine, intake, jobs } = setup(t, async input => {
    if (input.state === 'Replacement description') { began.resolve(); await release.promise; }
    return answer(input);
  });
  const id = intake(url, 'Original description');
  await engine.runAttempt(id, { origin: 'intake' });
  const published = jobs.pipelineAttempt(url);
  intake(url, 'Replacement description');
  const stop = new AbortController();
  const run = engine.runAttempt(id, { origin: 'run', signal: stop.signal });
  try {
    await began.promise;
    stop.abort();
    expect(await run).toEqual({ status: 'interrupted' });
    release.resolve();
    await engine.close();
    expect(jobs.pipelineAttempt(url)).toEqual(published);
  } finally { release.resolve(); }
});

test('a deferred Run resumes with its session snapshot after Stop, without recording more Run telemetry', async t => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  let attempts = 0;
  const url = 'https://example.org/deferred-run';
  const body = readFileSync(new URL('../../fixtures/job-pages/json-ld.html', import.meta.url));
  const { engine, intake, judgments, jobs } = setup(t, async input => answer(input, input.state === 'Weak description' ? 0.1 : 0.9), async () => {
    return ++attempts === 1 ? { kind: 'rate-limited', status: 429, retryAfter: '1' }
      : { kind: 'page', via: 'http', status: 200, finalUrl: url, contentType: 'text/html', body };
  });
  try {
    const id = intake(url, 'Weak description');
    const snapshot = await engine.snapshotConfig();
    judgments.savePipeline(DEFAULT_PIPELINE_YAML, { descriptionCheck: null, finalScore: null, steps: { scoring: [] } });
    const steps: string[] = [];
    const calls: number[] = [];
    const stop = new AbortController();
    const result = await engine.runAttempt(id, { origin: 'run', signal: stop.signal, snapshot,
      onStep: step => steps.push(step), commitCall: (call, save) => { calls.push(call.promptId); save?.(); } });
    expect(result).toEqual({ status: 'deferred', refreshAfter: expect.any(String) });
    expect(steps).toEqual(['intake-check', 'fetch-page']);
    expect(engine.inspect().deferred).toMatchObject([{ jobId: id, origin: 'run' }]);
    expect(await engine.runAttempt(id, { origin: 'preview' })).toEqual(result);
    expect(calls).toEqual([1]);
    expect(jobs.pipelineAttempt(url)).toBeNull();
    stop.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toBe(2);
    expect(engine.inspect()).toEqual({ deferred: [], inFlight: [] });
    expect(jobs.pipelineAttempt(url)?.outcomes['final-score']).toEqual({ status: 'finished' });
    expect(steps).toEqual(['intake-check', 'fetch-page']);
    expect(calls).toEqual([1]);
  } finally { vi.useRealTimers(); }
});
