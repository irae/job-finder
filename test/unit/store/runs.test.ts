import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { RunStore } from '../../../src/store/runs.ts';
import { JudgmentStore } from '../../../src/store/judgments.ts';
import { CandidateStore } from '../../../src/store/candidate.ts';

let dir: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'job-finder-')); db = openDatabase(dir); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

it('recovers a Run and its open session once on restart, so the same Unique Prompt can resume', () => {
  db.exec(`INSERT INTO runs (id, kind, scope, status, prompt_id, prompt_digest, sessions_count, started_at, elapsed_ms,
      jobs_count, prompts_count, answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens)
    VALUES (1, 'run', 'all', 'running', 3, 'digest', 2, '2026-01-01T00:00:00.000Z', 500, 2, 1, 1, 0, 0, 0, 0, 10, 2);
    INSERT INTO run_sessions (id, run_id, session_number, selection, started_at, ended_at, duration_ms, stop_reason)
    VALUES (4, 1, 1, 'all', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.500Z', 500, 'user_stopped'),
      (5, 1, 2, 'all', '2026-01-01T00:01:00.000Z', NULL, 0, NULL);
    INSERT INTO run_events (run_id, session_id, at, level, kind, message)
    VALUES (1, 5, '2026-01-01T00:01:01.100Z', 'info', 'prog', 'Progress before interruption');`);
  db.close();
  db = openDatabase(dir);
  const restartedAt = '2026-01-01T01:00:00.000Z';
  const store = new RunStore(db, restartedAt);
  expect(store.findUnfinished(3, 'digest')).toMatchObject({ id: 1, status: 'stopped', stopReason: 'server_restarted',
    endedAt: restartedAt, elapsedMs: 1600, answered: 1, inputTokens: 10 });
  expect(store.findUnfinished(3, 'other')).toBeNull();
  new RunStore(db, '2026-01-01T02:00:00.000Z');
  expect(db.prepare('SELECT ended_at, duration_ms, stop_reason FROM run_sessions ORDER BY id').all()).toEqual([
    { ended_at: '2026-01-01T00:00:00.500Z', duration_ms: 500, stop_reason: 'user_stopped' },
    { ended_at: restartedAt, duration_ms: 1100, stop_reason: 'server_restarted' },
  ]);
  expect(db.prepare("SELECT session_id, at FROM run_events WHERE kind = 'stop'").all()).toEqual([{ session_id: 5, at: restartedAt }]);
});

it('commits each attempt without counting rate limits as failures, then accumulates a resumed session', () => {
  const store = new RunStore(db);
  const startedAt = '2026-01-01T00:00:00.000Z';
  const at = '2026-01-01T00:00:01.000Z';
  const start = { promptId: 3, promptTitle: 'Fit', promptDigest: 'digest', promptSnapshot: '{}',
    model: 'stub', selection: 'all' as const, startedAt, jobs: 3, unchecked: 1, invalid: 2 };
  const first = store.startSession(start);
  const call = { url: 'https://example.com/retry', promptId: 3, promptTitle: 'Fit', evaluatedAt: at, durationMs: 80,
    inputTokens: null, outputTokens: null, outcome: 'HTTP 429', httpStatus: 429, errorKind: 'http' as const, requestBytes: 80 };
  store.commitCall(first.sessionId, call, { at, level: 'warn', kind: 'wait', message: 'Wait', url: call.url, meta: { waitMs: 2000 } });
  const failedUrl = 'https://example.com/error';
  store.commitCall(first.sessionId, { ...call, url: failedUrl, outcome: 'Offline', httpStatus: null, errorKind: 'network' },
    { at, level: 'error', kind: 'err', message: 'Offline', url: failedUrl });
  expect(store.processedUrls(first.runId)).toEqual([failedUrl]);
  store.recordReuse(first.sessionId, 'https://example.com/reused', at);
  store.finishSession(first.sessionId, at, 'user_stopped');

  const second = store.startSession({ ...start, selection: 'not-judged', startedAt: '2026-01-01T00:10:00.000Z' });
  expect(second).toMatchObject({ runId: first.runId, resumed: true, sessionNumber: 2 });
  const endedAt = '2026-01-01T00:10:00.250Z';
  store.commitCall(second.sessionId, { ...call, evaluatedAt: endedAt, outcome: 'Answered', httpStatus: null, errorKind: null,
    model: 'stub', inputDigest: 'job-input', inputTokens: 35, outputTokens: 5 },
    { at: endedAt, level: 'info', kind: 'ok', message: 'Answered', url: call.url });
  store.recordEvent(first.runId, second.sessionId, { at: endedAt, level: 'info', kind: 'prog', message: 'Progress' });
  store.finishSession(second.sessionId, endedAt, 'completed');
  expect(store.findUnfinished(3, 'digest')).toBeNull();
  expect(store.list().runs[0]).toMatchObject({ status: 'completed', scope: 'not-judged', sessionsCount: 2,
    elapsedMs: 1250, answered: 1, reused: 1, failed: 1, inputTokens: 35, outputTokens: 5,
    calls: [{ httpStatus: 429, requestBytes: 80 }, { errorKind: 'network' }, { model: 'stub', inputDigest: 'job-input' }] });
  expect(db.prepare('SELECT session_number, selection, answered, reused, failed, input_tokens FROM run_sessions ORDER BY id').all())
    .toEqual([
      { session_number: 1, selection: 'all', answered: 0, reused: 1, failed: 1, input_tokens: 0 },
      { session_number: 2, selection: 'not-judged', answered: 1, reused: 0, failed: 0, input_tokens: 35 },
    ]);
  expect(db.prepare('SELECT kind FROM run_events ORDER BY id').all().map(row => row.kind))
    .toEqual(['start', 'wait', 'err', 'reuse', 'stop', 'resume', 'ok', 'prog', 'done']);
});

it('resumes a matching Pipeline Run, abandons a different selection, and keeps pending Jobs across restart', () => {
  const store = new RunStore(db);
  const startedAt = '2026-01-01T00:00:00.000Z';
  const start = { digest: 'pipeline', selection: 'not-run,incomplete,stale', snapshot: '{}', workers: 4, prompts: 3,
    startedAt, jobs: [{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }] };
  const first = store.beginPipelineRun(start);
  expect(first.resumed).toBe(false);
  expect(() => store.beginPipelineRun(start)).toThrow(/already active/);
  expect(store.completePipelineJob(first.sessionId, 'https://example.com/a', 'finished', '2026-01-01T00:00:01.000Z')).toBe(true);
  expect(store.completePipelineJob(first.sessionId, 'https://example.com/a', 'error', '2026-01-01T00:00:01.000Z')).toBe(false);
  store.finishSession(first.sessionId, '2026-01-01T00:00:02.000Z', 'user_stopped', 'Stopped by user.');
  expect(store.findResumablePipeline('pipeline', 'not-run,incomplete,stale')).toMatchObject({ id: first.runId, workers: 4 });
  const resumed = store.beginPipelineRun({ ...start, workers: 2, startedAt: '2026-01-01T00:10:00.000Z' });
  expect(resumed).toMatchObject({ runId: first.runId, resumed: true, sessionNumber: 2 });
  expect(store.pendingPipelineJobs(first.runId).map(job => job.url)).toEqual(['https://example.com/b']);
  store.finishSession(resumed.sessionId, '2026-01-01T00:10:01.000Z', 'user_stopped');
  const replaced = store.beginPipelineRun({ ...start, selection: 'all', startedAt: '2026-01-01T00:20:00.000Z' });
  expect(replaced.resumed).toBe(false);
  expect(db.prepare('SELECT status, stop_reason FROM runs WHERE id = ?').get(first.runId)).toEqual({ status: 'abandoned', stop_reason: 'abandoned' });
  store.completePipelineJob(replaced.sessionId, 'https://example.com/a', 'error', '2026-01-01T00:20:01.000Z', 'boom');
  store.finishSession(replaced.sessionId, '2026-01-01T00:20:02.000Z', 'completed');
  expect(store.findResumablePipeline('pipeline', 'all')).toBeNull();
  expect(store.list().runs.map(run => run.label)).toContain('Pipeline Run');

  const running = store.beginPipelineRun({ ...start, startedAt: '2026-01-01T00:30:00.000Z' });
  db.close();
  db = openDatabase(dir);
  const restarted = new RunStore(db, '2026-01-01T01:00:00.000Z');
  expect(restarted.findResumablePipeline('pipeline', start.selection)).toMatchObject({
    id: running.runId, status: 'stopped', stopReason: 'server_restarted',
  });
  expect(restarted.pendingPipelineJobs(running.runId)).toHaveLength(2);
  expect(db.prepare(`SELECT status FROM run_jobs WHERE run_id = ? ORDER BY position`).all(running.runId)).toEqual([{ status: 'pending' }, { status: 'pending' }]);
});

it('rolls back the Judgment and paid call if its event cannot be persisted', async () => {
  const store = new RunStore(db);
  const judgments = new JudgmentStore(db, new CandidateStore(db), store);
  const prompt = judgments.savePrompt({ id: 3, title: 'Fit', summary: '', context: '<Job>', enabled: true, archived: false,
    questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] })!;
  const { sessionId } = store.startSession({ promptId: 3, promptTitle: 'Fit', promptDigest: 'digest', promptSnapshot: '{}',
    model: 'stub', selection: 'all', startedAt: '2026-01-01T00:00:00.000Z', jobs: 1, unchecked: 0, invalid: 0 });
  const target = { url: 'https://example.com/atomic', prompt };
  const description = { state: null, text: 'A Job Page' } as const;
  const input = { state: description.text, questions: { 1: { type: 'noul' as const, instructions: 'Fit?' } } };
  const jev = async () => ({ model: 'stub', answers: { 1: { type: 'noul', noul: 0.9 } } });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  await expect(judgments.record(target, input, jev, { commitCall: (call, save) => store.commitCall(sessionId, call,
    { at: call.evaluatedAt, level: 'info', kind: 'ok', message: 'Answered', meta: cyclic }, save) })).rejects.toThrow(/circular/);
  expect(store.list()).toMatchObject({ totals: { calls: 0, judgmentRows: 0 }, runs: [{ answered: 0, calls: [] }] });
  await expect(judgments.record(target, input, jev, { commitCall: (call, save) => store.commitCall(sessionId, call,
    { at: call.evaluatedAt, level: 'info', kind: 'ok', message: 'Answered' }, save) })).resolves.toMatchObject({ reused: false });
  expect(store.list()).toMatchObject({ totals: { calls: 1, judgmentRows: 1 }, runs: [{ answered: 1 }] });
});

it('rolls back a scoring replacement and keeps prior Judgment and facts intact if commitCall fails', async () => {
  const store = new RunStore(db);
  const judgments = new JudgmentStore(db, new CandidateStore(db), store);
  const prompt = judgments.savePrompt({ id: 3, title: 'Fit', summary: '', context: '<Job>', enabled: true, archived: false,
    questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] })!;
  db.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, intake_check, description_digest, job_metadata_digest)
    VALUES ('https://example.com/atomic-replace', '{"description":"A"}', 'x', 'x', 'passed', 'd-a', 'm-a')`).run();
  const target = { url: 'https://example.com/atomic-replace', prompt };
  const firstInput = { state: 'A', questions: { 1: { type: 'noul' as const, instructions: 'Fit?' } } };
  await judgments.record(target, firstInput, async () => ({ model: 'stub', answers: { 1: { type: 'noul', noul: 0.2 } } }), {
    scoring: { identities: { uniquePromptDigest: 'u1', descriptionDigest: 'd-a', jobMetadataDigest: null, outletDigest: null, outletRecipe: null } },
  });
  const beforeFact = db.prepare('SELECT judgment_id, noul_probabilities FROM judgment_facts WHERE url = ? AND prompt_id = 3').get(target.url);
  expect(beforeFact).toEqual({ judgment_id: 1, noul_probabilities: '{"1":0.2}' });

  const { sessionId } = store.startSession({ promptId: 3, promptTitle: 'Fit', promptDigest: 'digest', promptSnapshot: '{}',
    model: 'stub', selection: 'all', startedAt: '2026-01-01T00:00:00.000Z', jobs: 1, unchecked: 0, invalid: 0 });
  const secondInput = { state: 'B', questions: { 1: { type: 'noul' as const, instructions: 'Fit?' } } };
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  await expect(judgments.record(target, secondInput, async () => ({ model: 'stub', answers: { 1: { type: 'noul', noul: 0.9 } } }), {
    scoring: { identities: { uniquePromptDigest: 'u2', descriptionDigest: 'd-b', jobMetadataDigest: null, outletDigest: null, outletRecipe: null } },
    commitCall: (call, save) => store.commitCall(sessionId, call, { at: call.evaluatedAt, level: 'info', kind: 'ok', message: 'Answered', meta: cyclic }, save),
  })).rejects.toThrow(/circular/);

  expect(db.prepare('SELECT judgment_id, noul_probabilities FROM judgment_facts WHERE url = ? AND prompt_id = 3').get(target.url)).toEqual(beforeFact);
  expect(db.prepare('SELECT COUNT(*) AS n FROM judgments WHERE url = ? AND prompt_id = 3').get(target.url)).toEqual({ n: 1 });
});
