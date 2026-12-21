import type { DatabaseSync } from 'node:sqlite';
import { descriptionColumns, evidenceDigests } from '../src/store/description.ts';

export function up(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE jobs ADD COLUMN description_digest TEXT;
    ALTER TABLE jobs ADD COLUMN job_metadata_digest TEXT;
  `);
  const batch = db.prepare(`SELECT jobs.rowid AS id, ${descriptionColumns} FROM jobs LEFT JOIN job_pages ON job_pages.url = jobs.url
    WHERE jobs.rowid > ? ORDER BY jobs.rowid LIMIT 500`);
  const update = db.prepare('UPDATE jobs SET description_digest = ?, job_metadata_digest = ? WHERE rowid = ?');
  for (let last = 0; ;) {
    const rows = batch.all(last) as ({ id: number } & Parameters<typeof evidenceDigests>[0])[];
    if (!rows.length) return;
    for (const { id, ...row } of rows) {
      const { description, metadata } = evidenceDigests(row);
      update.run(description, metadata, id);
    }
    last = rows.at(-1)!.id;
  }
}
