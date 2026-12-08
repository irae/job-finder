// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import AppLayout from '../../../ui/AppLayout.vue';
import JudgmentPage from '../../../ui/JudgmentPage.vue';
import PageHeader from '../../../ui/PageHeader.vue';
import { createAppRouter } from '../../../ui/router.ts';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const exampleJob = { url: 'https://example.com/a', title: 'Example Job', company: 'Example',
  locations: [], remote: null, hybrid: null, salary: null, postedAt: null };
const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', yes: '', no: '', dealBreaker: true, threshold: 0.5, criteria: [] };
const prompt = {
  id: 7, title: 'Remote check', summary: 'Only remote', context: '<Job>', questions: [question],
  archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
};

test('PageHeader shows its title and summary', () => {
  const wrapper = mount(PageHeader, { props: { title: 'Inbox' }, slots: { default: '3 Jobs' } });
  expect(wrapper.find('h1').text()).toBe('Inbox');
  expect(wrapper.text()).toContain('3 Jobs');
});

test('AppLayout shows navigation, the page content, and the count on each view', async () => {
  stubFetch({ '/api/jobs/counts': { inbox: 4, unread: 3, starred: 2, applied: 0, archived: 1 } });
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const wrapper = mount(AppLayout, { slots: { default: '<p>Page body</p>' }, global: { plugins: [router] } });
  await flushPromises();
  expect(wrapper.text()).toContain('Page body');
  expect(wrapper.findAll('nav a').map(link => link.text().replace(/\s*\d+$/, ''))).toEqual(['Inbox', 'Unread', 'Starred', 'Started', 'Applied', 'Archived', 'Candidate', 'Judgment', 'Pipeline', 'Runs / Queue']);
  expect(wrapper.find('nav a[aria-current="page"]').text()).toContain('4');
});

test('JudgmentPage lists the Prompt library and opens a Prompt in the editor', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: null, inUsePromptIds: [7] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [exampleJob] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.find('h1').text()).toBe('Judgment');
  const card = wrapper.get('.jpx2-record');
  expect(card.text()).toContain('Remote check');
  expect(card.get('.jpx2-meta').text()).toBe('1 Question · Created Jan 1 / Edited Jan 2');
  expect(card.get('.jpx2-record-tag').text()).toBe('In use');
  const workspace = wrapper.get('.jpx2-workspace');
  expect(Array.from(workspace.element.children).map(element => element.id || element.className)).toEqual(['jpx2-author', 'review']);
  expect(wrapper.get('#review').text()).toContain('try on jobs');
  expect(wrapper.get('#review').text()).not.toContain('jev batch · starred jobs');
  expect(wrapper.text()).toContain('1 Prompt in use in the Inbox');
  expect((wrapper.find('input[placeholder="Name this Prompt"]').element as HTMLInputElement).value).toBe('Remote check');
  expect(wrapper.find('.jpx2-question-name').attributes('title')).toBe('Is it remote?');
});

test('JudgmentPage inserts each pill and shows pills in the context template', async () => {
  stubFetch({
    '/api/prompts': [{ ...prompt, context: 'Role <Job> fit <Unknown> <JobMetadataX>' }],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [exampleJob] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.findAll('.jpx2-source .jpx2-pill').map(pill => pill.text())).toEqual(['<Job>']);
  const buttons = wrapper.findAll('button.jpx2-pill-btn');
  expect(buttons.map(button => button.text())).toEqual(['+ Job', '+ Job Metadata', '+ Outlet', '+ Profile', '+ Candidate Preferences']);
  await buttons[1]!.trigger('click');
  await buttons[2]!.trigger('click');
  await buttons[3]!.trigger('click');
  await buttons[4]!.trigger('click');
  const template = wrapper.get<HTMLTextAreaElement>('[aria-label="Context template Markdown"]');
  await template.setValue(`${template.element.value}\nTyped: <CandidatePreferences>`);
  await wrapper.get('button.jpx2-edge').trigger('click');
  expect(wrapper.findAll('.jpx2-source .jpx2-pill').map(pill => pill.text()))
    .toEqual(['<Job>', '<JobMetadata>', '<Outlet>', '<Profile>', '<CandidatePreferences>', '<CandidatePreferences>']);
});

test('JudgmentPage saves a Question Display name and keeps the full Question in the editor', async () => {
  const calls = stubFetch({
    '/api/prompts/7': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('.jpx2-question-open').trigger('click');
  await wrapper.find('input[aria-label="Display name"]').setValue('Remote');
  expect(wrapper.find('.jpx2-question-name').text()).toBe('Is it remote?');
  await wrapper.findAll('button').find(button => button.text() === 'Save Prompt')!.trigger('click');
  await flushPromises();
  const put = calls.find(call => call.url === '/api/prompts/7')!;
  expect(JSON.parse(put.init!.body as string).questions[0].displayName).toBe('Remote');
  await wrapper.get('.jpx2-question-open').trigger('click');
  expect(wrapper.get('strong.jpx2-question-name').text()).toBe('Remote');
  expect(wrapper.get('.jpx2-question-full').text()).toBe('Is it remote?');
  expect(wrapper.get('.jpx2-question-meta').text()).toContain('threshold 0.50');
});

test('JudgmentPage saves Question exclusion and provides an accessible explanatory tooltip', async () => {
  const calls = stubFetch({
    '/api/prompts/7': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('.jpx2-question-open').trigger('click');
  const input = wrapper.get('input[type="checkbox"][aria-label="Exclude from Final Score"]');
  expect((input.element as HTMLInputElement).checked).toBe(false);
  const tooltip = wrapper.get('[role="tooltip"]');
  expect(tooltip.text()).toBe('Some questions can skew the Final Score. If you created a question mainly to filter the Inbox, turn this on to hide it and its answer from the Final Score Prompt. The question still works as an Inbox filter.');
  expect(wrapper.get('button[aria-label="About Exclude from Final Score"]').attributes('aria-describedby')).toBe(tooltip.attributes('id'));
  await input.setValue(true);
  await wrapper.findAll('button').find(button => button.text() === 'Save Prompt')!.trigger('click');
  await flushPromises();
  expect(JSON.parse(calls.find(call => call.url === '/api/prompts/7')!.init!.body as string).questions[0].excludeFromFinalScore).toBe(true);
});

test('JudgmentPage summarizes unnamed Rating and Single choice Questions', async () => {
  stubFetch({
    '/api/prompts': [{ ...prompt, questions: [
      { ...question, kind: 'score', instructions: 'How closely does it fit?', criteria: [{ id: 1, name: 'Low' }, { id: 2, name: 'High' }] },
      { ...question, id: 2, kind: 'choice', instructions: 'What is the main language?', criteria: [{ id: 1, name: 'JS', description: '' }, { id: 2, name: 'TS', description: '' }] },
    ] }],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const [rating, choice] = wrapper.findAll('.jpx2-question-open');
  expect(rating!.get('strong').text()).toBe('How closely does');
  expect(rating!.text()).toContain('2 levels');
  expect(choice!.get('strong').text()).toBe('What is the');
  expect(choice!.text()).toContain('2 options');
  expect(wrapper.find('.jpx2-question-full').exists()).toBe(false);
});

test('JudgmentPage enables Save Prompt for a Question edit alone, also after an earlier save, and saves it', async () => {
  const calls = stubFetch({
    '/api/prompts/7': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const saveButton = () => wrapper.findAll('button').find(button => button.text() === 'Save Prompt')!;
  const expectSidebarRefresh = () => {
    const put = calls.findLastIndex(call => call.url === '/api/prompts/7');
    expect(put).toBeGreaterThanOrEqual(0);
    expect(calls.slice(put + 1).map(call => call.url)).toEqual(expect.arrayContaining([expect.stringMatching(/^\/api\/jobs\/counts/), '/api/status']));
  };
  for (const instructions of ['Is it fully remote?', 'Is it remote worldwide?']) {
    expect((saveButton().element as HTMLButtonElement).disabled).toBe(true);
    if (wrapper.find('.jpx2-question-open').attributes('aria-expanded') !== 'true') await wrapper.find('.jpx2-question-open').trigger('click');
    await wrapper.find('#jpx2-instructions-1').setValue(instructions);
    expect((saveButton().element as HTMLButtonElement).disabled).toBe(false);
    await saveButton().trigger('click');
    await flushPromises();
    expect(JSON.parse(calls.filter(call => call.url === '/api/prompts/7').at(-1)!.init!.body as string).questions[0].instructions).toBe(instructions);
    expectSidebarRefresh();
  }
});

test('JudgmentPage Prompt library shows archived Prompts until Hide archived is checked', async () => {
  stubFetch({
    '/api/prompts': [prompt, { ...prompt, id: 8, title: 'Old check', archived: true, enabled: false }],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const titles = () => wrapper.findAll('.jpx2-record-title').map(title => title.text());
  const hide = wrapper.find('input.jpx2-hide-archived');
  expect((hide.element as HTMLInputElement).checked).toBe(false);
  expect(titles()).toEqual(['Remote check', 'Old check']);
  expect(wrapper.get('.jpx2-record.is-archived .jpx2-record-tag.is-archived').text()).toBe('Archived');
  await hide.setValue(true);
  expect(titles()).toEqual(['Remote check']);
});

test('JudgmentPage opens the first Prompt in use rather than an archived one', async () => {
  stubFetch({
    '/api/prompts': [{ ...prompt, id: 8, title: 'Old check', archived: true, enabled: false }, { ...prompt, id: 9, title: 'Draft', enabled: false }, prompt],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: null, inUsePromptIds: [7] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.get('.jpx2-record[aria-pressed="true"] .jpx2-record-title').text()).toBe('Remote check');
  expect((wrapper.find('input[placeholder="Name this Prompt"]').element as HTMLInputElement).value).toBe('Remote check');
});

test('Judgment shows a connection error instead of an empty draft and retries loading', async () => {
  let available = false;
  const calls = stubFetch({
    '/api/prompts': () => available ? [prompt] : Promise.reject(new TypeError('Failed to fetch')),
    '/api/judgment/preview-jobs': () => available ? { starredUrls: [], group: 'examples', jobs: [] } : Promise.reject(new TypeError('Failed to fetch')),
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.get('[role="alert"]').text()).toContain('Couldn’t load Judgment. Make sure the Job Finder server is running, then try again.');
  expect(wrapper.find('.jpx2-record').exists()).toBe(false);
  expect(wrapper.find('input[placeholder="Name this Prompt"]').exists()).toBe(false);
  available = true;
  await wrapper.findAll('button').find(button => button.text() === 'Try again')!.trigger('click');
  await flushPromises();
  expect(wrapper.get('.jpx2-record-title').text()).toBe('Remote check');
  expect(calls.filter(call => call.url === '/api/prompts')).toHaveLength(2);
});

test('Judgment shows a connection error when Pipeline settings cannot load', async () => {
  let available = false;
  const calls = stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
    '/api/pipeline': () => available ? { finalScorePromptId: null } : Promise.reject(new TypeError('Failed to fetch')),
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.get('[role="alert"]').text()).toContain('Couldn’t load Judgment. Make sure the Job Finder server is running, then try again.');
  expect(wrapper.find('.jpx2-record').exists()).toBe(false);
  available = true;
  await wrapper.findAll('button').find(button => button.text() === 'Try again')!.trigger('click');
  await flushPromises();
  expect(wrapper.get('.jpx2-record-title').text()).toBe('Remote check');
  expect(calls.filter(call => call.url === '/api/pipeline')).toHaveLength(2);
});

const jobUrl = 'https://example.com/jobs/1';
const detail = (job: object, judgments: object[]) => ({
  job: {
    id: 'aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE', url: jobUrl, title: 'Engineer', company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z',
    postedAt: null, starred: false, description: '## About\n\nBuild things', state: null, locations: [], remote: null, hybrid: null,
    salary: null, minYearsExp: null, maxYearsExp: null, ...job,
  },
  previous: null, next: null, hidden: false, judgments,
});
const answered = (answers: object) => ({ status: 'Answered', model: 'jev-test', answers });
const second = { ...prompt, id: 8, title: 'Seniority', questions: [
  { ...question, id: 3, instructions: 'Is it senior?', dealBreaker: false },
  { ...question, id: 4, instructions: 'Is it lead?', dealBreaker: false },
] };
const third = { ...prompt, id: 9, title: 'Fresh', questions: [{ ...question, id: 5, instructions: 'Is it new?' }] };

test('JudgmentPage omits Use in Inbox and guards Prompts bound in the Pipeline', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: null, inUsePromptIds: [7] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.find('input[role="switch"]').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('Use in Inbox');
  expect(wrapper.get('.jpx2-in-use-help').text()).toContain('unbind it in Pipeline before archiving it');
  expect(wrapper.get('#jpx2-archive').attributes('disabled')).toBeDefined();
});

test('JudgmentPage switches between a static Inbox row and Detailed Preview for the selected Prompts', async () => {
  const other = { ...prompt, id: 8, title: 'Language check', questions: [{ ...question, displayName: 'English' }] };
  const answered = { status: 'Answered', model: 'example-model', answers: { 1: { type: 'noul', noul: 0.84 } },
    state: 'Expanded Job description', questions: {}, evaluatedAt: '2026-01-02T00:00:00.000Z' };
  stubFetch({
    '/api/prompts': [prompt, other],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: null, inUsePromptIds: [7, 8] },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'starred', jobs: [{
      url: 'https://example.com/a', title: 'Example Job', company: 'Example', locations: ['Toronto', 'Montreal'],
      remote: false, hybrid: true, salary: { min: 90000, max: 110000, currency: 'CAD', period: 'year', estimated: false },
      postedAt: '2026-01-03T00:00:00.000Z',
    }] },
    '/api/judgment/preview/answer': (init?: RequestInit) => ({ results: [
      { promptId: 7, outcome: answered },
      ...(JSON.parse(init!.body as string).promptId === 'all' ? [{ promptId: 8, outcome: answered }] : []),
    ] }),
  });
  const { wrapper } = await mountApp('/judgment');
  const results = wrapper.get('.jpx2-result');
  await results.get('button[data-mode="inbox"]').trigger('click');
  const row = results.get('article.job-row');
  expect(row.get('h3').text()).toBe('Example Job');
  expect(row.get('.job-meta').text()).toContain('Hybrid · Toronto, Montreal');
  expect(row.get('.job-meta').text()).toContain('Posted Jan 3');
  expect(row.get('.salary-row').text()).toContain('90,000–110,000 CAD per year');
  expect(row.get('.tag-yes').text()).toContain('Is it remote?');
  expect(row.find('button').exists()).toBe(false);
  expect(row.text()).not.toContain('English');
  expect(results.text()).toContain('with this Prompt’s answers only');
  await results.get('button[data-mode="detailed"]').trigger('click');
  expect(results.find('article').exists()).toBe(false);
  expect(results.find('table .pbar').exists()).toBe(true);
  expect(results.get('table .note').text()).toBe('threshold 0.50');
  expect(results.findAll('h3')).toHaveLength(0);
  expect(results.findAll('details summary').map(summary => summary.text())).toEqual(['JEV payload state', 'Raw JEV answers']);
  expect(results.text()).toContain('Expanded Job description');
  const pipelinePreview = wrapper.findAll('input[type="checkbox"]').find(field => field.element.parentElement?.textContent?.includes('Preview Pipeline'))!;
  expect((pipelinePreview.element as HTMLInputElement).disabled).toBe(false);
  expect(wrapper.get('.jpx2-preview-options').text()).not.toContain('Preview all Prompts in use');
  wrapper.unmount();
});

test('JudgmentPage shows a failed JEV call loudly', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [exampleJob] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/preview': { results: [{ promptId: 7, outcome: { status: 'Failed', reason: 'JEV timed out.' } }] },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.find('.jpx2-result [role="alert"]').text()).toBe('JEV call failed · JEV timed out. No Judgment was saved for this call.');
});

test('JudgmentPage shows a JEV rate limit without offering an automatic retry', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [exampleJob] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null, lastFailure: {
      failedAt: '2026-01-04T10:00:00.000Z', errorKind: 'http', httpStatus: 500, reason: 'JEV returned HTTP 500.',
    } }] },
    '/api/judgment/preview': { results: [{ promptId: 7, outcome: {
      status: 'Rate limited', reason: 'JEV rate limited.', retryAt: '2026-12-07T12:00:10.000Z', probing: false,
    }, reused: false }] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.text()).toContain('No Judgment was saved for this call.');
  expect(wrapper.text()).toContain('JEV returned HTTP 500.');
  expect(wrapper.text()).toContain('Jan 4, 2026 10:00:00 UTC');
  await wrapper.find('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.find('.jpx2-result [role="alert"]').text()).toContain('rate limited, retry at 12:00:10');
  expect(wrapper.text()).not.toContain('Pipeline completed');
  expect(wrapper.text()).not.toContain('run the preview again');
});

test('JudgmentPage previews a saved Prompt by id and waits for Save when the draft has changes', async () => {
  const calls = stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [exampleJob] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/preview': { results: [{ promptId: 7, outcome: { status: 'Failed', reason: 'JEV timed out.' } }] },
  });
  const { wrapper } = await mountApp('/judgment');
  const run = wrapper.find('button.jpx2-run');
  expect((run.element as HTMLButtonElement).disabled).toBe(false);
  expect(wrapper.text()).not.toContain('Save before previewing');
  await run.trigger('click');
  await flushPromises();
  const post = calls.find(call => call.url === '/api/judgment/preview')!;
  expect(JSON.parse(post.init!.body as string)).toEqual({ promptId: 7, jobUrl: 'https://example.com/a', group: 'examples' });
  await wrapper.find('input[placeholder="Name this Prompt"]').setValue('Renamed');
  expect((wrapper.find('button.jpx2-run').element as HTMLButtonElement).disabled).toBe(true);
  expect(wrapper.find('.jpx2-save-note').text()).toBe('Save before previewing');
  const lookups = calls.filter(call => call.url === '/api/judgment/preview/answer');
  expect(lookups.every(call => !('prompt' in JSON.parse(call.init!.body as string)))).toBe(true);
});


test('Preview shows a stale picker error without claiming that JEV ran', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'starred', jobs: [{ ...exampleJob, title: 'Job' }] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/preview': new Response(JSON.stringify({ error: 'Preview Job not found. Reload to see the current choices.' }), { status: 404 }),
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.find('[role="alert"]').text()).toContain('Preview Job not found');
  expect(wrapper.text()).not.toContain('JEV call failed');
});
