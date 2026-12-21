import { createHash } from 'node:crypto';
import type { SavedAnswer } from './evaluate.ts';
import { answerSortFacts } from './inputs.ts';
import type { Answer } from './prompt.ts';
import type { PromptJudgment } from '../store/judgments.ts';
import { detailedJudgmentLines, type DetailedRow } from './detailed.ts';
import { renderRating } from './outlet/rating.ts';
import { renderSingleChoice } from './outlet/single-choice.ts';
import { renderYesNo } from './outlet/yes-no.ts';

export type OutletSource = { judgment: PromptJudgment; answerDigest: string | null };
export type OutletEvidence = { outletDigest: string | null; outletRecipe: string | null };

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const includedQuestions = (judgment: Pick<PromptJudgment, 'prompt'>) => judgment.prompt.questions.filter(question => !question.excludeFromFinalScore);

const renderResult = (row: DetailedRow) =>
  row.detail?.type === 'noul' ? renderYesNo(row, row.detail)
  : row.detail?.type === 'choice' ? renderSingleChoice(row, row.detail)
  : row.detail?.type === 'score' ? renderRating(row, row.detail)
  : `Result: ${row.result}`;

export function renderOutlet(judgments: PromptJudgment[]) {
  const ordered = [...judgments].sort((a, b) => a.prompt.id - b.prompt.id);
  const included = ordered.map(judgment => ({ ...judgment, prompt: { ...judgment.prompt, questions: includedQuestions(judgment) } }));
  return detailedJudgmentLines(included).rows.map(row => [
    `## ${row.displayName}`,
    ...row.instructions ? [row.instructions.trim()] : [],
    renderResult(row),
  ].join('\n\n')).join('\n\n');
}

export const outletDigest = (text: string) => sha256(text);

export const answerDigest = (outcome: string, definition: string) => sha256(JSON.stringify([outcome, definition]));

type RecipeSource = {
  judgment: Pick<PromptJudgment, 'prompt' | 'state'> & { answer?: SavedAnswer | null };
  answerDigest: string | null;
  noul?: Record<number, number> | null;
};

const placeholders: Record<'score' | 'choice', Answer> = {
  score: { type: 'score', score: 0, legend: { 0: '' }, probabilities: {}, confidence: 0 },
  choice: { type: 'choice', choice: '', probabilities: {}, confidence: 0 },
};

// A recipe has three digests. The first proves equal renderOutlet text only while the renderer's output is a function of exactly
// these inputs; change the version when renderOutlet or its helpers print anything differently, so stored recipes stop matching.
// The second names the answers and included Questions. The third renders the Outlet with every answer reduced to what
// configuration can change in the text: whether a Yes / No probability meets the Threshold. Both are left out when an answer is
// Stale. Otherwise JEV-facing configuration is the same on both sides, so with equal answers the text is equal exactly when
// the third digest is.
export function outletRecipe(sources: RecipeSource[], printedCache?: Map<string, string>) {
  const ordered = sources.toSorted((a, b) => a.judgment.prompt.id - b.judgment.prompt.id);
  const evidence = ordered.map(({ judgment, answerDigest }) => answerDigest ?? judgment.state);
  const full = sha256(JSON.stringify(['outlet-2', ordered.map(({ judgment }, i) => [judgment.prompt.id, includedQuestions(judgment), evidence[i]])]));
  if (ordered.some(({ judgment, answerDigest }) => answerDigest !== null && judgment.state === 'Stale')) return full;
  const answers = sha256(JSON.stringify(['outlet-2', ordered.map(({ judgment }, i) =>
    [judgment.prompt.id, includedQuestions(judgment).map(question => question.id), evidence[i]])]));
  const reduced = ordered.map(({ judgment: { prompt, state, answer }, answerDigest, noul }): PromptJudgment => {
    if (answerDigest === null) return { prompt, state, answer: null, evaluatedAt: null };
    const probabilities = noul !== undefined ? noul : answer ? answerSortFacts(prompt, answer).noulProbabilities : null;
    const answers = Object.fromEntries(prompt.questions.flatMap((question): [number, Answer][] => {
      if (question.kind !== 'noul') return [[question.id, placeholders[question.kind]]];
      const probability = probabilities?.[question.id];
      return probability === undefined ? [] : [[question.id, { type: 'noul', noul: probability >= question.threshold ? 1 : -1 }]];
    }));
    return { prompt, state: 'Answered', answer: { status: 'Answered', model: '', answers }, evaluatedAt: null };
  });
  const key = JSON.stringify(reduced.map(judgment => [judgment.prompt.id, judgment.state, judgment.answer?.answers ?? null]));
  let printed = printedCache?.get(key);
  if (printed === undefined) {
    printed = sha256(renderOutlet(reduced));
    printedCache?.set(key, printed);
  }
  return `${full} ${answers} ${printed}`;
}

export function outletEvidenceMatches(stored: OutletEvidence, current: { recipe: string | null; render: () => string }) {
  const [full, answers, printed] = stored.outletRecipe?.split(' ') ?? [];
  const [currentFull, currentAnswers, currentPrinted] = current.recipe?.split(' ') ?? [];
  if (full !== undefined && full === currentFull) return true;
  if (answers !== undefined && answers === currentAnswers) return printed === currentPrinted;
  return stored.outletDigest !== null && stored.outletDigest === outletDigest(current.render());
}
