import { createHash } from 'node:crypto';
import { JEV_MODEL, JevError, readJevResponse, type Jev, type JevInput } from './jev.ts';
import { jevQuestions, promptIssue, type Answer, type PromptDraft } from './prompt.ts';

export type SavedAnswer = { status: 'Answered'; answers: Record<number, Answer>; model: string };
export type Outcome = { status: 'Skipped' | 'Failed'; reason: string } | (SavedAnswer & JevInput);

export function prepare(prompt: PromptDraft, description: string, profile: string): JevInput | { reason: string } {
  const issue = promptIssue(prompt);
  if (issue) return { reason: issue };
  if (!description.trim()) return { reason: 'Job has no description.' };
  if (prompt.context.includes('<Profile>') && !profile.trim()) return { reason: 'Missing Profile content.' };
  return {
    state: prompt.context.replace(/<Job>|<Profile>/g, pill => pill === '<Job>' ? description : profile),
    questions: jevQuestions(prompt),
  };
}

export function inputDigest(prompt: PromptDraft, input: JevInput) {
  return createHash('sha256').update(JSON.stringify([JEV_MODEL, prompt.context, input])).digest('hex');
}

type Evaluation = Exclude<Outcome, { status: 'Answered' }>
  | { answer: SavedAnswer; inputTokens: number | null; outputTokens: number | null };

export async function evaluate(jev: Jev, input: JevInput): Promise<Evaluation> {
  try {
    const result = readJevResponse(await jev(input), input.questions);
    if (!result) return { status: 'Failed', reason: 'JEV returned invalid or incomplete answers.' };
    const { model, answers, inputTokens, outputTokens } = result;
    return { answer: { status: 'Answered', model, answers }, inputTokens, outputTokens };
  } catch (error) {
    return {
      status: 'Failed',
      reason: error instanceof JevError ? error.message
        : error instanceof Error && error.name === 'TimeoutError' ? 'JEV timed out.' : 'Could not complete the JEV request.',
    };
  }
}
