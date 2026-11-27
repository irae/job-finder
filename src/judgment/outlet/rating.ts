import type { DetailedRow, RatingDetail } from '../detailed.ts';

const fixed = (value: number | null) => value === null ? '–' : value.toFixed(2);

export const renderRating = (row: DetailedRow, detail: RatingDetail) => [
  `Result: ${row.result}`,
  'Levels:',
  ...detail.entries.map(entry => `- ${entry.level}: ${fixed(entry.probability)}${entry.chosen ? ' (chosen)' : ''} ${entry.label}`),
  `Score: ${fixed(detail.score)} of 0–${detail.maxLevel}`,
  `Normalized: ${detail.normalized === null ? 'single level' : fixed(detail.normalized)}`,
  `Confidence: ${fixed(detail.confidence)}`,
].join('\n');
