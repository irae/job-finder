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
    if (!answer) return { key, question, state, text: state, dealBreaker: false, normalized: null };
    if (!raw || raw.type !== question.kind) return { key, question, state, text: 'not asked in this version', dealBreaker: false, normalized: null };
    const { result, detail, dealBreaker } = answerRow(question, raw);
    if (result.kind === 'score' && staleRatings && Object.hasOwn(staleRatings, question.id)) {
      result.normalized = staleRatings[question.id]!;
    }
    return {
      key, question, state, text: resultText(result, detail), dealBreaker: state === 'Answered' && dealBreaker,
      normalized: result.kind === 'score' ? result.normalized : null,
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
