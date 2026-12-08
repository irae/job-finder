import { expect, test } from 'vitest';
import { inProcessPipelineQueue } from '../../../src/pipeline/queue.ts';

test('the async dispatcher drains Job IDs in enqueue order without duplicate pending entries', async () => {
  const queue = inProcessPipelineQueue();
  queue.enqueue('first');
  queue.enqueue('second');
  queue.enqueue('first');
  expect(queue.depth()).toBe(2);
  const first = queue.consume();
  expect(first).toBeInstanceOf(Promise);
  expect(await first).toBe('first');
  queue.enqueue('first');
  expect(await queue.consume()).toBe('second');
  expect(await queue.consume()).toBe('first');
  expect(await queue.consume()).toBeUndefined();
  expect(queue.depth()).toBe(0);
});
