import type { DatabaseSync } from 'node:sqlite';
import type { SelectedJob } from './selection.ts';

export type RefreshScope = 'visible' | 'closed' | 'all';
export type RefreshOptions = { scope: RefreshScope; skipCheckedWithinDays: number; workers: number };
export type RefreshInput = { scope?: unknown; skipCheckedWithinDays?: unknown; workers?: unknown };
export type RefreshRunEstimate = RefreshOptions & {
  matchingJobs: number;
  skippedFinal: number;
  pipelineEnabled: boolean;
  descriptionCheckAvailable: boolean;
};

export function projectRefresh(db: DatabaseSync, { scope, skipCheckedWithinDays }: RefreshOptions, now: Date) {
  const checkedBefore = skipCheckedWithinDays === 0 ? null : now.getTime() / 1000 - skipCheckedWithinDays * 86_400;
  const lastRead = 'coalesce(jobs.last_conclusive_check_at, CASE WHEN jobs.page_check IS NOT NULL THEN job_pages.fetched_at END)';
  const rows = db.prepare(`SELECT jobs.url, jobs.title, jobs.company, jobs.closed_final AS final
    FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    LEFT JOIN pipeline_attempts ON pipeline_attempts.url = jobs.url
    WHERE NOT coalesce(pipeline_attempts.stopped, 0)
      AND (($visible AND jobs.closed = 0 AND jobs.archived = 0 AND jobs.description_digest IS NOT NULL)
        OR ($closed AND jobs.closed = 1))
      AND ($checkedBefore IS NULL OR ${lastRead} IS NULL OR unixepoch(${lastRead}, 'subsec') <= $checkedBefore)
    ORDER BY jobs.last_seen DESC, jobs.url`).all({
      visible: Number(scope !== 'closed'), closed: Number(scope !== 'visible'), checkedBefore,
    }) as (SelectedJob & { final: number })[];
  const jobs = rows.flatMap(({ final, ...job }) => final ? [] : [job]);
  return { jobs, skippedFinal: rows.length - jobs.length };
}
