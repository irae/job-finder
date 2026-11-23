import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { seedJobPage, setJobFlags, testApp } from './helpers.ts';

const url = (label: string) => `https://example.com/preferences-${label}`;
const prompt = (id: number, context: string): PromptDraft => ({ id, title: `Prompt ${id}`, summary: '', context, archived: false,
  enabled: true, questions: [{ id: id * 10, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false,
    criteria: [] }] });
const withPreferences = prompt(1, '<Job>\n\nWants:\n<CandidatePreferences>');
const jobOnly = prompt(2, 'Job:\n<Job>');

function setup(t: Parameters<typeof testApp>[0], onCall?: (state: string) => void | Promise<void>) {
  const states: string[] = [];
  const diagnostics: string[] = [];
  const app = testApp(t, { logJudgmentAction: message => diagnostics.push(message), jev: async ({ state, questions }) => {
    states.push(state);
    await onCall?.(state);
    return { model: 'fake-jev', answers: Object.fromEntries(Object.keys(questions).map(id => [id, { type: 'noul', noul: 0.8 }])) };
  } });
  const request = (options: Parameters<typeof inject>[1]) => inject(app.handler, options);
  const post = (path: string, payload: object) => request({ method: 'POST', url: path, payload });
  const save = (draft: PromptDraft) => request({ method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
  const writePreferences = (content: string) => writeFileSync(join(app.dataDir, 'preferences.md'), content);
  const refresh = () => post('/api/candidate/refresh', {});
  const addJobs = async (...labels: string[]) => {
    await post('/api/intake', { source: 'synthetic', jobs: labels.map(label => ({ url: url(label) })) });
    for (const label of labels) {
      seedJobPage(app, url(label), `Page ${label}`);
      await setJobFlags(app, url(label), { starred: true });
    }
  };
  const preview = async (label: string, promptId: number | 'all' = 'all') =>
    (await post('/api/judgment/preview', { jobUrl: url(label), promptId })).json().results;
  const batch = () => post('/api/judgment/starred-batch', { promptId: 'all' });
  const judge = (label: string, payload = {}) => post(`/api/jobs/${encodeJobId(url(label))}/judge`, payload);
  const detail = async (label: string) => (await request(`/api/jobs/${encodeJobId(url(label))}?view=inbox`)).json();
  return { app, states, diagnostics, request, post, save, writePreferences, refresh, addJobs, preview, batch, judge, detail };
}

t.test('Preview expands Candidate Preferences in the same single pass as the Job', async t => {
  const { states, save, writePreferences, addJobs, preview } = setup(t);
  writePreferences('USD 150k <Job> or more');
  await addJobs('a');
  t.equal((await save(withPreferences)).statusCode, 200);
  t.match(await preview('a', 1), [{ outcome: { status: 'Answered', state: 'Page a\n\nWants:\nUSD 150k <Job> or more' } }]);
  t.same(states, ['Page a\n\nWants:\nUSD 150k <Job> or more']);
});

t.test('missing or blank Candidate Preferences skip only the Prompts that need them', async t => {
  const { states, diagnostics, request, post, save, writePreferences, refresh, addJobs, preview, batch, judge } = setup(t);
  const reason = 'Missing Candidate Preferences content. Select a non-blank Markdown file in Candidate Preferences, or add preferences.md in the data directory and click Refresh.';
  await addJobs('preview', 'judge');
  await save(withPreferences);
  await save(jobOnly);
  t.match(await preview('preview'), [
    { promptId: 1, outcome: { status: 'Not judged', reason } },
    { promptId: 2, outcome: { status: 'Answered' } },
  ]);

  writePreferences(' \n');
  t.equal((await refresh()).statusCode, 200);
  const judged = await judge('judge');
  t.equal(judged.statusCode, 200);
  t.match(judged.json(), { evaluated: 1, problems: [{ promptId: 1, reason }],
    judgments: [{ state: 'Not judged' }, { state: 'Answered' }] });
  const blocked = await judge('judge');
  t.equal(blocked.statusCode, 400);
  t.match(blocked.json(), { error: reason });

  await addJobs('batch');
  t.match((await batch()).json(), { answered: 1, reused: 2, failed: 0, problems: [{ promptId: 1, reason }] });
  t.match((await request('/api/runs/estimate?promptId=1&selection=all')).json(), { matchingJobs: 0, issues: [reason] });
  const start = await post('/api/runs/start', { promptId: 1, selection: 'all' });
  t.equal(start.statusCode, 400);
  t.match(start.json(), { error: reason });
  t.same(states, ['Job:\nPage preview', 'Job:\nPage judge', 'Job:\nPage batch']);
  await post('/api/judgment/preview/answer', { jobUrl: url('preview'), promptId: 'all' });
  await post('/api/judgment/starred-batch/answer', { promptId: 'all' });
  t.same(diagnostics, [
    '[JEV] Preview: 1 answered, 0 reused, 0 failed, 1 blocked, 0 not fetched, 0 invalid',
    '[JEV] Starred batch: 1 answered, 2 reused, 0 failed, 1 blocked, 0 not fetched, 0 invalid',
  ]);
});

t.test('replacing, removing and restoring preferences affects only the Judgments using them after Refresh', async t => {
  const { app, states, post, save, writePreferences, refresh, addJobs, batch, judge, detail } = setup(t);
  const lookup = async () => (await post('/api/judgment/preview/answer', { jobUrl: url('a'), promptId: 'all' })).json().results;
  const original = 'Prefer remote';
  writePreferences(original);
  await addJobs('a');
  await save(withPreferences);
  await save(jobOnly);
  t.match((await batch()).json(), { answered: 2, reused: 0 });
  t.match(await detail('a'), { judgments: [{ state: 'Answered' }, { state: 'Answered' }] });

  writePreferences('Prefer hybrid');
  t.match((await batch()).json(), { answered: 0, reused: 2 });
  t.equal((await refresh()).statusCode, 200);
  t.match(await detail('a'), { judgments: [{ state: 'Stale' }, { state: 'Answered' }] });
  t.match(await lookup(), [{ outcome: null }, { outcome: { status: 'Answered', state: 'Job:\nPage a' } }]);
  t.match((await judge('a', { mode: 'stale' })).json(), { evaluated: 1, judgments: [{ state: 'Answered' }, { state: 'Answered' }] });

  rmSync(join(app.dataDir, 'preferences.md'));
  t.equal((await refresh()).statusCode, 200);
  t.match(await detail('a'), { judgments: [{ state: 'Stale', answer: { status: 'Answered' } }, { state: 'Answered' }] });
  t.match(await lookup(), [{ outcome: null }, { outcome: { status: 'Answered' } }]);

  writePreferences(original);
  t.equal((await refresh()).statusCode, 200);
  t.match(await detail('a'), { judgments: [{ state: 'Answered' }, { state: 'Answered' }] });
  t.match(await lookup(), [{ outcome: { state: `Page a\n\nWants:\n${original}` } }, { outcome: { status: 'Answered' } }]);
  t.match((await batch()).json(), { answered: 0, reused: 2 });
  t.same(states, [`Page a\n\nWants:\n${original}`, 'Job:\nPage a', 'Page a\n\nWants:\nPrefer hybrid']);
});

t.test('Preview all reads the Candidate documents once for the action, before the first JEV call', async t => {
  const { states, save, writePreferences, refresh, addJobs, preview } = setup(t, async state => {
    if (state === 'Job:\nPage a') {
      writePreferences('Second');
      t.equal((await refresh()).statusCode, 200);
    }
  });
  writePreferences('First');
  await addJobs('a');
  await save({ ...jobOnly, id: 1 });
  await save({ ...withPreferences, id: 2 });
  await preview('a');
  await preview('a', 2);
  t.same(states, ['Job:\nPage a', 'Page a\n\nWants:\nFirst', 'Page a\n\nWants:\nSecond']);
});

t.test('a pre-feature Judgment and unfinished Run still match a Prompt using only the Profile', async t => {
  const { app, states, request, save, writePreferences, refresh, addJobs, preview, detail } = setup(t);
  const legacy = { ...prompt(1, '<Job>\n\nCandidate:\n<Profile>'), title: 'Fit' };
  await addJobs('A');
  await save(legacy);
  mkdirSync(join(app.dataDir, 'profile'));
  writeFileSync(join(app.dataDir, 'profile', 'resume.md'), 'Resume');
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    const date = '2026-01-01T00:00:00.000Z';
    db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at) VALUES (?, 1, ?, ?, ?, ?)`)
      .run(url('A'), JSON.stringify(legacy), '7b532d55fda60d8765f7fe8736f62cd7375a581cd1b458edd89c7245f3a44f60',
        JSON.stringify({ status: 'Answered', model: 'fake-jev', answers: { 10: { type: 'noul', noul: 0.8 } } }), date);
    db.prepare(`INSERT INTO runs (id, kind, scope, status, stop_reason, prompt_id, prompt_digest, started_at, ended_at,
      jobs_count, prompts_count, answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens)
      VALUES (91, 'run', 'all', 'stopped', 'manual', 1, ?, ?, ?, 1, 1, 0, 0, 0, 0, 0, 0, 0)`)
      .run('f27cc2bee4bc1e7b57da7582a2b00523bf86d029e6ca73fff22053ed9f942b53', date, date);
  } finally { db.close(); }
  writePreferences('An unrelated new document');
  await refresh();
  t.match(await detail('A'), { judgments: [{ state: 'Answered' }] });
  t.match(await preview('A', 1), [{ outcome: { status: 'Answered', state: 'Page A\n\nCandidate:\nResume' }, reused: true }]);
  t.match((await request('/api/runs/estimate?promptId=1&selection=all')).json(), { matchingJobs: 1, resumableRun: { id: 91 } });
  t.same(states, []);
});
