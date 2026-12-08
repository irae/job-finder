import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { JevError } from '../../../src/judgment/jev.ts';
import { JevCooldown } from '../../../src/judgment/cooldown.ts';
import { openDatabase } from '../../../src/store/database.ts';
import { CandidateStore } from '../../../src/store/candidate.ts';
import { JudgmentStore } from '../../../src/store/judgments.ts';
import { RunStore } from '../../../src/store/runs.ts';

let dir: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'job-finder-')); db = openDatabase(dir); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const input = { state: 'A Job Page', questions: { 1: { type: 'noul' as const, instructions: 'Fit?' } } };
const answer = { model: 'stub', answers: { 1: { type: 'noul', noul: 0.9 } } };

function store(cooldown = new JevCooldown({ now: () => Date.parse('2026-12-07T12:00:00Z') })) {
  const runs = new RunStore(db);
  const judgments = new JudgmentStore(db, new CandidateStore(db), runs, undefined, cooldown);
  const prompt = judgments.savePrompt({ id: 3, title: 'Fit', summary: '', context: '<Job>', enabled: true, archived: false,
    questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] })!;
  return { runs, judgments, prompt, target: { url: 'https://example.com/one', prompt } };
}

const failures = () => db.prepare('SELECT url, error_kind, http_status, reason FROM jev_failures ORDER BY url').all();
const judgmentCount = () => (db.prepare('SELECT COUNT(*) AS n FROM judgments').get() as { n: number }).n;

it('stores a non-429 JEV failure apart from Judgments and clears it when that input is answered', async () => {
  const { judgments, target, runs } = store();
  let calls = 0;
  const jev = async () => {
    calls++;
    if (calls === 1) throw new JevError('JEV returned HTTP 500.', { httpStatus: 500, errorKind: 'http' });
    return answer;
  };
  const failed = await judgments.record(target, input, jev);
  expect(failed.outcome).toMatchObject({ status: 'Failed', reason: 'JEV returned HTTP 500.' });
  expect(failed.lastFailure).toMatchObject({ errorKind: 'http', httpStatus: 500, reason: 'JEV returned HTTP 500.' });
  expect(failures()).toEqual([{ url: target.url, error_kind: 'http', http_status: 500, reason: 'JEV returned HTTP 500.' }]);
  expect(judgmentCount()).toBe(0);
  expect(runs.list().totals).toMatchObject({ calls: 0, failedCalls: 0, judgmentRows: 0 });

  const answered = await judgments.record(target, input, jev);
  expect(answered.outcome).toMatchObject({ status: 'Answered' });
  expect(failures()).toEqual([]);
  expect(judgmentCount()).toBe(1);
  expect(calls).toBe(2);
});

it('does not store a 429, a readiness miss, or a cancelled call, and a closed gate does not dispatch', async () => {
  let clock = Date.parse('2026-12-07T12:00:00Z');
  const { judgments, target, runs } = store(new JevCooldown({ now: () => clock, sleep: async ms => { clock += ms; } }));
  const calls: string[] = [];
  const jev = async () => {
    calls.push('sent');
    throw new JevError('JEV returned HTTP 429.', { httpStatus: 429, errorKind: 'http', retryAfterMs: 10_000 });
  };
  const limited = await judgments.record(target, input, jev, { throttleScope: 'Prompt Preview' });
  expect(limited.outcome).toMatchObject({ status: 'Rate limited', retryAt: '2026-12-07T12:00:10.000Z', probing: false });
  expect(calls).toEqual(['sent']);
  expect(failures()).toEqual([]);
  expect(runs.list()).toMatchObject({ totals: { calls: 1, failedCalls: 0 }, runs: [{ failed: 0, calls: [{ httpStatus: 429, retryAfterMs: 10_000 }] }] });

  const blocked = await judgments.record({ ...target, url: 'https://example.com/two' }, input, jev);
  expect(blocked.call).toBeUndefined();
  expect(blocked.outcome).toMatchObject({ status: 'Rate limited', probing: false });
  expect(calls).toEqual(['sent']);
  expect(runs.list().totals.calls).toBe(1);

  const stop = new AbortController();
  stop.abort();
  await judgments.record({ ...target, url: 'https://example.com/three' }, input, jev, { stop: stop.signal });
  await judgments.record(target, { status: 'Not judged', reason: 'Missing Profile content.' }, jev);
  expect(calls).toEqual(['sent']);
  expect(failures()).toEqual([]);
  expect(judgmentCount()).toBe(0);
});

it('reuses an exact saved answer while the gate is closed and does not let a failure block the retry', async () => {
  let clock = Date.parse('2026-12-07T12:00:00Z');
  const { judgments, target } = store(new JevCooldown({ now: () => clock }));
  let calls = 0;
  const jev = async () => {
    calls++;
    if (calls === 1) return answer;
    throw new JevError('JEV returned HTTP 429.', { httpStatus: 429, errorKind: 'http', retryAfterMs: 10_000 });
  };
  expect((await judgments.record(target, input, jev)).reused).toBe(false);
  await judgments.record({ ...target, url: 'https://example.com/other' }, input, jev);
  const reused = await judgments.record(target, input, jev);
  expect(reused).toMatchObject({ reused: true, outcome: { status: 'Answered' } });
  expect(calls).toBe(2);
  expect(judgmentCount()).toBe(1);

  clock += 60_000;
  let failed = false;
  const retry = async () => {
    calls++;
    if (!failed) { failed = true; throw new JevError('Could not complete the JEV request.', { errorKind: 'network' }); }
    return answer;
  };
  const other = { ...target, url: 'https://example.com/retry' };
  expect((await judgments.record(other, input, retry)).outcome.status).toBe('Failed');
  expect((await judgments.record(other, input, retry)).outcome.status).toBe('Answered');
  expect(failures()).toEqual([]);
});
