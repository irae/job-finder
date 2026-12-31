import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { checkPages, setJobFlags, setPipeline, testApp } from './helpers.ts';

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
  const run = (payload: unknown = { promptId: 'all' }) => inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: payload as object });
  const scoring = new Set<number>();
  const save = async (draft: PromptDraft) => {
    const res = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    if (res.statusCode === 200 && draft.enabled && !draft.archived) {
      scoring.add(draft.id);
      await setPipeline(app, { scoring: [...scoring] });
    }
    return res;
  };
  const addJobs = async (labels: string[], pages: Record<string, number | null> = {}) => {
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: labels.map(label => ({ url: url(label) })) } });
    for (const label of labels) {
      if (pages[label] === 404) await flag(label, 'starred');
      const status = pages[label] === undefined ? 200 : pages[label];
      if (status === null) continue;
      db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)')
        .run(url(label), 'http', status, url(label), 'text/plain', 'job-pages/x', '2026-01-01', status === 200 ? label : ' ', 'selector'); checkPages(db);
    }
  };
  const flag = (label: string, column: 'starred' | 'archived') => setJobFlags(app, url(label), { [column]: true });
  return { app, db, run, save, addJobs, flag };
}

t.test('a Run judges only Starred, not Archived Jobs and refuses client-chosen scope or an empty Starred set', async t => {
  const calls: string[] = [];
  const { app, run, save, addJobs, flag } = setup(t, async ({ state }) => {
    calls.push(state);
    return { model: 'jev-test', answers: { 910: { type: 'noul', noul: 0.9 } } };
  });
  await addJobs(['starred', 'plain', 'archived']);
  await flag('starred', 'starred');
  await flag('archived', 'starred');
  await flag('archived', 'archived');
  await save(remote);

  for (const payload of [{}, { jobs: [url('plain')] }, { promptId: 'all', jobs: [url('plain')] }, { urls: [url('plain')] }, { jobUrls: [] }, [url('plain')], { promptId: '91' }]) {
    t.equal((await run(payload)).statusCode, 400, JSON.stringify(payload));
  }
  t.equal(calls.length, 0);

  const report = await run();
  t.equal(report.statusCode, 200);
  t.match(report.json(), { jobs: 1, prompts: 1, answered: 1, reused: 0, failed: 0, unchecked: 0, invalid: 0, failures: [], problems: [] });
  t.same(calls, ['starred']);

  await setJobFlags(app, url('starred'), { starred: false });
  const empty = await run();
  t.equal(empty.statusCode, 400);
  t.match(empty.json(), { error: /Star/ });
  t.equal(calls.length, 1);
});

t.test('the report counts answered, reused, failed, Unchecked and Invalid, logs failures, and reports Prompt and Profile problems once', async t => {
  const calls: string[] = [];
  const errors = t.capture(console, 'error');
  const { app, run, save, addJobs, flag, db } = setup(t, async ({ state }) => {
    calls.push(state);
    if (state === 'boom') throw new Error('private outbound error');
    return { model: 'jev-test', answers: { 910: { type: 'noul', noul: 0.9 } } };
  });
  await addJobs(['reused', 'fresh', 'boom', 'unfetched', 'invalid'], { unfetched: null, invalid: 404 });
  for (const label of ['reused', 'fresh', 'boom', 'unfetched']) await flag(label, 'starred');
  await save(remote);
  await save(withProfile);
  await save({ ...prompt(93, '<Job>'), id: 93 });
  db.prepare("UPDATE prompts SET definition = json_set(definition, '$.questions', json('[]')) WHERE id = 93").run();

  t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('reused'), promptId: 91 } })).statusCode, 200);
  t.same(calls, ['reused']);

  const report = (await run()).json();
  t.match(report, { jobs: 5, answered: 1, reused: 1, failed: 1, unchecked: 1, invalid: 1 });
  t.same(report.failures, [{ url: url('boom'), promptId: 91, reason: 'Could not complete the JEV request.' }]);
  t.same(report.problems.map((problem: { promptId: number; reason: string }) => [problem.promptId, problem.reason]),
    [[92, 'Missing Profile content. Save a Profile on Candidate and put it in use.'], [93, 'Add a question.']]);
  t.same(calls.sort(), ['boom', 'fresh', 'reused']);
  t.same(errors().map(call => call.args.join(' ')), ['[JEV] Evaluation failed: network']);

  const again = (await run()).json();
  t.match(again, { answered: 0, reused: 2, failed: 1, unchecked: 1, invalid: 1 });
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


t.test('a JEV batch refuses all Prompts in use when none are, and unknown or archived Prompts', async t => {
  const { run, save, addJobs, flag } = setup(t, async () => { throw new Error('Unexpected JEV call'); });
  await addJobs(['starred']);
  await flag('starred', 'starred');
  const none = await run();
  t.equal(none.statusCode, 400);
  t.match(none.json(), { error: /No Prompts are in use/ });
  t.equal((await run({ promptId: 404 })).statusCode, 404);
  await save({ ...remote, archived: true, enabled: false });
  t.equal((await run({ promptId: remote.id })).statusCode, 400);
});

t.test('a JEV batch judges Starred Jobs with one saved Prompt, returns each outcome, and saved answers load without JEV', async t => {
  const calls: string[] = [];
  const { app, run, save, addJobs, flag } = setup(t, async ({ state }) => {
    calls.push(state);
    return { model: 'jev-test', answers: { 910: { type: 'noul', noul: 0.9 }, 940: { type: 'noul', noul: 0.2 } } };
  });
  const tryOut = prompt(94, '<Job>');
  await addJobs(['first', 'second', 'unfetched'], { unfetched: null });
  for (const label of ['first', 'second', 'unfetched']) await flag(label, 'starred');
  await save(remote);
  await save({ ...tryOut, enabled: false, questions: [{ ...question, id: 940 }] });
  const answers = async (promptId: number | 'all') => (await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch/answer', payload: { promptId } })).json();

  const preview = (await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('first'), promptId: 94 } })).json();
  t.match(preview.results, [{ promptId: 94, reused: false, outcome: { status: 'Answered' } }]);
  t.same((await answers(94)).results.map((result: { url: string; outcome: { status: string } | null }) => [result.url, result.outcome?.status ?? null]),
    [[url('first'), 'Answered'], [url('second'), null], [url('unfetched'), null]]);
  t.equal(calls.length, 1);

  const report = (await run({ promptId: 94 })).json();
  t.match(report, { jobs: 3, prompts: 1, answered: 1, reused: 1, failed: 0, unchecked: 1, invalid: 0 });
  t.match(report.results, [
    { url: url('first'), promptId: 94, reused: true, outcome: { status: 'Answered', answers: { 940: { noul: 0.2 } } } },
    { url: url('second'), promptId: 94, reused: false, outcome: { status: 'Answered' } },
    { url: url('unfetched'), promptId: 94, reused: false, outcome: { status: 'Unchecked' } },
  ]);
  t.same(calls.sort(), ['first', 'second']);

  const all = (await run()).json();
  t.match(all, { prompts: 1, answered: 2, reused: 0, unchecked: 1 });
  t.same(all.results.map((result: { promptId: number }) => result.promptId), [91, 91, 91]);
  t.same((await answers('all')).results.map((result: { outcome: { status: string } | null }) => result.outcome?.status ?? null), ['Answered', 'Answered', null]);
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch/answer', payload: { promptId: 94, jobs: [] } })).statusCode, 400);
});
