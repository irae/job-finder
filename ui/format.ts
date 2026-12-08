type Salary = { min: number | null; max: number | null; currency: string | null; period: string | null; estimated: boolean };

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const shortFormat = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const timeFormat = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });

export function hostOf(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

export function whereText(job: { remote: boolean | null; hybrid: boolean | null; locations: string[] }) {
  const arrangement = job.hybrid ? 'Hybrid' : job.remote ? 'Remote' : null;
  const where = job.locations.slice(0, 2).join(', ') + (job.locations.length > 2 ? ` +${job.locations.length - 2}` : '');
  return [arrangement, where].filter(Boolean).join(' · ');
}

export function salaryFact(salary: Salary) {
  const { min, max, currency, period, estimated } = salary;
  if (min === null && max === null) return '';
  const amount = min !== null && max !== null ? `${min.toLocaleString('en')}–${max.toLocaleString('en')}`
    : min !== null ? `From ${min.toLocaleString('en')}` : `Up to ${max!.toLocaleString('en')}`;
  return amount + (currency ? ` ${currency}` : '') + (period ? ` per ${period}` : '') + (estimated ? ' (estimated)' : '');
}

export function experienceFact(job: { minYearsExp: number | null; maxYearsExp: number | null }) {
  const { minYearsExp: min, maxYearsExp: max } = job;
  if (min !== null && max !== null) return `${min}–${max} years`;
  if (min !== null) return `${min}+ years`;
  return max !== null ? `Up to ${max} years` : '';
}

export const jobName = (job: { title: string | null; url: string }) => job.title?.trim() || job.url;

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const fmtDate = (iso: string | null) => iso ? dateFormat.format(new Date(iso)) : '';
export const shortDate = (iso: string | null) => iso ? shortFormat.format(new Date(iso)) : '';
export const fmtUtcClock = (iso: string) => timeFormat.format(new Date(iso));
export const fmtUtcTimestamp = (iso: string | null) => iso ? `${fmtDate(iso)} ${fmtUtcClock(iso)} UTC` : '';
export const rateLimitNotice = (retryAt: string, probing: boolean, verb: 'retry' | 'continuing') =>
  probing ? 'checking JEV availability' : `rate limited, ${verb} at ${fmtUtcClock(retryAt)}`;
