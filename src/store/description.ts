import type { DatabaseSync } from 'node:sqlite';
import { jobEvidenceDigests } from '../judgment/inputs.ts';
import type { JobEvidence } from '../judgment/pills.ts';

export type JobDescription = { state: null; text: string } | { state: 'Unchecked' | 'Invalid'; text: null };
export type DescriptionSource = 'intake' | 'page';
export type DescriptionCheck = 'passed' | 'failed';

type DescriptionRow = { data: string; intakeCheck: DescriptionCheck | null; pageCheck: DescriptionCheck | null; pageDescription: string | null; passedIntake?: string | null };

export const descriptionColumns = `jobs.data, jobs.intake_check AS intakeCheck, jobs.page_check AS pageCheck, job_pages.description AS pageDescription`;
const currentDescriptionColumns = `${descriptionColumns}, jobs.passed_intake_description AS passedIntake`;

export function intakeDescription(intake: unknown) {
  const description = intake && typeof intake === 'object' ? (intake as Record<string, unknown>).description : undefined;
  return typeof description === 'string' && description.trim() ? description.trim() : null;
}

type DescriptionPrecedence = 'intake-first' | 'page-first';

function descriptionSource(intake: string | null, row: Omit<DescriptionRow, 'data'>, precedence: DescriptionPrecedence): DescriptionSource | null {
  const passedPage = row.pageCheck === 'passed' && row.pageDescription?.trim();
  if (precedence === 'page-first' && passedPage) return 'page';
  if (row.intakeCheck === 'passed' && intake) return 'intake';
  return passedPage ? 'page' : null;
}

function readJobEvidence({ data, ...checks }: DescriptionRow, precedence: DescriptionPrecedence): JobEvidence {
  const intake = JSON.parse(data);
  const intakeText = checks.passedIntake ?? intakeDescription(intake);
  const source = descriptionSource(intakeText, checks, precedence);
  const description: JobDescription = source
    ? { state: null, text: source === 'page' ? checks.pageDescription! : intakeText! }
    : { state: checks.pageCheck === 'failed' ? 'Invalid' : 'Unchecked', text: null };
  return { description, intake };
}

function digests(evidence: JobEvidence) {
  const { description, jobMetadata } = jobEvidenceDigests(evidence);
  return { description, metadata: jobMetadata };
}

const legacyJobEvidence = (row: Omit<DescriptionRow, 'passedIntake'>) => readJobEvidence(row, 'intake-first');
const legacyEvidenceDigests = (row: Parameters<typeof legacyJobEvidence>[0]) => digests(legacyJobEvidence(row));
export { legacyJobEvidence as jobEvidence, legacyEvidenceDigests as evidenceDigests };

export function refreshEvidenceDigests(db: DatabaseSync, url: string) {
  const row = db.prepare(`SELECT ${currentDescriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`)
    .get(url) as DescriptionRow | undefined;
  if (!row) return;
  const { description, metadata } = digests(readJobEvidence(row, 'page-first'));
  db.prepare(`UPDATE jobs SET description_digest = ?, job_metadata_digest = ?
    WHERE url = ? AND (description_digest IS NOT ? OR job_metadata_digest IS NOT ?)`).run(description, metadata, url, description, metadata);
}

export function recordDescriptionCheck(db: DatabaseSync, url: string, source: DescriptionSource, result: DescriptionCheck | null) {
  const column = source === 'intake' ? 'intake_check' : 'page_check';
  db.exec('SAVEPOINT description_check');
  try {
    db.prepare(`UPDATE jobs SET ${column} = ?${source === 'intake' ? ', passed_intake_description = NULL' : ''} WHERE url = ?`).run(result, url);
    refreshEvidenceDigests(db, url);
    db.exec('RELEASE description_check');
  } catch (error) { db.exec('ROLLBACK TO description_check; RELEASE description_check'); throw error; }
}

export function recordDescriptionChecks(db: DatabaseSync, url: string, results: Partial<Record<DescriptionSource, DescriptionCheck>>) {
  db.exec('SAVEPOINT description_checks');
  try {
    if (results.intake) recordDescriptionCheck(db, url, 'intake', results.intake);
    if (results.page) recordDescriptionCheck(db, url, 'page', results.page);
    db.exec('RELEASE description_checks');
  } catch (error) { db.exec('ROLLBACK TO description_checks; RELEASE description_checks'); throw error; }
}

export function recordDescriptionUpdate(db: DatabaseSync, url: string, at: string) {
  db.prepare(`UPDATE jobs SET description_updated_at = ?,
    read = CASE WHEN archived = 0 AND closed = 0 AND applied IS NULL
      AND NOT EXISTS (SELECT 1 FROM pipeline_attempts attempt WHERE attempt.url = jobs.url AND attempt.stopped = 1)
      THEN 0 ELSE read END WHERE url = ?`).run(at, url);
}

export function* pendingIntakeWithPassedPageUrls(db: DatabaseSync) {
  const rows = db.prepare(`SELECT url, data FROM jobs WHERE page_check = 'passed' AND intake_check IS NULL
    ORDER BY first_seen, url`).iterate() as Iterable<{ url: string; data: string }>;
  for (const { url, data } of rows) {
    if (intakeDescription(JSON.parse(data))) yield url;
  }
}

export function eligibleForJudgment(db: DatabaseSync) {
  type JobLabel = { url: string; title: string | null; company: string | null };
  const jobs: (JobLabel & JobEvidence & { description: Extract<JobDescription, { state: null }> })[] = [];
  let unchecked = 0;
  let invalid = 0;
  const rows = db.prepare(`SELECT jobs.url, jobs.title, jobs.company, ${currentDescriptionColumns} FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.archived = 0 AND jobs.applied IS NULL ORDER BY jobs.url`).iterate() as Iterable<JobLabel & DescriptionRow>;
  for (const { url, title, company, ...row } of rows) {
    const { description, intake } = readJobEvidence(row, 'page-first');
    if (description.state === 'Unchecked') unchecked++;
    else if (description.state === 'Invalid') invalid++;
    else if (description.state === null) jobs.push({ url, title, company, description, intake });
  }
  return { jobs, unchecked, invalid };
}

export function jobDescriptionChecksReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT ${currentDescriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`);
  return (url: string) => {
    const row = query.get(url) as DescriptionRow | undefined;
    return row ? { ...readJobEvidence(row, 'page-first'), intakeCheck: row.intakeCheck, pageCheck: row.pageCheck, passedIntake: row.passedIntake ?? null } : null;
  };
}

export function jobEvidenceReader(db: DatabaseSync) {
  const read = jobDescriptionChecksReader(db);
  return (url: string): JobEvidence | null => {
    const job = read(url);
    return job ? { intake: job.intake, description: job.description } : null;
  };
}

export function jobDescriptionReader(db: DatabaseSync) {
  const read = jobEvidenceReader(db);
  return (url: string): JobDescription | null => read(url)?.description ?? null;
}

export type DescriptionCounts = { passedFromIntake: number; passedFromJobPage: number; invalid: number; unchecked: number };

export function descriptionCounts(db: DatabaseSync): DescriptionCounts {
  const counts: DescriptionCounts = { passedFromIntake: 0, passedFromJobPage: 0, invalid: 0, unchecked: 0 };
  const rows = db.prepare(`SELECT CASE WHEN page_check = 'passed' THEN 'passedFromJobPage' WHEN intake_check = 'passed' THEN 'passedFromIntake'
    WHEN page_check = 'failed' THEN 'invalid' ELSE 'unchecked' END AS bucket, count(*) AS n FROM jobs
    WHERE closed = 0 OR page_check = 'passed' OR intake_check = 'passed' GROUP BY bucket`).all() as { bucket: keyof DescriptionCounts; n: number }[];
  for (const { bucket, n } of rows) counts[bucket] = n;
  return counts;
}

export function descriptionResultsReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT ${currentDescriptionColumns},
    coalesce(job_page_deferrals.status, job_pages.status) AS pageStatus,
    coalesce(job_page_deferrals.deferred_at, job_pages.fetched_at) AS fetchedAt,
    jobs.last_checked_at AS lastCheckedAt, jobs.last_check_outcome AS lastCheckOutcome,
    jobs.inconclusive_count AS inconclusiveCount, coalesce(jobs.inconclusive_since, jobs.closed_since) AS streakStartedAt, jobs.closed, jobs.closed_final AS closedFinal
    FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    LEFT JOIN job_page_deferrals ON job_page_deferrals.url = jobs.url WHERE jobs.url = ?`);
  return (url: string) => {
    const row = query.get(url) as (DescriptionRow & { pageStatus: number | null; fetchedAt: string | null;
      lastCheckedAt: string | null; lastCheckOutcome: string | null;
      inconclusiveCount: number; streakStartedAt: string | null; closed: number; closedFinal: number }) | undefined;
    if (!row) return null;
    const intake = JSON.parse(row.data);
    const intakeText = row.passedIntake ?? intakeDescription(intake);
    const source = descriptionSource(intakeText, row, 'page-first');
    return {
      intake, source,
      intakeResult: { result: row.intakeCheck, text: intakeText },
      pageResult: { result: row.pageCheck, text: row.pageDescription?.trim() ? row.pageDescription : null },
      jobPage: row.pageStatus === null ? null : { status: row.pageStatus, fetchedAt: row.fetchedAt! },
      lastCheck: { at: row.lastCheckedAt, outcome: row.lastCheckOutcome,
        inconclusiveCount: row.inconclusiveCount, streakStartedAt: row.streakStartedAt,
        final: row.closed === 1 ? row.closedFinal === 1 : source === null && row.pageCheck === 'failed' },
    };
  };
}
