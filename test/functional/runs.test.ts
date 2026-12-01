import { encodeJobId } from '../../src/jobs/job-id.ts';
import { inject } from 'light-my-request';
import t from 'tap';
import { seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const prompt = {
  id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 10, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const url = (label: string) => `https://example.com/${label}`;
const answer = { model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: 100, output_tokens: 7 } };

t.test('GET /api/runs records Starred Runs, Previews and Click-to-judge with timing, tokens, reused counts and failures', async t => {
  let fail = false;
  const app = testApp(t, { jev: async () => {
    await new Promise(resolve => setTimeout(resolve, 15));
    if (fail) throw new Error('boom');
    return answer;
  } });
  t.capture(console, 'error');
  const get = async () => (await inject(app.handler, { method: 'GET', url: '/api/runs' })).json();
  const run = () => inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } });
  const labels = ['ok', 'later', 'missing', 'blank'];
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: labels.map(label => ({ url: url(label) })) } });
  for (const label of labels) {
    await setJobFlags(app, url(label), { starred: true });
    if (label !== 'missing') seedJobPage(app, url(label), label === 'blank' ? ' ' : label);
  }
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });
  await setPipeline(app, { scoring: [1] });

  t.same(await get(), { totals: { runs: 0, previews: 0, singles: 0, calls: 0, failedCalls: 0, judgmentRows: 0, inputTokens: 0, outputTokens: 0 }, runs: [] });
  const before = Date.now();
  t.equal((await run()).statusCode, 200);
  const first = (await get()).runs[0];
  t.match(first, { kind: 'run', scope: 'Starred', jobs: 4, prompts: 1, answered: 2, reused: 0, failed: 0, unchecked: 1, invalid: 1, inputTokens: 200, outputTokens: 14 });
  t.ok(Date.parse(first.startedAt) >= before && first.startedAt.endsWith('Z') && /\.\d{3}Z$/.test(first.startedAt));
  t.ok(first.endedAt >= first.startedAt);
  t.equal(first.calls.length, 2);
  t.same(first.calls.map((c: { url: string }) => c.url).sort(), [url('later'), url('ok')]);
  t.match(first.calls.find((c: { url: string }) => c.url === url('ok')), { url: url('ok'), promptId: 1, promptTitle: 'Fit', outcome: 'Answered', inputTokens: 100, outputTokens: 7 });
  t.ok(first.calls.every((call: { durationMs: number }) => call.durationMs >= 10));
  t.match(first.calls.find((c: { url: string }) => c.url === url('ok')), {
    model: 'jev-test', inputDigest: /^[0-9a-f]{64}$/, requestBytes: 131, httpStatus: null, errorKind: null,
  });

  await run();
  const reused = await get();
  t.match(reused.runs[0], { reused: 2, answered: 0, calls: [], inputTokens: 0 });
  t.equal(reused.totals.judgmentRows, 2);

  seedJobPage(app, url('ok'), 'changed');
  fail = true;
  const failed = (await run()).json();
  t.equal(failed.failed, 1);
  const afterFailure = await get();
  t.equal(afterFailure.totals.judgmentRows, 2);
  const third = afterFailure.runs[0];
  t.match(third, { failed: 1, reused: 1, answered: 0 });
  t.equal(third.calls.length, 1);
  t.match(third.calls[0], { url: url('ok'), outcome: 'Could not complete the JEV request.', inputTokens: null, outputTokens: null,
    errorKind: 'network', httpStatus: null, inputDigest: /^[0-9a-f]{64}$/ });

  fail = false;
  const preview = (jobUrl: string) => inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 1 } });
  t.equal((await preview(url('later'))).statusCode, 200);
  t.match((await get()).runs[0], { kind: 'preview', scope: 'One Job', jobs: 1, prompts: 1, reused: 1, answered: 0, calls: [] });
  t.equal((await preview(url('ok'))).statusCode, 200);
  t.match((await get()).runs[0], { kind: 'preview', answered: 1, reused: 0 });
  t.equal((await preview(url('missing'))).statusCode, 200);
  t.match((await get()).runs[0], { kind: 'preview', unchecked: 1, calls: [] });

  seedJobPage(app, url('ok'), 'changed again');
  const refreshed = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url('ok'))}/judge`, payload: { mode: 'stale' } });
  t.equal(refreshed.statusCode, 200);

  const { totals, runs } = await get();
  t.same(runs.map((run: { kind: string }) => run.kind), ['single', 'preview', 'preview', 'preview', 'run', 'run', 'run']);
  t.ok(runs.every((run: { id: number }, index: number) => index === 0 || run.id < runs[index - 1].id));
  t.same(totals, { runs: 3, previews: 3, singles: 1, calls: 5, failedCalls: 1, judgmentRows: 4, inputTokens: 400, outputTokens: 28 });
});
