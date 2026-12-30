import type { DatabaseSync } from 'node:sqlite';
import type { CandidateDocuments } from '../judgment/inputs.ts';
import { clearClosed, clearStreaks, makeClosedFinal, markClosed, recordClosedFetch, recordInconclusiveFetch } from '../store/closed.ts';
import { intakeDescription, jobDescriptionChecksReader, recordDescriptionCheck, recordDescriptionUpdate } from '../store/description.ts';
import { isSuccess, type JobPageStore } from '../store/job-pages.ts';
import { classifyFetchedPage } from './classify.ts';
import { extractDescription } from './extract.ts';
import { refreshAfter, type FetchedJobPage } from './fetch.ts';
import { hasMeaningfulDescriptionChange } from './meaningful-difference.ts';
import { usablePageDescription } from './single.ts';

export type PageCheck = { passed: boolean; stopped: boolean };
export type LiveFetchResult = {
  outcome: 'open' | 'updated' | 'reopened' | 'closed' | 'inconclusive' | 'deferred' | 'skipped-final' | 'interrupted' | 'unavailable';
  descriptionChanged: boolean;
  needsIntakeCheck?: boolean;
  gaveUp?: boolean;
  reason?: string;
  refreshAfter?: string;
  checked?: PageCheck;
  checkError?: string;
};

export function createLivePageEvaluator(db: DatabaseSync, pages: JobPageStore, giveUpAfterHours: number, now: () => Date) {
  const read = jobDescriptionChecksReader(db);
  const closedState = db.prepare('SELECT closed, closed_final AS final, inconclusive_since AS inconclusiveSince FROM jobs WHERE url = ?');
  const record = db.prepare(`UPDATE jobs SET last_checked_at = ?, last_check_outcome = ?,
    last_conclusive_check_at = CASE WHEN ? THEN ? ELSE last_conclusive_check_at END WHERE url = ?`);
  const clearPending = db.prepare('UPDATE jobs SET intake_fetch_pending = 0 WHERE url = ?');
  const clearDeferral = db.prepare('DELETE FROM job_page_deferrals WHERE url = ?');

  return async (url: string, fetch: (cachedFinalUrl?: string) => Promise<FetchedJobPage>, current: () => boolean,
    candidate: CandidateDocuments, check: (text: string) => Promise<PageCheck>,
  ): Promise<LiveFetchResult> => {
    const result = (outcome: LiveFetchResult['outcome'], extra: Partial<LiveFetchResult> = {}): LiveFetchResult =>
      ({ outcome, descriptionChanged: false, ...extra });
    const job = read(url);
    if (!job) return result('unavailable');
    const closed = () => closedState.get(url) as { closed: number; final: number; inconclusiveSince: string | null };
    if (closed().final === 1) { clearPending.run(url); return result('skipped-final'); }
    const retryAt = pages.refreshAfter(url);
    if (retryAt && retryAt > now().toISOString()) return result('deferred', { refreshAfter: retryAt, reason: 'http-429' });
    const cached = pages.get(url);
    let response: FetchedJobPage | null;
    try { response = await fetch(cached?.finalUrl); }
    catch { response = null; }
    const at = now();
    const fetchedAt = at.toISOString();
    const giveUpBefore = new Date(at.getTime() - giveUpAfterHours * 3_600_000).toISOString();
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
        record.run(fetchedAt, outcome.reason ? `${outcome.outcome}:${outcome.reason}` : outcome.outcome,
          Number(outcome.outcome !== 'inconclusive' && outcome.outcome !== 'deferred'), fetchedAt, url);
        db.exec('RELEASE live_job_page');
      } catch (error) { db.exec('ROLLBACK TO live_job_page; RELEASE live_job_page'); throw error; }
      return outcome;
    };
    const close = (reason: string, checked?: PageCheck) => finish(result('closed', { reason, ...(checked ? { checked } : {}) }),
      () => recordClosedFetch(db, url, reason, fetchedAt, giveUpBefore));
    if (classification.kind === 'closed') return close(classification.reason);
    if (classification.kind === 'inconclusive') {
      const { reason } = classification;
      if (reason === 'bot-wall' || reason === 'http-202-challenge') return finish(result('inconclusive', { reason }));
      const state = closed();
      const count = () => recordInconclusiveFetch(db, url, fetchedAt);
      if (state.inconclusiveSince === null || state.inconclusiveSince >= giveUpBefore) return finish(result('inconclusive', { reason }), count);
      if (state.closed === 1) return finish(result('inconclusive', { reason }), () => { count(); makeClosedFinal(db, url); });
      if (read(url)!.description.state !== null) return finish(result('inconclusive', { reason, gaveUp: true }), count);
      return finish(result('closed', { reason: 'unreachable' }), () => {
        count();
        markClosed(db, url, 'unreachable', fetchedAt);
        makeClosedFinal(db, url);
      });
    }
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
        ...(reopened && checked?.passed === false && intakeDescription(job.intake) ? { needsIntakeCheck: true } : {}),
      }), () => {
        apply?.();
        if (reopened) clearClosed(db, url, true);
        else clearStreaks(db, url);
        if (changed && job.description.text && hasMeaningfulDescriptionChange(job.description.text, extracted!.description, candidate.preferences)) {
          recordDescriptionUpdate(db, url, fetchedAt);
        }
      });
    };
    if (hasDescription && baseline && !hasMeaningfulDescriptionChange(baseline, extracted!.description, candidate.preferences)) {
      return open(false, !cachedText ? () => {
        pages.save(url, page!, extracted);
        recordDescriptionCheck(db, url, 'page', null);
      } : undefined);
    }
    let checked: PageCheck;
    try { checked = await check(extracted!.description); }
    catch (error) {
      if (!stillCurrent()) return result('interrupted');
      return finish(result('inconclusive', { reason: 'description-check-error', checkError: error instanceof Error ? error.message : String(error) }),
        () => {
          clearStreaks(db, url);
          if (!hasDescription && !cached) pages.save(url, page!, extracted);
        });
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
