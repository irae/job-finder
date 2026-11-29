import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Extracted } from '../jobpages/html.ts';
import { recordDescriptionCheck, type DescriptionCheck } from './description.ts';

export interface FetchedPage {
  via: string;
  status: number;
  finalUrl: string;
  contentType: string | null;
  body: Uint8Array;
  fetchedAt: string;
}

export interface SavedJobPage extends Omit<FetchedPage, 'body'> {
  url: string;
  rawFile: string;
  description: string | null;
  method: string | null;
}

export interface BackfillPlan {
  total: number;
  cached: number;
  deferred: number;
  due: string[];
}

export const isJson = (contentType: string | null) => /json/i.test(contentType ?? '');
export const isSuccess = (status: number) => status >= 200 && status < 300;

export function rawFileName(url: string, fetchedAt: string, contentType: string | null) {
  const hash = createHash('sha256').update(url).digest('hex');
  return `job-pages/${hash}-${fetchedAt.replace(/[:.]/g, '-')}.${isJson(contentType) ? 'json' : 'html'}`;
}

export function writeRawFile(dataDir: string, name: string, body: Uint8Array) {
  mkdirSync(join(dataDir, 'job-pages'), { recursive: true });
  writeFileSync(join(dataDir, name), body, { flag: 'wx' });
}

const columns = 'url, via, status, final_url AS finalUrl, content_type AS contentType, raw_file AS rawFile, fetched_at AS fetchedAt, description, method';

export class JobPageStore {
  private db: DatabaseSync;
  private dataDir: string;

  constructor(db: DatabaseSync, dataDir: string) { this.db = db; this.dataDir = dataDir; }

  plan(now: string, refetch: (page: { url: string; via: string; finalUrl: string }) => boolean): BackfillPlan {
    const rows = this.db.prepare(
      `SELECT jobs.url, job_pages.via, job_pages.final_url AS finalUrl, d.refresh_after AS refreshAfter
       FROM jobs
       LEFT JOIN job_pages ON job_pages.url = jobs.url
       LEFT JOIN job_page_deferrals d ON d.url = jobs.url
       ORDER BY jobs.first_seen, jobs.url`,
    ).all() as unknown as { url: string; via: string | null; finalUrl: string; refreshAfter: string | null }[];
    const plan: BackfillPlan = { total: rows.length, cached: 0, deferred: 0, due: [] };
    for (const row of rows) {
      if (row.refreshAfter && row.refreshAfter > now) plan.deferred++;
      else if (row.via !== null && !refetch({ url: row.url, via: row.via, finalUrl: row.finalUrl })) plan.cached++;
      else plan.due.push(row.url);
    }
    return plan;
  }

  get(url: string): SavedJobPage | null {
    return (this.db.prepare(`SELECT ${columns} FROM job_pages WHERE url = ?`).get(url) as unknown as SavedJobPage) ?? null;
  }

  all(): SavedJobPage[] {
    return this.db.prepare(`SELECT ${columns} FROM job_pages ORDER BY url`).all() as unknown as SavedJobPage[];
  }

  raw(page: Pick<SavedJobPage, 'rawFile'>): Buffer {
    return readFileSync(join(this.dataDir, page.rawFile));
  }

  save(url: string, page: FetchedPage, extracted: Extracted | null) {
    const rawFile = rawFileName(url, page.fetchedAt, page.contentType);
    writeRawFile(this.dataDir, rawFile, page.body);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT OR REPLACE INTO job_pages (url,via,status,final_url,content_type,raw_file,fetched_at,description,method) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(url, page.via, page.status, page.finalUrl, page.contentType, rawFile, page.fetchedAt, extracted?.description ?? null, extracted?.method ?? null);
      this.db.prepare('DELETE FROM job_page_deferrals WHERE url = ?').run(url);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  setDescription(url: string, extracted: Extracted | null) {
    this.db.prepare('UPDATE job_pages SET description = ?, method = ? WHERE url = ?').run(extracted?.description ?? null, extracted?.method ?? null, url);
  }

  recordCheck(url: string, result: DescriptionCheck) {
    recordDescriptionCheck(this.db, url, 'page', result);
  }

  refreshAfter(url: string): string | null {
    const row = this.db.prepare('SELECT refresh_after AS refreshAfter FROM job_page_deferrals WHERE url = ?').get(url) as { refreshAfter: string } | undefined;
    return row?.refreshAfter ?? null;
  }

  defer(url: string, status: number, refreshAfter: string, deferredAt: string) {
    this.db.prepare('INSERT OR REPLACE INTO job_page_deferrals (url,status,refresh_after,deferred_at) VALUES (?,?,?,?)')
      .run(url, status, refreshAfter, deferredAt);
  }
}
