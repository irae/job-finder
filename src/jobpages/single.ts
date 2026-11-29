import { isSuccess, type JobPageStore, type SavedJobPage } from '../store/job-pages.ts';
import { extractDescription } from './extract.ts';
import { refreshAfter, type PageFetcher } from './fetch.ts';

export function usablePageDescription(page: Pick<SavedJobPage, 'status' | 'description'>) {
  return isSuccess(page.status) && page.description?.trim() ? page.description : null;
}

export async function fetchAndSaveJobPage(pages: JobPageStore, fetchPage: PageFetcher, url: string,
  signal?: AbortSignal, now = () => new Date(), canSave?: () => boolean,
) {
  const cached = pages.get(url);
  const retryAt = pages.refreshAfter(url);
  const result = await fetchPage(url, signal, cached?.finalUrl);
  signal?.throwIfAborted();
  if ((canSave && !canSave()) || pages.get(url)?.rawFile !== cached?.rawFile || pages.refreshAfter(url) !== retryAt) return null;
  const at = now();
  if (result.kind === 'rate-limited') {
    const until = refreshAfter(result.retryAfter, at);
    pages.defer(url, result.status, until, at.toISOString());
    return { kind: 'deferred', refreshAfter: until } as const;
  }
  const page = { via: result.via, status: result.status, finalUrl: result.finalUrl, contentType: result.contentType, body: result.body, fetchedAt: at.toISOString() };
  const extracted = extractDescription(page);
  pages.save(url, page, extracted);
  return { kind: 'saved', status: page.status, description: extracted?.description ?? null } as const;
}
