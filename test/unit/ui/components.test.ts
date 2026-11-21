// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import AnswerList from '../../../ui/AnswerList.vue';
import AppLayout from '../../../ui/AppLayout.vue';
import JudgmentPage from '../../../ui/JudgmentPage.vue';
import ProfilePage from '../../../ui/ProfilePage.vue';
import PageHeader from '../../../ui/PageHeader.vue';
import { createAppRouter } from '../../../ui/router.ts';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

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
  stubFetch({ '/api/jobs/counts': { inbox: 4, unread: 3, starred: 2, archived: 1 } });
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const wrapper = mount(AppLayout, { slots: { default: '<p>Page body</p>' }, global: { plugins: [router] } });
  await flushPromises();
  expect(wrapper.text()).toContain('Page body');
  expect(wrapper.findAll('nav a').map(link => link.text().replace(/\s*\d+$/, ''))).toEqual(['Inbox', 'Unread', 'Starred', 'Archived', 'Profile', 'Judgment']);
  expect(wrapper.find('nav a[aria-current="page"]').text()).toContain('4');
});

test('AnswerList shows each answer, its detail and the deal breaker flag', () => {
  const wrapper = mount(AnswerList, { props: { rows: [
    { question, result: { kind: 'noul', yes: false }, dealBreaker: true, detail: '0.12' },
    { question: { ...question, id: 2, instructions: 'Is it fun?', dealBreaker: false }, result: { kind: 'noul', yes: true }, dealBreaker: false, detail: '0.90' },
  ] as never } });
  const items = wrapper.findAll('li');
  expect(items).toHaveLength(2);
  expect(items[0]!.text()).toContain('Is it remote?');
  expect(items[0]!.text()).toContain('no · 0.12');
  expect(items[0]!.text()).toContain('Deal breaker');
  expect(items[1]!.text()).toContain('yes · 0.90');
  expect(items[1]!.text()).not.toContain('Deal breaker');
  expect(items[0]!.find('.jpx2-answer-label').attributes('title')).toBe('Is it remote?');
});

test('JudgmentPage lists the Prompt library and opens a Prompt in the editor', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [{ url: 'https://example.com/a', title: 'Example Job', company: 'Example' }] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.find('h1').text()).toBe('Judgment');
  expect(wrapper.find('.jpx2-record-title').text()).toBe('Remote check');
  expect(wrapper.text()).toContain('1 Prompt in use in the Inbox');
  expect((wrapper.find('input[placeholder="Name this Prompt"]').element as HTMLInputElement).value).toBe('Remote check');
  expect(wrapper.find('.jpx2-question-name').attributes('title')).toBe('Is it remote?');
});

test('JudgmentPage saves a Question Display name and keeps the full Question in the editor', async () => {
  const calls = stubFetch({
    '/api/prompts/7': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('.jpx2-question-open').trigger('click');
  await wrapper.find('input[aria-label="Display name"]').setValue('Remote');
  expect(wrapper.find('.jpx2-question-name').text()).toBe('Is it remote?');
  await wrapper.findAll('button').find(button => button.text() === 'Save Prompt')!.trigger('click');
  await flushPromises();
  const put = calls.find(call => call.url === '/api/prompts/7')!;
  expect(JSON.parse(put.init!.body as string).questions[0].displayName).toBe('Remote');
});

test('JudgmentPage enables Save Prompt for a Question edit alone, also after an earlier save, and saves it', async () => {
  const calls = stubFetch({
    '/api/prompts/7': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const saveButton = () => wrapper.findAll('button').find(button => button.text() === 'Save Prompt')!;
  await wrapper.find('input[role="switch"]').setValue(false);
  await flushPromises();
  for (const instructions of ['Is it fully remote?', 'Is it remote worldwide?']) {
    expect((saveButton().element as HTMLButtonElement).disabled).toBe(true);
    if (wrapper.find('.jpx2-question-open').attributes('aria-expanded') !== 'true') await wrapper.find('.jpx2-question-open').trigger('click');
    await wrapper.find('#jpx2-instructions-1').setValue(instructions);
    expect((saveButton().element as HTMLButtonElement).disabled).toBe(false);
    await saveButton().trigger('click');
    await flushPromises();
    expect(JSON.parse(calls.filter(call => call.url === '/api/prompts/7').at(-1)!.init!.body as string).questions[0].instructions).toBe(instructions);
  }
});

test('JudgmentPage Prompt library shows archived Prompts until Hide archived is checked', async () => {
  stubFetch({
    '/api/prompts': [prompt, { ...prompt, id: 8, title: 'Old check', archived: true, enabled: false }],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const titles = () => wrapper.findAll('.jpx2-record-title').map(title => title.text());
  const hide = wrapper.find('input.jpx2-hide-archived');
  expect((hide.element as HTMLInputElement).checked).toBe(false);
  expect(titles()).toEqual(['Remote check', 'Old check']);
  await hide.setValue(true);
  expect(titles()).toEqual(['Remote check']);
});

test('JudgmentPage says when the Prompt library cannot load', async () => {
  stubFetch({});
  const router = createAppRouter(createMemoryHistory());
  await router.push('/judgment');
  const wrapper = mount(JudgmentPage, { global: { plugins: [router] } });
  await flushPromises();
  expect(wrapper.text()).toContain('Could not load the Prompt library');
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

test('JobDetailPage leads with the Job Judgment as one flat Question list, Stale answers dimmed', async () => {
  stubFetch({ '/api/jobs/': detail({}, [
    { prompt, state: 'Answered', answer: answered({ 1: { type: 'noul', noul: 0.1 } }), evaluatedAt: '2026-01-02T00:00:00.000Z' },
    { prompt: second, state: 'Stale', answer: answered({ 3: { type: 'noul', noul: 0.9 } }), evaluatedAt: '2026-01-01T00:00:00.000Z' },
    { prompt: third, state: 'Not judged', answer: null, evaluatedAt: null },
  ]) });
  const { wrapper } = await mountApp('/inbox/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE');
  const panels = wrapper.findAll('section.panel h2').map(heading => heading.text());
  expect(panels[0]).toBe('judgment');
  expect(panels.indexOf('description')).toBeGreaterThan(0);
  expect(wrapper.text()).not.toContain('Remote check');
  expect(wrapper.text()).not.toContain('Seniority');
  const lines = wrapper.findAll('.judgment-lines li');
  expect(lines.map(line => line.find('.judgment-question').text())).toEqual(['Is it remote?', 'Is it senior?', 'Is it lead?', 'Is it new?']);
  expect(lines[0]!.text()).toContain('no · 0.10');
  expect(lines[0]!.text()).toContain('Deal breaker');
  expect(lines[0]!.classes()).not.toContain('is-stale');
  expect(lines[1]!.classes()).toContain('is-stale');
  expect(lines[1]!.text()).toContain('yes · 0.90');
  expect(lines[1]!.text()).toContain('Stale');
  expect(lines[2]!.classes()).toContain('is-stale');
  expect(lines[2]!.text()).toContain('not asked in this version');
  expect(lines[3]!.text()).toContain('Not judged');
  expect(wrapper.find('.description-text h2').text()).toBe('About');
});

test('Judgment lines outside the Judgment screen show each Question by Display name or its first three words, with the full Question on hover and in a disclosure', async () => {
  const long = { ...question, id: 2, instructions: 'Does this Job allow working from abroad?', dealBreaker: false };
  const named = { ...long, id: 3, displayName: 'Abroad' };
  stubFetch({ '/api/jobs/': detail({}, [
    { prompt: { ...prompt, questions: [long, named] }, state: 'Not judged', answer: null, evaluatedAt: null },
  ]) });
  const { wrapper } = await mountApp('/inbox/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE');
  const labels = wrapper.findAll('details.judgment-question summary');
  expect(labels.map(label => label.text())).toEqual(['Does this Job', 'Abroad']);
  expect(labels.map(label => label.attributes('title'))).toEqual([long.instructions, long.instructions]);
  expect(wrapper.findAll('details.judgment-question .judgment-full-question').map(full => full.text())).toEqual([long.instructions, long.instructions]);
});

test('JobDetailPage says in one line when a Job is Not fetched or Invalid', async () => {
  for (const [state, text] of [['Not fetched', 'Not fetched · '], ['Invalid', 'Invalid · ']] as const) {
    stubFetch({ '/api/jobs/': detail({ state, description: null }, [{ prompt, state, answer: null, evaluatedAt: null }]) });
    const { wrapper } = await mountApp('/starred/aHR0cHM6Ly9leGFtcGxlLmNvbS9qb2JzLzE');
    expect(wrapper.find('.judgment-lines').exists()).toBe(false);
    expect(wrapper.find('.judgment-unusable').text()).toContain(text);
    expect(wrapper.text()).not.toContain('Is it remote?');
  }
});

test('JudgmentPage shows why the server refused Use in Inbox and leaves the switch off', async () => {
  const unused = { ...prompt, enabled: false, context: 'No pill' };
  stubFetch({
    '/api/prompts/7': new Response(JSON.stringify({ error: 'Fix these issues before using this Prompt in the Inbox: Insert the Job pill.' }), { status: 400 }),
    '/api/prompts': [unused],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const toggle = wrapper.find('input[role="switch"]');
  await toggle.setValue(true);
  await flushPromises();
  expect(wrapper.find('.jpx2-notice').text()).toBe('Fix these issues before using this Prompt in the Inbox: Insert the Job pill.');
  expect((toggle.element as HTMLInputElement).checked).toBe(false);
  expect(wrapper.text()).toContain('No Prompts in use in the Inbox');
});

test('JudgmentPage shows a failed JEV call loudly', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [{ url: 'https://example.com/a', title: 'Example Job', company: 'Example' }] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/preview': { results: [{ promptId: 7, outcome: { status: 'Failed', reason: 'JEV timed out.' } }] },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.find('.jpx2-result [role="alert"]').text()).toBe('JEV call failed · JEV timed out. Nothing was saved; run the preview again to retry.');
});

test('JudgmentPage previews a saved Prompt by id and waits for Save when the draft has changes', async () => {
  const calls = stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [{ url: 'https://example.com/a', title: 'Example Job', company: 'Example' }] },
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
  expect(JSON.parse(post.init!.body as string)).toEqual({ promptId: 7, jobUrl: 'https://example.com/a' });
  await wrapper.find('input[placeholder="Name this Prompt"]').setValue('Renamed');
  expect((wrapper.find('button.jpx2-run').element as HTMLButtonElement).disabled).toBe(true);
  expect(wrapper.find('.jpx2-save-note').text()).toBe('Save before previewing');
  const lookups = calls.filter(call => call.url === '/api/judgment/preview/answer');
  expect(lookups.every(call => !('prompt' in JSON.parse(call.init!.body as string)))).toBe(true);
});

const profile = { files: ['new.md', 'old/profile1.md'], selected: 'new.md', content: '# Jane Doe\n\nEngineer' };

test('ProfilePage shows the selected Profile as rendered Markdown with its path and a note, and no editor', async () => {
  stubFetch({ '/api/profile': profile });
  const { wrapper } = await mountApp('/profile');
  expect(wrapper.find('h1').text()).toBe('Profile');
  expect(wrapper.find('.profile-path').text()).toBe('new.md');
  expect(wrapper.find('.profile-content h1').text()).toBe('Jane Doe');
  expect(wrapper.findAll('select option').map(option => option.text())).toEqual(['new.md', 'old/profile1.md']);
  expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('new.md');
  expect(wrapper.text()).toContain('Stale');
  expect(wrapper.find('textarea').exists()).toBe(false);
  expect(wrapper.find('button').exists()).toBe(false);
});

test('ProfilePage switches Profile on selection without asking', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/profile/selected': () => ({ ...profile, selected: 'old/profile1.md', content: 'Old résumé' }),
    '/api/profile': profile,
  });
  const { wrapper } = await mountApp('/profile');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  const put = calls.find(call => call.init?.method === 'PUT')!;
  expect(put.url).toBe('/api/profile/selected');
  expect(JSON.parse(put.init!.body as string)).toEqual({ path: 'old/profile1.md' });
  expect(wrapper.find('.profile-path').text()).toBe('old/profile1.md');
  expect(wrapper.find('.profile-content').text()).toBe('Old résumé');
  expect(confirm).not.toHaveBeenCalled();
});

test('ProfilePage says when there is no Profile file and when loading fails', async () => {
  stubFetch({ '/api/profile': { files: [], selected: null, content: null } });
  expect((await mountApp('/profile')).wrapper.text()).toContain('No Profile files');
  stubFetch({});
  expect((await mountApp('/profile')).wrapper.text()).toContain('Could not load the Profile');
});

test('ProfilePage keeps the current Profile and reports a refused selection', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method === 'PUT'
    ? new Response(JSON.stringify({ error: 'Choose a Markdown file in the Profile folder' }), { status: 400 })
    : new Response(JSON.stringify(profile), { status: 200 })));
  const { wrapper } = await mountApp('/profile');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  expect(wrapper.text()).toContain('Choose a Markdown file in the Profile folder');
  expect(wrapper.find('.profile-path').text()).toBe('new.md');
});


test('Preview shows a stale picker error without claiming that JEV ran', async () => {
  stubFetch({
    '/api/prompts': [prompt],
    '/api/judgment/preview-jobs': { source: 'starred', jobs: [{ url: 'https://example.com/a', title: 'Job', company: 'Example' }] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/preview': new Response(JSON.stringify({ error: 'Preview Job not found. Reload to see the current choices.' }), { status: 404 }),
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.find('button.jpx2-run').trigger('click');
  await flushPromises();
  expect(wrapper.find('[role="alert"]').text()).toContain('Preview Job not found');
  expect(wrapper.text()).not.toContain('JEV call failed');
});
