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
  return detailedJudgmentLines(ordered).rows.map(row => [
    `## ${row.displayName}`,
    ...row.instructions ? [row.instructions.trim()] : [],
    `Prompt: ${row.promptTitle} · ${row.kind}`,
    renderResult(row),
  ].join('\n\n')).join('\n\n');
}
