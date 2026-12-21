import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { refreshEvidenceDigests } from '../../src/store/description.ts';
import { seedJobPage, setCandidateDocument, setJobFlags, setPipeline } from './helpers.ts';

const retention = '029_retain_one_judgment.ts';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const url = (name: string) => `https://example.com/${name}`;
const exampleUrl = (JSON.parse(readFileSync(new URL('../../samples/judgment/jobs.json', import.meta.url), 'utf8')) as { url: string }[])[0]!.url;
const levels = (count: number) => Array.from({ length: count }, (_, i) => ({ id: i + 1, name: `Level ${i}`, description: '' }));

const checkPrompt: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const fitPrompt: PromptDraft = {
  id: 2, title: 'Fit', summary: '', context: 'Fit:\n<Job>\n<JobMetadata>\n<Profile>', archived: false, enabled: true,
  questions: [
    { id: 20, kind: 'noul', instructions: 'Good fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] },
    { id: 21, kind: 'score', instructions: 'Level?', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: levels(3) },
  ],
};
const finalPrompt: PromptDraft = {
  id: 3, title: 'Final', summary: '', context: 'Overall:\n<Outlet>', archived: false, enabled: false,
  questions: [{ id: 30, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: levels(4) }],
};
const payPrompt: PromptDraft = {
  id: 4, title: 'Pay', summary: '', context: 'Pay:\n<Job>', archived: false, enabled: true,
  questions: [{ id: 41, kind: 'score', instructions: 'Pay?', yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: levels(3) }],
};
const sparePrompt: PromptDraft = {
  id: 5, title: 'Spare', summary: '', context: 'Spare:\n<Job>', archived: false, enabled: true,
  questions: [
    { id: 50, kind: 'noul', instructions: 'Spare one?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] },
    { id: 51, kind: 'noul', instructions: 'Spare two?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] },
  ],
};

let jevCalls = 0;
async function jev(input: JevInput) {
  jevCalls++;
  if (!input.questions[10] && input.state.includes('nojudge')) throw new Error('down');
  const score = Number(/score=(\d)/.exec(input.state)?.[1] ?? 1);
  const answers: Record<string, unknown> = {};
  for (const [id, question] of Object.entries(input.questions)) {
    if (question.type === 'noul') answers[id] = { type: 'noul', noul: 0.9 };
    else if (question.type === 'score') {
      const pick = Math.min(score, question.criteria.length - 1);
      answers[id] = { type: 'score', score: pick, confidence: 1, legend: Object.fromEntries(question.criteria.map((name, i) => [i, name])),
        probabilities: Object.fromEntries(question.criteria.map((_, i) => [i, i === pick ? 1 : 0])) };
    }
  }
  return { model: 'jev-test', answers };
}
const fetchPage = async () => { throw new Error('Unexpected Job Page fetch in test'); };
const open = (dataDir: string) => createApp(dataDir, { jev, fetchPage });
const sqlite = (dataDir: string) => new DatabaseSync(join(dataDir, 'jobs.sqlite'));

type Row = { id: number; url: string; prompt_id: number; definition: string; input_digest: string; outcome: string; evaluated_at: string };

function legacy(db: DatabaseSync, jobUrl: string, promptId: number, {
  digest, at, answers = {}, definition = (text: string) => text,
}: { digest: string; at: string; answers?: Record<string, unknown>; definition?: (text: string) => string }) {
  const source = db.prepare('SELECT * FROM judgments WHERE url = ? AND prompt_id = ? ORDER BY id LIMIT 1').get(jobUrl, promptId) as Row;
  const outcome = JSON.parse(source.outcome) as { answers: Record<string, unknown> };
  outcome.answers = { ...outcome.answers, ...answers };
  const { lastInsertRowid } = db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, input_tokens, output_tokens)
    VALUES (?, ?, ?, ?, ?, ?, 7, 3)`).run(jobUrl, promptId, definition(source.definition), digest, JSON.stringify(outcome), at);
  return Number(lastInsertRowid);
}

const tables = ['jobs', 'job_pages', 'prompts', 'candidate_documents', 'runs', 'run_calls', 'run_jobs', 'run_sessions', 'run_events', 'pipeline_attempts', 'jev_failures'];
const tableCounts = (db: DatabaseSync) => Object.fromEntries(tables.map(name => [name, (db.prepare(`SELECT count(*) AS n FROM ${name}`).get() as { n: number }).n]));
const rowsOf = (db: DatabaseSync, jobUrl: string, promptId: number) =>
  (db.prepare('SELECT id FROM judgments WHERE url = ? AND prompt_id = ? ORDER BY id').all(jobUrl, promptId) as { id: number }[]).map(row => row.id);
const factsOf = (db: DatabaseSync, jobUrl: string, promptId: number) =>
  db.prepare('SELECT * FROM judgment_facts WHERE url = ? AND prompt_id = ?').get(jobUrl, promptId) as Record<string, unknown> | undefined;

async function seedLegacyDatabase(t: { teardown: (callback: () => unknown) => unknown }) {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  t.teardown(() => rmSync(dataDir, { recursive: true, force: true }));
  const app = open(dataDir);
  try {
    await setCandidateDocument(app, 'profile', 'Profile');
    for (const prompt of [checkPrompt, fitPrompt, finalPrompt, payPrompt, sparePrompt]) {
      await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
    }
    await setPipeline(app, { descriptionCheck: 1, scoring: [2, 4], finalScore: 3 });
    const jobs = [
      { url: url('exact'), title: 'exact', description: 'Exact role score=2' },
      { url: url('stale'), title: 'stale', description: 'Stale role score=1' },
      { url: url('scale'), title: 'scale', description: 'Scale role score=0' },
      { url: url('absent'), title: 'absent', description: 'Absent role nojudge' },
      { url: exampleUrl, title: 'example', description: 'Example role score=2' },
    ];
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } });
    await app.pipeline.idle();
    await setJobFlags(app, url('exact'), { starred: true });
    await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('exact'), promptId: 5 } });
    const run = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['incomplete'] } });
    if (run.statusCode !== 202) throw new Error(run.body);
    await app.runner.idle();

    const db = sqlite(dataDir);
    try {
      const ids = {
        exactFit: rowsOf(db, url('exact'), 2)[0]!,
        exactFinal: rowsOf(db, url('exact'), 3)[0]!,
        exactSpare: rowsOf(db, url('exact'), 5)[0]!,
        exampleFit: rowsOf(db, exampleUrl, 2)[0]!,
        staleFit: rowsOf(db, url('stale'), 2)[0]!,
        newerFit: legacy(db, url('exact'), 2, { digest: 'legacy-fit', at: '2099-01-02T00:00:00.000Z', answers: { 20: { type: 'noul', noul: 0.1 } } }),
        newerFinal: legacy(db, url('exact'), 3, { digest: 'legacy-final', at: '2099-01-03T00:00:00.000Z' }),
        olderSpare: legacy(db, url('exact'), 5, { digest: 'legacy-spare', at: '2000-01-01T00:00:00.000Z' }),
        pageCheck: legacy(db, url('exact'), 1, { digest: 'legacy-page-check', at: '2099-01-04T00:00:00.000Z' }),
        staleNewest: legacy(db, url('stale'), 2, { digest: 'legacy-stale', at: '2099-02-01T00:00:00.000Z', answers: { 20: { type: 'noul', noul: 0.3 } } }),
        scalePay: legacy(db, url('scale'), 4, {
          digest: 'legacy-scale', at: '2099-03-01T00:00:00.000Z',
          answers: { 41: { type: 'score', score: 4, confidence: 1, legend: { 0: 'L0', 1: 'L1', 2: 'L2', 3: 'L3', 4: 'L4' }, probabilities: { 4: 1 } } },
          definition: text => {
            const saved = JSON.parse(text) as PromptDraft;
            return JSON.stringify({ ...saved, questions: [{ ...saved.questions[0]!, criteria: levels(5) }] });
          },
        }),
        exampleOlder: legacy(db, exampleUrl, 2, { digest: 'example-preview', at: '2000-01-02T00:00:00.000Z' }),
      };
      db.prepare('DELETE FROM judgments WHERE url = ? AND prompt_id = 4 AND id <> ?').run(url('scale'), ids.scalePay);
      db.prepare(`UPDATE jobs SET data = json_set(data, '$.description', 'Stale role changed score=1') WHERE url = ?`).run(url('stale'));
      refreshEvidenceDigests(db, url('stale'));
      db.prepare(`INSERT INTO jev_failures VALUES (?, 2, 'failed-digest', '2026-01-01T00:00:00.000Z', 'http', 500, 'down')`).run(url('absent'));
      db.exec('DELETE FROM judgment_facts');
      db.prepare('DELETE FROM migrations WHERE name = ?').run(retention);
      return { dataDir, ids };
    } finally { db.close(); }
  } finally { await app.close(); }
}

async function views(app: ReturnType<typeof open>) {
  const get = async (path: string) => {
    const response = await inject(app.handler, path);
    if (response.statusCode !== 200) throw new Error(`${path}: ${response.body}`);
    return response.json();
  };
  return {
    byLastJudged: await get('/api/jobs?view=inbox&incomplete=true&sort=lastJudged'),
    byRating: await get('/api/jobs?view=inbox&incomplete=true&sort=rating'),
    counts: await get('/api/jobs/counts?incomplete=inbox,starred'),
    details: await Promise.all([url('exact'), url('stale'), url('scale'), url('absent'), exampleUrl]
      .map(jobUrl => get(`/api/jobs/${encodeJobId(jobUrl)}?incomplete=true`))),
  };
}

t.test('startup keeps the answer each Job shows, prunes superseded scoring outputs and keeps everything else', async t => {
  const { dataDir, ids } = await seedLegacyDatabase(t);
  let db = sqlite(dataDir);
  const countsBefore = tableCounts(db);
  db.close();
  t.match(countsBefore, { run_jobs: 1, run_events: Number, run_calls: Number, pipeline_attempts: 5 }, 'fixture: a Pipeline Run with membership, calls and events');
  t.ok(countsBefore.run_events > 0 && countsBefore.run_calls > 0);

  jevCalls = 0;
  const migrated = open(dataDir);
  t.teardown(() => migrated.close());
  t.equal(jevCalls, 0, 'the migration makes no JEV calls');
  const after = await views(migrated);
  t.match(after.byLastJudged.jobs.map((job: { title: string; lastJudged: string }) => [job.title, job.lastJudged]), [
    ['scale', '2099-03-01T00:00:00.000Z'], ['stale', '2099-02-01T00:00:00.000Z'], ['exact', '2099-01-03T00:00:00.000Z'], ['example', String], ['absent', null],
  ], 'last-judged order keeps the times of discarded answers');
  t.same(after.byRating.jobs.map((job: { title: string; finalScore: number | null; finalScoreStale: boolean }) => [job.title, job.finalScore, job.finalScoreStale]), [
    ['exact', 33, false], ['scale', 33, true], ['stale', 33, true], ['example', 33, false], ['absent', null, false],
  ], 'every Job keeps its Final Score and ranks by it');
  t.match(after.counts, { inbox: 5, starred: 1 }, 'no Job leaves the Inbox');
  t.same(after.details.map((detail: { judgments: { prompt: { id: number }; state: string }[] }) => detail.judgments.map(({ prompt, state }) => `${prompt.id} ${state}`)), [
    ['2 Answered', '4 Answered', '3 Answered'],
    ['2 Stale', '4 Stale', '3 Stale'],
    ['2 Answered', '4 Stale', '3 Stale'],
    ['2 Not judged', '4 Not judged', '3 Not judged'],
    ['2 Answered', '4 Answered', '3 Answered'],
  ], 'exact, Stale-only, changed-scale, absent and Example Jobs keep their states');
  t.match(after.details[0].judgments[0], { answer: { answers: { 20: { noul: 0.9 } } } }, 'the exact answer shows, not the newer different one');
  t.match(after.details[1].judgments[0], { answer: { answers: { 20: { noul: 0.3 } } }, evaluatedAt: '2099-02-01T00:00:00.000Z' }, 'the newest answer shows when none is exact');
  t.match(after.details[2].judgments[1], { staleRatings: { 41: 1 }, evaluatedAt: '2099-03-01T00:00:00.000Z' }, 'the Stale Rating keeps its original five-level scale');
  t.match((await inject(migrated.handler, '/api/runs')).json().runs, [{ kind: 'pipeline', status: 'completed', jobs: 1 }, { kind: 'preview' }],
    'Run history stays readable');

  db = sqlite(dataDir);
  t.teardown(() => db.close());
  t.same(tableCounts(db), countsBefore, 'Jobs, Candidate documents, Job Pages, Run records, attempts and failures survive');
  t.same(rowsOf(db, url('exact'), 2), [ids.exactFit], 'the older exact answer wins over a newer different one');
  t.same(rowsOf(db, url('exact'), 3), [ids.exactFinal], 'the Final Score matching the retained ordinary answers wins');
  t.same(rowsOf(db, url('exact'), 5), [ids.exactSpare], 'a Prompt not bound today keeps its answer');
  t.same(rowsOf(db, url('stale'), 2), [ids.staleNewest], 'without an exact match the newest answer stays');
  t.same(rowsOf(db, url('scale'), 4), [ids.scalePay]);
  t.equal(rowsOf(db, url('exact'), 1).length, 2, 'Description Checks for both sources survive');
  t.equal(rowsOf(db, url('stale'), 1).length, 1);
  t.same(rowsOf(db, exampleUrl, 2), [ids.exampleFit, ids.exampleOlder], 'an Example Job keeps its own answers');
  t.same(rowsOf(db, url('absent'), 2), []);

  t.match(factsOf(db, url('exact'), 2), {
    judgment_id: ids.exactFit, description_digest: sha('Exact role score=2'), unique_prompt_digest: String,
    job_metadata_digest: String, answer_digest: String, non_scoring_use: 0, last_judged_at: '2099-01-02T00:00:00.000Z',
  }, 'a verified answer gets current identities and keeps the discarded evaluation time');
  t.match(factsOf(db, url('exact'), 3), { judgment_id: ids.exactFinal, outlet_digest: String, outlet_recipe: String, last_judged_at: '2099-01-03T00:00:00.000Z' });
  t.match(factsOf(db, url('stale'), 2), {
    judgment_id: ids.staleNewest, unique_prompt_digest: null, description_digest: null, job_metadata_digest: null, answer_digest: String,
  }, 'an unverifiable answer stays displayable but is never certified current');
  t.match(factsOf(db, url('stale'), 3), { outlet_digest: null, outlet_recipe: null });
  t.match(factsOf(db, url('scale'), 4), { judgment_id: ids.scalePay, normalized_ratings: JSON.stringify({ 41: 1 }) }, 'the original Rating scale is kept');
  t.match(factsOf(db, exampleUrl, 2), { judgment_id: ids.exampleFit, non_scoring_use: 1 });
  t.notOk(factsOf(db, url('exact'), 1), 'Description Check answers get no scoring facts');
});

t.test('a failed upgrade rolls back, a retry finishes it, and the next startup changes nothing', async t => {
  const { dataDir, ids } = await seedLegacyDatabase(t);
  let db = sqlite(dataDir);
  const judgmentsBefore = (db.prepare('SELECT count(*) AS n FROM judgments').get() as { n: number }).n;
  const good = (db.prepare('SELECT definition FROM judgments WHERE id = ?').get(ids.staleNewest) as { definition: string }).definition;
  db.prepare(`UPDATE judgments SET definition = '{' WHERE id = ?`).run(ids.staleNewest);
  db.close();

  t.throws(() => open(dataDir));
  db = sqlite(dataDir);
  t.equal((db.prepare('SELECT count(*) AS n FROM judgments').get() as { n: number }).n, judgmentsBefore, 'nothing was pruned');
  t.equal((db.prepare('SELECT count(*) AS n FROM judgment_facts').get() as { n: number }).n, 0, 'no facts were written');
  t.notOk(db.prepare('SELECT name FROM migrations WHERE name = ?').get(retention));
  db.prepare('UPDATE judgments SET definition = ? WHERE id = ?').run(good, ids.staleNewest);
  db.close();

  await open(dataDir).close();
  db = sqlite(dataDir);
  const snapshot = () => ({
    judgments: db.prepare('SELECT * FROM judgments ORDER BY id').all(),
    facts: db.prepare('SELECT * FROM judgment_facts ORDER BY url, prompt_id').all(),
  });
  const migrated = snapshot();
  t.ok(migrated.judgments.length < judgmentsBefore, 'the retry pruned superseded answers');
  db.close();
  await open(dataDir).close();
  db = sqlite(dataDir);
  t.teardown(() => db.close());
  t.same(snapshot(), migrated, 'a second startup is a no-op');
});

t.test('a scoring answer for a Prompt now bound as the Description Check is kept by its own saved definition', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  t.teardown(() => rmSync(dataDir, { recursive: true, force: true }));
  const jobUrl = url('rebound');
  const list = async (app: ReturnType<typeof open>) => (await inject(app.handler, '/api/jobs?view=inbox')).json();
  let app = open(dataDir);
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/4', payload: payPrompt });
  await setPipeline(app, { scoring: [4] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'rebound' }] } });
  seedJobPage({ dataDir }, jobUrl, 'Rebound role score=2');
  await setJobFlags(app, jobUrl, { starred: true });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 4 } });
  const before = await list(app);
  t.match(before, { total: 1, jobs: [{ finalScore: 100, lastJudged: String, judgments: [{ promptId: 4, state: 'Answered' }] }] }, 'fixture: an Answered Rating');

  const asCheck: PromptDraft = { ...payPrompt, context: '<Job>', questions: [{ ...checkPrompt.questions[0]!, id: 40 }] };
  await setPipeline(app, { scoring: [2] });
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/prompts/4', payload: asCheck })).statusCode, 200);
  await setPipeline(app, { descriptionCheck: 4, scoring: [2] });
  let db = sqlite(dataDir);
  const checkDefinition = (db.prepare('SELECT definition FROM prompts WHERE id = 4').get() as { definition: string }).definition;
  const scoringRow = rowsOf(db, jobUrl, 4)[0]!;
  const check = db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at) VALUES (?, 4, ?, ?, ?, ?)`);
  const checkAnswer = JSON.stringify({ status: 'Answered', model: 'jev-test', answers: { 40: { type: 'noul', noul: 0.9 } } });
  check.run(jobUrl, checkDefinition, 'intake-check', checkAnswer, '2000-01-01T00:00:00.000Z');
  check.run(jobUrl, checkDefinition, 'page-check', checkAnswer, '2000-01-02T00:00:00.000Z');
  db.exec('DELETE FROM judgment_facts');
  db.prepare('DELETE FROM migrations WHERE name = ?').run(retention);
  db.close();
  await app.close();

  jevCalls = 0;
  app = open(dataDir);
  t.teardown(() => app.close());
  db = sqlite(dataDir);
  t.equal(rowsOf(db, jobUrl, 4).length, 3, 'the scoring answer and both check rows survive');
  t.match(factsOf(db, jobUrl, 4), { judgment_id: scoringRow, unique_prompt_digest: null, normalized_ratings: JSON.stringify({ 41: 1 }) },
    'the genuine scoring answer is retained but not certified current');
  db.close();

  await setPipeline(app, { scoring: [4] });
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/prompts/4', payload: payPrompt })).statusCode, 200);
  t.match(await list(app), { total: 1, jobs: [{ finalScore: 100, lastJudged: before.jobs[0].lastJudged, judgments: [{ promptId: 4, state: 'Stale' }] }] },
    'restoring the Rating shows the retained answer');
  t.match((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 4 } })).json().results,
    [{ reused: true, outcome: { status: 'Answered' } }]);
  t.match(await list(app), { jobs: [{ judgments: [{ promptId: 4, state: 'Answered' }] }] }, 'an exact hit certifies it without a call');
  t.equal(jevCalls, 0);
});
