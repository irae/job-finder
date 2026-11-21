import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../src/config.ts';
import { isSuccess } from '../src/store/job-pages.ts';

const { dataDir } = loadConfig();
const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'), { readOnly: true });
try {
  const rows = db.prepare(
    `SELECT jobs.url, job_pages.status, job_pages.final_url AS finalUrl, job_pages.method
     FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url`,
  ).all() as { url: string; status: number | null; finalUrl: string | null; method: string | null }[];

  const hostOf = (url: string) => { try { return new URL(url).hostname.split('.').slice(-2).join('.'); } catch { return 'unparseable'; } };
  const hostCounts = new Map<string, number>();
  for (const row of rows) hostCounts.set(hostOf(row.url), (hostCounts.get(hostOf(row.url)) ?? 0) + 1);
  const family = (url: string) => (hostCounts.get(hostOf(url))! >= 3 ? hostOf(url) : 'other');
  const largest = [...hostCounts].sort((a, b) => b[1] - a[1])[0]?.[0];

  const success = (row: typeof rows[number]) => row.status !== null && isSuccess(row.status);
  const percent = (part: number, whole: number) => `${part}/${whole} (${whole ? (100 * part / whole).toFixed(1) : '0.0'}%)`;
  const line = (label: string, subset: typeof rows) => console.log(`${label.padEnd(36)} ${percent(subset.filter(row => row.method).length, subset.length)}`);

  console.log(`Descriptions from Job Pages in ${dataDir}`);
  line('All Jobs', rows);
  line('Jobs with a 2xx Job Page', rows.filter(success));
  line(`2xx, excluding the largest host`, rows.filter(row => success(row) && hostOf(row.url) !== largest));
  console.log(`Not fetched: ${rows.filter(row => row.status === null).length}, HTTP errors: ${rows.filter(row => row.status !== null && !success(row)).length}`);

  const table = new Map<string, number>();
  for (const row of rows) {
    const outcome = row.status === null ? 'not fetched' : !success(row) ? `http ${row.status}` : row.method ?? 'no description';
    const key = `${family(row.url)}\t${outcome}`;
    table.set(key, (table.get(key) ?? 0) + 1);
  }
  console.log('\nJob host family\tmethod or outcome\tJobs');
  for (const [key, count] of [...table].sort()) console.log(`${key}\t${count}`);
} finally { db.close(); }
