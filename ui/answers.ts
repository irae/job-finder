import type { PromptJudgment } from '../src/store/judgments.ts';
import { isDealBreaker, resolveAnswer, type Question, type Result } from '../src/judgment/prompt.ts';

function resolveJudgmentAnswer({ answer, state, staleRatings }: PromptJudgment, question: Question) {
  const raw = answer?.answers[question.id];
  if (!raw || raw.type !== question.kind) return null;
  const result = resolveAnswer(raw, question);
  if (result.kind === 'score' && staleRatings && Object.hasOwn(staleRatings, question.id)) {
    result.normalized = staleRatings[question.id]!;
  }
  return { raw, result, dealBreaker: state === 'Answered' && isDealBreaker(question, raw) };
}

export const questionLabel = (question: Question) =>
  question.displayName?.trim() || question.instructions.trim().split(/\s+/).slice(0, 3).join(' ');

export function judgmentLines(judgments: PromptJudgment[]) {
  return judgments.flatMap(judgment => judgment.prompt.questions.map(question => {
    const { prompt, state, answer } = judgment;
    const key = `${prompt.id}:${question.id}`;
    const base = { key, question, state, dealBreaker: false, normalized: null, ratingLabel: null, result: null as Result | null, detail: null as string | null, notAsked: false };
    const resolved = resolveJudgmentAnswer(judgment, question);
    if (!resolved) return { ...base, notAsked: !!answer };
    const { raw, result, dealBreaker } = resolved;
    const detail = raw.type === 'noul' ? raw.noul.toFixed(2)
      : raw.type === 'choice' ? raw.probabilities[raw.choice]!.toFixed(2) : null;
    return {
      ...base, dealBreaker, result, detail,
      normalized: result.kind === 'score' ? result.normalized : null,
      ratingLabel: result.kind === 'score' ? result.label : null,
    };
  }));
}

export type EligibilityTone = 'negative' | 'positive' | 'neutral-blue';

// Temporary placeholder until real Eligibility rules land: a score/deal-breaker heuristic,
// not a judgment about remote hiring from the person's location or visa sponsorship.
export function eligibility(finalScore: number | null, hasDealBreaker: boolean): { label: string; tone: EligibilityTone; why: string } | null {
  if (hasDealBreaker) return { label: 'Ineligible', tone: 'negative', why: 'An answered deal breaker resolved to No.' };
  if (finalScore !== null && finalScore > 80) return { label: 'Eligible', tone: 'positive', why: 'Temporary score preview: Final Score above 80.' };
  if (finalScore !== null && finalScore >= 50 && finalScore <= 60) return { label: 'Review', tone: 'neutral-blue', why: 'Temporary score preview: Final Score between 50 and 60.' };
  return null;
}

type JudgmentLine = ReturnType<typeof judgmentLines>[number];

export function ratingGauges(lines: JudgmentLine[]) {
  return lines.flatMap(line => {
    if (line.normalized === null) return [];
    const value = Math.max(0, Math.min(100, Math.round(line.normalized * 100)));
    const label = questionLabel(line.question);
    const stale = line.state === 'Stale';
    return [{
      key: line.key, label, value, stale,
      color: value >= 70 ? '#db5b0b' : value >= 40 ? '#a77849' : '#a89a85',
      title: `${label}: ${value}/100${line.ratingLabel ? ` · ${line.ratingLabel}` : ''}${stale ? ' · Stale' : ''}`,
    }];
  });
}

export const questionKinds = { noul: 'Yes / No', score: 'Rating', choice: 'Single choice' } as const;

export type DebugDetail =
  | { type: 'noul'; probability: number; threshold: number }
  | { type: 'choice'; entries: { option: string; probability: number; chosen: boolean }[]; confidence: number | null }
  | { type: 'score'; entries: { level: number; probability: number; label: string; chosen: boolean }[];
      score: number; maxLevel: number; normalized: number | null; confidence: number | null };

export function detailedJudgmentLines(judgments: PromptJudgment[]) {
  let ordinal = 0;
  const rows = judgments.flatMap(judgment => judgment.prompt.questions.map(question => {
    const { prompt, state, answer } = judgment;
    const label = questionLabel(question);
    const base = {
      key: `${prompt.id}:${question.id}`, ordinal: String(++ordinal).padStart(2, '0'), displayName: label,
      instructions: label !== question.instructions.trim() ? question.instructions : null,
      promptTitle: prompt.title, kind: questionKinds[question.kind], state,
    };
    const resolved = resolveJudgmentAnswer(judgment, question);
    if (!resolved) {
      return { ...base, result: answer ? 'not asked in this version' : state, flags: state === 'Stale' ? ['Stale'] : [], detail: null as DebugDetail | null };
    }
    const { raw, result, dealBreaker } = resolved;
    const flags = [
      ...(state === 'Stale' ? ['Stale'] : []),
      ...(dealBreaker ? ['Deal breaker'] : []),
      ...(question.kind === 'noul' && question.dealBreaker && !dealBreaker ? ['deal-breaker Question'] : []),
    ];
    let detail: DebugDetail;
    if (raw.type === 'noul') detail = { type: 'noul', probability: raw.noul, threshold: question.threshold };
    else if (raw.type === 'choice') {
      detail = {
        type: 'choice', confidence: raw.confidence ?? null,
        entries: Object.entries(raw.probabilities).map(([option, probability]) => ({ option, probability, chosen: option === raw.choice })),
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
    return { ...base, result: text, flags, detail };
  }));
  const meta = judgments.map(({ prompt, state, answer, evaluatedAt }) => ({
    title: prompt.title, state, evaluatedAt, model: answer?.model ?? null,
  }));
  return { rows, meta };
}
