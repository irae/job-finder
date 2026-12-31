import { createHash, randomUUID } from 'node:crypto';
import { encodeJobId } from '../jobs/job-id.ts';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { canonical, type JobSubmission, type IntakeResult } from '../intake/model.ts';
import { descriptionCounts, descriptionResultsReader, intakeDescription, jobDescriptionReader, refreshEvidenceDigests } from './description.ts';
import { autoArchiveClosed, clearClosed, markClosed } from './closed.ts';
import { pipelineAttemptReader } from './pipeline-attempts.ts';
import { isConfirmedApplied, type ApplyBlocker, type Flags, type JobDetail, type ListedJob, type StoredJob } from '../jobs/job.ts';

const string = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

function metadata(data: Record<string, unknown>) {
  const salary = data.salary && typeof data.salary === 'object' && !Array.isArray(data.salary)
    ? data.salary as Record<string, unknown> : {};
  const min = number(salary.min);
  const max = number(salary.max);
  const locations = Array.isArray(data.locations) ? data.locations.map(string).filter((value): value is string => value !== null) : [];
  const location = string(data.location);
  if (location) locations.unshift(location);
  return {
    locations,
    remote: typeof data.remote === 'boolean' ? data.remote : null,
    hybrid: typeof data.hybrid === 'boolean' ? data.hybrid : null,
    salary: min !== null || max !== null ? { min, max, currency: string(salary.currency), period: string(salary.period), estimated: salary.estimated === true } : null,
  };
}

export class JobStore {
  private rawDir: string;
  private proofDir: string;
  private db: DatabaseSync;
  private now: () => Date;

  constructor(db: DatabaseSync, dataDir: string, now = () => new Date()) {
    this.db = db;
    this.now = now;
    this.rawDir = join(dataDir, 'intake');
    this.proofDir = join(dataDir, 'apply-proofs');
    mkdirSync(this.rawDir, { recursive: true });
  }

  list(url?: string): StoredJob[] {
    return url === undefined ? this.readJobs('', 'url') : this.readJobs('WHERE url = ?', 'url', url);
  }

  listed(urls: string[]): StoredJob[] {
    return this.readJobs('WHERE url IN (SELECT value FROM json_each(?))', 'url', JSON.stringify(urls));
  }

  starred(): StoredJob[] {
    return this.readJobs('WHERE starred = 1 AND archived = 0', 'first_seen, url');
  }

  invalid(): StoredJob[] {
    return this.readJobs("WHERE archived = 0 AND closed = 0 AND page_check = 'failed' AND intake_check IS NOT 'passed'", 'first_seen DESC, url');
  }

  private readJobs(where: string, order: string, ...params: string[]): StoredJob[] {
    return (this.db.prepare(
      `WITH submitted AS (
        SELECT url, title, company, first_seen, last_seen, starred, read, archived, applied, applied_at,
          apply_blocker, apply_blocker_reason, apply_blocker_at, closed, closed_reason, closed_at, description_updated_at, data,
          CASE WHEN json_type(data, '$.postedAt') = 'text'
            THEN json_extract(data, '$.postedAt') END AS posted
        FROM jobs ${where}
      )
      SELECT url, title, company, last_seen AS lastSeen, starred, read, archived, applied, applied_at AS appliedAt,
        apply_blocker AS applyBlocker, apply_blocker_reason AS applyBlockerReason, apply_blocker_at AS applyBlockerAt,
        closed, closed_reason AS closedReason, closed_at AS closedAt, description_updated_at AS descriptionUpdatedAt, data,
        CASE WHEN date(substr(posted, 1, 10)) = substr(posted, 1, 10)
          THEN strftime('%Y-%m-%dT%H:%M:%fZ', posted) END AS postedAt
      FROM submitted
      ORDER BY ${order}`,
    ).all(...params) as (Omit<StoredJob, 'starred' | 'read' | 'archived' | 'closed' | 'id' | keyof ReturnType<typeof metadata>> & { starred: number; read: number; archived: number; closed: number; data: string })[])
      .map(({ data, ...job }) => ({ id: encodeJobId(job.url), ...job, starred: job.starred === 1, read: job.read === 1, archived: job.archived === 1, closed: job.closed === 1, ...metadata(JSON.parse(data)) }));
  }

  count(): number {
    return (this.db.prepare('SELECT count(*) AS total FROM jobs').get() as { total: number }).total;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  setFlags(url: string, flags: Partial<Flags>): Flags & { closed: boolean } | 'not-found' | 'invalid' {
    const current = this.list(url)[0];
    if (!current) return 'not-found';
    if (flags.starred && !current.starred && !current.closed && jobDescriptionReader(this.db)(url)?.state === 'Invalid') return 'invalid';
    const next = { starred: current.starred, read: current.read, archived: current.archived, applied: current.applied, ...flags };
    const appliedAt = next.applied === null ? null : isConfirmedApplied(next.applied) ? (current.appliedAt ?? this.now().toISOString()) : current.appliedAt;
    return this.transaction(() => {
      this.db.prepare(`UPDATE jobs SET starred = ?, read = ?, archived = ?, applied = ?, applied_at = ?,
        apply_blocker = CASE WHEN ? IS NOT NULL THEN NULL ELSE apply_blocker END,
        apply_blocker_reason = CASE WHEN ? IS NOT NULL THEN NULL ELSE apply_blocker_reason END,
        apply_blocker_at = CASE WHEN ? IS NOT NULL THEN NULL ELSE apply_blocker_at END WHERE url = ?`)
        .run(next.starred ? 1 : 0, next.read ? 1 : 0, next.archived ? 1 : 0, next.applied, appliedAt,
          flags.applied ?? null, flags.applied ?? null, flags.applied ?? null, url);
      if (flags.applied || (current.archived && flags.archived === false)) clearClosed(this.db, url);
      else autoArchiveClosed(this.db, url);
      const { starred, read, archived, applied, closed } = this.list(url)[0]!;
      return { starred, read, archived, applied, closed };
    });
  }

  setApplyBlocker(url: string, blocker: ApplyBlocker, reason: string | null): StoredJob | 'not-found' {
    const blockedAt = this.now().toISOString();
    return this.transaction(() => {
      this.db.prepare('UPDATE jobs SET apply_blocker = ?, apply_blocker_reason = ?, apply_blocker_at = ? WHERE url = ?')
        .run(blocker, reason, blockedAt, url);
      if (blocker === 'job-not-found' || blocker === 'job-unavailable' || blocker === 'job-closed') {
        markClosed(this.db, url, `agent:${blocker}`, blockedAt);
      } else this.db.prepare('UPDATE jobs SET applied = NULL, applied_at = NULL, archived = 1, closed_auto_archived = 0 WHERE url = ?').run(url);
      return this.list(url)[0] ?? 'not-found';
    });
  }

  saveApplyProof(url: string, proof: Record<string, unknown>): { applied: 'agent-confirmed'; appliedAt: string; proofPath: string } | 'not-found' {
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE url = ?').get(url)) return 'not-found';
    const appliedAt = this.now().toISOString();
    const filename = `${createHash('sha256').update(url).digest('hex')}-${appliedAt.replace(/[:.]/g, '-')}.json`;
    const proofPath = `apply-proofs/${filename}`;
    const target = join(this.proofDir, filename);
    const temp = `${target}.${randomUUID()}.tmp`;
    mkdirSync(this.proofDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(this.proofDir, 0o700);
    try {
      writeFileSync(temp, JSON.stringify(proof, null, 2), { mode: 0o600 });
      if (process.platform !== 'win32') chmodSync(temp, 0o600);
      this.db.exec('BEGIN');
      try {
        this.db.prepare("UPDATE jobs SET applied = 'agent-confirmed', applied_at = ?, apply_proof_path = ?, apply_blocker = NULL, apply_blocker_reason = NULL, apply_blocker_at = NULL WHERE url = ?")
          .run(appliedAt, proofPath, url);
        clearClosed(this.db, url);
        renameSync(temp, target);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      return { applied: 'agent-confirmed', appliedAt, proofPath };
    } catch (error) {
      try { rmSync(temp, { force: true }); } catch {}
      throw error;
    }
  }

  descriptionResults(url: string) { return descriptionResultsReader(this.db)(url); }

  pipelineAttempt(url: string) { return pipelineAttemptReader(this.db)(url); }

  descriptionCounts() { return descriptionCounts(this.db); }

  detail(job: ListedJob): JobDetail {
    const { url } = job;
    const row = this.db.prepare('SELECT data FROM jobs WHERE url = ?').get(url) as { data: string };
    const description = jobDescriptionReader(this.db)(url);
    const data = JSON.parse(row.data) as Record<string, unknown>;
    return {
      ...job, description: description!.text,
      minYearsExp: number(data.minYearsExp), maxYearsExp: number(data.maxYearsExp),
    };
  }

  save(source: string, job: JobSubmission, raw: string): IntakeResult & { fetchPending?: boolean } {
    const path = join(this.rawDir, `${createHash('sha256').update(job.url).digest('hex')}-${source}.json`);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      const previous = this.db.prepare(`SELECT data, intake_check, closed, closed_final AS final,
        EXISTS (SELECT 1 FROM job_pages WHERE job_pages.url = jobs.url) AS cached_page FROM jobs WHERE url = ?`).get(job.url) as
        { data: string; intake_check: string | null; closed: number; final: number; cached_page: number } | undefined;
      const data = canonical(job);
      const final = previous?.final === 1;
      const status = !previous ? 'created' : final || previous.data === data ? 'already known' : 'updated';
      const previousText = previous ? intakeDescription(JSON.parse(previous.data)) : null;
      const descriptionChanged = status === 'updated' && previousText !== intakeDescription(job);
      const fetchPending = !final && (!previous || descriptionChanged || previous.closed === 1
        || (!previous.cached_page && jobDescriptionReader(this.db)(job.url)?.state === 'Unchecked'));
      const now = this.now().toISOString();
      writeFileSync(temp, raw);
      this.db.exec('BEGIN');
      try {
        if (!previous) this.db.prepare(`INSERT INTO jobs (url,title,company,data,first_seen,last_seen,intake_revision,intake_fetch_pending)
          VALUES (?,?,?,?,?,?,1,1)`).run(job.url, job.title ?? null, job.company ?? null, data, now, now);
        else if (status === 'updated') this.db.prepare('UPDATE jobs SET title = COALESCE(?,title), company = COALESCE(?,company), data = ?, last_seen = ? WHERE url = ?').run(job.title ?? null, job.company ?? null, data, now, job.url);
        else this.db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run(now, job.url);
        if (descriptionChanged) {
          this.db.prepare('DELETE FROM pipeline_progress WHERE url = ?').run(job.url);
          this.db.prepare(`UPDATE jobs SET intake_revision = intake_revision + 1,
            passed_intake_description = coalesce(passed_intake_description, ?),
            page_check = CASE WHEN page_check = 'failed' AND intake_check IS NOT 'passed' THEN NULL ELSE page_check END,
            intake_check = CASE intake_check WHEN 'passed' THEN 'passed' END WHERE url = ?`)
            .run(previous?.intake_check === 'passed' ? previousText : null, job.url);
        }
        if (previous && fetchPending) this.db.prepare('UPDATE jobs SET intake_fetch_pending = 1 WHERE url = ?').run(job.url);
        if (status !== 'already known') refreshEvidenceDigests(this.db, job.url);
        renameSync(temp, path);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      return { url: job.url, status, fetchPending };
    } catch (error) {
      console.error('Could not write Intake backup:', error);
      try { rmSync(temp, { force: true }); } catch {}
      return { url: job.url, status: 'failed-to-write', error: 'Write failed' };
    }
  }
}
