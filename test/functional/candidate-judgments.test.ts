import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { captureInputIdentities } from '../../src/judgment/inputs.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { jobEvidenceReader } from '../../src/store/description.ts';
import { inboxAgreement, seedJobPage, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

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
  const scoring = new Set<number>();
  const save = async (draft: PromptDraft) => {
    const res = await request({ method: 'PUT', url: `/api/prompts/${draft.id}`, payload: draft });
    if (res.statusCode === 200 && draft.enabled) {
      scoring.add(draft.id);
      await setPipeline(app, { scoring: [...scoring] });
    }
    return res;
  };
  const writePreferences = (markdown: string) => setCandidateDocument(app, 'preferences', markdown);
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
  const judge = (label: string) => post('/api/judgment/preview', { jobUrl: url(label), promptId: 1, group: 'starred' });
  const detail = async (label: string) => {
    await inboxAgreement(app);
    return (await request(`/api/jobs/${encodeJobId(url(label))}?view=inbox`)).json();
  };
  return { app, states, diagnostics, request, post, save, writePreferences, addJobs, preview, batch, judge, detail };
}

t.test('Preview expands Candidate Preferences in the same single pass as the Job', async t => {
  const { states, save, writePreferences, addJobs, preview } = setup(t);
  await writePreferences('USD 150k <Job> or more');
  await addJobs('a');
  t.equal((await save(withPreferences)).statusCode, 200);
  t.match(await preview('a', 1), [{ outcome: { status: 'Answered', state: 'Page a\n\nWants:\nUSD 150k <Job> or more' } }]);
  t.same(states, ['Page a\n\nWants:\nUSD 150k <Job> or more']);
});

t.test('with no Candidate Preferences in use, only the Prompts that need them are skipped', async t => {
  const { states, diagnostics, request, post, save, addJobs, preview, batch, judge } = setup(t);
  const reason = 'Missing Candidate Preferences content. Save Candidate Preferences on Candidate and put them in use.';
  await addJobs('preview', 'judge');
  await save(withPreferences);
  await save(jobOnly);
  t.match(await preview('preview'), [
    { promptId: 1, outcome: { status: 'Not judged', reason } },
    { promptId: 2, outcome: { status: 'Answered' } },
  ]);

  const judged = await judge('judge');
  t.equal(judged.statusCode, 200);
  t.match(judged.json(), { results: [{ promptId: 1, outcome: { status: 'Not judged', reason } }] });
  const blocked = await post(`/api/jobs/${encodeJobId(url('judge'))}/judge`, { mode: 'missing' });
  t.equal(blocked.statusCode, 409);
  t.match(blocked.json(), { error: /Pipeline is disabled/ });

  await addJobs('batch');
  t.match((await batch()).json(), { answered: 2, reused: 1, failed: 0, problems: [{ promptId: 1, reason }] });
  const start = await post('/api/runs/start', { all: true });
  t.equal(start.statusCode, 400);
  t.match(start.json(), { error: /Pipeline is disabled/ });
  t.same(states, ['Job:\nPage preview', 'Job:\nPage judge', 'Job:\nPage batch']);
  await post('/api/judgment/preview/answer', { jobUrl: url('preview'), promptId: 'all' });
  await post('/api/judgment/starred-batch/answer', { promptId: 'all' });
  t.same(diagnostics, [
    '[JEV] Preview: 1 answered, 0 reused, 0 failed, 1 blocked, 0 unchecked, 0 invalid',
    '[JEV] Preview: 0 answered, 0 reused, 0 failed, 1 blocked, 0 unchecked, 0 invalid',
    '[JEV] Starred batch: 2 answered, 1 reused, 0 failed, 1 blocked, 0 unchecked, 0 invalid',
  ]);
});

for (const [kind, token, label] of [['profile', '<Profile>', 'Profile'], ['preferences', '<CandidatePreferences>', 'Candidate Preferences']] as const) {
  t.test(`saving and switching the in-use ${label} affects only the Judgments of Prompts that use ${token}`, async t => {
    const { states, request, post, save, addJobs, batch, judge, detail } = setup(t);
    const other = kind === 'profile' ? 'preferences' : 'profile';
    const documents = async (which: string = kind) => (await request(`/api/candidate/documents?kind=${which}`)).json().documents;
    const edit = async (document: { id: number; title: string; markdown: string; savedDate: string }, changes: object) => {
      const response = await request({ method: 'PUT', url: `/api/candidate/documents/${document.id}`,
        payload: { title: document.title, markdown: document.markdown, lastSavedDate: document.savedDate, ...changes } });
      t.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    const create = async (which: string, title: string, markdown: string) =>
      (await post('/api/candidate/documents', { kind: which, title, markdown })).json();
    const judgmentStates = async () => (await detail('a')).judgments.map((judgment: { state: string }) => judgment.state);
    const original = await create(kind, 'Original', 'First');
    await create(other, 'Other', 'Unrelated');
    await addJobs('a');
    await save(prompt(1, `<Job>\n${token}`));
    await save(prompt(2, `<Job>\n${kind === 'profile' ? '<CandidatePreferences>' : '<Profile>'}`));
    await save({ ...jobOnly, id: 3 });
    t.match((await batch()).json(), { answered: 3, reused: 0 });
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);

    const retitled = await edit(original, { title: 'Renamed' });
    const same = await edit(retitled, {});
    t.equal(same.savedDate, retitled.savedDate);
    const spare = await create(kind, 'Spare', 'Not in use');
    await edit(spare, { markdown: 'Still not in use' });
    t.equal((await post(`/api/candidate/documents/${spare.id}/archive`, {})).statusCode, 200);
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);
    t.equal((await post(`/api/candidate/documents/${original.id}/archive`, {})).statusCode, 400);
    t.equal((await post(`/api/candidate/documents/${spare.id}/restore`, {})).statusCode, 200);
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);

    const changed = await edit(same, { markdown: 'Second' });
    t.same(await judgmentStates(), ['Stale', 'Answered', 'Answered']);
    const revertedBeforeReplace = await edit(changed, { markdown: 'First' });
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);
    const changedAgain = await edit(revertedBeforeReplace, { markdown: 'Second' });
    t.same(await judgmentStates(), ['Stale', 'Answered', 'Answered']);
    t.match((await judge('a')).json(), { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);

    await edit(changedAgain, { markdown: 'First' });
    t.same(await judgmentStates(), ['Stale', 'Answered', 'Answered']);
    t.match((await judge('a')).json(), { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);

    t.equal((await post(`/api/candidate/documents/${spare.id}/use`, {})).statusCode, 200);
    t.same(await judgmentStates(), ['Stale', 'Answered', 'Answered']);
    const [, inUse] = await documents();
    t.match(inUse, { id: spare.id, inUse: true });
    t.equal((await post(`/api/candidate/documents/${original.id}/archive`, {})).statusCode, 200);
    t.same(await judgmentStates(), ['Stale', 'Answered', 'Answered']);
    t.equal((await post(`/api/candidate/documents/${original.id}/restore`, {})).statusCode, 200);
    t.same(await judgmentStates(), ['Stale', 'Answered', 'Answered']);
    t.equal((await post(`/api/candidate/documents/${original.id}/use`, {})).statusCode, 200);
    t.same(await judgmentStates(), ['Answered', 'Answered', 'Answered']);
    t.match((await batch()).json(), { answered: 0, reused: 3 });
    t.same(states.map(state => state.split('\n').at(-1)).sort(), ['First', 'First', 'Page a', 'Second', 'Unrelated']);
  });
}

t.test('with no Profile in use, Prompts that use it are Not judged as missing', async t => {
  const { states, save, addJobs, preview } = setup(t);
  await addJobs('a');
  await save(prompt(1, '<Job>\n<Profile>'));
  await save(jobOnly);
  t.match(await preview('a'), [
    { promptId: 1, outcome: { status: 'Not judged', reason: 'Missing Profile content. Save a Profile on Candidate and put it in use.' } },
    { promptId: 2, outcome: { status: 'Answered' } },
  ]);
  t.same(states, ['Job:\nPage a']);
});

t.test('Preview all reads the Candidate documents once for the action, before the first JEV call', async t => {
  let writePreferences!: (markdown: string) => Promise<unknown>;
  const setupResult = setup(t, async state => {
    if (state === 'Job:\nPage a') await writePreferences('Second');
  });
  const { states, save, addJobs, preview } = setupResult;
  writePreferences = setupResult.writePreferences;
  await writePreferences('First');
  await addJobs('a');
  await save({ ...jobOnly, id: 1 });
  await save({ ...withPreferences, id: 2 });
  await preview('a');
  await preview('a', 2);
  t.same(states, ['Job:\nPage a', 'Page a\n\nWants:\nFirst', 'Page a\n\nWants:\nSecond']);
});

t.test('a pre-feature Judgment and unfinished Run still match a Prompt using only the Profile', async t => {
  const { app, states, request, save, writePreferences, addJobs, preview, detail } = setup(t);
  const legacy = { ...prompt(1, '<Job>\n\nCandidate:\n<Profile>'), title: 'Fit' };
  await addJobs('A');
  await save(legacy);
  await setCandidateDocument(app, 'profile', 'Resume');
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    const date = '2026-01-01T00:00:00.000Z';
    const legacyDigest = '7b532d55fda60d8765f7fe8736f62cd7375a581cd1b458edd89c7245f3a44f60';
    const { lastInsertRowid } = db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at) VALUES (?, 1, ?, ?, ?, ?)`)
      .run(url('A'), JSON.stringify(legacy), legacyDigest,
        JSON.stringify({ status: 'Answered', model: 'fake-jev', answers: { 10: { type: 'noul', noul: 0.8 } } }), date);
    const identities = captureInputIdentities(legacy, jobEvidenceReader(db)(url('A'))!, { profile: 'Resume', preferences: '' });
    db.prepare(`INSERT INTO judgment_facts (url, prompt_id, judgment_id, input_digest, unique_prompt_digest, description_digest,
      job_metadata_digest, evaluated_at, last_judged_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)`)
      .run(url('A'), lastInsertRowid, legacyDigest, identities.uniquePromptDigest, identities.descriptionDigest,
        identities.jobMetadataDigest, date, date);
    db.prepare(`INSERT INTO runs (id, kind, scope, status, stop_reason, prompt_id, prompt_digest, started_at, ended_at,
      jobs_count, prompts_count, answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens)
      VALUES (91, 'run', 'all', 'stopped', 'manual', 1, ?, ?, ?, 1, 1, 0, 0, 0, 0, 0, 0, 0)`)
      .run('f27cc2bee4bc1e7b57da7582a2b00523bf86d029e6ca73fff22053ed9f942b53', date, date);
  } finally { db.close(); }
  await writePreferences('An unrelated new document');
  t.match(await detail('A'), { judgments: [{ state: 'Answered' }] });
  t.match(await preview('A', 1), [{ outcome: { status: 'Answered', state: 'Page A\n\nCandidate:\nResume' }, reused: true }]);
  t.match((await request('/api/runs')).json().runs.find((run: { id: number }) => run.id === 91), { kind: 'run', label: 'Prompt Run' });
  t.equal((await request('/api/runs/estimate?all=true')).json().resumableRun, null);
  t.same(states, []);
});
