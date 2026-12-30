// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { agentStatus, resetAgentStream } from '../../../ui/agent-stream.ts';
import { setJudgmentMode } from '../../../ui/judgment-mode.ts';
import { mountApp, stubFetch } from './helpers.ts';

beforeEach(() => { localStorage.clear(); setJudgmentMode('inbox'); localStorage.clear(); resetAgentStream(); });
afterEach(() => { resetAgentStream(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', displayName: 'Remote', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
const blocker = { ...question, id: 2, instructions: 'Visa offered?', displayName: 'Visa', dealBreaker: true };
const rating = (id: number, name: string) => ({
  ...question, id, kind: 'score' as const, instructions: `Rate ${name} fit`, displayName: name,
  criteria: [0, 1, 2].map(level => ({ id: id * 10 + level, name: `L${level}`, description: '' })),
});
const ratings = ['Seniority', 'Domain', 'Team', 'Pay', 'Growth'].map((name, index) => rating(11 + index, name));
const prompt = {
  id: 7, title: 'Fit', summary: '', context: '<Job>', questions: [question, blocker, ...ratings],
  archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
};
const score = (value: number) => ({ type: 'score' as const, score: value, confidence: 0.5, legend: { 0: 'L0', 1: 'L1', 2: 'L2' }, probabilities: { 0: 0.2, 1: 0.3, 2: 0.5 } });
const answers = {
  1: { type: 'noul', noul: 0.9 }, 2: { type: 'noul', noul: 0.1 },
  11: score(2), 12: score(1), 13: score(2), 14: score(0), 15: score(1),
};
const answered = { prompt, state: 'Answered', answer: { status: 'Answered', model: 'jev-test', answers }, evaluatedAt: '2026-01-02T00:00:00.000Z' };

const id = 'aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE';
const jobUrl = 'https://www.example.com/jobs/1';
const detail = (job: object, judgments: object[], extra: object = {}) => ({
  job: {
    id, url: jobUrl, title: 'Engineer', company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z',
    postedAt: null, starred: false, read: true, archived: false, applied: null, appliedAt: null, description: '## About\n\nBuild things', state: null,
    locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null,
    finalScore: null, finalScoreStale: false, ...job,
  },
  previous: null, next: null, hidden: false, position: 1, total: 1, judgments,
  debug: { description: null, intake: { result: null, judgment: null }, page: { result: null, judgment: null }, jobPage: null, finalScore: null },
  ...extra,
});

const open = (path = `/inbox/${id}`) => mountApp(path);

test('JobDetailPage heads the page with a View breadcrumb and a Company · Arrangement & Locations · Posted summary', async () => {
  stubFetch({ '/api/jobs/': detail({ company: 'Acme', remote: true, locations: ['Lisbon'], postedAt: '2026-01-05T00:00:00.000Z' }, []) });
  const { wrapper } = await open('/starred/' + id);
  expect(wrapper.find('.back-link').exists()).toBe(false);
  expect(wrapper.find('h1 a.crumb').text()).toBe('Starred');
  expect(wrapper.find('h1 a.crumb').attributes('href')).toBe('/starred');
  expect(wrapper.find('h1').text()).toBe('Starred / Engineer');
  expect(wrapper.find('.page-header .summary').text()).toBe('Acme · Remote · Lisbon · Posted Jan 5, 2026');
});

test('JobDetailPage shows an Apply Blocker pill with its reason even when the Job is Unchecked', async () => {
  stubFetch({ '/api/jobs/': detail({ applyBlocker: 'candidate-ineligible', applyBlockerReason: 'Work authorization' }, []) });
  const { wrapper } = await open(`/archived/${id}`);
  expect(wrapper.find('.judgment-panel .elig').text()).toBe('Ineligible');
  expect(wrapper.find('.judgment-panel .elig').attributes('title')).toBe('Work authorization');
});

test('JobDetailPage shows Closed with its reason and date, keeps Apply enabled, and has no re-check action', async () => {
  stubFetch({ '/api/jobs/': detail({ starred: true, closed: true, closedReason: 'agent:job-closed', closedAt: '2026-01-05T00:00:00.000Z', state: 'Unchecked' }, []) });
  const { wrapper } = await open(`/starred/${id}`);
  expect(wrapper.get('.judgment-panel .closed-tag').text()).toBe('Closed');
  expect(wrapper.get('.judgment-panel .closed-tag').attributes('title')).toBe('Close reason: agent:job-closed');
  expect(wrapper.get('.detail-facts').text()).toContain('ClosedJan 5, 2026 · agent:job-closed');
  expect(wrapper.text()).not.toContain('Unchecked');
  expect(wrapper.get('button.btn-apply').attributes('disabled')).toBeUndefined();
  expect(wrapper.findAll('button').some(button => /re-?check/i.test(button.text()))).toBe(false);
});

test('JobDetailPage dates an updated Description', async () => {
  stubFetch({ '/api/jobs/': detail({ descriptionUpdatedAt: '2026-03-07T10:00:00.000Z' }, []) });
  const { wrapper } = await open();
  expect(wrapper.get('.judgment-panel .updated-tag').text()).toBe('Updated Mar 7, 2026');
  expect(wrapper.get('.judgment-panel .updated-tag time').attributes('datetime')).toBe('2026-03-07T10:00:00.000Z');
  wrapper.unmount();
  stubFetch({ '/api/jobs/': detail({ descriptionUpdatedAt: null }, []) });
  expect((await open()).wrapper.find('.updated-tag').exists()).toBe(false);
});

test('JobDetailPage drops the Closed indicator after Apply, Mark applied and Restore', async () => {
  for (const button of ['button.btn-apply', 'button[aria-label="Mark applied Engineer"]', 'button[aria-label="Restore Engineer"]']) {
    let detailLoads = 0;
    stubFetch({
      '/api/jobs/': () => detail(detailLoads++ === 0 ? { archived: true, closed: true, closedReason: 'http-404' } : { closed: false }, []),
      [`/api/jobs/${id}/apply`]: { dispatched: true, applied: 'apply-clicked' },
      [`/api/jobs/${id}/flags`]: { starred: false, read: true, archived: false, applied: null, closed: false },
      '/api/jobs/counts': {},
    });
    const { wrapper } = await open(`/archived/${id}`);
    expect(wrapper.find('.closed-tag').exists()).toBe(true);
    await wrapper.get(button).trigger('click');
    await flushPromises();
    expect(wrapper.find('.closed-tag').exists()).toBe(false);
    wrapper.unmount();
    localStorage.clear();
    resetAgentStream();
  }
});

test('JobDetailPage reflects server-cleared Apply Blockers after Apply and Mark applied', async () => {
  for (const action of ['apply', 'mark-applied'] as const) {
    let detailLoads = 0;
    const calls = stubFetch({
      '/api/jobs/': () => detailLoads++ === 0
        ? detail({ archived: true, applyBlocker: 'job-not-found', applyBlockerReason: 'Gone' }, [])
        : detail({ applied: action === 'apply' ? 'apply-clicked' : 'user-confirmed' }, []),
      [`/api/jobs/${id}/apply`]: { dispatched: true, applied: 'apply-clicked' },
      [`/api/jobs/${id}/flags`]: { starred: false, read: true, archived: false, applied: 'user-confirmed' },
      '/api/jobs/counts': {},
    });
    const { wrapper } = await open(`/archived/${id}`);
    expect(wrapper.find('.judgment-panel .elig').text()).toBe('Not found');
    if (action === 'apply') await wrapper.get('button.btn-apply').trigger('click');
    else await wrapper.get('button[aria-label="Mark applied Engineer"]').trigger('click');
    await flushPromises();
    expect(calls.filter(call => call.url.startsWith('/api/jobs/')).length).toBeGreaterThan(2);
    expect(wrapper.find('.judgment-panel .elig').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Archived ·');
    expect(wrapper.text()).toContain(action === 'apply' ? 'Started' : 'Applied');
  }
});

test('JobDetailPage action bar has the primary posting link, triage buttons, X of Y and Previous / Next', async () => {
  const calls = stubFetch({
    '/api/jobs/': detail({ read: false }, [], { previous: 'prev1', next: 'next1', position: 3, total: 12 }),
    [`/api/jobs/${id}/flags`]: { starred: false, read: true, archived: false },
    '/api/jobs/counts': {},
  });
  const { wrapper } = await open();
  const bar = wrapper.find('.detail-actions');
  const primary = bar.find('a.btn-primary');
  expect(primary.text()).toContain('Open original posting');
  expect(primary.attributes('href')).toBe(jobUrl);
  expect(primary.find('svg.ico').exists()).toBe(true);
  expect(bar.find('button.btn-apply').text()).toBe('Apply');
  expect(bar.findAll('button.act').map(button => button.text())).toEqual(['Star', 'Mark unread', 'Archive', 'Mark applied']);
  expect(bar.findAll('button.act svg.ico')).toHaveLength(4);
  expect(bar.find('.spacer').exists()).toBe(true);
  expect(bar.find('.pos.num').text()).toBe('3 of 12');
  const navigation = bar.findAll('a.act');
  expect(navigation.map(link => link.text())).toEqual(['Previous', 'Next']);
  expect(navigation.map(link => link.attributes('href'))).toEqual(['/inbox/prev1', '/inbox/next1']);
  expect(calls.some(call => call.url.endsWith('/flags') && call.init?.body === JSON.stringify({ read: true }))).toBe(true);

  primary.element.addEventListener('click', event => event.preventDefault());
  await primary.trigger('click');
  await flushPromises();
  expect(calls.filter(call => call.url.endsWith('/flags') && call.init?.body === JSON.stringify({ read: true })).length).toBeGreaterThan(1);
});

test('JobDetailPage refreshes sidebar counts when navigating to another read Job', async () => {
  let inbox = 2;
  stubFetch({
    '/api/jobs/': detail({}, [], { next: 'next1' }),
    '/api/jobs/next1': detail({ id: 'next1', title: 'Next Engineer' }, []),
    '/api/jobs/counts': () => ({ inbox }),
  });
  const { wrapper } = await open();
  const count = () => wrapper.get('a[href="/inbox"] .nav-count').text();
  expect(count()).toBe('2');
  inbox = 3;
  await wrapper.get('a[href="/inbox/next1"]').trigger('click');
  await flushPromises();
  expect(wrapper.get('h1').text()).toContain('Next Engineer');
  expect(count()).toBe('3');
});

test('JobDetailPage disables Previous / Next at the ends and shows the Opened directly note instead of X of Y for a hidden Job', async () => {
  stubFetch({ '/api/jobs/': detail({}, [], { hidden: true, position: null, total: 3 }) });
  const { wrapper } = await open();
  expect(wrapper.find('.pos').exists()).toBe(false);
  expect(wrapper.find('.hidden-note').text()).toBe('Not in this view’s list with its current filters. Opened directly.');
  expect(wrapper.findAll('.detail-actions span.act[aria-disabled="true"]').map(span => span.text())).toEqual(['Previous', 'Next']);
});

test('JobDetailPage Judgment panel shows the Final Score and Inbox-like tags beside every saved Rating gauge', async () => {
  stubFetch({ '/api/jobs/': detail({ finalScore: 84 }, [answered]) });
  const { wrapper } = await open();
  const panels = wrapper.findAll('section.panel > h2').map(heading => heading.text());
  expect(panels).toEqual(['judgment', 'job', 'description · from the Job Page']);
  const head = wrapper.find('.judgment-head');
  expect(head.find('.final .n').text()).toBe('84');
  expect(head.find('.final .of').text()).toBe('/100');
  expect(head.find('.final-label').text()).toBe('Final Score');
  expect(head.findAll('.seg button').map(button => button.text())).toEqual(['Inbox-like', 'Detailed', 'Debug']);
  const summary = wrapper.find('.judgment-summary');
  expect(summary.find('.deal-strip').text()).toContain('deal breaker');
  expect(summary.findAll('.gauge')).toHaveLength(5);
  expect(summary.find('.gauge-note').exists()).toBe(false);
  expect(wrapper.find('table.debug').exists()).toBe(false);
});

const synthesis = {
  ...answered, finalScore: true,
  prompt: { ...prompt, id: 8, title: 'Synthesis', enabled: false, context: '<Outlet>', questions: [rating(21, 'Overall fit'), rating(22, 'Overall pay')] },
  answer: { ...answered.answer, answers: { 21: score(1), 22: score(2) } },
};
const checkPrompt = { ...prompt, id: 9, title: 'Usable posting', enabled: false, questions: [{ ...question, id: 31, instructions: 'Is this a usable job posting?', displayName: 'Usable' }] };
const check = (noul: number) => ({ prompt: checkPrompt, state: 'Answered', answer: { status: 'Answered', model: 'jev-test', answers: { 31: { type: 'noul', noul } } }, evaluatedAt: '2026-01-03T00:00:00.000Z' });
const debug = (extra: object = {}) => ({
  description: 'page',
  intake: { result: 'failed', judgment: check(0.2) },
  page: { result: 'passed', judgment: check(0.8) },
  jobPage: { status: 200, fetchedAt: '2026-01-04T10:00:00.000Z' },
  finalScore: synthesis,
  ...extra,
});

test('the Final Score Prompt owns the primary score; Detailed shows In use Prompts only', async () => {
  stubFetch({ '/api/jobs/': detail({ finalScore: 75 }, [answered, synthesis], { debug: debug() }) });
  const { wrapper } = await open();
  expect(wrapper.get('.judgment-head .final .n').text()).toBe('75');
  expect(wrapper.get('.judgment-head .score-bar > span').attributes('style')).toBe('width: 75%;');
  expect(wrapper.findAll('.judgment-summary .gauge')).toHaveLength(5);
  expect(wrapper.get('.judgment-summary').text()).not.toMatch(/Overall fit|Overall pay|Synthesis/);
  await wrapper.get('.seg [data-mode=detailed]').trigger('click');
  const rows = wrapper.findAll('table.debug tbody tr');
  expect(rows).toHaveLength(7);
  expect(rows[0]!.get('.prompt').text()).toBe('Fit · Yes / No');
  expect(wrapper.text()).not.toMatch(/Synthesis/);
  expect(wrapper.find('.is-final-score').exists()).toBe(false);
});

test('Debug mode shows the per-source results, the Description source, the Job Page fetch, both checks and the Final Score Judgment', async () => {
  stubFetch({ '/api/jobs/': detail({ finalScore: 75 }, [answered, synthesis], { debug: debug() }) });
  const { wrapper } = await open();
  expect(wrapper.findAll('.seg button').map(button => button.text())).toEqual(['Inbox-like', 'Detailed', 'Debug']);
  await wrapper.get('.seg [data-mode=debug]').trigger('click');
  expect(localStorage.getItem('judgment-mode')).toBe('debug');
  const facts = wrapper.get('.pipeline-debug dl').text();
  expect(facts).toContain('DescriptionJob Page');
  expect(facts).toContain('Intake descriptionfailed');
  expect(facts).toContain('Job Pagepassed');
  expect(facts).toContain('HTTP 200');
  const sections = wrapper.findAll('.pipeline-debug section');
  expect(sections.map(section => section.get('h3').text())).toEqual(['Intake description check', 'Job Page check', 'Final Score Prompt']);
  expect(sections[0]!.get('.result-line').text()).toBe('Result: no');
  expect(sections[1]!.get('.result-line').text()).toBe('Result: yes');
  expect(sections[2]!.findAll('tbody tr').map(row => row.get('.prompt').text())).toEqual(['Synthesis · Rating', 'Synthesis · Rating']);
  expect(wrapper.find('.judgment-summary').exists()).toBe(false);
  expect(wrapper.findAll('table.debug tbody tr')).toHaveLength(11);
});

test('Debug shows the last live check even when there is no cached Job Page', async () => {
  stubFetch({ '/api/jobs/': detail({ closed: true, state: 'Unchecked', archived: true }, [], { debug: debug({
    description: null, jobPage: null, lastCheck: { at: '2026-01-06T12:34:00.000Z', outcome: 'closed:http-410',
      inconclusiveCount: 0, streakStartedAt: '2026-01-04T10:00:00.000Z', final: true },
  }) }) });
  const { wrapper } = await open(`/archived/${id}`);
  await wrapper.get('.seg [data-mode=debug]').trigger('click');
  const facts = wrapper.get('.pipeline-debug dl').text();
  expect(facts).toContain('No fetch recorded');
  expect(facts).toContain('Last live checkclosed:http-410 · Jan 6, 2026 12:34:00 UTC');
  expect(facts).toContain('Inconclusive checks0');
  expect(facts).toContain('Current streakClosed since Jan 4, 2026 10:00:00 UTC');
  expect(facts).toContain('Finalyes');
});

test('Debug shows an Inconclusive streak that is not final yet, and no streak once it is reset', async () => {
  const lastCheck = { at: '2026-01-06T12:34:00.000Z', outcome: 'inconclusive:http-5xx', inconclusiveCount: 2, streakStartedAt: '2026-01-05T10:00:00.000Z', final: false };
  stubFetch({ '/api/jobs/': detail({}, [], { debug: debug({ lastCheck }) }) });
  const { wrapper } = await open();
  await wrapper.get('.seg [data-mode=debug]').trigger('click');
  const facts = wrapper.get('.pipeline-debug dl').text();
  expect(facts).toContain('Inconclusive checks2');
  expect(facts).toContain('Current streakInconclusive since Jan 5, 2026 10:00:00 UTC');
  expect(facts).toContain('Finalno');
  stubFetch({ '/api/jobs/': detail({}, [], { debug: debug({ lastCheck: { ...lastCheck, outcome: 'open', inconclusiveCount: 0, streakStartedAt: null } }) }) });
  const reset = (await open()).wrapper;
  expect(reset.get('.pipeline-debug dl').text()).toContain('Current streak—');
});

test('Debug renders saved Pipeline step and array-member outcomes directly', async () => {
  stubFetch({ '/api/jobs/': detail({ finalScore: 75 }, [answered], { debug: debug({
    pipelineAttempt: { startedAt: '2026-01-04T10:00:00.000Z', finishedAt: '2026-01-04T10:01:00.000Z', stopped: true, outcomes: {
      score: { status: 'error', reason: 'JEV unavailable', members: [
        { promptId: 2, status: 'finished', reused: true },
        { promptId: 3, status: 'error', reason: 'JEV unavailable' },
      ] },
      final: { status: 'skipped' },
    } },
  }) }) });
  const { wrapper } = await open();
  await wrapper.get('.seg [data-mode=debug]').trigger('click');
  const panel = wrapper.get('.pipeline-debug');
  expect(panel.text()).toContain('score · error · JEV unavailable');
  expect(panel.text()).toContain('Prompt #2 · finished · reused');
  expect(panel.text()).toContain('Prompt #3 · error · JEV unavailable');
  expect(panel.text()).toContain('final · skipped');
  expect(panel.text()).toContain('Stopped by a Deal breaker; remains excluded until a complete non-stop attempt.');
});

test('Debug mode is available on Invalid Jobs without saved Description Check Judgments', async () => {
  stubFetch({ '/api/jobs/': detail({ state: 'Invalid', description: null }, [], { debug: debug({
    description: null,
    intake: { result: 'failed', judgment: null },
    page: { result: 'failed', judgment: null },
    jobPage: { status: 404, fetchedAt: '2026-01-04T10:00:00.000Z' },
    finalScore: null,
  }) }) });
  const { wrapper } = await open();
  await wrapper.get('.seg [data-mode=debug]').trigger('click');
  const facts = wrapper.get('.pipeline-debug dl').text();
  expect(facts).toContain('DescriptionInvalid');
  expect(facts).toContain('Intake descriptionfailed');
  expect(facts).not.toContain('migrated, not checked');
  expect(facts).toContain('HTTP 404');
  expect(wrapper.findAll('.pipeline-debug section h3').map(heading => heading.text())).toEqual([]);
  expect(wrapper.get('.pipeline-debug').text()).toContain('No Description Check Judgments');
  expect(wrapper.find('.judgment-unusable').text()).toContain('Invalid ·');
  expect(wrapper.find('table.debug').exists()).toBe(false);
});

test('Debug shows a Description Check failure and a Prompt row shows the last JEV failure', async () => {
  const failure = { failedAt: '2026-01-04T10:00:00.000Z', errorKind: 'http', httpStatus: 500, reason: 'JEV returned HTTP 500.' };
  stubFetch({ '/api/jobs/': detail({ finalScore: null }, [{ ...answered, state: 'Not judged', answer: null, evaluatedAt: null, lastFailure: failure }], { debug: debug({
    description: null,
    intake: { result: null, judgment: null, failure },
    page: { result: 'failed', judgment: null },
    finalScore: null,
  }) }) });
  const { wrapper } = await open();
  await wrapper.get('.seg [data-mode=debug]').trigger('click');
  expect(wrapper.get('.pipeline-debug').text()).toContain('JEV returned HTTP 500.');
  expect(wrapper.get('.pipeline-debug').text()).toContain('Jan 4, 2026 10:00:00 UTC');
  expect(wrapper.get('.debug-meta').text()).toContain('JEV returned HTTP 500.');
  expect(wrapper.get('.debug-meta').text()).toContain('Jan 4, 2026 10:00:00 UTC');
});

test('JobDetailPage Detailed mode shows the debug table and is remembered', async () => {
  stubFetch({ '/api/jobs/': detail({ finalScore: 84 }, [answered]) });
  const { wrapper } = await open();
  await wrapper.find('.seg [data-mode=detailed]').trigger('click');
  expect(wrapper.find('.judgment-summary').exists()).toBe(false);
  expect(wrapper.findAll('table.debug tbody tr')).toHaveLength(7);
  expect(wrapper.find('.debug-meta').text()).toContain('Fit · Answered');
  expect(localStorage.getItem('judgment-mode')).toBe('detailed');
});

test('JobDetailPage labels a Final Score with no answers and a Stale one', async () => {
  stubFetch({ '/api/jobs/': detail({}, [answered]) });
  const none = await open();
  expect(none.wrapper.find('.judgment-head .final-label').text()).toBe('No Final Score');
  expect(none.wrapper.find('.judgment-head .final').exists()).toBe(false);

  stubFetch({ '/api/jobs/': detail({ finalScore: 70, finalScoreStale: true }, [{ ...answered, state: 'Stale' }]) });
  const stale = await open();
  expect(stale.wrapper.find('.judgment-head .final-label').text()).toBe('Final Score · Stale');
  expect(stale.wrapper.find('.judgment-head .final').classes()).toContain('is-stale');
});

test('JobDetailPage refreshes a Stale Final Score through Click-to-judge, then reloads the Job', async () => {
  let judged = false;
  const calls = stubFetch({
    [`/api/jobs/${id}/judge`]: () => { judged = true; return { judged: 1 }; },
    '/api/jobs/counts': {},
    '/api/jobs/': () => judged
      ? detail({ finalScore: 90 }, [answered])
      : detail({ finalScore: 70, finalScoreStale: true }, [{ ...answered, state: 'Stale' }]),
  });
  const { wrapper } = await open();
  const refresh = wrapper.get('button.score-refresh');
  expect(refresh.attributes('aria-label')).toBe('Refresh Stale score 70');
  await refresh.trigger('click');
  const post = calls.find(call => call.url === `/api/jobs/${id}/judge`)!;
  expect(post.init?.method).toBe('POST');
  expect(JSON.parse(post.init!.body as string)).toEqual({ mode: 'stale' });
  await flushPromises();
  expect(wrapper.find('button.score-refresh').exists()).toBe(false);
  expect(wrapper.find('.judgment-head .final .n').text()).toBe('90');
  expect(wrapper.find('.judgment-head .final-label').text()).toBe('Final Score');
});

test('JobDetailPage refreshes Stale answers even without a Final Score', async () => {
  const remoteOnly = { ...answered, prompt: { ...prompt, questions: [question] },
    answer: { ...answered.answer, answers: { 1: answers[1] } } };
  let judged = false;
  const calls = stubFetch({
    [`/api/jobs/${id}/judge`]: () => { judged = true; return { evaluated: 1 }; },
    '/api/jobs/': () => detail({}, [{ ...remoteOnly, state: judged ? 'Answered' : 'Stale' }]),
  });
  const { wrapper } = await open();
  const refresh = wrapper.get('button[aria-label="Refresh Stale answers"]');
  expect(refresh.get('.n').text()).toBe('–');
  expect(refresh.text()).toContain('Stale');
  await refresh.trigger('click');
  await flushPromises();
  expect(calls.find(call => call.url === `/api/jobs/${id}/judge`)?.init?.body).toBe(JSON.stringify({ mode: 'stale' }));
  expect(wrapper.find('button.score-refresh').exists()).toBe(false);
  expect(wrapper.get('.final-label').text()).toBe('No Final Score');
});

test('JobDetailPage shows an inline spinner while refreshing and ignores a second click', async () => {
  let release: (value: unknown) => void = () => {};
  const calls = stubFetch({
    [`/api/jobs/${id}/judge`]: () => new Promise(resolve => { release = resolve; }),
    '/api/jobs/counts': {},
    '/api/jobs/': detail({ finalScore: 70, finalScoreStale: true }, [{ ...answered, state: 'Stale' }]),
  });
  const { wrapper } = await open();
  await wrapper.get('button.score-refresh').trigger('click');
  expect(wrapper.find('button.score-refresh').exists()).toBe(false);
  expect(wrapper.find('.score-judging').text()).toContain('Refreshing…');
  release({ judged: 1 });
  await flushPromises();
  expect(calls.filter(call => call.url.endsWith('/judge'))).toHaveLength(1);
});

test('JobDetailPage judges a Not judged Job from its tag and reports a failure in a toast, leaving the page unchanged', async () => {
  const calls = stubFetch({
    [`/api/jobs/${id}/judge`]: () => new Response(JSON.stringify({ error: 'JEV is down' }), { status: 502 }),
    '/api/jobs/': detail({}, [{ prompt, state: 'Not judged', answer: null, evaluatedAt: null }]),
  });
  const { wrapper } = await open();
  const button = wrapper.get('.judgment-summary button.tag-judge');
  expect(button.text()).toBe('Not judged');
  await button.trigger('click');
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.url.endsWith('/judge'))!.init!.body as string)).toEqual({ mode: 'missing' });
  expect(wrapper.get('.toast .msg').text()).toContain('JEV is down');
  expect(wrapper.find('button.tag-judge').exists()).toBe(true);
  expect(wrapper.find('.judge-loader').exists()).toBe(false);
});

test('JobDetailPage says in one line when a Job is Unchecked or Invalid and keeps the mode switch for Debug', async () => {
  for (const [state, text] of [['Unchecked', 'Unchecked · '], ['Invalid', 'Invalid · ']] as const) {
    stubFetch({ '/api/jobs/': detail({ state, description: null }, [{ prompt, state, answer: null, evaluatedAt: null }]) });
    const { wrapper } = await open(`/starred/${id}`);
    expect(wrapper.find('.judgment-unusable').text()).toContain(text);
    expect(wrapper.find('.judgment-head .seg [data-mode=debug]').exists()).toBe(true);
    expect(wrapper.find('.gauge').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Is it remote?');
  }
});

test('JobDetailPage explains when no Prompts are in use and keeps the mode switch for Debug', async () => {
  stubFetch({ '/api/jobs/': detail({}, []) });
  const { wrapper } = await open();
  expect(wrapper.find('.judgment-unusable').text()).toContain('No Prompts are in use');
  expect(wrapper.find('.judgment-head .seg [data-mode=debug]').exists()).toBe(true);
});

test('JobDetailPage renders the description in the sans face under its panel title', async () => {
  stubFetch({ '/api/jobs/': detail({}, []) });
  const { wrapper } = await open();
  expect(wrapper.find('.detail-description .description-text h2').text()).toBe('About');
});

test('JobDetailPage facts panel lists the compact facts with Triage and a Posting link that marks Read', async () => {
  const calls = stubFetch({
    '/api/jobs/': detail({
      starred: true, archived: true, postedAt: '2026-01-05T00:00:00.000Z', hybrid: true, locations: ['Lisbon'],
      salary: { min: 100, max: 200, currency: 'EUR', period: 'year', estimated: false }, minYearsExp: 3, maxYearsExp: null, read: false,
    }, []),
    [`/api/jobs/${id}/flags`]: { starred: true, read: true, archived: true },
    '/api/jobs/counts': {},
  });
  const { wrapper } = await open();
  const facts = Object.fromEntries(wrapper.findAll('.detail-facts dt').map(dt => [dt.text(), dt.element.nextElementSibling!.textContent!.trim()]));
  expect(facts).toEqual({
    Company: 'Example', 'Date posted': 'Jan 5, 2026', 'Last seen': 'Jan 1, 2026', Location: 'Hybrid · Lisbon',
    Salary: '100–200 EUR per year', Experience: '3+ years', Triage: 'Read · Starred · Archived', Posting: 'example.com  (opens in a new tab)',
  });
  const link = wrapper.get('.detail-facts a.posting-link');
  expect(link.attributes('href')).toBe(jobUrl);
  expect(link.find('svg.ico').exists()).toBe(true);
  const before = calls.filter(call => call.url.endsWith('/flags')).length;
  link.element.addEventListener('click', event => event.preventDefault());
  await link.trigger('click');
  await flushPromises();
  expect(calls.filter(call => call.url.endsWith('/flags')).length).toBeGreaterThan(before);
});

test('JobDetailPage facts show Unread for an unread Job and skip empty facts', async () => {
  stubFetch({ '/api/jobs/': detail({ read: false, company: null }, []), [`/api/jobs/${id}/flags`]: { starred: false, read: false, archived: false, applied: null } });
  const { wrapper } = await open();
  const labels = wrapper.findAll('.detail-facts dt').map(dt => dt.text());
  expect(labels).toEqual(['Last seen', 'Triage', 'Posting']);
});

test('JobDetailPage Apply while disconnected mints a pairing token and opens the inline panel with both copyable prompts without navigating', async () => {
  const token = 'a'.repeat(64);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const calls = stubFetch({
    '/api/jobs/': detail({}, []),
    '/api/jobs/counts': {},
    [`/api/jobs/${id}/apply`]: { ok: true, dispatched: false, applied: 'apply-clicked' },
    '/api/agent/pairing-token': { pairingToken: token, expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() },
  });
  const { wrapper, router } = await open();
  const initialPath = router.currentRoute.value.path;

  await wrapper.get('button.btn-apply').trigger('click');
  await flushPromises();

  expect(router.currentRoute.value.path).toBe(initialPath);
  expect(calls.some(call => call.url === `/api/jobs/${id}/apply` && call.init?.method === 'POST')).toBe(true);
  expect(calls.some(call => call.url === '/api/agent/pairing-token' && call.init?.method === 'POST')).toBe(true);
  expect(wrapper.get('button.btn-apply').classes()).not.toContain('is-sent');
  expect(wrapper.get('button.btn-apply').text()).not.toContain('Sent');
  expect(wrapper.find('.detail-facts').text()).toContain('Started');

  const panel = wrapper.get('section.apply-panel');
  const actionsEl = wrapper.get('.detail-actions').element;
  const judgmentEl = wrapper.get('section.judgment-panel').element;
  expect(Boolean(actionsEl.compareDocumentPosition(panel.element) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(Boolean(panel.element.compareDocumentPosition(judgmentEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

  const tabs = panel.findAll('.seg[role="tablist"] button[role="tab"]');
  expect(tabs.map(tab => tab.text())).toEqual(["Don't install skill", 'Install skill']);
  expect(tabs[0]!.attributes('aria-selected')).toBe('true');

  const noSkillPrompt = panel.get('[role="tabpanel"][data-prompt="no-skill"] pre').text();
  expect(noSkillPrompt).toContain(window.location.origin);
  expect(noSkillPrompt).toContain(token);
  expect(noSkillPrompt).toContain('/api/agent/pair');
  expect(noSkillPrompt).toContain('/api/agent/pending');
  expect(noSkillPrompt).toContain('/ack');
  expect(noSkillPrompt).toContain('/answers');
  expect(noSkillPrompt).toContain('/api/agent/candidate-files');
  expect(noSkillPrompt).toContain('/apply-proof');
  expect(noSkillPrompt).toContain('every non-sensitive field present across all steps and frames');
  expect(noSkillPrompt).toContain('same capture as answers first');
  expect(noSkillPrompt).not.toContain('"fields":{}');

  await panel.get('button.copy-prompt').trigger('click');
  await flushPromises();
  expect(writeText).toHaveBeenCalledWith(noSkillPrompt);
  expect(panel.get('button.copy-prompt').text()).toBe('Copied');

  await tabs[1]!.trigger('click');
  const skillPrompt = panel.get('[role="tabpanel"][data-prompt="skill"] pre').text();
  expect(skillPrompt).toContain(window.location.origin);
  expect(skillPrompt).toContain(token);
  expect(skillPrompt).toContain('/api/agent/skill');
  expect(skillPrompt).toContain('job-finder-apply');
  expect(skillPrompt).not.toContain('from this repository');
  expect(skillPrompt).toContain('every non-sensitive field across all steps and frames');
  expect(skillPrompt).toContain('single capture for `answers save` before posting the proof fields');

  await panel.get('button.copy-prompt').trigger('click');
  await flushPromises();
  expect(writeText).toHaveBeenCalledWith(skillPrompt);
  expect(panel.get('button.copy-prompt').text()).toBe('Copied');
});

test('JobDetailPage inline Apply panel handles token expiry, refreshes token, dismisses, and closes on connect', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T20:00:00.000Z'));
  const token1 = '1'.repeat(64);
  const token2 = '2'.repeat(64);
  let mintCount = 0;
  stubFetch({
    '/api/jobs/': detail({}, []),
    '/api/jobs/counts': {},
    [`/api/jobs/${id}/apply`]: { ok: true, dispatched: false, applied: 'apply-clicked' },
    '/api/agent/pairing-token': () => {
      mintCount += 1;
      const now = Date.now();
      return {
        pairingToken: mintCount === 1 ? token1 : token2,
        expiresAt: new Date(now + 5 * 60 * 1000).toISOString(),
      };
    },
  });
  const { wrapper } = await open();
  await wrapper.get('button.btn-apply').trigger('click');
  await flushPromises();

  const panel = wrapper.get('section.apply-panel');
  expect(panel.text()).toContain(token1);
  expect(panel.find('.apply-token-expired').exists()).toBe(false);

  await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
  expect(panel.find('.apply-token-expired').exists()).toBe(true);
  expect(panel.get('button.copy-prompt').attributes('disabled')).toBeDefined();

  await panel.get('button.refresh-token').trigger('click');
  await flushPromises();
  expect(mintCount).toBe(2);
  expect(panel.find('.apply-token-expired').exists()).toBe(false);
  expect(panel.text()).toContain(token2);
  expect(panel.text()).not.toContain(token1);
  expect(panel.get('button.copy-prompt').attributes('disabled')).toBeUndefined();

  await panel.get('button.dismiss-panel').trigger('click');
  expect(wrapper.find('section.apply-panel').exists()).toBe(false);

  await wrapper.get('button.btn-apply').trigger('click');
  await flushPromises();
  expect(wrapper.find('section.apply-panel').exists()).toBe(true);

  agentStatus.value = { status: 'connected', name: 'Codex', connectedAt: '2026-11-24T20:06:00.000Z' };
  await flushPromises();
  expect(wrapper.find('section.apply-panel').exists()).toBe(false);
});

test('JobDetailPage inline Apply panel shows an error when minting fails and allows retry or dismiss', async () => {
  let fail = true;
  const token = '3'.repeat(64);
  stubFetch({
    '/api/jobs/': detail({}, []),
    '/api/jobs/counts': {},
    [`/api/jobs/${id}/apply`]: { ok: true, dispatched: false, applied: 'apply-clicked' },
    '/api/agent/pairing-token': () => fail
      ? new Response(JSON.stringify({ error: 'Server busy' }), { status: 500 })
      : { pairingToken: token, expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() },
  });
  const { wrapper } = await open();
  await wrapper.get('button.btn-apply').trigger('click');
  await flushPromises();

  const panel = wrapper.get('section.apply-panel');
  expect(panel.get('[role="alert"]').text()).toContain('Server busy');

  fail = false;
  await panel.get('button.refresh-token').trigger('click');
  await flushPromises();
  expect(panel.find('[role="alert"]').exists()).toBe(false);
  expect(panel.text()).toContain(token);
});

test('JobDetailPage Apply sends to connected Browser Agent, marks Read, shows Sent, and enforces 15s cooldown per Job', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T20:00:00.000Z'));
  agentStatus.value = { status: 'connected', name: 'Codex', connectedAt: '2026-11-24T19:55:00.000Z' };
  const calls = stubFetch({
    '/api/jobs/': detail({ read: false }, [], { next: 'next1' }),
    '/api/jobs/next1': detail({ id: 'next1', url: 'https://www.example.com/jobs/2', title: 'Next Engineer' }, []),
    [`/api/jobs/${id}/flags`]: { starred: false, read: false, archived: false, applied: null },
    [`/api/jobs/${id}/apply`]: { ok: true, dispatched: true, sentAt: '2026-11-24T20:00:00.000Z', applied: 'apply-clicked' },
    '/api/jobs/counts': {},
  });
  const { wrapper } = await open();
  const applyButton = wrapper.get('button.btn-apply');
  await applyButton.trigger('click');
  await flushPromises();

  expect(calls.some(call => call.url === `/api/jobs/${id}/apply` && call.init?.method === 'POST')).toBe(true);
  expect(applyButton.text()).toBe('Sent');
  expect(applyButton.attributes('disabled')).toBeDefined();
  expect(wrapper.find('.detail-facts').text()).toContain('Read');

  await wrapper.get('a[href="/inbox/next1"]').trigger('click');
  await flushPromises();
  expect(wrapper.get('button.btn-apply').text()).toBe('Apply');
  expect(wrapper.get('button.btn-apply').attributes('disabled')).toBeUndefined();

  await vi.advanceTimersByTimeAsync(15_000);
});

test('Apply can be clicked again after 15 seconds while the Job stays Started', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T20:00:00.000Z'));
  agentStatus.value = { status: 'connected', name: 'Codex', connectedAt: '2026-11-24T19:55:00.000Z' };
  const calls = stubFetch({
    '/api/jobs/': detail({}, []),
    [`/api/jobs/${id}/apply`]: { ok: true, dispatched: true, applied: 'apply-clicked' },
    '/api/jobs/counts': {},
  });
  const { wrapper } = await open();
  const button = wrapper.get('button.btn-apply');
  await button.trigger('click');
  await flushPromises();
  expect(button.classes()).toContain('is-sent');
  await vi.advanceTimersByTimeAsync(15_000);
  expect(button.text()).toBe('Apply');
  expect(button.attributes('disabled')).toBeUndefined();
  expect(button.classes()).not.toContain('is-sent');
  await button.trigger('click');
  await flushPromises();
  expect(calls.filter(call => call.url === `/api/jobs/${id}/apply`)).toHaveLength(2);
});

test('JobDetailPage Apply shows Error when the dispatch fails and stays clickable', async () => {
  agentStatus.value = { status: 'connected', name: 'Codex', connectedAt: '2026-11-24T19:55:00.000Z' };
  stubFetch({
    '/api/jobs/': detail({}, []),
    [`/api/jobs/${id}/apply`]: () => new Response(JSON.stringify({ error: 'No Browser Agent connected' }), { status: 409 }),
    '/api/jobs/counts': {},
  });
  const { wrapper } = await open();
  const applyButton = wrapper.get('button.btn-apply');
  await applyButton.trigger('click');
  await flushPromises();

  expect(wrapper.get('.apply-feedback').text()).toBe('Error');
  expect(applyButton.attributes('disabled')).toBeUndefined();
});

test('JobDetailPage toggles Applied manually and shows Applied in the Triage fact row', async () => {
  const calls = stubFetch({
    '/api/jobs/': detail({ applied: null }, []),
    [`/api/jobs/${id}/flags`]: { starred: false, read: true, archived: false, applied: 'user-confirmed' },
    '/api/jobs/counts': {},
  });
  const { wrapper } = await open();
  const button = wrapper.get('button.act.applied');
  expect(button.text()).toBe('Mark applied');
  expect(button.attributes('aria-pressed')).toBe('false');

  await button.trigger('click');
  await flushPromises();

  expect(calls.some(call => call.url === `/api/jobs/${id}/flags` && call.init?.body === JSON.stringify({ applied: 'user-confirmed' }))).toBe(true);
  expect(button.text()).toBe('Applied');
  expect(button.attributes('aria-pressed')).toBe('true');
  expect(wrapper.find('.detail-facts').text()).toContain('Read · Applied');
});

test('confirmed Applied Jobs can only be unmarked in the Applied view and cannot be submitted again', async () => {
  stubFetch({ '/api/jobs/': detail({ applied: 'agent-confirmed' }, []), '/api/jobs/counts': {} });
  const inbox = await open();
  expect(inbox.wrapper.get('button.act.applied').text()).toBe('Applied');
  expect(inbox.wrapper.get('button.act.applied').attributes('disabled')).toBeDefined();
  expect(inbox.wrapper.get('button.btn-apply').attributes('disabled')).toBeDefined();

  inbox.wrapper.unmount();
  const calls = stubFetch({
    '/api/jobs/': detail({ applied: 'user-confirmed' }, []),
    [`/api/jobs/${id}/flags`]: { starred: false, read: true, archived: false, applied: null },
    '/api/jobs/counts': {},
  });
  const applied = await open(`/applied/${id}`);
  const button = applied.wrapper.get('button.act.applied');
  expect(button.text()).toBe('Applied');
  expect(button.attributes('disabled')).toBeUndefined();
  await button.trigger('click');
  await flushPromises();
  expect(calls.some(call => call.url === `/api/jobs/${id}/flags` && call.init?.body === JSON.stringify({ applied: null }))).toBe(true);
});
