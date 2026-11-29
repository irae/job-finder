import type { DatabaseSync } from 'node:sqlite';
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

export function recordDescriptionCheck(db: DatabaseSync, url: string, source: DescriptionSource, result: DescriptionCheck | null) {
  const column = source === 'intake' ? 'intake_check' : 'page_check';
  db.prepare(`UPDATE jobs SET ${column} = ?, ${column}_migrated = 0 WHERE url = ?`).run(result, url);
}

export function* uncheckedJobUrls(db: DatabaseSync) {
  const rows = db.prepare(`SELECT jobs.url, ${descriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    WHERE jobs.page_check IS NOT 'failed' ORDER BY jobs.first_seen, jobs.url`).iterate() as Iterable<{ url: string } & DescriptionRow>;
  for (const row of rows) {
    if (jobEvidence(row).description.state === 'Unchecked') yield row.url;
  }
}

export function eligibleForJudgment(db: DatabaseSync) {
  type JobLabel = { url: string; title: string | null; company: string | null };
  const jobs: (JobLabel & JobEvidence & { description: Extract<JobDescription, { state: null }> })[] = [];
  let unchecked = 0;
  let invalid = 0;
  const rows = db.prepare(`SELECT jobs.url, jobs.title, jobs.company, ${descriptionColumns} FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url WHERE jobs.archived = 0 AND jobs.applied = 0 ORDER BY jobs.url`).iterate() as Iterable<JobLabel & DescriptionRow>;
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
