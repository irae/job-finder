import t from 'tap';
import { inject } from 'light-my-request';
import { testApp, fixture } from './helpers.ts';

const app = testApp(t);

t.test('missing API routes and legacy endpoints return JSON 404', async t => {
  for (const { method, url } of [
    { method: 'GET' as const, url: '/api/missing' },
    { method: 'POST' as const, url: '/intake' },
    { method: 'GET' as const, url: '/jobs' },
  ]) {
    const response = await inject(app.handler, { method, url });
    t.equal(response.statusCode, 404, `${method} ${url}`);
    t.equal(response.headers['content-type'], 'application/json');
    t.same(response.json(), { error: 'Not found' });
  }
});

t.test('a Source posts a fixture of Jobs', async t => {
  const payload = fixture('jobs');
  const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload });
  t.equal(response.statusCode, 200);
  t.same(response.json(), { results: [
    { url: 'https://example.com/jobs/1', status: 'created' },
    { url: 'https://example.com/jobs/2', status: 'created' },
  ] });
  const repeated = await inject(app.handler, { method: 'POST', url: '/api/intake', payload });
  t.same(repeated.json().results.map((result: { status: string }) => result.status), ['already known', 'already known']);
  const whitespace = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: {
    source: 'example', jobs: [{ url: '  https://example.com/jobs/1  ', title: 'Engineer', company: 'Example' }],
  } });
  t.same(whitespace.json().results, [{ url: 'https://example.com/jobs/1', status: 'already known' }]);
  const mixed = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: {
    source: 'example', jobs: [
      { url: 'https://example.com/jobs/1', title: 'Updated' },
      { url: 'https://example.com/jobs/2', remote: true },
      {},
      { url: 'https://example.com/jobs/3' },
    ],
  } });
  t.equal(mixed.statusCode, 200);
  t.same(mixed.json().results.map((result: { status: string }) => result.status), ['updated', 'already known', 'rejected', 'created']);
});

t.test('a Source gets an error when no Job can be accepted', async t => {
  for (const payload of ['{', '{"source":"Bad/Source","jobs":[{}]}', '{"source":"ok","jobs":[]}']) {
    const invalid = await inject(app.handler, { method: 'POST', url: '/api/intake', payload });
    t.equal(invalid.statusCode, 400);
  }
  const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'example', jobs: [{ title: 'Missing URL' }] } });
  t.equal(response.statusCode, 400);
  t.same(response.json(), { results: [{ index: 0, status: 'rejected', error: 'Expected an HTTP(S) url and optional string title and company' }] });
  const failed = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: {
    source: 'x'.repeat(300), jobs: [{ url: 'https://example.com/blocked' }, {}],
  } });
  t.equal(failed.statusCode, 500);
  t.same(failed.json().results.map((result: { status: string }) => result.status), ['failed-to-write', 'rejected']);
  t.notOk(failed.body.includes(app.dataDir), failed.body);
});
