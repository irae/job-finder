import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { setJobFlags, testApp } from './helpers.ts';

const prompt = {
  id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 10, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const url = (label: string) => `https://example.com/${label}`;
const answer = { model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: 100, output_tokens: 7 } };

t.test('GET /api/runs records Starred Runs and Previews with timing, tokens, reused counts and failures', async t => {
  let fail = false;
  const app = testApp(t, { jev: async () => {
    await new Promise(resolve => setTimeout(resolve, 15));
    if (fail) throw new Error('boom');
    return answer;
  } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const get = async () => (await inject(app.handler, { method: 'GET', url: '/api/runs' })).json();
  const run = () => inject(app.handler, { method: 'POST', url: '/api/judgment/run', payload: {} });
  const labels = ['ok', 'later', 'missing', 'blank'];
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: labels.map(label => ({ url: url(label) })) } });
  for (const label of labels) {
    await setJobFlags(app, url(label), { starred: true });
    if (label === 'missing') continue;
    db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(url(label), 'http', 200, url(label), 'text/plain', 'job-pages/x', '2026-01-01', label === 'blank' ? ' ' : label, 'selector');
  }
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });

  t.same(await get(), { totals: { runs: 0, previews: 0, calls: 0, failedCalls: 0, judgmentRows: 0, inputTokens: 0, outputTokens: 0 }, runs: [] });

  // Run 1: two Answered, one Not fetched, one Invalid.
  const before = Date.now();
  t.equal((await run()).statusCode, 200);
  const first = (await get()).runs[0];
  t.match(first, { kind: 'run', scope: 'Starred', jobs: 4, prompts: 1, answered: 2, reused: 0, failed: 0, notFetched: 1, invalid: 1, inputTokens: 200, outputTokens: 14 });
  t.ok(Date.parse(first.startedAt) >= before && first.startedAt.endsWith('Z') && /\.\d{3}Z$/.test(first.startedAt));
  t.ok(first.endedAt >= first.startedAt);
  t.equal(first.calls.length, 2);
  t.same(first.calls.map((c: { url: string }) => c.url).sort(), [url('later'), url('ok')]);
  t.match(first.calls.find((c: { url: string }) => c.url === url('ok')), { url: url('ok'), promptId: 1, promptTitle: 'Fit', outcome: 'Answered', inputTokens: 100, outputTokens: 7 });
  t.ok(first.calls.every((call: { durationMs: number }) => call.durationMs >= 10));

  // Run 2: everything reused, so no calls recorded.
  await run();
  t.match((await get()).runs[0], { reused: 2, answered: 0, calls: [], inputTokens: 0 });

  // Run 3 with a changed Job page: failures stay visible in run_calls and save nothing.
  db.prepare("UPDATE job_pages SET description = 'changed' WHERE url = ?").run(url('ok'));
  fail = true;
  const before3 = (db.prepare('SELECT COUNT(*) AS n FROM judgments').get() as { n: number }).n;
  const failed = (await run()).json();
  t.equal(failed.failed, 1);
  t.equal((db.prepare('SELECT COUNT(*) AS n FROM judgments').get() as { n: number }).n, before3);
  const third = (await get()).runs[0];
  t.match(third, { failed: 1, reused: 1, answered: 0 });
  t.equal(third.calls.length, 1);
  t.match(third.calls[0], { url: url('ok'), outcome: 'Could not complete the JEV request.', inputTokens: null, outputTokens: null });

  // Preview of one Job (reused first, then an actual call).
  fail = false;
  const preview = (jobUrl: string) => inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 1 } });
  t.equal((await preview(url('later'))).statusCode, 200);
  t.match((await get()).runs[0], { kind: 'preview', scope: 'One Job', jobs: 1, prompts: 1, reused: 1, answered: 0, calls: [] });
  t.equal((await preview(url('ok'))).statusCode, 200);
  t.match((await get()).runs[0], { kind: 'preview', answered: 1, reused: 0 });
  t.equal((await preview(url('missing'))).statusCode, 200);
  t.match((await get()).runs[0], { kind: 'preview', notFetched: 1, calls: [] });

  const { totals, runs } = await get();
  t.equal(runs.length, 6);
  t.match(runs.map((r: { id: number }) => r.id), [...runs.map((r: { id: number }) => r.id)].sort((a, b) => b - a));
  t.same(totals, { runs: 3, previews: 3, calls: 4, failedCalls: 1, judgmentRows: 3, inputTokens: 300, outputTokens: 21 });
});
