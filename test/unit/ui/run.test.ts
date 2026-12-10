// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setJudgmentMode } from '../../../ui/judgment-mode.ts';
import { mountApp, stubFetch } from './helpers.ts';

beforeEach(() => { localStorage.clear(); setJudgmentMode('inbox'); });
afterEach(() => vi.unstubAllGlobals());

const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', yes: '', no: '', dealBreaker: true, threshold: 0.5, criteria: [] };
const prompt = (id: number, title: string, enabled = true) => ({
  id, title, summary: '', context: '<Job>', questions: [question], archived: false, enabled,
  created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
});
const pickerJob = (name: string) => ({ id: `id-${name.toLowerCase()}`, url: `https://example.com/${name.toLowerCase()}`, title: name, company: 'Co',
  locations: [], remote: null, hybrid: null, salary: null, postedAt: null });
const starred = { starredUrls: [], group: 'starred', jobs: [pickerJob('A'), pickerJob('B')] };
const answered = (noul: number) => ({ status: 'Answered', model: 'jev-test', answers: { 1: { type: 'noul', noul } },
  state: 'Expanded', questions: {}, evaluatedAt: '2026-01-02T00:00:00.000Z' });
const report = {
  jobs: 2, prompts: 1, answered: 1, reused: 2, failed: 1, unchecked: 3, invalid: 4,
  failures: [{ url: 'https://example.com/b', promptId: 7, reason: 'JEV timed out.' }],
  problems: [{ promptId: 8, reason: 'Missing Profile content.' }],
  results: [
    { url: 'https://example.com/a', promptId: 7, reused: false, outcome: answered(0.9) },
    { url: 'https://example.com/b', promptId: 7, reused: false, outcome: { status: 'Failed', reason: 'JEV timed out.' } },
  ],
};
type Wrapper = Awaited<ReturnType<typeof mountApp>>['wrapper'];
const allStarred = (wrapper: Wrapper) =>
  wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Run on every Job in this group'))!;
const picker = (wrapper: Wrapper) => wrapper.get('#jpx2-job').element as HTMLSelectElement;
const counters = (wrapper: Wrapper) => wrapper.get('.jpx2-result-header dl').findAll('dt, dd').map(item => item.text());
const handlers = (extra: Record<string, unknown> = {}) => ({
  '/api/prompts': [prompt(7, 'Remote'), prompt(8, 'Senior')],
  '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: null, inUsePromptIds: [7, 8] },
  '/api/judgment/preview-jobs': starred,
  '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
  '/api/judgment/starred-batch/answer': { results: [] },
  ...extra,
});

test('the Judgment page tries Prompts on Jobs in one panel, with a Judge all Starred Jobs checkbox that disables the picker', async () => {
  stubFetch(handlers());
  const { wrapper } = await mountApp('/judgment');
  const headings = wrapper.findAll('#review h2').map(heading => heading.text());
  expect(headings).toEqual(['try on jobs']);
  expect(wrapper.findAll('button').some(button => button.text() === 'Run on every Job in this group')).toBe(false);
  expect([...wrapper.get<HTMLSelectElement>('#jpx2-group').element.options].map(option => option.text)).toEqual([
    'Starred', 'Invalid', 'Best score', 'Lower score', 'Deal breakers', 'Not run', 'Incomplete', 'Stopped', 'Example Jobs',
  ]);
  expect(picker(wrapper).options[0]!.text).toBe('Co - A');
  expect(picker(wrapper).disabled).toBe(false);
  await allStarred(wrapper).setValue(true);
  expect(picker(wrapper).disabled).toBe(true);
  expect(wrapper.get('#jpx2-job-note').text()).toBe('Running on all 2 Jobs in Starred.');
});

test('Run on every Job in this group is available when the group is Example Jobs', async () => {
  stubFetch(handlers({ '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [{ ...pickerJob('E'), id: undefined }] } }));
  const { wrapper } = await mountApp('/judgment');
  const preview = wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!;
  expect((allStarred(wrapper).element as HTMLInputElement).disabled).toBe(false);
  expect((preview.element as HTMLInputElement).disabled).toBe(true);
  expect((preview.element as HTMLInputElement).checked).toBe(false);
  await allStarred(wrapper).setValue(true);
  expect((preview.element as HTMLInputElement).checked).toBe(false);
  expect(wrapper.get('button.jpx2-run').text()).toBe('Run preview');
});

test('checking Judge all Starred Jobs shows saved answers for every Starred Job without running JEV', async () => {
  const calls = stubFetch(handlers({
    '/api/judgment/starred-batch/answer': { results: [
      { url: 'https://example.com/a', promptId: 7, outcome: answered(0.9) },
      { url: 'https://example.com/b', promptId: 7, outcome: null },
    ] },
  }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await flushPromises();
  const lookup = calls.find(call => call.url === '/api/judgment/starred-batch/answer')!;
  expect(JSON.parse(lookup.init!.body as string)).toEqual({ promptId: 7, group: 'starred', urls: ['https://example.com/a', 'https://example.com/b'] });
  expect(calls.some(call => call.url === '/api/judgment/starred-batch')).toBe(false);
  const rows = wrapper.findAll('.jpx2-result article.job-row');
  expect(rows.map(row => row.get('h3').text())).toEqual(['A', 'B']);
  expect(rows.map(row => row.get('h3 a').attributes('href'))).toEqual(['/judgment/id-a', '/judgment/id-b']);
  expect(counters(wrapper)).toEqual(['answered', '0', 'reused', '1', 'failed', '0', 'Unchecked', '0', 'Invalid', '0']);
});

test('a saved batch failure identifies the Job without running JEV', async () => {
  const calls = stubFetch(handlers({
    '/api/judgment/starred-batch/answer': { results: [
      { url: 'https://example.com/a', promptId: 7, outcome: answered(0.9) },
      { url: 'https://example.com/b', promptId: 7, outcome: null, lastFailure: {
        reason: 'JEV timed out.', failedAt: '2026-01-02T00:00:00.000Z', errorKind: 'timeout', httpStatus: null,
      } },
    ] },
  }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await flushPromises();
  expect(wrapper.get('.jpx2-result [role="alert"]').text()).toContain('No Judgment was saved for this call. B · JEV timed out.');
  expect(calls.some(call => call.url === '/api/judgment/starred-batch')).toBe(false);
});

test('Run preview judges all Starred Jobs without a confirm, lists each Job, and reports counters, failures and Prompt problems', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch(handlers({ '/api/judgment/starred-batch': report }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await flushPromises();
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(confirm).not.toHaveBeenCalled();
  const post = calls.find(call => call.url === '/api/judgment/starred-batch')!;
  expect(post.init!.method).toBe('POST');
  expect(JSON.parse(post.init!.body as string)).toEqual({ promptId: 7, group: 'starred', urls: ['https://example.com/a', 'https://example.com/b'] });
  expect(wrapper.text()).not.toContain('Preview results');
  expect(counters(wrapper)).toEqual(['answered', '1', 'reused', '0', 'failed', '1', 'Unchecked', '0', 'Invalid', '0']);
  expect(wrapper.findAll('.jpx2-result article.job-row').map(row => row.get('h3').text())).toEqual(['A', 'B']);
  const alerts = wrapper.findAll('#review [role="alert"]').map(alert => alert.text());
  expect(alerts).toContain('JEV call failed · B · JEV timed out. No Judgment was saved for this call.');
  expect(alerts).toContain('Senior was not used in this JEV batch · Missing Profile content.');
  expect(wrapper.get('.toast .msg').text()).toContain('JEV batch finished with problems');
  expect(calls.slice(calls.indexOf(post) + 1).map(call => call.url)).toEqual(expect.arrayContaining([expect.stringMatching(/^\/api\/jobs\/counts/), '/api/status']));
});

test('a JEV batch reports the rate limit and the jobs it did not attempt', async () => {
  stubFetch(handlers({
    '/api/judgment/starred-batch': {
      ...report, answered: 1, failed: 0, unattempted: 1, problems: [], failures: [],
      rateLimit: { retryAt: '2026-12-07T12:00:10.000Z', probing: false },
      results: [{ url: 'https://example.com/a', promptId: 7, reused: false, outcome: answered(0.9) }],
    },
  }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await flushPromises();
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.get('#review [role="alert"]').text()).toContain('rate limited, retry at 12:00:10');
  expect(wrapper.get('#review [role="alert"]').text()).toContain('1 not attempted');
  expect(wrapper.get('.toast .msg').text()).toContain('JEV batch stopped');
  expect(wrapper.text()).not.toContain('Pipeline completed');
});

test('Preview Pipeline runs only the selected real Job and displays persisted step outcomes', async () => {
  const pipelineJob = { ...pickerJob('A'), read: true, starred: false, archived: false, applied: null, appliedAt: null,
    applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, lastSeen: '', state: null, incomplete: false,
    stopped: false, finalScore: 100, finalScoreStale: false, lastJudged: null, judgments: [] };
  const calls = stubFetch(handlers({ '/api/judgment/preview-pipeline': { job: pipelineJob,
    pipelineAttempt: { outcomes: { 'final-score': { status: 'finished' } } } },
    '/api/jobs/id-a?view=inbox&incomplete=true': {
      job: { ...pipelineJob, description: 'Detailed description' }, previous: null, next: null, hidden: true, position: null, total: 1,
      judgments: [{ prompt: prompt(7, 'Remote'), state: 'Answered', answer: answered(0.9), evaluatedAt: '2026-01-02T00:00:00.000Z' }],
      debug: { description: 'intake', intake: { result: 'passed', judgment: null }, page: { result: null, judgment: null }, jobPage: null, finalScore: null, pipelineAttempt: { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:01:00.000Z', stopped: false, outcomes: { 'final-score': { status: 'finished' } } } },
    },
  }));
  const { wrapper } = await mountApp('/judgment');
  await wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!.setValue(true);
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.url === '/api/judgment/preview-pipeline')!.init!.body as string)).toEqual({ group: 'starred', jobUrl: 'https://example.com/a' });
  expect(wrapper.get('.jpx2-result .score-num').text()).toBe('Final Score 100');
  await wrapper.get('.jpx2-result [data-mode="debug"]').trigger('click');
  expect(wrapper.get('.jpx2-result').text()).toContain('final-score');
  expect(calls.map(call => call.url)).toContain('/api/jobs/id-a?view=inbox&incomplete=true');
  expect(wrapper.find('.jpx2-result [data-mode="detailed"]').exists()).toBe(true);
  await wrapper.get('.jpx2-result [data-mode="detailed"]').trigger('click');
  expect(wrapper.findAll('.jpx2-result table.debug tbody tr')).toHaveLength(1);
  await wrapper.get('.jpx2-result [data-mode="debug"]').trigger('click');
  expect(wrapper.get('.jpx2-result .pipeline-debug').text()).toContain('final-score');
  expect(wrapper.findAll('.jpx2-result table.debug tbody tr')).toHaveLength(1);
  expect(calls.filter(call => call.url === '/api/judgment/preview-pipeline')).toHaveLength(1);
  await wrapper.get('#jpx2-job').setValue('https://example.com/b');
  expect(wrapper.find('.jpx2-result').exists()).toBe(false);
});

test('a refused JEV batch shows the server message as an alert', async () => {
  stubFetch(handlers({
    '/api/judgment/starred-batch': new Response(JSON.stringify({ error: 'A JEV batch is already in progress' }), { status: 409 }),
  }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.get('#review [role="alert"]').text()).toBe('A JEV batch is already in progress');
  expect(wrapper.get('.toast .msg').text()).toBe('JEV batch could not complete · A JEV batch is already in progress');
});

test('a one-Job preview surfaces a blocked Prompt as an alert, not a failed JEV call', async () => {
  const reason = 'Missing Candidate Preferences content. Save Candidate Preferences on Candidate and put them in use.';
  stubFetch(handlers({ '/api/judgment/preview': { results: [
    { promptId: 7, reused: false, outcome: { status: 'Not judged', reason } },
  ] } }));
  const { wrapper } = await mountApp('/judgment');
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.get('#review [role="alert"]').text()).toBe(`No JEV call was made · ${reason}`);
  expect(counters(wrapper)).toEqual(['answered', '0', 'reused', '0', 'failed', '0', 'Unchecked', '0', 'Invalid', '0']);
});

test('a one-Job preview shows the same counters in the results bar', async () => {
  stubFetch(handlers({ '/api/judgment/preview': { results: [{ promptId: 7, reused: false, outcome: answered(0.9) }] } }));
  const { wrapper } = await mountApp('/judgment');
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(counters(wrapper)).toEqual(['answered', '1', 'reused', '0', 'failed', '0', 'Unchecked', '0', 'Invalid', '0']);
  expect(wrapper.get('.jpx2-result article.job-row h3 a').attributes('href')).toBe('/judgment/id-a');
});

test('a Starred Job opens under /judgment, steps through all Starred Jobs, and the breadcrumb restores Pipeline preview settings', async () => {
  localStorage.setItem('jobs-starred', JSON.stringify({ hideDealBreakers: true, incomplete: false, sort: 'posted' }));
  localStorage.setItem('jobs-question-filters', JSON.stringify({ '1:12': 'no' }));
  const detail = { job: { ...pickerJob('A'), lastSeen: '2026-01-01T00:00:00.000Z', starred: true, read: true, archived: false,
    description: null, state: null, finalScore: null, finalScoreStale: false, minYearsExp: null, maxYearsExp: null },
  previous: null, next: 'id-b', hidden: false, position: 1, total: 2, judgments: [] };
  const calls = stubFetch(handlers({
    '/api/judgment/starred-batch/answer': { results: [{ url: 'https://example.com/a', promptId: 8, outcome: answered(0.9) }] },
    '/api/judgment/preview-pipeline': { job: { ...pickerJob('A'), read: true, starred: true, archived: false, applied: null, appliedAt: null,
      applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, lastSeen: '', state: null, incomplete: false, stopped: false,
      finalScore: 100, finalScoreStale: false, lastJudged: null, judgments: [] }, pipelineAttempt: { outcomes: {} } },
    '/api/jobs/id-a?view=inbox&incomplete=true': {
      ...detail,
      debug: { description: null, intake: { result: null, judgment: null }, page: { result: null, judgment: null }, jobPage: null, finalScore: null, pipelineAttempt: { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: null, stopped: false, outcomes: {} } },
    },
    '/api/jobs/id-a?': detail,
  }));
  const { wrapper, router } = await mountApp('/judgment');
  await wrapper.findAll('.jpx2-record')[1]!.trigger('click');
  await wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!.setValue(true);
  await flushPromises();
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  await wrapper.get('.jpx2-result article.job-row h3 a').trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/judgment/id-a');
  expect(calls.some(call => call.url === '/api/jobs/id-a?view=inbox&incomplete=true')).toBe(true);
  expect(calls.some(call => call.url === '/api/jobs/id-a?view=starred&incomplete=true&sort=posted')).toBe(true);
  expect(wrapper.get('nav a[aria-current="page"]').text()).toBe('Judgment');
  expect(wrapper.findAll('.detail-actions a').find(link => link.text() === 'Next')!.attributes('href')).toBe('/judgment/id-b');
  const crumb = wrapper.findAll('a').find(link => link.attributes('href') === '/judgment' && link.text() === 'Judgment' && !link.classes('nav-item'))!;
  await crumb.trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/judgment');
  expect((wrapper.get<HTMLSelectElement>('#jpx2-group').element).value).toBe('starred');
  expect((wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!.element as HTMLInputElement).checked).toBe(true);
  expect(wrapper.get('.jpx2-record[aria-pressed="true"] .jpx2-record-title').text()).toBe('Senior');

  await router.push('/inbox');
  await flushPromises();
  await router.push('/judgment');
  await flushPromises();
  expect((allStarred(wrapper).element as HTMLInputElement).checked).toBe(false);
});

test('a batch keeps the exact Starred picker list while showing its results', async () => {
  let starredJobs = [pickerJob('A')];
  stubFetch(handlers({
    '/api/judgment/preview-jobs': () => ({ group: 'starred', jobs: starredJobs, starredUrls: starredJobs.map(job => job.url) }),
    '/api/judgment/starred-batch/answer': { results: [{ url: 'https://example.com/a', promptId: 7, outcome: answered(0.9) }] },
    '/api/judgment/starred-batch': () => {
      starredJobs = [];
      return {
        jobs: 1, prompts: 1, answered: 0, reused: 0, failed: 0, unchecked: 0, invalid: 0,
        failures: [], problems: [{ promptId: 7, reason: 'Missing Profile content.' }], results: [],
      };
    },
  }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await flushPromises();
  await wrapper.get('.jpx2-result button[data-mode="detailed"]').trigger('click');
  expect(wrapper.get('.jpx2-job-heading a').attributes('href')).toBe('/judgment/id-a');
  await wrapper.get('.jpx2-result button[data-mode="inbox"]').trigger('click');
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(counters(wrapper)).toEqual(['answered', '0', 'reused', '0', 'failed', '0', 'Unchecked', '0', 'Invalid', '0']);
  expect(wrapper.findAll('.jpx2-result article.job-row').map(row => row.get('h3').text())).toEqual(['A']);
});

const previewPipeline = (wrapper: Wrapper) =>
  wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!;
const pipelineJob = (name: string, extra: Record<string, unknown> = {}) => ({
  ...pickerJob(name), read: true, starred: true, archived: false, applied: null, appliedAt: null,
  applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, lastSeen: '', state: null, incomplete: false,
  stopped: false, finalScore: 100, finalScoreStale: false, lastJudged: null, judgments: [], ...extra,
});
const pipelineDetail = (job: ReturnType<typeof pipelineJob>) => ({
  job: { ...job, description: 'Detailed description' }, previous: null, next: null, hidden: true, position: null, total: 1,
  judgments: [{ prompt: prompt(7, 'Remote'), state: 'Answered', answer: answered(0.9), evaluatedAt: '2026-01-02T00:00:00.000Z' }],
  debug: { description: 'intake', intake: { result: 'passed', judgment: null }, page: { result: null, judgment: null }, jobPage: null, finalScore: null,
    pipelineAttempt: { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:01:00.000Z', stopped: false, outcomes: { scoring: { status: 'finished' } } } },
});

test('Preview Pipeline and Run on every Job in this group can run the Pipeline for the whole group', async () => {
  const first = pipelineJob('A');
  const second = pipelineJob('B', { finalScore: null, incomplete: true });
  const calls = stubFetch(handlers({
    '/api/judgment/preview-pipeline': { results: [
      { url: 'https://example.com/a', pipelineError: null, job: first },
      { url: 'https://example.com/b', pipelineError: 'A Pipeline step failed.', job: second },
    ] },
    '/api/jobs/id-a?view=inbox&incomplete=true': pipelineDetail(first),
    '/api/jobs/id-b?view=inbox&incomplete=true': pipelineDetail(second),
  }));
  const { wrapper } = await mountApp('/judgment');
  await allStarred(wrapper).setValue(true);
  await previewPipeline(wrapper).setValue(true);
  expect((allStarred(wrapper).element as HTMLInputElement).checked).toBe(true);
  expect((allStarred(wrapper).element as HTMLInputElement).disabled).toBe(false);
  expect(picker(wrapper).disabled).toBe(true);
  expect(wrapper.get('#jpx2-job-note').text()).toBe('Previewing the Pipeline on all 2 Jobs in Starred.');
  expect(wrapper.get('button.jpx2-run').text()).toBe('Run Pipeline on every Job');
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.url === '/api/judgment/preview-pipeline')!.init!.body as string)).toEqual({
    group: 'starred', urls: ['https://example.com/a', 'https://example.com/b'],
  });
  expect(wrapper.findAll('.jpx2-result article.job-row').map(row => row.get('h3').text())).toEqual(['A', 'B']);
  expect(wrapper.get('.jpx2-result').text()).toContain('2 Jobs previewed');
  expect(wrapper.get('.jpx2-result').text()).toContain('How these Jobs read in the Inbox.');
  expect(wrapper.get('.jpx2-result [role="alert"]').text()).toContain('B · Pipeline stopped · A Pipeline step failed.');
  expect(wrapper.get('.toast .msg').text()).toBe('Pipeline preview finished with problems · 1 Job');
  expect(calls.map(call => call.url)).toEqual(expect.arrayContaining([
    '/api/jobs/id-a?view=inbox&incomplete=true', '/api/jobs/id-b?view=inbox&incomplete=true',
  ]));
});

test('a group Pipeline preview reports a Job Page deferral and stops on a JEV rate limit', async () => {
  stubFetch(handlers({
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'starred', jobs: [pickerJob('A'), pickerJob('B'), pickerJob('C')] },
    '/api/judgment/preview-pipeline': { results: [
      { url: 'https://example.com/a', pending: true },
      { url: 'https://example.com/b', pending: true, pendingReason: 'jev', retryAt: '2026-12-07T12:00:10.000Z', probing: false },
    ], rateLimit: { retryAt: '2026-12-07T12:00:10.000Z', probing: false }, unattempted: 1 },
  }));
  const { wrapper } = await mountApp('/judgment');
  await previewPipeline(wrapper).setValue(true);
  await allStarred(wrapper).setValue(true);
  await wrapper.get('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.get('.jpx2-result').text()).toContain('A · Pipeline deferred; this Job will resume when its Job Page can be fetched.');
  expect(wrapper.get('.jpx2-result').text()).toContain('B · rate limited, continuing at 12:00:10');
  expect(wrapper.get('.jpx2-result [role="alert"]').text()).toContain('rate limited, continuing at 12:00:10');
  expect(wrapper.get('.jpx2-result [role="alert"]').text()).toContain('1 not attempted');
  expect(wrapper.get('.jpx2-result').text()).toContain('0 Jobs previewed · 1 Job deferred · 1 Job still running');
  expect(wrapper.get('.toast .msg').text()).toContain('Pipeline preview stopped');
  expect(wrapper.get('.toast .msg').text()).toContain('1 not attempted');
  expect(wrapper.find('.jpx2-result article.job-row').exists()).toBe(false);
});
