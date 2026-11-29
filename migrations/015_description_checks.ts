import type { DatabaseSync } from 'node:sqlite';

export function up(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE jobs ADD COLUMN intake_check TEXT;
    ALTER TABLE jobs ADD COLUMN intake_check_migrated INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE jobs ADD COLUMN page_check TEXT;
    ALTER TABLE jobs ADD COLUMN page_check_migrated INTEGER NOT NULL DEFAULT 0;
    UPDATE jobs SET intake_check = 'failed', intake_check_migrated = 1, page_check_migrated = 1,
      page_check = CASE WHEN job_pages.status BETWEEN 200 AND 299 AND trim(coalesce(job_pages.description, '')) <> '' THEN 'passed' ELSE 'failed' END
    FROM job_pages WHERE job_pages.url = jobs.url;
    ALTER TABLE jobs DROP COLUMN fetch_required;
    ALTER TABLE jobs DROP COLUMN judgment_required;
  `);
}
