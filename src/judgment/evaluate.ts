import { createHash } from 'node:crypto';
import { JEV_MODEL, JevError, isJevTimeout, jevRequestBody, readJevResponse, type Jev, type JevErrorKind, type JevInput } from './jev.ts';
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

export function uniquePromptDigest(prompt: PromptDraft, profile: string) {
  return createHash('sha256').update(JSON.stringify([
    JEV_MODEL, prompt.context, jevQuestions(prompt), prompt.context.includes('<Profile>') ? profile : '',
  ])).digest('hex');
}

type Evaluation = { httpStatus: number | null; retryAfterMs: number | null; requestBytes: number } & (
  { status: 'Failed'; reason: string; errorKind: JevErrorKind | null }
  | { answer: SavedAnswer; inputTokens: number | null; outputTokens: number | null; errorKind: null });

export async function evaluate(jev: Jev, input: JevInput): Promise<Evaluation> {
  const metadata: { httpStatus: number | null; retryAfterMs: null; requestBytes: number } = {
    httpStatus: null, retryAfterMs: null, requestBytes: Buffer.byteLength(jevRequestBody(input)),
  };
  try {
    const result = readJevResponse(await jev(input, status => { metadata.httpStatus = status; }), input.questions);
    if (!result) return { ...metadata, status: 'Failed', reason: 'JEV returned invalid or incomplete answers.', errorKind: 'invalid_response' };
    const { model, answers, inputTokens, outputTokens } = result;
    return { ...metadata, answer: { status: 'Answered', model, answers }, inputTokens, outputTokens, errorKind: null };
  } catch (error) {
    if (error instanceof JevError) {
      return { status: 'Failed', reason: error.message, errorKind: error.errorKind, httpStatus: error.httpStatus,
        retryAfterMs: error.retryAfterMs, requestBytes: error.requestBytes || metadata.requestBytes };
    }
    return isJevTimeout(error)
      ? { ...metadata, status: 'Failed', reason: 'JEV timed out.', errorKind: 'timeout' }
      : { ...metadata, status: 'Failed', reason: 'Could not complete the JEV request.', errorKind: 'network' };
  }
}
