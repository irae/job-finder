import type { DatabaseSync } from 'node:sqlite';
import { isSuccess } from './job-pages.ts';

export type JobDescription = { state: null; text: string } | { state: 'Not fetched' | 'Invalid'; text: null };

type DescriptionRow = { description: string | null; status: number | null };

export function jobDescription({ description, status }: DescriptionRow): JobDescription {
  if (description?.trim() && status !== null && isSuccess(status)) return { state: null, text: description };
  // Intake descriptions are never read, by Judgment or Job detail. See docs/description-fetching.md; checking description quality is #31 (JEV Preflight).
  return { state: status === null ? 'Not fetched' : 'Invalid', text: null };
}

export function jobDescriptionReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT job_pages.description, job_pages.status FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`);
  return (url: string): JobDescription | null => {
    const row = query.get(url) as DescriptionRow | undefined;
    return row ? jobDescription(row) : null;
  };
}
