import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../ui/job-id.ts';
import { testApp } from './helpers.ts';

const app = testApp(t);
const urls = [
  'https://example.com/jobs/a?x=1&y=2#frag',
  'https://example.com/jobs/ünï/コード?q=a b+c/d%20e',
  'https://example.com/jobs/~?>>>???',
  `https://example.com/jobs/long?tracking=${'x'.repeat(320)}`,
];

t.test('browser-encoded jobIds address Jobs and come back from the API', async t => {
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: urls.map(url => ({ url })) } });
  const listed = (await inject(app.handler, { method: 'GET', url: '/api/jobs?incomplete=true' })).json().jobs;
  t.same(listed.map((job: { id: string }) => job.id).sort(), urls.map(encodeJobId).sort());
  for (const url of urls) {
    const id = encodeJobId(url);
    t.match(id, /^[A-Za-z0-9_-]+$/);
    const response = await inject(app.handler, { method: 'GET', url: `/api/jobs/${id}` });
    t.equal(response.statusCode, 200);
    t.equal(response.json().job.url, url);
    t.equal(response.json().job.id, id);
    const flags = await inject(app.handler, { method: 'PUT', url: `/api/jobs/${id}/flags`, payload: { read: true } });
    t.equal(flags.statusCode, 200);
    t.equal(flags.json().read, true);
  }
});

t.test('previous and next are jobIds', async t => {
  const order = (await inject(app.handler, { method: 'GET', url: '/api/jobs?incomplete=true' })).json().jobs.map((job: { id: string }) => job.id);
  const middle = (await inject(app.handler, { method: 'GET', url: `/api/jobs/${order[1]}?incomplete=true` })).json();
  t.equal(middle.previous, order[0]);
  t.equal(middle.next, order[2]);
});

t.test('legacy query and body ID routes are gone', async t => {
  const id = encodeJobId(urls[0]!);
  t.equal((await inject(app.handler, `/api/job?id=${id}`)).statusCode, 404);
  t.equal((await inject(app.handler, { method: 'PUT', url: `/api/jobs/${id}/flags`, payload: { id, read: false } })).statusCode, 400);
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/job/flags', payload: { id, read: false } })).statusCode, 404);
});

t.test('unknown or malformed jobIds are 404', async t => {
  for (const id of [encodeJobId('https://example.com/missing'), '!!!', `${encodeJobId(urls[0]!)}=`]) {
    const response = await inject(app.handler, { method: 'GET', url: `/api/jobs/${id}` });
    t.equal(response.statusCode, 404);
    t.same(response.json(), { error: 'Job not found' });
  }
});
