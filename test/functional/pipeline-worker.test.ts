import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { JobPageFetchError } from '../../src/jobpages/fetch.ts';
import { JevError } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { setPipeline, testApp } from './helpers.ts';

const scoringStub: PromptDraft = {
  id: 90, title: 'Scoring stub', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 901, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const finalStub: PromptDraft = {
  id: 91, title: 'Final stub', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 911, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
};

const prompt: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Is this a usable job posting?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const answer = (noul: number) => ({ model: 'jev-test', answers: { 10: { type: 'noul', noul } } });
const url = (name: string) => `https://example.com/${name}`;

function setup(t: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1] = {}) {
  const app = testApp(t, {
    ...options,
    jev: options.jev ? async input => {
      const response = await options.jev!(input);
      if (!response || typeof response !== 'object' || !('answers' in response)) return response;
      const supplied = (response as { answers: Record<string, unknown> }).answers;
      const answers = Object.fromEntries(Object.entries(input.questions).map(([id, question]) => {
        const current = supplied[id];
        if (current && typeof current === 'object' && 'type' in current && current.type === question.type) return [id, current];
        if (question.type === 'noul') return [id, { type: 'noul', noul: 0.9 }];
        if (question.type === 'score') return [id, { type: 'score', score: 1, legend: { 0: question.criteria[0], 1: question.criteria[1] }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 }];
        const choice = Object.keys(question.criteria)[0]!;
        return [id, { type: 'choice', choice, probabilities: { [choice]: 1 }, confidence: 1 }];
      }));
      return { ...response, answers };
    } : undefined,
  });
  const select = async (id: number | null) => {
    if (id !== null) {
      strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/90', payload: scoringStub })).statusCode, 200);
      strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/91', payload: finalStub })).statusCode, 200);
      await setPipeline(app, { descriptionCheck: id, scoring: [90], finalScore: 91 });
    } else {
      await setPipeline(app, { descriptionCheck: null, scoring: [], finalScore: null });
    }
  };
  const save = async (draft = prompt) => {
    const response = await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: draft });
    strictEqual(response.statusCode, 200, response.body);
  };
  const intake = (jobs: object[]) => inject(app.handler, {
    method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs },
  });
  const detail = async (name: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}`)).json();
  return { app, dataDir: app.dataDir, select, save, intake, detail };
}

const pageText = 'Write reliable software and work with teammates to improve it. '.repeat(5).trim();
const page = (text = pageText, status = 200) => ({
  kind: 'page' as const, via: 'http', status, finalUrl: url('posting'), contentType: 'text/html',
  body: Buffer.from(`<html><body><main>${text}</main></body></html>`),
});

t.test('Intake responds before the worker finishes; a passing Intake description needs no fetch', async t => {
  const inputs: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let fetches = 0;
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { inputs.push(input.state); await gate; return answer(0.9); },
    fetchPage: async () => { fetches++; throw new Error('Unexpected page fetch'); },
  });
  await save();
  await select(1);
  try {
    const response = await intake([{ url: url('good'), description: '  A role\nwith details  ' }]);
    t.equal(response.statusCode, 200);
    t.same(response.json(), { results: [{ url: url('good'), status: 'created' }] });
    t.match(await detail('good'), { job: { state: 'Unchecked', description: null } });
  } finally { release(); }
  await app.pipeline.idle();
  t.same(inputs.slice(0, 1), ['A role\nwith details']);
  t.equal(inputs.length, 3, 'the Pipeline continues through scoring and Final Score');
  t.equal(fetches, 0);
  t.match(await detail('good'), { job: { state: null, description: 'A role\nwith details' } });
});

t.test('expected Job Page fetch failures do not log Pipeline failed', async t => {
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args); };
  const { app, save, select, intake } = setup(t, {
    jev: async () => answer(0.1),
    fetchPage: async pageUrl => {
      throw new JobPageFetchError(pageUrl.includes('redirect-loop') ? 'Too many redirects' : 'Certificate expired');
    },
  });
  try {
    await save();
    await select(1);
    await intake([{ url: url('redirect-loop'), description: 'Weak' }, { url: url('certificate-error'), description: 'Weak' }]);
    await app.pipeline.idle();
    t.same(errors, []);
  } finally {
    console.error = original;
    await app.close();
  }
});

t.test('unexpected Job Page fetch errors are recorded in the attempt log', async t => {
  const errors: unknown[][] = [];
  const original = console.info;
  console.info = (...args) => { errors.push(args); };
  const { app, save, select, intake } = setup(t, {
    jev: async () => answer(0.1),
    fetchPage: async () => { throw new Error('Unexpected failure'); },
  });
  try {
    await save();
    await select(1);
    await intake([{ url: url('unexpected'), description: 'Weak' }]);
    await app.pipeline.idle();
    t.match(errors, [[/Pipeline.*fetch-page=error.*Unexpected failure/]]);
  } finally {
    console.info = original;
    await app.close();
  }
});

t.test('failed Intake falls back to the Job Page and checks its extracted text', async t => {
  const steps: string[] = [];
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { steps.push(input.state); return answer(input.state === pageText ? 0.9 : 0.1); },
    fetchPage: async url => { steps.push(url); return page(); },
  });
  await save();
  await select(1);
  await intake([{ url: url('fallback'), description: 'Weak text' }]);
  await app.pipeline.idle();
  t.same(steps.slice(0, 3), ['Weak text', url('fallback'), pageText]);
  t.equal(steps.length, 5, 'the scoring and Final Score steps also run');
  t.match(await detail('fallback'), { job: { state: null, description: pageText } });
});

t.test('a Job Page 429 defers that Job, not the queue, and resumes from its failed Intake check', async t => {
  const steps: string[] = [];
  let fetched = 0;
  let firstFetchAt = 0;
  let secondFetchAt = 0;
  let retried!: () => void;
  const retry = new Promise<void>(resolve => { retried = resolve; });
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { steps.push(input.state); return answer(input.state === 'Weak' ? 0.1 : 0.9); },
    fetchPage: async () => {
      if (++fetched === 1) {
        firstFetchAt = Date.now();
        return { kind: 'rate-limited', status: 429, retryAfter: '1' };
      }
      secondFetchAt = Date.now();
      retried();
      return page();
    },
  });
  await save();
  await select(1);
  await intake([{ url: url('deferred'), description: 'Weak' }, { url: url('good'), description: 'Strong' }]);
  await app.pipeline.idle();
  const beforeRetry = await detail('deferred');
  t.match(beforeRetry, { job: { state: 'Unchecked' }, debug: { jobPage: { status: 429, fetchedAt: String } } });
  t.ok(Math.abs(Date.parse(beforeRetry.debug.jobPage?.fetchedAt) - firstFetchAt) < 1_000, 'Debug shows the time of the deferred attempt');
  t.match(await detail('good'), { job: { description: 'Strong' } });
  t.same(steps.slice(0, 2), ['Weak', 'Strong']);
  await retry;
  await app.pipeline.idle();
  t.ok(secondFetchAt - firstFetchAt >= 1_000, 'Retry-After elapsed before the second fetch');
  t.same(steps.slice(0, 2), ['Weak', 'Strong']);
  t.ok(steps.includes(pageText));
  t.match(await detail('deferred'), { job: { state: null, description: pageText }, debug: { jobPage: { status: 200 } } });
});

t.test('a deferred Job resumes its saved Pipeline snapshot after config changes, without blocking other Jobs', async t => {
  const inputQuestions: { state: string; ids: number[] }[] = [];
  let fetches = 0;
  let retried!: () => void;
  const retry = new Promise<void>(resolve => { retried = resolve; });
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => {
      inputQuestions.push({ state: input.state, ids: Object.keys(input.questions).map(Number) });
      return answer(0.9);
    },
    fetchPage: async () => {
      if (++fetches === 1) return { kind: 'rate-limited', status: 429, retryAfter: '2' };
      retried();
      return page();
    },
  });
  await save();
  await select(1);
  const alternate = { ...scoringStub, id: 92, title: 'Alternate scoring', questions: [{ ...scoringStub.questions[0]!, id: 902 }] };
  strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/92', payload: alternate })).statusCode, 200);
  await intake([{ url: url('deferred-snapshot'), description: '' }, { url: url('unblocked'), description: 'A clear posting' }]);
  await app.pipeline.idle();
  t.match(await detail('unblocked'), { job: { state: null, description: 'A clear posting', incomplete: false } }, 'the unrelated Job completes while the first is deferred');
  const id = encodeJobId(url('deferred-snapshot'));
  const pending = await inject(app.handler, { method: 'POST', url: `/api/jobs/${id}/judge`, payload: { mode: 'missing' } });
  t.same(pending.json(), { pending: true }, 'a manual retry reports pending instead of returning an older published attempt');

  await setPipeline(app, { descriptionCheck: 1, scoring: [92], finalScore: 91 });
  await setPipeline(app, { descriptionCheck: null, scoring: [], finalScore: null });
  await retry;
  await app.pipeline.idle();
  t.ok(inputQuestions.some(call => call.ids.includes(901)), 'the resumed attempt uses the originally bound scoring Prompt');
  t.notOk(inputQuestions.some(call => call.ids.includes(902)), 'the changed binding is not applied to the suspended attempt');
  t.match(await detail('deferred-snapshot'), { job: { description: pageText, incomplete: false }, debug: { pipelineAttempt: { finishedAt: String } } });
});

t.test('an interrupted retry leaves the last published outcome visible through restart and is not replayed', async t => {
  let fetched = 0;
  const { app, dataDir, save, select, intake, detail } = setup(t, {
    jev: async () => answer(0.9),
    fetchPage: async () => {
      fetched++;
      return { kind: 'rate-limited', status: 429, retryAfter: '10' };
    },
  });
  await save();
  await select(1);
  await intake([{ url: url('published'), description: 'First passing description' }]);
  await app.pipeline.idle();
  const published = (await detail('published')).debug.pipelineAttempt;
  await intake([{ url: url('published'), description: '' }]);
  await app.pipeline.idle();
  t.same((await detail('published')).debug.pipelineAttempt, published, 'the in-flight retry is staged separately');
  await app.close();

  const restarted = createApp(dataDir, { jev: async () => answer(0.9), fetchPage: async () => { fetched++; return page(); } });
  t.teardown(async () => { await restarted.close(); });
  await restarted.pipeline.idle();
  const afterRestart = (await inject(restarted.handler, `/api/jobs/${encodeJobId(url('published'))}`)).json();
  t.same(afterRestart.debug.pipelineAttempt, published, 'restart does not replace the previous published attempt');
  t.equal(fetched, 1, 'unfinished progress is discarded without automatic replay');
});

t.test('failed publication leaves the previous terminal outcome untouched', async t => {
  const { app, dataDir, save, select, intake, detail } = setup(t, { jev: async () => answer(0.9) });
  await save();
  await select(1);
  await intake([{ url: url('failed-publication'), description: 'First revision' }]);
  await app.pipeline.idle();
  const published = (await detail('failed-publication')).debug.pipelineAttempt;
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  db.exec(`CREATE TRIGGER block_pipeline_publish BEFORE UPDATE ON pipeline_attempts
    BEGIN SELECT RAISE(ABORT, 'publication blocked'); END`);
  db.close();

  await intake([{ url: url('failed-publication'), description: 'Second revision' }]);
  await app.pipeline.idle();
  t.same((await detail('failed-publication')).debug.pipelineAttempt, published);
});

t.test('a JEV 429 waits at least one second and retries the same check', async t => {
  const requests: { text: string; at: number }[] = [];
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => {
      requests.push({ text: input.state, at: Date.now() });
      if (requests.length === 1) throw new JevError('Rate limited', { httpStatus: 429, errorKind: 'http', retryAfterMs: 10 });
      return answer(0.9);
    },
  });
  await save();
  await select(1);
  await intake([{ url: url('limited'), description: 'Posting' }]);
  await app.pipeline.idle();
  t.same(requests.slice(0, 2).map(request => request.text), ['Posting', 'Posting']);
  t.ok((requests[1]?.at ?? 0) - requests[0]!.at >= 1_000);
  t.equal(requests.length, 4, 'ordinary scoring and Final Score continue after the Description Check');
  t.match(await detail('limited'), { job: { state: null, description: 'Posting' } });
});

t.test('without Intake text the Job Page is the only input', async t => {
  const requests: string[] = [];
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { requests.push(input.state); return answer(0.9); }, fetchPage: async () => page(),
  });
  await save();
  await select(1);
  await intake([{ url: url('page-only') }]);
  await app.pipeline.idle();
  t.same(requests.slice(0, 1), [pageText]);
  t.equal(requests.length, 3, 'page check, scoring and Final Score are evaluated');
  t.match(await detail('page-only'), { job: { state: null, description: pageText } });
});

t.test('unusable pages skip JEV; two rejected sources make the Job Invalid', async t => {
  const requests: string[] = [];
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { requests.push(input.state); return answer(0.1); },
    fetchPage: async url => url.endsWith('404') ? page(pageText, 404) : url.endsWith('empty') ? page('') : page(),
  });
  await save();
  await select(1);
  await intake([{ url: url('404'), description: 'First' }, { url: url('empty'), description: 'Second' }, { url: url('both-failed'), description: 'Third' }]);
  await app.pipeline.idle();
  t.same(requests, ['First', 'Second', 'Third', pageText]);
  for (const name of ['404', 'empty', 'both-failed']) {
    t.match(await detail(name), { job: { state: 'Invalid', description: null } });
  }
});

t.test('identical Intake and Job Page inputs reuse the saved Judgment at the current Threshold', async t => {
  let requests = 0;
  let fetched = 0;
  const { app, save, select, intake, detail } = setup(t, {
    jev: async () => { requests++; return answer(0.4); },
    fetchPage: async () => {
      fetched++;
      await save({ ...prompt, questions: [{ ...prompt.questions[0]!, threshold: 0.3 }] });
      return page();
    },
  });
  await save();
  await select(1);
  await intake([{ url: url('same-text'), description: pageText }]);
  await app.pipeline.idle();
  t.equal(fetched, 1);
  t.equal(requests, 1);
  t.match(await detail('same-text'), { job: { state: 'Invalid', description: null } });
});

t.test('None keeps Descriptions and holds new Jobs until a Prompt is selected', async t => {
  const requests: string[] = [];
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { requests.push(input.state); return answer(0.9); },
  });
  await save();
  await select(1);
  await intake([{ url: url('checked'), description: 'Already passed' }]);
  await app.pipeline.idle();
  await select(null);
  await intake([{ url: url('paused'), description: 'Waiting' }]);
  await app.pipeline.idle();
  t.match(await detail('paused'), { job: { state: 'Unchecked', description: null } });
  t.match(await detail('checked'), { job: { state: null, description: 'Already passed' } });
  t.same(requests.slice(0, 1), ['Already passed']);
  t.equal(requests.length, 3, 'the configured scoring and Final Score steps completed');
  await select(1);
  await app.pipeline.idle();
  t.match(await detail('paused'), { job: { state: 'Unchecked', description: null } });
  t.equal(requests.length, 3, 'saving a Pipeline does not catch up queued Jobs');
});

t.test('a non-429 JEV failure saves no Judgment and startup does not replay unfinished Jobs', async t => {
  const requests: string[] = [];
  const { app, save, select, intake, detail } = setup(t, {
    jev: async input => { requests.push(input.state); throw new Error('Synthetic JEV failure'); }, fetchPage: async () => page(),
  });
  await save();
  await select(1);
  await intake([{ url: url('restart') }]);
  await app.pipeline.idle();
  t.match(await detail('restart'), { job: { state: 'Unchecked', description: null } });
  t.same(requests, [pageText], 'JEV failures do not automatically retry');
  await app.close();
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'), { readOnly: true });
  try { t.same(db.prepare('SELECT count(*) AS count FROM judgments').get(), { count: 0 }); }
  finally { db.close(); }
  const reopened = createApp(app.dataDir, {
    jev: async input => { requests.push(input.state); return answer(0.9); },
    fetchPage: async () => { throw new Error('Unexpected fetch of the cached page'); },
  });
  t.teardown(() => reopened.close());
  await reopened.pipeline.idle();
  t.same(requests, [pageText], 'startup does not replay the incomplete attempt');
  t.match((await inject(reopened.handler, `/api/jobs/${encodeJobId(url('restart'))}`)).json(), {
    job: { state: 'Unchecked', description: null },
  });
});

t.test('shutdown aborts a fetch before closing the database', async t => {
  let start!: () => void;
  const fetching = new Promise<void>(resolve => { start = resolve; });
  let aborted = false;
  const { app, save, select, intake } = setup(t, {
    fetchPage: async (_url, signal) => new Promise(resolve => {
      signal?.addEventListener('abort', () => { aborted = true; resolve(page()); }, { once: true });
      start();
    }),
  });
  await save();
  await select(1);
  await intake([{ url: url('shutdown') }]);
  await fetching;
  await app.close();
  t.equal(aborted, true);
});
