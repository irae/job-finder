import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { JevInput } from '../../src/judgment/jev.ts';
import { setJobFlags, testApp } from './helpers.ts';

const prompt = { id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 1, kind: 'noul', instructions: 'Good?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const url = (n: number | string) => `https://example.com/${n}`;

t.test('group picker caps results, keeps Example Jobs available, and batch runs exactly that group', async t => {
  const examples = Array.from({ length: 25 }, (_, i) => ({
    url: url(`example-${i}`), title: `Example ${i}`, company: 'Co', page: `Example description ${i}`,
  }));
  const app = testApp(t, {
    jev: async () => ({ model: 'test', answers: { 1: { type: 'noul', noul: 0.9 } } }),
    exampleJobs: () => examples,
  });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const jobs = Array.from({ length: 25 }, (_, i) => ({ url: url(i), title: `Title ${i}`, company: `Company ${i}`, description: `Description ${i}` }));
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs } });
  for (let i = 0; i < 25; i++) await setJobFlags(app, url(i), { starred: true });
  db.prepare("UPDATE jobs SET intake_check = 'failed', page_check = 'failed', applied = CASE WHEN url IN (?, ?, ?, ?, ?) THEN 1 ELSE 0 END").run(...Array.from({ length: 5 }, (_, i) => url(i)));

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });

  const group = async (name: string) => (await inject(app.handler, `/api/judgment/preview-jobs?group=${name}`)).json();
  t.same((await group('starred')).jobs.length, 20);
  t.same((await group('invalid')).jobs.length, 20);
  const listedExamples = (await group('examples')).jobs as { url: string }[];
  t.equal(listedExamples.length, 20, 'Example Jobs are capped at the displayed 20');
  t.same(listedExamples.map(job => job.url), examples.slice(0, 20).map(job => job.url));
  t.same((await group('invalid')).groups, ['starred', 'invalid', 'best', 'lower', 'deal-breakers', 'examples']);
  t.ok((await group('invalid')).jobs.some((job: { url: string }) => job.url === url(0)), 'Invalid includes Applied Jobs');

  const starredPicker = (await group('starred')).jobs as { url: string }[];
  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: 'starred', urls: starredPicker.map(job => job.url) } });
  t.equal(batch.statusCode, 200);
  t.same(batch.json().results.map((result: { url: string }) => result.url), starredPicker.map(job => job.url));
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: null } })).statusCode, 400);
  t.equal((await inject(app.handler, '/api/judgment/preview-jobs?group=unknown')).statusCode, 400);
});

t.test('a Preview batch judges only the Jobs from its visible picker snapshot', async t => {
  const calls: string[] = [];
  const app = testApp(t, { jev: async (input: JevInput) => {
    calls.push(input.state);
    return { model: 'test', answers: { 1: { type: 'noul', noul: 0.9 } } };
  } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs: [
    { url: url('visible'), description: 'Visible description' }, { url: url('other'), description: 'Other description' },
  ] } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare("UPDATE jobs SET intake_check = 'passed'").run();
  db.close();
  await setJobFlags(app, url('visible'), { starred: true });
  await setJobFlags(app, url('other'), { starred: true });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });

  const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: {
    promptId: 1, group: 'starred', urls: [url('visible')],
  } });
  t.equal(response.statusCode, 200);
  t.same(response.json().results.map((result: { url: string }) => result.url), [url('visible')]);
  t.equal(calls.length, 1, 'no JEV call is made for an unlisted Job');
});

t.test('a stale Preview picker snapshot is rejected before JEV calls', async t => {
  let calls = 0;
  const app = testApp(t, { jev: async () => { calls++; return { model: 'test', answers: { 1: { type: 'noul', noul: 0.9 } } }; } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs: [{ url: url('stale-picker'), description: 'Description' }] } });
  await setJobFlags(app, url('stale-picker'), { starred: true });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });
  await setJobFlags(app, url('stale-picker'), { starred: false });

  const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: {
    promptId: 1, group: 'starred', urls: [url('stale-picker')],
  } });
  t.equal(response.statusCode, 409);
  t.equal(calls, 0, 'Jobs that left the selected group are not judged');
});

t.test('Example Job preview, batch, and batch-answer lookup use checked-in text on URL collision', async t => {
  const exampleUrl = url('shared-example');
  const app = testApp(t, {
    jev: async () => ({ model: 'test', answers: { 1: { type: 'noul', noul: 0.9 } } }),
    exampleJobs: () => [{ url: exampleUrl, title: 'Example', company: 'Co', page: 'Checked-in example text' }],
  });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs: [{ url: exampleUrl, description: 'Different real Job text' }] } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare("UPDATE jobs SET intake_check = 'passed' WHERE url = ?").run(exampleUrl);
  db.close();
  await setJobFlags(app, exampleUrl, { starred: true });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });
  const real = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: exampleUrl, group: 'starred' } });
  t.ok(real.json().results[0].outcome.state.includes('Different real Job text'));
  const single = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: exampleUrl, group: 'examples' } });
  const singleState = single.json().results[0].outcome.state;
  t.ok(singleState.includes('Checked-in example text'));
  const payload = { promptId: 1, group: 'examples', urls: [exampleUrl] };
  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload });
  t.equal(batch.statusCode, 200);
  const batchState = batch.json().results[0].outcome.state;
  t.equal(batchState, singleState, 'single and batch previews use the same example evidence');
  const lookup = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch/answer', payload });
  const lookupState = lookup.json().results[0].outcome.state;
  t.equal(lookupState, batchState, 'passive batch lookup returns the saved Example Job answer');
  t.notOk(lookupState.includes('Different real Job text'));
});

const scoreLevels = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, name: `Level ${i}`, description: '' }));
const scorePrompt = { id: 2, title: 'Score', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 2, kind: 'score', instructions: 'Overall score', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: scoreLevels }] };

t.test('score groups order fallback Final Scores and a batch runs on a real group', async t => {
  const app = testApp(t, { jev: async (input: JevInput) => {
    const score = Number(input.state.match(/Score (\d+)/)?.[1]);
    return { model: 'test', answers: { 2: { type: 'score', score, confidence: 1,
      legend: Object.fromEntries(scoreLevels.map((level, i) => [i, level.name])),
      probabilities: Object.fromEntries(scoreLevels.map((_, i) => [i, i === score ? 1 : 0])) } } };
  } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const jobs = Array.from({ length: 25 }, (_, i) => ({ url: url(`score-${i}`), title: `Score ${i}`, description: `Score ${i % 3}` }));
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs } });
  db.prepare("UPDATE jobs SET intake_check = 'passed'").run();
  for (const job of jobs) await setJobFlags(app, job.url, { starred: true });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: scorePrompt });

  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 2, group: 'starred' } });
  t.equal(batch.statusCode, 200);
  t.equal(batch.json().jobs, 20);
  t.equal(batch.json().answered, 20);
  for (const result of batch.json().results as { url: string }[]) await setJobFlags(app, result.url, { starred: false });
  const remainder = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 2, group: 'starred' } });
  t.equal(remainder.json().jobs, 5);
  t.equal(remainder.json().answered, 5);

  const group = async (name: string) => (await inject(app.handler, `/api/judgment/preview-jobs?group=${name}`)).json().jobs as { url: string }[];
  const scoreOf = (job: { url: string }) => Number(job.url.match(/score-(\d+)/)?.[1]) % 3;
  const best = await group('best');
  const lower = await group('lower');
  t.equal(best.length, 20);
  t.equal(lower.length, 20);
  t.ok(best.every((job, i) => i === 0 || scoreOf(best[i - 1]!) >= scoreOf(job)), 'Best score is descending');
  t.ok(lower.every((job, i) => i === 0 || scoreOf(lower[i - 1]!) <= scoreOf(job)), 'Lower score is ascending');
});

t.test('Deal breaker groups cap large result sets at 20 Jobs', async t => {
  const dealBreakerPrompt = { ...prompt, enabled: true, questions: [{ ...prompt.questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async () => ({ model: 'test', answers: { 1: { type: 'noul', noul: 0.1 } } }) });
  const jobs = Array.from({ length: 25 }, (_, i) => ({ url: url(`deal-cap-${i}`), description: `Description ${i}` }));
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  db.prepare("UPDATE jobs SET intake_check = 'passed'").run();
  db.close();
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: dealBreakerPrompt });
  for (const job of jobs) await setJobFlags(app, job.url, { starred: true });
  const first = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: 'starred' } });
  t.equal(first.json().jobs, 20);
  for (const result of first.json().results as { url: string }[]) await setJobFlags(app, result.url, { starred: false });
  const remainder = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: 'starred' } });
  t.equal(remainder.json().jobs, 5);

  const group = await inject(app.handler, '/api/judgment/preview-jobs?group=deal-breakers');
  t.equal(group.json().jobs.length, 20);
});

t.test('Example Judgments do not leak onto a real Job with the same URL', async t => {
  const exampleUrl = url('example-only-no');
  const dealBreakerPrompt = { ...prompt, enabled: true, questions: [{ ...prompt.questions[0]!, dealBreaker: true }] };
  const app = testApp(t, {
    jev: async () => ({ model: 'test', answers: { 1: { type: 'noul', noul: 0.1 } } }),
    exampleJobs: () => [{ url: exampleUrl, title: 'Example', company: 'Co', page: 'Example-only text' }],
  });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs: [{ url: exampleUrl, description: 'Real Job description' }] } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: dealBreakerPrompt });
  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: 'examples', urls: [exampleUrl] } });
  t.equal(batch.json().answered, 1);
  const group = await inject(app.handler, '/api/judgment/preview-jobs?group=deal-breakers');
  t.notOk(group.json().jobs.some((job: { url: string }) => job.url === exampleUrl));
});

t.test('Deal breakers include Stale answers and exclude Invalid Jobs', async t => {
  const dealBreakerPrompt = { ...prompt, enabled: true,
    questions: [{ ...prompt.questions[0]!, dealBreaker: true }] };
  const app = testApp(t, { jev: async () => ({ model: 'test', answers: { 1: { type: 'noul', noul: 0.1 } } }) });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const jobs = [url('stale-deal-breaker'), url('invalid-deal-breaker')];
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'test', jobs: jobs.map(jobUrl => ({ url: jobUrl, description: 'Job description' })) } });
  db.prepare("UPDATE jobs SET intake_check = 'passed'").run();
  for (const jobUrl of jobs) await setJobFlags(app, jobUrl, { starred: true });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: dealBreakerPrompt });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: jobs[0], group: 'starred' } });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { promptId: 1, jobUrl: jobs[1], group: 'starred' } });
  db.prepare("UPDATE jobs SET intake_check = 'failed', page_check = 'failed' WHERE url = ?").run(jobs[1]);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: {
    ...dealBreakerPrompt, questions: [{ ...dealBreakerPrompt.questions[0]!, instructions: 'Has a remote option?' }],
  } });

  const group = await inject(app.handler, '/api/judgment/preview-jobs?group=deal-breakers');
  t.same(group.json().jobs.map((job: { url: string }) => job.url), [jobs[0]]);
});
