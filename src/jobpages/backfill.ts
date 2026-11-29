import { extractDescription } from './extract.ts';
import { jobPageFetcher, postingApi, refreshAfter, type PageFetcher } from './fetch.ts';
import type { JobPageStore } from '../store/job-pages.ts';

export interface BackfillOptions {
  pages: JobPageStore;
  log: (line: string) => void;
  fetchPage?: PageFetcher;
  signal?: AbortSignal;
  now?: () => Date;
}

export async function backfillJobPages({ pages, log, fetchPage = jobPageFetcher(), signal, now = () => new Date() }: BackfillOptions) {
  const plan = pages.plan(now().toISOString(), page => page.via === 'http' && (postingApi(page.url) ?? postingApi(page.finalUrl)) !== null);
  const saved: string[] = [];
  const httpErrors: { url: string; status: number }[] = [];
  const deferrals: { url: string; refreshAfter: string }[] = [];
  const failures: { url: string; error: string }[] = [];
  log(`Jobs: ${plan.total}`);
  log(`Cached: ${plan.cached}`);
  log(`Deferred: ${plan.deferred}`);
  log(`Due: ${plan.due.length}`);

  let attempted = 0;
  const counts = () => `saved ${saved.length}, http errors ${httpErrors.length}, deferred ${deferrals.length}, failed ${failures.length}`;
  for (const url of plan.due) {
    if (signal?.aborted) break;
    attempted++;
    try {
      const result = await fetchPage(url, signal, pages.get(url)?.finalUrl);
      const at = now();
      if (result.kind === 'rate-limited') {
        const until = refreshAfter(result.retryAfter, at);
        pages.defer(url, result.status, until, at.toISOString());
        deferrals.push({ url, refreshAfter: until });
      } else {
        // Any HTTP response except 429 is saved, including 404 and other error statuses; only rate limits defer.
        const page = { via: result.via, status: result.status, finalUrl: result.finalUrl, contentType: result.contentType, body: result.body, fetchedAt: at.toISOString() };
        const extracted = extractDescription(page);
        pages.save(url, page, extracted);
        pages.recordCheck(url, extracted?.description.trim() ? 'passed' : 'failed');
        if (result.status >= 400) httpErrors.push({ url, status: result.status });
        else saved.push(url);
      }
    } catch (error) {
      if (signal?.aborted) break;
      failures.push({ url, error: error instanceof Error ? error.message : String(error) });
    }
    if (attempted % 20 === 0) log(`[${attempted}/${plan.due.length}] ${counts()}`);
  }

  const interrupted = signal?.aborted ?? false;
  log(interrupted ? `Interrupted after ${attempted}/${plan.due.length} attempts: ${counts()}` : `Done, ${attempted} attempts: ${counts()}`);
  if (httpErrors.length) log(`HTTP error pages (saved):\n${httpErrors.map(e => `  ${e.status} ${e.url}`).join('\n')}`);
  if (failures.length) log(`Failures (nothing saved):\n${failures.map(f => `  ${f.url}: ${f.error}`).join('\n')}`);
  if (deferrals.length) log(`Deferrals (rate limited, not cached):\n${deferrals.map(d => `  ${d.url} until ${d.refreshAfter}`).join('\n')}`);
  return { plan, attempted, interrupted, saved, httpErrors, deferrals, failures };
}
