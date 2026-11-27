import type { DetailedRow, SingleChoiceDetail } from '../detailed.ts';

const fixed = (value: number | null) => value === null ? '–' : value.toFixed(2);

export const renderSingleChoice = (row: DetailedRow, detail: SingleChoiceDetail) => [
  `Result: ${row.result}`,
  'Options:',
  ...detail.entries.map(entry =>
    `- ${fixed(entry.probability)}${entry.chosen ? ' (chosen)' : ''} ${entry.option}${entry.description ? `: ${entry.description}` : ''}`),
  `Confidence: ${fixed(detail.confidence)}`,
].join('\n');
