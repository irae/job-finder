import type { DatabaseSync } from 'node:sqlite';

export interface SavedJobPage {
  via: string;
  status: number;
  finalUrl: string;
  contentType: string | null;
  body: Uint8Array;
  fetchedAt: string;
}

export interface BackfillPlan {
  total: number;
  cached: number;
  deferred: number;
  due: string[];
}

export class JobPageStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) { this.db = db; }

  plan(now: string): BackfillPlan {
    const rows = this.db.prepare(
      `SELECT jobs.url, job_pages.url IS NOT NULL AS cached, d.refresh_after AS refreshAfter
       FROM jobs
       LEFT JOIN job_pages ON job_pages.url = jobs.url
       LEFT JOIN job_page_deferrals d ON d.url = jobs.url
       ORDER BY jobs.first_seen, jobs.url`,
    ).all() as unknown as { url: string; cached: number; refreshAfter: string | null }[];
    const plan: BackfillPlan = { total: rows.length, cached: 0, deferred: 0, due: [] };
    for (const row of rows) {
      if (row.cached) plan.cached++;
      else if (row.refreshAfter && row.refreshAfter > now) plan.deferred++;
      else plan.due.push(row.url);
    }
    return plan;
  }

  get(url: string): SavedJobPage | null {
    const row = this.db.prepare('SELECT via, status, final_url AS finalUrl, content_type AS contentType, body, fetched_at AS fetchedAt FROM job_pages WHERE url = ?').get(url);
    return (row as unknown as SavedJobPage) ?? null;
  }

  save(url: string, page: SavedJobPage) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT OR REPLACE INTO job_pages (url,via,status,final_url,content_type,body,fetched_at) VALUES (?,?,?,?,?,?,?)')
        .run(url, page.via, page.status, page.finalUrl, page.contentType, page.body, page.fetchedAt);
      this.db.prepare('DELETE FROM job_page_deferrals WHERE url = ?').run(url);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  defer(url: string, status: number, refreshAfter: string, deferredAt: string) {
    this.db.prepare('INSERT OR REPLACE INTO job_page_deferrals (url,status,refresh_after,deferred_at) VALUES (?,?,?,?)')
      .run(url, status, refreshAfter, deferredAt);
  }
}
