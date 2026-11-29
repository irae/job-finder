import type { SavedAnswer } from './evaluate.ts';
import { prepareInput, type JobEvidence } from './inputs.ts';
import { resolveAnswer, type PromptDraft } from './prompt.ts';
import type { DescriptionCheck } from '../store/description.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import type { Jev } from './jev.ts';
import { jevRateLimitBackoff, waitForRetry } from './retry.ts';

export function descriptionCheckOrder(intakeText: string | null, intakeCheck: DescriptionCheck | null, pageCheck: DescriptionCheck | null) {
  return [
    ...(intakeText && intakeCheck === null ? ['intake' as const] : []),
    ...(pageCheck === null && intakeCheck !== 'passed' ? ['page' as const] : []),
  ];
}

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

export async function checkDescriptionOnce(judgments: JudgmentStore, jev: Jev,
  { url, prompt, intake, text }: { url: string; prompt: PromptDraft; intake: JobEvidence['intake']; text: string },
): Promise<SavedAnswer | { error: string } | null> {
  const input = prepareDescriptionCheckInput(prompt, intake, text);
  const { outcome } = await judgments.record({ url, prompt }, input, jev);
  if (outcome.status === 'Answered') return outcome;
  return outcome.status === 'Failed' ? { error: outcome.reason } : null;
}

export async function checkDescription(judgments: JudgmentStore, jev: Jev,
  { url, prompt, intake, text }: { url: string; prompt: PromptDraft; intake: JobEvidence['intake']; text: string },
  signal?: AbortSignal,
  canContinue?: () => boolean,
): Promise<SavedAnswer | null> {
  const input = prepareDescriptionCheckInput(prompt, intake, text);
  const retryDelay = jevRateLimitBackoff();
  while (!signal?.aborted && (!canContinue || canContinue())) {
    const { outcome, retryAfterMs } = await judgments.record({ url, prompt }, input, jev,
      { discardOnAbort: signal });
    if (signal?.aborted) return null;
    if (outcome.status === 'Answered') return outcome;
    if (retryAfterMs === undefined) {
      if (outcome.status !== 'Failed') console.error('Description Check could not run:', outcome.reason);
      return null;
    }
    try { await waitForRetry(retryDelay(retryAfterMs), signal); }
    catch (error) { if (!signal?.aborted) throw error; }
  }
  return null;
}
