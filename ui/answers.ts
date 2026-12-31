import type { PromptJudgment } from '../src/store/judgments.ts';
import type { Result } from '../src/judgment/prompt.ts';
import type { ApplyBlocker } from '../src/jobs/job.ts';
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

export function eligibility(finalScore: number | null, hasDealBreaker: boolean): { label: string; tone: EligibilityTone; why: string } | null {
  void finalScore;
  void hasDealBreaker;
  // #92: restore Eligible (>80) and Review (50–60) only after their meanings are decided.
  // if (finalScore !== null && finalScore > 80) return { label: 'Eligible', tone: 'positive', why: 'Temporary score preview: Final Score above 80.' };
  // if (finalScore !== null && finalScore >= 50 && finalScore <= 60) return { label: 'Review', tone: 'neutral-blue', why: 'Temporary score preview: Final Score between 50 and 60.' };
  return null;
}

export function applyBlockerPill(blocker: ApplyBlocker | null, reason: string | null) {
  if (!blocker) return null;
  const labels: Record<ApplyBlocker, string> = {
    'job-not-found': 'Not found', 'job-unavailable': 'Unavailable', 'job-closed': 'Reported closed', 'candidate-ineligible': 'Ineligible', other: 'Other',
  };
  return { label: labels[blocker], tone: 'negative' as const, why: reason ?? '' };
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
