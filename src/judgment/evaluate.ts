import { createHash } from 'node:crypto';
import { JEV_MODEL, JevError, readJevResponse, type Answer, type Jev, type JevInput } from './jev.ts';
import { jevQuestion, promptIssue, type PromptDraft } from './prompt.ts';

export type Outcome =
  | { status: 'Skipped' | 'Failed'; reason: string }
  | ({ status: 'Answered'; answers: Record<number, Answer>; model: string } & JevInput);

export function prepare(prompt: PromptDraft, page: string, profile: string): JevInput | { reason: string } {
  const issue = promptIssue(prompt);
  if (issue) return { reason: issue };
  if (!page.trim()) return { reason: 'Missing cached Job Page.' };
  if (prompt.context.includes('<Profile>') && !profile.trim()) return { reason: 'Missing Profile content.' };
  return {
    state: prompt.context.replace(/<Job>|<Profile>/g, pill => pill === '<Job>' ? page : profile),
    questions: Object.fromEntries(prompt.questions.map(question => [question.id, jevQuestion(question)])),
  };
}

export function inputDigest(prompt: PromptDraft, input: JevInput) {
  return createHash('sha256').update(JSON.stringify([JEV_MODEL, prompt.context, input])).digest('hex');
}

export async function evaluate(jev: Jev, input: ReturnType<typeof prepare>): Promise<Outcome> {
  if ('reason' in input) return { status: 'Skipped', reason: input.reason };
  try {
    const result = readJevResponse(await jev(input), input.questions);
    if (!result) return { status: 'Failed', reason: 'JEV returned invalid or incomplete answers.' };
    return { status: 'Answered', ...input, ...result };
  } catch (error) {
    return {
      status: 'Failed',
      reason: error instanceof JevError ? error.message
        : error instanceof Error && error.name === 'TimeoutError' ? 'JEV timed out.' : 'Could not complete the JEV request.',
    };
  }
}
