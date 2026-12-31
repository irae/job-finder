import { createHash } from 'node:crypto';
import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { JevError, type JevInput } from '../../src/judgment/jev.ts';
import { uniquePromptDigest } from '../../src/judgment/inputs.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { inboxAgreement, seedJobPage, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const url = (name: string) => `https://example.com/${name}`;

const checkPrompt: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Usable?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const fitPrompt: PromptDraft = {
  id: 2, title: 'Fit', summary: '', context: 'Fit:\n<Job>\n<JobMetadata>\n<Profile>', archived: false, enabled: true,
  questions: [
    { id: 20, kind: 'noul', instructions: 'Good fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] },
    { id: 21, kind: 'score', instructions: 'Level?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
      criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'Mid', description: '' }, { id: 3, name: 'High', description: '' }] },
  ],
};
const finalPrompt: PromptDraft = {
  id: 3, title: 'Final', summary: '', context: 'Overall:\n<Outlet>', archived: false, enabled: false,
  questions: [{ id: 30, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'Mid', description: '' }, { id: 3, name: 'High', description: '' }, { id: 4, name: 'Top', description: '' }] }],
};

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function answersFor(input: JevInput, { noul = 0.8, score = 2 }: { noul?: number; score?: number } = {}) {
  const answers: Record<string, unknown> = {};
  for (const [id, question] of Object.entries(input.questions)) {
    if (question.type === 'noul') answers[id] = { type: 'noul', noul };
    else if (question.type === 'score') {
      const legend = Object.fromEntries(question.criteria.map((name, index) => [index, name]));
      const pick = Math.min(score, question.criteria.length - 1);
      const probabilities = Object.fromEntries(question.criteria.map((_, index) => [index, index === pick ? 1 : 0]));
      answers[id] = { type: 'score', score: pick, legend, probabilities, confidence: 1 };
    }
  }
  return { model: 'jev-test', answers, usage: { input_tokens: 100, output_tokens: 10 } };
}

function readFacts(dataDir: string, jobUrl: string, promptId: number) {
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try {
    return db.prepare('SELECT * FROM judgment_facts WHERE url = ? AND prompt_id = ?').get(jobUrl, promptId) as Record<string, unknown> | undefined;
  } finally { db.close(); }
}

function countJudgments(dataDir: string, jobUrl: string, promptId: number) {
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM judgments WHERE url = ? AND prompt_id = ?').get(jobUrl, promptId) as { n: number }).n;
  } finally { db.close(); }
}

t.test('exact hit and Threshold or Deal breaker edits make no JEV call and do not rewrite Judgment or facts', async t => {
  let calls = 0;
  const app = testApp(t, { jev: async input => { calls++; return answersFor(input, { noul: 0.65, score: 1 }); } });
  const jobUrl = url('exact');
  await setCandidateDocument(app, 'profile', 'Profile A');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Engineer' }] } });
  seedJobPage(app, jobUrl, 'Great role');
  await setJobFlags(app, jobUrl, { starred: true });

  const first = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } });
  t.equal(first.statusCode, 200);
  t.equal(calls, 1);
  const before = readFacts(app.dataDir, jobUrl, 2);
  t.match(before, {
    url: jobUrl,
    prompt_id: 2,
    unique_prompt_digest: uniquePromptDigest(fitPrompt, { profile: 'Profile A', preferences: '' }),
    description_digest: sha('Great role'),
    job_metadata_digest: sha('Job title: Engineer'),
    outlet_digest: null,
    noul_probabilities: JSON.stringify({ 20: 0.65 }),
    normalized_ratings: JSON.stringify({ 21: 0.5 }),
  });

  const repeat = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } });
  t.match(repeat.json().results, [{ reused: true }]);
  t.equal(calls, 1);
  t.same(readFacts(app.dataDir, jobUrl, 2), before);

  const editedRules: PromptDraft = {
    ...fitPrompt,
    questions: [
      { ...fitPrompt.questions[0]!, threshold: 0.8, dealBreaker: true },
      fitPrompt.questions[1]!,
    ],
  };
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: editedRules });
  const afterRuleEdit = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } });
  t.match(afterRuleEdit.json().results, [{ reused: true }]);
  t.equal(calls, 1);
  t.same(readFacts(app.dataDir, jobUrl, 2), before);
  t.equal(countJudgments(app.dataDir, jobUrl, 2), 1);
});

t.test('captured identities and normalized ratings come from the evaluation snapshot, not live config when the answer arrives', async t => {
  const started = gate();
  const release = gate();
  const app = testApp(t, { jev: async input => {
    started.resolve();
    await release.promise;
    return answersFor(input, { noul: 0.72, score: 1 });
  } });
  const jobUrl = url('snapshot-capture');
  await setCandidateDocument(app, 'profile', 'Profile v1');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Title v1' }] } });
  seedJobPage(app, jobUrl, 'Description v1');
  await setJobFlags(app, jobUrl, { starred: true });

  const inFlight = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } });
  await started.promise;

  const promptV2: PromptDraft = {
    ...fitPrompt,
    context: 'Edited:\n<Job>\n<JobMetadata>\n<Profile>',
    questions: [
      fitPrompt.questions[0]!,
      { ...fitPrompt.questions[1]!, criteria: [
        { id: 1, name: 'One', description: '' }, { id: 2, name: 'Two', description: '' },
        { id: 3, name: 'Three', description: '' }, { id: 4, name: 'Four', description: '' },
        { id: 5, name: 'Five', description: '' },
      ] },
    ],
  };
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: promptV2 });
  await setCandidateDocument(app, 'profile', 'Profile v2');
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Title v2' }] } });

  release.resolve();
  const res = await inFlight;
  t.equal(res.statusCode, 200);

  const facts = readFacts(app.dataDir, jobUrl, 2);
  t.match(facts, {
    unique_prompt_digest: uniquePromptDigest(fitPrompt, { profile: 'Profile v1', preferences: '' }),
    description_digest: sha('Description v1'),
    job_metadata_digest: sha('Job title: Title v1'),
    noul_probabilities: JSON.stringify({ 20: 0.72 }),
    normalized_ratings: JSON.stringify({ 21: 0.5 }),
  }, 'captures snapshot v1 identities and 3-level normalized rating (1/2 = 0.5), not live v2 (1/4 = 0.25)');
});

t.test('failure, rate limit, cancellation and config edits replace nothing and keep the prior Stale answer intact', async t => {
  t.capture(console, 'error');
  let mode: 'ok' | 'fail' | '429' | 'slow' = 'ok';
  const slowStarted = gate();
  const slowRelease = gate();
  let clock = Date.parse('2026-12-21T12:00:00Z');
  const app = testApp(t, {
    runTiming: { now: () => clock },
    jev: async input => {
      if (mode === 'fail') throw new JevError('Server error', { httpStatus: 500, errorKind: 'http' });
      if (mode === '429') throw new JevError('Rate limited', { httpStatus: 429, errorKind: 'http', retryAfterMs: 10_000 });
      if (mode === 'slow') { slowStarted.resolve(); await slowRelease.promise; }
      return answersFor(input, { noul: 0.81, score: 2 });
    },
  });
  const jobUrl = url('keep-prior');
  const detailUrl = `/api/jobs/${encodeJobId(jobUrl)}`;
  await setCandidateDocument(app, 'profile', 'Profile A');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Role', description: 'Role text' }] } });
  await app.pipeline.idle();
  await setJobFlags(app, jobUrl, { starred: true });

  const originalFacts = readFacts(app.dataDir, jobUrl, 2);
  t.ok(originalFacts);

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'V2:\n<Job>\n<JobMetadata>\n<Profile>' } });
  t.same(readFacts(app.dataDir, jobUrl, 2), originalFacts, 'config edit writes nothing');

  mode = 'fail';
  const failed = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } });
  t.match(failed.json().results, [{ outcome: { status: 'Failed' } }]);
  t.same(readFacts(app.dataDir, jobUrl, 2), originalFacts, 'HTTP 500 failure preserves prior Stale answer');
  t.match((await inject(app.handler, detailUrl)).json().judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), {
    state: 'Stale', answer: { answers: { 20: { noul: 0.81 } } }, lastFailure: { errorKind: 'http', httpStatus: 500 },
  });

  mode = '429';
  const limited = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } });
  t.match(limited.json().results, [{ outcome: { status: 'Rate limited' } }]);
  t.same(readFacts(app.dataDir, jobUrl, 2), originalFacts, 'HTTP 429 preserves prior Stale answer');

  clock += 60_000;
  mode = 'slow';
  const startedRun = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'] } });
  t.equal(startedRun.statusCode, 202, startedRun.body);
  await slowStarted.promise;
  const run = startedRun.json().run;
  await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId: run.id, sessionsCount: run.sessionsCount } });
  slowRelease.resolve();
  await app.runner.idle();
  t.same(readFacts(app.dataDir, jobUrl, 2), originalFacts, 'cancelled Run call preserves prior Stale answer');

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  t.match((await inject(app.handler, detailUrl)).json().judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), { state: 'Answered' });
  t.equal(countJudgments(app.dataDir, jobUrl, 2), 1);
});

t.test('out-of-order completions never let a late older result displace a newer winning answer', async t => {
  const v1Started = gate();
  const v1Release = gate();
  const thirdV1Started = gate();
  const thirdV1Release = gate();
  const revertStarted = gate();
  const revertRelease = gate();
  const metaStarted = gate();
  const metaRelease = gate();
  const outletStarted = gate();
  const outletRelease = gate();

  const app = testApp(t, {
    jev: async input => {
      if (input.state.startsWith('V1-slow:')) {
        v1Started.resolve();
        await v1Release.promise;
        return answersFor(input, { noul: 0.11, score: 0 });
      }
      if (input.state.startsWith('V2-fast:')) return answersFor(input, { noul: 0.92, score: 2 });
      if (input.state.startsWith('Race3-v1:')) {
        thirdV1Started.resolve();
        await thirdV1Release.promise;
        return answersFor(input, { noul: 0.15, score: 0 });
      }
      if (input.state.startsWith('Race3-v2:')) return answersFor(input, { noul: 0.85, score: 2 });
      if (input.state.startsWith('Revert-v1:')) {
        revertStarted.resolve();
        await revertRelease.promise;
        return answersFor(input, { noul: 0.19, score: 0 });
      }
      if (input.state.includes('Job title: Meta old')) {
        metaStarted.resolve();
        await metaRelease.promise;
        return answersFor(input, { noul: 0.21, score: 0 });
      }
      if (input.state.includes('Job title: Meta new')) return answersFor(input, { noul: 0.88, score: 2 });
      if (input.state.startsWith('Overall:') && input.state.includes('Threshold: 0.50')) {
        outletStarted.resolve();
        await outletRelease.promise;
        return answersFor(input, { score: 0 });
      }
      if (input.state.startsWith('Overall:') && input.state.includes('Threshold: 0.95')) {
        return answersFor(input, { score: 3 });
      }
      return answersFor(input, { noul: 0.77, score: 2 });
    },
  });

  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'V1-slow:\n<Job>\n<JobMetadata>\n<Profile>' } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { scoring: [2], finalScore: 3 });

  const addStarred = async (name: string, title = 'Role') => {
    const jobUrl = url(name);
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title }] } });
    seedJobPage(app, jobUrl, `Body ${name}`);
    await setJobFlags(app, jobUrl, { starred: true });
    return jobUrl;
  };
  const detail = async (jobUrl: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json();

  const promptRace = await addStarred('prompt-race');
  const slowV1 = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: promptRace, promptId: 2 } });
  await v1Started.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'V2-fast:\n<Job>\n<JobMetadata>\n<Profile>' } });
  const fastV2 = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: promptRace, promptId: 2 } });
  t.equal(fastV2.statusCode, 200);
  v1Release.resolve();
  await slowV1;
  t.match((await detail(promptRace)).judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), {
    state: 'Answered', answer: { answers: { 20: { noul: 0.92 } } },
  }, 'late v1 result never displaces winning v2 answer');
  t.equal(countJudgments(app.dataDir, promptRace, 2), 1);

  const race3 = await addStarred('race-three-versions');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'Race3-v1:\n<Job>\n<JobMetadata>\n<Profile>' } });
  const slowR1 = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: race3, promptId: 2 } });
  await thirdV1Started.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'Race3-v2:\n<Job>\n<JobMetadata>\n<Profile>' } });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: race3, promptId: 2 } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'Race3-v3:\n<Job>\n<JobMetadata>\n<Profile>' } });
  thirdV1Release.resolve();
  await slowR1;
  t.match((await detail(race3)).judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), {
    state: 'Stale', answer: { answers: { 20: { noul: 0.85 } } },
  }, 'even after a third edit to v3, late v1 never displaces newer v2');
  t.equal(countJudgments(app.dataDir, race3, 2), 1);

  const revertJob = await addStarred('revert-in-flight');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: revertJob, promptId: 2 } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'Revert-v1:\n<Job>\n<JobMetadata>\n<Profile>' } });
  const slowRevert = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: revertJob, promptId: 2 } });
  await revertStarted.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  revertRelease.resolve();
  await slowRevert;
  t.match((await detail(revertJob)).judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), {
    state: 'Answered', answer: { answers: { 20: { noul: 0.77 } } },
  }, 'reverting to v0 while v1 is in flight keeps v0 Answered instead of overwriting with late v1');

  const metaRace = await addStarred('meta-race', 'Meta old');
  const slowMeta = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: metaRace, promptId: 2 } });
  await metaStarted.promise;
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: metaRace, title: 'Meta new' }] } });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: metaRace, promptId: 2 } });
  metaRelease.resolve();
  await slowMeta;
  t.match((await detail(metaRace)).judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), {
    state: 'Answered', answer: { answers: { 20: { noul: 0.88 } } },
  }, 'late old-metadata result never displaces winning new-metadata answer');

  const outletRace = await addStarred('outlet-race');
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: outletRace, promptId: 2 } });
  const slowOutlet = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: outletRace, promptId: 3 } });
  await outletStarted.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: {
    ...fitPrompt,
    questions: [{ ...fitPrompt.questions[0]!, threshold: 0.95 }, fitPrompt.questions[1]!],
  } });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: outletRace, promptId: 3 } });
  outletRelease.resolve();
  await slowOutlet;
  t.match((await detail(outletRace)).judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 3), {
    state: 'Answered', answer: { answers: { 30: { score: 3 } } },
  }, 'late Final Score result for older Outlet never displaces winning Final Score answer');
  t.equal(countJudgments(app.dataDir, outletRace, 3), 1);
});

t.test('superseded Intake Pipeline scoring call never displaces newer revision answer', async t => {
  const scoringAStarted = gate();
  const scoringARelease = gate();
  const jobUrl = url('intake-race');
  const first = 'Description A: backend systems and event processing. '.repeat(10).trim();
  const second = 'Description B: graphic design with branding, illustration and typography. '.repeat(10).trim();
  let posting = first;
  const app = testApp(t, {
    fetchPage: async () => ({ kind: 'page', via: 'http', status: 200, finalUrl: jobUrl, contentType: 'text/html',
      body: Buffer.from(`<html><body><main>${posting}</main></body></html>`) }),
    jev: async input => {
      if (input.questions[10]) return answersFor(input, { noul: 0.9 });
      if (input.questions[20] && input.state.includes('Description A')) {
        scoringAStarted.resolve();
        await scoringARelease.promise;
        return answersFor(input, { noul: 0.12, score: 0 });
      }
      if (input.questions[20] && input.state.includes('Description B')) return answersFor(input, { noul: 0.91, score: 2 });
      return answersFor(input, { score: 3 });
    },
  });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });

  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Description A' }] } });
  await scoringAStarted.promise;
  posting = second;
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Description B' }] } });
  scoringARelease.resolve();
  await app.pipeline.idle();

  const detail = (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json();
  t.equal(detail.job.description, second);
  t.match(detail.judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2), {
    state: 'Answered', answer: { answers: { 20: { noul: 0.91 } } },
  });
  t.equal(countJudgments(app.dataDir, jobUrl, 2), 1);
  t.match(readFacts(app.dataDir, jobUrl, 2), { description_digest: sha(second) });
});

t.test('Description Checks keep both sources distinct and Example Jobs keep history without judgment_facts', async t => {
  const exampleUrl = url('example-keep');
  let exampleCalls = 0;
  const pageText = 'Weak page. Write reliable software and work with teammates to improve it. '.repeat(5).trim();
  const app = testApp(t, {
    exampleJobs: () => [{ url: exampleUrl, title: 'Example', company: 'Co', page: 'Example body' }],
    fetchPage: async () => ({
      kind: 'page' as const, via: 'http', status: 200, finalUrl: url('two-sources'), contentType: 'text/html',
      body: Buffer.from(`<html><body><main>${pageText}</main></body></html>`),
    }),
    jev: async input => {
      if (input.questions[10]) return answersFor(input, { noul: input.state.includes('Weak') ? 0.1 : 0.9 });
      if (input.state.includes('Example body')) exampleCalls++;
      return answersFor(input, { noul: 0.8, score: 2 });
    },
  });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });

  const jobUrl = url('two-sources');
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Intake text' }] } });
  await app.pipeline.idle();

  t.equal(countJudgments(app.dataDir, jobUrl, 1), 2, 'both Intake and Job Page Description Checks stay stored');
  t.equal(readFacts(app.dataDir, jobUrl, 1), undefined, 'Description Check does not write judgment_facts');
  const detail = (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json();
  t.match(detail.debug, {
    description: 'intake',
    intake: { result: 'passed', judgment: { state: 'Answered', answer: { answers: { 10: { noul: 0.9 } } } } },
    page: { result: 'failed', judgment: { state: 'Answered', answer: { answers: { 10: { noul: 0.1 } } } } },
  });

  const p1 = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: exampleUrl, promptId: 2, group: 'examples' } });
  t.equal(p1.statusCode, 200);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'B:\n<Job>\n<JobMetadata>\n<Profile>' } });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: exampleUrl, promptId: 2, group: 'examples' } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  const restored = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: exampleUrl, promptId: 2, group: 'examples' } });
  t.match(restored.json().results, [{ reused: true }], 'Example Job still reuses A after B');
  t.equal(exampleCalls, 2);
  t.equal(countJudgments(app.dataDir, exampleUrl, 2), 2);
  t.equal(readFacts(app.dataDir, exampleUrl, 2), undefined, 'Example Job does not write judgment_facts');
});

t.test('repeated replacements keep strictly one scoring Judgment per Job and Prompt while Run history stays readable', async t => {
  let version = 0;
  const app = testApp(t, { jev: async input => answersFor(input, { noul: 0.5 + version * 0.05, score: Math.min(3, version % 4) }) });
  const jobUrl = url('bounded');
  const detailUrl = `/api/jobs/${encodeJobId(jobUrl)}`;
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });

  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Initial role' }] } });
  await app.pipeline.idle();
  await setJobFlags(app, jobUrl, { starred: true });

  for (version = 1; version <= 4; version++) {
    strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: `V${version}:\n<Job>\n<JobMetadata>\n<Profile>` } })).statusCode, 200);
    strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: { ...finalPrompt, context: `F${version}:\n<Outlet>` } })).statusCode, 200);
    if (version === 1) {
      strictEqual((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } })).statusCode, 200);
      strictEqual((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 3 } })).statusCode, 200);
    } else if (version === 2) {
      strictEqual((await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } })).statusCode, 200);
    } else if (version === 3) {
      strictEqual((await inject(app.handler, { method: 'POST', url: `${detailUrl}/judge`, payload: { mode: 'stale' } })).statusCode, 200);
    } else {
      strictEqual((await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'] } })).statusCode, 202);
      await app.runner.idle();
    }
  }

  t.equal(countJudgments(app.dataDir, jobUrl, 2), 1, 'ordinary Prompt keeps one retained Judgment');
  t.equal(countJudgments(app.dataDir, jobUrl, 3), 1, 'Final Score Prompt keeps one retained Judgment');
  t.ok(readFacts(app.dataDir, jobUrl, 2));
  t.ok(readFacts(app.dataDir, jobUrl, 3));

  const runs = (await inject(app.handler, '/api/runs')).json();
  t.equal(runs.totals.judgmentRows, 3, 'one Description Check + one ordinary + one Final Score');
  t.equal(runs.totals.calls, 6, 'all Preview, JEV batch and Pipeline Run calls remain readable');
  t.ok(runs.runs.some((run: { kind: string; status: string }) => run.kind === 'pipeline' && run.status === 'completed'));
});

t.test('a late result for inputs that are no longer current never replaces a retained Stale answer', async t => {
  const batchStarted = gate();
  const batchRelease = gate();
  const previewStarted = gate();
  const previewRelease = gate();
  let holdBatch = true;
  const app = testApp(t, {
    jev: async input => {
      if (input.state.startsWith('A:')) {
        if (holdBatch) { holdBatch = false; batchStarted.resolve(); await batchRelease.promise; }
        return answersFor(input, { noul: 0.1, score: 0 });
      }
      if (input.state.startsWith('Held B:')) { previewStarted.resolve(); await previewRelease.promise; }
      return answersFor(input, { noul: 0.9, score: 2 });
    },
  });
  const withContext = (label: string) => ({ ...fitPrompt, context: `${label}:\n<Job>\n<JobMetadata>\n<Profile>` });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('A') });
  await setPipeline(app, { scoring: [2] });
  const addStarred = async (name: string) => {
    const jobUrl = url(name);
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Role' }] } });
    seedJobPage(app, jobUrl, `Body ${name}`);
    await setJobFlags(app, jobUrl, { starred: true });
    return jobUrl;
  };
  const fit = async (jobUrl: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json()
    .judgments.find((j: { prompt: { id: number } }) => j.prompt.id === 2);
  const first = await addStarred('batch-first');
  const second = await addStarred('batch-second');

  const batch = inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 2, urls: [first, second] } });
  await batchStarted.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('B') });
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: second, promptId: 2 } })).statusCode, 200);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('C') });
  batchRelease.resolve();
  t.equal((await batch).statusCode, 200);
  t.match(await fit(second), { state: 'Stale', answer: { answers: { 20: { noul: 0.9 } } } },
    'the batch answer for older Prompt A never replaces the retained B answer');
  t.equal(countJudgments(app.dataDir, second, 2), 1);

  const single = await addStarred('single-preview');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('A') });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: single, promptId: 2 } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('Held B') });
  const held = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: single, promptId: 2 } });
  await previewStarted.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('C') });
  previewRelease.resolve();
  t.equal((await held).statusCode, 200);
  t.match(await fit(single), { state: 'Stale', answer: { answers: { 20: { noul: 0.1 } } } },
    'an in-flight Preview of B never replaces the retained A answer after an edit to C');
});

t.test('a Pipeline Run whose scoring answer arrives after its Prompt was restored still finishes cleanly', async t => {
  const bStarted = gate();
  const bRelease = gate();
  const app = testApp(t, {
    jev: async input => {
      if (input.questions[10]) return answersFor(input, { noul: 0.9 });
      if (input.questions[30]) return answersFor(input, { score: 3 });
      if (input.state.startsWith('B:')) {
        bStarted.resolve();
        await bRelease.promise;
        return answersFor(input, { noul: 0.3, score: 0 });
      }
      return answersFor(input, { noul: 0.8, score: 2 });
    },
  });
  const jobUrl = url('restored-mid-run');
  const detailUrl = `/api/jobs/${encodeJobId(jobUrl)}`;
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Role', description: 'Role text' }] } });
  await app.pipeline.idle();
  t.match((await inject(app.handler, detailUrl)).json(), { job: { incomplete: false, finalScore: 100 } });

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, context: 'B:\n<Job>\n<JobMetadata>\n<Profile>' } });
  const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'] } });
  t.equal(started.statusCode, 202, started.body);
  await bStarted.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  bRelease.resolve();
  await app.runner.idle();
  await app.pipeline.idle();

  const run = (await inject(app.handler, '/api/runs')).json().runs[0];
  t.equal(run.jobsError, 0, 'the superseded scoring answer does not turn the attempt into a Job error');
  t.match((await inject(app.handler, detailUrl)).json(), {
    hidden: false, job: { incomplete: false, finalScore: 100 },
    judgments: [{ prompt: { id: 2 }, state: 'Answered', answer: { answers: { 20: { noul: 0.8 } } } }, { prompt: { id: 3 }, state: 'Answered' }],
  });
});

t.test('a Description Check answer rebound as scoring is adopted without a call and survives the scoring replacement', async t => {
  let checkCalls = 0;
  const jobUrl = url('check-rebound');
  const app = testApp(t, {
    jev: async input => {
      if (input.questions[10]) return answersFor(input, { noul: ++checkCalls === 1 ? 0.9 : 0.1 });
      return answersFor(input, { noul: 0.8, score: 3 });
    },
  });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'A clear role' }] } });
  await app.pipeline.idle();
  await setJobFlags(app, jobUrl, { starred: true });
  t.equal(checkCalls, 1);
  const preview = async (path = '/api/judgment/preview') =>
    (await inject(app.handler, { method: 'POST', url: path, payload: { jobUrl, promptId: 1 } })).json().results[0];

  await setPipeline(app, { scoring: [1], finalScore: 3 });
  t.match(await preview('/api/judgment/preview/answer'), { outcome: { status: 'Answered', answers: { 10: { noul: 0.9 } } } });
  t.match(await preview(), { reused: true, outcome: { status: 'Answered', answers: { 10: { noul: 0.9 } } } },
    'active Preview reuses the Description Check answer for identical inputs');
  t.equal(checkCalls, 1);
  t.match(readFacts(app.dataDir, jobUrl, 1), { input_digest: String }, 'the adopted scoring answer has facts');

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: { ...checkPrompt, context: 'Edited:\n<Job>' } });
  t.match(await preview(), { reused: false, outcome: { status: 'Answered' } });
  t.equal(checkCalls, 2);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json().debug, {
    intake: { result: 'passed', judgment: { state: 'Answered', answer: { answers: { 10: { noul: 0.9 } } } } },
  }, 'the Description Check answer survives the scoring replacement');

  const retried = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'starred', jobUrl } });
  t.equal(retried.statusCode, 200, retried.body);
  t.equal(checkCalls, 2, 'the Pipeline retry reuses the original Description Check answer');
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json(), {
    job: { state: null }, debug: { intake: { result: 'passed', judgment: { answer: { answers: { 10: { noul: 0.9 } } } } } },
  });
});

t.test('an Example Job that reuses a real scoring answer keeps it after the scoring replacement', async t => {
  const sharedUrl = url('shared-example');
  const calls: string[] = [];
  const app = testApp(t, {
    exampleJobs: () => [{ url: sharedUrl, title: 'Example', company: 'Co', page: 'Shared body' }],
    jev: async input => { calls.push(input.state); return answersFor(input, { noul: 0.6 + calls.length / 100, score: 2 }); },
  });
  const promptA: PromptDraft = { ...fitPrompt, context: 'A:\n<Job>\n<Profile>' };
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: promptA });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: sharedUrl, title: 'Real' }] } });
  seedJobPage(app, sharedUrl, 'Shared body');
  await setJobFlags(app, sharedUrl, { starred: true });
  const preview = async (group?: string) =>
    (await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: sharedUrl, promptId: 2, ...group ? { group } : {} } })).json().results[0];

  t.match(await preview(), { reused: false, outcome: { answers: { 20: { noul: 0.61 } } } });
  t.match(await preview('examples'), { reused: true, outcome: { answers: { 20: { noul: 0.61 } } } }, 'the Example reuses the real answer');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...promptA, context: 'B:\n<Job>\n<Profile>' } });
  t.match(await preview(), { reused: false, outcome: { answers: { 20: { noul: 0.62 } } } });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: promptA });
  t.match(await preview('examples'), { reused: true, outcome: { answers: { 20: { noul: 0.61 } } } }, 'the Example answer survives the replacement');
  const detail = async () => (await inject(app.handler, `/api/jobs/${encodeJobId(sharedUrl)}`)).json().judgments;
  t.match(await detail(), [{ prompt: { id: 2 }, state: 'Stale', answer: { answers: { 20: { noul: 0.62 } } } }],
    'the Job shows its retained answer until a scoring hit adopts the shared one');
  t.match(await preview(), { reused: true, outcome: { answers: { 20: { noul: 0.61 } } } }, 'real-Job Preview reuses the shared answer');
  t.match(await detail(), [{ prompt: { id: 2 }, state: 'Answered', answer: { answers: { 20: { noul: 0.61 } } } }]);
  t.equal(calls.length, 2);
  t.equal(countJudgments(app.dataDir, sharedUrl, 2), 1, 'adopting the shared A answer drops the replaced B answer');
});

t.test('an Example Preview answer on a real Job URL does not show as that Job\'s answer in the list or the detail', async t => {
  const sharedUrl = url('example-only');
  const app = testApp(t, {
    exampleJobs: () => [{ url: sharedUrl, title: 'Example', company: 'Co', page: 'Shared body' }],
    jev: async input => answersFor(input),
  });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: sharedUrl, title: 'Real' }] } });
  seedJobPage(app, sharedUrl, 'Shared body');
  const preview = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: sharedUrl, promptId: 2, group: 'examples' } });
  t.match(preview.json().results, [{ outcome: { status: 'Answered' } }]);
  const { jobs } = await inboxAgreement(app);
  t.match(jobs, [{ url: sharedUrl, lastJudged: null, judgments: [{ state: 'Not judged', answer: null }] }]);
  t.match((await inject(app.handler, '/api/judgment/preview-jobs?group=incomplete')).json().jobs, [{ url: sharedUrl }],
    'the Judgment screen groups it as Incomplete like the Inbox');
});

t.test('a newer Example Preview answer on a real Job URL does not make that Job\'s Final Score saved answer current', async t => {
  const sharedUrl = url('example-final');
  let calls = 0;
  const app = testApp(t, {
    exampleJobs: () => [{ url: sharedUrl, title: 'Example', company: 'Co', page: 'Shared body' }],
    jev: async input => { calls++; return answersFor(input); },
  });
  const promptA: PromptDraft = { ...fitPrompt, context: 'A:\n<Job>\n<Profile>' };
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: promptA });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: sharedUrl, title: 'Real' }] } });
  seedJobPage(app, sharedUrl, 'Shared body');
  await setJobFlags(app, sharedUrl, { starred: true });
  const post = (path: string, payload: Record<string, unknown>) => inject(app.handler, { method: 'POST', url: path, payload: { jobUrl: sharedUrl, ...payload } });
  const savedFinal = async () => (await post('/api/judgment/preview/answer', { promptId: 3 })).json().results[0].outcome;
  const detail = async () => (await inject(app.handler, `/api/jobs/${encodeJobId(sharedUrl)}`)).json().judgments;

  t.match((await post('/api/judgment/preview', { promptId: 'all' })).json().results, [{ promptId: 2, reused: false }, { promptId: 3, reused: false }]);
  t.match(await savedFinal(), { status: 'Answered' });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...promptA, context: 'B:\n<Job>\n<Profile>' } });
  t.match((await post('/api/judgment/preview', { promptId: 2, group: 'examples' })).json().results, [{ reused: false, outcome: { status: 'Answered' } }]);
  t.equal(calls, 3);
  t.match(await detail(), [{ prompt: { id: 2 }, state: 'Stale' }, { prompt: { id: 3 } }], 'the Job still shows its retained answer as Stale');
  t.equal(await savedFinal(), null, 'the Final Score Preview shows no saved answer while an in-use answer is Stale');

  t.match((await post('/api/judgment/preview', { promptId: 2 })).json().results, [{ reused: true }], 'a scoring hit adopts the Example answer');
  t.match(await savedFinal(), { status: 'Answered' }, 'the identical Outlet now finds the saved Final Score');
  t.equal(calls, 3);
});

t.test('adopting an older shared answer keeps the last-judged time of the answer it replaced', async t => {
  const sharedUrl = url('adopt-last-judged');
  let calls = 0;
  let clock = Date.parse('2026-12-21T12:00:00Z');
  const app = testApp(t, {
    runTiming: { now: () => clock },
    exampleJobs: () => [{ url: sharedUrl, title: 'Example', company: 'Co', page: 'Shared body' }],
    jev: async input => { calls++; return answersFor(input, { noul: 0.5 + calls / 10, score: 2 }); },
  });
  const promptA: PromptDraft = { ...fitPrompt, context: 'A:\n<Job>\n<Profile>' };
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: promptA });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: sharedUrl, title: 'Real' }] } });
  seedJobPage(app, sharedUrl, 'Shared body');
  await setJobFlags(app, sharedUrl, { starred: true });
  const preview = async (group?: string) =>
    (await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: sharedUrl, promptId: 2, ...group ? { group } : {} } })).json().results[0];
  const lastJudged = async () => ((await inject(app.handler, '/api/jobs?view=inbox&incomplete=true')).json().jobs as { url: string; lastJudged: string }[])
    .find(job => job.url === sharedUrl)?.lastJudged;

  const a = await preview();
  await preview('examples');
  clock += 60_000;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...promptA, context: 'B:\n<Job>\n<Profile>' } });
  const b = await preview();
  t.ok(b.outcome.evaluatedAt > a.outcome.evaluatedAt);
  t.equal(await lastJudged(), b.outcome.evaluatedAt);

  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: promptA });
  t.match(await preview(), { reused: true, outcome: { evaluatedAt: a.outcome.evaluatedAt } });
  t.equal(countJudgments(app.dataDir, sharedUrl, 2), 1, 'the replaced B answer is gone');
  t.equal(await lastJudged(), b.outcome.evaluatedAt, 'last judged does not move back to the adopted answer');
  t.equal(calls, 2);
});

t.test('an Example Preview that overlaps a rejected scoring call keeps its own answer', async t => {
  const sharedUrl = url('overlap-example');
  const scoringStarted = gate();
  const scoringRelease = gate();
  const exampleStarted = gate();
  let calls = 0;
  let held = false;
  const app = testApp(t, {
    exampleJobs: () => [{ url: sharedUrl, title: 'Example', company: 'Co', page: 'Shared body' }],
    jev: async input => {
      calls++;
      if (input.state.startsWith('B:') && held) exampleStarted.resolve();
      if (input.state.startsWith('B:') && !held) { held = true; scoringStarted.resolve(); await scoringRelease.promise; }
      return answersFor(input, { noul: input.state.startsWith('A:') ? 0.4 : 0.7, score: 2 });
    },
  });
  const withContext = (label: string): PromptDraft => ({ ...fitPrompt, context: `${label}:\n<Job>\n<Profile>` });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('A') });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: sharedUrl, title: 'Real' }] } });
  seedJobPage(app, sharedUrl, 'Shared body');
  await setJobFlags(app, sharedUrl, { starred: true });
  const preview = (group?: string, path = '/api/judgment/preview') =>
    inject(app.handler, { method: 'POST', url: path, payload: { jobUrl: sharedUrl, promptId: 2, ...group ? { group } : {} } });

  await preview();
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('B') });
  const scoring = preview();
  await scoringStarted.promise;
  const examplePreview = preview('examples');
  await exampleStarted.promise;
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('C') });
  scoringRelease.resolve();
  await scoring;
  t.match((await examplePreview).json().results, [{ outcome: { status: 'Answered' } }]);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('B') });
  const callsBefore = calls;
  t.match((await preview('examples', '/api/judgment/preview/answer')).json().results, [{ outcome: { status: 'Answered', answers: { 20: { noul: 0.7 } } } }],
    'the Example answer is stored although the overlapping scoring result was rejected');
  t.match((await preview('examples')).json().results, [{ reused: true }]);
  t.equal(calls, callsBefore);
});

for (const order of ['Run first', 'Example first']) {
  t.test(`a cancelled scoring Run overlapping an Example Preview replaces nothing (${order})`, async t => {
    const sharedUrl = url('cancel-overlap');
    const bStarted = gate();
    const bothStarted = gate();
    const bRelease = gate();
    let bCalls = 0;
    const app = testApp(t, {
      exampleJobs: () => [{ url: sharedUrl, title: 'Example', company: 'Co', page: 'Shared body' }],
      jev: async input => {
        if (input.questions[10]) return answersFor(input, { noul: 0.9 });
        if (input.questions[30]) return answersFor(input, { score: 3 });
        if (input.state.startsWith('B:')) {
          if (++bCalls === 1) bStarted.resolve();
          if (bCalls === 2) bothStarted.resolve();
          await bRelease.promise;
          return answersFor(input, { noul: 0.3, score: 0 });
        }
        return answersFor(input, { noul: 0.8, score: 2 });
      },
    });
    const withContext = (label: string): PromptDraft => ({ ...fitPrompt, context: `${label}:\n<Job>\n<Profile>` });
    await setCandidateDocument(app, 'profile', 'Profile');
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('A') });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
    await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: sharedUrl, title: 'Real', description: 'Shared body' }] } });
    await app.pipeline.idle();
    const retained = readFacts(app.dataDir, sharedUrl, 2);
    t.ok(retained);

    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('B') });
    const startRun = async () => {
      const started = await inject(app.handler, { method: 'POST', url: '/api/runs/start', payload: { selections: ['stale'] } });
      strictEqual(started.statusCode, 202, started.body);
      return started.json().run;
    };
    const example = () => inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: sharedUrl, promptId: 2, group: 'examples' } });
    let run: { id: number; sessionsCount: number };
    let examplePreview: ReturnType<typeof example>;
    if (order === 'Run first') {
      run = await startRun();
      await bStarted.promise;
      examplePreview = example();
    } else {
      examplePreview = example();
      await bStarted.promise;
      run = await startRun();
    }
    await bothStarted.promise;
    await inject(app.handler, { method: 'POST', url: '/api/runs/stop', payload: { runId: run.id, sessionsCount: run.sessionsCount } });
    bRelease.resolve();
    t.match((await examplePreview).json().results, [{ outcome: { status: 'Answered' } }]);
    await app.runner.idle();
    await app.pipeline.idle();
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: withContext('A') });

    t.same(readFacts(app.dataDir, sharedUrl, 2), retained, 'the cancelled Run result does not replace the retained A answer');
    t.match((await inject(app.handler, `/api/jobs/${encodeJobId(sharedUrl)}`)).json().judgments,
      [{ prompt: { id: 2 }, state: 'Answered', answer: { answers: { 20: { noul: 0.8 } } } }, { prompt: { id: 3 }, state: 'Answered' }]);
    t.match((await inject(app.handler, '/api/runs')).json().runs.find((item: { kind: string }) => item.kind === 'preview'),
      { answered: 1, reused: 0 }, 'the Example Preview makes and records its own call');
  });
}

t.test('a Pipeline retry that relies on a saved Intake answer keeps it through a scoring replacement', async t => {
  const pageText = 'The retried role builds reliable software with a friendly team. '.repeat(6).trim();
  const jobUrl = url('retry-shared');
  const checkStub: PromptDraft = { ...checkPrompt, id: 5, title: 'Other check', context: 'Check:\n<Job>',
    questions: [{ ...checkPrompt.questions[0]!, id: 50 }] };
  let pageAvailable = false;
  const app = testApp(t, {
    fetchPage: async () => ({
      kind: 'page' as const, via: 'http', status: pageAvailable ? 200 : 403, finalUrl: jobUrl, contentType: 'text/html',
      body: Buffer.from(`<html><body><main>${pageText}</main></body></html>`),
    }),
    jev: async input => {
      if (input.questions[50]) return answersFor(input, { noul: 0.9 });
      if (input.questions[10]) return answersFor(input, { noul: input.state === 'Intake text' ? 0.1 : 0.9 });
      return answersFor(input, { noul: 0.8, score: 3 });
    },
  });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/5', payload: checkStub });
  await setPipeline(app, { descriptionCheck: 5, scoring: [1], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Intake text' }] } });
  await app.pipeline.idle();
  await setJobFlags(app, jobUrl, { starred: true });
  t.match(readFacts(app.dataDir, jobUrl, 1), { noul_probabilities: JSON.stringify({ 10: 0.1 }) });

  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  const retry = () => inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(jobUrl)}/judge`, payload: { mode: 'missing' } });
  t.equal((await retry()).statusCode, 200);
  pageAvailable = true;
  t.equal((await retry()).statusCode, 200);
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json().debug, { intake: { result: 'failed' }, page: { result: 'passed' } });

  await setPipeline(app, { descriptionCheck: 5, scoring: [1], finalScore: 3 });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: { ...checkPrompt, context: 'Edited:\n<Job>' } });
  t.match((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 1 } })).json().results,
    [{ reused: false, outcome: { status: 'Answered' } }]);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json().debug, {
    intake: { result: 'failed', judgment: { state: 'Answered', answer: { answers: { 10: { noul: 0.1 } } } } },
  }, 'the Intake answer the retry relied on survives');
});

for (const first of ['Description Check', 'scoring'] as const) {
  t.test(`concurrent scoring and Description Check calls with identical inputs keep the first saved answer (${first} finishes first)`, async t => {
    const jobUrl = url('identical-race');
    const checkStub: PromptDraft = { ...checkPrompt, id: 5, title: 'Other check', context: 'Check:\n<Job>',
      questions: [{ ...checkPrompt.questions[0]!, id: 50 }] };
    const started = [gate(), gate()];
    const release = [gate(), gate()];
    let checkCalls = 0;
    const app = testApp(t, {
      fetchPage: async () => ({ kind: 'page' as const, via: 'http', status: 403, finalUrl: jobUrl, contentType: 'text/html', body: Buffer.from('') }),
      jev: async input => {
        if (input.questions[50]) return answersFor(input, { noul: 0.9 });
        if (input.questions[10]) {
          const index = checkCalls++;
          if (index < 2) { started[index]!.resolve(); await release[index]!.promise; }
          return answersFor(input, { noul: index === 0 ? 0.49 : 0.9 });
        }
        return answersFor(input, { noul: 0.8, score: 3 });
      },
    });
    await setCandidateDocument(app, 'profile', 'Profile');
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/5', payload: checkStub });
    await setPipeline(app, { descriptionCheck: 5, scoring: [2], finalScore: 3 });
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, description: 'Shared text' }] } });
    await app.pipeline.idle();
    await setJobFlags(app, jobUrl, { starred: true });
    const retry = () => inject(app.handler, { method: 'POST', url: '/api/judgment/preview-pipeline', payload: { group: 'starred', jobUrl } });
    const debug = async () => (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}`)).json().debug;

    const scoring = inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 1 } });
    await started[0]!.promise;
    await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
    const check = retry();
    await started[1]!.promise;
    const [early, late] = first === 'scoring' ? [0, 1] : [1, 0];
    release[early]!.resolve();
    await (first === 'scoring' ? scoring : check);
    release[late]!.resolve();
    const scored = (await scoring).json().results[0];
    t.equal((await check).statusCode, 200);

    const kept = first === 'scoring' ? 0.49 : 0.9;
    const result = kept >= 0.5 ? 'passed' : 'failed';
    t.match(scored, { outcome: { answers: { 10: { noul: kept } } } }, 'the late scoring Preview reports the saved answer');
    t.match(await debug(), { intake: { result, judgment: { answer: { answers: { 10: { noul: kept } } } } } }, 'the check result matches its saved answer');
    t.equal(countJudgments(app.dataDir, jobUrl, 1), 1, 'one answer per input digest');
    t.match(readFacts(app.dataDir, jobUrl, 1), { noul_probabilities: JSON.stringify({ 10: kept }) });

    t.equal((await retry()).statusCode, 200);
    t.equal(checkCalls, 2, 'the retry reuses the saved answer');
    t.match(await debug(), { intake: { result, judgment: { answer: { answers: { 10: { noul: kept } } } } } });
  });
}

t.test('a retained answer with unverified inputs lists as Stale until an exact hit certifies it without a call', async t => {
  let calls = 0;
  const app = testApp(t, { jev: async input => { calls++; return answersFor(input); } });
  const jobUrl = url('unverified');
  await setCandidateDocument(app, 'profile', 'Profile A');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await setPipeline(app, { scoring: [2] });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Engineer' }] } });
  seedJobPage(app, jobUrl, 'Great role');
  await setJobFlags(app, jobUrl, { starred: true });
  const preview = async () => (await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } })).json();
  const listed = async () => (await inject(app.handler, '/api/jobs?view=inbox&incomplete=true')).json().jobs[0].judgments[0].state;
  t.match(await preview(), { results: [{ outcome: { status: 'Answered' }, reused: false }] });
  t.equal(await listed(), 'Answered');

  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.prepare('UPDATE judgment_facts SET unique_prompt_digest = NULL, description_digest = NULL, job_metadata_digest = NULL WHERE url = ?').run(jobUrl);
  } finally { db.close(); }
  t.equal(await listed(), 'Stale', 'an answer that cannot be certified current stays displayable as Stale');
  await inboxAgreement(app);

  t.match(await preview(), { results: [{ outcome: { status: 'Answered' }, reused: true }] });
  t.equal(await listed(), 'Answered');
  t.equal(calls, 1);
  t.equal(countJudgments(app.dataDir, jobUrl, 2), 1);
});

for (const path of ['/api/judgment/preview', '/api/judgment/starred-batch'] as const) {
  t.test(`a Final Score ${path.endsWith('batch') ? 'JEV batch' : 'Preview'} reads the Outlet from its own upstream answers, not a newer revision's`, async t => {
    const jobUrl = url('final-snapshot');
    const aStarted = gate();
    const aRelease = gate();
    const finalStates: string[] = [];
    const app = testApp(t, {
      jev: async input => {
        if (input.questions[30]) { finalStates.push(input.state); return answersFor(input, { score: 1 }); }
        if (input.state.includes('Job title: Title A')) {
          aStarted.resolve();
          await aRelease.promise;
          return answersFor(input, { noul: 0.05, score: 0 });
        }
        return answersFor(input, { noul: 0.95, score: 2 });
      },
    });
    await setCandidateDocument(app, 'profile', 'Profile');
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: { ...finalPrompt, context: 'Overall:\n<JobMetadata>\n<Outlet>' } });
    await setPipeline(app, { scoring: [2], finalScore: 3 });
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Title A' }] } });
    seedJobPage(app, jobUrl, 'Body');
    await setJobFlags(app, jobUrl, { starred: true });

    const finalA = inject(app.handler, { method: 'POST', url: path, payload: path.endsWith('batch') ? { promptId: 3 } : { jobUrl, promptId: 3 } });
    await aStarted.promise;
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Title B' }] } });
    t.equal((await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: 2 } })).statusCode, 200);
    aRelease.resolve();
    t.equal((await finalA).statusCode, 200);

    t.equal(finalStates.length, 1);
    t.match(finalStates[0], /Job title: Title A[\s\S]*Probability: 0\.05/, 'the Final Score request pairs title A with its own answer');
    t.notMatch(finalStates[0], /Probability: 0\.95/);
  });
}

t.test('included Threshold edits make a Final Score Stale exactly when its Outlet text changes, in every reader', async t => {
  const app = testApp(t, {
    jev: async input => {
      if (input.questions[10]) return answersFor(input, { noul: 0.9 });
      if (input.questions[30]) return answersFor(input, { score: 2 });
      return answersFor(input, { noul: input.state.includes('Borderline') ? 0.5003 : 0.9, score: 2 });
    },
  });
  await setCandidateDocument(app, 'profile', 'Profile');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: checkPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
  await setPipeline(app, { descriptionCheck: 1, scoring: [2], finalScore: 3 });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [
    { url: url('clear'), title: 'Clear', description: 'Clear role' },
    { url: url('borderline'), title: 'Borderline', description: 'Borderline role' },
  ] } });
  await app.pipeline.idle();

  const states = async (threshold: number) => {
    const edited = { ...fitPrompt, questions: [{ ...fitPrompt.questions[0]!, threshold }, fitPrompt.questions[1]!] };
    strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: edited })).statusCode, 200);
    const list = (await inject(app.handler, '/api/jobs?view=inbox&incomplete=true')).json();
    await inboxAgreement(app);
    const final = (name: string) => list.jobs.find((job: { url: string }) => job.url === url(name))
      .judgments.find((judgment: { promptId: number }) => judgment.promptId === 3).state;
    return {
      clear: final('clear'), borderline: final('borderline'), inboxStale: list.inbox.stale,
      runStale: (await inject(app.handler, '/api/runs/estimate?selections=stale')).json().counts.stale,
    };
  };
  t.same(await states(0.5), { clear: 'Answered', borderline: 'Answered', inboxStale: 0, runStale: 0 });
  t.same(await states(0.5004), { clear: 'Answered', borderline: 'Stale', inboxStale: 1, runStale: 1 }, 'a flip below the printed precision');
  t.same(await states(0.6), { clear: 'Stale', borderline: 'Stale', inboxStale: 2, runStale: 2 }, 'a printed Threshold change');
  t.same(await states(0.5), { clear: 'Answered', borderline: 'Answered', inboxStale: 0, runStale: 0 }, 'restoring the Threshold');
});

for (const path of ['/api/judgment/preview', '/api/judgment/starred-batch'] as const) {
  t.test(`a ${path.endsWith('batch') ? 'JEV batch' : 'Preview'} of all Prompts renders the Outlet with the Prompt definitions it judged`, async t => {
    const jobUrl = url('all-snapshot');
    const fitStarted = gate();
    const fitRelease = gate();
    const finalStates: string[] = [];
    const app = testApp(t, {
      jev: async input => {
        if (input.questions[30]) { finalStates.push(input.state); return answersFor(input, { score: 1 }); }
        fitStarted.resolve();
        await fitRelease.promise;
        return answersFor(input, { noul: 0.8, score: 2 });
      },
    });
    await setCandidateDocument(app, 'profile', 'Profile');
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: fitPrompt });
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/3', payload: finalPrompt });
    await setPipeline(app, { scoring: [2], finalScore: 3 });
    await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Role' }] } });
    seedJobPage(app, jobUrl, 'Body');
    await setJobFlags(app, jobUrl, { starred: true });

    const all = inject(app.handler, { method: 'POST', url: path, payload: path.endsWith('batch') ? { promptId: 'all' } : { jobUrl, promptId: 'all' } });
    await fitStarted.promise;
    const fiveLevels = fitPrompt.questions[1]!.criteria.concat([{ id: 4, name: 'Higher', description: '' }, { id: 5, name: 'Top', description: '' }]);
    await inject(app.handler, { method: 'PUT', url: '/api/prompts/2', payload: { ...fitPrompt, questions: [fitPrompt.questions[0]!, { ...fitPrompt.questions[1]!, criteria: fiveLevels }] } });
    fitRelease.resolve();
    t.equal((await all).statusCode, 200);

    t.equal(finalStates.length, 1);
    t.match(finalStates[0], /Normalized: 1\.00/, 'the Rating is read on the three-level scale it was asked with');
    t.notMatch(finalStates[0], /Normalized: 0\.50/);
  });
}
