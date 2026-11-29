import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { setJobFlags, testApp } from './helpers.ts';

const prompt = { id: 1, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 1, kind: 'noul', instructions: 'Good?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }] };
const url = (n: number) => `https://example.com/${n}`;

t.test('group picker caps results, keeps Example Jobs available, and batch runs exactly that group', async t => {
  const app = testApp(t, {
    jev: async () => ({ model: 'test', answers: { 1: { type: 'noul', noul: 0.9 } } }),
    exampleJobs: () => [{ url: 'https://example.com/example', title: 'Example', company: 'Co', page: 'Example description' }],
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
  t.same((await group('examples')).jobs.map((job: { url: string }) => job.url), ['https://example.com/example']);
  t.same((await group('invalid')).groups, ['starred', 'invalid', 'best', 'lower', 'deal-breakers', 'examples']);
  t.ok((await group('invalid')).jobs.some((job: { url: string }) => job.url === url(0)), 'Invalid includes Applied Jobs');

  const batch = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: 'examples' } });
  t.equal(batch.statusCode, 200);
  t.same(batch.json().results.map((result: { url: string }) => result.url), ['https://example.com/example']);
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 1, group: null } })).statusCode, 400);
  t.equal((await inject(app.handler, '/api/judgment/preview-jobs?group=unknown')).statusCode, 400);
});
