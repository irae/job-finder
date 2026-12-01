import { expect, test } from 'vitest';
import type { PromptJudgment } from '../../../src/store/judgments.ts';
import { renderOutlet } from '../../../src/judgment/outlet.ts';

const base = { yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
const remote = { ...base, id: 1, kind: 'noul' as const, instructions: 'Is the role fully remote?', displayName: 'Remote' };
const visa = { ...base, id: 2, kind: 'noul' as const, instructions: 'Visa offered?', dealBreaker: true, threshold: 0.6 };
const stack = {
  ...base, id: 3, kind: 'choice' as const, instructions: 'Which stack?', displayName: 'Stack',
  criteria: [{ id: 30, name: 'Vue', description: 'Vue 3 front end' }, { id: 31, name: 'React', description: '' }],
};
const seniority = {
  ...base, id: 4, kind: 'score' as const, instructions: 'Rate seniority fit', displayName: 'Seniority',
  criteria: [0, 1, 2].map(i => ({ id: 40 + i, name: `L${i}`, description: '' })),
};
const prompt = (id: number, title: string, questions: object[]) =>
  ({ id, title, summary: '', context: '<Job>', questions, archived: false, enabled: true, created: '', edited: '' });
const judged = (p: ReturnType<typeof prompt>, answers: object, state = 'Answered') =>
  ({ prompt: p, state, evaluatedAt: '2026-01-02T03:04:05.000Z', answer: { status: 'Answered', model: 'jev-x', answers } }) as unknown as PromptJudgment;

const eligibility = judged(prompt(5, 'Eligibility', [remote, visa]), { 1: { type: 'noul', noul: 0.9 }, 2: { type: 'noul', noul: 0.4 } });
const fit = judged(prompt(3, 'Fit', [stack, seniority]), {
  3: { type: 'choice', choice: 'Vue', probabilities: { Vue: 0.7, React: 0.3 }, confidence: 0.8 },
  4: { type: 'score', score: 2, confidence: 0.5, legend: { 0: 'Junior', 1: 'Mid', 2: 'Senior' }, probabilities: { 0: 0.1, 1: 0.2, 2: 0.7 } },
}, 'Stale');

test('renderOutlet renders every Question type in Prompt ID order without UI-only metadata', () => {
  expect(renderOutlet([eligibility, fit])).toBe(`## Stack

Which stack?

Result: Vue
Options:
- 0.70 (chosen) Vue: Vue 3 front end
- 0.30 React
Confidence: 0.80

## Seniority

Rate seniority fit

Result: Senior
Levels:
- 0: 0.10 Junior
- 1: 0.20 Mid
- 2: 0.70 (chosen) Senior
Score: 2.00 of 0–2
Normalized: 1.00
Confidence: 0.50

## Remote

Is the role fully remote?

Result: yes
Probability: 0.90
Threshold: 0.50

## Visa offered?

Result: no
Deal breaker: yes
Probability: 0.40
Threshold: 0.60`);
});

test('renderOutlet omits excluded Questions and their answers without affecting included evidence', () => {
  const excluded = { ...remote, excludeFromFinalScore: true };
  const withExcluded = judged(prompt(5, 'Eligibility', [excluded, visa]), {
    1: { type: 'noul', noul: 0.9 }, 2: { type: 'noul', noul: 0.4 },
  });
  const text = renderOutlet([withExcluded]);
  expect(text).not.toContain('Is the role fully remote?');
  expect(text).not.toContain('Probability: 0.90');
  expect(text).toContain('Visa offered?');
  expect(text).toContain('Deal breaker: yes');
});

test('renderOutlet reflects Threshold and Deal breaker changes', () => {
  const passed = judged(prompt(5, 'Eligibility', [{ ...visa, threshold: 0.3 }]), { 2: { type: 'noul', noul: 0.4 } });
  expect(renderOutlet([passed])).toContain('Result: yes\nDeal breaker: no\nProbability: 0.40\nThreshold: 0.30');
  const plain = judged(prompt(5, 'Eligibility', [{ ...visa, dealBreaker: false }]), { 2: { type: 'noul', noul: 0.4 } });
  expect(renderOutlet([plain])).not.toContain('Deal breaker');
});

test('renderOutlet preserves Question instructions that mention Prompt metadata', () => {
  const withPromptText = { ...remote, instructions: 'Prompt: make no assumptions' };
  const text = renderOutlet([judged(prompt(1, 'Eligibility', [withPromptText]), {
    1: { type: 'noul', noul: 0.9 },
  })]);
  expect(text).toContain('Prompt: make no assumptions');
  expect(text).not.toContain('Prompt: Eligibility · Yes / No');
});

test('renderOutlet omits stale marks, timestamps and models, and handles single-level Ratings', () => {
  const solo = { ...seniority, criteria: [{ id: 40, name: 'Only', description: '' }] };
  const text = renderOutlet([judged(prompt(1, 'Solo', [solo]), {
    4: { type: 'score', score: 0, confidence: 1, legend: { 0: 'Only' }, probabilities: { 0: 1 } },
  }, 'Stale')]);
  expect(text).toContain('Score: 0.00 of 0–0\nNormalized: single level\nConfidence: 1.00');
  expect(text).not.toMatch(/stale|2026|jev-x/i);
});
