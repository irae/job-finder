import type { DatabaseSync } from 'node:sqlite';
import { isSuccess } from './job-pages.ts';

export type JobDescription = { state: null; text: string } | { state: 'Not fetched' | 'Invalid'; text: null };

export function jobDescriptionReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT job_pages.description, job_pages.status FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`);
  return (url: string): JobDescription | null => {
    const row = query.get(url) as { description: string | null; status: number | null } | undefined;
    if (!row) return null;
    if (row.description?.trim() && row.status !== null && isSuccess(row.status)) return { state: null, text: row.description };
    // Intake descriptions are never read, by Judgment or Job detail. See docs/description-fetching.md; checking description quality is #31 (JEV Preflight).
    return { state: row.status === null ? 'Not fetched' : 'Invalid', text: null };
  };
}
