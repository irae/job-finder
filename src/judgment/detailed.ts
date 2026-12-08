import type { PromptJudgment } from '../store/judgments.ts';
import { isDealBreaker, resolveAnswer, type Question } from './prompt.ts';

export function resolveJudgmentAnswer({ answer, staleRatings }: PromptJudgment, question: Question) {
  const raw = answer?.answers[question.id];
  if (!raw || raw.type !== question.kind) return null;
  const result = resolveAnswer(raw, question);
  if (result.kind === 'score' && staleRatings && Object.hasOwn(staleRatings, question.id)) {
    result.normalized = staleRatings[question.id]!;
  }
  return { raw, result, dealBreaker: isDealBreaker(question, raw) };
}

export const questionLabel = (question: Question) =>
  question.displayName?.trim() || question.instructions.trim().split(/\s+/).slice(0, 3).join(' ');

export const questionKinds = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' } as const;

export type YesNoDetail = { type: 'noul'; probability: number; threshold: number };
export type SingleChoiceDetail = {
  type: 'choice'; entries: { option: string; description: string | null; probability: number; chosen: boolean }[]; confidence: number | null;
};
export type RatingDetail = {
  type: 'score'; entries: { level: number; probability: number; label: string; chosen: boolean }[];
  score: number; maxLevel: number; normalized: number | null; confidence: number | null;
};
export type DebugDetail = YesNoDetail | SingleChoiceDetail | RatingDetail;

export function detailedJudgmentLines(judgments: PromptJudgment[]) {
  let ordinal = 0;
  const ordered = judgments.toSorted((a, b) => Number(!!b.finalScore) - Number(!!a.finalScore));
  const rows = ordered.flatMap(judgment => judgment.prompt.questions.map(question => {
    const { prompt, state, answer, finalScore } = judgment;
    const label = questionLabel(question);
    const base = {
      key: `${prompt.id}:${question.id}`, ordinal: String(++ordinal).padStart(2, '0'), displayName: label,
      instructions: label !== question.instructions.trim() ? question.instructions : null,
      promptTitle: prompt.title, kind: questionKinds[question.kind], state, ...(finalScore ? { finalScore } : {}),
    };
    const resolved = resolveJudgmentAnswer(judgment, question);
    if (!resolved) {
      return { ...base, result: answer ? 'not asked in this version' : state, dealBreaker: null as boolean | null, detail: null as DebugDetail | null };
    }
    const { raw, result, dealBreaker } = resolved;
    let detail: DebugDetail;
    if (raw.type === 'noul') detail = { type: 'noul', probability: raw.noul, threshold: question.threshold };
    else if (raw.type === 'choice') {
      const descriptions = new Map(question.criteria.map(item => [item.name.trim(), item.description.trim() || null]));
      detail = {
        type: 'choice', confidence: raw.confidence ?? null,
        entries: Object.entries(raw.probabilities).map(([option, probability]) => ({
          option, description: descriptions.get(option) ?? null, probability, chosen: option === raw.choice,
        })),
      };
    } else {
      const pick = Math.round(raw.score);
      const entries = Object.entries(raw.probabilities).map(([level, probability]) => ({
        level: Number(level), probability, label: raw.legend[Number(level)] ?? '', chosen: Number(level) === pick,
      }));
      detail = {
        type: 'score', score: raw.score, maxLevel: Math.max(0, ...entries.map(entry => entry.level)), confidence: raw.confidence ?? null,
        normalized: result.kind === 'score' ? result.normalized : null, entries,
      };
    }
    const text = result.kind === 'noul' ? (result.yes ? 'yes' : 'no') : result.kind === 'choice' ? result.option : result.label;
    return { ...base, result: text, dealBreaker: question.kind === 'noul' && question.dealBreaker ? dealBreaker : null, detail };
  }));
  const meta = ordered.map(({ prompt, state, answer, evaluatedAt, lastFailure }) => ({
    title: prompt.title, state, evaluatedAt, model: answer?.model ?? null, ...(lastFailure ? { lastFailure } : {}),
  }));
  return { rows, meta };
}

export type DetailedRow = ReturnType<typeof detailedJudgmentLines>['rows'][number];
