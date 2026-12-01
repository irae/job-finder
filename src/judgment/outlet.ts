import type { PromptJudgment } from '../store/judgments.ts';
import { detailedJudgmentLines, type DetailedRow } from './detailed.ts';
import { renderRating } from './outlet/rating.ts';
import { renderSingleChoice } from './outlet/single-choice.ts';
import { renderYesNo } from './outlet/yes-no.ts';

const renderResult = (row: DetailedRow) =>
  row.detail?.type === 'noul' ? renderYesNo(row, row.detail)
  : row.detail?.type === 'choice' ? renderSingleChoice(row, row.detail)
  : row.detail?.type === 'score' ? renderRating(row, row.detail)
  : `Result: ${row.result}`;

export function renderOutlet(judgments: PromptJudgment[]) {
  const ordered = [...judgments].sort((a, b) => a.prompt.id - b.prompt.id);
  const included = ordered.map(judgment => ({
    ...judgment,
    prompt: { ...judgment.prompt, questions: judgment.prompt.questions.filter(question => !question.excludeFromFinalScore) },
  }));
  return detailedJudgmentLines(included).rows.map(row => [
    `## ${row.displayName}`,
    ...row.instructions ? [row.instructions.trim()] : [],
    renderResult(row),
  ].join('\n\n')).join('\n\n');
}
