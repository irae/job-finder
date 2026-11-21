// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', yes: '', no: '', dealBreaker: true, threshold: 0.5, criteria: [] };
const prompt = {
  id: 7, title: 'Remote check', summary: '', context: '<Job>', questions: [question],
  archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
};
const second = { ...prompt, id: 8, title: 'Seniority', questions: [
  { ...question, id: 3, instructions: 'Is it senior?', dealBreaker: false },
  { ...question, id: 4, instructions: 'Is it lead?', dealBreaker: false },
] };
const answered = (answers: object) => ({ status: 'Answered', model: 'jev-test', answers });
const job = (n: number, judgments: object[], flags: object = {}) => ({
  id: `id${n}`, url: `https://example.com/${n}`, title: `Job ${n}`, company: 'Example', lastSeen: '2026-01-01T00:00:00.000Z',
  postedAt: null, starred: true, read: true, archived: false, judgments, ...flags,
});

test('Starred rows list one compact line per Question across Prompts, without Prompt headings', async () => {
  stubFetch({
    '/api/jobs/counts': {},
    '/api/jobs?view=starred': { prompts: [prompt, second], jobs: [job(1, [
      { promptId: prompt.id, state: 'Answered', answer: answered({ 1: { type: 'noul', noul: 0.1 } }), evaluatedAt: '2026-01-02T00:00:00.000Z' },
      { promptId: second.id, state: 'Stale', answer: answered({ 3: { type: 'noul', noul: 0.9 } }), evaluatedAt: '2026-01-01T00:00:00.000Z' },
    ])] },
  });
  const { wrapper } = await mountApp('/starred');
  const lines = wrapper.findAll('.jobs-table .judgment-lines li');
  expect(lines.map(line => line.find('.judgment-question').text())).toEqual(['Is it remote?', 'Is it senior?', 'Is it lead?']);
  expect(lines[0]!.text()).toContain('no · 0.10');
  expect(lines[0]!.text()).toContain('Deal breaker');
  expect(lines[0]!.classes()).not.toContain('is-stale');
  expect(lines[1]!.classes()).toContain('is-stale');
  expect(lines[1]!.text()).toContain('yes · 0.90');
  expect(lines[1]!.text()).toContain('Stale');
  expect(lines[2]!.text()).toContain('not asked in this version');
  expect(wrapper.text()).not.toContain('Remote check');
  expect(wrapper.text()).not.toContain('Seniority');
});

test('Starred rows say Not judged, Not fetched or Invalid on each Question line', async () => {
  stubFetch({
    '/api/jobs/counts': {},
    '/api/jobs?view=starred': { prompts: [prompt], jobs: ['Not judged', 'Not fetched', 'Invalid'].map((state, i) => job(i, [{ promptId: prompt.id, state, answer: null, evaluatedAt: null }])) },
  });
  const { wrapper } = await mountApp('/starred');
  const lines = wrapper.findAll('.jobs-table tbody tr').map(row => row.find('.judgment-lines li').text());
  expect(lines[0]).toContain('Is it remote?');
  expect(lines.map((line, i) => line.includes(['Not judged', 'Not fetched', 'Invalid'][i]!))).toEqual([true, true, true]);
  expect(wrapper.find('.jobs-table .is-unjudged').exists()).toBe(true);
});

test('other views show one short summary per row instead of Question lines', async () => {
  const judgments = [
    { promptId: prompt.id, state: 'Answered', answer: answered({ 1: { type: 'noul', noul: 0.9 } }), evaluatedAt: '2026-01-02T00:00:00.000Z' },
    { promptId: second.id, state: 'Stale', answer: answered({ 3: { type: 'noul', noul: 0.9 } }), evaluatedAt: '2026-01-01T00:00:00.000Z' },
    { promptId: 9, state: 'Not judged', answer: null, evaluatedAt: null },
  ];
  stubFetch({
    '/api/jobs/counts': {},
    '/api/jobs?view=inbox': { jobs: [
      job(1, judgments), job(2, [{ promptId: prompt.id, state: 'Not fetched', answer: null, evaluatedAt: null }]), job(3, []),
    ] },
  });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.judgment-lines').exists()).toBe(false);
  const summaries = wrapper.findAll('.jobs-table tbody tr').map(row => row.find('.judgment-summary'));
  expect(summaries.map(summary => summary.exists() && summary.text())).toEqual(['Answered 1 · Stale 1 · Not judged 1', 'Not fetched', false]);
});
