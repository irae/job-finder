import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { eligibleForJudgment, jobDescriptionReader } from '../../../src/store/description.ts';

type Check = 'passed' | 'failed' | null;

it('reads the Description from per-source results and counts only Inbox exclusions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  const db = openDatabase(dir);
  try {
    for (const [name, archived, applied, intake, intakeCheck, page, pageCheck] of [
      ['intake', 0, null, '  Intake text  ', 'passed', 'Page', 'passed'],
      ['page', 0, null, 'Intake text', 'failed', 'Page', 'passed'],
      ['page-without-intake', 0, null, null, null, 'Page', 'passed'],
      ['unchecked', 0, null, 'Intake text', null, null, null],
      ['page-good-but-unchecked', 0, null, null, null, 'Page', null],
      ['started', 0, 'agent-acknowledged', null, null, 'Page', 'passed'],
      ['both-failed', 0, null, 'Intake text', 'failed', 'Page', 'failed'],
      ['page-failed', 0, null, null, null, 'Error', 'failed'],
      ['archived-good', 1, null, null, null, 'Page', 'passed'], ['archived-unchecked', 1, null, null, null, null, null],
      ['applied-invalid', 0, 'user-confirmed', null, null, 'Error', 'failed'],
    ] as [string, number, string | null, string | null, Check, string | null, Check][]) {
      const url = `https://example.com/${name}`;
      db.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, archived, applied, intake_check, page_check) VALUES (?, ?, 'x', 'x', ?, ?, ?, ?)`)
        .run(url, JSON.stringify(intake === null ? {} : { description: intake }), archived, applied, intakeCheck, pageCheck);
      if (page !== null) db.prepare(`INSERT INTO job_pages (url, via, status, final_url, raw_file, fetched_at, description)
        VALUES (?, 'http', 200, ?, 'x', 'x', ?)`).run(url, url, page);
    }
    const read = jobDescriptionReader(db);
    expect(read('https://example.com/intake')).toEqual({ state: null, text: 'Intake text' });
    expect(read('https://example.com/page')).toEqual({ state: null, text: 'Page' });
    expect(read('https://example.com/unchecked')).toEqual({ state: 'Unchecked', text: null });
    expect(read('https://example.com/both-failed')).toEqual({ state: 'Invalid', text: null });
    expect(read('https://example.com/page-failed')).toEqual({ state: 'Invalid', text: null });
    const { jobs, unchecked, invalid } = eligibleForJudgment(db);
    expect(jobs.map(job => [job.url, job.description.text])).toEqual([
      ['https://example.com/intake', 'Intake text'], ['https://example.com/page', 'Page'], ['https://example.com/page-without-intake', 'Page'],
    ]);
    expect({ unchecked, invalid }).toEqual({ unchecked: 2, invalid: 2 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
