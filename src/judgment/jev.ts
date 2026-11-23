import { isObject, isProbability, type Answer, type JevQuestion } from './prompt.ts';

export type JevInput = { state: string; questions: Record<number, JevQuestion> };
export type Jev = (input: JevInput, onHttpStatus?: (status: number) => void) => Promise<unknown>;

export const JEV_MODEL = 'jev-1.14.0';

export type JevErrorKind = 'http' | 'timeout' | 'invalid_response' | 'network';

export function jevRequestBody(input: JevInput) {
  return JSON.stringify({ model: JEV_MODEL, ...input });
}

function retryAfter(header: string | null) {
  const value = header?.trim() ?? '';
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000;
    return Number.isSafeInteger(ms) ? ms : null;
  }
  const httpDate = /^[A-Za-z]+, \d{2}[ -][A-Za-z]{3}[ -]\d{2,4} \d{2}:\d{2}:\d{2} GMT$/.test(value)
    || /^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(value);
  const date = httpDate ? Date.parse(value) : NaN;
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

export function isJevTimeout(error: unknown) {
  return error instanceof Error && error.name === 'TimeoutError';
}

export async function callJev(input: JevInput, onHttpStatus?: (status: number) => void) {
  const body = jevRequestBody(input);
  const requestBytes = Buffer.byteLength(body);
  if (!process.env.TYPESAFE_API_KEY) {
    try { process.loadEnvFile(new URL('../../.env', import.meta.url)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new JevError('Could not load .env for JEV.', { requestBytes });
    }
  }
  const key = process.env.TYPESAFE_API_KEY;
  if (!key) throw new JevError('JEV is not configured: set TYPESAFE_API_KEY.', { requestBytes });
  let httpStatus: number | null = null;
  try {
    const response = await fetch('https://api.typesafe.ai/v1/systemone', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(60_000),
      redirect: 'error',
    });
    httpStatus = response.status;
    onHttpStatus?.(httpStatus);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const hint = httpStatus === 413 ? ' Request too large.'
        : httpStatus === 400 || httpStatus === 422 ? ' JEV rejected the request.' : '';
      throw new JevError(`JEV returned HTTP ${httpStatus}.${hint}`, { requestBytes, errorKind: 'http', httpStatus,
        retryAfterMs: httpStatus === 429 ? retryAfter(response.headers.get('Retry-After')) : null });
    }
    return await response.json();
  } catch (error) {
    if (error instanceof JevError) throw error;
    if (isJevTimeout(error)) throw new JevError('JEV timed out.', { requestBytes, errorKind: 'timeout', httpStatus });
    if (httpStatus !== null && error instanceof SyntaxError) {
      throw new JevError('JEV returned invalid or incomplete answers.', { requestBytes, errorKind: 'invalid_response', httpStatus });
    }
    throw new JevError('Could not complete the JEV request.', { requestBytes, errorKind: 'network', httpStatus });
  }
}

export class JevError extends Error {
  readonly requestBytes: number;
  readonly errorKind: JevErrorKind | null;
  readonly httpStatus: number | null;
  readonly retryAfterMs: number | null;

  constructor(message: string, { requestBytes = 0, errorKind = null, httpStatus = null, retryAfterMs = null }:
    Partial<Pick<JevError, 'requestBytes' | 'errorKind' | 'httpStatus' | 'retryAfterMs'>> = {}) {
    super(message);
    this.requestBytes = requestBytes;
    this.errorKind = errorKind;
    this.httpStatus = httpStatus;
    this.retryAfterMs = retryAfterMs;
  }
}

export function readJevResponse(value: unknown, questions: JevInput['questions']) {
  if (!isObject(value) || typeof value.model !== 'string' || !value.model.trim() || !isObject(value.answers)) return null;
  const answers: Record<number, Answer> = {};
  for (const [id, question] of Object.entries(questions)) {
    const answer = value.answers[id];
    if (!isObject(answer) || !matches(question, answer)) return null;
    answers[Number(id)] = answer;
  }
  const usage = isObject(value.usage) ? value.usage : {};
  const tokenCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  return { model: value.model, answers, inputTokens: tokenCount(usage.input_tokens), outputTokens: tokenCount(usage.output_tokens) };
}

function matches(question: JevQuestion, answer: Record<string, unknown>): answer is Answer {
  if (answer.type !== question.type) return false;
  if (question.type === 'noul') return isProbability(answer.noul);
  const probabilities = answer.probabilities;
  if (!isProbability(answer.confidence) || !isObject(probabilities)) return false;
  if (question.type === 'choice') {
    return typeof answer.choice === 'string' && Object.hasOwn(question.criteria, answer.choice)
      && Object.keys(question.criteria).every(option => Object.hasOwn(probabilities, option) && isProbability(probabilities[option]));
  }
  const legend = answer.legend;
  return typeof answer.score === 'number' && answer.score >= 0 && answer.score <= question.criteria.length - 1 &&
    isObject(legend) && question.criteria.every((_, i) => typeof legend[i] === 'string' && isProbability(probabilities[i]));
}
