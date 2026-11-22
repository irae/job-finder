import type { DatabaseSync } from 'node:sqlite';
import { isSuccess } from './job-pages.ts';

export type JobDescription = { state: null; text: string } | { state: 'Not fetched' | 'Invalid'; text: null };

type DescriptionRow = { description: string | null; status: number | null };

export function jobDescription({ description, status }: DescriptionRow): JobDescription {
  if (description?.trim() && status !== null && isSuccess(status)) return { state: null, text: description };
  // Intake descriptions are never read, by Judgment or Job detail. See docs/description-fetching.md; checking description quality is #31 (JEV Preflight).
  return { state: status === null ? 'Not fetched' : 'Invalid', text: null };
}

export function eligibleForJudgment(db: DatabaseSync) {
  type JobLabel = { url: string; title: string | null; company: string | null };
  const jobs: (JobLabel & { description: Extract<JobDescription, { state: null }> })[] = [];
  let notFetched = 0;
  let invalid = 0;
  const rows = db.prepare(`SELECT jobs.url, jobs.title, jobs.company, job_pages.description, job_pages.status FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.archived = 0 ORDER BY jobs.url`).iterate() as Iterable<JobLabel & DescriptionRow>;
  for (const { url, title, company, ...page } of rows) {
    const description = jobDescription(page);
    if (description.state === 'Not fetched') notFetched++;
    else if (description.state === 'Invalid') invalid++;
    else if (description.state === null) jobs.push({ url, title, company, description });
  }
  return { jobs, notFetched, invalid };
}

export function jobDescriptionReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT job_pages.description, job_pages.status FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`);
  return (url: string): JobDescription | null => {
    const row = query.get(url) as DescriptionRow | undefined;
    return row ? jobDescription(row) : null;
  };
}
