import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { testApp } from './helpers.ts';

const jobUrl = 'https://example.com/manual-pipeline';

t.test('Stale and Not judged actions cannot fall back to a single Prompt when Pipeline is disabled', async t => {
  let calls = 0;
  const app = testApp(t, { jev: async () => { calls++; throw new Error('Unexpected JEV call'); } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Description' }] } });
  await app.pipeline.idle();

  for (const mode of ['missing', 'stale']) {
    const response = await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(jobUrl)}/judge`, payload: { mode } });
    t.equal(response.statusCode, 409);
    t.match(response.json(), { error: /Pipeline is disabled/ });
  }
  t.equal(calls, 0);
});

t.test('manual Pipeline retry validates the request and Job id', async t => {
  const app = testApp(t);
  t.equal((await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(jobUrl)}/judge`, payload: { mode: 'other' } })).statusCode, 400);
  t.equal((await inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(jobUrl)}/judge`, payload: { mode: 'missing' } })).statusCode, 404);
});
