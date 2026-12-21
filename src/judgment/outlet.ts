import { createHash } from 'node:crypto';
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

// Proves equal renderOutlet text only while the renderer's output is a function of exactly these inputs.
// Change the version when renderOutlet or its helpers print anything differently, so stored recipes stop matching.
export function outletRecipe(sources: { judgment: Pick<PromptJudgment, 'prompt' | 'state'>; answerDigest: string | null }[]) {
  const ordered = sources.toSorted((a, b) => a.judgment.prompt.id - b.judgment.prompt.id);
  return sha256(JSON.stringify(['outlet-1', ordered.map(({ judgment, answerDigest }) =>
    [judgment.prompt.id, includedQuestions(judgment), answerDigest ?? judgment.state])]));
}

export function outletEvidenceMatches(stored: OutletEvidence, current: { recipe: string | null; render: () => string }) {
  if (stored.outletRecipe !== null && stored.outletRecipe === current.recipe) return true;
  return stored.outletDigest !== null && stored.outletDigest === outletDigest(current.render());
}
