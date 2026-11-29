import { expect, test } from 'vitest';
import { checkInPipelineOrder } from '../../../src/judgment/description-check.ts';
import type { DescriptionCheck } from '../../../src/store/description.ts';

async function order(intakeText: string | null, intakeCheck: DescriptionCheck | null, pageCheck: DescriptionCheck | null,
  intakeResult: DescriptionCheck | null = 'failed') {
  const steps: string[] = [];
  await checkInPipelineOrder({ intakeText, intakeCheck, pageCheck }, {
    intake: async text => { steps.push(`intake:${text}`); return intakeResult; },
    page: async () => { steps.push('page'); },
  });
  return steps;
}

test('Description Check checks Intake first and continues to the Job Page only when Intake is missing or resolves no', async () => {
  expect(await order('Intake text', null, null, 'passed')).toEqual(['intake:Intake text']);
  expect(await order('Intake text', null, null, 'failed')).toEqual(['intake:Intake text', 'page']);
  expect(await order('Intake text', null, null, null)).toEqual(['intake:Intake text']);
  expect(await order(null, null, null)).toEqual(['page']);
  expect(await order('Intake text', 'failed', null)).toEqual(['page']);
  expect(await order('Intake text', 'passed', null)).toEqual([]);
  expect(await order(null, null, 'failed')).toEqual([]);
});
