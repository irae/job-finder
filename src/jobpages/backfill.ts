import { jobPageFetcher, postingApi, type PageFetcher } from './fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from './single.ts';
import { checkDescription, descriptionCheckEvidence, resolveDescriptionCheck } from '../judgment/description-check.ts';
import type { JobEvidence } from '../judgment/inputs.ts';
import type { Jev } from '../judgment/jev.ts';
import type { PromptDraft } from '../judgment/prompt.ts';
import { intakeDescription } from '../store/description.ts';
import type { JobPageStore, SavedJobPage } from '../store/job-pages.ts';
import type { JudgmentStore } from '../store/judgments.ts';

export interface BackfillOptions {
  pages: JobPageStore;
  judgments: JudgmentStore;
  jev: Jev;
  log: (line: string) => void;
  fetchPage?: PageFetcher;
  signal?: AbortSignal;
  now?: () => Date;
}

function intakeCheckNow(judgments: JudgmentStore, prompt: PromptDraft, url: string, intake: JobEvidence['intake']) {
  const text = intakeDescription(intake);
  if (!text) return null;
  const saved = judgments.previewAnswer({ url, prompt }, descriptionCheckEvidence(intake, text), { profile: '', preferences: '' });
  return saved?.status === 'Answered' ? resolveDescriptionCheck(prompt, saved) : 'stale';
}

function selectJobs(pages: JobPageStore, judgments: JudgmentStore, prompt: PromptDraft | null) {
  if (!prompt) return pages.uncheckedJobUrls();
  return pages.jobsWithoutPassedPage().filter(url => {
    const job = pages.descriptionChecks(url);
    const intake = job && intakeCheckNow(judgments, prompt, url, job.intake);
    return job && (intake === null || intake === 'failed');
  });
}

const refetch = (page: SavedJobPage) => page.via === 'http' && (postingApi(page.url) ?? postingApi(page.finalUrl)) !== null;

export async function backfillJobPages({ pages, judgments, jev, log, fetchPage = jobPageFetcher(), signal, now = () => new Date() }: BackfillOptions) {
  const prompt = judgments.descriptionCheckPrompt();
  const jobs = selectJobs(pages, judgments, prompt).map(url => {
    const retryAt = pages.refreshAfter(url);
    const page = retryAt ? null : pages.get(url);
    return { url, waiting: retryAt !== null && retryAt > now().toISOString(), page: page && !refetch(page) ? page : null };
  });
  const due = jobs.filter(job => !job.waiting && !job.page);
  const saved: string[] = [];
  const httpErrors: { url: string; status: number }[] = [];
  const deferrals: { url: string; refreshAfter: string }[] = [];
  const failures: { url: string; error: string }[] = [];
  const tally = { checked: 0, passed: 0, invalid: 0, failed: 0 };
  log(`Jobs: ${jobs.length}`);
  log(`Cached: ${jobs.filter(job => job.page).length}`);
  log(`Deferred: ${jobs.filter(job => job.waiting).length}`);
  log(`Due: ${due.length}`);

  let attempted = 0;
  const counts = () => `saved ${saved.length}, http errors ${httpErrors.length}, deferred ${deferrals.length}, failed ${failures.length}`;
  for (const { url, waiting, page: cached } of jobs) {
    if (signal?.aborted) break;
    if (waiting) continue;
    let page: Pick<SavedJobPage, 'status' | 'description'> | null = cached;
    if (!page) {
      attempted++;
      try {
        const result = await fetchAndSaveJobPage(pages, fetchPage, url, signal, now);
        if (result.kind === 'deferred') deferrals.push({ url, refreshAfter: result.refreshAfter });
        else {
          page = result;
          if (result.status >= 400) httpErrors.push({ url, status: result.status });
          else saved.push(url);
        }
      } catch (error) {
        if (signal?.aborted) break;
        failures.push({ url, error: error instanceof Error ? error.message : String(error) });
      }
      if (attempted % 20 === 0) log(`[${attempted}/${due.length}] ${counts()}`);
    }
    const job = pages.descriptionChecks(url);
    if (!prompt || !page || !job || job.pageCheck === 'passed') continue;
    tally.checked++;
    const text = usablePageDescription(page);
    const result = text ? await checkDescription(judgments, jev, { url, prompt, intake: job.intake, text }, signal) : 'failed';
    if (signal?.aborted) break;
    if (result === null) {
      tally.failed++;
      continue;
    }
    if (job.intakeCheck === 'passed') pages.recordCheck(url, 'intake', 'failed');
    pages.recordCheck(url, 'page', result);
    if (result === 'passed') tally.passed++;
    else tally.invalid++;
  }

  const interrupted = signal?.aborted ?? false;
  log(interrupted ? `Interrupted after ${attempted}/${due.length} attempts: ${counts()}` : `Done, ${attempted} attempts: ${counts()}`);
  log(`Selected ${jobs.length}, fetched ${saved.length + httpErrors.length}, checked ${tally.checked}, passed ${tally.passed}, Invalid ${tally.invalid}, `
    + `deferred ${deferrals.length + jobs.filter(job => job.waiting).length}, failed ${failures.length + tally.failed}`);
  if (httpErrors.length) log(`HTTP error pages (saved):\n${httpErrors.map(e => `  ${e.status} ${e.url}`).join('\n')}`);
  if (failures.length) log(`Failures (nothing saved):\n${failures.map(f => `  ${f.url}: ${f.error}`).join('\n')}`);
  if (deferrals.length) log(`Deferrals (rate limited, not cached):\n${deferrals.map(d => `  ${d.url} until ${d.refreshAfter}`).join('\n')}`);
  return { attempted, interrupted, saved, httpErrors, deferrals, failures, ...tally };
}
