import { setTimeout } from 'node:timers/promises';

export function jevRateLimitBackoff() {
  let retries = 0;
  return (retryAfterMs: number | null, now = Date.now()) => {
    const requested = retryAfterMs === null ? NaN : Math.max(1000, retryAfterMs);
    return Number.isFinite(new Date(now + requested).getTime()) ? requested
      : ([2000, 4000, 8000, 16_000, 30_000][retries++] ?? 60_000);
  };
}

export async function waitForRetry(ms: number, signal?: AbortSignal) {
  while (ms > 2_147_483_647) {
    await setTimeout(2_147_483_647, undefined, { signal });
    ms -= 2_147_483_647;
  }
  await setTimeout(ms, undefined, { signal });
}
