import type { DetailedRow, YesNoDetail } from '../detailed.ts';

export const renderYesNo = (row: DetailedRow, detail: YesNoDetail) => [
  `Result: ${row.result}`,
  ...row.dealBreaker === null ? [] : [`Deal breaker: ${row.dealBreaker ? 'yes' : 'no'}`],
  `Probability: ${detail.probability.toFixed(2)}`,
  `Threshold: ${detail.threshold.toFixed(2)}`,
].join('\n');
