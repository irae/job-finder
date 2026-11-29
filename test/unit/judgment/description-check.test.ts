import { expect, test } from 'vitest';
import { descriptionCheckOrder } from '../../../src/judgment/description-check.ts';

test('Description Check order checks Intake first and only continues to Job Page when needed', () => {
  expect(descriptionCheckOrder('Intake text', null, null)).toEqual(['intake', 'page']);
  expect(descriptionCheckOrder('Intake text', 'failed', null)).toEqual(['page']);
  expect(descriptionCheckOrder(null, null, null)).toEqual(['page']);
  expect(descriptionCheckOrder('Accepted Intake', 'passed', null)).toEqual([]);
  expect(descriptionCheckOrder(null, null, 'failed')).toEqual([]);
});
