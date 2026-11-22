import type { PromptJudgment } from '../src/store/judgments.ts';
import { isDealBreaker, resolveAnswer, type Answer, type PromptDraft, type Question, type Result } from '../src/judgment/prompt.ts';

function answerRow(question: Question, raw: Answer) {
  const result = resolveAnswer(raw, question);
  const detail = raw.type === 'noul' ? raw.noul.toFixed(2)
    : raw.type === 'choice' ? raw.probabilities[raw.choice]!.toFixed(2) : null;
  return { question, result, dealBreaker: isDealBreaker(question, raw), detail };
}

export const questionLabel = (question: Question) =>
  question.displayName?.trim() || question.instructions.trim().split(/\s+/).slice(0, 3).join(' ');

export function answerRows(answers: Record<number, Answer>, prompt: PromptDraft) {
  return prompt.questions.flatMap(question => {
    const raw = answers[question.id];
    return raw ? [answerRow(question, raw)] : [];
  });
}

export function resultText(result: Result, detail: string | null) {
  if (result.kind === 'noul') return `${result.yes ? 'yes' : 'no'} · ${detail}`;
  if (result.kind === 'choice') return `${result.option} · ${detail}`;
  return `${result.label} · ${result.normalized?.toFixed(2) ?? 'Single level'}`;
}

export function judgmentLines(judgments: PromptJudgment[]) {
  return judgments.flatMap(({ prompt, state, answer, staleRatings }) => prompt.questions.map(question => {
    const key = `${prompt.id}:${question.id}`;
    const raw = answer?.answers[question.id];
    const base = { key, question, state, dealBreaker: false, normalized: null, ratingLabel: null, result: null as Result | null, detail: null as string | null, notAsked: false };
    if (!answer) return { ...base, text: state };
    if (!raw || raw.type !== question.kind) return { ...base, text: 'not asked in this version', notAsked: true };
    const { result, detail, dealBreaker } = answerRow(question, raw);
    if (result.kind === 'score' && staleRatings && Object.hasOwn(staleRatings, question.id)) {
      result.normalized = staleRatings[question.id]!;
    }
    return {
      ...base, text: resultText(result, detail), dealBreaker: state === 'Answered' && dealBreaker, result, detail,
      normalized: result.kind === 'score' ? result.normalized : null,
      ratingLabel: result.kind === 'score' ? result.label : null,
    };
  }));
}

export function judgmentSummary(judgments: Pick<PromptJudgment, 'state'>[]) {
  const states = ['Answered', 'Stale', 'Not judged', 'Not fetched', 'Invalid'] as const;
  return states.flatMap(state => {
    const count = judgments.filter(judgment => judgment.state === state).length;
    return count ? [`${state}${state === 'Not fetched' || state === 'Invalid' ? '' : ` ${count}`}`] : [];
  }).join(' · ');
}

export type EligibilityTone = 'negative' | 'positive' | 'neutral-blue';

// TEMPORARY placeholder heuristic: real Eligibility rules are not designed yet. This only fills the
// visual slot from the Final Score and Answered deal breakers; replace it once real rules land.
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
  const rows = judgments.flatMap(({ prompt, state, answer }) => prompt.questions.map(question => {
    const label = questionLabel(question);
    const raw = answer?.answers[question.id];
    const base = {
      key: `${prompt.id}:${question.id}`, ordinal: String(++ordinal).padStart(2, '0'), displayName: label,
      instructions: label !== question.instructions.trim() ? question.instructions : null,
      promptTitle: prompt.title, kind: questionKinds[question.kind], state,
    };
    if (!raw || raw.type !== question.kind || (state !== 'Answered' && state !== 'Stale')) {
      const notAsked = !!answer && (state === 'Answered' || state === 'Stale');
      return { ...base, result: notAsked ? 'not asked in this version' : state, flags: state === 'Stale' ? ['Stale'] : [], detail: null as DebugDetail | null };
    }
    const result = resolveAnswer(raw, question);
    const dealBreaker = state === 'Answered' && isDealBreaker(question, raw);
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
      detail = {
        type: 'score', score: raw.score, maxLevel: question.criteria.length - 1, confidence: raw.confidence ?? null,
        normalized: result.kind === 'score' ? result.normalized : null,
        entries: Object.entries(raw.probabilities).map(([level, probability]) => ({
          level: Number(level), probability, label: raw.legend[Number(level)] ?? '', chosen: Number(level) === pick,
        })),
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
