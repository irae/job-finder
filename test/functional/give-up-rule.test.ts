import { strictEqual } from 'node:assert';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp, type AppOptions } from '../../src/app.ts';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import { setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = 'https://example.com/jobs/test-engineer';
const body = 'Design reliable test systems and maintain the tools the team uses to verify each release. '.repeat(5).trim();
const page = (status = 200, text = body): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: url, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});
const textless = page(200, '');
const unusable = page(200, 'Unusable directory of contacts and terms for the applicant portal web service. '.repeat(12));
const challenge: FetchedJobPage = { ...page(403) as Extract<FetchedJobPage, { kind: 'page' }>,
  body: Buffer.from('<html><head><title>Just a moment...</title></head><body></body></html>') };
const limited: FetchedJobPage = { kind: 'rate-limited', status: 429, retryAfter: '60' };
const hour = 3_600_000;
const start = Date.parse('2026-12-01T00:00:00.000Z');
const time = (hours: number, ms = 0) => new Date(start + hours * hour + ms).toISOString();

async function setup(t: Parameters<typeof testApp>[0], options: AppOptions = {}) {
  let response: FetchedJobPage | Error = page();
  let now = time(0);
  let jevDown = false;
  let fetches = 0;
  const appOptions: AppOptions = {
    now: () => new Date(now),
    fetchPage: async () => { fetches++; if (response instanceof Error) throw response; return response; },
    jev: async (input: JevInput) => {
      if (jevDown) throw new Error('JEV is down');
      const [id] = Object.keys(input.questions);
      return { model: 'test', answers: { [id!]: id === '30'
        ? { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }
        : { type: 'noul', noul: input.state.includes('Unusable') ? 0.1 : 0.9 } } };
    },
    ...options,
  };
  const app = testApp(t, appOptions);
  const noul = { kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] };
  for (const [id, context, question] of [
    [1, '<Job>', { ...noul, id: 10 }], [2, '<Job>', { ...noul, id: 20 }],
    [3, '<Outlet>', { ...noul, id: 30, kind: 'score', criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
  ] as const) {
    const saved = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${id}`,
      payload: { id, title: `Prompt ${id}`, context, questions: [question], summary: '', enabled: false, archived: false } });
    strictEqual(saved.statusCode, 200, saved.body);
  }
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const post = (path: string, payload: object = {}, headers = {}) => inject(app.handler, { method: 'POST', url: path, payload, headers });
  const agent = async (path: string, payload: object) => {
    const { pairingToken } = (await post('/api/agent/pairing-token')).json();
    const { token } = (await post('/api/agent/pair', { pairingToken, name: 'Test' })).json();
    const result = await post(path, payload, { authorization: `Bearer ${token}` });
    strictEqual(result.statusCode, 200, result.body);
  };
  return {
    app, appOptions, post, agent,
    get fetches() { return fetches; },
    at(when: string, next: FetchedJobPage | Error = response) { now = when; response = next; },
    jevDown(down: boolean) { jevDown = down; },
    async submit(description?: string) {
      const intake = await post('/api/intake', { source: 'synthetic', jobs: [{ url, description }] });
      strictEqual(intake.statusCode, 200, intake.body);
      await app.pipeline.idle();
    },
    async refresh(scope = 'visible', skipCheckedWithinDays = 0) {
      const started = await post('/api/runs/refresh/start', { scope, skipCheckedWithinDays });
      strictEqual(started.statusCode, 202, started.body);
      await app.runner.idle();
      await app.pipeline.idle();
    },
    async estimate(scope = 'visible', days = 0) {
      const { matchingJobs, skippedFinal } = (await inject(app.handler, `/api/runs/refresh/estimate?scope=${scope}&skipCheckedWithinDays=${days}`)).json();
      return { matchingJobs, skippedFinal };
    },
    flags: (flags: object) => setJobFlags(app, url, flags),
    async read() {
      const { job, debug } = (await inject(app.handler, `/api/jobs/${encodeJobId(url)}?view=archived`)).json();
      return { job, check: debug.lastCheck, debug };
    },
  };
}
const none = { inconclusiveCount: 0, streakStartedAt: null, final: false };

t.test('a Closed result found again more than 48 hours after the first one is final', async t => {
  const job = await setup(t);
  await job.submit();
  t.match((await job.read()).check, none);
  job.at(time(1), page(404));
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'closed:http-404', streakStartedAt: time(1), final: false });
  job.at(time(49), page(410));
  await job.refresh('closed');
  t.match((await job.read()).check, { outcome: 'closed:http-410', streakStartedAt: time(1), final: false }, 'exactly 48 hours is not enough');
  job.at(time(90));
  t.match((await job.read()).check, { final: false }, 'time alone changes nothing');
  t.same(await job.estimate('closed'), { matchingJobs: 1, skippedFinal: 0 });
  job.at(time(49, 1));
  await job.submit();
  t.match((await job.read()).check, { outcome: 'closed:http-410', streakStartedAt: time(1), final: true });
  const fetched = job.fetches;
  job.at(time(1000), page());
  t.same(await job.estimate('closed'), { matchingJobs: 0, skippedFinal: 1 });
  t.same(await job.estimate('all'), { matchingJobs: 0, skippedFinal: 1 });
  await job.submit();
  await job.submit('Changed feed');
  t.equal(job.fetches, fetched, 'neither unchanged nor changed Intake fetches it');
  t.match((await job.read()).job, { closed: true, lastSeen: time(1000) });
});

t.test('Inconclusive checks are counted across reasons, and reading the page resets them', async t => {
  const job = await setup(t);
  await job.submit();
  job.at(time(1), page(503));
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'inconclusive:http-5xx', inconclusiveCount: 1, streakStartedAt: time(1), final: false });
  job.at(time(2), textless);
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'inconclusive:unextractable', inconclusiveCount: 2, streakStartedAt: time(1), final: false });
  job.at(time(3), new Error('Timeout'));
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'inconclusive:network-error', inconclusiveCount: 3, streakStartedAt: time(1), final: false });
  job.at(time(48.5), page());
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'open', ...none });
  job.at(time(60), page(503));
  await job.refresh();
  t.match((await job.read()).check, { inconclusiveCount: 1, streakStartedAt: time(60) });
  job.at(time(61), page(404));
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'closed:http-404', inconclusiveCount: 0, streakStartedAt: time(61), final: false });
});

for (const [name, flags, archived] of [['Inbox', {}, true], ['Starred', { starred: true }, false], ['Applied', { applied: 'user-confirmed' }, false]] as const) {
  t.test(`still Inconclusive after 48 hours closes the ${name} Job as unreachable at once`, async t => {
    const job = await setup(t);
    await job.submit();
    await job.flags(flags);
    job.at(time(0), page(503));
    await job.refresh();
    job.at(time(48), textless);
    await job.refresh();
    t.match(await job.read(), { job: { closed: false }, check: { inconclusiveCount: 2, final: false } }, 'exactly 48 hours is not enough');
    job.at(time(48, 1));
    await job.refresh();
    t.match(await job.read(), {
      job: { ...flags, closed: true, closedReason: 'unreachable', closedAt: time(48, 1), archived, description: body },
      check: { outcome: 'closed:unreachable', inconclusiveCount: 3, streakStartedAt: time(0), final: true },
    });
    t.match((await inject(job.app.handler, '/api/runs')).json().runs[0], { jobsFinished: 1, jobsError: 0 });
    const fetched = job.fetches;
    await job.submit();
    await job.submit('Changed feed');
    t.same(await job.estimate('all'), { matchingJobs: 0, skippedFinal: 1 });
    t.equal(job.fetches, fetched);
  });
}

t.test('Apply, Mark Applied, Apply Proof and Restore clear an unreachable Job for another round of checks', async t => {
  const actions: Record<string, (job: Awaited<ReturnType<typeof setup>>) => Promise<unknown>> = {
    Apply: job => job.post(`/api/jobs/${encodeJobId(url)}/apply`),
    'Mark Applied': job => job.flags({ applied: 'user-confirmed' }),
    'Apply Proof': job => job.agent(`/api/jobs/${encodeJobId(url)}/apply-proof`, { submittedAt: time(50), url, fields: { name: 'Candidate' } }),
    Restore: job => job.flags({ archived: false }),
  };
  for (const [name, act] of Object.entries(actions)) {
    const job = await setup(t);
    await job.submit();
    job.at(time(0), page(503));
    await job.refresh();
    job.at(time(49));
    await job.refresh();
    t.match(await job.read(), { job: { closedReason: 'unreachable' }, check: { final: true } });
    await act(job);
    t.match(await job.read(), { job: { closed: false, closedReason: null }, check: none }, name);
    job.at(time(100));
    await job.submit('Changed feed');
    t.match(await job.read(), { job: { closed: false }, check: { inconclusiveCount: 1, streakStartedAt: time(100), final: false } }, `${name} starts a new streak`);
  }
});

t.test('challenges and 429s never start, extend or end a streak', async t => {
  const job = await setup(t);
  await job.submit();
  for (const [hours, response, outcome] of [[1, challenge, 'inconclusive:bot-wall'], [2, page(202), 'inconclusive:http-202-challenge'], [100, challenge, 'inconclusive:bot-wall'],
    [101, limited, 'deferred:http-429'], [200, limited, 'deferred:http-429']] as const) {
    job.at(time(hours), response);
    await job.refresh();
    t.match(await job.read(), { job: { closed: false }, check: { outcome, ...none } });
  }
  job.at(time(201), page(503));
  await job.refresh();
  for (const response of [challenge, page(202), limited]) {
    job.at(time(300), response);
    await job.refresh();
    t.match(await job.read(), { job: { closed: false }, check: { inconclusiveCount: 1, streakStartedAt: time(201), final: false } });
  }
  job.at(time(301), page(503));
  await job.refresh();
  t.match(await job.read(), { job: { closed: true, closedReason: 'unreachable' }, check: { inconclusiveCount: 2, final: true } });
});

t.test('challenges and 429s leave a Closed streak alone', async t => {
  const job = await setup(t);
  await job.submit();
  job.at(time(0), page(404));
  await job.refresh();
  for (const [hours, response] of [[49, challenge], [50, limited]] as const) {
    job.at(time(hours), response);
    await job.refresh('closed');
    t.match(await job.read(), { job: { closedReason: 'http-404' }, check: { streakStartedAt: time(0), final: false } });
  }
  job.at(time(51), page(404));
  await job.refresh('closed');
  t.match((await job.read()).check, { final: true });
});

t.test('a Closed Job that turns Inconclusive becomes final with its original reason', async t => {
  const job = await setup(t);
  await job.submit();
  job.at(time(0), page(404));
  await job.refresh();
  job.at(time(10), page(503));
  await job.refresh('closed');
  t.match(await job.read(), { job: { closedReason: 'http-404', closedAt: time(0) }, check: { inconclusiveCount: 1, streakStartedAt: time(10), final: false } });
  job.at(time(49));
  await job.refresh('closed');
  t.match((await job.read()).check, { inconclusiveCount: 2, final: false }, 'the older Closed streak does not count for an Inconclusive result');
  job.at(time(58, 1));
  await job.refresh('closed');
  t.match(await job.read(), { job: { closed: true, closedReason: 'http-404', closedAt: time(0) }, check: { outcome: 'inconclusive:http-5xx', final: true } });
});

t.test('an Inconclusive check between two Closed ones does not restart the Closed streak', async t => {
  const job = await setup(t);
  await job.submit();
  for (const [hours, status] of [[0, 404], [47, 503], [49, 404]] as const) {
    job.at(time(hours), page(status));
    await job.refresh(hours ? 'closed' : 'visible');
  }
  t.match(await job.read(), { check: { outcome: 'closed:http-404', inconclusiveCount: 0, streakStartedAt: time(0), final: true } });
});

t.test('a Browser Agent report does not start the Closed streak, and reopening clears it', async t => {
  const job = await setup(t);
  await job.submit();
  await job.agent(`/api/agent/jobs/${encodeJobId(url)}/blocker`, { blocker: 'job-closed' });
  t.match(await job.read(), { job: { closed: true }, check: none });
  job.at(time(100), page(404));
  await job.refresh('closed');
  t.match((await job.read()).check, { streakStartedAt: time(100), final: false });
  job.at(time(101), page());
  await job.refresh('closed');
  t.match(await job.read(), { job: { closed: false }, check: { outcome: 'reopened', ...none } });
  job.at(time(200), page(404));
  await job.refresh();
  t.match((await job.read()).check, { streakStartedAt: time(200), final: false });
});

t.test('a failed Description Check means the page was read, so it resets the streak and is never final', async t => {
  const job = await setup(t);
  await job.submit();
  job.at(time(1), page(503));
  await job.refresh();
  job.jevDown(true);
  for (const hours of [100, 200]) {
    job.at(time(hours), unusable);
    await job.refresh();
    t.match(await job.read(), { job: { closed: false, description: body }, check: { outcome: 'inconclusive:description-check-error', ...none } });
  }
  job.jevDown(false);
  await job.refresh();
  t.match(await job.read(), { job: { closedReason: 'description-check-failed' }, check: { streakStartedAt: time(200), final: false } });
});

t.test('the give-up time is an app option', async t => {
  const job = await setup(t, { giveUpAfterHours: 2 });
  await job.submit();
  job.at(time(0), page(503));
  await job.refresh();
  job.at(time(2, 1));
  await job.refresh();
  t.match((await job.read()).job, { closedReason: 'unreachable' });
});

t.test('only a check that read the page or closed the Job counts for the recency window', async t => {
  const job = await setup(t);
  await job.submit();
  job.at(time(24 * 8), page(503));
  t.equal((await job.estimate('visible', 7)).matchingJobs, 1);
  for (const response of [page(503), challenge, limited]) {
    job.at(time(24 * 8), response);
    await job.refresh();
    t.equal((await job.estimate('visible', 7)).matchingJobs, 1, 'still due');
  }
  job.jevDown(true);
  job.at(time(24 * 8 + 1), unusable);
  await job.refresh();
  t.match((await job.read()).check, { outcome: 'inconclusive:description-check-error' });
  t.equal((await job.estimate('visible', 7)).matchingJobs, 1, 'a failed Description Check is still due');
  job.jevDown(false);
  job.at(time(24 * 8 + 2), page());
  await job.refresh();
  t.equal((await job.estimate('visible', 7)).matchingJobs, 0);
  job.at(time(24 * 8 + 3), page(503));
  await job.refresh();
  t.equal((await job.estimate('visible', 7)).matchingJobs, 0, 'an Inconclusive check does not undo the earlier read');
  job.at(time(24 * 8 + 4), page(404));
  await job.refresh();
  t.equal((await job.estimate('closed', 7)).matchingJobs, 0);
});

const unreadable = [['an unreachable page', page(403)], ['a timeout', new Error('Timeout')], ['a page without text', textless]] as const;
for (const [name, response] of unreadable) {
  for (const description of [undefined, 'Unusable feed text']) {
    t.test(`${name} leaves a new Job ${description ? 'whose Intake description fails ' : ''}Unchecked until the give-up rule makes it Invalid`, async t => {
      const job = await setup(t);
      job.at(time(0), response);
      await job.submit(description);
      t.match(await job.read(), { job: { description: null, state: 'Unchecked', closed: false },
        check: { inconclusiveCount: 1, streakStartedAt: time(0), final: false } });
      job.at(time(48));
      await job.submit(description);
      t.match(await job.read(), { job: { state: 'Unchecked' }, check: { inconclusiveCount: 2, final: false } }, 'exactly 48 hours is not enough');
      job.at(time(48, 1));
      await job.submit(description);
      t.match(await job.read(), { job: { state: 'Invalid', closed: false }, check: { inconclusiveCount: 3, streakStartedAt: time(0), final: true } });
      const fetched = job.fetches;
      job.at(time(100), page());
      await job.submit(description);
      t.equal(job.fetches, fetched, 'unchanged Intake does not fetch an Invalid Job');
      await job.submit('A new and clear feed text');
      t.equal(job.fetches, fetched + 1, 'a changed Intake description does');
      t.match(await job.read(), { job: { state: null, description: body }, check: none });
    });
  }
}

t.test('past the give-up time, a passing Intake description still wins over Invalid', async t => {
  const job = await setup(t);
  job.at(time(0), page(503));
  await job.submit();
  job.at(time(49));
  await job.submit('Clear feed text');
  t.match(await job.read(), { job: { state: null, description: 'Clear feed text', closed: false }, check: { inconclusiveCount: 2, final: false } });
  job.at(time(50));
  await job.refresh();
  t.match(await job.read(), { job: { closed: true, closedReason: 'unreachable', description: 'Clear feed text' } });
});

t.test('past the give-up time, an Intake check that cannot run leaves the Job Unchecked', async t => {
  const job = await setup(t);
  job.at(time(0), page(503));
  await job.submit('Unusable feed text');
  job.at(time(49));
  job.jevDown(true);
  await job.submit('Unusable, reworded feed text');
  t.match(await job.read(), { job: { state: 'Unchecked' }, check: { inconclusiveCount: 2, final: false } });
  job.jevDown(false);
  await job.submit('Unusable, reworded feed text');
  t.match(await job.read(), { job: { state: 'Invalid' }, check: { final: true } });
});

t.test('challenges and 429s leave a Job without a Description Unchecked, even after an older streak', async t => {
  const job = await setup(t);
  job.at(time(0), challenge);
  await job.submit('Unusable feed text');
  job.at(time(100));
  await job.submit('Unusable feed text');
  t.match(await job.read(), { job: { state: 'Unchecked' }, check: none });
  job.at(time(101), page(503));
  await job.submit('Unusable feed text');
  job.at(time(200), challenge);
  await job.submit('Unusable feed text');
  t.match(await job.read(), { job: { state: 'Unchecked' }, check: { inconclusiveCount: 1, streakStartedAt: time(101), final: false } });
  job.at(time(201), limited);
  await job.submit('Unusable feed text');
  t.match(await job.read(), { job: { state: 'Unchecked' }, check: { outcome: 'deferred:http-429', inconclusiveCount: 1, final: false } });
});

t.test('a page that was read and rejected is Invalid at once when no Intake description passes', async t => {
  for (const description of [undefined, 'Unusable feed text']) {
    const job = await setup(t);
    job.at(time(0), unusable);
    await job.submit(description);
    t.match(await job.read(), { job: { state: 'Invalid' }, check: { inconclusiveCount: 0, final: true } });
    const fetched = job.fetches;
    await job.submit(description);
    t.equal(job.fetches, fetched);
  }
});

t.test('a failed Description Check on a new Job resets its streak and leaves it Unchecked', async t => {
  const job = await setup(t);
  job.at(time(0), page(503));
  await job.submit();
  job.at(time(49), page());
  job.jevDown(true);
  await job.submit();
  t.match(await job.read(), { job: { state: 'Unchecked' }, check: { outcome: 'inconclusive:description-check-error', ...none } });
});

t.test('a Closed Job without a Description is never turned Invalid', async t => {
  const job = await setup(t);
  job.at(time(0), page(404));
  await job.submit('Unusable feed text');
  for (const hours of [1, 50]) {
    job.at(time(hours), page(503));
    await job.submit('Unusable feed text');
  }
  t.match(await job.read(), { job: { closed: true, closedReason: 'http-404', state: 'Unchecked' }, check: { inconclusiveCount: 2, final: true } });
});

t.test('a manual retry and a Pipeline Run fetch an unreadable Job by the same rule, and can still recover it once Invalid', async t => {
  const job = await setup(t);
  job.at(time(0), page(503));
  await job.submit();
  job.at(time(49));
  t.equal((await job.post(`/api/jobs/${encodeJobId(url)}/judge`, { mode: 'missing' })).statusCode, 200);
  t.match(await job.read(), { job: { state: 'Invalid' }, check: { final: true } });
  job.at(time(50), page());
  const run = await job.post('/api/runs/start', { selections: ['invalid'] });
  t.equal(run.statusCode, 202, run.body);
  await job.app.runner.idle();
  t.match(await job.read(), { job: { state: null, description: body }, check: none });
});

t.test('a Closed Job whose page is readable but cannot be checked stays Closed with a restarted streak', async t => {
  const job = await setup(t);
  await job.submit();
  job.at(time(0), page(404));
  await job.refresh();
  job.jevDown(true);
  job.at(time(30), unusable);
  await job.refresh('closed');
  t.match(await job.read(), { job: { closed: true, closedReason: 'http-404' }, check: { outcome: 'inconclusive:description-check-error', ...none } });
  job.at(time(49), page(404));
  await job.refresh('closed');
  t.match((await job.read()).check, { streakStartedAt: time(49), final: false });
});

t.test('a changed Intake description makes an Invalid Job Unchecked while its check cannot run', async t => {
  const job = await setup(t);
  job.at(time(0), unusable);
  await job.submit('Unusable feed text');
  t.match(await job.read(), { job: { state: 'Invalid' } });
  job.jevDown(true);
  job.at(time(1), page(503));
  await job.submit('Clear feed text');
  t.match(await job.read(), { job: { state: 'Unchecked' }, debug: { page: { result: null } }, check: { final: false } });
  job.jevDown(false);
  const run = await job.post('/api/runs/start', { selections: ['not-run', 'incomplete'] });
  t.equal(run.statusCode, 202, run.body);
  await job.app.runner.idle();
  t.match(await job.read(), { job: { state: null, description: 'Clear feed text' } });
});

t.test('a changed Intake description deferred by a 429 is still checked after a restart', async t => {
  const job = await setup(t);
  job.at(time(0), unusable);
  await job.submit('Unusable feed text');
  job.at(time(1), limited);
  await job.submit('Clear feed text');
  t.match(await job.read(), { job: { state: 'Unchecked' }, check: { outcome: 'deferred:http-429', final: false } });
  await job.app.close();
  const reopened = createApp(job.app.dataDir, job.appOptions);
  try {
    job.at(time(2), unusable);
    const started = await inject(reopened.handler, { method: 'POST', url: '/api/runs/refresh/start', payload: { scope: 'inconclusive', skipCheckedWithinDays: 0 } });
    t.equal(started.statusCode, 202, started.body);
    await reopened.runner.idle();
    await reopened.pipeline.idle();
    t.match((await inject(reopened.handler, `/api/jobs/${encodeJobId(url)}`)).json().job, { state: null, description: 'Clear feed text' });
  } finally { await reopened.close(); }
});

t.test('a changed Intake description keeps the Description of a Job that has one, and the final result of a Closed Job', async t => {
  const described = await setup(t);
  described.at(time(0), unusable);
  await described.submit('Clear feed text');
  described.jevDown(true);
  await described.submit('Clear, reworded feed text');
  t.match(await described.read(), { job: { state: null, description: 'Clear feed text' }, debug: { page: { result: 'failed' } } });

  const closed = await setup(t);
  closed.at(time(0), unusable);
  await closed.submit('Unusable feed text');
  await closed.agent(`/api/agent/jobs/${encodeJobId(url)}/blocker`, { blocker: 'job-closed' });
  for (const hours of [1, 50]) {
    closed.at(time(hours), page(404));
    await closed.submit('Unusable feed text');
  }
  t.match((await closed.read()).check, { final: true });
  await closed.submit('Clear feed text');
  t.match(await closed.read(), { job: { closed: true }, debug: { page: { result: 'failed' } }, check: { final: true } });
});
