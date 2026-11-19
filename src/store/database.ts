import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)');
    const directory = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
    for (const name of readdirSync(directory).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
      if (db.prepare('SELECT name FROM migrations WHERE name = ?').get(name)) continue;
      db.exec('BEGIN');
      try {
        db.exec(readFileSync(join(directory, name), 'utf8'));
        db.prepare('INSERT INTO migrations VALUES (?)').run(name);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    return db;
  } catch (error) { db.close(); throw error; }
}
