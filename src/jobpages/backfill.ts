import { jobPageFetcher, postingApi, type PageFetcher } from './fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from './single.ts';
import { checkDescription, descriptionCheckEvidence, prepareDescriptionCheckInput, resolveDescriptionCheck } from '../judgment/description-check.ts';
import { inputDigest, type JobEvidence } from '../judgment/inputs.ts';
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
  const { outcome: saved } = judgments.previewAnswer({ url, prompt }, descriptionCheckEvidence(intake, text), { profile: '', preferences: '' });
  return saved?.status === 'Answered' ? resolveDescriptionCheck(prompt, saved) : 'stale';
}

function eligibleJob(pages: JobPageStore, judgments: JudgmentStore, prompt: PromptDraft | null, url: string) {
  const job = pages.descriptionChecks(url);
  if (!job) return null;
  if (!prompt) return job.description.state === 'Unchecked' ? job : null;
  if (job.pageCheck === 'passed') return null;
  const intake = intakeCheckNow(judgments, prompt, url, job.intake);
  return intake === null || intake === 'failed' ? job : null;
}

const refetch = (page: SavedJobPage) => page.via === 'http' && (postingApi(page.url) ?? postingApi(page.finalUrl)) !== null;

export async function backfillJobPages({ pages, judgments, jev, log, fetchPage = jobPageFetcher(), signal: request, now = () => new Date() }: BackfillOptions) {
  const selection = judgments.descriptionCheckSelectionSignal();
  const signal = request ? AbortSignal.any([request, selection]) : selection;
  const initialPrompt = judgments.descriptionCheckPrompt();
  const urls = initialPrompt ? pages.jobsWithoutPassedPage() : pages.uncheckedJobUrls();
  const pageWork = (url: string) => {
    const retryAt = pages.refreshAfter(url);
    const page = retryAt ? null : pages.get(url);
    return { waiting: retryAt !== null && retryAt > now().toISOString(), page: page && (initialPrompt || !refetch(page)) ? page : null };
  };
  const jobs = urls.filter(url => eligibleJob(pages, judgments, initialPrompt, url)).map(url => ({ url, ...pageWork(url) }));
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
  let waitingJobs = 0;
  let lastJevDeadline: string | undefined;
  const logJevWait = ({ retryAt }: { retryAt: string }) => {
    if (retryAt === lastJevDeadline) return;
    lastJevDeadline = retryAt;
    log(`JEV rate limited, continuing at ${retryAt}`);
  };
  for (const { url } of jobs) {
    if (signal.aborted) break;
    const job = eligibleJob(pages, judgments, judgments.descriptionCheckPrompt(), url);
    if (!job) continue;
    const snapshot = JSON.stringify(job);
    const current = () => {
      if (signal.aborted) return null;
      const prompt = judgments.descriptionCheckPrompt();
      const latest = eligibleJob(pages, judgments, prompt, url);
      return JSON.stringify(latest) === snapshot ? { prompt } : null;
    };
    let { page, waiting } = pageWork(url);
    if (waiting) { waitingJobs++; continue; }
    if (!page) {
      attempted++;
      try {
        const result = await fetchAndSaveJobPage(pages, fetchPage, url, signal, now, () => current() !== null);
        if (result?.kind === 'deferred') deferrals.push({ url, refreshAfter: result.refreshAfter });
        else if (result) {
          page = pages.get(url);
          if (result.status >= 400) httpErrors.push({ url, status: result.status });
          else saved.push(url);
        }
      } catch (error) {
        if (signal.aborted) break;
        failures.push({ url, error: error instanceof Error ? error.message : String(error) });
      }
      if (attempted % 20 === 0) log(`[${attempted}/${due.length}] ${counts()}`);
    }
    const prompt = current()?.prompt;
    if (!prompt || !page) continue;
    const checkedPage = page;
    tally.checked++;
    let result: 'passed' | 'failed' = 'failed';
    const text = usablePageDescription(checkedPage);
    if (text) {
      const digest = (prompt: PromptDraft) => {
        const input = prepareDescriptionCheckInput(prompt, job.intake, text);
        return 'status' in input ? null : inputDigest(prompt, input);
      };
      const originalDigest = digest(prompt);
      const currentPrompt = () => {
        const latest = current()?.prompt;
        const cached = pages.get(url);
        return latest && digest(latest) === originalDigest && cached?.rawFile === checkedPage.rawFile
          && cached.description === checkedPage.description && !pages.refreshAfter(url) ? latest : null;
      };
      const outcome = await checkDescription(judgments, jev, { url, prompt, intake: job.intake, text }, signal, () => currentPrompt() !== null, logJevWait);
      const latest = currentPrompt();
      if (!latest || !outcome) continue;
      if (outcome.status !== 'Answered') {
        tally.failed++;
        log(`${url}: Description Check could not run: ${outcome.reason}`);
        continue;
      }
      result = resolveDescriptionCheck(latest, outcome);
    }
    if (job.intakeCheck === 'passed') pages.recordCheck(url, 'intake', 'failed');
    pages.recordCheck(url, 'page', result);
    if (result === 'passed') tally.passed++;
    else tally.invalid++;
  }

  const interrupted = signal.aborted;
  log(interrupted ? `Interrupted after ${attempted}/${due.length} attempts: ${counts()}` : `Done, ${attempted} attempts: ${counts()}`);
  log(`Selected ${jobs.length}, fetched ${saved.length + httpErrors.length}, checked ${tally.checked}, passed ${tally.passed}, Invalid ${tally.invalid}, `
    + `deferred ${deferrals.length + waitingJobs}, failed ${failures.length + tally.failed}`);
  if (httpErrors.length) log(`HTTP error pages (saved):\n${httpErrors.map(e => `  ${e.status} ${e.url}`).join('\n')}`);
  if (failures.length) log(`Failures (nothing saved):\n${failures.map(f => `  ${f.url}: ${f.error}`).join('\n')}`);
  if (deferrals.length) log(`Deferrals (rate limited, not cached):\n${deferrals.map(d => `  ${d.url} until ${d.refreshAfter}`).join('\n')}`);
  return { attempted, interrupted, saved, httpErrors, deferrals, failures, ...tally };
}
