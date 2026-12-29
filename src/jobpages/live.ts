import type { DatabaseSync } from 'node:sqlite';
import type { CandidateDocuments } from '../judgment/inputs.ts';
import { clearClosed, markClosed } from '../store/closed.ts';
import { jobDescriptionChecksReader, recordDescriptionCheck } from '../store/description.ts';
import { isSuccess, type JobPageStore } from '../store/job-pages.ts';
import { classifyFetchedPage } from './classify.ts';
import { extractDescription } from './extract.ts';
import { refreshAfter, type FetchedJobPage } from './fetch.ts';
import { hasMeaningfulDescriptionChange } from './meaningful-difference.ts';
import { usablePageDescription } from './single.ts';

export type PageCheck = { passed: boolean; stopped: boolean };
export type LiveFetchResult = {
  outcome: 'open' | 'updated' | 'reopened' | 'closed' | 'inconclusive' | 'deferred' | 'skipped-at-cap' | 'interrupted' | 'unavailable';
  descriptionChanged: boolean;
  jevCalls: number;
  reason?: string;
  refreshAfter?: string;
  checked?: PageCheck;
  checkError?: string;
};

export function createLivePageEvaluator(db: DatabaseSync, pages: JobPageStore, maxClosedFetches: number, now: () => Date) {
  const read = jobDescriptionChecksReader(db);
  const closedState = db.prepare('SELECT closed, closed_fetches AS fetches FROM jobs WHERE url = ?');
  const record = db.prepare('UPDATE jobs SET last_checked_at = ?, last_check_outcome = ? WHERE url = ?');
  const clearPending = db.prepare('UPDATE jobs SET intake_fetch_pending = 0 WHERE url = ?');
  const clearDeferral = db.prepare('DELETE FROM job_page_deferrals WHERE url = ?');

  return async (url: string, fetch: (cachedFinalUrl?: string) => Promise<FetchedJobPage>, current: () => boolean,
    candidate: CandidateDocuments, check: (text: string, onCall: () => void) => Promise<PageCheck>,
  ): Promise<LiveFetchResult> => {
    let jevCalls = 0;
    const result = (outcome: LiveFetchResult['outcome'], extra: Partial<LiveFetchResult> = {}): LiveFetchResult =>
      ({ outcome, descriptionChanged: false, jevCalls, ...extra });
    const job = read(url);
    if (!job) return result('unavailable');
    const closed = () => closedState.get(url) as { closed: number; fetches: number };
    const capped = () => { const state = closed(); return state.closed === 1 && state.fetches >= maxClosedFetches; };
    if (capped()) { clearPending.run(url); return result('skipped-at-cap'); }
    const retryAt = pages.refreshAfter(url);
    if (retryAt && retryAt > now().toISOString()) return result('deferred', { refreshAfter: retryAt, reason: 'http-429' });
    const cached = pages.get(url);
    let response: FetchedJobPage | null;
    try { response = await fetch(cached?.finalUrl); }
    catch { response = null; }
    const at = now();
    const fetchedAt = at.toISOString();
    const page = response?.kind === 'page' ? { ...response, fetchedAt } : null;
    const extracted = page && isSuccess(page.status) ? extractDescription(page) : null;
    const stillCurrent = () => {
      const saved = pages.get(url);
      return current() && saved?.rawFile === cached?.rawFile && saved?.description === cached?.description && pages.refreshAfter(url) === retryAt;
    };
    if (!stillCurrent()) return result('interrupted');
    const classification = classifyFetchedPage(url, response, extracted?.description);

    const finish = (outcome: LiveFetchResult, apply?: () => void) => {
      db.exec('SAVEPOINT live_job_page');
      try {
        clearDeferral.run(url);
        if (outcome.outcome !== 'deferred') clearPending.run(url);
        apply?.();
        record.run(fetchedAt, outcome.reason ? `${outcome.outcome}:${outcome.reason}` : outcome.outcome, url);
        db.exec('RELEASE live_job_page');
      } catch (error) { db.exec('ROLLBACK TO live_job_page; RELEASE live_job_page'); throw error; }
      return outcome;
    };
    const close = (reason: string, checked?: PageCheck) => finish(result('closed', { reason, ...(checked ? { checked } : {}) }),
      () => markClosed(db, url, reason, fetchedAt, true));
    if (classification.kind === 'closed') return close(classification.reason);
    if (classification.kind === 'inconclusive') return finish(result('inconclusive', { reason: classification.reason }));
    if (classification.kind === 'deferred') {
      const until = refreshAfter(classification.retryAfter, at);
      return finish(result('deferred', { refreshAfter: until, reason: classification.reason }), () => pages.defer(url, 429, until, fetchedAt));
    }

    const cachedText = cached ? usablePageDescription(cached) : null;
    const baseline = cachedText ?? job.description.text;
    const hasDescription = job.description.state === null;
    const open = (changed: boolean, apply?: () => void, checked?: PageCheck) => {
      const reopened = closed().closed === 1;
      return finish(result(reopened ? 'reopened' : changed && hasDescription ? 'updated' : 'open', {
        descriptionChanged: changed, ...(checked ? { checked } : {}),
      }), () => {
        apply?.();
        if (reopened) clearClosed(db, url, true);
      });
    };
    if (hasDescription && baseline && !hasMeaningfulDescriptionChange(baseline, extracted!.description, candidate)) {
      return open(false, !cachedText ? () => {
        pages.save(url, page!, extracted);
        recordDescriptionCheck(db, url, 'page', null);
      } : undefined);
    }
    record.run(fetchedAt, 'inconclusive:description-check-pending', url);
    let checked: PageCheck;
    try { checked = await check(extracted!.description, () => { jevCalls++; }); }
    catch (error) {
      if (!stillCurrent()) return result('interrupted');
      return finish(result('inconclusive', { reason: 'description-check-error', checkError: error instanceof Error ? error.message : String(error) }),
        !hasDescription && !cached ? () => pages.save(url, page!, extracted) : undefined);
    }
    if (!stillCurrent()) return result('interrupted');
    if (!checked.passed) {
      if (hasDescription) return close('description-check-failed', checked);
      return open(false, () => {
        pages.save(url, page!, extracted);
        recordDescriptionCheck(db, url, 'page', 'failed');
      }, checked);
    }
    return open(true, () => {
      pages.save(url, page!, extracted);
      recordDescriptionCheck(db, url, 'page', 'passed');
    }, checked);
  };
}
