// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', yes: '', no: '', dealBreaker: true, threshold: 0.5, criteria: [] };
const prompt = (id: number, title: string, enabled = true) => ({
  id, title, summary: '', context: '<Job>', questions: [question], archived: false, enabled,
  created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
});
const pickerJob = (name: string) => ({ url: `https://example.com/${name.toLowerCase()}`, title: name, company: 'Co',
  locations: [], remote: null, hybrid: null, salary: null, postedAt: null });
const starred = { source: 'starred', jobs: [pickerJob('A'), pickerJob('B')] };
const report = {
  jobs: 2, prompts: 2, answered: 1, reused: 2, failed: 1, notFetched: 3, invalid: 4,
  failures: [{ url: 'https://example.com/a', promptId: 7, reason: 'JEV timed out.' }],
  problems: [{ promptId: 8, reason: 'Missing Profile content.' }],
};
const batchButton = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper']) =>
  wrapper.findAll('button').find(button => button.text() === 'Judge all Starred Jobs')!;

test('the Judgment page offers a JEV batch for Starred Jobs only, and its confirm dialog shows Job and Prompt counts', async () => {
  const confirm = vi.fn((_message: string) => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/prompts': [prompt(7, 'Remote'), prompt(8, 'Senior'), prompt(9, 'Unused', false)],
    '/api/judgment/preview-jobs': starred,
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/run': report,
  });
  const { wrapper } = await mountApp('/judgment');
  expect(wrapper.text()).not.toContain('Judge all Jobs');
  expect(wrapper.findAll('h2').map(heading => heading.text())).toContain('jev batch · starred jobs');
  expect(batchButton(wrapper).text()).toBe('Judge all Starred Jobs');
  await batchButton(wrapper).trigger('click');
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0]![0]).toContain('JEV batch');
  expect(String(confirm.mock.calls[0]![0])).toContain('2 Starred Jobs');
  expect(String(confirm.mock.calls[0]![0])).toContain('2 Prompts');
  expect(calls.some(call => call.url === '/api/judgment/run')).toBe(false);
});

test('the JEV batch is disabled while no Job is Starred', async () => {
  stubFetch({
    '/api/prompts': [prompt(7, 'Remote')],
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [pickerJob('E')] },
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
  });
  const { wrapper } = await mountApp('/judgment');
  expect((batchButton(wrapper).element as HTMLButtonElement).disabled).toBe(true);
  expect(wrapper.text()).toContain('Star at least one Job to start a JEV batch.');
});

test('a confirmed JEV batch sends no Job list and reports every count, each failure reason and Prompt problems once', async () => {
  vi.stubGlobal('confirm', vi.fn(() => true));
  const calls = stubFetch({
    '/api/prompts': [prompt(7, 'Remote'), prompt(8, 'Senior')],
    '/api/judgment/preview-jobs': starred,
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/run': report,
  });
  const { wrapper } = await mountApp('/judgment');
  await batchButton(wrapper).trigger('click');
  await flushPromises();
  const post = calls.find(call => call.url === '/api/judgment/run')!;
  expect(post.init!.method).toBe('POST');
  expect(JSON.parse(post.init!.body as string)).toEqual({});
  const status = wrapper.get('.run-report[role="status"] dl');
  expect(status.findAll('dt, dd').map(item => item.text())).toEqual(['answered', '1', 'reused', '2', 'failed', '1', 'Not fetched', '3', 'Invalid', '4']);
  expect(wrapper.get('.toast .msg').text()).toContain('JEV batch finished with problems');
  expect(calls.slice(calls.indexOf(post) + 1).map(call => call.url)).toEqual(expect.arrayContaining([expect.stringMatching(/^\/api\/jobs\/counts/), '/api/status']));
  const alerts = wrapper.findAll('#review [role="alert"]').map(alert => alert.text());
  expect(alerts.join(' ')).toContain('Remote');
  expect(alerts.join(' ')).toContain('JEV timed out.');
  expect(alerts.join(' ')).toContain('https://example.com/a');
  expect(alerts.filter(text => text.includes('Missing Profile content.'))).toHaveLength(1);
  expect(alerts.join(' ')).toContain('Senior was not used in this JEV batch');
  expect(alerts.join(' ')).toContain('Start another JEV batch to retry.');
});

test('a refused JEV batch shows the server message as an alert', async () => {
  vi.stubGlobal('confirm', vi.fn(() => true));
  stubFetch({
    '/api/prompts': [prompt(7, 'Remote')],
    '/api/judgment/preview-jobs': starred,
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/run': new Response(JSON.stringify({ error: 'A JEV batch is already in progress' }), { status: 409 }),
  });
  const { wrapper } = await mountApp('/judgment');
  await batchButton(wrapper).trigger('click');
  await flushPromises();
  expect(wrapper.get('#review [role="alert"]').text()).toBe('A JEV batch is already in progress');
  expect(wrapper.get('.toast .msg').text()).toBe('JEV batch could not complete · A JEV batch is already in progress');
});

test('a clean JEV batch shows a completion toast and stays locked until the report arrives', async () => {
  vi.stubGlobal('confirm', vi.fn(() => true));
  let finish!: (value: typeof report) => void;
  const pending = new Promise<typeof report>(resolve => { finish = resolve; });
  const calls = stubFetch({
    '/api/prompts': [prompt(7, 'Remote')],
    '/api/judgment/preview-jobs': starred,
    '/api/judgment/preview/answer': { results: [{ promptId: 7, outcome: null }] },
    '/api/judgment/run': () => pending,
  });
  const { wrapper } = await mountApp('/judgment');
  const button = batchButton(wrapper);
  await button.trigger('click');
  expect((button.element as HTMLButtonElement).disabled).toBe(true);
  expect(button.text()).toBe('Judging Starred Jobs…');
  await button.trigger('click');
  expect(calls.filter(call => call.url === '/api/judgment/run')).toHaveLength(1);
  finish({ ...report, failed: 0, problems: [], failures: [] });
  await flushPromises();
  expect(wrapper.get('.toast .msg').text()).toBe('JEV batch complete · 1 answered · 2 reused');
  expect((button.element as HTMLButtonElement).disabled).toBe(false);
});
