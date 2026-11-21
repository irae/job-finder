import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { testApp } from './helpers.ts';

const question = { id: 71, kind: 'noul' as const, instructions: 'Can this Job be remote?', yes: 'Yes', no: 'No', threshold: 0.7, dealBreaker: false, criteria: [] };
const prompt = (id: number, context: string): PromptDraft => ({
  id, title: `Prompt ${id}`, summary: '', context, archived: false, enabled: true, questions: [{ ...question, id: id * 10 }],
});
const remote = prompt(91, '<Job>');
const withProfile = prompt(92, '<Job> <Profile>');
const url = (label: string) => `https://example.com/${label}`;

function setup(t: Parameters<typeof testApp>[0], jev: Parameters<typeof testApp>[1] extends infer O ? NonNullable<O extends { jev?: infer J } ? J : never> : never) {
  const app = testApp(t, { jev });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const run = (payload: unknown = {}) => inject(app.handler, { method: 'POST', url: '/api/judgment/batch', payload: payload as object });
  const save = (draft: PromptDraft) => inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
  const addJobs = async (labels: string[], pages: Record<string, number | null> = {}) => {
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: labels.map(label => ({ url: url(label) })) } });
    for (const label of labels) {
      const status = pages[label] === undefined ? 200 : pages[label];
      if (status === null) continue;
      db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(url(label), 'http', status, url(label), 'text/plain', 'job-pages/x', '2026-01-01', status === 200 ? label : ' ', 'selector');
    }
  };
  const flag = (label: string, column: 'starred' | 'archived') => db.prepare(`UPDATE jobs SET ${column} = 1 WHERE url = ?`).run(url(label));
  return { app, db, run, save, addJobs, flag };
}

t.test('a Run judges only Starred, not Archived Jobs and refuses client-chosen scope or an empty Starred set', async t => {
  const calls: string[] = [];
  const { run, save, addJobs, flag, db } = setup(t, async ({ state }) => {
    calls.push(state);
    return { model: 'jev-test', answers: { 910: { type: 'noul', noul: 0.9 } } };
  });
  await addJobs(['starred', 'plain', 'archived']);
  await flag('starred', 'starred');
  await flag('archived', 'starred');
  await flag('archived', 'archived');
  await save(remote);

  for (const payload of [{ jobs: [url('plain')] }, { urls: [url('plain')] }, { jobUrls: [] }, [url('plain')]]) {
    t.equal((await run(payload)).statusCode, 400, JSON.stringify(payload));
  }
  t.equal(calls.length, 0);

  const report = await run();
  t.equal(report.statusCode, 200);
  t.match(report.json(), { jobs: 1, prompts: 1, answered: 1, reused: 0, failed: 0, notFetched: 0, invalid: 0, failures: [], problems: [] });
  t.same(calls, ['starred']);
  t.same(db.prepare('SELECT url FROM judgments').all(), [{ url: url('starred') }]);

  db.prepare('UPDATE jobs SET starred = 0').run();
  const empty = await run();
  t.equal(empty.statusCode, 400);
  t.match(empty.json(), { error: /Star/ });
  t.equal(calls.length, 1);
});

t.test('the report counts answered, reused, failed, Not fetched and Invalid, logs failures, and reports Prompt and Profile problems once', async t => {
  const calls: string[] = [];
  const errors = t.capture(console, 'error');
  const { app, run, save, addJobs, flag, db } = setup(t, async ({ state }) => {
    calls.push(state);
    if (state === 'boom') throw new Error('private outbound error');
    return { model: 'jev-test', answers: { 910: { type: 'noul', noul: 0.9 } } };
  });
  await addJobs(['reused', 'fresh', 'boom', 'unfetched', 'invalid'], { unfetched: null, invalid: 404 });
  for (const label of ['reused', 'fresh', 'boom', 'unfetched', 'invalid']) await flag(label, 'starred');
  await save(remote);
  await save(withProfile);
  await save({ ...prompt(93, '<Job>'), id: 93 });
  db.prepare("UPDATE prompts SET definition = json_set(definition, '$.questions', json('[]')) WHERE id = 93").run();

  t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('reused'), promptId: 91 } })).statusCode, 200);
  t.same(calls, ['reused']);

  const report = (await run()).json();
  t.match(report, { jobs: 5, answered: 1, reused: 1, failed: 1, notFetched: 1, invalid: 1 });
  t.same(report.failures, [{ url: url('boom'), promptId: 91, reason: 'Could not complete the JEV request.' }]);
  t.same(report.problems.map((problem: { promptId: number; reason: string }) => [problem.promptId, problem.reason]),
    [[92, 'Missing Profile content.'], [93, 'Add a question.']]);
  t.same(calls.sort(), ['boom', 'fresh', 'reused']);
  t.same(errors().map(call => call.args.join(' ')), [`JEV call failed for ${url('boom')} with Prompt 91: Could not complete the JEV request.`]);
  t.equal(db.prepare('SELECT COUNT(*) AS n FROM judgments').get()!.n, 2);

  const again = (await run()).json();
  t.match(again, { answered: 0, reused: 2, failed: 1, notFetched: 1, invalid: 1 });
});

t.test('a second concurrent Run is refused with 409 and the first still finishes', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const begun = new Promise<void>(resolve => { started = resolve; });
  const { run, save, addJobs, flag } = setup(t, async () => {
    started();
    await gate;
    return { model: 'jev-test', answers: { 910: { type: 'noul', noul: 0.9 } } };
  });
  await addJobs(['a']);
  await flag('a', 'starred');
  await save(remote);
  const first = run();
  await begun;
  t.equal((await run()).statusCode, 409);
  release();
  t.match((await first).json(), { answered: 1 });
  t.equal((await run()).statusCode, 200);
});
