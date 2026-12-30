import type { SavedAnswer } from './evaluate.ts';
import { prepareInput, type JobEvidence } from './inputs.ts';
import { resolveAnswer, type PromptDraft } from './prompt.ts';
import type { DescriptionCheck } from '../store/description.ts';

export function descriptionCheckEvidence(intake: JobEvidence['intake'], text: string): JobEvidence {
  return { intake, description: { state: null, text } };
}

export function prepareDescriptionCheckInput(prompt: PromptDraft, intake: JobEvidence['intake'], text: string) {
  return prepareInput(prompt, descriptionCheckEvidence(intake, text), { profile: '', preferences: '' });
}

export function resolveDescriptionCheck(prompt: PromptDraft, { answers }: SavedAnswer): DescriptionCheck {
  const question = prompt.questions[0]!;
  const result = resolveAnswer(answers[question.id]!, question);
  return result.kind === 'noul' && result.yes ? 'passed' : 'failed';
}
