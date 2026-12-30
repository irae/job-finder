import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft, Question } from '../../src/judgment/prompt.ts';
import { refreshEvidenceDigests } from '../../src/store/description.ts';
import { checkPages, inboxAgreement, setCandidateDocument, setJobFlags, setPipeline, testApp } from './helpers.ts';

const levels = (count: number) => Array.from({ length: count }, (_, i) => ({ id: i + 1, name: `Level ${i}`, description: '' }));
const rating = (id: number, count: number): Question =>
  ({ id, kind: 'score', instructions: `Rating ${id}`, yes: '', no: '', threshold: 0.5, dealBreaker: false, criteria: levels(count) });
const fit: PromptDraft = {
  id: 1, title: 'Fit', summary: '', context: 'fit <Job>', archived: false, enabled: true,
  questions: [rating(11, 3), { id: 12, kind: 'noul', instructions: 'Remote?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: true, criteria: [] },
    { id: 13, kind: 'noul', instructions: 'Qualified?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const pay: PromptDraft = {
  id: 2, title: 'Pay', summary: '', context: 'pay <Job>', archived: false, enabled: true,
  questions: [rating(21, 5), rating(22, 1)],
};

function jev({ state, questions }: JevInput) {
  if (state.includes('fail')) throw new Error('down');
  const values = Object.fromEntries(state.split(' ').slice(1).map(pair => pair.split('=')));
  const score = (score: number, count: number) =>
    ({ type: 'score', score, confidence: 1, legend: Object.fromEntries(levels(count).map((_, i) => [i, `Level ${i}`])), probabilities: Object.fromEntries(levels(count).map((_, i) => [i, 1 / count])) });
  const answers: Record<string, unknown> = state.startsWith('Synthesize')
    ? { 31: score(state.includes('Result: Level 4') ? 0 : 2, 3), 32: score(2, 5) }
    : state.startsWith('fit')
      ? { 11: score(Number(values.fit), 3), 12: { type: 'noul', noul: Number(values.remote ?? 0.9) }, 13: { type: 'noul', noul: Number(values.qualified ?? 0.9) } }
      : { 21: score(Number(values.pay), 5), 22: score(0, 1) };
  return Promise.resolve({ model: 'jev-test', answers: Object.fromEntries(Object.keys(questions).map(id => [id, answers[id]])) });
}

t.capture(console, 'error');
const app = testApp(t, { jev });
const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
t.teardown(() => db.close());
const url = (name: string) => `https://example.com/${name}`;
const pages: Record<string, [number, string] | null> = {
  top: [200, 'fit=2 pay=4'], mid: [200, 'fit=1 pay=2 remote=0.1'], low: [200, 'fit=0 pay=0'], stale: [200, 'fit=1 pay=4'],
  failing: [200, 'fail'], unfetched: null, invalid: [404, 'gone'], shelved: [404, 'gone'],
};
const posted: Record<string, string> = { top: '2026-01-02', mid: '2026-01-05', low: '2026-01-03', stale: '2026-01-01' };
await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: Object.keys(pages).map(name => ({ url: url(name), title: name, postedAt: posted[name] })) } });
for (const [name, page] of Object.entries(pages)) {
  if (name === 'invalid') await setJobFlags(app, url(name), { starred: true });
  if (page) { db.prepare(`INSERT INTO job_pages VALUES (?, 'http', ?, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector', NULL)`).run(url(name), page[0], url(name), page[1]); checkPages(db); }
}
const write = (name: string, flags: object) => inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url(name))}/flags`, payload: { ...flags } });
for (const prompt of [fit, pay]) await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
await setPipeline(app, { scoring: [fit.id, pay.id] });
for (const name of ['top', 'mid', 'low', 'stale', 'failing']) {
  await write(name, { starred: true });
  await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url(name), promptId: 'all' } });
  await write(name, { starred: false });
}
db.prepare(`UPDATE job_pages SET description = 'fit=0 pay=0 changed' WHERE url = ?`).run(url('stale'));
refreshEvidenceDigests(db, url('stale'));
for (const [name, seen, judged] of [['top', '2026-02-01', '2026-03-01'], ['mid', '2026-02-03', '2026-03-04'], ['low', '2026-02-03', '2026-03-02'], ['stale', '2026-02-02', null],
  ['failing', '2026-02-04', null], ['unfetched', '2026-02-05', null], ['invalid', '2026-02-06', null], ['shelved', '2026-02-07', null]] as const) {
  db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run(`${seen}T00:00:00.000Z`, url(name));
  if (judged) for (const table of ['judgments', 'judgment_facts']) {
    db.prepare(`UPDATE ${table} SET evaluated_at = ? WHERE url = ?`).run(`${judged}T00:00:00.000Z`, url(name));
  }
  db.prepare('UPDATE judgment_facts SET last_judged_at = evaluated_at WHERE url = ?').run(url(name));
}
for (const [promptId, judged] of [[1, '2026-03-03T00:00:00.000Z'], [2, '2026-03-05T00:00:00.000Z']] as const) {
  db.prepare('UPDATE judgments SET evaluated_at = ? WHERE url = ? AND prompt_id = ?').run(judged, url('stale'), promptId);
  db.prepare('UPDATE judgment_facts SET evaluated_at = ?, last_judged_at = ? WHERE url = ? AND prompt_id = ?').run(judged, judged, url('stale'), promptId);
}
for (const name of ['top', 'failing']) await setJobFlags(app, url(name), { starred: true });
await write('shelved', { archived: true });
await write('low', { archived: true });

type Listed = { title: string; finalScore: number | null; finalScoreStale: boolean; lastJudged: string | null; state: string | null; incomplete: boolean };
const jobs = async (query: string, target: { handler: typeof app.handler } = app) => {
  const response = await inject(target.handler, `/api/jobs?${query}`);
  t.equal(response.statusCode, 200, query);
  return response.json().jobs as Listed[];
};
const titles = async (query: string) => (await jobs(query)).map(job => job.title);
const filters = (value: object) => `questionFilters=${encodeURIComponent(JSON.stringify(value))}`;

t.test('without a Final Score Prompt, fallback averages usable Ratings from every Prompt in use and stays Stale', async t => {
  const byTitle = Object.fromEntries((await jobs('view=inbox&incomplete=true')).map(job => [job.title, job]));
  t.match(byTitle.top, { finalScore: 100, finalScoreStale: true, incomplete: false, state: null });
  t.match(byTitle.mid, { finalScore: 50, finalScoreStale: true });
  t.match(byTitle.stale, { finalScore: 75, finalScoreStale: true, incomplete: false });
  t.match(byTitle.failing, { finalScore: null, finalScoreStale: false, incomplete: true, state: null });
  t.match(byTitle.unfetched, { finalScore: null, incomplete: true, state: 'Unchecked' });
  t.match((await jobs('view=archived'))[0], { title: 'low', finalScore: 0 });
});

t.test('a Final Score keeps only usable Ratings and is null without one', async t => {
  const isolated = testApp(t, { jev });
  const target = 'https://example.com/only';
  await inject(isolated.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [{ url: target, title: 'only' }] } });
  const local = new DatabaseSync(join(isolated.dataDir, 'jobs.sqlite'));
  t.teardown(() => local.close());
  local.prepare(`INSERT INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', 'pay=3', 'selector', NULL)`).run(target, target); checkPages(local);
  const onlyOneLevel = { ...pay, questions: [rating(22, 1)] };
  await inject(isolated.handler, { method: 'PUT', url: '/api/prompts/2', payload: onlyOneLevel });
  await setPipeline(isolated, { scoring: [2] });
  await setJobFlags(isolated, target, { starred: true });
  await inject(isolated.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: target, promptId: 'all' } });
  t.match((await jobs('view=inbox', isolated))[0], { title: 'only', finalScore: null, incomplete: false });
});

t.test('toggles default off: Incomplete Jobs are hidden, Invalid Jobs stay out of Inbox, Unread and Archived', async t => {
  t.same(await titles('view=inbox'), ['top', 'stale', 'mid']);
  t.same(await titles('view=inbox&hideDealBreakers=true'), ['top', 'stale']);
  t.same(await titles('view=inbox&incomplete=true'), ['top', 'stale', 'mid', 'failing', 'unfetched']);
  t.same(await titles('view=unread&incomplete=true&hideDealBreakers=true'), ['top', 'stale', 'failing', 'unfetched']);
  t.same(await titles('view=archived'), ['low']);
  t.same(await titles('view=archived&incomplete=true'), ['low']);
  t.same(await titles('view=starred'), ['top']);
  t.equal((await inject(app.handler, '/api/jobs?view=inbox&sort=size')).statusCode, 400);
});

t.test('Question filters use in-use Yes / No answers, including Stale, and hide unanswered Jobs', async t => {
  t.same(await titles('view=inbox&incomplete=true'), ['top', 'stale', 'mid', 'failing', 'unfetched']);
  t.same(await titles(`view=inbox&incomplete=true&${filters({ '1:12': 'yes' })}`), ['top', 'stale']);
  t.same(await titles(`view=inbox&incomplete=true&${filters({ '1:12': 'no' })}`), ['mid']);
  t.same(await titles(`view=inbox&incomplete=true&${filters({ '1:12': 'no', '1:999': 'yes' })}`), ['mid']);
  t.same(await titles(`view=inbox&incomplete=true&${filters({ '1:12': 'yes', '1:13': 'yes' })}`), ['top', 'stale']);
  t.same(await titles(`view=inbox&incomplete=true&${filters({ '1:12': 'yes', '1:13': 'no' })}`), []);
  const counts = await inject(app.handler, `/api/jobs/counts?${filters({ '1:12': 'yes' })}`);
  t.equal(counts.json().inbox, 2);
  t.equal((await inject(app.handler, `/api/jobs?view=inbox&${filters({ '999:999': 'yes' })}`)).statusCode, 200);
});

t.test('Starred can show Invalid Jobs without counting them in the Inbox', async t => {
  const response = await inject(app.handler, '/api/jobs?view=starred&incomplete=true');
  t.equal(response.statusCode, 200);
  const { jobs, inbox, total } = response.json();
  t.same(jobs.map(({ title }: Listed) => title), ['top', 'failing', 'invalid']);
  t.match(jobs[2], { state: 'Invalid', incomplete: true, finalScore: null });
  t.same(total, 3);
  t.same(inbox, { total: 5, unread: 5, stale: 3, notScored: 2 });
});

t.test('sorts descending with nulls last, then by URL', async t => {
  t.same(await titles('view=inbox&incomplete=true&sort=rating'), ['top', 'stale', 'mid', 'failing', 'unfetched']);
  t.same(await titles('view=inbox&incomplete=true&sort=lastSeen'), ['unfetched', 'failing', 'mid', 'stale', 'top']);
  t.same(await titles('view=inbox&incomplete=true&sort=posted'), ['mid', 'top', 'stale', 'failing', 'unfetched']);
  const judged = await jobs('view=inbox&incomplete=true&sort=lastJudged');
  t.same(judged.map(job => [job.title, job.lastJudged]), [
    ['stale', '2026-03-05T00:00:00.000Z'], ['mid', '2026-03-04T00:00:00.000Z'], ['top', '2026-03-01T00:00:00.000Z'], ['failing', null], ['unfetched', null],
  ]);
  db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run('2026-02-05T00:00:00.000Z', url('failing'));
  t.same(await titles('view=inbox&incomplete=true&sort=lastSeen'), ['failing', 'unfetched', 'mid', 'stale', 'top']);
  db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run('2026-02-04T00:00:00.000Z', url('failing'));
});

t.test('Last judged ignores Prompts no longer in use', async t => {
  await setPipeline(app, { scoring: [fit.id] });
  t.match((await jobs('view=inbox')).find(job => job.title === 'stale'), { lastJudged: '2026-03-03T00:00:00.000Z', finalScore: 50 });
  await setPipeline(app, { scoring: [fit.id, pay.id] });
});

t.test('counts use each view\'s own toggles', async t => {
  const counts = async (query = '') => (await inject(app.handler, `/api/jobs/counts${query}`)).json();
  t.same(await counts(), { inbox: 3, unread: 3, starred: 1, started: 0, applied: 0, archived: 1 });
  t.same(await counts('?incomplete=inbox,starred&hideDealBreakers=inbox,unread'), { inbox: 4, unread: 2, starred: 3, started: 0, applied: 0, archived: 1 });
});

t.test('detail Next and Previous follow the view\'s toggles and sort', async t => {
  const detail = async (name: string, query: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}?${query}`)).json();
  t.match(await detail('stale', 'view=inbox'), { previous: encodeJobId(url('top')), next: encodeJobId(url('mid')), hidden: false, position: 2, total: 3, job: { finalScore: 75, finalScoreStale: true } });
  t.match(await detail('mid', 'view=inbox'), { next: null });
  t.match(await detail('mid', 'view=inbox&incomplete=true'), { next: encodeJobId(url('failing')) });
  t.match(await detail('top', 'view=inbox&sort=lastSeen'), { previous: encodeJobId(url('stale')), next: null });
  t.match(await detail('mid', 'view=inbox&hideDealBreakers=true'), { previous: encodeJobId(url('stale')), next: null, hidden: true, position: null, total: 2 });
  t.match(await detail('stale', `view=inbox&incomplete=true&${filters({ '1:12': 'yes' })}`), { previous: encodeJobId(url('top')), next: null, hidden: false, position: 2, total: 2 });
  t.match(await detail('mid', `view=inbox&incomplete=true&${filters({ '1:12': 'yes' })}`), { previous: encodeJobId(url('stale')), next: null, hidden: true, position: null, total: 2 });
  t.match(await detail('failing', 'view=inbox'), { previous: encodeJobId(url('mid')), next: null, hidden: true });
  t.match(await detail('invalid', 'view=starred&incomplete=true'), { previous: encodeJobId(url('failing')), next: null, hidden: false });
  t.match(await detail('invalid', 'view=inbox&incomplete=true'), { previous: null, next: null, hidden: true });
});

t.test('SHOW_ALL_JOBS_IN_ARCHIVE=1 lists every Job in Archived with its state, ignoring toggles', async t => {
  process.env.SHOW_ALL_JOBS_IN_ARCHIVE = '1';
  const debug = createApp(app.dataDir, { jev });
  delete process.env.SHOW_ALL_JOBS_IN_ARCHIVE;
  t.teardown(debug.close);
  const listed = await jobs('view=archived&hideDealBreakers=true', debug);
  t.same(listed.map(job => job.title), ['top', 'stale', 'mid', 'low', 'failing', 'invalid', 'shelved', 'unfetched']);
  t.match(listed.find(job => job.title === 'shelved'), { state: 'Invalid' });
  t.match(listed.find(job => job.title === 'unfetched'), { state: 'Unchecked' });
  t.equal((await inject(debug.handler, '/api/jobs/counts')).json().archived, 8);
  t.same(await titles('view=archived'), ['low']);
});


t.test('Rating sorts by the unrounded score and keeps the original scale when answers become Stale', async t => {
  const isolated = testApp(t, { jev });
  const jobsToRank = [{ name: 'a-lower', value: 3.99 }, { name: 'b-higher', value: 4 }];
  await inject(isolated.handler, {
    method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: jobsToRank.map(({ name }) => ({ url: url(name), title: name })) },
  });
  const db = new DatabaseSync(join(isolated.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  for (const { name, value } of jobsToRank) {
    db.prepare(`INSERT INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector', NULL)`)
      .run(url(name), url(name), `pay=${value}`); checkPages(db);
    await setJobFlags(isolated, url(name), { starred: true });
  }
  const save = (levels: number) => inject(isolated.handler, {
    method: 'PUT', url: '/api/prompts/2', payload: { ...pay, questions: [rating(21, levels)] },
  });
  t.equal((await save(5)).statusCode, 200);
  await setPipeline(isolated, { scoring: [2] });
  t.match((await inject(isolated.handler, { method: 'POST', url: '/api/judgment/starred-batch', payload: { promptId: 'all' } })).json(), { answered: 2 });
  for (const levels of [5, 3, 1]) {
    t.equal((await save(levels)).statusCode, 200);
    const result = await jobs('view=inbox', isolated);
    t.same(result.map(job => [job.title, job.finalScore, job.finalScoreStale]), [
      ['b-higher', 100, true], ['a-lower', 100, true],
    ]);
  }
});

t.test('the selected Final Score Prompt controls ranking; Not judged falls back without making Jobs Incomplete', async t => {
  const final = { ...pay, id: 3, title: 'Synthesis', context: 'Synthesize\n\n<Outlet>', enabled: false, questions: [rating(31, 3)] };
  const put = (url: string, payload: object) => inject(app.handler, { method: 'PUT', url, payload });
  const save = (questions = final.questions) => put('/api/prompts/3', { ...final, questions });
  const judge = (name: string) => inject(app.handler, { method: 'POST', url: '/api/judgment/preview',
    payload: { jobUrl: url(name), promptId: 3, group: 'best' },
  });
  const ranked = async () => (await jobs('view=inbox')).map(job => [job.title, job.finalScore, job.finalScoreStale, job.incomplete]);
  t.equal((await save()).statusCode, 200);
  await setPipeline(app, { scoring: [fit.id, pay.id], finalScore: 3 });
  t.same(await ranked(), [['top', 100, true, false], ['stale', 75, true, false], ['mid', 50, true, false]]);
  t.match((await inject(app.handler, '/api/jobs')).json(), { inbox: { stale: 3 }, result: { stale: 3 }, jobs: [
    { judgments: [{ state: 'Answered' }, { state: 'Answered' }, { state: 'Not judged', finalScore: true }] }, {}, {},
  ] });
  t.equal((await judge('top')).statusCode, 200);
  t.equal((await judge('mid')).statusCode, 200);
  t.same(await ranked(), [['mid', 100, false, false], ['stale', 75, true, false], ['top', 0, false, false]]);
  t.match((await inject(app.handler, '/api/jobs')).json(), { inbox: { stale: 1 }, result: { stale: 1 } });

  t.equal((await save([rating(31, 3), rating(32, 5)])).statusCode, 200);
  t.equal((await judge('top')).statusCode, 200);
  t.same(await ranked(), [['mid', 100, true, false], ['stale', 75, true, false], ['top', 25, false, false]]);
  t.equal((await save([rating(31, 5), rating(32, 5)])).statusCode, 200);
  const detail = await inject(app.handler, `/api/jobs/${encodeJobId(url('mid'))}?view=inbox`);
  t.match(detail.json(), { job: { finalScore: 100, finalScoreStale: true }, judgments: [
    {}, {}, { prompt: { id: 3 }, state: 'Stale', finalScore: true },
  ] });

  await setPipeline(app, { scoring: [], finalScore: 3 });
  t.match((await inject(app.handler, '/api/jobs?view=inbox')).json(), {
    inbox: { stale: 2, notScored: 5 }, result: { stale: 2, notScored: 5 },
  }, 'leftover Final Score Judgments count as Stale but not as answers from Prompts in use');
});

t.test('list, paging, counts and detail agree across sorts, views, toggles and filters, under edits and after a restart', async t => {
  const final = { ...pay, id: 3, title: 'Synthesis', context: 'Synthesize\n\n<Outlet>', enabled: false, questions: [rating(31, 3), rating(32, 5)] };
  const put = (path: string, payload: object) => inject(app.handler, { method: 'PUT', url: path, payload });
  await setPipeline(app, { scoring: [fit.id, pay.id], finalScore: 3 });
  const queries = [
    ...['inbox', 'unread', 'starred', 'started', 'applied', 'archived'].map(view => `view=${view}&incomplete=true`),
    ...['rating', 'lastSeen', 'posted', 'lastJudged'].flatMap(sort => [`sort=${sort}`, `sort=${sort}&incomplete=true&hideDealBreakers=true`]),
    `view=inbox&incomplete=true&${filters({ '1:12': 'yes' })}`, `view=inbox&incomplete=true&${filters({ '1:13': 'no' })}`,
    `view=archived&hideDealBreakers=true`,
  ];
  const agreeing = async (label: string) => {
    const bodies: string[] = [];
    for (const query of queries) {
      await inboxAgreement(app, query);
      bodies.push((await inject(app.handler, `/api/jobs?${query}`)).body);
    }
    t.pass(label);
    return bodies;
  };
  const stateOf = async (name: string) => (await inboxAgreement(app)).jobs.find(job => job.url === url(name));

  const jobData = () => ['jobs', 'judgments', 'judgment_facts', 'pipeline_attempts', 'pipeline_progress', 'jev_failures']
    .map(table => JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
  const untouched = jobData();
  await agreeing('with a Final Score answer on some Jobs');
  t.match(await stateOf('mid'), { finalScoreStale: true, judgments: [{ state: 'Answered' }, { state: 'Answered' }, { state: 'Stale', finalScore: true }] });

  t.equal((await put('/api/prompts/3', { ...final, context: 'Synthesize carefully\n\n<Outlet>' })).statusCode, 200);
  await agreeing('after a Final Score template edit');
  t.match(await stateOf('top'), { finalScoreStale: true, judgments: [{}, {}, { state: 'Stale', finalScore: true }] });
  t.equal((await put('/api/prompts/3', final)).statusCode, 200);
  t.match(await stateOf('top'), { finalScoreStale: false, judgments: [{}, {}, { state: 'Answered', finalScore: true }] });

  const remote = fit.questions[1]!;
  const edited = { ...fit, questions: [fit.questions[0]!, { ...remote, threshold: 0.95 }, fit.questions[2]!] };
  t.equal((await put('/api/prompts/1', edited)).statusCode, 200);
  t.same(await titles('view=inbox&hideDealBreakers=true'), [], 'a stricter Threshold reinterprets the saved probability locally');
  await agreeing('after an included Threshold edit');
  t.match(await stateOf('top'), { finalScoreStale: true, judgments: [{ state: 'Answered' }, { state: 'Answered' }, { state: 'Stale' }] });
  t.equal((await put('/api/prompts/1', { ...edited, questions: [fit.questions[0]!, { ...remote, threshold: 0.95, excludeFromFinalScore: true }, fit.questions[2]!] })).statusCode, 200);
  await agreeing('after excluding a Question from the Final Score');
  t.equal((await put('/api/prompts/1', fit)).statusCode, 200);
  t.match(await stateOf('top'), { finalScoreStale: false });

  const added = { ...pay, id: 4, title: 'Added', context: 'added <Job>', questions: [rating(41, 3)] };
  t.equal((await put('/api/prompts/4', added)).statusCode, 200);
  await setPipeline(app, { scoring: [fit.id, pay.id, added.id], finalScore: 3 });
  await setCandidateDocument(app, 'profile', 'Not read by these Prompts');
  await agreeing('after binding a Prompt with no answers');
  t.match(await stateOf('top'), { incomplete: true, judgments: [{ state: 'Answered' }, { state: 'Answered' }, { state: 'Not judged' }, {}] },
    'a newly required Prompt with no answer is Incomplete, not Stale');
  await setPipeline(app, { scoring: [fit.id, pay.id], finalScore: 3 });
  t.match(await stateOf('top'), { incomplete: false, finalScoreStale: false });
  t.same(jobData(), untouched, 'configuration edits and the reads after them write no Job or Judgment data');

  const before = await agreeing('before a restart');
  const restarted = createApp(app.dataDir, { jev });
  t.teardown(restarted.close);
  for (const [index, query] of queries.entries()) {
    t.equal((await inject(restarted.handler, `/api/jobs?${query}`)).body, before[index], `same response after a restart: ${query}`);
    await inboxAgreement(restarted, query);
  }
});
