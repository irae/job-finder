// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const question = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', yes: '', no: '', dealBreaker: true, threshold: 0.5, criteria: [] };
const prompt = {
  id: 7, title: 'Remote check', summary: 'Only remote', context: '<Job>', questions: [question],
  archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z',
};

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
