import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { FetchedJobPage } from '../../src/jobpages/fetch.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import { inboxAgreement, setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = 'https://example.com/jobs/test-engineer';
const body = 'Design reliable test systems and maintain the tools the team uses to verify each release. '.repeat(5).trim();
const changed = 'Lead geological surveys across remote mountain ranges and analyze collected mineral samples. '.repeat(5).trim();
const page = (text = body, status = 200): FetchedJobPage => ({
  kind: 'page', via: 'http', status, finalUrl: url, contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});
const day = (n: number) => `2026-12-0${n}T00:00:00.000Z`;

async function setup(t: Parameters<typeof testApp>[0]) {
  let now = day(1);
  let response = page();
  const app = testApp(t, {
    now: () => new Date(now),
    fetchPage: async () => response,
    jev: async (input: JevInput) => {
      const [id] = Object.keys(input.questions);
      return { model: 'test', answers: { [id!]: id === '30'
        ? { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }
        : { type: 'noul', noul: input.state.includes('Unusable') ? 0.1 : 0.9 } } };
    },
  });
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
  const post = (path: string, payload: object = {}) => inject(app.handler, { method: 'POST', url: path, payload });
  return {
    app, post,
    at(when: string, next: FetchedJobPage) { now = when; response = next; },
    async submit(description?: string) {
      const intake = await post('/api/intake', { source: 'synthetic', jobs: [{ url, description }] });
      strictEqual(intake.statusCode, 200, intake.body);
      await app.pipeline.idle();
    },
    async refresh(scope = 'visible') {
      const started = await post('/api/runs/refresh/start', { scope, skipCheckedWithinDays: 0 });
      strictEqual(started.statusCode, 202, started.body);
      await app.runner.idle();
      await app.pipeline.idle();
    },
    flags: (flags: object) => setJobFlags(app, url, flags),
    async job() { return (await inject(app.handler, `/api/jobs/${encodeJobId(url)}`)).json().job; },
  };
}

t.test('a Refresh Run that replaces the Description records when, in the list and on Job detail, and makes the Job Unread', async t => {
  const job = await setup(t);
  await job.submit();
  t.match(await job.job(), { description: body, descriptionUpdatedAt: null }, 'a first Description is not an update');
  await job.flags({ read: true });
  job.at(day(2), page(changed));
  await job.refresh();
  t.match(await job.job(), { description: changed, descriptionUpdatedAt: day(2), read: false });
  t.match(await inboxAgreement(job.app, 'view=unread&incomplete=true'), { total: 1, jobs: [{ descriptionUpdatedAt: day(2) }] });
});

t.test('an Intake fetch that replaces the Description records when and makes the Job Unread', async t => {
  const job = await setup(t);
  await job.submit('Old feed');
  await job.flags({ read: true });
  job.at(day(2), page(changed));
  await job.submit('New feed');
  t.match(await job.job(), { description: changed, descriptionUpdatedAt: day(2), read: false });
});

t.test('an equivalent page is not an update and keeps the time of the last one', async t => {
  const job = await setup(t);
  await job.submit();
  await job.flags({ read: true });
  job.at(day(2), page(`Posted 3 days ago\n${body}`));
  await job.refresh();
  t.match(await job.job(), { descriptionUpdatedAt: null, read: true });
  job.at(day(3), page(changed));
  await job.refresh();
  await job.flags({ read: true });
  job.at(day(4), page(`**${changed}**`));
  await job.refresh();
  t.match(await job.job(), { descriptionUpdatedAt: day(3), read: true });
});

for (const [name, first] of [['no Job Page', page('', 503)], ['a rejected Job Page', page('Unusable directory of contacts for the web portal. '.repeat(12))]] as const) {
  t.test(`a page equivalent to the Intake description is not an update after ${name}`, async t => {
    const job = await setup(t);
    job.at(day(1), first);
    await job.submit(body);
    t.match(await job.job(), { description: body, descriptionUpdatedAt: null });
    await job.flags({ read: true });
    job.at(day(2), page(`Posted 3 days ago\n${body}`));
    await job.refresh();
    t.match(await job.job(), { closed: false, descriptionUpdatedAt: null, read: true });
    job.at(day(3), page(changed));
    await job.refresh();
    t.match(await job.job(), { description: changed, descriptionUpdatedAt: day(3), read: false });
  });
}

t.test('a first Description on a Job that had none is not an update', async t => {
  const job = await setup(t);
  job.at(day(1), page('', 503));
  await job.submit();
  await job.flags({ read: true });
  job.at(day(2), page());
  await job.submit();
  t.match(await job.job(), { description: body, descriptionUpdatedAt: null, read: true });
});

for (const [name, text, updated] of [['a different', changed, true], ['the same', body, false]] as const) {
  t.test(`a Job that reopens into the Inbox with ${name} Description is ${updated ? 'updated and Unread' : 'left as it was'}`, async t => {
    const job = await setup(t);
    await job.submit();
    await job.flags({ read: true });
    job.at(day(2), page('', 404));
    await job.refresh();
    t.match(await job.job(), { closed: true, archived: true, descriptionUpdatedAt: null, read: true });
    job.at(day(3), page(text));
    await job.refresh('closed');
    t.match(await job.job(), { closed: false, archived: false, description: text, descriptionUpdatedAt: updated ? day(3) : null, read: !updated });
  });
}

const outsideInbox: Record<string, (job: Awaited<ReturnType<typeof setup>>) => Promise<unknown>> = {
  Started: job => job.post(`/api/jobs/${encodeJobId(url)}/apply`),
  Applied: job => job.flags({ applied: 'user-confirmed' }),
  Archived: job => job.flags({ archived: true }),
  'manually Archived, then Closed': async job => {
    await job.flags({ archived: true });
    job.at(day(2), page('', 404));
    await job.submit('Feed while closed');
  },
  Stopped: async job => {
    const db = new DatabaseSync(join(job.app.dataDir, 'jobs.sqlite'));
    try { db.prepare('UPDATE pipeline_attempts SET stopped = 1').run(); } finally { db.close(); }
  },
};
for (const [name, leaveInbox] of Object.entries(outsideInbox)) {
  t.test(`an updated ${name} Job records the update and stays Read`, async t => {
    const job = await setup(t);
    await job.submit('Old feed');
    await job.flags({ read: true });
    await leaveInbox(job);
    job.at(day(3), page(changed));
    await job.submit('New feed');
    t.match(await job.job(), { closed: false, description: changed, descriptionUpdatedAt: day(3), read: true });
  });
}
