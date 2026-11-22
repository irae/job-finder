// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';
import { detailedJudgmentLines, eligibility, judgmentLines, ratingGauges } from '../../../ui/answers.ts';
import type { PromptJudgment } from '../../../src/store/judgments.ts';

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

test('eligibility is a temporary score heuristic overridden by an Answered deal breaker', () => {
  expect(eligibility(81, false)).toMatchObject({ label: 'Eligible', tone: 'positive' });
  expect(eligibility(80, false)).toBeNull();
  expect(eligibility(60, false)).toMatchObject({ label: 'Review', tone: 'neutral-blue' });
  expect(eligibility(50, false)).toMatchObject({ label: 'Review', tone: 'neutral-blue' });
  expect(eligibility(49, false)).toBeNull();
  expect(eligibility(61, false)).toBeNull();
  expect(eligibility(null, false)).toBeNull();
  expect(eligibility(95, true)).toMatchObject({ label: 'Ineligible', tone: 'negative' });
  expect(eligibility(null, true)).toMatchObject({ label: 'Ineligible', tone: 'negative' });
});

const rating = (id: number, name: string, levels: number) => ({
  id, kind: 'score' as const, instructions: `Rate ${name} fit for this role`, displayName: name, yes: '', no: '', dealBreaker: false, threshold: 0.5,
  criteria: Array.from({ length: levels }, (_, i) => ({ id: id * 10 + i, name: `L${i}`, description: '' })),
});
const choiceQ = { ...question, id: 5, kind: 'choice' as const, instructions: 'Which stack?', dealBreaker: false };
const scorePrompt = { ...prompt, id: 20, title: 'Fit', questions: [rating(11, 'Seniority', 5), rating(12, 'Domain', 5), rating(13, 'Solo', 1), choiceQ, question] };
const legend = { 0: 'Low', 1: 'Mid', 2: 'High', 3: 'Higher', 4: 'Top' };
const scoreAnswer = (score: number) => ({ type: 'score' as const, score, confidence: 0.4, legend, probabilities: { 0: 0.1, 1: 0.1, 2: 0.2, 3: 0.2, 4: 0.4 } });
const saved = (state: PromptJudgment['state'], answers: object, extra: object = {}) => ({
  prompt: scorePrompt, state, evaluatedAt: '2026-01-02T03:04:05.000Z', answer: { status: 'Answered' as const, model: 'jev-x', answers }, ...extra,
}) as unknown as PromptJudgment;

test('ratingGauges keeps only multi-level Ratings, rounded 0-100 with colour thresholds', () => {
  const judgments = [saved('Answered', {
    11: scoreAnswer(4), 12: scoreAnswer(1.6), 13: { ...scoreAnswer(0), probabilities: { 0: 1 }, legend: { 0: 'Only' } },
    5: { type: 'choice', choice: 'Vue', probabilities: { Vue: 0.9, React: 0.1 }, confidence: 0.8 }, 1: { type: 'noul', noul: 0.9 },
  })];
  const gauges = ratingGauges(judgmentLines(judgments));
  expect(gauges.map(({ label, value, color, stale }) => ({ label, value, color, stale }))).toEqual([
    { label: 'Seniority', value: 100, color: '#db5b0b', stale: false },
    { label: 'Domain', value: 40, color: '#a77849', stale: false },
  ]);
  expect(gauges[0]!.title).toBe('Seniority: 100/100 · Top');
});

test('ratingGauges colours low values, flags Stale and uses stale ratings', () => {
  const judgments = [saved('Stale', { 11: scoreAnswer(1), 12: scoreAnswer(3) }, { staleRatings: { 11: 0.2, 12: 0.7 } })];
  const gauges = ratingGauges(judgmentLines(judgments));
  expect(gauges.map(g => [g.value, g.color, g.stale])).toEqual([[20, '#a89a85', true], [70, '#db5b0b', true]]);
  expect(gauges[1]!.title).toBe('Domain: 70/100 · Higher · Stale');
});

test('ratingGauges is empty without Ratings or without answers', () => {
  expect(ratingGauges(judgmentLines([{ ...saved('Not judged', {}), answer: null }]))).toEqual([]);
});

test('detailedJudgmentLines builds per-Question rows with raw probabilities', () => {
  const { rows, meta } = detailedJudgmentLines([saved('Answered', {
    11: scoreAnswer(4), 5: { type: 'choice', choice: 'Vue', probabilities: { Vue: 0.9, React: 0.1 }, confidence: 0.8 },
    1: { type: 'noul', noul: 0.1 },
  })]);
  expect(rows.map(r => r.ordinal)).toEqual(['01', '02', '03', '04', '05']);
  const [seniority, domain, , choice, yesNo] = rows;
  expect(seniority).toMatchObject({
    displayName: 'Seniority', instructions: 'Rate Seniority fit for this role', promptTitle: 'Fit', kind: 'Rating', state: 'Answered', result: 'Top', flags: [],
    detail: { type: 'score', score: 4, maxLevel: 4, normalized: 1, confidence: 0.4 },
  });
  expect((seniority!.detail as { entries: unknown[] }).entries[4]).toEqual({ level: 4, probability: 0.4, label: 'Top', chosen: true });
  expect((seniority!.detail as { entries: { chosen: boolean }[] }).entries.filter(e => e.chosen)).toHaveLength(1);
  expect(domain).toMatchObject({ result: 'not asked in this version', detail: null });
  expect(choice).toMatchObject({ kind: 'Single choice', result: 'Vue', detail: { type: 'choice', confidence: 0.8, entries: [
    { option: 'Vue', probability: 0.9, chosen: true }, { option: 'React', probability: 0.1, chosen: false },
  ] } });
  expect(yesNo).toMatchObject({ displayName: 'Is it remote?', instructions: null, result: 'no', flags: ['Deal breaker'], detail: { type: 'noul', probability: 0.1, threshold: 0.5 } });
  expect(meta).toEqual([{ title: 'Fit', state: 'Answered', evaluatedAt: '2026-01-02T03:04:05.000Z', model: 'jev-x' }]);
});

test('detailedJudgmentLines flags Stale and non-triggered deal-breaker Questions, and reports unanswered states', () => {
  const stale = detailedJudgmentLines([saved('Stale', { 1: { type: 'noul', noul: 0.9 } })]).rows;
  expect(stale[4]).toMatchObject({ result: 'yes', flags: ['Stale', 'deal-breaker Question'] });
  const unjudged = detailedJudgmentLines([{ ...saved('Not judged', {}), answer: null, evaluatedAt: null }]);
  expect(unjudged.rows.every(r => r.result === 'Not judged' && r.detail === null)).toBe(true);
  expect(unjudged.meta).toEqual([{ title: 'Fit', state: 'Not judged', evaluatedAt: null, model: null }]);
});
