import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { setJobFlags, setPipeline, testApp } from './helpers.ts';

const jobUrl = 'https://example.com/preview';
const example = 'https://example.com/example';
const prompt = {
  id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};

t.test('the Preview picker returns Job details for Starred and Example Jobs without exposing their descriptions', async t => {
  const salary = { min: 120000, max: 150000, currency: 'USD', period: 'year', estimated: false };
  const exampleJob = { url: example, title: 'Example Job', company: 'Example', locations: ['Mexico'], remote: true, hybrid: false,
    postedAt: '2026-01-02T00:00:00.000Z', salary };
  const app = testApp(t, { exampleJobs: () => [{ ...exampleJob, page: 'Example description' }] });
  const picker = () => inject(app.handler, '/api/judgment/preview-jobs');
  const fallback = await picker();
  t.equal(fallback.statusCode, 200);
  t.same(fallback.json(), { group: 'examples', jobs: [exampleJob], starredUrls: [] });

  const starredJob = { url: jobUrl, title: 'Engineer', company: 'Synthetic Co', locations: ['Toronto'],
    remote: false, hybrid: true, postedAt: '2026-01-03T00:00:00.000Z', salary };
  const intake = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: {
    source: 'synthetic', jobs: [{ ...starredJob, postedAt: '2026-01-03', salary: { ...salary, privateField: 'ignored' } }],
  } });
  t.equal(intake.statusCode, 200);
  await setJobFlags(app, jobUrl, { starred: true });
  const starred = await picker();
  t.equal(starred.statusCode, 200);
  t.same(starred.json(), { group: 'starred', jobs: [{ id: encodeJobId(jobUrl), ...starredJob }], starredUrls: [jobUrl] });
});

for (const endpoint of ['/api/judgment/preview', '/api/judgment/preview/answer']) {
  t.test(`${endpoint} enforces saved Prompts and the current picker scope`, async t => {
    let calls = 0;
    const app = testApp(t, {
      exampleJobs: () => [{ url: example, title: 'Example Job', company: 'Example', page: 'Evidence' }],
      jev: async () => { calls++; return { model: 'test', answers: { 1: { type: 'noul', noul: 0.8 } } }; },
    });
    const post = (payload: object) => inject(app.handler, { method: 'POST', url: endpoint, payload });
    const ask = (jobUrl: string, promptId: number | 'all' = prompt.id) => post({ jobUrl, promptId });
    const save = (payload: typeof prompt) => inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload });

    t.equal((await ask(example)).statusCode, 404);
    t.equal((await ask(example, 'all')).statusCode, 400);
    t.equal((await post({ jobUrl: example, prompt })).statusCode, 400);
    t.equal((await post({ jobUrl: example, promptId: 1, prompt })).statusCode, 400);
    t.equal((await save({ ...prompt, archived: true })).statusCode, 200);
    t.match((await ask(example)).json(), { error: /Archived Prompts/ });
    t.equal((await ask(example)).statusCode, 400);
    const restored = await save({ ...prompt, questions: [] });
    t.equal(restored.statusCode, 200);
    t.match(restored.json(), { archived: false, enabled: false, questions: prompt.questions });
    t.equal((await ask(example, 'all')).statusCode, 400);
    t.equal((await save(prompt)).statusCode, 200);
    await setPipeline(app, { scoring: [prompt.id] });
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl }] } });
    t.equal((await ask(jobUrl)).statusCode, 404);
    await setJobFlags(app, jobUrl, { starred: true });
    t.equal((await ask(example)).statusCode, 404);
    const missingPage = await ask(jobUrl);
    t.equal(missingPage.statusCode, 200);
    t.same(missingPage.json().results, [endpoint.endsWith('/answer') ? { promptId: 1, outcome: null } : { promptId: 1, reused: false, outcome: {
      status: 'Unchecked', reason: 'The Job has no checked description yet.',
    } }]);
    await setJobFlags(app, jobUrl, { archived: true });
    t.equal((await ask(jobUrl)).statusCode, 404);
    t.equal(calls, 0);
    const fallback = await ask(example, 'all');
    t.equal(fallback.statusCode, 200);
    if (endpoint.endsWith('/answer')) {
      t.same(fallback.json().results, [{ promptId: 1, outcome: null }]);
      t.equal(calls, 0);
    } else {
      t.match(fallback.json().results, [{ promptId: 1, reused: false, outcome: {
        status: 'Answered', evaluatedAt: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      } }]);
      const saved = await inject(app.handler, {
        method: 'POST', url: '/api/judgment/preview/answer', payload: { jobUrl: example, promptId: 'all' },
      });
      t.equal(saved.statusCode, 200);
      const { outcome } = fallback.json().results[0];
      t.same(saved.json().results, [{ promptId: 1, outcome }]);
      t.same((await ask(example, 'all')).json().results, [{ promptId: 1, reused: true, outcome }]);
      t.equal(calls, 1);
    }
  });
}
