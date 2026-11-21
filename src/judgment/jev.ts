import { isObject, isProbability, type Answer, type JevQuestion } from './prompt.ts';

export type JevInput = { state: string; questions: Record<number, JevQuestion> };
export type Jev = (input: JevInput) => Promise<unknown>;

export const JEV_MODEL = 'jev-1.14.0';

export async function callJev(input: JevInput) {
  if (!process.env.TYPESAFE_API_KEY) {
    try { process.loadEnvFile(new URL('../../.env', import.meta.url)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new JevError('Could not load .env for JEV.');
    }
  }
  const key = process.env.TYPESAFE_API_KEY;
  if (!key) throw new JevError('JEV is not configured: set TYPESAFE_API_KEY.');
  const response = await fetch('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: JEV_MODEL, ...input }),
    signal: AbortSignal.timeout(60_000),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    const hint = response.status === 413 ? ' Request too large.'
      : response.status === 400 || response.status === 422 ? ' JEV rejected the request.' : '';
    throw new JevError(`JEV returned HTTP ${response.status}.${hint}`);
  }
  return response.json();
}

export class JevError extends Error {}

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
