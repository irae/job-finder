import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { descriptionCounts, descriptionResultsReader, eligibleForJudgment, jobDescriptionReader } from '../../../src/store/description.ts';
import { JobPageStore } from '../../../src/store/job-pages.ts';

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
    expect(read('https://example.com/intake')).toEqual({ state: null, text: 'Page' });
    expect(descriptionResultsReader(db)('https://example.com/intake')?.source).toBe('page');
    expect(descriptionCounts(db).passedFromIntake).toBe(0);
    expect(read('https://example.com/page')).toEqual({ state: null, text: 'Page' });
    expect(read('https://example.com/unchecked')).toEqual({ state: 'Unchecked', text: null });
    expect(read('https://example.com/both-failed')).toEqual({ state: 'Invalid', text: null });
    expect(read('https://example.com/page-failed')).toEqual({ state: 'Invalid', text: null });
    const { jobs, unchecked, invalid } = eligibleForJudgment(db);
    expect(jobs.map(job => [job.url, job.description.text])).toEqual([
      ['https://example.com/intake', 'Page'], ['https://example.com/page', 'Page'], ['https://example.com/page-without-intake', 'Page'],
    ]);
    expect({ unchecked, invalid }).toEqual({ unchecked: 2, invalid: 2 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('Job Page writes update the Description identity only when they change the selected Description', () => {
  const dir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  const db = openDatabase(dir);
  try {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const pages = new JobPageStore(db, dir);
    const insert = db.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, intake_check, page_check) VALUES (?, ?, 'x', 'x', ?, 'passed')`);
    insert.run('https://example.com/page', '{}', null);
    insert.run('https://example.com/intake', '{"description":"Intake text"}', 'passed');
    insert.run('https://example.com/other', '{}', null);
    const page = (fetchedAt: string) => ({ via: 'http', status: 200, finalUrl: 'https://example.com/final', contentType: 'text/html',
      body: Buffer.from('<html></html>'), fetchedAt });
    const metadata = { posting: { location: ['Canada'] }, labels: {}, meta: {} };
    const digests = () => db.prepare('SELECT url, description_digest AS description FROM jobs ORDER BY url').all();

    pages.save('https://example.com/page', page('2026-01-01T00:00:00.000Z'), { description: 'First text', method: 'selector', metadata });
    pages.save('https://example.com/intake', page('2026-01-01T00:00:00.000Z'), { description: 'Page text', method: 'selector', metadata });
    expect(digests()).toEqual([
      { url: 'https://example.com/intake', description: sha('Page text') },
      { url: 'https://example.com/other', description: null },
      { url: 'https://example.com/page', description: sha('First text') },
    ]);

    pages.setDescription('https://example.com/page', { description: 'Second text', method: 'readability', metadata });
    pages.setDescription('https://example.com/intake', { description: 'Other page text', method: 'readability', metadata });
    pages.save('https://example.com/page', page('2026-01-02T00:00:00.000Z'), { description: 'Second text', method: 'selector', metadata });
    expect(digests()).toEqual([
      { url: 'https://example.com/intake', description: sha('Other page text') },
      { url: 'https://example.com/other', description: null },
      { url: 'https://example.com/page', description: sha('Second text') },
    ]);

    pages.setDescription('https://example.com/page', null);
    expect(digests()).toContainEqual({ url: 'https://example.com/page', description: null });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
