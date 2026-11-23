import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { eligibleForJudgment } from '../../../src/store/description.ts';

it('selects Inbox Jobs with usable Job Pages and counts only Inbox exclusions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  const db = openDatabase(dir);
  try {
    for (const [name, archived, status, description] of [
      ['eligible', 0, 200, 'Description'], ['unfetched', 0, null, null],
      ['blank', 0, 200, '  '], ['bad-status', 0, 404, 'Not usable'],
      ['archived-good', 1, 200, 'Description'], ['archived-unfetched', 1, null, null], ['archived-invalid', 1, 404, null],
    ] as const) {
      const url = `https://example.com/${name}`;
      db.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, archived) VALUES (?, '{"description":"Intake"}', 'x', 'x', ?)`)
        .run(url, archived);
      if (status !== null) db.prepare(`INSERT INTO job_pages (url, via, status, final_url, raw_file, fetched_at, description)
        VALUES (?, 'http', ?, ?, 'x', 'x', ?)`).run(url, status, url, description);
    }
    expect(eligibleForJudgment(db)).toEqual({ jobs: [{ url: 'https://example.com/eligible', title: null, company: null,
      description: { state: null, text: 'Description' }, intake: { description: 'Intake' } }], notFetched: 1, invalid: 2 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
