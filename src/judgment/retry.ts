import { setTimeout } from 'node:timers/promises';

export async function waitForRetry(ms: number, signal?: AbortSignal) {
  while (ms > 2_147_483_647) {
    await setTimeout(2_147_483_647, undefined, { signal });
    ms -= 2_147_483_647;
  }
  await setTimeout(ms, undefined, { signal });
}
