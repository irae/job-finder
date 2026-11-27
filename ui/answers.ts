import type { PromptJudgment } from '../src/store/judgments.ts';
import type { Result } from '../src/judgment/prompt.ts';
import { questionLabel, resolveJudgmentAnswer } from '../src/judgment/detailed.ts';

export { detailedJudgmentLines, questionKinds, questionLabel, type DebugDetail } from '../src/judgment/detailed.ts';

export function judgmentLines(judgments: PromptJudgment[]) {
  return judgments.filter(judgment => !judgment.finalScore).flatMap(judgment => judgment.prompt.questions.map(question => {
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
