import { createHash } from 'node:crypto';
import { JEV_MODEL, JevError, readJevResponse, type Jev, type JevInput } from './jev.ts';
import { jevQuestions, promptIssue, type Answer, type PromptDraft } from './prompt.ts';
import type { JobDescription } from '../store/description.ts';

export type SavedAnswer = { status: 'Answered'; answers: Record<number, Answer>; model: string };
export type Unanswered = { status: 'Not fetched' | 'Invalid' | 'Not judged' | 'Failed'; reason: string };
export type Outcome = Unanswered | (SavedAnswer & JevInput & { evaluatedAt: string });

export function prepare(prompt: PromptDraft, description: JobDescription, profile: string): JevInput | Unanswered {
  if (description.state) {
    return { status: description.state, reason: description.state === 'Invalid'
      ? 'The Job Page has no usable description.' : 'The Job Page has not been fetched yet.' };
  }
  const issue = promptIssue(prompt);
  if (issue) return { status: 'Not judged', reason: issue };
  if (prompt.context.includes('<Profile>') && !profile.trim()) return { status: 'Not judged', reason: 'Missing Profile content.' };
  return {
    state: prompt.context.replace(/<Job>|<Profile>/g, pill => pill === '<Job>' ? description.text : profile),
    questions: jevQuestions(prompt),
  };
}

export function inputDigest(prompt: PromptDraft, input: JevInput) {
  return createHash('sha256').update(JSON.stringify([JEV_MODEL, prompt.context, input])).digest('hex');
}

type Evaluation = { status: 'Failed'; reason: string }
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
