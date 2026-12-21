import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { renderJobMetadata } from '../judgment/job-metadata.ts';
import type { JobEvidence } from '../judgment/pills.ts';

export type JobDescription = { state: null; text: string } | { state: 'Unchecked' | 'Invalid'; text: null };
export type DescriptionSource = 'intake' | 'page';
export type DescriptionCheck = 'passed' | 'failed';

type DescriptionRow = { data: string; intakeCheck: DescriptionCheck | null; pageCheck: DescriptionCheck | null; pageDescription: string | null };

export const descriptionColumns = `jobs.data, jobs.intake_check AS intakeCheck, jobs.page_check AS pageCheck, job_pages.description AS pageDescription`;

export function intakeDescription(intake: unknown) {
  const description = intake && typeof intake === 'object' ? (intake as Record<string, unknown>).description : undefined;
  return typeof description === 'string' && description.trim() ? description.trim() : null;
}

function describe(intake: string | null, { intakeCheck, pageCheck, pageDescription }: Omit<DescriptionRow, 'data'>): JobDescription {
  if (intakeCheck === 'passed' && intake) return { state: null, text: intake };
  if (pageCheck === 'passed' && pageDescription?.trim()) return { state: null, text: pageDescription };
  return { state: pageCheck === 'failed' ? 'Invalid' : 'Unchecked', text: null };
}

export function jobEvidence({ data, ...checks }: DescriptionRow): JobEvidence {
  const intake = JSON.parse(data);
  return { description: describe(intakeDescription(intake), checks), intake };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export function evidenceDigests(row: DescriptionRow) {
  const { description, intake } = jobEvidence(row);
  return { description: description.text === null ? null : sha256(description.text), metadata: sha256(renderJobMetadata(intake)) };
}

export function refreshEvidenceDigests(db: DatabaseSync, url: string) {
  const row = db.prepare(`SELECT ${descriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`)
    .get(url) as DescriptionRow | undefined;
  if (!row) return;
  const { description, metadata } = evidenceDigests(row);
  db.prepare(`UPDATE jobs SET description_digest = ?, job_metadata_digest = ?
    WHERE url = ? AND (description_digest IS NOT ? OR job_metadata_digest IS NOT ?)`).run(description, metadata, url, description, metadata);
}

export function recordDescriptionCheck(db: DatabaseSync, url: string, source: DescriptionSource, result: DescriptionCheck | null) {
  const column = source === 'intake' ? 'intake_check' : 'page_check';
  db.exec('SAVEPOINT description_check');
  try {
    db.prepare(`UPDATE jobs SET ${column} = ? WHERE url = ?`).run(result, url);
    refreshEvidenceDigests(db, url);
    db.exec('RELEASE description_check');
  } catch (error) { db.exec('ROLLBACK TO description_check; RELEASE description_check'); throw error; }
}

export function* uncheckedJobUrls(db: DatabaseSync) {
  const rows = db.prepare(`SELECT jobs.url, ${descriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    WHERE jobs.page_check IS NOT 'failed' ORDER BY jobs.first_seen, jobs.url`).iterate() as Iterable<{ url: string } & DescriptionRow>;
  for (const row of rows) {
    if (jobEvidence(row).description.state === 'Unchecked') yield row.url;
  }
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
  const rows = db.prepare(`SELECT jobs.url, jobs.title, jobs.company, ${descriptionColumns} FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.archived = 0 AND jobs.applied IS NULL ORDER BY jobs.url`).iterate() as Iterable<JobLabel & DescriptionRow>;
  for (const { url, title, company, ...row } of rows) {
    const { description, intake } = jobEvidence(row);
    if (description.state === 'Unchecked') unchecked++;
    else if (description.state === 'Invalid') invalid++;
    else if (description.state === null) jobs.push({ url, title, company, description, intake });
  }
  return { jobs, unchecked, invalid };
}

export function jobDescriptionChecksReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT ${descriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.url = ?`);
  return (url: string) => {
    const row = query.get(url) as DescriptionRow | undefined;
    return row ? { ...jobEvidence(row), intakeCheck: row.intakeCheck, pageCheck: row.pageCheck } : null;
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
  const rows = db.prepare(`SELECT CASE WHEN intake_check = 'passed' THEN 'passedFromIntake' WHEN page_check = 'passed' THEN 'passedFromJobPage'
    WHEN page_check = 'failed' THEN 'invalid' ELSE 'unchecked' END AS bucket, count(*) AS n FROM jobs GROUP BY bucket`).all() as { bucket: keyof DescriptionCounts; n: number }[];
  for (const { bucket, n } of rows) counts[bucket] = n;
  return counts;
}

export function descriptionResultsReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT ${descriptionColumns},
    coalesce(job_page_deferrals.status, job_pages.status) AS pageStatus,
    coalesce(job_page_deferrals.deferred_at, job_pages.fetched_at) AS fetchedAt
    FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    LEFT JOIN job_page_deferrals ON job_page_deferrals.url = jobs.url WHERE jobs.url = ?`);
  return (url: string) => {
    const row = query.get(url) as (DescriptionRow & { pageStatus: number | null; fetchedAt: string | null }) | undefined;
    if (!row) return null;
    const { intake, description } = jobEvidence(row);
    const intakeText = intakeDescription(intake);
    const source: DescriptionSource | null = description.state !== null ? null : row.intakeCheck === 'passed' && intakeText ? 'intake' : 'page';
    return {
      intake, source,
      intakeResult: { result: row.intakeCheck, text: intakeText },
      pageResult: { result: row.pageCheck, text: row.pageDescription?.trim() ? row.pageDescription : null },
      jobPage: row.pageStatus === null ? null : { status: row.pageStatus, fetchedAt: row.fetchedAt! },
    };
  };
}
