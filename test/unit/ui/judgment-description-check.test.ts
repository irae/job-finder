// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const yesNo = { id: 1, kind: 'noul' as const, instructions: 'Complete description?', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
const base = { summary: '', archived: false, enabled: false, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z' };
const check = { ...base, id: 20, title: 'Real posting', context: '<Job>', questions: [yesNo] };
const other = { ...base, id: 21, title: 'Other', context: '<Job>', questions: [{ ...yesNo, id: 2 }] };
const button = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper'], text: string) =>
  wrapper.findAll('button').find(item => item.text() === text)!;

test('JudgmentPage tags the Description Check Prompt and explains its disabled actions', async () => {
  stubFetch({
    '/api/prompts/': (init?: RequestInit) => JSON.parse(init!.body as string),
    '/api/prompts': [check, other],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: 20 },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'examples', jobs: [] },
  });
  const { wrapper } = await mountApp('/judgment');
  const records = wrapper.findAll('.jpx2-record');
  expect(records[0]!.get('.jpx2-record-tag').text()).toBe('Description Check');
  expect(records[1]!.find('.jpx2-record-tag').exists()).toBe(false);
  await records[0]!.trigger('click');
  const help = wrapper.get('.jpx2-description-check-help').text();
  expect(help).toContain('This is the Description Check Prompt.');
  expect(help).toContain('deselect it in Pipeline before archiving it or using it in the Inbox');
  const toggle = wrapper.get<HTMLInputElement>('input[role="switch"]');
  expect(toggle.element.disabled).toBe(true);
  expect(toggle.attributes('aria-describedby')).toBe('jpx2-guard-help');
  const archive = button(wrapper, 'Archive Prompt');
  expect(archive.attributes('disabled')).toBeDefined();
  expect(archive.attributes('aria-describedby')).toBe('jpx2-guard-help');
  await button(wrapper, 'Edit Markdown').trigger('click');
  await wrapper.get('[aria-label="Context template Markdown"]').setValue('<Job> <Profile>');
  expect(wrapper.get('.jpx2-run-issues').text()).toContain('Use only the Job and Job Metadata pills.');
  expect(button(wrapper, 'Save Prompt').attributes('disabled')).toBeDefined();
  await wrapper.get('[aria-label="Context template Markdown"]').setValue('Posting: <Job> <JobMetadata>');
  expect(button(wrapper, 'Save Prompt').attributes('disabled')).toBeUndefined();
});

test('JudgmentPage previews the Description Check Prompt against the chosen input from a switch after the Job picker', async () => {
  const job = { url: 'https://example.com/invalid', title: 'Broken', company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null };
  const calls = stubFetch({
    '/api/prompts': [check, { ...other, enabled: true }],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: 20 },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'starred', jobs: [{ ...job, url: 'https://example.com/starred' }] },
    '/api/judgment/preview/answer': { results: [] },
    '/api/judgment/preview': { results: [{ promptId: 20, outcome: { status: 'Not judged', reason: 'No Intake description' }, reused: false }] },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.findAll('.jpx2-record').find(record => record.text().includes('Real posting'))!.trigger('click');
  await flushPromises();
  const row = wrapper.get('.jpx2-picker-row');
  expect(row.find('#jpx2-group').exists()).toBe(true);
  expect(row.find('#jpx2-job').exists()).toBe(true);
  const inputSwitch = wrapper.get('.jpx2-preview-options fieldset');
  expect(inputSwitch.attributes('aria-label')).toBe('Description Check input');
  expect(inputSwitch.text()).toContain('Intake description');
  expect(inputSwitch.text()).toContain('Job Page');
  expect(inputSwitch.text()).toContain('Auto');
  expect(inputSwitch.attributes('disabled')).toBeUndefined();
  expect(wrapper.get<HTMLInputElement>('input[type="radio"][value="auto"]').element.checked).toBe(true);
  expect(wrapper.get<HTMLSelectElement>('#jpx2-job').element.value).toBe('https://example.com/starred');
  expect(wrapper.get<HTMLSelectElement>('#jpx2-group').element.value).toBe('starred');
  const options = wrapper.get('.jpx2-preview-options').text();
  expect(options).toContain('Run on every Job in this group');
  expect(options).toContain('Preview all Prompts in use');
  expect(wrapper.findAll<HTMLInputElement>('.jpx2-preview-options input[type="checkbox"]')[1]!.element.disabled).toBe(false);

  await wrapper.get('input[type="radio"][value="page"]').setValue();
  await button(wrapper, 'Run preview').trigger('click');
  await flushPromises();
  const sent = calls.filter(call => call.url === '/api/judgment/preview').map(call => JSON.parse(call.init!.body as string));
  expect(sent).toEqual([{ promptId: 20, jobUrl: 'https://example.com/starred', group: 'starred', input: 'page' }]);
  expect(wrapper.text()).toContain('No Intake description');

  await wrapper.findAll('.jpx2-record').find(record => record.text().includes('Other'))!.trigger('click');
  await flushPromises();
  expect(wrapper.find('[aria-label="Description Check input"]').exists()).toBe(true);
  expect(wrapper.get('fieldset[aria-label="Description Check input"]').attributes('disabled')).toBeDefined();
  expect(wrapper.get<HTMLInputElement>('input[type="radio"][value="auto"]').element.checked).toBe(true);
  expect(wrapper.get<HTMLSelectElement>('#jpx2-job').element.value).toBe('https://example.com/starred');
  expect(wrapper.findAll<HTMLInputElement>('.jpx2-preview-options input[type="checkbox"]')[1]!.element.disabled).toBe(false);
});

test('changing groups invalidates preview answers even when both groups contain the same URL', async () => {
  const url = 'https://example.com/shared';
  const calls = stubFetch({
    '/api/prompts': [check],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: 20 },
    '/api/judgment/preview-jobs': { group: 'starred', groups: ['starred', 'examples'], jobs: [{ url, title: 'Real Job', company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null }], starredUrls: [url] },
    '/api/judgment/preview-jobs?group=examples': { group: 'examples', groups: ['starred', 'examples'], jobs: [{ url, title: 'Example Job', company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null }], starredUrls: [url] },
    '/api/judgment/preview/answer': (init?: RequestInit) => {
      const group = JSON.parse(init!.body as string).group;
      return { results: [{ promptId: 20, outcome: { status: 'Not judged', reason: `${group} answer` }, reused: false }] };
    },
  });
  const { wrapper } = await mountApp('/judgment');
  await flushPromises();
  expect(wrapper.text()).toContain('starred answer');
  await wrapper.get<HTMLSelectElement>('#jpx2-group').setValue('examples');
  await flushPromises();
  expect(wrapper.text()).toContain('examples answer');
  expect(calls.filter(call => call.url === '/api/judgment/preview/answer')).toHaveLength(2);
});

test('batch results remain visible for the exact picker snapshot that was judged', async () => {
  const starred = { url: 'https://example.com/starred', title: 'Now excluded', company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null };
  let pickerCalls = 0;
  let batchStarted = false;
  stubFetch({
    '/api/prompts': [check],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: 20 },
    '/api/judgment/preview-jobs': () => {
      pickerCalls++;
      return batchStarted ? { group: 'starred', groups: ['starred'], jobs: [], starredUrls: [] }
        : { group: 'starred', groups: ['starred'], jobs: [starred], starredUrls: [starred.url] };
    },
    '/api/judgment/starred-batch/answer': { results: [] },
    '/api/judgment/starred-batch': { jobs: 1, prompts: 1, answered: 0, reused: 0, failed: 0, skipped: 1, unchecked: 0, invalid: 0,
      failures: [], problems: [], results: [{ url: starred.url, promptId: 20, outcome: { status: 'Not judged', reason: 'The Job Page is rate-limited.' }, reused: false }],
    },
  });
  const { wrapper } = await mountApp('/judgment');
  await wrapper.findAll<HTMLInputElement>('.jpx2-preview-options input[type="checkbox"]')[1]!.setValue(true);
  await flushPromises();
  const initialPickerCalls = pickerCalls;
  batchStarted = true;
  await button(wrapper, 'Run preview').trigger('click');
  await flushPromises();
  expect(pickerCalls).toBe(initialPickerCalls);
  expect(wrapper.text()).toContain('Now excluded');
  expect(wrapper.text()).toContain('Auto Description Check stopped');
});

test('the initially selected Description Check loads a group and can batch every Job in it', async () => {
  const job = { url: 'https://example.com/invalid', title: 'Broken', company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null };
  const starred = { ...job, url: 'https://example.com/starred', title: 'Starred fixture' };
  const calls = stubFetch({
    '/api/prompts': [check],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: 20 },
    '/api/judgment/preview-jobs': { starredUrls: [], group: 'starred', jobs: [starred] },
    '/api/judgment/preview/answer': { results: [] },
    '/api/judgment/starred-batch/answer': { results: [] },
    '/api/judgment/starred-batch': { jobs: 1, prompts: 1, answered: 0, reused: 0, failed: 0, skipped: 1, unchecked: 0, invalid: 0,
      failures: [], problems: [], results: [{ url: starred.url, promptId: 20, outcome: { status: 'Not judged', reason: 'This Job has no Intake description. Preview its Job Page instead.' }, reused: false }],
    },
  });
  const { wrapper } = await mountApp('/judgment');
  expect([...wrapper.get<HTMLSelectElement>('#jpx2-job').element.options].map(option => option.value)).toEqual([starred.url]);
  await wrapper.findAll<HTMLInputElement>('.jpx2-preview-options input[type="checkbox"]')[1]!.setValue(true);
  await flushPromises();
  expect(wrapper.text()).toContain('Running on all 1 Job in Starred.');
  const batchLookup = calls.find(call => call.url === '/api/judgment/starred-batch/answer')!;
  expect(JSON.parse(batchLookup.init!.body as string)).toEqual({ promptId: 20, group: 'starred', urls: [starred.url], input: 'auto' });
  await button(wrapper, 'Run preview').trigger('click');
  await flushPromises();
  const batch = calls.find(call => call.url === '/api/judgment/starred-batch')!;
  expect(JSON.parse(batch.init!.body as string)).toEqual({ promptId: 20, group: 'starred', urls: [starred.url], input: 'auto' });
  expect(wrapper.get('.toast .msg').text()).toBe('JEV batch skipped all 1 Job');
  expect(wrapper.get('#review [role="alert"]').text()).toContain('Auto Description Check stopped · This Job has no Intake description.');
  expect(wrapper.get('.jpx2-counters').text()).toContain('skipped1');

  await wrapper.get('input[type="radio"][value="page"]').setValue();
  await flushPromises();
  const pageLookup = calls.filter(call => call.url === '/api/judgment/starred-batch/answer').at(-1)!;
  expect(JSON.parse(pageLookup.init!.body as string)).toEqual({ promptId: 20, group: 'starred', urls: [starred.url], input: 'page' });
  expect(wrapper.find('#review [role="alert"]').exists()).toBe(false);
});

test('the input radios form one named group, and a pending batch keeps its results on the group it ran on', async () => {
  const job = (url: string, title: string) => ({ url, title, company: 'Co', locations: [], remote: null, hybrid: null, salary: null, postedAt: null });
  const starred = job('https://example.com/shared', 'Starred Job');
  let finish!: (report: unknown) => void;
  stubFetch({
    '/api/prompts': [check],
    '/api/pipeline': { finalScorePromptId: null, descriptionCheckPromptId: 20 },
    '/api/judgment/preview-jobs?group=examples': { group: 'examples', jobs: [job(starred.url, 'Example Job')], starredUrls: [starred.url] },
    '/api/judgment/preview-jobs': { group: 'starred', jobs: [starred], starredUrls: [starred.url] },
    '/api/judgment/starred-batch/answer': { results: [] },
    '/api/judgment/starred-batch': () => new Promise(resolve => { finish = resolve; }),
  });
  const { wrapper } = await mountApp('/judgment');
  await flushPromises();
  const names = wrapper.findAll<HTMLInputElement>('fieldset[aria-label="Description Check input"] input[type="radio"]').map(radio => radio.element.name);
  expect(names).toHaveLength(3);
  expect(new Set(names).size).toBe(1);
  expect(names[0]).not.toBe('');

  await wrapper.findAll<HTMLInputElement>('.jpx2-preview-options input[type="checkbox"]')[1]!.setValue(true);
  await flushPromises();
  await button(wrapper, 'Run preview').trigger('click');
  await flushPromises();
  expect(wrapper.get<HTMLSelectElement>('#jpx2-group').element.disabled).toBe(true);
  wrapper.get<HTMLSelectElement>('#jpx2-group').element.value = 'examples';
  await wrapper.get('#jpx2-group').trigger('change');
  await flushPromises();
  finish({ jobs: 1, prompts: 1, answered: 0, reused: 0, failed: 0, skipped: 1, unchecked: 0, invalid: 0, failures: [], problems: [],
    results: [{ url: starred.url, promptId: 20, outcome: { status: 'Not judged', reason: 'Starred batch answer' }, reused: false }] });
  await flushPromises();
  expect(wrapper.text()).toContain('Starred batch answer');
  expect(wrapper.get<HTMLSelectElement>('#jpx2-group').element.disabled).toBe(false);
});
