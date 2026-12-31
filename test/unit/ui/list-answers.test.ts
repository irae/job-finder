// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';
import { applyBlockerPill, detailedJudgmentLines, eligibility, judgmentLines, ratingGauges } from '../../../ui/answers.ts';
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
  postedAt: null, locations: [], remote: null, hybrid: null, salary: null, state: null, incomplete: false, finalScore: null, finalScoreStale: false, lastJudged: null, starred: true, read: true, archived: false, judgments, ...flags,
});

test('list rows show answers as tags across Prompts, deal breakers in their own strip, without Prompt headings', async () => {
  stubFetch({
    '/api/jobs/counts': {},
    '/api/jobs?view=starred': { prompts: [prompt, second], jobs: [job(1, [
      { promptId: prompt.id, state: 'Answered', answer: answered({ 1: { type: 'noul', noul: 0.1 } }), evaluatedAt: '2026-01-02T00:00:00.000Z' },
      { promptId: second.id, state: 'Stale', answer: answered({ 3: { type: 'noul', noul: 0.9 } }), evaluatedAt: '2026-01-01T00:00:00.000Z' },
    ])] },
  });
  const { wrapper } = await mountApp('/starred');
  const row = wrapper.find('.job-list .job-row');
  expect(row.find('.deal-strip .tag-db').text()).toBe('Is it remote?deal breaker');
  const tags = row.findAll('.tags .tag');
  expect(tags.map(tag => tag.text())).toEqual(['Is it senior?', 'Is it lead? not asked in this version']);
  expect(tags[0]!.classes()).toEqual(expect.arrayContaining(['tag-yes', 'is-stale']));
  expect(tags[0]!.attributes('title')).toContain('Stale');
  expect(tags[1]!.classes()).toContain('tag-unasked');
  expect(wrapper.find('.judgment-lines').exists()).toBe(false);
  expect(row.text()).not.toContain('Remote check');
  expect(row.text()).not.toContain('Seniority');
});

test('every view shows the same tags, with Not judged as a quiet judge button and Unchecked or Invalid as a chip', async () => {
  const states = ['Not judged', 'Unchecked', 'Invalid'];
  const jobs = states.map((state, i) => job(i, [{ promptId: prompt.id, state, answer: null, evaluatedAt: null }], i ? { state } : {}));
  for (const view of ['inbox', 'starred']) {
    stubFetch({ '/api/jobs/counts': {}, [`/api/jobs?view=${view}`]: { prompts: [prompt], jobs } });
    const { wrapper } = await mountApp(`/${view}`);
    const rows = wrapper.findAll('.job-list .job-row');
    expect(rows[0]!.find('button.tag-judge').text()).toBe('Not judged');
    expect(rows[1]!.find('.state-chip').text()).toBe('Unchecked · no description yet');
    expect(rows[2]!.find('.state-chip').text()).toBe('Invalid · its Job Page has no usable description');
    expect(wrapper.text()).not.toContain('Answered 1');
    wrapper.unmount();
  }
});

test('Apply Blocker pill labels map only explicit negative states and retain their reason', () => {
  expect(applyBlockerPill('job-not-found', null)).toMatchObject({ label: 'Not found', tone: 'negative' });
  expect(applyBlockerPill('job-unavailable', 'Closed')).toMatchObject({ label: 'Unavailable', tone: 'negative', why: 'Closed' });
  expect(applyBlockerPill('job-closed', 'Filled')).toMatchObject({ label: 'Reported closed', tone: 'negative', why: 'Filled' });
  expect(applyBlockerPill('candidate-ineligible', 'Location')).toMatchObject({ label: 'Ineligible', tone: 'negative', why: 'Location' });
  expect(applyBlockerPill('other', 'Site error')).toMatchObject({ label: 'Other', tone: 'negative', why: 'Site error' });
  expect(applyBlockerPill(null, null)).toBeNull();
  expect(eligibility(95, true)).toBeNull();
  expect(eligibility(95, false)).toBeNull();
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
    displayName: 'Seniority', instructions: 'Rate Seniority fit for this role', promptTitle: 'Fit', kind: 'Rating', state: 'Answered', result: 'Top', dealBreaker: null,
    detail: { type: 'score', score: 4, maxLevel: 4, normalized: 1, confidence: 0.4 },
  });
  expect((seniority!.detail as { entries: unknown[] }).entries[4]).toEqual({ level: 4, probability: 0.4, label: 'Top', chosen: true });
  expect((seniority!.detail as { entries: { chosen: boolean }[] }).entries.filter(e => e.chosen)).toHaveLength(1);
  expect(domain).toMatchObject({ result: 'not asked in this version', detail: null });
  expect(choice).toMatchObject({ kind: 'Single choice', result: 'Vue', detail: { type: 'choice', confidence: 0.8, entries: [
    { option: 'Vue', probability: 0.9, chosen: true }, { option: 'React', probability: 0.1, chosen: false },
  ] } });
  expect(yesNo).toMatchObject({ displayName: 'Is it remote?', instructions: null, result: 'no', dealBreaker: true, detail: { type: 'noul', probability: 0.1, threshold: 0.5 } });
  expect(meta).toEqual([{ title: 'Fit', state: 'Answered', evaluatedAt: '2026-01-02T03:04:05.000Z', model: 'jev-x' }]);
});

test('Detailed preserves the saved scale for Stale Ratings after their levels change', () => {
  const changed = { ...scorePrompt, questions: [rating(11, 'Seniority', 3), rating(13, 'Solo', 2)] };
  const judgments = [saved('Stale', {
    11: scoreAnswer(3), 13: { ...scoreAnswer(0), legend: { 0: 'Only' }, probabilities: { 0: 1 } },
  }, { prompt: changed, staleRatings: { 11: 0.75, 13: null } })];
  const [seniority, solo] = detailedJudgmentLines(judgments).rows;
  expect(seniority).toMatchObject({ result: 'Higher', state: 'Stale', dealBreaker: null, detail: { score: 3, maxLevel: 4, normalized: 0.75 } });
  expect(solo).toMatchObject({ result: 'Only', detail: { maxLevel: 0, normalized: null } });
  expect(ratingGauges(judgmentLines(judgments)).map(gauge => gauge.value)).toEqual([75]);
});

test('detailedJudgmentLines resolves deal breakers for Stale answers like current ones, and keeps unanswered states', () => {
  const staleYes = detailedJudgmentLines([saved('Stale', { 1: { type: 'noul', noul: 0.9 } })]).rows;
  expect(staleYes[4]).toMatchObject({ result: 'yes', state: 'Stale', dealBreaker: false });
  const staleNo = detailedJudgmentLines([saved('Stale', { 1: { type: 'noul', noul: 0.1 } })]).rows;
  expect(staleNo[4]).toMatchObject({ result: 'no', state: 'Stale', dealBreaker: true });
  const unjudged = detailedJudgmentLines([{ ...saved('Not judged', {}), answer: null, evaluatedAt: null }]);
  expect(unjudged.rows.every(r => r.result === 'Not judged' && r.detail === null && r.dealBreaker === null)).toBe(true);
  expect(unjudged.meta).toEqual([{ title: 'Fit', state: 'Not judged', evaluatedAt: null, model: null }]);
});
