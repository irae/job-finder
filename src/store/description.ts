import type { DatabaseSync } from 'node:sqlite';
import { isSuccess } from './job-pages.ts';

export interface JobDescription { text: string; markdown: boolean }

export function jobDescriptionReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT jobs.data, job_pages.description, job_pages.status FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`);
  return (url: string): JobDescription | null => {
    const row = query.get(url) as { data: string; description: string | null; status: number | null } | undefined;
    if (!row) return null;
    if (row.description?.trim() && row.status !== null && isSuccess(row.status)) return { text: row.description, markdown: true };
    // Intake description fallback, read by both Judgment and Job detail. #29 removes it; checking description quality is #31 (JEV Preflight).
    const intake = (JSON.parse(row.data) as { description?: unknown }).description;
    return typeof intake === 'string' && intake.trim() ? { text: intake, markdown: false } : null;
  };
}
