import { createHash, randomUUID } from 'node:crypto';
import { encodeJobId } from '../jobs/job-id.ts';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { canonical, type JobSubmission, type IntakeResult } from '../intake/model.ts';
import { descriptionCounts, descriptionResultsReader, intakeDescription, jobDescriptionReader, refreshEvidenceDigests } from './description.ts';
import { pipelineAttemptReader } from './pipeline-attempts.ts';
import { isConfirmedApplied, type AppliedState, type ApplyBlocker, type Flags, type Job, type JobDetail, type ListedJob, type StoredJob } from '../jobs/job.ts';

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

  constructor(db: DatabaseSync, dataDir: string) {
    this.db = db;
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
    return this.readJobs("WHERE archived = 0 AND page_check = 'failed' AND intake_check IS NOT 'passed'", 'first_seen DESC, url');
  }

  private readJobs(where: string, order: string, ...params: string[]): StoredJob[] {
    return (this.db.prepare(
      `WITH submitted AS (
        SELECT url, title, company, first_seen, last_seen, starred, read, archived, applied, applied_at,
          apply_blocker, apply_blocker_reason, apply_blocker_at, data,
          CASE WHEN json_type(data, '$.postedAt') = 'text'
            THEN json_extract(data, '$.postedAt') END AS posted
        FROM jobs ${where}
      )
      SELECT url, title, company, last_seen AS lastSeen, starred, read, archived, applied, applied_at AS appliedAt,
        apply_blocker AS applyBlocker, apply_blocker_reason AS applyBlockerReason, apply_blocker_at AS applyBlockerAt, data,
        CASE WHEN date(substr(posted, 1, 10)) = substr(posted, 1, 10)
          THEN strftime('%Y-%m-%dT%H:%M:%fZ', posted) END AS postedAt
      FROM submitted
      ORDER BY ${order}`,
    ).all(...params) as (Omit<StoredJob, 'starred' | 'read' | 'archived' | 'id' | keyof ReturnType<typeof metadata>> & { starred: number; read: number; archived: number; data: string })[])
      .map(({ data, ...job }) => ({ id: encodeJobId(job.url), ...job, starred: job.starred === 1, read: job.read === 1, archived: job.archived === 1, ...metadata(JSON.parse(data)) }));
  }

  count(): number {
    return (this.db.prepare('SELECT count(*) AS total FROM jobs').get() as { total: number }).total;
  }

  setFlags(url: string, flags: Partial<Flags>): Flags | 'not-found' | 'invalid' {
    const row = this.db.prepare('SELECT starred, read, archived, applied, applied_at FROM jobs WHERE url = ?').get(url) as { starred: number; read: number; archived: number; applied: AppliedState; applied_at: string | null } | undefined;
    if (!row) return 'not-found';
    const current: Flags = { starred: row.starred === 1, read: row.read === 1, archived: row.archived === 1, applied: row.applied };
    if (flags.starred && !current.starred && jobDescriptionReader(this.db)(url)?.state === 'Invalid') return 'invalid';
    const next = { ...current, ...flags };
    const appliedAt = next.applied === null ? null : isConfirmedApplied(next.applied) ? (row.applied_at ?? new Date().toISOString()) : row.applied_at;
    this.db.prepare(`UPDATE jobs SET starred = ?, read = ?, archived = ?, applied = ?, applied_at = ?,
      apply_blocker = CASE WHEN ? IS NOT NULL THEN NULL ELSE apply_blocker END,
      apply_blocker_reason = CASE WHEN ? IS NOT NULL THEN NULL ELSE apply_blocker_reason END,
      apply_blocker_at = CASE WHEN ? IS NOT NULL THEN NULL ELSE apply_blocker_at END WHERE url = ?`)
      .run(next.starred ? 1 : 0, next.read ? 1 : 0, next.archived ? 1 : 0, next.applied, appliedAt,
        flags.applied ?? null, flags.applied ?? null, flags.applied ?? null, url);
    return next;
  }

  setApplyBlocker(url: string, blocker: ApplyBlocker, reason: string | null): { blocker: ApplyBlocker; reason: string | null; blockedAt: string } | 'not-found' {
    const blockedAt = new Date().toISOString();
    const result = this.db.prepare(`UPDATE jobs SET applied = NULL, applied_at = NULL, archived = 1,
      apply_blocker = ?, apply_blocker_reason = ?, apply_blocker_at = ? WHERE url = ?`)
      .run(blocker, reason, blockedAt, url);
    return result.changes ? { blocker, reason, blockedAt } : 'not-found';
  }

  saveApplyProof(url: string, proof: Record<string, unknown>): { applied: 'agent-confirmed'; appliedAt: string; proofPath: string } | 'not-found' {
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE url = ?').get(url)) return 'not-found';
    const appliedAt = new Date().toISOString();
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

  save(source: string, job: JobSubmission, raw: string): IntakeResult & { descriptionChanged?: true } {
    const path = join(this.rawDir, `${createHash('sha256').update(job.url).digest('hex')}-${source}.json`);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      const previous = this.db.prepare('SELECT url, title, company, data FROM jobs WHERE url = ?').get(job.url) as (Job & { data: string }) | undefined;
      const data = canonical(job);
      const status = !previous ? 'created' : previous.data === data ? 'already known' : 'updated';
      const descriptionChanged = status === 'updated' && intakeDescription(JSON.parse(previous!.data)) !== intakeDescription(job);
      const now = new Date().toISOString();
      writeFileSync(temp, raw);
      this.db.exec('BEGIN');
      try {
        if (!previous) this.db.prepare('INSERT INTO jobs (url,title,company,data,first_seen,last_seen,intake_revision) VALUES (?,?,?,?,?,?,1)').run(job.url, job.title ?? null, job.company ?? null, data, now, now);
        else if (status === 'updated') this.db.prepare('UPDATE jobs SET title = COALESCE(?,title), company = COALESCE(?,company), data = ?, last_seen = ? WHERE url = ?').run(job.title ?? null, job.company ?? null, data, now, job.url);
        if (descriptionChanged) {
          this.db.prepare('DELETE FROM pipeline_progress WHERE url = ?').run(job.url);
          this.db.prepare(`UPDATE jobs SET intake_revision = intake_revision + 1, intake_check = NULL,
            page_check = CASE page_check WHEN 'passed' THEN 'passed' END WHERE url = ?`).run(job.url);
        }
        else this.db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run(now, job.url);
        if (status !== 'already known') refreshEvidenceDigests(this.db, job.url);
        renameSync(temp, path);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      return descriptionChanged ? { url: job.url, status, descriptionChanged } : { url: job.url, status };
    } catch (error) {
      console.error('Could not write Intake backup:', error);
      try { rmSync(temp, { force: true }); } catch {}
      return { url: job.url, status: 'failed-to-write', error: 'Write failed' };
    }
  }
}
