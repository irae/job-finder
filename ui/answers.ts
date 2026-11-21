import { isDealBreaker, resolveAnswer, type Answer, type PromptDraft, type Result } from '../src/judgment/prompt.ts';

export function answerRows(answers: Record<number, Answer>, prompt: PromptDraft) {
  return prompt.questions.flatMap(question => {
    const raw = answers[question.id];
    if (!raw) return [];
    const result = resolveAnswer(raw, question);
    const detail = raw.type === 'noul' ? raw.noul.toFixed(2)
      : raw.type === 'choice' ? raw.probabilities[raw.choice]!.toFixed(2) : null;
    return [{ question, result, dealBreaker: isDealBreaker(question, raw), detail }];
  });
}

export function resultText(result: Result, detail: string | null) {
  if (result.kind === 'noul') return `${result.yes ? 'yes' : 'no'} · ${detail}`;
  if (result.kind === 'choice') return `${result.option} · ${detail}`;
  return `${result.label} · ${result.normalized?.toFixed(2) ?? 'Single level'}`;
}
