import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { rawFileName, writeRawFile } from '../src/store/job-pages.ts';

export function up(db: DatabaseSync, dataDir: string) {
  db.exec(`CREATE TABLE job_pages_v3 (
    url TEXT PRIMARY KEY REFERENCES jobs(url),
    via TEXT NOT NULL,
    status INTEGER NOT NULL,
    final_url TEXT NOT NULL,
    content_type TEXT,
    raw_file TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    description TEXT,
    method TEXT
  )`);
  const insert = db.prepare('INSERT INTO job_pages_v3 (url,via,status,final_url,content_type,raw_file,fetched_at) VALUES (?,?,?,?,?,?,?)');
  for (const row of db.prepare('SELECT url, via, status, final_url, content_type, body, fetched_at FROM job_pages').iterate() as Iterable<Record<string, any>>) {
    const rawFile = rawFileName(row.url, row.fetched_at, row.content_type);
    const path = join(dataDir, rawFile);
    let existing: Buffer | null = null;
    try { existing = readFileSync(path); } catch {}
    if (!existing) writeRawFile(dataDir, rawFile, row.body);
    if (Buffer.compare(readFileSync(path), row.body) !== 0) throw new Error(`Raw Job Page file does not match the database for ${row.url}`);
    insert.run(row.url, row.via, row.status, row.final_url, row.content_type, rawFile, row.fetched_at);
  }
  db.exec('DROP TABLE job_pages');
  db.exec('ALTER TABLE job_pages_v3 RENAME TO job_pages');
}
