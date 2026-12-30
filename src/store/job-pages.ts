import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Extracted } from '../jobpages/html.ts';
import { jobDescriptionChecksReader, recordDescriptionCheck, refreshEvidenceDigests, uncheckedJobUrls, type DescriptionCheck, type DescriptionSource } from './description.ts';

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

  jobsWithoutPassedPage(): string[] {
    return (this.db.prepare(`SELECT url FROM jobs WHERE page_check IS NOT 'passed' ORDER BY first_seen, url`).all() as { url: string }[]).map(row => row.url);
  }

  uncheckedJobUrls(): string[] {
    return [...uncheckedJobUrls(this.db)];
  }

  descriptionChecks(url: string) {
    return jobDescriptionChecksReader(this.db)(url);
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
      this.db.prepare('INSERT OR REPLACE INTO job_pages (url,via,status,final_url,content_type,raw_file,fetched_at,description,method,metadata) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(url, page.via, page.status, page.finalUrl, page.contentType, rawFile, page.fetchedAt, extracted?.description ?? null, extracted?.method ?? null, extracted ? JSON.stringify(extracted.metadata) : null);
      this.db.prepare('DELETE FROM job_page_deferrals WHERE url = ?').run(url);
      refreshEvidenceDigests(this.db, url);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  setDescription(url: string, extracted: Extracted | null) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE job_pages SET description = ?, method = ?, metadata = ? WHERE url = ?')
        .run(extracted?.description ?? null, extracted?.method ?? null, extracted ? JSON.stringify(extracted.metadata) : null, url);
      refreshEvidenceDigests(this.db, url);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  recordCheck(url: string, source: DescriptionSource, result: DescriptionCheck) {
    recordDescriptionCheck(this.db, url, source, result);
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
