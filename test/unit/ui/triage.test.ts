// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { encodeJobId } from '../../../ui/job-id.ts';
import { toast } from '../../../ui/triage.ts';
import { mountApp, stubFetch } from './helpers.ts';

const url = 'https://example.com/jobs/1';
const id = encodeJobId(url);
const job = (flags: object = {}) => ({
  id, url, title: 'Engineer', company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z', postedAt: null,
  locations: [], remote: null, hybrid: null, salary: null, state: null, incomplete: false, finalScore: null as number | null, finalScoreStale: false, lastJudged: null,
  starred: false, read: false, archived: false, judgments: [], ...flags,
});
const detail = (flags: object = {}) => ({
  job: { ...job(flags), description: 'Text', state: null, locations: [], remote: null, hybrid: null, salary: null, minYearsExp: null, maxYearsExp: null },
  previous: null, next: null, hidden: false, judgments: [],
});
const counts = { inbox: 7, unread: 5, starred: 2, started: 0, applied: 3, archived: 1 };
const puts = (calls: { url: string; init?: RequestInit }[]) =>
  calls.filter(call => call.init?.method === 'PUT').map(call => ({ url: call.url, body: JSON.parse(call.init!.body as string) }));

enableAutoUnmount(afterEach);
afterEach(() => { vi.unstubAllGlobals(); toast.value = null; });

test('the sidebar groups Triage with a count per view and links to all Tuning pages', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  const groups = wrapper.findAll('nav .nav-group');
  expect(groups.map(group => group.find('.nav-label').text())).toEqual(['Triage', 'Tuning']);
  expect(groups[0]!.findAll('a').map(link => link.text())).toEqual(['Inbox 7', 'Unread 5', 'Starred 2', 'Started 0', 'Applied 3', 'Archived 1']);
  expect(groups[1]!.findAll('a').map(link => link.text())).toEqual(['Candidate', 'Judgment', 'Pipeline', 'Runs / Queue']);
});

test('switching list views shows fresh sidebar counts without reloading the app', async () => {
  let unread = 5;
  stubFetch({ '/api/jobs/counts': () => ({ ...counts, unread }), '/api/jobs': { jobs: [] } });
  const { wrapper, router } = await mountApp('/inbox');
  expect(wrapper.get('nav a[href="/unread"]').text()).toBe('Unread 5');
  for (const view of ['/unread', '/starred', '/archived', '/inbox']) {
    unread++;
    await router.push(view);
    await flushPromises();
    expect(wrapper.get('nav a[href="/unread"]').text()).toBe(`Unread ${unread}`);
  }
});

test('Archive takes the Job out of the list and an Undo toast puts it back', async () => {
  let archived = false;
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': () => ({ jobs: archived ? [] : [job()] }),
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => { archived = JSON.parse(init!.body as string).archived; return { id, starred: false, read: false, archived }; },
  });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button[aria-label="Archive Engineer"]').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { archived: true } }]);
  expect(wrapper.findAll('.job-row .job-title a')).toHaveLength(0);
  expect(wrapper.find('.toast').text()).toContain('Archived Engineer');
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(puts(calls).at(-1)).toEqual({ url: `/api/jobs/${id}/flags`, body: { archived: false } });
  expect(wrapper.findAll('.job-row .job-title a').map(link => link.text())).toEqual(['Engineer']);
  expect(wrapper.find('.toast').exists()).toBe(false);
});

test('Restore and Undo preserve the star of an unstarred Job', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=archived': { jobs: [job({ archived: true, starred: false })] },
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, read: false, archived: false, ...JSON.parse(init!.body as string) }),
  });
  const { wrapper } = await mountApp('/archived');
  await wrapper.find('button[aria-label="Restore Engineer"]').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { archived: false } }]);
  expect(wrapper.find('.toast').text()).toContain('Restored Engineer');
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(puts(calls).at(-1)).toEqual({ url: `/api/jobs/${id}/flags`, body: { archived: true } });
});

test.each([false, true])('a Closed Job with archived=%s has no Undo for Archive or Restore', async archived => {
  const view = archived ? 'archived' : 'starred';
  const action = archived ? 'Restore' : 'Archive';
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs?view=${view}`]: { jobs: [job({ archived, starred: true, closed: true })] },
    [`/api/jobs/${id}/flags`]: { id, read: false, starred: true, archived: !archived, closed: !archived },
  });
  const { wrapper } = await mountApp(`/${view}`);
  await wrapper.get(`button[aria-label="${action} Engineer"]`).trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { archived: !archived } }]);
  expect(wrapper.get('.toast').text()).toContain(`${action}d Engineer`);
  expect(wrapper.find('.toast button.undo').exists()).toBe(false);
});

test('Starring and unstarring write the flag; an Invalid Job refused with 409 shows why', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': { jobs: [job()] },
    [`/api/jobs/${id}/flags`]: new Response(JSON.stringify({ error: 'An Invalid Job cannot be Starred' }), { status: 409 }),
  });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button[aria-label="Star Engineer"]').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { starred: true } }]);
  expect(wrapper.find('[role="alert"]').text()).toContain('An Invalid Job cannot be Starred');
  expect(wrapper.find('button[aria-label="Star Engineer"]').attributes('aria-pressed')).toBe('false');
});

test('an unread Job is marked in the list, and Mark read and Mark unread write Read', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': { jobs: [job(), job({ read: true, url: `${url}2`, id: encodeJobId(`${url}2`), title: 'Other' })] },
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, archived: false, read: JSON.parse(init!.body as string).read }),
  });
  const { wrapper } = await mountApp('/inbox');
  const rows = wrapper.findAll('.job-list .job-row');
  expect(rows[0]!.classes()).toContain('is-unread');
  expect(rows[1]!.classes()).not.toContain('is-unread');
  await rows[0]!.find('button.read-toggle').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
  expect(rows[1]!.find('button.read-toggle').text()).toBe('Mark unread');
});

test('marking a Job read, or opening its posting, removes the Updated tag at once, and marking it unread brings it back', async () => {
  const updated = job({ descriptionUpdatedAt: new Date(Date.now() - 86_400_000).toISOString() });
  let lists = 0;
  stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': () => (lists++ ? new Promise(() => {}) : { jobs: [updated] }),
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, read: false, archived: false, ...JSON.parse(init!.body as string) }),
  });
  const { wrapper } = await mountApp('/inbox');
  const tag = () => wrapper.find('.job-row .updated-tag').exists();
  expect(tag()).toBe(true);
  for (const [control, shown] of [['button[aria-label="Mark read: Engineer"]', false], ['button[aria-label="Mark unread: Engineer"]', true], ['a.posting-link', false]] as const) {
    await wrapper.get(control).trigger('click');
    await flushPromises();
    expect(tag(), control).toBe(shown);
  }
});

test('opening the posting from the list marks the Job Read', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=unread': { jobs: [job()] },
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: true },
  });
  const { wrapper } = await mountApp('/unread');
  await wrapper.find('a.posting-link').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
});

test('opening the detail page marks an unread Job Read once, and the view reaches the API', async () => {
  localStorage.setItem('jobs-starred', JSON.stringify({ incomplete: true, sort: 'rating' }));
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail(),
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: true },
  });
  const { wrapper } = await mountApp(`/starred/${id}`);
  expect(calls.find(call => call.url.startsWith(`/api/jobs/${id}?`))!.url).toBe(`/api/jobs/${id}?view=starred&incomplete=true&sort=rating`);
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
  expect(wrapper.find('button.read-toggle').text()).toBe('Mark unread');
});

test('opening the detail page of a Read Job writes nothing, and Mark unread keeps it unread there', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail({ read: true }),
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: false },
  });
  const { wrapper } = await mountApp(`/inbox/${id}`);
  expect(puts(calls)).toEqual([]);
  await wrapper.find('button.read-toggle').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: false } }]);
  expect(wrapper.find('button.read-toggle').text()).toBe('Mark read');
});

test('opening the posting from the detail page marks it Read', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail({ read: true }),
    [`/api/jobs/${id}/flags`]: { id, starred: false, archived: false, read: true },
  });
  const { wrapper } = await mountApp(`/inbox/${id}`);
  await wrapper.find('a.btn-primary').trigger('click');
  await flushPromises();
  expect(puts(calls)).toEqual([{ url: `/api/jobs/${id}/flags`, body: { read: true } }]);
});

test('the detail page stars, archives and restores with an Undo toast', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    [`/api/jobs/${id}?`]: detail({ read: true }),
    [`/api/jobs/${id}/flags`]: (init?: RequestInit) => ({ id, starred: false, read: true, archived: false, ...JSON.parse(init!.body as string) }),
  });
  const { wrapper } = await mountApp(`/inbox/${id}`);
  await wrapper.find('button[aria-label="Star Engineer"]').trigger('click');
  await flushPromises();
  expect(wrapper.find('button[aria-label="Unstar Engineer"]').exists()).toBe(true);
  await wrapper.find('button[aria-label="Archive Engineer"]').trigger('click');
  await flushPromises();
  expect(wrapper.find('.toast').text()).toContain('Archived Engineer');
  expect(wrapper.find('button[aria-label="Restore Engineer"]').exists()).toBe(true);
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(puts(calls).map(call => call.body)).toEqual([
    { starred: true }, { archived: true }, { archived: false },
  ]);
  expect(wrapper.find('button[aria-label="Archive Engineer"]').exists()).toBe(true);
});

const listed = (n: number, fields: object = {}) => job({
  id: encodeJobId(`${url}?n=${n}`), url: `${url}?n=${n}`, title: `Job ${n}`, read: true, ...fields,
});
const window = (calls: { url: string }[]) => calls.filter(call => call.url.startsWith('/api/jobs?'))
  .map(call => { const params = new URL(call.url, 'http://localhost').searchParams; return `${params.get('offset')}+${params.get('limit')}`; });

test('after a triage action the list silently reloads every loaded row, keeping the window', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const all = Array.from({ length: 80 }, (_, n) => listed(n));
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': () => {
      const params = new URL(calls.at(-1)!.url, 'http://localhost').searchParams;
      const offset = Number(params.get('offset')), limit = Number(params.get('limit'));
      const jobs = all.filter(one => !one.archived).slice(offset, offset + limit);
      const total = all.filter(one => !one.archived).length;
      return { jobs, total, hasMore: offset + jobs.length < total, nextOffset: offset + jobs.length < total ? offset + jobs.length : null, inbox: { total, unread: 0, stale: 0, notScored: 0 } };
    },
    [`/api/jobs/${encodeJobId(`${url}?n=3`)}/flags`]: () => { all[3]!.archived = true; return { id: all[3]!.id, starred: false, read: true, archived: true }; },
  });
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button.load-more-button').trigger('click');
  await flushPromises();
  expect(wrapper.findAll('.job-row')).toHaveLength(80);
  await wrapper.find('button[aria-label="Archive Job 3"]').trigger('click');
  await flushPromises();
  expect(window(calls)).toEqual(['0+50', '50+50', '0+80']);
  expect(wrapper.findAll('.job-row')).toHaveLength(79);
  expect(wrapper.find('[role="status"].panel-message').exists()).toBe(false);
  expect(wrapper.find('#list-title').text()).toBe('inbox · 79 · by rating · (0/0 stale/not scored)');
});

const prompt = { id: 7, title: 'Fit', summary: '', context: '<Job>', archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z',
  questions: [{ id: 1, kind: 'noul', instructions: 'Is it remote?', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] }] };
const notJudged = [{ promptId: 7, state: 'Not judged', answer: null, evaluatedAt: null }];
const judgedRow = [{ promptId: 7, state: 'Answered', evaluatedAt: '2026-01-02T00:00:00.000Z', answer: { status: 'Answered', model: 'jev', answers: { 1: { type: 'noul', noul: 0.9 } } } }];

function judgeFixture(response: () => unknown, after: () => object[]) {
  let judged = false;
  const before = [listed(1, { finalScore: 90 }), listed(2, { finalScore: null, judgments: notJudged }), listed(3, { finalScore: 10 })];
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs?view=inbox': () => ({ prompts: [prompt], jobs: judged ? after() : before, total: 3, hasMore: false, nextOffset: null, inbox: { total: 3, unread: 0, stale: 0, notScored: 0 } }),
    [`/api/jobs/${before[1]!.id}/judge`]: () => { const result = response(); if (!(result instanceof Response)) judged = true; return result; },
  });
  return { calls, before };
}
const titles = (wrapper: { findAll: (selector: string) => { text: () => string }[] }) => wrapper.findAll('.job-row .job-title a').map(link => link.text());

test('clicking Not judged judges that one Job, shows Judging… meanwhile, ignores a second click, and moves the row to its new place', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  let finish!: (value: unknown) => void;
  const { calls, before } = judgeFixture(
    () => new Promise(resolve => { finish = resolve; }),
    () => [listed(2, { finalScore: 95, judgments: judgedRow }), before[0]!, before[2]!],
  );
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button.tag-judge').trigger('click');
  await wrapper.vm.$nextTick();
  expect(wrapper.findAll('.job-row')[1]!.find('[role="status"]').text()).toBe('Pipeline…');
  expect(wrapper.find('button.tag-judge').exists()).toBe(false);
  await wrapper.findAll('.job-row')[1]!.find('[role="status"]').trigger('click');
  finish({ job: {}, judgments: [], pipelineAttempt: { finishedAt: '2026-01-02T00:00:00.000Z', stopped: false } });
  await flushPromises();
  const posts = calls.filter(call => call.init?.method === 'POST');
  expect(posts).toEqual([{ url: `/api/jobs/${before[1]!.id}/judge`, init: expect.objectContaining({ body: JSON.stringify({ mode: 'missing' }) }) }]);
  expect(titles(wrapper)).toEqual(['Job 2', 'Job 1', 'Job 3']);
  expect(wrapper.findAll('.job-row')[0]!.find('.tags .tag-yes').exists()).toBe(true);
  expect(calls.filter(call => call.url.startsWith('/api/jobs/counts')).length).toBeGreaterThan(1);
  expect(wrapper.find('.toast').text()).toContain('Pipeline completed for Job 2');
});

test('a Stale score refreshes with mode stale and the row animates to its new place when motion is allowed', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel: vi.fn() }));
  vi.spyOn(Element.prototype, 'animate').mockImplementation(animate as never);
  const { calls, before } = judgeFixture(
    () => ({ job: {}, judgments: [], pipelineAttempt: { finishedAt: '2026-01-02T00:00:00.000Z', stopped: false } }),
    () => [before[0]!, before[2]!, listed(2, { finalScore: 5 })],
  );
  before[1]!.finalScore = 70;
  before[1]!.finalScoreStale = true;
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button.score-refresh').trigger('click');
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.init?.method === 'POST')!.init!.body as string)).toEqual({ mode: 'stale' });
  expect(titles(wrapper)).toEqual(['Job 1', 'Job 3', 'Job 2']);
  expect(animate).toHaveBeenCalledWith([{ opacity: 1 }, { opacity: 0 }], expect.anything());
  expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], expect.anything());
  expect(wrapper.find('.judge-gap').exists()).toBe(false);
  expect(wrapper.find('.judge-closing').exists()).toBe(false);
  vi.restoreAllMocks();
});

test('a judged Job that moves past the loaded Jobs leaves the list with a quiet status toast', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const { before } = judgeFixture(() => ({ job: {}, judgments: [], pipelineAttempt: { finishedAt: '2026-01-02T00:00:00.000Z', stopped: false } }), () => [before[0]!, before[2]!]);
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button.tag-judge').trigger('click');
  await flushPromises();
  expect(titles(wrapper)).toEqual(['Job 1', 'Job 3']);
  expect(wrapper.find('.toast').text()).toContain('Pipeline finished for Job 2 · it moved outside the loaded Jobs in this view');
});

test('a Pipeline attempt with no terminal outcome reports Debug as the next step', async () => {
  const { before } = judgeFixture(
    () => ({ pipelineAttempt: { finishedAt: null, stopped: false } }),
    () => [before[0]!, listed(2, { finalScore: 70 }), before[2]!],
  );
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button.tag-judge').trigger('click');
  await flushPromises();
  expect(wrapper.find('.toast').text()).toContain('Pipeline did not finish for Job 2; see its Debug details');
});

test('a failed judge keeps the row unchanged, restores Not judged, and shows an error toast', async () => {
  const { calls, before } = judgeFixture(
    () => new Response(JSON.stringify({ error: 'JEV could not answer any qualifying Prompts.' }), { status: 502 }),
    () => [],
  );
  const { wrapper } = await mountApp('/inbox');
  await wrapper.find('button.tag-judge').trigger('click');
  await flushPromises();
  expect(titles(wrapper)).toEqual(['Job 1', 'Job 2', 'Job 3']);
  expect(wrapper.find('button.tag-judge').text()).toBe('Not judged');
  expect(wrapper.find('.toast').text()).toContain('Couldn’t judge Job 2 · JEV could not answer any qualifying Prompts.');
  expect(calls.filter(call => call.url.startsWith('/api/jobs?'))).toHaveLength(1);
  expect(before[1]!.judgments).toEqual(notJudged);
});

test('a JEV rate limit says it will continue, and a terminal step error does not say the Pipeline completed', async () => {
  const limited = judgeFixture(
    () => ({ pending: true, pendingReason: 'jev', retryAt: '2026-12-07T12:00:10.000Z', probing: false }),
    () => [],
  );
  const waiting = await mountApp('/inbox');
  await waiting.wrapper.find('button.tag-judge').trigger('click');
  await flushPromises();
  expect(waiting.wrapper.find('.toast').text()).toContain('rate limited, continuing at 12:00:10');
  expect(waiting.wrapper.find('.toast').text()).not.toContain('Pipeline completed');
  expect(limited.calls.filter(call => call.init?.method === 'POST')).toHaveLength(1);

  judgeFixture(
    () => ({ pipelineError: 'JEV returned HTTP 500.', job: {}, judgments: [], pipelineAttempt: { finishedAt: '2026-01-02T00:00:00.000Z', stopped: false } }),
    () => [],
  );
  const failed = await mountApp('/inbox');
  await failed.wrapper.find('button.tag-judge').trigger('click');
  await flushPromises();
  expect(failed.wrapper.find('.toast').text()).toContain('Pipeline stopped for Job 2 · JEV returned HTTP 500.');
  expect(failed.wrapper.find('.toast').text()).not.toContain('Pipeline completed');
});
