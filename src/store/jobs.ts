import { createHash, randomUUID } from 'node:crypto';
import { encodeJobId } from '../jobs/job-id.ts';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { canonical, type JobSubmission, type IntakeResult } from '../intake/model.ts';
import { jobDescriptionReader } from './description.ts';
import type { Job, JobDetail, ListedJob } from '../jobs/job.ts';

export const views = ['inbox', 'unread', 'starred', 'archived'] as const;
export type View = typeof views[number];
export type Flags = { starred: boolean; read: boolean; archived: boolean };

const viewFilters: Record<View, string> = {
  inbox: 'archived = 0',
  unread: 'archived = 0 AND read = 0',
  starred: 'archived = 0 AND starred = 1',
  archived: 'archived = 1',
};

export class JobStore {
  private rawDir: string;
  private db: DatabaseSync;

  constructor(db: DatabaseSync, dataDir: string) {
    this.db = db;
    this.rawDir = join(dataDir, 'intake');
    mkdirSync(this.rawDir, { recursive: true });
  }

  list(view?: View): ListedJob[] {
    return (this.db.prepare(
      `WITH submitted AS (
        SELECT url, title, company, last_seen, starred, read, archived,
          CASE WHEN json_type(data, '$.postedAt') = 'text'
            THEN json_extract(data, '$.postedAt') END AS posted
        FROM jobs
      )
      SELECT url, title, company, last_seen AS lastSeen, starred, read, archived,
        CASE WHEN date(substr(posted, 1, 10)) = substr(posted, 1, 10)
          THEN strftime('%Y-%m-%dT%H:%M:%fZ', posted) END AS postedAt
      FROM submitted
      ${view ? `WHERE ${viewFilters[view]}` : ''}
      ORDER BY postedAt DESC, url`,
    ).all() as (Omit<ListedJob, 'starred' | 'read' | 'archived' | 'id'> & { starred: number; read: number; archived: number })[])
      .map(job => ({ id: encodeJobId(job.url), ...job, starred: job.starred === 1, read: job.read === 1, archived: job.archived === 1 }));
  }

  counts(hidden = new Set<string>()) {
    return Object.fromEntries(views.map(view => [view, this.list(view).filter(job => !hidden.has(job.url)).length])) as Record<View, number>;
  }

  setFlags(url: string, flags: Partial<Flags>): Flags | 'not-found' | 'invalid' {
    const row = this.db.prepare('SELECT starred, read, archived FROM jobs WHERE url = ?').get(url) as { starred: number; read: number; archived: number } | undefined;
    if (!row) return 'not-found';
    const current: Flags = { starred: row.starred === 1, read: row.read === 1, archived: row.archived === 1 };
    if (flags.starred && !current.starred && jobDescriptionReader(this.db)(url)?.state === 'Invalid') return 'invalid';
    const next = { ...current, ...flags };
    this.db.prepare('UPDATE jobs SET starred = ?, read = ?, archived = ? WHERE url = ?')
      .run(next.starred ? 1 : 0, next.read ? 1 : 0, next.archived ? 1 : 0, url);
    return next;
  }

  detail(url: string, hidden = new Set<string>(), view?: View): { job: JobDetail; previous: string | null; next: string | null; hidden: boolean } | null {
    const job = this.list().find(job => job.url === url);
    if (!job) return null;
    const jobs = this.list(view);
    const index = jobs.findIndex(job => job.url === url);
    const shown = (job: ListedJob) => !hidden.has(job.url);
    const row = this.db.prepare('SELECT data FROM jobs WHERE url = ?').get(url) as { data: string };
    const description = jobDescriptionReader(this.db)(url);
    const data = JSON.parse(row.data) as Record<string, unknown>;
    const string = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
    const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
    const salary = data.salary && typeof data.salary === 'object' && !Array.isArray(data.salary)
      ? data.salary as Record<string, unknown> : {};
    const min = number(salary.min);
    const max = number(salary.max);
    const locations = Array.isArray(data.locations) ? data.locations.map(string).filter((value): value is string => value !== null) : [];
    if (string(data.location)) locations.unshift(string(data.location)!);
    return {
      job: {
        ...job, description: description!.text, state: description!.state, locations,
        remote: typeof data.remote === 'boolean' ? data.remote : null,
        hybrid: typeof data.hybrid === 'boolean' ? data.hybrid : null,
        salary: min !== null || max !== null ? { min, max, currency: string(salary.currency), period: string(salary.period), estimated: salary.estimated === true } : null,
        minYearsExp: number(data.minYearsExp), maxYearsExp: number(data.maxYearsExp),
      },
      previous: index === -1 ? null : jobs.slice(0, index).reverse().find(shown)?.id ?? null,
      next: index === -1 ? null : jobs.slice(index + 1).find(shown)?.id ?? null,
      hidden: hidden.has(url),
    };
  }

  save(source: string, job: JobSubmission, raw: string): IntakeResult {
    const path = join(this.rawDir, `${createHash('sha256').update(job.url).digest('hex')}-${source}.json`);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      const previous = this.db.prepare('SELECT url, title, company, data FROM jobs WHERE url = ?').get(job.url) as (Job & { data: string }) | undefined;
      const data = canonical(job);
      const status = !previous ? 'created' : previous.data === data ? 'already known' : 'updated';
      const now = new Date().toISOString();
      writeFileSync(temp, raw);
      this.db.exec('BEGIN');
      try {
        if (!previous) this.db.prepare('INSERT INTO jobs (url,title,company,data,first_seen,last_seen) VALUES (?,?,?,?,?,?)').run(job.url, job.title ?? null, job.company ?? null, data, now, now);
        else if (status === 'updated') this.db.prepare('UPDATE jobs SET title = COALESCE(?,title), company = COALESCE(?,company), data = ?, last_seen = ?, fetch_required = 1, judgment_required = 1 WHERE url = ?').run(job.title ?? null, job.company ?? null, data, now, job.url);
        else this.db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run(now, job.url);
        renameSync(temp, path);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      return { url: job.url, status };
    } catch (error) {
      try { rmSync(temp, { force: true }); } catch {}
      return { url: job.url, status: 'failed-to-write', error: error instanceof Error ? error.message : 'Write failed' };
    }
  }
}
