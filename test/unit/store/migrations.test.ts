import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { rawFileName, writeRawFile } from '../../../src/store/job-pages.ts';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const migration = (name: string) => readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), 'utf8');

function at002() {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  db.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of ['001_jobs.sql', '002_job_pages.sql']) { db.exec(migration(name)); db.prepare('INSERT INTO migrations VALUES (?)').run(name); }
  for (const [i, body] of [Buffer.from('<html>one</html>'), Buffer.from([0, 255, 10, 13])].entries()) {
    const url = `https://example.com/jobs/${i}`;
    db.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES (?, '{}', 'x', 'x')").run(url);
    db.prepare('INSERT INTO job_pages VALUES (?,?,?,?,?,?,?)').run(url, 'http', 200 + i * 204, `${url}?final`, i ? null : 'text/html', body, `2026-01-0${i + 1}T00:00:00.000Z`);
  }
  db.close();
  return dataDir;
}

it('005 moves cached bodies to files with matching bytes and keeps the metadata', () => {
  const dataDir = at002();
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  const bodies = (before.prepare('SELECT url, body FROM job_pages ORDER BY url').all() as { url: string; body: Uint8Array }[]);
  before.close();

  const db = openDatabase(dataDir);
  try {
    const pages = db.prepare('SELECT * FROM job_pages ORDER BY url').all() as Record<string, any>[];
    expect(pages.map(({ raw_file, ...rest }) => rest)).toEqual([
      { url: 'https://example.com/jobs/0', via: 'http', status: 200, final_url: 'https://example.com/jobs/0?final', content_type: 'text/html', fetched_at: '2026-01-01T00:00:00.000Z', description: null, method: null },
      { url: 'https://example.com/jobs/1', via: 'http', status: 404, final_url: 'https://example.com/jobs/1?final', content_type: null, fetched_at: '2026-01-02T00:00:00.000Z', description: null, method: null },
    ]);
    const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    expect(pages.map(page => sha(readFileSync(join(dataDir, page.raw_file))))).toEqual(bodies.map(row => sha(row.body)));
    expect(pages[0]!.raw_file).toMatch(/^job-pages\/[0-9a-f]{64}-2026-01-01T00-00-00-000Z\.html$/);
  } finally { db.close(); }
});

it('005 rolls back when an existing raw file does not match', () => {
  const dataDir = at002();
  writeRawFile(dataDir, rawFileName('https://example.com/jobs/0', '2026-01-01T00:00:00.000Z', 'text/html'), Buffer.from('different'));
  expect(() => openDatabase(dataDir)).toThrow(/does not match/);
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try {
    expect((db.prepare('SELECT count(*) AS n FROM job_pages WHERE body IS NOT NULL').get() as { n: number }).n).toBe(2);
    expect(db.prepare("SELECT name FROM migrations WHERE name = '005_job_page_files.ts'").get()).toBeUndefined();
  } finally { db.close(); }
});

it('009 adds a system_settings key/value table', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const db = openDatabase(dataDir);
  try {
    db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('selectedProfile', 'a.md');
    expect(db.prepare('SELECT key, value FROM system_settings').all()).toEqual([{ key: 'selectedProfile', value: 'a.md' }]);
    expect(() => db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('selectedProfile', 'b.md')).toThrow();
  } finally { db.close(); }
});
