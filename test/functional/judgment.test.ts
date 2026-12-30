import { encodeJobId } from '../../src/jobs/job-id.ts';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { createApp } from '../../src/app.ts';
import { checkPages, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const noul = { id: 7001, kind: 'noul', instructions: ' Can this Job be remote? ', yes: 'Remote allowed', no: 'Office required', threshold: 0.7, dealBreaker: true, criteria: [] } as const;
const prompt: PromptDraft = {
  id: Number.MAX_SAFE_INTEGER, title: 'Remote work', summary: 'Internal notes', context: '<Job>',
  archived: false, enabled: true, questions: [{ ...noul, criteria: [] }],
};
const withThreshold = (threshold: number): PromptDraft => ({ ...prompt, questions: [{ ...noul, threshold, criteria: [] }] });
const savedUrl = `/api/prompts/${prompt.id}`;

t.test('saves, reopens, archives, and restores a whole draft with server timestamps', async t => {
  const app = testApp(t);
  const save = (payload: object) => inject(app.handler, { method: 'PUT', url: savedUrl, payload });
  const response = await save({ ...prompt, title: ' Draft ', questions: [], enabled: false, created: 'bogus', edited: 'bogus', archivedAt: 'bogus' });
  t.equal(response.statusCode, 200);
  const saved = response.json();
  t.equal(saved.title, 'Draft');
  t.same(saved.questions, []);
  t.ok(Date.parse(saved.created));
  t.notOk(saved.archivedAt);
  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.same((await inject(reopened.handler, '/api/prompts')).json(), [saved]);
  const archived = (await save({ ...saved, archived: true, enabled: true })).json();
  t.equal(archived.created, saved.created);
  t.ok(Date.parse(archived.edited));
  t.ok(Date.parse(archived.archivedAt));
  t.equal(archived.enabled, false);
  t.equal(archived.edited, saved.edited);
  const locked = await save({ ...archived, title: 'Edited while archived' });
  t.equal(locked.statusCode, 409);
  t.equal((await save({ ...archived, enabled: true })).statusCode, 409);
  const restored = (await save({ ...archived, title: 'Sneaky edit', questions: [], archived: false, enabled: true })).json();
  t.equal(restored.archived, false);
  t.equal(restored.enabled, false);
  t.notOk(restored.archivedAt);
  t.equal(restored.title, 'Draft');
  t.same(restored.questions, []);
  t.equal(restored.edited, saved.edited);
  const used = (await save({ ...restored, questions: prompt.questions })).json();
  t.not(used.edited, saved.edited);
  await setPipeline(app, { scoring: [used.id] });
  t.equal((await save({ ...used, context: 'No pill' })).statusCode, 400);
  t.equal((await save({ ...used, questions: [{ ...noul, instructions: ' ' }] })).statusCode, 400);
  await setPipeline(app, { scoring: [] });
  t.equal((await save({ ...used, questions: [{ ...noul, instructions: ' ' }] })).statusCode, 200);
  const edited = (await save({ ...used, summary: 'New notes' })).json();
  t.not(edited.edited, used.edited);
  t.equal(edited.created, saved.created);
  t.equal((await save({ ...prompt, id: 8 })).statusCode, 400);
  t.equal((await save({ ...prompt, questions: [prompt.questions[0], prompt.questions[0]] })).statusCode, 400);
});

t.test('keeps an optional Question Display name and leaves Questions without one unchanged', async t => {
  const app = testApp(t);
  const save = (payload: object) => inject(app.handler, { method: 'PUT', url: savedUrl, payload });
  const unnamed = (await save(prompt)).json();
  t.notOk('displayName' in unnamed.questions[0]);
  const named = (await save({ ...prompt, questions: [{ ...noul, displayName: 'Remote', criteria: [] }] })).json();
  t.equal(named.questions[0].displayName, 'Remote');
  t.same((await inject(app.handler, '/api/prompts')).json()[0].questions[0].displayName, 'Remote');
  t.equal((await save({ ...prompt, questions: [{ ...noul, displayName: 7, criteria: [] }] })).statusCode, 400);
});

t.test('previews saved mixed questions using sample evidence and the configured Profile, and checks returned answer IDs and types', async t => {
  const calls: JevInput[] = [];
  const answers = {
    7001: { type: 'noul', noul: 0.7 },
    7002: { type: 'score', score: 0.75, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.25, 1: 0.75 }, confidence: 0.5 },
    7003: { type: 'choice', choice: 'UI', probabilities: { UI: 0.6, Platform: 0.4 }, confidence: 0.2 },
  };
  let broken = false;
  const errors = t.capture(console, 'error');
  const app = testApp(t, {
    exampleJobs: () => [
      { title: 'Sample UI Job', company: 'Sample Co', page: 'Hello <Profile> $&', url: 'https://example.com/sample' },
      { title: 'No page', company: 'Sample Co', page: '', url: 'https://example.com/empty' },
    ],
    jev: async input => {
      calls.push(input);
      return { model: 'jev-test', answers: broken ? { 999: answers[7001], ...answers, 7001: { type: 'score' } } : { 999: answers[7001], ...answers } };
    },
  });
  const samples = (await inject(app.handler, '/api/judgment/preview-jobs')).json();
  t.same(samples.group, 'examples');
  t.same(samples.jobs[0], { url: 'https://example.com/sample', title: 'Sample UI Job', company: 'Sample Co',
    locations: [], remote: null, hybrid: null, salary: null, postedAt: null });
  const draft: PromptDraft = {
    ...prompt, title: '', context: '<Job> then <Profile> and <Job>', questions: [
      ...prompt.questions,
      { ...noul, kind: 'score', id: 7002, instructions: 'Match?', criteria: [{ id: 501, name: ' Low ', description: '' }, { id: 502, name: 'High', description: '' }] },
      { ...noul, kind: 'choice', id: 7003, instructions: 'Team?', criteria: [{ id: 601, name: 'UI', description: '' }, { id: 602, name: 'Platform', description: ' Tooling ' }] },
    ],
  };
  const sample = 'https://example.com/sample';
  const save = (source: PromptDraft) => inject(app.handler, { method: 'PUT', url: `/api/prompts/${source.id}`, payload: source });
  const post = (payload: object, url = '/api/judgment/preview') => inject(app.handler, { method: 'POST', url, payload });
  const preview = async (jobUrl = sample, promptId: number | 'all' = draft.id) => {
    const response = await post({ jobUrl, promptId });
    return { statusCode: response.statusCode, json: () => response.statusCode === 200 ? response.json().results[0].outcome : response.json() };
  };
  t.equal((await save({ ...draft, title: 'Mixed' })).statusCode, 200);
  await setPipeline(app, { scoring: [draft.id] });
  await setCandidateDocument(app, 'profile', 'Configured test Profile <Job>');
  const response = await preview();
  t.equal(response.statusCode, 200);
  const state = 'Hello <Profile> $& then Configured test Profile <Job> and Hello <Profile> $&';
  const questions = {
    7001: { type: 'noul', instructions: 'Can this Job be remote?', criteria: { true: 'Remote allowed', false: 'Office required' } },
    7002: { type: 'score', instructions: 'Match?', criteria: ['Low', 'High'] },
    7003: { type: 'choice', instructions: 'Team?', criteria: { UI: null, Platform: 'Tooling' } },
  };
  t.same(calls, [{ state, questions }]);
  t.match(response.json(), { status: 'Answered', model: 'jev-test', state, questions, answers, evaluatedAt: /Z$/ });
  t.same((await post({ jobUrl: sample, promptId: draft.id }, '/api/judgment/preview')).json().results.map((r: { promptId: number }) => r.promptId), [draft.id]);
  t.same((await preview('https://example.com/empty')).json(), { status: 'Invalid', reason: 'The Job has no usable description.' });
  t.equal((await preview('https://example.com/other')).statusCode, 404);
  t.equal((await preview(sample, 12345)).statusCode, 404);
  t.equal((await post({ jobUrl: sample, promptId: draft.id, prompt: draft })).statusCode, 400);
  t.equal((await post({ jobUrl: sample, prompt: draft })).statusCode, 400);
  t.equal((await post({ jobUrl: sample, promptId: draft.id, prompt: draft }, '/api/judgment/preview/answer')).statusCode, 400);
  t.equal((await post({ jobUrl: sample, promptId: 'some' })).statusCode, 400);
  t.equal((await post({ jobUrl: sample, promptId: draft.id, prompts: 'all' })).statusCode, 400);
  const asked = await post({ jobUrl: sample, promptId: 'all' });
  t.same(asked.json().results.map((r: { promptId: number }) => r.promptId), [draft.id]);
  t.same((await post({ jobUrl: sample, promptId: 'all' }, '/api/judgment/preview/answer')).json().results.map((r: { outcome: unknown }) => r.outcome), [response.json()]);
  await setPipeline(app, { scoring: [] });
  t.equal((await post({ jobUrl: sample, promptId: 'all' })).statusCode, 400);
  await setPipeline(app, { scoring: [draft.id] });
  t.equal(calls.length, 1);
  const jobUrl = 'https://example.com/live';
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: jobUrl, title: 'Live Job' }] } });
  t.same((await inject(app.handler, '/api/judgment/preview-jobs')).json(), samples);
  t.equal((await preview(jobUrl)).statusCode, 404);
  t.equal(calls.length, 1);
  broken = true;
  t.same((await preview()).json(), response.json());
  await save({ ...draft, title: 'Mixed', context: `Changed ${draft.context}` });
  t.same((await preview()).json(), { status: 'Failed', reason: 'JEV returned invalid or incomplete answers.' });
  t.match((await post({ jobUrl: sample, promptId: draft.id }, '/api/judgment/preview/answer')).json().results, [{ promptId: draft.id, outcome: null, lastFailure: { errorKind: 'invalid_response', httpStatus: null, reason: 'JEV returned invalid or incomplete answers.' } }]);
  t.same(errors().map(call => call.args.join(' ')), ['[JEV] Evaluation failed: invalid_response']);
  t.equal(calls.length, 2);
  await setPipeline(app, { scoring: [] });
  await save({ ...draft, title: 'Mixed', questions: [], enabled: false });
  t.same((await preview()).json(), { status: 'Not judged', reason: 'Add a question.' });
  t.equal(calls.length, 2);
});

t.test('saves only answers, logs failures, and hides Answered and Stale deal breakers from Prompts in use', async t => {
  const calls: string[] = [];
  const errors = t.capture(console, 'error');
  const app = testApp(t, { jev: async ({ state }) => {
    calls.push(state);
    if (state === 'failure') throw new Error('private outbound error');
    return { model: 'jev-test', answers: { 7001: { type: 'noul', noul: state === 'below' ? 0.69 : 0.7 } } };
  } });
  const jobs = ['failure', 'unfetched', 'below', 'equal', 'invalid'].map(label => ({ url: `https://example.com/${label}` }));
  const [failure, unfetched, below, equal, invalid] = jobs;
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  for (const job of jobs) await setJobFlags(app, job.url, { starred: true });
  for (const job of [failure, below, equal, invalid]) {
    const content = job === invalid ? ' ' : job!.url.split('/').at(-1)!;
    db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(job!.url, 'http', 200, job!.url, 'text/plain', 'job-pages/x', '2026-01-01', content, 'selector'); checkPages(db);
  }
  const save = async (payload: PromptDraft) => {
    const res = await inject(app.handler, { method: 'PUT', url: savedUrl, payload });
    if (res.statusCode === 200) await setPipeline(app, { scoring: payload.enabled ? [payload.id] : [] });
    return res;
  };
  const urls = async (filtered = true) => ((await inject(app.handler, `/api/jobs?incomplete=true&hideDealBreakers=${filtered}`)).json().jobs as typeof jobs).map(job => job.url);
  const states = async () => Object.fromEntries(await Promise.all(jobs.map(async job =>
    [job.url.split('/').at(-1), (await inject(app.handler, `/api/jobs/${encodeJobId(job.url)}`)).json().judgments[0].state])));
  await save(prompt);
  t.same(await urls(), [below!.url, equal!.url, failure!.url, unfetched!.url]);
  const run = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } });
  t.equal(run.statusCode, 200);
  t.match(run.json(), { jobs: 5, prompts: 1, answered: 2, reused: 0, failed: 1, unchecked: 1, invalid: 1,
    failures: [{ url: failure!.url, reason: 'Could not complete the JEV request.' }] });
  t.same(errors().map(call => call.args.join(' ')), ['[JEV] Evaluation failed: network']);
  t.same(await states(), { failure: 'Not judged', unfetched: 'Unchecked', below: 'Answered', equal: 'Answered', invalid: 'Invalid' });
  t.same(await urls(), [equal!.url, failure!.url, unfetched!.url]);
  t.equal((await urls(false)).length, 4);
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(equal!.url)}?incomplete=true&hideDealBreakers=true`)).json(), { previous: null, next: encodeJobId(failure!.url) });
  await save(withThreshold(0.69));
  t.equal((await urls()).length, 4);
  await save({ ...prompt, context: 'Changed <Job>' });
  t.equal((await urls()).length, 3);
  t.match((await inject(app.handler, `/api/jobs/${encodeJobId(below!.url)}`)).json().judgments,
    [{ prompt: { id: prompt.id }, state: 'Stale', answer: { status: 'Answered', answers: { 7001: { noul: 0.69 } } } }]);
  await save({ ...prompt, context: 'Changed <Job>', questions: [{ ...noul, id: 7009, criteria: [] }] });
  t.equal((await urls()).length, 4);
  await save({ ...prompt, enabled: false });
  t.equal((await urls()).length, 4);
  await save(prompt);
  t.equal((await urls()).length, 3);
  const named = await save({ ...prompt, questions: [{ ...noul, displayName: 'Remote', criteria: [] }] });
  t.equal(named.statusCode, 200);
  t.equal(named.json().questions[0].displayName, 'Remote');
  t.equal((await inject(app.handler, '/api/prompts')).json()[0].questions[0].displayName, 'Remote');
  t.equal((await urls()).length, 3);
  t.match((await states()), { below: 'Answered', equal: 'Answered' });
  db.prepare('UPDATE job_pages SET description = ? WHERE url = ?').run('new evidence', below!.url);
  t.equal((await urls()).length, 3);
  t.equal(calls.length, 3);
  await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } });
  t.same(calls.slice(3).sort(), ['failure', 'new evidence']);
});

t.test('JEV batch rejects explicit Job lists using JEV batch terminology', async t => {
  const app = testApp(t);
  const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch',
    payload: { jobs: ['https://example.com/job'] } });
  t.equal(response.statusCode, 400);
  t.same(response.json(), { error: 'A JEV batch takes a Job group and the URLs it lists.' });
});

t.test('previews only starred Jobs when any exist, otherwise the examples, and judges nothing instead of substituting a sample', async t => {
  const calls: string[] = [];
  const app = testApp(t, {
    exampleJobs: () => [{ title: 'Example', company: 'Example Co', page: 'example body', url: 'https://example.com/example' }],
    jev: async ({ state }) => {
      calls.push(state);
      return { model: 'jev-test', answers: { 7001: { type: 'noul', noul: 0.9 } } };
    },
  });
  const [ok, errorPage, noPage, other] = ['ok', 'error', 'none', 'other'].map(name => `https://example.com/${name}`);
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [ok, errorPage, noPage, other].map(url => ({ url, title: url })) } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  for (const [url, status] of [[ok, 200], [other, 200]] as const) {
    db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(url, 'http', status, url, 'text/plain', 'job-pages/x', '2026-01-01', `${status} body`, 'selector'); checkPages(db);
  }
  const star = (url: string, starred: boolean) => setJobFlags(app, url, { starred });
  const picker = async () => (await inject(app.handler, '/api/judgment/preview-jobs')).json() as { group: string; jobs: { url: string }[] };
  await inject(app.handler, { method: 'PUT', url: savedUrl, payload: prompt });
  await setPipeline(app, { scoring: [prompt.id] });
  const preview = async (jobUrl: string) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: prompt.id } });
    return { statusCode: response.statusCode, json: () => response.statusCode === 200 ? response.json().results[0].outcome : response.json() };
  };

  t.same((await picker()).jobs.map(job => job.url), ['https://example.com/example']);
  t.equal((await preview(ok!)).statusCode, 404);
  await star(ok!, true);
  await star(errorPage!, true);
  db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(errorPage, 'http', 404, errorPage, 'text/plain', 'job-pages/x', '2026-01-01', '404 body', 'selector'); checkPages(db);
  await star(noPage!, true);
  const starred = await picker();
  t.equal(starred.group, 'starred');
  t.same(starred.jobs.map(job => job.url).sort(), [errorPage, noPage, ok].sort());
  t.equal((await preview('https://example.com/example')).statusCode, 404);
  t.equal((await preview(other!)).statusCode, 404);
  t.match((await preview(ok!)).json(), { status: 'Answered', state: '200 body' });
  t.same((await preview(errorPage!)).json(), { status: 'Invalid', reason: 'The Job has no usable description.' });
  t.same((await preview(noPage!)).json(), { status: 'Unchecked', reason: 'The Job has no checked description yet.' });
  t.same(calls, ['200 body']);
  for (const url of [ok!, errorPage!, noPage!]) await star(url, false);
  t.equal((await picker()).group, 'examples');
  t.equal((await preview(ok!)).statusCode, 404);
  t.match((await preview('https://example.com/example')).json(), { status: 'Answered', state: 'example body' });
});

t.test('opens hidden Jobs directly, keeps filtered neighbors coherent, and reads each Job state per Prompt in use', async t => {
  const calls: string[] = [];
  t.capture(console, 'error');
  const app = testApp(t, { jev: async ({ state }) => {
    calls.push(state);
    if (state === 'failure') throw new Error('private outbound error');
    return { model: 'jev-test', answers: { 7001: { type: 'noul', noul: state === 'below' ? 0.69 : 0.7 } } };
  } });
  const labels = ['a-equal', 'b-below', 'c-failure', 'd-unfetched', 'e-new'];
  const urls = labels.map(label => `https://example.com/${label}`);
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: urls.slice(0, 4).map((url, i) => ({ url, postedAt: `2026-01-0${6 - i}` })) } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  for (const [i, label] of labels.entries()) {
    if (label === 'd-unfetched' || label === 'e-new') continue;
    const body = label.split('-')[1];
    db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(urls[i], 'http', 200, urls[i], 'text/plain', 'job-pages/x', '2026-01-01', body!, 'selector'); checkPages(db);
  }
  await inject(app.handler, { method: 'PUT', url: savedUrl, payload: prompt });
  await setPipeline(app, { scoring: [prompt.id] });
  const detail = async (index: number, filtered = true) =>
    (await inject(app.handler, `/api/jobs/${encodeJobId(urls[index]!)}?incomplete=true${filtered ? '&hideDealBreakers=true' : ''}`)).json();
  t.same((await detail(1)).judgments.map((group: { state: string }) => group.state), ['Not judged']);
  for (const url of urls.slice(0, 4)) await setJobFlags(app, url, { starred: true });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } });
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: urls[4], postedAt: '2026-01-02' }] } });
  db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(urls[4], 'http', 200, urls[4], 'text/plain', 'job-pages/x', '2026-01-01', 'new', 'selector'); checkPages(db);
  t.equal(calls.length, 3);

  const hidden = await detail(1);
  t.equal(hidden.hidden, true);
  t.equal(hidden.job.url, urls[1]);
  t.equal(hidden.previous, encodeJobId(urls[0]!));
  t.equal(hidden.next, encodeJobId(urls[2]!));
  t.equal((await detail(1, false)).hidden, false);
  t.match(await detail(2), { previous: encodeJobId(urls[0]!), next: encodeJobId(urls[3]!), hidden: false });
  t.match(await detail(0), { previous: null, next: encodeJobId(urls[2]!) });
  t.equal((await inject(app.handler, `/api/jobs/${encodeJobId('https://example.com/unknown')}?hideDealBreakers=true`)).statusCode, 404);

  const state = async (index: number) => (await detail(index)).judgments[0];
  t.match(await state(0), { state: 'Answered', answer: { status: 'Answered', model: 'jev-test', answers: { 7001: { noul: 0.7 } } }, prompt: { id: prompt.id } });
  t.match(await state(1), { state: 'Answered', answer: { answers: { 7001: { noul: 0.69 } } } });
  t.match(await state(2), { state: 'Not judged', answer: null, evaluatedAt: null });
  t.match(await state(3), { state: 'Unchecked', answer: null, evaluatedAt: null });
  t.match(await detail(3), { job: { state: 'Unchecked', description: null } });
  t.match(await state(4), { state: 'Not judged', answer: null, evaluatedAt: null });

  await inject(app.handler, { method: 'PUT', url: savedUrl, payload: withThreshold(0.69) });
  t.match(await state(1), { state: 'Answered', answer: { answers: { 7001: { noul: 0.69 } } }, prompt: { questions: [{ threshold: 0.69 }] } });
  t.equal((await detail(1)).hidden, false);
  t.equal(calls.length, 3);
  const added = { ...noul, id: 7002, instructions: 'Is it senior?', dealBreaker: false, criteria: [] };
  await inject(app.handler, { method: 'PUT', url: savedUrl, payload: { ...prompt, questions: [...prompt.questions, added] } });
  const stale = await state(0);
  t.match(stale, { state: 'Stale', answer: { answers: { 7001: { noul: 0.7 } } }, prompt: { questions: [{ id: 7001 }, { id: 7002 }] } });
  t.notOk(7002 in stale.answer.answers);
  t.ok(Date.parse(stale.evaluatedAt));
  t.match(await state(2), { state: 'Not judged' });
  t.equal(calls.length, 3);
});

t.test('reads descriptions only from successful Job Pages, never from Intake', async t => {
  const calls: string[] = [];
  const app = testApp(t, { jev: async ({ state }) => {
    calls.push(state);
    return { model: 'jev-test', answers: { 7001: { type: 'noul', noul: 0.9 } } };
  } });
  const [page, intake, errorPage, blank] = ['page', 'intake', 'error', 'blank'].map(name => `https://example.com/${name}`);
  await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [page, intake, errorPage, blank].map(url => ({ url, title: url, description: `intake ${url.split('/').at(-1)}` })) } });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  for (const url of [page!, intake!, errorPage!, blank!]) await setJobFlags(app, url, { starred: true });
  for (const [url, status, description] of [[page, 200, '## page markdown'], [errorPage, 404, '## error page'], [blank, 200, '  ']] as const) {
    db.prepare('INSERT INTO job_pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(url, 'http', status, url, 'text/html', 'job-pages/x', '2026-01-01', description, 'selector'); checkPages(db);
  }
  await inject(app.handler, { method: 'PUT', url: savedUrl, payload: prompt });
  await setPipeline(app, { scoring: [prompt.id] });
  const preview = async (jobUrl: string) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl, promptId: prompt.id } });
    return { json: () => response.json().results[0].outcome };
  };
  t.match((await preview(page!)).json(), { status: 'Answered', state: '## page markdown' });
  t.same((await preview(intake!)).json(), { status: 'Unchecked', reason: 'The Job has no checked description yet.' });
  t.same((await preview(errorPage!)).json(), { status: 'Invalid', reason: 'The Job has no usable description.' });
  t.same((await preview(blank!)).json(), { status: 'Invalid', reason: 'The Job has no usable description.' });
  t.same(calls, ['## page markdown']);
  const detail = async (url: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url)}`)).json();
  t.match(await detail(page!), { job: { description: '## page markdown', state: null }, judgments: [{ state: 'Answered' }] });
  t.match(await detail(intake!), { job: { description: null, state: 'Unchecked' }, judgments: [{ state: 'Unchecked' }] });
  t.match(await detail(errorPage!), { job: { description: null, state: 'Invalid' }, judgments: [{ state: 'Invalid' }] });
  t.match(await detail(blank!), { job: { description: null, state: 'Invalid' }, judgments: [{ state: 'Invalid' }] });
  const body = (await inject(app.handler, '/api/jobs?view=starred&incomplete=true')).json();
  t.match(body.prompts, [{ id: prompt.id, questions: prompt.questions }]);
  const listed = body.jobs as { url: string; judgments: { state: string; prompt?: unknown }[] }[];
  t.ok(listed.every(job => job.judgments.every(judgment => judgment.prompt === undefined)), 'Prompt definitions are shared by all rows');
  const listedFor = (url: string) => listed.find(job => job.url === url)!.judgments;
  t.same([page, intake, errorPage, blank].map(url => listedFor(url!).map(group => group.state)),
    [['Answered'], ['Unchecked'], ['Invalid'], ['Invalid']]);
  t.match(listedFor(page!)[0], { answer: { answers: { 7001: { noul: 0.9 } } }, promptId: prompt.id });
  await setPipeline(app, { scoring: [] });
  t.match(await detail(errorPage!), { job: { state: 'Invalid', incomplete: false }, judgments: [] });
  t.match(await detail(intake!), { job: { state: 'Unchecked', incomplete: false }, judgments: [] });
  const defaultStarred = (await inject(app.handler, '/api/jobs?view=starred')).json().jobs;
  t.same(defaultStarred.map((job: { url: string }) => job.url), [intake, page]);
});
