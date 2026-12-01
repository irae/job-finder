import { expect, test } from 'vitest';
import { descriptionCheckIssues, finalScoreIssues, inboxIssues, isDealBreaker, jevQuestions, parsePrompt, promptIssues, resolveAnswer, type PromptDraft, type Question } from '../../../src/judgment/prompt.ts';

const base: Question = { id: 1, kind: 'noul', instructions: 'Q', yes: '', no: '', dealBreaker: true, threshold: 0.7, criteria: [] };
const choice = (names: string[]): PromptDraft => ({
  id: 1, title: 'T', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ ...base, kind: 'choice', criteria: names.map((name, id) => ({ id: id + 1, name, description: '' })) }],
});

test('Question exclusion round-trips and defaults off for saved Questions without the setting', () => {
  const legacy = { id: 1, title: 'T', summary: '', context: '<Job>', archived: false, enabled: true,
    questions: [{ id: 1, kind: 'noul', instructions: 'Q', yes: '', no: '', dealBreaker: true, threshold: 0.7, criteria: [] }] };
  expect(parsePrompt(legacy)?.questions[0]?.excludeFromFinalScore).toBe(false);
  expect(parsePrompt({ ...legacy, questions: [{ ...legacy.questions[0], excludeFromFinalScore: true }] })?.questions[0]?.excludeFromFinalScore).toBe(true);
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
  expect(promptIssues({ ...prompt, context: '' })).toEqual(['Question 1 · Give each option a unique name.']);
  expect(inboxIssues({ ...prompt, context: '' })).toEqual(['Insert the Job pill.', 'Question 1 · Give each option a unique name.']);
  expect(inboxIssues(prompt)).toEqual(['Question 1 · Give each option a unique name.']);
});

test('ordinary Pipeline eligibility rejects Outlet even when the Prompt includes Job', () => {
  expect(inboxIssues({ ...choice(['a']), context: '<Job> <Outlet>' })).toEqual(['Remove the Outlet pill to use in the Pipeline.']);
});

test('Description Check and Final Score roles reject empty Questions', () => {
  const invalidNoul: PromptDraft = { id: 2, title: 'Check', summary: '', context: '<Job>', archived: false, enabled: false,
    questions: [{ ...base, instructions: '' }] };
  const invalidRating: PromptDraft = { id: 3, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
    questions: [{ ...base, kind: 'score', instructions: '', criteria: [{ id: 1, name: 'Low', description: '' }] }] };
  const invalidCriteria = { ...invalidRating, questions: [{ ...invalidRating.questions[0]!, instructions: 'Score this.', criteria: [{ id: 1, name: '  ', description: '' }] }] };
  expect(descriptionCheckIssues(invalidNoul)).toContain('Question 1 · Add instructions.');
  expect(finalScoreIssues(invalidRating)).toContain('Question 1 · Add instructions.');
  expect(finalScoreIssues(invalidCriteria)).toContain('Question 1 · Describe 1–10 levels.');
});

test('a Final Score Prompt is a non-archived Outlet Prompt with only Rating questions', () => {
  const rating: Question = { ...base, kind: 'score', criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] };
  const final: PromptDraft = { ...choice([]), context: '<Outlet>', questions: [rating] };
  expect(finalScoreIssues(final)).toEqual([]);
  expect(finalScoreIssues({ ...final, archived: true, enabled: true, context: '<Job>', questions: [] }))
    .toEqual(['Restore the Prompt.', 'Insert the Outlet pill.', 'Add a Rating question.']);
  expect(finalScoreIssues({ ...final, questions: [rating, base] })).toEqual(['Use only Rating questions.']);
});
