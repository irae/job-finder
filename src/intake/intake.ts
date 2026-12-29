import { isJobSubmission, type IntakeBatch, type IntakeResult } from './model.ts';
import type { JobStore } from '../store/jobs.ts';

export function intake(batch: IntakeBatch, store: JobStore, onChanged: (url: string) => void = () => {}): IntakeResult[] {
  return batch.jobs.map((job, index) => {
    if (!isJobSubmission(job)) return { index, status: 'rejected', error: 'Expected an HTTP(S) url and optional string title and company' };
    const submission = { ...job, url: job.url.trim() };
    const { fetchPending, ...result } = store.save(batch.source, submission, JSON.stringify(submission));
    if (fetchPending) onChanged(submission.url);
    return result;
  });
}
