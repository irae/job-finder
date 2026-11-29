// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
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
    '/api/judgment/preview-jobs': { source: 'examples', jobs: [] },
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
