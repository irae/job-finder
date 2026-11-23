import type { Unanswered } from './inputs.ts';
import { JevError, isJevTimeout, jevRequestBody, readJevResponse, type Jev, type JevErrorKind, type JevInput } from './jev.ts';
import type { Answer } from './prompt.ts';

export type SavedAnswer = { status: 'Answered'; answers: Record<number, Answer>; model: string };
export type Outcome = Unanswered | (SavedAnswer & JevInput & { evaluatedAt: string });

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
