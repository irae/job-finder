import { expect, it } from 'vitest';
import { uniquePromptDigest } from '../../../src/judgment/evaluate.ts';
import type { PromptDraft } from '../../../src/judgment/prompt.ts';

it('identifies the JEV-facing Prompt and includes only a used Profile', () => {
  const question = { id: 1, kind: 'noul' as const, instructions: 'Can this Job be remote?', yes: 'Yes', no: 'No',
    criteria: [], threshold: 0.5, dealBreaker: false };
  const prompt: PromptDraft = { id: 1, title: 'Fit', summary: '', context: '<Job> <Profile>', enabled: true, archived: false,
    questions: [question] };
  const original = uniquePromptDigest(prompt, 'Profile A');
  expect(original).toMatch(/^[0-9a-f]{64}$/);
  expect(uniquePromptDigest(prompt, 'Profile B')).not.toBe(original);
  expect(uniquePromptDigest({ ...prompt, context: 'About <Job> <Profile>' }, 'Profile A')).not.toBe(original);
  expect(uniquePromptDigest({ ...prompt, questions: [{ ...question, instructions: 'Can this Job sponsor a visa?' }] }, 'Profile A')).not.toBe(original);
  expect(uniquePromptDigest({ ...prompt, questions: [{ ...question, threshold: 0.8, dealBreaker: true }] }, 'Profile A')).toBe(original);
  const withoutProfile = { ...prompt, context: '<Job>' };
  expect(uniquePromptDigest(withoutProfile, 'Profile A')).toBe(uniquePromptDigest(withoutProfile, 'Profile B'));
});
