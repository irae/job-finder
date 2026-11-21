import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../ui/job-id.ts';
import { testApp } from './helpers.ts';

const app = testApp(t);
const urls = [
  'https://example.com/jobs/a?x=1&y=2#frag',
  'https://example.com/jobs/ünï/コード?q=a b+c/d%20e',
  'https://example.com/jobs/~?>>>???',
];

t.test('browser-encoded jobIds address Jobs and come back from the API', async t => {
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: urls.map(url => ({ url })) } });
  const listed = (await inject(app.handler, { method: 'GET', url: '/api/jobs?incomplete=true' })).json().jobs;
  t.same(listed.map((job: { id: string }) => job.id).sort(), urls.map(encodeJobId).sort());
  for (const url of urls) {
    const id = encodeJobId(url);
    t.match(id, /^[A-Za-z0-9_-]+$/);
    const response = await inject(app.handler, { method: 'GET', url: `/api/job?id=${id}` });
    t.equal(response.statusCode, 200);
    t.equal(response.json().job.url, url);
    t.equal(response.json().job.id, id);
  }
});

t.test('previous and next are jobIds', async t => {
  const order = (await inject(app.handler, { method: 'GET', url: '/api/jobs?incomplete=true' })).json().jobs.map((job: { id: string }) => job.id);
  const middle = (await inject(app.handler, { method: 'GET', url: `/api/job?id=${order[1]}&incomplete=true` })).json();
  t.equal(middle.previous, order[0]);
  t.equal(middle.next, order[2]);
});

t.test('unknown or malformed jobIds are 404', async t => {
  for (const id of [encodeJobId('https://example.com/missing'), '!!!', '']) {
    const response = await inject(app.handler, { method: 'GET', url: `/api/job?id=${id}` });
    t.equal(response.statusCode, 404);
    t.same(response.json(), { error: 'Job not found' });
  }
});
