import { expect, test } from 'vitest';
import { isDealBreaker, jevQuestions, promptIssues, resolveAnswer, type PromptDraft, type Question } from '../../../src/judgment/prompt.ts';

const base: Question = { id: 1, kind: 'noul', instructions: 'Q', yes: '', no: '', dealBreaker: true, threshold: 0.7, criteria: [] };
const choice = (names: string[]): PromptDraft => ({
  id: 1, title: 'T', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ ...base, kind: 'choice', criteria: names.map((name, id) => ({ id: id + 1, name, description: '' })) }],
});

test('choice options are sorted so equivalent orderings send the same wire question', () => {
  expect(JSON.stringify(jevQuestions(choice(['b', 'a'])))).toBe(JSON.stringify(jevQuestions(choice(['a', 'b']))));
});

test('a noul resolves yes at its threshold and a deal breaker only below it', () => {
  expect(resolveAnswer({ type: 'noul', noul: 0.7 }, base)).toEqual({ kind: 'noul', yes: true });
  expect(isDealBreaker(base, { type: 'noul', noul: 0.7 })).toBe(false);
  expect(isDealBreaker(base, { type: 'noul', noul: 0.69 })).toBe(true);
  expect(isDealBreaker({ ...base, dealBreaker: false }, { type: 'noul', noul: 0 })).toBe(false);
});

test('reports each issue that blocks a run', () => {
  const prompt = choice(['a', 'a']);
  expect(promptIssues({ ...prompt, context: '' })).toEqual(['Insert the Job pill.', 'Question 1 · Give each option a unique name.']);
});
