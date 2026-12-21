import { expect, test } from 'vitest';
import type { PromptJudgment } from '../../../src/store/judgments.ts';
import { outletDigest, outletEvidenceMatches, outletRecipe, renderOutlet } from '../../../src/judgment/outlet.ts';
import { inputDigest, prepareInput } from '../../../src/judgment/inputs.ts';
import type { JevInput } from '../../../src/judgment/jev.ts';
import type { Prompt } from '../../../src/judgment/prompt.ts';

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
  ({ id, title, summary: '', context: '<Job>', questions, archived: false, enabled: true, created: '', edited: '' }) as Prompt;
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

type Source = { judgment: PromptJudgment; answerDigest: string | null };
const source = (judgment: PromptJudgment, answerDigest: string | null = 'answer-a'): Source => ({ judgment, answerDigest });
function compare(read: Source[], now: Source[]) {
  const stored = { outletDigest: outletDigest(renderOutlet(read.map(item => item.judgment))), outletRecipe: outletRecipe(read) };
  let renders = 0;
  const fresh = outletEvidenceMatches(stored, {
    recipe: outletRecipe(now),
    render: () => { renders++; return renderOutlet(now.map(item => item.judgment)); },
  });
  return { fresh, renders };
}
const visaPrompt = (question: object, extra: object[] = []) => prompt(5, 'Eligibility', [question, ...extra]);
const visaAnswer = { 2: { type: 'noul', noul: 0.4 } };
const visaRead = source(judged(visaPrompt(visa), visaAnswer));

test('an unchanged recipe proves the Outlet without rendering, even after display-only edits', () => {
  const retitled = judged({ ...visaPrompt(visa), title: 'Renamed Prompt' }, visaAnswer, 'Stale');
  retitled.evaluatedAt = '2027-05-06T00:00:00.000Z';
  expect(compare([visaRead], [source(retitled)])).toEqual({ fresh: true, renders: 0 });
});

test('an included Threshold edit changes the Final Score input with and without a result flip, without rendering', () => {
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, threshold: 0.5 }), visaAnswer))])).toEqual({ fresh: false, renders: 0 });
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, threshold: 0.3 }), visaAnswer))])).toEqual({ fresh: false, renders: 0 });
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, dealBreaker: false }), visaAnswer))])).toEqual({ fresh: false, renders: 0 });
});

test('a local Threshold or Deal breaker edit keeps the ordinary input digest', () => {
  const job = { description: { state: null, text: 'A role' }, intake: null } as const;
  const candidate = { profile: '', preferences: '' };
  const digestOf = (question: object) => {
    const draft = visaPrompt(question);
    return inputDigest(draft, prepareInput(draft, job, candidate) as JevInput);
  };
  expect(digestOf({ ...visa, threshold: 0.3, dealBreaker: false })).toBe(digestOf(visa));
});

test('formatting and rounding boundaries match only when the printed text is equal', () => {
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, threshold: 0.601 }), visaAnswer))])).toEqual({ fresh: true, renders: 0 });
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, threshold: 0.594 }), visaAnswer))])).toEqual({ fresh: false, renders: 0 });
  const rounded = source(judged(visaPrompt(visa), { 2: { type: 'noul', noul: 0.4049 } }), 'answer-b');
  expect(compare([visaRead], [rounded])).toEqual({ fresh: true, renders: 1 });
  const across = source(judged(visaPrompt(visa), { 2: { type: 'noul', noul: 0.405 } }), 'answer-b');
  expect(compare([visaRead], [across])).toEqual({ fresh: false, renders: 1 });
});

test('excluding a Question changes the input; edits to an excluded Question do not', () => {
  const both = (first: object) => source(judged(visaPrompt(first, [visa]), { 1: { type: 'noul', noul: 0.9 }, ...visaAnswer }));
  const excluded = { ...remote, excludeFromFinalScore: true };
  expect(compare([both(remote)], [both(excluded)])).toEqual({ fresh: false, renders: 1 });
  expect(compare([both(excluded)], [both({ ...excluded, threshold: 0.95, displayName: 'Other' })])).toEqual({ fresh: true, renders: 0 });
});

test('display name and Question order changes the input; Prompt array order does not', () => {
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, displayName: 'Visa' }), visaAnswer))]).fresh).toBe(false);
  const answers = { 1: { type: 'noul', noul: 0.9 }, ...visaAnswer };
  expect(compare([source(judged(visaPrompt(remote, [visa]), answers))], [source(judged(visaPrompt(visa, [remote]), answers))]).fresh).toBe(false);
  const other = source(judged(prompt(7, 'Other', [{ ...remote, id: 9 }]), { 9: { type: 'noul', noul: 0.9 } }), 'answer-c');
  expect(compare([visaRead, other], [other, visaRead])).toEqual({ fresh: true, renders: 0 });
});

test('a missing Question or a missing answer changes the input', () => {
  const added = source(judged(visaPrompt(visa, [remote]), visaAnswer));
  expect(compare([visaRead], [added]).fresh).toBe(false);
  expect(renderOutlet([added.judgment])).toContain('not asked in this version');
  const unanswered = source({ prompt: visaPrompt(visa), state: 'Not judged', answer: null, evaluatedAt: null }, null);
  expect(compare([visaRead], [unanswered]).fresh).toBe(false);
  const unchecked = source({ prompt: visaPrompt(visa), state: 'Unchecked', answer: null, evaluatedAt: null }, null);
  expect(compare([unanswered], [unchecked])).toEqual({ fresh: false, renders: 1 });
});

test('a Stale Rating keeps its original scale in the comparison', () => {
  const ratingAnswer = { 4: { type: 'score', score: 2, confidence: 0.5, legend: { 0: 'Junior', 1: 'Mid', 2: 'Senior' }, probabilities: { 0: 0.1, 1: 0.2, 2: 0.7 } } };
  const read = source(judged(prompt(3, 'Fit', [seniority]), ratingAnswer));
  const resized = { ...seniority, criteria: [0, 1, 2, 3, 4].map(i => ({ id: 40 + i, name: `L${i}`, description: '' })) };
  const original = { ...judged(prompt(3, 'Fit', [resized]), ratingAnswer, 'Stale'), staleRatings: { 4: 1 } } as PromptJudgment;
  expect(compare([read], [source(original)])).toEqual({ fresh: true, renders: 1 });
  const rescaled = judged(prompt(3, 'Fit', [resized]), ratingAnswer, 'Stale');
  expect(compare([read], [source(rescaled)])).toEqual({ fresh: false, renders: 1 });
});

test('Single choice descriptions are evidence only for options in the answer', () => {
  const answer = { 3: { type: 'choice', choice: 'Vue', probabilities: { Vue: 0.7, React: 0.3 }, confidence: 0.8 } };
  const withCriteria = (criteria: object[]) => source(judged(prompt(3, 'Fit', [{ ...stack, criteria }]), answer, 'Stale'));
  const read = source(judged(prompt(3, 'Fit', [stack]), answer));
  expect(compare([read], [withCriteria([{ id: 30, name: 'Vue', description: 'Vue 2' }, stack.criteria[1]!])]).fresh).toBe(false);
  expect(compare([read], [withCriteria([...stack.criteria, { id: 32, name: 'Svelte', description: 'New option' }])]).fresh).toBe(true);
});

test('identical text from different answers matches; changed text from unchanged answers does not', () => {
  const sameText = source(judged(visaPrompt(visa), { 2: { type: 'noul', noul: 0.401 } }), 'answer-b');
  expect(compare([visaRead], [sameText])).toEqual({ fresh: true, renders: 1 });
  expect(compare([visaRead], [source(judged(visaPrompt({ ...visa, instructions: 'Visa sponsorship?' }), visaAnswer))]).fresh).toBe(false);
});

test('without a stored recipe the comparison renders', () => {
  const stored = { outletDigest: outletDigest(renderOutlet([visaRead.judgment])), outletRecipe: null };
  expect(outletEvidenceMatches(stored, { recipe: outletRecipe([visaRead]), render: () => renderOutlet([visaRead.judgment]) })).toBe(true);
  expect(outletEvidenceMatches({ outletDigest: null, outletRecipe: null }, { recipe: outletRecipe([visaRead]), render: () => '' })).toBe(false);
});

test('with unchanged current answers, every local edit is decided without rendering and agrees with the rendered text', () => {
  const relocation = { ...base, id: 6, kind: 'noul' as const, instructions: 'Relocation offered?' };
  const answers = {
    1: { type: 'noul', noul: 0.9 }, 2: { type: 'noul', noul: 0.5003 },
    3: { type: 'choice', choice: 'Vue', probabilities: { Vue: 0.7, React: 0.3 }, confidence: 0.8 },
    4: { type: 'score', score: 2, confidence: 0.5, legend: { 0: 'Junior', 1: 'Mid', 2: 'Senior' }, probabilities: { 0: 0.1, 1: 0.2, 2: 0.7 } },
  };
  const configs: Record<string, Record<number, object>> = {
    original: {},
    'sub-precision Threshold, no flip': { 1: { threshold: 0.504 } },
    'sub-precision Threshold with a flip': { 2: { threshold: 0.5004 } },
    'printed Threshold': { 1: { threshold: 0.6 } },
    'Deal breaker on an answered Question': { 1: { dealBreaker: true } },
    'Deal breaker and Threshold on a Question not asked': { 6: { dealBreaker: true, threshold: 0.9 } },
    'Rating Threshold and Deal breaker': { 4: { threshold: 0.9, dealBreaker: true } },
    'Single choice Threshold': { 3: { threshold: 0.1 } },
    'display name': { 1: { displayName: 'Fully remote' } },
    'display name equal to the instructions': { 1: { displayName: 'Is the role fully remote?' } },
  };
  const sources = (edits: Record<number, object>) => {
    const edit = <Q extends { id: number }>(question: Q) => ({ ...question, ...edits[question.id] });
    return [
      source(judged(prompt(5, 'Eligibility', [remote, { ...visa, threshold: 0.5 }, relocation].map(edit)), { 1: answers[1], 2: answers[2] }), 'answer-a'),
      source(judged(prompt(3, 'Fit', [stack, seniority].map(edit)), { 3: answers[3], 4: answers[4] }), 'answer-b'),
    ];
  };
  const text = (items: Source[]) => renderOutlet(items.map(item => item.judgment));
  for (const [readName, readEdits] of Object.entries(configs)) {
    for (const [nowName, nowEdits] of Object.entries(configs)) {
      const read = sources(readEdits);
      const now = sources(nowEdits);
      expect(compare(read, now), `${readName} → ${nowName}`).toEqual({ fresh: text(read) === text(now), renders: 0 });
    }
  }
  const pairs = Object.values(configs).map(edits => text(sources(edits)));
  expect(new Set(pairs).size, 'the sub-precision and unprinted edits keep the text').toBe(pairs.length - 4);
});

test('with unchanged answers, a changed set of included Questions or a Stale answer falls back to rendering', () => {
  const answers = { 1: { type: 'noul', noul: 0.9 }, ...visaAnswer };
  const both = (first: object, state = 'Answered') => source(judged(visaPrompt(first, [visa]), answers, state));
  expect(compare([both(remote)], [both({ ...remote, excludeFromFinalScore: true })])).toEqual({ fresh: false, renders: 1 });
  expect(compare([both(remote)], [both({ ...remote, threshold: 0.6 }, 'Stale')])).toEqual({ fresh: false, renders: 1 });
  expect(compare([both(remote)], [both({ ...remote, threshold: 0.504 }, 'Stale')])).toEqual({ fresh: true, renders: 1 });
});
