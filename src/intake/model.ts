export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JobSubmission {
  url: string;
  title?: string;
  company?: string;
  [field: string]: JsonValue | undefined;
}

export interface IntakeBatch {
  source: string;
  jobs: unknown[];
  rawJobs: string[];
}

export type IntakeResult =
  | { url: string; status: 'created' | 'already known' | 'updated' }
  | { url: string; status: 'failed-to-write'; error: string }
  | { index: number; status: 'rejected'; error: string };

export function isJobSubmission(value: unknown): value is JobSubmission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const job = value as Record<string, unknown>;
  return typeof job.url === 'string' && URL.canParse(job.url.trim())
    && ['http:', 'https:'].includes(new URL(job.url.trim()).protocol)
    && (job.title === undefined || typeof job.title === 'string')
    && (job.company === undefined || typeof job.company === 'string');
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
