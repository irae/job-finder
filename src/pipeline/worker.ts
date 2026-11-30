import type { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { jobPageFetcher, type PageFetcher } from '../jobpages/fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from '../jobpages/single.ts';
import { decodeJobId, encodeJobId } from '../jobs/job-id.ts';
import { checkDescription, resolveDescriptionCheck } from '../judgment/description-check.ts';
import type { Jev } from '../judgment/jev.ts';
import { intakeDescription, jobDescriptionChecksReader, pendingIntakeWithPassedPageUrls, recordDescriptionCheck, uncheckedJobUrls } from '../store/description.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { inProcessPipelineQueue, type PipelineQueue } from './queue.ts';

function expectedPageFetchFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (error.message === 'Too many redirects' || error.message === 'Request timed out') return true;
  const code = (error as NodeJS.ErrnoException).code;
  return ['EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EPIPE', 'ETIMEDOUT'].includes(code ?? '');
}

export function startPipeline(db: DatabaseSync, pages: JobPageStore, judgments: JudgmentStore, jev: Jev,
  queue: PipelineQueue = inProcessPipelineQueue(), fetchPage: PageFetcher = jobPageFetcher(),
) {
  const read = jobDescriptionChecksReader(db);
  let task: Promise<void> | undefined;
  let active: { jobId: string; stop: AbortController } | undefined;
  let closed = false;
  const deferred = new Map<string, NodeJS.Timeout>();

  const schedule = (jobId: string, until: string) => {
    clearTimeout(deferred.get(jobId));
    deferred.set(jobId, setTimeout(() => {
      deferred.delete(jobId);
      enqueue(jobId);
    }, Math.min(Date.parse(until) - Date.now(), 2_147_483_647)));
  };
  const clearDeferrals = () => {
    for (const timer of deferred.values()) clearTimeout(timer);
    deferred.clear();
  };

  const processJob = async (jobId: string, signal: AbortSignal) => {
    if (judgments.descriptionCheckPromptId() === null) return;
    const url = decodeJobId(jobId);
    const job = read(url);
    if (!job || job.intakeCheck === 'passed') return;
    const check = async (text: string) => {
      const prompt = judgments.descriptionCheckPrompt();
      if (!prompt) return null;
      const answer = await checkDescription(judgments, jev, { url, prompt, intake: job.intake, text }, signal);
      return answer ? resolveDescriptionCheck(prompt, answer) : null;
    };
    const intakeText = intakeDescription(job.intake);
    const stale = () => intakeDescription(read(url)?.intake) !== intakeText;
    if (intakeText && job.intakeCheck === null) {
      const result = await check(intakeText);
      if (signal.aborted || result === null || stale()) return;
      recordDescriptionCheck(db, url, 'intake', result);
      if (result === 'passed') return;
    }
    if (job.pageCheck !== null) return;
    const retryAt = pages.refreshAfter(url);
    if (retryAt && Date.parse(retryAt) > Date.now()) {
      schedule(jobId, retryAt);
      return;
    }
    let page;
    try {
      page = (retryAt ? null : pages.get(url)) ?? await fetchAndSaveJobPage(pages, fetchPage, url, signal, undefined,
        () => !stale() && read(url)?.pageCheck === null);
    } catch (error) {
      if (signal.aborted || expectedPageFetchFailure(error)) return;
      throw error;
    }
    if (signal.aborted) return;
    if (!page) { enqueue(jobId); return; }
    if ('kind' in page && page.kind === 'deferred') {
      schedule(jobId, page.refreshAfter);
      return;
    }
    const cached = pages.get(url);
    if (!cached) return;
    const pageText = usablePageDescription(cached);
    const result = pageText ? await check(pageText) : 'failed';
    if (signal.aborted || result === null || stale() || read(url)?.pageCheck !== null) return;
    if (pages.get(url)?.rawFile !== cached?.rawFile || pages.refreshAfter(url)) { enqueue(jobId); return; }
    recordDescriptionCheck(db, url, 'page', result);
  };

  const drain = async () => {
    while (!closed) {
      await setImmediate();
      if (closed) return;
      const jobId = queue.consume();
      if (jobId === undefined) return;
      const stop = new AbortController();
      active = { jobId, stop };
      try { await processJob(jobId, stop.signal); }
      catch (error) { if (!stop.signal.aborted) console.error('Pipeline failed:', error); }
      finally { active = undefined; }
    }
  };

  const enqueue = (jobId: string) => {
    if (closed || judgments.descriptionCheckPromptId() === null) return;
    queue.enqueue(jobId);
    task ??= drain().catch(error => console.error('Pipeline queue failed:', error)).finally(() => { task = undefined; });
  };
  const enqueueUnfinished = () => {
    if (judgments.descriptionCheckPromptId() !== null) {
      for (const url of uncheckedJobUrls(db)) enqueue(encodeJobId(url));
      for (const url of pendingIntakeWithPassedPageUrls(db)) enqueue(encodeJobId(url));
    }
  };
  enqueueUnfinished();

  return {
    enqueue,
    promptChanged(was: number | null, is: number | null) {
      if (was === is) return;
      active?.stop.abort();
      if (is === null) clearDeferrals();
      if (was === null) enqueueUnfinished();
      else if (active) enqueue(active.jobId);
    },
    async idle() { while (task) await task; },
    async close() {
      closed = true;
      clearDeferrals();
      active?.stop.abort();
      await task;
    },
  };
}

export type Pipeline = ReturnType<typeof startPipeline>;
